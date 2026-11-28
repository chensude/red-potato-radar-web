import test from 'node:test';
import assert from 'node:assert/strict';
import {collectionIssue, observedWeek} from '../frontend/src/marketMonitorData.ts';

const week = [50, 79, 67, 77, 64, 74, 27].map((sales, index) => ({
  time: `2026-11-${22 + index}T00:00:00+08:00`, sales, partial: false, manual: false,
}));

test('monitor sums the same seven points shown by the chart, including today', () => {
  const result = observedWeek({week_points: week});
  assert.equal(result.total, 438);
  assert.equal(result.known, 7);
  assert.equal(result.provisional, false);
  assert.equal(result.points, week);
});

test('partial, calibrated and missing observations keep a visible provisional result', () => {
  const points = week.map((point, index) => index === 2 ? {...point, sales: null} :
    index === 4 ? {...point, manual: true} : point);
  assert.deepEqual(observedWeek({week_points: points}), {points, known: 6, total: 371, provisional: true});
  assert.equal(observedWeek({week_points: week.map(point => ({...point, partial: true}))}).provisional, true);
});

test('zero observed growth differs from no data', () => {
  assert.equal(observedWeek({week_points: []}).total, null);
  assert.equal(observedWeek({week_points: week.map(point => ({...point, sales: null}))}).total, null);
  assert.equal(observedWeek({week_points: week.map(point => ({...point, sales: 0}))}).total, 0);
});

test('collection issues distinguish new products, latest failures and resolved failures', () => {
  const product = {last_captured: null, last_error: null, last_failed_at: null};
  assert.equal(collectionIssue(product).label, '待首次采集');
  product.last_captured = '2026-11-28T20:00:00+08:00';
  assert.equal(collectionIssue(product), null);
  product.last_error = '采集超时';
  product.last_failed_at = '2026-11-28 21:00:00';
  assert.equal(collectionIssue(product).detail, '采集超时');
  assert.equal(collectionIssue(product).label, '采集失败');
  product.last_failed_at = '2026-11-28T11:00:00Z';
  assert.equal(collectionIssue(product), null);
});
