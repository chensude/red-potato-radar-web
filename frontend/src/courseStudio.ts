import { useEffect, useRef, useState } from 'react';
import { api, downloadFile, isAbortError } from './api';
import type { DownloadProgress } from './api';
import { usePublishingGuard } from './usePublishingGuard';
export type CoursePage={number:number;title:string;body:string;scene:string;composition:string;image_id?:string};
export type CourseNoteBackground={asset_id:string;mode:'classroom'|'laptop';corners:number[][];prompt:string};
export type CourseNoteCover={asset_id:string;reference_id:string;prompt:string;title?:string;subtitle?:string};
export type CourseScene={id:string;name:string;mode:'classroom'|'laptop';url:string;corners:number[][]};
export type CourseNote={title:string;body:string;tags:string[];page_refs:number[];search_intent:string;issues:string[];images?:string[];image_pages?:number[];image_sources?:string[];image_mode?:string;image_scene_id?:string;image_background_id?:string;image_corners?:number[][];background?:CourseNoteBackground;cover?:CourseNoteCover};
export type CourseJob={id:string;kind:string;status:string;message:string;data:{tasks:Record<string,string>;done:string[];model:string;submitting?:number;index?:number;failed_pages?:string[]}};
export type CompanionTemplate='general'|'class_meeting';
export type ProductionTemplate='general'|'class_meeting';
export type CourseStyle={name:string;description:string;visual_guide?:string};
export type CourseStylePreview=CourseStyle&{preview_url:string;thumbnail_url:string};
export type CompanionKind='lesson_plan'|'script';
export type CourseProject={id:string;version:number;updated_at:string;brief:{title:string;audience:string;grade:string;subject:string;scenario:string;page_count:number;reference_text:string};pages:CoursePage[];style:string;visual_guide?:string;style_parent_id?:string;master_id:string;master_confirmed:boolean;outline_confirmed:boolean;reference_id:string;background_id?:string;courseware_source?:string|null;note_pdf_source?:string;production_template?:ProductionTemplate;style_options?:CourseStyle[];companions?:{lesson_plan:string;script:string;template?:CompanionTemplate};packaging?:{title:string;description:string;editable_pptx?:boolean};keywords:string;notes:CourseNote[];note_count?:number;note_titles?:string[];note_images:string[];note_cover?:CourseNoteCover;note_pages?:Record<number,{source_id:string;asset_id:string;digest:string;text:string}>;note_image_pages?:number[];note_mode?:string;job:CourseJob|null};
export type CourseProps={initialProductId?:string;initialOpportunityId?:string;admin:boolean;draftScope?:string;notify:(s:string)=>void;report:(s:string)=>void;onSelect:(id:string)=>void;onNext:(id:string)=>void};
export type AssetWidth=320|480|960;
const THUMBNAIL_VERSION=2;
export const imageUrl=(id:string,width?:AssetWidth)=>'/api/production/assets/'+id+(width?'?w='+width+'&v='+THUMBNAIL_VERSION:'');
export const working=(p:CourseProject|null)=>!!p?.job&&['queued','running'].includes(p.job.status);
export function stage(p:CourseProject){return !p.outline_confirmed||!p.pages.length?0:!p.master_confirmed?1:!p.pages.every(x=>x.image_id)?2:3;}
export async function fileData(file:File,label='图片'){if(file.size>8*1024*1024)throw new Error(label+'最大8MB');return new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(new Error(label+'读取失败'));r.readAsDataURL(file);});}
export async function downloadPack(p:CourseProject,kind:string,indexes?:number[],onProgress?:(progress:DownloadProgress)=>void){await downloadFile('/production/download',{id:p.id,version:p.version,kind,indexes,reviewed:true},{filename:kind==='notes'?'商品笔记.zip':'商品交付包.zip',onProgress});}
export function companionTitle(kind:CompanionKind,template:CompanionTemplate='general'){
  if(template==='class_meeting')return kind==='lesson_plan'?'教案设计':'逐字稿';
  return kind==='lesson_plan'?'教学设计':'逐页讲稿';
}
export async function downloadCompanion(p:CourseProject,companion:CompanionKind,onProgress?:(progress:DownloadProgress)=>void){await downloadFile('/production/download',{id:p.id,version:p.version,kind:'companion',companion},{filename:companionTitle(companion,p.companions?.template)+'.docx',onProgress});}
export function useCourse(id:string|undefined,report:(s:string)=>void){
  const [projects,setProjects]=useState<CourseProject[]>([]),[project,setProject]=useState<CourseProject|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[busy,setBusy]=useState(false),[dirty,setDirty]=useState(false);
  const mounted=useRef(true),requesting=useRef(false),current=useRef(id);current.current=id;
  const guard=usePublishingGuard(dirty,busy,'还有未保存的修改，确定离开？');
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    let alive=true;const controller=new AbortController();setLoading(true);setProject(null);setDirty(false);setError('');
    const request=id
      ?api<CourseProject>('/production/project?id='+id,undefined,{signal:controller.signal}).then(p=>{if(alive)setProject(p);})
      :api<{projects:CourseProject[]}>('/production/projects',undefined,{signal:controller.signal}).then(r=>{if(alive)setProjects(r.projects);});
    request.catch(e=>{if(alive&&!isAbortError(e))setError((e as Error).message);}).finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;controller.abort();};
  },[id]);
  useEffect(()=>{
    if(!id||!working(project))return;
    let alive=true,timer:number|undefined;const controller=new AbortController();
    const poll=async()=>{try{const p=await api<CourseProject>('/production/project?id='+id,undefined,{signal:controller.signal,timeoutMs:15_000});if(alive&&current.current===id){setProject(p);setError('');}}catch(e){if(alive&&!isAbortError(e))setError((e as Error).message);}finally{if(alive)timer=window.setTimeout(()=>void poll(),2500);}};
    timer=window.setTimeout(()=>void poll(),2500);
    return()=>{alive=false;if(timer!==undefined)window.clearTimeout(timer);controller.abort();};
  },[id,project?.job?.status]);
  async function action(path:string,data:object={}){if(requesting.current)return null;requesting.current=true;setBusy(true);setError('');try{const timeoutMs=['upload','reference','import-courseware','note-pages','refresh-note-media','compose'].includes(path)?120_000:undefined;const p=await api<CourseProject>('/production/'+path,{id:project?.id,version:project?.version,...data},{timeoutMs});if(mounted.current){setProject(p);setDirty(false);}return p;}catch(e){const message=(e as Error).message;if(mounted.current)setError(message);report(message);return null;}finally{requesting.current=false;if(mounted.current)setBusy(false);}}
  function edit(next:CourseProject){
    if(project){
      const briefChanged=JSON.stringify(next.brief)!==JSON.stringify(project.brief);
      const styleChanged=next.style!==project.style||next.visual_guide!==project.visual_guide;
      let pageContentChanged=next.pages.length!==project.pages.length;
      let outlineChanged=briefChanged||next.pages.length!==project.pages.length;
      const pages=next.pages.map((page,index)=>{
        const previous=project.pages[index];
        const changed=!previous||['title','body','scene','composition'].some(key=>page[key as keyof CoursePage]!==previous[key as keyof CoursePage]);
        const textChanged=!previous||page.title!==previous.title||page.body!==previous.body;
        pageContentChanged||=changed;outlineChanged||=textChanged;
        return changed||styleChanged?{...page,image_id:undefined}:page;
      });
      if(briefChanged||pageContentChanged||styleChanged)next={...next,pages,outline_confirmed:outlineChanged?false:next.outline_confirmed,master_confirmed:styleChanged?false:next.master_confirmed,notes:[],note_count:0,note_titles:[],note_images:[],packaging:undefined,...(briefChanged||pageContentChanged?{companions:undefined}:{})};
    }
    setProject(next);setDirty(true);
  }
  return {projects,setProjects,project,setProject,loading,error,setError,busy,dirty,action,edit,guard};
}
