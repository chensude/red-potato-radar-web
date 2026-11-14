import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Tags, Bookmark, BookOpen, CalendarDays, ChevronRight, CircleUserRound, LayoutDashboard, Lightbulb, LogOut, Menu, Plus, Radar, Send, Settings, Store, UsersRound, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Status, User } from './types';

type NavItem = {id:string;label:string;icon:LucideIcon;admin?:boolean};
const groups:{label:string;items:NavItem[]}[]=[
  {label:'',items:[{id:'home',label:'今日工作台',icon:LayoutDashboard}]},
  {label:'发现机会',items:[{id:'opportunities',label:'需求机会',icon:Lightbulb},{id:'discovery',label:'对标商品',icon:Bookmark},{id:'collection',label:'笔记机会',icon:BookOpen},{id:'keywords',label:'关键词与赛道',icon:Tags}]},
  {label:'监控与验证',items:[{id:'board',label:'商品监控',icon:Radar},{id:'bloggers',label:'对标博主',icon:UsersRound},{id:'shops',label:'店铺分析',icon:Store}]},
  {label:'执行与资产',items:[{id:'pending',label:'待发布内容',icon:Send}]},
];

export default function WorkspaceShell({user,status,tab,navigate,account,logout,children}:{
  user:User;status:Status|null;tab:string;navigate:(tab:string)=>void;account:()=>void;logout:()=>void;children:ReactNode;
}) {
  const [mobile,setMobile]=useState(()=>window.matchMedia('(max-width: 900px)').matches);
  const [open,setOpen]=useState(false);
  const menuRef=useRef<HTMLButtonElement>(null);
  const sidebarRef=useRef<HTMLElement>(null);
  useEffect(()=>{
    const media=window.matchMedia('(max-width: 900px)');
    const resized=()=>{setMobile(media.matches);setOpen(false);};
    media.addEventListener('change',resized);return()=>media.removeEventListener('change',resized);
  },[]);
  useEffect(()=>{
    if(!open||!mobile)return;
    const previous=document.body.style.overflow;document.body.style.overflow='hidden';
    const controls=()=>Array.from(sidebarRef.current?.querySelectorAll<HTMLButtonElement|HTMLAnchorElement>('button:not([disabled]),a[href]')||[]);
    controls()[0]?.focus();
    const keydown=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){setOpen(false);menuRef.current?.focus();}
      if(event.key==='Tab'){
        const items=controls(),first=items[0],last=items[items.length-1];
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
      }
    };
    document.addEventListener('keydown',keydown);
    return()=>{document.body.style.overflow=previous;document.removeEventListener('keydown',keydown);};
  },[open,mobile]);
  function go(id:string){navigate(id);setOpen(false);}
  const label=groups.flatMap(group=>group.items).find(item=>item.id===tab)?.label||({accounts:'我的账号',settings:'设置',logs:'运行日志',add:'添加商品',shops:'店铺分析',failed:'失败记录',delisted:'下架档案',bloggers:'关注博主'} as Record<string,string>)[tab]||'工作台';
  const cooling=!!status?.cooldown_until&&new Date(status.cooldown_until)>new Date();
  const state=cooling?'采集冷却中':status?.active?'正在采集':status?.monitoring?'监控运行中':'监控未启动';
  return <div id="app" className="workspace-shell">
    {open&&mobile&&<button className="workspace-backdrop" aria-label="关闭导航遮罩" onClick={()=>{setOpen(false);menuRef.current?.focus();}} tabIndex={-1}/>}
    <aside className={'workspace-sidebar '+(open?'is-open':'')} ref={sidebarRef} aria-label="工作台侧边栏" inert={mobile&&!open}>
      <div className="workspace-sidebar-brand"><button className="workspace-brand" onClick={()=>go('home')} aria-label="小红书工作台首页"><img src="/icon.svg" alt=""/><span>小红书工作台</span></button>{mobile&&<button className="workspace-close" aria-label="关闭导航" onClick={()=>{setOpen(false);menuRef.current?.focus();}}><X size={19}/></button>}</div>
      <nav className="workspace-navigation" aria-label="工作台导航">{groups.map(group=>{
        const items=group.items.filter(item=>!item.admin||user.role==='admin');
        return items.length>0&&<div className="workspace-nav-group" key={group.label}>{group.label&&<p>{group.label}</p>}{items.map(({id,label,icon:Icon})=><button key={id} className={tab===id?'is-current':''} aria-current={tab===id?'page':undefined} onClick={()=>go(id)}><Icon size={18}/><span>{label}</span>{tab===id&&<i/>}</button>)}</div>;
      })}</nav>
      <div className="workspace-sidebar-bottom"><button className={'workspace-settings-entry '+(tab==='accounts'?'is-current':'')} onClick={()=>go('accounts')}><CircleUserRound size={18}/><span>我的账号</span></button><button className={'workspace-settings-entry '+(tab==='settings'||tab==='logs'?'is-current':'')} onClick={()=>go('settings')}><Settings size={18}/><span>设置</span></button><button className="workspace-member" onClick={()=>{setOpen(false);account();}}><span className="workspace-member-avatar">{Array.from(user.username)[0]}</span><span><strong>{user.username}</strong><small>{user.role==='admin'?'管理员':'只读成员'}</small></span><ChevronRight size={16}/></button><div className="workspace-sidebar-links"><button onClick={logout}><LogOut size={14}/>退出</button></div></div>
    </aside>
    <div className="workspace-page">
      <header className="workspace-topbar"><div className="workspace-breadcrumb">{mobile&&<button ref={menuRef} className="workspace-menu-toggle" aria-label="打开导航" aria-expanded={open} onClick={()=>setOpen(true)}><Menu size={21}/></button>}<span className="workspace-breadcrumb-root">小红书工作台</span><ChevronRight className="workspace-breadcrumb-separator" size={14}/><strong>{label}</strong></div><div className="workspace-topbar-meta"><time className="workspace-date"><CalendarDays size={14}/>{new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'short'}).format(new Date())}</time>{(cooling||status?.active||status?.monitoring)&&<span className={'workspace-runtime '+(cooling?'cooling':'on')}><i/>{state}</span>}{user.role==='admin'&&<button className="workspace-create" onClick={()=>go('opportunities')}><Plus size={15}/>新建观察</button>}</div></header>
      {children}
    </div>
  </div>;
}
