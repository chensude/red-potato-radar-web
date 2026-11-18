import test from 'node:test';
import assert from 'node:assert/strict';
import {coverOptions,directionIllustration,directionVisual,discoverySeeds,inferDiscoveryCategory,isActiveResearch,researchCoverageText,safeImageUrl,safeNoteUrl,sourceAuthorCount,summarizeDemand} from '../frontend/src/discoveryWorkspaceHelpers.ts';

test('cover choices preserve source metadata, deduplicate and reject executable URLs',()=>{
  const a={url:'https://sns-img.xhscdn.com/a.jpg',kind:'product',source_id:'p1'};
  assert.deepEqual(coverOptions(a.url,[{url:'javascript:alert(1)',kind:'note',source_id:'bad'},a,a]),[a]);
  assert.equal(coverOptions(null,Array.from({length:30},(_,i)=>({...a,url:`https://sns-img.xhscdn.com/${i}.jpg`}))).length,12);
  assert.deepEqual(coverOptions(null),[]);
});

test('missing covers use reusable local topic art, not paid requests or invented product images',()=>{
  assert.equal(directionIllustration('亲子研学手册'),'/starter-covers/family-study.webp');
  assert.equal(directionIllustration('家长会PPT'),'/starter-covers/parent-meeting.webp');
  assert.ok(directionIllustration('用英语讲好中国故事').startsWith('/starter-covers/'));
});

test('research directions receive stable, topic-aware fallback visuals instead of one repeated image',()=>{
  const craft=directionVisual('脆皮捏捏','one');
  const classroom=directionVisual('教室环创素材','two');
  const geography=directionVisual('初中地理交互课件','three');
  assert.equal(craft.src,'/starter-covers/paper-craft.webp');
  assert.equal(classroom.src,'/starter-covers/classroom-decor.webp');
  assert.notEqual(geography.src,classroom.src);
  assert.deepEqual(directionVisual('初中地理交互课件','three'),geography);
  assert.match(craft.tone,/^(sage|blue|peach|sand|lilac|mint)$/);
});

test('demand chart deduplicates comment references per label and across repeated sources',()=>{
  const base={kind:'comment',label:'可编辑版本',quote:'有可编辑版本吗',comment_id:'c1',note_id:'n1'};
  const result=summarizeDemand([base,{...base},{...base,label:'配套内容'},{...base,comment_id:'c2'},
    {...base,note_id:'n2'},{...base,kind:'metric'},{...base,comment_id:null},{...base,quote:' '}]);
  assert.deepEqual(result.groups,[{label:'可编辑版本',count:3},{label:'配套内容',count:1}]);
  assert.equal(result.comments.length,3);
});

test('purchase wording mentions remain separate from requests and never claim orders or intent',()=>{
  const make=(id,quote)=>({kind:'comment',label:'资料需求',quote,comment_id:id,note_id:'n1'});
  const result=summarizeDemand([make('c1','求课件'),make('c2','有偿，多少钱'),make('c3','免费分享链接有吗'),make('c4','好看'),make('c5','这个收费吗'),make('c6','不想买'),make('c7','不收费')]);
  assert.equal(result.requests,2);
  assert.equal(result.purchaseMentions,4);
  assert.equal(result.comments.length,7);
  assert.equal('orders' in result,false);
  assert.equal('purchaseIntent' in result,false);
});

test('distinct source authors use platform identity before nickname',()=>{
  assert.equal(sourceAuthorCount([{author_id:'one',author_name:'老师'},{author_id:'two',author_name:'老师'},{author_id:'one',author_name:'老师改名了'},{author_name:'独立作者'},{author_name:''}]),3);
});

test('bounded conclusion coverage distinguishes analyzed from all saved sources',()=>{
  const coverage={searched:20,selected:4,completed:4,comments:100,authors:4,prior_sources:4,note_ids:['a','b','c','d','e','f','g','h'],total_linked_sources:17,truncated:true};
  assert.equal(researchCoverageText(coverage),'本次结论基于 8 篇（含 4 篇历史依据） · 已收录 17 篇');
  assert.equal(researchCoverageText({...coverage,prior_sources:0,note_ids:['a','b'],total_linked_sources:2,truncated:false}),'本次结论基于 2 篇');
});

test('note source links cannot execute scripts or lead to impersonator hosts',()=>{
  const id='a'.repeat(24),canonical='https://www.xiaohongshu.com/explore/'+id;
  assert.equal(safeNoteUrl(id,'javascript:alert(1)'),canonical);
  assert.equal(safeNoteUrl(id,'https://xiaohongshu.com.evil.example/x'),canonical);
  assert.equal(safeNoteUrl(id,'https://username@www.xiaohongshu.com/x'),canonical);
  assert.equal(safeNoteUrl('not-a-note','https://evil.example/x'),'');
  assert.equal(safeNoteUrl(id,canonical),canonical);
});

test('source imagery accepts only credential-free HTTP media',()=>{
  assert.equal(safeImageUrl('javascript:alert(1)'),'');
  assert.equal(safeImageUrl('data:image/svg+xml,test'),'');
  assert.equal(safeImageUrl('https://username:secret@example.com/image.jpg'),'');
  assert.equal(safeImageUrl('https://image.example.com/real-cover.jpg'),'https://image.example.com/real-cover.jpg');
  assert.equal(safeImageUrl(null),'');
});

test('starter ideas contain no fabricated performance data',()=>{
  for(const seed of discoverySeeds){
    assert.ok(seed.title&&seed.scene&&seed.format);
    assert.equal('sold' in seed,false);
    assert.equal('growth' in seed,false);
    assert.equal('score' in seed,false);
  }
  assert.equal(inferDiscoveryCategory('家长会 PPT'),'教师教育');
  assert.equal(inferDiscoveryCategory('结构化面试资料'),'职场办公');
  assert.equal(inferDiscoveryCategory('亲子手抄报'),'亲子手工');
});

test('only unfinished persisted jobs count as active',()=>{
  assert.equal(isActiveResearch('queued'),true);
  assert.equal(isActiveResearch('running'),true);
  assert.equal(isActiveResearch('analyzing'),true);
  assert.equal(isActiveResearch('done'),false);
  assert.equal(isActiveResearch('error'),false);
  assert.equal(isActiveResearch(undefined),false);
});
