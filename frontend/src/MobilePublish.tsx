import { useEffect, useState } from 'react';
import { ArrowLeft, Check, Copy, Download, LogOut, RefreshCw, Smartphone } from 'lucide-react';
import { dateTime } from './api';
import { copyText } from './publishingHelpers';
import type { PublishNote } from './types';

type PhoneUser={account_id:number;name:string;csrf:string};
class PhoneError extends Error{constructor(message:string,public status:number){super(message);}}
async function request<T>(path:string,body?:object,csrf=''):Promise<T>{
  const response=await fetch('/api/publish'+path,{method:body?'POST':'GET',credentials:'same-origin',headers:body?{'Content-Type':'application/json','X-CSRF-Token':csrf}:undefined,body:body?JSON.stringify(body):undefined});
  const data=await response.json();if(!response.ok)throw new PhoneError(data.error||'请求失败',response.status);return data as T;
}

export default function MobilePublish(){
  const [user,setUser]=useState<PhoneUser|null>(null);const [boot,setBoot]=useState(false);const [notes,setNotes]=useState<PublishNote[]>([]);
  const [name,setName]=useState('');const [password,setPassword]=useState('');const [error,setError]=useState('');const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);const [state,setState]=useState<'pending'|'published'>('pending');const [selected,setSelected]=useState<number|null>(null);
  useEffect(()=>{document.title='手机发布页 · 小红书工作台';let alive=true;request<PhoneUser>('/me').then(async u=>{const result=await request<{notes:PublishNote[]}>('/notes');if(alive){setUser(u);setNotes(result.notes);}}).catch(e=>{if(alive&&(!(e instanceof PhoneError)||e.status!==401))setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(alive)setBoot(true);});return()=>{alive=false;};},[]);
  function fail(e:unknown){if(e instanceof PhoneError&&e.status===401){setUser(null);setNotes([]);setSelected(null);}setError(e instanceof Error?e.message:String(e));}
  async function refresh(){setBusy(true);setError('');try{const current=await request<PhoneUser>('/me');const result=await request<{notes:PublishNote[]}>('/notes');setUser(current);setNotes(result.notes);}catch(e){fail(e);}finally{setBusy(false);}}
  async function login(){setBusy(true);setError('');try{await request('/login',{name,password});setPassword('');const current=await request<PhoneUser>('/me');const result=await request<{notes:PublishNote[]}>('/notes');setUser(current);setNotes(result.notes);setState('pending');}catch(e){fail(e);}finally{setBusy(false);}}
  async function logout(){if(!user)return;setBusy(true);setError('');try{await request('/logout',{},user.csrf);setUser(null);setNotes([]);setSelected(null);setPassword('');}catch(e){fail(e);}finally{setBusy(false);}}
  async function copy(value:string){const ok=await copyText(value);setMessage(ok?'已复制，切换到小红书粘贴即可':'请长按下方文案，选择文字后复制');}
  async function complete(note:PublishNote){if(!user||!window.confirm('确认这篇笔记已经在小红书发布？这里只记录发布状态。'))return;setBusy(true);setError('');try{await request('/complete',{id:note.id,expected_version:note.version,status:'published',confirm:true},user.csrf);const result=await request<{notes:PublishNote[]}>('/notes');setNotes(result.notes);setSelected(null);setMessage('已标记发布，待发布列表已更新');}catch(e){fail(e);}finally{setBusy(false);}}
  const note=notes.find(n=>n.id===selected);
  const filtered=notes.filter(n=>n.status===state);
  return <div className="phone-publish"><div className="phone-publish-container">
    <header className="phone-publish-header"><div><img src="/icon.svg" alt=""/><strong>手机发布页</strong></div>{user&&<button aria-label="退出发布账号" disabled={busy} onClick={()=>void logout()}><LogOut size={18}/></button>}</header>
    {!boot?<div className="phone-empty">正在打开发布页…</div>:!user?<section className="phone-login"><span className="phone-login-icon"><Smartphone size={28}/></span><h1>登录这台手机的账号</h1><p>取用电脑准备好的笔记，发布时更省心。</p><form onSubmit={e=>{e.preventDefault();void login();}}><label>账号名称<input autoComplete="username" required maxLength={80} value={name} onChange={e=>setName(e.target.value)} placeholder="后台“我的账号”中的名称"/></label><label>发布页密码<input autoComplete="current-password" type="password" required maxLength={256} value={password} onChange={e=>setPassword(e.target.value)} placeholder="后台设置的手机发布页密码"/></label>{error&&<p className="creator-error" role="alert">{error}</p>}<button className="primary" disabled={busy}>{busy?'正在登录…':'查看我的笔记'}</button></form><p className="phone-login-footnote">使用工作台发布密码，无需输入小红书账号密码。</p></section>:<>
      <div className="phone-account"><span>{Array.from(user.name)[0]}</span><div><small>当前发布账号</small><strong>{user.name}</strong></div><button aria-label="刷新手机笔记" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={18}/></button></div>
      {error&&<p className="creator-error" role="alert">{error}</p>}{message&&<button className="phone-message" onClick={()=>setMessage('')} role="status">{message}</button>}
      {note?<article className="phone-note-detail"><button className="phone-back" onClick={()=>{setSelected(null);setMessage('');}}><ArrowLeft size={16}/>返回列表</button><div className="phone-note-account">这篇笔记将发布到：<strong>{user.name}</strong></div><h1>{note.title}</h1><button className="phone-copy" onClick={()=>void copy(note.title)}><Copy size={16}/>复制标题</button>
        <section className="phone-content-block"><div><h2>正文</h2><button disabled={!note.body} onClick={()=>void copy(note.body)}><Copy size={15}/>复制正文</button></div><pre>{note.body||'未填写正文'}</pre></section>
        {note.images.length>0&&<section className="phone-content-block"><div><h2>笔记图片 <small>{note.images.length} 张</small></h2></div><p className="publish-help">按编号保存图片。若浏览器没有保存到相册，请点开图片后长按保存，再切换到小红书发布。</p><div className="phone-images">{note.images.map((image,index)=><div key={image.id}><a href={image.url} target="_blank" rel="noopener noreferrer"><img src={image.url} alt={'第'+(index+1)+'张笔记图片'}/></a><a className="button-link" href={image.url+'?download=1'} download><Download size={14}/>保存第 {index+1} 张</a></div>)}</div></section>}
        {note.comment&&<section className="phone-content-block"><div><h2>评论区文案</h2><button onClick={()=>void copy(note.comment)}><Copy size={15}/>复制评论</button></div><pre>{note.comment}</pre></section>}
        <p className="phone-publish-reminder">复制文案并准备好图片后，切换到小红书 App 手动发布。发完后回到这里做个标记。</p>
        {note.status==='pending'?<button className="primary phone-complete" disabled={busy} onClick={()=>void complete(note)}><Check size={18}/>{busy?'正在更新…':'我已在小红书发布'}</button>:<p className="phone-published">已发布 · {dateTime(note.published_at)}</p>}
      </article>:<><div className="phone-tabs"><button className={state==='pending'?'chosen':''} onClick={()=>setState('pending')}>待发布 <strong>{notes.filter(n=>n.status==='pending').length}</strong></button><button className={state==='published'?'chosen':''} onClick={()=>setState('published')}>已发布 <strong>{notes.filter(n=>n.status==='published').length}</strong></button></div><div className="phone-note-list">{filtered.length?filtered.map(n=><button key={n.id} className="phone-note-card" onClick={()=>{setSelected(n.id);setError('');setMessage('');window.scrollTo({top:0});}}>{n.images[0]&&<img src={n.images[0].url} alt=""/>}<span><strong>{n.title}</strong><small>{n.images.length?`${n.images.length} 张图片 · `:''}{dateTime(n.created_at)}</small><span className={'publish-state '+n.status}>{n.status==='pending'?'查看并发布':'查看已发布笔记'}</span></span></button>):<div className="phone-empty"><Check size={30}/><h2>{state==='pending'?'暂时没有待发布笔记':'还没有已发布记录'}</h2><p>{state==='pending'?'电脑后台为这个账号安排笔记后，点右上角刷新就能看到。':'在小红书发布后，回来标记即可。'}</p></div>}</div></>}
    </>}
    <footer className="phone-footer">小红书工作台 · 内容交接，手机手动发布</footer>
  </div></div>;
}
