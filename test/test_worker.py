"""Exercise the same JSON-line protocol as Electron, including saved file bytes.

Set PDF_WORKER_EXE to run these tests against a packaged worker instead.
"""
from base64 import b64decode
from contextlib import closing
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory, mkdtemp
from threading import Timer
import unittest
from unittest.mock import patch

from PIL import Image
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, NumberObject
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.colors import red, blue
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

from engine import worker

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "assets" / "example.pdf"


def new_text(page=0):
    return dict(page=page, id="new-label", type="text", x=36, y=42, w=180,
                h=25, text="İğde Zürich 23", size=18, font="Arial", bold=False,
                italic=False, color="#123456", baseline=16.56, lineHeight=21.6)


def protected_fixture(path, kind):
    if kind == "form":
        canvas = Canvas(str(path))
        canvas.acroForm.textfield(x=40, y=50, name="code", value="ABC")
        canvas.showPage()
        canvas.save()
        return
    pdf = PdfWriter()
    page = pdf.add_blank_page(300, 400)
    if kind == "rotation":
        page.rotate(90)
    elif kind == "encrypted":
        pdf.encrypt(user_password="", owner_password="test-owner")
    elif kind in ("signature", "signature-encrypted"):
        # Only exercise signature detection. This is not a valid signed document.
        signature = DictionaryObject({NameObject("/Type"): NameObject("/Sig")})
        field = DictionaryObject({
            NameObject("/FT"): NameObject("/Sig"),
            NameObject("/Subtype"): NameObject("/Widget"),
            NameObject("/V"): signature,
            NameObject("/Rect"): ArrayObject(map(NumberObject, (40, 50, 100, 70))),
        })
        fields = ArrayObject([field])
        pdf.root_object[NameObject("/AcroForm")] = DictionaryObject({NameObject("/Fields"): fields})
        page[NameObject("/Annots")] = fields
        if kind == "signature-encrypted":
            pdf.encrypt(user_password="", owner_password="test-owner")
    pdf.write(path)


def layout_fixture(kind):
    output = BytesIO()
    canvas = Canvas(output, pagesize=(500, 600))
    canvas.drawString(30, 550, "Ordinary page")
    canvas.showPage()
    if kind == "gradient":
        canvas.linearGradient(0, 0, 350, 350, [red, blue])
    else:
        run = canvas.beginText(30, 100)
        run.setCharSpace(8)
        run.setWordSpace(5)
        run.textOut("Hello world 23-PDF")
        canvas.drawText(run)
    canvas.drawString(30, 550, "Top")
    canvas.drawInlineImage(Image.new("RGB", (12, 12), "green"), 40, 350, 20, 20)
    canvas.showPage()
    canvas.save()
    return output.getvalue()


class LayoutCopyTests(unittest.TestCase):
    def test_accepted_copy_is_isolated_even_if_a_second_regeneration_changes_layout(self):
        original = layout_fixture("spacing")
        with closing(worker.Document(worker.Source(original))) as doc:
            self.assertEqual(doc.inspect(1)["readOnly"], worker.LAYOUT_RISK)
            with patch.object(worker, "MAX_PDF", doc.total_size), self.assertRaisesRegex(ValueError, "combined"):
                doc.derive("layoutCopy", [1], [])
            self.assertEqual(doc.count, 2)
            # Simulate a non-stabilizing operator in this copy only.
            with patch.object(worker.Source, "_check_layout", return_value=worker.LAYOUT_RISK):
                self.assertEqual(doc.derive("layoutCopy", [1], []), {"start": 2, "count": 1})
            self.assertIsNone(doc.inspect(2)["readOnly"])
            self.assertFalse(doc.inspect(2)["canEditLayout"])
            self.assertTrue(doc.inspect(1)["canEditLayout"])
            with self.assertRaisesRegex(ValueError, "layout"):
                doc.compose([0, 1], [new_text(1)])
            changes = [new_text(2)]
            output = doc.compose([0, 2], changes)
            self.assertIn(changes[0]["text"], PdfReader(BytesIO(output)).pages[1].extract_text())
            # Even a consented copy must match the editor's reopened preview.
            with patch.object(worker, "visibly_different", return_value=True), self.assertRaisesRegex(
                    ValueError, "Save cancelled"):
                doc.compose([0, 2], changes)
            self.assertEqual(doc.compose([0, 1], []), original)


