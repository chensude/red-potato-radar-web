import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, Bookmark, Check, CheckCircle2, ChevronRight, Compass, FileImage, Heart, Layers3, Lightbulb, LoaderCircle, MessageCircle, Package, RefreshCw, Search, Sparkles, Target } from 'lucide-react';
import { api, dateTime, money, num } from './api';
import { Modal } from './components';
import { usePublishingGuard } from './usePublishingGuard';
import {confirmAction,promptAction} from './ConfirmDialog';
import type { Opportunity, OpportunityDetail, OpportunityStage } from './opportunityTypes';
import { coverOptions, directionVisual, discoveryCategories, discoverySeeds, inferDiscoveryCategory, isActiveResearch, researchCoverageText, safeImageUrl, safeNoteUrl, sourceAuthorCount, summarizeDemand } from './discoveryWorkspaceHelpers';
import type { CoverCandidate, DiscoveryCategory, ResearchCoverage } from './discoveryWorkspaceHelpers';
import './discovery-workspace.css';

const CourseCalendar=lazy(()=>import('./CourseCalendar'));

type Props = {
  initialOpportunityId?:string;initialKeyword?:string;initialCalendar?:boolean;admin:boolean;
  notify:(message:string)=>void;report:(message:string)=>void;
  onOpenResearch:(id:string)=>void;onCreateNote:(id:string)=>void;
  onCreateCourse:(id:string)=>void;
  onFindProducts:(word:string,id?:string)=>void;onMonitor:()=>void;
};
type Direction=Opportunity&{cover?:string|null;cover_candidates?:CoverCandidate[];origin?:string;generated_cover?:string|null;cover_status?:string;cover_task_id?:string};
type SourceNote=OpportunityDetail['notes'][number]&{cover?:string|null;cover_candidates?:CoverCandidate[];url?:string;author_id?:string|null};
type MarketProduct=OpportunityDetail['products'][number]&{cover?:string;price_text?:string;sold_text?:string;price?:number|null;sold?:number|null};
type Detail=Omit<OpportunityDetail,'notes'|'products'|'analysis'>&{notes:SourceNote[];products:MarketProduct[];cover?:string;analysis:Opportunity['analysis']&{coverage?:ResearchCoverage}};
type ResearchJob={id:string;status:string;stage?:string;message:string;opportunity_id:string|null;requests:number;error?:string;selected_count?:number;completed_count?:number;sample_count?:number;author_count?:number;ai_calls?:number};
type TrackedJob=ResearchJob&{kind:'research'|'intake'};
type Confirmation={value:string;mode:'keyword'|'link';id?:string};
const errorMessage=(error:unknown)=>error instanceof Error?error.message:String(error);
const statusText:Record<OpportunityStage,string>={candidate:'研究中',approved:'持续关注',archived:'暂不考虑'};

function Cover({src,candidates,title,small=false,illustration,illustrationTone,generated}:{
  src?:string|null;candidates?:CoverCandidate[];title:string;small?:boolean;illustration?:string;illustrationTone?:string;generated?:string|null;
}){
  const options=coverOptions(src,candidates);if(generated)options.unshift({url:generated,kind:'note',source_id:'ai'});const signature=JSON.stringify(options);
  const [state,setState]=useState({signature:'',attempt:0,loaded:false}),[artFailed,setArtFailed]=useState(false);
  const {attempt,loaded}=state.signature===signature?state:{attempt:0,loaded:false};
  useEffect(()=>setArtFailed(false),[illustration]);
  const current=options[attempt],showArt=!!illustration&&!artFailed&&!loaded;
  return <div className={'dw-cover'+(small?' dw-cover-small':'')+(illustration?' dw-direction-cover dw-fallback-'+illustrationTone:'')+(showArt?' is-fallback':'')}>
    {!loaded&&(showArt?<>
      <img className="dw-cover-illustration" src={illustration} alt={title+'方向示意，非来源图片'} loading="lazy" onError={()=>setArtFailed(true)}/>
      {!small&&<><span className="dw-cover-origin" title="本地示意图，不代表实际商品或来源笔记">示意图</span><strong className="dw-fallback-keyword">{title}</strong></>}
    </>:<div className="dw-cover-empty"><FileImage size={small?20:32}/>{!small&&<><strong>{title}</strong><span>来源封面待补</span></>}</div>)}
    {current&&<img key={signature+':'+attempt} className={'dw-cover-source'+(loaded?' is-loaded':'')} src={current.url} alt={title} aria-hidden={!loaded} loading="lazy" referrerPolicy="no-referrer" onLoad={()=>setState({signature,attempt,loaded:true})} onError={()=>setState({signature,attempt:attempt+1,loaded:false})}/>}
    {loaded&&current?.kind==='product'&&!small&&<span className="dw-cover-origin">对标商品</span>}
    {loaded&&current?.source_id==='ai'&&!small&&<span className="dw-cover-origin">AI 示意图</span>}
  </div>;
}

