const measure = document.createElement('canvas').getContext('2d')

// Use the rendered lines, including any paragraph wrapping. One hit area per
// line leaves the unused part of short lines available for panning.
function textLines(item,scale) {
  const family = item.useOriginal !== false && item.originalFamily
  const fonts = [family,item.font].filter(Boolean).map(name=>'"' + CSS.escape(name) + '"')
  const size = item.size * scale
  const step = (item.lineHeight || item.size * 1.2) * scale
  const font = (item.italic ? 'italic ' : '') + (item.bold ? 'bold ' : '') +
    size + 'px ' + [...fonts,'sans-serif'].join(', ')
  measure.font = font
  measure.fontKerning = 'none'
  const rows = item.text.split(/\r\n?|\n/)
  const widths = rows.map(row=>measure.measureText(row).width)
  const widest = widths.reduce((a,b)=>Math.max(a,b),0)
  // A flow width is a wrapping limit, not the width occupied by the text.
  const stretch = !item.flowWidth && widest && item.w > 0 ? item.w * scale / widest : 1
  const height = Math.min(step,size)
  const metrics = measure.measureText('Ag')
  const ascent = (height + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2
  const baseline = (item.y + (item.baseline ?? item.size * .92)) * scale
  const lines = []
  rows.forEach((text,index)=>{
    if (!text.trim() || !widths[index]) return
    lines.push({id:item.id,text,font,height,stretch,x:item.x*scale,baseline:baseline+index*step,ascent})
  })
  return lines
}

export function drawReaderText(layer,items,scale,found,selected) {
  const matches = new Set(found.map(result=>result.id))
  const fragment = document.createDocumentFragment()
  const lines = items.filter(item=>item.type === 'text' && item.text && item.size > 0)
    .flatMap(item=>textLines(item,scale))
  // PDF painting order can differ from reading order. Keep runs on a shared
  // baseline together so native selection follows the visible rows.
  const row = line=>Math.round(line.baseline / scale * 4)
  lines.sort((a,b)=>row(a)-row(b) || a.x-b.x)
  for (const line of lines) {
    const span = document.createElement('span')
    span.className = 'readText'
    span.classList.toggle('match',matches.has(line.id))
    span.classList.toggle('selected',line.id === selected)
    span.dataset.id = line.id
    span.textContent = line.text
    Object.assign(span.style,{
      left:line.x+'px',top:(line.baseline-line.ascent)+'px',
      font:line.font,fontKerning:'none',lineHeight:line.height+'px',transform:'scaleX('+line.stretch+')'
    })
    fragment.append(span)
  }
  layer.replaceChildren(fragment)
}
