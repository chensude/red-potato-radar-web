"""Account-scoped phone publishing queue. No requests are sent to Xiaohongshu."""
import base64
import binascii
import hmac
import json
import re
import secrets
from datetime import timedelta
from http.cookies import SimpleCookie

from . import security
from .timeutil import now, stamp

MAX_IMAGE = 8 * 1024 * 1024
COOKIE = 'radar_publish_session'
FEEDBACK_METRICS = ('views', 'likes', 'collects', 'comments', 'inquiries', 'orders')


def decode_feedback(value):
    data = json.loads(value) if isinstance(value, str) else value
    data = data if isinstance(data, dict) else {}
    return {**{key: data.get(key) for key in FEEDBACK_METRICS}, 'note': data.get('note', '')}


def validate_feedback(value):
    if not isinstance(value, dict) or set(value) - {*FEEDBACK_METRICS, 'note'}:
        raise ValueError('反馈格式不正确')
    feedback = {}
    for key in FEEDBACK_METRICS:
        number = value.get(key)
        if number is not None and (type(number) is not int or not 0 <= number <= 1_000_000_000):
            raise ValueError('反馈数据请填写 0～10 亿的整数，未知请留空')
        feedback[key] = number
    feedback['note'] = text(value, 'note', 2000)
    return feedback


class PublishError(ValueError):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def positive(value):
    if type(value) is not int or value < 1:
        raise ValueError('请选择有效的笔记或账号')
    return value


def text(body, field, maximum, required=False):
    value = body.get(field, '')
    if not isinstance(value, str) or len(value) > maximum or '\x00' in value:
        raise ValueError(f'内容格式不正确，{field}最多{maximum}字')
    value = value.strip()
    if required and not value:
        raise ValueError('请填写笔记标题')
    return value


def rows(db, account_id=None, mobile=False):
    condition = 'WHERE n.account_id=?' if account_id is not None else ''
    notes = db.rows('''SELECT n.*,p.name account_name,p.status account_status,o.title opportunity_title,
        EXISTS(SELECT 1 FROM publish_credentials pc WHERE pc.account_id=n.account_id) publish_enabled
        FROM publish_notes n LEFT JOIN creator_profiles p ON p.id=n.account_id
        LEFT JOIN opportunities o ON o.id=n.opportunity_id ''' + condition +
        ' ORDER BY n.created_at DESC,n.id DESC', (account_id,) if account_id is not None else ())
    # Never load image blobs when listing or viewing note metadata.
    images = db.rows('''SELECT i.id,i.note_id FROM publish_images i JOIN publish_notes n ON n.id=i.note_id ''' +
                     ('WHERE n.account_id=? ' if account_id is not None else '') +
                     'ORDER BY i.position,i.id', (account_id,) if account_id is not None else ())
    grouped = {}
    prefix = '/api/publish/images/' if mobile else '/api/note-images/'
    for image in images:
        grouped.setdefault(image['note_id'], []).append({'id': image['id'], 'url': prefix + image['id']})
    for note in notes:
        note['images'] = grouped.get(note['id'], [])
        note['feedback'] = decode_feedback(note['feedback'])
    return notes


