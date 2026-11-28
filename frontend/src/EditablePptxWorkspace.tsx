import { useState } from 'react';
import { ArrowLeft, ArrowRight, Search } from 'lucide-react';
import EditablePptx from './EditablePptx';
import { imageUrl, useCourse } from './courseStudio';
import './course-studio.css';

type Props = {
  product?:string;
  page?:string;
  onSelect:(id?:string)=>void;
  report:(message:string)=>void;
};

export default function EditablePptxWorkspace({product,page,onSelect,report}:Props) {
  const {project,projects,loading,error}=useCourse(product,report);
  const [query,setQuery]=useState('');
  const search=query.trim().toLowerCase();
  const available=projects.filter(item=>item.pages.some(slide=>slide.image_id));
  const matches=available.filter(item=>[item.brief.title,item.brief.grade,item.brief.subject]
    .some(value=>value?.toLowerCase().includes(search)));
  const requested=Number(page)-1;
  const first=project?.pages.findIndex(slide=>!!slide.image_id)??-1;
  const initial=project?.pages[requested]?.image_id?requested:first;

  return <section className="course-studio cp-editable-route">
    <div className="cp-page-title">
      <div>
        {product&&<button className="cp-back" type="button" onClick={()=>onSelect()}><ArrowLeft size={15}/>选择其他商品</button>}
        <h1>图片转可编辑 PPTX</h1>
        {project&&<p>{project.brief.title||'未命名商品'}{project.style_parent_id?'（换画风版）':''}</p>}
        {!product&&<p>选择工作台里已出图的商品，打开整套课件。</p>}
      </div>
    </div>
    {loading?<p role="status">正在读取商品课件…</p>:error?<p role="alert">{error}</p>:project?
      initial>=0?<EditablePptx key={project.id} project={project} initial={initial}/>:<p>这个商品还没有已出图的页面。</p>:
      <section aria-label="选择商品">
        <div className="cp-library-toolbar">
          <h2 className="cp-section-title">选择商品</h2>
          {!!available.length&&<label className="cp-library-search"><Search size={16}/>
            <input aria-label="搜索商品" placeholder="搜索标题、年级或品类" value={query} onChange={event=>setQuery(event.target.value)}/>
          </label>}
        </div>
        <div className="cp-project-grid">{matches.map(item=>{
          const cover=item.pages.find(slide=>slide.image_id)?.image_id;
          const finished=item.pages.filter(slide=>slide.image_id).length;
          return <article key={item.id} className="cp-project-card">
            <button className="cp-project-main" type="button" onClick={()=>onSelect(item.id)}>
              <img src={imageUrl(cover!,480)} width={480} height={270} alt="" loading="lazy" decoding="async"/>
              <span className="cp-project-copy">
                <strong>{item.brief.title||'未命名商品'}{item.style_parent_id?'（换画风版）':''}</strong>
                <small>{finished===item.pages.length?`共 ${finished} 页`:`${finished} / ${item.pages.length} 页已出图`}</small>
                <span>打开课件<ArrowRight size={14}/></span>
              </span>
            </button>
          </article>;
        })}</div>
        {!matches.length&&<p>{available.length?'没有找到匹配的商品。':'商品出图后会显示在这里。'}</p>}
      </section>}
  </section>;
}
