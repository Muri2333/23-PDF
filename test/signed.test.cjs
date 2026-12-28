'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {_electron} = require('playwright-core')

const root = path.resolve(__dirname,'..')
const python = path.join(root,'.venv','Scripts','python.exe')
function runPython(script, ...files) {
  execFileSync(python,['-X','utf8','-c',script,...files],{windowsHide:true})
}

// The widget and its value exercise signature detection, not certificate validity.
const makeSignature = `
import sys
import pypdfium2 as pdfium
from pypdf import PdfWriter
from pypdf.generic import (ArrayObject, ByteStringObject, DictionaryObject,
                           NameObject as N, NumberObject, TextStringObject)
sample, source = sys.argv[1:]
pdf = PdfWriter(clone_from=sample)
signature = pdf._add_object(DictionaryObject({
    N("/Type"): N("/Sig"),
    N("/Filter"): N("/Adobe.PPKLite"),
    N("/SubFilter"): N("/adbe.pkcs7.detached"),
    N("/Contents"): ByteStringObject(b"synthetic signature"),
    N("/ByteRange"): ArrayObject(map(NumberObject, [0, 10, 30, 15])),
}))
field = pdf._add_object(DictionaryObject({
    N("/Type"): N("/Annot"),
    N("/Subtype"): N("/Widget"),
    N("/FT"): N("/Sig"),
    N("/T"): TextStringObject("Test signature"),
    N("/V"): signature,
    N("/Rect"): ArrayObject(map(NumberObject, [40, 5, 120, 20])),
    N("/P"): pdf.pages[0].indirect_reference,
}))
pdf.root_object[N("/AcroForm")] = DictionaryObject({N("/Fields"):ArrayObject([field])})
pdf.pages[0][N("/Annots")] = ArrayObject([field])
pdf.write(source)
with pdfium.PdfDocument(source) as doc:
    assert pdfium.raw.FPDF_GetSignatureCount(doc) == 1
`

const checkCopy = `
import sys
import pypdfium2 as pdfium
from pypdf import PdfReader
copy, title = sys.argv[1:]
pdf = PdfReader(copy)
assert not pdf.get_fields()
assert not pdf.pages[0].get("/Annots")
text = pdf.pages[0].extract_text()
assert title in text and "Above the lake" not in text
assert "Along the shore" in pdf.pages[1].extract_text()
with pdfium.PdfDocument(copy) as doc:
    assert pdfium.raw.FPDF_GetSignatureCount(doc) == 0
`

test('signed PDF needs consent, then only saves an editable unsigned copy', {timeout:90000}, async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'23-pdf-signed-'))
  const source = path.join(profile,'signed-source.pdf')
  const output = path.join(profile,'editable-copy.pdf')
  const executable = process.env.PDF_APP_EXE
  let app
  t.after(async () => {
    try {
      if (app) await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally {
      if (app) await app.close().catch(()=>{})
      if (!process.env.PDF_KEEP_TEST_FILES) await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:200})
    }
  })
  runPython(makeSignature,path.join(root,'assets','example.pdf'),source)
  const original = await fs.readFile(source)
  app = await _electron.launch({
    executablePath:executable || require('electron'),
    args:[...(executable ? [] : [root]),'--user-data-dir='+profile]
  })
  await app.evaluate(({dialog},{source,output})=>{
    const trace = globalThis.dialogTrace = {questions:[],savePaths:[]}
    let opens = 0
    dialog.showOpenDialog = async()=>({canceled:false,filePaths:[++opens <= 2 ? source : output]})
    dialog.showMessageBox = async (...args)=>{
      const {buttons,defaultId,cancelId} = args.at(-1)
      trace.questions.push({buttons,defaultId,cancelId})
      return {response:trace.questions.length === 1 ? 1 : 0}
    }
    dialog.showSaveDialog = async (...args)=>{
      trace.savePaths.push(args.at(-1).defaultPath)
      return {canceled:false,filePath:trace.savePaths.length === 1 ? source : output}
    }
  },{source,output})
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  const trace = ()=>app.evaluate(()=>globalThis.dialogTrace)
  const question = {buttons:['Yes','No'],defaultId:1,cancelId:1}
  const open = async()=>{
    await page.click('#openHome')
    await page.waitForSelector('#raster[src]')
  }

  await open()
  assert.deepEqual((await trace()).questions,[question])
  assert.equal(await page.isDisabled('#text'),true)
  await page.click('#fileMenuButton')
  assert.equal(await page.isDisabled('#save'),true)
  assert.equal(await page.isDisabled('#saveAs'),true)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.object.text').count(),0)
  assert.deepEqual(await fs.readFile(source),original)

  // A declined prompt can be revisited on the current page, with fresh consent.
  await page.click('#next')
  await page.waitForFunction(()=>document.querySelector('#page').value === '2')
  await page.click('#unsignedCopy')
  await page.waitForSelector('.object.text')
  assert.deepEqual((await trace()).questions,[question,question])
  assert.equal(await page.inputValue('#page'),'2')
  assert.equal(await page.isVisible('#unsignedCopy'),false)
  assert.equal(await page.isEnabled('#save'),true)
  assert.equal((await trace()).savePaths.length,0)
  assert.deepEqual(await fs.readFile(source),original)

  await page.click('#homeBtn')
  await page.click('#discard')
  await open()
  assert.deepEqual((await trace()).questions,[question,question,question])
  assert.equal(await page.isEnabled('#save'),true)
  const panel = page.locator('#panelText')
  await page.click('.object.text[data-id="t9"]')
  assert.equal(await panel.inputValue(),'Above the lake')
  const replacement = 'An editable copy'
  await panel.fill(replacement)
  await panel.press('Control+s')
  await page.waitForFunction(()=>!document.body.classList.contains('busy'))
  const {savePaths} = await trace()
  assert.equal(savePaths.length,1)
  assert.equal(savePaths[0],path.join(profile,'signed-source - unsigned.pdf'))
  assert.deepEqual(await fs.readFile(source),original)
  assert.ok((await page.title()).startsWith('*'))

  await page.keyboard.press('Control+s')
  await page.waitForFunction(()=>document.title.startsWith('editable-copy.pdf'))
  assert.equal((await trace()).savePaths.length,2)
  assert.deepEqual(await fs.readFile(source),original)
  runPython(checkCopy,output,replacement)
  await page.click('#homeBtn')
  await open()
  assert.equal((await trace()).questions.length,3)
  await page.click('.object.text[data-id="t9"]')
  assert.equal(await panel.inputValue(),replacement)
  assert.deepEqual(errors,[])
})
