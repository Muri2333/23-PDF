'use strict'

const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow, dialog, Menu, session } = require('electron')
const { documentController } = require('./document.cjs')
const { localizeDialogs } = require('./languages.cjs')

const home = path.join(__dirname, '../ui/index.html')
const homeUrl = pathToFileURL(home).href
const messages = {
  ENOENT: 'The selected file or folder could not be found.',
  EACCES: 'Access was denied. Check the file permissions.',
  EPERM: 'Windows denied access. Close other apps using this file or choose a different file.',
  EBUSY: 'The file is in use. Close other apps using this file or choose a different file.',
  ENOSPC: 'There is not enough free disk space.'
}

const windows = new Set()

async function createWindow({ startupFile, copy } = {}) {
  const win = new BrowserWindow({
    width: 1440, height: 940, minWidth: 960, minHeight: 650,
    show: false, backgroundColor: '#101319', title: '23-PDF',
    icon: path.join(__dirname, '../assets/icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#15191f', symbolColor: '#c6d0d6', height: 46 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, spellcheck: false
    }
  })
  windows.add(win)
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())

  const trusted = event => !win.isDestroyed() && event.sender === contents &&
    event.senderFrame === contents.mainFrame && event.senderFrame.url === homeUrl
  const localized = localizeDialogs(dialog)
  const controller = documentController(app, win, localized.dialog, { startupFile, openWindow: createWindow })
  controller.actions.language = localized.language
  // Scope both request handlers and dirty state to this window. A renderer
  // cannot supply a window ID to read or modify a sibling document.
  for (const [name, action] of Object.entries(controller.actions)) {
    contents.ipc.handle('pdf:' + name, async (event, arg) => {
      if (!trusted(event)) return { ok: false, error: 'Invalid window.' }
      try { return { ok: true, value: await action(arg) } }
      catch (error) {
        return { ok: false, error: messages[error.code] || error.message || 'PDF operation failed.' }
      }
    })
  }

  let dirty = !!copy
  contents.ipc.on('pdf:dirty', (event, value) => {
    if (trusted(event) && typeof value === 'boolean') dirty = value
  })
  win.on('close', event => {
    if (controller.busy) return event.preventDefault()
    if (!dirty) return
    const choice = localized.dialog.showMessageBoxSync(win, {
      title: '23-PDF', type: 'warning', message: 'Discard unsaved changes?',
      detail: 'Choose Cancel to go back and save your PDF.',
      buttons: ['Cancel', 'Discard'], defaultId: 0, cancelId: 0, noLink: true
    })
    if (choice !== 1) event.preventDefault()
  })
  win.once('closed', () => {
    windows.delete(win)
    controller.close()
  })
  win.once('ready-to-show', () => win.show())
  try {
    // Verify the new snapshot before showing a window or reporting success.
    if (copy) await controller.prepareCopy(copy)
    await win.loadFile(home)
  } catch (error) {
    if (!win.isDestroyed()) win.destroy()
    throw error
  }
}

function start() {
  app.setAppUserModelId('com.23apps.pdf')
  Menu.setApplicationMenu(null)
  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }))
  const startupFile = process.argv.slice(app.isPackaged ? 1 : 2)
    .find(arg => !arg.startsWith('-') && path.extname(arg).toLowerCase() === '.pdf')
  return createWindow({ startupFile })
}

app.whenReady().then(start).catch(error => {
  dialog.showErrorBox('23-PDF', error.message)
  app.quit()
})
app.on('window-all-closed', () => app.quit())
