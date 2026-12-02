import type { CourseNote, CourseProject } from './courseStudio';
export const noteModes=[['classroom','教室'],['laptop','电脑'],['collage','拼图'],['custom','上传']] as const;
export const MAX_NOTE_PAGES=6;
export function noteMedia(p:CourseProject,n:CourseNote){
  return {images:n.images??p.note_images??[],pages:n.image_pages??p.note_image_pages??[],mode:n.image_mode??p.note_mode??'direct',sceneId:n.image_scene_id||'',backgroundId:n.image_background_id||'',corners:n.image_corners||[]};
}
export function canExportNote(p:CourseProject,n:CourseNote){
  const media=noteMedia(p,n);
  return media.images.length>0&&(!!n.image_sources?.length||n.page_refs.every(page=>media.pages.includes(page)));
}
export function notePageImage(project:CourseProject,page:CourseProject['pages'][number]){
  const snapshot=project.note_pages?.[page.number];
  return snapshot&&snapshot.source_id===page.image_id?snapshot.asset_id:page.image_id;
}
export function noteMediaNeedsRefresh(project:CourseProject,note:CourseNote){
  const pages=noteMedia(project,note).pages;
  const first=project.pages[0];
  if(!first?.image_id)return false;
  const ordered=[first.number,...pages.filter(number=>number!==first.number)];
  const expected=ordered.map(number=>{
    const page=project.pages.find(page=>page.number===number);
    return page&&notePageImage(project,page);
  });
  const cover=note.cover??project.note_cover;
  if(cover?.asset_id)expected[0]=cover.asset_id;
  return expected.join(',')!==note.image_sources?.join(',');
}
export function selectedNotePages(pages:number[],suggested:number[],available:number[],first?:number){
  const valid=new Set(available);
  const saved=pages.filter(page=>valid.has(page));
  return [...new Set([...(first===undefined?[]:[first]),...(saved.length?saved:suggested)])]
    .filter(page=>valid.has(page)).slice(0,MAX_NOTE_PAGES);
}
export function toggleNotePage(pages:number[],number:number,first?:number){
  if(number===first)return pages;
  return pages.includes(number)?pages.filter(page=>page!==number):pages.length<MAX_NOTE_PAGES?[...pages,number]:pages;
}
export function notePageMatches(page:{number:number;title:string},query:string){
  const normalized=query.trim().toLowerCase();
  if(!normalized)return true;
  const number=normalized.match(/^(?:第\s*)?(\d+)\s*(?:页)?$/);
  return number?page.number===Number(number[1]):page.title.toLowerCase().includes(normalized);
}
