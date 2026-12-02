import csv
import io
import json
import mimetypes
import re
import secrets
import hmac
import sys
import threading
import time
from pathlib import Path
from http.cookies import SimpleCookie
from urllib.parse import parse_qs, urlparse
from . import accounts, analytics, security, wecom, publishing, profile_links, note_tracking, discovery, opportunities, studio, studio_images, course_studio, course_calendar
from .timeutil import now, stamp


class HTTPError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


class Application:
    def __init__(self, db, worker, root, data_dir, secure_cookie=False, public_url=None):
        self.db, self.worker, self.root = db, worker, Path(root)
        self.data_dir = Path(data_dir)
        self.studio = studio.Studio(db, self.data_dir)
        self.studio_images = studio_images.StudioImages(self.studio)
        self.production = course_studio.CourseStudio(self.studio, self.root)
        self.secure_cookie = secure_cookie
        self.public_origin = public_url.rstrip('/') if public_url else None
        self.setup_lock = threading.Lock()
        self.rate_lock = threading.Lock()
        self.attempts = {}
        self.setup_path = self.data_dir / "setup-token.txt"
        if not db.rows("SELECT id FROM users LIMIT 1") and not self.setup_path.exists():
            self.setup_path.write_text(secrets.token_urlsafe(32), encoding="utf-8")

    def __call__(self, env, start_response):
        headers = [("X-Content-Type-Options", "nosniff"), ("X-Frame-Options", "DENY"),
            ("Referrer-Policy", "same-origin"), ("Cache-Control", "no-store"),
            ("Content-Security-Policy", "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")]
        try:
            status, payload, extra = self.route(env)
            # Route headers override security defaults instead of producing duplicate
            # fields.  This matters for immutable authenticated assets: a preceding
            # ``no-store`` directive wins even when a later Cache-Control field allows
            # caching.
            overrides = {name.lower() for name, _ in extra}
            headers = [(name, value) for name, value in headers if name.lower() not in overrides]
            headers.extend(extra)
            if isinstance(payload, (dict, list)):
                body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
                headers.append(("Content-Type", "application/json; charset=utf-8"))
            else:
                body = payload if isinstance(payload, bytes) else str(payload).encode("utf-8")
        except HTTPError as e:
            status = e.status
            body = json.dumps({"error": e.message}, ensure_ascii=False).encode()
            headers.append(("Content-Type", "application/json; charset=utf-8"))
        except publishing.PublishError as e:
            status = e.status
            body = json.dumps({'error': str(e)}, ensure_ascii=False).encode()
            headers.append(('Content-Type', 'application/json; charset=utf-8'))
        except ValueError as e:
            status = 400
            body = json.dumps({"error": str(e)}, ensure_ascii=False).encode()
            headers.append(("Content-Type", "application/json; charset=utf-8"))
        except Exception as e:
            status = 500
            self.db.log("error", "web", "请求处理异常：" + type(e).__name__)
            body = b'{"error":"Internal server error; see server logs"}'
            headers.append(("Content-Type", "application/json; charset=utf-8"))
        labels = {200: "OK", 201: "Created", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict", 413: "Payload Too Large", 429: "Too Many Requests", 500: "Internal Server Error"}
        if status==304: body=b''
        else: headers.append(("Content-Length", str(len(body))))
        labels[304]='Not Modified'
        start_response(f"{status} {labels.get(status, 'Error')}", headers)
        return [body]

    def json_body(self, env):
        try: length = int(env.get("CONTENT_LENGTH") or 0)
        except ValueError: raise HTTPError(400, "无效请求长度")
        path = env.get('PATH_INFO')
        limit = (40 * 1024 * 1024 if path in ('/api/studio/export', '/api/studio/product-import') else
                 12 * 1024 * 1024 if path in ('/api/note-image-upload', '/api/studio/material-upload', '/api/production/upload', '/api/production/reference', '/api/production/import-courseware') else
                 3 * 1024 * 1024 if path in ('/api/course-calendar/preview', '/api/course-calendar/import', '/api/production/note-pages') else 256000)
        if length < 0 or length > limit: raise HTTPError(413, "单次提交过大")
        if env.get("CONTENT_TYPE", "").split(";")[0] != "application/json": raise HTTPError(400, "请使用 JSON 请求")
        try: body = json.loads(env["wsgi.input"].read(length))
        except (ValueError, UnicodeDecodeError): raise HTTPError(400, "JSON 格式不正确")
        if not isinstance(body, dict): raise HTTPError(400, "请求必须为对象")
        return body

    def cookie(self, token="", clear=False):
        value = f"radar_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={0 if clear else 43200}"
        if self.secure_cookie: value += "; Secure"
        return ("Set-Cookie", value)

    def auth(self, env, write=False):
        jar = SimpleCookie()
        try: jar.load(env.get("HTTP_COOKIE", ""))
        except Exception: pass
        token = jar["radar_session"].value if "radar_session" in jar else ""
        user = security.session_user(self.db, token)
        if not user: raise HTTPError(401, "请先登录")
        if write:
            if user["role"] != "admin": raise HTTPError(403, "此操作需要管理员权限")
            if not hmac.compare_digest(env.get("HTTP_X_CSRF_TOKEN", ""), user["csrf"]): raise HTTPError(403, "页面验证失效，请刷新后重试")
        return user, token

    def rate_limit(self, env):
        key = env.get("REMOTE_ADDR", "unknown")
        with self.rate_lock:
            current = time.monotonic()
            self.attempts = {k: [t for t in v if current-t < 300] for k, v in self.attempts.items() if v and current-v[-1] < 300}
            entries = self.attempts.setdefault(key, [])
            if len(entries) >= 10: raise HTTPError(429, "尝试过于频繁，请5分钟后重试")
            entries.append(current)

    @staticmethod
    def username(value):
        if not isinstance(value, str) or not re.fullmatch(r"[\w.@-]{2,40}", value):
            raise ValueError("用户名为2～40个字母、数字、汉字或 . @ - _")
        return value

    @staticmethod
    def ids(body):
        ids = body.get("ids")
        if not isinstance(ids, list) or not ids or len(ids) > 1000 or any(not isinstance(p, str) or not re.fullmatch(r"[a-f0-9]{24}", p) for p in ids):
            raise ValueError("请选择有效商品（每次最多1000个）")
        return list(dict.fromkeys(ids))

    def route(self, env):
        method, path = env["REQUEST_METHOD"], env.get("PATH_INFO", "/")
        q = {k: v[0] for k, v in parse_qs(env.get("QUERY_STRING", "")).items()}
        if method not in ("GET", "POST"): raise HTTPError(400, "不支持的请求方法")
        body = {}
        if method == "POST":
            origin = env.get("HTTP_ORIGIN")
            if origin:
                expected = (env.get("wsgi.url_scheme", "http"), env.get("HTTP_HOST", ""))
                actual = urlparse(origin)
                if (actual.scheme, actual.netloc) != expected and origin != self.public_origin: raise HTTPError(403, "拒绝跨站请求")
            if path == '/api/production/import-note-pdf':
                course_studio_user, _ = self.auth(env, write=True)
                return course_studio.route(self.production, course_studio_user, method, path, q, body, env)
            body = self.json_body(env)
        if method == "GET" and path == "/api/bootstrap":
            return 200, {"setup_required": not bool(self.db.rows("SELECT id FROM users LIMIT 1")), "name": "小红书工作台"}, []
        if method == "POST" and path == "/api/setup":
            self.rate_limit(env)
            with self.setup_lock:
                if self.db.rows("SELECT id FROM users LIMIT 1"): raise HTTPError(409, "管理员已创建，请登录")
                expected = self.setup_path.read_text(encoding="utf-8").strip()
                if not hmac.compare_digest(str(body.get("token", "")), expected): raise HTTPError(403, "首次设置口令不正确，请在服务端 data/setup-token.txt 中查看")
                name = self.username(body.get("username"))
                hashed = security.password_hash(body.get("password"))
                self.db.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,'admin',?)", (name, hashed, stamp()))
                self.setup_path.unlink(missing_ok=True)
            self.db.log("info", "auth", "已创建首位管理员")
            return 201, {"message": "管理员已创建，请登录"}, []
        if method == "POST" and path == "/api/login":
            self.rate_limit(env)
            name, password = body.get("username", ""), body.get("password", "")
            if not isinstance(name, str) or not isinstance(password, str) or len(password) > 256: raise ValueError("登录信息格式错误")
            users = self.db.rows("SELECT * FROM users WHERE username=?", (name,))
            # Comparable work for nonexistent accounts to avoid cheap username probing.
            encoded = users[0]["password_hash"] if users else "pbkdf2_sha256$600000$" + "00"*16 + "$" + "00"*32
            if not security.verify(password, encoded) or not users: raise HTTPError(401, "用户名或密码不正确")
            token, csrf = security.create_session(self.db, users[0]["id"])
            return 200, {"username": name, "role": users[0]["role"], "csrf": csrf}, [self.cookie(token)]
        if not path.startswith("/api/"):
            if method != "GET": raise HTTPError(404, "未找到页面")
            dist = (self.root / "frontend" / "dist").resolve()
            name = "index.html" if path in ('/', '/publish', '/publish/') else path.lstrip("/")
            f = (dist / name).resolve()
            if not f.is_relative_to(dist) or not f.is_file(): raise HTTPError(404, "未找到页面")
            versioned_font = f.parent == dist / 'course-fonts' and re.fullmatch(
                r'[a-z0-9-]+-common-[a-f0-9]{12}\.woff2', f.name,
            )
            typ = mimetypes.guess_type(f)[0] or "application/octet-stream"
            headers = [("Content-Type", "font/woff2" if versioned_font else typ + "; charset=utf-8")]
            if f.parent == dist / 'class-styles' and typ == 'image/webp':
                headers.append(('Cache-Control','public, max-age=86400'))
            if versioned_font:
                headers.append(('Cache-Control','public, max-age=31536000, immutable'))
            return 200, f.read_bytes(), headers
        if path.startswith('/api/publish/'):
            return publishing.phone(self, env, method, path, q, body)
        user, token = self.auth(env, write=method == "POST" and path not in ("/api/logout", "/api/password"))
        if path.startswith('/api/production/'):
            return course_studio.route(self.production, user, method, path, q, body, env)
        if path.startswith('/api/course-calendar/'):
            return 200, course_calendar.route(self, method, path, body), []
        if path.startswith(('/api/studio/image-', '/api/studio/images/')):
            return studio_images.route(self.studio_images, user, method, path, q, body)
        if path == '/api/studio' or path.startswith('/api/studio/'):
            return studio.route(self, user, method, path, q, body)
        if path.startswith('/api/discovery/'):
            return 200, discovery.route(self, user, method, path, q, body), []
        if path == '/api/opportunities' or path.startswith('/api/opportunities/'):
            return 200, opportunities.route(self, user, method, path, q, body), []
        if path.startswith('/api/xhs/'):
            if method=='GET' and path=='/api/xhs/ai-settings' and user['role']!='admin':
                raise HTTPError(403,'模型设置仅管理员可查看')
            if method=='GET' and path=='/api/xhs/report-export':
                return self.worker.notes.research.export(q.get('id'),q.get('format','md'))
            return 200, note_tracking.route(self, user, method, path, q, body), []
        if path == '/api/notes' or path.startswith(('/api/note-', '/api/note-images/')):
            return publishing.desktop(self, user, method, path, q, body)
        if method == 'POST' and path == '/api/bloggers-resolve':
            return 200, profile_links.resolve_homepage(body.get('profile_url', '')), []
        profile_routes = {
            '/api/bloggers': ('competitor', 'list'), '/api/accounts': ('owned', 'list'),
            '/api/bloggers-save': ('competitor', 'save'), '/api/accounts-save': ('owned', 'save'),
            '/api/bloggers-delete': ('competitor', 'delete'), '/api/accounts-delete': ('owned', 'delete'),
        }
        if path in profile_routes:
            kind, operation = profile_routes[path]
            if operation == 'list' and method == 'GET':
                return 200, {'profiles': accounts.records(self.db, kind)}, []
            if operation != 'list' and method == 'POST':
                try:
                    if operation == 'save':
                        profile = accounts.save(self.db, kind, body)
                        return (201 if body.get('id') is None else 200), {'profile': profile}, []
                    accounts.delete(self.db, kind, body)
                    return 200, {'message': '账号资料已删除'}, []
                except accounts.ProfileConflict as e:
                    raise HTTPError(409, str(e)) from None
                except accounts.ProfileMissing as e:
                    raise HTTPError(404, str(e)) from None
            raise HTTPError(404, '未找到接口')
        if method == "GET":
            if path == "/api/me": return 200, user, []
            if path == "/api/status": return 200, {**self.worker.status(), "usage": self.db.usage(), "time": stamp()}, []
            if path == "/api/products": return 200, {"products": analytics.products(self.db, q.get("q", ""), q.get("state", "active"), q.get("shop")), "methodology": analytics.METHODOLOGY}, []
            if path == "/api/shops": return 200, {"shops": analytics.shops(self.db)}, []
            if path == "/api/series":
                return 200, analytics.series(self.db, pid=q.get("product"), shop=q.get("shop"), day=q.get("day"), days=q.get("days", 7)), []
            if path == '/api/sales-audit':
                pid = q.get('product', '')
                if not re.fullmatch(r'[a-f0-9]{24}', pid): raise ValueError('商品 ID 格式不正确')
                if not self.db.rows('SELECT id FROM products WHERE id=?', (pid,)): raise HTTPError(404, '商品不存在')
                return 200, analytics.sales_audit(self.db, pid), []
            if path == '/api/daily-sales':
                pid = q.get('product', '')
                if not re.fullmatch(r'[a-f0-9]{24}', pid): raise ValueError('商品 ID 格式不正确')
                if not self.db.rows('SELECT id FROM products WHERE id=?', (pid,)): raise HTTPError(404, '商品不存在')
                return 200, analytics.daily_sales_edit(self.db, pid), []
            if path == "/api/duplicates": return 200, {"groups": analytics.duplicate_groups(self.db)}, []
            if path == "/api/jobs":
                job = self.worker.jobs.get(q.get("id"))
                if not job: raise HTTPError(404, "任务已过期或不存在")
                return 200, self.worker.public(job), []
            if path in ("/api/settings", "/api/users") and user["role"] != "admin": raise HTTPError(403, "此页面需要管理员权限")
            if path == "/api/settings":
                cfg = self.db.settings()
                result = {k: cfg[k] for k in ("interval", "delay_min", "delay_max", "visible_fallback", "wecom_enabled", "notify_shops", "risk_threshold")}
                result["webhook_saved"] = bool(cfg["wecom_webhook"])
                result["mcp"] = {"mcpServers": {"xhs-sales-monitor": {"command": sys.executable, "args": [str(self.root / "mcp_server.py"), "--db", str(self.db.path)]}}}
                return 200, result, []
            if path == "/api/users": return 200, {"users": self.db.rows("SELECT id,username,role,created_at FROM users ORDER BY id")}, []
            if path in ("/api/logs", "/api/logs.csv"):
                level = q.get("level", "")
                sql = "SELECT l.*,p.title product_name FROM logs l LEFT JOIN products p ON p.id=l.product_id"
                args = ()
                if level in ("success", "error", "info"):
                    sql += " WHERE l.level=?"
                    args = (level,)
                sql += " ORDER BY l.id DESC LIMIT ?"
                args += (10000 if path.endswith(".csv") else 500,)
                rows = self.db.rows(sql, args)
                if path.endswith(".csv"):
                    out = io.StringIO()
                    writer = csv.writer(out)
                    writer.writerow(["时间", "级别", "来源", "商品", "商品ID", "摘要", "详情"])
                    for r in rows:
                        cells = [r.get(k) or "" for k in ("time", "level", "source", "product_name", "product_id", "message", "details")]
                        writer.writerow(["'"+str(v) if str(v).lstrip().startswith(("=", "+", "-", "@")) else v for v in cells])
                    return 200, ("\ufeff" + out.getvalue()).encode("utf-8"), [("Content-Type", "text/csv; charset=utf-8"), ("Content-Disposition", 'attachment; filename="radar-logs.csv"')]
                return 200, {"logs": rows, "limit": 500}, []
            raise HTTPError(404, "未找到接口")
        if path in ("/api/logout", "/api/password"):
            if not hmac.compare_digest(env.get("HTTP_X_CSRF_TOKEN", ""), user["csrf"]): raise HTTPError(403, "页面验证失效")
            if path == "/api/password":
                stored = self.db.rows("SELECT password_hash FROM users WHERE id=?", (user["id"],))[0]
                if not security.verify(body.get("old_password", ""), stored["password_hash"]): raise ValueError("原密码不正确")
                self.db.execute("UPDATE users SET password_hash=? WHERE id=?", (security.password_hash(body.get("password")), user["id"]))
                self.db.execute("DELETE FROM sessions WHERE user_id=?", (user["id"],))
            else: self.db.execute("DELETE FROM sessions WHERE token_hash=?", (security.digest(token),))
            return 200, {"message": "已退出，请重新登录"}, [self.cookie(clear=True)]
        if path == "/api/preview":
            text = body.get("text", "")
            if not isinstance(text, str): raise ValueError("请输入分享文本或商品ID")
            lines = [s.strip() for s in text.splitlines() if s.strip()]
            if not lines or len(lines) > 200: raise ValueError("每次请输入1～200行商品")
            return 201, self.worker.submit("preview", {"lines": lines}), []
        if path == "/api/import":
            job = self.worker.jobs.get(body.get("job"))
            if not job or job["kind"] != "preview" or job["status"] != "done": raise ValueError("预览尚未完成或已过期，请重新预览")
            if time.time() - __import__('datetime').datetime.fromisoformat(job["created_at"]).timestamp() > 1800: raise ValueError("预览超过30分钟，请重新采集确认")
            records = (job.get("result") or {}).get("records", [])
            counts = {k: 0 for k in ("success", "pending", "delisted", "duplicate", "over_limit", "invalid")}
            for r in records:
                state = r["state"]
                if not r["id"]:
                    counts["invalid"] += 1
                    continue
                if state not in ("success", "pending", "delisted"):
                    counts[state] += 1
                    continue
                if not self.db.add_pending(r["id"]): counts["duplicate"] += 1; continue
                if state == "success": self.db.save_sample(r["id"], r["data"], r["captured_at"], r["method"], observed_at=r["captured_at"])
                elif state == "delisted": self.db.delist(r["id"], r["error"])
                # Pending first samples deliberately carry no invented snapshot or sale count.
                counts[state] += 1
            self.db.log("info", "import", "手动导入完成：" + json.dumps(counts, ensure_ascii=False))
            return 200, {"counts": counts}, []
        if path == "/api/collect":
            ids = self.ids(body) if "ids" in body else None
            return 201, self.worker.submit("collect", {"ids": ids} if ids else {}), []
        if path == '/api/daily-sales':
            pid = body.get('id')
            if not isinstance(pid, str) or not re.fullmatch(r'[a-f0-9]{24}', pid): raise ValueError('商品 ID 格式不正确')
            current = now()
            if body.get('day') != current.date().isoformat(): raise ValueError('日期已变化，请重新打开校准窗口')
            if not self.db.rows('SELECT id FROM products WHERE id=?', (pid,)): raise HTTPError(404, '商品不存在')
            reset = body.get('reset', False)
            if type(reset) is not bool: raise ValueError('恢复标记格式错误')
            sales = None if reset else body.get('sales')
            if not reset and (type(sales) is not int or sales < 0): raise ValueError('今日增量必须是非负整数')
            if type(body.get('expected_sold')) is not int or not isinstance(body.get('expected_captured_at'), str):
                raise ValueError('缺少采集版本，请重新打开校准窗口')
            self.db.calibrate_sales(pid, body['day'], sales, body['expected_sold'], body['expected_captured_at'], user['username'], current)
            return 200, {'message': '已恢复自动计算' if reset else '今日增量已校准'}, []
        if path == "/api/monitor":
            enabled = body.get("enabled")
            if not isinstance(enabled, bool): raise ValueError("监控开关格式错误")
            self.db.set_settings({"monitoring": enabled})
            self.worker.reconfigure()
            if not enabled:
                self.worker.cancel_event.set()
                self.db.set_settings({"risk_queue": []})
            return 200, self.worker.status(), []
        if path == "/api/cancel":
            self.worker.cancel_event.set()
            return 200, {"message": "已请求结束，当前网络请求返回后停止"}, []
        if path == "/api/research":
            pid = body.get('id')
            if not isinstance(pid, str) or not re.fullmatch(r'[a-f0-9]{24}', pid):
                raise ValueError('商品 ID 格式不正确')
            status, note, focus = body.get('research_status'), body.get('research_note'), body.get('is_focus')
            if status not in ('observing', 'testing', 'producing', 'archived'):
                raise ValueError('请选择有效的选品阶段')
            if not isinstance(note, str) or len(note) > 2000:
                raise ValueError('研究备注最多2000字')
            if type(focus) is not bool:
                raise ValueError('重点关注标记格式错误')
            if not self.db.rows('SELECT id FROM products WHERE id=?', (pid,)):
                raise HTTPError(404, '商品不存在')
            self.db.execute('UPDATE products SET research_status=?,research_note=?,is_focus=?,research_updated_at=? WHERE id=?',
                            (status, note, int(focus), stamp(), pid))
            self.db.log('info', 'research', '管理员更新了选品阶段、备注或重点关注标记', pid)
            return 200, {'message': '选品记录已保存'}, []
        if path == "/api/ignore":
            for pid in self.ids(body): self.db.execute("UPDATE products SET last_error=NULL,last_failed_at=NULL WHERE id=? AND active=1", (pid,))
            return 200, {"message": "已清除失败提示，下轮继续采集"}, []
        if path == "/api/delete":
            if body.get("confirm") is not True: raise ValueError("请确认删除商品及历史数据")
            self.db.delete_products(self.ids(body))
            self.db.log("info", "products", "管理员删除了商品及历史数据")
            return 200, {"message": "商品和历史数据已删除"}, []
        if path == "/api/deduplicate":
            selected = set(self.ids(body))
            candidates = {p["id"] for g in analytics.duplicate_groups(self.db) for p in g["remove"]}
            if not selected.issubset(candidates): raise ValueError("候选数据已变化，请重新预览去重")
            if body.get("confirm") is not True: raise ValueError("请确认去重删除")
            self.db.delete_products(selected)
            return 200, {"message": f"已删除{len(selected)}个重复商品"}, []
        if path == "/api/settings":
            interval = body.get("interval", 60)
            if type(interval) is not int or interval < 1 or interval > 1440 or 1440 % interval: raise ValueError("周期须为1～1440分钟且能整除一天1440分钟")
            low, high = body.get("delay_min"), body.get("delay_max")
            if type(low) not in (int, float) or type(high) not in (int, float) or not (0.1 <= low <= high <= 60): raise ValueError("随机间隔须满足 0.1 ≤ 最小值 ≤ 最大值 ≤ 60")
            for k in ("visible_fallback", "wecom_enabled"):
                if type(body.get(k)) is not bool: raise ValueError("设置开关格式错误")
            selected = body.get("notify_shops", [])
            if not isinstance(selected, list) or len(selected) > 5000 or any(not isinstance(s, str) for s in selected): raise ValueError("通知店铺格式错误")
            values = {k: body[k] for k in ("interval", "delay_min", "delay_max", "visible_fallback", "wecom_enabled")}
            values["notify_shops"] = selected
            url = body.get("wecom_webhook", "")
            if not isinstance(url, str): raise ValueError("Webhook 格式错误")
            if url:
                if not wecom.validate_webhook(url): raise ValueError("企业微信 Webhook 格式不正确")
                values["wecom_webhook"] = url
            if body.get("clear_webhook") is True: values["wecom_webhook"] = ""
            effective_url = values.get("wecom_webhook", self.db.settings()["wecom_webhook"])
            if values["wecom_enabled"] and not effective_url: raise ValueError("启用通知前请先保存有效 Webhook")
            self.db.set_settings(values)
            self.worker.reconfigure()
            self.db.log("info", "settings", "管理员更新了采集及通知设置")
            return 200, {"message": "设置已保存"}, []
        if path == "/api/verification": return 201, self.worker.submit("verification"), []
        if path == "/api/wecom-test": return 201, self.worker.submit("wecom_test"), []
        if path == "/api/cleanup":
            if body.get("confirm") is not True: raise ValueError("请先确认清理")
            return 201, self.worker.submit("cleanup"), []
        if path == "/api/logs-clear":
            if body.get("confirm") is not True: raise ValueError("请确认清空日志")
            self.db.execute("DELETE FROM logs")
            return 200, {"message": "日志已清空"}, []
        if path == "/api/users-create":
            role = body.get("role")
            if role not in ("admin", "viewer"): raise ValueError("角色仅支持管理员或只读成员")
            name = self.username(body.get("username"))
            if self.db.rows("SELECT id FROM users WHERE username=?", (name,)): raise ValueError("用户名已存在")
            self.db.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)", (name, security.password_hash(body.get("password")), role, stamp()))
            self.db.log("info", "auth", "创建共享账号：" + name)
            return 201, {"message": "成员已创建"}, []
        if path == "/api/users-delete":
            uid = body.get("id")
            if type(uid) is not int or uid == user["id"]: raise ValueError("不能删除自己的账号")
            if body.get("confirm") is not True: raise ValueError("请确认删除成员")
            self.db.execute("DELETE FROM users WHERE id=?", (uid,))
            return 200, {"message": "成员已删除，登录已失效"}, []
        raise HTTPError(404, "未找到接口")
