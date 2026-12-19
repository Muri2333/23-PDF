"""Synthetic word crops exercise OCR face estimates without a Tesseract run."""

import unittest
from unittest.mock import patch

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

from engine import ocr_fonts
from engine.local_fonts import JAPANESE_FACE, japanese_font


def sample(path, text='Invoice', size=48, reverse=False):
    background, ink = ('#112332', 'white') if reverse else ('white', '#183752')
    font = ImageFont.truetype(str(path), size)
    image = Image.new('RGB', (800, 150), background)
    backdrop = image.copy()
    ImageDraw.Draw(image).text((25, 15), text, font=font, fill=ink)
    box = ImageChops.difference(image, backdrop).getbbox()
    if reverse:
        image = image.filter(ImageFilter.GaussianBlur(.5))
    return image, [(text, box)]


class OcrFontTests(unittest.TestCase):
    def test_family_weight_and_slant_at_scan_resolutions(self):
        for family, base in [('Arial', 'arial'), ('Times New Roman', 'times')]:
            for suffix, bold, italic in [('', False, False), ('bd', True, False),
                                         ('i', False, True), ('bi', True, True)]:
                face = family, bold, italic
                for size in (36, 72):
                    with self.subTest(face=face, size=size):
                        scan = sample(base + suffix + '.ttf', size=size)
                        self.assertEqual(ocr_fonts.match_face(*scan), face)
                        self.assertEqual(ocr_fonts.font_for(*face).size, 128)

    def test_reverse_ink_and_non_ascii_words(self):
        for text in ('İstanbul', 'Grüße', 'Компания'):
            with self.subTest(text=text):
                scan = sample('timesbi.ttf', text, reverse=True)
                self.assertEqual(ocr_fonts.match_face(*scan), ('Times New Roman', True, True))

    def test_upscaled_low_resolution_stems_do_not_turn_regular_text_bold(self):
        for path, bold in [('arial.ttf', False), ('arialbd.ttf', True)]:
            for text in ('Invoice', 'document', 'enclosed', 'review'):
                with self.subTest(text=text, bold=bold):
                    image, _ = sample(path, text)
                    scan = image.resize((192, 36), Image.Resampling.LANCZOS)
                    scan = scan.filter(ImageFilter.GaussianBlur(.48))
                    scan = scan.resize((934, 175), Image.Resampling.BILINEAR)
                    box = ImageOps.invert(scan.convert('L')).point([0] * 50 + [255] * 206).getbbox()
                    self.assertEqual(ocr_fonts.match_face(scan, [(text, box)]), ('Arial', bold, False))

    def test_japanese_and_latin_runs_use_separate_faces(self):
        for bold in (False, True):
            scan = sample(japanese_font(bold), '日本語の文書')
            self.assertEqual(ocr_fonts.match_face(*scan), (JAPANESE_FACE, bold, False))
        self.assertEqual(ocr_fonts.match_face(*sample('arialbd.ttf')), ('Arial', True, False))
        self.assertFalse(ocr_fonts.supports_text('Arial', False, False, 'ABC 日本'))
        self.assertTrue(ocr_fonts.supports_text(JAPANESE_FACE, False, False, 'ABC 日本'))
        self.assertTrue(ocr_fonts.supports_text('Arial', False, False, 'İstanbul Москва'))

    def test_short_blank_or_invalid_tokens_use_a_regular_face(self):
        plain = Image.new('RGB', (300, 90), 'white')
        box = (10, 10, 200, 45)
        for words in ([], [('Lake', box)], [('Lake', (-1, 10, 80, 45))],
                      [('x' * 1000, box)], [('III', box)]):
            self.assertEqual(ocr_fonts.match_face(plain, words), ('Arial', False, False))
        self.assertEqual(ocr_fonts.match_face(plain, [('日', box)]), (JAPANESE_FACE, False, False))

    def test_compare_one_token_per_run_and_check_full_coverage(self):
        image, words = sample('timesbd.ttf')
        with patch.object(ocr_fonts, '_distance', wraps=ocr_fonts._distance) as compare:
            self.assertEqual(ocr_fonts.match_face(image, words * 80), ('Times New Roman', True, False))
            self.assertLessEqual(compare.call_count, len(ocr_fonts._WINDOWS))
        # The last, short token is absent from all candidate fonts.
        words.append(('\U0010ffff', (1, 1, 10, 20)))
        self.assertEqual(ocr_fonts.match_face(image, words), ('Arial', False, False))
        self.assertFalse(ocr_fonts.supports_text('Arial', False, False, 'Invoice \U0010ffff'))

    def test_no_arbitrary_paths_or_unavailable_japanese_italic(self):
        for family in ('../font.ttf', JAPANESE_FACE):
            with self.assertRaises(ValueError):
                ocr_fonts.font_for(family, False, True)

    def test_near_ties_use_regular_face_unless_one_competitor_lacks_coverage(self):
        scan = sample('timesbd.ttf')
        faces = (('Times New Roman', True, False), ('Arial', False, True))
        with patch.object(ocr_fonts, '_WINDOWS', faces):
            with patch.object(ocr_fonts, '_distance', side_effect=[.1, .105]):
                self.assertEqual(ocr_fonts.match_face(*scan), ('Arial', False, False))
            with patch.object(ocr_fonts, '_distance', side_effect=[.1, .105]), \
                    patch.object(ocr_fonts, 'supports_text', side_effect=[False, True]):
                self.assertEqual(ocr_fonts.match_face(*scan), faces[1])
