import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

from radar import discovery as d, security
from radar.database import Database
from radar.timeutil import stamp
from radar.web import Application
from radar.worker import Worker


def product(i=1, **extra):
    return {'item_id': f'{i:024x}', 'sku_id': f'{i+1000:024x}', 'title': '英语演讲资料',
            'price_text': '¥19.9', 'sold_text': '已售1.2万+', 'shop_name': '资料店', **extra}


def dsl_fixture():
    return json.loads((Path(__file__).parent/'fixtures/xhs_product_search_dsl.json').read_text(encoding='utf8'))


class Client:
    calls = []
    handler = None

    def __init__(self, key, check, progress):
        self.check, self.progress, self.requests = check, progress, 0

    def call(self, name, params):
        self.check()
        self.requests += 1
        self.progress(self.requests)
        self.calls.append((name, dict(params)))
        return type(self).handler(name, params)


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.env = patch.dict(os.environ, {'TIKHUB_API_KEY': 'fixture-only-key'})
        self.env.start()
        self.db = Database(self.root/'monitor.db')
        self.worker = Worker(self.db, self.root)
        self.d = self.worker.discovery = d.Discovery(self.worker, Client)
        Client.calls = []
        Client.handler = lambda name, params: {}

    def tearDown(self):
        self.worker.shutdown()
        self.env.stop()
        self.temp.cleanup()

    def run_job(self, kind='products', **extra):
        j = self.d.create({'kind': kind, 'keyword': '英语', **extra})
        task = self.d.queue.get_nowait()
        try:
            self.d.execute(*task)
        finally:
            self.d.active = None
            self.d.queue.task_done()
        return self.d.get(j['id'])

    def test_product_pagination_reuses_session_and_returns_50(self):
        def handler(name, params):
            self.assertEqual(name, 'products')
            page = params['page']
            if page>1:
                self.assertEqual(params['search_id'], 'session-first')
            return {'items': [product(i) for i in range((page-1)*20+1,page*20+1)],
                    'search_id': 'session-first', 'has_more': True}
        Client.handler = handler
        j = self.run_job()
        self.assertEqual(j['status'], 'done')
        self.assertEqual(j['requests'], 3)
        self.assertEqual(len(j['result']['products']), 50)
        self.assertEqual([p['new'] for p in j['result']['pages']], [20,20,10])
        listed=self.d.products({'scope':'all','job':j['id']})
        self.assertEqual(listed['total'],50)
        self.assertEqual([p['item_id'] for p in listed['products']],[f'{i:024x}' for i in range(1,31)])
        self.assertEqual(self.d.products({'scope':'saved'})['total'],0)
        self.assertEqual(self.db.rows('SELECT COUNT(*) n FROM products')[0]['n'],0)

    def test_observed_dsl_response_keeps_outer_pagination_and_goods_fields(self):
        raw=dsl_fixture()
        cards,meta=d.product_page(d.product_payload(raw))
        self.assertEqual(len(cards),2)  # The third DSL card only recommends search words.
        self.assertEqual((meta['search_id'],meta['next_page']),('fixture-session',2))
        row=d.product_row(cards[0])
        self.assertEqual(row['item_id'],f'{1:024x}')
        self.assertEqual(row['url'],'https://www.xiaohongshu.com/goods-detail/'+f'{1:024x}')
        self.assertEqual(row['shop_name'],'演示店铺')
        self.assertEqual(row['sold'],13325)
        self.assertEqual(row['sold_text'],'13.3k+ sold')
        self.assertEqual(row['price_text'],'7.5 · ≈$1.14')
        self.assertTrue(row['cover'])
        self.assertNotIn('trade_ext',json.dumps(row))
        self.assertNotIn('private-cache',json.dumps(d.product_payload(raw)))
        raw['data']['success']=False
        with self.assertRaises(d.TrackingError):d.product_payload(raw)

    def test_dsl_pagination_can_collect_50_using_outer_search_session(self):
        def handler(name,params):
            raw=dsl_fixture();page=params['page']
            if page>1:self.assertEqual(params['search_id'],'fixture-session')
            raw['data']['page']=page;raw['data']['next_page']=page+1
            template=raw['data']['data']['module']['data'][0]
            cards=[]
            for i in range((page-1)*20+1,page*20+1):
                card=json.loads(json.dumps(template));card['id']='goods_'+str(i)
                card['content']['id']=f'{i:024x}'
                card['content']['link']='xhsdiscover://goods_detail/'+f'{i:024x}'+'?trade_ext=private'
                cards.append(card)
            raw['data']['data']['module']['data']=cards
            return d.product_payload(raw)
        Client.handler=handler
        j=self.run_job()
        self.assertEqual((j['status'],j['requests'],len(j['result']['products'])),('done',3,50))

    def test_explicit_dsl_pagination_end_and_unknown_templates_are_distinct(self):
        raw=dsl_fixture();raw['data']['next_page']=0
        Client.handler=lambda *_:d.product_payload(raw)
        j=self.run_job()
        self.assertEqual(j['requests'],1)
        self.assertIn('结束',j['result']['stop_reason'])
        with self.assertRaises(d.TrackingError):d.product_page({'module':{'data':[{'card_name':'unknown_layout'}]}})

    def test_keyword_library_manual_save_metrics_notes_and_remove_without_api(self):
        self.d.save_keyword({'word':'  AI工具  ','note':'记录方向'})
        self.d.save_keyword({'word':'ai工具'})
        self.d.cache_word('AI工具',summary={'score':0,'notes':3},summary_at='2026-11-01',origin='关联搜索')
        rows=self.d.keyword_library({})['keywords']
        self.assertEqual(len(rows),1)
        self.assertEqual((rows[0]['note'],rows[0]['metrics']['score']),('记录方向',0))
        self.d.cache_word('AI工具',stat={'score':9},stat_at='2026-11-06')
        self.assertEqual(self.d.keyword_library({'q':'方向'})['keywords'][0]['metrics']['score'],9)
        self.d.save_keyword({'word':'AI工具','note':'新备注'})
        self.assertEqual(self.d.keyword_library({'q':'新备注'})['total'],1)
        rebuilt=d.Discovery(self.worker,Client)
        self.assertEqual(rebuilt.keyword_library({})['total'],1)
        self.d.delete_keyword({'word':'AI工具'})
        self.assertEqual(self.d.keyword_library({})['total'],0)
        self.assertEqual(self.d.keyword('AI工具')['stat']['score'],9)
        self.assertEqual(Client.calls,[])
        with self.assertRaises(ValueError):self.d.save_keyword({'word':'x','note':'a'*2001})
        with self.assertRaises(ValueError):self.d.save_keyword({'word':''})

    def test_current_job_excludes_old_search_results(self):
        Client.handler = lambda *_: {'items':[product(1)], 'has_more':False}
        old = self.run_job()
        Client.handler = lambda *_: {'items':[product(2)], 'has_more':False}
        new = self.run_job()
        self.assertEqual(self.d.products({'scope':'all','keyword':'英语'})['total'],2)
        self.assertEqual(self.d.products({'scope':'all','job':old['id']})['products'][0]['item_id'],f'{1:024x}')
        self.assertEqual(self.d.products({'scope':'all','job':new['id']})['total'],1)

    def test_repeat_and_explicit_end_stop_without_fabricating_count(self):
        Client.handler = lambda *_: {'items':[product(1)],'has_more':True}
        j = self.run_job()
        self.assertEqual(j['requests'],2)
        self.assertEqual(len(j['result']['products']),1)
        self.assertIn('没有新增',j['result']['stop_reason'])
        Client.handler = lambda *_: {'items':[product(2)],'has_more':False}
        self.assertEqual(self.run_job()['requests'],1)

    def test_100_target_capped_at_5_pages(self):
        Client.handler = lambda name,p: {'items':[product(p['page'])], 'has_more':True}
        j = self.run_job(count=100)
        self.assertEqual(j['requests'],5)
        self.assertEqual(j['result']['stop_reason'],'已达5页上限')
        self.assertEqual(len(j['result']['products']),5)

    def test_second_page_failure_preserves_partial_data(self):
        def handler(name,p):
            if p['page']==2: raise d.TrackingError('模拟额度不足',True)
            return {'items':[product(1)]}
        Client.handler = handler
        j=self.run_job()
        self.assertEqual(j['status'],'partial')
        self.assertEqual(len(j['result']['products']),1)
        self.assertIn('额度不足',j['message'])

    def test_invalid_shape_is_error_not_zero(self):
        Client.handler = lambda *_: {'unexpected':[]}
        j = self.run_job()
        self.assertEqual(j['status'],'error')
        self.assertIn('未返回可识别',j['message'])
        Client.handler = lambda *_: {'items':[{'title':'no id'}]}
        self.assertEqual(self.run_job()['status'],'error')

    def test_keyword_workflow_metrics_trend_and_no_product_request(self):
        def handler(name,p):
            return {'suggest':{'sug_items':[{'text':'英语演讲'},{'text':'英语演讲'}]},
                    'related':{'upSearchWords':[{'searchWord':'英语口语','searchScore':8,'noteNum':3}]},
                    'stat':{'searchWordData':{'searchScore':1234,'searchScore30bm':'12.5%','noteNum':44}},
                    'daily':{'dailyData':[{'dateKey':20261105,'searchScore':10},{'dateKey':'20261106','searchScore':20}]}}[name]
        Client.handler=handler
        j=self.run_job('keywords')
        self.assertEqual(j['status'],'done')
        self.assertEqual(j['requests'],4)
        self.assertEqual(len(j['result']['keywords']),3)
        self.assertEqual(j['result']['keyword']['stat']['score'],1234)
        self.assertEqual(j['result']['keyword']['stat']['change'],12.5)
        self.assertEqual(j['result']['keyword']['daily'][0]['date'],'2026-11-05')
        self.assertEqual(self.d.keyword('英语')['stat']['notes'],44)
        self.assertTrue(j['result']['keywords'][0]['metrics_at'])
        self.assertFalse(any(name=='products' for name,_ in Client.calls))

    def test_partial_keyword_failure_retains_cache_age_and_warns(self):
        self.d.cache_word('英语',stat={'score':88},stat_at='2020-01-01',daily=[],daily_at='2020-01-01')
        def handler(name,p):
            if name in ('stat','daily'):raise d.TrackingError('无数据')
            return {'items':['英语资料']}
        Client.handler=handler
        j=self.run_job('keywords')
        self.assertEqual(j['status'],'partial')
        self.assertEqual(j['result']['keyword']['stat_at'],'2020-01-01')
        self.assertEqual(j['result']['keywords'][0]['metrics_at'],'2020-01-01')
        self.assertEqual(len(j['result']['warnings']),2)

    def test_empty_stat_does_not_become_zero(self):
        Client.handler=lambda name,p: {'searchWordData':{}} if name=='stat' else {'dailyData':[]}
        j=self.run_job('trend')
        self.assertEqual(j['status'],'partial')
        self.assertNotIn('stat',self.d.keyword('英语'))

    def test_forbidden_first_api_preserves_input_and_direct_products_are_independent(self):
        def handler(name, params):
            if name=='suggest':raise d.DiscoveryAPIError('suggest',403)
            if name=='products':return {'items':[product(1)],'has_more':False}
            raise AssertionError('Unknown/global refusal must stop automatic requests')
        Client.handler=handler
        failed=self.run_job('keywords')
        self.assertEqual(failed['status'],'error')
        self.assertEqual(failed['requests'],1)
        self.assertEqual(failed['result']['keywords'],[{'word':'英语','origin':'输入词'}])
        call=failed['result']['calls'][0]
        self.assertEqual((call['api'],call['http_status'],call['status']),('suggest',403,'error'))
        self.assertEqual(call['path'],'/api/v1/xiaohongshu/web_v3/fetch_search_suggest')
        self.assertIn('搜索联想词',failed['message'])
        direct=self.run_job('products')
        self.assertEqual((direct['status'],direct['requests']),('done',1))
        self.assertEqual(direct['result']['calls'][0]['api'],'products')

    def test_scoped_permission_refusal_retains_other_keyword_apis(self):
        def handler(name,params):
            if name=='suggest':raise d.DiscoveryAPIError('suggest',403,'route_permission')
            if name=='related':return {'upSearchWords':[{'searchWord':'英语资料','searchScore':10}]}
            if name=='stat':return {'searchWordData':{'searchScore':120}}
            return {'dailyData':[{'dateKey':'20261106','searchScore':120}]}
        Client.handler=handler
        j=self.run_job('keywords')
        self.assertEqual(j['status'],'partial')
        self.assertEqual(j['requests'],4)
        self.assertEqual(j['result']['keyword']['stat']['score'],120)
        self.assertEqual(len(j['result']['keywords']),2)
        self.assertEqual([c['status'] for c in j['result']['calls']],['error','done','done','done'])
        self.assertEqual(len(j['result']['warnings']),1)

    def test_account_rejections_stop_with_no_followup_paid_requests(self):
        for reason in ('email_unverified','account_disabled','unknown'):
            def handler(name,p):raise d.DiscoveryAPIError(name,403,reason)
            Client.handler=handler
            failed=self.run_job('keywords')
            self.assertEqual((failed['status'],failed['requests']),('error',1))
            self.assertEqual(len(failed['result']['calls']),1)

    def test_save_persistence_remove_and_dedupe(self):
        p=d.product_row(product())
        self.d.put_product(p,'英语');self.d.put_product(p,'复习')
        self.d.save({'key':p['key']})
        rebuilt=d.Discovery(self.worker,Client)
        saved=rebuilt.products({'scope':'saved'})
        self.assertEqual(saved['total'],1)
        self.assertEqual(set(saved['products'][0]['keywords']),{'英语','复习'})
        self.d.save({'key':p['key'],'saved':False})
        self.assertEqual(self.d.products({})['total'],0)
        self.assertEqual(self.d.products({'scope':'all'})['total'],1)
        with self.assertRaises(ValueError):self.d.save({'key':'absent'})

    def test_empty_tags_survive_save_and_clear_previous_tags(self):
        p=d.product_row(product())
        self.assertEqual(p['tags'],[])
        self.d.put_product(p,'英语')
        stored=json.loads(self.db.rows('SELECT data FROM discovery_products')[0]['data'])
        self.assertEqual(stored['tags'],[])
        self.d.put_product({**p,'tags':['限时优惠']})
        self.d.put_product(p)
        self.assertEqual(self.d.products({'scope':'all'})['products'][0]['tags'],[])
        self.d.save({'key':p['key']})
        self.assertEqual(self.d.products({})['products'][0]['tags'],[])

    def test_existing_missing_null_and_invalid_tags_are_safe_without_recollection(self):
        p=d.product_row(product())
        self.d.put_product(p,'英语')
        self.d.save({'key':p['key']})
        for tags in ('missing',None,{},'限时优惠',[None,{'text':'x'},'电子版']):
            old=dict(p)
            if tags=='missing':old.pop('tags')
            else:old['tags']=tags
            self.db.execute('UPDATE discovery_products SET data=? WHERE key=?',(json.dumps(old),p['key']))
            for scope in ('all','saved'):
                row=self.d.products({'scope':scope})['products'][0]
                self.assertEqual(row['tags'],['电子版'] if isinstance(tags,list) else [])
                self.assertEqual(row['item_id'],p['item_id'])
        self.assertEqual(Client.calls,[])
        self.assertEqual(len(self.db.rows('SELECT * FROM discovery_products')),1)

    def test_monitor_does_not_seed_sold_snapshot_or_change_existing(self):
        p=d.product_row(product());self.d.put_product(p)
        r=self.d.monitor({'key':p['key']})
        self.assertTrue(r['added'])
        self.assertEqual(len(self.worker.jobs),1)
        self.assertEqual(self.db.rows('SELECT COUNT(*) n FROM snapshots')[0]['n'],0)
        self.db.execute('UPDATE products SET title=?,active=0 WHERE id=?',('原商品',p['item_id']))
        again=self.d.monitor({'key':p['key']})
        self.assertFalse(again['added'])
        self.assertEqual(len(self.worker.jobs),1)
        existing=self.db.rows('SELECT * FROM products')[0]
        self.assertEqual((existing['title'],existing['active']),('原商品',0))
        self.assertEqual(self.d.products({'scope':'all'})['products'][0]['monitor_state'],'archived')
        self.assertEqual(self.d.products({})['total'],0)

    def test_monitor_moves_candidate_out_but_preserves_product_and_history(self):
        p=d.product_row(product());self.d.put_product(p,'英语');self.d.save({'key':p['key']})
        self.assertEqual(self.d.state()['saved_count'],1)
        self.d.monitor({'key':p['key']})
        self.assertEqual(self.d.products({})['total'],0)
        self.assertEqual(self.d.state()['saved_count'],0)
        row=self.d.products({'scope':'all'})['products'][0]
        self.assertIsNone(row['saved_at'])
        self.assertEqual(row['monitor_state'],'active')
        self.assertEqual(row['keywords'],['英语'])
        with self.assertRaises(ValueError):self.d.save({'key':p['key']})
        self.d.save({'key':p['key'],'saved':False})
        self.assertEqual(len(self.db.rows('SELECT * FROM products')),1)

    def test_legacy_and_independently_monitored_candidates_excluded_before_paging(self):
        for i in range(1,33):
            p=d.product_row(product(i));self.d.put_product(p,'英语');self.d.save({'key':p['key']})
            if i<=30:
                self.db.execute('INSERT INTO products(id,title,active) VALUES (?,?,?)',(p['item_id'],p['title'],i%2))
        self.assertEqual(self.d.state()['saved_count'],2)
        result=self.d.products({'scope':'saved','keyword':'英语','page':1})
        self.assertEqual(result['total'],2)
        self.assertEqual(len(result['products']),2)
        self.assertEqual({r['item_id'] for r in result['products']},{f'{i:024x}' for i in (31,32)})
        self.assertEqual(self.d.products({'scope':'all'})['total'],32)
        self.assertEqual(len(self.db.rows('SELECT * FROM products')),30)
        self.assertEqual(Client.calls,[])

    def test_remove_candidate_is_reversible_and_does_not_delete_cached_data(self):
        p=d.product_row(product());self.d.put_product(p,'英语');self.d.save({'key':p['key']})
        self.d.save({'key':p['key'],'saved':False})
        self.assertEqual(self.d.state()['saved_count'],0)
        self.assertEqual(self.d.products({})['total'],0)
        self.assertEqual(self.d.products({'scope':'all'})['products'][0]['keywords'],['英语'])
        self.d.save({'key':p['key']})
        self.assertEqual(self.d.state()['saved_count'],1)
        self.assertEqual(Client.calls,[])

    def test_manual_sku_monitor_clears_all_candidates_for_the_same_item(self):
        p=d.product_row(product());self.d.put_product(p);self.d.save({'key':p['key']})
        sku=d.product_row({'sku_id':'b'*24,'title':'同一商品的SKU'})
        self.d.put_product(sku);self.d.save({'key':sku['key']})
        self.d.monitor({'key':sku['key'],'item_id':p['item_id']})
        self.assertEqual(self.d.products({})['total'],0)
        self.assertEqual(self.d.state()['saved_count'],0)
        self.assertTrue(all(r['saved_at'] is None for r in self.d.products({'scope':'all'})['products']))

    def test_sku_cannot_be_silently_used_as_goods_id(self):
        p=d.product_row({'sku_id':'a'*24,'id':'b'*24,'title':'资料'})
        self.assertEqual(p['item_id'],'')
        self.assertEqual(p['key'],'sku:'+'a'*24)
        self.d.put_product(p)
        with self.assertRaises(ValueError):self.d.monitor({'key':p['key']})
        for link in ['http://www.xiaohongshu.com/goods-detail/'+'c'*24,'https://xiaohongshu.com.evil.test/goods-detail/'+'c'*24,'https://evil.test/goods-detail/'+'c'*24]:
            with self.assertRaises(ValueError):self.d.monitor({'key':p['key'],'item_id':link})
        self.d.monitor({'key':p['key'],'item_id':'https://www.xiaohongshu.com/goods-detail/'+'c'*24+'?x=token'})
        self.assertEqual(self.db.rows('SELECT id FROM products')[0]['id'],'c'*24)

    def test_detail_requires_matching_identity(self):
        p=d.product_row(product());self.d.put_product(p)
        Client.handler=lambda *_:product(8)
        self.assertEqual(self.run_job('detail',key=p['key'])['status'],'error')
        self.assertEqual(self.d.products({'scope':'all'})['products'][0]['item_id'],p['item_id'])

    def test_busy_invalid_count_and_missing_key_do_not_enqueue(self):
        with self.assertRaises(ValueError):self.d.create({'kind':'products','keyword':'英语','count':999})
        self.d.create({'kind':'products','keyword':'英语'})
        with self.assertRaises(ValueError):self.d.create({'kind':'products','keyword':'英语'})
        self.assertEqual(self.d.queue.qsize(),1)
        self.d.active=None
        with patch.dict(os.environ,{'TIKHUB_API_KEY':''}):
            with self.assertRaises(ValueError):self.d.create({'kind':'products','keyword':'英语'})

    def test_restart_interrupts_without_automatic_paid_replay(self):
        j=self.d.create({'kind':'products','keyword':'英语'})
        rebuilt=d.Discovery(self.worker,Client)
        rebuilt.start();rebuilt.shutdown()
        self.assertEqual(rebuilt.get(j['id'])['status'],'interrupted')
        self.assertEqual(Client.calls,[])

    def test_parser_keeps_unknown_counts_and_does_not_guess_price_units(self):
        p=d.product_row(product(price=1990,price_text=None))
        self.assertEqual(p['price_text'],'1990')
        self.assertEqual(p['sold_text'],'已售1.2万+')
        self.assertIsNone(p['sold'])
        self.assertIsNone(d.number('1.2万'))
        self.assertIsNone(d.number(True))
        self.assertIsNone(d.number(float('nan')))
        self.assertEqual(d.trend_rows({'dailyData':[{'dateKey':'20260230'},{'dateKey':'20260101','searchScore':0}]}),[{'date':'2026-01-01',**d.metrics({'searchScore':0})}])

    def test_additive_migration_preserves_monitor_data(self):
        self.db.execute('INSERT INTO products(id,title) VALUES (?,?)',('e'*24,'已有商品'))
        self.db.migrate();self.db.migrate()
        self.assertEqual(self.db.rows('SELECT title FROM products')[0]['title'],'已有商品')
        self.assertEqual(self.db.rows('PRAGMA user_version')[0]['user_version'],10)

    def test_auth_csrf_and_no_paid_calls_on_reads(self):
        for name,role in [('admin','admin'),('reader','viewer')]:
            self.db.execute('INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)',(name,'unused',role,stamp()))
        token,csrf=security.create_session(self.db,1)
        reader,reader_csrf=security.create_session(self.db,2)
        app=Application(self.db,self.worker,self.root,self.root)
        def request(path,body=None,t=token,c=csrf):
            raw=json.dumps(body or {}).encode()
            env={'REQUEST_METHOD':'GET' if body is None else 'POST','PATH_INFO':'/api/discovery/'+path,'QUERY_STRING':'','CONTENT_TYPE':'application/json','CONTENT_LENGTH':str(len(raw)),'wsgi.input':io.BytesIO(raw),'HTTP_HOST':'localhost:8765','wsgi.url_scheme':'http','HTTP_COOKIE':'radar_session='+t,'HTTP_X_CSRF_TOKEN':c}
            result={}
            def begin(status,headers):result['status']=int(status.split()[0])
            result['data']=json.loads(b''.join(app(env,begin)))
            return result
        self.assertEqual(request('state',t='')['status'],401)
        self.assertEqual(request('state',t=reader)['status'],200)
        for path in ('start','save','monitor','cancel','keyword-save','keyword-delete'):
            self.assertEqual(request(path,{},t=reader,c=reader_csrf)['status'],403)
            self.assertEqual(request(path,{},c='wrong')['status'],403)
        for path in ('state','products','keywords'):
            response=request(path)
            self.assertEqual(response['status'],200)
            self.assertNotIn('fixture-only-key',json.dumps(response))
        self.assertEqual(Client.calls,[])


