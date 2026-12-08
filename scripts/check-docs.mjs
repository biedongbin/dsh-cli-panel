#!/usr/bin/env node
/**
 * Keep the numbers quoted in the READMEs honest.
 *
 * Runs the three assertion suites, reads their counts, and compares them with
 * the tests badge, the project-stats table, the assertion total quoted in prose
 * and the `client.js` line count in README.md and README.zh-CN.md. It also
 * compares the release badge, the release sentence, the `Release` table row and
 * the build-version sentence under Verify with the version in package.json.
 * Every mismatch is printed as one line and the process exits 1, so drift turns
 * the CI check red instead of shipping.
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

function verifyVersion(label, documented, actual) {
  checks += 1
  if (documented !== actual) fail(`${label}: docs say v${documented}, package.json says ${actual}`)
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

let version = null
try {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  if (typeof pkg.version !== 'string' || pkg.version === '') {
    fail('package.json: no version string found')
  } else {
    version = pkg.version
  }
} catch (error) {
  fail(`package.json: could not read the version (${error.message})`)
}

// A semantic version as written on the release badge and in prose. The
// optional pre-release suffix keeps `1.0.2-rc.1` from being read as `1.0.2`.
const VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`

const READMES = [
  {
    file: 'README.md',
    badgeAlt: /alt="([\d,]+) test assertions"/,
    table: /\|\s*Test assertions\s*\|\s*\*\*([\d,]+)\*\*\s*—\s*core\s+([\d,]+),\s*registry\s+([\d,]+),\s*render\s+([\d,]+)\s*\|/,
    client: /\|\s*`client.js`\s*\|\s*([\d,]+)\s*lines\s*\|/,
    // The lookahead stops the optional suffix at shields' `-blue?style=...`
    // colour, which would otherwise be swallowed as a pre-release tag.
    releaseBadge: new RegExp(String.raw`badge/release-v(${VERSION})(?=-[0-9a-z]+\?)`),
    releaseSentence: new RegExp('this release stamps `v(' + VERSION + ')`'),
    releaseRow: new RegExp('\\|\\s*Release\\s*\\|\\s*(' + VERSION + ')\\b'),
    // The build-version sentence under **Verify**. `[^\n]` keeps the match on
    // its own line and the gap tolerates a reworded dash or lead-in phrase.
    verifyLine: new RegExp('build version[^\\n]{0,32}`v(' + VERSION + ')`'),
    proseTotal: /for ([\d,]+) assertions/,
    countsNote: /^Counts .*`npm run check`.*$/m,
  },
  {
    file: 'README.zh-CN.md',
    badgeAlt: /alt="([\d,]+) 条测试断言"/,
    table: /\|\s*测试断言\s*\|\s*\*\*([\d,]+)\*\*\s*——\s*core\s+([\d,]+)、\s*registry\s+([\d,]+)、\s*render\s+([\d,]+)\s*\|/,
    client: /\|\s*`client.js`\s*\|\s*([\d,]+)\s*行\s*\|/,
    releaseBadge: new RegExp(String.raw`badge/release-v(${VERSION})(?=-[0-9a-z]+\?)`),
    releaseSentence: new RegExp('本次发布打的是 `v(' + VERSION + ')`'),
    releaseRow: new RegExp('\\|\\s*版本\\s*\\|\\s*(' + VERSION + ')\\b'),
    verifyLine: new RegExp('构建版本[^\\n]{0,32}`v(' + VERSION + ')`'),
    proseTotal: /跑 ([\d,]+) 条断言/,
    countsNote: /^.*读数.*`npm run check`.*$/m,
  },
]

for (const { file, badgeAlt, table, client, releaseBadge, releaseSentence, releaseRow, verifyLine, proseTotal, countsNote } of READMES) {
  const text = readFileSync(join(ROOT, file), 'utf8')

  if (version !== null) {
    const releaseBadgeMatch = releaseBadge.exec(text)
    if (releaseBadgeMatch === null) {
      fail(`${file} release badge: pattern not found`)
    } else {
      verifyVersion(`${file} release badge`, releaseBadgeMatch[1], version)
    }

    const releaseSentenceMatch = releaseSentence.exec(text)
    if (releaseSentenceMatch === null) {
      fail(`${file} release sentence: pattern not found`)
    } else {
      verifyVersion(`${file} release sentence`, releaseSentenceMatch[1], version)
    }

    const releaseRowMatch = releaseRow.exec(text)
    if (releaseRowMatch === null) {
      fail(`${file} table Release row: pattern not found`)
    } else {
      verifyVersion(`${file} table Release row`, releaseRowMatch[1], version)
    }

    const verifyLineMatch = verifyLine.exec(text)
    if (verifyLineMatch === null) {
      fail(`${file} Verify line: pattern not found`)
    } else {
      verifyVersion(`${file} Verify line`, verifyLineMatch[1], version)
    }
  }

  if (total !== null) {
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

    const prose = proseTotal.exec(text)
    if (prose === null) {
      fail(`${file} prose assertions: pattern not found`)
    } else {
      verify(`${file} prose assertions`, number(prose[1]), total, prose[1], `total is ${total}`)
    }
  }

  if (clientLines !== null) {
    const lines = client.exec(text)
    if (lines === null) {
      fail(`${file} client.js lines: table row not found`)
    } else {
      verify(`${file} client.js lines`, number(lines[1]), clientLines, lines[1], `is ${clientLines}`)
    }
  }

  const note = countsNote.exec(text)
  if (note === null) {
    fail(`${file} counts note: sentence not found`)
  } else {
    checks += 1
    if (/\d+\.\d+/.test(note[0])) {
      fail(`${file} counts note: the sentence must not carry a version anchor`)
    }
  }
}

if (failures > 0) {
  console.error(`docs numbers: failed (${failures} problem${failures === 1 ? '' : 's'})`)
  process.exitCode = 1
} else {
  console.log(`docs numbers: ok (${checks} checks)`)
}
