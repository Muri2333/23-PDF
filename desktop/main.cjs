'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow, dialog, Menu, nativeTheme, session } = require('electron')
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
const themes = {
  dark: {backgroundColor:'#101319',titleBarOverlay:{color:'#15191f',symbolColor:'#c6d0d6',height:46}},
  light: {backgroundColor:'#e8eef3',titleBarOverlay:{color:'#f5f8fa',symbolColor:'#263b47',height:46}}
}
const themeFile = () => path.join(app.getPath('userData'), 'theme.txt')

function setTheme(mode) {
  if (mode !== 'light' && mode !== 'dark') throw new Error('Could not complete the operation.')
  // Save before switching so a failed write leaves every window in sync.
  fs.writeFileSync(themeFile(), mode, 'utf8')
  nativeTheme.themeSource = mode
  const {backgroundColor,titleBarOverlay} = themes[mode]
  for (const win of windows) {
    if (win.isDestroyed()) continue
    win.setBackgroundColor(backgroundColor)
    win.setTitleBarOverlay(titleBarOverlay)
    win.webContents.send('pdf:theme', mode)
  }
}

async function createWindow({ startupFile, copy } = {}) {
  const win = new BrowserWindow({
    width: 1440, height: 940, minWidth: 960, minHeight: 650,
    show: false, title: '23-PDF',
    icon: path.join(__dirname, '../assets/icon.ico'),
    titleBarStyle: 'hidden',
    ...themes[nativeTheme.themeSource],
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: ['--pdf-theme=' + nativeTheme.themeSource],
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, spellcheck: false
    }
  })
  windows.add(win)
  const contents = win.webContents
  // A reload can reuse the original renderer arguments after a theme change.
  contents.on('dom-ready', () => contents.send('pdf:theme', nativeTheme.themeSource))
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())

  const trusted = event => !win.isDestroyed() && event.sender === contents &&
    event.senderFrame === contents.mainFrame && event.senderFrame.url === homeUrl
  const localized = localizeDialogs(dialog)
  const controller = documentController(app, win, localized.dialog, { startupFile, openWindow: createWindow })
  controller.actions.language = localized.language
  controller.actions.setTheme = setTheme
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
  // Set the browser and title bar palette before the first window paints.
  let theme = 'dark'
  try {
    if (fs.readFileSync(themeFile(),'utf8').trim() === 'light') theme = 'light'
  } catch { /* First launch or an unavailable preference. */ }
  nativeTheme.themeSource = theme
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
