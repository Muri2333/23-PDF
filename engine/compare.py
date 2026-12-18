"""Visual comparison of two displayed pages at the same physical scale."""
from base64 import b64encode
from contextlib import closing
from io import BytesIO

from PIL import Image, ImageChops, ImageFilter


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
    if not changed:
        result['diff'] = result['right']
        return result

    # Expand only the highlight, not the measured change. Keep the underlying
    # text legible by tinting the page and emphasizing removed ink in red.
    marked = canvas(right if right is not None else left, size).copy()
    halo = mask.filter(ImageFilter.MaxFilter(7))
    marked.paste('#ff3850', mask=halo.point(lambda x: x * .28))
    if left is not None and right is not None:
        marked.paste('#c20026', mask=mask.point(lambda x: x * .76))
    result['diff'] = encode_image(marked)
    return result
