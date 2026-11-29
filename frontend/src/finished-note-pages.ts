import { fileData } from './courseStudio';
import type { CoursePage, CourseProject } from './courseStudio';
import { loadEditableDrafts } from './editable-draft-storage';
import { exportEditablePptx } from './editable-pptx-export';
import type { EditablePage } from './editable-pptx-export';
import './editable-pptx.css';

async function compactBackground(source:string) {
  const image=new Image();
  image.src=source;
  await image.decode();
  const canvas=document.createElement('canvas');
  canvas.width=1600;
  canvas.height=900;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw new Error('当前浏览器无法压缩课件底图');
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/jpeg',.86);
}

export type NotePageUpdate={number:number;source_id:string;digest:string;deck:string;text:string};

export async function finishedNotePages(project:CourseProject,scope:string,numbers?:number[]) {
  const drafts=await loadEditableDrafts(scope+'/'+project.id);
  if(!drafts)return [];
  const pending:{page:CoursePage;draft:EditablePage;source_id:string;digest:string}[]=[];
  for(const [index,page] of project.pages.entries()) {
    const draft=drafts[index];
    if(!page.image_id||draft?.imageId!==page.image_id||numbers&&!numbers.includes(page.number))continue;
    const visual=JSON.stringify([2,page.title,project.style,draft.background,draft.subjects,draft.texts]);
    const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(visual)));
    const digest=Array.from(hash,value=>value.toString(16).padStart(2,'0')).join('');
    const existing=project.note_pages?.[page.number];
    if(existing?.source_id!==page.image_id||existing.digest!==digest)pending.push({page,draft,source_id:page.image_id,digest});
  }
  const updates:NotePageUpdate[]=[];
  for(const {page,draft,source_id,digest} of pending) {
    const background=await compactBackground(draft.background);
    const blob=await exportEditablePptx({...project,pages:[page]},{0:{...draft,background}},false,{renderOnly:true});
    updates.push({number:page.number,source_id,digest,
      deck:await fileData(new File([blob],'slide.pptx'),'课件页面'),
      text:draft.texts.map(layer=>layer.text.trim()).filter(Boolean).join('\n').slice(0,3000)});
  }
  return updates;
}
