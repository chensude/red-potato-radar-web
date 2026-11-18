import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';

const source=readFileSync(new URL('../frontend/src/PageDesigns.tsx',import.meta.url),'utf8');
const compiled=transformSync('PageDesigns.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');
function mount(project,extra={}){
  let state={},tree;const calls=[];
  const props={project,disabled:false,onGenerate:()=>calls.push('generate'),onContinue:()=>calls.push('continue'),onPrerequisite:i=>calls.push(i),onEdit:(...args)=>calls.push(args),onAdjust:async(...args)=>{calls.push(args);return true;},...extra};
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}}),Fragment:'fragment'},useState:()=>[state,value=>{state=typeof value==='function'?value(state):value;}],imageUrl:id=>'/api/production/assets/'+id,ArrowRight:'ArrowRight',Check:'Check',Layers:'Layers',Sparkles:'Sparkles'});
  vm.runInContext(compiled,context);
  const render=()=>tree=context.PageDesigns(props);render();
  return {nodes:()=>walk(tree),button:label=>walk(tree).find(n=>n.type==='button'&&text(n).includes(label)),calls,render};
}
const project={pages:[{number:1,title:'第一次家长会',body:'同心陪伴',scene:'',composition:''}],outline_confirmed:true,master_confirmed:true,master_id:'master',job:null};

test('empty designs show one AI action, no blank professional inputs or fake slide previews',()=>{
  const app=mount(project);
  assert.equal(app.nodes().filter(n=>n.type==='textarea').length,0);
  assert.equal(app.nodes().filter(n=>n.type==='img').length,1);
  assert.equal(app.calls.length,0); // Rendering never triggers a provider call.
  app.button('AI 生成整套设计').props.onClick();assert.deepEqual(app.calls,['generate']);
  assert.equal(app.button('去做样张'),undefined);
});
test('complete designs collapse technical fields and let users proceed without typing',()=>{
  const app=mount({...project,pages:[{...project.pages[0],scene:'温暖校园',composition:'左侧文字'}]});
  const details=app.nodes().filter(n=>n.type==='details');
  assert.equal(details.length,2);assert.ok(details.every(n=>!n.props.open));
  assert.equal(app.button('方案满意').props.disabled,false);
  app.button('方案满意').props.onClick();assert.deepEqual(app.calls,['continue']);
});
test('one sentence adjustment is submitted for the selected page only',async()=>{
  const app=mount({...project,pages:[{...project.pages[0],scene:'温暖校园',composition:'左侧文字'}]});
  app.nodes().find(n=>n.props?.['aria-label']==='第1页调整要求').props.onChange({target:{value:'人物小一点'}});app.render();
  await app.button('让 AI 调整').props.onClick();app.render();
  assert.deepEqual(app.calls,[[0,'人物小一点']]);
  assert.equal(app.nodes().find(n=>n.props?.['aria-label']==='第1页调整要求').props.value,'');
});
test('failed adjustments retain the request so users can retry',async()=>{
  const app=mount({...project,pages:[{...project.pages[0],scene:'校园',composition:'留白'}]},{onAdjust:async()=>false});
  app.nodes().find(n=>n.props?.['aria-label']==='第1页调整要求').props.onChange({target:{value:'减少装饰'}});app.render();
  await app.button('让 AI 调整').props.onClick();app.render();
  assert.equal(app.nodes().find(n=>n.props?.['aria-label']==='第1页调整要求').props.value,'减少装饰');
});
test('unconfirmed prerequisites, partial designs and locked projects cannot proceed',()=>{
  const missing=mount({...project,master_confirmed:false});assert.equal(missing.button('AI 生成'),undefined);missing.button('去确认主画面').props.onClick();assert.deepEqual(missing.calls,[1]);
  const partial=mount({...project,pages:[{...project.pages[0],scene:'场景',composition:''}]});assert.equal(partial.button('方案满意'),undefined);
  const locked=mount({...project,pages:[{...project.pages[0],scene:'场景',composition:'留白'}]},{disabled:true});assert.ok(locked.nodes().filter(n=>n.type==='button').every(n=>n.props.disabled));
});
