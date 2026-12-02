"""Render uploaded lesson PDFs for the product-note workflow."""

import io
from math import isfinite
from threading import Lock

MAX_BYTES = 20 * 1024 * 1024
MAX_PAGES = 30
_pdfium_lock = Lock()


def render_pages(raw):
    from pypdfium2 import PdfDocument, PdfiumError

    if not raw.startswith(b'%PDF-'):
        raise ValueError('请上传可正常打开的 PDF 文件')
    # PDFium's native library is not safe to call from simultaneous threads.
    if not _pdfium_lock.acquire(blocking=False):
        raise ValueError('正在读取另一份 PDF，请稍后重试')
    try:
        try:
            with PdfDocument(raw) as document:
                if not 1 <= len(document) <= MAX_PAGES:
                    raise ValueError(f'PDF 页数需为 1—{MAX_PAGES} 页')
                pages = []
                for index in range(len(document)):
                    page = document[index]
                    try:
                        width, height = page.get_size()
                        if any(not isfinite(side) or side <= 0 for side in (width, height)):
                            raise ValueError(f'PDF 第 {index + 1} 页尺寸无效')
                        scale = 1600 / max(width, height)
                        if min(width, height) * scale < 64:
                            raise ValueError(f'PDF 第 {index + 1} 页的长宽比例不受支持')
                        bitmap = page.render(scale=scale, rev_byteorder=True)
                        try:
                            output = io.BytesIO()
                            bitmap.to_pil().convert('RGB').save(output, 'PNG')
                        finally:
                            bitmap.close()
                        text_page = page.get_textpage()
                        try:
                            # Keep each page represented in the text model's context.
                            text = text_page.get_text_bounded().strip()[:800]
                        finally:
                            text_page.close()
                        pages.append((text, output.getvalue()))
                    finally:
                        page.close()
                return pages
        except PdfiumError as error:
            message = '请上传未加密、可正常打开的 PDF'
            raise ValueError(message) from error
    finally:
        _pdfium_lock.release()
