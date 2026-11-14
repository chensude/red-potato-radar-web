import { useEffect, useState } from 'react';
import { Archive, ArrowRight, Check, ExternalLink, Inbox, LoaderCircle, PackageCheck, Search, Sparkles } from 'lucide-react';
import { api, dateTime } from './api';
import { Empty, Modal } from './components';
import './opportunities.css';

type Analysis={
  title:string;target_audience:string;problem:string;product_form:string;package:string[];hook:string;
  demand_signals:{label:string;evidence_ids:string[]}[];
  score:{total:number;demand:number;purchase_intent:number;content_signal:number;validation:number};
  confidence:'low'|'medium'|'high';search_keywords:string[];risks:string[];next_actions:string[];summary:string;
};
type Opportunity={id:string;title:string;target_audience:string;problem:string;product_form:string;score:number|null;
  confidence:string;status:'candidate'|'approved'|'archived';analysis:Analysis;created_at:string;updated_at:string;
  approved_at:string|null;source_count:number;evidence_count:number};
type Evidence={kind:'note'|'comment'|'metric';label:string;quote:string;comment_id:string|null;note_id:string;author_name:string|null;likes:number|null};
type Detail=Opportunity&{notes:{id:string;title:string;author_name:string;body:string;likes:number|null;collects:number|null;comments:number|null}[];evidence:Evidence[];products:{product_key:string;product_id:string;title:string|null;shop_name:string|null;url:string|null}[]};
type Job={id:string;status:string;stage:string;message:string;opportunity_id:string|null;requests:number;error:string};

const confidence:Record<string,string>={low:'证据较少',medium:'中等可信',high:'多来源验证'};

