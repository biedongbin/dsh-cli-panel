import fs from 'node:fs'
const SRC = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const VERSION_MARKER = /const VERSION = '([^']+)'/.exec(SRC)[1]

const failures = []
function expect(name, condition) {
  if (!condition) failures.push(name)
}

/** Minimal hook runtime: stable state slots by component + hook order, effects after each pass. */
function makeReact() {
  const store = new Map()
  let comp = 'root'
  let index = 0
  let effects = []
  const anchors = []
  const keyHandlers = []
  const changeHandlers = []
  const inputKeyHandlers = []
  const elements = []
  const setState = (k, v) => {
    const prev = store.get(k)
    store.set(k, typeof v === 'function' ? v(prev) : v)
  }
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    Fragment: 'Fragment',
  }
  React.Component = class { constructor(props) { this.props = props } }
  React.Component.prototype.isReactComponent = true
  React.useState = init => {
    const k = comp + '#' + (index++)
    if (!store.has(k)) store.set(k, typeof init === 'function' ? init() : init)
    return [store.get(k), v => setState(k, v)]
  }
  const effectDeps = new Map()
  React.useEffect = (fn, deps) => {
    const k = comp + '#' + (index++)
    if (Array.isArray(deps)) {
      const prev = effectDeps.get(k)
      if (prev !== undefined && prev.length === deps.length && prev.every((value, at) => Object.is(value, deps[at]))) return
      effectDeps.set(k, deps.slice())
    }
    effects.push({ k, fn })
  }
  React.useRef = init => {
    const k = comp + '#' + (index++)
    if (!store.has(k)) store.set(k, { current: init })
    return store.get(k)
  }
  React.useMemo = fn => { index++; return fn() }
  React.useCallback = fn => fn
  React.memo = fn => fn

  const render = node => {
    if (node === null || node === undefined || node === false) return ''
    if (Array.isArray(node)) return node.map(render).join('')
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    const props = { ...(node.props || {}), children: node.children.length === 1 ? node.children[0] : node.children }
    const type = node.type
    if (typeof type === 'function') {
      if (type.prototype && type.prototype.isReactComponent) {
        const instance = new type(props)
        instance.props = props
        if (!instance.state) instance.state = {}
        return render(instance.render())
      }
      const saved = { comp, index }
      comp = type.name || 'anon'
      index = 0
      const out = type(props)
      comp = saved.comp
      index = saved.index
      return render(out)
    }
    elements.push({ type, props, children: node.children })
    if (type === 'a' && node.props && typeof node.props.onClick === 'function') anchors.push(node)
    if (type === 'textarea' && node.props && typeof node.props.onKeyDown === 'function') keyHandlers.push(node)
    if (type === 'input' && node.props && typeof node.props.onChange === 'function') changeHandlers.push(node)
    if (type === 'input' && node.props && typeof node.props.onKeyDown === 'function') inputKeyHandlers.push(node)
    const attrs = []
    for (const [k, v] of Object.entries(props)) {
      if (k === 'children' || v === undefined || v === null || typeof v === 'function') continue
      attrs.push(`${k === 'className' ? 'class' : k}="${String(v).replace(/"/g, '&quot;')}"`)
    }
    return `<${type}${attrs.length ? ' ' + attrs.join(' ') : ''}>${render(props.children)}</${type}>`
  }

  const runEffects = () => {
    const queued = effects
    effects = []
    for (const { fn } of queued) fn()
    return queued.length
  }
  return { React, render, runEffects, anchors, keyHandlers, changeHandlers, inputKeyHandlers, elements }
}

const REMOTE_HITS = [
  { sessionId: 'other-session-1', cwd: '/tmp/other-project', text: '瑜伽 课程排期与教练安排', at: Date.now() - 45000 },
  { sessionId: 'other-session-1', cwd: '/tmp/other-project', text: '与关键字无关的另一条提示词', at: Date.now() - 90000 },
]
globalThis.fetch = async input => {
  const url = String(input)
  if (url.includes('/api/dsh-cli/search')) {
    // Deliberately ignores `q`: the client must narrow the list itself.
    return { ok: true, status: 200, json: async () => ({ ok: true, hits: REMOTE_HITS }) }
  }
  return { ok: true, status: 200, json: async () => ({}) }
}

