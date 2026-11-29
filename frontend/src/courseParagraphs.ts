import { courseTextBox } from './courseFonts';
import type { TextLayer } from './editable-pptx-export';

export function courseParagraphs(texts:TextLayer[],title:string) {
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
        return gap>=height*.72&&gap<=height*2.15&&Math.min(previous.h,text.h)>=height*.8&&
          Math.abs(text.x-first.text.x)<=Math.min(.015,first.text.h*.25);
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
