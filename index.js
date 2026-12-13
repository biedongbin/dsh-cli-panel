/**
 * Host half of the `dsh-cli-panel` bundle.
 *
 * The terminal panel lives in the Client half. This half registers the
 * `dsh-cli-probe` liveness command and ten exact HTTP routes: search,
 * attachment, commands, file preview, skill catalog, plus five local shell
 * routes (`!command`): state, enable, run, stream and kill. The routes share
 * one table and one registration wrapper; the handlers keep their original
 * paths, status codes and payload shapes.
 *
 * The shell channel never touches the host configuration: the on/off switch
 * lives in this bundle's own state file, and command output only exists in the
 * in-memory job buffer that the SSE stream drains. It is not logged and never
 * enters a conversation.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { searchSessions } from './search.js'

/** The three host services this half uses. */
export const inject = ['commands', 'skills', 'webServer']

const PROBE_FILE = '/tmp/dsh-cli-probe.log'
const CATALOG_PATH = '/api/dsh-cli/catalog'
const FILE_PATH = '/api/dsh-cli/file'
const SEARCH_PATH = '/api/dsh-cli/search'
const COMMANDS_PATH = '/api/dsh-cli/commands'
const ATTACH_PATH = '/api/dsh-cli/attachment'
const SHELL_PATH = '/api/dsh-cli/shell'
const SHELL_STATE_PATH = '/api/dsh-cli/shell/state'
const SHELL_ENABLE_PATH = '/api/dsh-cli/shell/enable'
const SHELL_STREAM_PATH = '/api/dsh-cli/shell/stream'
const SHELL_KILL_PATH = '/api/dsh-cli/shell/kill'
const FILE_LIMIT = 256 * 1024
/** Attachments stream whole files; keep the same idea as FILE_LIMIT with a
 *  larger, image-sized ceiling (413 above it, never a truncated image). */
const ATTACH_LIMIT = 8 * 1024 * 1024

// --------------------------------------------------------------- admission
/**
 * Exact routes are dispatched by the Host web server without its own
 * authentication gate, so every route here runs the same fence first. The
 * real check is reused from the Host's `connection` service: its `admit()`
 * applies the Host/Origin/sec-fetch-site fence and requires the browser's
 * signed session cookie. When that service is unavailable we fail closed.
 */
let admitRequest = () => 503

function installAdmission(ctx) {
  // The connection service may inject after this plugin activates, so resolve
  // it per request instead of capturing `undefined` once.
  admitRequest = request => {
    try {
      const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
      if (!connection || typeof connection.admit !== 'function') return 503
      const admission = connection.admit(request)
      if (admission && typeof admission === 'object' && 'rejection' in admission) {
        return admission.rejection === 401 ? 401 : 403
      }
      return 0
    } catch {
      return 503
    }
  }
}

/** @returns true when the response was already written (request refused). */
function guard(request, response) {
  const rejection = admitRequest(request)
  if (rejection === 0) return false
  const body = JSON.stringify({ ok: false, error: rejection === 401 ? 'authentication required' : 'forbidden' })
  response.writeHead(rejection, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body)),
  })
  response.end(body)
  return true
}

function sendUnsupportedMedia(response, allow) {
  response.writeHead(415, { 'content-type': 'application/json; charset=utf-8', allow })
  response.end(JSON.stringify({ ok: false, error: 'content-type must be application/json' }))
}

/** POST routes must declare JSON; anything else is a cross-form attempt. */
function guardJson(request, response) {
  if (request.method !== 'POST') return false
  const type = String((request.headers && request.headers['content-type']) || '')
  if (/^application\/json\b/i.test(type)) return false
  sendUnsupportedMedia(response, 'application/json')
  return true
}

/**
 * Sensitive paths never cross the file route, even inside the allow-listed
 * roots: credentials, keys and the harness home itself are out of scope.
 */
