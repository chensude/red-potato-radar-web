import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Copy, ImagePlus, Pencil, Plus, RefreshCw, Search, Smartphone, Trash2, X } from 'lucide-react';
import { api, dateTime } from './api';
import { Empty, Modal } from './components';
import { copyText, phoneUrl } from './publishingHelpers';
import type { CreatorProfile, PublishImage, PublishNote } from './types';

export function PhoneEntry({close}:{close:()=>void}) {
  const [copied,setCopied]=useState(false);
  const local=['localhost','127.0.0.1','::1'].includes(window.location.hostname);
  return <Modal title="手机发布入口" close={close}><div className="phone-entry"><Smartphone size={35}/><h3>把这个地址发给对应的手机</h3><input aria-label="手机发布页地址" readOnly value={phoneUrl()} onFocus={e=>e.target.select()}/><button className="primary" onClick={()=>void copyText(phoneUrl()).then(setCopied)}><Copy size={16}/>{copied?'已复制地址':'复制地址'}</button><p>手机浏览器打开地址，输入“我的账号”中设置的账号名称和发布页密码，即可查看分配给这个账号的笔记。</p>{local&&<p className="publish-warning">当前是本机地址，手机不能直接访问。部署到服务器后，请从服务器页面复制发布入口。</p>}<a href="/publish" target="_blank" rel="noopener noreferrer">在本机查看手机发布页 ↗</a></div></Modal>;
}

