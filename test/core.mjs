/**
 * Tests the real pure core by importing `client.js` as an ES module, with no
 * `window`, no fake hook runtime and no React. Everything asserted here is the
 * same code the panel runs; `test/render.mjs` covers the view layer on top.
 */
import fs from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

await import('../client.js')
const CORE = globalThis.__DSH_CLI_CORE__
const REGISTRY = globalThis.__DSH_CLI_REGISTRY__
const SRC = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')

if (!CORE) throw new Error('client.js did not expose __DSH_CLI_CORE__ when imported by Node')

let passed = 0
function check(name, condition) {
  if (!condition) throw new Error(`core assertion failed: ${name}`)
  passed += 1
}
function equal(name, actual, expected) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`core assertion failed: ${name}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`)
  }
  passed += 1
}

// ------------------------------------------------------------------ helpers
const h = (type, props, ...children) => ({ type, props: props || {}, children })
const flatten = value => (Array.isArray(value) ? value.flatMap(flatten) : [value])
const kids = node => flatten(node && node.children ? node.children : []).filter(child => child !== null && child !== undefined && child !== false)
const textOf = node => {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  return kids(node).map(textOf).join('')
}
const findAll = (node, predicate, out = []) => {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach(item => findAll(item, predicate, out)); return out }
  if (predicate(node)) out.push(node)
  kids(node).forEach(child => findAll(child, predicate, out))
  return out
}
const find = (node, predicate) => findAll(node, predicate)[0]
const hasClass = (node, name) => String(node && node.props && node.props.className || '').split(/\s+/).includes(name)
const withClass = (root, name) => find(root, node => hasClass(node, name))
const click = node => {
  let defaultPrevented = false
  const event = { preventDefault() { defaultPrevented = true } }
  node.props.onClick(event)
  return { defaultPrevented }
}
const translate = (key, params) => {
  const text = {
    'row.elapsed': 'elapsed',
    'row.toolTook': 'took',
    'row.failHint': 'failed',
    'row.more': 'more',
    'row.thinking': 'thinking',
    'row.turnEnded': 'turn {turn} ended: {reason}',
  }[key] ?? key
  if (params === undefined || typeof params !== 'object') return text
  return text.replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name])))
}

// ------------------------------------------------------------ export surface
equal('core export surface', Object.keys(CORE).sort(), [
  'asText', 'describeEnd', 'clip', 'previewArguments', 'editSummaryOf', 'rowsOfEntry',
  'buildRows', 'focusRows', 'ansiSegments', 'stripAnsi', 'groupRows', 'shortNumber',
  'inlineNodes', 'linkify', 'markdownBlocks', 'countLines',
  'scrollSnapshot', 'resolveInitialScroll',
].sort())
check('countLines is exposed as a normal 18th function', typeof CORE.countLines === 'function' && Object.keys(CORE).length === 18)
check('client.js has a guarded loader', SRC.includes("if (typeof window !== 'undefined' && window.__ModuleLoader__) window.__ModuleLoader__.load({"))
check('client.js publishes the core on globalThis', SRC.includes('globalThis.__DSH_CLI_CORE__ = CORE'))
check('client.js has a CommonJS export', SRC.includes('module.exports = CORE'))

// ------------------------------------------------------------ scroll memory
equal('scrollSnapshot records a pinned bottom', CORE.scrollSnapshot(600, 1000, 400), {
  top: 600, height: 1000, client: 400, ratio: 1, pinned: true,
})
equal('scrollSnapshot records a middle ratio', CORE.scrollSnapshot(300, 1000, 400), {
  top: 300, height: 1000, client: 400, ratio: 0.5, pinned: false,
})
equal('scrollSnapshot clamps an out-of-range top', CORE.scrollSnapshot(9999, 1000, 400), {
  top: 600, height: 1000, client: 400, ratio: 1, pinned: true,
})
equal('scrollSnapshot treats a non-scrolling transcript as pinned', CORE.scrollSnapshot(0, 300, 400), {
  top: 0, height: 300, client: 400, ratio: 0, pinned: true,
})
equal('resolveInitialScroll defaults a fresh view to the bottom',
  CORE.resolveInitialScroll({ saved: false, pinned: false, ratio: 0, scrollHeight: 1000, clientHeight: 400 }), 600)
equal('resolveInitialScroll keeps a saved bottom pinned',
  CORE.resolveInitialScroll({ saved: true, pinned: true, ratio: 0, scrollHeight: 1000, clientHeight: 400 }), 600)
