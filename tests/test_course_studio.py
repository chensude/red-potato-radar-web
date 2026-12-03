import base64
import io
import json
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET
from copy import deepcopy
from unittest.mock import patch
from pathlib import Path
from PIL import Image
from pypdf import PdfReader
from radar.database import Database
from radar.studio import Studio
from radar.course_studio import CourseStudio, MODEL, uid, dump, note_issues, route, page_image_prompt, style_catalog
from radar.course_media import screen_replace, docx, collage
from radar.publishing import PublishError
from radar.web import Application
from radar.worker import Worker
from radar import security
from radar.timeutil import stamp


def png(color='green',size=(320,180)):
    out=io.BytesIO();Image.new('RGB',size,color).save(out,'PNG');return out.getvalue()


class Client:
    submits=0
    fail_submit=False
    def __init__(self,key,cfg): self.key,self.cfg=key,cfg
    def analyze(self,system,user):
        p=json.loads(user)
        if '老师在课堂上能直接说出来的口语' in system:
            headings=('教案基本信息','学生心理特点分析','教学重点与难点','教学准备','教学方法','教学过程','板书设计','课后延伸','教学反思与改进','教学评价')
            sections=['课题：文明礼仪\n课型：主题班会','通过生活情境练习礼貌表达。','理解尊重，学会倾听。','准备情境卡。','情境讨论。','### 一、情境导入（P1-P2）\n观察并分享。','文明礼仪\n    听完再说\n    礼貌回应','留意今天的一次礼貌交流。','观察学生能否举出自己的例子。','能用礼貌语言回应。']
            lesson='\n'.join(f'## {i}. {title}\n{body}' for i,(title,body) in enumerate(zip(headings,sections),1))
            return {'lesson_plan':lesson,'script':'## 一、开场引入（对应课件第1-2页）\n同学们，先想一想，今天谁说过一句让你觉得很温暖的话？'}
        if '逐页页纲' in system:
            return {'pages':[{'number':i+1,'title':f'页面{i+1}','body':'这是一项具体的教学任务。'} for i in range(p['brief']['page_count'])]}
        if 'styles 必须恰好有三项' in system:
            return {'styles':[{'name':name,'description':f'{name}，暖光课堂，中文留白','visual_guide':'小雨穿红色毛衣，统一墨绿标题'} for name in ('水彩绘本','纸艺剪纸/纸雕','手绘蜡笔')]}
        if '"visual_guide":"全套画面设定"' in system:
            return {'visual_guide':'小雨穿红色毛衣，统一墨绿标题'}
        if '完整主画面' in system:
            return {'pages':[{'number':x['number'],'scene':'森林课堂','composition':'右侧文字区'} for x in p['pages']]}
        if '4篇不同' in system or '写5篇' in system:
            count=5 if '写5篇' in system else 4
            body='一年级家长会PPT可以先从家校沟通目标开始整理。这套课件用具体的准备清单和交流任务，把会前准备与现场安排分开呈现。老师可以结合本班情况调整讲解，先用示例页梳理需要补充的内容，再检查设备与展示顺序。'
            return {'notes':[{'title':f'一年级家长会PPT🌿新手老师准备单{i}','body':body,'tags':['一年级家长会','家长会PPT','班主任','课件','准备','小学','教育','家校沟通'],'page_refs':[p['pages'][i%len(p['pages'])]['number']],'search_intent':f'准备场景{i}'} for i in range(count)]}
        return {'lesson_plan':'教案','script':'逐页讲稿','title':'商品标题','description':'实际商品说明'}
    def request(self,path,body=None):
        if body is not None:
            self.__class__.submits+=1
            if self.fail_submit: raise TimeoutError()
            assert body['model']==MODEL
            return {'data':[{'task_id':'task-known-123'}]}
        return {'status':'completed','result':{'images':[{'url':['https://getapib.org/test.png']}]}}


class CourseTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(__file__).resolve().parents[1]
        self.db=Database(Path(self.tmp.name)/'test.db');self.studio=Studio(self.db,Path(self.tmp.name));self.studio.key=lambda:'mock'
        self.s=CourseStudio(self.studio,self.root,Client);self.s.download=lambda url:png();self.s.upload_provider=lambda client,raw:'https://getapib.org/ref.png'
        Client.submits=0;Client.fail_submit=False
        self.p=self.s.save({})
    def tearDown(self): self.tmp.cleanup()
    def job(self,kind,index=0):
        jid=uid();data={'tasks':{},'done':[],'index':index,'cancel':False,'model':MODEL}
        self.db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',(jid,self.p['id'],kind,'queued',dump(data),'',stamp()))
        self.s.run(jid);self.p=self.s.get(self.p['id']);return self.p['job']
    def brief(self):
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'brief':{'title':'一年级家长会','audience':'小学班主任','grade':'一年级','subject':'班级管理','scenario':'新生家长会','page_count':2,'reference_text':'家校沟通目标与会前准备'}})
    def finished(self):
        self.brief();self.job('outline');self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'pages':self.p['pages'],'outline_confirmed':True,'style':'绘本森林'})
        self.assertEqual(self.job('master')['status'],'done')
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'master_confirmed':True})
        self.assertEqual(self.job('storyboard')['status'],'done')
        self.assertEqual(self.job('sample')['status'],'done');self.assertEqual(self.job('pages')['status'],'done')
    def test_full_product_export(self):
        self.finished();self.job('companions')
        with patch.object(self.s,'ai',wraps=self.s.ai) as ai:
            self.job('packaging')
        self.assertEqual(ai.call_args[0][1]['actual_deliverables'],[
            '完整课件PDF（按页纲顺序合并，图片版，文字不可单独编辑）','教学设计DOCX','逐页教师讲稿DOCX'])
        with patch('radar.course_studio.media.collage',side_effect=AssertionError('no collage in lightweight export')):
            result=self.s.export({'id':self.p['id'],'version':self.p['version'],'reviewed':True})
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as z:
            self.assertEqual(set(z.namelist()),{'商品课件.pdf','教学设计.docx','逐页讲稿.docx'})
            self.assertIsNone(z.testzip())
            pdf=PdfReader(io.BytesIO(z.read('商品课件.pdf')))
            self.assertEqual(len(pdf.pages),len(self.p['pages']))
            for page,source_page in zip(pdf.pages,self.p['pages']):
                with Image.open(io.BytesIO(self.s.asset(source_page['image_id'])['data'])) as source:
                    self.assertAlmostEqual(float(page.mediabox.width)/float(page.mediabox.height),source.width/source.height)
        word=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'companion','companion':'lesson_plan'})
        self.assertEqual(word['filename'],'教学设计.docx');self.assertEqual(word['mime'],'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(word['data']))) as doc:
            self.assertIn('word/document.xml',doc.namelist());self.assertIn('教案',doc.read('word/document.xml').decode())
        self.assertEqual(Client.submits,3)
    def test_finished_page_images_download_directly_as_an_ordered_pdf(self):
        from radar.course_note_pdf import render_pages

        self.finished()
        for page,color in zip(self.p['pages'],('red','blue')):
            page['image_id']=self.s.add_asset(self.p['id'],png(color))
        self.p=self.s.write(self.p)
        body={'id':self.p['id'],'version':self.p['version'],'kind':'pdf'}
        status,data,headers=route(self.s,{'role':'admin'},'POST','/api/production/download',{},body)
        self.assertEqual(status,200)
        self.assertEqual(dict(headers)['Content-Type'],'application/pdf')
        self.assertTrue(dict(headers)['Content-Disposition'].endswith('.pdf'))
        rendered=render_pages(data)
        self.assertEqual(len(rendered),2)
        for (_,image),channel in zip(rendered,(0,2)):
            with Image.open(io.BytesIO(image)) as page:
                self.assertEqual(page.size,(1600,900))
                self.assertGreater(page.getpixel((800,450))[channel],230)
        self.p['pages'][1].pop('image_id')
        self.p=self.s.write(self.p)
        with self.assertRaisesRegex(ValueError,'完成全部商品页面'):
            self.s.export({**body,'version':self.p['version']},binary=True)

    def test_style_catalog_references_are_local_images_with_smaller_thumbnails(self):
        catalog=style_catalog()
        self.assertEqual(len(catalog),15)
        self.assertEqual(len({option['preview_url'] for option in catalog}),15)
        for option in catalog:
            with Image.open(self.root/'frontend'/'public'/option['preview_url'].lstrip('/')) as preview:
                self.assertEqual(preview.width,960)
                self.assertEqual(preview.format,'WEBP')
            with Image.open(self.root/'frontend'/'public'/option['thumbnail_url'].lstrip('/')) as thumb:
                self.assertEqual(thumb.width,360)

    def prepare_batch(self,count):
        self.finished()
        sample=self.p['pages'][0]
        self.p['pages']=[sample]+[dict(sample,number=i,title=f'页面{i}',image_id='') for i in range(2,count+1)]
        self.p=self.s.write(self.p)

    def test_batch_submits_ten_before_polling_refills_and_reuses_the_reference(self):
        self.prepare_batch(13)
        events=[];sent=0
        completed={'status':'completed','result':{'images':[{'url':'https://getapib.org/test.png'}]}}

        def request(client,path,body=None):
            nonlocal sent
            if body is not None:
                self.assertEqual((body['resolution'],body['size'],body['quality']),('2k','16:9','medium'))
                sent+=1;events.append(('submit',sent))
                return {'data':[{'task_id':f'known-task-{sent}'}]}
            number=int(path.rsplit('-',1)[1]);events.append(('poll',number))
            return completed if number==1 or sent>=11 else {'status':'running'}

        with patch.object(Client,'request',autospec=True,side_effect=request), patch.object(self.s,'upload_provider',wraps=self.s.upload_provider) as upload:
            result=self.job('pages')
        self.assertEqual(result['status'],'done')
        self.assertEqual(events[:10],[('submit',i) for i in range(1,11)])
        self.assertEqual(events[10],('poll',1))
        self.assertLess(events.index(('submit',11)),events.index(('submit',12)))
        self.assertEqual(events.count(('poll',2)),2)
        self.assertEqual(upload.call_count,1)
        self.assertEqual(len(result['data']['done']),12)
        self.assertTrue(all(page['image_id'] for page in self.p['pages']))

    def test_batch_cancel_during_submission_saves_the_sent_image_without_posting_more(self):
        self.prepare_batch(6)
        events=[]

        def request(client,path,body=None):
            events.append(path)
            if body is not None:
                current=self.s.get(self.p['id'])['job']
                self.s.cancel({'job_id':current['id']})
                return {'data':[{'task_id':'known-task-one'}]}
            return {'status':'completed','result':{'images':[{'url':'https://getapib.org/test.png'}]}}

        with patch.object(Client,'request',autospec=True,side_effect=request):
            result=self.job('pages')
        self.assertEqual(events,['/images/generations','/tasks/known-task-one'])
        self.assertEqual(result['status'],'cancelled')
        self.assertEqual(len(result['data']['done']),1)
        self.assertTrue(self.p['pages'][1]['image_id'])

    def test_batch_unknown_submission_retains_the_page_and_saves_earlier_known_task(self):
        self.prepare_batch(6)
        attempts=[]

        def request(client,path,body=None):
            if body is not None:
                attempts.append(body['prompt'])
                if len(attempts)==2: raise TimeoutError()
                return {'data':[{'task_id':'known-task-one'}]}
            self.assertEqual(path,'/tasks/known-task-one')
            return {'status':'completed','result':{'images':[{'url':'https://getapib.org/test.png'}]}}

        with patch.object(Client,'request',autospec=True,side_effect=request):
            result=self.job('pages')
        self.assertEqual(len(attempts),2)
        self.assertEqual(result['status'],'unknown')
        self.assertEqual(result['data']['submitting'],2)
        self.assertTrue(self.p['pages'][1]['image_id'])
    def test_elementary_class_meeting_exports_same_prompt_used_for_provider_sample(self):
        self.p=self.s.save({'production_template':'class_meeting'})
        self.assertEqual(self.p['brief']['audience'],'小学班主任')
        brief=dict(self.p['brief'],title='圣诞节里的分享与感谢',grade='',page_count=2)
        def save(**changes):
            self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],**changes})
        def start(kind, **changes):
            return self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':kind,**changes})
        save(brief=brief)
        with self.assertRaisesRegex(ValueError,'适用年级'):
            start('outline')
        save(brief=dict(brief,grade='三年级'))
        with patch.object(self.s,'ai',wraps=self.s.ai) as ai:
            self.assertEqual(self.job('outline')['status'],'done')
            self.assertIn('贯穿整课的故事或任务',ai.call_args.args[0])
        save(pages=self.p['pages'],outline_confirmed=True)
        with patch.object(self.s,'ai',wraps=self.s.ai) as ai:
            self.assertEqual(self.job('style_options')['status'],'done')
            self.assertEqual(len(ai.call_args.args[1]['style_catalog']),15)
        option=self.p['style_options'][0]
        save(style=option['description'],visual_guide=option['visual_guide'])
        with patch.object(Client,'request',autospec=True,side_effect=Client.request) as provider:
            self.assertEqual(self.job('master')['status'],'done')
        master=next(call.args[2] for call in provider.call_args_list if call.args[1]=='/images/generations')
        self.assertIn(option['visual_guide'],master['prompt'])
        self.assertEqual((master['resolution'],master['size']),('2k','16:9'))
        save(master_confirmed=True)
        with patch.object(self.s,'ai',wraps=self.s.ai) as ai:
            self.assertEqual(self.job('storyboard')['status'],'done')
            self.assertIn('行动页用任务卡',ai.call_args.args[0])
            self.assertEqual(ai.call_args.args[1]['visual_guide'],option['visual_guide'])
        version={'id':self.p['id'],'version':self.p['version']}
        opening=self.s.export(dict(version,kind='opening_prompt'),binary=True)['data'].decode('utf-8-sig')
        slides=self.s.export(dict(version,kind='slide_prompts'),binary=True)['data'].decode('utf-8-sig')
        self.assertIn('P01 到 P02',opening)
        self.assertIn('P02 结束',slides)
        with patch.object(Client,'request',autospec=True,side_effect=Client.request) as provider:
            self.assertEqual(self.job('sample')['status'],'done')
        sample=next(call.args[2] for call in provider.call_args_list if call.args[1]=='/images/generations')
        self.assertEqual((sample['resolution'],sample['size']),('2k','16:9'))
        sent=sample['prompt']
        self.assertEqual(sent,page_image_prompt(self.p,self.p['pages'][0]))
        self.assertIn(option['visual_guide'],sent)
        self.assertIn(sent.replace('\n','\r\n'),slides)
        old=self.p
        with self.assertRaises(PublishError):
            save(visual_guide='小雨穿蓝色毛衣，统一墨绿标题')
        self.assertEqual(self.s.get(old['id']),old)
        self.assertIsNotNone(old['pages'][0].get('image_id'))
        with patch.object(self.s,'launch'):
            self.assertEqual(start('companions')['job']['data']['template'],'class_meeting')

    def test_saved_class_meeting_can_copy_style_without_changing_original_pages_or_word(self):
        self.finished()
        reference=self.s.add_asset(self.p['id'],png())
        self.p=self.s.write(dict(self.p,production_template='class_meeting',reference_id=reference,
                                 companions={'lesson_plan':'原教案','script':'原讲稿','template':'class_meeting'}))
        original=self.p
        params={'id':original['id'],'version':original['version']}
        with self.assertRaises(PublishError):
            self.s.save(dict(params,style='新的立体书'))
        with self.assertRaises(PublishError):
            self.s.start(dict(params,kind='master'))
        with self.assertRaises(PublishError):
            self.s.upload(dict(params,kind='master_id',data=base64.b64encode(png()).decode()))
        variant=self.s.copy_style(dict(params,style='新的立体书',visual_guide='衣服统一蓝色'))
        self.assertEqual(self.s.get(original['id']),original)
        self.assertEqual(variant['style_parent_id'],original['id'])
        self.assertEqual(variant['companions'],original['companions'])
        self.assertEqual([page['body'] for page in variant['pages']],[page['body'] for page in original['pages']])
        self.assertFalse(variant['master_id'])
        self.assertTrue(variant['outline_confirmed'])
        self.assertTrue(all(not page.get('image_id') and not page['scene'] for page in variant['pages']))
        self.assertNotEqual(variant['reference_id'],reference)
        self.assertEqual(self.s.asset(variant['reference_id'],variant['id'])['data'],self.s.asset(reference,original['id'])['data'])
    def test_class_meeting_master_automatically_saves_empty_visual_guide_once(self):
        self.p=self.s.save({'production_template':'class_meeting'})
        self.brief()
        self.job('outline')
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'pages':self.p['pages'],'outline_confirmed':True,'style':'3D黏土软萌'})
        with patch.object(Client,'analyze',autospec=True,side_effect=Client.analyze) as analyze, patch.object(Client,'request',autospec=True,side_effect=Client.request) as provider:
            self.assertEqual(self.job('master')['status'],'done')
            self.assertEqual(analyze.call_count,1)
            self.assertIn('3D黏土软萌',analyze.call_args.args[2])
            sent=next(call.args[2]['prompt'] for call in provider.call_args_list if call.args[1]=='/images/generations')
            self.assertIn(self.p['visual_guide'],sent)
            self.assertEqual(self.job('master')['status'],'done')
            self.assertEqual(analyze.call_count,1)
        self.assertEqual(self.p['visual_guide'],'小雨穿红色毛衣，统一墨绿标题')
    def test_product_pdf_keeps_page_order_without_optional_companions(self):
        self.finished()
        for page,color in zip(self.p['pages'],['red','blue']):
            page['image_id']=self.s.add_asset(self.p['id'],png(color))
        self.p=self.s.write(self.p)
        result=self.s.export({'id':self.p['id'],'version':self.p['version'],'reviewed':True})
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as z:
            self.assertEqual(z.namelist(),['商品课件.pdf'])
            pdf=PdfReader(io.BytesIO(z.read('商品课件.pdf')))
            self.assertEqual(len(pdf.pages),2)
            for page,expected in zip(pdf.pages,[(255,0,0),(0,0,255)]):
                pixel=page.images[0].image.convert('RGB').getpixel((160,90))
                self.assertTrue(all(abs(a-b)<=3 for a,b in zip(pixel,expected)))
    def test_packaging_prompt_matches_pdf_deliverables(self):
        from radar.course_prompts import PACKAGING
        self.assertIn('实际完成的图片页和 actual_deliverables',PACKAGING)
        self.assertIn('只有列出可编辑PPTX时',PACKAGING)
        self.assertIn('PDF按页纲顺序合并',PACKAGING)
    def test_companion_word_download_only_requires_confirmed_outline(self):
        self.brief();self.job('outline')
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'pages':self.p['pages'],'outline_confirmed':True})
        self.assertFalse(self.p['master_confirmed'])
        with patch('radar.course_studio.threading.Thread'):
            started=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'companions'})
        self.s.run(started['job']['id']);self.p=self.s.get(self.p['id'])
        word=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'companion','companion':'lesson_plan'})
        self.assertEqual(word['filename'],'教学设计.docx')
        with self.assertRaisesRegex(ValueError,'画风'):
            self.s.export({'id':self.p['id'],'version':self.p['version'],'reviewed':True})

    def test_imported_class_meeting_uses_real_slide_order_and_exports_word(self):
        source=io.BytesIO()
        with zipfile.ZipFile(source,'w') as z:
            z.writestr('ppt/slides/slide1.xml','<slide><t>第二页活动</t></slide>')
            z.writestr('ppt/slides/slide2.xml','<slide><t>第一页标题</t></slide>')
            z.writestr('ppt/slides/slide3.xml','<slide/>')
            z.writestr('ppt/presentation.xml','<presentation xmlns:r="urn:rel"><sldIdLst><sldId r:id="r2"/><sldId r:id="r1"/><sldId r:id="r3"/></sldIdLst></presentation>')
            z.writestr('ppt/_rels/presentation.xml.rels','<Relationships>'+''.join(
                f'<Relationship Id="r{i}" Type="urn/test/slide" Target="slides/slide{i}.xml"/>' for i in range(1,4))+'</Relationships>')
        admin={'role':'admin'}
        _,project,_=route(self.s,admin,'POST','/api/production/import-courseware',{},
                          {'name':'文明礼仪.pptx','data':base64.b64encode(source.getvalue()).decode()})
        self.assertFalse(project['outline_confirmed'])
        self.assertEqual([(page['number'],page['body']) for page in project['pages']],[(1,'第一页标题'),(2,'第二页活动'),(3,'')])
        args={'id':project['id'],'version':project['version']}
        with patch.object(self.s,'launch'):
            with self.assertRaisesRegex(ValueError,'仅用于'):
                self.s.start({**args,'kind':'outline'})
            started=self.s.start({**args,'kind':'companions'})
        self.assertEqual(started['job']['data']['template'],'class_meeting')
        with patch.object(self.s,'ai',wraps=self.s.ai) as ai:
            self.s.run(started['job']['id'])
        self.assertEqual(ai.call_args.args[1]['pages'][0]['body'],'第一页标题')
        project=self.s.get(project['id'])
        self.assertEqual(project['job']['status'],'done')
        for kind,name in [('lesson_plan','教案设计.docx'),('script','逐字稿.docx')]:
            result=self.s.export({'id':project['id'],'version':project['version'],'kind':'companion','companion':kind},binary=True)
            self.assertEqual(result['filename'],name)
            with zipfile.ZipFile(io.BytesIO(result['data'])) as doc:
                root=ET.fromstring(doc.read('word/document.xml'))
                self.assertEqual(root.find('.//{*}jc').attrib.popitem()[1],'center')
                table=root.find('.//{*}tbl')
                if kind=='lesson_plan':
                    self.assertIsNotNone(table.find('.//{*}tblBorders/{*}top'))
                    self.assertIn('    礼貌回应',[node.text for node in table.findall('.//{*}t')])
                else:
                    self.assertIsNone(table)
                    self.assertIn('一、开场引入（对应课件第1-2页）',[node.text for node in root.findall('.//{*}t')])

    def test_class_meeting_template_for_confirmed_outline_can_switch_back_to_general(self):
        self.brief();self.job('outline')
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'pages':self.p['pages'],'outline_confirmed':True})
        for template,filename in [('class_meeting','教案设计.docx'),('general','教学设计.docx')]:
            with patch.object(self.s,'launch'):
                started=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'companions','template':template})
            self.s.run(started['job']['id'])
            self.p=self.s.get(self.p['id'])
            self.assertEqual(self.p['job']['status'],'done')
            result=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'companion','companion':'lesson_plan'})
            self.assertEqual(result['filename'],filename)
    def test_brief_change_invalidates_old_companions_and_listing_copy(self):
        self.brief();self.job('outline')
        self.p.update(companions={'lesson_plan':'旧教案','script':'旧讲稿'},packaging={'title':'旧标题','description':'旧详情'})
        self.p=self.s.write(self.p)
        brief={**self.p['brief'],'title':'修改后的主题'}
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'brief':brief})
        self.assertNotIn('companions',self.p);self.assertNotIn('packaging',self.p)
    def test_notes_use_actual_pages_and_scene(self):
        self.finished()
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'pages':[1,2],'mode':'classroom'})
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'keywords':'一年级家长会PPT'})
        self.assertEqual(self.job('notes')['status'],'done');self.assertEqual(len(self.p['notes']),4)
        result=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes','indexes':[0]})
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as z:
            self.assertIn('01/01.png',z.namelist());self.assertIn('一年级',z.read('01/笔记.txt').decode())
    def test_uploaded_note_pdf_uses_its_pages_and_can_export(self):
        pdf=io.BytesIO()
        Image.new('RGB',(320,180),'red').save(pdf,'PDF',save_all=True,
                                             append_images=[Image.new('RGB',(320,180),'blue')])
        raw=pdf.getvalue()
        path='/api/production/import-note-pdf'
        env={'CONTENT_TYPE':'application/pdf','CONTENT_LENGTH':str(len(raw)),'wsgi.input':io.BytesIO(raw)}
        with self.assertRaises(PublishError):
            route(self.s,{'role':'viewer'},'POST',path,{'name':'守株待兔.pdf'},{},env)
        with patch('radar.course_editable.read_page_text',side_effect=['The farmer waits.','The crops die.']):
            status,p,_=route(self.s,{'role':'admin'},'POST',path,{'name':'守株待兔.pdf'},{},env)
        self.assertEqual(status,201)
        self.assertEqual(p['brief']['title'],'守株待兔')
        self.assertEqual([page['body'] for page in p['pages']],['The farmer waits.','The crops die.'])
        for page,channel in zip(p['pages'],(0,2)):
            image=Image.open(io.BytesIO(self.s.asset(page['image_id'],p['id'])['data']))
            self.assertEqual(image.size,(1600,900))
            self.assertGreater(image.getpixel((300,300))[channel],230)
        self.assertTrue(any(item.get('note_pdf_source')=='守株待兔.pdf' for item in self.s.listing()['projects']))
        p=self.s.save({'id':p['id'],'version':p['version'],'keywords':'守株待兔英语'})
        with patch.object(self.s,'launch'):
            p=self.s.start({'id':p['id'],'version':p['version'],'kind':'notes','format':2})
        original=Client.analyze
        def verify_model(client,system,user):
            context=json.loads(user)
            self.assertEqual(context['actual_deliverables'],['PDF课件（2页）'])
            self.assertEqual(context['pages'][1]['body'],'The crops die.')
            return original(client,system,user)
        with patch.object(Client,'analyze',verify_model): self.s.run(p['job']['id'])
        p=self.s.get(p['id'])
        self.assertEqual(p['job']['status'],'done',p['job']['message'])
        self.assertEqual(len(p['notes']),5)
        result=self.s.export({'id':p['id'],'version':p['version'],'kind':'notes','indexes':[1]},binary=True)
        with zipfile.ZipFile(io.BytesIO(result['data'])) as bundle:
            self.assertIn('02/笔记.txt',bundle.namelist())
            self.assertEqual(bundle.read('02/01.png'),self.s.asset(p['pages'][0]['image_id'],p['id'])['data'])
            self.assertIn('02/02.png',bundle.namelist())

    def test_saved_note_pages_feed_five_notes_and_first_export_image(self):
        self.finished()
        def upload(number,color,digest,text):
            source=self.p['pages'][number-1]['image_id']
            self.p=self.s.save_note_pages({'id':self.p['id'],'version':self.p['version'],'pages':[
                {'number':number,'source_id':source,'digest':digest*64,'data':base64.b64encode(png(color)).decode(),'text':text}]})
            return self.p['note_pages'][str(number)]['asset_id']
        first=upload(1,'red','a','封面定稿');second=upload(2,'blue','b','内页定稿')
        with patch.object(self.s,'launch'):
            started=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'notes','format':2})
        original=Client.analyze
        def verify_model(client,system,user):
            context=json.loads(user)
            self.assertIn('只有这套课件才有的细节',system)
            self.assertEqual([page['final_text'] for page in context['pages']],['封面定稿','内页定稿'])
            return original(client,system,user)
        with patch.object(Client,'analyze',verify_model): self.s.run(started['job']['id'])
        self.p=self.s.get(self.p['id']);notes=self.p['notes']
        self.assertEqual(self.p['job']['status'],'done')
        self.assertEqual(len(notes),5)
        self.assertEqual(notes[1]['image_sources'],[first,second])
        cover=Image.open(io.BytesIO(self.s.asset(notes[1]['images'][0])['data']))
        self.assertEqual(cover.size,(320,180))
        self.assertGreater(cover.getpixel((160,90))[0],230)
        replaced=upload(1,'yellow','c','新的封面定稿')
        self.p=self.s.refresh_note_media({'id':self.p['id'],'version':self.p['version'],'indexes':[1]})
        updated=self.p['notes'][1]
        self.assertEqual(updated['body'],notes[1]['body'])
        self.assertEqual(updated['image_sources'],[replaced,second])
        result=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes','indexes':[1]},binary=True)
        with zipfile.ZipFile(io.BytesIO(result['data'])) as z:
            self.assertEqual(z.read('02/01.png'),self.s.asset(updated['images'][0])['data'])
        with patch.object(self.s,'launch'):
            with self.assertRaisesRegex(ValueError,'确认生成'):
                self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'note_cover'})
            started=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'note_cover','confirm_cost':True})
        request=Client.request
        def verify_provider(client,path,body=None):
            if body:
                self.assertEqual(path,'/images/generations')
                self.assertEqual((body['model'],body['size'],body['resolution'],body['n']),('gpt-image-2','3:4','2k',1))
                self.assertIn('新的封面定稿',body['prompt'])
                self.assertEqual(body['image_urls'],['data:image/jpeg;base64,'+base64.b64encode(self.s.asset(replaced)['data']).decode()])
                return {'data':[{'task_id':'new-cover-task'}]}
            return request(client,path)
        with patch.object(Client,'request',verify_provider): self.s.run(started['job']['id'])
        self.p=self.s.get(self.p['id'])
        self.assertEqual(self.p['job']['status'],'done')
        cover=self.p['note_cover']['asset_id']
        self.assertTrue(all(note['images'][0]==cover for note in self.p['notes']))
        self.assertEqual(self.p['notes'][1]['images'][1:],updated['images'][1:])
        self.assertEqual(self.p['notes'][1]['body'],updated['body'])
        _,preview,_=route(self.s,{'role':'admin'},'GET','/api/production/note-cover-prompt',
                          {'id':self.p['id'],'note_index':'1'},{})
        self.assertEqual(preview,{'reference_id':replaced,'title':self.p['notes'][1]['title'],'subtitle':'一年级 · 班级管理'})
        def change_cover(title=None,subtitle=None):
            arguments={'id':self.p['id'],'version':self.p['version'],'kind':'note_cover','confirm_cost':True,'note_index':1}
            if title: arguments['cover_title']=title
            if subtitle is not None: arguments['cover_subtitle']=subtitle
            with patch.object(self.s,'launch'): started=self.s.start(arguments)
            def generate(client,path,body=None):
                if body:
                    self.assertEqual(body['model'],'gpt-image-2')
                    self.assertIn('封面主标题（逐字照写）：'+(title or self.p['notes'][1]['title']),body['prompt'])
                    return {'data':[{'task_id':'personalized-cover-task'}]}
                return request(client,path)
            with patch.object(Client,'request',generate): self.s.run(started['job']['id'])
            self.p=self.s.get(self.p['id'])
            self.assertEqual(self.p['job']['status'],'done',self.p['job']['message'])
            return self.p['notes'][1]['cover']
        personalized=change_cover()
        self.assertIn('封面主标题（逐字照写）：'+self.p['notes'][1]['title'],personalized['prompt'])
        self.assertIn('封面副标题（逐字照写）：一年级 · 班级管理',personalized['prompt'])
        self.assertNotIn('新的封面定稿',personalized['prompt'])
        custom=change_cover('家长会怎么开','新手班主任实用流程')
        self.assertEqual(custom['title'],'家长会怎么开')
        self.assertEqual(custom['subtitle'],'新手班主任实用流程')
        self.assertEqual(self.p['notes'][1]['images'][0],custom['asset_id'])
        self.assertEqual(self.p['notes'][0]['images'][0],cover)
        self.assertEqual(self.p['notes'][1]['images'][1:],updated['images'][1:])
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'notes':self.p['notes']})
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'format':2,
                               'note_index':1,'pages':[1,2],'mode':'direct'})
        self.assertEqual(self.p['notes'][1]['images'][0],custom['asset_id'])
        result=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes','indexes':[1]},binary=True)
        with zipfile.ZipFile(io.BytesIO(result['data'])) as z:
            self.assertEqual(z.read('02/01.png'),self.s.asset(custom['asset_id'])['data'])
        self.assertEqual(self.s.cover_subtitle(self.p,self.p['notes'][1]),custom['subtitle'])
        cleared=change_cover(subtitle='')
        self.assertNotIn('封面副标题（逐字照写）：',cleared['prompt'])
        self.assertEqual(self.s.cover_subtitle(self.p,self.p['notes'][1]),'')
    def test_generic_notes_start_without_grade_subject_or_master_confirmation(self):
        self.finished()
        self.p['brief'].update(title='期中复盘',audience='家长',grade='',subject='')
        self.p['master_confirmed']=False
        self.p=self.s.write(self.p)
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'keywords':'期中复盘，无以规矩，不成方圆'})
        with patch.object(self.s,'launch') as launch:
            result=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'notes'})
        self.assertEqual(result['job']['status'],'queued')
        self.assertEqual(result['job']['kind'],'notes')
        launch.assert_called_once_with(result['job']['id'])
        self.assertEqual(Client.submits,3)
        from radar.course_prompts import NOTES
        self.assertIn('通用虚拟资料不要求这些字段',NOTES)
        self.assertIn('不得根据关键词或相邻课程猜测补全',NOTES)
    def test_notes_still_require_product_identity_confirmed_outline_and_real_images(self):
        self.finished()
        baseline=deepcopy(self.p)
        for missing,message in [('title','主题和使用人群'),('audience','主题和使用人群'),('outline','确认逐页页纲'),('images','实际商品页面')]:
            candidate=deepcopy(baseline)
            candidate['version']=self.p['version']
            if missing in ('title','audience'): candidate['brief'][missing]=''
            elif missing=='outline': candidate['outline_confirmed']=False
            else:
                for page in candidate['pages']: page.pop('image_id',None)
            self.p=self.s.write(candidate)
            with patch.object(self.s,'launch') as launch:
                with self.assertRaisesRegex(ValueError,message):
                    self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'notes'})
                launch.assert_not_called()
    def test_unknown_submission_never_reposts(self):
        self.brief();self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'style':'水彩'})
        Client.fail_submit=True;j=self.job('master');self.assertEqual(j['status'],'unknown');self.assertEqual(Client.submits,1)
        self.s.run(j['id']);self.assertEqual(Client.submits,1)
    def create_notes(self):
        self.finished();self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'keywords':'一年级家长会PPT'})
        with patch('radar.course_studio.threading.Thread'):
            result=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'notes'})
        self.s.run(result['job']['id']);self.p=self.s.get(self.p['id'])
        self.assertEqual(self.p['job']['status'],'done')
    def test_four_notes_auto_get_independent_images_without_image_api_calls(self):
        self.create_notes()
        notes=self.p['notes'];self.assertEqual(len(notes),4)
        self.assertEqual([n['image_mode'] for n in notes],['classroom','laptop','classroom','laptop'])
        self.assertEqual(len({n['image_scene_id'] for n in notes}),4)
        self.assertEqual(len({n['images'][0] for n in notes}),4)
        self.assertEqual(len({self.s.asset(n['images'][0])['data'] for n in notes}),4)
        self.assertTrue(all(set(n['page_refs']).issubset(set(n['image_pages'])) for n in notes))
        self.assertEqual(Client.submits,3)  # Product images only, no extra provider images.
        result=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes'})
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as z:
            self.assertEqual(len([n for n in z.namelist() if n.endswith('笔记.txt')]),4)
            for i,note in enumerate(notes,1):
                self.assertEqual(z.read(f'{i:02d}/01.png'),self.s.asset(note['images'][0])['data'])
    def test_note_compose_changes_only_selected_note_and_cover_order(self):
        self.create_notes();before=deepcopy(self.p['notes'])
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':1,'pages':[2,1],'mode':'direct'})
        self.assertEqual(self.p['notes'][1]['image_pages'],[2,1])
        self.assertEqual(self.s.asset(self.p['notes'][1]['images'][0])['data'],self.s.asset(self.p['pages'][1]['image_id'])['data'])
        for i in [0,2,3]: self.assertEqual(self.p['notes'][i],before[i])
        self.assertEqual(self.p['notes'][1]['body'],before[1]['body'])
        for value in [None,-1,True,4]:
            with self.assertRaises(ValueError): self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':value,'pages':[1,2],'mode':'direct'})
        with self.assertRaisesRegex(ValueError,'文案引用'):
            self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':1,'pages':[1],'mode':'direct'})
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'format':2,'note_index':1,'pages':[1],'mode':'direct'})
        self.assertEqual(self.p['notes'][1]['image_pages'],[1])
        self.assertEqual(self.p['notes'][1]['page_refs'],before[1]['page_refs'])
        selected=self.p['notes'][1]['images']
        notes=deepcopy(self.p['notes']);notes[1]['body']+='再核对一次。'
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'notes':notes})
        self.assertEqual(self.p['notes'][1]['images'],selected)
        pack=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes','indexes':[1]},binary=True)
        with zipfile.ZipFile(io.BytesIO(pack['data'])) as z:
            self.assertEqual(z.read('02/01.png'),self.s.asset(selected[0])['data'])
    def test_edit_cannot_inject_images_and_keeps_owned_note_media(self):
        self.create_notes();before=deepcopy(self.p['notes']);edited=deepcopy(before)
        edited[0].update(images=['foreign-asset'],image_pages=[999],image_mode='unsafe',body=edited[0]['body']+'检查')
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'notes':edited})
        self.assertEqual(self.p['notes'][0]['images'],before[0]['images'])
        self.assertEqual(self.p['notes'][0]['image_pages'],before[0]['image_pages'])
        self.assertEqual(self.p['notes'][0]['image_mode'],before[0]['image_mode'])
    def test_legacy_eight_notes_are_preserved_and_can_save_export_and_recompose_one(self):
        self.create_notes();legacy=[]
        for i in range(8):
            n=deepcopy(self.p['notes'][i%4]);n['title']=f'一年级家长会PPT🌿新手老师准备单{i}'
            for key in ['images','image_pages','image_mode']: n.pop(key)
            legacy.append(n)
        self.p.update(notes=legacy,note_images=self.p['notes'][0]['images'],note_image_pages=[1,2],note_mode='classroom')
        self.p=self.s.write(self.p)
        self.assertEqual(len(self.s.get(self.p['id'])['notes']),8)
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'notes':deepcopy(legacy)})
        self.assertEqual(len(self.p['notes']),8)
        result=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes'})
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as z:
            self.assertEqual(len([n for n in z.namelist() if n.endswith('笔记.txt')]),8)
        before=deepcopy(self.p['notes'])
        self.p=self.s.compose({'id':self.p['id'],'version':self.p['version'],'note_index':7,'pages':[2,1],'mode':'laptop'})
        self.assertEqual(self.p['notes'][:7],before[:7]);self.assertEqual(len(self.p['notes']),8)
    def test_bad_new_batch_or_refs_never_replace_existing_notes(self):
        self.create_notes();before=deepcopy(self.p['notes'])
        bad=deepcopy(before)*2
        self.s.ai=lambda prompt,context:{'notes':bad}
        self.assertEqual(self.job('notes')['status'],'failed');self.assertEqual(self.p['notes'],before)
        for refs in [[999],[True],[{}],[1,1],[]]:
            bad=deepcopy(before);bad[0]['page_refs']=refs
            with self.assertRaises(ValueError): self.s.validate_notes(bad,self.p,strict=True)
    def test_single_export_never_contains_another_note_images(self):
        self.create_notes()
        result=self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes','indexes':[2]})
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(result['data']))) as z:
            self.assertIn('03/01.png',z.namelist());self.assertNotIn('01/01.png',z.namelist())
            self.assertEqual(z.read('03/01.png'),self.s.asset(self.p['notes'][2]['images'][0])['data'])
        self.p['notes'][0]['images']=[];self.p=self.s.write(self.p)
        with self.assertRaisesRegex(ValueError,'第1篇'):
            self.s.export({'id':self.p['id'],'version':self.p['version'],'kind':'notes','indexes':[0]})
    def test_crash_recovery_polls_known_task(self):
        self.brief();self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'style':'水彩'})
        jid=uid();data={'tasks':{'-1':'original-task'},'done':[],'cancel':False,'index':0}
        self.db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',(jid,self.p['id'],'master','running',dump(data),'',stamp()))
        recovered=CourseStudio(self.studio,self.root,Client);recovered.download=self.s.download
        self.assertEqual(recovered.job(jid)['status'],'paused');recovered.run(jid)
        self.assertEqual(recovered.job(jid)['status'],'done');self.assertEqual(Client.submits,0)
    def test_write_conflict_and_readonly(self):
        with self.assertRaises(PublishError): self.s.save({'id':self.p['id'],'version':0,'style':'wrong'})
        with self.assertRaises(PublishError): route(self.s,{'role':'member'},'POST','/api/production/save',{}, {})
        self.assertEqual(route(self.s,{'role':'member'},'GET','/api/production/projects',{}, {})[0],200)
        self.assertEqual(Client.submits,0)
    def test_listing_is_one_query_and_keeps_order_and_latest_job(self):
        older=self.p;newer=self.s.save({})
        self.db.execute('UPDATE course_projects SET updated_at=? WHERE id=?',('2026-01-01 00:00:00',older['id']))
        self.db.execute('UPDATE course_projects SET updated_at=? WHERE id=?',('2026-01-02 00:00:00',newer['id']))
        for message,status in [('旧任务','failed'),('最新任务','done')]:
            self.db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',
                            (uid(),older['id'],'outline',status,dump({'tasks':{},'done':[]}),message,stamp()))
        expected={pid:self.s.get(pid) for pid in (older['id'],newer['id'])}
        calls=[];original=self.db.rows
        def recorded(sql,args=()):
            calls.append((sql,args));return original(sql,args)
        with patch.object(self.db,'rows',side_effect=recorded): result=self.s.listing()
        self.assertEqual(len(calls),1)
        self.assertEqual([p['id'] for p in result['projects']],[newer['id'],older['id']])
        for summary in result['projects']:
            full=expected[summary['id']]
            expected_summary={k:full.get(k) for k in ('id','brief','version','updated_at','master_id','master_confirmed','outline_confirmed','job')}
            expected_summary['pages']=[{
                'number':page.get('number',index+1),'title':'','body':'',
                'scene':'1' if page.get('scene') else '',
                'composition':'1' if page.get('composition') else '',
                'image_id':page.get('image_id','')
            } for index,page in enumerate(full.get('pages',[]))]
            expected_summary['note_count']=len(full.get('notes',[]))
            expected_summary['note_titles']=[note.get('title','') for note in full.get('notes',[]) if isinstance(note,dict) and note.get('title')]
            self.assertEqual(summary,expected_summary)
        self.assertEqual(result['projects'][1]['job']['message'],'最新任务')

    def test_delete_project_is_admin_only_atomic_and_project_scoped(self):
        aid=self.s.add_asset(self.p['id'],png())
        jid=uid();self.db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',
            (jid,self.p['id'],'outline','done',dump({'tasks':{},'done':[]}),'',stamp()))
        other=self.s.save({});other_aid=self.s.add_asset(other['id'],png('red'))
        body={'id':self.p['id'],'version':self.p['version']}
        with self.assertRaises(PublishError) as denied:
            route(self.s,{'role':'member'},'POST','/api/production/delete-project',{},body)
        self.assertEqual(denied.exception.status,403)
        result=route(self.s,{'role':'admin'},'POST','/api/production/delete-project',{},body)[1]
        self.assertEqual(result,{'deleted':True,'id':self.p['id']})
        for table in ('course_projects','course_jobs','course_assets'):
            self.assertEqual(self.db.rows(f'SELECT COUNT(*) n FROM {table} WHERE '+('id=?' if table=='course_projects' else 'project_id=?'),(self.p['id'],))[0]['n'],0)
        self.assertEqual(self.s.asset(other_aid)['project_id'],other['id'])
        with self.assertRaises(PublishError) as missing: self.s.get(self.p['id'])
        self.assertEqual(missing.exception.status,404)
        with self.assertRaises(PublishError) as missing_delete: self.s.delete_project(body)
        self.assertEqual(missing_delete.exception.status,404)

    def test_delete_project_rejects_stale_version_and_blocking_job(self):
        for version in (self.p['version']-1,True,None):
            with self.assertRaises(PublishError) as stale:
                self.s.delete_project({'id':self.p['id'],'version':version})
            self.assertEqual(stale.exception.status,409)
        with self.assertRaises(ValueError): self.s.delete_project({'id':[],'version':self.p['version']})
        jid=uid();self.db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',
            (jid,self.p['id'],'master','paused',dump({'tasks':{},'done':[]}),'',stamp()))
        with self.assertRaises(PublishError) as blocked:
            self.s.delete_project({'id':self.p['id'],'version':self.p['version']})
        self.assertEqual(blocked.exception.status,409)
        self.assertEqual(self.s.get(self.p['id'])['id'],self.p['id'])

    def test_delete_note_reindexes_and_deletes_only_unreferenced_owned_media(self):
        page=self.s.add_asset(self.p['id'],png('white'))
        unique=self.s.add_asset(self.p['id'],png('green'))
        shared=self.s.add_asset(self.p['id'],png('blue'))
        legacy=self.s.add_asset(self.p['id'],png('yellow'))
        other=self.s.save({});foreign=self.s.add_asset(other['id'],png('red'))
        self.p['pages']=[{'number':1,'title':'商品页','body':'正文','scene':'','composition':'','image_id':page}]
        self.p['notes']=[
            {'title':'第一篇','body':'正文','tags':['标签'],'page_refs':[1],'search_intent':'词1','images':[unique,shared,foreign],'image_pages':[1],'image_mode':'direct'},
            {'title':'第二篇','body':'正文','tags':['标签'],'page_refs':[1],'search_intent':'词2','images':[shared],'image_pages':[1],'image_mode':'direct'},
        ]
        self.p['note_images']=[legacy];self.p['note_image_pages']=[1];self.p['note_mode']='direct'
        self.p=self.s.write(self.p)
        old_version=self.p['version']
        result=route(self.s,{'role':'admin'},'POST','/api/production/delete-note',{},
                     {'id':self.p['id'],'version':old_version,'note_index':0})[1]
        self.assertEqual(result['version'],old_version+1)
        self.assertEqual([n['title'] for n in result['notes']],['第二篇'])
        with self.assertRaises(PublishError): self.s.asset(unique)
        self.assertEqual(self.s.asset(shared)['project_id'],self.p['id'])
        self.assertEqual(self.s.asset(page)['project_id'],self.p['id'])
        self.assertEqual(self.s.asset(foreign)['project_id'],other['id'])
        with self.assertRaises(PublishError) as stale:
            self.s.delete_note({'id':self.p['id'],'version':old_version,'note_index':0})
        self.assertEqual(stale.exception.status,409)
        # The shifted note remains editable even though the batch now has fewer than four.
        edited=deepcopy(result['notes']);edited[0]['body']='修改后的正文'
        result=self.s.save({'id':self.p['id'],'version':result['version'],'notes':edited})
        self.assertEqual(result['notes'][0]['body'],'修改后的正文')
        result=self.s.delete_note({'id':self.p['id'],'version':result['version'],'note_index':0})
        self.assertEqual(result['notes'],[])
        with self.assertRaises(PublishError): self.s.asset(shared)
        with self.assertRaises(PublishError): self.s.asset(legacy)

    def test_delete_note_validates_index_version_permission_and_blocking_job(self):
        self.p['notes']=[{'title':'一','body':'正文','tags':['标签'],'page_refs':[1],'search_intent':'词','images':[],'image_pages':[],'image_mode':''}]
        self.p=self.s.write(self.p)
        body={'id':self.p['id'],'version':self.p['version'],'note_index':0}
        with self.assertRaises(PublishError) as denied:
            route(self.s,{'role':'member'},'POST','/api/production/delete-note',{},body)
        self.assertEqual(denied.exception.status,403)
        for bad in (None,-1,True,1):
            with self.assertRaises(ValueError): self.s.delete_note({**body,'note_index':bad})
        jid=uid();self.db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',
            (jid,self.p['id'],'notes','unknown',dump({'tasks':{},'done':[]}),'',stamp()))
        with self.assertRaises(PublishError) as blocked: self.s.delete_note(body)
        self.assertEqual(blocked.exception.status,409)
        self.assertEqual(len(self.s.get(self.p['id'])['notes']),1)
    def test_asset_cache_header_overrides_no_store_and_auth_is_still_required(self):
        aid=self.s.add_asset(self.p['id'],png(size=(960,540)))
        self.db.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES ('viewer','unused','viewer',?)",(stamp(),))
        user_id=self.db.rows("SELECT id FROM users WHERE username='viewer'")[0]['id']
        token,_=security.create_session(self.db,user_id)
        app=Application(self.db,Worker(self.db,Path(self.tmp.name)),self.root,Path(self.tmp.name))
        def request(cookie='',query='',etag=''):
            result={}
            env={'REQUEST_METHOD':'GET','PATH_INFO':'/api/production/assets/'+aid,'QUERY_STRING':query,
                 'wsgi.input':io.BytesIO(), 'HTTP_COOKIE':cookie,'HTTP_IF_NONE_MATCH':etag}
            def start(status,headers): result.update(status=int(status.split()[0]),headers=headers)
            result['body']=b''.join(app(env,start));return result
        denied=request();self.assertEqual(denied['status'],401)
        self.assertEqual([v for k,v in denied['headers'] if k.lower()=='cache-control'],['no-store'])
        response=request('radar_session='+token);self.assertEqual(response['status'],200)
        self.assertEqual(response['body'],self.s.asset(aid)['data'])
        self.assertEqual([v for k,v in response['headers'] if k.lower()=='cache-control'],
                         ['private, max-age=0, must-revalidate'])
        preview=request('radar_session='+token,'w=320');self.assertEqual(preview['status'],200)
        self.assertEqual([v for k,v in preview['headers'] if k.lower()=='content-type'],['image/webp'])
        with Image.open(io.BytesIO(preview['body'])) as image:
            self.assertEqual(image.size,(320,180));self.assertEqual(image.format,'WEBP')
        self.assertEqual([v for k,v in preview['headers'] if k.lower()=='cache-control'],
                         ['private, max-age=0, must-revalidate'])
        etag=dict(preview['headers'])['ETag']
        with patch.object(app.production,'thumbnail',side_effect=AssertionError('304 must not load image')):
            cached=request('radar_session='+token,'w=320',etag)
        self.assertEqual(cached['status'],304);self.assertEqual(cached['body'],b'')
        self.assertNotIn('Content-Length',dict(cached['headers']))
        self.assertEqual(request('', 'w=320',etag)['status'],401)
        large=request('radar_session='+token,'w=960');self.assertEqual(large['status'],200)
        self.assertNotEqual(dict(large['headers'])['ETag'],etag)
        self.db.execute('DELETE FROM course_assets WHERE id=?',(aid,))
        self.assertEqual(request('radar_session='+token,'w=320',etag)['status'],404)
        self.assertEqual(request('radar_session='+token,'w=321')['status'],400)
    def test_binary_download_keeps_zip_valid_without_base64_and_cache_survives_restart(self):
        self.finished()
        status,data,headers=route(self.s,{'role':'admin'},'POST','/api/production/download',{},
                                {'id':self.p['id'],'version':self.p['version'],'reviewed':True})
        self.assertEqual(status,200);self.assertTrue(data.startswith(b'PK'))
        self.assertEqual(dict(headers)['Content-Type'],'application/zip')
        self.assertIn('attachment;',dict(headers)['Content-Disposition'])
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            self.assertIsNone(archive.testzip());self.assertEqual(archive.namelist(),['商品课件.pdf'])
            self.assertEqual(archive.getinfo('商品课件.pdf').compress_type,zipfile.ZIP_STORED)
            self.assertEqual(len(PdfReader(io.BytesIO(archive.read('商品课件.pdf'))).pages),len(self.p['pages']))
        with self.assertRaises(PublishError):
            route(self.s,{'role':'viewer'},'POST','/api/production/download',{},
                  {'id':self.p['id'],'version':self.p['version'],'reviewed':True})
        aid=self.p['pages'][0]['image_id'];preview=self.s.thumbnail(aid,960)
        self.s.thumbnail.cache_clear()
        with patch('radar.course_studio.media.thumbnail',side_effect=AssertionError('disk cache must avoid decoding')):
            self.assertEqual(self.s.thumbnail(aid,960),preview)
    def test_first_ui_save_accepts_empty_outline(self):
        self.brief()
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'brief':self.p['brief'],'pages':[],'style':'','outline_confirmed':False})
        self.assertEqual(self.p['pages'],[])
    def test_page_edit_invalidates_downstream(self):
        self.finished();pages=self.p['pages'];pages[0]['body']='改变了内容'
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'pages':pages,'outline_confirmed':True})
        self.assertFalse(self.p['pages'][0].get('image_id'));self.assertTrue(self.p['pages'][1].get('image_id'))
    def test_page_design_adjustment_preserves_outline_and_other_page(self):
        self.finished();before=deepcopy(self.p);calls=[]
        def ai(prompt,context):
            calls.append(context)
            return {'pages':[{'number':2,'title':'不要覆盖原稿','body':'不要覆盖原稿','scene':'小人物与校园','composition':'左侧标题留白'}]}
        self.s.ai=ai
        with patch('radar.course_studio.threading.Thread'):
            result=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'page_design','index':1,'adjustment':'人物小一点，标题留白更多'})
        self.s.run(result['job']['id']);self.p=self.s.get(self.p['id'])
        self.assertEqual(self.p['job']['status'],'done')
        self.assertEqual(calls[0]['pages'],[before['pages'][1]])
        self.assertEqual(calls[0]['adjustment'],'人物小一点，标题留白更多')
        self.assertEqual(self.p['pages'][0],before['pages'][0])
        self.assertEqual(self.p['pages'][1]['title'],before['pages'][1]['title'])
        self.assertEqual(self.p['pages'][1]['body'],before['pages'][1]['body'])
        self.assertEqual(self.p['pages'][1]['composition'],'左侧标题留白')
        self.assertFalse(self.p['pages'][1].get('image_id'))
        self.assertEqual(Client.submits,3)  # No image submission for a text design edit.
    def test_page_design_rejects_wrong_page_or_incomplete_output_atomically(self):
        self.finished();before=deepcopy(self.p['pages'])
        for value in [
            {'number':1,'scene':'错误页','composition':'左侧文字'},
            {'number':2,'scene':'新场景','composition':''},
        ]:
            self.s.ai=lambda prompt,context:{'pages':[value]}
            with patch('radar.course_studio.threading.Thread'):
                result=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'page_design','index':1,'adjustment':'减少装饰'})
            self.s.run(result['job']['id']);self.p=self.s.get(self.p['id'])
            self.assertEqual(self.p['job']['status'],'failed')
            self.assertEqual(self.p['pages'],before)
    def test_page_design_start_validates_input_and_confirmed_style(self):
        self.finished()
        for extra in [{'index':True,'adjustment':'修改'},{'index':2,'adjustment':'修改'},
                      {'index':0,'adjustment':''},{'index':0,'adjustment':'字'*1001}]:
            with self.assertRaises(ValueError):
                self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'page_design',**extra})
        self.assertEqual(self.db.rows('SELECT COUNT(*) n FROM course_jobs')[0]['n'],5)
        self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'master_confirmed':False})
        for kind in ['storyboard','page_design']:
            with self.assertRaisesRegex(ValueError,'主画面风格'):
                self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':kind,'adjustment':'减少装饰'})
    def test_cancelled_page_design_keeps_original(self):
        self.finished();before=deepcopy(self.p['pages'])
        with patch('radar.course_studio.threading.Thread'):
            result=self.s.start({'id':self.p['id'],'version':self.p['version'],'kind':'page_design','index':0,'adjustment':'减少装饰'})
        self.s.cancel({'job_id':result['job']['id']});self.s.run(result['job']['id'])
        self.p=self.s.get(self.p['id'])
        self.assertEqual(self.p['job']['status'],'cancelled');self.assertEqual(self.p['pages'],before)
    def test_screen_replace_preserves_pixels(self):
        result=screen_replace(png('white',(400,400)),png('red'),[[.1,.1],[.9,.1],[.9,.9],[.1,.9]])
        with Image.open(io.BytesIO(result)) as image:
            self.assertEqual(image.getpixel((200,200)),(255,0,0));self.assertEqual(image.getpixel((5,5)),(255,255,255))
        with self.assertRaises(ValueError): screen_replace(png(),png(),[[0,0],[1,1],[1,0],[0,1]])
    def test_compact_note_collages_do_not_leave_empty_grid_rows(self):
        for count,expected in [(1,(1200,696)),(2,(1200,1368)),(4,(1200,706))]:
            with Image.open(io.BytesIO(collage([png('red')]*count,compact=True))) as image:
                self.assertEqual(image.size,expected)
                self.assertEqual(image.getpixel((100,100)),(255,0,0))
    def test_course_titles_are_validated(self):
        self.assertIn('标题需17—20字（emoji计2）',note_issues({'title':'很短','body':'短','tags':[]}))
    def test_reference_docx_is_text_not_product_import(self):
        raw=docx('知识点','会前明确沟通目标，收集共性问题。')
        self.p=self.s.reference({'id':self.p['id'],'version':self.p['version'],'name':'参考讲义.docx','data':base64.b64encode(raw).decode()})
        self.assertIn('收集共性问题',self.p['brief']['reference_text'])
        self.assertEqual(self.p['pages'],[])
    def test_paused_job_cannot_change_project(self):
        jid=uid();self.db.execute('INSERT INTO course_jobs VALUES(?,?,?,?,?,?,?)',(jid,self.p['id'],'master','paused',dump({'tasks':{'-1':'original-task'},'done':[]}), '待查询',stamp()))
        with self.assertRaises(PublishError): self.s.save({'id':self.p['id'],'version':self.p['version'],'style':'new'})
    def test_known_rejection_does_not_become_unknown(self):
        from radar.note_tracking import TrackingError
        self.brief();self.p=self.s.save({'id':self.p['id'],'version':self.p['version'],'style':'水彩'})
        original=Client.request
        def rejected(client,path,body=None):
            error=TrackingError('APIMart 余额不足');error.http_status=402;raise error
        Client.request=rejected
        try: self.assertEqual(self.job('master')['status'],'failed')
        finally: Client.request=original


if __name__=='__main__': unittest.main()
