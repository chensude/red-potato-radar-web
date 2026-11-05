import { useRef } from 'react';
import { ArrowDown, ArrowUp, MessageSquare, MoreHorizontal, Star } from 'lucide-react';
import type { Product } from './types';
import { dateTime, money, num } from './api';
import { Badge, Empty } from './components';
import { quadrant, quadrants, score, stages, trendLabels, salesLabel, salesHint } from './selection';
import type { SelectionFilters } from './selection';

export type SortKey = 'today'|'yesterday'|'hour'|'sold'|'hot_score'|'value_score'|'amount'|'avg3'|'growth_days';

export function MiniTrend({product:p}:{product:Product}) {
  const days=p.recent_days||[], known=days.filter(d=>d.sales!==null);
  if(!known.length)return <div className="mini-trend empty-trend"><span className="trend-dash">— — —</span><small>待积累完整日数据</small></div>;
  const max=Math.max(1,...known.map(d=>d.sales!));let d='';
  days.forEach((day,i)=>{if(day.sales===null)d+='|';else d+=`${d&&!d.endsWith('|')?' L':' M'}${4+i*12},${27-day.sales/max*22}`;});
  const title=days.map(day=>`${day.date}：${num(day.sales)} 单${day.manual?'（人工校准）':''}`).join('\n');
  return <div className={'mini-trend trend-'+p.trend} title={title}><svg viewBox="0 0 80 32" width="80" height="32" role="img" aria-label="最近7个已结束自然日销量趋势"><path d={d.replaceAll('|','')} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/>{days.map((day,i)=>day.sales!==null&&<circle key={day.date} cx={4+i*12} cy={27-day.sales/max*22} r="2" fill="currentColor"/>)}</svg><small>{(p.growth_days??0)>0?`连涨 ${p.growth_days} 天`:trendLabels[p.trend]||'待积累'}{p.growth_rate!=null&&p.trend!=='insufficient'?` · ${p.growth_rate>0?'+':''}${score(p.growth_rate)}%`:''}</small></div>;
}

interface Props {
  products:Product[];mode:string;selected:Set<string>;select:(ids:Set<string>)=>void;
  detail:(p:Product)=>void;context:(p:Product)=>void;sort:SortKey;ascending:boolean;setSort:(key:SortKey)=>void;
  research:(p:Product)=>void;audit?:(p:Product)=>void;focus?: (p:Product)=>void;focusBusy:boolean;
  full:boolean;thresholds:SelectionFilters;add?:()=>void;
}

