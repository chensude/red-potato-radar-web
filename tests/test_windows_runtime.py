import contextlib
import io
import json
from pathlib import Path
import tempfile
import importlib.metadata
import unittest
from unittest.mock import patch, Mock

import windows_runtime as runtime


class WindowsRuntimeTests(unittest.TestCase):
    def test_https_missing_frontend_identifies_actual_file_before_starting(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'app.py').touch()
            with patch.object(runtime, 'ROOT', root), \
                    patch.object(runtime.sys, 'argv', ['windows_runtime.py', '--https']), \
                    patch.object(runtime, 'resolve_runtime') as resolve, \
                    patch.object(runtime.subprocess, 'call') as launch:
                with self.assertRaises(RuntimeError) as result:
                    runtime.main()
                self.assertIn(str(root / 'frontend/dist/index.html'), str(result.exception))
                self.assertIn('app.py 存在', str(result.exception))
                self.assertIn('update.bat', str(result.exception))
                resolve.assert_not_called()
                launch.assert_not_called()
                self.assertFalse((root / 'data').exists())

    def test_incomplete_launcher_directory_lists_missing_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.object(runtime, 'ROOT', root), \
                    patch.object(runtime.sys, 'argv', ['windows_runtime.py', '--https']), \
                    patch.object(runtime, 'resolve_runtime') as resolve:
                with self.assertRaises(RuntimeError) as result:
                    runtime.main()
                self.assertIn(str(root / 'app.py'), str(result.exception))
                self.assertIn(str(root / 'frontend/dist/index.html'), str(result.exception))
                self.assertIn('快捷方式', str(result.exception))
                self.assertNotIn('修复包', str(result.exception))
                resolve.assert_not_called()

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
            for name, version in runtime.REQUIRED.items():
                (wheels / f'{name}-{version}-py3-none-any.whl').touch()
            args = runtime.install_arguments({'version': [3, 12], 'bits': 64}, wheels)
            self.assertIn('--no-index', args)
            self.assertNotIn('--index-url', args)

    def test_old_wheel_bundle_does_not_hide_new_dependencies(self):
        with tempfile.TemporaryDirectory() as directory:
            wheels = Path(directory)
            for name in ('waitress', 'playwright'):
                (wheels / f'{name}-{runtime.REQUIRED[name]}-py3-none-any.whl').touch()
            args = runtime.install_arguments({'version': [3, 12], 'bits': 64}, wheels)
            self.assertNotIn('--no-index', args)
            self.assertIn('--index-url', args)

    def test_incompatible_native_wheel_does_not_enable_offline(self):
        with tempfile.TemporaryDirectory() as directory:
            wheels = Path(directory)
            for name, version in runtime.REQUIRED.items():
                tag = 'cp311-cp311-win_amd64' if name == 'Pillow' else 'py3-none-any'
                (wheels / f'{name}-{version}-{tag}.whl').touch()
            self.assertFalse(runtime.complete_wheelhouse(wheels))

    def test_probe_uses_every_pinned_requirement(self):
        actual = runtime.requirements(runtime.ROOT / 'requirements.txt')
        self.assertEqual(runtime.REQUIRED, actual)
        self.assertIn('Pillow', actual)
        self.assertIn('pypdf', actual)
        for name, version in actual.items():
            self.assertIn(repr(name), runtime.PROBE)
            self.assertIn(repr(version), runtime.PROBE)

    def test_probe_reports_pillow_and_pypdf_missing_in_legacy_environment(self):
        def import_module(name):
            if name.startswith('PIL') or name == 'pypdf':
                raise ModuleNotFoundError(name)
            return Mock()
        output = io.StringIO()
        with patch('importlib.metadata.version', side_effect=lambda name: runtime.REQUIRED[name]), \
                patch('importlib.import_module', side_effect=import_module), \
                contextlib.redirect_stdout(output):
            exec(runtime.PROBE, {})
        self.assertEqual(json.loads(output.getvalue())['missing'], ['Pillow', 'pypdf'])

    def test_probe_detects_broken_pillow_even_with_correct_package_version(self):
        def import_module(name):
            if name == 'PIL.Image':
                raise ImportError('native imaging module failed')
            return Mock()
        output = io.StringIO()
        with patch('importlib.metadata.version', side_effect=lambda name: runtime.REQUIRED[name]), \
                patch('importlib.import_module', side_effect=import_module), \
                contextlib.redirect_stdout(output):
            exec(runtime.PROBE, {})
        self.assertEqual(json.loads(output.getvalue())['missing'], ['Pillow'])

    def test_probe_detects_wrong_version(self):
        output = io.StringIO()
        with patch('importlib.metadata.version', side_effect=lambda name: '0.0.0' if name == 'pypdf' else runtime.REQUIRED[name]), \
                patch('importlib.import_module', return_value=Mock()), \
                contextlib.redirect_stdout(output):
            exec(runtime.PROBE, {})
        self.assertEqual(json.loads(output.getvalue())['missing'], ['pypdf'])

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

    def test_failed_offline_install_falls_back_only_inside_project_environment(self):
        import subprocess
        info = {'version': [3, 12], 'bits': 64, 'missing': ['Pillow', 'pypdf']}
        calls = [Mock(returncode=0), subprocess.CalledProcessError(1, ['pip']), Mock(returncode=0)]
        with patch.object(runtime, 'candidates', return_value=iter([([str(runtime.VENV)], info)])), \
                patch.object(runtime, 'install_arguments', side_effect=[['-m','pip','install','--no-index'],['-m','pip','install','--index-url','https://mirrors.aliyun.com/pypi/simple/']]), \
                patch.object(runtime.subprocess, 'run', side_effect=calls) as run, \
                patch.object(runtime, 'inspect_python', return_value={**info, 'missing': []}):
            self.assertEqual(runtime.resolve_runtime(), [str(runtime.VENV)])
            self.assertEqual(run.call_count, 3)
            self.assertTrue(all(call.args[0][0] == str(runtime.VENV) for call in run.call_args_list))

    def test_mirror_missing_pinned_release_falls_back_to_official_pypi(self):
        import subprocess
        info = {'version': [3, 12], 'bits': 64, 'missing': ['boto3']}
        calls = [Mock(returncode=0), subprocess.CalledProcessError(1, ['pip']), Mock(returncode=0)]
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(runtime, 'candidates', return_value=iter([([str(runtime.VENV)], info)])), \
                patch.object(runtime.subprocess, 'run', side_effect=calls) as run, \
                patch.object(runtime, 'inspect_python', return_value={**info, 'missing': []}):
            with patch.object(runtime, 'ROOT', Path(directory)):
                self.assertEqual(runtime.resolve_runtime(), [str(runtime.VENV)])
            commands = [call.args[0] for call in run.call_args_list]
            self.assertIn('https://mirrors.aliyun.com/pypi/simple/', commands[1])
            self.assertIn('https://pypi.org/simple', commands[2])
            for command in commands[1:]:
                self.assertEqual(command[0], str(runtime.VENV))
                self.assertIn('-r', command)
                self.assertNotIn('--extra-index-url', command)
                self.assertNotIn('--trusted-host', command)

    def test_failed_offline_and_mirror_try_official_only_once(self):
        import subprocess
        info = {'version': [3, 12], 'bits': 64}
        installs = [['-m','pip','install','--no-index'],
                    ['-m','pip','install','--index-url','https://mirrors.aliyun.com/pypi/simple/'],
                    ['-m','pip','install','--index-url','https://pypi.org/simple']]
        with patch.object(runtime, 'install_arguments', side_effect=installs), \
                patch.object(runtime.subprocess, 'run', side_effect=[subprocess.CalledProcessError(1, ['pip']), subprocess.CalledProcessError(1, ['pip']), Mock(returncode=0)]) as run:
            runtime.install_dependencies([str(runtime.VENV)], info, Path('test-wheels'))
            self.assertEqual(run.call_count, 3)
            self.assertIn('https://pypi.org/simple', run.call_args.args[0])

    def test_all_indexes_failing_preserves_error_without_starting_application(self):
        import subprocess
        info = {'version': [3, 12], 'bits': 64, 'missing': ['boto3']}
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(runtime, 'ROOT', Path(directory)), \
                patch.object(runtime, 'candidates', return_value=iter([([str(runtime.VENV)], info)])), \
                patch.object(runtime.subprocess, 'run', side_effect=[Mock(returncode=0), subprocess.CalledProcessError(1, ['mirror']), subprocess.CalledProcessError(1, ['official'])]) as run, \
                patch.object(runtime, 'inspect_python') as inspect, \
                patch.object(runtime.subprocess, 'call') as launch:
            with self.assertRaises(subprocess.CalledProcessError):runtime.resolve_runtime()
            self.assertEqual(run.call_count, 3)
            inspect.assert_not_called();launch.assert_not_called()
            self.assertFalse((Path(directory)/'data').exists())

    def test_first_update_creates_https_shortcut_without_changing_local_http_start(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'app.py').touch()
            (root / 'frontend/dist').mkdir(parents=True)
            (root / 'frontend/dist/index.html').touch()
            with patch.object(runtime, 'ROOT', root), patch.object(runtime.sys, 'argv', ['windows_runtime.py', '--no-open']), \
                    patch.object(runtime, 'resolve_runtime', return_value=['python']), \
                    patch('radar.windows_services.serve_http', return_value=0) as call:
                self.assertEqual(runtime.main(), 0)
                self.assertIn('--https', (root / 'https.bat').read_text())
                self.assertEqual(call.call_args.args,(root,['python'],['--no-open']))
                (root / 'https.bat').write_text('custom launcher')
                runtime.main()
                self.assertEqual((root / 'https.bat').read_text(), 'custom launcher')


if __name__ == '__main__':
    with contextlib.redirect_stdout(io.StringIO()):
        unittest.main()
