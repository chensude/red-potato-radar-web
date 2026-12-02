import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
import {canExportNote,MAX_NOTE_PAGES,noteMedia,noteMediaNeedsRefresh,noteModes,notePageImage,notePageMatches,selectedNotePages,toggleNotePage} from '../frontend/src/productNoteHelpers.ts';
const source=readFileSync(new URL('../frontend/src/ProductNotes.tsx',import.meta.url),'utf8');
const compiled=transformSync('ProductNotes.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');
const scenes=['classroom','laptop'].flatMap(mode=>Array.from({length:5},(_,i)=>({id:mode+'-'+(i+1),name:(mode==='classroom'?'教室':'电脑')+'背景'+(i+1),mode,url:'/note-scenes/'+mode+'-'+(i+1)+'.webp',corners:[[.1,.1],[.9,.1],[.9,.8],[.1,.8]]})));
const p={id:'p',version:3,brief:{title:'家长会',audience:'班主任',grade:'一年级',subject:'家校沟通'},keywords:'家长会PPT',outline_confirmed:true,master_confirmed:true,note_count:4,note_images:['legacy'],note_image_pages:[1],note_mode:'classroom',pages:[1,2].map(number=>({number,title:'商品页'+number,image_id:'page'+number})),notes:[0,1,2,3].map(i=>({title:'笔记'+i,body:'正文',tags:['家长会'],page_refs:[i%2+1],search_intent:'意图'+(i+1),issues:[],images:['own'+i],image_pages:[i%2+1],image_mode:['classroom','laptop','collage','direct'][i]})),job:null};
function mount(project=p,extra={}){
  let cursor=0,pending=true,tree;const slots=[],effects=[],calls=[],confirmations=[],navigations=[];
  const confirmResult=extra.confirmResult??true;
  const s={project,loading:false,dirty:false,busy:false,projects:[],guard:{release(){}},action:async(path,data)=>{calls.push({path,data});const next=extra.actionResult??s.project;s.project=next;s.dirty=false;pending=true;return next;},edit:next=>{s.project=next;s.dirty=true;pending=true;},setError(){},...extra};
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},AbortController,
    useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],value=>{const next=typeof value==='function'?value(slots[i]):value;if(!Object.is(next,slots[i])){slots[i]=next;pending=true;}}];},
    useRef:initial=>{const i=cursor++;return slots[i]??(slots[i]={current:initial});},
    useEffect:(run,deps)=>{const i=cursor++,old=slots[i];if(!old||deps.some((v,j)=>!Object.is(v,old[j]))){slots[i]=deps;effects.push(run);}},
    useCourse:()=>s,usePublishingGuard:()=>({}),api:async path=>path.startsWith('/production/note-cover-prompt')?extra.cover:({scenes}),isAbortError:()=>false,
    working:project=>!!project?.job&&['queued','running'].includes(project.job.status),imageUrl:(id,width)=>'/api/production/assets/'+id+(width?'?w='+width:''),MAX_NOTE_PAGES,noteMedia,noteMediaNeedsRefresh,noteModes,notePageImage,canExportNote,notePageMatches,selectedNotePages,toggleNotePage,
    CourseJobBar:'CourseJobBar',Modal:'Modal',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Check:'Check',Download:'Download',ImagePlus:'ImagePlus',ImageOff:'ImageOff',Search:'Search',Settings2:'Settings2',Sparkles:'Sparkles',Trash2:'Trash2',Layers3:'Layers3',LockKeyhole:'LockKeyhole',Monitor:'Monitor',Upload:'Upload',
    confirmAction:async message=>{confirmations.push(message);return confirmResult;},downloadPack:async(project,kind,indexes)=>calls.push({export:indexes}),fileData:async()=> 'image-data',});
  vm.runInContext(compiled,context);
  function render(){let guard=0;while(pending){assert.ok(++guard<15);pending=false;cursor=0;tree=context.ProductNotes({admin:extra.admin??true,report(){},notify(){},onSelect:id=>navigations.push({kind:'notes',id}),onNext:id=>navigations.push({kind:'product',id})});for(const run of effects.splice(0))run();}}render();
  return {calls,confirmations,navigations,nodes:()=>walk(tree),button:label=>walk(tree).find(n=>n.type==='button'&&text(n).includes(label)),exactButton:label=>walk(tree).find(n=>n.type==='button'&&text(n)===label),ariaButton:label=>walk(tree).find(n=>n.type==='button'&&n.props['aria-label']===label),modal:title=>walk(tree).find(n=>n.type==='Modal'&&n.props.title===title),render,setProject(next){s.project=next;pending=true;render();},async settle(){await new Promise(setImmediate);render();}};
}

