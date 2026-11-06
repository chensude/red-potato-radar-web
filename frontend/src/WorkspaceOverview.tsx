import { useEffect, useRef, useState } from 'react';
import { RefreshCw, ShoppingBag } from 'lucide-react';
import type { Product } from './types';
import { api, dateTime, num } from './api';
import { salesLabel, salesHint } from './selection';
import { NoteDetail } from './NoteCollectionShared';
import { useViewState } from './workspaceMemory';
import type { Note } from './NoteCollectionShared';

type ProductSort='today'|'yesterday'|'sold';
type NoteSort='engagement'|'growth'|'likes'|'collects'|'comments'|'published';
const noteSortNames:Record<NoteSort,string>={engagement:'累计互动',growth:'互动增长',likes:'点赞',collects:'收藏',comments:'评论',published:'发布时间'};
const sumKnown=(values:(number|null)[])=>values.some(v=>v!==null)?values.reduce<number>((sum,v)=>sum+(v??0),0):null;
const usableToday=(p:Product)=>p.today!==null&&(!p.today_suspect||p.today_manual||p.today_recovered);
function ProductThumb({product}:{product:Product}){const [missing,setMissing]=useState(false);return <span className="dash-product-cover">{product.cover&&!missing?<img src={product.cover} alt="" onError={()=>setMissing(true)}/>:<ShoppingBag size={17}/>}</span>;}
function productValue(p:Product,key:ProductSort){return key==='today'?(usableToday(p)?p.today:null):p[key];}
function growth(n:Note){return sumKnown([n.delta_likes,n.delta_collects,n.delta_comments]);}
function total(n:Note){return sumKnown([n.likes,n.collects,n.comments]);}
function statusOf(p:Product){return p.today===null?'缺少今日数据':p.today_suspect&&!p.today_manual&&!p.today_recovered?'读数待核对':salesLabel(p);}

