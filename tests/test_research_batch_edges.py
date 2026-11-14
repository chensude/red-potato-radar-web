"""Offline edge regressions for bounded research; never contact provider APIs."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from radar import note_tracking as nt
from radar.database import Database
from radar.opportunities import OpportunityPipeline
from radar.opportunity_research import LIMITS
from radar.worker import Worker


def sample(index):
    return {'id': f'{index:024x}', 'title': '家长会PPT', 'body': '小学家长会PPT与逐字稿',
            'author_id': str(index), 'author_name': '老师' + str(index),
            'comments': 25, 'collects': index, 'likes': 20, 'shares': None,
            'cover': '', 'tags': [], 'images': [], 'note_type': 'normal', 'published_at': None}


class EdgeClient:
    samples = []
    transported = []

    def __init__(self, key, check, progress):
        self.check, self.progress, self.requests = check, progress, 0

    def hit(self, name):
        self.check()
        self.requests += 1
        self.progress(self.requests)  # TikHub checks the cap before opening HTTP.
        EdgeClient.transported.append(name)

    def page(self, source, page, cursor='', session=None, sort='general'):
        self.hit('search')
        return self.samples[:], False, '', {}

    def detail(self, note):
        self.hit('detail')
        return note

    def get(self, endpoint, params):
        self.hit(endpoint)
        return {'comments': [{'id': params['note_id'] + '-c', 'content': '请问多少钱？'}], 'has_more': False}


class EdgeAI:
    payloads = []

    def __init__(self, key, settings, check=lambda: None):
        self.check = check

    def analyze(self, system, user):
        self.check()
        payload = json.loads(user)
        EdgeAI.payloads.append(payload)
        return {'title': '家长会资料', 'target_audience': '小学教师', 'problem': '备课时间不足',
                'product_form': 'PPT与逐字稿', 'summary': '有询价，未核验成交', 'confidence': 'medium',
                'score': {'total': 4}, 'demand_signals': [
                    {'label': '询价', 'evidence_ids': [item['id'] for item in payload['evidence']]}]}


class ResearchBatchEdgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.env = patch.dict(os.environ, {'TIKHUB_API_KEY': 'offline-fixture', 'APIMART_API_KEY': 'offline-fixture'})
        self.env.start()
        self.db = Database(self.root / 'monitor.db')
        self.worker = Worker(self.db, self.root)
        self.pipeline = OpportunityPipeline(self.worker, EdgeClient, EdgeAI)
        self.worker.opportunities = self.pipeline
        self.oid = self.pipeline.create_direction({'title': '家长会方向'})['opportunity']['id']
        EdgeClient.samples = [sample(i) for i in range(1, 5)]
        EdgeClient.transported = []
        EdgeAI.payloads = []

    def tearDown(self):
        self.worker.shutdown()
        self.env.stop()
        self.temp.cleanup()

    def create(self, **overrides):
        return self.pipeline.batch.create({'opportunity_id': self.oid, 'keyword': '家长会PPT', **overrides})

    def execute(self, job):
        self.assertEqual(self.pipeline.queue.get_nowait(), ('research', job['id']))
        try:
            self.pipeline.batch.execute(job['id'])
        finally:
            self.pipeline.queue.task_done()

    def test_read_endpoints_do_not_trigger_provider_calls(self):
        job = self.create()
        self.pipeline.batch.job(job['id'])
        self.pipeline.batch.jobs({'opportunity_id': self.oid})
        self.pipeline.detail(self.oid)
        self.assertEqual(EdgeClient.transported, [])
        self.assertEqual(EdgeAI.payloads, [])

    def test_request_cap_prevents_nineteenth_transport(self):
        class ExcessiveClient(EdgeClient):
            def page(self, *args, **kwargs):
                for _ in range(LIMITS['tikhub_requests'] + 1):
                    self.hit('test-transport')
                raise AssertionError('request cap was not enforced')
        self.pipeline.client_factory = ExcessiveClient
        job = self.create()
        with self.assertRaisesRegex(nt.TrackingError, '请求上限'):
            self.execute(job)
        self.assertEqual(len(EdgeClient.transported), LIMITS['tikhub_requests'])
        self.assertEqual(self.pipeline.batch.job(job['id'])['requests'], LIMITS['tikhub_requests'])
        self.assertEqual(self.db.rows('SELECT requests FROM xhs_runs WHERE id=?', (job['id'],))[0]['requests'], LIMITS['tikhub_requests'])
        self.assertEqual(EdgeAI.payloads, [])

    def test_successful_comment_page_survives_later_transient_failure(self):
        class CommentFailure(EdgeClient):
            def get(self, endpoint, params):
                self.hit(endpoint)
                if params['cursor']:
                    raise nt.TrackingError('第二页临时超时')
                return {'comments': [{'id': 'saved-first-page', 'content': '多少钱？'}],
                        'has_more': True, 'cursor': 'next-page'}
        self.pipeline.client_factory = CommentFailure
        EdgeClient.samples = [sample(1)]
        job = self.create(max_notes=1)
        with self.assertRaisesRegex(ValueError, '未调用 AI'):
            self.execute(job)
        comments = self.db.rows('SELECT id,content FROM xhs_comments')
        self.assertEqual(comments, [{'id': 'saved-first-page', 'content': '多少钱？'}])
        self.assertEqual(len(self.pipeline.detail(self.oid)['opportunity']['notes']), 1)
        self.assertEqual(self.pipeline.batch.job(job['id'])['completed_count'], 0)
        self.assertEqual(EdgeAI.payloads, [])

    def test_keyword_case_reuses_existing_source(self):
        first = self.create(keyword='家长会PPT')
        self.execute(first)
        second = self.create(keyword='家长会ppt')
        self.execute(second)
        self.assertEqual(self.pipeline.batch.job(second['id'])['status'], 'done')
        sources = self.db.rows("SELECT id FROM xhs_sources WHERE kind='keyword' AND keyword=? COLLATE NOCASE", ('家长会PPT',))
        self.assertEqual(len(sources), 1)

    def test_failed_current_sample_is_not_reintroduced_as_a_prior_source(self):
        class OneCommentFailure(EdgeClient):
            def get(self, endpoint, params):
                if params['note_id'] == sample(2)['id']:
                    self.hit(endpoint)
                    raise nt.TrackingError('这个样本评论不可用')
                return super().get(endpoint, params)
        self.pipeline.client_factory = OneCommentFailure
        EdgeClient.samples = [sample(1), sample(2)]
        job = self.create(max_notes=2)
        self.execute(job)
        coverage = self.pipeline.detail(self.oid)['opportunity']['analysis']['coverage']
        self.assertEqual(coverage['completed'], 1)
        self.assertEqual(coverage['prior_sources'], 0)
        self.assertEqual([item['id'] for item in EdgeAI.payloads[-1]['notes']], [sample(1)['id']])
        self.assertEqual(coverage['total_linked_sources'], 2)
        self.assertTrue(coverage['truncated'])

    def test_bounded_aggregate_reports_excluded_prior_sources(self):
        for offset in (0, 10, 20):
            EdgeClient.samples = [sample(index + offset) for index in range(1, 5)]
            job = self.create()
            self.execute(job)
        detail = self.pipeline.detail(self.oid)['opportunity']
        coverage = detail['analysis']['coverage']
        self.assertEqual(len(detail['notes']), 12)
        self.assertEqual(coverage['total_linked_sources'], 12)
        self.assertTrue(coverage['truncated'])
        self.assertEqual(set(coverage['note_ids']), {note['id'] for note in EdgeAI.payloads[-1]['notes']})
        self.assertLess(len(coverage['note_ids']), coverage['total_linked_sources'])

    def test_first_batch_coverage_is_not_marked_truncated(self):
        job = self.create()
        self.execute(job)
        coverage = self.pipeline.detail(self.oid)['opportunity']['analysis']['coverage']
        self.assertEqual(coverage['total_linked_sources'], 4)
        self.assertFalse(coverage['truncated'])

    def test_comments_are_capped_and_deduplicated_before_ai(self):
        class ManyComments(EdgeClient):
            def get(self, endpoint, params):
                self.hit(endpoint)
                values = [{'id': f'c{index}', 'content': f'第{index}条询价'} for index in range(130)]
                return {'comments': values + values, 'has_more': True, 'cursor': 'ignored-after-cap'}
        self.pipeline.client_factory = ManyComments
        EdgeClient.samples = [sample(1)]
        job = self.create(max_notes=1)
        self.execute(job)
        self.assertEqual(self.pipeline.batch.job(job['id'])['comment_count'], 100)
        self.assertEqual(len(self.db.rows('SELECT id FROM xhs_comments')), 100)
        self.assertEqual(len(EdgeAI.payloads[0]['evidence']), 100)
        self.assertEqual(EdgeClient.transported.count('get_note_comments'), 1)

    def test_restart_interrupts_all_job_mirrors_without_billable_requeue(self):
        job = self.create()
        fresh = OpportunityPipeline(self.worker, EdgeClient, EdgeAI)
        fresh.stop_event.set()  # The new thread exits without doing any work.
        fresh.start()
        fresh.shutdown()
        for table in ('opportunity_research_jobs', 'opportunity_jobs', 'xhs_runs'):
            self.assertEqual(self.db.rows(f'SELECT status FROM {table} WHERE id=?', (job['id'],))[0]['status'], 'interrupted')
        self.assertTrue(fresh.queue.empty())
        self.assertEqual(EdgeClient.transported, [])
        self.assertEqual(EdgeAI.payloads, [])


if __name__ == '__main__':
    unittest.main()
