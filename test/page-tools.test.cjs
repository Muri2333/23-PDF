'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')
const {splitGroups,placePages} = require('../ui/tools.mjs')

test('split and insertion use visible positions across different sources',()=>{
  const ids = [4,0,8,2,1]
  assert.deepEqual(splitGroups(ids,'ranges','1 - 2, 4, 5'),[[4,0],[2],[1]])
  assert.deepEqual(splitGroups(ids,'size','2'),[[4,0],[8,2],[1]])
  for (const invalid of ['0, 2','1, 2-6','1-3, 3','1-3','3-1,4',',','1, a']) {
    assert.throws(()=>splitGroups(ids,'ranges',invalid))
  }
  assert.throws(()=>splitGroups(ids,'size','0'))
  for (const [command,expected] of [
    ['duplicate',[4,0,10,8,2,11,1]], ['insertBefore',[4,10,11,0,8,2,1]],
    ['insertAfter',[4,0,8,2,10,11,1]], ['crop',[4,10,8,11,1]]
  ]) assert.deepEqual(placePages(ids,[0,2],command,{start:10,count:2}),{order:expected,ids:[10,11]})
})

const root = path.resolve(__dirname,'..')
const python = path.join(root,'.venv/Scripts/python.exe')
const run = (code,...args)=>execFileSync(python,['-B','-c',code,...args],{encoding:'utf8',windowsHide:true})
const contents = file=>JSON.parse(run(`
import sys,json
from pypdf import PdfReader
print(json.dumps([[p.extract_text().strip(), p.rotation % 360, list(map(float,p.cropbox))] for p in PdfReader(sys.argv[1]).pages]))
`,file))
const labels = file=>contents(file).map(item=>item[0])

