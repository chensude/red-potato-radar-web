import { useEffect, useRef } from 'react';

export function usePublishingGuard(dirty:boolean,busy:boolean,message:string) {
  const mounted=useRef(true),released=useRef(false);
  const state=useRef({dirty,busy,message});
  state.current={dirty,busy,message};
  useEffect(()=>{
    mounted.current=true;
    const navigate=(event:Event)=>{
      if(event.defaultPrevented||released.current)return;
      if(state.current.busy||(state.current.dirty&&!window.confirm(state.current.message)))event.preventDefault();
    };
    const unload=(event:BeforeUnloadEvent)=>{
      if(released.current||(!state.current.dirty&&!state.current.busy))return;
      event.preventDefault();event.returnValue='';
    };
    window.addEventListener('radar-before-navigate',navigate);
    window.addEventListener('beforeunload',unload);
    return()=>{
      mounted.current=false;
      window.removeEventListener('radar-before-navigate',navigate);
      window.removeEventListener('beforeunload',unload);
    };
  },[]);
  return {mounted,release:()=>{released.current=true;}};
}
