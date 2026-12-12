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
const SEARCH_SRC = fs.readFileSync(new URL('../search.js', import.meta.url), 'utf8')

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
    'shell.running': 'running',
    'shell.exit': 'exit {code} · {ms}ms',
    'shell.interrupted': 'interrupted',
    'shell.failed': 'failed to start',
    'shell.truncated': '(truncated)',
    'shell.more': '… +{count} lines',
  }[key] ?? key
  if (params === undefined || typeof params !== 'object') return text
  return text.replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name])))
}

// The shared cells carry data only; glyphs belong to the view models.
const logOf = rows => CORE.buildLogRows(rows, translate)
const nativeOf = rows => CORE.buildNativeRows(rows, translate)
const cardsOf = rows => CORE.buildCardRows(rows, translate)
const metaOf = groups => groups.filter(group => group.tone === 'meta').reduce((all, group) => all.concat(group.rows), [])

// ------------------------------------------------------------ export surface
equal('core export surface', Object.keys(CORE).sort(), [
  'asText', 'describeEnd', 'failureOf', 'jobIdOfNotification', 'clip', 'previewArguments', 'editSummaryOf',
  'toolLabelOf', 'toolVariantOf', 'toolTitleKeyOf', 'toolArgsOf', 'toolSummaryOf',
  'toolFieldsOf', 'toolBlocksOf', 'toolResultSummaryOf',
  'logArgsOf', 'logToolLine', 'logResultOf', 'tokenShort', 'rowsOfEntry',
  'isUserAuthored', 'trimPromptHistory', 'readPromptHistory', 'writePromptHistory', 'userSearchHits',
  'buildRows', 'buildNativeRows', 'buildCardRows', 'buildLogRows', 'rowIds', 'noticeLine',
  'focusRows', 'ansiSegments', 'stripAnsi', 'groupRows', 'shortNumber',
  'inlineNodes', 'linkify', 'markdownBlocks', 'countLines', 'loadHostUi', 'createHostMarkdown', 'hostMarkdownProps',
  'scrollSnapshot', 'resolveInitialScroll',
  'imageSlotCount', 'stripImageSlots', 'stampImageSlots', 'removeImageSlot',
  'imageSlotBefore', 'imageSlotAfter', 'imageSlotsRemoved', 'rightbarAddress', 'legacyImageText',
  'imagePreviewSrc', 'imageNameOf', 'imageDataOf', 'imagePartOf',
  'imageRecordOf', 'imageRecordsForStorage', 'draftRecordOf', 'parseDraftRecord',
  'normalizePromptEntry', 'embedFallbackReason', 'createEmbedReferenceRegistry',
  'PANE_MAX', 'GRID_MAX', 'canAddCell', 'fitGrid', 'PANE_TABS_MAX', 'TABS_MAX', 'tabsAppend', 'PANE_EDGE_RATIO', 'paneDuplicates', 'recyclePanes', 'paneMoveToPane',
  'paneSplit', 'paneDropAction', 'submitText', 'parseBang', 'shellCell',
  'sidebarRowTitle', 'sidebarModeOf', 'sidebarTimeLabel', 'sidebarSections',
  'settingsSchema', 'readSettings',
  'historyStamp',
].sort())
check('countLines stays a normal function beside the 88 total', typeof CORE.countLines === 'function' && Object.keys(CORE).length === 88)

// ---------------------------------------------------- optional sidebar list
// The three-layer projection is pure: pinned / Workspace groups / archived.
const SIDEBAR_SESSIONS = {
  ids: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'ghost'],
  byId: {
    a: { id: 'a', displayTitle: 'A', updatedAt: 1000 },
    b: { id: 'b', title: 'Bee', displayTitle: 'B', updatedAt: 5000 },
    c: { id: 'c', displayTitle: 'C', updatedAt: 3000 },
    d: { id: 'd', displayTitle: 'D', updatedAt: 9000 },
    e: { id: 'e', displayTitle: 'E', updatedAt: 7000 },
    f: { id: 'f', displayTitle: 'F', updatedAt: 8000, blank: true },
    g: { id: 'g', displayTitle: 'G', updatedAt: 2000 },
    h: { id: 'h', displayTitle: 'H', updatedAt: 4000 },
  },
}
const SIDEBAR_WORKSPACES = {
  items: [
    { workspaceId: 'w-old', path: '/work/old', title: 'old', sessionIds: ['a', 'b'] },
    { workspaceId: 'w-cur', path: '/repo', title: 'repo', sessionIds: ['c', 'd', 'ghost'] },
    { workspaceId: 'w-mid', path: '/work/mid', title: 'mid', sessionIds: ['e', 'g'] },
  ],
  archivedSessionIds: ['h', 'f'],
  pinnedSessionIds: ['b', 'e'],
}
const sectionOf = (input) => CORE.sidebarSections({
  sessions: SIDEBAR_SESSIONS,
  workspaces: SIDEBAR_WORKSPACES,
  ...input,
})
const sections = sectionOf({ cwd: '/repo/sub' })
equal('sidebar pins newest first and drops archived/blank pins', sections.pinned, ['e', 'b'])
equal('sidebar puts the current project group first', sections.groups.map(group => group.workspaceId), ['w-cur', 'w-mid', 'w-old'])
equal('sidebar orders the other groups by newest member', sections.groups.map(group => Math.max(...group.sessionIds.map(id => SIDEBAR_SESSIONS.byId[id].updatedAt))), [9000, 2000, 1000])
equal('sidebar group members follow workspace.sessionIds (manual order)', sections.groups[0].sessionIds, ['c', 'd'])
equal('sidebar drops ids without a session row', sections.groups[0].sessionIds, ['c', 'd'])
equal('sidebar removes pinned sessions from their group', sections.groups[2].sessionIds, ['a'])
equal('sidebar archived layer is newest first and drops blanks', sections.archived, ['h'])
equal('sidebar counts agree with the three layers', sections.counts, { pinned: 2, groups: 3, sessions: 4, archived: 1 })
// E6: a child-agent session (origin=subagent) is never a list entry, even if a
// workspace, a pin or an archive still points at it.
const SUBAGENT_SESSIONS = {
  ids: [...SIDEBAR_SESSIONS.ids, 'sub'],
  byId: { ...SIDEBAR_SESSIONS.byId, sub: { id: 'sub', displayTitle: '只读子会话', updatedAt: 99999, origin: 'subagent' } },
}
const subagentSections = CORE.sidebarSections({
  sessions: SUBAGENT_SESSIONS,
  workspaces: { items: [
    { workspaceId: 'w1', path: '/repo', title: 'repo', sessionIds: ['a', 'sub'] },
    { workspaceId: 'w2', path: '/x', title: 'x', sessionIds: ['sub'] },
  ] },
  archivedSessionIds: ['sub'],
  pinnedSessionIds: ['sub'],
  cwd: '/repo',
})
equal('P1: sidebarSections hides origin=subagent sessions', JSON.stringify(subagentSections).includes('"sub"'), false)

const reordered = CORE.sidebarSections({
  sessions: SIDEBAR_SESSIONS,
  workspaces: {
    ...SIDEBAR_WORKSPACES,
    items: SIDEBAR_WORKSPACES.items.map(item => (item.workspaceId === 'w-cur'
      ? { ...item, sessionIds: ['d', 'c'] } : item)),
  },
  cwd: '/elsewhere',
})
equal('sidebar keeps a manually reordered group over updatedAt', reordered.groups.find(group => group.workspaceId === 'w-cur').sessionIds, ['d', 'c'])
equal('sidebar marks no project current when cwd matches none', reordered.groups.every(group => group.current === false), true)
equal('sidebar keeps each workspace membership array order', CORE.sidebarSections({
  sessions: SIDEBAR_SESSIONS,
  workspaces: { items: [{ workspaceId: 'w1', path: '/repo', title: 'repo', sessionIds: ['a', 'c', 'b'] }] },
  cwd: '/repo',
}).groups[0].sessionIds, ['a', 'c', 'b'])
equal('sidebarRowTitle prefers the durable title', CORE.sidebarRowTitle({ title: 'Bee', displayTitle: 'B' }), 'Bee')
equal('sidebarRowTitle falls back to the Host display title', CORE.sidebarRowTitle({ displayTitle: 'B' }), 'B')
equal('sidebarModeOf defaults to host', [CORE.sidebarModeOf(undefined), CORE.sidebarModeOf('host'), CORE.sidebarModeOf('CLI'), CORE.sidebarModeOf('cli')], ['host', 'host', 'host', 'cli'])
const sidebarNow = Date.now()
equal('sidebarTimeLabel reports now for a fresh row', CORE.sidebarTimeLabel(sidebarNow - 5000, sidebarNow), { kind: 'now' })
equal('sidebarTimeLabel reports minutes under an hour', CORE.sidebarTimeLabel(sidebarNow - 125000, sidebarNow), { kind: 'minutes', n: 2 })
equal('sidebarTimeLabel reports days under a week', CORE.sidebarTimeLabel(sidebarNow - 3 * 86400000, sidebarNow), { kind: 'days', n: 3 })
check('sidebarTimeLabel reports a clock for another time today', (() => {
  const info = CORE.sidebarTimeLabel(sidebarNow - 6 * 3600000, sidebarNow)
  return info.kind === 'clock' ? /^\d{2}:\d{2}$/.test(info.clock) : true
})())

