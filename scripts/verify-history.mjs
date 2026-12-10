#!/usr/bin/env node
/**
 * Real-browser check for the cross-session history filter (Ctrl+R).
 *
 * Usage:
 *   node scripts/verify-history.mjs --port 52050 --token <token>
 *   node scripts/verify-history.mjs --url 'http://127.0.0.1:52050/?token=...'
 *
 * Optional:
 *   --user-term <text>   a real human prompt fragment the copy must return
 *   --step4-term <text>  a fragment whose newest raw hit is an injection but
 *                        which also has an older human prompt in that session
 *   --headful            show the browser
 *
 * What it proves, in order:
 *  1. the CLI panel mounts and Ctrl+R opens the history overlay;
 *  2. for each host-injection prefix the result list contains no injected row;
 *  3. a real human prompt is still found (the filter did not empty the list);
 *  4. a session whose newest raw hit is an injection still shows up because a
 *     newer document does not outrank the real prompt behind it (1.0.8).
 *
 * It never touches a session id: every assertion keys off prompt text, so the
 * script can run against any copy of a profile. It closes its own browser and
 * leaves the instance running for the caller.
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/* The prefixes the Host writes, anchored at the first non-space character.
 * Kept in sync with HOST_NOTICE in client.js; a row that starts with one of
 * these is an injection the filter is supposed to drop. */
