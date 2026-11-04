import { useRef } from 'react';
import type { Product } from './types';
import { Badge, Empty } from './components';
import { dateTime, money, num } from './api';
import { ArrowDown, ArrowUp, MoreHorizontal } from 'lucide-react';

export type SortKey = 'today'|'yesterday'|'hour'|'sold';
interface Props {
  products: Product[]; mode: string; selected: Set<string>; select: (ids:Set<string>)=>void;
  detail:(p:Product)=>void; sort:SortKey; ascending:boolean; setSort:(k:SortKey)=>void;
  context:(p:Product)=>void; add?:()=>void;
}
export default function ProductTable({products,mode,selected,select,detail,sort,ascending,setSort,context,add}:Props) {
  const anchor=useRef<number>(0);
  const sorted=[...products].sort((a,b)=>{
    if(a[sort]===null)return b[sort]===null?0:1;if(b[sort]===null)return -1;
    return ((a[sort]??0)-(b[sort]??0))*(ascending?1:-1);
  });
  function choose(index:number, ctrl:boolean, shift:boolean) {
    const next=new Set(ctrl||shift?selected:[]);
    if(shift)for(let i=Math.min(anchor.current,index);i<=Math.max(anchor.current,index);i++) {if(sorted[i])next.add(sorted[i].id);}
    else {if(ctrl&&next.has(sorted[index].id))next.delete(sorted[index].id);else next.add(sorted[index].id);anchor.current=index;}
    select(next);
  }
  const special=mode==='failed'||mode==='delisted'||mode==='excluded';
  const heading=(key:SortKey,label:string)=><th className="sort" onClick={()=>setSort(key)} aria-sort={sort===key?(ascending?'ascending':'descending'):'none'}><span className="inline">{label}{sort===key&&(ascending?<ArrowUp size={11}/>:<ArrowDown size={11}/>)}</span></th>;
  return <div className="table-wrap">{!products.length?<Empty title={mode==='board'?'还没有监控商品':mode==='failed'?'暂无采集失败':mode==='delisted'?'暂无下架商品':'没有匹配的商品'} text={mode==='board'?'添加商品分享链接或商品 ID，开始积累真实的销量快照。':'后续记录会自动出现在这里。'}>{add&&<button className="primary" onClick={add}>添加第一个商品</button>}</Empty>:<table><thead><tr>
    <th className="check-cell"><input aria-label="全选当前列表" type="checkbox" checked={products.length>0&&products.every(p=>selected.has(p.id))} onChange={e=>select(e.target.checked?new Set(products.map(p=>p.id)):new Set())}/></th><th>商品名称</th><th>店铺</th>
    {special?<><th>商品 ID</th><th>{mode==='delisted'?'下架时间':mode==='excluded'?'最近采集':'最近失败'}</th><th>{mode==='delisted'?'下架状态':mode==='excluded'?'停止原因':'失败原因'}</th></>:<><th>当前价格</th>{heading('today','今日销量')}{heading('yesterday','昨日销量')}{heading('hour','上小时销量')}{heading('sold','累计已售')}<th>最近采集</th><th>状态</th></>}<th/></tr></thead><tbody>
    {sorted.map((p,i)=><tr key={p.id} className={selected.has(p.id)?'selected':''} onClick={e=>choose(i,e.ctrlKey||e.metaKey,e.shiftKey)} onDoubleClick={()=>detail(p)} onContextMenu={e=>{e.preventDefault();if(!selected.has(p.id))select(new Set([p.id]));context(p);}}>
      <td className="check-cell" onClick={e=>e.stopPropagation()}><input aria-label={'选择 '+p.title} type="checkbox" checked={selected.has(p.id)} onChange={()=>choose(i,true,false)}/></td>
      <td className="title-cell" title={p.title}>{p.title}{!special&&<small>{p.id}</small>}</td><td>{p.shop_name||'—'}</td>
      {special?<><td className="monospace">{p.id}</td><td className="num muted">{dateTime(mode==='delisted'?p.delisted_at:mode==='failed'?p.last_failed_at:p.last_captured)}</td><td className="log-message" title={p.last_error||p.delisted_reason||p.excluded_reason||''}>{mode==='delisted'?<Badge value={p.delisted_reason||'已下架'}/>:mode==='excluded'?p.excluded_reason:p.last_error}</td></>:<><td className="num">{money(p.price)}</td><td className="num emphasis" title={p.today_partial?'缺少零点快照，按当日第一条真实快照计算，不完整口径':''}>{num(p.today)}{p.today_partial&&p.today!==null&&<span className="partial-mark"> *</span>}</td><td className="num">{num(p.yesterday)}{p.yesterday_partial&&p.yesterday!==null?' *':''}</td><td className="num">{num(p.hour)}</td><td className="num">{num(p.sold)}</td><td className="num muted">{dateTime(p.last_captured)}</td><td><Badge value={p.status}/></td></>}
      <td><button className="icon-button" aria-label={'操作 '+p.title} onClick={e=>{e.stopPropagation();context(p);}}><MoreHorizontal size={17}/></button></td>
    </tr>)}
  </tbody></table>}</div>;
}
