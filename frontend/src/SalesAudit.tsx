import { useEffect, useState } from 'react';
import { api, num } from './api';
import type { DailySalesEdit } from './types';

export default function DailySalesEditor({id,saved,cancel}:{id:string;saved:()=>void;cancel:()=>void}) {
  const [data,setData]=useState<DailySalesEdit|null>(null);
  const [value,setValue]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{let alive=true;api<DailySalesEdit>('/daily-sales?product='+encodeURIComponent(id)).then(result=>{if(alive){setData(result);setValue(result.sales==null?'':String(result.sales));}}).catch(e=>{if(alive)setError(e instanceof Error?e.message:String(e));});return()=>{alive=false;};},[id]);
  async function save(reset=false){
    if(!data)return;
    if(!reset&&(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value)))){setError('请输入非负整数');return;}
    setBusy(true);setError('');
    try{await api('/daily-sales',{id,day:data.day,sales:Number(value),reset,expected_sold:data.sold,expected_captured_at:data.captured_at});saved();}
    catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  return <form className="daily-sales-editor" onSubmit={e=>{e.preventDefault();void save();}}>
    {data?<><p className="method-note">{data.day} · 当前累计已售 {num(data.sold)}</p><label>今日已售增量<input autoFocus type="number" min="0" max={data.sold??undefined} step="1" required value={value} onChange={e=>setValue(e.target.value)} disabled={busy||data.sold==null}/></label><p className="method-note">只校准这件商品今天的数字，后续新增继续累加；明天自动按新一天计算。{data.manual?' 当前数字已经过人工校准。':''}</p></>:!error&&<p className="method-note">正在读取当前数字…</p>}
    {error&&<p className="error-text" role="alert">{error}</p>}
    <div className="toolbar"><button className="primary" disabled={busy||!data||data.sold==null||!data.captured_at}>{busy?'正在保存…':'保存修改'}</button><button type="button" disabled={busy} onClick={cancel}>取消</button>{data?.manual&&<button type="button" className="text-button" disabled={busy} onClick={()=>void save(true)}>恢复自动计算</button>}</div>
  </form>;
}
