import base64
import io
import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from radar.database import Database
from radar.publishing import PublishError
from radar.studio import Studio, clean_content, decode_data, validate_file, route
from tests import test_creator_library as creator_tests


PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6uT0AAAAASUVORK5CYII=')


class AI:
    calls = 0
    last_input = None

    def __init__(self, key, cfg, on_usage):
        self.on_usage = on_usage

    def analyze(self, system, value):
        AI.calls += 1
        AI.last_input = json.loads(value)
        self.on_usage({'request_started': 1, 'total_tokens': 123})
        return {'titles': ['家长会资料怎么准备', '把准备工作理清楚', '班主任的家长会清单'],
                'body': '这套资料包含可编辑的 PPT 和准备清单，可以按自己班级的情况进行修改。',
                'tags': ['家长会', '班主任'], 'pages': [
                    {'heading': '家长会准备', 'text': '给小学班主任的可编辑资料',
                     'material_id': AI.last_input['images'][0]['id'] if AI.last_input['images'] else ''},
                    {'heading': '包含什么', 'text': AI.last_input['deliverables'], 'material_id': ''},
                    {'heading': '按需使用', 'text': '结合班级实际情况进行修改', 'material_id': ''}]}


class StudioTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.db = Database(self.root / 'monitor.db')
        self.studio = Studio(self.db, self.root, AI)
        self.env = patch.dict(os.environ, {'APIMART_API_KEY': 'fixture'})
        self.env.start()
        AI.calls, AI.last_input = 0, None

    def tearDown(self):
        self.env.stop()
        self.temp.cleanup()

    def create(self, **kw):
        return self.studio.save_product({'title': '期末家长会', 'audience': '小学班主任',
          'deliverables': '可编辑 PPT、会前准备清单', 'status': 'ready', **kw})['product']

    def upload(self, pid, **kw):
        return self.studio.upload({'product_id': pid, 'name': '样张.png', 'data': base64.b64encode(PNG).decode(), **kw})['product']

    def test_additive_initialization_and_actual_files_only(self):
        p = self.create()
        self.db.execute("INSERT INTO opportunities(id,title,status,created_at,updated_at) VALUES ('candidate','待研究','candidate','a','a')")
        Studio(self.db, self.root)
        self.assertEqual(self.studio.products()['products'], [])
        self.upload(p['id'])
        products = self.studio.products()['products']
        self.assertEqual([x['id'] for x in products], [p['id']])
        self.assertEqual(AI.calls, 0)
        self.assertEqual(self.db.rows('SELECT COUNT(*) c FROM opportunities')[0]['c'], 2)
        analysis = json.loads(self.db.rows('SELECT analysis FROM opportunities WHERE id=?', (p['id'],))[0]['analysis'])
        self.assertIsNone(analysis['score']['total'])

    def test_product_concurrency_and_draft_ready_validation(self):
        p = self.create()
        updated = self.studio.save_product({**p, 'expected_version': p['version'], 'title': '新版产品'})['product']
        self.assertEqual(updated['version'], p['version'] + 1)
        with self.assertRaises(PublishError) as error:
            self.studio.save_product({**p, 'expected_version': p['version']})
        self.assertEqual(error.exception.status, 409)
        self.assertEqual(self.create(audience='')['audience'], '')

    def test_material_upload_binary_read_and_remove(self):
        p = self.upload(self.create()['id'])
        mid = p['materials'][0]['id']
        self.assertEqual(p['cover_id'], mid)
        status, data, headers = self.studio.material(mid)
        self.assertEqual(status, 200)
        self.assertEqual(data, PNG)
        self.assertIn(('Content-Type', 'image/png'), headers)
        self.assertNotIn('data', p['materials'][0])
        self.studio.remove_material({'product_id': p['id'], 'id': mid})
        with self.assertRaises(PublishError):
            self.studio.material(mid)

    def test_material_rejects_paths_html_svg_and_mismatches(self):
        p = self.create()
        for name in ('../leak.png', 'x\\y.png', 'a.svg', 'a.html', 'a.pdf'):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.upload(p['id'], name=name)
        for data in ('nope%%', '', base64.b64encode(b'<script>').decode()):
            with self.subTest(data=data), self.assertRaises(ValueError):
                self.upload(p['id'], data=data)

    def test_office_file_signature_and_macros(self):
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w') as z:
            z.writestr('[Content_Types].xml', '<Types/>')
            z.writestr('word/document.xml', '<document/>')
        self.assertIn('wordprocessingml', validate_file('资料.docx', output.getvalue()))
        with self.assertRaises(ValueError):
            validate_file('资料.pptx', output.getvalue())
        with zipfile.ZipFile(output, 'a') as z:
            z.writestr('word/vbaProject.bin', b'no')
        with self.assertRaises(ValueError):
            validate_file('资料.docx', output.getvalue())

    def test_generate_real_client_called_once_without_account(self):
        p = self.upload(self.create()['id'])
        result = self.studio.generate({'product_id': p['id'], 'angle': '节省时间', 'palette': 'sage'})['draft']
        self.assertEqual(AI.calls, 1)
        self.assertEqual(result['content']['palette'], 'sage')
        self.assertEqual(result['usage']['total_tokens'], 123)
        self.assertEqual(result['content']['pages'][0]['material_id'], p['materials'][0]['id'])
        self.assertEqual(self.db.rows('SELECT COUNT(*) c FROM creator_profiles')[0]['c'], 0)
        self.assertEqual(self.db.rows('SELECT COUNT(*) c FROM publish_notes')[0]['c'], 0)
        self.assertEqual(AI.last_input['files'], [])

    def test_missing_key_or_context_never_calls_ai(self):
        with self.assertRaises(ValueError):
            self.studio.generate({})
        p = self.create()
        with patch.dict(os.environ, {'APIMART_API_KEY': ''}):
            with self.assertRaises(ValueError):
                self.studio.generate({'product_id': p['id']})
        self.assertEqual(AI.calls, 0)

    def test_parallel_generation_is_rejected_before_call(self):
        p = self.create()
        self.studio.generation_lock.acquire()
        try:
            with self.assertRaises(PublishError) as error:
                self.studio.generate({'product_id': p['id']})
            self.assertEqual(error.exception.status, 409)
            self.assertEqual(AI.calls, 0)
        finally:
            self.studio.generation_lock.release()

    def test_generation_failure_does_not_fake_draft(self):
        p = self.create()
        with patch.object(AI, 'analyze', return_value={'body': 'incomplete'}):
            with self.assertRaises(ValueError):
                self.studio.generate({'product_id': p['id']})
        self.assertEqual(self.studio.product(p['id'])['product']['drafts'], [])
        self.assertFalse(self.studio.generation_lock.locked())

    def test_saved_draft_versions_and_protected_material(self):
        p = self.upload(self.create()['id'])
        draft = self.studio.generate({'product_id': p['id']})['draft']
        with self.assertRaises(ValueError):
            self.studio.remove_material({'product_id': p['id'], 'id': p['materials'][0]['id']})
        content = {**draft['content'], 'body': '我的修改'}
        updated = self.studio.save_draft({'id': draft['id'], 'expected_version': draft['version'], 'content': content})['draft']
        self.assertEqual(updated['content']['body'], '我的修改')
        self.assertEqual(updated['version'], 2)
        with self.assertRaises(PublishError):
            self.studio.save_draft({'id': draft['id'], 'expected_version': 1, 'content': content})

    def test_content_cannot_reference_other_product_or_invalid_shape(self):
        p = self.upload(self.create()['id'])
        draft = self.studio.generate({'product_id': p['id']})['draft']
        another = self.upload(self.create()['id'])
        draft['content']['pages'][0]['material_id'] = another['materials'][0]['id']
        with self.assertRaises(ValueError):
            self.studio.save_draft({'id': draft['id'], 'expected_version': 1, 'content': draft['content']})
        for content in ([], {'titles': ['x'], 'body': '正文', 'pages': [{'heading': 'x', 'material_id': []}]}):
            with self.assertRaises(ValueError):
                clean_content(content, set())

    def test_zip_contains_ordered_pngs_and_actual_selected_text(self):
        p = self.upload(self.create()['id'])
        draft = self.studio.generate({'product_id': p['id']})['draft']
        images = [{'data': base64.b64encode(PNG).decode()}] * 3
        confirmations = {'facts': True, 'consistency': True}
        status, binary, headers = self.studio.export({'draft_id': draft['id'], 'expected_version': 1, 'images': images, 'confirmations': confirmations})
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(binary)) as z:
            self.assertIn('01.png', z.namelist())
            self.assertEqual(z.read('03.png'), PNG)
            self.assertIn(draft['content']['titles'][0], z.read('标题正文.txt').decode())
            self.assertIn('不会自动连接账号', z.read('使用说明.txt').decode())
        for extra in ({'expected_version': 99}, {'images': images[:1]}):
            with self.assertRaises(ValueError):
                self.studio.export({'draft_id': draft['id'], 'expected_version': 2, 'images': images, 'confirmations': confirmations, **extra})

    def test_route_exports_json_and_unknown_routes_fail(self):
        class App:
            pass
        app = App()
        app.studio = self.studio
        p = self.upload(self.create()['id'])
        draft = self.studio.generate({'product_id': p['id']})['draft']
        result = route(app, {}, 'POST', '/api/studio/export', {}, {'draft_id': draft['id'], 'expected_version': 1,
          'images': [{'data': base64.b64encode(PNG).decode()}] * 3, 'confirmations': {'facts': True, 'consistency': True}})
        self.assertTrue(base64.b64decode(result[1]['data']).startswith(b'PK'))
        with self.assertRaises(PublishError):
            route(app, {}, 'GET', '/api/studio/nonesuch', {}, {})


