export const entranceEffects = {
  appear: {label:'出现', preset:1, subtype:0},
  fade: {label:'淡入', preset:10, subtype:0},
  wipe: {label:'向右擦除', preset:22, subtype:2},
  fly: {label:'从下飞入', preset:2, subtype:4},
  zoom: {label:'缩放进入', preset:23, subtype:16},
} as const;

export type EntranceEffect = keyof typeof entranceEffects;
