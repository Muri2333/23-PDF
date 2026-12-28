'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')

const root = path.resolve(__dirname,'..')
const python = path.join(root,'.venv','Scripts','python.exe')
const run = (script,file) => execFileSync(python,['-B','-c',script,file],{windowsHide:true,encoding:'utf8'})

test('failed thumbnail edits retain the last preview and avoid stale fallback images', async()=>{
  const {renderThumbnail} = await import('../ui/pages.mjs')
  const img = {src:'last good',hasAttribute(name){return !!this[name]}}
  const requests = []
  let current = true
  const api = {async render(request) {
    requests.push(request)
    if (request.edits.length) throw new Error('Unencodable text')
    return 'original'
  }}
  const render = ()=>renderThumbnail(api,img,3,[{id:'t1'}],1.6,()=>current)
  await render()
  assert.equal(img.src,'last good')
  assert.equal(requests.length,1)
  img.src = ''
  await render()
  assert.deepEqual(requests.at(-1),{page:3,scale:1.6,edits:[],thumbnail:true})
  assert.equal(img.src,'original')
  img.src = ''
  const pending = render()
  current = false
  await pending
  assert.equal(img.src,'')
  assert.equal(requests.length,4)
})

test('organizer keeps page identities through grid moves, insertion and shared undo', {timeout:90000}, async t=>{
  const tmp = path.join(root,'tmp')
  await fs.mkdir(tmp,{recursive:true})
  const folder = await fs.mkdtemp(path.join(tmp,'organizer-'))
  const input = path.join(folder,'source.pdf')
  const output = path.join(folder,'edited.pdf')
  run(`
import sys
from reportlab.pdfgen.canvas import Canvas
pdf = Canvas(sys.argv[1], pagesize=(240,340))
for i in range(61):
    pdf.drawString(30,270,'Page %d' % (i+1))
    pdf.showPage()
pdf.save()
`,input)
  const original = await fs.readFile(input)
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({
    executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+path.join(folder,'profile'),input]
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(15000)
  t.after(async()=>{
    try {
      if (!t.passed && !page.isClosed()) await page.screenshot({path:path.join(folder,'failure.png')})
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  await app.evaluate(({dialog,BrowserWindow},destinations)=>{
    dialog.showSaveDialog = async()=>({canceled:false,filePath:destinations.shift()})
    BrowserWindow.getAllWindows()[0].setSize(960,650)
  },[path.join(folder,'checkpoint.pdf'),output])
  const card = index=>page.locator('.orgPage[data-index="'+index+'"]')
  const ready = count=>page.waitForFunction(n=>!document.body.classList.contains('busy') &&
    !document.querySelector('#organizer').hasAttribute('aria-busy') && +document.querySelector('#page').max === n,count)
  const action = async(name,count=61)=>{
    await page.click('#organizer [data-command="'+name+'"]:visible')
    await ready(count)
  }
  const focused = ()=>page.evaluate(()=>document.activeElement.id)
  const checkMenu = async selector=>{
    for (const key of ['Delete','Control+d']) {
      await page.keyboard.press(key)
      assert.equal(await page.isVisible(selector),true)
      assert.equal(await page.evaluate(s=>document.querySelector(s).contains(document.activeElement),selector),true)
    }
    await page.keyboard.press('Escape')
  }
  const changed = async expected=>{
    for (const option of [page.locator('#thumb-0'),card(0)]) {
      assert.equal(await option.getAttribute('data-changed'),String(expected))
      assert.equal(await option.getAttribute('aria-label'),expected ? 'Page 1 · Unsaved changes' : 'Page 1')
      assert.equal(await option.locator('.pageChange').isVisible(),expected)
    }
  }
  await page.waitForSelector('#raster[src]')
  await page.click('.object.text')
  await page.click('#fileMenuButton')
  await checkMenu('#fileMenu')
  assert.equal(await focused(),'fileMenuButton')
  assert.equal(await page.locator('.object.text').count(),1)
  assert.equal(await page.inputValue('#panelText'),'Page 1')
  assert.equal(await page.isDisabled('#undo'),true)
  await page.fill('#panelText','Edited')
  await page.click('#apply')
  await page.focus('#organizePages')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.orgPage img[src]')
  await changed(true)
  await page.click('#orgInsert')
  await checkMenu('#orgInsertMenu')
  assert.equal(await focused(),'orgInsert')
  assert.equal(await page.innerText('#orgTotal'),'61 pages')
  await page.keyboard.press('Escape')
  assert.equal(await focused(),'organizePages')
  await page.click('#fileMenuButton')
  await page.click('#organizeMenu')
  await page.click('#orgBack')
  assert.equal(await focused(),'fileMenuButton')
  await page.click('#organizePages')
  await page.keyboard.press('Control+Shift+s')
  await page.waitForFunction(()=>document.title.startsWith('checkpoint.pdf'))
  await changed(false)
  await action('undo')
  await changed(true)
  await action('redo')
  await changed(false)
  await action('undo')
  await page.click('#orgBack')
  await page.click('.object.text')
  assert.equal(await page.inputValue('#panelText'),'Page 1')
  await page.click('#organizePages')
  await page.waitForSelector('.orgPage img[src]')
  assert.equal(await page.evaluate(()=>document.querySelector('#organizer').scrollWidth <= innerWidth),true)
  assert.ok(await page.locator('.orgPage').count() < 61)
  await card(0).click()
  await page.keyboard.press('Shift+End')
  await card(60).waitFor()
  assert.equal(await page.innerText('#orgCount'),'61 selected')
  assert.equal(await page.isDisabled('.orgActions [data-command="remove"]'),true)
  await page.keyboard.press('Home')
  await card(2).click({modifiers:['Control']})
  await card(0).dragTo(card(3),{targetPosition:{x:170,y:35}})
  await ready(61)
  assert.equal(await page.innerText('#orgCount'),'2 selected')
  await action('duplicate',63)
  await action('undo')
  await action('redo',63)
  await page.keyboard.press('Control+z')
  await ready(61)
  await card(1).click()
  await page.click('#orgInsert')
  await action('blankAfter',62)
  await card(2).click()
  await action('remove')
  await card(0).click({button:'right'})
  await action('rotate180')
  await card(3).dblclick()
  await page.waitForFunction(()=>document.querySelector('#organizer').hidden && document.querySelector('#page').value === '4')
  await page.click('#fileMenuButton')
  await page.click('#saveAs')
  await page.waitForFunction(()=>document.title.startsWith('edited.pdf'))
  const values = JSON.parse(run(`
import json,sys
from pypdf import PdfReader
pages = PdfReader(sys.argv[1]).pages
print(json.dumps([[p.extract_text().strip(), p.rotation] for p in pages]))
`,output))
  assert.deepEqual(values.slice(0,4),[['Page 2',180],['Page 4',0],['Page 1',0],['Page 3',0]])
  assert.equal(values.length,61)
  assert.deepEqual(await fs.readFile(input),original)
  assert.deepEqual(errors,[])
})
