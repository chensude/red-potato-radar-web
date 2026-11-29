import { courseFonts, localCourseFontSource } from './courseFonts';
import type { CourseFont } from './courseFonts';

export type DeliveryNoticeOptions={includeGift:boolean};

export function deliveryNoticeText(title:string,options:DeliveryNoticeOptions,usedFonts:readonly CourseFont[]) {
  const fonts=usedFonts.filter(key=>'file' in courseFonts[key]);
  const local=usedFonts.filter(key=>'local' in courseFonts[key]);
  const instructions=[
    '解压整个交付包，再用电脑端 PowerPoint 或 WPS 演示打开「可编辑课件.pptx」。',
    ...(fonts.length?[
      '课件内已嵌入下列字体，若打开后仍提示缺失字体，按提示中的名称到「字体」文件夹里安装对应文件，关闭课件后重新打开。',
      ...fonts.map(key=>{
        const font=courseFonts[key];
        return 'file' in font?`• ${font.label}（${font.family}）  ${font.file}`:'';
      }),
      '字体的许可和版权信息见「字体/授权」。',
    ]:[]),
    ...(usedFonts.includes('default')?['课件还用到系统字体微软雅黑（Microsoft YaHei）。如果提示缺失，请在 Windows 的字体设置中检查该字体。']:[]),
    ...(local.length?[`课件还用到 ${local.map(key=>courseFonts[key].label).join('、')}，如提示缺失，请从乐米官方字库获取对应字体。`,localCourseFontSource]:[]),
  ];
  const copyright=[
    '原创版权声明',
    '本课件及配套资料中的原创内容依法受《中华人民共和国著作权法》保护。',
    '购买者可在个人备课及本人授课范围内使用本资料，并可为上述用途进行必要修改。未经权利人书面许可，禁止对外分发、公开上传、转售、转授权或冒用署名。法律另有规定的，从其规定。',
    '资料所用字体及第三方素材适用各自的权利声明及许可条款。',
  ];
  const gift=options.includeGift?[
    '购课赠品领取',
    '凭本单可在本店另选一份课件作为赠品。请把订单截图和想领取的课件名称发给店铺客服。每个订单可领取一次。',
  ]:[];
  return [[title||'课件','使用与版权说明'],['如何打开课件',...instructions],copyright,gift]
    .filter(section=>section.length).map(section=>section.join('\n')).join('\n\n')+'\n';
}
