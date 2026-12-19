import { DocumentModel } from './document.mjs'
import { pagePanel } from './pages.mjs'
import { pageTools } from './tools.mjs'
import { setupResize } from './resize.mjs'
import { setupLanguages, t, translateError, fitToolbar } from './i18n.mjs'
import { drawReaderText } from './reader.mjs'
import { paragraphFor, wrapText } from './paragraph.mjs'

const api = window.pdf
const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(el => [el.id, el]))
for (const icon of document.querySelectorAll('[data-icon]')) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  use.setAttribute('href', 'icons.svg#' + icon.dataset.icon)
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  icon.replaceWith(svg)
}
for (const button of document.querySelectorAll('button[title]')) {
  button.setAttribute('aria-label', button.title)
  button.classList.toggle('iconOnly', !button.textContent.trim())
}
const clamp = (n, min, max) => Math.max(min, Math.min(n, max))
const pt = n => Math.round(n * 100) / 100
const pressed = (el, value) => el.setAttribute('aria-pressed', String(value))
const editable = target => target.matches('input,textarea,select')
const canvas = document.createElement('canvas').getContext('2d')
let model, page, selected, draft, draftStart, mode, gesture, busy, scale, zoom, toastTimer, noticeText
let hiddenLines = []
// Edits are immutable snapshots. Undo/redo can restore the exact same object
// while a new edit of the same PDF object must get its own verification.
const fontReports = new WeakMap()
let completePreview
let navigation = 0, painting = 0, paintTimer, noticeRevision = 0, found = [], match = -1, searching = 0
const meta = () => model?.pages.get(page)
const items = () => model?.objects(page) || []
const selection = () => draft || items().find(obj => obj.id === selected)
const changed = () => model && (model.info.pendingCopy || model.dirty() || !!draft && JSON.stringify(draft) !== draftStart)
const position = () => model.order.indexOf(page)
const pageContext = {
  ui, api, getModel:()=>model, current:()=>page, run, navigate, finishDraft, showOrder,
  clearError:()=>{ if (ui.notice.classList.contains('error')) notice(meta()?.readOnly) },
  load, toast, fail, travel, blocked:()=>busy || !!gesture || !!document.querySelector('dialog[open]')
}
const panel = pagePanel({...pageContext,command:(...args)=>tools.command(...args)})
const tools = pageTools({...pageContext,selection:panel.orderedIds})
setupResize(ui)
const updateThumbs = panel.update

const isLight = ()=>document.documentElement.dataset.theme === 'light'
function themeLabel() {
  const label = t(isLight() ? 'Switch to dark theme' : 'Switch to light theme')
  ui.toggleTheme.title = label
  ui.toggleTheme.setAttribute('aria-label',label)
}
api.onTheme(mode=>{
  document.documentElement.dataset.theme = mode
  themeLabel()
})
ui.toggleTheme.onclick = ()=>api.setTheme(isLight() ? 'dark' : 'light').catch(fail)

function toast(message, error = false) {
  clearTimeout(toastTimer)
  ui.toast.classList.toggle('error',error)
  ui.toast.textContent = message
  ui.toast.hidden = false
  toastTimer = setTimeout(() => { ui.toast.hidden = true }, error ? 6500 : 3500)
}
function notice(message, error = false) {
  noticeRevision++
  noticeText = message
  ui.notice.hidden = !message
  ui.notice.classList.toggle('error', error)
  ui.chooseFont.hidden = !error || model?.reading || fontReports.get(selection())?.error !== message
  ui.notice.querySelector('span').textContent = (error ? translateError(message) : t(message)) || ''
}
function fail(error) {
  const message = error?.message || 'Could not complete the operation.'
  if (model && !tools.organizer.isOpen()) notice(message, true)
  else toast(translateError(message),true)
}
async function run(task) {
  if (busy) return
  busy = true
  document.body.classList.add('busy')
  try { return await task() }
  catch (e) { fail(e) }
  finally {
    busy = false
    document.body.classList.remove('busy')
  }
}

function refreshStatus() {
  const dirty = !!changed()
  api.dirty(dirty)
  const name = model?.info.name || ''
  ui.filename.textContent = (dirty ? '●  ' : '') + name
  document.title = (name ? (dirty ? '* ' : '') + name + ' — ' : '') + '23-PDF'
  if (!model) return
  const ro = meta()?.readOnly
  ui.dot.classList.toggle('dirty', dirty)
  ui.status.textContent = t(dirty ? 'Unsaved changes' : model.reading ? 'Read mode' : ro ? 'View only' : 'Ready')
  ui.undo.disabled = model.reading || (!model.past.length && !draft)
  ui.redo.disabled = model.reading || !model.future.length || !!draft
  ui.save.disabled = ui.saveAs.disabled = model.reading || !!model.info.readOnly
  ui.text.disabled = ui.image.disabled = model.reading || !!ro
  const index = position()
  ui.previous.disabled = index <= 0
  ui.next.disabled = index >= model.order.length - 1
  ui.page.value = index + 1
  ui.count.textContent = ui.page.max = model.order.length
  ui.pagesTotal.textContent = '/ ' + model.order.length
  ui.addPdf.disabled = ui.ocrButton.disabled = model.reading || !!model.info.readOnly
}

