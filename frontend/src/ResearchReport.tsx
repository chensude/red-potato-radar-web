import { useRef, useState } from 'react';
import { ArrowRight, Download, Heart, Lightbulb, MessageCircle, Star, TrendingUp } from 'lucide-react';
import { dateTime, num } from './api';
import type { Note, CollectionDetail } from './NoteCollectionShared';
import CollectionDetails from './CollectionDetails';
import { useViewState } from './workspaceMemory';

type Analysis = {
  topics: { name: string; summary: string; notes: string[]; count: number }[];
  keywords: { keyword: string; count: number }[];
  styles: Record<string, string[]>;
  insights: string[];
  suggestions: { topic: string; reason: string; notes: string[] }[];
};
type Result = Analysis & {
  meta: { keyword: string; model: string; created_at: string; collected: number; analyzed: number; skipped: number; target_count: number };
  stats: {
    total_notes: number; total_likes: number | null; total_collects: number | null; total_comments: number | null;
    known_likes: number; known_collects: number; known_comments: number;
    top_authors: { name: string; count: number }[]; top_notes: Note[];
  };
  notes: Note[];
  warnings: string[];
};
export type ResearchReport = {
  id: string; keyword: string; status: string; stage: string; message: string;
  created_at: string; updated_at: string; completed_at: string | null;
  collected: number; analyzed: number; skipped: number; batch_done: number; batch_total: number; ai_calls: number;
  target_count?:number;
  collection?:{requests:number;failures:number;details:CollectionDetail[]}|null;
  result: Result | null;
};

const tabs = [
  ['overview', '重点速览'], ['ranking', '互动排行'], ['ideas', '选题建议'], ['analysis', '深入分析'],
] as const;
type Tab = typeof tabs[number][0];

