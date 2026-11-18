import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Check, Copy, ImagePlus, Pencil, Plus, Search, Smartphone, Trash2, X } from 'lucide-react';
import { api, dateTime } from './api';
import { Empty, Modal } from './components';
import { confirmAction } from './ConfirmDialog';
import { copyText, phoneUrl } from './publishingHelpers';
import PublishFeedbackEditor, { FeedbackSummary } from './PublishFeedbackEditor';
import { usePublishingGuard } from './usePublishingGuard';
import type { CreatorProfile, PublishImage, PublishNote } from './types';

type Direction = {id:string;title:string;status:string};
type DraftSeed = {title:string;body:string;opportunity_id:string;opportunity_title:string};
type DirectionDetail = Direction & {
  target_audience?:string;problem?:string;
  plan?:{audience?:string;deliverables?:string;price?:string;difference?:string};
  analysis?:{target_audience?:string;problem?:string;package?:string[];hook?:string};
};
function directionDraft(direction:DirectionDetail):DraftSeed {
  const audience=direction.plan?.audience||direction.target_audience||direction.analysis?.target_audience||'';
  const deliverables=direction.plan?.deliverables||direction.analysis?.package?.join('、')||'';
  const problem=direction.problem||direction.analysis?.problem||'';
  const lines=[
    '[开头：用一个真实场景说清楚遇到的困难]',
    audience&&`适合人群：${audience}`,problem&&`想解决的问题：${problem}`,
    '', '[正文：展示自己制作的样例，说明怎么使用]',
    deliverables&&`准备交付：${deliverables}`,
    direction.plan?.difference&&`与常见资料的区别：${direction.plan.difference}`,
    direction.plan?.price&&`计划价格（发布前确认）：${direction.plan.price}`,
    '', '[结尾：说明适合谁、不适合谁，以及真实的交付方式]',
  ];
  return {title:direction.title.slice(0,200),body:lines.filter(line=>line!==undefined).join('\n'),opportunity_id:direction.id,opportunity_title:direction.title};
}

export function PhoneEntry({close}:{close:()=>void}) {
  const [copied,setCopied]=useState(false);
  const local=['localhost','127.0.0.1','::1'].includes(window.location.hostname);
  return <Modal title="手机发布入口" close={close}><div className="phone-entry"><Smartphone size={35}/><h3>把这个地址发给对应的手机</h3><input aria-label="手机发布页地址" readOnly value={phoneUrl()} onFocus={e=>e.target.select()}/><button className="primary" onClick={()=>void copyText(phoneUrl()).then(setCopied)}><Copy size={16}/>{copied?'已复制地址':'复制地址'}</button><p>手机浏览器打开地址，输入“我的账号”中设置的账号名称和发布页密码，即可查看分配给这个账号的笔记。</p>{local&&<p className="publish-warning">当前是本机地址，手机不能直接访问。部署到服务器后，请从服务器页面复制发布入口。</p>}<a href="/publish" target="_blank" rel="noopener noreferrer">在本机查看手机发布页 ↗</a></div></Modal>;
}

