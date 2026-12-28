'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')
const {languages} = require('../desktop/languages.cjs')

test('toolbar, find, keyboard editing and preview recovery stay usable at narrow widths', {timeout:90000}, async t=>{
  const root = path.resolve(__dirname,'..')
  const tmp = path.join(root,'tmp')
  await fs.mkdir(tmp,{recursive:true})
  const profile = await fs.mkdtemp(path.join(tmp,'access-'))
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+profile]})
  t.after(async()=>{
    try {
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(7500)
  const win = await app.browserWindow(page)
  const resize = async width=>{
    await win.evaluate((w,width)=>w.setSize(width,650),width)
    await page.waitForFunction(width=>innerWidth === width,width)
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  }
  const ready = ()=>page.waitForFunction(()=>!document.body.classList.contains('busy'))
  const focus = ()=>page.evaluate(()=>document.activeElement.id)
  const press = key=>page.keyboard.press(key)
  const heading = '.object.text[data-id="t9"]'
  await resize(960)
  await page.click('#sample')
  await page.waitForSelector('#raster[src]')
  for (const code of Object.keys(languages)) {
    await page.selectOption('#appLanguage',code)
    await page.waitForFunction(c=>document.documentElement.lang===c,code)
    const box = await page.locator('#select').boundingBox()
    for (const reading of [true,false]) {
      await page.mouse.click(box.x+box.width/2,box.y+box.height/2)
      await ready()
      assert.equal(await page.locator('#editor').evaluate(e=>e.classList.contains('reading')),reading,code)
      assert.deepEqual(await page.locator('#select').boundingBox(),box,code)
      assert.ok(await page.locator('nav').evaluate(e=>e.scrollWidth<=e.clientWidth),code)
    }
  }
  await page.selectOption('#appLanguage','en')
  await page.waitForFunction(()=>document.documentElement.lang==='en')
  assert.equal(await page.locator('nav #save,nav #saveAs').count(),0)
  for (const reading of [false,true]) {
    if (reading) {await page.click('#select');await ready()}
    await page.focus('#fileMenuButton')
    await press('ArrowDown')
    assert.equal(await focus(),'openPdf')
    assert.equal(await page.getAttribute('#fileMenuButton','aria-expanded'),'true')
    assert.equal(await page.locator('#fileMenu hr:visible').count(),reading ? 1 : 3)
    assert.equal(await page.isVisible('#fileMenu #save'),!reading)
    assert.equal(await page.isVisible('#fileMenu #saveAs'),!reading)
    await press('ArrowDown')
    assert.equal(await focus(),'newPdf')
    await press('ArrowDown')
    assert.equal(await focus(),reading ? 'comparePdf' : 'save')
    if (!reading) {
      await press('ArrowDown')
      assert.equal(await focus(),'saveAs')
    }
    await press('Escape')
    assert.equal(await focus(),'fileMenuButton')
    assert.equal(await page.getAttribute('#fileMenuButton','aria-expanded'),'false')
    await press('Control+f')
    await page.fill('#query','Summer')
    await page.waitForSelector('.selected.match')
    assert.ok(await page.locator('.selected.match').evaluate(el=>{
      const {left,top,width,height} = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(left+width/2,top+height/2))
    }))
    await press('Escape')
  }
  await page.click('#select')
  await ready()
  await page.click('#width')
  let last
  for (const width of [1119,1120,1121,1122,1121,1120,1119]) {
    await resize(width)
    const current = await page.locator('#paper').evaluate(e=>e.offsetWidth)
    if (last) assert.ok(Math.abs(current-last)<=2)
    last = current
  }
  await page.click('#fit')
  await resize(960)
  await page.focus('#viewport')
  const count = await page.locator('.object').count()
  for (let i=0;i<count && !await page.isVisible('.image.selected');i++) await press('Alt+ArrowDown')
  assert.ok(await page.isVisible('.image.selected'))
  const x = Number(await page.inputValue('#x'))
  await press('ArrowRight')
  assert.equal(Number(await page.inputValue('#x')),x+1)
  await press('Control+z')
  await press('t')
  await press('Enter')
  assert.equal(await focus(),'inline')
  await press('Escape')
  for (const editor of ['inline','panelText']) {
    if (editor==='inline') await page.dblclick(heading)
    else {await page.click(heading);await page.fill('#panelText','By the lake')}
    for (const field of ['size','lineHeight','x','y']) {
      const step = await page.locator('#'+field).evaluate(el=>Number(el.step || 1))
      const before = Number(await page.inputValue('#'+field))
      await page.focus('#'+field)
      await press('ArrowUp')
      await press('ArrowUp')
      assert.equal(await focus(),field)
      const expected = (Math.floor(before/step)+2)*step
      assert.ok(Math.abs(Number(await page.inputValue('#'+field)) - expected) < .01,field)
    }
    await press('Escape')
    assert.equal(await page.isVisible('#inline'),false)
  }
  // Immediate Apply must have the same recovery as the delayed edit in desktop.test.
  await page.click(heading)
  await page.fill('#panelText','İzmir ve Zürich')
  await press('Control+Enter')
  await page.waitForSelector('#undoText')
  await page.click('#undoText')
  await page.waitForSelector('#notice.error',{state:'hidden'})
  assert.equal(await page.inputValue('#panelText'),'Above the lake')
  await page.fill('#panelText','By the lake')
  await press('Control+Enter')
  await page.waitForSelector('#fontStatus[data-state=pdf]')
  assert.equal(await page.innerText('#fontNote'),'Helvetica-Bold')
  await page.locator('.thumb').last().click({button:'right'})
  await page.click('#removePage')
  await page.waitForSelector('#toast')
  await page.click('#undo')
  await ready()
  assert.equal(await page.getAttribute('#page','max'),'2')
  assert.equal(await page.isVisible('#toast'),false)
  await page.locator('.thumb').first().click()
  await page.click(heading)
  assert.equal(await page.inputValue('#panelText'),'By the lake')
})
