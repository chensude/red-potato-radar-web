import { useEffect, useId, useState } from 'react';
import { CircleHelp, KeyRound, TriangleAlert, Trash2 } from 'lucide-react';
import { Modal } from './components';

type Tone='default'|'warning'|'danger';
type BaseOptions={title?:string;confirmLabel?:string;cancelLabel?:string;tone?:Tone};
type ConfirmOptions=BaseOptions;
type PromptOptions=BaseOptions&{placeholder?:string;initialValue?:string;required?:boolean;maxLength?:number};
type ConfirmRequest={id:number;kind:'confirm';message:string;options:ConfirmOptions;resolve:(value:boolean)=>void};
type PromptRequest={id:number;kind:'prompt';message:string;options:PromptOptions;resolve:(value:string|null)=>void};
type DialogRequest=ConfirmRequest|PromptRequest;

let sequence=0;
const queue:DialogRequest[]=[];
const listeners=new Set<()=>void>();
const current=()=>queue[0]||null;
const emit=()=>listeners.forEach(listener=>listener());
function subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};}
function closeRequest(request:DialogRequest,value:boolean|string|null){
  if(current()?.id!==request.id)return;
  queue.shift();
  if(request.kind==='confirm')request.resolve(Boolean(value));
  else request.resolve(typeof value==='string'?value:null);
  emit();
}
export function confirmAction(message:string,options:ConfirmOptions={}):Promise<boolean>{
  return new Promise(resolve=>{queue.push({id:++sequence,kind:'confirm',message,options,resolve});emit();});
}
export function promptAction(message:string,options:PromptOptions={}):Promise<string|null>{
  return new Promise(resolve=>{queue.push({id:++sequence,kind:'prompt',message,options,resolve});emit();});
}

export type NavigationGuardState={dirty:boolean;busy:boolean;message:string};
const navigationGuards=new Set<()=>NavigationGuardState>();
export function registerNavigationGuard(read:()=>NavigationGuardState){navigationGuards.add(read);return()=>navigationGuards.delete(read);}
let navigationCheck:Promise<boolean>|null=null;
export function confirmNavigation():Promise<boolean>{
  if(navigationCheck)return navigationCheck;
  const states=[...navigationGuards].map(read=>read());
  if(states.some(state=>state.busy))return Promise.resolve(false);
  const dirty=states.find(state=>state.dirty);
  if(!dirty)return Promise.resolve(true);
  navigationCheck=confirmAction(dirty.message,{title:'放弃未保存的修改？',confirmLabel:'放弃修改',tone:'danger'}).finally(()=>{navigationCheck=null;});
  return navigationCheck;
}

export function ConfirmDialogHost(){
  const [request,setRequest]=useState<DialogRequest|null>(current),[value,setValue]=useState('');
  const messageId=useId();
  useEffect(()=>subscribe(()=>setRequest(current())),[]);
  useEffect(()=>setValue(request?.kind==='prompt'?request.options.initialValue||'':''),[request?.id]);
  if(!request)return null;
  const options=request.options,tone=options.tone||'default',prompt=request.kind==='prompt';
  const title=options.title||(prompt?'需要补充信息':tone==='danger'?'请确认删除':'请确认操作');
  const cancel=()=>closeRequest(request,prompt?null:false);
  const submit=()=>{if(prompt){const next=value.trim();if(request.options.required&&!next)return;closeRequest(request,next);}else closeRequest(request,true);};
  const Icon=prompt?KeyRound:tone==='danger'?Trash2:tone==='warning'?TriangleAlert:CircleHelp;
  return <Modal key={request.id} title={title} close={cancel} compact alert={!prompt&&tone!=='default'} describedBy={messageId}><div className={'app-confirm app-confirm-'+tone}>
    <div className="app-confirm-summary"><div className="app-confirm-icon" aria-hidden="true"><Icon size={21}/></div><p id={messageId} className="app-confirm-message">{request.message}</p></div>
    {prompt&&<label className="app-confirm-input">任务编号<input data-autofocus required={!!request.options.required} value={value} maxLength={request.options.maxLength||200} placeholder={request.options.placeholder||'请输入'} onChange={event=>setValue(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();submit();}}}/></label>}
    <div className="app-confirm-actions"><button data-autofocus={!prompt||undefined} onClick={cancel}>{options.cancelLabel||'取消'}</button><button className={tone==='danger'?'app-confirm-submit app-confirm-danger':'app-confirm-submit primary'} disabled={prompt&&!!request.options.required&&!value.trim()} onClick={submit}>{options.confirmLabel||(prompt?'确认使用':'确定')}</button></div>
  </div></Modal>;
}
