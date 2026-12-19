'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createEngine } = require('./engine.cjs')

const pdf = ['pdf']
const images = ['png', 'jpg', 'jpeg']
const pdfFilter = [{ name: 'PDF documents', extensions: pdf }]
const changed = 'The original PDF was changed or removed outside 23-PDF. Use Save As and choose a different file.'

function validatePath(file, extensions) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0') ||
      file.slice(path.parse(file).root.length).includes(':') ||
      !extensions.includes(path.extname(file).slice(1).toLowerCase())) {
    throw new Error(extensions === pdf ? 'Choose a PDF file.' : 'Choose a PNG or JPEG image.')
  }
}

async function fingerprint(file) {
  const info = await fs.stat(file, { bigint: true })
  if (!info.isFile()) throw new Error('Choose a regular file.')
  return [info.dev, info.ino, info.mtimeNs, info.size].join('/')
}

function samePath(first, second) {
  return !!first && !!second && path.resolve(first).toLowerCase() === path.resolve(second).toLowerCase()
}

function pageIndex(value, count) {
  if (!Number.isInteger(value) || value < 0 || value >= count) throw new Error('Invalid page number.')
  return value
}

// Never forward renderer-controlled path, operation, ID or arbitrary nested
// properties to the process that can write PDFs.
function editsFor(edits = [], count) {
  if (!Array.isArray(edits)) throw new Error('Invalid edits.')
  return edits.map(edit => {
    if (!edit || typeof edit.id !== 'string' || !edit.id) throw new Error('Invalid object ID.')
    const result = { id: edit.id, page: pageIndex(edit.page, count) }
    if (edit.deleted === true) return { ...result, deleted: true }
    if (!['image', 'text'].includes(edit.type)) throw new Error('Invalid object type.')
    result.type = edit.type
    for (const key of ['x', 'y', 'w', 'h', 'size', 'baseline', 'lineHeight']) {
      if (edit[key] == null) continue
      if (!Number.isFinite(edit[key])) throw new Error('Invalid object dimensions.')
      result[key] = edit[key]
    }
    for (const key of ['text', 'font', 'originalFont', 'assetId', 'color']) {
      if (edit[key] == null) continue
      if (typeof edit[key] !== 'string') throw new Error('Invalid object property.')
      result[key] = edit[key]
    }
    if (edit.type === 'text') {
      result.useOriginal = edit.useOriginal !== false
      result.bold = edit.bold === true
      result.italic = edit.italic === true
    }
    return result
  })
}

function outputFor(doc, edits, order, required = false) {
  const changes = editsFor(edits, doc.count)
  if (!required && order === undefined) return { changes }
  if (!Array.isArray(order) || !order.length || order.length > doc.count) throw new Error('Select valid pages.')
  const pages = Array.from(order, page => pageIndex(page, doc.count))
  const included = new Set(pages)
  if (included.size !== pages.length) throw new Error('Each page can only be included once.')
  return { order: pages, changes: changes.filter(edit => included.has(edit.page)) }
}

function deriveOptions({kind, angle, crop}) {
  if (kind === 'duplicate' || kind === 'blank' || kind === 'layoutCopy') return {kind}
  if (kind === 'rotate' && [90,180,270].includes(angle)) return {kind,angle}
  if (kind === 'ocr') return {kind,language:'auto'}
  if (kind === 'crop' && crop) {
    const {left, top, right, bottom} = crop
    if ([left, top, right, bottom].every(n=>Number.isFinite(n) && n >= 0) &&
        left+right < 1 && top+bottom < 1) return {kind,crop:{left,top,right,bottom}}
  }
  throw new Error('Invalid page operation or settings.')
}

async function destinationStamp(target) {
  const entry = await fs.lstat(target).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!entry) return null
  if (!entry.isFile()) throw new Error('Choose a regular PDF file as the save destination.')
  return fingerprint(target)
}

function sourceFiles(doc) {
  return [...new Set([...doc.parentFiles, doc.source?.path, doc.file,
    ...doc.appended.map(source => source.path)].filter(Boolean))]
}

async function readVerified(engine, op, source) {
  async function verify() {
    if (await fingerprint(source.path).catch(() => null) !== source.stamp) {
      const input = op === 'image' ? 'An imported image' : op === 'append' ? 'An added PDF' : 'The original PDF'
      throw new Error(input + ' changed or is missing. Restore the original file before retrying.')
    }
  }
  await verify()
  const result = await engine.request(op, { path: source.path })
  await verify()
  return result
}

