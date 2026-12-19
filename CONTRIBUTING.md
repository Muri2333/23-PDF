# Contributing to 23-PDF

Start with the [user guide](docs/USER_GUIDE.md) and try the built-in sample. For bugs, include the 23-PDF version, Windows version, steps, expected result and actual behavior. For an OCR issue, mention the document language, scan orientation and whether the page already has a text layer. Use the [private reporting process](SECURITY.md) for a security issue.

## Development

Use Windows x64 with Node.js 26, npm, uv and Python 3.12. The npm lockfile fixes the JavaScript dependency tree. The direct Python dependencies are pinned in `requirements.txt`. The first setup and the packaging steps need network access. The installed editor performs PDF operations and OCR locally.

| Step | Command |
| --- | --- |
| Install JavaScript build tools | `npm ci` |
| Create the Python environment | `npm run setup` |
| Start Electron | `npm start` |
| Run the test suites | `npm test` |
| Test four signed PDFs with disposable local certificates | `uv run test/verify_signatures.py` |
| Build the native helper | `npm run build:engine` |
| Build Windows MSI, Setup EXE and portable EXE | `npm run dist` |
| Stage the corresponding FFmpeg source for distribution | `.venv\Scripts\python.exe scripts/ffmpeg-source.py` |
| Verify packaged files, run smoke tests and write SHA-256 checksums | `npm run verify:release` |

The desktop tests use an isolated Electron profile and substitute native dialog responses and temporary file paths. Set `PDF_APP_EXE` to the absolute path of the unpacked 23-PDF executable to run the desktop test against a packaged app. Set `PDF_WORKER_EXE` to the packaged helper to exercise it with the worker integration tests. `PDF_SCREENSHOTS=1` captures UI images under `tmp/`. Set `PDF_KEEP_TEST_FILES=1` to retain test profiles and PDFs for inspection. The multi-window tests keep their outputs in `tmp/pages-*`.

The optional signature test uses an isolated Python environment and in-memory test keys. It checks the original signatures, the saved text and the visual differences on both pages. Pass the packaged `pdf-worker.exe` path as an argument to test a build. The app itself does not sign documents.

## Source map

- `desktop/` owns native dialogs, window restrictions, file change detection and worker lifecycle.
- `desktop/languages.cjs` lists supported languages and translates native dialog labels. `ui/i18n.mjs` applies the catalogs in `ui/locales/`. `ui/resize.mjs` manages the panel dividers.
- `engine/worker.py` owns immutable source snapshots, page checks, previews and verified file replacement. `engine/pages.py` assembles selected PDF pages. `engine/objects.py` inspects PDFium objects, edits content and embeds Unicode font subsets.
- `engine/ocr.py` selects language models and reconstructs editable scans. `engine/ocr_preprocess.py` handles alignment and recognition filters. `engine/ocr_layout.py` separates rows and cells. `engine/ocr_fonts.py` compares printed shapes with supported typefaces. `engine/compare.py` renders and highlights visual differences at a common scale.
- `ui/app.js` handles the editor. `ui/pages.mjs` manages thumbnail selection, dragging and page menus. `ui/document.mjs` tracks page order, sparse changes and undo history. `ui/paragraph.mjs` detects paragraphs and wraps text.
- `ui/reader.mjs` aligns selectable text to the rendered page for reading and search.
- `ui/organizer.mjs` renders the full-window page grid. `ui/tools.mjs` handles page actions and dialogs. `ui/compare.mjs` coordinates interactive comparisons and background page checks.
- `scripts/build-engine.cjs` assembles the helper with its runtime and notices. `scripts/design.py` generates the original sample and app icon. The home preview is the first sample page rendered by Poppler at 800 pixels on the long edge. `scripts/icons.cjs` builds a local Lucide sprite and includes its license.
- `test/` covers object edits, file round trips, protection, paragraph handling, Chromium-generated PDFs and the Windows UI.

## Making a change

1. Fork the repository and create a branch from `main`. Keep each change focused on a single behavior.
2. Reproduce a bug with generated data or the bundled sample. Never commit customer documents, signing keys, saved profiles or personal screenshots.
3. Add a regression test. For PDF edits, save a copy and reopen it. Check extraction and visual appearance where applicable. Verify that other pages and original files are unchanged.
4. For UI changes, check both themes in a narrow window in reading and editing modes. Include the Windows caption buttons in a native window check because a web view screenshot omits them. Keep keys and placeholders aligned across all 11 catalogs. Update native dialog strings in `desktop/languages.cjs` when necessary.
5. Run `npm test` on an interactive Windows desktop. Keep the UI tests serial because windows compete for focus. The font tests use Windows fonts including Arial, Calibri, Courier New, Georgia, Segoe UI, Times New Roman and Verdana.
6. Report what you tested in the pull request and mention any checks you could not run. Contributions to the original project code are under [GPL-3.0-only](LICENSE). Document the origin and license of any third-party material.

### Focused checks

Run `.venv\Scripts\python.exe -m unittest discover -s test -p "test_ocr*.py"` for the OCR tests. The synthetic scans in `test/ocr_samples.py` vary resolution, blur, tilt, typeface and contrast without using user files. When changing recognition, check the text extracted from the saved PDF and the rendered page after editing or removing a line.

Run `npm run icons` followed by `node --test --test-concurrency=1 test/theme.test.cjs test/ocr-ui.test.cjs` to exercise theme switching, profile persistence, paragraph editing and individual table cells in Electron.

## Windows releases

- Start in a clean checkout. Use the same version in `package.json`, the lockfile and the title bar in `ui/index.html`. Keep the application ID and MSI upgrade code stable across upgrades.
- `npm run dist` regenerates the UI icons, bundles the worker with PyInstaller and then builds x64 MSI, Setup and Portable files under `artifacts/<version>/`. It does not install or publish the app. The build downloads packaging tools and two SHA-256-checked source archives for the worker's libiconv dependency. See [third-party notices](THIRD_PARTY_NOTICES.md) before updating native dependencies.
- Before publishing packages, run `.venv\Scripts\python.exe scripts/ffmpeg-source.py`. It downloads the FFmpeg tree and matching Electron patches, checks pinned digests and stages a separate source archive alongside the installers.
- `npm run verify:release` compares the unpacked app, engine and notices to their sources. The MSI check uses Windows Installer in read-only mode to check architecture, upgrade rules, dialogs, shortcuts, media, file sizes and the available Windows Installer file hashes. The script then runs tests with the packaged worker and editor and writes `SHA256SUMS.txt` for the three packages and the FFmpeg archive when staged. These checks do not perform an installation or an upgrade.
- Before a managed deployment, test interactive and silent installation, upgrading and removal in a disposable Windows environment. Verify that documents and user settings are preserved across an upgrade.
- Publish release binaries as GitHub Release assets with checksums, corresponding source and a matching version tag. Keep generated output, temporary test files and signing credentials out of Git.
