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
