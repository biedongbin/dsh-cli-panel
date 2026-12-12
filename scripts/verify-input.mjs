#!/usr/bin/env node
/**
 * Real-machine checks for the composer's Enter path and the Ctrl+R history
 * overlay (P0-1 / P0-2).
 *
 *   node scripts/verify-input.mjs --port 53531 --token <token> \
 *     [--sessions /tmp/dsh-audit57/sessions] [--shot /tmp]
 *
 * Uses the confirmed desktop boot recipe (dismiss the onboarding mask with a
 * real mouse click, then open the CLI from the sidebar) and measures the host's
 * own user rows in the embedded conversation so "did it send" does not depend
 * on a model actually answering.
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const require = createRequire('/Users/biedongbin/.t3/runtime/versions/0.1.14/node_modules/')
const { chromium } = require('playwright-core')

const args = process.argv.slice(2)
const opt = name => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? args[at + 1] : undefined
}
const port = opt('port')
const token = opt('token')
if (!port || !token) {
  console.error('usage: node scripts/verify-input.mjs --port <port> --token <token> [--sessions <dir>] [--shot <dir>]')
  process.exit(2)
}
const sessionsDir = opt('sessions') || path.join(process.env.DSH_HOME || '', 'sessions')
const shotDir = opt('shot') || '/tmp'
const url = `http://127.0.0.1:${port}/?token=${token}`

function sessionIds(limit = 4) {
  const found = []
  const walk = dir => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (found.length >= limit) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name === 'session.v4.jsonl.zstd') found.push(path.basename(path.dirname(full)))
    }
  }
  walk(sessionsDir)
  return found
}
const ids = sessionIds()

const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.setDefaultTimeout(9000)
const results = []
const record = (name, ok, measured) => {
  results.push({ name, ok, measured })
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${measured ? `\n        ${measured}` : ''}`)
}
async function guarded(name, fn) {
  try {
    const measured = await fn()
    if (measured !== undefined) record(name, true, measured)
  } catch (error) {
    record(name, false, error && error.message ? String(error.message).slice(0, 240) : String(error))
  }
}
const read = fn => page.evaluate(fn)
const clickCenter = async locator => {
  const box = await locator.boundingBox()
  if (!box) return false
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  return true
}
/** Confirmed desktop recipe: dismiss the onboarding mask, open the CLI. */
async function bootCli() {
  await page.waitForTimeout(2000)
  let roots = await read(() => document.querySelectorAll('.dsh-cli-root').length)
  if (roots > 0) return roots
  const cont = page.getByRole('button', { name: '继续' }).first()
  if (await cont.count() > 0) { await clickCenter(cont); await page.waitForTimeout(1200) }
  const cli = page.locator('[aria-label="CLI"]').first()
  if (await cli.count() > 0) { await clickCenter(cli); await page.waitForTimeout(3500) }
  roots = await read(() => document.querySelectorAll('.dsh-cli-root').length)
  return roots
}
async function seed(settings) {
  await page.evaluate(p => {
    localStorage.setItem('dsh-cli.panes', JSON.stringify({ grid: { rows: 1, cols: 1 }, list: [{ key: 'a', tabs: [p.id], active: p.id }], weights: [] }))
    localStorage.setItem('dsh-cli.tabs', JSON.stringify([p.id]))
    if (p.settings === null) localStorage.removeItem('dsh-cli.settings')
    else localStorage.setItem('dsh-cli.settings', JSON.stringify(p.settings))
    for (const key of Object.keys(localStorage)) if (key.startsWith('dsh-cli.draft.')) localStorage.removeItem(key)
  }, { id: ids[0], settings })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(6000)
  await bootCli()
  await page.waitForTimeout(1800)
}
/** Host-rendered user rows inside the embedded conversation. */
const hostRows = () => read(() => document.querySelectorAll('[class*="userRow"], [class*="userStack"]').length)
const state = () => read(() => ({
  value: (document.querySelector('.dsh-cli-input textarea') || {}).value,
  hostRows: document.querySelectorAll('[class*="userRow"], [class*="userStack"]').length,
  queue: (() => { try { const key = Object.keys(localStorage).find(name => name.startsWith('dsh-cli.queue.')); return key ? JSON.parse(localStorage.getItem(key) || '[]').length : 0 } catch { return -1 } })(),
  notices: Array.from(document.querySelectorAll('.dsh-cli-row.dim, .dsh-cli-row.warn, [class*="notice"]')).map(node => String(node.textContent || '').trim()).filter(Boolean).slice(-2),
}))

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(9000)
  let roots = await read(() => document.querySelectorAll('.dsh-cli-root').length)
  if (roots === 0) roots = await bootCli()
  if (ids.length === 0) throw new Error('Missing: session ids (pass --sessions)')
  await seed(null)
  roots = await read(() => document.querySelectorAll('.dsh-cli-root').length)
  record('boot: the CLI view is mounted', roots === 1, `.dsh-cli-root=${roots}`)

  await guarded('P0-1a: one Enter moves the message out of the composer', async () => {
    const input = page.locator('.dsh-cli-input textarea').first()
    if (await input.count() === 0) throw new Error('Missing: .dsh-cli-input textarea')
    const before = await state()
    await input.click()
    await page.keyboard.type('hello-one')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(2500)
    const after = await state()
    await page.screenshot({ path: `${shotDir}/p0-enter2.png` })
    const moved = after.hostRows > before.hostRows || after.queue > before.queue
    const clearedOrQueued = moved && after.value.trim() !== 'hello-one'
    if (!clearedOrQueued) throw new Error(`before=${JSON.stringify({ hostRows: before.hostRows, queue: before.queue })} after=${JSON.stringify({ value: after.value, hostRows: after.hostRows, queue: after.queue, notices: after.notices })}`)
    return JSON.stringify({ before: { hostRows: before.hostRows, queue: before.queue }, after: { value: after.value, hostRows: after.hostRows, queue: after.queue } })
  })

  await guarded('P0-1b: three Enters only move one message', async () => {
    const input = page.locator('.dsh-cli-input textarea').first()
    const before = await state()
    await input.click()
    await page.keyboard.type('hello-two')
    for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Enter'); await page.waitForTimeout(120) }
    await page.waitForTimeout(2500)
    const after = await state()
    const deltaRows = after.hostRows - before.hostRows
    const deltaQueue = after.queue - before.queue
    // One message renders as two host nodes (userRow + userStack); a running
    // turn routes the single message to the queue instead. Either way exactly
    // one message per gesture must move.
    const moved = deltaRows / 2 + deltaQueue
    if (moved !== 1) throw new Error(`moved=${moved} deltaRows=${deltaRows} deltaQueue=${deltaQueue} after=${JSON.stringify({ value: after.value, hostRows: after.hostRows, queue: after.queue })}`)
    const delta = moved
    return JSON.stringify({ delta, value: after.value })
  })

  await guarded('P0-1c: newline mode does not send', async () => {
    await seed({ 'input.enterBehavior': 'newline' })
    const input = page.locator('.dsh-cli-input textarea').first()
    const before = await state()
    await input.click()
    await page.keyboard.type('hello-three')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(2000)
    const after = await state()
    const unchanged = after.hostRows === before.hostRows && after.queue === before.queue
    if (!unchanged || !String(after.value).includes('hello-three') || !String(after.value).includes('\n')) {
      throw new Error(`unchanged=${unchanged} value=${JSON.stringify(after.value)} hostRows=${after.hostRows}/${before.hostRows}`)
    }
    return JSON.stringify({ unchanged, hasNewline: String(after.value).includes('\n') })
  })

  await guarded('P0-2: the history overlay hides subagent prompts', async () => {
    await seed(null)
    await page.keyboard.down('Control'); await page.keyboard.press('r'); await page.keyboard.up('Control')
    await page.waitForTimeout(2000)
    const dump = await read(() => {
      const overlay = document.querySelector('.dsh-cli-overlay, .dsh-cli-hist, [class*="hist"]')
      return overlay ? String(overlay.outerHTML).slice(0, 800) : null
    })
    if (dump === null) throw new Error('Missing: history overlay (.dsh-cli-overlay)')
    const rows = await read(() => {
      const selectors = ['.dsh-cli-hist button', '.dsh-cli-hist-list button', '.dsh-cli-overlay button', '.dsh-cli-match', '[data-hist-row]', '.dsh-cli-overlay [role="option"]', '.dsh-cli-overlay li']
      for (const selector of selectors) {
        const nodes = Array.from(document.querySelectorAll(selector))
        const texts = nodes.map(node => String(node.textContent || '').trim()).filter(Boolean)
        if (texts.length > 0) return { selector, texts }
      }
      return { selector: null, texts: [] }
    })
    if (rows.texts.length === 0) throw new Error(`Missing: history rows (dump: ${String(dump).slice(0, 200)})`)
    const agent = rows.texts.filter(text => /^\s*(\*\*只读|只读诊断|只读考古|只读独立复验|发布 \*\*1\.0)/.test(text))
    await page.screenshot({ path: `${shotDir}/p0-history2.png` })
    if (agent.length > 0) throw new Error(`agent rows=${agent.length}: ${JSON.stringify(agent.slice(0, 2))}`)
    return JSON.stringify({ selector: rows.selector, total: rows.texts.length, agent: agent.length, sample: rows.texts.filter(text => !/^\s*\*\*/.test(text)).slice(0, 3) })
  })
  await guarded('P0: every history row carries a fixed-width stamp', async () => {
    await seed(null)
    await page.evaluate(id => {
      localStorage.setItem(`dsh-cli.history.${id}`, JSON.stringify(['legacy prompt without a time']))
    }, ids[0])
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(6000)
    await bootCli()
    await page.waitForTimeout(1500)
    // Two fresh local prompts must arrive stamped.
    const input = page.locator('.dsh-cli-input textarea').first()
    if (await input.count() === 0) throw new Error('Missing: .dsh-cli-input textarea')
    for (const text of ['alpha-1', 'alpha-2']) {
      await input.click()
      await page.keyboard.type(text)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(1800)
    }
    await page.keyboard.down('Control'); await page.keyboard.press('r'); await page.keyboard.up('Control')
    await page.waitForTimeout(2000)
    const read = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.dsh-cli-hist button')).map(node => String(node.textContent || '').trim()).filter(Boolean)
      return { rows }
    })
    if (read.rows.length === 0) throw new Error('Missing: .dsh-cli-hist button rows')
    const stamp = new RegExp('^\\[(\\d\\d-\\d\\d \\d\\d:\\d\\d|\\?\\?-\\?\\? \\?\\?:\\?\\?)\\]')
    const matched = read.rows.filter(text => stamp.test(text))
    const placeholders = read.rows.filter(text => new RegExp('^\\[\\?\\?-\\?\\? \\?\\?:\\?\\?\\]').test(text))
    const fresh = read.rows.filter(text => new RegExp('^\\[\\d\\d-\\d\\d \\d\\d:\\d\\d\\]\\s*(alpha-1|alpha-2)$').test(text))
    await page.screenshot({ path: `${shotDir}/hist60.png` })
    if (matched.length !== read.rows.length) throw new Error(`matched=${matched.length}/${read.rows.length} rows=${JSON.stringify(read.rows.slice(0, 4))}`)
    if (fresh.length < 2) throw new Error(`fresh stamped rows=${JSON.stringify(fresh)}`)
    if (placeholders.length === 0) throw new Error('no migrated row got the placeholder stamp')
    // ordering: stamped rows come before placeholder rows
    const firstPlaceholder = read.rows.findIndex(text => new RegExp('^\\[\\?\\?').test(text))
    const laterReal = firstPlaceholder >= 0 && read.rows.slice(firstPlaceholder + 1).some(text => new RegExp('^\\[\\d\\d-').test(text))
    if (laterReal) throw new Error('a real stamp appears after a placeholder (null ordering is broken)')
    return JSON.stringify({ matched: `${matched.length}/${read.rows.length}`, fresh: fresh.slice(0, 2), placeholder: placeholders.slice(0, 1), first3: read.rows.slice(0, 3) })
  })

} catch (error) {
  record('fixture', false, String(error && error.message ? error.message : error).slice(0, 240))
} finally {
  await browser.close()
}
const failed = results.filter(entry => entry.ok === false)
console.log(`\ninput spec: ${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
  console.log('failed:')
  for (const entry of failed) console.log(`  ${entry.name}\n    ${entry.measured}`)
  process.exit(1)
}
process.exit(0)