// Renderer asset IDs must survive restarts, including undo/redo. Only reload
// images referenced by this operation, and share the import across previews.
async function withEdits(doc, op, data, edits, beforeWrite) {
  const { engine, assetIds } = doc
  const mapped = []
  for (const edit of edits) {
    const id = edit.assetId
    if (!id) {
      mapped.push(edit)
      continue
    }
    const source = doc.images.get(id)
    if (!source) throw new Error('Unknown image.')
    if (!assetIds.has(id)) {
      const pending = readVerified(engine, 'image', source).then(result => result.assetId)
      assetIds.set(id, pending)
      pending.catch(() => assetIds.delete(id))
    }
    mapped.push({ ...edit, assetId: await assetIds.get(id) })
  }
  return engine.request(op, { ...data, edits: mapped }, beforeWrite)
}

function documentController(app, win, dialog, { startupFile, openWindow } = {}) {
  const samplePath = path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'assets', 'example.pdf')
  let current = null
  let candidate = null
  let busy = false
  let closed = false
  let startupInfo = null

  function document() {
    if (!current) throw new Error('Open a PDF first.')
    return current
  }

  function exclusive(action) {
    return async data => {
      if (busy) throw new Error('Finish the current file operation first.')
      busy = true
      try { return await action(data) }
      finally { busy = false }
    }
  }

  async function startEngine(source, unsignedCopy = false, appended = [], images = new Map()) {
    if (closed) throw new Error('The window is closed.')
    // Keep the previous snapshot available if the new PDF fails to open.
    const engine = candidate = createEngine(app.isPackaged)
    try {
      let result
      if (!source) result = await engine.request('blank')
      else if (source.data) result = await engine.request('openBytes', { data: source.data })
      else result = await readVerified(engine, 'open', source)
      // Only replay a choice already made for this exact source in this session.
      if (unsignedCopy) result = await engine.request('unsignedCopy')
      // Physical page IDs include hidden and undone imports. Replay every
      // snapshot in insertion order, even if the current output omits it.
      const replay = { engine, images, assetIds:new Map() }
      for (const item of appended) {
        const added = item.derive
          ? await withEdits(replay, 'derive', item.derive, item.changes)
          : await readVerified(engine, 'append', item)
        if (added.start !== result.count || added.start !== item.start || added.count !== item.count) {
          throw new Error('Unable to verify the pages of an added PDF.')
        }
        result.count += added.count
      }
      return { engine, result, assetIds:replay.assetIds }
    } catch (error) {
      engine.close()
      throw error
    } finally {
      candidate = null
    }
  }

  async function askUnsignedCopy() {
    const doc = document()
    if (!doc.canRemoveSignature) return null
    const answer = await dialog.showMessageBox(win, {
      type: 'question', title: '23-PDF · Signed PDF',
      message: 'Remove the editing restriction for this signed PDF?',
      detail: 'Yes opens an editable copy without digital signatures. The signed original will stay unchanged. Choose No to keep viewing the signed PDF.',
      buttons: ['Yes', 'No'], defaultId: 1, cancelId: 1, noLink: true
    })
    if (answer.response !== 0) return null
    const result = await doc.engine.request('unsignedCopy')
    if (!result.unsignedCopy || result.readOnly || result.count !== doc.count) {
      throw new Error('Unable to open an editable unsigned copy.')
    }
    doc.unsignedCopy = true
    doc.canRemoveSignature = false
    doc.readOnly = null
    doc.file = null
    doc.name = path.parse(doc.source.path).name + ' - unsigned.pdf'
    return { ...result, name: doc.name }
  }

  async function open(file, copy) {
    if (file) validatePath(file, pdf)
    const source = copy ? { data: copy.data } : file && { path: file, stamp: await fingerprint(file) }
    const { engine, result } = await startEngine(source)
    if (copy && (result.readOnly || result.count !== copy.count)) {
      engine.close()
      throw new Error('Unable to verify the new PDF.')
    }
    const name = copy ? copy.name : file ? path.basename(file) : 'Untitled.pdf'
    current?.engine.close()
    current = {
      engine, count: result.count, readOnly: result.readOnly, name,
      canRemoveSignature: result.canRemoveSignature, unsignedCopy: false,
      source, appended: [], parentFiles: copy?.parentFiles || [], images: new Map(), assetIds: new Map(),
      file: samePath(file, samplePath) ? null : file, stamp: source?.stamp
    }
    if (current.canRemoveSignature) {
      try {
        const unsigned = await askUnsignedCopy()
        if (unsigned) return unsigned
      } catch (error) {
        // The worker leaves the signed snapshot open when conversion fails.
        return { ...result, name, copyError: error.message }
      }
    }
    return { ...result, name, pendingCopy: !!copy }
  }

  async function pick(filters) {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile'], filters })
    return canceled ? null : filePaths[0]
  }

  async function append() {
    const doc = document()
    if (doc.readOnly) throw new Error(doc.readOnly)
    const file = await pick(pdfFilter)
    if (!file) return null
    validatePath(file, pdf)
    const stamp = await fingerprint(file)
    const { start, count } = await doc.engine.request('append', { path: file })
    if (start !== doc.count || !Number.isSafeInteger(count) || count < 1) {
      doc.engine.close()
      throw new Error('Unable to verify the added pages. Use Save As to recover your edits.')
    }
    doc.appended.push({ path: file, stamp, start, count })
    doc.count += count
    return { start, count }
  }

  async function extract({ edits, order } = {}) {
    const doc = document()
    if (doc.readOnly) throw new Error(doc.readOnly)
    const output = outputFor(doc, edits, order, true)
    const data = await withEdits(doc, 'extract', { order: output.order }, output.changes)
    if (typeof data !== 'string' || !data) throw new Error('Unable to create a new PDF.')
    const count = output.order.length
    const suffix = count === 1 ? ' - page.pdf' : ' - selected pages.pdf'
    const name = path.parse(doc.name).name + suffix
    const parentFiles = sourceFiles(doc)
    // The new controller can recover from this snapshot after the originating
    // window closes. Keep its PDF bytes and source paths out of renderer IPC.
    await openWindow({ copy: { data, name, count, parentFiles } })
    return { count }
  }

  // New immutable snapshots allow a page to be edited independently of its
  // duplicate. Retain each recipe for recovery, including undone operations.
  async function derive(options = {}) {
    const doc = document()
    if (doc.readOnly) throw new Error(doc.readOnly)
    const {changes,order} = outputFor(doc,options.edits,options.order,true)
    const recipe = {...deriveOptions(options),order}
    if (recipe.kind === 'layoutCopy') {
      // Consent comes from the native window, never from a renderer flag.
      if (order.length !== 1 || changes.length ||
          !(await doc.engine.request('inspect',{page:order[0]})).canEditLayout) {
        throw new Error('Invalid page operation or settings.')
      }
      const answer = await dialog.showMessageBox(win,{
        type:'warning', title:'23-PDF',
        message:'Editing could change the layout of this page. Continue?',
        detail:'Yes opens an editable copy of this page. The original PDF stays unchanged. Save your changes in a new file. Use Restore original page to revert just this page.',
        buttons:['Yes, continue','No'], defaultId:1, cancelId:1, noLink:true
      })
      if (answer.response !== 0) return null
    }
    const {start,count} = await withEdits(doc,'derive',recipe,changes)
    if (start !== doc.count || count !== (recipe.kind === 'blank' ? 1 : order.length)) {
      doc.engine.close()
      throw new Error('The new pages could not be verified. Use Save As to recover your edits.')
    }
    doc.appended.push({derive:recipe,changes,start,count})
    doc.count += count
    if (recipe.kind === 'layoutCopy' && !doc.hasLayoutCopy) {
      // Keep the source and the file displayed at consent protected even
      // after undo, a later Save As, or recovery of the worker process.
      doc.hasLayoutCopy = true
      doc.parentFiles = sourceFiles(doc)
      doc.layoutOriginal = doc.file
      doc.file = null
    }
    return {start,count}
  }

  async function writeSelection(doc, target, order, changes, expected) {
    return withEdits(doc,'export',{path:target,order},changes,async()=>{
      if (await destinationStamp(target) !== expected) throw new Error('The export destination changed. Choose a new file.')
    })
  }

  async function exportPages({edits,order} = {}) {
    const doc = document()
    if (doc.readOnly) throw new Error(doc.readOnly)
    const output = outputFor(doc,edits,order,true)
    const {canceled,filePath} = await dialog.showSaveDialog(win,{
      title:'Extract Pages',filters:pdfFilter,
      defaultPath:path.join(doc.file ? path.dirname(doc.file) : app.getPath('documents'),
        path.parse(doc.name).name + ' - extracted.pdf')
    })
    if (canceled) return null
    validatePath(filePath,pdf)
    const expected = await destinationStamp(filePath)
    for (const file of [...sourceFiles(doc),samplePath]) {
      if (samePath(file,filePath) || (expected && await fingerprint(file).catch(()=>null) === expected)) {
        throw new Error('Choose a new file to keep the source PDF unchanged.')
      }
    }
    await writeSelection(doc,filePath,output.order,output.changes,expected)
    return {name:path.basename(filePath)}
  }

  async function split({edits,groups} = {}) {
    const doc = document()
    if (doc.readOnly) throw new Error(doc.readOnly)
    if (!Array.isArray(groups) || groups.length < 2 || groups.length > doc.count ||
        !groups.every(group=>Array.isArray(group) && group.length)) {
      throw new Error('Choose at least two page ranges.')
    }
    const output = outputFor(doc,edits,groups.flat(),true)
    const {canceled,filePaths} = await dialog.showOpenDialog(win,{
      title:'Choose a folder for the split PDFs', properties:['openDirectory','createDirectory']
    })
    if (canceled || !filePaths[0]) return null
    // No output path comes from the renderer. Reserve a fresh directory so a
    // previous split and other documents can never be silently overwritten.
    const base = path.parse(doc.name).name.slice(0,90) + ' - split'
    let folder
    for (let i=1; i<=1000; i++) {
      const candidate = path.join(filePaths[0],base + (i === 1 ? '' : ' (' + i + ')'))
      try { await fs.mkdir(candidate); folder = candidate; break }
      catch (error) { if (error.code !== 'EEXIST') throw error }
    }
    if (!folder) throw new Error('Choose another folder for the split PDFs.')
    let complete = 0
    try {
      for (const group of groups) {
        const file = 'Part ' + String(complete+1).padStart(Math.max(2,String(groups.length).length),'0') + '.pdf'
        const included = new Set(group)
        await writeSelection(doc,path.join(folder,file),group,output.changes.filter(edit=>included.has(edit.page)),null)
        complete++
      }
    } catch (error) {
      throw new Error('Saved ' + complete + ' of ' + groups.length + ' PDFs in ' + path.basename(folder) + '. ' + error.message)
    }
    return {count:complete,folder:path.basename(folder)}
  }

  async function compareOpen() {
    const doc = document()
    const file = await pick(pdfFilter)
    if (!file) return null
    validatePath(file,pdf)
    const {count} = await doc.engine.request('compareOpen',{path:file})
    doc.comparisonCount = count
    return {name:path.basename(file),count}
  }

  async function comparePage({page,otherPage,edits,summary} = {}) {
    const doc = document()
    if (!doc.comparisonCount || (page === null && otherPage === null)) throw new Error('Choose a comparison PDF first.')
    if (page !== null) pageIndex(page,doc.count)
    if (otherPage !== null) pageIndex(otherPage,doc.comparisonCount)
    return withEdits(doc,'comparePage',{page,otherPage,summary:summary === true},editsFor(edits,doc.count))
  }

  async function save({ edits, order, saveAs = false } = {}) {
    const doc = document()
    if (doc.readOnly) throw new Error(doc.readOnly)
    const output = outputFor(doc, edits, order)
    let target = doc.file
    if (saveAs || !target) {
      const suggested = target || doc.layoutOriginal
      const result = await dialog.showSaveDialog(win, {
        title: 'Save PDF As', filters: pdfFilter,
        defaultPath: suggested ? path.join(path.dirname(suggested), path.parse(suggested).name + ' - edited.pdf') :
          doc.unsignedCopy ? path.join(path.dirname(doc.source.path), doc.name) :
          path.join(app.getPath('documents'), doc.name)
      })
      if (result.canceled) return null
      target = result.filePath
    }
    validatePath(target, pdf)
    if (doc.unsignedCopy && samePath(target, doc.source.path)) {
      throw new Error('Choose another file to keep the signed original unchanged.')
    }
    if (samePath(target, samplePath)) throw new Error('Choose a different name to keep the example PDF intact.')
    const expected = samePath(target, doc.file) ? doc.stamp : await destinationStamp(target)
    for (const file of doc.parentFiles) {
      // The save picker may reach an existing parent through a junction or
      // another alias. Compare file identities when selecting a destination.
      if (samePath(file, target) || (expected && !samePath(target, doc.file) &&
          await fingerprint(file).catch(() => null) === expected)) {
        throw new Error('Choose another file to keep the source PDF unchanged.')
      }
    }
    let dispatched = false
    const write = () => withEdits(doc, 'save', { path: target, order: output.order }, output.changes, async () => {
      if (await destinationStamp(target) !== expected) throw new Error(changed)
      dispatched = true
    })
    try {
      await write()
    } catch (error) {
      // A queued save may have failed behind a crashed render. Never retry
      // a dispatched write: the worker may have already replaced its target.
      if (dispatched || !doc.engine.failed || closed) throw error
      if (doc.sourceOverwritten) throw new Error('The original was saved in place. Reopen the last saved PDF. Unsaved edits cannot be replayed safely.')
      const { engine, result, assetIds } = await startEngine(doc.source, doc.unsignedCopy, doc.appended, doc.images)
      if (result.readOnly || result.count !== doc.count) {
        engine.close()
        throw new Error('The original PDF could not be verified. No changes were saved.')
      }
      doc.engine = engine
      doc.assetIds = assetIds
      await write()
    }
    if (samePath(target, doc.source?.path)) doc.sourceOverwritten = true
    doc.stamp = await fingerprint(target)
    doc.file = target
    doc.name = path.basename(target)
    return { name: doc.name }
  }

  const actions = {
    startup: exclusive(() => {
      const file = startupFile
      startupFile = null
      const info = startupInfo
      startupInfo = null
      return file ? open(path.resolve(file)) : info
    }),
    blank: exclusive(() => open(null)),
    unsignedCopy: exclusive(askUnsignedCopy),
    sample: exclusive(() => open(samplePath)),
    closeDocument: exclusive(() => {
      current?.engine.close()
      current = null
    }),
    open: exclusive(async () => {
      const file = await pick(pdfFilter)
      return file ? open(file) : null
    }),
    drop: exclusive(file => {
      validatePath(file, pdf)
      return open(file)
    }),
    inspect(page) {
      const doc = document()
      return doc.engine.request('inspect', { page: pageIndex(page, doc.count) })
    },
    render({ page, scale, thumbnail, edits, withFontInfo }) {
      const doc = document()
      if (!Number.isFinite(scale) || scale <= 0 || scale > 12) throw new Error('Invalid zoom level.')
      return withEdits(doc, 'render', {
        page: pageIndex(page, doc.count), scale, thumbnail: thumbnail === true,
        ...(withFontInfo === true && !thumbnail && {withFontInfo:true})
      }, editsFor(edits, doc.count))
    },
    image: exclusive(async () => {
      const doc = document()
      if (doc.readOnly) throw new Error(doc.readOnly)
      const file = await pick([{ name: 'PNG and JPEG images', extensions: images }])
      if (!file) return null
      validatePath(file, images)
      const source = { path: file, stamp: await fingerprint(file) }
      const result = await readVerified(doc.engine, 'image', source)
      doc.images.set(result.assetId, source)
      doc.assetIds.set(result.assetId, result.assetId)
      return result
    }),
    append: exclusive(append),
    extract: exclusive(extract),
    derive: exclusive(derive),
    exportPages: exclusive(exportPages),
    split: exclusive(split),
    compareOpen: exclusive(compareOpen),
    comparePage,
    compareClose() {
      const doc = document()
      doc.comparisonCount = 0
      return doc.engine.request('compareClose')
    },
    save: exclusive(save)
  }
  const prepareCopy = exclusive(async copy => {
    startupInfo = await open(null, copy)
  })
  function close() {
    closed = true
    current?.engine.close()
    candidate?.close()
  }
  return { actions, prepareCopy, close, get busy() { return busy } }
}

module.exports = { documentController }
