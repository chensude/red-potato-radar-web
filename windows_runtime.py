"""Shared Windows installer/launcher. Never installs into a shared Python."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
VENV = ROOT / '.venv' / 'Scripts' / 'python.exe'
IMPORT_MODULES = {'waitress': ['waitress'], 'playwright': ['playwright.sync_api'],
                  'pillow': ['PIL.Image', 'PIL.ImageOps'], 'pypdf': ['pypdf'],
                  'pymysql':['pymysql'],'sqlglot':['sqlglot'],'boto3':['boto3'],'cryptography':['cryptography']}


def requirements(path):
    """The launcher and pip must use the same pinned dependency list."""
    wanted = {}
    for line in path.read_text(encoding='utf-8-sig').splitlines():
        line = line.split('#', 1)[0].strip()
        if not line:
            continue
        match = re.fullmatch(r'([A-Za-z0-9][A-Za-z0-9_.-]*)\s*==\s*([A-Za-z0-9_.+!-]+)', line)
        if not match:
            raise RuntimeError('requirements.txt 包含不支持的依赖格式，请使用固定版本 name==version。')
        name, version = match.groups()
        if name in wanted:
            raise RuntimeError('requirements.txt 存在重复依赖：' + name)
        wanted[name] = version
    if not wanted:
        raise RuntimeError('requirements.txt 不能为空。')
    return wanted


REQUIRED = requirements(ROOT / 'requirements.txt')
PROBE = '''import json,sys,struct,importlib,importlib.metadata as m
r={"version":list(sys.version_info[:2]),"bits":struct.calcsize("P")*8,"missing":[]}
for name,version,modules in ''' + repr([
    (name, version, IMPORT_MODULES.get(name.lower(), [name.replace('-', '_')]))
    for name, version in REQUIRED.items()
]) + ''':
 try:
  if m.version(name)!=version:
   raise ImportError("version mismatch")
  for module in modules:
   importlib.import_module(module)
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


def complete_wheelhouse(wheels):
    """Do not send pip offline merely because one old wheel is present."""
    found = set()
    for wheel in wheels.glob('*.whl'):
        parts = wheel.stem.split('-')
        if len(parts) < 5:
            continue
        name, version = parts[:2]
        python_tag, abi_tag, platform_tag = parts[-3:]
        compatible = (set(python_tag.split('.')) & {'py3', 'py312', 'cp312'}
                      and abi_tag in ('none', 'cp312', 'abi3')
                      and platform_tag in ('any', 'win_amd64'))
        if compatible:
            found.add((re.sub(r'[-_.]+', '-', name).lower(), version))
    return all((re.sub(r'[-_.]+', '-', name).lower(), version) in found
               for name, version in REQUIRED.items())


def install_arguments(info, wheels, offline=True, official=False):
    args = ['-m', 'pip', 'install', '--disable-pip-version-check', '--timeout', '60']
    if offline and wheels.is_dir() and info['version'] == [3, 12] and info['bits'] == 64 and complete_wheelhouse(wheels):
        print('使用随包离线依赖，无需从服务器下载。', flush=True)
        args += ['--no-index', '--find-links', str(wheels)]
    elif official:
        print('镜像安装未完成，改用 PyPI 官方源补齐依赖。', flush=True)
        args += ['--index-url', 'https://pypi.org/simple']
    else:
        print('使用阿里云镜像补齐缺少的依赖。', flush=True)
        args += ['--index-url', 'https://mirrors.aliyun.com/pypi/simple/']
    # pip preserves installed matching packages and resolves missing dependencies.
    args += ['-r', str(ROOT / 'requirements.txt')]
    return args


def install_dependencies(command, info, wheels):
    """Pinned dependencies: offline bundle, mirror, then official PyPI.

    Use one index at a time. A mirror may lag new releases; that must not
    require downgrading packages, disabling TLS or changing global pip config.
    """
    install = install_arguments(info, wheels)
    try:
        subprocess.run([*command, *install], check=True)
        return
    except subprocess.CalledProcessError:
        if '--no-index' in install:
            print('离线依赖安装未完成，改用镜像补齐；只安装到项目专用环境。', flush=True)
            try:
                subprocess.run([*command, *install_arguments(info, wheels, offline=False)], check=True)
                return
            except subprocess.CalledProcessError:
                pass
    subprocess.run([*command, *install_arguments(info, wheels, offline=False, official=True)], check=True)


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
    wheels = ROOT / 'windows-wheels'
    install_dependencies(command, info, wheels)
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
    print('启动目录：' + str(ROOT), flush=True)
    missing = [name for name in ('app.py', 'frontend/dist/index.html') if not (ROOT / name).is_file()]
    if missing:
        paths = '\n'.join('  ' + str(ROOT / name) for name in missing)
        if 'app.py' in missing:
            help_text = '请从完整项目目录运行启动脚本；若使用快捷方式，请检查它指向的目录。'
        else:
            help_text = '后端 app.py 存在，但网页文件未安装完整。请在上面的启动目录运行 update.bat 补齐后，再运行 https.bat。'
        raise RuntimeError('缺少启动文件：\n' + paths + '\n' + help_text)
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
