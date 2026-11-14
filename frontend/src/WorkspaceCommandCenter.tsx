import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, BellRing, BookOpen, CircleAlert, Clock3, FileText, Lightbulb,
  Plus, Radar, RefreshCw, Search, Send, Settings, ShoppingBag, Sparkles, TrendingUp,
} from 'lucide-react';
import type { Product, PublishNote, Status } from './types';
import { api, dateTime, num } from './api';
import { NoteDetail } from './NoteCollectionShared';
import type { Note, State as NoteState } from './NoteCollectionShared';
import { useViewState } from './workspaceMemory';

type ProductSort='opportunity'|'today'|'yesterday'|'sold';
type NoteSort='growth'|'engagement'|'likes'|'collects'|'comments'|'published';
type Navigate=(page:string,context?:{word?:string;view?:string;opportunity?:string})=>void;
type DemandOpportunity={id:string;title:string;score:number|null;source_count:number;evidence_count:number;analysis:{summary:string;package:string[]}};

const noteSortNames:Record<NoteSort,string>={growth:'互动增长',engagement:'累计互动',likes:'点赞',collects:'收藏',comments:'评论',published:'发布时间'};
const sumKnown=(values:(number|null)[])=>values.some(v=>v!==null)?values.reduce<number>((sum,v)=>sum+(v??0),0):null;
const usableToday=(p:Product)=>p.today!==null&&(!p.today_suspect||p.today_manual||p.today_recovered);
const noteGrowth=(n:Note)=>sumKnown([n.delta_likes,n.delta_collects,n.delta_comments]);
const noteTotal=(n:Note)=>sumKnown([n.likes,n.collects,n.comments]);
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));

function ProductThumb({product}:{product:Product}){
  const [missing,setMissing]=useState(false);
  return <span className="dash-product-cover">{product.cover&&!missing?<img src={product.cover} alt="" onError={()=>setMissing(true)}/>:<ShoppingBag size={17}/>}</span>;
}

function productPriority(product:Product,maxToday:number){
  const today=usableToday(product)?product.today??0:0;
  return (today/maxToday)*32+clamp(((product.growth_rate??0)/100)*35,-16,28)+Math.min(product.growth_days??0,4)*8+(product.is_focus?8:0)-(product.today_suspect&&!product.today_manual&&!product.today_recovered?35:0);
}

function productSignal(product:Product){
  if(product.today_suspect&&!product.today_manual&&!product.today_recovered)return '公开读数异常，建议先核对数据再判断';
  if((product.growth_days??0)>=2)return `最近 ${product.growth_days} 个完整自然日连续增长`;
  if(product.growth_rate!=null&&product.growth_rate>15)return `近 3 日均量较前 3 日提升 ${Math.round(product.growth_rate)}%`;
  if(product.today!=null&&product.avg3!=null&&product.today>product.avg3*1.2)return '今日公开销量已经高于近 3 日均值';
  if(product.today!=null)return `今日公开销量变化 ${num(product.today)}，继续观察后续走势`;
  return '已进入监控，正在积累完整快照';
}

function productLabel(product:Product){
  if(product.today_suspect&&!product.today_manual&&!product.today_recovered)return '待核对';
  if((product.growth_days??0)>=2)return '高潜';
  if((product.growth_rate??0)>10||product.trend==='rising')return '升温中';
  return '观察中';
}

function confidence(product:Product){
  if(!product.score_partial&&!product.today_suspect&&(product.complete_days??0)>=3)return 'A';
  if(product.last_captured&&(!product.today_suspect||product.today_manual||product.today_recovered))return 'B';
  return 'C';
}

function noteSignal(note:Note){
  const growth=noteGrowth(note);
  if(growth!=null&&growth>0)return `较上次采集公开互动增加 ${num(growth)}`;
  const total=noteTotal(note);
  if(total!=null)return `当前已知互动 ${num(total)}，等待下一次快照判断增速`;
  return '互动数据仍在补充';
}

function noteLabel(note:Note){
  const growth=noteGrowth(note);
  if(growth!=null&&growth>=100)return '高增长';
  if(growth!=null&&growth>0)return '升温中';
  return '热度样本';
}

