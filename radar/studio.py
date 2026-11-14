"""Own product materials and account-independent, explicitly generated content drafts."""
import base64
import binascii
import hashlib
import io
import json
import os
import re
import secrets
import threading
import zipfile
from pathlib import Path
from urllib.parse import quote

from . import research, studio_prompts
from .publishing import PublishError
from .timeutil import stamp

MAX_FILE = 8 * 1024 * 1024
ANGLES = ('展示产品', '节省时间', '解决问题')
MIMES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
         '.pdf': 'application/pdf', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
         '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}
PROMPT = studio_prompts.GENERATE
MAX_REFERENCES = 5
MAX_IMPORT = 24 * 1024 * 1024
PRODUCT_SELECT = '''SELECT o.id,COALESCE(p.title,o.title) title,
  COALESCE(p.audience,NULLIF(json_extract(o.plan,'$.audience'),''),o.target_audience,'') audience,
  COALESCE(p.deliverables,json_extract(o.plan,'$.deliverables'),'') deliverables,
  COALESCE(p.status,'preparing') status,COALESCE(p.version,0) version,
  COALESCE(p.updated_at,o.updated_at) updated_at,
  (SELECT COUNT(*) FROM studio_materials m WHERE m.product_id=o.id) material_count,
  (SELECT COUNT(*) FROM studio_drafts d WHERE d.product_id=o.id) draft_count,
  (SELECT m.id FROM studio_materials m WHERE m.product_id=o.id AND m.mime LIKE 'image/%' ORDER BY m.created_at,m.id LIMIT 1) cover_id
  FROM opportunities o LEFT JOIN studio_products p ON p.opportunity_id=o.id'''


def draft_table(name):
    # name is an internal constant, never request input.
    return f'''CREATE TABLE {name} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,product_id TEXT REFERENCES opportunities(id) ON DELETE SET NULL,
      content TEXT NOT NULL,angle TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',
      usage TEXT NOT NULL DEFAULT '{{}}',version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
      context TEXT NOT NULL DEFAULT '{{}}',source TEXT NOT NULL DEFAULT 'legacy',
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','exported')),
      exported_at TEXT,review TEXT NOT NULL DEFAULT '{{}}')'''


def empty_analysis(title):
    return {'title': title, 'target_audience': '', 'problem': '', 'product_form': '',
      'package': [], 'hook': '', 'demand_signals': [],
      'score': {key: None for key in ('total', 'demand', 'purchase_intent', 'content_signal', 'validation')},
      'confidence': 'low', 'search_keywords': [], 'risks': [], 'next_actions': [], 'summary': ''}


def expected_version(body):
    value = body.get('expected_version')
    if type(value) is not int or value < 1:
        raise ValueError('请刷新图文后再继续')
    return value


def text(body, key, limit, required=False):
    value = body.get(key, '')
    if not isinstance(value, str) or len(value) > limit or '\x00' in value:
        raise ValueError('内容格式不正确：' + key)
    value = value.strip()
    if required and not value:
        raise ValueError('请填写产品名称和完整内容')
    return value


def decode_data(value, maximum=MAX_FILE):
    if not isinstance(value, str) or len(value) > maximum * 4 // 3 + 8:
        raise ValueError('单个文件不能超过 8 MB')
    try:
        data = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError('文件编码不正确') from None
    if not data or len(data) > maximum:
        raise ValueError('文件为空或超过大小限制')
    return data


def validate_file(name, data):
    ext = Path(name).suffix.lower()
    if ext not in MIMES:
        raise ValueError('支持 PNG、JPG、WebP、PDF、PPTX、DOCX、XLSX')
    valid = {'.png': data.startswith(b'\x89PNG\r\n\x1a\n'), '.jpg': data.startswith(b'\xff\xd8\xff'),
             '.jpeg': data.startswith(b'\xff\xd8\xff'), '.webp': data[:4] == b'RIFF' and data[8:12] == b'WEBP',
             '.pdf': data.startswith(b'%PDF-')}
    if ext in valid and not valid[ext]:
        raise ValueError('文件内容与扩展名不一致')
    if ext in ('.pptx', '.docx', '.xlsx'):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                members = z.infolist()
                names = {f.filename for f in members}
                prefix = {'.pptx': 'ppt/', '.docx': 'word/', '.xlsx': 'xl/'}[ext]
                if ('[Content_Types].xml' not in names or not any(n.startswith(prefix) for n in names)
                        or len(members) > 10000 or sum(f.file_size for f in members) > 200 * 1024 * 1024
                        or any('vbaProject' in n for n in names)):
                    raise ValueError('不支持此 Office 文件，请使用不含宏的普通文件')
        except zipfile.BadZipFile:
            raise ValueError('Office 文件损坏') from None
    return MIMES[ext]


