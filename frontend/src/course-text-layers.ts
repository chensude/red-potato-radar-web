import { compactCourseDigit, courseDateStyle, courseTextBold, courseTextBox, courseTextMaxWidth, defaultCourseLineHeight, fittedCourseFontSize, resolveCourseFont } from './courseFonts';
import type { EditablePage, LayerId, TextLayer } from './editable-pptx-export';

export function mergeCourseText(page:EditablePage,indices:number[],title:string,style:string) {
  const members=[...new Set(indices)].filter(index=>page.texts[index]?.text.trim());
  if (members.length<2) return page;

  const center=(text:TextLayer)=>text.y+text.h/2;
  const rows:TextLayer[][]=[];
  const ordered=members.map(index=>page.texts[index]).sort((a,b)=>center(a)-center(b));
  for (const text of ordered) {
    const row=rows.at(-1),first=row?.[0];
    if (first&&!first.text.includes('\n')&&!text.text.includes('\n')&&
      center(text)-center(first)<Math.min(first.h,text.h)*.45) row.push(text);
    else rows.push([text]);
  }
  rows.forEach(row=>row.sort((a,b)=>a.x-b.x));

  const first=rows[0][0],font=resolveCourseFont(first,title,style);
  const size=fittedCourseFontSize(courseTextBox(first,title),font);
  const bold=courseTextBold(first,font);
  let text='';
  const colors:string[]=[],boldChars:boolean[]=[];
  function append(value:string,color:string,weight:boolean) {
    text+=value;
    colors.push(color);
    boldChars.push(weight);
  }
  rows.forEach((row,i)=>{
    if (i) append('\n',first.color,bold);
    row.forEach((item,j)=>{
      if (j&&/[^\s\p{Script=Han}]$/u.test(text)&&/^[^\s\p{Script=Han}\p{P}]/u.test(item.text))
        append(' ',first.color,bold);
      const face=resolveCourseFont(item,title,style),date=courseDateStyle(item);
      const chars=Array.from(item.text);
      chars.forEach((char,k)=>append(char,item.colors?.[k]||item.color,
        courseTextBold(item,date&&k<chars.length-1?'fredoka':compactCourseDigit(face,char)??face,k)));
    });
  });

  const boxes=rows.map(row=>{
    const spans=row.map(item=>{
      const box=courseTextBox(item,title),face=resolveCourseFont(item,title,style);
      const width=courseTextMaxWidth(item,fittedCourseFontSize(box,face),face)/960;
      const left=box.x+(box.align==='center'?(box.w-width)/2:0);
      return {left,right:left+Math.min(width,box.w)};
    });
    const left=Math.min(...spans.map(span=>span.left)),right=Math.max(...spans.map(span=>span.right));
    return {left,middle:(left+right)/2};
  });
  const spread=(values:number[])=>Math.max(...values)-Math.min(...values);
  const firstAlign=courseTextBox(first,title).align;
  const align=rows.length===1?firstAlign:
    spread(boxes.map(box=>box.middle))+.002<spread(boxes.map(box=>box.left))?'center':'left';
  const lineCount=text.split('\n').length;
  const firstCenter=center(rows[0][0]),lastCenter=center(rows.at(-1)![0]);
  const originalSpacing=first.lineHeight??defaultCourseLineHeight;
  const firstLines=first.text.split('\n').length;
  const lastLines=rows.at(-1)![0].text.split('\n').length;
  const lineHeight=rows.length===1?originalSpacing:Math.max(.8,Math.min(2.5,
    Math.round(((lastCenter-firstCenter)*540/size+originalSpacing*(firstLines+lastLines-2)/2)/(lineCount-1)*100)/100));
  const h=Math.min(1,Math.max(first.h,size*lineCount*Math.max(lineHeight,defaultCourseLineHeight)/540));
  const y=Math.max(0,Math.min(1-h,(firstCenter+lastCenter)/2-h/2));
  const merged:TextLayer={...first,text,font,size,bold,align,lineHeight,y,h,
    curve:undefined,
    colors:colors.some(color=>color!==first.color)?colors:undefined,
    boldChars:boldChars.some(weight=>weight!==bold)?boldChars:undefined};
  const width=(courseTextMaxWidth(merged,size,font)+2)/960;
  if (align==='center') {
    merged.w=Math.min(1,Math.max(width,courseTextBox(first,title).w));
    merged.x=Math.max(0,Math.min(1-merged.w,boxes[0].middle-merged.w/2));
  } else {
    merged.x=Math.max(0,Math.min(...boxes.map(box=>box.left)));
    merged.w=Math.min(1-merged.x,Math.max(width,...ordered.map(item=>item.x+item.w-merged.x)));
  }

  const selectedIds=members.map((index):LayerId=>`text-${index}`);
  const entrance=Math.min(...selectedIds.map(id=>page.animations.findIndex(step=>step.layers.includes(id))));
  return replaceCourseText(page,members,{text:merged,index:Math.min(...members),entrance});
}

export function replaceCourseText(page:EditablePage,indices:number[],replacement?:{text:TextLayer;index:number;entrance:number}) {
  const removed=new Set(indices),remap=new Map<number,number>();
  let nextIndex=0;
  const texts=page.texts.flatMap((item,index)=>{
    if (removed.has(index)&&index!==replacement?.index) return [];
    remap.set(index,nextIndex++);
    return [replacement&&index===replacement.index?replacement.text:item];
  });
  const animations=page.animations.map((step,i)=>{
    const layers:LayerId[]=step.layers.flatMap((id):LayerId[]=>{
      if (id.startsWith('subject-')) return [id];
      const old=Number(id.slice(5)),next=remap.get(old);
      return next===undefined||removed.has(old)?[]:[`text-${next}`];
    });
    if (replacement&&i===replacement.entrance) layers.push(`text-${remap.get(replacement.index)!}`);
    return {...step,layers};
  }).filter(step=>step.layers.length);
  const textGroups=page.textGroups?.map(group=>group.flatMap(index=>{
    const next=remap.get(index);
    return next===undefined||removed.has(index)?[]:[next];
  })).filter(group=>group.length>1);
  return {...page,texts,animations,textGroups};
}
