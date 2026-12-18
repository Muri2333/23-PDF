# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = [
#   "pyHanko==0.38.2",
#   "pypdf==7.4.0",
#   "pypdfium2==5.15.2",
#   "Pillow==13.0.0",
# ]
# ///
"""Verify 23-PDF with disposable signatures. Pass a packaged worker path to test a build."""
from contextlib import closing
from datetime import datetime, timezone, timedelta
from io import BytesIO
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from asn1crypto import keys, x509 as asnx509
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from PIL import ImageChops
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign import fields, signers
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko.stamp import TextStampStyle
from pyhanko_certvalidator import ValidationContext
from pyhanko_certvalidator.registry import SimpleCertificateStore
import pypdfium2 as pdfium
from pypdf import PdfReader

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
SAMPLE = ROOT / 'assets/example.pdf'
PAPER = SAMPLE.read_bytes()
BOX = (270, 14, 442, 53)
WORKER = ([str(Path(sys.argv[1]).resolve())] if len(sys.argv) > 1 else
          [str(ROOT / '.venv/Scripts/python.exe'), '-u', str(ROOT / 'engine/worker.py')])

def sign(data, label, combined=True, certify=False, box=BOX):
    secret = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    identifier = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, 'Disposable test only')])
    now = datetime.now(timezone.utc)
    certificate = (x509.CertificateBuilder().subject_name(identifier).issuer_name(identifier)
                   .serial_number(x509.random_serial_number()).public_key(secret.public_key())
                   .not_valid_before(now-timedelta(minutes=2)).not_valid_after(now+timedelta(hours=1))
                   .add_extension(x509.KeyUsage(True,True,False,False,False,False,False,None,None),critical=True)
                   .sign(secret, hashes.SHA256()))
    asn_certificate = asnx509.Certificate.load(certificate.public_bytes(serialization.Encoding.DER))
    signing_key = keys.PrivateKeyInfo.load(secret.private_bytes(serialization.Encoding.DER,
        serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    signer = signers.SimpleSigner(asn_certificate, signing_key, SimpleCertificateStore())
    sig = signers.PdfSigner(signers.PdfSignatureMetadata(field_name=label, certify=certify),
        signer=signer, stamp_style=TextStampStyle(stamp_text="TEST SIGNATURE"),
        new_field_spec=fields.SigFieldSpec(label, box=box, combine_annotation=combined))
    output = BytesIO()
    sig.sign_pdf(IncrementalPdfFileWriter(BytesIO(data)),output=output)
    return output.getvalue()

def verify_signature(data, count):
    signed = PdfFileReader(BytesIO(data)).embedded_signatures
    assert len(signed) == count
    for sig in signed:
        ctx = ValidationContext(trust_roots=[sig.signer_cert], allow_fetching=False)
        report = validate_pdf_signature(sig, signer_validation_context=ctx)
        assert report.intact and report.valid
        print('CMS', report.summary())
    with pdfium.PdfDocument(data) as doc:
        assert pdfium.raw.FPDF_GetSignatureCount(doc) == count

def pixels(data, page=0):
    with pdfium.PdfDocument(data) as doc:
        if doc.get_formtype(): doc.init_forms()
        with closing(doc[page]) as current:
            with closing(current.render(scale=1,rev_byteorder=True)) as bitmap:
                return bitmap.to_pil().convert('RGB')

def check(data, directory, count=1):
    src = directory / 'original.pdf'
    dst = directory / 'edited.pdf'
    src.write_bytes(data)
    verify_signature(data,count)
    expected = pixels(PAPER)
    baseline = ImageChops.difference(expected,pixels(data)).getbbox()
    print('Original visible signature bbox',baseline)
    assert baseline is not None
    with subprocess.Popen(WORKER, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          encoding='utf-8',text=True, cwd=HERE, creationflags=subprocess.CREATE_NO_WINDOW) as worker:
        def send(op, **payload):
            worker.stdin.write(json.dumps({'id':1,'op':op,**payload},default=str)+'\n')
            worker.stdin.flush()
            reply=json.loads(worker.stdout.readline())
            assert reply['ok'], reply
            return reply['result']
        start = send('open',path=src)
        print('Original',start)
        assert start['canRemoveSignature'] and start['readOnly']
        unsigned = send('unsignedCopy')
        print('Unsigned',unsigned)
        assert not unsigned['readOnly']
        items = send('inspect',page=0)['objects']
        heading=next(o for o in items if o.get('text')=='Above the lake')
        send('save',path=dst,edits=[dict(heading,page=0,text='Lake Brienz')])
        worker.stdin.close()
        assert worker.wait(timeout=10)==0
    copy = dst.read_bytes()
    verify_signature(copy,0)
    reader=PdfReader(BytesIO(copy))
    assert not reader.get_fields()
    assert b'/ByteRange' not in copy
    assert b'Disposable test only' not in copy
    heading=reader.pages[0].extract_text()
    assert 'Lake Brienz' in heading and 'Above the lake' not in heading
    assert len(reader.pages)==2
    diff = ImageChops.difference(expected,pixels(copy)).getbbox()
    print('Edited vs unsigned sample pixel difference bbox',diff)
    assert diff and diff[3]<180, diff
    assert ImageChops.difference(pixels(PAPER,1),pixels(copy,1)).getbbox() is None
    assert src.read_bytes()==data
    verify_signature(src.read_bytes(),count)
    print('Original SHA-256',hashlib.sha256(data).hexdigest(),'unchanged')

if __name__ == '__main__':
    for title, combined, certify, n in [
        ('Combined widget', True, False, 1),
        ('Separate widget', False, False, 1),
        ('Certified PDF', True, True, 1),
        ('Two signers', True, False, 2),
    ]:
        print(title, flush=True)
        signed = sign(PAPER, 'QA-1', combined, certify)
        if n == 2:
            signed = sign(signed, 'QA-2', box=(75, 14, 250, 53))
        with tempfile.TemporaryDirectory(prefix='23-pdf-signature-') as folder:
            check(signed, Path(folder), n)
        assert SAMPLE.read_bytes() == PAPER
    print('PASS')
