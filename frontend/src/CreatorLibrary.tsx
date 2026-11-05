import { useEffect, useState } from 'react';
import { ArrowUpRight, Bookmark, Check, CircleUserRound, ExternalLink, Pencil, Plus, RefreshCw, Search, Smartphone, Star, Store, Trash2, UsersRound } from 'lucide-react';
import { api, dateTime } from './api';
import { Empty, Modal } from './components';
import type { CreatorProfile, Shop } from './types';
import { PhoneEntry } from './PendingNotes';

type Kind = CreatorProfile['kind'];
type Draft = Pick<CreatorProfile, 'name' | 'platform_id' | 'profile_url' | 'niche' | 'shop_name' | 'audience' | 'content_style' | 'writing_prompt' | 'notes' | 'status' | 'account_id'> & { is_focus: boolean };
type Props = {kind: Kind; admin: boolean; report: (error: unknown) => void; notify: (text: string) => void; showProducts: (shop: string) => void; showNotes: (profile:CreatorProfile|null)=>void};
const blank: Draft = {name:'',platform_id:'',profile_url:'',niche:'',shop_name:'',audience:'',content_style:'',writing_prompt:'',notes:'',status:'active',is_focus:false,account_id:null};
const route = (kind: Kind) => kind === 'owned' ? '/accounts' : '/bloggers';
const draftOf = (profile?: CreatorProfile): Draft => profile ? {
  name:profile.name,platform_id:profile.platform_id,profile_url:profile.profile_url,niche:profile.niche,shop_name:profile.shop_name,
  audience:profile.audience,content_style:profile.content_style,writing_prompt:profile.writing_prompt,notes:profile.notes,
  status:profile.status,is_focus:!!profile.is_focus,account_id:profile.account_id,
} : {...blank};

