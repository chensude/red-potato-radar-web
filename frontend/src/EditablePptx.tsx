import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { ArrowDown, ArrowUp, Download, Play, ScanLine } from 'lucide-react';
import { api } from './api';
import { imageUrl } from './courseStudio';
import type { CourseProject } from './courseStudio';
import type { EditablePage, LayerId, PreparedPage, Rect, Selection, TextLayer } from './editable-pptx-export';
import { usePublishingGuard } from './usePublishingGuard';
import './editable-pptx.css';

type Point = {x:number;y:number};
type Gesture = {start:Point;layer?:LayerId;original?:Rect};
type Props = {project:CourseProject;initial:number};
const geometry = (r:Rect)=>({left:`${100*r.x}%`,top:`${100*r.y}%`,width:`${100*r.w}%`,height:`${100*r.h}%`});
const clamp = (n:number,max=1)=>Math.min(max,Math.max(0,n));
const layerIndex = (id:LayerId)=>Number(id.split('-')[1]);
const selection = (a:Point,b:Point)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)});

export default function EditablePptx({project,initial}:Props) {
  const [index,setIndex]=useState(initial),[drafts,setDrafts]=useState<Record<number,EditablePage>>({});
  const [selected,setSelected]=useState<LayerId>(),[mode,setMode]=useState<Selection['mode']>();
  const [box,setBox]=useState<Rect>(),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const [play,setPlay]=useState<number>(),[all,setAll]=useState(true);
  const [downloaded,setDownloaded]=useState<Record<number,EditablePage>>();
  const canvas=useRef<HTMLDivElement>(null),gesture=useRef<Gesture>(undefined);
  const page=project.pages[index],draft=drafts[index]?.imageId===page?.image_id?drafts[index]:undefined;
  const texts=draft?.texts??[],subjects=draft?.subjects??[];
  const available=project.pages.filter(p=>p.image_id).length;
  const edited=Object.entries(drafts).filter(([key,item])=>project.pages[Number(key)]?.image_id===item.imageId).length;
  const currentText=selected?.startsWith('text-')?texts[layerIndex(selected)]:undefined;
  const animationIndex=selected&&draft?draft.animations.indexOf(selected):-1;

  usePublishingGuard(edited>0&&drafts!==downloaded,!!busy,'还有未下载的 PPTX 修改，确定离开？');
  function selectPage(next:number) {
    setIndex(next);setSelected(undefined);setMode(undefined);setPlay(undefined);setError('');
  }
  function update(change:(current:EditablePage)=>EditablePage) {
    setDrafts(items=>{
      const current=items[index];
      return current&&current.imageId===page?.image_id?{...items,[index]:change(current)}:items;
    });
  }
  function splitPage(index:number,imageId:string,boxes:Selection[]) {
    return api<PreparedPage>('/production/editable-page',{id:project.id,index,image_id:imageId,boxes});
  }
  async function prepare(boxes:Selection[],remove?:number) {
    const imageId=page?.image_id;
    if (!imageId) return;
    setBusy(boxes.length||draft?'正在更新图层…':'正在识别页面文字…');
    setError('');
    try {
      const result=await splitPage(index,imageId,boxes);
      const animations=draft?.animations.flatMap(id=>{
        if (remove===undefined||!id.startsWith('subject-')) return [id];
        const i=layerIndex(id);
        return i===remove?[]:[i>remove?`subject-${i-1}` as const:id];
      })??[];
      const previousSubjects=draft?.subjects.filter((_,i)=>i!==remove)??[];
      setDrafts(items=>({...items,[index]:{
        ...result,imageId,boxes,animations,texts:draft?.texts??result.texts,
        subjects:result.subjects.map((layer,i)=>previousSubjects[i]?{...layer,x:previousSubjects[i].x,y:previousSubjects[i].y}:layer),
      }}));
      setSelected(remove!==undefined?undefined:boxes.length>(draft?.boxes.length??0)?`subject-${boxes.length-1}`:undefined);
      setMode(undefined);
    } catch (err) {
      setError(err instanceof Error?err.message:'页面拆分失败');
    } finally {
      setBusy('');
    }
  }
  async function splitRemaining() {
    setError('');
    const remaining=project.pages.flatMap((page,index)=>
      page.image_id&&drafts[index]?.imageId!==page.image_id?[{index,imageId:page.image_id}]:[]);
    let failedPage=0;
    try {
      for (const [i,{index,imageId}] of remaining.entries()) {
        failedPage=index+1;
        setBusy(`正在拆分文字 ${i+1} / ${remaining.length} 页…`);
        const layers=await splitPage(index,imageId,[]);
        setDrafts(items=>({...items,[index]:{...layers,imageId,boxes:[],animations:[]}}));
      }
    } catch (err) {
      setError(`第 ${failedPage} 页拆分失败。 ${err instanceof Error?err.message:'请重试'}`);
    } finally {
      setBusy('');
    }
  }
  function point(event:PointerEvent):Point {
    const bounds=canvas.current!.getBoundingClientRect();
    return {x:clamp((event.clientX-bounds.left)/bounds.width),y:clamp((event.clientY-bounds.top)/bounds.height)};
  }
  function start(event:PointerEvent<HTMLDivElement>) {
    if (busy||play!==undefined||event.button!==0||!draft) return;
    const layer=(event.target as HTMLElement).closest<HTMLElement>('[data-layer]')?.dataset.layer as LayerId|undefined;
    if (mode) {
      const start=point(event);
      gesture.current={start};
      setBox({...start,w:0,h:0});
    } else {
      setSelected(layer);
      if (!layer) return;
      gesture.current={start:point(event),layer,original:layer.startsWith('text-')?texts[layerIndex(layer)]:subjects[layerIndex(layer)]};
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event:PointerEvent<HTMLDivElement>) {
    const drag=gesture.current;
    if (!drag) return;
    const at=point(event);
    if (!drag.layer||!drag.original) {
      setBox(selection(drag.start,at));
      return;
    }
    const {layer,original}=drag;
    const x=clamp(original.x+at.x-drag.start.x,1-original.w),y=clamp(original.y+at.y-drag.start.y,1-original.h);
    const field=layer.startsWith('text-')?'texts':'subjects';
    update(current=>({...current,[field]:current[field].map((item,i)=>i===layerIndex(layer)?{...item,x,y}:item)}));
  }
  function finish(event:PointerEvent<HTMLDivElement>) {
    const drag=gesture.current;
    gesture.current=undefined;
    setBox(undefined);
    if (!drag||drag.layer||!mode||!draft) return;
    const r=selection(drag.start,point(event));
    if (r.w<0.02||r.h<0.02) {
      setError('按住并拖动鼠标，把主体完整框起来');
      return;
    }
    void prepare([...draft.boxes,{...r,mode}]);
  }
  function editText(change:Partial<TextLayer>) {
    if (!selected) return;
    update(current=>({...current,
      animations:change.text?.trim()===''?current.animations.filter(id=>id!==selected):current.animations,
      texts:current.texts.map((item,i)=>i===layerIndex(selected)?{
        ...item,...change,colors:change.color!==undefined||change.text!==undefined?undefined:item.colors,
      }:item),
    }));
  }
  function animate(id:LayerId,checked:boolean) {
    update(current=>({...current,animations:checked?[...current.animations,id]:current.animations.filter(item=>item!==id)}));
  }
  function reorder(from:number,step:number) {
    update(current=>{
      const animations=[...current.animations];
      const [id]=animations.splice(from,1);
      animations.splice(from+step,0,id);
      return {...current,animations};
    });
  }
  function visible(id:LayerId) {
    const i=draft?.animations.indexOf(id)??-1;
    return play===undefined||i<0||i<play;
  }
  async function download() {
    setBusy('正在打包 PPTX…');
    setError('');
    try {
      const {exportEditablePptx}=await import('./editable-pptx-export');
      const blob=await exportEditablePptx(project,drafts,all);
      const url=URL.createObjectURL(blob);
      const link=document.createElement('a');
      link.href=url;
      link.download=`${project.brief.title||'课件'}-可编辑.pptx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
      setDownloaded(drafts);
    } catch (err) {
      setError(err instanceof Error?err.message:'PPTX 导出失败');
    } finally {
      setBusy('');
    }
  }
  const label=(id:LayerId)=>id.startsWith('text-')?texts[layerIndex(id)]?.text||'空文字':`主体 ${layerIndex(id)+1}`;
  return <section className="cp-editable-workspace" aria-label="PPTX 编辑器">
    <div className="cp-editable-main">
      <nav className="cp-editable-pages" aria-label="课件页面">
        <h3>全部页面 <small>{project.pages.length} 页</small></h3>
        <div className="cp-editable-page-list">{project.pages.map((item,i)=>{
          const split=!!item.image_id&&drafts[i]?.imageId===item.image_id;
          return <button key={i} type="button" disabled={!!busy||!item.image_id} aria-current={i===index?'page':undefined}
            onClick={()=>selectPage(i)}>
            {item.image_id?<img src={imageUrl(item.image_id,320)} alt="" width={320} height={180} loading="lazy" decoding="async"/>:<span className="cp-editable-page-placeholder"/>}
            <span><strong>{i+1}. {item.title||'未命名页面'}</strong><small>{split?'已拆分':item.image_id?'待拆分':'未出图'}</small></span>
          </button>;
        })}</div>
      </nav>
      <section className="cp-editable-preview">
        <div className="cp-editable-tools">
          <strong>第 {index+1} 页</strong>
          {!draft?<button type="button" disabled={!!busy} onClick={()=>void prepare([])}><ScanLine size={16}/>拆分文字</button>:play===undefined?<div className="cp-editable-tools">
            <button type="button" aria-pressed={mode==='subject'} disabled={!!busy||subjects.length>=12} onClick={()=>{setMode(mode==='subject'?undefined:'subject');setError('');}}>框选主体</button>
            <button type="button" aria-pressed={mode==='rectangle'} disabled={!!busy||subjects.length>=12} onClick={()=>{setMode(mode==='rectangle'?undefined:'rectangle');setError('');}}>矩形提取</button>
            <button type="button" disabled={!!busy||!draft.animations.length} onClick={()=>{setMode(undefined);setPlay(0);}}><Play size={15}/>预览动画</button>
          </div>:<div className="cp-editable-tools">
            <button type="button" disabled={play>=draft.animations.length} onClick={()=>setPlay(play+1)}>下一次点击 · {play}/{draft.animations.length}</button>
            <button type="button" onClick={()=>setPlay(undefined)}>退出预览</button>
          </div>}
          {play===undefined&&edited<available&&available>1&&<button type="button" disabled={!!busy} onClick={()=>void splitRemaining()}>批量拆分文字</button>}
        </div>
        <div className="cp-editable-slide" data-mode={mode} ref={canvas} onPointerDown={start} onPointerMove={move} onPointerUp={finish}
          onPointerCancel={()=>{gesture.current=undefined;setBox(undefined);}}>
          {page?.image_id&&<img className="cp-editable-background" alt={page.title} draggable={false} src={draft?.background??imageUrl(page.image_id,960)}/>}
          {subjects.map((item,i)=>{
            const id=`subject-${i}` as const;
            return visible(id)&&<img draggable={false} key={id} data-layer={id} data-selected={play===undefined&&selected===id}
              className="cp-editable-layer" style={geometry(item)} src={item.image} alt={label(id)}/>;
          })}
          {texts.map((item,i)=>{
            const id=`text-${i}` as const;
            return visible(id)&&item.text&&<span key={id} data-layer={id} data-selected={play===undefined&&selected===id} className="cp-editable-layer cp-editable-text"
              style={{...geometry(item),fontSize:`${item.size/9.6}cqw`,color:'#'+item.color}}>{item.colors?.length?
                <span>{Array.from(item.text,(char,key)=><span key={key} style={{color:'#'+(item.colors?.[key]||item.color)}}>{char}</span>)}</span>:item.text}</span>;
          })}
          {box&&<span className="cp-editable-selection" style={geometry(box)}/>}
        </div>
        <p className="cp-editable-hint">{mode?'框住整个主体，四周留一点空隙。':draft?'可拖动文字或主体。请检查文字、边缘和补齐后的背景。':'拆分后，识别到的字会变成可编辑的文字框。'}</p>
      </section>
      <aside className="cp-editable-layers">
        <h3>本页图层</h3>
        {!draft&&<p>拆分文字后可编辑图层。</p>}
        {draft&&!texts.length&&!subjects.length&&<p>没有识别到文字，可以框选插画。</p>}
        <div className="cp-editable-layer-list">
          {[...texts.map((_,i)=>`text-${i}` as const),...subjects.map((_,i)=>`subject-${i}` as const)].map(id=>{
            const order=draft?.animations.indexOf(id)??-1;
            return <button type="button" title={label(id)} key={id} aria-pressed={id===selected} disabled={!!busy||play!==undefined}
              onClick={()=>{setSelected(id);setMode(undefined);}}><span>{label(id)}</span>{order>=0&&<small>动画 {order+1}</small>}</button>;
          })}
        </div>
        {draft&&selected&&play===undefined&&<fieldset disabled={!!busy}>
          {currentText?<><label>文字<textarea value={currentText.text} maxLength={300} rows={2} onChange={event=>editText({text:event.target.value})}/></label>
            <div className="cp-editable-tools"><label>字号 <input type="number" min={6} max={120} value={currentText.size} onChange={event=>editText({size:Math.max(6,clamp(Number(event.target.value),120))})}/></label>
              <label>颜色 <input type="color" value={'#'+currentText.color} onChange={event=>editText({color:event.target.value.slice(1)})}/></label></div></>:
            <button type="button" onClick={()=>{const i=layerIndex(selected);void prepare(draft.boxes.filter((_,key)=>i!==key),i);}}>撤销提取这个主体</button>}
          <label className="cp-editable-check"><input type="checkbox" checked={animationIndex>=0} disabled={!!currentText&&!currentText.text.trim()}
            onChange={event=>animate(selected,event.target.checked)}/>点击时出现</label>
          {animationIndex>=0&&<div className="cp-editable-tools">
            <button type="button" disabled={animationIndex===0} onClick={()=>reorder(animationIndex,-1)}><ArrowUp size={14}/>提前</button>
            <button type="button" disabled={animationIndex===draft.animations.length-1} onClick={()=>reorder(animationIndex,1)}><ArrowDown size={14}/>延后</button>
          </div>}
        </fieldset>}
      </aside>
    </div>
    <footer><div><p>已拆分 {edited} / {available} 页 · 离开项目或刷新前请下载</p>
      {edited<available&&<label className="cp-editable-check"><input type="checkbox" disabled={!!busy} checked={all} onChange={event=>setAll(event.target.checked)}/>同时带上其余已出图页面（整图）</label>}
      {busy&&<p role="status">{busy}</p>}{error&&<p role="alert">{error}</p>}</div>
      <button type="button" className="cp-primary" disabled={!!busy||!edited} onClick={()=>void download()}><Download size={16}/>下载 PPTX</button>
    </footer>
  </section>;
}
