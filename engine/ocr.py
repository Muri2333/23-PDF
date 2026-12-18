"""Offline OCR for image-only pages, producing normal editable PDF text."""

from contextlib import ExitStack, closing, contextmanager, nullcontext
from functools import lru_cache
from io import BytesIO
import math
import os
from pathlib import Path
import re
import time
import unicodedata

from PIL import ImageFont, ImageStat
import pypdfium2 as pdfium
from pypdfium2 import raw
from tesserocr import OEM, PSM, PT, RIL, PyTessBaseAPI

if __package__:
    from . import objects
    from .local_fonts import JAPANESE_FACE, OCR_ASSETS, japanese_font
else:
    import objects
    from local_fonts import JAPANESE_FACE, OCR_ASSETS, japanese_font


_LANGUAGES = ('eng', 'tur', 'deu', 'spa', 'fra', 'jpn', 'por', 'rus', 'ita', 'nld', 'pol')
_MULTILINGUAL = '+'.join(_LANGUAGES)
_JAPANESE = re.compile(r'[\u3000-\u30ff\u3400-\u9fff\uff61-\uff9f]')
_MAX_BYTES = 256 * 1024 * 1024


def validate_language(language):
    if language not in (*_LANGUAGES, 'auto', 'eng+tur+deu'):
        raise ValueError('Choose a supported OCR language.')


@contextmanager
def _model(language):
    try:
        recognizer = PyTessBaseAPI(path=str(OCR_ASSETS), lang=language, oem=OEM.LSTM_ONLY)
    except RuntimeError as exc:
        raise ValueError('Cannot load the bundled OCR language data.') from exc
    with recognizer as api:
        if not set(language.split('+')).issubset(api.GetLoadedLanguages()):
            raise ValueError('An OCR language file is missing.')
        yield api


def _read(api, image, dpi, mode, deadline):
    api.SetPageSegMode(mode)
    api.SetImage(image)
    api.SetSourceResolution(dpi)
    ms = int((deadline - time.monotonic()) * 1000)
    if ms <= 0 or not api.Recognize(timeout=min(ms, 30000)):
        raise ValueError('OCR timed out. Try processing fewer pages at a time.')


