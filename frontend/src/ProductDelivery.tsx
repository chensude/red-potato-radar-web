import { useState } from 'react';
import { ArrowRight, Check, Copy, Download, FileText, Layers, Sparkles } from 'lucide-react';
import { imageUrl } from './courseStudio';
import type { CourseProject } from './courseStudio';
import type { DownloadProgress } from './api';
import DownloadStatus from './DownloadStatus';
import './product-handoff.css';

type DocumentKind='lesson_plan'|'script';
type Pane=DocumentKind|'listing';
type Props={project:CourseProject;disabled:boolean;error?:string;onDownload:(onProgress?:(progress:DownloadProgress)=>void)=>void|Promise<void>;onWord:(kind:DocumentKind,onProgress?:(progress:DownloadProgress)=>void)=>void|Promise<void>;onGenerate:(kind:'companions'|'packaging')=>void;onCopy:(value:string,label:string)=>void;onPreview:(url:string)=>void;onReview:()=>void};
const panes=[['lesson_plan','教学设计'],['script','逐页讲稿'],['listing','上架文案']] as const;

export default function ProductDelivery({project:p,disabled,error,onDownload,onWord,onGenerate,onCopy,onPreview,onReview}:Props){
  const [pane,setPane]=useState<Pane>(!p.companions&&p.packaging?'listing':'lesson_plan'),[download,setDownload]=useState('');
  const [progress,setProgress]=useState<DownloadProgress|null>(null);
  const busy=disabled||!!download;
  async function downloadFile(kind:'pack'|DocumentKind){if(download)return;setDownload(kind);setProgress(null);try{await(kind==='pack'?onDownload(setProgress):onWord(kind,setProgress));}catch{setProgress({phase:'error',loaded:0});}finally{setDownload('');}}
  const cover=p.pages.find(page=>page.image_id),finished=p.pages.filter(page=>page.image_id).length;
  const ready=p.outline_confirmed&&p.master_confirmed&&p.pages.length>0&&finished===p.pages.length;
  const documentKind=pane==='listing'?null:pane,documentTitle=pane==='script'?'逐页讲稿':'教学设计';
  const content=documentKind?p.companions?.[documentKind]:'';
  return <div className="cp-delivery-workspace">
    <section className="cp-panel cp-delivery-overview"><div className="cp-handoff-panel-heading"><h2>商品交付包</h2><span className={ready?'cp-handoff-ready':'cp-handoff-pending'}>{ready?`共 ${p.pages.length} 页`:`${finished} / ${p.pages.length} 页完成`}</span></div>
      {cover?<button className="cp-delivery-cover" aria-label="放大商品首图" onClick={()=>onPreview(imageUrl(cover.image_id!))}><img src={imageUrl(cover.image_id!,480)} alt={p.brief.title||'商品首图'} width={480} height={270} decoding="async" fetchPriority="high"/></button>:<div className="cp-delivery-cover-empty"><Layers size={32}/><span>尚未制作页面</span></div>}
      <div className="cp-delivery-cover-caption"><small>首图预览</small><button disabled={!p.pages.length} onClick={onReview}>查看全部页面<ArrowRight size={13}/></button></div>
      <ul className="cp-delivery-manifest">
        <li><span className="cp-handoff-file-icon"><Layers size={19}/></span><div><strong>课件文件</strong><small>PPTX · PDF · 逐页 PNG · 展示拼图</small></div><span className={ready?'cp-handoff-ready':'cp-handoff-pending'}>{ready?<><Check size={12}/>就绪</>:'待完成'}</span></li>
        <li><span className="cp-handoff-file-icon"><FileText size={19}/></span><div><strong>配套 Word</strong><small>教学设计 · 逐页讲稿</small></div><span className={p.companions?'cp-handoff-ready':'cp-handoff-pending'}>{p.companions?'已加入':'未生成'}</span></li>
        <li><span className="cp-handoff-file-icon"><FileText size={19}/></span><div><strong>商品说明.txt</strong><small>上架标题与详情</small></div><span className={p.packaging?'cp-handoff-ready':'cp-handoff-pending'}>{p.packaging?'已加入':'未生成'}</span></li>
      </ul>
      <button className="cp-primary cp-delivery-download" disabled={busy||!ready} aria-busy={download==='pack'} onClick={()=>void downloadFile('pack')}><Download size={16}/>{download==='pack'?(progress?.phase==='receiving'?'正在传输…':progress?.phase==='packing'?'正在整理文件…':'等待确认…'):'下载完整商品交付包'}</button>
      {progress&&<DownloadStatus key={download||'finished'} progress={progress}/>}
      {error&&<p className="cp-error" role="alert">{error}</p>}
    </section>
    <section className="cp-panel cp-delivery-content" aria-label="配套内容"><div className="cp-handoff-panel-heading"><h2>配套内容</h2><small>可选</small></div>
      <div className="cp-delivery-tabs" role="group" aria-label="配套内容类型">{panes.map(([key,label])=><button key={key} aria-pressed={pane===key} onClick={()=>setPane(key)}>{label}<i className={(key==='listing'?p.packaging:p.companions?.[key])?'ready':''}/></button>)}</div>
      {documentKind?<div className="cp-delivery-pane">
        <header className="cp-delivery-pane-heading"><div><strong>{documentTitle}.docx</strong><small>{content?'已加入交付包':'未生成'}</small></div>{content&&<button className="cp-handoff-regenerate" disabled={busy||!p.outline_confirmed} onClick={()=>onGenerate('companions')}><Sparkles size={14}/>重新生成配套</button>}</header>
        {content?<><div className="cp-document-preview" role="region" aria-label={documentTitle+'内容'} tabIndex={0}>{content}</div><footer className="cp-delivery-pane-footer"><button onClick={()=>onCopy(content,documentTitle)}><Copy size={14}/>复制全文</button><button disabled={busy||!p.outline_confirmed} aria-busy={download===documentKind} onClick={()=>void downloadFile(documentKind)}><Download size={14}/>{download===documentKind?'下载中…':'下载 Word'}</button></footer></>:<div className="cp-handoff-empty"><FileText size={32}/><h3>尚未生成配套 Word</h3><small>教学设计与逐页讲稿 · 2 个可编辑文件</small><button className="cp-primary" disabled={busy||!p.outline_confirmed} onClick={()=>onGenerate('companions')}><Sparkles size={15}/>生成配套 Word</button></div>}
      </div>:<div className="cp-delivery-pane">
        <header className="cp-delivery-pane-heading"><div><strong>商品上架文案</strong><small>{p.packaging?'已加入商品说明.txt':'未生成'}</small></div>{p.packaging&&<button className="cp-handoff-regenerate" disabled={busy||!finished} onClick={()=>onGenerate('packaging')}><Sparkles size={14}/>重新生成文案</button>}</header>
        {p.packaging?<div className="cp-listing-preview"><section><div><h3>商品标题</h3><button aria-label="复制商品标题" onClick={()=>onCopy(p.packaging!.title,'商品标题')}><Copy size={13}/>复制标题</button></div><p className="cp-listing-title" tabIndex={0}>{p.packaging.title}</p></section><section className="cp-listing-description"><div><h3>商品详情</h3><button aria-label="复制商品详情" onClick={()=>onCopy(p.packaging!.description,'商品详情')}><Copy size={13}/>复制详情</button></div><div className="cp-listing-body" role="region" aria-label="商品详情内容" tabIndex={0}>{p.packaging.description}</div></section></div>:<div className="cp-handoff-empty"><FileText size={32}/><h3>尚未生成上架文案</h3><button className="cp-primary" disabled={busy||!finished} onClick={()=>onGenerate('packaging')}><Sparkles size={15}/>生成上架文案</button></div>}
      </div>}
    </section>
  </div>;
}