async function save(saveAs = false) {
  if (!model || model.info.readOnly) return false
  finishDraft()
  const result = await api.save({saveAs, ...model.output()})
  if (!result) return false
  model.info.name = result.name
  model.info.pendingCopy = false
  model.markSaved()
  pageContext.clearError()
  refreshStatus()
  updateThumbs()
  tools.organizer.relabel()
  toast(t('Saved {name}',result))
  return true
}
async function canReplace() {
  finishDraft()
  if (!changed()) return true
  ui.confirmText.textContent = t('You have unsaved changes in {name}.',model.info)
  const choice = await new Promise(resolve => {
    ui.confirm.oncancel = () => resolve('cancel')
    for (const key of ['discard', 'cancel', 'keep']) ui[key].onclick = () => {
      ui.confirm.close()
      resolve(key)
    }
    ui.confirm.showModal()
    ui.cancel.focus()
  })
  return choice === 'keep' ? save() : choice === 'discard'
}
function reset() {
  tools.organizer.close()
  releaseSpace()
  if (model?.reading) setReading(false)
  navigation++
  painting++
  clearTimeout(paintTimer)
  model = draft = selected = gesture = null
  completePreview = null
  hiddenLines = []
  closeSearch()
  ui.raster.removeAttribute('src')
  panel.reset()
  ui.layer.replaceChildren()
  ui.inline.hidden = true
  ui.inline.value = ''
  ui.panelText.value = ''
  ui.props.scrollTop = 0
  ui.editor.hidden = true
  ui.home.hidden = false
  ui.toast.hidden = true
  notice()
  refreshStatus()
}
function load(kind, file) {
  return run(async () => {
    if (!await canReplace()) return
    const index = kind === 'unsignedCopy' ? page : 0
    const info = await api[kind](file)
    if (!info) return
    reset()
    model = new DocumentModel({...info,pendingCopy:!!(info.unsignedCopy || info.pendingCopy)})
    modeLabels()
    ui.home.hidden = true
    ui.editor.hidden = false
    page = index
    zoom = 'fit'
    mode = 'select'
    ui.thumbnails.scrollTop = 0
    await navigate(index)
    updateThumbs()
    if (info.copyError) notice(info.copyError, true)
    else if (info.unsignedCopy) toast(t('Unsigned copy opened. Save it as a new PDF.'))
  })
}
function home() {
  if (!model) return
  return run(async () => {
    if (!await canReplace()) return
    await api.closeDocument()
    reset()
  })
}

async function inspect(index, doc = model) {
  if (!doc.pages.has(index)) doc.registerPage(index, await api.inspect(index))
  return doc.pages.get(index)
}
async function navigate(index, id = null, bottom = false, keepPages = false) {
  if (!model?.order.includes(index)) return
  finishDraft()
  const token = ++navigation
  try {
    const details = await inspect(index)
    if (token !== navigation) return
    const switching = index !== page
    page = index
    if (!keepPages) panel.select(index)
    selected = id
    if (switching) {
      completePreview = null
      if (details.backgrounds.size) zoom = 'fit'
      ui.raster.removeAttribute('src')
      ui.viewport.scrollTo(0, 0)
    }
    notice(model.reading && details.canEditLayout ? null : details.readOnly)
    setMode(mode === 'hand' && !id ? 'hand' : model.reading ? 'read' : 'select', false)
    refreshStatus()
    layout()
    if (switching && bottom) ui.viewport.scrollTop = ui.viewport.scrollHeight
    updateThumbs(true)
    if (id) ui.layer.querySelector('.selected')?.scrollIntoView({block:'center', inline:'nearest'})
    await offerLayoutCopy()
  } catch (e) { if (token === navigation) fail(e) }
}

// Prompt only when displaying a page, never when indexing it for Find.
async function offerLayoutCopy(explicit = false) {
  if (model.reading || !meta()?.canEditLayout || tools.organizer.isOpen() ||
      document.body.classList.contains('pageDrag') || (!explicit && model.layoutPrompts.has(page))) return
  model.layoutPrompts.add(page)
  async function copy() {
    const original = page, owner = model
    const result = await api.derive({kind:'layoutCopy',order:[original],edits:[]})
    if (!result || model !== owner || page !== original || model.reading) return
    model.layoutOriginals.set(result.start,model.layoutOriginals.get(original) ?? original)
    if (ui.props.hidden) toggle(ui.props,ui.toggleProps)
    await replacePage(original,result.start)
  }
  if (busy) return copy()
  return run(copy)
}
async function replacePage(original,replacement) {
  // Hidden edits stay available to Undo. Only the visible version is saved.
  finishDraft()
  const before = {page:original,ids:panel.orderedIds()}
  const swap = id=>id === original ? replacement : id
  const after = {page:replacement,ids:before.ids.map(swap)}
  if (model.arrange(model.order.map(swap),before,after)) {
    ui.props.scrollTop = 0
    await showOrder(after)
  }
}
function restoreOriginalPage() {
  if (model.reading || !model.layoutOriginals.has(page)) return
  return run(async()=>{
    await replacePage(page,model.layoutOriginals.get(page))
    if (ui.notice.classList.contains('error')) return
    notice()
    toast(t('Original page restored') + ' · ' + t('Ctrl+Z to undo'))
  })
}

// Keep page geometry in PDF points. Only the CSS layer knows about screen pixels.
function layout() {
  if (!meta()) return
  const {width,height} = meta()
  const view = ui.viewport
  // Apply the scrollbar policy first, then measure the actual usable area.
  // Leave one pixel for rounding at fractional Windows display scales.
  view.dataset.zoom = typeof zoom === 'number' ? 'manual' : zoom
  const inset = 2 * parseFloat(getComputedStyle(ui.paper.parentElement).paddingLeft) + 1
  const w = (view.clientWidth - inset) / width
  const h = (view.clientHeight - inset) / height
  scale = zoom === 'fit' ? Math.min(w,h) : zoom === 'width' ? w : zoom
  scale = clamp(scale, 0.002, 8)
  ui.paper.style.width = width * scale + 'px'
  ui.paper.style.height = height * scale + 'px'
  if (zoom === 'fit') view.scrollTo(0,0)
  else if (zoom === 'width') view.scrollLeft = 0
  view.classList.toggle('canPan',zoom !== 'fit' &&
    (view.scrollWidth > view.clientWidth || view.scrollHeight > view.clientHeight))
  ui.actual.textContent = Math.round(scale * 75) + '%'
  pressed(ui.fit, zoom === 'fit')
  pressed(ui.width, zoom === 'width')
  drawObjects()
  if (draft) styleDraft()
  paint()
}
function zoomTo(value, clientX, clientY) {
  if (!meta()) return
  const view = ui.viewport.getBoundingClientRect()
  const x = clientX ?? view.left + view.width / 2
  const y = clientY ?? view.top + view.height / 2
  const point = coordinates(x,y)
  zoom = typeof value === 'number' ? clamp(value,.08,8) : value
  layout()
  const bounds = ui.paper.getBoundingClientRect()
  if (zoom !== 'fit') ui.viewport.scrollBy(zoom === 'width' ? 0 : bounds.left + point.x * scale - x, bounds.top + point.y * scale - y)
}
new ResizeObserver(() => { if (meta()) layout() }).observe(ui.viewport)

