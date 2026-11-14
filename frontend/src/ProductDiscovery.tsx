import { useEffect, useRef, useState } from 'react';
import { Search, Bookmark, ChevronRight, ArrowLeft } from 'lucide-react';
import { api, dateTime, num } from './api';
import { Modal } from './components';
import './discovery.css';
import './directionSources.css';
import { presentProduct } from './productPresentation';
import { useViewState, useListScroll } from './workspaceMemory';

type Metrics={score?:number|null;notes?:number|null;users?:number|null;reads?:number|null;change?:number|null;score_text?:string;notes_text?:string;change_text?:string};
type Keyword=Metrics&{word:string;origin?:string;metrics_at?:string};
type Trend={word:string;summary?:Metrics;summary_at?:string;stat?:Metrics;stat_at?:string;daily_at?:string;daily?:({date:string}&Metrics)[]};
type Job={id:string;kind:string;keyword:string;status:string;message:string;requests:number;created_at:string;finished_at?:string;result?:{keywords?:Keyword[];keyword?:Trend;products?:string[];warnings?:string[];calls?:{api:string;label:string;method:string;path:string;status:string;http_status?:number;message?:string}[];pages?:{page:number;returned:number;new:number}[];stop_reason?:string;target?:number}};
type State={key_saved:boolean;active:string|null;jobs:Job[];saved_count:number};
type Product={key:string;title:string;shop_name:string;cover:string;price_text:string;sold_text:string;sold?:number|null;presentation:ReturnType<typeof presentProduct>;item_id:string;sku_id:string;url:string;tags:string[];keywords:string[];saved_at:string|null;last_seen:string;first_seen:string;monitor_state:string};
type Products={products:Product[];total:number;page:number};
// Older saved rows may omit empty arrays; normalize the API boundary before rendering.
const normalizeProduct=(p:Product):Product=>{
  const tags=Array.isArray(p.tags)?p.tags.filter(t=>typeof t==='string'):[];
  return {...p,tags,keywords:Array.isArray(p.keywords)?p.keywords.filter(w=>typeof w==='string'):[],presentation:presentProduct({...p,tags})};
};
type Props={initialKeyword?:string;initialAction?:'trend'|'products';opportunityId?:string;returnToOpportunity?:(id:string)=>void;admin:boolean;notify:(message:string,error?:boolean)=>void;report:(error:unknown)=>void;settings:()=>void;monitor:(id?:string)=>void;study:(word:string)=>void};
const running=(j:Job|null)=>j?.status==='queued'||j?.status==='running';
const value=(m:Metrics|undefined,k:'score'|'notes'|'change')=>m?.[k]!=null?num(m[k] as number):m?.[`${k}_text`]||'—';
const cachedTrend=(t:Trend):Trend=>!t.stat_at&&t.summary_at?{...t,stat:t.summary,stat_at:t.summary_at}:t;
const labels:Record<string,string>={keywords:'发现关键词',trend:'查看热度',products:'找商品',detail:'补全商品'};

function TrendChart({points=[]}:{points:NonNullable<Trend['daily']>}){
  const known=points.filter(p=>p.score!=null);
  if(!known.length)return <p className="discovery-empty">暂无逐日热度数据</p>;
  const dates=points.map(p=>Date.parse(p.date+'T00:00:00Z')),lo=Math.min(...dates),hi=Math.max(...dates);
  const max=Math.max(1,...known.map(p=>p.score!));
  const x=(i:number)=>42+(dates[i]-lo)/Math.max(86400000,hi-lo)*850,y=(n:number)=>156-n/max*130;
  const paths:string[]=[];let line='',previous=0;
  points.forEach((p,i)=>{if(p.score==null||i>0&&dates[i]-previous>86400000){if(line)paths.push(line);line='';}if(p.score!=null)line+=(line?' L':'M')+x(i)+','+y(p.score);previous=dates[i];});
  if(line)paths.push(line);
  return <svg className="discovery-chart" viewBox="0 0 920 188" role="img" aria-label="关键词逐日搜索热度，缺失日期留空">
    {[0,.5,1].map(t=><g key={t}><line x1="42" x2="892" y1={y(max*t)} y2={y(max*t)} stroke="#eceef2"/><text x="35" y={y(max*t)+4} textAnchor="end">{num(Math.round(max*t))}</text></g>)}
    {paths.map((p,i)=><path key={i} d={p} fill="none" stroke="#f22452" strokeWidth="2.5"/>)}
    {points.map((p,i)=>p.score!=null&&<circle key={p.date} cx={x(i)} cy={y(p.score)} r="2.5" fill="#f22452"><title>{p.date} · {num(p.score)}</title></circle>)}
    <text x="42" y="180">{points[0]?.date}</text><text x="892" y="180" textAnchor="end">{points.at(-1)?.date}</text>
  </svg>;
}

