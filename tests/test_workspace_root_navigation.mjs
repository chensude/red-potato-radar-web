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
const rememberDraft=extract('function rememberDraft');
const compiledRememberDraft=transformSync('remember-draft.ts',rememberDraft).code;
const fixture=`
function createHarness(tab,route,stored){
  let selected=route;
  const pushes=[];
  const user={id:'user-1'};
  const navigationSequence={current:0},historyIndex={current:0},currentRoute={current:route};
  const confirmNavigation=()=>Promise.resolve(true);
  const sessionStorage={getItem:key=>key.endsWith(':'+stored.page)?JSON.stringify(stored):null};
  const routeHash=value=>'#'+JSON.stringify(value);
  const location={hash:routeHash(route)};
  const history={pushState(_state,_title,hash){pushes.push(hash);location.hash=hash;}};
  const setNoteProfile=()=>{};
  const setDialog=()=>{};
  const setSelected=()=>{};
  const setRoute=value=>{selected=value;};
  ${navigate}
  return {navigate,result:()=>selected,pushes,settle:()=>Promise.resolve()};
}`;
const compiled=transformSync('navigation-harness.ts',fixture).code;
const context=vm.createContext({});vm.runInContext(compiled,context);
const plain=value=>JSON.parse(JSON.stringify(value));

test('returning to the current history entry invalidates a pending navigation decision',()=>{
  const start=source.indexOf('const changed=()=>');
  const end=source.indexOf("window.addEventListener('hashchange'",start);
  const changed=source.slice(start,end);
  assert.ok(changed.indexOf('++navigationSequence.current')<changed.indexOf('nextHash===currentHash'),changed);
});

test('remembering a note preserves the indexed browser-history entry',()=>{
  const currentRoute={current:{page:'content',product:'product-1'}};
  const historyIndex={current:4};
  const routeHash=value=>'#'+JSON.stringify(value);
  const replacements=[];
  const history={state:{__radarIndex:4,scrollY:320},replaceState(state,_title,hash){this.state=state;replacements.push({state,hash});}};
  let route=currentRoute.current;
  const setRoute=value=>{route=value;};
  const context=vm.createContext({currentRoute,historyIndex,routeHash,history,setRoute});
  vm.runInContext(`${compiledRememberDraft}; rememberDraft(3);`,context);
  assert.deepEqual(plain(history.state),{__radarIndex:4,scrollY:320});
  assert.deepEqual(plain(route),{page:'content',product:'product-1',note:3});
  assert.equal(replacements.length,1);
});

test('top-level product navigation always opens the root list, even when a product was remembered',async()=>{
  const remembered={page:'content',product:'remembered-product',note:3};
  const crossPage=context.createHarness('home',{page:'home'},remembered);
  crossPage.navigate('content');
  await crossPage.settle();
  assert.deepEqual(plain(crossPage.result()),{page:'content'});

  const samePage=context.createHarness('assets',{page:'assets',product:'open-product'},{page:'assets',product:'remembered-product'});
  samePage.navigate('assets');
  await samePage.settle();
  assert.deepEqual(plain(samePage.result()),{page:'assets'});
  assert.equal(samePage.pushes.length,1,'same-page root navigation must clear the product hash');
});

test('explicit product navigation still opens the selected project',async()=>{
  const app=context.createHarness('home',{page:'home'},{page:'assets',product:'remembered-product'});
  app.navigate('assets',{product:'chosen-product'});
  await app.settle();
  assert.deepEqual(plain(app.result()),{page:'assets',product:'chosen-product'});
});
