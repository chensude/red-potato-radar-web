import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { companionTitle, imageUrl } from './courseStudio';
import type { CourseProject } from './courseStudio';
import { canCurveText, compactCourseDigit, courseDateStyle, courseFontPairs, courseFonts, courseFontSamples, courseLineWidth, courseTextBold, courseTextBox, defaultCourseLineHeight, fittedCourseFontSize, loadCourseFont, resolveCourseFont } from './courseFonts';
import type { CourseFont } from './courseFonts';
import { fetchDownload, saveDownload } from './api';
import type { DownloadProgress } from './api';
import { entranceEffects } from './course-effects';
import type { EntranceEffect } from './course-effects';
import { embedPptxFonts } from './pptx-embedded-fonts';

export type Rect = {x:number;y:number;w:number;h:number};
export type Selection = Rect & {mode:'subject'|'rectangle'};
export type EraserPath = [number,number][];
export type EraserSize = 'fine'|'normal'|'wide';
export type EraserStroke = EraserPath|{points:EraserPath;size:EraserSize};
export type TextLayer = Rect & {text:string;color:string;size:number;colors?:string[];font?:CourseFont;
  bold?:boolean;boldChars?:Array<boolean|null>;
  rotation?:number;curve?:number;letterSpacing?:number;lineHeight?:number};
export type SubjectLayer = Rect & {image:string};
export type LayerId = `text-${number}` | `subject-${number}`;
export type PreparedPage = {background:string;texts:TextLayer[];subjects:SubjectLayer[]};
export type AnimationStep = {effect:EntranceEffect;layers:LayerId[]};
export type EditablePage = PreparedPage & {boxes:Selection[];animations:AnimationStep[];imageId:string;strokes?:EraserStroke[];textGroups?:number[][]};

export function countEditablePages(project:CourseProject,drafts:Record<number,EditablePage>) {
  return project.pages.filter((page,i)=>!!page.image_id&&drafts[i]?.imageId===page.image_id).length;
}

const pptNS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const drawingNS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const slideWidth = 40 / 3;
const slideHeight = 7.5;

function place({x,y,w,h}:Rect) {
  return {x:x*slideWidth,y:y*slideHeight,w:w*slideWidth,h:h*slideHeight};
}

function wordArtBox(box:ReturnType<typeof courseTextBox<TextLayer>>,font:CourseFont,size:number,curve:number,rotation:number):Rect {
  const inkWidth=Math.max(1/960,Math.min(box.w,courseLineWidth(box,box.text,size,font)/960));
  // Office lays out glyphs along the arch path rather than the straight
  // span measured in the browser. Fit that path inside the original ink span.
  const w=inkWidth*.965;
  const rise=Math.abs(curve)*inkWidth*960/100;
  const h=rise*2.7/540;
  const x=box.x+(box.align==='center'?(box.w-w)/2:(inkWidth-w)/2);
  const y=box.y+box.h/2+(size*.26-Math.sign(curve)*rise*1.15)/540-(curve<0?h:0);
  const dx=(x+w/2-box.x-box.w/2)*960;
  const dy=(y+h/2-box.y-box.h/2)*540;
  const angle=rotation*Math.PI/180;
  return {w,h,x:x+(dx*(Math.cos(angle)-1)-dy*Math.sin(angle))/960,
    y:y+(dx*Math.sin(angle)+dy*(Math.cos(angle)-1))/540};
}

