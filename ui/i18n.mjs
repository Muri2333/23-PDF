let strings = {}
const appKey = '23-pdf.language'
const own = key=>Object.hasOwn(strings,key)
export function t(key,values) {
  if (!key) return key
  const value = own(key) ? strings[key] : key
  return values ? value.replace(/\{(\w+)\}/g,(token,name)=>values[name] ?? token) : value
}
export function translateError(message) {
  const font = /^(.+) cannot encode this text\. Select a different font in Properties or undo the edit\.$/.exec(message)
  if (font) return t('{name} cannot encode this text. Select a different font in Properties or undo the edit.',{name:font[1]})
  const glyph = /^Selected font does not support (U\+[\dA-F]{4,6})\. Choose another font\.$/.exec(message)
  if (glyph) return t('Selected font does not support {code}. Choose another font.',{code:glyph[1]})
  return t(message)
}
function preference(key) {
  try { return localStorage.getItem(key) } catch { return null }
}
function remember(key,value) {
  try { localStorage.setItem(key,value) } catch {}
}

// Bind only the original static labels at startup, never text loaded from
// documents, file names, or values entered into an editor.
function bindStatic(root) {
  const bindings = []
  function bind(text,set) {
    const original = text.trim()
    const key = original.replace(/ \((?:Ctrl\+[^)]+|[VTH]|Page (?:Up|Down)|Del|Esc|Delete)\)$/,'')
    if (key && own(key)) bindings.push(()=>set(text.replace(key,()=>t(key))))
  }
  const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    bind(node.data,value=>{node.data = value})
  }
  const attrs = ['title','aria-label','placeholder','alt']
  for (const node of root.querySelectorAll('[title],[aria-label],[placeholder],[alt]')) {
    for (const attr of attrs) if (node.hasAttribute(attr)) {
      bind(node.getAttribute(attr),value=>node.setAttribute(attr,value))
    }
  }
  return ()=>{ for (const update of bindings) update() }
}

export function fitToolbar() {
  const toolbar = document.querySelector('nav')
  if (!toolbar.clientWidth) return
  toolbar.classList.remove('compact','icons')
  for (const style of ['compact','icons']) {
    if (toolbar.scrollWidth <= toolbar.clientWidth) break
    toolbar.classList.add(style)
  }
}

export async function setupLanguages(ui,api,refresh) {
  let revision = 0, updateStatic
  new ResizeObserver(fitToolbar).observe(document.querySelector('nav'),{box:'border-box'})
  document.fonts.addEventListener('loadingdone',fitToolbar)
  async function change(language) {
    const request = ++revision
    const {code,strings:catalog,languages} = await api.language(language)
    if (request !== revision) return
    strings = catalog
    if (!updateStatic) {
      updateStatic = bindStatic(document.body)
      for (const [locale,[name]] of Object.entries(languages)) ui.appLanguage.add(new Option(name,locale))
    }
    document.documentElement.lang = code
    ui.appLanguage.value = code
    updateStatic()
    refresh()
    fitToolbar()
  }
  await change(preference(appKey) || 'en')
  ui.appLanguage.onchange = ()=>{
    // Store the selection before IPC so even an immediate close keeps it.
    remember(appKey,ui.appLanguage.value)
    return change(ui.appLanguage.value)
  }
  // Dialog-specific labels are generated when the dialog opens. Don't mix
  // languages if a second editor changes the setting during an operation.
  function syncLanguage() {
    const dialog = document.querySelector('dialog[open]')
    if (dialog) return dialog.addEventListener('close',syncLanguage,{once:true})
    change(preference(appKey) || 'en')
  }
  window.addEventListener('storage',event=>{
    if (event.key === appKey) syncLanguage()
  })
}
