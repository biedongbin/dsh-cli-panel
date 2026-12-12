#!/usr/bin/env node
/**
 * Real-browser acceptance audit for the three transcript modes.
 *
 * One check per line, each one a measured value against the expected value
 * written down in docs/RENDER-SPEC.md §6 (the D-xx list) and in the A/B/C/D/E
 * checklist of the render task. A check that cannot find its fixture reports
 * `missing` and says which selector it needed, instead of throwing.
 *
 * Usage:
 *   scripts/audit.sh 52050
 *   node scripts/verify-render.mjs --port 52050 --token <token>
 *   node scripts/verify-render.mjs --url 'http://127.0.0.1:52050/?token=...'
 *
 * Options:
 *   --only A,B      categories (A..E) or exact ids (A1,A2,B3)
 *   --port --token --url   the isolated instance to drive
 *   --headful       show the browser
 *   --sessions DIR  session store to pick the fixture from
 *                   (default: /tmp/dsh-audit/sessions when present)
 *   --cwd DIR       fixture cwd (default: process.cwd())
 *   --session ID    force one fixture session instead of scoring the store
 *   --wait MS       app boot wait before the panel is driven (default 12000)
 *
 * The fixture is a real session from the isolated profile, never the desktop
 * one: the script reads the session store, scores sessions for the features
 * the checks need (tool calls, long output, write/update diff, subagent,
 * injected host messages, markdown fences/table), then opens the richest one
 * through the panel's own /resume picker. Nothing in the session is mutated.
 *
 * Exit code: 0 only when every selected check passes.
 */
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

/** The same host-injection prefixes verify-history.mjs filters on. A rendered
 *  row whose text starts with one of these did not come from the human. */
const HOST_NOTICE_SOURCE =
  '^(?:background job \\S+ \\(|Background subagent \\S+ (?:finished|failed before it finished)\\b|Agent \\S+ sent a message:|Time sampled while preparing turn\\b|Current runtime context\\.|<goal_(?:round|blocked|complete)>|<skill_content name=|\\[model changed:|\\[SCHEDULE REMINDER|The user changed the approval policy|The approval policy changed from|The working directory changed from|This is an automatically generated check|You are repeating the exact same tool call|Repeated tool call detected:)'

const SPINNERS = '✻✢✳✽✶·'

/* ---------------------------------------------------------------- args ---- */

function parseArgs(argv) {
  const out = {
    port: 0, token: '', url: '', headful: false, only: '', sessions: '',
    cwd: process.cwd(), session: '', wait: 12000, help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => argv[i + 1]
    if (arg === '--port') { out.port = Number(next()); i += 1 }
    else if (arg === '--token') { out.token = String(next()); i += 1 }
    else if (arg === '--url') { out.url = String(next()); i += 1 }
    else if (arg === '--headful') { out.headful = true }
    else if (arg === '--only') { out.only = String(next()); i += 1 }
    else if (arg === '--sessions') { out.sessions = String(next()); i += 1 }
    else if (arg === '--cwd') { out.cwd = String(next()); i += 1 }
    else if (arg === '--session') { out.session = String(next()); i += 1 }
    else if (arg === '--wait') { out.wait = Number(next()); i += 1 }
    else if (arg === '--help' || arg === '-h') { out.help = true }
  }
  return out
}

function loadPlaywright() {
  const roots = [
    process.env.NODE_PATH,
    '/Users/biedongbin/.npm/_npx/9833c18b2d85bc59/node_modules',
  ].filter(value => typeof value === 'string' && value !== '')
  for (const root of roots) {
    try {
      const require = createRequire(join(root, '/'))
      return require('playwright-core')
    } catch {
      // try the next root
    }
  }
  throw new Error('playwright-core not found: set NODE_PATH to a node_modules that has it')
}

/* ------------------------------------------------------ session fixture ---- */

const FRAME_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/** Session logs are one zstd frame per append; decode every frame. */
function decodeSession(path, maxBytes = 64 * 1024 * 1024) {
  const buffer = readFileSync(path)
  if (buffer.indexOf(FRAME_MAGIC) < 0) return buffer.subarray(0, maxBytes).toString('utf8')
  const parts = []
  let bytes = 0
  let pos = 0
  while (pos < buffer.length && bytes < maxBytes) {
    const start = buffer.indexOf(FRAME_MAGIC, pos)
    if (start < 0) break
    const next = buffer.indexOf(FRAME_MAGIC, start + 4)
    const slice = buffer.subarray(start, next < 0 ? buffer.length : next)
    try {
      const output = zstdDecompressSync(slice, { maxOutputLength: maxBytes })
      parts.push(output.toString('utf8'))
      bytes += output.length
      if (bytes >= maxBytes) break
      pos = next < 0 ? buffer.length : next
    } catch {
      pos = start + 4
    }
  }
  return parts.join('\n')
}

function sessionFiles(root) {
  const found = []
  let pods = []
  try {
    pods = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())
  } catch {
    return found
  }
  for (const pod of pods) {
    const base = join(root, pod.name)
    let sessions = []
    try {
      sessions = readdirSync(base, { withFileTypes: true }).filter(entry => entry.isDirectory())
    } catch {
      continue
    }
    for (const session of sessions) {
      for (const name of ['session.v4.jsonl.zstd', 'session.jsonl.zstd']) {
        const path = join(base, session.name, name)
        try {
          const stat = statSync(path)
          if (!stat.isFile() || stat.size === 0) continue
          found.push({ path, id: session.name, size: stat.size, mtime: stat.mtimeMs })
          break
        } catch {
          // next candidate
        }
      }
    }
  }
  return found
}

const countLinesOf = text => {
  const clean = String(text).replace(/\r/g, '')
  if (clean === '') return 0
  return clean.replace(/\n$/, '').split('\n').length
}

const asTextOf = block => {
  if (typeof block === 'string') return block
  if (!block || typeof block !== 'object') return ''
  for (const key of ['text', 'content', 'value']) {
    if (typeof block[key] === 'string') return block[key]
  }
  return ''
}

/** Cut the host scaffolding the client itself removes before rendering. */
function cleanInjection(text) {
  return String(text)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/Time sampled while preparing turn[^\n]*/g, ' ')
    .replace(/Browser time zone for this request:[^\n]*/g, ' ')
    .replace(/Elapsed since the preceding[^\n]*/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Score one session for the fixtures the checks need and keep its samples. */
function inspectSession(file) {
  let text = ''
  try {
    text = decodeSession(file.path)
  } catch {
    return null
  }
  const entries = []
  for (const line of text.split('\n')) {
    if (line === '') continue
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object') entries.push(value)
    } catch {
      // one corrupt line does not invalidate the file
    }
  }
  if (entries.length === 0) return null
  const features = {
    bash: 0, read: 0, write: 0, edit: 0, subagent: 0, injection: 0,
    fence: 0, table: 0, todo: 0, longOutput: 0, errorResult: 0, prompts: 0,
    jobs: 0, turnFail: 0, turnError: 0,
    // Fences an assistant *text* block carries (reasoning fences never render),
    // with the info string: the ones the Host MarkdownText can shiki-highlight.
    renderFence: 0, renderLangs: [],
  }
  let cwd = ''
  let title = ''
  /**
   * Every subagent call in the whole session, keyed by its wire callId. The
   * rendered card carries `data-call-id`, so B3 reads the argument text of the
   * exact call on screen instead of guessing at a sampled description list.
   */
  const subagentCalls = []
  const injections = []
  const longInjections = []
  for (const entry of entries) {
    const data = entry.data || {}
    if (entry.type === 'session') {
      if (typeof entry.cwd === 'string') cwd = entry.cwd
      else if (typeof data.cwd === 'string') cwd = data.cwd
    }
    if (entry.type === 'tool/call') {
      const name = String(data.name || '')
      const args = (() => {
        try {
          const parsed = JSON.parse(String(data.arguments || '{}'))
          return parsed && typeof parsed === 'object' ? parsed : {}
        } catch { return {} }
      })()
      if (name === 'bash') features.bash += 1
      else if (name === 'read' || name === 'read_image') features.read += 1
      else if (name === 'write') features.write += 1
      else if (/write|edit|patch|str_replace|create_file/.test(name)) features.edit += 1
      if (/subagent|task/i.test(name)) {
        features.subagent += 1
        const callId = data.callId !== undefined ? data.callId : data.id
        const argText = key => (typeof args[key] === 'string' ? args[key].trim() : '')
        if (callId !== undefined && subagentCalls.length < 240) {
          subagentCalls.push({
            callId: String(callId),
            tool: name,
            description: argText('description'),
            prompt: argText('prompt'),
            name: argText('name'),
          })
        }
      }
      if (name === 'todo_write') features.todo += 1
    }
    if (entry.type === 'todo/write') features.todo += 1
    if (entry.type === 'job/registered') features.jobs += 1
    if (entry.type === 'turn/end') {
      const reason = data.reason
      const kind = reason && typeof reason === 'object' ? String(reason.kind || '') : String(reason || '')
      if (/^(error|aborted|interrupted)$/i.test(kind)) features.turnFail += 1
      if (/^error$/i.test(kind)) features.turnError += 1
    }
    if (entry.type === 'tool/result') {
      const message = data.message || data
      const blocks = Array.isArray(message.content) ? message.content : null
      const raw = blocks === null ? asTextOf(message) : blocks.map(asTextOf).join('\n')
      if (countLinesOf(raw) > 3) features.longOutput += 1
      if (message.isError === true || data.error !== undefined) features.errorResult += 1
    }
    if (entry.type === 'user/message') {
      const source = data.source ?? data.origin ?? data.kind
      const kind = source && typeof source === 'object' ? String(source.kind || '') : (typeof source === 'string' ? source : '')
      const blocks = Array.isArray(data.content) ? data.content : null
      const raw = blocks === null ? asTextOf(data) : blocks.filter(block => !block || block.type !== 'image').map(asTextOf).join('\n')
      if (kind !== '' && kind !== 'user' && kind !== 'agent-message') {
        features.injection += 1
        const clean = cleanInjection(raw)
        if (clean.length >= 16 && injections.length < 24) {
          const sample = clean.slice(0, 100)
          if (!injections.includes(sample)) injections.push(sample)
        }
        if (clean.split('\n').filter(line => line.trim() !== '').length > 3 && clean.length >= 24 && longInjections.length < 24) {
          const sample = clean.slice(0, 80)
          if (!longInjections.includes(sample)) longInjections.push(sample)
        }
      } else if (kind === 'user') {
        features.prompts += 1
        if (title === '' && raw.trim() !== '') title = raw.trim().replace(/\s+/g, ' ').slice(0, 60)
      }
    }
    if (entry.type === 'assistant/message') {
      const message = data.message || data
      const blocks = Array.isArray(message.content) ? message.content : []
      for (const block of blocks) {
        const body = String(block && block.text || '')
        if (/^```/m.test(body)) features.fence += 1
        if (/^\s*\|.+\|\s*$/m.test(body) && /^\s*\|([\s:-]+)\|\s*$/m.test(body)) features.table += 1
        const kind = String(block && block.type || '')
        if (kind !== 'reasoning' && kind !== 'thinking') {
          for (const match of body.matchAll(/^```([a-zA-Z0-9_+-]+)/gm)) {
            features.renderFence += 1
            const lang = match[1].toLowerCase()
            if (!features.renderLangs.includes(lang)) features.renderLangs.push(lang)
          }
        }
      }
    }
  }
  // The panel only renders the last 600 rows (`buildRows` limit), so features
  // that exist only early in a long session cannot be audited at all. Score the
  // same features again over an approximate 600-row tail window.
  const rowsIn = entry => {
    if (!entry || typeof entry.type !== 'string') return 0
    const data = entry.data || {}
    if (entry.type === 'user/message') {
      const blocks = Array.isArray(data.content) ? data.content : null
      const raw = blocks === null ? asTextOf(data) : blocks.filter(block => !block || block.type !== 'image').map(asTextOf).join('\n')
      return raw.trim() === '' ? 0 : 1
    }
    if (entry.type === 'assistant/message') {
      const message = data.message || data
      const blocks = Array.isArray(message.content) ? message.content : []
      const reasoning = blocks.some(block => block && (block.type === 'reasoning' || block.type === 'thinking'))
      const text = blocks.some(block => block && block.type !== 'reasoning' && block.type !== 'thinking' && String(block.text || '') !== '')
      return Math.max(1, (reasoning ? 1 : 0) + (text ? 1 : 0))
    }
    if (entry.type === 'tool/call' || entry.type === 'tool/result' || entry.type === 'compaction/summary' || entry.type === 'llm/retry' || entry.type === 'todo/write') return 1
    if (entry.type === 'turn/end') {
      const reason = data.reason
      const kind = reason && typeof reason === 'object' ? String(reason.kind || '') : String(reason || '')
      return /^(ok|done|complete|completed|success|succeeded|stop|end)$/i.test(kind) ? 0 : 1
    }
    return 0
  }
  let budget = 600
  const tail = []
  for (let i = entries.length - 1; i >= 0 && budget > 0; i -= 1) {
    const cost = rowsIn(entries[i])
    if (cost <= 0) continue
    budget -= cost
    tail.push(entries[i])
  }
  tail.reverse()
  const windowFeatures = { write: 0, edit: 0, longOutput: 0, injections: 0, subagent: 0, fence: 0, todo: 0, jobs: 0, turnFail: 0, turnError: 0 }
  const windowInjections = []
  for (const entry of tail) {
    const data = entry.data || {}
    if (entry.type === 'tool/call') {
      const name = String(data.name || '')
      const args = (() => {
        try { return JSON.parse(String(data.arguments || '{}')) || {} } catch { return {} }
      })()
      if (name === 'write' && String(args.content || '') !== '') windowFeatures.write += 1
      if (/write|edit|patch|str_replace|create_file/.test(name)) windowFeatures.edit += 1
      if (/subagent|task/i.test(name)) {
        windowFeatures.subagent += 1
      }
    }
    if (entry.type === 'tool/result') {
      const message = data.message || data
      const blocks = Array.isArray(message.content) ? message.content : null
      const raw = blocks === null ? asTextOf(message) : blocks.map(asTextOf).join('\n')
      if (countLinesOf(raw) > 3) windowFeatures.longOutput += 1
    }
    if (entry.type === 'todo/write') windowFeatures.todo += 1
    if (entry.type === 'job/registered') windowFeatures.jobs += 1
    if (entry.type === 'turn/end') {
      const reason = data.reason
      const kind = reason && typeof reason === 'object' ? String(reason.kind || '') : String(reason || '')
      if (/^(error|aborted|interrupted)$/i.test(kind)) windowFeatures.turnFail += 1
      if (/^error$/i.test(kind)) windowFeatures.turnError += 1
    }
    if (entry.type === 'user/message') {
      const source = data.source ?? data.origin ?? data.kind
      const kind = source && typeof source === 'object' ? String(source.kind || '') : (typeof source === 'string' ? source : '')
      if (kind !== '' && kind !== 'user' && kind !== 'agent-message') {
        windowFeatures.injections += 1
        const blocks = Array.isArray(data.content) ? data.content : null
        const raw = blocks === null ? asTextOf(data) : blocks.filter(block => !block || block.type !== 'image').map(asTextOf).join('\n')
        const clean = cleanInjection(raw)
        if (clean.split('\n').filter(line => line.trim() !== '').length > 3 && clean.length >= 24 && windowInjections.length < 8) {
          const sample = clean.slice(0, 80)
          if (!windowInjections.includes(sample)) windowInjections.push(sample)
        }
      }
    }
    if (entry.type === 'assistant/message') {
      const message = data.message || data
      for (const block of (Array.isArray(message.content) ? message.content : [])) {
        if (/^```/m.test(String(block && block.text || ''))) windowFeatures.fence += 1
      }
    }
  }
  const score = features.subagent * 6 + windowFeatures.subagent * 3 + features.edit * 3 + features.write * 2
    + Math.min(features.injection, 4) * 3 + Math.min(features.fence, 3) * 2
    + Math.min(features.table, 2) * 2 + Math.min(features.bash, 4)
    + Math.min(features.read, 2) + Math.min(features.todo, 2)
    + Math.min(features.longOutput, 4) + (features.errorResult > 0 ? 1 : 0)
  return {
    ...file, cwd, title, score, features, subagentCalls, windowInjections,
    window: windowFeatures, injections, longInjections, entries: entries.length,
  }
}

function resolveSessionsRoot(explicit) {
  if (explicit !== '') return explicit
  const audit = '/tmp/dsh-audit/sessions'
  if (existsSync(audit)) return audit
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== '') return join(process.env.DSH_HOME, 'sessions')
  return join(homedir(), '.dsh', 'sessions')
}

function pickFixture(args) {
  const root = resolveSessionsRoot(args.sessions)
  const files = sessionFiles(root)
  if (files.length === 0) return { root, primary: null, log: null, injection: null, scanned: 0, reason: `no session files under ${root}` }
  const base = args.session !== ''
    ? files.filter(file => file.id.includes(args.session))
    : files
  // The picker lists only the current workspace, and the store is one folder
  // per cwd (`--Users-name-repo--`): keep that folder before ranking, or the
  // biggest sessions of other workspaces would win and could never be opened.
  const podName = `--${args.cwd.replace(/^\/+/, '').replace(/\//g, '-')}--`
  const inCwd = base.filter(file => file.path.includes(`/${podName}/`))
  const candidates = inCwd.length > 0 ? inCwd : base
  // Rich sessions are the big ones; newest first only breaks ties.
  const ordered = candidates
    .filter(file => args.session !== '' || file.size > 4096)
    .sort((left, right) => (right.size - left.size) || (right.mtime - left.mtime))
    .slice(0, 24)
  let scanned = 0
  const inspected = []
  for (const file of ordered) {
    const info = inspectSession(file)
    scanned += 1
    if (info !== null) inspected.push(info)
  }
  // The /resume picker only lists the current workspace, so the fixture must
  // live under the audited cwd whenever one exists; otherwise the audit would
  // pick a rich session it cannot open and every row check would read missing.
  const sameCwd = inspected.filter(info => args.session !== '' || info.cwd === args.cwd)
  const pool = sameCwd.length > 0 ? sameCwd : inspected
  if (pool.length === 0) return { root, primary: null, log: null, injection: null, scanned, reason: `no usable session in ${root}` }
  // Two different windows are needed: the native/card checks want subagent and
  // injected rows, while the log baseline needs a Write body and a diff in the
  // 600-row window. No single session in the store carries both.
  const logScore = info => info.window.write * 6 + Math.min(info.window.edit, 6) * 3
    + Math.min(info.window.longOutput, 4) + Math.min(info.features.fence, 2)
  const primary = pool.reduce((best, info) => (best === null || info.score > best.score ? info : best), null)
  const logBest = pool.reduce((best, info) => (best === null || logScore(info) > logScore(best) ? info : best), null)
  // C3 needs a long (>3-line) host injection. Scan every inspected session for
  // one instead of trusting the primary fixture, then fall back to the richest
  // session as a second fixture when the primary window has none at all.
  const injectionPool = []
  for (const info of pool) {
    for (const sample of info.longInjections) {
      const key = sample.slice(0, 24)
      if (key.length < 24 || injectionPool.some(item => item.text.slice(0, 24) === key)) continue
      if (injectionPool.length >= 48) break
      injectionPool.push({ session: info.id, text: sample })
    }
  }
  const injectionBest = primary.longInjections.length > 0
    ? primary
    : pool.reduce((best, info) => (info.longInjections.length > 0
      && (best === null || info.longInjections.length > best.longInjections.length) ? info : best), null)
  // F2/F3/F4 read three independent families the primary may not carry. They
  // keep their own ranking so adding them cannot move the A/B/C/D/E fixture.
  const pickBy = scoreOf => pool.reduce((best, info) => (
    best === null || scoreOf(info) > scoreOf(best) ? info : best), null)
  const todoScore = info => info.window.todo * 20 + Math.min(info.features.todo, 4) * 2
  const jobScore = info => info.window.jobs * 20 + Math.min(info.features.jobs, 8)
  let todoPick = pool.reduce((best, info) => (info.window.todo > 0
    && (best === null || info.window.todo > best.window.todo) ? info : best), null)
  // This workspace's own sessions have todo/write events, but all of them sit
  // outside the 600-row tail the panel paints. Walk a bounded newest-first
  // slice of the whole store for one that has a todo inside the window; the
  // /resume picker lists every workspace, so it can still be opened.
  if (todoPick === null && args.session === '') {
    const seen = new Set(inspected.map(info => info.path))
    const extra = base
      .filter(file => !seen.has(file.path) && file.size > 4096 && file.size < 16 * 1024 * 1024)
      .sort((left, right) => right.mtime - left.mtime)
      .slice(0, 80)
    for (const file of extra) {
      const info = inspectSession(file)
      if (info !== null && info.window.todo > 0) { todoPick = info; break }
    }
  }
  // I3 needs one assistant *text* fence with a language (a blind fence never
  // highlights). Look in the rich pool first, then walk the rest of the store.
  const shikiPick = pool
    .filter(info => info.features.renderFence > 0)
    .reduce((best, info) => (best === null || info.features.renderFence > best.features.renderFence ? info : best), null)
  const jobPick = pickBy(jobScore)
  const failPick = pool
    .filter(info => info.window.turnError > 0 || info.features.turnError > 0)
    .reduce((best, info) => (best === null || (info.window.turnError * 20 + info.features.turnError)
      > (best.window.turnError * 20 + best.features.turnError) ? info : best), null)
  return {
    root,
    primary,
    // Only split fixtures when the log pick actually has a Write/Update; the
    // primary fixture already covers the rest and a second open costs ~10s.
    log: logBest !== null && (logBest.window.write > 0 || logBest.window.edit > 0) ? logBest : primary,
    logBest,
    logScore,
    injection: injectionBest,
    injectionPool,
    // Null means the store has no such fixture; the check reports `missing`.
    todo: todoPick !== null && todoPick.window.todo > 0 ? todoPick : null,
    job: jobPick !== null && jobPick.features.jobs > 0 ? jobPick : null,
    shiki: shikiPick,
    turnFail: failPick,
    poolSize: pool.length,
    scanned,
  }
}

/* ------------------------------------------------------------- browser ---- */

/** Open the CLI right-panel entry when the shell starts without it. O1–O3
 *  reload the app (bootWithSidebar) and the shell does not reopen the panel, so
 *  every later check that needs the composer must be able to reopen it. */
async function openCliPanel(page) {
  if (await page.locator('.dsh-cli-root').count() > 0) return true
  // The desktop shell parks on an onboarding mask whose pointer events swallow
  // the first click; dismiss it with a real mouse click, then open the CLI from
  // the sidebar with real coordinates. Poll before retrying once.
  const clickCenter = async locator => {
    const box = await locator.boundingBox().catch(() => null)
    if (!box) return false
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => {})
    return true
  }
  const waitRoot = async timeout => {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      if (await page.locator('.dsh-cli-root').count() > 0) return true
      await page.waitForTimeout(250)
    }
    return (await page.locator('.dsh-cli-root').count() > 0)
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const cont = page.getByRole('button', { name: '继续' }).first()
    if (await cont.count() > 0) await clickCenter(cont)
    await page.waitForTimeout(400)
    const cli = page.locator('[aria-label="CLI"]').first()
    if (await cli.count() > 0) await clickCenter(cli)
    else {
      const entry = page.locator('div[class*="panelEntry"]', { hasText: 'CLI' }).first()
      if (await entry.count() > 0) await clickCenter(entry)
    }
    if (await waitRoot(8000)) return true
  }
  throw new Error('CLI panel did not mount (no .dsh-cli-root after dismiss+click+retry)')
}

class Missing extends Error {}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function setMode(page, index) {
  let buttons = page.locator('.dsh-cli-mode')
  let count = await buttons.count()
  if (count === 0) {
    // Narrow windows fold the switcher into one ▾ button + menu rows.
    const toggle = page.locator('.dsh-cli-mode-toggle')
    if (await toggle.count() === 0) throw new Missing('no .dsh-cli-mode buttons or .dsh-cli-mode-toggle: panel did not mount')
    await toggle.first().click({ timeout: 5000 })
    await page.waitForTimeout(200)
    await page.locator('.dsh-cli-mode-menu .dsh-cli-menu-row').nth(Math.min(index, 2)).click({ timeout: 5000 })
    await page.waitForTimeout(350)
  } else {
    const target = buttons.nth(Math.min(index, count - 1))
    try {
      await target.click({ timeout: 4000 })
    } catch {
      // A host overlay/toast can intercept the pointer for a moment; the DOM
      // click path still exercises the same React handler.
      await target.evaluate(node => node.click())
    }
    await page.waitForTimeout(350)
  }
  const active = await page.evaluate(() => {
    const node = document.querySelector('.dsh-cli-mode.active')
    const column = document.querySelector('.dsh-cli-column')
    return {
      label: node ? node.textContent : '',
      dataMode: column && column.getAttribute ? column.getAttribute('data-mode') : null,
    }
  })
  return active
}

/** Load the oldest rows the window holds by scrolling to the top a few times. */
const transcriptCount = page => page.evaluate(() => {
  const flow = document.querySelector('.dsh-cli-flow')
  if (!flow) return 0
  // Native mode is the host Conversation (1.0.21+): row identity is the host's
  // [data-chat-flow-kind], not our own .dsh-cli-native block.
  const host = flow.querySelectorAll('[data-chat-flow-kind]').length
  if (host > 0) return host
  if (flow.querySelector('.dsh-cli-native')) return flow.querySelectorAll('.dsh-cli-native > *').length
  return flow.querySelectorAll('.dsh-cli-row, .dsh-cli-card').length
})

async function loadWholeWindow(page) {
  let previous = -1
  for (let i = 0; i < 12; i += 1) {
    const total = await transcriptCount(page)
    if (total === previous) break
    previous = total
    await page.evaluate(() => {
      const flow = document.querySelector('.dsh-cli-flow')
      const scroller = flow && (flow.querySelector('[data-conversation-scroll]') || flow)
      if (scroller) scroller.scrollTop = 0
    })
    await page.waitForTimeout(220)
  }
  await page.evaluate(() => {
    const flow = document.querySelector('.dsh-cli-flow')
    const scroller = flow && (flow.querySelector('[data-conversation-scroll]') || flow)
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  })
  await page.waitForTimeout(150)
  return previous
}

/**
 * Open the fixture session through the panel's own /resume picker. The picker
 * filters on displayTitle and cwd; the session id rides on the row's title
 * attribute, so matching the id is exact even when two sessions share a title.
 */
async function openFixture(page, fixture) {
  if (fixture === null) return { opened: false, reason: 'no fixture session' }
  const input = page.locator('.dsh-cli-input textarea').first()
  if (await input.count() === 0) return { opened: false, reason: 'no composer input' }
  // Focus only: clicking is a redundant actionability check and a covered
  // composer (an overlay or a transient layout) timed the whole check out.
  await input.focus({ timeout: 5000 }).catch(() => {})
  await input.fill('/resume')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1500)
  const search = page.locator('.dsh-cli-pick .dsh-cli-search')
  if (await search.count() === 0) return { opened: false, reason: '/resume did not open the picker' }
  for (let i = 0; i < 20; i += 1) {
    const rows = await page.locator('.dsh-cli-session').count()
    if (rows > 0) break
    await page.waitForTimeout(500)
  }
  const filter = String(fixture.cwd || '').split('/').filter(Boolean).slice(-2).join('/') || basename(String(fixture.cwd || ''))
  if (filter !== '') {
    await search.fill(filter)
    await page.waitForTimeout(700)
  }
  let target = page.locator(`.dsh-cli-session[title*="${fixture.id}"]`)
  let matches = await target.count()
  if (matches === 0 && filter !== '') {
    // The F2/F3/F4 fixtures may live in another workspace; the picker lists
    // every workspace, so clear the cwd filter and locate the row by id.
    await search.fill('')
    await page.waitForTimeout(500)
    target = page.locator(`.dsh-cli-session[title*="${fixture.id}"]`)
    matches = await target.count()
    if (matches === 0) {
      await search.fill(fixture.id.slice(-12))
      await page.waitForTimeout(600)
      matches = await target.count()
    }
  }
  if (matches === 0) {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const listed = await page.evaluate(() => Array.from(document.querySelectorAll('.dsh-cli-session')).map(node => node.title.split('\n').slice(-1)[0]))
    return { opened: false, reason: `filter=${JSON.stringify(filter)} pickerRows=${listed.length} target=${fixture.id.slice(-12)} listed=${JSON.stringify(listed.slice(0, 3))}` }
  }
  if (matches > 0) {
    await target.first().click({ timeout: 5000 })
    for (let i = 0; i < 30; i += 1) {
      const rows = await transcriptCount(page)
      if (rows > 0) break
      await page.waitForTimeout(400)
    }
    const rows = await transcriptCount(page)
    return rows > 0
      ? { opened: true, reason: `picked by id, ${rows} blocks` }
      : { opened: false, reason: `session picked but transcript stayed empty after 12s` }
  }
  // Current session is better than none: close the picker and audit what is there.
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  return { opened: false, reason: `fixture ${fixture.id.slice(-8)} not in the picker window` }
}

/** One evaluation helper bundle installed in the page once. */
async function installHelpers(page) {
  await page.evaluate(hostNoticeSource => {
    const flow = () => document.querySelector('.dsh-cli-flow')
    const column = () => document.querySelector('.dsh-cli-column')
    const notice = new RegExp(hostNoticeSource)
    const colorOf = node => (node ? getComputedStyle(node).color : '')
    const varColor = name => {
      const probe = document.createElement('span')
      probe.style.color = `var(${name})`
      probe.style.position = 'absolute'
      probe.style.visibility = 'hidden'
      probe.textContent = 'x'
      ;(column() || document.body).appendChild(probe)
      const value = getComputedStyle(probe).color
      probe.remove()
      return value
    }
    const chWidth = node => {
      const probe = document.createElement('span')
      probe.textContent = '0000000000'
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre'
      ;(node || column() || document.body).appendChild(probe)
      const width = probe.getBoundingClientRect().width / 10
      probe.remove()
      return width
    }
    const textStartX = (node, index) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      let current = walker.nextNode()
      let acc = 0
      while (current) {
        const length = current.textContent.length
        if (index < acc + length) {
          const range = document.createRange()
          const at = index - acc
          range.setStart(current, at)
          range.setEnd(current, Math.min(at + 1, length))
          const rect = range.getBoundingClientRect()
          return rect.width > 0 ? rect.left : null
        }
        acc += length
        current = walker.nextNode()
      }
      return null
    }
    const deepestStartingWith = prefix => {
      const root = flow()
      if (!root) return []
      const out = []
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
      let node = walker.nextNode()
      while (node) {
        if (String(node.textContent || '').startsWith(prefix)) {
          const child = Array.from(node.children || []).some(kid => String(kid.textContent || '').startsWith(prefix))
          if (!child) out.push(node)
        }
        node = walker.nextNode()
      }
      return out
    }
    window.__RA = {
      flow, column, notice, colorOf, varColor, chWidth, textStartX, deepestStartingWith,
      visibleText: () => (flow() ? flow().innerText : ''),
      rows: () => (flow() ? Array.from(flow().querySelectorAll('.dsh-cli-row')) : []),
    }
  }, HOST_NOTICE_SOURCE)
}

/* --------------------------------------------------------------- checks ---- */

const CHECKS = []
const check = (id, label, run) => CHECKS.push({ id, label, cat: id.charAt(0), run })

/** A1 · the tool line starts with `⏺ ` and its body sits at column 3. */
check('A1', 'tool prefix ⏺@col3', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const column = RA.column()
    if (!column) return { missing: '.dsh-cli-column' }
    const rows = Array.from((RA.flow() || document).querySelectorAll('.dsh-cli-row.tool, .dsh-cli-row.edit'))
      .filter(node => String(node.textContent || '').startsWith('⏺ '))
    if (rows.length === 0) return { missing: '.dsh-cli-row.tool with a ⏺ prefix' }
    const row = rows[0]
    const line = row.querySelector('.dsh-cli-log-toolline')
    const ch = RA.chWidth(column)
    // The row's own left edge is the terminal grid origin; the column's left is
    // outside its 20px padding and would shift every column by ~2.5ch.
    const left = row.getBoundingClientRect().left
    const x = line
      ? line.getBoundingClientRect().left
      : RA.textStartX(row, 2)
    return {
      text: String(row.textContent || '').slice(0, 40),
      col: x === null ? null : (x - left) / ch + 1,
      ch,
      rows: rows.length,
    }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.col !== null && Math.abs(out.col - 3) <= 0.75
  return {
    ok,
    measured: `prefix=${JSON.stringify(out.text.slice(0, 2))} bodyCol=${out.col === null ? 'n/a' : out.col.toFixed(2)} ch=${out.ch.toFixed(2)} (want col 3±0.75)`,
  }
})