def _sample_boxes(api, image, dpi):
    """Choose at most two representative lines without recognizing a whole page."""
    api.SetPageSegMode(PSM.AUTO)
    api.SetImage(image)
    api.SetSourceResolution(dpi)
    layout = api.AnalyseLayout()
    boxes = []
    while layout:
        if PT.FLOWING_TEXT <= layout.BlockType() <= PT.CAPTION_TEXT:
            box = layout.BoundingBox(RIL.TEXTLINE)
            if box and box[2] > box[0] and box[3] > box[1]:
                boxes.append(box)
        if not layout.Next(RIL.TEXTLINE):
            break
    api.Clear()
    midpoint = (len(boxes) + 1) // 2
    for section in (boxes[:midpoint], boxes[midpoint:]):
        if section:
            x, y, r, b = max(section, key=lambda box: box[2] - box[0])
            pad = min(12, (b - y) // 4)
            # Bound very wide text lines without shrinking their letters to noise.
            yield (max(0, x-pad), max(0, y-pad), min(image.width, r+pad, x+60*(b-y)),
                   min(image.height, b+pad))


def _score_line(api, sample, dpi, deadline):
    _read(api, sample, dpi, PSM.SINGLE_LINE, deadline)
    it = api.GetIterator()
    scores = []
    while it:
        if not it.Empty(RIL.WORD):
            # Confidence alone often favors a spelling with accents stripped.
            scores.append(it.Confidence(RIL.WORD) + 8 * it.WordIsFromDictionary())
        if not it.Next(RIL.WORD):
            break
    return sum(scores) / len(scores) if scores else 0


def _detect_language(model, image, dpi, deadline):
    samples = []
    for box in _sample_boxes(model('eng'), image, dpi):
        with image.crop(box) as sample:
            sample.thumbnail((1600, 128))
            scores = {lang: _score_line(model(lang), sample, dpi, deadline) for lang in _LANGUAGES}
            if max(scores.values()) >= 65:
                samples.append(scores)
    if not samples:
        return _MULTILINGUAL
    # A compromise model can score reasonably on two different languages
    # while being wrong on both. Only a line winner may lead the page.
    winners = [max(scores, key=scores.get) for scores in samples]
    primary = max(winners, key=lambda lang: sum(s[lang] for s in samples))
    # Distinct lines can be in different languages. Give Tesseract both
    # models when one sample clearly favors another language.
    selected = [primary]
    for scores, winner in zip(samples, winners):
        if scores[winner] > scores[primary] + 1 and winner not in selected:
            selected.append(winner)
    return '+'.join(selected)


def _scan(page):
    # Leave existing text layers, annotations and vector-only artwork intact.
    if raw.FPDFPage_GetAnnotCount(page):
        return False
    with closing(page.get_textpage()) as text:
        if text.count_chars():
            return False
    return any(obj.type == raw.FPDF_PAGEOBJ_IMAGE for obj in page.get_objects())


def _runs(tsv):
    """Split a recognized line at large gaps to keep table cells independent."""
    words = []
    for row in tsv.splitlines():
        fields = row.split('\t', 11)
        if len(fields) != 12 or fields[0] != '5':
            continue
        text = unicodedata.normalize('NFC', fields[11].strip())
        line = fields[2:5]
        x, y, w, h = map(int, fields[6:10])
        confident = (float(fields[10]) >= 35 and w > 0 and h > 0 and text
                     and text.isprintable() and '\ufffd' not in text)
        if words and (not confident or line != previous or x - right > 1.3 * max(h, height)):
            yield words
            words = []
        if confident:
            words.append((text, (x, y, x + w, y + h)))
            previous, right, height = line, x + w, h
    if words:
        yield words


def _japanese_runs(api, multilingual):
    # Japanese OCR word boxes often overlap. Use each complete line's bounds
    # and its own recognized spacing instead of adding a space per character.
    lines = [line.strip() for line in api.GetUTF8Text().splitlines() if line.strip()]
    rows = []
    for row in api.GetTSVText(0).splitlines():
        fields = row.split('\t', 11)
        if len(fields) != 12:
            continue
        if fields[0] == '4':
            x, y, w, h = map(int, fields[6:10])
            rows.append(((x, y, x + w, y + h), []))
        elif fields[0] == '5' and fields[11].strip() and rows:
            rows[-1][1].append(fields)
    # TSV emits empty rows for image blocks that are absent in GetUTF8Text.
    rows = [row for row in rows if row[1]]
    if len(rows) != len(lines):
        return
    for text, (box, words) in zip(lines, rows):
        if not _JAPANESE.search(text):
            yield from _runs('\n'.join('\t'.join(fields) for fields in words))
            continue
        if any(float(fields[10]) < 35 for fields in words):
            continue
        raw = ''.join(fields[11] for fields in words)
        if text.split() and text.replace(' ', '') == raw.replace(' ', '') and text.isprintable() and '\ufffd' not in text:
            if multilingual:
                # A Latin primary model inserts spaces between individual Japanese glyphs.
                text = re.sub(rf'(?<={_JAPANESE.pattern}) +(?={_JAPANESE.pattern})', '', text)
            yield [(unicodedata.normalize('NFC', text), box)]


def _colors(image, box):
    """Sample paper and ink locally, including light text on a dark scan."""
    x, y, r, b = box
    pad = max(2, min(5, (b - y) // 12))
    area = (max(0, x-pad), max(0, y-pad), min(image.width, r+pad), min(image.height, b+pad))
    with image.crop(area) as patch:
        # Estimate paper from the horizontal margins outside the ink.
        edge = patch.crop((0, 0, patch.width, 1))
        other = patch.crop((0, patch.height-1, patch.width, patch.height))
        edge = edge.resize((patch.width, 2))
        edge.paste(other, (0, 1))
        paper = ImageStat.Stat(edge)
        if max(paper.stddev) > 65:
            return None
        background = tuple(paper.median)
        gray = patch.convert('L')
        # The darkest (or lightest) few percent usually contain solid ink.
        hist = gray.histogram()
        light = sum(background) < 3 * 128
        levels = range(255, -1, -1) if light else range(256)
        remaining = patch.width * patch.height * .035
        for level in levels:
            remaining -= hist[level]
            if remaining <= 0:
                break
        brightness = sum(background) / 3
        if abs(level - brightness) < 40:
            return None
        mask = gray.point(lambda value: 255 if (value >= level if light else value <= level) else 0)
        ink = tuple(ImageStat.Stat(patch, mask).median)
        return area, background, ink


@lru_cache(maxsize=2)
def _ocr_font(family):
    path = (japanese_font() if family == JAPANESE_FACE
            else Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'Fonts' / 'arial.ttf')
    if not path.is_file():
        raise ValueError(f'OCR requires the {family} font.')
    return ImageFont.truetype(str(path), 128, layout_engine=ImageFont.Layout.BASIC)


def _replace_words(image, runs, width, height):
    """Fit an editable font to each line and clear only the accepted word boxes."""
    sx, sy = width / image.width, height / image.height
    for words in runs:
        text = ' '.join(word for word, _ in words)
        if not any(c.isalnum() for c in text):
            continue
        boxes = [box for _, box in words]
        x, y = min(b[0] for b in boxes), min(b[1] for b in boxes)
        r, b = max(b[2] for b in boxes), max(b[3] for b in boxes)
        if not (0 <= x < r <= image.width and 0 <= y < b <= image.height):
            continue
        family = JAPANESE_FACE if _JAPANESE.search(text) else 'Arial'
        font = _ocr_font(family)
        a, t, c, d = font.getbbox(text, anchor='ls')
        if d <= t or c <= a:
            continue
        unit_y = (b - y) * sy / (d - t)
        unit_x = (r - x) * sx / (c - a)
        size = font.size * unit_y
        stretch = unit_x / unit_y
        if not 1 <= size <= 512 or not .4 <= stretch <= 2.5:
            continue
        patches = [_colors(image, box) for box in boxes]
        if not all(patches):
            continue
        for area, background, _ in patches:
            image.paste(background, area)
        ink = max(patches, key=lambda p: p[0][2] - p[0][0])[2]
        edit = dict(text=text, size=size, font=family, bold=False, italic=False,
                    baseline=0, color='#%02x%02x%02x' % ink)
        yield edit, x * sx - a * unit_x, height - (y * sy - t * unit_y), stretch


def _recognize(model, language, image, dpi, deadline):
    detected = _detect_language(model, image, dpi, deadline) if language == 'auto' else language
    # Cache individual models across pages. A mixed-language combination
    # lives for one page so the number of loaded models cannot grow unbounded.
    with (_model(detected) if '+' in detected else nullcontext(model(detected))) as api:
        for mode in (PSM.AUTO, PSM.SPARSE_TEXT):
            _read(api, image, dpi, mode, deadline)
            runs = list(_japanese_runs(api, '+' in detected) if 'jpn' in detected
                        else _runs(api.GetTSVText(0)))
            api.Clear()
            if runs:
                return runs
    return []


def _convert(page, target, model, language, fonts, deadline):
    width, height = page.get_size()
    if not all(math.isfinite(n) and 0 < n <= 100000 for n in (width, height)):
        raise ValueError('Unsupported page dimensions.')
    scale = min(3.5, math.sqrt(9_000_000 / (width * height)), 8000 / max(width, height))
    with closing(page.render(scale=scale, rev_byteorder=True)) as bitmap:
        # PIL can share the PDFium buffer. Make an independent writable image.
        with bitmap.to_pil() as raster:
            image = raster.convert('RGB')
    with image:
        runs = _recognize(model, language, image, max(70, round(scale * 72)), deadline)
        lines = list(_replace_words(image, runs, width, height))
        if not lines:
            return False
        with closing(target.new_page(width, height)) as output:
            # Store the cleaned scan behind the text, so removing or moving
            # a line in the editor never reveals the original printed words.
            if image.getextrema() != ((255, 255),) * 3:
                data = BytesIO()
                image.save(data, 'JPEG', quality=95, subsampling=0)
                data.seek(0)
                background = pdfium.PdfImage.new(target)
                background.load_jpeg(data, inline=True)
                background.set_matrix(pdfium.PdfMatrix(a=width, d=height))
                output.insert_obj(background)
            # Mixed-script pages can require both the Japanese and Latin faces.
            # Share one subset per face across all lines on the page.
            faces = {}
            for edit, x, y, stretch in lines:
                family = edit['font']
                if family not in faces:
                    text = ''.join(e['text'] for e, *_ in lines if e['font'] == family)
                    faces[family] = objects._load_font(target, fonts, edit, text)
                objects._write_text(target, output, edit, fonts, x, y, None, 255, stretch=stretch,
                                    prepared_font=faces[family])
            output.gen_content()
    return True


def ocr_document(data: bytes, language: str = 'auto') -> bytes:
    """Convert only recognized scans, retaining page order and visible sizes."""
    validate_language(language)
    if len(data) > _MAX_BYTES:
        raise ValueError('The selected PDF is too large for OCR.')
    deadline = time.monotonic() + 125
    with pdfium.PdfDocument(data) as source, pdfium.PdfDocument.new() as target:
        if (raw.FPDF_GetSecurityHandlerRevision(source) != -1 or not raw.FPDF_GetDocPermissions(source) & 8
                or source.get_formtype() or raw.FPDF_GetSignatureCount(source)):
            raise ValueError('OCR is unavailable for protected, signed or interactive PDFs.')
        fonts = {}
        converted = []
        try:
            with ExitStack() as stack:
                @lru_cache(maxsize=len(_LANGUAGES))
                def model(name):
                    return stack.enter_context(_model(name))

                for index in range(len(source)):
                    with closing(source[index]) as page:
                        if _scan(page) and _convert(page, target, model, language, fonts, deadline):
                            converted.append(index)
                            continue
                    target.import_pages(source, pages=[index])
            if not converted:
                raise ValueError('No readable scan text found. Select image pages without an existing text layer or annotations.')
            output = BytesIO()
            target.save(output, flags=raw.FPDF_NO_INCREMENTAL)
        finally:
            objects.close_fonts(fonts)
    if output.tell() > _MAX_BYTES:
        raise ValueError('OCR output exceeds 256 MB. Select fewer pages.')
    result = output.getvalue()
    with pdfium.PdfDocument(result) as check:
        for index in converted:
            with closing(check[index]) as page:
                if not any(item['type'] == 'text' for item in objects.inspect_page(page)):
                    raise ValueError('The editable OCR result could not be verified.')
    return result
