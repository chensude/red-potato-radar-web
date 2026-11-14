import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from radar.database import Database
from radar.worker import Worker
from radar import opportunities as op


NOTE_ID = '6a07a54b0000000007022849'


class Client:
    def __init__(self, key, check, progress):
        self.check, self.progress, self.requests = check, progress, 0

    def get(self, endpoint, params):
        self.check(); self.requests += 1; self.progress(self.requests)
        if endpoint == 'get_image_note_detail':
            return {'result': {'item': {'note': {'note_id': NOTE_ID, 'title': '上完这场家长会，很多家长都沉默了',
                'desc': '20页PPT，有发言稿、通知文案、会后总结和教案。',
                'user': {'id': 'a'*24, 'nickname': '星星老师做课件'},
                'interact_info': {'liked_count': 1118, 'collected_count': 1361, 'comment_count': 50},
                'tags': ['家长会PPT', '班主任必备']}}}}
        if endpoint == 'get_note_comments':
            return {'comments': [
                {'id': 'c1', 'content': '怎么获取课件', 'user': {'nickname': '用户甲'}, 'like_count': 3},
                {'id': 'c2', 'content': '求电子版', 'user': {'nickname': '用户乙'}},
                {'id': 'c3', 'content': '这是几年级的', 'user': {'nickname': '用户丙'}},
                {'id': 'c4', 'content': '这PPT是完整的吗？', 'user': {'nickname': '用户丁'}},
                {'id': 'c5', 'content': '这个ppt有吗？', 'user': {'nickname': '用户戊'}},
                {'id': 'c6', 'content': '你好，这个课件对应的有逐字稿吗？', 'user': {'nickname': '用户己'}},
                {'id': 'c7', 'content': '你好我想要课件，怎么拍', 'user': {'nickname': '用户庚'}},
                {'id': 'c8', 'content': '怎么购买', 'user': {'nickname': '用户辛'}}],
                'has_more': False, 'cursor': {'cursor': '', 'index': 8}}
        raise AssertionError(endpoint)


class AI:
    def __init__(self, key, cfg, check=lambda: None, on_usage=lambda value: None):
        self.check = check

    def analyze(self, system, user):
        self.check(); data = json.loads(user)
        ids = [e['id'] for e in data['evidence'] if e['kind'] == 'comment']
        return {'title': '小学期中期末家长会完整资料包', 'target_audience': '需要快速准备家长会的小学班主任',
            'problem': '时间紧、不知道讲什么，希望下载后稍改即可使用',
            'product_form': '家长会一站式可编辑资料包',
            'package': ['PPT', '逐字稿', '通知文案', '会后总结', '教案'],
            'hook': '以家长被触动的结果吸引点击',
            'demand_signals': [{'label': '获取与购买', 'evidence_ids': ids}],
            'score': {'total': 7.5, 'demand': 2.2, 'purchase_intent': 2.1, 'content_signal': 2.2, 'validation': 1},
            'confidence': 'high', 'search_keywords': ['期末家长会PPT', '家长会逐字稿'],
            'risks': ['缺少价格、近期销量和多账号验证'], 'next_actions': ['再找两个不同账号验证'],
            'summary': '需求明确，但仍需销量与多来源验证。'}


class OpportunityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.env = patch.dict(os.environ, {'TIKHUB_API_KEY': 'fixture-tikhub', 'APIMART_API_KEY': 'fixture-ai'})
        self.env.start()
        self.db = Database(self.root/'monitor.db')
        self.worker = Worker(self.db, self.root)
        self.pipeline = op.OpportunityPipeline(self.worker, Client, AI)
        self.worker.opportunities = self.pipeline

    def tearDown(self):
        self.worker.shutdown(); self.env.stop(); self.temp.cleanup()

    def test_full_link_is_canonicalized_without_share_tokens(self):
        value = op.resolve_note_link('看看 https://www.xiaohongshu.com/explore/'+NOTE_ID+'?xsec_token=secret&xsec_source=app_share')
        self.assertEqual(value, {'source_url': 'https://www.xiaohongshu.com/explore/'+NOTE_ID, 'note_id': NOTE_ID})

    def test_short_link_only_follows_validated_redirect(self):
        with patch.object(op.profile_links, 'redirect_location', return_value='https://www.xiaohongshu.com/explore/'+NOTE_ID+'?secret=1'):
            value = op.resolve_note_link('https://xhslink.cn/o/4OT8KJTqrxU')
        self.assertEqual(value['note_id'], NOTE_ID)
        self.assertNotIn('secret', value['source_url'])

    def test_comment_parser_and_single_note_confidence_cap(self):
        comments = op.normalize_comments({'data': {'comments': [{'id': '1', 'content': '求电子版', 'like_count': '2'}]}}, NOTE_ID)
        self.assertEqual(comments[0]['content'], '求电子版')
        self.assertEqual(comments[0]['likes'], 2)
        result = op.validate_analysis(AI('', {}).analyze('', json.dumps({'evidence': [], 'note': {}})), set())
        self.assertEqual(result['confidence'], 'medium')
        self.assertEqual(result['demand_signals'], [])

    def test_link_to_ai_candidate_to_approved_asset(self):
        job = self.pipeline.create({'share_text': 'https://www.xiaohongshu.com/explore/'+NOTE_ID+'?tracking=private'})
        queued = self.pipeline.queue.get_nowait()
        try:
            self.pipeline.execute(queued)
        finally:
            self.pipeline.queue.task_done()
        job = self.pipeline.job(job['id'])
        self.assertEqual(job['status'], 'done')
        self.assertEqual(job['requests'], 2)
        self.assertNotIn('private', json.dumps(job))
        result = self.pipeline.listing({'status': 'candidate'})['opportunities'][0]
        self.assertEqual(result['title'], '小学期中期末家长会完整资料包')
        self.assertEqual((result['score'], result['source_count'], result['evidence_count']), (7.5, 1, 8))
        self.assertEqual(result['confidence'], 'medium')
        detail = self.pipeline.detail(result['id'])['opportunity']
        self.assertEqual(len(detail['notes']), 1)
        self.assertEqual(len([e for e in detail['evidence'] if e['kind'] == 'comment']), 8)
        self.pipeline.set_status({'id': result['id'], 'status': 'approved'})
        self.assertEqual(self.pipeline.listing({'status': 'approved'})['opportunities'][0]['id'], result['id'])
        self.worker.discovery.put_product({'key': 'benchmark-1', 'item_id': 'b'*24, 'title': '家长会PPT对标商品',
            'shop_name': '资料店', 'url': 'https://www.xiaohongshu.com/goods-detail/'+'b'*24, 'tags': []})
        self.pipeline.link_product({'id': result['id'], 'key': 'benchmark-1'})
        linked = self.pipeline.detail(result['id'])['opportunity']['products'][0]
        self.assertEqual((linked['product_id'], linked['title']), ('b'*24, '家长会PPT对标商品'))
        self.assertEqual(self.db.rows('SELECT COUNT(*) n FROM products')[0]['n'], 0)

    def test_share_url_is_used_transiently_and_never_persisted(self):
        class InspectingClient(Client):
            calls = []
            def get(self, endpoint, params):
                self.calls.append((endpoint, dict(params)))
                return super().get(endpoint, params)

        self.pipeline.client_factory = InspectingClient
        share = 'https://xhslink.cn/o/4OT8KJTqrxU'
        with patch.object(op, 'resolve_note_link', return_value={
                'source_url': 'https://www.xiaohongshu.com/explore/' + NOTE_ID,
                'note_id': NOTE_ID}):
            job = self.pipeline.create({'share_text': share})
        queued = self.pipeline.queue.get_nowait()
        try:
            self.pipeline.execute(queued)
        finally:
            self.pipeline.queue.task_done()
        self.assertEqual(InspectingClient.calls[0][1], {'share_text': share})
        self.assertEqual(InspectingClient.calls[1][1]['share_text'], share)
        self.assertNotIn(share, json.dumps(self.pipeline.job(job['id']), ensure_ascii=False))
        self.assertNotIn(share, json.dumps(self.db.rows('SELECT * FROM opportunity_jobs'), ensure_ascii=False))


if __name__ == '__main__':
    unittest.main()
