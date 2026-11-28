import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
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

test('the default monitor view ranks by observed week even when today is unknown', () => {
  const source = readFileSync(new URL('../frontend/src/MarketMonitor.tsx', import.meta.url), 'utf8');
  const icons = source.match(/import \{(.+)\} from 'lucide-react'/)[1].split(',').map(name => name.trim());
  const compiled = transformSync('MarketMonitor.tsx', source.replace(/^import .*;\r?\n/gm, '').replace('export default ', ''), {jsx:{runtime:'classic'}}).code;
  const context = vm.createContext({
    ...Object.fromEntries(icons.map(name => [name, name])),
    React:{createElement:(type, props, ...children)=>({type,props,children})},
    useState:initial=>[initial,()=>{}], useEffect:()=>{}, useMemo:callback=>callback(), useRef:current=>({current}),
    BLOGGER_MONITORING_ENABLED:false, observedWeek, collectionIssue,
    num:String, money:String, dateTime:String,
  });
  vm.runInContext(compiled, context);
  const products = [0, 168, 394, null, 153].map((sales,index)=>({
    id:String(index), title:'商品'+index, today:null, last_captured:'2026-11-29T00:00:00+08:00',
    week_points:[{...week[0], sales}],
  }));
  const tree = context.MarketMonitor({products, query:'', selected:new Set(), loading:false, admin:false});
  const all = node => Array.isArray(node)?node.flatMap(all):node?.children?[node,...all(node.children)]:[];
  const nodes = all(tree);
  const titles = nodes.filter(node=>node.props?.className==='mm-product-title').map(node=>node.children[0]);
  assert.deepEqual(titles,['商品2','商品1','商品4','商品0','商品3']);
  assert.ok(nodes.some(node=>node.type==='th' && node.props?.['aria-sort']==='descending' && node.props.title.includes('最近7个自然日')));
  const rows = nodes.filter(node=>node.type==='tr' && node.children.some(cell=>cell?.type==='td'));
  assert.deepEqual(rows.map(row=>row.children[4].children[0]),['0','0','0','0','0']);
  assert.equal(rows.at(-1).children[5].children[0].children[0], '0');
});
