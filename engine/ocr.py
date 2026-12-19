"""Offline OCR for image-only pages, producing normal editable PDF text."""

from contextlib import ExitStack, closing, contextmanager, nullcontext
from functools import lru_cache
from io import BytesIO
import math
import re
import time
import unicodedata

from PIL import ImageStat
import pypdfium2 as pdfium
from pypdfium2 import raw
from tesserocr import OEM, PSM, PT, RIL, PyTessBaseAPI

if __package__:
    from . import objects
    from .local_fonts import JAPANESE_FACE, OCR_ASSETS
    from .ocr_fonts import JAPANESE as _JAPANESE, font_for, match_face, supports_text
    from .ocr_preprocess import deskew, improve, reduce_blur
    from .ocr_layout import layout_runs, trim_box
else:
    import objects
    from local_fonts import JAPANESE_FACE, OCR_ASSETS
    from ocr_fonts import JAPANESE as _JAPANESE, font_for, match_face, supports_text
    from ocr_preprocess import deskew, improve, reduce_blur
    from ocr_layout import layout_runs, trim_box


_LANGUAGES = ('eng', 'tur', 'deu', 'spa', 'fra', 'jpn', 'por', 'rus', 'ita', 'nld', 'pol')
_MULTILINGUAL = '+'.join(_LANGUAGES)
_MAX_BYTES = 256 * 1024 * 1024

# Tesseract's dictionaries overlap considerably for Latin scripts. Use common
# function words as weak tie-breakers only. Never rewrite the recognized text.
_HINTS = {
    'eng': 'the and with this from are to is of for your please before',
    'tur': 've bir bu için ile olan veya olarak göre tarih de kadar',
    'deu': 'der die das und den zu im für von mit eine ist des dem',
    'spa': 'el del para los las una por con que en y de',
    'fra': 'le les des pour une et du au aux dans est sur avec',
    'por': 'o os uma dos e da das para que por em com ao',
    'ita': 'il gli della per sono con che alla una dei nel di',
    'nld': 'de het een van en voor met is op om bij zijn te',
    'pol': 'na do oraz że jest dla się jak nie od w za z',
}
_HINTS = {lang: frozenset(words.split()) for lang, words in _HINTS.items()}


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