function ProfileEditor({kind, profile, accounts, shops, close, saved}: {
  kind: Kind; profile?: CreatorProfile; accounts: CreatorProfile[]; shops: Shop[];
  close: () => void; saved: (profile: CreatorProfile) => void;
}) {
  const [draft,setDraft]=useState<Draft>(()=>draftOf(profile));
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [password,setPassword]=useState('');
  const [identifying,setIdentifying]=useState(false);
  const [linkHint,setLinkHint]=useState('');
  const owned=kind==='owned';
  const working=busy||identifying;
  function update<K extends keyof Draft>(key: K,value: Draft[K]) {setDraft(old=>({...old,[key]:value}));}
  function homepageInput(value:string) {
    const nickname=value.match(/(?:^|\s)@([^\r\n]{1,80}?)\s+在小红书/)?.[1]?.trim()||'';
    setDraft(old=>({...old,profile_url:value,name:old.name||nickname}));setLinkHint('');setError('');
  }
  async function identify() {
    if(working)return;
    setIdentifying(true);setError('');setLinkHint('');
    try {
      const result=await api<{profile_url:string;name:string}>('/bloggers-resolve',{profile_url:draft.profile_url});
      setDraft(old=>({...old,profile_url:result.profile_url,name:old.name||result.name}));
      setLinkHint('主页已识别，保存后可到“笔记采集”获取该博主的笔记。');
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setIdentifying(false);}
  }
  function cancel() {
    if(working)return;
    if((password||JSON.stringify(draft)!==JSON.stringify(draftOf(profile)))&&!window.confirm('还有未保存的修改，确认关闭？'))return;
    close();
  }
  async function submit() {
    if(working)return;
    setBusy(true);setError('');
    try {
      const result=await api<{profile:CreatorProfile}>(route(kind)+'-save', {...draft,publish_password:password,id:profile?.id,expected_version:profile?.version});
      saved(result.profile);
    } catch(e) {setError(e instanceof Error?e.message:String(e));}
    finally {setBusy(false);}
  }
  return <Modal title={(profile?'编辑':'添加')+(owned?'我的账号':'竞品博主')} close={cancel}>
    <form className="creator-form" onSubmit={e=>{e.preventDefault();void submit();}}>
      <p className="creator-form-intro">{owned?'给每台手机对应的账号设置名称和发布页密码，用来领取它自己的待发布笔记。':'保存博主主页后，在“笔记采集”跟踪他的笔记与互动变化。'}</p>
      <fieldset disabled={working}>
        <div className="creator-form-grid">
          {!owned&&<div className="creator-full"><label>小红书主页 / 分享内容<textarea aria-label="小红书主页 / 分享内容" rows={3} maxLength={4096} value={draft.profile_url} onChange={e=>homepageInput(e.target.value)} placeholder="直接粘贴小红书主页分享的整段文字，或 https://xhslink.cn/o/…"/></label><div className="creator-link-actions"><button type="button" disabled={!draft.profile_url.trim()} onClick={()=>void identify()}><RefreshCw size={14}/>{identifying?'正在识别…':'识别主页'}</button><small>支持 App 分享文字、短链接和完整主页地址。</small></div>{linkHint&&<small className="creator-link-hint" role="status">{linkHint}</small>}</div>}
          <label>账号名称 <span className="required-mark">*</span><input autoFocus required maxLength={80} value={draft.name} onChange={e=>update('name',e.target.value)} placeholder={owned?'例如：英语资料1号，手机用这个名称登录':'填写博主昵称'}/></label>
          {owned?<label>{profile?.publish_enabled?'重设发布页密码':'手机发布页密码'}<input type="password" autoComplete="new-password" required={!profile?.publish_enabled} minLength={6} maxLength={256} value={password} onChange={e=>setPassword(e.target.value)} placeholder={profile?.publish_enabled?'留空则保留原密码':'至少6个字符'}/><small>工作台的登录密码，无需填写小红书密码。{profile?.publish_enabled?'修改账号后，手机需要重新登录。':''}</small></label>:<>
            <label>小红书号<input maxLength={64} value={draft.platform_id} onChange={e=>update('platform_id',e.target.value)} placeholder="主页上显示的小红书号，可稍后补充"/></label>
            <label>内容赛道 / 定位<input maxLength={100} value={draft.niche} onChange={e=>update('niche',e.target.value)} placeholder="例如：英语演讲、教师资料、手抄报"/></label>
          </>}
          <label>店铺名称<input list="creator-shop-names" maxLength={120} value={draft.shop_name} onChange={e=>update('shop_name',e.target.value)} placeholder="可选已有店铺，也可填写新店铺"/><datalist id="creator-shop-names">{shops.map(s=><option key={s.id} value={s.name}/>)}</datalist></label>
          <label>状态<select value={draft.status} onChange={e=>update('status',e.target.value as Draft['status'])}><option value="active">{owned?'运营中':'关注中'}</option><option value="paused">{owned?'暂停运营':'暂不跟进'}</option></select></label>
          {!owned&&<label>用于研究哪个自有账号<select value={draft.account_id??''} onChange={e=>update('account_id',e.target.value?Number(e.target.value):null)}><option value="">暂不关联</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.name}{a.status==='paused'?'（暂停运营）':''}</option>)}</select></label>}
          <label className="creator-full">{owned?'运营备注':'关注原因 / 研究备注'}<textarea rows={3} maxLength={3000} value={draft.notes} onChange={e=>update('notes',e.target.value)} placeholder={owned?'记录账号的运营安排和需要注意的事':'为什么关注他？有哪些选题或内容表达值得研究？'}/></label>
        </div>
        {!owned&&<label className="creator-checkbox"><input type="checkbox" checked={draft.is_focus} onChange={e=>update('is_focus',e.target.checked)}/>设为重点关注</label>}
      </fieldset>
      {error&&<p className="creator-error" role="alert">{error}</p>}
      <div className="creator-form-footer"><button type="button" disabled={working} onClick={cancel}>取消</button><button className="primary" disabled={working}><Check size={16}/>{identifying?'正在识别…':busy?'正在保存…':'保存资料'}</button></div>
    </form>
  </Modal>;
}

