"""Update an existing Windows source deployment without tracking business data."""
from contextlib import ExitStack, closing
from datetime import datetime
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent
REPOSITORY = 'https://github.com/chensude/red-potato-radar-web.git'
ROOT_FILES = {'app.py', 'server_entry.py', 'mcp_server.py', 'windows_runtime.py',
              'update_windows.py', 'start.bat', 'install.bat', 'update.bat',
              '启动红薯雷达.bat', '安装依赖.bat', 'requirements.txt', 'README.md',
              'Windows更新说明.md', 'https.bat', 'Windows-HTTPS说明.md'}
REQUIRED_FILES = {'app.py', 'windows_runtime.py', 'requirements.txt',
                  'frontend/dist/index.html'}


def safe_name(name):
    if not isinstance(name, str):
        return False
    path = PurePosixPath(name)
    if not name or '\\' in name or ':' in name or path.is_absolute() or '..' in path.parts or str(path) != name:
        return False
    return name in ROOT_FILES or (name.startswith('radar/') and name.endswith('.py')) or name.startswith('frontend/dist/')


def destination(root, name):
    if not safe_name(name):
        raise ValueError('更新包含不允许覆盖的路径：' + name)
    root = root.resolve()
    target = root / name
    target.resolve().relative_to(root)
    for parent in (target, *target.parents):
        if parent == root:
            break
        if parent.is_symlink() or (hasattr(os.path, 'isjunction') and os.path.isjunction(parent)):
            raise ValueError('更新路径包含链接：' + name)
    return target


def installation_is_complete(root, state, commit):
    """A matching version alone does not mean its installed files still exist."""
    if state.get('commit') != commit:
        return False
    recorded = state.get('files', [])
    if not isinstance(recorded, list):
        return False
    names = REQUIRED_FILES | {name for name in recorded if safe_name(name)}
    return all(destination(root, name).is_file() for name in sorted(names))


def unpack(archive, stage):
    names = []
    seen = set()
    with zipfile.ZipFile(archive) as package:
        if sum(item.file_size for item in package.infolist()) > 100 * 1024 * 1024:
            raise ValueError('更新包大小异常')
        for item in package.infolist():
            if item.is_dir() or not safe_name(item.filename):
                continue
            if stat.S_ISLNK(item.external_attr >> 16) or item.filename.casefold() in seen:
                raise ValueError('更新包包含链接或重复路径')
            seen.add(item.filename.casefold())
            target = destination(stage, item.filename)
            target.parent.mkdir(parents=True, exist_ok=True)
            contents = package.read(item)
            if item.filename.endswith('.bat'):
                contents.decode('ascii')
                contents = contents.replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
            target.write_bytes(contents)
            names.append(item.filename)
    if not REQUIRED_FILES.issubset(names):
        raise ValueError('仓库缺少必要运行文件；尚未覆盖本机代码')
    for name in names:
        if name.endswith('.py'):
            compile((stage / name).read_bytes(), name, 'exec')
    return names


def apply_files(root, stage, backup, names, previous, verify):
    changes = sorted(set(names) | {name for name in previous if safe_name(name)})
    existed = set()
    for name in changes:
        target = destination(root, name)
        if target.is_file():
            saved = backup / 'files' / name
            saved.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, saved)
            existed.add(name)
    touched = []
    try:
        for name in changes:
            target = destination(root, name)
            touched.append(name)
            if name in names:
                target.parent.mkdir(parents=True, exist_ok=True)
                pending = target.with_name(target.name + '.radar-update-tmp')
                try:
                    shutil.copy2(stage / name, pending)
                    os.replace(pending, target)
                finally:
                    pending.unlink(missing_ok=True)
            else:
                target.unlink(missing_ok=True)
        verify()
    except BaseException:
        for name in reversed(touched):
            target = destination(root, name)
            if name in existed:
                shutil.copy2(backup / 'files' / name, target)
            else:
                target.unlink(missing_ok=True)
        raise


def find_git():
    for candidate in [shutil.which('git'), r'C:\Program Files\Git\cmd\git.exe',
                      r'C:\Program Files (x86)\Git\cmd\git.exe']:
        if candidate and Path(candidate).is_file():
            return candidate
    raise RuntimeError('服务器尚未安装 Git for Windows。安装后重新双击 update.bat：https://git-scm.com/download/win')


