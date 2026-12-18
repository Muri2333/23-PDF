"""Assemble selected pages without rasterizing them or cloning a source catalog."""

from io import BytesIO

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DictionaryObject, RectangleObject


def crop_page(page, insets):
    """Map visual margins back to the unrotated PDF coordinate system."""
    # CropBox may be outside MediaBox. Match PDFium's visible intersection.
    media, crop = page.mediabox, page.cropbox
    x0, y0 = max(media.left, crop.left), max(media.bottom, crop.bottom)
    x1, y1 = min(media.right, crop.right), min(media.top, crop.top)
    width, height = x1 - x0, y1 - y0
    rotation = page.rotation % 360
    if rotation % 90 or width <= 0 or height <= 0:
        raise ValueError('Unsupported page geometry for cropping.')
    offset = rotation // 90
    left, top, right, bottom = insets[offset:] + insets[:offset]
    # Keep the original media and content streams. Cropping is reversible
    # clipping and cannot be used to redact underlying text or images.
    page.cropbox = RectangleObject((x0 + width * left, y0 + height * bottom,
                                    x1 - width * right, y1 - height * top))


def assemble(parts, order, *, keep_metadata, angle=None, insets=None):
    writer = PdfWriter()
    imported = []
    for data, indices, start in parts:
        reader = PdfReader(BytesIO(data))
        if reader.is_encrypted:
            raise ValueError('A protected PDF cannot be added to this document.')
        if start == 0 and keep_metadata and reader.metadata:
            writer.add_metadata({key: value for key, value in reader.metadata.items()
                                 if isinstance(value, str)})
        # One import per source keeps cross-page links and bookmarks pointing
        # to the right indirect objects even when the sources are interleaved.
        writer.append(reader, pages=indices, excluded_fields=['/B'])
        imported.extend(start + index for index in indices)

    # A new writer builds a flat page tree. Reorder references, never streams.
    kids = writer.root_object['/Pages']['/Kids']
    if len(kids) != len(imported) or any(ref.get_object().get('/Type') != '/Page' for ref in kids):
        raise ValueError('The selected pages could not be assembled.')
    pages = dict(zip(imported, kids))
    if angle or insets:
        for ref in kids:
            page = ref.get_object()
            if angle:
                page.rotate(angle)
            if insets:
                crop_page(page, insets)
    kids[:] = [pages[page] for page in order]
    # All input sources were checked for interactive forms before import.
    # Retaining an empty form catalog makes PDFium treat the result as read-only.
    writer.root_object.pop('/AcroForm', None)
    writer.compress_identical_objects(remove_duplicates=False, remove_unreferenced=True)
    # An unusual annotation or other custom reference may point at an omitted
    # page outside the visible page tree. Never include that page silently.
    if sum(isinstance(obj, DictionaryObject) and obj.get('/Type') == '/Page'
           for obj in writer._objects) != len(order):
        raise ValueError('This selection still references another page. Choose a different set of pages.')
    output = BytesIO()
    writer.write(output)
    return output.getvalue()
