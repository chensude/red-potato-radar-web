import { useEffect, useState } from 'react';
import { api, dateTime, money, num, today } from './api';
import type { Product, Shop, Series } from './types';
import { Chart, SalesTable, Empty } from './components';
import { CalendarDays, LineChart } from 'lucide-react';
import { score, stages } from './selection';
import { MiniTrend } from './SelectionTable';
import SalesAudit from './SalesAudit';

export default function SalesView({product,shops=[],openProduct,report,admin=false,saved}:{product?:Product;shops?:Shop[];openProduct?:(p:Product)=>void;report:(e:unknown)=>void;admin?:boolean;saved?:()=>void}) {
  const [shop,setShop]=useState(shops[0]?.id||'');
  const [day,setDay]=useState(today());
  const [days,setDays]=useState(0);
  const [series,setSeries]=useState<Series|null>(null);
  const [products,setProducts]=useState<Product[]>([]);
  const [loading,setLoading]=useState(false);const [auditOpen,setAuditOpen]=useState(false);
  useEffect(()=>{if(!shop&&shops.length)setShop(shops[0].id);},[shops,shop]);
  useEffect(()=>{
    if(!product&&!shop)return;
    let alive=true;setLoading(true);
    const q=new URLSearchParams(product?{product:product.id}:{shop});
    if(days)q.set('days',String(days));else q.set('day',day);
    const task=async()=>{
      const s=await api<Series>('/series?'+q);
      if(alive)setSeries(s);
      if(!product){const p=await api<{products:Product[]}>('/products?shop='+encodeURIComponent(shop));if(alive)setProducts(p.products);}
    };
    task().catch(report).finally(()=>{if(alive)setLoading(false);});
    return ()=>{alive=false;};
  },[product?.id,shop,day,days]);
  const selected=shops.find(s=>s.id===shop);
  if(!product&&!shops.length)return <div className="panel"><Empty title="还没有可分析的店铺" text="商品首次采集成功后，店铺会自动出现在这里。"/></div>;
  return <>
    {product?<div className="product-head">{product.cover?<img className="cover" src={product.cover} referrerPolicy="no-referrer" alt="商品主图" onError={e=>{e.currentTarget.hidden=true;}}/>:<div className="cover-placeholder">暂无主图</div>}<div><h3>{product.title}</h3><p>{product.shop_name||'未知店铺'} · <span className="monospace">{product.id}</span></p><p>实际价格 <strong>{money(product.price)}</strong>　累计已售 <strong>{num(product.sold)}</strong></p><p>最近采集 {dateTime(product.last_captured)}</p></div></div>:<div className="analysis-head"><div><label className="visually-hidden" htmlFor="shop-select">选择店铺</label><select id="shop-select" value={shop} onChange={e=>setShop(e.target.value)}>{shops.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select><div className="shop-summary"><span>监控商品<b>{num(selected?.count)}</b></span><span>监控商品累计已售<b>{num(selected?.sold)}</b></span><span>今日销量<b>{num(selected?.today)}{selected?.partial?' *':''}</b></span></div></div></div>}
    {product&&<><div className="detail-selection-strip"><div><span>爆品值 ↓</span><strong>{score(product.hot_score)}{product.score_partial&&product.hot_score!=null?' *':''}</strong><small>累计已售 ÷ 今日销量</small></div><div className="value-detail"><span>商品价值 ↑</span><strong>{score(product.value_score)}{product.score_partial&&product.value_score!=null?' *':''}</strong><small>选品参考分数</small></div><div><span>今日模糊销售额</span><strong>{money(product.amount)}{product.today_partial&&product.amount!=null?' *':''}</strong><small>按当前价格试算</small></div><div><span>近7日趋势 · {product.complete_days??0}/7天完整</span><MiniTrend product={product}/><small>近3日日均 {score(product.avg3)} 单</small></div></div><div className="detail-research"><span className="badge">{stages[product.research_status]||'观察中'}</span>{!!product.is_focus&&<span className="badge green">重点关注</span>}<p>{product.research_note||'暂无研究备注，可在看板点击跟进阶段填写。'}</p></div>{product.score_partial&&<p className="partial-score-note">{product.today_manual?'今日数据经过人工校准，带 * 的试算和评分仅作参考。小时曲线仍显示原始采集增量，不会重新分摊。':product.today_recovered?'已售读数曾回退，目前已恢复；已恢复显示带 * 的参考评分，回退恢复部分不重复计入增量。':product.today_suspect?'原始已售读数尚未恢复或基线采集延迟，暂时暂停选品评分。':'今日缺少零点基线，以上带 * 的指标仅覆盖已观察时段，不直接与完整口径比较。'}</p>}</>}
    {product&&admin&&<div className="detail-audit"><button className="small" onClick={()=>setAuditOpen(v=>!v)}>{auditOpen?'取消修改':'修改今日已售增量'}</button>{auditOpen&&<SalesAudit id={product.id} cancel={()=>setAuditOpen(false)} saved={()=>{setAuditOpen(false);saved?.();}}/>}</div>}
    <div className="toolbar date-toolbar"><CalendarDays size={16}/><label className="visually-hidden" htmlFor="sales-date">查看日期</label><input id="sales-date" aria-label="查看日期" type="date" value={day} max={today()} onChange={e=>{if(e.target.value){setDay(e.target.value);setDays(0);}}}/><button className={!days?'active-option':''} onClick={()=>setDays(0)}>按小时</button><button className={days===7?'active-option':''} onClick={()=>setDays(7)}>近7天</button><button className={days===10?'active-option':''} onClick={()=>setDays(10)}>近10天</button><span className="range-label">{loading?'正在读取…':days?`近 ${days} 个自然日（含今天）`:day+' · 00:00–24:00'}</span></div>
    <div className="chart-wrap"><div className="chart-top"><h3 className="inline"><LineChart size={16}/>{days?'每日销量趋势':'每小时销量趋势'}</h3><span><i className="legend"/>销量增量 · 单</span></div>{series?<Chart points={series.points} hourly={!days}/>:<div className="chart-empty">正在读取销量快照…</div>}</div>
    <div className={product?'':'analysis-split'}><div className="panel"><div className="section-title">销量明细</div>{series&&<SalesTable points={series.points} hourly={!days}/>}</div>{!product&&<div className="panel"><div className="section-title">店铺内监控商品 · {products.length}</div><div className="table-wrap"><table><thead><tr><th>商品名称</th><th>今日销量</th><th>当前价格</th><th>累计已售</th></tr></thead><tbody>{products.map(p=><tr key={p.id} onDoubleClick={()=>openProduct?.(p)}><td className="title-cell"><button className="text-button product-link" onClick={()=>openProduct?.(p)}>{p.title}</button><small>{p.id}</small></td><td className="num emphasis">{num(p.today)}{p.today_partial&&p.today!==null?' *':''}</td><td className="num">{money(p.price)}</td><td className="num">{num(p.sold)}</td></tr>)}</tbody></table></div></div>}</div>
    <p className="method-note">销量来自累计已售高水位之差；缺少相邻整点时显示“—”，不跨缺口分摊。* 为不完整口径。模糊试算，不代表真实成交额。{series&&` 数据读取于 ${dateTime(series.data_time)}。`}</p>
  </>;
}
