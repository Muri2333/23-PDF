'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')

const root = path.resolve(__dirname,'..')
const python = path.join(root,'.venv','Scripts','python.exe')
const runPython = (script,...args) => execFileSync(python,['-B','-X','utf8','-c',script,...args],
  {windowsHide:true,encoding:'utf8'})

const makePages = `
import sys
from reportlab.pdfgen.canvas import Canvas
documents = [['Alpha','Bravo','Charlie'], ['Delta','Echo'], ['Page %d' % i for i in range(1,31)]]
for file, titles in zip(sys.argv[1:], documents):
    pdf = Canvas(file, pagesize=(595,842))
    for title in titles:
        pdf.setFont('Helvetica-Bold', 24)
        pdf.drawString(60,730,title)
        pdf.showPage()
    pdf.save()
`
const readPages = `
import sys, json
from pypdf import PdfReader
print(json.dumps([[p.extract_text().strip() for p in PdfReader(file).pages] for file in sys.argv[1:]]))
`

test('organize pages, append PDFs and edit selections in independent windows', {timeout:120000}, async t => {
  const temp = path.join(root,'tmp')
  await fs.mkdir(temp,{recursive:true})
  const dir = await fs.mkdtemp(path.join(temp,'pages-'))
  const [source,extra,combined,one,many,long,moved] = ['source','extra','combined','single','selection','long','moved']
    .map(name=>path.join(dir,name+'.pdf'))
  runPython(makePages,source,extra,long)
  const originals = await Promise.all([source,extra].map(file=>fs.readFile(file)))
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({
    executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+path.join(dir,'profile')]
  })
  const errors = []
  const watch = page => {
    page.on('pageerror',error=>errors.push(error.message))
    page.setDefaultTimeout(12000)
  }
  const page = await app.firstWindow()
  watch(page)
  app.on('window',watch)
  t.after(async () => {
    try {
      if (!t.passed && !page.isClosed()) await page.screenshot({path:path.join(dir,'failure.png')})
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  await app.evaluate(({dialog},{opens,saves})=>{
    dialog.showOpenDialog = async()=>{
      const file = opens.shift()
      return {canceled:!file,filePaths:file ? [file] : []}
    }
    dialog.showSaveDialog = async()=>({canceled:false,filePath:saves.shift()})
    dialog.showMessageBoxSync = ()=>1
  },{opens:[source,null,extra,long],saves:[combined,one,many,moved]})

  const thumb = i => page.locator('.thumb[data-index="'+i+'"]')
  const ready = (win,total) => win.waitForFunction(count=>
    !document.body.classList.contains('busy') && Number(document.querySelector('#page').max) === count &&
    document.querySelector('#raster').naturalWidth > 0, total)
  const at = (win,i) => win.waitForFunction(index=>Number(document.querySelector('#page').value) === index+1 &&
    !document.body.classList.contains('busy'),i)
  const select = async (i, ...modifiers) => {
    await thumb(i).click({modifiers})
    await at(page,i)
  }
  const menu = async (i,id) => {
    await thumb(i).click({button:'right'})
    await page.waitForSelector('#pageMenu')
    if (id) await page.click('#'+id)
  }
  const edit = async (win,before,after) => {
    await win.click('.object.text')
    assert.equal(await win.inputValue('#panelText'),before)
    await win.fill('#panelText',after)
  }
  const extract = async (i,id,count) => {
    const [child] = await Promise.all([app.waitForEvent('window'),menu(i,id)])
    await ready(child,count)
    assert.ok((await child.title()).startsWith('*'))
    assert.equal(await child.isEnabled('#save'),true)
    assert.equal(page.isClosed(),false)
    return child
  }
  const save = async (win,file,button='#save') => {
    await win.bringToFront()
    await win.click('#fileMenuButton')
    await win.click(button)
    assert.equal(await win.isHidden('#fileMenu'),true)
    await win.waitForFunction(name=>document.title.startsWith(name),path.basename(file))
  }

  await page.click('#openHome')
  await ready(page,3)
  await edit(page,'Alpha','Alpha edited')
  await thumb(0).dragTo(thumb(1),{targetPosition:{x:60,y:140}})
  await at(page,1)
  assert.equal(await page.isVisible('#drop'),false)
  await thumb(1).dragTo(thumb(0),{targetPosition:{x:60,y:28}})
  await at(page,0)
  await page.click('#undo')
  await at(page,1)
  await page.click('#redo')
  await at(page,0)

  // Cancelling Add PDF leaves the active document and its edits intact.
  for (const count of [3,5]) {
    await page.click('#fileMenuButton')
    await page.click('#addPdf')
    await ready(page,count)
  }
  await at(page,3)
  await page.click('#undo')
  await ready(page,3)
  await page.click('#redo')
  await ready(page,5)
  await select(3)
  await edit(page,'Delta','Delta edited')
  for (const [index,id,target] of [[1,'moveTop',0],[0,'moveBottom',4],[4,'moveUp',3],[1,'moveDown',2]]) {
    await menu(index,id)
    await at(page,target)
  }
  // Alpha, Delta, Charlie, Bravo, Echo. Remove the middle pair as one operation.
  await select(2)
  await select(3,'Shift')
  assert.equal(await page.locator('.thumb.selected').count(),2)
  await menu(2,'removePage')
  await ready(page,3)
  await page.click('#undo')
  await ready(page,5)
  await page.click('#redo')
  await ready(page,3)
  await page.click('#search')
  await page.fill('#query','Charlie')
  await page.waitForFunction(()=>document.querySelector('#matches').textContent === '0')
  await page.click('#closeFind')
  await menu(2,'moveTop')
  await at(page,0)
  await select(0)
  await select(2,'Shift')
  await menu(1)
  assert.equal(await page.isDisabled('#removePage'),true)
  await page.keyboard.press('Escape')

  await select(1)
  const single = await extract(1,'openAsPdf',1)
  await edit(single,'Alpha edited','Independent edit')
  await page.bringToFront()
  await select(2)
  await select(0,'Control')
  assert.equal(await page.locator('.thumb.selected').count(),2)
  const multi = await extract(2,'createPdf',2)
  assert.equal(app.windows().length,3)
  await save(page,combined,'#saveAs')
  await page.click('#homeBtn')
  await page.waitForSelector('#openHome')
  await save(single,one)
  await save(multi,many)
  assert.deepEqual(JSON.parse(runPython(readPages,combined,one,many)),[
    ['Echo','Alpha edited','Delta edited'], ['Independent edit'], ['Echo','Delta edited']
  ])
  assert.deepEqual(await Promise.all([source,extra].map(file=>fs.readFile(file))),originals)

  // Recycled rows must leave the keyboard and pointer attached to the list.
  await page.bringToFront()
  const main = await app.browserWindow(page)
  // The two extracted documents are separate native windows. The page list
  // cancels its active drag on blur, so focus the window before dragging.
  await main.evaluate(win=>{
    win.setSize(960,650)
    win.focus()
  })
  await page.waitForFunction(()=>innerWidth < 1000)
  await page.click('#openHome')
  await ready(page,30)
  assert.ok(await page.evaluate(()=>document.querySelector('nav').scrollWidth <= innerWidth))
  await select(0)
  await page.keyboard.press('Shift+End')
  await at(page,29)
  assert.equal(await thumb(0).count(),0)
  assert.equal(await page.innerText('#pageSelection'),'30 selected')
  await page.keyboard.press('Home')
  await at(page,0)
  await select(1,'Control')
  await page.waitForFunction(()=>document.hasFocus() && document.visibilityState === 'visible')
  const start = await thumb(0).boundingBox()
  const list = await page.locator('#thumbnails').boundingBox()
  await page.mouse.move(start.x+35,start.y+45)
  await page.mouse.down()
  try {
    await page.mouse.move(start.x+42,list.y+list.height-2,{steps:12})
    await page.waitForFunction(()=>{
      const el = document.querySelector('#thumbnails')
      return el.scrollTop + el.clientHeight >= el.scrollHeight - 1
    },null,{timeout:30000})
  } finally { await page.mouse.up() }
  await at(page,29)
  assert.equal(await page.innerText('#pageSelection'),'2 selected')
  await save(page,moved,'#saveAs')
  const titles = Array.from({length:30},(_,i)=>'Page '+(i+1))
  assert.deepEqual(JSON.parse(runPython(readPages,moved)),[titles.slice(2).concat(titles.slice(0,2))])
  assert.deepEqual(errors,[])
})
