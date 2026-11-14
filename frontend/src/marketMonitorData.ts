import type { Product } from './types';

/** Seven finished days with comparable, non-manual public-data observations. */
export function completeWeekChange(product: Pick<Product, 'recent_days'>): number | null {
  const days = product.recent_days || [];
  if (days.length !== 7 || new Set(days.map(day => day.date)).size !== 7 ||
      days.some(day => day.sales === null || !Number.isFinite(day.sales) || day.manual)) return null;
  return days.reduce((sum, day) => sum + day.sales!, 0);
}
