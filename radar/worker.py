import queue
import threading
import time
import random
import secrets
import traceback
from datetime import timedelta
from .collector import Collector, CollectionError, resolve_input
from .timeutil import now, stamp, parse, next_boundary
from . import wecom
from .note_tracking import NoteTracker
from .discovery import Discovery
from .opportunities import OpportunityPipeline


class Worker:
    """One collection thread per database; scheduler pre-empts obsolete rounds."""
    def __init__(self, db, data_dir, collector_factory=Collector):
        self.db, self.data_dir = db, data_dir
        self.factory = collector_factory
        self.jobs = {}
        self.guard = threading.RLock()
        self.queue = queue.PriorityQueue(maxsize=32)
        self.stop_event = threading.Event()
        self.cancel_event = threading.Event()
        self.active = None
        self.sequence = 0
        self.next_run = next_boundary(now(), db.settings()["interval"])
        self.threads = []
        self.notes = NoteTracker(db, data_dir)
        self.discovery = Discovery(self)
        self.opportunities = OpportunityPipeline(self)

    def start(self):
        self.notes.start()
        self.discovery.start()
        self.opportunities.start()
        for target in (self.loop, self.schedule):
            t = threading.Thread(target=target, daemon=True)
            t.start()
            self.threads.append(t)

    def submit(self, kind, payload=None, formal=False, slot=None):
        with self.guard:
            if self.queue.full(): raise ValueError("任务队列已满，请稍后再试")
            jid = secrets.token_hex(10)
            self.sequence += 1
            job = {"id": jid, "kind": kind, "payload": payload or {}, "formal": formal,
                   "slot": slot, "status": "queued", "done": 0, "total": 0,
                   "created_at": stamp(), "message": "等待执行", "result": None}
            self.jobs[jid] = job
            self.queue.put((0 if formal else 10, self.sequence, jid))
            # Keep recent previews long enough for confirmation; bound in-memory results.
            finished = [k for k, j in self.jobs.items() if j["status"] in ("done", "error", "cancelled")]
            for k in finished[:-100]: self.jobs.pop(k, None)
            return self.public(job)

    def public(self, job):
        return {k: v for k, v in job.items() if k != "payload"}

    def status(self):
        cfg = self.db.settings()
        with self.guard:
            return {"monitoring": cfg["monitoring"], "next_run": stamp(self.next_run) if cfg["monitoring"] else None,
                    "cooldown_until": cfg.get("risk_until"), "active": self.public(self.active) if self.active else None,
                    "queued": self.queue.qsize()}

    def reconfigure(self):
        self.next_run = next_boundary(now(), self.db.settings()["interval"])

    def shutdown(self):
        self.stop_event.set()
        self.cancel_event.set()
        self.notes.shutdown()
        self.discovery.shutdown()
        self.opportunities.shutdown()
        for t in self.threads: t.join(timeout=2)

    def schedule(self):
        while not self.stop_event.wait(0.5):
            try:
                cfg = self.db.settings()
                current = now()
                if cfg.get("risk_until") and current >= parse(cfg["risk_until"]):
                    ids = cfg.get("risk_queue") or []
                    self.db.set_settings({"risk_until": None, "risk_queue": []})
                    if ids: self.submit("collect", {"ids": ids})
                if cfg["monitoring"] and current >= self.next_run:
                    slot = self.next_run
                    # Skip missed historic boundaries after OS sleep rather than fabricating history.
                    while next_boundary(slot, cfg["interval"]) <= current:
                        slot = next_boundary(slot, cfg["interval"])
                    self.next_run = next_boundary(current, cfg["interval"])
                    with self.guard:
                        if self.active: self.cancel_event.set()
                    if not cfg.get("risk_until"):
                        self.submit("collect", formal=True, slot=stamp(slot))
                    else:
                        ids = [p["id"] for p in self.db.rows("SELECT id FROM products WHERE active=1")]
                        self.db.set_settings({"risk_queue": ids})
            except Exception as e:
                self.db.log("error", "scheduler", str(e), details=traceback.format_exc())

    def loop(self):
        while not self.stop_event.is_set():
            try: _, _, jid = self.queue.get(timeout=0.5)
            except queue.Empty: continue
            job = self.jobs[jid]
            with self.guard:
                self.active = job
                self.cancel_event.clear()
                job["status"] = "running"
            try:
                cfg = self.db.settings()
                if cfg.get("risk_until") and now() < parse(cfg["risk_until"]) and job["kind"] != "cleanup":
                    raise ValueError("请求环境冷却中，恢复时间：" + cfg["risk_until"])
                if job["kind"] == "preview": self.preview(job)
                elif job["kind"] == "collect": self.collect(job)
                elif job["kind"] == "verification": self.verification(job)
                elif job["kind"] == "cleanup": job["result"] = self.db.cleanup()
                elif job["kind"] == "wecom_test":
                    wecom.send(self.db, "红薯雷达 Web · 企业微信测试通知", test=True)
                    job["result"] = {"message": "测试通知已发送"}
                if job["status"] == "running":
                    job["status"] = "done"
                    job["message"] = "任务完成"
            except CollectionError as e:
                job["status"] = "cancelled" if e.category == "cancelled" else "error"
                job["message"] = str(e)
                self.db.log("info" if e.category == "cancelled" else "error", job["kind"], str(e))
            except Exception as e:
                job["status"], job["message"] = "error", str(e)
                self.db.log("error", job["kind"], str(e), details=traceback.format_exc())
            finally:
                job["finished_at"] = stamp()
                with self.guard: self.active = None
                self.queue.task_done()

    def cancelled(self, job):
        expired = job["formal"] and now() >= next_boundary(parse(job["slot"]), self.db.settings()["interval"])
        return self.stop_event.is_set() or self.cancel_event.is_set() or expired

    def delay(self, job, low=None, high=None):
        cfg = self.db.settings()
        seconds = random.uniform(cfg["delay_min"] if low is None else low, cfg["delay_max"] if high is None else high)
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if self.cancelled(job): raise CollectionError("已切换采集轮次或任务已停止", "cancelled")
            self.stop_event.wait(min(0.2, max(0, end-time.monotonic())))

    def cooldown(self, ids):
        until = stamp(now() + timedelta(minutes=15))
        self.db.set_settings({"risk_until": until, "risk_queue": list(dict.fromkeys(ids))})
        self.db.log("error", "circuit", f"连续 HTTP 461，停止请求，冷却至 {until}")

    def preview(self, job):
        lines = job["payload"]["lines"]
        job["total"] = len(lines)
        seen, records, consecutive = set(), [], 0
        cfg = self.db.settings()
        collector = self.factory(self.data_dir, cfg["visible_fallback"], lambda: self.cancelled(job))
        try:
            for i, line in enumerate(lines):
                collector.check()
                record = {"input": line[:300], "id": None, "state": "invalid"}
                try:
                    pid = resolve_input(line)
                    record["id"] = pid
                    if pid in seen or self.db.rows("SELECT id FROM products WHERE id=?", (pid,)):
                        record["state"] = "duplicate"
                    else:
                        seen.add(pid)
                        job["message"] = f"预览 {i+1}/{len(lines)} · {pid}"
                        data, method = collector.collect(pid)
                        consecutive = 0
                        record.update({"state": "over_limit" if data["sold"] > 10000 else "success", "data": data,
                                       "method": method, "captured_at": stamp()})
                except CollectionError as e:
                    if e.category == "cancelled": raise
                    record["state"] = "delisted" if e.category == "delisted" else "invalid" if e.category == "invalid" else "pending"
                    record["error"] = str(e)
                    record["category"] = e.category
                    if e.category == "risk": consecutive += 1
                    else: consecutive = 0
                    self.db.log("error", "preview", str(e), record["id"])
                records.append(record)
                job["done"] = i + 1
                job["result"] = {"records": records, "counts": {k: sum(r["state"] == k for r in records) for k in ("success", "pending", "delisted", "duplicate", "over_limit", "invalid")}}
                if consecutive >= cfg["risk_threshold"]:
                    # Only confirmed monitoring products are resumed; unconfirmed previews are never silently imported.
                    self.cooldown([])
                    job["result"]["unprocessed"] = len(lines)-i-1
                    job["message"] = "触发461熔断，剩余输入未请求；冷却后可重新预览"
                    return
                if i < len(lines)-1: self.delay(job)
        finally: collector.close()

    def collect(self, job):
        ids = job["payload"].get("ids")
        if ids is None: ids = [p["id"] for p in self.db.rows("SELECT id FROM products WHERE active=1 ORDER BY created_at")]
        job["total"] = len(ids)
        cfg = self.db.settings()
        collector = self.factory(self.data_dir, cfg["visible_fallback"], lambda: self.cancelled(job))
        counts = {"success": 0, "failed": 0, "delisted": 0, "over_limit": 0, "skipped": 0}
        failures, retry, risk_ids = {}, [], []
        consecutive = 0
        def one(pid):
            nonlocal consecutive
            collector.check()
            p = self.db.rows("SELECT * FROM products WHERE id=? AND active=1", (pid,))
            if not p: return "skipped"
            job["message"] = "正在采集 · " + p[0]["title"]
            try:
                data, method = collector.collect(pid)
                collector.check()  # Never commit an obsolete round after an in-flight response.
                observed = stamp()
                result = self.db.save_sample(pid, data, job["slot"] if job["formal"] else observed, method, "formal" if job["formal"] else "manual", observed_at=observed)
                consecutive = 0
                failures.pop(pid, None)
                self.db.log("success", method, "采集成功" if result == "success" else "累计已售超过10000，已停止监控", pid)
                return result
            except CollectionError as e:
                if e.category == "cancelled": raise
                if e.category == "delisted":
                    self.db.delist(pid, str(e))
                    consecutive = 0
                    failures.pop(pid, None)
                    self.db.log("info", e.method, str(e), pid)
                    return "delisted"
                consecutive = consecutive+1 if e.category == "risk" else 0
                message = f"{e.method} · {e}"
                failures[pid] = message
                self.db.execute("UPDATE products SET last_error=?,last_failed_at=? WHERE id=? AND active=1", (message, stamp(), pid))
                self.db.log("error", e.method, message, pid)
                return "risk" if e.category == "risk" else "failed"
        try:
            for i, pid in enumerate(ids):
                result = one(pid)
                if result in ("failed", "risk"):
                    if result == "failed": retry.append(pid)
                    else: risk_ids.append(pid)
                else: counts[result] += 1
                job["done"] = i+1
                if consecutive >= cfg["risk_threshold"]:
                    self.cooldown(risk_ids + retry + ids[i+1:])
                    job["result"] = {**counts, "failed": len(failures), "cooldown": True}
                    return
                if i < len(ids)-1: self.delay(job)
            if retry:
                job["message"] = "首轮完成，等待5～15秒后重试临时失败商品"
                self.delay(job, 5, 15)
                for index, pid in enumerate(retry):
                    result = one(pid)
                    if result not in ("failed", "risk"): counts[result] += 1
                    elif result == "risk": risk_ids.append(pid)
                    if consecutive >= cfg["risk_threshold"]:
                        self.cooldown(risk_ids + retry[index+1:])
                        job["result"] = {**counts, "failed": len(failures), "cooldown": True}
                        return
                    if index < len(retry)-1: self.delay(job)
            job["result"] = {**counts, "failed": len(failures)}
            if job["formal"] and not self.cancelled(job):
                try: wecom.report(self.db, job["slot"], failures)
                except Exception as e: self.db.log("error", "wecom", f"通知发送失败：{type(e).__name__}")
        finally: collector.close()

    def verification(self, job):
        collector = self.factory(self.data_dir, True, lambda: self.cancelled(job))
        ctx = None
        try:
            ctx = collector.launch(self.data_dir / "browser-profile", False)
            page = ctx.new_page()
            page.goto("https://www.xiaohongshu.com/", timeout=15000, wait_until="domcontentloaded")
            job["message"] = "请在服务端电脑的浏览器内完成验证。120秒后关闭；也可点击结束任务。"
            for _ in range(240):
                if self.cancelled(job): break
                self.stop_event.wait(0.5)
            job["result"] = {"message": "验证浏览器已关闭，后续静默采集复用该会话"}
        finally:
            if ctx:
                try: ctx.close()
                except Exception: pass
            collector.close()