function isSensitivePath(real) {
  const home = process.env.HOME || ''
  const privateDirs = ['.dsh', '.ssh', '.gnupg', '.aws', '.config']
  for (const dir of privateDirs) {
    if (home && isWithin(join(home, dir), real)) return true
  }
  const name = real.split('/').pop() || ''
  if (name === '.env' || name.startsWith('.env.')) return true
  if (name === '.credentials.yaml' || name === '.netrc') return true
  if (/\.(pem|key|p12|pfx)$/i.test(name)) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519)/.test(name)) return true
  return false
}
const SHELL_CMD_LIMIT = 4000
const SHELL_BODY_LIMIT = 64 * 1024
const SHELL_OUTPUT_LIMIT = 1024 * 1024
const SHELL_TIMEOUT_MS = 300 * 1000
const SHELL_RETAIN_MS = 60 * 1000
const SHELL_MAX_JOBS = 32
const SHELL_KILL_GRACE_MS = 1000

/** Best-effort read of the global skill catalog. */
async function readSkills(ctx) {
  try {
    if (!ctx.skills || typeof ctx.skills.list !== 'function') return []
    const items = await ctx.skills.list()
    return (items || []).map(skill => ({
      name: String(skill.name || ''),
      description: String(skill.description || '').slice(0, 200),
    })).filter(skill => skill.name !== '')
  } catch {
    return []
  }
}

function realOrNull(path) {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** Roots a preview may read: $HOME, the current host/session cwd and /tmp. */
function allowedRoots() {
  const roots = []
  for (const candidate of [process.env.HOME || homedir(), process.cwd(), '/tmp']) {
    if (typeof candidate !== 'string' || candidate === '') continue
    const real = realOrNull(candidate)
    // Never let HOME/cwd == "/" turn the allow-list into the whole filesystem.
    if (real !== null && real !== '/' && !roots.includes(real)) roots.push(real)
  }
  return roots
}

function isWithin(root, target) {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function nameOf(path) {
  return basename(String(path || '')) || 'file'
}

// ------------------------------------------------------- shell state (switch)

/**
 * The bundle's own switch file. It deliberately mirrors the profile layout of
 * the host (`~/.dsh/profiles/<profile>/`) but stays a plugin-local file: the
 * host configuration is never read or written here.
 */
function shellStateFile() {
  const profileDir = process.env.DSH_PROFILE_DIR
  if (typeof profileDir === 'string' && profileDir.startsWith('/')) {
    return join(profileDir, 'dsh-cli.shell.json')
  }
  const profileRaw = process.env.DSH_PROFILE || ''
  const profile = /^[A-Za-z0-9._-]{1,64}$/.test(profileRaw) ? profileRaw : 'desktop'
  return join(homedir(), '.dsh', 'profiles', profile, 'dsh-cli.shell.json')
}

/** Fail-closed: missing, corrupt or unreadable state means "disabled". */
function readShellEnabled() {
  try {
    const parsed = JSON.parse(readFileSync(shellStateFile(), 'utf8'))
    return parsed !== null && typeof parsed === 'object' && parsed.enabled === true
  } catch {
    return false
  }
}

/** Writes the switch atomically enough for a boolean; false means fail-closed. */
function writeShellEnabled(enabled) {
  try {
    const file = shellStateFile()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ enabled: enabled === true }), 'utf8')
    return true
  } catch {
    return false
  }
}

// ------------------------------------------------------------ shell job pool

/** Live/finished shell jobs, bounded to SHELL_MAX_JOBS entries. */
const shellJobs = new Map()

function sendJson(response, code, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body)),
  })
  response.end(body)
}

function sendMethodOnly(response, allow) {
  response.writeHead(405, { allow })
  response.end()
}

/** `detached: true` makes the child a process-group leader, so -pid hits all. */
function killProcessGroup(child, signal) {
  if (!child || typeof child.pid !== 'number') return false
  try {
    process.kill(-child.pid, signal)
    return true
  } catch {
    try {
      return child.kill(signal)
    } catch {
      return false
    }
  }
}

