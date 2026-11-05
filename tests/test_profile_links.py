import ssl
import unittest
from unittest.mock import Mock, patch

from radar import profile_links as links


class ProfileLinksTests(unittest.TestCase):
    canonical='https://www.xiaohongshu.com/user/profile/'+'a'*24

    def test_full_homepage_in_share_text_does_not_contact_network(self):
        with patch.object(links,'redirect_location') as network:
            result=links.resolve_homepage('@测试博主 在小红书有1万个粉丝，主页>> '+self.canonical+'?xsec_token=not-stored。')
        self.assertEqual(result['profile_url'],self.canonical)
        self.assertEqual(result['name'],'测试博主')
        self.assertFalse(result['notes_available'])
        network.assert_not_called()

    def test_short_redirect_stops_at_identity_without_fetching_profile_or_login(self):
        with patch.object(links,'redirect_location',return_value=self.canonical+'?xsec_token=private') as network:
            result=links.resolve_homepage('http://xhslink.cn/o/Example?share=tracking')
        self.assertEqual(result['profile_url'],self.canonical)
        network.assert_called_once_with('https://xhslink.cn/o/Example')

    def test_untrusted_redirects_and_nonprofile_links_are_not_requested(self):
        for destination in ['http://127.0.0.1/', 'https://169.254.169.254/latest/meta-data/',
                            'https://www.xiaohongshu.com.evil.example/user/profile/'+'a'*24,
                            'https://evil@www.xiaohongshu.com/user/profile/'+'a'*24,
                            'https://www.xiaohongshu.com/login',
                            'https://www.xiaohongshu.com/explore/'+'a'*24,
                            'https://xhslink.cn:8080/o/test', 'https://xhslink.cn/o/a\r\nheader:x']:
            with self.subTest(destination=destination), patch.object(links,'redirect_location',return_value=destination) as network:
                with self.assertRaises(ValueError):
                    links.resolve_homepage('https://xhslink.cn/o/Start')
                self.assertEqual(network.call_count,1)

    def test_multiple_links_and_unsupported_input_are_rejected_without_network(self):
        for value in ['',None,'查看Ta的主页','x'*4097, self.canonical+' '+self.canonical,
                      'https://evil.example/','javascript:alert(1)','https://xhslink.cn/not-a-share']:
            with self.subTest(value=str(value)[:40]), patch.object(links,'redirect_location') as network:
                with self.assertRaises(ValueError):
                    links.resolve_homepage(value)
                network.assert_not_called()

    def test_redirect_loop_and_redirect_budget_are_bounded(self):
        with patch.object(links,'redirect_location',return_value='https://xhslink.cn/o/Start') as network:
            with self.assertRaisesRegex(ValueError,'循环'):
                links.resolve_homepage('https://xhslink.cn/o/Start')
            self.assertEqual(network.call_count,1)
        destinations=['https://xhslink.cn/o/'+str(i) for i in range(5)]
        with patch.object(links,'redirect_location',side_effect=destinations) as network:
            with self.assertRaisesRegex(ValueError,'次数过多'):
                links.resolve_homepage('https://xhslink.cn/o/Start')
            self.assertEqual(network.call_count,4)

    def test_private_dns_addresses_never_connect(self):
        for address in ['127.0.0.1','10.0.0.1','169.254.169.254','::1','::ffff:127.0.0.1']:
            dns=[(0,0,0,'',(address,443))]
            with self.subTest(address=address), patch.object(links.socket,'getaddrinfo',return_value=dns), \
                    patch.object(links,'PublicHTTPSConnection') as connection:
                with self.assertRaisesRegex(ValueError,'非公网'):
                    links.redirect_location('https://xhslink.cn/o/Test')
                connection.assert_not_called()

    def test_request_uses_strict_tls_and_closes_without_reading_body(self):
        dns=[(0,0,0,'',('8.8.8.8',443))]
        connection=Mock()
        response=connection.getresponse.return_value
        response.status=302
        response.getheader.return_value=self.canonical
        with patch.object(links.socket,'getaddrinfo',return_value=dns), \
                patch.object(links,'PublicHTTPSConnection',return_value=connection) as constructor:
            self.assertEqual(links.redirect_location('https://xhslink.cn/o/Test'),self.canonical)
            host,address,context=constructor.call_args.args
            self.assertEqual((host,address),('xhslink.cn','8.8.8.8'))
            self.assertEqual(context.verify_mode,ssl.CERT_REQUIRED)
            self.assertTrue(context.check_hostname)
        response.read.assert_not_called()
        connection.close.assert_called_once()

    def test_network_failures_are_readable_and_never_echo_private_parameters(self):
        with patch.object(links.socket,'getaddrinfo',side_effect=OSError('private-token-in-internal-error')):
            with self.assertRaisesRegex(ValueError,'暂时无法解析') as error:
                links.redirect_location('https://xhslink.cn/o/Test')
            self.assertNotIn('private-token',str(error.exception))


if __name__=='__main__':
    unittest.main()