/** A2 · result lines start with `  ⎿\u00A0`, body at column 5. */
check('A2', 'result prefix "  ⎿  "@col5', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const column = RA.column()
    if (!column) return { missing: '.dsh-cli-column' }
    const lines = Array.from((RA.flow() || document).querySelectorAll('.dsh-cli-log-rline'))
    if (lines.length === 0) return { missing: '.dsh-cli-log-rline' }
    const line = lines[0]
    const prefix = line.querySelector('.dsh-cli-log-prefix')
    const body = line.querySelector('span:last-child')
    const ch = RA.chWidth(column)
    const left = line.getBoundingClientRect().left
    const text = String(line.textContent || '')
    const prefixText = prefix ? String(prefix.textContent || '') : text.slice(0, 4)
    const x = body ? body.getBoundingClientRect().left : RA.textStartX(line, 4)
    return {
      prefixText,
      okPrefix: prefixText === '  \u23BF\u00A0',
      col: x === null ? null : (x - left) / ch + 1,
      ch,
      rows: lines.length,
    }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.okPrefix && out.col !== null && Math.abs(out.col - 5) <= 0.75
  return {
    ok,
    measured: `prefix=${JSON.stringify(out.prefixText)} bodyCol=${out.col === null ? 'n/a' : out.col.toFixed(2)} ch=${out.ch.toFixed(2)} (want "  ⎿\\u00A0" @col5±0.75)`,
  }
})

/** A3 · write/code body at column 9 (8ch), line numbers right aligned. */
check('A3', 'write body col9 + line numbers right', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const column = RA.column()
    if (!column) return { missing: '.dsh-cli-column' }
    const lines = Array.from((RA.flow() || document).querySelectorAll('.dsh-cli-log-codeline'))
    if (lines.length === 0) return { missing: '.dsh-cli-log-codeline (Write body)' }
    const ch = RA.chWidth(column)
    const block = lines[0].closest('.dsh-cli-log-block') || column
    const left = block.getBoundingClientRect().left
    const measured = lines.slice(0, 8).map(line => {
      const number = line.querySelector('.dsh-cli-log-lineno')
      const text = line.querySelector('.dsh-cli-log-codetext')
      return {
        number: number ? String(number.textContent || '') : '',
        numberRight: number ? number.getBoundingClientRect().right : null,
        bodyLeft: text ? text.getBoundingClientRect().left : null,
      }
    })
    const bodyCols = measured.filter(item => item.bodyLeft !== null).map(item => (item.bodyLeft - left) / ch + 1)
    const edges = measured.filter(item => item.numberRight !== null).map(item => item.numberRight)
    const spread = edges.length > 1 ? Math.max(...edges) - Math.min(...edges) : 0
    return {
      count: lines.length,
      bodyCol: bodyCols.length === 0 ? null : bodyCols[0],
      spread,
      sample: measured.slice(0, 3).map(item => `${JSON.stringify(item.number)}`).join(' '),
    }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.bodyCol !== null && Math.abs(out.bodyCol - 9) <= 1 && out.spread <= 1
  return {
    ok,
    measured: `bodyCol=${out.bodyCol === null ? 'n/a' : out.bodyCol.toFixed(2)} (want 9±1) numberRightSpread=${out.spread.toFixed(2)}px (want ≤1) lines=${out.count} numbers=${out.sample}`,
  }
})

/** A4 · the tool line is not painted with the warn token. */
check('A4', 'tool color != warn yellow', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const rows = Array.from((RA.flow() || document).querySelectorAll('.dsh-cli-row.tool'))
    if (rows.length === 0) return { missing: '.dsh-cli-row.tool' }
    return {
      color: RA.colorOf(rows[0]),
      warn: RA.varColor('--dsw-alias-state-warn-primary'),
      success: RA.varColor('--dsw-alias-state-success-primary'),
      error: RA.varColor('--dsw-alias-state-error-primary'),
      count: rows.length,
    }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.color !== out.warn && out.color !== out.success && out.color !== out.error
  return {
    ok,
    measured: `color=${out.color} warn=${out.warn} (must differ; success=${out.success} error=${out.error})`,
  }
})

/** A5 · `… +N lines` is a button/summary, not a string in the body. */
check('A5', 'fold is clickable control', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    const fold = /\u2026\s*\+\s*\d+\s*(?:lines?|\u884C)/
    let node = null
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
    let current = walker.nextNode()
    while (current) {
      if (fold.test(String(current.textContent || ''))) {
        const children = Array.from(current.children || [])
        if (!children.some(kid => fold.test(String(kid.textContent || '')))) { node = current; break }
      }
      current = walker.nextNode()
    }
    if (node === null) return { missing: 'a "… +N lines" fold control' }
    const control = node.closest('button, [role="button"], details > summary')
    return {
      tag: node.tagName,
      text: String(node.textContent || '').slice(0, 50),
      control: control ? `${control.tagName}${control.tagName === 'SUMMARY' ? '>details' : ''}` : null,
    }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.control !== null
  return { ok, measured: `foldTag=${out.tag} control=${out.control || 'none'} text=${JSON.stringify(out.text)}` }
})

/** A6 · 3 result lines by default; the fold appears from the 4th line on. */
check('A6', 'fold threshold 3 lines', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    const results = Array.from(root.querySelectorAll('.dsh-cli-row.output, .dsh-cli-log-result'))
    const lineCount = node => String(node.textContent || '').replace(/\r/g, '').split('\n').filter(line => line.trim() !== '').length
    const folded = []
    const unfolded = []
    for (const result of results) {
      const fold = result.querySelector('.dsh-cli-log-fold, details')
      const summary = result.querySelector('summary')
      if (fold !== null) {
        // The 3 visible lines are siblings of the fold, not inside its summary.
        const lines = result.querySelectorAll('.dsh-cli-log-rline').length
        const shown = lines > 0 ? lines : lineCount(result) - 1
        folded.push({ lines: shown, text: String(summary ? summary.textContent : result.textContent).trim().slice(0, 60) })
      } else if (!result.classList.contains('error')) unfolded.push(lineCount(result))
    }
    if (folded.length === 0 && unfolded.length === 0) return { missing: '.dsh-cli-row.output' }
    return { folded, unfolded: unfolded.slice(0, 6) }
  })
  if (out.missing) throw new Missing(out.missing)
  const sample = out.folded[0]
  const unfoldedLong = out.unfolded.filter(count => count >= 4)
  const ok = sample !== undefined && sample.lines === 3 && unfoldedLong.length === 0
  const measured = sample === undefined
    ? `no folded result; unfolded line counts=${JSON.stringify(out.unfolded)} (want 3 then fold from 4)`
    : `folded shows ${sample.lines} line(s) before "${sample.text}" (want 3); unfolded≥4=${unfoldedLong.length}`
  return { ok, measured }
})

/** A7 · thinking is a single marker, `✻ 思考` (+ `· Ns` when known). */
check('A7', 'think single marker', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    const nodes = Array.from(root.querySelectorAll('.dsh-cli-log-think > summary, .dsh-cli-row.reason > summary'))
      .concat(Array.from(root.querySelectorAll('.dsh-cli-row.reason')).filter(node => node.tagName !== 'DETAILS'))
    if (nodes.length === 0) return { missing: '.dsh-cli-log-think > summary' }
    const text = String(nodes[0].textContent || '').trim()
    return {
      text,
      count: nodes.length,
      doubleMarker: /\u22EF/.test(text) || /\u25B8/.test(text),
      spinner: text.charAt(0),
      charCountOnly: /\u00B7\s*\d{2,}$/.test(text) && !/\ds$/.test(text),
    }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = !out.doubleMarker && !out.charCountOnly && SPINNERS.includes(out.spinner)
    && /^\u273B\s*(?:\u601D\u8003|\u601D\u8003\s*\u00B7\s*\d+(?:\.\d+)?s)$/.test(out.text)
  return { ok, measured: `text=${JSON.stringify(out.text)} doubleMarker=${out.doubleMarker} charsOnly=${out.charCountOnly}` }
})

