from datetime import timedelta
import tempfile
from pathlib import Path
import unittest

from radar.database import Database
from radar.analytics import metrics, prepare, sales_audit
from radar.timeutil import now, stamp
from radar.web import Application
from radar.worker import Worker
from radar.security import create_session
import io
import json

PID='a'*24


class SalesAuditTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.db=Database(Path(self.temp.name)/'monitor.db')
        self.db.add_pending(PID)
        self.mid=now().replace(hour=0,minute=0,second=0,microsecond=0)
        self.current=self.mid+timedelta(hours=12)

    def tearDown(self):self.temp.cleanup()

    def add(self,sold,at,observed=None,kind='manual'):
        self.db.save_sample(PID,{'title':'统计核对测试','sold':sold,'price':8},stamp(at),'test',kind,observed_at=stamp(observed or at))

    def test_screenshot_ten_is_explained_as_422_minus_412(self):
        self.add(412,self.mid+timedelta(hours=8))
        self.add(422,self.current)
        before=self.db.rows('SELECT * FROM snapshots')
        audit=sales_audit(self.db,PID,self.current)
        self.assertEqual(audit['sales'],10)
        self.assertEqual(audit['formula'],'422 - 412 = 10')
        self.assertTrue(audit['basis']['partial'])
        self.assertEqual(audit['basis']['from'],stamp(self.mid+timedelta(hours=8)))
        self.assertTrue(audit['warnings'])
        self.assertEqual(before,self.db.rows('SELECT * FROM snapshots'))
        self.assertNotIn('cookie',str(audit).lower())

    def test_419_baseline_yields_three_without_adjustment(self):
        self.add(419,self.mid)
        self.add(422,self.current)
        audit=sales_audit(self.db,PID,self.current)
        self.assertEqual(audit['sales'],3)
        self.assertEqual(audit['formula'],'422 - 419 = 3')
        self.assertFalse(audit['basis']['partial'])
        self.assertFalse(audit['basis']['suspect'])

    def test_yesterday_increment_is_not_added_to_today(self):
        self.add(412,self.mid-timedelta(hours=2))
        self.add(419,self.mid)
        self.add(422,self.current)
        self.assertEqual(sales_audit(self.db,PID,self.current)['sales'],3)

    def test_raw_reading_and_high_water_visible_separately(self):
        self.add(412,self.mid)
        self.add(422,self.mid+timedelta(hours=2))
        self.add(415,self.current)
        audit=sales_audit(self.db,PID,self.current)
        self.assertEqual(audit['basis']['end_sold'],422)
        self.assertEqual(audit['basis']['end_raw'],415)
        self.assertTrue(audit['basis']['raw_regression'])
        result=metrics(prepare(self.db.rows('SELECT * FROM snapshots')),self.current)
        self.assertTrue(result['today_suspect'])
        self.assertIsNone(result['hot_score'])
        self.assertIsNone(result['value_score'])

    def test_late_midnight_round_marked_and_not_ranked(self):
        self.add(419,self.mid,observed=self.mid+timedelta(minutes=8),kind='formal')
        self.add(422,self.current)
        audit=sales_audit(self.db,PID,self.current)
        self.assertTrue(audit['basis']['delayed_baseline'])
        result=metrics(prepare(self.db.rows('SELECT * FROM snapshots')),self.current)
        self.assertTrue(result['score_partial'])
        self.assertIsNone(result['value_score'])

    def recovered_samples(self):
        self.add(1322, self.mid-timedelta(hours=1))
        self.add(1317, self.mid, kind='formal')
        self.add(1317, self.mid+timedelta(hours=3), kind='formal')
        self.add(1322, self.mid+timedelta(hours=4), kind='formal')
        self.add(1325, self.current, kind='formal')
        self.db.execute('UPDATE snapshots SET price=19.8')
        return self.db.rows('SELECT * FROM snapshots ORDER BY captured_at')

    def test_recovered_reading_resumes_scores_without_counting_recovery_as_sales(self):
        before = self.recovered_samples()
        result = metrics(prepare(before), self.current)
        self.assertEqual(result['today'], 3)
        self.assertEqual(result['sold'], 1325)
        self.assertAlmostEqual(result['hot_score'], 1325/3, places=4)
        self.assertAlmostEqual(result['value_score'], 19.8*3*3/1325, places=4)
        self.assertTrue(result['today_recovered'])
        self.assertTrue(result['today_suspect'])
        self.assertTrue(result['score_partial'])
        self.assertFalse(result['today_basis']['score_blocked'])
        audit = sales_audit(self.db, PID, self.current)
        self.assertEqual(audit['formula'], '1325 - 1322 = 3')
        self.assertTrue(audit['basis']['raw_regression'])
        self.assertEqual(before, self.db.rows('SELECT * FROM snapshots ORDER BY captured_at'))

    def test_recovery_does_not_use_future_readings_and_new_regression_blocks_again(self):
        rows = prepare(self.recovered_samples())
        early = metrics(rows, self.mid+timedelta(hours=3))
        self.assertFalse(early['today_recovered'])
        self.assertIsNone(early['hot_score'])
        self.add(1320, self.current+timedelta(hours=1))
        late = metrics(prepare(self.db.rows('SELECT * FROM snapshots')), self.current+timedelta(hours=1))
        self.assertEqual(late['today'], 3)
        self.assertFalse(late['today_recovered'])
        self.assertIsNone(late['value_score'])

    def test_recovered_day_stays_out_of_complete_trend_and_delayed_baseline_stays_blocked(self):
        rows = self.recovered_samples()
        tomorrow = self.mid+timedelta(days=1)
        self.add(1325, tomorrow)
        result = metrics(prepare(self.db.rows('SELECT * FROM snapshots')), tomorrow+timedelta(minutes=1))
        self.assertEqual(result['complete_days'], 0)
        self.assertIsNone(result['recent_days'][-1]['sales'])
        self.db.execute('UPDATE snapshots SET observed_at=? WHERE captured_at=?', (stamp(self.mid+timedelta(minutes=8)), stamp(self.mid)))
        delayed = metrics(prepare(self.db.rows('SELECT * FROM snapshots')), self.current)
        self.assertTrue(delayed['today_basis']['raw_recovered'])
        self.assertTrue(delayed['today_basis']['delayed_baseline'])
        self.assertFalse(delayed['today_recovered'])
        self.assertIsNone(delayed['value_score'])

    def test_legacy_missing_latest_raw_reading_does_not_claim_recovery(self):
        self.recovered_samples()
        self.db.execute('UPDATE snapshots SET raw_sold=NULL WHERE captured_at=?', (stamp(self.current),))
        result = metrics(prepare(self.db.rows('SELECT * FROM snapshots')), self.current)
        self.assertFalse(result['today_recovered'])
        self.assertIsNone(result['hot_score'])

    def test_single_snapshot_is_unknown_not_zero(self):
        self.add(422,self.current)
        audit=sales_audit(self.db,PID,self.current)
        self.assertIsNone(audit['sales'])
        self.assertIsNone(audit['formula'])

    def test_late_preview_import_keeps_original_observation_time(self):
        captured=self.mid-timedelta(minutes=2)
        self.add(419,captured)
        record=self.db.rows('SELECT * FROM snapshots')[0]
        self.assertEqual(record['observed_at'],stamp(captured))
        self.assertEqual(sales_audit(self.db,PID,self.current)['total_records'],0)

    def test_audit_endpoint_needs_login_and_allows_read_only_viewer(self):
        self.add(412,self.mid+timedelta(minutes=1))
        self.db.execute('INSERT INTO users(username,password_hash,role,created_at) VALUES (?,?,?,?)',('viewer','unused','viewer',stamp()))
        uid=self.db.rows('SELECT id FROM users')[0]['id']
        token,_=create_session(self.db,uid)
        app=Application(self.db,Worker(self.db,Path(self.temp.name)),Path(self.temp.name),Path(self.temp.name))
        def request(cookie):
            result={}
            env={'REQUEST_METHOD':'GET','PATH_INFO':'/api/sales-audit','QUERY_STRING':'product='+PID,'wsgi.input':io.BytesIO(),'HTTP_COOKIE':cookie}
            def start(status,headers):result['status']=int(status.split()[0])
            result['body']=json.loads(b''.join(app(env,start)))
            return result
        self.assertEqual(request('')['status'],401)
        response=request('radar_session='+token)
        self.assertEqual(response['status'],200)
        self.assertEqual(response['body']['product_id'],PID)
        self.assertNotIn('users',response['body'])


if __name__=='__main__':unittest.main()
