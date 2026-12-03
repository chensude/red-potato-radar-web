import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, FileText, Layers, NotebookPen, Plus, Search, Trash2 } from 'lucide-react';
import { api, dateTime, downloadFile } from './api';
import type { DownloadProgress } from './api';
import type { DeliveryNoticeOptions } from './delivery-notice';
import { confirmAction } from './ConfirmDialog';
import { copyText } from './publishingHelpers';
import { outlineTemplate, parseOutlineMarkdown } from './outlineImport';
import CourseJobBar from './CourseJobBar';
import PageProduction from './PageProduction';
import OutlineWorkspace from './OutlineWorkspace';
import ProductStyle from './ProductStyle';
import ProductDelivery from './ProductDelivery';
import type { EditableDrafts } from './EditablePptx';
import { loadEditableDrafts, removeEditableDrafts, storeEditableDrafts } from './editable-draft-storage';
import { usePublishingGuard } from './usePublishingGuard';
import { downloadCompanion, fileData, imageUrl, stage, useCourse, working } from './courseStudio';
import type { CompanionKind, CompanionTemplate, CourseProject, CourseProps, ProductionTemplate } from './courseStudio';
import './course-studio.css';
const steps=['逐页页纲','主画面风格','制作页面','准备交付','导出商品'];
const PAGE_SIZE=9;
export default function ProductProduction(props:CourseProps&{initialEditable?:boolean;draftScope:string}){
  const s=useCourse(props.initialProductId,props.report),p=s.project;
  const [tab,setTab]=useState(0),[preview,setPreview]=useState(''),[deleting,setDeleting]=useState('');
  const [pptxDrafts,setPptxDrafts]=useState<EditableDrafts>({});
  const [savedDrafts,setSavedDrafts]=useState<EditableDrafts>();
  const [loadedDraftKey,setLoadedDraftKey]=useState<string>();
  const [draftError,setDraftError]=useState<string>();
  const [savingDraft,setSavingDraft]=useState(false);
  const [pptxBusy,setPptxBusy]=useState(false);
  const [pdfBusy,setPdfBusy]=useState(false);
  const draftWrite=useRef(false);
  const draftKey=p&&!p.courseware_source&&props.admin&&props.draftScope?props.draftScope+'/'+p.id:undefined;
  const draftLoading=!!draftKey&&loadedDraftKey!==draftKey;
  const draftDirty=!draftLoading&&Object.keys(pptxDrafts).length>0&&pptxDrafts!==savedDrafts;
  usePublishingGuard(draftDirty,pptxBusy||savingDraft,'还有未保存的 PPTX 修改，确定离开？');
  const uploadCoursewareInput=useRef<HTMLInputElement>(null);
  const stepNavigation=useRef<HTMLElement>(null);
  const styleAction=useRef(false);
  const [importing,setImporting]=useState(false);
  const [choosingTemplate,setChoosingTemplate]=useState(false);
  const [styleDraft,setStyleDraft]=useState<{style:string;visual_guide:string}>();
  const [query,setQuery]=useState(''),[listPage,setListPage]=useState(1),[outlineText,setOutlineText]=useState('');
  const locked=s.busy||working(p)||!!p?.job&&['paused','unknown'].includes(p.job.status)||!props.admin;
  const preserveStyle=!!p&&(p.master_confirmed||p.pages.some(page=>!!page.image_id));
  useEffect(()=>{if(p){setTab(props.initialEditable?3:stage(p));setStyleDraft(undefined);}},[p?.id,props.initialEditable]);
  useEffect(()=>{
    if(!draftKey)return;
    let active=true;
    setDraftError(undefined);
    void loadEditableDrafts(draftKey).then(saved=>{
      if(!active)return;
      const draft=saved??{};
      setPptxDrafts(draft);
      setSavedDrafts(draft);
    }).catch(()=>{
      if(active)setDraftError('暂时无法读取本机的 PPTX 草稿。');
    }).finally(()=>{
      if(active)setLoadedDraftKey(draftKey);
    });
    return ()=>{active=false;};
  },[draftKey]);
  useEffect(()=>{
    if(!p||!props.admin)return;
    function shortcut(event:KeyboardEvent){
      if(!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey||event.key.toLowerCase()!=='s')return;
      event.preventDefault();
      if(event.repeat||locked||pptxBusy||draftLoading)return;
      if(s.dirty)void save();
      if(draftDirty)void savePptx();
    }
    window.addEventListener('keydown',shortcut);
    return ()=>window.removeEventListener('keydown',shortcut);
  });
  useEffect(()=>setListPage(1),[query,s.projects.length]);
  function goToStep(next:number){
    setTab(next);
    stepNavigation.current?.scrollIntoView({block:'start'});
  }
  async function create(template:ProductionTemplate){const next=await s.action('save',{production_template:template});if(!next)return;setChoosingTemplate(false);if(props.initialOpportunityId){try{const r=await api<{opportunity:{title:string;analysis?:{summary?:string}}}>('/opportunities/detail?id='+props.initialOpportunityId);const title=r.opportunity.title;const saved=await s.action('save',{id:next.id,version:next.version,brief:{...next.brief,title,reference_text:r.opportunity.analysis?.summary||''}});if(saved){s.guard.release();props.onSelect(saved.id);return;}}catch(e){props.report((e as Error).message);}}s.guard.release();props.onSelect(next.id);}
  async function importCourseware(file:File){
    if(importing)return;
    setImporting(true);
    try{
      const data=await fileData(file,'课件');
      const next=await s.action('import-courseware',{name:file.name,data});
      if(next){s.guard.release();props.onSelect(next.id);}
    }catch(e){s.setError((e as Error).message);}
    finally{setImporting(false);}
  }
  async function removeProject(item:CourseProject){
    if(deleting)return;
    const title=item.brief.title||'未命名商品';
    if(!await confirmAction(`删除“${title}”？商品页面和关联笔记会一起删除，且无法恢复。`,{title:'删除商品？',confirmLabel:'删除商品',tone:'danger'}))return;
    setDeleting(item.id);s.setError('');
    try{
      await api<{deleted:true;id:string}>('/production/delete-project',{id:item.id,version:item.version});
      if(props.draftScope)void removeEditableDrafts(props.draftScope+'/'+item.id).catch(()=>undefined);
      s.setProjects(items=>items.filter(x=>x.id!==item.id));props.notify('商品已删除');
    }catch(e){s.setError((e as Error).message);props.report((e as Error).message);}
    finally{setDeleting('');}
  }
  async function save(extra:object={}){if(!p)return null;return s.action('save',{brief:p.brief,style:p.style,visual_guide:p.visual_guide,pages:p.pages,outline_confirmed:p.outline_confirmed,...extra});}
  async function savePptx(){
    if(!p||!draftKey||draftLoading||!draftDirty||pptxBusy||draftWrite.current)return;
    draftWrite.current=true;
    setSavingDraft(true);
    setDraftError(undefined);
    try{
      const pages=Object.fromEntries(Object.entries(pptxDrafts).filter(([index,page])=>p.pages[Number(index)]?.image_id===page.imageId));
      await storeEditableDrafts(draftKey,pages);
      setSavedDrafts(pptxDrafts);
    }catch{
      setDraftError('PPTX 草稿保存失败，请再试一次。');
    }finally{
      draftWrite.current=false;
      setSavingDraft(false);
    }
  }
  function editStyle(style:string,guide?:string){
    if(!p)return;
    const visual_guide=p.production_template==='class_meeting'?(guide??styleDraft?.visual_guide??p.visual_guide??''):'';
    setStyleDraft(style===p.style&&visual_guide===(p.visual_guide??'')?undefined:{style,visual_guide});
  }
  async function prepareStyleProject(){
    if(!p)return null;
    const style=styleDraft??{style:p.style,visual_guide:p.visual_guide??''};
    if(preserveStyle){
      const original=s.dirty?await save():p;
      if(!original)return null;
      return s.action('copy-style',{id:original.id,version:original.version,...style});
    }
    const current=s.dirty||styleDraft?await save(style):p;
    if(current)setStyleDraft(undefined);
    return current;
  }
  async function generateMaster(){
    if(!p||locked||styleAction.current)return;
    styleAction.current=true;
    try{
      const guide=styleDraft?.visual_guide??p.visual_guide;
      const autoGuide=p.production_template==='class_meeting'&&!guide?.trim();
      const cost=autoGuide?'将先拟定全套画面设定，再生成 1 张主画面，按文字及图片服务计费。':'将生成 1 张主画面，按图片服务计费。';
      const message=preserveStyle?'沿用当前页纲另存新版，原版图片可以继续查看。'+cost:cost;
      if(!await confirmAction(message,{title:'确认生成主画面？',confirmLabel:preserveStyle?'另存新版并生成':'开始生成',tone:'warning'}))return;
      const target=await prepareStyleProject();
      if(!target)return;
      await s.action('start',{id:target.id,version:target.version,kind:'master'});
      if(target.id!==p.id){s.guard.release();props.onSelect(target.id);}
    }finally{styleAction.current=false;}
  }
  function clearWrittenOutputs(next:CourseProject):CourseProject{return {...next,companions:undefined,packaging:undefined,notes:[],note_count:0,note_titles:[],note_images:[]};}
  async function start(kind:string,index?:number,adjustment?:string,template?:CompanionTemplate){
    if(!p)return false;
    if(kind==='companions'&&p.companions&&!await confirmAction('将替换当前的两份配套 Word。',{title:'重新生成配套 Word？',confirmLabel:'重新生成',tone:'warning'}))return false;
    if(kind==='packaging'&&p.packaging&&!await confirmAction('将替换当前商品标题与详情。',{title:'重新生成上架文案？',confirmLabel:'重新生成',tone:'warning'}))return false;
    if(kind==='storyboard'&&p.pages.some(x=>x.scene||x.image_id)&&!await confirmAction('重新设计会替换整套画面方案，已有样张需要重新生成。页纲文字保留，确定继续？',{title:'重新设计整套方案？',confirmLabel:'继续重新设计',tone:'warning'}))return false;
    if(kind==='page_design'&&p.pages[index??0]?.image_id&&!await confirmAction('调整设计后，这一页的样张需要重新生成。其他页面不变，确定？',{title:'调整这一页设计？',confirmLabel:'调整设计',tone:'warning'}))return false;
    let current=p;
    if(s.dirty){const saved=await save();if(!saved)return false;current=saved;}
    if(['sample','pages'].includes(kind)){
      const count=kind==='pages'?current.pages.filter(x=>!x.image_id).length:1;
      const message=`将生成 ${count} 张图片，此操作会产生图片生成费用。`;
      if(!await confirmAction(message,{title:'确认生成图片？',confirmLabel:'开始生成',tone:'warning'}))return false;
    }
    const editablePages=kind==='packaging'&&current.pages.length&&current.pages.every((page,i)=>page.image_id&&pptxDrafts[i]?.imageId===page.image_id)
      ?current.pages.map(page=>page.image_id):undefined;
    return !!await s.action('start',{id:current.id,version:current.version,kind,index,adjustment,template,editable_pages:editablePages});
  }
  async function confirmStyle(){if(!p)return;const complete=p.pages.length>0&&p.pages.every(x=>x.scene.trim()&&x.composition.trim());if(!complete&&p.pages.some(x=>x.scene||x.image_id)&&!await confirmAction('继续会重新设计整套方案，已有样张需要重新生成。',{title:'使用新风格？',confirmLabel:'继续并重新设计',tone:'warning'}))return;const saved=await save({master_confirmed:true});if(!saved)return;setTab(2);if(!complete)await s.action('start',{id:saved.id,version:saved.version,kind:'storyboard'});}
  async function backToProjects(){if(s.dirty&&!await confirmAction('修改尚未保存，返回后这些修改会丢失。',{title:'放弃未保存的修改？',confirmLabel:'放弃并返回',tone:'danger'}))return;s.guard.release();props.onSelect('');}
  async function regenerateOutline(){if(!p)return;if(p.pages.length&& !await confirmAction('重新生成会替换当前页纲和后续页面。',{title:'重新生成逐页页纲？',confirmLabel:'重新生成',tone:'warning'}))return;await start('outline');}
  async function downloadPdf(){
    if(!p||pdfBusy)return;
    setPdfBusy(true);s.setError('');
    try{
      const current=s.dirty?await save():p;
      if(!current)return;
      const title=current.brief.title.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim().replace(/^\.+|\.+$/g,'').slice(0,80)||'商品课件';
      await downloadFile('/production/download',{id:current.id,version:current.version,kind:'pdf'},{filename:title+'.pdf'});
    }catch(error){s.setError((error as Error).message);}
    finally{setPdfBusy(false);}
  }
  async function downloadProduct(onProgress:(progress:DownloadProgress)=>void,notice:DeliveryNoticeOptions){
    if(!p)return;
    s.setError('');
    const current=s.dirty?await save():p;
    if(!current)return;
    if(!current.outline_confirmed||!current.master_confirmed||!current.pages.length||current.pages.some(page=>!page.image_id)){
      s.setError('请确认页纲、画风并完成全部页面后再下载交付包。');return;
    }
    setPptxBusy(true);
    try{
      const {downloadCompletePack}=await import('./editable-pptx-export');
      await downloadCompletePack(current,pptxDrafts,notice,onProgress);
    }catch(e){s.setError((e as Error).message);throw e;}finally{setPptxBusy(false);}
  }
  async function downloadWord(kind:CompanionKind,onProgress?:(progress:DownloadProgress)=>void){if(!p)return;s.setError('');const current=s.dirty?await save():p;if(!current)return;if((!current.outline_confirmed&&!current.courseware_source)||!current.companions?.[kind]){s.setError('请生成配套 Word 后再下载。');return;}try{await downloadCompanion(current,kind,onProgress);}catch(e){const message=(e as Error).message;s.setError(message);throw e;}}
  async function copyContent(value:string,label:string){try{props.notify(await copyText(value)?label+'已复制':'复制失败，请选择内容手动复制');}catch{props.notify('复制失败，请选择内容手动复制');}}
  async function applyOutline(raw:string){
    if(!p)return;
    let pages:ReturnType<typeof parseOutlineMarkdown>;
    try{pages=parseOutlineMarkdown(raw);}catch(e){s.setError((e as Error).message);return;}
    if(!pages.length||pages.some(item=>!item.title.trim()||!item.body.trim())){s.setError('没有识别到完整页纲。请按“每页一个标题 + 页面文字”的格式整理后再导入。');return;}
    if(p.pages.length&&!await confirmAction(`将用导入的 ${pages.length} 页替换当前页纲，已有页面设计和配套内容需要重新制作。`,{title:'替换当前页纲？',confirmLabel:'导入并替换',tone:'warning'}))return;
    s.setError('');s.edit(clearWrittenOutputs({...p,brief:{...p.brief,page_count:pages.length},pages,outline_confirmed:false}));setOutlineText('');props.notify(`已导入 ${pages.length} 页，可逐页修改后确认页纲`);
  }
  async function importOutlineFile(file:File){
    if(file.size>64*1024){s.setError('页纲文件请控制在64KB以内。');return;}
    try{await applyOutline(await file.text());}catch(e){s.setError((e as Error).message||'页纲文件读取失败');}
  }
  function downloadOutlineTemplate(){const url=URL.createObjectURL(new Blob([outlineTemplate],{type:'text/markdown;charset=utf-8'})),anchor=document.createElement('a');anchor.href=url;anchor.download='页纲导入模板.md';anchor.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);}
  async function upload(file:File,kind:string){
    if(!p||locked||styleAction.current)return;
    styleAction.current=true;
    try{
      const data=await fileData(file);
      if(kind==='master_id'&&preserveStyle&&!await confirmAction('沿用当前页纲另存新版，原版图片可以继续查看。',{title:'另存新版并上传主画面？',confirmLabel:'另存并上传'}))return;
      const current=kind==='master_id'?await prepareStyleProject():s.dirty?await save():p;
      if(!current)return;
      await s.action('upload',{id:current.id,version:current.version,kind,data});
      if(current.id!==p.id){s.guard.release();props.onSelect(current.id);}
    }catch(e){s.setError((e as Error).message);}
    finally{styleAction.current=false;}
  }
  async function reference(file:File){try{const data=await fileData(file);let current=p;if(s.dirty)current=await save();if(current)await s.action('reference',{id:current.id,version:current.version,data,name:file.name});}catch(e){s.setError((e as Error).message);}}
  function editPage(index:number,key:string,value:string){if(p)s.edit(clearWrittenOutputs({...p,outline_confirmed:tab===0?false:p.outline_confirmed,pages:p.pages.map((page,i)=>i===index?{...page,[key]:value,image_id:undefined}:page)}));}
  const normalizedQuery=query.trim().toLowerCase();
  const productionProjects=s.projects.filter(item=>!item.note_pdf_source);
  const filteredProjects=productionProjects.filter(item=>[item.brief.title,item.brief.audience,item.brief.grade,item.brief.subject,item.brief.scenario].join(' ').toLowerCase().includes(normalizedQuery));
  const pageCount=Math.max(1,Math.ceil(filteredProjects.length/PAGE_SIZE)),safePage=Math.min(listPage,pageCount),visibleProjects=filteredProjects.slice((safePage-1)*PAGE_SIZE,safePage*PAGE_SIZE);
  if(s.loading)return <section className="course-studio"><p>正在打开制作工作室…</p></section>;
  if(!p)return <section className="course-studio">
    <div className="cp-page-title"><div><small>CREATE A PRODUCT</small><h1>制作商品</h1></div><div className="cp-actions">
      <input ref={uploadCoursewareInput} type="file" accept=".pdf,.pptx" hidden onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void importCourseware(file);}}/>
      <button disabled={importing||s.busy||!!deleting||!props.admin} onClick={()=>uploadCoursewareInput.current?.click()}><FileText size={16}/>{importing?'正在读取课件…':'上传课件生成讲稿和教案'}</button>
      <button className="cp-primary" disabled={importing||s.busy||!!deleting||!props.admin} aria-expanded={choosingTemplate} onClick={()=>setChoosingTemplate(value=>!value)}><Plus size={18}/>新建商品</button>
    </div></div>
    {choosingTemplate&&<section className="cp-panel cp-template-picker" aria-label="课件模板">
      <h2>选择课件模板</h2>
      <div className="cp-actions">
        <button className="cp-primary" disabled={importing||s.busy||!!deleting||!props.admin} onClick={()=>void create('general')}>通用课件</button>
        <button disabled={importing||s.busy||!!deleting||!props.admin} onClick={()=>void create('class_meeting')}>小学主题班会</button>
      </div>
    </section>}
    {s.error&&<p role="alert" className="cp-error">{s.error}</p>}
    {!productionProjects.length&&<div className="cp-welcome"><div><span>从一套真正能交付的课件开始</span><h2>把选品方向，做成你的商品。</h2><p>页纲 → 定风格 → 逐页制作 → 商品交付包</p></div><img src="/starter-covers/parent-meeting.webp" alt="家长会课件场景参考"/></div>}
    {!!productionProjects.length&&<><div className="cp-library-toolbar"><h2 className="cp-section-title">我的商品 <small>{filteredProjects.length}/{productionProjects.length} 个</small></h2><label className="cp-library-search"><Search size={16}/><input aria-label="搜索商品" value={query} onChange={event=>setQuery(event.target.value)} placeholder="搜索标题、年级或品类"/></label></div><div className="cp-project-grid">{visibleProjects.map((item,index)=>{
      const ready=stage(item)===3,title=item.brief.title||'未命名商品',blocked=!!item.job&&['queued','running','paused','unknown'].includes(item.job.status);
      const cover=item.pages.find(x=>x.image_id)?.image_id||item.master_id;
      return <article className="cp-project-card" key={item.id}>
        <button className="cp-project-main" onClick={()=>props.onSelect(item.id)}>
          {cover?<img src={imageUrl(cover,480)} alt={title} loading={index<3?'eager':'lazy'} decoding="async" fetchPriority={index===0?'high':'auto'} width={480} height={270}/>:<span className="cp-project-placeholder">{item.courseware_source?<FileText size={34}/>:<Layers size={34}/>}<span>{item.courseware_source?'已上传课件':'页纲创作中'}</span></span>}
          <span className="cp-project-copy"><strong>{title}{item.style_parent_id&&'（换画风版）'}</strong><small>{item.courseware_source?item.pages.length:`${item.pages.filter(x=>x.image_id).length}/${item.pages.length||item.brief.page_count}`} 页 · {dateTime(item.updated_at)}</small><span>{item.courseware_source?'配套 Word':ready?'查看商品':steps[stage(item)]}<ArrowRight size={13}/></span></span>
        </button>
        <div className="cp-project-actions">
          {ready&&<button className="cp-note-action" onClick={()=>props.onNext(item.id)}><NotebookPen size={15}/>{item.note_count?`管理笔记（${item.note_count}）`:'创建笔记'}</button>}
          <button className="cp-danger-icon" aria-label={`删除${title}`} title={blocked?'请先处理未完成的制作任务':'删除商品'} disabled={!props.admin||blocked||!!deleting} onClick={()=>void removeProject(item)}><Trash2 size={15}/></button>
        </div>
      </article>;
    })}</div>{!filteredProjects.length&&<div className="cp-panel cp-empty"><Search size={34}/><h3>没有找到相关商品</h3><p>换一个标题、年级或品类关键词试试。</p></div>}{pageCount>1&&<nav className="cp-pagination" aria-label="商品列表分页"><button disabled={safePage===1} onClick={()=>setListPage(page=>Math.max(1,page-1))}>上一页</button><span>第 {safePage} / {pageCount} 页</span><button disabled={safePage===pageCount} onClick={()=>setListPage(page=>Math.min(pageCount,page+1))}>下一页</button></nav>}</>}
  </section>;
  const artStage=stage(p);
  const prepared=artStage===3&&p.pages.every((page,i)=>pptxDrafts[i]?.imageId===page.image_id)&&
    !!p.companions?.lesson_plan?.trim()&&!!p.companions?.script?.trim();
  const delivery=<ProductDelivery key={'delivery-'+p.id} project={p} phase={tab===4?'export':'prepare'} disabled={locked} editorBusy={pptxBusy}
    error={p.courseware_source||tab===4?s.error:undefined} onDownload={downloadProduct} noticeScope={props.draftScope}
    onWord={downloadWord} onGenerate={(kind,template)=>void start(kind,undefined,undefined,template)} onCopy={(value,label)=>void copyContent(value,label)}
    onPrepare={()=>goToStep(3)} onExport={()=>goToStep(4)} drafts={pptxDrafts} setDrafts={setPptxDrafts} onPptxBusy={setPptxBusy}
    draftSave={{loading:draftLoading,saving:savingDraft,dirty:draftDirty,error:draftError,save:()=>void savePptx()}}/>;
  return <section className="course-studio"><div className="cp-page-title"><div><button className="cp-back" onClick={()=>void backToProjects()}><ArrowLeft size={14}/>全部制作项目</button><h1>{p.brief.title||'新建商品'}{p.style_parent_id&&<small>换画风版</small>}</h1></div>{s.dirty&&<div className="cp-actions"><span className="cp-save-state">有未保存修改</span><button disabled={locked} onClick={()=>void save()}>保存</button></div>}</div>
    {!p.courseware_source&&<nav ref={stepNavigation} className="cp-steps" aria-label="商品制作步骤">{steps.map((label,i)=><button key={label}
      disabled={pptxBusy||(i===3&&artStage<3&&tab!==3)||(i===4&&!prepared&&tab!==4)}
      aria-current={tab===i?'step':undefined} className={tab===i?'current':''} onClick={()=>setTab(i)}>
      <i>{i<artStage||i===3&&prepared?<Check size={14}/>:i+1}</i>{label}</button>)}</nav>}
    <CourseJobBar project={p} disabled={s.busy} action={s.action}/>{s.error&&!p.courseware_source&&tab!==4&&<p className="cp-error" role="alert">{s.error}</p>}
    {p.courseware_source?delivery:<>
    {tab===0&&<OutlineWorkspace key={p.id} project={p} disabled={locked} importText={outlineText} onImportText={setOutlineText} onBrief={brief=>s.edit({...p,brief})} onEdit={editPage} onReference={file=>void reference(file)} onImportFile={file=>void importOutlineFile(file)} onImport={()=>void applyOutline(outlineText)} onTemplate={downloadOutlineTemplate} onGenerate={()=>void regenerateOutline()} onConfirm={async()=>{if(await save({outline_confirmed:true}))setTab(1);}}/>}
    {tab===1&&<ProductStyle key={p.id} project={styleDraft?{...p,...styleDraft}:p} disabled={locked} draft={!!styleDraft} preserveStyle={preserveStyle} onRevert={()=>setStyleDraft(undefined)} onStyle={editStyle} onVisualGuide={value=>editStyle(styleDraft?.style??p.style,value)} onUpload={(file,kind)=>void upload(file,kind)} onGenerate={()=>void generateMaster()} onSuggest={()=>void start('style_options')} onConfirm={()=>void confirmStyle()} onPreview={setPreview}/>}
    {tab===2&&<PageProduction key={'pages-'+p.id} project={p} disabled={locked} pdfBusy={pdfBusy} onDownloadPdf={()=>void downloadPdf()} onPrerequisite={setTab} onGenerate={()=>void start('storyboard')} onSample={index=>void start('sample',index)} onBatch={()=>void start('pages')} onContinue={async()=>{if(!s.dirty||await save())goToStep(3);}} onEdit={editPage} onAdjust={(index,value)=>start('page_design',index,value)} onPreview={setPreview}/>}
    {tab>=3&&delivery}
    {preview&&<div className="cp-lightbox" role="dialog" aria-label="页面大图" aria-modal="true" onClick={()=>setPreview('')}><button autoFocus onClick={()=>setPreview('')} onKeyDown={e=>{if(e.key==='Escape')setPreview('');}}>关闭</button><img src={preview} alt="页面完整预览"/></div>}
    </>}
  </section>;
}
