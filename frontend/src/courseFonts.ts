export const courseFonts = {
  default:{label:'微软雅黑',family:'Microsoft YaHei',preview:'Microsoft YaHei',bold:true},
  sans:{label:'思源黑体',family:'Source Han Sans CN',preview:'课件思源黑体',bold:false,file:'source-han-sans.otf',license:'source-han-sans-OFL.txt'},
  song:{label:'戏墨宋',family:'Xi Mo Song SC',preview:'课件戏墨宋',bold:false,file:'xi-mo-song.otf',license:'xi-mo-song-OFL.txt'},
  kai:{label:'霞鹜文楷',family:'LXGW WenKai Lite',preview:'课件霞鹜文楷',bold:false,file:'lxgw-wenkai-lite.ttf',license:'lxgw-wenkai-lite-OFL.txt'},
  hei:{label:'戏墨黑特粗',family:'Xi Mo Hei SC',preview:'课件戏墨黑特粗',bold:false,file:'xi-mo-hei-heavy.otf',license:'xi-mo-hei-OFL.txt'},
  hunter:{label:'创意猎人峻黑体',family:'Hunter Narrow CN Heavy',preview:'课件猎人峻黑体',bold:false,file:'hunter-narrow-cn-heavy.ttf',license:'hunter-narrow-cn-OFL.txt'},
  ukai:{label:'文鼎 PL U楷',family:'AR PL UKai CN',preview:'课件文鼎楷体',bold:false,file:'ar-pl-ukai-cn.ttf',license:'ARPHICPL.TXT'},
  round:{label:'站酷庆科黄油体',family:'ZCOOL QingKe HuangYou',preview:'课件庆科黄油体',bold:false,file:'qingke-huangyou.ttf',license:'qingke-huangyou-OFL.txt'},
  fredoka:{label:'Fredoka 圆体',family:'Fredoka',preview:'课件圆润数字',bold:true,file:'fredoka-bold.ttf',license:'fredoka-OFL.txt'},
  heiDigits:{label:'戏墨黑紧凑数字',family:'Radar Preview Xi Mo Hei Heavy Digits',preview:'课件戏墨黑数字',bold:false,file:'xi-mo-hei-heavy-digits.otf',license:'xi-mo-hei-OFL.txt'},
  songDigits:{label:'戏墨宋紧凑数字',family:'Radar Preview Xi Mo Song Digits',preview:'课件戏墨宋数字',bold:false,file:'xi-mo-song-digits.otf',license:'xi-mo-song-OFL.txt'},
  puff:{label:'乐米泡芙体',family:'LemiPaoFuTI',preview:'课件乐米泡芙体',bold:true,local:true},
  lemiBold:{label:'乐米厚黑体',family:'LemiHouHeiTi',preview:'课件乐米厚黑体',bold:false,local:true},
  quirky:{label:'小红奇趣体',family:'XiaoHongQiQvTi',preview:'课件小红奇趣体',bold:false,local:true},
} as const;

export type CourseFont = keyof typeof courseFonts;
export const recommendedCourseFonts = ['hei','hunter','song','ukai','sans'] as const;
export const otherCourseFonts = ['default','kai','round'] as const;
export const localCourseFonts = ['puff','lemiBold','quirky'] as const;
export const localCourseFontSource = 'https://font.leminet.cn/#/';
export const compactCourseDigit = (font:CourseFont,char:string):CourseFont|undefined =>
  /^\d$/.test(char)?({hei:'heiDigits',song:'songDigits'} as const)[font as 'hei'|'song']:undefined;

function isHeading(layer:{text:string;size:number;y:number},title:string) {
  return layer.size >= 42 && layer.y < .42 ||
    layer.size >= 28 && !!title.trim() && layer.text.trim() === title.trim();
}

type CourseTextStyle = {text:string;size:number;font?:CourseFont;letterSpacing?:number;
  bold?:boolean;boldChars?:Array<boolean|null>};

export const courseTextBold = (layer:CourseTextStyle,font:CourseFont,index?:number) =>
  (index===undefined?undefined:layer.boldChars?.[index])??layer.bold??courseFonts[font].bold;

