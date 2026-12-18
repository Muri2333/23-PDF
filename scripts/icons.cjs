const fs = require('node:fs')
const lib = require('lucide')
const html = fs.readFileSync('ui/index.html', 'utf8')
const organizer = ['LayoutGrid','RotateCcw','RotateCw','Crop','FileOutput','Scissors','ScanText','ListPlus',
  'CheckCheck','ArrowLeft','Ellipsis','CopyPlus','Trash2','Undo2','Redo2','ChevronDown','FilePlus2','Files','Minus','Plus']
const symbols = [...new Set([...html.matchAll(/data-icon="(\w+)"/g)].map(m => m[1]).concat(organizer))].map(name => {
  if (!lib[name]) throw Error('Unknown icon: ' + name)
  const nodes = lib[name].map(([tag, attrs]) =>
    '<' + tag + ' ' + Object.entries(attrs).map(([k,v]) => k + '="' + v + '"').join(' ') + '/>')
  return '<symbol id="' + name + '" viewBox="0 0 24 24">' + nodes.join('') + '</symbol>'
})
fs.writeFileSync('ui/icons.svg', '<svg xmlns="http://www.w3.org/2000/svg">' + symbols.join('\n') + '</svg>')
fs.copyFileSync('node_modules/lucide/LICENSE','ui/lucide-LICENSE')