test('note library lists only products that already own notes and is not a creation entry',()=>{
  const withoutNotes={...p,id:'empty',brief:{...p.brief,title:'没有笔记的商品'},note_count:0,notes:[]};
  const app=mount(null,{projects:[withoutNotes,p]});
  assert.match(text(app.nodes()),/家长会/);assert.doesNotMatch(text(app.nodes()),/没有笔记的商品/);
  assert.ok(app.button('4 篇笔记 · 查看'));assert.equal(app.button('创建笔记'),undefined);
});

test('note library searches product and note titles with nine cards per page',()=>{
  const projects=Array.from({length:11},(_,index)=>({...p,id:'note-project-'+index,note_count:1,note_titles:[index===10?'隐藏的课堂清单':'普通笔记'],brief:{...p.brief,title:'笔记商品'+(index+1)}}));
  const app=mount(null,{projects});
  assert.equal(app.nodes().filter(node=>node.props?.className?.includes('cp-note-library-card')).length,9);
  app.button('下一页').props.onClick();app.render();assert.equal(app.nodes().filter(node=>node.props?.className?.includes('cp-note-library-card')).length,2);
  app.nodes().find(node=>node.type==='input'&&node.props['aria-label']==='搜索商品笔记').props.onChange({target:{value:'隐藏的课堂清单'}});app.render();
  assert.equal(app.nodes().filter(node=>node.props?.className?.includes('cp-note-library-card')).length,1);assert.match(text(app.nodes()),/笔记商品11/);
});

test('editor removes product jump, raw image mode, keyword jargon and large generation panel',()=>{
  const app=mount();const allText=text(app.nodes());
  assert.match(allText,/关联商品：家长会/);assert.doesNotMatch(allText,/笔记搜索词|长尾词|想覆盖|原页图片|查看商品|生成5篇笔记/);
  assert.deepEqual(noteModes.map(item=>item[0]),['classroom','laptop','collage','custom']);
  assert.equal(app.nodes().some(n=>n.props?.className==='cp-note-generate'),false);
  app.exactButton('重新生成').props.onClick();app.render();
  assert.ok(app.modal('重新生成笔记'));assert.ok(app.nodes().find(n=>n.type==='input'&&n.props.value==='家长会PPT'));
});

test('legacy direct images and per-note media remain exportable without a direct option',()=>{
  assert.deepEqual(noteMedia(p,p.notes[1]).images,['own1']);assert.deepEqual(noteMedia(p,{...p.notes[0],images:[]}).images,[]);
  assert.equal(canExportNote(p,{...p.notes[0],images:[]}),false);assert.deepEqual(noteMedia(p,{page_refs:[1]}).images,['legacy']);
  const media=noteMedia(p,{...p.notes[0],image_mode:'ai',image_scene_id:'',image_background_id:'saved-ai',image_corners:[[0,0],[1,0],[1,1],[0,1]]});
  assert.equal(media.backgroundId,'saved-ai');assert.equal(media.corners.length,4);assert.equal(canExportNote(p,p.notes[3]),true);
});

test('only active note previews render and compose sends its scene and page IDs',async()=>{
  const app=mount();await app.settle();assert.equal(app.calls.length,0);
  assert.equal(app.nodes().filter(n=>n.props?.role==='tab').length,4);
  app.button('笔记1').props.onClick();await app.settle();
  const preview=app.nodes().find(n=>n.props?.alt==='第2篇展示图1');
  assert.equal(preview.props.id,'own1');assert.equal(preview.props.thumbnailWidth,480);assert.equal(preview.props.loading,'eager');assert.equal(preview.props.fetchPriority,'high');
  app.ariaButton('查看第1张展示图片').props.onClick();app.render();
  assert.equal(app.nodes().find(n=>n.type==='img'&&n.props.alt==='展示图片').props.src,'/api/production/assets/own1');
  app.modal('展示图片').props.close();app.render();
  app.button('应用配图').props.onClick();await app.settle();
  assert.equal(app.calls[0].data.note_index,1);assert.equal(app.calls[0].data.mode,'laptop');assert.match(app.calls[0].data.scene_id,/^laptop-/);assert.deepEqual(Array.from(app.calls[0].data.pages),[1,2]);
});

