import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from datetime import timedelta
from .timeutil import stamp, now

DEFAULTS = {
    "interval": 60, "delay_min": 0.1, "delay_max": 0.3,
    "monitoring": False, "visible_fallback": False, "wecom_enabled": False,
    "wecom_webhook": "", "notify_shops": [], "risk_threshold": 3,
}


class Database:
    def __init__(self, path, readonly=False):
        self.path = Path(path).resolve()
        self.readonly = readonly
        if not readonly:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.migrate()

    @contextmanager
    def connect(self):
        if self.readonly:
            c = sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True, timeout=15)
            c.execute("PRAGMA query_only=ON")
        else:
            c = sqlite3.connect(self.path, timeout=15)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        c.execute("PRAGMA busy_timeout=15000")
        try:
            if getattr(self,'blob_store',None):
                from .blob_store import BlobConnection
                yield BlobConnection(c,self.blob_store)
            else:yield c
            if not self.readonly:
                c.commit()
        except BaseException:
            c.rollback()
            raise
        finally:
            c.close()

    def migrate(self):
        with self.connect() as c:
            c.execute("PRAGMA journal_mode=WAL")
            c.executescript("""
            CREATE TABLE IF NOT EXISTS discovery_jobs (
              id TEXT PRIMARY KEY,kind TEXT NOT NULL,keyword TEXT NOT NULL,
              status TEXT NOT NULL,message TEXT NOT NULL,requests INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL,finished_at TEXT,result TEXT NOT NULL DEFAULT '{}');
            CREATE TABLE IF NOT EXISTS discovery_keywords (
              word TEXT PRIMARY KEY COLLATE NOCASE,data TEXT NOT NULL,updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS discovery_keyword_library (
              word TEXT PRIMARY KEY COLLATE NOCASE,note TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS discovery_products (
              key TEXT PRIMARY KEY,data TEXT NOT NULL,first_seen TEXT NOT NULL,last_seen TEXT NOT NULL,saved_at TEXT);
            CREATE TABLE IF NOT EXISTS discovery_product_words (
              product_key TEXT NOT NULL REFERENCES discovery_products(key) ON DELETE CASCADE,
              keyword TEXT NOT NULL COLLATE NOCASE,PRIMARY KEY(product_key,keyword));
            CREATE INDEX IF NOT EXISTS discovery_last_seen ON discovery_products(last_seen);
            CREATE INDEX IF NOT EXISTS discovery_word ON discovery_product_words(keyword);
            CREATE TABLE IF NOT EXISTS products (
              id TEXT PRIMARY KEY, title TEXT NOT NULL, shop_name TEXT, shop_id TEXT,
              cover TEXT, active INTEGER DEFAULT 1, created_at TEXT, last_error TEXT,
              delisted_at TEXT, delisted_reason TEXT);
            CREATE TABLE IF NOT EXISTS snapshots (
              product_id TEXT NOT NULL, captured_at TEXT NOT NULL, sold INTEGER,
              shop_sold INTEGER, price REAL, fans INTEGER, stock_status TEXT,
              deliverable INTEGER, PRIMARY KEY(product_id,captured_at));
            CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS course_calendar (
                id TEXT PRIMARY KEY, version INTEGER NOT NULL, import_key TEXT UNIQUE,
                topic_key TEXT NOT NULL UNIQUE, data TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS logs (
              id INTEGER PRIMARY KEY AUTOINCREMENT,time TEXT,level TEXT,source TEXT,
              product_id TEXT,product_title TEXT,message TEXT,details TEXT);
            CREATE TABLE IF NOT EXISTS deleted_products (id TEXT PRIMARY KEY,deleted_at TEXT);
            CREATE TABLE IF NOT EXISTS users (
              id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT UNIQUE NOT NULL,
              password_hash TEXT NOT NULL,role TEXT NOT NULL,created_at TEXT);
            CREATE TABLE IF NOT EXISTS sessions (
              token_hash TEXT PRIMARY KEY,user_id INTEGER NOT NULL,csrf TEXT NOT NULL,
              expires_at TEXT NOT NULL,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
            CREATE TABLE IF NOT EXISTS sales_calibrations (
              product_id TEXT NOT NULL,day TEXT NOT NULL,sales INTEGER NOT NULL,
              anchor_sold INTEGER NOT NULL,anchor_captured_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,updated_by TEXT NOT NULL,
              PRIMARY KEY(product_id,day),
              FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE CASCADE);
            CREATE TABLE IF NOT EXISTS creator_profiles (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              kind TEXT NOT NULL CHECK(kind IN ('competitor','owned')),
              name TEXT NOT NULL, platform_id TEXT NOT NULL DEFAULT '',
              profile_url TEXT NOT NULL DEFAULT '', niche TEXT NOT NULL DEFAULT '',
              shop_name TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '',
              content_style TEXT NOT NULL DEFAULT '', writing_prompt TEXT NOT NULL DEFAULT '',
              notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active'
                CHECK(status IN ('active','paused')),
              is_focus INTEGER NOT NULL DEFAULT 0,
              account_id INTEGER REFERENCES creator_profiles(id) ON DELETE SET NULL,
              version INTEGER NOT NULL DEFAULT 1,
              created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_creator_platform
              ON creator_profiles(kind,platform_id COLLATE NOCASE) WHERE platform_id<>'';
            CREATE UNIQUE INDEX IF NOT EXISTS idx_creator_url
              ON creator_profiles(kind,profile_url) WHERE profile_url<>'';
            CREATE INDEX IF NOT EXISTS idx_creator_kind ON creator_profiles(kind);
            CREATE TABLE IF NOT EXISTS publish_credentials (
              account_id INTEGER PRIMARY KEY REFERENCES creator_profiles(id) ON DELETE CASCADE,
              password_hash TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS publish_sessions (
              token_hash TEXT PRIMARY KEY,
              account_id INTEGER NOT NULL REFERENCES creator_profiles(id) ON DELETE CASCADE,
              csrf TEXT NOT NULL, expires_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS publish_notes (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              account_id INTEGER REFERENCES creator_profiles(id) ON DELETE SET NULL,
              title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', comment TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','published')),
              source TEXT NOT NULL DEFAULT 'manual', version INTEGER NOT NULL DEFAULT 1,
              created_at TEXT NOT NULL, updated_at TEXT NOT NULL, published_at TEXT);
            CREATE INDEX IF NOT EXISTS idx_publish_notes_account ON publish_notes(account_id,status);
            CREATE TABLE IF NOT EXISTS publish_images (
              id TEXT PRIMARY KEY, note_id INTEGER REFERENCES publish_notes(id) ON DELETE CASCADE,
              uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
              mime TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL,
              position INTEGER NOT NULL DEFAULT 0);
            CREATE INDEX IF NOT EXISTS idx_publish_images_note ON publish_images(note_id,position);
            CREATE TABLE IF NOT EXISTS xhs_sources (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              kind TEXT NOT NULL CHECK(kind IN ('blogger','keyword')),
              profile_id INTEGER REFERENCES creator_profiles(id) ON DELETE CASCADE,
              keyword TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1,
              created_at TEXT NOT NULL);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_xhs_source_profile ON xhs_sources(profile_id) WHERE profile_id IS NOT NULL;
            CREATE UNIQUE INDEX IF NOT EXISTS idx_xhs_source_keyword ON xhs_sources(keyword COLLATE NOCASE) WHERE kind='keyword';
            CREATE TABLE IF NOT EXISTS xhs_notes (
              id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
              author_id TEXT NOT NULL DEFAULT '', author_name TEXT NOT NULL DEFAULT '',
              note_type TEXT NOT NULL DEFAULT 'normal', cover TEXT NOT NULL DEFAULT '',
              images TEXT NOT NULL DEFAULT '[]', tags TEXT NOT NULL DEFAULT '[]',
              published_at TEXT, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
              detail_at TEXT, detail_error TEXT NOT NULL DEFAULT '');
            CREATE TABLE IF NOT EXISTS xhs_note_sources (
              note_id TEXT NOT NULL REFERENCES xhs_notes(id) ON DELETE CASCADE,
              source_id INTEGER NOT NULL REFERENCES xhs_sources(id) ON DELETE CASCADE,
              PRIMARY KEY(note_id,source_id));
            CREATE TABLE IF NOT EXISTS xhs_runs (
              id TEXT PRIMARY KEY, mode TEXT NOT NULL, status TEXT NOT NULL,
              created_at TEXT NOT NULL, finished_at TEXT, message TEXT NOT NULL,
              requests INTEGER NOT NULL DEFAULT 0, found INTEGER NOT NULL DEFAULT 0,
              added INTEGER NOT NULL DEFAULT 0, refreshed INTEGER NOT NULL DEFAULT 0,
              failures INTEGER NOT NULL DEFAULT 0, details TEXT NOT NULL DEFAULT '[]');
            CREATE TABLE IF NOT EXISTS xhs_note_metrics (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              note_id TEXT NOT NULL REFERENCES xhs_notes(id) ON DELETE CASCADE,
              run_id TEXT NOT NULL REFERENCES xhs_runs(id) ON DELETE CASCADE,
              captured_at TEXT NOT NULL, likes INTEGER, collects INTEGER, comments INTEGER, shares INTEGER,
              UNIQUE(note_id,run_id));
            CREATE INDEX IF NOT EXISTS idx_xhs_metrics_note ON xhs_note_metrics(note_id,id DESC);
            CREATE INDEX IF NOT EXISTS idx_xhs_notes_seen ON xhs_notes(first_seen DESC);
            CREATE TABLE IF NOT EXISTS xhs_reports (
              id TEXT PRIMARY KEY,keyword TEXT NOT NULL,target_count INTEGER NOT NULL,sort TEXT NOT NULL,
              status TEXT NOT NULL,stage TEXT NOT NULL,message TEXT NOT NULL,created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,completed_at TEXT,run_id TEXT REFERENCES xhs_runs(id),
              source_id INTEGER REFERENCES xhs_sources(id) ON DELETE SET NULL,
              include_analyzed INTEGER NOT NULL DEFAULT 0,model TEXT NOT NULL,
              collected INTEGER NOT NULL DEFAULT 0,analyzed INTEGER NOT NULL DEFAULT 0,
              skipped INTEGER NOT NULL DEFAULT 0,batch_done INTEGER NOT NULL DEFAULT 0,
              batch_total INTEGER NOT NULL DEFAULT 0,ai_calls INTEGER NOT NULL DEFAULT 0,
              result TEXT,usage TEXT NOT NULL DEFAULT '{}');
            CREATE TABLE IF NOT EXISTS xhs_report_notes (
              report_id TEXT NOT NULL REFERENCES xhs_reports(id) ON DELETE CASCADE,
              note_id TEXT NOT NULL,snapshot TEXT NOT NULL,selected INTEGER NOT NULL,
              PRIMARY KEY(report_id,note_id));
            CREATE TABLE IF NOT EXISTS xhs_report_batches (
              report_id TEXT NOT NULL REFERENCES xhs_reports(id) ON DELETE CASCADE,
              batch_no INTEGER NOT NULL,result TEXT NOT NULL,PRIMARY KEY(report_id,batch_no));
            CREATE TABLE IF NOT EXISTS xhs_analysis_history (
              keyword TEXT NOT NULL COLLATE NOCASE,note_id TEXT NOT NULL,report_id TEXT NOT NULL,
              created_at TEXT NOT NULL,PRIMARY KEY(keyword,note_id));
            CREATE TABLE IF NOT EXISTS opportunity_jobs (
              id TEXT PRIMARY KEY,status TEXT NOT NULL,stage TEXT NOT NULL,message TEXT NOT NULL,
              source_url TEXT NOT NULL DEFAULT '',note_id TEXT NOT NULL DEFAULT '',
              opportunity_id TEXT,requests INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL,finished_at TEXT,error TEXT NOT NULL DEFAULT '');
            CREATE TABLE IF NOT EXISTS opportunities (
              id TEXT PRIMARY KEY,title TEXT NOT NULL,target_audience TEXT NOT NULL DEFAULT '',
              problem TEXT NOT NULL DEFAULT '',product_form TEXT NOT NULL DEFAULT '',
              score REAL,confidence TEXT NOT NULL DEFAULT 'medium',
              status TEXT NOT NULL DEFAULT 'candidate'
                CHECK(status IN ('candidate','approved','archived')),
              analysis TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
              approved_at TEXT);
            CREATE TABLE IF NOT EXISTS opportunity_notes (
              opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
              note_id TEXT NOT NULL REFERENCES xhs_notes(id) ON DELETE CASCADE,
              job_id TEXT NOT NULL REFERENCES opportunity_jobs(id) ON DELETE CASCADE,
              created_at TEXT NOT NULL,PRIMARY KEY(opportunity_id,note_id));
            CREATE TABLE IF NOT EXISTS xhs_comments (
              id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES xhs_notes(id) ON DELETE CASCADE,
              parent_id TEXT NOT NULL DEFAULT '',author_name TEXT NOT NULL DEFAULT '',
              content TEXT NOT NULL,likes INTEGER,published_at TEXT,
              first_seen TEXT NOT NULL,last_seen TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS idx_xhs_comments_note ON xhs_comments(note_id,last_seen DESC);
            CREATE TABLE IF NOT EXISTS opportunity_evidence (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
              note_id TEXT NOT NULL REFERENCES xhs_notes(id) ON DELETE CASCADE,
              comment_id TEXT REFERENCES xhs_comments(id) ON DELETE SET NULL,
              kind TEXT NOT NULL CHECK(kind IN ('note','comment','metric')),
              label TEXT NOT NULL DEFAULT '',quote TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL,
              UNIQUE(opportunity_id,note_id,comment_id,kind,label));
            CREATE TABLE IF NOT EXISTS opportunity_products (
              opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
              product_key TEXT NOT NULL DEFAULT '',product_id TEXT NOT NULL DEFAULT '',
              relation TEXT NOT NULL DEFAULT 'benchmark',created_at TEXT NOT NULL,
              PRIMARY KEY(opportunity_id,product_key));
            CREATE INDEX IF NOT EXISTS idx_opportunity_status ON opportunities(status,updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_opportunity_job_created ON opportunity_jobs(created_at DESC);
            """)
            # Additive migration supports both fresh and desktop databases.
            additions = {
                "sessions": {"workspace_id": "TEXT"},
                "publish_notes": {"copy_text": "TEXT NOT NULL DEFAULT ''",
                    "opportunity_id": "TEXT REFERENCES opportunities(id) ON DELETE SET NULL",
                    "published_url": "TEXT NOT NULL DEFAULT ''", "feedback": "TEXT NOT NULL DEFAULT '{}'",
                    "feedback_at": "TEXT"},
                "opportunities": {"plan": "TEXT NOT NULL DEFAULT '{}'",
                    "plan_version": "INTEGER NOT NULL DEFAULT 1"},
                "opportunity_jobs": {"target_opportunity_id": "TEXT"},
                "products": {"shop_name": "TEXT", "shop_id": "TEXT", "cover": "TEXT",
                    "active": "INTEGER DEFAULT 1", "created_at": "TEXT", "last_error": "TEXT",
                    "delisted_at": "TEXT", "delisted_reason": "TEXT", "last_failed_at": "TEXT",
                    "excluded_reason": "TEXT", "research_status": "TEXT DEFAULT 'observing'",
                    "research_note": "TEXT DEFAULT ''", "is_focus": "INTEGER DEFAULT 0",
                    "research_updated_at": "TEXT"},
                "snapshots": {"shop_sold": "INTEGER", "price": "REAL", "fans": "INTEGER",
                    "stock_status": "TEXT", "deliverable": "INTEGER", "raw_sold": "INTEGER",
                    "observed_at": "TEXT", "method": "TEXT", "kind": "TEXT DEFAULT 'formal'"},
                "logs": {"time": "TEXT", "level": "TEXT", "source": "TEXT", "product_id": "TEXT",
                    "product_title": "TEXT", "message": "TEXT", "details": "TEXT"},
            }
            for table, fields in additions.items():
                present = {r[1] for r in c.execute(f"PRAGMA table_info({table})")}
                for field, typ in fields.items():
                    if field not in present:
                        c.execute(f"ALTER TABLE {table} ADD COLUMN {field} {typ}")
            c.executescript("""
            CREATE INDEX IF NOT EXISTS idx_snapshots_time ON snapshots(captured_at);
            CREATE INDEX IF NOT EXISTS idx_snapshots_product_time ON snapshots(product_id,captured_at);
            CREATE INDEX IF NOT EXISTS idx_logs_time ON logs(time);
            CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
            CREATE INDEX IF NOT EXISTS idx_publish_notes_opportunity ON publish_notes(opportunity_id,status);
            CREATE TABLE IF NOT EXISTS workspaces (
              id TEXT PRIMARY KEY,owner_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
              name TEXT NOT NULL,created_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS member_policies (
              user_id INTEGER PRIMARY KEY REFERENCES users(id),disabled INTEGER NOT NULL DEFAULT 0,
              shared_ai INTEGER NOT NULL DEFAULT 0,ai_daily_limit INTEGER NOT NULL DEFAULT 100,
              image_daily_limit INTEGER NOT NULL DEFAULT 20,updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS invitations (
              id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,created_by INTEGER NOT NULL REFERENCES users(id),
              created_at TEXT NOT NULL,expires_at TEXT NOT NULL,used_by INTEGER REFERENCES users(id),
              revoked INTEGER NOT NULL DEFAULT 0,token_ciphertext TEXT NOT NULL DEFAULT '');
            CREATE TABLE IF NOT EXISTS service_tasks (
              id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,kind TEXT NOT NULL,target TEXT NOT NULL,
              payload TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
              worker_id TEXT NOT NULL DEFAULT '',message TEXT NOT NULL DEFAULT '',cancel_requested INTEGER NOT NULL DEFAULT 0);
            CREATE INDEX IF NOT EXISTS idx_service_tasks_queue ON service_tasks(status,created_at);
            CREATE INDEX IF NOT EXISTS idx_service_tasks_workspace ON service_tasks(workspace_id,status);
            CREATE TABLE IF NOT EXISTS service_schedules (
              workspace_id TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS service_worker_locks (
              slot INTEGER PRIMARY KEY,worker_id TEXT NOT NULL,heartbeat_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS service_usage (
              id TEXT PRIMARY KEY,user_id INTEGER NOT NULL,workspace_id TEXT NOT NULL,
              kind TEXT NOT NULL,source TEXT NOT NULL,day TEXT NOT NULL,created_at TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'submitted');
            CREATE INDEX IF NOT EXISTS idx_service_usage_user ON service_usage(user_id,day,kind);
            CREATE TABLE IF NOT EXISTS research_covers (
              opportunity_id TEXT PRIMARY KEY REFERENCES opportunities(id) ON DELETE CASCADE,
              status TEXT NOT NULL,task_id TEXT NOT NULL DEFAULT '',data BLOB,
              prompt TEXT NOT NULL DEFAULT '',message TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
            """)
            c.execute('BEGIN IMMEDIATE')
            if 'token_ciphertext' not in {r[1] for r in c.execute('PRAGMA table_info(invitations)')}:
                c.execute("ALTER TABLE invitations ADD COLUMN token_ciphertext TEXT NOT NULL DEFAULT ''")
            for k, v in DEFAULTS.items():
                c.execute("INSERT OR IGNORE INTO settings VALUES (?,?)", (k, json.dumps(v)))
            c.execute("PRAGMA user_version=12")

    def rows(self, sql, args=()):
        with self.connect() as c:
            rows=[dict(r) for r in c.execute(sql, args)]
            if getattr(self,'blob_store',None):
                return [{k:self.blob_store.get(v) for k,v in row.items()} for row in rows]
            return rows

    def execute(self, sql, args=()):
        with self.connect() as c:
            return c.execute(sql, args).rowcount

    def settings(self):
        values = DEFAULTS.copy()
        for row in self.rows("SELECT * FROM settings"):
            try:
                values[row["key"]] = json.loads(row["value"])
            except (ValueError, TypeError):
                pass
        return values

    def set_settings(self, values):
        with self.connect() as c:
            for k, v in values.items():
                c.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (k, json.dumps(v, ensure_ascii=False)))

    def log(self, level, source, message, product_id=None, details=""):
        # Never log external response bodies or private browser state.
        import re
        def clean(v):
            return re.sub(r"(?i)(key=|cookie[:=]|authorization[:=])[^\s&]+", r"\1[已隐藏]", str(v))[:12000]
        self.execute("INSERT INTO logs(time,level,source,product_id,message,details) VALUES (?,?,?,?,?,?)",
                     (stamp(), level, source, product_id, clean(message), clean(details)))

    def add_pending(self, pid):
        with self.connect() as c:
            exists = c.execute("SELECT 1 FROM products WHERE id=?", (pid,)).fetchone()
            if exists:
                return False
            c.execute("INSERT INTO products(id,title,created_at) VALUES (?,?,?)", (pid, "待采集 · " + pid[-8:], stamp()))
            # Explicit manual re-add is allowed, unlike future automatic discovery.
            c.execute("DELETE FROM deleted_products WHERE id=?", (pid,))
        return True

    def save_sample(self, pid, data, captured_at, method, kind="manual", observed_at=None):
        with self.connect() as c:
            p = c.execute("SELECT * FROM products WHERE id=?", (pid,)).fetchone()
            if not p or not p["active"]:
                return "skipped"
            if data["sold"] > 10000:
                c.execute("UPDATE products SET active=0,excluded_reason=?,last_error=NULL WHERE id=?",
                          ("累计已售超过10000，停止监控", pid))
                return "over_limit"
            old = c.execute("SELECT MAX(sold) FROM snapshots WHERE product_id=?", (pid,)).fetchone()[0]
            high = max(data["sold"], old or 0)
            c.execute("""UPDATE products SET title=?,shop_name=?,shop_id=?,cover=?,
                last_error=NULL,last_failed_at=NULL WHERE id=?""",
                (data["title"], data.get("shop_name"), data.get("shop_id"), data.get("cover"), pid))
            # A formal duplicate slot must never be rewritten by a late task.
            c.execute("""INSERT OR IGNORE INTO snapshots
                (product_id,captured_at,sold,raw_sold,shop_sold,price,fans,stock_status,deliverable,observed_at,method,kind)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""", (pid, captured_at, high, data["sold"], data.get("shop_sold"),
                data.get("price"), data.get("fans"), str(data.get("stock_status", "")), data.get("deliverable"),
                observed_at or stamp(), method, kind))
        return "success"

    def delist(self, pid, reason):
        self.execute("UPDATE products SET active=0,delisted_at=?,delisted_reason=?,last_error=NULL,last_failed_at=NULL WHERE id=?",
                     (stamp(), reason, pid))

    def calibrate_sales(self, pid, day, sales, expected_sold, expected_captured_at, actor, current):
        """Anchor a day-only correction without rewriting collected snapshots."""
        with self.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            latest = c.execute('SELECT captured_at FROM snapshots WHERE product_id=? AND captured_at<=? ORDER BY captured_at DESC LIMIT 1', (pid, stamp(current))).fetchone()
            high = c.execute('SELECT MAX(sold) FROM snapshots WHERE product_id=? AND captured_at<=?', (pid, stamp(current))).fetchone()[0]
            if not latest or latest['captured_at'][:10] != day:
                raise ValueError('今天还没有有效采集记录，请先采集商品')
            if high != expected_sold or latest['captured_at'] != expected_captured_at:
                raise ValueError('采集数据已更新，请关闭后重新点击数字再修改')
            if sales is not None and (type(sales) is not int or not 0 <= sales <= high):
                raise ValueError('今日增量必须是0到累计已售之间的整数')
            previous = c.execute('SELECT * FROM sales_calibrations WHERE product_id=? AND day=?', (pid, day)).fetchone()
            if sales is None:
                c.execute('DELETE FROM sales_calibrations WHERE product_id=? AND day=?', (pid, day))
            else:
                c.execute('INSERT OR REPLACE INTO sales_calibrations VALUES (?,?,?,?,?,?,?)',
                          (pid, day, sales, high, latest['captured_at'], stamp(current), actor))
            details = json.dumps({'day': day, 'previous': dict(previous) if previous else None,
                                  'sales': sales, 'anchor_sold': high, 'operator': actor}, ensure_ascii=False)
            c.execute('INSERT INTO logs(time,level,source,product_id,message,details) VALUES (?,?,?,?,?,?)',
                      (stamp(current), 'info', 'calibration', pid,
                       '恢复今日自动计算' if sales is None else '人工校准今日已售增量', details))

    def delete_products(self, ids):
        with self.connect() as c:
            for pid in ids:
                c.execute("INSERT OR REPLACE INTO deleted_products VALUES (?,?)", (pid, stamp()))
                c.execute("DELETE FROM snapshots WHERE product_id=?", (pid,))
                c.execute("DELETE FROM products WHERE id=?", (pid,))

    def usage(self):
        size = sum(p.stat().st_size for p in [self.path, Path(str(self.path) + "-wal")] if p.exists())
        return {"bytes": size, "snapshots": self.rows("SELECT COUNT(*) n FROM snapshots")[0]["n"]}

    def cleanup(self):
        before = self.usage()["bytes"]
        cutoff = stamp(now() - timedelta(days=90))
        with self.connect() as c:
            c.execute("CREATE TEMP TABLE keep_baselines AS SELECT product_id,MAX(captured_at) t FROM snapshots WHERE captured_at<? GROUP BY product_id", (cutoff,))
            baselines = c.execute("SELECT COUNT(*) FROM keep_baselines").fetchone()[0]
            n = c.execute("""DELETE FROM snapshots WHERE captured_at<? AND NOT EXISTS (
                SELECT 1 FROM keep_baselines k WHERE k.product_id=snapshots.product_id AND k.t=snapshots.captured_at)""", (cutoff,)).rowcount
            logs = c.execute("DELETE FROM logs WHERE time<?", (stamp(now() - timedelta(days=30)),)).rowcount
        with self.connect() as c:
            c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            c.execute("VACUUM")
        return {"snapshots_deleted": n, "logs_deleted": logs, "baselines_kept": baselines,
                "bytes_freed": max(0, before - self.usage()["bytes"])}
