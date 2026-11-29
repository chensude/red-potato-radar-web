import { courseFontFamily, courseFontPairs, courseFontSamples, courseTextBox, courseTextGlyphs, defaultCourseLineHeight,
  canCurveText, fittedCourseFontSize, loadCourseFont, resolveCourseFont } from './courseFonts';
import type { CoursePage, CourseProject } from './courseStudio';
import { loadEditableDrafts } from './editable-draft-storage';
import type { EditablePage } from './editable-pptx-export';
import './editable-pptx.css';

const slideWidth=960,slideHeight=540;
const radians=Math.PI/180;

async function drawLayer(context:CanvasRenderingContext2D,source:string,x:number,y:number,w:number,h:number) {
  const image=new Image();
  image.src=source;
  await image.decode();
  context.drawImage(image,x,y,w,h);
}

async function drawFinishedPage(page:CoursePage,draft:EditablePage,style:string) {
  const canvas=document.createElement('canvas');
  canvas.width=1600;
  canvas.height=900;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw new Error('当前浏览器无法生成课件配图');
  ctx.scale(canvas.width/slideWidth,canvas.height/slideHeight);
  await drawLayer(ctx,draft.background,0,0,slideWidth,slideHeight);
  for(const subject of draft.subjects) {
    await drawLayer(ctx,subject.image,subject.x*slideWidth,subject.y*slideHeight,subject.w*slideWidth,subject.h*slideHeight);
  }
  for(const layer of draft.texts) {
    if(!layer.text.trim())continue;
    const font=resolveCourseFont(layer,page.title,style);
    const box=courseTextBox(layer,page.title);
    const size=fittedCourseFontSize(box,font);
    const curve=canCurveText(layer.text)?layer.curve??0:0;
    const height=size*(layer.lineHeight??defaultCourseLineHeight);
    const tracking=layer.letterSpacing??0;
    const lines=layer.text.split('\n');
    let index=0;
    ctx.save();
    ctx.translate((box.x+box.w/2)*slideWidth,(box.y+box.h/2)*slideHeight);
    ctx.rotate((layer.rotation??0)*radians);
    ctx.textBaseline='middle';
    lines.forEach((text,row)=>{
      const glyphs=courseTextGlyphs({...layer,text,boldChars:layer.boldChars?.slice(index)},size,font,curve);
      let x=-(box.align==='center'?glyphs.reduce((sum,glyph)=>sum+glyph.advance,0):box.w*slideWidth)/2;
      for(const glyph of glyphs) {
        const width=glyph.advance-tracking;
        ctx.save();
        ctx.translate(x+glyph.advance/2,(row-(lines.length-1)/2)*height+glyph.offset);
        ctx.rotate(glyph.angle*radians);
        ctx.font=`${glyph.bold?700:400} ${size*glyph.scale}px ${courseFontFamily(glyph.font)}`;
        ctx.fillStyle='#'+(layer.colors?.[index]||layer.color);
        ctx.fillText(glyph.char,-(width+tracking)/2,0);
        ctx.restore();
        x+=glyph.advance;
        index++;
      }
      index++;
    });
    ctx.restore();
  }
  return canvas.toDataURL('image/jpeg',.88).split(',')[1];
}

export type NotePageUpdate={number:number;source_id:string;digest:string;data:string;text:string};

export async function finishedNotePages(project:CourseProject,scope:string) {
  const drafts=await loadEditableDrafts(scope+'/'+project.id);
  if(!drafts)return [];
  const pending:{page:CoursePage;draft:EditablePage;source_id:string;digest:string}[]=[];
  for(const [index,page] of project.pages.entries()) {
    const draft=drafts[index];
    if(!page.image_id||draft?.imageId!==page.image_id)continue;
    const visual=JSON.stringify([1,page.title,project.style,draft.background,draft.subjects,draft.texts]);
    const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(visual)));
    const digest=Array.from(hash,value=>value.toString(16).padStart(2,'0')).join('');
    const existing=project.note_pages?.[page.number];
    if(existing?.source_id!==page.image_id||existing.digest!==digest)pending.push({page,draft,source_id:page.image_id,digest});
  }
  const fonts=courseFontSamples(pending.flatMap(({page,draft})=>draft.texts.flatMap(text=>
    courseFontPairs(text,resolveCourseFont(text,page.title,project.style)))));
  await Promise.all(fonts.map(([font,sample])=>loadCourseFont(font,sample)));
  const updates:NotePageUpdate[]=[];
  for(const {page,draft,source_id,digest} of pending) {
    updates.push({number:page.number,source_id,digest,data:await drawFinishedPage(page,draft,project.style),
      text:draft.texts.map(layer=>layer.text.trim()).filter(Boolean).join('\n').slice(0,3000)});
  }
  return updates;
}
