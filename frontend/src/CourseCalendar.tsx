import { useEffect, useRef, useState } from 'react';
import { CalendarDays, FileUp, Plus, Search, Sparkles } from 'lucide-react';
import { api } from './api';
import { Modal } from './components';
import { confirmAction } from './ConfirmDialog';
import { fileData } from './courseStudio';
import './course-calendar.css';

const statuses=['待选','计划制作','制作中','已完成','暂不做'] as const;
const dateFields=[['event_date','节点日期'],['start_date','开始制作'],['due_date','制作截止'],['publish_date','开始发笔记']] as const;
const textFields=[['title','课件主题',160],['occasion','选题节点',100],['audience','适用学段',50],['grade','具体年级',80],['category','课件类型',80]] as const;
const months=Array.from({length:12},(_,i)=>i+1);
type Entry={
  id?:string;version?:number;year:number;month:number;title:string;occasion:string;audience:string;grade:string;category:string;
  status:typeof statuses[number];notes:string;event_date:string;start_date:string;due_date:string;publish_date:string;
  source?:string;source_status?:string;duplicate?:boolean;
};
type Preview={entries:Entry[];selected:number[];source:'Excel'|'AI建议';skipped?:string[]};
type Props={admin:boolean;researchBusy:boolean;onResearch:(keyword:string)=>void;onProduce:(id:string)=>void;notify:(text:string)=>void};
const defaultEntry=(year:number,month:number):Entry=>({year,month,title:'',occasion:'',audience:'小学',grade:'',category:'主题班会',status:'待选',notes:'',
  event_date:'',start_date:'',due_date:'',publish_date:''});
const sortDate=(entry:Entry)=>entry.due_date||entry.start_date||entry.publish_date||entry.event_date||
  `${entry.year}-${String(entry.month||12).padStart(2,'0')}-99`;
const dateLabel=(s:string)=>s||'—';
function daysBefore(date:string,days:number){
  const result=new Date(date+'T00:00:00Z');
  result.setUTCDate(result.getUTCDate()-days);
  return result.toISOString().slice(0,10);
}
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);

