"""Shared Windows installer/launcher. Never installs into a shared Python."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
VENV = ROOT / '.venv' / 'Scripts' / 'python.exe'
REQUIRED = {'waitress': '3.0.2', 'playwright': '1.64.1'}
PROBE = '''import json,sys,struct,importlib,importlib.metadata as m
r={"version":list(sys.version_info[:2]),"bits":struct.calcsize("P")*8,"missing":[]}
for name,version in {"waitress":"3.0.2","playwright":"1.64.1"}.items():
 try:
  importlib.import_module("playwright.sync_api" if name=="playwright" else name)
  assert m.version(name)==version
 except Exception:
  r["missing"].append(name)
print(json.dumps(r))
'''


def inspect_python(command):
    try:
        result = subprocess.run([*command, '-c', PROBE], capture_output=True,
                                text=True, timeout=30, cwd=ROOT)
        info = json.loads(result.stdout) if result.returncode == 0 else None
        if info and info['version'] >= [3, 11]:
            return info
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return None


def candidates():
    values = [[str(VENV)], [sys.executable]]
    py = shutil.which('py')
    if py:
        values.extend([[py, '-3.12'], [py, '-3.11']])
    python = shutil.which('python')
    if python:
        values.append([python])
    seen = set()
    for command in values:
        key = tuple(part.lower() for part in command)
        if key not in seen:
            seen.add(key)
            info = inspect_python(command)
            if info:
                yield command, info


def install_arguments(info, wheels):
    args = ['-m', 'pip', 'install', '--disable-pip-version-check', '--timeout', '60']
    if wheels.is_dir() and list(wheels.glob('*.whl')) and info['version'] == [3, 12] and info['bits'] == 64:
        print('使用随包离线依赖，无需从服务器下载。', flush=True)
        args += ['--no-index', '--find-links', str(wheels)]
    else:
        print('使用阿里云镜像补齐缺少的依赖。', flush=True)
        args += ['--index-url', 'https://mirrors.aliyun.com/pypi/simple/']
    # pip preserves installed matching packages and resolves missing dependencies.
    args += ['-r', str(ROOT / 'requirements.txt')]
    return args


def resolve_runtime(check=False):
    available = list(candidates())
    for command, info in available:
        if not info['missing']:
            print('依赖检查通过，直接复用：' + ' '.join(command), flush=True)
            return command
    if check:
        raise RuntimeError('当前可用的 Python 环境缺少依赖；检查模式不会安装任何内容。')
    if not available:
        raise RuntimeError('未找到可运行的 Python 3.11 或更新版本。请先安装 Python。')
    local = next(((cmd, info) for cmd, info in available if cmd == [str(VENV)]), None)
    if local is None:
        if VENV.exists():
            raise RuntimeError('项目 Python 环境无法运行，请保留现场，不要删除 data；需要检查 .venv。')
        print('创建项目专用环境……', flush=True)
        subprocess.run([*available[0][0], '-m', 'venv', str(ROOT / '.venv')], check=True)
        info = inspect_python([str(VENV)])
        if info is None:
            raise RuntimeError('项目 Python 环境创建失败。')
        local = [str(VENV)], info
    command, info = local
    print('项目环境缺少或版本不匹配：' + ', '.join(info['missing']), flush=True)
    pip = subprocess.run([*command, '-c', 'import pip'], capture_output=True)
    if pip.returncode:
        subprocess.run([*command, '-m', 'ensurepip'], check=True)
    subprocess.run([*command, *install_arguments(info, ROOT / 'windows-wheels')], check=True)
    final = inspect_python(command)
    if final is None or final['missing']:
        raise RuntimeError('依赖安装后检查仍失败，请保留此窗口中的错误信息。')
    return command


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8', errors='replace')
    args = sys.argv[1:]
    install_only = '--install' in args
    check = '--check' in args
    args = [arg for arg in args if arg not in ('--install', '--check', '--no-pause')]
    if not (ROOT / 'app.py').is_file() or not (ROOT / 'frontend/dist/index.html').is_file():
        raise RuntimeError('请把修复包解压到包含 app.py 的项目文件夹中，选择覆盖原文件。')
    # Serialize repair operations, and hold this lock during the launched server.
    with (ROOT / '.windows-runtime.lock').open('a+b') as lock:
        if os.name == 'nt':
            import msvcrt
            if lock.tell() == 0:
                lock.write(b'0')
                lock.flush()
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                raise RuntimeError('已有启动或安装窗口正在运行，请先关闭旧窗口再启动。')
        runtime = resolve_runtime(check)
        if check or install_only:
            print('检查完成。' if check else '依赖已就绪。双击 start.bat 启动。', flush=True)
            return 0
        # Older updaters already copy radar/*.py, but ignore new root BAT files.
        # Create the shortcut once so the first GitHub update is sufficient.
        https_launcher = ROOT / 'https.bat'
        if not https_launcher.exists():
            https_launcher.write_bytes(b'@echo off\r\ncall "%~dp0start.bat" --https %*\r\nexit /b %errorlevel%\r\n')
        if '--https' in args or (ROOT / 'data/https/settings.json').is_file():
            from radar.windows_https import serve_https
            return serve_https(ROOT, runtime, args)
        print('正在启动小红书工作台，关闭此窗口会停止服务。', flush=True)
        return subprocess.call([*runtime, '-u', str(ROOT / 'app.py'),
                                '--host', '0.0.0.0', '--port', '8765', '--open', *args], cwd=ROOT)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
    except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
        print('\n启动未完成：' + str(exc), flush=True)
        sys.exit(1)
