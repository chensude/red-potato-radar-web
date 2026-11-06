import { useEffect, useRef, useState } from 'react';
import { ArrowRight, FileText, Search, Sparkles } from 'lucide-react';
import { api, dateTime } from './api';
import { Modal } from './components';
import { NoteDetail } from './NoteCollectionShared';
import { ReportContent } from './ResearchReport';
import type { ResearchReport } from './ResearchReport';
import CollectionDetails from './CollectionDetails';
import { useViewState } from './workspaceMemory';

type AIConfig={base_url:string;model:string;protocol:string;key_saved:boolean;base_urls:string[]};
const statusNames:Record<string,string>={queued:'等待开始',running:'研究中',done:'报告已完成',error:'研究未完成',cancelled:'已停止',interrupted:'任务已中断'};
export function AISettings({close,saved,report,embedded=false}:{close:()=>void;saved:()=>void;report:(e:unknown)=>void;embedded?:boolean}){
  const [cfg,setCfg]=useState<AIConfig|null>(null),[key,setKey]=useState(''),[clear,setClear]=useState(false),[models,setModels]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{api<AIConfig>('/xhs/ai-settings').then(setCfg).catch(e=>setError(e.message));},[]);
  async function save(){if(!cfg)return;setBusy(true);setError('');try{setCfg(await api<AIConfig>('/xhs/ai-settings',{...cfg,api_key:key,clear_key:clear}));setKey('');setClear(false);saved();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
  async function loadModels(){if(!cfg)return;setBusy(true);setError('');try{await api('/xhs/ai-settings',{...cfg,api_key:key,clear_key:clear});setKey('');setClear(false);setCfg({...cfg,key_saved:!clear&&(!!key||cfg.key_saved)});const r=await api<{models:string[]}>('/xhs/ai-models',{});setModels(r.models);if(!r.models.length)setError('接口未返回文字模型列表，可手动填写控制台里的模型 ID。');}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
  const form=<form className="nc-settings" onSubmit={e=>{e.preventDefault();void save();}}>
{error&&<p className="error-text" role="alert">{error}</p>}{cfg&&<>
    <label>APIMart API Key<input aria-label="APIMart API Key" type="password" autoComplete="new-password" value={key} onChange={e=>setKey(e.target.value)} placeholder={cfg.key_saved?'已保存，留空保留原值':'填写 APIMart Key'}/></label>
    {cfg.key_saved&&<label className="checkbox-label"><input type="checkbox" checked={clear} onChange={e=>setClear(e.target.checked)}/>清除已保存的 APIMart Key</label>}
    <label>APIMart 接口地址<select aria-label="APIMart 接口地址" value={cfg.base_url} onChange={e=>setCfg({...cfg,base_url:e.target.value})}>{cfg.base_urls.map(v=><option key={v} value={v}>{v}</option>)}</select></label>
    <label>文字模型<input aria-label="APIMart 文字模型" list="apimart-text-models" value={cfg.model} onChange={e=>setCfg({...cfg,model:e.target.value})} required maxLength={120}/><datalist id="apimart-text-models">{models.map(m=><option key={m} value={m}/>)}</datalist></label>
    <button type="button" disabled={busy||(!key&&!cfg.key_saved)} onClick={()=>void loadModels()}>保存并读取可用文字模型</button>{models.length>0&&<small>已读取 {models.length} 个候选文字模型，请在上方选择。</small>}
    <details><summary>接口兼容设置</summary><label>接口类型<select value={cfg.protocol} onChange={e=>setCfg({...cfg,protocol:e.target.value})}><option value="responses">Responses</option><option value="chat">Chat Completions</option></select></label></details>
    <p className="method-note">生成报告时，将笔记文字和互动数据发送至此接口进行分析。</p>
    <div className="nc-modal-actions">{!embedded&&<button type="button" disabled={busy} onClick={close}>取消</button>}<button className="primary" disabled={busy}>{busy?'正在处理…':'保存 AI 设置'}</button></div></>}</form>;
  return embedded?form:<Modal title="APIMart 文字模型设置" close={()=>{if(!busy)close();}}>{form}</Modal>;
}

export default function ResearchView({admin,notify,report,openSettings,dataReady,preset,collectorBusy=false,initialReport=''}:{
  admin:boolean;notify:(s:string)=>void;report:(e:unknown)=>void;
  openSettings:(section:'notes'|'ai')=>void;dataReady:boolean;preset:string;collectorBusy?:boolean;initialReport?:string;
}) {
  const memory='research:'+(preset||'workspace')+':';
  const [keyword,setKeyword]=useViewState(memory+'keyword',preset),[count,setCount]=useViewState(memory+'count',50),[sort,setSort]=useViewState(memory+'sort','popularity_descending');
  const [scopeWord,setScopeWord]=useViewState(memory+'scope',preset),[activeElsewhere,setActiveElsewhere]=useState(false);
  const [include,setInclude]=useViewState(memory+'include',false),[items,setItems]=useState<ResearchReport[]>([]),[selected,setSelected]=useViewState(memory+'report',initialReport);
  const [current,setCurrent]=useState<ResearchReport|null>(null),[ai,setAI]=useState<AIConfig|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[readError,setReadError]=useState(''),[note,setNote]=useState(''),[formOpen,setFormOpen]=useViewState(memory+'formOpen',false);
  const selectedRef=useRef(selected);selectedRef.current=selected;

  useEffect(()=>{if(initialReport)setSelected(initialReport);},[initialReport]);
  useEffect(()=>{if(admin)api<AIConfig>('/xhs/ai-settings').then(setAI).catch(report);},[admin]);
  useEffect(()=>{
    let alive=true,timer:number|undefined;
    async function poll(){let active=false;try{
      const list=await api<{reports:ResearchReport[]}>('/xhs/reports'+(scopeWord?'?keyword='+encodeURIComponent(scopeWord):''));if(!alive)return;
      active=list.reports.some(r=>['queued','running'].includes(r.status));setActiveElsewhere(active);
      const matches=scopeWord?list.reports.filter(r=>r.keyword.trim().toLocaleLowerCase()===scopeWord.trim().toLocaleLowerCase()):list.reports;setItems(matches);
      const id=matches.find(r=>r.id===selectedRef.current)?.id||matches[0]?.id;
      if(!id){setCurrent(null);if(selectedRef.current)setSelected('');}
      if(id){const r=await api<ResearchReport>('/xhs/report?id='+id);if(!alive)return;setCurrent(r);if(selectedRef.current!==id)setSelected(id);}
      setReadError('');
    }catch(e){if(alive)setReadError(e instanceof Error?e.message:String(e));}
    finally{if(alive)timer=window.setTimeout(()=>void poll(),active?3000:15000);}}
    void poll();return()=>{alive=false;window.clearTimeout(timer);};
  },[selected,scopeWord]);
  const running=collectorBusy||activeElsewhere||items.some(i=>['queued','running'].includes(i.status))||!!current&&['queued','running'].includes(current.status);
  const completed=current?.status==='done'&&!!current.result;
  async function start(cached=false){if(busy||running)return;setBusy(true);setError('');try{
    const r=await api<ResearchReport>('/xhs/research',{keyword:keyword.trim(),count,sort,include_analyzed:include,cached});
    setScopeWord(preset?keyword.trim():'');setSelected(r.id);setCurrent(r);setFormOpen(false);notify(cached?'正在分析已保存笔记':'研究已开始');
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
  async function retry(){if(!current)return;setBusy(true);setError('');try{setCurrent(await api<ResearchReport>('/xhs/report-retry',{id:current.id}));setSelected(current.id);notify('继续生成报告');}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
  return <div className="research-view research-simple">
    {admin&&<section className={'research-start '+(completed?'research-start-compact':'')}>
      {completed&&<div className="research-launcher"><strong>关键词研究</strong><button aria-expanded={formOpen} onClick={()=>setFormOpen(v=>!v)}>{formOpen?'收起':'研究新关键词'}</button></div>}
      {(!completed||formOpen)&&<>
        <form className="research-start-form" onSubmit={e=>{e.preventDefault();void start();}}>
          <label className="research-keyword"><Search size={18}/><input aria-label="研究关键词" required maxLength={80} placeholder="输入要研究的关键词，例如：平潭亲子旅游" value={keyword} onChange={e=>setKeyword(e.target.value)}/></label>
          <select aria-label="研究笔记数量" value={count} onChange={e=>setCount(Number(e.target.value))}><option value={20}>20篇</option><option value={50}>50篇</option><option value={100}>100篇</option></select>
          <button className="primary" disabled={busy||running||!keyword.trim()}><Sparkles size={16}/>{busy?'正在启动…':'采集并研究'}</button>
        </form>
        <p className="workflow-action-note">本次最多采集 {count} 篇笔记并生成报告；已有报告可直接查看。</p><details className="research-options-disclosure"><summary>研究选项</summary><div className="research-options">
          <label>搜索排序<select value={sort} onChange={e=>setSort(e.target.value)}><option value="popularity_descending">最多点赞</option><option value="collect_descending">最多收藏</option><option value="comment_descending">最多评论</option><option value="time_descending">最新发布</option><option value="general">综合排序</option></select></label>
          <label className="checkbox-label"><input type="checkbox" checked={include} onChange={e=>setInclude(e.target.checked)}/>重新分析历史笔记</label>
          <button disabled={busy||running||!keyword.trim()} onClick={()=>void start(true)}>分析已保存笔记，不重新采集</button>
        </div><p>按所选排序获取目标数量，排除本关键词已分析的笔记，再生成报告；实际样本数量以报告为准。</p></details>
        {(!dataReady||!ai?.key_saved)&&<div className="research-connect">{!dataReady&&<button onClick={()=>openSettings('notes')}>先配置采集接口 <ArrowRight size={14}/></button>}{!ai?.key_saved&&<button onClick={()=>openSettings('ai')}>先配置 AI 接口 <ArrowRight size={14}/></button>}</div>}
      </>}
    </section>}
    {collectorBusy&&!current&&<p className="study-notice" role="status">后台任务执行中，完成后可开始研究。</p>}
    {(error||readError)&&<p className="creator-error" role="alert">{error||readError}</p>}
    {current&&!completed&&<section className={'research-progress '+(['error','cancelled','interrupted'].includes(current.status)?'has-error':'')}>
      <div className="research-progress-title"><div><strong>{statusNames[current.status]||current.status} · {current.keyword}</strong><p>{current.message}</p></div>
        {admin&&['queued','running'].includes(current.status)?<button className="small" onClick={()=>api('/xhs/cancel',{}).then(()=>notify('已请求停止')).catch(report)}>停止</button>:admin&&['error','cancelled','interrupted'].includes(current.status)?<button className="small" disabled={busy} onClick={()=>void retry()}>继续生成</button>:null}
      </div>
      <details className="research-task-details"><summary>任务详情</summary><p>目标 {current.target_count??'—'} 篇 · 采集 {current.collected} 篇 · 待分析 {current.analyzed} 篇 · 跳过 {current.skipped} 篇 · 已完成 {current.batch_done}/{current.batch_total} 批 · AI 请求 {current.ai_calls} 次</p><CollectionDetails collection={current.collection}/></details>
    </section>}
    {completed&&current&&<ReportContent key={current.id} report={current} onNote={setNote}/>}
    {items.length>0&&<details className="research-history" open={!completed||current?.analyzed===0}><summary><FileText size={16}/>历史报告 <span>{items.length}</span></summary><div>{items.map(item=><button className={item.id===selected?'selected':''} key={item.id} onClick={()=>{setSelected(item.id);setFormOpen(false);}}><span><strong>{item.keyword}</strong><small>{dateTime(item.created_at)} · 分析 {item.analyzed} 篇</small></span><span>{statusNames[item.status]||item.status}<ArrowRight size={14}/></span></button>)}</div></details>}
    {note&&<NoteDetail id={note} close={()=>setNote('')}/>}
  </div>;
}
