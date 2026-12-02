import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, PointerEvent, SetStateAction } from 'react';
import { AlignLeft, ArrowDown, ArrowUp, Bold, Eraser, Minus, Play, Plus, Save, ScanLine, Trash2, Undo2 } from 'lucide-react';
import { api, ApiError } from './api';
import { imageUrl } from './courseStudio';
import type { CourseProject } from './courseStudio';
import type { AnimationStep, EditablePage, EraserPath, EraserSize, EraserStroke, LayerId, PreparedPage, Rect, Selection, TextLayer } from './editable-pptx-export';
import type { DraftSave } from './editable-draft-storage';
import { canCurveText, compactCourseDigit, courseDateStyle, courseFontFamily, courseFontIsReady, courseFontPairs, courseFonts, courseFontSamples, courseTextBold, courseTextBox, courseTextGlyphs, courseTextMaxWidth, defaultCourseLineHeight, fittedCourseFontSize, loadCourseFont,
  localCourseFontSource, localCourseFonts, otherCourseFonts, recommendedCourseFonts, resolveCourseFont } from './courseFonts';
import type { CourseFont } from './courseFonts';
import { alignParagraph, courseParagraphs, normalizeBodySizes } from './courseParagraphs';
import { mergeCourseText, replaceCourseText } from './course-text-layers';
import { addSubjectAnimation, classroomSteps } from './classroom-animation';
import { entranceEffects } from './course-effects';
import CourseThumbnail from './CourseThumbnail';
import './editable-pptx.css';

type Point = {x:number;y:number};
type Gesture = {start:Point;layer?:LayerId;original?:Rect;center?:Point;changed?:boolean;stroke?:EraserPath;members?:Map<number,Rect>};
type PageDraft = EditablePage & {undo?:EditablePage[]};
type AppliedTypeface = {font:CourseFont;override:TextLayer['font']};
type CharacterSelection = {text:string;from:number;to:number};
export type EditableDrafts = Record<number,PageDraft>;
type Props = {project:CourseProject;disabled:boolean;index:number;onPageChange:(index:number)=>void;drafts:EditableDrafts;setDrafts:Dispatch<SetStateAction<EditableDrafts>>;onBusy:(busy:boolean)=>void;draftSave:DraftSave};
const geometry = (r:Rect)=>({left:`${100*r.x}%`,top:`${100*r.y}%`,width:`${100*r.w}%`,height:`${100*r.h}%`});
const clamp = (n:number,max=1)=>Math.min(max,Math.max(0,n));
const layerIndex = (id:LayerId)=>Number(id.split('-')[1]);
const selection = (a:Point,b:Point)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)});
const parallelPages = 2;
const eraserRadius:Record<EraserSize,number>={fine:.004,normal:.008,wide:.022};

function withUndo(current:PageDraft,next:EditablePage,record:boolean) {
  const {undo=[],...previous}=current;
  return {...next,undo:record?[...undo.slice(-19),previous]:undo};
}

function TextNumberInput({label,value,min,max,step,unit,onChange,onDone}:{
  label:string;value:number|string;min:number;max:number;step:number;unit?:string;onChange:(value:number)=>void;onDone:()=>void;
}) {
  const [editing,setEditing]=useState<string>();
  return <label>{label} <input aria-label={label} type="number" min={min} max={max} step={step}
    value={editing??value} placeholder={value===''?'混合':undefined} onChange={event=>{
      setEditing(event.currentTarget.value);
      const number=event.currentTarget.valueAsNumber;
      if (Number.isFinite(number)) {
        const next=Math.max(min,Math.min(max,number));
        if (next!==value) onChange(next);
      }
    }}
    onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();event.currentTarget.blur();}}}
    onBlur={()=>{
      setEditing(undefined);
      onDone();
    }}/>{unit}</label>;
}

function textContents(item:TextLayer,font:CourseFont,size:number) {
  const curve=canCurveText(item.text)?item.curve??0:0;
  const chars=Array.from(item.text);
  const date=courseDateStyle(item);
  if (!curve&&!date) return item.colors?.length||item.boldChars?.length||chars.some(char=>compactCourseDigit(font,char))?chars.map((char,i)=>{
    const digitFont=compactCourseDigit(font,char);
    return <span key={i} style={{fontFamily:digitFont?courseFontFamily(digitFont):undefined,
      fontWeight:courseTextBold(item,digitFont??font,i)?700:400,
      color:'#'+(item.colors?.[i]||item.color)}}>{char}</span>;
  }):item.text;
  return courseTextGlyphs(item,size,font,curve).map((glyph,i)=>
    <span key={i} style={{display:curve?'inline-block':undefined,color:'#'+(item.colors?.[i]||item.color),
      fontFamily:glyph.font!==font?courseFontFamily(glyph.font):undefined,fontWeight:glyph.bold?700:400,
      fontSize:date?`${glyph.scale}em`:undefined,
      transform:curve?`translateY(${glyph.offset/9.6}cqw) rotate(${glyph.angle}deg)`:undefined}}>{glyph.char}</span>);
}

function retainTextStyle<T>(previousText:string,text:string,style:T[]|undefined,defaultValue:T) {
  if (!style?.length||text===previousText) return style;
  const previous=Array.from(previousText),next=Array.from(text);
  const limit=Math.min(previous.length,next.length);
  let prefix=0,suffix=0;
  while (prefix<limit&&previous[prefix]===next[prefix]) prefix++;
  while (suffix<limit-prefix&&previous[previous.length-1-suffix]===next[next.length-1-suffix]) suffix++;
  return next.map((_,i)=>{
    if (i<prefix) return style[i]??defaultValue;
    if (i>=next.length-suffix) return style[previous.length-next.length+i]??defaultValue;
    return defaultValue;
  });
}