equal('resolveInitialScroll restores a half-way save',
  CORE.resolveInitialScroll({ saved: true, pinned: false, ratio: 0.5, scrollHeight: 1000, clientHeight: 400 }), 300)
equal('resolveInitialScroll clamps a ratio when the transcript shrank',
  CORE.resolveInitialScroll({ saved: true, pinned: false, ratio: 0.5, scrollHeight: 500, clientHeight: 400 }), 50)
equal('resolveInitialScroll clamps an out-of-range ratio',
  CORE.resolveInitialScroll({ saved: true, pinned: false, ratio: 2, scrollHeight: 1000, clientHeight: 400 }), 600)
equal('resolveInitialScroll treats a corrupt save as the bottom',
  CORE.resolveInitialScroll({ saved: true, pinned: false, ratio: 'nope', scrollHeight: 1000, clientHeight: 400 }), 600)
check('client.js keys the view scroll store per session and pane', SRC.includes('`dsh-cli.scroll.${sessionId}#${paneKey}`'))
check('client.js restores the view scroll through the pure resolver', SRC.includes('CORE.resolveInitialScroll({'))

// ----------------------------------------------------------------- text core
equal('asText string', CORE.asText('hello'), 'hello')
equal('asText joins an array of blocks', CORE.asText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'a\nb')
equal('asText walks nested content', CORE.asText({ content: { content: 'deep' } }), 'deep')
equal('asText ignores null', CORE.asText(null), '')

equal('describeEnd drops ok', CORE.describeEnd('ok'), '')
equal('describeEnd keeps a failure string', CORE.describeEnd('boom'), 'boom')
equal('describeEnd reads a code object', CORE.describeEnd({ code: 'timeout' }), 'timeout')
equal('describeEnd accepts a successful object', CORE.describeEnd({ kind: 'completed' }), '')

equal('clip adds an ellipsis', CORE.clip('abcdef', 3), 'abc…')
equal('clip leaves short text alone', CORE.clip('abc', 3), 'abc')
equal('clip rejects non-strings', CORE.clip(undefined, 3), '')

equal('previewArguments renders key=value', CORE.previewArguments('{"path":"/tmp/a","n":2}'), 'path=/tmp/a n=2')
equal('previewArguments falls back to raw text', CORE.previewArguments('not json'), 'not json')
check('previewArguments clips at 400 characters', CORE.previewArguments('x'.repeat(500)).length === 401)

const edit = CORE.editSummaryOf({ name: 'edit', arguments: JSON.stringify({ file_path: '/tmp/a.ts', old_string: 'old one\nold two', new_string: 'new one' }) })
equal('editSummaryOf file', edit.file, '/tmp/a.ts')
equal('editSummaryOf added lines', edit.added, 1)
equal('editSummaryOf removed lines', edit.removed, 2)
equal('editSummaryOf diff', edit.diff, ['- old one', '- old two', '+ new one'])
const editTrailing = CORE.editSummaryOf({ name: 'write', arguments: JSON.stringify({ file_path: '/tmp/b.ts', old_string: 'old\n', new_string: '+a\n+b\n' }) })
equal('editSummaryOf ignores a trailing newline in added lines', editTrailing.added, 2)
equal('editSummaryOf ignores a trailing newline in removed lines', editTrailing.removed, 1)
const editBlank = CORE.editSummaryOf({ name: 'write', arguments: JSON.stringify({ file_path: '/tmp/c.ts', old_string: '', new_string: 'a\n\nb' }) })
equal('editSummaryOf keeps a blank line inside the edit', editBlank.added, 3)
equal('editSummaryOf ignores read tools', CORE.editSummaryOf({ name: 'read_file', arguments: '{}' }), null)
equal('editSummaryOf ignores broken arguments', CORE.editSummaryOf({ name: 'edit', arguments: '{' }), null)

equal('shortNumber leaves small numbers', CORE.shortNumber(999), '999')
equal('shortNumber thousands', CORE.shortNumber(1500), '1.5k')
equal('shortNumber millions', CORE.shortNumber(2000000), '2.0M')
equal('shortNumber rejects NaN', CORE.shortNumber('nope'), '')

