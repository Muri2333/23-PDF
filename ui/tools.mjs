import { movePages } from './document.mjs'
import { createOrganizer } from './organizer.mjs'
import { compareDocuments } from './compare.mjs'
import { t } from './i18n.mjs'

const clamp = (v,a,b) => Math.max(a,Math.min(v,b))

// Convert one-based user ranges to physical IDs just before export. Splitting
// never consumes the original document or changes its undo and save state.
export function splitGroups(order, mode, input) {
  const groups = []
  if (mode === 'size') {
    const size = Number(input)
    if (!Number.isInteger(size) || size < 1) throw new Error('Enter a whole number greater than zero.')
    for (let i=0; i<order.length; i+=size) groups.push(order.slice(i,i+size))
  } else {
    let previous = 0
    for (const segment of input.split(',')) {
      const pair = segment.trim().match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/)
      if (!pair) throw new Error('Separate ranges with commas. For example, 1-3, 4-6, 7.')
      const first = Number(pair[1]), last = Number(pair[2] || pair[1])
      if (first < 1 || last < first || last > order.length) throw new Error(t('Choose pages between 1 and {n}.',{n:order.length}))
      if (first <= previous) throw new Error('List ranges in ascending order without overlaps.')
      groups.push(order.slice(first-1,last))
      previous = last
    }
  }
  if (groups.length < 2) throw new Error('Choose at least two output files.')
  return groups
}

export function placePages(order, ids, operation, {start,count}) {
  const added = Array.from({length:count},(_,i)=>start+i)
  if (operation === 'duplicate') {
    const copies = new Map(ids.map((id,i)=>[id,added[i]]))
    return {order:order.flatMap(id=>copies.has(id) ? [id,copies.get(id)] : [id]), ids:added}
  }
  if (operation.endsWith('Before') || operation.endsWith('After')) {
    const at = operation.endsWith('Before') ? order.indexOf(ids[0]) : order.indexOf(ids.at(-1))+1
    return {order:[...order.slice(0,at),...added,...order.slice(at)],ids:added}
  }
  const replacements = new Map(ids.map((id,i)=>[id,added[i]]))
  return {order:order.map(id=>replacements.get(id) ?? id),ids:added}
}

function ask(dialog, confirm, result) {
  return new Promise(resolve=>{
    let value = null
    confirm.onclick = () => {
      value = result()
      dialog.close()
    }
    dialog.querySelector('[data-cancel]').onclick = () => dialog.close()
    dialog.onclose = () => resolve(value)
    dialog.showModal()
  })
}

function splitDialog(ui,order) {
  const total = order.length
  const midpoint = Math.ceil(total/2)
  ui.splitDescription.textContent = t('{n} pages. Each range becomes a separate PDF in a new folder. Your current file stays open.',{n:total})
  ui.splitRanges.value = total === 2 ? '1, 2' : '1-' + midpoint + ', ' + (total === 3 ? '3' : (midpoint+1)+'-'+total)
  ui.splitSize.value = 1
  ui.splitSize.max = total - 1
  let groups
  function preview() {
    const mode = ui.splitMode.value
    ui.rangesLabel.hidden = mode !== 'ranges'
    ui.sizeLabel.hidden = mode === 'ranges'
    try {
      groups = splitGroups(order,mode,mode === 'size' ? ui.splitSize.value : ui.splitRanges.value)
      const used = groups.reduce((sum,group)=>sum+group.length,0)
      ui.splitPreview.textContent = t('{n} PDFs · {used} of {total} pages included',{n:groups.length,used,total}) +
        (total > used ? ' · ' + t('{n} omitted',{n:total-used}) : '')
      ui.splitApply.disabled = false
    } catch (error) {
      ui.splitPreview.textContent = t(error.message)
      ui.splitApply.disabled = true
    }
    ui.splitPreview.classList.toggle('error',ui.splitApply.disabled)
  }
  ui.splitRanges.oninput = ui.splitSize.oninput = ui.splitMode.onchange = preview
  preview()
  return ask(ui.splitDialog,ui.splitApply,()=>groups)
}

function ocrDialog(ui,ids,order) {
  ui.ocrScope.value = 'selection'
  ui.ocrScope.options[0].textContent = t(ids.length === 1 ? 'Selected page' : '{n} selected pages',{n:ids.length})
  ui.ocrScope.options[1].hidden = ids.length === order.length
  return ask(ui.ocrDialog,ui.ocrApply,()=>ui.ocrScope.value === 'all' ? order : ids)
}

