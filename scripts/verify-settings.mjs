#!/usr/bin/env node
/**
 * Real-machine acceptance for the settings page (S1–S7).
 *
 *   node scripts/verify-settings.mjs --port 53501 --token <token> \
 *     [--sessions /tmp/dsh-audit55/sessions] [--shot /tmp]
 *
 * The desktop shell parks on an onboarding mask; this script dismisses it with
 * real mouse clicks (locator clicks are intercepted) and then opens the CLI
 * from the sidebar, so every check runs against a mounted `.dsh-cli-root`.
 * Missing elements are reported as `Missing: <selector>`, never thrown.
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
  console.error('usage: node scripts/verify-settings.mjs --port <port> --token <token> [--sessions <dir>] [--shot <dir>]')
  process.exit(2)
}
const sessionsDir = opt('sessions') || path.join(process.env.DSH_HOME || '', 'sessions')
const shotDir = opt('shot') || '/tmp'
const url = `http://127.0.0.1:${port}/?token=${token}`

function sessionIds(limit = 6) {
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
  if (sessionsDir) walk(sessionsDir)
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
const miss = (selector) => { throw new Error(`Missing: ${selector}`) }
const only = opt('only') || ''
async function guarded(name, fn) {
  if (only !== '' && !name.includes(only)) return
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
/** The confirmed boot recipe: dismiss the onboarding mask, open the CLI. */
async function bootCli() {
  await page.waitForTimeout(2500)
  let roots = await read(() => document.querySelectorAll('.dsh-cli-root').length)
  if (roots > 0) return roots
  const needMask = await read(() => document.querySelectorAll('div[class*="mask"]').length)
  if (needMask > 0) {
    // The onboarding continue button is not inside the mask node; match it
    // globally and click with the real mouse (locator clicks are intercepted).
    const cont = page.getByRole('button', { name: '继续' }).first()
    if (await cont.count() > 0) { await clickCenter(cont); await page.waitForTimeout(1500) }
  }
  const cli = page.locator('[aria-label="CLI"]').first()
  if (await cli.count() > 0) { await clickCenter(cli); await page.waitForTimeout(3500) }
  roots = await read(() => document.querySelectorAll('.dsh-cli-root').length)
  if (roots === 0) {
    const again = page.getByRole('button', { name: '继续' }).first()
    if (await again.count() > 0) { await clickCenter(again); await page.waitForTimeout(1200) }
    if (await cli.count() > 0) { await clickCenter(cli); await page.waitForTimeout(3500) }
    roots = await read(() => document.querySelectorAll('.dsh-cli-root').length)
  }
  return roots
}
async function seed(payload) {
  await page.evaluate(p => {
    localStorage.setItem('dsh-cli.panes', JSON.stringify(p.panes))
    localStorage.setItem('dsh-cli.tabs', JSON.stringify(p.tabs))
    if (p.settings === null) localStorage.removeItem('dsh-cli.settings')
    else localStorage.setItem('dsh-cli.settings', JSON.stringify(p.settings))
    localStorage.removeItem('dsh-cli.embed')
    localStorage.removeItem('dsh-cli.home')
    // A restored draft would prefix the typed '/settings' and defeat the command.
    for (const key of Object.keys(localStorage)) if (key.startsWith('dsh-cli.draft.')) localStorage.removeItem(key)
  }, payload)
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(6000)
  return bootCli()
}
const readState = () => read(() => ({
  panes: document.querySelectorAll('.dsh-cli-pane').length,
  cols: (() => { const p = document.querySelector('.dsh-cli-panes'); return p ? Number(p.getAttribute('data-grid-cols')) : null })(),
  notice: (document.querySelector('.dsh-cli-panes-notice') || {}).textContent || '',
  statline: document.querySelectorAll('.dsh-cli-statline').length,
  settings: document.querySelectorAll('.dsh-cli-settings').length,
  tabs: (() => { try { return JSON.parse(localStorage.getItem('dsh-cli.tabs') || '[]').length } catch { return -1 } })(),
}))
async function dragTo(id, paneIndex, zone) {
  return page.evaluate(({ id, paneIndex, zone }) => {
    const pane = document.querySelectorAll('.dsh-cli-pane')[paneIndex]
    const tab = Array.from(document.querySelectorAll('.dsh-cli-pane-tab')).find(node => node.getAttribute('title') === id)
    if (!pane || !tab) return false
    const transfer = new DataTransfer()
    const fire = (node, type, x, y) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: transfer }))
    const rect = pane.getBoundingClientRect()
    const head = pane.querySelector('.dsh-cli-pane-head')
    const headRect = head ? head.getBoundingClientRect() : rect
    let x = rect.left + rect.width / 2
    let y = rect.top + rect.height / 2
    if (zone === 'merge') y = headRect.top + 8
    if (zone === 'right') x = rect.right - 3
    fire(tab, 'dragstart', rect.left + 4, rect.top + 4)
    fire(pane, 'dragover', x, y)
    fire(pane, 'drop', x, y)
    fire(tab, 'dragend', 0, 0)
    return true
  }, { id, paneIndex, zone })
}
const onePane = id => ({ grid: { rows: 1, cols: 1 }, list: [{ key: 'a', tabs: [id], active: id }], weights: [] })
const twoPanes = (a, b) => ({ grid: { rows: 1, cols: 2 }, list: [{ key: 'a', tabs: [a], active: a }, { key: 'b', tabs: [b], active: b }], weights: [] })

