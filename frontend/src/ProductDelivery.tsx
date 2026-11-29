import { useState } from 'react';
import { ArrowRight, Download, FileText, ScanLine, Sparkles } from 'lucide-react';
import { companionTitle, imageUrl } from './courseStudio';
import type { CompanionKind, CompanionTemplate, CourseProject } from './courseStudio';
import type { DownloadProgress } from './api';
import DownloadStatus from './DownloadStatus';
import EditablePptx from './EditablePptx';
import type { EditableDrafts } from './EditablePptx';
import type { DraftSave } from './editable-draft-storage';
import type { DeliveryNoticeOptions } from './delivery-notice';
import type { Dispatch, SetStateAction } from 'react';
import videoPrompt from './class-meeting-video-prompt.txt?raw';
import './product-handoff.css';

type Pane = CompanionKind | 'pptx';
type Props = {
  project: CourseProject;
  phase: 'prepare' | 'export';
  disabled: boolean;
  editorBusy: boolean;
  error?: string;
  onDownload: (onProgress: (progress: DownloadProgress) => void, notice:DeliveryNoticeOptions) => void | Promise<void>;
  onWord: (kind: CompanionKind, onProgress: (progress: DownloadProgress) => void) => void | Promise<void>;
  onGenerate: (kind: 'companions' | 'packaging', template?: CompanionTemplate) => void;
  onCopy: (value: string, label: string) => void;
  onPrepare: () => void;
  onExport: () => void;
  drafts: EditableDrafts;
  setDrafts: Dispatch<SetStateAction<EditableDrafts>>;
  onPptxBusy: (busy: boolean) => void;
  draftSave: DraftSave;
  noticeScope?: string;
};
const documentPanes = ['lesson_plan', 'script'] as const;

