"""End-to-end checks against rendered scans, separate from preprocessing tests."""

from contextlib import closing
from io import BytesIO
import unittest

import pypdfium2 as pdfium
from pypdf import PdfReader

from engine.ocr import _restore_accents, ocr_document
from engine.ocr_layout import layout_runs
from engine.worker import Document, Source
from test.ocr_samples import BODY, CELLS, LANGUAGES, scan_pdf


class OcrQualityTests(unittest.TestCase):
    def test_mixed_language_page_keeps_accents_and_script(self):
        rows = [LANGUAGES[lang] for lang in ('tur', 'eng', 'deu', 'rus')]
        recognized = ocr_document(scan_pdf(rows))
        self.assertEqual(PdfReader(BytesIO(recognized)).pages[0].extract_text().splitlines(), rows)

    def test_accent_recovery_cannot_rewrite_another_line_or_number(self):
        runs = [[('Mârz', (1, 3, 24, 12)), ('123', (35, 3, 62, 12))],
                [('Mârz', (1, 20, 24, 30)), ('123', (35, 20, 62, 30))]]
        _restore_accents(runs, [((0, 0, 65, 15), ['März', '128'])])
        self.assertEqual(runs[0][0][0], 'Mârz')
        _restore_accents(runs, [((0, 0, 65, 15), ['März', '123'])])
        self.assertEqual([row[0][0] for row in runs], ['März', 'Mârz'])
        self.assertTrue(all(row[1][0] == '123' for row in runs))

    def test_low_contrast_and_tilt_preserve_complete_editable_lines(self):
        for options in [dict(ink='#acacac', paper='#cdcdcd', blur=.8),
                        dict(tilt=-2.2, scale=.32, blur=.85, ink='#727272', paper='#dedede')]:
            with self.subTest(options=options):
                data = ocr_document(scan_pdf(**options), 'eng')
                with closing(Document(Source(data))) as doc:
                    page = doc.inspect(0)
                    self.assertEqual((page['width'], page['height']), (480, 290))
                    lines = [item for item in page['objects'] if item.get('ocr')]
                    self.assertEqual([item['text'] for item in lines], BODY)
                    self.assertLess(max(o['x'] for o in lines)-min(o['x'] for o in lines), 2)
                    self.assertTrue(all(13 < o['size'] < 20 for o in lines))
                    self.assertFalse(any(o.get('ocrCell') for o in lines))

    def test_blurred_order_retains_decimal_and_original_line_positions(self):
        rows = ['Our new order is ready for collection.', 'The second shipment arrives in June.',
                'Unit price 29.90 EUR including tax.']
        data = ocr_document(scan_pdf(rows, scale=.33, blur=1.25))
        with closing(Document(Source(data))) as doc:
            lines = [item for item in doc.inspect(0)['objects'] if item.get('ocr')]
            self.assertEqual([item['text'] for item in lines], rows)
            self.assertTrue(all(abs(item['x'] - 100/3) < 4 and 13 < item['size'] < 19 for item in lines))
            self.assertTrue(all(19 < b['y'] - a['y'] < 26 for a, b in zip(lines, lines[1:])))
            cleared = doc.compose([0], [dict(page=0, id=o['id'], deleted=True) for o in lines])
        with pdfium.PdfDocument(cleared) as pdf, closing(pdf[0]) as page, closing(page.render(scale=3)) as bmp:
            # On plain white paper no readable ghost of the scan should remain.
            with bmp.to_pil() as image:
                self.assertGreaterEqual(image.convert('L').getextrema()[0], 235)

    def test_faces_and_styles_survive_save_and_reopen(self):
        labels = ['Invoice number', 'Delivery details', 'Printed copy', 'Original document']
        data = ocr_document(scan_pdf(labels, faces=['arialbd.ttf', 'times.ttf', 'timesi.ttf', 'arial.ttf']), 'eng')
        with closing(Document(Source(data))) as doc:
            lines = [item for item in doc.inspect(0)['objects'] if item.get('ocr')]
            self.assertEqual([(o['font'], o['bold'], o['italic']) for o in lines], [
                ('Arial', True, False), ('Times New Roman', False, False),
                ('Times New Roman', False, True), ('Arial', False, False)])
            saved = doc.compose([0], [dict(lines[2], page=0, text='Edited copy')])
        with closing(Document(Source(saved))) as doc:
            changed = next(o for o in doc.inspect(0)['objects'] if o.get('text') == 'Edited copy')
            self.assertTrue(changed['ocr'])
            self.assertEqual(changed['originalFont'], lines[2]['originalFont'])

    def test_table_cells_keep_reading_order_and_rulings_after_edit(self):
        data = ocr_document(scan_pdf(table=True), 'eng')
        expected = [value for row in CELLS for value in row]
        with closing(Document(Source(data))) as doc:
            cells = [o for o in doc.inspect(0)['objects'] if o.get('ocrCell')]
            self.assertEqual([o['text'] for o in cells], expected)
            self.assertTrue(all(14 < o['size'] < 18 for o in cells))
            saved = doc.compose([0], [dict(cells[4], page=0, text='180')])
        expected[4] = '180'
        with closing(Document(Source(saved))) as doc:
            self.assertEqual([o['text'] for o in doc.inspect(0)['objects'] if o.get('ocrCell')], expected)
        with pdfium.PdfDocument(saved) as pdf, closing(pdf[0]) as page, closing(page.render(scale=3)) as bitmap:
            gray = bitmap.to_pil().convert('L')
            for x in (90, 610, 938, 1320):
                self.assertLess(max(gray.getpixel((x,y)) for y in range(159,631)), 175)

    def test_repeated_narrow_gutter_distinguishes_cells_from_normal_spaces(self):
        rows = [[('Office', (5, y, 65, y+20)), ('fee', (71, y, 98, y+20)),
                 (number, (116, y, 176, y+20))] for y, number in [(20, '12.99'), (50, '21.99')]]
        cells = list(layout_runs(rows))
        self.assertEqual([(' '.join(w for w, _ in run), cell) for run, cell in cells],
                         [('Office fee', True), ('12.99', True), ('Office fee', True), ('21.99', True)])
        self.assertEqual(list(layout_runs(rows[:1])), [(rows[0], False)])
