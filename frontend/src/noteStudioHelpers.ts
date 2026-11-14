export type NotePalette='rose'|'sage'|'sand';
export type NotePage={heading:string;text:string;material_id:string;visual_prompt?:string;image_id?:string};
export type NoteContent={titles:string[];selected_title:number;body:string;tags:string[];pages:NotePage[];palette:NotePalette};
export type NoteReference={id:string;title:string;body?:string;url?:string;cover?:string;author_name?:string};
export type NoteContext={topic:string;audience:string;direction_id?:string|null;product_id?:string|null;reference_text?:string;reference_note_ids?:string[];references:NoteReference[];evidence:{quote?:string;label?:string;note_id?:string}[]};
export type NoteTopic={id:string;title:string;kind:string;reason:string;cover_title:string};
export type NoteDraft={id:number;product_id:string|null;context:NoteContext;content:NoteContent;angle:string;model:string;usage:Record<string,number>;version:number;status?:string;updated_at:string;review?:unknown};
export type NoteDraftSummary={id:number;title?:string;topic?:string;angle?:string;status?:string;updated_at:string;version?:number;product_id?:string|null;cover_url?:string;context?:Partial<NoteContext>;content?:Partial<NoteContent>};

export const notePalettes:Record<NotePalette,{label:string;background:string;accent:string;ink:string;light:string;muted:string}>={
  rose:{label:'莓果白',background:'#FFF8F6',accent:'#E64C66',ink:'#47333C',light:'#F6DDE1',muted:'#B98B94'},
  sage:{label:'鼠尾草',background:'#F8F8EE',accent:'#657D50',ink:'#30422D',light:'#DDE5C6',muted:'#9BAA7E'},
  sand:{label:'奶油暖白',background:'#FCF7EC',accent:'#AD784B',ink:'#4E3B29',light:'#EFE0C5',muted:'#BFA485'},
};

export function normalizeNoteContent(value:Partial<NoteContent>):NoteContent {
  const validTitles=Array.isArray(value.titles)?value.titles.filter(title=>typeof title==='string'):[];
  const titles=validTitles.length?validTitles:['未命名笔记'];
  const selected=Number.isInteger(value.selected_title)&&value.selected_title!>=0&&value.selected_title!<titles.length?value.selected_title!:0;
  const palette=value.palette&&value.palette in notePalettes?value.palette:'rose';
  return {titles,selected_title:selected,body:typeof value.body==='string'?value.body:'',tags:Array.isArray(value.tags)?value.tags.filter(tag=>typeof tag==='string'):[],pages:Array.isArray(value.pages)?value.pages.map(page=>({heading:page.heading||'',text:page.text||'',material_id:page.material_id||'',visual_prompt:page.visual_prompt||'',image_id:page.image_id||''})):[],palette};
}

export function emptyNoteContext():NoteContext{return {topic:'',audience:'',references:[],evidence:[]};}
export function normalizedNoteContext(value?:Partial<NoteContext>|null):NoteContext{return {...emptyNoteContext(),...value,references:Array.isArray(value?.references)?value!.references:[],evidence:Array.isArray(value?.evidence)?value!.evidence:[]};}
export function noteTitle(draft:NoteDraftSummary):string{return draft.title||draft.content?.titles?.[draft.content.selected_title||0]||draft.topic||draft.context?.topic||'未命名笔记';}
export function noteStatus(status?:string):string{return status==='exported'?'已导出':status==='reviewed'?'已检查':'草稿';}
export function noteFingerprint(content:NoteContent):string{return JSON.stringify(content);}
export function safeNoteMedia(value?:string|null):string{
  if(!value)return '';
  if(/^\/api\/studio\/(?:materials|images)\/[a-zA-Z0-9_-]+(?:\?.*)?$/.test(value))return value;
  try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:'';}catch{return '';}
}
export function safeReferenceLink(value?:string):string{try{const url=new URL(value||'');return url.protocol==='https:'&&!url.username&&!url.password?url.href:'';}catch{return '';}}
export function contentImageKey(content:NoteContent,topic:string,kind='',draftId?:number):string{return JSON.stringify({pages:content.pages,palette:content.palette,topic,kind,draftId});}
/** Match the server: changing the illustrated page invalidates its generated illustration. */
export function invalidateNoteImages(previous:NoteContent,next:NoteContent):NoteContent{return {...next,pages:next.pages.map((page,index)=>{const old=previous.pages[index];const changed=previous.palette!==next.palette||!old||(['heading','text','visual_prompt','material_id'] as const).some(key=>(old[key]||'')!==(page[key]||''));return changed?{...page,image_id:''}:page;})};}
export function urlOnlyReference(value:string):boolean{return /^https?:\/\/\S+\s*$/i.test(value.trim());}

