import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
const source=readFileSync(new URL('../frontend/src/api.ts',import.meta.url),'utf8').replace(/export /g,'');
const code=transformSync('api.ts',source,{}).code;
function mount(response){
  const calls=[];let expire;
  const anchor={remove:()=>calls.push('remove'),click:()=>calls.push('click')};
  const context=vm.createContext({fetch:async(path,options)=>{calls.push({path,options});return typeof response==='function'?response(options):response;},AbortController,Event,Error,JSON,URL:{createObjectURL:blob=>{calls.push({blob});return'blob:test';},revokeObjectURL:()=>calls.push('revoke')},document:{body:{appendChild:a=>calls.push({append:a})},createElement:()=>anchor},window:{setTimeout:callback=>{expire=callback;return 1;},clearTimeout:()=>calls.push('clear'),dispatchEvent:event=>calls.push(event.type)}});
  vm.runInContext(code,context);vm.runInContext("setCsrf('csrf')",context);
  return{calls,anchor,run:()=>context.downloadFile('/production/download',{id:'p'},{filename:'商品交付包.zip'}),expire:()=>expire()};
}
test('binary download never decodes base64 or JSON and attaches anchor before clicking',async()=>{
  const blob={size:50_000_000},ui=mount({ok:true,blob:async()=>blob,json:()=>{throw new Error('must not parse successful download as JSON');}});
  await ui.run();assert.equal(ui.calls[0].path,'/api/production/download');
  assert.equal(ui.calls[0].options.headers['X-CSRF-Token'],'csrf');
  assert.equal(ui.anchor.download,'商品交付包.zip');assert.equal(ui.anchor.href,'blob:test');
  assert.ok(ui.calls.findIndex(x=>x.append)<ui.calls.indexOf('click'));assert.ok(ui.calls.includes('remove'));
});
test('download failures and expired sessions do not silently initiate an empty file',async()=>{
  const ui=mount({ok:false,status:401,json:async()=>({error:'请先登录'})});
  await assert.rejects(ui.run(),/请先登录/);assert.ok(ui.calls.includes('session-expired'));assert.ok(!ui.calls.includes('click'));
  const empty=mount({ok:true,blob:async()=>({size:0})});await assert.rejects(empty.run(),/文件为空/);
});
test('slow downloads time out with an actionable error and release the timer',async()=>{
  const ui=mount(options=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('AbortError')))));
  const pending=ui.run();ui.expire();await assert.rejects(pending,/打包超时/);
  assert.ok(ui.calls.includes('clear'));assert.ok(!ui.calls.includes('click'));
});
