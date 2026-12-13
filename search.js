/**
 * Cross-session prompt search.
 *
 * Sessions are stored as zstd-compressed JSONL under `$DSH_HOME/sessions/<cwd>/<id>/`.
 * This scans the newest files, decompresses them and returns matching user
 * messages. It is deliberately bounded: newest `maxFiles` sessions, up to
 * `perSession` hits each (newest first), at most `limit` hits in total and at
 * most `maxBytes` decompressed per file. A capped file is returned with
 * `truncated: true` on the result array; the route forwards that flag in its
 * JSON. `cwd` prefers the session metadata line and only falls back to the old
 * directory-name decoding when no metadata is present.
 *
 * Every hit carries `sourceKind` (`data.source.kind`, or null when the log has
 * no structured source). The client uses it to decide whether a hit is a human
 * prompt or a host injection; returning several hits per session is what lets
 * the client fall through an injected newest hit to the real prompt behind it.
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

/** The modern `user/message` source is `{ kind, … }`; older logs use a bare string. */
function sourceKindOf(data) {
  const source = data && data.source
  if (!source || typeof source !== 'object') return null
  return typeof source.kind === 'string' ? source.kind : null
}

/**
 * The pre-`{ kind }` shape, kept so old logs are still filtered. `origin` and
 * `kind` were the other places those logs put the marker. The value is only
 * read when it is a bare string: a modern object source yields '' here and is
 * never mistaken for an injection string (the old stringification turned it
 * into `[object Object]`, which never matched).
 */
function legacySourceOf(data) {
  if (!data || typeof data !== 'object') return ''
  const source = data.source ?? data.origin ?? data.kind
  return typeof source === 'string' ? source : ''
}

function textOf(data) {
  if (!data) return { text: '', imageCount: 0 }
  const blocks = Array.isArray(data.content) ? data.content : null
  if (blocks) {
    let imageCount = 0
    const text = blocks.map(block => {
      if (block && block.type === 'image') { imageCount += 1; return '' }
      return block && typeof block.text === 'string' ? block.text : ''
    }).join(' ')
    return { text, imageCount }
  }
  return { text: typeof data.text === 'string' ? data.text : '', imageCount: 0 }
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

/** Yield the event loop when one frame loop has held it for a slice. */
const TICK_MS = 6
const tick = () => new Promise(resolve => setImmediate(resolve))

async function decode(path, maxBytes, shouldAbort) {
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
  let sliceStarted = performance.now()
  while (pos < buffer.length) {
    // Time-slice the frame loop: a single 8MB session log can hold hundreds of
    // frames, and decompressing all of them back-to-back blocks the Host.
    if (performance.now() - sliceStarted >= TICK_MS) {
      await tick()
      sliceStarted = performance.now()
      if (typeof shouldAbort === 'function' && shouldAbort() === true) return { text: parts.join('\n'), truncated: true, aborted: true }
    }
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
 * @param {{limit?: number, perSession?: number, maxFiles?: number, sinceDays?: number, maxBytes?: number, home?: string}} [options]
 * @returns {Array<{sessionId: string, cwd: string, text: string, seq: number, at: number, sourceKind: string|null}> & {truncated: boolean}}
 */
export async function searchSessions(query, options = {}) {
  const needle = String(query || '').trim().toLowerCase()
  const limit = options.limit > 0 ? options.limit : 60
  // A few hits per session, newest first: the newest may be an injected
  // notice the client has to skip to reach the real prompt behind it.
  const perSession = options.perSession > 0 ? Math.max(1, Math.min(5, Math.floor(options.perSession))) : 3
  const maxFiles = options.maxFiles > 0 ? options.maxFiles : 400
  const sinceDays = options.sinceDays > 0 ? options.sinceDays : 30
  const maxBytes = options.maxBytes > 0 ? options.maxBytes : 8 * 1024 * 1024
  const since = Date.now() - sinceDays * 24 * 60 * 60 * 1000
  const home = options.home || process.env.DSH_HOME || `${process.env.HOME || ''}/.dsh`
  const root = join(home, 'sessions')
  const hits = []
  let truncated = false
  const shouldAbort = typeof options.shouldAbort === 'function' ? options.shouldAbort : null
  for (const file of sessionFiles(root, maxFiles)) {
    if (file.mtime && file.mtime < since) continue
    if (shouldAbort !== null && shouldAbort() === true) return finish(hits, truncated)
    let text = ''
    try {
      const decoded = await decode(file.path, maxBytes, shouldAbort)
      text = decoded.text
      if (decoded.truncated) truncated = true
      if (decoded.aborted === true) return finish(hits, truncated)
    } catch {
      continue
    }
    // Yield once before the line scan too: a large decoded log can be tens of
    // MB of text and JSON.parse per line is the other blocking segment.
    await tick()
    if (shouldAbort !== null && shouldAbort() === true) return finish(hits, truncated)
    const metaCwd = cwdFromMetadata(text)
    const found = []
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
      if (SKIP.test(legacySourceOf(data))) continue
      const sourceKind = sourceKindOf(data)
      const parsed = textOf(data)
      const body = stripSystemReminders(parsed.text).replace(/\s+/g, ' ').trim()
      if (body === '' || (needle !== '' && !body.toLowerCase().includes(needle))) continue
      found.push({
        sessionId: file.id,
        cwd: metaCwd || cwdFromDirectory(file.cwd),
        text: body.slice(0, 140),
        // The text-only route hides every attachment; the count is what lets
        // the history row say "2 images" without the bytes.
        imageCount: parsed.imageCount,
        seq: Number(event.seq || 0),
        at: event.at || event.timestamp || file.mtime || 0,
        sourceKind,
      })
      // Log append order is chronological; keep only the newest N.
      if (found.length > perSession) found.shift()
    }
    // Newest first within the session, then the next (older) session.
    for (let index = found.length - 1; index >= 0; index -= 1) {
      hits.push(found[index])
      if (hits.length >= limit) return finish(hits, truncated)
    }
  }
  return finish(hits, truncated)
}