export default function ProductDiscovery({admin,notify,report,settings,monitor,study,initialKeyword,initialAction,opportunityId,returnToOpportunity}:Props){
  const memory='discovery:'+(initialKeyword||'workspace')+':';
  const [mode,setMode]=useViewState<'discover'|'saved'>(memory+'mode',initialKeyword?'discover':'saved'),[seed,setSeed]=useViewState(memory+'seed',initialKeyword||''),[state,setState]=useState<State|null>(null);
  const [job,setJob]=useState<Job|null>(null),[words,setWords]=useState<Keyword[]>([]),[trend,setTrend]=useState<Trend|null>(null);
  const [selected,setSelected]=useViewState(memory+'selected',initialKeyword||''),[searchTerm,setSearchTerm]=useViewState(memory+'searchTerm',initialKeyword||''),[searchJob,setSearchJob]=useViewState(memory+'searchJob',''),[count,setCount]=useViewState(memory+'count',50);
  const [products,setProducts]=useState<Products>({products:[],total:0,page:1}),[page,setPage]=useViewState(memory+'page',1),[query,setQuery]=useViewState(memory+'query',''),[filter,setFilter]=useViewState(memory+'filter','');
  const [revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[loading,setLoading]=useState(true);
  const [detail,setDetail]=useState<Product|null>(null),[link,setLink]=useState('');
  const mounted=useRef(true),selectedRef=useRef(''),readSeq=useRef(0),startLock=useRef(false),lastEnd=useRef(''),lastPolled=useRef('');
  const [trendOpen,setTrendOpen]=useViewState(memory+'trendOpen',initialAction==='trend');
  const [keywordJob,setKeywordJob]=useViewState(memory+'keywordJob','');
  const [historyOpen,setHistoryOpen]=useState(false),[savedWords,setSavedWords]=useState<Set<string>>(new Set());
  const productScroll=useListScroll(memory+mode+':'+searchTerm+':'+filter+':'+page,!loading);
  const keywordScroll=useListScroll(memory+'words',words.length>0);
  const resultsRef=useRef<HTMLElement>(null);
  const viewRef=useRef({seed,searchTerm});viewRef.current={seed,searchTerm};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;readSeq.current++;};},[]);
  useEffect(()=>{selectedRef.current=selected;},[selected]);
  function accept(j:Job){
    setJob(j);
    if(j.kind==='keywords'){
      setKeywordJob(j.id);setWords(j.result?.keywords?.length?j.result.keywords:[{word:j.keyword,origin:'输入词'}]);
      if(j.result?.keyword&&(!selectedRef.current||selectedRef.current===j.keyword))setTrend(cachedTrend(j.result.keyword));
    }
    if(j.kind==='trend'&&j.keyword===selectedRef.current&&j.result?.keyword)setTrend(cachedTrend(j.result.keyword));
    if(!running(j)&&lastEnd.current!==j.id){lastEnd.current=j.id;setRevision(v=>v+1);}
  }
  useEffect(()=>{
    let alive=true;
    async function init(){try{
      const [s,library]=await Promise.all([api<State>('/discovery/state'),api<{keywords:{word:string}[]}>('/discovery/keywords')]);if(!alive)return;setState(s);setSavedWords(new Set(library.keywords.map(w=>w.word.toLocaleLowerCase())));
      lastPolled.current=s.active?'':s.jobs[0]?.id||'';
      if(initialKeyword){void choose(initialKeyword);if(s.active){const active=await api<Job>('/discovery/job?id='+s.active);if(alive&&active.keyword===initialKeyword)accept(active);}return;}
      const kw=keywordJob?{id:keywordJob}:s.jobs.find(j=>j.kind==='keywords'&&(!seed||j.keyword===seed)),p=s.jobs.find(j=>j.kind==='products');
      if(kw){const j=await api<Job>('/discovery/job?id='+kw.id);if(!alive)return;setWords(j.result?.keywords?.length?j.result.keywords:[{word:j.keyword,origin:'输入词'}]);if(!seed)setSeed(j.keyword);}
      if(p&&!searchTerm){setSearchTerm(p.keyword);setSearchJob(p.id);}
      if(selected)void choose(selected);
      const recent=s.active||s.jobs[0]?.id;lastPolled.current=recent||'';if(recent){const j=await api<Job>('/discovery/job?id='+recent);if(alive&&(!viewRef.current.seed||j.keyword===viewRef.current.seed||j.keyword===viewRef.current.searchTerm))accept(j);}
    }catch(e){if(alive)report(e);}}
    void init();
    const timer=window.setInterval(async()=>{try{
      const s=await api<State>('/discovery/state');if(!alive)return;setState(s);
      const latest=s.active||s.jobs[0]?.id;if(latest&&(s.active||latest!==lastPolled.current)){lastPolled.current=s.active?'':latest;const j=await api<Job>('/discovery/job?id='+latest);if(alive&&(!viewRef.current.seed||j.keyword===viewRef.current.seed||j.keyword===viewRef.current.searchTerm))accept(j);}
    }catch(e){if(alive)report(e);}},2500);
    return()=>{alive=false;window.clearInterval(timer);};
  },[]);
  useEffect(()=>{
    let alive=true;
    if(mode==='discover'&&!searchTerm){setProducts({products:[],total:0,page:1});setLoading(false);return;}
    setLoading(true);
    const params=new URLSearchParams({scope:mode==='saved'?'saved':'all',page:String(page),q:filter});
    if(mode==='discover'){params.set('keyword',searchTerm);if(searchJob)params.set('job',searchJob);}
    api<Products>('/discovery/products?'+params).then(r=>{if(alive){const lastPage=Math.max(1,Math.ceil(r.total/30));if(page>lastPage){setPage(lastPage);return;}const normalized={...r,products:r.products.map(normalizeProduct)};setLoading(false);setProducts(normalized);setDetail(old=>old?normalized.products.find(p=>p.key===old.key)||old:null);}}).catch(e=>{if(alive)report(e);}).finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[mode,searchTerm,searchJob,page,filter,revision,job?.result?.products?.length]);
  function viewProducts(w:string){
    setTrendOpen(false);setSeed(w);setSearchTerm(w);setSearchJob('');setMode('discover');setPage(1);setFilter('');setQuery('');void choose(w);
    requestAnimationFrame(()=>resultsRef.current?.scrollIntoView({behavior:'smooth',block:'start'}));
  }
  async function saveWord(w:string){
    if(busy)return;setBusy(true);
    try{await api('/discovery/keyword-save',{word:w});if(mounted.current){setSavedWords(old=>new Set([...old,w.toLocaleLowerCase()]));notify('已保存到左侧关键词库');}}
    catch(e){report(e);}finally{if(mounted.current)setBusy(false);}
  }
  async function choose(w:string,openTrend=false){
    if(openTrend)setTrendOpen(true);
    setSelected(w);selectedRef.current=w;setTrend(null);const seq=++readSeq.current;
    try{const t=await api<Trend>('/discovery/keyword?word='+encodeURIComponent(w));if(mounted.current&&seq===readSeq.current)setTrend(cachedTrend(t));}catch(e){if(mounted.current&&seq===readSeq.current)report(e);}
  }
  async function start(kind:string,keyword:string,key?:string){
    if(startLock.current||state?.active||running(job))return;
    startLock.current=true;setBusy(true);
    try{
      const j=await api<Job>('/discovery/start',{kind,keyword,count,key});if(!mounted.current)return;
      if(kind==='keywords'){setWords([]);void choose(keyword);}
      if(kind==='trend')void choose(keyword);
      if(kind==='products'){setSearchTerm(keyword);setSearchJob(j.id);setPage(1);setFilter('');setQuery('');setMode('discover');requestAnimationFrame(()=>resultsRef.current?.scrollIntoView({behavior:'smooth',block:'start'}));}
      setState(s=>s?{...s,active:j.id,jobs:[j,...s.jobs.filter(x=>x.id!==j.id)]}:s);accept(j);
    }catch(e){if(mounted.current)report(e);}finally{startLock.current=false;if(mounted.current)setBusy(false);}
  }
  function refreshCandidates(removedKey?:string){
    if(removedKey&&mode==='saved')setProducts(r=>({...r,products:r.products.filter(p=>p.key!==removedKey),total:Math.max(0,r.total-1)}));
    setRevision(v=>v+1);
    void api<State>('/discovery/state').then(s=>{if(mounted.current)setState(s);}).catch(report);
  }
  async function save(p:Product,saved:boolean){
    if(startLock.current)return;startLock.current=true;setBusy(true);
    try{const r=await api<{message:string}>('/discovery/save',{key:p.key,saved});if(saved&&opportunityId)await api('/opportunities/product-link',{id:opportunityId,key:p.key});notify(saved&&opportunityId?'已保存作参考，并放回产品方向':r.message);if(mounted.current){refreshCandidates(saved?undefined:p.key);if(detail?.key===p.key)setDetail(!saved&&mode==='saved'?null:{...p,saved_at:saved?new Date().toISOString():null});}}
    catch(e){report(e);}finally{startLock.current=false;if(mounted.current)setBusy(false);}
  }
  async function addMonitor(p:Product,item_id=''){
    if(!p.item_id&&!item_id){setDetail(p);setLink('');return;}
    if(startLock.current)return;startLock.current=true;setBusy(true);
    try{const r=await api<{message:string}>('/discovery/monitor',{key:p.key,item_id});if(opportunityId)await api('/opportunities/product-link',{id:opportunityId,key:p.key});notify(opportunityId?r.message+'，并已放回产品方向':r.message);if(mounted.current){setDetail(null);refreshCandidates(p.key);}}
    catch(e){report(e);}finally{startLock.current=false;if(mounted.current)setBusy(false);}
  }
  const blocked=busy||!!state?.active||!!running(job),canRun=admin&&state?.key_saved&&!blocked;
  function switchMode(m:'discover'|'saved'){setMode(m);setPage(1);setFilter('');setQuery('');}
  return <div className="discovery">
    {opportunityId&&<div className="discovery-opportunity-context"><span>保存的参考商品会关联到当前产品方向。</span>{returnToOpportunity&&<button type="button" onClick={()=>returnToOpportunity(opportunityId)}><ArrowLeft size={13}/>返回产品方向</button>}</div>}
    <div className="discovery-tabs" role="tablist" aria-label="选品方式">
      <button role="tab" aria-selected={mode==='saved'} onClick={()=>switchMode('saved')}>已保存参考 <span>{state?.saved_count||0}</span></button>
      <button role="tab" aria-selected={mode==='discover'} onClick={()=>switchMode('discover')}>搜索商品</button>
    </div>
    {mode==='discover'&&<>
      <section className="discovery-panel">
        <form className="discovery-search" onSubmit={e=>{e.preventDefault();void start('products',seed.trim());}}>
          <label><Search size={18}/><input aria-label="起步关键词" value={seed} maxLength={80} onChange={e=>setSeed(e.target.value)} placeholder="输入资料方向，例如：英语演讲、小学期末复习" required/></label>
          <div className="discovery-search-actions"><label className="discovery-count">商品数量 <select aria-label="商品获取数量" value={count} disabled={blocked} onChange={e=>setCount(Number(e.target.value))}><option value={20}>20件</option><option value={50}>50件</option><option value={100}>100件</option></select></label><button type="button" className="workflow-text-button" disabled={!canRun||!seed.trim()} onClick={()=>void start('keywords',seed.trim())}>联想关键词</button><button className="primary" disabled={!canRun||!seed.trim()}>搜索商品</button></div>
        </form>
        {state&&!state.key_saved&&<p className="discovery-hint">尚未配置 TikHub。{admin&&<button className="discovery-link" onClick={settings}>前往设置</button>}</p>}
        <p className="discovery-hint">搜索会获取新商品；点击已有关键词只查看保存结果。</p>
        {!!words.length&&<div ref={keywordScroll} className="discovery-table-scroll discovery-keyword-scroll"><table className="discovery-words"><thead><tr><th>关键词</th><th>搜索热度</th><th>30日变化</th><th>相关笔记数</th><th>来源</th><th/></tr></thead><tbody>{words.map(w=><tr key={w.word} className={selected===w.word?'is-selected':''}>
          <td><button className="discovery-word" onClick={()=>void choose(w.word,true)}>{w.word}</button></td><td>{value(w,'score')}</td><td>{value(w,'change')}{w.change!=null?'%':''}</td><td>{value(w,'notes')}</td><td>{w.origin||'—'}</td><td><div className="keyword-row-actions">{admin&&<button className="small" disabled={busy||savedWords.has(w.word.toLocaleLowerCase())} aria-label={'保存关键词 '+w.word} onClick={()=>void saveWord(w.word)}><Bookmark size={13}/>{savedWords.has(w.word.toLocaleLowerCase())?'已保存':'保存词'}</button>}<button className="small" onClick={()=>viewProducts(w.word)}>查看商品</button></div></td>
        </tr>)}</tbody></table></div>}
        {selected&&(trend?.stat_at||trend?.daily_at)&&<details className="workflow-trend" open={trendOpen} onToggle={e=>setTrendOpen(e.currentTarget.open)}><summary>搜索热度 · {selected}<strong>{value(trend?.stat,'score')}</strong></summary><div className="discovery-trend"><div className="discovery-section-head"><div><h2>{selected} <span>搜索趋势</span></h2><small>{trend?.stat_at?'热度更新 '+dateTime(trend.stat_at):'尚未获取该词的热度'}</small></div><button className="small" disabled={!canRun} onClick={()=>void start('trend',selected)}>{trend?.daily_at?'更新热度':'获取热度趋势'}</button></div>
          <div className="discovery-metrics"><span>搜索热度 <strong>{value(trend?.stat,'score')}</strong></span><span>30日变化 <strong>{value(trend?.stat,'change')}{trend?.stat?.change!=null?'%':''}</strong></span><span>相关笔记 <strong>{value(trend?.stat,'notes')}</strong></span></div>
          {!!trend?.daily?.length&&<TrendChart points={trend.daily}/>}{trend?.daily_at&&<small>趋势更新 {dateTime(trend.daily_at)}</small>}
        </div></details>}
        {trendOpen&&selected&&!trend?.stat_at&&!trend?.daily_at&&!running(job)&&<div className="discovery-trend-absent"><span>「{selected}」尚未取得热度数据</span><button className="small" disabled={!canRun} onClick={()=>void start('trend',selected)}>获取热度趋势</button></div>}
      </section>
    </>}
    {job&&mode==='discover'&&(!searchTerm||job.keyword===searchTerm||job.keyword===selected)&&<section className={'discovery-task '+(['error','partial','interrupted'].includes(job.status)?'has-warning':'')} aria-live="polite">
      <div className="discovery-section-head"><span><strong>{labels[job.kind]} · {job.keyword}</strong><small>{job.message}{running(job)?'…':''}</small></span>{admin&&running(job)&&<button className="small" onClick={()=>api('/discovery/cancel',{}).then(()=>notify('当前请求返回后停止')).catch(report)}>停止</button>}</div>
      {(!!job.result?.warnings?.length||!running(job))&&<details><summary>采集详情</summary><p>{dateTime(job.created_at)} · 请求 {job.requests} 次{job.result?.target?` · 目标 ${job.result.target} 件，实际 ${job.result.products?.length||0} 件`:''}</p>{job.result?.stop_reason&&<p>{job.result.stop_reason}</p>}{job.result?.pages?.map(p=><p key={p.page}>第 {p.page} 页：返回 {p.returned} 件，新增 {p.new} 件</p>)}{job.result?.warnings?.map((w,i)=><p key={i}>{w}</p>)}{job.result?.calls?.map((c,i)=><div className="discovery-call" key={i}><strong>{i+1}. {c.label} · {c.http_status?`HTTP ${c.http_status}`:c.status==='done'?'已返回':c.status==='error'?'失败':'请求中'}</strong><code>{c.method} {c.path}</code>{c.message&&<p>{c.message}</p>}</div>)}</details>}
    </section>}
    {(mode==='saved'||!!searchTerm)&&<section ref={resultsRef} className="discovery-panel discovery-results">
      <div className="discovery-section-head"><h2>{mode==='saved'?'保存作参考的商品':searchTerm?`「${searchTerm}」的商品`:'商品结果'} {mode==='discover'&&<span>{products.total||''}</span>}</h2>{mode==='saved'&&<button className="small" onClick={()=>monitor()}>看市场结果 <ChevronRight size={14}/></button>}{mode==='discover'&&searchTerm&&<button className="workflow-text-button" onClick={()=>study(searchTerm)}>查看相关笔记素材 <ChevronRight size={14}/></button>}</div>
      {mode==='discover'&&!searchTerm&&<p className="discovery-empty">在关键词列表点击“找商品”，结果会显示在这里。</p>}
      {(mode==='saved'||!!searchTerm)&&<>
        <form className="discovery-filter" onSubmit={e=>{e.preventDefault();setFilter(query);setPage(1);}}><input aria-label="筛选已获取商品" value={query} onChange={e=>setQuery(e.target.value)} placeholder="筛选名称或店铺"/><button className="small">筛选</button>{mode==='discover'&&<button type="button" className="small" disabled={!canRun} onClick={()=>void start('products',searchTerm)}>重新搜索</button>}</form>
        {loading&&<p role="status">正在读取商品…</p>}
        <div ref={productScroll} className="discovery-table-scroll discovery-product-scroll"><table className="discovery-products"><thead><tr><th>商品 / 店铺</th><th>价格</th><th>累计已售</th><th>更新时间</th><th>操作</th></tr></thead><tbody>{products.products.map(p=><tr key={p.key}>
          <td><button className="discovery-product" onClick={()=>{setDetail(p);setLink('');}}>{p.cover&&<img src={p.cover} alt="" loading="lazy" referrerPolicy="no-referrer"/>}<span><strong>{p.title}</strong><small>{p.shop_name||'店铺未提供'}</small>{p.presentation.signals.length>0&&<small>{p.presentation.signals.join(' · ')}</small>}</span></button></td>
          <td><strong className="discovery-number">{p.presentation.price}</strong></td><td><strong className={'discovery-number'+(p.presentation.salesNote?' is-uncertain':'')}>{p.presentation.sales}</strong>{p.presentation.salesNote&&<small className="discovery-sales-note">{p.presentation.salesNote}</small>}</td><td>{dateTime(p.last_seen)}</td><td>{admin&&(mode==='saved'?<div className="discovery-row-actions"><button className="small" disabled={busy} onClick={()=>void addMonitor(p)}>跟踪销量</button><button className="small discovery-remove" aria-label={'移除参考商品 '+p.title} disabled={busy} onClick={()=>void save(p,false)}>移除</button></div>:<button className="small" disabled={busy||!!p.saved_at||!!p.monitor_state} onClick={()=>void save(p,true)}><Bookmark size={13}/>{p.monitor_state==='active'?'正在跟踪':p.monitor_state==='archived'?'已停止':p.saved_at?'已保存':'保存作参考'}</button>)}</td>
        </tr>)}</tbody></table></div>
        {!products.total&&!loading&&<p className="discovery-empty">{mode==='saved'?'还没有保存参考商品，搜索后可以把相似商品留在这里。':running(job)?'正在获取商品…':'没有已保存的商品结果。点击上方“搜索商品”获取。'}</p>}
        {products.total>30&&<div className="discovery-pagination"><button className="small" disabled={page<=1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>{page} / {Math.ceil(products.total/30)}</span><button className="small" disabled={page*30>=products.total} onClick={()=>setPage(p=>p+1)}>下一页</button></div>}
        {mode==='discover'&&searchTerm&&<p className="discovery-hint">累计已售不是今日销量。加入监控后可查看近期变化。</p>}
      </>}
    </section>}
    {mode==='discover'&&!!state?.jobs.length&&<button className="discovery-history-toggle" onClick={()=>setHistoryOpen(v=>!v)} aria-expanded={historyOpen}>历史任务 {historyOpen?'收起':'展开'}</button>}
    {mode==='discover'&&historyOpen&&<section className="discovery-panel"><div className="discovery-history">{state?.jobs.map(j=><button key={j.id} onClick={async()=>{try{const full=await api<Job>('/discovery/job?id='+j.id);if(!mounted.current)return;setMode('discover');setJob(full);if(j.kind==='keywords'){setWords(full.result?.keywords||[]);setSeed(j.keyword);void choose(j.keyword);}if(j.kind==='products'){setSearchTerm(j.keyword);setSearchJob(j.id);setPage(1);setFilter('');}if(j.kind==='trend')void choose(j.keyword);}catch(e){report(e);}}}><strong>{j.keyword}</strong><span>{labels[j.kind]} · {j.message}</span><small>{dateTime(j.created_at)}</small></button>)}</div></section>}
    {detail&&<Modal title="商品信息" close={()=>setDetail(null)}><div className="discovery-detail"><h3>{detail.title}</h3><p>{detail.shop_name||'店铺未提供'}</p><dl><dt>价格</dt><dd>{detail.presentation.price}</dd><dt>累计已售</dt><dd>{detail.presentation.sales}{detail.presentation.salesNote&&<small>不同销量标记：{detail.presentation.salesNote}</small>}</dd><dt>商品标签</dt><dd>{detail.presentation.labels.join('；')||'未提供'}</dd><dt>发现关键词</dt><dd className="workflow-keywords">{detail.keywords.length?detail.keywords.map(w=><button key={w} onClick={()=>study(w)}>{w} · 研究笔记</button>):'未提供'}</dd><dt>首次获取</dt><dd>{dateTime(detail.first_seen)}</dd><dt>最近获取</dt><dd>{dateTime(detail.last_seen)}</dd></dl><details className="discovery-source"><summary>查看原始数据</summary><dl><dt>价格原文</dt><dd>{detail.price_text||'未提供'}</dd><dt>销量原文</dt><dd>{detail.sold_text||'未提供'}</dd><dt>标签原文</dt><dd>{detail.tags.join('；')||'未提供'}</dd></dl></details>{detail.url&&<a href={detail.url} target="_blank" rel="noreferrer">查看商品</a>}
      {detail.monitor_state&&<button onClick={()=>monitor(detail.item_id)}>查看商品监控 <ChevronRight size={14}/></button>}
      {admin&&<><div className="discovery-detail-actions"><button disabled={busy||!!detail.monitor_state} onClick={()=>void save(detail,!detail.saved_at)}>{detail.monitor_state?'已在商品监控中':detail.saved_at?'移出选品库':'加入选品库'}</button>{detail.sku_id&&<button disabled={!canRun} onClick={()=>void start('detail','',detail.key)}>补全商品信息</button>}</div>{!detail.item_id&&<label>补充完整商品链接<input aria-label="完整商品链接" value={link} maxLength={1000} onChange={e=>setLink(e.target.value)} placeholder="https://www.xiaohongshu.com/goods-detail/…"/><small>接口只有 SKU 时，需核对商品链接后再监控。</small></label>}<button className="primary" disabled={busy||!!detail.monitor_state||(!detail.item_id&&!link.trim())} onClick={()=>void addMonitor(detail,link.trim())}>{detail.monitor_state?'已在商品监控中':'加入商品监控'}</button></>}
    </div></Modal>}
  </div>;
}