function NoteEditor({note,seed,accounts,directions,directionError,close,saved}:{
  note?:PublishNote;seed?:DraftSeed;accounts:CreatorProfile[];directions:Direction[];directionError:string;close:()=>void;saved:(note:PublishNote)=>void;
}) {
  const [title,setTitle]=useState(note?.title||seed?.title||'');const [body,setBody]=useState(note?.body||seed?.body||'');
  const [copyText,setCopyText]=useState(note?.copy_text||'');const [comment,setComment]=useState(note?.comment||'');const [account,setAccount]=useState(String(note?.account_id||''));
  const [opportunity,setOpportunity]=useState(note?.opportunity_id||seed?.opportunity_id||'');
  const [images,setImages]=useState<PublishImage[]>(note?.images||[]);const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');const [progress,setProgress]=useState('');
  const baseline=useRef(JSON.stringify({title,body,comment,copyText,account,images,opportunity}));
  const changed=JSON.stringify({title,body,comment,copyText,account,images,opportunity})!==baseline.current;
  const guard=usePublishingGuard(changed,busy,'笔记还未保存，确认离开？');
  const target=accounts.find(a=>String(a.id)===account);
  async function cancel(){if(busy)return;if(changed&&!await confirmAction('当前笔记还有未保存的修改，关闭后这些修改会丢失。',{title:'放弃未保存的笔记？',confirmLabel:'放弃修改',tone:'danger'}))return;guard.release();close();}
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
        if(!guard.mounted.current)return;
        const result=await api<{image:PublishImage}>('/note-image-upload',{data});if(!guard.mounted.current)return;setImages(old=>[...old,result.image]);
      }
    }catch(e){if(guard.mounted.current)setError(e instanceof Error?e.message:String(e));}finally{if(guard.mounted.current){setBusy(false);setProgress('');}}
  }
  function move(index:number,offset:number){setImages(old=>{const next=[...old];[next[index],next[index+offset]]=[next[index+offset]!,next[index]!];return next;});}
  async function submit(){if(busy)return;setBusy(true);setError('');try{const result=await api<{note:PublishNote}>('/note-save',{id:note?.id,expected_version:note?.version,title,body,comment,copy_text:copyText,account_id:Number(account),images:images.map(image=>image.id),opportunity_id:opportunity||null});if(guard.mounted.current){guard.release();saved(result.note);}}catch(e){if(guard.mounted.current)setError(e instanceof Error?e.message:String(e));}finally{if(guard.mounted.current)setBusy(false);}}
  return <Modal title={note?'编辑笔记':seed?'写测试笔记':'写一篇笔记'} close={cancel}><form className="publish-editor" onSubmit={e=>{e.preventDefault();void submit();}}>
    {seed&&<p className="publish-warning">已带入产品方向，下面是可修改的写作提纲。请补充真实样例，保存不会自动发布。</p>}
    <fieldset disabled={busy}>
      <label>测试哪个产品方向<select value={opportunity} onChange={e=>setOpportunity(e.target.value)}><option value="">暂不关联</option>{opportunity&&!directions.some(d=>d.id===opportunity)&&<option value={opportunity}>{note?.opportunity_title||seed?.opportunity_title||'已关联产品方向'}</option>}{directions.map(d=><option value={d.id} key={d.id}>{d.title}{d.status==='archived'?'（暂不考虑）':''}</option>)}</select></label>
      {directionError&&<p className="publish-warning">产品方向列表暂未加载，已有的关联会保留。{directionError}</p>}
      <label>发布账号 <span className="required-mark">*</span><select required value={account} onChange={e=>setAccount(e.target.value)}><option value="">选择要在哪台手机发布</option>{accounts.filter(a=>a.status==='active'||a.id===note?.account_id).map(a=><option value={a.id} key={a.id}>{a.name}{a.status==='paused'?'（已暂停）':''}</option>)}</select></label>
      {!accounts.some(a=>a.status==='active')&&<p className="publish-warning">请先在“我的账号”添加一个启用中的账号，再保存笔记。</p>}
      {target&&!target.publish_enabled&&<p className="publish-warning">这个账号还没设置发布页密码，请先在“我的账号”中设置，手机才能登录。</p>}
      <label>笔记标题 <span className="required-mark">*</span><input required maxLength={200} value={title} onChange={e=>setTitle(e.target.value)} placeholder="填写要发到小红书的标题"/></label>
      <label>正文<textarea rows={8} maxLength={20000} value={body} onChange={e=>setBody(e.target.value)} placeholder="正文、话题标签都可以放在这里"/></label>
      <div className="publish-upload-heading"><strong>笔记图片 <small>{images.length}/18</small></strong><label className="button-link"><ImagePlus size={16}/>添加图片<input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={e=>{void upload(e.target.files);e.target.value='';}}/></label></div>
      <p className="publish-help">支持 JPG、PNG、WebP，单张最多8MB；按下方顺序发送给手机。</p>
      <div className="publish-image-grid">{images.map((image,index)=><div key={image.id}><img src={image.url} alt={'笔记图片'+(index+1)}/><span>{index+1}</span><div><button type="button" disabled={index===0} aria-label={'图片'+(index+1)+'前移'} onClick={()=>move(index,-1)}><ArrowUp size={14}/></button><button type="button" disabled={index===images.length-1} aria-label={'图片'+(index+1)+'后移'} onClick={()=>move(index,1)}><ArrowDown size={14}/></button><button type="button" aria-label={'移除图片'+(index+1)} onClick={()=>setImages(old=>old.filter(i=>i.id!==image.id))}><X size={14}/></button></div></div>)}</div>
      <label>文案（单独复制，可选）<textarea rows={4} maxLength={20000} value={copyText} onChange={e=>setCopyText(e.target.value)} placeholder="与正文不同、需要单独复制的文案填在这里；不需要可留空"/></label>
      <label>评论区文案<textarea rows={3} maxLength={5000} value={comment} onChange={e=>setComment(e.target.value)} placeholder="例如补充说明、准备放在评论区的商品链接"/></label>
    </fieldset>{progress&&<p role="status">{progress}</p>}{error&&<p className="creator-error" role="alert">{error}</p>}<div className="creator-form-footer"><button type="button" disabled={busy} onClick={cancel}>取消</button><button className="primary" disabled={busy}><Check size={16}/>{busy?'正在处理…':'保存，稍后发布'}</button></div>
  </form></Modal>;
}

