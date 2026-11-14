import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Download, FileText, FolderOpen, ImageIcon, LoaderCircle, Palette, RefreshCw, Save, Sparkles } from 'lucide-react';
import { api, dateTime } from './api';
import { materialUrl, ProductArtwork } from './ProductStudio';
import type { StudioProduct, StudioProductDetail } from './ProductStudio';
import { usePublishingGuard } from './usePublishingGuard';
import './product-studio.css';

type Page = {heading:string;text:string;material_id:string};
type Content = {titles:string[];selected_title:number;body:string;tags:string[];pages:Page[];palette?:PaletteName};
type Draft = {id:number;product_id:string;content:Content;angle:string;model:string;usage:Record<string,number>;version:number;updated_at:string};
type PaletteName = 'rose'|'sage'|'sand';
const palettes:Record<PaletteName,{background:string;accent:string;ink:string;light:string}>={rose:{background:'#FFF7F8',accent:'#ED244F',ink:'#382B33',light:'#FFDDE5'},sage:{background:'#F5F6EC',accent:'#607349',ink:'#34422C',light:'#E2E7CE'},sand:{background:'#FCF5E8',accent:'#A56932',ink:'#493B2D',light:'#F0DEB9'}};

function roundRect(ctx:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,r:number,fill:string){ctx.fillStyle=fill;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();}
function drawWrapped(ctx:CanvasRenderingContext2D,text:string,x:number,y:number,maxWidth:number,lineHeight:number,maxLines:number){
  const chars=Array.from(text), lines:string[]=[];let current='';
  for(const char of chars){if(char==='\n'){lines.push(current);current='';continue;}if(current&&ctx.measureText(current+char).width>maxWidth){lines.push(current);current=char;}else current+=char;}
  if(current)lines.push(current);
  const visible=lines.slice(0,maxLines);if(lines.length>maxLines&&visible.length){let last=visible[visible.length-1];while(last&&ctx.measureText(last+'…').width>maxWidth)last=last.slice(0,-1);visible[visible.length-1]=last+'…';}
  visible.forEach((line,i)=>ctx.fillText(line,x,y+i*lineHeight));return visible.length*lineHeight;
}

async function composePage(page:Page,product:StudioProductDetail,index:number,paletteName:PaletteName):Promise<string>{
  const canvas=document.createElement('canvas');canvas.width=900;canvas.height=1200;
  const ctx=canvas.getContext('2d');if(!ctx)throw new Error('当前浏览器无法生成图片');
  const p=palettes[paletteName];ctx.fillStyle=p.background;ctx.fillRect(0,0,900,1200);
  ctx.fillStyle=p.light;ctx.beginPath();ctx.arc(840,75,245,0,Math.PI*2);ctx.fill();ctx.beginPath();ctx.arc(20,1170,160,0,Math.PI*2);ctx.fill();
  roundRect(ctx,64,62,152,44,22,p.accent);ctx.fillStyle='#ffffff';ctx.font='500 22px "Microsoft YaHei", sans-serif';ctx.fillText(index===0?'产品介绍':'产品笔记',93,92);
  ctx.fillStyle=p.ink;ctx.font='700 66px "Microsoft YaHei", sans-serif';drawWrapped(ctx,page.heading,64,190,772,86,3);
  ctx.fillStyle=p.accent;ctx.fillRect(64,430,88,7);
  ctx.font='400 24px "Microsoft YaHei", sans-serif';ctx.fillStyle=p.ink;
  const hasImage=!!page.material_id;
  drawWrapped(ctx,page.text,64,492,772,35,hasImage?4:14);
  if(hasImage){
    const image=await new Promise<HTMLImageElement>((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('样张加载失败，请刷新或重新上传后再导出'));img.src=materialUrl(page.material_id);});
    const box={x:64,y:652,w:772,h:398};roundRect(ctx,box.x-7,box.y-7,box.w+14,box.h+14,20,'#ffffff');
    const ratio=Math.min(box.w/image.naturalWidth,box.h/image.naturalHeight), w=image.naturalWidth*ratio,h=image.naturalHeight*ratio;
    ctx.save();ctx.beginPath();ctx.roundRect(box.x,box.y,box.w,box.h,14);ctx.clip();ctx.fillStyle='#ffffff';ctx.fillRect(box.x,box.y,box.w,box.h);ctx.drawImage(image,box.x+(box.w-w)/2,box.y+(box.h-h)/2,w,h);ctx.restore();
  }else{
    ctx.fillStyle=p.light;ctx.font='700 130px Georgia, serif';ctx.fillText(String(index+1).padStart(2,'0'),678,1050);
  }
  ctx.strokeStyle=p.light;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(64,1104);ctx.lineTo(836,1104);ctx.stroke();
  ctx.fillStyle=p.ink;ctx.font='500 23px "Microsoft YaHei", sans-serif';drawWrapped(ctx,product.title,64,1148,690,30,1);
  ctx.fillStyle=p.accent;ctx.font='600 23px sans-serif';ctx.fillText(String(index+1).padStart(2,'0'),797,1148);
  return canvas.toDataURL('image/png');
}

