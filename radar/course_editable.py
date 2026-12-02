"""Prepare layers from existing course artwork without sending it to a provider."""

import base64
from contextlib import contextmanager
from functools import lru_cache
from math import atan2, degrees
from queue import Empty, LifoQueue
from threading import BoundedSemaphore, Lock
from unicodedata import east_asian_width
from . import course_editable_models


_parallel_pages = 2
_processing = BoundedSemaphore(_parallel_pages)
_subject_processing = BoundedSemaphore(1)
_ocr_engines = LifoQueue(maxsize=_parallel_pages)
_opencv_lock = Lock()
MAX_SUBJECTS = 12
ERASER_RADII = {'fine': 0.004, 'normal': 0.008, 'wide': 0.022}


@lru_cache(maxsize=1)
def _configure_opencv():
    import cv2

    cv2.setNumThreads(1)


def _recognize(source):
    try:
        engine = _ocr_engines.get_nowait()
    except Empty:
        from rapidocr_onnxruntime import RapidOCR

        engine = RapidOCR(intra_op_num_threads=1, inter_op_num_threads=1)
    try:
        return engine(source, use_cls=False, text_score=0.60, return_word_box=True)
    finally:
        _ocr_engines.put_nowait(engine)


@contextmanager
def _processing_slot(needs_subject_model):
    if needs_subject_model and not _subject_processing.acquire(blocking=False):
        raise ValueError('正在提取其他页面的主体，请稍后重试')
    try:
        if not _processing.acquire(timeout=5):
            raise ValueError('拆分任务较多，请稍后重试')
        try:
            with _opencv_lock:
                _configure_opencv()
            yield
        finally:
            _processing.release()
    finally:
        if needs_subject_model:
            _subject_processing.release()


def _validate_boxes(boxes):
    if not isinstance(boxes, list) or len(boxes) > MAX_SUBJECTS:
        raise ValueError(f'每页最多提取 {MAX_SUBJECTS} 个主体')


def _eraser_strokes(strokes):
    strokes = [] if strokes is None else strokes
    message = '擦除笔迹无效或超出本页上限'
    if not isinstance(strokes, list) or len(strokes) > 64:
        raise ValueError(message)
    result = []
    for stroke in strokes:
        size = stroke.get('size') if isinstance(stroke, dict) else 'normal'
        points = stroke.get('points') if isinstance(stroke, dict) else stroke
        if not isinstance(size, str) or size not in ERASER_RADII:
            raise ValueError(message)
        if not isinstance(points, list) or not 1 <= len(points) <= 256 or any(
            not isinstance(point, list) or len(point) != 2 or any(
                type(value) not in (int, float) or not 0 <= value <= 1 for value in point
            ) for point in points
        ):
            raise ValueError(message)
        result.append((points, ERASER_RADII[size]))
    return result


def prepare(image, boxes, models_dir, strokes=None):
    _validate_boxes(boxes)
    strokes = _eraser_strokes(strokes)
    with _processing_slot(bool(boxes)):
        return _prepare(image, boxes, models_dir, strokes)


def suggest_subjects(image, boxes, models_dir):
    _validate_boxes(boxes)
    with _processing_slot(True):
        source = _decoded_image(image)
        height, width = source.shape[:2]
        existing = [_coordinates(box, width, height) for box in boxes]
        texts, _, _ = _text_layers(source)
        return course_editable_models.find_subject_boxes(models_dir, source, texts, existing)


@lru_cache(maxsize=2)
def _clean_text(image):
    import cv2

    source = _decoded_image(image)
    texts, text_mask, repairs = _text_layers(source)
    clean = cv2.inpaint(source, text_mask, 4, cv2.INPAINT_TELEA) if texts else source.copy()
    for x, y, ink, color in repairs:
        region = clean[y:y+ink.shape[0], x:x+ink.shape[1]]
        region[ink] = color
    return clean, texts


def _prepare(image, boxes, models_dir, strokes):
    import cv2
    import numpy as np

    base, texts = _clean_text(image)
    clean = base.copy()
    height, width = clean.shape[:2]
    covered = np.zeros((height, width), np.uint8)
    subjects = []
    for box in boxes:
        rect = _coordinates(box, width, height)
        selection = _box_mask(image, rect, box.get('mode') == 'rectangle', models_dir)
        subject, mask = _subject_layer(clean, rect, selection, covered)
        subjects.append(subject)
        covered |= mask
    if subjects:
        course_editable_models.fill_subject_holes(models_dir,clean,covered)
    if strokes:
        mask = np.zeros((height, width), np.uint8)
        for stroke, relative_radius in strokes:
            radius = max(3, round(width * relative_radius))
            points = [(round(x * (width - 1)), round(y * (height - 1))) for x, y in stroke]
            cv2.circle(mask, points[0], radius, 255, -1)
            for previous, point in zip(points, points[1:]):
                cv2.line(mask, previous, point, 255, radius * 2)
        clean = cv2.inpaint(clean, mask, 4, cv2.INPAINT_TELEA)
    return {'background': _image_url(clean), 'texts': texts, 'subjects': subjects}


