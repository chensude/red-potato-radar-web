import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Bookmark, LineChart, ChevronRight, Download, Filter, LayoutList, Pause, Play, Plus, Radar, RefreshCw, Search, ShieldCheck, Sparkles, Trash2, UserRound, X } from 'lucide-react';
import { api, dateTime, isAbortError, setCsrf } from './api';
import type { User, Product, Status, Job, Shop, DuplicateGroup, Log, CreatorProfile } from './types';
import { Badge, Empty, Modal } from './components';
import ProductTable from './ProductTable';
import type { SortKey } from './ProductTable';
import SalesView from './SalesView';
import SettingsView from './SettingsView';
import type { SettingsSection } from './SettingsView';
import AddProducts from './AddProducts';
import CreatorLibrary from './CreatorLibrary';
import PendingNotes from './PendingNotes';
import WorkspaceShell from './WorkspaceShell';
import NoteCollection from './NoteCollection';
import ProductDiscovery from './ProductDiscovery';
import KeywordLibrary from './KeywordLibrary';
import ProductResearchLinks from './ProductResearchLinks';
import DiscoveryWorkspace from './DiscoveryWorkspace';
import MarketMonitor from './MarketMonitor';
import { WorkspaceMemory, PagePosition, readRoute, routeHash } from './workspaceMemory';
import type { WorkspaceRoute } from './workspaceMemory';
import { confirmAction, confirmNavigation } from './ConfirmDialog';
import { setPublishWorkspace } from './publishingHelpers';
import './auth.css';

const ProductNotes = lazy(() => import('./ProductNotes'));
const ProductProduction = lazy(() => import('./ProductProduction'));
const EditablePptxWorkspace = lazy(() => import('./EditablePptxWorkspace'));

const jobNames:Record<string,string>={preview:'商品采集预览',collect:'商品采集',verification:'浏览器验证',cleanup:'历史数据清理',wecom_test:'企业微信测试'};
type Dialog = {kind:'product'; product:Product}|{kind:'context';product:Product}|{kind:'duplicates';groups:DuplicateGroup[]}|{kind:'log';log:Log}|{kind:'account'}|null;
function sameStatus(a:Status|null,b:Status){if(!a)return false;const {time:_a,...left}=a,{time:_b,...right}=b;return JSON.stringify(left)===JSON.stringify(right);}
function sameJob(a:Job|null,b:Job){return !!a&&JSON.stringify(a)===JSON.stringify(b);}

