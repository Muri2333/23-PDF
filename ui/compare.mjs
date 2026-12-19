import { t } from './i18n.mjs'

// The worker holds the second PDF only during this dialog. Keep one pair of
// previews in memory and ask for compact results for the remaining pages.
export async function compareDocuments(ui,api,model) {
  const other = await api.compareOpen()
  if (!other) return
  const {order} = model
  const count = Math.max(order.length,other.count)
  const results = new Map()
  const dialog = ui.compareDialog
  let target = 0, displayed = -1, pair, changed = 0, pending = false, cursor = 0, closed = false
  function controls() {
    ui.comparePrev.disabled = target === 0
    ui.compareNext.disabled = target === count-1
    ui.nextDiff.disabled = ui.prevDiff.disabled = changed <= (results.get(target)?.changed ? 1 : 0)
    ui.compareSummary.textContent = t(changed === 1 ? '1 changed page' : '{n} changed pages',{n:changed}) +
      ' · ' + t('{n} / {total} checked',{n:results.size,total:count})
  }
  function setImage(element,src) {
    element.hidden = !src
    element.nextElementSibling.hidden = !!src
    if (src) element.src = src
    else element.removeAttribute('src')
  }
  function render() {
    ui.diffStyle.disabled = !ui.showDiff.checked
    if (!pair || displayed !== target) return
    const highlight = ui.showDiff.checked && pair.changed && !!pair.left && !!pair.right
    const pixels = ui.diffStyle.value === 'pixels'
    setImage(ui.beforeImage,pair.left)
    setImage(ui.afterImage,highlight ? (pixels ? pair.pixels : pair.diff) : pair.right)
    ui.compareStatus.className = pair.changed ? 'changed' : ''
    ui.compareStatus.textContent = !pair.left ? t('Only in the comparison PDF') :
      !pair.right ? t('Only in the current PDF') :
      !pair.changed ? t('No visible changes on this page') :
      t('{n}% of pixels changed',{n:pair.percent < .01 ? '<0.01' : pair.percent.toFixed(2)}) +
        (highlight ? ' · ' + t(pixels ? 'Highlighted in red' : 'Outlined in red') : '')
  }
  async function scan() {
    if (pending || closed) return
    pending = true
    try {
      while (!closed) {
        while (cursor < count && results.has(cursor)) cursor++
        const summary = displayed === target
        if (summary && cursor === count) break
        const index = summary ? cursor : target
        const page = order[index] ?? null
        const result = await api.comparePage({
          page,otherPage:index < other.count ? index : null,summary,edits:page === null ? [] : model.edits(page)
        })
        if (closed) break
        if (!results.has(index) && result.changed) changed++
        results.set(index,{changed:result.changed})
        if (!summary && target === index) {
          displayed = index
          pair = result
          render()
        }
        controls()
      }
    } catch (error) {
      if (!closed) {
        ui.compareStatus.className = 'error'
        ui.compareStatus.textContent = t(error.message)
      }
    } finally { pending = false }
  }
  function go(index) {
    if (index < 0 || index >= count || !Number.isInteger(index)) index = target
    target = index
    ui.compareNumber.value = target + 1
    if (displayed !== target) {
      ui.compareStatus.className = ''
      ui.compareStatus.textContent = t('Comparing page {n}…',{n:index+1})
      for (const el of [ui.beforeImage,ui.afterImage]) {
        el.hidden = el.nextElementSibling.hidden = true
        el.parentElement.scrollTo(0,0)
      }
    } else render()
    controls()
    scan()
  }
  function difference(step) {
    for (let i=1; i<count; i++) {
      const index = (target + step*i + count) % count
      if (results.get(index)?.changed) return go(index)
    }
  }
  function zoom(enlarge) {
    ui.compareZoom.setAttribute('aria-pressed',String(enlarge))
    ui.comparePanes.classList.toggle('enlarged',enlarge)
  }
  const [left,right] = ui.comparePanes.children
  for (const [a,b] of [[left,right],[right,left]]) {
    a.onscroll = ()=>{
      const x = a.scrollLeft / Math.max(1,a.scrollWidth-a.clientWidth) * (b.scrollWidth-b.clientWidth)
      const y = a.scrollTop / Math.max(1,a.scrollHeight-a.clientHeight) * (b.scrollHeight-b.clientHeight)
      if (Math.abs(b.scrollLeft-x)>1 || Math.abs(b.scrollTop-y)>1) b.scrollTo(x,y)
    }
  }
  try {
    ui.compareLeftName.textContent = t('Current') + ' · ' + model.info.name + ' (' + order.length + ')'
    ui.compareRightName.textContent = t('Comparison') + ' · ' + other.name + ' (' + other.count + ')'
    ui.compareNumber.max = count
    ui.compareTotal.textContent = '/ ' + count
    ui.comparePrev.onclick = ()=>go(target-1)
    ui.compareNext.onclick = ()=>go(target+1)
    ui.compareNumber.onchange = ()=>go(ui.compareNumber.valueAsNumber-1)
    ui.compareNumber.onkeydown = e=>{ if (e.key === 'Enter') ui.compareNumber.blur() }
    ui.nextDiff.onclick = ()=>difference(1)
    ui.prevDiff.onclick = ()=>difference(-1)
    ui.showDiff.onchange = ui.diffStyle.onchange = render
    ui.showDiff.checked = true
    ui.diffStyle.disabled = false
    ui.diffStyle.value = 'outline'
    zoom(false)
    ui.compareZoom.onclick = ()=>zoom(!ui.comparePanes.classList.contains('enlarged'))
    ui.compareClose.onclick = ()=>dialog.close()
    const done = new Promise(resolve=>{ dialog.onclose = resolve })
    dialog.showModal()
    go(0)
    await done
  } finally {
    closed = true
    pair = null
    results.clear()
    left.onscroll = right.onscroll = null
    dialog.onclose = null
    setImage(ui.beforeImage,null)
    setImage(ui.afterImage,null)
    for (const node of dialog.querySelectorAll('button,input,select')) node.onclick = node.onchange = node.onkeydown = null
    await api.compareClose()
  }
}
