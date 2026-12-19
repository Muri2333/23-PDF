"""One local, line-oriented worker per open PDF. Edits are relative to an immutable snapshot."""
import base64
from bisect import bisect_right
from collections import defaultdict
from contextlib import closing, contextmanager, ExitStack
from io import BytesIO
import json
import math
import os
from pathlib import Path
import secrets
import sys
import tempfile

import pypdfium2 as pdfium
from pypdfium2 import raw
from PIL import Image, ImageChops, ImageOps

if __package__:
    from . import objects
else:
    import objects

MIB = 1024 * 1024
MAX_PDF = 256 * MIB
MAX_IMAGE = 24 * MIB
LAYOUT_RISK = 'View only. Editing could change the layout of this page.'


def read_limited(path, limit):
    with open(path, 'rb') as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f'Files over {limit // MIB} MB are not supported.')
    return data


def page_size(pdf, index):
    if type(index) is not int or not 0 <= index < len(pdf):
        raise ValueError('Page number is outside this document.')
    size = pdf.get_page_size(index)
    if not all(math.isfinite(x) and 0 < x <= 100000 for x in size):
        raise ValueError('Unsupported page dimensions.')
    return size


def protected(pdf):
    return raw.FPDF_GetSecurityHandlerRevision(pdf) != -1 or not raw.FPDF_GetDocPermissions(pdf) & 8


def read_only_reason(pdf):
    if protected(pdf):
        return 'Protected PDF. Editing is disabled.'
    if raw.FPDF_GetSignatureCount(pdf):
        return 'Signed PDF. Editing is disabled to protect the signature.'
    if pdf.get_formtype():
        return 'Interactive PDF forms are currently view only.'
    return None


def encode(bitmap):
    output = BytesIO()
    with bitmap.to_pil() as image:
        image.save(output, format='PNG', compress_level=2)
    return 'data:image/png;base64,' + base64.b64encode(output.getvalue()).decode('ascii')


def create_blank(width=595.276, height=841.89):
    output = BytesIO()
    with pdfium.PdfDocument.new() as doc:
        doc.new_page(width, height).close()
        doc.save(output)
    return output.getvalue()


def read_pdf_snapshot(path):
    before = file_stamp(path)
    data = read_limited(path, MAX_PDF)
    if not before or before != file_stamp(path):
        raise ValueError('The selected PDF changed while opening. Try again.')
    return data


def crop_insets(crop):
    if not isinstance(crop, dict):
        raise ValueError('Specify all four crop margins.')
    values = tuple(crop.get(key) for key in ('left', 'top', 'right', 'bottom'))
    if any(type(v) not in (int, float) or not 0 <= v < 1 for v in values):
        raise ValueError('Invalid crop margins.')
    left, top, right, bottom = values
    if left + right >= 1 or top + bottom >= 1 or not any(values):
        raise ValueError('Select a smaller, non-empty crop area.')
    return values


def proof(page):
    scale = min(2, 1280 / max(page.get_size()))
    with closing(page.render(scale=scale, rev_byteorder=True)) as bitmap:
        with bitmap.to_pil() as image:
            return image.convert('RGB')


def visibly_different(before, after):
    # Ignore small anti-aliasing/rounding differences, compare every color channel.
    if before.size != after.size:
        return True
    histogram = ImageChops.difference(before, after).histogram()
    return sum(sum(histogram[n+32:n+256]) for n in (0, 256, 512)) > 24


def regenerate_content(page):
    """Run the same PDFium operation for the layout check and the accepted copy."""
    for obj in page.get_objects(max_depth=1):
        if obj.type in (raw.FPDF_PAGEOBJ_TEXT, raw.FPDF_PAGEOBJ_IMAGE):
            obj.set_matrix(obj.get_matrix())
    page.gen_content()


