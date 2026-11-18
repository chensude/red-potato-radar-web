import test from 'node:test';
import assert from 'node:assert/strict';
import {outlineTemplate,parseOutlineMarkdown} from '../frontend/src/outlineImport.ts';

test('the downloadable template imports into editable canonical pages',()=>{
  const pages=parseOutlineMarkdown(outlineTemplate);
  assert.equal(pages.length,3);
  assert.deepEqual(pages.map(page=>page.number),[1,2,3]);
  assert.equal(pages[0].title,'封面标题');
  assert.match(pages[1].body,/要点一/);
  assert.ok(pages.every(page=>page.scene===''&&page.composition===''));
});

test('a Codex document title is ignored when numbered page headings follow',()=>{
  const pages=parseOutlineMarkdown('# 一年级家长会页纲\n说明文字\n\n## 第1页｜开场\n同心陪伴\n\n## 第2页：会前准备\n列出材料');
  assert.deepEqual(pages.map(page=>page.title),['开场','会前准备']);
  assert.deepEqual(pages.map(page=>page.body),['同心陪伴','列出材料']);
});

test('imports reject silent page or content truncation',()=>{
  const tooMany=Array.from({length:41},(_,index)=>`# 第${index+1}页｜标题${index+1}\n正文`).join('\n\n');
  assert.throws(()=>parseOutlineMarkdown(tooMany),/超过40页/);
  assert.throws(()=>parseOutlineMarkdown('# 第1页｜标题\n'),/缺少页面文字/);
  assert.throws(()=>parseOutlineMarkdown('# 第1页｜标题\n'+'字'.repeat(1801)),/超过1800字/);
});
