export const courseFonts = {
  default:{label:'微软雅黑',family:'Microsoft YaHei',preview:'Microsoft YaHei',bold:true},
  sans:{label:'思源黑体',family:'Source Han Sans CN',preview:'课件思源黑体',bold:false,file:'source-han-sans.otf',license:'source-han-sans-OFL.txt'},
  song:{label:'戏墨宋',family:'Xi Mo Song SC',preview:'课件戏墨宋',bold:false,file:'xi-mo-song.otf',license:'xi-mo-song-OFL.txt'},
  kai:{label:'霞鹜文楷',family:'LXGW WenKai Lite',preview:'课件霞鹜文楷',bold:false,file:'lxgw-wenkai-lite.ttf',license:'lxgw-wenkai-lite-OFL.txt'},
} as const;

export type CourseFont = keyof typeof courseFonts;
