import base64
import io
import json
import unittest

from radar import security
from radar import publishing
from radar.database import Database
from tests import test_creator_library as creator_tests


class PublishingTest(unittest.TestCase):
    setUp = creator_tests.CreatorLibraryTest.setUp
    tearDown = creator_tests.CreatorLibraryTest.tearDown
    request = creator_tests.CreatorLibraryTest.request
    create = creator_tests.CreatorLibraryTest.create
    edit = staticmethod(creator_tests.CreatorLibraryTest.edit)
    password = '123456'
    png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJ9kAAAAASUVORK5CYII=')

    def own(self, name):
        return self.create(name=name, publish_password=self.password)

    def call(self, path, body=None, cookie='', csrf='', origin=None):
        raw = json.dumps(body or {}).encode()
        env = {'REQUEST_METHOD': 'POST' if body is not None else 'GET', 'PATH_INFO': path,
               'QUERY_STRING': '', 'CONTENT_TYPE': 'application/json', 'CONTENT_LENGTH': str(len(raw)),
               'wsgi.input': io.BytesIO(raw), 'HTTP_HOST': 'localhost:8765', 'wsgi.url_scheme': 'http',
               'HTTP_COOKIE': cookie, 'HTTP_X_CSRF_TOKEN': csrf, 'REMOTE_ADDR': 'test-phone'}
        if origin:
            env['HTTP_ORIGIN'] = origin
        result = {}
        def start(status, headers):
            result.update(status=int(status.split()[0]), headers=dict(headers))
        data = b''.join(self.app(env, start))
        result['body'] = json.loads(data) if 'application/json' in result['headers'].get('Content-Type', '') else data
        return result

    def login(self, name):
        result = self.call('/api/publish/login', {'name': name, 'password': self.password})
        self.assertEqual(result['status'], 200, result)
        cookie = result['headers']['Set-Cookie'].split(';')[0]
        return cookie, result['body']['csrf']

    def note(self, account, **extra):
        result = self.request('note-save', {'account_id': account['id'], 'title': '手机发布测试', 'body': '正文', 'comment': '评论区', **extra})
        self.assertEqual(result['status'], 200, result)
        return result['body']['note']

    def image(self):
        result = self.request('note-image-upload', {'data': base64.b64encode(self.png).decode()})
        self.assertEqual(result['status'], 201)
        return result['body']['image']['id']

    def test_credentials_are_hashed_private_unique_and_invalidate_phone_sessions(self):
        self.assertEqual(self.request('accounts-save', {'name': '密码过短', 'publish_password': '12345'})['status'], 400)
        with self.assertRaises(ValueError):
            security.password_hash(self.password)
        a = self.own('手机A')
        self.assertTrue(a['publish_enabled'])
        cookie, csrf = self.login(a['name'])
        self.assertEqual(self.call('/api/publish/me', cookie=cookie)['status'], 200)
        published = json.dumps(self.request('accounts')['body']) + json.dumps(self.request('logs')['body'])
        self.assertNotIn(self.password, published)
        self.assertNotIn('pbkdf2_sha256', published)
        self.assertNotEqual(self.db.rows('SELECT password_hash FROM publish_credentials')[0]['password_hash'], self.password)
        self.assertEqual(self.request('accounts-save', {'name': a['name'], 'publish_password': self.password})['status'], 409)
        result = self.request('accounts-save', self.edit(a, publish_password='changed-phone-pass'))
        self.assertEqual(result['status'], 200)
        self.assertEqual(self.call('/api/publish/me', cookie=cookie)['status'], 401)
        self.assertEqual(self.call('/api/publish/login', {'name': a['name'], 'password': self.password})['status'], 401)
        self.assertEqual(self.call('/api/publish/login', {'name': a['name'], 'password': 'changed-phone-pass'})['status'], 200)

    def test_phone_only_sees_own_notes_and_images_and_cannot_use_admin_routes(self):
        a, b = self.own('手机A'), self.own('手机B')
        image_a, image_b = self.image(), self.image()
        na, nb = self.note(a, images=[image_a]), self.note(b, images=[image_b])
        cookie, csrf = self.login(a['name'])
        result = self.call('/api/publish/notes', cookie=cookie)
        self.assertEqual([n['id'] for n in result['body']['notes']], [na['id']])
        self.assertEqual(result['body']['notes'][0]['images'][0]['url'], '/api/publish/images/' + image_a)
        self.assertEqual(self.call('/api/publish/images/' + image_a, cookie=cookie)['body'], self.png)
        self.assertEqual(self.call('/api/publish/images/' + image_b, cookie=cookie)['status'], 404)
        self.assertEqual(self.call('/api/note-images/' + image_a, cookie=cookie)['status'], 401)
        self.assertEqual(self.call('/api/accounts', cookie=cookie)['status'], 401)
        self.assertEqual(self.call('/api/notes', cookie=cookie)['status'], 401)
        result = self.call('/api/publish/complete', {'id': nb['id'], 'expected_version': nb['version'], 'status': 'published', 'confirm': True}, cookie, csrf)
        self.assertEqual(result['status'], 404)
        self.assertEqual(self.request('note-save', {'title': '侵入', 'account_id': a['id']}, token=self.reader, csrf=self.reader_csrf)['status'], 403)

    def test_phone_complete_is_csrf_protected_versioned_and_desktop_can_restore(self):
        a = self.own('手机A')
        note = self.note(a)
        cookie, csrf = self.login(a['name'])
        body = {'id': note['id'], 'expected_version': note['version'], 'status': 'published', 'confirm': True}
        self.assertEqual(self.call('/api/publish/complete', body, cookie)['status'], 403)
        self.assertEqual(self.call('/api/publish/complete', body, cookie, csrf, 'https://evil.example')['status'], 403)
        self.assertEqual(self.call('/api/publish/complete', body, cookie, csrf)['status'], 200)
        self.assertEqual(self.call('/api/publish/complete', body, cookie, csrf)['status'], 409)
        note = self.request('notes')['body']['notes'][0]
        self.assertEqual(note['status'], 'published')
        self.assertTrue(note['published_at'])
        self.assertEqual(self.request('note-state', {**body, 'expected_version': note['version'], 'status': 'pending'})['status'], 200)
        self.assertEqual(self.request('notes')['body']['notes'][0]['status'], 'pending')
        self.assertEqual(self.call('/api/publish/logout', {}, cookie, csrf)['status'], 200)
        self.assertEqual(self.call('/api/publish/me', cookie=cookie)['status'], 401)

    def test_https_proxy_login_uses_secure_cookie_and_preserves_origin_validation(self):
        account = self.own('HTTPS手机')
        self.app.secure_cookie = True
        self.app.public_origin = 'https://publish.xinghuocut.com'
        payload = {'name': account['name'], 'password': self.password}
        result = self.call('/api/publish/login', payload, origin=self.app.public_origin)
        self.assertEqual(result['status'], 200)
        self.assertIn('; Secure', result['headers']['Set-Cookie'])
        self.assertIn('HttpOnly', result['headers']['Set-Cookie'])
        self.assertEqual(self.call('/api/publish/login', payload, origin='https://evil.example')['status'], 403)

    def test_reassignment_removes_old_phone_access_and_preserves_image_order(self):
        a, b = self.own('手机A'), self.own('手机B')
        i1, i2 = self.image(), self.image()
        note = self.note(a, images=[i2, i1])
        ca, _ = self.login(a['name'])
        result = self.request('note-save', {**note, 'images': [i1, i2], 'expected_version': note['version'], 'account_id': b['id']})
        self.assertEqual(result['status'], 200)
        self.assertEqual([i['id'] for i in result['body']['note']['images']], [i1, i2])
        self.assertEqual(self.call('/api/publish/notes', cookie=ca)['body']['notes'], [])
        self.assertEqual(self.call('/api/publish/images/' + i1, cookie=ca)['status'], 404)
        cb, _ = self.login(b['name'])
        self.assertEqual(self.call('/api/publish/images/' + i1, cookie=cb)['body'], self.png)
        self.assertEqual(self.request('note-save', {**note, 'images': [i1], 'expected_version': note['version']})['status'], 409)

    def test_deleting_account_keeps_notes_but_revokes_login_and_note_deletion_removes_images(self):
        a = self.own('手机A')
        image = self.image()
        note = self.note(a, images=[image])
        cookie, _ = self.login(a['name'])
        self.assertEqual(self.request('accounts-delete', {'id': a['id'], 'expected_version': a['version'], 'confirm': True})['status'], 200)
        self.assertEqual(self.call('/api/publish/me', cookie=cookie)['status'], 401)
        self.assertIsNone(self.request('notes')['body']['notes'][0]['account_id'])
        self.assertEqual(self.request('note-delete', {'id': note['id'], 'expected_version': note['version'], 'confirm': True})['status'], 200)
        self.assertEqual(self.db.rows('SELECT id FROM publish_images'), [])

    def test_pauses_revoke_login_and_validation_prevents_image_theft_and_invalid_payloads(self):
        a = self.own('手机A')
        image = self.image()
        note = self.note(a, images=[image])
        self.assertEqual(self.request('note-save', {'account_id': a['id'], 'title': '偷图', 'images': [image]})['status'], 400)
        self.assertEqual(self.request('note-save', {'account_id': True, 'title': '非法'})['status'], 400)
        self.assertEqual(self.request('note-image-upload', {'data': base64.b64encode(b'<svg>script</svg>').decode()})['status'], 400)
        self.assertEqual(self.request('note-image-upload', {'data': 'invalid%%%==value'})['status'], 400)
        self.assertEqual(self.request('note-save', {'account_id': a['id'], 'title': '非法', 'images': ['a'*32]*19})['status'], 400)
        cookie, _ = self.login(a['name'])
        self.assertEqual(self.request('accounts-save', self.edit(a, status='paused'))['status'], 200)
        self.assertEqual(self.call('/api/publish/me', cookie=cookie)['status'], 401)
        self.assertEqual(self.call('/api/publish/login', {'name': a['name'], 'password': self.password})['status'], 401)
        self.assertEqual(self.request('note-save', {**note, 'images': [image], 'expected_version': note['version']})['status'], 400)

    def test_additive_migration_and_restart_preserve_queue_and_phone_access(self):
        a = self.own('手机A')
        image = self.image()
        note = self.note(a, images=[image])
        cookie, _ = self.login(a['name'])
        self.db.add_pending('a'*24)
        before = self.db.rows('SELECT * FROM products')
        Database(self.db.path).migrate()
        self.assertEqual(self.db.rows('SELECT * FROM products'), before)
        self.assertEqual(self.request('notes')['body']['notes'][0]['id'], note['id'])
        self.assertEqual(self.call('/api/publish/me', cookie=cookie)['status'], 200)
        self.assertEqual(self.call('/api/publish/images/' + image, cookie=cookie)['body'], self.png)

    def test_removing_an_admin_does_not_delete_assigned_note_images(self):
        a = self.own('手机A')
        image = self.image()
        self.note(a, images=[image])
        owner_id = self.db.rows("SELECT id FROM users WHERE username='admin'")[0]['id']
        self.db.execute('DELETE FROM users WHERE id=?', (owner_id,))
        cookie, _ = self.login(a['name'])
        self.assertEqual(self.call('/api/publish/images/' + image, cookie=cookie)['body'], self.png)

    def test_separate_copy_text_persists_and_old_clients_do_not_clear_it(self):
        a = self.own('手机A')
        note = self.note(a, body='原始正文', copy_text='单独的发布文案')
        cookie, _ = self.login(a['name'])
        mobile = self.call('/api/publish/notes', cookie=cookie)['body']['notes'][0]
        self.assertEqual((mobile['body'], mobile['copy_text']), ('原始正文', '单独的发布文案'))
        legacy = {k:v for k,v in note.items() if k!='copy_text'}
        result = self.request('note-save', {**legacy, 'images': [], 'expected_version': note['version']})
        self.assertEqual(result['status'], 200)
        self.assertEqual(result['body']['note']['copy_text'], '单独的发布文案')
        self.assertEqual(self.request('note-save', {'account_id':a['id'],'title':'无效','copy_text':None})['status'], 400)
        self.assertEqual(self.request('note-save', {'account_id':a['id'],'title':'过长','copy_text':'x'*20001})['status'], 400)

    def test_version_four_database_migrates_without_rewriting_existing_content(self):
        a = self.own('手机A')
        note = self.note(a, body='升级前正文', comment='升级前评论')
        self.db.execute('ALTER TABLE publish_notes DROP COLUMN copy_text')
        self.db.execute('PRAGMA user_version=4')
        Database(self.db.path)
        saved = self.db.rows('SELECT * FROM publish_notes')[0]
        self.assertEqual((saved['id'],saved['body'],saved['comment'],saved['copy_text']), (note['id'],'升级前正文','升级前评论',''))

    def direction(self, title='家长会 PPT'):
        response = self.request('opportunities/create', {'title': title})
        self.assertEqual(response['status'], 200, response)
        return response['body']['opportunity']

    def published(self, note):
        result = self.request('note-state', {'id': note['id'], 'expected_version': note['version'], 'status': 'published', 'confirm': True})
        self.assertEqual(result['status'], 200, result)
        self.assertEqual((result['body']['note']['version'], result['body']['note']['status']), (note['version'] + 1, 'published'))
        return next(n for n in self.request('notes')['body']['notes'] if n['id'] == note['id'])

    def test_direction_link_survives_old_clients_and_appears_in_direction_dossier(self):
        account = self.create()
        direction = self.direction()
        note = self.note(account, opportunity_id=direction['id'])
        self.assertEqual(note['opportunity_title'], direction['title'])
        legacy = {key: value for key, value in note.items() if key != 'opportunity_id'}
        result = self.request('note-save', {**legacy, 'images': [], 'expected_version': note['version']})
        self.assertEqual(result['status'], 200)
        note = result['body']['note']
        self.assertEqual(note['opportunity_id'], direction['id'])
        detail = self.app.worker.opportunities.detail(direction['id'])['opportunity']
        self.assertEqual((detail['pending_count'], detail['published_count']), (1, 0))
        self.assertEqual(detail['test_notes'][0]['id'], note['id'])
        note = self.published(note)
        detail = self.app.worker.opportunities.detail(direction['id'])['opportunity']
        self.assertEqual((detail['pending_count'], detail['published_count']), (0, 1))
        self.assertIsNone(detail['test_notes'][0]['feedback']['orders'])
        for value in (True, '', 'bad', 'a'*24):
            with self.subTest(value=value):
                response = self.request('note-save', {'account_id': account['id'], 'title': '无效关联', 'opportunity_id': value})
                self.assertEqual(response['status'], 400, response)

    def test_manual_feedback_preserves_unknown_versus_zero_and_versions_updates(self):
        direction = self.direction()
        note = self.published(self.note(self.create(), opportunity_id=direction['id']))
        url = 'https://www.xiaohongshu.com/explore/'+'a'*24
        body = {'id': note['id'], 'expected_version': note['version'], 'published_url': url+'?xsec_token=private',
                'feedback': {'views': 120, 'likes': 0, 'orders': None, 'inquiries': 3, 'note': '后台手动记录'}}
        result = self.request('note-feedback', body)
        self.assertEqual(result['status'], 200, result)
        saved = result['body']['note']
        self.assertEqual((saved['published_url'], saved['feedback']['likes'], saved['feedback']['orders']), (url, 0, None))
        self.assertIsNone(saved['feedback']['collects'])
        self.assertEqual(saved['version'], note['version'] + 1)
        self.assertTrue(saved['feedback_at'])
        self.assertEqual(self.request('note-feedback', body)['status'], 409)
        detail = self.app.worker.opportunities.detail(direction['id'])['opportunity']
        self.assertEqual(detail['test_notes'][0]['feedback'], saved['feedback'])
        before = self.db.rows('SELECT * FROM publish_notes')
        Database(self.db.path)
        self.assertEqual(self.db.rows('SELECT * FROM publish_notes'), before)

    def test_feedback_rejects_pending_foreign_invalid_links_metrics_and_readers(self):
        account = self.create()
        note = self.note(account)
        body = {'id': note['id'], 'expected_version': note['version'], 'published_url': '', 'feedback': {}}
        self.assertEqual(self.request('note-feedback', body)['status'], 409)
        note = self.published(note)
        body['expected_version'] = note['version']
        self.assertEqual(self.request('note-feedback', body, token=self.reader, csrf=self.reader_csrf)['status'], 403)
        self.assertEqual(self.request('note-feedback', body, csrf='bad')['status'], 403)
        with self.assertRaises(publishing.PublishError) as foreign:
            publishing.save_feedback(self.db, body, account_id=account['id'] + 1)
        self.assertEqual(foreign.exception.status, 404)
        invalid_urls = ['javascript:alert(1)', 'https://www.xiaohongshu.com.evil.test/explore/'+'a'*24,
                        'https://evil@www.xiaohongshu.com/explore/'+'a'*24,
                        'https://www.xiaohongshu.com/user/profile/'+'a'*24,
                        'https://www.xiaohongshu.com:8080/explore/'+'a'*24]
        for url in invalid_urls:
            with self.subTest(url=url):
                self.assertEqual(self.request('note-feedback', {**body, 'published_url': url})['status'], 400)
        for metrics in ({'orders': True}, {'orders': -1}, {'views': 1.5}, {'views': '2'},
                        {'views': 1_000_000_001}, {'note': 'x'*2001}, {'revenue': 200}):
            with self.subTest(metrics=metrics):
                self.assertEqual(self.request('note-feedback', {**body, 'feedback': metrics})['status'], 400)
        self.assertEqual(self.request('note-feedback', {**body, 'published_url': 'https://xhslink.cn/o/test'})['status'], 200)

    def test_deleted_owned_account_cannot_receive_new_feedback(self):
        account = self.create()
        note = self.published(self.note(account))
        self.db.execute('DELETE FROM creator_profiles WHERE id=?', (account['id'],))
        self.assertEqual(self.request('note-feedback', {'id': note['id'], 'expected_version': note['version'],
                                                     'published_url': '', 'feedback': {}})['status'], 400)

    def test_workflow_write_routes_require_admin_and_csrf(self):
        direction = self.direction()
        for path, body in [('opportunities/create', {'title': '家长会'}),
                           ('opportunities/plan', {'id': direction['id'], 'expected_version': 1, 'plan': direction['plan']})]:
            with self.subTest(path=path):
                self.assertEqual(self.request(path, body, token='')['status'], 401)
                self.assertEqual(self.request(path, body, token=self.reader, csrf=self.reader_csrf)['status'], 403)
                self.assertEqual(self.request(path, body, csrf='wrong')['status'], 403)
        body = {'id': direction['id'], 'expected_version': 1, 'plan': direction['plan']}
        self.assertEqual(self.request('opportunities/plan', body)['status'], 200)
        self.assertEqual(self.request('opportunities/plan', body)['status'], 409)

    def test_previous_publish_schema_migrates_with_unknown_feedback(self):
        note = self.note(self.create(), body='原有正文')
        self.db.execute('DROP INDEX idx_publish_notes_opportunity')
        for field in ('opportunity_id', 'published_url', 'feedback', 'feedback_at'):
            self.db.execute('ALTER TABLE publish_notes DROP COLUMN '+field)
        Database(self.db.path)
        saved = self.request('notes')['body']['notes'][0]
        self.assertEqual((saved['id'], saved['body'], saved['published_url']), (note['id'], '原有正文', ''))
        self.assertIsNone(saved['opportunity_id'])
        self.assertTrue(all(saved['feedback'][key] is None for key in publishing.FEEDBACK_METRICS))


if __name__ == '__main__':
    unittest.main()
