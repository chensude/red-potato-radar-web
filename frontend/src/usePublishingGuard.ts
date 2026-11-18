import { useEffect, useRef } from 'react';
import { registerNavigationGuard } from './ConfirmDialog';

export function usePublishingGuard(dirty:boolean,busy:boolean,message:string) {
  const mounted=useRef(true),released=useRef(false);
  const state=useRef({dirty,busy,message});
  state.current={dirty,busy,message};
  useEffect(()=>{
    mounted.current=true;
    const unregister=registerNavigationGuard(()=>released.current?{dirty:false,busy:false,message:state.current.message}:state.current);
    const unload=(event:BeforeUnloadEvent)=>{
      if(released.current||(!state.current.dirty&&!state.current.busy))return;
      event.preventDefault();event.returnValue='';
    };
    window.addEventListener('beforeunload',unload);
    return()=>{
      mounted.current=false;
      unregister();
      window.removeEventListener('beforeunload',unload);
    };
  },[]);
  return {mounted,release:()=>{released.current=true;}};
}
