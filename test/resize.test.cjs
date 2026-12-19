const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')

test('side panels resize independently, persist across reloads and preserve a usable viewport', {timeout:60000}, async t=>{
  const root = path.resolve(__dirname,'..')
  const tmp = path.join(root,'tmp')
  await fs.mkdir(tmp,{recursive:true})
  const profile = await fs.mkdtemp(path.join(tmp,'resize-'))
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({
    executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+profile]
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(12000)
  t.after(async()=>{
    try {
      if (!t.passed && !page.isClosed()) await page.screenshot({path:path.join(profile,'failure.png')})
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  const win = await app.browserWindow(page)
  await win.evaluate(w=>w.setSize(1320,840))
  async function open() {
    await page.click('#sample')
    await page.waitForSelector('#raster[src]')
    await page.waitForSelector('#pagesResize[aria-valuenow]')
    await page.waitForSelector('.thumb img[src]')
  }
  async function drag(selector,dx,cancel=false) {
    const box = await page.locator(selector).boundingBox()
    const x = box.x+box.width/2, y = box.y+box.height/2
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+dx,y,{steps:5})
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  const width = selector=>page.locator(selector).first().evaluate(el=>el.offsetWidth)
  await open()
  // The editor cancels a drag when the native window loses focus.
  // Start only after the test window has finished activating.
  await page.bringToFront()
  await win.evaluate(w=>w.focus())
  await page.waitForFunction(()=>document.hasFocus() && document.visibilityState === 'visible')
  const left = await width('#pages'), right = await width('#props')
  const thumb = await width('.thumb .frame')
  await drag('#pagesResize',90)
  assert.equal(await width('#pages'),left+90)
  assert.equal(await width('#props'),right)
  await page.waitForFunction(w=>document.querySelector('.thumb .frame').offsetWidth > w,thumb)
  await drag('#propsResize',-80)
  assert.equal(await width('#props'),right+80)
  await drag('#pagesResize',90,true)
  assert.equal(await width('#pages'),left+90)
  await page.click('#togglePages')
  assert.equal(await page.isVisible('#pagesResize'),false)
  await page.click('#togglePages')
  await page.click('#toggleProps')
  assert.equal(await page.isVisible('#propsResize'),false)
  await page.click('#toggleProps')
  await page.locator('#propsResize').press('ArrowRight')
  assert.equal(await width('#props'),right+70)
  assert.equal((await page.title()).startsWith('*'),false)
  await page.reload()
  await open()
  assert.equal(await width('#props'),right+70)
  assert.equal(await width('#pages'),left+90)
  await win.evaluate(w=>w.setSize(960,650))
  await page.waitForFunction(()=>innerWidth < 1000 && document.querySelector('#viewport').offsetWidth >= 370)
  await page.locator('#pagesResize').press('End')
  assert.ok(await width('#viewport')>=370)
  await page.locator('#propsResize').press('Home')
  assert.equal(await width('#props'),206)
  await page.locator('#pagesResize').dblclick()
  await page.locator('#propsResize').press('Enter')
  assert.equal(await width('#pages'),142)
  assert.equal(await width('#props'),226)
  assert.deepEqual(errors,[])
})