export default function EditablePptx({project,disabled,index,onPageChange,drafts,setDrafts,onBusy,draftSave}:Props) {
  const [selectedLayers,setSelectedLayers]=useState<LayerId[]>([]),[mode,setMode]=useState<Selection['mode']|'erase'>();
  const [selectedCharacters,setSelectedCharacters]=useState<CharacterSelection>();
  const [multiMode,setMultiMode]=useState(false);
  const [box,setBox]=useState<Rect>(),[busy,setStatus]=useState(''),[error,setError]=useState('');
  const [brush,setBrush]=useState<EraserPath>();
  const [brushSize,setBrushSize]=useState<EraserSize>('normal');
  const [zoom,setZoom]=useState(1);
  const [guides,setGuides]=useState<{x:boolean;y:boolean}>();
  const [batching,setBatching]=useState(false),[splitting,setSplitting]=useState<number[]>([]);
  const [suggestions,setSuggestions]=useState<Selection[]>([]);
  const [showOriginal,setShowOriginal]=useState(false);
  const [play,setPlay]=useState<number>();
  const [loadedFonts,setLoadedFonts]=useState<Partial<Record<CourseFont,{sample:string;error?:string}>>>({});
  const [fontRetry,setFontRetry]=useState(0);
  const workspace=useRef<HTMLElement>(null),canvas=useRef<HTMLDivElement>(null),gesture=useRef<Gesture>(undefined);
  const viewport=useRef<HTMLDivElement>(null);
  const zoomAnchor=useRef<{point:Point;offset:Point}>(undefined);
  const appliedFonts=useRef(new Map<string,AppliedTypeface>());
  const editGroup=useRef<{key:string;last:number}>(undefined);
  const page=project.pages[index],draft=drafts[index]?.imageId===page?.image_id?drafts[index]:undefined;
  const texts=draft?.texts??[],subjects=draft?.subjects??[];
  const selected=selectedLayers.at(-1);
  const selectedTextIndices=selectedLayers.filter(id=>id.startsWith('text-')).map(layerIndex);
  const selectedTexts=selectedTextIndices.map(i=>texts[i]).filter(Boolean);
  const multiText=selectedTexts.length>1;
  const mergeIndices=selectedTextIndices.filter(i=>texts[i]?.text.trim());
  const setSelected=useCallback((id?:LayerId)=>{
    setSelectedLayers(id?[id]:[]);
    setSelectedCharacters(undefined);
  },[]);
  const processing=disabled||!!busy||batching||draftSave.loading;
  const canUndo=!!draft?.undo?.length&&!disabled&&!busy&&play===undefined&&!showOriginal;
  const available=project.pages.filter(p=>p.image_id).length;
  const edited=Object.entries(drafts).filter(([key,item])=>project.pages[Number(key)]?.image_id===item.imageId).length;
  const selectedTextIndex=selected?.startsWith('text-')?layerIndex(selected):-1;
  const currentText=texts[selectedTextIndex];
  const characterRange=!multiText&&selectedCharacters?.text===currentText?.text?selectedCharacters:undefined;
  const steps=draft?.animations??[];
  const stepFor=(id:LayerId)=>steps.findIndex(step=>step.layers.includes(id));
  const animationIndex=selected?stepFor(selected):-1;
  const fontFor=(layer:TextLayer)=>resolveCourseFont(layer,page?.title??'',project.style);
  const boldValues=selectedTexts.flatMap(text=>{
    const font=fontFor(text),chars=Array.from(text.text),date=courseDateStyle(text);
    if (!chars.length) return [courseTextBold(text,font)];
    return chars.flatMap((char,i)=>{
      if (characterRange&&(i<characterRange.from||i>=characterRange.to)) return [];
      const face=date&&i<chars.length-1?'fredoka':compactCourseDigit(font,char)??font;
      return [courseTextBold(text,face,i)];
    });
  });
  const allBold=boldValues.length>0&&boldValues.every(Boolean);
  const mixedBold=!allBold&&boldValues.some(Boolean);
  const previewTypeface=texts.map((item,i)=>{
    const key=`${draft?.imageId}:${i}`;
    const requested=fontFor(item);
    const ready=courseFontPairs(item,requested).every(([font,sample])=>courseFontIsReady(font,sample));
    const previous=appliedFonts.current.get(key);
    if (ready) return {key,ready,item,font:requested};
    if (previous) {
      const earlier={...item,font:previous.override};
      if (courseFontPairs(earlier,previous.font).every(([font,sample])=>courseFontIsReady(font,sample))) {
        return {key,ready,item:earlier,font:previous.font};
      }
    }
    return {key,ready,item:{...item,font:'default' as const},font:'default' as const};
  });
  const fontSamples=courseFontSamples(texts.flatMap(text=>courseFontPairs(text,fontFor(text))));
  const pageFonts=JSON.stringify(fontSamples);
  const selectedFonts=new Set(selectedTexts.flatMap(text=>courseFontPairs(text,fontFor(text)).map(([font])=>font)));
  const selectedSamples=fontSamples.filter(([font])=>selectedFonts.has(font));
  const fontLoading=selectedSamples.some(([font,sample])=>loadedFonts[font]?.sample!==sample);
  const fontError=selectedSamples.map(([font])=>loadedFonts[font]?.error).find(Boolean);
  const paragraph=!multiText&&currentText?courseParagraphs(texts,page.title).find(group=>group.includes(selectedTextIndex)):undefined;
  const textGroups=(draft?.textGroups??courseParagraphs(texts,page.title,true))
    .map(group=>group.filter(i=>texts[i]?.text.trim()&&!texts[i].text.includes('\n')))
    .filter(group=>group.length>1);
  const layoutParagraph=multiText?selectedTextIndices:textGroups.find(group=>group.includes(selectedTextIndex));
  const paragraphSize=paragraph?Math.min(...paragraph.map(i=>
    fittedCourseFontSize(courseTextBox(texts[i],page.title),fontFor(texts[i])))):undefined;
  const canUnifySize=paragraphSize!==undefined&&paragraph?.some(i=>texts[i].size!==paragraphSize);

  useLayoutEffect(()=>{
    for (const entry of previewTypeface) {
      if (entry.ready) appliedFonts.current.set(entry.key,{font:entry.font,override:entry.item.font});
    }
  });

  useEffect(()=>{
    let current=true;
    for (const [font,sample] of JSON.parse(pageFonts) as [CourseFont,string][]) {
      function finish(error?:string) {
        if(current)setLoadedFonts(previous=>({...previous,[font]:{sample,error}}));
      }
      void loadCourseFont(font,sample).then(()=>finish(),error=>finish(error.message));
    }
    return ()=>{current=false;};
  },[pageFonts,fontRetry]);

  useEffect(()=>{
    if (play===undefined||play>=steps.length) return;
    const timer=window.setTimeout(()=>setPlay(play+1),1100);
    return ()=>window.clearTimeout(timer);
  },[play,steps.length]);

  const zoomCanvas=useCallback((scale:number,client?:Point)=>{
    const frame=viewport.current,slide=canvas.current;
    const next=Math.max(1,Math.min(4,scale));
    if (!frame||!slide||next===zoom||gesture.current) return;
    const view=frame.getBoundingClientRect(),bounds=slide.getBoundingClientRect();
    const x=client?.x??view.left+frame.clientWidth/2;
    const y=client?.y??view.top+frame.clientHeight/2;
    zoomAnchor.current={point:{x:clamp((x-bounds.left)/bounds.width),y:clamp((y-bounds.top)/bounds.height)},
      offset:{x:x-view.left,y:y-view.top}};
    setZoom(next);
  },[zoom]);

  useEffect(()=>{
    const frame=viewport.current;
    if (!frame) return;
    const wheel=(event:WheelEvent)=>{
      if (!(event.ctrlKey||event.metaKey)||!event.deltaY) return;
      event.preventDefault();
      zoomCanvas(zoom+(event.deltaY<0?.25:-.25),{x:event.clientX,y:event.clientY});
    };
    const keyboard=(event:KeyboardEvent)=>{
      if (!(event.ctrlKey||event.metaKey)||event.altKey||!['+','=','-','0'].includes(event.key)) return;
      event.preventDefault();
      zoomCanvas(event.key==='0'?1:zoom+(event.key==='-'?-.25:.25));
    };
    frame.addEventListener('wheel',wheel,{passive:false});
    frame.addEventListener('keydown',keyboard);
    return ()=>{
      frame.removeEventListener('wheel',wheel);
      frame.removeEventListener('keydown',keyboard);
    };
  },[zoom,zoomCanvas]);

  useLayoutEffect(()=>{
    const frame=viewport.current,slide=canvas.current,anchor=zoomAnchor.current;
    if (!frame||!slide||!anchor) return;
    zoomAnchor.current=undefined;
    frame.scrollLeft=slide.clientWidth*anchor.point.x-anchor.offset.x;
    frame.scrollTop=slide.clientHeight*anchor.point.y-anchor.offset.y;
  },[zoom]);

  const undo=useCallback(()=>{
    if (!canUndo||gesture.current) return;
    setDrafts(items=>{
      const current=items[index];
      const history=current?.undo;
      const previous=history?.at(-1);
      if (!history||!previous||current?.imageId!==page?.image_id) return items;
      return {...items,[index]:{...previous,undo:history.slice(0,-1)}};
    });
    if (selected?.startsWith('subject-')||draft?.undo?.at(-1)?.texts.length!==texts.length) {
      appliedFonts.current.clear();
      setSelected(undefined);
    }
    editGroup.current=undefined;
    setMode(undefined);
    setSuggestions([]);
    setError('');
  },[canUndo,selected,index,page?.image_id,setDrafts,setSelected,draft?.undo,texts.length]);

  useEffect(()=>{
    function onKeyDown(event:KeyboardEvent) {
      const target=event.target instanceof HTMLElement?event.target:undefined;
      if (event.defaultPrevented||target&&target!==document.body&&!workspace.current?.contains(target)) return;
      if (event.key==='Escape'&&(selected||multiMode)&&play===undefined&&!gesture.current&&!target?.closest('select')) {
        event.preventDefault();
        setSelected(undefined);
        setMultiMode(false);
        editGroup.current=undefined;
        return;
      }
      if (!canUndo||!(event.ctrlKey||event.metaKey)||event.shiftKey||event.altKey||event.key.toLowerCase()!=='z'||
        target?.closest('textarea,input:not([type="color"]),[contenteditable="true"]')) return;
      event.preventDefault();
      undo();
    }
    window.addEventListener('keydown',onKeyDown);
    return ()=>window.removeEventListener('keydown',onKeyDown);
  },[canUndo,multiMode,play,selected,setSelected,undo]);

  function setBusy(status:string) {
    setStatus(status);
    onBusy(!!status);
  }

  function selectPage(next:number) {
    editGroup.current=undefined;
    zoomAnchor.current=undefined;
    setZoom(1);
    viewport.current?.scrollTo(0,0);
    onPageChange(next);setSelected(undefined);setMode(undefined);setPlay(undefined);
    setMultiMode(false);
    setSuggestions([]);
    setShowOriginal(false);
  }
  function update(change:(current:EditablePage)=>EditablePage,record=true) {
    setDrafts(items=>{
      const current=items[index];
      return current&&current.imageId===page?.image_id?{...items,[index]:withUndo(current,change(current),record)}:items;
    });
  }
  async function requestLayers<T>(body:object) {
    const options={timeoutMs:90_000};
    try {
      return await api<T>('/production/editable-page',body,options);
    } catch (error) {
      if (!(error instanceof ApiError)||![0,502,503,504].includes(error.status)) throw error;
      return api<T>('/production/editable-page',body,options);
    }
  }
  function splitPage(index:number,imageId:string,boxes:Selection[],strokes?:EraserStroke[]) {
    return requestLayers<PreparedPage>({id:project.id,index,image_id:imageId,boxes,strokes});
  }
  async function erase(points:EraserPath) {
    if (!draft) return;
    const strokes=[...(draft.strokes??[]),{points,size:brushSize}];
    setBusy('正在擦除…');
    setError('');
    try {
      const {background}=await splitPage(index,draft.imageId,draft.boxes,strokes);
      update(current=>({...current,background,strokes}));
    } catch (err) {
      setError(err instanceof Error?err.message:'擦除失败，请重试。');
    } finally {
      setBrush(undefined);
      setBusy('');
    }
  }
  async function prepare(boxes:Selection[],remove?:number,remainingSuggestions:Selection[]=[]) {
    const imageId=page?.image_id;
    if (!imageId) return;
    setBusy(boxes.length||draft?'正在更新图层…':'正在识别页面文字…');
    setError('');
    try {
      const result=await splitPage(index,imageId,boxes,draft?.strokes);
      let animations=steps.map(step=>({...step,layers:step.layers.flatMap(id=>{
        if (remove===undefined||!id.startsWith('subject-')) return [id];
        const i=layerIndex(id);
        return i===remove?[]:[i>remove?`subject-${i-1}` as const:id];
      })})).filter(step=>step.layers.length);
      const previousSubjects=draft?.subjects.filter((_,i)=>i!==remove)??[];
      const newSubject=result.subjects.length>previousSubjects.length?result.subjects.at(-1):undefined;
      if (index>0&&newSubject) animations=addSubjectAnimation(animations,draft?.texts??result.texts,newSubject,result.subjects.length-1);
      update(current=>({
        ...result,imageId,boxes,animations,texts:draft?.texts??result.texts,strokes:current.strokes,textGroups:current.textGroups,
        subjects:result.subjects.map((layer,i)=>previousSubjects[i]?{...layer,x:previousSubjects[i].x,y:previousSubjects[i].y}:layer),
      }));
      setSelected(remove!==undefined?undefined:boxes.length>(draft?.boxes.length??0)?`subject-${boxes.length-1}`:undefined);
      setMode(undefined);
      setSuggestions(remainingSuggestions);
    } catch (err) {
      setError(err instanceof Error?err.message:'页面拆分失败');
    } finally {
      setBusy('');
    }
  }
  async function findSubjects() {
    if (!draft) return;
    if (suggestions.length) {
      setSuggestions([]);
      return;
    }
    setBusy('正在识别主体…');
    setMode(undefined);
    setError('');
    try {
      const result=await requestLayers<{suggestions:Selection[]}>({
        id:project.id,index,image_id:draft.imageId,boxes:draft.boxes,suggest_subjects:true,
      });
      setSuggestions(result.suggestions);
      if (!result.suggestions.length) setError('这页没有找到清晰的主体，可以手动框选。');
    } catch (err) {
      setError(err instanceof Error?err.message:'主体识别失败，可手动框选。');
    } finally {
      setBusy('');
    }
  }
  async function splitRemaining() {
    const remaining=project.pages.flatMap((page,index)=>
      page.image_id&&drafts[index]?.imageId!==page.image_id?[{index,imageId:page.image_id}]:[]);
    if (!remaining.length) return;
    setError('');
    setMode(undefined);
    setSuggestions([]);
    setBatching(true);
    onBusy(true);
    let next=0;
    const failed:number[]=[];
    async function splitPages() {
      while (next<remaining.length) {
        const {index,imageId}=remaining[next++];
        setSplitting(pages=>[...pages,index]);
        try {
          const layers=await splitPage(index,imageId,[]);
          const title=project.pages[index].title;
          const animations=index===0?[]:classroomSteps(layers.texts,title);
          const texts=normalizeBodySizes(layers.texts,title);
          const textGroups=courseParagraphs(texts,title,true);
          setDrafts(items=>({...items,[index]:{...layers,texts,textGroups,imageId,boxes:[],animations}}));
        } catch {
          failed.push(index+1);
        } finally {
          setSplitting(pages=>pages.filter(pageIndex=>pageIndex!==index));
        }
      }
    }
    try {
      await Promise.all(Array.from({length:Math.min(parallelPages,remaining.length)},()=>splitPages()));
      if (failed.length) {
        setError(`第 ${failed.sort((a,b)=>a-b).join('、')} 页拆分失败，可重试剩余页。`);
      }
    } finally {
      setBatching(false);
      onBusy(false);
    }
  }
  function point(event:PointerEvent):Point {
    const bounds=canvas.current!.getBoundingClientRect();
    return {x:clamp((event.clientX-bounds.left)/bounds.width),y:clamp((event.clientY-bounds.top)/bounds.height)};
  }
  function toggleTextSelection(id:LayerId) {
    editGroup.current=undefined;
    setSelectedCharacters(undefined);
    setSelectedLayers(current=>{
      const textOnly=current.filter(layer=>layer.startsWith('text-'));
      return textOnly.includes(id)?textOnly.filter(layer=>layer!==id):[...textOnly,id];
    });
  }
  function sharedTextValue<T>(get:(text:TextLayer)=>T):T|undefined {
    if (!currentText) return;
    const value=get(currentText);
    return selectedTexts.every(text=>get(text)===value)?value:undefined;
  }
  function start(event:PointerEvent<HTMLDivElement>) {
    if (disabled||busy||showOriginal||play!==undefined||event.button!==0||!draft) return;
    const layer=(event.target as HTMLElement).closest<HTMLElement>('[data-layer]')?.dataset.layer as LayerId|undefined;
    if (mode==='erase') {
      const start=point(event);
      const stroke:EraserPath=[[start.x,start.y]];
      gesture.current={start,stroke};
      setBrush(stroke.slice());
      event.currentTarget.focus({preventScroll:true});
    } else if (mode) {
      const start=point(event);
      gesture.current={start};
      setBox({...start,w:0,h:0});
    } else {
      event.currentTarget.focus({preventScroll:true});
      setSelectedCharacters(undefined);
      if (!layer) {
        setSelected(undefined);
        return;
      }
      if (layer.startsWith('text-')&&(event.ctrlKey||event.metaKey||event.shiftKey||multiMode&&!selectedLayers.includes(layer))) {
        toggleTextSelection(layer);
        return;
      }
      if (!selectedLayers.includes(layer)) setSelected(layer);
      if (multiText&&selectedLayers.includes(layer)) {
        const members=new Map(selectedTextIndices.map(i=>[i,texts[i]]));
        const x=Math.min(...selectedTexts.map(text=>text.x)),y=Math.min(...selectedTexts.map(text=>text.y));
        const w=Math.max(...selectedTexts.map(text=>text.x+text.w))-x;
        const h=Math.max(...selectedTexts.map(text=>text.y+text.h))-y;
        gesture.current={start:point(event),layer,members,original:{x,y,w,h},center:{x:w/2,y:h/2}};
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
      if (layer.startsWith('text-')) {
        const text=texts[layerIndex(layer)];
        const textBox=courseTextBox(text,page.title);
        const font=fontFor(text);
        const size=fittedCourseFontSize(textBox,font);
        const width=courseTextMaxWidth(text,size,font)/960;
        const offset=textBox.align==='left'?(width-textBox.w)/2:0;
        const angle=(text.rotation??0)*Math.PI/180;
        const center={x:textBox.w/2+offset*Math.cos(angle),y:textBox.h/2+offset*960/540*Math.sin(angle)};
        gesture.current={start:point(event),layer,original:text,center};
      } else {
        const subject=subjects[layerIndex(layer)];
        gesture.current={start:point(event),layer,original:subject,center:{x:subject.w/2,y:subject.h/2}};
      }
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event:PointerEvent<HTMLDivElement>) {
    const drag=gesture.current;
    if (!drag) return;
    const at=point(event);
    if (drag.stroke) {
      const [x,y]=drag.stroke.at(-1)!;
      if (Math.hypot(at.x-x,at.y-y)<0.002) return;
      const next:[number,number]=[at.x,at.y];
      if (drag.stroke.length===255) drag.stroke=drag.stroke.filter((_,i)=>i%2===0);
      drag.stroke.push(next);
      setBrush(drag.stroke.slice());
      return;
    }
    if (!drag.layer||!drag.original) {
      setBox(selection(drag.start,at));
      return;
    }
    const {layer,original,center}=drag;
    let x=clamp(original.x+at.x-drag.start.x,1-original.w),y=clamp(original.y+at.y-drag.start.y,1-original.h);
    if (!drag.changed&&x===original.x&&y===original.y) return;
    if (center) {
      const {width,height}=event.currentTarget.getBoundingClientRect();
      const midX=.5-center.x,midY=.5-center.y;
      const snapX=midX>=0&&midX<=1-original.w&&Math.abs(x-midX)*width<=6;
      const snapY=midY>=0&&midY<=1-original.h&&Math.abs(y-midY)*height<=6;
      if (snapX) x=midX;
      if (snapY) y=midY;
      setGuides(snapX||snapY?{x:snapX,y:snapY}:undefined);
    }
    const field=layer.startsWith('text-')?'texts':'subjects';
    editGroup.current=undefined;
    update(current=>({...current,
      textGroups:current.textGroups??(field==='texts'?courseParagraphs(current.texts,page.title,true):undefined),
      [field]:current[field].map((item,i)=>{
        const member=drag.members?.get(i);
        if (member) return {...item,x:member.x+x-original.x,y:member.y+y-original.y};
        return !drag.members&&i===layerIndex(layer)?{...item,x,y}:item;
      }),
    }),!drag.changed);
    drag.changed=true;
  }
  function finish(event:PointerEvent<HTMLDivElement>) {
    const drag=gesture.current;
    gesture.current=undefined;
    setBox(undefined);
    setGuides(undefined);
    if (!drag||drag.layer||!mode||!draft) return;
    if (mode==='erase'&&drag.stroke) {
      const at=point(event);
      void erase([...drag.stroke,[at.x,at.y]]);
      return;
    }
    if (mode==='erase') return;
    const r=selection(drag.start,point(event));
    if (r.w<0.02||r.h<0.02) {
      setError('按住并拖动鼠标，把主体完整框起来');
      return;
    }
    void prepare([...draft.boxes,{...r,mode}]);
  }
  function editText(change:Partial<TextLayer>,group?:string) {
    if (!selected) return;
    const key=group?`${selectedLayers.join(',')}:${group}`:'',now=Date.now();
    const previous=editGroup.current;
    const record=!key||previous?.key!==key||now-previous.last>850;
    editGroup.current=key?{key,last:now}:undefined;
    update(current=>({...current,
      animations:change.text?.trim()===''?current.animations.map(step=>({...step,
        layers:step.layers.filter(id=>id!==selected),
      })).filter(step=>step.layers.length):current.animations,
      texts:current.texts.map((item,i)=>selectedTextIndices.includes(i)?{
        ...item,...change,
        colors:change.color!==undefined?undefined:change.colors??
          (change.text!==undefined?retainTextStyle(item.text,change.text,item.colors,item.color):item.colors),
        boldChars:change.bold!==undefined?undefined:change.boldChars??
          (change.text!==undefined?retainTextStyle(item.text,change.text,item.boldChars,null):item.boldChars),
      }:item),
    }),record);
  }
  function changeTextColor(color:string) {
    if (!characterRange||!currentText) {
      editText({color},'color');
      return;
    }
    const colors=Array.from(currentText.text,(_,i)=>i>=characterRange.from&&i<characterRange.to?
      color:currentText.colors?.[i]||currentText.color);
    editText({colors},`color:${characterRange.from}-${characterRange.to}`);
  }
  function toggleBold() {
    if (!characterRange||!currentText) {
      editText({bold:!allBold});
      return;
    }
    const boldChars=Array.from(currentText.text,(_,i)=>i>=characterRange.from&&i<characterRange.to?
      !allBold:currentText.boldChars?.[i]??null);
    editText({boldChars});
  }
  function tidyText(groups:number[][],unifyStyle:boolean) {
    setMode(undefined);
    setSuggestions([]);
    editGroup.current=undefined;
    function measure(text:TextLayer) {
      const box=courseTextBox(text,page.title),font=fontFor(text);
      const fontSize=fittedCourseFontSize(box,font);
      const width=courseTextMaxWidth(text,fontSize,font)/960;
      return {fontSize,width,leftInset:box.align==='center'?(box.w-width)/2:0};
    }
    update(current=>{
      let arranged=current.texts;
      for (const group of groups) {
        if (unifyStyle) {
          const font=group.map(i=>arranged[i].font).find(Boolean)??'sans';
          const size=Math.min(...group.map(i=>measure({...arranged[i],font}).fontSize));
          arranged=arranged.map((text,i)=>group.includes(i)?{...text,font,size}:text);
        }
        arranged=alignParagraph(arranged,group,measure);
      }
      return {...current,texts:arranged,textGroups:current.textGroups??textGroups};
    });
  }
  function mergeSelectedText() {
    if (mergeIndices.length<2) return;
    appliedFonts.current.clear();
    editGroup.current=undefined;
    update(current=>mergeCourseText(current,mergeIndices,page.title,project.style));
    setSelected(`text-${Math.min(...mergeIndices)}`);
    setMultiMode(false);
  }
  function deleteSelectedText() {
    if (!selectedTextIndices.length) return;
    appliedFonts.current.clear();
    editGroup.current=undefined;
    update(current=>replaceCourseText(current,selectedTextIndices));
    setSelected(undefined);
    setMultiMode(false);
  }
  function animate(id:LayerId,target:string) {
    update(current=>{
      const animations=current.animations.map(step=>({...step,layers:step.layers.filter(layer=>layer!==id)}));
      if (target==='new') animations.push({effect:'appear',layers:[id]});
      else if (target!=='opening') animations[Number(target)].layers.push(id);
      return {...current,animations:animations.filter(step=>step.layers.length)};
    });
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
    const i=stepFor(id);
    return !showOriginal&&(play===undefined||i<0||i<play);
  }
  function playingEffect(id:LayerId) {
    const current=play?steps[play-1]:undefined;
    return current?.layers.includes(id)?current.effect:undefined;
  }
  const label=(id:LayerId)=>id.startsWith('text-')?texts[layerIndex(id)]?.text||'空文字':`主体 ${layerIndex(id)+1}`;
  return <section ref={workspace} className="cp-editable-workspace" aria-label="PPTX 编辑器">
    <header className="cp-editable-actions">
      <div className="cp-editable-tools">
        {edited<available&&<button type="button" className="cp-primary" disabled={processing||play!==undefined} onClick={()=>void splitRemaining()}><ScanLine size={16}/>{batching?'正在拆分…':edited?'拆分剩余页':'批量拆分文字'}</button>}
        <span className="cp-editable-progress" role="status">{draftSave.loading?'正在读取草稿…':busy||`已拆分 ${edited} / ${available} 页`}</span>
      </div>
      {edited>0&&<button type="button" disabled={processing||draftSave.saving||!draftSave.dirty}
        className={draftSave.dirty&&edited===available?'cp-primary':undefined} title="保存到本机（Ctrl+S）"
        aria-keyshortcuts="Control+s Meta+s" onClick={draftSave.save}>
        <Save size={16}/>{draftSave.saving?'保存中…':draftSave.dirty?'保存':'已保存'}
      </button>}
      {(error||draftSave.error)&&<p role="alert">{error||draftSave.error}</p>}
    </header>
    <div className="cp-editable-main">
      <nav className="cp-editable-pages" aria-label="课件页面">
        <h3>全部页面 <small>{project.pages.length} 页</small></h3>
        <div className="cp-editable-page-list">{project.pages.map((item,i)=>{
          const split=!!item.image_id&&drafts[i]?.imageId===item.image_id;
          return <button key={i} type="button" disabled={!!busy||!item.image_id} aria-current={i===index?'page':undefined}
            onClick={()=>selectPage(i)}>
            {item.image_id?<CourseThumbnail key={item.image_id} id={item.image_id} alt="" fallback={<span className="cp-editable-page-placeholder"/>}/>:
              <span className="cp-editable-page-placeholder"/>}
            <span><strong>{i+1}. {item.title||'未命名页面'}</strong><small>{split?'已拆分':splitting.includes(i)?'拆分中':item.image_id?'待拆分':'未出图'}</small></span>
          </button>;
        })}</div>
      </nav>
      <section className="cp-editable-preview">
        {draft&&<div className="cp-editable-tools">
          <strong>第 {index+1} 页</strong>
          {play===undefined?<div className="cp-editable-tools">
            <button type="button" aria-pressed={showOriginal} onClick={()=>{setShowOriginal(!showOriginal);setMode(undefined);setSuggestions([]);}}>对照原图</button>
            {!showOriginal&&<>
              {!!textGroups.length&&<button type="button" disabled={processing} title="统一当前页正文的字体、字号和间隔"
                onClick={()=>tidyText(textGroups,true)}><AlignLeft size={15}/>一键排版</button>}
              <button type="button" aria-pressed={!!suggestions.length} disabled={processing||subjects.length>=12} onClick={()=>void findSubjects()}>{suggestions.length?'取消识别标记':'识别主体'}</button>
              <button type="button" aria-pressed={mode==='subject'} disabled={processing||subjects.length>=12} onClick={()=>{setSuggestions([]);setMode(mode==='subject'?undefined:'subject');setError('');}}>手动框选</button>
              <button type="button" aria-pressed={mode==='erase'} disabled={processing||(draft.strokes?.length??0)>=64}
                onClick={()=>{setSuggestions([]);setMode(mode==='erase'?undefined:'erase');setError('');}}><Eraser size={15}/>擦除细节</button>
              <button type="button" disabled={!!busy} onClick={()=>{setSuggestions([]);setMode(undefined);setPlay(0);}}><Play size={15}/>播放本页</button>
              <button type="button" disabled={!canUndo} title="撤销本页修改（Ctrl+Z）" onClick={undo}><Undo2 size={15}/>撤销</button>
            </>}
          </div>:<div className="cp-editable-tools">
            {steps.length>0&&<button type="button" disabled={play>=steps.length} onClick={()=>setPlay(play+1)}>下一步 · {play}/{steps.length}</button>}
            <button type="button" onClick={()=>setPlay(undefined)}>退出预览</button>
          </div>}
        </div>}
        <div className="cp-editable-viewport" data-zoomed={zoom>1} ref={viewport}>
        <div className="cp-editable-slide" style={{width:`${zoom*100}%`}} tabIndex={-1} data-mode={mode} data-playing={play!==undefined} ref={canvas}
          onClick={play!==undefined&&play<steps.length?()=>setPlay(play+1):undefined} onPointerDown={start} onPointerMove={move} onPointerUp={finish}
          onPointerCancel={()=>{gesture.current=undefined;setBox(undefined);setBrush(undefined);setGuides(undefined);}}>
          {page?.image_id&&<img className="cp-editable-background" alt={page.title} draggable={false}
            src={!showOriginal&&draft?draft.background:imageUrl(page.image_id,showOriginal||zoom>1?undefined:960)}/>}
          {subjects.map((item,i)=>{
            const id=`subject-${i}` as const;
            return visible(id)&&<img draggable={false} key={id} data-layer={id} data-selected={play===undefined&&selected===id}
              className="cp-editable-layer" data-entrance={playingEffect(id)} style={geometry(item)} src={item.image} alt={label(id)}/>;
          })}
          {texts.map((item,i)=>{
            const id=`text-${i}` as const;
            const {item:renderedItem,font:fontKey}=previewTypeface[i];
            const textBox=courseTextBox(renderedItem,page.title);
            const size=fittedCourseFontSize(textBox,fontKey);
            return visible(id)&&item.text&&<span key={id} data-layer={id} data-selected={play===undefined&&selectedLayers.includes(id)} className="cp-editable-layer cp-editable-text"
              data-entrance={playingEffect(id)} style={{...geometry(textBox),fontSize:`${size/9.6}cqw`,color:'#'+item.color,
                fontFamily:courseFontFamily(fontKey),fontWeight:courseTextBold(renderedItem,fontKey)?700:400,textAlign:textBox.align,
                letterSpacing:item.letterSpacing?`${item.letterSpacing/9.6}cqw`:undefined,
                lineHeight:item.lineHeight??defaultCourseLineHeight,
                rotate:`${item.rotation??0}deg`}}>
              <span>{textContents(renderedItem,fontKey,size)}</span>
            </span>;
          })}
          {!showOriginal&&play===undefined&&steps.flatMap((step,i)=>step.layers.map(id=>{
            const item=id.startsWith('text-')?texts[layerIndex(id)]:subjects[layerIndex(id)];
            return <span key={id} className="cp-editable-animation-marker" style={{left:`${item.x*100}%`,top:`${item.y*100}%`}}>{i+1}</span>;
          }))}
          {box&&<span className="cp-editable-selection" style={geometry(box)}/>}
          {guides?.x&&<span className="cp-editable-guide" data-axis="x" aria-hidden="true"/>}
          {guides?.y&&<span className="cp-editable-guide" data-axis="y" aria-hidden="true"/>}
          {brush&&<svg aria-hidden="true" className="cp-editable-brush" viewBox="0 0 1600 900" preserveAspectRatio="none">
            <circle cx={brush[0][0]*1600} cy={brush[0][1]*900} r={eraserRadius[brushSize]*1600}/>
            <polyline points={brush.map(([x,y])=>`${x*1600},${y*900}`).join(' ')} fill="none"
              strokeWidth={eraserRadius[brushSize]*3200} strokeLinecap="round" strokeLinejoin="round"/>
          </svg>}
          {!showOriginal&&suggestions.map((candidate,i)=><button key={i} type="button" className="cp-subject-suggestion" style={geometry(candidate)}
            disabled={processing} onPointerDown={event=>event.stopPropagation()}
            onClick={()=>draft&&void prepare([...draft.boxes,candidate],undefined,suggestions.filter((_,j)=>i!==j))}>
            <span>提取主体 {i+1}</span>
          </button>)}
        </div>
        </div>
        {draft&&<div className="cp-editable-zoom" role="group" aria-label="画布缩放">
          {mode==='erase'&&<label className="cp-editable-brush-size">笔刷
            <select aria-label="笔刷大小" value={brushSize} disabled={!!busy}
              onChange={event=>setBrushSize(event.currentTarget.value as EraserSize)}>
              <option value="fine">小</option><option value="normal">中</option><option value="wide">大</option>
            </select>
          </label>}
          <button type="button" aria-label="缩小画布" disabled={zoom===1} onClick={()=>zoomCanvas(zoom-.25)}><Minus size={14}/></button>
          <button type="button" aria-label="恢复画布原始大小" title="画布缩放 · Ctrl + 滚轮" onClick={()=>zoomCanvas(1)}>{Math.round(zoom*100)}%</button>
          <button type="button" aria-label="放大画布" disabled={zoom===4} onClick={()=>zoomCanvas(zoom+.25)}><Plus size={14}/></button>
        </div>}
        {mode==='subject'&&<p className="cp-editable-hint">框住整个主体，四周留一点空隙。</p>}
      </section>
      {draft&&<aside className="cp-editable-layers">
        <div className="cp-editable-layer-heading">
          <h3>本页图层 {multiText&&<small>已选 {selectedTexts.length} 项</small>}</h3>
          <div className="cp-editable-tools">
            {selectedTextIndices.length>0&&!showOriginal&&play===undefined&&
              <button type="button" aria-label="删除所选文字图层" title="删除所选文字图层" disabled={processing}
                onClick={deleteSelectedText}><Trash2 size={14}/>删除</button>}
            {texts.length>1&&<button type="button" aria-pressed={multiMode} disabled={!!busy||showOriginal||play!==undefined}
              title="也可按 Ctrl 或 Shift 点击文字多选" onClick={()=>{
                if (multiMode) setSelected(selected);
                else setMode(undefined);
                setMultiMode(!multiMode);
              }}>多选</button>}
          </div>
        </div>
        {!texts.length&&!subjects.length&&<p>本页暂无图层</p>}
        <div className="cp-editable-layer-list">
          {[...texts.map((_,i)=>`text-${i}` as const),...subjects.map((_,i)=>`subject-${i}` as const)].map(id=>{
            const order=stepFor(id);
            return <button type="button" title={label(id)} key={id} aria-pressed={selectedLayers.includes(id)} disabled={!!busy||showOriginal||play!==undefined}
              onClick={event=>{
                if (id.startsWith('text-')&&(multiMode||event.ctrlKey||event.metaKey||event.shiftKey)) toggleTextSelection(id);
                else setSelected(id);
                setMode(undefined);
              }}><span>{label(id)}</span>{order>=0&&<small>动画 {order+1}</small>}</button>;
          })}
        </div>
        {draft&&selected&&!showOriginal&&play===undefined&&<fieldset disabled={disabled||!!busy}>
          {currentText&&<label>字体<select aria-label="字体" value={sharedTextValue(text=>text.font??'')??'mixed'}
            onChange={event=>editText({font:(event.target.value||undefined) as CourseFont|undefined})}>
              {multiText&&<option value="mixed" disabled>混合字体</option>}
              <option value="">{multiText?'自动':`自动 · ${courseDateStyle({...currentText,font:undefined})?'圆润日期':
                courseFonts[resolveCourseFont({...currentText,font:undefined},page.title,project.style)].label}`}</option>
              <optgroup label="课件推荐">{recommendedCourseFonts.map(key=><option key={key} value={key}>{courseFonts[key].label}</option>)}</optgroup>
              <optgroup label="其他字体">{otherCourseFonts.map(key=><option key={key} value={key}>{courseFonts[key].label}</option>)}</optgroup>
              <optgroup label="本机字体">{localCourseFonts.map(key=><option key={key} value={key}>{courseFonts[key].label}</option>)}</optgroup>
          </select></label>}
          {fontLoading?<small aria-live="polite">字体加载中…</small>:fontError&&<div className="cp-editable-tools">
            <small role="alert">{fontError}</small>
            {selectedSamples.some(([font])=>loadedFonts[font]?.error&&'local' in courseFonts[font])&&
              <a href={localCourseFontSource} target="_blank" rel="noreferrer">下载字体</a>}
            <button type="button" onClick={()=>{
              setLoadedFonts(previous=>Object.fromEntries(Object.entries(previous).filter(([,status])=>!status.error)));
              setFontRetry(value=>value+1);
            }}>重试字体</button>
          </div>}
          {currentText?<>{!multiText&&<label>文字<textarea key={`${index}-${selected}`} aria-label="文字" value={currentText.text} maxLength={currentText.align?undefined:300} rows={2}
            onSelect={event=>{
              const {value,selectionStart,selectionEnd}=event.currentTarget;
              setSelectedCharacters(selectionStart===selectionEnd?undefined:{
                text:value,from:Array.from(value.slice(0,selectionStart)).length,to:Array.from(value.slice(0,selectionEnd)).length,
              });
            }}
            onBlur={()=>{editGroup.current=undefined;}} onChange={event=>{
              setSelectedCharacters(undefined);
              editText({text:event.target.value},'text');
            }}/></label>}
            <div className="cp-editable-tools" key={selectedLayers.join(',')}>
              <TextNumberInput label="字号" min={1} max={120} step={1} value={sharedTextValue(text=>text.size)??''}
                onChange={size=>editText({size},'size')} onDone={()=>{editGroup.current=undefined;}}/>
              <label>{characterRange?'选中文字颜色':'颜色'} <input type="color"
                title={multiText?undefined:'在文字框中选字，可单独调整颜色'}
                value={'#'+((characterRange&&currentText.colors?.[characterRange.from])||currentText.color)}
                onBlur={()=>{editGroup.current=undefined;}} onChange={event=>changeTextColor(event.target.value.slice(1))}/></label>
              <button type="button" aria-pressed={mixedBold?'mixed':allBold}
                title={characterRange?'加粗选中的文字':'加粗文字图层'} onClick={toggleBold}><Bold size={15}/>加粗</button>
            </div>
            {(layoutParagraph||canUnifySize||mergeIndices.length>1)&&<div className="cp-editable-tools">
              {mergeIndices.length>1&&<button type="button" disabled={processing} onClick={mergeSelectedText}>合并文字图层</button>}
              {layoutParagraph&&<button type="button" disabled={processing} onClick={()=>tidyText([layoutParagraph],false)}>对齐并均分</button>}
              {paragraph&&paragraphSize!==undefined&&canUnifySize&&<button type="button" onClick={()=>update(current=>({...current,
                texts:current.texts.map((text,i)=>paragraph.includes(i)?{...text,size:paragraphSize}:text),
              }))}>统一段落字号</button>}
            </div>}
            <div className="cp-editable-tools" key={`position-${index}-${selectedLayers.join(',')}`}>
              <TextNumberInput label="旋转" unit="°" min={-180} max={180} step={0.1} value={sharedTextValue(text=>text.rotation??0)??''}
                onChange={rotation=>editText({rotation},'rotation')} onDone={()=>{editGroup.current=undefined;}}/>
              <TextNumberInput label="字距" min={-8} max={16} step={0.5} value={sharedTextValue(text=>text.letterSpacing??0)??''}
                onChange={letterSpacing=>editText({letterSpacing},'letterSpacing')} onDone={()=>{editGroup.current=undefined;}}/>
              {selectedTexts.every(text=>text.text.includes('\n'))&&<TextNumberInput label="行距" unit="倍" min={0.8} max={2.5} step={0.05}
                value={sharedTextValue(text=>text.lineHeight??defaultCourseLineHeight)??''} onChange={lineHeight=>editText({lineHeight},'lineHeight')}
                onDone={()=>{editGroup.current=undefined;}}/>}
            </div>
            {selectedTexts.every(text=>canCurveText(text.text))&&<label className="cp-editable-curvature">
              <span>弧度 <small>{sharedTextValue(text=>text.curve??0)??'混合'}</small></span>
              <input aria-label="弧度" type="range" min={-8} max={8} step={0.5} value={sharedTextValue(text=>text.curve??0)??0}
                title="正值向上拱，负值向下弯" onChange={event=>editText({curve:event.currentTarget.valueAsNumber},'curve')}
                onPointerUp={()=>{editGroup.current=undefined;}} onBlur={()=>{editGroup.current=undefined;}}/>
            </label>}
            {!multiText&&<button type="button" onClick={()=>update(current=>({...current,texts:current.texts.map(item=>({...item,font:currentText.font}))}))}>字体应用到本页</button>}</>:
            <button type="button" disabled={batching} onClick={()=>{const i=layerIndex(selected);void prepare(draft.boxes.filter((_,key)=>i!==key),i);}}>移除主体</button>}
        </fieldset>}
        {selected&&!multiText&&!showOriginal&&play===undefined&&<details className="cp-editable-timeline">
          <summary>动画设置</summary>
          <label>出现时机<select aria-label="出现时机" value={animationIndex<0?'opening':String(animationIndex)}
            disabled={disabled||!!busy||!!currentText&&!currentText.text.trim()} onChange={event=>animate(selected,event.target.value)}>
            <option value="opening">开场显示</option>
            {steps.map((_,i)=><option key={i} value={i}>第 {i+1} 次点击</option>)}
            <option value="new">单独点击出现</option>
          </select></label>
          {steps.map((step,i)=><div key={i} className="cp-editable-step">
            <strong>第 {i+1} 次点击</strong>
            <p title={step.layers.map(label).join('、')}>{step.layers.map(label).join('、')}</p>
            <div className="cp-editable-tools">
              <select aria-label={`第 ${i+1} 步效果`} value={step.effect} disabled={disabled||!!busy||play!==undefined}
                onChange={event=>{
                  const effect=event.target.value as AnimationStep['effect'];
                  update(current=>({...current,animations:current.animations.map((item,j)=>i===j?{...item,effect}:item)}));
                }}>{Object.entries(entranceEffects).map(([key,effect])=><option key={key} value={key}>{effect.label}</option>)}</select>
              <button type="button" aria-label={`提前第 ${i+1} 步`} disabled={disabled||!!busy||i===0||play!==undefined} onClick={()=>reorder(i,-1)}><ArrowUp size={13}/></button>
              <button type="button" aria-label={`延后第 ${i+1} 步`} disabled={disabled||!!busy||i===steps.length-1||play!==undefined} onClick={()=>reorder(i,1)}><ArrowDown size={13}/></button>
            </div>
          </div>)}
        </details>}
      </aside>}
    </div>
  </section>;
}