function renderWordPreview(text: string) {
  return text.split('\n').filter(line => line.trim() && !line.trim().startsWith('```')).map((line, i) => {
    const heading = line.match(/^\s*#{1,6}\s+(.+)/);
    const content = (heading?.[1] ?? line).split(/(\*\*[^*]+\*\*)/g).map((part, j) =>
      part.startsWith('**') && part.endsWith('**') ? <strong key={j}>{part.slice(2, -2)}</strong> : part);
    return heading ? <h3 key={i}>{content}</h3> : <p key={i}>{content}</p>;
  });
}

export default function ProductDelivery({project:p, phase, disabled, editorBusy, error, onDownload, onWord, onGenerate,
  onCopy, onPrepare, onExport, drafts, setDrafts, onPptxBusy, draftSave, noticeScope}: Props) {
  const imported = !!p.courseware_source;
  const [pane, setPane] = useState<Pane>(imported ? 'lesson_plan' : 'pptx');
  const [selectedPage, setSelectedPage] = useState(0);
  const [download, setDownload] = useState('');
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const noticeKey=noticeScope?'radar-delivery-notice:'+noticeScope:undefined;
  const [notice,setNotice]=useState<DeliveryNoticeOptions>(()=>{
    if(noticeKey)try{
      const saved=JSON.parse(localStorage.getItem(noticeKey)||'{}');
      return {includeGift:saved?.includeGift===true};
    }catch{/* Use defaults if storage is unavailable. */}
    return {includeGift:false};
  });
  function updateNotice(next:DeliveryNoticeOptions){
    setNotice(next);
    if(noticeKey)try{localStorage.setItem(noticeKey,JSON.stringify(next));}catch{/* Storage may be unavailable. */}
  }
  const busy = disabled || editorBusy || !!download;
  const template: CompanionTemplate = imported || p.production_template === 'class_meeting' ? 'class_meeting' : 'general';
  const previewTemplate = p.companions ? p.companions.template ?? 'general' : template;
  const first = p.pages.findIndex(page => !!page.image_id);
  const hasPages = p.pages.length > 0;
  const artReady = p.outline_confirmed && p.master_confirmed && hasPages && p.pages.every(page => page.image_id);
  const splitReady = artReady && p.pages.every((page,i) => drafts[i]?.imageId === page.image_id);
  const wordReady = documentPanes.every(kind => p.companions?.[kind]?.trim());
  const packReady = splitReady && wordReady;
  const titleFor = (kind: CompanionKind) => companionTitle(kind, previewTemplate);

  async function downloadFile(kind: 'complete' | CompanionKind) {
    if (busy) return;
    setDownload(kind);
    setProgress(null);
    try {
      await (kind === 'complete' ? onDownload(setProgress,notice) : onWord(kind, setProgress));
    } catch {
      setProgress({phase:'error', loaded:0});
    } finally {
      setDownload('');
    }
  }

  if (!imported && phase === 'export') {
    const files = [
      {icon:ScanLine, title:'可编辑 PPTX', ready:splitReady},
      ...documentPanes.map(kind => ({icon:FileText, title:titleFor(kind)+' Word', ready:!!p.companions?.[kind]?.trim()})),
    ];
    return <div className="cp-delivery-workspace">
      <section className="cp-panel cp-delivery-overview" aria-label="商品交付包">
        <div className="cp-handoff-panel-heading"><h2>商品交付包</h2></div>
        {first >= 0 && <div className="cp-delivery-cover"><img src={imageUrl(p.pages[first].image_id!,480)}
          alt={p.brief.title || '商品首图'} width={480} height={270} decoding="async"/></div>}
        <ul className="cp-delivery-manifest">{files.map(({icon:Icon,title,ready}) =>
          <li key={title}><span className="cp-handoff-file-icon"><Icon size={18}/></span><strong>{title}</strong>
            <span className={ready ? 'cp-handoff-ready' : 'cp-handoff-pending'}>{ready ? '就绪' : '待准备'}</span></li>)}</ul>
        <details className="cp-delivery-notice">
          <summary>使用与版权说明</summary>
          <label className="cp-checkbox"><input type="checkbox" checked={notice.includeGift} disabled={busy}
            onChange={event=>updateNotice({includeGift:event.currentTarget.checked})}/>附上赠课领取说明</label>
          {notice.includeGift&&<small>买家凭订单截图联系店铺客服，可另选一份课件。</small>}
        </details>
        {packReady ? <button className="cp-primary cp-delivery-download" disabled={busy} aria-busy={download === 'complete'}
          onClick={() => void downloadFile('complete')}><Download size={16}/>{download ? '正在准备交付包…' : '下载商品交付包'}</button> :
          <button className="cp-primary cp-delivery-download" disabled={busy} onClick={onPrepare}>返回准备交付<ArrowRight size={15}/></button>}
        {progress && <DownloadStatus key={download || 'finished'} progress={progress}/>}
        {error && <p className="cp-error" role="alert">{error}</p>}
      </section>
      <section className="cp-panel cp-delivery-content" aria-label="上架文案">
        <div className="cp-handoff-panel-heading"><h2>上架文案</h2>
          <button className={p.packaging ? 'cp-handoff-regenerate' : undefined} disabled={busy || first < 0}
            onClick={() => onGenerate('packaging')}><Sparkles size={14}/>{p.packaging ? '重新生成' : '生成上架文案'}</button>
        </div>
        {p.packaging && <div className="cp-delivery-pane cp-listing-preview">
          <section><div><h3>商品标题</h3><button onClick={() => onCopy(p.packaging!.title,'商品标题')}>复制标题</button></div>
            <p className="cp-listing-title" tabIndex={0}>{p.packaging.title}</p></section>
          <section className="cp-listing-description"><div><h3>商品详情</h3>
            <button onClick={() => onCopy(p.packaging!.description,'商品详情')}>复制详情</button></div>
            <div className="cp-listing-body" role="region" aria-label="商品详情内容" tabIndex={0}>{p.packaging.description}</div></section>
        </div>}
        <details className="cp-video-prompt">
          <summary>情景教学视频提示词</summary>
          <div>
            <button type="button" onClick={() => onCopy(videoPrompt.trimEnd(),'情景教学视频提示词')}>复制提示词</button>
            <pre tabIndex={0} aria-label="情景教学视频提示词全文">{videoPrompt}</pre>
          </div>
        </details>
      </section>
    </div>;
  }

  const panes: [Pane, string, boolean][] = documentPanes.map(kind => [kind, titleFor(kind), !!p.companions?.[kind]?.trim()]);
  if (!imported) panes.unshift(['pptx', '可编辑 PPTX', splitReady]);
  const content = pane === 'pptx' ? undefined : p.companions?.[pane];
  const unread = imported ? p.pages.filter(page => !page.body).map(page => page.number) : [];
  return <section className="cp-panel cp-delivery-prep" aria-label={imported ? '配套 Word' : '准备交付'}>
    <div className="cp-prep-bar">
      <div className="cp-delivery-tabs" role="group" aria-label="交付内容">
        {panes.map(([id,label,ready]) => <button key={id} aria-pressed={pane === id} disabled={editorBusy || !!download}
          onClick={() => setPane(id)}>{label}{ready && <i className="ready" aria-label="就绪"/>}</button>)}
      </div>
      {!imported && <button className={packReady ? 'cp-primary' : undefined} disabled={busy || !packReady}
        onClick={onExport}>前往导出<ArrowRight size={15}/></button>}
    </div>
    {error && <p className="cp-error" role="alert">{error}</p>}
    {pane === 'pptx' ? first >= 0 ?
      <EditablePptx project={p} disabled={disabled} index={p.pages[selectedPage]?.image_id ? selectedPage : first} onPageChange={setSelectedPage}
        drafts={drafts} setDrafts={setDrafts} onBusy={onPptxBusy} draftSave={draftSave}/> :
      <div className="cp-handoff-empty"><h3>请先完成页面制作</h3></div> :
      <div className="cp-delivery-pane cp-prep-doc">
        <div className="cp-word-controls">
          <button className={wordReady ? 'cp-handoff-regenerate' : 'cp-primary'} disabled={busy || (!imported && !artReady)}
            onClick={() => onGenerate('companions',template)}><Sparkles size={15}/>{wordReady ? '重新生成两份文档' : '生成教案和逐字稿'}</button>
          {imported && content && <button disabled={busy} aria-busy={download === pane} onClick={() => void downloadFile(pane)}>
            <Download size={15}/>{download === pane ? '下载中…' : '下载 Word'}</button>}
        </div>
        {unread.length > 0 && <p className="cp-warning">第 {unread.join('、')} 页没有可读文字。</p>}
        {content && <div className="cp-document-preview" role="region" aria-label={titleFor(pane)+'内容'} tabIndex={0}>{renderWordPreview(content)}</div>}
        {imported && progress && <DownloadStatus key={download || 'finished'} progress={progress}/>}
      </div>}
  </section>;
}
