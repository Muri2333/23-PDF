"""Recognition cleanup must protect source colors, paper edges and page size."""

import unittest

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from engine.ocr_preprocess import deskew, improve


PAPER = (246, 247, 248)
SIZE = (800, 610)


def scan(lines=7, ink="#183752"):
    page = Image.new("RGB", SIZE, PAPER)
    draw = ImageDraw.Draw(page)
    font = ImageFont.load_default(size=24)
    for row in range(lines):
        draw.text((80, 76 + 35 * row), f"Scanned text example number {row + 1} for OCR tests.",
                  font=font, fill=ink)
    return page


def tilt(page, degrees):
    return page.rotate(degrees, Image.Resampling.BICUBIC, fillcolor=PAPER)


class PreprocessTests(unittest.TestCase):
    def assertUnchanged(self, source):
        result, angle = deskew(source, 150)
        self.assertIs(result, source)
        self.assertEqual(angle, 0.0)

    def test_corrects_both_directions_and_preserves_color(self):
        page = scan()
        mark = (14, 112, 95)
        ImageDraw.Draw(page).rectangle((170, 420, 250, 480), fill=mark)
        for degrees in (-3.2, 0.7, 2.35):
            with self.subTest(degrees=degrees):
                source = tilt(page, degrees)
                before = source.tobytes()
                result, angle = deskew(source, 150)
                self.assertAlmostEqual(angle, -degrees, delta=0.15)
                self.assertEqual((result.mode, result.size), ("RGB", SIZE))
                self.assertEqual(result.getpixel((210, 450)), mark)
                self.assertEqual(result.getpixel((0, 0)), PAPER)
                self.assertEqual(source.tobytes(), before)
                self.assertUnchanged(result)

    def test_skips_uncertain_or_unsafe_rotation(self):
        self.assertUnchanged(Image.new("RGB", SIZE, PAPER))
        self.assertUnchanged(scan())
        self.assertUnchanged(tilt(scan(lines=1), 2))
        self.assertUnchanged(tilt(scan(), 8))
        self.assertUnchanged(Image.linear_gradient("L").resize(SIZE).convert("RGB"))
        source = tilt(scan(), 3)
        source.putpixel((0, 0), (0, 0, 0))
        self.assertUnchanged(source)

    def test_empty_grids_do_not_count_as_lines_of_text(self):
        for columns in (5, 20):
            with self.subTest(columns=columns):
                page = Image.new("RGB", SIZE, PAPER)
                draw = ImageDraw.Draw(page)
                for x in range(80, 721, 640 // columns):
                    draw.line((x, 80, x, 520), fill="black", width=3)
                for y in range(80, 521, 40):
                    draw.line((80, y, 720, y), fill="black", width=3)
                self.assertUnchanged(tilt(page, 2.3))

    def test_faint_blurry_scan_is_enhanced_only_for_recognition(self):
        page = scan(ink="#d0d0d0").filter(ImageFilter.GaussianBlur(1))
        source = tilt(page, -1.8)
        aligned, angle = deskew(source, 96)
        self.assertAlmostEqual(angle, 1.8, delta=0.15)
        before = aligned.tobytes()
        improved = improve(aligned, 96)
        self.assertEqual((improved.mode, improved.size), ("L", SIZE))
        self.assertEqual(improved.getextrema(), (0, 255))
        self.assertEqual(aligned.tobytes(), before)
        self.assertGreater(aligned.convert("L").getextrema()[0], 180)

    def test_blank_scan_is_not_amplified(self):
        page = Image.new("RGB", SIZE, PAPER)
        page.putpixel((10, 20), (241, 239, 245))
        self.assertEqual(improve(page, 252).tobytes(), page.convert("L").tobytes())
