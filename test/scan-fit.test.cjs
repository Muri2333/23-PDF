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
from PIL import Image, ImageDraw
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

def scan(w, h):
    image = Image.new("RGB", (w, h), "#f8f6ee")
    draw = ImageDraw.Draw(image)
    draw.rectangle((16, 16, w - 16, h - 16), outline="#373737", width=2)
    for y in range(70, h - 50, 26):
        draw.line((42, y, w - 64, y), fill="#454545", width=3)
    return ImageReader(image)

pdf = Canvas(sys.argv[1], pagesize=(612, 792))
pdf.drawImage(scan(514, 730), 54, 48, 514, 730)
pdf.showPage()
pdf.setPageSize((792, 612))
pdf.drawImage(scan(792, 612), 0, 0, 792, 612)
pdf.showPage()
pdf.setPageSize((612, 792))
pdf.drawImage(ImageReader(Image.new("RGB", (100, 60), "#20808c")), 145, 425, 100, 60)
pdf.drawString(80, 650, "A normal page with a movable logo")
pdf.showPage()
pdf.save()
`

test('fit keeps scans fixed in the viewport while small images remain movable', {timeout:90000}, async t=>{
  const tmp = path.join(root,'tmp')
  await fs.mkdir(tmp,{recursive:true})
  const dir = await fs.mkdtemp(path.join(tmp,'scan-fit-'))
  const source = path.join(dir,'scans.pdf')
  execFileSync(python,['-B','-X','utf8','-c',makeDocument,source],{cwd:root,windowsHide:true})
  const original = await fs.readFile(source)
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({
    executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+path.join(dir,'profile'),source]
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
  const win = await app.browserWindow(page)
  const image = page.locator('.object.image')
  const ready = number=>page.waitForFunction(n=>
    document.querySelector('#page').value === String(n) && document.querySelector('#raster').naturalWidth > 0 &&
    !document.body.classList.contains('busy'),number)
  async function resize(narrow) {
    await win.evaluate((w,small)=>w.setSize(...(small ? [960,650] : [1260,840])),narrow)
    await page.waitForFunction(small=>(innerWidth < 1000) === small,narrow)
  }
  async function checkFit(wholePage) {
    // Allow ResizeObserver and any vertical scrollbar change to settle.
    const bounds = await page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      const view = document.querySelector('#viewport')
      const box = view.getBoundingClientRect()
      const paper = document.querySelector('#paper').getBoundingClientRect()
      return {
        left:paper.left-box.left,right:box.left+view.clientWidth-paper.right,
        top:paper.top-box.top,bottom:box.top+view.clientHeight-paper.bottom,
        overflow:view.scrollWidth-view.clientWidth,offset:view.scrollLeft
      }
    })
    const details = JSON.stringify(bounds)
    assert.equal(bounds.overflow,0,details)
    assert.equal(bounds.offset,0,details)
    assert.ok(bounds.left >= -1 && bounds.right >= -1,details)
    if (wholePage) assert.ok(bounds.top >= -1 && bounds.bottom >= -1,details)
  }
  async function drag(box,dx,dy) {
    const x = box.x + box.width/2
    const y = box.y + box.height/2
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+dx,y+dy,{steps:6})
    await page.mouse.up()
  }
  async function checkPan(overLogo) {
    assert.equal(await page.isVisible('#props'),true)
    assert.equal(await page.isVisible('#pages'),true)
    await page.click('#actual')
    await page.focus('#viewport')
    const viewport = page.locator('#viewport')
    const scroll = ()=>viewport.evaluate(el=>({x:el.scrollLeft,y:el.scrollTop}))
    const paper = page.locator('#paper')
    const logoPosition = ()=>image.evaluate(el=>[el.offsetLeft,el.offsetTop])
    const logo = overLogo ? await logoPosition() : null
    const before = await scroll()
    const bounds = await paper.boundingBox()
    assert.ok(Math.abs(bounds.width-816) < 1)
    assert.equal(await viewport.getAttribute('data-mode'),'select')
    // Begin on the visible portion of the page without activating the hand tool.
    const target = overLogo ? await image.boundingBox() : await viewport.boundingBox()
    assert.ok(await page.evaluate(({box,selector})=>
      !!document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.closest(selector),
    {box:target,selector:overLogo ? '.object.image' : '#paper'}))
    if (overLogo) await page.keyboard.down('Space')
    try { await drag(target,-54,-38) }
    finally { if (overLogo) await page.keyboard.up('Space') }
    const after = await scroll()
    assert.ok(after.x > before.x && after.y > before.y,JSON.stringify({before,after}))
    const moved = await paper.boundingBox()
    assert.ok(Math.abs(moved.x-bounds.x+after.x-before.x) < 1)
    assert.ok(Math.abs(moved.y-bounds.y+after.y-before.y) < 1)
    await page.mouse.move(target.x+target.width/2,target.y+target.height/2)
    assert.deepEqual(await scroll(),after)
    assert.equal(await viewport.getAttribute('data-mode'),'select')
    assert.equal(await page.locator('#viewport.moving, .object.selected, .object .handle').count(),0)
    if (overLogo) assert.deepEqual(await logoPosition(),logo)
    assert.equal(await page.isDisabled('#undo'),true)
    assert.equal((await page.title()).startsWith('*'),false)
    await page.click('#fit')
    await checkFit(true)
    assert.deepEqual(await scroll(),{x:0,y:0})
    if (!overLogo) {
      await drag(await paper.boundingBox(),-54,-38)
      assert.deepEqual(await scroll(),{x:0,y:0})
      await checkFixed()
    }
  }
  async function checkFixed() {
    const paper = page.locator('#paper')
    await page.waitForSelector('#raster[src]')
    const before = await paper.boundingBox()
    const unselected = async()=>{
      assert.equal(await image.count(),0)
      assert.equal(await page.locator('.object.selected, .object .handle').count(),0)
      assert.equal(await page.isVisible('#selection'),false)
      assert.equal(await page.isDisabled('#undo'),true)
      assert.equal((await page.title()).startsWith('*'),false)
      assert.deepEqual(await paper.boundingBox(),before)
      assert.equal(await page.isVisible('#raster'),true)
    }
    // The scan is part of the rendered page, with no movable image hit target.
    await unselected()
    await page.mouse.click(before.x+before.width/2,before.y+before.height/2)
    await unselected()
    await drag(before,76,12)
    await unselected()
    await checkFit(true)
  }

  for (const number of [1,2]) {
    if (number > 1) await page.click('#next')
    await ready(number)
    assert.equal(await page.getAttribute('#page','max'),'3')
    assert.equal(await page.getAttribute('#fit','aria-pressed'),'true')
    await checkFit(true)
    await checkFixed()
    await page.click('#width')
    assert.equal(await page.getAttribute('#width','aria-pressed'),'true')
    await checkFit(false)
    await resize(true)
    await checkFit(false)
    await page.click('#select')
    await page.waitForSelector('#viewport[data-mode="read"]')
    await checkFit(false)
    await resize(false)
    await checkFit(false)
    await page.click('#fit')
    await checkFit(true)
    const paper = await page.locator('#paper').boundingBox()
    await drag(paper,-90,0)
    await checkFit(true)
    await page.click('#select')
    await page.waitForSelector('#viewport[data-mode="select"]')
    await resize(true)
    await checkFit(true)
    await checkFixed()
    if (number === 1) await checkPan(false)
    await page.locator('#pagesResize').press('End')
    await checkFit(true)
    await page.locator('#pagesResize').press('Enter')
    await page.locator('#propsResize').press('End')
    await checkFit(true)
    await page.locator('#propsResize').press('Enter')
    await resize(false)
    await checkFit(true)
    await page.click('#actual')
    await page.keyboard.press('Control+0')
    await checkFit(true)
    if (number === 1) await page.click('#actual')
  }

  await page.click('#next')
  await ready(3)
  await page.waitForSelector('.object.text')
  await resize(true)
  await checkFit(true)
  await checkPan(true)
  const before = await image.boundingBox()
  await drag(before,55,18)
  await page.waitForSelector('.object.image.selected .handle')
  const moved = await image.boundingBox()
  assert.ok(Math.abs(moved.x-before.x-55) < 2 && Math.abs(moved.y-before.y-18) < 2)
  assert.ok((await page.title()).startsWith('*'))
  await page.click('#undo')
  assert.deepEqual(await image.boundingBox(),before)
  assert.equal((await page.title()).startsWith('*'),false)
  assert.deepEqual(await fs.readFile(source),original)
  assert.deepEqual(errors,[])
})
