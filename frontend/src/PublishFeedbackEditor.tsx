import { useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { api, dateTime } from './api';
import { Modal } from './components';
import { confirmAction } from './ConfirmDialog';
import { usePublishingGuard } from './usePublishingGuard';
import type { PublishFeedback, PublishNote } from './types';

export const feedbackFields = [
  ['views', '浏览'], ['likes', '点赞'], ['collects', '收藏'], ['comments', '评论'],
  ['inquiries', '咨询'], ['orders', '成交'],
] as const;
type Metric = typeof feedbackFields[number][0];

export function FeedbackSummary({note}:{note:PublishNote}) {
  return <div className="publish-feedback-summary">
    <div className="publish-feedback-heading"><strong>发布结果</strong><small>手动记录{note.feedback_at ? ' · '+dateTime(note.feedback_at) : ' · 尚未记录'}</small></div>
    <dl>{feedbackFields.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{note.feedback?.[key] == null ? '未记录' : note.feedback[key]!.toLocaleString('zh-CN')}</dd></div>)}</dl>
    {note.feedback?.note&&<p>{note.feedback.note}</p>}
    {note.published_url&&/^https?:\/\//i.test(note.published_url)&&<a href={note.published_url} target="_blank" rel="noopener noreferrer">查看已发布笔记 ↗</a>}
  </div>;
}

export default function PublishFeedbackEditor({note,close,saved}:{note:PublishNote;close:()=>void;saved:(note:PublishNote)=>void}) {
  const [url,setUrl]=useState(note.published_url||'');
  const [values,setValues]=useState<Record<Metric,string>>(()=>Object.fromEntries(feedbackFields.map(([key])=>[key,note.feedback?.[key]==null?'':String(note.feedback[key])])) as Record<Metric,string>);
  const [memo,setMemo]=useState(note.feedback?.note||'');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const baseline=useRef(JSON.stringify({url,values,memo}));
  const dirty=JSON.stringify({url,values,memo})!==baseline.current;
  const guard=usePublishingGuard(dirty,busy,'发布结果还未保存，确认离开？');
  async function cancel(){if(busy)return;if(dirty&&!await confirmAction('当前发布结果还没有保存，关闭后这些修改会丢失。',{title:'放弃未保存的结果？',confirmLabel:'放弃修改',tone:'danger'}))return;guard.release();close();}
  async function submit(){
    if(busy)return;setBusy(true);setError('');
    try{
      const feedback:PublishFeedback={views:null,likes:null,collects:null,comments:null,inquiries:null,orders:null,note:memo};
      for(const [key,label] of feedbackFields){
        const raw=values[key].trim();
        if(raw==='')continue;
        if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)>1_000_000_000)throw new Error(label+'请填写 0～10 亿的整数，不知道可留空');
        feedback[key]=Number(raw);
      }
      const result=await api<{note:PublishNote;message:string}>('/note-feedback',{id:note.id,expected_version:note.version,published_url:url.trim(),feedback});
      if(guard.mounted.current){guard.release();saved(result.note);}
    }catch(e){if(guard.mounted.current)setError(e instanceof Error?e.message:String(e));}finally{if(guard.mounted.current)setBusy(false);}
  }
  return <Modal title="记录发布结果" close={cancel}><form className="publish-editor" onSubmit={e=>{e.preventDefault();void submit();}}>
    <p className="publish-help">{note.title} · 手动记录当前累计数据；不知道就留空，确实没有才填 0。</p>
    <fieldset disabled={busy}>
      <label>已发布的小红书笔记链接<input type="url" value={url} maxLength={2000} onChange={e=>setUrl(e.target.value)} placeholder="粘贴笔记链接，可稍后补充"/></label>
      <div className="publish-feedback-fields">{feedbackFields.map(([key,label])=><label key={key}>{label}<input type="number" inputMode="numeric" min="0" max="1000000000" step="1" value={values[key]} onChange={e=>setValues(old=>({...old,[key]:e.target.value}))} placeholder="未记录"/></label>)}</div>
      <label>这次测试说明<textarea rows={3} maxLength={2000} value={memo} onChange={e=>setMemo(e.target.value)} placeholder="例如：有人问能否编辑，下一篇补充演示。咨询、成交按这篇笔记可确认的结果填写。"/></label>
    </fieldset>
    {error&&<p className="creator-error" role="alert">{error}</p>}
    <div className="creator-form-footer"><button type="button" disabled={busy} onClick={cancel}>取消</button><button className="primary" disabled={busy}><Check size={16}/>{busy?'正在保存…':'保存结果'}</button></div>
  </form></Modal>;
}