equal('countLines counts an empty file as zero lines', CORE.countLines(''), 0)
equal('countLines counts one unterminated line', CORE.countLines('a'), 1)
equal('countLines ignores the trailing newline', CORE.countLines('a\n'), 1)
equal('countLines counts two lines', CORE.countLines('a\nb'), 2)
equal('countLines ignores the trailing newline after two lines', CORE.countLines('a\nb\n'), 2)
equal('countLines keeps a blank line before the terminator', CORE.countLines('a\n\n'), 2)
equal('countLines counts a lone newline as one blank line', CORE.countLines('\n'), 1)
equal('countLines drops the carriage return of a trailing CRLF', CORE.countLines('a\r\nb\r\n'), 2)

const focusInput = [
  { tone: 'user', text: 'q1' },
  { tone: 'assistant', text: 'a1' },
  { tone: 'tool', text: 'tool' },
  { tone: 'user', text: 'q2' },
  { tone: 'assistant', text: 'a2' },
  { tone: 'assistant', text: 'a3' },
]
equal('focusRows keeps the last prompt and its final answer', CORE.focusRows(focusInput).map(row => row.text), ['q2', 'a3'])

// --------------------------------------------------------------- buildRows
const turnEntries = [
  { type: 'event', event: { type: 'user/message', seq: 1, time: 100, data: { source: 'goal.inject', content: [{ type: 'text', text: 'SYSTEM INJECTION' }] } } },
  { type: 'event', event: { type: 'turn/start', time: 900, data: { turn: 3 } } },
  { type: 'event', event: { type: 'user/message', seq: 2, time: 950, data: { content: [{ type: 'text', text: 'hello' }] } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'answer' } } },
  { type: 'event', event: { type: 'assistant/message', seq: 3, time: 1000, data: { message: { content: [{ type: 'text', text: 'answer' }] } } } },
  { type: 'event', event: { type: 'tool/call', seq: 4, time: 1000, data: { name: 'bash', arguments: '{"command":"ls"}' } } },
  { type: 'event', event: { type: 'tool/result', seq: 5, time: 2500, data: { isError: true, message: { content: [{ type: 'text', text: 'boom output' }] } } } },
  { type: 'event', event: { type: 'turn/end', time: 3000, data: { turn: 3, reason: 'boom' } } },
]
const turnRows = CORE.buildRows(turnEntries, 600, translate)
const userRow = find(turnRows, row => row.tone === 'user')
equal('buildRows renders the human prompt', userRow && userRow.text, '❯ hello')
equal('buildRows stamps the turn number', userRow && userRow.turn, 3)
equal('buildRows keeps the prompt timestamp', userRow && userRow.at, 950)
check('buildRows drops system injections', !turnRows.some(row => String(row.text).includes('SYSTEM INJECTION')))
const answers = turnRows.filter(row => row.text === 'answer')
equal('buildRows dedupes a transient frame against its settled message', answers.length, 1)
equal('buildRows keeps the durable assistant text', answers[0] && answers[0].tone, 'assistant')
const toolRow = find(turnRows, row => row.tone === 'tool')
equal('buildRows merges the tool dot', toolRow && toolRow.dot, 'fail')
equal('buildRows names the tool', toolRow && toolRow.toolName, 'bash')
const failedRow = find(turnRows, row => row.tone === 'error')
check('a failed tool result becomes an error row (red class)', failedRow !== undefined)
equal('buildRows appends the tool duration', failedRow && failedRow.text, 'boom output\n  took 1.5s')
equal('buildRows exposes the numeric duration', failedRow && failedRow.seconds, 1.5)
equal('buildRows stamps tool output with the turn', failedRow && failedRow.turn, 3)
check('buildRows adds the failure hint', turnRows.some(row => row.text === '· failed'))
check('buildRows pairs turn/start with turn/end and reports elapsed', turnRows.some(row => row.text === '· elapsed 2.1s'))
const orphanEnd = CORE.rowsOfEntry({ type: 'event', event: { type: 'turn/end', data: { turn: 9, reason: 'crash' } } }, translate)
equal('a non-OK turn end carries its reason', orphanEnd[0] && orphanEnd[0].text, '· turn 9 ended: crash')
const transientRows = CORE.buildRows([
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'unsettled' } } },
  { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'different' }] } } } },
], 600, translate)
equal('buildRows keeps an unsettled transient frame', transientRows.map(row => row.text), ['unsettled', 'different'])

