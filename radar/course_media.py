"""Bounded image exports. Actual slide pixels are used in all display pictures."""
import base64
import io
import math
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape
from xml.etree import ElementTree
from PIL import Image, ImageOps

Image.MAX_IMAGE_PIXELS = 24_000_000
MAX_FILE = 8 * 1024 * 1024


def decode(value, output_format='PNG'):
    if not isinstance(value, str) or len(value) > MAX_FILE * 4 // 3 + 10:
        raise ValueError('图片最大8MB')
    try:
        raw = base64.b64decode(value, validate=True)
        with Image.open(io.BytesIO(raw)) as im:
            if im.width * im.height > 24_000_000 or min(im.size) < 64:
                raise ValueError()
            im.load()
            im = ImageOps.exif_transpose(im).convert('RGB')
            im.thumbnail((2400, 2400))
            out = io.BytesIO()
            if output_format=='JPEG': im.save(out,'JPEG',quality=90,subsampling=0)
            else: im.save(out,'PNG')
            return out.getvalue()
    except Exception:
        raise ValueError('请选择有效的 PNG、JPEG 或 WebP 图片（最大2400万像素）') from None


def thumbnail(raw, width):
    """Return a compact width-bounded WebP production-asset preview."""
    with Image.open(io.BytesIO(raw)) as im:
        preview=ImageOps.exif_transpose(im).convert('RGB')
        if preview.width > width:
            height=max(1,round(preview.height*width/preview.width))
            preview=preview.resize((width,height),Image.Resampling.LANCZOS)
        out=io.BytesIO();preview.save(out,'WEBP',quality=86,method=3);return out.getvalue()


