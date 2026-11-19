import {useEffect,useState} from 'react';
import {Copy,KeyRound,Plus,Search,Users} from 'lucide-react';
import {api,dateTime} from './api';
import {Modal} from './components';
import {confirmAction} from './ConfirmDialog';
import type {User} from './types';
import './members.css';
import {copyText} from './publishingHelpers';

type Member={id:number;username:string;role:User['role'];disabled:number;workspace:{id:string;name:string}};
type Invite={id:string;created_at:string;expires_at:string;used_by:number|null;revoked:number};
export default function MemberManagement({userId,notify,report}:{userId:number;notify:(text:string)=>void;report:(e:unknown)=>void}){
  const [members,setMembers]=useState<Member[]>([]),[invites,setInvites]=useState<Invite[]>([]),[query,setQuery]=useState(''),[page,setPage]=useState(1);
  const [editing,setEditing]=useState<Member|null>(null),[password,setPassword]=useState(''),[code,setCode]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function load(){try{const [m,i]=await Promise.all([api<{users:Member[]}>('/admin/members'),api<{invitations:Invite[]}>('/admin/invitations')]);setMembers(m.users);setInvites(i.invitations);setError('');}catch(e){setError((e as Error).message);}}
  useEffect(()=>{void load();},[]);useEffect(()=>setPage(1),[query]);
  async function create(){setBusy(true);try{const result=await api<{code:string}>('/admin/invitations/create',{});setCode(result.code);await load();}catch(e){report(e);}finally{setBusy(false);}}
  async function save(){if(!editing)return;setBusy(true);try{await api('/admin/members/update',{id:editing.id,role:editing.role,disabled:!!editing.disabled});setEditing(null);await load();notify('成员设置已保存');}catch(e){report(e);}finally{setBusy(false);}}
  async function reset(){if(!editing||!password)return;if(!await confirmAction('该成员现有登录将立即失效。',{title:'重置密码？',confirmLabel:'重置密码'}))return;setBusy(true);try{await api('/admin/members/password',{id:editing.id,password});setPassword('');notify('密码已重置');}catch(e){report(e);}finally{setBusy(false);}}
  async function open(member:Member){if(!await confirmAction('即将进入“'+member.username+'”的工作区。',{title:'切换工作区',confirmLabel:'进入工作区'}))return;await api('/workspaces/select',{id:member.workspace.id});location.href='/#/assets';location.reload();}
  const filtered=members.filter(m=>m.username.toLowerCase().includes(query.toLowerCase())),pages=Math.max(1,Math.ceil(filtered.length/9)),safePage=Math.min(page,pages);
  return <div className="member-management"><div className="card"><div className="settings-card-heading"><h3><Users size={18}/>成员与邀请</h3><button className="primary" disabled={busy} onClick={()=>void create()}><Plus size={15}/>创建邀请</button></div>
    {error&&<p role="alert">{error}<button onClick={()=>void load()}>重试</button></p>}
    <label className="mm-search"><Search size={16}/><input aria-label="搜索成员" placeholder="搜索成员" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <div className="mm-list">{filtered.slice((safePage-1)*9,safePage*9).map(m=><article key={m.id}><div className="mm-avatar">{m.username.slice(0,1)}</div><div className="mm-info"><strong>{m.username}</strong><small>{m.role==='admin'?'管理员':m.role==='viewer'?'只读成员':'普通成员'} · {m.disabled?'已停用':'使用中'}</small></div><button onClick={()=>void open(m)}>查看工作区</button><button onClick={()=>{setEditing({...m});setPassword('');}}>管理</button></article>)}</div>
    {pages>1&&<nav className="cp-pagination"><button disabled={safePage===1} onClick={()=>setPage(p=>p-1)}>上一页</button><span>{safePage}/{pages}</span><button disabled={safePage===pages} onClick={()=>setPage(p=>p+1)}>下一页</button></nav>}
  </div><div className="card"><h3>邀请记录</h3>{invites.length?<div className="mm-invites">{invites.map(i=><div key={i.id}><span>{i.used_by?'已使用':i.revoked?'已撤销':new Date(i.expires_at)<new Date()?'已过期':'待使用'}</span><small>{dateTime(i.expires_at)} 到期</small>{!i.used_by&&!i.revoked&&new Date(i.expires_at)>new Date()&&<button onClick={async()=>{await api('/admin/invitations/revoke',{id:i.id});await load();}}>撤销</button>}</div>)}</div>:<p>还没有邀请</p>}</div>
  {code&&<Modal compact title="邀请成员" close={()=>setCode('')}><p>一次有效，7 天内可注册。</p><input className="mm-invite-link" aria-label="邀请链接" readOnly value={location.origin+'/?invite='+code}/><button className="primary" onClick={async()=>{const copied=await copyText(location.origin+'/?invite='+code);notify(copied?'邀请链接已复制':'请选中上方链接复制');}}><Copy size={15}/>复制邀请链接</button></Modal>}
  {editing&&<Modal title={'管理 '+editing.username} close={()=>setEditing(null)} compact><div className="mm-form"><label>角色<select value={editing.role} disabled={editing.id===userId} onChange={e=>setEditing({...editing,role:e.target.value as Member['role']})}><option value="member">普通成员</option><option value="viewer">只读成员</option><option value="admin">管理员</option></select></label><label className="checkbox-label"><input type="checkbox" disabled={editing.id===userId} checked={!!editing.disabled} onChange={e=>setEditing({...editing,disabled:+e.target.checked})}/>停用账号</label><button className="primary" disabled={busy} onClick={()=>void save()}>保存设置</button><hr/><label>新密码<input type="password" autoComplete="new-password" minLength={10} value={password} onChange={e=>setPassword(e.target.value)}/></label><button disabled={busy||password.length<10} onClick={()=>void reset()}><KeyRound size={15}/>重置密码</button></div></Modal>}
  </div>;
}
