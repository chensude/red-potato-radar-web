import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, FileText, FolderOpen, ImagePlus, LoaderCircle, Package, Pencil, Plus, Sparkles, Trash2, Upload, Users } from 'lucide-react';
import { api, dateTime } from './api';
import { Modal } from './components';
import { usePublishingGuard } from './usePublishingGuard';
import './product-studio.css';

export type StudioMaterial = {id:string; name:string; mime:string; size:number; created_at:string};
export type StudioProduct = {id:string; title:string; audience:string; deliverables:string; status:'preparing'|'ready'; version:number; cover_id:string|null; material_count:number; draft_count:number; updated_at:string};
export type StudioProductDetail = StudioProduct & {materials:StudioMaterial[]; drafts:{id:number;title:string;angle:string;version:number;updated_at:string}[]};
export const materialUrl = (id:string) => '/api/studio/materials/' + encodeURIComponent(id);
const sizeLabel = (bytes:number) => bytes < 1024*1024 ? `${Math.max(1,Math.round(bytes/1024))} KB` : `${(bytes/1024/1024).toFixed(1)} MB`;

export function ProductArtwork({product, large=false}:{product:Pick<StudioProduct,'title'|'cover_id'>;large?:boolean}) {
  return product.cover_id ? <img className="ps-artwork" src={materialUrl(product.cover_id)} alt={product.title} loading="lazy"/> :
    <div className={'ps-artwork ps-artwork-empty'+(large?' ps-artwork-large':'')}><Package size={large?42:28}/><span>添加自己的产品样张</span></div>;
}