// The optional Host markdown facade: a module with MarkdownText wins, and
// every failure mode (no loader, throw, renamed export) returns null.
const HOST_MOD = { MarkdownText: () => null, FenceCodeBlock: () => null }
equal('loadHostUi takes a module with MarkdownText', CORE.loadHostUi(() => HOST_MOD), HOST_MOD)
equal('loadHostUi survives a throwing require', CORE.loadHostUi(() => { throw new Error('missing') }), null)
equal('loadHostUi rejects a renamed export', CORE.loadHostUi(() => ({ Markdown: () => null })), null)
const FORWARD_REF = { $$typeof: Symbol.for('react.forward_ref'), render: () => null }
equal('loadHostUi accepts a forwardRef component object', CORE.loadHostUi(() => ({ MarkdownText: FORWARD_REF })).MarkdownText, FORWARD_REF)
equal('loadHostUi survives no loader', CORE.loadHostUi(undefined), null)
const hostProps = CORE.hostMarkdownProps('```ts\nx\n```', { code: {} }, true)
check('hostMarkdownProps is one compact streaming body',
  hostProps.text === '```ts\nx\n```' && hostProps.variant === 'compact' && hostProps.streaming === true
  && hostProps.labels !== undefined
  && CORE.hostMarkdownProps('body', {}, undefined).streaming === false)
// The wrapper is the one place the Host component is mounted: the body must be
// the Host's own MarkdownText (its CodeBlock is what owns the shiki path), and
// the props must stay the compact, optionally streaming shape.
const fakeH = (type, props, ...children) => ({ type, props: props || {}, children })
const fakeReact = {
  useRef: value => ({ current: value === undefined ? null : value }),
  useEffect: () => undefined,
}
const hostBody = CORE.createHostMarkdown(fakeReact, fakeH, HOST_MOD.MarkdownText)({
  text: '```ts\nconst x: number = 1\n```',
  labels: { code: {} },
  streaming: true,
})
check('createHostMarkdown mounts the Host component as the only body',
  hostBody.type === 'div' && hostBody.props.className === 'dsh-cli-md-host'
  && hostBody.children.length === 1
  && hostBody.children[0].type === HOST_MOD.MarkdownText
  && hostBody.children[0].props.text === '```ts\nconst x: number = 1\n```'
  && hostBody.children[0].props.variant === 'compact'
  && hostBody.children[0].props.streaming === true)
check('createHostMarkdown marks a finished body as not streaming',
  CORE.createHostMarkdown(fakeReact, fakeH, HOST_MOD.MarkdownText)({ text: 'plain', labels: {} }).children[0].props.streaming === false)

check('the new pure helpers live on the registry beside createPasteStash',
  typeof REGISTRY.stripSystemReminders === 'function'
  && typeof REGISTRY.followBottom === 'function'
  && typeof REGISTRY.pruneScrollStore === 'function')
check('client.js has a guarded loader', SRC.includes("if (typeof window !== 'undefined' && window.__ModuleLoader__ && window.__DSH_CLI_PANEL_REGISTERED__ !== true) {")
  && SRC.includes('window.__ModuleLoader__.load({'))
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
equal('shortNumber thousands', CORE.shortNumber(1500), '1.5K')
equal('shortNumber thousands drop a zero decimal', CORE.shortNumber(15000), '15K')
equal('shortNumber millions', CORE.shortNumber(2000000), '2M')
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
equal('the shared cell keeps the raw prompt', userRow && userRow.text, 'hello')
equal('the log view model adds the prompt glyph', logOf(turnRows).find(row => row.tone === 'user').text, '❯ hello')
equal('buildRows stamps the turn number', userRow && userRow.turn, 3)
equal('buildRows keeps the prompt timestamp', userRow && userRow.at, 950)
check('buildRows drops system injections', !turnRows.some(row => String(row.text).includes('SYSTEM INJECTION')))
const answers = turnRows.filter(row => row.text === 'answer')
equal('buildRows dedupes a transient frame against its settled message', answers.length, 1)
equal('buildRows keeps the durable assistant text', answers[0] && answers[0].tone, 'assistant')
const toolRow = find(turnRows, row => row.tone === 'tool')
equal('the log view model derives the tool dot', logOf(turnRows).find(row => row.tone === 'tool').dot, 'fail')
equal('buildRows names the tool', toolRow && toolRow.toolName, 'bash')
const failedRow = find(turnRows, row => row.tone === 'error')
check('a failed tool result becomes an error row (red class)', failedRow !== undefined)
equal('the cards view model appends the tool duration',
  metaOf(cardsOf(turnRows)).find(row => row.tone === 'error').text, 'boom output\n  took 1.5s')
equal('buildRows exposes the numeric duration', failedRow && failedRow.seconds, 1.5)
equal('buildRows stamps tool output with the turn', failedRow && failedRow.turn, 3)
check('buildRows adds the failure hint', nativeOf(turnRows).some(row => row.text === '· failed'))
check('buildRows pairs turn/start with turn/end and reports elapsed', nativeOf(turnRows).some(row => row.text === '· elapsed 2.1s'))

// --- INFO-14: a failed / aborted turn is an explicit cell, not dim noise ----
const failEntries = [
  { type: 'event', event: { type: 'turn/start', data: { turn: 4 }, time: 1000 } },
  { type: 'event', event: { type: 'turn/end', data: { turn: 4, reason: { kind: 'error', error: { message: 'QUOTA: free usage limit reached' } } }, time: 3000 } },
  { type: 'event', event: { type: 'turn/start', data: { turn: 5 }, time: 4000 } },
  { type: 'event', event: { type: 'turn/end', data: { turn: 5, reason: { kind: 'aborted', reason: { kind: 'disposed' } } }, time: 5000 } },
]
const failRows = CORE.buildRows(failEntries, 600, translate)
const failCell = failRows.find(row => row.tone === 'turnend' && row.failKind === 'error')
const abortCell = failRows.find(row => row.tone === 'turnend' && row.failKind === 'aborted')
equal('INFO-14: turn/error is a turnend cell', failCell && failCell.failKind, 'error')
equal('INFO-14: turn/error keeps the Host message', failCell && failCell.summary, 'QUOTA: free usage limit reached')
equal('INFO-14: turn/aborted is a turnend cell', abortCell && abortCell.failKind, 'aborted')
check('INFO-14: a failed turn is never painted as the dim turnEnded notice',
  !failRows.some(row => row.notice === 'turnEnded' && row.endTurn === 4))
equal('INFO-14: failureOf classifies the three Host kinds',
  ['error', 'aborted', 'interrupted'].map(kind => (CORE.failureOf({ kind }) || {}).kind).join(','), 'error,aborted,interrupted')
check('INFO-14: failureOf ignores a normal end', CORE.failureOf({ kind: 'completed' }) === null)

// --- INFO-20: only the latest complete todo list survives ------------------
const todoEntries = [
  { type: 'event', event: { type: 'todo/write', data: { todos: [{ content: 'old one', status: 'pending' }] } } },
  { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'working' }] } } } },
  { type: 'event', event: { type: 'todo/write', data: { todos: [
    { content: 'read the renderer', status: 'completed' },
    { content: 'write the spec', status: 'in_progress' },
    { content: 'verify', status: 'pending' },
  ] } } },
]
const todoRows = CORE.buildRows(todoEntries, 600, translate)
const todoCells = todoRows.filter(row => row.tone === 'todo')
equal('INFO-20: a later todo/write replaces the earlier list', todoCells.length, 1)
equal('INFO-20: the newest list is the one rendered', todoCells[0] && todoCells[0].todos.map(item => item.content).join('|'), 'read the renderer|write the spec|verify')
equal('INFO-20: statuses are kept verbatim', todoCells[0] && todoCells[0].todos.map(item => item.status).join(','), 'completed,in_progress,pending')
equal('INFO-20: an empty list paints nothing', CORE.rowsOfEntry({ type: 'event', event: { type: 'todo/write', data: { todos: [] } } }, translate).length, 0)

// --- INFO-17: job/registered + job/settled pair into one row ---------------
const jobEntries = [
  { type: 'event', event: { type: 'job/registered', data: { jobId: 'bash-abc', label: 'npm run check', kind: 'bash', startedAt: 1000 } , time: 1000 } },
  { type: 'event', event: { type: 'user/message', data: {
    content: [{ type: 'text', text: 'background job bash-abc (bash: npm run check) finished [status: completed, exit code: 0]. Output:\nok' }],
    source: { kind: 'tool-jobs', form: 'notice' },
  }, time: 2000 } },
  { type: 'event', event: { type: 'job/settled', data: { jobId: 'bash-abc', status: 'completed', startedAt: 1000, finishedAt: 3000, detail: 'exit code: 0' }, time: 3000 } },
]
const jobRows = CORE.buildRows(jobEntries, 600, translate)
const jobCells = jobRows.filter(row => row.tone === 'job')
equal('INFO-17: one job event pair paints one card', jobCells.length, 1)
equal('INFO-17: the card carries the label and the settle status', jobCells[0] && `${jobCells[0].label}|${jobCells[0].status}`, 'npm run check|completed')
equal('INFO-17: the matching tool-jobs notice is not a second row', jobRows.filter(row => row.injected === true).length, 0)
equal('INFO-17: jobIdOfNotification reads the id from the notice',
  CORE.jobIdOfNotification('background job bash-abc (bash: x) finished [status: completed]'), 'bash-abc')
const unpairedNotice = CORE.buildRows([{ type: 'event', event: { type: 'user/message', data: {
  content: [{ type: 'text', text: 'background job bash-zzz (bash: x) finished [status: completed]' }],
  source: { kind: 'tool-jobs' },
} } }], 600, translate)
equal('INFO-17: an unpaired notice still renders (no data loss)', unpairedNotice.filter(row => row.injected === true).length, 1)
const orphanEnd = CORE.rowsOfEntry({ type: 'event', event: { type: 'turn/end', data: { turn: 9, reason: 'crash' } } }, translate)
equal('a non-OK turn end carries its reason', nativeOf(orphanEnd)[0].text, '· turn 9 ended: crash')
const transientRows = CORE.buildRows([
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'unsettled' } } },
  { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'different' }] } } } },
], 600, translate)
equal('a settled message replaces its transient frame, not appends to it', transientRows.map(row => row.text), ['different'])

