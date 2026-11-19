"""TikHub App V2 collection. Product monitoring uses a separate queue and schedule."""
import json
import os
import queue
import re
import secrets
import ssl
import threading
from datetime import datetime, timedelta
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, HTTPSHandler, HTTPRedirectHandler, build_opener

from .ca_bundle import CA_CERTIFICATES
from .timeutil import now, stamp, parse

DEFAULTS = {'enabled': False, 'interval_hours': 24, 'limit': 20,
            'details': True, 'sort': 'time_descending', 'next_at': None}
SORTS = {'time_descending', 'popularity_descending', 'collect_descending', 'comment_descending', 'general'}
ID = re.compile(r'^[a-f0-9]{24}$')
MAX_REQUESTS = 300


class TrackingError(ValueError):
    def __init__(self, message, fatal=False):
        super().__init__(message)
        self.fatal = fatal


def config(db):
    value = db.settings().get('xhs_tracking', {})
    return {**DEFAULTS, **value}


def integer(value):
    """Missing or abbreviated public counts must not become fabricated exact zeros."""
    if isinstance(value, bool) or value is None:
        return None
    text = str(value).replace(',', '').strip()
    if re.fullmatch(r'\d+', text):
        number = int(text)
        return number if number <= 2**53 - 1 else None
    return None


def text(value, maximum=20000):
    return value[:maximum] if isinstance(value, str) else ''


def media_url(value):
    if not isinstance(value, str):
        return ''
    if value.startswith('//'):
        value = 'https:' + value
    if value.startswith('http://'):
        value = 'https://' + value[7:]
    try:
        u = urlsplit(value)
        host = (u.hostname or '').lower()
        # Only emit platform media links. The server never downloads these URLs.
        if u.scheme == 'https' and not u.username and not u.password and u.port in (None, 443) and any(
                host == domain or host.endswith('.' + domain)
                for domain in ('xhscdn.com', 'xiaohongshu.com', 'xhsimg.com')):
            return value[:4096]
    except ValueError:
        pass
    return ''


def image_urls(value, limit=12, depth=0, _budget=None):
    """Bounded image-only fields; never turn an avatar or arbitrary URL into a cover."""
    if _budget is None:
        _budget = [256]
    _budget[0] -= 1
    if depth > 6 or limit < 1 or _budget[0] < 0:
        return []
    if isinstance(value, str):
        url = media_url(value)
        return [url] if url else []
    if isinstance(value, list):
        children = value[:30]
    elif isinstance(value, dict):
        children = [value[key] for key in (
            'url_default', 'urlDefault', 'url', 'original', 'url_size_large', 'urlSizeLarge',
            'url_pre', 'urlPre', 'url_size_small', 'urlSizeSmall', 'image_url', 'imageUrl',
            'master_url', 'masterUrl', 'info_list', 'infoList', 'url_list', 'urlList',
            'image_info', 'imageInfo', 'image_scene_list', 'imageSceneList',
            'image_list', 'images_list', 'images', 'imageList', 'imagesList') if key in value]
    else:
        return []
    result = []
    for child in children:
        if _budget[0] <= 0:
            break
        for url in image_urls(child, limit-len(result), depth+1, _budget):
            if url not in result:
                result.append(url)
        if len(result) >= limit:
            break
    return result


def image_url(value):
    urls = image_urls(value, limit=1)
    return urls[0] if urls else ''


def saved_images(value):
    """Read old stored image arrays without a migration or another paid request."""
    if isinstance(value, str) and value.lstrip().startswith(('[', '{')):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return []
    return image_urls(value, limit=30)


def note_cover_urls(note):
    result = []
    for key in ('cover', 'cover_image', 'coverImage', 'cover_url', 'coverUrl',
                'cover_info', 'coverInfo', 'image', 'image_list', 'images_list',
                'images', 'imageList', 'imagesList'):
        for url in saved_images(note.get(key)):
            if url not in result:
                result.append(url)
            if len(result) >= 30:
                return result
    return result


