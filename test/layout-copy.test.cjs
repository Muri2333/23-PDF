'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')

const root = path.resolve(__dirname,'..')
const python = path.join(root,'.venv','Scripts','python.exe')
function runPython(script,file) {
  execFileSync(python,['-X','utf8','-c',script,file],{windowsHide:true})
}

const makeDocument = `
import sys
from reportlab.lib.colors import red, blue
from reportlab.pdfgen.canvas import Canvas
canvas = Canvas(sys.argv[1], pagesize=(500, 600))
canvas.linearGradient(0, 0, 350, 350, [red, blue])
canvas.drawString(30, 550, "Gradient original")
canvas.showPage()
canvas.drawString(30, 550, "Plain original")
canvas.showPage()
canvas.save()
`

const checkCopy = `
import sys
from pypdf import PdfReader
pdf = PdfReader(sys.argv[1])
assert len(pdf.pages) == 2
first, second = (page.extract_text() for page in pdf.pages)
assert "Gradient edited" in first and "Gradient original" not in first, first
assert "Plain edited" in second and "Plain original" not in second, second
`

test('layout changes need consent, can be restored per page and only save to a copy', {timeout:90000}, async t=>{
  const tmp = path.join(root,'tmp')
  await fs.mkdir(tmp,{recursive:true})
  const profile = await fs.mkdtemp(path.join(tmp,'layout-copy-'))
  const source = path.join(profile,'gradient.pdf')
  const output = path.join(profile,'edited.pdf')
  runPython(makeDocument,source)
  const original = await fs.readFile(source)
  const executable = process.env.PDF_APP_EXE
  const app = await _electron.launch({
    executablePath:executable || require('electron'),
    args:[...(executable ? [] : [root]),'--user-data-dir='+profile]
  })
  let page
  t.after(async()=>{
    try {
      if (!t.passed && page && !page.isClosed()) await page.screenshot({path:path.join(profile,'failure.png')})
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  await app.evaluate(({dialog},{source,output})=>{
    const trace = globalThis.dialogTrace = {questions:[],savePaths:[]}
    dialog.showOpenDialog = async()=>({canceled:false,filePaths:[source]})
    dialog.showMessageBox = async (...args)=>{
      const {buttons,defaultId,cancelId} = args.at(-1)
      trace.questions.push({buttons,defaultId,cancelId})
      return {response:trace.questions.length === 2 ? 0 : 1}
    }
    dialog.showSaveDialog = async (...args)=>{
      trace.savePaths.push(args.at(-1).defaultPath)
      return {canceled:false,filePath:trace.savePaths.length === 1 ? source : output}
    }
  },{source,output})
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  const trace = ()=>app.evaluate(()=>globalThis.dialogTrace)
  const question = {buttons:['Yes, continue','No'],defaultId:1,cancelId:1}
  const panel = page.locator('#panelText')
  const idle = ()=>page.waitForFunction(()=>!document.body.classList.contains('busy'))
  async function viewOnly() {
    await page.waitForSelector('#editLayoutCopy')
    await idle()
    assert.equal(await page.inputValue('#page'),'1')
    assert.equal(await page.isDisabled('#text'),true)
    assert.equal(await page.locator('.object.text').count(),0)
    assert.equal(await panel.isVisible(),false)
    assert.equal(await page.isVisible('#restoreOriginalPage'),false)
  }
  async function selectText(expected) {
    await page.waitForSelector('.object.text')
    await idle()
    assert.equal(await page.isEnabled('#text'),true)
    if (!await panel.isVisible()) await page.click('.object.text')
    assert.equal(await panel.inputValue(),expected)
  }
  async function editText(before,after) {
    await selectText(before)
    await panel.fill(after)
    await page.click('#apply')
    assert.equal(await panel.inputValue(),after)
  }

  await page.click('#openHome')
  await page.waitForSelector('#raster[src]')
  await viewOnly()
  assert.deepEqual((await trace()).questions,[question])
  assert.equal((await page.title()).startsWith('*'),false)
  assert.deepEqual(await fs.readFile(source),original)

  // Declining protects only the page with the unsupported gradient.
  await page.click('#next')
  await editText('Plain original','Plain edited')
  await page.click('#previous')
  await viewOnly()
  assert.deepEqual((await trace()).questions,[question])
  await page.click('#editLayoutCopy')
  await editText('Gradient original','Gradient edited')
  assert.deepEqual((await trace()).questions,[question,question])

  // Restore is available while the text is selected and preserves the other page.
  await page.click('#restoreOriginalPage')
  await viewOnly()
  await page.click('#next')
  await selectText('Plain edited')
  await page.click('#previous')
  await viewOnly()
  await page.click('#undo')
  await selectText('Gradient edited')
  await page.click('#redo')
  await viewOnly()
  await page.click('#undo')
  await selectText('Gradient edited')
  await page.click('#undo')
  await selectText('Gradient original')
  await page.click('#redo')
  await selectText('Gradient edited')
  assert.deepEqual(await trace(),{questions:[question,question],savePaths:[]})

  // Ctrl+S must show Save As and reject the source as a destination.
  await page.keyboard.press('Control+s')
  await idle()
  assert.equal((await trace()).savePaths.length,1)
  assert.ok((await page.title()).startsWith('*'))
  assert.deepEqual(await fs.readFile(source),original)
  await page.keyboard.press('Control+s')
  await page.waitForFunction(()=>document.title.startsWith('edited.pdf'))
  assert.equal((await trace()).savePaths.length,2)
  assert.deepEqual((await trace()).questions,[question,question])
  assert.deepEqual(await fs.readFile(source),original)
  runPython(checkCopy,output)
  // Keep the rollback available even after saving a copy. A later save
  // updates only that copy, with the other page's approved changes intact.
  await page.click('#restoreOriginalPage')
  await viewOnly()
  await page.keyboard.press('Control+s')
  await page.waitForFunction(()=>document.title.startsWith('edited.pdf'))
  runPython(`
import sys
from pypdf import PdfReader
first, second = PdfReader(sys.argv[1]).pages
assert "Gradient original" in first.extract_text()
assert "/Shading" in first["/Resources"]
assert "Plain edited" in second.extract_text()
`,output)
  assert.deepEqual(await fs.readFile(source),original)
  assert.equal((await trace()).savePaths.length,2)
  assert.deepEqual(errors,[])
})
