from pathlib import Path
import tempfile
import unittest
import zipfile

from update_windows import safe_name, destination, apply_files, unpack


class UpdateTests(unittest.TestCase):
    def test_private_and_traversal_paths_never_accepted(self):
        for name in ['data/monitor.db', '.venv/python.exe', '.git/config', '.env', '../app.py', '/app.py', 'radar/../data/x.py', 'radar\\x.py', 'frontend/dist/a:secret', '.updates/x', 'frontend/node_modules/x.js']:
            self.assertFalse(safe_name(name), name)

    def test_required_code_paths_accepted(self):
        for name in ['app.py', 'radar/analytics.py', 'radar/windows_https.py', 'frontend/dist/assets/app.js', 'update.bat']:
            self.assertTrue(safe_name(name))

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
