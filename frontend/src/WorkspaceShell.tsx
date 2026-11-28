import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CalendarDays, ChevronRight, Compass, LogOut, Menu, Package, Radar, ScanLine, Settings, Sparkles, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Status, User } from './types';
import './members.css';

type NavItem = {id:string;label:string;icon:LucideIcon;admin?:boolean};
const primaryItems:NavItem[]=[
  {id:'editable-pptx',label:'图片转可编辑 PPTX',icon:ScanLine,admin:true},
  {id:'home',label:'选品发现',icon:Compass},
  {id:'board',label:'市场监控',icon:Radar},
  {id:'assets',label:'制作商品',icon:Package},
  {id:'content',label:'商品笔记',icon:Sparkles},
];
const sectionFor=(page:string)=>({opportunities:'home',discovery:'home',keywords:'home',collection:'board',bloggers:'board',shops:'board',add:'board',failed:'board',delisted:'board',pending:'content'} as Record<string,string>)[page]||page;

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
    const controls=()=>Array.from(sidebarRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],summary')||[]);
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
  const active=sectionFor(tab);
  const label=({opportunities:'选品研究',discovery:'对标商品',keywords:'关键词',collection:'笔记监控',bloggers:'博主监控',shops:'店铺观察',accounts:'旧版发布账号',settings:'设置',logs:'运行日志',add:'添加监控',failed:'失败记录',delisted:'下架档案',pending:'历史发布记录'} as Record<string,string>)[tab]||primaryItems.find(item=>item.id===tab)?.label||'工作台';
  const cooling=!!status?.cooldown_until&&new Date(status.cooldown_until)>new Date();
  const state=cooling?'采集冷却中':status?.active?'正在采集':status?.monitoring?'监控运行中':'监控未启动';
  return <div id="app" className="workspace-shell workbench-v2">
    {open&&mobile&&<button className="workspace-backdrop" aria-label="关闭导航遮罩" onClick={()=>{setOpen(false);menuRef.current?.focus();}} tabIndex={-1}/>}
    <aside className={'workspace-sidebar '+(open?'is-open':'')} ref={sidebarRef} aria-label="工作台侧边栏" inert={mobile&&!open}>
      <div className="workspace-sidebar-brand"><button className="workspace-brand" onClick={()=>go('home')} aria-label="小红书工作台首页"><img src="/icon.svg" alt=""/><span>小红书工作台</span></button>{mobile&&<button className="workspace-close" aria-label="关闭导航" onClick={()=>{setOpen(false);menuRef.current?.focus();}}><X size={19}/></button>}</div>
      <nav className="workspace-navigation" aria-label="工作台导航">
        <div className="workspace-nav-caption">工作空间</div>
        <div className="workspace-nav-group">{primaryItems.filter(item=>!item.admin||(user.can_edit??user.role==='admin')).map(({id,label,icon:Icon})=><button key={id} className={active===id?'is-current':''} data-section={id} aria-current={active===id?'page':undefined} onClick={()=>go(id)}><Icon size={19}/><span>{label}</span>{active===id&&<i/>}</button>)}</div>
      </nav>
      <div className="workspace-sidebar-bottom"><button className={'workspace-settings-entry '+(tab==='settings'||tab==='logs'?'is-current':'')} onClick={()=>go('settings')}><Settings size={18}/><span>设置</span></button><button className="workspace-member" onClick={()=>{setOpen(false);account();}}><span className="workspace-member-avatar">{Array.from(user.username)[0]}</span><span><strong>{user.username}</strong><small>{user.role==='admin'?'管理员':user.role==='member'?'普通成员':'只读成员'}</small></span><ChevronRight size={16}/></button><div className="workspace-sidebar-links"><button onClick={logout}><LogOut size={14}/>退出</button></div></div>
    </aside>
    <div className="workspace-page">
      <header className="workspace-topbar"><div className="workspace-breadcrumb">{mobile&&<button ref={menuRef} className="workspace-menu-toggle" aria-label="打开导航" aria-expanded={open} onClick={()=>setOpen(true)}><Menu size={21}/></button>}<span className="workspace-breadcrumb-root">工作空间</span><ChevronRight className="workspace-breadcrumb-separator" size={14}/><strong>{label}</strong></div><div className="workspace-topbar-meta"><time className="workspace-date"><CalendarDays size={14}/>{new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'short'}).format(new Date())}</time><span className={'workspace-runtime '+(cooling?'cooling':status?.active||status?.monitoring?'on':'off')}><i/>{state}</span></div></header>
      {children}
    </div>
  </div>;
}