def _sample_boxes(api, image, dpi, mode=PSM.AUTO):
    """Sample different vertical regions, including short minority-language lines."""
    api.SetPageSegMode(mode)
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
    boxes.sort(key=lambda box: (box[1], box[0]))
    count = min(4, len(boxes))
    for i in range(count):
        section = boxes[i*len(boxes)//count:(i+1)*len(boxes)//count]
        x, y, r, b = max(section, key=lambda box: box[2] - box[0])
        pad = min(12, (b - y) // 4)
        # Bound very wide text lines without shrinking their letters to noise.
        yield (max(0, x-pad), max(0, y-pad), min(image.width, r+pad, x+60*(b-y)),
               min(image.height, b+pad))


def _score_line(api, lang, sample, dpi, deadline):
    _read(api, sample, dpi, PSM.SINGLE_LINE, deadline)
    it = api.GetIterator()
    scores = []
    while it:
        if not it.Empty(RIL.WORD):
            # Confidence alone often favors a spelling with accents stripped.
            scores.append(it.Confidence(RIL.WORD) + 8 * it.WordIsFromDictionary())
        if not it.Next(RIL.WORD):
            break
    text = api.GetUTF8Text()
    api.Clear()
    if not scores or not any(ch.isalpha() for ch in text):
        return 0, ''
    score = sum(scores) / len(scores)
    if (lang == 'jpn' and _JAPANESE.search(text)) or (lang == 'rus' and len(re.findall('[А-Яа-яЁё]', text)) >= 7):
        score += 4
    else:
        tokens = set(re.findall(r'[^\W\d_]+', text.lower()))
        score += min(6, 2.5 * len(tokens.intersection(_HINTS.get(lang, ()))))
    return score, unicodedata.normalize('NFC', text.strip())


def _detect_language(model, image, dpi, deadline, hints=None):
    samples = []
    winners = []
    boxes = list(_sample_boxes(model('eng'), image, dpi))
    if not boxes:
        boxes = list(_sample_boxes(model('eng'), image, dpi, PSM.SPARSE_TEXT))
    # Check opposite ends first. If they agree and the same model reads an
    # interior line confidently, avoid ten redundant recognitions for it.
    if len(boxes) > 2:
        boxes.insert(1, boxes.pop())
    for box in boxes:
        with image.crop(box) as sample:
            sample.thumbnail((1600, 128))
            readings = {}
            if len(winners) >= 2 and len(set(winners)) == 1:
                lang = winners[0]
                readings[lang] = _score_line(model(lang), lang, sample, dpi, deadline)
                if readings[lang][0] >= 103:
                    continue
            for lang in _LANGUAGES:
                if lang not in readings:
                    readings[lang] = _score_line(model(lang), lang, sample, dpi, deadline)
            scores = {lang: result[0] for lang, result in readings.items()}
            winner, second = sorted(scores, key=scores.get, reverse=True)[:2]
            if scores[winner] < 65:
                continue
            if hints is not None and scores[winner] >= 90 and scores[winner]-scores[second] > 3:
                hints.append((box, readings[winner][1].split()))
            winners.append(winner)
            samples.append(scores)
    if not samples:
        return _MULTILINGUAL
    # A compromise model can score reasonably on two different languages
    # while being wrong on both. Only a line winner may lead the page.
    primary = max(winners, key=lambda lang: (winners.count(lang), sum(s[lang] for s in samples)))
    # Distinct lines can be in different languages. Give Tesseract both
    # models when one sample clearly favors another language.
    selected = [primary]
    for scores, winner in zip(samples, winners):
        if scores[winner] > scores[primary] + 1 and winner not in selected:
            selected.append(winner)
    return '+'.join(selected)


def _restore_accents(runs, hints):
    """Prefer a confident native line reading when a mixed model lost accents.

    Require the same line, word count and exact base characters. Never infer
    letters, digits, punctuation or capitalization from a spelling dictionary.
    """
    def base(word):
        return ''.join(c for c in unicodedata.normalize('NFD', word) if not unicodedata.combining(c))

    for (x, y, r, b), words in hints:
        for run in runs:
            if len(run) != len(words):
                continue
            left, top, right, bottom = run[0][1]
            if not (x <= (left+right)/2 <= r and y <= (top+bottom)/2 <= b):
                continue
            if all(base(text) == base(other) for (text, _), other in zip(run, words)):
                for i, (word, box) in enumerate(run):
                    other = words[i]
                    if word != other and other != base(other) and other.isprintable() and not any(c.isdigit() for c in word):
                        run[i] = (other, box)
                break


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


def _colors(image, box, cell=False):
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
        # Faint ink is useful on uniform paper. Keep a stricter limit when
        # surrounding pixels vary, so a shadow is not treated as lettering.
        if abs(level - brightness) < max(14, min(40, 3 * max(paper.stddev))):
            return None
        mask = gray.point(lambda value: 255 if (value >= level if light else value <= level) else 0)
        ink = tuple(ImageStat.Stat(patch, mask).median)
        # Keep a narrow fringe near table rules or varied backgrounds.
        # On flat paper, remove the soft halo left by scanner interpolation.
        clear = area
        if cell or max(paper.stddev) > 8:
            clear = (max(0, x-1), max(0, y-1), min(image.width, r+1), min(image.height, b+1))
        return clear, background, ink


def _blurred_line(image, boxes, bounds):
    """Find a flat paper margin enclosing the halos of a blurred text run."""
    x, y, r, b = bounds
    if any(second[0]-first[2] > b-y for first, second in zip(boxes, boxes[1:])):
        return None
    # Avoid clearing across a rule or another line. All four sides must
    # contain the same paper color, even at the ends of the first/last word.
    for fraction in (.26, .20, .14):
        pad = max(3, min(20, round((b-y)*fraction)))
        # Commas and periods are often a few pixels beyond the fitted ink.
        side = min(32, 2 * pad)
        left, top, right, bottom = x-side, y-pad, r+side, b+pad
        if left < 0 or top < 0 or right > image.width or bottom > image.height:
            continue
        sides = [(left, top, right, top+1), (left, bottom-1, right, bottom),
                 (left, top, left+1, bottom), (right-1, top, right, bottom)]
        edges = [image.crop(side).getextrema() for side in sides]
        if all(max(c[1] for c in channel)-min(c[0] for c in channel) <= 20 for channel in zip(*edges)):
            return (left, top, right, bottom), tuple(ImageStat.Stat(image.crop(sides[0])).median)


def _replace_words(image, runs, width, height, deadline, blurred):
    """Fit an editable font to each line and clear only the accepted word boxes."""
    sx, sy = width / image.width, height / image.height
    with image.convert('L') as gray:
        trimmed = [[(word, trim_box(gray, box, blurred=blurred)) for word, box in run] for run in runs]
    for index, (words, cell) in enumerate(layout_runs(trimmed)):
        if time.monotonic() >= deadline:
            raise ValueError('OCR timed out. Try processing fewer pages at a time.')
        text = ' '.join(word for word, _ in words)
        if not any(c.isalnum() for c in text):
            continue
        boxes = [box for _, box in words]
        x, y = min(b[0] for b in boxes), min(b[1] for b in boxes)
        r, b = max(b[2] for b in boxes), max(b[3] for b in boxes)
        if not (0 <= x < r <= image.width and 0 <= y < b <= image.height):
            continue
        default = JAPANESE_FACE if _JAPANESE.search(text) else 'Arial'
        face = match_face(image, words) if index < 160 else (default, False, False)
        if not supports_text(*face, text):
            continue
        family, bold, italic = face
        font = font_for(*face)
        a, t, c, d = font.getbbox(text, anchor='ls')
        if d <= t or c <= a:
            continue
        unit_y = (b - y) * sy / (d - t)
        unit_x = (r - x) * sx / (c - a)
        size = font.size * unit_y
        stretch = unit_x / unit_y
        if not 1 <= size <= 512 or not .4 <= stretch <= 2.5:
            continue
        patches = [_colors(image, box, cell) for box in boxes]
        if not all(patches):
            continue
        margin = _blurred_line(image, boxes, (x, y, r, b)) if blurred and not cell else None
        if margin:
            area, paper = margin
            image.paste(paper, area)
        else:
            for area, background, _ in patches:
                image.paste(background, area)
        ink = max(patches, key=lambda p: p[0][2] - p[0][0])[2]
        edit = dict(text=text, size=size, font=family, bold=bold, italic=italic, ocr=True, ocrCell=cell,
                    baseline=0, color='#%02x%02x%02x' % ink)
        yield edit, x * sx - a * unit_x, height - (y * sy - t * unit_y), stretch


def _candidate(api, image, dpi, mode, deadline, detected):
    _read(api, image, dpi, mode, deadline)
    try:
        tsv = api.GetTSVText(0)
        runs = list(_japanese_runs(api, '+' in detected) if 'jpn' in detected else _runs(tsv))
        confidence = api.MeanTextConf() if runs else 0
        # Count supported, confident words. A short high-confidence fragment
        # must not displace a largely correct full page.
        quality = 0
        for row in tsv.splitlines():
            fields = row.split('\t', 11)
            if len(fields) == 12 and fields[0] == '5':
                chars = sum(c.isalnum() for c in fields[11])
                quality += chars * max(0, float(fields[10]) - 35)
        return runs, confidence, quality if runs else 0
    finally:
        api.Clear()


def _recognize(model, language, image, dpi, deadline, double_check=False):
    hints = []
    detected = _detect_language(model, image, dpi, deadline, hints) if language == 'auto' else language
    # Cache individual models across pages. A mixed-language combination
    # lives for one page so the number of loaded models cannot grow unbounded.
    with (_model(detected) if '+' in detected else nullcontext(model(detected))) as api:
        best = _candidate(api, image, dpi, PSM.AUTO, deadline, detected)
        # Low-resolution and rotated scans can be missing whole rows, even
        # when the recognized portion scored highly. Compare a second view
        # without sharpening the PDF background or stacking duplicate words.
        if best[1] < 88 or double_check:
            with improve(image, dpi) as enhanced:
                for source, mode in ((enhanced, PSM.AUTO), (image, PSM.SPARSE_TEXT),
                                     (enhanced, PSM.SPARSE_TEXT)):
                    if best[0] and time.monotonic() + 2 >= deadline:
                        break
                    candidate = _candidate(api, source, dpi, mode, deadline, detected)
                    if not best[0] or (candidate[2] > best[2] and candidate[1] >= best[1]-6):
                        best = candidate
                    if best[1] >= 90:
                        break
        blurred = False
        if (double_check and best[1] < 93 and dpi >= 188 and min(image.size) >= 240
                and time.monotonic() + 2 < deadline):
            with reduce_blur(image) as small:
                sx, sy = image.width / small.width, image.height / small.height
                retry = _candidate(api, small, round(dpi / sx), PSM.AUTO, deadline, detected)
                if retry[1] >= best[1] and retry[2] > best[2]:
                    # Restore the original raster coordinates before clearing
                    # any ink, sampling colors or placing editable objects.
                    restored = [[(word, (round(x*sx), round(y*sy), round(r*sx), round(b*sy)))
                                 for word, (x, y, r, b) in run] for run in retry[0]]
                    best = restored, retry[1], retry[2]
                    blurred = True
        if '+' in detected:
            _restore_accents(best[0], hints)
        return best[0], blurred


def _low_resolution(page, width, height):
    for obj in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE]):
        x, y, r, b = obj.get_bounds()
        if (r-x)*(b-y) >= width*height*.5:
            nx, ny = obj.get_px_size()
            if min(nx/(r-x), ny/(b-y)) < 2.1:
                return True
    return False