def normalize(raw):
    if not isinstance(raw, dict):
        return None
    node = raw
    image_contexts = [raw]
    for key in ('note_card', 'note', 'note_info'):
        if isinstance(node.get(key), dict):
            node = node[key]
            image_contexts.insert(0, node)
    nid = str(node.get('note_id') or node.get('id') or raw.get('note_id') or raw.get('id') or '').lower()
    if not ID.fullmatch(nid):
        return None
    user = node.get('user') or node.get('user_info') or {}
    user = user if isinstance(user, dict) else {}
    info = node.get('interact_info') or node.get('interaction') or node
    info = info if isinstance(info, dict) else {}
    images = []
    for context in image_contexts:
        for key in ('image_list', 'images_list', 'images', 'imageList', 'imagesList'):
            value = context.get(key)
            if isinstance(value, list):
                images.extend(image_url(v) for v in value[:30])
    images = list(dict.fromkeys(v for v in images if v))[:30]
    tags = node.get('tag_list') or node.get('tags') or []
    tags = [text(v.get('name'), 100) if isinstance(v, dict) else text(v, 100) for v in tags[:100]] if isinstance(tags, list) else []
    published = None
    value = next((node.get(k) for k in ('time','publish_time','publish_timestamp','timestamp','create_time','created_at') if node.get(k)),None)
    try:
        if isinstance(value, (int, float)) or isinstance(value, str) and value.isdigit():
            value = float(value)
            if value>0:
                date=datetime.fromtimestamp(value / 1000 if value > 10**11 else value, now().tzinfo)
                if datetime(2013,1,1,tzinfo=now().tzinfo)<=date<=now():
                    published = stamp(date)
        elif isinstance(value, str):
            date = datetime.fromisoformat(value.replace('Z', '+00:00'))
            if date.tzinfo:
                published = stamp(date.astimezone(now().tzinfo))
    except (ValueError, OverflowError, OSError):
        pass
    def count(*keys):
        return next((integer(info[k]) for k in keys if k in info), None)
    return {'id': nid, 'title': text(node.get('title') or node.get('display_title'), 500),
            'body': text(node.get('desc') or node.get('content')),
            'author_id': text(user.get('user_id') or user.get('userid') or user.get('id'), 100),
            'author_name': text(user.get('nickname') or user.get('nick_name'), 100),
            'note_type': 'video' if node.get('type') == 'video' else 'normal',
            'cover': next((urls[0] for context in image_contexts if (urls := note_cover_urls(context))), ''),
            'images': images, 'tags': [v for v in tags if v], 'published_at': published,
            'likes': count('liked_count', 'likes', 'likes_count'),
            'collects': count('collected_count', 'collects', 'collected'),
            'comments': count('comment_count', 'comments', 'comments_count'),
            'shares': count('share_count', 'shares', 'shared_count')}


def unwrap(payload):
    node = payload
    for _ in range(5):
        if isinstance(node,list):
            return node
        if not isinstance(node, dict):
            raise TrackingError('接口没有返回有效数据，已保留此前记录')
        if node.get('success') is False or node.get('code') not in (None, 0, 200, '0', '200'):
            raise TrackingError('接口返回业务错误，请检查参数和 TikHub 控制台')
        # Don't silently treat a failure envelope as an empty page.
        if 'data' in node:
            node = node['data']
            continue
        return node
    raise TrackingError('接口数据层级与当前适配不符')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise TrackingError('接口发生重定向，已停止请求以保护凭证', True)


