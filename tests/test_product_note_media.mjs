import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
import {canExportNote,noteMedia,noteModes} from '../frontend/src/productNoteHelpers.ts';
const source=readFileSync(new URL('../frontend/src/ProductNotes.tsx',import.meta.url),'utf8');
const compiled=transformSync('ProductNotes.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');
const p={id:'p',version:3,brief:{title:'家长会',grade:'一年级',subject:'家校沟通'},keywords:'家长会PPT',outline_confirmed:true,master_confirmed:true,note_images:['legacy'],note_image_pages:[1],note_mode:'classroom',pages:[1,2].map(number=>({number,title:'商品页'+number,image_id:'page'+number})),notes:[0,1,2,3].map(i=>({title:'笔记'+i,body:'正文',tags:['家长会'],page_refs:[i%2+1],search_intent:'意图'+(i+1),issues:[],images:['own'+i],image_pages:[i%2+1],image_mode:['classroom','laptop','collage','direct'][i]})),job:null};
function mount(project=p,extra={}){
  let cursor=0,pending=true,tree;const slots=[],effects=[],calls=[];
  const s={project,loading:false,dirty:false,busy:false,projects:[],guard:{release(){}},action:async(path,data)=>{calls.push({path,data});return project;},setError(){},...extra};
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],value=>{const next=typeof value==='function'?value(slots[i]):value;if(!Object.is(next,slots[i])){slots[i]=next;pending=true;}}];},
    useRef:initial=>{const i=cursor++;return slots[i]??(slots[i]={current:initial});},
    useEffect:(run,deps)=>{const i=cursor++,old=slots[i];if(!old||deps.some((v,j)=>!Object.is(v,old[j]))){slots[i]=deps;effects.push(run);}},
    useCourse:()=>s,working:()=>false,imageUrl:(id,width)=>'/api/production/assets/'+id+(width?'?w='+width:''),noteMedia,noteModes,canExportNote,
    CourseJobBar:'CourseJobBar',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Check:'Check',Download:'Download',ImagePlus:'ImagePlus',Sparkles:'Sparkles',confirm:()=>true,
    downloadPack:async(project,kind,indexes)=>calls.push({export:indexes}),});
  vm.runInContext(compiled,context);
  function render(){let guard=0;while(pending){assert.ok(++guard<15);pending=false;cursor=0;tree=context.ProductNotes({admin:true,report(){}});for(const run of effects.splice(0))run();}}render();
  return {calls,nodes:()=>walk(tree),button:label=>walk(tree).find(n=>n.type==='button'&&text(n).includes(label)),render,async settle(){await new Promise(setImmediate);render();}};
}
test('own images override legacy shared images, including explicitly missing per-note images',()=>{
  assert.deepEqual(noteMedia(p,p.notes[1]).images,['own1']);
  assert.deepEqual(noteMedia(p,{...p.notes[0],images:[]}).images,[]);
  assert.equal(canExportNote(p,{...p.notes[0],images:[]}),false);
  assert.deepEqual(noteMedia(p,{page_refs:[1]}).images,['legacy']);
});
test('text selectors avoid cover requests; switching loads only the active 480px preview',async()=>{
  const app=mount();
  assert.equal(app.calls.length,0);
  assert.equal(app.nodes().filter(n=>n.type==='img'&&/篇首图$/.test(n.props.alt)).length,0);
  assert.equal(app.nodes().filter(n=>n.props?.role==='tab').length,4);
  app.button('意图2').props.onClick();app.render();
  const preview=app.nodes().find(n=>n.props?.alt==='第2篇展示图1');
  assert.equal(preview.props.id,'own1');assert.equal(preview.props.thumbnailWidth,480);
  assert.equal(preview.props.loading,'eager');assert.equal(preview.props.fetchPriority,'high');
  preview.props.onClick();app.render();
  assert.equal(app.nodes().find(n=>n.type==='img'&&n.props.alt==='展示图片').props.src,'/api/production/assets/own1');
  app.button('应用到第 2 篇').props.onClick();await app.settle();
  assert.equal(app.calls[0].data.note_index,1);assert.equal(app.calls[0].data.mode,'laptop');assert.deepEqual(Array.from(app.calls[0].data.pages),[2]);
});
test('single export sends only current index and batch export leaves index selection to server',async()=>{
  const app=mount();app.button('意图3').props.onClick();app.render();
  app.button('导出本篇').props.onClick();await app.settle();
  assert.deepEqual(Array.from(app.calls[0].export),[2]);
  app.button('全部导出').props.onClick();await app.settle();assert.equal(app.calls[1].export,undefined);
});
test('legacy eight drafts stay visible instead of being silently sliced to four',()=>{
  const app=mount({...p,notes:[...p.notes,...p.notes]});
  assert.equal(app.nodes().filter(n=>n.props?.role==='tab').length,8);
  assert.equal(app.nodes().filter(n=>n.type==='img'&&/篇首图$/.test(n.props.alt)).length,0);
  assert.equal(text(app.button('全部导出')),'全部导出');
});
test('new notes do not need a prebuilt shared image set; regeneration requests four-note job',async()=>{
  const app=mount({...p,notes:[],note_images:[]});assert.equal(app.button('生成4篇图文').props.disabled,false);
  app.button('生成4篇图文').props.onClick();await app.settle();assert.equal(app.calls[0].data.kind,'notes');
});
test('note actions use short labels and course explanations are absent from the work area',async()=>{
  const app=mount();assert.ok(app.button('全部导出'));assert.ok(app.button('导出本篇'));
  assert.equal(app.button('保存并校验'),undefined);
  assert.equal(app.nodes().some(n=>n.props?.className?.includes('cp-course-reference')),false);
  const save=app.nodes().find(n=>n.type==='button'&&text(n)==='保存');save.props.onClick();await app.settle();
  assert.equal(app.calls[0].path,'save');assert.equal(app.calls[0].data.notes.length,4);
  const dirty=mount(p,{dirty:true});assert.equal(dirty.button('保存笔记'),undefined);
  assert.ok(dirty.nodes().some(n=>n.type==='small'&&text(n)==='未保存'));
});
