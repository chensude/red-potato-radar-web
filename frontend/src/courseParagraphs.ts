import { courseTextBox, defaultCourseLineHeight } from './courseFonts';
import type { TextLayer } from './editable-pptx-export';

export function courseParagraphs(texts:TextLayer[],title:string,forLayout=false) {
  const remaining=texts.map((text,index)=>({text,index}))
    .filter(({text})=>Array.from(text.text.trim()).length>=5&&!/[\r\n]/.test(text.text)&&
      Math.abs(text.rotation??0)<=3&&!text.curve&&courseTextBox(text,title).align==='left')
    .sort((a,b)=>a.text.y-b.text.y);
  const paragraphs:number[][]=[];
  while (remaining.length) {
    const first=remaining.shift()!;
    const paragraph=[first.index];
    let previous=first.text;
    while (remaining.length) {
      const next=remaining.findIndex(({text})=>{
        const height=Math.max(previous.h,text.h);
        const gap=text.y-previous.y;
        const leftOffset=Math.abs(text.x-first.text.x);
        const centerOffset=Math.abs(text.x+text.w/2-first.text.x-first.text.w/2);
        const aligned=forLayout
          ?leftOffset<=.045||centerOffset<=.025
          :leftOffset<=Math.min(.015,first.text.h*.25);
        return gap>=height*(forLayout ? .55 : .72)&&gap<=height*2.15&&
          Math.min(previous.h,text.h)>=height*.8&&aligned;
      });
      if (next<0) break;
      const [member]=remaining.splice(next,1);
      paragraph.push(member.index);
      previous=member.text;
    }
    if (paragraph.length>1) paragraphs.push(paragraph);
  }
  return paragraphs;
}

export function alignParagraph(
  texts:TextLayer[],paragraph:number[],measure:(text:TextLayer)=>{width:number;fontSize:number;leftInset:number},
) {
  const lines=paragraph.flatMap(index=>{
    const text=texts[index];
    if (!text?.text.trim()) return [];
    const {width,fontSize,leftInset}=measure(text);
    const inkHeight=fontSize*(text.lineHeight??defaultCourseLineHeight)*text.text.split('\n').length/540;
    const left=text.x+leftInset;
    return [{index,text,width,left,leftInset,inkHeight,center:left+width/2}];
  }).sort((a,b)=>a.text.y+a.text.h/2-b.text.y-b.text.h/2);
  if (lines.length<2) return texts;
  const lefts=lines.map(line=>line.left).sort((a,b)=>a-b);
  const centers=lines.map(line=>line.center).sort((a,b)=>a-b);
  const spread=(values:number[])=>values[values.length-1]-values[0];
  const median=(values:number[])=>(values[Math.floor((values.length-1)/2)]+values[Math.ceil((values.length-1)/2)])/2;
  const centered=spread(centers)+.002<spread(lefts);
  const minAnchor=Math.max(...lines.map(line=>line.leftInset+(centered?line.width/2:0)));
  const maxAnchor=Math.min(...lines.map(line=>1-line.width+(centered?line.width/2:0)));
  const anchor=Math.max(minAnchor,Math.min(maxAnchor,median(centered?centers:lefts)));
  const first=lines[0],last=lines[lines.length-1];
  const top=first.text.y+(first.text.h-first.inkHeight)/2;
  const bottom=last.text.y+(last.text.h+last.inkHeight)/2;
  const ink=lines.reduce((sum,line)=>sum+line.inkHeight,0);
  const gap=Math.max(0,(bottom-top-ink)/(lines.length-1));
  let nextTop=Math.max(0,Math.min(top,1-ink-gap*(lines.length-1)));
  const aligned=[...texts];
  for (const {index,text,width,leftInset,inkHeight} of lines) {
    const x=anchor-(centered?width/2:0)-leftInset;
    const y=Math.max(0,Math.min(1-text.h,nextTop+(inkHeight-text.h)/2));
    aligned[index]={...text,x,y};
    nextTop+=inkHeight+gap;
  }
  return aligned;
}

export function normalizeBodySizes(texts:TextLayer[],title:string) {
  const normalized=[...texts];
  for (const paragraph of courseParagraphs(texts,title)) {
    const sizes=paragraph.map(i=>texts[i].size);
    if (Math.max(...sizes)>Math.min(...sizes)*1.22) continue;
    const size=Math.min(...sizes);
    for (const i of paragraph) normalized[i]={...texts[i],size};
  }
  return normalized;
}
