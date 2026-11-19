"""MySQL 8.4 backend for the existing repository interface.

Each workspace receives a separate schema. Schema names come exclusively from
the server's workspace registry, never from a request parameter. SQLite remains
available for desktop use and as the read-only source of a verified migration.
"""
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
import json
import hashlib
import re
import sqlite3
import tempfile
import threading
from urllib.parse import urlsplit, unquote

from .database import Database


def identifier(value):
    if not re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_]{0,63}', value):
        raise ValueError('数据库名称格式不正确')
    return '`'+value+'`'


@lru_cache(maxsize=1)
def schema_snapshot():
    # The SQLite migrations remain the source of truth for the legacy modules.
    from .worker import Worker
    from .web import Application
    with tempfile.TemporaryDirectory(prefix='radar-schema-') as directory:
        folder=Path(directory); db=Database(folder/'schema.db')
        Application(db,Worker(db,folder),Path(__file__).resolve().parents[1],folder)
        with db.connect() as connection:
            tables={}
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"):
                name=row[0]
                columns=[dict(item) for item in connection.execute('PRAGMA table_info('+name+')')]
                indexes=[]
                for index in connection.execute('PRAGMA index_list('+name+')'):
                    fields=[r[2] for r in connection.execute('PRAGMA index_info('+index[1]+')')]
                    source=connection.execute('SELECT sql FROM sqlite_master WHERE name=?',(index[1],)).fetchone()
                    nocase=[r[2] for r in connection.execute('PRAGMA index_xinfo('+index[1]+')') if r[4]=='NOCASE' and r[2]]
                    indexes.append({'name':index[1], 'unique':bool(index[2]),'origin':index[3],'nocase':nocase,
                                    'fields':fields,'sql':source[0] if source else ''})
                tables[name]={'columns':columns,'indexes':indexes,
                             'foreign_keys':[dict(r) for r in connection.execute('PRAGMA foreign_key_list('+name+')')]}
            return tables


class Row(dict):
    def __getitem__(self,key):
        return list(self.values())[key] if isinstance(key,int) else super().__getitem__(key)


class Result:
    def __init__(self,rows=(),rowcount=0,lastrowid=None):
        self.items=[Row(r) for r in rows]; self.rowcount=rowcount; self.lastrowid=lastrowid
    def fetchone(self): return self.items.pop(0) if self.items else None
    def fetchall(self): result=self.items;self.items=[];return result
    def __iter__(self): return iter(self.items)


class Connection:
    def __init__(self,db,raw): self.db,self.raw=db,raw
    def execute(self,sql,args=()):
        original=sql.strip()
        if original.upper().startswith(('CREATE TABLE','CREATE INDEX','CREATE UNIQUE INDEX','ALTER TABLE')):
            # All application tables and additive fields are initialized centrally.
            return Result()
        if original.upper().startswith('PRAGMA TABLE_INFO'):
            table=re.search(r'\((\w+)\)',original).group(1)
            return Result(self.db.columns(table))
        if original.upper().startswith(('PRAGMA','BEGIN IMMEDIATE','VACUUM')): return Result()
        if original.upper().startswith('SELECT SEQ FROM SQLITE_SEQUENCE'): return Result()
        compiled=self.db.compile(sql)
        try:
            with self.raw.cursor() as cursor:
                cursor.execute(compiled,args or None)
                rows=cursor.fetchall() if cursor.description else []
                return Result(({k:v for k,v in row.items() if not k.startswith('_radar_')} for row in rows),cursor.rowcount,cursor.lastrowid)
        except self.db.driver.IntegrityError as error:
            # Existing modules already translate SQLite integrity errors to 409s.
            raise sqlite3.IntegrityError(str(error.args[0])) from None
    def executescript(self,script):
        # CREATE scripts are handled by migrate; never accept dynamic DDL here.
        for statement in script.split(';'):
            if statement.strip(): self.execute(statement)
    def commit(self): self.raw.commit()
    def rollback(self): self.raw.rollback()


