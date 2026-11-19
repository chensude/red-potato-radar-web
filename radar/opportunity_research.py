"""Bounded, explicit direction research on the existing opportunity queue.

Search coverage and selection are recorded separately from AI findings. No network
work runs during reads, and a restart never silently retries a billable request.
"""
import json
import re
import secrets

from . import note_tracking as nt
from .research import settings as ai_settings
from .timeutil import stamp


MAX_SEARCH_PAGES = 2
MAX_NOTES = 4
MAX_COMMENTS = 100
MAX_COMMENT_PAGES = 3
LIMITS = {'search_count': 20, 'max_notes': 4, 'comments_per_note': 100,
          'tikhub_requests': 18, 'ai_calls': 1}


def select_samples(notes, keyword, limit=MAX_NOTES):
    """Transparent local screening, not a prediction of product success."""
    query = re.sub(r'\s+', '', keyword.lower())
    tokens = re.findall(r'[a-z0-9]+|[\u4e00-\u9fff]+', query)
    grams = {token[i:i+2] for token in tokens for i in range(len(token)-1)}
    ranked = []
    seen = set()
    for note in notes:
        if note['id'] in seen:
            continue
        seen.add(note['id'])
        corpus = re.sub(r'\s+', '', (note.get('title', '') + ' ' + note.get('body', '') +
                       ' '.join(note.get('tags') or [])).lower())
        exact = bool(query and query in corpus)
        overlap = sum(gram in corpus for gram in grams) / max(1, len(grams))
        if not exact and (not grams or overlap < .5):
            continue
        ranked.append((exact, overlap, (note.get('comments') or 0) > 0,
                       note.get('comments') or 0, note.get('collects') or 0, note))
    ranked.sort(key=lambda row: row[:5], reverse=True)
    selected, authors = [], set()
    for diverse in (True, False):
        for row in ranked:
            note = row[-1]
            if any(item['note']['id'] == note['id'] for item in selected):
                continue
            author = note.get('author_id') or note.get('author_name') or 'unknown'
            if diverse and author in authors:
                continue
            reason = '标题或正文匹配关键词' if row[0] else '标题或正文匹配部分关键词'
            if author != 'unknown' and author not in authors:
                reason += ' · 不同作者'
            if row[2]:
                reason += ' · 有公开评论'
            selected.append({'note': note, 'reason': reason})
            authors.add(author)
            if len(selected) >= limit:
                return selected
    return selected


