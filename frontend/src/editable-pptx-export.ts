import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { imageUrl } from './courseStudio';
import type { CourseProject } from './courseStudio';

export type Rect = {x:number;y:number;w:number;h:number};
export type Selection = Rect & {mode:'subject'|'rectangle'};
export type TextLayer = Rect & {text:string;color:string;size:number;colors?:string[]};
export type SubjectLayer = Rect & {image:string};
export type LayerId = `text-${number}` | `subject-${number}`;
export type PreparedPage = {background:string;texts:TextLayer[];subjects:SubjectLayer[]};
export type EditablePage = PreparedPage & {boxes:Selection[];animations:LayerId[];imageId:string};

const pptNS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const slideWidth = 40 / 3;
const slideHeight = 7.5;

function place({x,y,w,h}:Rect) {
  return {x:x*slideWidth,y:y*slideHeight,w:w*slideWidth,h:h*slideHeight};
}

function clickTiming(ids:string[]) {
  const condition = (delay:string) => `<p:stCondLst><p:cond delay="${delay}"/></p:stCondLst>`;
  const container = (id:number, delay:string, child:string) =>
    `<p:par><p:cTn id="${id}" fill="hold">${condition(delay)}<p:childTnLst>${child}</p:childTnLst></p:cTn></p:par>`;
  const slideEvent = (name:'Prev'|'Next') =>
    `<p:${name.toLowerCase()}CondLst><p:cond evt="on${name}" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:${name.toLowerCase()}CondLst>`;
  const effects = ids.map((shape,index)=>{
    const id = 3+index*4;
    const set = `<p:set><p:cBhvr><p:cTn id="${id+3}" dur="1" fill="hold">${condition('0')}</p:cTn><p:tgtEl><p:spTgt spid="${shape}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`;
    const appear = `<p:par><p:cTn id="${id+2}" presetID="1" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="clickEffect">${condition('0')}<p:childTnLst>${set}</p:childTnLst></p:cTn></p:par>`;
    return container(id,'indefinite',container(id+1,'0',appear));
  }).join('');
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${effects}</p:childTnLst></p:cTn>${slideEvent('Prev')}${slideEvent('Next')}</p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${ids.map(id=>`<p:bldP spid="${id}" grpId="0" animBg="1"/>`).join('')}</p:bldLst></p:timing>`;
}

export async function exportEditablePptx(
  project:CourseProject, drafts:Record<number,EditablePage>, includeAll:boolean,
) {
  const ppt = new PptxGenJS();
  ppt.defineLayout({name:'COURSE',width:slideWidth,height:slideHeight});
  ppt.layout = 'COURSE';
  ppt.title = project.brief.title || '课件';
  const animationOrders:LayerId[][] = [];
  for (const [index,page] of project.pages.entries()) {
    const draft = drafts[index]?.imageId === page.image_id ? drafts[index] : undefined;
    if (!page.image_id || (!draft && !includeAll)) continue;
    const slide = ppt.addSlide();
    animationOrders.push(draft?.animations || []);
    if (!draft) {
      slide.addImage({path:imageUrl(page.image_id),x:0,y:0,w:slideWidth,h:slideHeight,objectName:'原始页面'});
      continue;
    }
    slide.background = {data:draft.background};
    draft.subjects.forEach((layer,i)=>slide.addImage({data:layer.image,...place(layer),objectName:`subject-${i}`}));
    draft.texts.forEach((layer,i)=>{
      if (!layer.text.trim()) return;
      const runs=layer.colors?.length?Array.from(layer.text,(char,index)=>({
        text:char,options:{color:layer.colors?.[index]||layer.color},
      })):layer.text;
      slide.addText(runs, {
        ...place(layer),margin:0,fontFace:'Microsoft YaHei',fontSize:layer.size,bold:true,
        valign:'middle',color:layer.color,lang:'zh-CN',objectName:`text-${i}`,wrap:false,
      });
    });
  }
  if (!animationOrders.length) throw new Error('请先拆分至少一页');
  const bytes = await ppt.write({outputType:'arraybuffer'});
  const zip = await JSZip.loadAsync(bytes as ArrayBuffer);
  for (const [index,order] of animationOrders.entries()) {
    if (!order.length) continue;
    const path = `ppt/slides/slide${index+1}.xml`;
    const xml = await zip.file(path)!.async('string');
    const document = new DOMParser().parseFromString(xml,'application/xml');
    const ids = new Map(Array.from(document.getElementsByTagNameNS(pptNS,'cNvPr'), node =>
      [node.getAttribute('name'),node.getAttribute('id') ?? '']));
    const targets = order.map(name=>ids.get(name)).filter((id):id is string=>!!id && /^\d+$/.test(id));
    if (targets.length) zip.file(path,xml.replace('</p:sld>',clickTiming(targets)+'</p:sld>'));
  }
  return zip.generateAsync({type:'blob',mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});
}
