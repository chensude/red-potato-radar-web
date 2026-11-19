import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from '../frontend/node_modules/rolldown/dist/utils-index.mjs';

const source=readFileSync(new URL('../frontend/src/MemberManagement.tsx',import.meta.url),'utf8');
const code=transformSync('MemberManagement.tsx',source.replace(/^import .*;\r?\n/gm,'').replace('export default ',''),{jsx:{runtime:'classic'}}).code;
const walk=node=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'?[node,...walk(node.props?.children)]:[];
const text=node=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props.children):String(node??'');
function mount(invites=[]){
  const member={id:2,username:'friend',role:'member',disabled:0,workspace:{id:'friend-workspace',name:'friend'}};
  const states=[[member],invites,'',1,null,'','',false,'',false],calls=[];let index=0;
  const context=vm.createContext({
    React:{createElement:(type,props,...children)=>({type,props:{...props,children}})},
    useState:initial=>{const slot=index++;if(!(slot in states))states[slot]=initial;return[states[slot],value=>{states[slot]=typeof value==='function'?value(states[slot]):value;}];},
    useEffect:()=>{},api:async(path,body)=>{calls.push({path,body});return path==='/admin/members'?{users:[member]}:path.endsWith('/link')||path.endsWith('/reissue')?{code:'preview-invite-code'}:{invitations:invites};},
    dateTime:value=>value,Modal:'dialog',Copy:'icon',KeyRound:'icon',Plus:'icon',Search:'icon',Users:'icon',
    confirmAction:async()=>true,location:{origin:'https://example.test'},copyText:async value=>{calls.push({copied:value});return true;},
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

test('invitation rows have identity, dates, creator, recipient and explicit actions',async()=>{
  const item={id:'aabbcc112233',created_at:'2026-01-01',expires_at:'2099-01-01',creator_name:'owner',used_by:null,used_by_name:null,revoked:0,can_copy:1};
  const ui=mount([item,{...item,id:'used445566',used_by:7,used_by_name:'小林'},{...item,id:'legacy778899',can_copy:0},{...item,id:'expired123456',expires_at:'2000-01-01'}]);
  const tree=ui.render();assert.match(text(tree),/邀请记录4.*创建时间.*到期时间/);
  const rows=walk(tree).filter(node=>node.props?.className==='mm-invite-row');
  assert.equal(rows.length,4);assert.match(text(rows[0]),/邀请 112233待使用.*2026-01-01owner.*2099-01-01.*复制链接.*撤销/);
  assert.match(text(rows[1]),/已使用.*使用人：小林/);
  assert.equal(walk(rows[1]).filter(node=>node.type==='button').length,0);
  assert.match(text(rows[2]),/换新链接/);assert.match(text(rows[3]),/已过期/);
  await walk(rows[0]).find(node=>node.type==='button'&&text(node).includes('复制链接')).props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls.find(call=>call.path?.endsWith('/link')).body)),{id:item.id});
  assert.equal(ui.calls.find(call=>call.copied)?.copied,'https://example.test/?invite=preview-invite-code');
});

test('empty invitation history is explicit instead of a blank card',()=>{
  assert.match(text(mount().render()),/邀请记录0.*暂无邀请/);
});

test('login and registration use one compact form without slogans or duplicate footer links',()=>{
  const app=readFileSync(new URL('../frontend/src/App.tsx',import.meta.url),'utf8');
  const auth=app.slice(app.indexOf('function Auth('),app.indexOf('export default function App'));
  assert.match(auth,/auth-shell auth-simple/);assert.match(auth,/className="auth-tabs"/);
  assert.doesNotMatch(auth,/发现商品机会|捕捉内容趋势|推进验证执行|auth-brand|使用邀请码注册|ArrowRight/);
  const shell=readFileSync(new URL('../frontend/src/WorkspaceShell.tsx',import.meta.url),'utf8');
  assert.match(shell,/<Settings size=\{18\}\/><span>设置<\/span>/);
  assert.doesNotMatch(shell,/设置与数据连接/);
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

test('settings omit help copy and legacy entry sections',()=>{
  const app=readFileSync(new URL('../frontend/src/App.tsx',import.meta.url),'utf8');
  const settings=readFileSync(new URL('../frontend/src/SettingsView.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(settings,/使用帮助|商品笔记采用搜索流方法|航海图文制作教程/);
  assert.doesNotMatch(app,/历史记录与旧版入口|workspace-legacy/);
});