export function courseDateStyle(layer:CourseTextStyle) {
  if (layer.font||layer.size<40||!/^\d{1,2}[月日]$/.test(layer.text)) return;
  return layer.text.endsWith('日')?{unitScale:.62,sizeScale:1.22}:{unitScale:.86,sizeScale:1.12};
}

export function resolveCourseFont(layer:{font?:CourseFont;text:string;size:number;y:number},title:string,style:string):CourseFont {
  if (layer.font) return layer.font;
  if (courseDateStyle(layer)) return 'hei';
  if (!isHeading(layer,title)) return 'sans';
  if (/毛笔|楷书|书法|碑帖/.test(style)) return 'ukai';
  if (/古风|国风|水墨|古典|复古报刊|宋体/.test(style)) return 'song';
  return Array.from(layer.text.trim()).length>=11 ? 'hunter' : 'hei';
}

export function courseTextBox<T extends CourseTextStyle&{x:number;y:number;w:number;h:number;align?:'left'|'center'}>(layer:T,title:string) {
  if (layer.align) return {...layer,align:layer.align};
  if (!isHeading(layer,title)&&!courseDateStyle({...layer,font:undefined})) return {...layer,align:'left' as const};
  // OCR adds width only on the right. Center the heading within the
  // inferred original text span, rather than inside that padded hit area.
  const paddedWidth=layer.w*960;
  const inkHeight=layer.h*540/1.28;
  const inkWidth=Math.max(paddedWidth*.8,Math.min(paddedWidth/1.12,paddedWidth-inkHeight*.25));
  return {...layer,w:inkWidth/960,align:'center' as const};
}

export const courseFontFamily = (font:CourseFont) => `"${courseFonts[font].preview}", "Microsoft YaHei", sans-serif`;
const weight = (font:CourseFont) => courseFonts[font].bold ? 700 : 400;
export const defaultCourseLineHeight = 1.05;

export function courseFontPairs(layer:CourseTextStyle,font:CourseFont):[CourseFont,string][] {
  if (courseDateStyle(layer)) return [['fredoka',layer.text.slice(0,-1)],[font,layer.text.slice(-1)]];
  const digitFont=compactCourseDigit(font,'0');
  return digitFont&&/\d/.test(layer.text)?
    [[font,layer.text.replace(/\d/g,'')],[digitFont,layer.text.replace(/\D/g,'')]]:[[font,layer.text]];
}

export function courseFontSamples(layers:Iterable<readonly [CourseFont,string]>) {
  const characters=new Map<CourseFont,Set<string>>();
  for (const [font,text] of layers) {
    if (font==='default'||!text.trim()) continue;
    const sample=characters.get(font)??new Set<string>();
    for (const letter of text) if (letter.trim()) sample.add(letter);
    characters.set(font,sample);
  }
  return Array.from(characters,([font,sample])=>[font,[...sample].sort().join('')] as const);
}

