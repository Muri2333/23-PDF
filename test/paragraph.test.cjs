const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const path = require('node:path')
const {paragraphFor, wrapText} = require('../ui/paragraph.mjs')

function row(id,y,overrides = {}) {
  return {id,type:'text',text:'Words '+id,x:40,y,w:120,h:12,size:10,
    font:'Arial',originalFont:'Helvetica',bold:false,italic:false,color:'#111111',...overrides}
}

test('sample PDF keeps its four paragraphs separate in the two columns', () => {
  const root = path.join(__dirname,'..')
  const python = path.join(root,'.venv','Scripts','python.exe')
  const items = JSON.parse(execFileSync(python,['-B','-c',
    'import json, engine.objects as o, pypdfium2 as p; doc=p.PdfDocument("assets/example.pdf"); print(json.dumps(o.inspect_page(doc[0])))'
  ],{cwd:root,windowsHide:true,encoding:'utf8'}))
  const body = items.filter(item => item.size === 14.2)
  assert.equal(body.length,16)
  for (const [start,end] of [[0,5],[5,8],[8,12],[12,16]]) {
    const expected = body.slice(start,end)
    for (const item of expected) {
      const paragraph = paragraphFor(items,item)
      assert.deepEqual(paragraph.lines,expected)
      assert.equal(paragraph.lines[0],expected[0])
      assert.equal(paragraph.width,Math.max(...expected.map(line => line.w)))
      assert.ok(Math.abs(paragraph.lineHeight-18.7)<.001)
      assert.equal(paragraph.text,expected.map(line => line.text).join(' '))
    }
  }
  assert.equal(paragraphFor(items,items.find(item=>item.text==='Above the lake')),null)
})

test('sorts by page geometry, splitting at a small extra gap in the leading', () => {
  const a = row('a',0), b = row('b',12,{x:40.05})
  const c = row('c',27), d = row('d',39)
  const items = Object.freeze([c,b,d,a])
  assert.deepEqual(paragraphFor(items,b).lines,[a,b])
  assert.deepEqual(paragraphFor(items,c).lines,[c,d])
})

test('does not concatenate rows from different styles, columns, lists, or multiline edits', () => {
  const a = row('a',0)
  for (const change of [{x:175},{y:40},{y:4},{font:'Georgia'},{size:11},{originalFont:'Nimbus'},
    {bold:true},{italic:true},{color:'#222222'},{text:'• List'},{text:'1. List'},{text:'a\nb'},
    {text:'   '},{type:'image'}]) {
    assert.equal(paragraphFor([a,row('b',12,change)],a),null,JSON.stringify(change))
  }
  assert.equal(paragraphFor([a],null),null)
})

test('rejects occupied areas, duplicate layers and mixed text on one line', () => {
  const a = row('a',0), b = row('b',12,{w:42})
  for (const obstacle of [row('c',0),row('c',12,{x:100}),row('c',1,{x:112,type:'image'})]) {
    assert.equal(paragraphFor([a,b,obstacle],b),null)
  }
})

// OCR fits each recognized line independently. PDF inspection reports the
// synthetic top of the text box and its offset to the printed baseline.
function recognized(id,baseline,overrides = {}) {
  const size = overrides.size ?? 12
  return row(id,baseline-size*.92,{
    ocr:true,size,baseline:size*.92,h:size*1.2,lineHeight:size*1.2,
    originalFont:'ArialMT',w:208,...overrides
  })
}

test('every line of the scanned report selects the same complete paragraph', () => {
  // Rounded PDFium measurements from test/ocr_samples.py's BODY scan.
  const lines = [
    [34.57,53.13,16.29,14.99,341.6,'Please review the enclosed report before Friday.'],
    [33.71,75.71,16.29,14.99,337.73,'The first delivery will arrive on the morning train.'],
    [34.00,98.62,15.98,14.70,323.17,'Contact the office if the date needs to change.'],
    [34.57,121.13,16.29,14.99,319.26,'Keep this document for your monthly records.']
  ].map(([x,y,size,baseline,w,text],i) =>
    recognized('t'+i,y+baseline,{x,y,size,baseline,w,text,color:'#142638'}))
  for (const selected of lines) {
    const result = paragraphFor(lines,selected)
    assert.deepEqual(result?.lines,lines)
    assert.equal(result.text,lines.map(item=>item.text).join(' '))
    assert.ok(Math.abs(result.lineHeight-68/3)<.001)
  }
})

