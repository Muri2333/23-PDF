import { movePages } from './document.mjs'
import { t } from './i18n.mjs'

const padding = 14
const clamp = (n,min,max) => Math.max(min,Math.min(n,max))

// Use the same saved snapshot in both views, even for derived pages whose
// new source already includes the edit. Reordering is a document-level change.
export function updatePageLabel(el,model,id,index) {
  const changed = model.dirty(id) || (model.order !== model.savedOrder && !model.savedOrder.includes(id))
  const label = t('Page {n}',{n:index+1}) + (changed ? ' · ' + t('Unsaved changes') : '')
  el.dataset.changed = changed
  el.setAttribute('aria-label',label)
  return label
}

// A failed text edit can leave the new page unrenderable. Keep the last
// successful preview or show the source when the row was just created.
export async function renderThumbnail(api,img,page,edits,scale,current) {
  const request = {page,scale,edits,thumbnail:true}
  let src
  try {
    src = await api.render(request)
  } catch (error) {
    if (!current() || img.hasAttribute('src')) return
    if (!edits.length) throw error
    src = await api.render({...request,edits:[]})
  }
  if (current()) {
    img.alt = ''
    img.src = src
  }
}

const menuItems = menu => [...menu.querySelectorAll('button:enabled:not([hidden])')]

// A popup owns keyboard input until it is dismissed. Preserve native button
// activation but never forward other keys to the document underneath.
export function handleMenuKey(e,menu,restore) {
  const key = e.key.toLowerCase()
  if (key === 'enter' || key === ' ') return
  e.preventDefault()
  if (key === 'escape' || key === 'tab') return restore()
  if (!['arrowdown','arrowup','home','end'].includes(key)) return
  const buttons = menuItems(menu)
  const i = buttons.indexOf(document.activeElement)
  const n = key === 'home' ? 0 : key === 'end' ? -1 : i + (key === 'arrowdown' ? 1 : -1)
  buttons[(n+buttons.length)%buttons.length]?.focus()
}

