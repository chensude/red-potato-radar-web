import { useState } from 'react';
import { ArrowRight, ChevronDown, Layers, SlidersHorizontal, Sparkles } from 'lucide-react';
import { imageUrl } from './courseStudio';
import type { CourseProject, PromptFile } from './courseStudio';
import './page-production.css';

type Props={project:CourseProject;disabled:boolean;onPrerequisite:(step:number)=>void;onGenerate:()=>void;onSample:(index:number)=>void;onBatch:()=>void;onContinue:()=>void;onEdit:(index:number,key:string,value:string)=>void;onAdjust:(index:number,value:string)=>Promise<boolean>;onPreview:(url:string)=>void;promptBusy:boolean;onDownloadPrompt:(kind:PromptFile)=>void};
const GROUP_SIZE=10;
export default function PageProduction({project:p,disabled,onPrerequisite,onGenerate,onSample,onBatch,onContinue,onEdit,onAdjust,onPreview,promptBusy,onDownloadPrompt}:Props){
  const [selected,setSelected]=useState(0),[requests,setRequests]=useState<Record<number,string>>({});
  const index=Math.min(selected,Math.max(0,p.pages.length-1)),page=p.pages[index];
  const start=Math.floor(index/GROUP_SIZE)*GROUP_SIZE;
  const finished=p.pages.filter(item=>item.image_id).length;
  const complete=p.pages.length>0&&finished===p.pages.length;
  const designed=!!page?.scene.trim()&&!!page?.composition.trim();
  const allDesigned=p.pages.length>0&&p.pages.every(item=>item.scene.trim()&&item.composition.trim());
  const classMeeting=p.production_template==='class_meeting';
  const sampling=p.job?.kind==='sample'&&['queued','running'].includes(p.job.status)&&(p.job.data.index??0)===index;
  if(!p.pages.length||!p.outline_confirmed||!p.master_confirmed)return <div className="cp-panel cp-empty"><Layers size={32}/><h3>{!p.outline_confirmed||!p.pages.length?'请先确认页纲':'请先确认画风'}</h3><button onClick={()=>onPrerequisite(!p.outline_confirmed||!p.pages.length?0:1)}>返回完善<ArrowRight size={15}/></button></div>;
  return <div className="cp-page-workspace">
    <aside className="cp-panel cp-page-browser"><header><h2>页面</h2><small>{finished} / {p.pages.length} 已完成</small></header>
      <div className="cp-page-browser-scroll"><div className="cp-page-browser-list">{p.pages.slice(start,start+GROUP_SIZE).map((item,offset)=>{const number=start+offset;return <button key={number} aria-pressed={index===number} onClick={()=>setSelected(number)}>{item.image_id?<img src={imageUrl(item.image_id,320)} alt={`第${number+1}页缩略图`} width={320} height={180} loading="lazy" decoding="async"/>:<span className="cp-page-number">{String(number+1).padStart(2,'0')}</span>}<span><small>第 {number+1} 页{item.image_id?' · 已完成':''}</small><strong>{item.title}</strong></span></button>;})}</div></div>
      <nav aria-label="页面分组"><button aria-label="上一组页面" disabled={start===0} onClick={()=>setSelected(start-GROUP_SIZE)}>上一组</button><small>{start+1}–{Math.min(start+GROUP_SIZE,p.pages.length)} / {p.pages.length}</small><button aria-label="下一组页面" disabled={start+GROUP_SIZE>=p.pages.length} onClick={()=>setSelected(start+GROUP_SIZE)}>下一组</button></nav>
    </aside>
    <section className="cp-panel cp-page-editor"><header className="cp-page-editor-heading"><div><small>{classMeeting?`P${String(page.number).padStart(2,'0')} / ${p.pages.length} 页`:`第 ${index+1} / ${p.pages.length} 页`}</small><h2>{page.title}</h2></div>{page.image_id&&<button disabled={disabled||!allDesigned} onClick={()=>onSample(index)}><Sparkles size={15}/>重做本页</button>}</header>
      {page.image_id?<button className="cp-page-result" aria-label="放大当前页面" onClick={()=>onPreview(imageUrl(page.image_id!))}><img key={page.image_id} src={imageUrl(page.image_id,960)} alt={page.title} width={960} height={540} decoding="async" fetchPriority="high"/></button>:<div className="cp-page-result-empty">
        <Sparkles size={30} aria-hidden="true"/>
        {sampling?<p role="status">APIMart 正在生成本页样张…</p>:allDesigned?<>
          <button className="cp-primary" disabled={disabled} onClick={()=>onSample(index)}>生成本页样张</button>
          <p>用 APIMart 出图，满意后再制作剩余页面。</p>
        </>:<>
          <h3>{designed?'还有页面需要设计':'本页尚未准备设计'}</h3>
          <button disabled={disabled} onClick={onGenerate}>准备整套设计</button>
        </>}
      </div>}
      <details className="cp-page-advanced" key={'advanced-'+index}><summary><SlidersHorizontal size={15}/><span>高级设置</span><ChevronDown size={15}/></summary>
        <div className="cp-page-advanced-content"><section><h3>本页文字</h3><p className="cp-page-original-copy">{page.body}</p>
          <label>修改要求<textarea rows={3} maxLength={1000} disabled={disabled||!designed} value={requests[index]||''} placeholder="例如：人物小一点，标题留白更多" onChange={event=>setRequests({...requests,[index]:event.target.value})}/></label>
          <div className="cp-page-adjust-actions"><button disabled={disabled||!designed||!requests[index]?.trim()} onClick={async()=>{if(await onAdjust(index,requests[index].trim()))setRequests(values=>({...values,[index]:''}));}}><Sparkles size={14}/>调整设计</button>{page.image_id&&<small>调整后需重新生成本页图片。</small>}</div>
        </section><section><label>画面内容<textarea rows={3} maxLength={3000} disabled={disabled} value={page.scene} onChange={event=>onEdit(index,'scene',event.target.value)}/></label><label>排版与文字位置<textarea rows={3} maxLength={2000} disabled={disabled} value={page.composition} onChange={event=>onEdit(index,'composition',event.target.value)}/></label><button disabled={disabled} onClick={onGenerate}>重新设计整套</button></section></div>
        {classMeeting&&allDesigned&&<section className="cp-prompt-downloads" aria-label="在 ChatGPT 出图">
          <h3>在 ChatGPT 出图（可选）</h3>
          <div className="cp-actions">
            <button disabled={disabled||promptBusy} onClick={()=>onDownloadPrompt('opening_prompt')}>下载 GPT 开场提示词</button>
            <button disabled={disabled||promptBusy} onClick={()=>onDownloadPrompt('slide_prompts')}>下载逐页生图提示词</button>
          </div>
        </section>}
      </details>
      <footer className="cp-production-footer"><small>{finished} / {p.pages.length} 页完成</small>{complete?<button className="cp-primary" disabled={disabled} onClick={onContinue}>检查并导出<ArrowRight size={15}/></button>:<button className="cp-primary" disabled={disabled||!finished||!allDesigned} onClick={onBatch}><Layers size={15}/>样张满意，制作剩余 {p.pages.length-finished} 页</button>}</footer>
    </section>
  </div>;
}
