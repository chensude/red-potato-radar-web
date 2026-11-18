import type { CoursePage } from './courseStudio';

const strip=(value:string)=>value.replace(/^\s*(?:[-*+]\s+)?/,'').replace(/^\*{1,2}|\*{1,2}$/g,'').replace(/^【?(?:标题|页面标题)】?\s*[：:]\s*/,'').trim();
const heading=(line:string)=>{
  const markdown=line.match(/^\s{0,3}#{1,6}\s+(?:(?:第\s*)?(\d+)\s*页?\s*[｜|：:、.\-]?\s*)?(.+?)\s*$/);
  if(markdown)return {number:markdown[1]?Number(markdown[1]):0,title:strip(markdown[2])};
  const numbered=line.match(/^\s*(?:[-*+]\s*)?(?:第\s*)?(\d+)\s*页?\s*[｜|：:、.）)\-]\s*(.+?)\s*$/);
  return numbered?{number:Number(numbered[1]),title:strip(numbered[2])}:null;
};
const bodyText=(lines:string[])=>lines.join('\n').replace(/^\s*(?:【?(?:正文|页面文字|内容|要点)】?\s*[：:]\s*)/,'').trim();
const page=(number:number,title:string,lines:string[]):CoursePage=>{
  const cleanTitle=title.trim()||`第${number}页`,body=bodyText(lines);
  if(cleanTitle.length>120)throw new Error(`第${number}页标题超过120字，请精简后再导入。`);
  if(!body)throw new Error(`第${number}页缺少页面文字。`);
  if(body.length>1800)throw new Error(`第${number}页文字超过1800字，请精简后再导入。`);
  return {number,title:cleanTitle,body,scene:'',composition:''};
};

export function parseOutlineMarkdown(raw:string):CoursePage[]{
  const text=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim();
  if(!text)return [];
  const lines=text.split('\n'),hasNumberedHeading=lines.some(line=>!!heading(line)?.number),pages:CoursePage[]=[];
  let title='',number=0,body:string[]=[];
  const flush=()=>{if(!title)return;pages.push(page(number||pages.length+1,title,body));title='';number=0;body=[];};
  let started=!hasNumberedHeading;
  for(const line of lines){
    const found=heading(line);
    if(found&&(!hasNumberedHeading||found.number)){started=true;flush();title=found.title;number=found.number;continue;}
    if(!started)continue;
    if(/^\s*(?:---+|___+)\s*$/.test(line)&&title){flush();continue;}
    if(title)body.push(line);
  }
  flush();
  if(pages.length>40)throw new Error('页纲超过40页，请拆分或精简后再导入。');
  if(pages.length)return pages.map((item,index)=>({...item,number:index+1}));
  const blocks=text.split(/\n\s*(?:---+|___+|\n)\s*\n?/).map(block=>block.trim()).filter(Boolean);
  if(blocks.length>40)throw new Error('页纲超过40页，请拆分或精简后再导入。');
  return blocks.map((block,index)=>{const [first,...rest]=block.split('\n');return page(index+1,strip(first.replace(/^#{1,6}\s*/,'')),rest);});
}

export const outlineTemplate=`# 第1页｜封面标题
写这一页最终要呈现的文字；可以分行。

# 第2页｜这一页的标题
- 要点一
- 要点二

# 第3页｜继续添加页面
每个一级标题代表一页，最多40页。导入后仍可逐页修改。`;
