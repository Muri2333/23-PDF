"""Check page assembly, stable object edits and real worker handoff without customer files."""

from base64 import b64decode, b64encode
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

from PIL import Image
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen.canvas import Canvas

from engine import worker


ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / 'assets' / 'example.pdf'


def fixture():
    output = BytesIO()
    pdf = Canvas(output, pageCompression=False)
    pdf.setAuthor('Private author')
    for i in range(3):
        pdf.setPageSize((300 + i * 10, 380))
        pdf.drawString(20, 310, f'Test page {i}')
        pdf.bookmarkPage(f'id{i}')
        pdf.addOutlineEntry(f'Chapter {i}', f'id{i}')
        if i == 0:
            pdf.linkRect('Next', 'id1', (10, 200, 150, 230))
            pdf.linkRect('Last', 'id2', (10, 150, 150, 180))
            pdf.linkURL('https://example.org/', (10, 100, 150, 130))
        pdf.showPage()
    pdf.save()
    return output.getvalue()


def encrypted():
    output = BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(200, 300)
    writer.encrypt(user_password='', owner_password='owner')
    writer.write(output)
    return output.getvalue()


class PageTests(unittest.TestCase):
    def open(self, data):
        doc = worker.Document(worker.Source(data))
        self.addCleanup(doc.close)
        return doc

    def test_merge_keeps_indices_edits_and_original_snapshots(self):
        original = fixture()
        doc = self.open(original)
        item = doc.inspect(0)['objects'][0]
        self.assertEqual(doc.append(SAMPLE), {'start': 3, 'count': 2})
        self.assertEqual(doc.append(SAMPLE), {'start': 5, 'count': 2})
        self.assertEqual(doc.inspect(0)['objects'][0], item)
        added = next(obj for obj in doc.inspect(5)['objects'] if obj.get('text') == 'Above the lake')
        edits = [dict(item, page=0, text='Edited title'), dict(added, page=5, text='Lake view')]
        order = [5, 0, 4, 2, 3]
        data = doc.compose(order, edits)
        doc.validate(data, order, edits)
        reader = PdfReader(BytesIO(data))
        self.assertEqual(reader.metadata.author, 'Private author')
        self.assertEqual(len(reader.pages), 5)
        labels = ['Lake view', 'Edited title', 'Along the shore', 'Test page 2', 'Above the lake']
        for page, label in zip(reader.pages, labels):
            self.assertIn(label, page.extract_text())
        self.assertEqual(doc.compose([0, 1, 2], []), original)
        self.assertEqual(doc.inspect(0)['objects'][0], item)
        self.assertIn(added, doc.inspect(5)['objects'])

    def test_extract_filters_other_pages_and_maps_links_across_interleaving(self):
        doc = self.open(fixture())
        doc.append(SAMPLE)
        ignored = {'page': 1, 'id': 'invalid-change-on-omitted-page'}
        data = b64decode(doc.extract([2, 4, 0], [ignored]))
        self.assertNotIn(b'Private author', data)
        self.assertNotIn(b'Test page 1', data)
        self.assertNotIn(b'Chapter 1', data)
        reader = PdfReader(BytesIO(data))
        self.assertEqual(len(reader.pages), 3)
        self.assertEqual([(d.title, reader.get_destination_page_number(d)) for d in reader.outline],
                         [('Chapter 0', 2), ('Chapter 2', 0)])
        internal, external = [ref.get_object() for ref in reader.pages[2]['/Annots']]
        self.assertEqual(internal['/Dest'][0], reader.pages[0].indirect_reference)
        self.assertEqual(external['/A']['/URI'], 'https://example.org/')
        copy = self.open(data)
        self.assertIsNone(copy.base.read_only)
        self.assertEqual(copy.inspect(2)['objects'][0]['text'], 'Test page 0')

    def test_image_and_text_on_imported_pages_remain_editable(self):
        doc = self.open(worker.create_blank())
        with patch.object(worker, 'read_limited', return_value=fixture()):
            doc.append(SAMPLE)
        image = BytesIO()
        Image.new('RGB', (20, 10), '#dd0010').save(image, format='PNG')
        with patch.object(worker, 'read_limited', return_value=image.getvalue()):
            asset_id = doc.base.image('memory.png')['assetId']
        picture = dict(page=3, id='new-image', type='image', assetId=asset_id, x=50, y=80, w=80, h=40)
        self.assertNotEqual(doc.render(3, 1, []), doc.render(3, 1, [picture]))
        child = self.open(b64decode(doc.extract([3], [picture])))
        objects = child.inspect(0)['objects']
        self.assertEqual([obj['type'] for obj in objects], ['text', 'image'])
        edits = [dict(objects[0], text='Child copy', page=0)]
        self.assertIn('Child copy', PdfReader(BytesIO(child.compose([0], edits))).pages[0].extract_text())
        self.assertEqual(doc.inspect(3)['objects'][0]['text'], 'Test page 2')

    def test_rejected_changes_never_mutate_the_current_document(self):
        doc = self.open(fixture())
        for order in ([], [0, 0], [0, 3], [-1], [False], ['1'], [1.2], None, {}):
            with self.subTest(order=order), self.assertRaises(ValueError):
                doc.extract(order, [])
        for data in (b'not a PDF', encrypted()):
            with patch.object(worker, 'read_limited', return_value=data):
                with self.assertRaises((ValueError, worker.pdfium.PdfiumError)):
                    doc.append(SAMPLE)
        with patch.object(worker, 'file_stamp', side_effect=['old', 'new']):
            with self.assertRaisesRegex(ValueError, 'changed'):
                doc.append(SAMPLE)
        with patch.object(worker, 'MAX_PDF', SAMPLE.stat().st_size):
            with self.assertRaisesRegex(ValueError, 'combined'):
                doc.append(SAMPLE)
        self.assertEqual(doc.append(SAMPLE), {'start': 3, 'count': 2})
        self.assertEqual(doc.inspect(2)['objects'][0]['text'], 'Test page 2')
        restricted = self.open(encrypted())
        with self.assertRaisesRegex(ValueError, 'Protected'):
            restricted.append(SAMPLE)
        with self.assertRaisesRegex(ValueError, 'Protected'):
            restricted.extract([0], [])

    def test_worker_protocol_opens_independent_selection(self):
        def requests(*operations):
            exe = os.getenv('PDF_WORKER_EXE')
            cmd = [exe] if exe else [sys.executable, '-u', 'engine/worker.py']
            lines = ''.join(json.dumps(dict(op, id=i)) + '\n' for i, op in enumerate(operations))
            process = subprocess.run(cmd, cwd=ROOT, text=True, encoding='utf-8', input=lines,
                                     capture_output=True, timeout=45, check=True)
            responses = [json.loads(line) for line in process.stdout.splitlines()]
            self.assertEqual(len(responses), len(operations))
            for i, reply in enumerate(responses):
                self.assertEqual(reply['id'], i)
                self.assertTrue(reply['ok'], reply.get('error'))
            return [reply['result'] for reply in responses]

        original, appended, selected = requests(
            dict(op='openBytes', data=b64encode(fixture()).decode('ascii')),
            dict(op='append', path=str(SAMPLE)),
            dict(op='extract', order=[3, 0], edits=[]))
        self.assertEqual(original['count'], 3)
        self.assertEqual(appended, {'start': 3, 'count': 2})
        child, page = requests(dict(op='openBytes', data=selected), dict(op='inspect', page=1))
        self.assertEqual(child['count'], 2)
        self.assertIsNone(child['readOnly'])
        self.assertEqual(page['objects'][0]['text'], 'Test page 0')


if __name__ == '__main__':
    unittest.main()
