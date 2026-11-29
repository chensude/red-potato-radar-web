"""Download the pinned CPU models for editable PPTX export."""

import argparse
import hashlib
import shutil
import tempfile
from pathlib import Path
from urllib.request import urlopen


# EfficientSAM (yformer/EfficientSAM), LaMa (advimman/lama) and U2-Net (xuebinqin/U-2-Net).
MODELS = {
    'efficientsam_ti.onnx': (
        'https://huggingface.co/spaces/yunyangx/EfficientSAM/resolve/d8dbb1e/efficientsam_ti.onnx',
        '143c3198a7b2a15f23c21cdb723432fb3fbcdbabbdad3483cf3babd8b95c1397',
    ),
    'lama512.onnx': (
        'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e46893/lama_fp32.onnx',
        '1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6',
    ),
    'u2netp.onnx': (
        'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx',
        '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
    ),
}


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def install(directory):
    directory.mkdir(parents=True, exist_ok=True)
    for name, (url, expected) in MODELS.items():
        target = directory / name
        if target.is_file() and digest(target) == expected:
            continue
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as temporary:
            path = Path(temporary.name)
        try:
            with urlopen(url, timeout=90) as response, path.open('wb') as output:
                shutil.copyfileobj(response, output)
            if digest(path) != expected:
                raise ValueError(f'模型校验失败：{name}')
            path.replace(target)
        finally:
            path.unlink(missing_ok=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path, help='工作台数据目录下的 editable-models 文件夹')
    install(parser.parse_args().directory)
