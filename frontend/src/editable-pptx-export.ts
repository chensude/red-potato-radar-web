import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { companionTitle, imageUrl } from './courseStudio';
import type { CourseProject } from './courseStudio';
import { canCurveText, compactCourseDigit, courseDateStyle, courseFontPairs, courseFonts, courseFontSamples, courseTextBold, courseTextBox, courseTextGlyphs, defaultCourseLineHeight, fittedCourseFontSize, loadCourseFont, resolveCourseFont } from './courseFonts';
import type { CourseFont } from './courseFonts';
import { fetchDownload, saveDownload } from './api';
import type { DownloadProgress } from './api';
import { entranceEffects } from './course-effects';
import type { EntranceEffect } from './course-effects';
import { embedPptxFonts } from './pptx-embedded-fonts';
import { deliveryNoticeText } from './delivery-notice';
import type { DeliveryNoticeOptions } from './delivery-notice';

export type Rect = {x:number;y:number;w:number;h:number};
export type Selection = Rect & {mode:'subject'|'rectangle'};
export type EraserPath = [number,number][];
export type EraserSize = 'fine'|'normal'|'wide';
export type EraserStroke = EraserPath|{points:EraserPath;size:EraserSize};
export type TextLayer = Rect & {text:string;color:string;size:number;colors?:string[];font?:CourseFont;
  bold?:boolean;boldChars?:Array<boolean|null>;
  rotation?:number;curve?:number;letterSpacing?:number;lineHeight?:number;align?:'left'|'center'};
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