export function ReportContent({ report, onNote }: { report: ResearchReport; onNote: (id: string) => void }) {
  const r = report.result!;
  const [tab, setTab] = useViewState<Tab>('report:'+report.id+':tab','overview');
  const tablist = useRef<HTMLDivElement>(null);
  const notes = new Map(r.notes.map(n => [n.id, n]));
  const top = Math.max(1, ...r.topics.map(t => t.count));

  function navigate(value: Tab) {
    setTab(value);
    tablist.current?.scrollIntoView({ block: 'nearest' });
    tablist.current?.querySelector<HTMLButtonElement>(`[data-tab="${value}"]`)?.focus({ preventScroll: true });
  }

  // Report text may cite opaque IDs. Make those references readable and clickable.
  function readable(value: string) {
    return value.split(/([a-f0-9]{24})/gi).map((part, i) => {
      const note = notes.get(part.toLowerCase());
      return note ? <button className="report-inline-note" key={i} onClick={() => onNote(note.id)}>《{note.title || '未提供标题的笔记'}》</button> : part;
    });
  }

  function evidence(ids: string[]) {
    return <div className="report-evidence"><span>参考笔记</span>{ids.slice(0, 3).map(id => {
      const note = notes.get(id);
      return <button key={id} onClick={() => onNote(id)} title={note?.title || '查看参考笔记'}>
        <span>{note?.title || '未提供标题的笔记'}</span><ArrowRight size={13} />
      </button>;
    })}</div>;
  }

  function ranking(limit?: number) {
    const list = limit ? r.stats.top_notes.slice(0, limit) : r.stats.top_notes;
    return list.length ? <ol className="report-ranking">{list.map((n, i) => <li key={n.id}>
      <button onClick={() => onNote(n.id)}>
        <span className={'report-rank-number ' + (i < 3 ? 'leading' : '')}>{String(i + 1).padStart(2, '0')}</span>
        <span className="report-rank-copy"><strong>{n.title || '未提供标题'}</strong><small>{n.author_name || '作者未知'}</small>
          <span className="report-note-metrics"><span><Heart size={13} />赞 <b>{num(n.likes)}</b></span><span><Star size={13} />藏 <b>{num(n.collects)}</b></span><span><MessageCircle size={13} />评 <b>{num(n.comments)}</b></span></span>
        </span><ArrowRight size={16} className="report-row-arrow" />
      </button>
    </li>)}</ol> : <p className="report-empty">本次样本未提供互动数据，暂时无法排名。</p>;
  }

  function ideas(limit?: number) {
    const list = limit ? r.suggestions.slice(0, limit) : r.suggestions;
    return list.length ? <div className="report-ideas">{list.map((s, i) => <article key={i}>
      <span className="report-idea-number">选题 {String(i + 1).padStart(2, '0')}</span>
      <h4>{s.topic}</h4>
      <details><summary>为什么值得尝试</summary><p>{readable(s.reason)}</p></details>
      {evidence(s.notes)}
    </article>)}</div> : <p className="report-empty">本次分析没有生成带参考笔记的选题建议。</p>;
  }

  return <div className="research-report report-layout" aria-label="热点研究报告">
    <div className="report-heading"><div><span className="report-eyebrow">热点研究报告</span><h2>{r.meta.keyword}</h2>
      <p>{dateTime(r.meta.created_at)} · 分析 {r.meta.analyzed} 篇笔记 · {r.suggestions.length} 个选题方向</p>
    </div><details className="workflow-export"><summary>导出报告</summary><div className="report-downloads"><a className="button-link small" href={'/api/xhs/report-export?id=' + report.id + '&format=md'}><Download size={14} />Markdown 文档</a><a className="button-link small" href={'/api/xhs/report-export?id=' + report.id + '&format=json'}><Download size={14} />JSON 数据</a></div></details></div>

    {r.meta.collected < r.meta.target_count && <p className="report-sample-notice">本次目标 {r.meta.target_count} 篇，实际采集 {r.meta.collected} 篇；以下结论基于实际样本。</p>}
    {r.meta.analyzed === 0 ? <div className="callout">这次采到的笔记已在该关键词下分析过，没有重复消耗 AI 额度。请查看历史报告，或勾选“重新分析历史笔记”再研究。</div> : <>
      <div className="report-tabs" role="tablist" aria-label="报告内容" ref={tablist} onKeyDown={e => {
        const index = tabs.findIndex(([id]) => id === tab);
        const next = e.key === 'ArrowRight' ? (index + 1) % tabs.length : e.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
        if (next >= 0) { e.preventDefault(); navigate(tabs[next][0]); }
      }}>{tabs.map(([id, label]) => <button key={id} id={'report-tab-' + id} data-tab={id} role="tab" aria-selected={tab === id} aria-controls={'report-panel-' + id} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{label}{id === 'ideas' && <span>{r.suggestions.length}</span>}</button>)}</div>

      <div className="report-panel" role="tabpanel" id={'report-panel-' + tab} aria-labelledby={'report-tab-' + tab} tabIndex={0}>
        {tab === 'overview' && <>
          <p className="report-guide">先看哪些笔记互动高，再挑一个适合自己写的选题。点击笔记标题，可查看内容与数据。</p>
          <div className="report-overview-columns">
            <section className="report-card"><div className="report-card-heading"><h3><TrendingUp size={18} />先看这些高互动笔记</h3><button onClick={() => navigate('ranking')}>完整排行 <ArrowRight size={14} /></button></div>
              <p className="report-caption">样本前 5 篇 · 按已知点赞＋收藏＋评论之和排序</p>{ranking(5)}
            </section>
            <section className="report-card report-card-ideas"><div className="report-card-heading"><h3><Lightbulb size={18} />接下来可以写什么</h3><button onClick={() => navigate('ideas')}>全部选题 <ArrowRight size={14} /></button></div>
              <p className="report-caption">先展示前 3 个方向 · AI 建议，结合你的账号选择</p>{ideas(3)}
            </section>
          </div>
          <button className="report-deeper" onClick={() => navigate('analysis')}><span><strong>想弄清这些内容有哪些共性？</strong><small>继续看话题分布、标题写法、正文结构和分析洞察</small></span><ArrowRight size={18} /></button>
        </>}

        {tab === 'ranking' && <section className="report-card report-full-ranking"><div className="report-card-heading"><h3>高互动笔记 TOP 10</h3><span>{r.stats.top_notes.length} 篇</span></div><p className="report-caption">按样本中已知的点赞＋收藏＋评论之和排序，缺失值显示“—”。这是本次样本排名，累计互动不代表今日新增。</p>{ranking()}</section>}

        {tab === 'ideas' && <section className="report-ideas-section"><h3>接下来可以写什么</h3><p className="report-caption">这些是基于样本的创作建议。展开“为什么值得尝试”看理由，点击参考笔记核对内容。</p>{ideas()}</section>}

        {tab === 'analysis' && <div className="report-analysis">
          <section className="report-card"><h3>主要话题</h3><p className="report-caption">一篇笔记可能涉及多个话题，数量不宜直接相加。</p>{r.topics.map((t, i) => <details className="report-topic" key={i}><summary><span>{t.name}</span><b>{t.count} 篇</b></summary><progress aria-label={t.name} value={t.count} max={top} /><p>{readable(t.summary)}</p>{evidence(t.notes)}</details>)}</section>
          <section className="report-card"><h3>内容写法</h3><div className="report-styles">{[['titles', '标题怎么写'], ['structure', '正文怎么组织'], ['language', '语言有什么特点'], ['images', '图片信息范围']].map(([key, title]) => <details key={key}><summary>{title}</summary>{r.styles[key]?.length ? <ul>{r.styles[key].map((s, i) => <li key={i}>{readable(s)}</li>)}</ul> : <p>当前样本不足以判断。</p>}</details>)}</div></section>
          <section className="report-card"><h3>分析洞察</h3><p className="report-caption">AI 基于样本的观察与推测，不代表确定的流量因果关系。</p>{r.insights.length ? <ul className="report-insights">{r.insights.map((s, i) => <li key={i}>{readable(s)}</li>)}</ul> : <p className="report-empty">本次分析未提供洞察。</p>}</section>
          <div className="report-analysis-bottom"><section className="report-card"><h3>高频关键词</h3><p className="report-caption">数字表示包含该词的样本笔记数。</p><div className="report-keywords">{r.keywords.map(k => <span key={k.keyword}>{k.keyword}<b>{k.count}</b></span>)}</div></section>
            <section className="report-card"><h3>样本作者</h3><p className="report-caption">按入选样本篇数排序，不代表作者热度排名。</p>{r.stats.top_authors.map((a, i) => <div className="report-author" key={i}><span>{a.name}</span><small>{a.count} 篇</small></div>)}</section></div>
        </div>}
      </div>
    </>}

    <details className="report-data"><summary>样本数据与报告说明 · 采集 {r.meta.collected} 篇 / 分析 {r.meta.analyzed} 篇</summary>
      <p>采集目标 {r.meta.target_count} 篇 · 跳过已分析 {r.meta.skipped} 篇 · AI 请求 {report.ai_calls} 次 · 模型 {r.meta.model}</p>
      <div className="report-totals">{[['likes', '点赞'], ['collects', '收藏'], ['comments', '评论']].map(([key, label]) => <div key={key}><span>样本累计{label}</span><strong>{num(r.stats[('total_' + key) as 'total_likes' | 'total_collects' | 'total_comments'])}</strong><small>{r.stats[('known_' + key) as 'known_likes' | 'known_collects' | 'known_comments']}/{r.stats.total_notes} 篇提供数据</small></div>)}</div>
      <CollectionDetails collection={report.collection}/>
      <ul>{r.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
    </details>
  </div>;
}