test('AI cover defaults to the selected note title and submits an independent title override',async()=>{
  const app=mount(p,{cover:{reference_id:'page1',title:'笔记1',subtitle:'小学 · 班会'}});
  app.button('笔记1').props.onClick();await app.settle();
  app.exactButton('AI 生成首图').props.onClick();await app.settle();
  const title=()=>walk(app.modal('AI 首图')).find(n=>n.type==='input').props;
  assert.equal(title().value,'笔记1');
  title().onChange({currentTarget:{value:'家长会怎么开'}});app.render();
  const subtitle=walk(app.modal('AI 首图')).find(n=>n.type==='input'&&n.props.maxLength===60).props;
  assert.equal(subtitle.value,'小学 · 班会');
  subtitle.onChange({currentTarget:{value:'新手班主任实用流程'}});app.render();
  app.exactButton('生成首图').props.onClick();await app.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(app.calls.at(-1))),{path:'start',data:{
    id:'p',version:3,kind:'note_cover',note_index:1,cover_title:'家长会怎么开',cover_subtitle:'新手班主任实用流程',confirm_cost:true,
  }});
});

test('30-page picker uses nine cards per page and exact page/title search, not a long editor grid',async()=>{
  const project={...p,pages:Array.from({length:30},(_,i)=>({number:i+1,title:'商品页'+(i+1),image_id:'page'+(i+1)}))};
  const app=mount(project);await app.settle();assert.equal(app.nodes().filter(n=>n.props?.className==='pn-selected-page').length,1);
  assert.equal(app.nodes().some(n=>n.props?.className==='pn-page-picker-grid'),false);
  app.button('选择页面').props.onClick();app.render();
  const pageButtons=()=>app.nodes().filter(n=>n.type==='button'&&/^第\d+页，/.test(n.props?.['aria-label']||''));
  assert.equal(pageButtons().length,9);app.ariaButton('下一页商品页面').props.onClick();app.render();assert.match(pageButtons()[0].props['aria-label'],/^第10页/);
  const search=app.nodes().find(n=>n.type==='input'&&n.props['aria-label']==='搜索页码或标题');
  search.props.onChange({target:{value:'第30页'}});app.render();assert.equal(pageButtons().length,1);assert.match(pageButtons()[0].props['aria-label'],/^第30页/);
  pageButtons()[0].props.onClick();app.render();app.button('使用所选页面').props.onClick();app.render();
  assert.equal(app.nodes().filter(n=>n.props?.className==='pn-selected-page').length,2);
  app.button('应用配图').props.onClick();await app.settle();assert.deepEqual(Array.from(app.calls[0].data.pages),[1,30]);
});

test('picker replaces any selected interior page when full; cancel keeps the applied images',async()=>{
  const project={...p,pages:Array.from({length:9},(_,i)=>({number:i+1,title:'商品页'+(i+1),image_id:'page'+(i+1)}))};
  const app=mount(project);await app.settle();app.button('选择页面').props.onClick();app.render();
  const required=app.ariaButton('第1页，商品页1，必选');assert.equal(required.props.disabled,true);assert.equal(required.props['aria-pressed'],true);assert.match(text(required),/必选/);
  for(let number=2;number<=6;number++){app.ariaButton('第'+number+'页，商品页'+number).props.onClick();app.render();}
  assert.equal(app.ariaButton('第7页，商品页7').props.disabled,false);
  app.ariaButton('第7页，商品页7').props.onClick();app.render();
  assert.equal(app.button('使用所选页面').props.disabled,true);
  app.exactButton('第 2 页').props.onClick();app.render();
  assert.equal(app.ariaButton('第7页，商品页7').props['aria-pressed'],true);
  assert.equal(app.ariaButton('第2页，商品页2').props['aria-pressed'],false);
  app.button('取消').props.onClick();app.render();app.button('应用配图').props.onClick();await app.settle();assert.deepEqual(Array.from(app.calls[0].data.pages),[1]);
  app.button('选择页面').props.onClick();app.render();
  for(let number=2;number<=6;number++){app.ariaButton('第'+number+'页，商品页'+number).props.onClick();app.render();}
  app.button('使用所选页面').props.onClick();app.render();
  assert.equal(app.button('导出本篇').props.disabled,true);assert.equal(app.button('全部导出').props.disabled,true);
  assert.equal(app.ariaButton('第2页前移').props.disabled,true);app.button('应用配图').props.onClick();await app.settle();
  assert.deepEqual(Array.from(app.calls[1].data.pages),[1,2,3,4,5,6]);assert.equal(app.button('导出本篇').props.disabled,false);
});

