#!/usr/bin/env bash
set -Eeuo pipefail
command -v docker >/dev/null || { echo '请在运行红薯雷达的Linux服务器上执行。'; exit 1; }
docker info >/dev/null 2>&1 || { echo '无法访问Docker，请运行 sudo bash check-access.sh'; exit 1; }
MODE=http
if [[ "${1:-}" == --browser ]]; then MODE=browser; shift; fi
PRODUCT="${1:-}"
[[ -z "$PRODUCT" || "$PRODUCT" =~ ^[a-fA-F0-9]{24}$ ]] || { echo '请提供24位商品ID，或不传参数自动选择监控列表中的商品。'; exit 1; }
mapfile -t containers < <(docker ps --filter label=com.docker.compose.project=red-potato-radar --filter label=com.docker.compose.service=radar --format '{{.ID}}')
if ((${#containers[@]} != 1)); then echo '未找到唯一运行中的红薯雷达服务，请先检查容器状态。'; exit 1; fi
docker exec -i -e "RADAR_PROBE_PRODUCT=$PRODUCT" -e "RADAR_PROBE_MODE=$MODE" "${containers[0]}" python3 - <<'PY'
"""One ordinary product request, no retries, redirects, cookies, or bypass techniques."""
import contextlib
from datetime import datetime, timezone
import html
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request


def redact(value):
    value = str(value)
    value = re.sub(r'https?://[^\s<>"\']+', '[链接已隐藏]', value)
    value = re.sub(r'(?i)\b(cookie|authorization|token|key|password)\s*[:=]\s*["\']?[^\s,;"\'}]+', r'\1=[已隐藏]', value)
    value = re.sub(r'\b[A-Za-z0-9_+/=-]{32,}\b', '[长标识已隐藏]', value)
    return value[:300]


def summarize(status, content_type, body):
    """Only selected public error fields; never print body, cookies, or response headers."""
    result = {'HTTP状态': status, '响应类型': str(content_type).split(';')[0][:80]}
    if status == 200:
        try:
            payload = json.loads(body)
            templates = (payload.get('data') or {}).get('template_data')
            result['商品接口成功'] = payload.get('success') is True and isinstance(templates, list) and bool(templates)
        except (ValueError, AttributeError, TypeError):
            result['商品接口成功'] = False
        # Successful product response can contain business data. Never print it.
        if result['商品接口成功']: return result
    try:
        payload = json.loads(body)
    except (ValueError, TypeError):
        payload = None
    error_parts = []
    if isinstance(payload, dict):
        for node in [payload, payload.get('data'), payload.get('error')]:
            if not isinstance(node, dict): continue
            for key in ('code', 'error_code', 'errorCode', 'errcode', 'message', 'msg', 'error_msg', 'description'):
                value = node.get(key)
                if isinstance(value, (str, int)) and not isinstance(value, bool):
                    safe = redact(value)
                    result.setdefault('平台错误字段', {})[key] = safe
                    error_parts.append(str(value))
    else:
        title = re.search(r'<title[^>]*>(.*?)</title>', body, re.I | re.S)
        if title:
            text = html.unescape(re.sub(r'<[^>]+>', '', title.group(1))).strip()
            result['页面标题'] = redact(text)
            error_parts.append(text)
    text = ' '.join(error_parts)
    hints = []
    for label, pattern in [
        ('返回信息含登录相关提示', r'登录|log[ -]?in|sign[ -]?in'),
        ('返回信息含验证码/安全验证提示', r'验证码|安全验证|captcha|verification'),
        ('返回信息含IP相关提示', r'IP地址|IP异常|IP被|来源IP|出口IP|IP限制|ip[ _-]?(?:blocked|limit|ban)'),
        ('返回信息含访问频率提示', r'频繁|访问次数|too many|rate[ _-]?limit')]:
        if re.search(pattern, text, re.I): hints.append(label)
    result['提示线索'] = hints
    if status == 461:
        result['说明'] = '平台拒绝了此请求；上述文字只是线索。没有明确原因时，不能唯一判定为IP被封。'
    return result


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def probe(pid):
    if not re.fullmatch(r'[a-f0-9]{24}', pid): raise ValueError('需要24位商品ID')
    from radar.collector import API, UA
    req = urllib.request.Request(API.format(pid), headers={
        'User-Agent': UA, 'Accept': 'application/json,text/html', 'Referer': 'https://www.xiaohongshu.com/'})
    opener = urllib.request.build_opener(NoRedirect())
    try:
        response = opener.open(req, timeout=12)
    except urllib.error.HTTPError as error:
        response = error
    except (urllib.error.URLError, OSError) as error:
        reason = getattr(error, 'reason', error)
        return {'网络错误类型': type(reason).__name__, '说明': '连接未获得HTTP响应；未重试，也未忽略TLS验证。'}
    with response:
        raw = response.read(32769)
        if len(raw) > 32768:
            return {'HTTP状态': response.code, '说明': '响应超过32KB，已停止读取；未输出内容。'}
        text = raw.decode('utf-8', errors='replace')
        return summarize(response.code, response.headers.get('Content-Type', ''), text)


def probe_browser(pid):
    """One normal browser navigation; no stealth, captcha interaction, or retries."""
    if not re.fullmatch(r'[a-f0-9]{24}', pid): raise ValueError('需要24位商品ID')
    from radar.collector import API
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return {'浏览器执行': '未启动', '说明': '容器未安装Playwright'}
    browser = None
    try:
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(headless=True, timeout=15000)
                context = browser.new_context(locale='zh-CN', timezone_id='Asia/Shanghai',
                                              viewport={'width':1280,'height':800})
                page = context.new_page()
                # Redirect is stopped at the first response; no second navigation or API retry.
                def route_request(route):
                    req = route.request
                    if req.redirected_from is not None:
                        route.abort()
                    else:
                        route.continue_()
                page.route('**/*', route_request)
                response = page.goto(API.format(pid), wait_until='domcontentloaded', timeout=15000)
                if response is None:
                    return {'浏览器执行':'未取得响应', '说明':'没有收到商品接口的HTTP响应；未重试。'}
                # Page body is not printed or persisted. Only sanitized error fields are returned.
                text = response.text()
                if len(text.encode('utf-8')) > 4*1024*1024:
                    return {'浏览器执行':'已启动','HTTP状态':response.status,'说明':'响应超过4MB，未分析或输出。'}
                result = summarize(response.status, response.headers.get('content-type',''), text)
                return {'浏览器执行':'已启动','方式':'普通Chromium，无登录会话，无自动验证',**result}
            finally:
                if browser: browser.close()
    except Exception as error:
        return {'浏览器执行':'检查未完成','错误类型':type(error).__name__,
                '说明':redact(str(error)).replace('\n',' ') + '；未重试。'}


def select_product(db_path, supplied):
    if supplied:
        supplied = supplied.lower().strip()
        if not re.fullmatch(r'[a-f0-9]{24}', supplied): raise ValueError('商品ID格式不正确，请从商品表复制24位ID')
    if not db_path.is_file():
        if supplied: return supplied
        raise ValueError('数据库不存在，请在命令后提供一个24位商品ID')
    with contextlib.closing(sqlite3.connect(db_path.as_uri()+'?mode=ro', uri=True, timeout=5)) as db:
        db.execute('PRAGMA query_only=ON')
        row = db.execute("SELECT value FROM settings WHERE key='risk_until'").fetchone()
        if row:
            try: cooldown = json.loads(row[0])
            except ValueError: cooldown = None
            if cooldown:
                try:
                    end = datetime.fromisoformat(cooldown)
                    if end.tzinfo is None: end = end.replace(tzinfo=timezone.utc)
                    if end > datetime.now(timezone.utc): raise ValueError('当前仍在冷却中，请等冷却结束后再诊断')
                except (TypeError, OverflowError): raise ValueError('冷却时间无法解析，请先核对工作台状态')
        if supplied: return supplied
        row = db.execute('SELECT id FROM products WHERE active=1 ORDER BY created_at LIMIT 1').fetchone()
        if not row: raise ValueError('监控列表为空，请在命令后提供24位商品ID，例如：bash check-access.sh 商品ID')
        return row[0]


def main():
    data = Path('/app/data')
    supplied = os.environ.get('RADAR_PROBE_PRODUCT', '')
    mode = os.environ.get('RADAR_PROBE_MODE', 'http')
    if mode not in ('http','browser'):
        print('不支持的诊断模式，未发起请求。'); return 1
    try: pid = select_product(data/'monitor.db', supplied)
    except (ValueError, sqlite3.Error) as error:
        print('未请求平台：'+str(error)); return 1
    import fcntl  # Linux container only
    with (data/'access-probe.timestamp').open('a+', encoding='ascii') as marker:
        try: fcntl.flock(marker.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print('另一个诊断正在进行，本次不请求平台。'); return 1
        marker.seek(0)
        try: previous = float(marker.read().strip() or 0)
        except ValueError: previous = time.time()
        elapsed = time.time()-previous
        if elapsed < 900:
            print(f'距上次诊断不足15分钟，请再等{max(1,int((900-elapsed+59)//60))}分钟；本次未发起请求。'); return 1
        marker.seek(0); marker.truncate(); marker.write(str(time.time())); marker.flush()
        print('=== 小红书单次访问诊断 ===')
        if mode == 'browser':
            print('启动普通无头Chromium，仅访问一次商品接口；使用全新临时会话，不执行登录或验证码操作。')
        else:
            print('只发起一次普通商品接口请求，不跟随跳转、不重试，不使用Cookie、不写销量快照。')
        print('会记录本次诊断时间，15分钟内禁止再次诊断。')
        print(json.dumps(probe_browser(pid) if mode == 'browser' else probe(pid), ensure_ascii=False, indent=2))
        print('请将以上诊断输出发回；不需要提供账号密码或Cookie。')
    return 0


if __name__ == '__main__': raise SystemExit(main())

PY
