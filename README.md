<p align="center"><img src="assets/icon.png" width="80" alt=""></p>
<h1 align="center">23-PDF</h1>
<p align="center"><strong>Change existing PDF text, edit scans and rearrange pages on Windows.</strong><br>
Your documents and OCR stay on your computer. No account or cloud service required.</p>
<p align="center">
  <a href="https://github.com/Muri2333/23-PDF/releases/latest"><strong>Download for Windows x64</strong></a> ·
  <a href="docs/USER_GUIDE.md">User guide</a> ·
  <a href="CONTRIBUTING.md">Build and contribute</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="LICENSE">GPL v3</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/editor-dark.png">
  <img src="docs/images/editor.png" alt="The Lake Brienz sample with the heading selected on the page and in the Properties panel">
</picture>

**23-PDF** is an open-source desktop PDF editor. Double-click a line to replace it in place, or use the larger text box on the right. The editor reuses the original PDF font when it contains the characters you need. You can also add pictures, turn scans into editable pages and compare the result with the original.

### What's new in 0.6.0

- **Switch themes.** Use the sun or moon beside the language picker. All editor windows change together, including the Windows title bar. The app remembers your choice and keeps the PDF colors intact.
- **Edit a scanned paragraph or a table cell.** Offline OCR can straighten small tilts and retry faint or blurry text. Select a line and choose **Edit paragraph**, or change just one detected cell.
- **Check the font before saving.** Properties shows whether the editor used the embedded font, a matching font on your PC or your chosen replacement.

[Release notes](docs/releases/v0.6.0.md) · [Light theme](docs/images/editor.png) · [Dark theme](docs/images/editor-dark.png)

## Download and install

