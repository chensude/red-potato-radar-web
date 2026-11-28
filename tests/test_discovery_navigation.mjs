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

function mount({opportunities=[]}={}){
  let cursor=0,pending=true,tree,unmounted=false;const slots=[],effects=[],requests=[],navigations=[],guards=new Set();
  const created=deferred(),submitted=deferred(),window=new EventTarget();
  window.setTimeout=()=>1;window.clearTimeout=()=>{};
  const registerNavigationGuard=read=>{guards.add(read);return()=>guards.delete(read);};
  const canNavigate=()=>![...guards].some(read=>{const state=read();return state.busy||state.dirty;});
  const useState=initial=>{const index=cursor++;if(!(index in slots))slots[index]=typeof initial==='function'?initial():initial;return[slots[index],value=>{const next=typeof value==='function'?value(slots[index]):value;if(!Object.is(next,slots[index])){slots[index]=next;pending=true;}}];};
  const useRef=initial=>{const index=cursor++;if(!(index in slots))slots[index]={current:initial};return slots[index];};
  const useEffect=(run,deps)=>{const index=cursor++,old=slots[index];if(!old||!deps||deps.some((value,i)=>!Object.is(value,old.deps?.[i])))effects.push(()=>{old?.cleanup?.();slots[index]={deps,cleanup:run()};});};
  const useMemo=(run,deps)=>{const index=cursor++,old=slots[index];if(!old||deps.some((value,i)=>!Object.is(value,old.deps[i])))slots[index]={deps,value:run()};return slots[index].value;};
  const icons=Object.fromEntries(source.match(/import \{ (.+) \} from 'lucide-react'/)[1].split(',').map(name=>[name.trim(),name.trim()]));
  const context=vm.createContext({...helpers,...icons,window,Event,console,useState,useRef,useEffect,useMemo,registerNavigationGuard,
    React:{createElement:(type,props,...nodes)=>({type,props:{...props,children:nodes}}),Fragment:'fragment'},Modal:'dialog',
    lazy:()=> 'CourseCalendar',Suspense:'Suspense',
    api:(path,body)=>{requests.push({path,body});if(path==='/opportunities/create')return created.promise;if(path==='/opportunities/research')return submitted.promise;return Promise.resolve(path.includes('jobs')?{jobs:[]}:{opportunities:opportunities.filter(item=>item.status===path.split('status=')[1])});},
    dateTime:value=>value,money:value=>value,num:value=>value,
  });
  vm.runInContext(compiled,context);
  const props={initialKeyword:'家长会 PPT',admin:true,notify:()=>{},report:()=>{},onOpenResearch:id=>navigations.push({id,allowed:canNavigate()}),onCreateNote:()=>{},onFindProducts:()=>{},onMonitor:()=>{}};
  function render(){if(unmounted)return;let loops=0;while(pending){assert.ok(++loops<30,'render should settle');pending=false;cursor=0;tree=context.DiscoveryWorkspace(props);const run=effects.splice(0);for(const effect of run)effect();}}
  async function settle(){for(let i=0;i<12;i++){await Promise.resolve();render();}}
  async function confirm(){await settle();children(tree).find(node=>node.type==='form').props.onSubmit({preventDefault(){}});render();children(tree).find(node=>node.type==='button'&&textOf(node)==='确认研究').props.onClick();await settle();}
  render();
  return{created,submitted,requests,navigations,canNavigate,confirm,settle,window,nodes:()=>children(tree),button:label=>children(tree).find(node=>node.type==='button'&&textOf(node)===label),render,unmount(){unmounted=true;for(const slot of slots)slot?.cleanup?.();}};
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

const direction=(id,title,status)=>({id,title,status,updated_at:'2026-11-18',source_count:4,evidence_count:12,plan:{},target_audience:'班主任'});
test('discovery has one research entry, a calendar alongside research views, and no duplicate rail',async()=>{
  const app=mount({opportunities:[direction('a','家长会PPT','candidate')]});await app.settle();
  const nodes=app.nodes(),views=nodes.find(n=>n.props?.['aria-label']==='研究视图'),categories=nodes.find(n=>n.props?.['aria-label']==='方向分类');
  assert.equal(nodes.filter(n=>n.type==='form').length,1);
  assert.ok(nodes.indexOf(views)<nodes.indexOf(categories));
  for(const name of ['我的研究','参考方向','课件日历','暂不考虑'])assert.ok(app.button(name));
  assert.equal(app.button('我的研究').props['aria-pressed'],true);
  for(const name of ['发现新方向','市场搜索','课程与经验','场景起点','我的线索'])assert.equal(app.button(name),undefined);
  assert.equal(nodes.some(n=>n.type==='aside'),false);
  app.button('课件日历').props.onClick();app.render();
  const calendar=app.nodes().find(node=>node.type==='CourseCalendar');
  assert.ok(calendar);
  calendar.props.onResearch('圣诞节分享与感谢');app.render();
  assert.ok(app.button('确认研究'));
  assert.ok(app.requests.every(request=>request.body===undefined));
  app.unmount();
});
test('approved-only research remains the default and archive/category switches still filter records',async()=>{
  const app=mount({opportunities:[direction('a','家长会PPT','approved'),direction('b','亲子研学手册','archived')]});await app.settle();
  assert.equal(app.button('我的研究').props['aria-pressed'],true);
  assert.equal(app.nodes().filter(n=>n.type==='article').length,1);
  app.button('暂不考虑').props.onClick();app.render();
  assert.ok(app.nodes().some(n=>n.type==='h3'&&textOf(n)==='亲子研学手册'));
  app.button('教师教育').props.onClick();app.render();assert.equal(app.nodes().filter(n=>n.type==='article').length,0);
  app.button('我的研究').props.onClick();app.render();assert.equal(app.nodes().filter(n=>n.type==='article').length,1);
  assert.ok(app.requests.every(r=>r.body===undefined),'view changes must not collect or call AI');app.unmount();
});
test('reference directions stay labelled as unverified examples and require confirmation to research',async()=>{
  const app=mount();await app.settle();assert.equal(app.button('参考方向').props['aria-pressed'],true);
  assert.ok(app.nodes().some(n=>n.type==='span'&&textOf(n)==='预设示例'));
  app.button('研究这个').props.onClick();app.render();
  assert.ok(app.button('确认研究'));assert.equal(app.requests.some(r=>r.body),false);app.unmount();
});
