import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';

const source=readFileSync(new URL('../frontend/src/App.tsx',import.meta.url),'utf8');
function extract(name){
  const start=source.indexOf(name);assert.notEqual(start,-1,`${name} must exist`);
  const open=source.indexOf('){',start)+1;assert.ok(open>0,`${name} body must exist`);let depth=0;
  for(let i=open;i<source.length;i++){
    if(source[i]==='{')depth++;
    else if(source[i]==='}'&&--depth===0)return source.slice(start,i+1);
  }
  throw new Error(`could not extract ${name}`);
}
const navigate=extract('function navigate');
const fixture=`
function createHarness(tab,route,stored){
  let selected=route;
  const pushes=[];
  const user={id:'user-1'};
  const window={dispatchEvent:()=>true};
  class Event { constructor(type,options){this.type=type;this.options=options;} }
  const sessionStorage={getItem:key=>key.endsWith(':'+stored.page)?JSON.stringify(stored):null};
  const routeHash=value=>'#'+JSON.stringify(value);
  const location={hash:routeHash(route)};
  const history={pushState(_state,_title,hash){pushes.push(hash);location.hash=hash;}};
  const setNoteProfile=()=>{};
  const setDialog=()=>{};
  const setSelected=()=>{};
  const setRoute=value=>{selected=value;};
  ${navigate}
  return {navigate,result:()=>selected,pushes};
}`;
const compiled=transformSync('navigation-harness.ts',fixture).code;
const context=vm.createContext({});vm.runInContext(compiled,context);
const plain=value=>JSON.parse(JSON.stringify(value));

test('top-level product navigation always opens the root list, even when a product was remembered',()=>{
  const remembered={page:'content',product:'remembered-product',note:3};
  const crossPage=context.createHarness('home',{page:'home'},remembered);
  crossPage.navigate('content');
  assert.deepEqual(plain(crossPage.result()),{page:'content'});

  const samePage=context.createHarness('assets',{page:'assets',product:'open-product'},{page:'assets',product:'remembered-product'});
  samePage.navigate('assets');
  assert.deepEqual(plain(samePage.result()),{page:'assets'});
  assert.equal(samePage.pushes.length,1,'same-page root navigation must clear the product hash');
});

test('explicit product navigation still opens the selected project',()=>{
  const app=context.createHarness('home',{page:'home'},{page:'assets',product:'remembered-product'});
  app.navigate('assets',{product:'chosen-product'});
  assert.deepEqual(plain(app.result()),{page:'assets',product:'chosen-product'});
});