/** A8 · markdown in log mode: fences/table render, no raw ``` in the text. */
check('A8', 'markdown rendered in log', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    const text = root.innerText
    return {
      fences: (text.match(/```/g) || []).length,
      codeBlocks: root.querySelectorAll('.dsh-cli-native-code').length,
      pre: root.querySelectorAll('pre').length,
      tables: root.querySelectorAll('table').length,
    }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.fences === 0 && (out.codeBlocks + out.pre) > 0
  return { ok, measured: `rawFences=${out.fences} codeBlocks=${out.codeBlocks} pre=${out.pre} tables=${out.tables}` }
})

/** A9 · groups say `N 行`, never `N 步`. */
check('A9', 'group term 行 not 步', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    // Only the grouping control is under audit: a transcript may legitimately
    // quote the word 步 in a message body (that is data, not our label).
    const toggles = Array.from(root.querySelectorAll('.dsh-cli-group-toggle, [class*="group-toggle"], [class*="group"] > summary'))
    const labels = toggles.map(node => String(node.textContent || '').trim())
    const wrong = labels.filter(label => /\d+\s*\u6B65/.test(label))
    return { wrong: wrong.slice(0, 3), toggle: labels[0] || null, count: labels.length }
  })
  if (out.missing) throw new Missing(out.missing)
  if (out.count === 0) throw new Missing('a grouping toggle label (.dsh-cli-group-toggle)')
  const ok = out.wrong.length === 0 && /\u884C/.test(String(out.toggle))
  return { ok, measured: `group labels=${JSON.stringify(out.count)} toggle=${JSON.stringify(out.toggle)} "N 步" hits=${out.wrong.length}` }
})

/** A10 · added and removed diff lines use distinguishable colors. */
check('A10', 'diff +/- distinguishable', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    const add = root.querySelector('.dsh-cli-log-diffline.add, .dsh-cli-add')
    const del = root.querySelector('.dsh-cli-log-diffline.del, .dsh-cli-del')
    if (!add || !del) return { missing: '.dsh-cli-log-diffline.add/.del (expand a diff first)' }
    const style = node => ({ color: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor })
    return { add: style(add), del: style(del) }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.add.color !== out.del.color && out.add.background !== out.del.background
  return {
    ok,
    measured: `add=${out.add.color}/${out.add.background} del=${out.del.color}/${out.del.background} (both must differ)`,
  }
})

/** B1 · native mode is the host Conversation: a host tool row must exist.
 *  Our own tool card (title/field grid/fold) is no longer rendered in native —
 *  the harness owns that surface since 1.0.21. */
check('B1', 'host tool row exists (native = host render)', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-flow [data-chat-flow-kind]'))
    const tools = rows.filter(node => /tool/i.test(String(node.getAttribute('data-chat-flow-kind') || '')))
    const hit = tools[0] || null
    return {
      flowItems: rows.length,
      toolRows: tools.length,
      kinds: Array.from(new Set(rows.map(node => node.getAttribute('data-chat-flow-kind')))).join(','),
      text: hit === null ? null : String(hit.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      height: hit === null ? 0 : hit.getBoundingClientRect().height,
    }
  })
  if (out.toolRows === 0) throw new Missing('no host tool row in the native fixture window (fixture tail has no tool calls, or the host Conversation did not mount)')
  const ok = out.toolRows >= 1 && out.text !== null && out.text !== ''
  return {
    ok,
    measured: `native is host-rendered; hostToolRows=${out.toolRows} flowItems=${out.flowItems} kinds=${out.kinds} height=${Math.round(out.height)}px text=${JSON.stringify(out.text)}`,
  }
})

/** B2 · the host tool row is visible and carries its own status line. */
check('B2', 'host tool row visible with status text', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-flow [data-chat-flow-kind]'))
      .filter(node => /tool/i.test(String(node.getAttribute('data-chat-flow-kind') || '')))
    const hit = rows.find(node => node.getBoundingClientRect().height > 0)
    if (hit === undefined) return { missing: 'no visible host tool row' }
    const text = String(hit.textContent || '').replace(/\s+/g, ' ').trim()
    return {
      text: text.slice(0, 140),
      height: Math.round(hit.getBoundingClientRect().height),
      status: /(?:已启动|运行中|已完成|失败|running|started|done|failed|\b\d+(?:\.\d+)?s\b|\b\d{1,2}:\d{2}\b)/.test(text),
    }
  })
  if (out.missing) throw new Missing(out.missing)
  // The host tool row owns status wording now; a visible row with a non-empty
  // summary is the applicable criterion, status text is recorded for evidence.
  const ok = out.height > 0 && out.text !== ''
  return { ok, measured: `native is host-rendered; height=${out.height}px statusText=${out.status} text=${JSON.stringify(out.text)}` }
})

/** B3 · the host tool row names the call (the old field grid does not exist). */
check('B3', 'host tool row carries the call name', async ctx => {
  await ctx.requireRows()
  const calls = ctx.fixture && Array.isArray(ctx.fixture.subagentCalls) ? ctx.fixture.subagentCalls : []
  const out = await ctx.page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-flow [data-chat-flow-kind]'))
      .filter(node => /tool/i.test(String(node.getAttribute('data-chat-flow-kind') || '')))
    const text = rows.map(node => String(node.textContent || '')).join('\n')
    return {
      rows: rows.length,
      text: text.replace(/\s+/g, ' ').trim().slice(0, 300),
      hasName: /subagent|agent|task|bash|read|write|edit|grep|glob|tool|工具|调用/i.test(text),
    }
  })
  if (out.rows === 0) throw new Missing('no host tool row in the native fixture window')
  const argHit = calls.map(call => String(call.description || call.name || '')).filter(value => value.length >= 8)
    .find(value => out.text.includes(value.slice(0, 24)))
  const ok = out.hasName || argHit !== undefined
  return {
    ok,
    measured: `native is host-rendered; hostToolRows=${out.rows} hasToolName=${out.hasName} argumentHit=${argHit === undefined ? 'none' : JSON.stringify(argHit.slice(0, 24))} text=${JSON.stringify(out.text.slice(0, 160))}`,
  }
})

/** B4 · the host tool row exposes its own expand/view control. */
check('B4', 'host tool row has a native control', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-flow [data-chat-flow-kind]'))
      .filter(node => /tool/i.test(String(node.getAttribute('data-chat-flow-kind') || '')))
    const hit = rows.find(node => node.querySelector('button, details, [role="button"], [aria-expanded]') !== null)
    return hit === undefined
      ? { rows: rows.length, control: null }
      : {
        rows: rows.length,
        control: (() => {
          const node = hit.querySelector('button, details, [role="button"], [aria-expanded]')
          return `${node.tagName.toLowerCase()}${node.getAttribute('aria-expanded') === null ? '' : '[aria-expanded]'}`
        })(),
      }
  })
  if (out.rows === 0) throw new Missing('no host tool row in the native fixture window')
  if (out.control === null) throw new Missing('host tool row carries no expand/view control')
  return { ok: true, measured: `native is host-rendered; hostToolRows=${out.rows} control=${out.control} (our 调用结果/查看 card is retired in native mode)` }
})

/** C1 · an injected notice never lands inside a host user bubble. */
check('C1', 'injection not a host user bubble', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    const bubbles = Array.from(root.querySelectorAll('[data-message-bubble]'))
    const offenders = bubbles
      .map(bubble => String(bubble.textContent || '').trim())
      .filter(text => RA.notice.test(text))
    return { bubbles: bubbles.length, offenders: offenders.slice(0, 3), total: offenders.length }
  })
  if (out.missing) throw new Missing(out.missing)
  if (out.bubbles === 0) throw new Missing('no host user bubble in the fixture window')
  const ok = out.total === 0
  return { ok, measured: `native is host-rendered; hostBubbles=${out.bubbles} injectionBubbles=${out.total} first=${JSON.stringify(out.offenders[0] || '')}` }
})

/** C2 · the host paints an injected notice smaller/secondary than prose. */
check('C2', 'injection secondary+smaller (host)', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    // Deepest host element carrying a notice; chat bubbles are excluded so a
    // user-quoted system line is not mistaken for an injected row.
    let hit = null
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
    let node = walker.nextNode()
    while (node) {
      if (!node.closest('[data-message-bubble]')) {
        const text = String(node.textContent || '').trim()
        if (text !== '' && text.length < 400 && RA.notice.test(text)) {
          const deeper = Array.from(node.children || []).some(kid => RA.notice.test(String(kid.textContent || '').trim()))
          if (!deeper) { hit = node; break }
        }
      }
      node = walker.nextNode()
    }
    if (hit === null) return { missing: 'a host-rendered injection row (INFO-18)' }
    const style = getComputedStyle(hit)
    const prose = root.querySelector('[data-chat-flow-kind="assistant-step"], [data-chat-flow-kind="assistant"]')
    return {
      text: String(hit.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      color: style.color,
      fontSize: parseFloat(style.fontSize),
      primary: RA.varColor('--dsw-alias-label-primary'),
      bodySize: prose ? parseFloat(getComputedStyle(prose).fontSize) : 14,
    }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.fontSize < out.bodySize && out.color !== out.primary
  return { ok, measured: `native is host-rendered; fontSize=${out.fontSize}px body=${out.bodySize}px color=${out.color} primary=${out.primary} text=${JSON.stringify(out.text)}` }
})

/** C3 · a long injected notice stays folded (<= 3 lines) or foldable. */
check('C3', 'long injection folded to 3 lines (host)', async ctx => {
  await ctx.requireRows()
  const local = ctx.fixture && Array.isArray(ctx.fixture.longInjections) ? ctx.fixture.longInjections : []
  const pool = Array.isArray(ctx.injectionPool) ? ctx.injectionPool : []
  const samples = local.concat(pool.map(item => item.text))
    .filter((value, index, all) => value !== '' && all.indexOf(value) === index)
    .slice(0, 48)
  const out = await ctx.page.evaluate(fragments => {
    const RA = window.__RA
    const root = RA.flow()
    if (!root) return { missing: '.dsh-cli-flow' }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
    const found = []
    let node = walker.nextNode()
    while (node) {
      if (!node.closest('[data-message-bubble]')) {
        const text = String(node.textContent || '').trim()
        if (text.length > 120 && RA.notice.test(text)) {
          const deeper = Array.from(node.children || []).some(kid => RA.notice.test(String(kid.textContent || '').trim()))
          if (!deeper) found.push({ node, text })
        }
      }
      node = walker.nextNode()
    }
    if (found.length === 0) return { missing: 'no long host-rendered injection row (INFO-18)' }
    const sample = fragments.find(value => found.some(item => item.text.includes(value.slice(0, 24))))
    const picked = sample === undefined
      ? found.sort((left, right) => right.text.length - left.text.length)[0]
      : found.find(item => item.text.includes(sample.slice(0, 24)))
    const style = getComputedStyle(picked.node)
    const lineHeight = parseFloat(style.lineHeight) || 18
    const control = picked.node.closest('details') || picked.node.querySelector('details, button, [aria-expanded]')
      || (picked.node.parentElement ? picked.node.parentElement.querySelector('button, details') : null)
    return {
      text: picked.text.replace(/\s+/g, ' ').trim().slice(0, 80),
      height: picked.node.getBoundingClientRect().height,
      lineHeight,
      controlled: control !== null && control !== undefined,
      sample: sample === undefined ? null : sample.slice(0, 40),
    }
  }, samples)
  if (out.missing) throw new Missing(out.missing)
  const ok = out.height <= out.lineHeight * 3 + 4 || out.controlled
  return {
    ok,
    measured: `native is host-rendered; height=${Math.round(out.height)}px lineHeight=${out.lineHeight}px controlled=${out.controlled} sample=${JSON.stringify(out.sample)} text=${JSON.stringify(out.text)}`,
  }
})

/** D1 · the gap between two split pane contents is at most 12px. */
check('D1', 'split gap <= 12px', async ctx => {
  let panes = await ctx.page.evaluate(() => document.querySelectorAll('.dsh-cli-pane').length)
  if (panes < 2) {
    // The pane head's + adds a tab; a drag of that tab to the pane edge is the
    // documented split gesture (the handler keys on text/dsh-session).
    const sessionId = ctx.fixture && ctx.fixture.id ? ctx.fixture.id : ''
    const dispatched = await ctx.page.evaluate(id => {
      const tab = document.querySelector('.dsh-cli-pane-tab')
      const pane = document.querySelector('.dsh-cli-pane')
      if (!tab || !pane || id === '') return false
      const rect = pane.getBoundingClientRect()
      const transfer = new DataTransfer()
      transfer.setData('text/dsh-session', id)
      const fire = (node, type, x, y) => node.dispatchEvent(new DragEvent(type, {
        bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: transfer,
      }))
      fire(tab, 'dragstart', rect.left + 10, rect.top + 10)
      fire(pane, 'dragover', rect.right - 6, rect.top + rect.height / 2)
      fire(pane, 'drop', rect.right - 6, rect.top + rect.height / 2)
      return true
    }, sessionId)
    if (dispatched) await ctx.page.waitForTimeout(1200)
    panes = await ctx.page.evaluate(() => document.querySelectorAll('.dsh-cli-pane').length)
  }
  const out = await ctx.page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll('.dsh-cli-pane'))
      .filter(node => node.getBoundingClientRect().width > 0)
    if (nodes.length < 2) return { missing: `two .dsh-cli-pane nodes (split view); found ${nodes.length}` }
    const rects = nodes.slice(0, 2).map(node => node.getBoundingClientRect())
    return { gap: rects[1].left - rects[0].right, panes: nodes.length, widths: rects.map(rect => Math.round(rect.width)) }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = out.gap <= 12
  return { ok, measured: `gap=${out.gap.toFixed(2)}px (want ≤12) panes=${out.panes} widths=${out.widths.join('/')}` }
})

/** D2 · the column is exactly as wide as the scroller's content box. */
check('D2', 'native body full width', async ctx => {
  const out = await ctx.page.evaluate(() => {
    const RA = window.__RA
    const flow = RA.flow()
    if (!flow) return { missing: '.dsh-cli-flow' }
    // Native mode shows the host Conversation; in the old renderer the check
    // read our centered column, here it reads the host content root.
    const content = flow.querySelector('[data-conversation-content]')
    if (content !== null) {
      const style = getComputedStyle(content)
      return {
        host: true,
        column: Math.round(content.offsetWidth),
        flow: Math.round(flow.clientWidth),
        maxWidth: style.maxWidth,
        panes: document.querySelectorAll('.dsh-cli-pane').length,
      }
    }
    const column = RA.column()
    if (!column) return { missing: '.dsh-cli-flow + .dsh-cli-column' }
    const style = getComputedStyle(column)
    return { host: false, column: column.offsetWidth, flow: flow.clientWidth, maxWidth: style.maxWidth, panes: document.querySelectorAll('.dsh-cli-pane').length }
  })
  if (out.missing) throw new Missing(out.missing)
  const ok = Math.abs(out.column - out.flow) <= 1 && (out.maxWidth === 'none' || out.maxWidth === '100%')
  return {
    ok,
    measured: `${out.host ? 'host content' : 'column'}=${out.column}px flowClient=${out.flow}px delta=${out.column - out.flow} maxWidth=${out.maxWidth} panes=${out.panes}`,
  }
})

/** D3 · growing the composer from 1 to 6 rows leaves the flow height alone. */
check('D3', 'composer grow keeps flow height', async ctx => {
  const input = ctx.page.locator('.dsh-cli-input textarea').first()
  if (await input.count() === 0) throw new Missing('.dsh-cli-input textarea')
  await input.click({ timeout: 4000 })
  await input.fill('')
  await ctx.page.waitForTimeout(200)
  const before = await ctx.page.evaluate(() => {
    const flow = document.querySelector('.dsh-cli-flow')
    const input = document.querySelector('.dsh-cli-input textarea')
    return flow && input ? { flow: flow.clientHeight, input: input.clientHeight } : null
  })
  if (before === null) throw new Missing('.dsh-cli-flow')
  await input.fill('1\n2\n3\n4\n5\n6')
  await ctx.page.waitForTimeout(500)
  const after = await ctx.page.evaluate(() => {
    const flow = document.querySelector('.dsh-cli-flow')
    const input = document.querySelector('.dsh-cli-input textarea')
    return flow && input ? { flow: flow.clientHeight, input: input.clientHeight } : null
  })
  await input.fill('')
  await ctx.page.waitForTimeout(200)
  const grew = after !== null && after.input > before.input
  const embed = await ctx.page.evaluate(() => {
    const root = document.querySelector('.dsh-cli-root')
    const host = root && root.querySelector('.dsh-cli-embed')
    const composer = root && root.querySelector('.dsh-cli-composer')
    return host && composer ? { gap: composer.getBoundingClientRect().top - host.getBoundingClientRect().bottom } : null
  })
  // Native mode embeds the host transcript: its viewport is pinned to the
  // composer's top edge, so growing the input MUST shrink it by the same amount
  // (the alternative is the overlap this release fixes). Cards/log keep the
  // floating-composer invariant: the flow height never moves.
  const embedDelta = after === null ? null : after.flow - before.flow
  const nativeOk = embed !== null && grew && Math.abs(embedDelta + (after.input - before.input)) <= 1 && Math.abs(embed.gap) <= 1
  let plainOk = true
  let plainMeasured = 'embed mode'
  if (embed === null) {
    plainOk = after !== null && grew && Math.abs(after.flow - before.flow) <= 1
  } else {
    await setMode(ctx.page, 1)
    await ctx.page.waitForTimeout(400)
    const cardsBefore = await ctx.page.evaluate(() => document.querySelector('.dsh-cli-flow').clientHeight)
    await input.fill('1\n2\n3\n4\n5\n6')
    await ctx.page.waitForTimeout(500)
    const cardsAfter = await ctx.page.evaluate(() => ({ flow: document.querySelector('.dsh-cli-flow').clientHeight, input: document.querySelector('.dsh-cli-input textarea').clientHeight }))
    await input.fill('')
    await setMode(ctx.page, 0)
    await ctx.page.waitForTimeout(500)
    plainOk = Math.abs(cardsAfter.flow - cardsBefore) <= 1 && cardsAfter.input > 20
    plainMeasured = `cards flow ${cardsBefore}→${cardsAfter.flow}px input ${cardsAfter.input}px`
  }
  const ok = nativeOk && plainOk
  return {
    ok,
    measured: `flow ${before.flow}→${after === null ? 'n/a' : after.flow}px (delta ${embedDelta}) input ${before.input}→${after === null ? 'n/a' : after.input}px grew=${grew}`
      + ` embedGap=${embed === null ? 'n/a' : embed.gap.toFixed(1)}px · ${plainMeasured}`,
  }
})

/** E1 · Opt+P: ↓ moves the highlight, → steps effort, Enter updates the chip. */
check('E1', 'Opt+P model overlay', async ctx => {
  const input = ctx.page.locator('.dsh-cli-input textarea').first()
  if (await input.count() === 0) throw new Missing('.dsh-cli-input textarea')
  await input.click()
  await input.fill('')
  const chipBefore = await ctx.page.evaluate(() => {
    const chip = document.querySelector('.dsh-cli-cmodel .dsh-cli-cchip-label')
    return chip ? String(chip.textContent || '') : ''
  })
  await ctx.page.keyboard.press('Alt+p')
  await ctx.page.waitForTimeout(700)
  const opened = await ctx.page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-menu-row'))
    return { rows: rows.length, menu: document.querySelectorAll('.dsh-cli-menu').length }
  })
  if (opened.menu === 0) throw new Missing('.dsh-cli-menu (Opt+P overlay)')
  if (opened.rows < 2) throw new Missing('two .dsh-cli-menu-row entries (model list empty in this copy)')
  const activeIndex = async () => ctx.page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-menu-row'))
    return rows.findIndex(node => node.classList.contains('is-active'))
  })
  const first = await activeIndex()
  await ctx.page.keyboard.press('ArrowDown')
  await ctx.page.waitForTimeout(250)
  let second = await activeIndex()
  let direction = 'down'
  if (second === first) {
    // The Session's model can be the last row, where ↓ is clamped. The check
    // is that the highlight follows the arrow, so walk the other way then.
    await ctx.page.keyboard.press('ArrowUp')
    await ctx.page.waitForTimeout(250)
    second = await activeIndex()
    direction = 'up'
  }
  const effortBefore = await ctx.page.evaluate(() => {
    const node = document.querySelector('.dsh-cli-menu-effort-value')
    return node ? String(node.getAttribute('data-effort') || node.textContent || '') : null
  })
  await ctx.page.keyboard.press('ArrowRight')
  await ctx.page.waitForTimeout(250)
  const effortAfter = await ctx.page.evaluate(() => {
    const node = document.querySelector('.dsh-cli-menu-effort-value')
    return node ? String(node.getAttribute('data-effort') || node.textContent || '') : null
  })
  const selectedLabel = await ctx.page.evaluate(() => {
    const node = document.querySelector('.dsh-cli-menu-row.is-active .dsh-cli-menu-row-label')
    return node ? String(node.textContent || '') : ''
  })
  await ctx.page.keyboard.press('Enter')
  // The chip follows a Host round-trip, not a local state write; poll for it
  // instead of trusting one arbitrary 700ms sleep (a cold profile answers later).
  const readChip = () => ctx.page.evaluate(() => {
    const chip = document.querySelector('.dsh-cli-cmodel .dsh-cli-cchip-label')
    return chip ? String(chip.textContent || '') : ''
  })
  let chipAfter = chipBefore
  let chipWaitMs = 0
  for (let i = 0; i < 20 && chipAfter === chipBefore; i += 1) {
    await ctx.page.waitForTimeout(250)
    chipWaitMs += 250
    chipAfter = await readChip()
  }
  const moved = first >= 0 && second >= 0 && first !== second
  const stepped = effortBefore !== null && effortAfter !== null && effortBefore !== effortAfter
  const committed = chipAfter !== chipBefore && selectedLabel !== '' && chipAfter.includes(selectedLabel.split(' / ').slice(-1)[0])
  const ok = moved && stepped && committed
  // Why an unchanged chip is unchanged: the overlay stays open when the Host
  // write fails, and the menu footer then carries the error. Read both so a
  // red line is diagnosable instead of just "chip did not move".
  const failure = ok ? null : await ctx.page.evaluate(() => ({
    overlayOpen: document.querySelectorAll('.dsh-cli-overlay').length > 0,
    note: (() => { const node = document.querySelector('.dsh-cli-menu-foot'); return node ? String(node.textContent || '').slice(0, 160) : null })(),
    activeLabel: (() => { const node = document.querySelector('.dsh-cli-menu-row.is-active .dsh-cli-menu-row-label'); return node ? String(node.textContent || '') : null })(),
  }))
  await ctx.page.screenshot({ path: '/tmp/e1-after.png' }).catch(() => {})
  if (failure !== null) {
    // Never leave the failed overlay open: the next check would click into it.
    await ctx.page.keyboard.press('Escape').catch(() => {})
    const note = String(failure.note || '')
    if (/writer-held|agent-busy|already owned|session in use|sessionInUse/i.test(note)) {
      throw new Missing(`the host refused the model write because the fixture session is owned by another active writer/agent: ${note.slice(0, 120)}`)
    }
  }
  return {
    ok,
    measured: `active ${first}→${second} (${direction}) effort ${effortBefore}→${effortAfter} chip ${JSON.stringify(chipBefore)}→${JSON.stringify(chipAfter)} after ${chipWaitMs}ms selected=${JSON.stringify(selectedLabel)}`
      + (failure === null ? '' : ` failure=${JSON.stringify(failure)}`),
  }
})

/** E2 · Ctrl+O across the three modes. Native is the host Conversation since
 *  1.0.21, so its reading is recorded, not asserted; cards/log keep the
 *  0 -> >0 -> 0 contract on our own renderer. */
check('E2', 'Ctrl+O details 0->n->0 (cards/log; native recorded)', async ctx => {
  await ctx.requireRows()
  const counts = []
  for (let mode = 0; mode < 3; mode += 1) {
    const active = await setMode(ctx.page, mode)
    await ctx.page.waitForTimeout(250)
    const count = () => ctx.page.evaluate(() => document.querySelectorAll('.dsh-cli-flow details[open]').length)
    const closed = await count()
    await ctx.page.keyboard.press('Control+o')
    await ctx.page.waitForTimeout(500)
    const opened = await count()
    await ctx.page.keyboard.press('Control+o')
    await ctx.page.waitForTimeout(500)
    const closedAgain = await count()
    const embed = await ctx.page.evaluate(() => {
      const root = document.querySelector('.dsh-cli-root')
      return root ? root.getAttribute('data-native-embed') : null
    })
    counts.push({ mode: active.label || active.dataMode || String(mode), closed, opened, closedAgain, embed })
  }
  const native = counts[0]
  const own = counts.slice(1)
  const ok = own.length === 2 && own.every(item => item.closed === 0 && item.opened > 0 && item.closedAgain === 0)
  return {
    ok,
    measured: counts.map(item => `${item.mode}:${item.closed}->${item.opened}->${item.closedAgain}${item.embed === 'host' ? '(host)' : ''}`).join(' ')
      + ` nativeEmbed=${native.embed}`,
  }
})

/** E3 · Ctrl+R: arrows move the highlight and the preview, the draft stays. */
check('E3', 'Ctrl+R arrows + inline full text', async ctx => {
  await ctx.requireRows()
  const input = ctx.page.locator('.dsh-cli-input textarea').first()
  if (await input.count() === 0) throw new Missing('.dsh-cli-input textarea')
  await input.click()
  await input.fill('')
  await ctx.page.keyboard.press('Control+r')
  await ctx.page.waitForTimeout(900)
  const state = () => ctx.page.evaluate(() => {
    const active = document.querySelector('.dsh-cli-match-active')
    const text = active ? active.querySelector('.dsh-cli-hist-text') : null
    const input = document.querySelector('.dsh-cli-input textarea')
    return {
      overlay: document.querySelectorAll('.dsh-cli-hist').length,
      active: active ? String(active.textContent || '') : '',
      // 1.0.30: the preview pane is gone; the highlighted row wraps its own text.
      previews: document.querySelectorAll('.dsh-cli-hist-preview').length,
      wrap: text ? getComputedStyle(text).whiteSpace : '',
      value: input ? String(input.value || '') : null,
    }
  })
  const first = await state()
  if (first.overlay === 0) throw new Missing('.dsh-cli-hist (Ctrl+R overlay)')
  if (first.active === '') throw new Missing('a .dsh-cli-match-active history row')
  await ctx.page.keyboard.press('ArrowDown')
  await ctx.page.waitForTimeout(300)
  const down = await state()
  await ctx.page.keyboard.press('ArrowUp')
  await ctx.page.waitForTimeout(300)
  const up = await state()
  const moved = down.active !== first.active && up.active !== down.active
  // The pane is gone: every step must keep zero preview nodes, and the active
  // row must be the wrapping full-text view.
  const flat = first.previews === 0 && down.previews === 0 && up.previews === 0
  const wrapped = first.wrap === 'pre-wrap' && down.wrap === 'pre-wrap' && up.wrap === 'pre-wrap'
  const untouched = first.value === '' && down.value === '' && up.value === ''
  const ok = moved && flat && wrapped && untouched
  // E3 is the last check that owns this overlay; close it so the mode checks
  // that follow do not measure a dialog covering the panel.
  await ctx.page.keyboard.press('Escape').catch(() => {})
  await ctx.page.waitForTimeout(300)
  return {
    ok,
    measured: `activeChanged=${moved} noPreview=${flat} wrap=${JSON.stringify(first.wrap)} inputKept=${untouched} values=${JSON.stringify([first.value, down.value, up.value])} active=${JSON.stringify([first.active.slice(0, 24), down.active.slice(0, 24), up.active.slice(0, 24)])}`,
  }
})

/* ------------------------------------------------- F1: controlled log folds -- */

CHECKS.push({
  id: 'F1', cat: 'F',
  label: 'log Ctrl+O expands result folds too',
  run: async ctx => {
    await ctx.requireRows(3)
    const page = ctx.page
    const countOpen = () => page.evaluate(() => {
      const all = Array.from(document.querySelectorAll('details'))
      const folds = Array.from(document.querySelectorAll('details.dsh-cli-log-fold'))
      return {
        details: all.length,
        open: all.filter(node => node.open === true).length,
        folds: folds.length,
        foldsOpen: folds.filter(node => node.open === true).length,
      }
    })
    let before = await countOpen()
    if (before.folds === 0) throw new Missing('no details.dsh-cli-log-fold result fold in the log window')
    // Make the measurement start from all-closed, whatever a previous check left open.
    if (before.open > 0) {
      await page.keyboard.press('Control+O')
      await page.waitForTimeout(350)
      before = await countOpen()
    }
    await page.keyboard.press('Control+O')
    await page.waitForTimeout(450)
    const after = await countOpen()
    const everyResultOpen = await page.evaluate(() => {
      const folds = Array.from(document.querySelectorAll('details.dsh-cli-log-fold'))
      return folds.length > 0 && folds.every(node => node.open === true)
    })
    await page.screenshot({ path: '/tmp/f1-log-expand.png' }).catch(() => {})
    return {
      ok: after.open > before.open && after.foldsOpen >= after.folds && everyResultOpen,
      measured: `details ${before.open}->${after.open} open, result folds ${before.foldsOpen}/${before.folds} -> ${after.foldsOpen}/${after.folds} open, everyResultOpen=${everyResultOpen}`,
    }
  },
})

/* --------------------------------------------------------- F2: todos -- */

CHECKS.push({
  id: 'F2', cat: 'F',
  label: 'todo block exists and completed items are struck through',
  run: async ctx => {
    await ctx.requireRows(2)
    const page = ctx.page
    let block = page.locator('.dsh-cli-todo-block, .dsh-cli-todo-card, .dsh-cli-log-todo').first()
    if (await block.count() === 0) throw new Missing('no todo block (INFO-20) in the fixture window')
    // A >8 list starts folded; open it so a completed tail item is paintable.
    const more = page.locator('.dsh-cli-todo-more').first()
    if (await more.count() > 0) {
      await more.click().catch(() => {})
      await page.waitForTimeout(250)
      block = page.locator('.dsh-cli-todo-block, .dsh-cli-todo-card, .dsh-cli-log-todo').first()
    }
    const stats = await page.evaluate(() => {
      const root = document.querySelector('.dsh-cli-todo-block, .dsh-cli-todo-card, .dsh-cli-log-todo')
      const done = document.querySelector('.dsh-cli-todo-item.is-done')
      const active = document.querySelector('.dsh-cli-todo-item.is-active')
      const doneStyle = done === null ? null : getComputedStyle(done)
      const activeStyle = active === null ? null : getComputedStyle(active)
      return {
        text: root === null ? '' : String(root.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
        total: root === null ? 0 : document.querySelectorAll('.dsh-cli-todo-item').length,
        done: document.querySelectorAll('.dsh-cli-todo-item.is-done').length,
        active: document.querySelectorAll('.dsh-cli-todo-item.is-active').length,
        decoration: doneStyle === null ? '' : `${doneStyle.textDecorationLine} ${doneStyle.textDecoration}`,
        activeColor: activeStyle === null ? '' : activeStyle.color,
      }
    })
    await page.screenshot({ path: '/tmp/f2-todo.png' }).catch(() => {})
    return {
      ok: stats.total > 0 && stats.done > 0 && /line-through/.test(stats.decoration),
      measured: `items=${stats.total} done=${stats.done} active=${stats.active} textDecoration=${JSON.stringify(stats.decoration)} activeColor=${stats.activeColor} head=${JSON.stringify(stats.text)}`,
    }
  },
})

/* --------------------------------------------------- F3: background jobs -- */

CHECKS.push({
  id: 'F3', cat: 'F',
  label: 'one background-job card per jobId, no duplicate notice line',
  run: async ctx => {
    await ctx.requireRows(2)
    const page = ctx.page
    const stats = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('.dsh-cli-job-card, .dsh-cli-job-log'))
        .map(node => String(node.getAttribute('data-job-id') || ''))
        .filter(Boolean)
      const notices = Array.from(document.querySelectorAll('.dsh-cli-note-inject'))
        .map(node => String(node.textContent || ''))
        .filter(text => /background job\s+\S+/i.test(text))
      const seen = new Map()
      for (const id of cards) seen.set(id, (seen.get(id) || 0) + 1)
      const duplicates = Array.from(seen.entries()).filter(([, count]) => count > 1)
      const duplicatedNotices = cards.filter(id => notices.some(text => text.includes(id)))
      return {
        cards: cards.length,
        unique: seen.size,
        notices: notices.length,
        duplicates,
        duplicatedNotices,
        sample: cards.slice(0, 3),
      }
    })
    await page.screenshot({ path: '/tmp/f3-jobs.png' }).catch(() => {})
    if (stats.cards === 0) throw new Missing('no .dsh-cli-job-card with data-job-id in the fixture window')
    return {
      ok: stats.cards >= 1 && stats.duplicates.length === 0 && stats.duplicatedNotices.length === 0,
      measured: `cards=${stats.cards} uniqueJobIds=${stats.unique} noticeLines=${stats.notices} duplicates=${JSON.stringify(stats.duplicates)} cardAlsoNoticed=${JSON.stringify(stats.duplicatedNotices)} sample=${JSON.stringify(stats.sample)}`,
    }
  },
})

/* ------------------------------------------- F4: failed turn is red -- */

CHECKS.push({
  id: 'F4', cat: 'F',
  label: 'a failed turn paints the error line in the error token',
  run: async ctx => {
    await ctx.requireRows(2)
    const page = ctx.page
    const stats = await page.evaluate(() => {
      const node = document.querySelector('.dsh-cli-turnfail[data-turn-fail="error"]')
      if (node === null) return { found: false }
      const root = document.querySelector('.dsh-cli-root') || document.documentElement
      const token = getComputedStyle(root).getPropertyValue('--dsw-alias-state-error-primary').trim()
      const probe = document.createElement('span')
      probe.style.color = 'var(--dsw-alias-state-error-primary)'
      probe.style.display = 'none'
      ;(document.querySelector('.dsh-cli-root') || document.body).appendChild(probe)
      const expected = getComputedStyle(probe).color
      probe.remove()
      return {
        found: true,
        color: getComputedStyle(node).color,
        token,
        expected,
        text: String(node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      }
    })
    await page.screenshot({ path: '/tmp/f4-turnfail.png' }).catch(() => {})
    if (stats.found !== true) throw new Missing('no .dsh-cli-turnfail[data-turn-fail="error"] row in the fixture window (no error turn)')
    return {
      ok: stats.token !== '' && stats.color === stats.expected && stats.color !== '',
      measured: `color=${stats.color} errorToken=${JSON.stringify(stats.token)} resolved=${stats.expected} text=${JSON.stringify(stats.text)}`,
    }
  },
})

/* ------------------------------------- G1-G6: image input, history, draft -- */

// One tiny valid PNG; the bytes are irrelevant, the chip and the record are not.
const G = {
  token: ['IMG','FIX','MARK','1701'].join('-'),
  draftText: 'G-DRAFT-1701',
  legacyText: '旧格式文字',
  sid: '',
  title: '',
}

/** BUG-G1: synthetic paste needs a focused textarea, and Enter is dispatched by
 *  the textarea's own handler — prove the focus before any keyboard submit. */
async function focusComposer(page) {
  const area = page.locator('.dsh-cli-input textarea').first()
  if (await area.count() === 0) throw new Missing('.dsh-cli-input textarea')
  await area.click()
  await page.waitForTimeout(120)
  const focused = await page.evaluate(() => {
    const node = document.querySelector('.dsh-cli-input textarea')
    return document.activeElement === node
  })
  if (!focused) throw new Error('precondition: textarea must be focused before Enter')
  return area
}

const pasteImages = (page, names) => page.evaluate(async names => {
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGM8IafBgA0wYRUdtBIA2HwBHmyUUMcAAAAASUVORK5CYII='
  const bytes = Uint8Array.from(atob(b64), char => char.charCodeAt(0))
  const transfer = new DataTransfer()
  for (const name of names) transfer.items.add(new File([bytes], name, { type: 'image/png' }))
  const area = document.querySelector('.dsh-cli-input textarea')
  if (!area) return false
  area.focus()
  const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: transfer })
  area.dispatchEvent(event)
  return true
}, names)

const inputState = page => page.evaluate(() => {
  const area = document.querySelector('.dsh-cli-input textarea')
  const chips = Array.from(document.querySelectorAll('.dsh-cli-paste-chip'))
  const images = chips.map(chip => chip.querySelector('img.dsh-cli-paste-img')).filter(Boolean)
  return {
    value: area ? String(area.value || '') : '',
    tokens: area ? (String(area.value || '').match(/\[img#/g) || []).length : -1,
    sentinels: area ? (String(area.value || '').match(/▣/g) || []).length : -1,
    slotted: area ? String(area.value || '').split('\u25A3').length - 1 : -1,
    chips: chips.length,
    images: images.length,
    heights: images.map(image => image.getBoundingClientRect().height),
  }
})

// The pane key and the session key hold the same record at different write
// moments; return the most complete one, not whichever key localStorage lists
// first.
const draftOf = (page, needle) => page.evaluate(needle => {
  const found = []
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith('dsh-cli.draft.')) continue
    const raw = localStorage.getItem(key) || ''
    if (!raw.includes(needle)) continue
    try {
      const record = JSON.parse(raw)
      if (!record || !Array.isArray(record.images)) continue
      const sid = key.slice('dsh-cli.draft.'.length).split('#')[0]
      found.push({ key, sid, record })
    } catch {
      // not our record
    }
  }
  found.sort((left, right) => {
    const score = item => String(item.record.text || '').length + item.record.images.filter(image => image.data).length * 1000
    return score(right) - score(left)
  })
  return found[0] || null
}, needle)

const historyOf = (page, needle) => page.evaluate(needle => {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith('dsh-cli.history.')) continue
    const raw = localStorage.getItem(key) || ''
    if (!raw.includes(needle)) continue
    try {
      const list = JSON.parse(raw)
      if (!Array.isArray(list)) continue
      return { key, raw, list, sid: key.slice('dsh-cli.history.'.length) }
    } catch {
      // next key
    }
  }
  return null
}, needle)

// The pane's ＋ opens the picker without touching the draft; the old
// `/resume` path typed into the composer and overwrote the very draft G4
// is meant to prove survives.
const openSessionPicker = async page => {
  const add = page.locator('.dsh-cli-pane-add').first()
  if (await add.count() === 0) throw new Missing('.dsh-cli-pane-add (session picker)')
  await add.click()
  await page.waitForTimeout(900)
}

/** Click a picker row by the session id inside its title; `away` skips it. */
const pickSessionByTitle = (page, key, away) => page.evaluate(({ key, away }) => {
  const rows = Array.from(document.querySelectorAll('button.dsh-cli-session'))
  const wanted = rows.find(row => {
    const title = String(row.getAttribute('title') || '')
    return away ? !title.includes(key) : title.includes(key)
  })
  if (!wanted) return ''
  const label = String(wanted.textContent || '').slice(0, 80)
  wanted.click()
  return label
}, { key, away: away === true })

/** Activate an already-open pane tab by session id; `away` avoids it. */
const activateTab = (page, key, away) => page.evaluate(({ key, away }) => {
  const tabs = Array.from(document.querySelectorAll('.dsh-cli-pane-tab'))
  const wanted = tabs.find(tab => {
    const id = String(tab.getAttribute('title') || '')
    return away ? id !== key : id === key
  })
  if (!wanted) return ''
  const label = String(wanted.textContent || '').slice(0, 40)
  wanted.click()
  return label
}, { key, away: away === true })

/** Switch away: an open tab first, otherwise add a session through the ＋. */
const switchAway = async (page, key) => {
  const tab = await activateTab(page, key, true)
  if (tab !== '') return tab
  await openSessionPicker(page)
  const taken = await page.evaluate(() => Array.from(document.querySelectorAll('.dsh-cli-pane-tab')).map(tab => String(tab.getAttribute('title') || '')))
  return page.evaluate(({ key, taken }) => {
    const rows = Array.from(document.querySelectorAll('button.dsh-cli-session'))
    const wanted = rows.find(row => {
      const id = String(row.getAttribute('title') || '').split('\n').pop()
      return id !== key && !taken.includes(id)
    })
    if (!wanted) return ''
    const label = String(wanted.textContent || '').slice(0, 40)
    wanted.click()
    return label
  }, { key, taken })
}

/** Switch back to the session that owns the draft. */
const switchBack = async (page, key) => {
  const tab = await activateTab(page, key, false)
  if (tab !== '') return tab
  await openSessionPicker(page)
  return pickSessionByTitle(page, key, false)
}

/** G1 · two pasted images: no visible token, two real thumbnails. */
check('G1', 'paste 2 images: sentinel only, 2 thumbnails', async ctx => {
  const page = ctx.page
  const area = page.locator('.dsh-cli-input textarea').first()
  if (await area.count() === 0) throw new Missing('.dsh-cli-input textarea')
  await focusComposer(page)
  await area.fill('')
  await focusComposer(page)
  await pasteImages(page, ['g1-a.png', 'g1-b.png'])
  await page.waitForTimeout(1200)
  const state = await inputState(page)
  const pasted = await draftOf(page, 'g1-a.png')
  if (pasted === null) throw new Missing('no structured dsh-cli.draft record after the paste')
  G.sid = pasted.sid
  await focusComposer(page)
  await page.keyboard.type(` ${G.token}`)
  await page.waitForTimeout(900)
  // Read after typing: the record now carries the human text and the bytes.
  const draft = await draftOf(page, 'g1-a.png')
  if (draft === null) throw new Missing('no structured dsh-cli.draft record after typing')
  await focusComposer(page)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1800)
  const afterSend = await inputState(page)
  const history = await historyOf(page, G.token)
  if (history !== null) G.sid = history.sid
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(600)
  const heightsOk = state.heights.length === 2 && state.heights.every(height => height > 0 && height <= 56)
  const structured = draft.record.text === G.token && draft.record.images.length === 2
    && draft.record.images.every(image => typeof image.data === 'string' && image.data !== '')
  return {
    ok: state.tokens === 0 && state.sentinels === 2 && state.images === 2 && heightsOk && structured
      && afterSend.value === '' && G.sid !== '',
    measured: `[img#=${state.tokens} imgs=${state.images} heights=${state.heights.map(value => Math.round(value)).join('/')}`
      + ` slotted=${state.slotted} draft={text:${JSON.stringify(draft.record.text)},images:${draft.record.images.length},data:${draft.record.images.filter(image => image.data).length}}`
      + ` sent=${afterSend.value === ''} historyKey=${history === null ? 'none' : 'yes'} sid=${G.sid.slice(0, 8)}`,
  }
})

/** G2 · Ctrl+R: the local row says "2 images" and carries no token. */
check('G2', 'Ctrl+R row shows 2 images, no [img#', async ctx => {
  const page = ctx.page
  const area = page.locator('.dsh-cli-input textarea').first()
  await area.click()
  await area.fill('')
  await page.keyboard.press('Control+r')
  await page.waitForTimeout(900)
  const search = page.locator('.dsh-cli-hist .dsh-cli-search').first()
  if (await search.count() === 0) throw new Missing('.dsh-cli-hist (Ctrl+R overlay)')
  await search.fill(G.token)
  await page.waitForTimeout(700)
  const rows = await page.evaluate(() => {
    const overlay = document.querySelector('.dsh-cli-hist')
    const active = document.querySelector('.dsh-cli-match-active')
    return {
      overlay: overlay !== null,
      html: overlay ? String(overlay.textContent || '') : '',
      rowText: active ? String(active.textContent || '') : '',
      imageBadges: Array.from(document.querySelectorAll('.dsh-cli-hist-images')).map(node => String(node.textContent || '')),
      crossBadges: Array.from(document.querySelectorAll('.dsh-cli-hist-hit .dsh-cli-hist-images')).map(node => String(node.textContent || '')),
    }
  })
  if (rows.overlay !== true) throw new Missing('.dsh-cli-hist after Ctrl+R')
  const badge = rows.imageBadges.find(text => /2\s*(?:张图片|images)/.test(text)) || ''
  return {
    ok: rows.rowText.includes(G.token) && badge !== '' && !rows.html.includes('[img#'),
    measured: `row=${JSON.stringify(rows.rowText.slice(0, 60))} badges=${JSON.stringify(rows.imageBadges)}`
      + ` localBadge=${JSON.stringify(badge)} crossRows=${rows.crossBadges.length} token=${rows.html.includes('[img#')}`,
  }
})

/** G3 · Enter adopts the row: two chips come back and the prompt can send. */
check('G3', 'adopt history row: 2 chips and send', async ctx => {
  const page = ctx.page
  const pre = await page.evaluate(() => ({
    rows: Array.from(document.querySelectorAll('.dsh-cli-matches button')).map(node => String(node.textContent || '').slice(0, 50)),
    active: String((document.querySelector('.dsh-cli-match-active') || {}).textContent || '').slice(0, 50),
    query: String((document.querySelector('.dsh-cli-hist .dsh-cli-search') || {}).value || ''),
  }))
  await page.keyboard.press('Enter')
  await page.waitForTimeout(900)
  const restored = await inputState(page)
  // The overlay closed and focus went back to the page, not the composer.
  await focusComposer(page)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1800)
  const sent = await inputState(page)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  return {
    ok: restored.images === 2 && restored.value.includes(G.token) && restored.slotted === 2
      && restored.tokens === 0 && sent.value === '',
    measured: `chips=${restored.images} value=${JSON.stringify(restored.value.slice(0, 40))}`
      + ` codes=${restored.value.slice(0, 6).split('').map(ch => ch.codePointAt(0).toString(16)).join('.')}`
      + ` preQuery=${JSON.stringify(pre.query)} preActive=${JSON.stringify(pre.active)} preRows=${JSON.stringify(pre.rows.slice(0, 2))}`
      + ` slotted=${restored.slotted} tokens=${restored.tokens} sent=${sent.value === ''}`,
  }
})

/** G4 · a draft with an image survives a session round trip. */
check('G4', 'draft image survives a session switch', async ctx => {
  const page = ctx.page
  const area = page.locator('.dsh-cli-input textarea').first()
  await focusComposer(page)
  await area.fill('')
  await focusComposer(page)
  await pasteImages(page, ['g4-draft.png'])
  await page.waitForTimeout(800)
  await page.keyboard.type(` ${G.draftText}`)
  await page.waitForTimeout(900)
  const before = await draftOf(page, 'g4-draft.png')
  if (before === null) throw new Missing('no structured draft record for the pasted draft image')
  const away = await switchAway(page, G.sid)
  if (away === '') throw new Missing('no other session to switch to')
  await page.waitForTimeout(1800)
  const awayState = await inputState(page)
  const back = await switchBack(page, G.sid)
  if (back === '') throw new Missing('the original session is not reachable')
  await page.waitForTimeout(2000)
  const after = await inputState(page)
  const restored = after.value.includes(G.draftText) && after.chips === 1 && after.images === 1
  return {
    ok: before.record.images.length === 1 && before.record.images[0].data !== undefined && restored
      && awayState.chips === 0 && awayState.value === '',
    measured: `draft={text:${JSON.stringify(before.record.text)},images:${before.record.images.length}}`
      + ` away={value:${JSON.stringify(awayState.value.slice(0, 30))},chips:${awayState.chips}}`
      + ` after={value:${JSON.stringify(after.value.slice(0, 40))},chips:${after.chips},imgs:${after.images}}`
      + ` sid=${G.sid.slice(0, 20)} awayPicked=${JSON.stringify(away.slice(0, 30))} backPicked=${JSON.stringify(back.slice(0, 30))}`
      + ` switched=${away !== '' && back !== ''}`,
  }
})

/** G5 · dsh-cli.history.<sid> is a structured array with images. */
check('G5', 'history localStorage is structured', async ctx => {
  const page = ctx.page
  const area = page.locator('.dsh-cli-input textarea').first()
  await area.click()
  await area.fill('')
  const stored = await historyOf(page, G.token)
  if (stored === null) throw new Missing(`no dsh-cli.history key carrying ${G.token}`)
  const withImages = stored.list.filter(entry => entry && Array.isArray(entry.images) && entry.images.length === 2)
  const textEntry = stored.list.filter(entry => entry && typeof entry.text === 'string' && entry.text === G.token)
  return {
    ok: stored.raw.startsWith('[') && textEntry.length > 0 && withImages.length > 0
      && !stored.raw.includes('[img#') && !stored.raw.includes('[object Object]'),
    measured: `key=${stored.key.slice(0, 40)} entries=${stored.list.length} images2=${withImages.length}`
      + ` textEntry=${textEntry.length} imgToken=${stored.raw.includes('[img#')} objectObject=${stored.raw.includes('[object Object]')}`,
  }
})

/** G6 · an old string-array history still reads its words after a reopen. */
check('G6', 'legacy history migrates its text', async ctx => {
  const page = ctx.page
  const sid = G.sid
  if (sid === '') throw new Missing('no session id from G1')
  await page.evaluate(({ sid, text }) => {
    localStorage.setItem(`dsh-cli.history.${sid}`, JSON.stringify([`[img#img-old-1] ${text}`, '/compact']))
  }, { sid, text: G.legacyText })
  if (await switchAway(page, sid) === '') throw new Missing('no other session to switch to')
  await page.waitForTimeout(1500)
  if (await switchBack(page, sid) === '') throw new Missing('the original session is not reachable')
  await page.waitForTimeout(1800)
  await page.keyboard.press('Control+r')
  await page.waitForTimeout(900)
  const search = page.locator('.dsh-cli-hist .dsh-cli-search').first()
  if (await search.count() === 0) throw new Missing('.dsh-cli-hist after reopen')
  await search.fill(G.legacyText)
  await page.waitForTimeout(700)
  const state = await page.evaluate(() => {
    const overlay = document.querySelector('.dsh-cli-hist')
    const active = document.querySelector('.dsh-cli-match-active')
    return {
      html: overlay ? String(overlay.textContent || '') : '',
      rowText: active ? String(active.textContent || '') : '',
    }
  })
  await page.keyboard.press('Enter')
  await page.waitForTimeout(700)
  const value = (await inputState(page)).value
  return {
    ok: state.rowText.includes(G.legacyText) && !state.html.includes('[img#') && value === G.legacyText,
    measured: `row=${JSON.stringify(state.rowText.slice(0, 50))} token=${state.html.includes('[img#')}`
      + ` adopted=${JSON.stringify(value.slice(0, 40))}`,
  }
})

/* ------------------------------------------- H1-H3: the grouped model menu -- */

// The model menu is the one overlay H reads. Keep the open/read helpers here
// so each check can run alone (and in any order) without inheriting state.
const MODEL_MENU = '.dsh-cli-menu.dsh-cli-menu-preset'

const waitModelMenu = async page => {
  for (let i = 0; i < 20; i += 1) {
    if (await page.locator(`${MODEL_MENU} .dsh-cli-menu-row`).count() > 0) return
    await page.waitForTimeout(250)
  }
  throw new Missing('.dsh-cli-menu-row (the model catalogue is empty)')
}

const openModelMenu = async page => {
  if (await page.locator(MODEL_MENU).count() === 0) {
    const input = page.locator('.dsh-cli-input textarea').first()
    if (await input.count() === 0) throw new Missing('.dsh-cli-input textarea')
    await input.click()
    await input.fill('')
    await page.keyboard.press('Alt+p')
    await page.waitForTimeout(700)
    if (await page.locator(MODEL_MENU).count() === 0) throw new Missing('.dsh-cli-menu (Opt+P overlay)')
  }
  await waitModelMenu(page)
}

const menuState = page => page.evaluate(menuSelector => {
  const menu = document.querySelector(menuSelector)
  const headers = Array.from(menu.querySelectorAll('.dsh-cli-menu-group'))
  const rows = Array.from(menu.querySelectorAll('.dsh-cli-menu-row'))
  return {
    headers: headers.map(node => ({
      text: String(node.textContent || '').trim(),
      provider: String(node.getAttribute('data-provider') || ''),
      tag: node.tagName,
      role: String(node.getAttribute('role') || ''),
      selected: node.hasAttribute('aria-selected') || node.hasAttribute('data-active'),
      tabbable: node.hasAttribute('tabindex'),
    })),
    rows: rows.map(row => ({
      text: String((row.querySelector('.dsh-cli-menu-row-label') || row).textContent || '').trim(),
      provider: String(row.getAttribute('data-provider') || ''),
      active: row.classList.contains('is-active'),
    })),
    active: rows.findIndex(row => row.classList.contains('is-active')),
  }
}, MODEL_MENU)

/** H1 · one header per catalogue provider, and a header is not a row. */
check('H1', 'provider headers = catalogue groups', async ctx => {
  const page = ctx.page
  await openModelMenu(page)
  const before = await menuState(page)
  if (before.rows.length === 0) throw new Missing('.dsh-cli-menu-row')
  const providers = Array.from(new Set(before.rows.map(row => row.provider).filter(Boolean)))
  // Clicking a title must not select or close anything: it has no handler.
  const clicked = await page.evaluate(menuSelector => {
    const header = document.querySelector(`${menuSelector} .dsh-cli-menu-group`)
    if (!header) return false
    header.click()
    return true
  }, MODEL_MENU)
  await page.waitForTimeout(250)
  const after = await menuState(page)
  const stillOpen = await page.locator(MODEL_MENU).count() > 0
  const ok = before.headers.length > 0
    && before.headers.length === providers.length
    && before.headers.map(header => header.provider).join(',') === providers.join(',')
    && before.headers.every(header => header.tag !== 'BUTTON' && header.role === 'presentation'
      && header.selected === false && header.tabbable === false)
    && clicked && stillOpen && after.active === before.active
  await page.screenshot({ path: '/tmp/menu-wide.png' }).catch(() => {})
  await page.screenshot({ path: '/tmp/menu-grouped.png' }).catch(() => {})
  return {
    ok,
    measured: `${before.headers.length} headers ${JSON.stringify(before.headers.map(header => header.text))}`
      + ` providers=${JSON.stringify(providers)} buttons=${before.headers.filter(header => header.tag === 'BUTTON').length}`
      + ` selectable=${before.headers.filter(header => header.selected).length}`
      + ` clickKeptOpen=${stillOpen && after.active === before.active}`,
  }
})

/** H2 · model rows carry the model name only, never `provider / `. */
check('H2', 'model rows drop the provider prefix', async ctx => {
  const page = ctx.page
  await openModelMenu(page)
  const state = await menuState(page)
  if (state.rows.length === 0) throw new Missing('.dsh-cli-menu-row')
  const prefixed = state.rows.filter(row => row.text.includes(' / '))
  const ok = state.rows.length >= 2 && prefixed.length === 0 && state.rows.every(row => row.text !== '')
  return {
    ok,
    measured: `rows=${state.rows.length} prefixed=${prefixed.length}`
      + ` first=${JSON.stringify(state.rows[0].text)} all=${JSON.stringify(state.rows.map(row => row.text))}`,
  }
})

/** H3 · the selected row is fully visible; its clipped label is rewound. */
check('H3', 'selected row scrolls into view', async ctx => {
  const page = ctx.page
  await openModelMenu(page)
  const before = await menuState(page)
  if (before.rows.length === 0) throw new Missing('.dsh-cli-menu-row')
  // Walk to the longest model name with the same keys a user has.
  const longest = before.rows.reduce((best, row, index) => row.text.length > before.rows[best].text.length ? index : best, 0)
  let at = before.active
  for (let step = 0; step < 12 && at !== longest; step += 1) {
    await page.keyboard.press(at < longest ? 'ArrowDown' : 'ArrowUp')
    await page.waitForTimeout(160)
    at = (await menuState(page)).active
  }
  if (at !== longest) throw new Missing(`could not highlight the longest row (active=${at}, longest=${longest})`)
  const metrics = await page.evaluate(menuSelector => {
    const menu = document.querySelector(menuSelector)
    const list = menu.querySelector('.dsh-cli-menu-list')
    const row = menu.querySelector('.dsh-cli-menu-row.is-active')
    if (!row) return null
    const label = row.querySelector('.dsh-cli-menu-row-label')
    const rowRect = row.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    return {
      text: String(label ? label.textContent : row.textContent || '').trim(),
      row: { scrollWidth: row.scrollWidth, clientWidth: row.clientWidth, scrollLeft: row.scrollLeft },
      label: { scrollWidth: label.scrollWidth, clientWidth: label.clientWidth, scrollLeft: label.scrollLeft },
      list: { scrollTop: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight },
      inside: rowRect.top >= listRect.top - 0.5 && rowRect.bottom <= listRect.bottom + 0.5,
    }
  }, MODEL_MENU)
  if (metrics === null) throw new Missing('.dsh-cli-menu-row.is-active')
  await page.screenshot({ path: '/tmp/menu-selected-scroll.png' }).catch(() => {})
  const tailVisible = metrics.label.scrollWidth <= metrics.label.clientWidth
    || metrics.label.scrollLeft >= metrics.label.scrollWidth - metrics.label.clientWidth - 1
  // Shrink the viewport until the list must scroll, then move to the last row:
  // the row has to stay inside the list without anyone calling scrollIntoView
  // by hand.
  const original = page.viewportSize()
  await page.setViewportSize({ width: 1440, height: 480 })
  await page.waitForTimeout(500)
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(140)
  }
  const bottom = await page.evaluate(menuSelector => {
    const menu = document.querySelector(menuSelector)
    const list = menu.querySelector('.dsh-cli-menu-list')
    const row = menu.querySelector('.dsh-cli-menu-row.is-active')
    const rows = Array.from(menu.querySelectorAll('.dsh-cli-menu-row'))
    const rowRect = row.getBoundingClientRect()
    const listRect = list.getBoundingClientRect()
    return {
      index: rows.indexOf(row), count: rows.length,
      scrollTop: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight,
      inside: rowRect.top >= listRect.top - 0.5 && rowRect.bottom <= listRect.bottom + 0.5,
    }
  }, MODEL_MENU)
  await page.setViewportSize({ width: original.width, height: original.height })
  await page.waitForTimeout(400)
  const vertical = bottom.scrollHeight > bottom.clientHeight
    && bottom.scrollTop > 0 && bottom.inside && bottom.index === bottom.count - 1
  return {
    ok: metrics.inside && tailVisible && metrics.row.scrollLeft === 0 && vertical,
    measured: `text=${JSON.stringify(metrics.text)}`
      + ` row[${metrics.row.scrollWidth}/${metrics.row.clientWidth} left=${metrics.row.scrollLeft}]`
      + ` label[${metrics.label.scrollWidth}/${metrics.label.clientWidth} left=${metrics.label.scrollLeft}]`
      + ` inside=${metrics.inside} tailVisible=${tailVisible}`
      + ` narrow[list ${bottom.clientHeight}/${bottom.scrollHeight} top=${bottom.scrollTop} inside=${bottom.inside} row=${bottom.index + 1}/${bottom.count}]`,
  }
})