export default function OpportunityInbox({admin,notify,report,findProducts}:{
  admin:boolean;notify:(message:string,error?:boolean)=>void;report:(error:unknown)=>void;findProducts:(keyword:string,id:string)=>void;
}){
  const [share,setShare]=useState('');
  const [status,setStatus]=useState<'candidate'|'approved'|'archived'>('candidate');
  const [items,setItems]=useState<Opportunity[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [job,setJob]=useState<Job|null>(null),[detail,setDetail]=useState<Detail|null>(null);
  async function load(){setLoading(true);try{const r=await api<{opportunities:Opportunity[]}>('/opportunities?status='+status);setItems(r.opportunities);}catch(e){report(e);}finally{setLoading(false);}}
  useEffect(()=>{void load();},[status]);
  useEffect(()=>{
    if(!job||!['queued','running'].includes(job.status))return;
    let alive=true;
    const poll=async()=>{try{const current=await api<Job>('/opportunities/job?id='+job.id);if(!alive)return;setJob(current);
      if(current.status==='done'){setBusy(false);setShare('');notify(current.message);await load();if(current.opportunity_id)await open(current.opportunity_id);}
      if(['error','interrupted'].includes(current.status)){setBusy(false);notify(current.message,true);}
    }catch(e){if(alive){setBusy(false);report(e);}}};
    const timer=window.setInterval(()=>void poll(),1800);void poll();return()=>{alive=false;window.clearInterval(timer);};
  },[job?.id,job?.status]);
  async function submit(e:React.FormEvent){e.preventDefault();if(!share.trim())return;setBusy(true);try{setJob(await api<Job>('/opportunities/intake',{share_text:share.trim()}));}catch(error){setBusy(false);report(error);}}
  async function open(id:string){try{const r=await api<{opportunity:Detail}>('/opportunities/detail?id='+id);setDetail(r.opportunity);}catch(e){report(e);}}
  async function move(id:string,next:'candidate'|'approved'|'archived'){
    try{const r=await api<{message:string}>('/opportunities/status',{id,status:next});notify(r.message);setDetail(null);await load();}catch(e){report(e);}
  }
  const running=job&&['queued','running'].includes(job.status);
  return <div className="opportunity-inbox">
    <section className="opportunity-intake">
      <div className="opportunity-intake-copy"><span><Inbox size={16}/>链接收件箱</span><h2>丢进一条笔记，自动变成产品机会</h2><p>系统会采集笔记与公开评论，识别真实需求、购买意图和建议交付物。结果先进入候选池，由你确认后才进入商品资产库。</p></div>
      <form onSubmit={submit}><textarea aria-label="小红书笔记分享链接" value={share} disabled={!admin||busy} onChange={e=>setShare(e.target.value)} placeholder="粘贴小红书笔记分享文字或链接，例如：https://xhslink.cn/o/…"/><button className="primary" disabled={!admin||busy||!share.trim()}>{running?<><LoaderCircle className="spin" size={16}/>正在分析</>:<><Sparkles size={16}/>采集并分析</>}</button></form>
      {job&&<div className={'opportunity-job '+(job.status==='error'?'is-error':'')}><span className={running?'pulse':''}/><div><strong>{job.status==='done'?'分析完成':job.status==='error'?'分析失败':'后台处理中'}</strong><small>{job.message}{job.requests?` · 外部请求 ${job.requests} 次`:''}</small></div></div>}
    </section>
    <div className="opportunity-tabs" role="tablist" aria-label="需求机会状态">
      <button role="tab" aria-selected={status==='candidate'} onClick={()=>setStatus('candidate')}>待验证</button>
      <button role="tab" aria-selected={status==='approved'} onClick={()=>setStatus('approved')}>商品资产</button>
      <button role="tab" aria-selected={status==='archived'} onClick={()=>setStatus('archived')}>暂不考虑</button>
    </div>
    {loading?<div className="opportunity-loading"><LoaderCircle className="spin" size={18}/>正在读取需求机会…</div>:items.length?<div className="opportunity-grid">{items.map(item=><article key={item.id} className="opportunity-card">
      <div className="opportunity-card-top"><span className={'opportunity-score '+((item.score||0)>=7?'is-strong':'')}>{item.score==null?'—':item.score.toFixed(1)}<small>/10</small></span><span className="opportunity-confidence">{confidence[item.confidence]||item.confidence}</span></div>
      <h3>{item.title}</h3><p>{item.analysis.summary||item.problem}</p>
      <div className="opportunity-package">{item.analysis.package.slice(0,5).map(value=><span key={value}>{value}</span>)}</div>
      <div className="opportunity-card-meta"><span>{item.source_count} 篇来源</span><span>{item.evidence_count} 条需求证据</span><span>{dateTime(item.updated_at)}</span></div>
      <button className="opportunity-open" onClick={()=>void open(item.id)}>查看机会卡 <ArrowRight size={15}/></button>
    </article>)}</div>:<Empty title={status==='candidate'?'还没有需求候选':'这里暂时没有商品资产'} text={status==='candidate'?'把第一条小红书笔记粘贴到上方，系统会自动生成机会卡。':'候选机会确认入库后，会出现在这里。'}/>} 
    {detail&&<Modal title="产品机会卡" close={()=>setDetail(null)}><div className="opportunity-detail">
      <header><div><span className="opportunity-detail-label">{detail.status==='approved'?'商品资产':'需求候选'}</span><h2>{detail.title}</h2><p>{detail.analysis.summary}</p></div><span className="opportunity-detail-score">{detail.score?.toFixed(1)||'—'}<small>/10</small></span></header>
      <div className="opportunity-score-grid"><span>需求强度<strong>{detail.analysis.score.demand}</strong></span><span>购买意图<strong>{detail.analysis.score.purchase_intent}</strong></span><span>内容信号<strong>{detail.analysis.score.content_signal}</strong></span><span>验证程度<strong>{detail.analysis.score.validation}</strong></span></div>
      <section><h3>谁在为什么付费</h3><dl><dt>目标用户</dt><dd>{detail.target_audience}</dd><dt>真实任务</dt><dd>{detail.problem}</dd><dt>产品形态</dt><dd>{detail.product_form}</dd></dl></section>
      <section><h3>建议交付内容</h3><div className="opportunity-package large">{detail.analysis.package.map(value=><span key={value}>{value}</span>)}</div></section>
      <section><h3>评论区需求证据</h3>{detail.evidence.filter(e=>e.kind==='comment').length?<div className="opportunity-evidence">{detail.evidence.filter(e=>e.kind==='comment').map((e,index)=><blockquote key={(e.comment_id||'')+index}><p>“{e.quote}”</p><footer>{e.label}{e.author_name?` · ${e.author_name}`:''}</footer></blockquote>)}</div>:<p className="opportunity-muted">本次未识别到可引用的评论购买意图，需继续补充其他来源。</p>}</section>
      <section><h3>还缺什么验证</h3><ul>{detail.analysis.risks.map(value=><li key={value}>{value}</li>)}</ul></section>
      {!!detail.products.length&&<section><h3>已关联的对标商品</h3><div className="opportunity-sources">{detail.products.map(product=>product.url?<a key={product.product_key} href={product.url} target="_blank" rel="noreferrer"><ExternalLink size={13}/>{product.title||product.product_id}{product.shop_name?` · ${product.shop_name}`:''}</a>:<span key={product.product_key}>{product.title||product.product_id}</span>)}</div></section>}
      <section><h3>下一步</h3><ul>{detail.analysis.next_actions.map(value=><li key={value}>{value}</li>)}</ul></section>
      <div className="opportunity-sources">{detail.notes.map(note=><a key={note.id} href={'https://www.xiaohongshu.com/explore/'+note.id} target="_blank" rel="noreferrer"><ExternalLink size={13}/>{note.title||'查看来源笔记'} · 赞 {note.likes??'—'} / 藏 {note.collects??'—'} / 评 {note.comments??'—'}</a>)}</div>
      {admin&&<div className="opportunity-actions"><button onClick={()=>findProducts(detail.analysis.search_keywords[0]||detail.title,detail.id)}><Search size={15}/>查找对标商品</button>{detail.status!=='approved'&&<button className="primary" onClick={()=>void move(detail.id,'approved')}><PackageCheck size={15}/>确认进入商品资产</button>}{detail.status==='approved'&&<button onClick={()=>void move(detail.id,'candidate')}><Check size={15}/>退回继续验证</button>}{detail.status!=='archived'&&<button onClick={()=>void move(detail.id,'archived')}><Archive size={15}/>暂不考虑</button>}</div>}
    </div></Modal>}
  </div>;
}