async function cropDialog(ui,api,model,ids) {
  const page = ids[0], image = ui.cropImage, surface = ui.cropSurface
  const inputs = {left:ui.cropLeft, right:ui.cropRight, top:ui.cropTop, bottom:ui.cropBottom}
  ui.cropTitle.lastChild.textContent = t(ids.length === 1 ? 'Crop page' : 'Crop {n} pages',{n:ids.length})
  const preview = ids.length === 1 ? t('Preview of page {n}',{n:model.order.indexOf(page)+1}) :
    t('Preview of the first page. These margins apply to all {n} selected pages.',{n:ids.length})
  image.src = await api.render({page,edits:model.edits(page),scale:1.4})
  await image.decode()
  const resize = new ResizeObserver(([{contentRect}])=>{
    const factor = Math.min(contentRect.width/image.naturalWidth,contentRect.height/image.naturalHeight)
    surface.style.width = Math.round(image.naturalWidth*factor) + 'px'
    surface.style.height = Math.round(image.naturalHeight*factor) + 'px'
  })
  resize.observe(ui.cropStage)
  // Keep tenths of a percent as integers until export so every valid 98% pair
  // is accepted, even if its two decimal fractions would round above 0.98.
  const full = 1000, limit = 980
  let sides, gesture
  function feedback(errors = [],invalid = new Set()) {
    const stale = errors.length > 0
    const message = stale ? [...errors,t('Preview shows the last valid margins.')].join(' ') : preview
    if (ui.cropInfo.textContent !== message) ui.cropInfo.textContent = message
    ui.cropInfo.classList.toggle('error',stale)
    ui.cropBox.classList.toggle('stale',stale)
    for (const [side,input] of Object.entries(inputs)) {
      if (invalid.has(side)) input.setAttribute('aria-invalid','true')
      else input.removeAttribute('aria-invalid')
    }
  }
  function apply(values) {
    if (!sides || ui.cropBox.classList.contains('stale')) feedback()
    sides = values
    for (const [side,input] of Object.entries(inputs)) {
      const n = values[side]/10
      if (document.activeElement !== input) input.value = n
      ui.cropShade.style[side] = ui.cropBox.style[side] = n + '%'
    }
    ui.cropApply.disabled = !Object.values(values).some(v=>v>0)
  }
  for (const input of Object.values(inputs)) input.oninput = ()=>{
    const values = {}, invalid = new Set(), errors = []
    for (const [side,el] of Object.entries(inputs)) {
      if (!el.validity.valid) invalid.add(side)
      else values[side] = Math.round(el.valueAsNumber*10)
    }
    if (invalid.size) errors.push(t('Use values from 0% to 98% in 0.1% steps.'))
    if (!invalid.has('left') && !invalid.has('right') && values.left + values.right > limit) {
      invalid.add('left').add('right')
      errors.push(t('Left and right must total 98% or less.'))
    }
    if (!invalid.has('top') && !invalid.has('bottom') && values.top + values.bottom > limit) {
      invalid.add('top').add('bottom')
      errors.push(t('Top and bottom must total 98% or less.'))
    }
    if (errors.length) {
      feedback(errors,invalid)
      ui.cropApply.disabled = true
      return
    }
    apply(values)
  }
  ui.resetCrop.onclick = ()=>apply({left:0,top:0,right:0,bottom:0})
  ui.resetCrop.onclick()
  const point = e=>{
    const rect = surface.getBoundingClientRect()
    return {x:Math.round((e.clientX-rect.left)*full/rect.width),y:Math.round((e.clientY-rect.top)*full/rect.height)}
  }
  surface.onpointerdown = e=>{
    if (e.button !== 0) return
    e.preventDefault()
    ui.resetCrop.focus({preventScroll:true})
    const {x,y} = point(e)
    const corner = e.target.dataset.corner
    const hasCrop = Object.values(sides).some(n=>n>0)
    const move = !corner && e.target === ui.cropBox && hasCrop
    gesture = {x,y,move,sides,corner}
    surface.setPointerCapture(e.pointerId)
  }
  surface.onpointermove = e=>{
    if (!gesture) return
    const {x,y} = point(e)
    const {corner,sides:s} = gesture
    const dx = x-gesture.x, dy = y-gesture.y
    let margins
    if (corner) {
      // A handle can sit outside its edge. Use the delta from the grab and
      // keep the opposite corner fixed, including at the minimum crop size.
      margins = {...s}
      if (corner[1] === 'l') margins.left = clamp(s.left+dx,0,limit-s.right)
      else margins.right = clamp(s.right-dx,0,limit-s.left)
      if (corner[0] === 't') margins.top = clamp(s.top+dy,0,limit-s.bottom)
      else margins.bottom = clamp(s.bottom-dy,0,limit-s.top)
    } else if (gesture.move) {
      const mx = clamp(dx,-s.left,s.right), my = clamp(dy,-s.top,s.bottom)
      margins = {left:s.left+mx,right:s.right-mx,top:s.top+my,bottom:s.bottom-my}
    } else {
      const endX = clamp(x,0,full), endY = clamp(y,0,full)
      if (Math.abs(endX-gesture.x)<full-limit || Math.abs(endY-gesture.y)<full-limit) return
      margins = {left:Math.min(endX,gesture.x),right:full-Math.max(endX,gesture.x),
        top:Math.min(endY,gesture.y),bottom:full-Math.max(endY,gesture.y)}
    }
    apply(margins)
  }
  surface.onpointerup = surface.onpointercancel = surface.onlostpointercapture = ()=>{ gesture = null }
  try {
    return await ask(ui.cropDialog,ui.cropApply,()=>Object.fromEntries(
      Object.entries(sides).map(([side,value])=>[side,value/full])))
  }
  finally {
    resize.disconnect()
    image.removeAttribute('src')
  }
}

