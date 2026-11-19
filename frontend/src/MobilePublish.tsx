import { useEffect, useState } from 'react';
import { AlignLeft, Check, ChevronDown, ChevronUp, Download, Heading, LogOut, MessageCircle, PenLine, RefreshCw, Share2, Smartphone } from 'lucide-react';
import { dateTime } from './api';
import { confirmAction } from './ConfirmDialog';
import { copyText } from './publishingHelpers';
import PhoneShareSheet from './PhoneShareSheet';
import type { PublishNote } from './types';

type PhoneUser={account_id:number;name:string;csrf:string};
class PhoneError extends Error{constructor(message:string,public status:number){super(message);}}
async function request<T>(path:string,body?:object,csrf=''):Promise<T>{
  const url=new URL('/api/publish'+path,window.location.href);
  const workspace=new URLSearchParams(window.location.search).get('workspace');
  if(workspace)url.searchParams.set('workspace',workspace);
  const response=await fetch(url.pathname+url.search,{method:body?'POST':'GET',credentials:'same-origin',headers:body?{'Content-Type':'application/json','X-CSRF-Token':csrf}:undefined,body:body?JSON.stringify(body):undefined});
  const data=await response.json();
  if(!response.ok)throw new PhoneError(data.error||'请求失败',response.status);
  return data as T;
}

function NoteCard({note,index,expanded,toggle,busy,complete,share}:{
  note:PublishNote;index:number;expanded:boolean;toggle:()=>void;busy:boolean;complete:()=>void;share:()=>void;
}){
  const [message,setMessage]=useState('');
  const actions=[{label:'标题',value:note.title,icon:Heading},{label:'正文',value:note.body,icon:AlignLeft},
    ...(note.copy_text?[{label:'文案',value:note.copy_text,icon:PenLine}]:[]),{label:'评论',value:note.comment,icon:MessageCircle}];
  async function copy(label:string,value:string){
    const success=await copyText(value);
    setMessage(success?label+'已复制':`请展开预览，长按${label}文字复制。`);
    if(!success&&!expanded)toggle();
  }
  return <article className="phone-note-card" aria-label={note.title}>
    <div className="phone-card-heading"><span className="phone-card-number">{index+1}</span><div><h2>{note.title}</h2><small>{dateTime(note.created_at)} 入库{note.images.length?` · ${note.images.length} 张图片`:''}</small></div>
      <button className={'phone-card-state '+note.status} disabled={busy||note.status==='published'} onClick={complete}>{note.status==='published'?'已发布':'标记已发布'}</button>
    </div>
    <button className="primary phone-card-share" disabled={busy} onClick={share}><Share2 size={17}/>分享{note.images.length?'图片':'文字'}到小红书</button>
    <div className={'phone-copy-actions '+(actions.length===3?'three':'')} aria-label="复制文字">{actions.map(({label,value,icon:Icon})=><button key={label} disabled={!value} aria-label={'复制'+label} title={!value?'尚未填写'+label:undefined} onClick={()=>void copy(label,value)}><Icon size={21}/><span>{label}</span></button>)}</div>
    {message&&<p className="phone-card-message" role="status">{message}</p>}
    <button className="phone-preview-toggle" aria-expanded={expanded} onClick={toggle}>{expanded?'收起内容':'预览内容'}{expanded?<ChevronUp size={15}/>:<ChevronDown size={15}/>}</button>
    {expanded&&<div className="phone-card-preview">
      {actions.map(({label,value})=><section className="phone-preview-text" key={label}><h3>{label}</h3><pre>{value||'尚未填写'}</pre></section>)}
      {note.images.length>0&&<section className="phone-preview-text"><h3>笔记图片</h3><details className="phone-save-fallback"><summary>逐张保存图片（备用）</summary><div className="phone-images">{note.images.map((image,imageIndex)=><div key={image.id}><a href={image.url} target="_blank" rel="noopener noreferrer"><img src={image.url} alt={'第'+(imageIndex+1)+'张笔记图片'}/></a><a className="button-link" href={image.url+'?download=1'} download><Download size={14}/>保存第 {imageIndex+1} 张</a></div>)}</div><p>若没有保存到相册，点开图片后长按保存。</p></details></section>}
      <p className="phone-card-reminder">发布账号：{note.account_name}。在小红书确认发布后，回来点“标记已发布”。</p>
    </div>}
  </article>;
}

