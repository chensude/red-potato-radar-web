"""Public product collection. No captcha solving, signing bypass, or proxy rotation."""
import json
import re
import random
import tempfile
import urllib.request
import urllib.error
from urllib.parse import urlparse
from pathlib import Path

API = "https://mall.xiaohongshu.com/api/store/jpd/edith/detail/h5/toc?version=0.0.5&item_id={}"
DETAIL = "https://www.xiaohongshu.com/goods-detail/{}"
ID = re.compile(r"(?i)(?<![a-z0-9])([0-9a-f]{24})(?![a-z0-9])")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"


class CollectionError(Exception):
    def __init__(self, message, category="temporary", method="http"):
        super().__init__(message)
        self.category = category
        self.method = method


def allowed_url(url):
    p = urlparse(url)
    host = (p.hostname or "").lower()
    return p.scheme == "https" and not p.username and not p.password and p.port in (None, 443) and (
        host == "xhslink.com" or host.endswith(".xhslink.com") or host == "xiaohongshu.com" or host.endswith(".xiaohongshu.com"))


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not allowed_url(newurl):
            raise CollectionError("短链跳转到不支持的地址", "invalid")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def request(url):
    if not allowed_url(url):
        raise CollectionError("仅支持小红书官方 HTTPS 地址", "invalid")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json,text/html", "Referer": "https://www.xiaohongshu.com/"})
        with urllib.request.build_opener(SafeRedirect()).open(req, timeout=12) as response:
            body = response.read(4 * 1024 * 1024 + 1)
            if len(body) > 4 * 1024 * 1024:
                raise CollectionError("响应超过大小限制")
            return response.geturl(), body.decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        raise CollectionError(f"HTTP {e.code}", "risk" if e.code == 461 else "temporary") from e
    except (OSError, urllib.error.URLError) as e:
        raise CollectionError(f"网络请求失败：{type(e).__name__}") from e


def resolve_input(text):
    match = re.search(r"(?i)/goods-detail/([0-9a-f]{24})(?![a-z0-9])", text) or ID.search(text)
    if match: return match.group(1).lower()
    urls = re.findall(r"https?://[^\s<>\"，。！）)]+", text)
    for url in urls:
        if not allowed_url(url): continue
        final, body = request(url)
        match = re.search(r"(?i)/goods-detail/([0-9a-f]{24})(?![a-z0-9])", final + " " + body)
        if match: return match.group(1).lower()
    raise CollectionError("未找到有效的24位商品 ID 或商品短链", "invalid")


def count_value(value):
    if value is None or str(value).strip() == "": return None
    if isinstance(value, bool): raise CollectionError("销量字段格式异常")
    if isinstance(value, (int, float)):
        if value < 0: raise CollectionError("销量不能为负")
        return int(value)
    text = str(value).replace(",", "").strip()
    match = re.search(r"(\d+(?:\.\d+)?)\s*(万|[wW]|千|[kK])?", text)
    if not match: raise CollectionError("无法识别累计已售格式")
    factor = 10000 if (match.group(2) or "").lower() in ("万", "w") else 1000 if match.group(2) else 1
    return int(float(match.group(1)) * factor)


def price_value(value):
    if value is None or value == "": return None
    match = re.fullmatch(r"\s*[¥￥]?\s*(\d+(?:\.\d+)?)\s*(?:元)?\s*", str(value))
    return float(match.group(1)) if match else None


def delist_reason(value):
    text = json.dumps(value, ensure_ascii=False) if not isinstance(value, str) else value
    if any(s in text for s in ("当前商品违规，无法展示", "item freeze", "item_freeze")):
        return "违规下架"
    if any(s in text for s in ("unBuyableGoShop", "已下架，进店逛逛", "当前商品已下架", "商品不存在", "商品已失效")):
        return "商品已下架"
    return None


def parse_payload(payload):
    reason = delist_reason(payload)
    if reason: raise CollectionError(reason, "delisted")
    if not isinstance(payload, dict) or payload.get("success") is not True:
        raise CollectionError("接口未明确返回 success=true；可能需要登录或验证")
    templates = (payload.get("data") or {}).get("template_data")
    if not isinstance(templates, list) or not templates or not isinstance(templates[0], dict):
        raise CollectionError("接口缺少完整 template_data")
    t = templates[0]
    title = (t.get("descriptionMain") or {}).get("name") or (t.get("descriptionH5") or {}).get("name")
    seller = t.get("sellerH5")
    price = t.get("priceH5")
    if not title or not isinstance(seller, dict) or not isinstance(price, dict) or not isinstance(t.get("carouselH5"), dict) or not isinstance(t.get("bottomBarMainH5"), dict):
        raise CollectionError("接口关键模块不完整，不记录快照")
    if "itemAnalysisDataText" not in price:
        raise CollectionError("接口缺少已售字段，不以0代替")
    sold = count_value(price.get("itemAnalysisDataText"))
    if sold is None: sold = 0  # only an explicitly empty field in a complete successful response
    deal = price_value((price.get("dealPrice") or {}).get("price"))
    if deal is None: deal = price_value((t["bottomBarMainH5"].get("dealPrice") or {}).get("price"))
    if deal is None: deal = price_value(price.get("highlightPrice"))
    imgs = t["carouselH5"].get("images") or []
    cover = imgs[0].get("url", "") if imgs and isinstance(imgs[0], dict) else ""
    if cover.startswith("//"): cover = "https:" + cover
    if not cover.startswith("https://"): cover = ""
    def optional_count(v):
        try: return count_value(v)
        except CollectionError: return None
    return {"title": str(title), "shop_name": str(seller.get("name") or ""), "shop_id": str(seller.get("id") or ""),
        "cover": cover, "sold": sold, "price": deal, "shop_sold": optional_count(seller.get("salesVolume")),
        "fans": optional_count((((t.get("profitBarPopupH5") or {}).get("follow") or {}).get("fansNum")) or seller.get("fansAmount")),
        "stock_status": t["carouselH5"].get("stockStatus"),
        "deliverable": (t["bottomBarMainH5"].get("deliveryInfo") or {}).get("ableToDelivery")}


