import { useEffect, useRef, useState } from 'react';
import { api, num } from './api';
import type { SalesAuditData } from './types';

const time=(value:string|null)=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'—';
export default function SalesAudit({id}:{id:string}) {
  const [data,setData]=useState<SalesAuditData|null>(null),[error,setError]=useState(''),[message,setMessage]=useState('');
  const summary=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{let alive=true;api<SalesAuditData>('/sales-audit?product='+encodeURIComponent(id)).then(value=>{if(alive)setData(value);}).catch(e=>{if(alive)setError(e instanceof Error?e.message:String(e));});return()=>{alive=false;};},[id]);
  if(error)return <p className="error-text">{error}</p>;
  if(!data)return <p className="method-note">正在读取快照和计算依据…</p>;
  const report=`红薯雷达只读销量核对\n商品ID：${data.product_id}\n日期：${data.day}（上海时间）\n统计：${data.definition}\n起点：${time(data.basis.from)}；统计高水位 ${num(data.basis.start_sold)}；原始读数 ${num(data.basis.start_raw)}\n终点：${time(data.basis.to)}；统计高水位 ${num(data.basis.end_sold)}；原始读数 ${num(data.basis.end_raw)}\n计算：${data.formula||'基线不足'}\n${data.warnings.join('\n')}\n读取时间：${time(data.data_time)}`;
  async function copy(){try{if(!navigator.clipboard?.writeText)throw new Error();await navigator.clipboard.writeText(report);setMessage('诊断摘要已复制');}catch{summary.current?.focus();summary.current?.select();setMessage('已选中摘要，请按 Ctrl+C 复制');}}
  return <section className="sales-audit"><p className="audit-definition">{data.definition}</p><div className="audit-equation"><div><small>起始统计读数</small><strong>{num(data.basis.start_sold)}</strong><span>{time(data.basis.from)}</span></div><b>→</b><div><small>截止统计读数</small><strong>{num(data.basis.end_sold)}</strong><span>{time(data.basis.to)}</span></div><b>=</b><div><small>{data.basis.partial?'观察时段已售增量':'今日已售增量'}</small><strong>{num(data.sales)}</strong><span>{data.basis.suspect?'存在异常，需核对':data.basis.partial?'缺少零点基线':'零点至截止快照'}</span></div></div>
    {data.warnings.map(text=><p className="audit-warning" key={text}>{text}</p>)}<p className="method-note">数据源：{data.source}。不读取卖家订单，也不拆分各个SKU/规格。以下“统计高水位”与“原始读数”分开保留；接口读数回退时不会把恢复过程重复算成新增销量。</p>
    <div className="table-wrap audit-table"><table><thead><tr><th>统计归属时间</th><th>采集/记录时间</th><th>原始已售读数</th><th>统计高水位</th><th>采集方式</th></tr></thead><tbody>{data.records.map(row=><tr key={row.captured_at}><td>{time(row.captured_at)}</td><td>{time(row.observed_at)}</td><td className="num">{num(row.raw_sold)}</td><td className="num">{num(row.sold)}{row.raw_sold!=null&&row.raw_sold<row.sold?' · 回退':''}</td><td>{row.method||'旧记录'} / {row.kind==='formal'?'定时':'即时'}</td></tr>)}</tbody></table></div>
    <p className="method-note">共 {data.total_records} 条今日记录{data.truncated?'，展示首条和最近199条':''}。归属时间是整轮整点；采集/记录时间用于核对延迟。旧版本预览导入的记录时间可能是确认入库时间。</p><label className="audit-summary-label">可复制的诊断摘要<textarea ref={summary} readOnly value={report} rows={6}/></label><div className="toolbar"><button className="small" onClick={()=>void copy()}>复制诊断摘要</button><small>{message}</small></div>
  </section>;
}
