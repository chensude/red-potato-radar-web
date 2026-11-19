"""Loopback-only disposable UI QA server. Provider calls are mocked."""
import argparse
import json
import sqlite3
import tempfile
from pathlib import Path
from radar.database import Database
from radar.security import create_session
from radar.web import Application
from radar.worker import Worker
from radar.studio import Studio
from radar.course_studio import CourseStudio
from radar.course_media import screen_replace
from radar.note_scenes import catalog
from tests.test_course_studio import Client, png


def main():
    from waitress import serve
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=8879);parser.add_argument('--from-live',action='store_true');parser.add_argument('--cover-fixtures',action='store_true');parser.add_argument('--design-fixtures',action='store_true');parser.add_argument('--note-fixtures',action='store_true');parser.add_argument('--note-pages',type=int,default=2,choices=range(1,41));args=parser.parse_args()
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
        def preview_image(url):
            latest=db.rows('SELECT kind,data FROM course_jobs ORDER BY rowid DESC LIMIT 1')
            if latest and latest[0]['kind']=='note_background':
                mode=json.loads(latest[0]['data']).get('scene_mode','classroom')
                scene=next(item for item in catalog(root) if item['mode']==mode)
                return screen_replace(scene['path'].read_bytes(),png('#ff00ff'),scene['corners'])
            return png()
        app.production.download=preview_image
        app.production.upload_provider=lambda client,raw:'https://getapib.org/mock.png'
        if args.note_fixtures:
            p=app.production.save({})
            p.update(brief={'title':'本地演示 · 一年级家长会','audience':'班主任','grade':'一年级','subject':'班级管理','scenario':'家长会','page_count':args.note_pages,'reference_text':''},style='温暖自然',outline_confirmed=True,master_confirmed=True,keywords='一年级家长会PPT',pages=[])
            for index in range(1,args.note_pages+1):
                sample=root/f'data/course-acceptance/slide-{index}.png'
                raw=sample.read_bytes() if sample.exists() else (root/'frontend/public/starter-covers'/('parent-meeting.webp' if index%2 else 'family-study.webp')).read_bytes()
                aid=app.production.add_asset(p['id'],raw)
                p['pages'].append({'number':index,'title':'家长会准备' if index==1 else '家校沟通','body':'明确沟通目标，检查会前准备，收集家长共性问题。','scene':'校园','composition':'清晰文字区','image_id':aid})
            p=app.production.write(p)
            print(f'Note fixture: http://127.0.0.1:{args.port}/#/content?product='+p['id'],flush=True)
        if args.design_fixtures:
            p=app.production.save({})
            master=app.production.add_asset(p['id'],(root/'frontend/public/starter-covers/parent-meeting.webp').read_bytes())
            p.update(brief={'title':'小学一年级第一次家长会','audience':'一年级班主任','grade':'一年级','subject':'家校沟通','scenario':'新生家长会','page_count':2,'reference_text':''},style='温暖手绘校园，清爽留白',master_id=master,master_confirmed=True,outline_confirmed=True,
                     pages=[{'number':1,'title':'一年级第一次家长会','body':'同心陪伴，帮助孩子平稳开启小学生活。','scene':'','composition':''},
                            {'number':2,'title':'一起关注三件事','body':'适应小学生活、培养基本习惯、建立家校沟通。','scene':'','composition':''}])
            app.production.write(p)
            print(f'Design fixture: http://127.0.0.1:{args.port}/#/assets?product='+p['id'],flush=True)
        def isolated(env,start_response):
            env['HTTP_COOKIE']='radar_session='+token
            return app(env,start_response)
        print(f'QA only, mock provider, isolated DB: http://127.0.0.1:{args.port}',flush=True)
        serve(isolated,host='127.0.0.1',port=args.port,threads=6)


if __name__=='__main__':main()
