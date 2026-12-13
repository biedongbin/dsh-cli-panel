import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { searchSessions } from '../search.js'

const mod = await import(new URL('../index.js', import.meta.url).href)
const assert = (condition, name) => { if (!condition) throw new Error(`host assertion failed: ${name}`) }
const routes = new Map()
const effectLabels = []
let captured = null
const base = fs.mkdtempSync('/tmp/dsh-cli-host-smoke-')
const sessionDir = path.join(base, 'sessions', '--tmp--', 'session-1')
const secondDir = path.join(base, 'sessions', '--tmp--', 'session-2')
fs.mkdirSync(sessionDir, { recursive: true })
fs.mkdirSync(secondDir, { recursive: true })
const at = Date.now() - 60_000
const userMessage = (seq, time, kind, text) => JSON.stringify({
  type: 'user/message',
  seq,
  time,
  data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] },
})
fs.writeFileSync(path.join(sessionDir, 'session.jsonl'), [
  JSON.stringify({ type: 'session', version: 4, id: 'session-1', cwd: '/real/workspace' }),
  // The injected notice is a real first hit of the session; the human prompt
  // is behind it, and a 1.0.7 client only ever saw this one.
  userMessage(1, at, 'tool-jobs', 'background job bash-fixture (bash: needle) finished [status: completed].'),
  userMessage(2, at + 1000, 'user', 'needle in a haystack'),
  // Old logs stored the marker as a bare string: still filtered host-side.
  JSON.stringify({ type: 'user/message', seq: 3, time: at + 2000, data: { source: 'goal.inject', content: [{ type: 'text', text: 'legacy needle injection' }] } }),
].join('\n'))
// A second session proves the per-session cap keeps the newest hits.
fs.writeFileSync(path.join(secondDir, 'session.jsonl'), [
  JSON.stringify({ type: 'session', version: 4, id: 'session-2', cwd: '/real/workspace' }),
  ...[1, 2, 3, 4].map(seq => userMessage(seq, at + seq * 1000, 'user', `needle prompt ${seq}`)),
].join('\n'))
const sha = 'a'.repeat(64)
const object = path.join(base, 'attachments', 'v1', 'objects', 'aa', sha)
fs.mkdirSync(path.dirname(object), { recursive: true })
fs.writeFileSync(object, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
const previousDshHome = process.env.DSH_HOME
process.env.DSH_HOME = base

const connectionService = { admit: () => ({ peer: { id: 'smoke' } }) }
const ctx = {
  get: name => name === 'connection' ? connectionService : undefined,
  commands: { register: def => { captured = def; return () => {} }, list: () => [{ name: 'dsh-cli-probe' }, { name: 'other' }] },
  skills: { list: async () => [{ name: 'office', description: 'office files' }] },
  webServer: { register: def => { routes.set(def.path, def); return () => {} } },
  effect: (fn, label) => { effectLabels.push(label); return fn() },
}
mod.apply(ctx)
assert(captured && captured.name === 'dsh-cli-probe', 'probe command registered')
assert(routes.size === 10, 'ten routes registered')
assert(effectLabels.length === 10 && effectLabels.every(label => label.startsWith('dsh-cli: ')), 'every route has a label')
for (const route of ['/api/dsh-cli/catalog', '/api/dsh-cli/file', '/api/dsh-cli/search', '/api/dsh-cli/commands', '/api/dsh-cli/attachment', '/api/dsh-cli/shell', '/api/dsh-cli/shell/state', '/api/dsh-cli/shell/enable', '/api/dsh-cli/shell/stream', '/api/dsh-cli/shell/kill']) {
  assert(routes.has(route), `route ${route} exists`)
}

function call(pathname, query, method = 'GET') {
  const def = routes.get(pathname)
  assert(def !== undefined, `route ${pathname} registered`)
  const url = `${pathname}${query ? `?${query}` : ''}`
  return new Promise(resolve => {
    const result = { code: 0, headers: {}, body: '' }
    const response = {
      writeHead(code, headers) { result.code = code; result.headers = headers || {} },
      end(body) {
        if (body !== undefined) result.body = Buffer.isBuffer(body) ? body : Buffer.from(String(body))
        resolve(result)
      },
    }
    const headers = method === 'POST' ? { 'content-type': 'application/json' } : {}
    Promise.resolve(def.handler({ url, method, headers }, response)).catch(error => {
      result.code = 500
      result.body = Buffer.from(String(error && error.stack || error))
      resolve(result)
    })
  })
}

const probe = captured.handler({ rawInput: ' v0.6', agent: { id: 'agent-x' } })
assert(probe.kind === 'success', 'probe handler succeeds')
const logTail = fs.readFileSync('/tmp/dsh-cli-probe.log', 'utf8').trim().split('\n').slice(-1)[0]
assert(logTail.includes('agent-x') && logTail.endsWith('v0.6'), 'probe log tail')

const catalog = await call('/api/dsh-cli/catalog', '')
assert(catalog.code === 200, 'catalog 200')
const catalogPayload = JSON.parse(catalog.body.toString('utf8'))
assert(catalogPayload.skills[0].name === 'office', 'catalog payload')

const commands = await call('/api/dsh-cli/commands', '')
assert(commands.code === 200, 'commands 200')
assert(JSON.parse(commands.body.toString('utf8')).attempts[0].names.includes('other'), 'commands payload')

const attachment = await call('/api/dsh-cli/attachment', `sha=${sha}`)
assert(attachment.code === 200, 'attachment 200')
assert(attachment.headers['content-type'] === 'image/png', 'attachment content type')

const search = await call('/api/dsh-cli/search', 'q=needle')
assert(search.code === 200, 'search 200')
const searchPayload = JSON.parse(search.body.toString('utf8'))
const searchHits = Array.isArray(searchPayload.hits) ? searchPayload.hits : []
assert(searchHits.length === 5, 'search returns five hits')
assert(searchHits.every(hit => Object.prototype.hasOwnProperty.call(hit, 'sourceKind')), 'every search hit carries sourceKind')
assert(searchHits.every(hit => hit.cwd === '/real/workspace'), 'search uses metadata cwd')
const firstSession = searchHits.filter(hit => hit.sessionId === 'session-1')
assert(firstSession.length === 2, 'one session returns several hits')
assert(!searchHits.some(hit => hit.text.includes('legacy needle injection')), 'legacy string source is still filtered')
const kindBySeq = new Map(firstSession.map(hit => [hit.seq, hit.sourceKind]))
assert(kindBySeq.get(1) === 'tool-jobs' && kindBySeq.get(2) === 'user', 'hits report tool-jobs and user sourceKind')
const secondSession = searchHits.filter(hit => hit.sessionId === 'session-2')
assert(secondSession.length === 3, 'a session is capped at three hits')
assert(secondSession.map(hit => hit.seq).join(',') === '4,3,2', 'the newest hits come first within a session')
assert(searchPayload.truncated === false, 'search carries truncated=false')
const capped = await searchSessions('needle', { home: base, maxBytes: 20 })
assert(capped.truncated === true, 'search caps bytes and marks truncated')

const tmpFile = path.join(base, 'preview.txt')
fs.writeFileSync(tmpFile, '第一行\n第二行\n第三行\n')
const preview = await call('/api/dsh-cli/file', `path=${encodeURIComponent(tmpFile)}`)
assert(preview.code === 200, 'file 200 under /tmp')
assert(JSON.parse(preview.body.toString('utf8')).text.includes('第二行'), 'file preview text')

const homeFile = path.join(process.cwd(), 'index.js')
const homePreview = await call('/api/dsh-cli/file', `path=${encodeURIComponent(homeFile)}`)
assert(homePreview.code === 200, 'file 200 under cwd/home')

const forbidden = await call('/api/dsh-cli/file', `path=${encodeURIComponent('/etc/hosts')}`)
assert(forbidden.code === 403, 'file outside roots is 403')
const forbiddenBody = JSON.parse(forbidden.body.toString('utf8'))
assert(!forbiddenBody.error.includes('/etc/hosts'), '403 does not echo the full path')
assert(forbiddenBody.error.includes('hosts'), '403 keeps the basename')

const link = path.join(base, 'escape-link')
fs.symlinkSync('/etc/hosts', link)
const linked = await call('/api/dsh-cli/file', `path=${encodeURIComponent(link)}`)
assert(linked.code === 403, 'symlink escaping the roots is 403')

const big = path.join(base, 'big.txt')
fs.writeFileSync(big, 'x'.repeat(256 * 1024 + 1))
const tooBig = await call('/api/dsh-cli/file', `path=${encodeURIComponent(big)}`)
assert(tooBig.code === 413, 'oversized file is 413')

const directory = await call('/api/dsh-cli/file', `path=${encodeURIComponent(base)}`)
assert(directory.code === 400, 'directory is 400')

// --------------------------------------------------------- shell route tests
// The shell channel is driven through the same in-process route table as the
// other host routes: no network port is opened, requests and SSE responses are
// tiny stubs that mirror the Node IncomingMessage/ServerResponse surface.

function makeRequest({ method = 'GET', pathname, query, body }) {
  const listeners = new Map()
  const request = {
    url: `${pathname}${query ? `?${query}` : ''}`,
    method,
    headers: method === 'POST' ? { 'content-type': 'application/json' } : {},
    socket: { destroyed: false },
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(listener)
      return request
    },
    emit(event, value) {
      for (const listener of listeners.get(event) || []) listener(value)
    },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) {
        const text = typeof body === 'string' ? body : JSON.stringify(body)
        yield Buffer.from(text, 'utf8')
      }
    },
  }
  return request
}

