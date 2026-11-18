import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Download, FileText, FolderOpen, ImagePlus, Layers3, LoaderCircle, Package, Pencil, Plus, Search, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { api, dateTime } from './api';
import { Modal } from './components';
import { confirmAction } from './ConfirmDialog';
import { usePublishingGuard } from './usePublishingGuard';
import { fileFormat, formatLabel, IMAGE_FILE_ACCEPT, matchesProduct, PRODUCT_FILE_ACCEPT, productFormats, replaceLibraryProduct, validateProductFiles } from './productLibraryData';
import type { LibraryFilter } from './productLibraryData';
import './product-studio.css';
import './product-library.css';

export type StudioMaterial = {id:string; name:string; mime:string; size:number; created_at:string};
export type StudioProduct = {id:string; title:string; audience:string; deliverables:string; status:'preparing'|'ready'; version:number; cover_id:string|null; material_count:number; draft_count:number; updated_at:string; formats?:string[]; file_names?:string[]};
export type StudioProductDetail = StudioProduct & {materials:StudioMaterial[]; drafts:{id:number;title:string;angle:string;version:number;updated_at:string}[]};
export const materialUrl = (id:string) => '/api/studio/materials/' + encodeURIComponent(id);
const sizeLabel = (bytes:number) => bytes < 1024*1024 ? `${Math.max(1,Math.round(bytes/1024))} KB` : `${(bytes/1024/1024).toFixed(1)} MB`;
type ArtworkProduct = Pick<StudioProduct,'title'|'cover_id'> & Partial<Pick<StudioProduct,'formats'|'file_names'>>;

export function ProductArtwork({product,large=false}:{product:ArtworkProduct;large?:boolean}) {
  const [failed,setFailed]=useState(false);
  useEffect(()=>setFailed(false),[product.cover_id]);
  if(product.cover_id&&!failed)return <img className="ps-artwork pl-artwork" src={materialUrl(product.cover_id)} alt={product.title+'的展示素材'} loading="lazy" onError={()=>setFailed(true)}/>;
  const formats=productFormats(product),tone=formats.includes('pptx')?'slides':formats.some(format=>['png','jpg','jpeg','webp'].includes(format))?'images':'documents';
  return <div className={'ps-artwork pl-artwork pl-file-cover '+tone+(large?' pl-file-cover-large':'')} aria-label={product.title+'，文件封面，非产品样张'}>
    <div className="pl-cover-ornament" aria-hidden="true"><Layers3 size={large?64:48} strokeWidth={1}/></div>
    <div className="pl-cover-content"><span className="pl-cover-label">文件封面</span><strong>{product.title}</strong><span className="pl-cover-format">{formatLabel(product)}</span></div>
  </div>;
}

async function readFile(file:File) {
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result).split(',')[1]);
    reader.onerror=()=>reject(new Error('读取 '+file.name+' 失败'));
    reader.onabort=()=>reject(new Error('文件读取已取消'));
    reader.readAsDataURL(file);
  });
}