const fontDescriptor = (value:string) => value.toLowerCase().replace(/["'\s]/g,'');
const cssFont = (font:CourseFont) => `${weight(font)} 20px "${courseFonts[font].preview}"`;

export function courseFontIsReady(font:CourseFont,sample:string) {
  return font==='default'||document.fonts.check(cssFont(font),sample);
}

function resetFailedFontFaces(family:string) {
  const name=fontDescriptor(family);
  const failed=new Set(Array.from(document.fonts).filter(face=>face.status==='error'&&fontDescriptor(face.family)===name)
    .map(face=>fontDescriptor(face.unicodeRange)));
  if (!failed.size) return;
  for (const sheet of document.styleSheets) {
    if (sheet.href&&new URL(sheet.href).origin!==window.location.origin) continue;
    for (const rule of Array.from(sheet.cssRules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const style=rule.style;
      const range=fontDescriptor(style.getPropertyValue('unicode-range')||'U+0-10FFFF');
      if (fontDescriptor(style.getPropertyValue('font-family'))!==name||!failed.has(range)) continue;
      const index=Array.from(sheet.cssRules).indexOf(rule);
      const definition=rule.cssText;
      sheet.deleteRule(index);
      sheet.insertRule(definition,index);
    }
  }
}

export async function loadCourseFont(font:CourseFont,sample:string) {
  const face=cssFont(font);
  try {
    await document.fonts.load(face,sample);
  } catch {
    try {
      resetFailedFontFaces(courseFonts[font].preview);
      await document.fonts.load(face,sample);
    } catch {
      const entry=courseFonts[font];
      throw new Error('local' in entry?`请先安装${entry.label}`:`${entry.label}加载失败`);
    }
  }
}

let canvas:CanvasRenderingContext2D|null|undefined;
export function courseTextWidth(text:string,size:number,font:CourseFont,letterSpacing=0,bold?:boolean) {
  canvas ??= document.createElement('canvas').getContext('2d');
  const chars=Array.from(text).length;
  if (!canvas) return chars*(size+letterSpacing);
  const segments=compactCourseDigit(font,'0')&&/\d/.test(text)?text.match(/\d+|\D+/g)!:[text];
  return segments.reduce((width,segment)=>{
    const face=compactCourseDigit(font,segment[0])??font;
    canvas!.font=`${(bold??courseFonts[face].bold)?700:400} ${size}px ${courseFontFamily(face)}`;
    return width+canvas!.measureText(segment).width;
  },chars*letterSpacing);
}

export function canCurveText(text:string) {
  return !/[\r\n]/.test(text)&&Array.from(text.trim()).length>1;
}

export function courseTextGlyphs(layer:CourseTextStyle,size:number,font:CourseFont,curve:number) {
  const date=courseDateStyle(layer);
  const chars=Array.from(layer.text);
  const glyphs=chars.map((char,index)=>{
    const unit=!!date&&index===chars.length-1;
    const face=date&&!unit?'fredoka':compactCourseDigit(font,char)??font;
    const scale=unit?date.unitScale:1;
    const bold=courseTextBold(layer,face,index);
    const advance=courseTextWidth(char,size*scale,face,layer.letterSpacing,bold);
    return {char,font:face,scale,bold,advance};
  });
  const arcWidth=glyphs.reduce((sum,glyph)=>sum+Math.max(1,glyph.advance),0);
  let arcX=0;
  return glyphs.map(glyph=>{
    const width=Math.max(1,glyph.advance);
    const fraction=(arcX+width/2)/arcWidth;
    arcX+=width;
    return {...glyph,offset:curve*arcWidth/100*(.5-4*fraction*(1-fraction)),
      angle:Math.atan(4*curve/100*(2*fraction-1))*180/Math.PI};
  });
}

export function courseLineWidth(layer:CourseTextStyle,line:string,size:number,font:CourseFont,offset=0) {
  const date=courseDateStyle(layer);
  if (layer.boldChars?.length) {
    const chars=Array.from(line);
    return chars.reduce((width,char,i)=>{
      const unit=!!date&&i===chars.length-1;
      const face=date&&!unit?'fredoka':compactCourseDigit(font,char)??font;
      return width+courseTextWidth(char,unit?size*date.unitScale:size,face,layer.letterSpacing,courseTextBold(layer,face,offset+i));
    },0);
  }
  if (!date) return courseTextWidth(line,size,font,layer.letterSpacing,layer.bold);
  return courseTextWidth(line.slice(0,-1),size,'fredoka',layer.letterSpacing,layer.bold)+
    courseTextWidth(line.slice(-1),size*date.unitScale,font,layer.letterSpacing,layer.bold);
}

function lineWidths(layer:CourseTextStyle,size:number,font:CourseFont) {
  let offset=0;
  return layer.text.split('\n').map(line=>{
    const count=Array.from(line).length;
    const width=courseLineWidth(layer,line,size,font,offset);
    offset+=count+1;
    return {width,count};
  });
}

export function courseTextMaxWidth(layer:CourseTextStyle,size:number,font:CourseFont) {
  return Math.max(...lineWidths(layer,size,font).map(line=>line.width));
}

export function fittedCourseFontSize(layer:CourseTextStyle&{w:number;h:number},font:CourseFont) {
  const size=layer.size*(courseDateStyle(layer)?.sizeScale??1);
  const lines=lineWidths({...layer,letterSpacing:0},size,font);
  const widthFit=Math.min(...lines.map(({width,count})=>{
    const tracking=(layer.letterSpacing??0)*count;
    return (layer.w*960-tracking)/Math.max(1,width);
  }));
  const fit=Math.min(1,widthFit,layer.h*540/(size*lines.length*defaultCourseLineHeight));
  return Math.max(1, Math.floor(size*fit*10)/10);
}