class TikHub:
    def __init__(self, key, check, progress):
        self.key, self.check, self.progress = key, check, progress
        self.requests = 0
        context = ssl.create_default_context()
        context.load_verify_locations(cadata=CA_CERTIFICATES)
        self.opener = build_opener(HTTPSHandler(context=context), NoRedirect())

    def get(self, endpoint, params):
        self.check()
        if self.requests >= MAX_REQUESTS:
            raise TrackingError('本轮已达300次接口请求上限，剩余内容未采集', True)
        self.requests += 1
        self.progress(self.requests)
        url = 'https://api.tikhub.io/api/v1/xiaohongshu/app_v2/' + endpoint + '?' + urlencode(params)
        req = Request(url, headers={'Authorization': 'Bearer ' + self.key, 'Accept': 'application/json',
                                    'User-Agent': 'XHS-Workspace/1.0'})
        try:
            with self.opener.open(req, timeout=30) as response:
                raw = response.read(8 * 1024 * 1024 + 1)
            if len(raw) > 8 * 1024 * 1024:
                raise TrackingError('接口响应过大，已跳过')
            result = unwrap(json.loads(raw))
            self.check()
            return result
        except HTTPError as error:
            status = error.code
            error.close()
            if status in (401, 403):
                raise TrackingError('TikHub 拒绝访问，请检查 API Key、权限或接口访问环境', True) from None
            if status in (402, 429):
                raise TrackingError('TikHub 额度不足或请求过于频繁，本轮停止，请到控制台核对', True) from None
            raise TrackingError(f'TikHub 请求失败（HTTP {status}），本次未自动重试') from None
        except (URLError, TimeoutError, OSError):
            raise TrackingError('连接 TikHub 失败或超时，已保留数据，请稍后手动重试') from None
        except (json.JSONDecodeError, UnicodeError):
            raise TrackingError('TikHub 返回了无法解析的数据') from None

    def page(self, source, page, cursor='', session=None, sort='time_descending'):
        if source['kind'] == 'blogger':
            match = re.search(r'/user/profile/([a-f0-9]{24})(?:$|[/?#])', source['profile_url'])
            if not match:
                raise TrackingError('博主缺少有效主页，请先补充主页链接')
            result = self.get('get_user_posted_notes', {'user_id': match[1], 'cursor': cursor})
        else:
            result = self.get('search_notes', {'keyword': source['keyword'], 'page': page,
                'sort_type': sort, 'note_type': '不限', 'time_filter': '不限', **(session or {})})
        metadata=result if isinstance(result,dict) else {}
        items = result if isinstance(result,list) else next((result[k] for k in ('notes', 'items', 'note_list') if isinstance(result.get(k), list)), None)
        if items is None:
            raise TrackingError('接口未返回笔记列表；可能是上游异常或字段变更')
        next_cursor = metadata.get('cursor') or metadata.get('next_cursor') or (items[-1].get('cursor') if items and isinstance(items[-1],dict) else '')
        flag = metadata.get('has_more', metadata.get('hasMore'))
        more = True if flag in (True, 1, 'true', '1') else False if flag in (False, 0, 'false', '0') else None
        if source['kind'] == 'blogger' and more is None:
            more = bool(next_cursor)
        self.last_page_info = {'pagination_flag_present': flag is not None}
        session = {k: metadata[k] for k in ('search_id', 'search_session_id') if isinstance(metadata.get(k), str)}
        notes = [normalize(item) for item in items if not isinstance(item, dict) or item.get('model_type') in (None, 'note')]
        valid = [n for n in notes if n]
        if notes and not valid:
            raise TrackingError('列表中没有可识别的笔记 ID，请检查接口返回格式')
        return valid, more, str(next_cursor or ''), session

    def detail(self, note):
        # Image detail also returns video metadata; no need to download video files.
        result = self.get('get_image_note_detail', {'note_id': note['id']})
        pending=[(result,0)]
        for _ in range(200):
            if not pending:break
            node,depth=pending.pop(0)
            detail=normalize(node)
            if detail and detail['id']==note['id']:
                return detail
            if depth>=6:continue
            if isinstance(node,list):
                pending.extend((v,depth+1) for v in node[:100])
            elif isinstance(node,dict):
                pending.extend((node[k],depth+1) for k in ('notes','items','note_list','note','note_info','note_card','item','result','data') if k in node)
        raise TrackingError('笔记详情结构不符或笔记已不可用，列表数据已保留')


def sync_sources(db):
    with db.connect() as c:
        c.execute('''INSERT OR IGNORE INTO xhs_sources(kind,profile_id,created_at)
                     SELECT 'blogger',id,? FROM creator_profiles WHERE kind='competitor' ''', (stamp(),))


def sources(db):
    sync_sources(db)
    return db.rows('''SELECT s.*,p.name,p.profile_url,p.status profile_status,
        (SELECT COUNT(*) FROM xhs_note_sources ns WHERE ns.source_id=s.id) note_count
        FROM xhs_sources s LEFT JOIN creator_profiles p ON p.id=s.profile_id
        ORDER BY s.kind,s.id DESC''')