function clickTiming(steps:{effect:AnimationStep['effect'];ids:string[]}[]) {
  const condition = (delay:string) => `<p:stCondLst><p:cond delay="${delay}"/></p:stCondLst>`;
  const container = (id:number, delay:string, child:string) =>
    `<p:par><p:cTn id="${id}" fill="hold">${condition(delay)}<p:childTnLst>${child}</p:childTnLst></p:cTn></p:par>`;
  const slideEvent = (name:'Prev'|'Next') =>
    `<p:${name.toLowerCase()}CondLst><p:cond evt="on${name}" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:${name.toLowerCase()}CondLst>`;
  let node = 2;
  function entrance(effect:EntranceEffect,target:string) {
    if (effect==='appear') return '';
    const timing = (hold=false) => `<p:cTn id="${++node}" dur="500"${hold?' fill="hold"':''}/>`;
    const interpolation = (axis:string,from:string|number,to:string) =>
      `<p:anim calcmode="lin" valueType="num"><p:cBhvr${effect==='fly'?' additive="base"':''}>${timing(true)}${target}<p:attrNameLst><p:attrName>${axis}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:${typeof from==='number'?'fltVal':'strVal'} val="${from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="${to}"/></p:val></p:tav></p:tavLst></p:anim>`;
    if (effect==='fly') return interpolation('ppt_x','#ppt_x','#ppt_x')+interpolation('ppt_y','1+#ppt_h/2','#ppt_y');
    if (effect==='zoom') return interpolation('ppt_w',0,'#ppt_w')+interpolation('ppt_h',0,'#ppt_h');
    const filter = effect==='wipe'?'wipe(right)':'fade';
    return `<p:animEffect transition="in" filter="${filter}"><p:cBhvr>${timing()}${target}</p:cBhvr></p:animEffect>`;
  }
  const effects = steps.map(({effect,ids})=>{
    const group=++node, parallel=++node;
    const {preset,subtype}=entranceEffects[effect];
    const actions=ids.map((shape,index)=>{
      const effectId=++node;
      const target=`<p:tgtEl><p:spTgt spid="${shape}"/></p:tgtEl>`;
      const set=`<p:set><p:cBhvr><p:cTn id="${++node}" dur="1" fill="hold">${condition('0')}</p:cTn>${target}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`;
      return `<p:par><p:cTn id="${effectId}" presetID="${preset}" presetClass="entr" presetSubtype="${subtype}" fill="hold" grpId="0" nodeType="${index?'withEffect':'clickEffect'}">${condition('0')}<p:childTnLst>${set}${entrance(effect,target)}</p:childTnLst></p:cTn></p:par>`;
    }).join('');
    return container(group,'indefinite',container(parallel,'0',actions));
  }).join('');
  const ids=steps.flatMap(step=>step.ids);
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${effects}</p:childTnLst></p:cTn>${slideEvent('Prev')}${slideEvent('Next')}</p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${ids.map(id=>`<p:bldP spid="${id}" grpId="0" animBg="1"/>`).join('')}</p:bldLst></p:timing>`;
}

export async function exportEditablePptx(
  project:CourseProject, drafts:Record<number,EditablePage>, includeAll:boolean,
) {
  const ppt = new PptxGenJS();
  ppt.defineLayout({name:'COURSE',width:slideWidth,height:slideHeight});
  ppt.layout = 'COURSE';
  ppt.title = project.brief.title || '课件';
  const usedFonts = courseFontSamples(project.pages.flatMap((page,i)=>
    page.image_id&&drafts[i]?.imageId===page.image_id?drafts[i].texts
      .flatMap(text=>courseFontPairs(text,resolveCourseFont(text,page.title,project.style))):[]));
  await Promise.allSettled(usedFonts.map(([font,sample])=>loadCourseFont(font,sample)));
  const slideEdits:{order:AnimationStep[];curves:Map<string,number>}[] = [];
  for (const [index,page] of project.pages.entries()) {
    const draft = drafts[index]?.imageId === page.image_id ? drafts[index] : undefined;
    if (!page.image_id || (!draft && !includeAll)) continue;
    const slide = ppt.addSlide();
    const curves=new Map<string,number>();
    slideEdits.push({order:draft?.animations??[],curves});
    if (!draft) {
      slide.addImage({path:imageUrl(page.image_id),x:0,y:0,w:slideWidth,h:slideHeight,objectName:'原始页面'});
      continue;
    }
    slide.background = {data:draft.background};
    draft.subjects.forEach((layer,i)=>slide.addImage({data:layer.image,...place(layer),objectName:`subject-${i}`}));
    draft.texts.forEach((layer,i)=>{
      if (!layer.text.trim()) return;
      const fontKey=resolveCourseFont(layer,page.title,project.style);
      const font=courseFonts[fontKey];
      const textBox=courseTextBox(layer,page.title);
      const size=fittedCourseFontSize(textBox,fontKey);
      const date=courseDateStyle(layer);
      const chars=Array.from(layer.text);
      const runs=date||layer.colors?.length||layer.boldChars?.length||chars.some(char=>compactCourseDigit(fontKey,char))?chars.map((char,index)=>{
        const digit=!!date&&index<chars.length-1;
        const face=digit?'fredoka':compactCourseDigit(fontKey,char)??fontKey;
        return {text:char,options:{color:layer.colors?.[index]||layer.color,
          fontFace:courseFonts[face].family,
          bold:courseTextBold(layer,face,index),
          fontSize:date&&!digit?size*date.unitScale:size,
        }};
      }):layer.text;
      const rotation=layer.rotation??0;
      const curve=canCurveText(layer.text)?layer.curve??0:0;
      if (curve) curves.set(`text-${i}`,curve);
      slide.addText(runs, {
        ...place(curve?wordArtBox(textBox,fontKey,size,curve,rotation):textBox),margin:0,fontFace:font.family,fontSize:size,bold:courseTextBold(layer,fontKey),
        align:curve?'center':textBox.align,valign:'middle',rotate:(rotation+360)%360,
        charSpacing:layer.letterSpacing,lineSpacing:layer.text.includes('\n')?size*(layer.lineHeight??defaultCourseLineHeight):undefined,
        color:layer.color,lang:'zh-CN',objectName:`text-${i}`,wrap:false,
      });
    });
  }
  if (!slideEdits.length) throw new Error('请先拆分至少一页');
  const bytes = await ppt.write({outputType:'arraybuffer'});
  const zip = await JSZip.loadAsync(bytes as ArrayBuffer);
  for (const [index,{order,curves}] of slideEdits.entries()) {
    if (!order.length&&!curves.size) continue;
    const path = `ppt/slides/slide${index+1}.xml`;
    const xml = await zip.file(path)!.async('string');
    const document = new DOMParser().parseFromString(xml,'application/xml');
    const shapeNames=Array.from(document.getElementsByTagNameNS(pptNS,'cNvPr'));
    const ids = new Map(shapeNames.map(node=>[node.getAttribute('name'),node.getAttribute('id')??'']));
    for (const node of shapeNames) {
      const curve=curves.get(node.getAttribute('name')??'');
      if (!curve) continue;
      const body=node.parentElement?.parentElement?.getElementsByTagNameNS(drawingNS,'bodyPr')[0];
      if (!body) continue;
      body.setAttribute('fromWordArt','1');
      const warp=document.createElementNS(drawingNS,'a:prstTxWarp');
      warp.setAttribute('prst',curve>0?'textArchUp':'textArchDown');
      warp.append(document.createElementNS(drawingNS,'a:avLst'));
      body.prepend(warp);
    }
    const targets = order.map(step=>({effect:step.effect,ids:step.layers.map(name=>ids.get(name))
      .filter((id):id is string=>!!id && /^\d+$/.test(id))})).filter(step=>step.ids.length);
    const slideXml=curves.size?new XMLSerializer().serializeToString(document):xml;
    zip.file(path,targets.length?slideXml.replace('</p:sld>',clickTiming(targets)+'</p:sld>'):slideXml);
  }
  await embedPptxFonts(zip, usedFonts);
  return zip.generateAsync({type:'blob',compression:'DEFLATE',mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});
}

export async function downloadCompletePack(project:CourseProject,drafts:Record<number,EditablePage>,onProgress?:(progress:DownloadProgress)=>void) {
  if (!project.pages.length||countEditablePages(project,drafts)!==project.pages.length||
      !project.companions?.lesson_plan?.trim()||!project.companions?.script?.trim()) {
    throw new Error('请先拆分全部页面，并准备好教案和逐字稿。');
  }
  onProgress?.({phase:'packing',loaded:0});
  const zip=new JSZip();
  const [pptx,...documents]=await Promise.all([
    exportEditablePptx(project,drafts,false),
    ...(['lesson_plan','script'] as const).map(async kind => {
      const document=await fetchDownload('/production/download',{id:project.id,version:project.version,kind:'companion',companion:kind});
      return {file:companionTitle(kind,project.companions?.template)+'.docx',document};
    }),
  ]);
  zip.file('可编辑课件.pptx',pptx);
  for (const {file,document} of documents) zip.file(file,document);
  const pack=await zip.generateAsync({type:'blob',mimeType:'application/zip'});
  saveDownload(pack,`${project.brief.title||'课件'}-商品交付包.zip`);
  onProgress?.({phase:'complete',loaded:pack.size,total:pack.size});
}
