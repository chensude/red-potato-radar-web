import { useEffect, useState } from 'react';
import { Search, Trash2 } from 'lucide-react';
import { api, dateTime, num } from './api';
import { Modal } from './components';
import './discovery.css';

type Row={word:string;note:string;origin:string;created_at:string;updated_at:string;metrics_at?:string;metrics:{score?:number|null;change?:number|null;notes?:number|null}};
export default function KeywordLibrary({admin,notify,report,open}:{admin:boolean;notify:(s:string)=>void;report:(e:unknown)=>void;open:(word:string,action:'trend'|'products')=>void}){
  const [rows,setRows]=useState<Row[]>([]),[word,setWord]=useState(''),[query,setQuery]=useState(''),[filter,setFilter]=useState('');
  const [busy,setBusy]=useState(false),[loading,setLoading]=useState(true),[revision,setRevision]=useState(0),[editing,setEditing]=useState<Row|null>(null);
  useEffect(()=>{let alive=true;setLoading(true);api<{keywords:Row[]}>('/discovery/keywords?q='+encodeURIComponent(filter)).then(r=>{if(alive)setRows(r.keywords);}).catch(e=>{if(alive)report(e);}).finally(()=>{if(alive)setLoading(false);});return()=>{alive=false;};},[filter,revision]);
  async function save(value:string,note?:string){if(busy)return;setBusy(true);try{await api('/discovery/keyword-save',{word:value,note});setWord('');setEditing(null);setRevision(v=>v+1);notify('关键词已保存');}catch(e){report(e);}finally{setBusy(false);}}
  async function remove(w:string){if(busy)return;setBusy(true);try{await api('/discovery/keyword-delete',{word:w});setRevision(v=>v+1);notify('已移出关键词库');}catch(e){report(e);}finally{setBusy(false);}}
  return <div className="discovery keyword-library"><section className="discovery-panel">
    <div className="keyword-library-tools">{admin&&<form className="keyword-library-add" onSubmit={e=>{e.preventDefault();void save(word.trim());}}><input aria-label="添加关键词" value={word} onChange={e=>setWord(e.target.value)} maxLength={80} placeholder="输入要长期研究的关键词" required/><button className="primary" disabled={busy||!word.trim()}>添加关键词</button></form>}
      <form className="discovery-filter" onSubmit={e=>{e.preventDefault();setFilter(query.trim());}}><input aria-label="搜索关键词库" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索关键词或备注"/><button className="small"><Search size={14}/>搜索</button></form></div>
    <div className="discovery-table-scroll"><table className="keyword-library-table"><thead><tr><th>关键词</th><th>搜索热度</th><th>30日变化</th><th>相关笔记</th><th>备注</th><th>热度更新时间</th><th>操作</th></tr></thead><tbody>{rows.map(r=><tr key={r.word}><td><button className="discovery-word" onClick={()=>open(r.word,'trend')}>{r.word}</button></td><td>{num(r.metrics.score??null)}</td><td>{r.metrics.change==null?'—':num(r.metrics.change)+'%'}</td><td>{num(r.metrics.notes??null)}</td><td><button className="keyword-note" disabled={!admin} onClick={()=>setEditing(r)}>{r.note||'添加备注'}</button></td><td>{r.metrics_at?dateTime(r.metrics_at):'尚未获取'}</td><td><div className="keyword-row-actions"><button className="small" disabled={!admin||busy} onClick={()=>open(r.word,'products')}>找商品</button>{admin&&<button className="icon-button" aria-label={'移出关键词库 '+r.word} disabled={busy} onClick={()=>void remove(r.word)}><Trash2 size={14}/></button>}</div></td></tr>)}</tbody></table></div>
    {loading?<p className="discovery-empty">正在读取关键词…</p>:!rows.length&&<p className="discovery-empty">{filter?'没有匹配的关键词':'还没有保存的关键词。可在这里手动添加，也可在选品库保存联想词。'}</p>}
  </section>{editing&&<Modal title={'关键词备注 · '+editing.word} close={()=>setEditing(null)} compact><form className="keyword-note-form" onSubmit={e=>{e.preventDefault();void save(editing.word,editing.note);}}><label>研究备注<textarea aria-label="关键词备注" maxLength={2000} rows={5} value={editing.note} onChange={e=>setEditing({...editing,note:e.target.value})} placeholder="记录需求、人群或后续研究方向"/></label><button className="primary" disabled={busy}>保存备注</button></form></Modal>}</div>;
}
