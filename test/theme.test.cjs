'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {_electron} = require('playwright-core')

test('theme follows the profile across windows and restarts without changing a PDF draft', {timeout:90000}, async t=>{
  const root = path.resolve(__dirname,'..')
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'23-pdf-theme-'))
  const exe = process.env.PDF_APP_EXE
  let app
  const errors = []
  async function launch() {
    // A browser preference must not split the editor from the native caption.
    app = await _electron.launch({executablePath:exe || require('electron'),colorScheme:'light',
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile]})
    const page = await app.firstWindow()
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(15000)
    await page.waitForFunction(()=>document.querySelector('#appLanguage')?.options.length===11 &&
      !document.body.classList.contains('busy'))
    return page
  }
  async function close() {
    if (!app) return
    try {await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.destroy()))}
    finally {await app.close().catch(()=>{});app=null}
  }
  t.after(close)
  async function verify(page,theme,label) {
    const light = theme==='light'
    await page.waitForFunction(({light,label})=>{
      const button = document.querySelector('#toggleTheme')
      return document.documentElement.dataset.theme===(light?'light':'dark') &&
        button?.title===label && button.getAttribute('aria-label')===label
    },{light,label})
    assert.equal(await page.locator('#toggleTheme svg:visible').count(),1)
    assert.equal(await page.locator('#toggleTheme svg:visible use').getAttribute('href'),light?'icons.svg#Moon':'icons.svg#Sun')
    assert.equal(await page.locator('header').evaluate(h=>getComputedStyle(h).backgroundColor),
      light?'rgb(245, 248, 250)':'rgb(21, 25, 31)')
    assert.equal(await app.evaluate(({nativeTheme})=>nativeTheme.themeSource),theme)
    const win = await app.browserWindow(page)
    assert.equal(await win.evaluate(w=>w.getBackgroundColor().toLowerCase()),light?'#e8eef3':'#101319')
  }
  let page = await launch()
  await verify(page,'dark','Switch to light theme')
  await assert.rejects(page.evaluate(()=>window.pdf.setTheme('other')))
  await page.locator('#toggleTheme').press('Enter')
  await verify(page,'light','Switch to dark theme')
  await page.selectOption('#appLanguage','tr')
  await verify(page,'light','Koyu temaya geç')
  await close()

  page = await launch()
  await page.emulateMedia({colorScheme:'dark'})
  await verify(page,'light','Koyu temaya geç')
  const win = await app.browserWindow(page)
  await win.evaluate(w=>w.setSize(960,650))
  await page.click('#sample')
  await page.waitForSelector('#raster[src]')
  await page.locator('.thumb').first().click({button:'right'})
  const [child] = await Promise.all([app.waitForEvent('window'),page.click('#openAsPdf')])
  await child.waitForSelector('#raster[src]')
  await verify(child,'light','Koyu temaya geç')
  await page.bringToFront()
  await page.locator('.object.text[data-id="t9"]').click()
  await page.fill('#panelText','Lake view')
  // Wait for the draft raster with the original heading removed.
  await page.waitForFunction(()=>document.querySelector('#inline').style.opacity==='1')
  await page.evaluate(()=>{window.originalPage = document.querySelector('#raster').src})
  await page.click('#toggleTheme')
  await verify(page,'dark','Açık temaya geç')
  await verify(child,'dark','Açık temaya geç')
  assert.equal(await page.inputValue('#panelText'),'Lake view')
  assert.equal(await page.inputValue('#inline'),'Lake view')
  assert.ok(await page.evaluate(()=>document.querySelector('#raster').src===window.originalPage))
  assert.deepEqual(errors,[])
})
