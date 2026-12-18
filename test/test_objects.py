"""Exercise real serialized PDFs with PDFium and independent pypdf extraction."""

import unittest
from contextlib import closing
from io import BytesIO

import pypdfium2 as pdfium
from PIL import Image, ImageChops
from pypdf import PdfReader
from reportlab.pdfgen.canvas import Canvas

from engine import objects


def make_pdf(draw):
    output = BytesIO()
    canvas = Canvas(output, pagesize=(400, 500))
    draw(canvas)
    canvas.save()
    return output.getvalue()


def inspect(data, number=0):
    with pdfium.PdfDocument(data) as pdf, closing(pdf[number]) as page:
        return objects.inspect_page(page)


def render(data):
    with pdfium.PdfDocument(data) as pdf, closing(pdf[0]) as page, closing(page.render()) as bitmap:
        return bitmap.to_pil().copy()


def edited(data, edits, images=None):
    output = BytesIO()
    fonts = {}
    with pdfium.PdfDocument(data) as pdf:
        try:
            for number, changes in enumerate(edits):
                with closing(pdf[number]) as page:
                    objects.apply_edits(pdf, page, changes, images or {}, fonts)
            pdf.save(output)
        finally:
            objects.close_fonts(fonts)
    return output.getvalue()


class PageObjectsTest(unittest.TestCase):
    def test_group_replace_multiline_and_delete_on_color(self):
        def draw(c):
            c.setFillColorRGB(0.2, 0.4, 0.6)
            c.rect(0, 0, 400, 500, fill=1, stroke=0)
            c.setFillColorRGB(1, 1, 1)
            c.drawString(20, 450, "Hello")
            c.drawString(50, 450, "world")
            c.drawString(280, 450, "Price")
            c.drawString(20, 300, "Remove me")

        source = make_pdf(draw)
        title, price, remove = inspect(source)
        self.assertEqual(title["text"], "Hello world")
        self.assertEqual(title["color"], "#ffffff")
        self.assertEqual(price["text"], "Price")
        result = edited(source, [[
            dict(title, text="İstanbul ığüşöç\nGrüße aus Zürich", useOriginal=False, font="Arial"),
            {"id": remove["id"], "deleted": True},
        ]])

        extracted = PdfReader(BytesIO(result)).pages[0].extract_text()
        self.assertIn("İstanbul ığüşöç", extracted)
        self.assertIn("Grüße aus Zürich", extracted)
        self.assertIn("Price", extracted)
        self.assertNotIn("Hello", extracted)
        self.assertNotIn("world", extracted)
        self.assertNotIn("Remove me", extracted)
        line1, line2, new_price = inspect(result)
        self.assertAlmostEqual(line1["y"], title["y"], places=3)
        self.assertAlmostEqual(line2["y"] - line1["y"], title["lineHeight"], places=3)
        self.assertEqual(new_price["x"], price["x"])
        before, after = render(source), render(result)
        self.assertIsNone(ImageChops.difference(before, after).crop((240, 0, 400, 500)).getbbox())
        self.assertEqual(after.crop((10, 180, 200, 220)).getcolors(), [(7600, (51, 102, 153))])

    def test_scaled_type_move_and_recolor_keep_original_font(self):
        def draw(c):
            c.setFont("Times-BoldItalic", 11)
            c.scale(1.5, 1.5)
            c.drawString(60, 140, "Original")

        source = make_pdf(draw)
        old, = inspect(source)
        self.assertEqual(old["font"], "Times New Roman")
        self.assertTrue(old["bold"] and old["italic"])
        self.assertAlmostEqual(old["size"], 16.5)
        self.assertAlmostEqual(old["x"], 90)
        self.assertAlmostEqual(old["y"] + old["baseline"], 290)
        result = edited(source, [[dict(old, x=25, y=35, color="#ff0000")]])
        moved, = inspect(result)
        self.assertEqual(moved["originalFont"], old["originalFont"])
        self.assertEqual(moved["color"], "#ff0000")
        self.assertAlmostEqual(moved["x"], 25)
        self.assertAlmostEqual(moved["y"], 35, places=3)

    def test_insert_reopen_and_reedit_multiple_pages(self):
        def draw(c):
            c.showPage()
            c.showPage()

        source = make_pdf(draw)
        new = dict(id="new-1", type="text", x=40, y=120, size=16,
                   font="Calibri", bold=True, italic=True, color="#123456")
        result = edited(source, [[dict(new, text="Türkçe örnek")], [dict(new, text="Fußball")]])
        first, = inspect(result, 0)
        self.assertEqual(first["font"], "Calibri")
        self.assertTrue(first["bold"] and first["italic"])
        self.assertEqual(first["color"], "#123456")
        final = edited(result, [[dict(first, text="Yeni açıklama")]])
        reader = PdfReader(BytesIO(final))
        self.assertEqual(reader.pages[0].extract_text().strip(), "Yeni açıklama")
        self.assertEqual(reader.pages[1].extract_text().strip(), "Fußball")

    def test_all_font_styles_retain_unicode_and_spacing(self):
        source = make_pdf(lambda c: c.showPage())
        text = "İğüşçöı Grüße 23-PDF € 1\xa0000"
        edits = []
        for family in ("Arial", "Times New Roman", "Courier New", "Calibri", "Segoe UI", "Georgia"):
            for bold in (False, True):
                for italic in (False, True):
                    edits.append(dict(id=f"new-{len(edits)}", type="text", font=family,
                                      bold=bold, italic=italic, text=text, color="#112233",
                                      x=20, y=4 + len(edits) * 20, size=12))
        result = edited(source, [edits])
        extracted = PdfReader(BytesIO(result)).pages[0].extract_text()
        self.assertEqual(extracted.count(text), len(edits))
        for edit, item in zip(edits, inspect(result), strict=True):
            for key in ("text", "font", "bold", "italic", "size", "color"):
                self.assertEqual(item[key], edit[key])

    def test_image_add_move_resize_replace_and_remove(self):
        source = make_pdf(lambda c: c.showPage())
        buf = BytesIO()
        pic = Image.new("RGBA", (10, 10), (200, 20, 50, 255))
        pic.paste((0, 0, 0, 0), (5, 0, 10, 10))
        pic.save(buf, "PNG")
        new = dict(id="new-picture", type="image", assetId="asset1", x=10, y=20, w=50, h=50)
        inserted = edited(source, [[new]], {"asset1": buf.getvalue()})
        self.assertEqual(render(inserted).getpixel((20, 30)), (200, 20, 50))
        self.assertEqual(render(inserted).getpixel((55, 30)), (255, 255, 255))
        old, = inspect(inserted)
        moved = edited(inserted, [[dict(old, x=120, y=180, w=200, h=90)]])
        current, = inspect(moved)
        self.assertEqual(current, dict(old, x=120, y=180, w=200, h=90))
        self.assertEqual(render(moved).getpixel((20, 30)), (255, 255, 255))
        self.assertEqual(render(moved).getpixel((150, 200)), (200, 20, 50))
        jpeg = BytesIO()
        Image.new("RGB", (12, 8), "blue").save(jpeg, "JPEG")
        replaced = edited(moved, [[dict(current, assetId="replacement")]], {"replacement": jpeg.getvalue()})
        self.assertGreater(render(replaced).getpixel((150, 200))[2], 245)
        removed = edited(replaced, [[dict(id=current["id"], deleted=True)]])
        self.assertEqual(inspect(removed), [])
        self.assertIsNone(ImageChops.difference(render(source), render(removed)).getbbox())

    def test_invalid_edit_fails_instead_of_losing_content(self):
        source = make_pdf(lambda c: c.drawString(20, 460, "Before"))
        original, = inspect(source)
        for batch in ([dict(original, text="\U0001f600")], [dict(original, x=float("nan"))],
                      [dict(original, id="t999")], [original, original],
                      [dict(original, font="../untrusted", text="After")]):
            with self.subTest(batch=batch), self.assertRaises(ValueError):
                edited(source, [batch])
        self.assertEqual(inspect(source), [original])

    def test_skip_rotated_runs_and_nested_forms(self):
        def draw(c):
            c.beginForm("reused")
            c.drawString(20, 400, "Nested")
            c.endForm()
            c.doForm("reused")
            c.drawString(10, 480, "Visible")
            c.translate(100, 110)
            c.rotate(45)
            c.drawString(0, 0, "Diagonal")

        source = make_pdf(draw)
        visible, = inspect(source)
        self.assertEqual(visible["text"], "Visible")
        result = edited(source, [[dict(visible, text="Changed")]])
        extracted = PdfReader(BytesIO(result)).pages[0].extract_text()
        for text in ("Nested", "Diagonal", "Changed"):
            self.assertIn(text, extracted)


if __name__ == "__main__":
    unittest.main()