class StudioHTTPTests(unittest.TestCase):
    setUp = creator_tests.CreatorLibraryTest.setUp
    request = creator_tests.CreatorLibraryTest.request

    def tearDown(self):
        self.app.worker.shutdown()
        self.temp.cleanup()

    def test_routes_require_session_admin_and_csrf(self):
        self.assertEqual(self.request('studio/products', token='')['status'], 401)
        self.assertEqual(self.request('studio/materials/not-a-file', token='')['status'], 401)
        body = {'title': '自己的产品', 'audience': '班主任', 'deliverables': 'PPT', 'status': 'ready'}
        self.assertEqual(self.request('studio/product-save', body, token=self.reader, csrf=self.reader_csrf)['status'], 403)
        self.assertEqual(self.request('studio/product-save', body, csrf='bad')['status'], 403)
        self.assertEqual(self.request('studio/product-save', body, origin='https://evil.example')['status'], 403)
        result = self.request('studio/product-save', body)
        self.assertEqual(result['status'], 200, result)
        self.assertEqual(self.request('studio/products')['body']['products'], [])
        self.assertEqual(self.request('studio/material-upload', {'product_id': result['body']['product']['id'],
            'name': '样张.png', 'data': base64.b64encode(PNG).decode()})['status'], 200)
        products = self.request('studio/products', token=self.reader)
        self.assertEqual(products['status'], 200)
        self.assertEqual(products['body']['products'][0]['title'], '自己的产品')

    def test_invalid_payload_is_safe_400_and_unknown_route_404(self):
        self.assertEqual(self.request('studio/product-save', {'title': []})['status'], 400)
        self.assertEqual(self.request('studio/not-real')['status'], 404)
        self.assertEqual(self.request('studio/material-upload', {'product_id': '../../secret', 'name': 'x', 'data': ''})['status'], 404)


if __name__ == '__main__':
    unittest.main()
