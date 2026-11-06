"""Manual keyword discovery and a durable product shortlist. No scheduled paid calls."""
import json
import math
import queue
import re
import secrets
import threading
from datetime import date as calendar_date
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request

from .note_tracking import TikHub, TrackingError, unwrap, integer, image_url
from .timeutil import stamp

MAX_REQUESTS = 12
# Apply before counting/pagination so legacy and independently monitored items disappear too.
SAVED_CANDIDATE = "p.saved_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM products m WHERE m.id=json_extract(p.data,'$.item_id'))"
ID = re.compile(r'^[a-f0-9]{24}$')
PATHS = {
    'suggest': ('GET', 'web_v3/fetch_search_suggest'),
    'related': ('POST', 'pgy/get_keyword_related'),
    'stat': ('POST', 'pgy/get_keyword_stat'),
    'daily': ('POST', 'pgy/get_keyword_daily'),
    'products': ('GET', 'app_v2/search_products'),
    'detail': ('GET', 'app_v2/get_product_detail'),
}
API_LABELS = {'suggest': '搜索联想词', 'related': '蒲公英关联词', 'stat': '蒲公英热度概览',
              'daily': '蒲公英逐日趋势', 'products': '商品搜索', 'detail': '商品详情'}


def forbidden_reason(raw):
    """Classify a bounded JSON error; never persist upstream free text or credentials."""
    try:
        node = json.loads(raw)
    except (ValueError, UnicodeError):
        return 'unknown'
    parts, pending = [], [node]
    for _ in range(12):
        if not pending:
            break
        current = pending.pop(0)
        if isinstance(current, str):
            parts.append(current[:1500].lower())
        elif isinstance(current, dict):
            pending.extend(current[k] for k in ('detail', 'error', 'code', 'message', 'message_zh', 'reason') if k in current)
    text = ' '.join(parts)
    if any(t in text for t in ('email is not verified', 'email not verified', 'unverified email', '邮箱未验证')):
        return 'email_unverified'
    if any(t in text for t in ('account_disabled', 'account is disabled', 'account disabled', '账户已禁用', '账号已禁用')):
        return 'account_disabled'
    if any(t in text for t in ('capability_denied', 'missing permissions', 'required permissions', 'route permission', 'endpoint permission', '接口所需权限', '令牌缺少所需权限', 'permission to access this endpoint', 'permissions to access this endpoint')):
        return 'route_permission'
    return 'unknown'


class DiscoveryAPIError(TrackingError):
    def __init__(self, api, status, reason='unknown'):
        self.api, self.http_status, self.reason = api, status, reason
        explanation = {401: '令牌未获认证，请在设置中核对 TikHub Key',
                       402: '余额或可用额度不足',
                       403: {'email_unverified': '上游提示邮箱未验证', 'account_disabled': '上游提示账号已禁用',
                             'route_permission': '上游提示缺少该接口权限',
                             'unknown': '访问被拒绝，尚不能区分该接口权限与账号状态'}.get(reason, '访问被拒绝'),
                       404: '接口未找到，请核对 TikHub 当前接口列表',
                       429: '请求频率受限，已停止本轮请求'}.get(status, '接口请求失败')
        # Only an explicitly scoped permission rejection may allow OTHER APIs to run.
        fatal = status in (401, 402, 429) or status == 403 and reason != 'route_permission'
        super().__init__(f'{API_LABELS[api]}接口（HTTP {status}）：{explanation}；未自动重试', fatal)


def word(value):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 80 or any(ord(c) < 32 for c in value):
        raise ValueError('关键词须为1～80个字')
    return value.strip()


def number(value):
    if isinstance(value, dict):
        value = value.get('value')
    if isinstance(value, bool) or value is None:
        return None
    try:
        if isinstance(value, str):
            value = value.strip().replace(',', '').removesuffix('%')
            if not re.fullmatch(r'-?\d+(?:\.\d+)?', value):
                return None
        n = float(value)
        return (int(n) if n.is_integer() else n) if math.isfinite(n) and abs(n) <= 2**53-1 else None
    except (ValueError, TypeError):
        return None


def scalar(value, limit=120):
    if isinstance(value, dict):
        value = next((value[k] for k in ('text', 'display', 'value') if k in value), '')
    return str(value).strip()[:limit] if isinstance(value, (str, int, float)) and not isinstance(value, bool) else ''


