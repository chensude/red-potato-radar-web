"""One Windows launcher owns the web server, durable worker and optional proxy.

No service installation, extra console, global process killing or paid request
is needed to enable the same business application used by Linux deployments.
"""
import argparse
from contextlib import closing, ExitStack
from datetime import datetime,timezone
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import subprocess
import threading
import time


class WindowsJob:
    """Kill only our process tree if the launcher window is forcibly closed."""
    def __init__(self):
        self.handle=None
        if os.name!='nt':return
        import ctypes
        from ctypes import wintypes
        class Basic(ctypes.Structure):
            _fields_=[('process_time',ctypes.c_longlong),('job_time',ctypes.c_longlong),('flags',wintypes.DWORD),
                      ('min_working_set',ctypes.c_size_t),('max_working_set',ctypes.c_size_t),
                      ('active_processes',wintypes.DWORD),('affinity',ctypes.c_size_t),
                      ('priority',wintypes.DWORD),('scheduling',wintypes.DWORD)]
        class IO(ctypes.Structure):
            _fields_=[(name,ctypes.c_ulonglong) for name in ('read_ops','write_ops','other_ops','read_bytes','write_bytes','other_bytes')]
        class Extended(ctypes.Structure):
            _fields_=[('basic',Basic),('io',IO),('process_memory',ctypes.c_size_t),('job_memory',ctypes.c_size_t),
                      ('peak_process_memory',ctypes.c_size_t),('peak_job_memory',ctypes.c_size_t)]
        self.api=ctypes.WinDLL('kernel32',use_last_error=True)
        self.api.CreateJobObjectW.argtypes=[ctypes.c_void_p,wintypes.LPCWSTR];self.api.CreateJobObjectW.restype=wintypes.HANDLE
        self.api.SetInformationJobObject.argtypes=[wintypes.HANDLE,ctypes.c_int,ctypes.c_void_p,wintypes.DWORD]
        self.api.SetInformationJobObject.restype=wintypes.BOOL
        self.api.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];self.api.OpenProcess.restype=wintypes.HANDLE
        self.api.AssignProcessToJobObject.argtypes=[wintypes.HANDLE,wintypes.HANDLE];self.api.AssignProcessToJobObject.restype=wintypes.BOOL
        self.api.IsProcessInJob.argtypes=[wintypes.HANDLE,wintypes.HANDLE,ctypes.POINTER(wintypes.BOOL)];self.api.IsProcessInJob.restype=wintypes.BOOL
        self.api.CloseHandle.argtypes=[wintypes.HANDLE];self.api.CloseHandle.restype=wintypes.BOOL
        self.handle=self.api.CreateJobObjectW(None,None)
        if not self.handle:raise ctypes.WinError(ctypes.get_last_error())
        info=Extended();info.basic.flags=0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not self.api.SetInformationJobObject(self.handle,9,ctypes.byref(info),ctypes.sizeof(info)):
            error=ctypes.WinError(ctypes.get_last_error());self.close();raise error

    def add(self,process):
        if self.handle is None:return
        import ctypes
        handle=self.api.OpenProcess(0x0101,False,process.pid)  # SET_QUOTA | TERMINATE
        if not handle:raise ctypes.WinError(ctypes.get_last_error())
        try:
            if not self.api.AssignProcessToJobObject(self.handle,handle):raise ctypes.WinError(ctypes.get_last_error())
        finally:self.api.CloseHandle(handle)

    def close(self):
        if self.handle is not None:self.api.CloseHandle(self.handle);self.handle=None

    def contains(self,pid):
        # Windows venv/uv Python launchers can redirect to a child interpreter.
        # Readiness must accept that owned child, but never an unrelated PID.
        if self.handle is None or not isinstance(pid,int) or pid<=0:return False
        import ctypes
        from ctypes import wintypes
        handle=self.api.OpenProcess(0x1000,False,pid)  # QUERY_LIMITED_INFORMATION
        if not handle:return False
        try:
            result=wintypes.BOOL()
            return bool(self.api.IsProcessInJob(handle,self.handle,ctypes.byref(result)) and result.value)
        finally:self.api.CloseHandle(handle)