export function pageTools({ui,api,getModel,current,selection,run,navigate,finishDraft,showOrder,toast,blocked,fail,travel,clearError}) {
  const organizer = createOrganizer({
    api,getModel,current,selection,command,blocked,fail,
    openPage:id=>navigate(id),
    reorder:(ids,gap)=>command('move',ids,gap)
  })
  async function progress(message, task) {
    const timer = setTimeout(()=>{
      ui.working.querySelector('span').textContent = t(message)
      ui.working.hidden = false
    },320)
    try { return await task() }
    finally { clearTimeout(timer); ui.working.hidden = true }
  }
  async function command(name,ids,gap) {
    const model = getModel()
    if (!model || blocked() || (model.reading && name !== 'compare')) return
    finishDraft()
    if (name === 'organize') return organizer.open()
    if (name === 'undo' || name === 'redo') {
      await travel(name === 'undo')
      organizer.refresh()
      return
    }
    if (name === 'compare') return run(()=>compareDocuments(ui,api,model))
    if (model.info.readOnly || (!ids.length && name !== 'split')) return
    return run(async()=>{
      const order = model.order
      if (name === 'export') {
        const saved = await progress('Extracting pages…',()=>api.exportPages(model.output(ids)))
        if (saved) { clearError(); toast(t('Saved {name}',saved)) }
        return
      }
      if (name === 'split') {
        const groups = await splitDialog(ui,order)
        if (!groups) return
        const {edits} = model.output(groups.flat())
        const result = await progress(t('Writing {n} PDFs…',{n:groups.length}),()=>api.split({groups,edits}))
        if (result) { clearError(); toast(t('Saved {n} PDFs in {name}',{n:result.count,name:result.folder})) }
        return
      }
      const before = {page:ids.includes(current()) ? current() : ids[0],ids}
      let next
      if (name === 'move' || name === 'remove') {
        const updated = movePages(order,ids,name === 'move' ? gap : 'remove')
        const fallback = updated[Math.min(order.indexOf(ids[0]),updated.length-1)]
        next = {order:updated,ids:name === 'move' ? ids : [fallback]}
      } else {
        let result
        if (name === 'insertAfter' || name === 'insertBefore') {
          result = await api.append()
        } else {
          const options = {kind:name}
          if (name === 'blankBefore' || name === 'blankAfter') {
            options.kind = 'blank'
            ids = [name === 'blankBefore' ? ids[0] : ids.at(-1)]
          } else if (name.startsWith('rotate')) {
            options.kind = 'rotate'
            options.angle = Number(name.slice(6))
          } else if (name === 'crop') {
            options.crop = await cropDialog(ui,api,model,ids)
            if (!options.crop) return
          } else if (name === 'ocr') {
            const choice = await ocrDialog(ui,ids,order)
            if (!choice) return
            ids = choice
          }
          result = await progress(name === 'ocr' ? 'Recognizing text on this PC…' : 'Preparing pages…',
            ()=>api.derive({...model.output(ids),...options}))
        }
        if (!result) return
        next = placePages(order,ids,name,result)
        // Replaced page IDs still point back to the pre-conversion page.
        // Duplicates and insertions are independent pages.
        if (name.startsWith('rotate') || name === 'crop' || name === 'ocr') {
          ids.forEach((id,i)=>{
            if (model.layoutOriginals.has(id)) model.layoutOriginals.set(next.ids[i],model.layoutOriginals.get(id))
          })
        }
      }
      const after = {page:next.ids.includes(before.page) ? before.page : next.ids[0],ids:next.ids}
      if (!model.arrange(next.order,before,after)) return
      await showOrder(after)
      if (name === 'ocr') toast(t('OCR complete. Review the recognized text before saving.'))
      if (name === 'remove') toast(t(ids.length === 1 ? 'Page removed' : 'Pages removed') + ' · ' + t('Ctrl+Z to undo'))
    })
  }
  return {organizer,command}
}
