'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const processApi = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

test('explicit save recovers a crashed preview without replaying unsafe writes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '23-pdf-recovery-'))
  const source = path.join(dir, 'İzmir.pdf')
  const image = path.join(dir, 'Zürich.png')
  const output = path.join(dir, 'saved.pdf')
  const copy = path.join(dir, 'recovered.pdf')
  fs.writeFileSync(source, 'original')
  fs.writeFileSync(image, 'photo')

  // Keep the real queue, protocol, filesystem checks and controller. Replace
  // only the child process so a crash can occur at an exact protocol boundary.
  let crashOn, target = output, starts = 0
  const requests = []
  t.mock.method(processApi, 'spawn', () => {
    const worker = ++starts
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stdin.on('data', chunk => {
      const req = JSON.parse(chunk)
      requests.push(req)
      setImmediate(() => {
        if (req.op === crashOn) {
          crashOn = null
          child.emit('close', 1)
          return
        }
        let result = { count: 1, readOnly: null }
        if (req.op === 'image') result = { assetId: 'token-' + worker }
        if (req.op === 'save') fs.writeFileSync(req.path, JSON.stringify(req.edits))
        if (req.op === 'render') result = req.edits
        child.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + '\n')
      })
    })
    return child
  })
  const { documentController } = require('../desktop/document.cjs')
  const app = { isPackaged: false, getAppPath: () => dir, getPath: () => dir }
  const controller = documentController(app, {}, {
    showOpenDialog: async () => ({ filePaths: [image] }),
    showSaveDialog: async () => ({ canceled: !target, filePath: target })
  })
  t.after(() => {
    controller.close()
    if (process.env.PDF_KEEP_TEST_FILES) return
    for (const file of [source, image, output, copy]) fs.rmSync(file, { force: true })
    fs.rmdirSync(dir)
  })
  const a = controller.actions
  const preview = edits => a.render({ page: 0, scale: 1, edits })
  function crashPreview() {
    crashOn = 'render'
    return assert.rejects(preview([]), /engine stopped/)
  }

  await a.drop(source)
  const { assetId } = await a.image()
  const edits = [{ type: 'image', id: 'new-a', page: 0, assetId }]
  await a.save({ saveAs: true, edits })
  await crashPreview()
  target = null
  assert.equal(await a.save({ saveAs: true, edits }), null)
  assert.equal(starts, 1)
  await a.save({ edits })
  assert.deepEqual(requests.filter(r => r.op === 'open').map(r => r.path), [source, source])
  const recovered = JSON.parse(fs.readFileSync(output, 'utf8'))
  assert.equal(recovered[0].assetId, 'token-2')
  assert.deepEqual(await preview(edits), recovered)
  assert.equal(edits[0].assetId, assetId)
  assert.equal(fs.readFileSync(source, 'utf8'), 'original')

  target = copy
  await crashPreview()
  fs.appendFileSync(source, ' changed')
  await assert.rejects(a.save({ saveAs: true, edits }), /original PDF changed/)
  assert.equal(fs.existsSync(copy), false)

  await a.drop(source)
  await a.save()
  await crashPreview()
  await assert.rejects(a.save({ saveAs: true }), /saved in place/)
  assert.equal(fs.existsSync(copy), false)

  await a.blank()
  const blankEdits = [{ ...edits[0], assetId: (await a.image()).assetId }]
  await crashPreview()
  fs.appendFileSync(image, ' changed')
  await assert.rejects(a.save({ edits: blankEdits }), /imported image changed/)
  assert.equal(fs.existsSync(copy), false)
  await a.save({ edits: [] })
  assert.equal(fs.readFileSync(copy, 'utf8'), '[]')

  const before = starts
  crashOn = 'save'
  await assert.rejects(a.save(), /engine stopped/)
  assert.equal(starts, before, 'a dispatched save must not be repeated')
})
