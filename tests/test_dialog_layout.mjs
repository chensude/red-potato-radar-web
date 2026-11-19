import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';

const root=new URL('../frontend/src/',import.meta.url);
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');
function mount(message,options={},prompt=false){
  const source=readFileSync(new URL('ConfirmDialog.tsx',root),'utf8');
  const code=transformSync('ConfirmDialog.tsx',source.replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,''),{jsx:{runtime:'classic'}}).code;
  const states=[];let cursor=0;
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useState:initial=>{const slot=cursor++;if(!(slot in states))states[slot]=typeof initial==='function'?initial():initial;return[states[slot],value=>states[slot]=typeof value==='function'?value(states[slot]):value];},
    useEffect:()=>{},useId:()=> 'dialog-message',Modal:'Modal',CircleHelp:'help-icon',KeyRound:'key-icon',TriangleAlert:'warning-icon',Trash2:'danger-icon'});
  vm.runInContext(code,context);
  const result=context[prompt?'promptAction':'confirmAction'](message,options);
  const render=()=>{cursor=0;return context.ConfirmDialogHost();};
  return {render,result,nodes:()=>walk(render()),button:label=>walk(render()).find(node=>node.type==='button'&&text(node)===label)};
}

test('shared confirmation puts its icon and message in one row, with actions outside it',async()=>{
  const ui=mount('请先确认已检查所有页面文字、事实与画面。',{title:'下载商品交付包？',confirmLabel:'确认并下载'});
  const modal=ui.render(),summary=ui.nodes().find(node=>node.props.className==='app-confirm-summary');
  const children=summary.props.children.filter(Boolean);
  assert.equal(children.length,2);
  assert.equal(children[0].props.className,'app-confirm-icon');
  assert.equal(children[0].props['aria-hidden'],'true');
  assert.equal(children[1].props.className,'app-confirm-message');
  assert.equal(children[1].props.id,modal.props.describedBy);
  assert.equal(walk(summary).some(node=>node.props.className==='app-confirm-actions'),false);
  assert.equal(ui.button('取消').props['data-autofocus'],true);
  ui.button('取消').props.onClick();assert.equal(await ui.result,false);
});

test('warning and destructive dialogs preserve long messages and resolve only explicit confirmation',async()=>{
  for(const [tone,icon] of [['warning','warning-icon'],['danger','danger-icon']]){
    const message='多行提醒\n'+'很长的商品名称'.repeat(30);
    const ui=mount(message,{tone,confirmLabel:'继续'});
    assert.equal(ui.render().props.alert,true);
    assert.ok(ui.nodes().some(node=>node.type===icon));
    assert.equal(text(ui.nodes().find(node=>node.props.className==='app-confirm-message')),message);
    ui.button('继续').props.onClick();assert.equal(await ui.result,true);
  }
});

test('prompt dialogs share the aligned summary and retain required input and Enter submission',async()=>{
  const ui=mount('填写已有任务编号。',{required:true,confirmLabel:'查询任务'},true);
  assert.ok(ui.nodes().some(node=>node.props.className==='app-confirm-summary'));
  assert.equal(ui.button('查询任务').props.disabled,true);
  const input=ui.nodes().find(node=>node.type==='input');
  input.props.onChange({target:{value:' task-123 '}});
  assert.equal(ui.button('查询任务').props.disabled,false);
  let prevented=false;
  ui.nodes().find(node=>node.type==='input').props.onKeyDown({key:'Enter',preventDefault:()=>prevented=true});
  assert.equal(prevented,true);assert.equal(await ui.result,'task-123');
});

test('all shared modals have a stable scope for heading and close button alignment',()=>{
  const source=readFileSync(new URL('components.tsx',root),'utf8');
  const modal=source.slice(source.indexOf('export function Modal('),source.indexOf('export function Badge(')).replace('export ','');
  const code=transformSync('Modal.tsx',modal,{jsx:{runtime:'classic'}}).code;
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},useRef:()=>({current:null}),useId:()=> 'title-id',useEffect:()=>{},X:'close-icon'});
  vm.runInContext(code,context);
  for(const compact of [false,true]){
    const tree=context.Modal({title:'很长的弹框标题'.repeat(8),close:()=>{},compact});
    assert.ok(tree.props.className.split(' ').includes('app-modal'));
    assert.equal(tree.props.className.includes('daily-editor-modal'),compact);
    const heading=walk(tree).find(node=>node.type==='h2'),close=walk(tree).find(node=>node.type==='button');
    assert.equal(heading.props.id,tree.props['aria-labelledby']);
    assert.equal(close.props['aria-label'],'关闭');
    assert.equal(walk(close).some(node=>node.type==='close-icon'),true);
  }
});

test('dialog layout handles wrapping and keeps mobile action buttons on one aligned row',()=>{
  const css=readFileSync(new URL('confirm-dialog.css',root),'utf8');
  assert.match(css,/\.app-confirm-summary\{display:grid;grid-template-columns:var\(--confirm-icon-size\) minmax\(0,1fr\)/);
  assert.match(css,/\.app-confirm-message\{[^}]*overflow-wrap:anywhere/);
  assert.match(css,/dialog\.app-modal>\.modal-head>\.icon-button\{[^}]*align-items:center;justify-content:center/);
  assert.doesNotMatch(css,/\.app-confirm-actions\{flex-direction:column/);
  const discovery=readFileSync(new URL('DiscoveryWorkspace.tsx',root),'utf8');
  assert.match(discovery,/className="dw-confirm-summary"/);
});
