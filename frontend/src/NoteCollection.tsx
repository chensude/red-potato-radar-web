import { useEffect, useRef, useState } from 'react';
import { Heart, MessageCircle, RefreshCw, Search, Star, UsersRound } from 'lucide-react';
import { api, dateTime, num } from './api';
import { Modal } from './components';
import type { CreatorProfile } from './types';
import { NoteDetail } from './NoteCollectionShared';
import type { Note, Source, State, Run } from './NoteCollectionShared';
import CreatorLibrary from './CreatorLibrary';
import ResearchView from './ResearchView';
import CollectionDetails from './CollectionDetails';
import './note-collection.css';
import './research.css';
import './report.css';
import { useViewState } from './workspaceMemory';
import { BLOGGER_MONITORING_ENABLED } from './features';

type Props={admin:boolean;report:(e:unknown)=>void;notify:(s:string)=>void;initialProfile:CreatorProfile|null;initialReport?:string;initialKeyword?:string;openSettings:(section:'notes'|'ai')=>void;showProducts:(shop:string)=>void};
const nameOf=(s:Source)=>s.kind==='blogger'?(s.name||'已删除博主'):s.keyword;
const enabled=(s:Source)=>!!s.enabled&&s.profile_status==='active';
function Delta({value}:{value:number|null}){return value==null||value===0?null:<small className={'nc-delta '+(value<0?'negative':'')}>较上次 {value>0?'+':''}{num(value)}</small>;}

