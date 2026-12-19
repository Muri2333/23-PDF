"""Estimate an editable face from the ink in one OCR line."""

from functools import lru_cache
from math import log
import os
from pathlib import Path
import re

from fontTools.ttLib import TTFont, TTLibError
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageOps

if __package__:
    from . import objects
    from .local_fonts import JAPANESE_FACE, japanese_font
else:
    import objects
    from local_fonts import JAPANESE_FACE, japanese_font


JAPANESE = re.compile(r'[\u3000-\u30ff\u3400-\u9fff\uff61-\uff9f]')
_WINDOWS = tuple((family, bold, italic) for family in objects._FONTS
                 for italic in (False, True) for bold in (False, True))
_BIZ = ((JAPANESE_FACE, False, False), (JAPANESE_FACE, True, False))
_FALLBACK = ('Arial', False, False)
_THRESHOLD = [0] * 80 + [255] * 176
_PRESENT = [0] + [255] * 255


@lru_cache(maxsize=26)
def _path(family, bold, italic):
    # Match the same fixed files that objects._load_font will embed.
    if family == JAPANESE_FACE and not italic:
        return japanese_font(bold)
    if family not in objects._FONTS:
        raise ValueError('Choose a supported font.')
    name = objects._FONTS[family][int(bool(bold)) + 2 * int(bool(italic))]
    return Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'Fonts' / (name + '.ttf')


@lru_cache(maxsize=52)
def _font(path, size):
    if not path.is_file() or path.is_symlink():
        return None
    try:
        return ImageFont.truetype(str(path), size, layout_engine=ImageFont.Layout.BASIC)
    except OSError:
        return None


def font_for(family, bold, italic):
    """Use a high-resolution face for the final baseline and size calculation."""
    font = _font(_path(family, bold, italic), 128)
    if font is None:
        raise ValueError(f'OCR requires the {family} font.')
    return font


@lru_cache(maxsize=26)
def _coverage(path):
    if not path.is_file() or path.is_symlink():
        return frozenset()
    try:
        with TTFont(path, lazy=True) as face:
            if face['OS/2'].fsType & (0x0002 | 0x0004 | 0x0100 | 0x0200):
                return frozenset()
            return frozenset(face.getBestCmap() or ())
    except (OSError, ValueError, KeyError, TTLibError):
        return frozenset()


def supports_text(family, bold, italic, text):
    """Check that the PDF writer can embed the whole run in one face."""
    return set(map(ord, text)) - {10} <= _coverage(_path(family, bold, italic))


def _mean(image):
    return image.resize((1, 1), Image.Resampling.BOX).getpixel((0, 0))


def _shape(ink, bounds=None):
    # Normalize the visible ink, ignoring the font's side bearings. Preserve
    # the original proportions separately as a weak signal for similar faces.
    bounds = bounds or ink.getbbox()
    if not bounds:
        return None
    cropped = ink.crop(bounds)
    mask = cropped.resize((96, 20), Image.Resampling.BILINEAR)
    return mask, _mean(mask), cropped.width / cropped.height


def _sample(image, box):
    left, top, right, bottom = box
    y = max(0, top - 2)
    patch = image.crop((left, y, right, min(image.height, bottom + 2))).convert('L')
    low, high = patch.getextrema()
    if high - low < 40:
        return None
    # Read just outside the word to distinguish dark ink from white lettering.
    rows = patch.resize((1, patch.height), Image.Resampling.BOX)
    ink = patch.crop((0, top - y, patch.width, bottom - y))
    if rows.getpixel((0, 0)) + rows.getpixel((0, patch.height - 1)) > low + high:
        ink = ImageOps.invert(ink)
    ink = ImageOps.autocontrast(ink, cutoff=2)
    # Trim faint edge noise without discarding antialiasing inside the word.
    bounds = ink.point(_THRESHOLD).getbbox()
    if not bounds:
        return None
    # Blur spreads ink across partially covered pixels and makes regular
    # stems look bold. Weight by ink so whitespace cannot affect the result.
    histogram = ink.histogram()
    mass = sum(i * n for i, n in enumerate(histogram))
    softness = sum(i * (255 - i) * n for i, n in enumerate(histogram)) / (255 * mass)
    return _shape(ink, bounds), softness


@lru_cache(maxsize=3072)
def _glyph(font, char):
    # Cache small masks for individual typeface glyphs, never document images
    # or recognized words. BASIC layout gives each glyph a fixed advance.
    x, y, right, bottom = font.getbbox(char, anchor='ls')
    ink = Image.new('L', (right - x, bottom - y))
    ImageDraw.Draw(ink).text((-x, -y), char, font=font, fill=255, anchor='ls')
    return ink, x, y, round(font.getlength(char)), ink.point(_PRESENT)


def _distance(font, word, sample):
    size = font.size
    glyphs = [_glyph(font, char) for char in word]
    width = sum(glyph[3] for glyph in glyphs)
    ink = Image.new('L', (width + size, 2 * size))
    x = size // 2
    for glyph, left, top, advance, mask in glyphs:
        if glyph.width and glyph.height:
            ink.paste(glyph, (x + left, size + top), mask)
        x += advance
    shape = _shape(ink)
    if not shape:
        return 1.
    mask, weight, aspect = shape
    observed, density, ratio = sample
    error = _mean(ImageChops.difference(mask, observed)) / max(1, weight + density)
    return error + .12 * abs(log(aspect / ratio))


def match_face(image, words):
    """Match one distinctive token per line, never the full page or all words."""
    japanese = any(JAPANESE.search(text) for text, _ in words)
    candidates = _BIZ if japanese else _WINDOWS
    fallback = _BIZ[0] if japanese else _FALLBACK
    best = 0
    for text, box in words:
        x, y, r, b = box
        if (not 2 <= len(text) <= 24 or not (0 <= x < r <= image.width and 0 <= y < b <= image.height)
                or not 10 <= b - y <= 256 or not 8 <= r - x <= 2048):
            continue
        letters = {ch for ch in text if ch.isalnum()}
        if len(letters) < (2 if japanese else 3):
            continue
        score = min(9, len(letters)) + min(6, len(text)) + 2 * bool(JAPANESE.search(text))
        if score > best:
            best, token, bounds = score, text, box
    if not best:
        return fallback
    observed = _sample(image, bounds)
    if not observed:
        return fallback
    sample, softness = observed
    if not 15 <= sample[1] <= 200:
        return fallback

    ranked = []
    for face in candidates:
        font = _font(_path(*face), 72)
        if font:
            ranked.append((_distance(font, token, sample), face))
    ranked.sort()
    line = ' '.join(text for text, _ in words)
    limit = .36
    if not japanese and softness > .27:
        # On a soft scan require both a good absolute match and at least
        # 25% less error than regular Arial before changing face or weight.
        regular = next((score for score, face in ranked if face == fallback), 1.)
        limit = min(.26, .75 * regular)
    # Read coverage only for plausible matches. Unsupported faces should
    # neither win nor count as near ties with an eligible face.
    winner = None
    for score, face in ranked:
        if (not winner and score > limit) or (winner and score - winner[0] >= .012):
            break
        if supports_text(*face, line):
            if winner:
                return fallback
            winner = score, face
    return winner[1] if winner else fallback