function callJson(pathname, { method = 'GET', body, query } = {}) {
  const def = routes.get(pathname)
  assert(def !== undefined, `route ${pathname} registered`)
  return new Promise(resolve => {
    let settled = false
    const finish = result => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const result = { code: 0, headers: {}, body: '' }
    const append = chunk => {
      result.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    }
    const response = {
      writeHead(code, headers) {
        result.code = code
        result.headers = headers || {}
      },
      write: append,
      end(chunk) {
        if (chunk !== undefined) append(chunk)
        finish(result)
      },
    }
    const request = makeRequest({ method, pathname, query, body })
    Promise.resolve(def.handler(request, response)).catch(error => {
      result.code = 500
      result.body = String(error && error.stack || error)
      finish(result)
    })
  })
}

function openStream(id) {
  const def = routes.get('/api/dsh-cli/shell/stream')
  assert(def !== undefined, 'stream route registered')
  const state = { code: 0, headers: {}, events: [], ended: false, error: null, pending: '', flushed: false }
  const response = {
    writeHead(code, headers) {
      state.code = code
      state.headers = headers || {}
    },
    flushHeaders() {
      state.flushed = true
    },
    write(chunk) {
      state.pending += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      let index = state.pending.indexOf('\n\n')
      while (index >= 0) {
        const frame = state.pending.slice(0, index)
        state.pending = state.pending.slice(index + 2)
        let event = 'message'
        let data = ''
        for (const line of frame.split('\n')) {
          if (line.startsWith('event: ')) event = line.slice('event: '.length)
          else if (line.startsWith('data: ')) data += line.slice('data: '.length)
        }
        state.events.push({ event, data: data === '' ? null : JSON.parse(data) })
        index = state.pending.indexOf('\n\n')
      }
    },
    end() {
      state.ended = true
    },
  }
  state.request = makeRequest({ method: 'GET', pathname: '/api/dsh-cli/shell/stream', query: `id=${encodeURIComponent(id)}` })
  Promise.resolve(def.handler(state.request, response)).catch(error => {
    state.error = error
  })
  state.waitFor = (predicate, timeoutMs = 5000) => new Promise(resolve => {
    const deadline = Date.now() + timeoutMs
    const tick = () => {
      if (predicate(state)) return resolve(true)
      if (Date.now() >= deadline) return resolve(false)
      setTimeout(tick, 10)
    }
    tick()
  })
  state.chunks = () => state.events.filter(entry => entry.event === 'chunk')
  state.exit = () => state.events.find(entry => entry.event === 'exit')
  return state
}