Choose **one** package from [GitHub Releases](https://github.com/Muri2333/23-PDF/releases/latest). All three include the PDF engine, the two-page sample, 11 OCR models and the Japanese fonts. You do not need Python, Node.js or a separate Tesseract installation to run the app.

| Windows x64 download · v0.6.0 | When to use it |
| --- | --- |
| [**Windows Installer (.msi)**](https://github.com/Muri2333/23-PDF/releases/download/v0.6.0/23-PDF-Setup-0.6.0.msi) | Run the setup wizard or deploy using Windows Installer. The wizard defaults to the current user. |
| [**Setup (.exe)**](https://github.com/Muri2333/23-PDF/releases/download/v0.6.0/23-PDF-Setup-0.6.0.exe) | Use the standard setup wizard and choose an installation directory. |
| [**Portable (.exe)**](https://github.com/Muri2333/23-PDF/releases/download/v0.6.0/23-PDF-Portable-0.6.0.exe) | Run without installing. The application still uses local preferences and temporary files. |

The v0.6.0 Windows builds are **unsigned**. Windows may display an unknown publisher warning. Check the download source and compare the SHA-256 hash before running a file. Follow your device's security policy.

See the [Code signing policy](docs/Code-Signing-Policy-2026-12-19.md) for the current signing status and plans for future releases.

<details>
<summary><strong>Verify a download and deploy the MSI</strong></summary>

Download [SHA256SUMS.txt](https://github.com/Muri2333/23-PDF/releases/download/v0.6.0/SHA256SUMS.txt) from the same release. In PowerShell, open the download folder and run the following check. Change the filename to verify a different package.

```powershell
$file = '23-PDF-Setup-0.6.0.msi'
$hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
if ((Get-Content -LiteralPath .\SHA256SUMS.txt) -notcontains "$hash  $file") {
    throw 'Checksum mismatch or missing entry. Do not run the package.'
}
Write-Output 'SHA-256 verified'
```

Double-click the MSI for interactive setup. To request a silent installation for the current user from the same directory in **Command Prompt**, run

```bat
msiexec.exe /i "23-PDF-Setup-0.6.0.msi" ALLUSERS=2 MSIINSTALLPERUSER=1 /qn /norestart /L*v "%TEMP%\23-PDF-install.log"
```

Run the command in the target user's session. Test the package in your environment before rolling it out. See Microsoft's [Windows Installer switches](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/msiexec) and [installation context](https://learn.microsoft.com/en-us/windows/win32/msi/msiinstallperuser) for deployment options.

For updates, save your work, close 23-PDF and download the next release in the same format. The MSI and EXE installers maintain separate installation records. Use **Windows Settings → Apps → Installed apps** to uninstall an installed copy. For the portable edition, launch the newer executable.

</details>

## Try your first edit

1. Launch 23-PDF and click **Try the sample PDF**. The [Lake Brienz sample](assets/example.pdf) is included so you can experiment without using your own documents.
2. Double-click **Above the lake** and replace it with **By the lake**. Watch the same draft appear under **Properties → Text content**.
3. Leave **Original** selected for the font. Press **Ctrl+Enter** to apply the change. Try **Ctrl+Z** and **Ctrl+Y** to undo and redo.
4. Choose **Save as** and pick a new filename. Reopen the saved PDF or use **Open → Compare PDFs** to review the result.

<details>
<summary>See the start screen</summary>

![23-PDF start screen with Open PDF, New PDF and the sample document](docs/images/welcome.png)

</details>

## What you can do

| Task | How it works |
| --- | --- |
| [Edit existing text](docs/USER_GUIDE.md#edit-text-and-images) | Replace a few letters, remove a line or reflow a paragraph. Adjust font, size, line height, color and position. |
| [Work with images](docs/USER_GUIDE.md#edit-text-and-images) | Insert a PNG or JPEG, move it, resize it and lock the aspect ratio. Full-page scans stay fixed while you edit. |
| [Read and navigate](docs/USER_GUIDE.md#read-a-pdf) | Switch to **Read mode** for text selection and copying. Search, fit the page, zoom and hold Space while dragging to pan. **Edit PDF** returns to your draft history. |
| [Combine and rearrange](docs/USER_GUIDE.md#organize-pages) | Append another PDF, drag selected pages, rotate, duplicate, crop or insert blank pages. Open a selection in a separate editor window. |
| [Split and extract](docs/USER_GUIDE.md#extract-and-split) | Export a selection as one file or split a document into ranges or fixed-size groups. |
| [Recognize scans](docs/USER_GUIDE.md#recognize-scans) | Run optical character recognition (OCR) on selected pages or the whole document. Correct recognized text, reflow paragraphs and edit detected table cells individually. |
| [Compare two versions](docs/USER_GUIDE.md#compare-pdfs) | Review pages side by side, highlight visual differences and jump to the next change. |

![The page organizer showing selection, rotation, duplication, cropping, extraction, OCR and removal](docs/images/pages.png)

### Languages and offline processing

The app starts in English and remembers the language you choose in the title bar. Both the interface and the bundled OCR engine support **English, Dutch, French, German, Italian, Japanese, Polish, Portuguese, Russian, Spanish and Turkish**.

OCR compares sample lines on each page and chooses language models automatically. Changing the interface language does not affect recognition. The [model and font inventory](assets/ocr/README.md) includes upstream revisions and checksums.

<details>
<summary>Try editing a scanned invoice</summary>

Open an image-only PDF, choose **OCR**, select the pages and click **Recognize text**. Click a recognized quantity, change it in **Properties** and choose **Save as**. Check the result against the original, especially decimal separators, totals and dates. The editor estimates typefaces from the shapes in a scan.

![A recognized table with the quantity 120 selected independently from the product name and total](docs/images/ocr-table.png)

</details>

## Before editing important documents

- **Keep the original.** Use **Save as** for a separate file. Normal **Save** updates the current file. Unsaved changes are held in memory.
- **Check fonts and spacing.** A PDF may embed only the letters it uses. If an exact local match is unavailable, choose another font. Longer text can overlap adjacent objects.
- **Inspect scans and complex layouts.** OCR can misread text. A regenerated page can look different. Review [the layout prompt and restore option](docs/USER_GUIDE.md#when-editing-could-change-the-layout) before accepting a conversion.
- **Preserve signatures.** The editor can open a separate [unsigned working copy](docs/USER_GUIDE.md#signed-pdfs) with your consent. It does not validate certificate trust or sign your edits.
- **Do not use this editor for secure redaction.** Cropping or removing visible content can leave data elsewhere in the file. See [compatibility, file limits and safeguards](docs/USER_GUIDE.md#compatibility-and-safeguards).

## Run from source

On Windows x64, install Git, Node.js 26 with npm, [uv](https://docs.astral.sh/uv/) and Python 3.12. Open PowerShell in a short, writable folder.

```powershell
git clone https://github.com/Muri2333/23-PDF.git
Set-Location 23-PDF
npm ci
npm run setup
npm start
```

Run `npm test` for the Python and Electron tests. To prepare a Windows release, run `npm run dist`, then `.venv\Scripts\python.exe scripts/ffmpeg-source.py` and `npm run verify:release`. These steps build the three packages, stage the corresponding FFmpeg source, verify the payload and generate SHA-256 checksums.

The desktop shell uses Electron. A local Python process uses PDFium for page inspection and rendering, pypdf for document operations and Tesseract for OCR. The [contributor guide](CONTRIBUTING.md) covers the source tree, dependencies, testing and release checks.

## Help and contributions

- Start with the [user guide and keyboard shortcuts](docs/USER_GUIDE.md).
- Ask questions, share a workflow or suggest an improvement in [GitHub Discussions](https://github.com/Muri2333/23-PDF/discussions).
- [Open an issue](https://github.com/Muri2333/23-PDF/issues) for a reproducible bug. Include the app version, Windows version and steps to reproduce it with the sample PDF or a synthetic document.
- Keep private documents and personal details out of public posts and screenshots. Follow the [security reporting guide](SECURITY.md) for sensitive reports.

## License

Copyright © 2026 23Apps. The original 23-PDF code is distributed under the [GNU General Public License, version 3 only](LICENSE) (`GPL-3.0-only`), without warranty. The [v0.6.0 source tree](https://github.com/Muri2333/23-PDF/tree/v0.6.0) includes the application source and build scripts for this release. Bundled components retain their own licenses. See [third-party notices](THIRD_PARTY_NOTICES.md).
