import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

const root=new URL('../frontend/src/',import.meta.url);
const files=readdirSync(root).filter(name=>/\.(?:ts|tsx)$/.test(name));

test('frontend source never uses browser-native confirm, prompt, or alert dialogs',()=>{
  const offenders=[];
  for(const file of files){
    const source=readFileSync(new URL(file,root),'utf8');
    if(/\bwindow\s*\.\s*(?:confirm|prompt|alert)\s*\(|(?<![\w.])(?:confirm|prompt|alert)\s*\(/.test(source))offenders.push(file);
  }
  assert.deepEqual(offenders,[]);
});

test('all in-app navigation guards use the shared custom dialog coordinator',()=>{
  const combined=files.map(file=>readFileSync(new URL(file,root),'utf8')).join('\n');
  assert.doesNotMatch(combined,/radar-before-navigate/);
  assert.match(combined,/registerNavigationGuard/);
  assert.match(combined,/ConfirmDialogHost/);
  assert.match(combined,/beforeunload/,'browser close and reload protection remains intentionally native');
});