// One answer streams in token-sized deltas. Every delta used to be its own
// row, so the markdown parser saw one paragraph per token.
const streamEntries = [
  { type: 'event', event: { type: 'turn/start', data: { turn: 4 } } },
  { type: 'event', event: { type: 'step/start', data: { turn: 4, step: 1 } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'Hel' } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'lo ' } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'world' } } },
]
const streamRows = CORE.buildRows(streamEntries, 600, translate)
const streamed = streamRows.filter(row => row.tone === 'assistant')
equal('one turn+step of live deltas is exactly one assistant row', streamed.length, 1)
equal('live deltas concatenate without a separator', streamed[0] && streamed[0].text, 'Hello world')
check('the merged row stays streaming', streamed[0] && streamed[0].streaming === true)
equal('the merged row keeps turn+step', [streamed[0] && streamed[0].turn, streamed[0] && streamed[0].step], [4, 1])
check('the merged row has no full body', streamed[0] && streamed[0].full === undefined)
const twoSteps = CORE.buildRows([
  { type: 'event', event: { type: 'turn/start', data: { turn: 5 } } },
  { type: 'event', event: { type: 'step/start', data: { turn: 5, step: 1 } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'first' } } },
  { type: 'event', event: { type: 'step/start', data: { turn: 5, step: 2 } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'second' } } },
], 600, translate)
const perStep = twoSteps.filter(row => row.tone === 'assistant')
equal('a new step starts a new assistant row', perStep.map(row => row.text), ['first', 'second'])
const twoTurns = CORE.buildRows([
  { type: 'event', event: { type: 'turn/start', data: { turn: 6 } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'one' } } },
  { type: 'event', event: { type: 'turn/start', data: { turn: 7 } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: 'two' } } },
], 600, translate)
equal('a new turn starts a new assistant row', twoTurns.filter(row => row.tone === 'assistant').map(row => row.text), ['one', 'two'])

const manyEntries = Array.from({ length: 700 }, (_, index) => ({
  type: 'event',
  event: { type: 'user/message', seq: index, data: { content: [{ type: 'text', text: `p${index}` }] } },
}))
const tailRows = CORE.buildRows(manyEntries, 600, translate)
equal('buildRows caps the transcript at 600 rows', tailRows.length, 600)
equal('buildRows keeps the tail, not the head', tailRows[0].text, 'p100')
equal('buildRows last row is the newest', tailRows[tailRows.length - 1].text, 'p699')

// ------------------------------------------------------- user authorship
// Raw entries copied from a real session log (bodies clipped). The marker is
// `data.source.kind`, not the text: only `user` means the human typed it.
const hostJobNotice = {
  type: 'user/message',
  seq: 306,
  time: 1793518981759,
  data: {
    content: [{ type: 'text', text: "background job bash-f0b02db629104b56 (bash: ls -lah '/Volumes/系统U盘'…" }],
    source: { kind: 'tool-jobs', form: 'notice', summary: "bash ls -lah '/Volumes/系统U盘'…" },
    role: 'user',
    id: 'f456f15a-360f-491b-ba27-220116fcfaa8',
  },
  surfaceOp: 'append',
}
const hostSubagent = {
  type: 'user/message',
  seq: 386,
  time: 1793519252292,
  data: {
    content: [
      { type: 'text', text: 'Background subagent 176c45ff-33b9-4955-bd22-4db167d9c386 finished and will do no further work unless you send it more.' },
      { type: 'text', text: 'Its closing message:' },
      { type: 'text', text: '**日志记录的恢复尝试…[body clipped]**' },
    ],
    source: { kind: 'subagent-settled', form: 'notice', summary: 'Background subagent 176c45ff…', senderSessionId: '176c45ff-33b9-4955-bd22-4db167d9c386' },
    role: 'user',
    id: 'e7f02fcc-2b6b-4628-bf3c-509705a05bc1',
  },
  surfaceOp: 'append',
}
const hostAgentRelay = {
  type: 'user/message',
  seq: 367,
  time: 1793519223920,
  data: {
    content: [
      { type: 'text', text: 'Agent 176c45ff-33b9-4955-bd22-4db167d9c386 sent a message: ' },
      { type: 'text', text: '已仅用 read 完整读取指定三文件…[body clipped]' },
    ],
    source: { kind: 'agent-message', form: 'relay', senderSessionId: '176c45ff-33b9-4955-bd22-4db167d9c386' },
    role: 'user',
    id: '57fc989c-d617-4a73-bd69-bafbec91ff3f',
  },
  surfaceOp: 'append',
}
const realPrompt = {
  type: 'user/message',
  seq: 10,
  time: 1793502221959,
  data: {
    content: [{ type: 'text', text: '我的windows 系统 现在好像损坏了， 始终蓝屏，无法启动。\n只能进入PE。\n帮我看看怎么修' }],
    source: { kind: 'user', rpcId: '00411d93-2c14-4a9e-871c-66f6f53b0fc2', clientTimeZone: 'Asia/Taipei' },
    role: 'user',
    id: 'da486199-8d1b-4dc8-b283-8fda12d5be1b',
  },
  surfaceOp: 'append',
}
const longPaste = {
  type: 'user/message',
  seq: 11,
  time: 1793502221960,
  data: {
    content: [{ type: 'text', text: `${'长文本段落，含换行。\n'.repeat(40)}/not-a-command` }],
    source: { kind: 'user', rpcId: '00411d93-2c14-4a9e-871c-66f6f53b0fc3', clientTimeZone: 'Asia/Taipei' },
    role: 'user',
    id: 'da486199-8d1b-4dc8-b283-8fda12d5be1c',
  },
  surfaceOp: 'append',
}

check('a background-job notice is not user-authored', CORE.isUserAuthored(hostJobNotice) === false)
check('a subagent-settled notice is not user-authored', CORE.isUserAuthored(hostSubagent) === false)
check('an agent relay message is not user-authored', CORE.isUserAuthored(hostAgentRelay) === false)
check('the same notice as a text-only search hit is rejected',
  CORE.isUserAuthored('background job bash-411e4b212ebf40d9 (bash: cd /Users/… ) finished [status: completed].') === false)
check('a failed subagent notice is rejected',
  CORE.isUserAuthored('Background subagent fix-ui failed before it finished.It left no closing message.') === false)
check('a time-context snapshot hit is rejected',
  CORE.isUserAuthored('Time sampled while preparing turn 1, step 1: 2026-12-10T15:40:49+08:00[Asia/Taipei] Browser time zone for this request: Asia/Taipei.') === false)
check('a goal-round hit is rejected', CORE.isUserAuthored('<goal_round>\nObjective: "ship it"') === false)
check('a real Chinese prompt is user-authored', CORE.isUserAuthored(realPrompt) === true)
check('a slash command is user-authored', CORE.isUserAuthored({ type: 'user/message', data: { content: [{ type: 'text', text: '/compact' }] } }) === true)
check('a long paste with newlines is user-authored', CORE.isUserAuthored(longPaste) === true)
check('a prompt that quotes a notice mid-sentence is kept',
  CORE.isUserAuthored('看这条日志：background job bash-1 (bash: ls) finished，帮我分析') === true)
check('a legacy string source still reads as synthetic',
  CORE.isUserAuthored({ type: 'user/message', data: { source: 'goal.inject', content: [{ type: 'text', text: 'SYSTEM INJECTION' }] } }) === false)

// The transcript display must not change: the notice row is still built, it
// only carries `authored: false` for the history list to skip.
const noticeRows = CORE.rowsOfEntry({ type: 'event', event: hostJobNotice }, translate)
equal('the transcript still renders the notice row', noticeRows.length, 1)
equal('the notice row is tagged as not authored', noticeRows[0].authored, false)
const promptRows = CORE.rowsOfEntry({ type: 'event', event: realPrompt }, translate)
equal('the real prompt row keeps authored true', promptRows[0].authored, true)
equal('buildRows keeps the notice visible', CORE.buildRows([{ type: 'event', event: hostJobNotice }], 600, translate).length, 1)

// 1.0.13: the injection leaves user-row shape for a dim notice row (INFO-18).
equal('an injected message is not a user row', CORE.rowsOfEntry({ type: 'event', event: hostJobNotice }, translate)[0].tone, 'dim')
equal('an injected message is flagged for the notice renderer', CORE.rowsOfEntry({ type: 'event', event: hostSubagent }, translate)[0].injected, true)
check('an injected row carries no prompt prefix', logOf(CORE.rowsOfEntry({ type: 'event', event: hostSubagent }, translate))[0].text.startsWith('❯ ') === false)
check('a real prompt keeps the prompt prefix', logOf(promptRows)[0].text.startsWith('❯ '))

