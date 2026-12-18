'use strict'

const fs = require('node:fs/promises')

// electron-builder 26.18 uses root filenames as WiX identifiers. A hyphen
// is valid in the Vulkan DLL name but invalid in the WiX File Id.
module.exports = async function msiProjectCreated(projectFile) {
  const xml = await fs.readFile(projectFile,'utf8')
  const fixed = xml.replace(' Id="vulkan-1.dll_f"', ' Id="vulkan_1.dll_f"')
  if (fixed !== xml) await fs.writeFile(projectFile,fixed)
}
