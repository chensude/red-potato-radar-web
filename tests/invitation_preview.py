"""Loopback-only disposable account/invitation UI fixture. No provider calls."""
from pathlib import Path
import os
import sys
import tempfile

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from radar.database import Database
from radar.security import password_hash,digest
from radar.web import Application
from radar.worker import Worker
from radar.tenancy import MultiUserApplication
from radar.timeutil import stamp,now
from radar.invitations import seal
from radar.windows_services import Services,check_port
from datetime import timedelta
import secrets


def main():
    with tempfile.TemporaryDirectory(prefix='radar-invite-ui-') as folder:
        data=Path(folder);db=Database(data/'monitor.db')
        db.execute("INSERT INTO users(id,username,password_hash,role,created_at) VALUES(1,'previewadmin',?,'admin',?)",(password_hash('Preview-Only-2026'),stamp()))
        db.execute("INSERT INTO users(id,username,password_hash,role,created_at) VALUES(2,'小林',?,'member',?)",(password_hash('Preview-Only-2026'),stamp()))
        db.external_tasks=True
        MultiUserApplication(Application(db,Worker(db,data),ROOT,data))
        for state in ('pending','used','revoked','expired','legacy'):
            code=secrets.token_urlsafe(24);iid=secrets.token_hex(12)
            db.execute('INSERT INTO invitations(id,token_hash,created_by,created_at,expires_at,used_by,revoked,token_ciphertext) VALUES(?,?,?,?,?,?,?,?)',
                (iid,digest(code),1,stamp(),stamp(now()+timedelta(days=-1 if state=='expired' else 7)),2 if state=='used' else None,int(state=='revoked'),'' if state=='legacy' else seal(data,code)))
        os.environ.update(RADAR_MULTIUSER='1',RADAR_DATABASE_URL='',RADAR_S3_BUCKET='')
        port=18879;check_port('127.0.0.1',port)
        with Services(ROOT,[sys.executable],data) as service:
            service.start('web',[sys.executable,'-u',str(ROOT/'app.py'),'--host','127.0.0.1','--port',str(port),'--data-dir',str(data),'--no-open'],port)
            print('LOCAL UI READY: http://127.0.0.1:18879 — press Enter to stop',flush=True)
            input()


if __name__=='__main__':main()
