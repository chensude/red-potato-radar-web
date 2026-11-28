import base64
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock
import zipfile

from radar import course_calendar as calendar
from radar.course_studio import CourseStudio
from radar.database import Database
from radar.publishing import PublishError
from radar.studio import Studio


def workbook():
    out = io.BytesIO()
    namespace = calendar.NS['s']
    with zipfile.ZipFile(out,'w') as archive:
        archive.writestr('xl/workbook.xml',f'<workbook xmlns="{namespace}" xmlns:r="{calendar.RID[1:-3]}"><sheets><sheet name="计划" sheetId="1" r:id="rId1"/></sheets></workbook>')
        archive.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="rId1" Type="example/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        rows = (
            ('日期','完成日期','开始发笔记','选题','主题（拟定）','适用','类型','完成情况'),
            ('2027-01-01','2026-11-27','2026-12-01','元旦','我的新年愿望清单','小学','主题班会','已完成'),
            ('2027-02-30','','','虚构日期','跳过该行','小学','主题班会',''),
        )
        xml = [f'<worksheet xmlns="{namespace}"><sheetData>']
        for number, values in enumerate(rows,1):
            xml.append(f'<row r="{number}">')
            for index, value in enumerate(values):
                xml.append(f'<c r="{chr(65+index)}{number}" t="inlineStr"><is><t>{value}</t></is></c>')
            xml.append('</row>')
        archive.writestr('xl/worksheets/sheet1.xml',''.join(xml)+'</sheetData></worksheet>')
    return base64.b64encode(out.getvalue()).decode()


class CourseCalendarTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        db = Database(root/'test.db')
        self.app = SimpleNamespace(db=db,production=CourseStudio(Studio(db,root),root))

    def request(self, action, method='POST', **values):
        return calendar.route(self.app,method,'/api/course-calendar/'+action,values)

    def test_excel_import_preserves_deadlines_and_wont_overwrite_an_edited_row(self):
        result = self.request('preview',data=workbook())
        self.assertEqual(len(result['skipped']),1)
        first, = result['entries']
        self.assertEqual((first['year'],first['due_date'],first['publish_date']),(2027,'2026-11-27','2026-12-01'))
        self.assertEqual((first['status'],first['source_status']),('待选','已完成'))
        self.assertEqual(self.request('import',entries=[first],source='Excel')['added'],1)
        saved, = self.request('list',method='GET')['entries']
        self.request('save',**dict(saved,title='新版元旦课件',grade='三年级'))
        with self.assertRaises(PublishError) as stale:
            self.request('delete',id=saved['id'],version=saved['version'])
        self.assertEqual(stale.exception.status,409)
        self.assertTrue(self.request('preview',data=workbook())['entries'][0]['duplicate'])
        self.assertEqual(self.request('import',entries=[first],source='Excel'),{'added':0,'duplicates':1})
        updated, = self.request('list',method='GET')['entries']
        project = self.app.production.get(self.request('produce',id=updated['id'])['id'])
        self.assertEqual(project['production_template'],'class_meeting')
        self.assertEqual((project['brief']['title'],project['brief']['grade']),('新版元旦课件','三年级'))
        self.request('delete',id=updated['id'],version=updated['version'])
        self.assertFalse(self.request('list',method='GET')['entries'])
        self.assertEqual(self.app.production.get(project['id'])['id'],project['id'])

    def test_suggestions_are_preview_only_and_discard_model_generated_dates(self):
        client = Mock()
        client.analyze.return_value = {'entries':[{'title':'圣诞节里的分享与感谢','month':12,'audience':'小学','event_date':'2027-12-24'}]}
        self.app.production.client = lambda:client
        suggested, = self.request('suggest',year=2027,month=12,audience='小学')['entries']
        self.assertEqual((suggested['month'],suggested['event_date'],suggested['source']),(12,'','AI建议'))
        self.assertFalse(self.request('list',method='GET')['entries'])
        self.assertEqual(self.request('import',entries=[suggested],source='AI建议')['added'],1)
