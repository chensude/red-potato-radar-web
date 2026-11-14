import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { api, dateTime, num } from './api';
import './directionSources.css';

type Props = {
  opportunityId:string;
  keyword:string;
  admin:boolean;
  notify:(message:string,error?:boolean)=>void;
  report:(error:unknown)=>void;
  onAnalyzed:(id:string)=>void;
  linkedNoteIds?:string[];
};
type SourceNote = {id:string;title:string;author_name:string;url:string;likes:number|null;collects:number|null;comments:number|null;captured_at?:string;last_seen?:string};
type NotesResult = {notes:SourceNote[];total:number};
type CollectorState = {active:string|null;config:{key_saved:boolean}|null;sources:{id:number;kind:string;keyword:string}[]};
type ResearchJob = {id:string;keyword:string;status:string;message:string;source_id?:number;collected?:number};
type AnalysisJob = {id:string;status:string;message:string;opportunity_id:string|null;note_id:string;error?:string};
const running = (job:{status:string}|null) => !!job&&['queued','running','analyzing'].includes(job.status);
const message = (error:unknown) => error instanceof Error?error.message:'读取失败，请重试';
const noteUrl = (note:SourceNote) => {
  try {
    const url=new URL(note.url);
    if(url.protocol==='https:'&&['xiaohongshu.com','www.xiaohongshu.com'].includes(url.hostname)&&!url.username&&!url.password)return url.href;
  } catch { /* Fall back to the canonical platform link for a validated note ID. */ }
  return /^[a-f0-9]{24}$/.test(note.id)?'https://www.xiaohongshu.com/explore/'+note.id:'';
};

