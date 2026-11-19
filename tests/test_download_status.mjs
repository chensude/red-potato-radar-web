import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
const source=readFileSync(new URL('../frontend/src/DownloadStatus.tsx',import.meta.url),'utf8');
const code=transformSync('DownloadStatus.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
const walk=n=>Array.isArray(n)?n.flatMap(walk):n&&typeof n==='object'?[n,...walk(n.props?.children)]:[];
const text=n=>Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props.children):String(n??'');
function render(progress,elapsed=0){
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},useState:()=>[elapsed,()=>{}],useEffect:()=>{},Check:'icon',LoaderCircle:'icon'});
  vm.runInContext(code,context);const tree=context.DownloadStatus({progress});return {text:text(tree),nodes:walk(tree)};
}
test('packing displays indeterminate activity and real elapsed time without invented percentages',()=>{
  const ui=render({phase:'packing',loaded:0},65),bar=ui.nodes.find(n=>n.props?.role==='progressbar');
  assert.match(ui.text,/正在整理交付文件/);assert.match(ui.text,/已等待 1:05/);
  assert.equal(bar.props['aria-valuenow'],undefined);assert.match(ui.text,/保持此页打开/);
});
test('receiving shows byte counts and known percentage but unknown total stays indeterminate',()=>{
  const ui=render({phase:'receiving',loaded:20*1024*1024,total:50*1024*1024},12);
  assert.match(ui.text,/20.0 MB \/ 50.0 MB/);assert.match(ui.text,/40%/);
  assert.equal(ui.nodes.find(n=>n.props?.role==='progressbar').props['aria-valuenow'],40);
  const unknown=render({phase:'receiving',loaded:20*1024*1024});
  assert.match(unknown.text,/已接收 20.0 MB/);assert.ok(!unknown.text.includes('%'));
});
test('success accurately describes browser handoff, not an unverifiable save to disk',()=>{
  const ui=render({phase:'complete',loaded:1,total:1});
  assert.match(ui.text,/文件已准备好/);assert.match(ui.text,/浏览器的下载列表/);
  assert.equal(ui.nodes.some(n=>n.props?.role==='progressbar'),false);
  assert.equal(render({phase:'error',loaded:0}).nodes.length,0);
});
