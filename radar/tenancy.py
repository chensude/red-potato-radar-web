"""Invite-only accounts and independently scoped workspaces.

All business routes execute against the selected workspace's database and private
file directory, including binary assets, reports, exports and background jobs.
Only central routes can manage identities or select someone else's workspace.
"""
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
import io
import json
import os
import re
import secrets
import threading
from collections import OrderedDict

from . import security,research
from .database import Database
from .mysql_database import MySQLDatabase
from .blob_store import BlobStore
from .timeutil import stamp,now
from .web import Application,HTTPError
from .worker import Worker


def safe_user(user):return {k:user[k] for k in ('id','username','role','csrf') if k in user}


class ScopedApplication(Application):
    def auth(self,env,write=False):
        actual=env.get('radar.user')
        if not actual:raise HTTPError(401,'请先登录')
        if write:
            if actual['role']=='viewer':raise HTTPError(403,'当前账号为只读成员')
            import hmac
            if not hmac.compare_digest(env.get('HTTP_X_CSRF_TOKEN',''),actual['csrf']):raise HTTPError(403,'页面验证失效，请刷新')
        # Existing modules use admin to mean "can edit this workspace". The
        # platform role never changes; central routes always check the real role.
        return {**actual,'system_role':actual['role'],'role':'viewer' if actual['role']=='viewer' else 'admin'},''


