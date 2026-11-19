"""A durable SQL queue shared by all workspaces; no per-member polling threads."""
from datetime import timedelta
import json
import queue
import secrets
import os
import threading
import time
from .timeutil import stamp,now


class PersistentCancel:
    """Cancellation must cross the HTTP/worker process boundary."""
    def __init__(self,runtime,workspace,kind):
        self.runtime,self.workspace,self.kind=runtime,workspace,kind
        self.local=threading.Event();self.task_id=None;self.checked=0;self.cached=False
    def set(self):
        self.local.set()
        self.runtime.db.execute("UPDATE service_tasks SET cancel_requested=1 WHERE workspace_id=? AND kind=? AND status IN ('queued','running')",(self.workspace['id'],self.kind))
    def clear(self):self.local.clear()
    def is_set(self):
        if self.task_id and time.monotonic()-self.checked>.5:
            rows=self.runtime.db.rows('SELECT cancel_requested FROM service_tasks WHERE id=?',(self.task_id,))
            self.cached=bool(rows and rows[0]['cancel_requested']);self.checked=time.monotonic()
        return self.cached if self.task_id else self.local.is_set()


def url_cipher(runtime,workspace):
    """Persist transient share tokens encrypted, never as plain task payloads."""
    from cryptography.fernet import Fernet
    folder=runtime.root.data_dir if workspace['id']=='main' else runtime.root.data_dir/'workspaces'/workspace['id']
    path=folder/'secrets'/'queue.key';path.parent.mkdir(parents=True,exist_ok=True)
    try:
        fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    except FileExistsError:pass
    else:
        with os.fdopen(fd,'wb') as output:output.write(Fernet.generate_key())
    for _ in range(10):
        key=path.read_bytes()
        if len(key)==44:return Fernet(key)
        time.sleep(.05)
    raise ValueError('临时请求密钥尚未就绪，请重试')


def enqueue(runtime,workspace,kind,target,payload):
    if runtime.policy(workspace['owner_id'])['disabled']:raise ValueError('账号已停用')
    if runtime.db.rows("SELECT COUNT(*) n FROM service_tasks WHERE workspace_id=? AND status IN ('queued','running')",(workspace['id'],))[0]['n']>=12:
        raise ValueError('当前工作区待处理任务较多，请稍后再试')
    tid=secrets.token_hex(12)
    runtime.db.execute('INSERT INTO service_tasks(id,workspace_id,kind,target,payload,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
                       (tid,workspace['id'],kind,str(target),json.dumps(payload,ensure_ascii=False),'queued',stamp(),stamp()))
    return tid


class DurableQueue:
    def __init__(self,runtime,workspace,kind,worker=None):self.runtime,self.workspace,self.kind,self.worker=runtime,workspace,kind,worker
    def full(self):return self.qsize()>=8
    def qsize(self):return self.runtime.db.rows("SELECT COUNT(*) n FROM service_tasks WHERE workspace_id=? AND kind=? AND status IN ('queued','running')",(self.workspace['id'],self.kind))[0]['n']
    def put(self,item,*args,**kwargs):
        if self.full():raise queue.Full()
        if self.kind=='monitor':
            job=self.worker.jobs[item[2]];target=job['id'];payload=job
        elif self.kind=='opportunity':
            target=item[1] if isinstance(item,tuple) else item;payload={'batch':isinstance(item,tuple)}
            url=self.worker.opportunities.request_urls.pop(target,'') if not isinstance(item,tuple) else ''
            if url:payload['request_url_encrypted']=url_cipher(self.runtime,self.workspace).encrypt(url.encode()).decode()
        else:target=item[0];payload=list(item)
        enqueue(self.runtime,self.workspace,self.kind,target,payload)
    put_nowait=put


class Jobs(dict):
    def __init__(self,runtime,workspace):self.runtime,self.workspace=runtime,workspace;super().__init__()
    def get(self,key,default=None):
        local=super().get(key)
        if local and local.get('status') not in ('queued','running'):return local
        rows=self.runtime.db.rows("SELECT payload,status,message FROM service_tasks WHERE workspace_id=? AND kind='monitor' AND target=? ORDER BY created_at DESC LIMIT 1",(self.workspace['id'],key))
        if not rows:return default
        job=json.loads(rows[0]['payload'])
        if job.get('status') in ('queued','running'):job.update(status=rows[0]['status'],message=rows[0]['message'] or job.get('message',''))
        return job