function formatAgo(value:string|null|undefined){
  if(!value)return '尚未更新';
  const minutes=Math.max(0,Math.round((Date.now()-new Date(value).getTime())/60000));
  if(minutes<1)return '刚刚更新';
  if(minutes<60)return `${minutes} 分钟前更新`;
  const hours=Math.round(minutes/60);return hours<24?`${hours} 小时前更新`:dateTime(value);
}

function OpportunityMap({products,open}:{products:Product[];open:(product:Product)=>void}){
  const points=useMemo(()=>{
    const sample=[...products].sort((a,b)=>(b.today??0)-(a.today??0)).slice(0,12);
    const maxToday=Math.max(1,...sample.map(p=>Math.max(0,p.today??0)));
    const maxSold=Math.max(1,...sample.map(p=>Math.max(0,p.sold??0)));
    const rates=sample.map(p=>p.growth_rate??0),minRate=Math.min(-20,...rates),maxRate=Math.max(20,...rates);
    return sample.map((product,index)=>({
      product,index,
      x:80+((clamp(product.growth_rate??0,minRate,maxRate)-minRate)/(maxRate-minRate||1))*840,
      y:268-(Math.max(0,product.today??0)/maxToday)*218,
      radius:8+Math.sqrt(Math.max(0,product.sold??0)/maxSold)*11,
    }));
  },[products]);
  if(!points.length)return <div className="opportunity-empty"><Radar size={30}/><strong>还没有可绘制的商品机会</strong><span>添加商品并积累销量快照后，这里会显示增长位置。</span></div>;
  return <div className="opportunity-map-wrap"><svg className="opportunity-map" viewBox="0 0 1000 330" role="img" aria-label="商品机会地图，横轴为近期增长，纵轴为今日公开销量变化">
    {[50,105,160,215,270].map(y=><line key={'h'+y} x1="80" x2="940" y1={y} y2={y} className="map-grid"/>)}
    {[80,295,510,725,940].map(x=><line key={'v'+x} x1={x} x2={x} y1="42" y2="270" className="map-grid"/>)}
    <line x1="80" x2="940" y1="270" y2="270" className="map-axis"/><line x1="80" x2="80" y1="42" y2="270" className="map-axis"/>
    <text x="510" y="313" textAnchor="middle" className="map-axis-label">近期增长率 →</text>
    <text x="24" y="158" textAnchor="middle" transform="rotate(-90 24 158)" className="map-axis-label">今日公开销量变化 →</text>
    <text x="86" y="61" className="map-quadrant">动销高 · 增长待观察</text><text x="748" y="61" className="map-quadrant hot">重点机会区</text>
    {points.map(({product,index,x,y,radius})=><g key={product.id} className="map-point" role="button" tabIndex={0} onClick={()=>open(product)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open(product);}}}>
      <circle cx={x} cy={y} r={radius} className={product.today_suspect&&!product.today_manual&&!product.today_recovered?'uncertain':productLabel(product)==='高潜'?'promising':'normal'}><title>{product.title} · {productSignal(product)}</title></circle>
      {index<6&&<text x={x} y={y-radius-7} textAnchor="middle" className="map-label">{product.title.slice(0,10)}</text>}
    </g>)}
  </svg><div className="map-legend"><span><i className="promising"/>高潜</span><span><i className="normal"/>观察</span><span><i className="uncertain"/>待核对</span><small>气泡大小代表公开累计已售量级，仅作相对比较</small></div></div>;
}

