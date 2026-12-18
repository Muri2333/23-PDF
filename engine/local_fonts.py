"""Resolve a PDF face to a bundled or installed static TrueType face."""

import os
import re
import sys
from functools import lru_cache
from pathlib import Path

from fontTools.ttLib import TTFont


OCR_ASSETS = (Path(sys._MEIPASS) if getattr(sys, 'frozen', False)
              else Path(__file__).resolve().parents[1] / "assets") / "ocr"
JAPANESE_FACE = "BIZ UDGothic"


def japanese_font(bold=False):
    return OCR_ASSETS / ("BIZUDGothic-Bold.ttf" if bold else "BIZUDGothic-Regular.ttf")


def _key(name):
    # Match "Segoe UI Bold" and "SegoeUI-Bold" but retain all weight, width
    # and foundry suffixes. In particular, do not substitute metric aliases.
    return re.sub(r"[ ,_-]", "", name).casefold()


def _installed_files():
    roots = [Path(os.environ.get("SystemRoot", r"C:\Windows")) / "Fonts"]
    if os.environ.get("LOCALAPPDATA"):
        roots.append(Path(os.environ["LOCALAPPDATA"]) / "Microsoft/Windows/Fonts")
    for root in roots:
        for path in root.glob("*.ttf"):
            if path.is_file() and not path.is_symlink():
                yield path


@lru_cache(maxsize=1)
def _font_index():
    index = {}
    for path in _installed_files():
        try:
            with path.open("rb") as data, TTFont(data, lazy=True) as face:
                if "glyf" not in face or "fvar" in face:
                    continue
                style = face["OS/2"]
                bold = style.usWeightClass >= 600 or bool(style.fsSelection & 0x20)
                italic = bool(style.fsSelection & 0x201)  # Italic or oblique
                # Full font and PostScript names identify a specific face.
                # Family names alone can also name a light or condensed face.
                names = [face["name"].getDebugName(i) for i in (4, 6)]
        except Exception:
            # A single corrupt or unreadable installed font must not prevent
            # other faces from being discovered.
            continue
        for name in names:
            if name:
                key = (_key(name), bold, italic)
                if index.setdefault(key, path) != path:
                    index[key] = None  # Conflicting installations are ambiguous.
    return index


def find_exact_font(base_name: str, bold: bool, italic: bool) -> Path | None:
    """Return only a uniquely matched installed face, never a path from a PDF."""
    if not isinstance(base_name, str) or len(base_name) > 256:
        return None
    name = re.sub(r"^[A-Z]{6}\+", "", base_name)
    if not name.strip() or re.search(r"[/\\:\x00-\x1f]", name) or ".." in name:
        return None
    key = _key(name)
    if not italic and ((bold and key == "bizudgothicbold") or
                       (not bold and key in ("bizudgothic", "bizudgothicregular"))):
        path = japanese_font(bold)
    else:
        path = _font_index().get((key, bold, italic))
    return path if path and path.is_file() and not path.is_symlink() else None