export default function CourseCalendar({admin,researchBusy,onResearch,onProduce,notify}:Props){
  const upload=useRef<HTMLInputElement>(null),lock=useRef(false);
  const [entries,setEntries]=useState<Entry[]>([]),[today,setToday]=useState(''),[revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const [year,setYear]=useState(0),[month,setMonth]=useState(-1),[audience,setAudience]=useState(''),[category,setCategory]=useState('');
  const [query,setQuery]=useState(''),[draft,setDraft]=useState<Entry>(),[preview,setPreview]=useState<Preview>();
  useEffect(()=>{
    let alive=true;
    const controller=new AbortController();
    setLoading(true);setError('');
    api<{entries:Entry[];today:string}>('/course-calendar/list',undefined,{signal:controller.signal}).then(result=>{
      if(!alive)return;
      setEntries(result.entries);setToday(result.today);
      setYear(value=>value||Math.max(Number(result.today.slice(0,4)),...result.entries.map(row=>row.year)));
    }).catch(problem=>{if(alive)setError(errorText(problem));}).finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;controller.abort();};
  },[revision]);
  const displayYear=year||new Date().getFullYear();
  const years=[...new Set([displayYear,Number(today.slice(0,4))||displayYear,(Number(today.slice(0,4))||displayYear)+1,...entries.map(row=>row.year)])].sort((a,b)=>a-b);
  const choices=(key:'audience'|'category')=>[...new Set(entries.map(row=>row[key]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const search=query.trim().toLowerCase();
  const visible=entries.filter(row=>row.year===displayYear&&(month<=0||row.month===month)&&(month!==-1||
    (row.status!=='已完成'&&row.status!=='暂不做'&&(row.event_date||sortDate(row))>=today))&&(!audience||row.audience===audience)&&
    (!category||row.category===category)&&[row.title,row.occasion,row.grade,row.notes].some(value=>value.toLowerCase().includes(search)))
    .sort((a,b)=>sortDate(a).localeCompare(sortDate(b))||a.title.localeCompare(b.title,'zh-CN'));
  async function act(label:string,operation:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setBusy(label);setError('');
    try{await operation();}catch(problem){setError(errorText(problem));}
    finally{lock.current=false;setBusy('');}
  }
  function showPreview(source:Preview['source'],result:{entries:Entry[];skipped?:string[]}){
    setPreview({...result,source,selected:result.entries.flatMap((row,index)=>row.duplicate?[]:[index])});
  }
  function readExcel(file:File){
    void act('正在读取 Excel…',async()=>{
      if(!file.name.toLowerCase().endsWith('.xlsx')||file.size>2_000_000)throw new Error('请选择不超过 2 MB 的 .xlsx 文件');
      const data=await fileData(file,'选题表');
      showPreview('Excel',await api('/course-calendar/preview',{data}));
    });
  }
  function suggest(){
    void act('正在找缺漏…',async()=>{
      if(!await confirmAction('按当前年份、月份和学段生成最多 6 条选题建议，使用你已配置的 APIMart 文字模型。',{title:'AI 找缺漏',confirmLabel:'生成建议'}))return;
      showPreview('AI建议',await api('/course-calendar/suggest',{year:displayYear,month:Math.max(0,month),audience},{timeoutMs:195_000}));
    });
  }
  function addPreview(){
    if(!preview)return;
    void act('正在加入选题…',async()=>{
      const selected=preview.selected.map(index=>preview.entries[index]);
      const result=await api<{added:number;duplicates:number}>('/course-calendar/import',{source:preview.source,entries:selected});
      setPreview(undefined);
      if(selected[0])setYear(selected[0].year);
      setMonth(0);setAudience('');setCategory('');setQuery('');
      setRevision(value=>value+1);
      notify(`已加入 ${result.added} 条选题${result.duplicates?`，跳过 ${result.duplicates} 条重复项`:''}`);
    });
  }
  function save(){
    if(!draft)return;
    void act('正在保存选题…',async()=>{
      await api('/course-calendar/save',draft);
      const savedYear=draft.event_date?Number(draft.event_date.slice(0,4)):draft.year;
      if(!draft.id||savedYear!==displayYear){
        setYear(savedYear);setMonth(0);setAudience('');setCategory('');setQuery('');
      }
      setDraft(undefined);
      setRevision(value=>value+1);notify('选题已保存');
    });
  }
  function remove(row:Entry){
    void act('正在删除选题…',async()=>{
      if(!await confirmAction(`删除「${row.title}」？`,{title:'删除选题',confirmLabel:'删除',tone:'danger'}))return;
      await api('/course-calendar/delete',{id:row.id,version:row.version});
      setRevision(value=>value+1);notify('已删除选题');
    });
  }
  function produce(row:Entry){
    void act('正在创建课件…',async()=>{
      const result=await api<{id:string}>('/course-calendar/produce',{id:row.id});
      onProduce(result.id);
    });
  }
  const update=(changes:Partial<Entry>)=>setDraft(value=>value?{...value,...changes}:undefined);
  return <section className="dw-panel cc-panel" aria-label="课件日历">
    <div className="cc-heading"><div><CalendarDays size={19}/><h2>课件日历</h2></div>
      {admin&&<div className="cc-actions">
        <input ref={upload} type="file" accept=".xlsx" hidden onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)readExcel(file);}}/>
        <button className="dw-outline" disabled={!!busy} onClick={()=>upload.current?.click()}><FileUp size={15}/>导入 Excel</button>
        <button className="dw-outline" disabled={!!busy||loading} onClick={suggest}><Sparkles size={15}/>AI 找缺漏</button>
        <button className="dw-primary" disabled={!!busy} onClick={()=>{setError('');setDraft(defaultEntry(displayYear,Math.max(0,month)));}}><Plus size={16}/>新增选题</button>
      </div>}</div>
    <div className="cc-filters">
      <label className="cc-search"><Search size={15}/><input aria-label="搜索选题" placeholder="搜索主题、节点或年级" value={query} onChange={event=>setQuery(event.target.value)}/></label>
      <select aria-label="年份" value={displayYear} onChange={event=>setYear(Number(event.target.value))}>{years.map(value=><option key={value} value={value}>{value} 年</option>)}</select>
      <select aria-label="月份和计划" value={month} onChange={event=>setMonth(Number(event.target.value))}><option value={-1}>接下来该做什么</option><option value={0}>全年选题</option>{months.map(value=><option key={value} value={value}>{value} 月</option>)}</select>
      <select aria-label="学段" value={audience} onChange={event=>setAudience(event.target.value)}><option value="">全部学段</option>{choices('audience').map(value=><option key={value}>{value}</option>)}</select>
      <select aria-label="类型" value={category} onChange={event=>setCategory(event.target.value)}><option value="">全部类型</option>{choices('category').map(value=><option key={value}>{value}</option>)}</select>
    </div>
    {busy&&<p className="cc-message" role="status">{busy}</p>}
    {error&&!draft&&!preview&&<p className="dw-error" role="alert">{error} <button className="dw-text-button" onClick={()=>setRevision(value=>value+1)}>刷新列表</button></p>}
    <div className="cc-table-wrap">{loading?<p className="cc-message" role="status">正在读取日历…</p>:visible.length?<table className="cc-table">
      <thead><tr><th>主题 / 选题</th><th>学段 / 类型</th><th>节点日期</th><th>制作截止</th><th>发笔记</th><th>进度</th>{admin&&<th>操作</th>}</tr></thead>
      <tbody>{visible.map(row=><tr key={row.id}>
        <td><strong>{row.title}</strong><small>{[row.occasion,row.source].filter(Boolean).join(' · ')}</small></td>
        <td>{row.audience||'—'}{row.grade&&<small>{row.grade}</small>}<small>{row.category}</small></td>
        <td>{row.event_date||(row.month?`${row.month} 月 · 日期待定`:'待定')}</td><td>{dateLabel(row.due_date)}</td><td>{dateLabel(row.publish_date)}</td><td>{row.status}</td>
        {admin&&<td><div className="cc-row-actions">
          <button className="dw-text-button" disabled={!!busy||researchBusy} onClick={()=>onResearch((row.title+' '+[row.grade||row.audience,row.category].filter(Boolean).join(' ')).trim().slice(0,80))}>研究这个</button>
          <button className="dw-text-button" disabled={!!busy} onClick={()=>produce(row)}>制作课件</button>
          <button className="dw-text-button" disabled={!!busy} onClick={()=>{setError('');setDraft(row);}}>编辑</button>
          <button className="dw-text-button cc-delete" disabled={!!busy} onClick={()=>remove(row)}>删除</button>
        </div></td>}
      </tr>)}</tbody></table>:<div className="dw-state"><CalendarDays size={28}/><h3>{entries.length?'没有符合条件的选题':'日历里还没有选题'}</h3>{entries.length&&month===-1&&<button className="dw-outline" onClick={()=>setMonth(0)}>查看全年选题</button>}</div>}</div>
    {visible.length>0&&<p className="cc-count">共 {visible.length} 条 · 按制作截止日排序</p>}
    {draft&&<Modal title={draft.id?'编辑选题':'新增选题'} close={()=>{if(!busy)setDraft(undefined);}}>
      <form className="cc-form" onSubmit={event=>{event.preventDefault();save();}}>
        <div className="cc-grid">
          {textFields.map(([key,label,maxLength])=><label key={key}>{label}<input value={draft[key]} required={key==='title'} maxLength={maxLength} data-autofocus={key==='title'||undefined} onChange={event=>update({[key]:event.target.value})}/></label>)}
          <label>制作进度<select value={draft.status} onChange={event=>update({status:event.target.value as Entry['status']})}>{statuses.map(status=><option key={status}>{status}</option>)}</select></label>
          {dateFields.map(([key,label])=><label key={key}>{label}<input type="date" value={draft[key]} onChange={event=>update({[key]:event.target.value})}/></label>)}
          {!draft.event_date&&<><label>年份<input type="number" min={1900} max={2100} required value={draft.year||''} onChange={event=>update({year:Number(event.target.value)})}/></label>
            <label>计划月份<select value={draft.month} onChange={event=>update({month:Number(event.target.value)})}><option value={0}>待定</option>{months.map(value=><option key={value} value={value}>{value} 月</option>)}</select></label></>}
        </div>
        {draft.event_date&&!draft.due_date&&!draft.publish_date&&<div><button type="button" className="dw-outline" onClick={()=>update({due_date:daysBefore(draft.event_date,35),publish_date:daysBefore(draft.event_date,31)})}>按原表计算制作和发笔记日期</button></div>}
        <label>备注<textarea rows={3} value={draft.notes} maxLength={1000} onChange={event=>update({notes:event.target.value})}/></label>
        {draft.source_status&&<small>原表进度：{draft.source_status}</small>}
        {error&&<p className="dw-error" role="alert">{error}</p>}
        <div className="cc-actions"><button type="button" className="dw-outline" onClick={()=>setDraft(undefined)} disabled={!!busy}>取消</button><button className="dw-primary" disabled={!!busy||!draft.title.trim()}>保存选题</button></div>
      </form>
    </Modal>}
    {preview&&<Modal title={preview.source==='Excel'?'预览 Excel 导入':'AI 建议选题'} close={()=>{if(!busy)setPreview(undefined);}}>
      <div className="cc-form">
        <p>{preview.entries.length? `已选 ${preview.selected.length} / ${preview.entries.length} 条。勾选想加入日历的选题。`:'没有读取到可加入的选题。'}</p>
        {preview.entries.some(row=>!row.duplicate)&&<div className="cc-preview-selection">
          <button className="dw-text-button" disabled={!!busy} onClick={()=>setPreview(value=>value&&{...value,selected:value.entries.flatMap((row,index)=>row.duplicate?[]:[index])})}>全选可加入项</button>
          <button className="dw-text-button" disabled={!!busy||!preview.selected.length} onClick={()=>setPreview(value=>value&&{...value,selected:[]})}>清空选择</button>
        </div>}
        {!!preview.skipped?.length&&<details><summary>{preview.skipped.length} 行存在格式问题</summary>{preview.skipped.map(message=><p key={message}>{message}</p>)}</details>}
        <div className="cc-preview">{preview.entries.map((row,index)=><label key={index}>
          <input type="checkbox" checked={preview.selected.includes(index)} disabled={row.duplicate||!!busy} onChange={event=>{
            const checked=event.target.checked;
            setPreview(value=>value&&{...value,selected:checked?[...value.selected,index]:value.selected.filter(item=>item!==index)});
          }}/>
          <span><strong>{row.title}</strong><small>{[row.event_date||(row.month?`${row.month} 月 · 日期待定`:''),row.grade||row.audience,row.category,row.duplicate?'已有相同选题':''].filter(Boolean).join(' · ')}</small>{preview.source==='AI建议'&&row.notes&&<small>{row.notes}</small>}</span>
        </label>)}</div>
        {error&&<p className="dw-error" role="alert">{error}</p>}
        <div className="cc-actions"><button className="dw-outline" onClick={()=>setPreview(undefined)} disabled={!!busy}>取消</button><button className="dw-primary" onClick={addPreview} disabled={!!busy||!preview.selected.length}>加入日历</button></div>
      </div>
    </Modal>}
  </section>;
}