type LayoutOptions={index:number;palette:NotePalette;topic:string;kind?:string;imageUrl?:string};
function rounded(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,r:number,fill:string){ctx.fillStyle=fill;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();}
function linesFor(ctx:CanvasRenderingContext2D,text:string,width:number){
  const lines:string[]=[];let line='';
  for(const char of Array.from(text)){if(char==='\n'){lines.push(line);line='';}else if(line&&ctx.measureText(line+char).width>width){lines.push(line);line=char;}else line+=char;}
  if(line)lines.push(line);
  return lines;
}
function wrapped(ctx:CanvasRenderingContext2D,text:string,x:number,y:number,width:number,lineHeight:number,maxLines:number,strict=false){
  const lines=linesFor(ctx,text,width);
  if(strict&&lines.length>maxLines)throw new Error('这一页文字超出画面，请精简标题或要点后再导出');
  const visible=lines.slice(0,maxLines);if(lines.length>maxLines&&visible.length){let last=visible.at(-1)!;while(last&&ctx.measureText(last+'…').width>width)last=last.slice(0,-1);visible[visible.length-1]=last+'…';}
  visible.forEach((value,index)=>ctx.fillText(value,x,y+index*lineHeight));return visible.length*lineHeight;
}
function leaves(ctx:CanvasRenderingContext2D,x:number,y:number,color:string,scale=1){
  ctx.save();ctx.translate(x,y);ctx.scale(scale,scale);ctx.strokeStyle=color;ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(-30,0);ctx.bezierCurveTo(20,20,45,75,62,115);ctx.stroke();
  for(let i=0;i<5;i++){const px=-12+i*15,py=10+i*21;ctx.fillStyle=color;ctx.globalAlpha=.45+i*.09;ctx.beginPath();ctx.ellipse(px+(i%2?-13:16),py,12,26,i%2?-.8:.75,0,Math.PI*2);ctx.fill();}ctx.restore();
}
async function loadCanvasImage(src:string){return await new Promise<HTMLImageElement>((resolve,reject)=>{const image=new Image();const timer=window.setTimeout(()=>{image.onload=null;image.onerror=null;reject(new Error('图片加载超时，请重试'));},20000);image.onload=()=>{window.clearTimeout(timer);resolve(image);};image.onerror=()=>{window.clearTimeout(timer);reject(new Error('图片加载失败，请重试或换一张样张'));};image.src=src;});}