def metrics(raw):
    if not isinstance(raw, dict):
        return {}
    fields = {'score': 'searchScore', 'notes': 'noteNum', 'users': 'userNum', 'reads': 'readNum', 'change': 'searchScore30bm'}
    return {**{k: number(raw.get(v)) for k, v in fields.items()},
            **{k+'_text': scalar(raw.get(v)) for k, v in fields.items()}}


def keyword_rows(raw, origin):
    """Keep actual suggested words; do not infer search volume from list order."""
    pending = [raw]
    found = {}
    while pending and len(found) < 60:
        node = pending.pop(0)
        if isinstance(node, list):
            pending.extend(node[:100])
        elif isinstance(node, str):
            try:
                w = word(node)
                found.setdefault(w.casefold(), {'word': w, 'origin': origin})
            except ValueError:
                pass
        elif isinstance(node, dict):
            w = next((node[k] for k in ('searchWord', 'search_word', 'keyword', 'word', 'query', 'name', 'text') if isinstance(node.get(k), str)), None)
            if w:
                try:
                    w = word(w)
                    found.setdefault(w.casefold(), {'word': w, 'origin': origin, **metrics(node)})
                except ValueError:
                    pass
            for key in ('upSearchWords', 'downSearchWords', 'queries', 'query_list', 'words', 'items', 'suggestions', 'sug_items', 'search_words', 'hot_query'):
                if isinstance(node.get(key), (list, dict)):
                    pending.append(node[key])
    return list(found.values())


def trend_rows(raw):
    values = raw if isinstance(raw, list) else raw.get('dailyData') if isinstance(raw, dict) else None
    if not isinstance(values, list):
        raise TrackingError('趋势接口未返回逐日数据，未推算历史热度')
    rows = {}
    for item in values[:400]:
        if not isinstance(item, dict):
            continue
        date = scalar(item.get('dateKey'), 30)
        if re.fullmatch(r'\d{8}', date):
            date = date[:4]+'-'+date[4:6]+'-'+date[6:]
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date):
            continue
        try:
            calendar_date.fromisoformat(date)
        except ValueError:
            continue
        rows[date] = {'date': date, **metrics(item)}
    return [rows[k] for k in sorted(rows)]


def first(node, keys):
    return next((node[k] for k in keys if node.get(k) is not None and node[k] != ''), None)


def platform_id(value):
    s = str(value or '').lower()
    return s if ID.fullmatch(s) else ''


def goods_link(value):
    if not isinstance(value, str):
        return ''
    try:
        u = urlsplit(value)
        if u.scheme == 'xhsdiscover' and u.netloc == 'goods_detail' and not u.username and not u.password:
            match = re.fullmatch(r'/([a-f0-9]{24})/?', u.path, re.I)
            if match:
                return 'https://www.xiaohongshu.com/goods-detail/'+match[1].lower()
        if u.scheme == 'https' and not u.username and not u.password and u.port in (None, 443) and (u.hostname == 'xiaohongshu.com' or (u.hostname or '').endswith('.xiaohongshu.com')):
            match = re.search(r'/goods-detail/([a-f0-9]{24})(?:$|[/?#])', u.path, re.I)
            if match:
                return 'https://www.xiaohongshu.com/goods-detail/'+match[1].lower()
    except ValueError:
        pass
    return ''