function writeSse(response, entry) {
  if (response.writableEnded === true || response.destroyed === true) return
  try {
    response.write(`event: ${entry.event}\ndata: ${JSON.stringify(entry.data)}\n\n`)
  } catch {
    // The request 'close' handler owns the cleanup of a vanished client.
  }
}

function recordShellEvent(job, event, data) {
  const entry = { event, data }
  job.events.push(entry)
  for (const response of job.streams) writeSse(response, entry)
}

/** Appends decoded text under the 1 MiB cumulative cap, then stops pushing. */
function emitShellText(job, stream, text) {
  if (job.finished || job.truncated || text === '') return
  if (job.bytes + Buffer.byteLength(text) > SHELL_OUTPUT_LIMIT) {
    const allowed = Math.max(0, SHELL_OUTPUT_LIMIT - job.bytes)
    text = Buffer.from(text, 'utf8').subarray(0, allowed).toString('utf8')
    job.truncated = true
  }
  if (text === '') return
  job.bytes += Buffer.byteLength(text)
  recordShellEvent(job, 'chunk', { stream, text })
}

function finishShellJob(job, info) {
  if (job.finished) return
  // Flush the decoders before flipping `finished`, or the tail is dropped.
  for (const stream of ['stdout', 'stderr']) {
    if (job.truncated) break
    emitShellText(job, stream, job.decoders[stream].end())
  }
  job.finished = true
  job.ms = Date.now() - job.startedAt
  job.code = typeof info.code === 'number' ? info.code : null
  job.signal = info.signal || null
  if (job.timer) clearTimeout(job.timer)
  if (job.killTimer) clearTimeout(job.killTimer)
  job.timer = null
  job.killTimer = null
  if (info.errorMessage) {
    recordShellEvent(job, 'error', { message: info.errorMessage })
  }
  recordShellEvent(job, 'exit', {
    code: job.code,
    signal: job.signal,
    ms: job.ms,
    truncated: job.truncated === true,
  })
  for (const response of [...job.streams]) {
    try {
      response.end()
    } catch {
      // already gone
    }
  }
  job.streams.clear()
  // Finished jobs linger so a reconnecting SSE client can replay the result.
  job.gcTimer = setTimeout(() => {
    shellJobs.delete(job.id)
  }, SHELL_RETAIN_MS)
  job.gcTimer.unref?.()
}