def wire_workspace(app,runtime,workspace):
    worker=app.worker
    worker.jobs=Jobs(runtime,workspace)
    worker.queue=DurableQueue(runtime,workspace,'monitor',worker)
    worker.notes.queue=DurableQueue(runtime,workspace,'tracking')
    worker.discovery.queue=DurableQueue(runtime,workspace,'discovery')
    worker.opportunities.queue=DurableQueue(runtime,workspace,'opportunity',worker)
    worker.cancel_event=PersistentCancel(runtime,workspace,'monitor')
    worker.notes.cancel_event=PersistentCancel(runtime,workspace,'tracking')
    worker.discovery.cancel=PersistentCancel(runtime,workspace,'discovery')
    app.production.launch=lambda jid:enqueue(runtime,workspace,'course',jid,{})
    app.cover_submit=lambda oid:enqueue(runtime,workspace,'cover',oid,{})


def execute(runtime,task):
    found=runtime.db.rows('SELECT * FROM workspaces WHERE id=?',(task['workspace_id'],))
    if not found:raise ValueError('工作区不存在')
    if runtime.policy(found[0]['owner_id'])['disabled']:raise ValueError('账号已停用，任务未执行')
    app=runtime.get(found[0]);worker=app.worker;payload=json.loads(task['payload']);target=task['target']
    event={'monitor':worker.cancel_event,'tracking':worker.notes.cancel_event,'discovery':worker.discovery.cancel}.get(task['kind'])
    if event:event.clear();event.task_id=task['id'];event.checked=0
    if task.get('cancel_requested'):
        interrupt_task(runtime,task);return
    if task['kind']=='course':app.production.run(target)
    elif task['kind']=='cover':
        from .research_covers import ResearchCovers
        ResearchCovers(app).run(target)
    elif task['kind']=='opportunity':
        if payload.get('request_url_encrypted'):worker.opportunities.request_urls[target]=url_cipher(runtime,found[0]).decrypt(payload['request_url_encrypted'].encode()).decode()
        if payload.get('batch'):worker.opportunities.batch.execute(target)
        else:worker.opportunities.execute(target)
    elif task['kind']=='discovery':worker.discovery.execute(*payload)
    elif task['kind']=='tracking':
        if payload[2].get('research_id'):worker.notes.research.execute(*payload)
        else:worker.notes.run(*payload)
    elif task['kind']=='monitor':
        job=payload;worker.jobs[target]=job;worker.active=job;job['status']='running'
        try:
            if job['kind']=='preview':worker.preview(job)
            elif job['kind']=='collect':worker.collect(job)
            elif job['kind']=='cleanup':job['result']=worker.db.cleanup()
            elif job['kind']=='wecom_test':
                from . import wecom
                wecom.send(worker.db,'小红书工作台测试通知',test=True)
            elif job['kind']=='verification':
                if os.name!='nt':raise ValueError('Linux后台不支持可见验证窗口，请使用数据接口采集')
                worker.verification(job)
            else:raise ValueError('未知任务')
            job.update(status='done',message='任务完成',finished_at=stamp())
        except Exception:
            job.update(status='error',message='任务未完成，请查看工作区日志',finished_at=stamp());raise
        finally:
            runtime.db.execute('UPDATE service_tasks SET payload=? WHERE id=?',(json.dumps(job,ensure_ascii=False),task['id']));worker.active=None
    else:raise ValueError('未知后台任务')


def reconcile(runtime):
    """Repair the rare crash between a domain row and the central queue insert.

    This only changes local status; it never submits a paid request.
    """
    for workspace in runtime.db.rows('SELECT * FROM workspaces'):
        if workspace['id']!='main' and not (runtime.root.data_dir/'workspaces'/workspace['id']).exists():continue
        app=runtime.get(workspace)
        app.db.execute("UPDATE studio_image_jobs SET status='unknown',message='服务已重启，请核对原任务' WHERE status='submitting'")
        pairs=[('course','course_jobs','id'),('cover','research_covers','opportunity_id'),('opportunity','opportunity_jobs','id'),('opportunity','opportunity_research_jobs','id'),('discovery','discovery_jobs','id'),('tracking','xhs_runs','id')]
        for kind,table,key in pairs:
            active={r['target'] for r in runtime.db.rows("SELECT target FROM service_tasks WHERE workspace_id=? AND kind=? AND status IN ('queued','running')",(workspace['id'],kind))}
            for row in app.db.rows('SELECT '+key+' FROM '+table+" WHERE status IN ('queued','running','submitting','analyzing')"):
                if row[key] not in active:interrupt_task(runtime,{'workspace_id':workspace['id'],'kind':kind,'target':row[key]})