function ProfileDetails({profile,admin,close,edit,showProducts}: {profile:CreatorProfile;admin:boolean;close:()=>void;edit:()=>void;showProducts:(shop:string)=>void}) {
  const owned=profile.kind==='owned';
  const fields: [string,string][]=[...(owned?[['手机登录名称',profile.name],['手机发布页',profile.publish_enabled?'已设置密码':'尚未设置密码'],['待发布笔记',String(profile.pending_notes||0)]] as [string,string][]:[['小红书号',profile.platform_id],['内容赛道 / 定位',profile.niche],['关联自有账号',profile.account_name||'']] as [string,string][]),['店铺名称',profile.shop_name],
    [owned?'运营备注':'关注原因 / 研究备注',profile.notes]];
  return <Modal title={owned?'我的账号资料':'竞品博主资料'} close={close}>
    <div className="creator-detail-head"><div className={'creator-avatar '+(owned?'owned':'')}>{profile.name.slice(0,1)}</div><div><h3>{profile.name}</h3><span className={'creator-status '+profile.status}>{profile.status==='active'?(owned?'运营中':'关注中'):(owned?'暂停运营':'暂不跟进')}</span></div></div>
    <div className="creator-detail-actions">{profile.profile_url&&<a className="button-link" href={profile.profile_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={15}/>打开小红书主页</a>}{profile.shop_name&&<button onClick={()=>showProducts(profile.shop_name)}><Store size={15}/>查看该店监控商品</button>}{admin&&<button onClick={edit}><Pencil size={15}/>编辑资料</button>}</div>
    <dl className="creator-details">{fields.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value||'未填写'}</dd></div>)}</dl>
    {owned&&<p className="creator-phone-hint">在“待发布笔记”里为这个账号安排内容，手机登录后只能看到分配给它的笔记。</p>}
    <p className="creator-updated">创建于 {dateTime(profile.created_at)} · 最近更新 {dateTime(profile.updated_at)}</p>
  </Modal>;
}

