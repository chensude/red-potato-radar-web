import os
import unittest
from pathlib import Path
import tempfile
import secrets
from urllib.parse import urlsplit,urlunsplit,quote
from radar.mysql_database import MySQLDatabase,schema_snapshot


class MySQLCompilerTest(unittest.TestCase):
    def setUp(self):self.db=MySQLDatabase('mysql://root@127.0.0.1/radar_test','unused.db',initialize=False)
    def test_repository_sql_compiles(self):
        queries=[
            'SELECT * FROM opportunities WHERE title=? COLLATE NOCASE',
            'INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
            'INSERT OR REPLACE INTO settings VALUES (?,?)',
            'INSERT OR REPLACE INTO member_policies(user_id,disabled,updated_at) VALUES(?,?,?)',
            'INSERT OR IGNORE INTO settings VALUES (?,?)',
            "SELECT json_extract(data,'$.title') title FROM discovery_products",
            "SELECT 'x'||id FROM opportunities",
            'SELECT * FROM course_jobs ORDER BY rowid DESC LIMIT 1',
        ]
        for sql in queries:
            result=self.db.compile(sql)
            self.assertNotIn('?',result);self.assertNotIn('excluded',result)
            self.assertNotIn('ON CONFLICT',result);self.assertNotIn('INSERT OR',result)
    def test_schema_covers_all_modules(self):
        schema=schema_snapshot()
        for name in ('users','course_projects','opportunity_research_jobs','service_tasks','studio_images'):
            self.assertIn(name,schema)


@unittest.skipUnless(os.environ.get('RADAR_TEST_MYSQL_URL'),'Set RADAR_TEST_MYSQL_URL to an isolated MySQL test schema')
class MySQLIntegrationTest(unittest.TestCase):
    def test_deployment_user_can_create_workspaces_without_system_access(self):
        from radar.worker import Worker
        from radar.web import Application
        from radar.tenancy import MultiUserApplication
        from radar.security import password_hash
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);root=MySQLDatabase(os.environ['RADAR_TEST_MYSQL_URL'],folder/'root.db',initialize=False)
            name='qa_'+secrets.token_hex(4);password=secrets.token_hex(24)
            with root.raw_connection(False) as raw:
                with raw.cursor() as c:
                    c.execute('CREATE USER %s@%s IDENTIFIED BY %s',(name,'%',password))
                    c.execute('GRANT ALL PRIVILEGES ON `radar\\_%%`.* TO %s@%s',(name,'%'))
                raw.commit()
            try:
                parsed=urlsplit(root.url);schema='radar_perm_'+secrets.token_hex(4)
                netloc=quote(name)+':'+quote(password)+'@'+parsed.hostname+':'+str(parsed.port or 3306)
                url=urlunsplit(parsed._replace(netloc=netloc,path='/'+schema));db=MySQLDatabase(url,folder/'monitor.db')
                db.execute("INSERT INTO users(username,password_hash,role) VALUES('owner',?,'admin')",(password_hash('test-owner-password'),))
                db.execute("INSERT INTO users(username,password_hash,role) VALUES('friend',?,'member')",(password_hash('test-friend-password'),))
                app=MultiUserApplication(Application(db,Worker(db,folder),Path(__file__).resolve().parents[1],folder))
                friend=db.rows("SELECT id,username,role FROM users WHERE username='friend'")[0]
                scoped=app.runtime.get(app.runtime.workspace(friend))
                self.assertTrue(scoped.production.save({})['id'])
                with self.assertRaises(db.driver.OperationalError):
                    with db.raw_connection() as raw:
                        with raw.cursor() as c:c.execute('SELECT * FROM mysql.user')
            finally:
                with root.raw_connection(False) as raw:
                    with raw.cursor() as c:c.execute('DROP USER %s@%s',(name,'%'))
                    raw.commit()

    def test_migrations_and_repository(self):
        with tempfile.TemporaryDirectory() as directory:
            db=MySQLDatabase(os.environ['RADAR_TEST_MYSQL_URL'],Path(directory)/'unused.db')
            db.migrate()
            db.set_settings({'integration_test':{'nested':'你好'}})
            self.assertEqual(db.settings()['integration_test'],{'nested':'你好'})
            db.execute('INSERT INTO opportunities(id,title,analysis,created_at,updated_at) VALUES(?,?,?,?,?)',('mysql-check','主题','{}','2026','2026'))
            self.assertEqual(db.rows('SELECT title FROM opportunities WHERE id=?',('mysql-check',))[0]['title'],'主题')
            db.execute('DELETE FROM opportunities WHERE id=?',('mysql-check',))
