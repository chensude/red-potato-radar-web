import { num } from './api';
import type { CollectionDetail } from './NoteCollectionShared';

const reasons:Record<string,string>={target_reached:'已达到本次目标',upstream_end:'接口明确返回没有下一页',no_new_notes:'下一页为空或没有新增笔记',page_limit:'已达到10页翻页上限',invalid_cursor:'接口缺少有效翻页游标',request_error:'请求异常，已停止'};
export default function CollectionDetails({collection}:{collection:{requests:number;failures:number;details:CollectionDetail[]}|null|undefined}) {
  if(!collection)return null;
  return <details className="collection-details"><summary>采集详情{collection.failures>0?` · ${collection.failures} 项异常`:''}</summary>
    <p>接口请求 {num(collection.requests)} 次</p>
    {collection.details.map((d,i)=><div key={i}><strong>{d.name}</strong><p>{d.target?`目标 ${d.target} 篇，`:''}采到 {d.notes} 篇{d.stop_reason?' · '+(reasons[d.stop_reason]||'本轮已结束'):''}</p>
      {!!d.pages?.length&&<div className="table-wrap"><table><thead><tr><th>页码</th><th>返回</th><th>新增</th><th>下一页标记</th></tr></thead><tbody>{d.pages.map(p=><tr key={p.page}><td>{p.page}</td><td>{p.returned} 篇</td><td>{p.new} 篇</td><td>{p.has_more===true?'有':p.has_more===false?'没有':'未提供'}</td></tr>)}</tbody></table></div>}
      {d.error&&<p className="error-text">{d.error}</p>}{d.detail_errors?.map((e,j)=><p key={j}>笔记 {e.note_id.slice(-6)}：{e.error}</p>)}
      {!d.pages&&<p>旧任务未记录翻页明细；新任务会显示页码、返回数量和停止原因。</p>}
    </div>)}
  </details>;
}
