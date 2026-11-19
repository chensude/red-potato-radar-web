"""Deployment, verified offline migration and portable backups. No paid API calls."""
import argparse
from contextlib import closing
from datetime import datetime,timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import sys
import tarfile
import tempfile

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))


def destination():
    from radar.mysql_database import open_database
    data=Path(os.environ.get('RADAR_DATA_DIR',ROOT/'data')).resolve();data.mkdir(parents=True,exist_ok=True)
    return data,open_database(data/'monitor.db')


def raw_rows(db,sql,args=()):
    with db.connect() as connection:return [dict(r) for r in connection.execute(sql,args)]


def quiesce_restored(data,db):
    """A backup is not permission to replay a possibly charged request."""
    from radar.tenancy import MultiUserApplication
    from radar.worker import Worker
    from radar.web import Application
    from radar.timeutil import stamp
    db.external_tasks=True
    app=MultiUserApplication(Application(db,Worker(db,data),ROOT,data))
    for workspace in db.rows('SELECT * FROM workspaces'):
        scoped=app.runtime.get(workspace);current=scoped.db
        current.execute("UPDATE course_jobs SET status=CASE WHEN json_extract(data,'$.submitting') IS NOT NULL THEN 'unknown' ELSE 'paused' END,message='数据已恢复，请核对原任务后手动继续' WHERE status IN ('queued','running')")
        current.execute("UPDATE studio_image_jobs SET status='unknown',message='数据已恢复，请核对服务商原任务' WHERE status='submitting'")
        current.execute("UPDATE research_covers SET status=CASE WHEN status='submitting' THEN 'unknown' ELSE 'paused' END,message='数据已恢复，请核对原任务后继续' WHERE status IN ('queued','running','submitting')")
        for table in ('opportunity_jobs','opportunity_research_jobs','discovery_jobs','xhs_runs'):
            current.execute("UPDATE "+table+" SET status='interrupted',message='数据已恢复，未自动重新调用接口' WHERE status IN ('queued','running','analyzing')")
        current.execute("UPDATE xhs_reports SET status='interrupted',message='数据已恢复，可继续分析已保存样本' WHERE status IN ('queued','running','analyzing')")
        current.execute('DELETE FROM publish_sessions')
    db.execute("UPDATE service_tasks SET status='interrupted',message='数据已恢复，未自动重提付费请求',updated_at=? WHERE status IN ('queued','running')",(stamp(),))
    db.execute('DELETE FROM sessions')


def verify_blob_files(data,db):
    from radar.blob_store import BlobStore,PREFIX
    for table in ('course_assets','studio_materials','studio_images','publish_images','research_covers'):
        with db.connect() as c:
            for row in c.execute('SELECT data FROM '+table+' WHERE data IS NOT NULL'):
                value=row['data']
                if value.startswith(PREFIX):
                    namespace=value[len(PREFIX):].decode('ascii').split('/')[0]
                    BlobStore(data/'files',namespace).get(value)


