import { useEffect, useRef, useState } from 'react';
import type { ImgHTMLAttributes, MouseEventHandler, Ref } from 'react';
import { Download, ImageOff, ImagePlus, Search, Sparkles, Trash2 } from 'lucide-react';
import CourseJobBar from './CourseJobBar';
import { downloadPack, fileData, imageUrl, useCourse, working } from './courseStudio';
import type { CourseProps } from './courseStudio';
import { confirmAction } from './ConfirmDialog';
import { canExportNote, noteMedia, noteModes } from './productNoteHelpers';
import './course-studio.css';
const LIBRARY_PAGE_SIZE=9;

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
  const [libraryQuery,setLibraryQuery]=useState(''),[libraryPage,setLibraryPage]=useState(1);
  const imageRef=useRef<HTMLImageElement>(null),locked=s.busy||working(p)||!!p?.job&&['paused','unknown'].includes(p.job.status)||!props.admin;
  const note=p?.notes[noteIndex],currentMedia=p&&note?noteMedia(p,note):null;
  useEffect(()=>setNoteIndex(0),[p?.id]);
  useEffect(()=>setLibraryPage(1),[libraryQuery,s.projects.length]);
  useEffect(()=>setNoteIndex(index=>Math.min(index,Math.max(0,(p?.notes.length||1)-1))),[p?.notes.length]);
  useEffect(()=>{setSelected([...new Set([...(currentMedia?.pages||[]),...(note?.page_refs||[])])]);setMode(currentMedia?.mode||'classroom');setCorners([]);},[p?.id,noteIndex,p?.notes.length,currentMedia?.pages.join(','),currentMedia?.images.join(','),currentMedia?.mode,note?.page_refs.join(',')]);
  async function save(){if(!p)return null;return s.action('save',{keywords:p.keywords,...(p.notes.length?{notes:p.notes}:{})});}
  async function generate(){if(!p)return;if(p.notes.length&&!await confirmAction(`现有 ${p.notes.length} 篇稿件和配图将被替换。`,{title:'重新生成4篇笔记？',confirmLabel:'重新生成',tone:'warning'}))return;const next=s.dirty?await save():p;if(next)await s.action('start',{id:next.id,version:next.version,kind:'notes'});}
  async function compose(){if(!p||!note)return;const next=s.dirty?await save():p;if(next)await s.action('compose',{id:next.id,version:next.version,note_index:noteIndex,pages:selected,mode,corners});}
  async function upload(file:File){try{const data=await fileData(file);const next=s.dirty?await save():p;if(next){await s.action('upload',{id:next.id,version:next.version,kind:'background_id',data});setCorners([]);}}catch(e){s.setError((e as Error).message);}}
  async function exportNotes(indexes?:number[]){if(!p)return;const next=s.dirty?await save():p;if(!next)return;s.setError('');try{await downloadPack(next,'notes',indexes);}catch(e){s.setError((e as Error).message);}}
  async function deleteNote(){
    if(!p||!note||!await confirmAction(`第 ${noteIndex+1} 篇笔记将被永久删除。${s.dirty?'未保存修改也会丢失。':''}`,{title:`删除第 ${noteIndex+1} 篇笔记？`,confirmLabel:'删除笔记',tone:'danger'}))return;
    const next=await s.action('delete-note',{note_index:noteIndex});
    if(next){setNoteIndex(Math.max(0,Math.min(noteIndex,next.notes.length-1)));props.notify('笔记已删除');}
  }
  async function openProduct(){if(s.dirty&&!await confirmAction('当前笔记还有未保存修改，返回后这些修改会丢失。',{title:'返回商品？',confirmLabel:'放弃修改',tone:'danger'}))return;s.guard.release();props.onNext(p!.id);}
  const normalizedQuery=libraryQuery.trim().toLowerCase(),noteProjects=s.projects.filter(item=>(item.note_count||0)>0);
  const filteredProjects=noteProjects.filter(item=>[item.brief.title,item.brief.grade,item.brief.subject,...(item.note_titles||[])].join(' ').toLowerCase().includes(normalizedQuery));
  const libraryPageCount=Math.max(1,Math.ceil(filteredProjects.length/LIBRARY_PAGE_SIZE)),safeLibraryPage=Math.min(libraryPage,libraryPageCount),visibleProjects=filteredProjects.slice((safeLibraryPage-1)*LIBRARY_PAGE_SIZE,safeLibraryPage*LIBRARY_PAGE_SIZE);
  if(s.loading)return <section className="course-studio"><p>正在打开商品笔记…</p></section>;
  if(!p)return <section className="course-studio">
    <div className="cp-page-title"><h1>商品笔记</h1></div>{s.error&&<p role="alert" className="cp-error">{s.error}</p>}
    {!!noteProjects.length&&<div className="cp-library-toolbar"><h2 className="cp-section-title">笔记商品 <small>{filteredProjects.length}/{noteProjects.length} 个</small></h2><label className="cp-library-search"><Search size={16}/><input aria-label="搜索商品笔记" value={libraryQuery} onChange={event=>setLibraryQuery(event.target.value)} placeholder="搜索商品或笔记标题"/></label></div>}
    <div className="cp-project-grid">{visibleProjects.map((item,index)=>{const cover=item.pages.find(x=>x.image_id)?.image_id||item.master_id;return <article key={item.id} className="cp-project-card cp-note-library-card"><button className="cp-project-main" onClick={()=>props.onSelect(item.id)}>
      {cover&&<AssetImage id={cover} thumbnailWidth={480} alt={item.brief.title} loading={index<3?'eager':'lazy'} fetchPriority={index===0?'high':'auto'} width={480} height={270}/>}<span className="cp-project-copy"><small>关联商品</small><strong>{item.brief.title}</strong><span>{item.note_count} 篇笔记 · 查看</span></span>
    </button></article>;})}</div>
    {!noteProjects.length?<div className="cp-panel cp-empty"><ImagePlus size={36}/><h3>还没有商品笔记</h3><p>请从“制作商品”的商品卡创建。</p></div>:!filteredProjects.length?<div className="cp-panel cp-empty"><Search size={34}/><h3>没有找到相关笔记</h3><p>可以搜索商品名称或具体笔记标题。</p></div>:null}
    {libraryPageCount>1&&<nav className="cp-pagination" aria-label="商品笔记列表分页"><button disabled={safeLibraryPage===1} onClick={()=>setLibraryPage(page=>Math.max(1,page-1))}>上一页</button><span>第 {safeLibraryPage} / {libraryPageCount} 页</span><button disabled={safeLibraryPage===libraryPageCount} onClick={()=>setLibraryPage(page=>Math.min(libraryPageCount,page+1))}>下一页</button></nav>}
  </section>;
  return <section className="course-studio">
    <div className="cp-page-title"><div><h1>商品笔记</h1><p className="cp-linked-product">关联商品：{p.brief.title}</p></div><div className="cp-actions">
      <button disabled={s.busy} onClick={()=>void openProduct()}>查看商品</button>
      <button className="cp-primary" disabled={locked||!p.notes.length||!p.notes.every(n=>canExportNote(p,n))} onClick={()=>void exportNotes()}><Download size={16}/>全部导出</button>
    </div></div>
    <CourseJobBar project={p} disabled={s.busy} action={s.action}/>{s.error&&<p role="alert" className="cp-error">{s.error}</p>}
    <div className="cp-panel cp-note-generate">
      <div><h2>生成4篇笔记</h2></div>
      <label>笔记搜索词（长尾词）<textarea rows={2} value={p.keywords} maxLength={2000} disabled={locked} placeholder="例如：一年级家长会PPT、新生家长会课件（用逗号分隔）" onChange={e=>s.edit({...p,keywords:e.target.value})}/></label>
      <div><button className="cp-primary" disabled={locked||!p.keywords.trim()||!p.brief.grade||!p.brief.subject||!p.outline_confirmed||!p.master_confirmed} onClick={()=>void generate()}><Sparkles size={16}/>{p.notes.length?'重新生成4篇笔记':'生成4篇笔记'}</button></div>
    </div>
    {(!p.brief.grade||!p.brief.subject)&&<p className="cp-warning">先在商品制作的简报中补全年级 / 适用阶段和学科 / 品类。</p>}
    {!p.notes.length?<div className="cp-panel cp-empty"><ImagePlus size={38}/><p>生成后可逐篇编辑文案和配图。</p></div>:<>
      <div className="cp-note-tabs" role="tablist" aria-label="选择笔记">{p.notes.map((n,i)=><button key={i} role="tab" aria-selected={noteIndex===i} className={noteIndex===i?'chosen':''} onClick={()=>setNoteIndex(i)}>
        <b>第 {i+1} 篇</b><span>{n.search_intent||n.title}</span>{n.issues.length>0&&<i title="需要检查"/>}
      </button>)}</div>
      {note&&currentMedia&&<div className="cp-note-layout">
        <div className="cp-note-settings"><div className="cp-panel">
          <h2>第 {noteIndex+1} 篇的配图</h2>
          <div className="cp-display-modes">{noteModes.map(([key,label])=><button key={key} disabled={locked} aria-pressed={mode===key} className={mode===key?'chosen':''} onClick={()=>{setMode(key);setCorners([]);}}>
            {['classroom','laptop'].includes(key)?<img src={'/note-scenes/'+key+'.webp'} alt="" loading="lazy" decoding="async"/>:<ImagePlus size={22}/>}<span>{label}</span>
          </button>)}</div>
          <h3>选择配图（最多6张）</h3>
          <div className="cp-select-pages">{p.pages.filter(x=>x.image_id).map(x=>{const required=note.page_refs.includes(x.number),order=selected.indexOf(x.number)+1;return <button key={x.number} disabled={locked||required} aria-pressed={order>0} aria-label={`${x.title}，第${x.number}页${required?'，必选':''}${order>0?(order===1?'，首图':`，第${order}张`):''}`} title={required?'笔记内容需要保留这张商品页':undefined} className={order?'chosen':''} onClick={()=>setSelected(old=>old.includes(x.number)?old.filter(n=>n!==x.number):old.length<6?[...old,x.number]:old)}>
            <AssetImage id={x.image_id!} thumbnailWidth={320} alt={x.title} width={320} height={180}/><span>第{x.number}页{required?' · 必选':''}</span>{order>0&&<i>{order===1?'首':order}</i>}
          </button>;})}</div>
          {mode==='custom'&&<><label className="cp-upload"><ImagePlus size={17}/>上传空白屏幕场景<input type="file" hidden accept="image/png,image/jpeg,image/webp" disabled={locked} onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f);e.target.value='';}}/></label>
            {p.background_id&&<><p className="cp-disclosure">点击屏幕内侧：左上 → 右上 → 右下 → 左下（{corners.length}/4）</p><div className="cp-calibration" onClick={e=>{const rect=imageRef.current?.getBoundingClientRect();if(!locked&&rect&&corners.length<4)setCorners(old=>[...old,[(e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height]]);}}>
              <AssetImage imageRef={imageRef} id={p.background_id} alt="点击内屏四角完成换屏校准" loading="eager" fetchPriority="high"/>{corners.map(([x,y],i)=><span key={i} style={{left:x*100+'%',top:y*100+'%'}}>{i+1}</span>)}
            </div><button disabled={locked} onClick={()=>setCorners([])}>重选四点</button></>}
          </>}
          <button className="cp-primary" disabled={locked||!selected.length||(mode==='custom'&&(!p.background_id||corners.length!==4))} onClick={()=>void compose()}>应用到第 {noteIndex+1} 篇配图</button>
        </div></div>
        <div className="cp-note-work">
          <div className="cp-panel"><div className="cp-panel-title"><h2>第 {noteIndex+1} 篇 · 展示图片</h2><small>{currentMedia.images.length} 张</small></div>
            {currentMedia.images.length?<div className="cp-note-previews">{currentMedia.images.map((id,i)=><div key={id+':'+i}><AssetImage id={id} thumbnailWidth={480} alt={'第'+(noteIndex+1)+'篇展示图'+(i+1)} loading={i===0?'eager':'lazy'} fetchPriority={i===0?'high':'auto'} onClick={()=>setPreview(imageUrl(id))}/><small>{i===0?'首图':'图'+(i+1)}</small></div>)}</div>:<div className="cp-empty"><ImagePlus size={35}/><p>请为这一篇应用配图。</p></div>}
          </div>
          <div className="cp-panel"><div className="cp-panel-title"><h2>第 {noteIndex+1} 篇 · 笔记内容</h2>{s.dirty&&<small>未保存</small>}</div>
            <div className="cp-note-editor">
              <label>标题<input value={note.title} maxLength={100} disabled={locked} onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,title:e.target.value}:n)})}/></label>
              <label>正文<textarea rows={6} value={note.body} maxLength={3000} disabled={locked} onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,body:e.target.value}:n)})}/></label>
              <label>标签（空格分隔）<textarea rows={2} value={note.tags.join(' ')} disabled={locked} onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,tags:e.target.value.split(/\s+/).filter(Boolean)}:n)})}/></label>
              {note.issues.length>0&&<p className="cp-warning">需检查：{note.issues.join('；')}（保存后重新校验）</p>}
              <div className="cp-note-footer"><button className="cp-danger" disabled={locked} onClick={()=>void deleteNote()}><Trash2 size={15}/>删除第 {noteIndex+1} 篇</button><div className="cp-actions">{s.dirty&&<button className="cp-primary" disabled={locked} onClick={()=>void save()}>保存修改</button>}<button disabled={locked||!canExportNote(p,note)} onClick={()=>void exportNotes([noteIndex])}><Download size={15}/>导出本篇</button></div></div>
            </div>
          </div>
        </div>
      </div>}
    </>}
    {preview&&<div className="cp-lightbox" role="dialog" aria-label="展示图片大图" aria-modal="true" onClick={()=>setPreview('')}><button autoFocus onClick={()=>setPreview('')} onKeyDown={e=>{if(e.key==='Escape')setPreview('');}}>关闭</button><img src={preview} alt="展示图片" decoding="async" fetchPriority="high" onError={()=>setPreview('')}/></div>}
  </section>;
}
