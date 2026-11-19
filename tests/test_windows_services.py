"""Windows/SQLite activation and real web/worker lifecycle; no paid requests."""
from contextlib import closing,redirect_stdout
import http.cookiejar
import io
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock,patch
from urllib.error import HTTPError
from urllib.request import build_opener,HTTPCookieProcessor,Request

from app import acquire_lock
from radar.database import Database
from radar.security import password_hash
from radar.web import Application
from radar.worker import Worker
from radar import windows_services as services
from radar.tenancy import MeteredAI
from radar.timeutil import stamp

ROOT=Path(__file__).resolve().parents[1]
PASSWORD='windows-test-password'


class WindowsActivationTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.data=Path(self.tmp.name)
        self.env=patch.dict(os.environ,{'RADAR_MULTIUSER':'1','RADAR_DATABASE_URL':'','RADAR_S3_BUCKET':'','RADAR_SERVICE_STOP_FILE':''})
        self.env.start();self.addCleanup(self.env.stop)

    def legacy(self):
        db=Database(self.data/'monitor.db')
        db.execute("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner',?,'admin')",(password_hash(PASSWORD),))
        db.execute("INSERT INTO users(id,username,password_hash,role) VALUES(2,'oldviewer',?,'viewer')",(password_hash(PASSWORD),))
        app=Application(db,Worker(db,self.data),ROOT,self.data);project=app.production.save({})
        for jid,data in [('known',{'tasks':{'0':'existing-provider-task'}}),('uncertain',{'submitting':0})]:
            target=project if jid=='known' else app.production.save({})
            db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',(jid,target['id'],'pages','running',json.dumps(data),'running',stamp()))
        return db,project

    def test_activation_snapshots_old_data_assigns_owner_and_never_submits(self):
        db,project=self.legacy()
        with patch('radar.research.APIMart.request',side_effect=AssertionError('No provider calls')):
            services.prepare(ROOT,self.data,services.environment(self.data))
        report=json.loads((self.data/'windows-multiuser.json').read_text(encoding='utf-8'))
        self.assertEqual(report['legacy_owner'],{'owner_id':1,'name':'owner'})
        with closing(sqlite3.connect(report['backup'])) as backup:
            self.assertEqual(backup.execute('PRAGMA integrity_check').fetchone()[0],'ok')
            self.assertIsNotNone(backup.execute('SELECT id FROM course_projects WHERE id=?',(project['id'],)).fetchone())
            self.assertEqual(dict(backup.execute('SELECT id,status FROM course_jobs')),{'known':'running','uncertain':'running'})
            self.assertEqual(backup.execute('SELECT COUNT(*) FROM workspaces').fetchone()[0],0)
        self.assertEqual(db.rows('SELECT id FROM course_projects WHERE id=?',(project['id'],))[0]['id'],project['id'])
        self.assertEqual({r['id']:r['status'] for r in db.rows('SELECT id,status FROM course_jobs')},{'known':'paused','uncertain':'unknown'})
        self.assertEqual(json.loads(db.rows("SELECT data FROM course_jobs WHERE id='known'")[0]['data'])['tasks']['0'],'existing-provider-task')
        member=db.rows('SELECT * FROM workspaces WHERE owner_id=2')[0]
        self.assertNotEqual(member['id'],'main')
        # Activation does not populate a friend's workspace with the owner's data.
        self.assertFalse((self.data/'workspaces'/member['id']).exists())
        services.prepare(ROOT,self.data,services.environment(self.data))
        self.assertEqual(len(list((self.data/'backups').glob('*.db'))),1)

    def test_active_web_or_worker_blocks_activation_before_snapshot(self):
        self.legacy();(self.data/'worker').mkdir()
        for directory in (self.data,self.data/'worker'):
            with acquire_lock(directory):
                with self.assertRaises(SystemExit):services.prepare(ROOT,self.data,services.environment(self.data))
            self.assertFalse((self.data/'windows-multiuser.json').exists())
            self.assertFalse((self.data/'backups').exists())

    def test_sqlite_defaults_shared_environment_and_explicit_legacy_rejected(self):
        with patch.dict(os.environ,{},clear=True):
            env=services.environment(self.data)
            self.assertEqual(env['RADAR_MULTIUSER'],'1');self.assertEqual(env['RADAR_TASK_CONCURRENCY'],'2')
            self.assertEqual(env['RADAR_DATA_DIR'],str(self.data))
        with patch.dict(os.environ,{'RADAR_DATABASE_URL':'mysql://configured/db','RADAR_TASK_CONCURRENCY':'3'}):
            env=services.environment(self.data)
            self.assertEqual(env['RADAR_DATABASE_URL'],'mysql://configured/db');self.assertEqual(env['RADAR_TASK_CONCURRENCY'],'3')
        with patch.dict(os.environ,{'RADAR_MULTIUSER':'0'}):
            with self.assertRaisesRegex(RuntimeError,'RADAR_MULTIUSER'):services.environment(self.data)

    def test_port_conflicts_do_not_kill_or_modify_another_service(self):
        with socket.socket() as listener:
            listener.bind(('127.0.0.1',0));listener.listen()
            with self.assertRaisesRegex(RuntimeError,'端口'):services.check_port('127.0.0.1',listener.getsockname()[1])
            self.assertGreater(listener.fileno(),0)
        self.assertFalse((self.data/'windows-multiuser.json').exists())

    def test_shutdown_prevents_new_paid_submission_and_quota_reservation(self):
        runtime=Mock();runtime.stopping=threading.Event();runtime.stopping.set()
        ai=MeteredAI(runtime,{'id':'main'},'not-a-real-key',{'base_url':'https://api.apimart.ai/v1'})
        with patch('radar.research.APIMart.request') as provider:
            with self.assertRaises(Exception) as result:ai.request('/images/generations',{'prompt':'never sent'})
        self.assertTrue(result.exception.definite_no_submission)
        self.assertEqual(result.exception.http_status,499)
        runtime.charge.assert_not_called();provider.assert_not_called()

    def test_worker_start_failure_cleans_only_owned_web(self):
        output=io.StringIO()
        with patch.object(services,'prepare'),redirect_stdout(output):
            with self.assertRaisesRegex(RuntimeError,'启动失败'):
                with services.Services(ROOT,[sys.executable],self.data) as launcher:
                    web=launcher.spawn([sys.executable,'-c','import time;time.sleep(60)'])
                    # Exited child is diagnosed without accepting a stale ready file.
                    launcher.start('worker',[sys.executable,'-c',"print('fixture worker error',flush=True);raise SystemExit(2)"])
            self.assertIsNotNone(web.poll())
            self.assertFalse(list((self.data/'service-state').iterdir()))
        self.assertIn('fixture worker error',output.getvalue())

    def test_corrupt_activation_record_is_not_silently_overwritten(self):
        for content in ('not-json','[]','{"version":2}'):
            (self.data/'windows-multiuser.json').write_text(content)
            with self.assertRaisesRegex(RuntimeError,'启动记录异常'):
                services.prepare(ROOT,self.data,services.environment(self.data))
            self.assertEqual((self.data/'windows-multiuser.json').read_text(),content)

    def test_windows_verification_remains_available_in_durable_queue(self):
        from radar import task_queue
        runtime=Mock();workspace={'id':'main','owner_id':1}
        runtime.db.rows.return_value=[workspace];runtime.policy.return_value={'disabled':False}
        app=runtime.get.return_value;app.worker.jobs={}
        task={'id':'fixture','workspace_id':'main','kind':'monitor','target':'verify','payload':json.dumps({'id':'verify','kind':'verification','status':'queued'}),'cancel_requested':False}
        with patch.object(task_queue.os,'name','nt'):task_queue.execute(runtime,task)
        app.worker.verification.assert_called_once()
        self.assertEqual(app.worker.verification.call_args.args[0]['status'],'done')

    def test_http_custom_options_are_shared_with_worker(self):
        host,port,data=services.http_options(ROOT,['--host','127.0.0.2','--port','18765','--data-dir',str(self.data),'--no-open'])
        self.assertEqual((host,port,data),('127.0.0.2',18765,self.data.resolve()))
        with patch.object(services,'check_port') as check,patch.object(services,'Services') as group:
            group.return_value.__enter__.return_value.wait.return_value=0
            self.assertEqual(services.serve_http(ROOT,[sys.executable],['--host',host,'--port',str(port),'--data-dir',str(data)]),0)
        check.assert_called_once_with(host,port)
        group.assert_called_once_with(ROOT,[sys.executable],data)
        active=group.return_value.__enter__.return_value
        self.assertEqual(active.start.call_args.kwargs['probe_host'],host);active.start_worker.assert_called_once()