def material_input(body):
    if not isinstance(body, dict):
        raise ValueError('文件格式不正确')
    name = text(body, 'name', 180, True)
    if re.search(r'[/\\\x00-\x1f]', name) or name in ('.', '..'):
        raise ValueError('文件名不正确')
    data = decode_data(body.get('data'))
    return name, validate_file(name, data), data


def clean_content(body, allowed_images, allowed_generated=()):
    if not isinstance(body, dict):
        raise ValueError('图文内容格式不正确')
    titles = research.strings(body.get('titles'), 3, 60)
    content = text(body, 'body', 12000, True)
    pages = body.get('pages')
    if not titles or not isinstance(pages, list) or not 1 <= len(pages) <= 6:
        raise ValueError('图文内容不完整，请重新生成')
    result = []
    for page in pages:
        if not isinstance(page, dict):
            raise ValueError('图片排版内容格式不正确')
        material_id = page.get('material_id', '')
        if not isinstance(material_id, str) or (material_id and material_id not in allowed_images):
            raise ValueError('图文引用了不存在的样张')
        image_id = page.get('image_id', '')
        if not isinstance(image_id, str) or (image_id and image_id not in allowed_generated):
            raise ValueError('图文引用了不属于这篇草稿的图片')
        if page.get('image_url'):
            raise ValueError('请使用本篇生成图片，不支持任意图片地址')
        result.append({'heading': text(page, 'heading', 100, True), 'text': text(page, 'text', 600),
                       'material_id': material_id, 'image_id': image_id,
                       'visual_prompt': text(page, 'visual_prompt', 2000)})
    selected = body.get('selected_title', 0)
    if type(selected) is not int or not 0 <= selected < len(titles):
        selected = 0
    palette = body.get('palette', 'rose')
    if palette not in ('rose', 'sage', 'sand'):
        raise ValueError('请选择有效的图片配色')
    return {'titles': titles, 'selected_title': selected, 'body': content, 'palette': palette,
            'tags': research.strings(body.get('tags'), 10, 40), 'pages': result}


def reconcile_images(content, previous, preserve_missing=False):
    """An illustration is reusable only while its page inputs and palette stay unchanged."""
    old_pages = previous.get('pages', [])
    for index, page in enumerate(content['pages']):
        old = old_pages[index] if index < len(old_pages) else {}
        same = (content['palette'] == previous.get('palette', 'rose') and
                all(page.get(k, '') == old.get(k, '') for k in ('heading', 'text', 'visual_prompt', 'material_id')))
        if not same:
            page['image_id'] = ''
        elif preserve_missing and not page['image_id']:
            page['image_id'] = old.get('image_id', '')
    return content