def save_note(db, note, source_id, run_id, detail_ok=False, detail_error=''):
    at = stamp()
    fields = ('title', 'body', 'author_id', 'author_name', 'note_type', 'cover', 'images', 'tags', 'published_at')
    with db.connect() as c:
        old = c.execute('SELECT * FROM xhs_notes WHERE id=?', (note['id'],)).fetchone()
        values = []
        for field in fields:
            value = note.get(field)
            if not value and old:
                value = old[field]
            elif field in ('images', 'tags'):
                value = json.dumps(value or [], ensure_ascii=False)
            values.append(value)
        if old:
            c.execute('UPDATE xhs_notes SET ' + ','.join(f'{f}=?' for f in fields) +
                      ',last_seen=?,detail_at=?,detail_error=? WHERE id=?',
                      (*values, at, at if detail_ok else old['detail_at'], detail_error, note['id']))
        else:
            c.execute('INSERT INTO xhs_notes(id,' + ','.join(fields) + ',first_seen,last_seen,detail_at,detail_error) VALUES (' +
                      ','.join('?' for _ in range(14)) + ')',
                      (note['id'], *values, at, at, at if detail_ok else None, detail_error))
        c.execute('INSERT OR IGNORE INTO xhs_note_sources VALUES (?,?)', (note['id'], source_id))
        c.execute('''INSERT INTO xhs_note_metrics(note_id,run_id,captured_at,likes,collects,comments,shares)
                     VALUES (?,?,?,?,?,?,?) ON CONFLICT(note_id,run_id) DO UPDATE SET
                     captured_at=excluded.captured_at,likes=excluded.likes,collects=excluded.collects,
                     comments=excluded.comments,shares=excluded.shares''',
                  (note['id'], run_id, at, *(note.get(f) for f in ('likes', 'collects', 'comments', 'shares'))))
    return not old


def public_note(row):
    for field in ('images', 'tags'):
        row[field] = json.loads(row[field])
    if not row.get('cover'):
        covers = note_cover_urls(row)
        row['cover'] = covers[0] if covers else ''
    row['url'] = 'https://www.xiaohongshu.com/explore/' + row['id']
    for field in ('likes', 'collects', 'comments'):
        previous = row.get('previous_' + field)
        row['delta_' + field] = row.get(field) - previous if previous is not None and row.get(field) is not None else None
    return row


def list_notes(db, params):
    filters, args = [], []
    if params.get('source'):
        try:
            sid = int(params['source'])
        except (ValueError, TypeError):
            raise ValueError('采集来源不正确') from None
        filters.append('EXISTS(SELECT 1 FROM xhs_note_sources ns WHERE ns.note_id=n.id AND ns.source_id=?)')
        args.append(sid)
    if params.get('kind') in ('blogger', 'keyword'):
        filters.append('EXISTS(SELECT 1 FROM xhs_note_sources ns JOIN xhs_sources s ON s.id=ns.source_id WHERE ns.note_id=n.id AND s.kind=?)')
        args.append(params['kind'])
    if params.get('published_days') in ('1', '7', '30'):
        filters.append('n.published_at>=? AND n.published_at<=?')
        args.extend([stamp(now() - timedelta(days=int(params['published_days']))), stamp()])
    if params.get('q'):
        filters.append('(n.title LIKE ? OR n.body LIKE ? OR n.author_name LIKE ?)')
        args.extend(['%' + text(params['q'], 100) + '%'] * 3)
    if params.get('recent') in ('1', '7', '30'):
        filters.append('n.first_seen>=?')
        args.append(stamp(now() - timedelta(days=int(params['recent']))))
    where = ' WHERE ' + ' AND '.join(filters) if filters else ''
    total = db.rows('SELECT COUNT(*) count FROM xhs_notes n' + where, args)[0]['count']
    growth = 'CASE WHEN (m.likes IS NOT NULL AND pm.likes IS NOT NULL) OR (m.collects IS NOT NULL AND pm.collects IS NOT NULL) OR (m.comments IS NOT NULL AND pm.comments IS NOT NULL) THEN COALESCE(m.likes-pm.likes,0)+COALESCE(m.collects-pm.collects,0)+COALESCE(m.comments-pm.comments,0) END DESC'
    engagement = 'CASE WHEN m.likes IS NOT NULL OR m.collects IS NOT NULL OR m.comments IS NOT NULL THEN COALESCE(m.likes,0)+COALESCE(m.collects,0)+COALESCE(m.comments,0) END DESC'
    order = {'growth': growth, 'engagement': engagement, 'likes': 'm.likes DESC', 'collects': 'm.collects DESC', 'comments': 'm.comments DESC',
             'published': 'n.published_at DESC'}.get(params.get('sort'), 'n.first_seen DESC')
    try:
        page = max(1, min(100000, int(params.get('page', 1))))
    except (ValueError, TypeError):
        raise ValueError('页码不正确') from None
    sql = '''SELECT n.*,m.likes,m.collects,m.comments,m.shares,m.captured_at,
             pm.likes previous_likes,pm.collects previous_collects,pm.comments previous_comments,
             pm.captured_at previous_at FROM xhs_notes n
             LEFT JOIN xhs_note_metrics m ON m.id=(SELECT MAX(id) FROM xhs_note_metrics WHERE note_id=n.id)
             LEFT JOIN xhs_note_metrics pm ON pm.id=(SELECT MAX(id) FROM xhs_note_metrics WHERE note_id=n.id AND id<m.id)'''
    notes = db.rows(sql + where + ' ORDER BY ' + order + ',n.id LIMIT 30 OFFSET ?', [*args, (page - 1) * 30])
    return {'notes': [public_note(n) for n in notes], 'total': total, 'page': page, 'page_size': 30}


