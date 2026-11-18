import { useState } from 'react';
import { ArrowRight, Check, Layers, Sparkles } from 'lucide-react';
import { imageUrl } from './courseStudio';
import type { CourseProject } from './courseStudio';

type Props={project:CourseProject;disabled:boolean;onGenerate:()=>void;onContinue:()=>void;onPrerequisite:(step:number)=>void;onEdit:(index:number,key:string,value:string)=>void;onAdjust:(index:number,value:string)=>Promise<boolean>};

export default function PageDesigns({project:p,disabled,onGenerate,onContinue,onPrerequisite,onEdit,onAdjust}:Props){
  const [requests,setRequests]=useState<Record<number,string>>({});
  const ready=p.pages.filter(page=>page.scene.trim()&&page.composition.trim()).length;
  const complete=p.pages.length>0&&ready===p.pages.length;
  const eligible=!!p.pages.length&&p.outline_confirmed&&p.master_confirmed;
  const active=!!p.job&&['queued','running'].includes(p.job.status);
  return <div className="cp-panel cp-designs">
    <div className="cp-panel-title"><div><h2>AI 设计每一页，你只需看和调整</h2><p>先生成设计方案，再做真实样张；不用填写专业提示词。</p></div><span className="cp-design-count">{ready} / {p.pages.length} 页已有方案</span></div>
    {!eligible?<div className="cp-empty"><Layers size={36}/><h3>{!p.outline_confirmed||!p.pages.length?'先确认逐页内容':'先选定整套画风'}</h3><button disabled={disabled} onClick={()=>onPrerequisite(!p.outline_confirmed||!p.pages.length?0:1)}>{!p.outline_confirmed||!p.pages.length?'返回页纲':'去确认主画面风格'}<ArrowRight size={15}/></button></div>:<>
      <div className="cp-design-intro">
        {p.master_id&&<div className="cp-design-style"><img src={imageUrl(p.master_id)} alt="已确认的整套画风参考，非逐页成品"/><span>已确认画风</span></div>}
        <div><span className="cp-design-eyebrow">{complete?'设计方案已就绪':'让 AI 把内容变成画面方案'}</span><h3>{complete?'看看每页怎么呈现，满意就做样张':'场景、构图、文字位置，交给 AI'}</h3><p>{complete?'下面是设计说明，不是最终图片。也可以直接制作样张，再看实际效果。':'沿用已确认的页纲和画风，一次设计整套，不用逐页填空。'}</p><div className="cp-actions">{!complete&&<button className="cp-primary" disabled={disabled} onClick={onGenerate}><Sparkles size={16}/>{active?'AI 正在处理…':ready?'重新生成整套方案':'AI 生成整套设计'}</button>}{complete&&<button className="cp-primary" disabled={disabled} onClick={onContinue}>方案满意，去做样张<ArrowRight size={16}/></button>}{ready>0&&complete&&<button disabled={disabled} onClick={onGenerate}>重新设计整套</button>}</div><small>设计方案调用文字 AI；生成样张时另行确认 Image2.5 图片费用。</small></div>
      </div>
      {ready>0&&<div className="cp-design-list">{p.pages.map((page,index)=>{
        const designed=!!page.scene.trim()&&!!page.composition.trim();
        return <article className="cp-design-card" key={page.number}>
          <div className="cp-design-page">{page.image_id?<img src={imageUrl(page.image_id)} alt={`第${page.number}页已生成样张`}/>:<span>{String(page.number).padStart(2,'0')}</span>}<div><small>第 {page.number} 页 · {page.image_id?'已有样张':designed?'设计方案':'待生成方案'}</small><h3>{page.title}</h3><p>{page.body}</p></div></div>
          <div className="cp-design-summary">{designed?<><span className="cp-design-eyebrow"><Check size={13}/>AI 画面方案</span><p>{page.scene}</p><details className="cp-design-details"><summary>查看设计细节 / 手动微调</summary><label>画面内容<textarea aria-label={`第${page.number}页画面内容`} value={page.scene} rows={3} maxLength={3000} disabled={disabled} onChange={e=>onEdit(index,'scene',e.target.value)}/></label><label>排版与文字位置<textarea aria-label={`第${page.number}页排版与文字位置`} value={page.composition} rows={3} maxLength={2000} disabled={disabled} onChange={e=>onEdit(index,'composition',e.target.value)}/></label></details></>:<p>这一页还没有完整设计，生成整套方案后再继续。</p>}
          {designed&&<details className="cp-design-adjust"><summary>调整这一页</summary><label>告诉 AI 你想怎么改<textarea aria-label={`第${page.number}页调整要求`} rows={2} value={requests[page.number]||''} maxLength={1000} disabled={disabled} placeholder="例如：人物小一点，标题留白更多，减少装饰。" onChange={e=>setRequests({...requests,[page.number]:e.target.value})}/></label><small>只调整本页设计，标题正文不变。{page.image_id?'当前样张将失效，需要重新生成。':'实际效果在制作样张后查看。'}</small><button disabled={disabled||!requests[page.number]?.trim()} onClick={async()=>{if(await onAdjust(index,requests[page.number].trim()))setRequests(values=>({...values,[page.number]:''}));}}><Sparkles size={15}/>让 AI 调整这一页</button></details>}</div>
        </article>;
      })}</div>}
    </>}
  </div>;
}
