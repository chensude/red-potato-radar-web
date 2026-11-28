import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ImagePlus, Images, Sparkles, Upload, ZoomIn } from 'lucide-react';
import { api } from './api';
import { Modal } from './components';
import { imageUrl } from './courseStudio';
import type { CourseProject, CourseStylePreview } from './courseStudio';
import './product-handoff.css';

type Props={project:CourseProject;disabled:boolean;onStyle:(value:string,guide?:string)=>void;onVisualGuide:(value:string)=>void;onUpload:(file:File,kind:'reference_id'|'master_id')=>void;onGenerate:()=>void;onSuggest:()=>void;onConfirm:()=>void;onPreview:(url:string)=>void};

export default function ProductStyle({project:p,disabled,onStyle,onVisualGuide,onUpload,onGenerate,onSuggest,onConfirm,onPreview}:Props){
  const [mode,setMode]=useState<'generate'|'upload'>('generate');
  const [catalog,setCatalog]=useState<CourseStylePreview[]>([]);
  const [catalogMessage,setCatalogMessage]=useState('');
  const [galleryOpen,setGalleryOpen]=useState(false);
  const [previewStyle,setPreviewStyle]=useState<CourseStylePreview>();
  const referenceInput=useRef<HTMLInputElement>(null),masterInput=useRef<HTMLInputElement>(null);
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
      onStyle(option?.description??style.name+'：'+style.description,option?.visual_guide||undefined);
    }
    closeGallery();
  }
  const guide=classMeeting&&<label>全套画面设定
    <textarea rows={3} maxLength={1500} value={p.visual_guide??''} disabled={disabled} placeholder={mode==='generate'?'留空时，生成主画面会自动填写。':'可补充固定角色、服装、场景和配色。'} onChange={e=>onVisualGuide(e.target.value)}/>
  </label>;
  return <div className="cp-style-workspace">
    <section className="cp-panel cp-style-controls"><h2>主画面风格</h2>
      <div className="cp-handoff-switch" role="group" aria-label="主画面来源"><button aria-pressed={mode==='generate'} onClick={()=>setMode('generate')}><Sparkles size={15}/>AI 生成</button><button aria-pressed={mode==='upload'} onClick={()=>setMode('upload')}><Upload size={15}/>上传主画面</button></div>
      {mode==='generate'?<div>
        {classMeeting&&<>
          <div className="cp-style-presets" role="group" aria-label="推荐画风">
            <button disabled={disabled||!p.outline_confirmed} onClick={onSuggest}><Sparkles size={14}/>{p.style_options?.length?'重新推荐画风':'推荐 3 种画风'}</button>
            {p.style_options?.map(({name,description,visual_guide},index)=><button key={name} disabled={disabled} title={description} aria-pressed={p.style===description} onClick={()=>onStyle(description,visual_guide||undefined)}>{index===0?`首推 · ${name}`:name}</button>)}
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
        <div className="cp-style-reference">{p.reference_id?<button className="cp-style-reference-image" aria-label="放大画风参考图" onClick={()=>onPreview(imageUrl(p.reference_id))}><img src={imageUrl(p.reference_id,320)} alt="画风参考图" width={80} height={52}/></button>:<span className="cp-style-reference-icon"><ImagePlus size={20}/></span>}<div><strong>参考图 <small>选填</small></strong><span>仅用于 AI 生成时参考画风</span></div><button disabled={disabled} onClick={()=>referenceInput.current?.click()}>{p.reference_id?'更换':'添加'}</button><input hidden ref={referenceInput} type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled} aria-label="选择画风参考图" onChange={e=>{const file=e.target.files?.[0];if(file)onUpload(file,'reference_id');e.target.value='';}}/></div>
        <button className="cp-primary cp-style-generate" disabled={disabled||!p.style.trim()} onClick={onGenerate}><Sparkles size={16}/>{p.master_id?'重新生成主画面':'生成主画面'}</button>
      </div>:<div className="cp-style-upload">
        <button className="cp-style-upload-target" disabled={disabled} onClick={()=>masterInput.current?.click()}><Upload size={25}/><strong>{p.master_id?'更换主画面':'选择主画面图片'}</strong><span>直接使用这张图，不调用图片生成</span><small>PNG / JPG / WebP · 最大 8 MB</small></button>
        {guide}
        <input hidden ref={masterInput} type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled} aria-label="选择主画面图片" onChange={e=>{const file=e.target.files?.[0];if(file)onUpload(file,'master_id');e.target.value='';}}/>
      </div>}
    </section>
    <section className="cp-panel cp-style-result"><div className="cp-handoff-panel-heading"><h2>主画面预览</h2>{p.master_id&&<small>当前使用</small>}</div>{p.master_id?<button className="cp-style-preview" aria-label="放大主画面" onClick={()=>onPreview(imageUrl(p.master_id))}><img src={imageUrl(p.master_id,960)} alt="当前课件主视觉" width={960} height={540} decoding="async" fetchPriority="high"/></button>:<div className="cp-empty cp-style-placeholder"><ImagePlus size={36}/><p>生成或上传后，在这里预览。</p></div>}<footer><button className="cp-primary" disabled={disabled||!p.master_id||!p.outline_confirmed} onClick={onConfirm}>确认风格，下一步<ArrowRight size={15}/></button></footer></section>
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