def note_detail(db, nid):
    if not isinstance(nid, str) or not ID.fullmatch(nid):
        raise ValueError('笔记 ID 不正确')
    rows = db.rows('SELECT * FROM xhs_notes WHERE id=?', (nid,))
    if not rows:
        raise ValueError('未找到这篇笔记')
    metrics = db.rows('SELECT captured_at,likes,collects,comments,shares FROM xhs_note_metrics WHERE note_id=? ORDER BY id DESC LIMIT 100', (nid,))
    return {'note': public_note(rows[0]), 'metrics': metrics,
            'sources': db.rows('''SELECT s.kind,s.keyword,p.name FROM xhs_note_sources ns
                JOIN xhs_sources s ON s.id=ns.source_id LEFT JOIN creator_profiles p ON p.id=s.profile_id
                WHERE ns.note_id=?''', (nid,))}


class NoteTracker:
    def __init__(self, db, data_dir, client_factory=TikHub):
        self.db, self.data_dir, self.client_factory = db, Path(data_dir), client_factory
        self.lock = threading.RLock()
        self.stop_event = threading.Event()
        self.cancel_event = threading.Event()
        self.queue = queue.Queue(maxsize=1)
        self.active = None
        self.thread = None
        from .research import Research
        self.research = Research(self)

    @property
    def key_path(self):
        return self.data_dir / 'secrets' / 'tikhub.key'

    def key(self):
        return os.environ.get('TIKHUB_API_KEY', '').strip() or (self.key_path.read_text(encoding='utf-8').strip() if self.key_path.exists() else '')

    def public_config(self):
        return {**config(self.db), 'key_saved': bool(self.key()), 'request_limit': MAX_REQUESTS}

    def save_config(self, body):
        with self.lock:
            if self.active:
                raise ValueError('请等当前笔记采集结束后再修改设置')
            value = {**config(self.db)}
            for field in ('enabled', 'details'):
                if type(body.get(field)) is not bool:
                    raise ValueError('采集设置开关格式错误')
                value[field] = body[field]
            if type(body.get('interval_hours')) is not int or body['interval_hours'] not in (12, 24):
                raise ValueError('请选择每12或24小时采集一次')
            if type(body.get('limit')) is not int or not 1 <= body['limit'] <= 50:
                raise ValueError('每个来源每轮采集数量须为1～50')
            if body.get('sort') not in SORTS:
                raise ValueError('请选择有效的搜索排序')
            value.update({k: body[k] for k in ('interval_hours', 'limit', 'sort')})
            key = body.get('api_key', '')
            if not isinstance(key, str) or key and not re.fullmatch(r'[\x21-\x7e]{10,4096}', key):
                raise ValueError('API Key 格式不正确，请粘贴完整 Key，不含空格或换行')
            if body.get('clear_key') and key:
                raise ValueError('不能同时保存和清除 API Key')
            effective = key or ('' if body.get('clear_key') else self.key())
            if value['enabled'] and not effective:
                raise ValueError('启用定时采集前请先保存 API Key')
            if key:
                self.key_path.parent.mkdir(parents=True, exist_ok=True)
                temporary = self.key_path.with_suffix('.tmp')
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, 'w', encoding='utf-8') as handle:
                    handle.write(key)
                os.replace(temporary, self.key_path)
            elif body.get('clear_key'):
                if getattr(self.db,'workspace_id','main')=='main' and os.environ.get('TIKHUB_API_KEY'):
                    raise ValueError('服务端环境变量配置了 Key，请在服务端修改')
                self.key_path.unlink(missing_ok=True)
            old = config(self.db)
            if not value['enabled']:
                value['next_at'] = None
            elif not old['enabled'] or old['interval_hours'] != value['interval_hours'] or not old['next_at']:
                value['next_at'] = stamp(now() + timedelta(hours=value['interval_hours']))
            self.db.set_settings({'xhs_tracking': value})
            self.db.log('info', 'note_tracking', '已保存笔记采集设置')
            return self.public_config()

    def save_source(self, body):
        with self.lock:
            if self.active:
                raise ValueError('请等采集结束后再修改来源')
            if type(body.get('enabled', True)) is not bool:
                raise ValueError('来源状态格式错误')
            sid = body.get('id')
            if sid is not None:
                if type(sid) is not int or not self.db.rows('SELECT id FROM xhs_sources WHERE id=?', (sid,)):
                    raise ValueError('采集来源不存在')
                self.db.execute('UPDATE xhs_sources SET enabled=? WHERE id=?', (int(body.get('enabled', True)), sid))
            else:
                keyword = body.get('keyword')
                if not isinstance(keyword, str) or not 1 <= len(keyword.strip()) <= 80 or any(ord(c) < 32 for c in keyword):
                    raise ValueError('关键词须为1～80个字')
                if self.db.rows('SELECT id FROM xhs_sources WHERE kind=\'keyword\' AND keyword=? COLLATE NOCASE', (keyword.strip(),)):
                    raise ValueError('这个关键词已存在')
                self.db.execute("INSERT INTO xhs_sources(kind,keyword,created_at) VALUES ('keyword',?,?)", (keyword.strip(), stamp()))
            return sources(self.db)

    def delete_source(self, sid):
        with self.lock:
            if self.active:
                raise ValueError('请等采集结束后再删除来源')
            if type(sid) is not int:
                raise ValueError('来源 ID 不正确')
            self.db.execute("DELETE FROM xhs_sources WHERE id=? AND kind='keyword'", (sid,))

    def submit(self, mode='all', source_id=None):
        if mode not in ('all', 'blogger', 'keyword'):
            raise ValueError('请选择采集入口')
        with self.lock:
            if self.active:
                raise ValueError('已有笔记采集任务，请等待完成或停止')
            if not self.key():
                raise ValueError('请先在笔记采集设置中保存 TikHub API Key')
            selected = [s for s in sources(self.db) if s['enabled'] and
                (s['kind'] == 'keyword' or s['profile_status'] == 'active') and
                (mode == 'all' or s['kind'] == mode) and (source_id is None or s['id'] == source_id)]
            if not selected:
                raise ValueError('没有启用的采集来源，请先添加关注博主或关键词')
            if len(selected) > 100:
                raise ValueError('每轮最多100个来源，请暂停部分来源后再采集')
            jid = secrets.token_hex(12)
            self.db.execute('INSERT INTO xhs_runs(id,mode,status,created_at,message) VALUES (?,?,?,?,?)',
                            (jid, mode, 'queued', stamp(), '等待采集'))
            self.cancel_event.clear()
            self.active = jid
            self.queue.put_nowait((jid, selected, config(self.db)))
            return self.db.rows('SELECT * FROM xhs_runs WHERE id=?', (jid,))[0]

    def start(self):
        self.db.execute("UPDATE xhs_runs SET status='interrupted',finished_at=?,message='上次服务关闭，任务已结束；未自动重试' WHERE status IN ('running','queued','analyzing')", (stamp(),))
        self.db.execute("UPDATE xhs_reports SET status='interrupted',message='服务关闭时研究中断，可继续分析已保存样本',updated_at=? WHERE status IN ('running','queued')", (stamp(),))
        self.thread = threading.Thread(target=self.loop, daemon=True, name='note-tracking')
        self.thread.start()

    def shutdown(self):
        self.stop_event.set()
        self.cancel_event.set()
        if self.thread:
            self.thread.join(timeout=2)

    def check(self):
        if self.stop_event.is_set() or self.cancel_event.is_set():
            raise TrackingError('采集已停止，已获取的数据已保存', True)

    def schedule_tick(self, current=None):
        current = current or now()
        with self.lock:
            cfg = config(self.db)
            if cfg['enabled'] and cfg['next_at'] and current >= parse(cfg['next_at']) and not self.active:
                # Persist the next real attempt; never fabricate snapshots for missed runs.
                cfg['next_at'] = stamp(current + timedelta(hours=cfg['interval_hours']))
                self.db.set_settings({'xhs_tracking': cfg})
                try:
                    return self.submit('blogger')
                except ValueError:
                    self.db.log('error', 'note_tracking', '定时笔记采集未启动，请检查 Key 和启用的来源')

    def loop(self):
        while not self.stop_event.is_set():
            try:
                task = self.queue.get(timeout=1)
            except queue.Empty:
                try:
                    self.schedule_tick()
                except Exception:
                    self.db.log('error', 'note_tracking', '笔记定时任务检查异常，请检查服务端数据库')
                continue
            try:
                try:
                    if task[2].get('research_id'):
                        self.research.execute(*task)
                    else:
                        self.run(*task)
                except Exception:
                    self.db.execute("UPDATE xhs_runs SET status='error',finished_at=?,message='笔记采集未能启动，请检查服务端配置' WHERE id=?", (stamp(), task[0]))
            finally:
                with self.lock:
                    self.active = None
                self.queue.task_done()

    def run(self, jid, selected, cfg):
        self.db.execute("UPDATE xhs_runs SET status='running',message='正在采集' WHERE id=?", (jid,))
        def progress(count):
            self.db.execute('UPDATE xhs_runs SET requests=? WHERE id=?', (count, jid))
        client = self.client_factory(self.key(), self.check, progress)
        seen, results = {}, []
        counters = {'found': 0, 'added': 0, 'refreshed': 0, 'failures': 0}
        state, fatal = 'done', None
        try:
            for source in selected:
                self.check()
                name = source['name'] or source['keyword']
                self.db.execute('UPDATE xhs_runs SET message=? WHERE id=?', ('正在采集 · ' + name, jid))
                local = set()
                detail_errors=[]
                result={'name':name,'notes':0,'status':'running','target':cfg['limit'],'pages':[],'stop_reason':'page_limit','detail_errors':detail_errors}
                results.append(result)
                try:
                    cursor, session = '', {}
                    for page in range(1, 11):
                        notes, more, next_cursor, next_session = client.page(source, page, cursor, session, cfg['sort'])
                        session.update(next_session)
                        before = len(local)
                        page_info={'page':page,'returned':len(notes),'new':0,'has_more':more,
                                   'search_id_received':bool(next_session.get('search_id')),
                                   'search_session_received':bool(next_session.get('search_session_id')),
                                   **getattr(client,'last_page_info',{})}
                        result['pages'].append(page_info)
                        for note in notes:
                            if note['id'] in local:
                                continue
                            local.add(note['id'])
                            if note['id'] not in seen:
                                counters['found'] += 1
                                detailed, error, stop = False, '', None
                                if cfg['details']:
                                    try:
                                        detail = client.detail(note)
                                        note = {k: detail.get(k) if detail.get(k) is not None and detail.get(k) != '' and detail.get(k) != [] else v for k, v in note.items()}
                                        detailed = True
                                    except TrackingError as e:
                                        error = str(e)
                                        if len(detail_errors)<5:detail_errors.append({'note_id':note['id'],'error':error})
                                        counters['failures'] += 1
                                        if e.fatal:
                                            stop = e
                                added = save_note(self.db, note, source['id'], jid, detailed, error)
                                counters['added' if added else 'refreshed'] += 1
                                seen[note['id']] = True
                                if stop:
                                    raise stop
                            else:
                                self.db.execute('INSERT OR IGNORE INTO xhs_note_sources VALUES (?,?)', (note['id'], source['id']))
                            if len(local) >= cfg['limit']:
                                break
                        page_info['new']=len(local)-before
                        result['notes']=len(local)
                        if len(local) >= cfg['limit']:
                            result['stop_reason']='target_reached'
                            break
                        if more is False:
                            result['stop_reason']='upstream_end'
                            break
                        if len(local) == before:
                            result['stop_reason']='no_new_notes'
                            break
                        # A missing end flag is not an explicit end. Keyword search uses
                        # documented page numbers; bounded empty/duplicate detection stops it.
                        self.db.execute('UPDATE xhs_runs SET details=? WHERE id=?', (json.dumps(results,ensure_ascii=False),jid))
                        if source['kind'] == 'blogger' and (not next_cursor or next_cursor == cursor):
                            result['stop_reason']='invalid_cursor'
                            raise TrackingError('接口未返回有效翻页游标，本次已保存当前页')
                        cursor = next_cursor
                        self.check()
                    # Refresh a bounded set of previously observed notes even if no longer in the first page.
                    if cfg['details'] and cfg.get('refresh_recent', True):
                        recent = self.db.rows('''SELECT n.* FROM xhs_notes n JOIN xhs_note_sources ns ON ns.note_id=n.id
                            WHERE ns.source_id=? AND n.first_seen>=? ORDER BY n.first_seen DESC LIMIT ?''',
                            (source['id'], stamp(now() - timedelta(days=7)), cfg['limit']))
                        for old in recent:
                            if old['id'] in seen:
                                continue
                            self.check()
                            try:
                                note = client.detail(old)
                                save_note(self.db, note, source['id'], jid, True)
                                seen[note['id']] = True
                                counters['refreshed'] += 1
                            except TrackingError as e:
                                counters['failures'] += 1
                                self.db.execute('UPDATE xhs_notes SET detail_error=? WHERE id=?', (str(e), old['id']))
                                if e.fatal:
                                    raise
                    result.update(notes=len(local),status='partial' if detail_errors else 'done')
                except TrackingError as e:
                    counters['failures'] += 1
                    result.update(notes=len(local),status='error',error=str(e))
                    if result['stop_reason']!='invalid_cursor':result['stop_reason']='request_error'
                    if e.fatal:
                        fatal = str(e)
                        break
                self.db.execute('UPDATE xhs_runs SET found=?,added=?,refreshed=?,failures=?,details=? WHERE id=?',
                    (*counters.values(), json.dumps(results, ensure_ascii=False), jid))
            state = 'partial' if counters['failures'] or fatal else 'done'
            if self.cancel_event.is_set() or self.stop_event.is_set():
                state = 'cancelled'
        except TrackingError as e:
            state, fatal = 'cancelled', str(e)
        except Exception:
            # Never put provider response bodies or exception URLs in logs or API output.
            state, fatal = 'error', '笔记采集出现异常，已保存此前结果，请检查接口适配后重试'
            counters['failures'] += 1
        message = f"新增 {counters['added']} 篇，更新 {counters['refreshed']} 篇"
        if counters['failures']:
            message += f"，异常 {counters['failures']} 项"
        if fatal:
            message += ' · ' + fatal
        if len(results) < len(selected):
            message += f' · 尚有 {len(selected) - len(results)} 个来源未完成'
        self.db.execute('''UPDATE xhs_runs SET status=?,finished_at=?,message=?,requests=?,found=?,added=?,refreshed=?,failures=?,details=? WHERE id=?''',
            (state, stamp(), message, client.requests, *counters.values(), json.dumps(results, ensure_ascii=False), jid))
        self.db.log('success' if state == 'done' else 'error', 'note_tracking', message)


