import contextlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock

import windows_runtime as runtime


class WindowsRuntimeTests(unittest.TestCase):
    def test_installed_project_never_calls_pip(self):
        info = {'version': [3, 12], 'bits': 64, 'missing': []}
        with patch.object(runtime, 'candidates', return_value=iter([([str(runtime.VENV)], info)])), patch.object(runtime.subprocess, 'run') as run:
            self.assertEqual(runtime.resolve_runtime(), [str(runtime.VENV)])
            run.assert_not_called()

    def test_existing_global_dependencies_reused_without_install(self):
        missing = {'version': [3, 12], 'bits': 64, 'missing': ['playwright']}
        healthy = {**missing, 'missing': []}
        with patch.object(runtime, 'candidates', return_value=iter([([str(runtime.VENV)], missing), (['global-python'], healthy)])), patch.object(runtime.subprocess, 'run') as run:
            self.assertEqual(runtime.resolve_runtime(), ['global-python'])
            run.assert_not_called()

    def test_check_is_read_only_even_when_missing(self):
        with patch.object(runtime, 'candidates', return_value=iter([])), patch.object(runtime.subprocess, 'run') as run:
            with self.assertRaises(RuntimeError):
                runtime.resolve_runtime(check=True)
            run.assert_not_called()

    def test_windows_312_offline_install_never_uses_network(self):
        with tempfile.TemporaryDirectory() as directory:
            wheels = Path(directory)
            (wheels / 'test.whl').touch()
            args = runtime.install_arguments({'version': [3, 12], 'bits': 64}, wheels)
            self.assertIn('--no-index', args)
            self.assertNotIn('--index-url', args)

    def test_different_python_does_not_use_incompatible_offline_wheels(self):
        with tempfile.TemporaryDirectory() as directory:
            wheels = Path(directory)
            (wheels / 'test.whl').touch()
            args = runtime.install_arguments({'version': [3, 11], 'bits': 64}, wheels)
            self.assertIn('--index-url', args)
            self.assertNotIn('--no-index', args)

    def test_missing_dependency_installed_only_in_project_then_verified(self):
        info = {'version': [3, 12], 'bits': 64, 'missing': ['playwright']}
        with patch.object(runtime, 'candidates', return_value=iter([([str(runtime.VENV)], info)])), patch.object(runtime.subprocess, 'run', return_value=Mock(returncode=0)) as run, patch.object(runtime, 'inspect_python', return_value={**info, 'missing': []}):
            self.assertEqual(runtime.resolve_runtime(), [str(runtime.VENV)])
            commands = [call.args[0] for call in run.call_args_list]
            self.assertTrue(all(cmd[0] == str(runtime.VENV) for cmd in commands))
            self.assertEqual(len(commands), 2)

    def test_first_update_creates_https_shortcut_without_changing_local_http_start(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'app.py').touch()
            (root / 'frontend/dist').mkdir(parents=True)
            (root / 'frontend/dist/index.html').touch()
            with patch.object(runtime, 'ROOT', root), patch.object(runtime.sys, 'argv', ['windows_runtime.py', '--no-open']), \
                    patch.object(runtime, 'resolve_runtime', return_value=['python']), \
                    patch.object(runtime.subprocess, 'call', return_value=0) as call:
                self.assertEqual(runtime.main(), 0)
                self.assertIn('--https', (root / 'https.bat').read_text())
                self.assertNotIn('--secure-cookie', call.call_args.args[0])
                (root / 'https.bat').write_text('custom launcher')
                runtime.main()
                self.assertEqual((root / 'https.bat').read_text(), 'custom launcher')


if __name__ == '__main__':
    with contextlib.redirect_stdout(io.StringIO()):
        unittest.main()