def product_row(raw):
    if not isinstance(raw, dict):
        return None
    node = raw
    dsl = raw.get('card_name') == 'cosmos_search_goods_card'
    if dsl:
        if not isinstance(raw.get('content'), dict):
            return None
        node = raw['content']
    for _ in range(3):
        nested = next((node[k] for k in ('goods_info', 'product_info', 'item_info', 'product', 'goods', 'item') if isinstance(node.get(k), dict)), None)
        if nested is None:
            break
        node = nested
    sku = platform_id(first(node, ('sku_id', 'skuId')) or first(raw, ('sku_id', 'skuId')))
    item = platform_id(first(node, ('item_id', 'itemId', 'goods_id', 'product_id')) or first(raw, ('item_id', 'itemId', 'goods_id', 'product_id')))
    url = goods_link(first(node, ('link', 'url', 'share_url', 'item_url')) or first(raw, ('link', 'url', 'share_url')))
    if url:
        item = url.rsplit('/', 1)[-1]
    external = platform_id(node.get('id') or raw.get('id'))
    # A SKU ID or an undocumented generic ID is NOT assumed to be an H5 item ID.
    if not (item or sku or external):
        return None
    key = 'item:'+item if item else 'sku:'+sku if sku else 'external:'+external
    shop = first(node, ('shop', 'store', 'seller', 'shop_info', 'store_info')) or {}
    shop = shop if isinstance(shop, dict) else {}
    price = first(node, ('price_text', 'price_desc', 'sale_price_text', 'price', 'price_info'))
    if isinstance(price, dict):
        price = first(price, ('price_text', 'display_price', 'price', 'text', 'value'))
    sold = first(node, ('sold_text', 'sales_text', 'sold_desc', 'sale_desc', 'sales_desc', 'sold_count', 'sold', 'sales', 'sale_count'))
    if isinstance(sold, dict):
        sold = first(sold, ('text', 'value', 'count'))
    sold_text = scalar(sold)
    exact = integer(sold)
    tags = first(node, ('tags', 'labels', 'tag_list', 'marketing_tags')) or []
    tags = [scalar(t.get('text') or t.get('name')) if isinstance(t, dict) else scalar(t) for t in tags[:15]] if isinstance(tags, list) else []
    if dsl:
        # Observed App V2 DSL cards keep the domestic and converted prices separate.
        # symbol belongs to rds_price, not necessarily to price; never combine them.
        info = node.get('price_info') or {}
        price = ' · '.join(filter(None, (scalar(info.get('price')), scalar(info.get('foreign_price')))))
        vendor = node.get('vendor') or {}
        shop = {'name': vendor.get('vendor_name')}
        strategy = node.get('tag_strategy_map') or {}
        for group in ('after_price', 'behavior', 'after_shop_name', 'before_price', 'upon_title'):
            entries = strategy.get(group, [])
            if not isinstance(entries, list):
                continue
            for entry in entries[:30]:
                if not isinstance(entry, dict):
                    continue
                text = scalar((entry.get('tag_content') or {}).get('content')) if isinstance(entry.get('tag_content'), dict) else ''
                if entry.get('type') == 'sold':
                    sold_text = text
                    extra = entry.get('tag_ext_info') or {}
                    exact = integer(extra.get('sold')) if isinstance(extra, dict) else None
                elif text and text not in tags and len(tags) < 15:
                    tags.append(text)
    cover = next((image_url(node.get(k)) for k in ('cover', 'image', 'image_url', 'image_info', 'cover_url') if image_url(node.get(k))), '')
    if not cover:
        imgs = first(node, ('images', 'image_list', 'image'))
        cover = image_url(imgs[0]) if isinstance(imgs, list) and imgs else ''
    return {'key': key, 'item_id': item, 'sku_id': sku, 'external_id': external,
            'title': scalar(first(node, ('title', 'name', 'item_name', 'product_name')), 500) or '未提供商品名称',
            'shop_name': scalar(first(node, ('shop_name', 'store_name', 'seller_name')) or first(shop, ('name', 'shop_name', 'store_name')), 200),
            'cover': cover, 'price_text': scalar(price), 'sold_text': sold_text,
            'sold': exact, 'tags': [t for t in tags if t],
            'url': url or ('https://www.xiaohongshu.com/goods-detail/'+item if item else '')}


def product_payload(payload):
    """Validate every envelope but retain search pagination outside business data."""
    value = unwrap(payload)
    metadata, node = {}, payload
    for _ in range(5):
        if not isinstance(node, dict):
            break
        for key in ('search_id', 'page', 'next_page', 'has_more', 'hasMore'):
            if key in node:
                metadata[key] = node[key]
        if 'data' not in node:
            break
        node = node['data']
    return {'_product_payload': value, '_pagination': metadata}


def product_page(raw):
    metadata = {}
    if isinstance(raw, dict) and '_product_payload' in raw:
        metadata, raw = raw['_pagination'], raw['_product_payload']
    if isinstance(raw, list):
        return raw, metadata
    if isinstance(raw, dict):
        metadata = {**metadata, **{k: raw[k] for k in ('search_id', 'page', 'next_page', 'has_more', 'hasMore') if k in raw}}
        module = raw.get('module')
        if isinstance(module, dict) and isinstance(module.get('data'), list):
            cards = [r for r in module['data'] if isinstance(r, dict) and r.get('card_name') == 'cosmos_search_goods_card']
            unknown = [r for r in module['data'] if not isinstance(r, dict) or r.get('card_name') not in ('cosmos_search_goods_card', 'cosmos_recommend_search_card')]
            metadata['unrecognized_cards'] = len(unknown)
            if not cards and unknown:
                raise TrackingError('商品页面未包含可识别的商品卡片，保留原有商品记录')
            return cards, metadata
        for k in ('items', 'goods', 'products', 'goods_list', 'product_list', 'item_list', 'results'):
            if isinstance(raw.get(k), list):
                return raw[k], metadata
    raise TrackingError('商品接口未返回可识别的列表，未将异常响应当作零商品')


