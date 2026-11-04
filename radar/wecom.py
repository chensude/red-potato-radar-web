import json
import re
import urllib.request
from datetime import timedelta
from . import analytics
from .timeutil import parse


def validate_webhook(url):
    return bool(re.fullmatch(r"https://qyapi\.weixin\.qq\.com/cgi-bin/webhook/send\?key=[A-Za-z0-9_-]{8,128}", url))


def split_message(text, limit=1900):
    # WeCom text messages are limited in UTF-8 bytes, not character count.
    chunks, chunk = [], ""
    for char in text:
        if len((chunk + char).encode("utf-8")) > limit:
            chunks.append(chunk)
            chunk = ""
        chunk += char
    if chunk: chunks.append(chunk)
    return chunks


def send(db, text, test=False):
    cfg = db.settings()
    url = cfg["wecom_webhook"]
    if not validate_webhook(url): raise ValueError("企业微信 Webhook 格式不正确")
    if not test and not cfg["wecom_enabled"]: return
    for chunk in split_message(text):
        req = urllib.request.Request(url, data=json.dumps({"msgtype": "text", "text": {"content": chunk}}, ensure_ascii=False).encode(), headers={"Content-Type": "application/json"})
        # Do not follow an unexpected redirect with the Webhook credential.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args): return None
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=10) as resp:
            payload = json.loads(resp.read(65536))
            if payload.get("errcode") != 0: raise ValueError("企业微信返回发送失败，错误码：" + str(payload.get("errcode")))


def report(db, slot, failed):
    cfg = db.settings()
    if not cfg["wecom_enabled"]: return
    selected = [s for s in analytics.shops(db) if s["id"] in cfg["notify_shops"]]
    selected.sort(key=lambda s: (s["hour"] is not None, s["hour"] or 0), reverse=True)
    end = parse(slot).replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(hours=1)
    fmt = lambda v: "—" if v is None else str(v)
    if selected:
        blocks = [f"📊 {end.hour}点店铺销量时报\n{start:%m月%d日 %H:%M} - {end:%H:%M}（已结束时段）"]
        for i, s in enumerate(selected):
            medal = ["🥇", "🥈", "🥉"][i] if i < 3 else str(i+1) + "."
            blocks.append(f"{medal} {s['name']}\n上小时销量：{fmt(s['hour'])} 单\n今日总销量：{fmt(s['today'])} 单" + ("（不完整）" if s["partial"] else ""))
        send(db, "\n\n".join(blocks))
    # Respect selected-shop scope for failure notifications as well.
    if failed and selected:
        errors = db.rows("SELECT * FROM products WHERE active=1 AND last_error IS NOT NULL")
        errors = [p for p in errors if (p["shop_id"] or p["shop_name"] or "unknown") in cfg["notify_shops"] and p["id"] in failed]
        if errors:
            send(db, f"采集失败通知 {end:%m-%d %H:%M}\n失败数量：{len(errors)}\n" + "\n\n".join(f"{p['title']}\n{p['id']}\n{p['last_error']}" for p in errors))