test('selection helpers preserve saved replacements and use suggestions for new notes',()=>{
  assert.deepEqual(selectedNotePages([1,2,3,4,5,6],[7,8],[1,2,3,4,5,6,7,8],1),[1,2,3,4,5,6]);
  assert.deepEqual(selectedNotePages([],[7,8],[1,2,3,4,5,6,7,8],1),[1,7,8]);
  assert.deepEqual(toggleNotePage([2,1],1,1),[2,1]);assert.deepEqual(toggleNotePage([1,2,3,4,5,6],7,1),[1,2,3,4,5,6]);
  assert.equal(notePageMatches({number:20,title:'家长会'},'第20页'),true);assert.equal(notePageMatches({number:20,title:'家长会'},'2'),false);assert.equal(notePageMatches({number:20,title:'家长会'},'家长'),true);
});

test('pending image changes require confirmation on note switch and do not replace existing preview',async()=>{
  const app=mount(p,{confirmResult:false});await app.settle();app.exactButton('电脑').props.onClick();app.render();
  assert.ok(app.nodes().find(n=>n.props?.alt==='第1篇展示图1'&&n.props.id==='own0'));
  app.button('笔记1').props.onClick();await app.settle();assert.equal(app.confirmations.length,1);
  assert.match(text(app.nodes().find(n=>n.props?.role==='tab'&&n.props['aria-selected'])),/笔记0/);
});

test('built-in picker exposes five classroom and five laptop backgrounds without paid calls',async()=>{
  const app=mount();await app.settle();app.button('换背景').props.onClick();app.render();
  const grid=()=>app.nodes().find(n=>n.props?.className==='pn-scene-grid');assert.equal(walk(grid()).filter(n=>n.type==='img').length,5);
  app.button('教室背景3').props.onClick();app.render();assert.equal(app.calls.length,0);
  app.button('应用配图').props.onClick();await app.settle();assert.equal(app.calls[0].data.scene_id,'classroom-3');
  app.button('换背景').props.onClick();app.render();const tabs=app.nodes().find(n=>n.props?.className==='pn-modal-tabs');walk(tabs).find(n=>n.type==='button'&&text(n)==='电脑').props.onClick();app.render();assert.equal(walk(grid()).filter(n=>n.type==='img').length,5);
  app.button('电脑背景2').props.onClick();app.render();app.button('应用配图').props.onClick();await app.settle();assert.equal(app.calls[1].data.mode,'laptop');assert.equal(app.calls[1].data.scene_id,'laptop-2');
});

test('AI backgrounds require explicit cost acceptance and submit only current note and prompt',async()=>{
  const app=mount();await app.settle();app.button('AI 新背景').props.onClick();app.render();
  assert.ok(app.modal('AI 新背景'));assert.equal(app.button('确认生成').props.disabled,true);assert.equal(app.calls.length,0);
  app.button('取消').props.onClick();app.render();assert.equal(app.calls.length,0);
  app.button('AI 新背景').props.onClick();app.render();app.button('电脑场景').props.onClick();app.render();
  app.nodes().find(n=>n.type==='textarea'&&n.props.maxLength===500).props.onChange({target:{value:'窗边绿植'}});
  app.nodes().find(n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});app.render();
  app.button('确认生成').props.onClick();await app.settle();
  assert.deepEqual(JSON.parse(JSON.stringify(app.calls)),[{path:'start',data:{id:'p',version:3,kind:'note_background',note_index:0,scene_mode:'laptop',prompt:'窗边绿植',confirm_cost:true}}]);
});

test('new AI draft preserves old preview and needs calibration before applying when corners missing',async()=>{
  const app=mount();await app.settle();app.setProject({...p,notes:p.notes.map((note,index)=>index?note:{...note,background:{asset_id:'ai-new',mode:'classroom',corners:[],prompt:'绿植'}})});
  assert.ok(app.modal('定位屏幕'));assert.equal(app.button('应用配图').props.disabled,true);
  assert.ok(app.nodes().find(n=>n.props?.alt==='第1篇展示图1'&&n.props.id==='own0'));
  app.nodes().find(n=>n.type==='input'&&n.props['aria-label']==='左上横坐标百分比').props.onChange({target:{value:'15'}});app.render();
  app.button('完成定位').props.onClick();app.render();app.button('应用配图').props.onClick();await app.settle();
  assert.equal(app.calls[0].data.mode,'ai');assert.equal(app.calls[0].data.background_id,'ai-new');assert.equal(app.calls[0].data.corners.length,4);
});

