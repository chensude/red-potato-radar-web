import { useEffect, useState } from 'react';
import { api, dateTime, num } from './api';
import { Modal } from './components';
import { BLOGGER_MONITORING_ENABLED } from './features';
import './note-collection.css';

export type Config = {enabled:boolean;interval_hours:number;limit:number;details:boolean;sort:string;next_at:string|null;key_saved:boolean;request_limit:number};
export type Source = {id:number;kind:'blogger'|'keyword';profile_id:number|null;name:string|null;keyword:string;enabled:number;profile_status:string|null;profile_url:string|null;note_count:number};
export type CollectionDetail = {name:string;status:string;notes:number;target?:number;error?:string;stop_reason?:string;pages?:{page:number;returned:number;new:number;has_more:boolean|null;search_id_received?:boolean;search_session_received?:boolean}[];detail_errors?:{note_id:string;error:string}[]};
export type Run = {id:string;status:string;message:string;created_at:string;finished_at:string|null;requests:number;added:number;refreshed:number;failures:number;details:CollectionDetail[]};
export type Metric = {captured_at:string;likes:number|null;collects:number|null;comments:number|null};
export type Note = {id:string;title:string;body:string;author_name:string;note_type:string;cover:string;images:string[];tags:string[];published_at:string|null;first_seen:string;last_seen:string;detail_at:string|null;detail_error:string;url:string;likes:number|null;collects:number|null;comments:number|null;captured_at:string|null;previous_at:string|null;delta_likes:number|null;delta_collects:number|null;delta_comments:number|null};
export type State = {config:Config|null;sources:Source[];runs:Run[];active:string|null};
export function CollectorSettings({cfg,close,saved,embedded=false}:{cfg:Config;close:()=>void;saved:()=>void;embedded?:boolean}){
  const [draft,setDraft]=useState(cfg),[key,setKey]=useState(''),[clear,setClear]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function save(){setBusy(true);setError('');try{const value=await api<Config>('/xhs/settings',{...draft,api_key:key,clear_key:clear});setDraft(value);setKey('');setClear(false);saved();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
  const form=<form className="nc-settings" onSubmit={e=>{e.preventDefault();void save();}}>

    <label>TikHub API Key<input aria-label="TikHub API Key" type="password" autoComplete="new-password" value={key} onChange={e=>setKey(e.target.value)} placeholder={cfg.key_saved?'已保存，留空保留原值':'粘贴你的 TikHub API Key'}/></label>
    {cfg.key_saved&&<label className="checkbox-label"><input type="checkbox" checked={clear} onChange={e=>setClear(e.target.checked)}/>清除已保存的 Key</label>}
    {BLOGGER_MONITORING_ENABLED&&<label className="checkbox-label"><input type="checkbox" checked={draft.enabled} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/>启用定时更新关注的博主</label>}
    <div className="form-grid"><label>采集频率<select aria-label="采集频率" value={draft.interval_hours} onChange={e=>setDraft({...draft,interval_hours:Number(e.target.value)})}><option value={24}>每24小时一次</option><option value={12}>每12小时一次</option></select></label><label>每个来源每轮最多发现<input type="number" min={1} max={50} value={draft.limit} onChange={e=>setDraft({...draft,limit:Number(e.target.value)})}/></label></div>
    <details><summary>高级选项</summary><label>关键词搜索排序<select value={draft.sort} onChange={e=>setDraft({...draft,sort:e.target.value})}><option value="time_descending">最新发布</option><option value="popularity_descending">最多点赞</option><option value="collect_descending">最多收藏</option><option value="comment_descending">最多评论</option><option value="general">综合排序</option></select></label>
    <label className="checkbox-label"><input type="checkbox" checked={draft.details} onChange={e=>setDraft({...draft,details:e.target.checked})}/>获取完整正文、图片和互动数据，并跟踪近期笔记</label>
    <p className="method-note">每页列表、每篇详情分别计费；单轮最多 {cfg.request_limit} 次请求。</p>
</details>
    {error&&<p className="error-text" role="alert">{error}</p>}<div className="nc-modal-actions">{!embedded&&<button type="button" disabled={busy} onClick={close}>取消</button>}<button className="primary" disabled={busy}>{busy?'正在保存…':'保存采集设置'}</button></div>
  </form>;
  return embedded?form:<Modal title="笔记采集设置" close={()=>{if(!busy)close();}}>{form}</Modal>;
}

export function NoteDetail({id,close}:{id:string;close:()=>void}){
  const [data,setData]=useState<{note:Note;metrics:Metric[];sources:{name:string;kind:string;keyword:string}[]}|null>(null),[error,setError]=useState('');
  useEffect(()=>{let alive=true;api<typeof data>('/xhs/detail?id='+encodeURIComponent(id)).then(r=>{if(alive)setData(r);}).catch(e=>{if(alive)setError(String(e.message));});return()=>{alive=false;};},[id]);
  return <Modal title="笔记内容与互动记录" close={close}>{error?<p className="error-text">{error}</p>:!data?<p>正在读取笔记…</p>:<div className="nc-detail">
    <div className="nc-note-byline">{data.note.author_name||'作者待补充'} · {data.note.note_type==='video'?'视频笔记':'图文笔记'} · 发布 {dateTime(data.note.published_at)}</div><h3>{data.note.title||'未提供标题'}</h3>
    <div className="nc-detail-body">{data.note.body||'本次接口未提供正文，可开启详情采集后重试。'}</div>
    {!!data.note.tags.length&&<p className="nc-tags">{data.note.tags.map(t=>'#'+t).join(' ')}</p>}
    {data.note.images.length>0&&<div className="nc-image-list">{data.note.images.map((src,i)=><a href={src} key={src} target="_blank" rel="noopener noreferrer"><img src={src} alt={'笔记图片 '+(i+1)} loading="lazy" referrerPolicy="no-referrer"/></a>)}</div>}
    {data.note.detail_error&&<div className="callout">最近一次详情采集未完成：{data.note.detail_error}。当前展示已保存的内容。</div>}
    <p className="method-note">来源：{data.sources.map(s=>s.name||s.keyword).join('、')||'原采集来源已删除'} · 首次发现 {dateTime(data.note.first_seen)}</p>
    <h4>历次互动数据</h4><p className="method-note">展示采集时的公开累计数；增长仅代表两个采集时间之间的变化，未满一天也会显示。减少值如实保留。</p>
    <div className="table-wrap"><table><thead><tr><th>采集时间</th><th>点赞</th><th>收藏</th><th>评论</th></tr></thead><tbody>{data.metrics.map((m,i)=><tr key={i}><td>{dateTime(m.captured_at,true)}</td><td>{num(m.likes)}</td><td>{num(m.collects)}</td><td>{num(m.comments)}</td></tr>)}</tbody></table></div>
    <div className="nc-modal-actions"><a className="button-link" href={data.note.url} target="_blank" rel="noopener noreferrer">查看原笔记 ↗</a><button onClick={close}>关闭</button></div>
  </div>}</Modal>;
}
