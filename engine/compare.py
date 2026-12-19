"""Visual comparison of two displayed pages at the same physical scale."""
from base64 import b64encode
from contextlib import closing
from io import BytesIO

from PIL import Image, ImageChops, ImageDraw, ImageFilter


def raster(page, scale):
    if page is None:
        return None
    with closing(page.render(scale=scale, rev_byteorder=True, draw_annots=True)) as bitmap:
        with bitmap.to_pil() as image:
            return image.convert('RGB')


def encode_image(image):
    if image is None:
        return None
    output = BytesIO()
    image.save(output, format='PNG', compress_level=2)
    return 'data:image/png;base64,' + b64encode(output.getvalue()).decode('ascii')


def canvas(image, size):
    if image.size == size:
        return image
    padded = Image.new('RGB', size, '#d6dce1')
    padded.paste(image, (0, 0))
    return padded


def difference(left, right, size):
    if left is None or right is None:
        return Image.new('L', size, 255)
    # Check every channel, including changes between similarly bright colors.
    a, b = canvas(left, size), canvas(right, size)
    red, green, blue = ImageChops.difference(a, b).split()
    delta = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    mask = delta.point(lambda x: 255 if x >= 12 else 0)
    if left.size != right.size:
        # Always mark the missing portion, even if it matches the padding.
        for image in (left, right):
            mask.paste(255, (min(left.width, right.width), 0, image.width, image.height))
            mask.paste(255, (0, min(left.height, right.height), image.width, image.height))
    return mask


def spans(projection, gap):
    """Yield half-open intervals, joining changes separated by at most gap pixels."""
    start = end = None
    for index, occupied in enumerate(projection):
        if not occupied:
            continue
        if start is None:
            start = index
        elif index - end > gap:
            yield start, end
            start = index
        end = index + 1
    if start is not None:
        yield start, end


def outline_changes(image, mask):
    # Pillow computes occupied rows and columns in native code. Keep separate
    # changes on a line distinct without scanning individual pixels in Python.
    width, height = mask.size
    margin = max(5, round(max(mask.size) / 160))
    stroke = max(2, margin // 3)
    borders = Image.new('L', mask.size)
    draw = ImageDraw.Draw(borders)
    for top, bottom in spans(mask.getprojection()[1], 2 * margin):
        columns, _ = mask.crop((0, top, width, bottom)).getprojection()
        # A matching letter inside a changed word should not split its frame.
        # Cap the gap for tall graphics so distant columns stay independent.
        gap = max(2 * margin, min(bottom - top, 12 * margin))
        for left, right in spans(columns, gap):
            box = (max(0, left - margin), max(0, top - margin),
                   min(width, right + margin) - 1, min(height, bottom + margin) - 1)
            draw.rectangle(box, outline=255, width=stroke)

    # Fade the frame over high-contrast strokes, including light lettering
    # inside a dark figure on an otherwise white page.
    luminance = image.convert('L')
    backdrop = luminance.filter(ImageFilter.BoxBlur(2 * margin))
    contrast = ImageChops.difference(luminance, backdrop)
    paper = contrast.point(lambda value: min(255, max(0, (160 - value) * 2)))
    marked = image.copy()
    marked.paste('#e21b44', mask=ImageChops.darker(borders, paper))
    return marked


def compare_pages(first, second, summary=False):
    pages = [page for page in (first, second) if page is not None]
    if not pages:
        raise ValueError('Select a page in at least one document.')
    scale = min(3, 1600 / max(max(page.get_size()) for page in pages))
    left, right = raster(first, scale), raster(second, scale)
    images = [image for image in (left, right) if image is not None]
    size = max(image.width for image in images), max(image.height for image in images)
    mask = difference(left, right, size)
    changed = mask.histogram()[255]
    percent = changed * 100 / (size[0] * size[1])
    result = dict(changed=bool(changed), percent=round(percent, 5))
    if summary:
        return result

    result.update(left=encode_image(left), right=encode_image(right))
    if not changed or left is None or right is None:
        result['diff'] = result['right'] or result['left']
        return result

    # The optional pixel view uses precisely the thresholded mask counted
    # above. Padding and outlines are for presentation only.
    base = canvas(right, size)
    result['diff'] = encode_image(outline_changes(base, mask))
    marked = base.copy()
    marked.paste('#c20026', mask=mask.point(lambda value: value * .76))
    result['pixels'] = encode_image(marked)
    return result