test('compare live edits, derive selected pages, extract and split while keeping the source open',{timeout:100000},async t=>{
  const base = path.join(root,'tmp')
  await fs.mkdir(base,{recursive:true})
  const temp = await fs.mkdtemp(path.join(base,'tools-'))
  const [source,extra,extracted,output] = ['Sample','Other','Extracted','Final'].map(name=>path.join(temp,name+'.pdf'))
  run(`
from reportlab.pdfgen.canvas import Canvas
import sys
for file,titles in zip(sys.argv[1:],[['One','Two','Three'],['Extra']]):
    pdf=Canvas(file,pagesize=(400,500))
    for name in titles:
        pdf.setFont('Helvetica',24)
        pdf.drawString(80,350,name)
        pdf.showPage()
    pdf.save()
`,source,extra)
  const original = await fs.readFile(source)
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+path.join(temp,'profile'),source]})
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(12000)
  const shot = async name=>{
    if (process.env.PDF_SCREENSHOTS || name === 'failure') await page.screenshot({path:path.join(temp,name+'.png'),scale:'css'})
  }
  t.after(async()=>{
    try {
      if (!t.passed && !page.isClosed()) await shot('failure')
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  await app.evaluate(({dialog,BrowserWindow},{opens,saves,folder})=>{
    BrowserWindow.getAllWindows()[0].setSize(960,650)
    dialog.showOpenDialog=async(win,options)=>({canceled:false,filePaths:[options.properties.includes('openDirectory') ? folder : opens.shift()]})
    dialog.showSaveDialog=async()=>({canceled:false,filePath:saves.shift()})
  },{opens:[source,extra,extra,extra],saves:[source,extracted,output],folder:temp})
  const ready = async count=>page.waitForFunction(n=>!document.body.classList.contains('busy') &&
    +document.querySelector('#page').max === n && document.querySelector('#raster').naturalWidth>0,count)
  const thumb = i=>page.locator('.thumb[data-index="'+i+'"]')
  async function context(i,id) {
    await thumb(i).click({button:'right'})
    if (id) await page.click('#'+id)
  }
  async function menu(id) {
    await page.click('#openMenuButton')
    await page.click('#'+id)
  }
  async function edit(text) {
    await page.click('.object.text')
    await page.fill('#panelText',text)
  }
  await ready(3)
  assert.ok(await page.evaluate(()=>document.querySelector('nav').scrollWidth<=innerWidth))
  await edit('Changed')
  await menu('comparePdf')
  await page.waitForFunction(()=>document.querySelector('#compareSummary').textContent.includes('3 / 3 checked'))
  assert.match(await page.innerText('#compareSummary'),/^1 changed page/)
  assert.equal(await page.inputValue('#diffStyle'),'outline')
  const status = await page.innerText('#compareStatus')
  assert.match(status,/Outlined in red$/)
  const metric = status.split(' · ')[0]
  assert.ok(await page.evaluate(()=>{
    const dialog = document.querySelector('#compareDialog')
    return dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight
  }))
  await shot('compare')
  const marked = await page.getAttribute('#afterImage','src')
  await page.selectOption('#diffStyle','pixels')
  const pixels = await page.getAttribute('#afterImage','src')
  assert.notEqual(pixels,marked)
  assert.equal(await page.innerText('#compareStatus'),metric+' · Highlighted in red')
  await page.uncheck('#showDiff')
  assert.equal(await page.isDisabled('#diffStyle'),true)
  assert.equal(await page.innerText('#compareStatus'),metric)
  const plain = await page.getAttribute('#afterImage','src')
  assert.notEqual(plain,marked)
  assert.notEqual(plain,pixels)
  await page.check('#showDiff')
  assert.equal(await page.getAttribute('#afterImage','src'),pixels)
  await page.selectOption('#diffStyle','outline')
  assert.equal(await page.getAttribute('#afterImage','src'),marked)
  assert.equal(await page.innerText('#compareStatus'),status)
  await page.click('#compareNext')
  await page.waitForFunction(()=>document.querySelector('#compareStatus').textContent.includes('No visible'))
  await page.selectOption('#diffStyle','pixels')
  assert.equal(await page.getAttribute('#afterImage','src'),await page.getAttribute('#beforeImage','src'))
  await page.click('#nextDiff')
  await page.waitForFunction(()=>document.querySelector('#compareNumber').value === '1')
  await page.click('#compareClose')
  await ready(3)
  await context(0)
  await shot('page-menu')
  await page.click('#duplicatePage')
  await ready(4)
  await edit('Twin')
  await context(1,'cropPage')
  await page.waitForSelector('#cropDialog')
  const box = await page.locator('#cropSurface').boundingBox()
  await page.mouse.move(box.x+20,box.y+20)
  await page.mouse.down()
  await page.mouse.move(box.x+box.width-20,box.y+box.height-20,{steps:5})
  await page.mouse.up()
  assert.ok(await page.isEnabled('#cropApply'))
  await page.click('#resetCrop')
  await page.fill('#cropLeft','10')
  await page.fill('#cropBottom','20')
  await shot('crop')
  await page.click('#cropApply')
  await ready(4)
  await page.click('.object.text')
  assert.equal(await page.inputValue('#panelText'),'Twin')
  await context(1,'rotate90')
  await ready(4)
  assert.equal(await page.isDisabled('#text'),true)
  await context(1,'rotate270')
  await ready(4)
  assert.equal(await page.isEnabled('#text'),true)
  await context(1,'insertBefore')
  await ready(5)
  await context(2,'insertAfter')
  await ready(6)
  await context(0,'blankBefore')
  await ready(7)
  await thumb(1).click()
  await thumb(3).click({modifiers:['Control']})
  await context(1,'exportPages')
  await ready(7)
  assert.match(await page.innerText('#notice'),/source PDF unchanged/)
  await context(1,'exportPages')
  await ready(7)
  assert.deepEqual(labels(extracted),['Changed','Twin'])
  assert.deepEqual(contents(extracted)[1].slice(1),[0,[40,100,400,500]])
  assert.ok((await page.title()).startsWith('* Sample.pdf'))
  await menu('splitPdf')
  await page.fill('#splitRanges','1-3,3-7')
  assert.equal(await page.isDisabled('#splitApply'),true)
  await page.fill('#splitRanges','1-2,3-5,6-7')
  await shot('split')
  await page.click('#splitApply')
  await ready(7)
  const part = (name,n)=>path.join(temp,name,'Part 0'+n+'.pdf')
  const split = 'Sample - split'
  assert.deepEqual(labels(part(split,1)),['','Changed'])
  assert.deepEqual(labels(part(split,2)),['Extra','Twin','Extra'])
  assert.deepEqual(labels(part(split,3)),['Two','Three'])
  await menu('splitPdf')
  await page.selectOption('#splitMode','size')
  await page.fill('#splitSize','4')
  await page.click('#splitApply')
  await ready(7)
  assert.deepEqual(labels(part(split+' (2)',2)),['Extra','Two','Three'])
  await menu('comparePdf')
  await page.waitForFunction(()=>document.querySelector('#compareSummary').textContent.includes('7 / 7 checked'))
  assert.equal(await page.inputValue('#diffStyle'),'outline')
  await page.click('#compareNext')
  await page.waitForFunction(()=>document.querySelector('#compareStatus').textContent.includes('Only in the current'))
  await page.selectOption('#diffStyle','pixels')
  assert.equal(await page.isVisible('#afterImage'),false)
  await page.keyboard.press('Escape')
  await ready(7)
  await page.click('#saveAs')
  await page.waitForFunction(()=>document.title.startsWith('Final.pdf'))
  assert.deepEqual(labels(output),['','Changed','Extra','Twin','Extra','Two','Three'])
  assert.deepEqual(await fs.readFile(source),original)
  assert.deepEqual(errors,[])
})
