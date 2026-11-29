import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
const source=readFileSync(new URL('../frontend/src/ProductProduction.tsx',import.meta.url),'utf8');
const compiled=transformSync('ProductProduction.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ','')
  .replace("await import('./editable-pptx-export')",'({downloadCompletePack:mockDownloadCompletePack})'),{jsx:{runtime:'classic'}}).code;
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');
function mount(p,{failedSave=false,dirty=false,confirmResult=true,copyResult=true,projects=[],admin=true}={}){
  const calls=[],confirmations=[],navigations=[],notifications=[],slots=[];let cursor=0,tree,current=p;
  const confirmAction=async message=>{confirmations.push(message);return confirmResult;};
  const s={project:p,dirty,loading:false,busy:false,projects,setProjects:update=>calls.push({setProjects:typeof update==='function'?update(projects):update}),guard:{release(){}},setError(){},action:async(path,data)=>{calls.push({path,data});if(failedSave&&path==='save')return null;if(path==='copy-style')return {id:'variant',version:1};if(!current)current={...baseProject,id:'created',version:0};current={...current,...data,version:current.version+1};return current;}};
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],v=>slots[i]=typeof v==='function'?v(slots[i]):v];},useEffect:()=>{},useRef:()=>({current:null}),
    useCourse:()=>s,working:()=>false,stage:item=>item.pages.length&&item.master_confirmed&&item.pages.every(page=>page.image_id)?3:0,imageUrl:(id,width)=>'/api/production/assets/'+id+(width?'?w='+width:''),dateTime:()=> '11/18 20:08',
    usePublishingGuard:()=>{},mockDownloadCompletePack:async(project,drafts)=>calls.push({download:{project,drafts}}),downloadCompanion:async(project,kind)=>calls.push({word:{project,kind}}),parseOutlineMarkdown:()=>[],outlineTemplate:'# template',
    api:async(path,data)=>{calls.push({apiPath:path,data});return{};},
    copyText:async value=>{calls.push({copied:value});return copyResult;},
    CourseJobBar:'CourseJobBar',PageProduction:'PageProduction',OutlineWorkspace:'OutlineWorkspace',ProductStyle:'ProductStyle',ProductDelivery:'ProductDelivery',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Check:'Check',Download:'Download',FileText:'FileText',ImagePlus:'ImagePlus',Layers:'Layers',LoaderCircle:'LoaderCircle',Plus:'Plus',Search:'Search',Sparkles:'Sparkles',Trash2:'Trash2',NotebookPen:'NotebookPen',Upload:'Upload',confirmAction,navigator:{clipboard:{writeText:async()=>{}}},window:{setTimeout(){}},URL:{createObjectURL:()=>'',revokeObjectURL(){}},Blob:class{},document:{createElement:()=>({click(){}})}});
  vm.runInContext(compiled,context);
  const render=()=>{cursor=0;tree=context.ProductProduction({admin,report(){},notify:value=>notifications.push(value),onSelect:id=>navigations.push({kind:'product',id}),onNext:id=>navigations.push({kind:'notes',id})});};render();
  return {calls,confirmations,navigations,notifications,nodes:()=>walk(tree),render,component:name=>walk(tree).find(node=>node.type===name),button:label=>walk(tree).find(n=>n.type==='button'&&text(n).includes(label)),buttons:label=>walk(tree).filter(n=>n.type==='button'&&text(n).includes(label))};
}
const baseProject={id:'p',version:3,updated_at:'2026-11-18T12:00:00Z',brief:{title:'家长会',audience:'班主任',grade:'一年级',subject:'班级管理',scenario:'家长会',page_count:1,reference_text:''},pages:[{number:1,title:'家长会',body:'同心陪伴',scene:'',composition:''}],master_id:'master',style:'温暖',master_confirmed:false,outline_confirmed:true,keywords:'',notes:[],note_images:[],job:null};
const p=baseProject;

test('product list has one create entry and finished cards own note and delete actions',()=>{
  const draft={...baseProject,id:'draft',brief:{...baseProject.brief,title:'未完成商品'},master_id:'',pages:[{...baseProject.pages[0],image_id:undefined}]};
  const ready={...baseProject,id:'ready',brief:{...baseProject.brief,title:'已完成商品'},master_confirmed:true,pages:[{...baseProject.pages[0],scene:'课堂',composition:'左文右图',image_id:'ready-page'}]};
  const app=mount(null,{projects:[draft,ready]});
  assert.equal(app.buttons('新建商品').length,1,'列表页只能有一个新建入口');
  assert.equal(app.buttons('开始制作').length,0,'不要用第二套文案重复新建入口');
  assert.equal(app.buttons('创建笔记').length,1,'只有已完成商品可以创建笔记');
  assert.equal(app.nodes().filter(n=>n.type==='button'&&String(n.props['aria-label']||'').startsWith('删除')).length,2,'每个商品都应能从自己的卡片删除');
  assert.ok(app.nodes().find(n=>n.type==='button'&&text(n).includes('未完成商品')),'未完成商品卡本身是继续编辑入口');
});