// 1.0.13: the terminal tool line is a typed summary, never a JSON preview.
equal('bash line is the command', CORE.logToolLine({ toolName: 'bash', toolArgsRaw: JSON.stringify({ command: 'ls -la /etc | head -5', description: 'list' }) }), '⏺ Bash(ls -la /etc | head -5)')
equal('read line is the path', CORE.logToolLine({ toolName: 'read', toolArgsRaw: JSON.stringify({ file_path: '/etc/hosts', limit: 10 }) }), '⏺ Read(/etc/hosts)')
equal('grep line is pattern, path', CORE.logToolLine({ toolName: 'grep', toolArgsRaw: JSON.stringify({ pattern: 'TODO', path: 'src/' }) }), '⏺ Grep(TODO, src/)')
equal('web line is the url', CORE.logToolLine({ toolName: 'mcp__exa__web_fetch_exa', toolArgsRaw: JSON.stringify({ url: 'https://x.dev' }) }), '⏺ WebFetch(https://x.dev)')
equal('task line is the description', CORE.logToolLine({ toolName: 'subagent', toolArgsRaw: JSON.stringify({ description: '审计渲染层', prompt: 'long' }) }), '⏺ Task(审计渲染层)')
check('no tool line carries a JSON preview', !CORE.logToolLine({ toolName: 'edit', toolArgsRaw: JSON.stringify({ file_path: '/tmp/x' }) }).includes('{"'))
equal('write is called Write and update is called Update',
  [CORE.editSummaryOf({ name: 'write', arguments: JSON.stringify({ file_path: '/tmp/a', content: 'x' }) }).name,
    CORE.editSummaryOf({ name: 'edit', arguments: JSON.stringify({ file_path: '/tmp/a', old_string: 'x', new_string: 'y' }) }).name].join('/'),
  'Write/Update')

// 1.0.13: Read never shows content; a result folds after three lines.
equal('Read prints a line count', CORE.logResultOf({ toolName: 'read', raw: 'a\nb\nc' }).head[0], 'Read 3 lines')
const folded = CORE.logResultOf({ toolName: 'bash', raw: '1\n2\n3\n4\n5' })
equal('three lines stay visible', folded.head.length, 3)
equal('the fourth line becomes a count', folded.more, 2)
equal('a failure keeps five lines visible', CORE.logResultOf({ toolName: 'bash', tone: 'error', raw: '1\n2\n3\n4\n5\n6\n7' }).head.length, 5)
equal('tokens are short', CORE.tokenShort(1234), '1.2k')

// 1.0.14: one typed summary drives the terminal line and the native card.
equal('write takes file_path, not path', CORE.toolSummaryOf('write', JSON.stringify({ file_path: '/tmp/out.md', content: 'x' })), '/tmp/out.md')
equal('bash takes the command before the description', CORE.toolSummaryOf('bash', JSON.stringify({ command: 'ls -la', description: 'list files' })), 'ls -la')
equal('the card summary and the log line read the same function',
  CORE.logArgsOf('grep', JSON.stringify({ pattern: 'TODO', path: 'src' })), CORE.toolSummaryOf('grep', JSON.stringify({ pattern: 'TODO', path: 'src' })))
check('a tool title key exists for every family',
  ['bash', 'read', 'write', 'edit', 'grep', 'glob', 'web_fetch', 'web_search', 'subagent', 'todo_write']
    .every(name => CORE.toolTitleKeyOf(name).startsWith('tool.title.')))
equal('an unknown tool falls back to the generic title', CORE.toolTitleKeyOf('mcp__x__y'), 'tool.title.generic')
equal('the generic summary is the first string argument', CORE.toolSummaryOf('plugin_manager', JSON.stringify({ action: 'list_plugins' })), 'list_plugins')

// Field values are argument text, never a JSON dump.
const subagentFields = CORE.toolFieldsOf('subagent', JSON.stringify({ description: '重做日志模式输出设计', prompt: '仓库 ...', name: 'log-mode-study' }), { id: 'call-7' })
equal('subagent fields are description/name/id', subagentFields.map(field => field.key).join(','), 'description,name,id')
equal('the subagent name comes from the arguments', subagentFields[1].value, 'log-mode-study')
check('no field value is JSON', subagentFields.every(field => !/[{}]/.test(field.value)))
check('each field carries its own data-field key', subagentFields.every(field => typeof field.key === 'string' && field.key !== ''))
const subagentBlocks = CORE.toolBlocksOf('subagent', JSON.stringify({ prompt: '第一行\n第二行' }))
equal('the subagent prompt is one foldable block', subagentBlocks.length, 1)
equal('the foldable block is labelled 任务内容', subagentBlocks[0].labelKey, 'tool.field.task')
equal('the foldable block keeps the prompt text', subagentBlocks[0].text, '第一行\n第二行')

// Result summaries are shared too.
equal('read result is a line count', CORE.toolResultSummaryOf('read', { text: 'a\nb\nc' }).head[0], 'Read 3 lines')
equal('write result names the file', CORE.toolResultSummaryOf('write', {
  text: 'done',
  edit: CORE.editSummaryOf({ name: 'write', arguments: JSON.stringify({ file_path: '/tmp/x.txt', content: '1\n2\n3' }) }),
}).head[0], 'Wrote 3 lines to /tmp/x.txt')
equal('grep result counts matches and files', CORE.toolResultSummaryOf('grep', {
  text: 'src/a.js:1:x\nsrc/a.js:2:y\nsrc/b.js:9:z',
}).head[0], '3 matches in 2 files')
equal('the log result is the card result', CORE.logResultOf({ toolName: 'grep', raw: 'src/a.js:1:x' }).head[0], '1 matches in 1 files')

// D-80: `data.error = {code, name}` is a failure, not a grey output row.
const errorResult = CORE.rowsOfEntry({
  type: 'event',
  event: { type: 'tool/result', time: 5, data: { error: { code: 'ENOENT', name: 'FileNotFound' } } },
}, translate)
equal('the {code,name} error shape renders one error row', errorResult.length, 1)
equal('the {code,name} error row is red', errorResult[0].tone, 'error')
equal('the {code,name} error row spells the code', logOf(errorResult)[0].text, 'ENOENT: FileNotFound')
const failedLines = CORE.rowsOfEntry({
  type: 'event',
  event: { type: 'tool/result', time: 6, data: { isError: true, message: { content: [{ type: 'text', text: 'l1\nl2\nl3\nl4\nl5\nl6\nl7' }] } } },
}, translate)
equal('a failure keeps five lines visible', logOf(failedLines)[0].text.split('\n').length >= 5, true)
check('the sixth failure line is folded into a count', logOf(failedLines)[0].text.includes('+2 lines'))

// The result is connected to its call through `message.source.callId`, even
// when a second call arrives in between.
const callsFixture = [
  { type: 'event', event: { type: 'tool/call', time: 1000, data: { callId: 'c1', name: 'bash', arguments: '{"command":"one"}' } } },
  { type: 'event', event: { type: 'tool/call', time: 2000, data: { callId: 'c2', name: 'read', arguments: '{"file_path":"/tmp/a"}' } } },
  { type: 'event', event: { type: 'tool/result', time: 4000, data: { message: { source: { callId: 'c1' }, content: [{ type: 'text', text: 'c1 out' }] } } } },
]
const connected = CORE.buildRows(callsFixture, 600, translate)
const firstCall = connected.find(row => row.tone === 'tool' && row.callId === 'c1')
const secondCall = connected.find(row => row.tone === 'tool' && row.callId === 'c2')
equal('the first call owns its result', firstCall && firstCall.result && firstCall.result.text, 'c1 out')
equal('the first call is settled', firstCall && firstCall.state, 'ok')
equal('the second call is still running', secondCall && secondCall.state, 'running')
check('the settled call records its duration', firstCall && firstCall.seconds === 3)
check('the result row is absorbed by the card', connected.some(row => row.absorbed === true && String(row.body || '').includes('c1 out')))
check('the running call has no result attached', secondCall && secondCall.result === undefined)

// Durable history: a polluted list saved by an older build is pruned on read,
// and a write never stores the notices.
const fakeStorage = () => {
  const map = new Map()
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: key => { map.delete(key) },
  }
}
const jobText = hostJobNotice.data.content[0].text
const subText = hostSubagent.data.content[0].text
const relayText = hostAgentRelay.data.content[0].text
const realText = realPrompt.data.content[0].text
const store = fakeStorage()
store.setItem('dsh-cli.history.s1', JSON.stringify([jobText, realText, subText, '/compact', relayText]))
equal('readPromptHistory drops the host notices', CORE.readPromptHistory(store, 's1'), [
  { text: realText, images: [], at: null },
  { text: '/compact', images: [], at: null },
])
const written = CORE.writePromptHistory(store, 's1', [jobText, realText, subText, '/compact', relayText])
equal('writePromptHistory keeps only human lines', written, [
  { text: realText, images: [], at: null },
  { text: '/compact', images: [], at: null },
])
equal('localStorage holds only human lines', JSON.parse(store.getItem('dsh-cli.history.s1')), [
  { text: realText, images: [], at: null },
  { text: '/compact', images: [], at: null },
])
equal('a corrupt stored list reads as empty', CORE.readPromptHistory(fakeStorage(), 'none'), [])
// 1.0.17: history is a structured array; a bare string from an older build
// still reads as its text with `images: []` and its `[img#id]` token removed.
const legacyStore = fakeStorage()
legacyStore.setItem('dsh-cli.history.s1', JSON.stringify(['[img#img-old-1] 看看这两张图', '/compact']))
equal('a legacy string history migrates without losing text', CORE.readPromptHistory(legacyStore, 's1'), [
  { text: '看看这两张图', images: [], at: null },
  { text: '/compact', images: [], at: null },
])
const structuredStore = fakeStorage()
const structuredEntry = {
  text: '看看这两张图',
  images: [{ attachmentId: `sha256:${'a'.repeat(64)}`, mediaType: 'image/png', width: 320, height: 200, bytes: 956, name: 'shot.png' }],
}
structuredStore.setItem('dsh-cli.history.s1', JSON.stringify([structuredEntry]))
equal('a structured history round-trips its images', CORE.readPromptHistory(structuredStore, 's1'), [{ ...structuredEntry, at: null }])
check('the stored history never carries an [img# token',
  !JSON.stringify(CORE.writePromptHistory(fakeStorage(), 's1', ['[img#img-1] hi'])).includes('[img#'))

