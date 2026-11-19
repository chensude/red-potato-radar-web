import { useEffect, useState } from 'react';
import { Copy, Save, Trash2, UserPlus } from 'lucide-react';
import { api, dateTime, num } from './api';
import type { Settings, Shop, Member, Job, Status } from './types';
import { Modal } from './components';
import { confirmAction } from './ConfirmDialog';
import { CollectorSettings } from './NoteCollectionShared';
import type { Config, State } from './NoteCollectionShared';
import { AISettings } from './ResearchView';
import MemberManagement from './MemberManagement';

export type SettingsSection='notes'|'ai'|'products'|'team'|'maintenance';
interface Props {report:(e:unknown)=>void;notify:(s:string)=>void;startJob:(j:Job)=>void;userId:number;admin:boolean;systemAdmin?:boolean;multiuser?:boolean;status:Status|null;section:SettingsSection;navigate:(tab:string)=>void}
const sections:[SettingsSection,string][]=[['notes','数据接口'],['ai','AI 分析'],['products','商品与通知'],['team','团队成员'],['maintenance','数据维护']];
export default function SettingsView({report,notify,startJob,userId,admin,systemAdmin=admin,multiuser=false,status,section,navigate}:Props){
  const [pane,setPane]=useState<SettingsSection>(admin?section:'maintenance');
  const [cfg,setCfg]=useState<Settings|null>(null),[collector,setCollector]=useState<Config|null>(null),[shops,setShops]=useState<Shop[]>([]),[users,setUsers]=useState<Member[]>([]);
  const [webhook,setWebhook]=useState(''),[clearWebhook,setClearWebhook]=useState(false),[newUser,setNewUser]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{setPane(admin?section:'maintenance');},[section,admin]);
  async function load(){if(!admin)return;setError('');try{const [c,s,n]=await Promise.all([api<Settings>('/settings'),api<{shops:Shop[]}>('/shops'),api<State>('/xhs/status')]);setCfg(c);setShops(s.shops);setCollector(n.config);}catch(e){setError(e instanceof Error?e.message:String(e));}}
  useEffect(()=>{void load();if(systemAdmin&&!multiuser)api<{users:Member[]}>('/users').then(value=>setUsers(value.users)).catch(report);},[admin,systemAdmin,multiuser]);
  const change=<K extends keyof Settings>(k:K,v:Settings[K])=>setCfg(c=>c?{...c,[k]:v}:null);
  async function save(){if(!cfg)return;setBusy(true);try{await api('/settings',{...cfg,wecom_webhook:webhook,clear_webhook:clearWebhook});setWebhook('');setClearWebhook(false);await load();notify('设置已保存');}catch(e){report(e);}finally{setBusy(false);}}
  async function action(path:string,body:object={}){try{startJob(await api<Job>(path,body));}catch(e){report(e);}}
  async function addMember(form:HTMLFormElement){setBusy(true);try{const f=new FormData(form);await api('/users-create',{username:f.get('username'),password:f.get('password'),role:f.get('role')});setNewUser(false);await load();notify('成员已创建');}catch(e){report(e);}finally{setBusy(false);}}
  async function remove(u:Member){if(!await confirmAction(`成员“${u.username}”将被永久删除，其现有登录会立即失效。`,{title:'删除团队成员？',confirmLabel:'删除成员',tone:'danger'}))return;try{await api('/users-delete',{id:u.id,confirm:true});setUsers(all=>all.filter(x=>x.id!==u.id));notify('成员已删除');}catch(e){report(e);}}
  async function cleanup(){if(!await confirmAction('将清理90天前的快照和30天前的日志；每个商品只保留一条更早基线。操作无法撤销。',{title:'清理历史数据？',confirmLabel:'确认清理',tone:'danger'}))return;await action('/cleanup',{confirm:true});}
  async function copy(){if(!cfg)return;try{await navigator.clipboard.writeText(JSON.stringify(cfg.mcp,null,2));notify('配置已复制');}catch{notify('请选中下方配置手动复制');}}
  return <section className="settings-hub" aria-label="设置">
    {admin&&<div className="settings-section-tabs" role="tablist" aria-label="设置分类">{sections.filter(([id])=>id!=='team'||systemAdmin).map(([id,label])=><button role="tab" aria-selected={pane===id} key={id} disabled={busy} onClick={()=>setPane(id)}>{label}</button>)}</div>}
    {error&&<p className="creator-error" role="alert">{error}<button onClick={()=>void load()}>重试</button></p>}
    <div className="settings-body">
      {admin&&pane==='notes'&&<div className="card"><h3>TikHub 采集接口</h3>{collector?<CollectorSettings cfg={collector} close={()=>{}} embedded saved={()=>{notify('采集设置已保存');void load();}}/>:<p>正在读取设置…</p>}</div>}
      {admin&&pane==='ai'&&<div className="card"><h3>APIMart 文字模型</h3><AISettings embedded close={()=>{}} saved={()=>notify('AI 设置已保存')} report={report}/></div>}
      {admin&&pane==='products'&&cfg&&<form className="settings-product-form" onSubmit={e=>{e.preventDefault();void save();}}>
        <div className="card"><h3>商品采集</h3><div className="form-grid"><label>采集周期 · 分钟<input type="number" min={1} max={1440} value={cfg.interval} onChange={e=>change('interval',Number(e.target.value))}/></label></div>
          <details><summary>采集与验证选项</summary><div className="form-grid"><label>随机间隔最小值 · 秒<input type="number" min="0.1" max={60} step="0.1" value={cfg.delay_min} onChange={e=>change('delay_min',Number(e.target.value))}/></label><label>随机间隔最大值 · 秒<input type="number" min="0.1" max={60} step="0.1" value={cfg.delay_max} onChange={e=>change('delay_max',Number(e.target.value))}/></label></div><p>周期按上海自然时间边界对齐，须能整除1440分钟。</p><label className="checkbox-label"><input type="checkbox" checked={cfg.visible_fallback} onChange={e=>change('visible_fallback',e.target.checked)}/>启用服务端可见浏览器兜底</label><button type="button" onClick={()=>void action('/verification')}>在服务端处理浏览器验证</button></details>
        </div>
        <div className="card"><h3>企业微信通知</h3><label className="checkbox-label"><input type="checkbox" checked={cfg.wecom_enabled} onChange={e=>change('wecom_enabled',e.target.checked)}/>启用店铺销量通知</label>
          <label>机器人 Webhook<input type="password" autoComplete="off" value={webhook} onChange={e=>setWebhook(e.target.value)} placeholder={cfg.webhook_saved?'已保存，留空保留原值':'填写机器人 Webhook'}/></label>
          {cfg.webhook_saved&&<label className="checkbox-label"><input type="checkbox" checked={clearWebhook} onChange={e=>setClearWebhook(e.target.checked)}/>清除已保存 Webhook</label>}
          <details><summary>通知店铺 · 已选 {cfg.notify_shops.length} 家</summary><div className="shop-picker">{shops.map(s=><label key={s.id}><input type="checkbox" checked={cfg.notify_shops.includes(s.id)} onChange={e=>change('notify_shops',e.target.checked?[...cfg.notify_shops,s.id]:cfg.notify_shops.filter(id=>id!==s.id))}/>{s.name}</label>)}</div><button type="button" onClick={()=>void action('/wecom-test')}>使用已保存设置发送测试</button></details>
        </div><button className="primary" disabled={busy}><Save size={15}/>{busy?'正在保存…':'保存商品与通知设置'}</button>
      </form>}
      {systemAdmin&&pane==='team'&&(multiuser?<MemberManagement userId={userId} notify={notify} report={report}/>:<div className="card"><div className="settings-card-heading"><h3>团队成员</h3><button onClick={()=>setNewUser(true)}><UserPlus size={15}/>添加成员</button></div><div className="member-list">{users.map(u=><div className="member-row" key={u.id}><div><strong>{u.username}</strong><small>{u.role==='admin'?'管理员':'只读成员'}</small></div>{u.id!==userId?<button className="icon-button danger-text" aria-label={'删除成员 '+u.username} onClick={()=>void remove(u)}><Trash2 size={14}/></button>:<span className="badge">当前账号</span>}</div>)}</div></div>)}
      {pane==='maintenance'&&<div className="card"><h3>运行与数据</h3><dl className="maintenance-stats"><div><dt>已保存快照</dt><dd>{num(status?.usage.snapshots)}</dd></div><div><dt>数据占用</dt><dd>{status?(status.usage.bytes/1048576).toFixed(2)+' MB':'—'}</dd></div><div><dt>下次商品采集</dt><dd>{dateTime(status?.next_run)}</dd></div></dl><button onClick={()=>navigate('logs')}>查看运行日志</button>
        {admin&&<><details><summary>历史商品数据</summary><div className="toolbar"><button onClick={()=>navigate('shops')}>店铺汇总</button><button onClick={()=>navigate('failed')}>失败记录</button><button onClick={()=>navigate('delisted')}>下架档案</button></div></details>
        {!multiuser&&<details><summary>只读 MCP 配置</summary><pre>{JSON.stringify(cfg?.mcp||{},null,2)}</pre><button onClick={()=>void copy()}><Copy size={14}/>复制配置</button></details>}
        <details><summary>清理历史数据</summary><p>保留最近90天快照及每个商品的一条更早基线，日志保留30天。</p><button className="danger" onClick={()=>void cleanup()}>清理历史数据</button></details></>}
      </div>}
    </div>
    <details className="card settings-help"><summary>使用帮助</summary><p>商品笔记采用搜索流方法，每篇围绕一个搜索需求匹配真实商品页。课程默认8篇，工作台按使用需要调整为4篇。</p><p>保存时自动校验标题、正文与标签；导出时再次检查，有问题会提示对应篇目。</p><a href="https://scys.com/activity/10226/course/197?chapterId=14081" target="_blank" rel="noreferrer">航海图文制作教程 ↗</a></details>
    {newUser&&<Modal title="添加团队成员" close={()=>setNewUser(false)}><form className="member-form" onSubmit={e=>{e.preventDefault();void addMember(e.currentTarget);}}><label>用户名<input name="username" minLength={2} maxLength={40} required autoComplete="off"/></label><label>密码<input name="password" type="password" minLength={10} maxLength={256} required autoComplete="new-password"/></label><label>权限<select name="role"><option value="viewer">只读成员</option><option value="admin">管理员</option></select></label><button className="primary" disabled={busy}>创建成员</button></form></Modal>}
  </section>;
}