class Source:
    """An immutable PDF snapshot with local page and object indices."""

    def __init__(self, data, source_path=None):
        self.source = data
        self.source_path = Path(source_path).resolve() if source_path else None
        self.unsigned = False
        self.layout_copy = False
        self.images = {}
        self.checks = {}
        self.pdf = pdfium.PdfDocument(data)
        try:
            self.read_only = read_only_reason(self.pdf)
            self.can_remove_signature = not protected(self.pdf) and raw.FPDF_GetSignatureCount(self.pdf) > 0
            if self.pdf.get_formtype():
                self.pdf.init_forms()
            if not len(self.pdf):
                raise ValueError('This PDF has no pages.')
            page_size(self.pdf, 0)
        except Exception:
            self.pdf.close()
            raise

    def info(self):
        width, height = page_size(self.pdf, 0)
        return dict(width=width, height=height, count=len(self.pdf), readOnly=self.read_only,
                    canRemoveSignature=self.can_remove_signature, unsignedCopy=self.unsigned)

    def unsigned_copy(self):
        if not self.can_remove_signature:
            raise ValueError('An unsigned copy is not available for this document.')
        if __package__:
            from .unsigned import unsigned_copy
        else:
            from unsigned import unsigned_copy
        data = unsigned_copy(self.source)
        if len(data) > MAX_PDF:
            raise ValueError('The unsigned copy exceeds the 256 MB limit.')
        copy = Source(data, self.source_path)
        try:
            if len(copy.pdf) != len(self.pdf) or raw.FPDF_GetSignatureCount(copy.pdf):
                raise ValueError('The unsigned copy could not be verified.')
            if copy.read_only:
                raise ValueError(copy.read_only)
            copy.unsigned = True
            return copy
        except Exception:
            copy.pdf.close()
            raise

    def page_restriction(self, page):
        if self.read_only:
            return self.read_only
        if page not in self.checks:
            self.checks[page] = self._check_layout(page)
        reason = self.checks[page]
        if self.layout_copy and reason == LAYOUT_RISK:
            return None
        return reason

    def _check_layout(self, page):
        # Some PDF operators (e.g. shading or custom character spacing) can be
        # lost when PDFium regenerates a content stream. Exercise that exact
        # operation on a throwaway copy before offering to edit this page.
        with pdfium.PdfDocument(self.source) as probe:
            with closing(probe[page]) as current:
                if current.get_rotation():
                    return 'Rotated pages are currently view only.'
                original = proof(current)
                regenerate_content(current)
            # Reopening matters: the still-live handle keeps the original objects.
            with closing(probe[page]) as rebuilt:
                if visibly_different(original, proof(rebuilt)):
                    return LAYOUT_RISK
        return None

    def layout_snapshot(self, page):
        if self.page_restriction(page) != LAYOUT_RISK:
            raise ValueError('This page is not eligible for a layout copy.')
        output = BytesIO()
        with pdfium.PdfDocument(self.source) as probe, pdfium.PdfDocument.new() as copy:
            with closing(probe[page]) as current:
                regenerate_content(current)
            # Import the rewritten stream into an independent one-page document.
            copy.import_pages(probe, pages=[page])
            copy.save(output, flags=raw.FPDF_NO_INCREMENTAL)
        return output.getvalue()

    def inspect(self, page):
        width, height = page_size(self.pdf, page)
        reason = self.page_restriction(page)
        items, read_text = [], []
        if not reason or reason == LAYOUT_RISK:
            with closing(self.pdf[page]) as current:
                if reason == LAYOUT_RISK:
                    read_text = [item for item in objects.inspect_page(current) if item['type'] == 'text']
                else:
                    items = objects.inspect_page(current)
        return dict(width=width, height=height, objects=items, readOnly=reason, readText=read_text,
                    canEditLayout=reason == LAYOUT_RISK)

    def image(self, path):
        data = read_limited(path, MAX_IMAGE)
        with Image.open(BytesIO(data), formats=['PNG', 'JPEG']) as im:
            if im.width * im.height > 40_000_000:
                raise ValueError('Use an image with fewer than 40 megapixels.')
            im.load()
            if im.getexif().get(274, 1) != 1:
                im = ImageOps.exif_transpose(im)
                buf = BytesIO()
                im.save(buf, format='PNG')
                data = buf.getvalue()
            width, height = im.size
        if sum(map(len, self.images.values())) + len(data) > 128 * MIB:
            raise ValueError('This document has reached the limit for imported images.')
        asset_id = secrets.token_hex(12)
        self.images[asset_id] = data
        return dict(assetId=asset_id, width=width, height=height)

    @contextmanager
    def edited(self, edits, verify=False, font_sources=None):
        if not edits:
            yield self.pdf
            return
        if self.read_only:
            raise ValueError(self.read_only)
        groups = defaultdict(list)
        for edit in edits:
            page_size(self.pdf, edit['page'])
            groups[edit['page']].append(edit)
        with pdfium.PdfDocument(self.source) as doc:
            fonts = {}
            try:
                for page, changes in groups.items():
                    reason = self.page_restriction(page)
                    if reason:
                        raise ValueError(reason)
                    with closing(doc[page]) as current:
                        objects.apply_edits(doc, current, changes, self.images, fonts, font_sources)
                        if verify and not self._verify_reopened_layout:
                            expected = proof(current)
                    if verify and not self._verify_reopened_layout:
                        with closing(doc[page]) as reloaded:
                            if visibly_different(expected, proof(reloaded)):
                                raise ValueError(f'Page {page + 1} changed during PDF conversion. Save cancelled.')
                yield doc
            finally:
                objects.close_fonts(fonts)

    def render(self, page, scale, edits, thumbnail=False, font_sources=None):
        width, height = page_size(self.pdf, page)
        if not 0 < scale <= 12:
            raise ValueError('Invalid zoom level.')
        # Enforce raster limits independently of the window dimensions.
        pixels = 130_000 if thumbnail else 12_000_000
        scale = min(scale, math.sqrt(pixels / (width * height)), 12000 / max(width, height))
        with self.edited(edits, font_sources=font_sources) as doc:
            with closing(doc[page]) as current:
                with closing(current.render(scale=scale, rev_byteorder=True)) as bitmap:
                    return encode(bitmap)

    def with_edits(self, edits):
        if not edits:
            return self.source
        with self.edited(edits, verify=True) as doc:
            output = BytesIO()
            doc.save(output, flags=raw.FPDF_NO_INCREMENTAL)
            if self._verify_reopened_layout:
                # The editor renders the reopened stream. Check that exact
                # preview against the bytes written to the working copy.
                with closing(doc[0]) as preview, pdfium.PdfDocument(output.getvalue()) as saved:
                    with closing(saved[0]) as page:
                        if visibly_different(proof(preview), proof(page)):
                            raise ValueError('Page 1 changed during PDF conversion. Save cancelled.')
            return output.getvalue()

    @property
    def _verify_reopened_layout(self):
        # Only the accepted single-page snapshot may still change when its
        # stream is regenerated. All other pages keep the strict live check.
        return self.layout_copy and self.checks.get(0) == LAYOUT_RISK