function startShellJob(cwd, cmd) {
  const id = randomBytes(16).toString('hex')
  const child = spawn('/bin/bash', ['-lc', cmd], {
    cwd,
    env: { ...process.env },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const job = {
    id,
    cmd,
    cwd,
    child,
    startedAt: Date.now(),
    events: [],
    bytes: 0,
    truncated: false,
    finished: false,
    timedOut: false,
    code: null,
    signal: null,
    ms: 0,
    streams: new Set(),
    decoders: { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') },
    timer: null,
    killTimer: null,
    gcTimer: null,
  }
  shellJobs.set(id, job)
  // Bound the pool: drop the oldest job and kill it if it is still running.
  while (shellJobs.size > SHELL_MAX_JOBS) {
    const oldestId = shellJobs.keys().next().value
    const oldest = shellJobs.get(oldestId)
    shellJobs.delete(oldestId)
    if (!oldest) continue
    if (oldest.timer) clearTimeout(oldest.timer)
    if (oldest.killTimer) clearTimeout(oldest.killTimer)
    if (oldest.gcTimer) clearTimeout(oldest.gcTimer)
    if (!oldest.finished) killProcessGroup(oldest.child, 'SIGKILL')
  }
  job.timer = setTimeout(() => {
    if (job.finished) return
    job.timedOut = true
    killProcessGroup(child, 'SIGKILL')
  }, SHELL_TIMEOUT_MS)
  job.timer.unref?.()
  child.stdout?.on('data', buffer => emitShellText(job, 'stdout', job.decoders.stdout.write(buffer)))
  child.stderr?.on('data', buffer => emitShellText(job, 'stderr', job.decoders.stderr.write(buffer)))
  child.on('error', error => {
    finishShellJob(job, {
      code: null,
      signal: null,
      errorMessage: `spawn failed: ${basename('/bin/bash')} (${String(error && error.code || 'error')})`,
    })
  })
  child.on('close', (code, signal) => finishShellJob(job, { code, signal }))
  return job
}

/**
 * cwd gate: the same roots and realpath discipline as the /file route
 * (`allowedRoots` + `isWithin`). The path must exist, resolve inside $HOME,
 * the host cwd or /tmp, and be a directory. Rejections never echo the path.
 */
function resolveShellCwd(raw) {
  const target = typeof raw === 'string' && raw !== '' ? raw : process.cwd()
  if (!isAbsolute(target)) return null
  const real = realOrNull(target)
  if (real === null) return null
  if (!allowedRoots().some(root => isWithin(root, real))) return null
  try {
    if (!statSync(real).isDirectory()) return null
  } catch {
    return null
  }
  return real
}

/** Reads a small JSON body from any Node-style request (IncomingMessage). */
async function readJsonBody(request, limit = SHELL_BODY_LIMIT) {
  const chunks = []
  let size = 0
  try {
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      size += buffer.length
      if (size > limit) return null
      chunks.push(buffer)
    }
  } catch {
    return null
  }
  if (size === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return null
  }
}

// ----------------------------------------------------------------- handlers

/** Only the newest search may write: a keystroke invalidates the previous one. */
let searchGeneration = 0

async function searchHandler(request, response) {
  if (guard(request, response) === true) return
  if (request.method !== 'GET') {
    response.writeHead(405, { allow: 'GET' })
    response.end()
    return
  }
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  const query = url.searchParams.get('q') || ''
  const generation = ++searchGeneration
  const startedAt = performance.now()
  let gone = false
  if (typeof response.on === 'function') {
    response.on('close', () => {
      // A normal completion also fires close; only an unfinished response means
      // the client walked away (the history overlay closes on every keystroke).
      if (response.writableEnded !== true) gone = true
    })
  }
  let hits = []
  let truncated = false
  let aborted = false
  try {
    hits = await searchSessions(query, {
      limit: 60,
      maxFiles: 150,
      shouldAbort: () => gone || generation !== searchGeneration,
    })
    truncated = hits.truncated === true
    aborted = generation !== searchGeneration || gone
  } catch (error) {
    if (gone || generation !== searchGeneration) return
    if (!response.writableEnded && !response.destroyed) {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: false, error: String(error && error.message || error) }))
    }
    return
  }
  if (process.env.DSH_CLI_SEARCH_PROBE === '1') {
    console.error(`[dsh-cli] search probe ${JSON.stringify({ gen: generation, files: 150, aborts: aborted ? 1 : 0, ms: Math.round(performance.now() - startedAt) })}`)
  }
  if (gone) return
  if (response.writableEnded || response.destroyed) return
  // A newer search superseded this one: answer it so the HTTP connection does
  // not stay open, but mark the payload stale so the client can ignore it.
  const stale = generation !== searchGeneration
  response.writeHead(200, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...(stale ? { 'x-dsh-cli-stale': '1' } : {}),
  })
  response.end(JSON.stringify({ ok: true, hits, truncated, stale }))
}

