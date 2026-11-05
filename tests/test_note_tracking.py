import io
import json
import os
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

from radar import accounts, note_tracking as nt, security
from radar.database import Database
from radar.timeutil import now, stamp
from radar.web import Application
from radar.worker import Worker

N1, N2, AUTHOR = 'a' * 24, 'b' * 24, 'c' * 24


def fixture(nid=N1, likes=10, **changes):
    return nt.normalize({'note_id': nid, 'title': '英语演讲选题', 'desc': '可参考的内容',
                         'user': {'user_id': AUTHOR, 'nickname': '同行'},
                         'interact_info': {'liked_count': likes, 'collected_count': 5, 'comment_count': 2}, **changes})


class FakeClient:
    likes = 10
    page_error = None
    detail_error = None
    duplicate = False
    listing = True
    seen_calls = []

    def __init__(self, key, check, progress):
        self.check, self.progress, self.requests = check, progress, 0

    def count(self):
        self.check()
        self.requests += 1
        self.progress(self.requests)

    def page(self, source, page, cursor, session, sort):
        self.count()
        self.seen_calls.append((source['kind'], page, cursor, dict(session), sort))
        if self.page_error:
            raise self.page_error
        notes = [fixture(likes=self.likes)] if self.listing else []
        if self.duplicate and notes:
            notes.append(notes[0])
        return notes, False, '', {}

    def detail(self, note):
        self.count()
        if self.detail_error:
            raise self.detail_error
        return fixture(note['id'], self.likes)


class TrackingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.db = Database(self.root / 'monitor.db')
        self.tracker = nt.NoteTracker(self.db, self.root, FakeClient)
        self.env = patch.dict(os.environ, {'TIKHUB_API_KEY': ''})
        self.env.start()
        FakeClient.likes, FakeClient.page_error, FakeClient.detail_error = 10, None, None
        FakeClient.duplicate, FakeClient.listing, FakeClient.seen_calls = False, True, []

    def tearDown(self):
        self.tracker.shutdown()
        self.env.stop()
        self.temp.cleanup()

    def settings(self, **changes):
        return self.tracker.save_config({**nt.DEFAULTS, 'api_key': 'fixture-private-key', **changes})

    def blogger(self, **changes):
        return accounts.save(self.db, 'competitor', {'name': '同行', 'profile_url': 'https://www.xiaohongshu.com/user/profile/' + AUTHOR, **changes})

    def collect(self, mode='all'):
        run = self.tracker.submit(mode)
        task = self.tracker.queue.get_nowait()
        try:
            self.tracker.run(*task)
        finally:
            self.tracker.active = None
            self.tracker.queue.task_done()
        return self.db.rows('SELECT * FROM xhs_runs WHERE id=?', (run['id'],))[0]

    def test_blogger_and_keyword_dedupe_shared_metrics_refresh_across_runs(self):
        self.settings()
        self.blogger()
        self.tracker.save_source({'keyword': '英语演讲'})
        FakeClient.duplicate = True
        first = self.collect()
        self.assertEqual((first['added'], first['refreshed'], first['requests']), (1, 0, 3))
        self.assertEqual(len(self.db.rows('SELECT * FROM xhs_note_sources')), 2)
        self.assertEqual(len(self.db.rows('SELECT * FROM xhs_note_metrics')), 1)
        FakeClient.likes = 99
        second = self.collect()
        self.assertEqual((second['added'], second['refreshed']), (0, 1))
        result = nt.list_notes(self.db, {})['notes'][0]
        self.assertEqual((result['likes'], result['delta_likes']), (99, 89))
        self.assertEqual(len(nt.note_detail(self.db, N1)['metrics']), 2)
        # Missing values remain unknown; decreases are retained.
        FakeClient.likes = 4
        self.collect()
        self.assertEqual(nt.list_notes(self.db, {})['notes'][0]['delta_likes'], -95)

    def test_recent_notes_not_in_listing_still_refresh_and_failures_keep_history(self):
        self.settings()
        self.tracker.save_source({'keyword': '英语'})
        self.collect()
        FakeClient.likes, FakeClient.listing = 50, False
        self.collect()
        self.assertEqual(nt.list_notes(self.db, {})['notes'][0]['likes'], 50)
        FakeClient.detail_error = nt.TrackingError('模拟不可用')
        failed = self.collect()
        self.assertEqual(failed['status'], 'partial')
        self.assertEqual(len(nt.note_detail(self.db, N1)['metrics']), 2)
        self.assertEqual(nt.note_detail(self.db, N1)['note']['detail_error'], '模拟不可用')

    def test_key_stored_privately_config_does_not_echo_it_and_bad_save_is_atomic(self):
        result = self.settings(enabled=True)
        self.assertTrue(result['key_saved'])
        self.assertNotIn('fixture-private-key', json.dumps(result))
        self.assertNotIn('fixture-private-key', json.dumps(self.db.settings()))
        self.assertNotIn('fixture-private-key', json.dumps(self.db.rows('SELECT * FROM logs')))
        self.assertEqual(self.tracker.key_path.read_text(encoding='utf-8'), 'fixture-private-key')
        with self.assertRaises(ValueError):
            self.settings(limit=0, api_key='replacement-key-value')
        self.assertEqual(self.tracker.key(), 'fixture-private-key')
        with self.assertRaises(ValueError):
            self.settings(api_key='', clear_key=True, enabled=True)
        self.settings(api_key='', clear_key=True, enabled=False)
        self.assertFalse(self.tracker.key_path.exists())

    def test_schedule_persisted_no_restart_catchup_storm_and_paused_sources_excluded(self):
        self.settings(enabled=True)
        self.blogger(status='paused')
        self.blogger(name='关注中的博主',profile_url='https://www.xiaohongshu.com/user/profile/'+'d'*24)
        self.tracker.save_source({'keyword': '有效来源'})
        start = now()
        self.assertIsNone(self.tracker.schedule_tick(start))
        due = start + timedelta(hours=25)
        run = self.tracker.schedule_tick(due)
        self.assertEqual(run['status'], 'queued')
        self.assertIsNone(self.tracker.schedule_tick(due))
        cfg = nt.config(Database(self.db.path))
        self.assertGreater(cfg['next_at'], stamp(due))
        task = self.tracker.queue.get_nowait()
        self.assertEqual(len(task[1]), 1)
        self.assertEqual(task[1][0]['kind'], 'blogger')
        self.tracker.run(*task)
        self.tracker.active = None
        self.tracker.queue.task_done()

    def test_cancel_duplicate_submit_and_fatal_failures_do_not_damage_product_data(self):
        self.settings()
        self.tracker.save_source({'keyword': '英语'})
        self.db.add_pending('d' * 24)
        run = self.tracker.submit()
        with self.assertRaises(ValueError):
            self.tracker.submit()
        self.tracker.cancel_event.set()
        task = self.tracker.queue.get_nowait()
        self.tracker.run(*task)
        self.tracker.active = None
        self.tracker.queue.task_done()
        self.assertEqual(self.db.rows('SELECT status FROM xhs_runs WHERE id=?', (run['id'],))[0]['status'], 'cancelled')
        FakeClient.page_error = nt.TrackingError('模拟额度不足', True)
        failed = self.collect()
        self.assertEqual(failed['status'], 'partial')
        self.assertEqual(len(self.db.rows('SELECT * FROM products')), 1)
        self.assertFalse(self.db.rows('SELECT * FROM xhs_notes'))

    def test_partial_detail_keeps_list_data_and_exposes_failure(self):
        self.settings()
        self.tracker.save_source({'keyword': '英语'})
        FakeClient.detail_error = nt.TrackingError('详情暂不可用')
        result = self.collect()
        self.assertEqual(result['status'], 'partial')
        note = nt.note_detail(self.db, N1)['note']
        self.assertEqual(note['title'], '英语演讲选题')
        self.assertIsNone(note['detail_at'])
        self.assertEqual(note['detail_error'], '详情暂不可用')

    def test_normalize_missing_counts_types_media_and_nested_cards(self):
        note = nt.normalize({'id': N1, 'note_card': {'title': '图文', 'interact_info': {'liked_count': '1,234', 'comment_count': '1.2万'},
            'image_list': [{'url_default': 'http://sns-img.xhscdn.com/test.jpg'}, {'url': 'javascript:alert(1)'}, {'url':'https://evil.example/1.jpg'}]}})
        self.assertEqual(note['likes'], 1234)
        self.assertIsNone(note['comments'])
        self.assertIsNone(note['collects'])
        self.assertEqual(note['images'], ['https://sns-img.xhscdn.com/test.jpg'])
        self.assertIsNone(nt.normalize({'id': 'not-a-note-id'}))
        self.assertIsNone(nt.integer(True))

    def test_api_adapter_preserves_sessions_cursors_and_rejects_success_wrapped_errors(self):
        client = nt.TikHub('fixture-private-key', lambda: None, lambda n: None)
        response = {'notes': [{'note_id': N1, 'cursor': 'next-one'}], 'has_more': True}
        with patch.object(client, 'get', return_value=response) as get:
            notes, more, cursor, session = client.page({'kind': 'blogger', 'profile_url': 'https://www.xiaohongshu.com/user/profile/'+AUTHOR}, 1)
            self.assertTrue(more)
            self.assertEqual(cursor, 'next-one')
            self.assertEqual(get.call_args.args[1], {'user_id': AUTHOR, 'cursor': ''})
        with patch.object(client, 'get', return_value={'items': [], 'has_more': False}) as get:
            client.page({'kind':'keyword','keyword':'英语'}, 2, session={'search_id':'first-search'}, sort='collect_descending')
            self.assertEqual(get.call_args.args[1]['search_id'], 'first-search')
            self.assertEqual(get.call_args.args[1]['sort_type'], 'collect_descending')
        with patch.object(client, 'get', return_value={'items': [{'unexpected_id':'bad'}]}):
            with self.assertRaises(nt.TrackingError):
                client.page({'kind':'keyword','keyword':'英语'}, 1)
        with patch.object(client,'get',return_value=[{'note':{'id':N1,'title':'图文','cover':{'url_list':['https://sns-img.xhscdn.com/cover.jpg']},'timestamp':1785580800}}]):
            detail=client.detail({'id':N1})
            self.assertTrue(detail['cover'].endswith('cover.jpg'))
            self.assertIsNotNone(detail['published_at'])
        self.assertEqual(nt.unwrap({'code': 200, 'data': {'success': True, 'data': response}}), response)
        for value in ({'code':200,'data':None}, {'code':200,'data':{'success':False}}, {'code':403,'data':response}):
            with self.assertRaises(nt.TrackingError):
                nt.unwrap(value)
        client.requests = nt.MAX_REQUESTS
        with self.assertRaises(nt.TrackingError):
            client.get('search_notes', {})

    def test_sources_filtering_pagination_reopen_migration_and_product_preservation(self):
        self.settings(details=False)
        self.blogger()
        self.tracker.save_source({'keyword':'英语'})
        self.collect()
        keyword = [s for s in nt.sources(self.db) if s['kind']=='keyword'][0]
        self.assertEqual(nt.list_notes(self.db, {'source':str(keyword['id']),'q':'演讲'})['total'], 1)
        self.assertEqual(nt.list_notes(self.db, {'q':'不匹配'})['total'], 0)
        self.tracker.delete_source(keyword['id'])
        self.assertEqual(nt.list_notes(Database(self.db.path), {})['total'], 1)
        self.assertEqual(len(nt.note_detail(self.db, N1)['sources']), 1)


class TrackingAccessTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.db = Database(self.root / 'monitor.db')
        for name, role in [('admin','admin'),('reader','viewer')]:
            self.db.execute('INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)', (name,'unused',role,stamp()))
        self.token,self.csrf = security.create_session(self.db, 1)
        self.reader,self.reader_csrf = security.create_session(self.db, 2)
        self.worker = Worker(self.db,self.root)
        self.app = Application(self.db,self.worker,self.root,self.root)

    def tearDown(self):
        self.worker.shutdown()
        self.temp.cleanup()

    def request(self,path,body=None,token=None,csrf=None,origin=None):
        data=json.dumps(body or {}).encode()
        env={'REQUEST_METHOD':'POST' if body is not None else 'GET','PATH_INFO':'/api/xhs/'+path,'QUERY_STRING':'',
             'CONTENT_TYPE':'application/json','CONTENT_LENGTH':str(len(data)),'wsgi.input':io.BytesIO(data),
             'HTTP_HOST':'localhost:8765','wsgi.url_scheme':'http','HTTP_COOKIE':'radar_session='+(self.token if token is None else token),
             'HTTP_X_CSRF_TOKEN':self.csrf if csrf is None else csrf}
        if origin: env['HTTP_ORIGIN']=origin
        result={}
        def start(status,headers): result['status']=int(status.split()[0])
        result['body']=json.loads(b''.join(self.app(env,start)))
        return result

    def test_admin_only_writes_csrf_origin_and_no_secret_reads(self):
        self.assertEqual(self.request('status',token='')['status'],401)
        self.assertEqual(self.request('status',token=self.reader)['body']['config'],None)
        self.assertEqual(self.request('ai-settings',token=self.reader)['status'],403)
        self.assertEqual(self.request('reports',token=self.reader)['status'],200)
        for path,body in [('ai-settings',{}),('ai-models',{}),('research',{'keyword':'英语'}),('report-retry',{'id':'a'*24}),('settings',{}),('source-save',{'keyword':'英语'}),('source-delete',{'id':1}),('collect',{}),('cancel',{})]:
            self.assertEqual(self.request(path,body,token=self.reader,csrf=self.reader_csrf)['status'],403)
            self.assertEqual(self.request(path,body,csrf='wrong')['status'],403)
            self.assertEqual(self.request(path,body,origin='https://evil.example')['status'],403)
        result=self.request('settings',{**nt.DEFAULTS,'api_key':'fixture-private-key'})
        self.assertEqual(result['status'],200)
        self.assertNotIn('fixture-private-key',json.dumps(self.request('status')))
        self.assertEqual(self.request('source-save',{'keyword':'英语'})['status'],200)
        self.assertEqual(self.request('notes',token=self.reader)['status'],200)
        with patch('radar.note_tracking.TikHub.get') as network:
            self.request('status')
            self.request('notes')
            network.assert_not_called()


if __name__ == '__main__':
    unittest.main()
