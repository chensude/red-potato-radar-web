import { useEffect, useRef, useState } from 'react';
import { api, isAbortError } from './api';
import { usePublishingGuard } from './usePublishingGuard';
export type CoursePage={number:number;title:string;body:string;scene:string;composition:string;image_id?:string};
export type CourseNoteBackground={asset_id:string;mode:'classroom'|'laptop';corners:number[][];prompt:string};
export type CourseScene={id:string;name:string;mode:'classroom'|'laptop';url:string;corners:number[][]};
export type CourseNote={title:string;body:string;tags:string[];page_refs:number[];search_intent:string;issues:string[];images?:string[];image_pages?:number[];image_mode?:string;image_scene_id?:string;image_background_id?:string;image_corners?:number[][];background?:CourseNoteBackground};
export type CourseJob={id:string;kind:string;status:string;message:string;data:{tasks:Record<string,string>;done:string[];model:string;submitting?:number}};
export type CourseProject={id:string;version:number;updated_at:string;brief:{title:string;audience:string;grade:string;subject:string;scenario:string;page_count:number;reference_text:string};pages:CoursePage[];style:string;master_id:string;master_confirmed:boolean;outline_confirmed:boolean;reference_id:string;background_id?:string;companions?:{lesson_plan:string;script:string};packaging?:{title:string;description:string};keywords:string;notes:CourseNote[];note_count?:number;note_titles?:string[];note_images:string[];note_image_pages?:number[];note_mode?:string;job:CourseJob|null};
export type CourseProps={initialProductId?:string;initialOpportunityId?:string;admin:boolean;notify:(s:string)=>void;report:(s:string)=>void;onSelect:(id:string)=>void;onNext:(id:string)=>void};
export type AssetWidth=320|480;
const THUMBNAIL_VERSION=2;
export const imageUrl=(id:string,width?:AssetWidth)=>'/api/production/assets/'+id+(width?'?w='+width+'&v='+THUMBNAIL_VERSION:'');
export const working=(p:CourseProject|null)=>!!p?.job&&['queued','running'].includes(p.job.status);
export function stage(p:CourseProject){return !p.outline_confirmed||!p.pages.length?0:!p.master_confirmed?1:!p.pages.every(x=>x.scene.trim()&&x.composition.trim())?2:!p.pages.every(x=>x.image_id)?3:4;}
export async function fileData(file:File){if(file.size>8*1024*1024)throw new Error('图片最大8MB');return new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(new Error('图片读取失败'));r.readAsDataURL(file);});}
async function downloadResult(body:object,fallbackMime:string){const result=await api<{data:string;filename:string;mime?:string}>('/production/export',body,{timeoutMs:120_000});const raw=atob(result.data),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0)),url=URL.createObjectURL(new Blob([bytes],{type:result.mime||fallbackMime}));const a=document.createElement('a');a.href=url;a.download=result.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);}
export async function downloadPack(p:CourseProject,kind:string,indexes?:number[]){await downloadResult({id:p.id,version:p.version,kind,indexes,reviewed:true},'application/zip');}
export async function downloadCompanion(p:CourseProject,companion:'lesson_plan'|'script'){await downloadResult({id:p.id,version:p.version,kind:'companion',companion},'application/vnd.openxmlformats-officedocument.wordprocessingml.document');}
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
  async function action(path:string,data:object={}){if(requesting.current)return null;requesting.current=true;setBusy(true);setError('');try{const timeoutMs=['upload','reference'].includes(path)?120_000:undefined;const p=await api<CourseProject>('/production/'+path,{id:project?.id,version:project?.version,...data},{timeoutMs});if(mounted.current){setProject(p);setDirty(false);}return p;}catch(e){const message=(e as Error).message;if(mounted.current)setError(message);report(message);return null;}finally{requesting.current=false;if(mounted.current)setBusy(false);}}
  function edit(next:CourseProject){
    if(project){
      const briefChanged=JSON.stringify(next.brief)!==JSON.stringify(project.brief);
      const styleChanged=next.style!==project.style;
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
