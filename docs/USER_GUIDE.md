# 23-PDF user guide

[Back to 23-PDF](../README.md) · [Keyboard shortcuts](#keyboard-shortcuts) · [Pages](#organize-pages) · [OCR](#recognize-scans) · [Compatibility](#compatibility-and-safeguards)

## Try it

Download a [Windows package](https://github.com/Muri2333/23-PDF/releases/latest) and launch 23-PDF. Select **Try the sample PDF** for the two-page Lake Brienz document, use **Open PDF**, drop a file onto the window, or start a blank A4 page with **New PDF**.

With a document open, choose [**File**](images/file-menu.png) on the toolbar to open, create or save a PDF. You can also append pages, split or extract them, and compare documents. To use the keyboard, focus **File** and press Down to open the menu. Use the arrow keys and Enter to choose a command, or Esc to close the menu.

- Select the **sun** beside the language picker for the light theme. Select the **moon** to return to the dark theme. 23-PDF starts in dark mode, updates all open editor windows together and remembers your preference. Switching themes leaves document colors and pending edits intact.
- Choose the app language in the title bar. The editor remembers your choice and keeps pending text edits intact when you switch. The interface and offline OCR support English, Turkish, German, Spanish, French, Italian, Dutch, Polish, Portuguese, Russian and Japanese. The app starts in English. The interface language has no effect on recognition.
- Drag the inner edge of **Pages** or **Properties** left or right. Each panel remembers its width. Double-click a divider to restore its default. For keyboard access, Tab to a divider and press Left or Right. Hold Shift for larger steps, use Home or End for the limits and Enter to reset. Esc cancels an active drag.

## Edit text and images

- Click a text area once to edit it in **Properties → Text content**. Double-click to type directly on the page. Both fields share a draft. Drag the bottom-right corner of the panel text box to adjust its height.
- Enter inserts a line break. **Apply text** or Ctrl+Enter applies the entire draft in one undo step. Esc or the cancel button discards it. Ctrl+S saves the current draft directly.
- Leave **Original** selected in the font list to keep the existing typeface. Select part of a line and press Backspace to remove only those characters. Select a whole text object and press Delete to remove it. Choose a different font explicitly if the original cannot represent a new character.
- Check the status below the text editor after applying a change. **PDF font** means the page's own font was used. **Exact match on this PC** means the engine found a matching installed face. **Selected font** confirms the alternative you chose. The full original name and style appear below the font list.
- If the engine cannot render the replacement, the last successful preview stays visible and your replacement remains in **Text content**. Use **Choose font** to focus the list, revise the text or select **Undo** beside the error. Resolve the unsupported edit before saving.
- Single-click a line and choose **Edit paragraph** when several adjacent lines have a consistent style, spacing and left edge. Width controls wrapping. A paragraph edit is one undo step. Check the next paragraph after making text longer, since the editor does not move other objects out of its way.
- Change font, size, line height, bold, italic, color and placement under **Properties**. Drag objects or nudge them with the arrow keys. Hold Shift to move in larger steps.
- Choose **Add text** and click the page, or use **Add image** for a PNG or JPEG. Drag the bottom-right handle of a selected image to resize it. The aspect ratio is locked by default.
- Check **Show editable areas** to see the detected text and images. Click a page thumbnail or turn pages with Page Up, Page Down or the mouse wheel at a page boundary.
- **File → Save** updates the current file. **File → Save as** lets you keep the original and write a separate copy. The sample and new documents ask for a path on first save. If you are in read mode, choose **Edit PDF** first.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| New / open / return home | Ctrl+N / Ctrl+O / Ctrl+W |
| Save / save as | Ctrl+S / Ctrl+Shift+S |
| Edit / add text / pan | V / T / H |
| Select the previous or next text or image with the PDF page focused | Alt+Up / Alt+Down |
| Start typing in the center of the visible page | T, then Enter |
| Add image | Ctrl+Shift+I |
| Bold / italic | Ctrl+B / Ctrl+I |
| Undo / redo | Ctrl+Z / Ctrl+Y or Ctrl+Shift+Z |
| Duplicate text or an imported image / delete | Ctrl+D / Delete |
| Find editable text | Ctrl+F |
| Fit page / actual size | Ctrl+0 / Ctrl+1 |
| Zoom | Ctrl+wheel or Ctrl+plus/minus |
| Apply / cancel a text draft | Ctrl+Enter / Esc |
| Pan over an object | Hold Space and drag, or drag with the middle mouse button |
| Select multiple thumbnails | Ctrl+click or Shift+click |
| Select all pages with thumbnail focus | Ctrl+A |
| Previous / next page | Page Up / Page Down |

## Read a PDF

Documents open in the editor. The mode button names the destination. Click **Read mode** to start reading. This applies any open draft to the current session and hides the editing controls without saving to disk. Select a word by double-clicking or drag across recognized text, then copy with Ctrl+C. Search with Ctrl+F, zoom or drag an empty area to pan. The hand tool lets you pan over text. Scans without a text layer require OCR in the editor before text can be selected.

Click **Edit PDF** or press V to resume editing. The editor restores the Properties panel to its previous visibility and keeps your changes and undo history. Reading mode is a viewing preference and does not change PDF permissions.

## When editing could change the layout

The editor checks a temporary copy before editing a page. If the layout changes during the check, the editor offers two choices. Reading mode defers the question until you return to editing.

- **No** or Esc keeps this page view-only. You can reconsider in **Properties → Edit a copy of this page**.
- **Yes, continue** shows the regenerated page in place of the original. Check it carefully. Shading, gradients or text spacing can change during conversion. Use **Properties → Restore original page** to recover the original appearance and contents of that page without affecting other pages. Ctrl+Z reverses the restore.

Once you accept, the first save requires a separate file. The source PDF stays protected even after you undo the conversion. The restore button and undo history belong to the open session. After closing it, reopen the original PDF to recover its original appearance. Signed, protected, interactive and rotated pages retain their separate restrictions.

## Organize pages

- Choose **Organize** in the toolbar or **File → Organize Pages** to see the full grid. Adjust thumbnail size at the bottom. Double-click a page to edit it or press Esc to return.
- An amber dot marks an added or edited page in the sidebar and grid until you save or undo the change. A mint outline or check marks the selection. While a menu is open, use the arrow keys and Enter to choose an action or Esc to dismiss it.
- Choose **File → Add PDF**. The new pages appear at the end of the current document. The editor jumps to the first added page.
- Use Ctrl+click to toggle individual thumbnails and Shift+click to select a range. Ctrl+A selects all pages while the Pages panel has focus. Press Esc to return to the current page.
- Drag a page or selection to the insertion line. Pause near the upper or lower edge to scroll through a long document. Right-click to move pages up, down, to the top or to the bottom.
- **Remove page** or **Remove pages** removes the selection from the working document. At least one page must remain. Ctrl+Z and Ctrl+Y undo and redo page operations along with text and image edits.
- Right-click a single page for **Open as new PDF** or multiple pages for **Create a new PDF**. The new editor starts with the selected pages in document order, including current edits. Each window has its own history. The first save in the new window asks for a separate file.
- **Duplicate page** places a copy immediately after each selected page. Copies retain existing edits and can be edited independently.
- **Rotate** turns the selection clockwise by 90°, 180° or 270°. A page with an active PDF rotation can be organized, but its text and images become editable again only when upright.
- **Insert** in the organizer or the thumbnail menu adds a blank page or an entire PDF before the first or after the last selected page. A blank page matches the adjacent page dimensions.
- **Crop** accepts a draggable rectangle or percentages in steps of 0.1%. Left and right together can use at most 98%, as can top and bottom. Invalid values keep the last valid preview visible with a dashed outline. The percentages apply to all selected pages. Cropping hides content outside the crop box and leaves the underlying data intact.
- **Save** updates the current PDF with the displayed page order. Use **Save as** to preserve the original. Files added with **Add PDF** cannot be used as separate save destinations.

Page changes require an editable document. For signed inputs, open and save an unsigned copy before adding it. Protected files and interactive forms cannot be appended. The combined input snapshots, including converted pages and undone imports retained for history, and the resulting file each have a 256 MiB limit. Page reassembly can omit document-level features such as custom layers and attachments. Keep the original if you need these features.

## Extract and split

- **File → Extract Pages** writes one PDF containing the selected pages in the displayed order. The editor keeps the current file and its unsaved state.
- **File → Split PDF** creates several PDFs in a fresh subfolder of the chosen destination. Enter ascending ranges such as `1-3, 4, 5-8` or choose a fixed number of pages per file. Check the output count and omitted pages before continuing. The final part may be shorter.
- Both operations include current edits. Repeating a split assigns a new folder name. If a write fails, completed parts remain in the output folder.

## Recognize scans

Page-sized scans open centered in **Fit page**. Resizing either side panel refits the entire sheet. The original margins and PDF dimensions stay intact. Zoom in to check details and press Ctrl+0 to fit the page again. **Fit width** allows vertical scrolling without sideways movement.

When a zoomed page extends beyond the window, hold the left mouse button and drag on the scan or on a blank area to pan in either direction. Hold Space while dragging to pan over text or pictures without moving the objects. The middle mouse button and the hand tool also pan the view.

The editor treats an embedded image covering at least 80% of both visible page dimensions and 70% of its area as a fixed background. This includes some full-page photos. Recognized text, smaller pictures and images inserted during the current session remain editable.

Choose **OCR** beside **Read mode** in the editor, right-click a thumbnail or use OCR in the organizer. Select the current selection or the entire document and choose **Recognize text**. Each scanned page is assessed independently using bundled [Tesseract models](../assets/ocr/README.md). There is no language selection or network request. The engine compares sample lines across the 11 languages and can combine models when different lines favor different languages.

OCR processes image pages without existing text layers or annotations. It looks for horizontal printed text and can straighten a tilt of up to 5° when there are clear margins and enough lines to estimate the angle. The page keeps its original dimensions. On faint, blurry or low-resolution scans, the engine can compare readings at different contrast levels and scales. These filters only affect recognition.

- **Edit a paragraph.** Select a recognized line and choose **Edit paragraph** when adjacent lines form a paragraph. Check the line breaks before applying the change.
- **Edit a table.** Repeated gaps between columns help the editor identify separate cells. Select a cell to correct it without reflowing neighboring values. Irregular spacing and merged cells can still confuse the detector.
- **Check the type.** A scan contains pixels with no original font information. The editor estimates the family, weight, italics, size, position and ink color from the printed shapes. It uses supported Windows fonts or the bundled BIZ UDGothic for Japanese. A close match may still differ from the print.

Zoom in and compare names, accents, dates, amounts and decimal separators with the scan. Very blurry words may be misread or remain in the background image. Correct recognized text in **Properties** or undo the conversion in one step. Use **Save as** to keep the original scan. For large jobs, select smaller groups of pages.

## Compare PDFs

Choose **File → Compare PDFs** and select a second PDF. The left pane includes current edits. The right pane shows the second file. **Outlines** frames changed regions in red and can group nearby changes. Choose **Pixels** for the individual changed pixels or turn off **Highlight changes** to see the unmarked page. The measured percentage stays the same across these views. Use **Next change**, page controls or the previous-change arrow to review results. Zoom synchronizes scrolling between the panes.

Comparison pairs pages by position. A page inserted in the middle can shift later comparisons. The displayed percentage measures changed pixels at the preview resolution, with a small tolerance for rendering differences. Invisible changes such as metadata are outside the comparison.

## Signed PDFs

When 23-PDF detects a digital signature in an otherwise unprotected PDF, it asks whether to remove the editing restriction.

- **No** or Esc keeps the signed PDF open for viewing. Choose **Properties → Edit unsigned copy** to reconsider.
- **Yes** opens a separate copy in memory without the digital signatures, their form widgets or their validation data. The copy has no digital signature. Save it under a new name with Ctrl+S. The original signed file cannot be selected as the destination.
- Other editing restrictions remain in effect. Conversion failures leave the signed document open for viewing. 23-PDF detects digital signatures but does not validate signer identity or certificate trust. A handwritten mark drawn as ordinary page content is unaffected.

## Compatibility and safeguards

- The edit model targets top-level horizontal text and axis-aligned image objects. Rotated text, paths, nested Form XObjects, unusual encodings and invisible text may be skipped.
- With **Original** selected the worker reuses the PDF font resource. If the PDF contains only a subset of the characters, the worker checks for a uniquely matching static TrueType face installed on Windows by name and style. A local copy can have a different font version. If no usable match is available, the save stops and the document stays editable. Choose a different font in Properties or undo the edit.
- The typing field estimates text metrics with locally available fonts. Apply the edit to check the PDF rendering. Changing text can alter line width and kerning. New text, manual typeface changes and new bold or italic variants use the Windows font choices in the list. Complex-script shaping is not supported.
- Protected PDFs and documents with remaining interactive forms open for viewing when readable without a password. Rotated pages are view only. The worker checks a regenerated copy of each page for visible changes before allowing edits. This catches some unsupported gradients and character spacing. Pixel checks are approximate and cannot guarantee fidelity for every PDF.
- Edits are stored in memory relative to the original bytes. Until saved, they are lost if the app exits unexpectedly. The worker rebuilds the changed pages, checks their appearance, reopens a temporary file and replaces the destination after validation. If the source has changed externally, choose a different destination.
- This is an editing tool. Deleting an object does not guarantee the removal of sensitive data from metadata, other streams or other document structures. Do not use this version for secure redaction.
- Current limits include a 256 MiB PDF, a 24 MiB source image, 40 megapixels per image and 128 MiB of imported image data per session. Search covers detected editable areas. Save and preview share the same editing logic.
- The Windows packages are unsigned. See the [download and verification instructions](../README.md#download-and-install) before running them.
