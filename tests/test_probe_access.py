import io
import json
import unittest
from unittest.mock import patch, MagicMock
import urllib.error
from probe_access import probe, probe_browser, summarize, redact
import sys
import types


class ProbeTest(unittest.TestCase):
    def test_461_ambiguous_is_not_called_ip_ban(self):
        r=summarize(461,'application/json','{}')
        self.assertEqual(r['提示线索'],[])
        self.assertIn('不能唯一判定',r['说明'])

    def test_explicit_hints_and_redaction(self):
        body=json.dumps({'code':300011,'msg':'需要安全验证 Cookie=secret token=private https://example.test/?key=secret'})
        r=summarize(461,'application/json',body)
        value=json.dumps(r,ensure_ascii=False)
        self.assertIn('验证码/安全验证',value)
        self.assertNotIn('secret',value)
        self.assertNotIn('private',value)
        self.assertNotIn('https://example.test',value)

    def test_success_never_outputs_product_data(self):
        body=json.dumps({'success':True,'data':{'template_data':[{'private':'not printed'}]}})
        r=summarize(200,'application/json',body)
        self.assertTrue(r['商品接口成功'])
        self.assertNotIn('not printed',json.dumps(r))

    def test_single_request_even_461(self):
        err=urllib.error.HTTPError('https://mall.xiaohongshu.com/',461,'blocked',{'Content-Type':'application/json'},io.BytesIO(b'{"code":300011}'))
        opener=MagicMock()
        opener.open.side_effect=err
        with patch('urllib.request.build_opener',return_value=opener):
            result=probe('a'*24)
        self.assertEqual(result['HTTP状态'],461)
        opener.open.assert_called_once()
        req=opener.open.call_args.args[0]
        self.assertIsNone(req.get_header('Cookie'))

    def test_title_only_not_hidden_script_or_body(self):
        r=summarize(461,'text/html','<html><title>安全验证</title><body>private hidden content</body><script>private</script></html>')
        self.assertEqual(r['页面标题'],'安全验证')
        self.assertNotIn('private',json.dumps(r))

    def test_arbitrary_url_or_invalid_id_rejected_before_request(self):
        with patch('urllib.request.build_opener') as opener:
            with self.assertRaises(ValueError):probe('https://localhost/')
            opener.assert_not_called()

    def test_http_200_login_page_is_reported_without_body(self):
        r=summarize(200,'text/html','<title>请先登录</title><body>private</body>')
        self.assertFalse(r['商品接口成功'])
        self.assertIn('返回信息含登录相关提示',r['提示线索'])
        self.assertNotIn('private',json.dumps(r))

    def test_browser_461_one_navigation_and_cleanup(self):
        response=MagicMock()
        response.status=461
        response.headers={'content-type':'application/json'}
        response.text.return_value='{"code":"0","msg":""}'
        page=MagicMock();page.goto.return_value=response
        context=MagicMock();context.new_page.return_value=page
        browser=MagicMock();browser.new_context.return_value=context
        runtime=MagicMock();runtime.chromium.launch.return_value=browser
        manager=MagicMock();manager.__enter__.return_value=runtime
        module=types.ModuleType('playwright.sync_api')
        module.sync_playwright=lambda:manager
        with patch.dict(sys.modules,{'playwright.sync_api':module}):
            result=probe_browser('a'*24)
        self.assertEqual(result['HTTP状态'],461)
        page.goto.assert_called_once()
        browser.close.assert_called_once()
        self.assertNotIn('user_agent',browser.new_context.call_args.kwargs)

    def test_browser_invalid_id_never_launches(self):
        with self.assertRaises(ValueError):probe_browser('not-a-product-id')


if __name__=='__main__':unittest.main()
