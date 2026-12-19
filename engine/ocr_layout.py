"""Resolve scan geometry in raster coordinates before fitting editable PDF text."""

from bisect import bisect_left
from statistics import median


def trim_box(gray, box, *, blurred=False):
    """Remove excess whitespace in OCR bounds, particularly single-word cells."""
    x, y, r, b = box
    if not (0 <= x < r <= gray.width and 0 <= y < b <= gray.height):
        return box
    with gray.crop(box) as patch:
        low, high = patch.getextrema()
        if high - low < 14:
            return box
        mid = (low + high) // 2
        dark = sum(patch.histogram()[:mid+1]) < patch.width*patch.height/2
        cutoff = mid if blurred else low + (high-low) * (.8 if dark else .2)
        ink = patch.point([255 * (v <= cutoff if dark else v >= cutoff) for v in range(256)])
        if blurred:
            # Upscaled boxes sometimes capture the descender on the row
            # above. Ignore edge fragments separated by a band of paper.
            rows = bytes(ink.getprojection()[1])
            extent = len(rows) // 4
            for start, edge in ((0, rows[:extent]), (len(rows)-extent, rows[-extent:])):
                gap = edge.find(b'\0\0\0')
                if gap >= 0:
                    boundary = start + gap
                    area = (0, 0, ink.width, boundary) if not start else (0, boundary, ink.width, ink.height)
                    ink.paste(0, area)
        tight = ink.getbbox()
    if not tight:
        return box
    left, top, right, bottom = tight
    if right-left < .5*(r-x) or bottom-top < (.3 if blurred else .45)*(b-y):
        return box
    # Keep small antialiasing margins as reported by the recognizer.
    return (x + (left if left > 2 else 0), y + (top if top > 2 else 0),
            x+right if r-x-right > 2 else r, y+bottom if b-y-bottom > 2 else b)


def _rows(runs):
    tokens = sorted(((box[1]+box[3])/2, box[0], i, text, box)
                    for i, words in enumerate(runs) for text, box in words)
    row = []
    for middle, x, i, text, box in tokens:
        if row and middle - center > .53 * height:
            yield sorted(row)
            row = []
        if not row:
            center, height = middle, box[3]-box[1]
        row.append((x, i, text, box))
    if row:
        yield sorted(row)


def layout_runs(runs):
    """Split aligned tab stops and mark table rows without joining page columns.

    Preserve the engine's block order for prose. Short neighboring rows with
    recurring gaps are emitted left to right, even for column-first input.
    """
    rows = list(_rows(runs))
    heights, gaps = [], []
    for row in rows:
        h = median(box[3]-box[1] for _, _, _, box in row)
        heights.append(h)
        gaps.append([(row[j][0], j) for j in range(1, len(row))
                     if row[j][0] - row[j-1][3][2] >= .78*h])

    ordered = []
    table_start = None
    for i, row in enumerate(rows):
        h = heights[i]
        stops = set()
        for k in (i-1, i+1):
            if not 0 <= k < len(rows) or not gaps[k]:
                continue
            if abs(rows[k][0][3][1]-row[0][3][1]) > 4*max(h, heights[k]):
                continue
            for x, j in gaps[i]:
                n = bisect_left(gaps[k], (x-.65*h,))
                if n < len(gaps[k]) and abs(gaps[k][n][0]-x) <= .65*h:
                    stops.add(j)
        # Two densely filled columns with aligned margins usually contain
        # paragraphs. A single header line should not bind the columns.
        cell = bool(stops) and (len(row) <= 4*(len(stops)+1) or
                                any(any(c.isdigit() for c in token[2]) for token in row))
        if not cell:
            stops.clear()
            table_start = None
        elif table_start is None:
            table_start = min(token[1] for token in row)
        for j, (x, run, text, box) in enumerate(row):
            if j == 0 or j in stops or run != row[j-1][1]:
                words = []
                ordered.append((table_start if cell else run, words, cell))
            words.append((text, box))
    for _, words, cell in sorted(ordered, key=lambda value: value[0]):
        yield words, cell
