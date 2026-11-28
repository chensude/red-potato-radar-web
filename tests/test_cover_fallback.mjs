import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';
import * as helpers from '../frontend/src/discoveryWorkspaceHelpers.ts';

const source=readFileSync(new URL('../frontend/src/DiscoveryWorkspace.tsx',import.meta.url),'utf8');
const compiled=transformSync('cover-test.tsx',source.replace(/^import .*;\r?\n/gm,'').replace(/export default /g,''),{jsx:{runtime:'classic'}}).code;
const children=node=>Array.isArray(node)?node.flatMap(children):node&&typeof node==='object'?[node,...children(node.props?.children)]:[];

function mount(initial){
  let cursor=0,pending=true,tree,props=initial;
  const slots=[],effects=[];
  const context=vm.createContext({...helpers,FileImage:'FileImage',lazy:()=> 'CourseCalendar',
    React:{createElement:(type,props,...nodes)=>({type,props:{...props,children:nodes}}),Fragment:'fragment'},
    useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;pending=true;}];},
    useEffect:(run,deps)=>{const i=cursor++,old=slots[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))effects.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:run()};});},
  });
  vm.runInContext(compiled,context);
  function render(){let loops=0;while(pending){assert.ok(++loops<15);pending=false;cursor=0;tree=context.Cover(props);for(const run of effects.splice(0))run();}}
  render();
  return{nodes:()=>children(tree),remote:()=>children(tree).find(n=>n.type==='img'&&n.props.className?.startsWith('dw-cover-source')),render,props(value){props=value;pending=true;render();}};
}
const one={url:'https://sns-img.xhscdn.com/first.jpg',kind:'note',source_id:'n1'};
const two={url:'https://sns-img.xhscdn.com/second.jpg',kind:'note',source_id:'n2'};
const initial={title:'研究方向',candidates:[one,two],illustration:'/starter-covers/classroom-decor.webp',illustrationTone:'blue'};

test('failed source image switches to next saved candidate and removes illustration after load',()=>{
  const app=mount(initial);
  assert.equal(app.remote().props.src,one.url);
  app.remote().props.onError();app.render();
  assert.equal(app.remote().props.src,two.url);
  app.remote().props.onLoad();app.render();
  assert.match(app.remote().props.className,/is-loaded/);
  assert.equal(app.nodes().some(n=>n.props?.className==='dw-cover-illustration'),false);
});

test('all failed sources leave a labelled local illustration rather than a grey blank card',()=>{
  const app=mount(initial);
  app.remote().props.onError();app.render();app.remote().props.onError();app.render();
  assert.equal(app.remote(),undefined);
  assert.ok(app.nodes().some(n=>n.type==='img'&&n.props.src===initial.illustration));
  assert.ok(app.nodes().some(n=>n.props?.className==='dw-cover-origin'));
  assert.ok(app.nodes().some(n=>n.props?.className==='dw-fallback-keyword'&&n.props.children.includes(initial.title)));
  assert.equal(app.nodes().some(n=>n.props?.className==='dw-cover-empty'),false);
});

test('null cover is immediately illustrated without a network request for fake source imagery',()=>{
  const app=mount({...initial,src:null,candidates:[]});
  assert.equal(app.remote(),undefined);
  assert.ok(app.nodes().some(n=>n.type==='img'&&n.props.src.startsWith('/starter-covers/')));
});

test('changed source choices restart from the first candidate',()=>{
  const app=mount(initial);app.remote().props.onError();app.render();
  app.props({...initial,candidates:[two]});
  assert.equal(app.remote().props.src,two.url);
  app.remote().props.onLoad();app.render();
  assert.match(app.remote().props.className,/is-loaded/);
});

test('benchmark cover remains labelled as product rather than pretending to be a note',()=>{
  const app=mount({...initial,candidates:[{...one,kind:'product'}]});
  app.remote().props.onLoad();app.render();
  assert.ok(app.nodes().some(n=>n.props?.className==='dw-cover-origin'&&n.props.children.includes('对标商品')));
});