export default function SelectionTable({products,selected,select,detail,context,sort,ascending,setSort,research,audit,focus,focusBusy,full,thresholds,add}:Props) {
  const anchor=useRef<string|null>(null);
  const sorted=[...products].sort((a,b)=>{const x=a[sort],y=b[sort];if(x==null)return y==null?a.id.localeCompare(b.id):1;if(y==null)return -1;return (x-y)*(ascending?1:-1)||a.id.localeCompare(b.id);});
  function choose(id:string,ctrl:boolean,shift:boolean){
    const next=new Set(ctrl||shift?selected:[]), index=sorted.findIndex(p=>p.id===id), start=sorted.findIndex(p=>p.id===anchor.current);
    if(shift&&start>=0){for(let i=Math.min(start,index);i<=Math.max(start,index);i++)next.add(sorted[i].id);}
    else {if(ctrl&&next.has(id))next.delete(id);else next.add(id);anchor.current=id;}
    select(next);
  }
  const heading=(key:SortKey,label:string,hint:string,emphasis=false)=><th className={'sort '+(emphasis?'score-heading':'')} aria-sort={sort===key?(ascending?'ascending':'descending'):'none'} title={hint}><button onClick={()=>setSort(key)}>{label}{sort===key?(ascending?<ArrowUp size={12}/>:<ArrowDown size={12}/>):<span className="sort-idle">↕</span>}</button>{emphasis&&<small>{key==='hot_score'?'越低 · 动销占比越高':'越高 · 优先研究'}</small>}</th>;
  if(!products.length)return <Empty title={add?'还没有监控商品':'没有符合条件的商品'} text={add?'添加商品链接或 ID，开始积累真实数据。':'可以放宽筛选条件；新晋候选需要今天的零点基线。'}>{add&&<button className="primary" onClick={add}>添加第一个商品</button>}</Empty>;
  return <div className="table-wrap selection-table-wrap"><table className={'selection-table '+(full?'expanded-table':'essential-table')}><colgroup><col className="col-check"/><col className="col-product"/><col className="col-price"/><col className="col-today"/><col className="col-score"/><col className="col-score"/><col className="col-yesterday"/><col className="col-hour"/><col className="col-sold"/>{full&&<><col/><col/><col/><col/><col/><col/><col/></>}<col className="col-actions"/></colgroup><thead><tr><th className="check-cell"><input type="checkbox" aria-label="全选筛选结果" checked={products.every(p=>selected.has(p.id))} onChange={e=>select(e.target.checked?new Set(products.map(p=>p.id)):new Set())}/></th><th className="selection-title">商品信息</th><th className="numeric-heading">价格</th>{heading('today','今日已售增量','公开商品详情已售快照之差，未按SKU/规格拆分，不是某个规格的支付订单数；管理员点击数字可校准今日增量')}{heading('hot_score','爆品值','累计已售 ÷ 今日销量。反映近期动销占比，不是上架天数。',true)}{heading('value_score','商品价值','价格 × 今日销量² ÷ 累计已售。选品参考分数，不是收入或利润。',true)}{heading('yesterday','昨日销量','昨天自然日销量')}{heading('hour','上小时','相邻完整整点的增量')}{heading('sold','累计已售','历史可信累计已售高水位')}{full&&<>{heading('amount','今日试算','今日销量 × 当前价格，不代表实际成交额')}<th>近7日趋势<small>已结束的自然日</small></th><th>选品分类</th>{heading('avg3','3日日均','最近3个完整自然日平均销量')}<th>7日日均</th><th>最近采集</th><th>采集状态</th></>}<th className="row-actions">操作</th></tr></thead><tbody>
    {sorted.map((p,index)=>{const category=quadrant(p,thresholds);const partial=p.score_partial&&p.hot_score!=null;return <tr key={p.id} className={(selected.has(p.id)?'selected ':'')+(p.is_focus?'focused-product':'')} onClick={e=>choose(p.id,e.ctrlKey||e.metaKey,e.shiftKey)} onDoubleClick={()=>detail(p)} onContextMenu={e=>{e.preventDefault();if(!selected.has(p.id))select(new Set([p.id]));context(p);}}>
      <td className="check-cell" onClick={e=>e.stopPropagation()}><input type="checkbox" aria-label={'选择 '+p.title} checked={selected.has(p.id)} onChange={()=>choose(p.id,true,false)}/></td>
      <td className="selection-title"><div className="product-identity"><div className="table-cover">{p.cover?<img src={p.cover} referrerPolicy="no-referrer" alt="" loading="lazy" onError={e=>{e.currentTarget.hidden=true;}}/>:<span>薯</span>}</div><div className="product-copy"><button className="table-product-name" title={p.title} onClick={e=>{e.stopPropagation();detail(p);}}>{p.title}</button><small className="product-shop" title={p.shop_name||'未知店铺'}>{p.shop_name||'未知店铺'}</small>{full&&<small className="product-id">{p.id}</small>}<div className="product-tags"><button className={'focus-button '+(p.is_focus?'is-focused':'')} disabled={!focus||focusBusy} aria-label={(p.is_focus?'取消重点关注 ':'重点关注 ')+p.title} onClick={e=>{e.stopPropagation();focus?.(p);}}><Star size={11} fill={p.is_focus?'currentColor':'none'}/>{p.is_focus?'重点关注':'关注'}</button><button className="stage-button" onClick={e=>{e.stopPropagation();research(p);}}>{stages[p.research_status]||'观察中'}{p.research_note&&<MessageSquare size={10}/>}</button></div>{full&&p.research_note&&<small className="inline-note" title={p.research_note}>{p.research_note}</small>}</div></div></td>
      <td className="num">{money(p.price)}</td><td className="num today-cell"><button className={'sales-audit-trigger '+(p.today_suspect&&!p.today_recovered?'suspect':'')} disabled={!audit} aria-label={'修改今日已售增量 '+p.title} title={salesHint(p)+(audit?' 点击可修改今日增量。':' 只读成员可查看。')} onClick={e=>{e.stopPropagation();audit?.(p);}}><span className="sales-number">{num(p.today)}{(p.today_partial||p.today_suspect)&&!p.today_manual&&p.today!=null&&<sup>*</sup>}</span><small>{salesLabel(p)}</small></button></td>
      <td className="num score-cell hot-cell" title={partial?salesHint(p)+' 分数仅作参考。':'累计已售 ÷ 今日销量'}><strong>{score(p.hot_score)}</strong>{partial&&<sup>*</sup>}</td><td className="num score-cell value-cell" title={partial?salesHint(p)+' 分数仅作参考。':'价格 × 今日销量² ÷ 累计已售'}><strong>{score(p.value_score)}</strong>{partial&&p.value_score!=null&&<sup>*</sup>}</td>
      <td className="num">{num(p.yesterday)}{p.yesterday_partial&&p.yesterday!=null&&<sup>*</sup>}</td><td className="num">{num(p.hour)}</td><td className="num">{num(p.sold)}</td>
      {full&&<><td className="num amount-cell">{money(p.amount)}{p.today_partial&&p.amount!=null&&<sup>*</sup>}</td><td><MiniTrend product={p}/></td><td><span className={'quadrant-badge quadrant-'+(category||'unknown')}>{category?quadrants[category]:'待评估'}{partial&&category?' *':''}</span></td><td className="num">{score(p.avg3)}</td><td className="num">{score(p.avg7)}</td><td className="num muted">{dateTime(p.last_captured)}</td><td><Badge value={p.status}/></td></>}
      <td className="row-actions"><button className="icon-button" aria-label={'操作 '+p.title} onClick={e=>{e.stopPropagation();context(p);}}><MoreHorizontal size={17}/></button></td>
    </tr>;})}
  </tbody></table></div>;
}
