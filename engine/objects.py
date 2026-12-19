"""Inspect and edit top-level PDFium objects in visible, top-left page coordinates.

IDs are indices in the *original* page. Each batch must start from a fresh copy
of that page, so a preview and a save execute exactly the same operations.
"""

import ctypes
import io
import math
import os
import re
import unicodedata
from contextlib import closing
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import pypdfium2 as pdfium
import pypdfium2.raw as raw
from fontTools import subset
from fontTools.ttLib import TTFont
from PIL import Image, ImageOps
if __package__:
    from .local_fonts import find_exact_font, JAPANESE_FACE, japanese_font
else:
    from local_fonts import find_exact_font, JAPANESE_FACE, japanese_font


# Only resolve known local fonts. Never interpret a document font as a path.
_FONTS = {
    "Arial": ("arial", "arialbd", "ariali", "arialbi"),
    "Times New Roman": ("times", "timesbd", "timesi", "timesbi"),
    "Courier New": ("cour", "courbd", "couri", "courbi"),
    "Calibri": ("calibri", "calibrib", "calibrii", "calibriz"),
    "Segoe UI": ("segoeui", "segoeuib", "segoeuii", "segoeuiz"),
    "Georgia": ("georgia", "georgiab", "georgiai", "georgiaz"),
}
_FAMILY_NAMES = {"times": "Times New Roman", "courier": "Courier New", "bizudgothic": JAPANESE_FACE,
                 "calibri": "Calibri", "segoeui": "Segoe UI", "georgia": "Georgia"}
_STYLE = ("font", "size", "bold", "italic")
_LATIN = (frozenset(range(32, 127)) | frozenset(range(160, 592))
          | frozenset(range(0x2010, 0x2027)) | {0x20AC})


@dataclass
class _Group:
    index: int
    data: dict
    parts: list
    alpha: int = 255


_OCR_TAGS = {b"23PDFLine": {"ocr": True}, b"23PDFCell": {"ocr": True, "ocrCell": True}}


def _ocr_attributes(obj):
    """Read only our own short, non-executable marked-content labels."""
    for i in range(min(raw.FPDFPageObj_CountMarks(obj), 16)):
        mark = raw.FPDFPageObj_GetMark(obj, i)
        length = ctypes.c_ulong()
        name = (ctypes.c_ushort * 16)()
        if mark and raw.FPDFPageObjMark_GetName(mark, name, ctypes.sizeof(name), length):
            if 2 <= length.value <= ctypes.sizeof(name):
                label = bytes(name)[:length.value].decode("utf-16-le", "replace").rstrip("\x00")
                attributes = _OCR_TAGS.get(label.encode("utf-8"))
                if attributes:
                    return attributes
    return {}


def _mark_ocr(obj, source):
    if source and source.get("ocr"):
        label = b"23PDFCell" if source.get("ocrCell") else b"23PDFLine"
        if not raw.FPDFPageObj_AddMark(obj, label):
            raise ValueError("The editable OCR result could not be verified.")


def _text_group(index, obj, matrix, left, top, right):
    if matrix.a <= 0 or matrix.d <= 0:
        return
    if raw.FPDFTextObj_GetTextRenderMode(obj) not in (
            raw.FPDF_TEXTRENDERMODE_FILL, raw.FPDF_TEXTRENDERMODE_FILL_STROKE):
        return
    channels = [ctypes.c_uint() for _ in range(4)]
    if not raw.FPDFPageObj_GetFillColor(obj, *channels):
        return
    r, g, b, alpha = (c.value for c in channels)
    size = round(obj.get_font_size() * matrix.d, 4)
    if not alpha or not 0.1 <= size <= 4096:
        return
    text = obj.extract().rstrip("\r\n")
    if not text.strip() or "\x00" in text or "\ufffd" in text:
        return

    font = obj.get_font()
    if not font.raw:
        return
    name = re.sub(r"^[A-Z]{6}\+", "", font.get_base_name())[:128]
    key = name.lower().replace(" ", "")
    family = next((f for prefix, f in _FAMILY_NAMES.items() if key.startswith(prefix)), "Arial")
    flags = raw.FPDFFont_GetFlags(font)
    bold = raw.FPDFFont_GetWeight(font) >= 600 or any(s in key for s in ("bold", "black", "heavy"))
    italic = (flags >= 0 and bool(flags & 64)) or "italic" in key or "oblique" in key
    baseline, height = size * 0.92, size * 1.2
    return _Group(index, {
        "id": f"t{index}", "type": "text", "text": text,
        "x": matrix.e - left, "y": top - matrix.f - baseline,
        "w": max(right - matrix.e, size * 0.15), "h": height,
        "font": family, "originalFont": name, "size": size, "bold": bold,
        "useOriginal": True, "originalFamily": font.get_family_name()[:128],
        "italic": italic, "color": f"#{r:02x}{g:02x}{b:02x}",
        "baseline": baseline, "lineHeight": height, **_ocr_attributes(obj),
    }, [obj], alpha)


