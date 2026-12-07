/**
 * Host half of the `dsh-cli-panel` bundle.
 *
 * The terminal panel lives in the Client half. This half registers the
 * `dsh-cli-probe` liveness command and five exact HTTP routes: search,
 * attachment, commands, file preview and skill catalog. The routes share one
 * table and one registration wrapper; the handlers keep their original paths,
 * status codes and payload shapes.
 */
import { appendFileSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, relative } from 'node:path'
import { searchSessions } from './search.js'

/** The three host services this half uses. */
export const inject = ['commands', 'skills', 'webServer']

const PROBE_FILE = '/tmp/dsh-cli-probe.log'
const CATALOG_PATH = '/api/dsh-cli/catalog'
const FILE_PATH = '/api/dsh-cli/file'
const SEARCH_PATH = '/api/dsh-cli/search'
const COMMANDS_PATH = '/api/dsh-cli/commands'
const ATTACH_PATH = '/api/dsh-cli/attachment'
const FILE_LIMIT = 256 * 1024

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

// ----------------------------------------------------------------- handlers

function searchHandler(request, response) {
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  const query = url.searchParams.get('q') || ''
  let hits = []
  let truncated = false
  try {
    hits = searchSessions(query, { limit: 60, maxFiles: 150 })
    truncated = hits.truncated === true
  } catch (error) {
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: false, error: String(error && error.message || error) }))
    return
  }
  response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify({ ok: true, hits, truncated }))
}

function attachmentHandler(request, response) {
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
  const skills = await readSkills(ctx)
  const body = JSON.stringify({ version: 1, skills })
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body)),
  })
  response.end(body)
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

  const ROUTES = [
    { path: SEARCH_PATH, label: 'dsh-cli: search route', handler: searchHandler },
    { path: ATTACH_PATH, label: 'dsh-cli: attachment route', handler: attachmentHandler },
    { path: COMMANDS_PATH, label: 'dsh-cli: command route', handler: (request, response) => commandsHandler(ctx, request, response) },
    { path: FILE_PATH, label: 'dsh-cli: file route', handler: fileHandler },
    { path: CATALOG_PATH, label: 'dsh-cli: catalog route', handler: (request, response) => catalogHandler(ctx, request, response) },
  ]
  for (const route of ROUTES) registerRoute(ctx, route)
}