function attachmentHandler(request, response) {
  if (guard(request, response) === true) return
  if (request.method !== 'GET') {
    response.writeHead(405, { allow: 'GET' })
    response.end()
    return
  }
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  const sha = (url.searchParams.get('sha') || '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(sha)) {
    response.writeHead(400, { 'content-type': 'text/plain' })
    response.end('bad sha')
    return
  }
  const home = process.env.DSH_HOME || process.env.HOME || ''
  const candidates = [
    `${home}/attachments/v1/objects/${sha.slice(0, 2)}/${sha}`,
    `${process.env.HOME || ''}/.dsh/attachments/v1/objects/${sha.slice(0, 2)}/${sha}`,
  ]
  for (const candidate of candidates) {
    try {
      const info = statSync(candidate)
      if (info.size > ATTACH_LIMIT) {
        response.writeHead(413, { 'content-type': 'text/plain' })
        response.end('attachment too large')
        return
      }
      const buffer = readFileSync(candidate)
      const head = buffer.subarray(0, 12)
      let type = 'application/octet-stream'
      if (head[0] === 0x89 && head[1] === 0x50) type = 'image/png'
      else if (head[0] === 0xff && head[1] === 0xd8) type = 'image/jpeg'
      else if (head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP') type = 'image/webp'
      else if (head.subarray(0, 3).toString('ascii') === 'GIF') type = 'image/gif'
      response.writeHead(200, { 'content-type': type, 'cache-control': 'private, max-age=3600', 'content-length': String(buffer.length) })
      response.end(buffer)
      return
    } catch {
      // try the next location
    }
  }
  response.writeHead(404, { 'content-type': 'text/plain' })
  response.end('not found')
}

function commandsHandler(ctx, request, response) {
  if (guard(request, response) === true) return
  const send = payload => {
    const body = JSON.stringify(payload)
    response.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(body)),
    })
    response.end(body)
  }
  if (request.method !== 'GET') {
    response.writeHead(405, { allow: 'GET' })
    response.end()
    return
  }
  const attempts = []
  try {
    const listed = ctx.commands.list()
    attempts.push({ call: 'list()', ok: true, names: (listed || []).map(item => String(item && item.name || item)) })
  } catch (error) {
    attempts.push({ call: 'list()', ok: false, error: String(error && error.message || error) })
  }
  send({ version: 1, attempts })
}

async function fileHandler(request, response) {
  if (guard(request, response) === true) return
  const send = (code, payload) => {
    const body = JSON.stringify(payload)
    response.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(body)),
    })
    response.end(body)
  }
  if (request.method !== 'GET') {
    response.writeHead(405, { allow: 'GET' })
    response.end()
    return
  }
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  const target = url.searchParams.get('path') || ''
  if (!target.startsWith('/')) return send(400, { ok: false, error: 'path must be absolute' })
  const name = nameOf(target)
  const real = realOrNull(target)
  if (real === null) return send(404, { ok: false, error: `not found: ${name}` })
  if (!allowedRoots().some(root => isWithin(root, real))) {
    return send(403, { ok: false, error: `outside allowed roots: ${name}` })
  }
  if (isSensitivePath(real)) {
    return send(403, { ok: false, error: `sensitive path refused: ${name}` })
  }
  let info
  try {
    info = statSync(real)
  } catch {
    return send(404, { ok: false, error: `not found: ${name}` })
  }
  if (!info.isFile()) return send(400, { ok: false, error: `not a regular file: ${name}` })
  if (info.size > FILE_LIMIT) {
    return send(413, { ok: false, error: `${name} is ${info.size} bytes (limit ${FILE_LIMIT})` })
  }
  try {
    const text = readFileSync(real, 'utf8')
    return send(200, { ok: true, path: target, size: info.size, text })
  } catch (error) {
    return send(404, { ok: false, error: `read failed: ${name} (${String(error && error.code || 'error')})` })
  }
}

async function catalogHandler(ctx, request, response) {
  if (guard(request, response) === true) return
  if (request.method !== 'GET') {
    response.writeHead(405, { allow: 'GET' })
    response.end()
    return
  }
  const skills = await readSkills(ctx)
  const body = JSON.stringify({ version: 1, skills })
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body)),
  })
  response.end(body)
}