const manyEntries = Array.from({ length: 700 }, (_, index) => ({
  type: 'event',
  event: { type: 'user/message', seq: index, data: { content: [{ type: 'text', text: `p${index}` }] } },
}))
const tailRows = CORE.buildRows(manyEntries, 600, translate)
equal('buildRows caps the transcript at 600 rows', tailRows.length, 600)
equal('buildRows keeps the tail, not the head', tailRows[0].text, '❯ p100')
equal('buildRows last row is the newest', tailRows[tailRows.length - 1].text, '❯ p699')

// --------------------------------------------------------------- markdown
const linkCalls = []
const links = {
  url: value => linkCalls.push(['url', value]),
  file: value => linkCalls.push(['file', value]),
  html: value => linkCalls.push(['html', value]),
}
const copyCalls = []
const markdownSource = [
  '# Title',
  '',
  'Para with **bold**, `code`, [site](https://example.com) and [local](/Users/me/a).',
  '',
  '- one',
  '- two',
  '',
  '1. first',
  '2. second',
  '',
  '> quoted line',
  '',
  '```js',
  'const a = 1',
  '```',
  '',
  '| h1 | h2 |',
  '| --- | --- |',
  '| c1 | c2 |',
].join('\n')
const blocks = CORE.markdownBlocks(h, markdownSource, 'md', {
  native: true,
  copyLabel: 'copy',
  links,
  copy: source => copyCalls.push(source),
})
const heading = withClass(blocks, 'dsh-cli-h')
check('markdown renders a heading', heading !== undefined)
check('markdown tags the heading level', hasClass(heading, 'dsh-cli-h1'))
equal('markdown heading text', textOf(heading), 'Title')
const paragraph = withClass(blocks, 'dsh-cli-p')
equal('markdown renders a paragraph', textOf(paragraph).startsWith('Para with '), true)
check('markdown renders bold inline text', find(paragraph, node => node.type === 'strong') !== undefined)
check('markdown renders inline code', find(paragraph, node => node.type === 'code') !== undefined)
const unordered = find(blocks, node => node.type === 'ul')
equal('markdown unordered list', kids(unordered).map(textOf), ['one', 'two'])
const ordered = find(blocks, node => node.type === 'ol')
equal('markdown ordered list', kids(ordered).map(textOf), ['first', 'second'])
const quote = withClass(blocks, 'dsh-cli-quote')
equal('markdown blockquote', textOf(quote), 'quoted line')
const nativeCode = withClass(blocks, 'dsh-cli-native-code')
check('markdown renders a framed code block', nativeCode !== undefined)
const language = withClass(nativeCode, 'dsh-cli-native-code-lang')
equal('markdown keeps the fence language', textOf(language), 'js')
const copyButton = withClass(nativeCode, 'dsh-cli-native-code-copy')
equal('markdown code copy label', textOf(copyButton), 'copy')
click(copyButton)
equal('markdown code copy receives the source', copyCalls, ['const a = 1'])
const table = withClass(blocks, 'dsh-cli-table')
check('markdown renders a table', table !== undefined)
equal('markdown table headers', findAll(table, node => node.type === 'th').map(textOf), ['h1', 'h2'])
equal('markdown table cells', findAll(table, node => node.type === 'td').map(textOf), ['c1', 'c2'])
check('markdown table keeps the zebra-stripe rule', SRC.includes('.dsh-cli-native .dsh-cli-table tbody tr:nth-child(even)'))
const anchors = findAll(paragraph, node => node.type === 'a')
equal('markdown inline links found', anchors.length, 2)
const site = anchors.find(node => textOf(node) === 'site')
const local = anchors.find(node => textOf(node) === 'local')
click(site)
click(local)
equal('markdown routes http links to the browser handler', linkCalls, [['url', 'https://example.com'], ['file', '/Users/me/a']])
const htmlBlocks = CORE.markdownBlocks(h, '```html\n<h1>hi</h1>\n```', 'html', { links })
const frame = find(htmlBlocks, node => node.type === 'iframe')
equal('markdown renders an html fence as a sandboxed frame', frame && frame.props.srcDoc, '<h1>hi</h1>')
equal('markdown frames keep sandbox=allow-scripts', frame && frame.props.sandbox, 'allow-scripts')
const htmlOpen = find(htmlBlocks, node => node.type === 'button')
click(htmlOpen)
equal('markdown html open hands the source to the host', linkCalls.at(-1), ['html', '<h1>hi</h1>'])
const terminalCode = CORE.markdownBlocks(h, '```\nplain\n```', 'pre', {})
const preWrap = withClass(terminalCode, 'dsh-cli-pre-wrap')
check('markdown keeps the terminal copy affordance', preWrap !== undefined)
equal('markdown terminal code text', textOf(find(preWrap, node => node.type === 'pre')), 'plain')

