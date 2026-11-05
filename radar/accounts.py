"""Shared creator records. Saving a profile never contacts the external platform."""
import re
import sqlite3
from urllib.parse import urlsplit

from .timeutil import stamp
from . import security


class ProfileConflict(ValueError):
    pass


class ProfileMissing(ValueError):
    pass


FIELDS = {
    'name': ('账号名称', 80), 'platform_id': ('小红书号', 64),
    'profile_url': ('主页链接', 4096), 'niche': ('内容赛道', 100),
    'shop_name': ('店铺名称', 120), 'audience': ('目标人群', 500),
    'content_style': ('内容风格', 1000), 'writing_prompt': ('专属提示词', 20000),
    'notes': ('备注', 3000),
}
SELECT = '''SELECT p.*,a.name account_name,
            EXISTS(SELECT 1 FROM publish_credentials pc WHERE pc.account_id=p.id) publish_enabled,
            (SELECT COUNT(*) FROM publish_notes n WHERE n.account_id=p.id AND n.status='pending') pending_notes
            FROM creator_profiles p
            LEFT JOIN creator_profiles a ON a.id=p.account_id AND a.kind='owned' '''


def homepage(value):
    if not value:
        return ''
    try:
        url = urlsplit(value)
        match = re.fullmatch(r'/user/profile/([a-fA-F0-9]{24})/?', url.path)
        valid = (url.scheme in ('http', 'https') and
                 url.hostname in ('xiaohongshu.com', 'www.xiaohongshu.com') and
                 url.username is None and url.password is None and
                 url.port in (None, 443) and match)
    except ValueError:
        valid = False
    if not valid:
        raise ValueError('请填写小红书完整主页链接，例如 https://www.xiaohongshu.com/user/profile/24位ID；短链请先在浏览器打开后复制主页地址')
    # The stable profile identity is sufficient; never store share authentication parameters.
    return 'https://www.xiaohongshu.com/user/profile/' + match.group(1).lower()


def records(db, kind):
    return db.rows(SELECT + 'WHERE p.kind=? ORDER BY p.is_focus DESC,p.updated_at DESC,p.id DESC', (kind,))


def positive_id(value, label='记录'):
    if type(value) is not int or value <= 0:
        raise ValueError(label + ' ID 格式不正确')
    return value


def save(db, kind, body):
    values = {}
    for field, (label, maximum) in FIELDS.items():
        value = body.get(field, '')
        if not isinstance(value, str) or len(value) > maximum or '\x00' in value:
            raise ValueError(f'{label}最多{maximum}字，且不能包含空字符')
        values[field] = value.strip()
    if not values['name']:
        raise ValueError('请填写账号名称')
    if values['platform_id'] and not re.fullmatch(r'[\w.-]{1,64}', values['platform_id']):
        raise ValueError('小红书号请填写账号号码，不要填写昵称、链接或空格')
    values['profile_url'] = homepage(values['profile_url'])
    status = body.get('status', 'active')
    if status not in ('active', 'paused'):
        raise ValueError('请选择有效的账号状态')
    focus = body.get('is_focus', False)
    if type(focus) is not bool:
        raise ValueError('重点关注标记格式错误')
    account_id = body.get('account_id')
    if account_id is not None:
        positive_id(account_id, '关联账号')
    if kind == 'owned':
        if account_id is not None:
            raise ValueError('自己的账号不能再关联另一个账号')
        focus = False
    else:
        # These settings belong to our own accounts, not competitors.
        for field in ('audience', 'content_style', 'writing_prompt'):
            values[field] = ''
    record_id = body.get('id')
    if record_id is not None:
        positive_id(record_id)
        positive_id(body.get('expected_version'), '记录版本')
    at = stamp()
    password = body.get('publish_password', '')
    if not isinstance(password, str):
        raise ValueError('手机发布页密码格式错误')
    hashed = security.password_hash(password, minimum=6) if password and kind == 'owned' else None
    try:
        with db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            if kind == 'owned' and c.execute(
                    "SELECT id FROM creator_profiles WHERE kind='owned' AND name=? COLLATE NOCASE AND id<>?",
                    (values['name'], record_id or 0)).fetchone():
                raise ProfileConflict('账号名称已存在，请换个名称，方便手机分别登录')
            if account_id is not None and not c.execute(
                    "SELECT id FROM creator_profiles WHERE id=? AND kind='owned'", (account_id,)).fetchone():
                raise ValueError('关联的自有账号已不存在，请重新选择')
            fields = [*FIELDS, 'status', 'is_focus', 'account_id', 'updated_at']
            data = [*values.values(), status, int(focus), account_id, at]
            if record_id is None:
                columns = ['kind', *fields, 'created_at']
                params = [kind, *data, at]
                record_id = c.execute(
                    f"INSERT INTO creator_profiles ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)})",
                    params).lastrowid
            else:
                current = c.execute('SELECT version FROM creator_profiles WHERE id=? AND kind=?', (record_id, kind)).fetchone()
                if not current:
                    raise ProfileMissing('记录已被删除，请刷新列表')
                if current['version'] != body['expected_version']:
                    raise ProfileConflict('其他成员已更新这条记录，请关闭窗口并刷新后再编辑')
                c.execute(f"UPDATE creator_profiles SET {','.join(f'{field}=?' for field in fields)},version=version+1 WHERE id=? AND kind=?",
                          [*data, record_id, kind])
            if hashed:
                c.execute('INSERT OR REPLACE INTO publish_credentials VALUES (?,?)', (record_id, hashed))
            if kind == 'owned':
                # Credential changes, pauses and renames revoke existing phone sessions.
                c.execute('DELETE FROM publish_sessions WHERE account_id=?', (record_id,))
            c.execute('INSERT INTO logs(time,level,source,message) VALUES (?,?,?,?)',
                      (at, 'info', 'workspace', '已保存博主资料' if kind == 'competitor' else '已保存自有账号资料'))
            result = dict(c.execute(SELECT + 'WHERE p.id=?', (record_id,)).fetchone())
        return result
    except sqlite3.IntegrityError as e:
        if 'UNIQUE constraint failed' in str(e):
            raise ProfileConflict('这个小红书号或主页已在当前列表中，请编辑已有记录') from None
        raise


def delete(db, kind, body):
    record_id = positive_id(body.get('id'))
    version = positive_id(body.get('expected_version'), '记录版本')
    if body.get('confirm') is not True:
        raise ValueError('请先确认删除这条账号资料')
    with db.connect() as c:
        c.execute('BEGIN IMMEDIATE')
        row = c.execute('SELECT version FROM creator_profiles WHERE id=? AND kind=?', (record_id, kind)).fetchone()
        if not row:
            raise ProfileMissing('记录已被删除，请刷新列表')
        if row['version'] != version:
            raise ProfileConflict('记录已被其他成员更新，请刷新后再确认删除')
        # Version linked records as well, so an old open form cannot silently restore a deleted association.
        c.execute('UPDATE creator_profiles SET account_id=NULL,version=version+1,updated_at=? WHERE account_id=?', (stamp(), record_id))
        c.execute('DELETE FROM creator_profiles WHERE id=? AND kind=?', (record_id, kind))
        c.execute('INSERT INTO logs(time,level,source,message) VALUES (?,?,?,?)',
                  (stamp(), 'info', 'workspace', '已删除博主资料' if kind == 'competitor' else '已删除自有账号资料'))
