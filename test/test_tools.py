"""Exercise the page tools with generated PDFs and immutable snapshots."""
from base64 import b64decode
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import mkdtemp
import unittest
from unittest.mock import patch

from PIL import Image, ImageChops
from pypdf import PdfReader, PdfWriter
from pypdf.generic import RectangleObject
from reportlab.pdfgen.canvas import Canvas

from engine import compare, worker


ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / 'assets' / 'example.pdf'
MARGINS = dict(left=.1, top=.2, right=.3, bottom=.1)


def fixture(angle=0, protected=False):
    raw = BytesIO()
    pdf = Canvas(raw, pagesize=(400, 600))
    pdf.setAuthor('Private author')
    pdf.setFont('Helvetica', 16)
    pdf.drawString(164, 314, 'Title 001')
    pdf.setFillColorRGB(1, 0, 0)
    pdf.rect(160, 100, 80, 94, fill=1)
    pdf.showPage()
    pdf.setPageSize((450, 300))
    pdf.drawString(40, 100, 'Private second page')
    pdf.showPage()
    pdf.save()
    raw.seek(0)
    writer = PdfWriter(clone_from=raw)
    writer.pages[0].cropbox = RectangleObject((20, 40, 360, 560))
    writer.pages[0].rotate(angle)
    if protected:
        writer.encrypt(user_password='', owner_password='owner')
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def decode_image(url):
    header, encoded = url.split(',')
    if header != 'data:image/png;base64':
        raise AssertionError(header)
    with Image.open(BytesIO(b64decode(encoded))) as image:
        return image.convert('RGB')