@lru_cache(maxsize=2)
def _decoded_image(image):
    import cv2
    import numpy as np

    source = cv2.imdecode(np.frombuffer(image,np.uint8),cv2.IMREAD_COLOR)
    if source is None:
        raise ValueError('这张页面图片无法读取')
    height,width = source.shape[:2]
    if max(width,height)>2048:
        ratio = 2048/max(width,height)
        source = cv2.resize(source,(round(width*ratio),round(height*ratio)),interpolation=cv2.INTER_AREA)
    return source


def read_page_text(image):
    """Read words from a flattened page without changing its image."""
    with _processing_slot(False):
        rows, _ = _recognize(_decoded_image(image))
        return '\n'.join(row[1].strip() for row in (rows or []) if row[1].strip())


def _coordinates(box, width, height):
    if not isinstance(box, dict):
        raise ValueError('主体选区无效')
    values = [box.get(key) for key in ('x', 'y', 'w', 'h')]
    if any(type(value) not in (int, float) or not 0 <= value <= 1 for value in values):
        raise ValueError('主体选区超出画面')
    x, y, w, h = values
    left, top, right, bottom = round(x * width), round(y * height), min(width, round((x + w) * width)), min(height, round((y + h) * height))
    if right - left < 12 or bottom - top < 12:
        raise ValueError('选区太小，请把主体完整框起来')
    if w * h > 0.7:
        raise ValueError('一次框一个主体，选区请缩小一些')
    return left, top, right, bottom


def _text_rotation(polygon):
    if len(polygon) != 4:
        return 0
    top_left, top_right, bottom_right, bottom_left = polygon
    dx = top_right[0] - top_left[0] + bottom_right[0] - bottom_left[0]
    dy = top_right[1] - top_left[1] + bottom_right[1] - bottom_left[1]
    angle = (degrees(atan2(dy, dx)) + 90) % 180 - 90
    return round(angle, 1) if 0.8 <= abs(angle) <= 30 else 0


def _text_layers(source):
    import cv2
    import numpy as np

    height, width = source.shape[:2]
    mask = np.zeros((height, width), np.uint8)
    lab = cv2.cvtColor(source, cv2.COLOR_BGR2LAB)
    rows, _ = _recognize(source)
    layers = []
    repairs = []
    for polygon, text, confidence, glyphs, characters, _ in (rows or [])[:80]:
        if not text.strip() or confidence < 0.60:
            continue
        points = np.rint(polygon).astype(np.int32)
        left, top, w, h = cv2.boundingRect(points)
        right, bottom = min(width, left + w), min(height, top + h)
        left, top = max(0, left), max(0, top)
        if right <= left or bottom - top < 9:
            continue
        pad = max(3, round(h * 0.17))
        x0, y0, x1, y1 = max(0, left-pad), max(0, top-pad), min(width, right+pad), min(height, bottom+pad)
        polygon_mask = np.zeros((y1-y0, x1-x0), np.uint8)
        cv2.fillConvexPoly(polygon_mask, points - (x0, y0), 255)
        expanded = cv2.dilate(polygon_mask, np.ones((2*pad+1, 2*pad+1), np.uint8))
        pixels = lab[y0:y1, x0:x1].astype(np.float32)
        border = pixels[(expanded > 0) & (polygon_mask == 0)]
        if not len(border):
            continue
        # A near-uniform card has consistent color along its edge even when
        # bold lettering occupies most of the recognized polygon.
        bins = np.rint(border / 12).astype(np.int32)
        codes = (bins[:, 0] * 22 + bins[:, 1]) * 22 + bins[:, 2]
        center = np.median(border[codes == np.bincount(codes).argmax()], axis=0)
        distance = np.linalg.norm(pixels - center, axis=2)
        edge_match = (distance[(expanded > 0) & (polygon_mask == 0)] < 20).mean()
        line_match = (distance[polygon_mask > 0] < 20).mean()
        card = edge_match > 0.60 or (edge_match > 0.22 and line_match > 0.50)
        crop = source[y0:y1, x0:x1]
        glyph_ink, colors = _glyph_ink(crop, pixels, distance, glyphs, (x0,y0), polygon_mask)
        intact_card = card and edge_match > 0.80
        if card:
            if edge_match > 0.60:
                bounds = cv2.dilate(polygon_mask,np.ones((7,7),np.uint8)) if intact_card else polygon_mask
                ink = (bounds > 0) & (distance >= 21)
            else:
                band = np.zeros(polygon_mask.shape,bool)
                band[top-y0+round(h*0.16):bottom-y0-round(h*0.21)] = True
                ink = glyph_ink | (band & (polygon_mask>0) & (distance>42))
        else:
            center = np.median(border, axis=0)
            distance = np.linalg.norm(pixels - center, axis=2)
            inside = distance[polygon_mask > 0]
            noise = np.percentile(np.linalg.norm(border - center, axis=1), 82)
            ink = (expanded > 0) & (distance >= max(14, noise + 6, np.percentile(inside, 64) * 0.60))
        core = ink & (polygon_mask > 0)
        if not core.any():
            continue
        # Keep the change close to the recognized area, including antialiasing.
        radius = max(2, min(5, round(h * 0.045)))
        ink_mask = cv2.dilate(ink.astype(np.uint8) * 255, np.ones((2*radius+1, 2*radius+1), np.uint8))
        if not intact_card:
            ink_mask &= polygon_mask
        if card:
            backdrop = crop[(expanded > 0) & (distance < 13)]
            repairs.append((x0,y0,ink_mask > 0,np.median(backdrop, axis=0).astype(np.uint8)))
        else:
            mask[y0:y1, x0:x1] |= ink_mask
        swatch = np.median(crop[core], axis=0).astype(int)[::-1]
        box_width = min(width - left, max(w * 1.12, w + h * 0.25))
        char_width = sum(1 if east_asian_width(char) in ('W','F','A') else 0.56 for char in text)
        font_size = min(h / height * 540 * 0.91, w / width * 960 / char_width)
        layers.append({
            'text': text, 'color': ''.join(f'{value:02x}' for value in swatch),
            'x': left / width, 'y': max(0, top - h * 0.13) / height,
            'w': box_width / width,
            'h': min(height - top, h * 1.28) / height,
            'size': max(6, min(120, int(font_size))),
            'rotation': _text_rotation(polygon),
            'colors': colors if len(colors)==len(text) and ''.join(characters)==text and all(colors) else [],
        })
    return sorted(layers, key=lambda item: (item['y'], item['x'])), mask, repairs


