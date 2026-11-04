"""Deployment checks with mocked system commands; never alter the host or contact a server."""
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
BASH = shutil.which('bash') if os.name != 'nt' else r'C:\Program Files\Git\bin\bash.exe'


@unittest.skipUnless(Path(BASH or '').is_file(), 'Bash is required for deployment script checks')
class LinuxDeployTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name) / 'project with spaces'
        self.dir.mkdir()
        self.bin = self.dir / 'mock-bin'
        self.bin.mkdir()
        self.log = self.dir / 'commands.log'
        for name in ('deploy.sh', 'linux_install.sh', 'compose.yaml', 'compose.https.yaml', 'Caddyfile'):
            shutil.copyfile(ROOT / name, self.dir / name)
        # Only this temporary copy skips root and uses a synthetic OS; originals remain intact.
        script = (self.dir / 'deploy.sh').read_text(encoding='utf-8')
        script = script.replace('if ((EUID != 0)); then', 'if false; then')
        (self.dir / 'deploy.sh').write_bytes(script.encode('utf-8'))
        fixture = self.dir / 'os-release.fixture'
        fixture.write_text('ID=tencentos\nVERSION_ID=4.0\nPRETTY_NAME="TencentOS Server 4.0"\n', encoding='ascii')
        helper = (self.dir / 'linux_install.sh').read_text(encoding='utf-8')
        helper = helper.replace('[[ -f /etc/os-release ]]', '[[ -f "'+fixture.as_posix()+'" ]]')
        helper = helper.replace('. /etc/os-release', '. "'+fixture.as_posix()+'"')
        (self.dir / 'linux_install.sh').write_bytes(helper.encode('utf-8'))
        (self.dir / 'app.py').write_text('# fixture', encoding='ascii')
        (self.dir / 'frontend' / 'dist').mkdir(parents=True)
        (self.dir / 'frontend' / 'dist' / 'index.html').write_text('test', encoding='ascii')
        self.mock('uname', 'if [[ "$1" == -m ]]; then echo x86_64; else echo Linux; fi')
        self.mock('systemctl', 'echo "systemctl $*" >> "$MOCK_LOG"')
        self.mock('curl', 'echo "curl $*" >> "$MOCK_LOG"')
        self.mock('dnf', 'echo "dnf $*" >> "$MOCK_LOG"')
        self.mock('docker', '''
echo "docker $*" >> "$MOCK_LOG"
if [[ "$1" == info || "$1" == buildx ]]; then exit 0; fi
if [[ "$1" == compose && "$2" == version ]]; then exit 0; fi
while (($#)); do
 case "$1" in
  config) exit 0 ;;
  build) [[ "${MOCK_FAIL_BUILD:-0}" != 1 ]]; exit $? ;;
  ps) [[ "${MOCK_RUNNING:-0}" != 1 ]] || echo mock-container; exit 0 ;;
  up|restart|stop|logs) exit 0 ;;
  exec)
   case "$*" in
    *'test -f /app/data/setup-token.txt'*) exit 0 ;;
    *'cat /app/data/setup-token.txt'*) echo TEST_ONLY_SETUP_TOKEN; exit 0 ;;
    *sqlite3*) printf 'SQLite format 3 mock backup'; exit 0 ;;
    *) exit 0 ;;
   esac ;;
 esac
 shift
done
exit 1
''')

    def mock(self, name, code):
        path = self.bin / name
        path.write_bytes(('#!/usr/bin/env bash\nset -eu\n' + code + '\n').encode('utf-8'))
        path.chmod(0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def run_bash(self, command, args=(), extra=None):
        env = {**os.environ, 'MOCK_LOG': self.log.as_posix(), **(extra or {})}
        # Set the PATH within Bash so Git's path translation cannot split paths with spaces.
        script = 'mock_path="$1"; if command -v cygpath >/dev/null; then mock_path="$(cygpath -u "$1")"; fi; export PATH="$mock_path:$PATH"; shift; ' + command
        return subprocess.run([BASH, '--noprofile', '--norc', '-c', script, 'test', self.bin.as_posix(), *args],
                              cwd=self.dir, env=env, input='', capture_output=True, text=True,
                              encoding='utf-8', errors='replace', timeout=15)

    def deploy(self, *args, extra=None):
        return self.run_bash('bash "$@"', ((self.dir / 'deploy.sh').as_posix(), *args), extra)

    def assert_ok(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_bash_syntax_and_line_endings(self):
        for name in ('deploy.sh', 'linux_install.sh'):
            content = (ROOT / name).read_bytes()
            self.assertNotIn(b'\r', content)
            self.assertFalse(content.startswith(b'\xef\xbb\xbf'))
            p = subprocess.run([BASH, '-n', (ROOT/name).as_posix()], capture_output=True)
            self.assertEqual(p.returncode, 0, p.stderr)

    def test_first_ip_deployment(self):
        p = self.deploy('--domain', '', '--ip', '203.0.113.10', '--port', '8765')
        self.assert_ok(p)
        self.assertIn('http://203.0.113.10:8765', p.stdout)
        self.assertIn('TEST_ONLY_SETUP_TOKEN', p.stdout)
        self.assertIn('RADAR_BIND_IP=0.0.0.0', (self.dir/'.deploy.env').read_text())

    def test_https_uses_loopback_for_backend(self):
        p = self.deploy('--domain', 'radar.example.com')
        self.assert_ok(p)
        cfg = (self.dir/'.deploy.env').read_text()
        self.assertIn('RADAR_BIND_IP=127.0.0.1', cfg)
        self.assertIn('RADAR_PUBLIC_URL=https://radar.example.com', cfg)
        self.assertIn('compose.https.yaml', self.log.read_text())

    def test_rerun_preserves_configuration_and_backs_up(self):
        self.assert_ok(self.deploy('--domain', 'radar.example.com'))
        config = (self.dir/'.deploy.env').read_bytes()
        self.assert_ok(self.deploy(extra={'MOCK_RUNNING':'1'}))
        self.assertEqual(config, (self.dir/'.deploy.env').read_bytes())
        self.assertTrue(any(p.stat().st_size for p in (self.dir/'backups').glob('*.db')))

    def test_build_failure_never_replaces_running_container(self):
        p = self.deploy('--domain', '', extra={'MOCK_FAIL_BUILD':'1'})
        self.assertNotEqual(p.returncode, 0)
        commands = self.log.read_text()
        self.assertNotIn(' up ', commands)
        self.assertNotIn(' stop', commands)

    def test_invalid_inputs_fail_before_any_system_command(self):
        for args in (('--domain','$(touch bad).example.com'), ('--domain','https://example.com'),
                     ('--domain','bad..example.com'), ('--port','0'), ('--port','99999'),
                     ('--ip','999.0.0.1')):
            self.assertNotEqual(self.deploy(*args).returncode, 0)
        self.assertFalse(self.log.exists())

    def test_stop_does_not_remove_volume(self):
        self.assert_ok(self.deploy('--domain',''))
        self.assert_ok(self.deploy('stop'))
        commands = self.log.read_text()
        self.assertNotIn(' down ', commands)
        self.assertNotIn('volume rm', commands)

    def test_tencent4_uses_moby_and_never_apt(self):
        p = self.run_bash('source "$1"; RADAR_OS_ID=tencentos; RADAR_OS_VERSION=4.0; radar_install_engine',
                          ((self.dir/'linux_install.sh').as_posix(),))
        self.assert_ok(p)
        commands = self.log.read_text()
        self.assertIn('dnf install -y moby', commands)
        self.assertNotIn('apt', commands)
        self.assertNotIn('docker-ce.repo', commands)

    def test_tencent3_uses_docker_ce(self):
        p = self.run_bash('source "$1"; RADAR_OS_ID=tencentos; RADAR_OS_VERSION=3.1; radar_install_engine',
                          ((self.dir/'linux_install.sh').as_posix(),))
        self.assert_ok(p)
        self.assertIn('dnf install -y docker-ce --nobest', self.log.read_text())

    def test_detect_tencentos_metadata(self):
        p = self.run_bash('info(){ :; }; source "$1"; radar_detect_system; printf "%s:%s" "$RADAR_OS_ID" "$RADAR_OS_VERSION"',
                          ((self.dir/'linux_install.sh').as_posix(),))
        self.assert_ok(p)
        self.assertEqual(p.stdout, 'tencentos:4.0')


class ContainerEntryTest(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location('server_entry_test', ROOT/'server_entry.py')
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)

    def test_https_enables_secure_cookie_and_origin(self):
        with patch.dict(os.environ, {'RADAR_PUBLIC_URL':'https://radar.example.com'}):
            args = self.module.arguments()
        self.assertIn('--secure-cookie', args)
        self.assertIn('https://radar.example.com', args)

    def test_reject_untrusted_public_urls(self):
        for value in ('http://example.com','https://user:pass@example.com','https://example.com/path'):
            with patch.dict(os.environ, {'RADAR_PUBLIC_URL':value}):
                with self.assertRaises(ValueError):self.module.arguments()

    def test_http_mode_has_no_secure_cookie_flag(self):
        with patch.dict(os.environ, {'RADAR_PUBLIC_URL':''}):
            args = self.module.arguments()
        self.assertNotIn('--secure-cookie', args)
        self.assertIn('--no-open', args)


if __name__ == '__main__': unittest.main()