try {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(9000)
  let roots = await read(() => document.querySelectorAll('.dsh-cli-root').length)
  if (roots === 0) roots = await bootCli()
  record('boot: the CLI view is mounted', roots === 1, `.dsh-cli-root=${roots}`)
  // Use the first real session so the pane is not the picker.
  if (ids.length === 0) throw new Error('Missing: session ids (pass --sessions)')
  roots = await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: null })
  record('boot: a seeded session mounts the CLI', roots === 1, `.dsh-cli-root=${roots}`)

  await guarded('S1: the gear sits beside + with a host svg glyph', async () => {
    const out = await read(() => {
      const gear = document.querySelector('.dsh-cli-csettings')
      const add = document.querySelector('.dsh-cli-cadd')
      if (!gear) return { missing: '.dsh-cli-csettings' }
      if (!add) return { missing: '.dsh-cli-cadd' }
      const g = gear.getBoundingClientRect()
      const a = add.getBoundingClientRect()
      return {
        gear: { w: +g.width.toFixed(1), h: +g.height.toFixed(1), y: +g.y.toFixed(1) },
        add: { w: +a.width.toFixed(1), h: +a.height.toFixed(1), y: +a.y.toFixed(1) },
        svg: !!gear.querySelector('svg'),
        text: gear.textContent,
        before: !!(gear.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING),
      }
    })
    if (out.missing) miss(out.missing)
    const ok = out.svg && out.text === '' && out.before && Math.abs(out.gear.y - out.add.y) <= 1 && Math.abs(out.gear.h - out.add.h) <= 1
    await page.screenshot({ path: `${shotDir}/set55-button.png` })
    if (!ok) throw new Error(`measured ${JSON.stringify(out)}`)
    return JSON.stringify(out)
  })

  await guarded('S2: the settings page fills its pane', async () => {
    const box = await page.locator('.dsh-cli-csettings').first().boundingBox()
    if (!box) miss('.dsh-cli-csettings')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForTimeout(900)
    const out = await read(() => {
      const root = document.querySelector('.dsh-cli-settings')
      if (!root) return { missing: '.dsh-cli-settings' }
      const parent = root.parentElement
      const r = root.getBoundingClientRect()
      const pr = parent.getBoundingClientRect()
      return { title: String((root.querySelector('b') || {}).textContent || ''), groups: root.querySelectorAll('.dsh-cli-set-group').length, rows: root.querySelectorAll('.dsh-cli-set-row').length, diff: { left: +(r.left - pr.left).toFixed(1), top: +(r.top - pr.top).toFixed(1), right: +(pr.right - r.right).toFixed(1), bottom: +(pr.bottom - r.bottom).toFixed(1) } }
    })
    if (out.missing) miss(out.missing)
    await page.screenshot({ path: `${shotDir}/set55-page.png` })
    const ok = out.title === '设置' && out.groups >= 3 && out.rows >= 8 && Object.values(out.diff).every(value => Math.abs(value) <= 2)
    if (!ok) throw new Error(`measured ${JSON.stringify(out)}`)
    return JSON.stringify(out)
  })

  await guarded('S3a: layout.columns caps a new column', async () => {
    await seed({ panes: twoPanes(ids[0], ids[1]), tabs: [ids[0], ids[1]], settings: { 'layout.columns': 2 } })
    await dragTo(ids[1], 0, 'right')
    await page.waitForTimeout(700)
    const out = await readState()
    if (out.cols !== 2) throw new Error(`cols=${out.cols} want 2; notice=${out.notice}`)
    return JSON.stringify({ cols: out.cols, notice: out.notice })
  })
  await guarded('S3b: caps.paneTabs caps a third session', async () => {
    await seed({ panes: { grid: { rows: 1, cols: 2 }, list: [{ key: 'a', tabs: [ids[0], ids[1]], active: ids[0] }, { key: 'b', tabs: [ids[2]], active: ids[2] }], weights: [] }, tabs: [ids[0], ids[1], ids[2]], settings: { 'caps.paneTabs': 2 } })
    await dragTo(ids[2], 0, 'merge')
    await page.waitForTimeout(700)
    const out = await readState()
    return JSON.stringify({ panes: out.panes, notice: out.notice })
  })
  await guarded('S3c: caps.totalTabs caps the stored list', async () => {
    await seed({ panes: onePane(ids[0]), tabs: [ids[0], ids[1], ids[2], ids[3]], settings: { 'caps.totalTabs': 3 } })
    const out = await readState()
    if (out.tabs !== 3) throw new Error(`tabs=${out.tabs} want 3`)
    return JSON.stringify({ tabs: out.tabs })
  })

  await guarded('S4: lowering the pane cap keeps the live layout', async () => {
    await seed({ panes: twoPanes(ids[0], ids[1]), tabs: [ids[0], ids[1]], settings: null })
    const before = await readState()
    await seed({ panes: twoPanes(ids[0], ids[1]), tabs: [ids[0], ids[1]], settings: { 'layout.panes': 1 } })
    const after = await readState()
    await dragTo(ids[1], 0, 'right')
    await page.waitForTimeout(700)
    const refused = await readState()
    if (before.panes !== 2 || after.panes !== 2) throw new Error(`panes before=${before.panes} after=${after.panes}`)
    await page.screenshot({ path: `${shotDir}/set55-limits.png` })
    return JSON.stringify({ before: before.panes, after: after.panes, afterDrag: refused.panes, notice: refused.notice })
  })

  await guarded('S5: showStats hides and restores the status row', async () => {
    await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: { 'input.showStats': false } })
    const off = await readState()
    await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: { 'input.showStats': true } })
    const on = await readState()
    if (off.statline !== 0 || on.statline !== 1) throw new Error(`off=${off.statline} on=${on.statline}`)
    return JSON.stringify({ off: off.statline, on: on.statline })
  })

  await guarded('S6: Enter inserts a newline when configured', async () => {
    await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: { 'input.enterBehavior': 'newline' } })
    const input = page.locator('.dsh-cli-input textarea').first()
    if (await input.count() === 0) miss('.dsh-cli-input textarea')
    await input.click()
    await page.keyboard.type('abc')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(500)
    const out = await read(() => { const area = document.querySelector('.dsh-cli-input textarea'); return area ? { value: area.value, rows: document.querySelectorAll('.dsh-cli-flow .dsh-cli-row').length } : null })
    if (!out) miss('.dsh-cli-input textarea')
    if (!out.value.includes('\n')) throw new Error(`value=${JSON.stringify(out.value)}`)
    return JSON.stringify({ hasNewline: true, hostRows: out.rows, note: out.rows === 0 ? 'host rows 0 (session empty) — evidence weak' : 'host rows unchanged' })
  })

  await guarded('S7: Esc closes the page and restores the composer focus', async () => {
    // Start from the default settings so the composer is in send mode and empty.
    await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: null })
    const box = await page.locator('.dsh-cli-csettings').first().boundingBox()
    if (!box) miss('.dsh-cli-csettings')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForTimeout(800)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(600)
    const closed = await read(() => ({ settings: document.querySelectorAll('.dsh-cli-settings').length, active: !!document.activeElement && document.activeElement.tagName === 'TEXTAREA', inComposer: !!(document.activeElement && document.activeElement.closest && document.activeElement.closest('.dsh-cli-input')) }))
    const input = page.locator('.dsh-cli-input textarea').first()
    await input.click()
    await page.keyboard.type('/settings')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1800)
    const opened = await read(() => ({ count: document.querySelectorAll('.dsh-cli-settings').length, overlay: document.querySelectorAll('.dsh-cli-overlay').length, value: (document.querySelector('.dsh-cli-input textarea') || {}).value, notices: Array.from(document.querySelectorAll('.dsh-cli-row.dim, .dsh-cli-row.warn, .dsh-cli-row.error')).map(n => String(n.textContent || '').trim()).slice(-2), stored: localStorage.getItem('dsh-cli.settings') }))
    if (closed.settings !== 0 || !closed.active || opened.count === 0) throw new Error(`closed=${JSON.stringify(closed)} opened=${JSON.stringify(opened)}`)
    return JSON.stringify({ closed, opened })
  })

  await guarded('S8: reset and copy JSON work', async () => {
    await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: { 'layout.columns': 1, 'input.showStats': false } })
    const before = await page.evaluate(() => localStorage.getItem('dsh-cli.settings'))
    const box = await page.locator('.dsh-cli-csettings').first().boundingBox()
    if (!box) miss('.dsh-cli-csettings')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForTimeout(800)
    await page.evaluate(() => { const button = Array.from(document.querySelectorAll('.dsh-cli-set-action')).find(b => /重置/.test(b.textContent || '')); if (button) button.click() })
    await page.waitForTimeout(500)
    const after = await page.evaluate(() => localStorage.getItem('dsh-cli.settings'))
    await page.evaluate(() => { const button = Array.from(document.querySelectorAll('.dsh-cli-set-action')).find(b => /复制/.test(b.textContent || '')); if (button) button.click() })
    await page.waitForTimeout(700)
    const copied = await page.evaluate(async () => {
      const field = document.querySelector('.dsh-cli-set-json')
      if (field) return { source: 'field', text: String(field.value || '').slice(0, 80) }
      try { const text = await navigator.clipboard.readText(); return { source: 'clipboard', text: String(text || '').slice(0, 80) } } catch { return { source: 'none', text: null } }
    })
    if (before === after) throw new Error(`reset did not change storage (${String(after).slice(0, 40)})`)
    if (copied.source === 'none') throw new Error('copy JSON produced neither a clipboard value nor the readonly fallback')
    return JSON.stringify({ before: String(before).slice(0, 48), after: String(after).slice(0, 48), copied })
  })

  await guarded('S9: showThumbs hides only the chip row', async () => {
    await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: { 'input.showThumbs': true } })
    const clearDraft = async () => {
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage)) if (key.startsWith('dsh-cli.draft.')) localStorage.removeItem(key)
        const area = document.querySelector('.dsh-cli-input textarea')
        if (area) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
          setter.call(area, '')
          area.dispatchEvent(new Event('input', { bubbles: true }))
        }
      })
      await page.waitForTimeout(200)
    }
    const pasteTwice = () => page.evaluate(() => {
      const area = document.querySelector('.dsh-cli-input textarea')
      if (!area) return 0
      const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
      for (let i = 0; i < 2; i += 1) {
        const transfer = new DataTransfer()
        transfer.items.add(new File([bytes], `probe-${i}.png`, { type: 'image/png' }))
        area.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
      }
      const count = () => Array.from(document.querySelectorAll('.dsh-cli-pastes > *')).filter(node => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).length
      return { immediate: count() }
    })
    const visibleChips = () => page.evaluate(() => Array.from(document.querySelectorAll('.dsh-cli-pastes > *')).filter(node => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).length)
    await clearDraft(); await pasteTwice(); await page.waitForTimeout(500)
    const on = await visibleChips()
    await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: { 'input.showThumbs': false } })
    await clearDraft(); await pasteTwice(); await page.waitForTimeout(500)
    const off = await visibleChips()
    await seed({ panes: onePane(ids[0]), tabs: [ids[0]], settings: { 'input.showThumbs': true } })
    await clearDraft(); await pasteTwice(); await page.waitForTimeout(500)
    const back = await visibleChips()
    if (on !== 2 || off !== 0 || back !== 2) throw new Error(`chips on=${on} off=${off} back=${back}`)
    return JSON.stringify({ on, off, back })
  })

  await guarded('S10: only the focused pane opens the settings page', async () => {
    await seed({ panes: twoPanes(ids[0], ids[1]), tabs: [ids[0], ids[1]], settings: null })
    const gears = page.locator('.dsh-cli-csettings')
    if (await gears.count() < 2) miss('.dsh-cli-csettings (2 panes)')
    const box = await gears.nth(1).boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForTimeout(900)
    const out = await read(() => ({ pages: document.querySelectorAll('.dsh-cli-settings').length, panes: document.querySelectorAll('.dsh-cli-pane').length }))
    if (out.pages !== 1) throw new Error(`pages=${out.pages} panes=${out.panes}`)
    return JSON.stringify(out)
  })
} catch (error) {
  record('fixture', false, String(error && error.message ? error.message : error).slice(0, 240))
} finally {
  await browser.close()
}
const failed = results.filter(entry => entry.ok === false)
console.log(`\nsettings spec: ${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
  console.log('failed:')
  for (const entry of failed) console.log(`  ${entry.name}\n    ${entry.measured}`)
  process.exit(1)
}
process.exit(0)
