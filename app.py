"""小红书工作台 Web entry point. Python 3.11+."""
import argparse
import logging
import os
from pathlib import Path
import socket
import sys
import threading
import webbrowser
from radar.database import Database
from radar.worker import Worker
from radar.web import Application

ROOT = Path(__file__).resolve().parent


def acquire_lock(data):
    handle = (data / "server.lock").open("a+b")
    if handle.tell() == 0:
        handle.write(b"0")
        handle.flush()
    handle.seek(0)
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        raise SystemExit("该数据目录已有服务在运行，请直接打开浏览器访问，或使用其他 --data-dir。")
    return handle


def main():
    parser = argparse.ArgumentParser(description="小红书工作台 · 账号管理与竞品观察")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data")
    parser.add_argument("--open", action="store_true", help="在本机浏览器打开，首次自动填入初始化口令")
    parser.add_argument("--no-open", dest="open", action="store_false", help="仅启动服务，不自动打开浏览器")
    parser.add_argument("--secure-cookie", action="store_true", help="HTTPS 反向代理部署时使用")
    parser.add_argument("--public-url", help="HTTPS 反向代理对外地址，例如 https://radar.example.com")
    args = parser.parse_args()
    data = args.data_dir.resolve()
    data.mkdir(parents=True, exist_ok=True)
    lock = acquire_lock(data)
    logging.basicConfig(filename=data / "server.log", level=logging.WARNING,
        format="%(asctime)s %(levelname)s %(message)s", encoding="utf-8")
    if not (ROOT / "frontend" / "dist" / "index.html").exists():
        raise SystemExit("缺少前端构建文件。请运行 构建前端.bat，或在 frontend 中 npm ci && npm run build。")
    try:
        from waitress import create_server
    except ImportError:
        raise SystemExit("请先运行 安装依赖.bat，或 python -m pip install -r requirements.txt。")
    from radar.mysql_database import open_database
    db = open_database(data / "monitor.db")
    multiuser=os.environ.get('RADAR_MULTIUSER','0')=='1'
    if multiuser:db.external_tasks=True
    worker = Worker(db, data)
    if args.public_url and not args.public_url.startswith('https://'):
        raise SystemExit('--public-url 必须为 HTTPS 地址')
    app = Application(db, worker, ROOT, data, secure_cookie=args.secure_cookie, public_url=args.public_url)
    if multiuser:
        from radar.tenancy import MultiUserApplication
        app=MultiUserApplication(app)
    base = f"http://127.0.0.1:{args.port}"
    if sys.stdout:
        print(f"小红书工作台 Web: {base}\n数据目录: {data}\n首次初始化口令位于 data/setup-token.txt（请勿分享）。")
        if args.host == "0.0.0.0":
            try:
                for ip in sorted(set(socket.gethostbyname_ex(socket.gethostname())[2])):
                    if not ip.startswith("127."):
                        print(f"局域网共享地址: http://{ip}:{args.port}")
            except OSError: pass
    if args.open:
        url = base
        if app.setup_path.exists():
            url += "/#setup=" + app.setup_path.read_text(encoding="utf-8").strip()
        threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    if not multiuser:worker.start()
    server=None
    try:
        # Only image-package export accepts 40 MiB; Application applies per-route
        # limits (12 MiB uploads, 256 KB ordinary JSON) before parsing.
        server=create_server(app, host=args.host, port=args.port, threads=12, max_request_body_size=40 * 1024 * 1024,
                             channel_timeout=30, clear_untrusted_proxy_headers=True)
        from radar import service_state
        service_state.ready('RADAR_WEB_READY_FILE',multiuser=multiuser)
        if os.environ.get('RADAR_SERVICE_STOP_FILE'):
            runner=threading.Thread(target=server.run,daemon=True,name='web-listener');runner.start()
            while runner.is_alive() and not service_state.stop_requested():runner.join(timeout=.2)
        else:server.run()
    finally:
        if server:server.close()
        if not multiuser:worker.shutdown()
        lock.close()


if __name__ == "__main__":
    main()
