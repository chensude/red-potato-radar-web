import json
import io
import hashlib
from pathlib import Path
import ssl
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.error import URLError

from radar import windows_https as https


class WindowsHTTPSTests(unittest.TestCase):
    def test_system_certificate_success_does_not_change_tls_context(self):
        response = Mock()
        with patch.object(https, 'urlopen', return_value=response) as request:
            self.assertIs(https.open_download(), response)
            request.assert_called_once_with(https.DOWNLOAD, timeout=60)

    def test_missing_system_root_retries_with_strict_mozilla_trust(self):
        response = Mock()
        error = URLError(ssl.SSLCertVerificationError('missing issuer'))
        with patch.object(https, 'urlopen', side_effect=[error, response]) as request:
            self.assertIs(https.open_download(), response)
            self.assertEqual(request.call_count, 2)
            context = request.call_args.kwargs['context']
            self.assertTrue(context.check_hostname)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            self.assertGreater(len(context.get_ca_certs()), 100)
            self.assertEqual(request.call_args.args[0], https.DOWNLOAD)

    def test_network_errors_do_not_trigger_certificate_fallback(self):
        with patch.object(https, 'urlopen', side_effect=URLError('connection reset')) as request:
            with self.assertRaises(URLError):
                https.open_download()
            self.assertEqual(request.call_count, 1)

    def test_invalid_certificate_is_rejected_after_fallback(self):
        error = URLError(ssl.SSLCertVerificationError('hostname mismatch'))
        with patch.object(https, 'urlopen', side_effect=error) as request:
            with self.assertRaisesRegex(RuntimeError, '证书验证仍未通过'):
                https.open_download()
            self.assertEqual(request.call_count, 2)

    def test_download_is_hash_checked_before_becoming_executable(self):
        contents = b'MZ-test-fixture'
        for expected, accepted in [(hashlib.sha256(contents).hexdigest(), True), ('incorrect', False)]:
            with self.subTest(accepted=accepted), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                with patch.object(https, 'open_download', return_value=io.BytesIO(contents)), \
                        patch.object(https, 'CADDY_SHA256', expected):
                    if accepted:
                        self.assertEqual(https.executable(root).read_bytes(), contents)
                    else:
                        with self.assertRaisesRegex(RuntimeError, '校验不通过'):
                            https.executable(root)
                        self.assertFalse((root / 'tools/caddy.exe').exists())
                self.assertFalse((root / 'tools/caddy.download').exists())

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
            service = Mock();service.start.side_effect=RuntimeError('后端启动失败')
            with patch.object(https.os, 'name', 'nt'), patch.object(https, 'check_ports'), \
                    patch.object(https, 'executable', return_value=root / 'tools/caddy.exe'), \
                    patch.object(https, 'allow_firewall'), patch.object(https.subprocess, 'run'), \
                    patch.object(https, 'Services') as managed:
                managed.return_value.__enter__.return_value=service
                with self.assertRaisesRegex(RuntimeError, '后端启动失败'):
                    https.serve_https(root, ['python'], ['--https'])
                service.start_worker.assert_not_called();service.spawn.assert_not_called()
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
            service, proxy = Mock(), Mock()
            proxy.poll.return_value = 1
            service.spawn.return_value=proxy
            with patch.object(https, 'check_ports'), patch.object(https, 'executable', return_value=root / 'caddy.exe'), \
                    patch.object(https, 'allow_firewall'), patch.object(https.subprocess, 'run'), \
                    patch.object(https, 'Services') as managed, patch.object(https.time, 'sleep'):
                managed.return_value.__enter__.return_value=service
                with self.assertRaisesRegex(RuntimeError, 'HTTPS 组件启动失败'):
                    https.serve_https(root, ['python'], ['--https'])
            service.start_worker.assert_called_once();managed.return_value.__exit__.assert_called_once()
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