def _convert(page, target, model, language, fonts, deadline):
    width, height = page.get_size()
    if not all(math.isfinite(n) and 0 < n <= 100000 for n in (width, height)):
        raise ValueError('Unsupported page dimensions.')
    scale = min(3.5, math.sqrt(9_000_000 / (width * height)), 8000 / max(width, height))
    with closing(page.render(scale=scale, rev_byteorder=True)) as bitmap:
        # PIL can share the PDFium buffer. Make an independent writable image.
        with bitmap.to_pil() as raster:
            image = raster.convert('RGB')
    dpi = max(70, round(scale * 72))
    with ExitStack() as stack:
        stack.enter_context(image)
        aligned, angle = deskew(image, dpi)
        if aligned is not image:
            image = stack.enter_context(aligned)
        check = bool(angle) or _low_resolution(page, width, height)
        runs, blurred = _recognize(model, language, image, dpi, deadline, check)
        lines = list(_replace_words(image, runs, width, height, deadline, blurred))
        if not lines:
            return []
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
            # A family can use several different faces on a single page.
            faces = {}
            def style(edit):
                return edit['font'], edit['bold'], edit['italic']

            for edit, x, y, stretch in lines:
                face = style(edit)
                if face not in faces:
                    text = ''.join(e['text'] for e, *_ in lines if style(e) == face)
                    faces[face] = objects._load_font(target, fonts, edit, text)
                objects._write_text(target, output, edit, fonts, x, y, None, 255, stretch=stretch,
                                    prepared_font=faces[face], ocr_source=edit)
            output.gen_content()
    return [(edit['text'], edit['ocrCell']) for edit, *_ in lines]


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
        converted = {}
        try:
            with ExitStack() as stack:
                @lru_cache(maxsize=len(_LANGUAGES))
                def model(name):
                    return stack.enter_context(_model(name))

                for index in range(len(source)):
                    with closing(source[index]) as page:
                        if _scan(page):
                            accepted = _convert(page, target, model, language, fonts, deadline)
                            if accepted:
                                converted[index] = accepted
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
        for index, expected in converted.items():
            with closing(check[index]) as page:
                actual = [(item['text'], bool(item.get('ocrCell')))
                          for item in objects.inspect_page(page) if item.get('ocr')]
                if actual != expected:
                    raise ValueError('The editable OCR result could not be verified.')
    return result
