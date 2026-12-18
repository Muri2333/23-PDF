'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')

// Render locally with the same Chromium version as 23-PDF. Use the test file
// as Electron's entry point so this fixture needs neither a browser install
// nor an extra session in the user's running app.
if (process.versions.electron) {
  const {app, BrowserWindow} = require('electron')
  app.whenReady().then(async () => {
    const win = new BrowserWindow({show:false, webPreferences:{sandbox:true}})
    const html = `<!doctype html><meta charset="utf-8">
      <style>
        body { margin:50px; color:#163145; font:16px "Times New Roman"; }
        h1 { font:bold 26px "Segoe UI"; color:#205858; }
        p { font:16px Arial; }
      </style>
      <h1>Zürich ve İzmir</h1>
      <p>İyi günler, Grüße aus der Schweiz.</p>
      <div>Budget 2026</div>`
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const pdf = await win.webContents.printToPDF({pageSize:'A4', printBackground:true})
    await fs.writeFile(path.join(app.getPath('userData'),'source.pdf'),pdf)
    app.exit(0)
  }).catch(error => {
    console.error(error)
    app.exit(1)
  })
} else {
  const {test} = require('node:test')
  const assert = require('node:assert/strict')
  const os = require('node:os')
  const execFile = require('node:util').promisify(require('node:child_process').execFile)
  const {createEngine} = require('../desktop/engine.cjs')

  test('Chromium PDF with mixed fonts preserves unedited text and replaces a Unicode heading', {timeout:45000}, async t => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(),'23-pdf-chrome-'))
    const source = path.join(folder,'source.pdf')
    const target = path.join(folder,'edited.pdf')
    const options = {windowsHide:true, timeout:20000}
    if (!process.env.PDF_KEEP_TEST_FILES) t.after(() => fs.rm(folder,{recursive:true,force:true,maxRetries:5,retryDelay:200}))
    await execFile(require('electron'),[__filename,'--user-data-dir='+folder],options)
    const original = await fs.readFile(source)
    const engine = createEngine(false)
    t.after(() => engine.close())
    const info = await engine.request('open',{path:source})
    assert.equal(info.count,1)
    assert.equal(info.readOnly,null)
    const first = await engine.request('inspect',{page:0})
    assert.equal(first.readOnly,null)
    const heading = first.objects.find(item => item.text === 'Zürich ve İzmir')
    assert.ok(heading,JSON.stringify(first.objects))
    assert.equal(heading.bold,true)
    const text = 'Göl kıyısı ve Zürich'
    await engine.request('save',{path:target,edits:[{...heading,text,page:0}]})
    assert.deepEqual(await fs.readFile(source),original)
    await engine.request('open',{path:target})
    const reopened = await engine.request('inspect',{page:0})
    assert.equal(reopened.readOnly,null)
    const replacement = reopened.objects.find(item => item.text === text)
    assert.ok(replacement)
    assert.equal(replacement.originalFont,heading.originalFont)
    assert.equal(replacement.bold,heading.bold)
    assert.equal(replacement.size,heading.size)
    const python = path.resolve(__dirname,'../.venv/Scripts/python.exe')
    const {stdout} = await execFile(python,['-X','utf8','-c',
      'import pypdf,sys;print(pypdf.PdfReader(sys.argv[1]).pages[0].extract_text())',target],options)
    assert.ok(stdout.includes(text),stdout)
    assert.ok(!stdout.includes(heading.text),stdout)
    assert.ok(stdout.includes('İyi günler, Grüße aus der Schweiz.'),stdout)
    assert.ok(stdout.includes('Budget 2026'),stdout)
  })
}