def interrupt_task(runtime,task):
    found=runtime.db.rows('SELECT * FROM workspaces WHERE id=?',(task['workspace_id'],))
    if not found:return
    app=runtime.get(found[0]);db=app.db;target=task['target']
    if task['kind']=='course':
        db.execute("UPDATE course_jobs SET status=CASE WHEN json_extract(data,'$.submitting') IS NOT NULL THEN 'unknown' ELSE 'paused' END,message='服务中断，请核对已有任务后继续' WHERE id=? AND status IN ('queued','running')",(target,))
    elif task['kind']=='cover':
        db.execute("UPDATE research_covers SET status=CASE WHEN status='submitting' THEN 'unknown' ELSE 'paused' END,message='任务已中断，请核对已有任务后继续' WHERE opportunity_id=? AND status NOT IN ('done','unknown','error')",(target,))
    elif task['kind']=='opportunity':
        db.execute("UPDATE opportunity_jobs SET status='interrupted',message='研究中断，已获取数据保留',finished_at=? WHERE id=? AND status IN ('queued','running')",(stamp(),target))
        db.execute("UPDATE opportunity_research_jobs SET status='interrupted',message='研究中断，已获取数据保留',finished_at=? WHERE id=? AND status IN ('queued','running')",(stamp(),target))
    elif task['kind']=='discovery':db.execute("UPDATE discovery_jobs SET status='interrupted',message='任务中断，已获取数据保留' WHERE id=? AND status IN ('queued','running')",(target,))
    elif task['kind']=='tracking':
        db.execute("UPDATE xhs_runs SET status='interrupted',message='任务中断，已获取数据保留',finished_at=? WHERE id=? AND status IN ('queued','running','analyzing')",(stamp(),target))
        db.execute("UPDATE xhs_reports SET status='interrupted',message='任务中断，可继续分析已保存样本' WHERE run_id=? AND status IN ('queued','running','analyzing')",(target,))


def tick(runtime):
    """One scheduler in the worker process; browser visits never start schedulers."""
    for workspace in runtime.db.rows('SELECT w.* FROM workspaces w JOIN service_schedules s ON s.workspace_id=w.id WHERE s.enabled=1'):
        if runtime.policy(workspace['owner_id'])['disabled']:continue
        # Read only settings until a schedule is due: idle accounts must not
        # create applications, run schema migrations or churn the 32-entry cache.
        if workspace['id']=='main':db=runtime.db
        else:
            from .mysql_database import MySQLDatabase
            from .database import Database
            folder=runtime.root.data_dir/'workspaces'/workspace['id']
            db=MySQLDatabase(runtime.db.url,folder/'monitor.db',schema=runtime.db.schema+'_w_'+workspace['id'],initialize=False) if isinstance(runtime.db,MySQLDatabase) else Database(folder/'monitor.db')
        cfg=db.settings();current=now()
        from .timeutil import next_boundary
        slot=stamp(next_boundary(current,cfg['interval'])-timedelta(minutes=cfg['interval']))
        notes=cfg.get('xhs_tracking',{})
        monitor_due=cfg['monitoring'] and cfg.get('last_service_slot')!=slot
        notes_due=notes.get('enabled') and notes.get('next_at') and notes['next_at']<=stamp(current)
        if not monitor_due and not notes_due:continue
        app=runtime.get(workspace);runtime.refresh_active(app)
        if cfg['monitoring']:
            if cfg.get('last_service_slot')!=slot:
                app.db.set_settings({'last_service_slot':slot})
                if not app.worker.queue.qsize():app.worker.submit('collect',formal=True,slot=slot)
        app.worker.notes.schedule_tick(current)