function paint() {
  if (!meta()) return
  const token = ++painting
  const previousNotice = noticeRevision
  clearTimeout(paintTimer)
  paintTimer = setTimeout(async () => {
    // While typing, render the original page without just the selected object.
    // This keeps the actual background visible even on a textured page.
    const edits = model.edits(page).filter(e => !hiddenLines.includes(e.id))
    for (const id of hiddenLines) if (!id.startsWith('new-')) edits.push({page,id,deleted:true})
    const renderingDraft = !!draft
    const request = {page, scale:Math.min(12, scale * Math.max(1.65,devicePixelRatio))}
    try {
      const preview = await api.render({...request, edits, withFontInfo:true})
      if (token !== painting) return
      if (preview.error) {
        const failed = edits.find(item => item.id === preview.objectId)
        if (failed) fontReports.set(failed, {error:preview.error})
        updateFontStatus()
        throw new Error(preview.error)
      }
      const buffer = new Image()
      buffer.src = preview.src
      await buffer.decode()
      if (token !== painting) return
      if (!renderingDraft) completePreview = preview.src
      ui.raster.src = preview.src
      for (const item of edits) {
        const source = preview.fonts[item.id]
        if (source) fontReports.set(item,{source})
      }
      updateFontStatus()
      ui.inline.style.opacity = '1'
      // A late preview must not clear a newer save, append or export error.
      if (previousNotice === noticeRevision && ui.notice.classList.contains('error')) notice(meta().readOnly)
    } catch (e) {
      if (token !== painting) return
      ui.inline.style.opacity = '1'
      if (previousNotice === noticeRevision) fail(e)
      // A page revisited after an unsuccessful edit has no cached raster.
      // Use its source, without accepting or losing the pending change.
      if (!completePreview && !renderingDraft) {
        try {
          const original = await api.render({...request,edits:[]})
          if (token === painting) ui.raster.src = completePreview = original
        } catch { /* Keep the original error visible. */ }
      }
    }
  }, 25)
}


