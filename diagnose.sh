#!/usr/bin/env bash
# Read-only diagnostics for the deployed container; no requests to Xiaohongshu.
set -Eeuo pipefail
command -v docker >/dev/null || { echo '未找到Docker，请在部署程序的服务器上运行。'; exit 1; }
docker info >/dev/null 2>&1 || { echo '无法访问Docker，请使用 sudo bash diagnose.sh 或检查Docker状态。'; exit 1; }
mapfile -t containers < <(docker ps --filter label=com.docker.compose.project=red-potato-radar --filter label=com.docker.compose.service=radar --format '{{.ID}}')
if ((${#containers[@]} != 1)); then
  echo '未找到唯一运行中的红薯雷达容器，当前项目状态：'
  docker ps -a --filter label=com.docker.compose.project=red-potato-radar --format 'table {{.Names}}\t{{.Status}}'
  exit 1
fi
docker exec -i "${containers[0]}" python3 - <<'PY'
import importlib.metadata
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import sys

print('=== 红薯雷达服务器只读诊断 ===')
print('本命令不采集商品、不访问小红书、不修改业务数据，也不输出账号、Cookie或Webhook。')
print('Python:',sys.version.split()[0])
try: print('Playwright:',importlib.metadata.version('playwright'))
except importlib.metadata.PackageNotFoundError: print('Playwright: 未安装')
browser_root=Path(os.environ.get('PLAYWRIGHT_BROWSERS_PATH','/ms-playwright'))
browsers=list(browser_root.glob('chromium-*')) if browser_root.is_dir() else []
print('Chromium浏览器目录:', '存在' if browsers else '未找到')
print('可见桌面DISPLAY:', '已配置' if os.environ.get('DISPLAY') else '未配置（普通Linux容器不能弹出可见浏览器）')
path=Path('/app/data/monitor.db')
if not path.is_file():
    print('数据库不存在，请确认部署和数据卷。')
    raise SystemExit(1)
db=sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=5)
db.execute('PRAGMA query_only=ON')
print('数据库: 只读连接成功')
print('成功快照按采集方式统计:',db.execute('SELECT COALESCE(method,\'未知\'),COUNT(*) FROM snapshots GROUP BY method').fetchall())
for key in ('monitoring','visible_fallback','interval','risk_until'):
    row=db.execute('SELECT value FROM settings WHERE key=?',(key,)).fetchone()
    if row:
        try:value=json.loads(row[0])
        except ValueError:value='无法解析'
        print(key+':',value)
rows=db.execute("SELECT time,source,message FROM logs WHERE level='error' AND source IN ('http','headless','visible','preview','collect','circuit','verification') ORDER BY id DESC LIMIT 12").fetchall()
print('\n最近采集错误（仅保留摘要，隐藏链接）：')
for when,source,message in rows:
    safe=re.sub(r'https?://\S+','[链接已隐藏]',str(message))
    safe=re.sub(r'(?i)(cookie|authorization|key|token)\s*[:=]\s*\S+',r'\1=[已隐藏]',safe)
    print(when,source,safe[:500])
db.close()
if any('461' in str(row[2]) for row in rows):
    print('\n结论：已记录上游HTTP 461拒绝；不能据此唯一确定是IP、会话还是验证。')
    print('当前实现收到461会停止该商品的后续采集路径，不能据此判定Playwright启动失败。')
    print('如果相同商品本地HTTP直采成功，而服务器持续461，来源网络/请求环境差异是优先排查方向。')
    print('请避免短时间反复重试；增加服务器入站端口不会解除上游的拒绝。')
print('\n诊断结束。')
PY
