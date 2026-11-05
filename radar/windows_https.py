"""Windows HTTPS supervisor, also distributed by older code updaters."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import ssl
import subprocess
import time
from urllib.error import URLError
from urllib.request import urlopen

DEFAULT_DOMAIN = 'publish.xinghuocut.com'
CADDY_SHA256 = '7aa12e0cd12615459ac0d57ff6a06bc7e291a92413ecdab37e13b6ed89814e4e'
DOWNLOAD = 'https://caddyserver.com/api/download?os=windows&arch=amd64'


def domain_name(value):
    if not isinstance(value, str) or len(value) > 253:
        raise RuntimeError('HTTPS 域名格式错误。')
    if not re.fullmatch(r'(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+', value):
        raise RuntimeError('HTTPS 域名只填写主机名，不包含协议、端口或路径。')
    return value


def settings(root, explicit):
    path = root / 'data/https/settings.json'
    if path.is_file():
        value = json.loads(path.read_text(encoding='utf-8'))
        return domain_name(value['domain'])
    if not explicit:
        raise RuntimeError('尚未配置 HTTPS，请运行 https.bat。')
    return DEFAULT_DOMAIN


def caddy_config(domain, storage):
    # JSON quotes also safely escape Windows paths in the Caddyfile.
    domain = domain_name(domain)
    return ('{\n    admin off\n    persist_config off\n'
            f'    storage file_system {json.dumps(str(storage.resolve()), ensure_ascii=False)}\n'
            '}\n' + domain + ' {\n    encode zstd gzip\n'
            '    reverse_proxy 127.0.0.1:8765\n}\n')


def executable(root):
    target = root / 'tools/caddy.exe'
    if not target.is_file():
        print('首次下载官方 HTTPS 组件（仅需一次）……', flush=True)
        target.parent.mkdir(parents=True, exist_ok=True)
        pending = target.with_suffix('.download')
        try:
            with open_download() as response, pending.open('wb') as output:
                size = 0
                while chunk := response.read(1024 * 1024):
                    size += len(chunk)
                    if size > 80 * 1024 * 1024:
                        raise RuntimeError('HTTPS 组件大小异常。')
                    output.write(chunk)
            verify_binary(pending)
            os.replace(pending, target)
        finally:
            pending.unlink(missing_ok=True)
    verify_binary(target)
    return target


def verify_binary(path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != CADDY_SHA256:
        raise RuntimeError('HTTPS 组件校验不通过，尚未执行。请保留报错，检查官方组件版本和代码中的校验值；不要关闭校验。')


def open_download():
    try:
        return urlopen(DOWNLOAD, timeout=60)
    except URLError as exc:
        if not isinstance(exc.reason, ssl.SSLCertVerificationError):
            raise
    except ssl.SSLCertVerificationError:
        pass
    # Some Windows Server images lack roots in Python's system certificate store.
    # Retry with Mozilla's public trust roots, retaining chain and hostname checks.
    from .ca_bundle import CA_CERTIFICATES
    context = ssl.create_default_context(cadata=CA_CERTIFICATES)
    print('系统证书链验证失败，改用随代码提供的 Mozilla 根证书重新验证下载站……', flush=True)
    try:
        return urlopen(DOWNLOAD, timeout=60, context=context)
    except URLError as exc:
        if not isinstance(exc.reason, ssl.SSLCertVerificationError):
            raise
        raise RuntimeError('下载站证书验证仍未通过。请检查服务器日期、时间及代理的证书设置；尚未执行下载组件。') from exc
    except ssl.SSLCertVerificationError as exc:
        raise RuntimeError('下载站证书验证仍未通过。请检查服务器日期、时间及代理的证书设置；尚未执行下载组件。') from exc


def check_ports():
    for port in (80, 443, 8765):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            if os.name == 'nt':
                listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            try:
                listener.bind(('0.0.0.0', port))
            except OSError as exc:
                raise RuntimeError(f'端口 {port} 无法使用。请先关闭原工作台启动窗口；若有其他网站占用，请先检查，程序不会强行结束它。') from exc


def allow_firewall(binary):
    if not ctypes.windll.shell32.IsUserAnAdmin():
        print('提示：未以管理员运行，未修改 Windows 防火墙；若手机无法访问，请右键 https.bat 以管理员身份运行。', flush=True)
        return
    netsh = str(Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'System32/netsh.exe')
    # Only this verified program's inbound HTTP(S) traffic is allowed.
    name = 'XHSWorkbenchHTTPS-' + hashlib.sha256(str(binary).encode()).hexdigest()[:12]
    existing = subprocess.run([netsh, 'advfirewall', 'firewall', 'show', 'rule', f'name={name}'],
                              capture_output=True, timeout=30)
    if existing.returncode != 0:
        subprocess.run([netsh, 'advfirewall', 'firewall', 'add', 'rule', f'name={name}',
                        'dir=in', 'action=allow', f'program={binary}', 'enable=yes',
                        'protocol=TCP', 'localport=80,443', 'profile=any'], check=True, timeout=30)


def app_command(root, runtime, domain, args):
    allowed = {'--https', '--open', '--no-open'}
    if any(arg not in allowed for arg in args):
        raise RuntimeError('HTTPS 启动固定使用原 data 目录和本机 8765，请不要附加自定义端口或数据目录参数。')
    return [*runtime, '-u', str(root / 'app.py'), '--host', '127.0.0.1',
            '--port', '8765', '--no-open', '--secure-cookie',
            '--public-url', 'https://' + domain_name(domain)]


def stop(process):
    if process is not None and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=10)


def serve_https(root, runtime, args):
    if os.name != 'nt':
        raise RuntimeError('此入口用于 Windows 服务器。')
    root = Path(root).resolve()
    domain = settings(root, '--https' in args)
    command = app_command(root, runtime, domain, args)
    check_ports()
    binary = executable(root)
    state = root / 'data/https'
    state.mkdir(parents=True, exist_ok=True)
    config = state / 'Caddyfile'
    config.write_text(caddy_config(domain, state / 'certificates'), encoding='utf-8')
    # Adapt checks syntax without starting listeners or requesting a certificate.
    subprocess.run([str(binary), 'adapt', '--config', str(config), '--adapter', 'caddyfile'],
                   stdout=subprocess.DEVNULL, check=True, cwd=root, timeout=30)
    allow_firewall(binary)
    application = proxy = None
    try:
        application = subprocess.Popen(command, cwd=root)
        deadline = time.monotonic() + 30
        while True:
            if application.poll() is not None:
                raise RuntimeError('工作台后端启动失败，请查看上方报错。')
            try:
                with socket.create_connection(('127.0.0.1', 8765), timeout=1):
                    break
            except OSError:
                if time.monotonic() >= deadline:
                    raise RuntimeError('工作台后端启动超时，尚未启动 HTTPS。')
                time.sleep(0.25)
        proxy = subprocess.Popen([str(binary), 'run', '--config', str(config), '--adapter', 'caddyfile'], cwd=root)
        # Do not claim a successful certificate here; Caddy reports issuance errors below.
        time.sleep(1)
        if proxy.poll() is not None:
            raise RuntimeError('HTTPS 组件启动失败，请查看上方报错。')
        path = state / 'settings.json'
        pending = path.with_suffix('.tmp')
        pending.write_text(json.dumps({'domain': domain}, ensure_ascii=False) + '\n', encoding='utf-8')
        os.replace(pending, path)
        print(f'\nHTTPS 正在运行并申请/续期证书：https://{domain}/publish\n'
              '云服务器安全组需要允许入方向 TCP 80、443。证书成功后才可正常使用 HTTPS。\n'
              '保留此窗口；关闭会停止工作台和 HTTPS。以后 start.bat / update.bat 自动沿用 HTTPS。', flush=True)
        while application.poll() is None and proxy.poll() is None:
            time.sleep(0.5)
        raise RuntimeError('工作台或 HTTPS 进程已退出，请查看上方日志。')
    finally:
        stop(proxy)
        stop(application)
