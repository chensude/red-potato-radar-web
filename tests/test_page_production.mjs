import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
const source=readFileSync(new URL('../frontend/src/PageProduction.tsx',import.meta.url),'utf8');
const code=transformSync('PageProduction.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
const walk=n=>Array.isArray(n)?n.flatMap(walk):n&&typeof n==='object'?[n,...walk(n.props?.children)]:[];
const text=n=>Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props.children):String(n??'');
function mount({images=true,disabled=false,designed=true,confirmed=true,count=30,pdfBusy=false}={}){
  const slots=[],calls=[];let cursor=0;
  const p={outline_confirmed:confirmed,master_confirmed:true,pages:Array.from({length:count},(_,i)=>({number:i+1,title:'页面'+(i+1),body:'完整文字',scene:designed?'课堂':'',composition:designed?'左文右图':'',image_id:images?'page'+(i+1):undefined}))};
  const context=vm.createContext({React:{createElement:(type,props,...children)=>type==='CourseThumbnail'?
    {type:'img',props:{src:'/asset/'+props.id+'?w=320',alt:props.alt}}:({type,props:{...props,children}}),Fragment:'fragment'},
    CourseThumbnail:'CourseThumbnail',useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],v=>slots[i]=typeof v==='function'?v(slots[i]):v];},ArrowRight:'icon',Download:'icon',ChevronDown:'icon',SlidersHorizontal:'icon',Layers:'icon',Sparkles:'icon',imageUrl:(id,w)=>'/asset/'+id+(w?'?w='+w:'')});
  vm.runInContext(code,context);
  const nodes=()=>{cursor=0;return walk(context.PageProduction({project:p,disabled,pdfBusy,onDownloadPdf:()=>calls.push(['pdf']),onSample:i=>calls.push(['sample',i]),onBatch:()=>calls.push(['batch']),onContinue:()=>calls.push(['continue']),onPreview:url=>calls.push(['preview',url]),onGenerate:()=>calls.push(['design']),onPrerequisite:i=>calls.push(['step',i]),onEdit:(...args)=>calls.push(['edit',...args]),onAdjust:async(...args)=>{calls.push(['adjust',...args]);return true;}}));};
  return{p,calls,nodes,button:label=>nodes().find(n=>n.type==='button'&&(n.props['aria-label']===label||text(n)===label))};
}
test('thirty pages render ten thumbnails and one 960px preview, original only on zoom',()=>{
  const ui=mount(),images=ui.nodes().filter(n=>n.type==='img');
  assert.equal(images.length,11);assert.ok(images.every(n=>n.props.src.includes('?w=')));
  assert.equal(images.at(-1).props.src,'/asset/page1?w=960');assert.deepEqual(ui.calls,[]);
  ui.button('放大当前页面').props.onClick();assert.deepEqual(ui.calls,[['preview','/asset/page1']]);
  ui.button('下一组页面').props.onClick();
  assert.equal(ui.nodes().filter(n=>n.type==='img').at(-1).props.src,'/asset/page11?w=960');
  ui.button('重做本页').props.onClick();assert.deepEqual(ui.calls.at(-1),['sample',10]);
  ui.button('下一组页面').props.onClick();
  assert.equal(ui.button('下一组页面').props.disabled,true);
  assert.equal(ui.nodes().filter(n=>n.type==='img').length,11);
});
test('the finished artwork footer offers direct PDF and the separate delivery step',()=>{
  const ui=mount();
  ui.button('导出 PDF').props.onClick();
  assert.deepEqual(ui.calls,[['pdf']]);
  assert.ok(ui.button('准备交付'));
  assert.equal(mount({images:false}).button('导出 PDF'),undefined);
  assert.equal(mount({pdfBusy:true}).button('正在导出 PDF…').props.disabled,true);
});
test('all page controls live in one advanced disclosure with no nested folds',async()=>{
  const ui=mount(),folds=ui.nodes().filter(n=>n.type==='details');
  assert.equal(folds.length,1);assert.equal(text(folds[0].props.children[0]),'高级设置');
  assert.ok(text(folds[0]).includes('本页文字'));assert.ok(text(folds[0]).includes('排版与文字位置'));
  ui.button('下一组页面').props.onClick();
  const scene=ui.nodes().find(n=>n.type==='textarea'&&n.props.value==='课堂');
  scene.props.onChange({target:{value:'新场景'}});assert.deepEqual(ui.calls.at(-1),['edit',10,'scene','新场景']);
  ui.nodes().find(n=>n.type==='textarea'&&n.props.placeholder).props.onChange({target:{value:'减少装饰'}});
  await ui.button('调整设计').props.onClick();assert.deepEqual(ui.calls.at(-1),['adjust',10,'减少装饰']);
  assert.equal(ui.nodes().find(n=>n.type==='textarea'&&n.props.placeholder).props.value,'');
});
test('sample and explicit design are required before batch, no automatic provider calls',()=>{
  const ui=mount({images:false});
  assert.equal(ui.button('样张满意，制作剩余 30 页').props.disabled,true);
  ui.button('生成本页样张').props.onClick();assert.deepEqual(ui.calls,[['sample',0]]);
  ui.p.pages[0].image_id='sample';
  assert.equal(ui.button('样张满意，制作剩余 29 页').props.disabled,false);
  ui.button('样张满意，制作剩余 29 页').props.onClick();assert.deepEqual(ui.calls.at(-1),['batch']);
  const noDesign=mount({images:false,designed:false});
  assert.equal(noDesign.button('生成本页样张'),undefined);assert.deepEqual(noDesign.calls,[]);
  noDesign.button('准备整套设计').props.onClick();assert.deepEqual(noDesign.calls,[['design']]);
});
test('APIMart sample is the only image-generation path visible on the page',()=>{
  const ui=mount({images:false});ui.p.production_template='class_meeting';
  const nodes=ui.nodes(),preview=nodes.find(node=>node.props.className==='cp-page-result-empty');
  assert.ok(text(preview).includes('生成本页样张'));
  assert.equal(walk(preview).find(node=>node.type==='button').props.className,'cp-primary');
  assert.ok(!text(nodes[0]).includes('下载逐页生图提示词'));
  assert.ok(!text(nodes[0]).includes('ChatGPT'));
  ui.p.job={kind:'sample',status:'running',data:{index:0}};
  assert.ok(ui.nodes().some(node=>node.props.role==='status'&&text(node).includes('正在生成本页样张')));
  assert.equal(ui.button('生成本页样张'),undefined);
});
test('locked workspace disables generation and incomplete prerequisites return to outline',()=>{
  const locked=mount({disabled:true});assert.equal(locked.button('重做本页').props.disabled,true);
  const incomplete=mount({confirmed:false});assert.equal(incomplete.nodes().filter(n=>n.type==='img').length,0);
  incomplete.button('返回完善').props.onClick();assert.deepEqual(incomplete.calls,[['step',0]]);
});
test('fifteen-page last group keeps all five remaining pages and preview actions',()=>{
  const ui=mount({count:15});ui.button('下一组页面').props.onClick();
  assert.equal(ui.nodes().filter(n=>n.type==='img').length,6);
  assert.equal(ui.button('下一组页面').props.disabled,true);
  ui.button('重做本页').props.onClick();assert.deepEqual(ui.calls.at(-1),['sample',10]);
  ui.button('上一组页面').props.onClick();
  assert.equal(ui.nodes().filter(n=>n.type==='img').length,11);
});
test('page browser stretches with preview; only its directory scrolls, with normal flow on mobile',()=>{
  const css=readFileSync(new URL('../frontend/src/page-production.css',import.meta.url),'utf8');
  assert.match(css,/\.cp-page-workspace\{[^}]*align-items:stretch/);
  assert.match(css,/\.cp-page-workspace>\.cp-panel\{padding:var\(--cp-page-inset\)/);
  assert.match(css,/\.cp-page-browser-scroll\{position:relative;flex:1;min-height:0/);
  assert.match(css,/\.cp-page-browser-list\{position:absolute;inset:0;[^}]*overflow:auto/);
  assert.match(css,/@media\(max-width:800px\)[\s\S]*\.cp-page-browser-list\{position:static/);
});