/* ------------------------------- I1-I3: the Host markdown code block ---- */

/** The first Host-rendered code block, or a `missing` with its selector. */
async function hostCodeBlock(page) {
  const block = page.locator('.md-code-block').first()
  if (await block.count() === 0) throw new Missing('no .md-code-block (Host markdown not mounted)')
  const state = await block.evaluate(node => {
    const banner = node.querySelector('[class*="banner"], [class*="Banner"], header')
    const wrap = node.querySelector('[data-code-wrap]') || node.closest('[data-code-wrap]')
    const pre = node.querySelector('pre')
    return {
      text: node.innerText.split('\n').slice(0, 2).join(' \u00b7 '),
      banner: banner ? banner.textContent.trim() : null,
      wrap: wrap ? wrap.getAttribute('data-code-wrap') : null,
      wrapTag: wrap ? wrap.tagName : null,
      preClass: pre ? pre.className : null,
      whiteSpace: pre ? getComputedStyle(pre).whiteSpace : null,
      source: pre ? pre.textContent : null,
      firstLine: String(node.innerText || '').split('\n')[0],
      headHtml: (() => { const head = node.firstElementChild; return head ? String(head.outerHTML).slice(0, 420) : null })(),
      language: (() => {
        const candidates = Array.from(node.querySelectorAll('span, div')).filter(element => element.children.length === 0)
        for (const element of candidates) {
          const value = String(element.textContent || '').trim()
          if (value !== '' && value.length <= 24 && !/^(折行|复制|wrap|copy)$/i.test(value)) return value
        }
        return null
      })(),
      wrapIndex: Array.from(node.querySelectorAll('button')).findIndex(button => /折行|wrap/i.test(`${button.textContent} ${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''}`)),
      buttons: Array.from(node.querySelectorAll('button')).map(button => ({
        text: button.textContent.trim(),
        label: String(button.getAttribute('aria-label') || button.getAttribute('title') || ''),
        pressed: button.getAttribute('aria-pressed'),
      })),
      pre: pre ? { shiki: String(pre.className).indexOf('shiki') >= 0, spans: pre.querySelectorAll('span').length } : null,
    }
  })
  return { block, state }
}