function Auth({setup,loggedIn,initialToken,inviteEnabled}:{setup:boolean;loggedIn:()=>Promise<void>;initialToken:string;inviteEnabled:boolean}) {
  const initialInvite=new URLSearchParams(location.search).get('invite')||'';
  const [creating,setCreating]=useState(setup),[registering,setRegistering]=useState(!setup&&!!initialInvite);const [error,setError]=useState(''),[message,setMessage]=useState('');const [busy,setBusy]=useState(false);
  async function submit(form:HTMLFormElement){setError('');setMessage('');setBusy(true);const values=new FormData(form);try{
    if(creating){await api('/setup',{username:values.get('username'),password:values.get('password'),token:values.get('token')});setCreating(false);setMessage('管理员已创建，请登录');}
    else if(registering){await api('/register',{username:values.get('username'),password:values.get('password'),invite:values.get('invite')});setRegistering(false);setMessage('注册成功，请登录');history.replaceState(null,'',location.pathname);}
    else{const user=await api<User>('/login',{username:values.get('username'),password:values.get('password')});setCsrf(user.csrf);await loggedIn();}
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
  return <section className="auth-shell auth-simple"><div className="auth-panel"><div className="auth-logo"><img src="/icon.svg" alt=""/><span>小红书工作台</span></div><form aria-label={creating?'创建管理员':registering?'注册':'登录'} onSubmit={e=>{e.preventDefault();void submit(e.currentTarget);}}>
    {!creating&&inviteEnabled?<div className="auth-tabs" aria-label="账号操作">{[false,true].map(mode=><button type="button" key={String(mode)} aria-pressed={registering===mode} disabled={busy} onClick={()=>{setRegistering(mode);setError('');setMessage('');}}>{mode?'注册':'登录'}</button>)}</div>:<h2>{creating?'创建管理员':'登录'}</h2>}
    {creating&&<label>首次设置口令<input name="token" type="password" autoComplete="off" defaultValue={initialToken} required/></label>}{registering&&<label>邀请码<input name="invite" autoComplete="off" defaultValue={initialInvite} placeholder="填写邀请码" required/></label>}<label>用户名<input name="username" autoComplete="username" required minLength={2} maxLength={40} placeholder="请输入用户名"/></label><label>密码<input name="password" type="password" autoComplete={creating||registering?'new-password':'current-password'} required minLength={creating||registering?10:1} maxLength={256} placeholder={creating||registering?'至少10个字符':'请输入密码'}/></label>{error&&<p className="error-text" role="alert">{error}</p>}{message&&<p className="auth-message" role="status">{message}</p>}<button className="primary wide" disabled={busy}>{busy?'处理中…':creating?'创建管理员':registering?'注册':'登录'}</button>
  </form></div></section>;
}

export default function App(){
  const [user,setUser]=useState<User|null>(null);const [booted,setBooted]=useState(false);const [setup,setSetup]=useState(false),[inviteEnabled,setInviteEnabled]=useState(false);
  const [initialToken]=useState(()=>{const p=new URLSearchParams(location.hash.slice(1));const t=p.get('setup')||'';if(t)history.replaceState(null,'',location.pathname);return t;});
  const [route,setRoute]=useState<WorkspaceRoute>(readRoute);const tab=route.page;const [state,setState]=useState('active');const [products,setProducts]=useState<Product[]>([]);const [shops,setShops]=useState<Shop[]>([]);
  const currentRoute=useRef(route),navigationSequence=useRef(0),historyIndex=useRef(typeof history.state?.__radarIndex==='number'?history.state.__radarIndex:0),restoringHistory=useRef(false);currentRoute.current=route;
  const [noteProfile,setNoteProfile]=useState<CreatorProfile|null>(null);
  const discoveryIntent=route.page==='discovery'&&route.word?{keyword:route.word,action:route.view==='products'?'products' as const:'trend' as const,opportunityId:route.opportunity}:null;
  const [settingsSection,setSettingsSection]=useState<SettingsSection>('notes');
  const [query,setQuery]=useState('');const [selected,setSelected]=useState(new Set<string>());const [sort,setSort]=useState<SortKey>('today');const [ascending,setAscending]=useState(false);
  const [status,setStatus]=useState<Status|null>(null);const [job,setJob]=useState<Job|null>(null);const [preview,setPreview]=useState<Job|null>(null);const [hiddenJob,setHiddenJob]=useState('');
  const [logs,setLogs]=useState<Log[]>([]);const [level,setLevel]=useState('');const [dialog,setDialog]=useState<Dialog>(null);const [revision,setRevision]=useState(0);const [loading,setLoading]=useState(false);const [loadError,setLoadError]=useState('');
  const [toasts,setToasts]=useState<{id:number;text:string;error:boolean}[]>([]);
  const tracked=useRef(sessionStorage.getItem('radar-job')||'');const lastFinished=useRef('');const toastId=useRef(0);const lastRunning=useRef('');
  const notify=useCallback((text:string,error=false)=>{const id=++toastId.current;setToasts(all=>[...all.filter(t=>t.text!==text).slice(-1),{id,text,error}]);window.setTimeout(()=>setToasts(all=>all.filter(t=>t.id!==id)),error?7000:3500);},[]);
  const report=useCallback((e:unknown)=>notify(e instanceof Error?e.message:String(e),true),[notify]);
  const refresh=()=>setRevision(r=>r+1);
  async function login(){const u=await api<User>('/me');setCsrf(u.csrf);setPublishWorkspace(u.workspace?.id);setSetup(false);setUser(u);setBooted(true);}
  useEffect(()=>{
    api<{setup_required:boolean;invite_registration?:boolean}>('/bootstrap').then(b=>{setSetup(b.setup_required);setInviteEnabled(!!b.invite_registration);if(b.setup_required)setBooted(true);else login().catch(()=>setBooted(true));}).catch(e=>{report(e);setBooted(true);});
    const expired=()=>{setUser(null);setSetup(false);setCsrf('');};window.addEventListener('session-expired',expired);return()=>window.removeEventListener('session-expired',expired);
  },[]);
  useEffect(()=>{
    if(!user)return;let alive=true,timer:number|undefined;const controller=new AbortController();
    const poll=async()=>{
      try{
        const s=await api<Status>('/status',undefined,{signal:controller.signal,timeoutMs:15_000});if(!alive)return;setStatus(old=>sameStatus(old,s)?old:s);
        let current:Job|null=null;
        if(tracked.current){try{current=await api<Job>('/jobs?id='+tracked.current,undefined,{signal:controller.signal,timeoutMs:15_000});}catch(e){if(isAbortError(e))throw e;tracked.current='';sessionStorage.removeItem('radar-job');}}
        if(s.active){lastRunning.current=s.active.id;if(!current||['done','error','cancelled'].includes(current.status))current=s.active;}
        else if(lastRunning.current){
          try{const ended=await api<Job>('/jobs?id='+lastRunning.current,undefined,{signal:controller.signal,timeoutMs:15_000});if(!current||['done','error','cancelled'].includes(current.status))current=ended;}catch(e){if(isAbortError(e))throw e;/* Expired job is safe to forget. */}
          lastRunning.current='';
        }
        if(current&&alive){setJob(old=>sameJob(old,current)?old:current);if(current.kind==='preview')setPreview(old=>sameJob(old,current)?old:current);
          if(['done','error','cancelled'].includes(current.status)&&lastFinished.current!==current.id){lastFinished.current=current.id;refresh();if(current.status==='error')notify(current.message,true);}
        }
      }catch(e){if(alive&&!isAbortError(e))report(e);}
      finally{if(alive)timer=window.setTimeout(()=>void poll(),3000);}
    };
    void poll();return()=>{alive=false;if(timer!==undefined)window.clearTimeout(timer);controller.abort();};
  },[user?.id]);
  useEffect(()=>{
    if(!user)return;let alive=true,timer:number|undefined;const controller=new AbortController();setLoading(true);setLoadError('');setSelected(new Set());
    const load=async()=>{
      if(['home','board','failed','delisted'].includes(tab)){
        const mode=tab==='home'?'active':tab==='board'?state:tab;
        const r=await api<{products:Product[]}>('/products?state='+mode,undefined,{signal:controller.signal});if(alive)setProducts(r.products);
      }else if(tab==='shops'){const r=await api<{shops:Shop[]}>('/shops',undefined,{signal:controller.signal});if(alive)setShops(r.shops);}
      else if(tab==='logs'){const r=await api<{logs:Log[]}>('/logs?level='+level,undefined,{signal:controller.signal});if(alive)setLogs(r.logs);}
    };
    const run=async(initial=false)=>{try{await load();if(alive)setLoadError('');}catch(e){if(alive&&!isAbortError(e)){setLoadError(e instanceof Error?e.message:String(e));report(e);}}finally{if(alive&&initial)setLoading(false);if(alive&&tab==='home')timer=window.setTimeout(()=>void run(),30000);}};
    void run(true);return()=>{alive=false;if(timer!==undefined)window.clearTimeout(timer);controller.abort();};
  },[user?.id,tab,state,revision,level]);
  useEffect(()=>{
    const state=history.state&&typeof history.state==='object'?history.state:{};
    if(typeof state.__radarIndex!=='number')history.replaceState({...state,__radarIndex:historyIndex.current},'',location.href);
    const changed=()=>{
      const next=readRoute(),nextHash=routeHash(next),currentHash=routeHash(currentRoute.current);
      if(restoringHistory.current){restoringHistory.current=false;return;}
      const request=++navigationSequence.current;
      if(nextHash===currentHash)return;
      const nextIndex=typeof history.state?.__radarIndex==='number'?history.state.__radarIndex:null,currentIndex=historyIndex.current;
      void confirmNavigation().then(allowed=>{
        if(request!==navigationSequence.current)return;
        if(!allowed){const delta=nextIndex===null?-1:currentIndex-nextIndex;if(!delta){const oldState=history.state&&typeof history.state==='object'?history.state:{};history.replaceState({...oldState,__radarIndex:currentIndex},'',currentHash);}else{restoringHistory.current=true;history.go(delta);}return;}
        if(nextIndex===null){const nextState=history.state&&typeof history.state==='object'?history.state:{};historyIndex.current=currentIndex+1;history.replaceState({...nextState,__radarIndex:historyIndex.current},'',nextHash);}else historyIndex.current=nextIndex;
        currentRoute.current=next;setRoute(next);setDialog(null);setSelected(new Set());
      });
    };
    window.addEventListener('hashchange',changed);window.addEventListener('popstate',changed);
    return()=>{window.removeEventListener('hashchange',changed);window.removeEventListener('popstate',changed);};
  },[]);
  function navigate(t:string,context:Partial<WorkspaceRoute>={}){
    const request=++navigationSequence.current;
    void confirmNavigation().then(allowed=>{if(!allowed||request!==navigationSequence.current)return;
      if(t!=='collection')setNoteProfile(null);
      let next:WorkspaceRoute={page:t,...context};
      if(!Object.keys(context).length){
        if(t==='assets'||t==='content'||t==='editable-pptx')next={page:t};
        else if(t===currentRoute.current.page){setDialog(null);return;}
        else try{const stored=JSON.parse(sessionStorage.getItem('radar-last-route:'+user?.id+':'+t)||'null');if(stored?.page===t)next={page:t,word:typeof stored.word==='string'?stored.word.slice(0,80):undefined,view:typeof stored.view==='string'&&stored.view!=='create'?stored.view:undefined,opportunity:typeof stored.opportunity==='string'?stored.opportunity:undefined,product:typeof stored.product==='string'?stored.product:undefined,note:Number.isSafeInteger(stored.note)&&stored.note>0?stored.note:undefined};}catch{}
      }
      const hash=routeHash(next);if(location.hash!==hash){const nextIndex=historyIndex.current+1;history.pushState({__radarIndex:nextIndex},'',hash);historyIndex.current=nextIndex;}
      currentRoute.current=next;setRoute(next);setDialog(null);setSelected(new Set());
    });
  }
  useEffect(()=>{if(user)try{sessionStorage.setItem('radar-last-route:'+user.id+':'+tab,JSON.stringify(route));}catch{}},[user?.id,route]);
  const setTab=(t:string)=>navigate(t);
  function researchWord(word:string){navigate('collection',{word,view:'research'});}
  async function returnToDirection(id:string,view?:string){navigate('opportunities',{opportunity:id,view});}
  function rememberDraft(id?:number){
    const next={...currentRoute.current,note:id};
    if(next.page!=='content')return;
    const currentState=history.state&&typeof history.state==='object'?history.state:{};
    history.replaceState({...currentState,__radarIndex:historyIndex.current},'',routeHash(next));currentRoute.current=next;setRoute(next);
  }

  function openSettings(section:SettingsSection){setSettingsSection(section);navigate('settings');}
  function startJob(j:Job){tracked.current=j.id;sessionStorage.setItem('radar-job',j.id);setJob(j);setHiddenJob('');if(j.kind==='preview')setPreview(j);}
  async function action(path:string,body:object={}){try{const j=await api<Job>(path,body);startJob(j);}catch(e){report(e);}}
  async function monitor(){try{setStatus(s=>s?{...s,monitoring:!s.monitoring}:s);const s=await api<Status>('/monitor',{enabled:!status?.monitoring});setStatus(old=>old?{...old,...s}:s);notify(s.monitoring?'监控已启动，将从下一个自然时间边界采集':'定时监控已停止');}catch(e){report(e);refresh();}}
  async function remove(ids:string[]){if(!ids.length){notify('请先选择商品');return;}if(!await confirmAction(`将删除 ${ids.length} 个商品及全部历史快照。删除后不再采集，且无法恢复。`,{title:'删除商品与历史？',confirmLabel:'删除',tone:'danger'}))return;try{await api('/delete',{ids,confirm:true});setDialog(null);notify('商品与历史数据已删除');refresh();}catch(e){report(e);}}
  async function ignore(){if(!selected.size){notify('请先选择商品');return;}try{await api('/ignore',{ids:[...selected]});notify('已清除失败提示，下一轮继续采集');refresh();}catch(e){report(e);}}
  async function deduplicate(){try{const r=await api<{groups:DuplicateGroup[]}>('/duplicates');setDialog({kind:'duplicates',groups:r.groups});}catch(e){report(e);}}
  async function confirmDuplicates(groups:DuplicateGroup[]){const ids=groups.flatMap(g=>g.remove.map(p=>p.id));if(!await confirmAction(`将删除预览中的 ${ids.length} 个重复商品及历史数据，每组保留价格最高的商品。`,{title:'删除重复商品？',confirmLabel:'删除重复项',tone:'danger'}))return;try{await api('/deduplicate',{ids,confirm:true});notify(`已删除${ids.length}个重复商品`);setDialog(null);refresh();}catch(e){report(e);}}
  async function clearLogs(){if(!await confirmAction('全部运行日志将被永久清空，操作无法恢复。',{title:'清空运行日志？',confirmLabel:'清空日志',tone:'danger'}))return;try{await api('/logs-clear',{confirm:true});notify('日志已清空');refresh();}catch(e){report(e);}}
  async function logout(){try{await api('/logout',{});setDialog(null);setUser(null);setCsrf('');}catch(e){report(e);}}
  async function password(form:HTMLFormElement){const f=new FormData(form);try{await api('/password',{old_password:f.get('old_password'),password:f.get('password')});setDialog(null);setUser(null);notify('密码已修改，请重新登录');}catch(e){report(e);}}
  const admin=user?.can_edit??user?.role==='admin';const filtered=products.filter(p=>`${p.title} ${p.shop_name||''} ${p.id}`.toLowerCase().includes(query.toLowerCase()));
  const displayedJob=[job,status?.active].find(item=>item&&item.id!==hiddenJob&&
    !(item.kind==='collect'&&item.status==='done'))??null;
  const running=displayedJob?.status==='running'||displayedJob?.status==='queued';
  const title=tab==='home'?'选品发现':tab==='opportunities'?'选品研究':tab==='assets'?'制作商品':tab==='content'?'商品笔记':tab==='editable-pptx'?'图片转可编辑 PPTX':tab==='discovery'?'对标商品':tab==='keywords'?'关键词':tab==='board'?'市场监控':tab==='bloggers'?'博主监控':tab==='accounts'?'旧版发布账号':tab==='pending'?'历史发布记录':tab==='collection'?'笔记监控':tab==='add'?'添加监控商品':tab==='failed'?'采集失败列表':tab==='delisted'?'下架商品档案':tab==='shops'?'店铺观察':tab==='settings'?'设置':'运行日志';
  if(!booted)return <div className="initial-loading"><Radar size={30}/><p>正在打开小红书工作台…</p></div>;
  return <>{!user?<Auth setup={setup} loggedIn={login} initialToken={initialToken} inviteEnabled={inviteEnabled}/>:<WorkspaceMemory key={user.id} userId={user.id}><WorkspaceShell user={user} status={status} tab={tab} navigate={navigate} account={()=>setDialog({kind:'account'})} logout={()=>void logout()}>
    {user.workspace&&user.workspace.id!==user.own_workspace_id&&<div className="workspace-scope"><span>正在查看：{user.workspace.name} 的工作区</span><button onClick={async()=>{await api('/workspaces/select',{id:user.own_workspace_id});location.href='/#/assets';location.reload();}}>返回我的工作区</button></div>}
    <PagePosition page={routeHash(route)} ready={!loading}/><main className={tab==='board'?'monitor-page':'simple-page'}>{displayedJob&&(tab==='board'||tab==='settings')&&<section className="job-panel" aria-live="polite"><span className={'spinner '+(!running?'done':'')}/><div><strong>{jobNames[displayedJob.kind]||'后台任务'} · {displayedJob.status==='done'?'已完成':displayedJob.status==='error'?'失败':displayedJob.status==='cancelled'?'已结束':displayedJob.status==='queued'?'等待执行':'执行中'}</strong><p>{displayedJob.message}{displayedJob.kind==='cleanup'&&displayedJob.status==='done'&&displayedJob.result?` · 删除快照 ${displayedJob.result.snapshots_deleted} 条、日志 ${displayedJob.result.logs_deleted} 条，保留基线 ${displayedJob.result.baselines_kept} 条，释放 ${((Number(displayedJob.result.bytes_freed)||0)/1048576).toFixed(2)}MB`:''}</p></div><span>{displayedJob.total>0?`${displayedJob.done}/${displayedJob.total}`:''}</span>{admin&&running&&<button className="small" onClick={()=>api('/cancel',{}).then(()=>notify('已请求结束，当前网络请求返回后停止')).catch(report)}>结束任务</button>}<button className="icon-button" aria-label="收起任务提示" onClick={()=>setHiddenJob(displayedJob.id)}><X size={17}/></button></section>}
    {['home','board','settings'].includes(tab)&&status?.cooldown_until&&new Date(status.cooldown_until)>new Date()&&<div className="cooldown"><ShieldCheck size={16}/>请求环境受限，已暂停采集。{dateTime(status.cooldown_until)} 后自动恢复已确认的监控任务。</div>}
    {(!['home','opportunities','assets','content','board'].includes(tab)&&(tab!=='editable-pptx'||!admin)||tab==='board'&&state!=='active')&&<div className="simple-page-heading"><h1>{title}</h1>{['logs','shops','failed','delisted'].includes(tab)&&<button onClick={()=>openSettings('maintenance')}>返回设置</button>}{tab==='add'&&<button onClick={()=>navigate('board')}>返回市场监控</button>}{tab==='board'&&<button onClick={()=>setState('active')}>返回正在监控</button>}</div>}
    {(tab==='home'||tab==='opportunities')&&<DiscoveryWorkspace key={route.opportunity||route.view||'discovery'} initialOpportunityId={route.opportunity} initialKeyword={route.word} initialCalendar={route.view==='calendar'} admin={!!admin} notify={notify} report={report} onOpenResearch={id=>navigate(id?'opportunities':'home',{opportunity:id||undefined})} onCreateNote={id=>navigate('assets',{opportunity:id})} onCreateCourse={id=>navigate('assets',{product:id})} onFindProducts={(word,id)=>navigate('discovery',{word,view:'products',opportunity:id})} onMonitor={()=>navigate('board')}/>}
    {tab==='assets'&&<Suspense fallback={<p role="status">正在打开商品制作…</p>}><ProductProduction key={route.product||'production'} initialProductId={route.product} initialOpportunityId={route.opportunity} admin={!!admin} notify={notify} report={report} onSelect={id=>navigate('assets',{product:id||undefined})} onNext={id=>navigate('content',{product:id||undefined})} onEditable={(id,index)=>navigate('editable-pptx',{product:id,view:index===undefined?undefined:String(index+1)})}/></Suspense>}
    {tab==='editable-pptx'&&(admin?<Suspense fallback={<p role="status">正在打开 PPTX 编辑器…</p>}>
      <EditablePptxWorkspace product={route.product} page={route.view} report={report} onSelect={id=>navigate('editable-pptx',{product:id})}/>
    </Suspense>:<p>当前账号为只读成员。</p>)}
    {tab==='content'&&<Suspense fallback={<p role="status">正在打开商品笔记…</p>}><ProductNotes key={route.product||'notes'} initialProductId={route.product} admin={!!admin} notify={notify} report={report} onSelect={id=>navigate('content',{product:id||undefined})} onNext={id=>navigate('assets',{product:id||undefined})}/></Suspense>}
    {tab==='discovery'&&<ProductDiscovery key={(discoveryIntent?.keyword||'workspace')+':'+(discoveryIntent?.opportunityId||'')} study={researchWord} initialKeyword={discoveryIntent?.keyword} initialAction={discoveryIntent?.action} opportunityId={discoveryIntent?.opportunityId} returnToOpportunity={id=>void returnToDirection(id)} admin={!!admin} report={report} notify={notify} settings={()=>openSettings('notes')} monitor={id=>{navigate('board');if(id)setQuery(id);}}/>}
    {tab==='keywords'&&<KeywordLibrary admin={!!admin} notify={notify} report={report} study={researchWord} open={(word,view)=>navigate('discovery',{word,view})}/>}
    {tab==='pending'&&<PendingNotes key={(route.opportunity||'')+':'+(route.note||'')+':'+(route.view||'')} initialOpportunityId={route.opportunity} initialNoteId={route.note} createDraft={route.view==='create'} openOpportunity={id=>void returnToDirection(id,'tests')} onIntentConsumed={id=>navigate('pending',{opportunity:id})} admin={!!admin} notify={notify} report={report}/>}
    {tab==='collection'&&<NoteCollection key={route.word||'workspace'} initialKeyword={route.word} admin={!!admin} report={report} notify={notify} initialProfile={noteProfile} openSettings={openSettings} showProducts={shop=>{setState('active');setTab('board');setQuery(shop);}}/>}
    {tab==='board'&&state==='active'&&<MarketMonitor products={products} loading={loading} loadError={loadError} retry={refresh} admin={!!admin} query={query} setQuery={setQuery} selected={selected} select={setSelected} detail={p=>setDialog({kind:'product',product:p})} context={p=>setDialog({kind:'context',product:p})} refresh={refresh} remove={remove} notify={notify} report={report} add={()=>navigate('add')} onExcluded={()=>{setState('excluded');setQuery('');setSelected(new Set());}} onResearch={word=>navigate('home',{word})} status={status} toggleMonitoring={()=>void monitor()} collect={()=>void action('/collect',selected.size?{ids:[...selected]}:{})} deduplicate={()=>void deduplicate()} initialView={route.view==='notes'||route.view==='bloggers'?route.view:'products'} initialProfile={noteProfile} onViewChange={view=>navigate('board',{view})} openSettings={()=>openSettings('notes')}/>}
    {(tab==='board'&&state==='excluded'||['failed','delisted'].includes(tab))&&<><div className="panel"><div className="table-tools"><div className="toolbar"><div className="search-field"><Search size={14}/><input className="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索商品、店铺或商品 ID" aria-label="搜索商品"/></div>{tab==='board'&&<select aria-label="商品状态筛选" value={state} onChange={e=>setState(e.target.value)}><option value="active">正在监控</option><option value="excluded">超过销量上限</option></select>}{selected.size>0&&<span className="hint-text">已选 {selected.size} 项</span>}{tab==='failed'&&admin&&<><button className="small" disabled={!selected.size} onClick={()=>void action('/collect',{ids:[...selected]})}>重试选中</button><button className="small" disabled={!selected.size} onClick={()=>void ignore()}>忽略并保留监控</button></>}{admin&&selected.size>0&&<button className="small danger" onClick={()=>void remove([...selected])}><Trash2 size={12}/>删除选中</button>}</div><span className="inline">{loading?'正在读取…':`共 ${filtered.length} 个商品`}<button className="icon-button" aria-label="刷新列表" onClick={refresh}><RefreshCw size={13}/></button></span></div><ProductTable products={filtered} mode={tab==='board'?state==='active'?'board':'excluded':tab} selected={selected} select={setSelected} detail={p=>setDialog({kind:'product',product:p})} sort={sort} ascending={ascending} setSort={key=>{if(key===sort)setAscending(v=>!v);else{setSort(key);setAscending(false);}}} context={p=>setDialog({kind:'context',product:p})} add={tab==='board'&&admin?()=>navigate('add'):undefined}/><div className="panel-bottom"><span>双击查看单品历史 · Ctrl / Shift 多选 · 点击销量表头排序</span><span>{admin?'团队共享 · 管理员':'团队共享 · 只读成员'}</span></div></div><p className="method-note">“—”表示缺少足够基线。* 表示当天使用首条真实快照作基线，统计不完整。上小时销量仅在相邻整点快照完整时显示。累计已售按历史高水位处理。</p></>}
    {(tab==='bloggers'||tab==='accounts')&&<CreatorLibrary key={tab+':'+user.id} kind={tab==='accounts'?'owned':'competitor'} admin={!!admin} report={report} notify={notify} showNotes={profile=>{setNoteProfile(profile);navigate('collection',{view:'notes'});}} showProducts={shop=>{setState('active');setTab('board');setQuery(shop);setSelected(new Set());}}/>}
    {tab==='add'&&admin&&<AddProducts job={preview} startJob={startJob} report={report} notify={notify} onImported={refresh}/>}
    {tab==='shops'&&<SalesView shops={shops} openProduct={p=>setDialog({kind:'product',product:p})} report={report}/>}
    {tab==='settings'&&<SettingsView userId={user.id} admin={!!admin} systemAdmin={user.role==='admin'} multiuser={!!user.workspace} status={status} section={settingsSection} navigate={navigate} report={report} notify={notify} startJob={startJob}/>}
    {tab==='logs'&&<div className="panel"><div className="table-tools"><div className="toolbar"><Filter size={14}/><select aria-label="日志级别" value={level} onChange={e=>setLevel(e.target.value)}><option value="">全部日志</option><option value="success">成功</option><option value="error">失败</option><option value="info">信息</option></select><button className="small" onClick={refresh}><RefreshCw size={13}/>刷新</button><a className="button-link small" href={'/api/logs.csv?level='+level}><Download size={13}/>导出 CSV</a>{admin&&<button className="small danger" onClick={()=>void clearLogs()}>清空日志</button>}</div><span>最近500条 · 双击查看完整详情</span></div>{logs.length?<div className="table-wrap"><table><thead><tr><th>时间</th><th>级别</th><th>来源</th><th>商品</th><th>摘要</th><th/></tr></thead><tbody>{logs.map(l=><tr key={l.id} onDoubleClick={()=>setDialog({kind:'log',log:l})}><td className="num muted">{dateTime(l.time,true)}</td><td><Badge value={l.level==='success'?'成功':l.level==='error'?'异常':'信息'}/></td><td className="monospace">{l.source}</td><td className="title-cell">{l.product_name||l.product_id||'—'}</td><td className="log-message" title={l.message}>{l.message}</td><td><button className="icon-button" aria-label="查看日志详情" onClick={()=>setDialog({kind:'log',log:l})}><ChevronRight size={15}/></button></td></tr>)}</tbody></table></div>:<Empty title="还没有运行日志" text="添加商品、采集和设置操作后，会在这里留下记录。"/>}</div>}
    </main>{tab==='board'&&<footer className="workspace-footer"><span>仅汇总已监控样本</span><span>{status?.monitoring?'下次采集 '+dateTime(status?.next_run):'定时监控未启动'}{status?.queued?` · 队列 ${status.queued}`:''}</span></footer>}
    {dialog?.kind==='product'&&<Modal title="单品销量档案" close={()=>setDialog(null)}><ProductResearchLinks id={dialog.product.id} study={researchWord}/><SalesView product={dialog.product} report={report} admin={admin} saved={()=>{setDialog(null);refresh();notify('今日增量已更新');}}/></Modal>}
    {dialog?.kind==='context'&&<Modal title="商品操作" close={()=>setDialog(null)}><h3>{dialog.product.title}</h3><p className="monospace">{dialog.product.id}</p><div className="toolbar"><button onClick={()=>setDialog({kind:'product',product:dialog.product})}><LayoutList size={14}/>查看历史详情</button>{admin&&<><button disabled={!dialog.product.active} onClick={()=>{void action('/collect',{ids:selected.has(dialog.product.id)?[...selected]:[dialog.product.id]});setDialog(null);}}><RefreshCw size={14}/>立即采集</button><button className="danger" onClick={()=>void remove(selected.has(dialog.product.id)?[...selected]:[dialog.product.id])}><Trash2 size={14}/>删除商品与历史</button></>}</div></Modal>}
    {dialog?.kind==='duplicates'&&<Modal title="智能去重 · 删除前预览" close={()=>setDialog(null)}><p className="method-note">同店铺、标准化标题、累计已售及上小时销量均相同，且价格不同才参与。缺少关键字段的商品自动跳过。</p>{dialog.groups.length?<><div className="table-wrap"><table><thead><tr><th>处理</th><th>商品名称</th><th>商品 ID</th><th>价格</th></tr></thead><tbody>{dialog.groups.flatMap(g=>[<tr key={g.keep.id}><td><Badge value="保留最高价"/></td><td>{g.keep.title}</td><td className="monospace">{g.keep.id}</td><td>{g.keep.price}</td></tr>,...g.remove.map(p=><tr key={p.id}><td className="danger-text">删除</td><td>{p.title}</td><td className="monospace">{p.id}</td><td>{p.price}</td></tr>)])}</tbody></table></div><div className="setting-footer"><button className="danger" onClick={()=>void confirmDuplicates(dialog.groups)}>确认删除上述重复项</button></div></>:<Empty title="没有满足条件的重复商品" text="系统会保守识别，不会因为标题相似就删除。"/>}</Modal>}
    {dialog?.kind==='log'&&<Modal title="运行日志详情" close={()=>setDialog(null)}><p className="method-note">{dateTime(dialog.log.time,true)} · {dialog.log.source} · {dialog.log.product_id||'全局'}</p><h3>{dialog.log.message}</h3><pre>{dialog.log.details||dialog.log.message}</pre><button onClick={()=>navigator.clipboard.writeText(dialog.log.details||dialog.log.message).then(()=>notify('日志已复制')).catch(()=>notify('请手动选中日志文字复制'))}>复制完整详情</button></Modal>}
    {dialog?.kind==='account'&&<Modal title="账号与访问" close={()=>setDialog(null)}><div className="account-meta"><UserRound size={25}/><div><strong>{user.username}</strong><p className="method-note">{user.role==='admin'?'管理员':user.role==='member'?'普通成员':'只读成员'}{user.workspace?' · 个人工作区':''}</p></div></div><form className="member-form" onSubmit={e=>{e.preventDefault();void password(e.currentTarget);}}><h3>修改密码</h3><label>原密码<input name="old_password" type="password" autoComplete="current-password" required/></label><label>新密码<input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={256} required/></label><div className="toolbar"><button className="primary">保存新密码</button><button type="button" onClick={()=>void logout()}>退出登录</button></div></form></Modal>}
  </WorkspaceShell></WorkspaceMemory>}<div id="toasts" aria-live="polite">{toasts.map(t=><div key={t.id} className={'toast inline '+(t.error?'error':'')}>{t.error?<AlertCircle size={16}/>:<ShieldCheck size={16}/>}<span>{t.text}</span></div>)}</div></>;
}
