import { useEffect, useRef, useState } from 'react';
import type { ImgHTMLAttributes, MouseEventHandler, Ref } from 'react';
import { ArrowLeft, ArrowRight, Check, Download, ImageOff, ImagePlus, Sparkles } from 'lucide-react';
import CourseJobBar from './CourseJobBar';
import { downloadPack, fileData, imageUrl, useCourse, working } from './courseStudio';
import type { CourseProps } from './courseStudio';
import { canExportNote, noteMedia, noteModes } from './productNoteHelpers';
import './course-studio.css';

function AssetImage({id,alt,thumbnailWidth,loading='lazy',fetchPriority='auto',imageRef,onClick,width,height}:{
  id:string;alt:string;thumbnailWidth?:320|480;loading?:ImgHTMLAttributes<HTMLImageElement>['loading'];fetchPriority?:ImgHTMLAttributes<HTMLImageElement>['fetchPriority'];imageRef?:Ref<HTMLImageElement>;onClick?:MouseEventHandler<HTMLImageElement>;width?:number;height?:number;
}){
  const [attempt,setAttempt]=useState(0),[failed,setFailed]=useState(false);
  useEffect(()=>{setAttempt(0);setFailed(false);},[id,thumbnailWidth]);
  const base=imageUrl(id,thumbnailWidth),src=attempt?base+(base.includes('?')?'&':'?')+'retry='+attempt:base;
  if(failed)return <span className="cp-image-fallback" role="img" aria-label={alt+'加载失败'}><ImageOff size={22}/><small>图片加载失败</small></span>;
  return <img ref={imageRef} src={src} alt={alt} loading={loading} decoding="async" fetchPriority={fetchPriority} width={width} height={height} onClick={onClick} onError={()=>attempt<1?setAttempt(1):setFailed(true)}/>;
}