def environment(data):
    env=os.environ.copy()
    if env.get('RADAR_MULTIUSER')=='0':
        raise RuntimeError('Windows 启动入口已统一使用多人版，请移除旧的 RADAR_MULTIUSER=0 设置后启动。')
    env.update(RADAR_MULTIUSER='1',RADAR_DATA_DIR=str(data),PYTHONUNBUFFERED='1',PYTHONIOENCODING='utf-8')
    env.setdefault('RADAR_TASK_CONCURRENCY','2' if not env.get('RADAR_DATABASE_URL') else '4')
    return env


def http_options(root,args):
    parser=argparse.ArgumentParser(add_help=False,allow_abbrev=False)
    parser.add_argument('--host',default='0.0.0.0');parser.add_argument('--port',type=int,default=8765)
    parser.add_argument('--data-dir',type=Path,default=Path(root)/'data')
    value,_=parser.parse_known_args(args)
    if not 1<=value.port<=65535:raise RuntimeError('端口必须为1—65535。')
    return value.host,value.port,value.data_dir.resolve()


def check_port(host,port):
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as listener:
        if os.name=='nt':listener.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
        try:listener.bind((host,port))
        except OSError as error:raise RuntimeError(f'端口 {port} 已占用；请先关闭旧工作台窗口，程序不会结束其他项目。') from error


def prepare(root,data,env):
    """First SQLite activation: verified snapshot, then deterministic ownership.

    Hold both legacy web and worker locks while preparing. No background thread
    or provider request starts here. Existing files stay at their original paths.
    """
    from app import acquire_lock
    data.mkdir(parents=True,exist_ok=True);(data/'worker').mkdir(exist_ok=True)
    with ExitStack() as stack:
        stack.enter_context(acquire_lock(data));stack.enter_context(acquire_lock(data/'worker'))
        if env.get('RADAR_DATABASE_URL'):return
        marker=data/'windows-multiuser.json'
        if marker.exists():
            try:report=json.loads(marker.read_text(encoding='utf-8'))
            except (ValueError,OSError):raise RuntimeError('Windows 多人版启动记录异常，请保留数据目录检查。') from None
            if not isinstance(report,dict) or report.get('version')!=1:raise RuntimeError('Windows 多人版启动记录异常，请保留数据目录检查。')
            return
        database=data/'monitor.db';backup=None
        if database.exists():
            with closing(sqlite3.connect(database.as_uri()+'?mode=ro',uri=True)) as source:
                if source.execute('PRAGMA integrity_check').fetchone()[0]!='ok':raise RuntimeError('原数据库完整性检查失败，未启用新版，请保留原数据。')
                if source.execute('PRAGMA foreign_key_check').fetchone():raise RuntimeError('原数据库存在失效关联，未启用新版，请保留原数据。')
                folder=data/'backups';folder.mkdir(exist_ok=True)
                backup=folder/('before-windows-multiuser-'+datetime.now().strftime('%Y%m%d-%H%M%S-%f')+'.db')
                with closing(sqlite3.connect(backup)) as copied:source.backup(copied);copied.commit()
                os.chmod(backup,0o600)
                print('已备份原数据库：'+str(backup),flush=True)
        from .database import Database
        from .worker import Worker
        from .web import Application
        from .tenancy import MultiUserApplication
        from .task_queue import reconcile
        db=Database(database);db.external_tasks=True
        app=MultiUserApplication(Application(db,Worker(db,data),root,data))
        reconcile(app.runtime)
        owner=db.rows("SELECT owner_id,name FROM workspaces WHERE id='main'")
        report={'version':1,'created_at':datetime.now(timezone.utc).isoformat(),'backup':str(backup) if backup else None,'legacy_owner':owner[0] if owner else None}
        pending=marker.with_suffix('.tmp');pending.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');os.replace(pending,marker)
        if owner:print('原共享内容保留在管理员“'+owner[0]['name']+'”的工作区，其他账号使用各自工作区。',flush=True)


