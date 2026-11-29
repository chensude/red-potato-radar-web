export const courseFonts = {
  default:{label:'微软雅黑',family:'Microsoft YaHei',preview:'Microsoft YaHei',bold:true},
  sans:{label:'思源黑体',family:'Source Han Sans CN',preview:'课件思源黑体',bold:false,file:'source-han-sans.otf',license:'source-han-sans-OFL.txt'},
  song:{label:'戏墨宋',family:'Xi Mo Song SC',preview:'课件戏墨宋',bold:false,file:'xi-mo-song.otf',license:'xi-mo-song-OFL.txt'},
  kai:{label:'霞鹜文楷',family:'LXGW WenKai Lite',preview:'课件霞鹜文楷',bold:false,file:'lxgw-wenkai-lite.ttf',license:'lxgw-wenkai-lite-OFL.txt'},
  hei:{label:'戏墨黑特粗',family:'Xi Mo Hei SC Heavy',preview:'课件戏墨黑特粗',bold:false,file:'xi-mo-hei-heavy.otf',license:'xi-mo-hei-OFL.txt'},
  ukai:{label:'文鼎 PL U楷',family:'AR PL UKai CN',preview:'课件文鼎楷体',bold:false,file:'ar-pl-ukai-cn.ttf',license:'ARPHICPL.TXT'},
  round:{label:'站酷庆科黄油体',family:'ZCOOL QingKe HuangYou',preview:'课件庆科黄油体',bold:false,file:'qingke-huangyou.ttf',license:'qingke-huangyou-OFL.txt'},
} as const;

export type CourseFont = keyof typeof courseFonts;

function isHeading(layer:{text:string;size:number;y:number},title:string) {
  return layer.size >= 42 && layer.y < .42 ||
    layer.size >= 28 && !!title.trim() && layer.text.trim() === title.trim();
}

export function resolveCourseFont(layer:{font?:CourseFont;text:string;size:number;y:number},title:string,style:string):CourseFont {
  if (layer.font) return layer.font;
  if (!isHeading(layer,title)) return 'default';
  return /黏土|粘土|毛毡|立体书|微缩|卡通|软萌|玩偶|童话|绘本/.test(style) ? 'round' : 'hei';
}

export function courseTextBox(layer:{text:string;size:number;x:number;y:number;w:number;h:number},title:string) {
  if (!isHeading(layer,title)) return {...layer,align:'left' as const};
  // OCR adds width only on the right. Center the heading within the
  // inferred original text span, rather than inside that padded hit area.
  const paddedWidth=layer.w*960;
  const inkHeight=layer.h*540/1.28;
  const inkWidth=Math.max(paddedWidth*.8,Math.min(paddedWidth/1.12,paddedWidth-inkHeight*.25));
  return {...layer,w:inkWidth/960,align:'center' as const};
}

export const courseFontFamily = (font:CourseFont) => `"${courseFonts[font].preview}", "Microsoft YaHei", sans-serif`;
const weight = (font:CourseFont) => courseFonts[font].bold ? 700 : 400;

export async function loadCourseFonts(fonts:Iterable<CourseFont>) {
  await Promise.all(Array.from(new Set(fonts),async font=>{
    if (font==='default') return;
    try {
      await document.fonts.load(`${weight(font)} 20px "${courseFonts[font].preview}"`,'课堂标题');
    } catch {
      throw new Error(`${courseFonts[font].label}加载失败`);
    }
  }));
}

let canvas:CanvasRenderingContext2D|null|undefined;
export function fittedCourseFontSize(layer:{text:string;size:number;w:number;h:number},font:CourseFont) {
  canvas ??= document.createElement('canvas').getContext('2d');
  if (!canvas) return layer.size;
  canvas.font = `${weight(font)} ${layer.size}px ${courseFontFamily(font)}`;
  const lines=layer.text.split('\n');
  const width=Math.max(...lines.map(line=>canvas!.measureText(line).width),1);
  const fit=Math.min(1,layer.w*960/width, layer.h*540/(layer.size*lines.length*1.05));
  return Math.max(1, Math.floor(layer.size*fit*10)/10);
}
