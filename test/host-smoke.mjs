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
fs.mkdirSync(sessionDir, { recursive: true })
fs.writeFileSync(path.join(sessionDir, 'session.jsonl'), [
  JSON.stringify({ type: 'session', version: 4, id: 'session-1', cwd: '/real/workspace' }),
  JSON.stringify({ type: 'user/message', seq: 3, time: Date.now(), data: { content: [{ type: 'text', text: 'needle in a haystack' }] } }),
].join('\n'))
const sha = 'a'.repeat(64)
const object = path.join(base, 'attachments', 'v1', 'objects', 'aa', sha)
fs.mkdirSync(path.dirname(object), { recursive: true })
fs.writeFileSync(object, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
const previousDshHome = process.env.DSH_HOME
process.env.DSH_HOME = base

const ctx = {
  commands: { register: def => { captured = def; return () => {} }, list: () => [{ name: 'dsh-cli-probe' }, { name: 'other' }] },
  skills: { list: async () => [{ name: 'office', description: 'office files' }] },
  webServer: { register: def => { routes.set(def.path, def); return () => {} } },
  effect: (fn, label) => { effectLabels.push(label); return fn() },
}
mod.apply(ctx)
assert(captured && captured.name === 'dsh-cli-probe', 'probe command registered')
assert(routes.size === 5, 'five routes registered')
assert(effectLabels.length === 5 && effectLabels.every(label => label.startsWith('dsh-cli: ')), 'every route has a label')
for (const route of ['/api/dsh-cli/catalog', '/api/dsh-cli/file', '/api/dsh-cli/search', '/api/dsh-cli/commands', '/api/dsh-cli/attachment']) {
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
    Promise.resolve(def.handler({ url, method, headers: {} }, response)).catch(error => {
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
assert(Array.isArray(searchPayload.hits) && searchPayload.hits.length === 1, 'search hit')
assert(searchPayload.hits[0].cwd === '/real/workspace', 'search uses metadata cwd')
assert(searchPayload.truncated === false, 'search carries truncated=false')
const capped = searchSessions('needle', { home: base, maxBytes: 20 })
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

console.log('host commands:', captured.name)
console.log('routes:', [...routes.keys()].join(','))
console.log('route labels:', effectLabels.join(' | '))
console.log('file 403:', forbiddenBody.error)
console.log('search truncated:', capped.truncated, 'cwd:', searchPayload.hits[0].cwd)
fs.rmSync(base, { recursive: true, force: true })
if (previousDshHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = previousDshHome
