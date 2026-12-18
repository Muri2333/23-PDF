"""Use synthetic signature structures only. No private keys or customer PDFs."""

import unittest
from io import BytesIO

import pypdfium2 as pdfium
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject, ByteStringObject, DecodedStreamObject, DictionaryObject,
    NameObject, NumberObject, TextStringObject,
)
from reportlab.pdfgen.canvas import Canvas

from engine.unsigned import unsigned_copy


def _numbers(*values):
    return ArrayObject(NumberObject(value) for value in values)


def _fixture(*, mixed=False, empty=False, encrypted=False, xfa=False):
    initial = BytesIO()
    canvas = Canvas(initial, pagesize=(400, 400))
    canvas.setTitle("Signed document example")
    canvas.drawString(40, 360, "Text stays editable")
    canvas.linkURL("https://example.org/", (40, 350, 150, 380))
    if mixed:
        canvas.acroForm.textfield(x=40, y=250, name="code", value="ABC")
    canvas.showPage()
    canvas.drawString(40, 360, "Page two")
    canvas.save()

    writer = PdfWriter(clone_from=PdfReader(BytesIO(initial.getvalue())))
    root = writer.root_object
    if "/AcroForm" not in root:
        root[NameObject("/AcroForm")] = DictionaryObject({NameObject("/Fields"): ArrayObject()})
    form = root["/AcroForm"]
    if xfa:
        form[NameObject("/XFA")] = ArrayObject()
    form[NameObject("/SigFlags")] = NumberObject(3)
    field = DictionaryObject({
        NameObject("/FT"): NameObject("/Sig"),
        NameObject("/T"): TextStringObject("SignedField"),
        NameObject("/Kids"): ArrayObject(),
    })
    field_ref = writer._add_object(field)
    form["/Fields"].append(field_ref)
    form[NameObject("/CO")] = ArrayObject(form["/Fields"])
    if not empty:
        signature = DictionaryObject({
            NameObject("/Type"): NameObject("/Sig"),
            NameObject("/Contents"): ByteStringObject(b"SignatureBytes"),
            NameObject("/ByteRange"): _numbers(0, 1, 10, 20),
        })
        signature_ref = writer._add_object(signature)
        field[NameObject("/V")] = signature_ref
        root[NameObject("/Perms")] = DictionaryObject({NameObject("/DocMDP"): signature_ref})
        validation = DecodedStreamObject()
        validation.set_data(b"ValidationPayload")
        root[NameObject("/DSS")] = DictionaryObject({
            NameObject("/Certs"): ArrayObject([writer._add_object(validation)]),
        })
    for page in writer.pages:
        appearance = DecodedStreamObject()
        appearance.set_data(b"% WidgetAppearance\n1 0 0 rg 0 0 100 20 re f")
        appearance[NameObject("/Type")] = NameObject("/XObject")
        appearance[NameObject("/Subtype")] = NameObject("/Form")
        appearance[NameObject("/BBox")] = _numbers(0, 0, 100, 20)
        widget = DictionaryObject({
            NameObject("/Type"): NameObject("/Annot"),
            NameObject("/Subtype"): NameObject("/Widget"),
            NameObject("/Rect"): _numbers(60, 100, 160, 120),
            NameObject("/Parent"): field_ref,
            NameObject("/P"): page.indirect_reference,
            NameObject("/AP"): DictionaryObject({NameObject("/N"): writer._add_object(appearance)}),
        })
        widget_ref = writer._add_object(widget)
        field["/Kids"].append(widget_ref)
        if "/Annots" not in page:
            page[NameObject("/Annots")] = ArrayObject()
        page["/Annots"].append(widget_ref)
    if encrypted:
        writer.encrypt("", owner_password="test-only")
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


class UnsignedCopyTests(unittest.TestCase):
    def test_removes_widgets_and_signature_payloads_preserving_pages_and_links(self):
        source = _fixture()
        with pdfium.PdfDocument(source) as original:
            self.assertGreater(pdfium.raw.FPDF_GetSignatureCount(original), 0)
        result = unsigned_copy(source)
        self.assertNotEqual(result, source)
        for marker in (b"WidgetAppearance", b"ValidationPayload", b"/ByteRange", b"SignedField"):
            self.assertIn(marker, source)
            self.assertNotIn(marker, result)
        reader = PdfReader(BytesIO(result), strict=True)
        self.assertEqual(reader.metadata.title, "Signed document example")
        self.assertEqual(len(reader.pages), 2)
        self.assertEqual(reader.pages[0].extract_text().strip(), "Text stays editable")
        self.assertEqual(reader.pages[1].extract_text().strip(), "Page two")
        self.assertEqual(len(reader.pages[0]["/Annots"]), 1)
        self.assertEqual(reader.pages[0]["/Annots"][0].get_object()["/A"]["/URI"], "https://example.org/")
        self.assertNotIn("/Annots", reader.pages[1])
        for key in ("/AcroForm", "/DSS", "/Perms"):
            self.assertNotIn(key, reader.root_object)
        with pdfium.PdfDocument(result) as copy:
            self.assertEqual(pdfium.raw.FPDF_GetSignatureCount(copy), 0)
            self.assertEqual(copy.get_formtype(), 0)

    def test_mixed_form_keeps_non_signature_fields_and_their_widgets(self):
        result = unsigned_copy(_fixture(mixed=True))
        reader = PdfReader(BytesIO(result))
        self.assertEqual(reader.get_form_text_fields(), {"code": "ABC"})
        form = reader.root_object["/AcroForm"]
        self.assertNotIn("/SigFlags", form)
        self.assertEqual(len(form["/CO"]), 1)
        self.assertEqual(len(form["/Fields"]), 1)
        self.assertEqual(len(reader.pages[0]["/Annots"]), 2)
        with pdfium.PdfDocument(result) as copy:
            self.assertEqual(pdfium.raw.FPDF_GetSignatureCount(copy), 0)
            self.assertNotEqual(copy.get_formtype(), 0)

    def test_rejects_unsigned_encrypted_and_xfa(self):
        for option in ("empty", "encrypted", "xfa"):
            with self.subTest(option=option), self.assertRaises(ValueError):
                unsigned_copy(_fixture(**{option: True}))
        with self.assertRaises(ValueError):
            unsigned_copy(unsigned_copy(_fixture()))


if __name__ == "__main__":
    unittest.main()
