import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from radar.database import Database
from radar import note_tracking as nt
from radar.research import APIMart, AI_DEFAULTS, batches, validate_analysis, markdown, parse_object


def note(i):
    return nt.normalize({'note_id':f'{i:024x}','title':f'英语演讲选题 {i}','desc':'英语学习的具体案例。',
        'user':{'id':'c'*24,'nickname':'测试作者'},'interact_info':{'liked_count':i,'collected_count':2,'comment_count':None}})


class Collection:
    total=20
    def __init__(self,key,check,progress):self.check,self.progress,self.requests=check,progress,0
    def count(self):
        self.check();self.requests+=1;self.progress(self.requests)
    def page(self,source,page,cursor,session,sort):
        self.count()
        start=(page-1)*10+1
        return [note(i) for i in range(start,min(start+10,self.total+1))],start+10<=self.total,'fixture-cursor-'+str(page),{'search_id':'fixture'}
    def detail(self,n):self.count();return note(int(n['id'],16))


class AI:
    calls=0
    fail_at=0
    def __init__(self,key,cfg,check=lambda:None,on_usage=lambda u:None):self.check,self.usage=check,on_usage
    def models(self):return ['text-fixture']
    def analyze(self,system,user):
        self.check();AI.calls+=1;self.usage({'request_started':1})
        if AI.calls==AI.fail_at:raise nt.TrackingError('模拟网络中断')
        self.usage({'input_tokens':20,'output_tokens':30,'total_tokens':50})
        payload=json.loads(user)
        ids=[n['id'] for n in payload['notes']] if 'notes' in payload else payload['note_ids']
        return {'topics':[{'name':'英语演讲','summary':'样本中的英语选题','notes':ids}],
            'keywords':['英语','不存在的高频词'],
            'styles':{'titles':['标题包含具体对象'],'structure':['正文较短'],'language':['平实表达'],'images':['未进行视觉分析']},
            'insights':['本次样本中英语学习内容较多。'],
            'suggestions':[{'topic':'英语演讲题目怎么选','reason':'基于样本的创作假设','notes':ids[:2]}]}


class ResearchTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=Path(self.temp.name)
        self.db=Database(self.root/'monitor.db')
        self.tracker=nt.NoteTracker(self.db,self.root,Collection)
        self.research=self.tracker.research
        self.research.client_factory=AI
        self.env=patch.dict(os.environ,{'APIMART_API_KEY':'','TIKHUB_API_KEY':''})
        self.env.start()
        self.tracker.save_config({**nt.DEFAULTS,'api_key':'fixture-tikhub-key'})
        self.research.save_settings({**AI_DEFAULTS,'api_key':'fixture-apimart-key'})
        AI.calls,AI.fail_at=0,0
        Collection.total=20
    def tearDown(self):
        self.env.stop();self.temp.cleanup()
    def drain(self):
        task=self.tracker.queue.get_nowait()
        try:self.research.execute(*task)
        finally:self.tracker.active=None;self.tracker.queue.task_done()
        return self.research.get(task[2]['research_id'])
    def research_once(self,**values):
        self.research.create({'keyword':'英语演讲','count':20,**values})
        return self.drain()

    def test_keyword_report_lookup_filters_before_limit_without_research(self):
        for i in range(53):
            self.db.execute('''INSERT INTO xhs_reports(id,keyword,target_count,sort,status,stage,message,created_at,updated_at,model)
                VALUES (?,?,20,'general','done','done','已完成','2026-11-06','2026-11-06','fixture')''',
                (str(i),'平潭亲子旅游' if i==0 else '其他方向'))
        self.assertEqual(len(self.research.listing()),50)
        rows=self.research.route('GET','/api/xhs/reports',{'keyword':' 平潭亲子旅游 '},{})['reports']
        self.assertEqual([r['id'] for r in rows],['0'])
        self.assertEqual(self.research.listing('不存在'),[])
        with self.assertRaises(ValueError):self.research.listing('x'*81)
        self.assertEqual(AI.calls,0)
        self.assertTrue(self.tracker.queue.empty())

    def test_full_pipeline_batches_merge_snapshot_and_exports(self):
        report=self.research_once()
        self.assertEqual(report['status'],'done',report['message'])
        self.assertEqual((report['collected'],report['analyzed'],report['batch_total'],report['batch_done'],report['ai_calls']),(20,20,2,2,3))
        result=report['result']
        self.assertEqual(result['topics'][0]['count'],20)
        self.assertEqual(result['keywords'],[{'keyword':'英语','count':20}])
        self.assertEqual(result['stats']['known_comments'],0)
        self.assertIsNone(result['stats']['total_comments'])
        self.assertEqual(result['stats']['top_notes'][0]['id'],f'{20:024x}')
        self.assertEqual(len(self.db.rows('SELECT * FROM xhs_analysis_history')),20)
        self.assertEqual(self.research.export(report['id'],'md')[0],200)
        content=self.research.export(report['id'],'md')[1].decode()
        self.assertIn('话题聚类',content);self.assertIn('趋势洞察',content)
        exported=json.loads(self.research.export(report['id'],'json')[1])
        self.assertEqual(exported,result)
        self.assertNotIn('fixture-apimart-key',json.dumps(result))
        self.assertEqual(self.research.get(report['id'])['usage']['total_tokens'],150)
        reopened=Database(self.db.path)
        self.assertEqual(len(reopened.rows('SELECT * FROM xhs_reports')),1)

    def test_history_dedupe_separate_from_note_tracking_and_reanalysis_explicit(self):
        first=self.research_once()
        calls=AI.calls
        second=self.research_once()
        self.assertEqual((second['analyzed'],second['skipped'],second['ai_calls']),(0,20,0))
        self.assertEqual(AI.calls,calls)
        third=self.research_once(cached=True,include_analyzed=True)
        self.assertEqual(third['analyzed'],20)
        run=self.db.rows('SELECT * FROM xhs_runs WHERE id=?',(third['run_id'],))[0]
        self.assertEqual(run['requests'],0)
        self.assertIn('没有新增',second['message'])

    def test_failed_batch_resume_reuses_successful_batches_without_collection(self):
        AI.fail_at=2
        report=self.research_once()
        self.assertEqual(report['status'],'error')
        self.assertEqual(report['batch_done'],1)
        self.assertFalse(self.db.rows('SELECT * FROM xhs_analysis_history'))
        before=self.db.rows('SELECT requests FROM xhs_runs WHERE id=?',(report['run_id'],))[0]['requests']
        self.research.retry(report['id'])
        result=self.drain()
        self.assertEqual(result['status'],'done',result['message'])
        self.assertEqual(result['ai_calls'],4)
        self.assertEqual(self.db.rows('SELECT requests FROM xhs_runs WHERE id=?',(report['run_id'],))[0]['requests'],before)
        self.assertEqual(len(self.db.rows('SELECT * FROM xhs_report_batches')),2)

    def test_cancel_and_missing_data_never_invent_a_report_or_mark_analyzed(self):
        report=self.research.create({'keyword':'英语','count':20})
        self.tracker.cancel_event.set()
        result=self.drain()
        self.assertEqual(result['status'],'cancelled')
        self.assertIsNone(result['result'])
        self.assertFalse(self.db.rows('SELECT * FROM xhs_analysis_history'))
        with self.assertRaises(ValueError):self.research.export(report['id'],'md')
        Collection.total=0
        result=self.research_once()
        self.assertEqual(result['status'],'error')
        self.assertEqual(result['ai_calls'],0)

    def test_settings_mask_keys_enforce_provider_and_text_model(self):
        self.assertTrue(self.research.public_settings()['key_saved'])
        self.assertNotIn('fixture-apimart-key',json.dumps(self.db.settings()))
        for body in ({'model':'gpt-image-2'},{'base_url':'http://localhost/v1'},{'model':'bad model'}):
            with self.assertRaises(ValueError):self.research.save_settings(body)
        with self.assertRaises(ValueError):self.research.create({'keyword':'x','count':True})
        self.research.save_settings({'clear_key':True})
        self.assertFalse(self.research.key_path.exists())
        with self.assertRaises(ValueError):self.research.create({'keyword':'x'})

    def test_untrusted_model_references_are_filtered_and_counts_computed(self):
        data=AI('key',{},lambda:None).analyze('',json.dumps({'notes':[note(1)]}))
        data['topics'][0]['notes']+=['f'*24]
        data['topics'][0]['count']=99999
        result=validate_analysis(data,[note(1)])
        self.assertEqual(result['topics'][0]['count'],1)
        self.assertEqual(result['topics'][0]['notes'],[f'{1:024x}'])
        data['keywords']=[{'keyword':'英语','count':999}]
        self.assertEqual(validate_analysis(data,[note(1)])['keywords'],[{'keyword':'英语','count':1}])
        with self.assertRaises(nt.TrackingError):parse_object('not json')
        self.assertEqual(parse_object('```json\n{"ok":true}\n```'),{'ok':True})

    def test_apimart_responses_and_chat_parse_and_only_call_text_endpoints(self):
        data={'topics':[],'styles':{}}
        client=APIMart('fixture-key',AI_DEFAULTS)
        with patch.object(client,'request',return_value={'output':[{'content':[{'type':'output_text','text':json.dumps(data)}]}]}) as request:
            self.assertEqual(client.analyze('system','notes'),data)
            path,payload=request.call_args.args
            self.assertEqual(path,'/responses')
            self.assertEqual(payload['input'][1]['content'][0]['type'],'input_text')
            self.assertNotIn('temperature',payload)
        client=APIMart('fixture-key',{**AI_DEFAULTS,'protocol':'chat'})
        with patch.object(client,'request',return_value={'choices':[{'message':{'content':json.dumps(data)},'finish_reason':'stop'}]}) as request:
            self.assertEqual(client.analyze('system','notes'),data)
            self.assertEqual(request.call_args.args[0],'/chat/completions')
        with patch.object(client,'request',return_value={'choices':[{'message':{'content':'{}'},'finish_reason':'length'}]}):
            with self.assertRaises(nt.TrackingError):client.analyze('','')


if __name__=='__main__':unittest.main()
