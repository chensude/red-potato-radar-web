import test from 'node:test';
import assert from 'node:assert/strict';
import {completeWeekChange} from '../frontend/src/marketMonitorData.ts';

const week = Array.from({length: 7}, (_, index) => ({date: `2026-11-${String(index + 1).padStart(2, '0')}`, sales: index + 1, manual: false}));
test('monitor sums only seven finished complete daily observations', () => {
  assert.equal(completeWeekChange({recent_days: week}), 28);
  assert.equal(completeWeekChange({recent_days: week.map(day => ({...day, sales: 0}))}), 0);
});
test('missing days and missing observations never become zero growth', () => {
  assert.equal(completeWeekChange({recent_days: []}), null);
  assert.equal(completeWeekChange({recent_days: week.slice(1)}), null);
  assert.equal(completeWeekChange({recent_days: week.map((day, index) => index === 2 ? {...day, sales: null} : day)}), null);
});
test('manually calibrated days are not presented as complete public-observation totals', () => {
  assert.equal(completeWeekChange({recent_days: week.map((day, index) => index === 2 ? {...day, manual: true} : day)}), null);
});
test('non-finite values and duplicate dates do not manufacture a week', () => {
  assert.equal(completeWeekChange({recent_days: week.map((day, index) => index === 2 ? {...day, sales: NaN} : day)}), null);
  assert.equal(completeWeekChange({recent_days: week.map((day, index) => index === 2 ? {...day, sales: Infinity} : day)}), null);
  assert.equal(completeWeekChange({recent_days: [...week.slice(0, 6), week[0]]}), null);
});