/** The toolbar button whose text or accessible name matches `pattern`. */
function hostButton(block, pattern) {
  return block.locator('button', { hasText: pattern }).first()
}

/** I1 · the banner carries the fence language and both toolbar buttons work. */
check('I1', 'host code banner + toolbar', async ctx => {
  await ctx.requireRows()
  const page = ctx.page
  const { block, state } = await hostCodeBlock(page)
  // The block may be below the fold; its toolbar cannot be clicked otherwise.
  await block.scrollIntoViewIfNeeded().catch(() => {})
  await page.waitForTimeout(250)
  const before = state
  const labels = before.buttons.map(button => button.text !== '' ? button.text : button.label)
  if (!labels.some(label => /折行|wrap/i.test(label)) || !labels.some(label => /复制|copy/i.test(label))) {
    throw new Missing(`toolbar buttons ${JSON.stringify(before.buttons)}`)
  }
  await page.screenshot({ path: '/tmp/md-native.png' }).catch(() => {})
  const wrapAt = before.wrapIndex >= 0 ? before.wrapIndex : 0
  await block.evaluate((node, index) => { node.querySelectorAll('button')[index].click() }, wrapAt)
  await page.waitForTimeout(250)
  const wrapped = await block.evaluate(node => {
    const wrap = node.querySelector('[data-code-wrap]') || node.closest('[data-code-wrap]')
    const pre = node.querySelector('pre')
    return { flag: wrap ? wrap.getAttribute('data-code-wrap') : null, whiteSpace: pre ? getComputedStyle(pre).whiteSpace : null }
  })
  await page.screenshot({ path: '/tmp/md-wrap.png' }).catch(() => {})
  await block.evaluate((node, index) => { node.querySelectorAll('button')[index].click() }, wrapAt).catch(() => {})
  await page.waitForTimeout(200)
  const restored = await block.evaluate(node => {
    const wrap = node.querySelector('[data-code-wrap]') || node.closest('[data-code-wrap]')
    return wrap ? wrap.getAttribute('data-code-wrap') : null
  })
  const banner = String(before.language === null ? '' : before.language).trim()
  // A fence with no info string renders the Host's own "code" label; either is
  // a banner, and the evidence line names which one this fixture carries.
  const ok = banner !== '' && banner.length <= 24
    && before.wrap === 'true' && wrapped.flag === 'false'
    && before.whiteSpace === 'pre-wrap' && wrapped.whiteSpace === 'pre'
    && restored === 'true'
  return {
    ok,
    measured: `blocks=${await page.locator('.md-code-block').count()} banner=${JSON.stringify(banner)}`
      + ` buttons=${JSON.stringify(labels)} first=${JSON.stringify(before.firstLine)} head=${JSON.stringify(before.headHtml)}`
      + ` wrap=${before.wrap}->${wrapped.flag}->${restored}`
      + ` whiteSpace=${before.whiteSpace}->${wrapped.whiteSpace}`,
  }
})

/** I2 · copy puts the source on the clipboard and reports 已复制, then resets. */
check('I2', 'host code copy', async ctx => {
  await ctx.requireRows()
  const page = ctx.page
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
  const { block, state } = await hostCodeBlock(page)
  await block.scrollIntoViewIfNeeded().catch(() => {})
  await page.waitForTimeout(250)
  const source = String(state.source === null ? '' : state.source)
  if (source.trim() === '') throw new Missing('empty <pre> in .md-code-block')
  await block.evaluate(node => {
    const button = Array.from(node.querySelectorAll('button')).find(item => /复制|copy/i.test(`${item.textContent} ${item.getAttribute('aria-label') || ''}`))
    if (button) button.click()
  })
  await page.waitForTimeout(250)
  const copiedLabel = await block.evaluate(() => {
    const node = Array.from(document.querySelectorAll('button')).find(button => /已复制|复制成功|copied/i.test(`${button.textContent} ${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''}`))
    return node ? String(node.textContent.trim() || node.getAttribute('aria-label') || node.getAttribute('title')) : null
  })
  const clipboard = await page.evaluate(() => navigator.clipboard.readText()).catch(error => `error: ${error && error.message ? error.message : String(error)}`)
  await page.screenshot({ path: '/tmp/md-copy.png' }).catch(() => {})
  // Log mode must reach the same block: switch, count, switch back.
  const logMode = await setMode(page, 2)
  const logBlocks = await page.locator('.md-code-block').count()
  await page.screenshot({ path: '/tmp/md-log.png' }).catch(() => {})
  await setMode(page, 0)
  await page.waitForTimeout(2600)
  const resetLabel = await block.evaluate(() => {
    const node = Array.from(document.querySelectorAll('button')).find(button => /^(复制|copy)$/i.test(button.textContent.trim())
      || /^(复制|copy)$/i.test(String(button.getAttribute('aria-label') || '').trim()))
    return node ? String(node.textContent.trim() || node.getAttribute('aria-label')) : null
  })
  const ok = clipboard === source && copiedLabel !== null && /复制|copied/i.test(resetLabel || '')
  return {
    ok,
    measured: `clipboard=${String(clipboard).length}ch equal=${clipboard === source} source=${source.length}ch`
      + ` label=${JSON.stringify(copiedLabel)}->${JSON.stringify(resetLabel)}`
      + ` logMode=${JSON.stringify(logMode)} logBlocks=${logBlocks}`,
  }
})

/** I3 · a code block with a language, scrolled into view, gets a shiki class
 *  and coloured spans. The check picks the fence by its banner language: a
 *  fence without an info string never highlights (the Host renders it plain),
 *  so testing the last block blindly asserted the wrong thing. */
check('I3', 'host code shiki highlight on scroll', async ctx => {
  await ctx.requireRows()
  const page = ctx.page
  // Banner text carries the fence language; the Host falls back to its own
  // "代码"/"code" label when the fence has no info string, which is exactly the
  // block that cannot highlight.
  const scan = () => page.evaluate(() => Array.from(document.querySelectorAll('.dsh-cli-root .md-code-block')).map((node, index) => {
    const pre = node.querySelector('pre')
    const head = node.firstElementChild
    const rect = node.getBoundingClientRect()
    return {
      index,
      lang: head ? String(head.textContent || '').trim() : '',
      shiki: pre ? String(pre.className).indexOf('shiki') >= 0 : false,
      spans: pre ? pre.querySelectorAll('span').length : 0,
      inView: rect.top < window.innerHeight && rect.bottom > 0,
    }
  }))
  const isLanguage = lang => lang !== '' && lang.length <= 24 && !/^(代码块?|code|CODE|text)$/i.test(lang)
  let blocks = await scan()
  if (blocks.length === 0) throw new Missing('no .md-code-block (Host markdown not mounted)')
  let candidates = blocks.filter(block => isLanguage(block.lang))
  // The Host markdown path is shared by all three modes; when the current
  // surface only carries language-less fences, look in the other two modes
  // before declaring the capability unobservable.
  for (const index of [2, 1, 0]) {
    if (candidates.length > 0) break
    await setMode(page, index)
    await page.waitForTimeout(500)
    blocks = await scan()
    candidates = blocks.filter(block => isLanguage(block.lang))
  }
  if (candidates.length === 0) {
    throw new Missing(`no .md-code-block with a fence language (banners=${JSON.stringify(blocks.map(block => block.lang).slice(0, 8))})`)
  }
  // Prefer TypeScript: the acceptance names a ```ts block, but any explicit
  // language exercises the same shiki path.
  const targetInfo = candidates.find(block => /^(ts|tsx|typescript)$/i.test(block.lang)) || candidates[0]
  const target = page.locator('.dsh-cli-root .md-code-block').nth(targetInfo.index)
  // Park the target's own scroller at the top so scrolling brings it into view.
  await target.evaluate(node => {
    const flow = node.closest('.dsh-cli-flow')
    if (flow) flow.scrollTop = 0
  })
  await page.waitForTimeout(400)
  const before = await target.evaluate(node => {
    const pre = node.querySelector('pre')
    const rect = node.getBoundingClientRect()
    return {
      shiki: pre ? String(pre.className).indexOf('shiki') >= 0 : false,
      inView: rect.top < window.innerHeight && rect.bottom > 0,
      spans: pre ? pre.querySelectorAll('span').length : 0,
    }
  })
  await target.scrollIntoViewIfNeeded().catch(() => {})
  await page.evaluate(index => {
    const node = document.querySelectorAll('.dsh-cli-root .md-code-block')[index]
    const flow = node ? node.closest('.dsh-cli-flow') : null
    if (!flow || !node) return
    const flowRect = flow.getBoundingClientRect()
    const blockRect = node.getBoundingClientRect()
    flow.scrollTop += (blockRect.top - flowRect.top) - 120
    node.style.marginBottom = '1px'
    node.style.marginBottom = ''
    flow.dispatchEvent(new Event('scroll', { bubbles: true }))
    window.dispatchEvent(new Event('scroll'))
  }, targetInfo.index)
  // The Host highlights only after its viewport IntersectionObserver fires and
  // its lazy language chunk loads; poll for up to 3s instead of one sleep.
  let after = null
  let waited = 0
  for (; waited < 3000; waited += 150) {
    await page.waitForTimeout(150)
    after = await target.evaluate(node => {
      const pre = node.querySelector('pre')
      const spans = pre ? Array.from(pre.querySelectorAll('span')) : []
      const rect = node.getBoundingClientRect()
      return {
        shiki: pre ? String(pre.className).indexOf('shiki') >= 0 : false,
        inView: rect.top < window.innerHeight && rect.bottom > 0,
        spans: spans.length,
        colored: spans.slice(0, 3).map(span => getComputedStyle(span).color),
      }
    })
    if (after.shiki && after.spans > 0) break
  }
  await page.screenshot({ path: '/tmp/shiki-on.png' }).catch(() => {})
  const ok = after !== null && after.shiki && after.spans > 0 && after.colored.length >= 3 && after.colored.every(color => color !== '')
  return {
    ok,
    measured: `blocks=${blocks.length} candidates=${JSON.stringify(candidates.map(block => block.lang).slice(0, 8))}`
      + ` picked=${JSON.stringify(targetInfo.lang)} waited=${waited}ms`
      + ` before[inView=${before.inView} shiki=${before.shiki} spans=${before.spans}]`
      + ` after[inView=${after ? after.inView : null} shiki=${after ? after.shiki : null} spans=${after ? after.spans : null} colored=${JSON.stringify(after ? after.colored : [])}]`,
  }
})

/* ------------------------------------------- J1-J2: native host embed -- */