def save(db, body, user_id):
    title = text(body, 'title', 200, True)
    content = text(body, 'body', 20000)
    comment = text(body, 'comment', 5000)
    copy_text = text(body, 'copy_text', 20000) if 'copy_text' in body else None
    opportunity_id = body.get('opportunity_id')
    if opportunity_id is not None and (not isinstance(opportunity_id, str) or not re.fullmatch(r'[a-f0-9]{24}', opportunity_id)):
        raise ValueError('请选择有效的产品方向')
    account = positive(body.get('account_id'))
    note_id = body.get('id')
    if note_id is not None:
        positive(note_id)
        positive(body.get('expected_version'))
    images = body.get('images', [])
    if (not isinstance(images, list) or len(images) > 18 or
            any(not isinstance(i, str) or not re.fullmatch(r'[a-f0-9]{32}', i) for i in images) or len(set(images)) != len(images)):
        raise ValueError('每篇笔记最多18张图片，请重新选择')
    at = stamp()
    with db.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        target = c.execute("SELECT id FROM creator_profiles WHERE id=? AND kind='owned' AND status='active'", (account,)).fetchone()
        if not target:
            raise ValueError('发布账号已删除或暂停，请选择运营中的账号')
        if opportunity_id is not None and not c.execute('SELECT id FROM opportunities WHERE id=?', (opportunity_id,)).fetchone():
            raise ValueError('产品方向已删除，请重新选择')
        if note_id is not None:
            old = c.execute('SELECT * FROM publish_notes WHERE id=?', (note_id,)).fetchone()
            if not old:
                raise PublishError(404, '笔记已删除，请刷新列表')
            if old['version'] != body['expected_version']:
                raise PublishError(409, '笔记已在其他页面更新，请刷新后再编辑')
            if old['status'] == 'published':
                raise PublishError(409, '已发布的笔记请先恢复待发布，再编辑')
            if 'opportunity_id' not in body:
                opportunity_id = old['opportunity_id']
        for image in images:
            row = c.execute('SELECT note_id,uploaded_by FROM publish_images WHERE id=?', (image,)).fetchone()
            if not row or (row['note_id'] is not None and row['note_id'] != note_id) or (row['note_id'] is None and row['uploaded_by'] != user_id):
                raise ValueError('部分图片已失效或属于其他笔记，请重新上传')
        if note_id is None:
            note_id = c.execute('''INSERT INTO publish_notes(account_id,title,body,comment,copy_text,opportunity_id,created_at,updated_at)
                VALUES (?,?,?,?,?,?,?,?)''', (account, title, content, comment, copy_text or '', opportunity_id, at, at)).lastrowid
        else:
            c.execute('''UPDATE publish_notes SET account_id=?,title=?,body=?,comment=?,copy_text=?,opportunity_id=?,updated_at=?,version=version+1
                WHERE id=?''', (account, title, content, comment, old['copy_text'] if copy_text is None else copy_text, opportunity_id, at, note_id))
        if images:
            c.execute('DELETE FROM publish_images WHERE note_id=? AND id NOT IN (' + ','.join('?' for _ in images) + ')', [note_id, *images])
        else:
            c.execute('DELETE FROM publish_images WHERE note_id=?', (note_id,))
        for index, image in enumerate(images):
            c.execute('UPDATE publish_images SET note_id=?,position=? WHERE id=?', (note_id, index, image))
    return next(n for n in rows(db) if n['id'] == note_id)


def transition(db, body, account_id=None):
    note_id = positive(body.get('id'))
    positive(body.get('expected_version'))
    state = body.get('status')
    if state not in ('pending', 'published') or (account_id is not None and state != 'published'):
        raise ValueError('请选择有效的发布状态')
    if body.get('confirm') is not True:
        raise ValueError('请先确认已在小红书完成发布')
    with db.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute('SELECT * FROM publish_notes WHERE id=?', (note_id,)).fetchone()
        if not row or (account_id is not None and row['account_id'] != account_id):
            raise PublishError(404, '笔记不存在')
        if row['version'] != body['expected_version']:
            raise PublishError(409, '笔记已更新，请刷新后重试')
        c.execute('UPDATE publish_notes SET status=?,published_at=?,updated_at=?,version=version+1 WHERE id=?',
                  (state, stamp() if state == 'published' else None, stamp(), note_id))
    return next(note for note in rows(db, account_id) if note['id'] == note_id)


