import io
import json
from datetime import timedelta
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from radar import analytics, security
from radar.database import Database
from radar.timeutil import now, stamp
from radar.web import Application
from radar.worker import Worker
from mcp_server import call

PID = 'a' * 24


class SelectionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = Database(self.root / 'monitor.db')
        self.db.add_pending(PID)
        self.mid = now().replace(hour=0, minute=0, second=0, microsecond=0)
        self.current = self.mid + timedelta(hours=12)

    def tearDown(self):
        self.tmp.cleanup()

    def add(self, sold, dt, pid=PID, price=1.99):
        self.db.add_pending(pid)
        self.db.save_sample(pid, {'title':'测试商品', 'shop_name':'测试店铺', 'shop_id':'shop1', 'sold':sold, 'price':price}, stamp(dt), 'test', 'formal', observed_at=stamp(dt))

    def metric(self):
        return analytics.metrics(analytics.prepare(self.db.rows('SELECT * FROM snapshots WHERE product_id=?', (PID,))), self.current)

    def test_article_formulas(self):
        self.add(2100, self.mid)
        self.add(2221, self.current)
        result = self.metric()
        self.assertEqual(result['today'], 121)
        self.assertAlmostEqual(result['hot_score'], 2221 / 121, places=4)
        self.assertAlmostEqual(result['value_score'], 1.99 * 121 * (121 / 2221), places=4)
        self.assertEqual(result['amount'], 240.79)
        self.assertFalse(result['score_partial'])

    def test_zero_and_missing_are_not_infinite_or_fake_scores(self):
        for sold, sales in [(0,0), (100,0), (None,10), (100,None)]:
            self.assertEqual(analytics.selection_scores(sold,sales,10), {'hot_score':None,'value_score':None})
        self.assertEqual(analytics.selection_scores(100,10,None), {'hot_score':10,'value_score':None})

    def test_partial_score_marked_and_absent_day_not_reconstructed(self):
        self.add(100, self.mid + timedelta(hours=9))
        self.add(110, self.current)
        result = self.metric()
        self.assertTrue(result['score_partial'])
        self.assertEqual(result['hot_score'], 11)
        self.assertIsNone(result['avg3'])
        self.assertIsNone(result['growth_days'])

    def test_high_water_and_future_snapshots_do_not_inflate_score(self):
        self.add(100, self.mid)
        self.add(110, self.mid + timedelta(hours=10))
        self.add(90, self.current)
        self.add(900, self.current + timedelta(hours=1))
        result = self.metric()
        self.assertEqual(result['sold'],110)
        self.assertEqual(result['today'],10)
        self.assertTrue(result['today_suspect'])
        self.assertIsNone(result['hot_score'])

    def test_completed_daily_trend_excludes_today(self):
        sold = 100
        self.add(sold, self.mid - timedelta(days=7))
        for offset, sales in zip(range(6,-1,-1), [5,10,10,20,30,40,60]):
            sold += sales
            self.add(sold, self.mid - timedelta(days=offset))
        self.add(sold + 1, self.current)
        result = self.metric()
        self.assertEqual([d['sales'] for d in result['recent_days']], [5,10,10,20,30,40,60])
        self.assertEqual(result['growth_days'],4)
        self.assertEqual(result['avg3'],43.33)
        self.assertEqual(result['avg7'],25)
        self.assertEqual(result['complete_days'],7)
        self.assertEqual(result['trend'],'rising')

    def test_missing_midnight_breaks_trend(self):
        self.add(100, self.mid-timedelta(days=3))
        self.add(110, self.mid-timedelta(days=2))
        self.add(130, self.mid-timedelta(hours=8))
        self.add(140, self.mid)
        self.assertIsNone(self.metric()['avg3'])
        self.assertIsNone(self.metric()['growth_days'])

    def test_research_records_survive_sampling_and_migration(self):
        self.db.execute("UPDATE products SET research_note=?,research_status='testing',is_focus=1 WHERE id=?", ('人群需求和制作成本',PID))
        self.add(100,self.mid)
        Database(self.db.path)
        record = self.db.rows('SELECT * FROM products WHERE id=?',(PID,))[0]
        self.assertEqual(record['research_note'],'人群需求和制作成本')
        self.assertEqual(record['research_status'],'testing')
        self.assertEqual(record['is_focus'],1)

    def test_mcp_hot_ranking_ascending_missing_last(self):
        for pid,base,sales in [(PID,100,10), ('b'*24,100,20), ('c'*24,100,0)]:
            self.add(base,self.mid,pid)
            self.add(base+sales,self.current,pid)
        with patch('radar.analytics.now',return_value=self.current):
            ranked=call(Database(self.db.path,readonly=True),'get_product_ranking',{'metric':'hot_score'})['data']
        self.assertEqual([p['id'] for p in ranked],['b'*24,PID,'c'*24])

    def test_research_api_requires_admin_csrf_and_validates_input(self):
        app=Application(self.db,Worker(self.db,self.root),self.root,self.root)
        for name,role in [('admin','admin'),('viewer','viewer')]:
            self.db.execute('INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)',(name,'unused',role,stamp()))
        uid={r['username']:r['id'] for r in self.db.rows('SELECT id,username FROM users')}
        admin,csrf=security.create_session(self.db,uid['admin'])
        viewer,view_csrf=security.create_session(self.db,uid['viewer'])
        def req(body,token=admin,protection=csrf):
            raw=json.dumps(body).encode();result={}
            env={'REQUEST_METHOD':'POST','PATH_INFO':'/api/research','QUERY_STRING':'','CONTENT_TYPE':'application/json','CONTENT_LENGTH':str(len(raw)),'wsgi.input':io.BytesIO(raw),'HTTP_HOST':'localhost:8765','wsgi.url_scheme':'http','REMOTE_ADDR':'127.0.0.1','HTTP_COOKIE':'radar_session='+token,'HTTP_X_CSRF_TOKEN':protection}
            def start(status,headers): result['status']=int(status.split()[0])
            result['body']=json.loads(b''.join(app(env,start)))
            return result
        body={'id':PID,'research_status':'testing','research_note':'成本30元；先测需求','is_focus':True}
        self.assertEqual(req(body,viewer,view_csrf)['status'],403)
        self.assertEqual(req(body,protection='')['status'],403)
        self.assertEqual(req({**body,'research_note':'x'*2001})['status'],400)
        self.assertEqual(req({**body,'is_focus':1})['status'],400)
        self.assertEqual(req({**body,'research_status':'injected'})['status'],400)
        self.assertEqual(req(body)['status'],200)
        self.assertEqual(self.db.rows('SELECT research_note FROM products')[0]['research_note'],body['research_note'])


if __name__=='__main__':unittest.main()