function groupCurvedTitle(document:Document,name:string,glyphs:Element[],id:string,title:string) {
  const bounds=glyphs.map(shape=>{
    const transform=shape.getElementsByTagNameNS(drawingNS,'xfrm')[0];
    const offset=transform.getElementsByTagNameNS(drawingNS,'off')[0];
    const extent=transform.getElementsByTagNameNS(drawingNS,'ext')[0];
    const x=Number(offset.getAttribute('x')),y=Number(offset.getAttribute('y'));
    const w=Number(extent.getAttribute('cx')),h=Number(extent.getAttribute('cy'));
    const angle=Number(transform.getAttribute('rot'))*Math.PI/10800000;
    const rotatedWidth=Math.abs(w*Math.cos(angle))+Math.abs(h*Math.sin(angle));
    const rotatedHeight=Math.abs(w*Math.sin(angle))+Math.abs(h*Math.cos(angle));
    return {x:x+(w-rotatedWidth)/2,y:y+(h-rotatedHeight)/2,w:rotatedWidth,h:rotatedHeight};
  });
  const x=Math.floor(Math.min(...bounds.map(box=>box.x)));
  const y=Math.floor(Math.min(...bounds.map(box=>box.y)));
  const w=Math.ceil(Math.max(...bounds.map(box=>box.x+box.w)))-x;
  const h=Math.ceil(Math.max(...bounds.map(box=>box.y+box.h)))-y;
  const group=document.createElementNS(pptNS,'p:grpSp');
  const properties=document.createElementNS(pptNS,'p:nvGrpSpPr');
  const identity=document.createElementNS(pptNS,'p:cNvPr');
  identity.setAttribute('id',id);
  identity.setAttribute('name',name);
  identity.setAttribute('descr',title);
  properties.append(identity,document.createElementNS(pptNS,'p:cNvGrpSpPr'),document.createElementNS(pptNS,'p:nvPr'));
  const style=document.createElementNS(pptNS,'p:grpSpPr');
  const transform=document.createElementNS(drawingNS,'a:xfrm');
  for (const [tag,attrs] of Object.entries({off:{x,y},ext:{cx:w,cy:h},chOff:{x,y},chExt:{cx:w,cy:h}})) {
    const element=document.createElementNS(drawingNS,'a:'+tag);
    for (const [attribute,value] of Object.entries(attrs)) element.setAttribute(attribute,String(value));
    transform.append(element);
  }
  style.append(transform);
  group.append(properties,style);
  glyphs[0].before(group);
  group.append(...glyphs);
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
  {renderOnly=false,delivery}: {renderOnly?:boolean;delivery?:{zip:JSZip;notice:DeliveryNoticeOptions}}={},
) {
  const ppt = new PptxGenJS();
  ppt.defineLayout({name:'COURSE',width:slideWidth,height:slideHeight});
  ppt.layout = 'COURSE';
  ppt.title = project.brief.title || '课件';
  const fontPairs = project.pages.flatMap((page,i)=>
    page.image_id&&drafts[i]?.imageId===page.image_id?drafts[i].texts
      .flatMap(text=>courseFontPairs(text,resolveCourseFont(text,page.title,project.style))):[]);
  const usedFonts=courseFontSamples(fontPairs);
  const bundled=usedFonts.find(([font])=>font==='sans')??usedFonts.find(([font])=>'file' in courseFonts[font]);
  if(bundled) {
    const fallback=courseFonts[bundled[0]].family;
    ppt.theme={headFontFace:fallback,bodyFontFace:fallback};
  }
  await Promise.allSettled(usedFonts.map(([font,sample])=>loadCourseFont(font,sample)));
  const slideEdits:{order:AnimationStep[];curves:{name:string;title:string;glyphs:string[]}[]}[] = [];
  for (const [index,page] of project.pages.entries()) {
    const draft = drafts[index]?.imageId === page.image_id ? drafts[index] : undefined;
    if (!page.image_id || (!draft && !includeAll)) continue;
    const slide = ppt.addSlide();
    const curves:typeof slideEdits[number]['curves']=[];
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
      const name=`text-${i}`;
      const rotation=layer.rotation??0;
      const curve=canCurveText(layer.text)?layer.curve??0:0;
      if (curve) {
        // The browser and the exported title use the same arc. Native
        // WordArt recalculates it differently in WPS and PowerPoint.
        const glyphs=courseTextGlyphs(layer,size,fontKey,curve);
        const width=glyphs.reduce((sum,glyph)=>sum+glyph.advance,0);
        const pivotX=(textBox.x+textBox.w/2)*960;
        const pivotY=(textBox.y+textBox.h/2)*540;
        const angle=rotation*Math.PI/180;
        const track=layer.letterSpacing??0;
        let cursor=textBox.x*960+(textBox.align==='center'?(textBox.w*960-width)/2:0);
        const memberNames:string[]=[];
        glyphs.forEach((glyph,glyphIndex)=>{
          const tilt=glyph.angle*Math.PI/180;
          const glyphX=cursor+glyph.advance/2-track*Math.cos(tilt)/2-pivotX;
          const glyphY=glyph.offset-track*Math.sin(tilt)/2;
          cursor+=glyph.advance;
          if (!glyph.char.trim()) return;
          const glyphSize=size*glyph.scale;
          // A centered Office text box places the CJK baseline higher than
          // the browser's inline box. Apply the inset along the glyph's axis.
          const baselineInset=glyphSize*.11;
          const centerX=pivotX+glyphX*Math.cos(angle)-glyphY*Math.sin(angle)-baselineInset*Math.sin(angle+tilt);
          const centerY=pivotY+glyphX*Math.sin(angle)+glyphY*Math.cos(angle)+baselineInset*Math.cos(angle+tilt);
          // Padding keeps individual native text boxes from clipping accents
          // and punctuation without changing their center or the spacing.
          const w=Math.max(glyph.advance-track,glyphSize)+4,h=glyphSize*1.4;
          const objectName=`${name}-glyph-${glyphIndex}`;
          memberNames.push(objectName);
          slide.addText(glyph.char,{
            ...place({x:(centerX-w/2)/960,y:(centerY-h/2)/540,w:w/960,h:h/540}),
            margin:0,align:'center',valign:'middle',wrap:false,lang:'zh-CN',objectName,
            fontFace:courseFonts[glyph.font].family,fontSize:glyphSize,bold:glyph.bold,
            rotate:(rotation+glyph.angle+360)%360,color:layer.colors?.[glyphIndex]||layer.color,
          });
        });
        curves.push({name,title:layer.text,glyphs:memberNames});
        return;
      }
      const date=courseDateStyle(layer);
      const chars=Array.from(layer.text);
      const runs=date||layer.colors?.length||layer.boldChars?.length||chars.some(char=>compactCourseDigit(fontKey,char))?chars.map((char,index)=>{
        const digit=!!date&&index<chars.length-1;
        const face=digit?'fredoka':compactCourseDigit(fontKey,char)??fontKey;
        return {text:char==='\n'?'':char,options:{breakLine:char==='\n',color:layer.colors?.[index]||layer.color,
          fontFace:courseFonts[face].family,
          bold:courseTextBold(layer,face,index),
          fontSize:date&&!digit?size*date.unitScale:size,
        }};
      }):layer.text;
      slide.addText(runs, {
        ...place(textBox),margin:0,fontFace:font.family,fontSize:size,bold:typeof runs==='string'&&courseTextBold(layer,fontKey),
        align:textBox.align,valign:'middle',rotate:(rotation+360)%360,
        charSpacing:layer.letterSpacing,lineSpacing:layer.text.includes('\n')?size*(layer.lineHeight??defaultCourseLineHeight):undefined,
        color:layer.color,lang:'zh-CN',objectName:name,wrap:false,
      });
    });
  }
  if (!slideEdits.length) throw new Error('请先拆分至少一页');
  const bytes = await ppt.write({outputType:'arraybuffer'});
  const zip = await JSZip.loadAsync(bytes as ArrayBuffer);
  for (const [index,{order,curves}] of slideEdits.entries()) {
    if (!order.length&&!curves.length) continue;
    const path = `ppt/slides/slide${index+1}.xml`;
    const xml = await zip.file(path)!.async('string');
    const document = new DOMParser().parseFromString(xml,'application/xml');
    const shapeNames=Array.from(document.getElementsByTagNameNS(pptNS,'cNvPr'));
    const ids = new Map(shapeNames.map(node=>[node.getAttribute('name'),node.getAttribute('id')??'']));
    const shapes = new Map(shapeNames.map(node=>[node.getAttribute('name'),node.parentElement?.parentElement]));
    let lastId=Math.max(1,...[...ids.values()].map(Number));
    for (const {name,title,glyphs} of curves) {
      const members=glyphs.map(glyph=>shapes.get(glyph)).filter(shape=>shape!=null);
      if(members.length!==glyphs.length) throw new Error('弧形标题导出失败，请重试。');
      const id=String(++lastId);
      groupCurvedTitle(document,name,members,id,title);
      ids.set(name,id);
    }
    const targets = order.map(step=>({effect:step.effect,ids:step.layers.map(name=>ids.get(name))
      .filter((id):id is string=>!!id && /^\d+$/.test(id))})).filter(step=>step.ids.length);
    const slideXml=curves.length?new XMLSerializer().serializeToString(document):xml;
    zip.file(path,targets.length?slideXml.replace('</p:sld>',clickTiming(targets)+'</p:sld>'):slideXml);
  }
  if(!renderOnly){
    if(bundled){
      const face=courseFonts[bundled[0]].family;
      for(const path of Object.keys(zip.files).filter(name=>/^ppt\/(theme\/theme\d+|slideMasters\/slideMaster\d+)\.xml$/.test(name))){
        const xml=await zip.file(path)!.async('string');
        // Remove Office theme boilerplate for scripts the deck does not use.
        // Some viewers report these inherited faces as missing fonts.
        zip.file(path,xml.replace(/<a:font script="[^"]*" typeface="[^"]*"\s*\/>/g,'')
          .replace(/typeface="(?:Arial|Calibri|Calibri Light|)"/g,`typeface="${face}"`));
      }
    }
    await embedPptxFonts(zip,usedFonts,delivery?.zip);
    if(delivery){
      const fonts=[...new Set(fontPairs.filter(([,sample])=>sample.trim()).map(([font])=>font))];
      const notice=deliveryNoticeText(project.brief.title,delivery.notice,fonts);
      delivery.zip.file('00 使用与版权说明.txt','\uFEFF'+notice.replace(/\n/g,'\r\n'));
    }
  }
  return zip.generateAsync({type:'blob',compression:'DEFLATE',mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});
}

export async function downloadCompletePack(project:CourseProject,drafts:Record<number,EditablePage>,notice:DeliveryNoticeOptions,onProgress?:(progress:DownloadProgress)=>void) {
  if (!project.pages.length||countEditablePages(project,drafts)!==project.pages.length||
      !project.companions?.lesson_plan?.trim()||!project.companions?.script?.trim()) {
    throw new Error('请先拆分全部页面，并准备好教案和逐字稿。');
  }
  onProgress?.({phase:'packing',loaded:0});
  const zip=new JSZip();
  const [pptx,...documents]=await Promise.all([
    exportEditablePptx(project,drafts,false,{delivery:{zip,notice}}),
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