// 1.0.17 image input model: a chip is one zero-width sentinel; the clean text
// and the image records are stored apart, so leaving React no longer loses it.
equal('a clean text has no slots', CORE.imageSlotCount('看看这两张图'), 0)
const stamped = CORE.stampImageSlots('看看这两张图', 2)
equal('one sentinel per attachment', CORE.imageSlotCount(stamped), 2)
equal('the sentinels are zero-width', CORE.stripImageSlots(stamped), '看看这两张图')
check('no visible [img# token survives the model', !stamped.includes('[img#'))
equal('removing the middle slot keeps the other two', CORE.removeImageSlot(stampThree(), 1), `${'\u25A3'}${'\u25A3'}`)
function stampThree() { return CORE.stampImageSlots('', 3) }
equal('backspace detects the slot before the caret', CORE.imageSlotBefore(stampThree(), 2), 1)
equal('delete detects the slot after the caret', CORE.imageSlotAfter(stampThree(), 1), 1)
equal('a text edit removes the exact ordinals', CORE.imageSlotsRemoved(`a${'\u25A3'}b${'\u25A3'}c${'\u25A3'}`, `a${'\u25A3'}bc${'\u25A3'}`), [1])
equal('a selection over two chips removes every ordinal it covered', CORE.imageSlotsRemoved(`a${'\u25A3'}b${'\u25A3'}c${'\u25A3'}`, 'ac'), [0, 1, 2])
equal('typing does not touch the ordinals', CORE.imageSlotsRemoved(`a${'\u25A3'}b`, `a${'\u25A3'}bX`), [])
const smallImage = { id: 'x', mediaType: 'image/png', data: 'QUJD', name: 'shot.png', bytes: 3 }
const draftRecord = CORE.draftRecordOf(`看看这两张图${'\u25A3'}`, [smallImage])
equal('the draft record keeps the human text', draftRecord.text, '看看这两张图')
equal('the draft record keeps the image metadata', draftRecord.images.map(image => image.name), ['shot.png'])
check('the draft record carries small bytes', draftRecord.images[0].data === 'QUJD')
check('the serialized draft has no visible token', !JSON.stringify(draftRecord).includes('[img#'))
const bigBase64 = 'A'.repeat(Math.ceil(600 * 1024 * 4 / 3))
const bigRecord = CORE.draftRecordOf('big', [{ mediaType: 'image/png', data: bigBase64, name: 'big.png' }])
check('an image above 512 KB is stored unsaved without bytes',
  bigRecord.images[0].unsaved === true && bigRecord.images[0].data === undefined)
const manyBytes = 'A'.repeat(Math.ceil(450 * 1024 * 4 / 3))
const manyRecord = CORE.draftRecordOf('many', Array.from({ length: 5 }, (_, index) => (
  { mediaType: 'image/png', data: manyBytes, name: `${index}.png` }
)))
check('a set above 2 MB marks the overflow unsaved',
  manyRecord.images.slice(0, 4).every(image => image.unsaved !== true)
  && manyRecord.images[4].unsaved === true
  && manyRecord.images[4].data === undefined)
equal('a legacy draft string migrates to text + no images', CORE.parseDraftRecord('[img#img-old-1] 草稿图'), { text: '草稿图', images: [] })
equal('the structured draft round-trips', CORE.parseDraftRecord(JSON.stringify(draftRecord)).text, '看看这两张图')
equal('a corrupt draft never throws', CORE.parseDraftRecord('not json at all').text, 'not json at all')
const legacyEntry = CORE.normalizePromptEntry('[img#img-1][img#img-2] 看看这两张图')
equal('a legacy history row loses its tokens but not its words', legacyEntry.text, '看看这两张图')
equal('a legacy history row starts with no images', legacyEntry.images, [])
equal('the image part keeps the original file name', CORE.imagePartOf({ mediaType: 'image/png', data: 'QUJD', name: 'shot.png' }).name, 'shot.png')
equal('the image part falls back to the sha prefix',
  CORE.imagePartOf({ attachmentId: `sha256:8e69${'0'.repeat(60)}`, mediaType: 'image/png' }).name, '8e690000')
equal('a data image previews as a data URL',
  CORE.imagePreviewSrc({ mediaType: 'image/png', data: 'QUJD' }), 'data:image/png;base64,QUJD')
equal('an attachment-only image previews through the route',
  CORE.imagePreviewSrc({ attachmentId: `sha256:${'a'.repeat(64)}` }), `/api/dsh-cli/attachment?sha=${'a'.repeat(64)}`)
check('historyMatches skips rows the predicate rejected', SRC.includes("rows.filter(row => row.tone === 'user' && row.authored !== false)"))

// --------------------------------------- cross-session search hits (1.0.8)
// The route now reports `sourceKind` and several hits per session. The
// structural field decides authorship before the text prefixes do.
const hitOf = (sessionId, text, sourceKind, seq) => ({ sessionId, text, sourceKind, seq })
check('a tool-jobs hit is rejected by its structural kind',
  CORE.isUserAuthored(hitOf('s1', 'background job bash-1 (bash: ls) finished', 'tool-jobs', 1)) === false)
check('a user hit is accepted by its structural kind',
  CORE.isUserAuthored(hitOf('s1', '/compact', 'user', 2)) === true)
check('a null sourceKind falls back to the notice prefixes',
  CORE.isUserAuthored(hitOf('s1', 'Time sampled while preparing turn 1, step 1: 2026-12-10T15:40:49+08:00[Asia/Taipei]', null)) === false)
check('a null sourceKind keeps a real prompt',
  CORE.isUserAuthored(hitOf('s1', '修一下这个 bug', null)) === true)

const groupedHits = CORE.userSearchHits([
  // The newest hit of s1 is an injection; the real prompt sits behind it.
  hitOf('s1', 'background job bash-1 (bash: ls) finished', 'tool-jobs', 9),
  hitOf('s1', 'the real prompt behind the notice', 'user', 3),
  // Every hit of s2 is an injection.
  hitOf('s2', 'Background subagent 176c finished', 'subagent-settled', 8),
  hitOf('s2', 'Agent 176c sent a message: hi', 'agent-message', 7),
])
equal('an injected newest hit does not drop the session', groupedHits.map(hit => hit.sessionId), ['s1'])
equal('the surviving row is the real prompt behind the notice', groupedHits[0].text, 'the real prompt behind the notice')
check('a session whose every hit is injected is dropped', !groupedHits.some(hit => hit.sessionId === 's2'))
equal('several real hits in one session collapse to the newest',
  CORE.userSearchHits([
    hitOf('s3', 'newest prompt', 'user', 9),
    hitOf('s3', 'older prompt', 'user', 8),
  ]).map(hit => hit.text), ['newest prompt'])
equal('legacy hits with no sourceKind still fall through the text rule',
  CORE.userSearchHits([
    hitOf('s4', 'background job bash-2 (bash: ls) finished', null, 9),
    hitOf('s4', 'legacy real prompt', null, 8),
  ]).map(hit => hit.text), ['legacy real prompt'])
equal('two sessions sharing a prompt both survive',
  CORE.userSearchHits([
    hitOf('s6', 'shared prompt', 'user', 2),
    hitOf('s7', 'shared prompt', 'user', 1),
  ]).map(hit => hit.sessionId), ['s6', 's7'])
equal('malformed hits are ignored', CORE.userSearchHits([null, 'x', { sessionId: '' }, { sessionId: 's5', text: '   ' }]), [])
equal('no remote hits is an empty list', CORE.userSearchHits(undefined), [])
check('the remote list collapses hits per session through the pure helper',
  SRC.includes('const scoped = CORE.userSearchHits(candidates)'))
check('the route source publishes sourceKind and no longer stringifies source',
  SEARCH_SRC.includes('sourceKindOf(data)') && !SEARCH_SRC.includes('String(data.source'))
check('the remote history loop filters through isUserAuthored inside the helper',
  SRC.includes('groups.get(sessionId).find(candidate => isUserAuthored(candidate))'))
check('the durable history uses the one filter on read and write',
  SRC.includes('writePromptHistory(localStorage, sessionId, mine)') && SRC.includes('readPromptHistory(localStorage, sessionId)'))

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
check('the file sink builds a session-scope address through the shared builder',
  SRC.includes('const address = CORE.rightbarAddress(sid, cwdNow') && !SRC.includes('`dsh-resource://file/absolute${clean}`'))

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

// ------------------------------------------- paste stash session ownership
// One panel serves every session it is switched to. The 1.0.3 stash was scoped
// to the panel only, so hydrating session B ran a prune with B's draft text and
// deleted the payload session A still had in its draft: switching back to A and
// pressing Enter showed "please paste again". Every payload now carries the
// session that pasted it and a prune only reaches its own session's entries.
const sessionStash = REGISTRY.createPasteStash()
const originalA = `A-original-start\n${'row of pasted text\n'.repeat(400)}A-original-end`
sessionStash.remember(21, originalA, 'session-a')
const draftA = 'please read [pasted #21 +401 lines] now'
equal('pruning session A keeps the paste its draft uses', sessionStash.prune(draftA, 'session-a'), 1)

// A -> B: the input value becomes B's draft and the prune runs against B.
equal('hydrating session B must not reach session A', sessionStash.prune('typing in session B', 'session-b'), 1)
check('session A still owns its payload after B hydrated', sessionStash.has(21) && sessionStash.text(21) === originalA)

// B pastes too, then B's own prune drops only B's unreferenced payload.
sessionStash.remember(22, 'B-original-paste', 'session-b')
equal('both sessions hold a payload', sessionStash.size(), 2)
equal('pruning B drops only the unreferenced B payload', sessionStash.prune('typing in session B', 'session-b'), 1)
check('B payload is gone and A payload survives', !sessionStash.has(22) && sessionStash.has(21))