class DirectionResearch:
    def __init__(self, pipeline):
        self.pipeline, self.db = pipeline, pipeline.db
        with self.db.connect() as connection:
            connection.execute('''CREATE TABLE IF NOT EXISTS opportunity_research_jobs (
                id TEXT PRIMARY KEY REFERENCES opportunity_jobs(id) ON DELETE CASCADE,
                opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
                keyword TEXT NOT NULL,status TEXT NOT NULL,stage TEXT NOT NULL,message TEXT NOT NULL,
                max_notes INTEGER NOT NULL,search_count INTEGER NOT NULL,
                requests INTEGER NOT NULL DEFAULT 0,ai_calls INTEGER NOT NULL DEFAULT 0,
                sample_count INTEGER NOT NULL DEFAULT 0,selected_count INTEGER NOT NULL DEFAULT 0,
                completed_count INTEGER NOT NULL DEFAULT 0,comment_count INTEGER NOT NULL DEFAULT 0,
                author_count INTEGER NOT NULL DEFAULT 0,selection TEXT NOT NULL DEFAULT '[]',
                warnings TEXT NOT NULL DEFAULT '[]',error TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,finished_at TEXT)''')

    def interrupt_pending(self):
        self.db.execute("""UPDATE opportunity_research_jobs SET status='interrupted',stage='done',
            message='任务被服务重启中断，已采集数据保留；再次研究需手动确认',finished_at=?
            WHERE status IN ('queued','running')""", (stamp(),))

    def job(self, jid):
        if not isinstance(jid, str) or not nt.ID.fullmatch(jid):
            raise ValueError('研究任务 ID 不正确')
        rows = self.db.rows('SELECT * FROM opportunity_research_jobs WHERE id=?', (jid,))
        if not rows:
            raise ValueError('研究任务不存在')
        return self._decode(rows[0])

    @staticmethod
    def _decode(item):
        item['selection'] = json.loads(item['selection'])
        item['warnings'] = json.loads(item['warnings'])
        item['limits'] = LIMITS
        return item

    def jobs(self, params):
        oid = params.get('opportunity_id')
        if oid is not None:
            self.pipeline.require_opportunity(oid)
        rows = self.db.rows('SELECT * FROM opportunity_research_jobs' +
                            (' WHERE opportunity_id=?' if oid else '') +
                            ' ORDER BY created_at DESC,rowid DESC LIMIT 20', (oid,) if oid else ())
        return {'jobs': [self._decode(row) for row in rows]}

    def update(self, jid, **values):
        # Columns are internal call-site constants, never supplied by a client.
        self.db.execute('UPDATE opportunity_research_jobs SET ' + ','.join(k+'=?' for k in values) +
                        ' WHERE id=?', (*values.values(), jid))
        shared = {k: v for k, v in values.items() if k in ('status', 'stage', 'message', 'requests', 'finished_at', 'error')}
        if shared:
            self.db.execute('UPDATE opportunity_jobs SET ' + ','.join(k+'=?' for k in shared) +
                            ' WHERE id=?', (*shared.values(), jid))

    def create(self, body):
        oid = self.pipeline.require_opportunity(body.get('opportunity_id'))
        keyword = body.get('keyword')
        if not isinstance(keyword, str) or not keyword.strip() or len(keyword) > 80 or '\x00' in keyword:
            raise ValueError('请输入 1～80 字研究关键词')
        count, cap = body.get('search_count', 20), body.get('max_notes', 4)
        if type(count) is not int or not 1 <= count <= 20 or type(cap) is not int or not 1 <= cap <= 4:
            raise ValueError('每次最多搜索 20 篇、分析 4 篇笔记')
        if not self.pipeline.worker.notes.key():
            raise ValueError('请先在设置中配置 TikHub 数据接口')
        if not self.pipeline.worker.notes.research.key():
            raise ValueError('请先在设置中配置 APIMart AI 接口')
        with self.pipeline.lock:
            existing = self.db.rows("SELECT id FROM opportunity_research_jobs WHERE opportunity_id=? AND status IN ('queued','running')", (oid,))
            if existing:
                return self.job(existing[0]['id'])
            if self.pipeline.queue.full():
                raise ValueError('研究队列已满，请稍后再试')
            jid, at = secrets.token_hex(12), stamp()
            with self.db.connect() as connection:
                connection.execute('''INSERT INTO opportunity_jobs
                    (id,status,stage,message,created_at,target_opportunity_id,opportunity_id)
                    VALUES (?,'queued','queued','等待研究',?,?,?)''', (jid, at, oid, oid))
                connection.execute('''INSERT INTO opportunity_research_jobs
                    (id,opportunity_id,keyword,status,stage,message,max_notes,search_count,created_at)
                    VALUES (?,?,?,'queued','queued','等待研究',?,?,?)''', (jid, oid, keyword.strip(), cap, count, at))
                connection.execute("INSERT INTO xhs_runs(id,mode,status,created_at,message) VALUES (?,'opportunity','queued',?,'等待批量研究')", (jid, at))
            self.pipeline.queue.put_nowait(('research', jid))
            return self.job(jid)

    def fail(self, jid, message):
        self.update(jid, status='error', stage='done', message=message, error=message, finished_at=stamp())

    def execute(self, jid):
        from .opportunities import normalize_comments, pagination, ANALYSIS_SCHEMA, validate_analysis
        job = self.job(jid)
        oid = self.pipeline.require_opportunity(job['opportunity_id'])
        self.update(jid, status='running', stage='search', message='搜索相关笔记')
        self.db.execute("UPDATE xhs_runs SET status='running' WHERE id=?", (jid,))
        def progress(count):
            if count > LIMITS['tikhub_requests']:
                raise nt.TrackingError('本次研究已达请求上限', True)
            self.update(jid, requests=count)
            self.db.execute('UPDATE xhs_runs SET requests=? WHERE id=?', (count, jid))
        client = self.pipeline.client_factory(self.pipeline.worker.notes.key(), self.pipeline.check, progress)
        self.db.execute("INSERT OR IGNORE INTO xhs_sources(kind,keyword,enabled,created_at) VALUES ('keyword',?,0,?)", (job['keyword'], stamp()))
        source = self.db.rows("SELECT * FROM xhs_sources WHERE kind='keyword' AND keyword=? COLLATE NOCASE", (job['keyword'],))[0]
        found, cursor, session = {}, '', None
        for page in range(1, MAX_SEARCH_PAGES+1):
            notes, more, next_cursor, session = client.page(source, page, cursor, session, 'general')
            for note in notes:
                if len(found) >= job['search_count']:
                    break
                if note['id'] not in found:
                    found[note['id']] = note
                    nt.save_note(self.db, note, source['id'], jid)
            if len(found) >= job['search_count'] or more is False or not notes:
                break
            cursor = next_cursor
        selected = select_samples(list(found.values()), job['keyword'], job['max_notes'])
        selection = [{'note_id': item['note']['id'], 'title': item['note']['title'],
                      'author_name': item['note'].get('author_name', ''), 'reason': item['reason']} for item in selected]
        self.update(jid, sample_count=len(found), selected_count=len(selected), selection=json.dumps(selection, ensure_ascii=False),
                    stage='comments', message=f'已搜索 {len(found)} 篇，选中 {len(selected)} 篇相关笔记')
        if not selected:
            raise ValueError('未找到足够相关的笔记，请换一个更具体的关键词；未调用 AI')
        complete, all_comments, warnings = [], [], []
        for index, item in enumerate(selected):
            self.pipeline.check()
            note = item['note']
            self.update(jid, stage='comments', message=f'正在研究 {index+1}/{len(selected)}：{note["title"][:35]}')
            try:
                detail = client.detail(note)
                note = {**note, **{key: value for key, value in detail.items() if value not in (None, '', [])}}
                nt.save_note(self.db, note, source['id'], jid, True)
                self.db.execute('INSERT OR IGNORE INTO opportunity_notes VALUES (?,?,?,?)', (oid, note['id'], jid, stamp()))
                comments, cursor, comment_index, area = {}, '', 0, 'UNFOLDED'
                for _ in range(MAX_COMMENT_PAGES):
                    raw = client.get('get_note_comments', {'note_id': note['id'], 'cursor': cursor,
                        'index': comment_index, 'pageArea': area, 'sort_strategy': 'latest_v2'})
                    page = normalize_comments(raw, note['id'])
                    for comment in page:
                        if len(comments) < MAX_COMMENTS:
                            comments[comment['id']] = comment
                    # Persist each successful, billable page even if a later page fails.
                    self.pipeline._save_comments(list(comments.values()))
                    next_cursor, next_index, next_area, more = pagination(raw)
                    if len(comments) >= MAX_COMMENTS or more is False or not page or not next_cursor or cursor == next_cursor:
                        break
                    cursor, comment_index, area = next_cursor, next_index, next_area
                self.pipeline._save_comments(list(comments.values()))
                all_comments.extend(comments.values())
                complete.append(note)
            except nt.TrackingError as exc:
                if exc.fatal:
                    raise
                warnings.append(note['title'][:60] + '：' + str(exc))
            self.update(jid, completed_count=len(complete), comment_count=len(all_comments), warnings=json.dumps(warnings, ensure_ascii=False))
        if not complete:
            raise ValueError('选中的笔记详情或评论均未能获取，已保留搜索结果；未调用 AI')

        # Reconsider existing cited evidence along with this batch, not whichever
        # single source had the largest model-generated score.
        previous = self.db.rows('''SELECT n.id,n.title,n.body,n.author_id,n.author_name FROM opportunity_notes x
            JOIN xhs_notes n ON n.id=x.note_id WHERE x.opportunity_id=? ORDER BY x.created_at DESC LIMIT 20''', (oid,))
        # A selected current source with failed comments is not historical evidence.
        known = {item['note']['id'] for item in selected}
        earlier = [note for note in previous if note['id'] not in known][:4]
        old_evidence = self.db.rows('''SELECT DISTINCT e.comment_id id,e.note_id,e.quote content,c.likes
            FROM opportunity_evidence e LEFT JOIN xhs_comments c ON c.id=e.comment_id
            WHERE e.opportunity_id=? AND e.kind='comment' AND e.comment_id IS NOT NULL ORDER BY e.id DESC LIMIT 100''', (oid,))
        earlier_ids = {note['id'] for note in earlier}
        comment_map = {c['id']: c for c in old_evidence if c['note_id'] in earlier_ids}
        comment_map.update({c['id']: c for c in all_comments})
        evidence = [{'id': 'comment:'+c['id'], 'note_id': c['note_id'], 'kind': 'comment', 'text': c['content'][:350]} for c in comment_map.values()]
        payload_notes = [{k: note.get(k) for k in ('id', 'title', 'author_id', 'author_name', 'likes', 'collects', 'comments')} |
                         {'body': note.get('body', '')[:1500]} for note in complete+earlier]
        authors = {note.get('author_id') or note.get('author_name') for note in complete}
        authors.discard(None); authors.discard('')
        payload = {'keyword': job['keyword'], 'notes': payload_notes, 'source_count': len(payload_notes),
                   'evidence': evidence, 'search_count': len(found), 'selection': selection}
        self.update(jid, stage='ai', message='汇总需求、付费信号与待验证问题', ai_calls=1, author_count=len(authors))
        ai = self.pipeline.ai_factory(self.pipeline.worker.notes.research.key(), ai_settings(self.db), self.pipeline.check)
        analysis = validate_analysis(ai.analyze(ANALYSIS_SCHEMA + '\n本次输入为多篇笔记。总结全部输入证据，区分获取需求、明确付费询问与用户自述购买（未核验）。没有销售数据不得声称已验证销量；不输出行动指令。',
                                               json.dumps(payload, ensure_ascii=False)), {e['id'] for e in evidence})
        if not evidence:
            analysis['confidence'] = 'low'
        analysis['coverage'] = {'searched': len(found), 'selected': len(selected), 'completed': len(complete),
                                'comments': len(all_comments), 'authors': len(authors), 'prior_sources': len(earlier),
                                'note_ids': [note['id'] for note in complete+earlier], 'job_id': jid,
                                'total_linked_sources': self.db.rows('SELECT COUNT(*) n FROM opportunity_notes WHERE opportunity_id=?', (oid,))[0]['n']}
        analysis['coverage']['truncated'] = analysis['coverage']['total_linked_sources'] > len(payload_notes)
        at = stamp()
        with self.db.connect() as connection:
            connection.execute('BEGIN IMMEDIATE')
            connection.execute('''UPDATE opportunities SET target_audience=?,problem=?,product_form=?,score=?,confidence=?,analysis=?,updated_at=? WHERE id=?''',
                (analysis['target_audience'], analysis['problem'], analysis['product_form'], analysis['score']['total'],
                 analysis['confidence'], json.dumps(analysis, ensure_ascii=False), at, oid))
            for note in complete:
                connection.execute('DELETE FROM opportunity_evidence WHERE opportunity_id=? AND note_id=?', (oid, note['id']))
                connection.execute("INSERT INTO opportunity_evidence(opportunity_id,note_id,kind,label,quote,created_at) VALUES (?,?,'note','笔记内容',?,?)",
                                   (oid, note['id'], (note['title']+'\n'+note.get('body', ''))[:3000], at))
            for signal in analysis['demand_signals']:
                for evidence_id in signal['evidence_ids']:
                    comment = comment_map.get(evidence_id.removeprefix('comment:'))
                    if comment:
                        connection.execute("""INSERT OR IGNORE INTO opportunity_evidence
                            (opportunity_id,note_id,comment_id,kind,label,quote,created_at) VALUES (?,?,?,'comment',?,?,?)""",
                            (oid, comment['note_id'], comment['id'], signal['label'], comment['content'], at))
        message = f'已研究 {len(complete)} 篇笔记、{len(all_comments)} 条评论' + (f' · {len(warnings)} 篇未完成' if warnings else '')
        self.update(jid, status='done', stage='done', message=message, finished_at=at)
        self.db.execute("UPDATE xhs_runs SET status='done',message=?,found=?,finished_at=? WHERE id=?", (message, len(found), at, jid))
        if getattr(self.pipeline,'cover_service',None):self.pipeline.cover_service.ensure(oid)