export default function ContentStudio({initialOpportunityId,initialNoteId,admin,notify,report,onSelect}:{initialOpportunityId?:string;initialNoteId?:number;admin:boolean;notify:(s:string)=>void;report:(s:string)=>void;onSelect:(id:string)=>void}) {
  const [products,setProducts]=useState<StudioProduct[]>([]),[product,setProduct]=useState<StudioProductDetail|null>(null);
  const [productId,setProductId]=useState(initialOpportunityId||'');
  const [draft,setDraft]=useState<Draft|null>(null),[content,setContent]=useState<Content|null>(null);
  const [angle,setAngle]=useState('展示产品'),[palette,setPalette]=useState<PaletteName>('rose');
  const [page,setPage]=useState(0),[images,setImages]=useState<string[]>([]);
  const [busy,setBusy]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState(''),[renderError,setRenderError]=useState('');
  const [aiReady,setAiReady]=useState(false),[editPage,setEditPage]=useState(false),[baseline,setBaseline]=useState('');
  const requestVersion=useRef(0),renderVersion=useRef(0);
  const dirty=!!content&&JSON.stringify(content)!==baseline;
  usePublishingGuard(dirty,!!busy,'图文还没保存，确认离开？');
  useEffect(()=>{let active=true;api<{products:StudioProduct[];ai_ready:boolean}>('/studio/products').then(data=>{if(active){setProducts(data.products);setAiReady(data.ai_ready);setProductId(old=>initialOpportunityId||old||data.products[0]?.id||'');setLoading(false);}}).catch(e=>{if(active){setError(e.message);setLoading(false);}});return()=>{active=false;};},[]);
  useEffect(()=>{if(initialOpportunityId)setProductId(initialOpportunityId);},[initialOpportunityId]);
  function adopt(value:Draft){setDraft(value);setContent(value.content);setBaseline(JSON.stringify(value.content));setAngle(value.angle);setPalette(value.content.palette||'rose');setPage(0);}
  useEffect(()=>{const version=++requestVersion.current;if(!productId){setProduct(null);setDraft(null);setContent(null);return;}setLoading(true);setDraft(null);setContent(null);setImages([]);api<{product:StudioProductDetail}>('/studio/product?id='+encodeURIComponent(productId)).then(async data=>{if(version!==requestVersion.current)return;setProduct(data.product);const target=initialNoteId&&data.product.drafts.some(d=>d.id===initialNoteId)?initialNoteId:data.product.drafts[0]?.id;if(target){const value=await api<{draft:Draft}>('/studio/draft?id='+target);if(version===requestVersion.current)adopt(value.draft);}setError('');}).catch(e=>{if(version===requestVersion.current)setError(e.message);}).finally(()=>{if(version===requestVersion.current)setLoading(false);});},[productId,initialNoteId]);
  const renderKey=JSON.stringify({pages:content?.pages,product:product?.title,palette});
  useEffect(()=>{const version=++renderVersion.current;setImages([]);setRenderError('');if(!content||!product)return;Promise.all(content.pages.map((p,i)=>composePage(p,product,i,palette))).then(result=>{if(version===renderVersion.current)setImages(result);}).catch(e=>{if(version===renderVersion.current)setRenderError(e.message);});},[renderKey]);
  function chooseProduct(id:string){if(busy||(dirty&&!window.confirm('图文还没保存，切换产品？')))return;setProductId(id);onSelect(id);}
  async function chooseDraft(id:number){if(busy||(dirty&&!window.confirm('图文还没保存，切换草稿？')))return;setBusy('正在读取草稿');try{const result=await api<{draft:Draft}>('/studio/draft?id='+id);adopt(result.draft);}catch(e){report((e as Error).message);}finally{setBusy('');}}
  async function generate(){if(!product||busy)return;if(dirty&&!window.confirm('当前修改还没保存，仍然生成新版本？旧的已保存版本会保留。'))return;setBusy('AI 正在写标题和正文');setError('');try{const result=await api<{draft:Draft}>('/studio/generate',{product_id:product.id,angle,palette});adopt(result.draft);const updated=await api<{product:StudioProductDetail}>('/studio/product?id='+product.id);setProduct(updated.product);notify('新版本已生成并保存');}catch(e){setError((e as Error).message);}finally{setBusy('');}}
  async function save():Promise<Draft|null>{if(!draft||!content)return null;const result=await api<{draft:Draft}>('/studio/draft-save',{id:draft.id,expected_version:draft.version,content});setDraft(result.draft);setBaseline(JSON.stringify(result.draft.content));return result.draft;}
  async function saveAction(){setBusy('正在保存');try{await save();notify('草稿已保存');}catch(e){report((e as Error).message);}finally{setBusy('');}}
  async function exportPack(){if(!draft||!content||images.length!==content.pages.length||busy)return;setBusy('正在导出图文包');try{const saved=dirty?await save():draft;if(!saved)return;const result=await api<{data:string;filename:string}>('/studio/export',{draft_id:saved.id,expected_version:saved.version,images:images.map(data=>({data:data.split(',')[1]}))});const bytes=Uint8Array.from(atob(result.data),c=>c.charCodeAt(0));const url=URL.createObjectURL(new Blob([bytes],{type:'application/zip'}));const a=document.createElement('a');a.href=url;a.download=(product?.title||'产品')+'-图文包.zip';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);notify('图文包已导出，可交给小V猫发布');}catch(e){report((e as Error).message);}finally{setBusy('');}}
  const materials=product?.materials.filter(m=>m.mime.startsWith('image/'))||[];
  const canGenerate=!!product?.audience&&!!product?.deliverables&&aiReady;
  const current=content?.pages[page];
  return <section className="product-studio content-studio"><header className="ps-page-heading"><div><h1>AI 做内容</h1><p>围绕自己的产品，生成完整图文</p></div><div className="ps-heading-actions"><button onClick={()=>void saveAction()} disabled={!admin||!draft||!dirty||!!busy}><Save size={17}/>保存草稿</button><button className="primary" disabled={!admin||!content||images.length!==content.pages.length||!!busy} onClick={()=>void exportPack()}><Download size={17}/>导出图文包</button></div></header>
    {error&&<div className="ps-error" role="alert">{error}</div>}{busy&&<div className="ps-progress" role="status"><LoaderCircle size={16} className="ps-spin"/>{busy}</div>}
    {loading?<div className="ps-loading"><LoaderCircle className="ps-spin"/>正在读取内容工作室</div>:!products.length?<div className="ps-zero"><div className="ps-zero-icon"><Sparkles size={40}/></div><h2>先有自己的产品，再做推广内容</h2><p>到“我的产品”添加交付内容和样张，就能在这里生成图文。</p></div>:<div className="cs-workspace">
      <aside className="cs-brief ps-surface"><h2>这次写什么</h2><label className="ps-sr-only" htmlFor="studio-product">选择产品</label><select id="studio-product" value={productId} onChange={e=>chooseProduct(e.target.value)} disabled={!!busy}>{products.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select>{product&&<div className="cs-product-mini"><ProductArtwork product={product}/><strong>{product.title}</strong></div>}
        <section><h3>产品素材 <span>{materials.length}</span></h3><div className="cs-material-grid">{materials.slice(0,4).map(m=><img key={m.id} src={materialUrl(m.id)} alt={m.name}/>)}</div>{!materials.length&&<p className="cs-hint">还没有样张，将生成纯文字排版图。</p>}</section>
        <section><h3>内容角度</h3><div className="cs-choice-list">{['展示产品','节省时间','解决问题'].map(value=><button key={value} onClick={()=>setAngle(value)} className={angle===value?'active':''} disabled={!!busy}><span className="cs-radio"/>{value}</button>)}</div></section>
        <section><h3>图片配色</h3><div className="cs-palettes">{([['rose','莓果白'],['sage','鼠尾草'],['sand','奶油暖白']] as [PaletteName,string][]).map(([value,label])=><button className={palette===value?'active':''} key={value} onClick={()=>{setPalette(value);if(content)setContent({...content,palette:value});}} aria-pressed={palette===value} disabled={!!busy}><span className={'cs-swatch '+value}/>{label}</button>)}</div><p className="cs-hint"><Palette size={13}/>真实样张 + 自动排版</p></section>
        {product&&product.drafts.length>0&&<section><label htmlFor="studio-history">已保存版本</label><select id="studio-history" value={draft?.id||''} onChange={e=>void chooseDraft(Number(e.target.value))} disabled={!!busy}>{product.drafts.map(d=><option key={d.id} value={d.id}>{dateTime(d.updated_at)} · {d.angle}</option>)}</select></section>}
        <div className="cs-generate"><button className={draft?'':'primary'} onClick={()=>void generate()} disabled={!admin||!canGenerate||!!busy}>{busy?<LoaderCircle size={17} className="ps-spin"/>:draft?<RefreshCw size={17}/>:<Sparkles size={17}/>} {draft?'重新生成一版':'生成完整图文'}</button><small>{!aiReady?'先在设置中配置 AI 文字模型':!product?.audience||!product?.deliverables?'先到我的产品补充人群与交付内容':'每次生成调用 1 次 AI，按配置的服务商计费'}</small></div>
      </aside>
      <main className="cs-preview ps-surface"><div className="ps-section-heading"><h2>图文预览</h2>{content&&<div className="cs-pagination"><button aria-label="上一张" disabled={page===0} onClick={()=>setPage(i=>i-1)}><ArrowLeft size={16}/></button><span>{page===0?'封面':'内容'} {page+1} / {content.pages.length}</span><button aria-label="下一张" disabled={page>=content.pages.length-1} onClick={()=>setPage(i=>i+1)}><ArrowRight size={16}/></button></div>}</div>
        {renderError?<div className="ps-error" role="alert">{renderError}</div>:images[page]?<div className="cs-image-frame"><img src={images[page]} alt={'图文第 '+(page+1)+' 页：'+current?.heading}/><button onClick={()=>setEditPage(!editPage)} disabled={!admin||!!busy}><ImageIcon size={14}/>{editPage?'收起编辑':'调整这张图'}</button></div>:<div className="cs-preview-empty"><div className="cs-blank-sheet"><ImageIcon size={36}/><span>{content?'正在排版':'你的产品，值得被看见'}</span></div><p>{content?'正在生成预览图片':'选好产品和内容角度，点击左侧生成'}</p></div>}
        {content&&<div className="cs-thumbnails">{content.pages.map((p,i)=><button key={i} className={page===i?'active':''} onClick={()=>setPage(i)} aria-label={'查看第 '+(i+1)+' 页'}>{images[i]?<img src={images[i]} alt=""/>:<div className="cs-thumbnail-loading"/>}<span>{i+1} {i===0?'封面':p.heading.slice(0,6)}</span></button>)}</div>}
        {editPage&&current&&content&&<div className="cs-page-editor"><label>这一页标题<input maxLength={48} value={current.heading} onChange={e=>setContent({...content,pages:content.pages.map((p,i)=>i===page?{...p,heading:e.target.value}:p)})}/></label><label>辅助文字<textarea rows={3} maxLength={180} value={current.text} onChange={e=>setContent({...content,pages:content.pages.map((p,i)=>i===page?{...p,text:e.target.value}:p)})}/></label><label>使用样张<select value={current.material_id} onChange={e=>setContent({...content,pages:content.pages.map((p,i)=>i===page?{...p,material_id:e.target.value}:p)})}><option value="">纯文字排版</option>{materials.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label></div>}
      </main>
      <aside className="cs-writing ps-surface"><h2>标题</h2>{content?<><div className="cs-titles">{content.titles.map((title,i)=><label className={content.selected_title===i?'active':''} key={i}><input type="radio" checked={content.selected_title===i} disabled={!admin||!!busy} onChange={()=>setContent({...content,selected_title:i})}/><input aria-label={'标题选项 '+(i+1)} type="text" value={title} maxLength={60} disabled={!admin||!!busy} onChange={e=>setContent({...content,titles:content.titles.map((t,j)=>j===i?e.target.value:t)})}/></label>)}</div><div className="cs-body-heading"><h2>正文</h2><span>{content.body.length} 字</span></div><textarea className="cs-body" aria-label="笔记正文" value={content.body} maxLength={12000} disabled={!admin||!!busy} onChange={e=>setContent({...content,body:e.target.value})}/><div className="cs-tags">{content.tags.map(t=><span key={t}>#{t.replace(/^#/,'')}</span>)}</div><details className="cs-tag-editor"><summary>编辑话题</summary><input aria-label="话题，以空格分隔" value={content.tags.join(' ')} disabled={!admin||!!busy} onChange={e=>setContent({...content,tags:e.target.value.split(/\s+/).filter(Boolean).slice(0,10)})}/></details><div className="cs-export-summary"><FolderOpen size={26}/><div><strong>{content.pages.length} 张图片 + 标题正文</strong><p>导出后交给小V猫发布</p></div></div><span className="cs-save-state">{dirty?'有未保存的修改':<><Check size={13}/>已保存 {dateTime(draft?.updated_at)}</>}</span></>:<div className="cs-writing-empty"><FileText size={29}/><p>这里会出现 3 个标题和完整正文</p><span>可以直接修改，不用从空白开始写</span></div>}</aside>
    </div>}
  </section>;
}