function ProductEditor({product,close,saved}:{product?:StudioProductDetail;close:()=>void;saved:(product:StudioProductDetail)=>void}) {
  const importing=!product;
  const [title,setTitle]=useState(product?.title||''),[audience,setAudience]=useState(product?.audience||''),[deliverables,setDeliverables]=useState(product?.deliverables||'');
  const [files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const input=useRef<HTMLInputElement>(null),saving=useRef(false);
  const changed=title!==(product?.title||'')||audience!==(product?.audience||'')||deliverables!==(product?.deliverables||'')||files.length>0;
  const guard=usePublishingGuard(changed,!!busy,'产品资料还没保存，确认离开？');
  async function cancel(){if(saving.current)return;if(changed&&!await confirmAction('当前产品资料还没有保存，关闭后这些修改会丢失。',{title:'放弃未保存的修改？',confirmLabel:'放弃修改',tone:'danger'}))return;close();}
  function addFiles(incoming:FileList|null){
    if(!incoming||saving.current)return;
    const next=[...files];
    for(const file of Array.from(incoming))if(!next.some(other=>other.name===file.name&&other.size===file.size&&other.lastModified===file.lastModified))next.push(file);
    const issue=validateProductFiles(next);
    if(issue)setError(issue);else{setFiles(next);setError('');}
    if(input.current)input.current.value='';
  }
  async function save(){
    if(saving.current||!title.trim())return;
    const issue=importing?validateProductFiles(files):'';
    if(issue){setError(issue);return;}
    saving.current=true;setBusy(importing?'正在读取文件':'正在保存');setError('');
    try{
      let value:{product:StudioProductDetail};
      if(importing){
        const payload=[];
        for(const file of files){if(!guard.mounted.current)return;setBusy('读取 '+file.name);payload.push({name:file.name,data:await readFile(file)});}
        if(!guard.mounted.current)return;
        setBusy('正在导入产品');
        value=await api<{product:StudioProductDetail}>('/studio/product-import',{title:title.trim(),audience,deliverables,files:payload});
      }else{
        value=await api<{product:StudioProductDetail}>('/studio/product-save',{id:product.id,expected_version:product.version,title:title.trim(),audience,deliverables,status:product.status});
      }
      if(guard.mounted.current){guard.release();saved(value.product);}
    }catch(e){if(guard.mounted.current)setError((e as Error).message);}
    finally{saving.current=false;if(guard.mounted.current)setBusy('');}
  }
  return <Modal title={importing?'导入已有产品':'编辑产品信息'} close={cancel} compact><form className="pl-editor" onSubmit={e=>{e.preventDefault();void save();}}>
    <label>产品名称 <span className="pl-required">*</span><input value={title} maxLength={160} required disabled={!!busy} onChange={e=>setTitle(e.target.value)} placeholder="例如：小学期末家长会套件" autoFocus/></label>
    {importing&&<div className="pl-import-section"><div className="pl-field-heading">产品文件 <span className="pl-required">*</span><small>{files.length}/20</small></div>
      <button className="pl-import-drop" type="button" onClick={()=>input.current?.click()} disabled={!!busy}><Upload size={26}/><strong>{files.length?'继续添加文件':'选择已有文件'}</strong><span>PPTX、DOCX、PDF、XLSX、图片</span><small>单个 8 MB · 本次合计 24 MB</small></button>
      <input type="file" ref={input} hidden multiple accept={PRODUCT_FILE_ACCEPT} onChange={e=>addFiles(e.target.files)}/>
      {!!files.length&&<ul className="pl-import-files">{files.map((file,index)=><li key={file.name+'-'+index}><FileText size={17}/><span title={file.name}>{file.name}</span><small>{sizeLabel(file.size)}</small><button type="button" aria-label={'不导入 '+file.name} disabled={!!busy} onClick={()=>{setFiles(old=>old.filter((_,i)=>i!==index));setError('');}}><X size={15}/></button></li>)}</ul>}
    </div>}
    <details className="pl-optional" open={!importing||undefined}><summary>补充产品信息 <span>选填</span></summary><div>
      <label>使用人群<input value={audience} maxLength={800} disabled={!!busy} onChange={e=>setAudience(e.target.value)} placeholder="例如：小学班主任"/></label>
      <label>产品包含什么<textarea value={deliverables} maxLength={5000} rows={3} disabled={!!busy} onChange={e=>setDeliverables(e.target.value)} placeholder="填写实际包含的内容，供 AI 做笔记时参考"/></label>
    </div></details>
    {error&&<div className="pl-error" role="alert">{error}</div>}
    <div className="pl-editor-actions"><button type="button" onClick={cancel} disabled={!!busy}>取消</button><button className="pl-primary" disabled={!!busy||!title.trim()||(importing&&!files.length)}>{busy?<LoaderCircle size={16} className="pl-spin"/>:importing?<Upload size={16}/>:<Check size={16}/>}<span>{busy||(importing?'导入产品':'保存信息')}</span></button></div>
  </form></Modal>;
}

export default function ProductStudio({initialOpportunityId,admin,notify,report,onSelect,onCreateContent}:{initialOpportunityId?:string;admin:boolean;notify:(s:string)=>void;report:(s:string)=>void;onSelect:(id:string)=>void;onCreateContent:(id:string,noteId?:number)=>void;onResearch:(id:string)=>void}) {
  const [products,setProducts]=useState<StudioProduct[]>([]),[selected,setSelected]=useState(''),[detail,setDetail]=useState<StudioProductDetail|null>(null);
  const [filter,setFilter]=useState<LibraryFilter>('all'),[query,setQuery]=useState(''),[tab,setTab]=useState<'files'|'images'|'drafts'>('files');
  const [loading,setLoading]=useState(true),[detailLoading,setDetailLoading]=useState(false),[detailRevision,setDetailRevision]=useState(0),[editor,setEditor]=useState<'import'|StudioProductDetail|null>(null);
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[preview,setPreview]=useState<StudioMaterial|null>(null);
  const fileInput=useRef<HTMLInputElement>(null),imageInput=useRef<HTMLInputElement>(null),detailPanel=useRef<HTMLElement>(null);
  const selectedRef=useRef(''),productsRef=useRef<StudioProduct[]>([]),initialRef=useRef(initialOpportunityId),fetchVersion=useRef(0),listVersion=useRef(0),mutating=useRef(false);
  const guard=usePublishingGuard(false,!!busy,'文件正在保存，请等待完成');
  initialRef.current=initialOpportunityId;
  function storeProducts(next:StudioProduct[]){productsRef.current=next;setProducts(next);}
  function selectProduct(id:string,updateRoute=false){
    ++fetchVersion.current;selectedRef.current=id;setSelected(id);setDetailRevision(old=>old+1);setDetail(null);setDetailLoading(!!id);setPreview(null);setTab('files');
    if(updateRoute)onSelect(id);
  }
  async function load(){
    const version=++listVersion.current;setLoading(true);
    try{
      const data=await api<{products:StudioProduct[]}>('/studio/products');
      if(!guard.mounted.current||version!==listVersion.current)return;
      const next=data.products.filter(product=>product.material_count>0);storeProducts(next);
      const desired=[selectedRef.current,initialRef.current,next[0]?.id].find(id=>id&&next.some(product=>product.id===id))||'';
      selectProduct(desired);setError('');
    }catch(e){if(guard.mounted.current&&version===listVersion.current)setError((e as Error).message);}
    finally{if(guard.mounted.current&&version===listVersion.current)setLoading(false);}
  }
  useEffect(()=>{void load();return()=>{++listVersion.current;++fetchVersion.current;};},[]);
  useEffect(()=>{
    if(initialOpportunityId&&initialOpportunityId!==selectedRef.current&&productsRef.current.some(product=>product.id===initialOpportunityId)&&!mutating.current)selectProduct(initialOpportunityId);
  },[initialOpportunityId]);
  useEffect(()=>{
    const version=++fetchVersion.current;
    if(!selected){setDetail(null);setDetailLoading(false);return;}
    setDetailLoading(true);
    api<{product:StudioProductDetail}>('/studio/product?id='+encodeURIComponent(selected)).then(data=>{
      if(guard.mounted.current&&version===fetchVersion.current&&selectedRef.current===selected){
        if(data.product.material_count<=0){const next=productsRef.current.filter(product=>product.id!==selected);storeProducts(next);selectProduct(next[0]?.id||'');}
        else{setDetail(data.product);setError('');}
      }
    }).catch(e=>{if(guard.mounted.current&&version===fetchVersion.current){setDetail(null);setError(e.message);}})
      .finally(()=>{if(guard.mounted.current&&version===fetchVersion.current)setDetailLoading(false);});
    return()=>{++fetchVersion.current;};
  },[selected,detailRevision]);
  function applyProduct(product:StudioProductDetail,select=false){
    if(!guard.mounted.current)return;
    ++listVersion.current;setLoading(false);
    const next=replaceLibraryProduct(productsRef.current,product);storeProducts(next);
    if(product.material_count<=0){
      if(selectedRef.current===product.id)selectProduct(next[0]?.id||'');
    }else if(select||selectedRef.current===product.id){
      ++fetchVersion.current;selectedRef.current=product.id;setSelected(product.id);setDetail(product);setDetailLoading(false);
    }
  }
  async function upload(incoming:FileList|null){
    if(!incoming?.length||!detail||detail.id!==selectedRef.current||mutating.current)return;
    const files=Array.from(incoming),pid=detail.id,issue=validateProductFiles(files,false,detail.materials);
    if(fileInput.current)fileInput.current.value='';if(imageInput.current)imageInput.current.value='';
    if(issue){report(issue);return;}
    mutating.current=true;++fetchVersion.current;setBusy('正在上传');let saved=0;
    try{
      for(const file of files){
        if(!guard.mounted.current)break;
        setBusy('上传 '+file.name);
        const data=await readFile(file);
        if(!guard.mounted.current)break;
        const result=await api<{product:StudioProductDetail}>('/studio/material-upload',{product_id:pid,name:file.name,data});
        saved++;applyProduct(result.product);
      }
      if(guard.mounted.current)notify(saved+' 个文件已保存');
    }catch(e){if(guard.mounted.current)report((saved?saved+' 个文件已保存；':'')+(e as Error).message);}
    finally{mutating.current=false;if(guard.mounted.current)setBusy('');}
  }
  async function remove(material:StudioMaterial){
    if(!detail||detail.id!==selectedRef.current||mutating.current)return;
    const message=detail.materials.length===1?'这是最后一个文件。移除后，此产品将不再显示在产品库，已有笔记与研究记录仍会保留。':'已保存的这份文件将被删除，请确认本地有备份。';
    if(!await confirmAction(message,{title:'移除“'+material.name+'”？',confirmLabel:'移除文件',tone:'danger'}))return;
    const pid=detail.id;mutating.current=true;++fetchVersion.current;setBusy('正在移除');
    try{
      const result=await api<{product:StudioProductDetail}>('/studio/material-remove',{product_id:pid,id:material.id});
      if(guard.mounted.current){applyProduct(result.product);setPreview(null);notify('文件已移除');}
    }catch(e){if(guard.mounted.current)report((e as Error).message);}
    finally{mutating.current=false;if(guard.mounted.current)setBusy('');}
  }
  function choose(product:StudioProduct,scroll=false){
    if(mutating.current)return;
    if(selectedRef.current!==product.id)selectProduct(product.id,true);else setTab('files');
    if(scroll)detailPanel.current?.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'nearest'});
  }
  const visible=products.filter(product=>matchesProduct(product,filter,query)),images=detail?.materials.filter(material=>material.mime.startsWith('image/'))||[];
  const filters:[LibraryFilter,string][]=[['all','全部'],['slides','PPT 课件'],['documents','文档资料'],['images','图片素材']];
  const fileRows=detail?.materials||[];
  const detailReady=detail?.id===selected&&!detailLoading;
  return <section className="product-library">
    <header className="pl-heading"><div><h1>产品库</h1><p>存放真正能交付的文件与样张</p></div>{admin&&<button className="pl-primary" disabled={!!busy} onClick={()=>setEditor('import')}><Plus size={18}/>导入已有产品</button>}</header>
    {error&&<div className="pl-error" role="alert"><span>{error}</span><button disabled={!!busy} onClick={()=>void load()}>重试</button></div>}
    {loading?<div className="pl-loading" role="status"><LoaderCircle className="pl-spin" size={22}/>正在读取产品</div>:products.length===0?<div className="pl-empty-library">
      <div className="pl-empty-art" aria-hidden="true"><div className="pl-empty-sheet"><FileText size={38}/><i/><i/></div><div className="pl-empty-badge"><Package size={24}/></div></div>
      <h2>把你的第一个产品放进来</h2><p>上传已有的课件、文档或图片，随时查看，也能交给 AI 做笔记。</p>{admin&&<button className="pl-primary" onClick={()=>setEditor('import')}><Upload size={17}/>导入已有产品</button>}<span className="pl-empty-formats">PPTX · DOCX · PDF · XLSX · 图片</span>
    </div>:<div className="pl-workspace">
      <div className="pl-collection"><div className="pl-collection-toolbar"><div className="pl-filters" aria-label="按文件格式筛选">{filters.map(([value,label])=><button key={value} className={filter===value?'active':''} aria-pressed={filter===value} onClick={()=>setFilter(value)}>{label}</button>)}</div><label className="pl-search"><Search size={17}/><input aria-label="搜索产品或文件" placeholder="搜索产品或文件" value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button onClick={()=>setQuery('')} aria-label="清空搜索"><X size={14}/></button>}</label></div>
        <div className="pl-grid">{visible.map(product=><article key={product.id} className={'pl-card'+(selected===product.id?' selected':'')}>
          <button className="pl-card-cover" onClick={()=>choose(product)} disabled={!!busy} aria-label={'查看 '+product.title} aria-pressed={selected===product.id}><ProductArtwork product={product}/><span className="pl-format-badge" title={formatLabel(product)}>{formatLabel(product)}</span></button>
          <div className="pl-card-copy"><h2><button onClick={()=>choose(product)} disabled={!!busy}>{product.title}</button></h2><div className="pl-card-meta"><span>{product.audience||formatLabel(product)}</span><span>{product.material_count} 个文件</span></div>
            <div className="pl-card-files" title={product.file_names?.join('、')}><FileText size={14}/><span>{product.file_names?.slice(0,2).join(' · ')||'查看已保存文件'}</span></div>
            <div className="pl-card-actions"><button onClick={()=>choose(product,true)} disabled={!!busy}>查看文件</button>{admin&&<button className="pl-primary" disabled={!!busy} onClick={()=>onCreateContent(product.id)}>用它做笔记</button>}</div>
          </div>
        </article>)}</div>
        {!visible.length&&<div className="pl-filter-empty"><Search size={28}/><strong>没有找到匹配的产品</strong><button onClick={()=>{setQuery('');setFilter('all');}}>查看全部产品</button></div>}
        <p className="pl-library-count">{visible.length} 个产品{visible.length!==products.length?' / 共 '+products.length+' 个':''}</p>
      </div>
      <aside className="pl-detail" ref={detailPanel} aria-label="产品详情">{detailLoading?<div className="pl-loading" role="status"><LoaderCircle className="pl-spin" size={22}/>正在读取文件</div>:detailReady&&detail?<>
        <div className="pl-detail-cover"><ProductArtwork product={detail} large/></div>
        <div className="pl-detail-heading"><div><h2>{detail.title}</h2><span>{detail.material_count} 个文件 · {dateTime(detail.updated_at)} 更新</span></div>{admin&&<button className="pl-icon-button" onClick={()=>setEditor(detail)} disabled={!!busy} title="编辑产品信息" aria-label="编辑产品信息"><Pencil size={16}/></button>}</div>
        <div className="pl-tabs" role="tablist" aria-label="产品资料"><button id="pl-tab-files" role="tab" aria-controls="pl-panel" aria-selected={tab==='files'} className={tab==='files'?'active':''} onClick={()=>setTab('files')}>文件</button><button id="pl-tab-images" role="tab" aria-controls="pl-panel" aria-selected={tab==='images'} className={tab==='images'?'active':''} onClick={()=>setTab('images')}>展示素材{images.length>0&&<small>{images.length}</small>}</button><button id="pl-tab-drafts" role="tab" aria-controls="pl-panel" aria-selected={tab==='drafts'} className={tab==='drafts'?'active':''} onClick={()=>setTab('drafts')}>关联笔记{detail.drafts.length>0&&<small>{detail.drafts.length}</small>}</button></div>
        <div className="pl-tab-panel" id="pl-panel" role="tabpanel" aria-labelledby={'pl-tab-'+tab}>
          {tab==='files'?<>
            <div className="pl-files">{fileRows.map(file=><div className="pl-file-row" key={file.id}><div className={'pl-file-icon '+fileFormat(file.name)}><FileText size={21}/><span>{fileFormat(file.name).toUpperCase()}</span></div><div className="pl-file-description"><strong title={file.name}>{file.name}</strong><span>{sizeLabel(file.size)}</span></div><a href={materialUrl(file.id)} download={file.name} aria-label={'下载 '+file.name} title={'下载 '+file.name}><Download size={17}/></a>{admin&&<button className="pl-icon-button pl-remove" aria-label={'移除 '+file.name} title={'移除 '+file.name} onClick={()=>void remove(file)} disabled={!!busy}><Trash2 size={15}/></button>}</div>)}</div>
            {(detail.audience||detail.deliverables)&&<dl className="pl-facts">{detail.audience&&<><dt>适用人群</dt><dd>{detail.audience}</dd></>}{detail.deliverables&&<><dt>产品包含</dt><dd>{detail.deliverables}</dd></>}</dl>}
            {admin&&<button className="pl-upload-more" onClick={()=>fileInput.current?.click()} disabled={!!busy}><Upload size={16}/>添加文件</button>}
            {images.length>0&&<div className="pl-mini-samples"><div><h3>展示素材</h3><button onClick={()=>setTab('images')}>查看全部<ArrowUpRight size={14}/></button></div><div>{images.slice(0,2).map(material=><button key={material.id} onClick={()=>setPreview(material)} aria-label={'查看 '+material.name}><img src={materialUrl(material.id)} alt={material.name} loading="lazy"/></button>)}</div></div>}
          </>:tab==='images'?<>
            <div className="pl-panel-heading"><span>{images.length} 张真实素材</span>{admin&&<button onClick={()=>imageInput.current?.click()} disabled={!!busy}><ImagePlus size={15}/>添加素材</button>}</div>
            {images.length?<div className="pl-images">{images.map(material=><div className="pl-image-item" key={material.id}><button className="pl-image-preview" onClick={()=>setPreview(material)}><img src={materialUrl(material.id)} alt={material.name} loading="lazy"/></button><div><span title={material.name}>{material.name}</span><a href={materialUrl(material.id)} download={material.name} aria-label={'下载 '+material.name}><Download size={14}/></a>{admin&&<button className="pl-icon-button" disabled={!!busy} onClick={()=>void remove(material)} aria-label={'移除 '+material.name}><Trash2 size={14}/></button>}</div></div>)}</div>:<div className="pl-panel-empty"><ImagePlus size={31}/><strong>还没有展示素材</strong><span>添加真实样张或使用效果图</span></div>}
          </>:detail.drafts.length?<div className="pl-drafts">{detail.drafts.map(draft=><button key={draft.id} disabled={!!busy} onClick={()=>onCreateContent(detail.id,draft.id)}><span className="pl-draft-symbol"><FileText size={21}/></span><span><strong>{draft.title||'未命名笔记'}</strong><small>{draft.angle} · {dateTime(draft.updated_at)}</small></span><ArrowUpRight size={16}/></button>)}</div>:<div className="pl-panel-empty"><Sparkles size={30}/><strong>这个产品还没有笔记</strong><span>生成后会保存在这里</span></div>}
        </div>
        {busy&&<div className="pl-progress" role="status"><LoaderCircle size={15} className="pl-spin"/><span>{busy}</span></div>}
        {admin&&<div className="pl-detail-action"><button className="pl-primary" onClick={()=>onCreateContent(detail.id)} disabled={!!busy}><Sparkles size={16}/>用这个产品做笔记</button></div>}
      </>:<div className="pl-panel-empty"><FolderOpen size={30}/><span>选择一个产品，查看文件</span></div>}</aside>
    </div>}
    <input type="file" ref={fileInput} hidden multiple accept={PRODUCT_FILE_ACCEPT} onChange={e=>void upload(e.target.files)}/><input type="file" ref={imageInput} hidden multiple accept={IMAGE_FILE_ACCEPT} onChange={e=>void upload(e.target.files)}/>
    {editor&&<ProductEditor product={editor==='import'?undefined:editor} close={()=>setEditor(null)} saved={product=>{applyProduct(product,true);setEditor(null);setTab('files');setFilter('all');setQuery('');onSelect(product.id);notify(editor==='import'?'产品与文件已导入':'产品信息已保存');}}/>}
    {preview&&<Modal title={preview.name} close={()=>setPreview(null)}><img className="pl-material-preview" src={materialUrl(preview.id)} alt={preview.name}/></Modal>}
  </section>;
}
