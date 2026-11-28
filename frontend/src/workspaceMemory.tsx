import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { BLOGGER_MONITORING_ENABLED } from './features';

const MemoryScope=createContext('guest');
export function WorkspaceMemory({userId,children}:{userId:number;children:ReactNode}){
  return <MemoryScope.Provider value={String(userId)}>{children}</MemoryScope.Provider>;
}
function read<T>(key:string,initial:T):T{
  try{const raw=sessionStorage.getItem(key);if(raw===null)return initial;const value=JSON.parse(raw);return typeof value===typeof initial&&value!==null?value:initial;}catch{return initial;}
}
// Only view preferences belong here. Credentials, API responses and running actions do not.
export function useViewState<T>(name:string,initial:T):[T,Dispatch<SetStateAction<T>>]{
  const user=useContext(MemoryScope),key=`radar-view-v1:${user}:${name}`;
  const [value,setValue]=useState<T>(()=>read(key,initial));
  useEffect(()=>{try{sessionStorage.setItem(key,JSON.stringify(value));}catch{/* Browsing still works without storage. */}},[key,value]);
  return [value,setValue];
}
export function useListScroll(name:string,ready:boolean){
  const user=useContext(MemoryScope),key=`radar-scroll-v1:${user}:${name}`,ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const el=ref.current;if(!el)return;
    if(ready){const saved=read(key,{top:0,left:0});el.scrollTop=saved.top;el.scrollLeft=saved.left;}
    const save=()=>{if(el.isConnected)try{sessionStorage.setItem(key,JSON.stringify({top:el.scrollTop,left:el.scrollLeft}));}catch{}};
    // Detached elements can report zero; never overwrite the last visible position at unmount.
    el.addEventListener('scroll',save,{passive:true});return()=>el.removeEventListener('scroll',save);
  },[key,ready]);
  return ref;
}

const pages=new Set(['home','opportunities','assets','discovery','keywords','board','collection','content','pending','accounts','settings','logs','add','shops','failed','delisted','bloggers']);
export type WorkspaceRoute={page:string;word?:string;view?:string;opportunity?:string;product?:string;note?:number};
export function readRoute():WorkspaceRoute{
  const [path,query='']=location.hash.replace(/^#\/?/,'').split('?');
  const params=new URLSearchParams(query);
  if(path==='editable-pptx'){
    const product=params.get('product');
    return product&&/^[a-f0-9]{24}$/.test(product)?{page:'assets',product,view:'pptx'}:{page:'assets'};
  }
  if(!BLOGGER_MONITORING_ENABLED&&(path==='bloggers'||path==='board'&&params.get('view')==='bloggers'))return {page:'board',view:'products'};
  const note=Number(params.get('note'));
  return {page:pages.has(path)?path:'home',word:params.get('word')?.slice(0,80)||undefined,view:params.get('view')||undefined,opportunity:/^[a-f0-9]{24}$/.test(params.get('opportunity')||'')?params.get('opportunity')||undefined:undefined,product:/^[a-f0-9]{24}$/.test(params.get('product')||'')?params.get('product')||undefined:undefined,note:Number.isSafeInteger(note)&&note>0?note:undefined};
}
export function routeHash(route:WorkspaceRoute){
  const params=new URLSearchParams();if(route.word)params.set('word',route.word);if(route.view)params.set('view',route.view);if(route.opportunity)params.set('opportunity',route.opportunity);if(route.product)params.set('product',route.product);if(route.note)params.set('note',String(route.note));
  return '#/'+route.page+(params.size?'?'+params:'');
}
export function usePageScroll(page:string,ready:boolean){
  const user=useContext(MemoryScope),key=`radar-page-scroll-v1:${user}:${page}`;
  useEffect(()=>{
    if(!ready)return;
    let restored=false;const target=Number(read(key,0));
    const restore=()=>{if(restored)return;if(document.documentElement.scrollHeight-window.innerHeight>=target){window.scrollTo(0,target);restored=true;}};
    const stop=()=>{restored=true;};
    const save=()=>{if(restored)try{sessionStorage.setItem(key,JSON.stringify(window.scrollY));}catch{}};
    const observer=new ResizeObserver(restore);observer.observe(document.body);restore();
    const timer=window.setTimeout(()=>{if(!restored){window.scrollTo(0,target);restored=true;}},1800);
    window.addEventListener('scroll',save,{passive:true});window.addEventListener('wheel',stop,{passive:true});window.addEventListener('pointerdown',stop,{passive:true});
    return()=>{observer.disconnect();window.clearTimeout(timer);window.removeEventListener('scroll',save);window.removeEventListener('wheel',stop);window.removeEventListener('pointerdown',stop);};
  },[key,ready]);
}
export function PagePosition({page,ready}:{page:string;ready:boolean}){usePageScroll(page,ready);return null;}
