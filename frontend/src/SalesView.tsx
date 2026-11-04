import { useEffect, useState } from 'react';
import { api, dateTime, money, num, today } from './api';
import type { Product, Shop, Series } from './types';
import { Chart, SalesTable, Empty } from './components';
import { CalendarDays, LineChart } from 'lucide-react';

export default function SalesView({product,shops=[],openProduct,report}:{product?:Product;shops?:Shop[];openProduct?:(p:Product)=>void;report:(e:unknown)=>void}) {
  const [shop,setShop]=useState(shops[0]?.id||'');
  const [day,setDay]=useState(today());
  const [days,setDays]=useState(0);
  const [series,setSeries]=useState<Series|null>(null);
  const [products,setProducts]=useState<Product[]>([]);
  const [loading,setLoading]=useState(false);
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
    <div className="toolbar date-toolbar"><CalendarDays size={16}/><label className="visually-hidden" htmlFor="sales-date">查看日期</label><input id="sales-date" aria-label="查看日期" type="date" value={day} max={today()} onChange={e=>{if(e.target.value){setDay(e.target.value);setDays(0);}}}/><button className={!days?'active-option':''} onClick={()=>setDays(0)}>按小时</button><button className={days===7?'active-option':''} onClick={()=>setDays(7)}>近7天</button><button className={days===10?'active-option':''} onClick={()=>setDays(10)}>近10天</button><span className="range-label">{loading?'正在读取…':days?`近 ${days} 个自然日（含今天）`:day+' · 00:00–24:00'}</span></div>
    <div className="chart-wrap"><div className="chart-top"><h3 className="inline"><LineChart size={16}/>{days?'每日销量趋势':'每小时销量趋势'}</h3><span><i className="legend"/>销量增量 · 单</span></div>{series?<Chart points={series.points} hourly={!days}/>:<div className="chart-empty">正在读取销量快照…</div>}</div>
    <div className={product?'':'analysis-split'}><div className="panel"><div className="section-title">销量明细</div>{series&&<SalesTable points={series.points} hourly={!days}/>}</div>{!product&&<div className="panel"><div className="section-title">店铺内监控商品 · {products.length}</div><div className="table-wrap"><table><thead><tr><th>商品名称</th><th>今日销量</th><th>当前价格</th><th>累计已售</th></tr></thead><tbody>{products.map(p=><tr key={p.id} onDoubleClick={()=>openProduct?.(p)}><td className="title-cell"><button className="text-button product-link" onClick={()=>openProduct?.(p)}>{p.title}</button><small>{p.id}</small></td><td className="num emphasis">{num(p.today)}{p.today_partial&&p.today!==null?' *':''}</td><td className="num">{money(p.price)}</td><td className="num">{num(p.sold)}</td></tr>)}</tbody></table></div></div>}</div>
    <p className="method-note">销量来自累计已售高水位之差；缺少相邻整点时显示“—”，不跨缺口分摊。* 为不完整口径。模糊试算，不代表真实成交额。{series&&` 数据读取于 ${dateTime(series.data_time)}。`}</p>
  </>;
}