def render_note_slide(value):
    binary=shutil.which('soffice')
    if not binary: raise ValueError('课件页面渲染服务暂不可用')
    if not isinstance(value,str) or len(value)>2_700_000: raise ValueError('课件页面文件过大')
    try:
        raw=base64.b64decode(value,validate=True)
        with zipfile.ZipFile(io.BytesIO(raw)) as deck:
            parts=deck.infolist()
            if len(parts)>100 or sum(part.file_size for part in parts)>16_000_000:
                raise ValueError()
            if [part.filename for part in parts if re.fullmatch(r'ppt/slides/slide\d+\.xml',part.filename)]!=['ppt/slides/slide1.xml']:
                raise ValueError()
            for part in parts:
                if part.is_dir(): continue
                if part.filename.startswith(('ppt/embeddings/','ppt/activeX/')) or part.filename.lower().endswith('.bin'):
                    raise ValueError()
                if part.filename.endswith(('.rels','.xml')):
                    xml=deck.read(part)
                    if any(marker in xml for marker in (b'<!DOCTYPE',b'<!ENTITY')): raise ValueError()
                    if part.filename.endswith('.rels') and any(
                        node.get('TargetMode','').lower()=='external' for node in ElementTree.fromstring(xml)
                    ): raise ValueError()
    except (ValueError,zipfile.BadZipFile,TypeError,ElementTree.ParseError) as error:
        raise ValueError('请选择一页有效的课件文件') from error
    with tempfile.TemporaryDirectory(prefix='radar-note-slide-') as directory:
        root=Path(directory)
        deck=root/'slide.pptx';deck.write_bytes(raw)
        settings='png:impress_png_Export:{"PixelWidth":{"type":"long","value":"1600"},"PixelHeight":{"type":"long","value":"900"}}'
        try:
            subprocess.run([binary,f'-env:UserInstallation={(root/"profile").as_uri()}','--headless','--norestore',
                            '--convert-to',settings,'--outdir',str(root),str(deck)],
                           timeout=30,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
            with Image.open(root/'slide.png') as frame:
                out=io.BytesIO()
                frame.convert('RGB').save(out,'JPEG',quality=92,subsampling=0)
                return out.getvalue()
        except (OSError,subprocess.SubprocessError) as error:
            raise ValueError('课件页面渲染失败，请重试') from error


def pdf(images):
    pages = [Image.open(io.BytesIO(raw)).convert('RGB') for raw in images]
    out = io.BytesIO()
    pages[0].save(out, 'PDF', save_all=True, append_images=pages[1:], resolution=144)
    return out.getvalue()


def collage(images, compact=False):
    count = min(len(images), 6)
    if compact:
        if not count: raise ValueError('拼图至少需要一张商品页')
        gap=24;columns=1 if count<=2 else 2
        width=(1200-(columns+1)*gap)//columns;height=round(width*9/16)
        rows=math.ceil(count/columns)
        canvas=Image.new('RGB',(1200,rows*height+(rows+1)*gap),'#f6f2eb')
        for i,raw in enumerate(images[:count]):
            im=Image.open(io.BytesIO(raw)).convert('RGB')
            tile=ImageOps.contain(im,(width,height))
            x=gap+(i%columns)*(width+gap)
            if columns==2 and count%2 and i==count-1: x=(1200-width)//2
            y=gap+(i//columns)*(height+gap)
            canvas.paste(tile,(x+(width-tile.width)//2,y+(height-tile.height)//2))
        out=io.BytesIO();canvas.save(out,'PNG');return out.getvalue()
    canvas = Image.new('RGB', (1200, 1600), '#f6f2eb')
    gap, width = 24, 564
    height = min(480, (1600 - (math.ceil(count / 2) + 1) * gap) // math.ceil(count / 2))
    for i, raw in enumerate(images[:count]):
        im = Image.open(io.BytesIO(raw)).convert('RGB')
        tile = ImageOps.contain(im, (width, height))
        x, y = gap + (i % 2) * (width + gap), gap + (i // 2) * (height + gap)
        canvas.paste(tile, (x + (width-tile.width)//2, y+(height-tile.height)//2))
    out = io.BytesIO()
    canvas.save(out, 'PNG')
    return out.getvalue()


def validate_corners(corners):
    if not isinstance(corners, list) or len(corners) != 4:
        raise ValueError('请依次设置屏幕左上、右上、右下、左下四点')
    if any(not isinstance(p, list) or len(p) != 2 or any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v <= 1 for v in p) for p in corners):
        raise ValueError('屏幕坐标应为0到1之间的四组坐标')
    area = sum(corners[i][0]*corners[(i+1)%4][1]-corners[(i+1)%4][0]*corners[i][1] for i in range(4))/2
    crosses = []
    for i in range(4):
        a,b,c = corners[i],corners[(i+1)%4],corners[(i+2)%4]
        crosses.append((b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]))
    if area < .005 or any(v <= 0 for v in crosses):
        raise ValueError('四点必须顺时针组成凸四边形，且不能过小')
    return corners


def detect_screen(raw):
    """Conservatively find one solid magenta quadrilateral; ambiguity needs manual points."""
    with Image.open(io.BytesIO(raw)) as im:
        sample=im.convert('RGB');sample.thumbnail((360,480))
    width,height=sample.size
    pixels=sample.tobytes()
    mask={i//3 for i in range(0,len(pixels),3) if pixels[i]>165 and pixels[i+2]>165 and pixels[i+1]<110
          and pixels[i]-pixels[i+1]>85 and pixels[i+2]-pixels[i+1]>85}
    components=[]
    while mask:
        seed=mask.pop();stack=[seed];component=[seed]
        while stack:
            current=stack.pop();x,y=current%width,current//width
            for neighbor in ((current-1 if x else -1),(current+1 if x+1<width else -1),
                             (current-width if y else -1),(current+width if y+1<height else -1)):
                if neighbor in mask:
                    mask.remove(neighbor);stack.append(neighbor);component.append(neighbor)
        if len(component)>width*height*.015: components.append(component)
    if len(components)!=1: return []
    points=[(i%width,i//width) for i in components[0]]
    corners=[min(points,key=lambda p:p[0]+p[1]),max(points,key=lambda p:p[0]-p[1]),
             max(points,key=lambda p:p[0]+p[1]),min(points,key=lambda p:p[0]-p[1])]
    normalized=[[round(x/width,6),round(y/height,6)] for x,y in corners]
    try: validate_corners(normalized)
    except ValueError: return []
    area=sum(corners[i][0]*corners[(i+1)%4][1]-corners[(i+1)%4][0]*corners[i][1] for i in range(4))/2
    if not .06<=area/(width*height)<=.65 or not .90<=len(points)/area<=1.08: return []
    if any(x<=1 or x>=width-2 or y<=1 or y>=height-2 for x,y in corners): return []
    # Mask extrema are interior sample pixels, not the original screen boundary.
    # Offset their center-to-center edges out by one sampling pixel so resize
    # antialiasing does not leave a magenta rim. Only auto-detected points change;
    # exact catalog coordinates and manually calibrated corners remain untouched.
    centers=[(x+.5,y+.5) for x,y in corners];edges=[]
    for i,(x,y) in enumerate(centers):
        nx,ny=centers[(i+1)%4];dx,dy=nx-x,ny-y;length=math.hypot(dx,dy)
        a,b=dy/length,-dx/length
        edges.append((a,b,a*x+b*y+1))
    expanded=[]
    for i in range(4):
        a,b,c=edges[i-1];d,e,f=edges[i];det=a*e-b*d
        if abs(det)<1e-6: return []
        x,y=(c*e-b*f)/det,(a*f-c*d)/det
        if max(abs(x-centers[i][0]),abs(y-centers[i][1]))>2.5: return []
        expanded.append([round(x/width,6),round(y/height,6)])
    try: return validate_corners(expanded)
    except ValueError: return []


def screen_replace(background, slide, corners):
    validate_corners(corners)
    bg = Image.open(io.BytesIO(background)).convert('RGBA')
    src = Image.open(io.BytesIO(slide)).convert('RGBA')
    targets = [(x*bg.width, y*bg.height) for x,y in corners]
    source = [(0,0),(src.width,0),(src.width,src.height),(0,src.height)]
    matrix = []
    for (x,y),(u,v) in zip(targets,source):
        matrix += [[x,y,1,0,0,0,-u*x,-u*y,u], [0,0,0,x,y,1,-v*x,-v*y,v]]
    for i in range(8):
        p = max(range(i,8), key=lambda k:abs(matrix[k][i]))
        matrix[i],matrix[p] = matrix[p],matrix[i]
        if abs(matrix[i][i]) < 1e-10: raise ValueError('屏幕四点无法构成有效透视')
        divisor = matrix[i][i]
        matrix[i] = [v/divisor for v in matrix[i]]
        for j in range(8):
            if j != i:
                factor = matrix[j][i]
                matrix[j] = [a-factor*b for a,b in zip(matrix[j],matrix[i])]
    warped = src.transform(bg.size, Image.Transform.PERSPECTIVE, [r[8] for r in matrix], Image.Resampling.BICUBIC)
    bg.alpha_composite(warped)
    out = io.BytesIO()
    bg.convert('RGB').save(out,'PNG')
    return out.getvalue()


def neutral_screen(background,corners):
    """Replace a confidently detected chroma placeholder for a calm saved preview."""
    placeholder=io.BytesIO()
    Image.new('RGB',(160,90),'#e7e5e4').save(placeholder,'PNG')
    return screen_replace(background,placeholder.getvalue(),corners)


def docx(title, text):
    paragraphs = ''.join('<w:p><w:r><w:t xml:space="preserve">'+escape(line)+'</w:t></w:r></w:p>' for line in (title+'\n\n'+text).splitlines())
    return document_package(paragraphs)


def companion_label(companions, kind):
    if companions.get('template')=='class_meeting':
        return '教案设计' if kind=='lesson_plan' else '逐字稿'
    return '教学设计' if kind=='lesson_plan' else '逐页讲稿'


def companion_docx(companions, kind, title):
    label=companion_label(companions,kind)
    text=companions[kind]
    return label,course_companion_docx(f'{title} {label}',text,kind=='lesson_plan')


def course_companion_docx(title, text, lesson):
    def paragraph(line, size=22, before=0, after=65, bold=False, center=False, keep_next=False):
        line=escape(re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]', '', line))
        alignment='<w:jc w:val="center"/>' if center else ''
        keep='<w:keepNext/>' if keep_next else ''
        emphasis='<w:b/>' if bold else ''
        return (
            f'<w:p><w:pPr>{keep}<w:spacing w:before="{before}" w:after="{after}" w:line="280" w:lineRule="auto"/>'
            f'{alignment}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="宋体"/>{emphasis}'
            f'<w:sz w:val="{size}"/></w:rPr><w:t xml:space="preserve">{line}</w:t></w:r></w:p>'
        )

    def board_box(lines):
        borders=''.join(f'<w:{edge} w:val="single" w:sz="8" w:color="797979"/>' for edge in ('top','left','bottom','right'))
        margins=''.join(f'<w:{edge} w:w="150" w:type="dxa"/>' for edge in ('top','left','bottom','right'))
        contents=''.join(paragraph(line,after=30) for line in lines)
        return (f'<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>{borders}</w:tblBorders>'
                f'<w:tblCellMar>{margins}</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="9026"/></w:tblGrid>'
                f'<w:tr><w:tc>{contents}</w:tc></w:tr></w:tbl>')

    blocks=[paragraph(title, size=36, after=260, bold=True, center=True, keep_next=True)]
    board=None
    for line in text.splitlines():
        line=line.rstrip()
        if not line.strip() or line.lstrip().startswith('```'): continue
        heading=re.fullmatch(r'(#{1,3})\s+(.+)',line)
        if board is not None and heading and len(heading[1])<=2:
            if board: blocks.append(board_box(board))
            board=None
        if board is not None:
            board.append(line)
        elif heading:
            main=len(heading[1])<=2
            blocks.append(paragraph(heading[2],size=26 if main else 23,before=155 if main else 80,bold=True,keep_next=True))
            if lesson and main and re.fullmatch(r'(?:7[.、．]\s*)?板书设计',heading[2].strip()):
                board=[]
        else:
            blocks.append(paragraph(re.sub(r'\*\*(.+?)\*\*',r'\1',line)))
    if board: blocks.append(board_box(board))
    section='<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1200" w:right="1440" w:bottom="1200" w:left="1440"/></w:sectPr>'
    return document_package(''.join(blocks),section)


def document_package(paragraphs, section='<w:sectPr/>'):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+paragraphs+section+'</w:body></w:document>')
    return out.getvalue()