test('switching applied AI to upload never reuses an AI asset as a custom background',async()=>{
  const corners=[[.1,.1],[.9,.1],[.9,.9],[.1,.9]],project={...p,background_id:'uploaded',notes:p.notes.map((n,i)=>i?n:{...n,image_mode:'ai',image_background_id:'applied-ai',image_corners:corners,background:{asset_id:'draft-ai',mode:'classroom',corners,prompt:''}})};
  const app=mount(project);await app.settle();app.exactButton('上传').props.onClick();app.render();
  assert.ok(app.nodes().find(n=>n.props?.alt==='上传的背景'&&n.props.id==='uploaded'));assert.equal(app.button('应用配图').props.disabled,true);
  app.button('定位屏幕').props.onClick();app.render();app.nodes().find(n=>n.type==='input'&&n.props['aria-label']==='左上横坐标百分比').props.onChange({target:{value:'10'}});app.render();app.button('完成定位').props.onClick();app.render();app.button('应用配图').props.onClick();await app.settle();
  assert.equal(app.calls[0].data.background_id,'uploaded');assert.equal(app.calls[0].data.mode,'custom');
});

test('reopening an applied AI note keeps its saved source even when a newer unused draft exists',async()=>{
  const corners=[[.1,.1],[.9,.1],[.9,.9],[.1,.9]],project={...p,notes:p.notes.map((n,i)=>i?n:{...n,image_mode:'ai',image_background_id:'applied-ai',image_corners:corners,background:{asset_id:'draft-ai',mode:'classroom',corners:[],prompt:''}})};
  const app=mount(project);await app.settle();
  assert.ok(app.nodes().find(n=>n.props?.alt==='AI 生成的背景'&&n.props.id==='applied-ai'));
  assert.equal(app.modal('定位屏幕'),undefined);assert.equal(app.button('导出本篇').props.disabled,false);
  app.button('应用配图').props.onClick();await app.settle();
  assert.equal(app.calls[0].data.background_id,'applied-ai');assert.deepEqual(JSON.parse(JSON.stringify(app.calls[0].data.corners)),corners);
});

test('export refreshes legacy images and preserves the chosen note indexes',async()=>{
  const app=mount();await app.settle();app.button('笔记2').props.onClick();await app.settle();app.button('导出本篇').props.onClick();await app.settle();
  assert.equal(app.calls[0].path,'refresh-note-media');assert.deepEqual(Array.from(app.calls[0].data.indexes),[2]);assert.deepEqual(Array.from(app.calls[1].export),[2]);
  app.button('全部导出').props.onClick();await app.settle();assert.deepEqual(Array.from(app.calls[2].data.indexes),[0,1,2,3]);assert.ok('export' in app.calls[3]);assert.equal(app.calls[3].export,undefined);
});

test('finished-page thumbnails are used only while they match the current slide',()=>{
  const snapshot={source_id:'page1',asset_id:'finished1',digest:'saved',text:'修改后的标题'};
  const project={...p,note_pages:{1:snapshot}};
  const note={...p.notes[0],image_sources:['finished1']};
  assert.equal(noteMediaNeedsRefresh(project,note),false);
  assert.equal(notePageImage(project,project.pages[0]),'finished1');
  assert.equal(notePageImage(project,{...project.pages[0],image_id:'replacement'}),'replacement');
  assert.equal(noteMediaNeedsRefresh({...project,pages:[{...project.pages[0],image_id:'replacement'},project.pages[1]]},note),true);
});

test('legacy eight drafts are retained and regeneration confirms replacement',async()=>{
  const app=mount({...p,notes:[...p.notes,...p.notes]});assert.equal(app.nodes().filter(n=>n.props?.role==='tab').length,8);
  app.exactButton('重新生成').props.onClick();app.render();app.button('重新生成5篇笔记').props.onClick();await app.settle();
  assert.match(app.confirmations[0],/现有 8 篇/);assert.equal(app.calls[0].path,'start');assert.equal(app.calls[0].data.kind,'notes');
});