export function pagePanel({ui, api, getModel, current, run, navigate, finishDraft, showOrder, load, save, toast, blocked, command}) {
  const list = ui.thumbnails, rows = ui.thumbList
  let row = 180
  let ids = new Set(), anchor, menu, opener, drag, frame
  const orderedIds = () => getModel().order.filter(id=>ids.has(id))
  const snapshot = () => ({ids:[...ids], page:ids.has(current()) ? current() : ids.values().next().value})
  function select(id, selection = [id]) {
    ids = new Set(selection)
    anchor = id
  }
  function choose(id, e) {
    const {order} = getModel()
    const additive = e.ctrlKey || e.metaKey
    if (e.shiftKey && order.includes(anchor)) {
      const a = order.indexOf(anchor), b = order.indexOf(id)
      if (!additive) ids.clear()
      for (let i = Math.min(a,b); i <= Math.max(a,b); i++) ids.add(order[i])
    } else if (additive) {
      if (!ids.has(id)) ids.add(id)
      else if (ids.size > 1) {
        ids.delete(id)
        id = ids.has(current()) ? current() : [...ids].at(-1)
      }
      anchor = id
    } else select(id)
    update()
    navigate(id,null,false,true)
  }

  // Keep the same scroll anchor while scaling the virtual rows to the panel.
  // Use panel width so a scrollbar appearing cannot change the measurements.
  function update(reveal = false) {
    const model = getModel()
    if (!model || ui.pages.hidden) return
    const {order} = model
    const count = order.length
    ui.pageSelection.hidden = ids.size < 2
    ui.pageSelection.textContent = t('{n} selected',{n:ids.size})
    list.classList.toggle('multi',ids.size > 1)
    const active = order.indexOf(current())
    const width = clamp(Math.round(104+(ui.pages.offsetWidth-180)*.85),74,
      Math.min(304,Math.floor((list.clientHeight-2*padding-34)/1.4)))
    const height = Math.round(width*1.4)
    if (height+34 !== row) {
      const top = list.scrollTop/row
      const bottom = top + list.clientHeight/row
      reveal ||= active+.5 >= top && active+.5 < bottom
      row = height+34
      list.style.setProperty('--preview-width',width+'px')
      list.style.setProperty('--preview-height',height+'px')
      rows.style.height = count * row + 'px'
      list.scrollTop = top*row
    } else rows.style.height = count * row + 'px'
    if (reveal && active >= 0) {
      const y = active * row
      if (y < list.scrollTop) list.scrollTop = y
      else if (y + row + padding*2 > list.scrollTop + list.clientHeight)
        list.scrollTop = y + row + padding*2 - list.clientHeight
    }
    const first = Math.max(0,Math.floor(list.scrollTop / row) - 1)
    const last = Math.min(count,first + Math.ceil(list.clientHeight / row) + 3)
    if (active >= first && active < last) list.setAttribute('aria-activedescendant','thumb-' + active)
    else list.removeAttribute('aria-activedescendant')
    for (const el of [...rows.children]) {
      if (+el.dataset.index < first || +el.dataset.index >= last) {
        if (el === document.activeElement) list.focus({preventScroll:true})
        el.remove()
      }
    }
    for (let i=first; i<last; i++) {
      const id = order[i]
      let el = rows.querySelector('#thumb-' + i)
      if (!el) {
        el = document.createElement('button')
        el.className = 'thumb'
        el.id = 'thumb-' + i
        el.tabIndex = -1
        el.dataset.index = i
        el.setAttribute('role','option')
        el.setAttribute('aria-posinset',i+1)
        el.setAttribute('aria-haspopup','menu')
        el.innerHTML = '<span class="frame"><img alt="" draggable="false"><span class="pageChange" aria-hidden="true"></span></span><span>' + (i+1) + '</span>'
        rows.insertBefore(el,rows.children[i-first] || null)
      }
      el.style.top = i * row + 'px'
      const label = updatePageLabel(el,model,id,i)
      el.title = model.reading || model.info.readOnly ? label : label + ' · ' + t('Drag to move · Ctrl or Shift to select · Right-click for actions')
      el.dataset.movable = !model.reading && !model.info.readOnly && count > 1
      el.setAttribute('aria-setsize',count)
      el.setAttribute('aria-current',String(i === active))
      el.setAttribute('aria-selected',String(ids.has(id)))
      el.classList.toggle('selected',ids.has(id))
      const edits = model.edits(id)
      const key = id + '/' + JSON.stringify(edits)
      if (key === el.renderKey) continue
      el.renderKey = key
      const img = el.querySelector('img')
      // Recycled rows must never show another page's retained preview.
      if (el.previewPage !== id) img.removeAttribute('src')
      el.previewPage = id
      clearTimeout(el.timer)
      el.timer = setTimeout(async () => {
        if (!el.isConnected) return
        try {
          await renderThumbnail(api,img,id,edits,1.6,()=>el.isConnected && key === el.renderKey)
        } catch { if (key === el.renderKey) el.renderKey = undefined }
      },100)
    }
  }
  list.onscroll = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(()=>update())
  }
  new ResizeObserver(()=>update()).observe(list)

  function arrange(destination) {
    const model = getModel()
    if (blocked() || model.reading || model.info.readOnly) return
    const before = snapshot()
    const order = movePages(model.order,ids,destination)
    let after = before
    if (destination === 'remove') {
      const index = model.order.findIndex(id=>ids.has(id))
      const page = order[Math.min(index,order.length - 1)]
      after = {page,ids:[page]}
    }
    finishDraft()
    if (!model.arrange(order,before,after)) return
    return run(async () => {
      await showOrder(after)
      if (destination === 'remove') toast(t(before.ids.length === 1 ? 'Page removed' : '{n} pages removed',{n:before.ids.length}) + ' · ' + t('Ctrl+Z to undo'))
    })
  }
  function append() {
    return run(async () => {
      finishDraft()
      const result = await api.append()
      if (!result) return
      const model = getModel()
      const {start,count} = result
      const added = Array.from({length:count},(_,i)=>start+i)
      const after = {page:start,ids:[start]}
      model.arrange(model.order.concat(added),snapshot(),after)
      await showOrder(after)
      toast(t(count === 1 ? 'Added 1 page at the end' : 'Added {n} pages at the end',{n:count}))
    })
  }
  function extract() {
    return run(async () => {
      finishDraft()
      await api.extract(getModel().output(orderedIds()))
    })
  }

  function dismiss(restore = false) {
    if (!menu) return
    menu.hidden = true
    ui.fileMenuButton.setAttribute('aria-expanded','false')
    if (restore) opener.focus({preventScroll:true})
    menu = opener = null
  }
  function popup(el,button,x,y) {
    dismiss()
    menu = el
    opener = button
    menu.hidden = false
    if (menu === ui.fileMenu) opener.setAttribute('aria-expanded','true')
    menu.style.left = clamp(x,6,innerWidth-menu.offsetWidth-6) + 'px'
    menu.style.top = clamp(y,48,innerHeight-menu.offsetHeight-6) + 'px'
    menuItems(menu)[0]?.focus({preventScroll:true})
  }
  function toggleFileMenu() {
    if (menu === ui.fileMenu) return dismiss(true)
    const model = getModel()
    for (const btn of ui.fileMenu.querySelectorAll('[data-tool]')) {
      btn.disabled = btn.dataset.tool === 'split' && model.order.length < 2 ||
        !!model.info.readOnly && !['compare','organize'].includes(btn.dataset.tool)
    }
    const rect = ui.fileMenuButton.getBoundingClientRect()
    popup(ui.fileMenu,ui.fileMenuButton,rect.left,rect.bottom + 5)
  }
  function pageMenu(id,x,y) {
    const {order} = getModel()
    if (!ids.has(id)) choose(id,{})
    else finishDraft()
    const many = ids.size > 1
    ui.menuCaption.textContent = many ? t('{n} pages selected',{n:ids.size}) : t('Page {n}',{n:order.indexOf(id)+1})
    ui.openAsPdf.hidden = many
    ui.createPdf.hidden = !many
    ui.duplicatePage.lastChild.textContent = t(many ? 'Duplicate pages' : 'Duplicate page')
    ui.cropPage.lastChild.textContent = t(many ? 'Crop pages' : 'Crop page')
    ui.removePage.querySelector('span').textContent = t(many ? 'Remove pages' : 'Remove page')
    ui.removePage.disabled = ids.size >= order.length
    ui.moveTop.disabled = ui.moveUp.disabled = order.slice(0,ids.size).every(page=>ids.has(page))
    ui.moveBottom.disabled = ui.moveDown.disabled = order.slice(-ids.size).every(page=>ids.has(page))
    popup(ui.pageMenu,list,x,y)
  }
  ui.fileMenuButton.onclick = toggleFileMenu
  const commands = {
    openPdf:()=>load('open'), newPdf:()=>load('blank'), addPdf:append,
    save:()=>run(save), saveAs:()=>run(()=>save(true)),
    moveTop:()=>arrange('top'), moveUp:()=>arrange('up'), moveDown:()=>arrange('down'),
    moveBottom:()=>arrange('bottom'), removePage:()=>arrange('remove'),
    openAsPdf:extract, createPdf:extract
  }
  for (const [name,action] of Object.entries(commands)) ui[name].onclick = () => {
    dismiss(true)
    action()
  }
  for (const btn of document.querySelectorAll('.popup [data-tool]')) btn.onclick = () => {
    dismiss(true)
    command(btn.dataset.tool, orderedIds())
  }
  document.addEventListener('pointerdown',e=>{
    if (menu && !menu.contains(e.target) && !ui.fileMenuButton.contains(e.target)) dismiss()
  },true)
  window.addEventListener('resize',()=>dismiss())
  const targetPage = el => getModel()?.order[el.closest('.thumb')?.dataset.index]
  list.oncontextmenu = e => {
    e.preventDefault()
    const id = targetPage(e.target)
    if (id === undefined || blocked() || getModel().reading || getModel().info.readOnly) return
    pageMenu(id,e.clientX,e.clientY)
  }

  // Capture on the list so a dragged thumbnail may leave the virtual range.
  // A file dropped from Explorer is handled separately by the window.
  function endDrag() {
    if (!drag) return
    cancelAnimationFrame(drag.scroll)
    if (list.hasPointerCapture(drag.pointer)) list.releasePointerCapture(drag.pointer)
    drag = null
    ui.insertLine.hidden = ui.dragLabel.hidden = true
    document.body.classList.remove('pageDrag')
  }
  function preview() {
    const {left,right,top,bottom} = list.getBoundingClientRect()
    const {x,y} = drag
    const inside = x >= left && x <= right && y >= top && y <= bottom
    ui.insertLine.hidden = !inside
    ui.dragLabel.style.left = x + 14 + 'px'
    ui.dragLabel.style.top = y + 10 + 'px'
    drag.gap = null
    if (!inside) return
    const {order} = getModel()
    const pos = (y - top + list.scrollTop - padding) / row
    // At the center of a target, place the dragged page at that position.
    const bias = pos > drag.index + .5 ? .04 : -.04
    drag.gap = clamp(Math.round(pos + bias),0,order.length)
    ui.insertLine.style.left = left + 10 + 'px'
    ui.insertLine.style.width = right - left - 26 + 'px'
    ui.insertLine.style.top = clamp(top + padding + drag.gap * row - list.scrollTop - 2,top,bottom-3) + 'px'
    const speed = Math.max(0,40-(bottom-y)) - Math.max(0,40-(y-top))
    if (speed && !drag.scroll) {
      drag.scroll = requestAnimationFrame(()=>{
        drag.scroll = null
        const start = list.scrollTop
        list.scrollTop += speed * .45
        if (start !== list.scrollTop) preview()
      })
    }
  }
  list.onpointerdown = e => {
    const id = targetPage(e.target)
    if (id === undefined || blocked() || e.button !== 0 || getModel().reading || getModel().info.readOnly) return
    drag = {id,index:getModel().order.indexOf(id),pointer:e.pointerId,startX:e.clientX,startY:e.clientY}
  }
  window.addEventListener('pointermove',e=>{
    if (!drag || drag.pointer !== e.pointerId) return
    if (blocked() || !(e.buttons & 1)) return endDrag()
    if (!drag.active) {
      if (Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY) < 5) return
      if (!ids.has(drag.id)) choose(drag.id,{})
      if (ids.size === getModel().order.length) return endDrag()
      finishDraft()
      drag.active = true
      list.setPointerCapture(e.pointerId)
      document.body.classList.add('pageDrag')
      ui.dragLabel.textContent = ids.size > 1 ? t('{n} pages',{n:ids.size}) : t('Page {n}',{n:drag.index+1})
      ui.dragLabel.hidden = false
    }
    drag.x = e.clientX
    drag.y = e.clientY
    preview()
  })
  window.addEventListener('pointerup',e=>{
    if (!drag || e.pointerId !== drag.pointer) return
    const {active,gap} = drag
    endDrag()
    if (active && gap !== null) arrange(gap)
  })
  list.onpointercancel = list.onlostpointercapture = endDrag
  window.addEventListener('blur',()=>{ dismiss(); endDrag() })
  list.onclick = e => {
    const id = targetPage(e.target)
    if (id !== undefined && !blocked()) choose(id,e)
  }

  function keydown(e) {
    const key = e.key.toLowerCase()
    const use = action => { e.preventDefault(); action(); return true }
    if (drag?.active) return use(()=>{ if (key === 'escape') endDrag() })
    if (menu === ui.fileMenu && (e.ctrlKey || e.metaKey) && !e.altKey && ['o','n','s'].includes(key)) {
      dismiss(true)
      return false
    }
    if (menu) {
      handleMenuKey(e,menu,()=>dismiss(true))
      return true
    }
    if (!getModel()) return false
    if (e.target === ui.fileMenuButton && key === 'arrowdown') return use(toggleFileMenu)
    if (!list.contains(e.target)) return false
    const {order,info,reading} = getModel()
    const id = current(), index = order.indexOf(id)
    if ((e.ctrlKey || e.metaKey) && key === 'a') return use(()=>{ select(id,order); update() })
    if (key === 'escape' && ids.size > 1) return use(()=>{ select(id); update() })
    if (key === 'arrowdown' || key === 'arrowup' || key === 'home' || key === 'end') {
      const next = key === 'home' ? 0 : key === 'end' ? order.length-1 : index + (key === 'arrowdown' ? 1 : -1)
      return use(()=>{ if (order[next] !== undefined) choose(order[next],e) })
    }
    if (!reading && !info.readOnly && (key === 'contextmenu' || (key === 'f10' && e.shiftKey))) {
      return use(()=>{
        update(true)
        const rect = rows.querySelector('#thumb-' + index).getBoundingClientRect()
        pageMenu(id,rect.right-20,rect.top+row/2)
      })
    }
    return false
  }
  function reset() {
    dismiss()
    endDrag()
    rows.replaceChildren()
    rows.style.height = '0px'
    list.scrollTop = 0
    ids.clear()
    anchor = undefined
    ui.pageSelection.hidden = true
  }
  return {select,update,reset,keydown,orderedIds}
}
