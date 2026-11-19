"""Private, content-addressed files. Only authenticated application routes serve them."""
import hashlib
import os
from pathlib import Path
import re
import tempfile

PREFIX=b'RADAR-BLOB-v1:'


class BlobStore:
    def __init__(self,root,namespace='main'):
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}',namespace):raise ValueError('无效文件空间')
        self.root=Path(root).resolve();self.namespace=namespace
        self.bucket=os.environ.get('RADAR_S3_BUCKET','')
        self.s3=None
        if self.bucket:
            import boto3
            self.s3=boto3.client('s3',endpoint_url=os.environ.get('RADAR_S3_ENDPOINT') or None,
                                region_name=os.environ.get('AWS_DEFAULT_REGION','us-east-1'))

    def put(self,raw):
        if not isinstance(raw,bytes):return raw
        digest=hashlib.sha256(raw).hexdigest();key=self.namespace+'/'+digest[:2]+'/'+digest
        if self.s3:
            # Buckets must stay private. No public URL is ever stored or returned.
            self.s3.put_object(Bucket=self.bucket,Key=key,Body=raw,ContentType='application/octet-stream')
        else:
            target=self.root/key
            if not target.exists():
                target.parent.mkdir(parents=True,exist_ok=True)
                fd,name=tempfile.mkstemp(dir=target.parent,prefix='.upload-')
                try:
                    with os.fdopen(fd,'wb') as output:output.write(raw)
                    os.replace(name,target)
                finally:
                    if os.path.exists(name):os.unlink(name)
        return PREFIX+key.encode('ascii')

    def get(self,value):
        if not isinstance(value,bytes) or not value.startswith(PREFIX):return value
        key=value[len(PREFIX):].decode('ascii')
        if not re.fullmatch(re.escape(self.namespace)+r'/[a-f0-9]{2}/[a-f0-9]{64}',key):raise ValueError('文件引用不属于当前工作区')
        local=self.root/key
        if local.is_file():raw=local.read_bytes()
        elif self.s3:
            response=self.s3.get_object(Bucket=self.bucket,Key=key)
            try:raw=response['Body'].read(45*1024*1024)
            finally:response['Body'].close()
        else:raise ValueError('文件不存在，请从备份恢复')
        if hashlib.sha256(raw).hexdigest()!=key.rsplit('/',1)[1]:raise ValueError('文件校验失败，请从备份恢复')
        return raw


class BlobConnection:
    def __init__(self,connection,store):self.connection,self.store=connection,store
    def execute(self,sql,args=()):return self.connection.execute(sql,tuple(self.store.put(v) if isinstance(v,bytes) and not v.startswith(PREFIX) else v for v in args))
    def executescript(self,sql):return self.connection.executescript(sql)
    def __getattr__(self,name):return getattr(self.connection,name)
