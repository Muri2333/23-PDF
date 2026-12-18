// Page IDs index immutable source snapshots. Only the order changes when
// pages move, so cached objects, edits and undo entries stay on the same page.
const equalOrder = (a,b) => a === b || a.length === b.length && a.every((id,i) => id === b[i])

// A scan can have a white border or extend beyond the visible crop box.
// Classify the original geometry once. An inserted or resized photo must
// never become locked just because the user enlarged it in this session.
function isPageBackground(item,{width,height}) {
  if (item.type !== 'image' || item.assetId) return false
  const across = (Math.min(width,item.x + item.w) - Math.max(0,item.x)) / width
  const down = (Math.min(height,item.y + item.h) - Math.max(0,item.y)) / height
  return across >= .8 && down >= .8 && across * down >= .7
}

export function movePages(order, ids, destination) {
  const selected = new Set(ids)
  if (destination === 'up' || destination === 'down') {
    // Each selected run moves past one unselected neighbor, if possible.
    const next = order.slice()
    const step = destination === 'up' ? 1 : -1
    for (let i = step === 1 ? 1 : next.length-2; i >= 0 && i < next.length; i += step) {
      const id = next[i]
      if (selected.has(id) && !selected.has(next[i-step])) {
        next[i] = next[i-step]
        next[i-step] = id
      }
    }
    return next
  }
  const rest = order.filter(id => !selected.has(id))
  if (destination === 'remove') return rest.length ? rest : order
  // Drop targets are gaps in the old order, before removing dragged pages.
  const gap = destination === 'top' ? 0 : destination === 'bottom' ? order.length : destination
  const at = order.slice(0,gap).filter(id => !selected.has(id)).length
  return [...rest.slice(0,at), ...order.filter(id => selected.has(id)), ...rest.slice(at)]
}

export class DocumentModel {
  constructor(info) {
    this.info = info
    this.order = this.savedOrder = Array.from({length:info.count}, (_,i) => i)
    this.pages = new Map()
    this.reading = false
    this.layoutOriginals = new Map()
    this.layoutPrompts = new Set()
    this.changes = new Map()
    this.past = []
    this.future = []
    this.saved = new Map()
  }
  key(page, id) { return page + '/' + id }

  registerPage(page,details) {
    // The raster already contains the background. Do not create move/resize
    // targets or paragraph obstacles for it, even below recognized text.
    const backgrounds = new Set(details.objects.filter(item=>isPageBackground(item,details)).map(item=>item.id))
    const objects = details.objects.filter(item=>!backgrounds.has(item.id))
    this.pages.set(page,{...details,objects,backgrounds})
  }

  objects(page) {
    const details = this.pages.get(page)
    if (this.reading && details?.canEditLayout) return details.readText
    const items = new Map(this.pages.get(page)?.objects.map(item => [item.id, item]))
    for (const change of this.changes.values()) {
      if (change.page !== page) continue
      if (change.deleted) items.delete(change.id)
      else items.set(change.id, change)
    }
    return [...items.values()]
  }
  edits(page) {
    return [...this.changes.values()].filter(change => page === undefined || change.page === page)
  }
  output(order = this.order) {
    const visible = new Set(order)
    return {order, edits:this.edits().filter(change => visible.has(change.page))}
  }
  remember(entry) {
    this.past.push(entry)
    if (this.past.length > 300) this.past.shift()
    this.future.length = 0
  }
  arrange(order, before, after) {
    if (this.reading || this.info.readOnly || !order.length || equalOrder(this.order,order)) return false
    this.remember({before:{order:this.order,...before}, after:{order,...after}})
    this.order = order
    return true
  }
  update(page, item, removed = []) {
    if (this.reading) return false
    const backgrounds = this.pages.get(page).backgrounds
    if (backgrounds?.has(item.id) || removed.some(id=>backgrounds?.has(id))) return false
    const batch = []
    const originals = new Map(this.pages.get(page).objects.map(obj => [obj.id,obj]))
    for (const change of [item,...removed.map(id=>({id,deleted:true}))]) {
      const key = this.key(page,change.id)
      const previous = this.changes.get(key)
      const original = originals.get(change.id)
      let next = {...change,page}
      if ((change.deleted && !original) || (original && JSON.stringify(next) === JSON.stringify({...original,page}))) next = undefined
      if (JSON.stringify(previous) === JSON.stringify(next)) continue
      batch.push({key,previous,next})
      this.set(key,next)
    }
    if (!batch.length) return false
    this.remember({page,id:item.id,batch})
    return true
  }
  set(key, item) {
    if (item) this.changes.set(key, item)
    else this.changes.delete(key)
  }
  travel(back) {
    if (this.reading) return null
    const entry = (back ? this.past : this.future).pop()
    if (!entry) return null
    ;(back ? this.future : this.past).push(entry)
    if (entry.before) {
      const state = back ? entry.before : entry.after
      this.order = state.order
      return state
    }
    for (const step of entry.batch) this.set(step.key,back ? step.previous : step.next)
    return entry
  }
  markSaved() {
    this.savedOrder = this.order
    this.saved = new Map(this.changes)
  }
  dirty(page) {
    if (page === undefined && !equalOrder(this.order,this.savedOrder)) return true
    const relevant = item => page === undefined ? this.order.includes(item.page) : item.page === page
    for (const [key, item] of this.changes) {
      if (item !== this.saved.get(key) && relevant(item)) return true
    }
    for (const [key, item] of this.saved) {
      if (!this.changes.has(key) && relevant(item)) return true
    }
    return false
  }
}