class Document:
    """Keep stable page IDs even when the editor removes pages or undoes an append."""

    def __init__(self, base):
        self.base = base
        self.sources = [base]
        self.starts = [0]
        self.count = len(base.pdf)
        self.total_size = len(base.source)
        self.comparison = None

    def close(self):
        self.compare_close()
        for source in self.sources:
            source.pdf.close()

    def require_editable(self):
        if self.base.read_only:
            raise ValueError(self.base.read_only)

    def append(self, path):
        self.require_editable()
        path = Path(path)
        return self._add_source(read_pdf_snapshot(path), path)

    def _add_source(self, data, path=None, expected_sizes=None, *, layout_copy=False):
        if self.total_size + len(data) > MAX_PDF:
            raise ValueError('The combined PDF sources exceed the 256 MB limit.')
        source = Source(data, path)
        try:
            if source.read_only:
                if source.can_remove_signature:
                    raise ValueError('Open the signed PDF and save an unsigned copy before adding it.')
                raise ValueError('Cannot add this PDF. ' + source.read_only)
            count = len(source.pdf)
            if expected_sizes is not None and count != len(expected_sizes):
                raise ValueError('Page count changed during conversion.')
            if layout_copy:
                if count != 1:
                    raise ValueError('A layout copy must contain exactly one page.')
                source.layout_copy = True
                restriction = source.page_restriction(0)
                if restriction:
                    raise ValueError(restriction)
            for index in range(count):
                actual = page_size(source.pdf, index)
                if expected_sizes is not None and any(
                        abs(a-b) >= .1 for a, b in zip(expected_sizes[index], actual)):
                    raise ValueError('Unable to verify the converted page dimensions.')
        except Exception:
            source.pdf.close()
            raise
        start = self.count
        source.images = self.base.images
        self.sources.append(source)
        self.starts.append(start)
        self.count += count
        self.total_size += len(data)
        return dict(start=start, count=count)

    def locate(self, page):
        if type(page) is not int or not 0 <= page < self.count:
            raise ValueError('Page number is outside this document.')
        index = bisect_right(self.starts, page) - 1
        return self.sources[index], page - self.starts[index]

    def inspect(self, page):
        source, index = self.locate(page)
        return source.inspect(index)

    def _page_input(self, page, edits):
        source, index = self.locate(page)
        changes = [dict(edit, page=index) for edit in edits if edit['page'] == page]
        return source, index, changes

    def render(self, page, scale, edits, thumbnail=False, with_font_info=False):
        source, index, changes = self._page_input(page, edits)
        if not with_font_info:
            return source.render(index, scale, changes, thumbnail)
        # Only the editor requests per-object feedback. Saving and ordinary
        # renders still fail the whole batch on any unsupported replacement.
        fonts = {}
        try:
            src = source.render(index, scale, changes, thumbnail, fonts)
        except objects.TextPreviewError as error:
            return dict(error=str(error)[:300], objectId=error.object_id)
        return dict(src=src, fonts=fonts)

    def compare_open(self, path):
        path = Path(path)
        candidate = Source(read_pdf_snapshot(path), path)
        self.compare_close()
        self.comparison = candidate
        return dict(count=len(candidate.pdf))

    def compare_close(self):
        if self.comparison is not None:
            self.comparison.pdf.close()
            self.comparison = None
        return True

    def compare_page(self, page, other_page, edits, summary=False):
        if not self.comparison:
            raise ValueError('Choose another PDF to compare first.')
        if __package__:
            from .compare import compare_pages
        else:
            from compare import compare_pages
        with ExitStack() as stack:
            left = right = None
            if page is not None:
                source, index, changes = self._page_input(page, edits)
                page_size(source.pdf, index)
                doc = stack.enter_context(source.edited(changes))
                left = stack.enter_context(closing(doc[index]))
            if other_page is not None:
                other = self.comparison.pdf
                page_size(other, other_page)
                right = stack.enter_context(closing(other[other_page]))
            return compare_pages(left, right, summary)

    def _check_order(self, order):
        if not isinstance(order, list) or not order or len(order) > self.count:
            raise ValueError('Choose one or more pages from this document.')
        if any(type(page) is not int or not 0 <= page < self.count for page in order):
            raise ValueError('Page number is outside this document.')
        if len(set(order)) != len(order):
            raise ValueError('Choose each page only once.')

    def derive(self, kind, order, edits, *, angle=None, crop=None, language='auto'):
        """Freeze edits into new immutable page IDs, leaving originals available for undo."""
        self.require_editable()
        self._check_order(order)
        if kind == 'layoutCopy':
            if len(order) != 1 or edits != [] or angle is not None or crop is not None:
                raise ValueError('Choose one unedited page for the layout copy.')
            source, index = self.locate(order[0])
            size = page_size(source.pdf, index)
            return self._add_source(source.layout_snapshot(index), expected_sizes=[size], layout_copy=True)
        if kind not in ('duplicate', 'rotate', 'crop', 'blank', 'ocr'):
            raise ValueError('Unknown page operation.')
        if kind == 'rotate' and (type(angle) is not int or angle not in (90, 180, 270)):
            raise ValueError('Choose a 90, 180 or 270 degree rotation.')
        if kind == 'ocr':
            if __package__:
                from .ocr import ocr_document, validate_language
            else:
                from ocr import ocr_document, validate_language
            validate_language(language)
        insets = crop_insets(crop) if kind == 'crop' else None
        rotation = angle if kind == 'rotate' else None
        sizes = []
        for page in order:
            source, index = self.locate(page)
            width, height = page_size(source.pdf, index)
            if kind == 'blank':
                return self._add_source(create_blank(width, height), expected_sizes=[(width, height)])
            if rotation in (90, 270):
                width, height = height, width
            if insets:
                width *= 1 - insets[0] - insets[2]
                height *= 1 - insets[1] - insets[3]
                if min(width, height) < 1:
                    raise ValueError('Leave at least one point on each side of the cropped page.')
            sizes.append((width, height))
        data = self.compose(order, edits, extract=True, angle=rotation, insets=insets)
        if kind == 'ocr':
            data = ocr_document(data, language)
        return self._add_source(data, expected_sizes=sizes)

    def compose(self, order, edits, extract=False, *, angle=None, insets=None):
        self.require_editable()
        self._check_order(order)
        selected = set(order)
        groups = defaultdict(list)
        for page in order:
            source, index = self.locate(page)
            groups[source].append(index)
        changes = defaultdict(list)
        for edit in edits:
            page = edit['page']
            source, index = self.locate(page)
            if page in selected:
                changes[source].append(dict(edit, page=index))

        # Preserve the original file and catalog on ordinary content-only saves,
        # including an append followed by Undo.
        if not extract and not angle and not insets and order == list(range(len(self.base.pdf))):
            data = self.base.with_edits(changes[self.base])
        else:
            if __package__:
                from .pages import assemble
            else:
                from pages import assemble
            parts = ((source.with_edits(changes[source]), groups[source], start)
                     for source, start in zip(self.sources, self.starts) if source in groups)
            data = assemble(parts, order, keep_metadata=not extract, angle=angle, insets=insets)
        if len(data) > MAX_PDF:
            raise ValueError('The edited document exceeds the 256 MB limit.')
        return data

    def validate(self, data, order, edits):
        with pdfium.PdfDocument(data) as check:
            if raw.FPDF_GetSignatureCount(check):
                raise ValueError('This copy still contains a digital signature. Save cancelled.')
            if len(check) != len(order):
                raise ValueError('Page count changed during save.')
            probe = {order[0], *(e['page'] for e in edits)}
            for index, page in enumerate(order):
                source, local = self.locate(page)
                expected = page_size(source.pdf, local)
                actual = page_size(check, index)
                if any(abs(a-b) >= .1 for a, b in zip(expected, actual)):
                    raise ValueError('Page size changed during save.')
                if page in probe:
                    with closing(check[index]) as current:
                        current.render(scale=min(1, 160 / max(actual))).close()

    def extract(self, order, edits):
        data = self.compose(order, edits, extract=True)
        self.validate(data, order, edits)
        return base64.b64encode(data).decode('ascii')

    def save(self, path, edits, order, *, export=False):
        self.require_editable()
        destination = Path(path)
        if destination.suffix.lower() != '.pdf':
            raise ValueError('Choose a .pdf file.')

        def matches(source):
            return source and (destination.resolve() == source or (
                destination.exists() and source.exists() and destination.samefile(source)))

        if self.base.unsigned and matches(self.base.source_path):
            raise ValueError('Choose a new file to keep the signed original unchanged.')
        if (export or any(s.layout_copy for s in self.sources)) and matches(self.base.source_path):
            raise ValueError('Choose another file to keep the source PDF unchanged.')
        if self.comparison and matches(self.comparison.source_path):
            raise ValueError('Choose another file to keep the comparison PDF unchanged.')
        if not matches(self.base.source_path) and any(matches(s.source_path) for s in self.sources[1:]):
            raise ValueError('Choose another file to keep the added PDF unchanged.')
        previous = file_stamp(destination)
        data = self.compose(order, edits, extract=export)
        # Validate the bytes read back from disk, including the changed page streams.
        fd, temp = tempfile.mkstemp(dir=destination.parent, prefix='.23-pdf-', suffix='.tmp')
        try:
            with os.fdopen(fd, 'wb') as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            self.validate(temp, order, edits)
            if previous != file_stamp(destination):
                raise ValueError('The destination changed. Use Save As to choose a different file.')
            os.replace(temp, destination)
        finally:
            Path(temp).unlink(missing_ok=True)
        return True


