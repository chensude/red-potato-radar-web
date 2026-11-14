import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Lightbulb, PackageCheck, Plus, Send, Sparkles, TrendingUp } from 'lucide-react';
import type { Product, PublishNote, Status } from './types';
import { api } from './api';

type Navigate=(page:string,context?:{word?:string;view?:string;opportunity?:string;note?:number})=>void;
type DemandOpportunity={id:string;title:string;score:number|null;source_count:number;evidence_count:number;pending_count?:number;published_count?:number;target_audience?:string;analysis:{summary:string;package:string[]}};
type ActionItem={id:string;label:string;title:string;detail:string;button:string;tone:'red'|'green'|'blue'|'amber';run:()=>void};

const usableToday=(product:Product)=>product.today!==null&&(!product.today_suspect||product.today_manual||product.today_recovered);
function productSignal(product:Product){
  if(product.today_suspect&&!product.today_manual&&!product.today_recovered)return '公开读数需要核对';
  if((product.growth_days??0)>=2)return `已连续增长 ${product.growth_days} 天`;
  if((product.growth_rate??0)>15)return `近几日增速约 ${Math.round(product.growth_rate??0)}%`;
  if(usableToday(product)&&product.today!=null)return `今天公开销量变化 ${product.today}`;
  return '正在积累销量记录';
}

