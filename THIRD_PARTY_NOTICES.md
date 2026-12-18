# Third-party notices for 23-PDF

The original 23-PDF code is licensed under [GPL-3.0-only](LICENSE).
The components below keep their own licenses. Preserve the accompanying
copyright notices, license texts and source materials when redistributing
a Windows package. Paths starting with `resources/` are relative to the
directory containing `23-PDF.exe`.

## Desktop application

| Component | License and location in the Windows package |
| --- | --- |
| [Electron 45.7.0](https://github.com/electron/electron/tree/v45.7.0) | MIT, in `LICENSE.electron.txt` next to the executable. |
| Chromium, Node.js, V8 and dependencies of the Electron runtime | See `LICENSES.chromium.html` next to the executable for individual terms and acknowledgments. See also the [Node.js license](https://github.com/nodejs/node/blob/main/LICENSE). |
| [Lucide](https://github.com/lucide-icons/lucide) 1.94.0 | ISC, copyright © 2026 Lucide Icons and Contributors. Icons derived from [Feather](https://github.com/feathericons/feather) are covered by the MIT terms, copyright © 2013–present Cole Bemis. The full text and icon list are in `resources/notices/licenses/lucide.txt`. |

The application uses [FFmpeg](https://ffmpeg.org/) through Electron's
`ffmpeg.dll` under the LGPL version 2.1 or later. The FFmpeg entry in
`LICENSES.chromium.html` contains its license information. Electron's
[dependency manifest](https://github.com/electron/electron/blob/v45.7.0/DEPS)
selects [Chromium 156.0.8078.129](https://chromium.googlesource.com/chromium/src/+/156.0.8078.129/DEPS).
The corresponding [FFmpeg source](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/9db86ce5b5b454dfc96c435f9f0723012980c37f/)
and [Electron patches](https://github.com/electron/electron/tree/v45.7.0/patches/ffmpeg)
are available upstream.

## PDF engine

The worker ships its notices in `resources/engine/licenses/`. Each
versioned directory below contains the license files from the Python
distribution used to build the worker.

| Component | License | Path in the worker's licenses directory |
| --- | --- | --- |
| [CPython 3.12](https://docs.python.org/3.12/license.html) | Python Software Foundation License and historical notices | `Python.txt` |
| [pypdf](https://github.com/py-pdf/pypdf) | BSD-3-Clause | `pypdf-7.4.0/LICENSE` |
| [pypdfium2](https://github.com/pypdfium2-team/pypdfium2) | Apache-2.0 or BSD-3-Clause for code, CC-BY-4.0 for documentation and examples | `pypdfium2-5.15.2/LICENSES/` |
| [PDFium](https://pdfium.googlesource.com/pdfium/) and its native dependencies | BSD-style PDFium license and individual dependency licenses | `pypdfium2-5.15.2/BUILD_LICENSES/` |
| [Pillow](https://github.com/python-pillow/Pillow) and its bundled image libraries | MIT-CMU and individual library licenses | `pillow-13.0.0/LICENSE` |
| [fontTools](https://github.com/fonttools/fonttools) | MIT and supplemental material notices | `fonttools-4.69.1/LICENSE` and `LICENSE.external` |
| [PyInstaller](https://pyinstaller.org/en/stable/license.html) bootloader | GPL-2.0-or-later with the PyInstaller bootloader exception | `pyinstaller-6.22.3/COPYING.txt` |
| [tesserocr](https://github.com/sirfz/tesserocr/tree/v2.13.0) | MIT | `tesserocr-2.13.0/LICENSE` |
| [Tesseract](https://github.com/tesseract-ocr/tesseract) 5.5.4 and [Leptonica](https://github.com/DanBloomberg/leptonica) 1.87.0 | Apache-2.0 and the Leptonica BSD-style license, respectively | `tesserocr-2.13.0/.wheel-licenses/` includes both projects and notices for the native libraries supplied in the wheel. |

Additional notices for CPython's native components are in
`resources/notices/licenses/`. They cover [Expat](https://github.com/python/cpython/blob/v3.12.11/Modules/expat/COPYING),
[libffi](https://github.com/libffi/libffi/blob/v3.4.6/LICENSE),
[zlib](https://github.com/madler/zlib/blob/v1.3.1/LICENSE),
[OpenSSL](https://github.com/openssl/openssl/blob/openssl-3.0.16/LICENSE.txt)
and the [Python standalone distribution's notices](https://github.com/astral-sh/python-build-standalone/tree/20250818)
for bzip2, liblzma and mpdecimal.

This software is based in part on the work of the Independent JPEG Group.
Portions of this software are copyright © The [FreeType Project](https://freetype.org/).
All rights reserved. The worker includes the corresponding notices in the
PDFium and Pillow license files.

### GNU libiconv

The [Windows tesserocr wheel](https://github.com/sirfz/tesserocr/blob/v2.13.0/.github/build-scripts/windows-install-tesseract.ps1)
includes GNU libiconv 1.18 and its libcharset library as separate DLLs.
The GNU Lesser General Public License version 2.1 is in
`resources/engine/licenses/tesserocr-2.13.0/.wheel-licenses/libiconv/COPYING.LIB`.
The package includes the following source materials in
`resources/engine/licenses/libiconv/`.

* `libiconv-1.18.tar.gz` contains the [GNU source distribution](https://ftp.gnu.org/gnu/libiconv/libiconv-1.18.tar.gz).
* `libiconv-feedstock-559c9b6.tar.gz` contains the [conda-forge recipe, Windows build scripts and patches](https://github.com/conda-forge/libiconv-feedstock/tree/559c9b61d0aa98838e8c7b2b4f98b4ab61c8489d/recipe).

The wheel uses [delvewheel](https://github.com/adang1345/delvewheel) to
rename dependencies and adjust DLL references. Compatible replacements
must preserve the expected file names and interfaces under
`resources/engine/_internal/tesserocr.libs/`. You may replace LGPL
libraries and reverse engineer the application to debug modifications
to those libraries.

## OCR data and fonts

The [OCR asset inventory](assets/ocr/README.md) lists the source revisions,
languages and SHA-256 checksums. The Windows package includes the inventory
and original licenses in `resources/engine/_internal/ocr/`.

* The eleven [Tesseract fast language models](https://github.com/tesseract-ocr/tessdata_fast/tree/87416418657359cb625c412a48b6e1d6d41c29bd)
  are distributed under Apache-2.0. See `LICENSE` in the OCR directory.
* [BIZ UDGothic](https://github.com/google/fonts/tree/6ce172f74aa355ea43eb964fa4a91570a4d3064d/ofl/bizudgothic)
  Regular and Bold are copyright 2022 The BIZ UDGothic Project Authors
  and distributed under the SIL Open Font License 1.1. See `OFL.txt` in
  the OCR directory. These fonts support Japanese text in the UI and PDF engine.

## Sample document and artwork

[The design script](scripts/design.py) draws the landscape illustration
and generates the sample PDF using [ReportLab](https://www.reportlab.com/).
`ui/sample.png` previews the first page. The sample references standard
PDF fonts. The app icon uses rasterized lettering from a locally installed
Windows font. 23-PDF does not distribute Windows font files. See
[Microsoft's font redistribution FAQ](https://learn.microsoft.com/en-us/typography/fonts/font-faq)
for guidance on local fonts and rendered graphics.
