'use strict'

const { contextBridge, ipcRenderer, webUtils } = require('electron')

let theme = process.argv.includes('--pdf-theme=light') ? 'light' : 'dark'
let themeListener
ipcRenderer.on('pdf:theme', (_event, value) => {
  if (value !== 'light' && value !== 'dark') return
  theme = value
  themeListener?.(value)
})

async function invoke(operation, data) {
  const reply = await ipcRenderer.invoke('pdf:' + operation, data)
  if (!reply.ok) throw new Error(reply.error)
  return reply.value
}

contextBridge.exposeInMainWorld('pdf', {
  language: code => invoke('language',code),
  setTheme: mode => invoke('setTheme',mode),
  onTheme: listener => {
    themeListener = listener
    listener(theme)
  },
  startup: () => invoke('startup'),
  open: () => invoke('open'),
  append: () => invoke('append'),
  extract: options => invoke('extract', options),
  derive: options => invoke('derive', options),
  exportPages: options => invoke('exportPages', options),
  split: options => invoke('split', options),
  compareOpen: () => invoke('compareOpen'),
  comparePage: options => invoke('comparePage', options),
  compareClose: () => invoke('compareClose'),
  sample: () => invoke('sample'),
  blank: () => invoke('blank'),
  unsignedCopy: () => invoke('unsignedCopy'),
  closeDocument: () => invoke('closeDocument'),
  dropped: async file => {
    const filePath = webUtils.getPathForFile(file)
    if (!filePath) throw new Error('Drop a PDF file from your computer.')
    return invoke('drop', filePath)
  },
  inspect: page => invoke('inspect', page),
  render: options => invoke('render', options),
  addImage: () => invoke('image'),
  save: options => invoke('save', options),
  dirty: value => ipcRenderer.send('pdf:dirty', value === true)
})
