// PDF text runs do not carry paragraph boundaries. Only offer reflow for
// unambiguous, left-aligned rows sharing a font, a color and regular leading.
const face = ['font', 'originalFont', 'bold', 'italic']

function singleLine(item) {
  return item?.type === 'text' && item.text.trim() && !/[\r\n]/u.test(item.text)
    && !item.ocrCell && !(item.ocr && item.flowWidth)
    && item.size > 0 && item.w > 0 && item.h > 0
    && !/^\s*(?:[•‣▪◦–—-]|\d+[.)])\s/u.test(item.text)
}

// OCR fits each line to its own ink bounds. The resulting box tops vary
// with the characters on that line even when the baselines are regular.
const baseline = row => row.y + (row.baseline ?? row.size*.92)
const boxTop = row => row.y

function similarScanStyle(a,b) {
  if (Math.max(a.size,b.size) > Math.min(a.size,b.size)*1.25) return false
  if (a.color === b.color) return true
  // The sampled ink can differ slightly between adjacent areas of paper.
  const rgb = color => /^#[0-9a-f]{6}$/i.test(color)
  if (!rgb(a.color) || !rgb(b.color)) return false
  const channel = (color,i) => parseInt(color.slice(i,i+2),16)
  return [1,3,5].every(i => Math.abs(channel(a.color,i)-channel(b.color,i)) <= 24)
}

function hasBodyText(row) {
  // Short one- and two-word labels stacked in a form can look like prose.
  // Require a substantial line or a shorter line with multiple word gaps.
  return /\p{L}/u.test(row.text) && (row.w >= 9*row.size ||
    (row.w >= 6*row.size && /\S\s+\S+\s+\S/u.test(row.text)))
}

// Keep the recognizer's Japanese spacing at a soft line break, including
// punctuation. Do not rewrite intentional spaces inside an OCR line.
const japanese = /[\u3000-\u30ff\u3400-\u9fff\uff61-\uff9f]/u
function paragraphText(lines,scan) {
  const parts = lines.map(row => row.text.trim())
  if (!scan) return parts.join(' ')
  for (let i=0; i<parts.length-1; i++) {
    if (!japanese.test(parts[i].at(-1)) || !japanese.test(parts[i+1][0])) parts[i] += ' '
  }
  return parts.join('')
}

export function paragraphFor(items, selectedItem) {
  if (!singleLine(selectedItem)) return null
  const {size, x} = selectedItem
  const scan = selectedItem.ocr === true
  const position = scan ? baseline : boxTop
  const tolerance = scan ? Math.min(6, size*.35) : Math.min(1.5, size*.12)
  const column = items.filter(item => item.type === 'text' && Math.abs(item.x-x) <= tolerance)
    .sort((a,b) => position(a)-position(b))
  const at = column.findIndex(item => item === selectedItem || item.id === selectedItem.id)
  if (at === -1) return null

  // Keep incompatible runs in the sorted column as barriers. Never jump over
  // another style, a blank row, or two superimposed copies of the same text.
  function joins(i) {
    const a = column[i], b = column[i+1]
    if (!singleLine(a) || !singleLine(b)) return false
    if ((a.ocr === true) !== (b.ocr === true) || face.some(key => a[key] !== b[key])) return false
    const step = position(b)-position(a)
    if (scan) {
      const em = (a.size+b.size)/2
      return step >= em*.95 && step <= em*1.85 && similarScanStyle(a,b)
    }
    if (a.color !== b.color) return false
    if (Math.abs(a.size-size) > .01 || Math.abs(b.size-size) > .01) return false
    return step >= size && step <= size*1.6
  }
  let first = at, last = at
  while (joins(first-1)) first--
  while (joins(last)) last++
  if (first === last) return null

  // A smaller paragraph break can still fit within the normal range of
  // leading. Split at such a gap regardless of which line the user selected.
  // A single cramped pair of OCR boxes should not split every other row.
  // Use the lower median so a lone extra gap still splits a three-line group.
  let limit = Infinity
  const gaps = []
  for (let i=first; i<last; i++) {
    const gap = position(column[i+1])-position(column[i])
    if (scan) gaps.push(gap)
    else limit = Math.min(limit,gap*1.1)
  }
  if (scan) {
    gaps.sort((a,b)=>a-b)
    limit = gaps[Math.floor((gaps.length-1)/2)]*1.2
  }
  for (let i=first; i<last; i++) {
    if (position(column[i+1])-position(column[i]) <= limit) continue
    if (i < at) first = i+1
    else last = i
  }
  if (first === last) return null

  const lines = column.slice(first,last+1)
  const start = lines[0]
  if (scan) {
    // Reject gradual style drift and stacks of short labels or numbers
    // even when the recognizer did not identify a table.
    if (lines.some(row => !similarScanStyle(start,row))) return null
    if (!lines.some(hasBodyText)) return null
  }
  const left = start.x, top = start.y
  const span = position(lines.at(-1))-position(start)
  const bottom = scan ? top + span + start.size : lines.at(-1).y + size
  const width = lines.reduce((max,row) => Math.max(max,scan ? row.x+row.w-left : row.w),0)
  const right = left + width + (scan ? start.size*.12 : 0)
  const members = new Set(lines)
  // Reflow may use the full width on every row. Reject mixed runs and objects
  // occupying that space. Use the em box to exclude synthetic line padding.
  if (items.some(item => !members.has(item)
      && item.x < right && item.x+item.w > left
      && item.y < bottom && item.y + (item.type === 'image' ? item.h : Math.max(item.size,item.h-item.size*.2)) > top)) return null

  return {
    lines,
    text:paragraphText(lines,scan),
    width,
    lineHeight:span/(lines.length-1)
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