// ------------------------------------------------------- shell `!command` I/O

/** GET /api/dsh-cli/shell/state -> { ok: true, enabled } */
function shellStateHandler(request, response) {
  if (guard(request, response) === true) return
  if (request.method !== 'GET') return sendMethodOnly(response, 'GET')
  sendJson(response, 200, { ok: true, enabled: readShellEnabled() })
}

/** POST /api/dsh-cli/shell/enable { on } -> { ok: true, enabled } */
async function shellEnableHandler(request, response) {
  if (guard(request, response) === true) return
  if (guardJson(request, response) === true) return
  if (request.method !== 'POST') return sendMethodOnly(response, 'POST')
  const body = await readJsonBody(request)
  if (body === null || typeof body.on !== 'boolean') {
    return sendJson(response, 400, { ok: false, error: 'on must be a boolean' })
  }
  const enabled = body.on === true
  if (!writeShellEnabled(enabled)) {
    // Fail-closed: a state write that did not land must not report enabled.
    return sendJson(response, 500, { ok: false, error: 'state-write-failed' })
  }
  return sendJson(response, 200, { ok: true, enabled })
}

/** POST /api/dsh-cli/shell { cmd, cwd } -> { ok: true, id } */
async function shellHandler(request, response) {
  if (guard(request, response) === true) return
  if (guardJson(request, response) === true) return
  if (request.method !== 'POST') return sendMethodOnly(response, 'POST')
  if (!readShellEnabled()) return sendJson(response, 403, { ok: false, error: 'shell-disabled' })
  const body = await readJsonBody(request)
  if (body === null) return sendJson(response, 400, { ok: false, error: 'bad-body' })
  const cmd = typeof body.cmd === 'string' ? body.cmd : ''
  if (cmd.trim() === '') return sendJson(response, 400, { ok: false, error: 'cmd is required' })
  if (cmd.length > SHELL_CMD_LIMIT) {
    return sendJson(response, 400, { ok: false, error: `cmd exceeds ${SHELL_CMD_LIMIT} characters` })
  }
  const cwd = resolveShellCwd(body.cwd)
  if (cwd === null) {
    return sendJson(response, 400, { ok: false, error: 'cwd must be an existing directory inside the allowed roots' })
  }
  let job
  try {
    job = startShellJob(cwd, cmd)
  } catch {
    return sendJson(response, 500, { ok: false, error: 'spawn-failed' })
  }
  return sendJson(response, 200, { ok: true, id: job.id })
}

/** GET /api/dsh-cli/shell/stream?id= -> text/event-stream (chunk/exit/error) */
function shellStreamHandler(request, response) {
  if (guard(request, response) === true) return
  if (request.method !== 'GET') return sendMethodOnly(response, 'GET')
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  const id = url.searchParams.get('id') || ''
  const job = shellJobs.get(id)
  if (!job) return sendJson(response, 404, { ok: false, error: 'not-found' })
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  // Node buffers writeHead until the first write; without this a job that has
  // not printed yet would leave the client waiting for headers.
  if (typeof response.flushHeaders === 'function') response.flushHeaders()
  for (const entry of job.events) writeSse(response, entry)
  if (job.finished) {
    try {
      response.end()
    } catch {
      // already gone
    }
    return
  }
  job.streams.add(response)
  if (typeof request.on === 'function') {
    // Verified on Node 22: on a dropped SSE client this fires while the
    // response is still open; after a normal end the job is already finished.
    request.on('close', () => {
      job.streams.delete(response)
      if (!job.finished) killProcessGroup(job.child, 'SIGKILL')
    })
  }
  if (typeof response.on === 'function') {
    // Keep the handler's promise pending while the stream is open, so a host
    // wrapper that awaits route handlers cannot end the response early.
    return new Promise(resolve => {
      response.on('close', () => resolve())
    })
  }
}

