import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Inbox, LoaderCircle, PackageCheck, Plus, Sparkles } from 'lucide-react';
import { api, dateTime } from './api';
import { Empty, Modal } from './components';
import OpportunityDossier from './OpportunityDossier';
import { stageLabel } from './opportunityTypes';
import type { Opportunity, OpportunityDetail, OpportunityStage } from './opportunityTypes';
import './opportunities.css';

type Job={id:string;status:string;stage:string;message:string;opportunity_id:string|null;requests:number;error:string};
type Props={mode?:'find'|'assets';admin:boolean;notify:(message:string,error?:boolean)=>void;report:(error:unknown)=>void;
  findProducts:(keyword:string,id:string)=>void;initialOpportunityId?:string;initialTab?:string;
  select:(id?:string)=>void;moveTo:(id:string,status:OpportunityStage)=>void;createDraft:(id:string)=>void;openNote:(id:number,opportunity:string)=>void};

export default function OpportunityInbox({mode='find',admin,notify,report,findProducts,initialOpportunityId,initialTab,select,moveTo,createDraft,openNote}:Props){
  const [entry,setEntry]=useState<'keyword'|'link'>('keyword'),[share,setShare]=useState(''),[keyword,setKeyword]=useState('');
  const [status,setStatus]=useState<OpportunityStage>(mode==='assets'?'approved':'candidate');
  const [items,setItems]=useState<Opportunity[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [moving,setMoving]=useState(false);
  const [job,setJob]=useState<Job|null>(null),[detail,setDetail]=useState<OpportunityDetail|null>(null),[detailLoading,setDetailLoading]=useState(false);
  const [revision,setRevision]=useState(0),[detailRevision,setDetailRevision]=useState(0),[detailError,setDetailError]=useState('');
  const dirty=useRef(false);
  const running=!!job&&['queued','running'].includes(job.status);
  const reload=()=>setRevision(value=>value+1);
  useEffect(()=>{if(mode!=='find')return;let alive=true;api<{jobs:Job[]}>('/opportunities/jobs?scope=untargeted').then(result=>{if(!alive)return;const active=result.jobs.find(item=>['queued','running'].includes(item.status));if(active){setJob(old=>old||active);setBusy(true);}}).catch(report);return()=>{alive=false;};},[mode]);
  useEffect(()=>{let alive=true;setLoading(true);api<{opportunities:Opportunity[]}>('/opportunities?status='+status).then(result=>{if(alive)setItems(result.opportunities);}).catch(error=>{if(alive)report(error);}).finally(()=>{if(alive)setLoading(false);});return()=>{alive=false;};},[status,revision]);
  useEffect(()=>{let alive=true;setDetailError('');if(!initialOpportunityId){setDetail(null);setDetailLoading(false);dirty.current=false;return;}
    if(detail?.id!==initialOpportunityId){setDetail(null);dirty.current=false;}
    setDetailLoading(true);api<{opportunity:OpportunityDetail}>('/opportunities/detail?id='+initialOpportunityId).then(result=>{if(alive){setDetail(result.opportunity);if(mode==='find'&&result.opportunity.status!=='approved')setStatus(result.opportunity.status);}}).catch(error=>{if(alive){setDetailError(error instanceof Error?error.message:String(error));report(error);}}).finally(()=>{if(alive)setDetailLoading(false);});return()=>{alive=false;};
  },[initialOpportunityId,detailRevision]);
  useEffect(()=>{if(!running||!job)return;let alive=true;let timer:number|undefined;
    async function poll(){try{const current=await api<Job>('/opportunities/job?id='+job!.id);if(!alive)return;setJob(current);
      if(current.status==='done'){setBusy(false);setShare('');notify(current.message);reload();if(current.opportunity_id&&!dirty.current)select(current.opportunity_id);}
      else if(['error','interrupted'].includes(current.status)){setBusy(false);notify(current.message,true);}
      else timer=window.setTimeout(()=>void poll(),1800);
    }catch(error){if(alive){report(error);timer=window.setTimeout(()=>void poll(),5000);}}}
    void poll();return()=>{alive=false;window.clearTimeout(timer);};
  },[job?.id,running]);
  function leave(action:()=>void){if(!moving)action();}
  async function submit(event:React.FormEvent){event.preventDefault();setBusy(true);try{
    if(entry==='keyword'){const result=await api<{opportunity:OpportunityDetail}>('/opportunities/create',{title:keyword.trim()});setKeyword('');setStatus('candidate');reload();select(result.opportunity.id);notify('方向已建立，先找笔记和商品验证');setBusy(false);}
    else setJob(await api<Job>('/opportunities/intake',{share_text:share.trim()}));
  }catch(error){setBusy(false);report(error);}}
  async function move(next:OpportunityStage){if(!detail||moving)return;setMoving(true);try{const result=await api<{message:string}>('/opportunities/status',{id:detail.id,status:next});notify(result.message);reload();moveTo(detail.id,next);setDetailRevision(value=>value+1);}catch(error){report(error);}finally{setMoving(false);}}
  const empty=status==='candidate'?{title:'还没有产品方向',text:'输入一个想做的资料类型，或粘贴一条笔记开始。'}:status==='approved'?{title:'还没有准备做的产品',text:'先去“找产品”，把值得继续的方向标记为“准备做这个”。'}:{title:'暂时没有搁置的方向',text:'暂不考虑的方向会保留在这里，也能重新判断。'};
  return <div className={'opportunity-inbox '+(mode==='assets'?'is-assets':'')}>
    {mode==='find'?<section className="opportunity-intake">
      <div className="opportunity-intake-copy"><span><Inbox size={16}/>找一个值得做的小产品</span><h2>{entry==='keyword'?'有个方向，先看看有没有需求':'从一条笔记，找真实需求'}</h2><p>{entry==='keyword'?'例如家长会 PPT、面试资料、旅行攻略。先建方向，再验证。':'系统整理笔记和公开评论；采集和 AI 分析会调用已配置的接口。'}</p></div>
      <div className="opportunity-entry"><div className="opportunity-entry-tabs"><button type="button" disabled={busy} aria-pressed={entry==='keyword'} onClick={()=>setEntry('keyword')}>我有一个方向</button><button type="button" disabled={busy} aria-pressed={entry==='link'} onClick={()=>setEntry('link')}>我有笔记链接</button></div>
        <form onSubmit={submit}>{entry==='keyword'?<input aria-label="想做的产品方向" maxLength={160} disabled={!admin||busy} value={keyword} onChange={e=>setKeyword(e.target.value)} placeholder="例如：家长会 PPT"/>:<textarea aria-label="小红书笔记分享链接" disabled={!admin||busy} value={share} onChange={e=>setShare(e.target.value)} placeholder="粘贴小红书分享文字或链接"/>}<button className="primary" disabled={!admin||busy||!(entry==='keyword'?keyword:share).trim()}>{busy?<><LoaderCircle className="spin" size={16}/>{running?'正在分析':'正在建立'}</>:entry==='keyword'?<><Plus size={16}/>建立方向</>:<><Sparkles size={16}/>分析笔记</>}</button></form>
      </div>{job&&<div className={'opportunity-job '+(['error','interrupted'].includes(job.status)?'is-error':'')} role="status"><span className={running?'pulse':''}/><div><strong>{job.status==='done'?'分析完成':['error','interrupted'].includes(job.status)?'分析未完成':'正在处理'}</strong><small>{job.message}</small></div></div>}
    </section>:<section className="opportunity-assets-intro"><PackageCheck size={21}/><div><h2>把选中的方向，做成可测试的小产品</h2><p>填交付清单 → 写测试笔记 → 记录咨询和成交。</p></div></section>}
    {mode==='find'&&<div className="opportunity-tabs" role="tablist" aria-label="产品方向状态"><button role="tab" aria-selected={status==='candidate'} onClick={()=>setStatus('candidate')}>待判断</button><button role="tab" aria-selected={status==='archived'} onClick={()=>setStatus('archived')}>暂不考虑</button></div>}
    {loading?<div className="opportunity-loading"><LoaderCircle className="spin" size={18}/>正在读取…</div>:items.length?<div className="opportunity-grid">{items.map(item=><article key={item.id} className="opportunity-card"><div className="opportunity-card-top"><span className={'opportunity-stage '+item.status}>{stageLabel[item.status]}</span><span className="opportunity-evidence-count">{item.evidence_count?`${item.evidence_count} 条评论依据`:'需求待验证'}</span></div><h3>{item.title}</h3><dl className="opportunity-card-facts"><dt>给谁用</dt><dd>{item.plan?.audience||item.target_audience||'还需要确认目标用户'}</dd><dt>{mode==='assets'?'交付什么':'已有依据'}</dt><dd>{mode==='assets'?item.plan?.deliverables||'点击填写交付清单':`${item.source_count} 篇笔记 · ${item.evidence_count} 条评论`}</dd><dt>{mode==='assets'?'测试进度':'下一步'}</dt><dd>{mode==='assets'?`${item.pending_count??0} 篇待发布 · ${item.published_count??0} 篇已发布`:item.source_count?item.analysis.risks?.[0]||'再找同类商品验证需求':'找相关笔记，看看评论里有没有需求'}</dd></dl><div className="opportunity-card-meta">更新于 {dateTime(item.updated_at)}</div><button className="opportunity-open" onClick={()=>select(item.id)}>{mode==='assets'?'继续准备 / 看测试结果':'查看与验证'}<ArrowRight size={15}/></button></article>)}</div>:<Empty title={empty.title} text={empty.text}/>}
    {initialOpportunityId&&<Modal title="产品方向档案" close={()=>leave(()=>select(undefined))}>{detail?<OpportunityDossier key={detail.id} detail={detail} initialTab={initialTab} admin={admin} busy={moving} notify={notify} report={report} saved={value=>{setDetail(value);reload();}} refresh={()=>{reload();setDetailRevision(value=>value+1);}} dirtyChanged={value=>{dirty.current=value;}} move={next=>void move(next)} findProducts={()=>leave(()=>findProducts(detail.analysis.search_keywords?.[0]||detail.title,detail.id))} createDraft={()=>leave(()=>createDraft(detail.id))} openNote={id=>leave(()=>openNote(id,detail.id))}/>:detailLoading?<div className="opportunity-loading"><LoaderCircle className="spin" size={18}/>正在打开方向…</div>:<div role="alert" className="empty"><h3>暂时无法打开方向</h3><p>{detailError}</p><button onClick={()=>setDetailRevision(value=>value+1)}>重试</button></div>}</Modal>}
  </div>;
}
