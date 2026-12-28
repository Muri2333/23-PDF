# Changelog

[Download Windows releases](https://github.com/Muri2333/23-PDF/releases)

## [0.6.1] - 2026-12-28

### Changed

- Moved **Save** and **Save as** into the [File menu](docs/images/file-menu.png) with **Open PDF**, **New PDF** and the existing page tools. The menu shows the keyboard shortcuts next to each file command.

### Fixed

- **Save as** keeps its label in narrow windows and uses the Lucide **Copy** icon. The previous double-disk icon could be mistaken for **Save all**. See the [release notes](docs/releases/v0.6.1.md).

## [0.6.0](docs/releases/v0.6.0.md) · 2026-12-19

- Added light and dark themes with a shared preference across windows and restarts. The Windows caption buttons follow the same theme as the editor.
- Improved offline OCR on faint, low-resolution, tilted and mixed-language pages. Recognition now estimates font family, weight and italics, groups compatible lines into paragraphs and keeps detected table cells separate.
- Added font feedback in Properties and kept the last successful preview visible when a replacement cannot be rendered.
- Added page change indicators, keyboard navigation for text and image objects, and clearer crop limits. Compare PDFs can show outlines or individual changed pixels.
- Added regression checks for saved OCR text, table borders, font reuse, keyboard access, theme switching and the packaged app version.

## 0.5.0 · 2026-12-18

- Published the original 23-PDF code under GPL v3 with an illustrated overview, user guide, contribution instructions and third-party notices.
- Added an x64 Windows Installer package with an interactive wizard, per-user default and a stable upgrade code. The EXE installer and portable edition remain available.
- Extended release verification to cover the MSI database, shortcuts, installed file inventory and checksums for all three downloads.

## Earlier local releases

**2026-12-17 · 0.4.2** — Fixed page-sized scan backgrounds in place, kept the original PDF geometry and removed horizontal overflow in both automatic fit modes. The mode button now displays its destination in all languages. Added tests for inset scans, landscape pages, side panels, OCR text and small movable images.

**2026-12-17 · 0.4.1** — Added the Edit PDF and Read mode toggle, text selection and a confirmation before editing layout-sensitive pages. Added per-page restore, original-file protection and undo support. Verified an English first launch and a saved language selection across restarts.

**2026-12-17 · 0.4.0** — Moved OCR next to Edit PDF and added automatic language detection per page. Bundled 11 offline models and Japanese fonts, localized the interface and native prompts, and added independent panel resizing with saved widths. Extended the tests for recognition, text editing, language switching and panel controls.

**2026-12-17 · 0.3.0** — Added page duplication, rotation, blank and PDF insertion, cropping, extraction, range splitting and a full-window organizer. Added offline OCR with three languages and a visual PDF comparison tool. Extended automated tests for editor actions, source protection and saved page content.

**2026-12-17 · 0.2.0** — Added page selection, drag-and-drop reordering, page removal, PDF append, independent editor windows for selections and shared undo history for page and content edits. Added regression tests for mixed-source saves, selection export, long documents and isolated windows.

**2026-12-17 · 0.1.3** — Added a Yes/No prompt to open an unsigned working copy of a signed document. Preserved the signed original, required a new destination and added signed-document regression tests.

**2026-12-17 · 0.1.2** — Added a resizable text box for the selected line or paragraph in Properties. The panel and on-page editor share text, formatting, apply, cancel, undo and save behavior.

**2026-12-17 · 0.1.1** — Original font reuse for existing text, installed face matching for missing characters, explicit font selection and round-trip tests for Unicode, partial deletion and embedded font data.

**2026-12-17 · 0.1.0** — Initial Windows editing workflow with text replacement, paragraph reflow, image editing, undo and redo, page navigation, native file operations and local packaging.

[0.6.1]: https://github.com/Muri2333/23-PDF/compare/v0.6.0...v0.6.1