test('first generation inherits product title when keywords are empty and cancellation does not save',async()=>{
  const app=mount({...p,keywords:'',notes:[],note_images:[]});app.button('生成5篇笔记').props.onClick();app.render();
  assert.equal(app.nodes().find(n=>n.type==='input'&&n.props.maxLength===2000).props.value,'家长会');
  app.button('取消').props.onClick();app.render();assert.equal(app.calls.length,0);
  app.exactButton('生成5篇笔记').props.onClick();app.render();const dialog=app.modal('生成笔记');walk(dialog).find(n=>n.type==='button'&&text(n)==='生成5篇笔记').props.onClick();await app.settle();
  assert.equal(app.calls[0].path,'save');assert.equal(app.calls[0].data.keywords,'家长会');assert.equal(app.calls[1].data.kind,'notes');
});

test('deleting a middle note keeps adjacent note selected and text saves remain available',async()=>{
  const next={...p,notes:p.notes.filter((_,index)=>index!==1)},app=mount(p,{actionResult:next});
  app.button('笔记1').props.onClick();await app.settle();app.ariaButton('删除第 2 篇').props.onClick();await app.settle();assert.equal(app.calls[0].path,'delete-note');assert.equal(app.calls[0].data.note_index,1);
  assert.match(text(app.nodes().find(n=>n.props?.role==='tab'&&n.props['aria-selected'])),/笔记2/);
  const dirty=mount(p,{dirty:true});assert.ok(dirty.nodes().some(n=>n.type==='small'&&text(n)==='未保存'));dirty.exactButton('保存修改').props.onClick();await dirty.settle();assert.equal(dirty.calls[0].path,'save');assert.equal(dirty.calls[0].data.notes.length,4);
});

test('editing and paid actions are disabled while a project job locks the note',()=>{
  const app=mount({...p,job:{id:'j',kind:'notes',status:'running',message:'生成中',data:{tasks:{},done:[],model:'m'}}});
  assert.equal(app.exactButton('重新生成').props.disabled,true);assert.equal(app.button('应用配图').props.disabled,true);assert.equal(app.ariaButton('删除第 1 篇').props.disabled,true);assert.equal(app.button('AI 新背景').props.disabled,true);
});

test('generic virtual products generate notes without grade, subject or master confirmation',async()=>{
  const app=mount({...p,brief:{...p.brief,title:'期中复盘',audience:'家长',grade:'',subject:''},master_confirmed:false,keywords:'',notes:[],note_images:[]});
  app.exactButton('生成5篇笔记').props.onClick();app.render();
  app.nodes().find(node=>node.type==='input'&&node.props.maxLength===2000).props.onChange({target:{value:'期中复盘，无以规矩，不成方圆'}});app.render();
  const submit=walk(app.modal('生成笔记')).find(node=>node.type==='button'&&text(node)==='生成5篇笔记');
  assert.equal(submit.props.disabled,false);assert.doesNotMatch(text(app.modal('生成笔记')),/还缺少|年级|学科/);
  submit.props.onClick();await app.settle();
  assert.equal(app.calls[0].path,'save');assert.equal(app.calls[0].data.keywords,'期中复盘，无以规矩，不成方圆');
  assert.equal(app.calls[1].path,'start');assert.equal(app.calls[1].data.kind,'notes');
});

test('missing product prerequisites show exact reasons and link back without submitting',()=>{
  const app=mount({...p,brief:{...p.brief,title:'',audience:''},outline_confirmed:false,pages:[],notes:[],note_images:[]});
  app.exactButton('生成5篇笔记').props.onClick();app.render();
  const dialog=app.modal('生成笔记'),copy=text(dialog);
  assert.match(copy,/商品名称/);assert.match(copy,/使用人群/);assert.match(copy,/已确认的页纲/);assert.match(copy,/至少一张已制作的商品页面/);
  const submit=walk(dialog).find(node=>node.type==='button'&&text(node)==='生成5篇笔记');
  assert.equal(submit.props.disabled,true);submit.props.onClick();assert.equal(app.calls.length,0);
  app.exactButton('返回完善商品').props.onClick();app.render();
  assert.deepEqual(app.navigations,[{kind:'product',id:'p'}]);assert.equal(app.modal('生成笔记'),undefined);
});

test('confirmed outline still needs an actual product image before note generation',()=>{
  const app=mount({...p,pages:p.pages.map(page=>({...page,image_id:''})),notes:[],note_images:[]});
  app.exactButton('生成5篇笔记').props.onClick();app.render();
  assert.match(text(app.modal('生成笔记')),/至少一张已制作的商品页面/);
  assert.equal(walk(app.modal('生成笔记')).find(node=>node.type==='button'&&text(node)==='生成5篇笔记').props.disabled,true);
});