class TransportTests(unittest.TestCase):
    def test_forbidden_reason_uses_allowlisted_diagnosis_without_leaking_response(self):
        cases=[({'detail':'API token lacks required permissions'},'route_permission',False),
               ({'error':{'code':'capability_denied'}},'route_permission',False),
               ({'detail':'Email is not verified'},'email_unverified',True),
               ({'detail':'Account is disabled'},'account_disabled',True),
               ({'detail':'Unexpected denial fixture-secret-key'},'unknown',True)]
        for payload,reason,fatal in cases:
            client=d.DiscoveryClient('fixture-secret-key',lambda:None,lambda _:None)
            class Opener:
                def open(self,*args,**kwargs):
                    raise HTTPError('https://api.tikhub.io',403,'Forbidden',{},io.BytesIO(json.dumps(payload).encode()))
            client.opener=Opener()
            with self.assertRaises(d.DiscoveryAPIError) as error:client.call('suggest',{'keyword':'冬至'})
            self.assertEqual(error.exception.reason,reason)
            self.assertEqual(error.exception.fatal,fatal)
            self.assertIn('搜索联想词',str(error.exception))
            self.assertNotIn('fixture-secret-key',str(error.exception))
            self.assertNotIn('Unexpected denial',str(error.exception))
            self.assertEqual(client.requests,1)
        self.assertEqual(d.forbidden_reason(b'<html>Forbidden</html>'),'unknown')

    def test_post_utf8_static_endpoint_and_nested_envelope(self):
        client=d.DiscoveryClient('fixture-key',lambda:None,lambda _:None)
        class Response(io.BytesIO):pass
        class Opener:
            def open(self,request,timeout):
                self.request=request
                return Response(json.dumps({'code':200,'data':{'code':0,'data':{'searchWordData':{'searchScore':1}}}}).encode())
        client.opener=opener=Opener()
        result=client.call('stat',{'search_word':'英语'})
        self.assertEqual(result['searchWordData']['searchScore'],1)
        self.assertEqual(json.loads(opener.request.data)['search_word'],'英语')
        self.assertEqual(opener.request.method,'POST')
        self.assertEqual(opener.request.full_url,'https://api.tikhub.io/api/v1/xiaohongshu/pgy/get_keyword_stat')
        self.assertEqual(client.requests,1)

    def test_no_retry_and_sanitized_errors(self):
        client=d.DiscoveryClient('fixture-key',lambda:None,lambda _:None)
        class Opener:
            def open(self,*args,**kwargs):
                raise HTTPError('https://api.tikhub.io',429,'fixture-key',{},None)
        client.opener=Opener()
        with self.assertRaises(d.TrackingError) as error:client.call('products',{'keyword':'英语','page':1})
        self.assertTrue(error.exception.fatal)
        self.assertNotIn('fixture-key',str(error.exception))
        self.assertEqual(client.requests,1)
        client.requests=d.MAX_REQUESTS
        with self.assertRaises(d.TrackingError):client.call('stat',{})
        self.assertEqual(client.requests,d.MAX_REQUESTS)


if __name__=='__main__':unittest.main()