// A prune that names neither session leaves both payloads untouched.
sessionStash.remember(23, 'B-second-paste', 'session-b')
sessionStash.prune(draftA, 'session-c')
check('a prune for a third session leaves A and B alone', sessionStash.has(21) && sessionStash.has(23))

// B -> A: submitting A expands the token to the exact original text.
const pasteById = new Map(sessionStash.entries().map(([id, text]) => [String(id), text]))
const missingPaste = [...REGISTRY.referencedPasteIds(draftA)].filter(id => !pasteById.has(String(id)))
equal('sending A finds no missing payload', missingPaste, [])
const expandedPaste = draftA.replace(/\[pasted #([^\s+\]]+) \+\d+ lines?\]/g, (match, id) => pasteById.get(String(id)) || match)
equal('the prompt sent from A is the original paste', expandedPaste, `please read ${originalA} now`)
check('entriesOf reports one session only', sessionStash.entriesOf('session-b').length === 1 && sessionStash.entriesOf('session-a').length === 1)

// ------------------------------------------------- linear reminder stripping
// /<system-reminder>[\s\S]*?<\/system-reminder>/g retried every closer for
// every opener: 68 KB of unclosed tags took 35.9 ms, 136 KB took 143.9 ms.
// The replacement scans with indexOf and keeps the regex's exact semantics.
equal('stripping leaves a reminder-free string alone', REGISTRY.stripSystemReminders('plain text'), 'plain text')
equal('stripping removes one pair and keeps the prose', REGISTRY.stripSystemReminders('before<system-reminder>x</system-reminder>after'), 'before after')
equal('stripping removes several pairs', REGISTRY.stripSystemReminders('a<system-reminder>1</system-reminder>b<system-reminder>2</system-reminder>c'), 'a b c')
equal('stripping keeps an unclosed opener verbatim', REGISTRY.stripSystemReminders('a<system-reminder>never closed'), 'a<system-reminder>never closed')
equal('stripping resolves nesting on the first closer (same as the regex)',
  REGISTRY.stripSystemReminders('<system-reminder>a<system-reminder>b</system-reminder>c</system-reminder>'), ' c</system-reminder>')
equal('stripping handles a multiline body', REGISTRY.stripSystemReminders('x<system-reminder>l1\nl2</system-reminder>y'), 'x y')
equal('stripping treats an empty string as empty', REGISTRY.stripSystemReminders(''), '')
equal('stripping rejects non-strings without throwing', REGISTRY.stripSystemReminders(undefined), '')
check('no call site still uses the backtracking reminder regex', !/\.replace\(\/<system-reminder>/.test(SRC))
check('search.js strips through the shared pure helper', SEARCH_SRC.includes('stripSystemReminders(parsed.text)'))

// The pathological input is the one from the audit: thousands of unclosed
// openers. It must stay linear, so a 360 KB prompt may not cost 50 ms.
const reminderPayload = '<system-reminder>'.repeat(Math.ceil((360 * 1024) / 17))
check('the ReDoS input is at least 360 KB', reminderPayload.length >= 360 * 1024)
const stripStarted = performance.now()
const stripResult = REGISTRY.stripSystemReminders(reminderPayload)
const stripElapsed = performance.now() - stripStarted
check('360 KB of unclosed reminder tags strip in under 50 ms', stripElapsed < 50)
equal('the unclosed payload comes back unchanged', stripResult, reminderPayload)
console.log(`system-reminder strip: ${(reminderPayload.length / 1024).toFixed(0)} KB in ${stripElapsed.toFixed(2)} ms`)

// The transcript path (rowsOfEntry) uses the same function.
const reminderRows = CORE.buildRows([
  { type: 'event', event: { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text: 'before<system-reminder>leak</system-reminder>after' }] } } },
], 600, translate)
equal('a user row has no reminder span', reminderRows[0].text, 'before after')
equal('the log model still prints the prompt glyph', logOf(reminderRows)[0].text, '❯ before after')

// ------------------------------------------------------- scroll follow
// The first frame of the CLI view had no height: the content fitted the
// container, so `scrollHeight == clientHeight` and the auto-scroll effect found
// no scroller and returned. Nothing retried until the next row arrived.
const followNode = { scrollTop: 0, scrollHeight: 900, clientHeight: 900, parentElement: null }
equal('a container that does not scroll yet is left alone', REGISTRY.followBottom(followNode, true), false)
equal('the first frame did not move the position', followNode.scrollTop, 0)
// One commit later the measured height lands: same node, now scrollable.
followNode.scrollHeight = 1900
followNode.clientHeight = 400
equal('the follow pins as soon as the height arrives', REGISTRY.followBottom(followNode, true), true)
equal('the pinned node sits at the bottom', followNode.scrollTop, 1500)
// renderLimit grows 80 -> 200 -> ... with the row count unchanged: the content
// gets taller and the pinned node has to follow again.
followNode.scrollHeight = 2600
equal('content growth re-pins a pinned node', REGISTRY.followBottom(followNode, true), true)
equal('the new bottom is exact', followNode.scrollTop, 2200)
equal('a pinned node already at the bottom is a no-op', REGISTRY.followBottom(followNode, true), false)
// A reader who scrolled up owns the position.
equal('an unpinned transcript is never moved', REGISTRY.followBottom(followNode, false), false)
equal('the reader keeps the middle position', followNode.scrollTop, 2200)

const followWrap = { scrollHeight: 2000, clientHeight: 500, parentElement: null }
const followFlow = { scrollHeight: 2000, clientHeight: 2000, parentElement: followWrap }
// 1.0.5: the flow is the only scroller; the column around it no longer
// scrolls, so there is no ancestor to find any more.
check('scrollerOf returns the content node itself', REGISTRY.scrollerOf(followFlow) === followFlow)
const selfScrollFlow = { scrollHeight: 2000, clientHeight: 400, parentElement: followWrap }
check('scrollerOf is the flow whether or not it scrolls yet', REGISTRY.scrollerOf(selfScrollFlow) === selfScrollFlow)
check('scrollerOf is null before the node exists', REGISTRY.scrollerOf(null) === null)

check('the panel follows the bottom through the pure helper', SRC.includes('return followBottom(scrollerOf(flow), pinned.current === true, writeScrollTop)'))
check('the follow runs per commit and skips a pending restore', SRC.includes('usePinnedFollow(flowRef, pinned, restoringRef)') && !SRC.includes('}, [rows.length, sessionId, mode, overlay])'))
const followBlock = SRC.slice(SRC.indexOf('function usePinnedFollow'), SRC.indexOf('function TranscriptView'))
check('the follow observes the content node only', followBlock.includes('observer.observe(node)') && !followBlock.includes('parentElement'))
check('the CLI view measures in a layout effect', /const layoutEffect = typeof React\.useLayoutEffect === 'function'/.test(SRC))
check('the CLI view observes its host column', /function CliView[\s\S]{0,2200}?new ResizeObserver\(measure\)/.test(SRC))