class ToolTests(unittest.TestCase):
    def open(self, data):
        doc = worker.Document(worker.Source(data))
        self.addCleanup(doc.close)
        return doc

    def test_duplicate_bakes_edits_and_is_independently_editable(self):
        doc = self.open(fixture())
        title = doc.inspect(0)['objects'][0]
        change = dict(title, page=0, text='Title 002')
        self.assertEqual(doc.derive('duplicate', [1, 0], [change]), dict(start=2, count=2))
        self.assertEqual(doc.inspect(2)['objects'], doc.inspect(1)['objects'])
        copy = doc.inspect(3)['objects'][0]
        self.assertEqual(copy['text'], 'Title 002')
        self.assertEqual(doc.inspect(0)['objects'][0]['text'], 'Title 001')
        data = doc.compose([3, 0], [dict(copy, page=3, text='Title 003'), change])
        reader = PdfReader(BytesIO(data))
        self.assertEqual([p.extract_text().strip() for p in reader.pages], ['Title 003', 'Title 002'])
        self.assertEqual([p.images.keys() for p in reader.pages], [[], []])

    def test_rotation_and_matching_blank_page_leave_original_geometry_intact(self):
        doc = self.open(fixture())
        for degrees in (90, 180, 270):
            with self.subTest(degrees=degrees):
                page = doc.derive('rotate', [0], [], angle=degrees)['start']
                expected = (340, 520) if degrees == 180 else (520, 340)
                blank = doc.derive('blank', [page, 0], [])
                self.assertEqual(blank, dict(start=page + 1, count=1))
                data = doc.compose([page, page + 1, 0], [])
                doc.validate(data, [page, page + 1, 0], [])
                reader = PdfReader(BytesIO(data))
                self.assertEqual([p.rotation for p in reader.pages], [degrees, 0, 0])
                self.assertIn('Title 001', reader.pages[0].extract_text())
                self.assertFalse(reader.pages[1].extract_text())
                self.assertFalse(reader.pages[0].images.keys())
                for index in (page, page + 1):
                    info = doc.inspect(index)
                    self.assertEqual((info['width'], info['height']), expected)
                self.assertIsNone(doc.inspect(page + 1)['readOnly'])
        restored = doc.derive('rotate', [page], [], angle=90)['start']
        self.assertEqual(doc.inspect(restored)['objects'], doc.inspect(0)['objects'])

    def test_visual_crop_matches_all_rotations_and_preserves_editor_coordinates(self):
        for degrees in (0, 90, 180, 270):
            with self.subTest(degrees=degrees):
                doc = self.open(fixture(degrees))
                page = doc.derive('crop', [0], [], crop=MARGINS)['start']
                before = decode_image(doc.render(0, 1, []))
                after = decode_image(doc.render(page, 1, []))
                expected = before.crop((before.width * .1, before.height * .2,
                                        before.width * .7, before.height * .9))
                self.assertEqual(expected.size, after.size)
                self.assertIsNone(ImageChops.difference(expected, after).getbbox())
                if degrees:
                    continue
                old = doc.inspect(0)['objects'][0]
                title = doc.inspect(page)['objects'][0]
                self.assertEqual(title['x'], old['x'] - 34)
                self.assertAlmostEqual(title['y'], old['y'] - 104)
                data = doc.compose([page], [dict(title, page=page, text='Title 002')])
                reopened = self.open(data).inspect(0)['objects'][0]
                self.assertEqual(reopened['text'], 'Title 002')
                for key in ('x', 'y', 'originalFont'):
                    self.assertEqual(reopened[key], title[key])

    def test_failed_derivations_do_not_change_the_document(self):
        source = fixture()
        doc = self.open(source)
        for kind, opts in (
                ('bad', {}), ('rotate', dict(angle=45)), ('rotate', dict(angle=True)),
                ('crop', dict(crop=None)), ('crop', dict(crop=dict(MARGINS, top=-1))),
                ('crop', dict(crop=dict(MARGINS, bottom=.8))),
                ('crop', dict(crop=dict(MARGINS, left=float('nan')))),
                ('ocr', dict(language='../other'))):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                doc.derive(kind, [0], [], **opts)
        for pages in ([], [0, 0], [False], [2]):
            with self.assertRaises(ValueError):
                doc.derive('blank', pages, [])
        with patch.object(worker, 'MAX_PDF', doc.total_size):
            with self.assertRaisesRegex(ValueError, 'combined'):
                doc.derive('blank', [0], [])
        self.assertEqual(doc.count, 2)
        self.assertEqual(doc.compose([0, 1], []), source)
        with self.assertRaisesRegex(ValueError, 'Protected'):
            self.open(fixture(protected=True)).derive('rotate', [0], [], angle=90)

    def test_comparison_includes_live_edits_and_marks_differences(self):
        data = fixture()
        doc = self.open(data)
        with patch.object(worker, 'read_limited', return_value=data):
            self.assertEqual(doc.compare_open(SAMPLE), dict(count=2))
        same = doc.compare_page(0, 0, [])
        self.assertFalse(same['changed'])
        self.assertEqual(same['percent'], 0)
        self.assertEqual(same['left'], same['diff'])
        self.assertNotIn('pixels', same)
        change = dict(doc.inspect(0)['objects'][0], page=0, text='Title 002')
        result = doc.compare_page(0, 0, [change])
        self.assertTrue(result['changed'])
        self.assertGreater(result['percent'], 0)
        self.assertLess(result['percent'], 1)
        self.assertEqual(result['right'], same['right'])
        left, right, diff = (decode_image(result[k]) for k in ('left', 'right', 'diff'))
        changed = ImageChops.difference(left, right).getbbox()
        marked = ImageChops.difference(right, diff).getbbox()
        self.assertTrue(changed and marked)
        self.assertLess(marked[0], changed[0])
        self.assertGreater(marked[2], changed[2])
        self.assertIsNone(ImageChops.difference(right, diff).crop(changed).getbbox())
        pixels = decode_image(result['pixels'])
        mask = compare.difference(left, right, right.size)
        colored = ImageChops.difference(right, pixels).convert('L').point(lambda x: 255 if x else 0)
        self.assertIsNone(ImageChops.difference(colored, mask).getbbox())
        self.assertEqual(doc.compare_page(0, 0, [change], True),
                         dict(changed=True, percent=result['percent']))
        self.assertTrue(doc.compare_page(0, 1, [], True)['changed'])
        for first, second, missing in ((None, 1, 'left'), (0, None, 'right')):
            result = doc.compare_page(first, second, [])
            self.assertEqual(result['percent'], 100)
            self.assertIsNone(result[missing])
            self.assertTrue(result['diff'])
            self.assertNotIn('pixels', result)
        for pair in ((-1, 0), (0, 2), (None, None)):
            with self.assertRaises(ValueError):
                doc.compare_page(*pair, [])
        doc.compare_close()
        with self.assertRaisesRegex(ValueError, 'compare first'):
            doc.compare_page(0, 0, [])
        self.assertEqual(doc.compose([0, 1], []), data)

    def test_comparison_outlines_keep_text_and_separate_far_apart_changes(self):
        mask = Image.new('L', (320, 180))
        for region in ((15, 18, 32, 38), (208, 20, 218, 36), (15, 140, 32, 154)):
            mask.paste(255, region)
        for paper, ink in [('white', 'black'), ('black', 'white')]:
            with self.subTest(paper=paper):
                image = Image.new('RGB', mask.size, paper)
                image.paste(ink, (4, 26, 46, 28))
                frame = compare.outline_changes(image, mask)
                painted = ImageChops.difference(image, frame)
                self.assertIsNotNone(painted.crop((0, 0, 60, 60)).getbbox())
                self.assertIsNotNone(painted.crop((190, 0, 240, 60)).getbbox())
                self.assertIsNotNone(painted.crop((0, 120, 60, 180)).getbbox())
                self.assertIsNone(painted.crop((4, 26, 46, 28)).getbbox())
                self.assertIsNone(painted.crop((60, 0, 190, 180)).getbbox())
                self.assertIsNone(painted.crop((0, 60, 320, 120)).getbbox())

        # Check both dark artwork and the surrounding white paper on one page.
        mixed = Image.new('RGB', mask.size, 'white')
        mixed.paste('black', (170, 0, 255, 70))
        mixed.paste('white', (192, 26, 233, 28))
        painted = ImageChops.difference(mixed, compare.outline_changes(mixed, mask))
        self.assertIsNotNone(painted.crop((190, 0, 240, 60)).getbbox())
        self.assertIsNone(painted.crop((192, 26, 233, 28)).getbbox())

    def test_comparison_keeps_the_sample_heading_readable(self):
        doc = self.open(SAMPLE.read_bytes())
        doc.compare_open(SAMPLE)
        title = next(obj for obj in doc.inspect(0)['objects'] if obj.get('text') == 'Above the lake')
        result = doc.compare_page(0, 0, [dict(title, page=0, text='By the lake')])
        left, right, preview = (decode_image(result[key]) for key in ('left', 'right', 'diff'))
        changed = compare.difference(left, right, right.size).getbbox()
        painted = ImageChops.difference(right, preview)
        self.assertIsNotNone(changed)
        self.assertIsNotNone(painted.getbbox())
        self.assertIsNone(painted.crop(changed).getbbox())

    def test_view_only_documents_allow_visual_comparison(self):
        data = fixture(protected=True)
        doc = self.open(data)
        with patch.object(worker, 'read_limited', return_value=data):
            doc.compare_open(SAMPLE)
        self.assertFalse(doc.compare_page(0, 0, [], True)['changed'])
        with self.assertRaisesRegex(ValueError, 'Protected'):
            doc.compare_page(0, 0, [dict(page=0, id='t0', deleted=True)])

    def test_worker_tool_protocol_and_separate_export(self):
        temp = ROOT / 'tmp'
        temp.mkdir(exist_ok=True)
        folder = Path(mkdtemp(prefix='tool-check-', dir=temp))
        source, output = folder / 'source.pdf', folder / 'selection.pdf'
        data = fixture()
        source.write_bytes(data)
        requests = [
            dict(op='open', path=str(source)),
            dict(op='derive', kind='duplicate', order=[0], edits=[]),
            dict(op='derive', kind='rotate', angle=90, order=[2], edits=[]),
            dict(op='derive', kind='crop', crop=MARGINS, order=[3], edits=[]),
            dict(op='derive', kind='blank', order=[4], edits=[]),
            dict(op='compareOpen', path=str(source)),
            dict(op='comparePage', page=2, otherPage=0, edits=[], summary=True),
            dict(op='comparePage', page=4, otherPage=0, edits=[], summary=True),
            dict(op='compareClose'),
            dict(op='export', path=str(output), order=[5, 4, 2], edits=[]),
            dict(op='export', path=str(source), order=[0], edits=[]),
        ]
        exe = os.getenv('PDF_WORKER_EXE')
        cmd = [exe] if exe else [sys.executable, '-B', '-u', 'engine/worker.py']
        lines = ''.join(json.dumps(dict(row, id=i)) + '\n' for i, row in enumerate(requests))
        process = subprocess.run(cmd, cwd=ROOT, text=True, encoding='utf-8', input=lines,
                                 capture_output=True, timeout=60, check=True)
        replies = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual(len(replies), len(requests))
        for i, reply in enumerate(replies[:-1]):
            self.assertEqual(reply['id'], i)
            self.assertTrue(reply['ok'], reply.get('error'))
        self.assertFalse(replies[6]['result']['changed'])
        self.assertTrue(replies[7]['result']['changed'])
        self.assertFalse(replies[-1]['ok'])
        self.assertIn('source PDF unchanged', replies[-1]['error'])
        self.assertEqual(source.read_bytes(), data)
        selected = PdfReader(output)
        self.assertEqual(len(selected.pages), 3)
        self.assertEqual([p.rotation for p in selected.pages], [0, 90, 0])
        self.assertEqual([p.extract_text().strip() for p in selected.pages], ['', 'Title 001', 'Title 001'])
        self.assertNotIn(b'Private author', output.read_bytes())
