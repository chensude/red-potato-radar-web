"""Loopback-only disposable UI QA server. Provider calls are mocked."""
import argparse
import sqlite3
import tempfile
from pathlib import Path
from radar.database import Database
from radar.security import create_session
from radar.web import Application
from radar.worker import Worker
from radar.studio import Studio
from radar.course_studio import CourseStudio
from tests.test_course_studio import Client, png


def main():
    from waitress import serve
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=8879);parser.add_argument('--from-live',action='store_true');parser.add_argument('--cover-fixtures',action='store_true');args=parser.parse_args()
    root=Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(prefix='radar-course-qa-') as folder:
        data=Path(folder);path=data/'preview.db'
        if args.from_live:
            source=root/'data/course-acceptance/acceptance.db'
            with sqlite3.connect(source.as_uri()+'?mode=ro',uri=True) as original,sqlite3.connect(path) as target: original.backup(target)
        db=Database(path)
        db.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES ('本地验收','unused','admin','2026-01-01')")
        token,_=create_session(db,db.rows('SELECT id FROM users')[0]['id'])
        app=Application(db,Worker(db,data),root,data)
        if args.cover_fixtures:
            for title,audience in [('用英语讲好中国故事','面向英语演讲、文化主题展示的老师与学生'),('亲子研学手册','城市亲子出游与自然观察活动'),('新手班主任家长会逐页讲稿','第一次准备家长会的班主任')]:
                item=app.worker.opportunities.create_direction({'title':title})['opportunity']
                db.execute('UPDATE opportunities SET target_audience=? WHERE id=?',(audience,item['id']))
        studio=Studio(db,data);studio.key=lambda:'mock-not-a-real-key'
        app.production=CourseStudio(studio,root,Client)
        app.production.download=lambda url:png()
        app.production.upload_provider=lambda client,raw:'https://getapib.org/mock.png'
        def isolated(env,start_response):
            env['HTTP_COOKIE']='radar_session='+token
            return app(env,start_response)
        print(f'QA only, mock provider, isolated DB: http://127.0.0.1:{args.port}',flush=True)
        serve(isolated,host='127.0.0.1',port=args.port,threads=6)


if __name__=='__main__':main()
