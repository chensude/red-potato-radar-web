import type { Product } from './types';

export const stages = {observing:'观察中',testing:'准备测试',producing:'制作中',archived:'暂不跟进'};
export const quadrants = {priority:'优先研究',observe:'继续观察',mature:'成熟参考',low:'低优先级'};
export const trendLabels = {rising:'增长中',falling:'回落中',steady:'相对平稳',starting:'开始动销',insufficient:'待积累'};
export type Preset = 'all'|'new'|'growing'|'focus';
export interface SelectionFilters {
  minSales:string; maxHot:string; minValue:string; minPrice:string; maxPrice:string;
  quadrant:string; stage:string; completeOnly:boolean; hotBoundary:string; valueBoundary:string;
}
export const defaultFilters:SelectionFilters = {minSales:'',maxHot:'',minValue:'',minPrice:'',maxPrice:'',quadrant:'',stage:'',completeOnly:false,hotBoundary:'30',valueBoundary:'10'};
export function numeric(value:string) {if(!value.trim())return null;const n=Number(value);return Number.isFinite(n)&&n>=0?n:null;}
export function quadrant(p:Product, filters:SelectionFilters) {
  if(p.hot_score==null||p.value_score==null)return null;
  const recent=p.hot_score<=(numeric(filters.hotBoundary)??30), valuable=p.value_score>=(numeric(filters.valueBoundary)??10);
  return recent?(valuable?'priority':'observe'):(valuable?'mature':'low');
}
export function matchesSelection(p:Product, preset:Preset, f:SelectionFilters) {
  if(f.completeOnly&&p.score_partial)return false;
  if(preset==='new'&&(p.score_partial||p.today_suspect||p.today==null||p.today<(numeric(f.minSales)??30)||p.hot_score==null||p.hot_score>(numeric(f.maxHot)??30)))return false;
  if(preset==='growing'&&(p.growth_days==null||p.growth_days<2))return false;
  if(preset==='focus'&&!p.is_focus)return false;
  const ranges:[number|null,string,boolean][]=[[p.today,f.minSales,true],[p.hot_score,f.maxHot,false],[p.value_score,f.minValue,true],[p.price,f.minPrice,true],[p.price,f.maxPrice,false]];
  if(ranges.some(([value,text,minimum])=>{const bound=numeric(text);return bound!==null&&(value==null||(minimum?value<bound:value>bound));}))return false;
  if(f.stage&&p.research_status!==f.stage)return false;
  return !f.quadrant||quadrant(p,f)===f.quadrant;
}
export const score = (value:number|null|undefined) => value==null?'—':value>0&&value<0.01?'<0.01':value.toLocaleString('zh-CN',{maximumFractionDigits:2,minimumFractionDigits:2});

export function salesLabel(p:Product) {
  if(p.today_manual)return '人工校准';
  if(p.today_recovered)return '曾回退·已恢复';
  if(p.today_basis?.delayed_baseline)return '基线时间待核对';
  if(p.today_suspect)return '读数回退待恢复';
  return p.today_partial?'仅观察时段':'公开已售增量';
}
export function salesHint(p:Product) {
  if(p.today_recovered)return '接口已售读数曾低于历史高水位，目前已恢复。今日增量不重复计算恢复部分，选品评分仅作参考。';
  if(p.today_basis?.delayed_baseline)return '起始基线采集延迟，选品评分暂时暂停。';
  if(p.today_suspect)return '接口原始已售读数仍低于历史高水位，等待恢复后显示参考评分。';
  return p.today_manual?'今日数据经过人工校准，后续新增继续累加。':'公开已售快照之差，不等于卖家后台支付订单数。';
}
