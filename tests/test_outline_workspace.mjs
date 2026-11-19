import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';

const source=readFileSync(new URL('../frontend/src/OutlineWorkspace.tsx',import.meta.url),'utf8');
const compiled=transformSync('OutlineWorkspace.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');
function mount({count=30,disabled=false}={}){
  const states=[],calls=[];let cursor=0;
  const project={brief:{title:'家长会',audience:'班主任',grade:'一年级',subject:'班级管理',scenario:'家长会',page_count:count,reference_text:''},pages:Array.from({length:count},(_,i)=>({number:i+1,title:'标题'+(i+1),body:'内容'+(i+1)}))};
  let importText='';
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useState:initial=>{const index=cursor++;if(!(index in states))states[index]=initial;return[states[index],value=>states[index]=typeof value==='function'?value(states[index]):value];},
    useRef:()=>({current:null}),useEffect:()=>{},
    ArrowRight:'icon',ChevronLeft:'icon',ChevronRight:'icon',Download:'icon',FileText:'icon',Layers:'icon',Sparkles:'icon',Upload:'icon'});
  vm.runInContext(compiled,context);
  const render=()=>{cursor=0;return context.OutlineWorkspace({project,disabled,importText,onImportText:value=>importText=value,
    onBrief:brief=>{project.brief=brief;},onEdit:(index,key,value)=>{project.pages[index][key]=value;},
    onReference:file=>calls.push(['reference',file]),onImportFile:file=>calls.push(['file',file]),onImport:()=>calls.push(['import',importText]),
    onTemplate:()=>calls.push(['template']),onGenerate:()=>calls.push(['generate']),onConfirm:()=>calls.push(['confirm'])});};
  return {render,calls,project,nodes:()=>walk(render()),button:label=>walk(render()).find(node=>node.type==='button'&&(node.props['aria-label']===label||text(node)===label))};
}

test('thirty-page outlines render one editor, bounded directory, and persistent confirm action',()=>{
  const ui=mount(),nodes=ui.nodes();
  assert.equal(nodes.filter(n=>n.type==='textarea'&&/^第\d+页文字$/.test(n.props['aria-label']||'')).length,1);
  assert.equal(nodes.filter(n=>n.type==='button'&&n.props['aria-label']?.startsWith('第')).length,30);
  assert.ok(ui.button('上一页页纲').props.disabled);
  ui.button('第30页：标题30').props.onClick();
  assert.ok(ui.button('下一页页纲').props.disabled);
  let editor=ui.nodes().find(n=>n.props['aria-label']==='第30页文字');
  editor.props.onChange({target:{value:'第三十页修改'}});
  ui.button('上一页页纲').props.onClick();ui.button('下一页页纲').props.onClick();
  editor=ui.nodes().find(n=>n.props['aria-label']==='第30页文字');
  assert.equal(editor.props.value,'第三十页修改');
  ui.button('确认页纲，下一步').props.onClick();assert.deepEqual(ui.calls,[['confirm']]);
  const css=readFileSync(new URL('../frontend/src/outline-workspace.css',import.meta.url),'utf8');
  assert.match(css,/\.cp-outline-editor\{[^}]*height:460px/);
  assert.match(css,/\.cp-outline-directory\{[^}]*overflow:auto/);
  assert.match(css,/\.cp-outline-workspace\{[^}]*align-items:stretch/);
  assert.match(css,/\.cp-outline-editor-inner\{position:absolute;inset:0/,'long directories must not inflate the card');
  assert.match(css,/\.cp-outline-review-footer\{[^}]*margin:0;[^}]*max-width:none/,'nested footers must not inherit the site-wide automatic margins');
});

test('reference upload and paste share one field; imports are a separate mode with no generation calls',()=>{
  const ui=mount();
  assert.equal(ui.nodes().filter(n=>n.type==='textarea'&&n.props.id==='outline-reference').length,1);
  let uploads=ui.nodes().filter(n=>n.type==='input'&&n.props.type==='file');assert.equal(uploads.length,1);
  const file={name:'教材.pdf'};uploads[0].props.onChange({target:{files:[file],value:'test'}});
  assert.deepEqual(ui.calls,[['reference',file]]);
  ui.nodes().find(n=>n.props.id==='outline-reference').props.onChange({target:{value:'新要求'}});
  assert.equal(ui.project.brief.reference_text,'新要求');
  ui.button('导入页纲').props.onClick();
  assert.equal(ui.nodes().filter(n=>n.props.id==='outline-reference').length,0);
  assert.equal(ui.nodes().filter(n=>n.type==='input'&&n.props.type==='number').length,0);
  const markdown=ui.nodes().find(n=>n.props['aria-label']==='粘贴 Markdown 页纲');
  markdown.props.onChange({target:{value:'# 第1页｜开场\n开场内容'}});
  ui.button('格式模板').props.onClick();
  ui.nodes().find(n=>n.type==='input'&&n.props.type==='file').props.onChange({target:{files:[{name:'页纲.md'}],value:'test'}});
  ui.nodes().find(n=>n.type==='button'&&n.props.className==='cp-primary'&&text(n)==='导入页纲').props.onClick();
  assert.ok(ui.calls.some(call=>call[0]==='import'));
  assert.equal(ui.calls.some(call=>call[0]==='generate'),false);
  ui.button('AI 生成').props.onClick();
  assert.equal(ui.nodes().find(n=>n.props.id==='outline-reference').props.value,'新要求');
});

test('empty, incomplete and locked outlines cannot be confirmed; navigation stays available when locked',()=>{
  assert.equal(mount({count:0}).button('确认页纲，下一步').props.disabled,true);
  const incomplete=mount();incomplete.project.pages[29].body='';
  assert.equal(incomplete.button('确认页纲，下一步').props.disabled,true);
  const locked=mount({disabled:true});
  assert.equal(locked.button('确认页纲，下一步').props.disabled,true);
  assert.equal(locked.button('重新生成页纲').props.disabled,true);
  locked.button('下一页页纲').props.onClick();
  assert.equal(locked.nodes().find(n=>n.props['aria-label']==='第2页文字').props.disabled,true);
  const production=readFileSync(new URL('../frontend/src/ProductProduction.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(production,/cp-reference-bar|读取参考内容|cp-outline-list|已有页纲？直接导入/);
  assert.match(production,/<OutlineWorkspace key=\{p.id\}/);
});
