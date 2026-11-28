import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { companionTitle, imageUrl } from './courseStudio';
import type { CourseProject } from './courseStudio';
import { courseFonts } from './courseFonts';
import type { CourseFont } from './courseFonts';
import { fetchDownload, saveDownload } from './api';
import type { DownloadProgress } from './api';

export type Rect = {x:number;y:number;w:number;h:number};
export type Selection = Rect & {mode:'subject'|'rectangle'};
export type TextLayer = Rect & {text:string;color:string;size:number;colors?:string[];font?:CourseFont};
export type SubjectLayer = Rect & {image:string};
export type LayerId = `text-${number}` | `subject-${number}`;
export type PreparedPage = {background:string;texts:TextLayer[];subjects:SubjectLayer[]};
export type AnimationStep = {effect:'appear'|'fade';layers:LayerId[]};
export type EditablePage = PreparedPage & {boxes:Selection[];animations:AnimationStep[];imageId:string};

export function countEditablePages(project:CourseProject,drafts:Record<number,EditablePage>) {
  return project.pages.filter((page,i)=>!!page.image_id&&drafts[i]?.imageId===page.image_id).length;
}

const pptNS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const slideWidth = 40 / 3;
const slideHeight = 7.5;

function place({x,y,w,h}:Rect) {
  return {x:x*slideWidth,y:y*slideHeight,w:w*slideWidth,h:h*slideHeight};
}

function clickTiming(steps:{effect:AnimationStep['effect'];ids:string[]}[]) {
  const condition = (delay:string) => `<p:stCondLst><p:cond delay="${delay}"/></p:stCondLst>`;
  const container = (id:number, delay:string, child:string) =>
    `<p:par><p:cTn id="${id}" fill="hold">${condition(delay)}<p:childTnLst>${child}</p:childTnLst></p:cTn></p:par>`;
  const slideEvent = (name:'Prev'|'Next') =>
    `<p:${name.toLowerCase()}CondLst><p:cond evt="on${name}" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:${name.toLowerCase()}CondLst>`;
  let node = 2;
  const effects = steps.map(({effect,ids})=>{
    const group=++node, parallel=++node;
    const actions=ids.map((shape,index)=>{
      const effectId=++node;
      const target=`<p:tgtEl><p:spTgt spid="${shape}"/></p:tgtEl>`;
      const set=`<p:set><p:cBhvr><p:cTn id="${++node}" dur="1" fill="hold">${condition('0')}</p:cTn>${target}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`;
      const fade=effect==='fade'?`<p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${++node}" dur="500"/>${target}</p:cBhvr></p:animEffect>`:'';
      return `<p:par><p:cTn id="${effectId}" presetID="${effect==='fade'?10:1}" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="${index?'withEffect':'clickEffect'}">${condition('0')}<p:childTnLst>${set}${fade}</p:childTnLst></p:cTn></p:par>`;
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
  const animationOrders:AnimationStep[][] = [];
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
      const font=courseFonts[layer.font??'default'];
      slide.addText(runs, {
        ...place(layer),margin:0,fontFace:font.family,fontSize:layer.size,bold:font.bold,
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
    const targets = order.map(step=>({effect:step.effect,ids:step.layers.map(name=>ids.get(name))
      .filter((id):id is string=>!!id && /^\d+$/.test(id))})).filter(step=>step.ids.length);
    if (targets.length) zip.file(path,xml.replace('</p:sld>',clickTiming(targets)+'</p:sld>'));
  }
  return zip.generateAsync({type:'blob',mimeType:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});
}

export async function downloadCompletePack(project:CourseProject,drafts:Record<number,EditablePage>,onProgress?:(progress:DownloadProgress)=>void) {
  if (!project.pages.length||countEditablePages(project,drafts)!==project.pages.length||
      !project.companions?.lesson_plan?.trim()||!project.companions?.script?.trim()) {
    throw new Error('请先拆分全部页面，并准备好教案和逐字稿。');
  }
  onProgress?.({phase:'packing',loaded:0});
  const pptx=await exportEditablePptx(project,drafts,false);
  const base=await fetchDownload('/production/download',{id:project.id,version:project.version,kind:'product',reviewed:true},{onProgress});
  onProgress?.({phase:'packing',loaded:0});
  const zip=await JSZip.loadAsync(base);
  const expected=['商品课件.pdf',...(['lesson_plan','script'] as const).map(kind=>companionTitle(kind,project.companions?.template)+'.docx')];
  if(expected.some(file=>!zip.file(file))) throw new Error('交付包缺少课件 PDF 或配套 Word，请刷新项目后重试。');
  zip.file('可编辑课件.pptx',pptx);
  const used=new Set(project.pages.flatMap((_,i)=>drafts[i].texts.filter(text=>text.text.trim()).map(text=>text.font??'default')));
  const fonts=[...used].map(key=>courseFonts[key]).filter(font=>'file' in font);
  if(fonts.length){
    await Promise.all(fonts.flatMap(font=>[font.file,font.license].map(async file=>{
      const response=await fetch('/course-fonts/'+file);
      if(!response.ok)throw new Error(`无法打包${font.label}，请重试。`);
      zip.file('字体/'+file,await response.arrayBuffer());
    })));
    zip.file('字体/使用说明.txt','请先安装本文件夹中的字体，再打开可编辑课件。随附的 OFL 文件是字体授权。\n');
  }
  const pack=await zip.generateAsync({type:'blob',mimeType:'application/zip'});
  saveDownload(pack,`${project.brief.title||'课件'}-商品交付包.zip`);
  onProgress?.({phase:'complete',loaded:pack.size,total:pack.size});
}
