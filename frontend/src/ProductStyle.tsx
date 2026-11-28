import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ImagePlus, Images, Sparkles, Upload, ZoomIn } from 'lucide-react';
import { api } from './api';
import { Modal } from './components';
import { imageUrl } from './courseStudio';
import type { CourseProject, CourseStylePreview } from './courseStudio';
import './product-handoff.css';

type Props={project:CourseProject;disabled:boolean;draft:boolean;preserveStyle:boolean;onRevert:()=>void;onStyle:(value:string,guide?:string)=>void;onVisualGuide:(value:string)=>void;onUpload:(file:File,kind:'reference_id'|'master_id')=>void;onGenerate:()=>void;onSuggest:()=>void;onConfirm:()=>void;onPreview:(url:string)=>void};

export default function ProductStyle({project:p,disabled,draft,preserveStyle,onRevert,onStyle,onVisualGuide,onUpload,onGenerate,onSuggest,onConfirm,onPreview}:Props){
  const [catalog,setCatalog]=useState<CourseStylePreview[]>([]);
  const [catalogMessage,setCatalogMessage]=useState('');
  const [galleryOpen,setGalleryOpen]=useState(false);
  const [previewStyle,setPreviewStyle]=useState<CourseStylePreview>();
  const [uploadOpen,setUploadOpen]=useState(false);
  const imageInput=useRef<HTMLInputElement>(null),uploadKind=useRef<'reference_id'|'master_id'>('reference_id');
  const classMeeting=p.production_template==='class_meeting';
  useEffect(()=>{
    if(!classMeeting)return;
    const controller=new AbortController();
    api<{styles:CourseStylePreview[]}>('/production/class-styles',undefined,{signal:controller.signal})
      .then(({styles})=>{if(!controller.signal.aborted)setCatalog(styles);})
      .catch(()=>{if(!controller.signal.aborted)setCatalogMessage('风格库读取失败，可手动填写风格描述。');});
    return ()=>controller.abort();
  },[classMeeting]);
  const recommended=p.style_options?.find(option=>option.description===p.style);
  const chosen=catalog.find(item=>item.name===recommended?.name||p.style.startsWith(item.name+'：'));
  function closeGallery(){setGalleryOpen(false);setPreviewStyle(undefined);}
  function chooseStyle(style:CourseStylePreview){
    if(style!==chosen){
      const option=p.style_options?.find(item=>item.name===style.name);
      onStyle(option?.description??style.name+'：'+style.description,option?.visual_guide??'');
    }
    closeGallery();
  }
  const guide=classMeeting&&<label>全套画面设定
    <textarea rows={3} maxLength={1500} value={p.visual_guide??''} disabled={disabled} placeholder="留空时，生成主画面会自动填写。" onChange={e=>onVisualGuide(e.target.value)}/>
  </label>;
  return <div className="cp-style-workspace">
    <section className="cp-panel cp-style-controls"><h2>主画面风格</h2>
      <div>
        {classMeeting&&<>
          <div className="cp-style-presets" role="group" aria-label="推荐画风">
            <button disabled={disabled||!p.outline_confirmed} onClick={onSuggest}><Sparkles size={14}/>{p.style_options?.length?'重新推荐画风':'推荐 3 种画风'}</button>
            {p.style_options?.map(({name,description,visual_guide},index)=><button key={name} disabled={disabled} title={description} aria-pressed={p.style===description} onClick={()=>onStyle(description,visual_guide??'')}>{index===0?`首推 · ${name}`:name}</button>)}
          </div>
          {!!catalog.length&&<div className="cp-style-library">
            {chosen&&<button className="cp-style-library-thumb" aria-label={`放大${chosen.name}参考图`} onClick={()=>{setPreviewStyle(chosen);setGalleryOpen(true);}}><img src={chosen.thumbnail_url} alt="" width={72} height={48}/></button>}
            <div><strong>{chosen?.name??'风格参考图'}</strong><small>同一场景，方便对比画风</small></div>
            <button onClick={()=>setGalleryOpen(true)}><Images size={15}/>浏览 {catalog.length} 种风格</button>
          </div>}
          {catalogMessage&&<small role="status">{catalogMessage}</small>}
        </>}
        <label>风格描述<textarea rows={4} maxLength={3000} value={p.style} disabled={disabled} placeholder="例如：温暖绘本、奶油色与苔藓绿、森林课堂" onChange={e=>onStyle(e.target.value)}/></label>
        {!classMeeting&&<div className="cp-style-presets">{['温暖绘本 · 森林课堂','清爽纸艺 · 蓝白校园','柔和水彩 · 自然探索'].map(style=><button key={style} disabled={disabled} aria-pressed={p.style===style} onClick={()=>onStyle(style)}>{style}</button>)}</div>}
        {guide}
        <div className="cp-style-reference">{p.reference_id&&<button className="cp-style-reference-image" aria-label="放大画风参考图" onClick={()=>onPreview(imageUrl(p.reference_id))}><img src={imageUrl(p.reference_id,320)} alt="画风参考图" width={80} height={52}/></button>}
          <div><button disabled={disabled} onClick={()=>setUploadOpen(true)}><Upload size={15}/>上传图片</button>{p.reference_id&&<small>已添加 AI 画风参考图</small>}</div>
        </div>
        {draft&&<div className="cp-style-draft"><small>{preserveStyle?'试选新画风中。生成时会另存新版。':'生成主画面时会应用这次试选。'}</small><button disabled={disabled} onClick={onRevert}>撤销试选</button></div>}
        <button className="cp-primary cp-style-generate" disabled={disabled||!p.style.trim()} onClick={onGenerate}><Sparkles size={16}/>{preserveStyle?'另存新版并生成主画面':p.master_id?'重新生成主画面':'生成主画面'}</button>
      </div>
    </section>
    <section className="cp-panel cp-style-result"><div className="cp-handoff-panel-heading"><h2>主画面预览</h2>{p.master_id&&<small>{draft?'原画风预览':'当前使用'}</small>}</div>{p.master_id?<button className="cp-style-preview" aria-label="放大主画面" onClick={()=>onPreview(imageUrl(p.master_id))}><img src={imageUrl(p.master_id,960)} alt="当前课件主视觉" width={960} height={540} decoding="async" fetchPriority="high"/></button>:<div className="cp-empty cp-style-placeholder"><ImagePlus size={36}/><p>生成或上传后，在这里预览。</p></div>}<footer><button className="cp-primary" disabled={disabled||draft||!p.master_id||!p.outline_confirmed} onClick={onConfirm}>确认风格，下一步<ArrowRight size={15}/></button></footer></section>
    {uploadOpen&&<Modal title="上传图片" compact close={()=>setUploadOpen(false)}>
      <div className="cp-style-upload-choices">
        {([['reference_id','作为 AI 画风参考','还会用 AI 生成一张主画面'],['master_id','直接用作主画面','直接使用上传的图片']] as const).map(([kind,title,description])=><button key={kind} disabled={disabled} onClick={()=>{uploadKind.current=kind;imageInput.current?.click();}}><strong>{title}</strong><small>{description}</small></button>)}
        <input hidden ref={imageInput} type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled} aria-label="选择图片" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file){onUpload(file,uploadKind.current);setUploadOpen(false);}}}/>
      </div>
    </Modal>}
    {galleryOpen&&<Modal title={previewStyle?.name??'风格参考图'} close={closeGallery}>
      {previewStyle?<div className="cp-style-library-detail">
        <img src={previewStyle.preview_url} alt={`${previewStyle.name}的冬日小镇风格示例`}/>
        <p>{previewStyle.description}</p>
        <div className="cp-style-library-actions"><button onClick={()=>setPreviewStyle(undefined)}><ArrowLeft size={15}/>查看全部风格</button><button className="cp-primary" disabled={disabled} onClick={()=>chooseStyle(previewStyle)}>选用这个风格</button></div>
      </div>:<div className="cp-style-library-grid">{catalog.map(item=><article key={item.name} className={item===chosen?'is-selected':undefined}>
        <button className="cp-style-card-image" aria-label={`放大${item.name}参考图`} onClick={()=>setPreviewStyle(item)}><img src={item.thumbnail_url} alt="" decoding="async" width={360} height={240}/><ZoomIn size={16}/></button>
        <div className="cp-style-card-content"><strong>{item.name}</strong><p>{item.description}</p><button disabled={disabled} onClick={()=>chooseStyle(item)}>{item===chosen?'当前选用':'选用'}</button></div>
      </article>)}</div>}
    </Modal>}
  </div>;
}
