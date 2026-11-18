"""Explicit small live acceptance run. Never retries provider POSTs.

Uses an isolated ignored database, not the user's product/monitor database.
Run once with --live. Rerunning polls paused known image tasks only, never
automatically resubmits a failed/unknown task.
"""
import argparse
import base64
import json
import os
import sys
import time
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from radar.database import Database
from radar.studio import Studio
from radar.course_studio import CourseStudio
from radar.course_prompts import VERSION


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--live',action='store_true');parser.add_argument('--refresh-packaging',action='store_true',help='Explicitly pay for one fresh packaging text request.');args=parser.parse_args()
    if not args.live: raise SystemExit('Requires explicit --live; creates paid test images.')
    config_path=ROOT.parent/'culture-ppt-studio'/'config.json'
    config=json.loads(config_path.read_text('utf-8')) if config_path.exists() else {}
    key=os.environ.get('APIMART_API_KEY') or config.get('api_key')
    if not key: raise SystemExit('No configured credential.')
    folder=ROOT/'data'/'course-acceptance';folder.mkdir(parents=True,exist_ok=True)
    db=Database(folder/'acceptance.db')
    studio=Studio(db,folder);studio.key=lambda:key
    cfg={'base_url':config.get('base_url','https://api.apib.ai/v1'),'model':config.get('text_model') or 'gpt-5.6-sol','protocol':'responses'}
    with db.connect() as c: c.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('xhs_ai',?)",(json.dumps(cfg),))
    store=CourseStudio(studio,ROOT)
    rows=store.listing()['projects']
    p=store.get(rows[0]['id']) if rows else store.save({})
    if not p['brief']['title']:
        p=store.save({'id':p['id'],'version':p['version'],'brief':{'title':'一年级新生家长会：家校沟通与准备','audience':'小学一年级班主任','grade':'一年级上学期','subject':'班级管理','scenario':'开学第一次家长会','page_count':2,'reference_text':'本套为原创演示样品，不冒充教材。封面说明家校沟通主题，第二页提供三项会前准备：明确本次沟通目标、收集家长共性问题、检查设备和交流流程。不要编造班级统计或使用效果。'},'style':'温暖自然的绘本插画，苔藓绿、奶油白与暖杏色。细腻纸张肌理，树木与校园场景，主画面明确，干净留白，禁止固定图标模板。'})
    def wait(p):
        last=''
        while p.get('job') and p['job']['status'] in ('queued','running'):
            text=p['job']['message']
            if text!=last: print(text,flush=True);last=text
            time.sleep(3);p=store.get(p['id'])
        if p.get('job') and p['job']['status'] not in ('done','cancelled'):
            print('Stopped:',p['job']['status'],p['job']['message'],flush=True)
            raise SystemExit(2)
        return p
    def run(p,kind):
        print('Stage:',kind,flush=True)
        return wait(store.start({'id':p['id'],'version':p['version'],'kind':kind}))
    if p.get('job') and p['job']['status']=='paused': p=wait(store.resume({'job_id':p['job']['id']}))
    elif p.get('job') and p['job']['status'] in ('unknown','failed'): raise SystemExit('Previous task requires review; no duplicate submission.')
    if not p['pages']: p=run(p,'outline')
    if not p['outline_confirmed']: p=store.save({'id':p['id'],'version':p['version'],'pages':p['pages'],'outline_confirmed':True})
    if not p['master_id']: p=run(p,'master')
    if not p['master_confirmed']: p=store.save({'id':p['id'],'version':p['version'],'master_confirmed':True})
    if not all(x.get('scene') for x in p['pages']): p=run(p,'storyboard')
    if not p['pages'][0].get('image_id'): p=run(p,'sample')
    if not all(x.get('image_id') for x in p['pages']): p=run(p,'pages')
    if not p.get('companions'): p=run(p,'companions')
    if not p.get('packaging') or args.refresh_packaging: p=run(p,'packaging')
    if not p.get('keywords'): p=store.save({'id':p['id'],'version':p['version'],'keywords':'一年级家长会PPT、一年级新生家长会、开学家长会课件'})
    if not p.get('notes'): p=run(p,'notes')
    for i,page in enumerate(p['pages'],1): (folder/f'slide-{i}.png').write_bytes(store.asset(page['image_id'])['data'])
    for index,note in enumerate(p['notes'],1):
        for i,aid in enumerate(store.note_media(p,note)['images'],1):
            (folder/f'note-{index}-image-{i}.png').write_bytes(store.asset(aid)['data'])
    result=store.export({'id':p['id'],'version':p['version'],'reviewed':True})
    (folder/'product-pack.zip').write_bytes(base64.b64decode(result['data']))
    report={'project_id':p['id'],'model':'gpt-image-2.5-flare','pages':len(p['pages']),'notes':len(p['notes']),'note_issues':[{'index':i+1,'issues':n['issues']} for i,n in enumerate(p['notes'])],'job_tasks':[json.loads(x['data']).get('tasks',{}) for x in db.rows('SELECT data FROM course_jobs')],'workflow_version':VERSION}
    (folder/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf-8')
    print(json.dumps(report,ensure_ascii=False),flush=True)
    print('Saved isolated acceptance artifacts:',folder,flush=True)


if __name__=='__main__': main()