def init_env(args):
    target=Path(args.output).resolve()
    if target.exists():raise SystemExit('配置文件已存在，未覆盖；请保留原密码')
    content='\n'.join(['MYSQL_ROOT_PASSWORD='+secrets.token_hex(32),'MYSQL_PASSWORD='+secrets.token_hex(32),
                      'RADAR_BIND_IP=127.0.0.1','RADAR_PORT=8765','RADAR_PUBLIC_URL=',
                      'RADAR_TASK_CONCURRENCY=4','RADAR_DOMAIN=',''])
    fd=os.open(target,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    with os.fdopen(fd,'w',encoding='utf-8',newline='\n') as output:output.write(content)
    print('已创建配置：'+str(target)+'（密码不在终端显示）')


def migrate_sqlite(args):
    from radar.mysql_database import MySQLDatabase,schema_snapshot,identifier
    from radar.tenancy import MultiUserApplication
    from radar.worker import Worker
    from radar.web import Application
    source=Path(args.source).resolve()
    if not source.is_file():raise SystemExit('SQLite 源文件不存在')
    original=sqlite3.connect(source.as_uri()+'?mode=ro',uri=True)
    original.row_factory=sqlite3.Row
    if original.execute('PRAGMA integrity_check').fetchone()[0]!='ok':raise SystemExit('源数据库完整性检查失败')
    if original.execute('PRAGMA foreign_key_check').fetchone():raise SystemExit('源数据库存在失效关联，请先修复后迁移')
    existing={r[0] for r in original.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if 'workspaces' in existing and original.execute("SELECT id FROM workspaces WHERE id<>'main' LIMIT 1").fetchone():
        raise SystemExit('此迁移工具只迁移旧共享版 SQLite；已有多个个人工作区时请勿直接导入')
    counts={name:original.execute('SELECT COUNT(*) FROM "'+name+'"').fetchone()[0] for name in schema_snapshot() if name in existing}
    admins=list(original.execute("SELECT id,username FROM users WHERE role='admin' ORDER BY id"))
    if not admins:raise SystemExit('源数据库没有管理员，请先在 Windows 创建管理员')
    print(json.dumps({'source':str(source),'tables':counts,'legacy_owner':dict(admins[0]),'mode':'apply' if args.apply else 'dry-run'},ensure_ascii=False,indent=2))
    if not args.apply:return
    data,target=destination()
    if not isinstance(target,MySQLDatabase):raise SystemExit('迁移目标必须是 MySQL；未改动源文件')
    if target.rows('SELECT id FROM users LIMIT 1'):raise SystemExit('目标已有账号，拒绝重复导入；请使用新的空目标库')
    marker=data/'migration-running'
    if marker.exists():raise SystemExit('检测到未完成迁移，请先恢复空目标库，不自动重复导入')
    marker.write_text(str(source),encoding='utf-8')
    # The source connection is read-only. A consistent backup is retained in the
    # destination before import, including any committed WAL content.
    backup=data/'migration-source.db'
    with closing(sqlite3.connect(backup)) as copy:original.backup(copy);copy.commit()
    report={}
    raw=target.raw_connection()
    try:
        with raw.cursor() as cursor:
            cursor.execute('SET FOREIGN_KEY_CHECKS=0')
            for table in schema_snapshot():
                if table not in existing:continue
                columns=[r[1] for r in original.execute('PRAGMA table_info("'+table+'")')]
                supported={r['name'] for r in target.columns(table)};columns=[c for c in columns if c in supported]
                fields=','.join(identifier(c) for c in columns)
                sql='INSERT INTO '+identifier(table)+' ('+fields+') VALUES ('+','.join('%s' for _ in columns)+')'
                # Preserve SQLite insertion order for legacy rowid-based lists.
                rows=original.execute('SELECT '+','.join('"'+c+'"' for c in columns)+' FROM "'+table+'" ORDER BY rowid')
                while True:
                    batch=rows.fetchmany(200)
                    if not batch:break
                    if table=='settings':
                        cursor.executemany(sql+' ON DUPLICATE KEY UPDATE value=VALUES(value)',[tuple(r) for r in batch])
                    else:cursor.executemany(sql,[tuple(r) for r in batch])
                cursor.execute('SELECT COUNT(*) n FROM '+identifier(table));actual=cursor.fetchone()['n']
                if table!='settings' and actual!=counts[table]:raise RuntimeError('迁移行数不符：'+table)
                # Hash every imported row, including binary assets. This checks
                # content, not just row counts, before any file externalization.
                for row in original.execute('SELECT '+','.join('"'+c+'"' for c in columns)+' FROM "'+table+'"'):
                    key=[r['name'] for r in target.columns(table) if r['pk']]
                    values=dict(zip(columns,row));where=' AND '.join(identifier(k)+'=%s' for k in key)
                    if not key:continue
                    cursor.execute('SELECT '+fields+' FROM '+identifier(table)+' WHERE '+where,tuple(values[k] for k in key));copied=cursor.fetchone()
                    if not copied or any(copied[c]!=values[c] for c in columns):raise RuntimeError('迁移内容校验失败：'+table)
                report[table]={'source':counts[table],'target':actual,'verified':True}
            cursor.execute('SET FOREIGN_KEY_CHECKS=1')
        raw.commit()
    except BaseException:raw.rollback();raise
    finally:raw.close();original.close()
    secrets_dir=Path(args.source_data_dir).resolve()/'secrets' if args.source_data_dir else source.parent/'secrets'
    if secrets_dir.is_dir():shutil.copytree(secrets_dir,data/'secrets',dirs_exist_ok=True)
    source_data=Path(args.source_data_dir).resolve() if args.source_data_dir else source.parent
    if (source_data/'files').is_dir():shutil.copytree(source_data/'files',data/'files',dirs_exist_ok=True)
    verify_blob_files(data,target)
    target.external_tasks=True
    app=MultiUserApplication(Application(target,Worker(target,data),ROOT,data))
    # All legacy content belongs to the first administrator; other old shared
    # accounts receive empty personal workspaces instead of copies of this data.
    report['owner_workspace']=app.runtime.workspace({'id':admins[0]['id'],'username':admins[0]['username'],'role':'admin'})
    quiesce_restored(data,target)
    (data/'migration-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    marker.unlink();print('迁移成功，逐表内容与行数已核对，报告：/app/data/migration-report.json。原文件未修改。')


def externalize(args):
    from radar.tenancy import MultiUserApplication
    from radar.web import Application
    from radar.worker import Worker
    from radar.blob_store import PREFIX
    data,db=destination();db.external_tasks=True
    app=MultiUserApplication(Application(db,Worker(db,data),ROOT,data))
    total=0
    for ws in db.rows('SELECT * FROM workspaces'):
        scoped=app.runtime.get(ws);store=scoped.db.blob_store
        for table,key in [('course_assets','id'),('studio_materials','id'),('studio_images','id'),('publish_images','id'),('research_covers','opportunity_id')]:
            with scoped.db.connect() as c:
                for row in c.execute('SELECT '+key+',data FROM '+table+' WHERE data IS NOT NULL'):
                    if row['data'].startswith(PREFIX):continue
                    reference=store.put(row['data'])
                    if store.get(reference)!=row['data']:raise RuntimeError('文件外置校验失败')
                    c.execute('UPDATE '+table+' SET data=? WHERE '+key+'=?',(reference,row[key]));total+=1
    print('已验证并外置文件 '+str(total)+' 个；重复运行会跳过已外置文件。')


def backup(args):
    from radar.mysql_database import MySQLDatabase,schema_snapshot,identifier
    data,db=destination()
    if not isinstance(db,MySQLDatabase):raise SystemExit('此备份命令用于 MySQL 多人版')
    if db.rows("SELECT id FROM service_tasks WHERE status IN ('queued','running') LIMIT 1") and not args.allow_pending:raise SystemExit('仍有任务；请先停止接收新任务并等待完成，再备份')
    output=Path(args.output).resolve()
    if output.exists():raise SystemExit('备份文件已存在，未覆盖')
    output.parent.mkdir(parents=True,exist_ok=True)
    def encode(v):
        if isinstance(v,bytes):return {'__bytes__':__import__('base64').b64encode(v).decode()}
        return v
    with tempfile.TemporaryDirectory(prefix='radar-backup-') as directory:
        staging=Path(directory);catalog=[];checksums={};counts={}
        schemas=[db.schema]+[db.schema+'_w_'+w['id'] for w in db.rows("SELECT id FROM workspaces WHERE id<>'main'")]
        for schema in schemas:
            current=MySQLDatabase(db.url,data/'unused.db',schema=schema,initialize=False)
            with current.raw_connection() as raw:
                with raw.cursor() as cursor:
                    cursor.execute('START TRANSACTION WITH CONSISTENT SNAPSHOT')
                    cursor.execute('SHOW TABLES');tables=[next(iter(r.values())) for r in cursor.fetchall()]
                    with (staging/(schema+'.jsonl')).open('w',encoding='utf-8') as file:
                        for table in tables:
                            cursor.execute('SELECT * FROM '+identifier(table))
                            rows=cursor.fetchall();counts[schema+'.'+table]=len(rows)
                            for row in rows:file.write(json.dumps({'table':table,'row':{k:encode(v) for k,v in row.items() if not k.startswith('_radar_')}},ensure_ascii=False)+'\n')
            checksums[schema]=hashlib.sha256((staging/(schema+'.jsonl')).read_bytes()).hexdigest()
            catalog.append(schema)
        (staging/'manifest.json').write_text(json.dumps({'version':1,'schemas':catalog,'sha256':checksums,'counts':counts,'created_at':datetime.now(timezone.utc).isoformat()}),encoding='utf-8')
        with tarfile.open(output,'w:gz') as archive:
            archive.add(staging,arcname='database')
            for name in ('files','secrets','workspaces','migration-report.json'):
                if (data/name).exists():archive.add(data/name,arcname='data/'+name)
    os.chmod(output,0o600);print('备份完成：'+str(output)+'。另行保存 .env.multiuser 和私有对象存储备份。')


def restore(args):
    from radar.mysql_database import MySQLDatabase,identifier
    data,db=destination()
    if not isinstance(db,MySQLDatabase):raise SystemExit('恢复目标必须是MySQL')
    if db.rows('SELECT id FROM users LIMIT 1'):raise SystemExit('恢复目标已有账号，拒绝覆盖')
    marker=data/'restore-running'
    if marker.exists():raise SystemExit('检测到未完成恢复，请重新准备空目标库后再恢复')
    source=Path(args.source).resolve()
    with tempfile.TemporaryDirectory(prefix='radar-restore-') as directory:
        staging=Path(directory).resolve()
        with tarfile.open(source,'r:gz') as archive:
            for item in archive.getmembers():
                target=(staging/item.name).resolve()
                if not target.is_relative_to(staging) or item.issym() or item.islnk():raise ValueError('备份含不安全路径')
            archive.extractall(staging,filter='data')
        manifest=json.loads((staging/'database'/'manifest.json').read_text(encoding='utf-8'))
        if manifest['version']!=1:raise ValueError('不支持的备份版本')
        for schema in manifest['schemas']:
            identifier(schema)
            if hashlib.sha256((staging/'database'/(schema+'.jsonl')).read_bytes()).hexdigest()!=manifest.get('sha256',{}).get(schema):raise ValueError('备份内容校验失败，未导入')
        marker.write_text(str(source),encoding='utf-8')
        for old_schema in manifest['schemas']:
            identifier(old_schema)
            suffix=old_schema[len(manifest['schemas'][0]):]
            target=MySQLDatabase(db.url,data/'unused.db',schema=db.schema+suffix)
            with target.raw_connection() as raw:
                with raw.cursor() as cursor:
                    cursor.execute('SET FOREIGN_KEY_CHECKS=0')
                    for line in (staging/'database'/(old_schema+'.jsonl')).read_text(encoding='utf-8').splitlines():
                        item=json.loads(line);table=item['table'];identifier(table)
                        row={k:__import__('base64').b64decode(v['__bytes__']) if isinstance(v,dict) and '__bytes__' in v else v for k,v in item['row'].items()}
                        fields=list(row);sql='INSERT INTO '+identifier(table)+' ('+','.join(identifier(k) for k in fields)+') VALUES ('+','.join('%s' for _ in fields)+')'
                        if table=='settings':sql+=' ON DUPLICATE KEY UPDATE value=VALUES(value)'
                        cursor.execute(sql,tuple(row.values()))
                    cursor.execute('SET FOREIGN_KEY_CHECKS=1')
                    for name,expected in manifest.get('counts',{}).items():
                        prefix=old_schema+'.'
                        if not name.startswith(prefix):continue
                        table=name[len(prefix):];identifier(table)
                        cursor.execute('SELECT COUNT(*) n FROM '+identifier(table))
                        actual=cursor.fetchone()['n']
                        if actual!=expected and not (table=='settings' and actual>=expected):raise ValueError('恢复行数校验失败：'+table)
                raw.commit()
        if (staging/'data').exists():shutil.copytree(staging/'data',data,dirs_exist_ok=True)
    for workspace in db.rows('SELECT * FROM workspaces'):
        target=db if workspace['id']=='main' else MySQLDatabase(db.url,data/'unused.db',schema=db.schema+'_w_'+workspace['id'],initialize=False)
        verify_blob_files(data,target)
    quiesce_restored(data,db)
    marker.unlink()
    print('已恢复到空数据库，请启动服务并检查图片、商品、笔记和成员登录。')


def main():
    parser=argparse.ArgumentParser(description=__doc__);commands=parser.add_subparsers(dest='command',required=True)
    p=commands.add_parser('init-env');p.add_argument('--output',default='.env.multiuser');p.set_defaults(run=init_env)
    p=commands.add_parser('migrate-sqlite');p.add_argument('--source',required=True);p.add_argument('--source-data-dir');p.add_argument('--apply',action='store_true');p.set_defaults(run=migrate_sqlite)
    p=commands.add_parser('externalize-blobs');p.set_defaults(run=externalize)
    p=commands.add_parser('backup');p.add_argument('--output',required=True);p.add_argument('--allow-pending',action='store_true');p.set_defaults(run=backup)
    p=commands.add_parser('restore');p.add_argument('--source',required=True);p.set_defaults(run=restore)
    args=parser.parse_args();args.run(args)


if __name__=='__main__':main()