class Collector:
    def __init__(self, data_dir, visible=False, cancelled=lambda: False):
        self.data_dir = Path(data_dir)
        self.visible = visible
        self.cancelled = cancelled
        self.playwright = None
        self.context = None

    def check(self):
        if self.cancelled(): raise CollectionError("任务已取消或已到下一采集边界", "cancelled")

    def launch(self, profile, headless):
        try:
            if not self.playwright:
                from playwright.sync_api import sync_playwright
                self.playwright = sync_playwright().start()
        except ImportError as e:
            raise CollectionError("浏览器采集未安装，请运行安装依赖.bat", "environment") from e
        errors = []
        for channel in ("chrome", "msedge", None):
            self.check()
            try:
                return self.playwright.chromium.launch_persistent_context(str(profile), headless=headless,
                    channel=channel, locale="zh-CN", timezone_id="Asia/Shanghai",
                    viewport={"width": 1280, "height": 800}, timeout=12000, accept_downloads=False)
            except Exception as e:
                errors.append(type(e).__name__)
        raise CollectionError("无法启动浏览器，请安装最新版 Chrome / Edge，或运行 python -m playwright install chromium", "environment")

    def browser_collect(self, pid, visible=False):
        self.check()
        temp = tempfile.TemporaryDirectory(prefix="radar-visible-", dir=self.data_dir) if visible else None
        ctx = None
        page = None
        try:
            if visible:
                ctx = self.launch(temp.name, False)
            else:
                if not self.context:
                    self.context = self.launch(self.data_dir / "browser-profile", True)
                ctx = self.context
            page = ctx.new_page()
            page.set_default_timeout(12000)
            def read_api():
                self.check()
                resp = page.goto(API.format(pid), wait_until="domcontentloaded", timeout=12000)
                if resp and resp.status == 461: raise CollectionError("HTTP 461 请求环境受限", "risk")
                if not resp or resp.status >= 400: raise CollectionError(f"浏览器接口 HTTP {resp.status if resp else '无响应'}")
                try: payload = json.loads(page.locator("body").inner_text(timeout=3000))
                except (ValueError, TypeError) as e: raise CollectionError("浏览器未取得有效 JSON") from e
                return parse_payload(payload)
            if not visible:
                try: return read_api()
                except CollectionError as e:
                    if e.category in ("risk", "delisted", "cancelled"): raise
            self.check()
            response = page.goto(DETAIL.format(pid), wait_until="domcontentloaded", timeout=12000)
            if response and response.status == 461: raise CollectionError("HTTP 461 请求环境受限", "risk")
            text = page.locator("body").inner_text(timeout=5000)
            reason = delist_reason(text)
            if reason: raise CollectionError(reason, "delisted")
            self.check()
            return read_api()
        except CollectionError:
            raise
        except Exception as e:
            raise CollectionError(f"浏览器采集失败：{type(e).__name__}") from e
        finally:
            if page:
                try: page.close()
                except Exception: pass
            if visible and ctx:
                try: ctx.close()
                except Exception: pass
            if temp:
                try: temp.cleanup()
                except OSError: pass

    def collect(self, pid):
        failures = []
        methods = [("http", self.direct), ("headless", lambda p: self.browser_collect(p))]
        if self.visible: methods.append(("visible", lambda p: self.browser_collect(p, True)))
        for name, fn in methods:
            self.check()
            try: return fn(pid), name
            except CollectionError as e:
                e.method = name
                if e.category in ("risk", "delisted", "cancelled"): raise
                failures.append(f"{name}：{e}")
            except Exception as e:
                failures.append(f"{name}：{type(e).__name__}")
        raise CollectionError("；".join(failures), "temporary", methods[-1][0])

    def direct(self, pid):
        _, body = request(API.format(pid))
        try: return parse_payload(json.loads(body))
        except ValueError as e: raise CollectionError("接口返回非 JSON，可能需要验证") from e

    def close(self):
        if self.context:
            try: self.context.close()
            except Exception: pass
        if self.playwright:
            try: self.playwright.stop()
            except Exception: pass
