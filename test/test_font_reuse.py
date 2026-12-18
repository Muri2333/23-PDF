"""Round-trip checks for the font actually used to paint an edited line."""
from contextlib import closing
from hashlib import sha256
from io import BytesIO
import os
from pathlib import Path
import unittest

from PIL import ImageChops
from pypdf import PdfReader
import pypdfium2 as pdfium
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

from engine import objects


FOOTER = "Footer stays here"
EMBEDDED = "FontReuseTest-Verdana"


def fixture(font, title):
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=(400, 240))
    canvas.setFillColorRGB(0.8, 0.9, 1)
    canvas.rect(0, 0, 400, 240, stroke=0, fill=1)
    canvas.setFillColorRGB(0, 0.2, 0.4)
    canvas.setFont(font, 18)
    if title:
        canvas.drawString(30, 170, title)
    canvas.setFont("Times-Italic", 13)
    canvas.drawString(30, 40, FOOTER)
    canvas.save()
    return buffer.getvalue()


def replace_title(source, replacement):
    output = BytesIO()
    fonts = {}
    with pdfium.PdfDocument(source) as pdf:
        try:
            with closing(pdf[0]) as page:
                title, _ = objects.inspect_page(page)
                edit = (dict(title, text=replacement) if replacement is not None
                        else {"id": title["id"], "deleted": True})
                objects.apply_edits(pdf, page, [edit], {}, fonts)
            pdf.save(output, flags=pdfium.raw.FPDF_NO_INCREMENTAL)
        finally:
            objects.close_fonts(fonts)
    return output.getvalue()


def text_runs(data):
    # Inspect the font active at each text operation. Merely finding a font in
    # /Resources would also pass when no new text actually uses that font.
    runs = []

    def collect(text, cm, tm, font, size):
        if not text.strip():
            return
        descriptor = font["/FontDescriptor"] if "/FontDescriptor" in font else {}
        digest = None
        if "/FontFile2" in descriptor:
            digest = sha256(descriptor["/FontFile2"].get_data()).hexdigest()
        runs.append((text.strip(), font["/BaseFont"], size, digest))

    PdfReader(BytesIO(data)).pages[0].extract_text(visitor_text=collect)
    return runs


def pixels(data):
    with pdfium.PdfDocument(data) as pdf, closing(pdf[0]) as page:
        with closing(page.render(scale=2)) as bitmap:
            return bitmap.to_pil().convert("RGB")


class FontReuseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        font_file = Path(os.environ["SystemRoot"]) / "Fonts" / "verdana.ttf"
        pdfmetrics.registerFont(TTFont(EMBEDDED, str(font_file)))

    def check_replacement(self, source, new_text, expected_font):
        before, footer = text_runs(source)
        self.assertEqual(before[1], expected_font)
        result = replace_title(source, new_text)
        self.assertEqual(text_runs(result), [(new_text, *before[1:]), footer])
        difference = ImageChops.difference(pixels(source), pixels(result))
        self.assertIsNotNone(difference.crop((0, 0, 800, 240)).getbbox())
        self.assertIsNone(difference.crop((0, 240, 800, 480)).getbbox())
        return result

    def test_base14_replace_then_partially_delete_after_reopen(self):
        source = fixture("Helvetica-Bold", "Project report 2025")
        result = self.check_replacement(source, "Project report 2026", "/Helvetica-Bold")
        final = self.check_replacement(result, "Project 2026", "/Helvetica-Bold")
        self.assertEqual(pixels(final), pixels(fixture("Helvetica-Bold", "Project 2026")))

    def test_delete_whole_line_preserves_colored_background_and_footer(self):
        source = fixture("Helvetica-Bold", "Remove the whole line")
        result = replace_title(source, None)
        self.assertEqual(text_runs(result), [text_runs(source)[1]])
        self.assertEqual(pixels(result), pixels(fixture("Helvetica-Bold", None)))

    def test_reuse_exact_embedded_subset_with_unicode(self):
        source = fixture(EMBEDDED, "İzmir Zürich")
        heading = text_runs(source)[0]
        self.assertRegex(heading[1], r"^/[A-Z]{6}\+Verdana$")
        self.assertIsNotNone(heading[3])
        result = self.check_replacement(source, "Zürich İzmir", heading[1])
        self.assertEqual(pixels(result), pixels(fixture(EMBEDDED, "Zürich İzmir")))

    def test_unavailable_glyph_never_silently_substitutes_another_face(self):
        source = fixture(EMBEDDED, "İzmir Zürich")
        with self.assertRaises(ValueError):
            replace_title(source, "Zürich \u4e00")


if __name__ == "__main__":
    unittest.main()
