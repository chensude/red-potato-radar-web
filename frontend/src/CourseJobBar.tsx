import { LoaderCircle } from 'lucide-react';
import { promptAction } from './ConfirmDialog';
import type { CourseProject } from './courseStudio';
export default function CourseJobBar({project,disabled,action}:{
  project:CourseProject;disabled:boolean;action:(path:string,data:object)=>Promise<unknown>;
}) {
  const j=project.job;
  if(!j||j.status==='done')return null;
  const active=['queued','running'].includes(j.status);
  const imageTask=['master','sample','pages','note_background','note_cover'].includes(j.kind);
  const settled=new Set([...j.data.done,...(j.data.failed_pages??[])]);
  const generating=j.kind==='pages'?Object.keys(j.data.tasks).filter(index=>!settled.has(index)).length:0;
  return <div className={'cp-job '+(active?'active':'warning')} role="status">
    {active&&<LoaderCircle size={18} className="cp-spin"/>}
    <span><strong>{j.message}</strong>{active&&imageTask&&<small>已完成 {j.data.done.length} 张{generating>0?` · 正在生成 ${generating} 张`:''}</small>}</span>
    {active&&<button disabled={disabled} onClick={()=>void action('cancel',{job_id:j.id})}>停止后续生成</button>}
    {j.status==='paused'&&<>
      <button disabled={disabled} onClick={()=>void action('resume',{job_id:j.id})}>继续原任务</button>
      <button disabled={disabled} onClick={()=>void action('cancel',{job_id:j.id})}>保存当前任务后停止</button>
    </>}
    {j.status==='unknown'&&<details><summary>高级恢复</summary><p>仅在客服或技术人员指导下使用原任务编号继续查询，不会重复生成。</p><button disabled={disabled} onClick={async()=>{
      const task=await promptAction('粘贴已经生成过的原任务编号，系统只会继续查询，不会重新提交。',{title:'关联已有任务',confirmLabel:'使用任务编号',placeholder:'粘贴原任务编号',required:true});
      if(task)void action('resume',{job_id:j.id,task_id:task});
    }}>填写原任务编号</button></details>}
    {!active&&j.status!=='done'&&j.status!=='unknown'&&Object.keys(j.data.tasks).length>0&&<details>
      <summary>高级任务信息</summary>
      {Object.entries(j.data.tasks).map(([index,id])=><code key={index}>{index==='-3'?'AI首图':index==='-2'?'笔记背景':index==='-1'?'主画面':'第'+(Number(index)+1)+'页'}：{id}</code>)}
    </details>}
  </div>;
}
