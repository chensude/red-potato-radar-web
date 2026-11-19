"""Run with python -m radar.task_worker. Separate from the HTTP service."""
import concurrent.futures
import logging
import hashlib
import os
from pathlib import Path
import secrets
import signal
import threading
import time
from .mysql_database import open_database,MySQLDatabase
from .database import Database
from .worker import Worker
from .web import Application
from .tenancy import MultiUserApplication
from . import task_queue
from .timeutil import stamp
from . import service_state


def main():
    root=Path(__file__).resolve().parents[1];data=Path(os.environ.get('RADAR_DATA_DIR',root/'data')).resolve();data.mkdir(parents=True,exist_ok=True)
    db=open_database(data/'monitor.db');db.external_tasks=True
    lock=None;filelock=None
    if isinstance(db,MySQLDatabase):
        lock=db.raw_connection()
        with lock.cursor() as cursor:
            cursor.execute('SELECT GET_LOCK(%s,0) locked',('radar-worker-'+hashlib.sha256(db.schema.encode()).hexdigest()[:32],))
            if cursor.fetchone()['locked']!=1:raise SystemExit('已有后台任务服务运行')
    else:
        from app import acquire_lock
        (data/'worker').mkdir(exist_ok=True);filelock=acquire_lock(data/'worker')
    app=MultiUserApplication(Application(db,Worker(db,data),root,data));runtime=app.runtime
    for task in db.rows("SELECT * FROM service_tasks WHERE status='running'"):
        task_queue.interrupt_task(runtime,task)
        db.execute("UPDATE service_tasks SET status='interrupted',message='服务中断；未自动重新提交付费请求',updated_at=? WHERE id=?",(stamp(),task['id']))
    task_queue.reconcile(runtime)
    stopping=threading.Event();signal.signal(signal.SIGINT,lambda *_:stopping.set());signal.signal(signal.SIGTERM,lambda *_:stopping.set())
    if hasattr(signal,'SIGBREAK'):signal.signal(signal.SIGBREAK,lambda *_:stopping.set())
    concurrency=max(1,min(16,int(os.environ.get('RADAR_TASK_CONCURRENCY','4'))));worker_id=secrets.token_hex(12)
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(levelname)s %(message)s')
    service_state.ready('RADAR_WORKER_READY_FILE',multiuser=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
        running={};last_tick=0
        while not stopping.is_set() and not service_state.stop_requested():
            if lock:
                try:lock.ping(reconnect=False)
                except Exception:raise RuntimeError('后台服务数据库锁丢失，停止领取新任务') from None
            for future,task in list(running.items()):
                if not future.done():continue
                try:future.result();status,message='done','任务完成'
                except Exception as error:
                    status,message='error','任务未完成，请查看当前工作区任务'
                    logging.warning('Task %s failed (%s)',task['id'],type(error).__name__)
                    try:task_queue.interrupt_task(runtime,task)
                    except Exception:logging.warning('Could not update interrupted task %s',task['id'])
                db.execute('UPDATE service_tasks SET status=?,message=?,updated_at=? WHERE id=?',(status,message,stamp(),task['id']));del running[future]
            if time.monotonic()-last_tick>30:
                try:task_queue.tick(runtime)
                except Exception as error:logging.warning('Scheduler (%s)',type(error).__name__)
                last_tick=time.monotonic()
            busy={task['workspace_id'] for task in running.values()}
            if len(running)<concurrency:
                # One candidate per workspace prevents a long queue belonging
                # to a few members from hiding all other members behind LIMIT.
                for task in db.rows("""SELECT t.* FROM service_tasks t WHERE t.status='queued' AND NOT EXISTS (
                    SELECT 1 FROM service_tasks older WHERE older.workspace_id=t.workspace_id AND older.status='queued'
                    AND (older.created_at<t.created_at OR (older.created_at=t.created_at AND older.rowid<t.rowid)))
                    ORDER BY t.created_at,t.rowid LIMIT 100"""):
                    if task['workspace_id'] in busy:continue
                    if db.execute("UPDATE service_tasks SET status='running',worker_id=?,updated_at=? WHERE id=? AND status='queued'",(worker_id,stamp(),task['id'])):
                        running[pool.submit(task_queue.execute,runtime,task)]=task;busy.add(task['workspace_id'])
                    if len(running)>=concurrency:break
            stopping.wait(.5)
        runtime.stopping.set()
        for scoped in list(runtime.apps.values()):
            scoped.worker.stop_event.set();scoped.worker.notes.stop_event.set()
            scoped.worker.discovery.stop.set();scoped.worker.opportunities.stop_event.set()
    # The executor waits for current work during a graceful stop. Persist those
    # final outcomes too, instead of misclassifying successful work on restart.
    for future,task in running.items():
        try:future.result();status,message='done','任务完成'
        except Exception:
            status,message='error','任务未完成，请查看当前工作区任务'
            task_queue.interrupt_task(runtime,task)
        db.execute('UPDATE service_tasks SET status=?,message=?,updated_at=? WHERE id=?',(status,message,stamp(),task['id']))
    if lock:lock.close()
    if filelock:filelock.close()


if __name__=='__main__':main()
