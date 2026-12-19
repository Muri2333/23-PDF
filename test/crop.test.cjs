'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const {_electron} = require('playwright-core')

test('crop validates paired margins and keeps all four handles independent at 98% trim', {timeout:60000}, async t=>{
  const root = path.resolve(__dirname,'..')
  const tmp = path.join(root,'tmp')
  await fs.mkdir(tmp,{recursive:true})
  const profile = await fs.mkdtemp(path.join(tmp,'crop-'))
  const exe = process.env.PDF_APP_EXE
  const app = await _electron.launch({executablePath:exe || require('electron'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+profile]})
  t.after(async()=>{
    try {
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>win.destroy()))
    } finally { await app.close().catch(()=>{}) }
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(960,650))
  await page.click('#sample')
  await page.locator('.thumb').first().click({button:'right'})
  await page.click('#cropPage')
  await page.waitForSelector('#cropDialog')
  const status = page.locator('#cropInfo[role=status]')
  const preview = await status.innerText()
  const fill = (side,n)=>page.fill('#crop'+side,String(n))
  const value = async side=>Number(await page.inputValue('#crop'+side))
  const invalid = page.locator('#cropDialog input[aria-invalid=true]')
  for (const [start,end,message] of [['Left','Right',/Left and right/],['Top','Bottom',/Top and bottom/]]) {
    await page.click('#resetCrop')
    await fill(start,60)
    await fill(end,38)
    assert.ok(await page.isEnabled('#cropApply'))
    const last = await page.getAttribute('#cropBox','style')
    for (const bad of [39,40]) {
      await fill(end,bad)
      assert.ok(await page.isDisabled('#cropApply'))
      assert.match(await status.innerText(),message)
      assert.match(await status.innerText(),/last valid margins/)
      assert.equal(await invalid.count(),2)
      assert.equal(await page.getAttribute('#cropBox','style'),last)
    }
    await fill(end,20)
    assert.equal(await invalid.count(),0)
    assert.equal(await status.innerText(),preview)
    assert.ok(await page.isEnabled('#cropApply'))
    assert.notEqual(await page.getAttribute('#cropBox','style'),last)
  }
  await page.click('#resetCrop')
  await fill('Left',0.1)
  await fill('Right',97.9)
  assert.ok(await page.isEnabled('#cropApply'))
  await fill('Right','')
  assert.equal(await invalid.count(),1)
  assert.ok(await page.isDisabled('#cropApply'))
  await page.click('#resetCrop')
  assert.equal(await invalid.count(),0)
  assert.equal(await status.innerText(),preview)

  // Test both constrained axes together. Outward motion must only change
  // the two sides owned by the grabbed corner, including off-page handles.
  for (const trim of [36,37,38]) for (const corner of ['tl','tr','bl','br']) {
    const left = corner.endsWith('l'), top = corner.startsWith('t')
    await fill('Left',60)
    await fill('Right',trim)
    await fill('Top',60)
    await fill('Bottom',trim)
    const target = page.locator('[data-corner="'+corner+'"]')
    const {x,y,hit} = await target.evaluate(el=>{
      const rect = el.getBoundingClientRect()
      const x = rect.x + rect.width/2, y = rect.y + rect.height/2
      return {x,y,hit:document.elementFromPoint(x,y)?.dataset.corner}
    })
    assert.equal(hit,corner)
    await page.mouse.move(x,y)
    await page.mouse.down()
    try { await page.mouse.move(x+(left ? -24 : 24),y+(top ? -24 : 24),{steps:3}) }
    finally { await page.mouse.up() }
    assert.equal(await value(left ? 'Right' : 'Left'),left ? trim : 60)
    assert.equal(await value(top ? 'Bottom' : 'Top'),top ? trim : 60)
    assert.ok(await value(left ? 'Left' : 'Right') < (left ? 60 : trim))
    assert.ok(await value(top ? 'Top' : 'Bottom') < (top ? 60 : trim))
  }
})