test('new product explicitly selects the elementary class meeting template',async()=>{
  const app=mount(null);
  app.button('新建商品').props.onClick();app.render();
  assert.ok(app.button('通用课件'));
  assert.equal(app.calls.length,0);
  app.button('小学主题班会').props.onClick();await new Promise(setImmediate);
  assert.equal(app.calls[0].data.production_template,'class_meeting');
  assert.deepEqual(app.navigations,[{kind:'product',id:'created'}]);
});

test('product library searches locally and shows nine cards per page',()=>{
  const projects=Array.from({length:11},(_,index)=>({...baseProject,id:'p'+index,brief:{...baseProject.brief,title:'商品'+(index+1)}}));
  const app=mount(null,{projects});
  assert.equal(app.nodes().filter(node=>node.props?.className==='cp-project-card').length,9);
  app.button('下一页').props.onClick();app.render();
  assert.equal(app.nodes().filter(node=>node.props?.className==='cp-project-card').length,2);
  const search=app.nodes().find(node=>node.type==='input'&&node.props['aria-label']==='搜索商品');
  search.props.onChange({target:{value:'商品11'}});app.render();
  assert.equal(app.nodes().filter(node=>node.props?.className==='cp-project-card').length,1);
  assert.match(text(app.nodes()),/商品11/);
});

test('existing notes are managed from their product card and project deletion uses the versioned endpoint',async()=>{
  const ready={...baseProject,id:'ready',note_count:3,brief:{...baseProject.brief,title:'已有笔记商品'},master_confirmed:true,pages:[{...baseProject.pages[0],scene:'课堂',composition:'左文右图',image_id:'ready-page'}]};
  const app=mount(null,{projects:[ready]});
  assert.ok(app.button('管理笔记（3）'));
  app.button('管理笔记（3）').props.onClick();
  assert.deepEqual(app.navigations,[{kind:'notes',id:'ready'}]);
  app.nodes().find(n=>n.type==='button'&&n.props['aria-label']==='删除已有笔记商品').props.onClick();
  await new Promise(setImmediate);
  assert.match(app.confirmations[0],/关联笔记会一起删除/);
  assert.deepEqual(JSON.parse(JSON.stringify(app.calls.find(call=>call.apiPath))),{apiPath:'/production/delete-project',data:{id:'ready',version:3}});
});
test('confirming a style explicitly saves then starts AI design using the returned version',async()=>{
  const app=mount(p);assert.equal(app.calls.length,0);
  app.button('主画面风格').props.onClick();app.render();
  app.component('ProductStyle').props.onConfirm();await new Promise(setImmediate);app.render();
  assert.deepEqual(app.calls.map(x=>x.path),['save','start']);
  assert.equal(app.calls[0].data.master_confirmed,true);
  assert.equal(app.calls[1].data.kind,'storyboard');assert.equal(app.calls[1].data.version,4);
  assert.ok(app.nodes().some(n=>n.type==='PageProduction'));
});
test('failed save does not start design or submit a paid image',async()=>{
  const app=mount(p,{failedSave:true});app.button('主画面风格').props.onClick();app.render();
  app.component('ProductStyle').props.onConfirm();await new Promise(setImmediate);
  assert.deepEqual(app.calls.map(x=>x.path),['save']);
});

test('outline confirmation uses the existing save flow without starting a provider job',async()=>{
  const app=mount(p);
  const workspace=app.nodes().find(node=>node.type==='OutlineWorkspace');
  assert.ok(workspace);
  await workspace.props.onConfirm();app.render();
  assert.deepEqual(app.calls.map(call=>call.path),['save']);
  assert.equal(app.calls[0].data.outline_confirmed,true);
  assert.ok(app.component('ProductStyle'));
  const failed=mount(p,{failedSave:true});
  await failed.nodes().find(node=>node.type==='OutlineWorkspace').props.onConfirm();failed.render();
  assert.ok(failed.nodes().find(node=>node.type==='OutlineWorkspace'),'save failure must stay on the outline step');
});
test('existing complete designs are not automatically regenerated by confirming style',async()=>{
  const app=mount({...p,pages:[{...p.pages[0],scene:'校园',composition:'左侧文字'}]});
  app.button('主画面风格').props.onClick();app.render();
  app.component('ProductStyle').props.onConfirm();await new Promise(setImmediate);
  assert.deepEqual(app.calls.map(x=>x.path),['save']);
});

