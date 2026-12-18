// PDF text runs do not carry paragraph boundaries. Only offer reflow for
// unambiguous, left-aligned rows sharing a font, a color and regular leading.
const style = ['font', 'originalFont', 'bold', 'italic', 'color']

function singleLine(item) {
  return item?.type === 'text' && item.text.trim() && !/[\r\n]/u.test(item.text)
    && item.size > 0 && item.w > 0 && item.h > 0
    && !/^\s*(?:[•‣▪◦–—-]|\d+[.)])\s/u.test(item.text)
}

export function paragraphFor(items, selectedItem) {
  if (!singleLine(selectedItem)) return null
  const {size, x} = selectedItem
  const tolerance = Math.min(1.5, size * .12)
  const column = items.filter(item => item.type === 'text' && Math.abs(item.x-x) <= tolerance)
    .sort((a,b) => a.y-b.y)
  const at = column.findIndex(item => item === selectedItem || item.id === selectedItem.id)
  if (at === -1) return null

  // Keep incompatible runs in the sorted column as barriers. Never jump over
  // another style, a blank row, or two superimposed copies of the same text.
  function joins(i) {
    const a = column[i], b = column[i+1]
    if (!singleLine(a) || !singleLine(b)) return false
    if (style.some(key => a[key] !== b[key])) return false
    if (Math.abs(a.size-size) > .01 || Math.abs(b.size-size) > .01) return false
    const step = b.y-a.y
    return step >= size && step <= size*1.6
  }
  let first = at, last = at
  while (joins(first-1)) first--
  while (joins(last)) last++
  if (first === last) return null

  // A smaller paragraph break can still fit within the normal range of
  // leading. Split at such a gap regardless of which line the user selected.
  let spacing = Infinity
  for (let i=first; i<last; i++) spacing = Math.min(spacing, column[i+1].y-column[i].y)
  for (let i=first; i<last; i++) {
    if (column[i+1].y-column[i].y <= spacing*1.1) continue
    if (i < at) first = i+1
    else last = i
  }
  if (first === last) return null

  const lines = column.slice(first,last+1)
  const width = lines.reduce((max,row) => Math.max(max,row.w),0)
  const left = lines[0].x, top = lines[0].y, bottom = lines.at(-1).y + size
  const members = new Set(lines)
  // Reflow may use the full width on every row. Reject mixed runs and objects
  // occupying that space. Use the em box to exclude synthetic line padding.
  if (items.some(item => !members.has(item)
      && item.x < left+width && item.x+item.w > left
      && item.y < bottom && item.y + (item.type === 'image' ? item.h : Math.max(item.size,item.h-item.size*.2)) > top)) return null

  return {
    lines,
    text:lines.map(row => row.text.trim()).join(' '),
    width,
    lineHeight:(lines.at(-1).y-top)/(lines.length-1)
  }
}

const graphemes = new Intl.Segmenter(undefined, {granularity:'grapheme'})

// Keep explicit line breaks. At a soft wrap consume just one separator,
// never discard words or split a combining mark from its base character.
export function wrapText(text, width, measure) {
  if (!(width > 0) || !Number.isFinite(width)) return text
  function wrapLine(line) {
    if (!line || measure(line) <= width) return line
    const output = []
    let current = '', gap = ''
    for (const token of line.match(/[ \t]+|[^ \t]+/gu)) {
      if (/^[ \t]/u.test(token)) {
        gap = token
        continue
      }
      if (current && measure(current+gap+token) > width) {
        output.push(current)
        current = ''
        gap = gap.slice(1)
      }
      const word = gap+token
      gap = ''
      if (current || measure(word) <= width) {
        current += word
        continue
      }
      for (const {segment} of graphemes.segment(word)) {
        if (current && measure(current+segment) > width) {
          output.push(current)
          current = ''
        }
        current += segment
      }
    }
    output.push(current+gap)
    return output.join('\n')
  }
  return text.replace(/[^\r\n]+/gu,wrapLine)
}