class MySQLDatabase(Database):
    dialect='mysql'
    def __init__(self,url,path,schema=None,initialize=True):
        import pymysql
        self.driver=pymysql; self.path=Path(path).resolve();self.readonly=False
        parsed=urlsplit(url)
        if parsed.scheme not in ('mysql','mysql+pymysql') or not parsed.hostname:
            raise ValueError('请配置有效的 MySQL 连接地址')
        self.schema=schema or parsed.path.lstrip('/')
        identifier(self.schema)
        self.url=url
        self.config=dict(host=parsed.hostname,port=parsed.port or 3306,user=unquote(parsed.username or ''),
                         password=unquote(parsed.password or ''),charset='utf8mb4',
                         cursorclass=pymysql.cursors.DictCursor,connect_timeout=10,read_timeout=30,write_timeout=30)
        self.path.parent.mkdir(parents=True,exist_ok=True)
        self._ddl_lock=threading.RLock()
        if initialize:self.migrate()

    def raw_connection(self,select=True):
        return self.driver.connect(**self.config,**({'database':self.schema} if select else {}))

    @contextmanager
    def connect(self):
        raw=self.raw_connection()
        try:
            connection=Connection(self,raw)
            if getattr(self,'blob_store',None):
                from .blob_store import BlobConnection
                connection=BlobConnection(connection,self.blob_store)
            yield connection;raw.commit()
        except BaseException:raw.rollback();raise
        finally:raw.close()

    def columns(self,table):
        result=schema_snapshot().get(table)
        if result:return result['columns']
        with self.raw_connection() as raw:
            with raw.cursor() as cursor:
                cursor.execute('SHOW COLUMNS FROM '+identifier(table))
                return [{'name':r['Field'],'type':r['Type'],'notnull':r['Null']=='NO','dflt_value':r['Default'],'pk':r['Key']=='PRI'} for r in cursor.fetchall() if not r['Field'].startswith('_radar_')]

    @lru_cache(maxsize=512)
    def compile(self,sql):
        import sqlglot
        from sqlglot import exp
        sql=re.sub(r'\browid\b','_radar_rowid',sql,flags=re.I)
        # A no-column INSERT must not include the MySQL-only row ordering field.
        match=re.match(r'(\s*INSERT(?: OR (?:IGNORE|REPLACE))?\s+INTO\s+)(\w+)(\s+VALUES\s*\()',sql,re.I)
        if match:
            fields=','.join(identifier(c['name']) for c in self.columns(match[2]))
            sql=sql[:match.end(2)]+'('+fields+')'+sql[match.end(2):]
        replace=sql.lstrip().upper().startswith('INSERT OR REPLACE')
        ignore=sql.lstrip().upper().startswith('INSERT OR IGNORE')
        if replace:sql=re.sub(r'INSERT OR REPLACE','INSERT',sql,count=1,flags=re.I)
        if ignore:sql=re.sub(r'INSERT OR IGNORE','INSERT',sql,count=1,flags=re.I)
        conflict=re.split(r'\s+ON CONFLICT\s*\([^)]*\)\s+DO UPDATE SET\s+',sql,maxsplit=1,flags=re.I)
        sql=conflict[0]
        tree=sqlglot.parse_one(sql,read='sqlite')
        # SQLite returns scalar strings for json_extract; MySQL JSON_EXTRACT
        # returns a JSON value including quotes, so explicitly unquote it.
        for node in list(tree.find_all(exp.JSONExtract)):
            node.replace(exp.JSONExtractScalar(this=node.this,expression=node.expression))
        output=tree.sql(dialect='mysql',identify=True)
        if ignore:output=re.sub(r'^INSERT\b','INSERT IGNORE',output,count=1,flags=re.I)
        output=output.replace('COLLATE NOCASE','COLLATE utf8mb4_unicode_ci')
        if len(conflict)>1:
            assignments=re.sub(r'excluded\.(\w+)',r'VALUES(\1)',conflict[1],flags=re.I)
            # Parse the assignment list separately so identifiers such as key
            # are quoted without changing string values or bind positions.
            update=sqlglot.parse_one('UPDATE placeholder SET '+assignments,read='mysql')
            output+=' ON DUPLICATE KEY UPDATE '+','.join(node.sql(dialect='mysql',identify=True) for node in update.expressions)
        if replace:
            table=tree.this.this if isinstance(tree.this,exp.Schema) else tree.this
            name=table.name
            cols=[c['name'] for c in self.columns(name)]
            specified=[c.name for c in tree.this.expressions] if isinstance(tree.this,exp.Schema) else cols
            output+=' ON DUPLICATE KEY UPDATE '+','.join(identifier(c)+'=VALUES('+identifier(c)+')' for c in specified)
        # sqlglot emits SQLite upserts as MySQL's ON DUPLICATE KEY syntax.
        if '?' in output:output=output.replace('%','%%').replace('?','%s')
        return output

    def migrate(self):
        with self._ddl_lock:
            raw=self.raw_connection(False)
            try:
                with raw.cursor() as cursor:
                    cursor.execute('CREATE DATABASE IF NOT EXISTS '+identifier(self.schema)+' CHARACTER SET utf8mb4 COLLATE utf8mb4_bin')
                    cursor.execute('USE '+identifier(self.schema))
                    lock_name='radar-schema-'+hashlib.sha256(self.schema.encode()).hexdigest()[:40]
                    cursor.execute("SELECT GET_LOCK(%s,60)",(lock_name,))
                    if list(cursor.fetchone().values())[0]!=1:raise RuntimeError('数据库升级锁等待超时')
                    try:self._migrate_tables(cursor)
                    finally:cursor.execute('SELECT RELEASE_LOCK(%s)',(lock_name,))
                raw.commit()
            finally:raw.close()

    def _migrate_tables(self,cursor):
        snapshot=schema_snapshot()
        for table,definition in snapshot.items():
            fields=definition['columns']; primary=sorted((r for r in fields if r['pk']),key=lambda r:r['pk'])
            indexed={f for index in definition['indexes'] for f in index['fields']}|{r['name'] for r in primary}
            indexed|={r['from'] for r in definition['foreign_keys']}
            nocase={f for index in definition['indexes'] for f in index['nocase']}
            for other in snapshot.values():indexed|={r['to'] for r in other['foreign_keys'] if r['table']==table}
            auto=len(primary)==1 and primary[0]['type'].upper()=='INTEGER'
            declarations=[]
            for col in fields:
                name=col['name'];typ=col['type'].upper()
                kind='BIGINT' if 'INT' in typ else 'DOUBLE' if typ in ('REAL','FLOAT') else 'LONGBLOB' if 'BLOB' in typ else 'VARCHAR(191)' if name in indexed else 'LONGTEXT'
                if kind.startswith('VARCHAR') and name in ('kind','label'):kind='VARCHAR('+('32' if name=='kind' else '100')+')'
                default=col['dflt_value']
                declaration=identifier(name)+' '+kind
                if name in nocase and kind.startswith('VARCHAR'):declaration+=' COLLATE utf8mb4_unicode_ci'
                if auto and col['pk']:declaration+=' NOT NULL AUTO_INCREMENT'
                elif col['notnull'] or col['pk']:declaration+=' NOT NULL'
                if default is not None:declaration+=' DEFAULT ('+str(default)+')'
                declarations.append((name,declaration))
            if not auto:declarations.append(('_radar_rowid','`_radar_rowid` BIGINT NOT NULL AUTO_INCREMENT UNIQUE'))
            constraints=['PRIMARY KEY ('+','.join(identifier(r['name']) for r in primary)+')'] if primary else []
            for index in definition['indexes']:
                if index['origin']=='u':
                    constraints.append('UNIQUE ('+','.join(identifier(f) for f in index['fields'])+')')
            cursor.execute('CREATE TABLE IF NOT EXISTS '+identifier(table)+' ('+','.join(d for _,d in declarations)+(','+','.join(constraints) if constraints else '')+') ENGINE=InnoDB')
            cursor.execute('SHOW COLUMNS FROM '+identifier(table));present={r['Field'] for r in cursor.fetchall()}
            for name,ddl in declarations:
                if name not in present:cursor.execute('ALTER TABLE '+identifier(table)+' ADD COLUMN '+ddl)
        for table,definition in snapshot.items():
            cursor.execute('SHOW INDEX FROM '+identifier(table));present={r['Key_name'] for r in cursor.fetchall()}
            for index in definition['indexes']:
                if index['origin']!='c' or index['name'] in present:continue
                name=index['name'];where=re.split(r'\bWHERE\b',index['sql'] or '',flags=re.I)
                nullable_unique=len(index['fields'])==1 and len(where)>1 and re.fullmatch(re.escape(index['fields'][0])+r'\s+IS\s+NOT\s+NULL',where[1].strip().rstrip(';'),re.I)
                if index['unique'] and len(where)>1 and not nullable_unique:
                    # MySQL has no filtered indexes. A nullable generated digest
                    # provides the same uniqueness only for matching rows.
                    column='_radar_u_'+name[:40]
                    values=','.join("COALESCE("+('LOWER(' if f in index['nocase'] else '')+'CAST('+identifier(f)+" AS CHAR)"+(')' if f in index['nocase'] else '')+",'')" for f in index['fields'])
                    predicate=where[1].strip().rstrip(';')
                    cursor.execute('SHOW COLUMNS FROM '+identifier(table));existing={r['Field'] for r in cursor.fetchall()}
                    if column not in existing:
                        cursor.execute('ALTER TABLE '+identifier(table)+' ADD COLUMN '+identifier(column)+' CHAR(64) GENERATED ALWAYS AS (CASE WHEN '+predicate+' THEN SHA2(CONCAT_WS(CHAR(31),'+values+'),256) ELSE NULL END) STORED')
                    columns=identifier(column)
                else:columns=','.join(identifier(f) for f in index['fields'])
                cursor.execute('CREATE '+('UNIQUE ' if index['unique'] else '')+'INDEX '+identifier(name)+' ON '+identifier(table)+' ('+columns+')')
        # FK definitions are added after every table exists. Matching VARCHAR
        # widths and binary collations keep identifiers exact across all schemas.
        for table,definition in snapshot.items():
            cursor.execute('SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=%s AND TABLE_NAME=%s AND CONSTRAINT_TYPE=%s',(self.schema,table,'FOREIGN KEY'))
            present={r['CONSTRAINT_NAME'] for r in cursor.fetchall()}
            for fk in definition['foreign_keys']:
                name='fk_'+table+'_'+str(fk['id'])
                if name in present:continue
                try:cursor.execute('ALTER TABLE '+identifier(table)+' ADD CONSTRAINT '+identifier(name)+' FOREIGN KEY ('+identifier(fk['from'])+') REFERENCES '+identifier(fk['table'])+' ('+identifier(fk['to'])+') ON DELETE '+fk['on_delete'])
                except Exception as error:raise RuntimeError('外键升级失败：'+table+'.'+fk['from']+' → '+fk['table']+'.'+str(fk['to'])) from error
        for k,v in __import__('radar.database',fromlist=['DEFAULTS']).DEFAULTS.items():
            cursor.execute('INSERT IGNORE INTO settings (`key`,value) VALUES (%s,%s)',(k,json.dumps(v)))

    def usage(self):
        with self.raw_connection() as raw:
            with raw.cursor() as c:
                c.execute('SELECT COALESCE(SUM(data_length+index_length),0) n FROM information_schema.tables WHERE table_schema=%s',(self.schema,));size=int(c.fetchone()['n'])
        return {'bytes':size,'snapshots':self.rows('SELECT COUNT(*) n FROM snapshots')[0]['n']}


def open_database(path,url=None,schema=None):
    import os
    configured=url if url is not None else os.environ.get('RADAR_DATABASE_URL','')
    return MySQLDatabase(configured,path,schema) if configured else Database(path)