class DiscoveryClient(TikHub):
    def call(self, name, params):
        self.check()
        if self.requests >= MAX_REQUESTS:
            raise TrackingError('本轮已达12次请求上限，已停止追加请求', True)
        method, path = PATHS[name]
        self.requests += 1
        self.progress(self.requests)
        url = 'https://api.tikhub.io/api/v1/xiaohongshu/'+path
        body = json.dumps(params, ensure_ascii=False).encode('utf-8') if method == 'POST' else None
        if method == 'GET':
            url += '?'+urlencode(params)
        headers = {'Authorization': 'Bearer '+self.key, 'Accept': 'application/json', 'User-Agent': 'XHS-Workspace/1.0'}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        req = Request(url, data=body, method=method, headers=headers)
        try:
            with self.opener.open(req, timeout=30) as response:
                raw = response.read(8*1024*1024+1)
            if len(raw) > 8*1024*1024:
                raise TrackingError('接口响应超过大小限制')
            payload = json.loads(raw)
            result = product_payload(payload) if name == 'products' else unwrap(payload)
            self.check()
            return result
        except HTTPError as e:
            code = e.code
            try:
                reason = forbidden_reason(e.read(32768)) if code == 403 else 'unknown'
            except (OSError, ValueError, TypeError):
                reason = 'unknown'
            finally:
                e.close()
            raise DiscoveryAPIError(name, code, reason) from None
        except (URLError, TimeoutError, OSError):
            raise TrackingError('连接 TikHub 失败或超时，未自动重试') from None
        except (json.JSONDecodeError, UnicodeError):
            raise TrackingError('TikHub 返回数据无法解析') from None


