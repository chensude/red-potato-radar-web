import io
import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw
from radar.database import Database
from radar.studio import Studio
from radar.course_studio import CourseStudio, MODEL, route, dump
from radar.course_media import detect_screen, screen_replace
from radar.note_scenes import public_catalog, choose
from radar.publishing import PublishError


def picture(color='white',screen=False):
    im=Image.new('RGB',(300,400),color)
    if screen: ImageDraw.Draw(im).rectangle((40,100,260,224),fill='#ff00ff')
    out=io.BytesIO();im.save(out,'PNG');return out.getvalue()


class FakeImages:
    calls=[]
    fail=False
    def __init__(self,key,cfg): self.key,self.cfg=key,cfg
    def request(self,path,body=None):
        self.calls.append((path,body))
        if body is not None:
            if self.fail: raise TimeoutError()
            return {'data':[{'task_id':'fake-background-task'}]}
        return {'status':'completed','result':{'images':[{'url':['https://getapib.org/fake.png']}]}}


class BackgroundTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(__file__).resolve().parents[1]
        self.db=Database(Path(self.tmp.name)/'test.db');self.studio=Studio(self.db,Path(self.tmp.name));self.studio.key=lambda:'mock'
        self.s=CourseStudio(self.studio,self.root,FakeImages);self.s.download=lambda url:picture(screen=True)
        self.p=self.s.save({});aid=self.s.add_asset(self.p['id'],picture('red'))
        self.p.update(brief={'title':'真实主题','audience':'小学老师','subject':'语文','grade':'一年级','page_count':2},
                      pages=[{'number':i,'title':str(i),'body':'真实内容','scene':'','composition':'','image_id':aid} for i in (1,2)],
                      outline_confirmed=True,master_confirmed=True)
        body='一年级家长会PPT可以先从家校沟通目标开始整理。这套课件用具体的准备清单和交流任务，把会前准备与现场安排分开呈现。老师可以结合本班情况调整讲解，先用示例页梳理需要补充的内容，再检查设备与展示顺序。'
        self.p['notes']=[{'title':f'一年级家长会PPT🌿新手老师准备单{i}','body':body,'search_intent':'主题',
                          'tags':['一年级家长会','家长会PPT','班主任','课件','准备','小学','教育','家校沟通'],
                          'page_refs':[1],'images':[aid],'image_pages':[1],'image_mode':'direct'} for i in range(4)]
        self.p=self.s.write(self.p);FakeImages.calls=[];FakeImages.fail=False

    def tearDown(self): self.tmp.cleanup()

    def start(self,**extra):
        body={'id':self.p['id'],'version':self.p['version'],'kind':'note_background',
              'note_index':0,'scene_mode':'classroom','prompt':'木质、自然光','confirm_cost':True,**extra}
        with patch('radar.course_studio.threading.Thread'):
            self.p=self.s.start(body)
        return self.p['job']['id']

    def generate(self,**extra):
        jid=self.start(**extra);self.s.run(jid);self.p=self.s.get(self.p['id'])
        self.assertEqual(self.p['job']['status'],'done',self.p['job']['message']);return jid

    def test_catalog_is_ten_valid_local_scenes_and_has_no_ai_requests(self):
        result=route(self.s,{'role':'member'},'GET','/api/production/scenes',{}, {})[1]
        scenes=result['scenes'];self.assertEqual(len(scenes),10)
        self.assertEqual(sum(s['mode']=='classroom' for s in scenes),5)
        self.assertEqual(len({s['id'] for s in scenes}),10)
        self.assertTrue(all('path' not in s and len(s['corners'])==4 for s in scenes))
        self.assertEqual(FakeImages.calls,[])
        with self.assertRaises(ValueError): choose(self.root,'classroom','../../secret')

    def test_background_requires_explicit_cost_and_valid_note(self):
        for extra in ({'confirm_cost':False},{'confirm_cost':1},{'note_index':True},{'note_index':4},
                      {'scene_mode':'video'},{'prompt':'x'*501}):
            with self.assertRaises(ValueError): self.start(**extra)
        self.assertEqual(self.db.rows('SELECT COUNT(*) n FROM course_jobs')[0]['n'],0)
        self.assertEqual(FakeImages.calls,[])

    def test_generation_creates_draft_without_replacing_any_existing_images(self):
        before=deepcopy(self.p['notes'])
        with patch.object(self.s,'upload_provider',side_effect=AssertionError('must not send slides')):
            jid=self.generate()
        submissions=[body for _,body in FakeImages.calls if body is not None]
        self.assertEqual(len(submissions),1);body=submissions[0]
        self.assertEqual(body['size'],'3:4');self.assertEqual(body['model'],MODEL)
        self.assertNotIn('image_urls',body);self.assertNotIn('真实内容',body['prompt'])
        draft=self.p['notes'][0]['background'];self.assertEqual(draft['job_id'],jid);self.assertEqual(len(draft['corners']),4)
        with Image.open(io.BytesIO(self.s.asset(draft['asset_id'])['data'])) as preview:
            self.assertEqual(preview.getpixel((150,150)),(231,229,228))
            pixels=preview.convert('RGB').tobytes()
            self.assertEqual(sum(pixels[i]>165 and pixels[i+2]>165 and pixels[i+1]<110
                                 for i in range(0,len(pixels),3)),0)
        self.assertEqual(self.p['notes'][1:],before[1:])
        self.assertEqual({k:v for k,v in self.p['notes'][0].items() if k!='background'},before[0])
        count=self.db.rows('SELECT COUNT(*) n FROM course_assets')[0]['n']
        self.s.run(jid)
        self.assertEqual(len(FakeImages.calls),2)
        self.assertEqual(self.db.rows('SELECT COUNT(*) n FROM course_assets')[0]['n'],count)

    def test_text_save_preserves_server_owned_draft_and_media(self):
        self.generate();before=deepcopy(self.p['notes'][0]);edited=deepcopy(self.p['notes'])
        edited[0].update(body='新正文',background={'asset_id':'foreign'},image_scene_id='foreign',image_background_id='foreign')
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'notes':edited})
        self.assertEqual(self.p['notes'][0]['background'],before['background'])
        self.assertEqual(self.p['notes'][0]['images'],before['images'])
        self.assertNotEqual(self.p['notes'][0].get('image_background_id'),'foreign')
        edited=deepcopy(self.p['notes']);edited[0]['page_refs']=[2]
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'notes':edited})
        self.assertEqual(self.p['notes'][0]['background'],before['background']);self.assertEqual(self.p['notes'][0]['images'],[])

    def test_compose_ai_is_note_scoped_and_persists_background_metadata(self):
        self.generate();draft=deepcopy(self.p['notes'][0]['background']);others=deepcopy(self.p['notes'][1:])
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':0,'mode':'ai','pages':[1,2]})
        note=self.p['notes'][0];self.assertEqual(note['image_background_id'],draft['asset_id']);self.assertEqual(note['image_corners'],draft['corners'])
        self.assertEqual(note['background'],draft);self.assertEqual(self.p['notes'][1:],others)
        with Image.open(io.BytesIO(self.s.asset(note['images'][0])['data'])) as im:
            self.assertEqual(im.getpixel((150,150)),(255,0,0))
        foreign=self.s.save({});foreign_id=self.s.add_asset(foreign['id'],picture())
        for index,aid in ((0,foreign_id),(1,draft['asset_id'])):
            with self.assertRaises(ValueError):
                self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':index,'mode':'ai','pages':[1],'background_id':aid})

    def test_new_draft_keeps_previously_applied_background_accessible(self):
        self.generate();first=self.p['notes'][0]['background']
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':0,'mode':'ai','pages':[1]})
        old_images=self.p['notes'][0]['images'];self.generate(scene_mode='laptop')
        self.assertEqual(self.p['notes'][0]['images'],old_images)
        self.assertNotEqual(self.p['notes'][0]['background']['asset_id'],first['asset_id'])
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':0,'mode':'ai','pages':[1],
                               'background_id':first['asset_id']})
        self.assertEqual(self.p['notes'][0]['image_background_id'],first['asset_id'])

    def test_new_generation_changes_scene_direction_but_keeps_explicit_preference(self):
        self.generate(prompt='白色桌面');first=self.p['notes'][0]['background']
        self.generate(prompt='白色桌面');second=self.p['notes'][0]['background']
        self.assertNotEqual(first['variation'],second['variation'])
        self.assertEqual(first['prompt'],second['prompt'])
        prompts=[body['prompt'] for _,body in FakeImages.calls if body is not None]
        self.assertIn('白色桌面',prompts[0]);self.assertIn('白色桌面',prompts[1]);self.assertNotEqual(*prompts)

    def test_uncertain_screen_needs_manual_points_not_silent_guess(self):
        original=picture('gray');self.s.download=lambda url:original;self.generate()
        self.assertEqual(self.p['notes'][0]['background']['corners'],[])
        with Image.open(io.BytesIO(original)) as source, Image.open(io.BytesIO(self.s.asset(self.p['notes'][0]['background']['asset_id'])['data'])) as saved:
            self.assertEqual(source.tobytes(),saved.tobytes())
        with self.assertRaisesRegex(ValueError,'四点'):
            self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':0,'mode':'ai','pages':[1]})
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':0,'mode':'ai','pages':[1],
                              'corners':[[.1,.1],[.9,.1],[.9,.5],[.1,.5]]})
        self.assertEqual(len(self.p['notes'][0]['image_corners']),4)

    def test_auto_detect_covers_chroma_edges_after_downsampling(self):
        for polygon in ([(135,360),(765,360),(765,714),(135,714)],
                        [(140,360),(760,340),(750,710),(150,730)]):
            im=Image.new('RGB',(900,1200),'#555555');ImageDraw.Draw(im).polygon(polygon,fill='#ff00ff')
            raw=io.BytesIO();im.save(raw,'PNG');corners=detect_screen(raw.getvalue())
            self.assertEqual(len(corners),4)
            result=screen_replace(raw.getvalue(),picture('white'),corners)
            with Image.open(io.BytesIO(result)) as composed:
                pixels=composed.convert('RGB').tobytes()
                remainder=sum(pixels[i]>165 and pixels[i+2]>165 and pixels[i+1]<110
                              for i in range(0,len(pixels),3))
                self.assertEqual(remainder,0)
                # The correction is bounded to the screen, not an enlarged cover.
                self.assertEqual(composed.getpixel((125,350)),(85,85,85))
                self.assertEqual(composed.getpixel((775,740)),(85,85,85))

    def test_unknown_submission_never_reposts_and_restart_polls_known_task(self):
        FakeImages.fail=True;jid=self.start();self.s.run(jid)
        self.assertEqual(self.s.job(jid)['status'],'unknown');self.s.run(jid)
        self.assertEqual(len(FakeImages.calls),1)
        FakeImages.fail=False
        with patch('radar.course_studio.threading.Thread'):
            self.s.resume({'job_id':jid,'task_id':'fake-background-task'})
        recovered=CourseStudio(self.studio,self.root,FakeImages);recovered.download=self.s.download
        self.assertEqual(recovered.job(jid)['status'],'paused');recovered.run(jid)
        self.assertEqual(recovered.job(jid)['status'],'done')
        self.assertEqual(sum(body is not None for _,body in FakeImages.calls),1)

    def test_completion_crash_marker_does_not_download_or_store_twice(self):
        jid=self.generate();job=self.s.job(jid);job['data']['done']=[]
        self.s.update_job(jid,data=job['data'],status='paused')
        count=self.db.rows('SELECT COUNT(*) n FROM course_assets')[0]['n'];calls=len(FakeImages.calls)
        with patch.object(self.s,'download',side_effect=AssertionError('no repeated download')): self.s.run(jid)
        self.assertEqual(self.s.job(jid)['status'],'done');self.assertEqual(len(FakeImages.calls),calls)
        self.assertEqual(self.db.rows('SELECT COUNT(*) n FROM course_assets')[0]['n'],count)

    def test_builtin_scene_stays_same_on_recompose_save_and_export(self):
        scene=public_catalog(self.root)['scenes'][0]
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':0,'mode':scene['mode'],'scene_id':scene['id'],'pages':[1]})
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'notes':deepcopy(self.p['notes'])})
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':0,'mode':scene['mode'],'pages':[1,2]})
        self.assertEqual(self.p['notes'][0]['image_scene_id'],scene['id'])
        self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes','indexes':[0]})
        self.assertEqual(FakeImages.calls,[])

    def test_draft_and_applied_assets_are_retained_until_their_note_is_deleted(self):
        self.generate();first=self.p['notes'][0]['background']['asset_id']
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':0,'mode':'ai','pages':[1]})
        self.generate();second=self.p['notes'][0]['background']['asset_id']
        self.assertTrue({first,second}.issubset(self.s._asset_references(self.p)))
        self.p=self.s.delete_note({'id':self.p['id'],'version':self.p['version'],'note_index':0})
        for aid in (first,second):
            with self.assertRaises(PublishError): self.s.asset(aid)

    def test_notes_start_without_manual_keywords_uses_true_brief_context(self):
        captured=[]
        def ai(prompt,context):
            captured.append(context);return {'notes':deepcopy(self.p['notes'])}
        with patch.object(self.s,'ai',side_effect=ai),patch('radar.course_studio.threading.Thread'):
            result=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'notes'})
            self.s.run(result['job']['id'])
        self.assertEqual(captured[0]['keywords'],'真实主题 语文')
        self.assertEqual(self.s.get(self.p['id'])['job']['status'],'done')


if __name__=='__main__': unittest.main()