const textOf = entries => entries.map(entry => entry.data.text).join('')

// The switch file is plugin-local: point the profile dir at the temp tree so
// the developer's real ~/.dsh/profiles/<profile>/ is never touched.
const savedProfileDir = process.env.DSH_PROFILE_DIR
const savedHome = process.env.HOME
const savedProfile = process.env.DSH_PROFILE
const shellProfileDir = path.join(base, 'profile-state')
process.env.DSH_PROFILE_DIR = shellProfileDir
const shellStateFile = path.join(shellProfileDir, 'dsh-cli.shell.json')
assert(!fs.existsSync(shellStateFile), 'shell state file starts absent')

// 1. disabled by default -> 403
const stateOff = await callJson('/api/dsh-cli/shell/state')
assert(stateOff.code === 200, 'shell state 200')
const stateOffBody = JSON.parse(stateOff.body)
assert(stateOffBody.ok === true && stateOffBody.enabled === false, 'shell starts disabled')
const runWhileOff = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: 'printf hi' } })
assert(runWhileOff.code === 403, 'shell run while disabled is 403')
const runWhileOffBody = JSON.parse(runWhileOff.body)
assert(runWhileOffBody.ok === false && runWhileOffBody.error === 'shell-disabled', '403 body is shell-disabled')

// 2. enable persists into the plugin state file and state reads it back
const enableResult = await callJson('/api/dsh-cli/shell/enable', { method: 'POST', body: { on: true } })
assert(enableResult.code === 200, 'shell enable 200')
const enableBody = JSON.parse(enableResult.body)
assert(enableBody.ok === true && enableBody.enabled === true, 'enable reports enabled true')
assert(fs.existsSync(shellStateFile), 'shell state file exists')
assert(JSON.parse(fs.readFileSync(shellStateFile, 'utf8')).enabled === true, 'state file stores enabled true')
const stateOn = await callJson('/api/dsh-cli/shell/state')
const stateOnBody = JSON.parse(stateOn.body)
assert(stateOnBody.enabled === true, 'state route reads enabled true')