export default function NoteCollection({admin,report,notify,initialProfile,initialReport,initialKeyword,openSettings,showProducts}:Props){
  const memory='notes:'+(initialKeyword||'workspace')+':';
  const [pane,setPane]=useViewState(memory+'pane',initialReport||initialKeyword?'research':'notes'),[state,setState]=useState<State|null>(null),[statusError,setStatusError]=useState('');
  const [notes,setNotes]=useState<Note[]>([]),[total,setTotal]=useState(0),[source,setSource]=useViewState(memory+'source',''),[scope,setScope]=useViewState(memory+'scope','all');
  const [query,setQuery]=useViewState(memory+'query',''),[search,setSearch]=useViewState(memory+'search',''),[sort,setSort]=useViewState(memory+'sort','published'),[days,setDays]=useViewState(memory+'days','');
  const [page,setPage]=useViewState(memory+'page',1),[busy,setBusy]=useState(false),[detail,setDetail]=useState(''),[revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true),[error,setError]=useState(''),[preset,setPreset]=useViewState(memory+'preset',initialKeyword||''),[manage,setManage]=useState(false);
  const appliedProfile=useRef<number|null>(null),requestNumber=useRef(0);
  async function loadState(){const r=await api<State>('/xhs/status');setState(r);setStatusError('');return r;}
  useEffect(()=>{let alive=true;async function poll(){try{const r=await api<State>('/xhs/status');if(alive){setState(r);setStatusError('');}}catch(e){if(alive)setStatusError(e instanceof Error?e.message:String(e));}}void poll();const t=window.setInterval(()=>void poll(),4000);return()=>{alive=false;window.clearInterval(t);};},[]);
  useEffect(()=>{if(BLOGGER_MONITORING_ENABLED&&initialProfile&&state&&appliedProfile.current!==initialProfile.id){const s=state.sources.find(s=>s.profile_id===initialProfile.id);if(s){setSource(String(s.id));setPage(1);setPane('notes');setScope('blogger');appliedProfile.current=initialProfile.id;}}},[initialProfile,state]);
  const lastRun=state?.runs.find(r=>(r as Run&{mode:string}).mode!=='research');
  const running=!!state?.active;
  const bloggers=state?.sources.filter(s=>s.kind==='blogger')||[];
  const chosen=state?.sources.find(s=>String(s.id)===source);
  useEffect(()=>{if(!BLOGGER_MONITORING_ENABLED){setScope('all');if(chosen?.kind==='blogger')setSource('');}},[chosen?.kind]);
  useEffect(()=>{
    if(pane!=='notes')return;const id=++requestNumber.current;setLoading(true);
    const params=new URLSearchParams({source,q:search,sort,published_days:days,kind:scope==='blogger'?'blogger':'',page:String(page)});
    api<{notes:Note[];total:number}>('/xhs/notes?'+params).then(r=>{if(id===requestNumber.current){setNotes(r.notes);setTotal(r.total);setError('');}}).catch(e=>{if(id===requestNumber.current)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(id===requestNumber.current)setLoading(false);});
    return()=>{requestNumber.current++;};
  },[pane,source,scope,search,sort,days,page,revision,lastRun?.finished_at]);
  async function update(){if(busy||running)return;setBusy(true);try{await api('/xhs/collect',{mode:'blogger'});await loadState();notify('正在更新同行笔记');}catch(e){report(e);}finally{setBusy(false);}}
  async function toggleSource(s:Source,value:boolean){if(busy||running)return;setBusy(true);setState(old=>old?{...old,sources:old.sources.map(item=>item.id===s.id?{...item,enabled:value?1:0}:item)}:old);try{await api('/xhs/source-save',{id:s.id,enabled:value});await loadState();}catch(e){report(e);void loadState().catch(report);}finally{setBusy(false);}}
  function fromProfile(p:CreatorProfile|null){setManage(false);setPane('notes');setScope('blogger');setSource(String(state?.sources.find(s=>s.profile_id===p?.id)?.id||''));setPage(1);setRevision(v=>v+1);}
  const currentRun=state?.runs.find(r=>r.id===state.active);
  return <section className="nc-page nc-simple" aria-label="笔记研究">
    <div className="study-toolbar"><div className="study-tabs" role="tablist" aria-label="研究方式">
      <button role="tab" aria-selected={pane==='notes'} onClick={()=>setPane('notes')}>同行笔记</button>
      <button role="tab" aria-selected={pane==='research'} onClick={()=>setPane('research')}>关键词研究</button>
    </div>{initialKeyword&&pane==='research'&&<span className="workflow-current-word">{initialKeyword}</span>}{BLOGGER_MONITORING_ENABLED&&pane==='notes'&&<div className="study-actions"><button onClick={()=>setManage(true)}><UsersRound size={15}/>关注博主</button>{admin&&<button className="primary" disabled={busy||running||!bloggers.some(enabled)} onClick={()=>void update()}><RefreshCw size={15}/>{running?'正在更新…':'更新笔记'}</button>}</div>}</div>
    {statusError&&<p className="creator-error" role="alert">{statusError}</p>}
    {pane==='research'&&<ResearchView key={preset||'workspace'} admin={admin} report={report} notify={notify} openSettings={openSettings} dataReady={!!state?.config?.key_saved} preset={preset} collectorBusy={running} initialReport={initialReport}/>}
    {pane==='notes'&&<>
      {BLOGGER_MONITORING_ENABLED&&admin&&state?.config&&!state.config.key_saved&&<div className="study-notice">尚未配置笔记采集接口。<button onClick={()=>openSettings('notes')}>前往设置</button></div>}
      {running&&<div className="study-notice" role="status"><span>{currentRun?.message||'后台任务执行中'}</span>{admin&&<button onClick={()=>api('/xhs/cancel',{}).then(()=>notify('已请求停止')).catch(report)}>停止</button>}</div>}
      {!running&&lastRun&&['partial','error','cancelled','interrupted'].includes(lastRun.status)&&<div className="study-notice has-error"><span>{lastRun.status==='partial'?'部分笔记未更新：':lastRun.status==='cancelled'?'上次更新已停止：':'上次更新未完成：'}{lastRun.message}</span><CollectionDetails collection={lastRun}/></div>}
      <div className="panel nc-results">
        <div className="study-filter-bar"><form onSubmit={e=>{e.preventDefault();setSearch(query);setPage(1);}}><Search size={16}/><input aria-label="搜索笔记" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索标题、正文或作者"/><button className="small">搜索</button></form>
          <select aria-label="笔记来源" value={source||scope} onChange={e=>{const v=e.target.value;const chosenSource=state?.sources.find(s=>String(s.id)===v);setScope(v==='all'||chosenSource?.kind==='keyword'?'all':'blogger');setSource(['all','blogger'].includes(v)?'':v);setPage(1);}}>{BLOGGER_MONITORING_ENABLED&&<option value="blogger">关注博主的笔记</option>}<option value="all">全部已保存笔记</option>{state?.sources.filter(s=>BLOGGER_MONITORING_ENABLED||s.kind!=='blogger').map(s=><option key={s.id} value={s.id}>{s.kind==='blogger'?'博主':'关键词'} · {nameOf(s)}</option>)}</select>
          <select aria-label="笔记发布时间" value={days} onChange={e=>{setDays(e.target.value);setPage(1);}}><option value="">全部时间</option><option value="1">近1天发布</option><option value="7">近7天发布</option><option value="30">近30天发布</option></select>
          <select aria-label="笔记排序" value={sort} onChange={e=>{setSort(e.target.value);setPage(1);}}><option value="published">最新发布</option><option value="growth">互动增长</option><option value="engagement">累计互动</option><option value="likes">最多点赞</option><option value="collects">最多收藏</option><option value="found">最新发现</option></select>
        </div>
        <div className="study-list-caption"><span>{chosen?nameOf(chosen)+' · ':''}{loading?'正在读取…':`${total} 篇笔记`}{sort==='growth'?' · 比较前后两次记录的已知互动变化':''}</span>{chosen?.kind==='keyword'&&admin&&<button onClick={()=>{setPreset(chosen.keyword);setPane('research');}}>研究这个关键词</button>}</div>
        {error?<div className="nc-error" role="alert">{error}<button onClick={()=>setRevision(v=>v+1)}>重试</button></div>:loading?<div className="nc-loading">正在读取笔记…</div>:!notes.length?<div className="study-empty">{!BLOGGER_MONITORING_ENABLED||bloggers.length||scope==='all'?'暂无符合条件的笔记。':'还没有关注博主，添加后即可更新笔记。'}{BLOGGER_MONITORING_ENABLED&&!bloggers.length&&scope==='blogger'&&<button onClick={()=>setManage(true)}>添加博主</button>}</div>:<div className="nc-note-grid">{notes.map(n=><article className={'nc-note '+(!n.cover?'nc-without-cover':'')} key={n.id}>
          {n.cover&&<button className="nc-cover" onClick={()=>setDetail(n.id)} aria-label={'查看笔记 '+n.title}><img src={n.cover} alt="" loading="lazy" referrerPolicy="no-referrer"/></button>}
          <div className="nc-note-info"><button className="nc-note-title" onClick={()=>setDetail(n.id)}>{n.title||'未提供标题'}</button><p className="nc-author">{n.author_name||'作者未知'} · {n.published_at?dateTime(n.published_at):'发布时间未知'}</p>
            <div className="nc-metrics"><div><span><Heart size={14}/>点赞</span><strong>{num(n.likes)}</strong><Delta value={n.delta_likes}/></div><div><span><Star size={14}/>收藏</span><strong>{num(n.collects)}</strong><Delta value={n.delta_collects}/></div><div><span><MessageCircle size={14}/>评论</span><strong>{num(n.comments)}</strong><Delta value={n.delta_comments}/></div></div>
            {n.detail_error&&<small className="study-detail-warning">详情待补充</small>}
          </div>
        </article>)}</div>}
        {total>30&&<div className="nc-pagination"><span>{page} / {Math.ceil(total/30)}</span><div><button className="small" disabled={page<=1||loading} onClick={()=>setPage(p=>p-1)}>上一页</button><button className="small" disabled={page*30>=total||loading} onClick={()=>setPage(p=>p+1)}>下一页</button></div></div>}
      </div>
      {lastRun?.status==='done'&&<details className="study-last-run"><summary>最近更新 · {dateTime(lastRun.finished_at)}</summary><p>{lastRun.message}</p><CollectionDetails collection={lastRun}/></details>}
    </>}
    {BLOGGER_MONITORING_ENABLED&&manage&&<Modal title="关注博主" close={()=>setManage(false)}><CreatorLibrary kind="competitor" admin={admin} report={report} notify={notify} showProducts={showProducts} showNotes={fromProfile} tracking={bloggers} toggleTracking={toggleSource} trackingBusy={busy||running} changed={()=>void loadState().catch(report)}/></Modal>}
    {detail&&<NoteDetail id={detail} close={()=>setDetail('')}/>}
  </section>;
}