class WorkerTests(unittest.TestCase):
    def setUp(self):
        if os.getenv("PDF_KEEP_TEST_FILES"):
            self.folder = Path(mkdtemp(prefix="23-pdf-worker-"))
        else:
            self.folder = Path(self.enterContext(TemporaryDirectory(prefix="23-pdf-worker-")))
        self.log = self.folder / "stderr.log"
        executable = os.getenv("PDF_WORKER_EXE")
        command = [executable] if executable else [sys.executable, "-u", "engine/worker.py"]
        with self.log.open("wb") as log:
            self.worker = subprocess.Popen(
                command, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=log, text=True, encoding="utf-8")
        self.request_id = 0
        self.addCleanup(self.stop_worker)

    def stop_worker(self):
        self.worker.stdin.close()
        try:
            self.worker.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.worker.kill()
            self.worker.wait()
            self.fail("Worker did not shut down on EOF")
        finally:
            self.worker.stdout.close()
        self.assertEqual(self.worker.returncode, 0, self.log.read_text(errors="replace"))

    def request(self, op, *, reject=False, **args):
        self.request_id += 1
        line = json.dumps(dict(op=op, id=self.request_id, **args), default=str, ensure_ascii=False)
        timer = Timer(45, self.worker.kill)
        timer.start()
        try:
            self.worker.stdin.write(line + "\n")
            self.worker.stdin.flush()
            reply = self.worker.stdout.readline()
        finally:
            timer.cancel()
        self.assertTrue(reply, f"Worker stopped during {op}: {self.log.read_text(errors='replace')}")
        result = json.loads(reply)
        self.assertEqual(result["id"], self.request_id)
        self.assertIs(result["ok"], not reject, f"{op}: {result.get('error')}")
        if reject:
            self.assertTrue(result["error"])
            return result["error"]
        return result["result"]

    def render(self, page=0, edits=()):
        url = self.request("render", page=page, scale=1, edits=edits)
        prefix, data = url.split(",", 1)
        self.assertEqual(prefix, "data:image/png;base64")
        return Image.open(BytesIO(b64decode(data))).convert("RGB")

    def sample(self):
        # Stay independent of concurrent regeneration and never save over a project asset.
        target = self.folder / "örnek.pdf"
        target.write_bytes(SAMPLE.read_bytes())
        info = self.request("open", path=target)
        self.assertEqual(info["count"], 2)
        self.assertIsNone(info["readOnly"])
        return target

    def title(self, page, expected):
        objects = self.request("inspect", page=page)["objects"]
        titles = [obj for obj in objects if obj.get("text") == expected]
        self.assertEqual(len(titles), 1, f"Expected one editable title {expected!r}")
        return dict(titles[0], page=page)

    def test_replace_text_and_preserve_other_page(self):
        source = self.sample()
        original = source.read_bytes()
        unchanged = self.render(1)
        title = self.title(0, "Above the lake")
        # The sample's standard Helvetica cannot encode dotless i. This case
        # exercises an explicit user font selection for new characters.
        edits = [dict(title, text="Göl kıyısı", useOriginal=False, font="Arial")]
        self.assertNotEqual(self.render(0, edits), self.render(0))
        output = self.folder / "Kayıt.pdf"
        self.request("save", path=output, edits=edits)
        self.assertEqual(source.read_bytes(), original)
        reader = PdfReader(output)
        self.assertEqual(len(reader.pages), 2)
        text = reader.pages[0].extract_text()
        self.assertIn("Göl kıyısı", text)
        self.assertNotIn("Above the lake", text)
        self.assertIn("Lake Brienz", text)
        self.assertEqual(reader.pages[1].extract_text(), PdfReader(source).pages[1].extract_text())
        # After Save As, undo to the original must still be possible.
        self.title(0, "Above the lake")
        self.request("open", path=output)
        self.title(0, "Göl kıyısı")
        self.assertEqual(self.render(1), unchanged)

    def test_edits_are_scoped_to_pages_and_saved_together(self):
        output = self.sample()
        first = self.title(0, "Above the lake")
        second = self.title(1, "Along the shore")
        edits = [dict(first, text="İzmir", useOriginal=False, font="Arial"), dict(second, text="Zürich")]
        self.request("save", path=output, edits=edits)
        self.request("open", path=output)
        self.title(0, "İzmir")
        self.title(1, "Zürich")
        self.assertFalse(list(self.folder.glob(".23-pdf-*.tmp")))

    def test_missing_glyph_does_not_force_a_font_change(self):
        source = self.sample()
        original = source.read_bytes()
        title = self.title(0, "Above the lake")
        edit = dict(title, text="İzmir kıyısı")
        failed = self.request("render", page=0, scale=1, edits=[edit], withFontInfo=True)
        self.assertEqual(failed["objectId"], title["id"])
        self.assertIn("Helvetica-Bold", failed["error"])
        self.assertNotIn("src", failed)
        for change, expected in [(dict(title, text="By the lake"), "pdf"),
                                 (dict(edit, font="Arial", useOriginal=False), "selected")]:
            result = self.request("render", page=0, scale=1, edits=[change], withFontInfo=True)
            self.assertEqual(result["fonts"], {title["id"]: expected})
            self.assertTrue(result["src"].startswith("data:image/png;base64,"))
        reason = self.request("save", path=source, edits=[edit], reject=True)
        self.assertIn("Helvetica-Bold", reason)
        self.assertEqual(source.read_bytes(), original)
        self.request("save", path=source, edits=[dict(title, text="Lake of Zürich")])
        self.request("open", path=source)
        changed = self.title(0, "Lake of Zürich")
        self.assertEqual(changed["originalFont"], "Helvetica-Bold")
        for key in ("size", "color", "bold", "italic", "baseline", "x", "y"):
            self.assertEqual(title[key], changed[key])

    def test_new_turkish_characters_use_matching_installed_verdana(self):
        source = self.folder / "subset.pdf"
        face = "Test-subset-Verdana"
        pdfmetrics.registerFont(TTFont(face, str(Path(os.environ["SystemRoot"]) / "Fonts" / "verdana.ttf")))
        canvas = Canvas(str(source))
        canvas.setFont(face, 21)
        canvas.drawString(50, 700, "Only ASCII")
        canvas.save()
        self.request("open", path=source)
        title = self.title(0, "Only ASCII")
        text = "Öğrenci, İstanbul ve Zürich"
        result = self.request("render", page=0, scale=1, edits=[dict(title, text=text)], withFontInfo=True)
        self.assertEqual(result["fonts"], {title["id"]: "local"})
        self.request("save", path=source, edits=[dict(title, text=text)])
        self.request("open", path=source)
        changed = self.title(0, text)
        self.assertEqual(changed["originalFont"], "Verdana")
        self.assertEqual(changed["size"], 21)
        self.assertEqual(PdfReader(source).pages[0].extract_text().strip(), text)

    def test_blank_page_text_and_image_roundtrip(self):
        self.assertEqual(self.request("blank")["count"], 1)
        self.assertEqual(self.request("inspect", page=0)["objects"], [])
        tile = self.folder / "tile.png"
        Image.new("RGB", (64, 32), "#ec1b3b").save(tile)
        asset = self.request("image", path=tile)
        self.assertEqual((asset["width"], asset["height"]), (64, 32))
        image = dict(page=0, id="new-picture", assetId=asset["assetId"], type="image",
                     x=50, y=100, w=128, h=64)
        output = self.folder / "new.pdf"
        self.request("save", path=output, edits=[new_text(), image])
        self.request("open", path=output)
        self.title(0, new_text()["text"])
        objects = self.request("inspect", page=0)["objects"]
        self.assertEqual(sum(item["type"] == "image" for item in objects), 1)
        red, green, blue = self.render().getpixel((100, 132))
        self.assertGreater(red, 200)
        self.assertLess(max(green, blue), 90)

    def test_invalid_requests_keep_previous_document_and_destination(self):
        source = self.sample()
        invalid = self.folder / "broken.pdf"
        invalid.write_bytes(b"This is not a PDF")
        self.request("open", path=invalid, reject=True)
        self.request("inspect", page=-1, reject=True)
        self.request("render", page=0, scale=0, edits=[], reject=True)
        self.request("save", path=invalid, edits=[new_text(2)], reject=True)
        self.assertEqual(invalid.read_bytes(), b"This is not a PDF")
        self.title(0, "Above the lake")
        self.request("save", path=invalid, edits=[])
        self.assertEqual(invalid.read_bytes(), source.read_bytes())

    @unittest.skipUnless(os.name == "nt", "Windows denies replace while the target is open")
    def test_failed_atomic_replace_cleans_up_and_keeps_target(self):
        self.request("blank")
        destination = self.folder / "locked.pdf"
        destination.write_bytes(b"Original contents")
        with destination.open("rb"):
            self.request("save", path=destination, edits=[], reject=True)
        self.assertEqual(destination.read_bytes(), b"Original contents")
        self.assertFalse(list(self.folder.glob(".23-pdf-*.tmp")))

    def test_unsupported_content_regeneration_never_overwrites_source(self):
        for kind in ("gradient", "spacing"):
            with self.subTest(kind=kind):
                source = self.folder / (kind + ".pdf")
                original = layout_fixture(kind)
                source.write_bytes(original)
                alias = self.folder / (kind + "-alias.pdf")
                os.link(source, alias)
                self.request("open", path=source)
                self.assertFalse(self.request("inspect", page=0)["canEditLayout"])
                self.assertEqual(self.request("inspect", page=0)["readText"], [])
                blocked = self.request("inspect", page=1)
                self.assertTrue(blocked["canEditLayout"])
                self.assertEqual(blocked["readOnly"], worker.LAYOUT_RISK)
                self.assertEqual(blocked["objects"], [])
                self.assertIn("Top", [item["text"] for item in blocked["readText"]])
                self.assertTrue(all(item["type"] == "text" for item in blocked["readText"]))
                forbidden = dict(blocked["readText"][0], page=1, text="Unauthorized")
                self.request("render", page=1, scale=1, edits=[forbidden], reject=True)
                before = self.render(1)
                self.request("save", path=source, edits=[new_text(1)], reject=True)
                for order, edits in (([0], []), ([0, 1], []), ([1], [new_text(1)]), ([True], [])):
                    self.request("derive", kind="layoutCopy", order=order, edits=edits, reject=True)

                copy = self.request("derive", kind="layoutCopy", order=[1], edits=[])
                self.assertEqual(copy, {"start": 2, "count": 1})
                self.assertNotEqual(self.render(2), before)
                self.assertEqual(self.render(1), before)
                self.assertEqual(self.request("inspect", page=1), blocked)
                self.assertFalse(self.request("inspect", page=2)["canEditLayout"])
                self.assertEqual(self.request("inspect", page=2)["readText"], [])
                self.request("derive", kind="layoutCopy", order=[2], edits=[], reject=True)
                edits = [dict(self.title(2, "Top"), text="Updated")]
                preview = self.render(2, edits)
                for path, order in ((source, [0, 2]), (alias, [0, 2]), (source, [0, 1])):
                    error = self.request("save", path=path, order=order, edits=[], reject=True)
                    self.assertEqual(error, "Choose another file to keep the source PDF unchanged.")

                output = self.folder / (kind + "-edited.pdf")
                self.request("save", path=output, edits=edits, order=[0, 2])
                self.assertEqual(source.read_bytes(), original)
                self.assertEqual(alias.read_bytes(), original)
                restored = self.folder / (kind + "-restored.pdf")
                self.request("save", path=restored, edits=[], order=[0, 1])
                self.assertEqual(restored.read_bytes(), original)
                self.assertEqual(self.request("open", path=output)["count"], 2)
                self.title(0, "Ordinary page")
                self.title(1, "Updated")
                self.assertEqual(self.render(1), preview)

    def test_unsigned_copy_requires_a_new_destination_even_without_edits(self):
        source = self.folder / "signed.pdf"
        protected_fixture(source, "signature")
        original = source.read_bytes()
        info = self.request("open", path=source)
        self.assertTrue(info["canRemoveSignature"])
        self.assertFalse(info["unsignedCopy"])
        self.request("save", path=source, edits=[], reject=True)
        copy = self.request("unsignedCopy")
        self.assertIsNone(copy["readOnly"])
        self.assertTrue(copy["unsignedCopy"])
        self.assertFalse(copy["canRemoveSignature"])
        self.request("unsignedCopy", reject=True)
        self.request("save", path=source, edits=[], reject=True)
        self.assertEqual(source.read_bytes(), original)
        output = self.folder / "unsigned.pdf"
        self.request("save", path=output, edits=[])
        self.assertEqual(source.read_bytes(), original)
        self.assertFalse(PdfReader(output).get_fields())
        reopened = self.request("open", path=output)
        self.assertIsNone(reopened["readOnly"])
        self.assertFalse(reopened["canRemoveSignature"])

    def test_view_only_documents_and_pages_reject_edits(self):
        for kind in ("form", "signature", "encrypted", "signature-encrypted", "rotation"):
            with self.subTest(kind=kind):
                source = self.folder / (kind + ".pdf")
                protected_fixture(source, kind)
                original = source.read_bytes()
                info = self.request("open", path=source)
                if kind != "signature":
                    self.assertFalse(info["canRemoveSignature"])
                    self.request("unsignedCopy", reject=True)
                if kind != "rotation":
                    self.assertTrue(info["readOnly"])
                page = self.request("inspect", page=0)
                self.assertTrue(page["readOnly"])
                self.assertFalse(page["canEditLayout"])
                self.assertEqual(page["objects"], [])
                self.assertEqual(page["readText"], [])
                self.request("derive", kind="layoutCopy", order=[0], edits=[], reject=True)
                self.render()
                self.request("save", path=source, edits=[new_text()], reject=True)
                self.assertEqual(source.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
