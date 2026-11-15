"""Explicit APIMart Image 2.5 asset run. Persists task IDs; never auto-retries submissions.

Reads an existing local config or APIMART_API_KEY into memory, never logs credentials.
Usage: python scripts/generate_starter_covers.py --submit --poll-seconds 45
Known tasks resume on subsequent --poll-seconds calls without additional purchases.
"""
import argparse
import json
import os
from pathlib import Path
import ssl
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from radar.ca_bundle import CA_CERTIFICATES

MODEL = 'gpt-image-2.5-flare'
STATE = ROOT / 'data' / 'starter-cover-tasks.json'
OUTPUT = ROOT / 'frontend/public/starter-covers'
COMMON = '''Use case: product-mockup. Attractive premium editorial photograph for a Chinese virtual-product discovery card, landscape 4:3, full-bleed. Warm ivory, natural tactile materials, gentle daylight, realistic paper and physical depth. Objects fill central 85% and remain recognizable at thumbnail size. Rich useful product contents, not blank paper piles. No app UI, border, people, brand, watermark, sales figures or badges. Only specified short Chinese title may appear; other pages use tiny illustrative marks rather than fake paragraphs. Professional restrained product photography, believable composition, soft shadows, crisp focal subjects.'''
COVERS = [
    ('parent-meeting', '家长会 PPT', '''Open slim laptop on light oak teacher desk displaying an elegant sage-and-cream illustrated school-family presentation. Screen has a leafy tree and small school illustration, large title "家长会". Two matching printed landscape slides show classroom-routine infographic and neat school calendar. White cup and pencil unobtrusively behind. Three-quarter overhead view, softly blurred classroom, fresh calm confident education product photography.'''),
    ('classroom-decor', '教室环创素材', '''Beautiful kindergarten reading corner: ivory wall with imaginative handmade layered-paper forest bulletin display, scalloped forest canopy, sky-blue birds, sage leaves and colorful reading pockets. Foreground oak table with matching printable cutout sheets and scissors demonstrates digital printables becoming real classroom decoration. Tiny wooden chair to side. Cream, sky blue and sage, cheerful sophisticated close-up room photography. No visible words.'''),
    ('paper-craft', '立体手抄报', '''Spectacular finished handmade pop-up paper report on cream craft desk: open landscape folder with three-dimensional storybook garden rising from center, layered paper flowers, small arched bridge, butterflies and tiny open book. Neatly arranged printable template pieces and child-safe scissors. Peach, butter yellow and terracotta. Oblique close-up emphasizes folded cardstock construction and beautiful layered paper shadows. Not abstract origami, no visible words.'''),
    ('teacher-handbook', '新手班主任手册', '''Practical teacher planner open on light oak desk, four useful printed inserts arranged around it: class seating grid with soft-colored square icons, weekly schedule of pastel time blocks, parent communication cards and checklist. Matching closed oat linen book with sage spine has exact title "班主任手册". Copper binder clip and simple pen. Warm oat, ivory and muted olive, editorial overhead stationery photography, real printed structure, tactile paper, no other readable words.'''),
    ('interview-cards', '结构化面试练习卡', '''Thick interview practice flashcards fanned across ivory desk beside upright lavender storage box and open ring-bound practice booklet. Cards contain professional diagrammatic response frameworks: three connected circles, branching logic tree, short three-step arrows, small numbered tags. Main card has exact title "面试练习卡". Dusty lilac, muted plum, cream. Overhead editorial product photography, elegant layered depth and useful informational diagrams, no other readable words.'''),
    ('family-study', '亲子研学手册', '''Nature exploration field workbook open on ivory picnic cloth in sunny garden. Pages show beautiful botanical observations, leaf illustrations, simple trail map and grid for nature discoveries. Matching closed sage booklet with exact title "自然研学". Real magnifying glass, two collected leaves and short colored pencil make believable family study kit. Soft mint, forest green, warm cream; dappled morning sunlight, oblique editorial photography, rich tactile detail, no other readable words.'''),
]
SCENES = [
    ('classroom', '教室投影场景', '''Photorealistic portrait 3:4 background for compositing a real presentation into a classroom projection screen. Warm welcoming empty Chinese primary-school classroom, soft natural daylight, ivory walls and light oak desks in lower foreground. A large clean rectangular landscape 16:9 projection screen fills most of upper-middle image, entirely uniform light gray with absolutely no content, no text. Screen nearly front-facing, slight natural perspective, all four sharp corners clearly visible, unobstructed. Screen interior approximately x=0.09..0.91 and y=0.21..0.56 of image. Restrained sage classroom details, no people, no logos, no watermark, no writing on blackboard. Realistic high-end education lifestyle photography, not illustration.'''),
    ('laptop', '桌面笔电场景', '''Photorealistic portrait 3:4 background for compositing a real presentation into a laptop screen. Elegant warm ivory teacher workspace, pale oak desk, notebook and pencil quietly aside, soft daylight, pale sage plant blurred in background. Open unbranded silver laptop centered and fills most of image width, camera nearly frontal slightly above screen, screen is landscape 16:9 with entirely uniform light gray interior and absolutely no content. All four inner screen corners sharp and unobstructed. Screen interior approximately x=0.10..0.90 and y=0.24..0.58 of image; keyboard and trackpad below. Believable subtle perspective, no people, no logo, no watermark, no other readable words. Premium crisp editorial photography.'''),
]


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def save(state):
    STATE.parent.mkdir(parents=True, exist_ok=True)
    temporary = STATE.with_suffix('.json.new')
    temporary.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(STATE)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--config', type=Path, default=ROOT.parent / 'culture-ppt-studio/config.json')
    p.add_argument('--submit', action='store_true')
    p.add_argument('--scenes', action='store_true', help='Generate only the two explicitly requested display backgrounds.')
    p.add_argument('--poll-seconds', type=int, default=0)
    args = p.parse_args()
    cfg = json.loads(args.config.read_text(encoding='utf-8')) if args.config.exists() else {}
    key = os.getenv('APIMART_API_KEY') or cfg.get('api_key')
    base = (os.getenv('APIMART_BASE_URL') or cfg.get('base_url') or 'https://api.apimart.ai/v1').rstrip('/')
    if urlsplit(base).hostname not in {'api.apimart.ai', 'api.apib.ai'} or not key:
        raise SystemExit('No supported configured APIMart credential; nothing submitted.')
    ctx = ssl.create_default_context()
    ctx.load_verify_locations(cadata=CA_CERTIFICATES)
    opener = build_opener(HTTPSHandler(context=ctx), NoRedirect())
    state = json.loads(STATE.read_text(encoding='utf-8')) if STATE.exists() else {}
    output = ROOT / 'frontend/public/note-scenes' if args.scenes else OUTPUT
    output.mkdir(parents=True, exist_ok=True)
    assets = SCENES if args.scenes else COVERS
    group = 'scenes:' if args.scenes else 'covers:'

    def request(path, payload=None):
        headers = {'Authorization': 'Bearer ' + key, 'Accept': 'application/json'}
        data = None
        if payload is not None:
            headers['Content-Type'] = 'application/json'
            data = json.dumps(payload, ensure_ascii=False).encode()
        with opener.open(Request(base + path, data=data, headers=headers), timeout=45) as response:
            return json.loads(response.read(4 * 1024 * 1024))

    if args.submit:
        for slug, title, scene in assets:
            name = group + slug
            if name in state:
                continue
            prompt = scene if args.scenes else COMMON + '\nScene: ' + scene
            state[name] = {'status': 'submitting', 'model': MODEL, 'title': title, 'prompt': prompt}
            save(state)
            try:
                result = request('/images/generations', {'model': MODEL, 'prompt': prompt,
                    'size': '3:4' if args.scenes else '4:3', 'resolution': '1k', 'quality': 'medium',
                    'n': 1, 'output_format': 'webp', 'output_compression': 85})
                task_id = result.get('data', [{}])[0].get('task_id')
                if not task_id:
                    raise ValueError('No task ID')
                state[name].update(status='submitted', task_id=task_id)
                save(state)
                print(json.dumps({'asset': name, 'status': 'submitted', 'task_id': task_id}), flush=True)
            except HTTPError as exc:
                state[name].update(status='rejected' if 400 <= exc.code < 500 else 'unknown', http_status=exc.code)
                save(state)
                raise SystemExit(f'{name}: HTTP {exc.code}; stopped, no automatic retry.') from None
            except Exception as exc:
                state[name]['status'] = 'unknown'
                save(state)
                raise SystemExit(f'{name}: submission uncertain ({type(exc).__name__}); stopped, no retry.') from None
            time.sleep(1.1)
    deadline = time.monotonic() + args.poll_seconds
    while args.poll_seconds and time.monotonic() < deadline:
        active = [(name, i) for name, i in state.items() if name.startswith(group) and i.get('task_id') and i['status'] not in {'saved', 'failed'}]
        if not active:
            break
        for name, item in active:
            try:
                task = request('/tasks/' + item['task_id'])['data']
                item['status'] = task.get('status', 'unknown')
                for field in ('cost', 'credits_cost', 'usage'):
                    if field in task:
                        item[field] = task[field]
                if item['status'] == 'completed':
                    images = (task.get('result') or {}).get('images') or []
                    urls = images[0].get('url', []) if images else []
                    url = urls[0] if isinstance(urls, list) and urls else urls
                    parts = urlsplit(url)
                    asset_hosts = {'upload.apimart.ai', 'getapib.org'}
                    if parts.scheme != 'https' or parts.hostname not in asset_hosts or parts.username or parts.password or parts.port not in (None, 443):
                        item['download_host'] = parts.hostname
                        save(state)
                        raise ValueError('Unsupported asset host')
                    with opener.open(Request(url, headers={'Accept': 'image/webp,image/png,image/jpeg'}), timeout=45) as response:
                        image = response.read(16 * 1024 * 1024 + 1)
                    if len(image) > 16 * 1024 * 1024 or image[:4] != b'RIFF' or image[8:12] != b'WEBP':
                        raise ValueError('Not a bounded WebP image')
                    (output / (name.split(':', 1)[1] + '.webp')).write_bytes(image)
                    item.update(status='saved', bytes=len(image))
                save(state)
                print(json.dumps({'asset': name, 'status': item['status'], 'bytes': item.get('bytes'), 'cost': item.get('cost')}), flush=True)
            except Exception as exc:
                save(state)
                print(json.dumps({'asset': name, 'poll_error': type(exc).__name__, 'status': item['status'], 'download_host': item.get('download_host')}), flush=True)
        if time.monotonic() < deadline:
            time.sleep(5)
    manifest = {'model': MODEL, 'provider': 'APIMart', 'resolution': '1k', 'quality': 'medium',
        'purpose': 'AI-generated illustrative scenarios, not actual products or sales evidence.',
        'assets': [{k: i[k] for k in ('title', 'prompt', 'model', 'task_id', 'cost', 'credits_cost', 'usage', 'bytes') if k in i} | {'file': name.split(':', 1)[1] + '.webp'}
                   for name, i in state.items() if name.startswith(group) and i['status'] == 'saved']}
    (output / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'saved': len(manifest['assets']), 'total': len(assets)}), flush=True)


if __name__ == '__main__':
    main()