function StarterArt({title,format,tone}:{title:string;format:string;tone:string}){
  const covers:Record<string,string>={sage:'parent-meeting',blue:'classroom-decor',peach:'paper-craft',sand:'teacher-handbook',lilac:'interview-cards',mint:'family-study'};
  return <div className={'dw-starter-art '+tone} title={format}><img src={'/starter-covers/'+covers[tone]+'.webp'} alt={title+'场景示意，非实测商品'} loading="lazy" style={{width:'100%',height:'100%',objectFit:'cover',display:'block',position:'absolute',inset:0}}/></div>;
}

function JobProgress({job}:{job:TrackedJob}){
  const active=isActiveResearch(job.status),done=job.status==='done';
  const stages=job.kind==='intake'?['读取笔记','分析评论','整理结论']:['寻找样本','筛选来源','分析评论','汇总结论'];
  const stageIndex=done?stages.length:job.stage==='ai'||job.stage==='aggregate'?stages.length-1:job.stage==='comments'?2:job.stage==='note'||job.stage==='details'||job.stage==='select'?1:0;
  return <div className={'dw-progress '+(!active&&!done?'dw-progress-error':'')} role="status" aria-live="polite">
    <div className="dw-progress-steps">{stages.map((label,index)=><span key={label} className={done||index<stageIndex?'is-done':active&&index===stageIndex?'is-current':''}>{done||index<stageIndex?<CheckCircle2 size={18}/>:active&&index===stageIndex?<LoaderCircle size={18} className="spin"/>:<span className="dw-step-dot"/>}{label}</span>)}</div>
    <div className="dw-progress-message">{done?<Check size={16}/>:!active?<Target size={16}/>:null}<span>{job.message|| (done?'本轮研究已完成':'正在研究')}{active&&job.completed_count!=null&&job.selected_count!=null?` · ${job.completed_count}/${job.selected_count}`:''}</span></div>
  </div>;
}