export default function CreatorLibrary({kind,admin,report,notify,showProducts,showNotes}: Props) {
  const owned=kind==='owned';
  const [profiles,setProfiles]=useState<CreatorProfile[]>([]);
  const [accounts,setAccounts]=useState<CreatorProfile[]>([]);
  const [shops,setShops]=useState<Shop[]>([]);
  const [loading,setLoading]=useState(true);
  const [loadError,setLoadError]=useState('');
  const [revision,setRevision]=useState(0);
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState('all');
  const [niche,setNiche]=useState('');
  const [accountFilter,setAccountFilter]=useState('');
  const [editing,setEditing]=useState<CreatorProfile|null|undefined>(undefined);
  const [details,setDetails]=useState<CreatorProfile|null>(null);
  const [pending,setPending]=useState<number|null>(null);
  const [entry,setEntry]=useState(false);
  useEffect(()=>{
    let alive=true;setLoading(true);setLoadError('');
    Promise.all([api<{profiles:CreatorProfile[]}>(route(kind)),owned?Promise.resolve({profiles:[] as CreatorProfile[]}):api<{profiles:CreatorProfile[]}>('/accounts'),api<{shops:Shop[]}>('/shops')])
      .then(([records,own,shopData])=>{if(alive){setProfiles(records.profiles);setAccounts(own.profiles);setShops(shopData.shops);}})
      .catch(e=>{if(alive)setLoadError(e instanceof Error?e.message:String(e));})
      .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;};
  },[kind,revision]);
  const refresh=()=>setRevision(v=>v+1);
  const active=profiles.filter(p=>p.status==='active').length;
  const focused=profiles.filter(p=>p.is_focus).length;
  const configured=profiles.filter(p=>p.publish_enabled).length;
  const niches=[...new Set(profiles.map(p=>p.niche).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const filtered=profiles.filter(p=>{
    const text=[p.name,p.platform_id,p.niche,p.shop_name,p.notes,p.audience,p.account_name].join(' ').toLowerCase();
    return text.includes(query.trim().toLowerCase())&&(!niche||p.niche===niche)&&(!accountFilter||String(p.account_id)===accountFilter)&&
      (filter==='all'||filter==='focus'&&!!p.is_focus||filter==='phone'&&!!p.publish_enabled||p.status===filter);
  });
  function saved(profile:CreatorProfile) {
    setProfiles(old=>[profile,...old.filter(p=>p.id!==profile.id)]);setEditing(undefined);setDetails(null);notify('账号资料已保存');refresh();
  }
  async function focus(profile:CreatorProfile) {
    if(pending!==null)return;setPending(profile.id);
    try {const result=await api<{profile:CreatorProfile}>('/bloggers-save',{...draftOf(profile),is_focus:!profile.is_focus,id:profile.id,expected_version:profile.version});setProfiles(old=>old.map(p=>p.id===profile.id?result.profile:p));}
    catch(e){report(e);refresh();}finally{setPending(null);}
  }
  async function remove(profile:CreatorProfile) {
    if(pending!==null||!window.confirm(`确认删除“${profile.name}”的资料？${owned?'手机登录将失效，该账号的笔记会保留在待发布列表，需要重新分配。':''}`))return;
    setPending(profile.id);
    try {await api(route(kind)+'-delete',{id:profile.id,expected_version:profile.version,confirm:true});setProfiles(old=>old.filter(p=>p.id!==profile.id));setDetails(null);notify('账号资料已删除');refresh();}
    catch(e){report(e);refresh();}finally{setPending(null);}
  }
  function openProducts(shop:string) {setDetails(null);showProducts(shop);}
  return <section className="creator-library" aria-label={owned?'我的小红书账号':'博主竞品库'}>
    <div className="creator-summary">
      <button className={filter==='all'?'chosen':''} onClick={()=>setFilter('all')}>{owned?<CircleUserRound size={19}/>:<UsersRound size={19}/>}<span>{owned?'全部账号':'全部博主'}<strong>{profiles.length}</strong></span></button>
      <button className={filter==='active'?'chosen':''} onClick={()=>setFilter('active')}><Bookmark size={19}/><span>{owned?'运营中':'关注中'}<strong>{active}</strong></span></button>
      <button className={filter===(owned?'phone':'focus')?'chosen':''} onClick={()=>setFilter(owned?'phone':'focus')}>{owned?<Smartphone size={19}/>:<Star size={19}/>}<span>{owned?'已设发布密码':'重点关注'}<strong>{owned?configured:focused}</strong></span></button>
    </div>
    <div className="panel creator-panel">
      <div className="creator-tools">
        <div className="creator-filters"><label className="creator-search"><Search size={17}/><input aria-label={owned?'搜索我的账号':'搜索竞品博主'} value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索名称、小红书号、店铺或备注"/></label>
          {!owned&&<select aria-label="按赛道筛选" value={niche} onChange={e=>setNiche(e.target.value)}><option value="">全部赛道</option>{niches.map(n=><option key={n}>{n}</option>)}</select>}
          <select aria-label="按账号状态筛选" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">全部状态</option><option value="active">{owned?'运营中':'关注中'}</option><option value="paused">{owned?'暂停运营':'暂不跟进'}</option><option value={owned?'phone':'focus'}>{owned?'已设发布密码':'重点关注'}</option></select>
          {!owned&&accounts.length>0&&<select aria-label="按自有账号筛选" value={accountFilter} onChange={e=>setAccountFilter(e.target.value)}><option value="">全部关联账号</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select>}
        </div>
        <div className="creator-tool-actions">{!owned&&<button onClick={()=>showNotes(null)}><RefreshCw size={15}/>笔记采集</button>}{owned&&<button onClick={()=>setEntry(true)}><Smartphone size={15}/>手机发布页</button>}<button disabled={loading} onClick={refresh} aria-label="刷新账号列表"><RefreshCw size={15}/><span>刷新</span></button>{admin&&<button className="primary" onClick={()=>setEditing(null)}><Plus size={16}/>{owned?'添加我的账号':'添加博主'}</button>}</div>
      </div>
      {loadError&&<div className="creator-load-error" role="alert">读取失败：{loadError}<button onClick={refresh}>重试</button></div>}
      {loading?<div className="creator-loading" role="status">正在读取账号资料…</div>:profiles.length===0&&!loadError?<Empty title={owned?'先添加你的第一个小红书账号':'把值得研究的同行收进来'} text={owned?'为每台手机设置账号名称和发布页密码，让笔记直接送到对应账号。':'保存博主主页、店铺和关注原因，下次研究选题时直接找到他。'}>{admin&&<button className="primary" onClick={()=>setEditing(null)}><Plus size={16}/>{owned?'添加我的账号':'添加第一个博主'}</button>}</Empty>:filtered.length===0&&!loadError?<Empty title="没有符合条件的账号" text="试试其他关键词，或清空筛选条件。"><button onClick={()=>{setQuery('');setFilter('all');setNiche('');setAccountFilter('');}}>清空筛选</button></Empty>:
        <div className="creator-grid">{filtered.map(profile=><article className={'creator-card '+(profile.status==='paused'?'is-paused':'')} key={profile.id}>
          <div className="creator-card-head"><button className="creator-identity" onClick={()=>setDetails(profile)}><span className={'creator-avatar '+(owned?'owned':'')}>{profile.name.slice(0,1)}</span><span><strong>{profile.name}</strong><small>{owned?'手机登录名称：'+profile.name:profile.platform_id?'小红书号：'+profile.platform_id:'小红书号待补充'}</small></span></button>{!owned&&(admin?<button className={'creator-focus '+(profile.is_focus?'selected':'')} disabled={pending!==null} onClick={()=>void focus(profile)} aria-label={(profile.is_focus?'取消重点关注：':'重点关注：')+profile.name} title={profile.is_focus?'取消重点关注':'设为重点关注'}><Star size={19} fill={profile.is_focus?'currentColor':'none'}/></button>:!!profile.is_focus&&<Star className="creator-focus-static" size={19} fill="currentColor"/>)}</div>
          <div className="creator-card-tags"><span className={'creator-status '+profile.status}>{profile.status==='active'?(owned?'运营中':'关注中'):(owned?'暂停运营':'暂不跟进')}</span>{!owned&&profile.niche&&<span className="creator-niche">{profile.niche}</span>}</div>
          <dl className="creator-card-meta"><div><dt>店铺</dt><dd>{profile.shop_name||'未关联店铺'}</dd></div><div><dt>{owned?'待发布':'用于研究'}</dt><dd>{owned?`${profile.pending_notes||0} 篇笔记`:(profile.account_name||'暂未关联自有账号')}</dd></div></dl>
          <p className={'creator-card-note '+(!profile.notes?'placeholder':'')}>{profile.notes||(owned?'可在资料中记录运营安排。':'可记录值得研究的选题和关注原因。')}</p>
          {owned&&<button className="creator-phone-link" onClick={()=>profile.publish_enabled?setEntry(true):admin?setEditing(profile):setDetails(profile)}><Smartphone size={15}/>{profile.publish_enabled?'手机登录领取笔记':'请先设置手机发布密码'}<ArrowUpRight size={14}/></button>}
          {!owned&&<button className="creator-phone-link" onClick={()=>showNotes(profile)}><Bookmark size={15}/>查看采集笔记<ArrowUpRight size={14}/></button>}<div className="creator-card-footer"><button className="creator-detail-button" onClick={()=>setDetails(profile)}>查看资料<ArrowUpRight size={14}/></button><div>{profile.profile_url&&<a href={profile.profile_url} target="_blank" rel="noopener noreferrer" aria-label={'打开'+profile.name+'的小红书主页'} title="打开小红书主页"><ExternalLink size={16}/></a>}{admin&&<><button onClick={()=>setEditing(profile)} aria-label={'编辑'+profile.name} title="编辑资料"><Pencil size={16}/></button><button disabled={pending!==null} onClick={()=>void remove(profile)} aria-label={'删除'+profile.name} title="删除资料"><Trash2 size={16}/></button></>}</div></div>
        </article>)}</div>}
      {!loading&&profiles.length>0&&<div className="creator-list-footer"><span>显示 {filtered.length} / {profiles.length} 个{owned?'账号':'博主'}</span><span>{admin?'团队共享 · 管理员可编辑':'团队共享 · 当前为只读访问'}</span></div>}
    </div>
    {!owned&&<p className="creator-footnote">先在“我的账号”中添加自己的账号，再为竞品博主选择对应的研究账号。</p>}
    {entry&&<PhoneEntry close={()=>setEntry(false)}/>}
    {editing!==undefined&&<ProfileEditor key={editing?.id??'new'} kind={kind} profile={editing??undefined} accounts={accounts} shops={shops} close={()=>setEditing(undefined)} saved={saved}/>}
    {details&&<ProfileDetails profile={details} admin={admin} close={()=>setDetails(null)} edit={()=>{setDetails(null);setEditing(details);}} showProducts={openProducts}/>}
  </section>;
}