def _merge(previous, current):
    """Join adjacent runs from the same line without merging table columns."""
    a, b = previous.data, current.data
    if a["type"] != "text" or b["type"] != "text" or previous.alpha != current.alpha:
        return False
    # OCR runs already carry line or cell boundaries from image analysis.
    if a.get("ocr") or b.get("ocr"):
        return False
    if previous.index + len(previous.parts) != current.index:
        return False
    if any(a[k] != b[k] for k in (*_STYLE, "color", "originalFont")):
        return False
    gap = b["x"] - a["x"] - a["w"]
    if abs(a["y"] - b["y"]) > 0.04 * a["size"] or not -0.15 * a["size"] < gap < 0.72 * a["size"]:
        return False
    if gap > 0.22 * a["size"] and not a["text"].endswith(" ") and not b["text"].startswith(" "):
        a["text"] += " "
    a["text"] += b["text"]
    a["w"] = max(a["w"], b["x"] + b["w"] - a["x"])
    previous.parts.extend(current.parts)
    return True


def _groups(page):
    if page.get_rotation():
        return []
    left, bottom, right, top = page.get_bbox()
    groups = []
    tp = page.get_textpage()
    try:
        for index, obj in enumerate(page.get_objects(max_depth=1, textpage=tp)):
            if obj.type not in (raw.FPDF_PAGEOBJ_TEXT, raw.FPDF_PAGEOBJ_IMAGE):
                continue
            try:
                matrix = obj.get_matrix()
                x0, y0, x1, y1 = obj.get_bounds()
                if not all(math.isfinite(v) for v in (*matrix.get(), x0, y0, x1, y1)):
                    continue
                if abs(matrix.b) > 0.0001 or abs(matrix.c) > 0.0001:
                    continue
                if x0 >= right or x1 <= left or y0 >= top or y1 <= bottom:
                    continue
                if obj.type == raw.FPDF_PAGEOBJ_IMAGE:
                    if x1 <= x0 or y1 <= y0:
                        continue
                    group = _Group(index, {
                        "id": f"i{index}", "type": "image",
                        "x": x0 - left, "y": top - y1, "w": x1 - x0, "h": y1 - y0,
                    }, [obj])
                else:
                    group = _text_group(index, obj, matrix, left, top, x1)
            except (pdfium.PdfiumError, UnicodeError):
                # An unsupported font or drawing should not disable the entire page.
                continue
            if group and (not groups or not _merge(groups[-1], group)):
                groups.append(group)
    finally:
        # No text page can remain live when FPDFPage_RemoveObject runs.
        tp.close()
    for group in groups:
        if group.data["type"] == "text":
            group.data["text"] = group.data["text"].rstrip(" ")
    return groups


def inspect_page(page):
    """Return independent JSON-serializable records, never native handles."""
    return [group.data for group in _groups(page)]


def _separate_aliases(font):
    # PDFium builds ToUnicode from glyph IDs. When a font shares one glyph
    # between e.g. space/NBSP or -/‐, give the second code point its own ID
    # so copy/paste, search and subsequent edits return the original strings.
    seen = set()
    for code, glyph in font.getBestCmap().items():
        if glyph in seen:
            alias = f"uni{code:04X}.duplicate"
            font["glyf"][alias] = font["glyf"][glyph]
            font["hmtx"][alias] = font["hmtx"][glyph]
            for table in font["cmap"].tables:
                if table.isUnicode() and code in table.cmap:
                    table.cmap[code] = alias
        seen.add(glyph)


