import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Download, FileText, Layers, Sparkles, Upload } from 'lucide-react';
import type { CourseProject } from './courseStudio';
import './outline-workspace.css';

type Props={
  project:CourseProject;disabled:boolean;importText:string;
  onImportText:(value:string)=>void;onBrief:(brief:CourseProject['brief'])=>void;
  onEdit:(index:number,key:string,value:string)=>void;onReference:(file:File)=>void;
  onImportFile:(file:File)=>void;onImport:()=>void;onTemplate:()=>void;
  onGenerate:()=>void;onConfirm:()=>void;
};

export default function OutlineWorkspace({project:p,disabled,importText,onImportText,onBrief,onEdit,onReference,onImportFile,onImport,onTemplate,onGenerate,onConfirm}:Props){
  const [source,setSource]=useState<'generate'|'import'>('generate'),[selected,setSelected]=useState(0);
  const directory=useRef<HTMLElement>(null);
  const index=Math.min(selected,Math.max(0,p.pages.length-1)),page=p.pages[index];
  const complete=p.pages.length>0&&p.pages.every(item=>item.title.trim()&&item.body.trim());
  const classMeeting=p.production_template==='class_meeting';
  useEffect(()=>{
    const nav=directory.current,item=nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if(nav&&item)nav.scrollTo({top:item.offsetTop-(nav.clientHeight-item.offsetHeight)/2,left:item.offsetLeft-(nav.clientWidth-item.offsetWidth)/2});
  },[index,p.pages.length]);
  return <div className="cp-outline-workspace">
    <section className="cp-panel cp-outline-brief">
      <h2>制作要求</h2>
      <label>商品主题<input value={p.brief.title} maxLength={500} disabled={disabled} placeholder={classMeeting?'例如：圣诞节里的分享与感谢':'例如：小学一年级第一次家长会'} onChange={e=>onBrief({...p.brief,title:e.target.value})}/></label>
      <div className="cp-form-grid">{([['audience','给谁用','小学班主任'],['grade','年级 / 阶段','一年级'],['subject','学科 / 品类','班级管理'],['scenario','使用场景','新生家长会']] as const).map(([key,label,hint])=><label key={key}>{classMeeting&&key==='grade'?'适用年级（必填）':label}<input value={p.brief[key]} maxLength={500} required={classMeeting&&key==='grade'} disabled={disabled} placeholder={hint} onChange={e=>onBrief({...p.brief,[key]:e.target.value})}/></label>)}</div>
      <div className="cp-outline-source" role="group" aria-label="页纲来源">
        <button aria-pressed={source==='generate'} onClick={()=>setSource('generate')}><Sparkles size={15}/>AI 生成</button>
        <button aria-pressed={source==='import'} onClick={()=>setSource('import')}><FileText size={15}/>导入页纲</button>
      </div>
      {source==='generate'?<div className="cp-outline-source-body">
        <label className="cp-outline-count">预计页数<input type="number" min={1} max={40} value={p.brief.page_count} disabled={disabled} onChange={e=>onBrief({...p.brief,page_count:Number(e.target.value)})}/></label>
        <div className="cp-reference-field">
          <div className="cp-reference-heading"><label htmlFor="outline-reference">参考内容与制作要求</label><label className="cp-upload" role="button" tabIndex={disabled?-1:0} aria-disabled={disabled} onKeyDown={e=>{if(!disabled&&['Enter',' '].includes(e.key)){e.preventDefault();e.currentTarget.querySelector('input')?.click();}}}><Upload size={14}/>上传资料<input hidden type="file" accept=".pdf,.docx,.pptx,.txt,.md" disabled={disabled} onChange={e=>{const file=e.target.files?.[0];if(file)onReference(file);e.target.value='';}}/></label></div>
          <textarea id="outline-reference" aria-describedby="outline-reference-formats" rows={5} value={p.brief.reference_text} maxLength={16000} disabled={disabled} placeholder="粘贴教材、知识点，或填写制作要求（选填）" onChange={e=>onBrief({...p.brief,reference_text:e.target.value})}/>
          <small id="outline-reference-formats">PDF / Word / PPT / TXT / MD · 扫描件需先 OCR</small>
        </div>
        <button className="cp-primary cp-outline-submit" disabled={disabled||!p.brief.title.trim()||!p.brief.audience.trim()||(classMeeting&&!p.brief.grade.trim())} onClick={onGenerate}><Sparkles size={16}/>{p.pages.length?'重新生成页纲':'生成页纲'}</button>
      </div>:<div className="cp-outline-source-body">
        <div className="cp-import-heading"><span>Markdown 页纲</span><button disabled={disabled} onClick={onTemplate}><Download size={14}/>格式模板</button></div>
        <textarea aria-label="粘贴 Markdown 页纲" rows={8} value={importText} maxLength={200000} disabled={disabled} onChange={e=>onImportText(e.target.value)} placeholder={'# 第1页｜封面标题\n这一页的文字\n\n# 第2页｜页面标题\n这一页的要点'}/>
        <small className="cp-import-hint">每个标题对应一页，支持 .md / .txt</small>
        <div className="cp-import-actions"><label className="cp-upload" role="button" tabIndex={disabled?-1:0} aria-disabled={disabled} onKeyDown={e=>{if(!disabled&&['Enter',' '].includes(e.key)){e.preventDefault();e.currentTarget.querySelector('input')?.click();}}}><Upload size={15}/>选择文件<input hidden type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" disabled={disabled} onChange={e=>{const file=e.target.files?.[0];if(file)onImportFile(file);e.target.value='';}}/></label><button className="cp-primary" disabled={disabled||!importText.trim()} onClick={onImport}>导入页纲</button></div>
      </div>}
    </section>
    <section className="cp-panel cp-outline-review" aria-label="逐页页纲编辑">
      <header className="cp-outline-review-header"><h2>逐页页纲 <small>{p.pages.length} 页</small></h2>{page&&<div className="cp-outline-pager"><button aria-label="上一页页纲" disabled={index===0} onClick={()=>setSelected(index-1)}><ChevronLeft size={16}/></button><span>{index+1} / {p.pages.length}</span><button aria-label="下一页页纲" disabled={index===p.pages.length-1} onClick={()=>setSelected(index+1)}><ChevronRight size={16}/></button></div>}</header>
      {!page?<div className="cp-empty cp-outline-empty"><Layers size={34}/><h3>还没有页纲</h3><p>生成或导入后，在这里逐页编辑。</p></div>:<div className="cp-outline-editor"><div className="cp-outline-editor-inner">
        <nav ref={directory} className="cp-outline-directory" aria-label="页纲目录">{p.pages.map((item,i)=><button key={i} aria-label={`第${i+1}页：${item.title||'未命名'}`} aria-current={i===index?'page':undefined} onClick={()=>setSelected(i)}><span>{String(i+1).padStart(2,'0')}</span><strong>{item.title||'未命名'}</strong></button>)}</nav>
        <div className="cp-outline-detail"><div className="cp-outline-detail-heading"><span>第 {index+1} 页</span><small>{page.body.length} / 1800 字</small></div><label>页面标题<input aria-label={`第${index+1}页标题`} value={page.title} maxLength={120} disabled={disabled} onChange={e=>onEdit(index,'title',e.target.value)}/></label><label className="cp-outline-body">页面文字<textarea aria-label={`第${index+1}页文字`} value={page.body} maxLength={1800} disabled={disabled} onChange={e=>onEdit(index,'body',e.target.value)}/></label></div>
      </div></div>}
      <footer className="cp-outline-review-footer"><small>{p.pages.length?`共 ${p.pages.length} 页`:'等待页纲'}</small><button className="cp-primary" disabled={disabled||!complete||(classMeeting&&!p.brief.grade.trim())} onClick={onConfirm}>确认页纲，下一步<ArrowRight size={15}/></button></footer>
    </section>
  </div>;
}