function ProductEditor({product,close,saved}:{product?:StudioProductDetail;close:()=>void;saved:(product:StudioProductDetail)=>void}) {
  const [title,setTitle] = useState(product?.title||'');
  const [audience,setAudience] = useState(product?.audience||'');
  const [deliverables,setDeliverables] = useState(product?.deliverables||'');
  const [status,setStatus] = useState<'preparing'|'ready'>(product?.status||'preparing');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const changed=title!==(product?.title||'')||audience!==(product?.audience||'')||deliverables!==(product?.deliverables||'')||status!==(product?.status||'preparing');
  const guard=usePublishingGuard(changed,busy,'产品资料还没保存，确认离开？');
  function cancel(){if(!busy&&(!changed||window.confirm('产品资料还没保存，确认关闭？')))close();}
  async function save(){setBusy(true);setError('');try{const value=await api<{product:StudioProductDetail}>('/studio/product-save',{id:product?.id,expected_version:product?.version,title,audience,deliverables,status});guard.release();saved(value.product);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <Modal title={product?'编辑产品资料':'添加自己的产品'} close={cancel} compact><form className="ps-editor" onSubmit={e=>{e.preventDefault();void save();}}>
    <label>产品名称<input value={title} maxLength={160} required onChange={e=>setTitle(e.target.value)} placeholder="例如：小学期末家长会套件" autoFocus/></label>
    <label>使用人群<input value={audience} maxLength={800} onChange={e=>setAudience(e.target.value)} placeholder="谁会用它？例如小学班主任"/></label>
    <label>产品包含什么<textarea value={deliverables} maxLength={5000} rows={5} onChange={e=>setDeliverables(e.target.value)} placeholder="填写自己实际提供的资料、功能与使用方式，AI 会据此写内容"/></label>
    <label>准备状态<select value={status} onChange={e=>setStatus(e.target.value as 'preparing'|'ready')}><option value="preparing">准备中</option><option value="ready">可做内容</option></select></label>
    {error&&<div className="ps-error" role="alert">{error}</div>}
    <div className="ps-editor-actions"><button type="button" onClick={cancel} disabled={busy}>取消</button><button className="primary" disabled={busy||!title.trim()}>{busy?<LoaderCircle size={16} className="ps-spin"/>:<Check size={16}/>}保存产品</button></div>
  </form></Modal>;
}

export default function ProductStudio({initialOpportunityId,admin,notify,report,onSelect,onCreateContent,onResearch}:{initialOpportunityId?:string;admin:boolean;notify:(s:string)=>void;report:(s:string)=>void;onSelect:(id:string)=>void;onCreateContent:(id:string,noteId?:number)=>void;onResearch:(id:string)=>void}) {
  const [products,setProducts] = useState<StudioProduct[]>([]);
  const [selected,setSelected] = useState(initialOpportunityId||'');
  const [detail,setDetail] = useState<StudioProductDetail|null>(null);
  const [filter,setFilter] = useState('all');
  const [tab,setTab] = useState<'materials'|'drafts'>('materials');
  const [loading,setLoading] = useState(true);
  const [detailLoading,setDetailLoading] = useState(false);
  const [editor,setEditor] = useState<'new'|'edit'|null>(null);
  const [busy,setBusy] = useState('');
  const [error,setError] = useState('');
  const [preview,setPreview] = useState<StudioMaterial|null>(null);
  const fileInput = useRef<HTMLInputElement>(null), imageInput = useRef<HTMLInputElement>(null);
  const fetchVersion=useRef(0);
  usePublishingGuard(false,!!busy,'资料正在上传，请等待完成');
  async function load(){try{const data=await api<{products:StudioProduct[]}>('/studio/products');setProducts(data.products);setSelected(old=>initialOpportunityId||old||data.products[0]?.id||'');setError('');}catch(e){setError((e as Error).message);}finally{setLoading(false);}}
  useEffect(()=>{void load();},[]);
  useEffect(()=>{if(initialOpportunityId)setSelected(initialOpportunityId);},[initialOpportunityId]);
  useEffect(()=>{const version=++fetchVersion.current;if(!selected){setDetail(null);return;}setDetailLoading(true);api<{product:StudioProductDetail}>('/studio/product?id='+encodeURIComponent(selected)).then(data=>{if(version===fetchVersion.current){setDetail(data.product);setError('');}}).catch(e=>{if(version===fetchVersion.current){setDetail(null);setError(e.message);}}).finally(()=>{if(version===fetchVersion.current)setDetailLoading(false);});},[selected]);
  const visible=products.filter(p=>filter==='all'||p.status===filter);
  const images=detail?.materials.filter(m=>m.mime.startsWith('image/'))||[];
  const files=detail?.materials.filter(m=>!m.mime.startsWith('image/'))||[];
  function updateProduct(product:StudioProductDetail){setDetail(product);setSelected(product.id);setProducts(old=>[product,...old.filter(p=>p.id!==product.id)]);}
  async function upload(files:FileList|null){if(!files?.length||!detail||busy)return;const pid=detail.id;setBusy('正在上传');try{for(const file of Array.from(files)){if(file.size>8*1024*1024)throw new Error(file.name+' 超过 8 MB');setBusy('上传 '+file.name);const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('读取文件失败'));reader.readAsDataURL(file);});const result=await api<{product:StudioProductDetail}>('/studio/material-upload',{product_id:pid,name:file.name,data});if(selected===pid)updateProduct(result.product);}notify('资料已保存');}catch(e){report((e as Error).message);}finally{setBusy('');if(fileInput.current)fileInput.current.value='';if(imageInput.current)imageInput.current.value='';}}
  async function remove(material:StudioMaterial){if(!detail||!window.confirm(`移除“${material.name}”？服务器上的这份资料会被删除，请确认本地有备份。`))return;setBusy('正在移除');try{const data=await api<{product:StudioProductDetail}>('/studio/material-remove',{product_id:detail.id,id:material.id});updateProduct(data.product);notify('已移除资料，其他产品和研究数据不受影响');}catch(e){report((e as Error).message);}finally{setBusy('');}}
  return <section className="product-studio">
    <header className="ps-page-heading"><div><h1>我的产品</h1><p>把选中的方向，做成自己的交付物</p></div>{admin&&<button className="primary" onClick={()=>setEditor('new')}><Plus size={18}/>添加产品</button>}</header>
    {error&&<div className="ps-error" role="alert">{error}<button onClick={()=>void load()}>重试</button></div>}
    {loading?<div className="ps-loading"><LoaderCircle className="ps-spin"/>正在读取产品</div>:products.length===0?<div className="ps-zero"><div className="ps-zero-icon"><Package size={40}/></div><h2>把第一个想做的产品放在这里</h2><p>选品时点击“确定试做”，或直接添加你已有的产品。</p>{admin&&<button className="primary" onClick={()=>setEditor('new')}><Plus size={17}/>添加我的产品</button>}</div>:<div className="ps-workspace">
      <aside className="ps-product-list"><div className="ps-filter" aria-label="产品状态">{[['all','全部'],['preparing','准备中'],['ready','可做内容']].map(([value,label])=><button key={value} className={filter===value?'active':''} onClick={()=>setFilter(value)}>{label}<span>{products.filter(p=>value==='all'||p.status===value).length}</span></button>)}</div>
        <div className="ps-product-scroll">{visible.map(product=><button className={'ps-product-card'+(selected===product.id?' selected':'')} onClick={()=>{if(!busy){setSelected(product.id);setTab('materials');onSelect(product.id);}}} key={product.id} aria-pressed={selected===product.id} disabled={!!busy}><ProductArtwork product={product}/><div className="ps-card-caption"><h3>{product.title}</h3><span className={'ps-status '+product.status}>{product.status==='ready'?'可做内容':'准备中'}</span></div></button>)}{!visible.length&&<div className="ps-inline-empty">这个状态还没有产品</div>}</div>
      </aside>
      <main className="ps-detail">{detailLoading?<div className="ps-loading"><LoaderCircle className="ps-spin"/>正在读取资料</div>:detail&&<>
        <div className="ps-product-hero"><div className="ps-hero-art"><ProductArtwork product={detail} large/>{!detail.cover_id&&admin&&<button onClick={()=>imageInput.current?.click()} disabled={!!busy}><ImagePlus size={16}/>添加样张</button>}</div><div className="ps-hero-content"><span className={'ps-status '+detail.status}>{detail.status==='ready'?'可做内容':'准备中'}</span><h2>{detail.title}</h2><p><Users size={17}/>{detail.audience||'还未填写使用人群'}</p><p><FileText size={17}/>{detail.deliverables||'添加实际交付内容后，就能开始做图文'}</p><div className="ps-hero-actions">{admin&&<button className="primary" onClick={()=>onCreateContent(detail.id)} disabled={!!busy}><Sparkles size={17}/>生成推广图文</button>}<button className="ps-link" onClick={()=>onResearch(detail.id)}>查看选品依据<ArrowUpRight size={15}/></button></div></div></div>
        <div className="ps-detail-tabs"><button className={tab==='materials'?'active':''} onClick={()=>setTab('materials')}>产品资料</button><button className={tab==='drafts'?'active':''} onClick={()=>setTab('drafts')}>已生成内容 {detail.drafts.length||''}</button></div>
        {tab==='materials'?<div className="ps-material-panel"><div className="ps-section-heading"><h3>我的交付文件</h3>{admin&&<button onClick={()=>fileInput.current?.click()} disabled={!!busy}><Upload size={15}/>上传文件</button>}</div>
          <div className="ps-files">{files.length?files.map(file=><div className="ps-file-row" key={file.id}><div className={'ps-file-icon '+file.name.split('.').pop()?.toLowerCase()}><FileText size={22}/></div><strong>{file.name}</strong><span>{sizeLabel(file.size)}</span><a className="ps-small-button" href={materialUrl(file.id)} download={file.name}>下载</a>{admin&&<button className="ps-icon-button" aria-label={'移除 '+file.name} onClick={()=>void remove(file)} disabled={!!busy}><Trash2 size={15}/></button>}</div>):<div className="ps-file-empty"><FolderOpen size={24}/><span>上传你实际交付的 PPT、Word、PDF 等文件</span></div>}</div>
          <div className="ps-section-heading ps-sample-heading"><h3>可用于内容的样张</h3><span>{images.length} 张</span></div><div className="ps-samples">{images.map(m=><div className="ps-sample" key={m.id}><button onClick={()=>setPreview(m)} title={m.name}><img src={materialUrl(m.id)} alt={m.name} loading="lazy"/></button>{admin&&<button className="ps-sample-remove" title="移除样张" aria-label={'移除 '+m.name} onClick={()=>void remove(m)} disabled={!!busy}><Trash2 size={13}/></button>}</div>)}{admin&&<button className="ps-sample-add" onClick={()=>imageInput.current?.click()} disabled={!!busy}><Plus size={28}/><span>添加样张</span></button>}</div>
          <div className="ps-product-facts"><div><span>使用人群</span><strong>{detail.audience||'待填写'}</strong></div><div><span>产品包含</span><strong>{detail.deliverables||'待填写'}</strong></div>{admin&&<button className="ps-icon-button" aria-label="编辑产品资料" onClick={()=>setEditor('edit')}><Pencil size={17}/></button>}</div>
          {busy&&<div className="ps-progress" role="status"><LoaderCircle size={15} className="ps-spin"/>{busy}</div>}
        </div>:<div className="ps-drafts">{detail.drafts.length?detail.drafts.map(d=><button className="ps-draft-row" key={d.id} onClick={()=>onCreateContent(detail.id,d.id)}><div className="ps-draft-icon"><FileText size={24}/></div><div><strong>{d.title}</strong><span>{d.angle} · {dateTime(d.updated_at)}</span></div><ArrowUpRight size={18}/></button>):<div className="ps-inline-empty"><Sparkles size={26}/><p>这个产品还没有图文</p>{admin&&<button onClick={()=>onCreateContent(detail.id)}>开始做内容</button>}</div>}</div>}
      </>}</main>
    </div>}
    <input type="file" ref={fileInput} className="ps-hidden-input" multiple accept=".pdf,.pptx,.docx,.xlsx,.png,.jpg,.jpeg,.webp" onChange={e=>void upload(e.target.files)}/><input type="file" ref={imageInput} className="ps-hidden-input" multiple accept=".png,.jpg,.jpeg,.webp" onChange={e=>void upload(e.target.files)}/>
    {editor&&<ProductEditor product={editor==='edit'&&detail?detail:undefined} close={()=>setEditor(null)} saved={product=>{updateProduct(product);setEditor(null);onSelect(product.id);notify('产品资料已保存');}}/>}
    {preview&&<Modal title={preview.name} close={()=>setPreview(null)}><img className="ps-material-preview" src={materialUrl(preview.id)} alt={preview.name}/></Modal>}
  </section>;
}