test('uses OCR baselines despite noisy fitted sizes, ink and left bearings', () => {
  const a = recognized('a',30,{text:'A printed sentence that continues'})
  const b = recognized('b',46.5,{text:'across several scanned lines',size:10.7,x:42.6,color:'#1b1718'})
  const c = recognized('c',61,{text:'with a short ending.',size:12.9,x:39.5,w:100,color:'#090d10'})
  const items = Object.freeze([c,a,b].map(Object.freeze))
  for (const selected of items) {
    const result = paragraphFor(items,selected)
    assert.deepEqual(result?.lines,[a,b,c])
    assert.equal(result.lineHeight,15.5)
    assert.equal(result.width,b.x+b.w-a.x)
    assert.equal(result.text,'A printed sentence that continues across several scanned lines with a short ending.')
  }
  const digital = items.map(({ocr,...rest})=>rest)
  for (const item of digital) assert.equal(paragraphFor(digital,item),null)
})

test('keeps scanned paragraphs in separate columns and splits extra leading', () => {
  const left = [20,35,50,70,85].map((baseline,i)=>recognized('l'+i,baseline,{x:40+i%2}))
  const right = left.map(item=>({...item,id:'r'+item.id,x:item.x+234}))
  const items = [...right,...left].reverse()
  for (const column of [left,right]) {
    for (const [i,item] of column.entries()) {
      assert.deepEqual(paragraphFor(items,item)?.lines,i<3 ? column.slice(0,3) : column.slice(3))
    }
  }
})

test('does not add spaces between Japanese OCR lines or remove existing spaces', () => {
  const face = {font:'BIZ UDGothic',originalFont:'BIZUDGothic'}
  const a = recognized('a',30,{...face,text:'明日の 会議は午前九時に'})
  const b = recognized('b',45,{...face,text:'始まります。'})
  assert.equal(paragraphFor([a,b],b).text,'明日の 会議は午前九時に始まります。')
})

test('does not reflow OCR table cells, isolated labels, existing paragraphs or incompatible lines', () => {
  const a = recognized('a',30)
  for (const change of [{ocrCell:true},{ocr:false},{flowWidth:210},{x:48},{size:17},{font:'Georgia'},
    {originalFont:'Georgia-Bold'},{bold:true},{italic:true},{color:'#a23333'},{text:'2. Next step'}]) {
    const b = recognized('b',45,change)
    for (const selected of [a,b]) assert.equal(paragraphFor([a,b],selected),null,JSON.stringify(change))
  }
  const cells = [30,45,60].flatMap((baseline,i)=>[
    recognized('name'+i,baseline,{text:'Total',w:27}),
    recognized('price'+i,baseline,{text:'120.00',x:120,w:32})
  ])
  for (const item of cells) assert.equal(paragraphFor(cells,item),null)
  const labels = ['Invoice number','Delivery details','Printed copy','Original document']
    .map((text,i)=>recognized('label'+i,30+i*15,{text,w:96}))
  for (const item of labels) assert.equal(paragraphFor(labels,item),null)
})

test('rejects an OCR reflow area occupied by a fragment, duplicate or image', () => {
  const a = recognized('a',30), b = recognized('b',45,{x:42,w:85})
  for (const obstacle of [recognized('c',30),recognized('c',45,{x:140,ocrCell:true}),
    recognized('c',46,{x:145,type:'image'}),recognized('c',37)]) {
    assert.equal(paragraphFor([a,b,obstacle],b),null)
  }
})

test('wraps measured words, preserving explicit breaks, blank lines and Turkish letters', () => {
  const measure = text => [...text].reduce((sum,ch)=>sum+(ch==='W'?2:1),0)
  assert.equal(wrapText('İzmir gölü\n\nA W 3\r\nAnkara\n',5,measure),'İzmir\ngölü\n\nA W\n3\r\nAnkar\na\n')
  assert.equal(wrapText('a  b',3,measure),'a\n b')
  assert.equal(wrapText('  abc  def \n',30,measure),'  abc  def \n')
  assert.equal(wrapText('W',1,measure),'W')
  assert.equal(wrapText('abc',0,measure),'abc')
})

test('long words wrap on grapheme boundaries even when one cluster exceeds the width', () => {
  const word = 'G\u0306ı👩‍💻🇨🇭'
  const wrapped = wrapText(word,1,s=>s.length)
  assert.equal(wrapped,'G\u0306\nı\n👩‍💻\n🇨🇭')
  assert.equal(wrapped.replaceAll('\n',''),word)
})
