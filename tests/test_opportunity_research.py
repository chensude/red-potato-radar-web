import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from radar.database import Database
from radar.worker import Worker
from radar.opportunities import OpportunityPipeline
from radar.opportunity_research import select_samples, LIMITS
from radar import note_tracking as nt


def note(index, author=None, title='家长会PPT资料', comments=20):
    return {'id': f'{index:024x}', 'title': title, 'body': '小学家长会PPT与逐字稿',
            'author_id': str(author or index), 'author_name': '老师'+str(author or index),
            'comments': comments, 'collects': index, 'likes': index*3, 'shares': None,
            'cover': 'https://sns-img.xhscdn.com/cover.png', 'tags': [], 'images': [], 'note_type': 'normal', 'published_at': None}


class Client:
    notes = [note(i) for i in range(1, 21)]
    fail_ids = set()
    def __init__(self, key, check, progress):
        self.check, self.progress, self.requests = check, progress, 0
    def hit(self):
        self.check(); self.requests += 1; self.progress(self.requests)
    def page(self, source, page, cursor='', session=None, sort='general'):
        self.hit()
        return self.notes[:], False, '', {}
    def detail(self, value):
        self.hit()
        if value['id'] in self.fail_ids:
            raise nt.TrackingError('详情获取失败')
        return value
    def get(self, endpoint, params):
        self.hit()
        return {'comments': [{'id': params['note_id']+'c', 'content': '多少钱，怎么买？',
                              'user': {'nickname': '需求用户'}}], 'has_more': False}


class AI:
    last_payload = None
    fail = False
    def __init__(self, key, cfg, check=lambda: None):
        self.check = check
    def analyze(self, system, user):
        self.check()
        if self.fail:
            raise nt.TrackingError('模拟 AI 不可用')
        data = json.loads(user); AI.last_payload = data
        return {'title': 'AI建议标题', 'target_audience': '小学班主任', 'problem': '准备会议时间少',
                'product_form': 'PPT与逐字稿', 'summary': '有询价信号，成交尚未核验',
                'confidence': 'medium', 'score': {'total': 4},
                'demand_signals': [{'label': '明确询价', 'evidence_ids': [e['id'] for e in data['evidence']]+['comment:fake']}],
                'package': ['PPT', '逐字稿'], 'risks': ['没有成交数据']}


class BatchResearchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.env = patch.dict(os.environ, {'TIKHUB_API_KEY': 'test', 'APIMART_API_KEY': 'test'})
        self.env.start()
        self.db = Database(self.root/'monitor.db')
        self.worker = Worker(self.db, self.root)
        self.pipeline = OpportunityPipeline(self.worker, Client, AI)
        self.worker.opportunities = self.pipeline
        self.oid = self.pipeline.create_direction({'title': '我的家长会方向'})['opportunity']['id']
        AI.fail = False; AI.last_payload = None
        Client.fail_ids = set(); Client.notes = [note(i) for i in range(1, 21)]
    def tearDown(self):
        self.worker.shutdown(); self.env.stop(); self.tmp.cleanup()
    def create(self, **changes):
        return self.pipeline.batch.create({'opportunity_id': self.oid, 'keyword': '家长会PPT', **changes})
    def run_job(self, job):
        task = self.pipeline.queue.get_nowait()
        self.assertEqual(task, ('research', job['id']))
        try:
            self.pipeline.batch.execute(job['id'])
        finally:
            self.pipeline.queue.task_done()

    def test_batch_persists_actual_coverage_and_one_aggregate(self):
        job = self.create(); self.run_job(job)
        result = self.pipeline.batch.job(job['id'])
        self.assertEqual(result['status'], 'done')
        self.assertEqual(result['sample_count'], 20)
        self.assertEqual(result['completed_count'], 4)
        self.assertEqual(result['comment_count'], 4)
        self.assertEqual(result['requests'], 9)
        self.assertEqual(result['ai_calls'], 1)
        self.assertLessEqual(result['requests'], LIMITS['tikhub_requests'])
        detail = self.pipeline.detail(self.oid)['opportunity']
        self.assertEqual(detail['title'], '我的家长会方向')
        self.assertEqual(len(detail['notes']), 4)
        self.assertTrue(detail['notes'][0]['cover'])
        self.assertEqual(detail['evidence_count'], 4)
        self.assertNotIn('comment:fake', json.dumps(detail['analysis']))
        self.assertEqual(len(AI.last_payload['notes']), 4)

    def test_selection_is_relevant_deduplicated_and_author_diverse(self):
        samples = [note(1, 'same', comments=100), note(2, 'same', comments=99), note(3, 'other', comments=1)]
        unrelated = note(4, title='猫咪'); unrelated['body'] = '宠物日常'
        picked = select_samples(samples+[samples[0], unrelated], '家长会PPT', 2)
        self.assertEqual([p['note']['id'] for p in picked], [note(1)['id'], note(3)['id']])
        self.assertTrue(all('匹配关键词' in item['reason'] for item in picked))

    def test_duplicate_submission_reuses_inflight_and_validates_caps(self):
        first = self.create()
        self.assertEqual(self.create()['id'], first['id'])
        self.assertEqual(self.pipeline.queue.qsize(), 1)
        for invalid in ({'max_notes': 5}, {'search_count': 100}, {'max_notes': True}, {'keyword': ''}):
            with self.assertRaises(ValueError):
                self.create(**invalid)

    def test_partial_failure_does_not_fabricate_completed_samples(self):
        Client.fail_ids = {note(20)['id']}
        job = self.create(); self.run_job(job)
        result = self.pipeline.batch.job(job['id'])
        self.assertEqual(result['selected_count'], 4)
        self.assertEqual(result['completed_count'], 3)
        self.assertEqual(len(result['warnings']), 1)
        self.assertEqual(len(self.pipeline.detail(self.oid)['opportunity']['notes']), 3)

    def test_no_relevant_notes_does_not_call_ai(self):
        Client.notes = [{**note(1, title='宠物'), 'body': '猫猫日常'}]
        job = self.create()
        with self.assertRaisesRegex(ValueError, '未调用 AI'):
            self.run_job(job)
        self.assertIsNone(AI.last_payload)
        self.assertEqual(self.pipeline.batch.job(job['id'])['ai_calls'], 0)

    def test_ai_error_preserves_samples_and_existing_analysis(self):
        self.db.execute("UPDATE opportunities SET problem='已有分析' WHERE id=?", (self.oid,))
        AI.fail = True
        job = self.create()
        with self.assertRaises(nt.TrackingError):
            self.run_job(job)
        detail = self.pipeline.detail(self.oid)['opportunity']
        self.assertEqual(detail['problem'], '已有分析')
        self.assertEqual(len(detail['notes']), 4)
        self.assertEqual(len(self.db.rows('SELECT * FROM xhs_comments')), 4)

    def test_next_batch_reconsiders_previous_evidence_without_overwriting_plan(self):
        self.pipeline.save_plan({'id': self.oid, 'expected_version': 1, 'plan': {'audience': '我的自定义人群'}})
        first = self.create(); self.run_job(first)
        Client.notes = [note(i) for i in range(21, 25)]
        second = self.create(); self.run_job(second)
        detail = self.pipeline.detail(self.oid)['opportunity']
        self.assertEqual(len(detail['notes']), 8)
        self.assertEqual(detail['plan']['audience'], '我的自定义人群')
        self.assertEqual(len(AI.last_payload['notes']), 8)
        self.assertEqual(detail['analysis']['coverage']['prior_sources'], 4)

    def test_restart_marks_interrupted_without_requeue(self):
        job = self.create()
        fresh = OpportunityPipeline(self.worker, Client, AI)
        fresh.batch.interrupt_pending()
        self.assertEqual(fresh.batch.job(job['id'])['status'], 'interrupted')
        self.assertTrue(fresh.queue.empty())


if __name__ == '__main__':
    unittest.main()
