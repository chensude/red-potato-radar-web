"""Disposable loopback-only 30-page UI fixture. No provider keys or calls."""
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


def main():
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
                      'subject': '班级管理', 'scenario': '新生家长会', 'page_count': 30,
                      'reference_text': '围绕入学适应、生活习惯和家校协作，帮助家长明确本周可以开始的具体行动。'},
            'pages': [{'number': i + 1, 'title': topics[i % len(topics)],
                       'body': '同心陪伴，帮助孩子平稳开启小学生活。\n\n从一个可执行的小习惯开始：\n• 按时作息，保证充足睡眠\n• 共同准备第二天的学习用品\n• 每天留一点时间，听孩子说说学校里的事',
                       'scene': '', 'composition': ''} for i in range(30)]
        })
        app = MultiUserApplication(base)
        token, _ = create_session(db, 1)

        def authenticated_fixture(environ, start_response):
            environ['HTTP_COOKIE'] = 'radar_session=' + token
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
    main()