// --------------------------------------------------------------- grouping
const grouped = CORE.groupRows([
  { tone: 'user', text: 'u1' },
  { tone: 'user', text: 'u2' },
  { tone: 'tool', text: 't1' },
  { tone: 'output', text: 'o1' },
  { tone: 'assistant', text: 'a1' },
  { tone: 'assistant', text: 'a2' },
])
equal('groupRows keeps consecutive prompts together', grouped[0].rows.map(row => row.text), ['u1', 'u2'])
equal('groupRows makes each process row its own meta group', [grouped[1].tone, grouped[2].tone], ['meta', 'meta'])
equal('groupRows keeps consecutive answers together', grouped[3].rows.map(row => row.text), ['a1', 'a2'])
equal('groupRows closes a process group at the next prompt', CORE.groupRows([
  { tone: 'user', text: 'u' }, { tone: 'tool', text: 't' }, { tone: 'user', text: 'u2' },
]).map(group => group.tone), ['user', 'meta', 'user'])

// ------------------------------------------------------------------- ansi
equal('ansiSegments leaves plain text alone', CORE.ansiSegments('plain'), [{ text: 'plain' }])
equal('ansiSegments splits SGR colours', CORE.ansiSegments('a\u001b[31mb\u001b[39mc'), [
  { text: 'a' }, { text: 'b', className: 'ansi-red' }, { text: 'c' },
])
equal('ansiSegments maps bright codes', CORE.ansiSegments('\u001b[92mok\u001b[0m'), [
  { text: 'ok', className: 'ansi-green' },
])
check('ansiSegments maps dim', CORE.ansiSegments('\u001b[90mgrey')[0].className === 'ansi-dim')
equal('stripAnsi restores the source text', CORE.stripAnsi('a\u001b[31mb\u001b[0mc'), 'abc')

// ----------------------------------------------------------- link routing
const routeCalls = []
const routes = {
  url: value => routeCalls.push(['url', value]),
  file: value => routeCalls.push(['file', value]),
  html: value => routeCalls.push(['html', value]),
}
const inline = CORE.inlineNodes(h, 'see https://example.com/x and /Users/me/a and ~/notes.md', routes)
const inlineAnchors = findAll(inline, node => node.type === 'a')
equal('inlineNodes finds a URL and two absolute paths', inlineAnchors.length, 3)
inlineAnchors.forEach(click)
equal('inlineNodes routes URLs and paths separately', routeCalls, [
  ['url', 'https://example.com/x'], ['file', '/Users/me/a'], ['file', '~/notes.md'],
])
routeCalls.length = 0
const linked = CORE.linkify(h, 'go https://example.com/y and /tmp/a', routes)
const linkedAnchors = findAll(linked, node => node.type === 'a')
equal('linkify finds the URL and the path', linkedAnchors.length, 2)
linkedAnchors.forEach(click)
equal('linkify routes through the same handlers', routeCalls, [['url', 'https://example.com/y'], ['file', '/tmp/a']])
equal('linkify leaves a non-link string as one child', CORE.linkify(h, 'plain', routes), ['plain'])
check('the file sink builds the dsh-resource absolute address', SRC.includes('`dsh-resource://file/absolute${clean}`'))

// ---------------------------------------------------- paste stash ownership
// Every panel owns one stash. Pruning pane B's draft must not remove pane A's
// payload: the module-level array this replaces made cross-pane typing lose it.
const stashA = REGISTRY.createPasteStash()
const stashB = REGISTRY.createPasteStash()
equal('a fresh paste stash is empty', stashA.size(), 0)
stashA.remember(7, 'long paste A')
check('a stash remembers its paste by id', stashA.has(7) && stashA.has('7') && stashA.text('7') === 'long paste A')
check('another stash does not see it', stashB.size() === 0 && !stashB.has(7))
equal('pruning another draft must not touch an unowned stash', stashB.prune('typing in pane B'), 0)
check('the owning stash keeps its paste', stashA.size() === 1)
equal('pruning the owning draft keeps a referenced paste', stashA.prune('x [pasted #7 +900 lines] y'), 1)
equal('pruning the owning draft drops an unreferenced paste', stashA.prune('nothing here'), 0)
check('createPasteStash is exported for the panel', typeof REGISTRY.createPasteStash === 'function')

console.log(`core assertions: ${passed} passed`)