class Studio:
    def __init__(self, db, data_dir, client_factory=research.APIMart):
        self.db, self.data_dir, self.client_factory = db, Path(data_dir), client_factory
        self.generation_lock = threading.Lock()
        with db.connect() as c:
            c.executescript('''
            CREATE TABLE IF NOT EXISTS studio_products (
              opportunity_id TEXT PRIMARY KEY REFERENCES opportunities(id) ON DELETE CASCADE,
              title TEXT NOT NULL,audience TEXT NOT NULL DEFAULT '',deliverables TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'preparing' CHECK(status IN ('preparing','ready')),
              version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS studio_materials (
              id TEXT PRIMARY KEY,product_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
              name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,data BLOB NOT NULL,created_at TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS idx_studio_materials_product ON studio_materials(product_id,created_at);
            ''')
        self._migrate_drafts()

    def _migrate_drafts(self):
        """Atomic rebuild of the old NOT NULL FK; keep IDs, blobs, timestamps and sequence."""
        with self.db.connect() as c:
            # SQLite's documented table-rebuild procedure. This isolated connection closes
            # immediately afterward; every normal application connection enables FK checks.
            c.execute('PRAGMA foreign_keys=OFF')
            c.execute('BEGIN IMMEDIATE')
            columns = {row['name']: row for row in c.execute('PRAGMA table_info(studio_drafts)')}
            if not columns:
                c.execute(draft_table('studio_drafts'))
            else:
                additions = {'context': "TEXT NOT NULL DEFAULT '{}'", 'source': "TEXT NOT NULL DEFAULT 'legacy'",
                             'status': "TEXT NOT NULL DEFAULT 'draft'", 'exported_at': 'TEXT', 'review': "TEXT NOT NULL DEFAULT '{}'"}
                for name, sql in additions.items():
                    if name not in columns:
                        c.execute(f'ALTER TABLE studio_drafts ADD COLUMN {name} {sql}')
                if columns['product_id']['notnull']:
                    seq = c.execute("SELECT seq FROM sqlite_sequence WHERE name='studio_drafts'").fetchone()
                    previous_seq = seq['seq'] if seq else 0
                    c.execute(draft_table('studio_drafts_migrating'))
                    fields = 'id,product_id,content,angle,model,usage,version,created_at,updated_at,context,source,status,exported_at,review'
                    c.execute(f'INSERT INTO studio_drafts_migrating({fields}) SELECT {fields} FROM studio_drafts')
                    old_count = c.execute('SELECT COUNT(*) FROM studio_drafts').fetchone()[0]
                    if c.execute('SELECT COUNT(*) FROM studio_drafts_migrating').fetchone()[0] != old_count:
                        raise RuntimeError('Studio migration row count mismatch')
                    c.execute('DROP TABLE studio_drafts')
                    c.execute('ALTER TABLE studio_drafts_migrating RENAME TO studio_drafts')
                    c.execute("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='studio_drafts'", (previous_seq,))
                    if any(r['table'] in ('studio_drafts', 'studio_images', 'studio_image_jobs')
                           for r in c.execute('PRAGMA foreign_key_check')):
                        raise RuntimeError('Studio migration foreign key check failed')
            c.execute('CREATE INDEX IF NOT EXISTS idx_studio_drafts_product ON studio_drafts(product_id,updated_at)')
            c.execute('CREATE INDEX IF NOT EXISTS idx_studio_drafts_updated ON studio_drafts(updated_at DESC,id DESC)')

    def key(self):
        path = self.data_dir / 'secrets' / 'apimart.key'
        return os.environ.get('APIMART_API_KEY', '').strip() or (path.read_text(encoding='utf-8').strip() if path.exists() else '')

    def products(self):
        rows = self.db.rows(PRODUCT_SELECT + ''' WHERE EXISTS(SELECT 1 FROM studio_materials m WHERE m.product_id=o.id)
          ORDER BY COALESCE(p.updated_at,o.updated_at) DESC''')
        materials = self.db.rows('SELECT product_id,name FROM studio_materials ORDER BY created_at,id')
        for product in rows:
            product['file_names'] = [m['name'] for m in materials if m['product_id'] == product['id']]
            product['formats'] = sorted({Path(name).suffix.lower().lstrip('.') for name in product['file_names']})
        return {'products': rows, 'ai_ready': bool(self.key())}

    def product(self, pid):
        if not isinstance(pid, str):
            raise PublishError(404, '产品不存在')
        rows = self.db.rows(PRODUCT_SELECT + ' WHERE o.id=?', (pid,))
        if not rows:
            raise PublishError(404, '产品不存在，请导入自己的产品文件')
        found = rows[0]
        found['materials'] = self.db.rows('SELECT id,name,mime,size,created_at FROM studio_materials WHERE product_id=? ORDER BY created_at,id', (pid,))
        found['file_names'] = [m['name'] for m in found['materials']]
        found['formats'] = sorted({Path(name).suffix.lower().lstrip('.') for name in found['file_names']})
        found['drafts'] = self.db.rows('''SELECT id,angle,version,updated_at,json_extract(content,'$.titles[0]') title
          FROM studio_drafts WHERE product_id=? ORDER BY updated_at DESC,id DESC''', (pid,))
        return {'product': found}

    def save_product(self, body):
        title, audience = text(body, 'title', 160, True), text(body, 'audience', 800)
        deliverables, state = text(body, 'deliverables', 5000), body.get('status', 'preparing')
        if state not in ('preparing', 'ready'):
            raise ValueError('产品状态不正确')
        pid, at = body.get('id'), stamp()
        if pid is not None:
            self.product(pid)
        if pid is not None and (type(body.get('expected_version')) is not int or body['expected_version'] < 0):
            raise ValueError('请刷新产品后再保存')
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            if pid is None:
                pid = secrets.token_hex(12)
                analysis = {**empty_analysis(title), 'origin': 'manual_product'}
                c.execute("INSERT INTO opportunities(id,title,status,analysis,confidence,created_at,updated_at,approved_at) VALUES (?,?,'approved',?,'low',?,?,?)", (pid,title,json.dumps(analysis,ensure_ascii=False),at,at,at))
            else:
                current = c.execute('SELECT version FROM studio_products WHERE opportunity_id=?', (pid,)).fetchone()
                if (current['version'] if current else 0) != body['expected_version']:
                    raise PublishError(409, '产品已在其他页面修改，请刷新后保存')
            c.execute('''INSERT INTO studio_products(opportunity_id,title,audience,deliverables,status,updated_at) VALUES (?,?,?,?,?,?)
              ON CONFLICT(opportunity_id) DO UPDATE SET title=excluded.title,audience=excluded.audience,
              deliverables=excluded.deliverables,status=excluded.status,updated_at=excluded.updated_at,version=studio_products.version+1''',
                      (pid,title,audience,deliverables,state,at))
        return self.product(pid)

    def import_product(self, body):
        title, audience = text(body, 'title', 160, True), text(body, 'audience', 800)
        deliverables = text(body, 'deliverables', 5000)
        files = body.get('files')
        if not isinstance(files, list) or not 1 <= len(files) <= 20:
            raise ValueError('请选择 1～20 个实际产品文件')
        prepared = []
        total = 0
        for item in files:
            name, mime, data = material_input(item)
            total += len(data)
            if total > MAX_IMPORT:
                raise ValueError('本次导入文件合计不能超过 24 MB')
            prepared.append((name, mime, data))
        pid, at = secrets.token_hex(12), stamp()
        state = 'ready' if audience and deliverables else 'preparing'
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            c.execute("INSERT INTO opportunities(id,title,status,analysis,confidence,created_at,updated_at,approved_at) VALUES (?,?,'approved',?,'low',?,?,?)",
                      (pid,title,json.dumps({**empty_analysis(title), 'origin': 'manual_product'},ensure_ascii=False),at,at,at))
            c.execute('INSERT INTO studio_products(opportunity_id,title,audience,deliverables,status,updated_at) VALUES (?,?,?,?,?,?)',
                      (pid,title,audience,deliverables,state,at))
            for name, mime, data in prepared:
                c.execute('INSERT INTO studio_materials(id,product_id,name,mime,size,data,created_at) VALUES (?,?,?,?,?,?,?)',
                          (secrets.token_hex(16),pid,name,mime,len(data),data,at))
        return self.product(pid)

    def upload(self, body):
        pid = body.get('product_id')
        self.product(pid)
        name, mime, data = material_input(body)
        mid = secrets.token_hex(16)
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            used = c.execute('SELECT COUNT(*) count,COALESCE(SUM(size),0) size FROM studio_materials WHERE product_id=?', (pid,)).fetchone()
            if used['count'] >= 100 or used['size'] + len(data) > 200 * 1024 * 1024:
                raise ValueError('每个产品最多 100 个文件、合计 200 MB')
            c.execute('INSERT INTO studio_materials(id,product_id,name,mime,size,data,created_at) VALUES (?,?,?,?,?,?,?)', (mid,pid,name,mime,len(data),data,stamp()))
        return self.product(pid)

    def remove_material(self, body):
        pid, mid = body.get('product_id'), body.get('id')
        self.product(pid)
        with self.db.connect() as c:
            if c.execute("SELECT id FROM studio_drafts WHERE product_id=? AND EXISTS(SELECT 1 FROM json_each(studio_drafts.content,'$.pages') j WHERE json_extract(j.value,'$.material_id')=?) LIMIT 1", (pid,mid)).fetchone():
                raise ValueError('这张样张正用于已保存图文，请先在图文中更换样张后再移除')
            if not c.execute('DELETE FROM studio_materials WHERE id=? AND product_id=?', (mid,pid)).rowcount:
                raise PublishError(404, '文件不存在')
        return self.product(pid)

    def material(self, mid):
        rows = self.db.rows('SELECT name,mime,data FROM studio_materials WHERE id=?', (mid,))
        if not rows:
            raise PublishError(404, '文件不存在')
        item = rows[0]
        disposition = 'inline' if item['mime'].startswith('image/') else 'attachment'
        return 200, item['data'], [('Content-Type', item['mime']), ('Content-Disposition', disposition + "; filename*=UTF-8''" + quote(item['name']))]

    def input_context(self, body):
        """Resolve only local, attributable sources. Viewing or selecting never calls a provider."""
        topic, audience = text(body, 'topic', 300), text(body, 'audience', 800)
        reference_text = text(body, 'reference_text', 16000)
        direction_id, product_id = body.get('direction_id') or None, body.get('product_id') or None
        reference_ids = body.get('reference_note_ids', [])
        if isinstance(reference_ids, str):
            reference_ids = [value for value in reference_ids.split(',') if value]
        if (not isinstance(reference_ids, list) or len(reference_ids) > MAX_REFERENCES
                or any(not isinstance(v, str) or not v or len(v) > 128 for v in reference_ids)):
            raise ValueError('最多选择 5 篇已采集的参考笔记')
        reference_ids = list(dict.fromkeys(reference_ids))
        product = None
        if product_id:
            saved = self.product(product_id)['product']
            if saved['materials']:
                product = {key: saved[key] for key in ('id', 'title', 'audience', 'deliverables', 'materials')}
                product['has_materials'] = True
                topic, audience = topic or saved['title'], audience or saved['audience']
            else:
                # A historical "approved direction" is not stock or an uploaded deliverable.
                direction_id, product_id = direction_id or saved['id'], None
        direction = None
        if direction_id:
            if not isinstance(direction_id, str):
                raise ValueError('研究方向不正确')
            rows = self.db.rows('SELECT id,title,target_audience,problem FROM opportunities WHERE id=?', (direction_id,))
            if not rows:
                raise PublishError(404, '研究方向不存在')
            direction = rows[0]
            topic, audience = topic or direction['title'], audience or direction['target_audience']
            if not reference_ids:
                reference_ids = [r['id'] for r in self.db.rows('''SELECT n.id FROM opportunity_notes x
                    JOIN xhs_notes n ON n.id=x.note_id WHERE x.opportunity_id=? ORDER BY n.last_seen DESC,n.id LIMIT 5''', (direction_id,))]
        references = []
        for note_id in reference_ids:
            rows = self.db.rows('SELECT id,title,body,cover,author_name,last_seen FROM xhs_notes WHERE id=?', (note_id,))
            if not rows:
                raise PublishError(404, '参考笔记不存在，请先采集或重新选择')
            note = rows[0]
            note['body'] = note['body'][:5000]
            note['url'] = 'https://www.xiaohongshu.com/explore/' + quote(note['id'], safe='')
            references.append(note)
        if not topic and references:
            topic = references[0]['title']
        evidence = []
        if direction_id and references:
            ids = [n['id'] for n in references]
            evidence = self.db.rows('''SELECT kind,label,quote,note_id FROM opportunity_evidence
              WHERE opportunity_id=? AND note_id IN (''' + ','.join('?' for _ in ids) + ') ORDER BY id DESC LIMIT 20', [direction_id, *ids])
            evidence = [{**item, 'quote': item['quote'][:600]} for item in evidence]
        source = 'product' if product else 'direction' if direction_id else 'reference' if references or reference_text else 'topic'
        return {'topic': topic, 'audience': audience, 'direction_id': direction_id, 'product_id': product_id,
                'reference_text': reference_text, 'reference_note_ids': [n['id'] for n in references],
                'references': references, 'evidence': evidence, 'product': product, 'direction': direction, 'source': source}

    def context(self, body):
        context = self.input_context(body)
        return {'context': context, **self.products(), **self.drafts()}

    def drafts(self):
        rows = self.db.rows('''SELECT id,product_id,angle,version,updated_at,created_at,source,status,exported_at,
          COALESCE(json_extract(content,'$.titles[' || COALESCE(json_extract(content,'$.selected_title'),0) || ']'),'未命名笔记') title,
          json_extract(context,'$.topic') topic,json_extract(context,'$.direction_id') direction_id
          FROM studio_drafts ORDER BY updated_at DESC,id DESC LIMIT 200''')
        return {'drafts': rows}

    @staticmethod
    def _material_ids(context):
        product = context.get('product') or {}
        return {m['id'] for m in product.get('materials', []) if m.get('mime', '').startswith('image/')}

    def _current_material_ids(self, context, c):
        pid = context.get('product_id')
        return {r['id'] for r in c.execute("SELECT id FROM studio_materials WHERE product_id=? AND mime LIKE 'image/%'", (pid,))} if pid else set()

    def _live_context(self, context, c=None):
        """Keep provenance snapshots, but never treat a now-empty library card as inventory."""
        if not context.get('product'):
            return context
        sql = 'SELECT id FROM studio_materials WHERE product_id=? LIMIT 1'
        args = (context.get('product_id'),)
        exists = c.execute(sql, args).fetchone() if c is not None else self.db.rows(sql, args)
        return context if exists else {**context, 'product': None, 'missing_product_files': True}

    @staticmethod
    def _generated_ids(c, draft_id):
        if not c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='studio_images'").fetchone():
            return set()
        return {r['id'] for r in c.execute('SELECT id FROM studio_images WHERE draft_id=?', (draft_id,))}

    def _ai(self, prompt, payload):
        key = self.key()
        if not key:
            raise ValueError('请在设置中配置 APIMart 文字模型 Key')
        if not self.generation_lock.acquire(blocking=False):
            raise PublishError(409, '正在处理一项 AI 任务，请等待完成')
        try:
            cfg, usage = research.settings(self.db), {}
            client = self.client_factory(key, cfg, on_usage=lambda part: usage.update(part))
            return client.analyze(prompt, json.dumps(payload, ensure_ascii=False)), cfg, usage
        except research.nt.TrackingError as exc:
            raise ValueError(str(exc)) from None
        finally:
            self.generation_lock.release()

    @staticmethod
    def _payload(context):
        product = context.get('product') or {}
        materials = product.get('materials', [])
        return {**context, 'title': context['topic'], 'deliverables': product.get('deliverables', ''),
                'files': [m['name'] for m in materials if not m['mime'].startswith('image/')],
                'images': [{'id': m['id'], 'name': m['name']} for m in materials if m['mime'].startswith('image/')]}

    @staticmethod
    def _require_context(context):
        if not context['topic'] and not context['reference_text'] and not context['references']:
            raise ValueError('输入一个主题，或选择方向、参考笔记即可开始')

    @staticmethod
    def _unverified_claims(content, context):
        if context.get('product') and context['product'].get('has_materials'):
            return []
        fields = [('正文', content['body']), *[(f'标题{i+1}', t) for i, t in enumerate(content['titles'])],
                  *[(f'第{i+1}页', p['heading'] + '\n' + p['text']) for i, p in enumerate(content['pages'])]]
        pattern = r'已(?:经)?整理好|已(?:经)?(?:制作|准备)好|(?:免费|直接|点击即可)领取|私信.{0,12}(?:领取|获取|发你)|下单(?:后|即可)|已上架|购买(?:链接|入口)|这套资料(?:包含|提供)|我整理了.{0,24}(?:资料|课件|PPT)'
        return [{'severity': 'error', 'location': location, 'message': '未关联实际产品，却出现了资料现货或领取承诺',
                 'suggestion': '改成知识建议，或关联实际交付文件后核对商品表述'}
                for location, value in fields if re.search(pattern, value, flags=re.I)]

    def topics(self, body):
        context = self.input_context(body)
        self._require_context(context)
        raw, _, usage = self._ai(studio_prompts.TOPICS, self._payload(context))
        values = raw.get('topics') if isinstance(raw, dict) else None
        if not isinstance(values, list):
            raise ValueError('AI 没有返回有效选题，请重试')
        topics = []
        for item in values[:8]:
            if not isinstance(item, dict):
                continue
            title = text(item, 'title', 100, True)
            kind = text(item, 'kind', 40) or '干货分享'
            if not context['product'] and kind == '产品展示':
                kind = '场景方案'
            cover_title = text(item, 'cover_title', 100) or title
            if self._unverified_claims({'body': '', 'titles': [title, cover_title], 'pages': []}, context):
                continue
            if title not in {t['title'] for t in topics}:
                topics.append({'id': secrets.token_hex(8), 'title': title, 'kind': kind,
                               'reason': text(item, 'reason', 600), 'cover_title': cover_title})
        if not topics:
            raise ValueError('AI 选题为空，请重试')
        return {'topics': topics[:3], 'context': context, 'usage': usage}

    def draft(self, did):
        try:
            did = int(did)
        except (ValueError, TypeError):
            raise ValueError('图文 ID 不正确') from None
        rows = self.db.rows('SELECT * FROM studio_drafts WHERE id=?', (did,))
        if not rows:
            raise PublishError(404, '图文不存在')
        draft = rows[0]
        for field in ('content', 'usage', 'context', 'review'):
            draft[field] = json.loads(draft[field])
        if not draft['context']:
            try:
                draft['context'] = self.input_context({'product_id': draft['product_id']}) if draft['product_id'] else self.input_context({})
            except (ValueError, PublishError):
                draft['context'] = self.input_context({})
            draft['context']['legacy'] = True
        return {'draft': draft}

    def generate(self, body):
        context = self.input_context(body)
        self._require_context(context)
        angle = text(body, 'angle', 80) or '知识分享'
        if body.get('palette', 'rose') not in ('rose', 'sage', 'sand'):
            raise ValueError('请选择有效的图片配色')
        selected = body.get('selected_topic')
        if isinstance(selected, str):
            selected = {'title': selected}
        if selected is not None:
            if not isinstance(selected, dict):
                raise ValueError('请选择有效选题')
            selected = {key: text(selected, key, 600 if key == 'reason' else 100) for key in ('id', 'title', 'kind', 'reason', 'cover_title')}
            if not selected['title']:
                raise ValueError('选题标题不能为空')
            angle = selected['kind'] or angle
        context['selected_topic'] = selected
        raw, cfg, usage = self._ai(PROMPT, {**self._payload(context), 'angle': angle})
        if isinstance(raw, dict):
            raw['palette'] = body.get('palette', 'rose')
        content = clean_content(raw, self._material_ids(context))
        if self._unverified_claims(content, context):
            raise ValueError('AI 写入了未核实的现货或领取承诺，结果未保存；请调整选题后重试')
        at = stamp()
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            clean_content(content, self._current_material_ids(context, c))
            if self._unverified_claims(content, self._live_context(context, c)):
                raise PublishError(409, '生成期间产品文件已移除，结果未保存，请补充文件或改写为知识笔记')
            did = c.execute('''INSERT INTO studio_drafts(product_id,content,angle,model,usage,created_at,updated_at,context,source)
              VALUES (?,?,?,?,?,?,?,?,?)''', (context['product_id'],json.dumps(content,ensure_ascii=False),angle,cfg['model'],
              json.dumps(usage),at,at,json.dumps(context,ensure_ascii=False),context['source'])).lastrowid
        return self.draft(did)

    def save_draft(self, body):
        draft = self.draft(body.get('id'))['draft']
        version = expected_version(body)
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            # Legacy drafts keep their original product relation even if the old card had no files.
            pid_context = {**draft['context'], 'product_id': draft['product_id']}
            content = clean_content(body.get('content', {}), self._current_material_ids(pid_context, c), self._generated_ids(c, draft['id']))
            reconcile_images(content, draft['content'])
            changed = c.execute("UPDATE studio_drafts SET content=?,context=?,updated_at=?,version=version+1,review='{}',status='draft',exported_at=NULL WHERE id=? AND version=?",
                (json.dumps(content,ensure_ascii=False),json.dumps(draft['context'],ensure_ascii=False),stamp(),draft['id'],version)).rowcount
            if not changed:
                raise PublishError(409, '图文已在其他页面修改，请刷新后保存')
        return self.draft(draft['id'])

    def revise(self, body):
        draft = self.draft(body.get('id'))['draft']
        version = expected_version(body)
        if draft['version'] != version:
            raise PublishError(409, '图文已更新，请刷新后再修改')
        instruction = text(body, 'instruction', 2400, True)
        with self.db.connect() as c:
            context = {**draft['context'], 'product_id': draft['product_id']}
            content = clean_content(body.get('content', draft['content']), self._current_material_ids(context, c), self._generated_ids(c, draft['id']))
            reconcile_images(content, draft['content'])
        raw, cfg, usage = self._ai(studio_prompts.REVISE, {**self._payload(self._live_context(draft['context'])), 'instruction': instruction, 'current_content': content})
        if isinstance(raw, dict):
            raw['palette'] = content.get('palette', 'rose')
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            updated = clean_content(raw, self._current_material_ids(context, c), self._generated_ids(c, draft['id']))
            reconcile_images(updated, content, preserve_missing=True)
            if self._unverified_claims(updated, self._live_context(draft['context'], c)):
                raise ValueError('AI 修改包含未核实的现货或领取承诺，原稿已保留')
            changed = c.execute("""UPDATE studio_drafts SET content=?,context=?,model=?,usage=?,updated_at=?,version=version+1,
              review='{}',status='draft',exported_at=NULL WHERE id=? AND version=?""",
              (json.dumps(updated,ensure_ascii=False),json.dumps(draft['context'],ensure_ascii=False),cfg['model'],json.dumps(usage),stamp(),draft['id'],version)).rowcount
            if not changed:
                raise PublishError(409, '生成期间图文已被修改，原修改已保留，请刷新后重试')
        return self.draft(draft['id'])

    def review(self, body):
        draft = self.draft(body.get('id'))['draft']
        version = expected_version(body)
        if draft['version'] != version:
            raise PublishError(409, '图文已更新，请刷新后再检查')
        raw, cfg, usage = self._ai(studio_prompts.REVIEW, {**self._payload(self._live_context(draft['context'])), 'current_content': draft['content']})
        if not isinstance(raw, dict) or not isinstance(raw.get('issues'), list):
            raise ValueError('AI 检查结果不完整，请重试')
        issues = self._unverified_claims(draft['content'], self._live_context(draft['context']))
        for item in raw['issues'][:12]:
            if not isinstance(item, dict):
                raise ValueError('AI 检查格式不正确')
            severity = item.get('severity', 'warning')
            if severity not in ('error', 'warning', 'info'):
                severity = 'warning'
            issues.append({'severity': severity, 'location': text(item, 'location', 100),
                           'message': text(item, 'message', 1000, True), 'suggestion': text(item, 'suggestion', 1200)})
        result = {'summary': text(raw, 'summary', 1000, True), 'issues': issues,
                  'status': 'needs_changes' if any(i['severity'] != 'info' for i in issues) else 'ready',
                  'checked_at': stamp(), 'content_version': version, 'model': cfg['model'], 'usage': usage,
                  'content_hash': hashlib.sha256(json.dumps(draft['content'],ensure_ascii=False,sort_keys=True).encode()).hexdigest(),
                  'scope': '仅文字和配图脚本检查，不包含图片 OCR、事实核验完成或平台审核'}
        changed = self.db.execute('UPDATE studio_drafts SET review=?,version=version+1,updated_at=? WHERE id=? AND version=?',
                                 (json.dumps(result,ensure_ascii=False),stamp(),draft['id'],version))
        if not changed:
            raise PublishError(409, '检查期间图文已改变，此检查未写入，请刷新后重试')
        return {'review': result, **self.draft(draft['id'])}

    def export(self, body):
        draft = self.draft(body.get('draft_id'))['draft']
        if expected_version(body) != draft['version']:
            raise PublishError(409, '图文已更新，请重新保存后导出')
        confirmations = body.get('confirmations')
        if not isinstance(confirmations, dict) or confirmations.get('facts') is not True or confirmations.get('consistency') is not True:
            raise ValueError('请确认事实表述和图文一致性后再导出')
        if self._unverified_claims(draft['content'], self._live_context(draft['context'])):
            raise ValueError('正文包含未核实的现货或领取承诺，请先修改或关联实际产品')
        images = body.get('images')
        if not isinstance(images, list) or len(images) != len(draft['content']['pages']):
            raise ValueError('图片未渲染完成，请稍后重试')
        blobs = []
        for item in images:
            if not isinstance(item, dict):
                raise ValueError('图片格式不正确')
            data = decode_data(item.get('data'))
            validate_file('page.png', data)
            blobs.append(data)
        if sum(len(b) for b in blobs) > 24 * 1024 * 1024:
            raise ValueError('图文包图片合计不能超过 24 MB')
        content = draft['content']
        title = content['titles'][content.get('selected_title', 0)]
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('标题正文.txt', title + '\n\n' + content['body'] + '\n\n' + ' '.join('#' + t.lstrip('#') for t in content['tags']))
            z.writestr('使用说明.txt', '图片已按顺序编号。请核对图文与实际交付物一致后，在小V猫或你使用的发布工具中导入。\n此图文包不代表已发布，也不会自动连接账号。\n')
            for index, data in enumerate(blobs):
                z.writestr(f'{index+1:02d}.png', data)
        # CAS after packing prevents reporting an older export as the current draft.
        at = stamp()
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            if self._unverified_claims(draft['content'], self._live_context(draft['context'], c)):
                raise PublishError(409, '关联产品文件已改变，请核对事实后重新导出')
            changed = c.execute("UPDATE studio_drafts SET status='exported',exported_at=?,updated_at=?,version=version+1 WHERE id=? AND version=?",
                                (at,at,draft['id'],draft['version'])).rowcount
            if not changed:
                raise PublishError(409, '导出期间图文已改变，请刷新后重新导出')
        return 200, output.getvalue(), [('Content-Type', 'application/zip'), ('Content-Disposition', 'attachment; filename="content-pack.zip"')]


