import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Download, ImagePlus, Layers, LoaderCircle, NotebookPen, Plus, Search, Sparkles, Trash2 } from 'lucide-react';
import { api, dateTime } from './api';
import { confirmAction } from './ConfirmDialog';
import { outlineTemplate, parseOutlineMarkdown } from './outlineImport';
import CourseJobBar from './CourseJobBar';
import PageDesigns from './PageDesigns';
import OutlineWorkspace from './OutlineWorkspace';
import { downloadCompanion, downloadPack, fileData, imageUrl, stage, useCourse, working } from './courseStudio';
import type { CourseProject, CourseProps } from './courseStudio';
import './course-studio.css';
const steps=['逐页页纲','主画面风格','逐页画面','制作页面','导出商品'];
const PAGE_SIZE=9;
export default function ProductProduction(props:CourseProps){
  const s=useCourse(props.initialProductId,props.report),p=s.project;
  const [tab,setTab]=useState(0),[selected,setSelected]=useState(0),[preview,setPreview]=useState(''),[deleting,setDeleting]=useState('');
  const [query,setQuery]=useState(''),[listPage,setListPage]=useState(1),[outlineText,setOutlineText]=useState('');
  const locked=s.busy||working(p)||!!p?.job&&['paused','unknown'].includes(p.job.status)||!props.admin;
  useEffect(()=>{if(p)setTab(stage(p));},[p?.id]);
  useEffect(()=>setSelected(0),[p?.pages.length]);
  useEffect(()=>setListPage(1),[query,s.projects.length]);
  async function create(){const next=await s.action('save');if(!next)return;if(props.initialOpportunityId){try{const r=await api<{opportunity:{title:string;analysis?:{summary?:string}}}>('/opportunities/detail?id='+props.initialOpportunityId);const title=r.opportunity.title;const saved=await s.action('save',{id:next.id,version:next.version,brief:{...next.brief,title,reference_text:r.opportunity.analysis?.summary||''}});if(saved){s.guard.release();props.onSelect(saved.id);return;}}catch(e){props.report((e as Error).message);}}s.guard.release();props.onSelect(next.id);}
  async function removeProject(item:CourseProject){
    if(deleting)return;
    const title=item.brief.title||'未命名商品';
    if(!await confirmAction(`删除“${title}”？商品页面和关联笔记会一起删除，且无法恢复。`,{title:'删除商品？',confirmLabel:'删除商品',tone:'danger'}))return;
    setDeleting(item.id);s.setError('');
    try{
      await api<{deleted:true;id:string}>('/production/delete-project',{id:item.id,version:item.version});
      s.setProjects(items=>items.filter(x=>x.id!==item.id));props.notify('商品已删除');
    }catch(e){s.setError((e as Error).message);props.report((e as Error).message);}
    finally{setDeleting('');}
  }
  async function save(extra:object={}){if(!p)return null;return s.action('save',{brief:p.brief,style:p.style,pages:p.pages,outline_confirmed:p.outline_confirmed,...extra});}
  function clearWrittenOutputs(next:CourseProject):CourseProject{return {...next,companions:undefined,packaging:undefined,notes:[],note_count:0,note_titles:[],note_images:[]};}
  async function start(kind:string,index?:number,adjustment?:string){
    if(!p)return false;
    if(kind==='storyboard'&&p.pages.some(x=>x.scene||x.image_id)&&!await confirmAction('重新设计会替换整套画面方案，已有样张需要重新生成。页纲文字保留，确定继续？',{title:'重新设计整套方案？',confirmLabel:'继续重新设计',tone:'warning'}))return false;
    if(kind==='page_design'&&p.pages[index??0]?.image_id&&!await confirmAction('调整设计后，这一页的样张需要重新生成。其他页面不变，确定？',{title:'调整这一页设计？',confirmLabel:'调整设计',tone:'warning'}))return false;
    let current=p;
    if(s.dirty){const saved=await save();if(!saved)return false;current=saved;}
    if(['master','sample','pages'].includes(kind)){
      const count=kind==='pages'?current.pages.filter(x=>!x.image_id).length:1;
      if(!await confirmAction(`将生成 ${count} 张图片，此操作会产生图片生成费用。`,{title:'确认生成图片？',confirmLabel:'开始生成',tone:'warning'}))return false;
    }
    return !!await s.action('start',{id:current.id,version:current.version,kind,index,adjustment});
  }
  async function confirmStyle(){if(!p)return;const complete=p.pages.length>0&&p.pages.every(x=>x.scene.trim()&&x.composition.trim());if(!complete&&p.pages.some(x=>x.scene||x.image_id)&&!await confirmAction('继续会重新设计整套方案，已有样张需要重新生成。',{title:'使用新风格？',confirmLabel:'继续并重新设计',tone:'warning'}))return;const saved=await save({master_confirmed:true});if(!saved)return;setTab(2);if(!complete)await s.action('start',{id:saved.id,version:saved.version,kind:'storyboard'});}
  async function backToProjects(){if(s.dirty&&!await confirmAction('修改尚未保存，返回后这些修改会丢失。',{title:'放弃未保存的修改？',confirmLabel:'放弃并返回',tone:'danger'}))return;s.guard.release();props.onSelect('');}
  async function regenerateOutline(){if(!p)return;if(p.pages.length&& !await confirmAction('重新生成会替换当前页纲和后续页面。',{title:'重新生成逐页页纲？',confirmLabel:'重新生成',tone:'warning'}))return;await start('outline');}
  async function downloadProduct(){if(!p)return;s.setError('');const current=s.dirty?await save():p;if(!current)return;if(!current.outline_confirmed||!current.master_confirmed||!current.pages.length||current.pages.some(page=>!page.image_id)){s.setError('当前修改已保存。请重新确认页纲、画风并完成全部页面后再下载交付包。');return;}if(!await confirmAction('请先确认已检查所有页面文字、事实与画面。',{title:'下载商品交付包？',confirmLabel:'确认并下载'}))return;try{await downloadPack(current,'product');}catch(e){s.setError((e as Error).message);}}
  async function downloadWord(kind:'lesson_plan'|'script'){if(!p)return;s.setError('');const current=s.dirty?await save():p;if(!current)return;if(!current.outline_confirmed||!current.companions?.[kind]){s.setError('当前内容已保存。请确认页纲并重新生成配套 Word 后再下载。');return;}try{await downloadCompanion(current,kind);}catch(e){s.setError((e as Error).message);}}
  async function copyListing(){if(!p?.packaging)return;try{await navigator.clipboard.writeText(p.packaging.title+'\n\n'+p.packaging.description);props.notify('上架标题与详情已复制');}catch{props.notify('复制失败，请手动选择文字');}}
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
  async function upload(file:File,kind:string){try{const data=await fileData(file);let current=p;if(s.dirty)current=await save();if(current)await s.action('upload',{id:current.id,version:current.version,kind,data});}catch(e){s.setError((e as Error).message);}}
  async function reference(file:File){try{const data=await fileData(file);let current=p;if(s.dirty)current=await save();if(current)await s.action('reference',{id:current.id,version:current.version,data,name:file.name});}catch(e){s.setError((e as Error).message);}}
  function editPage(index:number,key:string,value:string){if(p)s.edit(clearWrittenOutputs({...p,outline_confirmed:tab===0?false:p.outline_confirmed,pages:p.pages.map((page,i)=>i===index?{...page,[key]:value,image_id:undefined}:page)}));}
  const normalizedQuery=query.trim().toLowerCase();
  const filteredProjects=s.projects.filter(item=>[item.brief.title,item.brief.audience,item.brief.grade,item.brief.subject,item.brief.scenario].join(' ').toLowerCase().includes(normalizedQuery));
  const pageCount=Math.max(1,Math.ceil(filteredProjects.length/PAGE_SIZE)),safePage=Math.min(listPage,pageCount),visibleProjects=filteredProjects.slice((safePage-1)*PAGE_SIZE,safePage*PAGE_SIZE);
  if(s.loading)return <section className="course-studio"><p>正在打开制作工作室…</p></section>;
  if(!p)return <section className="course-studio">
    <div className="cp-page-title"><div><small>CREATE A PRODUCT</small><h1>制作商品</h1></div><button className="cp-primary" disabled={s.busy||!!deleting||!props.admin} onClick={()=>void create()}><Plus size={18}/>新建商品</button></div>
    {s.error&&<p role="alert" className="cp-error">{s.error}</p>}
    {!s.projects.length&&<div className="cp-welcome"><div><span>从一套真正能交付的课件开始</span><h2>把选品方向，做成你的商品。</h2><p>页纲 → 定风格 → 逐页制作 → 商品交付包</p></div><img src="/starter-covers/parent-meeting.webp" alt="家长会课件场景参考"/></div>}
    {!!s.projects.length&&<><div className="cp-library-toolbar"><h2 className="cp-section-title">我的商品 <small>{filteredProjects.length}/{s.projects.length} 个</small></h2><label className="cp-library-search"><Search size={16}/><input aria-label="搜索商品" value={query} onChange={event=>setQuery(event.target.value)} placeholder="搜索标题、年级或品类"/></label></div><div className="cp-project-grid">{visibleProjects.map((item,index)=>{
      const ready=stage(item)===4,title=item.brief.title||'未命名商品',blocked=!!item.job&&['queued','running','paused','unknown'].includes(item.job.status);
      const cover=item.pages.find(x=>x.image_id)?.image_id||item.master_id;
      return <article className="cp-project-card" key={item.id}>
        <button className="cp-project-main" onClick={()=>props.onSelect(item.id)}>
          {cover?<img src={imageUrl(cover,480)} alt={title} loading={index<3?'eager':'lazy'} decoding="async" fetchPriority={index===0?'high':'auto'} width={480} height={270}/>:<span className="cp-project-placeholder"><Layers size={34}/><span>页纲创作中</span></span>}
          <span className="cp-project-copy"><strong>{title}</strong><small>{item.pages.filter(x=>x.image_id).length}/{item.pages.length||item.brief.page_count} 页 · {dateTime(item.updated_at)}</small><span>{ready?'查看商品':steps[stage(item)]}<ArrowRight size={13}/></span></span>
        </button>
        <div className="cp-project-actions">
          {ready&&<button className="cp-note-action" onClick={()=>props.onNext(item.id)}><NotebookPen size={15}/>{item.note_count?`管理笔记（${item.note_count}）`:'创建笔记'}</button>}
          <button className="cp-danger-icon" aria-label={`删除${title}`} title={blocked?'请先处理未完成的制作任务':'删除商品'} disabled={!props.admin||blocked||!!deleting} onClick={()=>void removeProject(item)}><Trash2 size={15}/></button>
        </div>
      </article>;
    })}</div>{!filteredProjects.length&&<div className="cp-panel cp-empty"><Search size={34}/><h3>没有找到相关商品</h3><p>换一个标题、年级或品类关键词试试。</p></div>}{pageCount>1&&<nav className="cp-pagination" aria-label="商品列表分页"><button disabled={safePage===1} onClick={()=>setListPage(page=>Math.max(1,page-1))}>上一页</button><span>第 {safePage} / {pageCount} 页</span><button disabled={safePage===pageCount} onClick={()=>setListPage(page=>Math.min(pageCount,page+1))}>下一页</button></nav>}</>}
  </section>;
  const page=p.pages[selected]||p.pages[0];
  return <section className="course-studio"><div className="cp-page-title"><div><button className="cp-back" onClick={()=>void backToProjects()}><ArrowLeft size={14}/>全部制作项目</button><h1>{p.brief.title||'新建商品'}</h1></div>{s.dirty&&<div className="cp-actions"><span className="cp-save-state">有未保存修改</span><button disabled={locked} onClick={()=>void save()}>保存</button></div>}</div>
    <nav className="cp-steps" aria-label="商品制作步骤">{steps.map((label,i)=><button key={label} className={tab===i?'current':''} onClick={()=>setTab(i)}><i>{i<stage(p)?<Check size={14}/>:i+1}</i>{label}</button>)}</nav>
    <CourseJobBar project={p} disabled={s.busy} action={s.action}/>{s.error&&<p className="cp-error" role="alert">{s.error}</p>}
    {tab===0&&<OutlineWorkspace key={p.id} project={p} disabled={locked} importText={outlineText} onImportText={setOutlineText} onBrief={brief=>s.edit({...p,brief})} onEdit={editPage} onReference={file=>void reference(file)} onImportFile={file=>void importOutlineFile(file)} onImport={()=>void applyOutline(outlineText)} onTemplate={downloadOutlineTemplate} onGenerate={()=>void regenerateOutline()} onConfirm={async()=>{if(await save({outline_confirmed:true}))setTab(1);}}/>}
    {tab===1&&<div className="cp-columns"><div className="cp-panel"><h2>先定一张主画面</h2><label>视觉风格方向<textarea rows={7} value={p.style} maxLength={3000} disabled={locked} placeholder="例如：温暖手绘森林童话，奶油色与苔藓绿，低年级绘本质感。画面有场景，避免整页大字和统一图标模板。" onChange={e=>s.edit({...p,style:e.target.value})}/></label><div className="cp-style-suggestions">{['温暖绘本 · 森林课堂','清爽纸艺 · 蓝白校园','柔和水彩 · 自然探索'].map(t=><button key={t} disabled={locked} onClick={()=>s.edit({...p,style:t,master_confirmed:false})}>{t}</button>)}</div><label className="cp-upload"><ImagePlus size={20}/>上传画风参考（可选）<input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={locked} onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f,'reference_id');e.target.value='';}}/></label>{p.reference_id&&<img className="cp-reference" src={imageUrl(p.reference_id)} alt="用户画风参考"/>}<button className="cp-primary" disabled={locked||!p.style.trim()} onClick={()=>void start('master')}><Sparkles size={16}/>生成主画面</button><label className="cp-upload">也可直接上传已经满意的主画面<input type="file" hidden accept="image/png,image/jpeg,image/webp" disabled={locked} onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f,'master_id');e.target.value='';}}/></label></div><div className="cp-panel cp-visual-panel">{p.master_id?<img className="cp-slide-preview" src={imageUrl(p.master_id)} alt="当前课件主视觉" onClick={()=>setPreview(imageUrl(p.master_id))}/>:<div className="cp-empty"><ImagePlus size={40}/><h3>一套课件，一种完整的视觉语言</h3><p>先看主画面，再决定整套制作。</p></div>}<button className="cp-primary" disabled={locked||!p.master_id||!p.outline_confirmed} onClick={()=>void confirmStyle()}>{p.pages.length>0&&p.pages.every(x=>x.scene.trim()&&x.composition.trim())?'使用这个风格':'使用风格并让 AI 设计每页'} <ArrowRight size={15}/></button></div></div>}
    {tab===2&&<PageDesigns key={p.id} project={p} disabled={locked} onPrerequisite={setTab} onGenerate={()=>void start('storyboard')} onContinue={async()=>{if(!s.dirty||await save())setTab(3);}} onEdit={editPage} onAdjust={(index,value)=>start('page_design',index,value)}/>}
    {tab===3&&<div className="cp-production-layout"><aside className="cp-page-rail">{p.pages.map((x,i)=><button className={selected===i?'current':''} key={i} onClick={()=>setSelected(i)}>{x.image_id?<img src={imageUrl(x.image_id,320)} alt={`第${i+1}页缩略图`} loading="lazy" decoding="async" width={320} height={180}/>:<div>{String(i+1).padStart(2,'0')}</div>}<span>{i+1}. {x.title}</span></button>)}</aside><div className="cp-panel cp-canvas">{page?.image_id?<img className="cp-slide-preview" src={imageUrl(page.image_id)} alt={page.title} onClick={()=>setPreview(imageUrl(page.image_id!))}/>:<div className="cp-empty"><Sparkles size={40}/><h3>{page?.title||'尚未生成页纲'}</h3><p>先做一页样张，检查文字、画风和排版。</p></div>}{page&&<div className="cp-canvas-caption"><div><h3>第{selected+1}页 · {page.title}</h3><p>{page.body}</p></div><button disabled={locked||!p.master_confirmed||!page.scene} onClick={()=>void start('sample',selected)}><Sparkles size={16}/>{page.image_id?'重做这一页':'生成这一页样张'}</button></div>}<div className="cp-production-footer"><span>{p.pages.filter(x=>x.image_id).length}/{p.pages.length} 页完成 {s.busy&&<LoaderCircle size={15} className="cp-spin"/>}</span>{p.pages.length>0&&p.pages.every(x=>x.image_id)?<button className="cp-primary" onClick={()=>setTab(4)}>检查并导出 <ArrowRight size={16}/></button>:<button className="cp-primary" disabled={locked||!p.pages.some(x=>x.image_id)} onClick={()=>void start('pages')}><Layers size={16}/>样张满意，生成剩余页面</button>}</div></div></div>}
    {tab===4&&<div className="cp-columns"><div className="cp-panel"><h2>商品交付包</h2><div className="cp-export-preview">{p.pages.filter(x=>x.image_id).slice(0,6).map((x,i)=><img key={x.number} src={imageUrl(x.image_id!,480)} alt={x.title} loading={i===0?'eager':'lazy'} decoding="async" fetchPriority={i===0?'high':'auto'} width={480} height={270} onClick={()=>setPreview(imageUrl(x.image_id!))}/>)}</div><ul className="cp-delivery-list"><li><Check size={15}/>课件 PPTX、PDF、逐页 PNG 和展示拼图</li><li className={p.companions?'ready':''}><Check size={15}/>{p.companions?'教学设计.docx、逐页讲稿.docx':'配套 Word 尚未生成（可选）'}</li><li className={p.packaging?'ready':''}><Check size={15}/>{p.packaging?'商品标题与详情已写入商品说明.txt':'上架文案尚未生成（可选）'}</li></ul><button className="cp-primary" disabled={locked||!p.pages.length||p.pages.some(x=>!x.image_id)} onClick={()=>void downloadProduct()}><Download size={16}/>下载完整商品交付包</button></div><div className="cp-panel cp-companion-panel"><div className="cp-panel-title"><h2>可选配套文件</h2></div><section className="cp-companion-card"><div><h3>教学设计与逐页讲稿</h3><p>生成两个可编辑的 Word 文件，并自动放进商品交付包；重新生成会覆盖上一版。</p></div><button disabled={locked||!p.outline_confirmed} onClick={()=>void start('companions')}><Sparkles size={16}/>{p.companions?'更新配套 Word':'生成2个配套 Word'}</button>{p.companions&&<><div className="cp-file-actions"><button onClick={()=>void downloadWord('lesson_plan')}><Download size={15}/>教学设计.docx</button><button onClick={()=>void downloadWord('script')}><Download size={15}/>逐页讲稿.docx</button></div><div className="cp-companions"><details><summary>预览教学设计</summary><pre>{p.companions.lesson_plan}</pre></details><details><summary>预览逐页讲稿</summary><pre>{p.companions.script}</pre></details></div></>}</section><section className="cp-companion-card"><div><h3>商品上架文案</h3><p>根据实际交付文件生成商品标题和详情，用于发布商品，不会修改课件内容。</p></div><button disabled={locked||!p.pages.some(x=>x.image_id)} onClick={()=>void start('packaging')}><Sparkles size={16}/>{p.packaging?'更新上架文案':'生成上架文案'}</button>{p.packaging&&<div className="cp-package-copy"><h3>{p.packaging.title}</h3><p>{p.packaging.description}</p><button onClick={()=>void copyListing()}>复制标题与详情</button></div>}</section></div></div>}
    {preview&&<div className="cp-lightbox" role="dialog" aria-label="页面大图" aria-modal="true" onClick={()=>setPreview('')}><button autoFocus onClick={()=>setPreview('')} onKeyDown={e=>{if(e.key==='Escape')setPreview('');}}>关闭</button><img src={preview} alt="页面完整预览"/></div>}
  </section>;
}
