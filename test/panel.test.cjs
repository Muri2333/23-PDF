'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {_electron} = require('playwright-core')

test('Properties and on-page text share a cancellable, undoable draft and save the same font', {timeout:90000}, async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'23-pdf-panel-'))
  const output = path.join(profile,'panel-edit.pdf')
  const root = path.resolve(__dirname,'..')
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
  app = await _electron.launch({
    executablePath:executable || require('electron'),
    args:[...(executable ? [] : [root]), '--user-data-dir=' + profile]
  })
  await app.evaluate(({dialog},filePath)=>{
    dialog.showSaveDialog = async()=>({canceled:false,filePath})
    dialog.showOpenDialog = async()=>({canceled:false,filePaths:[filePath]})
    dialog.showMessageBoxSync = ()=>1
  },output)
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(15000)
  const panel = page.locator('#panelText')
  const inline = page.locator('#inline')
  const heading = page.locator('.object.text[data-id="t9"]')
  await page.click('#sample')
  await page.waitForSelector('#raster[src]')
  assert.equal(await panel.isVisible(),false)
  await heading.click()
  assert.equal(await panel.inputValue(),'Above the lake')
  assert.equal(await inline.isVisible(),false)

  // Starting a draft must leave the cursor in the panel during typing.
  await panel.press('End')
  await page.keyboard.type(' today')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'panelText')
  assert.equal(await inline.inputValue(),'Above the lake today')
  await inline.fill('A different title')
  assert.equal(await panel.inputValue(),'A different title')
  await panel.press('Escape')
  assert.equal(await panel.inputValue(),'Above the lake')
  assert.equal(await page.isDisabled('#undo'),true)

  await panel.fill('Morning light')
  await panel.press('Control+Enter')
  assert.equal(await inline.isVisible(),false)
  await page.click('#undo')
  assert.equal(await panel.inputValue(),'Above the lake')
  await page.click('#redo')
  assert.equal(await panel.inputValue(),'Morning light')
  await panel.fill('')
  await page.click('#apply')
  assert.equal(await heading.count(),0)
  await page.click('#undo')
  assert.equal(await panel.inputValue(),'Morning light')
  await page.click('.object.image')
  assert.equal(await panel.isVisible(),false)

  await page.click('.object.text[data-id="t19"]')
  await page.click('#editParagraph')
  assert.match(await panel.inputValue(),/windows reflected in the lake/)
  await panel.fill('First line\nSecond line')
  assert.equal(await inline.inputValue(),'First line\nSecond line')
  await panel.press('Escape')
  assert.equal(await panel.inputValue(),'We heard the train before we saw it. A')

  await page.click('#text')
  await page.locator('#paper').click({position:{x:50,y:14}})
  await inline.fill('New text')
  assert.equal(await panel.inputValue(),'New text')
  await panel.fill('Two lines\nSecond line')
  await panel.press('Control+b')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'panelText')
  assert.equal(await inline.inputValue(),'Two lines\nSecond line')
  await page.click('#cancelDraft')
  assert.equal(await panel.isVisible(),false)

  // Save directly from the panel without first pressing Apply.
  await heading.click()
  const replacement = 'Lake of Zürich'
  await panel.fill(replacement)
  await panel.press('Control+s')
  await page.waitForFunction(()=>document.title.startsWith('panel-edit.pdf'))
  await page.click('#homeBtn')
  await page.click('#openHome')
  await page.waitForSelector('#raster[src]')
  await page.keyboard.press('Control+f')
  await page.fill('#query',replacement)
  await page.waitForSelector('.selected.match')
  assert.equal(await panel.inputValue(),replacement)
  assert.equal(await page.inputValue('#font'),'@original')
  assert.match(await page.innerText('#originalFace'),/Helvetica-Bold/)
  if (process.env.PDF_SCREENSHOTS) {
    await fs.mkdir(path.join(root,'tmp'),{recursive:true})
    await page.keyboard.press('Escape')
    await panel.fill('Zürich at dawn')
    await page.waitForFunction(()=>document.querySelector('#inline').style.opacity === '1')
    await page.screenshot({path:path.join(root,'tmp','text-panel.png'),scale:'css'})
  }
  assert.deepEqual(errors,[])
})
