import base64
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from radar.database import Database
from radar.studio import Studio
from radar.studio_images import StudioImages, download_image, image_mime, route
from radar.publishing import PublishError
from radar.note_tracking import TrackingError

PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6uT0AAAAASUVORK5CYII=')


class Client:
    calls = []
    fail = False
    state = 'completed'

    def __init__(self, key, cfg):
        pass

    def request(self, path, body=None):
        self.calls.append((path, body))
        if self.fail:
            raise TimeoutError('private provider details must not escape')
        if body:
            return {'code': 200, 'data': [{'status': 'submitted', 'task_id': 'task_fixture'}]}
        return {'status': self.state, 'result': {'images': [{'url': ['https://upload.apimart.ai/f/image/fixture.png']}]}}


class StudioImageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.db = Database(self.root / 'test.db')
        self.studio = Studio(self.db, self.root)
        self.service = StudioImages(self.studio, Client, lambda url: (PNG, 'image/png'))
        self.env = patch.dict(os.environ, {'APIMART_API_KEY': 'fixture'})
        self.env.start()
        Client.calls, Client.fail, Client.state = [], False, 'completed'
        content = {'titles': ['家长会准备清单'], 'selected_title': 0, 'body': '先理清沟通目标。',
                   'tags': ['班主任'], 'palette': 'sage', 'pages': [{'heading': '会前准备', 'text': '沟通目标与班级问题', 'visual_prompt': '插画书桌与清单', 'material_id': ''}]}
        self.db.execute("INSERT INTO studio_drafts(product_id,content,angle,context,created_at,updated_at) VALUES (NULL,?,'知识清单','{}','a','a')", (json.dumps(content, ensure_ascii=False),))
        self.did = self.db.rows('SELECT id FROM studio_drafts')[0]['id']
        self.body = {'draft_id': self.did, 'expected_version': 1, 'page_index': 0, 'style': 'sage'}

    def tearDown(self):
        self.env.stop()
        self.temp.cleanup()

    def start(self):
        self.service.save_settings({'enabled': True})
        return self.service.start(self.body)['job']

    def test_default_disabled_and_read_only_routes_never_generate(self):
        self.assertFalse(self.service.settings()['enabled'])
        with self.assertRaises(ValueError):
            self.service.start(self.body)
        self.service.listing(self.did)
        self.assertEqual(Client.calls, [])
        with self.assertRaises(PublishError):
            route(self.service, {'role': 'viewer'}, 'GET', '/api/studio/image-settings', {}, {})
        with self.assertRaises(PublishError):
            route(self.service, {'role': 'viewer'}, 'POST', '/api/studio/image-start', {}, self.body)

    def test_completed_job_is_persisted_and_applied_once(self):
        job = self.start()
        self.assertEqual(job['status'], 'pending')
        self.assertNotIn('task_id', job)
        result = self.service.refresh({'id': job['id']})
        draft = result['draft']
        self.assertEqual(draft['version'], 2)
        self.assertEqual(draft['status'], 'draft')
        self.assertEqual(result['job']['status'], 'completed')
        mid = draft['content']['pages'][0]['image_id']
        self.assertEqual(self.service.image(mid)[1], PNG)
        self.assertEqual(self.service.refresh({'id': job['id']})['draft']['version'], 2)
        self.assertEqual(len(Client.calls), 2)
        self.assertIn('不要任何文字', Client.calls[0][1]['prompt'])
        self.assertEqual(Client.calls[0][1]['size'], '3:4')
        self.assertEqual(Client.calls[0][1]['n'], 1)

    def test_duplicate_click_and_unknown_never_resubmit(self):
        Client.fail = True
        job = self.start()
        self.assertEqual(job['status'], 'unknown')
        self.assertNotIn('private', job['message'])
        self.service.refresh({'id': job['id']})
        with self.assertRaises(PublishError):
            self.service.start(self.body)
        self.assertEqual(len(Client.calls), 1)
        with self.assertRaises(ValueError):
            self.service.dismiss({'id': job['id']})
        self.service.dismiss({'id': job['id'], 'acknowledged': True})
        Client.fail = False
        self.assertEqual(self.service.start(self.body)['job']['status'], 'pending')

    def test_changed_draft_is_not_overwritten(self):
        job = self.start()
        self.db.execute('UPDATE studio_drafts SET version=version+1 WHERE id=?', (self.did,))
        result = self.service.refresh({'id': job['id']})
        self.assertEqual(result['job']['status'], 'stale')
        self.assertNotIn('draft', result)
        self.assertNotIn('image_id', self.studio.draft(self.did)['draft']['content']['pages'][0])
        self.assertEqual(self.service.image(result['job']['image_id'])[1], PNG)

    def test_only_one_page_of_a_draft_can_generate_at_once(self):
        draft = self.studio.draft(self.did)['draft']
        draft['content']['pages'].append({**draft['content']['pages'][0], 'heading': '第二页'})
        self.db.execute('UPDATE studio_drafts SET content=? WHERE id=?', (json.dumps(draft['content']), self.did))
        self.start()
        with self.assertRaises(PublishError):
            self.service.start({**self.body, 'page_index': 1})
        self.assertEqual(len(Client.calls), 1)

    def test_restart_keeps_task_and_get_does_not_poll(self):
        job = self.start()
        other = StudioImages(self.studio, Client, lambda url: (PNG, 'image/png'))
        self.assertEqual(other.listing(self.did)['jobs'][0]['id'], job['id'])
        self.assertEqual(len(Client.calls), 1)
        self.assertEqual(other.refresh({'id': job['id']})['job']['status'], 'completed')

    def test_processing_throttles_poll_and_failed_result(self):
        job = self.start()
        Client.state = 'processing'
        self.service.refresh({'id': job['id']})
        self.service.refresh({'id': job['id']})
        self.assertEqual(len(Client.calls), 2)
        self.service.polled.clear()
        Client.state = 'failed'
        self.assertEqual(self.service.refresh({'id': job['id']})['job']['status'], 'failed')

    def test_download_failure_does_not_create_another_paid_task(self):
        job = self.start()
        self.service.downloader = lambda url: (_ for _ in ()).throw(ValueError('download failed'))
        with self.assertRaises(ValueError):
            self.service.refresh({'id': job['id']})
        self.assertEqual(self.service.get(job['id'])['status'], 'pending')
        self.service.polled.clear()
        self.service.downloader = lambda url: (PNG, 'image/png')
        self.service.refresh({'id': job['id']})
        self.assertEqual(sum(body is not None for _, body in Client.calls), 1)

    def test_poll_provider_error_is_readable_and_preserves_task(self):
        job = self.start()
        with patch.object(Client, 'request', side_effect=TrackingError('APIMart Key 无效')):
            with self.assertRaisesRegex(ValueError, '原配图任务已保留'):
                self.service.refresh({'id': job['id']})
        self.assertEqual(self.service.get(job['id'])['status'], 'pending')
        self.assertEqual(sum(body is not None for _, body in Client.calls), 1)

    def test_validation_and_provider_url_boundary(self):
        self.service.save_settings({'enabled': True})
        for changed in ({'expected_version': True}, {'page_index': -1}, {'page_index': True}, {'style': 'unknown'}):
            with self.assertRaises((PublishError, ValueError)):
                self.service.start({**self.body, **changed})
        for url in ('http://upload.apimart.ai/a.png', 'https://localhost/a.png',
                    'https://upload.apimart.ai.evil.com/a.png', 'https://user@upload.apimart.ai/a.png',
                    'https://upload.apimart.ai:9000/a.png', 'file:///secret', None):
            with self.subTest(url=url), self.assertRaises(ValueError):
                download_image(url)
        with self.assertRaises(ValueError):
            image_mime(b'<svg><script>alert(1)</script></svg>')
        self.assertEqual(Client.calls, [])


if __name__ == '__main__':
    unittest.main()
