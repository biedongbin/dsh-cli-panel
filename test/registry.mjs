/**
 * Structural tests for the four registries. No React and no fake hook runtime:
 * client.js is imported directly and the tables are read from
 * globalThis.__DSH_CLI_REGISTRY__.
 */
import fs from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

await import('../client.js')
const REGISTRY = globalThis.__DSH_CLI_REGISTRY__
const CORE = globalThis.__DSH_CLI_CORE__
const SRC = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
if (!REGISTRY) throw new Error('client.js did not expose __DSH_CLI_REGISTRY__')

let passed = 0
function check(name, condition) {
  if (!condition) throw new Error(`registry assertion failed: ${name}`)
  passed += 1
}
function equal(name, actual, expected) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`registry assertion failed: ${name}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`)
  }
  passed += 1
}

const h = (type, props, ...children) => ({ type, props: props || {}, children })
const t = key => key

// ------------------------------------------------------------------- modes
const MODE_IDS = ['native', 'cards', 'log']
equal('mode order', REGISTRY.modeOrder, MODE_IDS)
equal('mode table keys', Object.keys(REGISTRY.modes).sort(), [...MODE_IDS].sort())
for (const id of MODE_IDS) {
  const mode = REGISTRY.modes[id]
  equal(`mode ${id} id`, mode.id, id)
  equal(`mode ${id} label`, mode.labelKey, `mode.${id}`)
  check(`mode ${id} project is a function`, typeof mode.project === 'function')
}
const projected = REGISTRY.modes.log.project({ log: () => 'log-view' })
equal('mode project delegates to the view', projected, 'log-view')
equal('invalid mode falls back to native', REGISTRY.normalizeMode('bogus'), 'native')
equal('undefined mode falls back to native', REGISTRY.normalizeMode(undefined), 'native')
equal('valid mode survives', REGISTRY.normalizeMode('cards'), 'cards')
equal('mode fallback argument is honoured', REGISTRY.normalizeMode('bogus', 'cards'), 'cards')
equal('cycle native -> cards', REGISTRY.nextMode('native'), 'cards')
equal('cycle cards -> log', REGISTRY.nextMode('cards'), 'log')
equal('cycle log -> native', REGISTRY.nextMode('log'), 'native')
equal('cycle unknown -> native -> cards', REGISTRY.nextMode('bogus'), 'cards')

// ---------------------------------------------------------------- commands
const COMMANDS = REGISTRY.commands
check('command table is non-empty', COMMANDS.length >= 19)
equal('every command name is unique', new Set(COMMANDS.map(command => command.name)).size, COMMANDS.length)
for (const command of COMMANDS) {
  check(`command ${command.name} has a hintKey`, typeof command.hintKey === 'string' && command.hintKey !== '')
  check(`command ${command.name} has a group`, typeof command.group === 'string' && command.group !== '')
  check(`command ${command.name}.run is callable`, typeof command.run === 'function')
}
const commandNames = COMMANDS.map(command => command.name)
for (const name of ['help', 'status', 'rename', 'resume', 'rewind', 'branch', 'clear', 'compact', 'cost', 'usage', 'context', 'plan', 'diff', 'copy', 'focus', 'model', 'effort', 'doctor', 'init', 'new', 'export', 'vim', 'jobs', 'probe', 'shell']) {
  check(`command ${name} is in the table`, commandNames.includes(name))
}
const helpLines = REGISTRY.formatHelp(COMMANDS, REGISTRY.helpGroups, t, [])
const helpText = helpLines.join('\n')
for (const name of commandNames) check(`/help covers ${name}`, helpText.includes(`/${name}`))
for (const key of ['help.group.session', 'help.group.display', 'help.group.input', 'help.group.diag', 'help.bang']) {
  check(`/help carries ${key}`, helpText.includes(key))
}
const statusCommand = COMMANDS.find(command => command.name === 'status')
let statusOverlay = null
await statusCommand.run({ setOverlay: value => { statusOverlay = value } }, { rest: '' })
equal('status runner opens the status overlay', statusOverlay, 'status')
let helpOutput = ''
await COMMANDS.find(command => command.name === 'help').run({
  t,
  skills: [],
  setLocal: updater => { helpOutput = updater([]).map(row => row.text).join('\n') },
  commands: COMMANDS,
  helpGroups: REGISTRY.helpGroups,
}, { rest: '' })
for (const name of commandNames) check(`help runner covers ${name}`, helpOutput.includes(`/${name}`))
check('help runner is generated from the table', !SRC.includes('LOCAL_COMMANDS'))

