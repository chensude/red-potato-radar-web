"""CPU models for finding a subject and repairing its original position."""

from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=3)
def _session(path):
    import onnxruntime as ort

    if not path.is_file():
        raise ValueError('服务器还未安装主体提取模型')
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    return ort.InferenceSession(str(path), options, providers=['CPUExecutionProvider'])


def _overlap(a, b):
    w = min(a[0]+a[2], b[0]+b[2])-max(a[0], b[0])
    h = min(a[1]+a[3], b[1]+b[3])-max(a[1], b[1])
    return max(0,w)*max(0,h)/min(a[2]*a[3],b[2]*b[3])


def find_subject_boxes(directory, source, text_lines, existing):
    import cv2
    import numpy as np

    model = _session(Path(directory) / 'u2netp.onnx')
    input_name, output_name = model.get_inputs()[0].name, model.get_outputs()[0].name
    height, width = source.shape[:2]
    occupied = [(x0/width,y0/height,(x1-x0)/width,(y1-y0)/height) for x0,y0,x1,y1 in existing]
    letters = [(line['x'],line['y'],line['w'],line['h']) for line in text_lines]
    candidates = []
    # Recheck overlapping regions so a large title card has less influence on
    # the foreground estimate. The masks only suggest boxes for confirmation.
    regions = ((0,0,1,1),(0,.24,.57,1),(.43,.24,1,1),(.22,.25,.78,1),(.45,.28,.93,.90))
    for left,top,right,bottom in regions:
        crop = source[round(height*top):round(height*bottom),round(width*left):round(width*right)]
        rgb = cv2.resize(crop,(320,320),interpolation=cv2.INTER_AREA)[:,:,::-1].astype(np.float32)/255
        rgb = (rgb - np.float32([.485,.456,.406])) / np.float32([.229,.224,.225])
        prediction, = model.run([output_name],{input_name:rgb.transpose(2,0,1)[None]})
        contours, _ = cv2.findContours(np.uint8(prediction[0,0]>.65),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            area = cv2.contourArea(contour)*(right-left)*(bottom-top)/(320*320)
            if not .01 <= area <= .24:
                continue
            x,y,w,h = cv2.boundingRect(contour)
            if (left and x<3) or (right<1 and x+w>317) or (top and y<3):
                continue
            bounds=(left+x/320*(right-left),top+y/320*(bottom-top),w/320*(right-left),h/320*(bottom-top))
            if bounds[2]<.075 or bounds[3]<.12 or any(_overlap(bounds,rect)>.35 for rect in letters+occupied):
                continue
            candidates.append((area,bounds))
    suggestions = []
    for _, (x,y,w,h) in sorted(candidates,reverse=True):
        pad = .012
        left,top = max(0,x-pad),max(0,y-pad)
        bounds=(left,top,min(1,x+w+pad)-left,min(1,y+h+pad)-top)
        if any(_overlap(bounds,rect)>.35 for rect in occupied):
            continue
        suggestions.append(dict(zip(('x','y','w','h'),bounds),mode='subject'))
        occupied.append(bounds)
        if len(suggestions)==3:
            break
    return suggestions


def subject_mask(directory, source, rect):
    import cv2
    import numpy as np

    # Supply the selected box in the resized whole image, so the model can
    # distinguish foreground elements that touch or overlap other artwork.
    x0, y0, x1, y1 = rect
    h, w = source.shape[:2]
    scale = min(1, 640 / max(h, w))
    sw, sh = round(w * scale), round(h * scale)
    image = cv2.resize(source, (sw, sh), interpolation=cv2.INTER_AREA)
    pixels = image[:, :, ::-1].transpose(2, 0, 1).astype(np.float32)[None] / 255
    corners = np.array([[[[x0*sw/w, y0*sh/h], [x1*sw/w, y1*sh/h]]]], dtype=np.float32)
    labels = np.array([[[2, 3]]], dtype=np.float32)
    model = _session(Path(directory) / 'efficientsam_ti.onnx')
    masks, scores = model.run(['output_masks','iou_predictions'], {
        'batched_images':pixels, 'batched_point_coords':corners, 'batched_point_labels':labels,
    })
    logits = masks[0, 0]
    quality = scores[0, 0]
    best = int(quality.argmax())
    # If scores are nearly tied, prefer the complete subject over one of its
    # parts, provided the two masks cover substantially the same shape.
    anchor = logits[best] > 0
    viable = np.flatnonzero(quality >= quality[best] - 0.025)
    count = int(anchor.sum())
    for index in viable:
        candidate = logits[index] > 0
        area = int(candidate.sum())
        overlap = (anchor & candidate).sum()
        if count < area and overlap >= area * 0.80:
            best, count = int(index), area
    keep = cv2.resize(logits[best], (w,h), interpolation=cv2.INTER_LINEAR)[y0:y1, x0:x1] > 0
    if keep.mean() < 0.025 or quality[best] < 0.55:
        raise ValueError('没有识别出清晰的主体，请把选区贴近主体边缘')
    return keep.astype(np.uint8) * 255


def fill_subject_holes(directory, image, mask):
    import cv2
    import numpy as np

    model = _session(Path(directory) / 'lama512.onnx')
    size = model.get_inputs()[0].shape[-1]
    x, y, w, h = cv2.boundingRect(mask)
    pad = max(56, round(max(w,h)*0.38))
    top, left = max(0,y-pad), max(0,x-pad)
    bottom, right = min(image.shape[0],y+h+pad), min(image.shape[1],x+w+pad)
    crop = image[top:bottom,left:right]
    hole = mask[top:bottom,left:right]
    scale = size / max(crop.shape[:2])
    target = round(crop.shape[1]*scale), round(crop.shape[0]*scale)
    pixels = cv2.resize(crop,target,interpolation=cv2.INTER_AREA)
    selected = cv2.resize(hole,target,interpolation=cv2.INTER_AREA)
    border = (0, size-target[1], 0, size-target[0])
    pixels = cv2.copyMakeBorder(pixels,*border,cv2.BORDER_REFLECT_101)
    selected = cv2.copyMakeBorder(selected,*border,cv2.BORDER_REFLECT_101)
    # The source pixels are copied back verbatim everywhere outside the mask.
    enlarged = cv2.dilate((selected>0).astype(np.uint8),np.ones((5,5),np.uint8))
    rgb = pixels[:, :, ::-1].transpose(2,0,1).astype(np.float32)[None] / 255
    result, = model.run(None,{'image':rgb, 'mask':enlarged[None,None].astype(np.float32)})
    output = result[0, :, :target[1], :target[0]].transpose(1,2,0)[:, :, ::-1]
    output = cv2.resize(np.rint(output).clip(0,255).astype(np.uint8),
                        (crop.shape[1],crop.shape[0]),interpolation=cv2.INTER_CUBIC)
    crop[hole>0] = output[hole>0]
