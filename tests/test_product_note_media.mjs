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
const p={id:'p',version:3,brief:{title:'家长会',grade:'一年级',subject:'家校沟通'},keywords:'家长会PPT',outline_confirmed:true,master_confirmed:true,note_count:4,note_images:['legacy'],note_image_pages:[1],note_mode:'classroom',pages:[1,2].map(number=>({number,title:'商品页'+number,image_id:'page'+number})),notes:[0,1,2,3].map(i=>({title:'笔记'+i,body:'正文',tags:['家长会'],page_refs:[i%2+1],search_intent:'意图'+(i+1),issues:[],images:['own'+i],image_pages:[i%2+1],image_mode:['classroom','laptop','collage','direct'][i]})),job:null};
function mount(project=p,extra={}){
  let cursor=0,pending=true,tree;const slots=[],effects=[],calls=[],confirmations=[],navigations=[];
  const confirmResult=extra.confirmResult??true;
  const s={project,loading:false,dirty:false,busy:false,projects:[],guard:{release(){}},action:async(path,data)=>{calls.push({path,data});const next=extra.actionResult??project;s.project=next;pending=true;return next;},setError(){},...extra};
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],value=>{const next=typeof value==='function'?value(slots[i]):value;if(!Object.is(next,slots[i])){slots[i]=next;pending=true;}}];},
    useRef:initial=>{const i=cursor++;return slots[i]??(slots[i]={current:initial});},
    useEffect:(run,deps)=>{const i=cursor++,old=slots[i];if(!old||deps.some((v,j)=>!Object.is(v,old[j]))){slots[i]=deps;effects.push(run);}},
    useCourse:()=>s,working:project=>!!project?.job&&['queued','running'].includes(project.job.status),imageUrl:(id,width)=>'/api/production/assets/'+id+(width?'?w='+width:''),noteMedia,noteModes,canExportNote,
    CourseJobBar:'CourseJobBar',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Check:'Check',Download:'Download',ImagePlus:'ImagePlus',Search:'Search',Sparkles:'Sparkles',Trash2:'Trash2',Link:'Link',confirmAction:async message=>{confirmations.push(message);return confirmResult;},
    downloadPack:async(project,kind,indexes)=>calls.push({export:indexes}),});
  vm.runInContext(compiled,context);
  function render(){let guard=0;while(pending){assert.ok(++guard<15);pending=false;cursor=0;tree=context.ProductNotes({admin:extra.admin??true,report(){},notify(){},onSelect:id=>navigations.push({kind:'notes',id}),onNext:id=>navigations.push({kind:'product',id})});for(const run of effects.splice(0))run();}}render();
  return {calls,confirmations,navigations,nodes:()=>walk(tree),button:label=>walk(tree).find(n=>n.type==='button'&&text(n).includes(label)),exactButton:label=>walk(tree).find(n=>n.type==='button'&&text(n)===label),render,async settle(){await new Promise(setImmediate);render();}};
}

test('note library lists only products that already own notes and is not a creation entry',()=>{
  const withoutNotes={...p,id:'empty',brief:{...p.brief,title:'没有笔记的商品'},note_count:0,notes:[]};
  const draft={...p,id:'draft',brief:{...p.brief,title:'未完成商品'},note_count:0,notes:[],pages:p.pages.map(page=>({...page,image_id:undefined}))};
  const app=mount(null,{projects:[withoutNotes,p,draft]});
  const allText=text(app.nodes());
  assert.ok(allText.includes('家长会'),'已有笔记必须能按关联商品找到');
  assert.equal(allText.includes('没有笔记的商品'),false);
  assert.equal(allText.includes('未完成商品'),false);
  assert.ok(app.button('4 篇笔记 · 查看'));
  assert.equal(app.button('创建笔记'),undefined,'新建笔记应从商品卡进入，不应在笔记库重复提供');
  assert.equal(app.button('先去制作商品'),undefined);
});

test('note library searches product and note titles with nine cards per page',()=>{
  const projects=Array.from({length:11},(_,index)=>({...p,id:'note-project-'+index,note_count:1,note_titles:[index===10?'隐藏的课堂清单':'普通笔记'],brief:{...p.brief,title:'笔记商品'+(index+1)}}));
  const app=mount(null,{projects});
  assert.equal(app.nodes().filter(node=>node.props?.className?.includes('cp-note-library-card')).length,9);
  app.button('下一页').props.onClick();app.render();
  assert.equal(app.nodes().filter(node=>node.props?.className?.includes('cp-note-library-card')).length,2);
  const search=app.nodes().find(node=>node.type==='input'&&node.props['aria-label']==='搜索商品笔记');
  search.props.onChange({target:{value:'隐藏的课堂清单'}});app.render();
  assert.equal(app.nodes().filter(node=>node.props?.className?.includes('cp-note-library-card')).length,1);
  assert.match(text(app.nodes()),/笔记商品11/);
});