/** Existing samples are free to view. Every provider call requires an explicit action. */
export default function DirectionSources({opportunityId,keyword,admin,notify,report,onAnalyzed,linkedNoteIds=[]}:Props) {
  const [input,setInput]=useState(keyword),[term,setTerm]=useState(keyword.trim());
  const [notes,setNotes]=useState<SourceNote[]>([]),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0);
  const [collector,setCollector]=useState<CollectorState|null>(null),[research,setResearch]=useState<ResearchJob|null>(null),[recovering,setRecovering]=useState(true);
  const [analysis,setAnalysis]=useState<AnalysisJob|null>(null),[analyzingId,setAnalyzingId]=useState(''),[recoveringAnalysis,setRecoveringAnalysis]=useState(true);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[pollError,setPollError]=useState('');
  const [added,setAdded]=useState<Set<string>>(new Set());
  const mounted=useRef(true),startLock=useRef(false),researchRef=useRef(research),callbacks=useRef({notify,report,onAnalyzed});
  const linkedRef=useRef(linkedNoteIds),completedJobs=useRef(new Set<string>());
  researchRef.current=research;callbacks.current={notify,report,onAnalyzed};linkedRef.current=linkedNoteIds;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{setInput(keyword.slice(0,80));setTerm(keyword.trim().slice(0,80));},[keyword]);

  // Jobs live on the server: changing tabs, closing a dossier or refreshing must not lose them.
  useEffect(()=>{
    let alive=true;setAnalysis(null);setAnalyzingId('');setAdded(new Set());setRecoveringAnalysis(true);completedJobs.current.clear();
    api<{jobs:AnalysisJob[]}>('/opportunities/jobs?opportunity_id='+encodeURIComponent(opportunityId)).then(result=>{
      if(!alive)return;
      const job=result.jobs.find(item=>running(item))||result.jobs[0];
      if(!job)return;
      setAnalysis(job);setAnalyzingId(job.note_id);
      if(job.status==='done'){
        setAdded(new Set([job.note_id]));completedJobs.current.add(job.id);
        if(job.opportunity_id&&!linkedRef.current.includes(job.note_id))callbacks.current.onAnalyzed(job.opportunity_id);
      }
    }).catch(e=>{if(alive)setError('分析任务暂未恢复：'+message(e));})
      .finally(()=>{if(alive)setRecoveringAnalysis(false);});
    return()=>{alive=false;};
  },[opportunityId]);

  useEffect(()=>{
    let alive=true;
    setLoading(true);setError('');setNotes([]);
    async function load(){
      try {
        const [state,matching]=await Promise.all([
          api<CollectorState>('/xhs/status'),
          term?api<NotesResult>('/xhs/notes?'+new URLSearchParams({q:term,sort:'comments'})):Promise.resolve({notes:[],total:0}),
        ]);
        if(!alive)return;
        setCollector(state);
        const source=state.sources.find(s=>s.kind==='keyword'&&s.keyword.toLocaleLowerCase()===term.toLocaleLowerCase());
        const sourced=source?await api<NotesResult>('/xhs/notes?'+new URLSearchParams({source:String(source.id),sort:'comments'})):{notes:[]};
        if(!alive)return;
        const unique=new Map([...matching.notes,...sourced.notes].map(n=>[n.id,n]));
        setNotes([...unique.values()].sort((a,b)=>(b.comments??-1)-(a.comments??-1)).slice(0,20));
      }catch(e){if(alive)setError(message(e));}
      finally{if(alive)setLoading(false);}
    }
    void load();return()=>{alive=false;};
  },[term,revision]);

  // Recover search progress when this direction is reopened; no provider call is made here.
  useEffect(()=>{
    let alive=true;setResearch(null);setRecovering(!!term);
    if(term)api<{reports:ResearchJob[]}>('/xhs/reports?keyword='+encodeURIComponent(term))
      .then(r=>{if(alive)setResearch(r.reports[0]||null);})
      .catch(e=>{if(alive)setError(message(e));})
      .finally(()=>{if(alive)setRecovering(false);});
    return()=>{alive=false;};
  },[term]);

  useEffect(()=>{
    if(!research||!running(research))return;
    const id=research.id;let alive=true,timer:number|undefined;
    async function poll(){
      try{
        const next=await api<ResearchJob>('/xhs/report?id='+id);
        if(!alive)return;
        setResearch(next);setPollError('');
        if(!running(next)){setRevision(v=>v+1);return;}
      }catch(e){if(alive)setPollError('进度暂未更新：'+message(e));}
      if(alive)timer=window.setTimeout(()=>void poll(),3000);
    }
    timer=window.setTimeout(()=>void poll(),2000);
    return()=>{alive=false;window.clearTimeout(timer);};
  },[research?.id,research?.status]);

  useEffect(()=>{
    if(!analysis||!running(analysis))return;
    const id=analysis.id;let alive=true,timer:number|undefined;
    async function poll(){
      try{
        const next=await api<AnalysisJob>('/opportunities/job?id='+id);
        if(!alive)return;
        setAnalysis(next);setPollError('');
        if(!running(next)){
          if(next.status==='done'&&next.opportunity_id&&!completedJobs.current.has(next.id)){
            completedJobs.current.add(next.id);setAdded(old=>new Set([...old,next.note_id||analyzingId]));
            callbacks.current.notify('评论分析已加入这个产品方向');
            if(!linkedRef.current.includes(next.note_id||analyzingId))callbacks.current.onAnalyzed(next.opportunity_id);
          }
          return;
        }
      }catch(e){if(alive)setPollError('进度暂未更新：'+message(e));}
      if(alive)timer=window.setTimeout(()=>void poll(),2500);
    }
    timer=window.setTimeout(()=>void poll(),1500);
    return()=>{alive=false;window.clearTimeout(timer);};
  },[analysis?.id,analysis?.status,analyzingId]);

  function viewSaved(){
    const next=input.trim();if(!next)return;
    if(next===term)setRevision(v=>v+1);else setTerm(next);
  }
  async function searchNew(){
    const next=input.trim();
    if(!next||recovering||recoveringAnalysis||startLock.current||running(researchRef.current)||running(analysis))return;
    startLock.current=true;setBusy(true);setError('');setPollError('');
    try{
      const job=await api<ResearchJob>('/xhs/research',{keyword:next,count:20,sort:'comment_descending',include_analyzed:false,cached:false});
      if(!mounted.current)return;
      setTerm(next);setResearch(job);setRevision(v=>v+1);
      callbacks.current.notify('正在搜索笔记，最多 20 篇');
    }catch(e){if(mounted.current){setError(message(e));callbacks.current.report(e);}}
    finally{startLock.current=false;if(mounted.current)setBusy(false);}
  }
  async function analyze(note:SourceNote){
    if(recovering||recoveringAnalysis||startLock.current||running(analysis)||running(researchRef.current)||!noteUrl(note))return;
    startLock.current=true;setBusy(true);setError('');setPollError('');
    try{
      const job=await api<AnalysisJob>('/opportunities/intake',{share_text:noteUrl(note),opportunity_id:opportunityId});
      if(!mounted.current)return;
      setAnalyzingId(note.id);setAnalysis(job);
    }catch(e){if(mounted.current){setError(message(e));callbacks.current.report(e);}}
    finally{startLock.current=false;if(mounted.current)setBusy(false);}
  }
  const blocked=busy||recovering||recoveringAnalysis||running(research)||running(analysis);
  return <section className="direction-sources" aria-label="查找这个方向的笔记">
    <div className="direction-sources-heading"><h3>找笔记，验证需求</h3><span>先看已有样本，再决定是否采集</span></div>
    <form className="direction-sources-search" onSubmit={e=>{e.preventDefault();viewSaved();}}>
      <label><Search size={16}/><input aria-label="产品方向关键词" value={input} maxLength={80} required placeholder="例如：家长会 PPT" disabled={blocked} onChange={e=>setInput(e.target.value)}/></label>
      <button type="submit" disabled={blocked||!input.trim()}>查看已有</button>
      {admin&&<button type="button" className="primary" disabled={blocked||!!collector?.active||!input.trim()} onClick={()=>void searchNew()}>搜索新笔记</button>}
    </form>
    {admin&&<p className="direction-sources-hint">搜索最多 20 篇，会调用采集和 AI 接口；分析单篇评论也会调用接口，按服务商计费。</p>}
    {collector?.active&&!running(research)&&<p className="direction-sources-hint">其他采集任务正在执行，完成后可搜索新笔记。<button type="button" onClick={()=>setRevision(v=>v+1)}>刷新状态</button></p>}
    {admin&&collector&&!collector.config?.key_saved&&<p className="direction-sources-hint">请先在「设置 → 数据接口」配置 TikHub 和 AI。已有样本仍可查看。</p>}
    {error&&<p className="direction-sources-error" role="alert">{error}</p>}
    {pollError&&<p className="direction-sources-error" role="status">{pollError}，稍后自动重试。</p>}
    {research&&<p className={'direction-sources-progress '+(['error','cancelled','interrupted'].includes(research.status)?'is-error':'')} role="status">
      <strong>{running(research)?'正在搜索与整理':research.status==='done'?'搜索已完成':'本次搜索未完成'}</strong><span>{research.message}</span>
    </p>}
    {analysis&&<p className={'direction-sources-progress '+(!running(analysis)&&analysis.status!=='done'?'is-error':'')} role="status">
      <strong>{running(analysis)?'正在分析评论':analysis.status==='done'?'已加入方向':'评论分析未完成'}</strong><span>{analysis.message||analysis.error}</span>
    </p>}
    {loading?<p className="direction-sources-empty">正在读取已有笔记…</p>:!notes.length?<p className="direction-sources-empty">还没有「{term}」的样本。换个关键词查看已有笔记，或搜索新笔记。</p>:<>
      <p className="direction-sources-hint">已保存的相关样本 · {notes.length} 篇{notes.length===20?'（显示前 20 篇）':''} · 按公开评论数排序，不代表销量</p>
      <div className="direction-sources-list">{notes.map(note=><article key={note.id}>
        <div className="direction-source-copy"><a href={noteUrl(note)||undefined} target="_blank" rel="noreferrer">{note.title||'未提供标题'}<ArrowUpRight size={13}/></a><small>{note.author_name||'作者未知'} · 数据更新 {dateTime(note.captured_at||note.last_seen)}</small><div className="direction-source-metrics"><span>赞 {num(note.likes)}</span><span>藏 {num(note.collects)}</span><span>评 {num(note.comments)}</span></div></div>
        {admin&&<button type="button" className="small" disabled={blocked||added.has(note.id)||linkedNoteIds.includes(note.id)||!noteUrl(note)} onClick={()=>void analyze(note)}>{added.has(note.id)||linkedNoteIds.includes(note.id)?'已加入方向':running(analysis)&&analyzingId===note.id?'分析中…':'分析评论并加入方向'}</button>}
      </article>)}</div>
    </>}
  </section>;
}
