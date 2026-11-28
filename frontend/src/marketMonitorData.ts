import type { Point, Product } from './types';

export function observedWeek(product: Pick<Product, 'week_points'>) {
  const points = product.week_points ?? [];
  const observed = points.filter((point): point is Point & {sales:number} =>
    point.sales !== null && Number.isFinite(point.sales));
  const known = observed.length;
  return {
    points, known,
    total: known ? observed.reduce((sum, point) => sum + point.sales, 0) : null,
    provisional: known > 0 && (known < 7 || observed.some(point => point.partial || point.manual || point.suspect)),
  };
}

export function collectionIssue(product: Pick<Product, 'last_captured'|'last_error'|'last_failed_at'>) {
  const instant = (value: string) => Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value.replace(' ', 'T') + '+08:00');
  const {last_captured: captured, last_error: error, last_failed_at: failed} = product;
  if (error && (!captured || !failed || !(instant(failed) < instant(captured)))) {
    return {label: '采集失败', detail: error, time: failed};
  }
  return captured ? null : {label: '待首次采集', detail: '尚无成功采集记录', time: null};
}
