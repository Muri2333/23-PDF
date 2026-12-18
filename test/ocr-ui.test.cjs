'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')

const root = path.resolve(__dirname,'..')
const python = path.join(root,'.venv','Scripts','python.exe')
const run = (script,file) => execFileSync(python,['-B','-X','utf8','-c',script,file],
  {cwd:root,windowsHide:true,encoding:'utf8'})

test('OCR converts a scan to editable text and saves a searchable copy', {timeout:90000}, async t => {
  const temp = path.join(root,'tmp')
  await fs.mkdir(temp,{recursive:true})
  const dir = await fs.mkdtemp(path.join(temp,'ocr-ui-'))
  const source = path.join(dir,'scan.pdf')
  const output = path.join(dir,'recognized.pdf')
  run('import sys; from pathlib import Path; from test.test_ocr import fixture; '+
      'Path(sys.argv[1]).write_bytes(fixture("Invoice 12345",None))',source)
  const original = await fs.readFile(source)
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({
    executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+path.join(dir,'profile'),source]
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(20000)
  t.after(async () => {
    try {
      if (!t.passed && !page.isClosed()) await page.screenshot({path:path.join(dir,'failure.png')})
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  await app.evaluate(({dialog},file)=>{
    dialog.showSaveDialog = async()=>({canceled:false,filePath:file})
    dialog.showOpenDialog = async()=>({canceled:false,filePaths:[file]})
    dialog.showMessageBoxSync = ()=>1
  },output)

  const ready = () => page.waitForFunction(()=>!document.body.classList.contains('busy') &&
    document.querySelector('#raster').naturalWidth > 0)
  const text = page.locator('.object.text')
  await ready()
  assert.equal(await page.locator('.object.image').count(),0)
  assert.equal(await text.count(),0)
  assert.equal(await page.getAttribute('#page','max'),'2')

  assert.equal(await page.locator('#select + #ocrButton').count(),1)
  await page.click('#ocrButton')
  await page.waitForSelector('#ocrDialog')
  await page.selectOption('#ocrScope','selection')
  assert.equal(await page.locator('#ocrLanguage').count(),0)
  assert.match(await page.innerText('#ocrDialog .autoLanguage'),/automatically/)
  await page.click('#ocrApply')
  await page.waitForSelector('#ocrDialog',{state:'hidden'})
  await page.waitForSelector('.object.text')
  await ready()
  assert.equal(await text.count(),1)
  assert.equal(await page.locator('.object.image').count(),0)
  assert.ok((await page.title()).startsWith('*'))

  // Undo restores the unrecognized scan. Redo must recover editable objects.
  await page.click('#undo')
  await page.waitForSelector('.object.text',{state:'hidden'})
  await ready()
  assert.ok(!(await page.title()).startsWith('*'))
  await page.click('#redo')
  await page.waitForSelector('.object.text')
  await ready()
  await text.click()
  assert.equal(await page.inputValue('#panelText'),'Invoice 12345')
  const replacement = 'Invoice 54321'
  await page.fill('#panelText',replacement)
  await page.click('#saveAs')
  await page.waitForFunction(()=>document.title.startsWith('recognized.pdf'))
  const contents = run('import sys,json; from pypdf import PdfReader; '+
    'print(json.dumps([p.extract_text().strip() for p in PdfReader(sys.argv[1]).pages]))',output)
  assert.deepEqual(JSON.parse(contents),[replacement,'Digital text'])
  assert.deepEqual(await fs.readFile(source),original)

  await page.click('#homeBtn')
  await page.click('#openHome')
  await ready()
  await page.click('#search')
  await page.fill('#query',replacement)
  await page.waitForSelector('.selected.match')
  assert.equal(await page.inputValue('#panelText'),replacement)

  // A different interface language must not force its model onto the whole file.
  const collection = path.join(dir,'multilingual.pdf')
  const converted = path.join(dir,'all-pages.pdf')
  const phrases = ['Lake Zurich 2026','İstanbul Türkiye','Grüße aus Zürich','Buenos días',
    'Bonjour Paris','Bom dia Lisboa','Buongiorno Roma','Привет Москва','Dzień dobry','Goedemorgen','日本語の文書']
  run('import sys; from pathlib import Path; from test.test_ocr import fixture,japanese_font; '+
    'lines='+JSON.stringify(phrases)+'; lines[-1]=[(lines[-1],japanese_font())]; '+
    'Path(sys.argv[1]).write_bytes(fixture(*lines))',collection)
  const collectionBytes = await fs.readFile(collection)
  await app.evaluate(({dialog},{collection,converted})=>{
    dialog.showOpenDialog = async()=>({canceled:false,filePaths:[collection]})
    dialog.showSaveDialog = async()=>({canceled:false,filePath:converted})
  },{collection,converted})
  await page.click('#homeBtn')
  await page.selectOption('#appLanguage','tr')
  await page.waitForFunction(()=>document.documentElement.lang === 'tr')
  await page.click('#openHome')
  await ready()
  assert.equal(await page.getAttribute('#page','max'),String(phrases.length))
  await page.click('#ocrButton')
  await page.selectOption('#ocrScope','all')
  await page.click('#ocrApply')
  await page.waitForSelector('.object.text',{timeout:45000})
  await ready()
  await page.click('#saveAs')
  await page.waitForFunction(()=>document.title.startsWith('all-pages.pdf'))
  const recognized = run('import sys,json; from pypdf import PdfReader; '+
    'print(json.dumps([p.extract_text().strip() for p in PdfReader(sys.argv[1]).pages]))',converted)
  assert.deepEqual(JSON.parse(recognized),phrases)
  assert.deepEqual(await fs.readFile(collection),collectionBytes)
  assert.deepEqual(errors,[])
})
