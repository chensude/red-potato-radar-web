export type DemandEvidence = {kind:string;label:string;quote:string;comment_id:string|null;note_id:string;author_name?:string|null};
export type ResearchCoverage = {searched:number;selected:number;completed:number;comments:number;authors:number;prior_sources:number;note_ids:string[];total_linked_sources:number;truncated:boolean};

export const discoveryCategories = ['全部方向','教师教育','亲子手工','职场办公','生活指南'] as const;
export type DiscoveryCategory = typeof discoveryCategories[number];
export type CoverCandidate = {url:string;kind:'note'|'product';source_id:string};
export type DirectionVisual = {src:string;tone:'sage'|'blue'|'peach'|'sand'|'lilac'|'mint'};

const visualTones:DirectionVisual['tone'][]=['sage','blue','peach','sand','lilac','mint'];
const allVisuals=['parent-meeting','classroom-decor','paper-craft','teacher-handbook','interview-cards','family-study'];

function stableVisualIndex(value:string,length:number):number {
  let hash=2166136261;
  for(const character of value){hash^=character.codePointAt(0)||0;hash=Math.imul(hash,16777619);}
  return (hash>>>0)%length;
}

/**
 * Pick a stable local illustration for each direction. Strong topic matches stay
 * recognisable; broad topics rotate through a relevant pool so a research grid
 * never looks like several copies of the same product.
 */
export function directionVisual(title:string,identity=''):DirectionVisual {
  const key=(identity||title)+'|'+title;
  let pool:string[];
  if(/家长会/.test(title))pool=['parent-meeting'];
  else if(/研学|自然观察|旅行|旅游|户外|路线/.test(title))pool=['family-study'];
  else if(/手抄报|立体|手工|折纸|捏捏|黏土|手作/.test(title))pool=['paper-craft'];
  else if(/教室|环创|布置/.test(title))pool=['classroom-decor'];
  else if(/面试|职场|简历|办公/.test(title))pool=['interview-cards'];
  else if(/班主任|班级管理|教师|课件|教学|学生|小学|初中|幼儿园/.test(title))pool=['teacher-handbook','classroom-decor','parent-meeting','family-study'];
  else pool=allVisuals;
  const slug=pool[stableVisualIndex(key,pool.length)];
  return {src:'/starter-covers/'+slug+'.webp',tone:visualTones[stableVisualIndex(key+'|tone',visualTones.length)]};
}

/** Backwards-compatible path helper used by existing callers and tests. */
export function directionIllustration(title:string,identity=''):string {
  return directionVisual(title,identity).src;
}

export function coverOptions(src?:string|null,candidates:CoverCandidate[]=[]):CoverCandidate[] {
  const result:CoverCandidate[]=[];
  for(const value of [...candidates,...(src?[{url:src,kind:'note' as const,source_id:''}]:[])]){
    const url=safeImageUrl(value?.url);
    if(url&&!result.some(item=>item.url===url))result.push({...value,url});
    if(result.length>=12)break;
  }
  return result;
}

/** These are starting questions, not current market findings or sales rankings. */
export const discoverySeeds: {title:string;category:DiscoveryCategory;scene:string;format:string;tone:string}[] = [
  {title:'家长会 PPT',category:'教师教育',scene:'老师开家长会，需要哪些可编辑资料？',format:'PPT / 逐页讲稿',tone:'sage'},
  {title:'教室环创素材',category:'教师教育',scene:'教室布置，有哪些重复采购的场景？',format:'可打印素材 / 布置方案',tone:'blue'},
  {title:'立体手抄报',category:'亲子手工',scene:'阅读与节日作业，家长需要怎样的辅助？',format:'打印模板 / 制作步骤',tone:'peach'},
  {title:'新手班主任手册',category:'教师教育',scene:'刚接班的老师，哪些任务最需要模板？',format:'清单 / 工作手册',tone:'sand'},
  {title:'结构化面试练习卡',category:'职场办公',scene:'针对哪类岗位，练习材料才足够具体？',format:'题卡 / 回答框架',tone:'lilac'},
  {title:'亲子研学手册',category:'生活指南',scene:'一个地点、一种年龄，能做什么小产品？',format:'路线 / 观察任务',tone:'mint'},
];

export function inferDiscoveryCategory(title:string):DiscoveryCategory {
  if(/家长会|教师|班主任|教室|课件|环创|教学|学生|小学|幼儿园/i.test(title))return '教师教育';
  if(/手抄报|亲子|手工|绘本|儿童/i.test(title))return '亲子手工';
  if(/面试|办公|职场|简历|工作|excel|notion/i.test(title))return '职场办公';
  return '生活指南';
}

export function safeNoteUrl(id:string, url?:string):string {
  try {
    const parsed=new URL(url||'');
    if(parsed.protocol==='https:'&&['www.xiaohongshu.com','xiaohongshu.com'].includes(parsed.hostname)&&!parsed.username&&!parsed.password)return parsed.href;
  }catch{ /* Use a canonical URL only for a valid platform note ID. */ }
  return /^[a-f0-9]{24}$/i.test(id)?'https://www.xiaohongshu.com/explore/'+id:'';
}

export function safeImageUrl(value?:string|null):string {
  if(!value)return '';
  if(/^\/api\/opportunities\/cover\?id=[a-f0-9]{24}&v=/.test(value))return value;
  try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:'';}catch{return '';}
}

/** Count unique referenced comments within each label, never raw duplicated AI evidence rows. */
export function summarizeDemand(evidence:DemandEvidence[]) {
  const unique=new Map<string,DemandEvidence>();
  const labels=new Map<string,Set<string>>();
  for(const item of evidence){
    if(item.kind!=='comment'||!item.comment_id||!item.quote.trim())continue;
    const key=item.note_id+':'+item.comment_id;
    if(!unique.has(key))unique.set(key,item);
    const label=item.label.trim()||'其他需求';
    if(!labels.has(label))labels.set(label,new Set());
    labels.get(label)!.add(key);
  }
  const comments=[...unique.values()];
  return {
    comments,
    groups:[...labels.entries()].map(([label,ids])=>({label,count:ids.size})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label,'zh-CN')),
    purchaseMentions:comments.filter(e=>/有偿|付费|价格|多少钱|怎么购买|怎么买|购买链接|想买|要买|收费|付款/.test(e.quote)).length,
    requests:comments.filter(e=>/求|分享|获取|怎么领|如何获得|怎么获得|怎么拿|哪里下载|链接|发我/.test(e.quote)).length,
  };
}

export function sourceAuthorCount(notes:{author_id?:string|null;author_name?:string|null}[]):number {
  return new Set(notes.map(note=>note.author_id?.trim()?'id:'+note.author_id.trim():note.author_name?.trim()?'name:'+note.author_name.trim():'').filter(Boolean)).size;
}

export function researchCoverageText(coverage:ResearchCoverage):string {
  const count=new Set(coverage.note_ids).size;
  return `本次结论基于 ${count} 篇${coverage.prior_sources?`（含 ${coverage.prior_sources} 篇历史依据）`:''}${coverage.truncated?` · 已收录 ${coverage.total_linked_sources} 篇`:''}`;
}

export function isActiveResearch(status?:string):boolean {
  return !!status&&['queued','running','analyzing'].includes(status);
}
