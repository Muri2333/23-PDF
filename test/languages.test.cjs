'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')
const {languages,localizeDialogs} = require('../desktop/languages.cjs')

const root = path.resolve(__dirname,'..')
const locales = ['en','de','fr','it','ja','nl','pl','pt','ru','es','tr']
const catalog = code => require('../ui/locales/'+code+'.json')
const placeholders = value => (value.match(/\{[^{}]+\}/g) || []).sort()

test('all UI languages have the same keys and preserve every placeholder',()=>{
  const original = catalog('en')
  assert.deepEqual(Object.keys(languages).sort(),[...locales].sort())
  assert.equal(new Set(Object.values(languages).map(pair=>pair[1])).size,locales.length)
  for (const code of locales) {
    const strings = catalog(code)
    assert.deepEqual(Object.keys(strings).sort(),Object.keys(original).sort(),code)
    for (const [key,value] of Object.entries(strings)) {
      const label = code+' / '+key
      assert.equal(typeof value,'string',label)
      assert.ok(value.trim(),label)
      assert.deepEqual(placeholders(value),placeholders(original[key]),label)
    }
  }
})

test('localized native dialogs preserve button order, file names and filter extensions',()=>{
  const local = localizeDialogs({showMessageBox:(_,options)=>options,showSaveDialog:(_,options)=>options})
  for (const input of [null,'__proto__','../package',42]) assert.equal(local.language(input).code,'en')
  for (const code of locales) {
    const words = catalog(code)
    local.language(code)
    const question = local.dialog.showMessageBox(null,{
      title:'23-PDF · Signed PDF',message:'Remove the editing restriction for this signed PDF?',
      buttons:['Yes','No'],defaultId:1,cancelId:1
    })
    assert.equal(question.title,'23-PDF · '+words['Signed PDF'])
    assert.equal(question.message,words['Remove the editing restriction for this signed PDF?'])
    assert.deepEqual(question.buttons,[words.Yes,words.No])
    assert.equal(question.defaultId,1)
    assert.equal(question.cancelId,1)
    const save = local.dialog.showSaveDialog(null,{
      title:'Save PDF As',defaultPath:'Open PDF.pdf',filters:[{name:'PDF documents',extensions:['pdf']}]
    })
    assert.deepEqual(save,{
      title:words['Save PDF As'],defaultPath:'Open PDF.pdf',filters:[{name:words['PDF documents'],extensions:['pdf']}]
    })
  }
})

test('switch languages in an active draft, use automatic OCR and restore language on relaunch',{timeout:90000},async t=>{
  const temp = path.join(root,'tmp')
  await fs.mkdir(temp,{recursive:true})
  const profile = await fs.mkdtemp(path.join(temp,'languages-'))
  const exe = process.env.PDF_APP_EXE
  const errors = []
  let app, page
  async function launch() {
    app = await _electron.launch({
      executablePath:exe || require('electron'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile]
    })
    page = await app.firstWindow()
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(15000)
    await page.waitForFunction(n=>document.querySelector('#appLanguage')?.options.length === n &&
      !document.body.classList.contains('busy'),locales.length)
  }
  t.after(async()=>{
    if (!app) return
    try {
      if (!t.passed && page && !page.isClosed()) await page.screenshot({path:path.join(profile,'failure.png')})
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  await launch()
  assert.equal(await page.inputValue('#appLanguage'),'en')
  assert.equal(await page.getAttribute('html','lang'),'en')
  assert.equal((await page.textContent('#openHome')).trim(),'Open PDF')
  const choices = await page.locator('#appLanguage option').evaluateAll(options=>options.map(o=>o.value))
  assert.deepEqual(choices.sort(),[...locales].sort())
  const win = await app.browserWindow(page)
  await win.evaluate(w=>w.setSize(960,650))
  // Windows may round the content dimensions up at fractional display scaling.
  await page.waitForFunction(()=>Math.abs(innerWidth-960) <= 2 && Math.abs(innerHeight-650) <= 2)
  await page.click('#sample')
  await page.waitForSelector('#raster[src]')
  await page.waitForSelector('#select + #ocrButton:enabled')
  const texts = page.locator('.object.text')
  const heading = await texts.evaluateAll(nodes=>nodes.reduce((best,node,i)=>
    node.offsetHeight > nodes[best].offsetHeight ? i : best,0))
  await texts.nth(heading).click()
  const original = await page.inputValue('#panelText')
  // Use a catalog key as document content to catch accidental translation.
  const draft = 'Open PDF'
  await page.fill('#panelText',draft)
  await page.waitForSelector('#inline:visible')
  for (const code of locales) {
    const strings = catalog(code)
    await page.selectOption('#appLanguage',code)
    await page.waitForFunction(lang=>document.documentElement.lang === lang,code)
    const labels = await page.evaluate(()=>{
      const nav = document.querySelector('nav')
      const text = selector=>document.querySelector(selector).textContent.trim()
      const aria = selector=>document.querySelector(selector).getAttribute('aria-label')
      return {
        toolbarFits:nav.scrollWidth <= nav.clientWidth,
        file:text('#fileMenuButton'),save:text('#save span'),saveAs:text('#saveAs span'),
        status:text('#status'),panel:text('#panelTextLabel'),
        appLanguage:aria('#appLanguage'),ocr:aria('#ocrButton'),pages:aria('#pagesResize'),
        thumbnail:aria('.thumb[data-index="0"]'),
        panelDraft:document.querySelector('#panelText').value,
        pageDraft:document.querySelector('#inline').value,
        editing:!document.querySelector('#inline').hidden
      }
    })
    assert.deepEqual(labels,{
      toolbarFits:true,
      file:strings.File,save:strings.Save,saveAs:strings['Save as'],
      status:strings['Unsaved changes'],panel:strings['Text content'],
      appLanguage:strings['App language'],ocr:strings['Recognize Text (OCR)'],pages:strings['Resize Pages panel'],
      thumbnail:strings['Page {n}'].replace('{n}','1'),
      panelDraft:draft,pageDraft:draft,editing:true
    },code)
  }
  await page.click('#cancelDraft')
  assert.equal(await page.inputValue('#panelText'),original)
  assert.equal(await page.textContent('#status'),catalog('tr').Ready)
  await page.click('#ocrButton')
  await page.waitForSelector('#ocrDialog[open]')
  assert.equal(await page.locator('#ocrLanguage').count(),0)
  assert.equal((await page.textContent('#ocrTitle')).trim(),catalog('tr')['Recognize Text (OCR)'])
  await page.keyboard.press('Escape')
  await page.waitForSelector('#ocrDialog',{state:'hidden'})
  await app.close()
  app = null
  await launch()
  assert.equal(await page.inputValue('#appLanguage'),'tr')
  assert.equal(await page.getAttribute('html','lang'),'tr')
  assert.equal((await page.textContent('#openHome')).trim(),catalog('tr')['Open PDF'])
  assert.deepEqual(errors,[])
})
