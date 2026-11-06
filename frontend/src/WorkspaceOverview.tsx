import { useEffect, useState } from 'react';
import { ChevronRight, FileText, Heart, MessageCircle, ShoppingBag, Star } from 'lucide-react';
import type { Product, PublishNote } from './types';
import { api, dateTime, num } from './api';
import { NoteDetail } from './NoteCollectionShared';
import type { Note } from './NoteCollectionShared';
import type { ResearchReport } from './ResearchReport';

function ProductThumb({product}:{product:Product}){const [missing,setMissing]=useState(false);return <span className="home-product-cover">{product.cover&&!missing?<img src={product.cover} alt="" onError={()=>setMissing(true)}/>:<ShoppingBag size={21}/>}</span>;}
export default function WorkspaceOverview({products,loading,revision,navigate,openProduct,openReport}:{products:Product[];loading:boolean;revision:number;navigate:(tab:string)=>void;openProduct:(product:Product)=>void;openReport:(id:string)=>void}){
  const [notes,setNotes]=useState<Note[]>([]),[reports,setReports]=useState<ResearchReport[]>([]),[latest,setLatest]=useState<ResearchReport|null>(null),[pending,setPending]=useState<number|null>(null);
  const [noteError,setNoteError]=useState(''),[reportError,setReportError]=useState(''),[ready,setReady]=useState(false),[note,setNote]=useState('');
  useEffect(()=>{let alive=true;async function load(){
    const results=await Promise.allSettled([api<{notes:Note[]}>('/xhs/notes?kind=blogger&published_days=7&sort=engagement'),api<{reports:ResearchReport[]}>('/xhs/reports'),api<{notes:PublishNote[]}>('/notes')]);if(!alive)return;
    const [n,r,p]=results;
    if(n.status==='fulfilled'){setNotes(n.value.notes.slice(0,3));setNoteError('');}else setNoteError('笔记读取失败');
    if(p.status==='fulfilled')setPending(p.value.notes.filter(n=>n.status==='pending').length);
    if(r.status==='fulfilled'){const done=r.value.reports.filter(r=>r.status==='done'&&r.analyzed>0);setReports(done.slice(0,3));setReportError('');
      if(done[0]){try{const full=await api<ResearchReport>('/xhs/report?id='+done[0].id);if(alive)setLatest(full);}catch{if(alive)setReportError('报告详情读取失败');}}
    }else setReportError('报告读取失败');
    if(alive)setReady(true);
  }void load();const t=window.setInterval(()=>void load(),30000);return()=>{alive=false;window.clearInterval(t);};},[revision]);
  const ranking=products.filter(p=>p.today!==null&&p.today>0&&!p.today_suspect).sort((a,b)=>(b.today??0)-(a.today??0)).slice(0,3);
  return <section className="home-results" aria-label="工作台重点">
    <div className="home-heading"><h1>工作台</h1>{pending!==null&&pending>0&&<button className="home-pending" onClick={()=>navigate('pending')}><FileText size={15}/>{pending} 篇待发布<ChevronRight size={14}/></button>}</div>
    <div className="home-result-columns">
      <section className="home-result-card"><div className="home-card-heading"><h2>商品今日增量</h2><button onClick={()=>navigate('board')}>全部商品<ChevronRight size={14}/></button></div>
        {loading?<p className="home-empty">正在读取…</p>:ranking.length?<ol className="home-ranking">{ranking.map((p,i)=><li key={p.id}><button onClick={()=>openProduct(p)}><span className="home-rank">{i+1}</span><ProductThumb product={p}/><span className="home-item-copy"><strong>{p.title}</strong><small>{p.shop_name||'店铺未知'}</small></span><span className="home-product-sales"><b>+{num(p.today)}</b><small>{p.today_partial?'观察时段':p.today_manual?'人工校准':'今日增量'}</small></span></button></li>)}</ol>:<p className="home-empty">暂无可比较的正增长数据。</p>}
      </section>
      <section className="home-result-card"><div className="home-card-heading"><h2>同行近7天高互动笔记</h2><button onClick={()=>navigate('collection')}>全部笔记<ChevronRight size={14}/></button></div>
        {noteError?<p className="home-empty error-text">{noteError}</p>:!ready?<p className="home-empty">正在读取…</p>:notes.length?<ol className="home-ranking home-note-ranking">{notes.map((n,i)=><li key={n.id}><button onClick={()=>setNote(n.id)}><span className="home-rank">{i+1}</span><span className="home-item-copy"><strong>{n.title||'未提供标题'}</strong><small>{n.author_name||'作者未知'} · {dateTime(n.published_at)}</small><span className="home-note-counts"><span><Heart size={12}/>{num(n.likes)}</span><span><Star size={12}/>{num(n.collects)}</span><span><MessageCircle size={12}/>{num(n.comments)}</span>{n.delta_likes!==null&&n.delta_likes>0&&<em>赞较上次 +{num(n.delta_likes)}</em>}</span></span><ChevronRight size={14}/></button></li>)}</ol>:<p className="home-empty">最近7天暂无已知发布时间的同行笔记。</p>}
      </section>
    </div>
    {ready&&reports.length>0&&<section className="home-result-card home-research"><div className="home-card-heading"><h2>最近研究与选题</h2></div>
      <div className="home-report-list">{reports.map(r=><button key={r.id} onClick={()=>openReport(r.id)}><strong>{r.keyword}</strong><span>{dateTime(r.created_at)} · 分析 {r.analyzed} 篇</span><ChevronRight size={15}/></button>)}</div>
      {!!latest?.result?.suggestions.length&&<div className="home-idea-list">{latest.result.suggestions.slice(0,3).map((s,i)=><button key={i} onClick={()=>openReport(latest.id)}><span>选题 {i+1}</span><strong>{s.topic}</strong><ChevronRight size={14}/></button>)}</div>}
    </section>}
    {reportError&&<p className="error-text">{reportError}</p>}
    <p className="home-data-note">商品为公开已售快照增量；笔记为近7天发布样本的累计互动，增长值比较前后两次记录。</p>
    {note&&<NoteDetail id={note} close={()=>setNote('')}/>}
  </section>;
}
