import io
import json
from datetime import timedelta
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from radar import analytics, security
from radar.database import Database
from radar.timeutil import now, stamp
from radar.web import Application
from radar.worker import Worker

PID = 'a' * 24


class DailySalesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db = Database(self.root / 'monitor.db')
        self.db.add_pending(PID)
        self.mid = now().replace(hour=0, minute=0, second=0, microsecond=0)
        self.current = self.mid + timedelta(hours=12)
        for name, role in [('admin', 'admin'), ('viewer', 'viewer')]:
            self.db.execute('INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)', (name, 'unused', role, stamp()))
        users = {r['username']: r['id'] for r in self.db.rows('SELECT * FROM users')}
        self.admin, self.csrf = security.create_session(self.db, users['admin'])
        self.viewer, self.view_csrf = security.create_session(self.db, users['viewer'])
        self.app = Application(self.db, Worker(self.db, self.root), self.root, self.root)
        for hour, count in [(1, 412), (4, 422), (12, 425)]:
            self.add(count, self.mid + timedelta(hours=hour))

    def tearDown(self):
        self.tmp.cleanup()

    def add(self, sold, at, pid=PID):
        self.db.add_pending(pid)
        self.db.save_sample(pid, {'title': '校准测试商品', 'shop_name': '测试店铺', 'shop_id': 'shop1', 'sold': sold, 'price': 8}, stamp(at), 'test', observed_at=stamp(at))

    def request(self, body=None, token=None, csrf=None, get=False):
        encoded = json.dumps(body or {}).encode()
        env = {'REQUEST_METHOD': 'GET' if get else 'POST', 'PATH_INFO': '/api/daily-sales',
               'QUERY_STRING': 'product=' + PID if get else '', 'CONTENT_TYPE': 'application/json',
               'CONTENT_LENGTH': str(len(encoded)), 'wsgi.input': io.BytesIO(encoded),
               'HTTP_COOKIE': 'radar_session=' + (self.admin if token is None else token),
               'HTTP_X_CSRF_TOKEN': self.csrf if csrf is None else csrf}
        result = {}
        def start(status, headers): result['status'] = int(status.split()[0])
        with patch('radar.web.now', return_value=self.current), patch('radar.analytics.now', return_value=self.current):
            result['body'] = json.loads(b''.join(self.app(env, start)))
        return result

    def body(self, sales=3):
        data = self.request(get=True)['body']
        return {'id': PID, 'day': data['day'], 'sales': sales, 'expected_sold': data['sold'], 'expected_captured_at': data['captured_at']}

    def metric(self, at=None):
        rows = analytics.prepare(self.db.rows('SELECT * FROM snapshots WHERE product_id=?', (PID,)))
        return analytics.metrics(rows, at or self.current, analytics.calibration_map(self.db, PID))

    def test_monitor_week_matches_daily_chart_even_when_baselines_are_delayed(self):
        pid = 'b' * 24
        self.db.add_pending(pid)
        sales = [50, 79, 67, 77, 64, 74]
        sold = 1
        for offset, increment in zip(range(6, 0, -1), sales):
            at = self.mid - timedelta(days=offset)
            self.db.save_sample(pid, {'title': '趋势商品', 'sold': sold, 'price': 8}, stamp(at),
                                'test', kind='formal', observed_at=stamp(at + timedelta(minutes=5)))
            sold += increment
        self.add(sold, self.mid, pid)
        self.add(sold + 27, self.current, pid)
        with patch('radar.analytics.now', return_value=self.current):
            product = next(p for p in analytics.products(self.db) if p['id'] == pid)
            chart = analytics.series(self.db, pid=pid, days=7)['points']
        self.assertEqual(product['week_points'], chart)
        self.assertEqual([point['sales'] for point in chart], sales + [27])
        self.assertEqual(product['complete_days'], 0)
        self.assertIsNone(product['avg7'])

    def test_thirteen_to_three_and_scores_update_without_rewriting_samples(self):
        before = self.db.rows('SELECT * FROM snapshots ORDER BY captured_at')
        self.assertEqual(self.metric()['today'], 13)
        self.assertEqual(self.request(self.body())['status'], 200)
        result = self.metric()
        self.assertEqual(result['today'], 3)
        self.assertEqual(result['amount'], 24)
        self.assertEqual(result['sold'], 425)
        self.assertAlmostEqual(result['hot_score'], 425 / 3, places=4)
        self.assertTrue(result['today_manual'])
        self.assertEqual(result['today_basis']['start_sold'], 422)
        self.assertIsNone(result['today_basis']['from'])
        self.assertEqual(before, self.db.rows('SELECT * FROM snapshots ORDER BY captured_at'))
        self.assertEqual(self.db.rows("SELECT COUNT(*) n FROM logs WHERE source='calibration'")[0]['n'], 1)

    def test_future_increments_continue_from_calibrated_value(self):
        self.request(self.body())
        later = self.current + timedelta(hours=1)
        self.add(426, later)
        self.assertEqual(self.metric(later)['today'], 4)
        self.assertEqual(self.metric(later)['hour'], 1)

    def test_new_day_does_not_inherit_the_correction(self):
        self.request(self.body())
        with patch('radar.analytics.now', return_value=self.current):
            today = analytics.series(self.db, pid=PID, days=1)['points'][-1]
            self.assertEqual(today['sales'], 3)
            self.assertTrue(today['manual'])
        tomorrow = self.mid + timedelta(days=1)
        self.add(426, tomorrow)
        self.add(428, tomorrow + timedelta(hours=1))
        result = self.metric(tomorrow + timedelta(hours=1))
        self.assertEqual(result['today'], 2)
        self.assertFalse(result['today_manual'])
        self.assertEqual(result['yesterday'], 4)

    def test_restore_automatic_calculation(self):
        self.request(self.body())
        body = {**self.body(), 'reset': True}
        self.assertEqual(self.request(body)['status'], 200)
        self.assertEqual(self.metric()['today'], 13)
        self.assertFalse(self.metric()['today_manual'])

    def test_zero_is_valid_and_negative_float_bool_string_and_over_total_are_rejected(self):
        for value in [-1, 1.5, True, '3', 426, None]:
            self.assertEqual(self.request(self.body(value))['status'], 400, value)
        self.assertFalse(self.db.rows('SELECT * FROM sales_calibrations'))
        self.assertEqual(self.request(self.body(0))['status'], 200)
        self.assertEqual(self.metric()['today'], 0)
        self.assertIsNone(self.metric()['hot_score'])

    def test_viewers_csrf_and_anonymous_cannot_edit(self):
        body = self.body()
        self.assertEqual(self.request(body, token='')['status'], 401)
        self.assertEqual(self.request(body, token=self.viewer, csrf=self.view_csrf)['status'], 403)
        self.assertEqual(self.request(body, csrf='invalid')['status'], 403)
        self.assertEqual(self.request(get=True, token=self.viewer)['status'], 200)
        self.assertFalse(self.db.rows('SELECT * FROM sales_calibrations'))

    def test_stale_form_and_midnight_form_rejected(self):
        body = self.body()
        self.current += timedelta(minutes=1)
        self.add(426, self.current)
        self.assertEqual(self.request(body)['status'], 400)
        body = self.body()
        self.current += timedelta(days=1)
        self.assertEqual(self.request(body)['status'], 400)
        self.assertFalse(self.db.rows('SELECT * FROM sales_calibrations'))

    def test_edit_is_product_specific_persistent_and_deleted_with_product(self):
        self.add(100, self.mid, 'b' * 24)
        self.add(105, self.current, 'b' * 24)
        self.request(self.body())
        self.db = Database(self.db.path)
        with patch('radar.analytics.now', return_value=self.current):
            products = {p['id']: p for p in analytics.products(self.db)}
        self.assertEqual(products[PID]['today'], 3)
        self.assertEqual(products['b' * 24]['today'], 5)
        self.db.delete_products([PID])
        self.assertFalse(self.db.rows('SELECT * FROM sales_calibrations'))

    def test_daily_history_shop_and_mcp_agree_hourly_history_keeps_observations(self):
        self.request(self.body())
        tomorrow = self.mid + timedelta(days=1)
        self.add(426, tomorrow)
        with patch('radar.analytics.now', return_value=tomorrow + timedelta(minutes=1)):
            daily = analytics.series(self.db, pid=PID, days=2)['points'][-2]
            self.assertEqual(daily['sales'], 4)
            self.assertTrue(daily['manual'])
            product = analytics.products(self.db)[0]
            self.assertEqual(product['recent_days'][-1]['sales'], 4)
            self.assertTrue(product['recent_days'][-1]['manual'])
            self.assertEqual(product['complete_days'], 0)
        with patch('radar.analytics.now', return_value=self.current):
            self.assertEqual(analytics.shops(self.db)[0]['today'], 3)
            from mcp_server import call
            listing = call(Database(self.db.path, readonly=True), 'list_products', {})['data']
            self.assertEqual(listing[0]['today'], 3)
        self.assertEqual(analytics.sales_audit(self.db, PID, self.current)['formula'], '425 - 422 = 3')


if __name__ == '__main__':
    unittest.main()