class BrowserClient:
    def __init__(self,base):
        self.base=base;self.csrf='';self.opener=build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def request(self,path,body=None):
        raw=None if body is None else json.dumps(body).encode()
        headers={'Content-Type':'application/json','X-CSRF-Token':self.csrf,'Origin':self.base}
        try:
            with self.opener.open(Request(self.base+path,data=raw,headers=headers),timeout=10) as response:
                return response.status,json.loads(response.read())
        except HTTPError as error:return error.code,json.loads(error.read())
    def login(self,name,password=PASSWORD):
        status,data=self.request('/api/login',{'username':name,'password':password})
        if status!=200:raise AssertionError((status,data))
        self.csrf=data['csrf'];return data


class RealWindowsServicesTests(unittest.TestCase):
    def test_real_web_worker_isolation_durable_queue_stop_and_restart(self):
        with tempfile.TemporaryDirectory() as directory,patch.dict(os.environ,{'RADAR_DATABASE_URL':'','RADAR_MULTIUSER':'1','RADAR_S3_BUCKET':'','RADAR_TASK_CONCURRENCY':'2'}):
            data=Path(directory);db=Database(data/'monitor.db')
            db.execute("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner',?,'admin')",(password_hash(PASSWORD),))
            db.external_tasks=True
            original=Application(db,Worker(db,data),ROOT,data).production.save({})
            with socket.socket() as probe:probe.bind(('127.0.0.1',0));port=probe.getsockname()[1]
            command=[sys.executable,'-u',str(ROOT/'app.py'),'--host','127.0.0.1','--port',str(port),'--data-dir',str(data),'--no-open']
            base='http://127.0.0.1:'+str(port)
            with services.Services(ROOT,[sys.executable],data) as launcher:
                web=launcher.start('web',command,port);worker=launcher.start_worker()
                owner=BrowserClient(base)
                self.assertTrue(owner.request('/api/bootstrap')[1]['invite_registration'])
                owner.login('owner')
                self.assertEqual(owner.request('/api/production/projects')[1]['projects'][0]['id'],original['id'])
                invite=owner.request('/api/admin/invitations/create',{})[1]['code']
                friend=BrowserClient(base)
                self.assertEqual(friend.request('/api/register',{'username':'friend','password':PASSWORD,'invite':invite})[0],201)
                friend.login('friend')
                self.assertEqual(friend.request('/api/production/projects')[1]['projects'],[])
                private=friend.request('/api/production/save',{})[1]
                self.assertEqual(owner.request('/api/production/project?id='+private['id'])[0],404)
                self.assertEqual(friend.request('/api/production/project?id='+original['id'])[0],404)
                self.assertEqual(friend.request('/api/admin/members')[0],403)
                # A real cross-process task, entirely local and non-billable.
                status,job=friend.request('/api/cleanup',{'confirm':True})
                self.assertEqual(status,201,job)
                deadline=time.monotonic()+15
                while time.monotonic()<deadline:
                    state=friend.request('/api/jobs?id='+job['id'])[1]
                    if state['status'] not in ('queued','running'):break
                    time.sleep(.1)
                self.assertEqual(state['status'],'done',state)
                self.assertIn('snapshots_deleted',state['result'])
                with self.assertRaises(SystemExit):
                    with acquire_lock(data/'worker'):pass
            self.assertIsNotNone(web.poll());self.assertIsNotNone(worker.poll())
            services.check_port('127.0.0.1',port)
            self.assertFalse(list((data/'service-state').iterdir()))
            with services.Services(ROOT,[sys.executable],data) as restarted:
                restarted.start('web',command,port);restarted.start_worker()
                friend=BrowserClient(base);friend.login('friend')
                self.assertEqual(friend.request('/api/production/projects')[1]['projects'][0]['id'],private['id'])
                self.assertEqual(friend.request('/api/jobs?id='+job['id'])[1]['status'],'done')

    @unittest.skipUnless(os.name=='nt','Windows Job Object lifecycle')
    def test_force_closed_owner_kills_owned_child_and_grandchild_only(self):
        import ctypes
        from ctypes import wintypes
        api=ctypes.WinDLL('kernel32',use_last_error=True)
        api.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];api.OpenProcess.restype=wintypes.HANDLE
        api.WaitForSingleObject.argtypes=[wintypes.HANDLE,wintypes.DWORD];api.WaitForSingleObject.restype=wintypes.DWORD
        api.CloseHandle.argtypes=[wintypes.HANDLE]
        def alive(pid):
            handle=api.OpenProcess(0x00100000,False,pid)
            if not handle:return False
            try:return api.WaitForSingleObject(handle,0)==258
            finally:api.CloseHandle(handle)
        # All fixture processes are explicitly owned, and never call providers.
        fixture=ROOT/'tests'/'windows_process_fixture.py'
        with tempfile.TemporaryDirectory() as directory:
            report=Path(directory)/'processes.json'
            unrelated=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)'])
            parent=subprocess.Popen([sys.executable,str(fixture),str(report)],cwd=ROOT)
            try:
                deadline=time.monotonic()+10
                while not report.exists() and parent.poll() is None and time.monotonic()<deadline:time.sleep(.05)
                self.assertTrue(report.exists(),'Fixture did not become ready')
                owned=json.loads(report.read_text());self.assertTrue(all(alive(pid) for pid in owned))
                parent.terminate();parent.wait(timeout=5)
                deadline=time.monotonic()+10
                while any(alive(pid) for pid in owned) and time.monotonic()<deadline:time.sleep(.05)
                self.assertFalse(any(alive(pid) for pid in owned))
                self.assertIsNone(unrelated.poll())
            finally:
                if parent.poll() is None:parent.terminate();parent.wait(timeout=5)
                unrelated.terminate();unrelated.wait(timeout=5)


if __name__=='__main__':unittest.main()
