from contextlib import redirect_stdout, redirect_stderr
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

import update_windows as updater
from update_windows import (REQUIRED_FILES, safe_name, destination, apply_files,
                            installation_is_complete, unpack)


class UpdateTests(unittest.TestCase):
    def test_private_and_traversal_paths_never_accepted(self):
        for name in ['data/monitor.db', '.venv/python.exe', '.git/config', '.env', '../app.py', '/app.py', 'radar/../data/x.py', 'radar\\x.py', 'frontend/dist/a:secret', '.updates/x', 'frontend/node_modules/x.js']:
            self.assertFalse(safe_name(name), name)

    def test_required_code_paths_accepted(self):
        for name in ['app.py', 'radar/analytics.py', 'radar/windows_https.py', 'radar/windows_services.py', 'radar/service_state.py', 'frontend/dist/assets/app.js', 'update.bat']:
            self.assertTrue(safe_name(name))

    def test_same_version_with_complete_files_does_not_reinstall(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            names = REQUIRED_FILES | {'frontend/dist/assets/app.js', 'radar/web.py'}
            for name in names:
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.touch()
            state = {'commit': 'current', 'files': sorted(names)}
            self.assertTrue(installation_is_complete(root, state, 'current'))
            self.assertFalse(installation_is_complete(root, state, 'new-version'))

    def test_same_version_missing_frontend_file_requires_repair(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            names = REQUIRED_FILES | {'frontend/dist/assets/app.js'}
            for name in names:
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.touch()
            state = {'commit': 'current', 'files': sorted(names)}
            for name in ['frontend/dist/index.html', 'frontend/dist/assets/app.js']:
                with self.subTest(name=name):
                    (root / name).unlink()
                    self.assertFalse(installation_is_complete(root, state, 'current'))
                    (root / name).touch()

    def test_required_files_are_checked_even_without_recorded_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            state = {'commit': 'current'}
            for name in REQUIRED_FILES:
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.touch()
            self.assertTrue(installation_is_complete(root, state, 'current'))
            for name in REQUIRED_FILES:
                with self.subTest(name=name):
                    (root / name).unlink()
                    self.assertFalse(installation_is_complete(root, state, 'current'))
                    (root / name).touch()

    def test_installation_check_never_accesses_invalid_manifest_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in REQUIRED_FILES:
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.touch()
            invalid = ['data/monitor.db', '.venv/python.exe', '../app.py',
                       'frontend/dist/../../data/monitor.db', 'C:/private.txt',
                       None, 42]
            state = {'commit': 'current', 'files': [*sorted(REQUIRED_FILES), *invalid]}
            with patch('update_windows.destination', wraps=destination) as checked:
                self.assertTrue(installation_is_complete(root, state, 'current'))
            self.assertEqual({call.args[1] for call in checked.call_args_list}, REQUIRED_FILES)

    def test_main_repairs_same_version_missing_frontend_without_starting_server(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'app.py').write_text('# existing application\n')
            (root / 'windows_runtime.py').write_text('# existing launcher\n')
            (root / 'requirements.txt').write_text('Pillow==11.1.0\n')
            (root / 'data').mkdir()
            (root / 'data/keep.txt').write_bytes(b'private-data-sentinel')
            (root / '.venv').mkdir()
            (root / '.venv/keep.txt').write_bytes(b'existing-environment')
            workspace = root / '.updates'
            workspace.mkdir()
            files = sorted(REQUIRED_FILES | {'frontend/dist/assets/app.js'})
            (workspace / 'installed.json').write_text(json.dumps({
                'commit': 'same-commit', 'files': files,
            }), encoding='utf-8')
            archive_files = {
                'app.py': '# current application\n',
                'windows_runtime.py': '# current launcher\n',
                'requirements.txt': 'Pillow==11.1.0\n',
                'frontend/dist/index.html': '<script src="/assets/app.js"></script>',
                'frontend/dist/assets/app.js': 'console.log("ready");',
                'data/keep.txt': 'must not replace private data',
            }

            def local_git(git, cache, *args):
                self.assertEqual(cache, workspace / 'repository')
                if args == ('rev-parse', '--show-toplevel'):
                    return str(cache)
                if args == ('rev-parse', 'FETCH_HEAD'):
                    return 'same-commit'
                if args[0] == 'archive':
                    archive = Path(next(arg.removeprefix('--output=')
                                        for arg in args if arg.startswith('--output=')))
                    with zipfile.ZipFile(archive, 'w') as package:
                        for name, contents in archive_files.items():
                            package.writestr(name, contents)
                    return ''
                self.assertIn(args[0], ('init', 'fetch'))
                return ''

            # Replace the module's platform view, not global os.name/Path behavior.
            windows_os = SimpleNamespace(name='nt', path=updater.os.path,
                                         replace=updater.os.replace)
            with patch.object(updater, 'ROOT', root), \
                    patch.object(updater, 'os', windows_os), \
                    patch.object(updater, 'find_git', return_value='mock-git'), \
                    patch.object(updater, 'git_command', side_effect=local_git), \
                    patch.object(updater, 'lock_file') as lock, \
                    patch.object(updater.subprocess, 'run') as dependencies, \
                    patch.object(updater.subprocess, 'call') as start, \
                    patch.object(updater.sys, 'argv', ['update_windows.py', '--no-start']), \
                    redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                self.assertEqual(updater.main(), 0)

            self.assertEqual((root / 'frontend/dist/index.html').read_text(),
                             archive_files['frontend/dist/index.html'])
            self.assertEqual((root / 'frontend/dist/assets/app.js').read_text(),
                             archive_files['frontend/dist/assets/app.js'])
            backups = list((workspace / 'backups').iterdir())
            self.assertEqual(len(backups), 1)
            self.assertEqual((backups[0] / 'files/app.py').read_text(),
                             '# existing application\n')
            self.assertEqual((root / 'data/keep.txt').read_bytes(), b'private-data-sentinel')
            self.assertEqual((root / '.venv/keep.txt').read_bytes(), b'existing-environment')
            self.assertTrue(installation_is_complete(root,
                json.loads((workspace / 'installed.json').read_text(encoding='utf-8')),
                'same-commit'))
            lock.assert_called_once()
            self.assertEqual(lock.call_args.args[1], root / '.windows-runtime.lock')
            dependencies.assert_called_once()
            self.assertEqual(dependencies.call_args.kwargs['cwd'], root)
            start.assert_not_called()

    def test_copy_failure_restores_code_and_leaves_data_intact(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'project'
            stage = Path(directory) / 'stage'
            backup = Path(directory) / 'backup'
            root.mkdir(); stage.mkdir()
            (root / 'app.py').write_text('old')
            (stage / 'app.py').write_text('new')
            (stage / 'windows_runtime.py').write_text('new-file')
            (root / 'data').mkdir()
            (root / 'data/monitor.db').write_bytes(b'private')
            def fail():
                raise RuntimeError('dependency failure')
            with self.assertRaises(RuntimeError):
                apply_files(root, stage, backup, ['app.py', 'windows_runtime.py'], [], fail)
            self.assertEqual((root / 'app.py').read_text(), 'old')
            self.assertFalse((root / 'windows_runtime.py').exists())
            self.assertEqual((root / 'data/monitor.db').read_bytes(), b'private')
            self.assertEqual((backup / 'files/app.py').read_text(), 'old')

    def test_success_removes_only_previously_managed_code(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'project'
            stage = Path(directory) / 'stage'
            root.mkdir(); stage.mkdir()
            (root / 'app.py').write_text('old')
            (root / 'custom.txt').write_text('keep')
            (stage / 'app.py').write_text('new')
            (root / 'radar').mkdir()
            (root / 'radar/old.py').write_text('obsolete')
            apply_files(root, stage, Path(directory) / 'backup', ['app.py'], ['radar/old.py', 'custom.txt', 'data/monitor.db'], lambda: None)
            self.assertEqual((root / 'app.py').read_text(), 'new')
            self.assertFalse((root / 'radar/old.py').exists())
            self.assertEqual((root / 'custom.txt').read_text(), 'keep')

    def test_invalid_python_rejected_before_apply(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / 'code.zip'
            with zipfile.ZipFile(archive, 'w') as z:
                for name in ['app.py', 'windows_runtime.py']:
                    z.writestr(name, 'def broken(')
                z.writestr('requirements.txt', '')
                z.writestr('frontend/dist/index.html', 'ok')
            with self.assertRaises(SyntaxError):
                unpack(archive, Path(directory) / 'stage')

    def test_packaged_private_data_ignored(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / 'code.zip'
            with zipfile.ZipFile(archive, 'w') as z:
                for name in ['app.py', 'windows_runtime.py']:
                    z.writestr(name, 'pass')
                z.writestr('requirements.txt', '')
                z.writestr('frontend/dist/index.html', 'ok')
                z.writestr('data/monitor.db', 'NEVER COPY')
            stage = Path(directory) / 'stage'
            self.assertNotIn('data/monitor.db', unpack(archive, stage))
            self.assertFalse((stage / 'data').exists())

    def test_git_archive_launchers_restored_to_windows_line_endings(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / 'code.zip'
            with zipfile.ZipFile(archive, 'w') as z:
                for name in ['app.py', 'windows_runtime.py']:
                    z.writestr(name, 'pass')
                z.writestr('requirements.txt', '')
                z.writestr('frontend/dist/index.html', 'ok')
                z.writestr('start.bat', b'@echo off\necho Ready\n')
            stage = Path(directory) / 'stage'
            unpack(archive, stage)
            self.assertEqual((stage / 'start.bat').read_bytes(), b'@echo off\r\necho Ready\r\n')


if __name__ == '__main__':
    unittest.main()
