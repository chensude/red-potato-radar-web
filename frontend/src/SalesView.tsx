import { useEffect, useId, useState } from 'react';
import { api, dateTime, money, num, today } from './api';
import type { Product, Shop, Series } from './types';
import { Chart, Empty } from './components';
import { CalendarDays, ChevronDown, CircleAlert, ImageOff, LineChart, RefreshCw, SlidersHorizontal, Star, Store } from 'lucide-react';
import { score, stages } from './selection';
import { MiniTrend } from './SelectionTable';
import SalesAudit from './SalesAudit';
import { collectionIssue, observedWeek } from './marketMonitorData';
import './sales-view.css';

export default function SalesView({product,shops=[],openProduct,report,admin=false,saved}:{product?:Product;shops?:Shop[];openProduct?:(p:Product)=>void;report:(e:unknown)=>void;admin?:boolean;saved?:()=>void}) {
  const [shop,setShop]=useState(shops[0]?.id||'');
  const [day,setDay]=useState(today());
  const [days,setDays]=useState(0);
  const [series,setSeries]=useState<Series|null>(null);
  const [products,setProducts]=useState<Product[]>([]);
  const [loading,setLoading]=useState(false);const [auditOpen,setAuditOpen]=useState(false);
  const [error,setError]=useState(''),[coverError,setCoverError]=useState(false),[revision,setRevision]=useState(0);
  const dateId=useId(),shopId=useId();
  useEffect(()=>setCoverError(false),[product?.cover]);
  useEffect(()=>{if(!shop&&shops.length)setShop(shops[0].id);},[shops,shop]);
  useEffect(()=>{
    if(!product&&!shop)return;
    let alive=true;setLoading(true);setError('');setSeries(null);
    const q=new URLSearchParams(product?{product:product.id}:{shop});
    if(days)q.set('days',String(days));else q.set('day',day);
    const task=async()=>{
      const s=await api<Series>('/series?'+q);
      if(alive)setSeries(s);
      if(!product){const p=await api<{products:Product[]}>('/products?shop='+encodeURIComponent(shop));if(alive)setProducts(p.products);}
    };
    task().catch(e=>{if(alive){setError(e instanceof Error?e.message:String(e));report(e);}}).finally(()=>{if(alive)setLoading(false);});
    return ()=>{alive=false;};
  },[product?.id,product?.last_captured,shop,day,days,revision]);
  const selected=shops.find(s=>s.id===shop);
  const week=product?observedWeek(product):null;
  const issue=product?collectionIssue(product):null;
  const known=series?.points.filter(point=>point.sales!==null).length||0;
  const partialLabel=product?.today_manual?'人工校准':product?.today_recovered?'读数曾回退':product?.today_suspect?'读数待核对':product?.today_partial?'时段不完整':'';
  if(!product&&!shops.length)return <div className="panel"><Empty title="还没有可分析的店铺" text="商品首次采集成功后，店铺会自动出现在这里。"/></div>;
  return <section className="sales-view-v2" aria-label={product?'商品监控详情':'店铺内监控商品分析'}>
    {product?<><div className="sv-hero"><div className="sv-cover">{product.cover&&!coverError?<img src={product.cover} referrerPolicy="no-referrer" alt={product.title} onError={()=>setCoverError(true)}/>:<span><ImageOff size={26}/><small>暂无主图</small></span>}</div><div className="sv-identity"><div className="sv-title-line"><h3>{product.title}</h3>{!!product.is_focus&&<span className="sv-focus"><Star size={12} fill="currentColor"/>重点关注</span>}</div><p className="sv-shop"><Store size={13}/>{product.shop_name||'店铺待补充'}</p><div className="sv-price-line"><strong>{money(product.price)}</strong><span>公开已售 <b>{num(product.sold)}</b></span></div><p className="sv-updated">最近更新 {dateTime(product.last_captured)}{issue&&<span title={issue.time?`${dateTime(issue.time)} · ${issue.detail}`:issue.detail}> · {issue.label}{issue.time?` ${dateTime(issue.time)}`:''}</span>}</p></div></div><div className="sv-metrics"><div><span>今日已售增量</span><strong>{num(product.today)}{product.today!==null&&(product.today_partial||product.today_suspect||product.today_manual)&&<sup>*</sup>}</strong><small>{product.today===null?'等待可比较快照':partialLabel||'自然日累计'}</small></div><div><span>昨日已售增量</span><strong>{num(product.yesterday)}{product.yesterday_partial&&product.yesterday!==null&&<sup>*</sup>}</strong><small>{product.yesterday_partial?'时段不完整':'上一个自然日'}</small></div><div><span>近7日已售增量</span><strong className={week?.total==null?'sv-unknown':''}>{week?.total==null?'积累中':num(week.total)}{week?.provisional&&<sup>*</sup>}</strong><small>{`含今天 · ${week?.known??0}/7 天有数据`}</small></div></div>{product.research_note&&<div className="sv-research-note"><span>{stages[product.research_status]||'观察中'}</span><p>{product.research_note}</p></div>}</>:<div className="sv-shop-heading"><label htmlFor={shopId}>监控店铺</label><select id={shopId} value={shop} onChange={e=>setShop(e.target.value)}>{shops.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}</select><div className="sv-shop-stats"><span>监控商品 <b>{num(selected?.count)}</b></span><span>公开已售 <b>{num(selected?.sold)}</b></span><span>今日增量 <b>{num(selected?.today)}{selected?.partial?' *':''}</b></span></div></div>}
    <div className="sv-trend-panel"><div className="sv-section-head"><h3><LineChart size={17}/>已售变化</h3>{product&&admin&&<button className={'sv-audit-toggle '+(auditOpen?'is-active':'')} aria-expanded={auditOpen} onClick={()=>setAuditOpen(value=>!value)}><SlidersHorizontal size={13}/>{auditOpen?'收起校准':'校准今日数据'}</button>}</div>{product&&admin&&auditOpen&&<div className="sv-audit"><SalesAudit id={product.id} cancel={()=>setAuditOpen(false)} saved={()=>{setAuditOpen(false);setRevision(value=>value+1);saved?.();}}/></div>}<div className="sv-range-controls"><div className="sv-periods" aria-label="历史时间范围"><button className={!days?'is-active':''} aria-pressed={!days} onClick={()=>setDays(0)}>按小时</button><button className={days===7?'is-active':''} aria-pressed={days===7} onClick={()=>setDays(7)}>近7天</button><button className={days===10?'is-active':''} aria-pressed={days===10} onClick={()=>setDays(10)}>近10天</button></div><label className="sv-date" htmlFor={dateId}><CalendarDays size={14}/><span className="visually-hidden">查看日期</span><input id={dateId} aria-label="查看历史日期" type="date" value={day} max={today()} onChange={e=>{if(e.target.value){setDay(e.target.value);setDays(0);}}}/></label><span className="sv-unit">公开已售增量 / 件</span></div>{error?<div className="sv-chart-message sv-error" role="alert"><CircleAlert size={25}/><p>{error}</p><button onClick={()=>setRevision(value=>value+1)}>重新读取</button></div>:loading||!series?<div className="sv-chart-message" role="status"><RefreshCw size={23} className="sv-spin"/><span>正在读取历史快照</span></div>:!known?<div className="sv-chart-message"><LineChart size={33}/><strong>{days?'这个时段的数据还在积累':'还没有可比较的整点快照'}</strong><p>{days?'缺少完整基线的日期会留空。':'已保存的公开已售不会被当成今日增量。'}</p>{!days&&<button onClick={()=>setDays(7)}>查看近7天</button>}</div>:<Chart points={series.points} hourly={!days}/>}<div className="sv-chart-caption"><span>{days?`近 ${days} 个自然日，含今天`:day+' · 00:00–24:00'}</span><span>* 不完整时段、人工校准或读数待核对</span></div></div>
    <div className={product?'':'sv-shop-split'}><details className="sv-history"><summary><span>历史明细 <small>{series?`${known} / ${series.points.length} 个时段有数据`:'待读取'}</small></span><ChevronDown size={15}/></summary>{series&&<div className="sv-history-scroll"><table><thead><tr><th>采集时段</th><th>公开已售增量</th><th title="按该时段末价格估算，不代表实际成交额">按现价试算</th></tr></thead><tbody>{series.points.map(point=><tr key={point.time}><td>{!days?point.time.slice(11,16):point.time.slice(0,10)}{point.manual&&<small>人工校准</small>}{point.partial&&<sup title="统计时段不完整">*</sup>}{point.suspect&&<small>读数待核对</small>}</td><td>{num(point.sales)}</td><td>{money(point.amount)}</td></tr>)}</tbody></table></div>}</details>{!product&&<section className="sv-shop-products"><h3>店铺内监控商品 <small>{products.length}</small></h3><div className="sv-history-scroll"><table><thead><tr><th>商品</th><th>今日增量</th><th>价格</th><th>公开已售</th></tr></thead><tbody>{products.map(item=><tr key={item.id} onDoubleClick={()=>openProduct?.(item)}><td><button onClick={()=>openProduct?.(item)}>{item.title}</button></td><td>{num(item.today)}{item.today_partial&&item.today!==null&&<sup>*</sup>}</td><td>{money(item.price)}</td><td>{num(item.sold)}</td></tr>)}</tbody></table></div></section>}</div>
    <details className="sv-reference"><summary><span>参考口径</span><ChevronDown size={15}/></summary><div className="sv-reference-body">{product&&<><div className="sv-reference-metrics"><div><span>爆品值 ↓</span><strong>{score(product.hot_score)}{product.score_partial&&product.hot_score!==null?' *':''}</strong><small>累计已售 ÷ 今日增量</small></div><div><span>商品价值 ↑</span><strong>{score(product.value_score)}{product.score_partial&&product.value_score!==null?' *':''}</strong><small>原有选品参考分数</small></div><div><span>今日金额试算</span><strong>{money(product.amount)}{product.today_partial&&product.amount!==null?' *':''}</strong><small>按当前价格估算，非成交额</small></div><div><span>近7个已结束自然日趋势</span><MiniTrend product={product}/><small>近3日日均 {score(product.avg3)} 件</small></div></div>{product.score_partial&&<p>{product.today_manual?'今日数据经过人工校准，试算和评分仅作参考。小时曲线保留原始采集增量，不重新分摊。':product.today_recovered?'原始读数曾回退，目前已恢复；回退恢复部分不重复计入增量。':product.today_suspect?'原始读数尚未恢复或基线采集延迟，选品评分暂不完整。':'今日缺少零点基线，统计仅覆盖已观察时段。'}</p>}<p className="sv-product-id">商品 ID：{product.id}</p></>}<p>公开已售增量来自累计已售高水位之差，不等同支付订单。缺少相邻整点时留空，不跨缺口分摊。金额按对应价格试算，不代表实际成交额。</p>{series&&<p className="sv-read-time">读取于 {dateTime(series.data_time)}</p>}</div></details>
  </section>;
}