/** J1 · native mode renders the host Conversation with its flow window. */
check('J1', 'native embed renders >= 50 host flow items', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const root = document.querySelector('.dsh-cli-root')
    const flow = document.querySelector('.dsh-cli-flow')
    const content = flow && flow.querySelector('[data-conversation-content]')
    const scroller = flow && flow.querySelector('[data-conversation-scroll]')
    return {
      embed: root ? root.getAttribute('data-native-embed') : null,
      reason: root ? root.getAttribute('data-embed-reason') : null,
      flowItems: document.querySelectorAll('[data-chat-flow-kind]').length,
      domNodes: content ? content.querySelectorAll('*').length : 0,
      scrollHeight: scroller ? scroller.scrollHeight : null,
      clientHeight: scroller ? scroller.clientHeight : null,
      nodes: content ? content.querySelectorAll('[data-message-bubble], [data-chat-flow-kind="tool-call"]').length : 0,
    }
  })
  if (out.embed !== 'host') throw new Missing(`native embed is not active (data-native-embed=${JSON.stringify(out.embed)} reason=${JSON.stringify(out.reason)})`)
  const ok = out.flowItems >= 50
  if (!ok) throw new Missing(`host flow window holds ${out.flowItems} items (< 50); the fixture tail does not reach 50 host-rendered flow items`)
  return {
    ok,
    measured: `data-native-embed=host flowItems=${out.flowItems} domNodes=${out.domNodes} bubblesOrToolRows=${out.nodes} scrollHeight=${out.scrollHeight} clientHeight=${out.clientHeight}`,
  }
})

/** J2 · the embedded host occurrence hides the host composer completely. */
check('J2', 'host composer hidden (display none, height 0)', async ctx => {
  await ctx.requireRows()
  const out = await ctx.page.evaluate(() => {
    const content = document.querySelector('[data-conversation-content]')
    const seat = document.querySelector('[data-composer-seat]')
    const region = document.querySelector('[data-conversation-region="composer"]')
    const box = node => { if (!node) return null; const rect = node.getBoundingClientRect(); return { w: rect.width, h: rect.height } }
    return {
      embed: document.querySelector('.dsh-cli-root').getAttribute('data-native-embed'),
      seat: box(seat),
      seatDisplay: seat ? getComputedStyle(seat).display : null,
      regionDisplay: region ? getComputedStyle(region).display : null,
      flowBottom: content ? Math.round(content.getBoundingClientRect().bottom) : null,
      scrollBottom: (() => {
        const scroller = content && content.querySelector('[data-conversation-scroll]')
        if (!scroller) return null
        return Math.round(scroller.getBoundingClientRect().bottom)
      })(),
      ownComposer: document.querySelectorAll('.dsh-cli-composer').length,
    }
  })
  if (out.embed !== 'host') throw new Missing(`native embed is not active (data-native-embed=${JSON.stringify(out.embed)})`)
  const hidden = out.seat !== null && out.seatDisplay === 'none' && Math.round(out.seat.h) === 0
  const gap = out.flowBottom !== null && out.scrollBottom !== null ? out.flowBottom - out.scrollBottom : null
  // One composer per pane: D1 may have left a second pane open by now.
  const ok = hidden && out.ownComposer >= 1 && (gap === null || Math.abs(gap) <= 2)
  return {
    ok,
    measured: `seat.display=${out.seatDisplay} seat.height=${out.seat === null ? null : out.seat.h}px region.display=${out.regionDisplay} flowBottom-scrollBottom=${gap}px ownComposer=${out.ownComposer}`,
  }
})

/* ------------------------------- K1-K5: native embed layout, images, modes -- */

/** Read the current panel's embed/column geometry in one round trip. */
async function embedGeometry(page) {
  return page.evaluate(() => {
    const root = document.querySelectorAll('.dsh-cli-root')[0] || null
    if (!root) return { missing: 'no .dsh-cli-root' }
    const box = node => { if (!node) return null; const rect = node.getBoundingClientRect(); return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } }
    const content = root.querySelector('[data-conversation-content]')
    const scroll = root.querySelector('[data-conversation-scroll]')
    const embed = root.querySelector('.dsh-cli-embed')
    const composer = root.querySelector('.dsh-cli-composer')
    const column = scroll ? Array.from(scroll.querySelectorAll('[class*="column"]')).find(node => /column/i.test(String(node.className))) : null
    const columnStyle = column ? getComputedStyle(column) : null
    const textOf = selector => {
      const nodes = Array.from(root.querySelectorAll(selector))
      let best = null
      for (const node of nodes) {
        const text = node.innerText || ''
        const lines = text === '' ? 0 : text.split('\n').length
        if (best === null || lines > best.lines) best = { lines, ws: getComputedStyle(node).whiteSpace, text }
      }
      return best
    }
    return {
      mode: root.getAttribute('data-mode'),
      nativeEmbed: root.getAttribute('data-native-embed'),
      reason: root.getAttribute('data-embed-reason'),
      embedCount: root.querySelectorAll('.dsh-cli-embed').length,
      cards: root.querySelectorAll('[class*="dsh-cli-card"]').length,
      logRows: root.querySelectorAll('.dsh-cli-row').length,
      imgs: root.querySelectorAll('img').length,
      overlays: Array.from(root.querySelectorAll('.dsh-cli-layer > *, .dsh-cli-mode-menu, [class*="scrim"], [class*="backdrop"], [class*="mask"]')).filter(node => {
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.visibility === 'hidden') return false
        const rect = node.getBoundingClientRect()
        if (rect.width < 40 || rect.height < 20) return false
        return style.pointerEvents !== 'none'
      }).length,
      overlayDetail: Array.from(root.querySelectorAll('.dsh-cli-layer > *, .dsh-cli-mode-menu, [class*="scrim"], [class*="backdrop"], [class*="mask"]')).filter(node => {
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.visibility === 'hidden') return false
        const rect = node.getBoundingClientRect()
        if (rect.width < 40 || rect.height < 20) return false
        return style.pointerEvents !== 'none'
      }).map(node => String(node.className).slice(0, 40)).join(','),
      content: box(content), scroll: box(scroll), embed: box(embed), composer: box(composer), column: box(column),
      scrollClientWidth: scroll ? scroll.clientWidth : null,
      columnPadLeft: columnStyle ? columnStyle.paddingLeft : null,
      columnPadRight: columnStyle ? columnStyle.paddingRight : null,
      columnMarginLeft: columnStyle ? columnStyle.marginLeft : null,
      columnMarginRight: columnStyle ? columnStyle.marginRight : null,
      columnMaxWidth: columnStyle ? columnStyle.maxWidth : null,
      scrollHeightPx: scroll ? scroll.scrollHeight : null,
      scrollClientHeightPx: scroll ? scroll.clientHeight : null,
      hostComposerDisplay: (() => { const seat = root.querySelector('[data-composer-seat]'); return seat ? getComputedStyle(seat).display : 'absent' })(),
      bubble: textOf('[data-message-bubble]'),
      cardUser: textOf('.dsh-cli-card-user-text'),
      logUser: textOf('.dsh-cli-log-user'),
      nativeUser: textOf('.dsh-cli-native-user-text'),
    }
  })
}

/** K1 · the embedded transcript is full width and left aligned, not centred. */
check('K1', 'embed content left aligned at pane gutter (not centred)', async ctx => {
  await ctx.requireRows()
  const out = await embedGeometry(ctx.page)
  if (out.missing) throw new Missing(out.missing)
  if (out.mode !== 'native' || out.embedCount !== 1) throw new Missing(`native embed is not mounted (data-mode=${out.mode} embeds=${out.embedCount} reason=${JSON.stringify(out.reason)})`)
  if (!out.column || !out.content || !out.embed) throw new Missing('host column / content / embed not found')
  const pad = parseFloat(out.columnPadLeft)
  const padRight = parseFloat(out.columnPadRight)
  const leftGap = out.column.left - out.scroll.left
  const textStart = out.column.left + pad
  const ok = Number.isFinite(pad) && pad >= 12 && pad <= 20 && Math.abs(pad - padRight) <= 0.5
    && Math.abs(leftGap) <= 1
    && Math.abs(out.column.width - out.scrollClientWidth) <= 2
    && parseFloat(out.columnMarginLeft) === 0 && parseFloat(out.columnMarginRight) === 0
  return {
    ok,
    measured: `contentLeft=${out.content.left.toFixed(1)} scrollLeft=${out.scroll.left.toFixed(1)} columnLeft=${out.column.left.toFixed(1)} gap=${leftGap.toFixed(1)}px pad=${pad}px/${padRight}px textStart=${textStart.toFixed(1)}`
      + ` columnWidth=${out.column.width.toFixed(1)} scrollClientWidth=${out.scrollClientWidth}`
      + ` margins=${out.columnMarginLeft}/${out.columnMarginRight} maxWidth=${out.columnMaxWidth}`,
  }
})

/** K2 · the transcript viewport ends exactly where the composer starts. */
check('K2', 'embed bottom meets composer top, no overlap or gap', async ctx => {
  await ctx.requireRows()
  const out = await embedGeometry(ctx.page)
  if (out.missing) throw new Missing(out.missing)
  if (out.mode !== 'native' || out.embedCount !== 1) throw new Missing(`native embed is not mounted (data-mode=${out.mode} embeds=${out.embedCount})`)
  if (!out.embed || !out.composer || !out.scroll) throw new Missing('embed / composer / scroll body not found')
  const embedComposerGap = out.composer.top - out.embed.bottom
  const scrollEmbedGap = out.embed.bottom - out.scroll.bottom
  // 1.0.34 (N6): the host composer seat and its statistics dock stay mounted
  // (the real pills live there); the CLI composer paints over the host input.
  const hostDock = await ctx.page.evaluate(() => document.querySelectorAll('.dsh-cli-embed [data-slot="conversation.composer.dock"]').length)
  const ok = Math.abs(embedComposerGap) <= 1 && Math.abs(scrollEmbedGap) <= 1
    && out.hostComposerDisplay !== 'none' && hostDock === 1
  return {
    ok,
    measured: `embedBottom=${out.embed.bottom.toFixed(1)} composerTop=${out.composer.top.toFixed(1)} gap=${embedComposerGap.toFixed(1)}px`
      + ` scrollBottom=${out.scroll.bottom.toFixed(1)} scrollGap=${scrollEmbedGap.toFixed(1)}px`
      + ` hostComposer=${out.hostComposerDisplay} hostDock=${hostDock} scrollH=${out.scrollClientHeightPx}/${out.scrollHeightPx}`,
  }
})

/** K3 · an image-bearing session shows thumbnails in native mode. */
check('K3', 'image session renders thumbnails in native mode', async ctx => {
  await ctx.requireRows()
  const out = await embedGeometry(ctx.page)
  if (out.missing) throw new Missing(out.missing)
  if (out.mode !== 'native') throw new Missing(`not in native mode (data-mode=${out.mode})`)
  if (out.imgs === 0) {
    throw new Missing(`fixture window carries no image attachments (imgs=0, nativeEmbed=${out.nativeEmbed}); pass --session with an image session`)
  }
  return {
    ok: out.imgs > 0,
    measured: `native mode imgs=${out.imgs} (embed imgs=${out.embedCount === 1 ? out.imgs : 'fallback renderNative'}) data-native-embed=${out.nativeEmbed}`,
  }
})

/** K4 · switching mode really unmounts the embed and paints the target rows. */
check('K4', 'mode switch unmounts embed and paints cards/log', async ctx => {
  // Earlier overlay checks (E3/G2) may leave a dialog open; it would count as
  // an overlay in every mode and hide the transcript being measured.
  await ctx.page.keyboard.press('Escape').catch(() => {})
  await ctx.page.waitForTimeout(200)
  await ctx.page.keyboard.press('Escape').catch(() => {})
  await ctx.page.waitForTimeout(300)
  await ctx.requireRows()
  const page = ctx.page
  const steps = []
  const read = async label => {
    const out = await embedGeometry(page)
    steps.push({ label, ...out })
    return out
  }
  const native = await read('native')
  if (native.embedCount !== 1) throw new Missing(`native embed is not mounted before the switch (embeds=${native.embedCount} mode=${native.mode} reason=${JSON.stringify(native.reason)})`)
  await setMode(page, 1)
  const cards = await read('cards')
  await setMode(page, 2)
  const log = await read('log')
  await setMode(page, 0)
  const back = await read('native')
  const embeds = [native, cards, log, back].map(step => step.embedCount)
  const ok = cards.mode === 'cards' && cards.embedCount === 0 && cards.cards > 0 && cards.overlays === 0
    && log.mode === 'log' && log.embedCount === 0 && log.logRows > 0 && log.overlays === 0
    && back.mode === 'native' && back.embedCount === 1 && back.nativeEmbed !== 'none'
  return {
    ok,
    measured: `embeds=${JSON.stringify(embeds)} modes=${JSON.stringify([native.mode, cards.mode, log.mode, back.mode])}`
      + ` cards=${cards.cards} logRows=${log.logRows} overlays=${JSON.stringify([native.overlays, cards.overlays, log.overlays])}={${cards.overlayDetail || '-'}}`
      + ` backEmbed=${back.nativeEmbed}`,
  }
})

/** K5 · a multi-line user message keeps its lines in all three modes. */
check('K5', 'multi-line user text keeps >=4 lines in all modes', async ctx => {
  await ctx.requireRows()
  const page = ctx.page
  const read = async () => {
    const out = await embedGeometry(page)
    const pick = out.mode === 'native' ? (out.embedCount === 1 ? out.bubble : out.nativeUser) : out.mode === 'cards' ? out.cardUser : out.logUser
    return { mode: out.mode, node: pick }
  }
  const steps = []
  await setMode(page, 0)
  steps.push(await read())
  await setMode(page, 1)
  steps.push(await read())
  await setMode(page, 2)
  steps.push(await read())
  await setMode(page, 0)
  const missing = steps.filter(step => step.node === null)
  if (missing.length > 0) throw new Missing(`no multi-line user row in ${missing.map(step => step.mode).join('/')} (fixture window may have no 4-line prompt)`)
  const ok = steps.every(step => step.node.lines >= 4 && step.node.ws === 'pre-wrap')
  return {
    ok,
    measured: steps.map(step => `${step.mode}:lines=${step.node.lines} ws=${step.node.ws}`).join(' '),
  }
})

/* ------------------------- L1: the / palette keeps its row on screen ---- */

/** L1 · `/` then ↓×10: the highlighted row never leaves the list viewport.
 *  The list has its own scrollport (`.dsh-cli-matches`, max-height 168px), so
 *  a highlight that walks past the bottom must be scrolled back into view. */
check('L1', 'slash palette active row stays visible', async ctx => {
  await ctx.requireRows()
  // E3 leaves the history overlay open by design; a later key/click would land
  // on it, so close any surviving overlay before driving the composer.
  await ctx.page.keyboard.press('Escape').catch(() => {})
  await ctx.page.waitForTimeout(200)
  await ctx.page.keyboard.press('Escape').catch(() => {})
  await ctx.page.waitForTimeout(300)
  const input = ctx.page.locator('.dsh-cli-input textarea').first()
  if (await input.count() === 0) throw new Missing('.dsh-cli-input textarea')
  await input.click()
  await input.fill('')
  await ctx.page.keyboard.press('/')
  await ctx.page.waitForTimeout(600)
  const state = () => ctx.page.evaluate(() => {
    const list = document.querySelector('.dsh-cli-overlay .dsh-cli-matches')
    if (!list) return { missing: '.dsh-cli-overlay .dsh-cli-matches (the / palette)' }
    const active = list.querySelector('.dsh-cli-match-active')
    if (!active) return { missing: '.dsh-cli-match-active in the / palette' }
    const a = active.getBoundingClientRect()
    const l = list.getBoundingClientRect()
    return {
      text: String(active.textContent || '').slice(0, 32),
      inView: a.top >= l.top - 1 && a.bottom <= l.bottom + 1,
      row: { top: +a.top.toFixed(1), bottom: +a.bottom.toFixed(1) },
      list: { top: +l.top.toFixed(1), bottom: +l.bottom.toFixed(1) },
    }
  })
  const first = await state()
  if (first.missing) throw new Missing(first.missing)
  const steps = [first]
  for (let i = 0; i < 10; i += 1) {
    await ctx.page.keyboard.press('ArrowDown')
    await ctx.page.waitForTimeout(120)
    const step = await state()
    if (step.missing) throw new Missing(step.missing)
    steps.push(step)
  }
  await ctx.page.keyboard.press('Escape').catch(() => {})
  const outside = steps.filter(step => !step.inView)
  const last = steps[steps.length - 1]
  return {
    ok: outside.length === 0,
    measured: `steps=${steps.length} outside=${outside.length}`
      + ` first=${JSON.stringify(first.row)}/${JSON.stringify(first.list)} ${JSON.stringify(first.text)}`
      + ` last=${JSON.stringify(last.row)}/${JSON.stringify(last.list)} ${JSON.stringify(last.text)}`,
  }
})

/* ---------------- M1–M3: pane drag semantics (1.0.24) ------------------ */

/** Read the split layout straight from the DOM: pane count, every tab id in
 *  every pane, empty shells, duplicates, and the composer/pane rectangles. */
async function paneReadout(page) {
  return page.evaluate(() => {
    const panes = Array.from(document.querySelectorAll('.dsh-cli-pane'))
    const ids = []
    const rects = []
    const backgrounds = []
    let composerOverflow = 0
    let worstGap = -Infinity
    for (const pane of panes) {
      const paneRect = pane.getBoundingClientRect()
      const tabs = Array.from(pane.querySelectorAll('.dsh-cli-pane-tab')).map(tab => tab.getAttribute('title'))
      ids.push(...tabs)
      const composer = pane.querySelector('.dsh-cli-composer')
      const composerRect = composer ? composer.getBoundingClientRect() : null
      if (composerRect) {
        const gap = composerRect.bottom - paneRect.bottom
        worstGap = Math.max(worstGap, gap)
        if (gap > 1) composerOverflow += 1
      }
      rects.push({ tabs: tabs.length, height: +paneRect.height.toFixed(1), composerBottom: composerRect ? +composerRect.bottom.toFixed(1) : null })
      const surfaces = [pane, pane.querySelector('.dsh-cli-root'), pane.querySelector('.dsh-cli-content')].filter(Boolean)
      backgrounds.push(...surfaces.map(node => String(getComputedStyle(node).backgroundColor)))
    }
    const root = document.querySelector('.dsh-cli-root')
    const rootBackground = root ? String(getComputedStyle(root).backgroundColor) : null
    const seen = new Set()
    const duplicates = []
    for (const id of ids) {
      if (seen.has(id) && !duplicates.includes(id)) duplicates.push(id)
      seen.add(id)
    }
    const opaque = value => {
      const text = String(value || '')
      const match = /rgba?\(([^)]+)\)/.exec(text)
      if (match === null) return text === 'transparent' ? false : true
      const parts = match[1].split(',').map(part => Number(part.trim()))
      return parts.length < 4 || parts[3] === 1
    }
    return {
      panes: panes.length,
      ids,
      duplicates,
      empty: panes.filter(pane => pane.querySelectorAll('.dsh-cli-pane-tab').length === 0).length,
      rects,
      composerOverflow,
      worstGap: worstGap === -Infinity ? null : +worstGap.toFixed(1),
      rootBackground,
      backgrounds,
      opaqueCount: backgrounds.filter(opaque).length,
      backgroundCount: backgrounds.length,
      notice: (document.querySelector('.dsh-cli-panes-notice') || {}).textContent || '',
    }
  })
}

/** Seed a layout the way the panel persists it, then reload into it. */
async function seedPanes(page, list, tabs) {
  await page.evaluate(payload => {
    localStorage.setItem('dsh-cli.panes', JSON.stringify({ grid: { rows: 1, cols: Math.max(1, Math.min(3, payload.list.length)) }, list: payload.list, weights: [] }))
    localStorage.setItem('dsh-cli.tabs', JSON.stringify(payload.tabs))
  }, { list, tabs })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(2500)
  if (await page.locator('.dsh-cli-root').count() === 0) {
    const entry = page.locator('div[class*="panelEntry"]', { hasText: 'CLI' }).first()
    if (await entry.count() > 0) await entry.click({ timeout: 5000 }).catch(() => {})
    await page.waitForTimeout(2000)
  }
}

/** A real HTML5 drag: dragstart on the tab, dragover + drop on the pane at a
 *  physical point ('merge' | 'right' | 'left' | 'top' | 'bottom'). */
async function paneDrag(page, id, paneIndex, zone) {
  return page.evaluate(({ id, paneIndex, zone }) => {
    const panes = Array.from(document.querySelectorAll('.dsh-cli-pane'))
    const pane = panes[paneIndex]
    const tab = Array.from(document.querySelectorAll('.dsh-cli-pane-tab'))
      .find(node => node.getAttribute('title') === id)
    if (!pane || !tab) return { ok: false, reason: 'pane or tab missing' }
    const transfer = new DataTransfer()
    const fire = (node, type, clientX, clientY) => {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, clientX, clientY, dataTransfer: transfer })
      node.dispatchEvent(event)
      return event.defaultPrevented
    }
    const rect = pane.getBoundingClientRect()
    const head = pane.querySelector('.dsh-cli-pane-head')
    const headRect = head ? head.getBoundingClientRect() : rect
    let x = rect.left + rect.width / 2
    let y = rect.top + rect.height / 2
    if (zone === 'merge') { y = headRect.top + Math.min(10, headRect.height / 2) }
    if (zone === 'right') { x = rect.right - 3; y = rect.top + rect.height / 2 }
    if (zone === 'left') { x = rect.left + 3; y = rect.top + rect.height / 2 }
    if (zone === 'top') { x = rect.left + rect.width / 2; y = rect.top + 3 }
    if (zone === 'bottom') { x = rect.left + rect.width / 2; y = rect.bottom - 3 }
    fire(tab, 'dragstart', rect.left + 4, rect.top + 4)
    const overPrevented = fire(pane, 'dragover', x, y)
    const indicator = { mode: pane.dataset.dropMode || null, side: pane.dataset.dropSide || null }
    fire(pane, 'drop', x, y)
    fire(tab, 'dragend', 0, 0)
    return { ok: true, overPrevented, indicator }
  }, { id, paneIndex, zone })
}

/** Run one M check with the pane fixture: two panes, one session each. */
async function paneFixture(page, ids) {
  await seedPanes(page, [
    { key: 'main', tabs: [ids[0]], active: ids[0] },
    { key: 'k2', tabs: [ids[1]], active: ids[1] },
  ], ids)
  return paneReadout(page)
}

check('M1', 'merge drag collapses to one pane, no copy', async ctx => {
  const page = ctx.page
  const ids = ctx.paneIds && ctx.paneIds.length >= 2 ? ctx.paneIds : ['m-a', 'm-b']
  const seeded = await paneFixture(page, ids)
  if (seeded.panes !== 2) throw new Missing(`seeded layout has ${seeded.panes} panes (want 2)`)
  const drag = await paneDrag(page, ids[1], 0, 'merge')
  await page.waitForTimeout(400)
  const after = await paneReadout(page)
  await page.screenshot({ path: '/tmp/split-merge.png' })
  const ok = after.panes === 1 && after.duplicates.length === 0 && after.empty === 0
    && after.ids.length === 2
  return {
    ok,
    measured: `seeded=${seeded.panes} indicator=${JSON.stringify(drag.indicator)} after=${after.panes}`
      + ` ids=${JSON.stringify(after.ids)} dup=${JSON.stringify(after.duplicates)} empty=${after.empty}`
      + ` composerGap=${after.worstGap}`,
  }
})

