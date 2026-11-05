"""Resolve creator homepage identity, without fetching notes or storing share tokens."""
import http.client
import ipaddress
import re
import socket
import ssl
from urllib.parse import urljoin, urlsplit

from .ca_bundle import CA_CERTIFICATES

PROFILE_HOSTS = {'xiaohongshu.com', 'www.xiaohongshu.com'}
SHORT_HOSTS = {'xhslink.cn', 'www.xhslink.cn', 'xhslink.com', 'www.xhslink.com'}
PROFILE_PATH = re.compile(r'/user/profile/([a-fA-F0-9]{24})/?')
SHORT_PATH = re.compile(r'/(?:o|m|a)/[A-Za-z0-9]+/?')
URL_PATTERN = re.compile(r'https?://[^\s<>"\'，。！？；）】]+', re.I)


def share_name(value):
    if not isinstance(value, str):
        return ''
    match = re.search(r'(?:^|\s)@([^\r\n]{1,80}?)\s+在小红书', value)
    return match.group(1).strip() if match else ''


def extract_url(value):
    if not isinstance(value, str) or len(value) > 4096 or '\x00' in value:
        raise ValueError('请粘贴小红书主页分享文字或链接，最多4096字')
    urls = URL_PATTERN.findall(value.strip())
    if len(urls) != 1:
        raise ValueError('请一次粘贴一个博主的主页分享文字或链接')
    return urls[0].rstrip('.,;:!?)、')


def checked_url(value):
    if any(ord(char) < 32 for char in value) or '\\' in value:
        raise ValueError('主页链接格式不正确')
    try:
        url = urlsplit(value)
        valid = (url.scheme in ('http', 'https') and url.username is None and
                 url.password is None and url.port in (None, 443) and
                 url.hostname in PROFILE_HOSTS | SHORT_HOSTS)
    except ValueError:
        valid = False
    if not valid:
        raise ValueError('请使用小红书官方主页链接或 xhslink.cn / xhslink.com 分享短链接')
    profile = PROFILE_PATH.fullmatch(url.path) if url.hostname in PROFILE_HOSTS else None
    if profile:
        return 'profile', 'https://www.xiaohongshu.com/user/profile/' + profile.group(1).lower()
    if url.hostname in SHORT_HOSTS and SHORT_PATH.fullmatch(url.path):
        # Force HTTPS and drop tracking parameters before contacting the short-link host.
        return 'short', 'https://' + url.hostname + url.path
    raise ValueError('这不是博主主页链接，请在小红书博主主页选择“分享”，再复制链接')


class PublicHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host, address, context):
        super().__init__(host, timeout=5, context=context)
        self.address = address

    def connect(self):
        # Pin the validated public IP while retaining hostname verification and SNI.
        raw = socket.create_connection((self.address, 443), timeout=self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


def redirect_location(value):
    url = urlsplit(value)
    try:
        addresses = {record[4][0] for record in socket.getaddrinfo(url.hostname, 443, type=socket.SOCK_STREAM)}
        if not addresses or not all(ipaddress.ip_address(address).is_global for address in addresses):
            raise ValueError('分享链接解析到了非公网地址，已停止访问')
        context = ssl.create_default_context()
        context.load_verify_locations(cadata=CA_CERTIFICATES)
        address = sorted(addresses, key=lambda item: (':' in item, item))[0]
        connection = PublicHTTPSConnection(url.hostname, address, context)
        try:
            connection.request('GET', url.path, headers={'User-Agent': 'Mozilla/5.0', 'Accept-Encoding': 'identity'})
            response = connection.getresponse()
            location = response.getheader('Location')
            if response.status not in (301, 302, 303, 307, 308) or not location:
                raise ValueError('短链接未返回博主主页，可能已失效；请从小红书主页重新复制分享链接')
            # Only inspect the redirect header, never download or execute the page.
            return location
        finally:
            connection.close()
    except (OSError, http.client.HTTPException) as exc:
        # Do not expose share parameters or underlying request details in errors/logs.
        raise ValueError('暂时无法解析分享链接，请稍后点“识别主页”重试，或粘贴浏览器里的完整主页地址') from None


def resolve_homepage(value):
    name = share_name(value)
    current = extract_url(value)
    visited = set()
    for _ in range(4):
        kind, safe_url = checked_url(current)
        if kind == 'profile':
            return {'profile_url': safe_url, 'name': name, 'notes_available': False}
        if safe_url in visited:
            raise ValueError('分享短链接出现循环跳转，请重新复制主页链接')
        visited.add(safe_url)
        current = urljoin(safe_url, redirect_location(safe_url))
    raise ValueError('分享链接跳转次数过多，请复制浏览器里的完整主页地址')