def route(app, user, method, path, params, body):
    tracker = app.worker.notes
    if path in ('/api/xhs/ai-settings','/api/xhs/ai-models','/api/xhs/research','/api/xhs/reports','/api/xhs/report','/api/xhs/report-retry'):
        return tracker.research.route(method,path,params,body)
    if method == 'GET':
        if path == '/api/xhs/notes':
            return list_notes(app.db, params)
        if path == '/api/xhs/detail':
            return note_detail(app.db, params.get('id'))
        if path == '/api/xhs/status':
            runs = app.db.rows('SELECT * FROM xhs_runs ORDER BY rowid DESC LIMIT 20')
            for run in runs:
                run['details'] = json.loads(run['details'])
            return {'config': tracker.public_config() if user['role'] == 'admin' else None,
                    'sources': sources(app.db), 'runs': runs, 'active': tracker.active}
    if method == 'POST':
        if path == '/api/xhs/settings':
            return tracker.save_config(body)
        if path == '/api/xhs/source-save':
            return {'sources': tracker.save_source(body)}
        if path == '/api/xhs/source-delete':
            tracker.delete_source(body.get('id'))
            return {'message': '关键词已删除，已采集的笔记保留'}
        if path == '/api/xhs/collect':
            sid = body.get('source_id')
            if sid is not None and type(sid) is not int:
                raise ValueError('采集来源不正确')
            return tracker.submit(body.get('mode', 'all'), sid)
        if path == '/api/xhs/cancel':
            tracker.cancel_event.set()
            return {'message': '已请求停止，当前网络请求返回后结束'}
    raise ValueError('未找到笔记采集接口')