check('M2', 'three alternating drags stay deduped and capped', async ctx => {
  const page = ctx.page
  const ids = ctx.paneIds && ctx.paneIds.length >= 2 ? ctx.paneIds : ['m-a', 'm-b']
  const seeded = await paneFixture(page, ids)
  if (seeded.panes !== 2) throw new Missing(`seeded layout has ${seeded.panes} panes (want 2)`)
  const steps = []
  // 1 merge, 2 split, 3 merge — one tab dragged three times back and forth.
  const zones = ['merge', 'right', 'merge']
  for (const zone of zones) {
    const panes = await page.evaluate(() => document.querySelectorAll('.dsh-cli-pane').length)
    const drag = await paneDrag(page, ids[1], zone === 'merge' ? 0 : 0, zone)
    await page.waitForTimeout(350)
    const state = await paneReadout(page)
    steps.push({ zone, indicator: drag.indicator, panes: state.panes, dup: state.duplicates, empty: state.empty })
  }
  await page.screenshot({ path: '/tmp/split-3x.png' })
  // The cap: seed nine panes with ten session tabs, then ask for a tenth.
  const capTabs = ids.concat(Array.from({ length: 8 }, (_, index) => `cap-${index}`))
  const capPanes = [
    { key: 'main', tabs: [capTabs[0], capTabs[1]], active: capTabs[1] },
    ...Array.from({ length: 8 }, (_, index) => ({ key: `k${index + 2}`, tabs: [capTabs[index + 2]], active: capTabs[index + 2] })),
  ].filter(pane => pane.tabs.every(id => id !== undefined))
  await seedPanes(page, capPanes, capTabs.slice(0, 10))
  const capBefore = await paneReadout(page)
  if (capBefore.panes !== 9) throw new Missing(`cap fixture has ${capBefore.panes} panes (want 9); tabs=${JSON.stringify(capBefore.ids)}`)
  await paneDrag(page, ids[1], 1, 'right')
  await page.waitForTimeout(400)
  const capAfter = await paneReadout(page)
  await page.screenshot({ path: '/tmp/split-cap.png' })
  const last = steps[steps.length - 1]
  const ok = steps.every(step => step.dup.length === 0 && step.empty === 0)
    && steps.every(step => step.panes <= 9)
    && capAfter.panes === 9 && capAfter.notice !== ''
  return {
    ok,
    measured: `steps=${JSON.stringify(steps)} capBefore=${capBefore.panes} capAfter=${capAfter.panes}`
      + ` capNotice=${JSON.stringify(capAfter.notice.slice(0, 40))} dup=${JSON.stringify(capAfter.duplicates)}`
      + ` empty=${capAfter.empty}`,
  }
})

check('M3', 'opaque panel surfaces, composer inside its pane', async ctx => {
  const page = ctx.page
  const read = await page.evaluate(() => {
    const panes = Array.from(document.querySelectorAll('.dsh-cli-pane'))
    const root = document.querySelector('.dsh-cli-root')
    const alphaOf = value => {
      const text = String(value || '')
      const match = /rgba?\(([^)]+)\)/.exec(text)
      if (match === null) return text === 'transparent' ? 0 : 1
      const parts = match[1].split(',').map(part => Number(part.trim()))
      return parts.length < 4 ? 1 : parts[3]
    }
    const check = node => {
      if (!node) return null
      const background = String(getComputedStyle(node).backgroundColor)
      return { background, alpha: alphaOf(background) }
    }
    const paneRows = panes.map(pane => {
      const paneRect = pane.getBoundingClientRect()
      const composer = pane.querySelector('.dsh-cli-composer')
      const composerRect = composer ? composer.getBoundingClientRect() : null
      return {
        root: check(pane.querySelector('.dsh-cli-root')),
        content: check(pane.querySelector('.dsh-cli-content')),
        pane: check(pane),
        gap: composerRect === null ? null : +(composerRect.bottom - paneRect.bottom).toFixed(1),
      }
    })
    return {
      panes: panes.length,
      root: check(root),
      content: check(root ? root.querySelector('.dsh-cli-content') : null),
      composer: check(root ? root.querySelector('.dsh-cli-composer') : null),
      paneRows,
    }
  })
  await page.screenshot({ path: '/tmp/split-bg.png' })
  const alphas = [read.root, read.content, read.composer, ...read.paneRows.flatMap(row => [row.root, row.content, row.pane])]
    .filter(entry => entry !== null && entry !== undefined)
  const transparent = alphas.filter(entry => entry.alpha !== 1)
  const gaps = read.paneRows.map(row => row.gap).filter(gap => gap !== null)
  const overflow = gaps.filter(gap => gap > 1)
  const ok = read.panes > 0 && transparent.length === 0 && overflow.length === 0
  return {
    ok,
    measured: `panes=${read.panes} root=${read.root ? read.root.background : 'null'} content=${read.content ? read.content.background : 'null'}`
      + ` panesAlpha=${JSON.stringify(read.paneRows.map(row => row.pane && row.pane.alpha))}`
      + ` transparent=${transparent.length}/${alphas.length} composerGapMax=${gaps.length === 0 ? 'n/a' : Math.max(...gaps)}`,
  }
})

/* -------------------- V4: focused pane outline (1.0.41) ------------------- */

const readPaneFocus = page => page.evaluate(() => Array.from(document.querySelectorAll('.dsh-cli-pane')).map(pane => ({
  key: pane.getAttribute('data-pane-key'),
  focused: pane.getAttribute('data-focused') === 'true',
  border: String(getComputedStyle(pane).borderTopColor),
  shadow: String(getComputedStyle(pane).boxShadow),
})))

/** V4 · the focused pane alone carries the brand outline; the click moves it. */
check('V4', 'the focused pane carries the brand outline', async ctx => {
  const page = ctx.page
  const ids = ctx.paneIds && ctx.paneIds.length >= 2 ? ctx.paneIds : ['v-a', 'v-b']
  const seeded = await paneFixture(page, ids)
  if (seeded.panes !== 2) throw new Missing(`seeded layout has ${seeded.panes} panes (want 2)`)
  const focusPane = index => page.evaluate(index => {
    const pane = document.querySelectorAll('.dsh-cli-pane')[index]
    if (!pane) return false
    const rect = pane.getBoundingClientRect()
    pane.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: rect.x + 24, clientY: rect.y + 60 }))
    const input = pane.querySelector('textarea')
    if (input) input.focus()
    return true
  }, index)
  const blue = 'rgb(47, 111, 235)'
  const before = await readPaneFocus(page)
  const focusedBefore = before.filter(pane => pane.focused)
  if (focusedBefore.length !== 1) throw new Missing(`expected exactly 1 focused pane, got ${focusedBefore.length}`)
  const firstOk = focusedBefore[0].border === blue
    && focusedBefore[0].shadow.includes('rgba(47, 111, 235, 0.1)')
    && focusedBefore[0].shadow.includes('0px 0px 0px 3px')
  const targetIndex = before.findIndex(pane => pane.focused !== true)
  await focusPane(targetIndex)
  await page.waitForTimeout(600)
  const after = await readPaneFocus(page)
  const focusedAfter = after.filter(pane => pane.focused)
  const moved = focusedAfter.length === 1 && focusedAfter[0].key === after[targetIndex].key
    && focusedAfter[0].key !== focusedBefore[0].key
  const afterOk = focusedAfter.length === 1 && focusedAfter[0].border === blue
    && focusedAfter[0].shadow.includes('rgba(47, 111, 235, 0.1)')
  await page.screenshot({ path: '/tmp/focus-pane.png' })
  return {
    ok: firstOk && moved && afterOk,
    measured: `panes=${after.length} focusedBefore=${JSON.stringify(focusedBefore.map(pane => pane.key))}`
      + ` borderBefore=${focusedBefore[0].border} shadowBefore=${focusedBefore[0].shadow}`
      + ` focusedAfter=${JSON.stringify(focusedAfter.map(pane => pane.key))}`
      + ` borderAfter=${focusedAfter.length === 1 ? focusedAfter[0].border : 'n/a'} moved=${moved}`,
  }
})

/* -------------------- N1–N3: local shell `!command` (1.0.25) --------------- */

const SHELL_INPUT = '.dsh-cli-input textarea'
const SHELL_ROW = '[data-shell-status]'

/** Every shell row the page paints, in document order (one shape for all modes). */
const readShellRows = page => page.evaluate(selector => Array.from(document.querySelectorAll(selector)).map(node => {
  const foot = node.querySelector('.dsh-cli-shell-foot')
  const more = node.querySelector('button.dsh-cli-shell-more')
  return {
    cmd: String(node.getAttribute('data-shell-cmd') || ''),
    status: String(node.getAttribute('data-shell-status') || ''),
    text: String(node.textContent || ''),
    footer: foot === null ? '' : String(foot.textContent || ''),
    lines: Array.from(node.querySelectorAll('.dsh-cli-shell-line')).map(line => {
      const body = line.querySelector('.dsh-cli-shell-text')
      return body === null ? String(line.textContent || '') : String(body.textContent || '')
    }),
    stderrLines: node.querySelectorAll('.dsh-cli-shell-line.is-stderr').length,
    more: more === null ? null : { label: String(more.textContent || ''), expanded: String(more.getAttribute('aria-expanded')) },
  }
}), SHELL_ROW)

/** Poll a page read until `done` settles it; returns the last value either way. */
async function pollValue(page, read, done, timeout, interval = 120) {
  const start = Date.now()
  let value = await read()
  while (!done(value) && Date.now() - start < timeout) {
    await page.waitForTimeout(interval)
    value = await read()
  }
  return value
}

/** Type into the CLI composer and press Enter — the same path a human takes. */
async function shellSubmit(page, text) {
  const input = page.locator(SHELL_INPUT).first()
  if (await input.count() === 0) throw new Missing(`${SHELL_INPUT} (the CLI composer)`)
  await input.click()
  await input.fill('')
  await input.fill(text)
  await page.keyboard.press('Enter')
}

/** The Host switch as the page sees it (diagnostic, never the assertion itself). */
const shellState = page => page.evaluate(() => fetch('/api/dsh-cli/shell/state', {
  headers: { accept: 'application/json' },
  cache: 'no-store',
}).then(response => (response.ok ? response.json() : { ok: false, http: response.status }))
  .catch(error => ({ ok: false, error: String(error && error.message || error) })))

/** Last local status line (`shell：已启用` / `shell：未启用`), or null. */
const readShellStatusLine = page => page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('.dsh-cli-row.dim, .dsh-cli-row.warn, .dsh-cli-row.error'))
    .map(node => String(node.textContent || '').trim())
  const hits = rows.filter(text => /^shell[：:]\s*(?:已启用|未启用|enabled|disabled)/.test(text))
  return hits.length === 0 ? null : hits[hits.length - 1]
})

/** Count `sleep 30` argv entries; null when ps itself fails. */
function countProbeProcesses() {
  let output = ''
  try {
    output = execSync('ps -axo pid=,command=', { encoding: 'utf8', timeout: 5000 })
  } catch {
    return null
  }
  // The ps line for the probe is either `/bin/bash -lc sleep 30` or the
  // exec'd `/bin/sleep 30`; `grep` never matches because no shell pipe is used.
  return output.split('\n').filter(line => /(?:^|[\s/])sleep\s+30(?:\s|$)/.test(line) && line.includes('grep') === false).length
}

const shellRowsBrief = rows => JSON.stringify((rows || []).map(row => ({ cmd: row.cmd, status: row.status })))

/** N1 · with the switch off, `!pwd` must not run: hint row, no shell row, no
 *  turn, composer cleared. The `/shell off` status row is the proof the switch
 *  actually went off in this panel (the Host file is also read back). */
check('N1', 'shell off: !pwd blocked with hint, no model turn', async ctx => {
  const page = ctx.page
  if (await page.locator(SHELL_INPUT).count() === 0) throw new Missing(`${SHELL_INPUT} (the CLI composer)`)
  await shellSubmit(page, '/shell off')
  const offLine = await pollValue(page, () => readShellStatusLine(page), value => value !== null, 8000)
  if (offLine === null) {
    const state = await shellState(page)
    const notice = await page.evaluate(() => {
      const node = document.querySelector('.dsh-cli-hint')
      return node === null ? '' : String(node.textContent || '')
    })
    throw new Missing(`no /shell status row after /shell off (host state=${JSON.stringify(state)}, composer notice=${JSON.stringify(notice)}) — the panel has no ready session, or /shell is absent`)
  }
  if (!/未启用|disabled/.test(offLine)) {
    return { ok: false, measured: `off line=${JSON.stringify(offLine)} (want 未启用/disabled before the bang)` }
  }
  const stateOff = await shellState(page)
  const readN1 = () => page.evaluate(() => {
    const hints = Array.from(document.querySelectorAll('.dsh-cli-row'))
      .map(node => String(node.textContent || ''))
      .filter(text => text.includes('shell 未启用'))
    const area = document.querySelector('.dsh-cli-input textarea')
    return {
      // The criterion is literally "no [data-shell-cmd] node"; data-shell-status
      // rides on the same div, so either selector proves the row is absent.
      shellRows: document.querySelectorAll('[data-shell-cmd]').length,
      userRows: document.querySelectorAll('.dsh-cli-row.user').length,
      turnRun: document.querySelectorAll('.dsh-cli-stat-run').length,
      hintCount: hints.length,
      hintText: hints.length === 0 ? '' : hints[hints.length - 1],
      value: area === null ? '' : String(area.value),
    }
  })
  const before = await readN1()
  await shellSubmit(page, '!pwd')
  // ~800ms is enough for a mistaken prompt path to reach the Host and paint a
  // user row / running turn; read again after that, then allow a short settle.
  await page.waitForTimeout(800)
  let after = await readN1()
  for (let attempt = 0; attempt < 6 && after.hintCount <= before.hintCount; attempt += 1) {
    await page.waitForTimeout(120)
    after = await readN1()
  }
  const ok = after.shellRows === 0
    && after.hintCount > before.hintCount
    && after.value === ''
    && after.userRows === before.userRows
    && after.turnRun <= before.turnRun
  return {
    ok,
    measured: `offLine=${JSON.stringify(offLine)} stateOff=${JSON.stringify(stateOff)}`
      + ` hint=${JSON.stringify(after.hintText)}`
      + ` shellRows=${after.shellRows} value=${JSON.stringify(after.value)}`
      + ` userRows=${before.userRows}->${after.userRows} turnRun=${before.turnRun}->${after.turnRun}`,
  }
})

/** N2 · with the switch on, `!pwd` renders exactly one done shell row whose
 *  footer is `(退出码 0 · Nms)` and whose output carries the pane cwd. */
check('N2', 'shell on: !pwd prints cwd with exit 0, one row', async ctx => {
  const page = ctx.page
  if (await page.locator(SHELL_INPUT).count() === 0) throw new Missing(`${SHELL_INPUT} (the CLI composer)`)
  await shellSubmit(page, '/shell on')
  const warn = await pollValue(page, () => page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-row')).map(node => String(node.textContent || ''))
    return rows.filter(text => text.includes('已启用本地 shell')).slice(-1)[0] || null
  }), value => value !== null, 8000)
  if (warn === null) {
    const state = await shellState(page)
    throw new Missing(`no "已启用本地 shell" warning row after /shell on (host state=${JSON.stringify(state)}) — the switch did not turn on, or the panel is not painting zh`)
  }
  await shellSubmit(page, '!pwd')
  const polled = await pollValue(page, () => readShellRows(page), list => list.some(row => row.status === 'done'), 5000)
  const shells = Array.isArray(polled) ? polled : []
  const done = shells.filter(row => row.status === 'done')
  // The cwd the Host was given is the pane's session cwd; read it from the pane
  // that owns the shell row, and fall back to the page-level status bar.
  const readout = await page.evaluate(selector => {
    const doneNode = Array.from(document.querySelectorAll(selector)).find(node => node.getAttribute('data-shell-status') === 'done') || null
    const scope = (doneNode && doneNode.closest('.dsh-cli-pane')) || document
    const bar = scope.querySelector('.dsh-cli-bar-cwd') || document.querySelector('.dsh-cli-bar-cwd')
    return {
      panes: document.querySelectorAll('.dsh-cli-pane').length,
      cwd: bar === null ? '' : String(bar.getAttribute('title') || bar.textContent || '').trim(),
    }
  }, SHELL_ROW)
  const output = done.length === 0 ? '' : done[0].lines.join('\n')
  const footer = done.length === 0 ? '' : done[0].footer
  const cmd = done.length === 0 ? '' : done[0].cmd
  const candidates = []
  if (readout.cwd !== '') {
    const raw = readout.cwd.replace(/\/+$/, '')
    if (raw !== '') candidates.push(raw, readout.cwd)
    try {
      const real = realpathSync(raw)
      if (!candidates.includes(real)) candidates.push(real)
    } catch {
      // A cwd can be gone by the time we read it; the raw form still counts.
    }
  }
  const cwdHit = candidates.find(value => value !== '' && output.includes(value)) || ''
  const firstLine = output.split('\n').map(line => line.trim()).filter(line => line !== '')[0] || ''
  // No readable panel cwd: the documented fallback is an absolute path of length > 1.
  const cwdOk = candidates.length > 0 ? cwdHit !== '' : firstLine.startsWith('/') && firstLine.length > 1
  const ok = shells.length === 1 && done.length === 1 && cmd === 'pwd'
    && /退出码\s*0/.test(footer) && cwdOk
  await page.screenshot({ path: '/tmp/bang-2-run.png' }).catch(() => {})
  return {
    ok,
    measured: `rows=${shells.length} done=${done.length} cmd=${JSON.stringify(cmd)} footer=${JSON.stringify(footer)}`
      + ` out=${JSON.stringify(output.slice(0, 120))} cwd=${JSON.stringify(readout.cwd)} cwdHit=${JSON.stringify(cwdHit)}`
      + ` first=${JSON.stringify(firstLine)} panes=${readout.panes}`,
  }
})

/** N3 · Ctrl+C while `!sleep 30` runs: the row flips to killed (`已中断`) and
 *  the Host child is gone within 2s (ps count before == after, probe seen live). */
check('N3', 'Ctrl+C: killed row and process gone within 2s', async ctx => {
  const page = ctx.page
  if (await page.locator(SHELL_INPUT).count() === 0) throw new Missing(`${SHELL_INPUT} (the CLI composer)`)
  const baseline = countProbeProcesses()
  if (baseline === null) throw new Missing('ps -axo unavailable: cannot verify the Host child exited')
  await shellSubmit(page, '/shell on')
  const warn = await pollValue(page, () => page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-row')).map(node => String(node.textContent || ''))
    return rows.filter(text => text.includes('已启用本地 shell')).slice(-1)[0] || null
  }), value => value !== null, 8000)
  if (warn === null) throw new Missing('no "已启用本地 shell" warning row after /shell on; the interrupt fixture needs the switch on')
  await shellSubmit(page, '!sleep 30')
  const polled = await pollValue(page, () => readShellRows(page), list => list.some(row => row.status === 'running'), 3000)
  const rowsBefore = Array.isArray(polled) ? polled : []
  const runRow = rowsBefore.filter(row => row.status === 'running').slice(-1)[0] || null
  if (runRow === null || runRow.cmd !== 'sleep 30') {
    // Do not leave a possible child behind on a failed fixture.
    await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(300)
    return {
      ok: false,
      measured: `no running "sleep 30" row (rows=${shellRowsBrief(rowsBefore)} cmd=${JSON.stringify(runRow === null ? '' : runRow.cmd)})`,
    }
  }
  // Prove the Node-side probe can see this exact child before the key, or
  // "the count is back to baseline" would prove nothing.
  let during = baseline
  const seenStart = Date.now()
  while (during <= baseline && Date.now() - seenStart < 2000) {
    const seen = countProbeProcesses()
    if (seen !== null && seen > during) during = seen
    if (during > baseline) break
    await page.waitForTimeout(100)
  }
  // Focus the composer, then the real key. A synthetic keydown and Escape are
  // only fallbacks when the browser swallowed Ctrl+C as a copy shortcut.
  const input = page.locator(SHELL_INPUT).first()
  await input.click({ timeout: 3000 }).catch(() => {})
  await page.waitForTimeout(300)
  const firedAt = Date.now()
  await page.keyboard.press('Control+c')
  const fallbacks = []
  let killedRow = null
  let after = countProbeProcesses()
  if (after === null) after = baseline
  while (Date.now() - firedAt < 2000) {
    const rows = await readShellRows(page)
    killedRow = rows.filter(row => row.status === 'killed').slice(-1)[0] || null
    const now = countProbeProcesses()
    if (now !== null) after = now
    if (killedRow !== null && after === baseline) break
    if (killedRow === null && Date.now() - firedAt > 500 && !fallbacks.includes('synthetic-ctrl-c')) {
      fallbacks.push('synthetic-ctrl-c')
      await page.evaluate(() => {
        const node = document.querySelector('.dsh-cli-input textarea')
        if (node === null) return false
        node.focus()
        const event = new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', ctrlKey: true, bubbles: true, cancelable: true })
        return node.dispatchEvent(event)
      })
    } else if (killedRow === null && Date.now() - firedAt > 1200 && !fallbacks.includes('escape')) {
      fallbacks.push('escape')
      await page.keyboard.press('Escape')
    }
    await page.waitForTimeout(100)
  }
  const elapsed = Date.now() - firedAt
  const finalRows = await readShellRows(page)
  const finalKilled = finalRows.filter(row => row.status === 'killed').slice(-1)[0] || killedRow
  const runningLeft = finalRows.filter(row => row.status === 'running').length
  const psAfter = countProbeProcesses()
  if (psAfter !== null) after = psAfter
  await page.screenshot({ path: '/tmp/bang-3-interrupt.png' }).catch(() => {})
  // The panel must still answer after the interrupt. Only a fresh `已启用`
  // status row counts: N1 already left a `shell：未启用` row in this page, and
  // an old line would not prove the composer still works after the kill.
  await shellSubmit(page, '/shell status')
  const statusLine = await pollValue(page, () => page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dsh-cli-row.dim, .dsh-cli-row.warn, .dsh-cli-row.error'))
      .map(node => String(node.textContent || '').trim())
    const hits = rows.filter(text => /^shell[：:]\s*(?:已启用|enabled)/.test(text))
    return hits.length === 0 ? null : hits[hits.length - 1]
  }), value => value !== null, 5000)
  const ok = finalKilled !== null
    && /已中断/.test(finalKilled.footer)
    && elapsed <= 2000
    && during > baseline
    && after === baseline
    && runningLeft === 0
    && statusLine !== null
  return {
    ok,
    measured: `cmd=${JSON.stringify(runRow.cmd)} runningStatus=${JSON.stringify(runRow.status)}`
      + ` killedMs=${elapsed} footer=${JSON.stringify(finalKilled === null ? '' : finalKilled.footer)}`
      + ` ps=${baseline}/${during}/${after} keys=${fallbacks.length === 0 ? 'ctrl+c' : fallbacks.join('+')}`
      + ` runningLeft=${runningLeft} statusLine=${JSON.stringify(statusLine)}`,
  }
})