export default function PendingNotes({admin,notify,report,initialOpportunityId,initialNoteId,createDraft=false,openOpportunity,onIntentConsumed}:{
  admin:boolean;notify:(s:string)=>void;report:(e:unknown)=>void;initialOpportunityId?:string;initialNoteId?:number;createDraft?:boolean;openOpportunity?:(id:string)=>void;onIntentConsumed?:(opportunityId?:string)=>void;
}) {
  const [notes,setNotes]=useState<PublishNote[]>([]),[accounts,setAccounts]=useState<CreatorProfile[]>([]),[directions,setDirections]=useState<Direction[]>([]);
  const [revision,setRevision]=useState(0),[loading,setLoading]=useState(true),[error,setError]=useState(''),[directionError,setDirectionError]=useState('');
  const [query,setQuery]=useState(''),[account,setAccount]=useState(''),[state,setState]=useState('pending'),[direction,setDirection]=useState(initialOpportunityId||'');
  const [editing,setEditing]=useState<PublishNote|null|undefined>(),[seed,setSeed]=useState<DraftSeed|undefined>(),[detail,setDetail]=useState<PublishNote|null>(null);
  const [feedback,setFeedback]=useState<PublishNote|null>(null),[entry,setEntry]=useState(false),[busy,setBusy]=useState(false),[draftLoading,setDraftLoading]=useState(false);
  const consumedDraft=useRef(''),consumedNote=useRef<number|undefined>(undefined);
  const refresh=()=>setRevision(v=>v+1);
  useEffect(()=>{
    let alive=true;setLoading(true);setError('');
    Promise.all([api<{notes:PublishNote[]}>('/notes'),api<{profiles:CreatorProfile[]}>('/accounts')]).then(([n,a])=>{if(alive){setNotes(n.notes);setAccounts(a.profiles);}}).catch(e=>{if(alive)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(alive)setLoading(false);});
    api<{opportunities:Direction[]}>('/opportunities').then(r=>{if(alive){setDirections(r.opportunities);setDirectionError('');}}).catch(e=>{if(alive)setDirectionError(e instanceof Error?e.message:String(e));});
    return()=>{alive=false;};
  },[revision]);
  useEffect(()=>{setDirection(initialOpportunityId||'');},[initialOpportunityId]);
  useEffect(()=>{
    if(!admin||!createDraft||!initialOpportunityId||consumedDraft.current===initialOpportunityId)return;
    let alive=true;setDraftLoading(true);
    api<{opportunity:DirectionDetail}>('/opportunities/detail?id='+encodeURIComponent(initialOpportunityId)).then(({opportunity})=>{
      if(!alive)return;consumedDraft.current=initialOpportunityId;setSeed(directionDraft(opportunity));setEditing(null);setDetail(null);
    }).catch(e=>{if(alive)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(alive)setDraftLoading(false);});
    return()=>{alive=false;};
  },[admin,createDraft,initialOpportunityId,revision]);
  useEffect(()=>{
    if(!initialNoteId||loading||error||consumedNote.current===initialNoteId)return;
    const note=notes.find(n=>n.id===initialNoteId);consumedNote.current=initialNoteId;
    if(note){setDetail(note);setState(note.status);setDirection(note.opportunity_id||'');}else setError('这篇笔记不存在或已删除，请返回产品方向查看。');
  },[initialNoteId,loading,error,notes]);
  useEffect(()=>{setDetail(old=>old ? notes.find(n=>n.id===old.id)||null : null);},[notes]);
  // Refresh after returning from another tab or a phone has updated the queue.
  useEffect(()=>{const visible=()=>{if(document.visibilityState==='visible')refresh();};document.addEventListener('visibilitychange',visible);return()=>document.removeEventListener('visibilitychange',visible);},[]);
  const inDirection=notes.filter(n=>!direction||n.opportunity_id===direction);
  const filtered=inDirection.filter(n=>(!account||String(n.account_id)===account)&&(!state||n.status===state)&&[n.title,n.body,n.copy_text,n.account_name,n.opportunity_title].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  function newNote(){setSeed(undefined);setEditing(null);}
  function editNote(note:PublishNote){setSeed(undefined);setEditing(note);setDetail(null);}
  function showDirection(id:string){setDetail(null);openOpportunity?.(id);}
  async function change(note:PublishNote,remove=false){
    const target=note.status==='pending'?'published':'pending';
    const confirmed=remove
      ?await confirmAction('这篇笔记及其图片将被永久删除。',{title:'删除这篇笔记？',confirmLabel:'删除笔记',tone:'danger'})
      :target==='published'
        ?await confirmAction('请确认这篇笔记已经在小红书发布。这里只记录发布状态。',{title:'标记为已发布？',confirmLabel:'确认已发布'})
        :await confirmAction('恢复后，对应账号的手机发布页会再次显示这篇笔记。',{title:'恢复为待发布？',confirmLabel:'恢复待发布',tone:'warning'});
    if(!confirmed)return;
    setBusy(true);
    try{
      const result=await api<{note?:PublishNote}>(remove?'/note-delete':'/note-state',{id:note.id,expected_version:note.version,status:target,confirm:true});
      setDetail(null);notify(remove?'笔记已删除':target==='published'?'已标记发布，可补充链接和结果':'已恢复待发布');
      if(!remove&&target==='published'){setState('published');if(result.note)setFeedback(result.note);}
      refresh();
    }catch(e){report(e);refresh();}finally{setBusy(false);}
  }
  return <section className="publishing-desktop">
    {direction&&openOpportunity&&<div className="publish-direction-context"><span>产品方向：{directions.find(d=>d.id===direction)?.title||notes.find(n=>n.opportunity_id===direction)?.opportunity_title||'当前方向'}</span><button onClick={()=>showDirection(direction)}><ArrowLeft size={15}/>返回产品方向</button></div>}
    <div className="publish-state-tabs"><button className={state==='pending'?'chosen':''} onClick={()=>setState('pending')}>待发布 <b>{inDirection.filter(n=>n.status==='pending').length}</b></button><button className={state==='published'?'chosen':''} onClick={()=>setState('published')}>已发布 <b>{inDirection.filter(n=>n.status==='published').length}</b></button><button className={state===''?'chosen':''} onClick={()=>setState('')}>全部</button></div>
    <div className="panel"><div className="publish-tools">
      <label className="creator-search"><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} aria-label="搜索待发布笔记" placeholder="搜索标题、正文或账号"/></label>
      <select aria-label="筛选产品方向" value={direction} onChange={e=>setDirection(e.target.value)}><option value="">全部产品方向</option>{direction&&!directions.some(d=>d.id===direction)&&<option value={direction}>当前产品方向</option>}{directions.map(d=><option key={d.id} value={d.id}>{d.title}</option>)}</select>
      <select aria-label="筛选发布账号" value={account} onChange={e=>setAccount(e.target.value)}><option value="">全部账号</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>
      <div className="publish-tools-actions"><button onClick={()=>setEntry(true)}><Smartphone size={16}/>在手机上发布</button>{admin&&<button className="primary" disabled={draftLoading} onClick={newNote}><Plus size={16}/>写一篇笔记</button>}</div>
    </div>
      {error&&<div className="creator-load-error" role="alert">{error}<button onClick={refresh}>重试</button></div>}
      {draftLoading&&<p className="creator-loading" role="status">正在带入产品方向…</p>}
      {loading?<div className="creator-loading">正在读取笔记…</div>:filtered.length?<div className="table-wrap"><table className="publish-table"><thead><tr><th>笔记 / 产品方向</th><th>发布账号</th><th>状态 / 结果</th><th>入库时间</th>{state!=='pending'&&<th>发布时间</th>}<th>操作</th></tr></thead><tbody>{filtered.map(note=><tr key={note.id}>
        <td><button className="publish-note-title" onClick={()=>setDetail(note)}>{note.images[0]?<img src={note.images[0].url} alt=""/>:<span className="publish-note-placeholder"><Pencil size={18}/></span>}<span><strong>{note.title}</strong><small>{note.images.length?`${note.images.length} 张图片`:'文字笔记'}</small></span></button>{note.opportunity_id?<button className="publish-direction-link" disabled={!openOpportunity} onClick={()=>showDirection(note.opportunity_id!)}>{note.opportunity_title||'查看产品方向'}</button>:<small className="publish-no-direction">未关联产品方向</small>}</td>
        <td>{note.account_name||<span className="danger-text">待重新分配账号</span>}{note.account_name&&(!note.publish_enabled||note.account_status!=='active')&&<small className="publish-account-warning">{note.account_status!=='active'?'账号已暂停':'未设置发布密码'}</small>}</td>
        <td><span className={'publish-state '+note.status}>{note.status==='pending'?'待发布':'已发布'}</span>{note.status==='published'&&<small className="publish-result-line">手动记录 · 咨询 {note.feedback?.inquiries??'—'} / 成交 {note.feedback?.orders??'—'}</small>}</td>
        <td>{dateTime(note.created_at)}</td>{state!=='pending'&&<td>{dateTime(note.published_at)}</td>}
        <td><div className="publish-row-actions">{admin&&<>{note.status==='pending'?<button disabled={busy} onClick={()=>editNote(note)}><Pencil size={14}/>编辑</button>:<button disabled={busy} onClick={()=>setFeedback(note)}>记录发布结果</button>}<button disabled={busy} onClick={()=>void change(note)}>{note.status==='pending'?'标记已发布':'恢复待发布'}</button><button className="danger" disabled={busy} aria-label={'删除笔记：'+note.title} onClick={()=>void change(note,true)}><Trash2 size={14}/></button></>}</div></td>
      </tr>)}</tbody></table></div>:<Empty title={query||account?'没有符合筛选条件的笔记':state==='published'?'还没有已发布的笔记':'还没有要发布的笔记'} text={direction?'在产品方向里准备测试内容，发布后再记录结果。':'准备好测试内容后，可以在这里安排到对应账号。'}/>}
    </div>
    {editing!==undefined&&<NoteEditor key={editing?.id??seed?.opportunity_id??'new'} note={editing??undefined} seed={seed} accounts={accounts} directions={directions} directionError={directionError} close={()=>{setEditing(undefined);setSeed(undefined);refresh();if(seed)onIntentConsumed?.(initialOpportunityId);}} saved={updated=>{setEditing(undefined);setSeed(undefined);setState('pending');setDirection(current=>current&&current!==updated.opportunity_id?updated.opportunity_id||'':current);notify('笔记已加入待发布列表');refresh();if(seed)onIntentConsumed?.(updated.opportunity_id||undefined);}}/>}
    {feedback&&<PublishFeedbackEditor key={feedback.id} note={feedback} close={()=>{setFeedback(null);refresh();}} saved={updated=>{setFeedback(null);setNotes(old=>old.map(n=>n.id===updated.id?updated:n));notify('发布结果已保存，可回到产品方向做判断');refresh();}}/>}
    {entry&&<PhoneEntry close={()=>setEntry(false)}/>}
    {detail&&<Modal title="笔记预览" close={()=>setDetail(null)}>
      <h3>{detail.title}</h3><p className="publish-help">{detail.account_name||'账号待分配'} · {detail.status==='pending'?'待发布':'已发布'}</p>
      {detail.opportunity_id&&<button className="publish-direction-link" disabled={!openOpportunity} onClick={()=>showDirection(detail.opportunity_id!)}><ArrowLeft size={14}/>{detail.opportunity_title||'返回产品方向'}</button>}
      <pre className="publish-preview-body">{detail.body||'未填写正文'}</pre><div className="publish-preview-images">{detail.images.map(image=><img src={image.url} key={image.id} alt="笔记图片"/>)}</div>
      {detail.copy_text&&<><h4>文案</h4><pre className="publish-preview-body">{detail.copy_text}</pre></>}{detail.comment&&<><h4>评论区文案</h4><pre className="publish-preview-body">{detail.comment}</pre></>}
      {detail.status==='published'&&<FeedbackSummary note={detail}/>}
      {admin&&(detail.status==='pending'?<button onClick={()=>editNote(detail)}><Pencil size={15}/>编辑笔记</button>:<button className="primary" onClick={()=>{setFeedback(detail);setDetail(null);}}>记录发布结果</button>)}
    </Modal>}
  </section>;
}
