import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';

const source=readFileSync(new URL('../frontend/src/MemberManagement.tsx',import.meta.url),'utf8');
const code=transformSync('MemberManagement.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');
function mount(){
  const member={id:2,username:'friend',role:'member',disabled:0,workspace:{id:'friend-workspace',name:'friend'}};
  const states=[[member]],calls=[];let index=0;
  const context=vm.createContext({
    React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useState:initial=>{const slot=index++;if(!(slot in states))states[slot]=initial;return[states[slot],value=>{states[slot]=typeof value==='function'?value(states[slot]):value;}];},
    useEffect:()=>{},api:async(path,body)=>{calls.push({path,body});return path==='/admin/members'?{users:[member]}:{invitations:[]};},
    dateTime:value=>value,Modal:'dialog',Copy:'icon',KeyRound:'icon',Plus:'icon',Search:'icon',Users:'icon',
    confirmAction:async()=>true,location:{origin:'https://example.test'},copyText:async()=>true,
  });
  vm.runInContext(code,context);
  const render=()=>{index=0;return context.MemberManagement({userId:1,notify:()=>{},report:error=>{throw error;}});};
  return {render,calls};
}

test('member list and editor manage access only, not personal API budgets',async()=>{
  const ui=mount();let tree=ui.render();
  assert.doesNotMatch(text(tree),/今日文字|绘图|额度/);
  walk(tree).find(node=>node.type==='button'&&text(node)==='管理').props.onClick();
  tree=ui.render();const modal=walk(tree).find(node=>node.type==='dialog');
  assert.ok(modal);assert.match(text(modal),/角色.*停用账号.*保存设置.*新密码.*重置密码/);
  assert.doesNotMatch(text(modal),/管理员的 AI|每日|额度/);
  assert.equal(walk(modal).filter(node=>node.type==='input'&&node.props.type==='number').length,0);
  await walk(modal).find(node=>node.type==='button'&&text(node)==='保存设置').props.onClick();
  const saved=ui.calls.find(call=>call.path==='/admin/members/update');
  assert.deepEqual(JSON.parse(JSON.stringify(saved.body)),{id:2,role:'member',disabled:false});
});

test('ordinary editors keep token settings while team management requires the platform admin role',()=>{
  const app=readFileSync(new URL('../frontend/src/App.tsx',import.meta.url),'utf8');
  const settings=readFileSync(new URL('../frontend/src/SettingsView.tsx',import.meta.url),'utf8');
  assert.match(app,/const admin=user\?\.can_edit\?\?user\?\.role==='admin'/);
  assert.match(app,/systemAdmin=\{user\.role==='admin'\}/);
  assert.match(settings,/admin&&pane==='notes'.*TikHub 采集接口/);
  assert.match(settings,/admin&&pane==='ai'.*APIMart 文字模型/);
  assert.match(settings,/id!=='team'\|\|systemAdmin/);
  assert.doesNotMatch(source,/shared_ai|ai_daily_limit|image_daily_limit|usage_today/);
});
