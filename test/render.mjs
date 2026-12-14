import fs from 'node:fs'
const SRC = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const VERSION_MARKER = /const VERSION = '([^']+)'/.exec(SRC)[1]

const failures = []
let assertions = 0
function expect(name, condition) {
  assertions += 1
  if (!condition) failures.push(name)
}

/**
 * Minimal hook runtime: stable state slots by component + hook order, effects
 * after each pass.
 *
 * `deferUpdates` is the one place this runtime must not be simpler than React:
 * React never runs a state updater inside the event handler. It queues the
 * updater and runs it during the next render, long after
 * `event.currentTarget` was set back to null. The default (immediate) mode is
 * kept for the older tests; a test that exercises a DOM handler must build
 * with `deferUpdates` and flush, or it cannot see that contract at all.
 */
function makeReact(options = {}) {
  const store = new Map()
  let comp = 'root'
  let index = 0
  let effects = []
  const anchors = []
  const keyHandlers = []
  const changeHandlers = []
  const inputKeyHandlers = []
  const elements = []
  const deferUpdates = options.deferUpdates === true
  const queued = []
  const apply = (k, v) => {
    const prev = store.get(k)
    store.set(k, typeof v === 'function' ? v(prev) : v)
  }
  const setState = (k, v) => {
    if (deferUpdates) {
      queued.push([k, v])
      return
    }
    apply(k, v)
  }
  /** Run every queued updater, in dispatch order, the way a render pass would. */
  const flush = () => {
    let applied = 0
    try {
      while (queued.length > 0) {
        const [k, v] = queued.shift()
        apply(k, v)
        applied += 1
      }
    } catch (error) {
      // A render that throws discards its work. Drop the rest of the queue so
      // the assertion that caught the failure can still report it instead of
      // hitting the same throw on the next pass.
      queued.length = 0
      throw error
    }
    return applied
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
  return { React, render, runEffects, anchors, keyHandlers, changeHandlers, inputKeyHandlers, elements, flush }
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
  const react = makeReact(options)
  const { React, render, runEffects, anchors, keyHandlers, changeHandlers, inputKeyHandlers, elements } = react
  const removedStorage = []
  /** Seed values, plus every write this build makes, so a test can audit them. */
  const storage = { ...(options.storage || {}) }
  const written = new Map()
  const readStorage = key => (Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : undefined)
  globalThis.localStorage = {
    getItem: key => {
      const name = String(key)
      const seeded = readStorage(name)
      if (seeded !== undefined) return seeded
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
    setItem: (key, value) => {
      written.set(String(key), String(value))
      storage[String(key)] = String(value)
    },
    removeItem: key => {
      removedStorage.push(String(key))
      delete storage[String(key)]
    },
  }
  globalThis.sessionStorage = { getItem: () => '1', setItem: () => {} }
  // Only the in-column View effect touches the DOM; that is all we need.
  globalThis.document = { body: { classList: { add() {}, remove() {} } } }
  // Dropped images are read through FileReader; the browser API is not in Node.
  // The local `!command` transport. One fake stream per command; the test
  // drives `chunk` / `exit` and audits the kill requests the panel sent.
  const shellSources = []
  const shellPosts = []
  const shellKills = []
  globalThis.EventSource = class {
    constructor(url) {
      this.url = String(url)
      this.listeners = {}
      this.readyState = 0
      shellSources.push(this)
    }
    addEventListener(type, handler) {
      if (!Array.isArray(this.listeners[type])) this.listeners[type] = []
      this.listeners[type].push(handler)
    }
    close() { this.readyState = 2 }
    emit(type, payload) {
      const event = { data: payload === undefined ? '' : JSON.stringify(payload) }
      for (const handler of this.listeners[type] || []) handler(event)
    }
  }
  globalThis.FileReader = class {
    readAsDataURL(file) {
      this.result = `data:${file && file.type ? file.type : 'image/png'};base64,${options.imageBase64 || 'QUJD'}`
      if (typeof this.onload === 'function') this.onload()
    }
  }
  let captured = options.module || null
  globalThis.window = { __ModuleLoader__: { load: m => { captured = m } }, addEventListener: () => {}, removeEventListener: () => {} }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.includes('/api/dsh-cli/shell/state')) {
      if (options.shellStateFails === true) return { ok: false, status: 500, json: async () => ({ ok: false }) }
      return { ok: true, status: 200, json: async () => ({ ok: true, enabled: options.shellEnabled === true }) }
    }
    if (url.includes('/api/dsh-cli/shell/enable')) {
      const body = JSON.parse(String(init && init.body || '{}'))
      return { ok: true, status: 200, json: async () => ({ ok: true, enabled: body.on === true }) }
    }
    if (url.includes('/api/dsh-cli/shell/kill')) {
      shellKills.push(JSON.parse(String(init && init.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (/\/api\/dsh-cli\/shell$/.test(url)) {
      if (options.shellStartFails === true) return { ok: false, status: 403, json: async () => ({ ok: false, error: 'shell-disabled' }) }
      const body = JSON.parse(String(init && init.body || '{}'))
      shellPosts.push(body)
      return { ok: true, status: 200, json: async () => ({ ok: true, id: options.shellId || 'sh-1' }) }
    }
    if (url.includes('/api/dsh-cli/search')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, hits: Array.isArray(options.remoteHits) ? options.remoteHits : REMOTE_HITS }),
      }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  if (!captured) new Function(SRC)()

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
  /** Everything the panel wrote through the Host, so a test can audit the path. */
  const hostCommands = []
  const modelSelects = []
  const face = {
    cancel: async () => { cancels.push(Date.now()); return { ok: true } },
    command: async line => {
      hostCommands.push(String(line))
      if (options.commandResult !== undefined) return options.commandResult
      return { ok: true, value: { matched: true } }
    },
    prompt: async (parts, promptMode) => {
      const text = (parts || []).filter(part => part && part.type === 'text').map(part => part.text).join(' ')
      const images = (parts || []).filter(part => part && part.type === 'image')
        .map(part => ({ mediaType: part.mediaType, data: part.data, name: part.name }))
      prompts.push({ text, mode: promptMode, images })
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
          if (key === 'modelSelection') {
            return options.modelSelection || { lastUsed: { provider: 'magpie', model: 'flash' }, pending: null }
          }
          if (key === 'tokenUsage') return { uncachedInputTokens: 1234, outputTokens: 5678, cacheReadTokens: 9012, cacheWriteTokens: 0 }
          if (key === 'contextPressure') return { pressureTokens: 20480, projectedTokens: 22528, contextWindow: 131072 }
          if (key === 'contextBreakdown') return { systemTokens: 1200, toolsTokens: 3400, messageTokens: 15880 }
          if (key === 'plan') return { active: true, pending: false }
          // Only opt-in: the default build must keep the permission chip absent
          // so the older snapshots do not grow a composer chip.
          if (key === 'permissions') {
            return options.permission === undefined ? undefined : { currentValue: options.permission }
          }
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
  const services = {
      locale: { register: () => {}, bind: () => k => k },
      shortcuts: options.shortcuts === 'throw'
        ? { register: () => { throw new Error('shortcut service rejected registration') } }
        : options.shortcuts === 'missing' ? undefined : { register: () => () => {} },
      layout: { selectPanel: () => {} },
      remote: {
        session: {
          modelCatalog: async () => ({ ok: true, value: { groups: Array.isArray(options.models) ? options.models : [] } }),
          // The real write path `chooseModel` uses. Recording it is the only way
          // to prove the chip and the overlay reach the Host, not just that a
          // setter name exists in the source.
          selectModel: async args => {
            modelSelects.push({ provider: args.provider, model: args.model, sessionId: args.sessionId, reasoningEffort: args.reasoningEffort })
            if (options.selectModelFails === true) return { ok: false, error: { code: 'model/unsupported', message: 'no such model' } }
            return {
              ok: true,
              value: {
                selected: {
                  provider: args.provider,
                  model: args.model,
                  ...(args.reasoningEffort === undefined ? {} : { reasoningEffort: args.reasoningEffort }),
                },
              },
            }
          },
          create: async () => ({ ok: true, value: { sessionId: options.createSessionId || 's1' } }),
        },
      },
      sidebarRight: {
        openResource: address => calls.push('resource:' + address),
        openTab: (kind, options2) => calls.push('tab:' + kind + ':' + (options2 && options2.params && options2.params.url)),
      },
      sessions: {
        list: {
          getSnapshot: () => {
            if (Array.isArray(options.sessionRows)) {
              const byId2 = {}
              for (const row of options.sessionRows) byId2[row.id] = row
              return { ids: options.sessionRows.map(row => row.id), byId: byId2 }
            }
            const extra = Array.isArray(options.extraSessions) ? options.extraSessions : []
            const byId = { s1: { id: 's1', displayTitle: '演示会话', cwd: '/tmp/demo', updatedAt: Date.now() } }
            for (const id of extra) byId[id] = { id, displayTitle: `演示 ${id}`, cwd: '/tmp/demo', updatedAt: Date.now() }
            return { ids: ['s1', ...extra], byId }
          },
          subscribe: () => () => {},
        },
        retain: () => {
          if (options.retainThrows === true) throw new Error('retain boom')
          if (options.retainRejects === true) return { ready: Promise.reject(new Error('ready boom')), release: () => {} }
          return { ready: ready(), release: () => {} }
        },
        fork: async () => 's2',
      },
  }
  const ctx = {
    // Dotted service names (`remote.session`) must resolve like the host does.
    get: name => String(name).split('.').reduce((value, part) => (value == null ? undefined : value[part]), services),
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
    // A queued updater belongs to the render that follows the dispatch, exactly
    // like React's own pass.
    react.flush()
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
    shellSources,
    shellPosts,
    shellKills,
    /** Run the updaters a deferred build queued during the last dispatch. */
    flushUpdates: react.flush,
    hostCommands,
    modelSelects,
    removedStorage,
    written,
    module: captured,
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

/**
 * Dispatch a synthetic event the way React does.
 *
 * `currentTarget` is the node only while the handler runs: React sets the
 * property back to null before it runs a queued state updater. A plain object
 * literal (`{ currentTarget: { open: true } }`) can never fail, which is
 * exactly how the Ctrl+O crash shipped — the old test was honest about the
 * event and wrong about the updater's timing. This helper is honest about
 * both: the getter serves the node during the call and null after it, so a
 * handler that reads `currentTarget` from inside its updater throws here just
 * like it does on the real device. Pair it with `deferUpdates` + `flushUpdates`.
 */
function reactDispatch(handler, props, fields) {
  let node = { ...props }
  const event = { ...(fields || {}), get currentTarget() { return node } }
  handler(event)
  node = null
  return event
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
expect('status must render seven sections', statusSections === 7)
expect('status must mark values the host does not expose', statusHtml.includes('status.notExposed'))
expect('status must show shortcut and key diagnostics', statusHtml.includes('快捷键注册') && statusHtml.includes('按键诊断'))
expect('status diagnostics must use a pre block', statusHtml.includes('dsh-cli-status-pre'))
expect('status must list both shortcut registrations', statusHtml.includes('HISTORY_SHORTCUT') && statusHtml.includes('MODEL_SHORTCUT'))

if (process.env.STATUS_SHOTS === '1') {
  const writeShot = (name, html) => fs.writeFileSync(`/tmp/${name}.html`,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff"><div style="width:900px;height:900px">${html}</div></body>`)
  writeShot('dsh-status-normal', statusHtml)
  const failBuilt = build('log', { shortcuts: 'throw' })
  const failHtml = runCommand(failBuilt, '/status')
  expect('a failing shortcut service must show rejected in /status', failHtml.includes('rejected'))
  writeShot('dsh-status-fail', failHtml)
}

// `/help` is grouped and documents the local `!command` mode.
const helpBuilt = build('log')
const helpHtml = runCommand(helpBuilt, '/help')
expect('/help must group the session commands', helpHtml.includes('help.group.session'))
expect('/help must group the diagnostics commands', helpHtml.includes('help.group.diag'))
expect('/help must document !command as a local shell command', helpHtml.includes('help.bang'))

// `/focus` keeps the last prompt and its answer only.
const focusBuilt = build('native')
const focusHtml = runCommand(focusBuilt, '/focus')
expect('/focus must hide tool cards', !focusHtml.includes('class="dsh-cli-native-tool"'))
expect('/focus must keep the last prompt', focusHtml.includes('真正的人类指令'))
expect('/focus must hide older prompts', !focusHtml.includes('把报告整理成表格'))

// `/usage`, `/context` and `/diff` read the real projection keys.
const usageHtml = runCommand(build('log'), '/usage')
expect('/usage must list provider usage', usageHtml.includes('uncachedInputTokens'))
expect('/usage must say that cost is absent', usageHtml.includes('cmd.noCost'))
const contextHtml = runCommand(build('log'), '/context')
expect('/context must list the projected occupancy', contextHtml.includes('projected'))
// Cards mode renders meta rows one by one (log mode folds them into a collapsed
// process group), so it is the mode where the /diff listing is visible.
const diffHtml = runCommand(build('cards'), '/diff')
expect('/diff must print its edit count', diffHtml.includes('cmd.diffHeader'))
expect('/diff must reuse the edit row model', diffHtml.includes('class="dsh-cli-row edit'))
expect('/diff rows must stay expandable', diffHtml.includes('row.expand'))

// `/branch` forks at the end, switches the pane to the child and echoes the
// Claude Code wording. The fork resolves asynchronously, so let it settle.
const branchBuilt = build('log')
runCommand(branchBuilt, '/branch')
await new Promise(resolve => setTimeout(resolve, 20))
branchBuilt.rerender()
const branchHtml = branchBuilt.rerender()
expect('/branch must echo the branch result', branchHtml.includes('cmd.branchDone'))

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
expect('Ctrl+R must render its filter input', filterInput !== undefined)
if (filterInput !== undefined) {
  filterInput.props.onChange({ target: { value: '瑜伽' } })
  history.rerender()
  await new Promise(resolve => setTimeout(resolve, 260))
  const historyHtml = history.rerender()
  const hostRows = (historyHtml.match(/class="dsh-cli-hist-time"/g) || []).length
  expect('Ctrl+R must keep the matching host prompt', historyHtml.includes('瑜伽 课程排期'))
  expect('Ctrl+R must drop host hits without the keyword', !historyHtml.includes('与关键字无关的另一条提示词'))
  expect('the history title must count the rendered rows', historyHtml.includes('overlay.history · 1'))
  expect('the history list must render exactly the filtered host row', hostRows === 1)
  const historyEnter = history.getInputKeyHandlers().find(node => node.props.className === 'dsh-cli-search')
  expect('the Ctrl+R filter must be key-addressable', historyEnter !== undefined)
  if (historyEnter !== undefined) {
    historyEnter.props.onKeyDown({ key: 'Enter', preventDefault() {} })
    const adopted = history.rerender()
    // 1.0.28: one flat, newest-first list with a time-only prefix. Source-level
    // assertions because the fake fixture carries one filtered hit, not a mixed
    // cross-session + local list.
    expect('the history overlay is one flat list with a time-only prefix',
      SRC.includes("className: 'dsh-cli-hist dsh-cli-hist-flat'")
      && SRC.includes('function historyStamp(at)')
      && SRC.includes('pad(date.getMonth() + 1)')
      && SRC.includes('pad(date.getHours())')
      && !SRC.includes("key: 'rh'")
      && !SRC.includes("key: 'mh'"))
    expect('history rows merge, dedupe by text and drop bare slash commands',
      SRC.includes('const merged = scoped.map(hit =>')
      && SRC.includes('const seenText = new Set()')
      && SRC.includes('/^\\/\\S*$/.test(flat)')
      && SRC.includes('rows: rowsOut, unified: rowsOut'))
    expect('a changed-file card click hands the file to the host right bar',
  SRC.includes('function embeddedFilePath(node)')
  && SRC.includes('const EMBED_FILE_ROW =')
  && SRC.includes('onClickCapture: interceptCardClick')
  && SRC.includes('event.stopPropagation()')
  && SRC.includes('const openCardInRightbar = path =>')
  && SRC.includes('uiWorkspace.openSession(sessionId)')
  && SRC.includes('layout.openRightbar(true, false)')
  && SRC.includes('openResourceIn(sessionId, address)')
  && SRC.includes('dsh-resource://file/session/')
  && SRC.includes("preview.rightbarNotice")
  && SRC.includes('RIGHTBAR_NOTICE.pending'))
// 1.0.30: the overlay is one flat list with no preview pane; image slots use a
// visible character; the log mode names a user row's image count.
expect('the history overlay has no preview pane',
  !SRC.includes('dsh-cli-hist-preview')
  && !SRC.includes('historyNarrow')
  && SRC.includes('button.dsh-cli-match-active .dsh-cli-hist-text'))
expect('image slots use a visible character', SRC.includes("var IMAGE_SENTINEL = '\\u25A3'"))

// 1.0.32: the whole image surface (requirements I1-I8). Each row names the
// requirement it pins, so a regression points at the spec line.
expect('I2: the paste chip renders at 54x54 with a covered thumbnail',
  SRC.includes('.dsh-cli-paste-chip {')
  && SRC.includes('width: 54px; height: 54px; padding: 0;')
  && SRC.includes('.dsh-cli-paste-img')
  && SRC.includes('width: 54px; height: 54px;')
  && SRC.includes('object-fit: cover;'))
expect('I3: native/cards use thumbnails and log names the image count',
  SRC.includes("row.images === undefined ? null : renderThumbs(row.images)")
  && SRC.includes("renderThumbs(row.images)")
  && SRC.includes("t('row.imageCount', { count: images.length })"))
expect('I4: the history row badge says how many images',
  SRC.includes("t('history.imageCount', { count })")
  && SRC.includes("'history.imageCount': '{count} 张图片'"))
expect('I6: agent/inbox/spliced renders the inserted messages\' images',
  SRC.includes("case 'agent/inbox/spliced'")
  && SRC.includes('const inserted = Array.isArray(data.inserted)')
  && SRC.includes('imageAttachmentsOf(blocks)'))
expect('I7: a broken image keeps a sized fallback',
  SRC.includes('.dsh-cli-thumb-fallback')
  && SRC.includes("brokenLabel: t('image.broken')"))
// 1.0.33: data-layer caps (L3/L4/L4b), Ctrl+Tab (K2) and the three notices (E1).
expect('K2: Ctrl+Tab cycles the focused pane only',
  SRC.includes("if (event.key !== 'Tab' && event.code !== 'Tab') return")
  && SRC.includes('const step = event.shiftKey === true ? -1 : 1')
  && SRC.includes('pane.tabs[(at + step + pane.tabs.length) % pane.tabs.length]'))
expect('E1: three cap notices exist in both languages',
  SRC.includes("'panel.splitCapped': 'at most 3 rows x 3 columns (9 panes)")
  && SRC.includes("'panel.tabsCapped': 'session limit reached (20)")
  && SRC.includes("'panel.paneTabsCapped': '每个窗格最多 5 个会话")
  && SRC.includes("'panel.tabsCapped': '会话总数已达 20 个上限"))
expect('I8: the client never recompresses an image on the way out',
  !SRC.includes('toBlob(')
  && !SRC.includes('createImageBitmap')
  && !SRC.includes('canvas.getContext')
  && !SRC.includes('jpeg-js'))
expect('log rows name their image count',
  SRC.includes("t('row.imageCount', { count: images.length })")
  && SRC.includes("'row.imageCount': '[图片 {count} 张]'"))
expect('the history overlay counts rows and offers Ctrl-Y copy with a key hint',
      SRC.includes("`${view.t('overlay.history')} · ${at}/${list.length}`")
      && SRC.includes('overlay.historyKeys')
      && SRC.includes('navigator.clipboard.writeText'))
    expect('Enter on a Host row must adopt the prompt', adopted.includes('value="瑜伽 课程排期与教练安排"'))
    expect('Enter must close the history overlay', !adopted.includes('class="dsh-cli-hist"'))
  }
}

// H3: /resume opens the session list in place, and Esc closes it again.
const agentRows = [
  { id: 'n1', displayTitle: '普通会话一', cwd: '/tmp/demo', updatedAt: 4 },
  { id: 'n2', displayTitle: '普通会话二', cwd: '/tmp/demo', updatedAt: 3 },
  { id: 'n3', displayTitle: '普通会话三', cwd: '/tmp/demo', updatedAt: 2 },
  { id: 'a1', displayTitle: '只读子会话甲', cwd: '/tmp/demo', updatedAt: 10, origin: 'subagent' },
  { id: 'a2', displayTitle: '只读子会话乙', cwd: '/tmp/demo', updatedAt: 9, origin: 'subagent' },
]
const pickOnly = runCommand(build('log', { sessionRows: agentRows }), '/resume')
expect('P1: the pane picker drops origin=subagent rows',
  (pickOnly.match(/class="dsh-cli-session[" ]/g) || []).length === 3
  && !pickOnly.includes('只读子会话'))

const resume = build('log')
const resumeHtml = runCommand(resume, '/resume')
const sessionRows = (resumeHtml.match(/class="dsh-cli-session[" ]/g) || []).length
expect('/resume must list the sessions', sessionRows !== 0)
expect('/resume must show the picker title', resumeHtml.includes('panel.pick'))
expect('/resume must replace the transcript with the picker', !resumeHtml.includes('class="dsh-cli-flow"'))
expect('the picker header must show the build marker', resumeHtml.includes(`v${VERSION_MARKER}`))
const pickerInput = resume.getInputKeyHandlers().find(node => node.props.className === 'dsh-cli-search')
expect('/resume picker must have a filter input', pickerInput !== undefined)
if (pickerInput !== undefined) {
  pickerInput.props.onKeyDown({ key: 'Escape', preventDefault() {} })
  const restored = resume.rerender()
  expect('Esc must close the /resume picker', !restored.includes('class="dsh-cli-session'))
  expect('Esc must restore the transcript', restored.includes('class="dsh-cli-flow"'))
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
expect('two queued messages must show a 2-entry dock', queuedBlock(queueHtml).includes('input.queued 2'))
expect('running submits must not call the Host prompt', queueRun.getPrompts().length === 0)
expect('the queue dock must start collapsed', queueItems(queueRun).length === 0)
const expandButton = queueButtons(queueRun, 'dsh-cli-queue-toggle')[0]
expect('a multi-entry queue must offer expand', expandButton !== undefined)
if (expandButton !== undefined) {
  expandButton.props.onClick()
  queueHtml = queueRun.rerender()
  expect('expanding the queue must list every entry', queueItems(queueRun).length === 2)
  expect('expanded queue must show all texts', queueHtml.includes('QUEUE-A') && queueHtml.includes('QUEUE-B'))
}
expect('submitting must remove the pane draft key', queueRun.removedStorage.some(key => key.startsWith('dsh-cli.draft.') && key.includes('#')))
expect('submitting must remove the session draft key', queueRun.removedStorage.some(key => /dsh-cli\.draft\.s1$/.test(key)))
const submittedTextarea = queueRun.getElements().find(node => node.type === 'textarea')
expect('submitting must clear the input value', !(submittedTextarea !== undefined && submittedTextarea.props.value !== ''))
// End the turn: one merged prompt, in order, and the dock clears.
queueRun.setRunning(false)
queueRun.rerender()
await new Promise(resolve => setTimeout(resolve, 20))
queueHtml = queueRun.rerender()
const merged = queueRun.getPrompts().filter(call => call.mode === 'queue')
expect('turn end must send the queue as exactly one prompt', merged.length === 1)
expect('merged prompt must preserve order with a blank line', merged[0].text === 'QUEUE-A\n\nQUEUE-B')
expect('the dock must disappear after the merge send', !queueHtml.includes('class="dsh-cli-hint dsh-cli-queued"'))

// Per-row send now during a running turn selects steer, sends only that row,
// and leaves the others in order.
const queueRowRun = build('log', { running: true })
typeInto(queueRowRun, 'ROW-1')
typeInto(queueRowRun, 'ROW-2')
typeInto(queueRowRun, 'ROW-3')
const rowToggle = queueButtons(queueRowRun, 'dsh-cli-queue-toggle')[0]
if (rowToggle) { rowToggle.props.onClick(); queueRowRun.rerender() }
const rowSends = queueButtons(queueRowRun, 'dsh-cli-queue-send')
expect('every queued row must expose send now', rowSends.length === 3)
expect('no queued row may be disabled', !rowSends.some(node => node.props.disabled === true))
rowSends[1].props.onClick()
rowSends[1].props.onClick()
await new Promise(resolve => setTimeout(resolve, 20))
queueRowRun.rerender()
const steers = queueRowRun.getPrompts().filter(call => call.mode === 'steer')
expect('send now on a queued row must steer once', steers.length === 1)
expect('send now must send only the selected row', steers[0].text === 'ROW-2')
const remaining = queueRowRun.getElements().filter(node => node.props && node.props.className === 'dsh-cli-queue-text').map(node => node.children[0])
expect('the other queued rows must keep their order', remaining.join('|') === 'ROW-1|ROW-3')

// Delete removes only the local row.
const deletes = queueButtons(queueRowRun, 'dsh-cli-queue-delete')
expect('every queued row must expose delete', deletes.length === 2)
deletes[1].props.onClick()
queueRowRun.rerender()
const afterDelete = queueRowRun.getElements().filter(node => node.props && node.props.className === 'dsh-cli-queue-text').map(node => node.children[0])
expect('delete must remove only the selected row', afterDelete.join('|') === 'ROW-1')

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
expect('failed steer must fall back to cancel + queue', fbPrompts.length === 2 && fbPrompts[0].mode === 'steer' && fbPrompts[1].mode === 'queue')
expect('fallback must send the selected row', fbPrompts[1].text === 'FB-2')
expect('fallback must say the previous turn was interrupted', fbHtml.includes('input.steerFallback'))
const fbRemaining = fallbackRun.getElements().filter(node => node.props && node.props.className === 'dsh-cli-queue-text').map(node => node.children[0])
expect('fallback must leave the other rows queued', fbRemaining.join('|') === 'FB-1')

// A three-entry queue is fully expandable and each row is actionable.
const queueThree = build('log', { running: true })
typeInto(queueThree, 'THREE-1')
typeInto(queueThree, 'THREE-2')
let threeHtml = typeInto(queueThree, 'THREE-3')
expect('three queued messages must show a 3-entry dock', queuedBlock(threeHtml).includes('input.queued 3'))
const threeToggle = queueButtons(queueThree, 'dsh-cli-queue-toggle')[0]
expect('a three-entry queue must offer expand', threeToggle !== undefined)
if (threeToggle !== undefined) {
  threeToggle.props.onClick()
  threeHtml = queueThree.rerender()
  expect('expanding a three-entry queue must render three rows', queueItems(queueThree).length === 3)
  for (const text of ['THREE-1', 'THREE-2', 'THREE-3']) {
    expect('the expanded three-entry queue must show every text', threeHtml.includes(text))
  }
  expect('each queued row must expose a send button', queueButtons(queueThree, 'dsh-cli-queue-send').length === 3)
  expect('each queued row must expose delete', queueButtons(queueThree, 'dsh-cli-queue-delete').length === 3)
}

// H3 parity: a complete command name runs on the first Enter; a prefix, or a
// highlight the user moved with arrows, still completes into the draft.
const prefixRun = build('log')
prefixRun.getKeyHandlers()[0].props.onChange({ target: { value: '/res', style: {}, scrollHeight: 20 } })
prefixRun.rerender()
prefixRun.getKeyHandlers()[0].props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
const prefixHtml = prefixRun.rerender()
expect('a command prefix must complete into the draft, not run', prefixHtml.includes('value="/resume "'))
expect('a prefix must not run /resume', !prefixHtml.includes('class="dsh-cli-pick"'))
const movedRun = build('log')
movedRun.getKeyHandlers()[0].props.onChange({ target: { value: '/resume', style: {}, scrollHeight: 20 } })
movedRun.rerender()
movedRun.getKeyHandlers()[0].props.onKeyDown({ key: 'ArrowDown', nativeEvent: {}, preventDefault() {} })
movedRun.getKeyHandlers()[0].props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
const movedHtml = movedRun.rerender()
expect('moving the palette highlight must not execute the command', !movedHtml.includes('class="dsh-cli-pick"'))
expect('a moved highlight must complete the entry into the draft', movedHtml.includes('value="/resume "'))

// H1: a session dropped on pane content must be delegated to the pane wrapper,
// which splits once and knows the edge. The panel root used to split as well, so
// one drop produced two panes (1 -> 3) and the same session appeared twice.
const splitRun = build('log')
splitRun.rerender()
const paneNode = splitRun.getElements().find(node => node.type === 'div' && String(node.props.className || '') === 'dsh-cli-pane')
const rootNode = splitRun.getElements().find(node => node.type === 'div' && String(node.props.className || '') === 'dsh-cli-root')
expect('the split test needs one pane and one panel root', paneNode !== undefined && rootNode !== undefined)
if (paneNode !== undefined && rootNode !== undefined) {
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
  expect('a drop on pane content must not split from the panel root as well', paneCount(splitRun.getHtml()) === beforePanes)
  rootNode.props.onDrop(drop(() => null))
  splitRun.rerender()
  // 1.0.24 semantics: blank space outside every pane is not a drop target, so
  // it must not create a pane and must not clone the dragged session.
  expect('a drop outside every pane must do nothing', paneCount(splitRun.getHtml()) === beforePanes)
  const copies = (splitRun.getHtml().match(/title="s1"/g) || []).length
  expect('the same session must not appear in two panes', copies === 1)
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
expect('a row split must not carry the column class', !/class="dsh-cli-panes [^"]*dsh-cli-panes-column/.test(rowHtml))
const rowPanes = rowRun.getElements().filter(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
expect('the row split must render two panes', rowPanes.length === 2)
if (rowPanes.length === 2) {
  const flexes = rowPanes.map(node => node.props.style && node.props.style.flex)
  expect('two panes must start with equal weights', flexes[0] === flexes[1])
  expect('two panes must share the free space 50/50', String(flexes[0]).startsWith('0.5 '))
}
const firstPaneAt = rowHtml.indexOf('class="dsh-cli-pane"')
const splitterAt = rowHtml.indexOf('class="dsh-cli-pane-splitter"')
const secondPaneAt = rowHtml.indexOf('class="dsh-cli-pane"', firstPaneAt + 10)
expect('the panes must render as [A][splitter][B]', firstPaneAt >= 0 && splitterAt > firstPaneAt && secondPaneAt > splitterAt)

const dropOnPane = (built, id, side, at = { clientX: 900, clientY: 300 }) => {
  const paneNode = built.getElements().find(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
  if (!paneNode || typeof paneNode.props.onDrop !== 'function') return false
  // The dragover pass sets the verdict on the pane element; the drop reads it.
  const dataset = side === undefined ? {} : { dropMode: 'split', dropSide: side }
  const event = {
    clientX: at.clientX,
    clientY: at.clientY,
    dataTransfer: { getData: kind => (kind === 'text/dsh-session' ? id : ''), types: ['text/dsh-session'] },
    currentTarget: {
      dataset,
      querySelector: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600 }),
    },
    preventDefault() {},
    stopPropagation() {},
  }
  paneNode.props.onDrop(event)
  built.rerender()
  return true
}
const rightRun = build('log', { tabs: ['s1', 's2'], extraSessions: ['s2'] })
dropOnPane(rightRun, 's2', 'right')
const rightHtml = rightRun.getHtml()
expect('a right-edge drop must stay side-by-side', !/class="dsh-cli-panes [^"]*dsh-cli-panes-column/.test(rightHtml))
expect('a right-edge drop must create one pane', (rightHtml.match(/class="dsh-cli-pane"/g) || []).length === 2)
expect('a right-edge drop must append the new pane', (rightHtml.indexOf('title="s1"') < rightHtml.indexOf('title="s2"')))
const rightPanes = rightRun.getElements().filter(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
if (rightPanes.length === 2) {
  expect('a split must reset weights to an even share', rightPanes[0].props.style.flex === rightPanes[1].props.style.flex)
}

const bottomRun = build('log', { tabs: ['s1', 's2'], extraSessions: ['s2'] })
dropOnPane(bottomRun, 's2', 'bottom')
const bottomHtml = bottomRun.getHtml()
expect('a bottom-edge drop must stack the panes', /class="dsh-cli-panes [^"]*dsh-cli-panes-column/.test(bottomHtml))
expect('a bottom-edge drop must create one pane', (bottomHtml.match(/class="dsh-cli-pane"/g) || []).length === 2)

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
expect('the seeded layout must restore two panes', seededPanes.length === 2)
if (seededPanes.length === 2) {
  expect('persisted split weights must drive the pane flex factors', seededPanes[0].props.style.flex === '0.55 1 0px' && seededPanes[1].props.style.flex === '0.45 1 0px')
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
if (stalePanes.length === 2) {
  expect('a weight vector with the wrong length must fall back to equal shares', stalePanes[0].props.style.flex === '0.5 1 0px')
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

// --- 1.0.3 P0 regressions ------------------------------------------------
const nodeText = node => {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (typeof node !== 'object') return ''
  const kids = Array.isArray(node.children) ? node.children : [node.children]
  return kids.map(nodeText).join('')
}
const textareaOf = built => built.getElements().find(node => node.type === 'textarea')
const typeOnly = (built, text) => {
  const node = built.getKeyHandlers()[0]
  node.props.onChange({ target: { value: text, style: {}, scrollHeight: 20 } })
  return built.rerender()
}
const pressEnter = built => {
  const area = textareaOf(built)
  const value = area ? String(area.props.value || '') : ''
  built.getKeyHandlers()[0].props.onKeyDown({
    key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, nativeEvent: {},
    currentTarget: { value, selectionStart: value.length, selectionEnd: value.length },
    preventDefault() {},
  })
  return built.rerender()
}
const openHistory = built => {
  built.getKeyHandlers()[0].props.onKeyDown({
    key: 'r', code: 'KeyR', ctrlKey: true, metaKey: false, altKey: false,
    nativeEvent: {}, preventDefault() {},
  })
  return built.rerender()
}
const clickHistoryHit = (built, needle) => {
  const hit = built.getElements().find(node => node.type === 'button'
    && String(node.props.className || '').includes('dsh-cli-hist-hit')
    && nodeText(node).includes(needle))
  if (hit === undefined) return false
  hit.props.onClick()
  built.rerender()
  return true
}
const paneTab = (html, id) => html.includes(`class="dsh-cli-pane-tab active" title="${id}"`)
const tick = ms => new Promise(resolve => setTimeout(resolve, ms))

// P0 #1: switching sessions in one panel used to keep the live input value and
// write it into the target session's draft keys.
const draftSwitch = build('log', {
  panes: [{ key: 'main', tabs: ['s1'], active: 's1' }],
  tabs: ['s1', 's2'],
  storage: { 'dsh-cli.draft.s2': 'B-SAVED-DRAFT' },
  remoteHits: [
    { sessionId: 's2', cwd: '/tmp/demo', text: 'HIT-TO-S2', at: Date.now() - 1000 },
    { sessionId: 's1', cwd: '/tmp/demo', text: 'HIT-BACK-TO-S1', at: Date.now() - 2000 },
  ],
})
typeOnly(draftSwitch, 'A-UNSENT-DRAFT')
expect('P0-1: pane A must hold its unsent draft before the switch', (textareaOf(draftSwitch) || {}).props?.value === 'A-UNSENT-DRAFT')
openHistory(draftSwitch)
await tick(260)
draftSwitch.rerender()
expect('P0-1: the history overlay must offer the target session', clickHistoryHit(draftSwitch, 'HIT-TO-S2'))
draftSwitch.rerender()
draftSwitch.rerender()
const afterSwitchValue = (textareaOf(draftSwitch) || {}).props?.value
expect('P0-1: switching to B must hydrate B, not keep A\'s text', afterSwitchValue === 'B-SAVED-DRAFT')
expect('P0-1: hydration must not write A\'s draft into B\'s key', ![...draftSwitch.written.keys()].some(key => key.includes('dsh-cli.draft.s2')))
openHistory(draftSwitch)
await tick(260)
draftSwitch.rerender()
expect('P0-1: the history overlay must offer the way back to A', clickHistoryHit(draftSwitch, 'HIT-BACK-TO-S1'))
draftSwitch.rerender()
draftSwitch.rerender()
expect('P0-1: switching back to A must restore A\'s draft', (textareaOf(draftSwitch) || {}).props?.value === 'A-UNSENT-DRAFT')

// P0 #2a: `/new` in a multi-pane window must switch the pane, not refuse.
const newRun = build('log', {
  panes: [{ key: 'main', tabs: ['s1'], active: 's1' }],
  createSessionId: 's9',
})
runCommand(newRun, '/new')
await tick(30)
newRun.rerender()
const newHtml = newRun.rerender()
expect('P0-2: /new must switch the pane to the created session', paneTab(newHtml, 's9'))
expect('P0-2: /new must not report the fixed-view refusal', !newHtml.includes('cmd.fixedViewNoSwitch'))

// P0 #2b: `/rewind` in a multi-pane window must fork and switch to the child.
const rewindRun = build('log', { panes: [{ key: 'main', tabs: ['s1'], active: 's1' }] })
runCommand(rewindRun, '/rewind')
rewindRun.rerender()
const rewindTarget = rewindRun.getElements().find(node => node.type === 'button'
  && nodeText(node).includes('真正的人类指令'))
expect('P0-2: /rewind must list a user message', rewindTarget !== undefined)
if (rewindTarget !== undefined) rewindTarget.props.onClick()
await tick(30)
rewindRun.rerender()
const rewindHtml = rewindRun.rerender()
expect('P0-2: /rewind must switch to the forked session', paneTab(rewindHtml, 's2'))
expect('P0-2: /rewind must not report the fixed-view refusal', !rewindHtml.includes('cmd.fixedViewNoSwitch'))

// P0 #2c: clicking a cross-session history hit must switch the pane.
const historyClick = build('log', { panes: [{ key: 'main', tabs: ['s1'], active: 's1' }] })
openHistory(historyClick)
await tick(260)
historyClick.rerender()
expect('P0-2: the history overlay must render a host hit', historyClick.getElements().some(node => node.type === 'button'
  && String(node.props.className || '').includes('dsh-cli-hist-hit')))
const clickedHistory = clickHistoryHit(historyClick, '瑜伽')
historyClick.rerender()
const historyClickHtml = historyClick.rerender()
expect('P0-2: clicking a history hit must switch the pane', clickedHistory && paneTab(historyClickHtml, 'other-session-1'))

// P0 #3: a failed retain used to throw `ReferenceError: t is not defined`
// because the factory-scope hook never received the translator.
const retainThrows = build('log', { retainThrows: true })
expect('P0-3: a sync retain failure must render panel.retainFailed', retainThrows.getHtml().includes('panel.retainFailed'))
const rejections = []
const onRejection = reason => rejections.push(String(reason && reason.message || reason))
process.on('unhandledRejection', onRejection)
const retainRejects = build('log', { retainRejects: true })
await tick(40)
retainRejects.rerender()
const rejectHtml = retainRejects.getHtml()
process.removeListener('unhandledRejection', onRejection)
expect('P0-3: a rejected retain must render panel.openFailed', rejectHtml.includes('panel.openFailed'))
expect('P0-3: a rejected retain must not leak an unhandled rejection', rejections.length === 0)

// P0 #4: two panels share one module (as two panes share one process). Pane A
// pastes, pane B types, and A's paste must still expand on send.
const PASTE_TEXT = `PASTE-A-${'x'.repeat(900)}-END`
const panelA = build('log', { panes: [{ key: 'main', tabs: ['s1'], active: 's1' }] })
const areaA = textareaOf(panelA)
areaA.props.onPaste({
  clipboardData: { getData: () => PASTE_TEXT, files: [] },
  currentTarget: { selectionStart: 0, selectionEnd: 0, setSelectionRange() {} },
  preventDefault() {},
})
panelA.rerender()
expect('P0-4: a long paste must tokenize in pane A', /\[pasted #\d+ \+\d+ lines\]/.test(panelA.getHtml()))
const PASTE_TEXT_B = `PASTE-B-${'y'.repeat(900)}-END`
const panelB = build('log', {
  panes: [{ key: 'main', tabs: ['s1'], active: 's1' }],
  module: panelA.module,
})
const areaB = textareaOf(panelB)
areaB.props.onPaste({
  clipboardData: { getData: () => PASTE_TEXT_B, files: [] },
  currentTarget: { selectionStart: 0, selectionEnd: 0, setSelectionRange() {} },
  preventDefault() {},
})
panelB.rerender()
const tokenB = String((textareaOf(panelB) || {}).props?.value || '')
expect('P0-4: pane B must tokenize its own paste', /\[pasted #\d+ \+\d+ lines\]/.test(tokenB))
typeOnly(panelB, `${tokenB} tail`)
panelA.rerender()
pressEnter(panelA)
await tick(30)
panelA.rerender()
const promptA = panelA.getPrompts()
expect('P0-4: pane A must still send its paste after pane B typed', promptA.length === 1 && promptA[0].text === PASTE_TEXT)
expect('P0-4: pane A must not report panel.pasteLost', !panelA.getHtml().includes('panel.pasteLost'))
pressEnter(panelB)
await tick(30)
const promptB = panelB.getPrompts()
expect('P0-4: pane B must still send its own paste', promptB.length === 1 && promptB[0].text === `${PASTE_TEXT_B} tail`)

// 1.0.4 #1: one panel, two sessions. The paste stash used to be scoped to the
// panel, so hydrating session B pruned it with B's draft text and deleted the
// payload session A still had in its draft: A then refused to send with
// panel.pasteLost. The stash is session-scoped now.
const pasteRoundTrip = build('log', {
  panes: [{ key: 'main', tabs: ['s1'], active: 's1' }],
  tabs: ['s1', 's2'],
  remoteHits: [
    { sessionId: 's2', cwd: '/tmp/demo', text: 'HIT-TO-S2', at: Date.now() - 1000 },
    { sessionId: 's1', cwd: '/tmp/demo', text: 'HIT-BACK-TO-S1', at: Date.now() - 2000 },
  ],
})
const PASTE_ROUND_TRIP = `SESSION-A-${'z'.repeat(900)}-END`
textareaOf(pasteRoundTrip).props.onPaste({
  clipboardData: { getData: () => PASTE_ROUND_TRIP, files: [] },
  currentTarget: { selectionStart: 0, selectionEnd: 0, setSelectionRange() {} },
  preventDefault() {},
})
pasteRoundTrip.rerender()
const tokenRoundTrip = String((textareaOf(pasteRoundTrip) || {}).props?.value || '')
expect('1.0.4 #1: a long paste must tokenize in session A', /^\[pasted #\d+ \+1 lines\]$/.test(tokenRoundTrip))
openHistory(pasteRoundTrip)
await tick(260)
pasteRoundTrip.rerender()
expect('1.0.4 #1: the history overlay must offer session B', clickHistoryHit(pasteRoundTrip, 'HIT-TO-S2'))
pasteRoundTrip.rerender()
pasteRoundTrip.rerender()
// Session B hydrates its own (empty) draft: its prune must not touch A.
typeOnly(pasteRoundTrip, 'B-UNSENT-TYPING')
openHistory(pasteRoundTrip)
await tick(260)
pasteRoundTrip.rerender()
expect('1.0.4 #1: the history overlay must offer the way back to A', clickHistoryHit(pasteRoundTrip, 'HIT-BACK-TO-S1'))
pasteRoundTrip.rerender()
pasteRoundTrip.rerender()
expect('1.0.4 #1: session A keeps its paste token after the round trip', (textareaOf(pasteRoundTrip) || {}).props?.value === tokenRoundTrip)
pressEnter(pasteRoundTrip)
await tick(30)
pasteRoundTrip.rerender()
const roundTripPrompts = pasteRoundTrip.getPrompts()
expect('1.0.4 #1: sending A expands the original paste after visiting B',
  roundTripPrompts.length === 1 && roundTripPrompts[0].text === PASTE_ROUND_TRIP)
expect('1.0.4 #1: the round trip never reports panel.pasteLost', !pasteRoundTrip.getHtml().includes('panel.pasteLost'))

// P0 #5: a dropped image lacked `id`, so the token-driven filter removed it on
// the next render. The chip must appear, survive, and reach the prompt.
const dropRun = build('log', { panes: [{ key: 'main', tabs: ['s1'], active: 's1' }] })
dropRun.rerender()
const dropRoot = dropRun.getElements().find(node => node.type === 'div'
  && String(node.props.className || '') === 'dsh-cli-root')
expect('P0-5: the panel root must accept file drops', dropRoot !== undefined)
if (dropRoot !== undefined) {
  dropRoot.props.onDrop({
    defaultPrevented: false,
    dataTransfer: { getData: () => '', files: [{ type: 'image/png', size: 2048, name: 'shot.png' }] },
    currentTarget: { closest: () => null },
    preventDefault() {},
  })
}
dropRun.rerender()
// 1.0.17 P0-1: the chip is a real thumbnail, and the text carries only a
// zero-width sentinel — the `[img#id]` token must not be visible at all.
expect('1.0.17 P0-1: a dropped image renders a real thumbnail',
  /class="dsh-cli-paste-img"/.test(dropRun.getHtml()))
const droppedValue = String((textareaOf(dropRun) || {}).props?.value || '')
expect('1.0.17 P0-1: the textarea no longer carries a visible [img# token', !droppedValue.includes('[img#'))
expect('1.0.17 P0-1: the textarea carries one zero-width sentinel', droppedValue === '\u25A3')
typeOnly(dropRun, `${droppedValue} 看看这两张图`)
dropRun.rerender()
await tick(350)
const draftWritten = [...dropRun.written].filter(([key]) => key.startsWith('dsh-cli.draft.s1')).pop()
const draftRecord = draftWritten === undefined ? null : JSON.parse(draftWritten[1])
expect('1.0.17 P0-2: the draft is stored as {text, images}', draftRecord !== null
  && draftRecord.text === '看看这两张图' && Array.isArray(draftRecord.images))
expect('1.0.17 P0-2: the draft keeps the image name and bytes',
  draftRecord !== null && draftRecord.images[0] && draftRecord.images[0].name === 'shot.png' && draftRecord.images[0].data === 'QUJD')
expect('1.0.17 P0-2: the stored draft has no [img# token', draftWritten !== undefined && !draftWritten[1].includes('[img#'))
pressEnter(dropRun)
await tick(30)
const droppedPrompt = dropRun.getPrompts()
expect('1.0.17 P0-1: the dropped image must be sent with the prompt',
  droppedPrompt.length === 1 && droppedPrompt[0].images.length === 1 && droppedPrompt[0].images[0].data === 'QUJD')
expect('1.0.17 P2-6: the image part carries the original file name',
  droppedPrompt.length === 1 && droppedPrompt[0].images[0].name === 'shot.png')
expect('1.0.17 P0-1: the human text reaches the prompt clean', droppedPrompt.length === 1 && droppedPrompt[0].text === '看看这两张图')
expect('1.0.17 P0-1: the dropped image clears after send', String((textareaOf(dropRun) || {}).props?.value || '') === '')
const historyWritten = [...dropRun.written].filter(([key]) => key.startsWith('dsh-cli.history.s1')).pop()
const storedHistory = historyWritten === undefined ? null : JSON.parse(historyWritten[1])
expect('1.0.17 P0-2: history is a structured array with images', storedHistory !== null
  && Array.isArray(storedHistory) && storedHistory[storedHistory.length - 1].text === '看看这两张图'
  && Array.isArray(storedHistory[storedHistory.length - 1].images))
expect('1.0.17 P0-2: stored history has no [img# and no [object Object]',
  historyWritten !== undefined && !historyWritten[1].includes('[img#') && !historyWritten[1].includes('[object Object]'))

// 1.0.17 P1-3: a structured history row rebuilds two chips when adopted.
const seededImage = (sha, name) => ({
  attachmentId: `sha256:${sha.repeat(64)}`, mediaType: 'image/png', width: 320, height: 200, bytes: 956, name, data: 'QUJD',
})
const backfill = build('log', {
  remoteHits: [],
  storage: {
    'dsh-cli.history.s1': JSON.stringify([{
      text: '看看这两张图',
      images: [seededImage('b', 'one.png'), seededImage('c', 'two.png')],
    }]),
  },
})
backfill.rerender()
openHistory(backfill)
await tick(30)
backfill.rerender()
const backfillHistory = backfill.getHtml()
expect('1.0.17 P1-3: the local history row shows the image count marker', backfillHistory.includes('history.imageCount'))
expect('1.0.17 P1-3: the local history row shows no [img# token', !backfillHistory.includes('[img#'))
const historyEnterKey = backfill.getInputKeyHandlers().find(node => node.props.className === 'dsh-cli-search')
expect('1.0.17 P1-3: the seeded row is the one under the cursor', historyEnterKey !== undefined)
if (historyEnterKey !== undefined) historyEnterKey.props.onKeyDown({ key: 'Enter', preventDefault() {} })
backfill.rerender()
const backfillArea = String((textareaOf(backfill) || {}).props?.value || '')
expect('1.0.17 P1-3: adopting the row rebuilds two chips',
  (backfill.getHtml().match(/class="dsh-cli-paste-img"/g) || []).length === 2)
expect('1.0.17 P1-3: adopting the row restores the text and two sentinels',
  backfillArea === '看看这两张图\u25A3\u25A3')
pressEnter(backfill)
await tick(30)
const backfillPrompt = backfill.getPrompts()
expect('1.0.17 P1-3: the rebuilt chips send as two image parts',
  backfillPrompt.length === 1 && backfillPrompt[0].images.length === 2)

// 1.0.17 P0-2: a structured draft hydrates its chips and bytes on mount.
const draftRestore = build('log', {
  storage: {
    'dsh-cli.draft.s1': JSON.stringify({
      text: '草稿图',
      images: [{ mediaType: 'image/png', width: 320, height: 200, bytes: 3, name: 'draft.png', data: 'QUJD' }],
    }),
  },
})
draftRestore.rerender()
await tick(20)
draftRestore.rerender()
expect('1.0.17 P0-2: a structured draft restores its thumbnail',
  (draftRestore.getHtml().match(/class="dsh-cli-paste-img"/g) || []).length === 1)
expect('1.0.17 P0-2: the restored draft keeps its text',
  String((textareaOf(draftRestore) || {}).props?.value || '') === '草稿图\u25A3')

// 1.0.17 P0-2: an unsaved image shows a placeholder chip, never a silent empty.
const unsavedDraft = build('log', {
  storage: {
    'dsh-cli.draft.s1': JSON.stringify({ text: '没存上', images: [{ mediaType: 'image/png', unsaved: true }] }),
  },
})
unsavedDraft.rerender()
await tick(20)
unsavedDraft.rerender()
expect('1.0.17 P0-2: an unsaved draft image is marked, not dropped',
  unsavedDraft.getHtml().includes('class="dsh-cli-paste-missing"') && unsavedDraft.getHtml().includes('input.imageMissing'))

// 1.0.17 P0-2: an old plain-string draft still hydrates its text.
const legacyDraft = build('log', { storage: { 'dsh-cli.draft.s1': '[img#img-old-1] 草稿图' } })
legacyDraft.rerender()
expect('1.0.17 P0-2: a legacy string draft migrates without losing the words',
  String((textareaOf(legacyDraft) || {}).props?.value || '') === '草稿图')

// --- assertions -----------------------------------------------------------
expect('log must not render cards', results.log.cards === 0)
expect('cards mode must render cards', results.cards.cards !== 0)
expect('cards mode must render a coloured span', results.cards.ansi)
expect('diff numbers missing', results.cards.diffNums !== 0)
expect('log rows missing', results.log.rows !== 0)
expect('iframe card missing', results.cards.iframe === 1)
expect('anchors missing', results.cards.anchors !== 0)
expect('literal undefined rendered', !/undefined<\/span>/.test(fs.readFileSync('/tmp/dsh-cli-harness-cards.html', 'utf8')))

// native mode (the default): a chat surface, not a terminal.
expect('native must render one right-aligned user bubble', results.native.userBubble !== 0)
expect('native code block must carry a copy button', results.native.nativeCodeCopy !== 0)
expect('native must render the markdown table as <table>', results.native.table !== 0)
expect('native must render tool calls as compact cards', results.native.nativeTool !== 0)
expect('native must not render ⏺ / ⎿ terminal prefixes', !results.native.terminalPrefix)
expect('native tool output must be a collapsible <details>', results.native.details !== 0)
expect('native must fold reasoning into <details>', results.native.nativeThink !== 0)
expect('native keeps the html preview block', results.native.iframe === 1)

// The same buildRows model feeds all three modes: every content token survives
// the switch, and the user prompt appears exactly once per mode.
const PARITY = ['把报告整理成表格', '结果概览', '问诊记录', 'report.html', 'const a = 1']
const parityHtml = {}
for (const mode of ['log', 'cards', 'native']) {
  parityHtml[mode] = fs.readFileSync(`/tmp/dsh-cli-harness-${mode}.html`, 'utf8')
}
for (const token of PARITY) {
  for (const mode of ['log', 'cards', 'native']) {
    expect(`native/log/cards parity: ${token} missing from ${mode}`, parityHtml[mode].includes(token))
  }
}
for (const mode of ['log', 'cards', 'native']) {
  const occurrences = parityHtml[mode].split('把报告整理成表格').length - 1
  expect(`user prompt must appear once in ${mode}`, occurrences === 1)
}
expect('the HUD must always carry the build marker', parityHtml.log.includes(`v${VERSION_MARKER}`))
expect('the bar must stay hidden in panes, so the marker must not rely on it', !parityHtml.log.includes('class="dsh-cli-bar"'))
expect('log keeps the ❯ prompt prefix', parityHtml.log.includes('❯ 把报告整理成表格'))
expect('native drops the ❯ prompt prefix', !parityHtml.native.includes('❯ 把报告整理成表格'))
// Tool calls survive too: log folds them into one collapsed process group, the
// other two modes render them as rows/cards.
expect('log folds the tool burst into one group', parityHtml.log.includes('row.rows'))
expect('cards must show the tool call', parityHtml.cards.includes('bash'))
expect('native must show the tool call', parityHtml.native.includes('bash'))
expect('native edit card must name the file', parityHtml.native.includes('/tmp/demo.ts'))

// Escape semantics: double Escape cancels only a running turn.
expect('double Escape must cancel a running turn exactly once', results.native.cancelCalls === 1)
expect('double Escape must not cancel an idle session', results.cards.cancelCalls === 0)
expect('double Escape must not cancel an idle session', results.log.cancelCalls === 0)

// Input interactions.
expect('backslash + Enter must break the line, not send', backslashBroken)
expect('? must open and close the shortcut sheet', (sheetPrevented && sheetOpen && sheetClosed))
expect('cleanText must be declared before the queue branch (TDZ)', tdzOrder)


// --- 1.0.5: batching keeps expansion identity -----------------------------
// 250 rows are painted 80 at a time (80 -> 200 -> ...). `expanded` used paint
// indices, so every batch moved an open <details> to another row. Keys now
// come from the row model and are sliced together with the rows.
const bigEntries = []
for (let i = 0; i < 60; i += 1) {
  bigEntries.push({ type: 'event', event: { type: 'user/message', seq: i * 10 + 1, data: { content: [{ type: 'text', text: `prompt ${i}` }] } } })
  bigEntries.push({ type: 'event', event: { type: 'tool/call', seq: i * 10 + 2, data: { name: 'bash', arguments: `{"command":"echo ${i}"}` } } })
  bigEntries.push({ type: 'event', event: { type: 'tool/result', seq: i * 10 + 3, data: { message: { content: [{ type: 'text', text: `out ${i}` }] } } } })
  bigEntries.push({ type: 'event', event: { type: 'assistant/message', seq: i * 10 + 4, data: { message: { content: [{ type: 'text', text: `answer ${i}` }, { type: 'reasoning', text: `think ${i}` }] } } } })
}
const big = build('native', { deferUpdates: true, entries: bigEntries })
let bigHtml = big.rerender()
const detailsChunks = html => html.split('<details').slice(1)
const chunkWith = (html, marker) => detailsChunks(html).find(chunk => chunk.includes(marker))
// Since 1.0.14 the tool result lives inside its card, so the marker also
// appears in the card's visible head: target the card's own result fold.
const resultChunkWith = (html, marker) => detailsChunks(html)
  .find(chunk => chunk.includes('class="dsh-cli-native-tool-result"') && chunk.includes(marker))
const chunkOpen = chunk => chunk !== undefined && /open="true"/.test(chunk.split('>')[0])
const firstBatchDetails = detailsChunks(bigHtml).length
expect('the first paint is a batch, not the whole transcript', firstBatchDetails > 0)
expect('the first paint is smaller than the transcript', !bigHtml.includes('prompt 0</'))
const MARK = 'out 55'
expect('the target tool output is inside the first batch', chunkWith(bigHtml, MARK) !== undefined)
const targetNode = big.getElements().slice().reverse().find(node => node.type === 'details'
  && String(node.props.className || '').includes('dsh-cli-native-tool-result')
  && JSON.stringify(node.children).includes(MARK))
expect('the target details element is reachable', targetNode !== undefined)
if (targetNode !== undefined && typeof targetNode.props.onToggle === 'function') {
  let bigToggleError = null
  try {
    reactDispatch(targetNode.props.onToggle, { open: true })
    big.flushUpdates()
  } catch (error) {
    bigToggleError = error
  }
  expect('one details toggle survives the deferred updater', bigToggleError === null)
  bigHtml = big.rerender()
  expect('expanding one row opens exactly that row', chunkOpen(resultChunkWith(bigHtml, MARK)))
  expect('expanding one row leaves the others closed', detailsChunks(bigHtml).filter(chunk => /open="true"/.test(chunk.split('>')[0])).length === 1)
  for (let round = 0; round < 14; round += 1) {
    await new Promise(resolve => setTimeout(resolve, 20))
    bigHtml = big.rerender()
  }
  expect('the batches painted more than the first batch', detailsChunks(bigHtml).length > firstBatchDetails)
  expect('the same row is still the open one after batching', chunkOpen(resultChunkWith(bigHtml, MARK)))
  expect('batching does not move the open state to another row', detailsChunks(bigHtml).filter(chunk => /open="true"/.test(chunk.split('>')[0])).length === 1)
}

// --- 1.0.5 fix: the details toggle must never read a nulled currentTarget ---
// Two expanded <details> unmounted the whole panel in native mode:
//   setExpanded(prev => ({ ...prev, [key]: event.currentTarget.open }))
// React runs that updater at render time, after `currentTarget` is null. One
// row looked fine only because React eagerly evaluates the first queued update;
// the second one is batched, runs later, and threw
// `TypeError: Cannot read properties of null (reading 'open')`.
const toggleEntries = [
  { type: 'event', event: { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '三条展开路径' }] } } },
  { type: 'event', event: { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'reasoning', text: 'THINK-A 先看代码' }, { type: 'text', text: '先跑一条命令。' }] } } } },
  { type: 'event', event: { type: 'tool/call', seq: 3, data: { name: 'bash', arguments: '{"command":"echo A"}' } } },
  { type: 'event', event: { type: 'tool/result', seq: 4, data: { message: { content: [{ type: 'text', text: Array.from({ length: 9 }, (_, i) => `TOOL-RESULT-A line ${i + 1}`).join('\n') }] } } } },
  { type: 'event', event: { type: 'assistant/message', seq: 5, data: { message: { content: [{ type: 'reasoning', text: 'THINK-B 再确认一次' }] } } } },
  { type: 'event', event: { type: 'tool/result', seq: 6, data: { message: { content: [{ type: 'text', text: 'OUTPUT-B 孤立输出' }] } } } },
]
const toggleRun = build('native', { deferUpdates: true, entries: toggleEntries })
const toggleBase = toggleRun.rerender()
const chunkOpenTag = chunk => chunk.split('>')[0]
const openChunks = (html, cls) => html.split('<details').slice(1)
  .filter(chunk => /open="true"/.test(chunkOpenTag(chunk)))
  .filter(chunk => cls === undefined || /class="[^"]*"/.test(chunkOpenTag(chunk))
    && /class="([^"]*)"/.exec(chunkOpenTag(chunk))[1].includes(cls))
const detailCount = html => html.split('<details').length - 1
const toggleNodes = toggleRun.getElements()
  .filter(node => node.type === 'details' && typeof node.props.onToggle === 'function')
const toggleNodeOf = cls => toggleNodes.find(node => String(node.props.className || '').includes(cls))
// One node per onToggle site: the card's result fold and the thinking block.
// 1.0.14 moved the tool result into its card, so there is no separate output
// details to toggle for a result that belongs to a call.
const toggleSite = {
  toolResult: toggleNodeOf('dsh-cli-native-tool-result'),
  think: toggleNodeOf('dsh-cli-native-think'),
}
expect('the toggle fixture paints both details sites', Object.values(toggleSite).every(node => node !== undefined))
expect('the toggle fixture paints more than one expandable details', detailCount(toggleBase) >= 3)
expect('the toggle fixture starts closed', openChunks(toggleBase).length === 0)
expect('the owned result has no standalone output details', toggleNodeOf('dsh-cli-native-output') === undefined)
const toggleTargets = Object.values(toggleSite).filter(node => node !== undefined)
let toggleError = null
try {
  for (const node of toggleTargets) reactDispatch(node.props.onToggle, { open: true })
  toggleRun.flushUpdates()
} catch (error) {
  toggleError = error
}
expect('two details must expand together without a nulled currentTarget', toggleError === null)
if (toggleError !== null) console.error(`  details toggle threw: ${toggleError.message}`)
const openedHtml = toggleRun.rerender()
expect('the tool-result onToggle opens its own row', openChunks(openedHtml, 'dsh-cli-native-tool-result').length === 1)
expect('the thinking onToggle opens its own row', openChunks(openedHtml, 'dsh-cli-native-think').length === 1)
expect('the batched toggle opens exactly the two dispatched details', openChunks(openedHtml).length === 2)
expect('the details that were not dispatched stay closed', detailCount(openedHtml) - openChunks(openedHtml).length === detailCount(toggleBase) - 2)
let collapseError = null
try {
  for (const node of toggleTargets) reactDispatch(node.props.onToggle, { open: false })
  toggleRun.flushUpdates()
} catch (error) {
  collapseError = error
}
expect('collapsing together must not throw either', collapseError === null)
expect('the batched collapse closes both', openChunks(toggleRun.rerender()).length === 0)
// End to end through the panel's own Ctrl+O key handler: key spec ->
// setExpanded -> render. This is the path the crash report describes.
const pressCtrlO = built => {
  const node = built.getKeyHandlers()[0]
  if (node === undefined) return false
  reactDispatch(node.props.onKeyDown, { value: '', selectionStart: 0, selectionEnd: 0 }, {
    key: 'o', code: 'KeyO', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
    nativeEvent: {}, preventDefault() {},
  })
  built.flushUpdates()
  return true
}
const ctrlORun = build('native', { deferUpdates: true, entries: toggleEntries })
ctrlORun.rerender()
let ctrlOError = null
try { pressCtrlO(ctrlORun) } catch (error) { ctrlOError = error }
expect('Ctrl+O through the panel key handler must not throw', ctrlOError === null)
const ctrlOOpened = ctrlORun.rerender()
expect('Ctrl+O opens two or more details at once', openChunks(ctrlOOpened).length >= 2)
// Both thinking rows fold (they carry a body); the tool card folds too. The
// one-line output has nothing to fold and must stay closed.
expect('Ctrl+O opens every foldable thinking row', openChunks(ctrlOOpened, 'dsh-cli-native-think').length === 2)
expect('Ctrl+O opens the tool-result row', openChunks(ctrlOOpened, 'dsh-cli-native-tool-result').length === 1)
expect('Ctrl+O leaves the one-line output closed', openChunks(ctrlOOpened, 'dsh-cli-native-output').length === 0)
expect('Ctrl+O opens exactly the foldable rows', openChunks(ctrlOOpened).length === 3)
let ctrlOCloseError = null
try { pressCtrlO(ctrlORun) } catch (error) { ctrlOCloseError = error }
expect('a second Ctrl+O closes every details again', ctrlOCloseError === null && openChunks(ctrlORun.rerender()).length === 0)
// The same contract in log mode, which owns a separate <details> renderer.
const logToggleRun = build('log', { deferUpdates: true, entries: toggleEntries })
logToggleRun.rerender()
const logDetails = logToggleRun.getElements()
  .filter(node => node.type === 'details' && typeof node.props.onToggle === 'function')
expect('the log transcript paints its own details', logDetails.length > 0)
let logToggleError = null
try {
  for (const node of logDetails) reactDispatch(node.props.onToggle, { open: true })
  logToggleRun.flushUpdates()
} catch (error) {
  logToggleError = error
}
expect('the log details toggle survives a nulled currentTarget', logToggleError === null
  && openChunks(logToggleRun.rerender()).length === logDetails.length)
// A source lint backstop: the updater itself must not mention currentTarget.
expect('no state updater reads currentTarget', !/set[A-Z][A-Za-z]*\(\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>[^\n)]*currentTarget/.test(SRC))

// --- 1.0.5: the permission and model chips write through the Host ----------
// The registry used to assert that the setter names appeared in
// `const { ... } = api`. That is green even when the handler throws at runtime
// — the 1.0.4 ReferenceError shipped with such a check in place. Drive the real
// chip, the real overlay and the real handler instead.
const permissionRun = build('cards', { permission: 'workspace-write' })
const chipOf = (built, cls) => built.getElements().find(node => node.type === 'button'
  && String(node.props.className || '').includes(cls))
const permissionBase = permissionRun.rerender()
expect('the permission chip renders the projected value', permissionBase.includes('dsh-cli-cperm'))
const permissionChip = chipOf(permissionRun, 'dsh-cli-cperm')
expect('the permission chip is a button', permissionChip !== undefined)
expect('the permission chip is labelled with the projected value', permissionChip !== undefined
  && nodeText(permissionChip).includes('perm.workspaceWrite'))
if (permissionChip !== undefined) permissionChip.props.onClick()
const permissionMenu = permissionRun.rerender()
expect('the permission chip opens the access menu', permissionMenu.includes('class="dsh-cli-menu-body') && permissionMenu.includes('dsh-cli-menu-row'))
const permissionButton = prefix => permissionRun.getElements().find(node => node.type === 'button'
  && nodeText(node).includes(prefix) && !String(node.props.className || '').includes('dsh-cli-cchip'))
const readOnlyButton = permissionButton('perm.readOnly')
expect('the access menu lists every preset', readOnlyButton !== undefined
  && permissionButton('perm.workspaceWrite') !== undefined && permissionButton('perm.fullAccess') !== undefined)
if (readOnlyButton !== undefined) readOnlyButton.props.onClick()
await tick(20)
const permissionAfter = permissionRun.rerender()
expect('choosing a preset sends /permission <value> to the Host',
  permissionRun.hostCommands.includes('/permission read-only'))
expect('choosing a preset closes the menu', !permissionAfter.includes('class="dsh-cli-menu-body'))
expect('the chip follows the chosen preset', permissionAfter.includes('dsh-cli-cperm')
  && nodeText(chipOf(permissionRun, 'dsh-cli-cperm')).includes('perm.readOnly'))

const modelRun = build('cards', {
  models: [{ id: 'magpie', models: [{ id: 'flash', name: 'Flash' }, { id: 'pro', name: 'Pro' }] }],
})
const modelBase = modelRun.rerender()
expect('the model chip renders the label', modelBase.includes('dsh-cli-cmodel'))
const modelChip = chipOf(modelRun, 'dsh-cli-cmodel')
expect('the model chip is a button', modelChip !== undefined)
if (modelChip !== undefined) modelChip.props.onClick()
modelRun.rerender()
await tick(20)
const modelMenu = modelRun.rerender()
const modelChoice = modelRun.getElements().find(node => node.type === 'button'
  && node.props['data-provider'] === 'magpie' && nodeText(node).includes('Flash'))
expect('the model menu lists the catalogue', modelChoice !== undefined
  && modelRun.getElements().some(node => node.type === 'button'
    && node.props['data-provider'] === 'magpie' && nodeText(node).includes('Pro')))
// One renderer and one class for both menus; only the anchor differs.
const permissionRows = permissionMenu.match(/class="dsh-cli-menu-row[ "]/g) || []
const modelRows = modelMenu.match(/class="dsh-cli-menu-row[ "]/g) || []
expect('both menu specs call the one renderer', (SRC.match(/return renderOverlayMenu\(view, \{/g) || []).length === 2)
expect('both menus share the menu body renderer', permissionMenu.includes('dsh-cli-menu-body-left')
  && modelMenu.includes('dsh-cli-menu-body-right'))
expect('only the anchors differ', permissionMenu.includes('dsh-cli-menu-anchor-left')
  && modelMenu.includes('dsh-cli-menu-anchor-right'))
expect('the menus no longer use the generic matches list', !permissionMenu.includes('class="dsh-cli-matches"')
  && !modelMenu.includes('class="dsh-cli-matches"'))
expect('the selected menu row carries a check mark',
  (permissionMenu.match(/class="dsh-cli-menu-check"/g) || []).length === 1
  && (modelMenu.match(/class="dsh-cli-menu-check"/g) || []).length === 1)
if (modelChoice !== undefined) modelChoice.props.onClick()
await tick(20)
const modelAfter = modelRun.rerender()
expect('choosing a model calls selectModel with provider and model',
  modelRun.modelSelects.length === 1
  && modelRun.modelSelects[0].provider === 'magpie' && modelRun.modelSelects[0].model === 'flash')
expect('the model chip follows the chosen model', modelAfter.includes('dsh-cli-cmodel')
  && nodeText(chipOf(modelRun, 'dsh-cli-cmodel')).includes('Flash'))
// 1.0.16 removed the per-switch transcript line: the chip already carries the
// model, and one permanent line per switch is pure noise.
expect('choosing a model writes no transcript line', !modelAfter.includes('model → ')
  && !modelAfter.includes('model →'))

// --- 1.0.12: reasoning effort lives in the model menu ------------------------
// One extra 32px row under the same list: ↑/↓ move the model highlight, ←/→
// step a *draft* level, Enter is the single Host write, and the chip updates
// from that response. No second overlay, no second renderer.
const effortModels = [{
  id: 'magpie',
  models: [
    { id: 'flash', name: 'Flash', reasoning: { efforts: [
      { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' },
    ] } },
    { id: 'pro', name: 'Pro', reasoning: { efforts: [
      { id: 'low', name: 'Low' }, { id: 'max', name: 'Max' },
    ], defaultEffort: 'max' } },
    { id: 'plain', name: 'Plain' },
  ],
}]
const effortRun = build('cards', {
  models: effortModels,
  modelSelection: { lastUsed: { provider: 'magpie', model: 'flash', reasoningEffort: 'max' }, pending: null },
})
effortRun.rerender()
const effortChip = chipOf(effortRun, 'dsh-cli-cmodel')
if (effortChip !== undefined) effortChip.props.onClick()
effortRun.rerender()
await tick(20)
const effortOpen = effortRun.rerender()
effortRun.rerender()
const effortRowOf = built => built.getElements().find(node => node.type === 'div'
  && String(node.props.className || '').split(' ').includes('dsh-cli-menu-effort'))
const effortStepButtons = built => built.getElements().filter(node => node.type === 'button'
  && String(node.props.className || '').includes('dsh-cli-menu-effort-step'))
const activeRowText = built => {
  const row = built.getElements().find(node => node.type === 'button'
    && String(node.props.className || '').includes('dsh-cli-menu-row is-active'))
  return row === undefined ? '' : nodeText(row)
}
const pressMenuKey = (built, key) => {
  const handler = built.getKeyHandlers()[0] && built.getKeyHandlers()[0].props.onKeyDown
  if (handler === undefined) return false
  handler({ key, nativeEvent: {}, preventDefault() {}, target: null })
  return true
}
expect('the model menu renders the effort row inside the menu body',
  effortOpen.includes('dsh-cli-menu-effort') && effortRowOf(effortRun) !== undefined)
expect('the effort row opens on the level in force',
  effortRowOf(effortRun) !== undefined && nodeText(effortRowOf(effortRun)).includes('max'))
expect('the effort row is one 32px row with the menu insets and type',
  /\.dsh-cli-menu-effort \{[^}]*height: 32px; padding: 0 12px;/.test(SRC)
  && /\.dsh-cli-menu-effort \{[^}]*font-size: 13px; line-height: 20px;/.test(SRC)
  && SRC.includes('.dsh-cli-menu-after { box-sizing: border-box; padding: 0 6px; }'))
expect('the effort row has two mouse-reachable step buttons', effortStepButtons(effortRun).length === 2)
pressMenuKey(effortRun, 'ArrowLeft')
effortRun.rerender()
expect('← lowers the pending level', nodeText(effortRowOf(effortRun)).includes('high'))
expect('← does not write through the Host', effortRun.modelSelects.length === 0)
pressMenuKey(effortRun, 'ArrowLeft')
effortRun.rerender()
expect('a second ← reaches low', nodeText(effortRowOf(effortRun)).includes('low'))
pressMenuKey(effortRun, 'ArrowRight')
effortRun.rerender()
expect('→ raises back to high', nodeText(effortRowOf(effortRun)).includes('high'))
expect('←/→ leave the model highlight alone', activeRowText(effortRun).includes('Flash'))
pressMenuKey(effortRun, 'ArrowDown')
effortRun.rerender()
effortRun.rerender()
expect('↓ moves only the model highlight', activeRowText(effortRun).includes('Pro'))
expect('↓ never writes a model selection', effortRun.modelSelects.length === 0)
expect('browsing models leaves the pending level alone', nodeText(effortRowOf(effortRun)).includes('high'))
pressMenuKey(effortRun, 'Enter')
await tick(20)
const effortAfter = effortRun.rerender()
expect('Enter writes model and effort in one selectModel request',
  effortRun.modelSelects.length === 1
  && effortRun.modelSelects[0].provider === 'magpie'
  && effortRun.modelSelects[0].model === 'pro'
  && effortRun.modelSelects[0].reasoningEffort === 'max')
expect('Enter closes the menu', !effortAfter.includes('class="dsh-cli-menu-body'))
expect('the chip updates immediately with the committed level',
  nodeText(chipOf(effortRun, 'dsh-cli-cmodel')).includes('Pro · max'))
// Reopen and use the mouse: the ‹ button steps the draft, it never writes.
if (chipOf(effortRun, 'dsh-cli-cmodel') !== undefined) chipOf(effortRun, 'dsh-cli-cmodel').props.onClick()
effortRun.rerender()
await tick(20)
effortRun.rerender()
const stepButtons = effortStepButtons(effortRun)
if (stepButtons[0] !== undefined) stepButtons[0].props.onClick({ preventDefault() {} })
effortRun.rerender()
expect('the ‹ button steps the pending level', nodeText(effortRowOf(effortRun)).includes('low'))
expect('the ‹ button does not write through the Host', effortRun.modelSelects.length === 1)
// A Session model that declares no reasoning levels shows the provider
// default and disables both arrows.
const plainRun = build('cards', {
  models: [{ id: 'magpie', models: [{ id: 'plain', name: 'Plain' }] }],
  modelSelection: { lastUsed: { provider: 'magpie', model: 'plain' }, pending: null },
})
plainRun.rerender()
const plainChip = chipOf(plainRun, 'dsh-cli-cmodel')
if (plainChip !== undefined) plainChip.props.onClick()
plainRun.rerender()
await tick(20)
plainRun.rerender()
plainRun.rerender()
expect('a model without effort levels shows the provider default',
  nodeText(effortRowOf(plainRun)).includes('overlay.effortDefault'))
expect('a model without effort levels disables both arrows',
  effortStepButtons(plainRun).every(node => node.props.disabled === true))
expect('the footer names both axes', effortOpen.includes('overlay.modelFoot'))
expect('the footer copy names ←→ and the effort', SRC.includes('↑↓ 模型 · ←→ 强度 · Enter 确认 · Esc 关闭')
  && SRC.includes('\\u2190\\u2192 effort'))
const localeEn = JSON.parse(fs.readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
const localeZh = JSON.parse(fs.readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
const effortLocaleKeys = ['overlay.effort', 'overlay.effortDefault', 'overlay.effortLower', 'overlay.effortRaise']
expect('both locale files carry the effort copy under the same keys',
  effortLocaleKeys.every(key => typeof localeEn.strings[key] === 'string' && typeof localeZh.strings[key] === 'string')
  && localeEn.strings['overlay.effort'] !== localeZh.strings['overlay.effort'])
expect('the two locale dictionaries keep identical key sets',
  Object.keys(localeEn.strings).sort().join(',') === Object.keys(localeZh.strings).sort().join(','))
// The caret keeps ←/→ whenever typed text is focused; the table declines the key.
expect('the effort arrows consult the caret guard',
  /ArrowLeft: \(event, view\) => \{\s*if \(typeof view\.effortKeysFree === 'function' && !view\.effortKeysFree\(\)\) return false/.test(SRC))

// --- 1.0.18: provider groups, and the highlight walks over their titles ----
// One 12px title per provider, model rows carry their own name only, and the
// active index counts models: ↑/↓ cross groups without ever landing on a
// header. The headers are not options (no role, no selection, no click).
const groupedRun = build('cards', {
  models: [
    { id: 'magpie', name: 'Magpie', models: [
      { id: 'flash', name: 'Flash' },
      { id: 'pro', name: 'Pro' },
    ] },
    { id: 'deepseek-account', name: 'DeepSeek Account', models: [
      { id: 'v4-flash', name: 'DeepSeek-V4.1-Flash' },
      { id: 'v4-pro', name: 'DeepSeek-V4-Pro' },
    ] },
  ],
  modelSelection: { lastUsed: { provider: 'magpie', model: 'flash' }, pending: null },
})
groupedRun.rerender()
const groupedChip = chipOf(groupedRun, 'dsh-cli-cmodel')
if (groupedChip !== undefined) groupedChip.props.onClick()
groupedRun.rerender()
await tick(20)
groupedRun.rerender()
const groupedHtml = groupedRun.rerender()
const groupHeaders = groupedRun.getElements().filter(node => node.type === 'div'
  && String(node.props.className || '') === 'dsh-cli-menu-group')
const groupedRows = groupedRun.getElements().filter(node => node.type === 'button'
  && String(node.props.className || '').includes('dsh-cli-menu-row'))
expect('the model menu draws one provider header per group',
  groupHeaders.length === 2
  && nodeText(groupHeaders[0]) === 'Magpie'
  && nodeText(groupHeaders[1]) === 'DeepSeek Account')
expect('group headers are not options: no role, no selection, no click',
  groupHeaders.every(node => node.props.role === 'presentation'
    && node.props['aria-selected'] === undefined
    && node.props.onClick === undefined))
expect('model rows show the model name without the provider prefix',
  groupedRows.length === 4
  && groupedRows.every(node => !nodeText(node).includes(' / '))
  && nodeText(groupedRows[0]).includes('Flash'))
expect('the header sits between the two groups in source order',
  groupedHtml.indexOf('class="dsh-cli-menu-group"') < groupedHtml.indexOf('class="dsh-cli-menu-row')
  && groupedHtml.indexOf('DeepSeek-V4.1-Flash') > groupedHtml.indexOf('DeepSeek Account'))
const activeName = built => activeRowText(built).replace('\u2713', '')
const walk = []
for (let step = 0; step < 3; step += 1) {
  walk.push(activeName(groupedRun))
  pressMenuKey(groupedRun, 'ArrowDown')
  groupedRun.rerender()
}
walk.push(activeName(groupedRun))
expect('↓ crosses a group boundary without stopping on the header',
  walk.join('|') === 'Flash|Pro|DeepSeek-V4.1-Flash|DeepSeek-V4-Pro')
const back = []
for (let step = 0; step < 3; step += 1) {
  back.push(activeName(groupedRun))
  pressMenuKey(groupedRun, 'ArrowUp')
  groupedRun.rerender()
}
back.push(activeName(groupedRun))
expect('↑ crosses back over the header too',
  back.join('|') === 'DeepSeek-V4-Pro|DeepSeek-V4.1-Flash|Pro|Flash')
expect('the menu is 380px wide and clamps at 60vw/420px',
  /\.dsh-cli-menu\.dsh-cli-menu-preset \{[^}]*width: 380px;/.test(SRC)
  && SRC.includes('min-width: min(260px, calc(100% - 16px))')
  && SRC.includes('max-width: min(420px, 60vw, calc(100% - 16px))'))
expect('the selected row scrolls into view and rewinds its clipped label',
  SRC.includes("row.scrollIntoView({ inline: 'nearest', block: 'nearest' })")
  && SRC.includes('label.scrollLeft = overflow')
  && SRC.includes('ref: index === active ? revealMenuRow : undefined'))
// 1.0.23: the `/` palette is a different list from the preset menu, and it had
// no scroll at all. A stable ref fires only when the active row mounts or the
// highlight moves to another row, so a plain re-render cannot re-scroll it.
expect('the / palette scrolls the active row when the highlight moves',
  SRC.includes('function revealActiveRow(row)')
  && SRC.includes("row.scrollIntoView({ block: 'nearest', inline: 'nearest' })")
  && SRC.includes('ref: active ? revealActiveRow : undefined')
  && SRC.includes("className: 'dsh-cli-matches dsh-cli-palette', ref: view.commandsListRef")
  && SRC.includes('if (list) list.scrollTop = 0'))
// 1.0.27: the palette showed seven rows (168px) inside a menu capped at 42vh.
// It is the one list that gets the tall cap, and the menu box drops its own cap
// so the taller list is never cut; a max-height keeps a short query compact.
expect('the / palette holds ten-plus rows and the menu stops capping it',
  SRC.includes('.dsh-cli-matches.dsh-cli-palette { max-height: min(60vh, 560px); }')
  && SRC.includes('.dsh-cli-menu.dsh-cli-menu-palette { max-height: none; }')
  && SRC.includes("className: 'dsh-cli-matches dsh-cli-palette'"))
// 1.0.27: a short window clipped the /status tail with no scrollbar at all. The
// dialog (inset 0) is the scrollport now, with the page keys writing it.
expect('a dialog scrolls inside the layer instead of clipping its tail',
  /\.dsh-cli-dialog \{[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;/.test(SRC)
  && /\.dsh-cli-dialog \{[^}]*padding-bottom: 16px;/.test(SRC)
  && SRC.includes('ref: isMenuOverlay ? undefined : overlayRef')
  && /\.dsh-cli-status \{[^}]*flex: none;/.test(SRC)
  && /PageDown: \(event, view\) => \{ event\.preventDefault\(\); view\.overlayScroll\('pageDown'\) \}/.test(SRC)
  && /PageUp: \(event, view\) => \{ event\.preventDefault\(\); view\.overlayScroll\('pageUp'\) \}/.test(SRC)
  && /Home: \(event, view\) => \{ event\.preventDefault\(\); view\.overlayScroll\('top'\) \}/.test(SRC)
  && /End: \(event, view\) => \{ event\.preventDefault\(\); view\.overlayScroll\('bottom'\) \}/.test(SRC))
expect('the header uses the measured 12px secondary title',
  /\.dsh-cli-menu-group \{[^}]*padding: 6px 12px;/.test(SRC)
  && /\.dsh-cli-menu-group \{[^}]*font-size: 12px;/.test(SRC)
  && /\.dsh-cli-menu-group \{[^}]*line-height: 24px;/.test(SRC)
  && /\.dsh-cli-menu-group \{[^}]*color: var\(--dsw-alias-label-secondary\)/.test(SRC))
expect('groups are separated by 4px, not by a rule',
  SRC.includes('.dsh-cli-menu-group:not(:first-child) { margin-top: 4px; }')
  && SRC.includes("className: 'dsh-cli-menu-rule'"))

// --- 1.0.5: layout contract ------------------------------------------------
expect('the root is a two-row grid', /\.dsh-cli-root \{[^}]*display: grid/.test(SRC) && SRC.includes('grid-template-rows: auto minmax(0, 1fr)'))
expect('the content region is grid row 2', SRC.includes('.dsh-cli-content { grid-row: 2;'))
expect('the transcript is wrapped in the full-width column', /class="dsh-cli-flow"[^>]*><div class="dsh-cli-column"/.test(parityHtml.native) || parityHtml.native.includes('class="dsh-cli-column"'))
expect('the column fills the pane instead of a centred cap', SRC.includes('.dsh-cli-column { width: 100%; max-width: none; margin: 0;') && SRC.includes('padding: 16px 12px 24px;') && !SRC.includes('--dcli-column') && !SRC.includes('margin: 0 auto'))

// K1 layout: the embedded host transcript owns the pane width (the host's
// capped, auto-centred column is cancelled), and the host's own 24px scroll
// gutter is removed so the CLI's 14px padding is the only inset.
expect('the embed cancels the host capped column and its gutter', SRC.includes('.dsh-cli-embed { flex: 1 1 auto; height: 100%;') && SRC.includes('--dsh-chat-content-width: 100%;') && SRC.includes(':has(> [class*="column"]) { padding-left: 0 !important;') && SRC.includes('max-width: none !important; width: 100% !important;'))
// K2 height: the embed stops at the measured composer edge; the host scroll
// body is a bounded scrollport, and both composer seats are hidden.
expect('the embed viewport ends at the composer and only the input card is hidden', SRC.includes('bottom: var(--dcli-composer-bottom, 104px); height: auto;') && SRC.includes('[data-conversation-scroll] { flex: 1 1 auto; min-height: 0; height: 100%; overflow-y: auto; }') && SRC.includes('[data-slot="conversation.composer.bar"] > div > div:has([contenteditable]) { display: none !important; }') && SRC.includes("root.style.setProperty('--dcli-composer-bottom',"))
// K3 fallback: when the host occurrence paints no <img> while our own model
// carries image rows, native mode must fall back to renderNative (thumbnails).
expect('native embed falls back to renderNative when host images do not render', SRC.includes("onFail('no-images')") && SRC.includes("expectImages: nativeRows.some(row => row && row.tone === 'image')") && SRC.includes('expectImages === true && content.querySelectorAll'))
// K4 mode switch: the mode is on the root (embed has no column) and the embed
// attribute resets to `none` the moment native mode is left.
expect('mode switch resets the embed attribute and records the mode', SRC.includes("'data-native-embed': mode === 'native' ? (embedActive ? 'host' : 'fallback') : 'none',") && SRC.includes("'data-mode': mode,") && SRC.includes('embedActive && mode === \'native\''))
expect('the table fills the column and scrolls inside its own box', SRC.includes('.dsh-cli-table-wrap { width: 100%; overflow-x: auto; }') && SRC.includes('.dsh-cli-table { width: 100%;'))
expect('the user bubble is capped relative to the full width', SRC.includes('.dsh-cli-native-bubble { max-width: min(100%, 82%);'))
// The optional Host markdown facade: one funnel, a guarded require, and the
// hand-written parser still behind it when the module is missing.
expect('the Host markdown facade is guarded and optional',
  SRC.includes("loader('@deepseek-ai/dsh-client-ui-primitives')")
  && SRC.includes('const HOST_UI = loadHostUi(require)')
  && SRC.includes("console.info(`[dsh-cli-panel] host markdown: ${HOST_UI === null ? 'fallback' : 'on'}`)"))
expect('the funnel renders the Host component when it is available',
  SRC.includes('if (HOST_UI !== null) {')
  && SRC.includes('h(HostMarkdown, {')
  && SRC.includes('createHostMarkdown(React, h, HOST_UI.MarkdownText)')
  && SRC.includes("variant: 'compact'"))
expect('the funnel falls back to markdownBlocks when the Host is missing',
  SRC.includes('return markdownCache.render(key, () => markdownBlocks(h, text, prefix, settings))')
  && SRC.includes('return markdownBlocks(h, text, prefix, settings)'))
expect('the Host body is the only markdown body (the fallback pre never rides beside it)',
  SRC.includes("className: 'dsh-cli-md-host'")
  && SRC.includes('h(MarkdownText, hostMarkdownProps(text, labels, streaming))'))
expect('the model chip cannot stay on a stale catalogue title',
  SRC.includes("setModelTitle('')")
  && SRC.indexOf("setModelTitle('')") < SRC.indexOf('sessionService.modelCatalog().then(result => {', SRC.indexOf("const [modelTitle, setModelTitle]")))
expect('the Host labels are memoised, never rebuilt per frame',
  SRC.includes('const hostLabels = React.useMemo(() => ({')
  && SRC.includes("copiedLabel: t('row.copied')")
  && SRC.includes("unwrapLabel: t('code.unwrap')"))
expect('the code surfaces read the host markdown tokens', SRC.includes('--dcli-code-bg: var(--dsw-alias-markdown-code-block, #F9FAFB)') && SRC.includes('--dcli-code-inline: var(--dsw-alias-markdown-inline-code, #FAFAFA)'))
expect('inline code uses the measured .5px ring', SRC.includes('border: 0.5px solid var(--dcli-rule); border-radius: 8px; padding: 0 5px;'))
expect('table rows use a .5px rule, not a 1px frame', SRC.includes('border-bottom: 0.5px solid var(--dsw-alias-border-l2, #0000001a)') && !SRC.includes('border-bottom: 1px solid var(--dcli-rule)'))
expect('the code banner uses the measured 9/14 padding', SRC.includes('.dsh-cli-native-code-bar { display: flex; align-items: center; gap: 12px; padding: 9px 14px;'))
expect('an expanded tool call is a code block, not a bordered card', SRC.includes('margin: 4px 0 11px; padding: 6px 22px 20px; border: 0; border-radius: 16px;'))
expect('N6: the host statistics dock keeps its natural flow and the CLI row aligns beside it', SRC.includes('.dsh-cli-statline { position: absolute;') && SRC.includes('bottom: 8px; }') && SRC.includes('[data-slot="conversation.input.dock"] { display: none !important; }') && !SRC.includes('data-composer-seat] { display') && !SRC.includes('data-composer-seat] { transform') && !SRC.includes('data-composer-seat] { position') && !SRC.includes('data-composer-seat] { z-index'))
// 1.0.27: A+D — the composer is the light sheet, the typed line is the white
// card. The old 28px floating card radius moved onto the input card (12px).
expect('the composer is a light sheet with the white input card on top',
  /class="dsh-cli-composer"/.test(SRC) === false
  && SRC.includes('border-radius: 14px; padding: 8px 6px 2px;')
  && SRC.includes('background-color: var(--dsw-alias-bg-base, #ffffff);')
  && SRC.includes('background-image: linear-gradient(180deg,')
  && SRC.includes('.dsh-cli-input { display: flex; align-items: flex-start; gap: 8px; flex: none;')
  && SRC.includes('border-radius: 12px;')
  && SRC.includes('box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);'))
expect('the composer is painted, not a grid row', SRC.includes('.dsh-cli-composer { position: absolute;'))
expect('the overlay layer is absolute and click-through', SRC.includes('.dsh-cli-layer { position: absolute; inset: 0; z-index: 20; pointer-events: none; }'))
expect('the input cap has one source', SRC.includes('--dcli-input-max: 168px') && !SRC.includes('Math.min(node.scrollHeight, 260)'))
expect('the mode switcher is in the composer, never the top row', SRC.includes('.dsh-cli-mode-switch { display: inline-flex;') && !SRC.includes('.dsh-cli-view-mode'))
expect('native mode embeds the host conversation behind an explicit switch', SRC.includes("kit.renderFactorySlot('conversation.content'")
  && SRC.includes("variant: 'embedded'") && SRC.includes("'data-native-embed'") && SRC.includes('function embedRequested()'))
expect('native embed falls back to renderNative', SRC.includes('embedFallbackReason(embedKit') && SRC.includes('setEmbedBroken(reason)')
  && SRC.includes("native: () => h('div', { key: 'native', className: 'dsh-cli-native' }, renderNative(nativeRows, now))"))
expect('the embed retain is pane-owned, not component-owned', SRC.includes('useEmbedReference(embedRegistry, sessionId)')
  && SRC.includes('releaseOwner(') && !SRC.includes('cliEmbedProbe'))
expect('native uses the measured body shape', SRC.includes('font-size: 14px; line-height: 24px; color: var(--dsw-alias-label-primary); }'))
expect('native bubble uses the measured surface', SRC.includes('background: var(--dcli-bubble)') && SRC.includes('border-radius: 20px'))
expect('native table has no zebra and no outer frame', SRC.includes('.dsh-cli-native .dsh-cli-table tbody tr:nth-child(even) { background: transparent; }'))
expect('native table cells use 10/16 with edge cells trimmed', SRC.includes('padding: 10px 16px;') && SRC.includes('.dsh-cli-native .dsh-cli-table tr > :first-child { padding-left: 0; }'))
expect('native code block uses the measured frame', SRC.includes('border-radius: 16px; overflow: hidden;') && SRC.includes('padding: 6px 22px 20px;'))
expect('native thinking shows a preview, not a char count', SRC.includes("`${t('native.think')}${previewText === '' ? '' : `  ${previewText}`}`"))
expect('the status row leaves statistics to the host', !SRC.includes('dsh-cli-stat-run') && !SRC.includes('function ActivityLine') && SRC.includes('function StatusRow(') && SRC.includes('StatusLine'))
expect('the session picker keeps its own column layout', SRC.includes("className: 'dsh-cli-root dsh-cli-picker'") && SRC.includes('.dsh-cli-picker { display: flex; flex-direction: column; }'))
expect('the view host lets CSS own the height', SRC.includes('.dsh-cli-view-host { display: flex; flex-direction: column; flex: 1 1 0;') && SRC.includes("style: height === null ? undefined : { maxHeight: `${height}px` }"))

// --- 1.0.10: one streaming block at full width ----------------------------
const STREAM_ENTRIES = [
  { type: 'event', event: { type: 'turn/start', data: { turn: 1 } } },
  { type: 'event', event: { type: 'step/start', data: { turn: 1, step: 1 } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: '流式' } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: '回答' } } },
  { type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: '只有一个块' } } },
]
const streamNativeHtml = build('native', { entries: STREAM_ENTRIES }).getHtml()
expect('streaming deltas must render one native answer block', (streamNativeHtml.match(/class="dsh-cli-native-answer"/g) || []).length === 1)
expect('streaming deltas must render one markdown paragraph', (streamNativeHtml.match(/class="dsh-cli-p"/g) || []).length === 1)
expect('streaming deltas must concatenate exactly', streamNativeHtml.includes('流式回答只有一个块'))
const streamCardsHtml = build('cards', { entries: STREAM_ENTRIES }).getHtml()
expect('streaming deltas must render one assistant card', (streamCardsHtml.match(/class="dsh-cli-card assistant"/g) || []).length === 1)
const streamLogHtml = build('log', { entries: STREAM_ENTRIES }).getHtml()
expect('streaming deltas must render one assistant log row', (streamLogHtml.match(/class="dsh-cli-row assistant\b/g) || []).length === 1)
expect('the assistant answer forces full width, never fit-content', SRC.includes('.dsh-cli-native-answer { display: block; margin: 16px 0 0; align-self: stretch;')
  && SRC.includes('width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; }')
  && !/\.dsh-cli-native-answer \{[^}]*fit-content/.test(SRC)
  && !/\.dsh-cli-native-answer \{[^}]*inline-block/.test(SRC))
const halfFenceHtml = build('native', {
  entries: [{ type: 'transient', event: { type: 'assistant/live-chunk', data: { chunk: '前半段\n```js\nconst a = 1' } } }],
}).getHtml()
expect('a half-written fence streams as one plain block', halfFenceHtml.includes('class="dsh-cli-native-stream"')
  && !halfFenceHtml.includes('class="dsh-cli-native-code"'))

// --- 1.0.10: the open overlay owns the arrows ------------------------------
const OVERLAY_HITS = [
  { sessionId: 's-one', cwd: '/tmp/a', text: '第一条历史', at: Date.now() - 1000 },
  { sessionId: 's-two', cwd: '/tmp/b', text: '第二条历史', at: Date.now() - 2000 },
  { sessionId: 's-three', cwd: '/tmp/c', text: '第三条历史', at: Date.now() - 3000 },
]
const overlayOwns = build('native', { remoteHits: OVERLAY_HITS })
openHistory(overlayOwns)
await new Promise(resolve => setTimeout(resolve, 300))
overlayOwns.rerender()
const activeOverlayRow = () => {
  const node = overlayOwns.getElements().find(item => String(item.props.className || '').includes('dsh-cli-match-active'))
  return nodeText(node).trim()
}
const textareaValue = () => String((textareaOf(overlayOwns) || { props: {} }).props.value || '')
// 1.0.30: the overlay is one flat list and the highlighted row itself is the
// full-text view, so there is no preview node to compare against.
expect('Ctrl+R renders the history rows without a preview pane',
  overlayOwns.getElements().some(item => String(item.props.className || '').includes('dsh-cli-hist-list'))
  && !overlayOwns.getElements().some(item => String(item.props.className || '').includes('dsh-cli-hist-preview')))
expect('the highlighted row shows the full prompt text', activeOverlayRow().includes('第一条历史'))
expect('Ctrl+R leaves the composer empty', textareaValue() === '')
const textareaKeyDown = overlayOwns.getKeyHandlers()[0].props.onKeyDown
const overlayKey = key => {
  textareaKeyDown({
    key, nativeEvent: {}, target: textareaOf(overlayOwns), preventDefault() {},
    currentTarget: textareaOf(overlayOwns),
  })
  overlayOwns.rerender()
}
const firstActive = activeOverlayRow()
overlayKey('ArrowDown')
expect('ArrowDown on the composer goes to the overlay, not historyWalk', textareaValue() === '')
expect('ArrowDown moves the overlay selection', activeOverlayRow() !== firstActive)
expect('the highlight follows the rows, not a second pane', activeOverlayRow() !== '')
const afterDown = activeOverlayRow()
overlayKey('ArrowUp')
expect('ArrowUp on the composer still routes through the overlay', textareaValue() === '')
expect('ArrowUp moves the overlay selection again', activeOverlayRow() !== afterDown)
expect('ArrowUp never writes the recalled prompt into the composer', textareaValue() === '')
overlayKey('Escape')
expect('Escape closes the history overlay', !overlayOwns.getHtml().includes('class="dsh-cli-hist"'))

// --- 1.0.11: image thumbnails and the layer preview -----------------------
const imageEntry = count => [{
  type: 'event',
  event: {
    type: 'user/message', seq: 1,
    data: {
      content: [
        ...Array.from({ length: count }, (_, index) => ({
          type: 'image',
          attachment: {
            attachmentId: `sha256:${String(index + 10).repeat(64).slice(0, 64)}`,
            mediaType: 'image/png',
            width: 480,
            height: 320,
            bytes: 1024,
            name: `shot-${index + 1}.png`,
          },
        })),
        { type: 'text', text: 'look at this' },
      ],
      source: { kind: 'user' },
      role: 'user',
    },
  },
}]
const imageRun = build('native', { entries: imageEntry(1) })
const imageHtml = imageRun.rerender()
const thumbOf = built => built.getElements().find(node => node.type === 'button'
  && String(node.props.className || '') === 'dsh-cli-thumb')
expect('a user image block renders a thumbnail button', thumbOf(imageRun) !== undefined)
expect('the thumbnail points at the attachment route', imageHtml.includes('/api/dsh-cli/attachment?sha=')
  && imageHtml.includes('class="dsh-cli-thumb-img"'))
expect('the thumbnail caps at 120px and keeps its ratio', SRC.includes('.dsh-cli-thumb-img {')
  && SRC.includes('max-height: 120px;') && SRC.includes('object-fit: contain;')
  && SRC.includes('width: auto; height: auto;'))
expect('a single image has no count badge', !imageHtml.includes('class="dsh-cli-thumbs-count"'))
const singleThumb = thumbOf(imageRun)
if (singleThumb !== undefined) singleThumb.props.onClick()
const lightboxHtml = imageRun.rerender()
expect('clicking a thumbnail renders the preview layer', lightboxHtml.includes('class="dsh-cli-lightbox"'))
expect('the preview is painted inside the absolute layer',
  lightboxHtml.indexOf('class="dsh-cli-layer"') >= 0
  && lightboxHtml.indexOf('class="dsh-cli-layer"') < lightboxHtml.indexOf('class="dsh-cli-lightbox"'))
const imageKeyDown = imageRun.getKeyHandlers()[0].props.onKeyDown
const imageKey = key => {
  imageKeyDown({
    key, nativeEvent: {}, target: textareaOf(imageRun), preventDefault() {},
    currentTarget: textareaOf(imageRun),
  })
  imageRun.rerender()
}
imageKey('Escape')
expect('Escape closes the image preview', !imageRun.rerender().includes('class="dsh-cli-lightbox"'))

const multiRun = build('native', { entries: imageEntry(2) })
const multiHtml = multiRun.rerender()
expect('several images show the count badge', multiHtml.includes('class="dsh-cli-thumbs-count"')
  && multiHtml.includes('>2</span>'))
const multiThumbs = multiRun.getElements().filter(node => node.type === 'button'
  && String(node.props.className || '') === 'dsh-cli-thumb')
if (multiThumbs.length > 0) multiThumbs[0].props.onClick()
multiRun.rerender()
const multiKeyDown = multiRun.getKeyHandlers()[0].props.onKeyDown
const multiKey = key => {
  multiKeyDown({
    key, nativeEvent: {}, target: textareaOf(multiRun), preventDefault() {},
    currentTarget: textareaOf(multiRun),
  })
  multiRun.rerender()
}
expect('the preview starts on the first of several images', multiRun.rerender().includes('1 / 2'))
multiKey('ArrowRight')
expect('ArrowRight steps to the next image', multiRun.rerender().includes('2 / 2'))
multiKey('ArrowLeft')
expect('ArrowLeft steps back', multiRun.rerender().includes('1 / 2'))
const backdrop = multiRun.getElements().find(node => String(node.props.className || '') === 'dsh-cli-lightbox')
if (backdrop !== undefined) backdrop.props.onClick({ stopPropagation() {} })
expect('a backdrop click closes the preview', !multiRun.rerender().includes('class="dsh-cli-lightbox"'))

const brokenRun = build('native', { entries: imageEntry(1) })
brokenRun.rerender()
const brokenImg = brokenRun.getElements().find(node => node.type === 'img'
  && String(node.props.className || '') === 'dsh-cli-thumb-img')
if (brokenImg !== undefined) brokenImg.props.onError()
const brokenHtml = brokenRun.rerender()
expect('a failed thumbnail shows an icon and the file name', brokenHtml.includes('class="dsh-cli-thumb-fallback"')
  && brokenHtml.includes('shot-1.png') && !brokenHtml.includes('class="dsh-cli-thumb-img"'))


// --- 1.0.13: the terminal baseline (D-68 … D-95) --------------------------
// Every assertion below fails on 1.0.12: tool lines used to be JSON previews
// painted warn-yellow, results were 6-line plain text with the fold baked into
// the string, thinking had two markers plus a character count, and a Host
// injection rendered as a user bubble.
const LOG_ENTRIES = [
  { type: 'event', event: { type: 'turn/start', data: { turn: 1 }, time: 0 } },
  { type: 'event', event: { type: 'tool/call', data: { name: 'bash', callId: 'c1', arguments: JSON.stringify({ command: 'ls -la /etc | head -5' }) }, time: 100 } },
  { type: 'event', event: { type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'a\nb\nc\nd\ne' }] } }, time: 300 } },
  { type: 'event', event: { type: 'tool/call', data: { name: 'read', callId: 'c2', arguments: JSON.stringify({ file_path: '/etc/hosts' }) }, time: 400 } },
  { type: 'event', event: { type: 'tool/result', data: { message: { toolCallId: 'c2', content: [{ type: 'text', text: '127.0.0.1 localhost\n::1 localhost' }] } }, time: 500 } },
  { type: 'event', event: { type: 'tool/call', data: { name: 'write', callId: 'c3', arguments: JSON.stringify({ file_path: '/tmp/x.txt', content: 'one\ntwo\nthree' }) }, time: 600 } },
  { type: 'event', event: { type: 'tool/call', data: { name: 'edit', callId: 'c4', arguments: JSON.stringify({ file_path: '/tmp/x.txt', old_string: 'two', new_string: 'TWO' }) }, time: 700 } },
  { type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '先看渲染层' }] } }, time: 800 } },
  { type: 'event', event: { type: 'user/message', data: { content: [{ type: 'text', text: 'Background subagent ship-111 finished' }], source: { kind: 'subagent-settled' } }, time: 900 } },
  { type: 'event', event: { type: 'turn/end', data: { turn: 1 }, time: 5900 } },
]
const logToolHtml = build('log', { entries: LOG_ENTRIES }).getHtml()
const logToolBare = logToolHtml.replace(/<style[\s\S]*?<\/style>/g, '')
expect('D-68: the tool line is the record glyph, two columns, then the name',
  logToolHtml.includes('class="dsh-cli-log-prefix">⏺ </span><span key="l" class="dsh-cli-log-toolline">Bash(ls -la /etc | head -5)'))
expect('D-95: a tool line carries the typed argument, never a JSON preview',
  !logToolHtml.includes('command=') && !logToolHtml.includes('{&quot;') && !logToolHtml.includes('{"'))
expect('D-74: Read prints a line count instead of the file content',
  logToolHtml.includes('Read 2 lines') && !logToolHtml.includes('127.0.0.1 localhost'))
expect('D-75: Write prints Wrote N lines to <path>', logToolHtml.includes('Wrote 3 lines to /tmp/x.txt'))
expect('D-76: Update prints Updated <path> with N addition(s) and M removal(s)',
  logToolHtml.includes('Updated /tmp/x.txt with 1 addition and 1 removal'))
expect('D-79: the derived diff carries no fabricated line-number column',
  !logToolBare.includes('dsh-cli-diff-n') && logToolBare.includes('dsh-cli-log-diffline add')
  && logToolBare.includes('dsh-cli-log-diffline del'))
expect('D-71/D-72: results use the four-column prefix and fold after three lines',
  logToolHtml.includes('  ⎿\u00a0') && logToolHtml.includes('… +2 lines'))
expect('D-73: the fold is a details control, not a string in the body',
  /<details[^>]*class="dsh-cli-log-fold"[^>]*>/.test(logToolHtml))
expect('D-81: thinking has one marker and no character count',
  logToolHtml.includes('✻ ') && !logToolHtml.includes('⋯') && !logToolHtml.includes('思考 · '))
expect('D-89: the turn line is the Claude shape', /✻ 5\.9s/.test(logToolHtml))
expect('D-69: the log tool row is not painted with the warn token',
  SRC.includes('.dsh-cli-column[data-mode="log"] .dsh-cli-row.tool,')
  && SRC.includes('.dsh-cli-column[data-mode="log"] .dsh-cli-row.edit { color: var(--dsw-alias-label-primary)'))
expect('D-82: the thinking body has no left rule and a two-column indent',
  SRC.includes('.dsh-cli-log-think { border-left: 0; padding-left: 0;')
  && SRC.includes('.dsh-cli-log-thinkbody { margin: 0; padding: 2px 0 2px 2ch; border: 0;'))
expect('D-85: the group toggle says rows, never steps',
  SRC.includes("t('row.rows')") && SRC.includes('row.rowsFolded') && !SRC.includes("'row.steps'"))
const logInjectHtml = build('log', { entries: LOG_ENTRIES }).getHtml()
expect('D-58: a Host injection never becomes a ❯ row',
  !logInjectHtml.includes('❯ Background subagent') && logInjectHtml.includes('dsh-cli-note-inject'))
const cardsInjectHtml = build('cards', { entries: LOG_ENTRIES }).getHtml()
expect('D-45: a Host injection never becomes a user card',
  !cardsInjectHtml.includes('❯ Background subagent') && cardsInjectHtml.includes('dsh-cli-note-inject'))
const nativeInjectHtml = build('native', { entries: LOG_ENTRIES }).getHtml()
expect('D-33: a Host injection never becomes a native user bubble',
  !nativeInjectHtml.includes('❯ Background subagent') && nativeInjectHtml.includes('dsh-cli-note-inject'))

// --- 1.0.14: native tool cards, built per tool family ----------------------
// The card model reads `tool/call` arguments; the result is connected back
// through `message.source.callId` (the result event carries no tool name).
const longNotice = `Background job 42 started and will do nothing else
${'第二行：' + '注入内容'.repeat(40)}
第三行
第四行`
const cardEntries = [
  { type: 'event', event: { type: 'user/message', time: 100, data: { source: { kind: 'tool-jobs' }, content: [{ type: 'text', text: longNotice }] } } },
  {
    type: 'event',
    event: {
      type: 'tool/call',
      time: 1000,
      data: { callId: 'call-sub', name: 'subagent', arguments: JSON.stringify({ description: '重做日志模式输出设计', prompt: '仓库路径……\n第二段任务内容', name: 'log-mode-study' }) },
    },
  },
  { type: 'event', event: { type: 'tool/result', time: 4000, data: { message: { source: { callId: 'call-sub' }, content: [{ type: 'text', text: 'started subagent log-mode-study' }] } } } },
  { type: 'event', event: { type: 'tool/call', time: 5000, data: { callId: 'call-bash', name: 'bash', arguments: JSON.stringify({ command: 'sleep 3', description: '等三秒' }) } } },
  { type: 'event', event: { type: 'tool/call', time: 6000, data: { callId: 'call-err', name: 'read', arguments: JSON.stringify({ file_path: '/tmp/nope.txt' }) } } },
  { type: 'event', event: { type: 'tool/result', time: 6100, data: { message: { source: { callId: 'call-err' }, isError: true, content: [{ type: 'text', text: 'ENOENT: no such file or directory' }] } } } },
]
const cardHtml = build('native', { entries: cardEntries }).getHtml()
const cardBare = cardHtml.replace(/<style[\s\S]*?<\/style>/g, '')
expect('a subagent call renders as a card keyed by tool name',
  cardBare.includes('class="dsh-cli-native-tool"') && cardBare.includes('data-tool="subagent"'))
expect('the card carries the call id the result was connected to',
  cardBare.includes('data-call-id="call-sub"') && cardBare.includes('title="tool.title.subagent"') === false)
expect('the settled card is marked ok', /data-tool="subagent"[^>]*data-state="ok"/.test(cardBare))
expect('the running call is marked running', /data-tool="bash"[^>]*data-state="running"/.test(cardBare))
expect('the failed call is marked error', /data-tool="read"[^>]*data-state="error"/.test(cardBare))
expect('the running card ticks its own elapsed field',
  /class="dsh-cli-tool-status is-running">tool\.status\.started \u00B7 tool\.elapsed \d+s/.test(cardBare))
expect('the settled card shows a duration too',
  /class="dsh-cli-tool-status">tool\.status\.done \u00B7 tool\.elapsed 3s/.test(cardBare))
// The field grid: two dt/dd pairs, each with its own data-field anchor.
expect('the subagent card has a field grid',
  cardBare.includes('class="dsh-cli-tool-fields"'))
expect('each field has its own data-field key',
  cardBare.includes('data-field="description"') && cardBare.includes('data-field="name"') && cardBare.includes('data-field="id"'))
expect('the description field carries the raw argument text',
  cardBare.includes('重做日志模式输出设计'))
expect('the field value is never a JSON dump', !/data-field="[^"]+"[^>]*>\s*\{\s*"/.test(cardBare))
expect('the subagent prompt is a foldable 任务内容 block',
  cardBare.includes('class="dsh-cli-tool-block"') && cardBare.includes('tool.field.task') && cardBare.includes('第二段任务内容'))
expect('the result area says 调用结果 and offers 查看',
  cardBare.includes('class="dsh-cli-tool-result-label">tool.result') && /class="dsh-cli-tool-view" aria-expanded="false" title="tool.viewHint">tool\.view/.test(cardBare))
expect('the failed result area is marked for the red styling',
  cardBare.includes('class="dsh-cli-tool-result" data-failed="true"'))
expect('the failure renders five lines by default (D-80)',
  SRC.includes("if (result.failed === true) {\n        const shown = 5"))
expect('a failed result keeps the error colour token on the card',
  SRC.includes('.dsh-cli-tool-result[data-failed="true"] .dsh-cli-tool-result-body') && SRC.includes('var(--dsw-alias-state-error-primary)'))
// One card per call, not one per result event (the 1.0.13 bug).
expect('the result event does not paint a second card', (cardBare.match(/class="dsh-cli-native-tool"/g) || []).length === 3)
expect('the tool-result fold is inside the card', /class="dsh-cli-tool-result"[\s\S]*class="dsh-cli-native-tool-result"/.test(cardBare))

// --- 1.0.14: the injected notice's fold control is discoverable ------------
// C3 walks from the text node to the nearest class matching /note-inject|inject/
// and then looks for a button inside it: the text span must therefore not carry
// that class itself.
const noticeChunk = cardBare.slice(cardBare.indexOf('dsh-cli-note-inject'), cardBare.indexOf('dsh-cli-note-inject') + 1200)
expect('the long injection is clamped to three lines', cardBare.includes('dsh-cli-notice-text is-clamped'))
expect('the injection exposes a keyboard-reachable expand button',
  /<button[^>]*class="dsh-cli-notice-more"[^>]*aria-expanded="false"/.test(cardBare))
expect('only the notice root carries the note-inject class', (cardBare.match(/note-inject/g) || []).length === 1)
expect('the notice text span is outside the note-inject namespace', cardBare.includes('dsh-cli-notice-text') && !cardBare.includes('dsh-cli-note-inject-text'))
expect('the notice markup keeps its text inside the root', noticeChunk.includes('dsh-cli-notice-text'))

// --- 1.0.14: a running card's clock advances -------------------------------
const tickNow = 1700000000000
const realNow = Date.now
Date.now = () => tickNow
const tickEntries = [{
  type: 'event',
  event: { type: 'tool/call', time: tickNow - 4000, callId: 'tick-1', data: { callId: 'tick-1', name: 'bash', arguments: JSON.stringify({ command: 'sleep 600' }) } },
}]
const tickRun = build('native', { entries: tickEntries })
const tickFirst = String(tickRun.getHtml())
Date.now = () => tickNow + 3000
const tickSecond = String(tickRun.rerender())
Date.now = realNow
expect('a running card shows 已启动 plus a live elapsed field',
  /class="dsh-cli-tool-status is-running">tool\.status\.started \u00B7 tool\.elapsed 4s/.test(tickFirst))
expect('the elapsed field grows with the clock (4s -> 7s)',
  /class="dsh-cli-tool-status is-running">tool\.status\.started \u00B7 tool\.elapsed 7s/.test(tickSecond))

// --- 1.0.16: todos, background jobs, turn failures, controlled log folds --

// INFO-20: only the newest complete list paints; completed items are struck
// through, in-progress items use the accent colour, and >8 folds to 8 + `+N`.
const todoEntries = [
  { type: 'event', event: { type: 'todo/write', data: { todos: [{ content: 'old', status: 'pending' }] } } },
  { type: 'event', event: { type: 'todo/write', data: { todos: [
    { content: 'read', status: 'completed' },
    { content: 'write', status: 'in_progress' },
    { content: 'verify', status: 'pending' },
  ] } } },
]
const todoCards = build('cards', { entries: todoEntries })
const todoCardsHtml = todoCards.rerender()
expect('INFO-20: cards paints one newest todo card, never the replaced list',
  (todoCardsHtml.match(/class="dsh-cli-todo-card/g) || []).length === 1
  && todoCardsHtml.includes('data-todo-total="3"') && !todoCardsHtml.includes('>old<'))
expect('INFO-20: a completed item uses the struck-through class',
  todoCardsHtml.includes('dsh-cli-todo-item is-done') && todoCardsHtml.includes('dsh-cli-todo-item is-active'))
expect('INFO-20: native paints the same list as a block',
  build('native', { entries: todoEntries }).getHtml().includes('class="dsh-cli-todo-block"'))
const todoLogHtml = build('log', { entries: todoEntries }).getHtml()
expect('INFO-20: log paints ☐/☑ item rows and only one todo block',
  (todoLogHtml.match(/dsh-cli-log-todo"/g) || []).length === 1
  && todoLogHtml.includes('☑') && todoLogHtml.includes('☐') && todoLogHtml.includes('◐'))
const manyTodos = Array.from({ length: 10 }, (_, index) => ({ content: `task ${index + 1}`, status: index === 0 ? 'completed' : 'pending' }))
const foldedTodos = build('log', { entries: [{ type: 'event', event: { type: 'todo/write', data: { todos: manyTodos } } }] })
const foldedTodoHtml = foldedTodos.rerender()
expect('INFO-20: a list over eight folds to eight plus +N',
  (foldedTodoHtml.match(/class="dsh-cli-todo-item/g) || []).length === 8 && foldedTodoHtml.includes('+2'))
const todoMore = foldedTodos.getElements().find(node => String(node.props && node.props.className || '').includes('dsh-cli-todo-more'))
if (todoMore !== undefined) todoMore.props.onClick()
expect('INFO-20: +N expands through the shared expanded set',
  (foldedTodos.rerender().match(/class="dsh-cli-todo-item/g) || []).length === 10)

// INFO-17: registered + settled pair into one card, and the tool-jobs notice
// with the same jobId is not painted a second time.
const jobEntries = [
  { type: 'event', event: { type: 'job/registered', time: 1000, data: { jobId: 'bash-x', label: 'npm run check', kind: 'bash', startedAt: 1000 } } },
  { type: 'event', event: { type: 'user/message', time: 2000, data: {
    content: [{ type: 'text', text: 'background job bash-x (bash: npm run check) finished [status: completed, exit code: 0]. Output:\nok' }],
    source: { kind: 'tool-jobs', form: 'notice' },
  } } },
  { type: 'event', event: { type: 'job/settled', time: 3000, data: { jobId: 'bash-x', status: 'completed', startedAt: 1000, finishedAt: 3000, detail: 'exit code: 0' } } },
]
const jobNativeHtml = build('native', { entries: jobEntries }).getHtml()
expect('INFO-17: native paints exactly one card for the jobId',
  (jobNativeHtml.match(/data-job-id="bash-x"/g) || []).length === 1
  && jobNativeHtml.includes('dsh-cli-job-card') && jobNativeHtml.includes('data-job-state="done"'))
const bareOf = html => String(html).replace(/<style[\s\S]*?<\/style>/g, '')
expect('INFO-17: the paired tool-jobs notice is not painted again',
  !bareOf(jobNativeHtml).includes('dsh-cli-note-inject'))
const jobCardsHtml = build('cards', { entries: jobEntries }).getHtml()
expect('INFO-17: cards paints the same one card', (jobCardsHtml.match(/data-job-id="bash-x"/g) || []).length === 1)
const jobLogHtml = build('log', { entries: jobEntries }).getHtml()
expect('INFO-17: log paints one compact job marker with its status',
  jobLogHtml.includes('⏵') && jobLogHtml.includes('dsh-cli-job-log') && jobLogHtml.includes('·'))
const runningJob = build('native', { entries: [{
  type: 'event', event: { type: 'job/registered', time: 1000, data: { jobId: 'bash-run', label: 'sleep 600', kind: 'bash', startedAt: 1000 } },
}] }).getHtml()
expect('INFO-17: a job without a settle stays running', runningJob.includes('data-job-state="running"')
  && runningJob.includes('job.running'))

// INFO-14: an error turn is red, an aborted turn is amber, neither is dim.
const turnFailEntries = (kind) => [
  { type: 'event', event: { type: 'turn/start', time: 1000, data: { turn: 7 } } },
  { type: 'event', event: { type: 'turn/end', time: 2000, data: { turn: 7, reason: kind === 'error'
    ? { kind: 'error', error: { message: 'QUOTA: limit reached' } }
    : { kind: 'aborted', reason: { kind: 'disposed' } } } } },
]
const turnErrorHtml = build('native', { entries: turnFailEntries('error') }).getHtml()
expect('INFO-14: native paints an explicit red turn-failure row',
  turnErrorHtml.includes('dsh-cli-turnfail') && turnErrorHtml.includes('is-error')
  && turnErrorHtml.includes('data-turn-fail="error"') && turnErrorHtml.includes('turn.failed'))
expect('INFO-14: a failed turn is not the dim notice',
  !bareOf(turnErrorHtml).includes('dsh-cli-note-inject') && !bareOf(turnErrorHtml).includes('row.turnEnded'))
const turnAbortHtml = build('native', { entries: turnFailEntries('aborted') }).getHtml()
expect('INFO-14: an aborted turn is the amber interruption row',
  turnAbortHtml.includes('is-interrupted') && turnAbortHtml.includes('turn.interrupted')
  && !bareOf(turnAbortHtml).includes('dsh-cli-turnfail is-error'))
expect('INFO-14: cards and log both paint the failure row',
  build('cards', { entries: turnFailEntries('error') }).getHtml().includes('dsh-cli-turnfail is-error')
  && build('log', { entries: turnFailEntries('error') }).getHtml().includes('dsh-cli-turnfail is-error'))

// Log result folds are controlled now: Ctrl+O must open them together with
// thinking, diff and write folds (INFO-14 / D-73), and a second press closes.
const foldLogEntries = [
  { type: 'event', event: { type: 'turn/start', data: { turn: 1 }, time: 0 } },
  { type: 'event', event: { type: 'tool/call', data: { name: 'bash', callId: 'fold-1', arguments: JSON.stringify({ command: 'seq 9' }) }, time: 100 } },
  { type: 'event', event: { type: 'tool/result', data: { message: { toolCallId: 'fold-1', content: [{ type: 'text', text: Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join('\n') }] } }, time: 200 } },
]
const foldRun = build('log', { deferUpdates: true, entries: foldLogEntries })
const foldBase = foldRun.rerender()
expect('F1: the log result fold is a controlled closed details',
  /<details[^>]*class="dsh-cli-log-fold"[^>]*open="false"/.test(foldBase))
pressCtrlO(foldRun)
const foldOpened = foldRun.rerender()
expect('F1: Ctrl+O in log mode opens the result fold',
  openChunks(foldOpened, 'dsh-cli-log-fold').length === 1)
pressCtrlO(foldRun)
expect('F1: a second Ctrl+O closes it again', openChunks(foldRun.rerender(), 'dsh-cli-log-fold').length === 0)


// M1–M3 (1.0.24): a tab drag is a MOVE, never a clone; a pane that loses its
// last tab is recycled; the pane cap is decided BEFORE anything is inserted.
const PANE_CORE = globalThis.__DSH_CLI_CORE__ || {}
const paneNodesOf = built => built.getElements().filter(node => node.type === 'div' && node.props.className === 'dsh-cli-pane')
const sessionCopies = (html, id) => (html.match(new RegExp(`title="${id}"`, 'g')) || []).length
const paneEvent = (node, dataset, at) => ({
  clientX: at.clientX,
  clientY: at.clientY,
  dataTransfer: { getData: kind => (kind === 'text/dsh-session' ? at.id : ''), types: ['text/dsh-session'] },
  currentTarget: {
    dataset,
    querySelector: () => (at.head === undefined ? null : { getBoundingClientRect: () => at.head }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600 }),
  },
  preventDefault() {},
  stopPropagation() {},
})

// M1: dropping the right pane's tab on the left pane's tab strip MERGES: one
// pane left, one copy of the session, no empty shell.
const mergeRun = build('log', {
  panes: [
    { key: 'main', tabs: ['s1'], active: 's1' },
    { key: 'k2', tabs: ['s2'], active: 's2' },
  ],
  tabs: ['s1', 's2'],
  extraSessions: ['s2'],
})
mergeRun.rerender()
const mergePane = paneNodesOf(mergeRun)[0]
expect('M1: the merge fixture needs two panes', paneNodesOf(mergeRun).length === 2)
mergePane.props.onDrop(paneEvent(mergePane, { dropMode: 'merge' }, { id: 's2', clientX: 40, clientY: 12 }))
mergeRun.rerender()
const mergeHtml = mergeRun.getHtml()
expect('M1: a merge collapses the layout to one pane', paneNodesOf(mergeRun).length === 1)
expect('M1: the merged session appears exactly once', sessionCopies(mergeHtml, 's2') === 1)
expect('M1: the moved session is the active tab of the target pane', mergeHtml.includes('class="dsh-cli-pane-tab active" title="s2"'))
expect('M1: the emptied source pane leaves no shell', !bareOf(mergeHtml).includes('dsh-cli-pane-empty'))
expect('M1: the persisted layout has no duplicate session', (() => {
  try {
    const raw = JSON.parse(mergeRun.written.get('dsh-cli.panes'))
    return raw.list.length === 1 && JSON.stringify(raw.list[0].tabs) === '["s1","s2"]'
  } catch { return false }
})())

// M2: a split that empties the source recycles it and never copies the id.
const splitMoveRun = build('log', {
  panes: [
    { key: 'main', tabs: ['s1'], active: 's1' },
    { key: 'k2', tabs: ['s2'], active: 's2' },
  ],
  tabs: ['s1', 's2'],
  extraSessions: ['s2'],
})
splitMoveRun.rerender()
const splitMovePane = paneNodesOf(splitMoveRun)[0]
const splitMoveEvent = paneEvent(splitMovePane, { dropMode: 'split', dropSide: 'right' }, { id: 's2', clientX: 980, clientY: 300 })
splitMovePane.props.onDragOver(splitMoveEvent)
expect('M2: dragging onto the right edge reports a split', splitMovePane.props.onDrop !== undefined
  && splitMoveEvent.currentTarget.dataset.dropMode === 'split' && splitMoveEvent.currentTarget.dataset.dropSide === 'right')
splitMovePane.props.onDrop(splitMoveEvent)
splitMoveRun.rerender()
const splitMoveHtml = splitMoveRun.getHtml()
expect('M2: a split move keeps the pane count at two', paneNodesOf(splitMoveRun).length === 2)
expect('M2: a split move never duplicates the session', sessionCopies(splitMoveHtml, 's2') === 1)
expect('M2: no empty pane is left behind', !bareOf(splitMoveHtml).includes('dsh-cli-pane-empty'))

// M3: the cap is checked before insert: ten panes must be refused, with one
// visible notice and no trimmed/extra pane.
// Nine panes and ten session tabs: one pane keeps a second tab, so moving that
// tab out would ask for a tenth pane and must be refused instead.
const ninePanes = [
  { key: 'main', tabs: ['s1', 's2'], active: 's2' },
  ...Array.from({ length: 8 }, (_, index) => ({
    key: `k${index + 2}`,
    tabs: [`s${index + 3}`],
    active: `s${index + 3}`,
  })),
]
const capTabs = ninePanes.flatMap(pane => pane.tabs)
const capRun = build('log', {
  panes: ninePanes,
  tabs: capTabs,
  extraSessions: capTabs.filter(id => id !== 's1'),
})
capRun.rerender()
expect('M3: the cap fixture restores nine panes', paneNodesOf(capRun).length === 9)
const capPane = paneNodesOf(capRun)[0]
const capEvent = paneEvent(capPane, { dropMode: 'split', dropSide: 'right' }, { id: 's2', clientX: 980, clientY: 300 })
capPane.props.onDrop(capEvent)
capRun.rerender()
const capHtml = capRun.getHtml()
expect('M3: a tenth pane is refused', paneNodesOf(capRun).length === 9)
expect('M3: the refused drop leaves the session in its pane exactly once', sessionCopies(capHtml, 's2') === 1)
expect('M3: a refused drop shows one visible notice', (capHtml.match(/class="dsh-cli-panes-notice"/g) || []).length === 1)
expect('M3: the notice is the cap message', capHtml.includes('panel.splitCapped'))

// L2 (1.0.36): empty grid cells are placeholders with their own add button.
const emptyCellRun = build('log', {
  storage: {
    'dsh-cli.panes': JSON.stringify({
      grid: { rows: 2, cols: 2 },
      list: [{ key: 'main', tabs: ['s1'], active: 's1' }],
      weights: [],
    }),
  },
})
emptyCellRun.rerender()
const emptyCellHtml = emptyCellRun.getHtml()
expect('L2: empty cells render an add button',
  (emptyCellHtml.match(/class="dsh-cli-grid-empty"/g) || []).length === 3
  && emptyCellHtml.includes('dsh-cli-pane-pick'))

// 1.0.49: the chrome draws host glyphs instead of text characters.
expect('N3: the chrome icons are host svg paths, not text glyphs',
  !SRC.includes("}, '▯'))")
  && SRC.includes("viewBox: '0 0 16 16'")
  && SRC.includes('M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5')
  && SRC.includes('M5.5 1.5V14.5')
  && SRC.includes('dsh-cli-chrome-mirror')
  && SRC.includes("size: 'sm'"))

// 1.0.48: the opt-in conversation seat.
expect('P1: home=conversation mounts the cli in the host conversation seat',
  SRC.includes("localStorage.getItem('dsh-cli.home')")
  && SRC.includes("name: 'main.conversation'") && SRC.includes('priority: -1')
  && SRC.includes('[dsh-cli-panel] home: fallback to panel')
  && SRC.includes("if (HOME_RUNTIME === 'conversation') {")
  && SRC.includes('data-cli-active-panel'))

// 1.0.44: Esc must close a forced picker, and the chrome must not eat clicks.
expect('P1: Esc closes the pane picker and restores focus',
  SRC.includes('const cancelPicker = () =>')
  && SRC.includes("forced === true && typeof onCancel === 'function'")
  && SRC.includes('onPickCancel: cancelPicker')
  && SRC.includes("'.dsh-cli-pane textarea'")
  && SRC.includes("restoreComposerFocus('picker'"))
expect('P1: the view chrome never swallows pane clicks',
  SRC.includes('gap: 2px; pointer-events: none; }')
  && SRC.includes('.dsh-cli-chrome > * { pointer-events: auto; }')
  && SRC.includes('padding: 0 64px 0 8px;'))

// 1.0.41 (V4): the focused pane is the one activatePanel reports.
expect('V4: the focused pane carries the brand outline',
  SRC.includes("'data-focused': PANE_OF_PANEL.get(focusedPanelId) === pane.key ? 'true' : 'false'")
  && SRC.includes('.dsh-cli-pane[data-focused="true"] { border-color: #2f6feb;')
  && SRC.includes('const PANEL_FOCUS_LISTENERS = new Set()')
  && SRC.includes('PANE_OF_PANEL.set(panelIdRef.current, props.paneKey'))

// 1.0.37 (L5/L6/L7): tabs protrude from the pane top and the strip scrolls.
expect('L5: tabs sit flush on the pane top with only their top corners rounded',
  SRC.includes('.dsh-cli-pane-head { display: flex; align-items: flex-end;')
  && SRC.includes('border-radius: 9px 9px 0 0;')
  && SRC.includes('border-bottom: none;')
  && SRC.includes('transform: translateY(2px);')
  && SRC.includes('.dsh-cli-pane-tab.active {')
  && SRC.includes('transform: none; z-index: 2;') === false
  && SRC.includes('z-index: 2; transform: none;'))
expect('L6: tabs render the title only',
  SRC.includes('.dsh-cli-pane-tab {')
  && SRC.includes('max-width: 200px;')
  && SRC.includes('.dsh-cli-pane-tab-label { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; }')
  && SRC.includes('h(\'span\', { key: \'l\', className: \'dsh-cli-pane-tab-label\'')
  && !SRC.includes('.slice(0, 16)'))
expect('L7: tab strip scrolls when it overflows',
  SRC.includes('overflow-x: auto; overflow-y: hidden; scrollbar-width: none;')
  && SRC.includes('mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent)')
  && SRC.includes("scrollIntoView({ block: 'nearest', inline: 'nearest' })")
  && SRC.includes('node.scrollLeft += event.deltaY'))

// 1.0.39 (L8/N1/N2): one view-level chrome mounting host factories.
expect('L8: the chrome renders one more-button and one rightbar-button at any pane count',
  SRC.includes("className: 'dsh-cli-view'")
  && SRC.includes("className: 'dsh-cli-chrome'")
  && SRC.includes("key: 'rightbar'")
  && SRC.includes("dsh-cli-chrome-rightbar")
  && SRC.includes("'aria-pressed': rightbarOpen ? 'true' : 'false'"))
expect('N2: the rightbar button hands the session over and retries the open',
  SRC.includes('const toggleRightbar = () =>')
  && SRC.includes('now.openSession(chromeSession)')
  && SRC.includes("t('chrome.rightbarHandover')")
  && SRC.includes('scheduleRightbarReveal(reveal)')
  && SRC.includes('if (gen !== RIGHTBAR_REVEAL.gen) return')
  && SRC.includes('for (const handle of RIGHTBAR_REVEAL.handles) clearTimeout(handle)')
  && SRC.includes("console.warn('[dsh-cli-panel] rightbar:'")
  && SRC.includes("t('chrome.rightbarFailed')"))

expect('N1: the more button renders the host context menu factory',
  SRC.includes("renderFactorySlot('contextMenu.button'")
  && SRC.includes("kind: 'sessionHeader'")
  && SRC.includes("label: t('chrome.more')"))

// M4: the pure core decides cap/move/dedupe, so the same rules are falsifiable
// without a DOM at all.
const nineForCore = [
  { key: 'k0', tabs: ['x', 's0'], active: 'x' },
  ...Array.from({ length: 8 }, (_, index) => ({ key: `k${index + 1}`, tabs: [`s${index + 1}`], active: `s${index + 1}` })),
]
const cappedSplit = PANE_CORE.paneSplit ? PANE_CORE.paneSplit(nineForCore, 'k1', 'x', 'left') : null
expect('M4: paneSplit refuses a tenth pane and returns the list untouched',
  cappedSplit !== null && cappedSplit.capped === true && cappedSplit.changed === false && cappedSplit.list === nineForCore)
const movedPure = PANE_CORE.paneMoveToPane
  ? PANE_CORE.paneMoveToPane([{ key: 'a', tabs: ['s1'] }, { key: 'b', tabs: ['s2'] }], 'a', 's2')
  : null
expect('M4: paneMoveToPane moves instead of copying',
  movedPure !== null && movedPure.list.length === 1 && movedPure.list[0].tabs.join(',') === 's1,s2')
const splitPure = PANE_CORE.paneSplit
  ? PANE_CORE.paneSplit([{ key: 'a', tabs: ['s1', 's2'], active: 's1' }], 'a', 's2', 'bottom')
  : null
expect('M4: paneSplit recycles nothing but leaves no empty shell',
  splitPure !== null && splitPure.list.length === 2
  && splitPure.list[0].tabs.join(',') === 's1' && splitPure.list[1].tabs.join(',') === 's2')
expect('M4: paneDuplicates sees the copied session',
  PANE_CORE.paneDuplicates && PANE_CORE.paneDuplicates([{ key: 'a', tabs: ['s1'] }, { key: 'b', tabs: ['s1'] }]).join(',') === 's1')
const noopSplit = PANE_CORE.paneSplit ? PANE_CORE.paneSplit([{ key: 'a', tabs: ['s1'], active: 's1' }], 'a', 's1', 'right') : null
expect('M4: splitting the only tab of the only pane does nothing',
  noopSplit !== null && noopSplit.changed === false && noopSplit.capped === false)

// M5: the pointer region decides merge / split / no-drop, and the pane element
// carries the verdict so the CSS can paint it.
const dropRect = { left: 0, top: 0, width: 1000, height: 600 }
const dropHead = { left: 0, top: 0, width: 1000, height: 34 }
const headAction = PANE_CORE.paneDropAction ? PANE_CORE.paneDropAction(dropRect, dropHead, { clientX: 500, clientY: 12 }) : null
const edgeAction = PANE_CORE.paneDropAction ? PANE_CORE.paneDropAction(dropRect, dropHead, { clientX: 980, clientY: 300 }) : null
const blankAction = PANE_CORE.paneDropAction ? PANE_CORE.paneDropAction(dropRect, dropHead, { clientX: 500, clientY: 300 }) : null
const outsideAction = PANE_CORE.paneDropAction ? PANE_CORE.paneDropAction(dropRect, dropHead, { clientX: 1200, clientY: 300 }) : null
expect('M5: the tab strip means merge', headAction !== null && headAction.mode === 'merge')
expect('M5: the right edge band means a right split', edgeAction !== null && edgeAction.mode === 'split' && edgeAction.side === 'right')
expect('M5: the centre means no drop at all', blankAction === null)
expect('M5: a point outside the pane means no drop at all', outsideAction === null)
const indicatorRun = build('log', {
  panes: [{ key: 'main', tabs: ['s1'], active: 's1' }, { key: 'k2', tabs: ['s2'], active: 's2' }],
  tabs: ['s1', 's2'],
  extraSessions: ['s2'],
})
indicatorRun.rerender()
const indicatorPane = paneNodesOf(indicatorRun)[0]
const indicatorDataset = {}
indicatorPane.props.onDragOver(paneEvent(indicatorPane, indicatorDataset, { id: 's2', clientX: 500, clientY: 12, head: dropHead }))
expect('M5: the pane paints the merge indicator', indicatorDataset.dropMode === 'merge' && indicatorDataset.dropSide === undefined)
const indicatorDataset2 = {}
indicatorPane.props.onDragOver(paneEvent(indicatorPane, indicatorDataset2, { id: 's2', clientX: 980, clientY: 300, head: dropHead }))
expect('M5: the pane paints the split indicator on the right edge',
  indicatorDataset2.dropMode === 'split' && indicatorDataset2.dropSide === 'right')
const indicatorDataset3 = { dropMode: 'merge', dropSide: 'left' }
indicatorPane.props.onDragOver(paneEvent(indicatorPane, indicatorDataset3, { id: 's2', clientX: 500, clientY: 300, head: dropHead }))
expect('M5: moving to the centre clears the indicator',
  indicatorDataset3.dropMode === undefined && indicatorDataset3.dropSide === undefined)
const blankDropRun = build('log', {
  panes: [{ key: 'main', tabs: ['s1'], active: 's1' }, { key: 'k2', tabs: ['s2'], active: 's2' }],
  tabs: ['s1', 's2'],
  extraSessions: ['s2'],
})
blankDropRun.rerender()
const blankDropPane = paneNodesOf(blankDropRun)[0]
blankDropPane.props.onDrop(paneEvent(blankDropPane, {}, { id: 's2', clientX: 500, clientY: 300, head: dropHead }))
blankDropRun.rerender()
expect('M5: a blank-area drop does nothing at all', paneNodesOf(blankDropRun).length === 2
  && sessionCopies(blankDropRun.getHtml(), 's2') === 1)

// M6: a stored layout that already carries a duplicate session is deduped and
// its empty panes are recycled on load.
const restoreRun = build('log', {
  panes: [
    { key: 'main', tabs: ['s1'], active: 's1' },
    { key: 'k2', tabs: ['s1'], active: 's1' },
    { key: 'k3', tabs: [], active: null },
  ],
  tabs: ['s1'],
})
restoreRun.rerender()
const restoreHtml = restoreRun.getHtml()
expect('M6: a restored duplicate session is deduped to one pane', paneNodesOf(restoreRun).length === 1
  && sessionCopies(restoreHtml, 's1') === 1)

// M7: the panel surfaces paint an opaque background (theme token, not white).
expect('M7: the pane surfaces use the theme background token',
  SRC.includes('.dsh-cli-root, .dsh-cli-content, .dsh-cli-pane {')
  && SRC.includes('background: var(--dsw-alias-bg-base, #ffffff); }'))
expect('M7: the composer keeps its opaque gradient, not a flattened white',
  SRC.includes('background-color: var(--dsw-alias-bg-base, #ffffff);')
  && SRC.includes('background-image: linear-gradient(180deg,')
  && SRC.includes('border-radius: 14px; padding: 8px 6px 2px;'))
expect('M7: the content region is no longer left transparent', !/\.dsh-cli-content \{ grid-row: 2[^}]*background:\s*none/.test(SRC))


// N1 (1.0.24): a multi-line draft must reach the Host with its newlines intact.
// The submit path used to collapse every whitespace run to one space, so the
// transcript could never show the lines the user typed.
const newlineRun = build('log')
newlineRun.rerender()
typeOnly(newlineRun, 'line-A\nline-B\nline-C')
pressEnter(newlineRun)
const newlinePrompts = newlineRun.getPrompts()
const newlineText = newlinePrompts.length > 0 ? String(newlinePrompts[newlinePrompts.length - 1].text) : ''
expect('N1: the submitted prompt keeps its two newlines', (newlineText.match(/\n/g) || []).length === 2)
expect('N1: the submitted lines are in order', newlineText === 'line-A\nline-B\nline-C')
expect('N1: the submitted prompt is not folded into one line', !newlineText.includes('line-A line-B'))

// O1–O7 (1.0.25): the local `!command` row. The transport is faked at the
// `fetch`/`EventSource` boundary, so this exercises the real submit guard, the
// real stream consumer and the real three-mode renderer — no mock of ours.
const nextTick = () => new Promise(resolve => setTimeout(resolve, 0))
const shellRows = built => built.getElements().filter(node => node.type === 'div'
  && typeof node.props.className === 'string' && node.props.className.includes('dsh-cli-shell dsh-cli-shell-'))
const submitRaw = (built, text) => {
  typeOnly(built, text)
  pressEnter(built)
  return built
}

await (async () => {
  // O1: disabled → a hint row, no execution, no model request, input cleared.
  const offRun = build('log', { shellEnabled: false })
  offRun.rerender()
  submitRaw(offRun, '!pwd')
  await nextTick()
  const offHtml = offRun.rerender()
  expect('O1: a disabled shell prints the hint row', offHtml.includes('shell.disabled'))
  expect('O1: a disabled bang never reaches the model', offRun.getPrompts().length === 0)
  expect('O1: a disabled bang starts no process', offRun.shellPosts.length === 0 && offRun.shellSources.length === 0)
  const offArea = textareaOf(offRun)
  expect('O1: a disabled bang clears the input', offArea === undefined || String(offArea.props.value || '') === '')
  expect('O1: a bang is not written to prompt history', !Array.from(offRun.written.keys()).some(key => key.includes('dsh-cli.history')))

  // O2: `!!x` is an ordinary prompt, not a bang.
  const bangRun = build('log')
  bangRun.rerender()
  submitRaw(bangRun, '!!x')
  await nextTick()
  bangRun.rerender()
  expect('O2: a double bang stays a prompt', bangRun.getPrompts().length === 1
    && String(bangRun.getPrompts()[0].text) === '!!x'
    && bangRun.shellPosts.length === 0)

  // O3: enabled → the command line, streamed stdout and the exit footer.
  const run = build('log', { shellEnabled: true })
  run.rerender()
  submitRaw(run, '  !pwd  ')
  await nextTick()
  let html = run.rerender()
  expect('O3: the command line is painted', html.includes('! pwd'))
  expect('O3: the command row is running', shellRows(run).length === 1
    && shellRows(run)[0].props['data-shell-status'] === 'running')
  expect('O3: the Host received the trimmed command and the pane cwd',
    run.shellPosts.length === 1 && run.shellPosts[0].cmd === 'pwd' && run.shellPosts[0].cwd === '/tmp/demo')
  expect('O3: a bang never reaches the model', run.getPrompts().length === 0)
  expect('O3: one SSE stream is opened for the id', run.shellSources.length === 1
    && run.shellSources[0].url.includes('/api/dsh-cli/shell/stream?id=sh-1'))
  const stream = run.shellSources[0]
  stream.emit('chunk', { stream: 'stdout', text: '/tmp/demo\n' })
  html = run.rerender()
  expect('O3: a stdout chunk lands in the row', html.includes('/tmp/demo'))
  stream.emit('chunk', { stream: 'stderr', text: 'warn: beep\n' })
  html = run.rerender()
  expect('O4: stderr keeps its own class', html.includes('dsh-cli-shell-line is-stderr'))
  expect('O4: stderr text is painted', html.includes('warn: beep'))
  stream.emit('exit', { code: 0, signal: null, ms: 12, truncated: false })
  html = run.rerender()
  expect('O3: the exit footer replaces the running line', shellRows(run)[0].props['data-shell-status'] === 'done')
  expect('O3: the exit footer carries the code and the duration', html.includes('shell.exit'))
  expect('O3: the closed stream is closed', stream.readyState === 2)

  // O5: a 250-line output folds and expands from the same row.
  const foldRun = build('log', { shellEnabled: true })
  foldRun.rerender()
  submitRaw(foldRun, '!seq 250')
  await nextTick()
  foldRun.rerender()
  const foldStream = foldRun.shellSources[0]
  foldStream.emit('chunk', { stream: 'stdout', text: Array.from({ length: 250 }, (_, index) => `row ${index + 1}`).join('\n') })
  let foldHtml = foldRun.rerender()
  const lineCount = foldHtml => (foldHtml.match(/class="dsh-cli-shell-line/g) || []).length
  expect('O5: a long output starts folded', lineCount(foldHtml) === 20)
  const moreButton = foldRun.getElements().find(node => node.type === 'button' && node.props.className === 'dsh-cli-shell-more')
  expect('O5: the fold button exists and is collapsed', moreButton !== undefined && moreButton.props['aria-expanded'] === 'false')
  if (moreButton !== undefined) {
    moreButton.props.onClick({ stopPropagation() {} })
    foldHtml = foldRun.rerender()
    expect('O5: expanding paints every line', lineCount(foldHtml) === 250 && foldHtml.includes('row 250'))
    const closeButton = foldRun.getElements().find(node => node.type === 'button' && node.props.className === 'dsh-cli-shell-more')
    expect('O5: the expansion state is per row', closeButton !== undefined && closeButton.props['aria-expanded'] === 'true')
  }
  foldStream.emit('exit', { code: 0, signal: null, ms: 5, truncated: true })
  foldHtml = foldRun.rerender()
  expect('O5: truncation is reported in the footer', foldHtml.includes('shell.truncated'))

  // O6: Ctrl+C kills the process, marks the row and never stops the turn.
  const killRun = build('log', { shellEnabled: true })
  killRun.rerender()
  submitRaw(killRun, '!sleep 5')
  await nextTick()
  killRun.rerender()
  const handler = killRun.getKeyHandlers()[0]
  handler.props.onKeyDown({ key: 'c', ctrlKey: true, metaKey: false, nativeEvent: {}, preventDefault() {} })
  const killHtml = killRun.rerender()
  expect('O6: Ctrl+C sends one kill with the stream id',
    killRun.shellKills.length === 1 && killRun.shellKills[0].id === 'sh-1')
  expect('O6: the row says it was interrupted', killHtml.includes('is-killed') && killHtml.includes('shell.interrupted'))
  expect('O6: Ctrl+C does not cancel the turn', killRun.cancels.length === 0)
  expect('O6: the stream is closed after the kill', killRun.shellSources[0].readyState === 2)

  // O7: the three modes paint the same row.
  for (const mode of ['native', 'cards', 'log']) {
    const modeRun = build(mode, { shellEnabled: true })
    modeRun.rerender()
    submitRaw(modeRun, '!pwd')
    await nextTick()
    const modeHtml = modeRun.rerender()
    expect(`O7: ${mode} paints the command line`, modeHtml.includes('! pwd') && modeHtml.includes(`dsh-cli-shell-${mode}`))
  }
})()

expect('O8: unmount disposes the live stream and kills the process', SRC.includes('shellApiRef.current.dispose()')
  && SRC.includes('keepalive: true'))

// P1-P3: the optional sidebar list is off by default and only a priority -1
// registration in the host's single cell can replace it.
expect('P1: the sidebar replacement registers at priority -1', SRC.includes("name: 'sidebar.workspaces', priority: -1")
  && SRC.includes("ctx.slots.inject('sidebar.workspaces'"))
expect('P2: every fallback path logs the host fallback line',
  SRC.includes("console.info('[dsh-cli-panel] sidebar: fallback to host')"))
expect('P3: /sidebar switches cli/host through the one controller',
  SRC.includes("name: 'sidebar', hintKey: 'cmd.sidebar'")
  && SRC.includes('async function runSidebar(cmd, arg)')
  && SRC.includes("localStorage.getItem(SIDEBAR_KEY)"))

// 1.0.51: the settings page is schema-driven and the gear renders a host glyph.
expect('S1: the gear button renders before the add button with a host svg glyph',
  SRC.includes("className: 'dsh-cli-csettings'")
  && SRC.includes('M13.0107 7.79377'))
const gearHtml = build('log').rerender()
expect('S1: the gear is inside the composer bar', gearHtml.includes('dsh-cli-csettings') && gearHtml.includes('dsh-cli-cadd'))
expect('S2/S3: the settings page renders one terminal row per schema item',
  SRC.includes('const schema = CORE.settingsSchema()')
  && SRC.includes("'data-term': 'settings'")
  && SRC.includes('dsh-cli-set-row')
  && SRC.includes('dsh-cli-set-label')
  && SRC.includes('settingsReset()'))

// 1.0.52: settings page wiring.
expect('S1: the settings button renders a host svg and opens the page',
  SRC.includes("className: 'dsh-cli-csettings'")
  && SRC.includes('M13.0107 7.79377')
  && SRC.includes('onOpenSettings: () => setSettingsOpen(true)')
  && SRC.includes('settingsOpen === true')
  && SRC.includes('h(SettingsPage, {'))
expect('S2: only the focused pane shows the settings page',
  SRC.includes("const focused = String(activePanelId) === String(panelIdRef.current)")
  && SRC.includes('SETTINGS_UI.listeners.add(listener)'))
expect('S3: showThumbs hides only the chip row', SRC.includes("settings['input.showThumbs'] === false ? ' dsh-cli-no-thumbs'") && SRC.includes('.dsh-cli-no-thumbs .dsh-cli-pastes { display: none; }'))
const settingsHtml = build('log').rerender()
expect('S1: the gear renders inside the composer bar', settingsHtml.includes('dsh-cli-csettings'))

// 1.0.54 P0: Enter must send by default and rejected sends keep the draft.
expect('P0: Enter sends with the default settings',
  SRC.includes("settingsValues()['input.enterBehavior'] !== 'newline'")
  && SRC.includes("catch { return true }")
  && !SRC.includes("settingsValues()['input.enterBehavior'] === 'send'"))
expect('P0: a rejected send keeps the draft',
  (SRC.match(/setDraft\(rawDraft\)/g) || []).length >= 2
  && SRC.includes('setPastes(activePastes)'))
expect('P0: the history overlay hides subagent prompts',
  SRC.includes("sessionOrigin(hit.sessionId) === 'subagent'")
  && SRC.includes('function historyEntries()'))

// 1.0.56 S11: two composer presets share one component.
expect('S11: both composer presets keep their own measured rule sets',
  SRC.includes('border-radius: 14px; padding: 8px 6px 2px;')
  && SRC.includes('[data-composer="v1"] .dsh-cli-composer { border-top: 0; border-radius: 28px; padding: 8px 0 0;')
  && SRC.includes('[data-composer="v1"] .dsh-cli-combar {') === false
  && SRC.includes('[data-composer="v1"] .dsh-cli-cbar { height: 36px; gap: 4px; padding: 0 10px 2px; }')
  && SRC.includes('[data-composer="v1"] .dsh-cli-input { margin: 0; padding: 2px 14px 4px; border: 0; border-radius: 0;'))
expect('S11: v1 puts the mode switch in the chip row and keeps one bottom status row',
  SRC.includes("const composerStyle = settings['input.composerStyle'] === 'v1' ? 'v1' : 'v2'")
  && SRC.includes("composerStyle === 'v1'")
  && SRC.includes("? h(ModeSwitcher, {")
  && !SRC.includes('statline-in')
  && !SRC.includes('[data-composer="v1"] .dsh-cli-composer .dsh-cli-statline')
  && (SRC.match(/h\(StatusLine, \{ key: 'statline'/g) || []).length === 1)
expect('S11: v1 still uses the host statistics, never drawn pills',
  !SRC.includes('dsh-cli-stat-activity') && !SRC.includes('dsh-cli-stat-usage') && !SRC.includes('dsh-cli-stat-context'))

expect('S11: exactly one mode switcher in either preset',
  !SRC.includes('statline-in')
  && (SRC.match(/className: 'dsh-cli-composer-mode'/g) || []).length === 1
  && (SRC.match(/h\(StatusRow, \{ t, mode, onSelectMode/g) || []).length === 1)

expect('H2: history rows always render a fixed-width stamp',
  SRC.includes("return '[??-?? ??:??]'")
  && SRC.includes("h('span', { key: 't', className: 'dsh-cli-hist-time' }, stamp)")
  && !SRC.includes("stamp === '' ? null : h('span'"))
expect('H2: the submit writer records the prompt time',
  SRC.includes('at: Date.now() })') && SRC.includes('at: timeOfLocal(entry.text, entry.at)'))

expect('B1: the view cancels pending rightbar handovers',
  SRC.includes('const RIGHTBAR_REVEAL = { gen: 0, handles: [] }')
  && SRC.includes('cancelRightbarReveal()'))
expect('B2: one stylesheet for the whole view, not one per pane',
  SRC.includes("h('style', { key: 'css' }, CSS)")
  && SRC.includes('props.noCss === true ? null : h(\'style\', null, CSS)')
  && SRC.includes('noCss: true'))
expect('B4: no per-pane polling timer',
  !SRC.includes('const pendingTimer = setInterval')
  && SRC.includes("typeof binding.session.subscribe === 'function'")
  && (SRC.match(/setInterval\(/g) || []).length <= 4)
expect('B3: the dead pill and pane-menu rules are gone',
  !SRC.includes('dsh-cli-pill') && !SRC.includes('dsh-cli-pane-menu') && !SRC.includes('dsh-cli-csep') && !SRC.includes('dsh-cli-label'))

expect('S2: the settings page is a flat terminal list with text values',
  SRC.includes("font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace")
  && SRC.includes('.dsh-cli-set-row.is-active { background: #1b1f24; color: #c8d0da; }')
  && !SRC.includes("className: 'dsh-cli-set-step'")
  && !SRC.includes("className: 'dsh-cli-set-hostbtn'"))
expect('S2: the settings page has no native form controls',
  !SRC.includes("type: 'checkbox'")
  && SRC.includes('className: \'dsh-cli-set-search\'')
  && SRC.includes("role: 'button', onClick: () => settingsReset()"))

expect('K6: Esc restores focus for every overlay', SRC.includes('function restoreComposerFocus(')
  && SRC.includes("restoreComposerFocus('history')")
  && SRC.includes("restoreComposerFocus('settings')")
  && SRC.includes("restoreComposerFocus('picker'")
  && !SRC.includes("console.warn('[dsh-cli-panel] settings: focus restore failed')"))

expect('A7: the composer shows a running-agents chip',
  SRC.includes('function RunningChip(')
  && SRC.includes('sessions.refreshProjections(sessionId)')
  && SRC.includes('if (runningCount === 0) return undefined')
  && SRC.includes("props.runningChip === undefined ? null : props.runningChip")
  && SRC.includes("'data-run-agents'"))

expect('L12a: clicking an agent row opens it inside a cli pane',
  SRC.includes('const openAgentInPane = (id, options)')
  && SRC.includes('onOpenAgentSession: openAgentInPane')
  && SRC.includes('onOpenAgentSession(row.id, { native })')
  && SRC.includes('options && options.native === true')
  && SRC.includes('claim(existing.key, id)')
  && SRC.includes('ensureGlobalSession(id)')
  && SRC.includes('addPaneAt(panes.length, id)'))

expect('L12b: the running dot and the row state share one predicate',
  SRC.includes("childValues[left.id].running === true")
  && SRC.includes("childValues[right.id].running === true")
  && SRC.includes("child.running === true ? ' is-live' : ''")
  && SRC.includes("'data-run-running': String(runningCount)")
  && SRC.includes("t('run.running')") && SRC.includes("t('run.done')") && SRC.includes("t('run.idle')"))
expect('L12c: the agents popover can always be dismissed',
  SRC.includes("className: 'dsh-cli-runclose'")
  && SRC.includes("document.addEventListener('pointerdown', onPointer, true)")
  && SRC.includes("restoreComposerFocus('chip')")
  && SRC.includes("t('run.foot')")
  && SRC.includes('max-height: min(60vh, 420px)')
  && SRC.includes('.dsh-cli-runlist { flex: 1 1 auto; min-height: 0; overflow-y: auto;'))

expect('L9d: the panel entry is the default home again',
  SRC.includes("return 'panel'")
  && SRC.includes("localStorage.getItem('dsh-cli.home')")
  && SRC.includes('let HOME_RUNTIME = HOME')
  && SRC.includes("HOME_RUNTIME === 'conversation'")
  && SRC.includes('installHomeConversation()')
  && SRC.includes('installHomeMain()')
  && SRC.includes("writeHome('panel')"))

expect('M4: the top entry offers no native mode',
  SRC.includes("const topEntryMode = props.topEntry === true && typeof location !== 'undefined'")
  && SRC.includes("const allowedModes = nativeAvailable ? MODE_ORDER : MODE_ORDER.filter(id => id !== 'native')")
  && SRC.includes("if (!nativeAvailable && value === 'native') value = 'cards'")
  && SRC.includes("saveModeForSession(sessionId, 'cards')")
  && SRC.includes('topEntry: true'))

expect('N4: cards wraps code instead of scrolling',
  SRC.includes('white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; overflow-x: hidden;')
  && SRC.includes('font-size: 11px;')
  && SRC.includes('font-family: "SF Mono", ui-monospace'))
expect('N5: cards and log match the native type scale',
  SRC.includes('[data-mode="cards"] .dsh-cli-card,')
  && SRC.includes('font-size: 14px; line-height: 24px;')
  && SRC.includes('.dsh-cli-h1 { font-size: 24px; line-height: 30px;')
  && SRC.includes('.dsh-cli-h2 { font-size: 18px; line-height: 26px;'))
expect('N6: assistant rows carry a timestamp and stats',
  SRC.includes('function renderAssistantMeta(rows)')
  && SRC.includes('const formatAssistantStamp = at =>')
  && SRC.includes("className: 'dsh-cli-assistant-meta'")
  && SRC.includes('renderAssistantMeta(group.rows)')
  && SRC.includes('renderAssistantMeta([row])'))

expect('N7: the bullet meta line is consumed into the structured meta chip',
  SRC.includes('consumedSeconds') && SRC.includes('consumedTokens')
  && SRC.includes('const parseTokenShort = value =>')
  && SRC.includes("seconds > 0 ? `${Math.round(seconds * 10) / 10}s`")
  && SRC.includes("`\\u23F5 ${label} \\u00B7 ${jobStatusText(row, now)}`"))

expect('N8: the cards and log bodies share the same left edge',
  SRC.includes('.dsh-cli-column[data-mode="cards"] .dsh-cli-card { padding-left: 1px; }')
  && SRC.includes('.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant { margin-left: 2px; }'))

expect('N9: hiding the host composer requires our own root node',
  SRC.includes('body.dsh-cli-hide-composer:has(.dsh-cli-root) [data-slot="conversation.composer"]')
  && SRC.includes('body.dsh-cli-hide-composer:has(.dsh-cli-embed) [data-slot="conversation.composer"]')
  && SRC.includes("stale composer-hide class cleared"))

if (failures.length > 0) {
  console.error('render assertions failed:', failures.join(', '))
  process.exit(1)
}
console.log(`render assertions: ${assertions}`)