test('trying another style leaves saved pictures visible and generates only in a separate copy',async()=>{
  const original={...p,production_template:'class_meeting',master_confirmed:true,pages:[{...p.pages[0],scene:'校园',composition:'左侧文字',image_id:'original-image'}]};
  const app=mount(original);
  app.button('主画面风格').props.onClick();app.render();
  app.component('ProductStyle').props.onStyle('立体书','统一服装');
  app.render();
  assert.equal(app.component('ProductStyle').props.project.master_id,'master');
  assert.equal(app.component('ProductStyle').props.draft,true);
  app.button('制作页面').props.onClick();app.render();
  assert.equal(app.component('PageProduction').props.project.pages[0].image_id,'original-image');
  assert.equal(app.calls.length,0);
  app.button('主画面风格').props.onClick();app.render();
  app.component('ProductStyle').props.onGenerate();await new Promise(setImmediate);
  assert.deepEqual(app.calls.map(call=>[call.path,call.data.id]),[['copy-style','p'],['start','variant']]);
  assert.equal(app.calls[0].data.visual_guide,'统一服装');
  assert.deepEqual(app.navigations,[{kind:'product',id:'variant'}]);
});
test('saved projects stay quiet while dirty projects show one concise save action',()=>{
  const clean=mount(p);
  assert.equal(clean.nodes().some(n=>n.props?.className==='cp-save-state'),false);
  assert.equal(clean.nodes().some(n=>n.type==='button'&&text(n)==='保存'),false);
  const dirty=mount(p,{dirty:true});
  assert.ok(dirty.nodes().some(n=>n.props?.className==='cp-save-state'&&text(n)==='有未保存修改'));
  assert.ok(dirty.nodes().some(n=>n.type==='button'&&text(n)==='保存'));
  assert.equal(dirty.nodes().some(n=>n.props?.className==='cp-save-state'&&text(n)==='已保存'),false);
  assert.equal(dirty.nodes().some(n=>n.type==='button'&&text(n)==='保存修改'),false);
});
test('preparation unlocks export and keeps the same draft when going back',async()=>{
  const ready={...p,master_confirmed:true,companions:{lesson_plan:'教案',script:'讲稿'},
    pages:[{...p.pages[0],scene:'课堂',composition:'左文右图',image_id:'page1'}]};
  const app=mount(ready);
  assert.equal(app.button('导出商品').props.disabled,true);
  app.button('准备交付').props.onClick();app.render();
  const draft={0:{imageId:'page1',animations:[{effect:'fade',layers:['text-1']}]}};
  app.component('ProductDelivery').props.setDrafts(draft);app.render();
  assert.equal(app.button('导出商品').props.disabled,false);
  app.component('ProductDelivery').props.onExport();app.render();
  assert.equal(app.component('ProductDelivery').props.phase,'export');
  await app.component('ProductDelivery').props.onDownload();
  assert.equal(app.calls.at(-1).download.drafts,draft);
  app.button('准备交付').props.onClick();app.render();
  assert.equal(app.component('ProductDelivery').props.phase,'prepare');
  assert.equal(app.component('ProductDelivery').props.drafts,draft);
});

test('dirty export saves first and downloads the saved project version',async()=>{
  const ready={...p,master_confirmed:true,pages:[{...p.pages[0],scene:'课堂',composition:'左文右图',image_id:'page1'}]};
  const app=mount(ready,{dirty:true});
  app.button('导出商品').props.onClick();app.render();
  app.component('ProductDelivery').props.onDownload();await new Promise(setImmediate);
  assert.equal(app.calls[0].path,'save');
  assert.equal(app.calls.at(-1).download.project.version,4);
});

test('regenerating companion documents or listing explicitly confirms replacement',async()=>{
  const ready={...p,companions:{lesson_plan:'教案',script:'讲稿'},packaging:{title:'标题',description:'详情'}};
  const app=mount(ready);app.button('导出商品').props.onClick();app.render();
  app.component('ProductDelivery').props.onGenerate('companions');await new Promise(setImmediate);
  app.component('ProductDelivery').props.onGenerate('packaging');await new Promise(setImmediate);
  assert.deepEqual(app.calls.map(call=>call.data?.kind),['companions','packaging']);
  assert.equal(app.confirmations.length,2);
  const cancelled=mount(ready,{confirmResult:false});cancelled.button('导出商品').props.onClick();cancelled.render();
  cancelled.component('ProductDelivery').props.onGenerate('companions');await new Promise(setImmediate);
  cancelled.component('ProductDelivery').props.onGenerate('packaging');await new Promise(setImmediate);
  assert.equal(cancelled.calls.length,0);
});

test('delivery copy uses the shared secure-context fallback and reports failure honestly',async()=>{
  const app=mount(p);app.button('导出商品').props.onClick();app.render();
  app.component('ProductDelivery').props.onCopy('只有标题','商品标题');await new Promise(setImmediate);
  assert.deepEqual(app.calls,[{copied:'只有标题'}]);
  assert.deepEqual(app.notifications,['商品标题已复制']);
  const failed=mount(p,{copyResult:false});failed.button('导出商品').props.onClick();failed.render();
  failed.component('ProductDelivery').props.onCopy('详情','商品详情');await new Promise(setImmediate);
  assert.deepEqual(failed.notifications,['复制失败，请选择内容手动复制']);
});
