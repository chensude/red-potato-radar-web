import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Tags, Bookmark, BookOpen, CalendarDays, ChevronRight, CircleUserRound, LayoutDashboard, Lightbulb, LogOut, Menu, PackageCheck, Plus, Radar, Send, Settings, Store, UsersRound, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Status, User } from './types';

type NavItem = {id:string;label:string;icon:LucideIcon;admin?:boolean};
const primaryItems:NavItem[]=[
  {id:'home',label:'今天做什么',icon:LayoutDashboard},
  {id:'opportunities',label:'找产品',icon:Lightbulb},
  {id:'assets',label:'准备产品',icon:PackageCheck},
  {id:'pending',label:'发笔记',icon:Send},
  {id:'board',label:'看市场结果',icon:Radar},
];
const libraryItems:NavItem[]=[
  {id:'discovery',label:'商品样本',icon:Bookmark},
  {id:'collection',label:'笔记素材',icon:BookOpen},
  {id:'keywords',label:'关键词',icon:Tags},
  {id:'bloggers',label:'对标账号',icon:UsersRound},
  {id:'shops',label:'店铺数据',icon:Store},
];
const allItems=[...primaryItems,...libraryItems];

export default function WorkspaceShell({user,status,tab,navigate,account,logout,children}:{
  user:User;status:Status|null;tab:string;navigate:(tab:string)=>void;account:()=>void;logout:()=>void;children:ReactNode;
}) {
  const [mobile,setMobile]=useState(()=>window.matchMedia('(max-width: 900px)').matches);
  const [open,setOpen]=useState(false);
  const [libraryOpen,setLibraryOpen]=useState(()=>libraryItems.some(item=>item.id===tab));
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
  useEffect(()=>{if(libraryItems.some(item=>item.id===tab))setLibraryOpen(true);},[tab]);
  function go(id:string){navigate(id);setOpen(false);}
  const label=allItems.find(item=>item.id===tab)?.label||({accounts:'我的账号',settings:'设置',logs:'运行日志',add:'添加商品',failed:'失败记录',delisted:'下架档案'} as Record<string,string>)[tab]||'工作台';
  const cooling=!!status?.cooldown_until&&new Date(status.cooldown_until)>new Date();
  const state=cooling?'采集冷却中':status?.active?'正在采集':status?.monitoring?'监控运行中':'监控未启动';
  return <div id="app" className="workspace-shell">
    {open&&mobile&&<button className="workspace-backdrop" aria-label="关闭导航遮罩" onClick={()=>{setOpen(false);menuRef.current?.focus();}} tabIndex={-1}/>}
    <aside className={'workspace-sidebar '+(open?'is-open':'')} ref={sidebarRef} aria-label="工作台侧边栏" inert={mobile&&!open}>
      <div className="workspace-sidebar-brand"><button className="workspace-brand" onClick={()=>go('home')} aria-label="小红书工作台首页"><img src="/icon.svg" alt=""/><span>小红书工作台</span></button>{mobile&&<button className="workspace-close" aria-label="关闭导航" onClick={()=>{setOpen(false);menuRef.current?.focus();}}><X size={19}/></button>}</div>
      <nav className="workspace-navigation" aria-label="工作台导航">
        <div className="workspace-nav-group">{primaryItems.filter(item=>!item.admin||user.role==='admin').map(({id,label,icon:Icon})=><button key={id} className={tab===id?'is-current':''} aria-current={tab===id?'page':undefined} onClick={()=>go(id)}><Icon size={18}/><span>{label}</span>{tab===id&&<i/>}</button>)}</div>
        <details className="workspace-library" open={libraryOpen} onToggle={event=>setLibraryOpen(event.currentTarget.open)}>
          <summary><BookOpen size={18}/><span>参考资料</span><ChevronRight className="workspace-library-arrow" size={15}/></summary>
          <div className="workspace-nav-group workspace-library-items">{libraryItems.filter(item=>!item.admin||user.role==='admin').map(({id,label,icon:Icon})=><button key={id} className={tab===id?'is-current':''} aria-current={tab===id?'page':undefined} onClick={()=>go(id)}><Icon size={17}/><span>{label}</span>{tab===id&&<i/>}</button>)}</div>
        </details>
      </nav>
      <div className="workspace-sidebar-bottom"><button className={'workspace-settings-entry '+(tab==='accounts'?'is-current':'')} onClick={()=>go('accounts')}><CircleUserRound size={18}/><span>我的账号</span></button><button className={'workspace-settings-entry '+(tab==='settings'||tab==='logs'?'is-current':'')} onClick={()=>go('settings')}><Settings size={18}/><span>设置</span></button><button className="workspace-member" onClick={()=>{setOpen(false);account();}}><span className="workspace-member-avatar">{Array.from(user.username)[0]}</span><span><strong>{user.username}</strong><small>{user.role==='admin'?'管理员':'只读成员'}</small></span><ChevronRight size={16}/></button><div className="workspace-sidebar-links"><button onClick={logout}><LogOut size={14}/>退出</button></div></div>
    </aside>
    <div className="workspace-page">
      <header className="workspace-topbar"><div className="workspace-breadcrumb">{mobile&&<button ref={menuRef} className="workspace-menu-toggle" aria-label="打开导航" aria-expanded={open} onClick={()=>setOpen(true)}><Menu size={21}/></button>}<span className="workspace-breadcrumb-root">小红书工作台</span><ChevronRight className="workspace-breadcrumb-separator" size={14}/><strong>{label}</strong></div><div className="workspace-topbar-meta"><time className="workspace-date"><CalendarDays size={14}/>{new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'short'}).format(new Date())}</time>{(cooling||status?.active||status?.monitoring)&&<span className={'workspace-runtime '+(cooling?'cooling':'on')}><i/>{state}</span>}{user.role==='admin'&&<button className="workspace-create" onClick={()=>go('opportunities')}><Plus size={15}/>粘贴笔记找产品</button>}</div></header>
      {children}
    </div>
  </div>;
}