export default function WorkspaceCommandCenter({products,loading,revision,status,admin,navigate,openProduct}:{
  products:Product[];loading:boolean;revision:number;status:Status|null;admin:boolean;navigate:Navigate;openProduct:(product:Product)=>void;
}){
  const [pending,setPending]=useState(0),[failed,setFailed]=useState(0);
  const [publishNotes,setPublishNotes]=useState<PublishNote[]>([]);
  const [candidates,setCandidates]=useState<DemandOpportunity[]>([]),[approved,setApproved]=useState<DemandOpportunity[]>([]);
  const [supportError,setSupportError]=useState(''),[reload,setReload]=useState(0);
  const requestId=useRef(0);
  useEffect(()=>{let alive=true;let timer:number|undefined;
    async function load(){const id=++requestId.current;const results=await Promise.allSettled([
      api<{notes:PublishNote[]}>('/notes'),
      api<{products:Product[]}>('/products?state=failed'),
      api<{opportunities:DemandOpportunity[]}>('/opportunities?status=candidate'),
      api<{opportunities:DemandOpportunity[]}>('/opportunities?status=approved'),
    ]);if(!alive||id!==requestId.current)return;
      const [publishResult,failedResult,candidateResult,approvedResult]=results;
      if(publishResult.status==='fulfilled'){setPublishNotes(publishResult.value.notes);setPending(publishResult.value.notes.filter(note=>note.status==='pending').length);}
      if(failedResult.status==='fulfilled')setFailed(failedResult.value.products.length);
      if(candidateResult.status==='fulfilled')setCandidates(candidateResult.value.opportunities);
      if(approvedResult.status==='fulfilled')setApproved(approvedResult.value.opportunities);
      const rejected=results.find(result=>result.status==='rejected');setSupportError(rejected&&rejected.status==='rejected'?(rejected.reason instanceof Error?rejected.reason.message:String(rejected.reason)):'');
      timer=window.setTimeout(()=>void load(),30000);
    }
    void load();return()=>{alive=false;requestId.current++;window.clearTimeout(timer);};
  },[revision,reload]);

  const suspect=products.filter(product=>product.today_suspect&&!product.today_manual&&!product.today_recovered).length;
  const dataIssues=failed+suspect;
  const leadProduct=useMemo(()=>[...products].filter(product=>!product.today_suspect||product.today_manual||product.today_recovered).sort((a,b)=>((b.growth_days??0)*20+(b.growth_rate??0))-((a.growth_days??0)*20+(a.growth_rate??0)))[0],[products]);
  const directions=useMemo(()=>[
    ...approved.map(item=>({...item,stage:'准备产品' as const})),
    ...candidates.map(item=>({...item,stage:'待判断' as const})),
  ].sort((a,b)=>b.evidence_count-a.evidence_count||b.source_count-a.source_count).slice(0,5),[approved,candidates]);
  const actions:ActionItem[]=[];
  const waitingFeedback=publishNotes.find(note=>note.status==='published'&&note.opportunity_id&&!note.feedback_at);
  const pendingNote=publishNotes.find(note=>note.status==='pending');
  const toPrepare=approved.find(item=>!item.pending_count&&!item.published_count)||approved.find(item=>!item.pending_count);
  if(waitingFeedback)actions.push({id:'feedback',label:'待记录结果',title:waitingFeedback.title,detail:'补充发布链接、咨询和成交，再回到产品方向做判断。',button:'记录结果',tone:'blue',run:()=>navigate('pending',{note:waitingFeedback.id,opportunity:waitingFeedback.opportunity_id||undefined})});
  if(pendingNote)actions.push({id:'pending',label:'待发布',title:pendingNote.title,detail:`共 ${pending} 篇待发布。检查内容和账号，发布后记录结果。`,button:'去发布',tone:'blue',run:()=>navigate('pending',{note:pendingNote.id,opportunity:pendingNote.opportunity_id||undefined})});
  if(toPrepare)actions.push({id:'approved',label:toPrepare.published_count?'测试复盘':'准备产品',title:toPrepare.title,detail:toPrepare.published_count?'看看测试结果，决定继续、调整还是暂停。':'补齐交付清单，写第一篇测试笔记。',button:toPrepare.published_count?'看测试结果':'继续准备',tone:'green',run:()=>navigate('assets',{opportunity:toPrepare.id,view:toPrepare.published_count?'tests':undefined})});
  if(candidates[0])actions.push({id:'candidate',label:'待判断',title:candidates[0].title,detail:'看看评论依据和同类商品，再决定要不要做。',button:'去判断',tone:'red',run:()=>navigate('opportunities',{opportunity:candidates[0].id})});
  if(dataIssues>0)actions.push({id:'issue',label:'需处理',title:`${dataIssues} 个数据问题`,detail:'异常数据不会参与判断，建议先核对。',button:'去处理',tone:'amber',run:()=>navigate(failed?'failed':'board')});
  if(actions.length<3&&leadProduct)actions.push({id:'market',label:'市场变化',title:leadProduct.title,detail:productSignal(leadProduct),button:'看结果',tone:'blue',run:()=>openProduct(leadProduct)});
  const nextActions=actions.slice(0,3);
  const monitorRunning=!!status?.monitoring||!!status?.active;

  return <section className="home-simple" aria-label="今天做什么">
    <header className="home-simple-hero"><div><span><Sparkles size={15}/>今天做什么</span><h1>{nextActions.length?'按顺序处理下面的事情':'先找第一个产品方向'}</h1><p>{nextActions.length?'先推进手上的方向，再找新的。':'输入想做的资料类型，或粘贴一条笔记开始。'}</p><div className="home-simple-status"><i className={monitorRunning?'on':''}/>{monitorRunning?'市场数据正在更新':'市场监控尚未启动'}<b>{candidates.length} 个待判断</b><b>{approved.length} 个准备中</b><b>{pending} 篇待发布</b></div></div>{admin&&<button className="primary" onClick={()=>navigate('opportunities',{opportunity:undefined})}><Plus size={16}/>找一个产品方向</button>}</header>

    <section className="home-simple-card home-actions"><header><div><h2>下一步做什么</h2><p>最多只看三件，做完再看下一件。</p></div></header>{nextActions.length?<div>{nextActions.map(item=><article key={item.id}><span className={'home-action-icon '+item.tone}>{item.id==='candidate'?<Lightbulb size={18}/>:item.id==='approved'?<PackageCheck size={18}/>:item.id==='pending'?<Send size={18}/>:item.id==='issue'?<AlertTriangle size={18}/>:<TrendingUp size={18}/>}</span><div><small>{item.label}</small><h3>{item.title}</h3><p>{item.detail}</p></div><button onClick={item.run}>{item.button}<ArrowRight size={14}/></button></article>)}</div>:<div className="home-simple-empty"><Lightbulb size={25}/><strong>还没有产品方向</strong><p>从一条真实笔记和评论开始，不需要先建一堆表格。</p>{admin&&<button className="primary" onClick={()=>navigate('opportunities')}>开始找产品</button>}</div>}</section>

    <section className="home-simple-card home-directions"><header><div><h2>正在验证的产品方向</h2><p>按评论依据数量排序，点击继续上次的工作。</p></div><button onClick={()=>navigate('opportunities',{opportunity:undefined})}>查看全部 <ArrowRight size={14}/></button></header>{directions.length?<div className="home-direction-list">{directions.map((item,index)=><button key={item.id} onClick={()=>navigate(item.stage==='准备产品'?'assets':'opportunities',{opportunity:item.id})}><b>{index+1}</b><span><strong>{item.title}</strong><small>{item.evidence_count} 条评论依据 · {item.source_count} 篇来源</small></span><em className={item.stage==='准备产品'?'ready':''}>{item.stage}</em><ArrowRight size={15}/></button>)}</div>:<div className="home-simple-empty compact"><CheckCircle2 size={24}/><strong>还没有可比较的产品方向</strong><p>先建一个方向，再逐步补上笔记、评论和商品依据。</p></div>}</section>

    {dataIssues>0&&<section className="home-simple-card home-issues"><AlertTriangle size={20}/><div><h2>需要处理的问题</h2><p>{failed?`${failed} 个商品采集失败。`:''}{suspect?`${suspect} 个商品读数需要核对。`:''}</p></div><button onClick={()=>navigate(failed?'failed':'board')}>现在处理 <ArrowRight size={14}/></button></section>}
    {supportError&&<section className="home-simple-error" role="alert">部分首页数据读取失败。<button onClick={()=>setReload(value=>value+1)}>重试</button></section>}
    {loading&&<span className="home-simple-loading">正在更新市场数据…</span>}
  </section>;
}