test('note detail names its product and explains the keyword field without vague wording',()=>{
  const app=mount();const allText=text(app.nodes());
  assert.ok(allText.includes('关联商品：家长会'));
  assert.ok(allText.includes('笔记搜索词（长尾词）'));
  assert.equal(allText.includes('想覆盖的搜索词'),false);
});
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
test('the first selected page is the cover without per-row cover controls or internal basis copy',async()=>{
  const project={...p,pages:Array.from({length:7},(_,i)=>({number:i+1,title:'商品页'+(i+1),image_id:'page'+(i+1)})),notes:p.notes.map((note,i)=>i?note:{...note,page_refs:[1],images:['own0'],image_pages:[1]})};
  const app=mount(project);
  for(let number=2;number<=7;number++){
    app.button('第'+number+'页').props.onClick();app.render();
  }
  const allText=text(app.nodes());
  assert.equal(allText.includes('设为首图'),false);
  assert.equal(allText.includes('第一项为首图'),false);
  assert.equal(allText.includes('内容依据'),false);
  app.button('应用到第 1 篇').props.onClick();await app.settle();
  const pages=Array.from(app.calls[0].data.pages);
  assert.deepEqual(pages,[1,2,3,4,5,6],'必选依据页保持首位，且最多选择6页');
  const required=app.button('第1页');
  assert.equal(required.props.disabled,true,'文案所需商品页不能被取消');
  assert.equal(required.props['aria-pressed'],true);
  assert.match(text(required),/必选/,'不可取消的配图必须给出可见原因');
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
  const app=mount({...p,note_count:0,notes:[],note_images:[]});assert.equal(app.button('生成4篇笔记').props.disabled,false);
  app.button('生成4篇笔记').props.onClick();await app.settle();assert.equal(app.calls[0].data.kind,'notes');
});
test('regeneration confirms replacement and a single note can be deleted by its visible index',async()=>{
  const app=mount();
  app.button('重新生成4篇笔记').props.onClick();await app.settle();
  assert.equal(app.confirmations.length,1);assert.match(app.confirmations[0],/现有 4 篇/);
  assert.equal(app.calls[0].path,'start');assert.equal(app.calls[0].data.kind,'notes');

  const deleteButton=app.button('删除第 1 篇');
  assert.ok(deleteButton);assert.equal(deleteButton.props.disabled,false);
  deleteButton.props.onClick();await app.settle();
  assert.equal(app.calls[1].path,'delete-note');
  assert.equal(app.calls[1].data.note_index,0);
  assert.match(app.confirmations[1],/第 1 篇笔记将被永久删除/);
});
test('deleting a middle note keeps the adjacent note selected instead of jumping to the first',async()=>{
  const next={...p,notes:p.notes.filter((_,index)=>index!==1)};
  const app=mount(p,{actionResult:next});
  app.button('意图2').props.onClick();app.render();
  app.button('删除第 2 篇').props.onClick();await app.settle();
  const selected=app.nodes().find(n=>n.props?.role==='tab'&&n.props['aria-selected']);
  assert.match(text(selected),/意图3/);
  assert.ok(app.button('删除第 2 篇'));
});
test('note actions use short labels and course explanations are absent from the work area',async()=>{
  const app=mount();assert.ok(app.button('全部导出'));assert.ok(app.button('导出本篇'));
  assert.equal(app.button('保存并校验'),undefined);
  assert.equal(app.nodes().some(n=>n.props?.className?.includes('cp-course-reference')),false);
  assert.equal(app.exactButton('保存'),undefined,'没有修改时不显示无意义的保存按钮');
  const dirty=mount(p,{dirty:true});assert.equal(dirty.button('保存笔记'),undefined);
  assert.ok(dirty.nodes().some(n=>n.type==='small'&&text(n)==='未保存'));
  const save=dirty.exactButton('保存修改');assert.ok(save);save.props.onClick();await dirty.settle();
  assert.equal(dirty.calls[0].path,'save');assert.equal(dirty.calls[0].data.notes.length,4);
});
test('editing actions are disabled while a project job locks the note',()=>{
  const app=mount({...p,job:{id:'j',kind:'notes',status:'running',message:'生成中',data:{tasks:{},done:[],model:'m'}}});
  assert.equal(app.button('重新生成4篇笔记').props.disabled,true);
  assert.equal(app.button('应用到第 1 篇').props.disabled,true);
  assert.equal(app.button('删除第 1 篇').props.disabled,true);
});
