'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')

const root = path.resolve(__dirname, '..')
const python = path.join(root, '.venv', 'Scripts', 'python.exe')
const build = path.join(root, 'build', require('../package.json').version)
const output = path.join(build, 'worker', 'pdf-worker')
const packages = path.join(root, '.venv', 'Lib', 'site-packages')

if (!fs.existsSync(python)) throw new Error('Run npm run setup before building the PDF engine.')

function runPython(args, stdio) {
  const result = spawnSync(python, ['-I', ...args], {
    cwd: root, encoding: 'utf8', windowsHide: true, stdio,
    env: { ...process.env, PYINSTALLER_CONFIG_DIR: path.join(root, 'build', 'pyinstaller-cache') }
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || 'PDF engine build failed.')
  return result.stdout
}

// Electron supplies the pipes and hides the child window. A windowed build
// would remove the standard streams used for the JSON request protocol.
runPython([
  '-m', 'PyInstaller', '--onedir', '--console', '--noconfirm', '--noupx',
  '--name', 'pdf-worker', '--icon', path.join(root, 'assets', 'icon.ico'), '--log-level', 'WARN',
  '--distpath', path.join(build,'worker'), '--specpath', path.join(build,'spec'), '--workpath', path.join(build,'pyinstaller'),
  '--collect-submodules', 'fontTools.ttLib.tables',
  '--add-binary', path.join(packages,'tesserocr.libs','*.dll') + ':tesserocr.libs',
  '--add-data', path.join(root,'assets','ocr') + ':ocr',
  'engine/worker.py'
], 'inherit')

// The PDFium hooks in pyinstaller-hooks-contrib supply both package data files
// and the native binary. Detect a missing hook before packaging the desktop app.
for (const file of ['pypdfium2/version.json', 'pypdfium2_raw/version.json', 'pypdfium2_raw/pdfium.dll',
  'ocr/BIZUDGothic-Regular.ttf','ocr/BIZUDGothic-Bold.ttf','ocr/OFL.txt','ocr/LICENSE','ocr/README.md',
  ...Object.values(require('../desktop/languages.cjs').languages).map(([,code])=>'ocr/'+code+'.traineddata')]) {
  fs.accessSync(path.join(output, '_internal', file))
}

const notices = path.join(output, 'licenses')
fs.mkdirSync(notices, { recursive: true })
const prefix = JSON.parse(runPython(['-c', 'import json, sys; print(json.dumps(sys.base_prefix))'], 'pipe'))
fs.copyFileSync(path.join(prefix, 'LICENSE.txt'), path.join(notices, 'Python.txt'))
const distributions = fs.readdirSync(packages).filter(name => name.endsWith('.dist-info'))
for (const library of ['pypdfium2', 'pypdf', 'fonttools', 'pillow', 'pyinstaller','tesserocr']) {
  const dist = distributions.find(name => name.startsWith(library + '-'))
  if (!dist) throw new Error('Missing dependency: ' + library)
  fs.cpSync(path.join(packages, dist, 'licenses'), path.join(notices, path.parse(dist).name), { recursive: true })
}

// tesserocr's Windows wheel ships GNU libiconv and libcharset as separate
// DLLs. Supply the corresponding source and the conda-forge patches with
// every installer. Recheck the native dependency when upgrading the wheel.
for (const file of [
  'tesserocr-2.13.0/.wheel-licenses/libiconv/COPYING.LIB',
  'tesserocr-2.13.0/.wheel-licenses/tesseract/tesseract/LICENSE',
  'tesserocr-2.13.0/.wheel-licenses/leptonica/leptonica-license.txt'
]) fs.accessSync(path.join(notices, file))

const sourceDirectory = path.join(notices, 'libiconv')
fs.mkdirSync(sourceDirectory, { recursive: true })
async function includeSource(name, url, digest) {
  const response = await fetch(url, { signal: AbortSignal.timeout(90000) })
  if (!response.ok) throw new Error(`Cannot obtain ${name}: HTTP ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(data).digest('hex') !== digest) {
    throw new Error('Unexpected SHA-256 for ' + name)
  }
  fs.writeFileSync(path.join(sourceDirectory, name), data)
}

Promise.all([
  includeSource('libiconv-1.18.tar.gz',
    'https://ftp.gnu.org/gnu/libiconv/libiconv-1.18.tar.gz',
    '3b08f5f4f9b4eb82f151a7040bfd6fe6c6fb922efe4b1659c66ea933276965e8'),
  includeSource('libiconv-feedstock-559c9b6.tar.gz',
    'https://codeload.github.com/conda-forge/libiconv-feedstock/tar.gz/559c9b61d0aa98838e8c7b2b4f98b4ab61c8489d',
    '2efbe6a5318aada373726c6dc2d258e5fbe79a22053d479ec85c5c55fdfb5279')
]).then(() => console.log('Built', path.join(output, 'pdf-worker.exe'))).catch(error => {
  console.error('Failed to include GNU libiconv source.', error)
  process.exitCode = 1
})