function place(element, item) {
  Object.assign(element.style, {
    left:item.x * scale + 'px', top:item.y * scale + 'px',
    width:Math.max(3,item.w * scale) + 'px', height:Math.max(3,item.h * scale) + 'px'
  })
}
function drawObjects() {
  if (model.reading) {
    ui.layer.classList.remove('areas')
    return drawReaderText(ui.layer,items(),scale,found.filter(m=>m.page===page),selected)
  }
  const fragment = document.createDocumentFragment()
  ui.layer.classList.toggle('areas', ui.outlines.checked)
  for (const item of items()) {
    if (hiddenLines.includes(item.id)) continue
    const el = document.createElement('div')
    el.className = 'object ' + item.type
    el.dataset.id = item.id
    el.title = t(item.type === 'text' ? 'Double-click to edit text' : 'Drag to move image')
    if (found.some(m => m.page === page && m.id === item.id)) el.classList.add('match')
    el.onpointerdown = e => startGesture(e,item,el)
    el.ondblclick = e => {
      e.stopPropagation()
      if (item.type === 'text') beginDraft(item)
    }
    if (selected === item.id) {
      el.classList.add('selected')
      if (item.type === 'image') {
        const handle = document.createElement('div')
        handle.className = 'handle'
        handle.title = t('Drag to resize')
        el.append(handle)
      }
    }
    place(el,item)
    fragment.append(el)
  }
  ui.layer.replaceChildren(fragment)
}
function coordinates(x,y) {
  const rect = ui.paper.getBoundingClientRect()
  return {x:(x-rect.left) / scale, y:(y-rect.top) / scale}
}
function setMode(value, clear = true) {
  if (clear) { finishDraft(); selected = null }
  mode = value
  ui.viewport.dataset.mode = value
  keyboardHint()
  for (const m of ['text','hand']) pressed(ui[m],m === value)
  drawObjects()
  properties()
}
function keyboardHint() {
  const select = mode === 'select' && !meta()?.readOnly
  ui.viewport.setAttribute('aria-keyshortcuts', select ? 'Alt+ArrowUp Alt+ArrowDown' : mode === 'text' ? 'Enter' : '')
  ui.keyboardHint.textContent = select ? 'Alt+↑/↓ · ' + t('Select object') :
    mode === 'text' ? 'Enter · ' + t('Add text') : ''
}
function cycleObject(direction) {
  const objects = items()
  if (!objects.length) return
  const index = objects.findIndex(item => item.id === selected)
  const next = index < 0 ? (direction > 0 ? 0 : objects.length - 1) : (index + direction + objects.length) % objects.length
  const item = objects[next]
  selected = item.id
  lastClick = null
  ui.props.scrollTop = 0
  drawObjects()
  properties()
  ui.layer.querySelector('.selected')?.scrollIntoView({block:'nearest',inline:'nearest'})
  const description = item.type === 'text' ? item.text.slice(0,120) : t('Image')
  ui.objectAnnouncement.textContent = (next+1) + ' / ' + objects.length + ' · ' + description
}
function modeLabels() {
  const read = model.reading
  const label = t(read ? 'Edit PDF' : 'Read mode')
  const hint = t(read ? 'Switch to Edit PDF' : 'Switch to read mode')
  ui.select.lastElementChild.textContent = label
  ui.select.dataset.alternate = t(read ? 'Read mode' : 'Edit PDF')
  ui.select.title = read ? hint + ' (V)' : hint
  ui.select.setAttribute('aria-label',label)
  ui.hand.title = t('Drag to pan when zoomed. Hold Space to pan over text or images.') + ' (H)'
  ui.hand.setAttribute('aria-label',t('Pan') + ' (H)')
  const findLabel = t(read ? 'Find text' : 'Find editable text')
  ui.search.title = findLabel + ' (Ctrl+F)'
  ui.search.setAttribute('aria-label',ui.search.title)
  ui.query.placeholder = findLabel
  ui.query.setAttribute('aria-label',findLabel)
  ui.status.title = read ? t('Drag to pan. Use the mouse wheel to scroll or switch pages. Select Edit PDF to resume editing.') : ''
  ui.layer.title = read ? t('Select text to copy') : ''
}
function setReading(read) {
  if (read) model.previousPropsHidden = ui.props.hidden
  ui.props.hidden = read || model.previousPropsHidden
  pressed(ui.toggleProps,!ui.props.hidden)
  model.reading = read
  ui.editor.classList.toggle('reading',read)
  for (const button of [ui.addPdf,ui.organizeMenu,ui.exportMenu,ui.splitPdf]) button.hidden = read
  modeLabels()
  fitToolbar()
}
function toggleReading() {
  if (gesture || !meta()) return
  return run(async()=>{
    finishDraft()
    lastClick = null
    window.getSelection().removeAllRanges()
    setReading(!model.reading)
    setMode(model.reading ? 'read' : 'select')
    refreshStatus()
    notice(model.reading && meta().canEditLayout ? null : meta().readOnly)
    updateThumbs()
    if (!ui.find.hidden) searchText(false)
    await offerLayoutCopy()
  })
}
function updateFontStatus() {
  const item = selection()
  if (model.reading || item?.type !== 'text') return
  const report = fontReports.get(item)
  const failed = !!report?.error
  const last = model.past.at(-1)
  ui.undoText.hidden = !failed || last?.page !== page || last?.id !== item.id
  ui.fontIssue.hidden = !failed
  ui.fontIssue.textContent = failed ? translateError(report.error) : ''
  const source = report?.source || (item === meta().objects.find(o=>o.id === item.id) ? 'pdf' : '')
  const labels = {pdf:'PDF font',local:'Exact match on this PC',selected:'Selected font'}
  ui.fontStatus.dataset.state = failed ? 'failed' : draft ? 'draft' : source || 'pending'
  const status = t(failed ? 'Preview unchanged' : draft ? 'Font checked on Apply' :
    labels[source] || 'Checking font…')
  if (ui.fontStatus.textContent !== status) ui.fontStatus.textContent = status
}
function properties() {
  ui.chooseFont.hidden = model.reading || !noticeText || fontReports.get(selection())?.error !== noticeText
  if (model.reading) return
  const item = selection()
  if (!draft) {
    const text = item?.type === 'text' ? (item.rawText ?? item.text) : ''
    if (ui.panelText.value !== text) ui.panelText.value = text
  }
  ui.idle.hidden = !!item
  ui.selection.hidden = !item
  if (!meta()) return
  ui.editLayoutCopy.hidden = !meta().canEditLayout
  ui.restoreOriginalPage.hidden = !model.layoutOriginals.has(page)
  ui.layoutActions.hidden = ui.editLayoutCopy.hidden && ui.restoreOriginalPage.hidden
  if (!item) {
    const {width,height,readOnly} = meta()
    const objects = items()
    const nText = objects.filter(o => o.type === 'text').length
    ui.idleTitle.textContent = t(readOnly ? 'View only' : ({select:'Edit PDF',text:'Add text',hand:'Pan'})[mode])
    ui.hint.textContent = t(readOnly || (mode === 'text' ? 'Click on the page to start typing. Press Enter for a new line.' :
      mode === 'hand' ? 'Drag to pan around the page. Press V to return to editing.' :
      nText ? 'Click text to edit it here, or double-click to type on the page. Drag an item to move it.' :
      model.info.name === 'Untitled.pdf' ? 'Choose Add text, then click on the page to start typing. Use Add image to insert a PNG or JPEG.' :
      'No editable text found. For a scan, choose OCR in the toolbar.'))
    ui.dimensions.textContent = [width,height].map(v => Math.round(v * 25.4 / 72)).join(' × ') + ' mm'
    ui.nText.textContent = readOnly ? '—' : nText
    ui.nImage.textContent = readOnly ? '—' : objects.length - nText + meta().backgrounds.size
    ui.outlines.disabled = !!readOnly
    ui.unsignedCopy.hidden = !model.info.canRemoveSignature
    return
  }
  const text = item.type === 'text'
  ui.typeOptions.hidden = !text
  ui.imageOptions.hidden = ui.ratioLabel.hidden = text
  ui.w.disabled = text && !item.flowWidth
  ui.h.disabled = text
  ui.duplicate.disabled = !text && !item.assetId
  if (text) {
    const source = meta().objects.find(obj=>obj.id === item.id)
    ui.originalFace.hidden = !source
    ui.originalFace.textContent = t('Original') + ' · ' + (source?.originalFont || t('PDF font'))
    ui.originalFace.label = t('Original')
    ui.font.value = source && item.useOriginal ? '@original' : item.font
    ui.font.title = ui.font.selectedOptions[0]?.textContent || ''
    ui.fontNote.textContent = !source ? '' : item.useOriginal ? source.originalFont : ui.originalFace.textContent
    updateFontStatus()
    ui.size.value = pt(item.size)
    ui.lineHeight.value = pt(item.lineHeight)
    pressed(ui.bold, item.bold)
    pressed(ui.italic, item.italic)
    ui.italic.disabled = item.font === 'BIZ UDGothic'
    ui.color.value = item.color
    ui.hex.textContent = item.color
    ui.editText.hidden = !!draft
    ui.editParagraph.hidden = !!draft || !!item.flowWidth || !paragraphFor(items(),item)
    ui.draftActions.hidden = !draft
    ui.panelTextLabel.textContent = t(item.flowWidth ? 'Paragraph text' : 'Text content')
  }
  showBox(item)
}
function showBox(item) {
  for (const key of ['x','y','w','h']) ui[key].value = pt(item[key])
  ui.overflow.hidden = item.x >= 0 && item.y >= 0 && item.x+item.w <= meta().width+.1 && item.y+item.h <= meta().height+.1
}
function previewFont(item) {
  const family = item.useOriginal && item.originalFamily
  return (family ? '"' + CSS.escape(family) + '", ' : '') + '"' + item.font + '"'
}
function measure(item) {
  canvas.font = (item.italic ? 'italic ' : '') + (item.bold ? 'bold ' : '') + '100px ' + previewFont(item)
  canvas.fontKerning = 'none'
  const advance = text => canvas.measureText(text).width * item.size / 100
  if (item.flowWidth) item.text = wrapText(item.rawText, item.flowWidth, advance)
  const lines = item.text.split('\n')
  item.w = item.flowWidth || lines.reduce((w,line) => Math.max(w,advance(line)),3)
  item.h = item.size * 1.14 + (lines.length-1) * item.lineHeight
  item.baseline = .92 * item.size
  return item
}
function styleDraft() {
  const el = ui.inline
  const {x,y,size,w,h,bold,italic,color,lineHeight,baseline} = draft
  const s = scale * size
  el.style.font = (italic ? 'italic ' : '') + (bold ? 'bold ' : '') + s + 'px ' + previewFont(draft)
  el.style.lineHeight = lineHeight * scale + 'px'
  canvas.font = el.style.font
  const metrics = canvas.measureText('Ag')
  const offset = (lineHeight * scale + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2
  el.style.color = color
  el.style.left = x * scale + 'px'
  el.style.top = ((y+baseline)*scale - offset) + 'px'
  el.style.width = Math.max(20,Math.min((meta().width - x) * scale, w * scale + (draft.flowWidth ? 1 : 12))) + 'px'
  el.style.height = Math.max(h * scale + 6, lineHeight * scale * draft.text.split('\n').length + 3) + 'px'
  if (draft.flowWidth) el.style.height = Math.max(el.scrollHeight, h * scale + 6) + 'px'
  showBox(draft)
}
function beginDraft(item, paragraph = null, editor = ui.inline) {
  if (model.reading || !item || item.type !== 'text' || draft) return
  mode = ui.viewport.dataset.mode = 'select'
  keyboardHint()
  pressed(ui.text,false)
  selected = item.id
  draft = {...item}
  hiddenLines = paragraph ? paragraph.lines.map(line => line.id) : [item.id]
  if (paragraph) {
    draft.lineHeight = paragraph.lineHeight
    draft.rawText = paragraph.text
    draft.flowWidth = paragraph.width + item.size * .12
    measure(draft)
  }
  draftStart = JSON.stringify(draft)
  if (editor === ui.inline) {
    ui.inline.value = draft.rawText ?? draft.text
    ui.panelText.value = ui.inline.value
  }
  ui.inline.wrap = draft.flowWidth ? 'soft' : 'off'
  ui.inline.classList.toggle('flow',!!draft.flowWidth)
  ui.inline.hidden = false
  ui.inline.style.opacity = item.id.startsWith('new-') && !item.text ? '1' : '0'
  drawObjects()
  properties()
  styleDraft()
  if (editor === ui.inline) {
    ui.inline.focus({preventScroll:true})
    ui.inline.select()
  }
  paint()
  refreshStatus()
}
// Both editors share one draft. Never rewrite the active field during input:
// the browser owns its caret, IME composition and typing undo history.
function editDraft(event) {
  const editor = event.currentTarget
  if (!draft) beginDraft(selection(), null, editor)
  if (!draft) return
  const other = editor === ui.inline ? ui.panelText : ui.inline
  if (other.value !== editor.value) other.value = editor.value
  if (draft.flowWidth) draft.rawText = editor.value
  else draft.text = editor.value
  measure(draft)
  styleDraft()
  refreshStatus()
}
for (const editor of [ui.inline,ui.panelText]) editor.oninput = editDraft
function finishDraft(cancel = false) {
  if (!draft) return
  const item = draft
  const removed = hiddenLines.slice(1)
  hiddenLines = []
  draft = null
  if ([ui.panelText,ui.inline].includes(document.activeElement) || ui.draftActions.contains(document.activeElement)) {
    ui.viewport.focus({preventScroll:true})
  }
  ui.inline.hidden = true
  // Never leave the text-free typing background visible after Apply or Esc.
  if (completePreview) ui.raster.src = completePreview
  const before = selection()
  if (cancel || draftStart === JSON.stringify(item) || (!item.text.trim() && !before)) {
    if (!before) selected = null
    redraw()
  } else {
    commit(item.text.trim() ? item : {id:item.id,deleted:true}, removed)
  }
}
function redraw() {
  refreshStatus()
  drawObjects()
  properties()
  paint()
}
function commit(item, removed = []) {
  if (!item || !model) return
  const didChange = model.update(page,item,removed)
  selected = item.deleted ? null : item.id
  redraw()
  if (didChange) {
    updateThumbs()
    if (!ui.find.hidden) searchText(false)
  }
}
function modify(key,value) {
  const item = {...selection()}
  if (!item.id) return
  if (key === 'font') {
    if (value === 'BIZ UDGothic') item.italic = false
    item.useOriginal = value === '@original'
    if (item.useOriginal) {
      const source = meta().objects.find(obj=>obj.id === item.id)
      if (!source) return
      value = source.font
      item.bold = source.bold
      item.italic = source.italic
    }
  }
  if (key === 'bold' || key === 'italic') {
    const source = meta().objects.find(obj=>obj.id === item.id)
    const next = {...item,[key]:value}
    item.useOriginal = !!source && source.font === item.font && next.bold === source.bold && next.italic === source.italic
  }
  if (key === 'size') item.lineHeight *= value / item.size
  if (item.type === 'text' && item.flowWidth && key === 'w') item.flowWidth = Math.max(10,value)
  if (item.type === 'image' && ['w','h'].includes(key) && ui.ratio.checked) {
    const other = key === 'w' ? 'h' : 'w'
    item[other] *= value / item[key]
  }
  item[key] = value
  if (item.type === 'text' && !['x','y'].includes(key)) measure(item)
  if (draft) {
    draft = item
    properties()
    styleDraft()
    refreshStatus()
  } else commit(item)
}
function remove() {
  const id = selection()?.id
  if (!id) return
  const removed = hiddenLines.slice(1)
  if (draft) finishDraft(true)
  commit({id,deleted:true},removed)
}
function duplicate() {
  finishDraft()
  const item = selection()
  if (!item || (item.type === 'image' && !item.assetId)) return
  commit({...item,useOriginal:false,id:'new-'+crypto.randomUUID(),x:item.x+14,y:item.y+14})
}
function travel(back) {
  if (draft) finishDraft()
  const entry = model.travel(back)
  if (!entry) return
  clearTimeout(toastTimer)
  ui.toast.hidden = true
  if (entry.order) return run(()=>showOrder(entry))
  if (!ui.find.hidden) searchText(false)
  if (entry.page !== page) return navigate(entry.page,entry.id)
  selected = entry.id
  redraw()
  updateThumbs()
}

async function showOrder(state) {
  panel.select(state.page, state.ids)
  // Search and navigation always follow the displayed order.
  if (!ui.find.hidden) searchText(false)
  refreshStatus()
  await navigate(state.page,null,false,true)
  updateThumbs(true)
  tools.organizer.refresh()
}

function addText(x,y) {
  const size = 16
  beginDraft(measure({
    id:'new-'+crypto.randomUUID(),type:'text',x:clamp(x,0,meta().width-20),y:clamp(y-size*.5,0,meta().height-size),
    text:'',font:'Arial',size,bold:false,italic:false,color:'#172230',lineHeight:size*1.2
  }))
}
function addImage(replace = false) {
  if (!meta() || meta().readOnly) return
  return run(async () => {
    finishDraft()
    const image = await api.addImage()
    if (!image) return
    setMode('select',false)
    if (replace) return commit({...selection(),assetId:image.assetId})
    const {width,height} = meta()
    const factor = Math.min(width * .55/image.width,height * .55/image.height,.75)
    const w = image.width * factor, h = image.height * factor
    const view = ui.viewport.getBoundingClientRect()
    const center = coordinates(view.left + view.width/2,view.top + view.height/2)
    commit({id:'new-'+crypto.randomUUID(),type:'image',assetId:image.assetId,w,h,
      x:clamp(center.x-w/2,0,width-w),y:clamp(center.y-h/2,0,height-h)})
  })
}

let lastClick
function startGesture(e,item,el) {
  if (e.button !== 0 || busy || mode !== 'select') return
  e.stopPropagation()
  e.preventDefault()
  const time = performance.now()
  if (draft) finishDraft()
  ui.viewport.focus({preventScroll:true})
  if (item.type === 'text' && selected === item.id && lastClick?.id === item.id && time - lastClick.time < 440) {
    lastClick = null
    beginDraft(item)
    return
  }
  lastClick = {id:item.id,time}
  if (item.id !== selected) ui.props.scrollTop = 0
  selected = item.id
  gesture = {item, x:e.clientX, y:e.clientY, resize:e.target.classList.contains('handle'), pointer:e.pointerId}
  ui.viewport.setPointerCapture(e.pointerId)
  drawObjects()
  properties()
  gesture.element = ui.layer.querySelector('.selected')
}
function dragPreview(element, item) {
  const img = ui.raster
  if (!element || !img.naturalWidth) return
  const preview = document.createElement('canvas')
  const sx = img.naturalWidth / meta().width, sy = img.naturalHeight / meta().height
  const factor = Math.min(1, 1600 / Math.max(item.w*sx, item.h*sy))
  preview.width = Math.max(1,item.w*sx*factor)
  preview.height = Math.max(1,item.h*sy*factor)
  preview.getContext('2d').drawImage(img,item.x*sx,item.y*sy,item.w*sx,item.h*sy,0,0,preview.width,preview.height)
  element.prepend(preview)
}
function releaseSpace() {
  ui.viewport.classList.remove('spacePan')
}
window.addEventListener('keyup',e=>{ if (e.code === 'Space') releaseSpace() })
window.addEventListener('blur',()=>{
  releaseSpace()
  if (gesture?.pan && ui.viewport.hasPointerCapture(gesture.pointer)) ui.viewport.releasePointerCapture(gesture.pointer)
})
function clearSelection() {
  finishDraft()
  selected = null
  drawObjects()
  properties()
}
ui.viewport.onpointerdown = e => {
  if (busy || gesture || e.target === ui.inline || !meta() || e.button === 2) return
  const forced = e.button === 1 || ui.viewport.classList.contains('spacePan')
  if (mode === 'read' && !forced && e.target.closest('.readText')) return
  // Editable objects handle their own pointer events. A drag beginning on
  // the remaining page surface moves only the viewport, never PDF content.
  const canPan = ui.viewport.classList.contains('canPan')
  if (forced || mode === 'hand' || mode === 'read' || (canPan && mode === 'select')) {
    if (mode === 'read') window.getSelection().removeAllRanges()
    e.preventDefault()
    if (!canPan) return
    if (forced) ui.viewport.focus({preventScroll:true})
    gesture = {pan:true,x:e.clientX,y:e.clientY,scrollX:ui.viewport.scrollLeft,scrollY:ui.viewport.scrollTop,
      pointer:e.pointerId,clearOnClick:!forced && mode === 'select'}
    ui.viewport.setPointerCapture(e.pointerId)
    ui.viewport.classList.add('moving')
    return
  }
  clearSelection()
  if (mode === 'text' && ui.paper.contains(e.target)) {
    e.preventDefault()
    const {x,y} = coordinates(e.clientX,e.clientY)
    addText(x,y)
  }
}
ui.viewport.onpointermove = e => {
  const g = gesture
  if (!g || g.pointer !== e.pointerId) return
  const dx = e.clientX - g.x, dy = e.clientY - g.y
  if (g.pan) {
    if (!g.moved && Math.hypot(dx,dy) < 3) return
    g.moved = true
    return ui.viewport.scrollTo(zoom === 'width' ? 0 : g.scrollX-dx,g.scrollY-dy)
  }
  if (!g.preview && Math.hypot(dx,dy) < 3) return
  if (!g.preview) dragPreview(g.element,g.item)
  lastClick = null
  const item = {...g.item}
  if (g.resize) {
    item.w = Math.max(5,item.w+dx/scale)
    item.h = ui.ratio.checked ? item.w * g.item.h / g.item.w : Math.max(5,item.h+dy/scale)
  } else {
    item.x = clamp(item.x+dx/scale,0,meta().width - Math.min(item.w,meta().width))
    item.y = clamp(item.y+dy/scale,0,meta().height - Math.min(item.h,meta().height))
  }
  place(g.element,item)
  g.element.style.background = '#36c09b33'
  showBox(item)
  g.preview = item
}
ui.viewport.onpointerup = e => {
  if (!gesture || gesture.pointer !== e.pointerId) return
  const {preview:item,clearOnClick,moved} = gesture
  gesture = null
  ui.viewport.classList.remove('moving')
  if (clearOnClick && !moved) clearSelection()
  else if (item) commit(item)
}
ui.viewport.onlostpointercapture = () => {
  if (!gesture) return
  gesture = null
  ui.viewport.classList.remove('moving')
  drawObjects()
  properties()
}
let lastTurn = 0
ui.viewport.addEventListener('wheel', e => {
  if (!meta() || busy || gesture) return
  if (e.ctrlKey) {
    e.preventDefault()
    zoomTo(scale * (e.deltaY > 0 ? .88 : 1/.88),e.clientX,e.clientY)
    return
  }
  if (draft || e.shiftKey || Math.abs(e.deltaY) < 8) return
  const view = ui.viewport
  const up = e.deltaY < 0
  const atEdge = up ? view.scrollTop <= 1 : view.scrollTop + view.clientHeight >= view.scrollHeight - 1
  if (!atEdge || performance.now() - lastTurn < 350) return
  lastTurn = performance.now()
  navigate(model.order[position() + (up ? -1 : 1)],null,up)
}, {passive:false})

function closeSearch() {
  searching++
  found = []
  match = -1
  ui.find.hidden = true
  ui.query.value = ''
  ui.matches.textContent = ''
  if (model) drawObjects()
}
function goToMatch(delta) {
  if (!found.length) return
  match = (match + delta + found.length) % found.length
  const entry = found[match]
  ui.matches.textContent = (match+1) + ' / ' + found.length
  navigate(entry.page,entry.id)
}
async function searchText(jump = true) {
  const token = ++searching
  const startNavigation = navigation
  const query = ui.query.value.trim().toLocaleLowerCase()
  match = -1
  found = []
  ui.matches.textContent = ''
  drawObjects()
  if (!query) return
  const results = []
  try {
    for (const i of model.order) {
      if (token !== searching) return
      ui.matches.textContent = '…'
      await inspect(i)
      if (token !== searching) return
      for (const obj of model.objects(i)) {
        if (obj.type === 'text' && obj.text.toLocaleLowerCase().includes(query))
          results.push({page:i,id:obj.id})
      }
    }
    found = results
    ui.matches.textContent = found.length ? String(found.length) : '0'
    if (jump && found.length && startNavigation === navigation && !busy) goToMatch(1)
    else drawObjects()
  } catch (e) { if (token === searching) fail(e) }
}
ui.query.oninput = () => searchText()
ui.query.onkeydown = e => {
  if (e.key === 'Enter') goToMatch(e.shiftKey ? -1 : 1)
}
function find() {
  finishDraft()
  ui.find.hidden = false
  ui.query.focus()
  ui.query.select()
}
function toggle(el,button) {
  el.hidden = !el.hidden
  pressed(button,!el.hidden)
  if (el === ui.pages) updateThumbs(true)
}
const actions = {
  organizePages:()=>tools.command('organize',panel.orderedIds()),
  ocrButton:()=>tools.command('ocr',panel.orderedIds()),
  openHome:()=>load('open'),blankHome:()=>load('blank'),sample:()=>load('sample'),
  unsignedCopy:()=>load('unsignedCopy'),
  editLayoutCopy:()=>offerLayoutCopy(true),restoreOriginalPage,
  homeBtn:home,open:()=>load('open'),save:()=>run(()=>save()),saveAs:()=>run(()=>save(true)),
  undo:()=>travel(true), redo:()=>travel(false),select:toggleReading,
  undoText:()=>{ui.viewport.focus({preventScroll:true});travel(true)},
  text:()=>{setMode('text');ui.viewport.focus({preventScroll:true})},
  hand:()=>setMode(model.reading && mode === 'hand' ? 'read' : 'hand'),image:()=>addImage(),replace:()=>addImage(true),
  chooseFont:()=>{
    if (ui.props.hidden) toggle(ui.props,ui.toggleProps)
    ui.font.focus()
    ui.font.scrollIntoView({block:'center'})
  },
  toggleProps:()=>toggle(ui.props,ui.toggleProps),togglePages:()=>toggle(ui.pages,ui.togglePages),
  editText:()=>beginDraft(selection()),apply:()=>finishDraft(),cancelDraft:()=>finishDraft(true),remove,duplicate,
  editParagraph:()=>{
    const paragraph = paragraphFor(items(),selection())
    if (paragraph) beginDraft(paragraph.lines[0],paragraph)
  },
  bold:()=>modify('bold',!selection()?.bold),italic:()=>modify('italic',!selection()?.italic),
  previous:()=>navigate(model.order[position()-1]),next:()=>navigate(model.order[position()+1]),
  plus:()=>zoomTo(scale * 1.2),minus:()=>zoomTo(scale / 1.2),actual:()=>zoomTo(4/3),
  fit:()=>zoomTo('fit'),width:()=>zoomTo('width'),
  search:find,closeFind:closeSearch,nextMatch:()=>goToMatch(1),prevMatch:()=>goToMatch(-1),
  hideNotice:()=>notice()
}
for (const [name,action] of Object.entries(actions)) ui[name].onclick = action
ui.outlines.onchange = drawObjects
ui.page.onchange = () => {
  const i = clamp(Math.round(+ui.page.value),1,model.order.length)
  ui.page.value = i
  navigate(model.order[i-1])
}
for (const key of ['x','y','w','h','font','size','lineHeight','color']) {
  const input = ui[key]
  input.onchange = () => {
    if (input.type !== 'number') return modify(key,input.value)
    if (!Number.isFinite(input.valueAsNumber)) return properties()
    const value = clamp(input.valueAsNumber, Number(input.min || -100000),Number(input.max || 100000))
    modify(key,value)
  }
}
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]') || e.isComposing || e.defaultPrevented) return
  if (busy) { e.preventDefault(); return }
  if (tools.organizer.isOpen()) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (!ui.save.disabled) run(()=>save(e.shiftKey))
    }
    return
  }
  if (panel.keydown(e)) return
  const key = e.key.toLowerCase()
  const ctrl = e.ctrlKey || e.metaKey
  function use(name) {
    e.preventDefault()
    if (typeof name === 'function') name()
    else if (!ui[name].disabled) actions[name]()
  }
  if (ctrl && key === 'o') return use('openHome')
  if (ctrl && key === 'n') return use('blankHome')
  if (!model) return
  if (e.code === 'Space' && !editable(e.target) && !ctrl && !e.altKey && ui.viewport.classList.contains('canPan')) {
    if (!e.target.closest('button')) e.preventDefault()
    ui.viewport.classList.add('spacePan')
    return
  }
  if (model.reading) {
    if (key === 'escape' && !ui.find.hidden) return use('closeFind')
    if (ctrl) {
      const shortcut = {w:'homeBtn',f:'search','0':'fit','1':'actual','=':'plus','+':'plus','-':'minus'}[key]
      if (shortcut) return use(shortcut)
      return
    }
    if (editable(e.target) || e.altKey) return
    if (key === 'escape' && mode === 'hand') return use('hand')
    const shortcut = {v:'select',h:'hand',pageup:'previous',pagedown:'next',arrowleft:'previous',arrowright:'next'}[key]
    if (shortcut) return use(shortcut)
    return
  }
  if (ctrl) {
    const shortcut = {s:e.shiftKey?'saveAs':'save',w:'homeBtn',f:'search','0':'fit','1':'actual','=':'plus','+':'plus','-':'minus'}[key]
    if (shortcut) return use(shortcut)
    if (key === 'i' && e.shiftKey) return use('image')
    if (selection()?.type === 'text' && ['b','i'].includes(key)) return use(key === 'b'?'bold':'italic')
    if (key === 'enter' && draft) return use('apply')
  }
  if (key === 'escape') {
    if (draft) return use(()=>finishDraft(true))
    if (!ui.find.hidden) return use('closeFind')
    return use(()=>setMode('select'))
  }
  if (editable(e.target)) {
    if (e.target.type === 'number' && key === 'enter') e.target.blur()
    return
  }
  if (ctrl) {
    if (key === 'z') return use(e.shiftKey?'redo':'undo')
    if (key === 'y') return use('redo')
    if (key === 'd') return use('duplicate')
    return
  }
  if (draft || gesture) return
  if (e.target === ui.viewport && !meta()?.readOnly) {
    if (mode === 'select' && e.altKey && ['arrowup','arrowdown'].includes(key)) {
      return use(()=>cycleObject(key === 'arrowdown' ? 1 : -1))
    }
    if (mode === 'text' && key === 'enter' && !e.altKey) {
      const view = ui.viewport.getBoundingClientRect()
      const {x,y} = coordinates(view.left + view.width / 2,view.top + view.height / 2)
      return use(()=>addText(x,y))
    }
  }
  if (e.altKey) return
  if (key === 'delete' && selection()) return use('remove')
  if (key === 'enter' && selection()?.type === 'text' && !e.target.matches('button')) return use('editText')
  if (selection() && key.startsWith('arrow')) {
    const prop = ['arrowleft','arrowright'].includes(key) ? 'x' : 'y'
    const delta = ['arrowleft','arrowup'].includes(key) ? -1 : 1
    return use(()=>modify(prop,selection()[prop]+delta * (e.shiftKey?10:1)))
  }
  if (key === 'v') return use(()=>setMode('select'))
  const shortcut = {t:'text',h:'hand',pageup:'previous',pagedown:'next'}[key]
  if (shortcut) use(shortcut)
})
window.addEventListener('dragover',e => {
  e.preventDefault()
  if (!pageContext.blocked() && !tools.organizer.isOpen() && e.dataTransfer.types.includes('Files')) ui.drop.hidden = false
})
window.addEventListener('dragleave',e => { if (!e.relatedTarget) ui.drop.hidden = true })
window.addEventListener('drop',e => {
  e.preventDefault()
  ui.drop.hidden = true
  if (!pageContext.blocked() && !tools.organizer.isOpen() && e.dataTransfer.files.length) load('dropped',e.dataTransfer.files[0])
})
await run(()=>setupLanguages(ui,api,()=>{
  themeLabel()
  ui.toast.hidden = true
  if (!model) return
  modeLabels()
  keyboardHint()
  refreshStatus()
  properties()
  drawObjects()
  updateThumbs()
  tools.organizer.relabel()
  if (noticeText) notice(noticeText,ui.notice.classList.contains('error'))
}))
load('startup')
