import test from 'node:test';
import assert from 'node:assert/strict';
import {composeNotePage,contentImageKey,invalidateNoteImages,normalizeNoteContent,normalizedNoteContext,noteStatus,noteTitle,safeNoteMedia,safeReferenceLink,urlOnlyReference} from '../frontend/src/noteStudioHelpers.ts';

const make=()=>normalizeNoteContent({titles:['第一版','第二版'],selected_title:1,body:'正文',tags:['分享'],palette:'sage',pages:[{heading:'开会前的准备',text:'先梳理家长关心的问题',material_id:'',visual_prompt:'一张安静的书桌',image_id:'image-1'}]});
test('normalization supports product-free and legacy drafts without arbitrary image URLs',()=>{
  const content=normalizeNoteContent({titles:[null],selected_title:99,palette:'invalid',pages:[{heading:'标题',text:'文字',image_url:'https://elsewhere.example/a.png'}]});
  assert.deepEqual(content.titles,['未命名笔记']);assert.equal(content.selected_title,0);assert.equal(content.palette,'rose');
  assert.deepEqual(content.pages[0],{heading:'标题',text:'文字',material_id:'',visual_prompt:'',image_id:''});
  const context=normalizedNoteContext({topic:'家长会',product_id:null});assert.deepEqual(context.references,[]);assert.equal(context.product_id,null);
});
test('title and exported wording do not claim product stock or publication',()=>{
  assert.equal(noteTitle({id:1,updated_at:'',content:make()}),'第二版');assert.equal(noteTitle({id:2,updated_at:'',context:{topic:'方向'}}),'方向');
  assert.equal(noteStatus('exported'),'已导出');assert.equal(noteStatus('reviewed'),'已检查');assert.equal(noteStatus('unknown'),'草稿');
});
test('same-origin image IDs and safe source references only',()=>{
  assert.equal(safeNoteMedia('/api/studio/images/a-b_c'),'\/api/studio/images/a-b_c');
  assert.equal(safeNoteMedia('javascript:alert(1)'),'');assert.equal(safeNoteMedia('data:image/svg+xml,test'),'');
  assert.equal(safeNoteMedia('https://name:password@example.com/a.png'),'');
  assert.equal(safeReferenceLink('https://www.xiaohongshu.com/explore/abc'),'https://www.xiaohongshu.com/explore/abc');
  assert.equal(safeReferenceLink('http://example.com'),'');assert.equal(safeReferenceLink('https://name@example.com'),'');
  assert.equal(urlOnlyReference(' https://xhslink.cn/o/abc  '),true);assert.equal(urlOnlyReference('我想聊聊开家长会'),false);
});
test('render fingerprint contains all drawing inputs, including style label and draft identity',()=>{
  const content=make(),key=contentImageKey(content,'话题','教程',1);
  assert.notEqual(key,contentImageKey(content,'话题','经验分享',1));assert.notEqual(key,contentImageKey(content,'话题','教程',2));
  assert.notEqual(key,contentImageKey({...content,palette:'rose'},'话题','教程',1));
  assert.equal(key,contentImageKey({...content,body:'只修改正文'},'话题','教程',1));
});
test('page illustration invalidation matches server without discarding it on body-only revisions',()=>{
  const original=make();
  assert.equal(invalidateNoteImages(original,{...original,body:'新正文'}).pages[0].image_id,'image-1');
  assert.equal(invalidateNoteImages(original,{...original,palette:'sand'}).pages[0].image_id,'');
  for(const key of ['heading','text','visual_prompt','material_id']){
    const next={...original,pages:[{...original.pages[0],[key]:'修改值'}]};assert.equal(invalidateNoteImages(original,next).pages[0].image_id,'',key);
  }
  const removed={...original,pages:[{...original.pages[0],image_id:''}]};assert.equal(invalidateNoteImages(original,removed).pages[0].image_id,'');
  assert.equal(original.pages[0].image_id,'image-1');
});

function installCanvas(){
  const drawn=[];const context={font:'20px sans-serif',measureText(text){const size=Number(this.font.match(/(\d+(?:\.\d+)?)px/)?.[1]||20);return {width:Array.from(text).length*size};},fillText(text){drawn.push(text);}};
  for(const key of ['save','restore','translate','scale','beginPath','roundRect','fill','fillRect','ellipse','stroke','moveTo','lineTo','bezierCurveTo','clip','drawImage'])context[key]=()=>{};
  const prior={document:globalThis.document,window:globalThis.window,Image:globalThis.Image};
  globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>context,toDataURL:()=> 'data:image/png;base64,cG5n'})};
  globalThis.window={setTimeout,clearTimeout};globalThis.Image=class{naturalWidth=900;naturalHeight=1200;set src(value){queueMicrotask(()=>this.onload?.());}};
  return {drawn,restore(){for(const key of Object.keys(prior)){if(prior[key]===undefined)delete globalThis[key];else globalThis[key]=prior[key];}}};
}
test('canvas adapts a long title and illustrated body without quietly cutting either',async()=>{
  const mock=installCanvas();try{
    const page={heading:'题'.repeat(48),text:'文'.repeat(180),material_id:'',image_id:'image-1'};
    assert.match(await composeNotePage(page,{index:0,palette:'sage',topic:'话题',imageUrl:'/api/studio/images/image-1'}),/^data:image\/png/);
    assert.equal(mock.drawn.filter(value=>/^题+$/.test(value)).join('').length,48);
    assert.equal(mock.drawn.filter(value=>/^文+$/.test(value)).join('').length,180);
  }finally{mock.restore();}
});
test('unrenderable title or body stops rendering so export cannot silently truncate',async()=>{
  const mock=installCanvas();try{
    await assert.rejects(composeNotePage({heading:'题'.repeat(200),text:'正文',material_id:''},{index:0,palette:'rose',topic:'话题'}),/超出画面/);
    await assert.rejects(composeNotePage({heading:'标题',text:Array(40).fill('每一行').join('\n'),material_id:''},{index:0,palette:'sage',topic:'话题',imageUrl:'/api/studio/images/x'}),/要点太多/);
    await assert.rejects(composeNotePage({heading:'标题',text:Array(40).fill('每一行').join('\n'),material_id:''},{index:1,palette:'sand',topic:'话题'}),/超出画面/);
  }finally{mock.restore();}
});