class Services:
    def __init__(self,root,runtime,data):
        self.root,self.runtime,self.data=Path(root).resolve(),list(runtime),Path(data).resolve()
        self.env=environment(self.data);self.processes=[];self.cooperative=set();self.job=None;self.outputs=[]
        self.state=self.data/'service-state';self.generation=secrets.token_hex(12)
        self.stop_file=self.state/(self.generation+'.stop');self.ready_files=[]

    def __enter__(self):
        prepare(self.root,self.data,self.env)
        self.state.mkdir(exist_ok=True);self.job=WindowsJob()
        self.env['RADAR_SERVICE_STOP_FILE']=str(self.stop_file)
        return self

    def spawn(self,command,**extra):
        process=subprocess.Popen(command,cwd=self.root,env={**self.env,**extra},
                                 stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,encoding='utf-8',errors='replace',
                                 creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0) if os.name=='nt' else 0)
        self.processes.append(process)
        try:self.job.add(process)
        except BaseException:
            if process.poll() is None:process.terminate();process.wait(timeout=10)
            raise
        # CREATE_NO_WINDOW must not hide startup errors. Explicit pipes also
        # work for redirected Windows/venv interpreters without console handles.
        output=threading.Thread(target=self.forward,args=(process,),daemon=True,name='service-output')
        self.outputs.append(output);output.start()
        return process

    def forward(self,process):
        try:
            for line in process.stdout:
                try:print(line,end='',flush=True)
                except (OSError,ValueError):pass
        finally:process.stdout.close()

    def start(self,kind,command,port=None,probe_host='127.0.0.1'):
        path=self.state/(self.generation+'.'+kind+'.ready');self.ready_files.append(path)
        process=self.spawn(command,**{('RADAR_WEB_READY_FILE' if kind=='web' else 'RADAR_WORKER_READY_FILE'):str(path)})
        self.cooperative.add(process)
        deadline=time.monotonic()+60
        while time.monotonic()<deadline:
            if any(child.poll() is not None for child in self.processes):raise RuntimeError(('网页服务' if kind=='web' else '后台任务服务')+'启动失败，请查看上方报错。')
            if path.is_file():
                value=json.loads(path.read_text(encoding='utf-8'))
                if (value.get('pid')==process.pid or self.job.contains(value.get('pid'))) and value.get('multiuser') is True:
                    if port is None:return process
                    try:
                        with socket.create_connection((probe_host,port),timeout=1):return process
                    except OSError:pass
            time.sleep(.1)
        raise RuntimeError(('网页服务' if kind=='web' else '后台任务服务')+'启动超时，请查看上方日志。')

    def start_worker(self):return self.start('worker',[*self.runtime,'-u','-m','radar.task_worker'])

    def wait(self):
        print('多人工作区和后台任务已启动。关闭此窗口会停止本项目。',flush=True)
        try:
            while all(child.poll() is None for child in self.processes):time.sleep(.5)
        except KeyboardInterrupt:return 0
        raise RuntimeError('本项目的网页、后台任务或 HTTPS 进程已退出，请查看上方日志。')

    def __exit__(self,*_):
        try:
            self.stop_file.touch()
            for child in self.processes:
                if child not in self.cooperative and child.poll() is None:child.terminate()
            deadline=time.monotonic()+20
            while any(child.poll() is None for child in self.processes) and time.monotonic()<deadline:time.sleep(.1)
            for child in reversed(self.processes):
                if child.poll() is None:child.terminate()
            for child in self.processes:
                try:child.wait(timeout=5)
                except subprocess.TimeoutExpired:child.kill();child.wait(timeout=5)
        finally:
            if self.job:self.job.close()
            for output in self.outputs:output.join(timeout=1)
            for path in [self.stop_file,*self.ready_files]:path.unlink(missing_ok=True)


def serve_http(root,runtime,args):
    host,port,data=http_options(root,args);check_port(host,port)
    with Services(root,runtime,data) as services:
        command=[*runtime,'-u',str(Path(root)/'app.py'),'--host','0.0.0.0','--port','8765','--open',*args]
        services.start('web',command,port,probe_host='127.0.0.1' if host=='0.0.0.0' else host);services.start_worker()
        return services.wait()
