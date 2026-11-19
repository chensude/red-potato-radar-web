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
    def request(self,path,body=None,token=None,csrf=None):
        raw=json.dumps(body).encode() if body is not None else b''
        route,_,query=path.partition('?')
        env={'REQUEST_METHOD':'POST' if body is not None else 'GET','PATH_INFO':route,'QUERY_STRING':query,
             'HTTP_HOST':'localhost','wsgi.url_scheme':'http','wsgi.input':io.BytesIO(raw),'CONTENT_TYPE':'application/json',
             'CONTENT_LENGTH':str(len(raw)),'HTTP_COOKIE':'radar_session='+(token or self.owner),'HTTP_X_CSRF_TOKEN':csrf or self.csrf,'REMOTE_ADDR':'127.0.0.1'}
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
        member=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(uid,))[0];app=self.app.runtime.get(member)
        with app.db.connect() as c:self.assertTrue(c.execute('SELECT data FROM course_assets WHERE id=?',(aid,)).fetchone()[0].startswith(PREFIX))
        self.assertTrue(list((self.data/'files'/member['id']).rglob('*')))
        legacy=self.request('/api/note-image-upload',{'data':base64.b64encode(image.getvalue()).decode()},token,csrf)
        self.assertEqual(legacy['status'],201,legacy)
        image_id=legacy['data']['image']['id']
        self.assertEqual(self.request('/api/note-images/'+image_id,token=token)['data'],image.getvalue())
        self.assertEqual(self.request('/api/note-images/'+image_id)['status'],404)
    def test_quota_reservations_and_persistent_queue(self):
        uid,token,csrf,_=self.member()
        member=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(uid,))[0]
        self.request('/api/admin/members/update',{'id':uid,'image_daily_limit':1})
        self.app.runtime.charge(member,'image')
        with self.assertRaises(ValueError):self.app.runtime.charge(member,'image')
        from radar.task_queue import enqueue
        enqueue(self.app.runtime,member,'course','some-task',{})
        fresh=MultiUserApplication(Application(self.db,Worker(self.db,self.data),ROOT,self.data))
        self.assertEqual(fresh.db.rows("SELECT status FROM service_tasks WHERE target='some-task'")[0]['status'],'queued')

    def test_viewer_csrf_keys_and_monitor_state_cross_process(self):
        from unittest.mock import patch
        uid,token,csrf,_=self.member()
        ws=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(uid,))[0];scoped=self.app.runtime.get(ws)
        with patch.dict(os.environ,{'APIMART_API_KEY':'owner-only-key','TIKHUB_API_KEY':'owner-only-collection-key'}):
            self.assertEqual(scoped.studio.key(),'');self.assertEqual(scoped.worker.notes.key(),'')
            self.request('/api/admin/members/update',{'id':uid,'shared_ai':True})
            self.assertEqual(scoped.studio.key(),'owner-only-key')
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