def git_command(git, directory, *args):
    return subprocess.check_output([git, '-C', str(directory), *args], text=True, encoding='utf-8', timeout=300).strip()


def lock_file(stack, path):
    import msvcrt
    handle = stack.enter_context(path.open('a+b'))
    if handle.tell() == 0:
        handle.write(b'0')
        handle.flush()
    handle.seek(0)
    try:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        raise RuntimeError('服务或安装程序仍在运行。关闭原来的启动、安装窗口，再运行 update.bat；若由计划任务启动，请先停止对应任务。')


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8', errors='replace')
    if os.name != 'nt' or not (ROOT / 'app.py').is_file():
        raise RuntimeError('此工具应放在 Windows 服务器包含 app.py 的项目文件夹中运行。')
    git = find_git()
    workspace = ROOT / '.updates'
    if workspace.is_symlink() or workspace.resolve().parent != ROOT.resolve():
        raise RuntimeError('更新目录不能是外部链接')
    workspace.mkdir(exist_ok=True)
    cache = workspace / 'repository'
    cache.mkdir(exist_ok=True)
    if cache.resolve().parent != workspace.resolve():
        raise RuntimeError('仓库缓存目录不能是外部链接')
    if not (cache / '.git').is_dir():
        git_command(git, cache, 'init')
    if Path(git_command(git, cache, 'rev-parse', '--show-toplevel')).resolve() != cache.resolve():
        raise RuntimeError('仓库缓存目录异常')
    print('正在下载 main 分支代码；首次访问私有仓库时，Git 可能要求浏览器授权。', flush=True)
    git_command(git, cache, 'fetch', '--depth=1', REPOSITORY, 'main')
    commit = git_command(git, cache, 'rev-parse', 'FETCH_HEAD')
    state_file = workspace / 'installed.json'
    state = json.loads(state_file.read_text(encoding='utf-8')) if state_file.exists() else {}
    if installation_is_complete(ROOT, state, commit):
        print('当前已是该工具上次安装的版本，将检查环境并启动。', flush=True)
    else:
        if state.get('commit') == commit:
            print('当前版本有运行文件缺失，将重新补齐。', flush=True)
        with tempfile.TemporaryDirectory(prefix='incoming-', dir=workspace) as temporary:
            temporary = Path(temporary)
            archive = temporary / 'code.zip'
            git_command(git, cache, 'archive', '--format=zip', '--output=' + str(archive), commit)
            stage = temporary / 'files'
            stage.mkdir()
            names = unpack(archive, stage)
            with ExitStack() as locks:
                lock_file(locks, ROOT / '.windows-runtime.lock')
                database = ROOT / 'data/monitor.db'
                if database.exists():
                    lock_file(locks, ROOT / 'data/server.lock')
                backup = workspace / 'backups' / (datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '-' + commit[:8])
                backup.mkdir(parents=True)
                if database.exists():
                    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as source, closing(sqlite3.connect(backup / 'monitor.db')) as copy:
                        source.backup(copy)
                # This process holds the runtime lock. Call only the resolver in
                # a fresh subprocess so it sees the newly installed module.
                def verify_dependencies():
                    probe = 'import windows_runtime as w; w.resolve_runtime(check=False)'
                    subprocess.run([sys.executable, '-c', probe], cwd=ROOT, check=True, timeout=600)
                print('正在备份并更新代码；已装好的依赖直接复用，缺少时才补齐。', flush=True)
                apply_files(ROOT, stage, backup, names, state.get('files', []), verify_dependencies)
                state_file.write_text(json.dumps({'commit': commit, 'files': names}, ensure_ascii=False), encoding='utf-8')
                print('更新完成：' + commit[:8] + '\n备份位置：' + str(backup), flush=True)
    if '--no-start' not in sys.argv:
        print('正在启动服务，关闭此窗口会停止服务。', flush=True)
        return subprocess.call([sys.executable, '-u', str(ROOT / 'windows_runtime.py'), '--no-open'], cwd=ROOT)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print('\n更新未完成：' + str(error), flush=True)
        print('未修改账号和商品数据。请保留上面的具体报错；更新中的代码复制或依赖检查失败时会恢复旧代码。', flush=True)
        sys.exit(1)