const HOST_NOTICE = /^(?:background job \S+ \(|Background subagent \S+ (?:finished|failed before it finished)\b|Agent \S+ sent a message:|Time sampled while preparing turn\b|Current runtime context\.|<goal_(?:round|blocked|complete)>|<skill_content name=|\[model changed:|\[SCHEDULE REMINDER|The user changed the approval policy|The approval policy changed from|The working directory changed from|This is an automatically generated check|You are repeating the exact same tool call|Repeated tool call detected:)/

/** Host-injection families, one search term each, plus the two real prompts. */
const INJECTION_TERMS = [
  'background job',
  'Sent a message',
  '<goal_round>',
  'Background subagent',
  '<skill_content',
  'Current runtime context',
  'Time sampled while preparing turn',
]

/** Real human prompt fragments present in the isolated copy. */
const DEFAULT_USER_TERM = '本地历史过滤验证'
const DEFAULT_STEP4_TERM = '2026-12-10'

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

function parseArgs(argv) {
  const out = { port: 0, token: '', url: '', headful: false, userTerm: DEFAULT_USER_TERM, step4Term: DEFAULT_STEP4_TERM }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => argv[i + 1]
    if (arg === '--port') { out.port = Number(next()); i += 1 }
    else if (arg === '--token') { out.token = String(next()); i += 1 }
    else if (arg === '--url') { out.url = String(next()); i += 1 }
    else if (arg === '--user-term') { out.userTerm = String(next()); i += 1 }
    else if (arg === '--step4-term') { out.step4Term = String(next()); i += 1 }
    else if (arg === '--headful') { out.headful = true }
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

function hostOf(hit) {
  const kind = hit && typeof hit.sourceKind === 'string' ? hit.sourceKind : null
  return kind
}

/** Mirrors CORE.isUserAuthored for the shapes this route actually returns. */
function isHuman(hit) {
  const kind = hostOf(hit)
  if (kind !== null && kind !== '') return kind === 'user'
  return !HOST_NOTICE.test(String((hit && hit.text) || '').trimStart())
}

/** Rows render `xxxxxx · <prompt>`; the local list renders the prompt alone. */
function promptOf(row) {
  return String(row || '').replace(/^[0-9a-z]{6} · /, '').trim()
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || (args.url === '' && (args.port === 0 || args.token === ''))) {
    process.stdout.write('usage: node scripts/verify-history.mjs --port <port> --token <token>\n')
    return args.help ? 0 : 2
  }
  const url = args.url !== '' ? args.url : `http://127.0.0.1:${args.port}/?token=${encodeURIComponent(args.token)}`
  const { chromium } = loadPlaywright()
  if (!existsSync(CHROME)) {
    process.stdout.write(`history filter: failed (1 problems)\nproblem: chrome not found at ${CHROME}\n`)
    return 1
  }

  const browser = await chromium.launch({ executablePath: CHROME, headless: !args.headful })
  const problems = []
  let checks = 0
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(String(error)))
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(7000)

    // 1. Switch to the CLI view when the shell did not land there directly.
    if (await page.locator('[class*="dsh-cli-pane"]').count() === 0) {
      const entry = page.locator('div[class*="panelEntry"]', { hasText: 'CLI' }).first()
      if (await entry.count() > 0) await entry.click({ timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(3000)
    }
    checks += 1
    if (await page.locator('[class*="dsh-cli-pane"]').count() === 0) {
      problems.push('CLI panel did not mount')
      throw new Error('no CLI panel')
    }

    // 2. Ctrl+R opens the overlay.
    await page.keyboard.press('Control+r')
    await page.waitForTimeout(1500)
    checks += 1
    if (await page.locator('.dsh-cli-search').count() === 0) {
      problems.push('Ctrl+R did not open the history overlay')
      throw new Error('no history overlay')
    }

    const terms = INJECTION_TERMS.map(term => ({ term, kind: 'injection' }))
      .concat([{ term: args.userTerm, kind: 'user' }])
      .concat([{ term: args.step4Term, kind: 'step4' }])

    for (const { term, kind } of terms) {
      await page.fill('.dsh-cli-search', term)
      // 180 ms debounce plus one Host scan over the newest 150 sessions.
      await page.waitForTimeout(2600)
      const seen = await page.evaluate(() => {
        const remote = Array.from(document.querySelectorAll('.dsh-cli-hist-hit'))
          .map(node => (node.querySelector('.dsh-cli-hist-text') || node).innerText)
        const local = Array.from(document.querySelectorAll('.dsh-cli-matches button'))
          .filter(node => !node.classList.contains('dsh-cli-hist-hit'))
          .map(node => (node.querySelector('.dsh-cli-hist-text') || node).innerText)
        return { remote, local }
      })
      // The unfiltered Host answer for the same term: what the client had to sift.
      const raw = await page.evaluate(async q => {
        const response = await fetch(`/api/dsh-cli/search?q=${encodeURIComponent(q)}`)
        const payload = await response.json()
        return Array.isArray(payload && payload.hits) ? payload.hits : []
      }, term)

      const rows = seen.remote.concat(seen.local).map(promptOf)
      const injections = rows.filter(text => HOST_NOTICE.test(text.trimStart()))
      const shown = rows.length
      process.stdout.write(`${term.padEnd(36)} results=${String(shown).padStart(2)} injections=${injections.length} raw=${raw.length}\n`)

      checks += 1
      if (injections.length > 0) {
        problems.push(`${term}: ${injections.length} injected row(s) rendered, first: ${JSON.stringify(injections[0].slice(0, 90))}`)
      }

      if (kind === 'user') {
        checks += 1
        if (!rows.some(text => text.includes(term))) {
          problems.push(`real prompt ${JSON.stringify(term)} not found in the history list (0 of ${shown} rows)`)
        }
      }

      if (kind === 'step4') {
        // Sessions where the newest raw hit is an injection but an older human
        // prompt carries the same term: 1.0.7 dropped these entirely.
        const groups = new Map()
        for (const hit of raw) {
          const id = String(hit.sessionId || '')
          if (id === '') continue
          if (!groups.has(id)) groups.set(id, [])
          groups.get(id).push(hit)
        }
        const shadowed = []
        for (const [id, hits] of groups) {
          if (hits.length < 2) continue
          if (isHuman(hits[0])) continue
          if (!hits.slice(1).some(isHuman)) continue
          shadowed.push(id)
        }
        const suffixes = new Set(seen.remote.map(row => String(row).slice(0, 6)))
        for (const id of shadowed) {
          checks += 1
          if (!suffixes.has(id.slice(-6))) {
            problems.push(`session ${id.slice(-6)} newest hit is an injection, older human prompt exists, but the session is missing from cross-session results`)
          }
        }
        if (shadowed.length === 0) {
          process.stdout.write(`${' '.repeat(37)}step4: no shadowed session in this copy (not constructed)\n`)
        } else {
          process.stdout.write(`${' '.repeat(37)}step4: ${shadowed.length} session(s) whose newest raw hit is an injection, all present\n`)
        }
      }
    }

    if (pageErrors.length > 0) {
      checks += 1
      problems.push(`page error: ${pageErrors[0].slice(0, 120)}`)
    }

    await page.screenshot({ path: '/tmp/verify-history-crtl-r.png' }).catch(() => {})
  } finally {
    await browser.close().catch(() => {})
  }

  if (problems.length === 0) {
    process.stdout.write(`history filter: ok (${checks} checks)\n`)
    return 0
  }
  process.stdout.write(`history filter: failed (${problems.length} problems)\n`)
  for (const problem of problems) process.stdout.write(`problem: ${problem}\n`)
  return 1
}

main().then(code => { process.exitCode = code }).catch(error => {
  process.stdout.write(`history filter: failed (1 problems)\nproblem: ${error && error.message ? error.message : error}\n`)
  process.exitCode = 1
})
