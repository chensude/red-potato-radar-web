import { LoaderCircle } from 'lucide-react';
import type { CourseProject } from './courseStudio';
export default function CourseJobBar({project,disabled,action}:{
  project:CourseProject;disabled:boolean;action:(path:string,data:object)=>Promise<unknown>;
}) {
  const j=project.job;
  if(!j)return null;
  const active=['queued','running'].includes(j.status);
  const imageTask=['master','sample','pages'].includes(j.kind);
  return <div className={'cp-job '+(j.status==='done'?'success':active?'active':'warning')} role="status">
    {active&&<LoaderCircle size={18} className="cp-spin"/>}
    <span><strong>{j.message}</strong>{active&&<small>
      已保存到服务器，可离开此页。{j.data.model}{imageTask?` · 已完成 ${j.data.done.length} 张`:''}
    </small>}</span>
    {active&&<button disabled={disabled} onClick={()=>void action('cancel',{job_id:j.id})}>停止后续生成</button>}
    {j.status==='paused'&&<>
      <button disabled={disabled} onClick={()=>void action('resume',{job_id:j.id})}>继续原任务</button>
      <button disabled={disabled} onClick={()=>void action('cancel',{job_id:j.id})}>保存当前任务后停止</button>
    </>}
    {j.status==='unknown'&&<button disabled={disabled} onClick={()=>{
      const task=prompt('请在 APIMart 后台核对后粘贴原任务编号；不会重新提交计费');
      if(task)void action('resume',{job_id:j.id,task_id:task});
    }}>填写原任务编号</button>}
    {!active&&j.status!=='done'&&Object.keys(j.data.tasks).length>0&&<details>
      <summary>服务商任务编号</summary>
      {Object.entries(j.data.tasks).map(([index,id])=><code key={index}>
        {index==='-1'?'主画面':'第'+(Number(index)+1)+'页'}：{id}
      </code>)}
    </details>}
  </div>;
}
