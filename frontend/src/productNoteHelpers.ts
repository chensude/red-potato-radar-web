import type { CourseNote, CourseProject } from './courseStudio';
export const noteModes=[['classroom','教室'],['laptop','电脑'],['collage','拼图'],['custom','上传']] as const;
export function noteMedia(p:CourseProject,n:CourseNote){
  return {images:n.images??p.note_images??[],pages:n.image_pages??p.note_image_pages??[],mode:n.image_mode??p.note_mode??'direct',sceneId:n.image_scene_id||'',backgroundId:n.image_background_id||'',corners:n.image_corners||[]};
}
export function canExportNote(p:CourseProject,n:CourseNote){
  const media=noteMedia(p,n);
  return media.images.length>0&&n.page_refs.every(page=>media.pages.includes(page));
}
export function selectedNotePages(pages:number[],required:number[],available:number[]){
  const valid=new Set(available),must=[...new Set(required)].filter(page=>valid.has(page));
  const ordered=[...new Set([...pages,...must])].filter(page=>valid.has(page));
  // Reserve room for every referenced page while retaining the user's image order.
  const optional=ordered.filter(page=>!must.includes(page)).slice(0,Math.max(0,6-must.length));
  return ordered.filter(page=>must.includes(page)||optional.includes(page)).slice(0,6);
}
export function toggleNotePage(pages:number[],number:number,required:number[]){
  if(required.includes(number))return pages;
  return pages.includes(number)?pages.filter(page=>page!==number):pages.length<6?[...pages,number]:pages;
}
export function notePageMatches(page:{number:number;title:string},query:string){
  const normalized=query.trim().toLowerCase();
  if(!normalized)return true;
  const number=normalized.match(/^(?:第\s*)?(\d+)\s*(?:页)?$/);
  return number?page.number===Number(number[1]):page.title.toLowerCase().includes(normalized);
}