/* ------------------------------------------------- sidebar session list ---- */

/**
 * Set `localStorage['dsh-cli.sidebar']` and boot the app again. The switch is
 * read once per app start, so a reload is the same path a human takes after
 * flipping it (the `/sidebar` command installs at runtime too, but O exercises
 * the persisted default).
 */
async function bootWithSidebar(page, url, mode) {
  await page.evaluate(value => {
    try { localStorage.setItem('dsh-cli.sidebar', value) } catch { /* storage optional */ }
  }, mode)
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(7000)
  // The shell remembers a collapsed sidebar; O1/O2 need the wide region.
  await page.evaluate(() => {
    const expand = Array.from(document.querySelectorAll('button'))
      .find(node => /展开|Expand/.test(node.getAttribute('aria-label') || ''))
    if (expand) expand.click()
  })
  await page.waitForTimeout(1200)
}

/** Everything the O checks read; ids come from our own registrations and the host's stable attributes. */
const readSidebar = page => page.evaluate(() => ({
  ours: document.querySelectorAll('[data-dsh-cli-sidebar]').length,
  mode: document.querySelector('[data-dsh-cli-sidebar]')?.getAttribute('data-dsh-cli-sidebar-mode') || '',
  hostArea: document.querySelectorAll('[data-sidebar-list-area]').length,
  hostRows: document.querySelectorAll('[data-row-key^="session:"]').length,
  pinned: document.querySelectorAll('[data-dsh-cli-pinned]').length,
  groupTitles: document.querySelectorAll('[data-dsh-cli-group-title]').length,
  groups: document.querySelectorAll('[data-dsh-cli-group="workspace"]').length,
  archived: document.querySelectorAll('[data-dsh-cli-group="archived"]').length,
  rows: document.querySelectorAll('[data-dsh-cli-session-row]').length,
  stored: (() => { try { return localStorage.getItem('dsh-cli.sidebar') } catch { return null } })(),
}))

/** O1 · the default switch value renders the host's own browser, not ours. */
check('O1', 'default state keeps the host native sidebar', async ctx => {
  const page = ctx.page
  await bootWithSidebar(page, ctx.url, 'host')
  const data = await pollValue(page, () => readSidebar(page), value => value.hostArea > 0 || value.hostRows > 0, 10000)
  await page.screenshot({ path: '/tmp/sidebar-host.png' }).catch(() => {})
  return {
    ok: data.ours === 0 && data.hostArea >= 1 && data.hostRows >= 1 && data.stored === 'host',
    measured: `ours=${data.ours} hostArea=${data.hostArea} hostRows=${data.hostRows} stored=${JSON.stringify(data.stored)}`,
  }
})

/** O2 · `cli` renders our three layers: a pinned seat, workspace titles and the archived seat. */
check('O2', 'cli state renders the three-layer list', async ctx => {
  const page = ctx.page
  await bootWithSidebar(page, ctx.url, 'cli')
  const data = await pollValue(page, () => readSidebar(page), value => value.ours === 1, 12000)
  await page.screenshot({ path: '/tmp/sidebar-cli.png' }).catch(() => {})
  return {
    ok: data.ours === 1 && data.mode === 'cli' && data.hostArea === 0
      && data.pinned >= 1 && data.groupTitles >= 1 && data.groups >= 1 && data.archived === 1 && data.rows >= 1,
    measured: `ours=${data.ours} mode=${JSON.stringify(data.mode)} hostArea=${data.hostArea} pinned=${data.pinned}`
      + ` titles=${data.groupTitles} groups=${data.groups} archived=${data.archived} rows=${data.rows}`,
  }
})

/** O3 · switching back to `host` restores the host browser (and persists the default). */
check('O3', 'switching back to host restores the native list', async ctx => {
  const page = ctx.page
  await bootWithSidebar(page, ctx.url, 'host')
  const data = await pollValue(page, () => readSidebar(page), value => value.ours === 0 && value.hostArea > 0, 10000)
  return {
    ok: data.ours === 0 && data.hostArea >= 1 && data.hostRows >= 1 && data.stored === 'host',
    measured: `ours=${data.ours} hostArea=${data.hostArea} hostRows=${data.hostRows} stored=${JSON.stringify(data.stored)}`,
  }
})

/* --------------------------------------------------- P1: the status sheet -- */

/** Everything the P1 check reads: the scrollport, its content, the tail row. */
const readStatusDialog = page => page.evaluate(() => {
  const body = document.querySelector('.dsh-cli-overlay.dsh-cli-dialog .dsh-cli-status')
  if (!body) return { missing: '.dsh-cli-overlay.dsh-cli-dialog .dsh-cli-status' }
  const shell = body.closest('.dsh-cli-dialog')
  const rect = shell.getBoundingClientRect()
  const sections = Array.from(shell.querySelectorAll('.dsh-cli-status-section'))
  const last = sections.length === 0 ? null : sections[sections.length - 1].getBoundingClientRect()
  return {
    overflowY: getComputedStyle(shell).overflowY,
    overflowX: getComputedStyle(shell).overflowX,
    scrollHeight: shell.scrollHeight,
    clientHeight: shell.clientHeight,
    scrollTop: Math.round(shell.scrollTop),
    dialog: { top: +rect.top.toFixed(1), bottom: +rect.bottom.toFixed(1), height: +rect.height.toFixed(1) },
    last: last === null ? null : { top: +last.top.toFixed(1), bottom: +last.bottom.toFixed(1) },
    viewport: window.innerHeight,
    sections: sections.length,
  }
})

/** Open `/status` through the panel's own command path. */
async function openStatusOverlay(page) {
  // An earlier check (O1–O3) may have reloaded the app, which closes the panel.
  if (await page.locator('.dsh-cli-input textarea').count() === 0) {
    await openCliPanel(page)
    // A reopened panel can land on the session picker; pick a row so the
    // composer mounts before the check gives up.
    if (await page.locator('.dsh-cli-input textarea').count() === 0 && await page.locator('.dsh-cli-session').count() > 0) {
      await page.locator('.dsh-cli-session').first().click({ timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(2500)
    }
  }
  const input = page.locator('.dsh-cli-input textarea').first()
  if (await input.count() === 0) throw new Missing('.dsh-cli-input textarea')
  await input.focus({ timeout: 5000 }).catch(() => {})
  await input.fill('/status')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(700)
  return page.locator('.dsh-cli-overlay.dsh-cli-dialog .dsh-cli-status').count()
}

/**
 * P1 · the /status sheet scrolls inside the layer in a short window.
 *
 * The defect: the dialog painted with `overflow: hidden`, so on a 600px-high
 * window the bottom section (shortcut registration) was cut off with no
 * scrollbar. The dialog is `inset: 0`, so it is already capped by the layer;
 * it must be the scrollport now, its content must not be clamped by a vh cap,
 * and End must bring the last section fully above the dialog's bottom edge.
 */
check('P1', 'status overlay scrolls in a 600px window', async ctx => {
  const page = ctx.page
  const original = page.viewportSize() || { width: 1440, height: 900 }
  try {
    await page.setViewportSize({ width: 1440, height: 600 })
    await page.waitForTimeout(600)
    if (await openStatusOverlay(page) === 0) throw new Missing('.dsh-cli-overlay.dsh-cli-dialog .dsh-cli-status (/status did not open)')
    const top = await pollValue(page, () => readStatusDialog(page), value => value.missing === undefined || value.sections > 0, 6000)
    if (top.missing) throw new Missing(top.missing)
    await page.screenshot({ path: '/tmp/status-600-top.png' }).catch(() => {})
    const scrolls = top.overflowY === 'auto' || top.overflowY === 'scroll'
    const overflows = top.scrollHeight > top.clientHeight + 1
    // End is the reading key the dialog binds: it must reach the true bottom.
    await page.keyboard.press('End')
    await page.waitForTimeout(300)
    const bottom = await readStatusDialog(page)
    await page.screenshot({ path: '/tmp/status-600-bottom.png' }).catch(() => {})
    const tail = bottom.last
    const tailVisible = tail !== null && tail.bottom <= bottom.dialog.bottom + 1
    const moved = bottom.scrollTop > top.scrollTop
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const closed = await page.locator('.dsh-cli-overlay.dsh-cli-dialog .dsh-cli-status').count() === 0
    // The tall window keeps the same rule: the dialog scrolls only when the
    // sheet is taller than it (this fixture is), never a second scrollport.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(500)
    if (await openStatusOverlay(page) === 0) throw new Missing('.dsh-cli-status at 900px')
    const tall = await readStatusDialog(page)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
    const tallOk = (tall.overflowY === 'auto' || tall.overflowY === 'scroll') && tall.overflowX === 'hidden'
    return {
      ok: scrolls && overflows && moved && tailVisible && closed && tallOk,
      measured: `600: overflow-y=${top.overflowY} scrollH=${top.scrollHeight} clientH=${top.clientHeight}`
        + ` scrollTop ${top.scrollTop}->${bottom.scrollTop} last.bottom=${tail === null ? 'n/a' : tail.bottom}`
        + ` dialog.bottom=${bottom.dialog.bottom} tailVisible=${tailVisible} esc=${closed ? 'closed' : 'OPEN'}`
        + ` sections=${top.sections}`
        + ` | 900: ${tall.overflowY} scrollH=${tall.scrollHeight} clientH=${tall.clientHeight}`,
    }
  } finally {
    await page.setViewportSize(original).catch(() => {})
    await page.waitForTimeout(300)
  }
})

/* ---------------------------------------------------------------- main ---- */

function summarize(fixture, fixtureState) {
  if (fixture === null) return 'fixture: none (checks will report missing)'
  const f = fixture.features
  const w = fixture.window
  return `fixture primary: ${fixture.id} cwd=${fixture.cwd || '?'} events=${fixture.entries} score=${fixture.score}`
    + ` [subagent=${f.subagent} edit=${f.edit} write=${f.write} injections=${f.injection} fences=${f.fence} longOutput=${f.longOutput}]`
    + ` window[subagent=${w.subagent} write=${w.write} edit=${w.edit} injections=${w.injections}]`
    + (fixtureState === null ? '' : ` · open=${fixtureState.opened ? 'yes' : `no (${fixtureState.reason})`}`)
}

function selectedChecks(only) {
  const spec = String(only || '').split(',').map(value => value.trim()).filter(Boolean)
  if (spec.length === 0) return CHECKS.slice()
  return CHECKS.filter(item => spec.some(token => item.id === token || item.cat === token))
}

function statusLabel(status) {
  return status === 'pass' ? 'pass' : status === 'missing' ? 'missing' : 'FAIL'
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || (args.url === '' && (args.port === 0 || args.token === ''))) {
    process.stdout.write('usage: node scripts/verify-render.mjs --port <port> --token <token> [--only A,B] [--headful]\n')
    return args.help ? 0 : 2
  }
  const url = args.url !== '' ? args.url : `http://127.0.0.1:${args.port}/?token=${encodeURIComponent(args.token)}`
  const checks = selectedChecks(args.only)
  if (checks.length === 0) {
    process.stdout.write(`render spec: 0/0 passed\nproblem: --only ${JSON.stringify(args.only)} matched no check\n`)
    return 2
  }
  const fixtureInfo = pickFixture(args)
  const primary = fixtureInfo.primary || null
  const logFixture = fixtureInfo.log || primary
  const injectionFixture = fixtureInfo.injection || primary
  const todoFixture = fixtureInfo.todo || primary
  const jobFixture = fixtureInfo.job || primary
  const turnFailFixture = fixtureInfo.turnFail || primary
  const shikiFixture = fixtureInfo.shiki || null
  const logScoreOf = typeof fixtureInfo.logScore === 'function' ? fixtureInfo.logScore : () => 0
  process.stdout.write(`${summarize(primary, null)}\n`)
  // Say which session each family reads and why, so a 06:00 reader can check
  // the pick without re-deriving the scoring. A3/A10 depend on a Write body and
  // a diff inside the 600-row window, which the primary fixture may not carry.
  if (primary !== null) {
    const logWhy = `window.write=${logFixture.window.write} window.edit=${logFixture.window.edit} logScore=${logScoreOf(logFixture)}`
    if (logFixture !== null && logFixture.id !== primary.id) {
      process.stdout.write(`fixture log: ${logFixture.id} != primary — A3 (Write body col9) / A10 (diff +/- colors) read this one;`
        + ` ${logWhy} vs primary logScore=${logScoreOf(primary)}\n`)
    } else {
      process.stdout.write(`fixture log: same as primary — no split: ${logWhy}; A3/A10 would report missing without a Write/diff\n`)
    }
    if (fixtureInfo.shiki !== null && fixtureInfo.shiki !== undefined) {
      process.stdout.write(`fixture shiki: ${fixtureInfo.shiki.id} cwd=${fixtureInfo.shiki.cwd || '?'} renderFence=${fixtureInfo.shiki.features.renderFence} langs=${JSON.stringify(fixtureInfo.shiki.features.renderLangs || [])}\n`)
    }
    if (injectionFixture !== null && injectionFixture.id !== primary.id) {
      process.stdout.write(`fixture injection: ${injectionFixture.id} != primary — primary has no >3-line injection, C3 reads this one`
        + ` (longInjections=${injectionFixture.longInjections.length})\n`)
    } else {
      process.stdout.write(`fixture injection: same as primary (longInjections=${primary.longInjections.length}; C3 falls back to any foldable notice)\n`)
    }
    process.stdout.write(`fixture scan: ${fixtureInfo.poolSize || 0} sessions in pool, `
      + `${Array.isArray(fixtureInfo.injectionPool) ? fixtureInfo.injectionPool.length : 0} long-injection samples across sessions\n`)
  }

  const { chromium } = loadPlaywright()
  if (!existsSync(CHROME)) {
    process.stdout.write(`render spec: 0/${checks.length} passed\nproblem: chrome not found at ${CHROME}\n`)
    return 1
  }
  const browser = await chromium.launch({ executablePath: CHROME, headless: !args.headful })
  const results = []
  const pageErrors = []
  const notes = []
  const fixtureStates = new Map()
  let fixtureState = { opened: false, reason: 'not attempted' }
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => pageErrors.push(String(error && error.message ? error.message : error)))
    page.on('requestfailed', request => {
      const url = request.url()
      if (/favicon|hmr/.test(url)) return
      pageErrors.push(`requestfailed ${url.slice(0, 120)} ${request.failure() ? request.failure().errorText : ''}`)
    })
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(Math.max(3000, args.wait))

    // The shell opens on the chat surface; the CLI panel is a right-panel entry.
    await openCliPanel(page)
    if (await page.locator('.dsh-cli-root').count() === 0) {
      throw new Error('CLI panel did not mount (no .dsh-cli-root)')
    }
    await installHelpers(page)

    // A checks measure the log baseline, B/C the native surface; E2 walks all
    // three itself. N drives local shell rows, which the host-embedded native
    // transcript does not paint, so N reads the log renderer.
    const MODE_FOR_CATEGORY = { A: 2, B: 0, C: 0, D: 0, E: 0, I: 0, N: 2 }
    let currentMode = 0
    let openedId = null
    const ctx = {
      page,
      fixture: primary,
      url,
      /** Two real session ids for the pane-drag checks (M1/M2). */
      paneIds: (() => {
        const first = primary && primary.id ? String(primary.id) : ''
        const second = logFixture && logFixture.id ? String(logFixture.id) : ''
        if (first === '' || second === '') return []
        return first === second ? [first, `${first}-pane`] : [first, second]
      })(),
      /** Long-injection samples gathered from every inspected session (C3). */
      injectionPool: Array.isArray(fixtureInfo.injectionPool) ? fixtureInfo.injectionPool : [],
      poolSize: fixtureInfo.poolSize || 0,
      /** Row-dependent checks must not pass on an empty transcript. */
      requireRows: async (min = 5) => {
        const rows = await transcriptCount(page)
        if (rows < min) throw new Missing(`transcript has ${rows} rows (fixture session not open)`)
        return rows
      },
    }

    /**
     * A reads the log fixture (Write body + diff), C3 the injection fixture
     * (only when the primary window has no long injection), everything else
     * the primary. `notes` records which session each switch actually opened.
     */
    const fixtureFor = item => {
      // N drives the composer and the local shell rows only; O reloads the whole
      // app and reads the sidebar. Neither may open a transcript fixture first
      // (a fixture from another profile would fail the /resume picker and delay
      // every check).
      if (item.cat === 'N' || item.cat === 'O' || item.cat === 'P') return null
      // A blind fence never highlights; I3 needs a session whose tail window
      // carries an assistant text fence with a language.
      if (item.id === 'I3') return shikiFixture || primary
      if (item.id === 'F1') return logFixture || primary
      if (item.id === 'F2') return todoFixture
      if (item.id === 'F3') return jobFixture
      if (item.id === 'F4') return turnFailFixture
      return item.id === 'C3' ? injectionFixture : item.cat === 'A' ? logFixture : primary
    }
    // D1 splits the view, so it must run after the keyboard/chip checks. N runs
    // after D and before M: the local shell checks need a mounted, bound pane
    // (D leaves one), while M re-seeds the whole layout (and reloads) at the end.
    const ORDER = ['A', 'B', 'C', 'E', 'I', 'K', 'L', 'D', 'N']
    const queue = ORDER.flatMap(cat => checks.filter(item => item.cat === cat))
      .concat(checks.filter(item => ORDER.indexOf(item.cat) < 0))

    let clearedOverlays = false
    for (const item of queue) {
      const desired = fixtureFor(item)
      let status = 'FAIL'
      let measured = ''
      try {
        // E3 leaves the history overlay open; a later click would land on it.
        if (item.cat === 'D' && !clearedOverlays) {
          clearedOverlays = true
          await page.keyboard.press('Escape')
          await page.waitForTimeout(200)
          await page.keyboard.press('Escape')
          await page.waitForTimeout(300)
        }
        if (desired !== null && desired.id !== openedId) {
          fixtureState = await openFixture(page, desired)
          fixtureStates.set(desired.id, fixtureState)
          await loadWholeWindow(page)
          openedId = desired.id
          currentMode = -1
          ctx.fixture = desired
          notes.push(`${item.id}: opened ${desired.id} → ${fixtureState.opened ? 'yes' : 'no'} (${fixtureState.reason})`)
          if (!fixtureState.opened) {
            // Keep auditing what is on screen: row checks turn missing rather
            // than pretending the fixture rendered.
            openedId = null
          }
        }
        const wanted = item.id === 'F1' ? 2 : MODE_FOR_CATEGORY[item.cat]
        if (wanted !== undefined && wanted !== currentMode) {
          await setMode(page, wanted)
          currentMode = wanted
        }
        const result = await item.run(ctx)
        status = result.ok ? 'pass' : 'FAIL'
        measured = result.measured || ''
      } catch (error) {
        if (error instanceof Missing) {
          status = 'missing'
          measured = `missing: ${error.message}`
        } else {
          status = 'FAIL'
          measured = `error: ${error && error.message ? error.message : String(error)}`
        }
      }
      results.push({ id: item.id, label: item.label, status, measured })
    }
    await page.screenshot({ path: '/tmp/verify-render.png' }).catch(() => {})
  } catch (error) {
    // The panel never came up: every check is missing, never a crash.
    for (const item of checks) {
      if (results.some(result => result.id === item.id)) continue
      results.push({ id: item.id, label: item.label, status: 'missing', measured: `missing: ${error && error.message ? error.message : String(error)}` })
    }
  } finally {
    await browser.close().catch(() => {})
  }

  // Print in the checklist order regardless of execution order (D runs last).
  const ordered = CHECKS.filter(item => results.some(result => result.id === item.id))
    .map(item => results.find(result => result.id === item.id))
  /** Evidence is a single line even when it quotes multi-line DOM text. */
  const oneLine = (text, max = 340) => String(text === undefined || text === null ? '' : text)
    .replace(/\s+/g, ' ').trim().slice(0, max)
  if (notes.length > 0) {
    process.stdout.write(`fixture switches:\n`)
    for (const note of notes) process.stdout.write(`  ${oneLine(note)}\n`)
  }
  for (const result of ordered) {
    const head = `${result.id} ${result.label}`.padEnd(42)
    process.stdout.write(`${head}${statusLabel(result.status).padEnd(8)}evidence: ${oneLine(result.measured)}\n`)
  }
  results.length = 0
  results.push(...ordered)

  const passed = results.filter(result => result.status === 'pass').length
  const failed = results.filter(result => result.status !== 'pass')
  process.stdout.write(`\nrender spec: ${passed}/${results.length} passed\n`)
  if (failed.length > 0) {
    process.stdout.write('failed:\n')
    for (const result of failed) {
      process.stdout.write(`  ${result.id} ${result.status}  ${oneLine(result.measured)}\n`)
    }
  }
  if (pageErrors.length > 0) {
    const unique = Array.from(new Set(pageErrors))
    process.stdout.write(`page errors: ${pageErrors.length} (${unique.slice(0, 2).join(' | ')})\n`)
  }
  const states = []
  if (primary !== null) states.push(`${primary.id.slice(-12)} open=${fixtureStates.get(primary.id) && fixtureStates.get(primary.id).opened ? 'yes' : 'no'}`)
  if (logFixture !== null && primary !== null && logFixture.id !== primary.id) states.push(`log:${logFixture.id.slice(-12)} open=${fixtureStates.get(logFixture.id) && fixtureStates.get(logFixture.id).opened ? 'yes' : 'no'}`)
  if (injectionFixture !== null && primary !== null && injectionFixture.id !== (logFixture || primary).id && injectionFixture.id !== primary.id) states.push(`injection:${injectionFixture.id.slice(-12)} open=${fixtureStates.get(injectionFixture.id) && fixtureStates.get(injectionFixture.id).opened ? 'yes' : 'no'}`)
  process.stdout.write(`fixture: ${states.length === 0 ? 'none' : states.join(' · ')}\n`)
  return failed.length === 0 ? 0 : 1
}

main().then(code => { process.exitCode = code }).catch(error => {
  process.stdout.write(`render spec: 0/0 passed\nproblem: ${error && error.message ? error.message : error}\n`)
  process.exitCode = 1
})
