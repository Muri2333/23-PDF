import { t } from './i18n.mjs'

const icon = name => '<svg aria-hidden="true"><use href="icons.svg#' + name + '"></use></svg>'
const clamp = (n,min,max) => Math.max(min, Math.min(n,max))

// The organizer is another view of the editor's page order. A selection remains
// local until the user runs a command or returns to a page in the editor.
export function createOrganizer({api,getModel,current,selection,command,reorder,openPage,blocked,fail}) {
  const root = document.createElement('section')
  root.id = 'organizer'
  root.hidden = true
  root.setAttribute('aria-label','Organize Pages')
  root.innerHTML = `
    <div class="orgTop">
      <button id="orgBack" title="Back to editor (Esc)">${icon('ArrowLeft')}Back to editor</button>
      <span class="sep"></span>
      <h2>${icon('LayoutGrid')}Organize Pages</h2>
      <span id="orgTotal"></span>
      <div class="orgHistory">
        <button data-command="undo" title="Undo (Ctrl+Z)" aria-label="Undo">${icon('Undo2')}</button>
        <button data-command="redo" title="Redo (Ctrl+Y)" aria-label="Redo">${icon('Redo2')}</button>
      </div>
      <span class="sep"></span>
      <button class="primary" id="orgInsert" aria-haspopup="menu" aria-controls="orgInsertMenu" aria-expanded="false">
        ${icon('ListPlus')}Insert${icon('ChevronDown')}
      </button>
    </div>
    <div class="orgActions" role="group" aria-label="Page actions">
      <button id="orgAll" aria-pressed="false" title="Select all pages (Ctrl+A)">${icon('CheckCheck')}Select all</button>
      <span id="orgCount" role="status"></span>
      <span class="sep"></span>
      <button data-command="rotate270" title="Rotate left 90°" aria-label="Rotate left 90°">${icon('RotateCcw')}</button>
      <button data-command="rotate90" title="Rotate right 90°" aria-label="Rotate right 90°">${icon('RotateCw')}</button>
      <button data-command="duplicate" title="Duplicate selected pages (Ctrl+D)">${icon('CopyPlus')}Duplicate</button>
      <button data-command="crop">${icon('Crop')}Crop</button>
      <span class="sep"></span>
      <button data-command="export" title="Extract selected pages into a new PDF file">${icon('FileOutput')}Extract</button>
      <button data-command="split" title="Split the PDF into multiple files">${icon('Scissors')}Split</button>
      <button data-command="ocr" title="Recognize text on selected pages">${icon('ScanText')}OCR</button>
      <span class="sep"></span>
      <button data-command="remove" title="Remove selected pages (Delete)">${icon('Trash2')}Remove</button>
    </div>
    <div id="orgPages" role="listbox" tabindex="0" aria-label="PDF pages" aria-multiselectable="true" aria-describedby="orgHint">
      <div id="orgGrid" role="presentation"></div>
    </div>
    <div class="orgBottom">
      <span id="orgHint"></span>
      <label for="orgSize">Thumbnail size</label>
      <button id="orgSmaller" title="Smaller thumbnails" aria-label="Smaller thumbnails">${icon('Minus')}</button>
      <input id="orgSize" type="range" min="0" max="4" value="2">
      <button id="orgLarger" title="Larger thumbnails" aria-label="Larger thumbnails">${icon('Plus')}</button>
    </div>
    <div id="orgInsertMenu" class="popup" role="menu" aria-label="Insert pages" hidden>
      <button data-command="blankBefore" role="menuitem">${icon('FilePlus2')}Blank page before</button>
      <button data-command="blankAfter" role="menuitem">${icon('FilePlus2')}Blank page after</button>
      <hr>
      <button data-command="insertBefore" role="menuitem">${icon('Files')}PDF before</button>
      <button data-command="insertAfter" role="menuitem">${icon('Files')}PDF after</button>
    </div>
    <div id="orgPageMenu" class="popup" role="menu" aria-label="Page actions" hidden>
      <button data-command="edit" role="menuitem">${icon('ArrowLeft')}Open in editor</button>
      <hr>
      <button data-command="rotate270" role="menuitem">${icon('RotateCcw')}Rotate left 90°</button>
      <button data-command="rotate90" role="menuitem">${icon('RotateCw')}Rotate right 90°</button>
      <button data-command="rotate180" role="menuitem">${icon('RotateCw')}Rotate 180°</button>
      <hr>
      <button data-command="duplicate" role="menuitem">${icon('CopyPlus')}Duplicate</button>
      <button data-command="crop" role="menuitem">${icon('Crop')}Crop</button>
      <button data-command="export" role="menuitem">${icon('FileOutput')}Extract pages</button>
      <button data-command="ocr" role="menuitem">${icon('ScanText')}Recognize text</button>
      <hr>
      <button data-command="remove" role="menuitem">${icon('Trash2')}Remove</button>
    </div>
    <div id="orgLine" hidden></div>
    <div id="orgDrag" hidden></div>`
  document.body.append(root)
  const ui = Object.fromEntries([...root.querySelectorAll('[id]')].map(el=>[el.id,el]))
  const list = ui.orgPages, grid = ui.orgGrid
  const buttons = [...root.querySelectorAll('button[data-command]')]
  const cards = new Map()
  let selected, active, anchor, layout, menu, drag, frame
  let rendering = 0, pending = false
  const isOpen = () => !root.hidden
  const locked = () => pending || blocked() || !isOpen()
  const ordered = () => getModel().order.filter(id=>selected.has(id))

  function disabled(name) {
    const {order,info,past,future} = getModel()
    if (name === 'edit') return false
    if (info.readOnly) return true
    if (name === 'undo') return !past.length
    if (name === 'redo') return !future.length
    if (name === 'remove') return selected.size >= order.length
    if (name === 'split') return order.length < 2
    return false
  }

  function controls() {
    const {order,info} = getModel()
    ui.orgTotal.textContent = t(order.length === 1 ? '1 page' : '{n} pages',{n:order.length})
    ui.orgCount.textContent = t('{n} selected',{n:selected.size})
    ui.orgAll.setAttribute('aria-pressed',String(selected.size === order.length))
    ui.orgInsert.disabled = !!info.readOnly
    ui.orgHint.textContent = t(info.readOnly || 'Drag to reorder · Ctrl or Shift to select · Double-click to edit')
    root.classList.toggle('readOnly',!!info.readOnly)
    for (const button of buttons) button.disabled = disabled(button.dataset.command)
  }

  function choose(id, {ctrlKey,metaKey,shiftKey} = {}) {
    const {order} = getModel()
    const add = ctrlKey || metaKey
    if (shiftKey) {
      const first = order.indexOf(anchor), last = order.indexOf(id)
      if (!add) selected.clear()
      for (let i = Math.min(first,last); i <= Math.max(first,last); i++) selected.add(order[i])
    } else {
      if (!add) selected.clear()
      if (selected.has(id) && selected.size > 1) {
        selected.delete(id)
        id = selected.has(active) ? active : selected.values().next().value
      } else selected.add(id)
      anchor = id
    }
    active = id
    controls()
    draw()
  }

  function selectAll(toggle) {
    if (locked()) return
    const {order} = getModel()
    if (toggle && selected.size === order.length) choose(active)
    else {
      selected = new Set(order)
      controls()
      draw()
    }
    list.focus({preventScroll:true})
  }

  // Limit outstanding requests so a fast scroll never queues the entire PDF
  // ahead of an edit in the same window's worker.
  async function render(card) {
    const job = card.job
    const {page,edits} = job
    job.waiting = false
    rendering++
    try {
      const src = await api.render({page,edits,scale:1,thumbnail:true})
      if (card.job === job && card.isConnected) card.querySelector('img').src = src
    } catch {
      if (card.job === job) card.querySelector('img').alt = 'Preview unavailable'
    } finally {
      rendering--
      pump()
    }
  }
  function pump() {
    if (!isOpen()) return
    for (const card of cards.values()) {
      if (rendering >= 3) break
      if (card.job.waiting) render(card)
    }
  }

  function makeCard(id) {
    const card = document.createElement('div')
    card.className = 'orgPage'
    card.setAttribute('role','option')
    card.setAttribute('aria-haspopup','menu')
    card.id = 'orgPage-' + id
    card.innerHTML = '<div class="orgPreview"><img alt="" draggable="false"></div><span class="orgNumber"></span><b>' + icon('Check') + '</b>'
    cards.set(id,card)
    return card
  }

  function draw(scrolling = false) {
    if (!isOpen()) return
    const model = getModel(), {order} = model
    const {columns,width,height} = layout
    const first = Math.max(0,Math.floor(list.scrollTop / height) - 1) * columns
    if (scrolling && first === layout.first) return
    layout.first = first
    const end = Math.min(order.length,first + (Math.ceil(list.clientHeight / height) + 3) * columns)
    const visible = new Set(order.slice(first,end))
    for (const [id,card] of cards) {
      if (visible.has(id)) continue
      card.remove()
      cards.delete(id)
    }
    if (visible.has(active)) list.setAttribute('aria-activedescendant','orgPage-' + active)
    else list.removeAttribute('aria-activedescendant')
    for (let i = first; i < end; i++) {
      const id = order[i]
      const card = cards.get(id) || makeCard(id)
      if (grid.children[i-first] !== card) grid.insertBefore(card,grid.children[i-first] || null)
      card.dataset.index = i
      card.style.left = i % columns * width + 'px'
      card.style.top = Math.floor(i / columns) * height + 'px'
      card.setAttribute('aria-label',t('Page {n}',{n:i+1}))
      card.setAttribute('aria-posinset',i+1)
      card.setAttribute('aria-setsize',order.length)
      card.setAttribute('aria-selected',String(selected.has(id)))
      card.classList.toggle('selected',selected.has(id))
      card.classList.toggle('active',id === active)
      card.querySelector('.orgNumber').textContent = i + 1
      const edits = model.edits(id)
      const key = JSON.stringify(edits)
      if (card.job?.key !== key) {
        card.job = {page:id,edits,key,waiting:true}
        card.querySelector('img').removeAttribute('src')
      }
    }
    pump()
  }

  function reveal() {
    const index = getModel().order.indexOf(active)
    const y = Math.floor(index/layout.columns)*layout.height
    if (y < list.scrollTop) list.scrollTop = y
    else if (y+layout.height+32 > list.scrollTop+list.clientHeight)
      list.scrollTop = y+layout.height+32-list.clientHeight
  }
  function resize() {
    if (!isOpen()) return
    const {order} = getModel()
    const width = [138,174,214,258,306][+ui.orgSize.value]
    const height = Math.round(width * 1.27)
    const columns = clamp(Math.floor((list.clientWidth-32)/width),1,order.length)
    layout = {width,height,columns}
    grid.style.width = columns * width + 'px'
    grid.style.height = Math.ceil(order.length/columns) * height + 'px'
    grid.style.setProperty('--org-width',width+'px')
    grid.style.setProperty('--org-height',height+'px')
    ui.orgSmaller.disabled = ui.orgSize.value === ui.orgSize.min
    ui.orgLarger.disabled = ui.orgSize.value === ui.orgSize.max
    reveal()
    draw()
  }
  list.onscroll = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(()=>draw(true))
  }
  new ResizeObserver(resize).observe(list)
  ui.orgSize.oninput = resize
  ui.orgSmaller.onclick = () => { ui.orgSize.stepDown(); resize() }
  ui.orgLarger.onclick = () => { ui.orgSize.stepUp(); resize() }

  function refresh() {
    if (!isOpen()) return
    const {order} = getModel()
    active = anchor = current()
    const ids = new Set(selection())
    selected = new Set(order.filter(id=>ids.has(id)))
    if (!selected.size) selected.add(active)
    if (!selected.has(active)) active = anchor = selected.values().next().value
    controls()
    resize()
  }

  function open() {
    if (!getModel()) return
    document.getElementById('editor').inert = true
    root.hidden = false
    refresh()
    list.focus({preventScroll:true})
  }
  function close() {
    if (!isOpen()) return
    endDrag()
    dismiss()
    root.hidden = true
    document.getElementById('editor').inert = false
    cards.clear()
    grid.replaceChildren()
    list.scrollTop = 0
  }
  async function act(name, gap) {
    if (locked() || disabled(name)) return
    dismiss()
    if (name === 'edit') {
      close()
      return openPage(active)
    }
    pending = true
    root.setAttribute('aria-busy','true')
    try {
      if (name === 'reorder') await reorder(ordered(),gap)
      else await command(name,ordered())
    } catch (e) { fail(e) }
    finally {
      pending = false
      root.removeAttribute('aria-busy')
      if (isOpen()) {
        controls()
        list.focus({preventScroll:true})
      }
    }
  }

  function dismiss() {
    if (!menu) return
    menu.hidden = true
    ui.orgInsert.setAttribute('aria-expanded','false')
    menu = null
  }
  function popup(el,x,y) {
    dismiss()
    menu = el
    menu.hidden = false
    menu.style.left = clamp(x,6,innerWidth-menu.offsetWidth-6)+'px'
    menu.style.top = clamp(y,52,innerHeight-menu.offsetHeight-6)+'px'
    if (menu === ui.orgInsertMenu) ui.orgInsert.setAttribute('aria-expanded','true')
    menu.querySelector('button:enabled').focus({preventScroll:true})
  }
  function pageMenu(id,x,y) {
    if (locked()) return
    if (!selected.has(id)) choose(id)
    else if (active !== id) {
      active = id
      draw()
    }
    popup(ui.orgPageMenu,x,y)
  }
  for (const button of buttons) button.onclick = () => act(button.dataset.command)
  ui.orgBack.onclick = () => act('edit')
  ui.orgAll.onclick = () => selectAll(true)
  ui.orgInsert.onclick = () => {
    if (locked()) return
    if (menu === ui.orgInsertMenu) return dismiss()
    const rect = ui.orgInsert.getBoundingClientRect()
    popup(ui.orgInsertMenu,rect.right-202,rect.bottom+4)
  }
  root.addEventListener('pointerdown',e=>{
    if (menu && !menu.contains(e.target) && !ui.orgInsert.contains(e.target)) dismiss()
  },true)
  window.addEventListener('resize',dismiss)
  const target = e => e.target.closest('.orgPage')?.job.page
  list.oncontextmenu = e => {
    e.preventDefault()
    const id = target(e)
    if (id !== undefined) pageMenu(id,e.clientX,e.clientY)
  }

  // The insertion line follows gaps in the old order, before the selected
  // pages are removed. Capture on the list survives recycling off-screen rows.
  function endDrag() {
    if (!drag) return
    const {pointer,scroll} = drag
    drag = null
    cancelAnimationFrame(scroll)
    if (list.hasPointerCapture(pointer)) list.releasePointerCapture(pointer)
    ui.orgLine.hidden = ui.orgDrag.hidden = true
    root.classList.remove('dragging')
  }
  function preview() {
    const {width,height,columns} = layout
    const {x,y,index} = drag
    const rect = list.getBoundingClientRect()
    const {left,top} = grid.getBoundingClientRect()
    const inside = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
    ui.orgDrag.style.left = Math.min(x+14,innerWidth-ui.orgDrag.offsetWidth-6)+'px'
    ui.orgDrag.style.top = y+10+'px'
    ui.orgLine.hidden = !inside
    drag.gap = null
    if (!inside) return
    const {order} = getModel()
    let row = Math.max(0,Math.floor((y-top)/height))
    const pos = (x-left)/width
    const bias = row*columns+pos > index+.5 ? .04 : -.04
    let col = clamp(Math.round(pos+bias),0,columns)
    if (row*columns+col >= order.length) {
      row = Math.floor((order.length-1)/columns)
      col = order.length-row*columns
    }
    drag.gap = row*columns+col
    const lineTop = top+row*height+9
    const visibleTop = Math.max(lineTop,rect.top+4)
    ui.orgLine.style.left = left+col*width-1+'px'
    ui.orgLine.style.top = visibleTop+'px'
    ui.orgLine.style.height = Math.max(0,Math.min(lineTop+height-18,rect.bottom-4)-visibleTop)+'px'
    const speed = Math.max(0,46-(rect.bottom-y))-Math.max(0,46-(y-rect.top))
    if (speed && !drag.scroll) drag.scroll = requestAnimationFrame(()=>{
      drag.scroll = null
      const initial = list.scrollTop
      list.scrollTop += speed*.45
      if (initial !== list.scrollTop) preview()
    })
  }
  list.onpointerdown = e => {
    const id = target(e)
    if (id === undefined || locked() || e.button !== 0 || getModel().info.readOnly) return
    drag = {id,index:getModel().order.indexOf(id),pointer:e.pointerId,startX:e.clientX,startY:e.clientY}
  }
  window.addEventListener('pointermove',e=>{
    if (!drag || drag.pointer !== e.pointerId) return
    if (locked() || !(e.buttons & 1)) return endDrag()
    if (!drag.active) {
      if (Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)<5) return
      if (!selected.has(drag.id)) choose(drag.id)
      if (selected.size === getModel().order.length) return endDrag()
      drag.active = true
      list.setPointerCapture(e.pointerId)
      root.classList.add('dragging')
      ui.orgDrag.hidden = false
      ui.orgDrag.textContent = selected.size === 1 ? t('Page {n}',{n:drag.index+1}) : t('{n} pages',{n:selected.size})
    }
    drag.x = e.clientX
    drag.y = e.clientY
    preview()
  })
  window.addEventListener('pointerup',e=>{
    if (!drag || drag.pointer !== e.pointerId) return
    const {active,gap} = drag
    endDrag()
    if (active && gap !== null) act('reorder',gap)
  })
  list.onpointercancel = list.onlostpointercapture = endDrag
  window.addEventListener('blur',()=>{ dismiss(); endDrag() })
  list.onclick = e => {
    const id = target(e)
    if (id !== undefined && !locked()) choose(id,e)
  }
  list.ondblclick = e => {
    if (target(e) !== undefined && !e.ctrlKey && !e.metaKey && !e.shiftKey) act('edit')
  }

  root.onkeydown = e => {
    if (e.isComposing || locked()) return
    const key = e.key.toLowerCase()
    const use = fn => { e.preventDefault(); fn() }
    if (drag?.active) return use(()=>{ if (key === 'escape') endDrag() })
    if (menu) {
      if (key === 'escape' || key === 'tab') return use(()=>{
        const focus = menu === ui.orgInsertMenu ? ui.orgInsert : list
        dismiss()
        focus.focus({preventScroll:true})
      })
      if (key === 'arrowup' || key === 'arrowdown') return use(()=>{
        const options = [...menu.querySelectorAll('button:enabled')]
        const offset = key === 'arrowup' ? -1 : 1
        options[(options.indexOf(e.target)+offset+options.length)%options.length].focus()
      })
      if (key === 'enter' || key === ' ') return
      dismiss()
    }
    if (key === 'escape') return use(()=>act('edit'))
    if (e.ctrlKey || e.metaKey) {
      if (key === 'a') return use(()=>selectAll(false))
      if (key === 'z') return use(()=>act(e.shiftKey?'redo':'undo'))
      if (key === 'y') return use(()=>act('redo'))
      if (key === 'd') return use(()=>act('duplicate'))
    }
    if (key === 'delete') return use(()=>act('remove'))
    if (e.target !== list) return
    const {order} = getModel()
    const index = order.indexOf(active)
    const next = {arrowleft:index-1,arrowright:index+1,arrowup:index-layout.columns,
      arrowdown:index+layout.columns,home:0,end:order.length-1}[key]
    if (next !== undefined) return use(()=>{
      choose(order[clamp(next,0,order.length-1)],e)
      reveal()
      draw()
    })
    if (key === 'enter') return use(()=>act('edit'))
    if (key === 'contextmenu' || key === 'f10' && e.shiftKey) return use(()=>{
      reveal()
      draw()
      const rect = cards.get(active).getBoundingClientRect()
      pageMenu(active,rect.left+rect.width/2,rect.top+rect.height/2)
    })
  }
  function relabel() {
    if (isOpen()) { controls(); draw() }
  }
  return {open,close,refresh,isOpen,relabel}
}