export default function WorkspaceCommandCenter({products,loading,revision,status,admin,navigate,openProduct}:{
  products:Product[];loading:boolean;revision:number;status:Status|null;admin:boolean;navigate:Navigate;openProduct:(product:Product)=>void;
}){
  const [productSort,setProductSort]=useViewState<ProductSort>('home:productSort','opportunity');
  const [noteSort,setNoteSort]=useViewState<NoteSort>('home:noteSort','growth');
  const [scope,setScope]=useViewState('home:scope','');
  const [notes,setNotes]=useState<Note[]>([]),[notesTotal,setNotesTotal]=useState(0),[noteLoading,setNoteLoading]=useState(true);
  const [pending,setPending]=useState(0),[failed,setFailed]=useState(0),[delisted,setDelisted]=useState(0),[sourceCount,setSourceCount]=useState(0);
  const [demandOpportunities,setDemandOpportunities]=useState<DemandOpportunity[]>([]);
  const [supportError,setSupportError]=useState(''),[lastUpdated,setLastUpdated]=useState(''),[reload,setReload]=useState(0),[selectedNote,setSelectedNote]=useState('');
  const requestId=useRef(0);

  useEffect(()=>{let alive=true;let timer:number|undefined;
    async function load(initial=false){const id=++requestId.current;if(initial)setNoteLoading(true);
      const query=new URLSearchParams({kind:scope,sort:noteSort});
      const results=await Promise.allSettled([
        api<{notes:Note[];total:number}>('/xhs/notes?'+query),
        api<{notes:PublishNote[]}>('/notes'),
        api<{products:Product[]}>('/products?state=failed'),
        api<{products:Product[]}>('/products?state=delisted'),
        api<NoteState>('/xhs/status'),
        api<{opportunities:DemandOpportunity[]}>('/opportunities?status=candidate'),
      ]);
      if(!alive||id!==requestId.current)return;
      const [noteResult,publishResult,failedResult,delistedResult,stateResult,opportunityResult]=results;
      if(noteResult.status==='fulfilled'){setNotes(noteResult.value.notes.slice(0,12));setNotesTotal(noteResult.value.total);setSupportError('');}
      else setSupportError(noteResult.reason instanceof Error?noteResult.reason.message:String(noteResult.reason));
      if(publishResult.status==='fulfilled')setPending(publishResult.value.notes.filter(note=>note.status==='pending').length);
      if(failedResult.status==='fulfilled')setFailed(failedResult.value.products.length);
      if(delistedResult.status==='fulfilled')setDelisted(delistedResult.value.products.length);
      if(stateResult.status==='fulfilled')setSourceCount(stateResult.value.sources.length);
      if(opportunityResult.status==='fulfilled')setDemandOpportunities(opportunityResult.value.opportunities);
      setLastUpdated(new Date().toISOString());setNoteLoading(false);
      timer=window.setTimeout(()=>void load(),30000);
    }
    void load(true);return()=>{alive=false;requestId.current++;window.clearTimeout(timer);};
  },[revision,noteSort,scope,reload]);

  const maxToday=Math.max(1,...products.map(p=>Math.max(0,usableToday(p)?p.today??0:0)));
  const rankedProducts=useMemo(()=>[...products].sort((a,b)=>{
    const value=(product:Product)=>productSort==='opportunity'?productPriority(product,maxToday):productSort==='today'?(usableToday(product)?product.today:null):product[productSort];
    const av=value(a),bv=value(b);return av==null?(bv==null?0:1):bv==null?-1:bv-av;
  }).slice(0,8),[products,productSort,maxToday]);
  const sortedNotes=useMemo(()=>[...notes].sort((a,b)=>{
    const value=(note:Note)=>noteSort==='growth'?noteGrowth(note):noteSort==='engagement'?noteTotal(note):noteSort==='published'?(note.published_at?Date.parse(note.published_at):null):note[noteSort];
    const av=value(a),bv=value(b);return av==null?(bv==null?0:1):bv==null?-1:bv-av;
  }).slice(0,8),[notes,noteSort]);
  const commentLeads=useMemo(()=>[...notes].filter(note=>note.comments!=null).sort((a,b)=>(b.comments??0)-(a.comments??0)).slice(0,3),[notes]);
  const opportunities=products.filter(product=>(product.growth_days??0)>=2||(product.growth_rate??0)>10||product.trend==='rising');
  const validation=demandOpportunities.length;
  const suspect=products.filter(product=>product.today_suspect&&!product.today_manual&&!product.today_recovered).length;
  const dataIssues=suspect+failed;
  const leadProduct=[...products].filter(product=>!product.today_suspect||product.today_manual||product.today_recovered).sort((a,b)=>productPriority(b,maxToday)-productPriority(a,maxToday))[0];
  const leadNote=[...notes].sort((a,b)=>(noteGrowth(b)??-1)-(noteGrowth(a)??-1))[0];
  const cooling=!!status?.cooldown_until&&new Date(status.cooldown_until)>new Date();
  const monitorState=status?.active?'采集任务执行中':cooling?'采集冷却中':status?.monitoring?'自动监控运行中':'自动监控未启动';
  const leadDemand=demandOpportunities[0];
  const headline=dataIssues>0?`今天有 ${dataIssues} 个数据问题需要处理`:validation>0?`有 ${validation} 个需求机会等待你验证`:opportunities.length>0?`今天发现 ${opportunities.length} 个值得关注的商品信号`:'工作台已就绪，先粘贴一条笔记建立需求机会';

  return <section className="home-command" aria-label="今日工作台">
    <header className="command-hero">
      <div><span className="command-eyebrow"><Sparkles size={14}/>TODAY'S OPPORTUNITY DESK</span><h1>{headline}</h1><p>当前覆盖 {validation} 个需求候选、{products.length} 件监控商品、{num(notesTotal)} 篇笔记和 {sourceCount} 个观察来源。先处理机会与异常，再进入详情验证证据。</p></div>
      <div className="command-actions"><button onClick={()=>navigate('collection')}><Search size={15}/>研究笔记</button>{admin&&<button className="primary" onClick={()=>navigate('opportunities')}><Plus size={15}/>粘贴笔记分析</button>}</div>
    </header>

    <div className="command-kpis">
      <button onClick={()=>navigate('board')}><span className="kpi-icon opportunity"><TrendingUp size={18}/></span><span><small>新增机会</small><strong>{opportunities.length}</strong><em>商品增长信号</em></span><ArrowRight size={15}/></button>
      <button onClick={()=>navigate('opportunities')}><span className="kpi-icon validation"><Lightbulb size={18}/></span><span><small>待验证</small><strong>{validation}</strong><em>评论需求候选</em></span><ArrowRight size={15}/></button>
      <button onClick={()=>navigate(failed?'failed':'board')}><span className={'kpi-icon '+(dataIssues?'alert':'healthy')}><CircleAlert size={18}/></span><span><small>数据异常</small><strong>{dataIssues}</strong><em>{dataIssues?'建议优先处理':'当前无阻塞'}</em></span><ArrowRight size={15}/></button>
      <button onClick={()=>navigate('pending')}><span className="kpi-icon pending"><Send size={18}/></span><span><small>待发布</small><strong>{pending}</strong><em>等待手机执行</em></span><ArrowRight size={15}/></button>
    </div>

    <div className="command-primary-grid">
      <section className="command-card priority-card">
        <header><div><span className="section-kicker">ACTION QUEUE</span><h2>今日优先处理</h2></div><button className="section-link" onClick={()=>navigate('board')}>进入监控中心 <ArrowRight size={14}/></button></header>
        <div className="priority-list">
          {leadDemand&&<article><span className="opportunity-type product">需求机会</span><div><h3>{leadDemand.title}</h3><p>{leadDemand.analysis.summary}</p><small>AI评分 {leadDemand.score??'—'} · {leadDemand.source_count} 篇来源 · {leadDemand.evidence_count} 条评论证据</small></div><button onClick={()=>navigate('opportunities')}>继续验证</button></article>}
          {leadProduct&&<article><span className={'opportunity-type '+(productLabel(leadProduct)==='待核对'?'warning':'product')}>{productLabel(leadProduct)}</span><div><h3>{leadProduct.title}</h3><p>{productSignal(leadProduct)}</p><small>{leadProduct.shop_name||'店铺未知'} · 数据可信度 {confidence(leadProduct)} · {formatAgo(leadProduct.last_captured)}</small></div><button onClick={()=>openProduct(leadProduct)}>查看证据</button></article>}
          {leadNote&&<article><span className="opportunity-type note">{noteLabel(leadNote)}</span><div><h3>{leadNote.title||'未提供标题'}</h3><p>{noteSignal(leadNote)}</p><small>{leadNote.author_name||'作者未知'} · 发布 {dateTime(leadNote.published_at)} · {formatAgo(leadNote.captured_at)}</small></div><button onClick={()=>setSelectedNote(leadNote.id)}>查看笔记</button></article>}
          {dataIssues>0&&<article><span className="opportunity-type warning">需处理</span><div><h3>{failed?`${failed} 件商品采集失败`: `${suspect} 件商品读数待核对`}</h3><p>异常数据不会进入可靠机会判断，建议先检查失败原因或校准读数。</p><small>另有 {delisted} 件下架商品保留在历史档案</small></div><button onClick={()=>navigate(failed?'failed':'board')}>处理异常</button></article>}
          {pending>0&&<article><span className="opportunity-type task">待执行</span><div><h3>{pending} 篇内容等待发布</h3><p>电脑端内容已经准备好，可进入手机发布流程继续处理。</p><small>发布后记得回到工作台标记完成</small></div><button onClick={()=>navigate('pending')}>查看待办</button></article>}
          {!leadDemand&&!leadProduct&&!leadNote&&!dataIssues&&!pending&&<div className="priority-empty"><Sparkles size={27}/><strong>先粘贴第一条笔记</strong><p>系统会读取笔记与公开评论，生成一张带证据的产品机会卡。</p>{admin&&<button className="primary" onClick={()=>navigate('opportunities')}>开始发现机会</button>}</div>}
        </div>
      </section>

      <aside className="command-card brief-card">
        <header><div><span className="section-kicker">DAILY BRIEF</span><h2>今日观察</h2></div><span className={'health-dot '+(dataIssues?'warning':'healthy')}>{dataIssues?'有异常':'数据正常'}</span></header>
        <div className="brief-lead"><Sparkles size={20}/><p>{leadProduct?`「${leadProduct.title.slice(0,18)}」是当前最值得继续验证的商品信号。`:'商品数据尚未形成明确的增长信号。'}</p></div>
        <ul>
          <li><TrendingUp size={15}/><span><b>{opportunities.length} 个商品</b>出现连续增长或近期升温信号</span></li>
          <li><BookOpen size={15}/><span>{leadNote?<><b>{leadNote.title.slice(0,16)}</b> 的互动增长领先当前样本</>:<><b>笔记样本不足</b>，可先采集关键词或关注博主</>}</span></li>
          <li><BellRing size={15}/><span><b>{monitorState}</b>{status?.next_run&&`，下次采集 ${dateTime(status.next_run)}`}</span></li>
        </ul>
        <div className="brief-footer"><Clock3 size={13}/><span>{lastUpdated?formatAgo(lastUpdated):'正在整理今日数据'}</span><button aria-label="刷新今日观察" onClick={()=>setReload(value=>value+1)}><RefreshCw size={14}/></button></div>
      </aside>
    </div>

    <div className="command-secondary-grid">
      <section className="command-card map-card"><header><div><span className="section-kicker">OPPORTUNITY MAP</span><h2>商品机会地图</h2><p>用近期增长和今日公开销量变化判断下一步研究顺序。</p></div><button className="section-link" onClick={()=>navigate('board')}>查看全部 <ArrowRight size={14}/></button></header><OpportunityMap products={products} open={openProduct}/></section>
      <section className="command-card demand-card"><header><div><span className="section-kicker">DEMAND SIGNALS</span><h2>评论需求线索</h2></div><span className="coming-badge">已接入</span></header><div className="demand-notice"><Lightbulb size={18}/><div><strong>{validation?`${validation} 个机会等待验证`:'等待第一条需求样本'}</strong><p>评论正文由AI归纳，但每条结论都保留来源笔记和评论原文。</p></div></div><h3>需求机会</h3><div className="comment-leads">{demandOpportunities.length?demandOpportunities.slice(0,3).map(item=><button key={item.id} onClick={()=>navigate('opportunities')}><span>{item.title}</span><small>{item.evidence_count} 条评论证据 · {item.score??'—'}分 <ArrowRight size={12}/></small></button>):commentLeads.length?commentLeads.map(note=><button key={note.id} onClick={()=>setSelectedNote(note.id)}><span>{note.title||'未提供标题'}</span><small>{num(note.comments)} 条公开评论待分析 <ArrowRight size={12}/></small></button>):<p>暂无需求样本，先粘贴一条笔记链接。</p>}</div><button className="demand-action" onClick={()=>navigate('opportunities')}>进入需求机会 <ArrowRight size={14}/></button></section>
    </div>

    <div className="command-ranking-grid">
      <section className="command-card compact-ranking"><header><div><span className="section-kicker">PRODUCT SIGNALS</span><h2>商品机会</h2></div><select aria-label="商品机会排序" value={productSort} onChange={event=>setProductSort(event.target.value as ProductSort)}><option value="opportunity">机会优先</option><option value="today">今日变化</option><option value="yesterday">昨日变化</option><option value="sold">累计已售</option></select></header><div className="signal-list">{loading?<p className="signal-empty">正在读取商品数据…</p>:rankedProducts.length?rankedProducts.map((product,index)=><button key={product.id} onClick={()=>openProduct(product)}><span className="signal-rank">{String(index+1).padStart(2,'0')}</span><ProductThumb product={product}/><span className="signal-copy"><strong>{product.title||product.id}</strong><small>{productSignal(product)}</small></span><span className="signal-value"><b>{usableToday(product)?num(product.today):'—'}</b><small>今日变化</small></span><span className={'signal-tag '+(productLabel(product)==='待核对'?'warning':'')}>{productLabel(product)}</span></button>):<p className="signal-empty">暂无监控商品，先添加一个观察对象。</p>}</div><button className="card-footer-action" onClick={()=>navigate('board')}>查看商品监控 <ArrowRight size={14}/></button></section>
      <section className="command-card compact-ranking"><header><div><span className="section-kicker">CONTENT SIGNALS</span><h2>笔记机会</h2></div><div className="ranking-filters"><select aria-label="笔记机会范围" value={scope} onChange={event=>setScope(event.target.value)}><option value="">全部笔记</option><option value="blogger">关注博主</option></select><select aria-label="笔记机会排序" value={noteSort} onChange={event=>setNoteSort(event.target.value as NoteSort)}>{Object.entries(noteSortNames).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></div></header>{supportError?<div className="signal-empty error-text">读取失败：{supportError}<button onClick={()=>setReload(value=>value+1)}>重试</button></div>:<div className="signal-list">{noteLoading?<p className="signal-empty">正在读取笔记数据…</p>:sortedNotes.length?sortedNotes.map((note,index)=><button key={note.id} onClick={()=>setSelectedNote(note.id)}><span className="signal-rank">{String(index+1).padStart(2,'0')}</span><span className="note-cover">{note.cover?<img src={note.cover} alt="" loading="lazy" referrerPolicy="no-referrer"/>:<FileText size={16}/>}</span><span className="signal-copy"><strong>{note.title||'未提供标题'}</strong><small>{noteSignal(note)}</small></span><span className="signal-value"><b>{noteGrowth(note)!=null?(noteGrowth(note)!>0?'+':'')+num(noteGrowth(note)):'—'}</b><small>互动增长</small></span><span className="signal-tag note">{noteLabel(note)}</span></button>):<p className="signal-empty">暂无笔记样本，先采集关键词或关注博主。</p>}</div>}<button className="card-footer-action" onClick={()=>navigate('collection')}>进入笔记研究 <ArrowRight size={14}/></button></section>
    </div>

    <section className="command-card workspace-health"><div><span className={'health-icon '+(dataIssues?'warning':'healthy')}>{dataIssues?<CircleAlert size={18}/>:<Radar size={18}/>}</span><span><strong>{monitorState}</strong><small>{dataIssues?`${dataIssues} 个问题可能影响机会判断`:'商品监控、笔记样本和发布任务已汇总到同一工作台'}</small></span></div><div className="health-actions"><button onClick={()=>navigate('settings')}><Settings size={14}/>数据与设置</button>{admin&&<button onClick={()=>navigate('add')}><Plus size={14}/>添加商品</button>}</div></section>

    <details className="dash-method"><summary>数据口径与可信度说明</summary><p>“机会”基于当前已保存的公开销量快照、互动增长、评论原文和研究状态进行排序，只用于确定研究优先级，不代表真实支付订单、利润或确定趋势。商品可信度 A/B/C 分别表示快照较完整、具备基本判断条件、数据仍需积累或核对；单篇笔记生成的需求机会最高为中等可信，仍需多来源与销量验证。</p></details>
    {selectedNote&&<NoteDetail id={selectedNote} close={()=>setSelectedNote('')}/>}
  </section>;
}
