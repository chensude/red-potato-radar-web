"""Real MySQL migration/backup round-trip. Never contacts paid providers."""
import argparse
import base64
import io
import json
import os
from pathlib import Path
import secrets
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit,urlunsplit
from PIL import Image
from radar.database import Database
from radar.web import Application
from radar.worker import Worker
from radar.security import password_hash
from radar.mysql_database import MySQLDatabase
from radar.timeutil import stamp
from scripts import manage

ROOT=Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.environ.get('RADAR_TEST_MYSQL_URL'),'Requires isolated MySQL test server')
class MigrationRoundTrip(unittest.TestCase):
    def test_legacy_migration_externalization_and_backup_restore(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);source=folder/'old';source.mkdir();target=folder/'target';restored=folder/'restored'
            db=Database(source/'monitor.db')
            db.execute("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner',?,'admin')",(password_hash('test-owner-password'),))
            app=Application(db,Worker(db,source),ROOT,source);p=app.production.save({})
            raw=io.BytesIO();Image.new('RGB',(160,90),'green').save(raw,'PNG')
            app.production.upload({'id':p['id'],'version':p['version'],'kind':'master_id','data':base64.b64encode(raw.getvalue()).decode()})
            asset=db.rows('SELECT id,data FROM course_assets')[0];original=asset['data']
            jid=secrets.token_hex(12)
            db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',(jid,p['id'],'master','running',json.dumps({'tasks':{},'done':[],'submitting':-1}),'submitting',stamp()))
            before=(source/'monitor.db').read_bytes()
            base=urlsplit(os.environ['RADAR_TEST_MYSQL_URL']);schema='radar_move_'+secrets.token_hex(4)
            url=urlunsplit(base._replace(path='/'+schema))
            with patch.dict(os.environ,{'RADAR_DATABASE_URL':url,'RADAR_DATA_DIR':str(target),'RADAR_S3_BUCKET':''}):
                manage.migrate_sqlite(argparse.Namespace(source=str(source/'monitor.db'),source_data_dir=str(source),apply=True))
                moved=MySQLDatabase(url,target/'monitor.db')
                self.assertEqual(moved.rows('SELECT data FROM course_assets WHERE id=?',(asset['id'],))[0]['data'],original)
                self.assertEqual(moved.rows('SELECT status FROM course_jobs WHERE id=?',(jid,))[0]['status'],'unknown')
                manage.externalize(argparse.Namespace())
                with moved.connect() as c:self.assertTrue(c.execute('SELECT data FROM course_assets WHERE id=?',(asset['id'],)).fetchone()['data'].startswith(b'RADAR-BLOB-v1:'))
                from radar.tenancy import MultiUserApplication
                from radar.task_queue import enqueue
                runtime=MultiUserApplication(Application(moved,Worker(moved,target),ROOT,target)).runtime
                with moved.connect() as c:uid=c.execute("INSERT INTO users(username,password_hash,role) VALUES('friend',?,'member')",(password_hash('friend-test-password'),)).lastrowid
                ws=runtime.workspace({'id':uid,'username':'friend','role':'member'});personal=runtime.get(ws)
                friend_project=personal.production.save({})
                personal.production.upload({'id':friend_project['id'],'version':friend_project['version'],'kind':'master_id','data':base64.b64encode(raw.getvalue()).decode()})
                enqueue(runtime,ws,'course','queued-before-backup',{})
                archive=folder/'backups'/'round-trip.tar.gz'
                manage.backup(argparse.Namespace(output=str(archive),allow_pending=True))
            restore_url=urlunsplit(base._replace(path='/radar_restore_'+secrets.token_hex(4)))
            with patch.dict(os.environ,{'RADAR_DATABASE_URL':restore_url,'RADAR_DATA_DIR':str(restored),'RADAR_S3_BUCKET':''}):
                manage.restore(argparse.Namespace(source=str(archive)))
                restored_db=MySQLDatabase(restore_url,restored/'monitor.db')
                self.assertEqual(restored_db.rows('SELECT id FROM course_projects')[0]['id'],p['id'])
                self.assertEqual(restored_db.rows('SELECT status FROM course_jobs WHERE id=?',(jid,))[0]['status'],'unknown')
                manage.verify_blob_files(restored,restored_db)
                self.assertEqual(restored_db.rows("SELECT status FROM service_tasks WHERE target='queued-before-backup'")[0]['status'],'interrupted')
                friend_db=MySQLDatabase(restore_url,restored/'unused.db',schema=restored_db.schema+'_w_'+ws['id'],initialize=False)
                self.assertEqual(friend_db.rows('SELECT id FROM course_projects')[0]['id'],friend_project['id'])
                manage.verify_blob_files(restored,friend_db)
                self.assertEqual(restored_db.cleanup()['snapshots_deleted'],0)
                with self.assertRaises(SystemExit):manage.restore(argparse.Namespace(source=str(archive)))
            self.assertEqual((source/'monitor.db').read_bytes(),before)