export default function WorkspaceOverview({products,loading,revision,openProduct}:{products:Product[];loading:boolean;revision:number;openProduct:(product:Product)=>void}){
  const [productSort,setProductSort]=useViewState<ProductSort>('home:productSort','today'),[noteSort,setNoteSort]=useViewState<NoteSort>('home:noteSort','growth'),[scope,setScope]=useViewState('home:scope','');
  const [notes,setNotes]=useState<Note[]>([]),[noteTotal,setNoteTotal]=useState(0),[noteLoading,setNoteLoading]=useState(true),[error,setError]=useState(''),[reload,setReload]=useState(0),[note,setNote]=useState('');
  const requestId=useRef(0);
  useEffect(()=>{let alive=true;let timer:number|undefined;
    async function load(initial=false){const id=++requestId.current;if(initial)setNoteLoading(true);try{
      const r=await api<{notes:Note[];total:number}>('/xhs/notes?'+new URLSearchParams({kind:scope,sort:noteSort}));
      if(alive&&id===requestId.current){setNotes(r.notes.slice(0,10));setNoteTotal(r.total);setError('');}
    }catch(e){if(alive&&id===requestId.current)setError(e instanceof Error?e.message:String(e));}
    finally{if(alive&&id===requestId.current)setNoteLoading(false);if(alive)timer=window.setTimeout(()=>void load(),30000);}}
    void load(true);return()=>{alive=false;requestId.current++;window.clearTimeout(timer);};
  },[revision,noteSort,scope,reload]);
  const ranking=[...products].sort((a,b)=>{const av=productValue(a,productSort),bv=productValue(b,productSort);return av===null?(bv===null?0:1):bv===null?-1:bv-av;}).slice(0,10);
  const maxSales=Math.max(1,...ranking.filter(usableToday).map(p=>p.today??0));
  const primaryNoteValue=(n:Note)=>noteSort==='growth'?growth(n):noteSort==='likes'?n.likes:noteSort==='collects'?n.collects:noteSort==='comments'?n.comments:noteSort==='published'?(n.published_at?Date.parse(n.published_at):null):total(n);
  const metricValue=(n:Note)=>noteSort==='growth'?growth(n):total(n);
  const maxNote=Math.max(1,...notes.map(n=>Math.max(0,metricValue(n)??0)));
  return <section className="home-results dashboard-tables" aria-label="工作台排行榜">
    <div className="dash-page-heading"><h1>工作台</h1></div>
    <div className="dash-grid">
      <section className="dash-panel" aria-label="商品排行"><header className="dash-panel-heading"><div><h2>{productSort==='sold'?'商品累计已售排行':productSort==='yesterday'?'商品昨日增量排行':'商品今日增量排行'}</h2><span>{products.length} 件监控商品</span></div><label><span className="sr-only">商品排行方式</span><select aria-label="商品排行方式" value={productSort} onChange={e=>setProductSort(e.target.value as ProductSort)}><option value="today">今日增量</option><option value="yesterday">昨日增量</option><option value="sold">累计已售</option></select></label></header>
        <div className="dash-table-wrap"><table className="dash-table dash-products"><thead><tr><th className="dash-rank-col">排名</th><th>商品 / 店铺</th><th className={productSort==='today'?'dash-sorted':''}>今日增量</th><th className={productSort==='yesterday'?'dash-sorted':''}>昨日增量</th><th className={productSort==='sold'?'dash-sorted':''}>累计已售</th><th>数据状态</th></tr></thead><tbody>
          {loading?<tr><td colSpan={6} className="dash-empty">正在读取商品数据…</td></tr>:!ranking.length?<tr><td colSpan={6} className="dash-empty">暂无监控商品</td></tr>:ranking.map((p,i)=><tr key={p.id}>
            <td className={'dash-rank '+(i<3&&productValue(p,productSort)!==null?'leading':'')}>{productValue(p,productSort)===null?'—':i+1}</td>
            <td><button className="dash-item-button" onClick={()=>openProduct(p)}><ProductThumb product={p}/><span><strong>{p.title||p.id}</strong><small>{p.shop_name||'店铺未知'}</small></span></button></td>
            <td className="dash-number"><strong title={salesHint(p)}>{usableToday(p)?num(p.today):'—'}{usableToday(p)&&(p.today_partial||p.today_manual||p.today_suspect)&&<sup>*</sup>}</strong>{usableToday(p)&&p.today!>=0&&<progress className="dash-bar" aria-label={'今日增量 '+p.title} value={p.today!} max={maxSales}/>}</td>
            <td className="dash-number">{num(p.yesterday)}{p.yesterday_partial&&p.yesterday!==null&&<sup>*</sup>}</td><td className="dash-number">{num(p.sold)}</td>
            <td><span className={'dash-data-state '+(p.today_suspect&&!p.today_manual&&!p.today_recovered?'uncertain':p.today===null?'missing':'')}>{statusOf(p)}</span></td>
          </tr>)}
        </tbody></table></div>
      </section>
      <section className="dash-panel" aria-label="笔记排行"><header className="dash-panel-heading"><div><h2>{noteSort==='growth'?'笔记互动增长排行':'笔记互动排行'}</h2><span>{noteLoading?'读取中':`${noteTotal} 篇已采集笔记`}</span></div><div className="dash-note-filters"><select aria-label="笔记排行范围" value={scope} onChange={e=>setScope(e.target.value)}><option value="">全部笔记</option><option value="blogger">关注博主</option></select><select aria-label="笔记排行方式" value={noteSort} onChange={e=>setNoteSort(e.target.value as NoteSort)}>{Object.entries(noteSortNames).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></div></header>
        <div className="dash-table-wrap"><table className="dash-table dash-notes"><thead><tr><th className="dash-rank-col">排名</th><th>笔记 / 作者</th><th className={['engagement','growth'].includes(noteSort)?'dash-sorted':''}>{noteSort==='growth'?'互动增长':'已知互动'}</th><th className={noteSort==='likes'?'dash-sorted':''}>点赞</th><th className={noteSort==='collects'?'dash-sorted':''}>收藏</th><th className={noteSort==='comments'?'dash-sorted':''}>评论</th></tr></thead><tbody>
          {error?<tr><td colSpan={6} className="dash-empty error-text">读取失败：{error}<button onClick={()=>setReload(v=>v+1)}><RefreshCw size={13}/>重试</button></td></tr>:noteLoading?<tr><td colSpan={6} className="dash-empty">正在读取笔记…</td></tr>:!notes.length?<tr><td colSpan={6} className="dash-empty">{scope?'暂无关注博主的笔记':'暂无已采集笔记'}</td></tr>:notes.map((n,i)=>{const value=metricValue(n),partial=noteSort==='growth'?[n.delta_likes,n.delta_collects,n.delta_comments].some(v=>v===null):[n.likes,n.collects,n.comments].some(v=>v===null);return <tr key={n.id}>
            <td className={'dash-rank '+(i<3&&primaryNoteValue(n)!==null?'leading':'')}>{primaryNoteValue(n)===null?'—':i+1}</td>
            <td><button className="dash-item-button dash-note-title" onClick={()=>setNote(n.id)}><span><strong>{n.title||'未提供标题'}</strong><small>{n.author_name||'作者未知'} · {n.published_at?dateTime(n.published_at):'发布时间未知'}</small></span></button></td>
            <td className="dash-number"><strong>{noteSort==='growth'&&value!==null&&value>0?'+':''}{num(value)}{value!==null&&partial&&<sup title="仅汇总有数据的计数">*</sup>}</strong>{value!==null&&value>=0&&<progress className="dash-bar" aria-label={'互动对比 '+n.title} value={value} max={maxNote}/>}</td>
            <td className="dash-number">{num(n.likes)}</td><td className="dash-number">{num(n.collects)}</td><td className="dash-number">{num(n.comments)}</td>
          </tr>;})}
        </tbody></table></div>
      </section>
    </div>
    <details className="dash-method"><summary>数据口径</summary><p>展示当前已保存数据的前10名。商品缺少今日数据或读数仍待核对时保留在表中，不参与今日排名；已恢复读数与人工校准值参与排序并保留标记，0增量正常展示。笔记默认包含博主及关键词采集结果，不按发布时间过滤；切换“关注博主”仅查看对应来源。累计互动不代表近期增长，“互动增长”比较最近两次记录；缺失值显示“—”，* 表示部分数据或人工校准。</p></details>
    {note&&<NoteDetail id={note} close={()=>setNote('')}/>}
  </section>;
}