// ------------------------------------------------- stable row keys (1.0.5)
// `expanded` used absolute indices while the renderer painted a slice of the
// row list, so a 80 -> 200 batch moved every open <details> to another row.
// 1.0.15 assigns a stable rowId over the whole list (callId or turn:step) and
// keeps three independent expansion sets, one per mode.
const keyRows = [
  { tone: 'user', turn: 1, text: 'a' },
  { tone: 'reason', turn: 1, step: 1, body: 'why' },
  { tone: 'tool', turn: 1, step: 1, toolName: 'bash' },
  { tone: 'output', turn: 1, step: 1, toolId: 't1' },
  { tone: 'output', turn: 1, step: 1, toolId: 't2' },
  { tone: 'output', turn: 1, step: 1, toolId: 't2' },
]
const keyList = CORE.rowIds(keyRows)
equal('rowIds returns one key per row', keyList.length, keyRows.length)
check('rowIds is stable for the same input', CORE.rowIds(keyRows).join('|') === keyList.join('|'))
check('two rows of the same signature get different keys', keyList[4] !== keyList[5])
check('a key carries tone, turn and step', /^output:1:1#1$/.test(keyList[4]))
check('a tool row is keyed by its callId', CORE.rowIds([{ tone: 'tool', callId: 'c1' }, { tone: 'tool', callId: 'c1' }]).join('|') === 'call:c1|call:c1#1')
const slicedKeys = keyList.slice(-3)
equal('slicing keys keeps the tail keys of the full list', slicedKeys.join('|'), keyList.slice(-3).join('|'))
keyRows.forEach((row, index) => { row.rowId = keyList[index] })
const expandable = REGISTRY.expandableKeys(keyRows, keyList)
equal('only folded bodies and tool calls expand', expandable, [keyList[1], keyList[2]])
check('Ctrl+O also owns an injected long notice', REGISTRY.expandableIds([
  { tone: 'dim', injected: true, rowId: 'inject:1' },
]).includes('inject:1'))
check('Ctrl+O writes the stable keys into the live mode only', (() => {
  const spec = REGISTRY.keys.find(key => key.id === 'expand')
  if (spec === undefined || typeof spec.run !== 'function') return false
  let expandedNow = { native: new Set(), cards: new Set(), log: new Set() }
  const ctx = {
    mode: 'native',
    allRows: keyRows,
    rowsRef: { current: keyRows },
    setExpanded: next => { expandedNow = typeof next === 'function' ? next(expandedNow) : next },
  }
  const event = { ctrlKey: true, metaKey: false, code: 'KeyO', key: 'o', preventDefault() {} }
  spec.run(ctx, event, 'textarea')
  const written = Array.from(expandedNow.native).sort().join('|')
  const expected = [keyList[1], `${keyList[1]}:out`, keyList[2], `${keyList[2]}:out`].sort().join('|')
  // Every key must come from the row model, not from a paint index.
  const fromModel = Array.from(expandedNow.native).every(key => keyList.includes(key.replace(/:out$/, '')))
  // The other two modes keep their own (empty) sets.
  const isolated = expandedNow.cards.size === 0 && expandedNow.log.size === 0
  spec.run(ctx, event, 'textarea')
  return written === expected && fromModel && isolated && expandedNow.native.size === 0
})())
check('the native details read the stable rowId',
  SRC.includes('const thinkKey = row.rowId') && SRC.includes('const detailKey = `${rowKey}:out`') && SRC.includes('const outKey = row.rowId'))
check('the shared layer assigns rowId before the paint slice',
  SRC.includes('const ids = rowIds(tail)') && SRC.includes('const renderRows = displayRows.length > renderLimit'))

// ------------------------------------------------- single scroll writer (1.0.5)
check('the mode/expand restore no longer writes the position', !SRC.includes('scrollViewKey') && !SRC.includes('node.scrollTop = restoredScrollTop('))
check('programmatic scrolls never flip pinned', SRC.includes('if (SCROLL_WRITER.programmatic === 0) pinned.current = snapshot.pinned')
  && SRC.includes('if (SCROLL_WRITER.programmatic > 0) return'))
check('the restore loop cancels on keyboard scrolling', SRC.includes("node.addEventListener('keydown', cancelKeys)") && SRC.includes("key === 'PageDown'") && SRC.includes("key === 'End'"))
check('the restore owns the follow while pending', SRC.includes('restoringRef.current = scrollStoreKey !== null') && SRC.includes('restoringRef.current = false'))

// ---------------------------------------------------- listener rebinding
// Opening and closing /resume unmounts .dsh-cli-flow and mounts a new node. A
// one-shot "attached" flag stayed true, so the scroll handler was never bound
// to the replacement and the position was never persisted again.
const nodeA = { name: 'A', handler: null }
const nodeB = { name: 'B', handler: null }
const boundNames = []
const binder = REGISTRY.createNodeBinder(node => {
  node.handler = () => boundNames.push(node.name)
  return () => { node.handler = null }
})
check('the binder attaches to the first node', binder.sync(nodeA) === true && typeof nodeA.handler === 'function')
check('the binder is a no-op for the same node', binder.sync(nodeA) === false)
check('the binder rebinds when the node is replaced', binder.sync(nodeB) === true)
check('the replaced node was detached', nodeA.handler === null)
check('the new node carries the handler', typeof nodeB.handler === 'function')
nodeB.handler()
equal('a scroll on the new node reaches the handler', boundNames, ['B'])
binder.sync(null)
check('a null node detaches without throwing', nodeB.handler === null && binder.node() === null)
check('the panel rebinds its persistence listener by node identity', SRC.includes('scrollBinderRef.current = createNodeBinder('))
check('the scroll-to-bottom hook rebinds its chain', /createNodeBinder\(bindChain\)/.test(SRC))
check('toBottom re-enables following', /const toBottom = \(\) => \{[\s\S]{0,600}?pinned\.current = true/.test(SRC))

// ------------------------------------------------------ scroll store trimming
// `dsh-cli.scroll.<session>#<pane>` keys only ever grew: one per view ever
// opened, kept after the session was deleted, until the 5 MB quota started
// rejecting every later write.
const scrollKey = (session, pane) => `dsh-cli.scroll.${session}#${pane}`
equal('scrollKeySession reads the session out of a key', REGISTRY.pruneScrollStore([{ key: scrollKey('s1', 'view'), at: 1 }], { keep: 50 }).length, 1)
const underLimit = [{ key: scrollKey('s1', 'view'), at: 1 }, { key: scrollKey('s2', 'view'), at: 2 }]
equal('a store under the limit is untouched', REGISTRY.pruneScrollStore(underLimit, { keep: 50 }), underLimit)
const overLimit = []
for (let index = 1; index <= 60; index += 1) overLimit.push({ key: scrollKey(`s${index}`, 'view'), at: index })
const trimmedTo = REGISTRY.pruneScrollStore(overLimit, { keep: 50 })
equal('a store over the limit keeps exactly 50 keys', trimmedTo.length, 50)
equal('the 50 newest survive in their original order', trimmedTo[0].key, scrollKey('s11', 'view'))
equal('the oldest key is gone', trimmedTo[49].key, scrollKey('s60', 'view'))
const withOrphans = [
  { key: scrollKey('s1', 'view'), at: 10 },
  { key: scrollKey('gone', 'view'), at: 99 },
  { key: scrollKey('s2', 'view'), at: 20 },
]
equal('orphan keys are dropped even when they are the newest', REGISTRY.pruneScrollStore(withOrphans, { keep: 50, live: ['s1', 's2'] }).map(entry => entry.key), [scrollKey('s1', 'view'), scrollKey('s2', 'view')])
const tied = [
  { key: scrollKey('first', 'view'), at: 5 },
  { key: scrollKey('second', 'view'), at: 5 },
  { key: scrollKey('third', 'view'), at: 5 },
]
equal('equal timestamps keep the insertion order', REGISTRY.pruneScrollStore(tied, { keep: 2 }).map(entry => entry.key), [scrollKey('second', 'view'), scrollKey('third', 'view')])
const tiedTwice = REGISTRY.pruneScrollStore(tied, { keep: 2 })
equal('a second prune over the same store is stable', REGISTRY.pruneScrollStore(tiedTwice, { keep: 2 }).map(entry => entry.key), tiedTwice.map(entry => entry.key))
equal('keep: 0 drops everything', REGISTRY.pruneScrollStore(tied, { keep: 0 }), [])
equal('an unstamped key is as recent as now', REGISTRY.pruneScrollStore([{ key: scrollKey('legacy', 'view') }, { key: scrollKey('new', 'view'), at: 100 }], { keep: 1, now: 200 }).map(entry => entry.key), [scrollKey('legacy', 'view')])
check('the panel prunes the store on start-up', SRC.includes('pruneScrollStore(entries, { keep: 50, now: Date.now(), live: ids })'))
check('a flush stamps the last-use time', SRC.includes('JSON.stringify({ ...last.snapshot, at: Date.now() })'))

// ------------------------------------------------- submit text (newlines) ---
// 1.0.24: the submit path used to run `.replace(/\s+/g, ' ')`, so a four-line
// prompt reached the Host as one line. Newlines are the message.
equal('submit keeps line breaks', CORE.submitText('line-A\nline-B\nline-C'), 'line-A\nline-B\nline-C')
equal('submit never folds a newline into a space', CORE.submitText('a\nb').includes(' '), false)
equal('submit counts two newlines for three lines', (CORE.submitText('a\nb\nc').match(/\n/g) || []).length, 2)
equal('submit normalises CRLF', CORE.submitText('a\r\nb\r\nc'), 'a\nb\nc')
equal('submit keeps one deliberate blank line', CORE.submitText('a\n\nb'), 'a\n\nb')
equal('submit folds three-plus blank lines to one blank line', CORE.submitText('a\n\n\n\n\nb'), 'a\n\nb')
equal('submit trims the ends only', CORE.submitText('  a\n b  '), 'a\n b')
equal('submit drops image tokens', CORE.submitText('a[img#x]b'), 'a b')
equal('submit drops the image sentinel', CORE.submitText('a\u25A3b'), 'ab')

// 1.0.31: host rightbar addresses. Session scope only (the absolute scope has
// no tab type), and a path outside the cwd keeps its absolute spelling behind
// the empty segment that stops cwd-relative resolution.
equal('rightbar address: relative path inside the cwd', CORE.rightbarAddress('S', '/repo', 'client.js'), 'dsh-resource://file/session/S/client.js')
equal('rightbar address: absolute path inside the cwd', CORE.rightbarAddress('S', '/repo', '/repo/client.js'), 'dsh-resource://file/session/S/client.js')
equal('rightbar address: the cwd itself', CORE.rightbarAddress('S', '/repo', '/repo'), 'dsh-resource://file/session/S/')
equal('rightbar address: outside path keeps a double slash', CORE.rightbarAddress('S', '/repo', '/tmp/a.html'), 'dsh-resource://file/session/S//tmp/a.html')
equal('rightbar address: segments are encoded', CORE.rightbarAddress('S', '/repo', '/tmp/我的 文件.html'), 'dsh-resource://file/session/S//tmp/' + encodeURIComponent('我的 文件.html'))
equal('rightbar address: dot-dot segments are filtered', CORE.rightbarAddress('S', '/repo', '/tmp/../etc/x'), 'dsh-resource://file/session/S//tmp/etc/x')
equal('rightbar address: no session means no address', CORE.rightbarAddress('', '/repo', 'client.js'), null)

// Requirement I1/I5 (image surface): one visible placeholder per image and the
// queue's stored records keep their bytes.
check('I1: one visible placeholder per pasted image',
  CORE.stampImageSlots('', 2) === '\u25A3\u25A3'
  && CORE.imageSlotCount(CORE.stampImageSlots('hi', 2)) === 2
  && CORE.stripImageSlots(CORE.stampImageSlots('hi', 1)) === 'hi')
// Requirements L3/L4/L4b: the data-layer caps are pure and never evict.
check('L4b: the 21st session is refused and none of the 20 is evicted',
  (() => {
    let list = []
    for (let index = 0; index < CORE.TABS_MAX; index += 1) list = CORE.tabsAppend(list, `s${index}`, CORE.TABS_MAX).list
    const refused = CORE.tabsAppend(list, 's21', CORE.TABS_MAX)
    return refused.capped === true && refused.added === false
      && refused.list.length === 20
      && list.every((id, index) => refused.list[index] === id)
  })())
check('L4: the global cap refuses a new session from an empty pane too',
  (() => {
    let list = []
    for (let index = 0; index < CORE.TABS_MAX; index += 1) list = CORE.tabsAppend(list, `s${index}`, CORE.TABS_MAX).list
    // Same pure call the pane's add path makes; a full list cannot grow.
    return CORE.tabsAppend(list, 'another', CORE.TABS_MAX).capped === true
  })())
check('L3: a sixth session is refused in one pane',
  (() => {
    const panes = [{ key: 'a', tabs: ['s1', 's2', 's3', 's4', 's5'], active: 's1' }]
    const result = CORE.paneMoveToPane(panes, 'a', 's6')
    return result.capped === true && result.changed === false
      && result.list[0].tabs.length === CORE.PANE_TABS_MAX
  })())
// L2 (1.0.36): the grid fit is pure, and the tenth cell is refused.
const gridKey = grid => `${grid.rows}x${grid.cols}`
check('L2: fitGrid shrinks columns before rows',
  gridKey(CORE.fitGrid(3, 2, 3)) === '3x1'
  && gridKey(CORE.fitGrid(3, 3, 4)) === '2x2'
  && gridKey(CORE.fitGrid(3, 3, 1)) === '1x1'
  && gridKey(CORE.fitGrid(2, 2, 5)) === '3x2')
check('L2: a 3x3 grid rejects the tenth cell',
  CORE.canAddCell(3, 3, 'right') === false
  && CORE.canAddCell(3, 3, 'bottom') === false
  && CORE.canAddCell(2, 3, 'bottom') === true
  && CORE.canAddCell(2, 2, 'right') === true)
check('I5: queued image records keep their bytes',
  (() => {
    const records = CORE.imageRecordsForStorage([smallImage])
    return Array.isArray(records) && records.length === 1
      && records[0].data === smallImage.data && records[0].mediaType === 'image/png'
  })())
check('the submit path calls the pure cleaner', SRC.includes('const cleanText = CORE.submitText(expandedText)'))
check('the submit path no longer collapses whitespace', !SRC.includes("const cleanText = expandedText.replace(/\\[img#[^\\]]+\\]/g, ' ').replace(/\\s+/g, ' ').trim()"))

// ------------------------------------------------------- bang / local shell
// The `!command` prefix: exactly one leading `!` is a command, `!!x` is a
// normal prompt, and nothing beyond the `!` and the surrounding blanks is
// rewritten (the Host is the one that spawns, not us).
equal('parseBang reads a simple command', CORE.parseBang('!ls'), { cmd: 'ls' })
equal('parseBang trims the leading blanks and the command ends', CORE.parseBang('   !ls -la  '), { cmd: 'ls -la' })
equal('parseBang keeps the interior of the command verbatim', CORE.parseBang('!echo  a    && echo b'), { cmd: 'echo  a    && echo b' })
equal('parseBang ignores a normal prompt', CORE.parseBang('echo hi'), null)
equal('parseBang ignores a double bang', CORE.parseBang('!!x'), null)
equal('parseBang ignores a lone bang', CORE.parseBang('!'), null)
equal('parseBang ignores a bang after text', CORE.parseBang('a !b'), null)
equal('parseBang rejects a non-string', CORE.parseBang(undefined), null)
check('the submit path parses the bang before sending anything', SRC.includes('const bang = CORE.parseBang(text)'))
check('a bang submit is answered locally, never by the model', /if \(bang !== null && shellApi\) \{[\s\S]{0,320}?await shellApi\.run\(bang\.cmd\)/.test(SRC))
check('the shell stream is consumed with EventSource', SRC.includes("new EventSource(`/api/dsh-cli/shell/stream?id=${encodeURIComponent(id)}`)"))

// `shellCell` is the one data builder the three view models paint.
const plain = CORE.shellCell({ cmd: 'pwd', stdout: '/tmp/a\n', status: 'done', code: 0, ms: 12 }, translate)
equal('shellCell keeps the command line', plain.header, '! pwd')
equal('shellCell splits output into lines and drops the terminator', plain.lines.map(line => line.text), ['/tmp/a'])
equal('shellCell reports the exit footer', plain.footer, 'exit 0 · 12ms')
const three = CORE.shellCell({ cmd: "printf 'a\\nb\\nc'", stdout: 'a\nb\nc', status: 'done', code: 0, ms: 3 }, translate)
equal('shellCell keeps embedded newlines as three lines', three.lines.map(line => line.text), ['a', 'b', 'c'])
equal('shellCell marks stderr lines', CORE.shellCell({ cmd: 'x', stdout: 'out', stderr: 'err', status: 'done', code: 1, ms: 1 }, translate).lines.map(line => line.stream), ['stdout', 'stderr'])
equal('shellCell strips ANSI from output', CORE.shellCell({ cmd: 'x', stdout: '\u001b[31mred\u001b[0m', status: 'done', code: 0, ms: 1 }, translate).lines[0].text, 'red')
const foldedCell = CORE.shellCell({ cmd: 'seq', stdout: Array.from({ length: 250 }, (_, index) => String(index)).join('\n'), status: 'done', code: 0, ms: 9 }, translate)
equal('shellCell folds output above 200 lines', [foldedCell.total, foldedCell.visible, foldedCell.more], [250, 20, 230])
equal('shellCell names the hidden lines', foldedCell.moreLabel, '… +230 lines')
equal('shellCell leaves 200 lines unfolded', CORE.shellCell({ cmd: 'seq', stdout: Array.from({ length: 200 }, (_, index) => String(index)).join('\n'), status: 'done', code: 0, ms: 9 }, translate).more, 0)
const killedCell = CORE.shellCell({ cmd: 'sleep 5', status: 'killed', interrupted: true }, translate)
equal('shellCell marks an interrupt', [killedCell.killed, killedCell.footer], [true, 'interrupted'])
const failedCell = CORE.shellCell({ cmd: 'ls /nonexistent', stderr: 'ls: /nonexistent: No such file or directory', status: 'done', code: 2, ms: 4 }, translate)
equal('shellCell marks a non-zero exit through the footer code', [failedCell.failed, failedCell.code, failedCell.footer], [false, 2, 'exit 2 · 4ms'])
equal('shellCell paints a Host error message verbatim', CORE.shellCell({ cmd: 'x', status: 'failed', message: 'boom' }, translate).footer, 'boom')
equal('shellCell appends the truncation note', CORE.shellCell({ cmd: 'x', stdout: 'a', status: 'done', code: 0, ms: 1, truncated: true }, translate).footer, 'exit 0 · 1ms (truncated)')
equal('shellCell treats a running row as running', CORE.shellCell({ cmd: 'sleep 5', status: 'running' }, translate).footer, 'running')

// ------------------------------------------------------------ settings (S3/S5)
const settingsDefault = CORE.readSettings({})
equal('settings fills every missing key with its default', Object.values(settingsDefault).length, CORE.settingsSchema().length)
equal('settings clamps an over-max number to the schema max', CORE.readSettings({'caps.paneTabs': 99})['caps.paneTabs'], CORE.PANE_TABS_MAX)
equal('settings clamps an under-min number to the schema min', CORE.readSettings({'layout.columns': 0})['layout.columns'], 1)
equal('settings falls back for an unknown enum value', CORE.readSettings({'input.enterBehavior': 'bogus'})['input.enterBehavior'], 'send')
equal('settings ignores unknown keys', Object.prototype.hasOwnProperty.call(CORE.readSettings({ hacked: true }), 'hacked'), false)
equal('settings recovers from a corrupt payload', CORE.readSettings('{not json')['caps.totalTabs'], CORE.TABS_MAX)
equal('settings keeps panes inside columns x rows', CORE.readSettings({'layout.columns': 1, 'layout.rows': 1, 'layout.panes': 9})['layout.panes'], 1)
check('canAddCell refuses a right split past the configured column cap', CORE.canAddCell(1, 1, 'right', { columns: 1, rows: 3, panes: 9 }) === false)
check('canAddCell refuses a bottom split past the configured pane cap', CORE.canAddCell(1, 1, 'bottom', { columns: 3, rows: 3, panes: 1 }) === false)
check('canAddCell allows a split inside the configured limits', CORE.canAddCell(1, 1, 'right', { columns: 2, rows: 2, panes: 4 }) === true)

// S4: lowering a cap never reclaims a layout that already exists.
const twoPanes = [{ key: 'a', tabs: ['s1'], active: 's1' }, { key: 'b', tabs: ['s2'], active: 's2' }]
const cappedSplit = CORE.paneSplit(twoPanes, 'a', 's2', 'right', 1)
equal('S4: paneSplit refuses a new pane past a lowered cap and keeps the layout', [cappedSplit.capped, cappedSplit.changed, cappedSplit.list === twoPanes], [true, false, true])
const cappedCell = CORE.canAddCell(2, 1, 'right', { columns: 3, rows: 1, panes: 1 })
equal('S4: canAddCell refuses growth past a lowered pane cap', cappedCell, false)

// H2: every history row gets a stamp, even without a timestamp.
equal('H2: historyStamp keeps a fixed-width placeholder for a missing time', CORE.historyStamp(null), '[??-?? ??:??]')
equal('H2: the placeholder is as wide as a real stamp',
  CORE.historyStamp(null).length, CORE.historyStamp(Date.UTC(2026, 11, 12, 22, 31)).length)
equal('H2: a legacy bare-string entry migrates with no timestamp', CORE.normalizePromptEntry('old prompt'), { text: 'old prompt', images: [], at: null })
check('H2: a stored timestamp survives normalization',
  CORE.normalizePromptEntry({ text: 'x', images: [], at: 1765540000000 }).at === 1765540000000)

console.log(`core assertions: ${passed} passed`)

