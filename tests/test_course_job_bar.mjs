import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';

const source=readFileSync(new URL('../frontend/src/CourseJobBar.tsx',import.meta.url),'utf8');
const compiled=transformSync(
  'CourseJobBar.tsx',
  source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),
  {jsx:{runtime:'classic'}},
).code;
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');

function render(status){
  const calls=[];
  const project={
    job:{
      id:'job-1',
      kind:'pages',
      status,
      message:'正在生成页面',
      data:{model:'Image 2.5',done:[0,1],tasks:{}},
    },
  };
  const context=vm.createContext({
    React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    LoaderCircle:'LoaderCircle',
    promptAction:async()=> 'provider-task-1',
  });
  vm.runInContext(compiled,context);
  const tree=context.CourseJobBar({
    project,
    disabled:false,
    action:async(path,data)=>{calls.push({path,data});},
  });
  const nodes=walk(tree);
  return {
    tree,
    calls,
    status:nodes.find(node=>node.props?.role==='status'),
    button:label=>nodes.find(node=>node.type==='button'&&text(node)===label),
  };
}

test('done jobs do not render a job bar',()=>{
  assert.equal(render('done').tree,null);
});

test('running jobs show progress and a stop button',async()=>{
  const app=render('running');
  assert.ok(app.status);
  assert.match(text(app.status),/正在生成页面/);
  assert.match(text(app.status),/已完成 2 张/);
  assert.doesNotMatch(text(app.status),/制作进度会自动保存/);
  assert.doesNotMatch(text(app.status),/服务器|Image 2\.5|模型/);
  const stop=app.button('停止后续生成');
  assert.ok(stop);
  stop.props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(app.calls.map(call=>[call.path,call.data.job_id]),[['cancel','job-1']]);
});

test('unknown jobs use the in-app task prompt and resume the existing task',async()=>{
  const app=render('unknown');
  const fill=app.button('填写原任务编号');
  assert.ok(fill);
  fill.props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(app.calls)),[{path:'resume',data:{job_id:'job-1',task_id:'provider-task-1'}}]);
});

test('paused jobs show resume and stop buttons',async()=>{
  const app=render('paused');
  assert.ok(app.status);
  const resume=app.button('继续原任务');
  const stop=app.button('保存当前任务后停止');
  assert.ok(resume);
  assert.ok(stop);
  resume.props.onClick();
  stop.props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(app.calls.map(call=>[call.path,call.data.job_id]),[
    ['resume','job-1'],
    ['cancel','job-1'],
  ]);
});