def file_stamp(path):
    try:
        stat = path.stat()
        return stat.st_ino, stat.st_mtime_ns, stat.st_size
    except FileNotFoundError:
        return None


def read_snapshot(encoded):
    if not isinstance(encoded, str) or len(encoded) > 4 * ((MAX_PDF + 2) // 3):
        raise ValueError('Invalid PDF copy or size over 256 MB.')
    data = base64.b64decode(encoded, validate=True)
    if not data or len(data) > MAX_PDF:
        raise ValueError('Invalid PDF copy or size over 256 MB.')
    return data


def main():
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    document = None
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            request_id = request['id']
            op = request['op']
            if op in ('open', 'blank', 'openBytes'):
                if op == 'open':
                    source = Source(read_limited(request['path'], MAX_PDF), request['path'])
                elif op == 'openBytes':
                    source = Source(read_snapshot(request['data']))
                    if source.read_only:
                        source.pdf.close()
                        raise ValueError(source.read_only)
                else:
                    source = Source(create_blank())
                if document:
                    document.close()
                document = Document(source)
                result = document.base.info()
            elif not document:
                raise ValueError('Open a PDF first.')
            elif op == 'unsignedCopy':
                new = document.base.unsigned_copy()
                document.close()
                document = Document(new)
                result = document.base.info()
            elif op == 'append':
                result = document.append(request['path'])
            elif op == 'derive':
                result = document.derive(request['kind'], request['order'], request['edits'],
                                         angle=request.get('angle'), crop=request.get('crop'),
                                         language=request.get('language', 'auto'))
            elif op == 'compareOpen':
                result = document.compare_open(request['path'])
            elif op == 'comparePage':
                result = document.compare_page(request['page'], request['otherPage'],
                                               request.get('edits', []), request.get('summary') is True)
            elif op == 'compareClose':
                result = document.compare_close()
            elif op == 'export':
                result = document.save(request['path'], request['edits'], request['order'], export=True)
            elif op == 'extract':
                result = document.extract(request['order'], request['edits'])
            elif op == 'inspect':
                result = document.inspect(request['page'])
            elif op == 'render':
                result = document.render(request['page'], request['scale'], request['edits'],
                                         request.get('thumbnail', False), request.get('withFontInfo') is True)
            elif op == 'image':
                result = document.base.image(request['path'])
            elif op == 'save':
                order = request['order'] if 'order' in request else list(range(document.count))
                result = document.save(request['path'], request['edits'], order)
            else:
                raise ValueError('Unknown operation.')
            message = json.dumps(dict(id=request_id, ok=True, result=result), allow_nan=False)
        except Exception as error:
            if isinstance(error, pdfium.PdfiumError):
                reason = 'Cannot process the PDF. Check whether it is damaged or password protected.'
            elif isinstance(error, OSError):
                reason = 'Could not read or write this file. Check the format, permissions and free space.'
            elif isinstance(error, ValueError):
                reason = str(error)[:300]
            else:
                reason = 'Unable to complete this change. Try another file or undo the last change.'
            message = json.dumps(dict(id=request_id, ok=False, error=reason))
        print(message, flush=True)
        line = request = source = new = message = result = None
    if document:
        document.close()


if __name__ == '__main__':
    main()