def save_feedback(db, body, account_id=None):
    note_id, version = positive(body.get('id')), positive(body.get('expected_version'))
    published_url = text(body, 'published_url', 4096)
    if published_url:
        # Validate only: saving manually reported feedback must not fetch arbitrary URLs.
        from .opportunities import checked_note_url
        _, published_url, _ = checked_note_url(published_url)
    feedback = validate_feedback(body.get('feedback'))
    at = stamp()
    with db.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute('''SELECT n.*,p.kind account_kind FROM publish_notes n
            LEFT JOIN creator_profiles p ON p.id=n.account_id WHERE n.id=?''', (note_id,)).fetchone()
        if not row or (account_id is not None and row['account_id'] != account_id):
            raise PublishError(404, '笔记不存在')
        if row['version'] != version:
            raise PublishError(409, '笔记已更新，请刷新后再记录反馈')
        if row['status'] != 'published':
            raise PublishError(409, '请先确认这篇笔记已发布，再记录反馈')
        if row['account_kind'] != 'owned':
            raise ValueError('发布账号已删除，请先恢复待发布并选择自己的账号')
        c.execute('''UPDATE publish_notes SET published_url=?,feedback=?,feedback_at=?,updated_at=?,version=version+1
            WHERE id=? AND version=?''', (published_url, json.dumps(feedback, ensure_ascii=False), at, at, note_id, version))
    return next(note for note in rows(db, account_id) if note['id'] == note_id)