@unittest.skipUnless(os.environ.get('RADAR_TEST_MYSQL_URL'),'Requires isolated MySQL test server')
class ExistingMySQLFlows(unittest.TestCase):
    def run_existing(self,module_name,class_name,method):
        import importlib
        module=importlib.import_module(module_name)
        def factory(path):return MySQLDatabase(os.environ['RADAR_TEST_MYSQL_URL'],path,schema='radar_flow_'+secrets.token_hex(4))
        with patch.object(module,'Database',factory):
            case=getattr(module,class_name)(method);case.setUp()
            try:getattr(case,method)()
            finally:case.tearDown()
    def test_full_product_export(self):self.run_existing('tests.test_course_studio','CourseTests','test_full_product_export')
    def test_note_composition_and_order(self):self.run_existing('tests.test_course_studio','CourseTests','test_note_compose_changes_only_selected_note_and_cover_order')
    def test_research_evidence_and_listing(self):self.run_existing('tests.test_opportunities','OpportunityTests','test_link_to_ai_candidate_to_approved_asset')
    def test_project_scoped_deletion(self):self.run_existing('tests.test_course_studio','CourseTests','test_delete_project_is_admin_only_atomic_and_project_scoped')


class CoverRecoveryTest(unittest.TestCase):
    def test_once_only_and_ambiguous_submission_is_not_retried(self):
        from radar.tenancy import MultiUserApplication
        from radar.research_covers import ResearchCovers
        from radar.task_queue import interrupt_task
        with tempfile.TemporaryDirectory() as directory:
            data=Path(directory);db=Database(data/'test.db')
            db.execute("INSERT INTO users(id,username,password_hash,role) VALUES(1,'owner',?,'admin')",(password_hash('test-owner-password'),))
            runtime=MultiUserApplication(Application(db,Worker(db,data),ROOT,data)).runtime
            ws=runtime.workspace({'id':1,'username':'owner','role':'admin'});app=runtime.get(ws)
            oid='a'*24;db.execute('INSERT INTO opportunities(id,title,analysis,created_at,updated_at) VALUES(?,?,?,?,?)',(oid,'初中地理互动课件','{}',stamp(),stamp()))
            app.studio.key=lambda:'mock-key';cover=ResearchCovers(app)
            cover.ensure(oid);cover.ensure(oid)
            self.assertEqual(len(db.rows("SELECT id FROM service_tasks WHERE kind='cover'")),1)
            client=unittest.mock.Mock();client.request.side_effect=TimeoutError('ambiguous')
            app.production.client=lambda:client
            with self.assertRaises(TimeoutError):cover.run(oid)
            self.assertEqual(db.rows('SELECT status FROM research_covers')[0]['status'],'unknown')
            with self.assertRaises(ValueError):cover.run(oid)
            self.assertEqual(client.request.call_count,1)
            db.execute("UPDATE research_covers SET status='submitting'")
            interrupt_task(runtime,{'workspace_id':'main','kind':'cover','target':oid})
            self.assertEqual(db.rows('SELECT status FROM research_covers')[0]['status'],'unknown')


if __name__=='__main__':unittest.main()
