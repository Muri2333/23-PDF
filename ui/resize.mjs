const clamp = (value,min,max) => Math.max(min,Math.min(max,value))

export function setupResize(ui) {
  const workspace = ui.workspace
  const panels = [
    {element:ui.pages,label:'Resize Pages panel',min:114,max:420},
    {element:ui.props,label:'Resize Properties panel',min:206,max:560}
  ]
  let drag

  function remember(panel,value) {
    panel.preferred = value
    try { localStorage.setItem(panel.key,String(value ?? 'auto')) } catch {}
  }

  // Leave enough room to use the PDF viewport and its search controls. A
  // temporarily smaller window should never overwrite the preferred widths.
  function available() {
    return workspace.clientWidth - 370 - panels.reduce((sum,p)=>sum+p.handle.offsetWidth,0)
  }
  function limits() {
    const room = available()
    for (const panel of panels) {
      if (panel.element.hidden) continue
      const other = panels.find(p=>p !== panel)
      panel.limit = clamp(room-other.element.offsetWidth,panel.min,panel.max)
      panel.handle.setAttribute('aria-valuemax',panel.limit)
      panel.handle.setAttribute('aria-valuenow',panel.element.offsetWidth)
    }
  }
  function fit() {
    if (!workspace.clientWidth) return
    const visible = panels.filter(p=>!p.element.hidden)
    for (const p of visible) p.element.style.width = p.preferred ? p.preferred+'px' : ''
    const room = available() - visible.reduce((sum,p)=>sum+p.min,0)
    const extras = visible.map(p=>p.element.offsetWidth-p.min)
    const total = extras.reduce((sum,w)=>sum+w,0)
    if (total > room) visible.forEach((p,i)=>{
      p.element.style.width = p.min + Math.floor(extras[i]*Math.max(0,room)/total) + 'px'
    })
    limits()
  }
  function resize(panel,width) {
    panel.element.style.width = clamp(Math.round(width),panel.min,panel.limit)+'px'
    limits()
  }
  function reset(panel) {
    remember(panel,null)
    fit()
  }
  function stop(cancel) {
    if (!drag) return
    const {panel,id,start} = drag
    drag = null
    document.body.classList.remove('resizingPanel')
    if (panel.handle.hasPointerCapture(id)) panel.handle.releasePointerCapture(id)
    if (cancel) fit()
    else if (panel.element.offsetWidth !== start) remember(panel,panel.element.offsetWidth)
  }
  const observer = new MutationObserver(fit)
  for (const panel of panels) {
    const {element,label,min,max} = panel
    panel.key = '23-pdf.width.' + element.id
    try {
      const saved = Number(localStorage.getItem(panel.key))
      if (Number.isInteger(saved) && saved >= min && saved <= max) panel.preferred = saved
    } catch {}
    const handle = panel.handle = document.createElement('div')
    handle.id = element.id + 'Resize'
    handle.className = 'panelDivider'
    handle.title = 'Drag to resize · Double-click to reset'
    handle.tabIndex = 0
    handle.setAttribute('role','separator')
    handle.setAttribute('aria-label',label)
    handle.setAttribute('aria-controls',element.id)
    handle.setAttribute('aria-orientation','vertical')
    handle.setAttribute('aria-valuemin',min)
    element.insertAdjacentElement(element === ui.pages ? 'afterend' : 'beforebegin',handle)
    observer.observe(element,{attributes:true,attributeFilter:['hidden']})

    const direction = ()=>handle.getBoundingClientRect().left > element.getBoundingClientRect().left ? 1 : -1
    handle.onpointerdown = e=>{
      if (e.button !== 0 || drag) return
      e.preventDefault()
      drag = {panel,id:e.pointerId,x:e.clientX,start:element.offsetWidth,sign:direction()}
      handle.setPointerCapture(e.pointerId)
      document.body.classList.add('resizingPanel')
    }
    handle.onpointermove = e=>{
      if (drag?.id === e.pointerId) resize(panel,drag.start + drag.sign*(e.clientX-drag.x))
    }
    handle.onpointerup = e=>{ if (drag?.id === e.pointerId) stop(false) }
    handle.onpointercancel = handle.onlostpointercapture = e=>{ if (drag?.id === e.pointerId) stop(true) }
    handle.ondblclick = ()=>reset(panel)
    handle.onkeydown = e=>{
      if (drag || e.altKey || e.ctrlKey || e.metaKey) return
      if (!['ArrowLeft','ArrowRight','Home','End','Enter'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Enter') return reset(panel)
      const step = (e.key === 'ArrowLeft' ? -1 : 1) * direction() * (e.shiftKey ? 40 : 10)
      resize(panel,e.key === 'Home' ? min : e.key === 'End' ? panel.limit : element.offsetWidth+step)
      remember(panel,element.offsetWidth)
    }
  }
  window.addEventListener('keydown',e=>{
    if (!drag || e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    stop(true)
  },true)
  window.addEventListener('blur',()=>stop(true))
  new ResizeObserver(fit).observe(workspace)
  fit()
}
