'use strict'
const {createHash} = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {version, productName, devDependencies} = require('../package.json')
const asar = require('@electron/asar')
const root = path.resolve(__dirname,'..')
const release = path.join(root,'artifacts',version)
const app = path.join(release,'win-unpacked')
const resources = path.join(app,'resources')
const archive = path.join(resources,'app.asar')
const installer = productName + '-Setup-' + version
const msi = installer + '.msi'

function verifyFile(from,to) {
  assert.ok(fs.readFileSync(from).equals(fs.readFileSync(to)), 'Different contents: ' + to)
}
function verifyDirectory(source,destination) {
  for (const entry of fs.readdirSync(source,{withFileTypes:true})) {
    const from = path.join(source,entry.name), to = path.join(destination,entry.name)
    if (entry.isDirectory()) verifyDirectory(from,to)
    else verifyFile(from,to)
  }
}

function verifyBundle() {
  const required = ['desktop/main.cjs','desktop/preload.cjs','desktop/document.cjs','desktop/engine.cjs',
    'desktop/languages.cjs','ui/i18n.mjs','ui/language.css','ui/resize.mjs','ui/resize.css','ui/reader.css','ui/reader.mjs',
    ...Object.keys(require('../desktop/languages.cjs').languages).map(code=>'ui/locales/'+code+'.json'),
    'assets/ocr/BIZUDGothic-Regular.ttf','assets/ocr/BIZUDGothic-Bold.ttf',
    'ui/index.html','ui/app.js','ui/document.mjs','ui/pages.mjs','ui/paragraph.mjs','ui/icons.svg','ui/lucide-LICENSE',
    'ui/tools.mjs','ui/compare.mjs','ui/organizer.mjs','ui/organizer.css','ui/tools.css',
    'ui/style.css','ui/sample.png','assets/icon.png','assets/icon.ico'].map(file=>path.normalize(file))
  const files = asar.listPackage(archive).map(name=>name.slice(1))
  const metadata = JSON.parse(asar.extractFile(archive,'package.json'))
  assert.equal(metadata.version,version,'Unexpected package version')
  assert.ok(asar.extractFile(archive,path.normalize('ui/index.html')).toString('utf8')
    .includes('<small>'+version+'</small>'),'Unexpected title bar version')
  for (const name of required) {
    assert.ok(files.includes(name),'Missing from app archive: ' + name)
    assert.ok(asar.extractFile(archive,name).equals(fs.readFileSync(path.join(root,name))), 'Rebuild required: '+name)
  }
  const allowed = new Set([...required,'package.json','ui','desktop','assets',path.normalize('assets/ocr'),path.normalize('ui/locales')])
  for (const name of files) assert.ok(allowed.has(name),'Unexpected packaged file: '+name)
  verifyFile(path.join(root,'assets/example.pdf'),path.join(resources,'assets/example.pdf'))
  const notices = path.join(resources,'notices')
  for (const file of ['LICENSE','THIRD_PARTY_NOTICES.md']) {
    verifyFile(path.join(root,file),path.join(notices,file))
  }
  verifyDirectory(path.join(root,'licenses'),path.join(notices,'licenses'))
  verifyFile(path.join(root,'ui/lucide-LICENSE'),path.join(notices,'licenses/lucide.txt'))
  verifyDirectory(path.join(root,'build',version,'worker/pdf-worker'),path.join(resources,'engine'))
  console.log('Verified application files, sample, notices, PDF engine and runtime dependencies.')
}

function verifyMsi() {
  const result = spawnSync('powershell.exe',['-NoProfile','-NonInteractive',
    '-File',path.join(root,'scripts','verify-msi.ps1'),'-MsiPath',path.join(release,msi)],
    {cwd:root,stdio:'inherit',windowsHide:true})
  if (result.error) throw result.error
  assert.equal(result.status,0,'Windows Installer validation failed')
}

function testPackaged() {
  const env = {...process.env,PDF_APP_EXE:path.join(app,productName+'.exe'),
    PDF_WORKER_EXE:path.join(resources,'engine/pdf-worker.exe')}
  for (const [file, args] of [
    [path.join(root,'.venv/Scripts/python.exe'),['-m','unittest','discover','-s','test','-p','test_worker.py']],
    [path.join(root,'.venv/Scripts/python.exe'),['-m','unittest','discover','-s','test','-p','test_pages.py']],
    [path.join(root,'.venv/Scripts/python.exe'),['-m','unittest','test.test_tools','test.test_ocr']],
    // Native windows compete for focus. A blur intentionally cancels a drag.
    [process.execPath,['--test','--test-concurrency=1','test/desktop.test.cjs','test/panel.test.cjs','test/signed.test.cjs',
      'test/pages.test.cjs','test/organizer.test.cjs','test/ocr-ui.test.cjs','test/page-tools.test.cjs','test/crop.test.cjs',
      'test/resize.test.cjs','test/languages.test.cjs','test/layout-copy.test.cjs','test/read-mode.test.cjs',
      'test/scan-fit.test.cjs','test/editor-access.test.cjs','test/theme.test.cjs']]
  ]) {
    const result = spawnSync(file,args,{cwd:root,stdio:'inherit',windowsHide:true,env})
    if (result.error) throw result.error
    assert.equal(result.status,0,'Packaged regression test failed')
  }
}

async function checksums() {
  const lines = []
  const files = [msi,installer+'.exe',productName+'-Portable-'+version+'.exe']
  const ffmpeg = 'ffmpeg-source-electron-' + devDependencies.electron + '.zip'
  if (fs.existsSync(path.join(release,ffmpeg))) files.push(ffmpeg)
  for (const file of files) {
    const filename = path.join(release,file)
    const hash = createHash('sha256')
    const stream = fs.createReadStream(filename)
    let length = 0
    for await (const chunk of stream) {
      if (!length) {
        const magic = file === msi ? 'd0cf11e0a1b11ae1' : file === ffmpeg ? '504b0304' : '4d5a'
        assert.equal(chunk.toString('hex',0,magic.length / 2),magic,file)
      }
      hash.update(chunk)
      length += chunk.length
    }
    assert.ok(length > 10*1024*1024,'Unexpected package size: ' + file)
    console.log(file, length, 'bytes')
    lines.push(hash.digest('hex') + '  ' + file)
  }
  fs.writeFileSync(path.join(release,'SHA256SUMS.txt'),lines.join('\n') + '\n')
  console.log(lines.join('\n'))
}

verifyBundle()
verifyMsi()
testPackaged()
checksums().catch(error=>{console.error(error);process.exitCode=1})