class Discovery:
    def __init__(self, worker, client_factory=DiscoveryClient):
        self.worker, self.db, self.client_factory = worker, worker.db, client_factory
        self.lock = threading.RLock()
        self.queue = queue.Queue(maxsize=1)
        self.active = None
        self.stop = threading.Event()
        self.cancel = threading.Event()
        self.thread = None

    def start(self):
        self.db.execute("UPDATE discovery_jobs SET status='interrupted',message='服务已重启，保留已获取结果；未自动重试',finished_at=? WHERE status IN ('queued','running')", (stamp(),))
        self.thread = threading.Thread(target=self.loop, daemon=True, name='product-discovery')
        self.thread.start()

    def shutdown(self):
        self.stop.set()
        self.cancel.set()
        if self.thread:
            self.thread.join(timeout=2)

    def check(self):
        if self.stop.is_set() or self.cancel.is_set():
            raise TrackingError('任务已停止，已获取的数据保留', True)

    def state(self):
        return {'key_saved': bool(self.worker.notes.key()), 'active': self.active,
                'jobs': self.db.rows('SELECT id,kind,keyword,status,message,requests,created_at,finished_at FROM discovery_jobs ORDER BY created_at DESC,rowid DESC LIMIT 15'),
                'saved_count': self.db.rows('SELECT COUNT(*) n FROM discovery_products p WHERE '+SAVED_CANDIDATE)[0]['n']}

    def get(self, jid):
        records = self.db.rows('SELECT * FROM discovery_jobs WHERE id=?', (jid,))
        if not records:
            raise ValueError('任务不存在')
        row = records[0]
        row['result'] = json.loads(row['result'])
        return row

    def create(self, body):
        kind = body.get('kind')
        if kind not in ('keywords', 'trend', 'products', 'detail'):
            raise ValueError('请选择有效的发现方式')
        keyword = word(body.get('keyword')) if kind != 'detail' else ''
        limit = body.get('count', 50)
        if type(limit) is not int or limit not in (20, 50, 100):
            raise ValueError('商品数量请选择20、50或100')
        product = None
        if kind == 'detail':
            records = self.db.rows('SELECT * FROM discovery_products WHERE key=?', (str(body.get('key', '')),))
            if not records:
                raise ValueError('商品不存在')
            product = json.loads(records[0]['data'])
            if not product.get('sku_id'):
                raise ValueError('未获取到 SKU 标识，暂时无法通过详情接口补全')
            keyword = product['title'][:80]
        with self.lock:
            if self.active:
                raise ValueError('已有选品任务在执行，请等待或停止')
            if not self.worker.notes.key():
                raise ValueError('请先在设置 → 笔记采集中保存 TikHub Key')
            jid = secrets.token_hex(12)
            self.db.execute('INSERT INTO discovery_jobs(id,kind,keyword,status,message,created_at,result) VALUES (?,?,?,?,?,?,?)',
                (jid, kind, keyword, 'queued', '等待执行', stamp(), '{}'))
            self.cancel.clear()
            self.active = jid
            self.queue.put_nowait((jid, kind, keyword, limit, product))
            return self.get(jid)

    def cache_word(self, w, **values):
        records = self.db.rows('SELECT data FROM discovery_keywords WHERE word=? COLLATE NOCASE', (w,))
        data = json.loads(records[0]['data']) if records else {'word': w}
        data.update(values)
        self.db.execute('INSERT INTO discovery_keywords(word,data,updated_at) VALUES (?,?,?) ON CONFLICT(word) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at',
            (w, json.dumps(data, ensure_ascii=False), stamp()))
        return data

    def keyword(self, w):
        records = self.db.rows('SELECT data FROM discovery_keywords WHERE word=? COLLATE NOCASE', (word(w),))
        return json.loads(records[0]['data']) if records else {'word': w}

    def keyword_library(self, query):
        q = str(query.get('q', '')).strip()[:100]
        rows = self.db.rows('SELECT * FROM discovery_keyword_library WHERE word LIKE ? OR note LIKE ? ORDER BY updated_at DESC,word', ('%'+q+'%', '%'+q+'%'))
        result = []
        for row in rows:
            cached = self.keyword(row['word'])
            summary = cached.get('summary', {})
            at = cached.get('summary_at')
            if cached.get('stat_at') and (not at or cached['stat_at'] >= at):
                summary, at = cached.get('stat', {}), cached['stat_at']
            result.append({**row, 'metrics': summary, 'metrics_at': at, 'origin': cached.get('origin', '手动添加')})
        return {'keywords': result, 'total': len(result)}

    def save_keyword(self, body):
        w = word(body.get('word'))
        note = body.get('note')
        if note is not None and (not isinstance(note, str) or len(note) > 2000):
            raise ValueError('关键词备注最多2000字')
        at = stamp()
        self.db.execute('''INSERT INTO discovery_keyword_library(word,note,created_at,updated_at) VALUES (?,?,?,?)
            ON CONFLICT(word) DO UPDATE SET note=COALESCE(?,discovery_keyword_library.note),updated_at=excluded.updated_at''',
            (w, note or '', at, at, note))
        return {'message': '关键词已保存', 'word': w}

    def delete_keyword(self, body):
        self.db.execute('DELETE FROM discovery_keyword_library WHERE word=? COLLATE NOCASE', (word(body.get('word')),))
        return {'message': '已移出关键词库，研究记录保留'}

    def put_product(self, data, keyword=''):
        at = stamp()
        with self.db.connect() as c:
            old = c.execute('SELECT data FROM discovery_products WHERE key=?', (data['key'],)).fetchone()
            merged = json.loads(old['data']) if old else {}
            merged.update({k: v for k, v in data.items() if v is not None and v != '' and v != []})
            merged.update({k: data.get(k) for k in ('sold', 'sold_text', 'price_text') if k in data})
            tags = data.get('tags', merged.get('tags'))
            merged['tags'] = [t for t in tags if isinstance(t, str)][:15] if isinstance(tags, list) else []
            c.execute('INSERT INTO discovery_products(key,data,first_seen,last_seen) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data,last_seen=excluded.last_seen',
                (data['key'], json.dumps(merged, ensure_ascii=False), at, at))
            if keyword:
                c.execute('INSERT OR IGNORE INTO discovery_product_words(product_key,keyword) VALUES (?,?)', (data['key'], keyword))

    def products(self, query):
        scope = query.get('scope', 'saved')
        w = query.get('keyword', '')
        search = query.get('q', '').strip()[:100]
        page = max(1, min(10000, int(query.get('page', 1))))
        filters, args = [], []
        if scope == 'saved':
            filters.append(SAVED_CANDIDATE)
        elif scope != 'all':
            raise ValueError('商品范围无效')
        if w:
            filters.append('EXISTS (SELECT 1 FROM discovery_product_words x WHERE x.product_key=p.key AND x.keyword=? COLLATE NOCASE)')
            args.append(word(w))
        job_keys = []
        if query.get('job'):
            job = self.get(query['job'])
            keys = job['result'].get('products', [])
            job_keys = keys
            filters.append('p.key IN ('+','.join('?' for _ in keys)+')' if keys else '0')
            args.extend(keys)
        if search:
            filters.append('p.data LIKE ?')
            args.append('%'+search+'%')
        where = ' WHERE '+' AND '.join(filters) if filters else ''
        total = self.db.rows('SELECT COUNT(*) n FROM discovery_products p'+where, args)[0]['n']
        order = 'CASE p.key '+''.join('WHEN ? THEN '+str(i)+' ' for i in range(len(job_keys)))+'END' if job_keys else 'p.last_seen DESC,p.key'
        rows = self.db.rows('SELECT p.* FROM discovery_products p'+where+' ORDER BY '+order+' LIMIT 30 OFFSET ?', (*args, *job_keys, (page-1)*30))
        result = []
        for r in rows:
            data = json.loads(r.pop('data'))
            data.update(r)
            data['tags'] = [t for t in data['tags'] if isinstance(t, str)][:15] if isinstance(data.get('tags'), list) else []
            data['keywords'] = [x['keyword'] for x in self.db.rows('SELECT keyword FROM discovery_product_words WHERE product_key=? ORDER BY keyword', (r['key'],))]
            existing = self.db.rows('SELECT active FROM products WHERE id=?', (data.get('item_id', ''),))
            data['monitor_state'] = ('active' if existing[0]['active'] else 'archived') if existing else ''
            result.append(data)
        return {'products': result, 'total': total, 'page': page}

    def save(self, body):
        key, saved = body.get('key'), body.get('saved', True)
        if not isinstance(key, str) or type(saved) is not bool:
            raise ValueError('选品参数无效')
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT data FROM discovery_products WHERE key=?', (key,)).fetchone()
            if not row:
                raise ValueError('商品不存在')
            if saved and c.execute('SELECT 1 FROM products WHERE id=?', (json.loads(row['data']).get('item_id', ''),)).fetchone():
                raise ValueError('商品已在监控或历史档案中，请到商品监控查看')
            c.execute('UPDATE discovery_products SET saved_at=? WHERE key=?', (stamp() if saved else None, key))
        return {'message': '已加入选品库' if saved else '已移出选品库'}

    def monitor(self, body):
        records = self.db.rows('SELECT data FROM discovery_products WHERE key=?', (str(body.get('key', '')),))
        if not records:
            raise ValueError('商品不存在')
        data = json.loads(records[0]['data'])
        supplied = body.get('item_id', '')
        if supplied:
            item = platform_id(supplied) or (goods_link(supplied).rsplit('/', 1)[-1] if goods_link(supplied) else '')
            if not item:
                raise ValueError('请填写小红书完整商品链接（goods-detail）或24位商品ID')
        else:
            item = data.get('item_id', '')
        if not ID.fullmatch(item):
            raise ValueError('接口未提供可核对的商品链接，请先补充商品链接，不能用SKU标识代替')
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            existing = c.execute('SELECT active FROM products WHERE id=?', (item,)).fetchone()
            added = not existing
            if added:
                c.execute('INSERT INTO products(id,title,shop_name,cover,created_at) VALUES (?,?,?,?,?)',
                    (item, data['title'], data.get('shop_name'), data.get('cover'), stamp()))
                c.execute('DELETE FROM deleted_products WHERE id=?', (item,))
            data['item_id'] = item
            data['url'] = 'https://www.xiaohongshu.com/goods-detail/'+item
            c.execute('UPDATE discovery_products SET data=?,saved_at=NULL WHERE key=?',
                (json.dumps(data, ensure_ascii=False), body['key']))
            c.execute("UPDATE discovery_products SET saved_at=NULL WHERE json_extract(data,'$.item_id')=?", (item,))
        message = '已加入商品监控'
        if added:
            try:
                self.worker.submit('collect', {'ids': [item]})
                message += '，正在等待首次采集'
            except ValueError:
                message += '，采集队列繁忙，可稍后在商品监控中采集'
        elif not existing['active']:
            message = '商品已在历史档案中，请到商品监控核对状态'
        else:
            message = '商品已在监控中，保留原有数据'
        return {'message': message, 'id': item, 'added': added}

    def execute(self, jid, kind, keyword, limit, product):
        result = {'keywords': [], 'products': [], 'warnings': [], 'pages': [], 'calls': []}
        self.db.execute("UPDATE discovery_jobs SET status='running',message='正在获取数据' WHERE id=?", (jid,))
        def progress(n):
            self.db.execute('UPDATE discovery_jobs SET requests=? WHERE id=?', (n, jid))
        def persist():
            self.db.execute('UPDATE discovery_jobs SET result=? WHERE id=?', (json.dumps(result, ensure_ascii=False, allow_nan=False), jid))
        def request(name, params):
            method, path = PATHS[name]
            call = {'api': name, 'label': API_LABELS[name], 'method': method,
                    'path': '/api/v1/xiaohongshu/'+path, 'status': 'running'}
            result['calls'].append(call)
            self.db.execute('UPDATE discovery_jobs SET message=? WHERE id=?', ('正在获取'+API_LABELS[name], jid))
            persist()
            try:
                raw = client.call(name, params)
                call['status'] = 'done'
                return raw
            except TrackingError as e:
                call['status'] = 'error'
                if isinstance(e, DiscoveryAPIError):
                    call.update(http_status=e.http_status, reason=e.reason)
                call['message'] = str(e)
                raise
            finally:
                persist()
        def attempt(name, params):
            try:
                return request(name, params)
            except TrackingError as e:
                if e.fatal:
                    raise
                result['warnings'].append(str(e))
                return None
        try:
            client = self.client_factory(self.worker.notes.key(), self.check, progress)
            if kind in ('keywords', 'trend'):
                found = {keyword.casefold(): {'word': keyword, 'origin': '输入词'}}
                if kind == 'keywords':
                    # Keep the user's input usable even when the first optional API fails.
                    result['keywords'] = list(found.values())
                    persist()
                    for name, params, origin in [('suggest', {'keyword': keyword}, '搜索联想'), ('related', {'search_word': keyword}, '关联搜索')]:
                        raw = attempt(name, params)
                        if raw is not None:
                            rows = keyword_rows(raw, origin)
                            if not rows:
                                result['warnings'].append(('联想词' if name == 'suggest' else '关联词')+'接口未返回可识别词条')
                            for r in rows:
                                previous = found.get(r['word'].casefold(), {})
                                found[r['word'].casefold()] = {**previous, **r}
                                self.cache_word(r['word'], summary={k: v for k, v in r.items() if k not in ('word', 'origin')}, summary_at=stamp(), origin=origin)
                        result['keywords'] = list(found.values())[:31]
                        persist()
                raw = attempt('stat', {'search_word': keyword})
                if raw is not None:
                    stat = raw.get('searchWordData') if isinstance(raw, dict) else None
                    if isinstance(stat, dict) and any(metrics(stat).get(k) is not None for k in ('score', 'notes', 'users', 'reads')):
                        self.cache_word(keyword, stat=metrics(stat), stat_at=stamp())
                    else:
                        result['warnings'].append('热度概览未返回指标，未用关联词数据代填')
                raw = attempt('daily', {'search_word': keyword})
                if raw is not None:
                    try:
                        self.cache_word(keyword, daily=trend_rows(raw), daily_at=stamp())
                    except TrackingError as e:
                        result['warnings'].append(str(e))
                data = self.keyword(keyword)
                result['keyword'] = data
                if kind == 'keywords':
                    for r in result['keywords']:
                        if r['word'].casefold() == keyword.casefold() and data.get('stat'):
                            r.update(data['stat'])
                            r['metrics_at'] = data.get('stat_at')
                        r['captured_at'] = stamp()
                else:
                    result['keywords'] = [{'word': keyword, 'origin': '输入词', **data.get('stat', {})}]
            elif kind == 'products':
                found, session = {}, ''
                for page in range(1, 6):
                    self.check()
                    params = {'keyword': keyword, 'page': page}
                    if session:
                        params['search_id'] = session
                    raw = request('products', params)
                    items, metadata = product_page(raw)
                    if metadata.get('unrecognized_cards'):
                        result['warnings'].append(f"第{page}页有{metadata['unrecognized_cards']}张未适配卡片，未计入商品")
                    token = metadata.get('search_id')
                    if isinstance(token, str) and len(token) <= 1024:
                        session = token
                    before = len(found)
                    valid = [p for p in (product_row(v) for v in items) if p]
                    if items and not valid:
                        raise TrackingError('商品标识结构暂未适配，已停止；未把无效结果记为商品')
                    for p in valid:
                        if p['key'] in found:
                            continue
                        self.put_product(p, keyword)
                        found[p['key']] = p
                        if len(found) >= limit:
                            break
                    result['products'] = list(found)
                    result['pages'].append({'page': page, 'returned': len(items), 'new': len(found)-before})
                    persist()
                    if len(found) >= limit:
                        result['stop_reason'] = '已达到目标数量'
                        break
                    if not items or len(found) == before:
                        result['stop_reason'] = '返回空页或没有新增商品，已停止翻页'
                        break
                    if metadata.get('has_more', metadata.get('hasMore')) in (False, 0, 'false', '0'):
                        result['stop_reason'] = '接口明确返回没有下一页'
                        break
                    next_page = metadata.get('next_page')
                    if next_page is not None and (str(next_page) in ('0', '-1') or type(next_page) is int and next_page <= page):
                        result['stop_reason'] = '接口返回翻页已结束'
                        break
                else:
                    result['stop_reason'] = '已达5页上限'
                result['target'] = limit
            else:
                raw = request('detail', {'sku_id': product['sku_id']})
                item = product_row(raw)
                if not item:
                    raise TrackingError('商品详情结构暂未适配，保留原列表数据')
                if item.get('sku_id') != product['sku_id'] and not (product.get('item_id') and item.get('item_id') == product['item_id']):
                    raise TrackingError('详情返回的SKU不匹配，未覆盖原商品')
                item['key'] = product['key']
                self.put_product({**product, **item})
                result['products'] = [product['key']]
            persist()
            partial = bool(result['warnings'])
            message = ('已发现 '+str(max(0, len(result['keywords'])-1))+' 个相关词') if kind == 'keywords' else '关键词趋势已更新' if kind == 'trend' else '已获取 '+str(len(result['products']))+' 个商品' if kind == 'products' else '商品信息已更新'
            if partial:
                message += '，部分接口未返回数据'
            self.db.execute('UPDATE discovery_jobs SET status=?,message=?,finished_at=? WHERE id=?', ('partial' if partial else 'done', message, stamp(), jid))
        except Exception as e:
            persist()
            message = str(e) if isinstance(e, (TrackingError, ValueError)) else '选品任务异常，请查看运行日志'
            has_results = bool(result['products'] or any(w.get('origin') != '输入词' for w in result['keywords'])
                               or result.get('keyword', {}).get('stat_at') or result.get('keyword', {}).get('daily_at'))
            status = 'cancelled' if self.cancel.is_set() or self.stop.is_set() else 'partial' if has_results else 'error'
            self.db.execute('UPDATE discovery_jobs SET status=?,message=?,finished_at=? WHERE id=?', (status, message, stamp(), jid))
            if not isinstance(e, (TrackingError, ValueError)):
                self.db.log('error', 'discovery', '选品任务异常：'+type(e).__name__)

    def loop(self):
        while not self.stop.is_set():
            try:
                task = self.queue.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                self.execute(*task)
            finally:
                with self.lock:
                    self.active = None
                self.queue.task_done()


def route(app, user, method, path, query, body):
    d = app.worker.discovery
    if method == 'GET':
        if path == '/api/discovery/state':
            return d.state()
        if path == '/api/discovery/job':
            return d.get(query.get('id'))
        if path == '/api/discovery/keyword':
            return d.keyword(query.get('word'))
        if path == '/api/discovery/keywords':
            return d.keyword_library(query)
        if path == '/api/discovery/products':
            return d.products(query)
    elif method == 'POST':
        if path == '/api/discovery/start':
            return d.create(body)
        if path == '/api/discovery/keyword-save':
            return d.save_keyword(body)
        if path == '/api/discovery/keyword-delete':
            return d.delete_keyword(body)
        if path == '/api/discovery/save':
            return d.save(body)
        if path == '/api/discovery/monitor':
            return d.monitor(body)
        if path == '/api/discovery/cancel':
            d.cancel.set()
            return {'message': '已请求停止，当前请求返回后结束'}
    raise ValueError('未找到选品接口')
