const {test} = require('node:test')
const assert = require('node:assert/strict')
const {DocumentModel,movePages} = require('../ui/document.mjs')

test('only embedded page-sized images stay fixed, even behind OCR text',()=>{
  const model = new DocumentModel({count:1})
  const scan = {type:'image',id:'i0',x:54,y:14,w:514,h:730}
  const full = {...scan,id:'i1',x:-5,y:-15,w:630,h:820}
  const partial = {...full,id:'i2',x:180}
  const banner = {...full,id:'i3',h:255}
  const text = {type:'text',id:'t4',text:'Recognized line'}
  const details = {width:612,height:792,objects:[scan,full,partial,banner,text]}
  model.registerPage(0,details)
  assert.deepEqual(model.objects(0),[partial,banner,text])
  assert.equal(model.update(0,{...scan,x:80}),false)
  assert.equal(model.update(0,{id:full.id,deleted:true}),false)
  assert.equal(model.dirty(),false)
  assert.deepEqual(model.output().edits,[])
  assert.ok(model.update(0,{...text,text:'Edited line'}))
  assert.ok(model.update(0,{...full,id:banner.id}))
  assert.ok(model.update(0,{...scan,id:'new-photo',assetId:'added'}))
  assert.deepEqual(model.objects(0).map(obj=>obj.id),['i2','i3','t4','new-photo'])
  assert.deepEqual(model.output().edits.map(edit=>edit.id),['t4','i3','new-photo'])
  assert.equal(details.objects.length,5)
})

test('drag destinations are gaps in the visible order and retain selection order', () => {
  const order = Object.freeze([4,0,5,1,3,2])
  const selection = new Set([3,0])
  assert.deepEqual(movePages(order,selection,0),[0,3,4,5,1,2])
  assert.deepEqual(movePages(order,selection,3),[4,5,0,3,1,2])
  assert.deepEqual(movePages(order,selection,6),[4,5,1,2,0,3])
  assert.deepEqual(movePages(order,[0,5],2),order)
  assert.deepEqual(movePages(order,[0,5],'bottom'),[4,1,3,2,0,5])
  assert.deepEqual(movePages(order,[3,2],'top'),[3,2,4,0,5,1])
})

test('move each selected run one step without crossing an edge', () => {
  const order = [0,1,2,3,4,5,6]
  const ids = [0,2,3,5,6]
  assert.deepEqual(movePages(order,ids,'up'),[0,2,3,1,5,6,4])
  assert.deepEqual(movePages(order,ids,'down'),[1,0,4,2,3,5,6])
  assert.deepEqual(movePages(order,ids,'remove'),[1,4])
  assert.deepEqual(movePages(order,order,'remove'),order)
})

test('removed changes stay available for undo but are excluded from output and dirty checks', () => {
  const model = new DocumentModel({count:2})
  const first = {page:0,ids:[0]}, extra = {page:2,ids:[2]}
  const item = {id:'t1',type:'text',text:'Before'}
  model.pages.set(2,{objects:[item]})
  model.arrange([0,1,2],first,extra)
  model.update(2,{...item,text:'After'})
  model.arrange([2,0,1],extra,extra)
  assert.deepEqual(model.output([0,1]),{order:[0,1],edits:[]})
  assert.equal(model.output().edits[0].page,2)
  assert.equal(model.dirty(),true)
  model.arrange([0,1],extra,first)
  assert.equal(model.dirty(),false)
  assert.deepEqual(model.output().edits,[])
  assert.deepEqual(model.travel(true),{...extra,order:[2,0,1]})
  assert.equal(model.objects(2)[0].text,'After')
  model.markSaved()
  assert.equal(model.dirty(),false)
  model.travel(true)
  model.travel(true)
  assert.equal(model.objects(2)[0].text,'Before')
  model.travel(false)
  model.travel(false)
  assert.equal(model.dirty(),false)
  model.travel(false)
  assert.equal(model.dirty(),true)
  assert.deepEqual(model.output().order,[0,1])
})

test('new imports after undo can have gaps in physical page IDs', () => {
  const model = new DocumentModel({count:1})
  const first = {page:0,ids:[0]}
  assert.equal(model.arrange([],first,first),false)
  assert.equal(model.arrange([0],first,first),false)
  model.arrange([0,1,2],first,{page:1,ids:[1]})
  model.travel(true)
  model.arrange([0,3],first,{page:3,ids:[3]})
  assert.equal(model.travel(false),null)
  assert.deepEqual(model.output(),{order:[0,3],edits:[]})
  assert.equal(new DocumentModel({count:1,readOnly:'Protected'}).arrange([0,1],first,first),false)
})
