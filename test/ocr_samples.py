"""Deterministic offline scan fixtures. All text is synthetic."""

from io import BytesIO

from PIL import Image, ImageDraw, ImageFilter, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from engine.local_fonts import japanese_font


LANGUAGES = {
    'eng': 'Please check the delivery address before payment.',
    'tur': 'İstanbul için ödeme tarihi bugün açıklandı.',
    'deu': 'Die nächste Überweisung erfolgt im März.',
    'spa': 'El próximo envío llegará el miércoles.',
    'fra': 'La réunion débutera à neuf heures précises.',
    'jpn': '明日の会議は午前九時に始まります。',
    'por': 'A próxima reunião será na terça-feira.',
    'rus': 'Следующая встреча состоится в среду.',
    'ita': 'La prossima riunione sarà venerdì.',
    'nld': 'De volgende vergadering begint om negen uur.',
    'pol': 'Następne spotkanie odbędzie się w środę.',
}
BODY = [
    'Please review the enclosed report before Friday.',
    'The first delivery will arrive on the morning train.',
    'Contact the office if the date needs to change.',
    'Keep this document for your monthly records.',
]
CELLS = [
    ('Product', 'Units', 'Total'),
    ('Paper', '120', '240.00'),
    ('Pencils', '35', '105.50'),
    ('Folders', '18', '72.00'),
]


def scan_pdf(rows=BODY, *, tilt=0, blur=0, scale=1, ink='#142638', paper='white',
             table=False, faces=None, points=16):
    """Draw at a fixed page size, varying the source pixel density independently."""
    data = BytesIO()
    width, height = 480, 290
    image = Image.new('RGB', (width*3, height*3), paper)
    draw = ImageDraw.Draw(image)
    if table:
        columns = [90, 610, 938, 1320]
        for x in columns:
            draw.line((x, 155, x, 635), '#495967', width=4)
        for i in range(len(CELLS)+1):
            draw.line((columns[0], 155+120*i, columns[-1], 155+120*i), '#495967', width=4)
        font = ImageFont.truetype('arial.ttf', points*3)
        for i, cells in enumerate(CELLS):
            for x, text in zip(columns, cells):
                draw.text((x+34, 184+i*120), text, font=font, fill=ink)
    else:
        for i, line in enumerate(rows):
            path = faces[i] if faces else 'arial.ttf'
            font = ImageFont.truetype(str(path), points*3)
            draw.text((100, 160+i*round(points*4.25)), line, font=font, fill=ink)
    if scale != 1:
        image = image.resize((round(image.width*scale), round(image.height*scale)), Image.Resampling.LANCZOS)
    if blur:
        image = image.filter(ImageFilter.GaussianBlur(blur))
    if tilt:
        image = image.rotate(tilt, resample=Image.Resampling.BICUBIC, fillcolor=paper)
    pdf = Canvas(data, pagesize=(width, height), invariant=1)
    pdf.drawImage(ImageReader(image), 0, 0, width=width, height=height)
    pdf.showPage()
    pdf.save()
    return data.getvalue()


def samples():
    for lang, line in LANGUAGES.items():
        yield lang, [line], dict(faces=[japanese_font() if lang == 'jpn' else 'arial.ttf'])
    yield 'mixed', [LANGUAGES[k] for k in ('tur', 'eng', 'deu', 'rus')], {}
    yield 'paragraph', BODY, {}
    yield 'skew', BODY, dict(tilt=3.1)
    yield 'soft', BODY, dict(scale=.33, blur=.95)
    yield 'low-resolution', BODY, dict(scale=.24, blur=.48)
    yield 'faint', BODY, dict(ink='#acacac', paper='#cdcdcd', blur=.8)
    yield 'combined', BODY, dict(tilt=-2.2, scale=.32, blur=.85, ink='#727272', paper='#dedede')
    yield 'table', [s for row in CELLS for s in row], dict(table=True)
    yield 'styles', ['Invoice number', 'Delivery details', 'Printed copy', 'Original document'], dict(
        faces=['arialbd.ttf', 'times.ttf', 'timesi.ttf', 'arial.ttf'])