def _glyph_ink(crop, pixels, distance, glyphs, offset, line):
    import cv2
    import numpy as np

    union = np.zeros(line.shape, bool)
    colors = []
    for glyph in glyphs:
        points = np.rint(glyph).astype(np.int32) - offset
        mask = np.zeros(line.shape, np.uint8)
        cv2.fillConvexPoly(mask,points,255)
        x,y,w,h = cv2.boundingRect(points)
        # Estimate the stroke colour from the middle of each character.
        interior = mask[max(0,y+h//6):y+5*h//6,max(0,x+w//8):x+7*w//8].astype(bool)
        view = np.s_[max(0,y+h//6):y+5*h//6,max(0,x+w//8):x+7*w//8]
        local = pixels[view][interior & (distance[view] > 55)]
        if not len(local):
            colors.append('')
            continue
        bins = np.rint(local / 20).astype(np.int32)
        codes = (bins[:,0]*14+bins[:,1])*14+bins[:,2]
        swatch = np.median(local[codes==np.bincount(codes).argmax()],axis=0)
        radius = max(2,min(9,round(w*0.13)))
        near = cv2.dilate(mask,np.ones((2*radius+1,2*radius+1),np.uint8)) > 0
        match = near & (line>0) & (distance>29) & (np.linalg.norm(pixels-swatch,axis=2)<52)
        union |= match
        color = np.median(crop[match],axis=0).astype(int)[::-1] if match.any() else []
        colors.append(''.join(f'{value:02x}' for value in color))
    return union, colors


@lru_cache(maxsize=16)
def _box_mask(image, rect, rectangle, models_dir):
    import numpy as np

    x0,y0,x1,y1=rect
    if rectangle:
        return np.full((y1-y0,x1-x0),255,np.uint8)
    return course_editable_models.subject_mask(models_dir,_decoded_image(image),rect)


def _subject_layer(clean, rect, selection, covered):
    import cv2
    import numpy as np

    x0, y0, x1, y1 = rect
    height, width = clean.shape[:2]
    crop = clean[y0:y1, x0:x1]
    keep = selection.copy()
    keep[covered[y0:y1, x0:x1] > 0] = 0
    ys, xs = np.nonzero(keep)
    if not xs.size:
        raise ValueError('这个选区和已提取主体重叠，请换个位置')
    left, right = int(xs.min()), int(xs.max())+1
    top, bottom = int(ys.min()), int(ys.max())+1
    cutout = cv2.cvtColor(crop[top:bottom, left:right], cv2.COLOR_BGR2BGRA)
    cutout[:, :, 3] = keep[top:bottom, left:right]
    mask = np.zeros((height, width), np.uint8)
    mask[y0:y1, x0:x1] = keep
    return {
        'image': _image_url(cutout),
        'x': (x0+left)/width, 'y': (y0+top)/height, 'w': (right-left)/width, 'h': (bottom-top)/height,
    }, mask


def _image_url(image):
    import cv2

    ok, data = cv2.imencode('.png', image, [cv2.IMWRITE_PNG_COMPRESSION, 2])
    if not ok:
        raise ValueError('无法生成预览图层')
    return 'data:image/png;base64,' + base64.b64encode(data).decode('ascii')