def route(app, user, method, path, params, body):
    store = app.studio
    if method == 'GET':
        if path == '/api/studio/context':
            return 200, store.context(params), []
        if path == '/api/studio/drafts':
            return 200, store.drafts(), []
        if path == '/api/studio/products':
            return 200, store.products(), []
        if path == '/api/studio/product':
            return 200, store.product(params.get('id')), []
        if path == '/api/studio/draft':
            return 200, store.draft(params.get('id')), []
        if path.startswith('/api/studio/materials/'):
            return store.material(path.rsplit('/', 1)[-1])
    if method == 'POST':
        handlers = {'/api/studio/product-save': store.save_product, '/api/studio/material-upload': store.upload,
                    '/api/studio/material-remove': store.remove_material, '/api/studio/generate': store.generate,
                    '/api/studio/draft-save': store.save_draft, '/api/studio/product-import': store.import_product,
                    '/api/studio/topics': store.topics, '/api/studio/revise': store.revise, '/api/studio/review': store.review}
        if path in handlers:
            return 200, handlers[path](body), []
        if path == '/api/studio/export':
            _, data, _ = store.export(body)
            return 200, {'filename': 'content-pack.zip', 'data': base64.b64encode(data).decode('ascii'), **store.draft(body.get('draft_id'))}, []
    raise PublishError(404, '未找到产品内容接口')
