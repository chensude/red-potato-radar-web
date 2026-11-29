import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';

const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):typeof node==='boolean'?'':String(node??'');
function fixture(count=30){return {id:'fixture',brief:{title:'家长会'},style:'温暖',reference_id:'reference',master_id:'master',outline_confirmed:true,master_confirmed:true,pages:Array.from({length:count},(_,i)=>({number:i+1,title:'第'+(i+1)+'页',image_id:'page'+(i+1)})),companions:{lesson_plan:'教案\n'.repeat(5000),script:'讲稿\n'.repeat(6000)},packaging:{title:'一年级家长会PPT',description:'商品详情\n'.repeat(2000)}};}
function mount(name,{project=fixture(),disabled=false,downloadPromise,catalog,drafts={},phase='prepare'}={}){
  const source=readFileSync(new URL('../frontend/src/'+name+'.tsx',import.meta.url),'utf8');
  const compiled=transformSync(name+'.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
  const states=[],refs=[],calls=[];let cursor=0,refIndex=0,reportProgress,noticeOptions;
  if(catalog)states[0]=catalog;
  const context=vm.createContext({React:{createElement:(type,props,...children)=>({type,props:{...props,children}}),Fragment:'fragment'},useEffect:()=>{},
    useState:initial=>{const index=cursor++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return[states[index],value=>states[index]=typeof value==='function'?value(states[index]):value];},useRef:initial=>{const i=refIndex++;return refs[i]??(refs[i]={current:initial});},
    Modal:'Modal',DownloadStatus:'DownloadStatus',EditablePptx:'EditablePptx',ScanLine:'icon',ArrowLeft:'icon',ArrowRight:'icon',ImagePlus:'icon',Images:'icon',ZoomIn:'icon',Sparkles:'icon',Upload:'icon',Check:'icon',Copy:'icon',Download:'icon',FileText:'icon',Layers:'icon',
    videoPrompt:readFileSync(new URL('../frontend/src/class-meeting-video-prompt.txt',import.meta.url),'utf8'),
    imageUrl:(id,width)=>'/asset/'+id+(width?'?w='+width:''),
    companionTitle:(kind,template)=>template==='class_meeting'?(kind==='lesson_plan'?'教案设计':'逐字稿'):(kind==='lesson_plan'?'教学设计':'逐页讲稿')});
  vm.runInContext(compiled,context);
  const render=()=>{cursor=0;refIndex=0;return context[name]({project,phase,disabled,drafts,
    onStyle:(value,guide)=>{calls.push(['style',value]);project.style=value;if(guide)project.visual_guide=guide;},onVisualGuide:value=>{project.visual_guide=value;calls.push(['guide',value]);},onUpload:(file,kind)=>calls.push(['upload',file,kind]),onGenerate:(kind,template)=>calls.push(template?['generate',kind,template]:['generate',kind]),onConfirm:()=>calls.push(['confirm']),
    onDownload:(report,options)=>{reportProgress=report;noticeOptions=options;calls.push(['download']);return downloadPromise;},onWord:kind=>calls.push(['word',kind]),
    onCopy:(value,label)=>calls.push(['copy',value,label]),onPreview:url=>calls.push(['preview',url]),
    onPrepare:()=>calls.push(['prepare']),onExport:()=>calls.push(['export'])});};
  return {render,calls,project,notice:()=>noticeOptions,progress:value=>reportProgress(value),nodes:()=>walk(render()),button:label=>walk(render()).find(node=>node.type==='button'&&(node.props['aria-label']===label||text(node)===label))};
}

test('one upload entry lets you select either a style reference or a finished master',()=>{
  const ui=mount('ProductStyle');
  assert.equal(ui.nodes().filter(node=>node.type==='input'&&node.props.type==='file').length,0);
  const choose=label=>ui.nodes().find(node=>node.type==='button'&&text(node).startsWith(label)).props.onClick();
  ui.button('上传图片').props.onClick();
  assert.equal(ui.nodes().filter(node=>node.type==='input'&&node.props.type==='file').length,1);
  const file={name:'reference.png'};
  choose('作为 AI 画风参考');
  ui.nodes().find(node=>node.props['aria-label']==='选择图片').props.onChange({target:{files:[file],value:'x'}});
  ui.button('上传图片').props.onClick();
  choose('直接用作主画面');
  ui.nodes().find(node=>node.props['aria-label']==='选择图片').props.onChange({target:{files:[file],value:'x'}});
  assert.deepEqual(ui.calls,[['upload',file,'reference_id'],['upload',file,'master_id']]);
  assert.equal(ui.calls.some(call=>call[0]==='generate'),false);
  ui.button('清爽纸艺 · 蓝白校园').props.onClick();
  assert.equal(ui.nodes().find(node=>node.type==='textarea').props.value,'清爽纸艺 · 蓝白校园');
  ui.button('重新生成主画面').props.onClick();
  assert.equal(ui.calls.at(-1)[0],'generate');
});

test('style confirmation and billable action stay locked but image previews remain readable',()=>{
  const ui=mount('ProductStyle',{disabled:true});
  assert.equal(ui.button('确认风格，下一步').props.disabled,true);
  assert.equal(ui.button('重新生成主画面').props.disabled,true);
  ui.button('放大主画面').props.onClick();assert.deepEqual(ui.calls,[['preview','/asset/master']]);
  const empty=mount('ProductStyle',{project:{...fixture(),master_id:''}});
  assert.equal(empty.button('确认风格，下一步').props.disabled,true);
  const css=readFileSync(new URL('../frontend/src/product-handoff.css',import.meta.url),'utf8');
  assert.match(css,/\.cp-style-workspace\{align-items:stretch/);
  assert.match(css,/\.course-studio \.cp-style-result footer\{margin:auto 0 0;padding:18px 0 0/);
});

test('choosing a recommended class meeting style fills the editable shared visual guide',()=>{
  const ui=mount('ProductStyle',{project:{...fixture(),production_template:'class_meeting',style_options:[{name:'水彩绘本',description:'暖色透明水彩',visual_guide:'小雨，红毛衣和黑色双辫。'}]}});
  ui.button('首推 · 水彩绘本').props.onClick();
  const guide=ui.nodes().find(node=>node.type==='textarea'&&node.props.value==='小雨，红毛衣和黑色双辫。');
  assert.ok(guide);
  guide.props.onChange({target:{value:'小雨改穿绿色毛衣。'}});
  assert.equal(ui.project.visual_guide,'小雨改穿绿色毛衣。');
});

test('style cards display bundled thumbnails and zoom without triggering image generation',()=>{
  const catalog=[{name:'水彩绘本',description:'暖色透明水彩',thumbnail_url:'/class-styles/book-thumb.webp',preview_url:'/class-styles/book.webp'}];
  const ui=mount('ProductStyle',{project:{...fixture(),production_template:'class_meeting'},catalog});
  ui.button('浏览 1 种风格').props.onClick();
  assert.ok(ui.nodes().some(node=>node.type==='img'&&node.props.src===catalog[0].thumbnail_url));
  ui.button('放大水彩绘本参考图').props.onClick();
  assert.ok(ui.nodes().some(node=>node.type==='img'&&node.props.src===catalog[0].preview_url));
  assert.deepEqual(ui.calls,[]);
  ui.button('选用这个风格').props.onClick();
  assert.deepEqual(ui.calls,[['style','水彩绘本：暖色透明水彩']]);
  assert.equal(ui.nodes().some(node=>node.type==='Modal'),false);
});

const editAll=project=>Object.fromEntries(project.pages.map((page,i)=>[i,{imageId:page.image_id}]));

test('editing is the default in preparation and export owns the package download',()=>{
  const project=fixture(),ui=mount('ProductDelivery',{project,drafts:editAll(project),phase:'export'}),images=ui.nodes().filter(node=>node.type==='img');
  assert.equal(images.length,1);assert.equal(images[0].props.src,'/asset/page1?w=480');
  assert.equal(images[0].props.width,480);assert.equal(images[0].props.height,270);assert.equal(images[0].props.decoding,'async');
  ui.button('下载商品交付包').props.onClick();
  assert.deepEqual(ui.calls,[['download']]);
  const pending=mount('ProductDelivery',{project});
  assert.equal(pending.button('下载商品交付包'),undefined);
  assert.equal(pending.button('前往导出').props.disabled,true);
  assert.equal(pending.nodes().find(node=>node.type==='EditablePptx').props.project,project);
  const css=readFileSync(new URL('../frontend/src/product-handoff.css',import.meta.url),'utf8');
  assert.match(css,/\.cp-document-preview\{height:320px;overflow:auto/);
  assert.match(css,/\.cp-listing-body\{[^}]*overflow:auto/);
});
test('delivery manifest lists editable PPTX and Word, with listing copy separately',()=>{
  const ui=mount('ProductDelivery',{phase:'export'}),copy=text(ui.nodes());
  assert.doesNotMatch(copy,/课件 PDF/);assert.match(copy,/可编辑 PPTX/);assert.match(copy,/教学设计 Word/);assert.match(copy,/逐页讲稿 Word/);
  assert.doesNotMatch(copy,/逐页 PNG|展示拼图|商品说明\.txt/);
  assert.ok(ui.button('复制标题'));
});

test('video prompt is collapsed on export and copies the supplied three-step text',()=>{
  const ui=mount('ProductDelivery',{phase:'export'});
  const details=ui.nodes().find(node=>node.type==='details'&&text(node).includes('情景教学视频提示词'));
  assert.ok(details);assert.equal(details.props.open,undefined);
  ui.button('复制提示词').props.onClick();
  assert.equal(ui.calls[0][2],'情景教学视频提示词');
  assert.match(ui.calls[0][1],/第一步：梳理主题班会情景教学视频脚本/);
  assert.match(ui.calls[0][1],/场景编号 \| 对应对话脚本/);
  assert.match(ui.calls[0][1],/第三步：罗列AI视频生成提示词/);
});

test('gift instructions are off by default and can be added to the download',async()=>{
  const project=fixture(2),ui=mount('ProductDelivery',{project,phase:'export',drafts:editAll(project)});
  const checkbox=()=>ui.nodes().find(node=>node.type==='input'&&node.props.type==='checkbox');
  assert.equal(checkbox().props.checked,false);
  await ui.button('下载商品交付包').props.onClick();
  assert.equal(ui.notice().includeGift,false);
  checkbox().props.onChange({currentTarget:{checked:true}});
  await ui.button('下载商品交付包').props.onClick();
  assert.equal(ui.notice().includeGift,true);
});

test('product documents can be reviewed without duplicate copy or download controls',()=>{
  const ui=mount('ProductDelivery');
  ui.button('教学设计').props.onClick();
  const region=ui.nodes().find(node=>node.props['aria-label']==='教学设计内容');
  assert.equal(text(region),ui.project.companions.lesson_plan.replaceAll('\n',''));
  assert.equal(ui.nodes().filter(node=>node.props['aria-label']==='逐页讲稿内容').length,0);
  assert.equal(ui.button('复制全文'),undefined);
  assert.equal(ui.button('下载 Word'),undefined);
  ui.button('逐页讲稿').props.onClick();
  assert.equal(text(ui.nodes().find(node=>node.props['aria-label']==='逐页讲稿内容')),ui.project.companions.script.replaceAll('\n',''));
  ui.button('重新生成两份文档').props.onClick();assert.deepEqual(ui.calls.at(-1),['generate','companions','general']);
});

test('listing has exact, separate title and description copy actions with no document wall below',()=>{
  const ui=mount('ProductDelivery',{phase:'export'});
  assert.equal(ui.nodes().filter(node=>node.props.className==='cp-document-preview').length,0);
  assert.equal(text(ui.nodes().find(node=>node.props['aria-label']==='商品详情内容')),ui.project.packaging.description);
  ui.button('复制标题').props.onClick();ui.button('复制详情').props.onClick();
  assert.deepEqual(ui.calls,[['copy',ui.project.packaging.title,'商品标题'],['copy',ui.project.packaging.description,'商品详情']]);
  ui.button('重新生成').props.onClick();assert.deepEqual(ui.calls.at(-1),['generate','packaging']);
});

test('optional content is never auto-generated and unfinished or locked deliveries cannot download',()=>{
  const ui=mount('ProductDelivery',{project:{...fixture(),companions:undefined,packaging:undefined}});
  assert.deepEqual(ui.calls,[]);
  ui.button('教学设计').props.onClick();
  ui.button('生成教案和逐字稿').props.onClick();assert.deepEqual(ui.calls,[['generate','companions','general']]);
  const incomplete=mount('ProductDelivery',{phase:'export',project:{...fixture(),outline_confirmed:false}});
  assert.equal(incomplete.button('下载商品交付包'),undefined);
  incomplete.button('返回准备交付').props.onClick();assert.deepEqual(incomplete.calls,[['prepare']]);
  const empty=mount('ProductDelivery',{phase:'export',project:{...fixture(0),companions:undefined,packaging:undefined}});
  assert.equal(empty.button('生成上架文案').props.disabled,true);
  const ready=fixture(),locked=mount('ProductDelivery',{phase:'export',disabled:true,project:ready,drafts:editAll(ready)});
  assert.equal(locked.button('下载商品交付包').props.disabled,true);
  assert.equal(locked.button('重新生成').props.disabled,true);
});

test('uploaded courseware defaults to class meeting and generates Word without an outline',()=>{
  const project={...fixture(2),courseware_source:'班会.pptx',outline_confirmed:false,companions:undefined,packaging:undefined};
  project.pages[0].body='第一页内容';
  const ui=mount('ProductDelivery',{project});
  assert.equal(ui.nodes().find(node=>node.type==='select'),undefined);
  assert.ok(ui.button('教案设计'));
  assert.equal(ui.button('下载商品交付包'),undefined);
  assert.equal(ui.button('上架文案'),undefined);
  assert.match(text(ui.nodes()),/第 2 页没有可读文字/);
  ui.button('生成教案和逐字稿').props.onClick();
  assert.deepEqual(ui.calls,[['generate','companions','class_meeting']]);
});

test('class meeting products generate lesson plan and script directly without a template selector',()=>{
  const ui=mount('ProductDelivery',{project:{...fixture(),production_template:'class_meeting',companions:undefined,packaging:undefined}});
  assert.ok(ui.button('教案设计'));
  assert.ok(ui.button('逐字稿'));
  assert.equal(ui.nodes().some(node=>node.type==='select'),false);
  ui.button('教案设计').props.onClick();
  ui.button('生成教案和逐字稿').props.onClick();
  assert.deepEqual(ui.calls,[['generate','companions','class_meeting']]);
});

test('pending downloads show progress and prevent duplicate exports or simultaneous regeneration',async()=>{
  let finish;const downloadPromise=new Promise(resolve=>finish=resolve);
  const project=fixture(),ui=mount('ProductDelivery',{project,drafts:editAll(project),downloadPromise,phase:'export'});
  ui.button('下载商品交付包').props.onClick();
  assert.equal(ui.button('正在准备交付包…').props.disabled,true);
  ui.progress({phase:'packing',loaded:0});
  assert.equal(ui.button('正在准备交付包…').props.disabled,true);
  assert.equal(ui.button('重新生成').props.disabled,true);
  assert.equal(ui.button('正在准备交付包…').props['aria-busy'],true);
  ui.progress({phase:'receiving',loaded:10,total:50});
  assert.equal(ui.button('正在准备交付包…').props.disabled,true);
  assert.equal(ui.nodes().find(node=>node.type==='DownloadStatus').props.progress.loaded,10);
  ui.progress({phase:'complete',loaded:50,total:50});
  finish();await new Promise(setImmediate);
  assert.equal(ui.button('下载商品交付包').props.disabled,false);
  assert.equal(ui.nodes().find(node=>node.type==='DownloadStatus').props.progress.phase,'complete');
});