const ENTRIES = [
  { type: 'event', event: { type: 'user/message', seq: 1, time: Date.now() - 45000, data: { content: [{ type: 'text', text: '把报告整理成表格' }] } } },
  {
    type: 'event',
    event: {
      type: 'assistant/message', seq: 2, time: Date.now() - 40000,
      data: {
        message: {
          content: [{
            type: 'text',
            text: '# 结果概览\n\n| 项 | 数值 |\n| --- | --- |\n| 问诊记录 | 53 份 |\n\n见 /Users/me/report.html 与 https://example.com/x\n\n```html\n<h1>hi</h1>\n```',
          }],
        },
      },
    },
  },
  {
    type: 'event',
    event: {
      type: 'user/message', seq: 2.5,
      data: { source: 'agent.inject', content: [{ type: 'text', text: '<system-reminder>secret</system-reminder>Time sampled while preparing turn 1' }] },
    },
  },
  {
    type: 'event',
    event: {
      type: 'user/message', seq: 2.6,
      data: { content: [{ type: 'text', text: '<system-reminder>hidden</system-reminder>真正的人类指令' }] },
    },
  },
  {
    type: 'event',
    event: {
      type: 'user/message', seq: 2.7,
      data: { content: [{ type: 'text', text: '[SCHEDULE REMINDER BATCH] This is a scheduled message from the user' }] },
    },
  },
  {
    type: 'event',
    event: {
      type: 'assistant/message', seq: 2.8,
      data: {
        message: {
          content: [
            { type: 'reasoning', text: '先看代码再下结论' },
            { type: 'text', text: '看代码：\n\n```js\nconst a = 1\nconsole.log(a)\n```\n' },
          ],
        },
      },
    },
  },
  {
    type: 'event',
    event: {
      type: 'tool/call', seq: 2.9,
      data: { name: 'edit', arguments: JSON.stringify({ file_path: '/tmp/demo.ts', old_string: 'old line', new_string: 'new line one\\nnew line two' }) },
    },
  },
  {
    type: 'event',
    event: {
      type: 'tool/result', seq: 2.95,
      data: { isError: false, message: { content: [{ type: 'text', text: '\u001b[31mred\u001b[0m plain' }] } },
    },
  },
  { type: 'event', event: { type: 'tool/call', seq: 3, data: { name: 'bash', arguments: '{"command":"ls"}' } } },
  { type: 'event', event: { type: 'tool/result', seq: 4, data: { message: { content: [{ type: 'text', text: Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n') }] } } } },
]

function build(mode, options = {}) {
  const { React, render, runEffects, anchors, keyHandlers, changeHandlers, inputKeyHandlers, elements } = makeReact()
  const removedStorage = []
  globalThis.localStorage = {
    getItem: key => {
      const name = String(key)
      if (name.includes('panes')) {
        if (Array.isArray(options.panes)) {
          return JSON.stringify({
            list: options.panes,
            stacked: options.stacked === true,
            weights: Array.isArray(options.weights) ? options.weights : [],
          })
        }
        return JSON.stringify({ list: [{ key: 'main', tabs: ['s1'], active: 's1' }] })
      }
      if (name.includes('tabs')) return JSON.stringify(Array.isArray(options.tabs) ? options.tabs : ['s1'])
      if (name.includes('modes')) return '{}'
      if (name.includes('focus')) return '0'
      if (name.includes('draft') || name.includes('history') || name.includes('stash')) return ''
      return mode
    },
    setItem: () => {},
    removeItem: key => { removedStorage.push(String(key)) },
  }
  globalThis.sessionStorage = { getItem: () => '1', setItem: () => {} }
  // Only the in-column View effect touches the DOM; that is all we need.
  globalThis.document = { body: { classList: { add() {}, remove() {} } } }
  let captured = null
  globalThis.window = { __ModuleLoader__: { load: m => { captured = m } }, addEventListener: () => {}, removeEventListener: () => {} }
  new Function(SRC)()

  const calls = []
  const main = []
  const view = []
  const cancels = []
  const prompts = []
  let liveEntries = (Array.isArray(options.entries) ? options.entries : ENTRIES).slice()
  const pendingSubmissions = []
  let running = options.running === true
  const entryListeners = new Set()
  const notify = () => { for (const listener of [...entryListeners]) listener() }
  const face = {
    cancel: async () => { cancels.push(Date.now()); return { ok: true } },
    command: async () => ({ ok: true, value: { matched: true } }),
    prompt: async (parts, promptMode) => {
      const text = (parts || []).filter(part => part && part.type === 'text').map(part => part.text).join(' ')
      prompts.push({ text, mode: promptMode })
      if (promptMode === 'steer' && options.steerFails === true) return { ok: false, error: { code: 'session/steer-unsupported', message: 'steer not supported' } }
      if (promptMode === 'queue') {
        pendingSubmissions.push({ text })
      }
      notify()
      return { ok: true }
    },
    rename: async () => ({ ok: true }),
    getSnapshot: () => ({ running, pendingSubmissions: pendingSubmissions.slice() }),
    projections: {
      faceOf: key => ({
        getSnapshot: () => {
          if (key === 'modelSelection') return { lastUsed: { provider: 'magpie', model: 'flash' }, pending: null }
          if (key === 'tokenUsage') return { uncachedInputTokens: 1234, outputTokens: 5678, cacheReadTokens: 9012, cacheWriteTokens: 0 }
          if (key === 'contextPressure') return { pressureTokens: 20480, projectedTokens: 22528, contextWindow: 131072 }
          if (key === 'contextBreakdown') return { systemTokens: 1200, toolsTokens: 3400, messageTokens: 15880 }
          if (key === 'plan') return { active: true, pending: false }
          return undefined
        },
      }),
    },
  }
  const ready = () => ({
    then(cb) {
      cb({
        session: face,
        eventSource: {
          getSnapshot: () => ({ entries: liveEntries, pendingSubmissions: pendingSubmissions.slice() }),
          subscribe: listener => {
            entryListeners.add(listener)
            return () => entryListeners.delete(listener)
          },
        },
      })
      return { catch() {} }
    },
  })
  const ctx = {
    get: name => ({
      locale: { register: () => {}, bind: () => k => k },
      shortcuts: options.shortcuts === 'throw'
        ? { register: () => { throw new Error('shortcut service rejected registration') } }
        : options.shortcuts === 'missing' ? undefined : { register: () => () => {} },
      layout: { selectPanel: () => {} },
      remote: { session: { modelCatalog: async () => ({ ok: true, value: { groups: [] } }), create: async () => ({ ok: true, value: { sessionId: 's1' } }) } },
      sidebarRight: {
        openResource: address => calls.push('resource:' + address),
        openTab: (kind, options2) => calls.push('tab:' + kind + ':' + (options2 && options2.params && options2.params.url)),
      },
      sessions: {
        list: {
          getSnapshot: () => {
            const extra = Array.isArray(options.extraSessions) ? options.extraSessions : []
            const byId = { s1: { id: 's1', displayTitle: '演示会话', cwd: '/tmp/demo', updatedAt: Date.now() } }
            for (const id of extra) byId[id] = { id, displayTitle: `演示 ${id}`, cwd: '/tmp/demo', updatedAt: Date.now() }
            return { ids: ['s1', ...extra], byId }
          },
          subscribe: () => () => {},
        },
        retain: () => ({ ready: ready(), release: () => {} }),
        fork: async () => 's2',
      },
    }[name]),
    effect: fn => fn(),
    slots: {
      inject: (n, cb) => cb(),
      register: (opts, comp2) => {
        if (opts.name === 'main') main.push(comp2)
        if (opts.name === 'conversation.view') view.push(comp2)
        return () => {}
      },
    },
  }
  const mod = captured.factory(n => { if (n === 'react') return React; throw new Error('require ' + n) })
  mod.apply(ctx)

  let html = ''
  let element = null
  for (let pass = 0; pass < 4; pass += 1) {
    element = React.createElement(main[0], {})
    html = render(element)
    const ran = runEffects()
    if (ran === 0 && pass > 0) break
  }
  // The View variant must render a transcript immediately from its sessionId prop.
  let viewHtml = ''
  if (view.length > 0) {
    const saved = globalThis.localStorage
    globalThis.localStorage = { getItem: () => 'cards', setItem: () => {} }
    viewHtml = render(React.createElement(view[0], { sessionId: 's1' }))
    globalThis.localStorage = saved
  }
  // A user interaction updates the hook store; re-rendering is how the harness
  // observes it (there is no DOM to diff).
  const rerender = () => {
    keyHandlers.length = 0
    anchors.length = 0
    changeHandlers.length = 0
    inputKeyHandlers.length = 0
    elements.length = 0
    element = React.createElement(main[0], {})
    html = render(element)
    runEffects()
    return html
  }
  // Deliver a durable log event the way the Host would (a queued prompt becomes a
  // user message when its turn starts), then re-render.
  const pushEntry = entry => {
    liveEntries = liveEntries.concat([entry])
    const text = entry && entry.event && entry.event.type === 'user/message'
      ? (entry.event.data && entry.event.data.content && entry.event.data.content[0] && entry.event.data.content[0].text)
      : ''
    const at = text ? pendingSubmissions.findIndex(item => item.text === text) : -1
    if (at >= 0) pendingSubmissions.splice(at, 1)
    notify()
    // One pass renders the new transcript, the second shows state an effect
    // updated in response to it (React would schedule that render itself).
    rerender()
    return rerender()
  }
  return {
    getHtml: () => html,
    getViewHtml: () => viewHtml,
    getKeyHandlers: () => keyHandlers,
    getChangeHandlers: () => changeHandlers,
    getInputKeyHandlers: () => inputKeyHandlers,
    getElements: () => elements,
    getPrompts: () => prompts,
    removedStorage,
    setRunning: value => { running = value === true; notify() },
    pushEntry,
    rerender,
    calls,
    anchors,
    cancels,
    face,
  }
}

function collectLinks(node, out) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach(item => collectLinks(item, out)); return out }
  if (node.type === 'a' && node.props && typeof node.props.onClick === 'function') out.push(node)
  const kids = node.children
  if (Array.isArray(kids)) kids.forEach(child => collectLinks(child, out))
  else collectLinks(kids, out)
  return out
}

/** Press Escape twice with the panel-local handler; returns the cancel count. */
function pressEscTwice(built) {
  const handler = built.getKeyHandlers()[0] && built.getKeyHandlers()[0].props.onKeyDown
  if (!handler) return 0
  const fake = () => ({ key: 'Escape', preventDefault() {}, nativeEvent: {} })
  const before = built.cancels.length
  handler(fake())
  handler(fake())
  return built.cancels.length - before
}

const results = {}
for (const mode of ['log', 'cards', 'native']) {
  const built = build(mode, { running: mode === 'native' })
  const html = built.getHtml()
  const count = re => (html.match(re) || []).length
  const bare = String(html).replace(/<style[\s\S]*?<\/style>/g, '')
  const metrics = ({
    noReminder: !html.includes('system-reminder'),
    noSynthetic: !html.includes('Time sampled'),
    noSchedule: !html.includes('SCHEDULE REMINDER BATCH'),
    codeCopy: (html.match(/class="dsh-cli-more dsh-cli-pre-copy"/g) || []).length,
    nativeCodeCopy: (html.match(/class="dsh-cli-native-code-copy"/g) || []).length,
    userBubble: (html.match(/class="dsh-cli-native-user"/g) || []).length,
    nativeTool: (html.match(/class="dsh-cli-native-tool"/g) || []).length,
    nativeThink: (html.match(/class="dsh-cli-native-think"/g) || []).length,
    terminalPrefix: /⏺|⎿/.test(bare),
    dots: (html.match(/dsh-cli-dot\b/g) || []).length,
    ansi: /class="ansi-red"/.test(bare),
    diffNums: (html.match(/dsh-cli-diff-n/g) || []).length,
    rows: count(/class="dsh-cli-row/g),
    cards: count(/class="dsh-cli-card/g),
    table: count(/<table/g),
    pre: count(/<pre/g),
    details: count(/<details/g),
    iframe: count(/<iframe/g),
    anchors: count(/<a /g),
    prompt: html.includes('❯'),
    markdownHeading: html.includes('dsh-cli-h'),
    bytes: html.length,
  })
  results[mode] = metrics
  console.log(mode.padEnd(6), JSON.stringify(metrics))
  built.anchors.forEach(link => link.props.onClick({ preventDefault() {} }))
  const cancels = pressEscTwice(built)
  console.log(mode.padEnd(6), 'esc-esc', JSON.stringify({ cancelCalls: cancels }))
  results[mode].cancelCalls = cancels
  console.log(mode.padEnd(6), 'clicks:', JSON.stringify([...new Set(built.calls)]))
  fs.writeFileSync(`/tmp/dsh-cli-harness-${mode}.html`, `<!doctype html><meta charset="utf-8"><body style="margin:0;height:800px">${html}</body>`)
}

// --- interactions ---------------------------------------------------------
// `\` + Enter breaks the line instead of sending.
const backslash = build('log')
let backslashPrevented = false
backslash.getKeyHandlers()[0].props.onKeyDown({
  key: 'Enter',
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  nativeEvent: {},
  currentTarget: { value: '第一行\\', selectionStart: 4, selectionEnd: 4, setSelectionRange() {} },
  preventDefault() { backslashPrevented = true },
})
const afterBackslash = backslash.rerender()
const backslashBroken = backslashPrevented && afterBackslash.includes('第一行\n')

// `?` opens the read-only key sheet on an empty draft and closes on the next `?`.
const sheet = build('log')
let sheetPrevented = false
sheet.getKeyHandlers()[0].props.onKeyDown({
  key: '?',
  nativeEvent: {},
  preventDefault() { sheetPrevented = true },
})
const sheetHtml = sheet.rerender()
const sheetOpen = sheetHtml.includes('class="dsh-cli-keys"')
sheet.getKeyHandlers()[0].props.onKeyDown({ key: '?', nativeEvent: {}, preventDefault() {} })
const sheetClosed = !sheet.rerender().includes('class="dsh-cli-keys"')

// Type a slash command the way a user does (palette opens, Enter runs it) and
// return the HTML after the command's state settled.
function runCommand(built, line) {
  const textarea = built.getKeyHandlers()[0]
  textarea.props.onChange({ target: { value: line, style: {}, scrollHeight: 20 } })
  built.rerender()
  const node = built.getKeyHandlers()[0]
  node.props.onKeyDown({
    key: 'Enter',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    nativeEvent: {},
    currentTarget: { value: line, selectionStart: line.length, selectionEnd: line.length },
    preventDefault() {},
  })
  return built.rerender()
}

// `/status` is a sectioned panel, not a few lines in the transcript.
const statusBuilt = build('log')
const statusHtml = runCommand(statusBuilt, '/status')
const statusSections = (statusHtml.match(/class="dsh-cli-status-section"/g) || []).length
if (statusSections !== 7) expect('status must render seven sections', false)
if (!statusHtml.includes('status.notExposed')) expect('status must mark values the host does not expose', false)
if (!statusHtml.includes('快捷键注册') || !statusHtml.includes('按键诊断')) expect('status must show shortcut and key diagnostics', false)
if (!statusHtml.includes('dsh-cli-status-pre')) expect('status diagnostics must use a pre block', false)
if (!statusHtml.includes('HISTORY_SHORTCUT') || !statusHtml.includes('MODEL_SHORTCUT')) expect('status must list both shortcut registrations', false)

if (process.env.STATUS_SHOTS === '1') {
  const writeShot = (name, html) => fs.writeFileSync(`/tmp/${name}.html`,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff"><div style="width:900px;height:900px">${html}</div></body>`)
  writeShot('dsh-status-normal', statusHtml)
  const failBuilt = build('log', { shortcuts: 'throw' })
  const failHtml = runCommand(failBuilt, '/status')
  if (!failHtml.includes('rejected')) expect('a failing shortcut service must show rejected in /status', false)
  writeShot('dsh-status-fail', failHtml)
}

// `/help` is grouped and names the unimplemented shell mode.
const helpBuilt = build('log')
const helpHtml = runCommand(helpBuilt, '/help')
if (!helpHtml.includes('help.group.session')) expect('/help must group the session commands', false)
if (!helpHtml.includes('help.group.diag')) expect('/help must group the diagnostics commands', false)
if (!helpHtml.includes('help.missingShell')) expect('/help must say that ! shell mode is not implemented', false)

// `/focus` keeps the last prompt and its answer only.
const focusBuilt = build('native')
const focusHtml = runCommand(focusBuilt, '/focus')
if (focusHtml.includes('class="dsh-cli-native-tool"')) expect('/focus must hide tool cards', false)
if (!focusHtml.includes('真正的人类指令')) expect('/focus must keep the last prompt', false)
if (focusHtml.includes('把报告整理成表格')) expect('/focus must hide older prompts', false)

// `/usage`, `/context` and `/diff` read the real projection keys.
const usageHtml = runCommand(build('log'), '/usage')
if (!usageHtml.includes('uncachedInputTokens')) expect('/usage must list provider usage', false)
if (!usageHtml.includes('cmd.noCost')) expect('/usage must say that cost is absent', false)
const contextHtml = runCommand(build('log'), '/context')
if (!contextHtml.includes('projected')) expect('/context must list the projected occupancy', false)
// Cards mode renders meta rows one by one (log mode folds them into a collapsed
// process group), so it is the mode where the /diff listing is visible.
const diffHtml = runCommand(build('cards'), '/diff')
if (!diffHtml.includes('cmd.diffHeader')) expect('/diff must print its edit count', false)
if (!diffHtml.includes('class="dsh-cli-row edit')) expect('/diff must reuse the edit row model', false)
if (!diffHtml.includes('row.expand')) expect('/diff rows must stay expandable', false)

// `/branch` forks at the end, switches the pane to the child and echoes the
// Claude Code wording. The fork resolves asynchronously, so let it settle.
const branchBuilt = build('log')
runCommand(branchBuilt, '/branch')
await new Promise(resolve => setTimeout(resolve, 20))
branchBuilt.rerender()
const branchHtml = branchBuilt.rerender()
if (!branchHtml.includes('cmd.branchDone')) expect('/branch must echo the branch result', false)

// F4: Ctrl+R narrows the Host hits by the typed keyword even while the reply is
// stale (the stub ignores `q`), the title counts the rows actually rendered, and
// Enter on a Host row adopts that prompt instead of doing nothing.
const history = build('log')
history.getKeyHandlers()[0].props.onKeyDown({
  key: 'r', code: 'KeyR', ctrlKey: true, metaKey: false, altKey: false,
  nativeEvent: {}, preventDefault() {},
})
history.rerender()
await new Promise(resolve => setTimeout(resolve, 260))
history.rerender()
const filterInput = history.getChangeHandlers().find(node => node.props.className === 'dsh-cli-search')
if (filterInput === undefined) {
  expect('Ctrl+R must render its filter input', false)
} else {
  filterInput.props.onChange({ target: { value: '瑜伽' } })
  history.rerender()
  await new Promise(resolve => setTimeout(resolve, 260))
  const historyHtml = history.rerender()
  const hostRows = (historyHtml.match(/class="dsh-cli-hist-time"/g) || []).length
  if (!historyHtml.includes('瑜伽 课程排期')) expect('Ctrl+R must keep the matching host prompt', false)
  if (historyHtml.includes('与关键字无关的另一条提示词')) expect('Ctrl+R must drop host hits without the keyword', false)
  if (!historyHtml.includes('overlay.history · 1')) expect('the history title must count the rendered rows', false)
  if (hostRows !== 1) expect('the history list must render exactly the filtered host row', false)
  const historyEnter = history.getInputKeyHandlers().find(node => node.props.className === 'dsh-cli-search')
  if (historyEnter === undefined) {
    expect('the Ctrl+R filter must be key-addressable', false)
  } else {
    historyEnter.props.onKeyDown({ key: 'Enter', preventDefault() {} })
    const adopted = history.rerender()
    if (!adopted.includes('value="瑜伽 课程排期与教练安排"')) expect('Enter on a Host row must adopt the prompt', false)
    if (adopted.includes('class="dsh-cli-hist"')) expect('Enter must close the history overlay', false)
  }
}

// H3: /resume opens the session list in place, and Esc closes it again.
const resume = build('log')
const resumeHtml = runCommand(resume, '/resume')
const sessionRows = (resumeHtml.match(/class="dsh-cli-session[" ]/g) || []).length
if (sessionRows === 0) expect('/resume must list the sessions', false)
if (!resumeHtml.includes('panel.pick')) expect('/resume must show the picker title', false)
if (resumeHtml.includes('class="dsh-cli-flow"')) expect('/resume must replace the transcript with the picker', false)
if (!resumeHtml.includes(`v${VERSION_MARKER}`)) expect('the picker header must show the build marker', false)
const pickerInput = resume.getInputKeyHandlers().find(node => node.props.className === 'dsh-cli-search')
if (pickerInput === undefined) {
  expect('/resume picker must have a filter input', false)
} else {
  pickerInput.props.onKeyDown({ key: 'Escape', preventDefault() {} })
  const restored = resume.rerender()
  if (restored.includes('class="dsh-cli-session')) expect('Esc must close the /resume picker', false)
  if (!restored.includes('class="dsh-cli-flow"')) expect('Esc must restore the transcript', false)
}

// G1: local queue. While a turn runs, submitted text stays in the dock and
// never calls prompt; when the turn ends, all remaining entries merge into ONE
// prompt separated by a blank line. Per-row send now and delete are local.
const queueRun = build('log', { running: true })
const typeInto = (built, text) => {
  built.getKeyHandlers()[0].props.onChange({ target: { value: text, style: {}, scrollHeight: 20 } })
  built.rerender()
  built.getKeyHandlers()[0].props.onKeyDown({
    key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false,
    nativeEvent: {},
    currentTarget: { value: text, selectionStart: text.length, selectionEnd: text.length },
    preventDefault() {},
  })
  return built.rerender()
}
const queuedBlock = html => {
  const match = /<div class="dsh-cli-hint dsh-cli-queued">([\s\S]*?)<\/div>/.exec(html)
  return match === null ? '' : match[1]
}
const queueItems = built => built.getElements().filter(node => node.type === 'div' && node.props.className === 'dsh-cli-queue-item')
const queueButtons = (built, className) => built.getElements().filter(node => node.type === 'button' && node.props.className === className)
typeInto(queueRun, 'QUEUE-A')
let queueHtml = typeInto(queueRun, 'QUEUE-B')
if (!queuedBlock(queueHtml).includes('input.queued 2')) expect('two queued messages must show a 2-entry dock', false)
if (queueRun.getPrompts().length !== 0) expect('running submits must not call the Host prompt', false)
if (queueItems(queueRun).length !== 0) expect('the queue dock must start collapsed', false)
const expandButton = queueButtons(queueRun, 'dsh-cli-queue-toggle')[0]
if (expandButton === undefined) {
  expect('a multi-entry queue must offer expand', false)
} else {
  expandButton.props.onClick()
  queueHtml = queueRun.rerender()
  if (queueItems(queueRun).length !== 2) expect('expanding the queue must list every entry', false)
  if (!queueHtml.includes('QUEUE-A') || !queueHtml.includes('QUEUE-B')) expect('expanded queue must show all texts', false)
}
if (!queueRun.removedStorage.some(key => key.startsWith('dsh-cli.draft.') && key.includes('#'))) expect('submitting must remove the pane draft key', false)
if (!queueRun.removedStorage.some(key => /dsh-cli\.draft\.s1$/.test(key))) expect('submitting must remove the session draft key', false)
const submittedTextarea = queueRun.getElements().find(node => node.type === 'textarea')
if (submittedTextarea !== undefined && submittedTextarea.props.value !== '') expect('submitting must clear the input value', false)
// End the turn: one merged prompt, in order, and the dock clears.
queueRun.setRunning(false)
queueRun.rerender()
await new Promise(resolve => setTimeout(resolve, 20))
queueHtml = queueRun.rerender()
const merged = queueRun.getPrompts().filter(call => call.mode === 'queue')
if (merged.length !== 1) expect('turn end must send the queue as exactly one prompt', false)
if (merged[0].text !== 'QUEUE-A\n\nQUEUE-B') expect('merged prompt must preserve order with a blank line', false)
if (queueHtml.includes('class="dsh-cli-hint dsh-cli-queued"')) expect('the dock must disappear after the merge send', false)

// Per-row send now during a running turn selects steer, sends only that row,
// and leaves the others in order.
const queueRowRun = build('log', { running: true })
typeInto(queueRowRun, 'ROW-1')
typeInto(queueRowRun, 'ROW-2')
typeInto(queueRowRun, 'ROW-3')
const rowToggle = queueButtons(queueRowRun, 'dsh-cli-queue-toggle')[0]
if (rowToggle) { rowToggle.props.onClick(); queueRowRun.rerender() }
const rowSends = queueButtons(queueRowRun, 'dsh-cli-queue-send')
if (rowSends.length !== 3) expect('every queued row must expose send now', false)
if (rowSends.some(node => node.props.disabled === true)) expect('no queued row may be disabled', false)
rowSends[1].props.onClick()
rowSends[1].props.onClick()
await new Promise(resolve => setTimeout(resolve, 20))
queueRowRun.rerender()
const steers = queueRowRun.getPrompts().filter(call => call.mode === 'steer')
if (steers.length !== 1) expect('send now on a queued row must steer once', false)
if (steers[0].text !== 'ROW-2') expect('send now must send only the selected row', false)
const remaining = queueRowRun.getElements().filter(node => node.props && node.props.className === 'dsh-cli-queue-text').map(node => node.children[0])
if (remaining.join('|') !== 'ROW-1|ROW-3') expect('the other queued rows must keep their order', false)

// Delete removes only the local row.
const deletes = queueButtons(queueRowRun, 'dsh-cli-queue-delete')
if (deletes.length !== 2) expect('every queued row must expose delete', false)
deletes[1].props.onClick()
queueRowRun.rerender()
const afterDelete = queueRowRun.getElements().filter(node => node.props && node.props.className === 'dsh-cli-queue-text').map(node => node.children[0])
if (afterDelete.join('|') !== 'ROW-1') expect('delete must remove only the selected row', false)

// If steer is unsupported, cancel the current turn and send the row as queue.
const fallbackRun = build('log', { running: true, steerFails: true })
typeInto(fallbackRun, 'FB-1')
typeInto(fallbackRun, 'FB-2')
const fbToggle = queueButtons(fallbackRun, 'dsh-cli-queue-toggle')[0]
if (fbToggle) { fbToggle.props.onClick(); fallbackRun.rerender() }
const fbSends = queueButtons(fallbackRun, 'dsh-cli-queue-send')
fbSends[1].props.onClick()
await new Promise(resolve => setTimeout(resolve, 20))
const fbHtml = fallbackRun.rerender()
const fbPrompts = fallbackRun.getPrompts()
if (fbPrompts.length !== 2 || fbPrompts[0].mode !== 'steer' || fbPrompts[1].mode !== 'queue') expect('failed steer must fall back to cancel + queue', false)
if (fbPrompts[1].text !== 'FB-2') expect('fallback must send the selected row', false)
if (!fbHtml.includes('input.steerFallback')) expect('fallback must say the previous turn was interrupted', false)
const fbRemaining = fallbackRun.getElements().filter(node => node.props && node.props.className === 'dsh-cli-queue-text').map(node => node.children[0])
if (fbRemaining.join('|') !== 'FB-1') expect('fallback must leave the other rows queued', false)

// A three-entry queue is fully expandable and each row is actionable.
const queueThree = build('log', { running: true })
typeInto(queueThree, 'THREE-1')
typeInto(queueThree, 'THREE-2')
let threeHtml = typeInto(queueThree, 'THREE-3')
if (!queuedBlock(threeHtml).includes('input.queued 3')) expect('three queued messages must show a 3-entry dock', false)
const threeToggle = queueButtons(queueThree, 'dsh-cli-queue-toggle')[0]
if (threeToggle === undefined) {
  expect('a three-entry queue must offer expand', false)
} else {
  threeToggle.props.onClick()
  threeHtml = queueThree.rerender()
  if (queueItems(queueThree).length !== 3) expect('expanding a three-entry queue must render three rows', false)
  for (const text of ['THREE-1', 'THREE-2', 'THREE-3']) {
    if (!threeHtml.includes(text)) expect('the expanded three-entry queue must show every text', false)
  }
  if (queueButtons(queueThree, 'dsh-cli-queue-send').length !== 3) expect('each queued row must expose a send button', false)
  if (queueButtons(queueThree, 'dsh-cli-queue-delete').length !== 3) expect('each queued row must expose delete', false)
}

// H3 parity: a complete command name runs on the first Enter; a prefix, or a
// highlight the user moved with arrows, still completes into the draft.
const prefixRun = build('log')
prefixRun.getKeyHandlers()[0].props.onChange({ target: { value: '/res', style: {}, scrollHeight: 20 } })
prefixRun.rerender()
prefixRun.getKeyHandlers()[0].props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
const prefixHtml = prefixRun.rerender()
if (!prefixHtml.includes('value="/resume "')) expect('a command prefix must complete into the draft, not run', false)
if (prefixHtml.includes('class="dsh-cli-pick"')) expect('a prefix must not run /resume', false)
const movedRun = build('log')
movedRun.getKeyHandlers()[0].props.onChange({ target: { value: '/resume', style: {}, scrollHeight: 20 } })
movedRun.rerender()
movedRun.getKeyHandlers()[0].props.onKeyDown({ key: 'ArrowDown', nativeEvent: {}, preventDefault() {} })
movedRun.getKeyHandlers()[0].props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
const movedHtml = movedRun.rerender()
if (movedHtml.includes('class="dsh-cli-pick"')) expect('moving the palette highlight must not execute the command', false)
if (!movedHtml.includes('value="/resume "')) expect('a moved highlight must complete the entry into the draft', false)

// H1: a session dropped on pane content must be delegated to the pane wrapper,
// which splits once and knows the edge. The panel root used to split as well, so
// one drop produced two panes (1 -> 3) and the same session appeared twice.
const splitRun = build('log')
splitRun.rerender()
const paneNode = splitRun.getElements().find(node => node.type === 'div' && String(node.props.className || '') === 'dsh-cli-pane')
const rootNode = splitRun.getElements().find(node => node.type === 'div' && String(node.props.className || '') === 'dsh-cli-root')
if (paneNode === undefined || rootNode === undefined) {
  expect('the split test needs one pane and one panel root', false)
} else {
  const paneCount = html => (html.match(/class="dsh-cli-pane"/g) || []).length
  const drop = closest => ({
    defaultPrevented: false,
    dataTransfer: { getData: kind => (kind === 'text/dsh-session' ? 's1' : ''), types: ['text/dsh-session'] },
    currentTarget: { closest },
    preventDefault() {},
    stopPropagation() {},
  })
  const beforePanes = paneCount(splitRun.getHtml())
  rootNode.props.onDrop(drop(() => paneNode))
  splitRun.rerender()
  if (paneCount(splitRun.getHtml()) !== beforePanes) {
    expect('a drop on pane content must not split from the panel root as well', false)
  }
  rootNode.props.onDrop(drop(() => null))
  splitRun.rerender()
  if (paneCount(splitRun.getHtml()) !== beforePanes + 1) {
    expect('a drop outside a pane must still split exactly once', false)
  }
  const copies = (splitRun.getHtml().match(/title="s1"/g) || []).length
  if (copies !== 1) expect('the same session must not appear in two panes', false)
}

// H1c: two panes in row mode share the free space (no wrap, no -column) and keep
// the [A][splitter][B] order; a right-edge drop stays side-by-side and appends,
// a bottom-edge drop switches to the stacked class. This is the layout the real
// drag produced as two half-width stacked panes.
const rowRun = build('log', {
  panes: [
    { key: 'main', tabs: ['s1'], active: 's1' },
    { key: 'k2', tabs: ['s2'], active: 's2' },
  ],
  tabs: ['s1', 's2'],
  extraSessions: ['s2'],
  stacked: false,
})
const rowHtml = rowRun.rerender()
if (/class="dsh-cli-panes dsh-cli-panes-column"/.test(rowHtml)) expect('a row split must not carry the column class', false)
const rowPanes = rowRun.getElements().filter(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
if (rowPanes.length !== 2) expect('the row split must render two panes', false)
else {
  const flexes = rowPanes.map(node => node.props.style && node.props.style.flex)
  if (flexes[0] !== flexes[1]) expect('two panes must start with equal weights', false)
  if (!String(flexes[0]).startsWith('0.5 ')) expect('two panes must share the free space 50/50', false)
}
const firstPaneAt = rowHtml.indexOf('class="dsh-cli-pane"')
const splitterAt = rowHtml.indexOf('class="dsh-cli-pane-splitter"')
const secondPaneAt = rowHtml.indexOf('class="dsh-cli-pane"', firstPaneAt + 10)
if (!(firstPaneAt >= 0 && splitterAt > firstPaneAt && secondPaneAt > splitterAt)) {
  expect('the panes must render as [A][splitter][B]', false)
}

const dropOnPane = (built, id, side) => {
  const paneNode = built.getElements().find(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
  if (!paneNode || typeof paneNode.props.onDrop !== 'function') return false
  paneNode.props.onDrop({
    clientX: 900,
    clientY: 300,
    dataTransfer: { getData: kind => (kind === 'text/dsh-session' ? id : ''), types: ['text/dsh-session'] },
    currentTarget: {
      dataset: { dropSide: side },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600 }),
    },
    preventDefault() {},
    stopPropagation() {},
  })
  built.rerender()
  return true
}
const rightRun = build('log', { tabs: ['s1', 's2'], extraSessions: ['s2'] })
dropOnPane(rightRun, 's2', 'right')
const rightHtml = rightRun.getHtml()
if (/class="dsh-cli-panes dsh-cli-panes-column"/.test(rightHtml)) expect('a right-edge drop must stay side-by-side', false)
if ((rightHtml.match(/class="dsh-cli-pane"/g) || []).length !== 2) expect('a right-edge drop must create one pane', false)
if (!(rightHtml.indexOf('title="s1"') < rightHtml.indexOf('title="s2"'))) expect('a right-edge drop must append the new pane', false)
const rightPanes = rightRun.getElements().filter(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
if (rightPanes.length === 2 && rightPanes[0].props.style.flex !== rightPanes[1].props.style.flex) {
  expect('a split must reset weights to an even share', false)
}

const bottomRun = build('log', { tabs: ['s1', 's2'], extraSessions: ['s2'] })
dropOnPane(bottomRun, 's2', 'bottom')
const bottomHtml = bottomRun.getHtml()
if (!/class="dsh-cli-panes dsh-cli-panes-column"/.test(bottomHtml)) expect('a bottom-edge drop must stack the panes', false)
if ((bottomHtml.match(/class="dsh-cli-pane"/g) || []).length !== 2) expect('a bottom-edge drop must create one pane', false)

// Split ratios survive a reload: the persisted weights drive the flex factors,
// and a stale vector falls back to an even split instead of distorting the panes.
const seededRun = build('log', {
  panes: [
    { key: 'main', tabs: ['s1'], active: 's1' },
    { key: 'k2', tabs: ['s2'], active: 's2' },
  ],
  tabs: ['s1', 's2'],
  extraSessions: ['s2'],
  stacked: false,
  weights: [0.55, 0.45],
})
seededRun.rerender()
const seededPanes = seededRun.getElements().filter(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
if (seededPanes.length !== 2) expect('the seeded layout must restore two panes', false)
else if (seededPanes[0].props.style.flex !== '0.55 1 0px' || seededPanes[1].props.style.flex !== '0.45 1 0px') {
  expect('persisted split weights must drive the pane flex factors', false)
}
const staleRun = build('log', {
  panes: [
    { key: 'main', tabs: ['s1'], active: 's1' },
    { key: 'k2', tabs: ['s2'], active: 's2' },
  ],
  tabs: ['s1', 's2'],
  extraSessions: ['s2'],
  stacked: false,
  weights: [0.9],
})
staleRun.rerender()
const stalePanes = staleRun.getElements().filter(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
if (stalePanes.length === 2 && stalePanes[0].props.style.flex !== '0.5 1 0px') {
  expect('a weight vector with the wrong length must fall back to equal shares', false)
}

// A queued message that is not sent must survive the turn boundary. The panel
// declares `cleanText` before the queue branch (the TDZ regression this rounds
// out), so guard the source order as well.
const submitStart = SRC.indexOf('async function submit(override)')
const submitEnd = SRC.indexOf('function loadAtEntries', submitStart)
const submitBody = submitStart >= 0 && submitEnd > submitStart ? SRC.slice(submitStart, submitEnd) : ''
const tdzOrder = (() => {
  const sendAt = submitBody.indexOf("await face.prompt(parts, 'queue')")
  const declAt = submitBody.indexOf('const cleanText')
  return sendAt >= 0 && declAt >= 0 && declAt < sendAt
})()

// --- assertions -----------------------------------------------------------
if (results.log.cards !== 0) expect('log must not render cards', false)
if (results.cards.cards === 0) expect('cards mode must render cards', false)
if (!results.cards.ansi) expect('cards mode must render a coloured span', false)
if (results.cards.diffNums === 0) expect('diff numbers missing', false)
if (results.log.rows === 0) expect('log rows missing', false)
if (results.cards.iframe !== 1) expect('iframe card missing', false)
if (results.cards.anchors === 0) expect('anchors missing', false)
if (/undefined<\/span>/.test(fs.readFileSync('/tmp/dsh-cli-harness-cards.html', 'utf8'))) expect('literal undefined rendered', false)

// native mode (the default): a chat surface, not a terminal.
if (results.native.userBubble === 0) expect('native must render one right-aligned user bubble', false)
if (results.native.nativeCodeCopy === 0) expect('native code block must carry a copy button', false)
if (results.native.table === 0) expect('native must render the markdown table as <table>', false)
if (results.native.nativeTool === 0) expect('native must render tool calls as compact cards', false)
if (results.native.terminalPrefix) expect('native must not render ⏺ / ⎿ terminal prefixes', false)
if (results.native.details === 0) expect('native tool output must be a collapsible <details>', false)
if (results.native.nativeThink === 0) expect('native must fold reasoning into <details>', false)
if (results.native.iframe !== 1) expect('native keeps the html preview block', false)

// The same buildRows model feeds all three modes: every content token survives
// the switch, and the user prompt appears exactly once per mode.
const PARITY = ['把报告整理成表格', '结果概览', '问诊记录', 'report.html', 'const a = 1']
const parityHtml = {}
for (const mode of ['log', 'cards', 'native']) {
  parityHtml[mode] = fs.readFileSync(`/tmp/dsh-cli-harness-${mode}.html`, 'utf8')
}
for (const token of PARITY) {
  for (const mode of ['log', 'cards', 'native']) {
    if (!parityHtml[mode].includes(token)) expect(`native/log/cards parity: ${token} missing from ${mode}`, false)
  }
}
for (const mode of ['log', 'cards', 'native']) {
  const occurrences = parityHtml[mode].split('把报告整理成表格').length - 1
  if (occurrences !== 1) expect(`user prompt must appear once in ${mode}`, false)
}
if (!parityHtml.log.includes(`v${VERSION_MARKER}`)) expect('the HUD must always carry the build marker', false)
if (parityHtml.log.includes('class="dsh-cli-bar"')) expect('the bar must stay hidden in panes, so the marker must not rely on it', false)
if (!parityHtml.log.includes('❯ 把报告整理成表格')) expect('log keeps the ❯ prompt prefix', false)
if (parityHtml.native.includes('❯ 把报告整理成表格')) expect('native drops the ❯ prompt prefix', false)
// Tool calls survive too: log folds them into one collapsed process group, the
// other two modes render them as rows/cards.
if (!parityHtml.log.includes('row.steps')) expect('log folds the tool burst into one group', false)
if (!parityHtml.cards.includes('bash')) expect('cards must show the tool call', false)
if (!parityHtml.native.includes('bash')) expect('native must show the tool call', false)
if (!parityHtml.native.includes('/tmp/demo.ts')) expect('native edit card must name the file', false)

// Escape semantics: double Escape cancels only a running turn.
if (results.native.cancelCalls !== 1) expect('double Escape must cancel a running turn exactly once', false)
if (results.cards.cancelCalls !== 0) expect('double Escape must not cancel an idle session', false)
if (results.log.cancelCalls !== 0) expect('double Escape must not cancel an idle session', false)

// Input interactions.
if (!backslashBroken) expect('backslash + Enter must break the line, not send', false)
if (!(sheetPrevented && sheetOpen && sheetClosed)) expect('? must open and close the shortcut sheet', false)
if (!tdzOrder) expect('cleanText must be declared before the queue branch (TDZ)', false)

if (failures.length > 0) {
  console.error('render assertions failed:', failures.join(', '))
  process.exit(1)
}
console.log('render assertions: ok')
