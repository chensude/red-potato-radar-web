import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
import * as helpers from '../frontend/src/discoveryWorkspaceHelpers.ts';

// Exercise the real component submission handlers and navigation hook without browser/API calls.
const source=readFileSync(new URL('../frontend/src/DiscoveryWorkspace.tsx',import.meta.url),'utf8');
const guardSource=readFileSync(new URL('../frontend/src/usePublishingGuard.ts',import.meta.url),'utf8');
const stripImports=value=>value.replace(/^import .*;\r?\n/gm,'').replace(/export default /g,'').replace(/export function /g,'function ');
const compiled=transformSync('navigation-fixture.tsx',stripImports(guardSource)+'\n'+stripImports(source),{jsx:{runtime:'classic'}}).code;
const deferred=()=>{let resolve;const promise=new Promise(value=>{resolve=value;});return{promise,resolve};};
const children=node=>Array.isArray(node)?node.flatMap(children):node&&typeof node==='object'?[node,...children(node.props?.children)]:[];
const textOf=node=>Array.isArray(node)?node.map(textOf).join(''):node&&typeof node==='object'?textOf(node.props?.children):typeof node==='string'?node:'';

function mount(){
  let cursor=0,pending=true,tree,unmounted=false;const slots=[],effects=[],requests=[],navigations=[];
  const created=deferred(),submitted=deferred(),window=new EventTarget();
  window.confirm=()=>true;window.setTimeout=()=>1;window.clearTimeout=()=>{};
  const canNavigate=()=>window.dispatchEvent(new Event('radar-before-navigate',{cancelable:true}));
  const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],value=>{const next=typeof value==='function'?value(slots[index]):value;if(!Object.is(next,slots[index])){slots[index]=next;pending=true;}}];};
  const useRef=initial=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];};
  const useEffect=(run,deps)=>{const index=cursor++,old=slots[index];if(!old||!deps||deps.some((value,i)=>!Object.is(value,old.deps?.[i])))effects.push(()=>{old?.cleanup?.();slots[index]={deps,cleanup:run()};});};
  const useMemo=(run,deps)=>{const index=cursor++,old=slots[index];if(!old||deps.some((value,i)=>!Object.is(value,old.deps[i])))slots[index]={deps,value:run()};return slots[index].value;};
  const icons=Object.fromEntries(source.match(/import \{ (.+) \} from 'lucide-react'/)[1].split(',').map(name=>[name.trim(),name.trim()]));
  const context=vm.createContext({...helpers,...icons,window,Event,console,useState,useRef,useEffect,useMemo,
    React:{createElement:(type,props,...nodes)=>({type,props:{...props,children:nodes}}),Fragment:'fragment'},Modal:'dialog',
    api:(path,body)=>{requests.push({path,body});if(path==='/opportunities/create')return created.promise;if(path==='/opportunities/research')return submitted.promise;return Promise.resolve(path.includes('jobs')?{jobs:[]}:{opportunities:[]});},
    dateTime:value=>value,money:value=>value,num:value=>value,
  });
  vm.runInContext(compiled,context);
  const props={initialKeyword:'家长会 PPT',admin:true,notify:()=>{},report:()=>{},onOpenResearch:id=>navigations.push({id,allowed:canNavigate()}),onCreateNote:()=>{},onFindProducts:()=>{},onMonitor:()=>{}};
  function render(){if(unmounted)return;let loops=0;while(pending){assert.ok(++loops<30,'render should settle');pending=false;cursor=0;tree=context.DiscoveryWorkspace(props);const run=effects.splice(0);for(const effect of run)effect();}}
  async function settle(){for(let i=0;i<12;i++){await Promise.resolve();render();}}
  async function confirm(){await settle();children(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});render();children(tree).find(node=>node.type==='button'&&textOf(node)==='确认研究').props.onClick();await settle();}
  render();
  return{created,submitted,requests,navigations,canNavigate,confirm,settle,window,unmount(){unmounted=true;for(const slot of slots)slot?.cleanup?.();}};
}

test('submission blocks navigation and unload, then allows the persisted background job to leave',async()=>{
  const app=mount();await app.confirm();
  assert.equal(app.canNavigate(),false);
  assert.equal(app.window.dispatchEvent(new Event('beforeunload',{cancelable:true})),false);
  app.created.resolve({opportunity:{id:'a'.repeat(24)}});await app.settle();
  assert.equal(app.requests.filter(request=>request.path==='/opportunities/research').length,1);
  assert.equal(app.canNavigate(),false);
  app.submitted.resolve({id:'job',status:'queued',message:'queued',opportunity_id:'a'.repeat(24),requests:0});await app.settle();
  assert.deepEqual(app.navigations,[{id:'a'.repeat(24),allowed:true}]);
  assert.equal(app.canNavigate(),true,'background job must not lock the whole workspace');
  app.unmount();
});

test('forced unmount after create does not submit a new paid research request',async()=>{
  const app=mount();await app.confirm();app.unmount();
  app.created.resolve({opportunity:{id:'b'.repeat(24)}});await app.settle();
  assert.equal(app.requests.filter(request=>request.path==='/opportunities/research').length,0);
  assert.equal(app.navigations.length,0);
});
