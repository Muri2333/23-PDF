'use strict'

const path = require('node:path')
const { spawn } = require('node:child_process')

// Only the internal window-to-window transfer carries PDF bytes. Its extra
// allowance covers the base64 encoding of a 256 MiB PDF plus the JSON envelope.
const snapshotLimit = Math.ceil(256 * 1024 * 1024 / 3) * 4 + 1024

// One worker owns each window's immutable inputs. Dispatch one request at a time
// so a backlog of thumbnails cannot start the timeout for a later save.
function createEngine(packaged) {
  const root = packaged ? process.resourcesPath : path.resolve(__dirname, '..')
  const executable = packaged
    ? path.join(root, 'engine', 'pdf-worker.exe')
    : path.join(root, '.venv', 'Scripts', 'python.exe')
  const args = packaged ? [] : ['-u', path.join(root, 'engine', 'worker.py')]
  const child = spawn(executable, args, {
    cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  })

  let sequence = 0
  let failure = null
  let active = null
  let buffer = ''
  const queue = []
  const stopped = 'The PDF engine stopped. Try Save As to recover your edits.'

  function close(message = 'The document has been closed.') {
    if (failure) return
    failure = new Error(message)
    if (active) {
      clearTimeout(active.timer)
      active.reject(failure)
      active = null
    }
    for (const job of queue.splice(0)) job.reject(failure)
    if (child.pid && child.exitCode === null) child.kill()
  }

  async function dispatch() {
    if (failure || active || !queue.length) return
    const job = active = queue.shift()
    // Re-check the save destination after any queued previews finish.
    try {
      if (job.beforeWrite) await job.beforeWrite()
    } catch (error) {
      job.reject(error)
      active = null
      return dispatch()
    }
    if (failure) return
    job.timer = setTimeout(() => close('The PDF engine timed out. Try Save As to recover your edits.'),
      job.timeout)
    child.stdin.write(job.line, 'utf8')
    job.line = null
  }

  child.on('error', () => close('Could not start the PDF engine. Check the 23-PDF installation.'))
  child.on('close', () => close(stopped))
  child.stdin.on('error', () => close(stopped))
  child.stdout.on('error', () => close(stopped))
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    if (failure) return
    buffer += chunk
    const limit = active?.op === 'extract' ? snapshotLimit : 128 * 1024 * 1024
    if (buffer.length > limit) return close('The PDF engine response is too large.')
    if (!chunk.endsWith('\n')) return
    let reply
    try {
      reply = JSON.parse(buffer)
    } catch {
      return close(stopped)
    }
    buffer = ''
    if (!active || active.id !== reply?.id || typeof reply.ok !== 'boolean') return close(stopped)
    clearTimeout(active.timer)
    if (reply.ok) active.resolve(reply.result)
    else active.reject(new Error(typeof reply.error === 'string' ? reply.error : 'PDF operation failed.'))
    active = null
    dispatch()
  })

  function request(op, data = {}, beforeWrite) {
    return new Promise((resolve, reject) => {
      if (failure) return reject(failure)
      if (queue.length >= 256) return reject(new Error('Too many pending PDF operations. Try again in a moment.'))
      const id = ++sequence
      const line = JSON.stringify({ id, op, ...data }) + '\n'
      if (line.length > (op === 'openBytes' ? snapshotLimit : 4000000)) {
        return reject(new Error('There are too many edits for a single operation.'))
      }
      const timeout = op === 'derive' && data.kind === 'ocr' ? 600000 :
        ['save', 'extract', 'openBytes', 'append', 'derive', 'export'].includes(op) ? 180000 : 90000
      queue.push({ id, op, line, resolve, reject, beforeWrite, timeout })
      dispatch()
    })
  }
  return { request, close, get failed() { return !!failure } }
}

module.exports = { createEngine }
