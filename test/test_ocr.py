"""Synthetic scans exercise local recognition, editing and packaged handoff."""

from base64 import b64decode, b64encode
from contextlib import closing
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfReader, PdfWriter
import pypdfium2 as pdfium
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from engine.ocr import ocr_document
from engine.local_fonts import japanese_font
from engine.worker import Document, Source

ROOT = Path(__file__).resolve().parents[1]


def fixture(*pages, font_path='arial.ttf'):
    data = BytesIO()
    canvas = Canvas(data, pagesize=(400, 285))
    for phrase in pages:
        if phrase is None:
            canvas.drawString(100, 130, 'Digital text')
        else:
            with Image.new('RGB', (1200, 855), 'white') as image:
                draw = ImageDraw.Draw(image)
                if phrase:
                    rows = phrase if isinstance(phrase, list) else [(phrase, font_path)]
                    for i, (line, face) in enumerate(rows):
                        font = ImageFont.truetype(str(face), 72)
                        draw.text((170, 230 + 150 * i), line, font=font, fill='#183752')
                    draw.rectangle((240, 550, 500, 650), fill='#115533')
                canvas.drawImage(ImageReader(image), 0, 0, width=400, height=285)
        canvas.showPage()
    canvas.save()
    return data.getvalue()


class OcrTests(unittest.TestCase):
    def test_default_ocr_detects_each_page_and_mixed_scripts(self):
        latin = [('Lake Zurich 2026', 'arial.ttf'), ('İstanbul Türkiye', 'arial.ttf')]
        mixed = [('Invoice 12345', 'arial.ttf'), ('日本語の文書', japanese_font())]
        data = ocr_document(fixture('İstanbul Türkiye', None, 'Grüße aus Zürich', 'Привет Москва', latin, mixed))
        pages = [page.extract_text().strip() for page in PdfReader(BytesIO(data)).pages]
        self.assertEqual(pages[:4], ['İstanbul Türkiye', 'Digital text', 'Grüße aus Zürich', 'Привет Москва'])
        self.assertEqual(pages[4].splitlines(), [line for line, _ in latin])
        self.assertEqual(pages[5].splitlines(), [line for line, _ in mixed])

    def test_local_languages_produce_editable_text_and_preserve_digital_pages(self):
        for language, phrase in [('eng', 'Lake Zurich 2026'), ('deu', 'Grüße aus Zürich'),
                                 ('tur', 'İstanbul Türkiye'), ('eng+tur+deu', 'Invoice 12345')]:
            with self.subTest(language=language):
                data = ocr_document(fixture(phrase, None), language)
                with closing(Document(Source(data))) as doc:
                    page = doc.inspect(0)
                    self.assertFalse(page['readOnly'])
                    text = next(o for o in page['objects'] if o['type'] == 'text')
                    self.assertEqual(text['text'], phrase)
                    self.assertEqual(text['color'], '#183752')
                    self.assertAlmostEqual(text['size'], 24, delta=1.5)
                    self.assertAlmostEqual(text['x'], 57, delta=3)
                    change = dict(text, page=0, text='Budget 2027')
                    updated = doc.compose([0, 1], [change])
                self.assertEqual([p.extract_text().strip() for p in PdfReader(BytesIO(updated)).pages],
                                 ['Budget 2027', 'Digital text'])

    def test_delete_does_not_reveal_old_ink_or_erase_separate_graphics(self):
        with closing(Document(Source(fixture('Lake Zurich 2026')))) as doc:
            self.assertEqual(doc.derive('ocr', [0], []), {'start': 1, 'count': 1})
            original = doc.inspect(0)['objects']
            self.assertEqual([o['type'] for o in original], ['image'])
            text = next(o for o in doc.inspect(1)['objects'] if o['type'] == 'text')
            cleared = doc.compose([1], [dict(page=1, id=text['id'], deleted=True)])
        with pdfium.PdfDocument(cleared) as pdf, closing(pdf[0]) as page:
            with closing(page.render(scale=3, rev_byteorder=True)) as bitmap, bitmap.to_pil() as image:
                self.assertGreater(image.crop((100, 150, 880, 430)).convert('L').getextrema()[0], 235)
                self.assertLess(image.getpixel((300, 610))[0], 30)
                self.assertGreater(image.getpixel((300, 610))[1], 75)

    def test_reject_invalid_language_blank_digital_and_protected(self):
        with self.assertRaisesRegex(ValueError, 'language'):
            ocr_document(fixture(None), '../eng')
        for page in ('', None):
            with self.subTest(page=page), self.assertRaisesRegex(ValueError, 'No readable'):
                ocr_document(fixture(page))
        writer = PdfWriter()
        writer.add_blank_page(300, 400)
        writer.encrypt(user_password='', owner_password='owner')
        data = BytesIO()
        writer.write(data)
        with self.assertRaisesRegex(ValueError, 'protected'):
            ocr_document(data.getvalue(), 'eng')

    def test_worker_scan_to_edited_pdf(self):
        exe = os.getenv('PDF_WORKER_EXE')
        cmd = [exe] if exe else [sys.executable, '-u', 'engine/worker.py']
        proc = subprocess.Popen(cmd, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                text=True, encoding='utf-8')

        def request(seq, op, **payload):
            proc.stdin.write(json.dumps(dict(id=seq, op=op, **payload)) + '\n')
            proc.stdin.flush()
            response = json.loads(proc.stdout.readline())
            self.assertTrue(response['ok'], response)
            return response['result']

        with proc:
            try:
                cases = {
                    'eng': ('Lake Zurich 2026', 'Lake Zurich 2027'),
                    'tur': ('İstanbul Türkiye', 'İzmir Türkiye'),
                    'deu': ('Grüße aus Zürich', 'Grüße aus München'),
                    'spa': ('Buenos días', 'Mañana'),
                    'fra': ('Bonjour Paris', 'Bonne journée'),
                    'por': ('Bom dia Lisboa', 'São Paulo'),
                    'ita': ('Buongiorno Roma', 'Città di Roma'),
                    'rus': ('Привет Москва', 'Новый год'),
                    'pol': ('Dzień dobry', 'Łódź'),
                    'nld': ('Goedemorgen', 'Goedemiddag'),
                    'jpn': ('日本語の文書', '東京都港区'),
                    'eng+tur+deu': ('Invoice 12345', 'Invoice 54321'),
                }
                for language, (original, replacement) in cases.items():
                    with self.subTest(language=language):
                        font = japanese_font() if language == 'jpn' else 'arial.ttf'
                        scan = fixture(original, font_path=font)
                        request(1, 'openBytes', data=b64encode(scan).decode('ascii'))
                        options = {} if language == 'eng' else {'language': 'auto'}
                        result = request(2, 'derive', kind='ocr', order=[0], edits=[], **options)
                        self.assertEqual(result, {'start': 1, 'count': 1})
                        page = request(3, 'inspect', page=1)
                        self.assertFalse(page['readOnly'])
                        item = next(o for o in page['objects'] if o['type'] == 'text')
                        self.assertEqual(item['text'], original)
                        if language == 'jpn':
                            self.assertEqual(item['font'], 'BIZ UDGothic')
                        changed = dict(item, text=replacement, page=1)
                        pdf = b64decode(request(4, 'extract', order=[1], edits=[changed]))
                        self.assertEqual(PdfReader(BytesIO(pdf)).pages[0].extract_text().strip(), replacement)
            finally:
                proc.stdin.close()
                proc.wait(timeout=30)
        self.assertEqual(proc.returncode, 0)


if __name__ == '__main__':
    unittest.main()