// 3. printf -> stdout chunk + exit 0 over SSE
const runResult = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: "printf 'hi'", cwd: base } })
assert(runResult.code === 200, 'shell run 200')
const runBody = JSON.parse(runResult.body)
assert(runBody.ok === true && /^[0-9a-f]{32}$/.test(runBody.id), 'shell run returns a random id')
const hiStream = openStream(runBody.id)
assert(hiStream.code === 200, 'stream 200')
assert(String(hiStream.headers['content-type']).startsWith('text/event-stream'), 'stream content type')
assert(hiStream.flushed === true, 'stream flushes its headers before the first chunk')
assert(await hiStream.waitFor(s => s.exit() !== undefined), 'stream saw exit')
const hiStdout = textOf(hiStream.chunks().filter(entry => entry.data.stream === 'stdout'))
assert(hiStdout === 'hi', 'stdout chunk is hi')
const hiExit = hiStream.exit()
assert(hiExit.data.code === 0 && hiExit.data.signal === null, 'exit code 0')
assert(hiExit.data.truncated === false, 'exit reports truncated false')
// A finished job is retained, so a second reconnect replays the same events.
const replay = openStream(runBody.id)
assert(replay.events.length === hiStream.events.length && replay.ended === true, 'finished job replays for reconnect')

// 4. stdout and stderr stay on separate streams
const errResult = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: 'echo oops 1>&2', cwd: base } })
const errBody = JSON.parse(errResult.body)
const errStream = openStream(errBody.id)
assert(await errStream.waitFor(s => s.exit() !== undefined), 'stderr run exited')
const stderrChunks = errStream.chunks().filter(entry => entry.data.stream === 'stderr')
assert(textOf(stderrChunks).includes('oops'), 'stderr chunk carries oops')
assert(!textOf(errStream.chunks().filter(entry => entry.data.stream === 'stdout')).includes('oops'), 'oops is not on stdout')
assert(errStream.exit().data.code === 0, 'stderr run exits 0')

// 5. cwd boundary (same roots as /file) -> 400
const badCwd = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: 'echo hi', cwd: '/etc' } })
assert(badCwd.code === 400, 'cwd outside the allowed roots is 400')
const badCwdBody = JSON.parse(badCwd.body)
assert(badCwdBody.ok === false && !badCwdBody.error.includes('/etc'), 'cwd error does not echo the path')
const missingCwd = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: 'echo hi', cwd: '/definitely/not/a/dir' } })
assert(missingCwd.code === 400, 'missing cwd is 400')
const fileCwd = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: 'echo hi', cwd: tmpFile } })
assert(fileCwd.code === 400, 'cwd that is a file is 400')
const emptyCmd = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: '   ', cwd: base } })
assert(emptyCmd.code === 400, 'empty cmd is 400')
const longCmd = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: 'x'.repeat(4001), cwd: base } })
assert(longCmd.code === 400, 'cmd over 4000 chars is 400')

// 6. kill: sleep 30 then POST /shell/kill -> exit with a signal within 500ms
const sleepResult = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: 'sleep 30', cwd: base } })
const sleepBody = JSON.parse(sleepResult.body)
const sleepStream = openStream(sleepBody.id)
const killStart = Date.now()
const killResult = await callJson('/api/dsh-cli/shell/kill', { method: 'POST', body: { id: sleepBody.id } })
assert(killResult.code === 200, 'kill 200')
assert(JSON.parse(killResult.body).ok === true, 'kill returns ok')
assert(await sleepStream.waitFor(s => s.exit() !== undefined, 2000), 'kill produced an exit event')
const killMs = Date.now() - killStart
assert(killMs <= 500, `exit arrives within 500ms (${killMs}ms)`)
const killExit = sleepStream.exit()
assert(typeof killExit.data.signal === 'string' && killExit.data.signal !== '', 'killed job reports a signal')

