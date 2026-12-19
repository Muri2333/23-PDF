"""Bounded scan cleanup for the local OCR engine."""

from math import ceil, radians, sin, tan

from PIL import Image, ImageChops, ImageFilter, ImageOps, ImageStat


def _tones(gray):
    """Ignore isolated dust and scanner noise when finding the ink and paper."""
    histogram = gray.histogram()
    count = sum(histogram)

    def percentile(rank):
        for value, pixels in enumerate(histogram):
            rank -= pixels
            if rank < 0:
                return value
        return 255

    tail = count // 1000
    return percentile(tail), percentile(count // 2), percentile(count - tail - 1)


def _skew(gray):
    low, mid, high = _tones(gray)
    if high - low < 18:
        return 0.0
    threshold = (low + high) // 2
    ink = gray.point([255 * ((value <= threshold) == (mid > threshold)) for value in range(256)])
    w, h = ink.size
    if not 0.001 < ink.histogram()[255] / (w * h) < 0.25:
        return 0.0

    # Project vertical letter edges onto rows. Horizontal rules contribute
    # almost no edges, while each line of text produces a distinct band.
    edges = ImageChops.difference(ink, ImageChops.offset(ink, 1, 0))
    padding = ceil(w * 0.06)
    size = w, h + 2 * padding

    def project(tenths, mask=edges):
        slope = tan(radians(tenths / 10))
        matrix = (1, 0, 0, slope, 1, -padding - slope * w / 2)
        rows = mask.transform(size, Image.Transform.AFFINE, matrix)
        return rows.resize((1, size[1]), Image.Resampling.BOX).tobytes()

    def score(profile):
        return sum(x * x for x in profile) + 2 * sum(
            (x - y) ** 2 for x, y in zip(profile, profile[1:]))

    coarse = {a: score(project(a)) for a in range(-55, 56, 5)}
    peak = max(coarse, key=coarse.get)
    if not peak or abs(peak) > 50:
        return 0.0
    fine = {a: score(project(a)) for a in range(peak - 4, peak + 5)}
    best = max(fine, key=fine.get)
    other = max(s for a, s in coarse.items() if abs(a - best) >= 10)
    if (not 3 <= abs(best) <= 50 or fine[best] < 1.1 * coarse[0]
            or fine[best] < 1.06 * other):
        return 0.0

    # Require repeated text-like bands with blank rows between them. In a
    # grid, vertical edges also vanish at each rule but the row remains inked.
    profile = project(best)
    minimum = max(ceil(255 * 20 / w), max(profile) // 4)
    bands = length = consecutive = 0
    for density, coverage in zip(profile, project(best, ink)):
        consecutive = consecutive + 1 if density >= minimum and coverage < 96 else 0
        length = max(length, consecutive)
        if coverage <= 2:
            if 3 <= length <= h / 6:
                bands += 1
            length = 0
    return best / 10 if bands >= 2 else 0.0


def _paper(image, angle):
    """Only rotate if all areas that could leave the page are blank paper."""
    w, h = image.size
    factor = abs(sin(radians(angle))) / 2
    x, y = ceil(h * factor) + 2, ceil(w * factor) + 2
    if 2 * x >= w or 2 * y >= h:
        return None
    paper = tuple(ImageStat.Stat(image.crop((0, 0, x, y))).median)
    for box in ((0, 0, w, y), (0, h - y, w, h), (0, y, x, h - y), (w - x, y, w, h - y)):
        extrema = image.crop(box).getextrema()
        if any(low < c - 12 or high > c + 12 for (low, high), c in zip(extrema, paper)):
            return None
    return paper


def deskew(image, dpi):
    """Return a same-size RGB scan and the applied correction in degrees.

    Positive angles are counterclockwise. Return the original object when
    alignment or paper margins are uncertain.
    """
    if image.mode != "RGB" or min(image.size) < 120:
        return image, 0.0
    with image.convert("L") as gray:
        gray.thumbnail((1000, 1200), Image.Resampling.BOX)
        angle = _skew(gray)
    if angle:
        paper = _paper(image, angle)
        if paper is not None:
            return image.rotate(angle, Image.Resampling.BICUBIC, fillcolor=paper), angle
    return image, 0.0


def improve(image, dpi):
    """Return a same-size, contrast-stretched L image for recognition only."""
    gray = image.convert("L")
    low, mid, high = _tones(gray)
    if high - low < 12:
        return gray
    invert = mid < (low + high) / 2
    scale = 255 / (high - low)
    lut = [round((high - x if invert else x - low) * scale) for x in range(256)]
    with gray, gray.point(lut) as normalized:
        return normalized.filter(ImageFilter.UnsharpMask(
            radius=max(1, min(2, dpi / 125)), percent=150 if dpi < 150 else 115, threshold=3))


def reduce_blur(image):
    """Suppress interpolation artifacts in enlarged scans, for OCR only."""
    # A 252 dpi page render can stretch a 70–100 dpi scan several times.
    # Resample before sharpening so the filter acts on whole strokes.
    size = tuple(max(1, round(side * 3 / 8)) for side in image.size)
    with image.convert("L") as gray, ImageOps.autocontrast(gray, cutoff=.13) as normalized:
        with normalized.resize(size, Image.Resampling.LANCZOS) as small:
            return small.filter(ImageFilter.UnsharpMask(radius=2.5, percent=330, threshold=1))
