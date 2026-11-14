import test from 'node:test';
import assert from 'node:assert/strict';
import { fileFormat, formatLabel, matchesProduct, productFormats, replaceLibraryProduct, validateProductFiles } from '../frontend/src/productLibraryData.ts';

const item={id:'one',title:'家长会套件',audience:'小学班主任',material_count:2,formats:['pptx','pdf'],file_names:['家长会.PPTX','逐页讲稿.pdf']};

test('format filters rely on actual files, not words in product names',()=>{
  assert.equal(matchesProduct(item,'slides',''),true);
  assert.equal(matchesProduct(item,'documents',''),true);
  assert.equal(matchesProduct(item,'images',''),false);
  assert.equal(matchesProduct({...item,title:'PPT 课件',formats:['png']},'slides',''),false);
  assert.equal(matchesProduct({...item,formats:['png']},'images',''),true);
  assert.equal(matchesProduct({...item,material_count:0},'all',''),false);
});

test('search finds saved filenames and ignores whitespace and case',()=>{
  assert.equal(matchesProduct(item,'all','  逐页讲稿.PDF '),true);
  assert.equal(matchesProduct(item,'all','班主任'),true);
  assert.equal(matchesProduct(item,'all','不存在'),false);
});

test('missing format metadata is derived only from filenames',()=>{
  assert.equal(fileFormat('handbook.V2.PDF'),'pdf');
  assert.equal(fileFormat('no extension'),'');
  assert.deepEqual(productFormats({file_names:['one.PPTX','two.pptx','three.png']}),['pptx','png']);
  assert.equal(formatLabel({}), '资料文件');
  assert.equal(formatLabel({formats:['.PDF','pdf','png']}),'PDF + PNG');
});

test('last removed file removes library entry without altering other products',()=>{
  const other={...item,id:'two',title:'另一份资料'};
  const original=[item,other];
  assert.deepEqual(replaceLibraryProduct(original,{...item,material_count:0}),[other]);
  assert.equal(original.length,2);
  assert.deepEqual(replaceLibraryProduct(original,{...item,title:'新名称'}).map(value=>value.id),['one','two']);
  assert.deepEqual(replaceLibraryProduct([item],other).map(value=>value.id),['two','one']);
});

test('atomic import validates every file and requires at least one',()=>{
  assert.match(validateProductFiles([]),/至少/);
  assert.match(validateProductFiles([{name:'合法.pdf',size:100},{name:'空.pdf',size:0}]),/空文件/);
  assert.match(validateProductFiles([{name:'坏.exe',size:100}]),/支持/);
  assert.match(validateProductFiles([{name:'..\\不安全.pdf',size:100}]),/文件名/);
  assert.equal(validateProductFiles([{name:'家长会.PPTX',size:100},{name:'样张.webp',size:120}]),'');
});

test('import limits match server: 20 files, 8 MiB each, 24 MiB combined',()=>{
  const file={name:'file.pdf',size:8*1024*1024};
  assert.equal(validateProductFiles([file,file,file]),'');
  assert.match(validateProductFiles([file,file,file,{...file,size:1}]),/24 MB/);
  assert.match(validateProductFiles([{...file,size:file.size+1}]),/8 MB/);
  assert.equal(validateProductFiles(Array.from({length:20},()=>({...file,size:100}))), '');
  assert.match(validateProductFiles(Array.from({length:21},()=>({...file,size:100}))),/20 个/);
});

test('incremental upload validates remaining product capacity separately',()=>{
  const file={name:'file.pdf',size:1024};
  assert.equal(validateProductFiles([file],false,Array.from({length:99},()=>file)),'');
  assert.match(validateProductFiles([file],false,Array.from({length:100},()=>file)),/100 个/);
  assert.match(validateProductFiles([file],false,[{name:'existing',size:200*1024*1024}]),/200 MB/);
});