export default function ProductNotes(props:CourseProps){
  const s=useCourse(props.initialProductId,props.report),p=s.project;
  const [selected,setSelected]=useState<number[]>([]),[mode,setMode]=useState('classroom'),[noteIndex,setNoteIndex]=useState(0),[corners,setCorners]=useState<number[][]>([]),[preview,setPreview]=useState('');
  const imageRef=useRef<HTMLImageElement>(null),locked=s.busy||working(p)||!!p?.job&&['paused','unknown'].includes(p.job.status)||!props.admin;
  const note=p?.notes[noteIndex],currentMedia=p&&note?noteMedia(p,note):null;
  useEffect(()=>setNoteIndex(0),[p?.id,p?.notes.length]);
  useEffect(()=>{setSelected([...new Set([...(currentMedia?.pages||[]),...(note?.page_refs||[])])]);setMode(currentMedia?.mode||'classroom');setCorners([]);},[p?.id,noteIndex,p?.notes.length,currentMedia?.pages.join(','),currentMedia?.images.join(','),currentMedia?.mode,note?.page_refs.join(',')]);
  async function save(){if(!p)return null;return s.action('save',{keywords:p.keywords,...(p.notes.length?{notes:p.notes}:{})});}
  async function generate(){if(!p)return;if(p.notes.length&&!confirm('将替换现有'+p.notes.length+'篇稿件及配图，重新生成4篇，确定？'))return;const next=s.dirty?await save():p;if(next)await s.action('start',{id:next.id,version:next.version,kind:'notes'});}
  async function compose(){if(!p||!note)return;const next=s.dirty?await save():p;if(next)await s.action('compose',{id:next.id,version:next.version,note_index:noteIndex,pages:selected,mode,corners});}
  async function upload(file:File){try{const data=await fileData(file);const next=s.dirty?await save():p;if(next){await s.action('upload',{id:next.id,version:next.version,kind:'background_id',data});setCorners([]);}}catch(e){s.setError((e as Error).message);}}
  async function exportNotes(indexes?:number[]){if(!p)return;const next=s.dirty?await save():p;if(!next)return;s.setError('');try{await downloadPack(next,'notes',indexes);}catch(e){s.setError((e as Error).message);}}
  if(s.loading)return <section className="course-studio"><p>正在打开商品笔记…</p></section>;
  if(!p)return <section className="course-studio">
    <div className="cp-page-title"><h1>商品笔记</h1></div>{s.error&&<p role="alert" className="cp-error">{s.error}</p>}
    <div className="cp-notes-intro"><h2>先选一件实际制作的商品</h2><p>一件商品，4篇不同搜索角度，各有独立配图。</p></div>
    <div className="cp-project-grid">{s.projects.filter(item=>item.pages.some(x=>x.image_id)).map((item,index)=><button key={item.id} className="cp-project" onClick={()=>props.onSelect(item.id)}><AssetImage id={item.pages.find(x=>x.image_id)!.image_id!} thumbnailWidth={480} alt={item.brief.title} loading={index<3?'eager':'lazy'} fetchPriority={index===0?'high':'auto'} width={480} height={270}/><div><strong>{item.brief.title}</strong><p>{item.pages.filter(x=>x.image_id).length} 张商品页</p><span>做这件商品的笔记<ArrowRight size={14}/></span></div></button>)}</div>
    {!s.projects.some(item=>item.pages.some(x=>x.image_id))&&<div className="cp-empty"><Sparkles size={36}/><h3>还没有完成的商品页面</h3><button className="cp-primary" onClick={()=>props.onNext('')}>先去制作商品<ArrowRight size={16}/></button></div>}
  </section>;
  return <section className="course-studio">
    <div className="cp-page-title"><div><button className="cp-back" onClick={()=>{if(!s.dirty||confirm('尚有未保存修改，确定返回？')){s.guard.release();props.onSelect('');}}}><ArrowLeft size={14}/>换一件商品</button><h1>{p.brief.title}<small>商品笔记</small></h1></div><div className="cp-actions">
      <button disabled={s.busy} onClick={()=>{if(!s.dirty||confirm('尚有未保存修改，确定返回制作？')){s.guard.release();props.onNext(p.id);}}}>返回商品制作</button>
      <button className="cp-primary" disabled={locked||!p.notes.length||!p.notes.every(n=>canExportNote(p,n))} onClick={()=>void exportNotes()}><Download size={16}/>全部导出</button>
    </div></div>
    <CourseJobBar project={p} disabled={s.busy} action={s.action}/>{s.error&&<p role="alert" className="cp-error">{s.error}</p>}
    {p.notes.length>4&&<p className="cp-warning">已保留原有 {p.notes.length} 篇，重新生成将替换为4篇。</p>}
    <div className="cp-panel cp-note-generate">
      <div><h2>生成笔记</h2></div>
      <label>想覆盖的搜索词<textarea rows={2} value={p.keywords} maxLength={2000} disabled={locked} placeholder="例如：一年级家长会PPT、新生家长会课件。未验证的词只作为拟覆盖词。" onChange={e=>s.edit({...p,keywords:e.target.value})}/></label>
      <div><button className="cp-primary" disabled={locked||!p.keywords.trim()||!p.brief.grade||!p.brief.subject||!p.outline_confirmed||!p.master_confirmed} onClick={()=>void generate()}><Sparkles size={16}/>{p.notes.length?'重新生成4篇图文':'生成4篇图文'}</button><small>文字 AI 按服务商计费；配图本地合成。</small></div>
    </div>
    {(!p.brief.grade||!p.brief.subject)&&<p className="cp-warning">先在商品制作的简报中补全年级 / 适用阶段和学科 / 品类。</p>}
    {!p.notes.length?<div className="cp-panel cp-empty"><ImagePlus size={38}/><p>生成后可逐篇编辑文案和配图。</p></div>:<>
      <div className="cp-note-cards" aria-label="独立笔记与配图">{p.notes.map((n,i)=>{const media=noteMedia(p,n);return <button key={i} aria-pressed={noteIndex===i} className={'cp-note-card'+(noteIndex===i?' chosen':'')} onClick={()=>setNoteIndex(i)}>
        {media.images[0]?<AssetImage id={media.images[0]} thumbnailWidth={480} alt={'第'+(i+1)+'篇首图'} loading={noteIndex===i?'eager':'lazy'} fetchPriority={noteIndex===i?'high':'auto'} width={480} height={300}/>:<div className="cp-note-card-empty"><ImagePlus size={25}/></div>}
        <div><small>第 {i+1} 篇 · {noteModes.find(([key])=>key===media.mode)?.[1]||'待配图'}</small><strong>{n.search_intent||n.title}</strong><span>商品第 {media.pages.join('、')||'—'} 页 · {media.images.length} 张图</span></div>
      </button>;})}</div>
      {note&&currentMedia&&<div className="cp-note-layout">
        <div className="cp-note-settings"><div className="cp-panel">
          <h2>第 {noteIndex+1} 篇的配图</h2><p className="cp-disclosure">{note.search_intent} · 只修改这一篇。</p>
          <div className="cp-display-modes">{noteModes.map(([key,label])=><button key={key} disabled={locked} className={mode===key?'chosen':''} onClick={()=>{setMode(key);setCorners([]);}}>
            {['classroom','laptop'].includes(key)?<img src={'/note-scenes/'+key+'.webp'} alt="" loading="lazy" decoding="async"/>:<ImagePlus size={22}/>}<span>{label}</span>
          </button>)}</div>
          <h3>用哪些商品页？</h3><p className="cp-disclosure">文案依据页必选，最多6页；列表第一项是首图。</p>
          <div className="cp-select-pages">{p.pages.filter(x=>x.image_id).map(x=>{const required=note.page_refs.includes(x.number);return <button key={x.number} disabled={locked||required} title={required?'本篇文案依据，保留在配图中':undefined} className={selected.includes(x.number)?'chosen':''} onClick={()=>setSelected(old=>old.includes(x.number)?old.filter(n=>n!==x.number):old.length<6?[...old,x.number]:old)}>
            <AssetImage id={x.image_id!} thumbnailWidth={320} alt={x.title} width={320} height={180}/><span>第{x.number}页{required?' · 文案依据':''}</span>{selected.includes(x.number)&&<i><Check size={13}/></i>}
          </button>;})}</div>
          <div className="cp-note-order">{selected.map((number,i)=><div key={number}><span>{i===0?'首图':'图'+(i+1)} · 商品第 {number} 页</span>{i>0&&<button disabled={locked} onClick={()=>setSelected([number,...selected.filter(n=>n!==number)])}>设为首图</button>}</div>)}</div>
          {mode==='custom'&&<><label className="cp-upload"><ImagePlus size={17}/>上传空白屏幕场景<input type="file" hidden accept="image/png,image/jpeg,image/webp" disabled={locked} onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f);e.target.value='';}}/></label>
            {p.background_id&&<><p className="cp-disclosure">点击屏幕内侧：左上 → 右上 → 右下 → 左下（{corners.length}/4）</p><div className="cp-calibration" onClick={e=>{const rect=imageRef.current?.getBoundingClientRect();if(!locked&&rect&&corners.length<4)setCorners(old=>[...old,[(e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height]]);}}>
              <AssetImage imageRef={imageRef} id={p.background_id} alt="点击内屏四角完成换屏校准" loading="eager" fetchPriority="high"/>{corners.map(([x,y],i)=><span key={i} style={{left:x*100+'%',top:y*100+'%'}}>{i+1}</span>)}
            </div><button disabled={locked} onClick={()=>setCorners([])}>重选四点</button></>}
          </>}
          <button className="cp-primary" disabled={locked||!selected.length||(mode==='custom'&&(!p.background_id||corners.length!==4))} onClick={()=>void compose()}>应用到第 {noteIndex+1} 篇配图</button>
          <small className="cp-muted">保留真实商品内容，本地合成，不调用生图接口。拼图会将所选页合为一张。</small>
        </div></div>
        <div className="cp-note-work">
          <div className="cp-panel"><div className="cp-panel-title"><h2>第 {noteIndex+1} 篇 · 展示图片</h2><small>{currentMedia.images.length} 张</small></div>
            {currentMedia.images.length?<div className="cp-note-previews">{currentMedia.images.map((id,i)=><div key={id+':'+i}><AssetImage id={id} alt={'第'+(noteIndex+1)+'篇展示图'+(i+1)} loading={i===0?'eager':'lazy'} fetchPriority={i===0?'high':'auto'} onClick={()=>setPreview(imageUrl(id))}/><small>{i===0?'首图':'图'+(i+1)}</small></div>)}</div>:<div className="cp-empty"><ImagePlus size={35}/><p>请为这一篇应用配图。</p></div>}
          </div>
          <div className="cp-panel"><div className="cp-panel-title"><h2>第 {noteIndex+1} 篇 · 笔记内容</h2>{s.dirty&&<small>未保存</small>}</div>
            <div className="cp-note-editor">
              <label>标题<input value={note.title} maxLength={100} disabled={locked} onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,title:e.target.value}:n)})}/></label>
              <label>正文<textarea rows={6} value={note.body} maxLength={3000} disabled={locked} onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,body:e.target.value}:n)})}/></label>
              <label>标签（空格分隔）<textarea rows={2} value={note.tags.join(' ')} disabled={locked} onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,tags:e.target.value.split(/\s+/).filter(Boolean)}:n)})}/></label>
              <span className="cp-muted">内容依据：第 {note.page_refs.join('、')} 页</span>{note.issues.length>0&&<p className="cp-warning">需检查：{note.issues.join('；')}（保存后重新校验）</p>}
              <div className="cp-actions"><button disabled={locked} onClick={()=>void save()}>保存</button><button disabled={locked||!canExportNote(p,note)} onClick={()=>void exportNotes([noteIndex])}><Download size={15}/>导出本篇</button></div>
            </div>
          </div>
        </div>
      </div>}
    </>}
    {preview&&<div className="cp-lightbox" role="dialog" aria-label="展示图片大图" aria-modal="true" onClick={()=>setPreview('')}><button autoFocus onClick={()=>setPreview('')} onKeyDown={e=>{if(e.key==='Escape')setPreview('');}}>关闭</button><img src={preview} alt="展示图片" decoding="async" fetchPriority="high" onError={()=>setPreview('')}/></div>}
  </section>;
}
