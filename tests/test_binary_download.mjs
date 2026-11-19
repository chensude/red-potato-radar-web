import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
const source=readFileSync(new URL('../frontend/src/api.ts',import.meta.url),'utf8').replace(/export /g,'');
const code=transformSync('api.ts',source,{}).code;
function mount(response){
  const calls=[],progress=[],timeouts=[];let expire;
  const anchor={remove:()=>calls.push('remove'),click:()=>calls.push('click')};
  const context=vm.createContext({fetch:async(path,options)=>{calls.push({path,options});return typeof response==='function'?response(options):response;},Blob,AbortController,Event,Error,JSON,URL:{createObjectURL:blob=>{calls.push({blob});return'blob:test';},revokeObjectURL:()=>calls.push('revoke')},document:{body:{appendChild:a=>calls.push({append:a})},createElement:()=>anchor},window:{setTimeout:(callback,ms)=>{timeouts.push(ms);expire=callback;return 1;},clearTimeout:()=>calls.push('clear'),dispatchEvent:event=>calls.push(event.type)}});
  vm.runInContext(code,context);vm.runInContext("setCsrf('csrf')",context);
  return{calls,anchor,progress,timeouts,run:()=>context.downloadFile('/production/download',{id:'p'},{filename:'商品交付包.zip',onProgress:value=>progress.push(value)}),expire:()=>expire()};
}
test('binary download never decodes base64 or JSON and attaches anchor before clicking',async()=>{
  const blob={size:50_000_000},ui=mount({ok:true,blob:async()=>blob,json:()=>{throw new Error('must not parse successful download as JSON');}});
  await ui.run();assert.equal(ui.calls[0].path,'/api/production/download');
  assert.equal(ui.timeouts[0],300_000,'large downloads allow up to five minutes');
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
  const pending=ui.run();ui.expire();await assert.rejects(pending,/下载超时/);
  assert.ok(ui.calls.includes('clear'));assert.ok(!ui.calls.includes('click'));
});
test('streamed download reports actual received bytes and only completes after handoff',async()=>{
  const headers=new Headers({'Content-Length':'6','Content-Type':'application/zip'});
  const body=new ReadableStream({start(controller){controller.enqueue(new Uint8Array([1,2]));controller.enqueue(new Uint8Array([3,4,5,6]));controller.close();}});
  const ui=mount({ok:true,headers,body});await ui.run();
  assert.equal(ui.progress[0].phase,'packing');
  assert.ok(ui.progress.some(p=>p.phase==='receiving'&&p.loaded===2&&p.total===6));
  assert.ok(ui.progress.some(p=>p.phase==='receiving'&&p.loaded===6&&p.total===6));
  assert.equal(ui.progress.at(-1).phase,'complete');
  assert.equal(ui.calls.find(c=>c.blob).blob.size,6);assert.equal(body.locked,false);
});
test('missing or compressed content lengths do not present misleading percentages',async()=>{
  for(const headers of [new Headers(),new Headers({'Content-Length':'2','Content-Encoding':'gzip'})]){
    const body=new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2,3,4]));c.close();}});
    const ui=mount({ok:true,headers,body});await ui.run();
    assert.ok(ui.progress.filter(p=>p.phase==='receiving').every(p=>p.total===undefined));
    assert.equal(ui.progress.at(-1).loaded,4);
  }
});
test('interrupted streams report failure, release the reader, and never claim completion',async()=>{
  const body=new ReadableStream({start(c){c.error(new Error('连接中断'));}});
  const ui=mount({ok:true,headers:new Headers(),body});await assert.rejects(ui.run(),/连接中断/);
  assert.equal(ui.progress.at(-1).phase,'error');assert.equal(body.locked,false);
  assert.ok(!ui.calls.includes('click'));assert.ok(!ui.progress.some(p=>p.phase==='complete'));
});
