import io
import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

from radar import security
from radar.database import Database
from radar.timeutil import stamp
from radar.web import Application
from radar.worker import Worker


class CreatorLibraryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.db = Database(self.root / 'monitor.db')
        for name, role in [('admin', 'admin'), ('reader', 'viewer')]:
            self.db.execute('INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)', (name, 'unused', role, stamp()))
        users = self.db.rows('SELECT id FROM users ORDER BY id')
        self.token, self.csrf = security.create_session(self.db, users[0]['id'])
        self.reader, self.reader_csrf = security.create_session(self.db, users[1]['id'])
        self.app = Application(self.db, Worker(self.db, self.root), self.root, self.root)

    def tearDown(self):
        self.temp.cleanup()

    def request(self, path, body=None, token=None, csrf=None, origin=None):
        raw = json.dumps(body or {}).encode()
        env = {'REQUEST_METHOD': 'POST' if body is not None else 'GET', 'PATH_INFO': '/api/' + path,
               'QUERY_STRING': '', 'CONTENT_TYPE': 'application/json', 'CONTENT_LENGTH': str(len(raw)),
               'wsgi.input': io.BytesIO(raw), 'HTTP_HOST': 'localhost:8765', 'wsgi.url_scheme': 'http',
               'HTTP_COOKIE': 'radar_session=' + (self.token if token is None else token),
               'HTTP_X_CSRF_TOKEN': self.csrf if csrf is None else csrf}
        if origin:
            env['HTTP_ORIGIN'] = origin
        result = {}
        def start(status, headers):
            result['status'] = int(status.split()[0])
        result['body'] = json.loads(b''.join(self.app(env, start)))
        return result

    def create(self, kind='accounts', **extra):
        result = self.request(kind + '-save', {'name': '测试账号', **extra})
        self.assertEqual(result['status'], 201, result)
        return result['body']['profile']

    @staticmethod
    def edit(profile, **changes):
        return {**profile, 'is_focus': bool(profile['is_focus']), 'expected_version': profile['version'], **changes}

    def test_create_edit_and_reopen_preserves_all_settings_and_product_history(self):
        self.db.add_pending('a' * 24)
        self.db.save_sample('a' * 24, {'title': '已有商品', 'sold': 42, 'price': 8}, stamp(), 'test')
        before = self.db.rows('SELECT * FROM snapshots')
        own = self.create(platform_id='my_xhs', niche='英语资料', audience='家长', content_style='自然口语', writing_prompt='保持原创\n按账号人群写作')
        result = self.request('accounts-save', self.edit(own, name='改名后的账号', writing_prompt='第二版提示词'))
        self.assertEqual(result['status'], 200)
        self.assertEqual(result['body']['profile']['version'], 2)
        reopened = Database(self.db.path)
        reopened.migrate()
        row = reopened.rows('SELECT * FROM creator_profiles')[0]
        self.assertEqual((row['name'], row['writing_prompt'], row['audience']), ('改名后的账号', '第二版提示词', '家长'))
        self.assertEqual(before, reopened.rows('SELECT * FROM snapshots'))

    def test_canonical_urls_remove_private_share_parameters_and_detect_duplicates(self):
        url = 'http://xiaohongshu.com/user/profile/' + 'A' * 24 + '/?xsec_token=private-test&source=share#fragment'
        first = self.create('bloggers', profile_url=url)
        canonical = 'https://www.xiaohongshu.com/user/profile/' + 'a' * 24
        self.assertEqual(first['profile_url'], canonical)
        self.assertNotIn('private-test', json.dumps(self.db.rows('SELECT * FROM creator_profiles')))
        self.assertNotIn('private-test', json.dumps(self.db.rows('SELECT * FROM logs')))
        result = self.request('bloggers-save', {'name': '重复博主', 'profile_url': canonical})
        self.assertEqual(result['status'], 409)
        # The same person may be recorded as a competitor and an owned account separately.
        self.create('accounts', profile_url=canonical)

    def test_profile_id_duplicates_ignore_case_and_links_must_be_real_profile_urls(self):
        self.create('bloggers', platform_id='MyAccount')
        self.assertEqual(self.request('bloggers-save', {'name': '重复', 'platform_id': 'myaccount'})['status'], 409)
        bad = ['javascript:alert(1)', 'https://evil.example/user/profile/'+'a'*24,
               'https://www.xiaohongshu.com.evil.example/user/profile/'+'a'*24,
               'https://evil@www.xiaohongshu.com/user/profile/'+'a'*24,
               'https://www.xiaohongshu.com:8080/user/profile/'+'a'*24,
               'https://www.xiaohongshu.com/explore/'+'a'*24, 'https://xhslink.com/not-a-share']
        for url in bad:
            with self.subTest(url=url):
                self.assertEqual(self.request('bloggers-save', {'name': '不安全链接', 'profile_url': url})['status'], 400)

    def test_resolve_and_save_app_share_extracts_nickname_without_storing_share_tokens(self):
        share='@讲好中国文化 在小红书已经有6.9万个粉丝，点击链接或复制口令查看Ta的主页>> https://xhslink.cn/o/4MYYd0YnDjb'
        canonical='https://www.xiaohongshu.com/user/profile/6485250200000000120361fb'
        with patch('radar.profile_links.redirect_location', return_value=canonical+'?xsec_token=private-test') as redirect:
            result=self.request('bloggers-resolve', {'profile_url':share})
            self.assertEqual(result['status'],200)
            self.assertEqual(result['body'],{'profile_url':canonical,'name':'讲好中国文化','notes_available':False})
            self.assertFalse(self.db.rows('SELECT * FROM creator_profiles'))
            saved=self.create('bloggers', name='', profile_url=share)
            self.assertEqual(saved['name'],'讲好中国文化')
            self.assertEqual(saved['profile_url'],canonical)
            self.assertEqual(redirect.call_count,2)
        stored=json.dumps(self.db.rows('SELECT * FROM creator_profiles'))+json.dumps(self.db.rows('SELECT * FROM logs'))
        self.assertNotIn('private-test',stored)
        self.assertNotIn('6.9万',stored)
        self.assertNotIn('xhslink',stored)
        with patch('radar.profile_links.redirect_location') as network:
            duplicate=self.request('bloggers-save', {'name':'重复','profile_url':canonical})
            self.assertEqual(duplicate['status'],409)
            network.assert_not_called()

    def test_resolver_requires_admin_csrf_and_never_writes_on_failure(self):
        body={'profile_url':'https://xhslink.cn/o/test'}
        with patch('radar.profile_links.redirect_location') as network:
            self.assertEqual(self.request('bloggers-resolve', body, token='')['status'],401)
            self.assertEqual(self.request('bloggers-resolve', body, token=self.reader,csrf=self.reader_csrf)['status'],403)
            self.assertEqual(self.request('bloggers-resolve', body, csrf='wrong')['status'],403)
            self.assertEqual(self.request('bloggers-resolve', body, origin='https://evil.example')['status'],403)
            network.assert_not_called()
        with patch('radar.profile_links.redirect_location', side_effect=ValueError('解析失败')):
            self.assertEqual(self.request('bloggers-save',{'name':'待保存',**body})['status'],400)
        self.assertFalse(self.db.rows('SELECT * FROM creator_profiles'))

    def test_competitor_association_and_owner_deletion_preserve_the_competitor(self):
        own = self.create(name='自有账号')
        other = self.create('bloggers', name='同行', account_id=own['id'], shop_name='店铺', is_focus=True)
        self.assertEqual(other['account_name'], own['name'])
        self.assertEqual(self.request('accounts-save', self.edit(other, name='跨列表修改', account_id=None))['status'], 404)
        invalid = self.request('bloggers-save', {'name': '不能关联竞品', 'account_id': other['id']})
        self.assertEqual(invalid['status'], 400)
        deleted = self.request('accounts-delete', {'id': own['id'], 'expected_version': own['version'], 'confirm': True})
        self.assertEqual(deleted['status'], 200)
        remaining = self.request('bloggers')['body']['profiles'][0]
        self.assertEqual(remaining['name'], '同行')
        self.assertIsNone(remaining['account_id'])
        self.assertIsNone(remaining['account_name'])
        self.assertGreater(remaining['version'], other['version'])
        self.assertEqual(self.request('accounts')['body']['profiles'], [])

    def test_viewer_can_read_but_cannot_modify_and_csrf_origin_are_enforced(self):
        own = self.create(writing_prompt='团队共享的写作要求')
        for path in ['accounts', 'bloggers']:
            self.assertEqual(self.request(path, token='')['status'], 401)
            self.assertEqual(self.request(path, token=self.reader)['status'], 200)
            self.assertEqual(self.request(path+'-save', {'name': '不允许'}, token=self.reader, csrf=self.reader_csrf)['status'], 403)
            self.assertEqual(self.request(path+'-save', {'name': '不允许'}, csrf='wrong')['status'], 403)
            self.assertEqual(self.request(path+'-save', {'name': '不允许'}, origin='https://evil.example')['status'], 403)
            self.assertEqual(self.request(path+'-delete', {'id': own['id'], 'confirm': True}, token=self.reader, csrf=self.reader_csrf)['status'], 403)
        self.assertEqual(len(self.db.rows('SELECT * FROM creator_profiles')), 1)
        self.assertEqual(self.request('accounts-delete')['status'], 404)

    def test_concurrent_changes_are_rejected_without_losing_the_newer_data(self):
        own = self.create(name='原始')
        self.assertEqual(self.request('accounts-save', self.edit(own, name='较新版本'))['status'], 200)
        self.assertEqual(self.request('accounts-save', self.edit(own, name='旧表单覆盖'))['status'], 409)
        self.assertEqual(self.request('accounts-delete', {'id': own['id'], 'expected_version': own['version'], 'confirm': True})['status'], 409)
        latest = self.request('accounts')['body']['profiles'][0]
        self.assertEqual(latest['name'], '较新版本')
        self.assertEqual(self.request('accounts-delete', {'id': latest['id'], 'expected_version': latest['version']})['status'], 400)
        self.assertEqual(self.request('accounts-delete', {'id': latest['id'], 'expected_version': latest['version'], 'confirm': True})['status'], 200)
        self.assertEqual(self.request('accounts-save', self.edit(latest))['status'], 404)

    def test_validation_rejects_bad_data_before_any_write(self):
        bad = [{'name': ''}, {'name': '  '}, {'name': 'a'*81}, {'name': '合法', 'writing_prompt': 'x'*20001},
               {'name': '合法', 'is_focus': 'true'}, {'name': '合法', 'account_id': True},
               {'name': '合法', 'status': 'unknown'}, {'name': '合法', 'notes': None},
               {'name': '合法', 'id': True, 'expected_version': 1}, {'name': '合法', 'notes': '\x00'}]
        for body in bad:
            with self.subTest(body_keys=list(body)):
                self.assertEqual(self.request('accounts-save', body)['status'], 400)
        self.assertFalse(self.db.rows('SELECT * FROM creator_profiles'))


if __name__ == '__main__':
    unittest.main()
