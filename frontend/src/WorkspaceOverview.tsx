import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronRight, CircleUserRound, FileText, LineChart, Plus, Radar, RefreshCw, ShoppingBag, Star, UsersRound } from 'lucide-react';
import type { CreatorProfile, Product, Series, Status, User } from './types';
import { api, dateTime, num } from './api';
import { Chart } from './components';

function ProductThumb({product}:{product:Product}) {
  const [missing,setMissing]=useState(false);
  return <span className="overview-product-cover">{product.cover&&!missing?<img src={product.cover} alt="" onError={()=>setMissing(true)}/>:<ShoppingBag size={21}/>}</span>;
}

export default function WorkspaceOverview({products,loading,user,status,revision,navigate,openProduct}:{
  products:Product[];loading:boolean;user:User;status:Status|null;revision:number;navigate:(tab:string)=>void;openProduct:(product:Product)=>void;
}) {
  const [accounts,setAccounts]=useState<CreatorProfile[]>([]);
  const [bloggers,setBloggers]=useState<CreatorProfile[]>([]);
  const [series,setSeries]=useState<Series|null>(null);
  const [ready,setReady]=useState(false);
  const [error,setError]=useState('');
  const [reload,setReload]=useState(0);
  const [compact,setCompact]=useState(()=>window.matchMedia('(max-width: 650px)').matches);
  useEffect(()=>{
    const media=window.matchMedia('(max-width: 650px)');
    const resized=()=>setCompact(media.matches);
    media.addEventListener('change',resized);return()=>media.removeEventListener('change',resized);
  },[]);
  useEffect(()=>{
    let alive=true;setReady(false);setError('');
    Promise.all([api<{profiles:CreatorProfile[]}>('/accounts'),api<{profiles:CreatorProfile[]}>('/bloggers'),api<Series>('/series?days=7')])
      .then(([own,competitors,history])=>{if(alive){setAccounts(own.profiles);setBloggers(competitors.profiles);setSeries(history);}})
      .catch(e=>{if(alive)setError(e instanceof Error?e.message:String(e));})
      .finally(()=>{if(alive)setReady(true);});
    return()=>{alive=false;};
  },[revision,reload]);
  const busy=loading||!ready;
  const ranking=products.filter(product=>product.today!==null).sort((a,b)=>(b.today??0)-(a.today??0)).slice(0,5);
  const watched=bloggers.filter(profile=>profile.status==='active').slice(0,4);
  const activeAccounts=accounts.filter(profile=>profile.status==='active').length;
  const focused=products.filter(product=>product.is_focus).length;
  const hasHistory=series?.points.some(point=>point.sales!==null);
  const date=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'long'}).format(new Date());
  const stats=[{label:'监控商品',value:products.length,detail:'持续观察商品的销量变化',icon:ShoppingBag,tab:'board'},
    {label:'竞品博主',value:bloggers.length,detail:'保存值得研究的同行',icon:UsersRound,tab:'bloggers'},
    {label:'我的账号',value:accounts.length,detail:`${activeAccounts} 个账号运营中`,icon:CircleUserRound,tab:'accounts'},
    {label:'重点商品',value:focused,detail:'优先跟进的商品清单',icon:Star,tab:'board'}];
  return <section className="workspace-overview" aria-label="运营工作台概览">
    <div className="overview-welcome"><div><p className="overview-date">{date}</p><h1>今天，也要有好内容<span>。</span></h1><p>从看同行、看商品，到安排自己的账号，一起有条理地开始。</p></div>{user.role==='admin'&&<button className="primary" onClick={()=>navigate('accounts')}><Plus size={16}/>管理我的账号</button>}</div>
    {error&&<div className="overview-error" role="alert">概览读取失败：{error}<button onClick={()=>setReload(value=>value+1)}><RefreshCw size={15}/>重试</button></div>}
    <div className="overview-stats">{stats.map(({label,value,detail,icon:Icon,tab})=><button className="overview-stat" key={label} onClick={()=>navigate(tab)}><span className="overview-stat-top"><span>{label}</span><Icon size={19}/></span><strong>{busy||error?'—':num(value)}</strong><small>{detail}</small></button>)}</div>
    <div className="overview-grid">
      <section className="overview-card overview-ranking"><div className="overview-card-heading"><h2><span className="overview-heading-dot"/>竞品今日增量榜</h2><button onClick={()=>navigate('board')}>全部商品<ChevronRight size={15}/></button></div><p className="overview-card-caption">看看哪些商品值得进一步研究</p>
        {busy?<div className="overview-empty">正在读取商品数据…</div>:ranking.length?<div className="overview-ranking-list">{ranking.map((product,index)=><button className="overview-ranking-row" key={product.id} onClick={()=>openProduct(product)}><span className={'overview-rank '+(index<3?'top':'')}>{index+1}</span><ProductThumb product={product}/><span className="overview-product-copy"><strong>{product.title}</strong><small>{product.shop_name||'店铺待补充'}</small></span><span className="overview-sales"><strong>{num(product.today)}{(product.today_partial||product.today_manual||product.today_recovered)&&<sup>*</sup>}</strong><small>昨日 {num(product.yesterday)}</small></span></button>)}</div>:<div className="overview-empty"><Radar size={31}/><strong>还没有可比较的销量数据</strong><p>添加商品并积累采集快照后，在这里查看近期变化。</p><button onClick={()=>navigate('board')}>前往竞品监控<ArrowRight size={14}/></button></div>}
        {ranking.length>0&&<p className="overview-ranking-note">公开已售的快照增量，仅供研究参考。* 表示数据不完整、人工校准或曾回退。</p>}
      </section>
      <section className="overview-card overview-own-accounts"><div className="overview-card-heading"><h2>我的账号</h2><button onClick={()=>navigate('accounts')}>管理账号<ChevronRight size={15}/></button></div><p className="overview-card-caption">电脑准备内容，对应手机领取发布</p>
        {busy?<div className="overview-empty">正在读取账号…</div>:accounts.length?<div className="overview-profile-list">{accounts.slice(0,4).map(profile=><button key={profile.id} onClick={()=>navigate('accounts')}><span className="overview-avatar">{Array.from(profile.name)[0]}</span><span className="overview-profile-copy"><strong>{profile.name}</strong><small>{`${profile.pending_notes||0} 篇待发布笔记`}</small></span><span className={'overview-profile-label '+(profile.publish_enabled?'configured':'')}><FileText size={13}/>{profile.publish_enabled?'可手机登录':'待设密码'}</span></button>)}</div>:<div className="overview-empty"><CircleUserRound size={31}/><strong>先添加对应手机的发布账号</strong><p>设置发布页密码，手机登录后只能领取对应账号的笔记。</p><button onClick={()=>navigate('accounts')}>{user.role==='admin'?'添加我的账号':'查看账号资料'}<ArrowRight size={14}/></button></div>}
      </section>
      <section className="overview-card overview-trend"><div className="overview-card-heading"><h2>近 7 日已售增量</h2><span className="overview-card-tag">监控商品汇总</span></div>
        {busy?<div className="overview-empty">正在读取历史快照…</div>:hasHistory&&series?<><Chart points={series.points} hourly={false} compact={compact}/><p className="overview-card-caption">缺少基线的日期留空；完整口径请前往店铺分析查看。</p></>:<div className="overview-empty compact"><LineChart size={30}/><strong>让每一天的变化慢慢积累</strong><p>有足够的有效快照后，这里会展示每日增量趋势。</p></div>}
      </section>
      <section className="overview-card overview-bloggers"><div className="overview-card-heading"><h2>关注中的同行</h2><button onClick={()=>navigate('bloggers')}>博主竞品库<ChevronRight size={15}/></button></div>
        {busy?<div className="overview-empty compact">正在读取博主…</div>:watched.length?<div className="overview-profile-list">{watched.map(profile=><button key={profile.id} onClick={()=>navigate('bloggers')}><span className="overview-avatar neutral">{Array.from(profile.name)[0]}</span><span className="overview-profile-copy"><strong>{profile.name}{!!profile.is_focus&&<Star size={13} fill="currentColor"/>}</strong><small>{profile.notes||profile.niche||'关注原因待补充'}</small></span><ChevronRight size={15}/></button>)}</div>:<div className="overview-empty compact"><UsersRound size={30}/><strong>收好值得研究的同行</strong><button onClick={()=>navigate('bloggers')}>前往博主竞品库<ArrowRight size={14}/></button></div>}
      </section>
      <section className="overview-card overview-routine"><div className="overview-card-heading"><h2>今天，从这里开始</h2><CheckCircle2 size={18}/></div><div className="overview-routine-steps"><button onClick={()=>navigate('bloggers')}><span>01</span><div><strong>整理关注的同行</strong><small>记录内容方向，积累研究线索</small></div><ArrowRight size={16}/></button><button onClick={()=>navigate('board')}><span>02</span><div><strong>看看商品的新变化</strong><small>结合近期数据，决定跟进优先级</small></div><ArrowRight size={16}/></button><button onClick={()=>navigate('pending')}><span>03</span><div><strong>安排今天要发布的笔记</strong><small>电脑写好，分配给对应手机</small></div><ArrowRight size={16}/></button></div><p className="overview-last-run">下次采集 {dateTime(status?.next_run)}</p></section>
    </div>
  </section>;
}
