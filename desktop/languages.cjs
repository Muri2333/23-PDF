'use strict'

// The locale allowlist also defines the models required by the offline engine.
const languages = {
  en: ['English', 'eng'], tr: ['Türkçe', 'tur'], de: ['Deutsch', 'deu'],
  es: ['Español', 'spa'], fr: ['Français', 'fra'], it: ['Italiano', 'ita'],
  nl: ['Nederlands', 'nld'], pl: ['Polski', 'pol'], pt: ['Português', 'por'],
  ru: ['Русский', 'rus'], ja: ['日本語', 'jpn']
}

function localizeDialogs(native) {
  let strings = require('../ui/locales/en.json')
  const translate = key=>Object.hasOwn(strings,key) ? strings[key] : key
  const dialog = {}
  for (const method of ['showSaveDialog','showOpenDialog','showMessageBox','showMessageBoxSync']) {
    dialog[method] = (win,options)=>{
      const copy = {...options}
      for (const key of ['title','message','detail']) {
        if (options[key]) copy[key] = options[key] === '23-PDF · Signed PDF'
          ? '23-PDF · ' + translate('Signed PDF') : translate(options[key])
      }
      if (copy.buttons) copy.buttons = copy.buttons.map(translate)
      if (copy.filters) copy.filters = copy.filters.map(f=>({...f,name:translate(f.name)}))
      return native[method](win,copy)
    }
  }
  function language(code) {
    if (typeof code !== 'string' || !Object.hasOwn(languages,code)) code = 'en'
    strings = require('../ui/locales/' + code + '.json')
    return {code,strings,languages}
  }
  return {dialog,language}
}

module.exports = {localizeDialogs,languages}