/** A local editable layout; this is deliberately not presented as AI illustration. */
export async function composeNotePage(page:NotePage,options:LayoutOptions):Promise<string>{
  const canvas=document.createElement('canvas');canvas.width=900;canvas.height=1200;const ctx=canvas.getContext('2d');if(!ctx)throw new Error('当前浏览器不支持图片排版');
  const p=notePalettes[options.palette],font='"Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillStyle=p.background;ctx.fillRect(0,0,900,1200);
  ctx.fillStyle=p.light;ctx.globalAlpha=.45;ctx.beginPath();ctx.ellipse(840,80,230,170,-.3,0,Math.PI*2);ctx.fill();ctx.beginPath();ctx.ellipse(40,1190,200,150,.4,0,Math.PI*2);ctx.fill();ctx.globalAlpha=1;
  leaves(ctx,66,30,p.accent,.75);leaves(ctx,810,1060,p.accent,.8);
  rounded(ctx,67,80,160,43,22,p.light);ctx.fillStyle=p.accent;ctx.font=`600 21px ${font}`;wrapped(ctx,options.kind||'图文笔记',88,109,118,28,1);
  let headingSize=options.index===0?70:62;ctx.fillStyle=p.ink;ctx.font=`750 ${headingSize}px ${font}`;while(headingSize>40&&linesFor(ctx,page.heading,756).length>3){headingSize-=2;ctx.font=`750 ${headingSize}px ${font}`;}const headingHeight=wrapped(ctx,page.heading,68,219,756,headingSize*1.32,3,true);
  const ruleY=Math.max(294,Math.min(headingHeight+165,470));ctx.strokeStyle=p.accent;ctx.lineCap='round';ctx.lineWidth=8;ctx.beginPath();ctx.moveTo(71,ruleY);ctx.bezierCurveTo(210,ruleY+5,310,ruleY-7,420,ruleY-2);ctx.stroke();
  if(options.imageUrl){
    let bodySize=26,lineHeight=38;ctx.font=`400 ${bodySize}px ${font}`;let textHeight=linesFor(ctx,page.text,746).length*lineHeight;while(bodySize>22&&1070-(ruleY+47)-textHeight-45<220){bodySize-=2;lineHeight=bodySize+12;ctx.font=`400 ${bodySize}px ${font}`;textHeight=linesFor(ctx,page.text,746).length*lineHeight;}
    const height=Math.min(450,1070-(ruleY+47)-textHeight-45);if(height<220)throw new Error('这一页要点太多，无法与图片完整放下。请精简要点或取消配图。');
    const image=await loadCanvasImage(options.imageUrl);const box={x:66,y:ruleY+47,w:768,h:height};rounded(ctx,box.x-7,box.y-7,box.w+14,box.h+14,20,'#ffffff');const ratio=Math.min(box.w/image.naturalWidth,box.h/image.naturalHeight);ctx.save();ctx.beginPath();ctx.roundRect(box.x,box.y,box.w,box.h,15);ctx.clip();ctx.fillStyle='#fff';ctx.fillRect(box.x,box.y,box.w,box.h);ctx.drawImage(image,box.x+(box.w-image.naturalWidth*ratio)/2,box.y+(box.h-image.naturalHeight*ratio)/2,image.naturalWidth*ratio,image.naturalHeight*ratio);ctx.restore();ctx.fillStyle=p.ink;ctx.font=`400 ${bodySize}px ${font}`;wrapped(ctx,page.text,73,box.y+box.h+45,746,lineHeight,Math.ceil(textHeight/lineHeight),true);
  }else{
    const y=ruleY+65;ctx.save();ctx.shadowColor=p.ink+'12';ctx.shadowBlur=24;ctx.shadowOffsetY=12;rounded(ctx,84,y,735,Math.min(590,1050-y),15,'#FFFEFB');ctx.restore();
    ctx.fillStyle=p.light;ctx.fillRect(111,y,10,Math.min(590,1050-y));ctx.fillStyle=p.ink;let bodySize=31,lineHeight=51;ctx.font=`400 ${bodySize}px ${font}`;while(bodySize>23&&linesFor(ctx,page.text,625).length>Math.floor((1000-y)/lineHeight)){bodySize-=2;lineHeight=bodySize+16;ctx.font=`400 ${bodySize}px ${font}`;}wrapped(ctx,page.text,147,y+60,625,lineHeight,Math.max(2,Math.floor((1000-y)/lineHeight)),true);
    for(let i=0;i<5;i++){rounded(ctx,197+i*112,y-16,20,36,10,p.muted);rounded(ctx,202+i*112,y-10,9,24,5,p.background);}
  }
  ctx.strokeStyle=p.light;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(67,1112);ctx.lineTo(832,1112);ctx.stroke();ctx.fillStyle=p.muted;ctx.font=`500 19px ${font}`;wrapped(ctx,options.topic,70,1150,670,28,1);ctx.font=`650 21px ${font}`;ctx.fillStyle=p.accent;ctx.fillText(String(options.index+1).padStart(2,'0'),790,1150);
  return canvas.toDataURL('image/png');
}
