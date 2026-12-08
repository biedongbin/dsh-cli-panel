/**
 * Cross-session prompt search.
 *
 * Sessions are stored as zstd-compressed JSONL under `$DSH_HOME/sessions/<cwd>/<id>/`.
 * This scans the newest files, decompresses them and returns matching user
 * messages. It is deliberately bounded: newest `maxFiles` sessions, first
 * `limit` hits, at most `maxBytes` decompressed per file. A capped file is
 * returned with `truncated: true` on the result array; the route forwards that
 * flag in its JSON. `cwd` prefers the session metadata line and only falls back
 * to the old directory-name decoding when no metadata is present.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { join } from 'node:path'
// client.js owns the pure, DOM-free layer and publishes its registry on
// `globalThis` for Node. The Host half shares that one implementation instead
// of carrying a second copy of the reminder stripper: the regex it replaces
// backtracked quadratically on unclosed `<system-reminder>` tags.
import './client.js'

const REGISTRY = globalThis.__DSH_CLI_REGISTRY__
if (!REGISTRY || typeof REGISTRY.stripSystemReminders !== 'function') {
  throw new Error('search.js: client.js did not expose the pure registry')
}
const { stripSystemReminders } = REGISTRY

const SKIP = /inject|system|goal|cron|reminder|schedule|team|subagent|continuation/i

function textOf(data) {
  if (!data) return ''
  const blocks = Array.isArray(data.content) ? data.content : null
  if (blocks) {
    return blocks.map(block => (block && typeof block.text === 'string' ? block.text : '')).join(' ')
  }
  return typeof data.text === 'string' ? data.text : ''
}

function sessionFiles(root, maxFiles) {
  const found = []
  let dirs = []
  try {
    dirs = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())
  } catch {
    return found
  }
  for (const dir of dirs) {
    const cwd = dir.name
    const base = join(root, cwd)
    let sessions = []
    try {
      sessions = readdirSync(base, { withFileTypes: true }).filter(entry => entry.isDirectory())
    } catch {
      continue
    }
    for (const session of sessions) {
      const folder = join(base, session.name)
      for (const name of ['session.v4.jsonl.zstd', 'session.jsonl.zstd', 'session.jsonl', 'session.v4.jsonl']) {
        const path = join(folder, name)
        try {
          const stat = statSync(path)
          if (!stat.isFile()) continue
          found.push({ path, id: session.name, cwd, mtime: stat.mtimeMs })
          break
        } catch {
          // try the next candidate
        }
      }
    }
  }
  found.sort((left, right) => right.mtime - left.mtime)
  return found.slice(0, maxFiles)
}

const FRAME_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function decode(path, maxBytes) {
  const buffer = readFileSync(path)
  // Session logs concatenate one zstd frame per append, so a single
  // decompress call only yields the first append. Walk the frames instead.
  if (buffer.indexOf(FRAME_MAGIC) < 0) {
    if (buffer.length <= maxBytes) return { text: buffer.toString('utf8'), truncated: false }
    return { text: buffer.subarray(0, maxBytes).toString('utf8'), truncated: true }
  }
  const parts = []
  let bytes = 0
  let truncated = false
  let pos = 0
  while (pos < buffer.length) {
    const start = buffer.indexOf(FRAME_MAGIC, pos)
    if (start < 0) break
    const next = buffer.indexOf(FRAME_MAGIC, start + 4)
    const slice = buffer.subarray(start, next < 0 ? buffer.length : next)
    const remaining = maxBytes - bytes
    if (remaining <= 0) { truncated = true; break }
    try {
      // maxOutputLength prevents a single huge frame from allocating past the
      // cap before we can stop; ERR_BUFFER_TOO_LARGE means this frame crossed it.
      const output = zstdDecompressSync(slice, { maxOutputLength: remaining })
      parts.push(output.toString('utf8'))
      bytes += output.length
      pos = next < 0 ? buffer.length : next
    } catch (error) {
      if (error && error.code === 'ERR_BUFFER_TOO_LARGE') { truncated = true; break }
      // A corrupt/foreign frame: skip its magic and keep scanning, as before.
      pos = start + 4
    }
  }
  if (parts.length > 0) return { text: parts.join('\n'), truncated }
  return {
    text: buffer.subarray(0, maxBytes).toString('utf8'),
    truncated: truncated || buffer.length > maxBytes,
  }
}

function cwdFromDirectory(name) {
  return String(name || '').replace(/^--/, '').replace(/--$/, '').replace(/-/g, '/')
}

function cwdFromMetadata(text) {
  const end = text.indexOf('\n')
  const first = end < 0 ? text : text.slice(0, end)
  try {
    const meta = JSON.parse(first)
    if (meta && typeof meta.cwd === 'string' && meta.cwd !== '') return meta.cwd
  } catch {
    // Not a metadata line; use the directory fallback.
  }
  return ''
}

function finish(hits, truncated) {
  Object.defineProperty(hits, 'truncated', {
    value: truncated === true,
    enumerable: false,
    configurable: true,
  })
  return hits
}

/**
 * @param {string} query - substring to look for (case-insensitive).
 * @param {{limit?: number, maxFiles?: number, sinceDays?: number, maxBytes?: number, home?: string}} [options]
 * @returns {Array<{sessionId: string, cwd: string, text: string, seq: number}> & {truncated: boolean}}
 */
export function searchSessions(query, options = {}) {
  const needle = String(query || '').trim().toLowerCase()
  const limit = options.limit > 0 ? options.limit : 60
  const maxFiles = options.maxFiles > 0 ? options.maxFiles : 400
  const sinceDays = options.sinceDays > 0 ? options.sinceDays : 30
  const maxBytes = options.maxBytes > 0 ? options.maxBytes : 8 * 1024 * 1024
  const since = Date.now() - sinceDays * 24 * 60 * 60 * 1000
  const home = options.home || process.env.DSH_HOME || `${process.env.HOME || ''}/.dsh`
  const root = join(home, 'sessions')
  const hits = []
  let truncated = false
  for (const file of sessionFiles(root, maxFiles)) {
    if (file.mtime && file.mtime < since) continue
    let text = ''
    try {
      const decoded = decode(file.path, maxBytes)
      text = decoded.text
      if (decoded.truncated) truncated = true
    } catch {
      continue
    }
    const metaCwd = cwdFromMetadata(text)
    for (const line of text.split('\n')) {
      if (line === '' || line.indexOf('"user/message"') < 0) continue
      let event = null
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      const payload = event && event.data ? event.data : event
      // Some rows wrap the event one level deeper; payload is the inner event.
      const eventType = event && event.type ? event.type : payload && payload.type
      if (eventType !== 'user/message') continue
      const data = event.data || {}
      const source = String(data.source ?? data.origin ?? data.kind ?? '')
      if (SKIP.test(source)) continue
      const body = stripSystemReminders(textOf(data)).replace(/\s+/g, ' ').trim()
      if (body === '' || (needle !== '' && !body.toLowerCase().includes(needle))) continue
      hits.push({
        sessionId: file.id,
        cwd: metaCwd || cwdFromDirectory(file.cwd),
        text: body.slice(0, 140),
        seq: Number(event.seq || 0),
        at: event.at || event.timestamp || file.mtime || 0,
      })
      if (hits.length >= limit) return finish(hits, truncated)
      break
    }
  }
  return finish(hits, truncated)
}
