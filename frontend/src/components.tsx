import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { NotebookPen, X } from 'lucide-react';
import type { Point } from './types';
import { money, num } from './api';

export function Empty({title='暂无数据', text='数据将在成功采集后显示。', children}: {title?: string; text?: string; children?: ReactNode}) {
  return <div className="empty"><div className="empty-symbol"><NotebookPen size={29}/></div><h3>{title}</h3><p>{text}</p>{children}</div>;
}
export function Modal({title, close, children, compact=false, alert=false, describedBy}: {title: string; close: () => void; children: ReactNode;compact?:boolean;alert?:boolean;describedBy?:string}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId=useId();
  useEffect(() => { const previous=document.activeElement as HTMLElement|null,dialog=ref.current;dialog?.showModal();requestAnimationFrame(()=>dialog?.querySelector<HTMLElement>('[data-autofocus]')?.focus());return()=>{if(dialog?.open)dialog.close();if(previous?.isConnected)previous.focus();}; }, []);
  return <dialog className={compact?'app-modal daily-editor-modal':'app-modal'} ref={ref} role={alert?'alertdialog':undefined} aria-labelledby={titleId} aria-describedby={describedBy} onCancel={e => { e.preventDefault(); close(); }} onClick={e => {if(e.target===ref.current) close();}}><div className="modal-head"><h2 id={titleId}>{title}</h2><button className="icon-button" onClick={close} aria-label="关闭"><X size={20}/></button></div><div className="modal-body">{children}</div></dialog>;
}
export function Badge({value}: {value: string}) {
  const cls = value==='正常'||value==='成功' ? 'green' : value==='异常'||value.includes('下架') ? 'red' : value==='超上限' ? 'gold' : '';
  return <span className={'badge '+cls}>{value}</span>;
}
export function Chart({points, hourly, compact=false}: {points: Point[]; hourly: boolean; compact?: boolean}) {
  const known = points.filter(p=>p.sales!==null);
  if (!known.length) return <div className="chart-empty">缺少完整基线，暂时无法绘制销量趋势。</div>;
  const w=compact?360:900,h=210,left=compact?32:45,right=compact?8:20,top=15,bottom=33;
  const max = Math.max(4,...known.map(p=>p.sales!));
  const scaleMax = Math.ceil(max/4)*4;
  const x=(i:number)=>left+(w-left-right)*i/Math.max(1,points.length-1);
  const y=(n:number)=>h-bottom-(h-top-bottom)*n/scaleMax;
  let paths:string[]=[];let segment='';
  points.forEach((p,i)=>{if(p.sales===null){if(segment)paths.push(segment);segment='';}else{segment+=(segment?' L':'M')+x(i)+','+y(p.sales);}});
  if(segment)paths.push(segment);
  return <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="销量增量折线图，缺少数据处留空">
    {[0,1,2,3,4].map(i=><g key={i}><line className="grid" x1={left} x2={w-right} y1={y(scaleMax*i/4)} y2={y(scaleMax*i/4)}/><text x={left-12} y={y(scaleMax*i/4)+4} textAnchor="end">{num(scaleMax*i/4)}</text></g>)}
    {points.map((p,i)=>(points.length<11||i%3===0||i===points.length-1)&&<text key={i} x={x(i)} y={h-8} textAnchor="middle">{hourly?p.time.slice(11,16):p.time.slice(5,10)}</text>)}
    {paths.map((d,i)=><path key={i} d={d} className="line"/>)}
    {points.map((p,i)=>p.sales!==null&&<circle key={i} className="point" cx={x(i)} cy={y(p.sales)} r={4}><title>{p.time.slice(0,16)}：{num(p.sales)} 单{p.manual?'（人工校准）':p.partial?'（不完整）':''}</title></circle>)}
  </svg>;
}
export function SalesTable({points, hourly}: {points:Point[];hourly:boolean}) {
  return <div className="table-wrap sales-table"><table><thead><tr><th>时间</th><th>销量增量</th><th>模糊销售额</th></tr></thead><tbody>{points.map(p=><tr key={p.time}><td>{hourly?p.time.slice(11,16):p.time.slice(0,10)}{p.manual&&<small> · 人工校准</small>}{p.partial&&<span className="partial-mark" title={p.manual?'人工校准数据':'使用当天首条快照作为基线，不完整口径'}> *</span>}</td><td className="num emphasis">{num(p.sales)}</td><td className="num">{money(p.amount)}</td></tr>)}</tbody></table></div>;
}