function NoteEditor({note,accounts,close,saved}:{note?:PublishNote;accounts:CreatorProfile[];close:()=>void;saved:()=>void}) {
  const [title,setTitle]=useState(note?.title||'');const [body,setBody]=useState(note?.body||'');
  const [copyText,setCopyText]=useState(note?.copy_text||'');const [comment,setComment]=useState(note?.comment||'');const [account,setAccount]=useState(String(note?.account_id||''));
  const [images,setImages]=useState<PublishImage[]>(note?.images||[]);const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');const [progress,setProgress]=useState('');
  const baseline=useRef(JSON.stringify({title:note?.title||'',body:note?.body||'',comment:note?.comment||'',copyText:note?.copy_text||'',account:String(note?.account_id||''),images:note?.images||[]}));
  const changed=JSON.stringify({title,body,comment,copyText,account,images})!==baseline.current;
  const target=accounts.find(a=>String(a.id)===account);
  function cancel(){if(busy)return;if(changed&&!window.confirm('还有未保存的笔记，确认关闭？'))return;close();}
  async function upload(files:FileList|null){
    if(!files?.length||busy)return;
    const selected=Array.from(files);
    if(images.length+selected.length>18){setError('每篇最多18张图片');return;}
    setBusy(true);setError('');
    try{
      for(let index=0;index<selected.length;index++){
        const file=selected[index]!;
        if(file.size>8*1024*1024)throw new Error('单张图片不能超过8MB：'+file.name);
        setProgress(`正在上传图片 ${index+1}/${selected.length}`);
        const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]||'');reader.onerror=()=>reject(new Error('图片读取失败'));reader.readAsDataURL(file);});
        const result=await api<{image:PublishImage}>('/note-image-upload',{data});setImages(old=>[...old,result.image]);
      }
    }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);setProgress('');}
  }
  function move(index:number,offset:number){setImages(old=>{const next=[...old];[next[index],next[index+offset]]=[next[index+offset]!,next[index]!];return next;});}
  async function submit(){if(busy)return;setBusy(true);setError('');try{await api('/note-save',{id:note?.id,expected_version:note?.version,title,body,comment,copy_text:copyText,account_id:Number(account),images:images.map(image=>image.id)});saved();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
  return <Modal title={note?'编辑待发布笔记':'新建待发布笔记'} close={cancel}><form className="publish-editor" onSubmit={e=>{e.preventDefault();void submit();}}><fieldset disabled={busy}>
    <label>发布账号 <span className="required-mark">*</span><select required value={account} onChange={e=>setAccount(e.target.value)}><option value="">选择要在哪台手机发布</option>{accounts.filter(a=>a.status==='active'||a.id===note?.account_id).map(a=><option value={a.id} key={a.id}>{a.name}{a.status==='paused'?'（已暂停）':''}</option>)}</select></label>
    {target&&!target.publish_enabled&&<p className="publish-warning">这个账号还没设置发布页密码，请先在“我的账号”中设置，手机才能登录。</p>}
    <label>笔记标题 <span className="required-mark">*</span><input required maxLength={200} value={title} onChange={e=>setTitle(e.target.value)} placeholder="填写要发到小红书的标题"/></label>
    <label>正文<textarea rows={8} maxLength={20000} value={body} onChange={e=>setBody(e.target.value)} placeholder="正文、话题标签都可以放在这里"/></label>
    <div className="publish-upload-heading"><strong>笔记图片 <small>{images.length}/18</small></strong><label className="button-link"><ImagePlus size={16}/>添加图片<input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={e=>{void upload(e.target.files);e.target.value='';}}/></label></div>
    <p className="publish-help">支持 JPG、PNG、WebP，单张最多8MB；按下方顺序发送给手机。</p>
    <div className="publish-image-grid">{images.map((image,index)=><div key={image.id}><img src={image.url} alt={'笔记图片'+(index+1)}/><span>{index+1}</span><div><button type="button" disabled={index===0} aria-label={'图片'+(index+1)+'前移'} onClick={()=>move(index,-1)}><ArrowUp size={14}/></button><button type="button" disabled={index===images.length-1} aria-label={'图片'+(index+1)+'后移'} onClick={()=>move(index,1)}><ArrowDown size={14}/></button><button type="button" aria-label={'移除图片'+(index+1)} onClick={()=>setImages(old=>old.filter(i=>i.id!==image.id))}><X size={14}/></button></div></div>)}</div>
    <label>文案（单独复制，可选）<textarea rows={4} maxLength={20000} value={copyText} onChange={e=>setCopyText(e.target.value)} placeholder="与正文不同、需要单独复制的文案填在这里；不需要可留空"/></label>
    <label>评论区文案<textarea rows={3} maxLength={5000} value={comment} onChange={e=>setComment(e.target.value)} placeholder="例如补充说明、准备放在评论区的商品链接"/></label>
  </fieldset>{progress&&<p role="status">{progress}</p>}{error&&<p className="creator-error" role="alert">{error}</p>}<div className="creator-form-footer"><button type="button" disabled={busy} onClick={cancel}>取消</button><button className="primary" disabled={busy}><Check size={16}/>{busy?'正在处理…':'保存到待发布'}</button></div></form></Modal>;
}

export default function PendingNotes({admin,notify,report}:{admin:boolean;notify:(s:string)=>void;report:(e:unknown)=>void}) {
  const [notes,setNotes]=useState<PublishNote[]>([]);const [accounts,setAccounts]=useState<CreatorProfile[]>([]);
  const [revision,setRevision]=useState(0);const [loading,setLoading]=useState(true);const [error,setError]=useState('');
  const [query,setQuery]=useState('');const [account,setAccount]=useState('');const [state,setState]=useState('pending');
  const [editing,setEditing]=useState<PublishNote|null|undefined>();const [detail,setDetail]=useState<PublishNote|null>(null);
  const [entry,setEntry]=useState(false);const [busy,setBusy]=useState(false);
  const refresh=()=>setRevision(v=>v+1);
  useEffect(()=>{let alive=true;setLoading(true);setError('');Promise.all([api<{notes:PublishNote[]}>('/notes'),api<{profiles:CreatorProfile[]}>('/accounts')]).then(([n,a])=>{if(alive){setNotes(n.notes);setAccounts(a.profiles);}}).catch(e=>{if(alive)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(alive)setLoading(false);});return()=>{alive=false;};},[revision]);
  // Refresh after the operator returns from another tab or a phone has updated the queue.
  useEffect(()=>{const visible=()=>{if(document.visibilityState==='visible')refresh();};document.addEventListener('visibilitychange',visible);return()=>document.removeEventListener('visibilitychange',visible);},[]);
  const filtered=notes.filter(n=>(!account||String(n.account_id)===account)&&(!state||n.status===state)&&[n.title,n.body,n.copy_text,n.account_name].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  async function change(note:PublishNote,remove=false){
    const target=note.status==='pending'?'published':'pending';
    if(!window.confirm(remove?'确认删除这篇笔记和图片？':target==='published'?'确认已经在小红书发布了这篇笔记？':'恢复待发布后，对应手机会再次看到这篇笔记，确认恢复？'))return;
    setBusy(true);try{await api(remove?'/note-delete':'/note-state',{id:note.id,expected_version:note.version,status:target,confirm:true});setDetail(null);notify(remove?'笔记已删除':target==='published'?'已标记发布':'已恢复待发布');refresh();}catch(e){report(e);refresh();}finally{setBusy(false);}
  }
  return <section className="publishing-desktop"><div className="publish-summary"><button className={state==='pending'?'chosen':''} onClick={()=>setState('pending')}><span>待发布</span><strong>{notes.filter(n=>n.status==='pending').length}</strong><small>写好后分配给对应手机</small></button><button className={state==='published'?'chosen':''} onClick={()=>setState('published')}><span>已发布</span><strong>{notes.filter(n=>n.status==='published').length}</strong><small>由手机或后台人工确认</small></button></div>
    <div className="panel"><div className="publish-tools"><label className="creator-search"><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} aria-label="搜索待发布笔记" placeholder="搜索标题、正文或账号"/></label><select aria-label="筛选发布账号" value={account} onChange={e=>setAccount(e.target.value)}><option value="">全部账号</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select><select aria-label="筛选发布状态" value={state} onChange={e=>setState(e.target.value)}><option value="pending">待发布</option><option value="published">已发布</option><option value="">全部状态</option></select><div className="publish-tools-actions"><button onClick={()=>setEntry(true)}><Smartphone size={16}/>手机发布页</button><button aria-label="刷新笔记" disabled={loading} onClick={refresh}><RefreshCw size={16}/></button>{admin&&<button className="primary" onClick={()=>setEditing(null)}><Plus size={16}/>新建笔记</button>}</div></div>
      {error&&<div className="creator-load-error" role="alert">{error}<button onClick={refresh}>重试</button></div>}
      {loading?<div className="creator-loading">正在读取笔记…</div>:filtered.length?<div className="table-wrap"><table className="publish-table"><thead><tr><th>笔记</th><th>发布账号</th><th>来源</th><th>状态</th><th>入库时间</th><th>发布时间</th><th>操作</th></tr></thead><tbody>{filtered.map(note=><tr key={note.id}><td><button className="publish-note-title" onClick={()=>setDetail(note)}>{note.images[0]?<img src={note.images[0].url} alt=""/>:<span className="publish-note-placeholder"><Pencil size={18}/></span>}<span><strong>{note.title}</strong><small>{note.images.length?`${note.images.length} 张图片`:'文字笔记'}</small></span></button></td><td>{note.account_name||<span className="danger-text">待重新分配账号</span>}{note.account_name&&(!note.publish_enabled||note.account_status!=='active')&&<small className="publish-account-warning">{note.account_status!=='active'?'账号已暂停':'未设置发布密码'}</small>}</td><td>手动录入</td><td><span className={'publish-state '+note.status}>{note.status==='pending'?'待发布':'已发布'}</span></td><td>{dateTime(note.created_at)}</td><td>{dateTime(note.published_at)}</td><td><div className="publish-row-actions">{admin&&<>{note.status==='pending'&&<button disabled={busy} onClick={()=>setEditing(note)}><Pencil size={14}/>编辑</button>}<button disabled={busy} onClick={()=>void change(note)}>{note.status==='pending'?'标记已发布':'恢复待发布'}</button><button className="danger" disabled={busy} aria-label={'删除笔记：'+note.title} onClick={()=>void change(note,true)}><Trash2 size={14}/></button></>}</div></td></tr>)}</tbody></table></div>:<Empty title={state==='published'?'还没有已发布的笔记':'把写好的笔记安排给对应手机'} text="先在“我的账号”设置账号名称和发布页密码，再新建笔记并选择发布账号。手机登录后就能取用。">{admin&&<button className="primary" onClick={()=>setEditing(null)}><Plus size={16}/>新建笔记</button>}</Empty>}
    </div><p className="publish-help">这是电脑与手机之间的内容交接列表；在小红书发布后，请由手机或后台标记“已发布”。</p>
    {editing!==undefined&&<NoteEditor key={editing?.id??'new'} note={editing??undefined} accounts={accounts} close={()=>setEditing(undefined)} saved={()=>{setEditing(undefined);notify('笔记已加入待发布列表');refresh();}}/>}
    {entry&&<PhoneEntry close={()=>setEntry(false)}/>}
    {detail&&<Modal title="笔记预览" close={()=>setDetail(null)}><h3>{detail.title}</h3><p className="publish-help">{detail.account_name||'账号待分配'} · {detail.status==='pending'?'待发布':'已发布'}</p><pre className="publish-preview-body">{detail.body||'未填写正文'}</pre><div className="publish-preview-images">{detail.images.map(image=><img src={image.url} key={image.id} alt="笔记图片"/>)}</div>{detail.copy_text&&<><h4>文案</h4><pre className="publish-preview-body">{detail.copy_text}</pre></>}{detail.comment&&<><h4>评论区文案</h4><pre className="publish-preview-body">{detail.comment}</pre></>}{admin&&detail.status==='pending'&&<button onClick={()=>{setEditing(detail);setDetail(null);}}><Pencil size={15}/>编辑笔记</button>}</Modal>}
  </section>;
}