@lru_cache(maxsize=32)
def _subset_font(path, extras):
    # Keep common characters in one reusable subset for responsive live edits.
    if not path.is_file():
        raise ValueError("Selected Windows font is not installed.")
    with TTFont(path, recalcTimestamp=False, recalcBBoxes=False) as font:
        if font["OS/2"].fsType & (0x0002 | 0x0004 | 0x0100 | 0x0200):
            raise ValueError("This font cannot be embedded for editing. Choose another font.")
        allowed = (_LATIN | extras).intersection(font.getBestCmap())
        # PDFium places each glyph directly. Avoid decompiling large OpenType
        # layout tables for each newly selected face.
        for tag in ("GPOS", "GSUB", "GDEF", "kern"):
            if tag in font:
                del font[tag]
        options = subset.Options()
        options.layout_features = []
        options.hinting = False
        options.drop_tables.extend(["meta", "MERG", "JSTF", "DSIG"])
        builder = subset.Subsetter(options=options)
        builder.populate(unicodes=allowed)
        builder.subset(font)
        _separate_aliases(font)
        buffer = io.BytesIO()
        font.save(buffer)
        return buffer.getvalue(), allowed


def _load_font(pdf, fonts, edit, text, path=None):
    if path is None and edit["font"] == JAPANESE_FACE:
        if edit["italic"]:
            raise ValueError("BIZ UDGothic does not include an italic face.")
        path = japanese_font(edit["bold"])
    if path is None:
        face = _FONTS.get(edit["font"])
        if face is None:
            raise ValueError("Choose a supported font.")
        filename = face[bool(edit["bold"]) + 2 * bool(edit["italic"])]
        path = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "Fonts" / (filename + ".ttf")
    chars = frozenset(map(ord, text)) - {10}
    key = (path, chars - _LATIN)
    data, allowed = _subset_font(*key)
    missing = chars - allowed
    if missing:
        raise ValueError(f"Selected font does not support U+{min(missing):04X}. Choose another font.")
    if key not in fonts:
        buf = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
        font = raw.FPDFText_LoadFont(pdf, buf, len(data), raw.FPDF_FONT_TRUETYPE, 1)
        if not font:
            raise ValueError("Could not embed the selected font.")
        fonts[key] = font
    return fonts[key]


def close_fonts(fonts):
    """Release per-document handles after rendering/saving, before pdf.close()."""
    for font in fonts.values():
        raw.FPDFFont_Close(font)
    fonts.clear()


def _number(value, lower=-100000, upper=100000):
    if type(value) not in (int, float) or not lower <= value <= upper:
        raise ValueError("Invalid object position or size.")
    return value


def _set_color(obj, color, alpha):
    if not re.fullmatch(r"#[A-Fa-f0-9]{6}", color):
        raise ValueError("Invalid text color.")
    if not raw.FPDFPageObj_SetFillColor(obj, *bytes.fromhex(color[1:]), alpha):
        raise ValueError("Could not change text color.")


def _insert(page, obj, index):
    if index is None:
        page.insert_obj(obj)
        return
    # pypdfium2 5.x has no indexed insert wrapper. As in page.insert_obj(),
    # hand ownership back to PDFium. This API consumes the object even on failure.
    ok = raw.FPDFPage_InsertObjectAtIndex(page, obj, index)
    obj._detach_finalizer()
    if not ok:
        raise ValueError("Could not restore object stacking order.")
    obj.page = page


def _clean_text(edit):
    text = edit["text"]
    if not isinstance(text, str) or len(text) > 100000 or "\x00" in text:
        raise ValueError("Invalid or excessively long text.")
    text = unicodedata.normalize("NFC", text.replace("\t", "    "))
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _set_text(obj, value):
    utf16 = value.encode("utf-16-le") + b"\0\0"
    return raw.FPDFText_SetText(obj, ctypes.cast(utf16, raw.FPDF_WIDESTRING))


def _glyph_image(pdf, page, obj):
    bitmap = raw.FPDFTextObj_GetRenderedBitmap(pdf, page, obj, 1.0)
    if not bitmap:
        return None
    try:
        w, h = raw.FPDFBitmap_GetWidth(bitmap), raw.FPDFBitmap_GetHeight(bitmap)
        length = h * raw.FPDFBitmap_GetStride(bitmap)
        if not 0 < length <= 1024 * 1024:
            return None
        return w, h, ctypes.string_at(raw.FPDFBitmap_GetBuffer(bitmap), length)
    finally:
        raw.FPDFBitmap_Destroy(bitmap)


