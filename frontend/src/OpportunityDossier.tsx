import { useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowRight, ExternalLink, LoaderCircle, PackageCheck, Save, Search, Send } from 'lucide-react';
import { api, dateTime, num } from './api';
import DirectionSources from './DirectionSources';
import { defaultPlan, stageLabel } from './opportunityTypes';
import type { OpportunityDetail, OpportunityStage, PreparationPlan } from './opportunityTypes';

type Props={
  detail:OpportunityDetail;initialTab?:string;admin:boolean;busy:boolean;
  notify:(message:string,error?:boolean)=>void;report:(error:unknown)=>void;
  saved:(detail:OpportunityDetail)=>void;refresh:()=>void;dirtyChanged:(dirty:boolean)=>void;
  move:(status:OpportunityStage)=>void;findProducts:()=>void;createDraft:()=>void;openNote:(id:number)=>void;
};
export default function OpportunityDossier({detail,initialTab,admin,busy,notify,report,saved,refresh,dirtyChanged,move,findProducts,createDraft,openNote}:Props){
  const [tab,setTab]=useState(initialTab==='tests'?'tests':detail.status==='approved'?'plan':'evidence');
  const [plan,setPlan]=useState<PreparationPlan>(()=>({...defaultPlan(),...detail.plan}));
  const [version,setVersion]=useState(detail.plan_version),[dirty,setDirty]=useState(false),[saving,setSaving]=useState(false);
  const [allEvidence,setAllEvidence]=useState(false),[sources,setSources]=useState(detail.source_count===0);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    const guard=(event:Event)=>{if(saving||(dirty&&!window.confirm('准备清单还没有保存，确定离开吗？')))event.preventDefault();};
    const unload=(event:BeforeUnloadEvent)=>{if(dirty||saving){event.preventDefault();event.returnValue='';}};
    window.addEventListener('radar-before-navigate',guard);window.addEventListener('beforeunload',unload);
    return()=>{window.removeEventListener('radar-before-navigate',guard);window.removeEventListener('beforeunload',unload);};
  },[dirty,saving]);
  useEffect(()=>{dirtyChanged(dirty);},[dirty]);
  useEffect(()=>{if(!dirty){setPlan({...defaultPlan(),...detail.plan});setVersion(detail.plan_version);}},[detail.plan_version,detail.id]);
  function update(change:Partial<PreparationPlan>){setPlan(value=>({...value,...change}));setDirty(true);}
  async function save(){if(saving)return;setSaving(true);try{const result=await api<{opportunity:OpportunityDetail}>('/opportunities/plan',{id:detail.id,expected_version:version,plan});if(!mounted.current)return;setDirty(false);dirtyChanged(false);setVersion(result.opportunity.plan_version);setPlan(result.opportunity.plan);saved(result.opportunity);notify('准备清单已保存');}catch(error){if(mounted.current)report(error);}finally{if(mounted.current)setSaving(false);}}
  const evidence=useMemo(()=>Array.from(new Map(detail.evidence.filter(item=>item.kind==='comment').map(item=>[item.comment_id||item.note_id+item.quote,item])).values()),[detail.evidence]);
  const checklist=[['sample','已做好一份可展示的样品'],['rights','已确认素材和内容可合法使用'],['delivery','已确定交付内容与领取方式']] as const;
  const checks=checklist.filter(([key])=>plan.checklist[key]).length;
  const notes=detail.test_notes||[];
  const published=notes.filter(note=>note.status==='published');
  return <div className="opportunity-detail opportunity-dossier">
    <header><div><span className="opportunity-detail-label">{stageLabel[detail.status]}</span><h2>{detail.title}</h2><p>{detail.source_count} 篇来源 · {detail.evidence_count} 条评论依据 · {published.length} 篇已发布测试</p></div></header>
    <div className="opportunity-tabs dossier-tabs" role="tablist" aria-label="产品方向步骤">
      <button role="tab" aria-selected={tab==='evidence'} onClick={()=>setTab('evidence')}>1. 判断需求</button>
      <button role="tab" aria-selected={tab==='plan'} onClick={()=>setTab('plan')}>2. 准备产品</button>
      <button role="tab" aria-selected={tab==='tests'} onClick={()=>setTab('tests')}>3. 测试结果{notes.length?` (${notes.length})`:''}</button>
    </div>
    {tab==='evidence'&&<>
      <section className="opportunity-answer"><dl><dt>谁需要</dt><dd>{detail.target_audience||'尚未验证，先找相关笔记。'}</dd><dt>遇到什么问题</dt><dd>{detail.problem||'尚未采集到需求依据'}</dd><dt>可以做什么</dt><dd>{[detail.product_form,...(detail.analysis.package||[])].filter(Boolean).join('；')||'先验证需求，再确定交付内容。'}</dd></dl></section>
      <section><div className="dossier-section-heading"><h3>真实评论依据</h3><button className="small" onClick={()=>setSources(value=>!value)}>{sources?'收起查找':'补充笔记依据'}</button></div>
        {evidence.length?<><div className="opportunity-evidence">{(allEvidence?evidence:evidence.slice(0,4)).map((item,index)=><blockquote key={item.comment_id||index}><p>“{item.quote}”</p><footer>{item.author_name||'评论用户'} · <a href={'https://www.xiaohongshu.com/explore/'+item.note_id} target="_blank" rel="noreferrer">来源笔记</a></footer></blockquote>)}</div>{evidence.length>4&&<button className="small dossier-more" onClick={()=>setAllEvidence(value=>!value)}>{allEvidence?'收起':`查看全部 ${evidence.length} 条`}</button>}</>:<p className="opportunity-muted">还没有评论依据，不能据此认定有人愿意购买。</p>}
        {sources&&<DirectionSources opportunityId={detail.id} keyword={detail.analysis.search_keywords?.[0]||detail.title} linkedNoteIds={detail.notes.map(note=>note.id)} admin={admin} notify={notify} report={report} onAnalyzed={()=>refresh()}/>}
      </section>
      <section><div className="dossier-section-heading"><h3>参考商品 <small>{detail.products.length} 个</small></h3><button className="small" onClick={findProducts}><Search size={13}/>找同类商品</button></div>{detail.products.length?<div className="opportunity-sources">{detail.products.map(product=>product.url?<a key={product.product_key} href={product.url} target="_blank" rel="noreferrer"><ExternalLink size={13}/>{product.title||product.product_id}{product.shop_name?` · ${product.shop_name}`:''}</a>:<span key={product.product_key}>{product.title||product.product_id}</span>)}</div>:<p className="opportunity-muted">还没关联商品。找到后保存商品或加入监控，会回到这里。</p>}</section>
      {!!detail.analysis.risks?.length&&<section><h3>还缺什么证据</h3><ul>{detail.analysis.risks.slice(0,3).map(value=><li key={value}>{value}</li>)}</ul></section>}
      {!!detail.notes.length&&<details className="opportunity-basis"><summary>查看来源笔记和 AI 分析</summary><div className="opportunity-sources">{detail.notes.map(note=><a key={note.id} href={'https://www.xiaohongshu.com/explore/'+note.id} target="_blank" rel="noreferrer"><ExternalLink size={13}/>{note.title||'来源笔记'} · 赞 {num(note.likes)} / 藏 {num(note.collects)} / 评 {num(note.comments)}</a>)}</div><p>{detail.analysis.summary}</p><small>AI 仅整理采集到的样本，不代表真实成交或收益预测。</small></details>}
    </>}
    {tab==='plan'&&<section className="dossier-plan"><div className="dossier-section-heading"><h3>先准备一个能测试的小产品</h3>{admin&&<button className="small" disabled={saving} onClick={()=>update({audience:plan.audience||detail.target_audience,deliverables:plan.deliverables||[detail.product_form,...(detail.analysis.package||[])].filter(Boolean).join('\n')})}>填入分析建议</button>}</div>
      <div className="dossier-plan-fields">
        <label>给谁用<input disabled={!admin||saving} maxLength={500} value={plan.audience} onChange={e=>update({audience:e.target.value})} placeholder="例如：第一次开家长会的小学班主任"/></label>
        <label>准备卖多少钱<input disabled={!admin||saving} maxLength={100} value={plan.price} onChange={e=>update({price:e.target.value})} placeholder="例如：先测试 19.9 元"/></label>
        <label className="full">具体交付什么<textarea disabled={!admin||saving} maxLength={4000} rows={3} value={plan.deliverables} onChange={e=>update({deliverables:e.target.value})} placeholder="例如：可编辑 PPT、逐页讲稿、家校沟通表"/></label>
        <label className="full">和现有资料有什么不同<textarea disabled={!admin||saving} maxLength={2000} rows={2} value={plan.difference} onChange={e=>update({difference:e.target.value})} placeholder="例如：按一年级上学期场景设计，拿到后只改班级信息"/></label>
      </div><div className="dossier-checklist"><h3>交付准备 <small>{checks}/3</small></h3>{checklist.map(([key,label])=><label key={key}><input type="checkbox" disabled={!admin||saving} checked={plan.checklist[key]} onChange={e=>update({checklist:{...plan.checklist,[key]:e.target.checked}})}/>{label}</label>)}</div>
      <p className="opportunity-muted">勾选表示你已完成，不是系统替你制作了资料。可先保存清单，再写测试笔记。</p>
    </section>}
    {tab==='tests'&&<>
      <section><div className="dossier-section-heading"><h3>这个方向的测试笔记</h3>{admin&&detail.status==='approved'&&<button className="small" onClick={createDraft}><Send size={13}/>写测试笔记</button>}</div>
        {notes.length?<div className="dossier-test-list">{notes.map(note=><article key={note.id}><div><strong>{note.title}</strong><small>{note.status==='published'?'已发布':'待发布'}{note.published_at?' · '+dateTime(note.published_at):''}</small>{note.status==='published'&&<p>浏览 {num(note.feedback?.views)} · 咨询 {num(note.feedback?.inquiries)} · 成交 {num(note.feedback?.orders)} <span>手动记录</span></p>}</div><button onClick={()=>openNote(note.id)}>{note.status==='published'?'记录 / 查看结果':'继续编辑'}<ArrowRight size={13}/></button></article>)}</div>:<p className="opportunity-muted">还没有测试笔记。先确认准备做这个方向，再从这里创建，后续结果会自动关联回来。</p>}
      </section>
      <section className="dossier-plan"><h3>看完结果，你的下一步</h3><label>我的决定<select value={plan.decision} disabled={!admin||saving} onChange={e=>update({decision:e.target.value as PreparationPlan['decision']})}><option value="untested">还没结论</option><option value="continue">继续做</option><option value="adjust">调整后再测</option><option value="pause">暂停这个方向</option></select></label><label>原因 / 下次要改什么<textarea rows={3} maxLength={2000} disabled={!admin||saving} value={plan.decision_note} onChange={e=>update({decision_note:e.target.value})} placeholder="例如：有人咨询，但没有成交；下一篇先展示可编辑样页。"/></label><p className="opportunity-muted">这里是你的复盘记录。竞品销量和笔记互动不等于自己的成交。</p></section>
    </>}
    {admin&&<div className="opportunity-actions dossier-actions">
      {dirty&&<><span>有未保存的修改</span><button className="primary" disabled={saving} onClick={()=>void save()}>{saving?<LoaderCircle className="spin" size={15}/>:<Save size={15}/>}保存清单与决定</button></>}
      {!dirty&&detail.status==='candidate'&&<button className="primary" disabled={busy} onClick={()=>move('approved')}><PackageCheck size={15}/>准备做这个</button>}
      {!dirty&&detail.status==='approved'&&<button className="primary" disabled={busy} onClick={createDraft}><Send size={15}/>写一篇测试笔记</button>}
      {!dirty&&detail.status==='archived'&&<button className="primary" disabled={busy} onClick={()=>move('candidate')}>重新判断</button>}
      {!dirty&&detail.status==='approved'&&<button disabled={busy} onClick={()=>move('candidate')}>回到待判断</button>}
      {!dirty&&detail.status!=='archived'&&<button disabled={busy} onClick={()=>move('archived')}><Archive size={15}/>暂不考虑</button>}
    </div>}
  </div>;
}