export default function MobilePublish(){
  const [user,setUser]=useState<PhoneUser|null>(null);
  const [boot,setBoot]=useState(false);const [notes,setNotes]=useState<PublishNote[]>([]);
  const [name,setName]=useState('');const [password,setPassword]=useState('');const [error,setError]=useState('');const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);const [state,setState]=useState<'pending'|'published'>('pending');const [expanded,setExpanded]=useState<number|null>(null);
  const [sharingId,setSharingId]=useState<number|null>(null);
  useEffect(()=>{
    document.title='手机发布页 · 小红书工作台';let alive=true;
    request<PhoneUser>('/me').then(async u=>{
      const result=await request<{notes:PublishNote[]}>('/notes');
      if(alive){setUser(u);setNotes(result.notes);}
    }).catch(e=>{if(alive&&(!(e instanceof PhoneError)||e.status!==401))setError(e instanceof Error?e.message:String(e));})
      .finally(()=>{if(alive)setBoot(true);});
    return()=>{alive=false;};
  },[]);
  function expired(){setUser(null);setNotes([]);setExpanded(null);setSharingId(null);setError('发布登录已失效，请重新登录。');}
  function fail(e:unknown){if(e instanceof PhoneError&&e.status===401)expired();setError(e instanceof Error?e.message:String(e));}
  async function refresh(){
    setBusy(true);setError('');
    try{const current=await request<PhoneUser>('/me');const result=await request<{notes:PublishNote[]}>('/notes');setUser(current);setNotes(result.notes);}
    catch(e){fail(e);}finally{setBusy(false);}
  }
  async function login(){
    setBusy(true);setError('');
    try{await request('/login',{name,password});setPassword('');const current=await request<PhoneUser>('/me');const result=await request<{notes:PublishNote[]}>('/notes');setUser(current);setNotes(result.notes);setState('pending');}
    catch(e){fail(e);}finally{setBusy(false);}
  }
  async function logout(){
    if(!user)return;setBusy(true);setError('');
    try{await request('/logout',{},user.csrf);setUser(null);setNotes([]);setExpanded(null);setSharingId(null);setPassword('');}
    catch(e){fail(e);}finally{setBusy(false);}
  }
  async function complete(note:PublishNote){
    if(!user||!await confirmAction('请确认这篇笔记已经在小红书发布。这里只记录发布状态，不会代替实际发布。',{title:'标记为已发布？',confirmLabel:'确认已发布'}))return;
    setBusy(true);setError('');
    try{await request('/complete',{id:note.id,expected_version:note.version,status:'published',confirm:true},user.csrf);const result=await request<{notes:PublishNote[]}>('/notes');setNotes(result.notes);setExpanded(null);setMessage('已标记发布，待发布列表已更新');}
    catch(e){fail(e);}finally{setBusy(false);}
  }
  const filtered=notes.filter(n=>n.status===state);
  const pending=notes.filter(n=>n.status==='pending').length;
  const sharingNote=notes.find(n=>n.id===sharingId);
  return <div className="phone-publish phone-publish-cards"><div className="phone-publish-container">
    <header className="phone-publish-header">{user?<><div className="phone-current-account"><strong>{user.name}</strong><small>发布账号 · {pending} 篇待发布</small></div><div className="phone-header-actions"><button aria-label="刷新手机笔记" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={18}/></button><button aria-label="退出发布账号" disabled={busy} onClick={()=>void logout()}><LogOut size={16}/><span>退出</span></button></div></>:<div><img src="/icon.svg" alt=""/><strong>手机发布页</strong></div>}</header>
    {!boot?<div className="phone-empty">正在打开发布页…</div>:!user?<section className="phone-login"><span className="phone-login-icon"><Smartphone size={28}/></span><h1>登录这台手机的账号</h1><p>取用电脑准备好的笔记，发布时更省心。</p><form onSubmit={e=>{e.preventDefault();void login();}}><label>账号名称<input autoComplete="username" required maxLength={80} value={name} onChange={e=>setName(e.target.value)} placeholder="后台“我的账号”中的名称"/></label><label>发布页密码<input autoComplete="current-password" type="password" required maxLength={256} value={password} onChange={e=>setPassword(e.target.value)} placeholder="后台设置的手机发布页密码"/></label>{error&&<p className="creator-error" role="alert">{error}</p>}<button className="primary" disabled={busy}>{busy?'正在登录…':'查看我的笔记'}</button></form><p className="phone-login-footnote">使用工作台发布密码，无需输入小红书账号密码。</p></section>:<>
      {error&&<p className="creator-error" role="alert">{error}</p>}{message&&<button className="phone-message" onClick={()=>setMessage('')} role="status">{message}</button>}
      <div className="phone-tabs"><button className={state==='pending'?'chosen':''} onClick={()=>{setState('pending');setExpanded(null);}}>待发布 <strong>{pending}</strong></button><button className={state==='published'?'chosen':''} onClick={()=>{setState('published');setExpanded(null);}}>已发布 <strong>{notes.length-pending}</strong></button></div>
      <div className="phone-note-list">{filtered.length?filtered.map((note,index)=><NoteCard key={note.id} note={note} index={index} expanded={expanded===note.id} toggle={()=>setExpanded(old=>old===note.id?null:note.id)} busy={busy} complete={()=>void complete(note)} share={()=>setSharingId(note.id)}/>):<div className="phone-empty"><Check size={30}/><h2>{state==='pending'?'暂时没有待发布笔记':'还没有已发布记录'}</h2><p>{state==='pending'?'电脑后台为这个账号安排笔记后，点右上角刷新就能看到。':'在小红书发布后，回来标记即可。'}</p></div>}</div>
    </>}
    <footer className="phone-footer">小红书工作台 · 内容交接，手机手动发布</footer>
  </div>{user&&sharingNote&&<PhoneShareSheet key={sharingNote.id+':'+sharingNote.version} note={sharingNote} close={()=>setSharingId(null)} expired={expired}/>}</div>;
}
