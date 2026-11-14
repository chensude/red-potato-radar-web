"""Isolated UI smoke-test server. Mock AI only; never opens the real data directory.

Run: python -m tests.studio_preview --port 8877
Bound to loopback with a disposable account and database. Do not deploy this module.
"""
import argparse
import base64
import json
import tempfile
from pathlib import Path

from radar.database import Database
from radar.security import create_session
from radar.web import Application
from radar.worker import Worker
from radar.studio import Studio
from radar.studio_images import StudioImages
from tests.test_studio_images import Client, PNG


class PreviewAI:
    def __init__(self, key, cfg, on_usage):
        self.on_usage = on_usage

    def analyze(self, system, payload):
        self.on_usage({'request_started': 1, 'total_tokens': 0})
        data = json.loads(payload)
        if '当前任务：给出' in system:
            return {'topics': [
                {'title': '第一次家长会，先准备这5件事', 'kind': '干货分享', 'reason': '围绕新手班主任的会前准备，提供可执行清单', 'cover_title': '第一次家长会\n会前准备清单'},
                {'title': '家长会开场白，可以这样组织', 'kind': '场景方案', 'reason': '帮助第一次开家长会的老师组织开场', 'cover_title': '家长会开场\n这样说更自然'},
                {'title': '家长会PPT的6个内容板块', 'kind': '问题解答', 'reason': '把零散内容整理为沟通结构', 'cover_title': '家长会PPT\n内容怎么排'}]}
        if '当前任务：检查' in system:
            return {'summary': '这是测试返回：文字结构清楚，请人工核对事实和图片。', 'issues': []}
        if '当前任务：根据 instruction' in system:
            content = data['current_content']
            content['body'] = '家长会前，可以把准备工作分成五块：\n① 确定沟通目标\n② 收集共性问题\n③ 梳理真实信息\n④ 安排交流答疑\n⑤ 核对设备流程\n涉及学生的内容，用匿名示例呈现。'
            return content
        return {'titles': ['第一次家长会，先准备这5件事', '新手班主任的家长会准备清单', '家长会前，把这几件事理清'],
                'selected_title': 0, 'body': '第一次带班开家长会，可以先把准备工作分成五块：\n① 确定本次沟通目标\n② 收集班级共性问题\n③ 梳理要展示的真实信息\n④ 安排交流与答疑\n⑤ 核对现场设备与流程\n涉及学生的内容，用匿名示例呈现。',
                'tags': ['家长会', '班主任', '班级管理'], 'pages': [
                    {'heading': '第一次家长会\n会前准备清单', 'text': '班主任可以先理清这5件事', 'material_id': '', 'visual_prompt': '植物、书桌、清单与文具，无文字原创插画'},
                    {'heading': '会前收集这些信息', 'text': '明确沟通目标\n收集共性问题\n梳理真实班级信息', 'material_id': '', 'visual_prompt': '文具与资料，无文字插画'},
                    {'heading': '内容安排', 'text': '从共同目标出发\n用真实信息说明现状\n留出交流和答疑时间', 'material_id': '', 'visual_prompt': '教室和交流，无文字插画'},
                    {'heading': '最后核对', 'text': '检查设备与流程\n保护学生隐私\n确认每一项数据来源', 'material_id': '', 'visual_prompt': '桌面清单，无文字插画'}]}


def main():
    from waitress import serve
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8877)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='radar-studio-preview-') as folder:
        data = Path(folder)
        root = Path(__file__).resolve().parents[1]
        db = Database(data / 'test.db')
        db.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES ('本地测试','unused','admin','2026-01-01')")
        token, _ = create_session(db, db.rows('SELECT id FROM users')[0]['id'])
        app = Application(db, Worker(db, data), root, data)
        app.studio = Studio(db, data, PreviewAI)
        app.studio.key = lambda: 'mock-not-a-real-key'
        app.studio_images = StudioImages(app.studio, Client, lambda url: (PNG, 'image/png'))
        app.studio.import_product({'title': '测试示例 · 家长会准备清单', 'audience': '小学班主任',
            'deliverables': '这是本地测试文件，不是实际销售产品',
            'files': [{'name': '准备清单.pdf', 'data': base64.b64encode(b'%PDF-1.4\n% Local UI test fixture\n%%EOF').decode()}]})

        def isolated(env, start_response):
            env['HTTP_COOKIE'] = 'radar_session=' + token
            return app(env, start_response)

        print(f'Local test UI: http://127.0.0.1:{args.port} (mock AI, disposable database)', flush=True)
        serve(isolated, host='127.0.0.1', port=args.port, threads=6, max_request_body_size=40 * 1024 * 1024)


if __name__ == '__main__':
    main()