class WorkspaceRuntime:
    def __init__(self,root_app):
        self.root=root_app;self.db=root_app.db;self.guard=threading.RLock();self.apps=OrderedDict()
        self.stopping=threading.Event()
        self.db.external_tasks=True

    def workspace(self,user):
        with self.guard:
            rows=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(user['id'],))
            if rows:return rows[0]
            wid=secrets.token_hex(12)
            # The first administrator retains the existing database and files.
            legacy=not self.db.rows('SELECT id FROM workspaces LIMIT 1') and user['role']=='admin'
            if legacy:wid='main'
            try:self.db.execute('INSERT INTO workspaces(id,owner_id,name,created_at) VALUES(?,?,?,?)',(wid,user['id'],user['username'],stamp()))
            except Exception:
                rows=self.db.rows('SELECT * FROM workspaces WHERE owner_id=?',(user['id'],))
                if not rows:raise
                return rows[0]
            return self.db.rows('SELECT * FROM workspaces WHERE id=?',(wid,))[0]

    def policy(self,uid):
        rows=self.db.rows('SELECT * FROM member_policies WHERE user_id=?',(uid,))
        # Keep legacy quota columns in storage for safe upgrades, but roles only
        # control application access. Members bring and pay for their own keys.
        return {'user_id':uid,'disabled':rows[0]['disabled'] if rows else 0}

    def get(self,workspace):
        wid=workspace['id']
        if not re.fullmatch(r'(?:main|[a-f0-9]{24})',wid):raise ValueError('工作区不存在')
        with self.guard:
            if wid in self.apps:self.apps.move_to_end(wid);return self.apps[wid]
            owner=self.db.rows('SELECT * FROM users WHERE id=?',(workspace['owner_id'],))
            if not owner:raise HTTPError(404,'工作区不存在')
            folder=self.root.data_dir if wid=='main' else self.root.data_dir/'workspaces'/wid
            folder.mkdir(parents=True,exist_ok=True)
            if wid=='main':db=self.db
            elif isinstance(self.db,MySQLDatabase):db=MySQLDatabase(self.db.url,folder/'monitor.db',schema=self.db.schema+'_w_'+wid)
            else:db=Database(folder/'monitor.db')
            db.external_tasks=True;db.workspace_id=wid
            db.blob_store=BlobStore(self.root.data_dir/'files',wid)
            if wid!='main':
                # Only needed for legacy foreign keys such as image uploaded_by.
                db.execute('INSERT OR IGNORE INTO users(id,username,password_hash,role,created_at) VALUES(?,?,?,?,?)',tuple(owner[0][k] for k in ('id','username','password_hash','role','created_at')))
            worker=Worker(db,folder)
            app=ScopedApplication(db,worker,self.root.root,folder,self.root.secure_cookie,self.root.public_origin)
            app.production.editable_models_dir=self.root.data_dir/'editable-models'
            app.workspace=workspace;app.runtime=self
            from .task_queue import wire_workspace
            wire_workspace(app,self,workspace)
            from .research_covers import ResearchCovers
            app.research_covers=ResearchCovers(app)
            worker.opportunities.cover_service=app.research_covers
            # Members never inherit server environment secrets accidentally.
            def key():
                local=folder/'secrets'/'apimart.key'
                value=local.read_text(encoding='utf-8').strip() if local.exists() else ''
                if value:return value
                if wid=='main':return os.environ.get('APIMART_API_KEY','').strip()
                return ''
            app.studio.key=key;worker.notes.research.key=key
            if wid!='main':
                worker.notes.key=lambda:(folder/'secrets'/'tikhub.key').read_text(encoding='utf-8').strip() if (folder/'secrets'/'tikhub.key').exists() else ''
            factory=lambda *args,**kwargs:MeteredAI(self,workspace,*args,**kwargs)
            app.studio.client_factory=factory;app.production.client_factory=factory;app.studio_images.client_factory=factory
            worker.notes.research.client_factory=factory;worker.opportunities.ai_factory=factory
            self.apps[wid]=app
            self.sync_schedule(app)
            while len(self.apps)>32:self.apps.popitem(last=False)
            return app

    def sync_schedule(self,app):
        cfg=app.db.settings()
        enabled=bool(cfg.get('monitoring') or cfg.get('xhs_tracking',{}).get('enabled'))
        self.db.execute('INSERT OR REPLACE INTO service_schedules VALUES(?,?,?)',(app.workspace['id'],int(enabled),stamp()))

    def refresh_active(self,app):
        db=app.db
        tasks=self.db.rows("SELECT target FROM service_tasks WHERE workspace_id=? AND kind='monitor' AND status IN ('queued','running') ORDER BY created_at LIMIT 1",(app.workspace['id'],))
        app.worker.active=app.worker.jobs.get(tasks[0]['target']) if tasks else None
        rows=db.rows("SELECT id FROM xhs_runs WHERE mode<>'opportunity' AND status IN ('queued','running','analyzing') ORDER BY created_at LIMIT 1")
        app.worker.notes.active=rows[0]['id'] if rows else None
        rows=db.rows("SELECT id FROM discovery_jobs WHERE status IN ('queued','running') ORDER BY created_at LIMIT 1")
        app.worker.discovery.active=rows[0]['id'] if rows else None

    def charge(self,workspace,kind):
        """Audit own-key requests, without imposing a platform daily allowance."""
        uid=workspace['owner_id']
        self.db.execute('INSERT OR IGNORE INTO member_policies(user_id,updated_at) VALUES(?,?)',(uid,stamp()))
        day=stamp()[:10]
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            suffix=' FOR UPDATE' if isinstance(self.db,MySQLDatabase) else ''
            current=c.execute('SELECT * FROM member_policies WHERE user_id=?'+suffix,(uid,)).fetchone()
            if current['disabled']:raise ValueError('账号已停用')
            c.execute('INSERT INTO service_usage(id,user_id,workspace_id,kind,source,day,created_at) VALUES(?,?,?,?,?,?,?)',(secrets.token_hex(12),uid,workspace['id'],kind,'own',day,stamp()))


class MeteredAI(research.APIMart):
    def __init__(self,runtime,workspace,*args,**kwargs):self.runtime,self.workspace=runtime,workspace;super().__init__(*args,**kwargs)
    def request(self,path,body=None):
        from .service_state import stop_requested
        if self.runtime.stopping.is_set() or stop_requested():
            stopped=research.nt.TrackingError('服务正在停止，已提交任务保留，请重新启动后继续')
            stopped.http_status=499;stopped.definite_no_submission=True
            raise stopped
        if body is not None and path in ('/images/generations','/responses','/chat/completions'):
            try:self.runtime.charge(self.workspace,'image' if path=='/images/generations' else 'text')
            except ValueError as error:
                rejected=research.nt.TrackingError(str(error));rejected.http_status=403;rejected.definite_no_submission=True
                raise rejected from None
        return super().request(path,body)