def upload(db, body, user_id):
    value = body.get('data')
    if not isinstance(value, str) or len(value) > 4 * ((MAX_IMAGE + 2) // 3):
        raise ValueError('单张图片不能超过8MB')
    try:
        raw = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError('图片数据格式不正确') from None
    if not raw or len(raw) > MAX_IMAGE:
        raise ValueError('单张图片不能超过8MB')
    mime = ('image/png' if raw.startswith(b'\x89PNG\r\n\x1a\n') and len(raw) >= 24 else
            'image/jpeg' if raw.startswith(b'\xff\xd8\xff') and raw.endswith(b'\xff\xd9') else
            'image/webp' if len(raw) >= 20 and raw.startswith(b'RIFF') and raw[8:12] == b'WEBP' else None)
    if not mime:
        raise ValueError('请上传 JPG、PNG 或 WebP 图片')
    image_id = secrets.token_hex(16)
    with db.connect() as c:
        c.execute('DELETE FROM publish_images WHERE note_id IS NULL AND created_at<?', (stamp(now() - timedelta(days=1)),))
        c.execute('INSERT INTO publish_images(id,uploaded_by,mime,data,created_at) VALUES (?,?,?,?,?)',
                  (image_id, user_id, mime, raw, stamp()))
    return {'id': image_id, 'url': '/api/note-images/' + image_id}


def image_response(db, image_id, query, account_id=None):
    if not re.fullmatch(r'[a-f0-9]{32}', image_id):
        raise PublishError(404, '图片不存在')
    with db.connect() as c:
        row = c.execute('''SELECT i.data,i.mime FROM publish_images i LEFT JOIN publish_notes n ON n.id=i.note_id
            WHERE i.id=?''' + (' AND n.account_id=?' if account_id is not None else ''),
                        (image_id, account_id) if account_id is not None else (image_id,)).fetchone()
    if not row:
        raise PublishError(404, '图片不存在')
    ext = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'}[row['mime']]
    headers = [('Content-Type', row['mime'])]
    if query.get('download') == '1':
        headers.append(('Content-Disposition', f'attachment; filename="note-{image_id[:8]}.{ext}"'))
    raw=db.blob_store.get(row['data']) if getattr(db,'blob_store',None) else row['data']
    return 200, raw, headers


def cookie(app, token='', clear=False):
    return ('Set-Cookie', f'{COOKIE}={token}; Path=/api/publish; HttpOnly; SameSite=Strict; Max-Age={0 if clear else 604800}' +
            ('; Secure' if app.secure_cookie else ''))


def phone_session(db, env):
    jar = SimpleCookie()
    try:
        jar.load(env.get('HTTP_COOKIE', ''))
    except Exception:
        pass
    token = jar[COOKIE].value if COOKIE in jar else ''
    found = db.rows('''SELECT s.account_id,s.csrf,p.name FROM publish_sessions s
        JOIN creator_profiles p ON p.id=s.account_id
        JOIN publish_credentials pc ON pc.account_id=p.id
        WHERE s.token_hash=? AND s.expires_at>? AND p.kind='owned' AND p.status='active' ''', (security.digest(token), stamp()))
    if not found:
        raise PublishError(401, '请登录这个手机对应的发布账号')
    return found[0], token


def phone(app, env, method, path, query, body):
    db = app.db
    if path == '/api/publish/login' and method == 'POST':
        app.rate_limit(env)
        name, password = body.get('name'), body.get('password')
        if not isinstance(name, str) or len(name) > 80 or not isinstance(password, str) or len(password) > 256:
            raise ValueError('账号或密码格式不正确')
        accounts = db.rows('''SELECT p.id,pc.password_hash FROM creator_profiles p JOIN publish_credentials pc ON pc.account_id=p.id
            WHERE p.name=? COLLATE NOCASE AND p.kind='owned' AND p.status='active' ''', (name.strip(),))
        encoded = accounts[0]['password_hash'] if len(accounts) == 1 else 'pbkdf2_sha256$600000$' + '00'*16 + '$' + '00'*32
        if not security.verify(password, encoded) or len(accounts) != 1:
            raise PublishError(401, '账号名称或发布页密码不正确，或账号已暂停')
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
        with db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            current = c.execute('''SELECT pc.password_hash FROM publish_credentials pc JOIN creator_profiles p ON p.id=pc.account_id
                WHERE p.id=? AND p.name=? COLLATE NOCASE AND p.status='active' ''', (accounts[0]['id'], name.strip())).fetchone()
            if not current or current['password_hash'] != encoded:
                raise PublishError(401, '账号设置已更新，请重新登录')
            c.execute('DELETE FROM publish_sessions WHERE expires_at<?', (stamp(),))
            c.execute('INSERT INTO publish_sessions VALUES (?,?,?,?)',
                      (security.digest(token), accounts[0]['id'], csrf, stamp(now() + timedelta(days=7))))
        return 200, {'csrf': csrf}, [cookie(app, token)]
    user, token = phone_session(db, env)
    if method == 'POST' and not hmac.compare_digest(env.get('HTTP_X_CSRF_TOKEN', ''), user['csrf']):
        raise PublishError(403, '页面验证失效，请刷新后重试')
    if method == 'GET' and path == '/api/publish/me':
        return 200, user, []
    if method == 'POST' and path == '/api/publish/logout':
        db.execute('DELETE FROM publish_sessions WHERE token_hash=?', (security.digest(token),))
        return 200, {'message': '已退出'}, [cookie(app, clear=True)]
    if method == 'GET' and path == '/api/publish/notes':
        return 200, {'notes': rows(db, user['account_id'], mobile=True)}, []
    if method == 'POST' and path == '/api/publish/complete':
        transition(db, body, user['account_id'])
        return 200, {'message': '已标记发布'}, []
    if method == 'GET' and path.startswith('/api/publish/images/'):
        return image_response(db, path.rsplit('/', 1)[-1], query, user['account_id'])
    raise PublishError(404, '未找到接口')


def desktop(app, user, method, path, query, body):
    db = app.db
    if method == 'GET' and path == '/api/notes':
        return 200, {'notes': rows(db)}, []
    if method == 'GET' and path.startswith('/api/note-images/'):
        return image_response(db, path.rsplit('/', 1)[-1], query)
    if method == 'POST' and path == '/api/note-image-upload':
        return 201, {'image': upload(db, body, user['id'])}, []
    if method == 'POST' and path == '/api/note-save':
        return 200, {'note': save(db, body, user['id'])}, []
    if method == 'POST' and path == '/api/note-state':
        return 200, {'note': transition(db, body), 'message': '发布状态已更新'}, []
    if method == 'POST' and path == '/api/note-feedback':
        return 200, {'note': save_feedback(db, body), 'message': '手动反馈已保存'}, []
    if method == 'POST' and path == '/api/note-delete':
        note_id = positive(body.get('id'))
        positive(body.get('expected_version'))
        if body.get('confirm') is not True:
            raise ValueError('请先确认删除笔记')
        with db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row = c.execute('SELECT version FROM publish_notes WHERE id=?', (note_id,)).fetchone()
            if not row:
                raise PublishError(404, '笔记已删除')
            if row['version'] != body['expected_version']:
                raise PublishError(409, '笔记已更新，请刷新后再删除')
            c.execute('DELETE FROM publish_notes WHERE id=?', (note_id,))
        return 200, {'message': '笔记已删除'}, []
    raise PublishError(404, '未找到接口')