// ---------------------------------------------------------------- overlays
const OVERLAY_IDS = ['history', 'commands', 'files', 'rewind', 'model', 'permission', 'todos', 'turns', 'preview', 'status', 'keys']
equal('overlay table ids', REGISTRY.overlayIds.sort(), [...OVERLAY_IDS].sort())
const view = {
  h,
  t,
  setOverlay: () => {},
  preview: null,
  turnNumbers: [],
  setGroups: () => {},
  groupRows: () => [],
  displayRows: [],
  flowRef: { current: null },
  todosNow: () => [],
  atEntries: [],
  atNote: '',
  query: '',
  atDir: null,
  setDraft: () => {},
  loadAtEntries: () => {},
  setQuery: () => {},
  historyList: { local: [], scoped: [], unified: [] },
  cursor: 0,
  setCursor: () => {},
  setHistScope: () => {},
  relativeAgo: () => '',
  setAutoPick: () => {},
  setSessionId: () => {},
  setNotice: () => {},
  commands: COMMANDS,
  hostCommands: [],
  skills: [],
  statusSections: () => [],
  keySheet: REGISTRY.keySheet,
  models: [],
  modelNote: '',
  describeModel: () => 'model',
  faceRef: { current: null },
  targets: [],
  rewindTo: () => {},
  chooseModel: () => {},
  paletteMoved: { current: false },
  submit: () => {},
  dispatchOverlayKey: () => false,
  setVim: () => {},
  setVimNormal: () => {},
}
for (const id of OVERLAY_IDS) {
  const spec = REGISTRY.overlays[id]
  check(`overlay ${id} exists`, spec !== undefined)
  equal(`overlay ${id} id`, spec.id, id)
  check(`overlay ${id} title is a function`, typeof spec.title === 'function')
  check(`overlay ${id} body is a function`, typeof spec.body === 'function')
  check(`overlay ${id} keys are a table`, spec.keys !== null && typeof spec.keys === 'object')
  const title = spec.title(view)
  const body = spec.body(view)
  check(`overlay ${id} resolves a string title`, typeof title === 'string')
  check(`overlay ${id} resolves a body`, body !== null && body !== undefined)
}
equal('unknown overlay title is empty', REGISTRY.overlayTitleFor('nope', view), '')
equal('unknown overlay body is null', REGISTRY.overlayBodyFor('nope', view), null)
check('history overlay owns Enter/Arrow/Escape keys', ['Enter', 'ArrowUp', 'ArrowDown', 'Escape', 'Ctrl+S'].every(key => typeof REGISTRY.overlays.history.keys[key] === 'function'))
check('commands overlay owns Enter/Tab/Arrow keys', ['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'Escape'].every(key => typeof REGISTRY.overlays.commands.keys[key] === 'function'))
check('model overlay owns Enter/Arrow keys', ['Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape'].every(key => typeof REGISTRY.overlays.model.keys[key] === 'function'))
// ←/→ belong to the effort row only while the caret does not: a declined key
// returns false so the composer's own caret movement still happens.
let effortSteps = 0
const fakeKey = { preventDefault() {} }
const declined = REGISTRY.overlays.model.keys.ArrowRight(fakeKey, {
  effortKeysFree: () => false,
  stepEffort: () => { effortSteps += 1 },
})
check('←/→ decline while typed text owns the caret', declined === false && effortSteps === 0)
const accepted = REGISTRY.overlays.model.keys.ArrowRight(fakeKey, {
  effortKeysFree: () => true,
  stepEffort: () => { effortSteps += 1 },
})
check('←/→ step the effort once the caret is out of the way', accepted === true && effortSteps === 1)
let commits = 0
const enterResult = REGISTRY.overlays.model.keys.Enter(fakeKey, {
  models: [], cursor: 0, commitModel: () => { commits += 1 },
})
check('Enter commits the menu selection', enterResult !== false && commits === 1)
const literalOverlayIds = [...SRC.matchAll(/setOverlay\('([a-z]+)'\)/g)].map(match => match[1])
for (const id of new Set(literalOverlayIds)) {
  check(`setOverlay(${id}) resolves in the table`, REGISTRY.overlays[id] !== undefined)
}
check('the old model fallback is gone', !SRC.includes(": t('overlay.model')") && !SRC.includes("overlay === 'rewind' ? t('overlay.rewind') : t('overlay.model')"))

// -------------------------------------------------------------------- keys
const KEYS = REGISTRY.keys
check('key table is non-empty', KEYS.length > 0)
equal('key ids are unique', new Set(KEYS.map(key => key.id)).size, KEYS.length)
for (const key of KEYS) {
  check(`key ${key.id} has surfaces`, Array.isArray(key.surface) && key.surface.length > 0)
  check(`key ${key.id} has when`, typeof key.when === 'function')
  check(`key ${key.id} has run`, typeof key.run === 'function')
}
const ctrlR = KEYS.filter(key => key.code === 'KeyR')
const optP = KEYS.filter(key => key.code === 'KeyP')
equal('Ctrl+R is declared once', ctrlR.length, 1)
equal('Opt+P is declared once', optP.length, 1)
check('Ctrl+R is shared with the shortcut service', ctrlR[0].shortcut !== undefined)
check('Opt+P is shared with the shortcut service', optP[0].shortcut !== undefined)
equal('Ctrl+R shortcut id', ctrlR[0].shortcut.id, 'dsh-cli.history')
equal('Opt+P shortcut id', optP[0].shortcut.id, 'dsh-cli.model')
check('keyboard dispatch helper exists', typeof REGISTRY.dispatchKeys === 'function')
check('the old textarea key chain is gone', !SRC.includes("if ((event.ctrlKey || event.metaKey) && event.code === 'KeyR')"))

// --------------------------------------------------------------- ownership
const gate = REGISTRY.createAliveGate()
let guarded = 0
gate.guard(() => { guarded += 1 })
gate.guard(() => { guarded += 1 })
equal('alive gate runs while mounted', guarded, 2)
gate.dispose()
gate.guard(() => { guarded += 1 })
equal('alive gate blocks after unmount', guarded, 2)
const gate2 = REGISTRY.createAliveGate()
const controller = new AbortController()
gate2.track(controller)
gate2.dispose()
check('alive gate aborts tracked fetches on unmount', controller.signal.aborted === true)

// --------------------------------------------------------------- HUD / cache
let snapshotCalls = 0
const hudFace = {
  getSnapshot() { snapshotCalls += 1; return { running: false } },
  projections: {
    faceOf(key) { return key === 'tokenUsage' ? { totalTokens: 100 } : undefined },
  },
}
const hud = REGISTRY.hudSnapshot(hudFace, [], { cwd: '/a/b' }, key => key, {
  describeModel: () => 'model',
  projectionOf: (face, key) => face.projections.faceOf(key),
  shortNumber: value => String(value),
})
equal('useHud reads the face snapshot once', snapshotCalls, 1)
check('useHud keeps the model readout', hud.left.includes('model'))
check('useHud keeps the turn/step readout', hud.left.some(line => line.startsWith('hud.turns 0 / 0')))
check('useHud keeps the token readout', hud.right.includes('hud.tokens 100'))
// 1.0.5 composer stats: native formulas, null when a value cannot be derived.
equal('stats count turns and steps', [hud.stats.turns, hud.stats.steps], [0, 0])
equal('stats total sums the four billing buckets', hud.stats.totalTokens, 100)
equal('stats cache hit is absent without cache buckets', hud.stats.cacheHit, null)
const usageFace = {
  getSnapshot: () => ({ running: false }),
  projections: { faceOf: key => (key === 'tokenUsage' ? { uncachedInputTokens: 50, outputTokens: 25, cacheReadTokens: 400, cacheWriteTokens: 25 } : undefined) },
}
const hud2 = REGISTRY.hudSnapshot(usageFace, [], null, key => key, {
  describeModel: () => '—', projectionOf: (face, key) => face.projections.faceOf(key), shortNumber: value => String(value),
})
equal('stats total = 50+25+400+25', hud2.stats.totalTokens, 500)
equal('stats cache hit = read / billed input', hud2.stats.cacheHit, 400 / 475)
const tpsEntries = [
  { type: 'event', event: { type: 'step/start', time: 1000, data: { step: 1 } } },
  { type: 'transient', event: { type: 'assistant/delta', time: 1200, data: {} } },
  { type: 'event', event: { type: 'assistant/message', time: 2200, data: { usage: { outputTokens: 100 } } } },
]
const hud3 = REGISTRY.hudSnapshot(usageFace, tpsEntries, null, key => key, {
  describeModel: () => '—', projectionOf: (face, key) => face.projections.faceOf(key), shortNumber: value => String(value),
})
equal('stats tok/s uses the decode window', Math.round(hud3.stats.tps), 100)
check('stats marks a step-start-only rate as estimated', hud3.stats.tpsEstimated === false)
const hud4 = REGISTRY.hudSnapshot(usageFace, [tpsEntries[0], tpsEntries[2]], null, key => key, {
  describeModel: () => '—', projectionOf: (face, key) => face.projections.faceOf(key), shortNumber: value => String(value),
})
equal('without a streamed chunk the rate falls back to the step window', Math.round(hud4.stats.tps), 83)
check('the fallback rate is labelled an estimate', hud4.stats.tpsEstimated === true)

const cache = REGISTRY.createMarkdownCache()
const first = cache.render('mode\u0000text', () => ['parsed'])
const second = cache.render('mode\u0000text', () => ['parsed-again'])
equal('markdown cache returns the parsed value', second, first)
equal('markdown cache reports a hit', cache.hits, 1)
equal('markdown cache reports one miss', cache.misses, 1)

check('the three global sinks are gone', !SRC.includes('PREVIEW_SINK') && !SRC.includes('LOCAL_SINK') && !SRC.includes('NOTICE_SINK'))
check('the panel route table is id -> sink', SRC.includes('const PANEL_SINKS = new Map()'))
check('activePanelId is a recent-activity stack', SRC.includes('const PANEL_STACK = []') && SRC.includes('function deactivatePanel'))
check('the panel context is written from an effect', SRC.includes('CURRENT.cwd = summaryCwd') && !SRC.includes('CURRENT.cwd = summary && summary.cwd'))
check('async work checks the lifetime gate', SRC.includes('if (!life.isAlive()) return'))
check('file preview is aborted on unmount', SRC.includes('sinks.track(new AbortController())'))
check('splitter releases on blur/pointercancel', SRC.includes("window.addEventListener('blur', up)") && SRC.includes("window.addEventListener('pointercancel', up)"))
check('useHud is memoized', SRC.includes('React.useMemo(() => hudSnapshot('))
check('buildRows memo depends on the translator', SRC.includes('buildRows(entries, 600, t)), [entries, viewCleared, t]'))
check('titles memo refreshes on list changes', SRC.includes('useSessionTitles(') && SRC.includes('setTick(value => value + 1)') && SRC.includes('[ids, tick, sessionStore]'))
check('markdown goes through the cache', SRC.includes('markdownCache.render'))
check('session binding is a hook', SRC.includes('useSessionBinding('))
check('draft/history are a hook', SRC.includes('useDraftAndHistory('))
check('overlay host is a hook', SRC.includes('useOverlayHost('))
check('panel state is composed from hooks', SRC.includes('useHud(') && SRC.includes('useAlive('))
check('transcript is a memo component', SRC.includes('function TranscriptView(') && SRC.includes('const Transcript = typeof React.memo === \'function\' ? React.memo(TranscriptView) : TranscriptView'))
check('input bar is a component', SRC.includes('function InputBar('))
// `choosePermission` wrote its optimistic value through a setter that was
// never destructured from the panel API: the Host command succeeded, then the
// handler threw `setPermissionValue is not defined` and the menu stayed open.
// A regex for the destructuring cannot see that. The behaviour lives in
// test/render.mjs now: it clicks the chip, the preset and the model, then checks
// the Host call, the closed menu, the chip label and the transcript line.
check('the composer is three components, not two status lines', SRC.includes('function ComposerBar(') && SRC.includes('function StatusRow(') && !SRC.includes('function HudBar(') && !SRC.includes('function ActivityLine('))
check('pane bar is a component', SRC.includes('function PaneBar(') && SRC.includes('function PaneTabs('))

// ------------------------------------------------------ input/queue shape
check('InputBar owns its value', SRC.includes('React.useState(() => draft.get())') && SRC.includes('draft.attach(setValue)'))
check('draft persistence is debounced', SRC.includes('const DRAFT_DEBOUNCE_MS = 300') && SRC.includes('}, DRAFT_DEBOUNCE_MS)'))
check('clearing a draft removes both storage keys', SRC.includes('localStorage.removeItem(draftKey(sid, pane))') && SRC.includes('localStorage.removeItem(sessionDraftKey(sid))'))
check('submit clears the draft explicitly', SRC.includes('clearDraftForSession(sessionId, text)'))
check('draft clear is broadcast across panels', SRC.includes('DRAFT_CONTROLLERS') && SRC.includes('for (const controller of [...DRAFT_CONTROLLERS])') && SRC.includes('LAST_SUBMITTED'))
check('host queue is a read-only hint', SRC.includes('hostQueueCount') && SRC.includes("input.hostQueue") && SRC.includes("'next-turn'"))
check('local queue does not mirror host pending items', !SRC.includes('pendingItems.map((item, index)') && SRC.includes('queuedRef.current = saved'))
check('queue persists per session', SRC.includes('dsh-cli.queue.${sessionId}'))
check('queue has an expanded list with delete', SRC.includes('dsh-cli-queue-list') && SRC.includes('input.expand') && SRC.includes('input.queueDeleteTitle'))
check('mode switcher is segmented', SRC.includes('MODE_ORDER.map(id => h(\'button\'') && SRC.includes("'aria-pressed': id === current"))
check('the view bar is hidden', SRC.includes('hidden: props.hideTabs || fixedSessionId !== null') && SRC.includes('if (hidden || fixedSessionId !== null) return null'))
// 1.0.27: the mode labels moved out of the control row and now end the status
// line (version, then the labels); the control row keeps only + / permission /
// model.
check('the mode switcher ends the status line', SRC.includes("className: 'dsh-cli-stats-mode'")
  && SRC.includes('dsh-cli-mode-switch') && SRC.includes("className: 'dsh-cli-mode-menu'")
  // S11: the classic v1 preset is the only place that puts the switcher back
  // in the control row; v2 keeps it on the status line.
  && (SRC.match(/className: 'dsh-cli-composer-mode'/g) || []).length === 1
  && SRC.includes("composerStyle === 'v1'")
  && !SRC.includes("className: 'dsh-cli-view-mode'") && !SRC.includes("className: 'dsh-cli-pane-mode'"))
check('the top mode row is gone', !SRC.includes('dsh-cli-view-mode') && !SRC.includes('dsh-cli-pane-mode'))
check('hidden editable targets do not block shortcuts', SRC.includes('isVisibleEditable') && SRC.includes(".dsh-cli-hide-composer") && SRC.includes('offsetParent === null'))
check('status has diagnostic sections', SRC.includes('快捷键注册') && SRC.includes('按键诊断') && SRC.includes('dsh-cli-status-pre') && SRC.includes('KEY_EVENTS') && SRC.includes('SHORTCUT_DIAG'))
check('queue uses local state while running', SRC.includes("if (running) {") && SRC.includes('list.concat({') && SRC.includes("setNotice(t('input.queued'))"))
check('turn end merges the queue', SRC.includes('async function flushQueued()') && SRC.includes("join('"))
check('send now prefers steer', SRC.includes("face.prompt(parts, 'steer')") && !SRC.includes("face.prompt(parts, 'inter" + "rupt')"))
check('send now falls back to cancel + queue', SRC.includes('await face.cancel()') && SRC.includes("face.prompt(parts, 'queue')"))
check('every queue row can send and delete', SRC.includes('sendQueuedItem(item.id)') && SRC.includes('deleteQueued(item.id)'))
check('storage migration clears old drafts and queues', SRC.includes("'dsh-cli.storage.version'") && SRC.includes('STORAGE_VERSION = 2') && SRC.includes("key.startsWith('dsh-cli.draft.')") && SRC.includes("key.startsWith('dsh-cli.queue.')"))
// ------------------------------------------------------- v6.15.3 mode/stream
// ------------------------------------------------------- v6.15.4 scroll/paste
check('scroll restore preserves bottom and ratio', REGISTRY.restoredScrollTop({ pinned: true, top: 0, height: 100, client: 20 }, 200, 20) === 200
  && REGISTRY.restoredScrollTop({ pinned: false, top: 40, height: 100, client: 20 }, 200, 20) === 90)
check('image token parsing', [...REGISTRY.referencedImageIds('a [img#one] b [img#two] [img#one]')].join(',') === 'one,two')
check('paste token parsing', [...REGISTRY.referencedPasteIds('x [pasted #3 +2 lines] y')].join(',') === '3')
check('referenced images filter', REGISTRY.referencedImages([{ id: 'one' }, { id: 'two' }, { id: 'three' }], 'x [img#two]').length === 1)
check('history remote keeps old hits and loading', SRC.includes('setRemoteLoading(true)') && !SRC.includes("setRemoteHits([])\n            return undefined"))
check('initial render is batched', SRC.includes('setRenderLimit(80)') && SRC.includes('renderRows = displayRows.length > renderLimit'))

check('mode merge does not overwrite an empty parent', SRC.includes('storeModes({ ...loadModes(), ...modes })') && SRC.includes('listener()'))
check('native details are block-level', SRC.includes('.dsh-cli-native-think, .dsh-cli-native-tool-result, .dsh-cli-native-output { display: block'))
check('mode is stored per session', SRC.includes('function saveModeForSession') && SRC.includes('modes[sid] = normalizeMode(next)') && SRC.includes("const MODE_STORE = 'dsh-cli.modes'"))
check('legacy mode is consumed once', SRC.includes('function consumeLegacyMode') && SRC.includes("localStorage.removeItem(LEGACY_MODE_KEY)"))
check('mode store notifies both entries', SRC.includes('MODE_LISTENERS') && SRC.includes('storeModes(modes)') && SRC.includes('saveModeForSession(sessionId'))
check('streaming reason is closed by default', SRC.includes("row.streaming === true") && SRC.includes('dsh-cli-pulse') && SRC.includes("open: opened(thinkKey)"))
check('streaming output is folded', SRC.includes("t('native.outputNow')") && SRC.includes('dsh-cli-native-output') && SRC.includes("open: opened(outKey)"))
check('the status row draws no statistics of its own', !SRC.includes('dsh-cli-stat-activity') && !SRC.includes('dsh-cli-stat-usage') && !SRC.includes('dsh-cli-stat-context') && SRC.includes('function StatusRow') && SRC.includes('dsh-cli-hud-version') && SRC.includes('dsh-cli-statline'))
const working = REGISTRY.activityText(12, 3, false)
const waiting = REGISTRY.activityText(23, 3, true)
check('activity text follows running/stall', working.includes('工作中') && working.includes('12s') && working.includes('3/99') && waiting.includes('等待响应') && waiting.includes('23s'))

// ------------------------------------------------------- v6.15.2 history
// 1.0.5: the history overlay is an absolute dialog in .dsh-cli-layer, so its
// own box no longer takes height from the transcript.
check('history outer does not scroll', SRC.includes('.dsh-cli-dialog { position: absolute; inset: 0;') && SRC.includes('display: flex; flex-direction: column'))
check('history list is the only scroller', SRC.includes('overflow-y: auto; overflow-x: hidden') && SRC.includes('.dsh-cli-hist .dsh-cli-matches { max-height: none; overflow: visible; }'))
check('history has one flat list and no preview pane', !SRC.includes('dsh-cli-hist-preview') && !SRC.includes('historyNarrow') && SRC.includes('.dsh-cli-hist-flat .dsh-cli-hist-list { flex: 1 1 auto; min-height: 0;'))
check('the highlighted history row shows the full text inline', SRC.includes('button.dsh-cli-match-active .dsh-cli-hist-text') && SRC.includes('white-space: pre-wrap; overflow: visible; text-overflow: clip;'))
check('history rows are single-line', SRC.includes('dsh-cli-hist-text') && SRC.includes('text-overflow: ellipsis'))

// ---------------------------------------------------- v6.15.1 UI/key rules
check('scroll button threshold', REGISTRY.shouldShowScrollButton({ scrollTop: 0, clientHeight: 100, scrollHeight: 200 }) === true
  && REGISTRY.shouldShowScrollButton({ scrollTop: 100, clientHeight: 100, scrollHeight: 200 }) === false
  && REGISTRY.shouldShowScrollButton({ scrollTop: 77, clientHeight: 100, scrollHeight: 200 }) === false)
const historyWalkSpec = REGISTRY.keys.find(key => key.id === 'historyWalk')
const walkCtx = { overlay: null, sessionId: 's', historyFor: () => ['old'], inputRef: { current: null }, draft: 'line1\nline2' }
const walkEvent = (key, start, end) => ({ key, currentTarget: { value: 'line1\nline2', selectionStart: start, selectionEnd: end } })
check('ArrowUp recalls only at offset 0', historyWalkSpec.when(walkCtx, walkEvent('ArrowUp', 6, 6), 'textarea') === false
  && historyWalkSpec.when(walkCtx, walkEvent('ArrowUp', 0, 0), 'textarea') === true)
check('ArrowDown recalls only at end', historyWalkSpec.when(walkCtx, walkEvent('ArrowDown', 6, 6), 'textarea') === false
  && historyWalkSpec.when(walkCtx, walkEvent('ArrowDown', 11, 11), 'textarea') === true)
check('history ignores a selection', historyWalkSpec.when(walkCtx, walkEvent('ArrowUp', 0, 3), 'textarea') === false)
check('keyup fallback exists', SRC.includes('fallbackShortcutOf') && SRC.includes('LAST_KEYDOWN') && SRC.includes("window.addEventListener('keyup'") && SRC.includes('KEYUP_FALLBACK_COUNT'))
check('view intent is not early-returned', !SRC.includes('if (fixedSessionId !== null) return\n          if (intent.kind'))
check('command palette active has a background', SRC.includes('button.dsh-cli-match-active { background: var(--dcli-surface-2, var(--dsw-alias-bg-layer-2))') && SRC.includes('border-left: 2px solid var(--dsw-alias-brand-primary)'))
check('empty command groups are skipped', SRC.includes('visibleHost.length === 0 ? null') && SRC.includes('visibleSkills.length === 0 ? null'))
check('command cursor is reset on query', SRC.includes("if (overlay === 'commands') setCursor(0)"))

// -------------------------------------------------------- window ownership
check('ownsWindow is exported', typeof REGISTRY.ownsWindow === 'function')
const ownCtx = { panelId: 2, active: () => false, sole: () => true, inputRef: { current: null } }
const rootTarget = id => ({ closest: () => ({ getAttribute: () => String(id) }) })
const pageTarget = { tagName: 'DIV' }
const foreignInput = { tagName: 'INPUT', offsetParent: {}, getBoundingClientRect: () => ({ width: 10, height: 10 }), closest: () => null }
check('ownsWindow claims its own root', REGISTRY.ownsWindow(ownCtx, { target: rootTarget(2) }) === true)
check('ownsWindow refuses another panel root', REGISTRY.ownsWindow(ownCtx, { target: rootTarget(1) }) === false)
check('ownsWindow refuses a foreign input even for the sole panel', REGISTRY.ownsWindow(ownCtx, { target: foreignInput }) === false)
check('ownsWindow uses the sole panel on the page', REGISTRY.ownsWindow(ownCtx, { target: pageTarget }) === true)
const hiddenInput = { tagName: 'TEXTAREA', offsetParent: null, getBoundingClientRect: () => ({ width: 0, height: 0 }), closest: () => null }
const hiddenComposer = { tagName: 'TEXTAREA', offsetParent: {}, getBoundingClientRect: () => ({ width: 10, height: 10 }), closest: selector => (String(selector).includes('dsh-cli-hide-composer') ? {} : null) }
check('ownsWindow ignores a hidden host composer', REGISTRY.ownsWindow(ownCtx, { target: hiddenInput }) === true)
check('ownsWindow ignores a composer inside dsh-cli-hide-composer', REGISTRY.ownsWindow(ownCtx, { target: hiddenComposer }) === true)
check('isVisibleEditable distinguishes visible and hidden', REGISTRY.isVisibleEditable(foreignInput) === true && REGISTRY.isVisibleEditable(hiddenInput) === false)
check('ownsWindow refuses a non-active panel when several are mounted', REGISTRY.ownsWindow({ ...ownCtx, sole: () => false }, { target: pageTarget }) === false)
check('ownsWindow accepts the active panel when several are mounted', REGISTRY.ownsWindow({ ...ownCtx, sole: () => false, active: () => true }, { target: pageTarget }) === true)

const historySpec = REGISTRY.keys.find(key => key.id === 'history')
const modelSpec = REGISTRY.keys.find(key => key.id === 'model')
check('history is a window key too', historySpec.surface.includes('window'))
check('model is a window key too', modelSpec.surface.includes('window'))
for (const [name, spec, event] of [
  ['history', historySpec, { ctrlKey: true, code: 'KeyR', target: foreignInput }],
  ['model', modelSpec, { altKey: true, code: 'KeyP', target: foreignInput }],
]) {
  const ctx = { ...ownCtx, inputRef: { current: null } }
  check(`${name} window when refuses a foreign input`, spec.when(ctx, event, 'window') === false)
  check(`${name} window when accepts the sole panel on the page`, spec.when(ctx, { ...event, target: pageTarget }, 'window') === true)
}
const todoSpec = REGISTRY.keys.find(key => key.id === 'todos')
check('Ctrl+T window when refuses a foreign input', todoSpec.when(ownCtx, { ctrlKey: true, code: 'KeyT', target: foreignInput }, 'window') === false)
check('Ctrl+T window when accepts the sole panel on the page', todoSpec.when(ownCtx, { ctrlKey: true, code: 'KeyT', target: pageTarget }, 'window') === true)
const queueSpec = REGISTRY.keys.find(key => key.id === 'queueNow')
check('Ctrl+Enter window when refuses a foreign input', queueSpec.when(ownCtx, { key: 'Enter', ctrlKey: true, target: foreignInput }, 'window') === false)
check('Ctrl+Enter window when accepts the sole panel on the page', queueSpec.when(ownCtx, { key: 'Enter', ctrlKey: true, target: pageTarget }, 'window') === true)
const overlayEsc = REGISTRY.keys.find(key => key.id === 'overlayEscapeWindow')
check('overlay Escape refuses a foreign input', overlayEsc.when({ ...ownCtx, overlay: 'model' }, { key: 'Escape', target: foreignInput }, 'window') === false)
check('overlay Escape accepts the sole panel on the page', overlayEsc.when({ ...ownCtx, overlay: 'model' }, { key: 'Escape', target: pageTarget }, 'window') === true)
for (const spec of REGISTRY.keys.filter(key => key.surface.includes('window'))) {
  check(`window key ${spec.id} delegates ownership`, spec.when.toString().includes('ownsWindow'))
}
check('mounting activates the panel', SRC.includes('activatePanel(id)') && SRC.includes('return () => deactivatePanel(id)'))
check('shortcut resolve falls back to the only panel', SRC.includes('if (panelMounted === 1) target = PANEL_STACK[0] ?? PANEL_SINKS.keys().next().value'))
check('shortcut resolve passes when no panel is known', SRC.includes("if (!Number.isInteger(target) || target === 0) return { status: 'pass' }"))

// ------------------------------------------------------------- source shape
check('the four tables are file-scope', SRC.includes('var MODES = {')
  && SRC.includes('var COMMAND_SPECS = [')
  && SRC.includes('var OVERLAY_SPECS = {')
  && SRC.includes('var KEY_SPECS = ['))
check('the panel has a single textarea dispatcher', SRC.includes("dispatchKeys(KEY_SPECS, keyContext, event, 'textarea')"))
check('shortcuts are registered from the table', SRC.includes('for (const spec of KEY_SPECS)') && SRC.includes('if (!spec.shortcut) continue'))
check('core exposes the shared cells plus the three view models', Object.keys(CORE).length === 88)

// ---------------------------------------------- native host embed (1.0.21)
const embedKit = { renderFactorySlot: () => null, SessionProvider: () => null }
check('embed fallback: missing kit', CORE.embedFallbackReason(null, 's1', {}) === 'no-kit')
check('embed fallback: missing renderFactorySlot', CORE.embedFallbackReason({ SessionProvider: () => null }, 's1', {}) === 'no-render-factory')
check('embed fallback: missing SessionProvider', CORE.embedFallbackReason({ renderFactorySlot: () => null }, 's1', {}) === 'no-session-provider')
check('embed fallback: missing session or reference', CORE.embedFallbackReason(embedKit, null, {}) === 'no-session'
  && CORE.embedFallbackReason(embedKit, 's1', null) === 'no-reference')
check('embed fallback: a complete kit is accepted', CORE.embedFallbackReason(embedKit, 's1', {}) === '')

const embedLog = []
const embedRegistry = CORE.createEmbedReferenceRegistry(id => {
  embedLog.push(`retain:${id}`)
  return { release: () => embedLog.push(`release:${id}`) }
})
const paneA = {}
const paneB = {}
embedRegistry.acquire('s1', paneA)
check('embed retain: a pane acquires one reference', embedLog.join(',') === 'retain:s1' && embedRegistry.owners('s1') === 1)
embedRegistry.acquire('s1', paneB)
check('embed retain: a move keeps the live reference', embedLog.join(',') === 'retain:s1' && embedRegistry.owners('s1') === 2)
embedRegistry.release('s1', paneA)
check('embed retain: a move releases nothing', embedLog.join(',') === 'retain:s1' && embedRegistry.owners('s1') === 1)
embedRegistry.acquire('s2', paneB)
embedRegistry.release('s1', paneB)
check('embed retain: the new session is retained before the old one is released',
  embedLog.indexOf('retain:s2') >= 0 && embedLog.indexOf('retain:s2') < embedLog.indexOf('release:s1'))
embedRegistry.releaseOwner(paneB)
check('embed retain: pane unmount releases the rest', embedLog.join(',') === 'retain:s1,retain:s2,release:s1,release:s2'
  && embedRegistry.stats().releases === 2)

console.log(`registry assertions: ${passed} passed`)
