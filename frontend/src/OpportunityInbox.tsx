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
type Mode='find'|'assets';

const stageLabel:Record<Opportunity['status'],string>={candidate:'待判断',approved:'准备产品',archived:'暂不考虑'};

export default function OpportunityInbox({mode='find',admin,notify,report,findProducts}:{
  mode?:Mode;admin:boolean;notify:(message:string,error?:boolean)=>void;report:(error:unknown)=>void;findProducts:(keyword:string,id:string)=>void;
}){
  const [share,setShare]=useState('');
  const [status,setStatus]=useState<Opportunity['status']>(()=>mode==='assets'?'approved':'candidate');
  const [items,setItems]=useState<Opportunity[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [job,setJob]=useState<Job|null>(null),[detail,setDetail]=useState<Detail|null>(null);
  async function load(){setLoading(true);try{const r=await api<{opportunities:Opportunity[]}>('/opportunities?status='+status);setItems(r.opportunities);}catch(e){report(e);}finally{setLoading(false);}}
  useEffect(()=>{setStatus(mode==='assets'?'approved':'candidate');},[mode]);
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
  async function move(id:string,next:Opportunity['status']){
    try{const r=await api<{message:string}>('/opportunities/status',{id,status:next});notify(r.message);setDetail(null);await load();}catch(e){report(e);}
  }
  const running=job&&['queued','running'].includes(job.status);
  const empty=status==='candidate'
    ?{title:'还没有要判断的产品方向',text:'粘贴一条有人求资料、求链接或询问购买的笔记试试。'}
    :status==='approved'
      ?{title:'还没有准备做的产品',text:'先去“找产品”，把证据更充分的方向标记为“准备做这个”。'}
      :{title:'这里还没有内容',text:'暂时不做的方向会保留在这里，以后还能重新判断。'};
  return <div className={'opportunity-inbox '+(mode==='assets'?'is-assets':'')}>
    {mode==='find'?<section className="opportunity-intake">
      <div className="opportunity-intake-copy"><span><Inbox size={16}/>从一条笔记开始</span><h2>粘贴笔记，看看能不能做成产品</h2><p>系统会整理笔记和公开评论里的需求，并告诉你下一步还要验证什么。</p></div>
      <form onSubmit={submit}><textarea aria-label="小红书笔记分享链接" value={share} disabled={!admin||busy} onChange={e=>setShare(e.target.value)} placeholder="粘贴小红书分享文字或链接，例如：https://xhslink.cn/o/…"/><button className="primary" disabled={!admin||busy||!share.trim()}>{running?<><LoaderCircle className="spin" size={16}/>正在分析</>:<><Sparkles size={16}/>开始分析</>}</button></form>
      {job&&<div className={'opportunity-job '+(job.status==='error'?'is-error':'')}><span className={running?'pulse':''}/><div><strong>{job.status==='done'?'分析完成':job.status==='error'?'分析失败':'正在处理'}</strong><small>{job.message}</small></div></div>}
    </section>:<section className="opportunity-assets-intro"><PackageCheck size={21}/><div><h2>已经决定继续做的产品方向</h2><p>先把目标用户、产品形式和参考商品准备清楚，再进入内容测试。</p></div></section>}
    {mode==='find'&&<div className="opportunity-tabs" role="tablist" aria-label="产品方向状态">
      <button role="tab" aria-selected={status==='candidate'} onClick={()=>setStatus('candidate')}>待判断</button>
      <button role="tab" aria-selected={status==='archived'} onClick={()=>setStatus('archived')}>暂不考虑</button>
    </div>}
    {loading?<div className="opportunity-loading"><LoaderCircle className="spin" size={18}/>正在读取产品方向…</div>:items.length?<div className="opportunity-grid">{items.map(item=><article key={item.id} className="opportunity-card">
      <div className="opportunity-card-top"><span className={'opportunity-stage '+item.status}>{stageLabel[item.status]}</span><span className="opportunity-evidence-count">{item.evidence_count} 条评论依据</span></div>
      <h3>{item.title}</h3>
      <dl className="opportunity-card-facts"><dt>谁可能会买</dt><dd>{item.target_audience||'还需要确认目标用户'}</dd><dt>为什么值得看</dt><dd>{item.source_count} 篇笔记、{item.evidence_count} 条评论提供了线索</dd><dt>还缺什么</dt><dd>{item.analysis.risks[0]||'需要再看看市场上有没有类似商品'}</dd></dl>
      <div className="opportunity-card-meta"><span>更新于 {dateTime(item.updated_at)}</span></div>
      <button className="opportunity-open" onClick={()=>void open(item.id)}>{mode==='assets'?'查看准备清单':'看看值不值得做'} <ArrowRight size={15}/></button>
    </article>)}</div>:<Empty title={empty.title} text={empty.text}/>}
    {detail&&<Modal title="产品方向" close={()=>setDetail(null)}><div className="opportunity-detail">
      <header><div><span className="opportunity-detail-label">{stageLabel[detail.status]}</span><h2>{detail.title}</h2></div></header>
      <section className="opportunity-answer"><dl><dt>谁需要</dt><dd>{detail.target_audience||'还需要确认'}</dd><dt>他遇到了什么问题</dt><dd>{detail.problem||'还需要确认'}</dd><dt>可以卖什么</dt><dd>{[detail.product_form,...detail.analysis.package].filter(Boolean).join('；')||'还需要确认产品形式'}</dd><dt>为什么可能有人买</dt><dd>{detail.evidence_count?`已从 ${detail.source_count} 篇笔记中找到 ${detail.evidence_count} 条评论依据。`:'目前还没有足够的评论购买依据。'}</dd></dl></section>
      <section><h3>评论里怎么说</h3>{detail.evidence.filter(e=>e.kind==='comment').length?<div className="opportunity-evidence">{detail.evidence.filter(e=>e.kind==='comment').slice(0,4).map((e,index)=><blockquote key={(e.comment_id||'')+index}><p>“{e.quote}”</p><footer>{e.author_name||e.label}</footer></blockquote>)}</div>:<p className="opportunity-muted">还没有识别到明确的购买表达，需要继续找其他笔记或评论验证。</p>}</section>
      {!!detail.products.length&&<section><h3>已经找到的参考商品</h3><div className="opportunity-sources">{detail.products.map(product=>product.url?<a key={product.product_key} href={product.url} target="_blank" rel="noreferrer"><ExternalLink size={13}/>{product.title||product.product_id}{product.shop_name?` · ${product.shop_name}`:''}</a>:<span key={product.product_key}>{product.title||product.product_id}</span>)}</div></section>}
      <section><h3>还要确认什么</h3><ul>{detail.analysis.risks.length?detail.analysis.risks.slice(0,3).map(value=><li key={value}>{value}</li>):<li>再找同类商品和更多评论，确认需求不是偶然。</li>}</ul></section>
      <section><h3>建议下一步</h3><ul>{detail.analysis.next_actions.length?detail.analysis.next_actions.slice(0,3).map(value=><li key={value}>{value}</li>):<li>先验证市场，再决定是否准备产品。</li>}</ul></section>
      <details className="opportunity-basis"><summary>查看分析依据</summary><div className="opportunity-score-grid"><span>需求明显吗<strong>{detail.analysis.score.demand}</strong></span><span>有人愿意买吗<strong>{detail.analysis.score.purchase_intent}</strong></span><span>相关内容有人看吗<strong>{detail.analysis.score.content_signal}</strong></span><span>证据够不够<strong>{detail.analysis.score.validation}</strong></span></div><div className="opportunity-sources">{detail.notes.map(note=><a key={note.id} href={'https://www.xiaohongshu.com/explore/'+note.id} target="_blank" rel="noreferrer"><ExternalLink size={13}/>{note.title||'查看来源笔记'} · 赞 {note.likes??'—'} / 藏 {note.collects??'—'} / 评 {note.comments??'—'}</a>)}</div></details>
      {admin&&<div className="opportunity-actions"><button onClick={()=>findProducts(detail.analysis.search_keywords[0]||detail.title,detail.id)}><Search size={15}/>验证市场</button>{detail.status==='candidate'&&<button className="primary" onClick={()=>void move(detail.id,'approved')}><PackageCheck size={15}/>准备做这个</button>}{detail.status==='approved'&&<button onClick={()=>void move(detail.id,'candidate')}><Check size={15}/>我再看看</button>}{detail.status==='archived'&&<button className="primary" onClick={()=>void move(detail.id,'candidate')}><Check size={15}/>重新判断</button>}{detail.status!=='archived'&&<button onClick={()=>void move(detail.id,'archived')}><Archive size={15}/>暂不考虑</button>}</div>}
    </div></Modal>}
  </div>;
}
