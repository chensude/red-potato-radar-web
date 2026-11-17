import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from radar.database import Database
from radar.worker import Worker
from radar import opportunities as op
from radar.publishing import PublishError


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

    def execute_one(self, **extra):
        job = self.pipeline.create({'share_text': 'https://www.xiaohongshu.com/explore/' + NOTE_ID, **extra})
        queued = self.pipeline.queue.get_nowait()
        try:
            self.pipeline.execute(queued)
        finally:
            self.pipeline.queue.task_done()
        return self.pipeline.detail(self.pipeline.job(job['id'])['opportunity_id'])['opportunity']

    def test_manual_direction_has_no_invented_evidence_or_scores(self):
        item = self.pipeline.create_direction({'title': ' 家长会 PPT '})['opportunity']
        self.assertEqual(item['title'], '家长会 PPT')
        self.assertIsNone(item['score'])
        self.assertIsNone(item['analysis']['score']['total'])
        self.assertEqual((item['source_count'], item['evidence_count'], item['pending_count'], item['published_count']), (0, 0, 0, 0))
        self.assertEqual((item['notes'], item['test_notes'], item['evidence'], item['products']), ([], [], [], []))
        self.assertEqual(item['plan']['decision'], 'untested')
        self.assertEqual(item['plan']['checklist'], {'sample': False, 'rights': False, 'delivery': False})
        for title in (None, True, '', ' ', 'x'*161, 'bad\x00title'):
            with self.subTest(title=title), self.assertRaises(ValueError):
                self.pipeline.create_direction({'title': title})

    def test_old_image_list_repairs_direction_cover_without_recollecting_or_writes(self):
        item=self.execute_one()
        url='https://sns-img.xhscdn.com/saved-slide.jpg'
        self.db.execute('UPDATE xhs_notes SET cover=?,images=? WHERE id=?',('',json.dumps([{'urlDefault':url}]),NOTE_ID))
        before=self.db.rows('SELECT * FROM xhs_notes WHERE id=?',(NOTE_ID,))[0]
        with patch('radar.note_tracking.TikHub.get') as network,patch('radar.research.APIMart.analyze') as ai:
            listed=self.pipeline.listing({})['opportunities'][0]
            detail=self.pipeline.detail(item['id'])['opportunity']
            network.assert_not_called();ai.assert_not_called()
        self.assertEqual(listed['cover'],url)
        self.assertEqual(listed['cover_candidates'][0],{'url':url,'kind':'note','source_id':NOTE_ID})
        self.assertEqual(detail['notes'][0]['cover'],url)
        self.assertEqual(detail['notes'][0]['images'],[url])
        self.assertEqual(detail['source_count'],item['source_count'])
        self.assertEqual(self.db.rows('SELECT * FROM xhs_notes WHERE id=?',(NOTE_ID,))[0],before)

    def test_missing_source_cover_can_use_existing_benchmark_picture(self):
        item=self.execute_one()
        url='https://sns-img.xhscdn.com/benchmark.jpg'
        self.worker.discovery.put_product({'key':'cover-product','item_id':'b'*24,'title':'对标课件','cover':url,'tags':[]})
        self.pipeline.link_product({'id':item['id'],'key':'cover-product'})
        listed=self.pipeline.listing({})['opportunities'][0]
        self.assertEqual(listed['cover'],url)
        self.assertEqual(listed['cover_candidates'][0]['kind'],'product')
        self.db.execute('UPDATE xhs_notes SET images=? WHERE id=?',
                        (json.dumps([f'https://sns-img.xhscdn.com/page-{i}.jpg' for i in range(30)]),NOTE_ID))
        candidates=self.pipeline.listing({})['opportunities'][0]['cover_candidates']
        self.assertLessEqual(len(candidates),12)
        self.assertTrue(any(candidate['kind']=='product' for candidate in candidates))

    def test_no_cover_stays_explicitly_missing_and_bad_legacy_json_does_not_break_listing(self):
        item=self.execute_one()
        self.db.execute('UPDATE xhs_notes SET cover=?,images=? WHERE id=?',('javascript:alert(1)','{broken',NOTE_ID))
        result=self.pipeline.detail(item['id'])['opportunity']
        self.assertIsNone(result['cover'])
        self.assertEqual(result['cover_candidates'],[])
        self.assertEqual(result['notes'][0]['images'],[])

    def test_cover_candidates_include_other_notes_before_extra_pages(self):
        item=self.execute_one();oid=item['id']
        second='b'*24
        a='https://sns-img.xhscdn.com/a.jpg';b='https://sns-img.xhscdn.com/b.jpg';extra='https://sns-img.xhscdn.com/extra.jpg'
        self.db.execute('UPDATE xhs_notes SET cover=?,images=? WHERE id=?',(a,json.dumps([extra]),NOTE_ID))
        job=self.db.rows('SELECT job_id FROM opportunity_notes WHERE opportunity_id=?',(oid,))[0]['job_id']
        self.db.execute('INSERT INTO xhs_notes(id,cover,first_seen,last_seen) VALUES(?,?,?,?)',(second,b,item['updated_at'],item['updated_at']))
        self.db.execute('INSERT INTO opportunity_notes VALUES(?,?,?,?)',(oid,second,job,'2000-01-01'))
        result=self.pipeline.listing({})['opportunities'][0]
        self.assertEqual([x['url'] for x in result['cover_candidates']],[a,b,extra])

    def test_comment_evidence_count_is_unique_and_matches_detail(self):
        item = self.execute_one()
        oid = item['id']
        self.db.execute('''INSERT INTO opportunity_evidence(opportunity_id,note_id,comment_id,kind,label,quote,created_at)
            VALUES (?,?,'c1','comment','第二个标签','怎么获取课件',?)''', (oid, NOTE_ID, item['updated_at']))
        self.db.execute('''INSERT INTO opportunity_evidence(opportunity_id,note_id,kind,label,quote,created_at)
            VALUES (?,?,'comment','已删除评论','未知',?)''', (oid, NOTE_ID, item['updated_at']))
        detail = self.pipeline.detail(oid)['opportunity']
        listed = self.pipeline.listing({})['opportunities'][0]
        self.assertEqual((detail['source_count'], detail['evidence_count']), (1, 8))
        self.assertEqual((listed['source_count'], listed['evidence_count']), (1, 8))

    def test_plan_version_validation_and_migration_preserve_data(self):
        item = self.pipeline.create_direction({'title': '家长会 PPT'})['opportunity']
        plan = {**item['plan'], 'audience': '小学班主任', 'deliverables': '原创 PPT\n逐字稿', 'price': '测试价待定',
                'checklist': {'sample': True, 'rights': True, 'delivery': False}, 'decision': 'adjust', 'decision_note': '先测试低年级版'}
        body = {'id': item['id'], 'expected_version': 1, 'plan': plan}
        result = self.pipeline.save_plan(body)['opportunity']
        self.assertEqual((result['plan'], result['plan_version']), (plan, 2))
        with self.assertRaises(PublishError) as conflict:
            self.pipeline.save_plan(body)
        self.assertEqual(conflict.exception.status, 409)
        for changes in ({'checklist': {'sample': 1}}, {'decision': 'auto-publish'}, {'price': 'x'*201}, {'bad': 'field'}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.pipeline.save_plan({**body, 'expected_version': 2, 'plan': {**plan, **changes}})
        with self.assertRaises(ValueError):
            self.pipeline.save_plan({**body, 'expected_version': True})
        before = self.db.rows('SELECT * FROM opportunities')
        Database(self.db.path)
        self.assertEqual(self.db.rows('SELECT * FROM opportunities'), before)

    def test_targeted_intake_attaches_to_chosen_direction_without_overwriting_plan(self):
        other = self.execute_one()
        manual = self.pipeline.create_direction({'title': '我自己的家长会资料方向'})['opportunity']
        plan = {**manual['plan'], 'audience': '三年级班主任', 'price': '19.9 元，待测试'}
        self.pipeline.save_plan({'id': manual['id'], 'expected_version': 1, 'plan': plan})
        result = self.execute_one(opportunity_id=manual['id'])
        self.assertEqual(result['id'], manual['id'])
        self.assertEqual((result['title'], result['plan'], result['plan_version']), (manual['title'], plan, 2))
        self.assertEqual((result['source_count'], result['evidence_count'], result['score']), (1, 8, 7.5))
        self.assertEqual(self.pipeline.detail(other['id'])['opportunity']['source_count'], 1)
        self.assertEqual(len(self.pipeline.listing({})['opportunities']), 2)

    def test_target_is_validated_before_resolving_or_collecting(self):
        with patch.object(op, 'resolve_note_link') as resolver, self.assertRaises(ValueError):
            self.pipeline.create({'share_text': 'https://xhslink.cn/o/test', 'opportunity_id': 'a'*24})
        resolver.assert_not_called()
        manual = self.pipeline.create_direction({'title': '待删除方向'})['opportunity']
        job = self.pipeline.create({'share_text': 'https://www.xiaohongshu.com/explore/'+NOTE_ID, 'opportunity_id': manual['id']})
        self.db.execute('DELETE FROM opportunities WHERE id=?', (manual['id'],))
        self.assertEqual(self.pipeline.job(job['id'])['target_opportunity_id'], manual['id'])
        with patch.object(self.pipeline, 'client_factory') as factory, self.assertRaises(ValueError):
            self.pipeline.execute(job['id'])
        factory.assert_not_called()

    def test_older_direction_database_adds_empty_plan_without_rewriting_analysis(self):
        item = self.execute_one()
        before = self.db.rows('SELECT id,title,analysis FROM opportunities')
        self.db.execute('ALTER TABLE opportunities DROP COLUMN plan')
        self.db.execute('ALTER TABLE opportunities DROP COLUMN plan_version')
        self.db.execute('ALTER TABLE opportunity_jobs DROP COLUMN target_opportunity_id')
        Database(self.db.path)
        self.assertEqual(self.db.rows('SELECT id,title,analysis FROM opportunities'), before)
        detail = self.pipeline.detail(item['id'])['opportunity']
        self.assertEqual(detail['plan_version'], 1)
        self.assertEqual(detail['plan']['decision'], 'untested')

    def test_recent_jobs_are_scoped_ordered_and_validate_target(self):
        first = self.pipeline.create_direction({'title': '家长会 PPT'})['opportunity']
        second = self.pipeline.create_direction({'title': '英语练习册'})['opportunity']
        share = 'https://www.xiaohongshu.com/explore/' + NOTE_ID
        old = self.pipeline.create({'share_text': share, 'opportunity_id': first['id']})
        unrelated = self.pipeline.create({'share_text': share, 'opportunity_id': second['id']})
        latest = self.pipeline.create({'share_text': share, 'opportunity_id': first['id']})
        untargeted = self.pipeline.create({'share_text': share})
        scoped = self.pipeline.jobs({'opportunity_id': first['id']})['jobs']
        self.assertEqual([job['id'] for job in scoped], [latest['id'], old['id']])
        self.assertEqual([job['id'] for job in self.pipeline.jobs({'opportunity_id': second['id']})['jobs']], [unrelated['id']])
        self.assertEqual([job['id'] for job in self.pipeline.jobs({'scope': 'untargeted'})['jobs']], [untargeted['id']])
        self.assertEqual(len(self.pipeline.jobs({})['jobs']), 4)
        for params in ({'opportunity_id': ''}, {'opportunity_id': True}, {'opportunity_id': 'invalid'},
                       {'opportunity_id': 'a'*24}, {'scope': 'all'},
                       {'opportunity_id': first['id'], 'scope': 'untargeted'}):
            with self.subTest(params=params), self.assertRaises(ValueError):
                self.pipeline.jobs(params)

    def test_recent_jobs_recovery_is_bounded_to_twenty(self):
        for index in range(25):
            self.db.execute('''INSERT INTO opportunity_jobs(id,status,stage,message,created_at)
                VALUES (?,'done','done','完成',?)''', (f'{index:024x}', '2026-11-14 12:00:00'))
        result = self.pipeline.jobs({})['jobs']
        self.assertEqual(len(result), 20)
        self.assertEqual((result[0]['id'], result[-1]['id']), (f'{24:024x}', f'{5:024x}'))


if __name__ == '__main__':
    unittest.main()
