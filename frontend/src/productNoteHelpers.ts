import type { CourseNote, CourseProject } from './courseStudio';
export const noteModes=[['classroom','教室投影'],['laptop','电脑展示'],['collage','页面拼图'],['direct','原页图片'],['custom','自定义换屏']] as const;
export function noteMedia(p:CourseProject,n:CourseNote){
  return {images:n.images??p.note_images??[],pages:n.image_pages??p.note_image_pages??[],mode:n.image_mode??p.note_mode??'direct'};
}
export function canExportNote(p:CourseProject,n:CourseNote){
  const media=noteMedia(p,n);
  return media.images.length>0&&n.page_refs.every(page=>media.pages.includes(page));
}