def _has_glyphs(pdf, page, font, extra):
    # ToUnicode can claim a character exists while the embedded subset paints
    # .notdef. Compare the actual ink of new characters against glyph zero.
    if not extra:
        return True
    handle = raw.FPDFPageObj_CreateTextObj(pdf, font, 32)
    if not handle:
        return False
    with closing(pdfium.PdfObject(handle, pdf=pdf)) as probe:
        if not raw.FPDFText_SetCharcodes(probe, (ctypes.c_uint32 * 1)(0), 1):
            return False
        missing = _glyph_image(pdf, page, probe)
        for ch in extra:
            if not _set_text(probe, ch):
                return False
            image = _glyph_image(pdf, page, probe)
            if image is None or image == missing:
                return False
    return True


def _reuse_text(pdf, page, group, text, edit, x, y):
    """Keep the page's own font dictionary, encoding, scale and drawing mode."""
    obj = group.parts[0]
    font = obj.get_font()
    matrix = obj.get_matrix()
    lines = [(n, line) for n, line in enumerate(text.split("\n")) if line.strip()]
    if not lines:
        return False
    joined = "".join(line for _, line in lines)
    extra = set(joined) - set(group.data["text"]) - {" ", "\xa0"}
    if not _has_glyphs(pdf, page, font, extra):
        return False
    # A successful SetText alone does not guarantee that the character codes
    # map back to the requested Unicode. Validate on a fresh text page.
    if not _set_text(obj, joined):
        return False
    with closing(page.get_textpage()) as tp:
        obj.textpage = tp
        try:
            if obj.extract() != joined:
                return False
        except (pdfium.PdfiumError, UnicodeError):
            return False
        finally:
            obj.textpage = None
    for part in group.parts[1:]:
        page.remove_obj(part)
        part.close()
    size = _number(edit["size"], 0.1, 4096)
    local_size = size / matrix.d
    y -= _number(edit.get("baseline", .92 * size))
    step = _number(edit.get("lineHeight", 1.2 * size), 0.1)
    for offset, (n, line) in enumerate(lines):
        if not offset:
            run = obj
            if size != group.data["size"] and not raw.FPDFTextObj_SetFontSize(run, local_size):
                raise ValueError("Could not set the original font size.")
        else:
            handle = raw.FPDFPageObj_CreateTextObj(pdf, font, local_size)
            if not handle:
                raise ValueError("Could not reuse the PDF font.")
            run = pdfium.PdfObject(handle, pdf=pdf)
            _mark_ocr(run, group.data)
            raw.FPDFTextObj_SetTextRenderMode(run, raw.FPDFTextObj_GetTextRenderMode(obj))
        if len(lines) > 1 and not _set_text(run, line):
            raise ValueError("Could not encode this line in the PDF font.")
        run.set_matrix(pdfium.PdfMatrix(a=matrix.a, d=matrix.d, e=x, f=y - n * step))
        if offset or edit["color"] != group.data["color"]:
            _set_color(run, edit["color"], group.alpha)
        if offset:
            _insert(page, run, group.index + offset)
    return True


def _write_text(pdf, page, edit, fonts, x, y, index, alpha, exact_path=None, stretch=1, prepared_font=None,
                ocr_source=None):
    text = _clean_text(edit)
    if not text.strip():
        return
    size = _number(edit["size"], 0.1, 4096)
    y -= _number(edit.get("baseline", 0.92 * size))
    step = _number(edit.get("lineHeight", 1.2 * size), 0.1)
    font = prepared_font if prepared_font is not None else _load_font(pdf, fonts, edit, text, exact_path)
    for line in text.split("\n"):
        if line.strip():
            handle = raw.FPDFPageObj_CreateTextObj(pdf, font, size)
            if not handle:
                raise ValueError("Could not create text object.")
            obj = pdfium.PdfObject(handle, pdf=pdf)
            _mark_ocr(obj, ocr_source)
            if not _set_text(obj, line):
                raise ValueError("Could not encode the new text.")
            obj.set_matrix(pdfium.PdfMatrix(a=stretch, e=x, f=y))
            _set_color(obj, edit["color"], alpha)
            _insert(page, obj, index)
            if index is not None:
                index += 1
        y -= step


def _read_image(pdf, data):
    image = pdfium.PdfImage.new(pdf)
    with Image.open(io.BytesIO(data)) as src:
        if src.width * src.height > 40_000_000:
            raise ValueError("Image exceeds the 40 megapixel limit.")
        if src.format == "JPEG" and src.mode in ("L", "RGB") and src.getexif().get(274, 1) == 1:
            image.load_jpeg(io.BytesIO(data), inline=True)
        else:
            mode = "RGBA" if "A" in src.getbands() or "transparency" in src.info else "RGB"
            bitmap = pdfium.PdfBitmap.from_pil(ImageOps.exif_transpose(src).convert(mode))
            try:
                image.set_bitmap(bitmap)
            finally:
                bitmap.close()
    return image


