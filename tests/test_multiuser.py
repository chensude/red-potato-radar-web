import base64
import io
import json
from pathlib import Path
import tempfile
import unittest
import os
import secrets
from radar.database import Database
from radar.worker import Worker
from radar.web import Application
from radar.tenancy import MultiUserApplication
from radar.security import password_hash,create_session
from radar.blob_store import PREFIX

ROOT=Path(__file__).resolve().parents[1]


class MultiUserTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.data=Path(self.tmp.name);self.db=Database(self.data/'monitor.db')
        self.db.execute("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner',?,'admin')",(password_hash('password-for-test'),))
        self.app=MultiUserApplication(Application(self.db,Worker(self.db,self.data),ROOT,self.data))
        self.owner,self.csrf=create_session(self.db,1)
    def tearDown(self):self.tmp.cleanup()
    def request(self,path,body=None,token=None,csrf=None,method=None,etag=''):
        raw=json.dumps(body).encode() if body is not None else b''
        route,_,query=path.partition('?')
        env={'REQUEST_METHOD':method or ('POST' if body is not None else 'GET'),'PATH_INFO':route,'QUERY_STRING':query,
             'HTTP_HOST':'localhost','wsgi.url_scheme':'http','wsgi.input':io.BytesIO(raw),'CONTENT_TYPE':'application/json',
             'CONTENT_LENGTH':str(len(raw)),'HTTP_COOKIE':'radar_session='+(token or self.owner),'HTTP_X_CSRF_TOKEN':csrf or self.csrf,'REMOTE_ADDR':'127.0.0.1','HTTP_IF_NONE_MATCH':etag}
        result={}
        def response(status,headers):result.update(status=int(status.split()[0]),headers=headers)
        value=b''.join(self.app(env,response));result['data']=json.loads(value) if value.startswith(b'{') else value
        return result
    def member(self,name='friend'):
        invite=self.request('/api/admin/invitations/create',{})['data']['code']
        response=self.request('/api/register',{'username':name,'password':'friend-test-pass','invite':invite})
        self.assertEqual(response['status'],201,response)
        uid=self.db.rows('SELECT id FROM users WHERE username=?',(name,))[0]['id'];token,csrf=create_session(self.db,uid)
        return uid,token,csrf,invite
    def test_invite_single_use_member_isolation_and_admin_switch(self):
        uid,token,csrf,invite=self.member()
        self.assertEqual(self.request('/api/register',{'username':'other','password':'other-test-pass','invite':invite})['status'],400)
        own=self.request('/api/production/save',{})['data'];friend=self.request('/api/production/save',{},token,csrf)['data']
        self.assertNotEqual(own['id'],friend['id'])
        self.assertEqual(self.request('/api/production/project?id='+own['id'],token=token)['status'],404)
        self.assertEqual(self.request('/api/production/projects',token=token)['data']['projects'][0]['id'],friend['id'])
        self.assertEqual(self.request('/api/admin/members',token=token)['status'],403)
        self.assertEqual(self.request('/api/workspaces/select',{'id':'main'},token,csrf)['status'],403)
        member=self.request('/api/admin/members')['data']['users'][1]
        self.assertEqual(self.request('/api/workspaces/select',{'id':member['workspace']['id']})['status'],200)
        self.assertEqual(self.request('/api/production/project?id='+friend['id'])['status'],200)
        self.assertEqual(self.request('/api/me')['data']['role'],'admin')

    def test_invitation_details_and_recopied_link_are_private_and_single_use(self):
        created=self.request('/api/admin/invitations/create',{})['data']
        stored=self.db.rows('SELECT * FROM invitations WHERE id=?',(created['id'],))[0]
        self.assertNotIn(created['code'],json.dumps(stored))
        self.assertTrue(stored['token_ciphertext'])
        listing=self.request('/api/admin/invitations')['data']['invitations'][0]
        self.assertEqual(listing['creator_name'],'owner');self.assertEqual(listing['can_copy'],1)
        for secret in ('token_hash','token_ciphertext','code'):self.assertNotIn(secret,listing)
        self.assertEqual(self.request('/api/admin/invitations/link',{'id':created['id']})['data']['code'],created['code'])
        for verb in ('PUT','DELETE'):
            self.assertEqual(self.request('/api/admin/invitations/reissue',{'id':created['id']},csrf='wrong',method=verb)['status'],405)
        self.app=MultiUserApplication(Application(self.db,Worker(self.db,self.data),ROOT,self.data))
        self.assertEqual(self.request('/api/admin/invitations/link',{'id':created['id']})['data']['code'],created['code'])
        registered=self.request('/api/register',{'username':'invited','password':'friend-test-pass','invite':created['code']})
        self.assertEqual(registered['status'],201,registered)
        self.assertEqual(self.request('/api/admin/invitations')['data']['invitations'][0]['used_by_name'],'invited')
        for action in ('link','reissue'):
            self.assertEqual(self.request('/api/admin/invitations/'+action,{'id':created['id']})['status'],409)
        uid=self.db.rows("SELECT id FROM users WHERE username='invited'")[0]['id'];token,csrf=create_session(self.db,uid)
        self.assertEqual(self.request('/api/admin/invitations',token=token)['status'],403)
        self.assertEqual(self.request('/api/admin/invitations/link',{'id':created['id']},token,csrf)['status'],403)

    def test_legacy_invitation_can_be_explicitly_replaced_without_recovering_old_token(self):
        created=self.request('/api/admin/invitations/create',{})['data']
        self.db.execute("UPDATE invitations SET token_ciphertext='' WHERE id=?",(created['id'],))
        before=self.db.rows('SELECT * FROM invitations WHERE id=?',(created['id'],))[0]
        self.assertEqual(self.request('/api/admin/invitations')['data']['invitations'][0]['can_copy'],0)
        self.assertEqual(self.request('/api/admin/invitations/link',{'id':created['id']})['status'],400)
        replaced=self.request('/api/admin/invitations/reissue',{'id':created['id']})
        self.assertEqual(replaced['status'],200,replaced)
        self.assertNotEqual(replaced['data']['code'],created['code'])
        self.assertEqual(self.db.rows('SELECT expires_at FROM invitations WHERE id=?',(created['id'],))[0]['expires_at'],before['expires_at'])
        old=self.request('/api/register',{'username':'oldlink','password':'friend-test-pass','invite':created['code']})
        self.assertEqual(old['status'],400,old)
        self.assertFalse(self.db.rows("SELECT id FROM users WHERE username='oldlink'"))
        self.assertEqual(self.request('/api/admin/invitations/link',{'id':created['id']})['data']['code'],replaced['data']['code'])

    def test_revoked_expired_and_missing_key_invitations_cannot_be_copied(self):
        for state in ('revoked','expired'):
            created=self.request('/api/admin/invitations/create',{})['data']
            if state=='revoked':self.request('/api/admin/invitations/revoke',{'id':created['id']})
            else:self.db.execute("UPDATE invitations SET expires_at='2000-01-01T00:00:00+08:00' WHERE id=?",(created['id'],))
            for action in ('link','reissue'):
                self.assertEqual(self.request('/api/admin/invitations/'+action,{'id':created['id']})['status'],409)
        created=self.request('/api/admin/invitations/create',{})['data']
        # Missing backup key is reported, not replaced behind the administrator.
        key=self.data/'secrets'/'invitations.key';key.unlink()
        self.assertEqual(self.request('/api/admin/invitations/link',{'id':created['id']})['status'],400)
        self.assertFalse(key.exists())
    def test_disabled_member_sessions_and_private_settings(self):
        uid,token,csrf,_=self.member()
        saved=self.request('/api/xhs/ai-settings',{'model':'gpt-5.6-sol','base_url':'https://api.apimart.ai/v1','protocol':'responses','api_key':'friend-private-test-key'},token,csrf)
        self.assertEqual(saved['status'],200,saved)
        self.assertFalse(self.request('/api/xhs/ai-settings')['data']['key_saved'])
        self.assertTrue(self.request('/api/xhs/ai-settings',token=token)['data']['key_saved'])
        self.assertEqual(self.request('/api/admin/members/update',{'id':uid,'disabled':True})['status'],200)
        self.assertEqual(self.request('/api/me',token=token)['status'],401)
    def test_blobs_are_external_private_and_exports_remain_valid(self):
        from PIL import Image
        image=io.BytesIO();Image.new('RGB',(100,100),'red').save(image,'PNG')
        uid,token,csrf,_=self.member()
        project=self.request('/api/production/save',{},token,csrf)['data']
        uploaded=self.request('/api/production/upload',{'id':project['id'],'version':project['version'],'kind':'master_id','data':base64.b64encode(image.getvalue()).decode()},token,csrf)
        self.assertEqual(uploaded['status'],200,uploaded);aid=uploaded['data']['master_id']
        self.assertEqual(self.request('/api/production/assets/'+aid,token=token)['status'],200)
        self.assertEqual(self.request('/api/production/assets/'+aid)['status'],404)
        preview=self.request('/api/production/assets/'+aid+'?w=960',token=token)
        etag=dict(preview['headers'])['ETag']
        self.assertEqual(dict(preview['headers'])['Cache-Control'],'private, max-age=0, must-revalidate')
        from unittest.mock import patch
        with patch.object(self.app.runtime,'refresh_active',side_effect=AssertionError('image request must skip task scan')):
            cached=self.request('/api/production/assets/'+aid+'?w=960',token=token,etag=etag)
        self.assertEqual(cached['status'],304);self.assertEqual(cached['data'],b'')
        self.assertEqual(self.request('/api/production/assets/'+aid+'?w=960',etag=etag)['status'],404)
        self.assertEqual(self.request('/api/production/assets/'+aid+'?w=960',token='invalid',etag=etag)['status'],401)
        member=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(uid,))[0];app=self.app.runtime.get(member)
        with app.db.connect() as c:self.assertTrue(c.execute('SELECT data FROM course_assets WHERE id=?',(aid,)).fetchone()[0].startswith(PREFIX))
        self.assertTrue(list((self.data/'files'/member['id']).rglob('*')))
        legacy=self.request('/api/note-image-upload',{'data':base64.b64encode(image.getvalue()).decode()},token,csrf)
        self.assertEqual(legacy['status'],201,legacy)
        image_id=legacy['data']['image']['id']
        self.assertEqual(self.request('/api/note-images/'+image_id,token=token)['data'],image.getvalue())
        self.assertEqual(self.request('/api/note-images/'+image_id)['status'],404)
        project=app.production.get(project['id'])
        project.update(outline_confirmed=True,master_confirmed=True,pages=[{
            'number':1,'title':'测试','body':'正文','scene':'课堂','composition':'左文右图','image_id':aid}])
        project=app.production.write(project)
        body={'id':project['id'],'version':project['version'],'kind':'product','reviewed':True}
        result=self.request('/api/production/download',body,token,csrf)
        self.assertEqual(result['status'],200,result);self.assertTrue(result['data'].startswith(b'PK'))
        self.assertEqual(dict(result['headers'])['Cache-Control'],'no-store')
        self.assertEqual(self.request('/api/production/download',body,token,'wrong')['status'],403)
        self.assertEqual(self.request('/api/production/download',body)['status'],404)
        self.request('/api/admin/members/update',{'id':uid,'disabled':True})
        self.assertEqual(self.request('/api/production/assets/'+aid+'?w=960',token=token,etag=etag)['status'],401)
    def test_own_key_requests_ignore_legacy_quotas_and_queue_remains_persistent(self):
        uid,token,csrf,_=self.member()
        member=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(uid,))[0]
        # Existing installations can retain zero allowances; neither members
        # nor administrators should be gated when using their own paid token.
        self.db.execute('INSERT OR REPLACE INTO member_policies VALUES(?,?,?,?,?,?)',(uid,0,1,0,0,'old-config'))
        for kind in ('image','image','text','text'):self.app.runtime.charge(member,kind)
        self.assertEqual(len(self.db.rows('SELECT id FROM service_usage WHERE user_id=? AND source=?',(uid,'own'))),4)
        self.app.runtime.charge(self.db.rows("SELECT * FROM workspaces WHERE id='main'")[0],'image')
        members=self.request('/api/admin/members')['data']['users']
        for item in members:
            for removed in ('shared_ai','ai_daily_limit','image_daily_limit','usage_today'):
                self.assertNotIn(removed,item)
        from radar.task_queue import enqueue
        enqueue(self.app.runtime,member,'course','some-task',{})
        fresh=MultiUserApplication(Application(self.db,Worker(self.db,self.data),ROOT,self.data))
        self.assertEqual(fresh.db.rows("SELECT status FROM service_tasks WHERE target='some-task'")[0]['status'],'queued')

    def test_member_own_tokens_drive_all_ai_clients_without_admin_approval(self):
        from unittest.mock import patch
        from radar.tenancy import MeteredAI
        uid,token,csrf,_=self.member()
        ws=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(uid,))[0]
        scoped=self.app.runtime.get(ws)
        own_ai='friend-private-apimart-key';own_data='friend-private-tikhub-key'
        with patch.dict(os.environ,{'APIMART_API_KEY':'admin-environment-key','TIKHUB_API_KEY':'admin-collection-key'}):
            saved=self.request('/api/xhs/ai-settings',{'api_key':own_ai},token,csrf)
            self.assertEqual(saved['status'],200,saved)
            cfg=self.request('/api/xhs/status',token=token)['data']['config']
            cfg.update(api_key=own_data)
            saved=self.request('/api/xhs/settings',cfg,token,csrf)
            self.assertEqual(saved['status'],200,saved)
            self.assertEqual(scoped.studio.key(),own_ai)
            self.assertEqual(scoped.worker.notes.research.key(),own_ai)
            self.assertEqual(scoped.worker.notes.key(),own_data)
            self.assertEqual(scoped.production.client().key,own_ai)
            self.db.execute('INSERT OR REPLACE INTO member_policies VALUES(?,?,?,?,?,?)',(uid,0,0,0,0,'old-config'))
            with patch('radar.research.APIMart.request',return_value={'fixture':True}) as provider:
                for factory in (scoped.studio.client_factory,scoped.production.client_factory,scoped.studio_images.client_factory,scoped.worker.notes.research.client_factory,scoped.worker.opportunities.ai_factory):
                    client=factory(own_ai,{})
                    self.assertIsInstance(client,MeteredAI)
                    self.assertEqual(client.request('/images/generations',{'prompt':'test only'}),{'fixture':True})
                self.assertEqual(provider.call_count,5)
            self.assertEqual(self.request('/api/me',token=token)['data']['role'],'member')
            self.assertEqual(self.request('/api/admin/members',token=token)['status'],403)
            public=self.request('/api/xhs/ai-settings',token=token)['data']
            self.assertNotIn(own_ai,json.dumps(public));self.assertNotIn(own_data,json.dumps(public))
            # Clearing private credentials must never fall back to an admin key.
            self.assertEqual(self.request('/api/xhs/ai-settings',{'clear_key':True},token,csrf)['status'],200)
            cfg.update(api_key='',clear_key=True)
            self.assertEqual(self.request('/api/xhs/settings',cfg,token,csrf)['status'],200)
            self.assertEqual(scoped.studio.key(),'');self.assertEqual(scoped.worker.notes.key(),'')
            rebuilt=MultiUserApplication(Application(self.db,Worker(self.db,self.data),ROOT,self.data))
            self.assertEqual(rebuilt.runtime.get(ws).studio.key(),'')

    def test_disabled_account_cannot_submit_even_with_own_token(self):
        from unittest.mock import patch
        from radar.tenancy import MeteredAI
        uid,token,csrf,_=self.member()
        ws=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(uid,))[0]
        self.request('/api/admin/members/update',{'id':uid,'disabled':True})
        client=MeteredAI(self.app.runtime,ws,'private-test-key',{})
        with patch('radar.research.APIMart.request') as provider:
            with self.assertRaises(Exception) as error:client.request('/responses',{})
        self.assertTrue(error.exception.definite_no_submission)
        self.assertEqual(error.exception.http_status,403)
        provider.assert_not_called()

    def test_viewer_csrf_keys_and_monitor_state_cross_process(self):
        from unittest.mock import patch
        uid,token,csrf,_=self.member()
        ws=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(uid,))[0];scoped=self.app.runtime.get(ws)
        with patch.dict(os.environ,{'APIMART_API_KEY':'owner-only-key','TIKHUB_API_KEY':'owner-only-collection-key'}):
            self.assertEqual(scoped.studio.key(),'');self.assertEqual(scoped.worker.notes.key(),'')
            # Obsolete saved sharing grants do not expose server credentials.
            self.db.execute('INSERT OR REPLACE INTO member_policies VALUES(?,?,?,?,?,?)',(uid,0,1,100,20,'old-config'))
            self.assertEqual(scoped.studio.key(),'');self.assertEqual(scoped.worker.notes.key(),'')
        self.assertEqual(self.request('/api/production/save',{},token,'wrong-csrf')['status'],403)
        job=scoped.worker.submit('cleanup')
        fresh=MultiUserApplication(Application(self.db,Worker(self.db,self.data),ROOT,self.data))
        self.db.execute("UPDATE service_tasks SET status='running',message='worker is running' WHERE target=?",(job['id'],))
        self.app=fresh
        status=self.request('/api/status',token=token)['data']
        self.assertEqual(status['active']['id'],job['id']);self.assertEqual(status['active']['status'],'running')
        self.request('/api/cancel',{},token,csrf)
        self.assertEqual(self.db.rows('SELECT cancel_requested FROM service_tasks WHERE target=?',(job['id'],))[0]['cancel_requested'],1)
        self.request('/api/admin/members/update',{'id':uid,'role':'viewer'})
        viewer_token,viewer_csrf=create_session(self.db,uid)
        self.assertEqual(self.request('/api/production/save',{},viewer_token,viewer_csrf)['status'],403)


if __name__=='__main__':unittest.main()


@unittest.skipUnless(os.environ.get('RADAR_TEST_MYSQL_URL'),'Set isolated MySQL URL to validate multiuser on MySQL')
class MultiUserMySQLTest(MultiUserTest):
    def setUp(self):
        from radar.mysql_database import MySQLDatabase
        self.tmp=tempfile.TemporaryDirectory();self.data=Path(self.tmp.name)
        self.db=MySQLDatabase(os.environ['RADAR_TEST_MYSQL_URL'],self.data/'monitor.db',schema='radar_multi_'+secrets.token_hex(4))
        self.db.execute("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner',?,'admin')",(password_hash('password-for-test'),))
        self.app=MultiUserApplication(Application(self.db,Worker(self.db,self.data),ROOT,self.data))
        self.owner,self.csrf=create_session(self.db,1)
