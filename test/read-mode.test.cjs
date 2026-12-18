'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')

const root = path.resolve(__dirname,'..')
const python = path.join(root,'.venv','Scripts','python.exe')
const makeDocument = `
import sys
from reportlab.lib.colors import red, blue
from reportlab.pdfgen.canvas import Canvas
canvas = Canvas(sys.argv[1], pagesize=(500, 600))
canvas.setFont("Helvetica", 22)
canvas.drawString(40, 500, "Original title")
canvas.showPage()
canvas.linearGradient(0, 0, 350, 350, [red, blue])
canvas.drawString(30, 550, "Gradient page")
canvas.showPage()
canvas.save()
`

test('read mode keeps drafts and history, blocks edits and defers layout consent', {timeout:90000}, async t=>{
  const tmp = path.join(root,'tmp')
  await fs.mkdir(tmp,{recursive:true})
  const dir = await fs.mkdtemp(path.join(tmp,'read-mode-'))
  const source = path.join(dir,'reading.pdf')
  execFileSync(python,['-B','-X','utf8','-c',makeDocument,source],{windowsHide:true})
  const original = await fs.readFile(source)
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({
    executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+path.join(dir,'profile')]
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  t.after(async()=>{
    try {
      if (!t.passed && !page.isClosed()) await page.screenshot({path:path.join(dir,'failure.png')})
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  await app.evaluate(({dialog},file)=>{
    globalThis.questions = []
    dialog.showOpenDialog = async()=>({canceled:false,filePaths:[file]})
    dialog.showMessageBox = async (...args)=>{
      globalThis.questions.push(args.at(-1).buttons)
      return {response:1}
    }
  },source)
  const questions = ()=>app.evaluate(()=>globalThis.questions)
  const label = async()=> (await page.textContent('#select')).trim()
  const atPage = number=>page.waitForFunction(n=>
    document.querySelector('#page').value === String(n) && document.querySelector('#raster').naturalWidth > 0 &&
    !document.body.classList.contains('busy'),number)
  const readText = page.locator('#layer span.readText')
  const assertReading = async()=>{
    await page.waitForSelector('#viewport[data-mode="read"]')
    assert.equal(await label(),'Edit PDF')
    assert.equal(await page.getAttribute('#select','title'),'Switch to Edit PDF (V)')
    assert.equal(await page.getAttribute('#select svg:visible use','href'),'icons.svg#MousePointer2')
    assert.equal(await page.isVisible('#props'),false)
    assert.equal(await page.isVisible('#inline'),false)
    assert.equal(await page.locator('.object').count(),0)
    for (const id of ['ocrButton','text','image','organizePages','undo','redo']) {
      const button = page.locator('#'+id)
      assert.ok(await button.isHidden() || await button.isDisabled(),id+' should be unavailable')
    }
  }
  const assertEditing = async(propsVisible)=>{
    await page.waitForSelector('.object.text')
    assert.equal(await label(),'Read mode')
    assert.equal(await page.getAttribute('#select','title'),'Switch to read mode')
    assert.equal(await page.getAttribute('#select svg:visible use','href'),'icons.svg#BookOpen')
    assert.equal(await page.isVisible('#props'),propsVisible)
    assert.equal(await readText.count(),0)
    assert.equal(await page.isEnabled('#text'),true)
  }

  await page.click('#openHome')
  await atPage(1)
  await assertEditing(true)
  await page.click('.object.text')
  assert.equal(await page.inputValue('#panelText'),'Original title')
  await page.fill('#panelText','Edited title')
  await page.click('#select')
  await assertReading()
  assert.equal(await readText.textContent(),'Edited title')

  // A real word selection must not start an editor or allow edit shortcuts.
  await readText.dblclick({position:{x:8,y:8}})
  assert.equal(await page.evaluate(()=>window.getSelection().toString().trim()),'Edited')
  await page.focus('#viewport')
  for (const key of ['t','Enter','Delete','Control+z']) await page.keyboard.press(key)
  await assertReading()
  assert.equal(await readText.textContent(),'Edited title')
  await page.click('#hand')
  assert.equal(await page.getAttribute('#hand','aria-pressed'),'true')
  assert.equal(await page.isVisible('#props'),false)
  await page.click('#hand')
  await assertReading()
  const width = ()=>page.locator('#paper').evaluate(el=>el.offsetWidth)
  const beforeZoom = await width()
  await page.click('#plus')
  assert.ok(await width() > beforeZoom)
  await page.click('#fit')
  await assertReading()

  // Thumbnail navigation is allowed, but neither the menu nor drag may change the PDF.
  const first = page.locator('.thumb[data-index="0"]')
  const second = page.locator('.thumb[data-index="1"]')
  await first.click({button:'right'})
  assert.equal(await page.isVisible('#pageMenu'),false)
  await page.focus('#thumbnails')
  await page.keyboard.press('Shift+F10')
  assert.equal(await page.isVisible('#pageMenu'),false)
  await page.keyboard.press('Delete')
  const from = await first.boundingBox()
  const to = await second.boundingBox()
  await page.mouse.move(from.x+from.width/2,from.y+from.height/2)
  await page.mouse.down()
  await page.mouse.move(to.x+to.width/2,to.y+to.height-10,{steps:6})
  assert.equal(await page.isVisible('#dragLabel'),false)
  await page.mouse.up()
  await first.click()
  await atPage(1)
  assert.equal(await page.textContent('#count'),'2')
  assert.equal(await readText.textContent(),'Edited title')
  await assertReading()

  // Returning to edit keeps exactly the original undoable text change.
  await page.click('#select')
  await assertEditing(true)
  await page.click('#undo')
  assert.equal(await page.inputValue('#panelText'),'Original title')
  assert.equal((await page.title()).startsWith('*'),false)
  await page.click('#redo')
  assert.equal(await page.inputValue('#panelText'),'Edited title')
  await page.click('#toggleProps')
  await page.click('#select')
  await assertReading()
  await page.click('#select')
  await assertEditing(false)
  await page.click('#toggleProps')

  // Viewing and searching across the gradient page must not request permission to edit it.
  await page.click('#select')
  await page.click('#next')
  await atPage(2)
  await assertReading()
  assert.equal(await readText.textContent(),'Gradient page')
  assert.deepEqual(await questions(),[])
  await page.keyboard.press('Control+f')
  await page.fill('#query','Edited title')
  await atPage(1)
  assert.equal(await page.textContent('#matches'),'1 / 1')
  await page.click('#closeFind')
  await assertReading()
  await second.click()
  await atPage(2)
  await assertReading()
  assert.deepEqual(await questions(),[])
  await page.click('#select')
  await page.waitForSelector('#editLayoutCopy')
  assert.equal(await label(),'Read mode')
  assert.deepEqual(await questions(),[['Yes, continue','No']])
  assert.equal(await page.isDisabled('#text'),true)
  const win = await app.browserWindow(page)
  await win.evaluate(w=>w.setSize(960,650))
  await page.waitForFunction(()=>innerWidth <= 962)
  for (const language of Object.keys(require('../desktop/languages.cjs').languages)) {
    await page.click('#select')
    await page.waitForSelector('#viewport[data-mode="read"]')
    await page.selectOption('#appLanguage',language)
    await page.waitForFunction(code=>document.documentElement.lang === code,language)
    const strings = require('../ui/locales/'+language+'.json')
    assert.equal(await label(),strings['Edit PDF'])
    assert.equal(await page.getAttribute('#select','aria-label'),strings['Edit PDF'])
    assert.equal(await page.getAttribute('#select','title'),strings['Switch to Edit PDF']+' (V)')
    await page.click('#select')
    await page.waitForSelector('#viewport[data-mode="select"]')
    assert.equal(await label(),strings['Read mode'])
    assert.equal(await page.getAttribute('#select','aria-label'),strings['Read mode'])
    assert.equal(await page.getAttribute('#select','title'),strings['Switch to read mode'])
    assert.equal(await page.locator('nav').evaluate(nav=>nav.scrollWidth <= nav.clientWidth),true,language)
  }
  assert.equal((await questions()).length,1)
  assert.deepEqual(await fs.readFile(source),original)
  assert.deepEqual(errors,[])
})