def _place_image(obj, edit, x, y):
    width, height = _number(edit["w"], 0.001), _number(edit["h"], 0.001)
    # Preserve the original orientation, including vertically flipped scans.
    matrix = obj.get_matrix()
    if matrix.a < 0:
        x, width = x + width, -width
    if matrix.d > 0:
        y -= height
    else:
        height = -height
    obj.set_matrix(pdfium.PdfMatrix(a=width, d=height, e=x, f=y))


def _apply_one(pdf, page, edit, images, fonts, group):
    index = group.index if group else None
    alpha = group.alpha if group else 255
    exact_path, stretch = None, 1
    if not edit.get("deleted"):
        if group and edit["type"] != group.data["type"]:
            raise ValueError("Object type has changed.")
        left, _, _, top = page.get_bbox()
        x, y = left + _number(edit["x"]), top - _number(edit["y"])
        if group:
            old = group.data
            if edit["type"] == "image" and not edit.get("assetId"):
                _place_image(group.parts[0], edit, x, y)
                return
            same_face = (edit["type"] == "text" and edit.get("useOriginal", True)
                         and all(old[k] == edit[k] for k in ("font", "bold", "italic")))
            if same_face and old["size"] == edit["size"] and old["text"] == edit["text"]:
                # Moving/recoloring keeps the original glyphs, font and kerning.
                dx, dy = edit["x"] - old["x"], old["y"] - edit["y"]
                for obj in group.parts:
                    if dx or dy:
                        obj.set_matrix(obj.get_matrix().translate(dx, dy))
                    if edit["color"] != old["color"]:
                        _set_color(obj, edit["color"], alpha)
                return "pdf"
            if same_face:
                text = _clean_text(edit)
                if text.strip():
                    if _reuse_text(pdf, page, group, text, edit, x, y):
                        return "pdf"
                    exact_path = find_exact_font(old["originalFont"], old["bold"], old["italic"])
                    if not exact_path:
                        raise ValueError(f'{old["originalFont"]} cannot encode this text. '
                                         'Select a different font in Properties or undo the edit.')
                    matrix = group.parts[0].get_matrix()
                    stretch = matrix.a / matrix.d
    if group:
        for obj in group.parts:
            page.remove_obj(obj)
            obj.close()
    if edit.get("deleted"):
        return
    if edit["type"] == "text":
        _write_text(pdf, page, edit, fonts, x, y, index, alpha, exact_path, stretch,
                    ocr_source=group.data if group else None)
        return "local" if exact_path else "selected"
    elif edit["type"] == "image":
        if edit.get("assetId") not in images:
            raise ValueError("Image is no longer available.")
        image = _read_image(pdf, images[edit["assetId"]])
        _place_image(image, edit, x, y)
        _insert(page, image, index)
    else:
        raise ValueError("Unknown object type.")


class TextPreviewError(ValueError):
    def __init__(self, object_id, reason):
        super().__init__(str(reason))
        self.object_id = object_id


def apply_edits(pdf, page, edits, images, fonts, font_sources=None):
    """Apply a batch to an unsaved copy. Discard that copy on any exception."""
    if not edits:
        return
    if page.get_rotation():
        raise ValueError("Editing rotated pages is not supported.")
    pending = {e["id"]: e for e in edits}
    if len(pending) != len(edits):
        raise ValueError("Duplicate object ID.")

    def apply(edit, group):
        try:
            source = _apply_one(pdf, page, edit, images, fonts, group)
        except ValueError as error:
            if font_sources is not None and edit.get("type") == "text":
                raise TextPreviewError(edit["id"], error) from error
            raise
        if font_sources is not None and source:
            font_sources[edit["id"]] = source

    # Edit from the end so earlier indices remain valid for replacement.
    if any(not key.startswith("new-") for key in pending):
        for group in reversed(_groups(page)):
            edit = pending.pop(group.data["id"], None)
            if edit:
                apply(edit, group)
    for key, edit in pending.items():
        if not key.startswith("new-"):
            raise ValueError("The selected PDF object was not found.")
        apply(edit, None)
    page.gen_content()