export default function DiscoveryWorkspace(props:Props){
  const {initialOpportunityId,initialKeyword,admin}=props;
  const [input,setInput]=useState(initialKeyword||''),[category,setCategory]=useState<DiscoveryCategory>('全部方向');
  const [view,setView]=useState<'directions'|'starters'|'calendar'|'archived'>(props.initialCalendar?'calendar':'directions');
  const [directions,setDirections]=useState<Direction[]>([]),[loading,setLoading]=useState(true),[loadError,setLoadError]=useState('');
  const [detail,setDetail]=useState<Detail|null>(null),[detailLoading,setDetailLoading]=useState(false),[detailError,setDetailError]=useState('');
  const [confirmation,setConfirmation]=useState<Confirmation|null>(null),[busy,setBusy]=useState(false),[job,setJob]=useState<TrackedJob|null>(null);
  const [pendingNavigation,setPendingNavigation]=useState<string|null>(null);
  const [actionError,setActionError]=useState(''),[revision,setRevision]=useState(0),[showAllNotes,setShowAllNotes]=useState(false),[showAllComments,setShowAllComments]=useState(false);
  const mounted=useRef(true),lock=useRef(false),viewChosen=useRef(!!props.initialCalendar),handledJobs=useRef(new Set<string>()),propsRef=useRef(props);
  propsRef.current=props;
  // Only the submission must stay on this page. Persisted background jobs are safe to leave.
  usePublishingGuard(false,busy,'研究请求正在提交，请等待完成');
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    // Navigate after the guard sees busy=false, not from inside the submitting handler.
    if(!busy&&pendingNavigation){setPendingNavigation(null);propsRef.current.onOpenResearch(pendingNavigation);}
  },[busy,pendingNavigation]);
  useEffect(()=>{if(initialKeyword)setInput(initialKeyword);},[initialKeyword]);

  useEffect(()=>{
    let alive=true;setLoading(true);setLoadError('');
    Promise.all((['candidate','approved','archived'] as const).map(status=>api<{opportunities:Direction[]}>('/opportunities?status='+status)))
      .then(results=>{if(!alive)return;const all=results.flatMap(result=>result.opportunities);setDirections(all.sort((a,b)=>b.updated_at.localeCompare(a.updated_at)));if(!viewChosen.current&&!all.some(item=>item.status!=='archived'))setView('starters');})
      .catch(error=>{if(alive)setLoadError(errorMessage(error));}).finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[revision]);

  useEffect(()=>{
    if(!directions.some(item=>['queued','running','submitting'].includes(item.cover_status||'')))return;
    const timer=window.setTimeout(()=>setRevision(value=>value+1),6000);
    return()=>window.clearTimeout(timer);
  },[directions]);

  useEffect(()=>{
    let alive=true;setDetailError('');setShowAllNotes(false);setShowAllComments(false);
    if(!initialOpportunityId){setDetail(null);setDetailLoading(false);return;}
    setDetail(old=>old?.id===initialOpportunityId?old:null);setDetailLoading(true);
    api<{opportunity:Detail}>('/opportunities/detail?id='+encodeURIComponent(initialOpportunityId))
      .then(result=>{if(alive)setDetail(result.opportunity);}).catch(error=>{if(alive)setDetailError(errorMessage(error));})
      .finally(()=>{if(alive)setDetailLoading(false);});
    return()=>{alive=false;};
  },[initialOpportunityId,revision]);

  // Recover persisted jobs without starting any third-party request.
  useEffect(()=>{
    let alive=true;setJob(null);
    const target=initialOpportunityId?'?opportunity_id='+encodeURIComponent(initialOpportunityId):'';
    const intake=initialOpportunityId?target:'?scope=untargeted';
    Promise.all([
      api<{jobs:ResearchJob[]}>('/opportunities/research-jobs'+target).then(result=>result.jobs.map(item=>({...item,kind:'research' as const}))),
      api<{jobs:ResearchJob[]}>('/opportunities/jobs'+intake).then(result=>result.jobs.map(item=>({...item,kind:'intake' as const}))),
    ]).then(([research,intakes])=>{
      if(!alive)return;
      const active=[...research,...intakes].find(item=>isActiveResearch(item.status));
      const recent=active||(initialOpportunityId?research[0]||intakes[0]:null);
      if(recent){if(!isActiveResearch(recent.status))handledJobs.current.add(recent.id);setJob(current=>isActiveResearch(current?.status)?current:recent);}
    }).catch(error=>{if(alive)setActionError('任务状态读取失败：'+errorMessage(error));});
    return()=>{alive=false;};
  },[initialOpportunityId]);

  useEffect(()=>{
    if(!job||!isActiveResearch(job.status))return;
    let alive=true,timer:number|undefined;
    const tracked=job;
    async function poll(){
      try{
        const next=await api<ResearchJob>('/opportunities/'+(tracked.kind==='research'?'research-job':'job')+'?id='+encodeURIComponent(tracked.id));
        if(!alive)return;
        setJob({...next,kind:tracked.kind});
        if(!isActiveResearch(next.status)){
          if(!handledJobs.current.has(next.id)){
            handledJobs.current.add(next.id);setRevision(value=>value+1);
            if(next.status==='done'){
              propsRef.current.notify('研究结果已保存');
              if(next.opportunity_id&&!propsRef.current.initialOpportunityId)propsRef.current.onOpenResearch(next.opportunity_id);
            }else setActionError(next.error||next.message||'本轮研究未完成，可以重试');
          }
          return;
        }
      }catch(error){if(alive)setActionError('进度暂未更新：'+errorMessage(error));}
      if(alive)timer=window.setTimeout(()=>void poll(),2500);
    }
    timer=window.setTimeout(()=>void poll(),1600);
    return()=>{alive=false;window.clearTimeout(timer);};
  },[job?.id,job?.status,job?.kind]);

  const active=isActiveResearch(job?.status),blocked=busy||active;
  function askResearch(value:string,id?:string){
    if(!admin||blocked||!value.trim())return;
    const mode=/https?:\/\//i.test(value)?'link':'keyword';
    if(mode==='keyword'&&value.trim().length>80){setActionError('方向关键词最多 80 字，缩小到一个人群和场景就好。');return;}
    setActionError('');setConfirmation({value:value.trim(),id,mode});
  }
  async function startResearch(){
    if(!confirmation||!admin||lock.current)return;
    lock.current=true;setBusy(true);setActionError('');
    let opportunityId=confirmation.id;
    try{
      if(confirmation.mode==='link'){
        const result=await api<ResearchJob>('/opportunities/intake',{share_text:confirmation.value,...(opportunityId?{opportunity_id:opportunityId}:{})});
        if(mounted.current){setJob({...result,kind:'intake'});setConfirmation(null);}
      }else{
        if(!opportunityId){
          const result=await api<{opportunity:Detail}>('/opportunities/create',{title:confirmation.value});opportunityId=result.opportunity.id;
        }
        if(!mounted.current)return;
        const result=await api<ResearchJob>('/opportunities/research',{opportunity_id:opportunityId,keyword:confirmation.value,max_notes:4,search_count:20});
        if(mounted.current){setJob({...result,kind:'research'});setConfirmation(null);setRevision(value=>value+1);setPendingNavigation(opportunityId);}
      }
    }catch(error){if(mounted.current){setActionError(errorMessage(error));propsRef.current.report(errorMessage(error));if(opportunityId&&!confirmation.id){setConfirmation(current=>current?{...current,id:opportunityId}:null);setRevision(value=>value+1);}}}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  }
  async function changeStatus(status:OpportunityStage){
    if(!admin||!detail||lock.current)return;
    lock.current=true;setBusy(true);setActionError('');
    try{
      await api('/opportunities/status',{id:detail.id,status});
      if(!mounted.current)return;
      propsRef.current.notify(status==='approved'?'已加入持续关注':status==='archived'?'已标记为暂不考虑':'已恢复研究');setRevision(value=>value+1);
    }catch(error){if(mounted.current){setActionError(errorMessage(error));propsRef.current.report(errorMessage(error));}}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  }
  async function generateCover(item:Direction){
    let task:string|null=null;
    if(item.cover_status==='unknown'){
      task=await promptAction('填写服务商后台的原任务编号，继续查询这次封面。',{title:'恢复封面任务'});
      if(!task)return;
    }else if(!await confirmAction('生成一张与“'+item.title+'”匹配的封面，按绘图服务计费。',{title:'生成研究封面',confirmLabel:'生成封面'}))return;
    try{await api('/opportunities/cover-generate',{id:item.id,confirm_cost:true,...(task?{task_id:task}:{})});props.notify('封面正在生成');setRevision(value=>value+1);}catch(error){props.report(errorMessage(error));}
  }
  const visibleDirections=useMemo(()=>directions.filter(item=>(view==='archived'?item.status==='archived':item.status!=='archived')&&(category==='全部方向'||inferDiscoveryCategory(item.title)===category)),[directions,view,category]);
  const starters=discoverySeeds.filter(item=>category==='全部方向'||item.category===category);
  const demand=useMemo(()=>summarizeDemand(detail?.evidence||[]),[detail]);
  const authorCount=sourceAuthorCount(detail?.notes||[]),coverage=detail?.analysis?.coverage;

  const confirmDialog=confirmation&&<Modal title={confirmation.mode==='link'?'分析这条笔记':'开始一轮研究'} close={()=>{if(!busy)setConfirmation(null);}} compact>
    <div className="dw-confirm">
      <div className="dw-confirm-summary"><div className="dw-confirm-icon" aria-hidden="true"><Sparkles size={23}/></div><div><h3>{confirmation.mode==='link'?'从笔记中寻找需求':confirmation.value}</h3><p>{confirmation.mode==='link'?'读取笔记和最多 100 条公开评论，整理需求依据。':'搜索最多 20 篇笔记，自动选择最多 4 篇，分析评论并汇总结论。'}</p></div></div>
      {confirmation.mode==='link'&&<div className="dw-confirm-link">{confirmation.value}</div>}
      {confirmation.mode==='keyword'&&<div className="dw-selection-rule"><strong>怎么选样本？</strong><span><Check size={14}/>先看与关键词是否相关</span><span><Check size={14}/>优先不同作者，避免单一来源</span><span><Check size={14}/>再看评论量与互动表现</span></div>}
      <div className="dw-cost"><span>研究范围</span><strong>{confirmation.mode==='link'?'这篇笔记与公开评论':'最多 20 篇相关笔记'}</strong><small>开始后可离开页面，完成后会自动保存结果。</small></div>
      <p>采集、文字分析与新封面按接口计费，已有封面复用。</p>
      {actionError&&<p className="dw-error" role="alert">{actionError}</p>}
      <div className="dw-confirm-actions"><button onClick={()=>setConfirmation(null)} disabled={busy}>暂不开始</button><button className="dw-primary" onClick={()=>void startResearch()} disabled={busy}>{busy?<LoaderCircle className="spin" size={16}/>:<Sparkles size={16}/>}确认研究</button></div>
    </div>
  </Modal>;

  if(initialOpportunityId)return <div className="dw-workspace dw-research">
    <button className="dw-back" onClick={()=>props.onOpenResearch('')}><ArrowLeft size={16}/>返回发现</button>
    {detailError?<div className="dw-panel dw-state"><Target size={28}/><h2>这个方向暂时打不开</h2><p role="alert">{detailError}</p><button onClick={()=>setRevision(value=>value+1)}>重新读取</button></div>:!detail?<div className="dw-panel dw-state"><LoaderCircle className="spin" size={26}/><p>正在读取研究结果…</p></div>:<>
      <div className="dw-research-heading"><div><span className="dw-kicker">产品方向研究</span><h1>{detail.title}<span>，值得做哪一种？</span></h1><p>已收录 {num(detail.source_count)} 篇来源 · {num(detail.evidence_count)} 条评论依据{authorCount>0?` · 来自 ${authorCount} 位作者`:''}</p></div><div className="dw-heading-actions">{detail.status==='archived'?<button disabled={!admin||blocked} onClick={()=>void changeStatus('candidate')}>恢复研究</button>:<button className="dw-subtle" disabled={!admin||blocked} onClick={()=>void changeStatus('archived')}>暂不考虑</button>}<button className="dw-outline" disabled={!admin||blocked} onClick={()=>askResearch(detail.title,detail.id)}>{blocked?<LoaderCircle size={16} className="spin"/>:<RefreshCw size={16}/>}补充研究</button></div></div>
      {job&&<JobProgress job={job}/>} {actionError&&!confirmation&&<p className="dw-error" role="alert">{actionError}</p>}
      <section className="dw-conclusion dw-panel"><div className="dw-insight-icon"><Lightbulb size={28}/></div><div className="dw-conclusion-copy"><h2>{detail.source_count?'先看证据，再决定是否试做':'这个方向，还需要市场依据'}</h2><p>{detail.analysis?.summary||'开始一轮研究，系统会一起完成找样本、分析评论和整理结论。'}</p>
        {coverage?<span className={'dw-coverage '+(coverage.truncated?'is-partial':'')}><BookOpen size={12}/>{researchCoverageText(coverage)}</span>:detail.source_count>1?<span className="dw-coverage is-partial">历史分析未记录汇总范围，建议补充研究。</span>:null}
        {detail.source_count>0&&<span className="dw-tiny">AI 建议，不是成交结论</span>}</div><div className="dw-conclusion-actions"><button className="dw-primary" disabled={!admin||blocked} onClick={()=>props.onCreateNote(detail.id)}><Sparkles size={16}/>制作这个商品</button>{detail.status!=='approved'&&<button className="dw-outline" disabled={!admin||blocked} onClick={()=>void changeStatus('approved')}><Bookmark size={16}/>持续关注</button>}<button className="dw-outline" onClick={()=>props.onFindProducts(detail.analysis?.search_keywords?.[0]||detail.title,detail.id)}>查找对标商品</button></div></section>
      <div className="dw-research-grid">
        <section className="dw-panel dw-evidence-panel"><div className="dw-section-heading"><h2>市场上已经在卖什么</h2>{detail.products.length>0&&<button className="dw-text-button" onClick={()=>props.onFindProducts(detail.title,detail.id)}>查找更多<ChevronRight size={14}/></button>}</div>
          {detail.products.length?<div className="dw-market-grid">{detail.products.slice(0,3).map(product=><article className="dw-market-card" key={product.product_key||product.product_id}><Cover src={product.cover} title={product.title||'对标商品'}/><h3>{product.title||'商品信息待补充'}</h3><div className="dw-market-numbers"><strong>{product.price_text||money(product.price)}</strong><span>{product.sold_text?`公开销量 ${product.sold_text}`:product.sold!=null?`公开已售 ${num(product.sold)}`:'销量待补充'}</span></div>{safeImageUrl(product.url)&&<a className="dw-text-button" href={safeImageUrl(product.url)} target="_blank" rel="noreferrer">查看商品<ArrowUpRight size={13}/></a>}</article>)}</div>:<div className="dw-empty-market"><div className="dw-empty-samples"><Package/><Layers3/><Search/></div><h3>还没有关联对标商品</h3><p>补上价格、交付形式和公开销量这一侧的证据。</p><button className="dw-outline" onClick={()=>props.onFindProducts(detail.title,detail.id)}>找同类商品<ArrowRight size={15}/></button></div>}
          {detail.products.length>3&&<p className="dw-tiny">已关联 {detail.products.length} 个对标商品，展示前 3 个。</p>}
        </section>
        <section className="dw-panel dw-evidence-panel"><div className="dw-section-heading"><h2>评论里反复出现的要求</h2></div>
          {demand.groups.length?<><div className="dw-demand-chart" role="img" aria-label={demand.groups.slice(0,5).map(group=>`${group.label}：${group.count} 条评论`).join('；')}>{demand.groups.slice(0,5).map(group=><div className="dw-demand-row" key={group.label}><span title={group.label}>{group.label}</span><div><i style={{width:`${Math.max(4,group.count/Math.max(1,demand.groups[0].count)*100)}%`}}/></div><strong>{group.count}</strong></div>)}</div><p className="dw-chart-note">全部已保存依据 · 同一评论可属于多类</p><div className="dw-demand-stats"><span><MessageCircle size={17}/>索要 / 获取 <b>{demand.requests}</b></span><span><Target size={17}/>询价 / 购买提及 <b>{demand.purchaseMentions}</b></span></div><p className="dw-tiny dw-bottom-note">按原文用词统计，包含否定与疑问，不代表购买意愿。</p></>:<div className="dw-panel-empty"><MessageCircle size={31}/><h3>还没有可引用的需求评论</h3><p>{detail.source_count?'已有笔记，但不足以判断具体需求。可补充不同作者的样本。':'完成研究后，在这里看真实评论支持了什么。'}</p></div>}
        </section>
        <section className="dw-panel dw-evidence-panel dw-sources"><div className="dw-section-heading"><h2>来源笔记</h2>{detail.notes.length>3&&<button className="dw-text-button" onClick={()=>setShowAllNotes(value=>!value)}>{showAllNotes?'收起':`查看 ${detail.notes.length} 篇`}<ChevronRight size={14}/></button>}</div>
          {detail.notes.length?<div className="dw-note-grid">{(showAllNotes?detail.notes:detail.notes.slice(0,3)).map(note=><article key={note.id} className="dw-note-card"><a href={safeNoteUrl(note.id,note.url)||undefined} target="_blank" rel="noreferrer"><Cover src={note.cover} candidates={note.cover_candidates} title={note.title||'来源笔记'}/><h3>{note.title||'笔记标题待补充'}</h3></a><p className="dw-note-author">{note.author_name||'作者未知'}</p><div className="dw-note-metrics"><span title="点赞"><Heart size={13}/>{num(note.likes)}</span><span title="评论"><MessageCircle size={13}/>{num(note.comments)}</span><span title="收藏"><Bookmark size={13}/>{num(note.collects)}</span></div></article>)}</div>:<div className="dw-panel-empty"><BookOpen size={31}/><h3>研究后自动保存来源</h3><p>笔记、作者和原链接一起保留，随时回看。</p></div>}
          {demand.comments.length>0&&<div className="dw-quotes"><div className="dw-section-heading"><h3>评论原文</h3>{demand.comments.length>3&&<button className="dw-text-button" onClick={()=>setShowAllComments(value=>!value)}>{showAllComments?'收起':`查看 ${demand.comments.length} 条`}</button>}</div>{(showAllComments?demand.comments:demand.comments.slice(0,3)).map(comment=>{const note=detail.notes.find(item=>item.id===comment.note_id);return <article className="dw-quote" key={comment.note_id+':'+comment.comment_id}><span className="dw-quote-icon"><MessageCircle size={15}/></span><blockquote>{comment.quote}</blockquote><a href={safeNoteUrl(comment.note_id,note?.url)||undefined} target="_blank" rel="noreferrer" title={note?.title||'来源笔记'}><Cover src={note?.cover} candidates={note?.cover_candidates} title={note?.title||'来源笔记'} small/><span>查看来源<ArrowUpRight size={12}/></span></a></article>;})}</div>}
        </section>
        <section className="dw-panel dw-evidence-panel dw-suggestion"><div className="dw-section-heading"><h2>AI 建议的产品切口</h2><span className="dw-tag dw-tag-amber">建议，非事实</span></div>
          {detail.analysis?.product_form?<><div className="dw-proposal"><div className="dw-proposal-icon"><Layers3 size={30}/></div><span className="dw-kicker">可以怎样做得更具体</span><h3>{detail.analysis.product_form}</h3><p>{detail.plan?.audience||detail.target_audience}</p><ul>{(detail.analysis.package||[]).slice(0,5).map((item,index)=><li key={index}><Check size={16}/><span>{item}</span></li>)}</ul></div><div className="dw-gap"><Target size={21}/><div><strong>还需要确认</strong><p>{detail.analysis.risks?.[0]||'目标用户是否愿意为这个交付内容付费。'}</p></div></div>{(detail.analysis.risks?.length||0)>1&&<details className="dw-more-evidence"><summary>其他待验证项</summary><ul>{detail.analysis.risks.slice(1).map((risk,index)=><li key={index}>{risk}</li>)}</ul></details>}</>:<div className="dw-panel-empty"><Lightbulb size={31}/><h3>不急着做产品</h3><p>先收集用户真正想要什么，再决定具体交付内容。</p></div>}
        </section>
      </div><div className="dw-research-footer"><span>更新于 {dateTime(detail.updated_at)}{detailLoading?' · 正在刷新':''}</span><button className="dw-text-button" onClick={props.onMonitor}>查看市场监控<ArrowRight size={14}/></button></div>
    </>}{confirmDialog}
  </div>;

  return <div className="dw-workspace dw-discovery">
    <div className="dw-heading"><h1>发现下一个值得做的产品</h1></div>
    <form className="dw-search" onSubmit={event=>{event.preventDefault();askResearch(input);}}><Search size={22}/><input aria-label="产品想法或小红书笔记链接" value={input} maxLength={4096} onChange={event=>setInput(event.target.value)} placeholder="输入产品方向，或粘贴小红书笔记链接"/><button className="dw-primary" disabled={!admin||blocked||!input.trim()}>{blocked?<LoaderCircle className="spin" size={17}/>:<Sparkles size={17}/>}开始研究</button></form>
    {job&&isActiveResearch(job.status)&&<JobProgress job={job}/>} {actionError&&!confirmation&&<p className="dw-error" role="alert">{actionError}</p>}
    <nav className="dw-view-tabs" aria-label="研究视图">{([['directions','我的研究'],['starters','参考方向'],['calendar','课件日历'],['archived','暂不考虑']] as const).map(([key,label])=><button type="button" key={key} aria-pressed={view===key} className={view===key?'is-active':''} onClick={()=>{viewChosen.current=true;setView(key);}}>{label}</button>)}</nav>
    {view==='calendar'?<Suspense fallback={<p role="status">正在打开课件日历…</p>}><CourseCalendar admin={admin} researchBusy={blocked} onResearch={word=>{setInput(word);askResearch(word);}} onProduce={props.onCreateCourse} notify={props.notify}/></Suspense>:<>
    <div className="dw-category-tabs" aria-label="方向分类">{discoveryCategories.map(item=><button key={item} className={category===item?'is-active':''} aria-pressed={category===item} onClick={()=>setCategory(item)}>{item}</button>)}</div>
    <section className="dw-panel dw-candidates" aria-label={view==='starters'?'参考方向':view==='archived'?'暂不考虑':'我的研究'}>
      <div className="dw-section-heading"><h2>{view==='starters'?'参考方向':view==='archived'?'暂不考虑':'我的研究'}</h2><span>{view==='starters'?'预设示例 · 尚未验证':visibleDirections.length+' 个方向'}</span></div>
      {loading?<div className="dw-state"><LoaderCircle className="spin" size={25}/><p>正在读取…</p></div>:loadError?<div className="dw-state"><p className="dw-error" role="alert">{loadError}</p><button onClick={()=>setRevision(value=>value+1)}>重试</button></div>:view==='starters'?<div className="dw-card-grid">{starters.map(seed=><article key={seed.title} className="dw-direction-card dw-starter-card">
        <StarterArt title={seed.title} format={seed.format} tone={seed.tone}/><div className="dw-direction-body"><div className="dw-card-title"><h3>{seed.title}</h3><span className="dw-tag">{seed.category}</span></div><p>{seed.scene}</p><div className="dw-card-footer"><span className="dw-tag dw-tag-neutral">预设示例</span><button className="dw-small-button" disabled={!admin||blocked} onClick={()=>{setInput(seed.title);askResearch(seed.title);}}>研究这个<ArrowRight size={13}/></button></div></div>
      </article>)}</div>:visibleDirections.length?<div className="dw-card-grid">{visibleDirections.map(item=>{const visual=directionVisual(item.title,item.id);return <article key={item.id} className="dw-direction-card">
        <button className="dw-cover-link" onClick={()=>props.onOpenResearch(item.id)} aria-label={'查看 '+item.title+' 的研究'}><Cover src={item.cover} candidates={item.cover_candidates} generated={item.generated_cover} illustration={item.generated_cover||visual.src} illustrationTone={visual.tone} title={item.title}/></button>
        <div className="dw-direction-body"><div className="dw-card-title"><h3>{item.title}</h3><span className="dw-tag">{inferDiscoveryCategory(item.title)}</span></div><p>{item.plan?.audience||item.target_audience||'待确认使用人群'}</p><div className="dw-card-evidence"><BookOpen size={13}/>{item.source_count} 篇来源<span>·</span><MessageCircle size={13}/>{item.evidence_count} 条评论依据</div><div className="dw-card-footer"><span className={'dw-tag '+(item.status==='approved'?'dw-tag-green':'dw-tag-neutral')}>{statusText[item.status]}</span>{admin&&<button className="dw-text-button" disabled={['queued','running','submitting'].includes(item.cover_status||'')} onClick={()=>void generateCover(item)}>{['queued','running','submitting'].includes(item.cover_status||'')?'封面生成中':item.cover_status==='unknown'||item.cover_status==='paused'?'继续封面':item.generated_cover?'换封面':'生成封面'}</button>}<button className="dw-small-button" onClick={()=>props.onOpenResearch(item.id)}>继续研究<ArrowRight size={13}/></button></div></div>
      </article>})}</div>:<div className="dw-state"><Compass size={33}/><h3>{view==='archived'?'暂无记录':category==='全部方向'?'还没有研究记录':'该分类暂无研究'}</h3>{view!=='archived'&&<p>输入产品方向开始，或在「参考方向」里选一个示例。</p>}</div>}
    </section></>}{confirmDialog}
  </div>;
}
