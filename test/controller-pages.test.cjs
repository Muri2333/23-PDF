'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const processApi = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')

test('page snapshots and recovered saves remain isolated by editor window', async t => {
  const source = path.resolve('source.pdf')
  const alias = path.resolve('alias.pdf')
  const extra = path.resolve('extra.pdf')
  const merged = path.resolve('merged.pdf')
  const selected = path.resolve('selected.pdf')
  // Simulate changes at precise protocol boundaries without writing any PDFs.
  const stamps = new Map([[source, 1], [alias, 1], [extra, 2]])
  async function stat(file) {
    if (!stamps.has(file)) throw Object.assign(new Error('Missing'), { code: 'ENOENT' })
    return { ino: stamps.get(file), isFile: () => true }
  }
  t.mock.method(fs, 'stat', stat)
  t.mock.method(fs, 'lstat', stat)
  const requests = []
  const data = 'A'.repeat(4_100_000) // Exceeds the ordinary edit-request cap.
  t.mock.method(processApi, 'spawn', () => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stdin.on('data', chunk => setImmediate(() => {
      const req = JSON.parse(chunk)
      requests.push(req)
      if (req.op === 'render') return child.emit('close', 1)
      let result = { count: 2, readOnly: null }
      if (req.op === 'append') result = { start: 2, count: 2 }
      if (req.op === 'inspect') result = { canEditLayout: req.page === 1 }
      if (req.op === 'derive' && req.kind === 'layoutCopy') result = { start: 2, count: 1 }
      if (req.op === 'extract') result = data
      if (req.op === 'save') stamps.set(req.path, stamps.size + 1)
      child.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + '\n')
    }))
    return child
  })
  const { documentController } = require('../desktop/document.cjs')
  const app = { isPackaged: false, getAppPath: () => __dirname, getPath: () => __dirname }
  let target, picked
  const dialog = {
    showOpenDialog: async () => ({ canceled: !picked, filePaths: [picked] }),
    showSaveDialog: async () => ({ canceled: !target, filePath: target })
  }
  const child = documentController(app, {}, dialog)
  const main = documentController(app, {}, dialog, {
    startupFile: source, openWindow: ({ copy }) => child.prepareCopy(copy)
  })
  t.after(() => { main.close(); child.close() })
  const parent = main.actions
  const crash = actions => assert.rejects(actions.render({ page: 0, scale: 1, edits: [] }), /engine stopped/)

  assert.equal((await parent.startup()).name, 'source.pdf')
  assert.equal(await parent.startup(), null)
  assert.equal(await parent.append(), null)
  picked = extra
  assert.deepEqual(await parent.append(), { start: 2, count: 2 })
  for (const order of [[], [2, 2], [4], [0, 1.5], null]) {
    await assert.rejects(parent.extract({ order }))
    await assert.rejects(parent.save({ order }))
  }
  const edits = [{ id: 't0', page: 0, deleted: true }, { id: 't1', page: 3, deleted: true }]
  assert.deepEqual(await parent.extract({ order: [3, 1], edits }), { count: 2 })
  const extraction = requests.find(req => req.op === 'extract')
  assert.deepEqual(extraction.order, [3, 1])
  assert.deepEqual(extraction.edits, [edits[1]])
  const info = await child.actions.startup()
  assert.equal(info.pendingCopy, true)
  assert.equal(info.count, 2)
  assert.equal(info.data, undefined)
  assert.equal(info.parentFiles, undefined)
  for (target of [source, alias, extra]) await assert.rejects(child.actions.save(), /source PDF unchanged/)

  target = merged
  await crash(parent)
  await parent.save({ saveAs: true, order: [3, 0], edits })
  assert.deepEqual(requests.slice(-3).map(req => req.op), ['open', 'append', 'save'])
  assert.deepEqual(requests.at(-1).order, [3, 0])
  await crash(parent)
  stamps.set(extra, 99)
  await assert.rejects(parent.save({ order: [3, 0] }), /changed or is missing/)
  assert.equal(requests.filter(req => req.op === 'save').length, 1)
  main.close()

  target = selected
  await crash(child.actions)
  await child.actions.save({ order: [1] })
  assert.equal(requests.at(-2).op, 'openBytes')
  assert.equal(requests.at(-2).data, data)
  assert.equal(requests.at(-1).path, selected)
  assert.deepEqual(requests.at(-1).order, [1])

  // A renderer flag cannot substitute for the native dialog. After a crash
  // the controller replays only the particular snapshot already authorized.
  const decisions = [1,0]
  const layout = documentController(app, {}, {
    ...dialog, showMessageBox: async()=>({response:decisions.shift()})
  })
  t.after(()=>layout.close())
  const editor = layout.actions
  await editor.drop(source)
  const operation = {kind:'layoutCopy',order:[1],edits:[],confirmed:true}
  await assert.rejects(editor.derive({...operation,order:[0]}))
  await assert.rejects(editor.derive({...operation,order:[1,0]}))
  assert.equal(await editor.derive(operation),null)
  assert.equal(requests.some(req=>req.op === 'derive'),false)
  assert.deepEqual(await editor.derive(operation),{start:2,count:1})
  assert.equal(decisions.length,0)
  for (target of [source,alias]) await assert.rejects(editor.save({order:[0,2]}),/source PDF unchanged/)
  await crash(editor)
  target = path.resolve('layout-edited.pdf')
  await editor.save({order:[0,2]})
  assert.deepEqual(requests.slice(-3).map(req=>req.op),['open','derive','save'])
  assert.deepEqual(requests.at(-2).order,[1])
  assert.deepEqual(requests.at(-1).order,[0,2])
  target = source
  await assert.rejects(editor.save({saveAs:true,order:[0,1]}),/source PDF unchanged/)
})
