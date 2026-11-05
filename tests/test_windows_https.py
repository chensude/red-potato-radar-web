import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from radar import windows_https as https


class WindowsHTTPSTests(unittest.TestCase):
    def test_untrusted_domains_cannot_inject_config_or_arguments(self):
        for value in ['https://example.com', 'example.com:443', 'example.com/x',
                      'example.com\n{ admin :2019 }', '*.example.com', '', None, '-x.example.com']:
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                https.domain_name(value)

    def test_saved_domain_is_used_after_updates(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / 'data/https/settings.json'
            config.parent.mkdir(parents=True)
            config.write_text(json.dumps({'domain': 'publish.example.com'}))
            self.assertEqual(https.settings(root, False), 'publish.example.com')

    def test_https_is_explicit_when_not_configured(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with self.assertRaises(RuntimeError):
                https.settings(root, False)
            self.assertEqual(https.settings(root, True), https.DEFAULT_DOMAIN)
            self.assertFalse((root / 'data').exists())

    def test_backend_is_loopback_with_secure_cookie_and_exact_origin(self):
        args = https.app_command(Path('project'), ['python.exe'], 'publish.example.com', ['--https', '--no-open'])
        self.assertEqual(args[args.index('--host') + 1], '127.0.0.1')
        self.assertEqual(args[args.index('--public-url') + 1], 'https://publish.example.com')
        self.assertIn('--secure-cookie', args)
        self.assertIn('--no-open', args)
        for extra in ['--data-dir', '--host', '--port', '--public-url']:
            with self.subTest(extra=extra), self.assertRaises(RuntimeError):
                https.app_command(Path('project'), ['python'], 'publish.example.com', [extra])

    def test_corrupt_binary_is_never_executed_or_replaced_by_network(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            binary = root / 'tools/caddy.exe'
            binary.parent.mkdir()
            binary.write_bytes(b'corrupt')
            with patch.object(https, 'urlopen') as network, self.assertRaises(RuntimeError):
                https.executable(root)
            network.assert_not_called()

    def test_failing_backend_does_not_start_proxy_or_save_enabled_state(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            child = Mock()
            child.poll.return_value = 1
            with patch.object(https.os, 'name', 'nt'), patch.object(https, 'check_ports'), \
                    patch.object(https, 'executable', return_value=root / 'tools/caddy.exe'), \
                    patch.object(https, 'allow_firewall'), patch.object(https.subprocess, 'run'), \
                    patch.object(https.subprocess, 'Popen', return_value=child) as popen:
                with self.assertRaisesRegex(RuntimeError, '后端启动失败'):
                    https.serve_https(root, ['python'], ['--https'])
                self.assertEqual(popen.call_count, 1)
                self.assertFalse((root / 'data/https/settings.json').exists())

    def test_stop_only_terminates_owned_process_and_waits(self):
        child = Mock()
        child.poll.return_value = None
        https.stop(child)
        child.terminate.assert_called_once()
        child.wait.assert_called_once_with(timeout=10)
        child.kill.assert_not_called()

    def test_proxy_failure_stops_backend_without_enabling_https(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            backend, proxy = Mock(), Mock()
            backend.poll.return_value = None
            proxy.poll.return_value = 1
            with patch.object(https, 'check_ports'), patch.object(https, 'executable', return_value=root / 'caddy.exe'), \
                    patch.object(https, 'allow_firewall'), patch.object(https.subprocess, 'run'), \
                    patch.object(https.subprocess, 'Popen', side_effect=[backend, proxy]), \
                    patch.object(https.socket, 'create_connection'), patch.object(https.time, 'sleep'):
                with self.assertRaisesRegex(RuntimeError, 'HTTPS 组件启动失败'):
                    https.serve_https(root, ['python'], ['--https'])
            backend.terminate.assert_called_once()
            backend.wait.assert_called_once()
            self.assertFalse((root / 'data/https/settings.json').exists())

    def test_proxy_config_uses_private_persistent_storage_and_no_admin_listener(self):
        config = https.caddy_config('publish.example.com', Path('private certs'))
        self.assertIn('admin off', config)
        self.assertIn('persist_config off', config)
        self.assertIn('storage file_system ', config)
        self.assertIn('reverse_proxy 127.0.0.1:8765', config)
        self.assertNotIn('tls internal', config)


if __name__ == '__main__':
    unittest.main()
