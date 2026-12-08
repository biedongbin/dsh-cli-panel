#!/usr/bin/env node
/**
 * Keep the numbers quoted in the READMEs honest.
 *
 * Runs the three assertion suites, reads their counts, and compares them with
 * the tests badge, the project-stats table and the `client.js` line count in
 * README.md and README.zh-CN.md. Every mismatch is printed as one line and the
 * process exits 1, so drift turns the CI check red instead of shipping.
 *
 * Zero dependencies. Run from anywhere: `node scripts/check-docs.mjs`.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
let checks = 0
let failures = 0

function fail(message) {
  failures += 1
  console.error(message)
}

function number(text) {
  return Number(String(text).replace(/,/g, ''))
}

function runSuite(file, label, pattern) {
  const result = spawnSync(process.execPath, [file], { cwd: ROOT, encoding: 'utf8' })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  if (result.status !== 0) {
    fail(`${label}: suite failed (exit ${result.status === null ? 'null' : result.status})`)
    const tail = output.trim().split('\n').slice(-6).map(line => `  ${line}`).join('\n')
    if (tail !== '') console.error(tail)
    return null
  }
  const match = pattern.exec(output)
  if (match === null) {
    fail(`${label}: suite output has no "${label} assertions" count`)
    return null
  }
  checks += 1
  return number(match[1])
}

function verify(label, documented, actual, documentedText, actualText) {
  checks += 1
  if (documented !== actual) fail(`${label}: docs say ${documentedText}, actual ${actualText}`)
}

const actual = {
  core: runSuite('test/core.mjs', 'core', /core assertions: (\d+) passed/),
  registry: runSuite('test/registry.mjs', 'registry', /registry assertions: (\d+) passed/),
  render: runSuite('test/render.mjs', 'render', /render assertions: (\d+)/),
}
const total = actual.core === null || actual.registry === null || actual.render === null
  ? null
  : actual.core + actual.registry + actual.render

const wc = spawnSync('wc', ['-l', 'client.js'], { cwd: ROOT, encoding: 'utf8' })
const wcMatch = /(\d+)/.exec(wc.stdout || '')
if (wc.status !== 0 || wcMatch === null) {
  fail('client.js: could not run `wc -l client.js`')
} else {
  checks += 1
}
const clientLines = wcMatch === null ? null : number(wcMatch[1])

const READMES = [
  {
    file: 'README.md',
    badgeAlt: /alt="([\d,]+) test assertions"/,
    table: /\|\s*Test assertions\s*\|\s*\*\*([\d,]+)\*\*\s*—\s*core\s+([\d,]+),\s*registry\s+([\d,]+),\s*render\s+([\d,]+)\s*\|/,
    client: /\|\s*`client.js`\s*\|\s*([\d,]+)\s*lines\s*\|/,
  },
  {
    file: 'README.zh-CN.md',
    badgeAlt: /alt="([\d,]+) 条测试断言"/,
    table: /\|\s*测试断言\s*\|\s*\*\*([\d,]+)\*\*\s*——\s*core\s+([\d,]+)、\s*registry\s+([\d,]+)、\s*render\s+([\d,]+)\s*\|/,
    client: /\|\s*`client.js`\s*\|\s*([\d,]+)\s*行\s*\|/,
  },
]

if (total !== null && clientLines !== null) {
  for (const { file, badgeAlt, table, client } of READMES) {
    const text = readFileSync(join(ROOT, file), 'utf8')

    const badgeLine = text.split('\n').find(line => line.includes('badge/tests-'))
    if (badgeLine === undefined) {
      fail(`${file} badge: no tests badge found`)
    } else {
      const alt = badgeAlt.exec(badgeLine)
      if (alt === null) {
        fail(`${file} badge alt: no assertion count found`)
      } else {
        verify(`${file} badge alt`, number(alt[1]), total, `tests-${alt[1]}`, `total is ${total}`)
      }
      const url = /src="[^"]*\/tests-(\d+)/.exec(badgeLine)
      if (url === null) {
        fail(`${file} badge url: no tests-<n> found`)
      } else {
        verify(`${file} badge url`, number(url[1]), total, `tests-${url[1]}`, `total is ${total}`)
      }
    }

    const stats = table.exec(text)
    if (stats === null) {
      fail(`${file} table: assertion row not found`)
    } else {
      verify(`${file} table total`, number(stats[1]), total, stats[1], `total is ${total}`)
      verify(`${file} table core`, number(stats[2]), actual.core, `core ${stats[2]}`, `is ${actual.core}`)
      verify(`${file} table registry`, number(stats[3]), actual.registry, `registry ${stats[3]}`, `is ${actual.registry}`)
      verify(`${file} table render`, number(stats[4]), actual.render, `render ${stats[4]}`, `is ${actual.render}`)
    }

    const lines = client.exec(text)
    if (lines === null) {
      fail(`${file} client.js lines: table row not found`)
    } else {
      verify(`${file} client.js lines`, number(lines[1]), clientLines, lines[1], `is ${clientLines}`)
    }
  }
}

if (failures > 0) {
  console.error(`docs numbers: failed (${failures} problem${failures === 1 ? '' : 's'})`)
  process.exitCode = 1
} else {
  console.log(`docs numbers: ok (${checks} checks)`)
}
