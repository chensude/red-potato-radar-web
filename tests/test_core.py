import io
import json
import sqlite3
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from radar.database import Database
from radar.collector import parse_payload, count_value, resolve_input, allowed_url, Collector, CollectionError
from radar.analytics import prepare, metrics, products, series, shops, duplicate_groups
from radar.timeutil import now, stamp, parse, next_boundary
from radar.worker import Worker
from radar.web import Application
from radar import security
from radar.wecom import split_message, validate_webhook
from mcp_server import call, respond

PID = 'a'*24


def payload(sold='已售123'):
    return {'success':True,'data':{'template_data':[{'descriptionMain':{'name':'测试商品'},'sellerH5':{'id':'shop1','name':'测试店铺'},'priceH5':{'itemAnalysisDataText':sold,'dealPrice':{'price':'19.90'},'highlightPrice':'39.90'},'carouselH5':{'images':[]},'bottomBarMainH5':{}}]}}


def sample(n, price=10):
    return {'title':'测试商品','shop_name':'测试店铺','shop_id':'shop1','sold':n,'price':price}


class CoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.root=Path(self.tmp.name)
        self.db=Database(self.root/'monitor.db')
        self.db.add_pending(PID)
        self.mid=now().replace(hour=0,minute=0,second=0,microsecond=0)

    def tearDown(self): self.tmp.cleanup()

    def add(self,n,dt,price=10): self.db.save_sample(PID,sample(n,price),stamp(dt),'test','formal')

    def test_parse_variants(self):
        self.assertEqual(count_value('已售1.2万'),12000)
        self.assertEqual(count_value('1.2w'),12000)
        self.assertEqual(count_value('1,234'),1234)
        self.assertEqual(parse_payload(payload('已售0'))['sold'],0)
        self.assertEqual(parse_payload(payload(''))['sold'],0)
        self.assertEqual(parse_payload(payload())['price'],19.9)

    def test_failure_never_zero(self):
        p=payload();del p['data']['template_data'][0]['priceH5']['itemAnalysisDataText']
        for bad in ({},{'success':False},p,{'success':True,'data':{'template_data':[]}}):
            with self.assertRaises(CollectionError): parse_payload(bad)

    def test_down_and_violation(self):
        for p,reason in [({'message':'当前商品已下架'},'商品已下架'),({'message':'当前商品违规，无法展示'},'违规下架'),({'type':'unBuyableGoShop'},'商品已下架')]:
            with self.assertRaises(CollectionError) as c:parse_payload(p)
            self.assertEqual(c.exception.category,'delisted');self.assertEqual(str(c.exception),reason)

    def test_input_ids_and_share(self):
        self.assertEqual(resolve_input('https://www.xiaohongshu.com/goods-detail/'+PID.upper()+'?a=1'),PID)
        self.assertEqual(resolve_input('✨ 推荐 '+PID.upper()),PID)
        with self.assertRaises(CollectionError):resolve_input('a'*25)
        with patch('radar.collector.request',return_value=('https://www.xiaohongshu.com/goods-detail/'+PID,'')):
            self.assertEqual(resolve_input('好东西 https://xhslink.com/a/hello'),PID)
        self.assertFalse(allowed_url('https://www.xiaohongshu.com.evil.test/'))
        self.assertFalse(allowed_url('https://127.0.0.1/'))
        self.assertFalse(allowed_url('https://mall.xiaohongshu.com:8080/a'))

    def test_highwater_and_repeat(self):
        self.add(100,self.mid);self.add(90,self.mid+timedelta(hours=1));self.add(105,self.mid+timedelta(hours=2))
        self.add(900,self.mid+timedelta(hours=2))
        rows=self.db.rows('SELECT * FROM snapshots ORDER BY captured_at')
        self.assertEqual([r['sold'] for r in rows],[100,100,105]);self.assertEqual(rows[1]['raw_sold'],90)

    def test_no_baseline_null_and_confirmed_zero(self):
        self.add(100,self.mid+timedelta(hours=9))
        rs=prepare(self.db.rows('SELECT * FROM snapshots'))
        m=metrics(rs,self.mid+timedelta(hours=9,minutes=30));self.assertIsNone(m['today']);self.assertIsNone(m['hour']);self.assertTrue(m['today_partial'])
        self.add(100,self.mid+timedelta(hours=10))
        m=metrics(prepare(self.db.rows('SELECT * FROM snapshots')),self.mid+timedelta(hours=10,minutes=10))
        self.assertEqual(m['today'],0);self.assertEqual(m['hour'],0)

    def test_midnight_crossday(self):
        self.add(100,self.mid-timedelta(days=1));self.add(120,self.mid);self.add(125,self.mid+timedelta(hours=1))
        m=metrics(prepare(self.db.rows('SELECT * FROM snapshots')),self.mid+timedelta(hours=1,minutes=5))
        self.assertEqual((m['yesterday'],m['today'],m['hour']),(20,5,5))

    def test_hour_missing_not_spread(self):
        self.add(100,self.mid);self.add(115,self.mid+timedelta(hours=2))
        m=metrics(prepare(self.db.rows('SELECT * FROM snapshots')),self.mid+timedelta(hours=2,minutes=5))
        self.assertIsNone(m['hour'])
        s=series(self.db,pid=PID,day=self.mid.date().isoformat())
        self.assertIsNone(s['points'][0]['sales']);self.assertIsNone(s['points'][1]['sales'])

    def test_limit_and_delist_preserve_history(self):
        self.add(100,self.mid)
        self.assertEqual(self.db.save_sample(PID,sample(10001),stamp(),'test'),'over_limit')
        self.assertFalse(self.db.rows('SELECT * FROM products')[0]['active']);self.assertEqual(len(self.db.rows('SELECT * FROM snapshots')),1)
        self.assertEqual(shops(self.db),[])

    def test_products_loads_history_only_for_filtered_product_ids(self):
        self.add(10,self.mid)
        inactive='b'*24;other='c'*24
        for pid,title in ((inactive,'测试但停用'),(other,'无关商品')):
            self.db.add_pending(pid);data=sample(20);data['title']=title
            if pid==other: data['shop_name']='其它店铺'
            self.db.save_sample(pid,data,stamp(self.mid),'test','formal')
        self.db.execute('UPDATE products SET active=0 WHERE id=?',(inactive,))
        calls=[];original=self.db.rows
        def recorded(sql,args=()):
            calls.append((sql,tuple(args)));return original(sql,args)
        with patch.object(self.db,'rows',side_effect=recorded): result=products(self.db,keyword='测试')
        self.assertEqual([p['id'] for p in result],[PID])
        snapshot_calls=[call for call in calls if 'FROM snapshots' in call[0]]
        calibration_calls=[call for call in calls if 'FROM sales_calibrations' in call[0]]
        self.assertEqual(len(snapshot_calls),1);self.assertEqual(snapshot_calls[0][1],(PID,))
        self.assertIn('WHERE product_id IN (?)',snapshot_calls[0][0])
        self.assertEqual(len(calibration_calls),1);self.assertEqual(calibration_calls[0][1],(PID,))

    def test_cleanup_keep_baseline(self):
        self.add(10,now()-timedelta(days=110));self.add(15,now()-timedelta(days=95));self.add(25,now()-timedelta(days=5))
        self.db.execute('INSERT INTO logs(time,level,message) VALUES (?,?,?)',(stamp(now()-timedelta(days=40)),'info','old'))
        result=self.db.cleanup();self.assertEqual(result['snapshots_deleted'],1);self.assertEqual(result['baselines_kept'],1);self.assertEqual(result['logs_deleted'],1)
        self.assertEqual([r['sold'] for r in self.db.rows('SELECT * FROM snapshots ORDER BY captured_at')],[15,25])

    def test_delete_and_manual_readd(self):
        self.add(10,self.mid);self.db.delete_products([PID]);self.assertFalse(self.db.rows('SELECT * FROM snapshots'));self.assertTrue(self.db.rows('SELECT * FROM deleted_products'))
        self.assertTrue(self.db.add_pending(PID));self.assertFalse(self.db.rows('SELECT * FROM deleted_products'))

    def test_additive_migration(self):
        path=self.root/'old.db'
        with sqlite3.connect(path) as c:
            c.executescript("CREATE TABLE products(id TEXT PRIMARY KEY,title TEXT NOT NULL); INSERT INTO products VALUES ('old','保留旧数据'); CREATE TABLE snapshots(product_id TEXT,captured_at TEXT,sold INTEGER,PRIMARY KEY(product_id,captured_at));")
        c.close()
        old=Database(path);self.assertEqual(old.rows('SELECT * FROM products')[0]['title'],'保留旧数据')
        self.assertIn('raw_sold',{r['name'] for r in old.rows('PRAGMA table_info(snapshots)')})

    def test_schedule_natural_boundary(self):
        dt=self.mid.replace(hour=9,minute=35)
        self.assertEqual(next_boundary(dt,60),self.mid.replace(hour=10))
        self.assertEqual(next_boundary(self.mid.replace(hour=23,minute=50),60),self.mid+timedelta(days=1))

    def test_collect_fallback_per_product(self):
        c=Collector(self.root,True)
        order=[]
        def direct(pid):order.append(('http',pid));raise CollectionError('timeout')
        def browser(pid,visible=False):
            order.append(('visible' if visible else 'headless',pid))
            if not visible:raise CollectionError('timeout')
            return sample(2)
        c.direct=direct;c.browser_collect=browser
        c.collect(PID);c.collect('b'*24)
        self.assertEqual([x[0] for x in order],['http','headless','visible','http','headless','visible'])

    def test_461_does_not_fallback(self):
        c=Collector(self.root,True)
        c.direct=lambda pid:(_ for _ in ()).throw(CollectionError('HTTP 461','risk'))
        with patch.object(c,'browser_collect') as browser:
            with self.assertRaises(CollectionError):c.collect(PID)
            browser.assert_not_called()

    def test_circuit_queue(self):
        ids=[f'{i:024x}' for i in range(6)]
        for pid in ids:self.db.add_pending(pid)
        class Fake:
            calls=[]
            def __init__(self,*a):pass
            def check(self):pass
            def close(self):pass
            def collect(self,pid):self.calls.append(pid);raise CollectionError('HTTP 461','risk')
        w=Worker(self.db,self.root,Fake);w.delay=lambda *a:None
        j=w.submit('collect',{'ids':ids});job=w.jobs[j['id']]
        w.collect(job)
        self.assertEqual(len(Fake.calls),3);self.assertTrue(self.db.settings()['risk_until']);self.assertEqual(set(self.db.settings()['risk_queue']),set(ids))

    def test_retry_success_clears_failure(self):
        class Fake:
            n=0
            def __init__(self,*a):pass
            def check(self):pass
            def close(self):pass
            def collect(self,pid):
                self.n+=1
                if self.n==1:raise CollectionError('HTTP 500')
                return sample(9),'http'
        w=Worker(self.db,self.root,Fake);w.delay=lambda *a:None
        j=w.submit('collect',{'ids':[PID]});job=w.jobs[j['id']];w.collect(job)
        self.assertEqual(job['result']['success'],1);self.assertEqual(job['result']['failed'],0);self.assertIsNone(self.db.rows('SELECT * FROM products')[0]['last_error'])

    def test_duplicate_strict(self):
        # Choose a completed hour in the past to give both products a known hour delta.
        end=now().replace(minute=0,second=0,microsecond=0)
        for pid,price in [(PID,10),('b'*24,20)]:
            self.db.add_pending(pid)
            for dt,n in [(end-timedelta(hours=1),10),(end,12)]:self.db.save_sample(pid,sample(n,price),stamp(dt),'test','formal')
        gs=duplicate_groups(self.db);self.assertEqual(len(gs),1);self.assertEqual(gs[0]['keep']['id'],'b'*24)

    def test_wecom_utf8_bytes(self):
        chunks=split_message('📊商品销量'*1000)
        self.assertEqual(''.join(chunks),'📊商品销量'*1000);self.assertTrue(all(len(x.encode())<=1900 for x in chunks))
        self.assertTrue(validate_webhook('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdefgh'))
        self.assertFalse(validate_webhook('https://evil.test/?key=abcdefgh'))

    def test_mcp_readonly(self):
        ro=Database(self.db.path,readonly=True)
        with self.assertRaises(sqlite3.OperationalError):ro.execute('DELETE FROM products')
        self.assertIn('methodology',call(ro,'get_overview',{}))
        with self.assertRaises(ValueError):call(ro,'delete_products',{})
        r=respond(ro,{'id':1,'method':'tools/list'});self.assertEqual(len(r['result']['tools']),8)

    def test_auth_roles_and_csrf(self):
        worker=Worker(self.db,self.root);app=Application(self.db,worker,self.root,self.root)
        def req(path,body=None,cookie='',csrf='',origin=None):
            raw=json.dumps(body or {}).encode();result={}
            env={'REQUEST_METHOD':'POST' if body is not None else 'GET','PATH_INFO':path,'QUERY_STRING':'','CONTENT_TYPE':'application/json','CONTENT_LENGTH':str(len(raw)),'wsgi.input':io.BytesIO(raw),'HTTP_HOST':'localhost:8765','wsgi.url_scheme':'http','REMOTE_ADDR':'127.0.0.1','HTTP_COOKIE':cookie,'HTTP_X_CSRF_TOKEN':csrf}
            if origin:env['HTTP_ORIGIN']=origin
            def start(s,h):result.update(status=int(s.split()[0]),headers=dict(h))
            result['body']=json.loads(b''.join(app(env,start)));return result
        token=app.setup_path.read_text()
        self.assertEqual(req('/api/products')['status'],401)
        self.assertEqual(req('/api/setup',{'username':'admin','password':'password1234','token':'bad'})['status'],403)
        self.assertEqual(req('/api/setup',{'username':'admin','password':'password1234','token':token})['status'],201)
        self.assertFalse(app.setup_path.exists())
        login=req('/api/login',{'username':'admin','password':'password1234'});cookie=login['headers']['Set-Cookie'].split(';')[0];csrf=login['body']['csrf']
        self.assertEqual(req('/api/monitor',{'enabled':True},cookie)['status'],403)
        self.assertEqual(req('/api/monitor',{'enabled':True},cookie,csrf,origin='https://evil.test')['status'],403)
        self.assertEqual(req('/api/monitor',{'enabled':True},cookie,csrf)['status'],200)
        self.assertEqual(req('/api/users-create',{'username':'viewer','password':'password1234','role':'viewer'},cookie,csrf)['status'],201)
        view=req('/api/login',{'username':'viewer','password':'password1234'});vc=view['headers']['Set-Cookie'].split(';')[0]
        self.assertEqual(req('/api/products',cookie=vc)['status'],200)
        self.assertEqual(req('/api/monitor',{'enabled':False},vc,view['body']['csrf'])['status'],403)
        self.assertEqual(req('/api/settings',cookie=vc)['status'],403)
        self.assertEqual(req('/api/logout',{},cookie,csrf)['status'],200)
        self.assertEqual(req('/api/me',cookie=cookie)['status'],401)


if __name__=='__main__':unittest.main()