class MultiUserApplication(Application):
    def __init__(self,app):
        self.__dict__.update(app.__dict__)
        self.control=app;self.runtime=WorkspaceRuntime(app)
        for user in self.db.rows("SELECT id,username,role FROM users ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END,id"):
            self.runtime.workspace(user)

    def actual_user(self,env,write=False):
        user,token=self.control.auth(env,write=False)
        if self.runtime.policy(user['id'])['disabled']:raise HTTPError(401,'账号已停用，请联系管理员')
        if write:
            import hmac
            if not hmac.compare_digest(env.get('HTTP_X_CSRF_TOKEN',''),user['csrf']):raise HTTPError(403,'页面验证失效，请刷新')
        return user,token

    def selected(self,user,token):
        own=self.runtime.workspace(user)
        sessions=self.db.rows('SELECT workspace_id FROM sessions WHERE token_hash=?',(security.digest(token),))
        wid=sessions[0].get('workspace_id') if sessions else None
        if wid and wid!=own['id']:
            if user['role']!='admin':return own
            found=self.db.rows('SELECT * FROM workspaces WHERE id=?',(wid,))
            if found:return found[0]
        return own

    def route(self,env):
        path=env.get('PATH_INFO','/');method=env['REQUEST_METHOD']
        if method not in ('GET','POST'):raise HTTPError(405,'请求方法不支持')
        if path=='/api/bootstrap':
            status,value,headers=self.control.route(env)
            return status,{**value,'invite_registration':True},headers
        if path=='/api/register':return self.register(env)
        if path=='/api/login':
            # Existing constant-work password verification stays unchanged.
            status,value,headers=self.control.route(env)
            rows=self.db.rows('SELECT id FROM users WHERE username=?',(value['username'],))
            if self.runtime.policy(rows[0]['id'])['disabled']:
                self.db.execute('DELETE FROM sessions WHERE user_id=?',(rows[0]['id'],));raise HTTPError(401,'账号已停用')
            return status,value,headers
        if not path.startswith('/api/') or path in ('/api/setup','/api/logout','/api/password'):
            return self.control.route(env)
        if path.startswith('/api/publish/'):
            from urllib.parse import parse_qs
            from http.cookies import SimpleCookie
            query=parse_qs(env.get('QUERY_STRING',''));jar=SimpleCookie();jar.load(env.get('HTTP_COOKIE',''))
            wid=query.get('workspace',[''])[0] or (jar['radar_phone_workspace'].value if 'radar_phone_workspace' in jar else '')
            if wid:
                found=self.db.rows('SELECT * FROM workspaces WHERE id=?',(wid,))
                if not found or self.runtime.policy(found[0]['owner_id'])['disabled']:raise HTTPError(404,'发布空间不存在')
                result=self.runtime.get(found[0]).route(env)
                if query.get('workspace'):return result[0],result[1],[*result[2],('Set-Cookie','radar_phone_workspace='+wid+'; Path=/api/publish/; HttpOnly; SameSite=Strict'+('; Secure' if self.secure_cookie else ''))]
                return result
            return self.control.route(env)
        user,token=self.actual_user(env,method=='POST')
        workspace=self.selected(user,token)
        if path=='/api/me':
            return 200,{**safe_user(user),'can_edit':user['role']!='viewer','workspace':workspace,'own_workspace_id':self.runtime.workspace(user)['id']},[]
        if path.startswith('/api/admin/') or path in ('/api/users','/api/users-create','/api/users-delete','/api/workspaces/select'):
            return self.admin_route(env,user,token)
        if path=='/api/workspace/usage':
            uid=workspace['owner_id'];day=stamp()[:10]
            return 200,{'policy':self.runtime.policy(uid),'usage':self.db.rows('SELECT kind,source,COUNT(*) count FROM service_usage WHERE user_id=? AND day=? GROUP BY kind,source',(uid,day))},[]
        app=self.runtime.get(workspace)
        env['radar.user']=user
        if method=='GET' and path.startswith('/api/production/assets/'):
            return app.route(env)
        self.runtime.refresh_active(app)
        if path=='/api/opportunities/cover':
            from urllib.parse import parse_qs
            oid=parse_qs(env.get('QUERY_STRING','')).get('id',[''])[0]
            rows=app.db.rows("SELECT data FROM research_covers WHERE opportunity_id=? AND data IS NOT NULL",(oid,))
            if not rows:raise HTTPError(404,'封面暂未生成')
            return 200,rows[0]['data'],[('Content-Type','image/webp'),('Cache-Control','private, max-age=0, must-revalidate')]
        if path=='/api/opportunities/cover-generate' and method=='POST':
            if user['role']=='viewer':raise HTTPError(403,'只读成员不能生成封面')
            return 200,app.research_covers.start(self.control.json_body(env)),[]
        status,payload,headers=app.route(env)
        if method=='POST':self.runtime.sync_schedule(app)
        return status,payload,[(k,v) for k,v in headers if k.lower()!='cache-control']+[('Cache-Control','no-store'),('Vary','Cookie')]

    def register(self,env):
        import hmac
        self.control.rate_limit(env)
        body=self.control.json_body(env)
        origin=env.get('HTTP_ORIGIN')
        if origin and origin not in (self.public_origin,env.get('wsgi.url_scheme','http')+'://'+env.get('HTTP_HOST','')):raise HTTPError(403,'拒绝跨站请求')
        name=self.username(body.get('username'));hashed=security.password_hash(body.get('password'))
        invite=body.get('invite','')
        if not isinstance(invite,str) or not 20<=len(invite)<=200:raise ValueError('请填写有效邀请码')
        with self.db.connect() as c:
            c.execute('BEGIN IMMEDIATE')
            row=c.execute('SELECT * FROM invitations WHERE token_hash=?',(security.digest(invite),)).fetchone()
            if not row or row['revoked'] or row['used_by'] or row['expires_at']<=stamp():raise ValueError('邀请码已失效或已使用')
            if c.execute('SELECT id FROM users WHERE username=?',(name,)).fetchone():raise ValueError('用户名已存在')
            created=c.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,'member',?)",(name,hashed,stamp()))
            uid=created.lastrowid
            if c.execute('UPDATE invitations SET used_by=? WHERE id=? AND token_hash=? AND used_by IS NULL AND revoked=0 AND expires_at>?',(uid,row['id'],security.digest(invite),stamp())).rowcount!=1:raise ValueError('邀请码已失效或已使用')
        self.runtime.workspace({'id':uid,'username':name,'role':'member'})
        return 201,{'message':'注册成功，请登录'},[]

    def admin_route(self,env,user,token):
        if user['role']!='admin':raise HTTPError(403,'仅管理员可管理成员')
        path=env['PATH_INFO'];method=env['REQUEST_METHOD']
        if method=='GET':
            if path in ('/api/users','/api/admin/members'):
                users=self.db.rows('SELECT id,username,role,created_at FROM users ORDER BY id')
                policies={p['user_id']:{'disabled':p['disabled']} for p in self.db.rows('SELECT * FROM member_policies')}
                workspaces={w['owner_id']:w for w in self.db.rows('SELECT * FROM workspaces')}
                return 200,{'users':[{**u,**policies.get(u['id'],{'disabled':0}),'workspace':workspaces.get(u['id']) or self.runtime.workspace(u)} for u in users]},[]
            if path=='/api/admin/invitations':
                return 200,{'invitations':self.db.rows("""SELECT i.id,i.created_at,i.expires_at,i.used_by,i.revoked,
                    creator.username creator_name,member.username used_by_name,
                    CASE WHEN i.token_ciphertext='' THEN 0 ELSE 1 END can_copy
                    FROM invitations i LEFT JOIN users creator ON creator.id=i.created_by
                    LEFT JOIN users member ON member.id=i.used_by ORDER BY i.created_at DESC,i.id LIMIT 100""")},[]
            if path=='/api/admin/usage':return 200,{'usage':self.db.rows('SELECT u.username,s.user_id,s.day,s.kind,s.source,COUNT(*) count FROM service_usage s JOIN users u ON u.id=s.user_id GROUP BY u.username,s.user_id,s.day,s.kind,s.source ORDER BY s.day DESC LIMIT 1000')},[]
            raise HTTPError(404,'未找到接口')
        body=self.control.json_body(env)
        if path=='/api/admin/invitations/create':
            from .invitations import seal
            code=secrets.token_urlsafe(24);iid=secrets.token_hex(12)
            self.db.execute('INSERT INTO invitations(id,token_hash,created_by,created_at,expires_at,token_ciphertext) VALUES(?,?,?,?,?,?)',(iid,security.digest(code),user['id'],stamp(),stamp(now()+timedelta(days=7)),seal(self.data_dir,code)))
            return 201,{'id':iid,'code':code,'expires_at':stamp(now()+timedelta(days=7))},[]
        if path in ('/api/admin/invitations/link','/api/admin/invitations/reissue'):
            from .invitations import seal,unseal
            iid=body.get('id')
            if not isinstance(iid,str) or not re.fullmatch(r'[a-f0-9]{24}',iid):raise ValueError('邀请不存在')
            with self.db.connect() as c:
                c.execute('BEGIN IMMEDIATE')
                suffix=' FOR UPDATE' if isinstance(self.db,MySQLDatabase) else ''
                row=c.execute('SELECT * FROM invitations WHERE id=?'+suffix,(iid,)).fetchone()
                if not row:raise HTTPError(404,'邀请不存在')
                if row['used_by'] or row['revoked'] or row['expires_at']<=stamp():raise HTTPError(409,'邀请已失效或已使用')
                if path.endswith('/reissue'):
                    code=secrets.token_urlsafe(24)
                    c.execute('UPDATE invitations SET token_hash=?,token_ciphertext=? WHERE id=?',(security.digest(code),seal(self.data_dir,code),iid))
                else:
                    if not row['token_ciphertext']:raise ValueError('旧邀请无法找回原链接，请换新链接')
                    code=unseal(self.data_dir,row['token_ciphertext'])
                    if security.digest(code)!=row['token_hash']:raise ValueError('邀请链接校验失败，请换新链接')
            return 200,{'code':code},[]
        if path=='/api/admin/invitations/revoke':
            self.db.execute('UPDATE invitations SET revoked=1 WHERE id=? AND used_by IS NULL',(body.get('id'),));return 200,{'message':'邀请已撤销'},[]
        if path=='/api/workspaces/select':
            found=self.db.rows('SELECT * FROM workspaces WHERE id=?',(body.get('id'),))
            if not found:raise HTTPError(404,'工作区不存在')
            self.db.execute('UPDATE sessions SET workspace_id=? WHERE token_hash=?',(found[0]['id'],security.digest(token)))
            return 200,{'workspace':found[0]},[]
        uid=body.get('id')
        if path=='/api/users-create':
            role=body.get('role','member')
            if role not in ('member','viewer','admin'):raise ValueError('角色不正确')
            name=self.username(body.get('username'));encoded=security.password_hash(body.get('password'))
            with self.db.connect() as c:uid=c.execute('INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)',(name,encoded,role,stamp())).lastrowid
            self.runtime.workspace({'id':uid,'username':name,'role':role});return 201,{'message':'成员已创建'},[]
        if type(uid)!=int or not self.db.rows('SELECT id FROM users WHERE id=?',(uid,)):raise ValueError('成员不存在')
        if path in ('/api/users-delete','/api/admin/members/update'):
            if uid==user['id'] and (body.get('disabled') or body.get('role') not in (None,'admin') or path=='/api/users-delete'):raise ValueError('不能停用或降级自己的管理员账号')
            policy=self.runtime.policy(uid)
            for key in ('disabled',):
                if key in body:
                    if type(body[key]) is not bool:raise ValueError('成员设置格式不正确')
                    policy[key]=int(body[key])
            if path=='/api/users-delete':policy['disabled']=1
            self.db.execute('INSERT OR REPLACE INTO member_policies(user_id,disabled,updated_at) VALUES(?,?,?)',(uid,policy['disabled'],stamp()))
            role=body.get('role')
            if role is not None:
                if role not in ('member','viewer','admin'):raise ValueError('角色不正确')
                self.db.execute('UPDATE users SET role=? WHERE id=?',(role,uid))
            if policy['disabled'] or role:self.db.execute('DELETE FROM sessions WHERE user_id=?',(uid,))
            return 200,{'message':'成员设置已保存'},[]
        if path=='/api/admin/members/password':
            self.db.execute('UPDATE users SET password_hash=? WHERE id=?',(security.password_hash(body.get('password')),uid))
            self.db.execute('DELETE FROM sessions WHERE user_id=?',(uid,));return 200,{'message':'密码已重置，原登录已失效'},[]
        raise HTTPError(404,'未找到接口')
