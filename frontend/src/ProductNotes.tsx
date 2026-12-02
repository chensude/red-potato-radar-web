import { useEffect, useRef, useState } from 'react';
import type { ImgHTMLAttributes, MouseEventHandler, Ref } from 'react';
import { ArrowLeft, ArrowRight, Check, Download, ImageOff, ImagePlus, Layers3, LockKeyhole, Monitor, Search, Settings2, Sparkles, Trash2, Upload } from 'lucide-react';
import CourseJobBar from './CourseJobBar';
import { api, isAbortError } from './api';
import { Modal } from './components';
import { downloadPack, fileData, imageUrl, useCourse, working } from './courseStudio';
import type { CourseProject, CourseProps, CourseScene } from './courseStudio';
import { confirmAction } from './ConfirmDialog';
import { usePublishingGuard } from './usePublishingGuard';
import { canExportNote, MAX_NOTE_PAGES, noteMedia, noteMediaNeedsRefresh, noteModes, notePageImage, notePageMatches, selectedNotePages, toggleNotePage } from './productNoteHelpers';
import './course-studio.css';
import './product-note-editor.css';

const LIBRARY_PAGE_SIZE=9;
const PAGE_PICKER_SIZE=9;
const MAX_PDF_BYTES=20*1024*1024;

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
  const [selected,setSelected]=useState<number[]>([]),[mode,setMode]=useState('classroom'),[noteIndex,setNoteIndex]=useState(0);
  const [corners,setCorners]=useState<number[][]>([]),[backgroundId,setBackgroundId]=useState(''),[sceneId,setSceneId]=useState('');
  const [scenes,setScenes]=useState<CourseScene[]>([]),[sceneError,setSceneError]=useState(''),[sceneRetry,setSceneRetry]=useState(0);
  const [scenePicker,setScenePicker]=useState(false),[sceneFamily,setSceneFamily]=useState('classroom');
  const [imageDirty,setImageDirty]=useState(false),[preview,setPreview]=useState(''),[calibrationOpen,setCalibrationOpen]=useState(false);
  const [syncing,setSyncing]=useState(false);
  const syncingRef=useRef(false);
  const [pickerOpen,setPickerOpen]=useState(false),[pickerPages,setPickerPages]=useState<number[]>([]),[pickerQuery,setPickerQuery]=useState(''),[pickerPage,setPickerPage]=useState(1);
  const [replacementPage,setReplacementPage]=useState<number>();
  const [generationOpen,setGenerationOpen]=useState(false),[generationKeywords,setGenerationKeywords]=useState('');
  const [coverDraft,setCoverDraft]=useState<{reference_id:string;title:string;subtitle:string;noteIndex:number}>();
  const [aiOpen,setAiOpen]=useState(false),[aiMode,setAiMode]=useState<'classroom'|'laptop'>('classroom'),[aiPrompt,setAiPrompt]=useState(''),[aiAccepted,setAiAccepted]=useState(false);
  const [libraryQuery,setLibraryQuery]=useState(''),[libraryPage,setLibraryPage]=useState(1);
  const [importing,setImporting]=useState(false),[deletingPdf,setDeletingPdf]=useState('');
  const pdfInput=useRef<HTMLInputElement>(null);
  const imageRef=useRef<HTMLImageElement>(null),backgroundSeen=useRef('');
  const locked=syncing||s.busy||working(p)||!!p?.job&&['paused','unknown'].includes(p.job.status)||!props.admin;
  const note=p?.notes[noteIndex],currentMedia=p&&note?noteMedia(p,note):null;
  const firstPage=p?.pages[0]?.number;
  usePublishingGuard(imageDirty,s.busy||syncing,'配图调整还未应用，确定离开？');
  const importGuard=usePublishingGuard(false,importing,'');

  useEffect(()=>{setNoteIndex(0);setGenerationOpen(false);setAiOpen(false);setPickerOpen(false);setScenePicker(false);setCalibrationOpen(false);},[p?.id]);
  useEffect(()=>setLibraryPage(1),[libraryQuery,s.projects.length]);
  useEffect(()=>setPickerPage(1),[pickerQuery]);
  useEffect(()=>setNoteIndex(index=>Math.min(index,Math.max(0,(p?.notes.length||1)-1))),[p?.notes.length]);
  useEffect(()=>{
    if(!p)return;
    const controller=new AbortController();setSceneError('');
    void api<{scenes:CourseScene[]}>('/production/scenes',undefined,{signal:controller.signal}).then(result=>setScenes(result.scenes)).catch(error=>{if(!isAbortError(error))setSceneError('背景暂未加载');});
    return()=>controller.abort();
  },[p?.id,sceneRetry]);
  useEffect(()=>{
    setSelected(selectedNotePages(currentMedia?.pages||[],note?.page_refs||[],p?.pages.filter(page=>page.image_id).map(page=>page.number)||[],firstPage));
    // Legacy direct-image exports remain intact; new edits use a visible format.
    setMode(currentMedia?.mode==='direct'?'classroom':currentMedia?.mode||'classroom');
    setSceneId(currentMedia?.sceneId||'');setBackgroundId(currentMedia?.backgroundId||'');setCorners(currentMedia?.corners||[]);setImageDirty(false);
    setPickerOpen(false);setCalibrationOpen(false);backgroundSeen.current=note?.background?.asset_id||'';
  },[p?.id,noteIndex,p?.notes.length,firstPage,currentMedia?.pages.join(','),currentMedia?.images.join(','),currentMedia?.mode,currentMedia?.sceneId,currentMedia?.backgroundId,JSON.stringify(currentMedia?.corners),note?.page_refs.join(',')]);
  useEffect(()=>{
    if(!['classroom','laptop'].includes(mode)||scenes.some(scene=>scene.id===sceneId&&scene.mode===mode))return;
    const choices=scenes.filter(scene=>scene.mode===mode);
    if(choices.length)setSceneId(choices[Math.floor(Math.random()*choices.length)].id);
  },[mode,sceneId,scenes]);
  useEffect(()=>{
    const next=note?.background;
    if(!next||next.asset_id===backgroundSeen.current)return;
    backgroundSeen.current=next.asset_id;setMode('ai');setBackgroundId(next.asset_id);setCorners(next.corners||[]);setImageDirty(true);
    if(next.corners?.length!==4)setCalibrationOpen(true);
  },[note?.background?.asset_id]);

  async function save(keywords=p?.keywords){if(!p)return null;return s.action('save',{keywords,...(p.notes.length?{notes:p.notes}:{})});}
  async function importPdf(file:File){
    if(importing||!props.admin)return;
    if(!/\.pdf$/i.test(file.name)||!file.size){s.setError('请选择有效的 PDF 文件');return;}
    if(file.size>MAX_PDF_BYTES){s.setError('PDF 最大20MB');return;}
    setImporting(true);s.setError('');
    try{
      const imported=await api<CourseProject>('/production/import-note-pdf?name='+encodeURIComponent(file.name),
        new Blob([file],{type:'application/pdf'}),{timeoutMs:180_000});
      importGuard.release();
      props.onSelect(imported.id);
    }catch(error){
      s.setError((error as Error).message);
    }finally{setImporting(false);}
  }
  async function deletePdf(item:CourseProject){
    if(deletingPdf||!await confirmAction('这份导入课件及其笔记将一起删除。',{title:'删除导入的 PDF 项目？',confirmLabel:'删除',tone:'danger'}))return;
    setDeletingPdf(item.id);s.setError('');
    try{
      await api('/production/delete-project',{id:item.id,version:item.version});
      s.setProjects(projects=>projects.filter(project=>project.id!==item.id));
    }catch(error){s.setError((error as Error).message);}
    finally{setDeletingPdf('');}
  }
  async function withFinishedPages(project:NonNullable<typeof p>,action:(project:NonNullable<typeof p>)=>Promise<void>,numbers?:number[]){
    if(syncingRef.current)return;
    syncingRef.current=true;setSyncing(true);s.setError('');
    try{
      let current=project;
      if(props.draftScope&&!project.note_pdf_source){
        const {finishedNotePages}=await import('./finished-note-pages');
        const updates=await finishedNotePages(current,props.draftScope,numbers);
        for(const page of updates){
          const updated=await s.action('note-pages',{id:current.id,version:current.version,pages:[page]});
          if(!updated)return;
          current=updated;
        }
      }
      await action(current);
    }catch(e){s.setError((e as Error).message);}
    finally{syncingRef.current=false;setSyncing(false);}
  }
  async function generate(){
    if(!p||locked||!generationReady)return;
    if(p.notes.length&&!await confirmAction(`现有 ${p.notes.length} 篇稿件和配图将被替换。`,{title:'重新生成5篇笔记？',confirmLabel:'重新生成',tone:'warning'}))return;
    const keywords=generationKeywords.trim()||p.brief.title,next=s.dirty||keywords!==p.keywords?await save(keywords):p;
    if(next)await withFinishedPages(next,async current=>{
      const result=await s.action('start',{id:current.id,version:current.version,kind:'notes',format:2});
      if(result){setGenerationOpen(false);setImageDirty(false);}
    });
  }
  function openGeneration(){setGenerationKeywords(p?.keywords||p?.brief.title||'');setGenerationOpen(true);}
  async function compose(){
    if(!p||!note||locked)return;
    const next=s.dirty?await save():p;
    if(next)await withFinishedPages(next,async current=>{
      const result=await s.action('compose',{id:current.id,version:current.version,format:2,note_index:noteIndex,pages:selected,mode,corners,...(['classroom','laptop'].includes(mode)?{scene_id:sceneId}:{}),...(['ai','custom'].includes(mode)?{background_id:backgroundId||p.background_id}:{})});
      if(result)setImageDirty(false);
    },[...selected,...(firstPage===undefined?[]:[firstPage])]);
  }
  async function openCover(){
    if(!p||locked||firstPage===undefined)return;
    const next=s.dirty?await save():p;
    if(next)await withFinishedPages(next,async current=>{
      const cover=await api<{reference_id:string;title:string;subtitle:string}>(`/production/note-cover-prompt?id=${current.id}&note_index=${noteIndex}`);
      setCoverDraft({...cover,noteIndex});
    },[firstPage]);
  }
  async function generateCover(){
    if(!p||locked||!coverDraft?.title.trim())return;
    const result=await s.action('start',{id:p.id,version:p.version,kind:'note_cover',note_index:coverDraft.noteIndex,cover_title:coverDraft.title.trim(),
      cover_subtitle:coverDraft.subtitle.trim(),confirm_cost:true});
    if(result)setCoverDraft(undefined);
  }
  async function upload(file:File){
    try{const data=await fileData(file);const next=s.dirty?await save():p;if(next){const result=await s.action('upload',{id:next.id,version:next.version,kind:'background_id',data});if(result){setBackgroundId(result.background_id||'');setCorners([]);setMode('custom');setImageDirty(true);setCalibrationOpen(true);}}}catch(e){s.setError((e as Error).message);}
  }
  async function generateBackground(){
    if(!p||!note||locked||!aiAccepted)return;
    const next=s.dirty?await save():p;
    if(next){const result=await s.action('start',{id:next.id,version:next.version,kind:'note_background',note_index:noteIndex,scene_mode:aiMode,prompt:aiPrompt.trim(),confirm_cost:true});if(result)setAiOpen(false);}
  }
  async function exportNotes(indexes?:number[]){
    if(!p||locked)return;
    const next=s.dirty?await save():p;
    if(!next)return;
    const numbers=(indexes??next.notes.map((_,i)=>i)).flatMap(i=>noteMedia(next,next.notes[i]).pages);
    if(firstPage!==undefined)numbers.push(firstPage);
    await withFinishedPages(next,async current=>{
      const stale=(indexes??current.notes.map((_,i)=>i)).filter(i=>noteMediaNeedsRefresh(current,current.notes[i]));
      const updated=stale.length?await s.action('refresh-note-media',{id:current.id,version:current.version,indexes:stale}):current;
      if(updated)await downloadPack(updated,'notes',indexes);
    },numbers);
  }
  async function deleteNote(){
    if(!p||!note||!await confirmAction(`第 ${noteIndex+1} 篇笔记将被永久删除。${s.dirty?'未保存修改也会丢失。':''}`,{title:`删除第 ${noteIndex+1} 篇笔记？`,confirmLabel:'删除笔记',tone:'danger'}))return;
    const next=await s.action('delete-note',{note_index:noteIndex});
    if(next){setImageDirty(false);setNoteIndex(Math.max(0,Math.min(noteIndex,next.notes.length-1)));props.notify('笔记已删除');}
  }
  async function selectNote(index:number){
    if(index===noteIndex)return;
    if(imageDirty&&!await confirmAction('当前配图调整还未应用。',{title:'切换笔记？',confirmLabel:'放弃配图调整',tone:'warning'}))return;
    setNoteIndex(index);
  }
  function chooseMode(next:string){
    setMode(next);setImageDirty(true);
    if(next==='custom'){
      const savedCustom=currentMedia?.mode==='custom'?currentMedia.backgroundId:'';
      setBackgroundId(savedCustom||p?.background_id||'');
      setCorners(savedCustom?currentMedia?.corners||[]:[]);
    }
  }
  function openPages(){setPickerPages([...selected]);setReplacementPage(undefined);setPickerQuery('');setPickerPage(1);setPickerOpen(true);}
  function pickPage(number:number){
    if(number===firstPage)return;
    if(replacementPage!==undefined&&pickerPages.includes(number)){
      replacePage(number);
      return;
    }
    if(pickerPages.length>=MAX_NOTE_PAGES&&!pickerPages.includes(number)){
      setReplacementPage(replacementPage===number?undefined:number);
      return;
    }
    setPickerPages(old=>toggleNotePage(old,number,firstPage));
  }
  function replacePage(number:number){
    if(replacementPage===undefined||number===firstPage)return;
    setPickerPages(old=>old.map(page=>page===number?replacementPage:page));
    setReplacementPage(undefined);
  }
  function applyPages(){setSelected([...pickerPages]);setImageDirty(true);setPickerOpen(false);}
  function movePage(index:number,offset:number){setSelected(pages=>{const next=[...pages];[next[index],next[index+offset]]=[next[index+offset],next[index]];return next;});setImageDirty(true);}
  function chooseScene(scene:CourseScene){setMode(scene.mode);setSceneId(scene.id);setImageDirty(true);setScenePicker(false);}
  function updateCorner(index:number,axis:number,value:string){
    const normalized=Math.min(1,Math.max(0,Number(value)/100)),defaults=[[.15,.15],[.85,.15],[.85,.85],[.15,.85]];
    setCorners(previous=>Array.from({length:4},(_,i)=>[0,1].map(j=>i===index&&j===axis?normalized:previous[i]?.[j]??defaults[i][j])));setImageDirty(true);
  }

  const normalizedQuery=libraryQuery.trim().toLowerCase(),noteProjects=s.projects.filter(item=>item.note_pdf_source||(item.note_count||0)>0);
  const filteredProjects=noteProjects.filter(item=>[item.brief.title,item.brief.grade,item.brief.subject,...(item.note_titles||[])].join(' ').toLowerCase().includes(normalizedQuery));
  const libraryPageCount=Math.max(1,Math.ceil(filteredProjects.length/LIBRARY_PAGE_SIZE)),safeLibraryPage=Math.min(libraryPage,libraryPageCount),visibleProjects=filteredProjects.slice((safeLibraryPage-1)*LIBRARY_PAGE_SIZE,safeLibraryPage*LIBRARY_PAGE_SIZE);
  const availablePages=p?.pages.filter(page=>page.image_id)||[],filteredPages=availablePages.filter(page=>notePageMatches(page,pickerQuery));
  const pickerPageCount=Math.max(1,Math.ceil(filteredPages.length/PAGE_PICKER_SIZE)),safePickerPage=Math.min(pickerPage,pickerPageCount),visiblePages=filteredPages.slice((safePickerPage-1)*PAGE_PICKER_SIZE,safePickerPage*PAGE_PICKER_SIZE);
  const selectedScene=scenes.find(scene=>scene.id===sceneId),isBackgroundMode=mode==='ai'||mode==='custom';
  const activeBackgroundId=backgroundId||(mode==='custom'?p?.background_id:'')||'';
  const canCompose=selected.length>0&&selected.length<=MAX_NOTE_PAGES&&(!isBackgroundMode||!!activeBackgroundId&&corners.length===4)&&(!['classroom','laptop'].includes(mode)||selectedScene?.mode===mode);
  const generationIssues=p?[
    ...(!p.brief.title.trim()?['商品名称']:[]),
    ...(!p.note_pdf_source&&!p.brief.audience?.trim()?['使用人群']:[]),
    ...(!p.outline_confirmed||!p.pages.length?['已确认的页纲']:[]),
    ...(!availablePages.length?['至少一张已制作的商品页面']:[]),
    ...(availablePages.length&&!p.pages[0]?.image_id?['已制作的课件第1页']:[]),
  ]:[];
  const generationReady=!!p&&!generationIssues.length;
  if(s.loading)return <section className="course-studio"><p>正在打开商品笔记…</p></section>;
  if(!p)return <section className="course-studio">
    <div className="cp-page-title"><h1>商品笔记</h1>
      {props.admin&&<div className="cp-actions">
        <input ref={pdfInput} type="file" accept="application/pdf,.pdf" hidden onChange={e=>{
          const file=e.currentTarget.files?.[0];e.currentTarget.value='';if(file)void importPdf(file);
        }}/>
        <button className="cp-primary" disabled={importing||!!deletingPdf} title="最多30页、20MB"
          onClick={()=>pdfInput.current?.click()}><Upload size={16}/>{importing?'正在读取 PDF…':'上传 PDF'}</button>
      </div>}
    </div>{s.error&&<p role="alert" className="cp-error">{s.error}</p>}
    {!!noteProjects.length&&<div className="cp-library-toolbar"><h2 className="cp-section-title">笔记商品 <small>{filteredProjects.length}/{noteProjects.length} 个</small></h2><label className="cp-library-search"><Search size={16}/><input aria-label="搜索商品笔记" value={libraryQuery} onChange={event=>setLibraryQuery(event.target.value)} placeholder="搜索商品或笔记标题"/></label></div>}
    <div className="cp-project-grid">{visibleProjects.map((item,index)=>{const cover=item.pages.find(x=>x.image_id)?.image_id||item.master_id;return <article key={item.id} className="cp-project-card cp-note-library-card"><button className="cp-project-main" onClick={()=>props.onSelect(item.id)}>
      {cover&&<AssetImage id={cover} thumbnailWidth={480} alt={item.brief.title} loading={index<3?'eager':'lazy'} fetchPriority={index===0?'high':'auto'} width={480} height={270}/>}<span className="cp-project-copy"><small>{item.note_pdf_source?'上传的 PDF':'关联商品'}</small><strong>{item.brief.title}</strong><span>{item.note_count?`${item.note_count} 篇笔记 · 查看`:'待生成笔记'}</span></span>
    </button>{item.note_pdf_source&&props.admin&&<div className="cp-project-actions"><button className="cp-danger-icon"
      aria-label={`删除导入的 ${item.brief.title}`} disabled={importing||!!deletingPdf||['queued','running','paused','unknown'].includes(item.job?.status||'')}
      onClick={()=>void deletePdf(item)}><Trash2 size={15}/></button></div>}</article>;})}</div>
    {!noteProjects.length?<div className="cp-panel cp-empty"><ImagePlus size={36}/><h3>还没有商品笔记</h3><p>上传 PDF 或从「制作商品」的商品卡创建。</p></div>:!filteredProjects.length?<div className="cp-panel cp-empty"><Search size={34}/><h3>没有找到相关笔记</h3><p>可以搜索商品名称或具体笔记标题。</p></div>:null}
    {libraryPageCount>1&&<nav className="cp-pagination" aria-label="商品笔记列表分页"><button disabled={safeLibraryPage===1} onClick={()=>setLibraryPage(page=>Math.max(1,page-1))}>上一页</button><span>第 {safeLibraryPage} / {libraryPageCount} 页</span><button disabled={safeLibraryPage===libraryPageCount} onClick={()=>setLibraryPage(page=>Math.min(libraryPageCount,page+1))}>下一页</button></nav>}
  </section>;
  return <section className="course-studio pn-studio">
    <div className="cp-page-title pn-heading"><div><h1>商品笔记</h1><p className="cp-linked-product">{p.note_pdf_source?'PDF 课件 · ':'关联商品：'}{p.brief.title}</p></div><div className="cp-actions">
      {p.notes.length>0&&<button disabled={locked} onClick={openGeneration}><Sparkles size={16}/>重新生成</button>}
      <button className="cp-primary" disabled={locked||imageDirty||!p.notes.length||!p.notes.every(n=>canExportNote(p,n))} title={imageDirty?'请先应用配图':undefined} onClick={()=>void exportNotes()}><Download size={16}/>全部导出</button>
    </div></div>
    <CourseJobBar project={p} disabled={s.busy} action={s.action}/>{s.error&&<p role="alert" className="cp-error">{s.error}</p>}
    {!p.notes.length?<div className="cp-panel cp-empty pn-start"><Sparkles size={32}/><h2>为这个商品创建笔记</h2><button className="cp-primary" disabled={locked} onClick={openGeneration}>生成5篇笔记</button></div>:<>
      <div className="cp-note-tabs pn-note-tabs" role="tablist" aria-label="选择笔记">{p.notes.map((n,i)=><button key={i} role="tab" aria-selected={noteIndex===i} className={noteIndex===i?'chosen':''} disabled={s.busy} onClick={()=>void selectNote(i)}>
        <b>{String(i+1).padStart(2,'0')}</b><span>{n.title||n.search_intent}</span>{n.issues.length>0&&<i title="需要检查"/>}
      </button>)}</div>
      {note&&currentMedia&&<div className="pn-editor-grid">
        <aside className="cp-panel pn-image-panel">
          <div className="cp-panel-title"><h2>配图</h2>{imageDirty&&<small className="pn-pending">待应用</small>}</div>
          <div className="pn-mode-switch" role="group" aria-label="配图方式">{noteModes.map(([key,label])=>{const Icon=key==='classroom'?Monitor:key==='laptop'?Monitor:key==='collage'?Layers3:Upload;return <button key={key} disabled={locked} aria-pressed={mode===key||mode==='ai'&&note.background?.mode===key} className={mode===key||mode==='ai'&&note.background?.mode===key?'chosen':''} onClick={()=>chooseMode(key)}><Icon size={15}/>{label}</button>;})}</div>
          {(['classroom','laptop'].includes(mode)||mode==='ai')&&<>
            <div className="pn-scene-preview">
              {mode==='ai'&&activeBackgroundId?<AssetImage id={activeBackgroundId} thumbnailWidth={480} alt="AI 生成的背景" loading="eager"/>:selectedScene?<img src={selectedScene.url} alt={selectedScene.name} loading="eager" decoding="async"/>:<div className="pn-scene-loading">{sceneError||'正在加载背景…'}</div>}
              <span>{mode==='ai'?'AI 背景':selectedScene?.name||'内置背景'}</span>
              <button disabled={locked||!scenes.length} onClick={()=>{setSceneFamily(mode==='laptop'||note.background?.mode==='laptop'&&mode==='ai'?'laptop':'classroom');setScenePicker(true);}}>换背景</button>
            </div>
            {sceneError&&<button className="pn-text-button" onClick={()=>setSceneRetry(value=>value+1)}>重新加载背景</button>}
            <div className="pn-background-actions"><button disabled={locked} onClick={()=>{setAiMode(mode==='laptop'?'laptop':note.background?.mode||'classroom');setAiPrompt('');setAiAccepted(false);setAiOpen(true);}}><Sparkles size={15}/>AI 新背景</button>{mode==='ai'&&<button disabled={locked} onClick={()=>setCalibrationOpen(true)}><Settings2 size={14}/>{corners.length===4?'调整屏幕':'定位屏幕'}</button>}</div>
            {note.background&&mode!=='ai'&&<button className="pn-text-button" disabled={locked} onClick={()=>{setMode('ai');setBackgroundId(note.background!.asset_id);setCorners(note.background!.corners||[]);setImageDirty(true);}}>使用已生成背景</button>}
          </>}
          {mode==='collage'&&<div className="pn-collage-hint"><Layers3 size={25}/><span>将所选页面排成一张拼图</span></div>}
          {mode==='custom'&&<><label className="cp-upload pn-upload"><Upload size={18}/>{activeBackgroundId?'更换场景图片':'上传场景图片'}<input type="file" hidden accept="image/png,image/jpeg,image/webp" disabled={locked} onChange={e=>{const file=e.target.files?.[0];if(file)void upload(file);e.target.value='';}}/></label>{activeBackgroundId&&<div className="pn-custom-preview"><AssetImage id={activeBackgroundId} thumbnailWidth={480} alt="上传的背景"/><button disabled={locked} onClick={()=>setCalibrationOpen(true)}><Settings2 size={14}/>{corners.length===4?'调整屏幕':'定位屏幕'}</button></div>}</>}
          <div className="pn-section-heading"><h3>商品页面 <small>{selected.length}/6</small></h3><button className="pn-text-button" disabled={locked} onClick={openPages}>选择页面</button></div>
          <div className="pn-selected-pages">{selected.map((number,index)=>{const page=availablePages.find(page=>page.number===number);if(!page)return null;return <div key={number} className="pn-selected-page"><AssetImage id={notePageImage(p,page)!} thumbnailWidth={320} alt={'已选第'+number+'页'} width={320} height={180}/><span>{number===firstPage?'首图 · ':''}第{number}页</span><div className="pn-order-actions"><button disabled={locked||index===0||selected[index-1]===firstPage} aria-label={'第'+number+'页前移'} onClick={()=>movePage(index,-1)}><ArrowLeft size={12}/></button><button disabled={locked||number===firstPage||index===selected.length-1} aria-label={'第'+number+'页后移'} onClick={()=>movePage(index,1)}><ArrowRight size={12}/></button></div></div>;})}</div>
          {!selected.length&&<button className="pn-add-pages" disabled={locked} onClick={openPages}><ImagePlus size={20}/>选择商品页</button>}
          <button className="cp-primary pn-apply" disabled={locked||!canCompose} onClick={()=>void compose()}>{s.busy||syncing?'处理中…':'应用配图'}</button>
        </aside>
        <div className="pn-content-panel">
          <div className="cp-panel pn-preview-panel"><div className="cp-panel-title"><h2>展示图片</h2>
            <div className="cp-actions"><small>{currentMedia.images.length&&noteMediaNeedsRefresh(p,note)?'配图待更新':currentMedia.images.length+' 张'}</small>
              <button type="button" disabled={locked||!p.pages[0]?.image_id} onClick={()=>void openCover()}><Sparkles size={14}/>{note.cover||p.note_cover?'重做首图':'AI 生成首图'}</button></div>
          </div>
            {currentMedia.images.length?<div className="cp-note-previews pn-previews">{currentMedia.images.map((id,i)=><button key={id+':'+i} className="pn-preview-image" aria-label={'查看第'+(i+1)+'张展示图片'} onClick={()=>setPreview(imageUrl(id))}><AssetImage id={id} thumbnailWidth={480} alt={'第'+(noteIndex+1)+'篇展示图'+(i+1)} loading={i===0?'eager':'lazy'} fetchPriority={i===0?'high':'auto'}/><small>{i===0&&note.image_sources?'首图':'图'+(i+1)}</small></button>)}</div>:<div className="cp-empty pn-preview-empty"><ImagePlus size={30}/><p>选择页面和背景后应用配图</p></div>}
          </div>
          <div className="cp-panel pn-copy-panel"><div className="cp-panel-title"><h2>笔记内容</h2>{s.dirty&&<small>未保存</small>}</div>
            <div className="cp-note-editor">
              <label>标题<input value={note.title} maxLength={100} disabled={locked} onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,title:e.target.value}:n)})}/></label>
              <label>正文<textarea rows={6} value={note.body} maxLength={3000} disabled={locked} onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,body:e.target.value}:n)})}/></label>
              <label>标签<input value={note.tags.join(' ')} disabled={locked} placeholder="用空格分隔" onChange={e=>s.edit({...p,notes:p.notes.map((n,i)=>i===noteIndex?{...n,tags:e.target.value.split(/\s+/).filter(Boolean)}:n)})}/></label>
              {note.issues.length>0&&<p className="cp-warning">需检查：{note.issues.join('；')}</p>}
              <div className="cp-note-footer"><button className="pn-delete-note" disabled={locked} aria-label={'删除第 '+(noteIndex+1)+' 篇'} onClick={()=>void deleteNote()}><Trash2 size={15}/>删除本篇</button><div className="cp-actions">{s.dirty&&<button className="cp-primary" disabled={locked} onClick={()=>void save()}>保存修改</button>}<button disabled={locked||imageDirty||!canExportNote(p,note)} title={imageDirty?'请先应用配图':undefined} onClick={()=>void exportNotes([noteIndex])}><Download size={15}/>导出本篇</button></div></div>
            </div>
          </div>
        </div>
      </div>}
    </>}
    {pickerOpen&&note&&<Modal title="选择商品页面" close={()=>setPickerOpen(false)}><div className="pn-page-picker">
      <div className="pn-picker-toolbar"><label className="cp-library-search"><Search size={16}/><input data-autofocus aria-label="搜索页码或标题" value={pickerQuery} onChange={e=>setPickerQuery(e.target.value)} placeholder="搜索页码或标题"/></label><span>已选 {pickerPages.length}/{MAX_NOTE_PAGES}</span></div>
      {replacementPage!==undefined&&<div className="pn-page-replacement">
        <span>用第 {replacementPage} 页换掉</span>
        {pickerPages.filter(page=>page!==firstPage).map(page=><button type="button" key={page} disabled={locked} onClick={()=>replacePage(page)}>第 {page} 页</button>)}
        <button type="button" onClick={()=>setReplacementPage(undefined)}>取消替换</button>
      </div>}
      <div className="pn-page-picker-grid">{visiblePages.map(page=>{const order=pickerPages.indexOf(page.number)+1,required=page.number===firstPage;return <button key={page.number} disabled={locked||required} aria-pressed={order>0} aria-label={'第'+page.number+'页，'+page.title+(required?'，必选':'')} data-replacement={page.number===replacementPage?true:undefined} className={order?'chosen':''} onClick={()=>pickPage(page.number)}><AssetImage id={notePageImage(p,page)!} thumbnailWidth={320} alt={page.title} width={320} height={180}/><span><b>第{page.number}页</b>{required&&<small><LockKeyhole size={10}/>必选</small>}</span><em>{page.title}</em>{order>0&&<i>{page.number===firstPage?'首':order}</i>}</button>;})}</div>
      {!visiblePages.length&&<p className="pn-picker-empty">没有匹配的页面</p>}
      <div className="pn-modal-footer"><nav className="pn-picker-pagination" aria-label="商品页面分页"><button disabled={safePickerPage===1} aria-label="上一页商品页面" onClick={()=>setPickerPage(page=>page-1)}><ArrowLeft size={15}/></button><span>{safePickerPage}/{pickerPageCount}</span><button disabled={safePickerPage===pickerPageCount} aria-label="下一页商品页面" onClick={()=>setPickerPage(page=>page+1)}><ArrowRight size={15}/></button></nav><div className="cp-actions"><button onClick={()=>setPickerOpen(false)}>取消</button><button className="cp-primary" disabled={locked||!pickerPages.length||replacementPage!==undefined} onClick={applyPages}>使用所选页面</button></div></div>
    </div></Modal>}
    {scenePicker&&<Modal title="内置背景" close={()=>setScenePicker(false)}><div className="pn-scene-picker"><div className="pn-modal-tabs">{[['classroom','教室'],['laptop','电脑']].map(([key,label])=><button key={key} className={sceneFamily===key?'chosen':''} aria-pressed={sceneFamily===key} onClick={()=>setSceneFamily(key)}>{label}</button>)}</div><div className="pn-scene-grid">{scenes.filter(scene=>scene.mode===sceneFamily).map(scene=><button key={scene.id} disabled={locked} className={sceneId===scene.id&&mode===scene.mode?'chosen':''} onClick={()=>chooseScene(scene)}><img src={scene.url} alt={scene.name} loading="lazy" decoding="async"/><span>{scene.name}{sceneId===scene.id&&mode===scene.mode&&<Check size={14}/>}</span></button>)}</div></div></Modal>}
    {generationOpen&&<Modal title={p.notes.length?'重新生成笔记':'生成笔记'} close={()=>{if(!s.busy)setGenerationOpen(false);}} compact><div className="pn-generation-dialog">
      <p>根据商品内容生成 5 篇不同角度的笔记。</p><label>关键词<input data-autofocus value={generationKeywords} maxLength={2000} disabled={locked} placeholder={p.brief.title} onChange={e=>setGenerationKeywords(e.target.value)}/></label>
      {!generationReady&&<div className="cp-warning"><p>还缺少：{generationIssues.join('、')}。请返回商品制作补全后重试。</p><button disabled={locked} onClick={()=>{setGenerationOpen(false);props.onNext(p.id);}}>返回完善商品</button></div>}{s.error&&<p className="cp-error" role="alert">{s.error}</p>}
      <div className="pn-modal-footer"><button disabled={s.busy} onClick={()=>setGenerationOpen(false)}>取消</button><button className="cp-primary" disabled={locked||!generationReady} onClick={()=>void generate()}><Sparkles size={15}/>{p.notes.length?'重新生成5篇笔记':'生成5篇笔记'}</button></div>
    </div></Modal>}
    {coverDraft&&<Modal title="AI 首图" close={()=>{if(!s.busy)setCoverDraft(undefined);}}><div className="pn-generation-dialog">
      <AssetImage id={coverDraft.reference_id} thumbnailWidth={320} alt="课件第1页定稿参考图" width={320} height={180}/>
      <label>封面标题<input data-autofocus maxLength={300} value={coverDraft.title} disabled={locked}
        onChange={e=>setCoverDraft({...coverDraft,title:e.currentTarget.value})}/></label>
      <label>副标题<input maxLength={60} value={coverDraft.subtitle} disabled={locked} placeholder="选填，例如 小学英语 · 寓言故事"
        onChange={e=>setCoverDraft({...coverDraft,subtitle:e.currentTarget.value})}/></label>
      <div className="pn-modal-footer"><small>GPT Image 2 · 生成 1 张 · 由 APIMart 计费</small>
        <button className="cp-primary" disabled={locked||!coverDraft.title.trim()} onClick={()=>void generateCover()}><Sparkles size={15}/>生成首图</button></div>
    </div></Modal>}
    {aiOpen&&<Modal title="AI 新背景" close={()=>{if(!s.busy)setAiOpen(false);}} compact><div className="pn-generation-dialog"><div className="pn-modal-tabs"><button className={aiMode==='classroom'?'chosen':''} aria-pressed={aiMode==='classroom'} disabled={locked} onClick={()=>setAiMode('classroom')}>教室场景</button><button className={aiMode==='laptop'?'chosen':''} aria-pressed={aiMode==='laptop'} disabled={locked} onClick={()=>setAiMode('laptop')}>电脑场景</button></div>
      <label>背景描述（选填）<textarea data-autofocus rows={3} maxLength={500} value={aiPrompt} disabled={locked} onChange={e=>setAiPrompt(e.target.value)} placeholder="例如：明亮的木色书桌，窗边绿植，自然光"/></label>
      <label className="cp-checkbox pn-charge-check"><input type="checkbox" checked={aiAccepted} disabled={locked} onChange={e=>setAiAccepted(e.target.checked)}/>生成 1 张背景，使用已配置的付费绘图服务</label>{s.error&&<p className="cp-error" role="alert">{s.error}</p>}
      <div className="pn-modal-footer"><button disabled={s.busy} onClick={()=>setAiOpen(false)}>取消</button><button className="cp-primary" disabled={locked||!aiAccepted} onClick={()=>void generateBackground()}><Sparkles size={15}/>确认生成</button></div>
    </div></Modal>}
    {calibrationOpen&&activeBackgroundId&&<Modal title="定位屏幕" close={()=>setCalibrationOpen(false)}><div className="pn-calibration-dialog"><p>依次点击屏幕内侧：左上 → 右上 → 右下 → 左下。</p><div className="cp-calibration" onClick={e=>{const rect=imageRef.current?.getBoundingClientRect();if(!locked&&rect&&corners.length<4){const x=(e.clientX-rect.left)/rect.width,y=(e.clientY-rect.top)/rect.height;if(x>=0&&x<=1&&y>=0&&y<=1){setCorners(old=>[...old,[x,y]]);setImageDirty(true);}}}}><AssetImage imageRef={imageRef} id={activeBackgroundId} alt="场景屏幕四角" loading="eager"/>{corners.map(([x,y],i)=><span key={i} style={{left:x*100+'%',top:y*100+'%'}}>{i+1}</span>)}</div><details className="pn-coordinate-details"><summary>输入坐标（%）</summary><div className="pn-coordinate-grid">{['左上','右上','右下','左下'].map((label,index)=><div key={label}><b>{label}</b>{[0,1].map(axis=><label key={axis}>{axis?'Y':'X'}<input type="number" min="0" max="100" step="0.1" aria-label={label+(axis?'纵':'横')+'坐标百分比'} value={corners[index]?Math.round(corners[index][axis]*1000)/10:''} disabled={locked} onChange={e=>updateCorner(index,axis,e.target.value)}/></label>)}</div>)}</div></details><div className="pn-modal-footer"><button disabled={locked} onClick={()=>{setCorners([]);setImageDirty(true);}}>重选四点</button><button className="cp-primary" disabled={locked||corners.length!==4} onClick={()=>setCalibrationOpen(false)}>完成定位</button></div></div></Modal>}
    {preview&&<Modal title="展示图片" close={()=>setPreview('')}><img className="pn-full-preview" src={preview} alt="展示图片" decoding="async" fetchPriority="high" onError={()=>setPreview('')}/></Modal>}
  </section>;
}