/** POST /api/dsh-cli/shell/kill { id } -> { ok: true }; SIGINT then SIGKILL. */
async function shellKillHandler(request, response) {
  if (guard(request, response) === true) return
  if (guardJson(request, response) === true) return
  if (request.method !== 'POST') return sendMethodOnly(response, 'POST')
  const body = await readJsonBody(request)
  if (body === null || typeof body.id !== 'string' || body.id === '') {
    return sendJson(response, 400, { ok: false, error: 'id is required' })
  }
  const job = shellJobs.get(body.id)
  if (!job || job.finished) return sendJson(response, 200, { ok: true })
  killProcessGroup(job.child, 'SIGINT')
  if (job.killTimer) clearTimeout(job.killTimer)
  job.killTimer = setTimeout(() => {
    if (!job.finished) killProcessGroup(job.child, 'SIGKILL')
  }, SHELL_KILL_GRACE_MS)
  job.killTimer.unref?.()
  return sendJson(response, 200, { ok: true })
}

// -------------------------------------------------------------- route table

/**
 * Register every exact route through one effect wrapper. The label is passed
 * to `ctx.effect`, so catalog/search/file/commands/attachment now all have the
 * same diagnostic identity.
 */
function registerRoute(ctx, route) {
  try {
    const server = ctx.webServer
    if (!server || typeof server.register !== 'function') return
    if (typeof ctx.effect !== 'function') return
    ctx.effect(() => server.register({
      kind: 'exact',
      path: route.path,
      handler: route.handler,
    }), route.label)
  } catch (error) {
    console.error(`[dsh-cli] ${route.label} registration failed`, error)
  }
}

export function apply(ctx) {
  try {
    ctx.commands.register({
      name: 'dsh-cli-probe',
      description: 'Record that the CLI panel mounted (diagnostic).',
      recordInput: false,
      handler(invocation) {
        const raw = typeof invocation.rawInput === 'string' ? invocation.rawInput.trim() : ''
        let agentId = ''
        try {
          agentId = invocation.agent && invocation.agent.id ? String(invocation.agent.id) : ''
        } catch {
          agentId = ''
        }
        const line = `${new Date().toISOString()}\t${process.pid}\t${agentId}\t${raw}\n`
        try {
          appendFileSync(PROBE_FILE, line, 'utf8')
        } catch (error) {
          return { kind: 'error', text: `probe write failed: ${String(error && error.message || error)}` }
        }
        return { kind: 'success', text: 'probe recorded' }
      },
    })
  } catch (error) {
    console.error('[dsh-cli] host command registration failed', error)
  }

  installAdmission(ctx)

  const ROUTES = [
    { path: SEARCH_PATH, label: 'dsh-cli: search route', handler: searchHandler },
    { path: ATTACH_PATH, label: 'dsh-cli: attachment route', handler: attachmentHandler },
    { path: COMMANDS_PATH, label: 'dsh-cli: command route', handler: (request, response) => commandsHandler(ctx, request, response) },
    { path: FILE_PATH, label: 'dsh-cli: file route', handler: fileHandler },
    { path: CATALOG_PATH, label: 'dsh-cli: catalog route', handler: (request, response) => catalogHandler(ctx, request, response) },
    { path: SHELL_STATE_PATH, label: 'dsh-cli: shell state route', handler: shellStateHandler },
    { path: SHELL_ENABLE_PATH, label: 'dsh-cli: shell enable route', handler: shellEnableHandler },
    { path: SHELL_PATH, label: 'dsh-cli: shell run route', handler: shellHandler },
    { path: SHELL_STREAM_PATH, label: 'dsh-cli: shell stream route', handler: shellStreamHandler },
    { path: SHELL_KILL_PATH, label: 'dsh-cli: shell kill route', handler: shellKillHandler },
  ]
  for (const route of ROUTES) registerRoute(ctx, route)
}
