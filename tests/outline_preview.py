"""Disposable loopback-only UI fixture. No provider keys or calls."""
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from wsgiref.simple_server import make_server
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from radar.database import Database
from radar.security import create_session, password_hash
from radar.tenancy import MultiUserApplication
from radar.web import Application
from radar.worker import Worker


def main(handoff=False,slow_download=False,page_count=30):
    with TemporaryDirectory(prefix='radar-outline-ui-') as folder:
        data = Path(folder)
        db = Database(data / 'monitor.db')
        db.execute("INSERT INTO users(id,username,password_hash,role) VALUES(1,'preview',?,'admin')",
                   (password_hash('disposable-local-preview'),))
        db.external_tasks = True
        base = Application(db, Worker(db, data), ROOT, data)
        project = base.production.save({})
        topics = ['同心陪伴，迎接小学生活', '今天一起关注三件事', '认识一年级适应期', '建立稳定作息',
                  '自己的事情自己做', '家庭学习流程', '倾听孩子的表达', '家校沟通约定', '常见问题与交流', '本周家庭小行动']
        project = base.production.save({
            'id': project['id'], 'version': project['version'],
            'brief': {'title': '小学一年级第一次家长会', 'audience': '小学班主任', 'grade': '一年级',
                      'subject': '班级管理', 'scenario': '新生家长会', 'page_count': page_count,
                      'reference_text': '围绕入学适应、生活习惯和家校协作，帮助家长明确本周可以开始的具体行动。'},
            'pages': [{'number': i + 1, 'title': topics[i % len(topics)],
                       'body': '同心陪伴，帮助孩子平稳开启小学生活。\n\n从一个可执行的小习惯开始：\n• 按时作息，保证充足睡眠\n• 共同准备第二天的学习用品\n• 每天留一点时间，听孩子说说学校里的事',
                       'scene': '', 'composition': ''} for i in range(page_count)]
        })
        if handoff:
            asset = base.production.add_asset(project['id'], (ROOT / 'frontend/public/starter-covers/parent-meeting.webp').read_bytes())
            for page in project['pages']:
                page.update(image_id=asset, scene='温暖的家长会课堂', composition='画面与文字分区')
            project.update(
                master_id=asset, reference_id=asset, style='温暖绘本 · 森林课堂',
                master_confirmed=True, outline_confirmed=True,
                companions={
                    'lesson_plan': '【主题】小学一年级第一次家长会\n\n【活动目标】\n1. 了解孩子入学初期的适应表现。\n2. 建立稳定的生活与学习习惯。\n3. 明确家校沟通方式。\n\n' +
                                   '\n\n'.join(f'【活动 {i + 1}】{topics[i % len(topics)]}\n从一个可以执行的小行动开始，先听孩子说，再和孩子一起找到办法。教师结合班级情况举例，家长记录一项适合本周尝试的行动。' for i in range(page_count)),
                    'script': '\n\n'.join(f'第 {i + 1} 页｜{topics[i % len(topics)]}\n各位家长，今天我们一起聊聊孩子进入小学后遇到的新变化。请用一个具体的小例子回应孩子，先肯定努力，再商量下一步。\n互动：邀请家长分享一件本周可以开始的小事。' for i in range(page_count))
                },
                packaging={
                    'title': '一年级第一次家长会PPT｜入学适应与家校沟通',
                    'description': '适合小学一年级班主任的新生家长会课件，围绕入学适应、生活与学习习惯、家校协作展开。\n\n页面内容：\n' +
                                   '\n'.join(f'{i + 1}. {topics[i % len(topics)]}' for i in range(page_count)) +
                                   '\n\n交付文件：完整课件 PDF、教学设计.docx 与逐页讲稿.docx。'
                }
            )
            project = base.production.write(project)
        app = MultiUserApplication(base)
        token, _ = create_session(db, 1)

        def authenticated_fixture(environ, start_response):
            environ['HTTP_COOKIE'] = 'radar_session=' + token
            if slow_download and environ.get('PATH_INFO')=='/api/production/download':
                # Opt-in synthetic ZIP for visual transfer-progress QA only.
                # No paid providers, production data, or real export behavior.
                import io,secrets,time,zipfile
                out=io.BytesIO()
                with zipfile.ZipFile(out,'w') as archive:
                    archive.writestr('download-progress-test.bin',secrets.token_bytes(1024*1024))
                raw=out.getvalue()
                time.sleep(2)
                start_response('200 OK',[('Content-Type','application/zip'),('Content-Length',str(len(raw)))])
                def chunks():
                    for offset in range(0,len(raw),32768):
                        yield raw[offset:offset+32768]
                        time.sleep(.25)
                return chunks()
            return app(environ, start_response)

        with make_server('127.0.0.1', 18879, authenticated_fixture) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            print('LOCAL UI READY: http://127.0.0.1:18879/#/assets?product=' + project['id'], flush=True)
            try:
                input('Press Enter to stop.\n')
            finally:
                server.shutdown()
                thread.join()


if __name__ == '__main__':
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument('--handoff',action='store_true')
    parser.add_argument('--slow-download',action='store_true')
    parser.add_argument('--pages',dest='page_count',type=int,choices=range(1,41),default=30)
    main(**vars(parser.parse_args()))