// 7. output above 1MB is capped and flagged truncated
const bigResult = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: "head -c 1200000 /dev/zero | tr '\\0' x", cwd: base } })
const bigBody = JSON.parse(bigResult.body)
const bigStream = openStream(bigBody.id)
assert(await bigStream.waitFor(s => s.exit() !== undefined, 10000), 'big output run exited')
const bigExit = bigStream.exit()
assert(bigExit.data.truncated === true, 'output above 1MB is truncated')
const pushedBytes = bigStream.chunks().reduce((sum, entry) => sum + Buffer.byteLength(entry.data.text), 0)
assert(pushedBytes <= 1024 * 1024, 'pushed output stays within the 1MB cap')

// 8. a dropped SSE client SIGKILLs the process group
const dropResult = await callJson('/api/dsh-cli/shell', { method: 'POST', body: { cmd: 'sleep 30', cwd: base } })
const dropBody = JSON.parse(dropResult.body)
const dropStream = openStream(dropBody.id)
dropStream.request.emit('close')
const reconnect = openStream(dropBody.id)
assert(await reconnect.waitFor(s => s.exit() !== undefined, 3000), 'reconnect after a dropped client saw the exit')
const dropExit = reconnect.exit()
assert(dropExit.data.signal === 'SIGKILL', 'a dropped SSE client SIGKILLs the process group')

// 9. without DSH_PROFILE_DIR the switch file still lands under ~/.dsh/profiles/<profile>
delete process.env.DSH_PROFILE_DIR
process.env.HOME = path.join(base, 'fake-home')
process.env.DSH_PROFILE = 'smoke-profile'
const fallbackEnable = await callJson('/api/dsh-cli/shell/enable', { method: 'POST', body: { on: true } })
assert(fallbackEnable.code === 200, 'fallback profile enable 200')
const fallbackStateFile = path.join(base, 'fake-home', '.dsh', 'profiles', 'smoke-profile', 'dsh-cli.shell.json')
assert(fs.existsSync(fallbackStateFile), 'state file follows homedir/.dsh/profiles/<profile>')
assert(JSON.parse(fs.readFileSync(fallbackStateFile, 'utf8')).enabled === true, 'fallback state file says enabled')

// restore the environment the rest of the checks and the shell used
process.env.DSH_PROFILE_DIR = shellProfileDir
if (savedHome === undefined) delete process.env.HOME
else process.env.HOME = savedHome
if (savedProfile === undefined) delete process.env.DSH_PROFILE
else process.env.DSH_PROFILE = savedProfile

console.log('host commands:', captured.name)
console.log('routes:', [...routes.keys()].join(','))
console.log('route labels:', effectLabels.join(' | '))
console.log('file 403:', forbiddenBody.error)
console.log('search truncated:', capped.truncated, 'cwd:', searchHits[0].cwd)
console.log('search hits:', searchHits.length, 'kinds:', searchHits.map(hit => hit.sourceKind).join(','))
console.log('shell state file:', shellStateFile)
console.log('shell stdout:', JSON.stringify(hiStdout), 'exit:', hiExit.data.code, 'signal:', hiExit.data.signal)
console.log('shell stderr chunks:', stderrChunks.length, 'text:', JSON.stringify(textOf(stderrChunks)))
console.log('shell kill exit:', JSON.stringify(killExit.data), `latencyMs=${killMs}`)
console.log('shell big output:', `bytes=${pushedBytes}`, 'truncated:', bigExit.data.truncated)
console.log('shell drop signal:', dropExit.data.signal)
fs.rmSync(base, { recursive: true, force: true })
if (previousDshHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = previousDshHome

// X1: every exact route refuses a request the Host connection rejects.
connectionService.admit = () => ({ rejection: 403 })
const refused = await call('/api/dsh-cli/shell/state', '', 'GET')
assert(refused.code === 403, 'a rejected admission is refused with 403')
connectionService.admit = () => ({ peer: { id: 'smoke' } })
// X3: POST routes require JSON content-type.
const wrongType = routes.get('/api/dsh-cli/shell')
const wrongResult = await new Promise(resolve => {
  const result = { code: 0 }
  const response = { writeHead(code) { result.code = code }, end() { resolve(result) } }
  Promise.resolve(wrongType.handler({ url: '/api/dsh-cli/shell', method: 'POST', headers: { 'content-type': 'text/plain' } }, response))
})
assert(wrongResult.code === 415, 'a POST without JSON is 415')
