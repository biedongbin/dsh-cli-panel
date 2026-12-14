/**
 * Client half of the `dsh-cli-panel` bundle.
 *
 * Registers one full-window terminal-style panel:
 *
 *   - `main` key `cli`            the panel itself (central column, full bleed)
 *   - `sidebar.panellist` id `cli`  the sidebar button that selects it
 *
 * The panel binds one Session through `ctx.sessions`, subscribes to that
 * Session's contiguous event window (`binding.eventSource`) and renders the
 * durable log as terminal lines. Input either runs a slash command against the
 * Session or sends a prompt.
 *
 * Everything under "pure core" is deliberately free of React and of the slot
 * runtime: the same line model can drive a real TUI process later.
 */


// ---------------------------------------------------------------- pure core
// The whole pure core lives outside the module-loader factory so Node can
// import this file directly and exercise the real logic (test/core.mjs).
// Nothing in here touches React, the DOM, window or the host.
// `var`, not `const`: the web client loader can evaluate this file twice
// (once inside a combined bundle, once standalone), and a lexical redeclaration
// aborts the whole bundle. The first evaluation's core is reused.
var CORE = (typeof globalThis !== 'undefined' && globalThis.__DSH_CLI_CORE__) || (() => {

    const TOOL_ARGS_MAX = 400
    const TOOL_OUTPUT_MAX = 600

    /** Flatten whatever message shape the log carries into plain text. */
    function asText(value, depth) {
      const level = depth === undefined ? 0 : depth
      if (level > 6 || value === null || value === undefined) return ''
      if (typeof value === 'string') return value
      if (Array.isArray(value)) {
        return value.map(item => asText(item, level + 1)).filter(Boolean).join('\n')
      }
      if (typeof value !== 'object') return ''
      if (typeof value.text === 'string') return value.text
      for (const key of ['content', 'blocks', 'message', 'value', 'data']) {
        if (key in value) {
          const inner = asText(value[key], level + 1)
          if (inner !== '') return inner
        }
      }
      return ''
    }

    /** Source strings older logs used for injections the human did not type. */
    const LEGACY_SYNTHETIC = /inject|system|goal|cron|reminder|schedule|team|subagent|continuation/i

    /**
     * Prefixes the Host writes on user-role turns it injects. The first three
     * are the families the report named (`tool-jobs` notices,
     * `subagent-settled` in both "finished" and "failed before it finished"
     * shapes, and `agent-message` relay); the rest are the other injection
     * kinds that reach the text-only search route (`time-context`,
     * `runtime-context`, `goal`, `skill-invocation`, `model-selection`,
     * `user-approval`, `compact-checkpoint`, `repeat-tool-reminder`, …).
     * Every alternative is anchored at the first non-space character.
     */
    const HOST_NOTICE = /^(?:background job \S+ \(|Background subagent \S+ (?:finished|failed before it finished)\b|Agent \S+ sent a message:|Time sampled while preparing turn\b|Current runtime context\.|<goal_(?:round|blocked|complete)>|<skill_content name=|\[model changed:|\[SCHEDULE REMINDER|The user changed the approval policy|The approval policy changed from|The working directory changed from|This is an automatically generated check|You are repeating the exact same tool call|Repeated tool call detected:)/

    /**
     * True when a `user/message` was written by the human.
     *
     * Structural rule first. A cross-session search hit carries `sourceKind`
     * (the route's copy of `data.source.kind`): only `user` is a human prompt,
     * every other kind (`tool-jobs`, `subagent-settled`, `agent-message`,
     * `time-context`, `runtime-context`, `skill-catalog`, `goal`,
     * `user-approval`, …) is an injection. Session events carry `data.source`
     * in the same two shapes: `{ kind }` on modern logs, a bare string on
     * older ones (verified against 6,375 notices in 615 real sessions).
     *
     * Content fallback last: a hit from an old log has no structural kind, so
     * the notice families the Host writes must also be recognised by the exact
     * prefixes it generates (see HOST_NOTICE). Prefixes are anchored to the
     * first non-space character, so a prompt that merely quotes a notice
     * mid-sentence is kept. Measured over 615 real sessions: 0 real prompts
     * start with one of them.
     *
     * @param value - a search hit, an event, its `data`, or a bare prompt string.
     * @returns false only for material the human did not type.
     */
    function isUserAuthored(value) {
      if (typeof value === 'string') return !HOST_NOTICE.test(value.trimStart())
      if (!value || typeof value !== 'object') return true
      // The route's structural field wins over the text prefixes. `null`
      // means "this log has no source", so the fallback below still runs.
      if (typeof value.sourceKind === 'string' && value.sourceKind !== '') return value.sourceKind === 'user'
      const data = value.data && typeof value.data === 'object' ? value.data : value
      const source = data.source ?? data.origin ?? data.kind
      if (typeof source === 'string') return !LEGACY_SYNTHETIC.test(source)
      if (source && typeof source === 'object' && typeof source.kind === 'string') return source.kind === 'user'
      const blocks = Array.isArray(data.content) ? data.content : null
      const text = blocks === null ? asText(data) : asText(blocks)
      return !HOST_NOTICE.test(text.trimStart())
    }

    /** Session-scoped local prompt history key. */
    function historyKey(sessionId) {
      return `dsh-cli.history.${sessionId}`
    }

    /**
     * Keep a stored prompt list to human lines only, newest 200.
     * The input box is the only writer, but a list saved by an older build (or
     * a foreign tab) can still carry host notices, so both the read and the
     * write path run through this one filter. Entries are `{text, images}`
     * now; a bare string from an older build migrates to `images: []`.
     * @param lines - whatever was stored.
     * @returns `{text, images}[]` the entries worth keeping.
     */
    function trimPromptHistory(lines) {
      if (!Array.isArray(lines)) return []
      const out = []
      for (const line of lines) {
        const entry = normalizePromptEntry(line)
        if (entry === null) continue
        if (entry.text === '' || !isUserAuthored(entry.text)) continue
        out.push(entry)
      }
      return out.slice(-200)
    }

    /** Read `dsh-cli.history.<id>` through the one filter. */
    function readPromptHistory(store, sessionId) {
      try {
        return trimPromptHistory(JSON.parse(store.getItem(historyKey(sessionId)) || '[]'))
      } catch {
        return []
      }
    }

    /** Persist a prompt list through the one filter; returns what was stored. */
    function writePromptHistory(store, sessionId, lines) {
      const kept = trimPromptHistory(lines)
      try {
        store.setItem(historyKey(sessionId), JSON.stringify(kept))
      } catch {
        // localStorage may be full or disabled; the list is best-effort.
      }
      return kept
    }

    /**
     * Collapse the Host's search hits to one row per session.
     *
     * The route returns up to a few hits per session, newest first, because
     * the newest match can be a host injection the human never typed. The
     * decision is per session, not per hit: as long as any hit in the group is
     * user-authored the session survives, carrying its newest human prompt;
     * only a group whose every hit is an injection is dropped. Deciding per
     * hit was the 1.0.7 bug — it filtered the notice and returned nothing, so
     * the whole session disappeared from the list. Two sessions that happen to
     * share the same prompt text also both stay: the row is a session, and a
     * text collision is not an injection.
     *
     * The first hit kept for a session is the newest surviving one because the
     * route orders newest first.
     *
     * @param hits - `payload.hits` from `/api/dsh-cli/search`.
     * @returns one hit per surviving session, in first-seen order.
     */
    function userSearchHits(hits) {
      const list = Array.isArray(hits) ? hits : []
      const order = []
      const groups = new Map()
      for (const hit of list) {
        if (!hit || typeof hit !== 'object') continue
        const sessionId = String(hit.sessionId || '')
        if (sessionId === '') continue
        if (!groups.has(sessionId)) {
          groups.set(sessionId, [])
          order.push(sessionId)
        }
        groups.get(sessionId).push(hit)
      }
      const out = []
      for (const sessionId of order) {
        const pick = groups.get(sessionId).find(candidate => isUserAuthored(candidate))
        if (pick === undefined) continue
        if (String(pick.text || '').trim() === '') continue
        out.push(pick)
      }
      return out
    }

    /** Turn-end reasons are unions of strings and objects; only a real problem deserves a row. */
    function describeEnd(reason) {
      const normal = /^(ok|done|complete|completed|success|succeeded|stop|end)$/i
      if (reason === undefined || reason === null) return ''
      if (typeof reason === 'string') return normal.test(reason) ? '' : reason
      if (typeof reason === 'object') {
        const kind = reason.kind ?? reason.type ?? reason.reason ?? reason.code
        if (typeof kind === 'string') return normal.test(kind) ? '' : kind
      }
      return ''
    }

    /**
     * A turn that did not finish normally (INFO-14). `error` is a real failure
     * (red); `aborted` / `interrupted` are a stop (amber). Anything normal
     * returns null so the caller keeps its old dim line.
     * @returns `{ kind, summary }` or null.
     */
    function failureOf(reason) {
      if (reason === undefined || reason === null) return null
      const container = typeof reason === 'object' ? reason : {}
      const kind = String(
        typeof reason === 'string'
          ? reason
          : container.kind ?? container.type ?? container.reason ?? '',
      ).toLowerCase()
      if (kind !== 'error' && kind !== 'aborted' && kind !== 'interrupted') return null
      if (kind !== 'error') return { kind, summary: '' }
      const error = container.error && typeof container.error === 'object'
        ? container.error
        : (container.reason && typeof container.reason === 'object' ? container.reason : {})
      const summary = String(
        error.message
        || (typeof container.error === 'string' ? container.error : '')
        || container.message
        || [error.code, error.name].filter(part => typeof part === 'string' && part !== '').join(': ')
        || '',
      ).replace(/\s+/g, ' ').trim()
      return { kind, summary }
    }

    /** The job id inside a `source.kind='tool-jobs'` notice: `background job <id> (`. */
    function jobIdOfNotification(text) {
      const match = /background job\s+(\S+)/i.exec(String(text || ''))
      return match === null ? '' : match[1]
    }

    function clip(text, max) {
      if (typeof text !== 'string') return ''
      const single = text.length > max ? `${text.slice(0, max)}…` : text
      return single
    }

    function previewArguments(raw) {
      if (typeof raw !== 'string' || raw === '') return ''
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const parts = Object.entries(parsed).map(([key, value]) => {
            if (typeof value === 'string') return `${key}=${clip(value, 60)}`
            return `${key}=${clip(JSON.stringify(value), 60)}`
          })
          return clip(parts.join(' '), TOOL_ARGS_MAX)
        }
      } catch {
        // Not JSON: fall through to the raw text.
      }
      return clip(raw, TOOL_ARGS_MAX)
    }

    /**
     * Shared edit-call summary. The terminal row, `native` mode cards and the
     * `/diff` listing all read this one derivation instead of parsing arguments
     * three times.
     * @param data - a `tool/call` event payload.
     * @returns `{ file, added, removed, diff }`, or null when this is not an edit.
     */
    function editSummaryOf(data) {
      if (!data || typeof data !== 'object') return null
      const name = String(data.name || '')
      if (!/(write|edit|patch|str_replace|create_file)/i.test(name) || /(read|list|search|grep)/i.test(name)) return null
      let parsed
      try {
        parsed = JSON.parse(String(data.arguments || '{}'))
      } catch {
        return null
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
      const file = String(parsed.file_path || parsed.path || parsed.file || '')
      if (file === '') return null
      const oldText = String(parsed.old_string || parsed.old_str || '')
      const newText = String(parsed.content || parsed.new_string || parsed.new_str || '')
      const diff = [
        ...oldText.split('\n').filter(line => line !== '').map(line => `- ${line}`),
        ...newText.split('\n').filter(line => line !== '').map(line => `+ ${line}`),
      ].slice(0, 200)
      return {
        file,
        name: /write|create_file/i.test(name) ? 'Write' : 'Update',
        added: countLines(newText),
        removed: countLines(oldText),
        content: newText,
        diff: diff.length > 0 ? diff : undefined,
      }
    }

    // ---------------------------------------------------- terminal (log) lines
    /** Claude Code's name for a tool; MCP prefixes are stripped first. */
    const TOOL_LABELS = {
      bash: 'Bash',
      read: 'Read',
      read_image: 'Read',
      write: 'Write',
      edit: 'Update',
      str_replace_editor: 'Update',
      create_file: 'Write',
      grep: 'Grep',
      glob: 'Glob',
      web_search: 'WebSearch',
      web_fetch: 'WebFetch',
      subagent: 'Task',
      subagent_fork: 'Task',
      send_message: 'Send',
      wait_agent: 'Wait',
      list_agents: 'Agents',
      interrupt_agent: 'Interrupt',
      todo_write: 'Todo',
    }

    /** @returns the tool's terminal display name (`bash` → `Bash`). */
    function toolLabelOf(name) {
      const raw = String(name || 'tool')
      const bare = raw.replace(/^mcp__[^_]+_+/i, '')
      const exact = TOOL_LABELS[bare.toLowerCase()]
      if (exact !== undefined) return exact
      if (/web_?search|websearch/i.test(bare)) return 'WebSearch'
      if (/web_?fetch|webfetch|webreader|fetch/i.test(bare)) return 'WebFetch'
      return bare.slice(0, 1).toUpperCase() + bare.slice(1)
    }

    /** The display family of a tool: one table drives titles, keys and cards. */
    function toolVariantOf(name) {
      const bare = String(name || '').toLowerCase().replace(/^mcp__[^_]+_+/, '')
      if (bare === '') return 'generic'
      if (/^(?:bash|shell|exec|terminal|run)/.test(bare)) return 'bash'
      if (/read_image|readimage/.test(bare)) return 'readImage'
      if (/^read/.test(bare)) return 'read'
      if (/^(?:write|create_file)/.test(bare)) return 'write'
      if (/^(?:edit|patch|str_replace)/.test(bare)) return 'edit'
      if (/grep/.test(bare)) return 'grep'
      if (/glob|find_files?/.test(bare)) return 'glob'
      if (/web_?fetch|webfetch|webreader/.test(bare)) return 'webFetch'
      if (/web_?search|websearch/.test(bare)) return 'webSearch'
      if (/^subagent_fork/.test(bare)) return 'subagentFork'
      if (/^(?:subagent|task)/.test(bare)) return 'subagent'
      if (/todo/.test(bare)) return 'todo'
      if (/send_message/.test(bare)) return 'sendMessage'
      if (/job_output/.test(bare)) return 'jobOutput'
      return 'generic'
    }

    const TOOL_TITLE_KEYS = {
      bash: 'tool.title.bash',
      read: 'tool.title.read',
      readImage: 'tool.title.readImage',
      write: 'tool.title.write',
      edit: 'tool.title.edit',
      grep: 'tool.title.grep',
      glob: 'tool.title.glob',
      webFetch: 'tool.title.webFetch',
      webSearch: 'tool.title.webSearch',
      subagent: 'tool.title.subagent',
      subagentFork: 'tool.title.subagentFork',
      todo: 'tool.title.todo',
      sendMessage: 'tool.title.sendMessage',
      jobOutput: 'tool.title.jobOutput',
      generic: 'tool.title.generic',
    }

    /** @returns the dictionary key of a tool's display title. */
    function toolTitleKeyOf(name) {
      return TOOL_TITLE_KEYS[toolVariantOf(name)] || TOOL_TITLE_KEYS.generic
    }

    /** Parse `arguments` (JSON string or already-parsed object); null when not an object. */
    function toolArgsOf(raw) {
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
      const source = String(raw === undefined || raw === null ? '' : raw)
      if (source === '') return {}
      try {
        const parsed = JSON.parse(source)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
      } catch {
        return null
      }
    }

    const firstArgLine = value => clip(String(value).split('\n')[0], 120)

    /**
     * The one typed summary both the terminal line and the native card print:
     * command / path / pattern / url / description, never a JSON preview.
     * @returns one line, at most 120 characters.
     */
    function toolSummaryOf(name, raw) {
      const parsed = toolArgsOf(raw)
      const source = typeof raw === 'string' ? raw : ''
      if (parsed === null) return clip(source.replace(/\s+/g, ' '), 120)
      const pick = (...keys) => {
        for (const key of keys) {
          const value = parsed[key]
          if (typeof value === 'string' && value.trim() !== '') return value.trim()
        }
        return ''
      }
      switch (toolVariantOf(name)) {
        case 'bash': return firstArgLine(pick('command') || pick('description'))
        case 'read':
        case 'readImage':
        case 'write':
        case 'edit': return firstArgLine(pick('file_path', 'path', 'file'))
        case 'grep': {
          const pattern = firstArgLine(pick('pattern', 'query'))
          const path = firstArgLine(pick('path'))
          return path === '' ? pattern : `${pattern}, ${path}`
        }
        case 'glob': return firstArgLine(pick('pattern') || pick('path'))
        case 'webFetch': return firstArgLine(pick('url'))
        case 'webSearch': {
          const many = Array.isArray(parsed.queries) ? parsed.queries.filter(value => typeof value === 'string' && value !== '') : []
          return firstArgLine(many.length > 0 ? many.join(', ') : (pick('query') || pick('pattern') || pick('url')))
        }
        case 'subagent':
        case 'subagentFork': return firstArgLine(pick('description') || pick('prompt'))
        case 'sendMessage': return firstArgLine(pick('agent') || pick('agent_id') || pick('target'))
        case 'jobOutput': return firstArgLine(pick('job_id'))
        case 'todo': {
          const list = Array.isArray(parsed.todos) ? parsed.todos : []
          const done = list.filter(item => item && /^(completed|done)$/i.test(String(item.status || ''))).length
          const active = list.find(item => item && /^(in_progress|running|active)$/i.test(String(item.status || '')))
          const head = `${done}/${list.length}`
          return active && typeof active.content === 'string' && active.content.trim() !== ''
            ? `${head} \u00B7 ${firstArgLine(active.content.trim())}`
            : head
        }
        default: {
          for (const value of Object.values(parsed)) {
            if (typeof value === 'string' && value.trim() !== '') return firstArgLine(value.trim())
            if (typeof value === 'number' || typeof value === 'boolean') return String(value)
          }
          return clip(source.replace(/\s+/g, ' '), 120)
        }
      }
    }

    /** Backwards-compatible name: the terminal's parenthesised argument text. */
    function logArgsOf(name, raw) {
      return toolSummaryOf(name, raw)
    }

    /**
     * Ordered field grid of one tool call. Values are argument text; raw JSON is
     * never put into a `dd` (a non-object `arguments` degrades to no fields).
     * @returns `[{ key, labelKey?, label?, value, mono? }]`.
     */
    function toolFieldsOf(name, raw, extra) {
      const parsed = toolArgsOf(raw) || {}
      const text = key => {
        const value = parsed[key]
        if (typeof value === 'string') return value.trim()
        if (typeof value === 'number' || typeof value === 'boolean') return String(value)
        return ''
      }
      const fields = []
      const add = (key, labelKey, value, mono) => {
        if (value === undefined || value === null) return
        const textValue = String(value)
        if (textValue === '') return
        fields.push({ key, label: labelKey, value: textValue, mono: mono === true })
      }
      const nameValue = key => text(key)
      switch (toolVariantOf(name)) {
        case 'bash':
          add('command', 'tool.field.command', nameValue('command'), true)
          add('workdir', 'tool.field.workdir', nameValue('workdir'))
          add('description', 'tool.field.description', nameValue('description'))
          break
        case 'read':
        case 'readImage':
          add('file_path', 'tool.field.file', nameValue('file_path') || nameValue('path'))
          add('offset', 'tool.field.offset', nameValue('offset'))
          add('limit', 'tool.field.limit', nameValue('limit'))
          break
        case 'write':
          add('file_path', 'tool.field.file', nameValue('file_path') || nameValue('path'))
          add('lines', 'tool.field.lines', nameValue('content') === '' ? '' : String(countLines(nameValue('content'))))
          break
        case 'edit': {
          const edit = extra && extra.edit ? extra.edit : null
          add('file_path', 'tool.field.file', nameValue('file_path') || nameValue('path') || (edit && edit.file))
          add('added', 'tool.field.added', edit ? `+${edit.added}` : '')
          add('removed', 'tool.field.removed', edit ? `\u2212${edit.removed}` : '')
          break
        }
        case 'grep':
          add('pattern', 'tool.field.pattern', nameValue('pattern') || nameValue('query'))
          add('path', 'tool.field.path', nameValue('path'))
          add('include', 'tool.field.include', nameValue('include'))
          break
        case 'glob':
          add('pattern', 'tool.field.pattern', nameValue('pattern'))
          add('path', 'tool.field.path', nameValue('path'))
          break
        case 'webFetch':
          add('url', 'tool.field.url', nameValue('url'))
          break
        case 'webSearch':
          add('query', 'tool.field.query', nameValue('query')
            || (Array.isArray(parsed.queries) ? parsed.queries.filter(value => typeof value === 'string').join(', ') : ''))
          break
        case 'subagent':
        case 'subagentFork':
          add('description', 'tool.field.description', nameValue('description'))
          add('name', 'tool.field.name', nameValue('name') || (extra && extra.name))
          add('id', 'tool.field.id', extra && extra.id)
          break
        case 'todo': {
          const list = Array.isArray(parsed.todos) ? parsed.todos : []
          const done = list.filter(item => item && /^(completed|done)$/i.test(String(item.status || ''))).length
          add('progress', 'tool.field.progress', list.length === 0 ? '' : `${done}/${list.length}`)
          break
        }
        case 'sendMessage':
          add('agent', 'tool.field.agent', nameValue('agent') || nameValue('agent_id'))
          add('message', 'tool.field.message', nameValue('message'))
          break
        case 'jobOutput':
          add('job_id', 'tool.field.jobId', nameValue('job_id'))
          break
        default: {
          for (const [key, value] of Object.entries(parsed)) {
            if (fields.length >= 4) break
            if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
              add(key, '', value)
            }
          }
        }
      }
      return fields
    }

    /**
     * Foldable sub-blocks of a call (`任务内容` for a subagent). Only real
     * argument text, never JSON.
     * @returns `[{ key, labelKey, text }]`.
     */
    function toolBlocksOf(name, raw) {
      const parsed = toolArgsOf(raw) || {}
      const variant = toolVariantOf(name)
      const blocks = []
      const prompt = typeof parsed.prompt === 'string' ? parsed.prompt : ''
      if ((variant === 'subagent' || variant === 'subagentFork') && prompt.trim() !== '') {
        blocks.push({ key: 'prompt', labelKey: 'tool.field.task', text: prompt })
      }
      const todos = Array.isArray(parsed.todos) ? parsed.todos : []
      if (variant === 'todo' && todos.length > 0) {
        blocks.push({
          key: 'todos',
          labelKey: 'tool.field.todos',
          items: todos.map(item => ({
            status: String(item && item.status || 'pending'),
            content: String(item && item.content || ''),
          })),
        })
      }
      return blocks
    }

    /**
     * The result summary of one tool, shared by the terminal block and the card:
     * Read → line count, Write → `Wrote N lines to <path>`, Update → `Updated …`,
     * Grep → `N matches in M files`. A failure keeps five lines visible.
     * @returns `{ head, more, raw, failed }`.
     */
    function toolResultSummaryOf(name, input) {
      const result = input || {}
      const raw = String(result.text === undefined || result.text === null ? '' : result.text)
      const lines = raw.replace(/\r/g, '').split('\n')
      const total = countLines(raw)
      const edit = result.edit && typeof result.edit === 'object' ? result.edit : null
      const variant = toolVariantOf(name)
      if (result.failed === true) {
        const shown = 5
        return { head: lines.slice(0, shown), more: Math.max(0, total - shown), raw: lines.slice(shown).join('\n'), failed: true }
      }
      if (variant === 'read' || variant === 'readImage') {
        return { head: [`Read ${total} lines`], more: 0, raw: '', failed: false }
      }
      if (edit !== null && edit.name === 'Write') {
        return { head: [`Wrote ${countLines(edit.content)} lines to ${edit.file}`], more: 0, raw: '', failed: false }
      }
      if (edit !== null) {
        return {
          head: [`Updated ${edit.file} with ${plural(edit.added, 'addition', 'additions')} and ${plural(edit.removed, 'removal', 'removals')}`],
          more: 0,
          raw: '',
          failed: false,
        }
      }
      if (variant === 'grep') {
        const hitLines = lines.filter(line => /^[^:\n]+:\d+:/.test(line))
        if (hitLines.length > 0) {
          const files = new Set(hitLines.map(line => line.slice(0, line.indexOf(':')))).size
          return {
            head: [`${hitLines.length} matches in ${files} files`],
            more: Math.max(0, total - hitLines.length),
            raw: lines.slice(hitLines.length).join('\n'),
            failed: false,
          }
        }
      }
      if (variant === 'glob') {
        const paths = lines.filter(line => line.trim() !== '').length
        return { head: [`${paths} paths`], more: Math.max(0, total - 3), raw: lines.slice(3).join('\n'), failed: false }
      }
      return { head: lines.slice(0, 3), more: Math.max(0, total - 3), raw: lines.slice(3).join('\n'), failed: false }
    }

    /** @returns the whole tool line: `⏺ Bash(ls -la)` (prefix is 2 columns). */
    function logToolLine(row) {
      const label = row && row.toolLabel !== undefined ? row.toolLabel : toolLabelOf(row && row.toolName)
      const args = row && row.toolLineArgs !== undefined ? row.toolLineArgs : logArgsOf(row && row.toolName, row && row.toolArgsRaw)
      return `\u23FA ${label}(${args})`
    }

    /** `1234` → `1.2k`; the turn status line in the terminal. */
    function tokenShort(count) {
      if (!(count > 0)) return ''
      return count >= 1000 ? `${Math.round(count / 100) / 10}k` : String(count)
    }

    /** `12` → `12 additions`; singular forms matter in the summary line. */
    function plural(count, one, many) {
      return `${count} ${count === 1 ? one : many}`
    }

    /**
     * The terminal's view of a result: the same `toolResultSummaryOf` the card
     * uses, so the two modes can never drift.
     * @returns `{ head, more, raw, label, failed }`.
     */
    function logResultOf(row) {
      const text = row && row.raw !== undefined ? row.raw : (row && row.text !== undefined ? row.text : '')
      const summary = toolResultSummaryOf(row && row.toolName, {
        text,
        failed: Boolean(row && row.tone === 'error'),
        edit: row && row.edit ? row.edit : null,
      })
      return { ...summary, label: toolLabelOf(row && row.toolName) }
    }

    /**
     * Image attachments carried by one user message. DSH nests them under
     * `attachment`; older shapes kept `source` or the block itself. Every one
     * carries an `attachmentId` of the form `sha256:<64 hex>` plus mediaType
     * and the intrinsic width/height the thumbnail uses to keep its ratio.
     */
    function imageAttachmentsOf(blocks) {
      const out = []
      for (const block of Array.isArray(blocks) ? blocks : []) {
        if (!block || block.type !== 'image') continue
        const meta = block.attachment && typeof block.attachment === 'object'
          ? block.attachment
          : (block.source && typeof block.source === 'object' ? block.source : block)
        const rawId = String(meta.attachmentId || meta.id || meta.sha || '')
        const sha = (/sha256:([0-9a-f]{64})/i.exec(rawId) || /^([0-9a-f]{64})$/i.exec(rawId) || [])[1]
        out.push({
          sha: sha === undefined ? '' : sha.toLowerCase(),
          mediaType: String(meta.mediaType || meta.mimeType || block.mediaType || 'image'),
          width: Number(meta.width) || 0,
          height: Number(meta.height) || 0,
          bytes: Number(meta.bytes) || 0,
          name: String(meta.name || meta.filename || 'image'),
        })
      }
      return out
    }

    /**
     * One durable (or transient) log entry as terminal rows.
     * @param entry - `SessionEventLikeEntry`.
     * @returns zero or more `{ tone, text }` rows.
     */
    function rowsOfEntry(entry, translate) {
      const tr = typeof translate === 'function' ? translate : key => key
      if (entry && entry.type === 'transient') {
        // Live assistant frames arrive outside the durable cursor; render whatever
        // text they carry so the transcript is not blank while the model types.
        const event = entry.event
        if (!event || event.type !== 'assistant/live-chunk') return []
        const chunk = event.data && event.data.chunk
        const text = asText(chunk)
        if (text === '') return []
        const kind = String(chunk && chunk.type || '')
        if (/reason|thinking/i.test(kind)) {
          // Neutral cell: the body carries no marker. Each view model prints
          // its own glyph (native preview, cards `⋯ 思考 · N`, log `✻ 思考`).
          return [{ tone: 'reason', body: text, chars: text.length, streaming: true }]
        }
        if (/tool.*(result|output)/i.test(kind)) {
          return [{ tone: 'output', text, streaming: true }]
        }
        if (/tool.*call/i.test(kind)) {
          const name = String(chunk && chunk.name || 'tool')
          return [{ tone: 'tool', toolName: name, toolArgs: '', toolArgsRaw: '', state: 'running', streaming: true }]
        }
        return [{ tone: 'assistant', text, streaming: true }]
      }
      if (!entry || entry.type !== 'event') return []
      const event = entry.event
      if (!event || typeof event.type !== 'string') return []
      const data = event.data || {}
      switch (event.type) {
        case 'user/message': {
          const source = data.source ?? data.origin ?? data.kind
          // Legacy string markers still hide their rows exactly as before.
          // Object markers (`tool-jobs`, `subagent-settled`, `agent-message`, …)
          // keep the transcript row unchanged; only the provenance bit tells
          // Ctrl+R that the human did not type it.
          if (typeof source === 'string' && LEGACY_SYNTHETIC.test(source)) return []
          const authored = isUserAuthored(event)
          const blocks = Array.isArray(data.content) ? data.content : null
          const rows = []
          const images = imageAttachmentsOf(blocks)
          const raw = blocks !== null ? asText(blocks.filter(block => !block || block.type !== 'image')) : asText(data.content ?? data.message ?? data)
          if (/^\s*\[SCHEDULE REMINDER BATCH\]/.test(String(raw)) || String(raw).includes('This is a scheduled message from the user')) return []
          const text = stripSystemReminders(String(raw))
            .replace(/Time sampled while preparing turn[^\n]*/g, ' ')
            .replace(/Browser time zone for this request:[^\n]*/g, ' ')
            .replace(/Elapsed since the preceding[^\n]*/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim()
          if (text !== '' || images.length > 0) {
            // A Host injection is not a prompt: it leaves the `❯` shape and the
            // user bubble for a dim notice row, in all three modes (INFO-18).
            const injected = authored !== true
            const row = {
              tone: injected ? 'dim' : 'user',
              // No prompt glyph here: `❯` belongs to the log/cards view models.
              text,
              at: typeof entry.event.time === 'number' ? entry.event.time : undefined,
              authored,
            }
            if (injected) row.injected = true
            if (images.length > 0) row.images = images
            rows.push(row)
          }
          return rows
        }
        case 'agent/inbox/spliced': {
          // Inbox splices are queue mutations: each inserted item is a full
          // UserMessage (`content` blocks, same shape as `user/message`). A
          // message that carries images must stay visible in every transcript
          // mode, so it becomes one user cell; text-only splices stay out of
          // the transcript (the queue dock already owns that state).
          const inserted = Array.isArray(data.inserted) ? data.inserted : []
          const rows = []
          for (const message of inserted) {
            const blocks = message && Array.isArray(message.content) ? message.content : null
            const images = imageAttachmentsOf(blocks)
            if (images.length === 0) continue
            const raw = blocks !== null ? asText(blocks.filter(block => !block || block.type !== 'image')) : asText(message)
            rows.push({
              tone: 'user',
              text: stripSystemReminders(raw).trim(),
              at: typeof event.time === 'number' ? entry.event.time : undefined,
              images,
              spliced: true,
            })
          }
          return rows
        }
        case 'assistant/message': {
          const message = data.message ?? data
          const blocks = message && Array.isArray(message.content) ? message.content : null
          const rows = []
          if (blocks !== null) {
            const reasoning = blocks
              .filter(block => block && (block.type === 'reasoning' || block.type === 'thinking'))
              .map(block => asText(block)).join('\n').trim()
            if (reasoning !== '') {
              rows.push({
                tone: 'reason',
                // The whole reasoning body; every view model owns its own
                // summary line (`✻ 思考`, `Think`, `⋯ 思考 · N`).
                body: reasoning.slice(0, 4000),
                chars: reasoning.length,
              })
            }
          }
          let text = blocks !== null
            ? blocks.filter(block => !block || (block.type !== 'reasoning' && block.type !== 'thinking')).map(block => asText(block)).join('\n')
            : asText(message)
          if (text !== '') {
            // A terminal-style bullet meta line (`* 3697.8s · ↑ 9k tokens`) is
            // consumed here and rendered as the structured meta chip instead of
            // leaking a literal `*` into the transcript.
            let consumedSeconds = 0
            let consumedTokens = 0
            text = String(text).split('\n').filter(line => {
              const hit = /^\s*\*\s*(\d+(?:\.\d+)?)s\s*·\s*↑?\s*([0-9.,]+k?)\s*tokens?\s*$/i.exec(line)
              if (hit === null) return true
              consumedSeconds = Number(hit[1]) || 0
              consumedTokens = parseTokenShort(hit[2])
              return false
            }).join('\n').trim()
            const message = (data && (data.message || data)) || {}
            const messageUsage = (message && message.usage) || (data && data.usage) || {}
            rows.push({
              tone: 'assistant',
              text,
              at: typeof event.time === 'number' ? event.time : undefined,
              tokens: Number(messageUsage.outputTokens) || consumedTokens || 0,
              seconds: consumedSeconds > 0 ? consumedSeconds : undefined,
            })
          }
          if (data.interrupted === true) rows.push({ tone: 'dim', notice: 'interrupted' })
          return rows
        }
        case 'tool/call': {
          const edit = editSummaryOf(data)
          const callId = data.callId !== undefined ? data.callId : data.id
          const startedAt = typeof event.time === 'number' ? event.time : undefined
          if (edit !== null) {
            return [{
              tone: 'edit',
              path: edit.file,
              file: edit.file,
              added: edit.added,
              removed: edit.removed,
              diff: edit.diff,
              toolName: String(data.name || ''),
              toolArgsRaw: String(data.arguments === undefined ? '' : data.arguments),
              toolLabel: edit.name,
              edit,
              callId: callId === undefined ? undefined : String(callId),
              startedAt,
              state: 'running',
            }]
          }
          const name = String(data.name || 'tool')
          const args = previewArguments(data.arguments)
          return [{
            tone: 'tool',
            toolName: name,
            toolArgs: args,
            toolArgsRaw: String(data.arguments === undefined ? '' : data.arguments),
            toolLineArgs: logArgsOf(name, data.arguments),
            callId: callId === undefined ? undefined : String(callId),
            startedAt,
            state: 'running',
          }]
        }
        case 'tool/result': {
          const raw = asText(data.message ?? data).trim()
          // §INFO-14: three shapes mark a failure. `data.error = {code, name}`
          // is the one the Host writes 1247 times; missing it painted a failed
          // result as a grey output row.
          const failed = data.isError === true
            || (data.message && data.message.isError === true)
            || (data.error !== undefined && data.error !== null)
            || data.reason !== undefined
          const errorCode = data.error && typeof data.error === 'object'
            ? [data.error.code, data.error.name].filter(part => typeof part === 'string' && part !== '').join(': ')
            : ''
          if (raw === '' && errorCode === '') return []
          if (raw === '') return [{ tone: 'error', body: errorCode, raw: errorCode, lines: 1, toolId: data.id || data.toolId || data.name }]
          // §3.0.3: 3 lines in every mode, 5 for a failure. The shared cell
          // keeps the whole body; clipping and the `… +N lines` fold control
          // are decided by each view model.
          const row = {
            tone: failed ? 'error' : 'output',
            body: raw.slice(0, TOOL_OUTPUT_MAX * 4),
            raw: raw.slice(0, TOOL_OUTPUT_MAX * 4),
            lines: countLines(raw),
            toolId: data.id || data.toolId || data.name,
            failed,
          }
          if (errorCode !== '') row.errorCode = errorCode
          return [row]
        }
        case 'turn/end': {
          // A failed/aborted turn is not "normal ended" noise (INFO-14): it
          // owns an explicit red/amber status row, never the dim notice.
          const failure = failureOf(data.reason)
          if (failure !== null) {
            return [{
              tone: 'turnend',
              failKind: failure.kind,
              summary: failure.summary,
              endTurn: data.turn,
            }]
          }
          const reason = describeEnd(data.reason)
          return reason === '' ? [] : [{ tone: 'dim', notice: 'turnEnded', reason, endTurn: data.turn }]
        }
        case 'todo/write': {
          const todos = (Array.isArray(data.todos) ? data.todos : []).map(item => ({
            content: String(item && item.content || ''),
            status: String(item && item.status || 'pending').toLowerCase(),
          })).filter(item => item.content !== '')
          return todos.length === 0 ? [] : [{ tone: 'todo', todos }]
        }
        case 'job/registered':
        case 'job/settled':
          // Paired in `buildRows` (one card per jobId), never a row of their own.
          return []
        case 'llm/retry':
          return [{ tone: 'dim', notice: 'retrying' }]
        case 'compaction/summary':
          return [{ tone: 'dim', notice: 'compacted' }]
        default:
          return []
      }
    }

    /**
     * Fold the whole event window into display rows.
     * @param entries - window entries in log order.
     * @param limit - maximum rows to keep (the tail wins).
     */
    function buildRows(entries, limit, translate) {
      const max = limit === undefined ? 600 : limit
      const rows = []
      const tr = typeof translate === 'function' ? translate : key => key
      const turnStart = new Map()
      let pendingCallTime = null
      let lastCallRow = null
      // Live frames stay in the window after their durable message lands; drop the
      // duplicate instead of showing the answer twice.
      const settled = []
      for (const entry of entries || []) {
        const event = entry && entry.type === 'event' ? entry.event : null
        if (event && event.type === 'assistant/message') {
          const text = asText(event.data && (event.data.message ?? event.data)).trim()
          if (text !== '') settled.push(text)
        }
      }
      // INFO-17: `job/registered` and `job/settled` are one job seen twice, and
      // the settle can land many turns later. Pair them by jobId before the
      // walk; `jobNotices` keeps the Host notification for the card body so the
      // same job is never painted once as a card and once as a notice line.
      const jobInfo = new Map()
      const jobNotices = new Map()
      for (const entry of entries || []) {
        const event = entry && entry.type === 'event' ? entry.event : null
        if (event === null || event === undefined) continue
        if (event.type === 'job/registered' || event.type === 'job/settled') {
          const data = event.data || {}
          const jobId = String(data.jobId || '')
          if (jobId === '') continue
          const info = jobInfo.get(jobId) || { jobId }
          if (data.label !== undefined) info.label = String(data.label)
          if (data.kind !== undefined) info.kind = String(data.kind)
          if (data.owner !== undefined) info.owner = String(data.owner)
          if (data.toolCall !== undefined) info.toolCall = data.toolCall
          if (typeof data.startedAt === 'number') info.startedAt = data.startedAt
          if (event.type === 'job/settled') {
            if (typeof data.finishedAt === 'number') info.finishedAt = data.finishedAt
            if (data.status !== undefined) info.status = String(data.status)
            if (data.cause !== undefined) info.cause = String(data.cause)
            if (data.detail !== undefined) info.detail = String(data.detail)
            info.settled = true
          } else {
            info.registered = true
          }
          jobInfo.set(jobId, info)
          continue
        }
        if (event.type === 'user/message') {
          const data = event.data || {}
          const source = data.source ?? data.origin
          if (!source || typeof source !== 'object' || source.kind !== 'tool-jobs') continue
          const text = asText(data.content ?? data.message ?? data).trim()
          const jobId = jobIdOfNotification(text)
          if (jobId !== '') jobNotices.set(jobId, text)
        }
      }
      // The one card per job, addressed by jobId while the walk emits it.
      const jobRows = new Map()
      let currentTurn = null
      let currentStep = null
      // Per-call bookkeeping so a result knows which tool it belongs to (the
      // result event carries no name) and so a turn can total its output tokens.
      const calls = new Map()
      let lastCall = null
      const turnTokens = new Map()
      for (const entry of entries || []) {
        const event = entry && entry.type === 'event' ? entry.event : null
        if (event && event.type === 'turn/start' && event.data && event.data.turn !== undefined) currentTurn = event.data.turn
        if (event && event.type === 'step/start' && event.data) currentStep = event.data.step !== undefined ? event.data.step : currentStep
        if (event && event.type === 'turn/start' && typeof event.time === 'number') {
          turnStart.set(event.data && event.data.turn, event.time)
        }
        if (event && event.type === 'assistant/message' && currentTurn !== null) {
          const message = (event.data && event.data.message) || event.data || {}
          const usage = message.usage || (event.data && event.data.usage) || {}
          const output = Number(usage.outputTokens)
          if (output > 0) turnTokens.set(currentTurn, (turnTokens.get(currentTurn) || 0) + output)
        }
        if (event && event.type === 'turn/end') {
          const data = event.data || {}
          const started = turnStart.get(data.turn)
          let painted = false
          if (typeof started === 'number' && typeof event.time === 'number') {
            const seconds = Math.max(0, Math.round((event.time - started) / 100) / 10)
            rows.push({
              tone: 'status',
              turn: data.turn,
              seconds,
              tokens: turnTokens.get(data.turn) || 0,
              turnStats: { seconds, tokens: turnTokens.get(data.turn) || 0 },
            })
            painted = true
          }
          const failure = failureOf(data.reason)
          if (failure !== null) {
            rows.push({
              tone: 'turnend',
              failKind: failure.kind,
              summary: failure.summary,
              turn: data.turn,
              step: currentStep,
            })
            painted = true
          }
          if (painted) continue
          // Normal end without a start time still keeps the old dim notice.
          for (const row of rowsOfEntry(entry, tr)) {
            if (currentTurn !== null) row.turn = currentTurn
            if (row.step === undefined) row.step = currentStep
            rows.push(row)
          }
          continue
        }
        if (event && (event.type === 'job/registered' || event.type === 'job/settled')) {
          const data = event.data || {}
          const jobId = String(data.jobId || '')
          if (jobId === '') continue
          const info = jobInfo.get(jobId) || { jobId }
          const existing = jobRows.get(jobId)
          if (existing !== undefined) {
            if (info.label !== undefined) existing.label = info.label
            if (typeof info.startedAt === 'number') existing.startedAt = info.startedAt
            if (typeof info.finishedAt === 'number') existing.finishedAt = info.finishedAt
            if (info.status !== undefined) existing.status = info.status
            if (info.cause !== undefined) existing.cause = info.cause
            if (info.detail !== undefined) existing.detail = info.detail
            existing.settled = info.settled === true
            if (currentTurn !== null) existing.turn = currentTurn
          } else {
            const row = {
              tone: 'job',
              jobId,
              label: info.label === undefined || info.label === '' ? jobId : info.label,
              kind: info.kind === undefined ? '' : info.kind,
              owner: info.owner,
              startedAt: info.startedAt,
              finishedAt: info.finishedAt,
              status: info.status === undefined ? (info.settled === true ? 'completed' : 'running') : info.status,
              cause: info.cause,
              detail: info.detail,
              jobOutput: jobNotices.get(jobId),
              settled: info.settled === true,
              turn: currentTurn === null ? undefined : currentTurn,
              step: currentStep,
            }
            jobRows.set(jobId, row)
            rows.push(row)
          }
          continue
        }
        if (event && event.type === 'todo/write') {
          // The Host writes the whole list every time; keep only the newest
          // complete snapshot (INFO-20) and let it replace the older block.
          for (let index = rows.length - 1; index >= 0; index -= 1) {
            if (rows[index] && rows[index].tone === 'todo') rows.splice(index, 1)
          }
        }
        if (event && event.type === 'user/message') {
          const data = event.data || {}
          const source = data.source ?? data.origin
          if (source && typeof source === 'object' && source.kind === 'tool-jobs') {
            const notice = asText(data.content ?? data.message ?? data)
            const jobId = jobIdOfNotification(notice)
            // INFO-17 dedup: the paired job card already carries this body;
            // the Host's notice line must not appear a second time.
            if (jobId !== '' && jobInfo.has(jobId)) continue
          }
        }
        if (event && event.type === 'tool/call') {
          if (typeof event.time === 'number') pendingCallTime = event.time
          const callId = event.data && (event.data.callId !== undefined ? event.data.callId : event.data.id)
          lastCall = {
            name: String((event.data && event.data.name) || ''),
            args: String((event.data && event.data.arguments) || ''),
            edit: editSummaryOf(event.data),
            callId: callId === undefined ? undefined : String(callId),
            // Per-call start: a second call used to overwrite the single
            // pending timestamp, so parallel calls reported the wrong duration.
            startedAt: typeof event.time === 'number' ? event.time : undefined,
            row: null,
          }
          if (callId !== undefined) calls.set(String(callId), lastCall)
          lastCallRow = null
        }
        if (event && event.type === 'tool/result') {
          const data = event.data || {}
          const failed = data.isError === true
            || (data.message && data.message.isError === true)
            || (data.error !== undefined && data.error !== null)
            || data.reason !== undefined
          // The result event has no tool name: `message.source.callId` is the
          // only link back to the call (and therefore to its card).
          const resultId = (data.message && (data.message.toolCallId
            || (data.message.source && data.message.source.callId)))
            || data.toolCallId || data.callId || data.id
          const call = (resultId !== undefined && calls.get(String(resultId))) || lastCall
          let seconds
          const started = call !== null && call.startedAt !== undefined ? call.startedAt : pendingCallTime
          if (typeof event.time === 'number' && started !== null && started !== undefined) {
            seconds = Math.max(0, Math.round((event.time - started) / 100) / 10)
          }
          pendingCallTime = null
          const produced = rowsOfEntry(entry, tr)
          const first = produced[0]
          const resultText = first === undefined ? '' : String(first.raw !== undefined ? first.raw : first.body || '')
          const failedRow = produced.some(row => row.tone === 'error')
          const bad = failed || failedRow
          if (bad) produced.push({ tone: 'dim', notice: 'failHint' })
          if (call !== null && call.row !== null && call.row !== undefined) {
            call.row.state = bad ? 'error' : 'ok'
            if (seconds !== undefined) call.row.seconds = seconds
            if (typeof event.time === 'number') call.row.endedAt = event.time
            call.row.result = { text: resultText, failed: bad }
            if (data.meta && typeof data.meta === 'object') call.row.meta = data.meta
          }
          if (first !== undefined && seconds !== undefined) first.seconds = seconds
          for (const row of produced) {
            if (call !== null) {
              row.toolName = call.name
              row.toolArgsRaw = call.args
              row.callId = call.callId
              if (call.edit !== null && call.edit !== undefined) row.edit = call.edit
            }
            if ((row.tone === 'output' || row.tone === 'error') && call !== null && call.row !== null && call.row !== undefined) {
              // The card renders its own 调用结果 area; the terminal keeps the
              // independent ⎿ rows. Marking them keeps native from painting the
              // same text twice. A result whose call fell out of the window has
              // no card, so it stays a standalone row everywhere.
              row.absorbed = true
            }
            if (currentTurn !== null) row.turn = currentTurn
            if (row.step === undefined) row.step = data.step !== undefined ? data.step : currentStep
            row.transient = false
            rows.push(row)
          }
          continue
        }
        for (const row of rowsOfEntry(entry, tr)) {
          if (entry && entry.type === 'transient' && settled.some(text => text.includes(String(row.text !== undefined ? row.text : row.body || '').trim()))) continue
          if (currentTurn !== null) row.turn = currentTurn
          if (row.step === undefined) row.step = event && event.data && event.data.step !== undefined ? event.data.step : currentStep
          row.transient = entry && entry.type === 'transient'
          if (row.tone === 'tool' || row.tone === 'edit') {
            lastCallRow = row
            if (lastCall !== null) lastCall.row = row
          }
          rows.push(row)
        }
      }
      const merged = []
      for (const row of rows) {
        const previous = merged[merged.length - 1]
        // Assistant text streams in token-sized deltas. Folding the same
        // turn + step into one row keeps the markdown parser on the growing
        // paragraph; one row per delta used to become one paragraph per token.
        const foldable = row.tone === 'reason' || row.tone === 'output' || row.tone === 'assistant'
        const sameGroup = previous !== undefined && foldable && previous.tone === row.tone
          && previous.turn === row.turn
          && (previous.step === row.step || (previous.step === undefined && row.step === undefined))
          && (row.tone !== 'output' || previous.toolId === undefined || row.toolId === undefined || previous.toolId === row.toolId)
        if (!sameGroup) { merged.push(row); continue }
        // Once a durable block lands, it replaces the transient chunks for that
        // step instead of appearing as a second copy.
        if (previous.transient === true && row.transient !== true) {
          merged[merged.length - 1] = row
          continue
        }
        if (previous.transient !== true && row.transient === true) continue
        if (row.tone !== 'assistant' || previous.body !== undefined || row.body !== undefined) {
          previous.body = [previous.body, row.body].filter(value => typeof value === 'string' && value !== '').join('\n')
        }
        const chars = (previous.chars || 0) + (row.chars || 0)
        if (row.tone === 'reason') {
          previous.chars = chars
        } else if (row.tone === 'assistant') {
          // A live delta is a raw fragment (`Hel` + `lo`), so streaming rows
          // concatenate exactly. Two settled messages in one step stay
          // separate paragraphs.
          const delta = previous.streaming === true && row.streaming === true
          previous.text = `${previous.text || ''}${previous.text !== '' && !delta ? '\n' : ''}${row.text || ''}`
        } else {
          previous.body = `${previous.body || ''}${previous.body ? '\n' : ''}${row.body || ''}`
        }
        previous.streaming = previous.streaming === true || row.streaming === true
        if (previous.at === undefined && row.at !== undefined) previous.at = row.at
      }
      const tail = merged.length > max ? merged.slice(merged.length - max) : merged
      // Stable identity belongs to the shared layer: all three view models
      // copy it, so an expansion key never depends on the painted window.
      const ids = rowIds(tail)
      return tail.map((row, index) => ({ ...row, rowId: row.rowId !== undefined ? row.rowId : ids[index] }))
    }

    /**
     * Stable identity for one cell.
     *
     * `renderLimit` only chooses how many rows are painted, so an index in the
     * painted list is not an identity: 80 -> 200 renumbers every row and an
     * expansion would land on the wrong line. A tool family is named by its
     * `callId`; everything else by `tone:turn:step` plus the occurrence of that
     * signature in the full list.
     * @returns one string per row, in the same order.
     */
    function rowIds(rows) {
      const seen = new Map()
      const out = []
      for (const row of rows || []) {
        const tone = row && typeof row.tone === 'string' ? row.tone : 'row'
        const call = row && row.callId !== undefined && row.callId !== null ? String(row.callId) : ''
        const callish = tone === 'tool' || tone === 'edit' || tone === 'output' || tone === 'error'
        const base = callish && call !== ''
          ? `call:${call}`
          : `${tone}:${row && row.turn !== undefined ? row.turn : 'x'}:${row && row.step !== undefined ? row.step : 'x'}`
        const count = (seen.get(base) || 0) + 1
        seen.set(base, count)
        out.push(count === 1 ? base : `${base}#${count - 1}`)
      }
      return out
    }

    /** The localized one-liner of a neutral notice cell. */
    function noticeLine(row, translate) {
      const tr = typeof translate === 'function' ? translate : key => key
      switch (row && row.notice) {
        case 'interrupted': return `\u00b7 ${tr('row.interrupted')}`
        case 'retrying': return `\u00b7 ${tr('row.retrying')}`
        case 'compacted': return `\u00b7 ${tr('row.compacted')}`
        case 'failHint': return `\u00b7 ${tr('row.failHint')}`
        case 'turnEnded': return `\u00b7 ${tr('row.turnEnded', { turn: String(row.endTurn ?? ''), reason: row.reason })}`
        default: return ''
      }
    }

    /** The turn status line every non-terminal surface prints. */
    function turnStatusText(row, translate) {
      const tr = typeof translate === 'function' ? translate : key => key
      return `\u00b7 ${tr('row.elapsed')} ${row.seconds}s`
    }

    /** `run` / `ok` / `fail` — the dot is view state, derived from the cell. */
    function stateDot(row) {
      if (row && row.state === 'running') return 'run'
      if (row && row.state === 'error') return 'fail'
      return 'ok'
    }

    /** Head lines + fold marker of one result cell; `more` is the hidden count. */
    function resultHead(row, shown) {
      const lines = String(row && row.body !== undefined ? row.body : '').replace(/\r/g, '').split('\n')
      const total = row && row.lines !== undefined ? row.lines : lines.length
      const visible = shown === undefined ? (row && row.tone === 'error' ? 5 : 3) : shown
      const more = Math.max(0, total - visible)
      return { head: lines.slice(0, visible), more, lines }
    }

    /**
     * Native view model: the chat surface needs raw text, a body for its
     * folds, and the result fields its tool card reads. No glyph, no prefix.
     */
    function buildNativeRows(rows, translate) {
      const tr = typeof translate === 'function' ? translate : key => key
      return (rows || []).map(row => {
        const out = { ...row }
        if (out.notice !== undefined) {
          out.text = noticeLine(out, tr)
          return out
        }
        if (out.tone === 'status') {
          out.text = turnStatusText(out, tr)
          return out
        }
        if (out.tone === 'reason') {
          out.full = out.body
          out.text = ''
          return out
        }
        if (out.tone === 'output' || out.tone === 'error') {
          // The <details> body is the whole result; the summary prints its size.
          out.text = String(out.body === undefined ? '' : out.body)
          out.full = out.body
          return out
        }
        return out
      })
    }

    /**
     * Cards view model: one card per user/assistant run, one terminal-shaped
     * meta row for everything else. The meta row owns its own glyph — the
     * cards renderer never calls the log renderer.
     */
    function buildCardRows(rows, translate) {
      const tr = typeof translate === 'function' ? translate : key => key
      const mapped = (rows || []).map(row => {
        const out = { ...row }
        if (out.notice !== undefined) {
          out.text = noticeLine(out, tr)
          return out
        }
        if (out.tone === 'status') {
          out.text = turnStatusText(out, tr)
          return out
        }
        if (out.tone === 'reason') {
          out.text = `\u22ef ${tr('row.thinking')} \u00b7 ${out.chars || 0}`
          out.full = out.body
          return out
        }
        if (out.tone === 'tool') {
          // Cards keep the raw wire name (`bash`), not the log label (`Bash`).
          const line = `\u23fa ${out.toolName || 'tool'}(${out.toolArgs === undefined ? '' : out.toolArgs})`
          out.text = line.length > 140 ? `${line.slice(0, 140)}\u2026` : line
          if (line.length > 140) out.full = line
          out.dot = stateDot(out)
          return out
        }
        if (out.tone === 'edit') {
          out.text = `\u270e ${out.file}${out.added > 0 ? `  +${out.added}` : ''}${out.removed > 0 ? ` \u2212${out.removed}` : ''}`
          out.dot = stateDot(out)
          return out
        }
        if (out.tone === 'output' || out.tone === 'error') {
          const info = resultHead(out)
          const took = out.seconds === undefined ? '' : `\n  ${tr('row.toolTook')} ${out.seconds}s`
          out.text = info.head.join('\n').slice(0, TOOL_OUTPUT_MAX)
            + (info.more > 0 ? `\n\u2026 +${info.more} lines (${tr('row.more')})` : '')
            + took
          if (info.more > 0) out.full = out.body
          return out
        }
        return out
      })
      return groupRows(mapped)
    }

    /**
     * Log view model: the terminal's own glyphs and fold text live here, not
     * in the shared cells. The log renderer reads only this shape.
     */
    function buildLogRows(rows, translate) {
      const tr = typeof translate === 'function' ? translate : key => key
      return (rows || []).map(row => {
        const out = { ...row }
        if (out.notice !== undefined) {
          out.text = noticeLine(out, tr)
          return out
        }
        if (out.tone === 'status') {
          out.text = ''
          return out
        }
        if (out.tone === 'user') {
          // The blue prompt glyph is the log model's, never the shared cell's.
          out.text = `\u276f ${out.text === undefined ? '' : out.text}`
          return out
        }
        if (out.tone === 'reason') {
          out.text = `\u273b ${tr('row.thinking')}`
          out.full = out.body
          return out
        }
        if (out.tone === 'tool') {
          const line = logToolLine(out)
          out.text = line.length > 140 ? `${line.slice(0, 140)}\u2026` : line
          out.full = line.length > 140 ? line : undefined
          out.dot = stateDot(out)
          return out
        }
        if (out.tone === 'edit') {
          out.text = `\u270e ${out.file}${out.added > 0 ? `  +${out.added}` : ''}${out.removed > 0 ? ` \u2212${out.removed}` : ''}`
          out.dot = stateDot(out)
          return out
        }
        if (out.tone === 'output' || out.tone === 'error') {
          const info = resultHead(out)
          out.raw = out.body
          out.text = info.head.join('\n').slice(0, TOOL_OUTPUT_MAX)
            + (info.more > 0 ? `\n\u2026 +${info.more} lines` : '')
          out.full = info.more > 0 ? out.body : undefined
          return out
        }
        return out
      })
    }

    /**
     * Focus view (`/focus`): keep only the latest prompt and its final answer.
     * Shared by all three render modes, and it never touches local command rows.
     * @param rows - display rows in log order.
     * @returns the two rows that survive focus, in order.
     */
    function focusRows(rows) {
      let lastPrompt = -1
      let lastAnswer = -1
      for (let index = 0; index < (rows || []).length; index += 1) {
        if (rows[index].tone === 'user') lastPrompt = index
        if (rows[index].tone === 'assistant') lastAnswer = index
      }
      const kept = []
      if (lastPrompt >= 0) kept.push(rows[lastPrompt])
      if (lastAnswer > lastPrompt) kept.push(rows[lastAnswer])
      return kept
    }


    // ---------------------------------------------------------- markdown

    const SAFE_URL = /^(https?:\/\/|mailto:)/i
    const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)>\]]+|(?:~\/|\/(?:Users|home|private|tmp|var|opt|etc|usr)\u002f)[^\s)"'\]]+)/g

    /** Placeholder sink for callers that only need the markup, not routing. */
    const NO_LINKS = Object.freeze({})

    /** Inline markdown: code, bold, [text](url), bare URLs. */
    function inlineNodes(h, text, links) {
      const open = links || NO_LINKS
      const out = []
      let last = 0
      let match
      INLINE.lastIndex = 0
      while ((match = INLINE.exec(text)) !== null) {
        if (match.index > last) out.push(text.slice(last, match.index))
        const token = match[0]
        if (token.charAt(0) === '`') {
          out.push(h('code', { key: match.index, className: 'dsh-cli-code' }, token.slice(1, -1)))
        } else if (token.slice(0, 2) === '**') {
          out.push(h('strong', { key: match.index }, token.slice(2, -2)))
        } else if (token.charAt(0) === '/' || token.slice(0, 2) === '~/') {
          out.push(h('a', {
            key: match.index,
            className: 'dsh-cli-link',
            title: token,
            onClick: event => {
              event.preventDefault()
              if (open.file) open.file(token)
            },
          }, token))
        } else if (token.charAt(0) === '[') {
          const parts = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
          const href = parts ? parts[2] : ''
          out.push(h('a', {
            key: match.index,
            className: 'dsh-cli-link',
            href: SAFE_URL.test(href) ? href : undefined,
            target: '_blank',
            rel: 'noreferrer',
            onClick: event => {
              event.preventDefault()
              if (SAFE_URL.test(href) && open.url) open.url(href)
              else if (href !== '') open.file && open.file(href)
            },
          }, parts ? parts[1] : token))
        } else {
          out.push(h('a', {
            key: match.index,
            className: 'dsh-cli-link',
            title: token,
            onClick: event => {
              event.preventDefault()
              if (open.url) open.url(token)
            },
          }, token))
        }
        last = match.index + token.length
      }
      if (last < text.length) out.push(text.slice(last))
      return out
    }

    const LINK_ONLY = /(https?:\/\/[^\s)>\]]+|(?:~\/|\/(?:Users|home|private|tmp|var|opt|etc|usr)\/)[^\s)"'\]]+)/g

    const ANSI_CLASSES = {
      30: 'ansi-black', 31: 'ansi-red', 32: 'ansi-green', 33: 'ansi-yellow',
      34: 'ansi-blue', 35: 'ansi-magenta', 36: 'ansi-cyan', 37: 'ansi-white',
      90: 'ansi-dim', 91: 'ansi-red', 92: 'ansi-green', 93: 'ansi-yellow',
      94: 'ansi-blue', 95: 'ansi-magenta', 96: 'ansi-cyan',
    }

    /** Split text on ANSI SGR codes; everything else is rendered as plain text. */
    function ansiSegments(text) {
      const source = String(text)
      if (source.indexOf('\u001b[') < 0) return [{ text: source }]
      const out = []
      let current = { text: '' }
      let index = 0
      while (index < source.length) {
        if (source[index] === '\u001b' && source[index + 1] === '[') {
          const end = source.indexOf('m', index)
          if (end > 0) {
            const code = Number(source.slice(index + 2, end))
            if (current.text !== '') out.push(current)
            current = code === 0 || code === 39 ? { text: '' } : { text: '', className: ANSI_CLASSES[code] }
            index = end + 1
            continue
          }
        }
        current.text += source[index]
        index += 1
      }
      if (current.text !== '') out.push(current)
      return out
    }

    function stripAnsi(text) {
      return String(text).replace(/\u001b\[[0-9;]*m/g, '')
    }

    function linkify(h, text, links) {
      const open = links || NO_LINKS
      const source = String(text)
      const out = []
      let last = 0
      let match
      LINK_ONLY.lastIndex = 0
      while ((match = LINK_ONLY.exec(source)) !== null) {
        if (match.index > last) out.push(source.slice(last, match.index))
        const token = match[0]
        const isUrl = token.slice(0, 4) === 'http'
        out.push(h('a', {
          key: match.index,
          className: 'dsh-cli-link',
          title: token,
          onClick: event => {
            event.preventDefault()
            if (isUrl) { if (open.url) open.url(token) } else if (open.file) open.file(token)
          },
        }, token))
        last = match.index + token.length
      }
      if (last < source.length) out.push(source.slice(last))
      return out
    }

    /**
     * Load the optional Host markdown components (D-88). They are not part of
     * the client-plugin contract, so any throw, a missing module or a renamed
     * export returns null and the hand-written renderer stays in charge.
     * `loader` is `require` in the factory and a stub in the tests.
     */
    function loadHostUi(loader) {
      try {
        const mod = typeof loader === 'function' ? loader('@deepseek-ai/dsh-client-ui-primitives') : null
        if (mod === null || mod === undefined) return null
        // `MarkdownText` is a `React.forwardRef` object, not a plain function.
        const component = mod.MarkdownText
        const usable = typeof component === 'function'
          || (typeof component === 'object' && component !== null)
        return usable ? mod : null
      } catch {
        return null
      }
    }

    /**
     * The Host renderer mounts one body and, once, nudges the transcript
     * scroller by a pixel and back. The Host starts shiki only when its
     * IntersectionObserver reports the block inside the viewport, and a panel
     * that was mounted while the scroller had no scrollable range (a split
     * pane, a zero-height view) never gets that callback until the reader
     * scrolls. The nudge is invisible and does not move the reader's position.
     */
    function createHostMarkdown(React, h, MarkdownText) {
      return function HostMarkdown(props) {
        const { text, labels, streaming } = props
        const ref = React.useRef(null)
        React.useEffect(() => {
          const node = ref.current
          const scroller = node && typeof node.closest === 'function' ? node.closest('.dsh-cli-flow') : null
          if (!scroller || scroller.scrollHeight - scroller.clientHeight < 1) return undefined
          // Two nudges: a geometry change makes the Host's viewport
          // IntersectionObserver re-evaluate, which is the only lever a plugin
          // has over an observer it does not own.
          const nudge = () => {
            const top = scroller.scrollTop
            scroller.scrollTop = top + 1
            scroller.scrollTop = top
            if (node && node.style) {
              node.style.marginBottom = '1px'
              node.style.marginBottom = ''
            }
          }
          const first = setTimeout(nudge, 120)
          const second = setTimeout(nudge, 1200)
          return () => { clearTimeout(first); clearTimeout(second) }
        }, [text])
        return h('div', { ref, className: 'dsh-cli-md-host' }, h(MarkdownText, hostMarkdownProps(text, labels, streaming)))
      }
    }

    /**
     * Props for the Host markdown renderer: one compact body, streamed while
     * the turn is live. `labels` is memoised by the caller because a fresh
     * object would rebuild the Host's component table on every frame.
     */
    function hostMarkdownProps(text, labels, streaming) {
      return { text: String(text), labels, variant: 'compact', streaming: streaming === true }
    }

    /**
     * Block markdown subset: fences, headings, rules, tables, lists, paragraphs.
     * @param h - `React.createElement`, or a compatible test double.
     * @param text - markdown source.
     * @param prefix - React key prefix (one namespace per block group).
     * @param options - `{ native, copyLabel, links, copy }`: native code frame,
     *   copy button label, route handlers and the clipboard callback. The parser
     *   itself is shared by every mode.
     */
    function markdownBlocks(h, text, prefix, options) {
      const settings = options || {}
      const lines = String(text).split('\n')
      const blocks = []
      let i = 0
      let k = 0
      const key = () => prefix + (k += 1)
      const chat = settings.native === true
      const copy = typeof settings.copy === 'function' ? settings.copy : () => false
      const links = settings.links || NO_LINKS
      const labels = settings.labels || {}
      const copyText = typeof settings.copyLabel === 'string' && settings.copyLabel !== '' ? settings.copyLabel : (typeof labels.copy === 'string' ? labels.copy : 'copy')
      while (i < lines.length) {
        const line = lines[i]
        if (/^\s*$/.test(line)) { i += 1; continue }

        if (/^\s*```/.test(line)) {
          const language = line.replace(/^\s*```/, '').trim().toLowerCase()
          const body = []
          i += 1
          while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { body.push(lines[i]); i += 1 }
          i += 1
          const source = body.join('\n')
          if (language === 'diff' && source.trim() !== '') {
            blocks.push(h('pre', { key: key(), className: 'dsh-cli-pre dsh-cli-diff' },
              source.split('\n').map((line, index) => h('div', {
                key: index,
                className: line.startsWith('+') ? 'dsh-cli-add'
                  : line.startsWith('-') ? 'dsh-cli-del'
                    : line.startsWith('@@') ? 'dsh-cli-hunk' : undefined,
              }, line))))
            continue
          }
          if (language === 'html' && source.trim() !== '') {
            blocks.push(h('div', { key: key(), className: 'dsh-cli-html' },
              h('div', { className: 'dsh-cli-html-bar' },
                h('span', null, typeof labels.html === 'string' ? labels.html : 'html'),
                h('button', {
                  type: 'button',
                  onClick: () => { if (links.html) links.html(source) },
                }, typeof labels.open === 'string' ? labels.open : 'open')),
              h('iframe', {
                className: 'dsh-cli-frame',
                sandbox: 'allow-scripts',
                srcDoc: source,
                title: typeof labels.preview === 'string' ? labels.preview : 'html preview',
              })))
            continue
          }
          const fenceKey = key()
          if (chat) {
            blocks.push(h('div', { key: fenceKey, className: 'dsh-cli-native-code' }, [
              h('div', { key: 'bar', className: 'dsh-cli-native-code-bar' }, [
                h('span', { key: 'lang', className: 'dsh-cli-native-code-lang' }, language === '' ? 'text' : language),
                h('button', {
                  key: 'copy',
                  type: 'button',
                  className: 'dsh-cli-native-code-copy',
                  onClick: () => copy(source),
                }, copyText),
              ]),
              h('pre', { key: 'pre', className: 'dsh-cli-native-code-pre' }, h('code', null, source)),
            ]))
            continue
          }
        blocks.push(h('div', { key: fenceKey, className: 'dsh-cli-pre-wrap' }, [
          h('button', {
            key: 'copy',
            type: 'button',
            className: 'dsh-cli-more dsh-cli-pre-copy',
            title: typeof labels.copy === 'string' ? labels.copy : 'copy',
            onClick: () => copy(source),
          }, '⧉'),
          h('pre', { key: 'pre', className: 'dsh-cli-pre' }, h('code', null, source)),
        ]))
          continue
        }

        const heading = /^(#{1,6})\s+(.*)$/.exec(line)
        if (heading) {
          blocks.push(h('div', {
            key: key(),
            className: `dsh-cli-h dsh-cli-h${heading[1].length}`,
          }, inlineNodes(h, heading[2], links)))
          i += 1
          continue
        }

        if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push(h('hr', { key: key() })); i += 1; continue }

        if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|?\s*$/.test(lines[i + 1])) {
          const split = row => row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(cell => cell.trim())
          const head = split(line)
          i += 2
          const body = []
          while (i < lines.length && /^\s*\|/.test(lines[i])) { body.push(split(lines[i])); i += 1 }
          const table = h('table', { className: 'dsh-cli-table' },
            h('thead', null, h('tr', null, head.map((cell, index) => h('th', { key: index }, inlineNodes(h, cell, links))))),
            h('tbody', null, body.map((row, rowIndex) => h('tr', { key: rowIndex },
              row.map((cell, cellIndex) => h('td', { key: cellIndex }, inlineNodes(h, cell, links)))))))
          blocks.push(h('div', { key: key(), className: 'dsh-cli-table-wrap' }, table))
          continue
        }

        if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
          const items = []
          const ordered = /^\s*\d+\./.test(line)
          while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ''))
            i += 1
          }
          blocks.push(h(ordered ? 'ol' : 'ul', { key: key(), className: 'dsh-cli-list' },
            items.map((item, index) => h('li', { key: index }, inlineNodes(h, item, links)))))
          continue
        }

        if (/^\s*>\s?/.test(line)) {
          const body = []
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) { body.push(lines[i].replace(/^\s*>\s?/, '')); i += 1 }
          blocks.push(h('blockquote', { key: key(), className: 'dsh-cli-quote' }, inlineNodes(h, body.join(' '), links)))
          continue
        }

        const para = []
        while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^\s*(#{1,6}\s|```|\||>\s?|([-*]|\d+\.)\s)/.test(lines[i])) {
          para.push(lines[i])
          i += 1
        }
        if (para.length === 0) { para.push(lines[i]); i += 1 }
        blocks.push(h('p', { key: key(), className: 'dsh-cli-p' }, inlineNodes(h, para.join('\n'), links)))
      }
      return blocks
    }

    /** Consecutive same-tone rows become one card; tool/output rows stay monospace. */
    function groupRows(rows) {
      const groups = []
      for (const row of rows) {
        const tone = row.tone === 'user' || row.tone === 'assistant' ? row.tone : 'meta'
        const last = groups.length > 0 ? groups[groups.length - 1] : null
        if (tone !== 'meta' && last !== null && last.tone === tone) last.rows.push(row)
        else groups.push({ tone, key: row.rowId === undefined ? String(groups.length) : row.rowId, rows: [row] })
      }
      return groups
    }


    function shortNumber(value) {
      const number = typeof value === 'number' ? value : Number(value)
      if (!Number.isFinite(number)) return ''
      // The native stats pill prints `15K` / `775M`, not `15.0k`: uppercase
      // suffix and no trailing `.0` on a whole count.
      const trim = text => text.replace(/\.0$/, '')
      if (number >= 1e6) return `${trim((number / 1e6).toFixed(1))}M`
      if (number >= 1e3) return `${trim((number / 1e3).toFixed(1))}K`
      return String(number)
    }

    /**
     * Displayed line count. A single trailing newline terminates the last
     * line; it does not open an extra empty one (`"a\n"` is one line, not
     * two), while an empty line inside the text still counts (`"a\n\n"` is
     * two). A `\r` belonging to a trailing `\r\n` is dropped with it.
     */
    function countLines(text) {
      if (typeof text !== 'string' || text === '') return 0
      let body = text
      if (body.endsWith('\n')) body = body.slice(0, -1)
      if (body.endsWith('\r')) body = body.slice(0, -1)
      return body.split('\n').length
    }

    /**
     * The scroll position of a transcript in a form that survives a remount:
     * `pinned` for "at the bottom", `ratio` for anywhere else. The raw
     * top/height/client triple is kept for the older mode-switch restore.
     */
    function scrollSnapshot(scrollTop, scrollHeight, clientHeight) {
      const height = Math.max(0, Number(scrollHeight) || 0)
      const client = Math.max(0, Number(clientHeight) || 0)
      const max = Math.max(0, height - client)
      const top = Math.max(0, Math.min(max, Number(scrollTop) || 0))
      return {
        top,
        height,
        client,
        ratio: max === 0 ? 0 : top / max,
        pinned: max - top < 32,
      }
    }

    /**
     * Initial scrollTop for a freshly mounted transcript. No save (first
     * mount) and a saved pinned position both land at the bottom; a saved
     * ratio is re-applied against the measured height and clamped when the
     * transcript got shorter. Same pinned/ratio semantics as
     * `restoredScrollTop` on the mode-switch path.
     */
    function resolveInitialScroll({ saved, pinned, ratio, scrollHeight, clientHeight }) {
      const max = Math.max(0, (Number(scrollHeight) || 0) - (Number(clientHeight) || 0))
      if (saved !== true) return max
      if (pinned === true) return max
      const value = Number(ratio)
      if (!Number.isFinite(value)) return max
      return Math.min(max, Math.round(Math.max(0, Math.min(1, value)) * max))
    }

    /* --------------------------------------------------- pane layout core
       Four rules, all pure so test/render.mjs can falsify them without a DOM:
       a drop on the tab strip moves the session into that pane, a drop in an
       edge band splits there, everything else does nothing, and no session may
       ever sit in two panes. A pane that loses its last tab is recycled, never
       left behind as an empty shell. */

    /** Hard cap on panes, one number for both orientations. */
    const PANE_MAX = 9
    /** Grid caps (L2): 3 rows x 3 columns, at most 9 cells. */
    const GRID_MAX = 3
    /**
     * Shrink/grow a grid to hold `count` panes with the fewest cells.
     * Preference order (L2): keep the layout tall rather than wide, i.e. among
     * candidate row/col pairs with the same area prefer the one with fewer
     * columns (6 panes -> 3x2, 3 panes -> 3x1, 4 panes -> 2x2).
     */
    function fitGrid(rows, cols, count) {
      const paneCount = Math.max(0, Math.floor(Number(count) || 0))
      const currentRows = Math.max(1, Math.min(GRID_MAX, Math.floor(Number(rows) || 1)))
      const currentCols = Math.max(1, Math.min(GRID_MAX, Math.floor(Number(cols) || 1)))
      if (paneCount <= 1) return { rows: 1, cols: 1 }
      if (paneCount > PANE_MAX) return { rows: GRID_MAX, cols: GRID_MAX }
      let best = null
      for (let r = 1; r <= GRID_MAX; r += 1) {
        for (let c = 1; c <= GRID_MAX; c += 1) {
          if (r * c < paneCount) continue
          const score = [r * c, c]
          if (best === null || score[0] < best.score[0] || (score[0] === best.score[0] && score[1] < best.score[1])) {
            best = { rows: r, cols: c, score }
          }
        }
      }
      // The current grid is a candidate too when it still holds every pane: a
      // split that just grew a column must not be undone by the shrink effect.
      if (currentRows * currentCols >= paneCount) {
        const currentScore = [currentRows * currentCols, currentCols]
        if (currentScore[0] < best.score[0] || (currentScore[0] === best.score[0] && currentScore[1] <= best.score[1])) {
          return { rows: currentRows, cols: currentCols }
        }
      }
      return { rows: best.rows, cols: best.cols }
    }

    /** S3: one data-driven schema for the settings page, the storage validator
        and every cap below. `apply:'new'` items only shape newly created
        layouts/tabs; `instant` items take effect on the next render. */
    function settingsSchema() {
      return [
        { key: 'layout.columns', group: 'layout', kind: 'number', labelKey: 'settings.columns', defaultValue: GRID_MAX, min: 1, max: GRID_MAX, step: 1, apply: 'new', descriptionKey: 'settings.columnsHint' },
        { key: 'layout.rows', group: 'layout', kind: 'number', labelKey: 'settings.rows', defaultValue: GRID_MAX, min: 1, max: GRID_MAX, step: 1, apply: 'new', descriptionKey: 'settings.rowsHint' },
        { key: 'layout.panes', group: 'layout', kind: 'number', labelKey: 'settings.panes', defaultValue: PANE_MAX, min: 1, max: PANE_MAX, step: 1, apply: 'new', descriptionKey: 'settings.panesHint' },
        { key: 'caps.paneTabs', group: 'caps', kind: 'number', labelKey: 'settings.paneTabs', defaultValue: PANE_TABS_MAX, min: 1, max: PANE_TABS_MAX, step: 1, apply: 'new', descriptionKey: 'settings.paneTabsHint' },
        { key: 'caps.totalTabs', group: 'caps', kind: 'number', labelKey: 'settings.totalTabs', defaultValue: TABS_MAX, min: 1, max: TABS_MAX, step: 1, apply: 'new', descriptionKey: 'settings.totalTabsHint' },
        { key: 'input.showStats', group: 'input', kind: 'bool', labelKey: 'settings.showStats', defaultValue: true, apply: 'instant', descriptionKey: 'settings.showStatsHint' },
        { key: 'input.showThumbs', group: 'input', kind: 'bool', labelKey: 'settings.showThumbs', defaultValue: true, apply: 'instant', descriptionKey: 'settings.showThumbsHint' },
        { key: 'input.enterBehavior', group: 'input', kind: 'enum', labelKey: 'settings.enterBehavior', defaultValue: 'send', apply: 'instant', descriptionKey: 'settings.enterBehaviorHint',
          options: [{ value: 'send', labelKey: 'settings.enterSend' }, { value: 'newline', labelKey: 'settings.enterNewline' }] },
        { key: 'input.composerStyle', group: 'input', kind: 'enum', labelKey: 'settings.composerStyle', defaultValue: 'v2', apply: 'instant', descriptionKey: 'settings.composerStyleHint',
          options: [{ value: 'v2', labelKey: 'settings.composerV2' }, { value: 'v1', labelKey: 'settings.composerV1' }] },
      ]
    }

    /** S5: coerce/validate a stored settings object. Unknown keys are dropped,
        missing keys get defaults, numbers clamp into [min,max] and enums fall
        back to the default when the stored value is not offered. */
    function readSettings(raw) {
      let parsed = raw
      if (typeof raw === 'string') {
        try { parsed = JSON.parse(raw) } catch { parsed = null }
      }
      const source = parsed && typeof parsed === 'object' ? parsed : {}
      const values = {}
      for (const item of settingsSchema()) {
        const value = source[item.key]
        if (item.kind === 'bool') {
          values[item.key] = value === true || value === false ? value : item.defaultValue
        } else if (item.kind === 'number') {
          const n = Number(value)
          values[item.key] = Number.isFinite(n)
            ? Math.min(item.max, Math.max(item.min, Math.round(n)))
            : item.defaultValue
        } else if (item.kind === 'enum') {
          values[item.key] = item.options.some(option => option.value === value) ? value : item.defaultValue
        } else {
          values[item.key] = item.defaultValue
        }
      }
      values['layout.panes'] = Math.min(values['layout.panes'], values['layout.columns'] * values['layout.rows'])
      return values
    }

    /** Whether the current grid can take one more cell on `side`. Optional
        `limits` (columns/rows/panes) come from the settings snapshot; the
        defaults are the historical caps. */
    function canAddCell(rows, cols, side, limits) {
      const maxRows = limits && Number.isFinite(Number(limits.rows)) ? Math.max(1, Math.floor(Number(limits.rows))) : GRID_MAX
      const maxCols = limits && Number.isFinite(Number(limits.columns)) ? Math.max(1, Math.floor(Number(limits.columns))) : GRID_MAX
      const maxPanes = limits && Number.isFinite(Number(limits.panes)) ? Math.max(1, Math.floor(Number(limits.panes))) : PANE_MAX
      const r = Math.max(1, Math.min(maxRows, Number(rows) || 1))
      const c = Math.max(1, Math.min(maxCols, Number(cols) || 1))
      const nextRows = side === 'top' || side === 'bottom' ? r + 1 : r
      const nextCols = side === 'top' || side === 'bottom' ? c : c + 1
      return nextRows <= maxRows && nextCols <= maxCols && nextRows * nextCols <= maxPanes
    }
    /** Sessions per pane (L3). */
    const PANE_TABS_MAX = 5
    /** Sessions across the whole CLI (L4/L4b): a 21st is refused, never swapped in. */
    const TABS_MAX = 20
    /** The edge band of a pane that splits instead of doing nothing (25%). */
    const PANE_EDGE_RATIO = 0.25
    /** New pane keys are unique even when two splits land in the same ms. */
    let paneKeySeq = 0
    function nextPaneKey() {
      paneKeySeq += 1
      return `k${Date.now().toString(36)}${paneKeySeq.toString(36)}`
    }

    /**
     * Append one session id to the global session list.
     *
     * Requirement L4/L4b: at the cap the new id is refused and every older id
     * stays — there is deliberately no eviction path here.
     * @returns `{ list, added, capped }`; capped means "refused at the limit".
     */
    function tabsAppend(list, id, max) {
      const ids = Array.isArray(list) ? list.filter(value => typeof value === 'string') : []
      const limit = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : TABS_MAX
      if (typeof id !== 'string' || id === '') return { list: ids, added: false, capped: false }
      if (ids.includes(id)) return { list: ids, added: false, capped: false }
      if (ids.length >= limit) return { list: ids, added: false, capped: true }
      return { list: ids.concat(id), added: true, capped: false }
    }

    /** Every session id that appears in more than one pane (dedupe audit). */
    function paneDuplicates(list) {
      const seen = new Set()
      const duplicates = []
      for (const pane of Array.isArray(list) ? list : []) {
        const tabs = pane && Array.isArray(pane.tabs) ? pane.tabs : []
        for (const id of tabs) {
          if (seen.has(id)) {
            if (!duplicates.includes(id)) duplicates.push(id)
          } else {
            seen.add(id)
          }
        }
      }
      return duplicates
    }

    /** Active tab after `tabs` lost entries: keep it when it survived. */
    function paneActiveOf(pane, tabs) {
      return tabs.includes(pane.active) ? pane.active : tabs[0]
    }

    /** Drop every pane that has no tabs. The last pane is kept: the layout
        always has something to show, even when the picker is the only thing
        left in it. */
    function recyclePanes(list) {
      const panesIn = Array.isArray(list) ? list : []
      const kept = panesIn.filter(pane => !Array.isArray(pane.tabs) || pane.tabs.length > 0)
      return kept.length > 0 ? kept : panesIn.slice(0, 1)
    }

    /** Move `id` into `targetKey`'s tab strip (merge), never copy it: the id is
        stripped from every pane first, so one session lives in one pane. */
    function paneMoveToPane(list, targetKey, id, maxTabs) {
      const panesIn = Array.isArray(list) ? list : []
      const limit = Number.isFinite(maxTabs) ? Math.max(1, Math.floor(maxTabs)) : PANE_TABS_MAX
      const targetIndex = panesIn.findIndex(pane => pane && pane.key === targetKey)
      if (targetIndex < 0 || id === null || id === undefined) return { list: panesIn, changed: false, capped: false }
      const target = panesIn[targetIndex]
      const targetTabs = Array.isArray(target.tabs) ? target.tabs : []
      // L3: refuse a sixth session in one pane. A session already there is not
      // an addition (it only changes `active`), so it stays allowed.
      if (!targetTabs.includes(id) && targetTabs.length >= limit) {
        return { list: panesIn, changed: false, capped: true }
      }
      const elsewhere = panesIn.some((pane, index) => index !== targetIndex
        && Array.isArray(pane.tabs) && pane.tabs.includes(id))
      const alreadyHere = Array.isArray(target.tabs) && target.tabs.includes(id)
      if (alreadyHere && !elsewhere) {
        if (target.active === id) return { list: panesIn, changed: false, capped: false }
        return { list: panesIn.map((pane, index) => (index === targetIndex ? { ...pane, active: id } : pane)), changed: true, capped: false }
      }
      const next = panesIn
        .map((pane, index) => {
          if (index === targetIndex) {
            const tabs = (Array.isArray(pane.tabs) ? pane.tabs : []).filter(tab => tab !== id).concat(id)
            return { ...pane, tabs, active: id }
          }
          if (!Array.isArray(pane.tabs) || !pane.tabs.includes(id)) return pane
          const tabs = pane.tabs.filter(tab => tab !== id)
          return { ...pane, tabs, active: paneActiveOf(pane, tabs) }
        })
        .filter((pane, index) => index === targetIndex || (Array.isArray(pane.tabs) ? pane.tabs.length > 0 : true))
      return { list: next, changed: true, capped: false }
    }

    /** Split `id` out of its pane onto `side` of `targetKey`. Returns
        `{ list, changed, capped }`; the cap is decided BEFORE anything is
        inserted, so the caller can show one notice instead of trimming a pane
        that already exists. */
    function paneSplit(list, targetKey, id, side, maxPanes) {
      const paneLimit = Number.isFinite(Number(maxPanes)) ? Math.max(1, Math.floor(Number(maxPanes))) : PANE_MAX
      const panesIn = Array.isArray(list) ? list : []
      const targetIndex = panesIn.findIndex(pane => pane && pane.key === targetKey)
      if (targetIndex < 0) return { list: panesIn, changed: false, capped: false }
      const edge = side === 'left' || side === 'top' || side === 'bottom' ? side : 'right'
      // A tab that lives in no pane yet (the caller knows the session) is still
      // splittable: it is inserted, never copied, because it is not elsewhere.
      const source = panesIn.find(pane => Array.isArray(pane.tabs) && pane.tabs.includes(id))
      // Moving the only tab of the target pane out of it cannot grow the
      // layout: the source is the target and emptying it only recycles it.
      if (source !== undefined && source.key === targetKey
        && (Array.isArray(source.tabs) ? source.tabs.length : 0) <= 1) {
        return { list: panesIn, changed: false, capped: false }
      }
      // Remove first (dedupe + recycle), then decide the cap on that result.
      const rest = recyclePanes(panesIn.map(pane => {
        if (!Array.isArray(pane.tabs) || !pane.tabs.includes(id)) return pane
        const tabs = pane.tabs.filter(tab => tab !== id)
        return { ...pane, tabs, active: paneActiveOf(pane, tabs) }
      }))
      if (rest.length === 1 && rest[0].tabs.length === 0) return { list: panesIn, changed: false, capped: false }
      if (rest.length + 1 > paneLimit) return { list: panesIn, changed: false, capped: true }
      const anchor = rest.findIndex(pane => pane.key === targetKey)
      const at = anchor < 0 ? rest.length : anchor + (edge === 'left' || edge === 'top' ? 0 : 1)
      const fresh = { key: nextPaneKey(), tabs: [id], active: id, mode: source === undefined ? undefined : source.mode }
      return { list: rest.slice(0, at).concat(fresh, rest.slice(at)), changed: true, capped: false }
    }

    /** The one cleaning step between the draft and the wire for a prompt.
        The user's line breaks ARE the message: `\n` survives, CRLF becomes LF,
        three or more blank lines collapse to two (a pasted wall of blanks),
        leading/trailing whitespace and image sentinels are removed, and no
        horizontal space is turned into a line break. */
    function submitText(raw) {
      const source = typeof raw === 'string'
        ? raw
        : String(raw === undefined || raw === null ? '' : raw)
      return stripImageSlots(source)
        .replace(/\[img#[^\]]+\]/g, ' ')
        .replace(/\r\n?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .split('\n')
        .map(line => line.replace(/[ \t]+$/, ''))
        .join('\n')
        .trim()
    }

    /**
     * The one `!command` parser.
     *
     * Only a single leading `!` starts a local shell command. `!!x` is a normal
     * prompt (a human typing two bangs means the exclamation mark), and a lone
     * `!` is not a command either. Exactly two characters are removed: leading
     * blanks before the `!` and the `!` itself; the command text keeps its
     * own interior spacing, then only the ends are trimmed.
     * @returns `{ cmd }` or null when the text is an ordinary prompt.
     */
    function parseBang(raw) {
      const text = typeof raw === 'string' ? raw : String(raw === undefined || raw === null ? '' : raw)
      const trimmed = text.replace(/^[ \t\r\n\u00a0]+/, '')
      if (trimmed.charAt(0) !== '!' || trimmed.charAt(1) === '!') return null
      const cmd = trimmed.slice(1).trim()
      return cmd === '' ? null : { cmd }
    }

    /** Output above this many lines folds behind `… +N lines` by default. */
    const SHELL_FOLD_LINES = 200
    /** Lines a collapsed shell row prints before the fold. */
    const SHELL_HEAD_LINES = 20

    /**
     * One local shell row as data for the three view models.
     *
     * The cell owns no glyph, no colour and no class: it merges the two
     * streams in arrival order (stdout first, then stderr — the Host gives no
     * interleaving metadata), strips ANSI, drops the terminator newline, and
     * reports the fold, the status line and whether the row is an error.
     * @param shell - `{ cmd, stdout, stderr, status, code, signal, ms, truncated, message, interrupted }`.
     */
    function shellCell(shell, translate) {
      const tr = typeof translate === 'function' ? translate : key => key
      const state = shell && typeof shell === 'object' ? shell : {}
      const cmd = String(state.cmd === undefined ? '' : state.cmd)
      const stdout = stripAnsi(String(state.stdout === undefined ? '' : state.stdout)).replace(/\r/g, '')
      const stderr = stripAnsi(String(state.stderr === undefined ? '' : state.stderr)).replace(/\r/g, '')
      const lines = []
      const push = (body, stream) => {
        if (body === '') return
        for (const line of body.split('\n')) lines.push({ text: line, stream })
      }
      push(stdout, 'stdout')
      push(stderr, 'stderr')
      // A trailing newline terminates the last line; it does not open a blank
      // one. (`printf 'a\nb\nc'` is three lines, `echo a` is one.)
      while (lines.length > 0 && lines[lines.length - 1].text === '') lines.pop()
      const status = String(state.status === undefined ? 'running' : state.status)
      const killed = status === 'killed' || state.interrupted === true
      const failed = status === 'error' || status === 'failed'
      const running = status === 'running'
      const code = Number.isFinite(Number(state.code)) ? Number(state.code) : 0
      // A finished command that exited non-zero is an error row too; a start
      // failure (`failed`) has no code and owns its message instead.
      const exitError = !running && !failed && !killed && code !== 0
      const ms = Number.isFinite(Number(state.ms)) ? Math.max(0, Math.round(Number(state.ms))) : 0
      let footer = ''
      if (running) footer = tr('shell.running')
      else if (killed) footer = tr('shell.interrupted')
      else if (failed) footer = String(state.message === undefined || state.message === '' ? tr('shell.failed') : state.message)
      else footer = tr('shell.exit', { code, ms })
      if (state.truncated === true) footer = `${footer} ${tr('shell.truncated')}`
      const total = lines.length
      const folded = total > SHELL_FOLD_LINES
      const visible = folded ? Math.min(SHELL_HEAD_LINES, total) : total
      const more = folded ? total - visible : 0
      return {
        cmd,
        header: `! ${cmd}`,
        lines,
        total,
        visible,
        more,
        moreLabel: more > 0 ? tr('shell.more', { count: more }) : '',
        status,
        running,
        killed,
        failed,
        exitError,
        code,
        ms,
        truncated: state.truncated === true,
        footer,
      }
    }

    /** Which drop a pointer inside a pane means: `{ mode:'merge' }` on the tab
        strip, `{ mode:'split', side }` inside the 25% edge band, else null
        (invalid: the drop does nothing at all). */
    function paneDropAction(paneRect, headRect, point) {
      const rectOf = value => {
        if (!value) return null
        const left = Number(value.left)
        const top = Number(value.top)
        const width = Number(value.width)
        const height = Number(value.height)
        if (!Number.isFinite(left) || !Number.isFinite(top)) return null
        const w = Number.isFinite(width) ? width : Number(value.right) - left
        const h = Number.isFinite(height) ? height : Number(value.bottom) - top
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null
        return { left, top, width: w, height: h, right: left + w, bottom: top + h }
      }
      const rect = rectOf(paneRect)
      if (rect === null) return null
      const x = Number(point && point.clientX)
      const y = Number(point && point.clientY)
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null
      const head = rectOf(headRect)
      if (head !== null && y >= head.top - 1 && y <= Math.min(head.bottom + 2, rect.bottom)) {
        return { mode: 'merge' }
      }
      const ratio = {
        left: (x - rect.left) / rect.width,
        top: (y - rect.top) / rect.height,
        right: (rect.right - x) / rect.width,
        bottom: (rect.bottom - y) / rect.height,
      }
      let best = null
      for (const side of ['left', 'top', 'right', 'bottom']) {
        if (ratio[side] > PANE_EDGE_RATIO) continue
        if (best === null || ratio[side] < ratio[best]) best = side
      }
      return best === null ? null : { mode: 'split', side: best }
    }

    // ------------------------------------------------------- sidebar sections
    // The optional three-layer sidebar list is a pure projection: Host list +
    // Workspace snapshot + the current project directory in, three disjoint
    // id arrays out. No React, no storage, no service reads, so `test/core.mjs`
    // runs the same ordering the sidebar paints.

    /** A sidebar row's title: the durable custom title, else the Host display title. */
    function sidebarRowTitle(summary) {
      if (!summary || typeof summary !== 'object') return ''
      const custom = typeof summary.title === 'string' ? summary.title.trim() : ''
      if (custom !== '') return custom
      const display = typeof summary.displayTitle === 'string' ? summary.displayTitle.trim() : ''
      return display
    }

    /** The sidebar switch: only the literal `cli` turns it on; anything else is host. */
    function sidebarModeOf(value) {
      return value === 'cli' ? 'cli' : 'host'
    }

    /** Normalize one filesystem path for project matching (POSIX comparisons). */
    function sidebarPathOf(value) {
      if (typeof value !== 'string' || value === '') return ''
      const slash = value.replace(/\\/g, '/')
      return slash.length > 1 ? slash.replace(/\/+$/, '') : slash
    }

    /**
     * Compact relative time buckets for one sidebar row: `now`, `minutes`,
     * `clock` (same calendar day), `days` (< 7), or `date` (older).
     */
    function sidebarTimeLabel(updatedAt, now) {
      const at = Number(updatedAt)
      const current = Number.isFinite(Number(now)) ? Number(now) : Date.now()
      if (!Number.isFinite(at) || at <= 0) return { kind: 'now' }
      const elapsed = current - at
      if (elapsed < 60000) return { kind: 'now' }
      const minutes = Math.floor(elapsed / 60000)
      if (minutes < 60) return { kind: 'minutes', n: minutes }
      const date = new Date(at)
      const today = new Date(current)
      const pad = value => String(value).padStart(2, '0')
      const sameDay = date.getFullYear() === today.getFullYear()
        && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()
      if (sameDay) return { kind: 'clock', clock: `${pad(date.getHours())}:${pad(date.getMinutes())}` }
      const startOfDay = value => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
      const days = Math.max(1, Math.round((startOfDay(today) - startOfDay(date)) / 86400000))
      if (days < 7) return { kind: 'days', n: days }
      return {
        kind: 'date',
        date: date.getFullYear() === today.getFullYear()
          ? `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
          : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
      }
    }

    /**
     * Build the three sidebar layers from the Host projections.
     *
     * - pinned: `pinnedSessionIds`, unarchived, newest first; removed from groups;
     * - groups: one per Workspace with visible members; the current project
     *   first, the rest by newest member `updatedAt`; members follow the Host's
     *   saved Workspace order (`insertSessionBefore` writes it), and ids with
     *   no Session row are dropped;
     * - archived: `archivedSessionIds`, newest first; blank rows never show.
     *
     * @param input - `{ sessions, workspaces, cwd }`; each snapshot may be absent.
     * @returns `{ pinned, groups, archived, counts }`, every member an id string.
     */
    function sidebarSections(input) {
      const source = input && typeof input === 'object' ? input : {}
      const sessions = source.sessions && typeof source.sessions === 'object' ? source.sessions : {}
      const byId = sessions.byId && typeof sessions.byId === 'object' ? sessions.byId : {}
      const hostIds = Array.isArray(sessions.ids) ? sessions.ids.filter(id => typeof id === 'string') : Object.keys(byId)
      const workspaceState = source.workspaces && typeof source.workspaces === 'object' ? source.workspaces : {}
      const items = Array.isArray(workspaceState.items) ? workspaceState.items : []
      const archivedSet = new Set(Array.isArray(workspaceState.archivedSessionIds)
        ? workspaceState.archivedSessionIds.filter(id => typeof id === 'string') : [])
      const pinnedSet = new Set(Array.isArray(workspaceState.pinnedSessionIds)
        ? workspaceState.pinnedSessionIds.filter(id => typeof id === 'string') : [])
      const cwd = sidebarPathOf(source.cwd)
      const hostIndex = new Map(hostIds.map((id, index) => [id, index]))
      const updatedAtOf = id => {
        const row = byId[id]
        return row && Number.isFinite(Number(row.updatedAt)) ? Number(row.updatedAt) : 0
      }
      const visible = id => {
        const row = byId[id]
        return typeof id === 'string' && row !== undefined && row !== null
          && row.blank !== true && !archivedSet.has(id)
          // E6: the host hides child-agent sessions; keep the sidebar in step
          // even though subagents are not expected to attach to a workspace.
          && row.origin !== 'subagent'
      }
      const hostOrder = (left, right) => {
        const a = hostIndex.has(left) ? hostIndex.get(left) : Number.MAX_SAFE_INTEGER
        const b = hostIndex.has(right) ? hostIndex.get(right) : Number.MAX_SAFE_INTEGER
        return a - b
      }
      const newest = (left, right) => updatedAtOf(right) - updatedAtOf(left) || hostOrder(left, right)

      const pinned = [...pinnedSet].filter(visible).sort(newest)
      const archived = [...archivedSet].filter(id => {
        const row = byId[id]
        return row !== undefined && row !== null && row.blank !== true
      }).sort(newest)

      const groups = []
      let currentId = null
      let currentDepth = -1
      for (const [index, item] of items.entries()) {
        if (!item || typeof item !== 'object') continue
        const workspaceId = String(item.workspaceId || item.id || '')
        if (workspaceId === '') continue
        const path = sidebarPathOf(item.path)
        const members = Array.isArray(item.sessionIds) ? item.sessionIds.filter(id => typeof id === 'string') : []
        const rows = []
        const seen = new Set()
        for (const id of members) {
          if (seen.has(id) || !visible(id) || pinnedSet.has(id)) continue
          seen.add(id)
          rows.push(id)
        }
        if (rows.length === 0) continue
        const title = typeof item.title === 'string' && item.title.trim() !== ''
          ? item.title.trim()
          : (path === '' ? '' : path.split('/').filter(Boolean).slice(-1)[0] || '')
        const depth = path !== '' && (cwd === path || cwd.startsWith(`${path}/`)) ? path.length : -1
        if (depth > currentDepth) { currentDepth = depth; currentId = workspaceId }
        groups.push({
          workspaceId,
          path,
          title: title === '' ? workspaceId : title,
          current: false,
          latest: rows.reduce((latest, id) => Math.max(latest, updatedAtOf(id)), 0),
          sessionIds: rows,
          index,
        })
      }
      for (const group of groups) group.current = group.workspaceId === currentId
      groups.sort((left, right) => {
        if (left.current !== right.current) return left.current ? -1 : 1
        if (left.latest !== right.latest) return right.latest - left.latest
        return left.index - right.index
      })
      const cleanGroups = groups.map(group => ({
        workspaceId: group.workspaceId,
        path: group.path,
        title: group.title,
        current: group.current,
        sessionIds: group.sessionIds,
      }))
      return {
        pinned,
        groups: cleanGroups,
        archived,
        counts: {
          pinned: pinned.length,
          groups: cleanGroups.length,
          sessions: cleanGroups.reduce((total, group) => total + group.sessionIds.length, 0),
          archived: archived.length,
        },
      }
    }

  const api = {
    asText,
    describeEnd,
    failureOf,
    jobIdOfNotification,
    clip,
    previewArguments,
    editSummaryOf,
    toolLabelOf,
    toolVariantOf,
    toolTitleKeyOf,
    toolArgsOf,
    toolSummaryOf,
    toolFieldsOf,
    toolBlocksOf,
    toolResultSummaryOf,
    logArgsOf,
    logToolLine,
    logResultOf,
    tokenShort,
    rowsOfEntry,
    isUserAuthored,
    trimPromptHistory,
    readPromptHistory,
    writePromptHistory,
    userSearchHits,
    buildRows,
    rowIds,
    noticeLine,
    buildNativeRows,
    buildCardRows,
    buildLogRows,
    focusRows,
    ansiSegments,
    stripAnsi,
    groupRows,
    shortNumber,
    inlineNodes,
    linkify,
    markdownBlocks,
    loadHostUi,
    createHostMarkdown,
    hostMarkdownProps,
    countLines,
    scrollSnapshot,
    resolveInitialScroll,
    imageSlotCount,
    stripImageSlots,
    stampImageSlots,
    removeImageSlot,
    imageSlotBefore,
    imageSlotAfter,
    imageSlotsRemoved,
    rightbarAddress,
    legacyImageText,
    imagePreviewSrc,
    imageNameOf,
    imageDataOf,
    imagePartOf,
    imageRecordOf,
    imageRecordsForStorage,
    draftRecordOf,
    parseDraftRecord,
    normalizePromptEntry,
    historyStamp,
    embedFallbackReason,
    createEmbedReferenceRegistry,
    PANE_MAX,
    GRID_MAX,
    canAddCell,
    fitGrid,
    PANE_TABS_MAX,
    TABS_MAX,
    settingsSchema,
    readSettings,
    tabsAppend,
    PANE_EDGE_RATIO,
    paneDuplicates,
    recyclePanes,
    paneMoveToPane,
    paneSplit,
    paneDropAction,
    submitText,
    parseBang,
    shellCell,
    sidebarRowTitle,
    sidebarModeOf,
    sidebarTimeLabel,
    sidebarSections,
  }
  return api
})()

// S3/S5: settings snapshot shared by the static key table, the commands and the view.
const SETTINGS_KEY = 'dsh-cli.settings'
const SETTINGS_LISTENERS = new Set()
const SETTINGS_UI = { listeners: new Set(), open() { for (const listener of this.listeners) { try { listener() } catch { /* one panel must not break the rest */ } } } }
let SETTINGS_VALUES = CORE.readSettings((() => {
  try { return localStorage.getItem(SETTINGS_KEY) } catch { return null }
})())
function settingsValues() {
  return SETTINGS_VALUES
}
function settingsWrite(next) {
  SETTINGS_VALUES = CORE.readSettings(JSON.stringify(next))
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(SETTINGS_VALUES)) } catch { /* storage is optional */ }
  for (const listener of SETTINGS_LISTENERS) { try { listener(SETTINGS_VALUES) } catch { /* isolate */ } }
}
function settingsPatch(key, value) {
  settingsWrite({ ...SETTINGS_VALUES, [key]: value })
}
/** Hand the focus back to the composer after any overlay closes. The overlay
 *  unmount may land one frame after the close call, so retry for a few frames
 *  instead of trusting the first attempt. */
function restoreComposerFocus(scope, selector) {
  const query = selector || '.dsh-cli-input textarea'
  let frames = 0
  const restore = () => {
    frames += 1
    try {
      const node = typeof document === 'undefined' ? null : document.querySelector(query)
      if (node && typeof node.focus === 'function') { node.focus(); return }
    } catch { /* focus is best-effort */ }
    if (frames >= 10) {
      console.warn(`[dsh-cli-panel] ${scope}: focus restore failed`)
      return
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore)
    else setTimeout(restore, 20)
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore)
  else setTimeout(restore, 20)
}

function settingsReset() {
  settingsWrite({})
}

// ------------------------------------------------------- pure scroll / text
// These three are shared by the pure core above and the Host half below, so
// they live at file scope: `rowsOfEntry` calls the stripper (function
// declarations are hoisted), the transcript calls the follow, and the panel
// prunes its scroll store. REGISTRY exports them, which is also how
// `search.js` reaches the one reminder stripper instead of carrying a copy.
// CORE itself keeps its published surface unchanged.

/**
 * Remove `<system-reminder>…</system-reminder>` spans in one linear pass.
 *
 * The regex this replaces (`/<system-reminder>[\s\S]*?<\/system-reminder>/g`)
 * retried every closer for every opener, so a prompt carrying thousands of
 * unclosed reminder tags went quadratic: 68 KB took 35.9 ms and 136 KB took
 * 143.9 ms. `indexOf` + `slice` never re-read a character, so the same 360 KB
 * costs well under a millisecond.
 *
 * Semantics match the regex exactly: a pair is replaced by a single space, an
 * unclosed opener and everything after it is left untouched, and nesting
 * resolves against the first closer.
 * @param text - anything; non-strings come back as `''`.
 * @returns the input without complete reminder spans.
 */
function stripSystemReminders(text) {
  const openTag = '<system-reminder>'
  const closeTag = '</system-reminder>'
  if (typeof text !== 'string' || text === '') return ''
  let open = text.indexOf(openTag)
  if (open < 0) return text
  const out = []
  let cursor = 0
  while (open >= 0) {
    const close = text.indexOf(closeTag, open + openTag.length)
    // An unclosed opener is malformed input, not a pair: keep it verbatim
    // instead of swallowing the rest of somebody's message.
    if (close < 0) break
    out.push(text.slice(cursor, open), ' ')
    cursor = close + closeTag.length
    open = text.indexOf(openTag, cursor)
  }
  if (out.length === 0) return text
  out.push(text.slice(cursor))
  return out.join('')
}

/**
 * Every scrollTop write the panel itself makes goes through here, so the
 * scroll listener can tell a programmatic move from the reader scrolling. The
 * counter is released on the next frame: the scroll event for the assignment
 * is delivered before the rAF callback runs.
 */
var SCROLL_WRITER = { programmatic: 0 }

function writeScrollTop(node, top, behavior) {
  if (!node) return false
  const value = Number.isFinite(Number(top)) ? Number(top) : node.scrollTop
  SCROLL_WRITER.programmatic += 1
  try {
    if (behavior !== undefined && typeof node.scrollTo === 'function') node.scrollTo({ top: value, behavior })
    else node.scrollTop = value
  } catch {
    node.scrollTop = value
  }
  const release = () => { SCROLL_WRITER.programmatic = Math.max(0, SCROLL_WRITER.programmatic - 1) }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(release)
  else setTimeout(release, 0)
  return true
}

/**
 * Keep a pinned transcript glued to the bottom. Returns true when it moved.
 *
 * `pinned !== true` means the reader owns the position: nothing here may touch
 * it. A container that does not scroll yet (the CLI view before its height is
 * measured) is left alone instead of being pinned to a max of 0.
 */
function followBottom(node, pinned, write) {
  if (!node || pinned !== true) return false
  const max = Math.max(0, (Number(node.scrollHeight) || 0) - (Number(node.clientHeight) || 0))
  if (max <= 0) return false
  const top = Number(node.scrollTop) || 0
  if (Math.abs(top - max) < 1) return false
  if (typeof write === 'function') write(node, max)
  else node.scrollTop = max
  return true
}

var SCROLL_KEY_PREFIX = 'dsh-cli.scroll.'

/** The session id inside one `dsh-cli.scroll.<session>#<pane>` key. */
function scrollKeySession(key) {
  const body = String(key || '')
  if (!body.startsWith(SCROLL_KEY_PREFIX)) return ''
  const rest = body.slice(SCROLL_KEY_PREFIX.length)
  const hash = rest.lastIndexOf('#')
  return hash < 0 ? rest : rest.slice(0, hash)
}

/**
 * Trim the per-(session × pane) scroll store.
 *
 * Every unmounted transcript left a `dsh-cli.scroll.<session>#<pane>` key
 * behind and nothing ever deleted one, so a long-lived profile slowly filled
 * the 5 MB localStorage quota and every later write failed silently.
 *
 * Entries are `{ key, at }` (`at` = last use, ms). The newest `keep` survive;
 * a supplied `live` collection drops orphans (sessions that no longer exist)
 * first. A key without a usable stamp counts as used `now`, so keys written
 * before 1.0.4 started stamping are not the first to be evicted. Sorting is
 * stable: equal timestamps keep their insertion order, so two runs over the
 * same store always keep the same keys.
 * @returns the kept entries, in their original order.
 */
function pruneScrollStore(entries, options) {
  const list = Array.isArray(entries) ? entries : []
  const settings = options || {}
  const keep = Number.isFinite(Number(settings.keep)) && Number(settings.keep) >= 0
    ? Math.floor(Number(settings.keep))
    : 50
  const now = Number.isFinite(Number(settings.now)) ? Number(settings.now) : 0
  const live = settings.live === undefined || settings.live === null
    ? null
    : new Set(Array.from(settings.live, value => String(value)))
  const rows = []
  for (let index = 0; index < list.length; index += 1) {
    const entry = list[index]
    if (!entry || typeof entry.key !== 'string' || entry.key === '') continue
    const at = Number(entry.at)
    rows.push({
      entry,
      index,
      at: Number.isFinite(at) ? at : now,
      orphan: live !== null && !live.has(scrollKeySession(entry.key)),
    })
  }
  const survivors = rows.filter(row => !row.orphan)
  // Oldest first: the first rows are the ones a full store has to lose.
  const byAge = survivors.slice().sort((left, right) => (left.at - right.at) || (left.index - right.index))
  const drop = new Set(byAge.slice(0, Math.max(0, survivors.length - keep)))
  return survivors.filter(row => !drop.has(row)).map(row => row.entry)
}

// ------------------------------------------------------------- registries
// The four tables are plain data plus functions that take an explicit context.
// They live at file scope so the factory, the shortcut service and Node tests
// all read the same entries.

// ------------------------------------------------------------------ modes
// Validation, cycling and rendering all read this one table. A mode is a label
// key plus a projection from the shared row model to a view.
var DEFAULT_MODE = 'native'
var MODE_ORDER = ['native', 'cards', 'log']
var MODES = {
  native: { id: 'native', labelKey: 'mode.native', project: view => view.native(view) },
  cards: { id: 'cards', labelKey: 'mode.cards', project: view => view.cards(view) },
  log: { id: 'log', labelKey: 'mode.log', project: view => view.log(view) },
}

/** The only mode validation in the plugin. */
function normalizeMode(id, fallback = DEFAULT_MODE) {
  if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(MODES, id)) return id
  if (typeof fallback === 'string' && Object.prototype.hasOwnProperty.call(MODES, fallback)) return fallback
  return DEFAULT_MODE
}

function nextMode(id) {
  const current = normalizeMode(id)
  return MODE_ORDER[(MODE_ORDER.indexOf(current) + 1) % MODE_ORDER.length]
}

/**
 * Why the host Conversation view cannot stand in for the native transcript.
 *
 * Native mode renders the host's own Conversation body. That seat only exists
 * when the main slot entry declares a Session-scoped child (which is what adds
 * `SessionProvider` to its kit) and a Session reference could be retained.
 * Anything else must fall back to `renderNative`, which is still the shipped
 * renderer for this release.
 *
 * @param kit - kit props handed to the main slot entry.
 * @param sessionId - the Session the pane shows, or null.
 * @param reference - the retained Session reference, or null.
 * @returns '' when the host view can render, otherwise a stable reason code.
 */
function embedFallbackReason(kit, sessionId, reference) {
  if (sessionId === null || sessionId === undefined) return 'no-session'
  if (!kit || typeof kit !== 'object') return 'no-kit'
  if (typeof kit.renderFactorySlot !== 'function') return 'no-render-factory'
  if (typeof kit.SessionProvider !== 'function') return 'no-session-provider'
  if (reference === null || reference === undefined) return 'no-reference'
  return ''
}

/**
 * One retained Session reference per Session id, owned by the panes showing it.
 *
 * The lifetime belongs to panes, never to the embedded Conversation component:
 * moving a Session from pane A to pane B acquires the (already live) reference
 * before A's cleanup runs, so the move never releases; only the last owner
 * releases, and only when that pane unmounts or switches Session.
 *
 * @param retain - acquires one reference for a Session id (may throw).
 * @returns acquire/release/logging seats used by the panel.
 */
function createEmbedReferenceRegistry(retain) {
  const entries = new Map()
  const counters = { retains: 0, releases: 0 }
  const drop = reference => { try { reference.release() } catch { /* already released */ } }
  return {
    acquire(id, owner) {
      if (id === null || id === undefined || owner === null || owner === undefined) return null
      let entry = entries.get(id)
      if (entry === undefined) {
        let reference = null
        try { reference = typeof retain === 'function' ? retain(id) : null } catch { reference = null }
        if (reference === null || reference === undefined) return null
        // The embedded host view waits on `ready` itself; an acquisition that
        // fails after the caller stops looking must not become an unhandled
        // rejection in the pane that retained it.
        try {
          if (reference.ready && typeof reference.ready.then === 'function') reference.ready.catch(() => {})
        } catch { /* no readiness seat */ }
        counters.retains += 1
        entry = { reference, owners: new Set() }
        entries.set(id, entry)
      }
      entry.owners.add(owner)
      return entry.reference
    },
    release(id, owner) {
      const entry = entries.get(id)
      if (entry === undefined || !entry.owners.has(owner)) return false
      entry.owners.delete(owner)
      if (entry.owners.size > 0) return false
      entries.delete(id)
      counters.releases += 1
      drop(entry.reference)
      return true
    },
    releaseOwner(owner) {
      let released = 0
      for (const [id, entry] of Array.from(entries)) {
        if (!entry.owners.has(owner)) continue
        entry.owners.delete(owner)
        if (entry.owners.size > 0) continue
        entries.delete(id)
        counters.releases += 1
        drop(entry.reference)
        released += 1
      }
      return released
    },
    reference(id) {
      const entry = entries.get(id)
      return entry === undefined ? null : entry.reference
    },
    owners(id) {
      const entry = entries.get(id)
      return entry === undefined ? 0 : entry.owners.size
    },
    stats() {
      return { retains: counters.retains, releases: counters.releases, size: entries.size }
    },
  }
}

var HELP_GROUPS = [
  { id: 'session', titleKey: 'help.group.session' },
  { id: 'display', titleKey: 'help.group.display' },
  { id: 'input', titleKey: 'help.group.input' },
  { id: 'diag', titleKey: 'help.group.diag' },
]

/** Render the grouped /help listing from the command table itself. */
function formatHelp(commands, groups, t, skills) {
  const lines = []
  const listed = new Set()
  for (const group of groups) {
    lines.push(`[${t(group.titleKey)}]`)
    const rows = commands
      .filter(command => command.group === group.id)
      .sort((left, right) => (left.order || 0) - (right.order || 0))
    for (const command of rows) {
      listed.add(command.name)
      lines.push(`  /${command.name}  ${t(command.hintKey)}`)
    }
  }
  const extra = commands.filter(command => !listed.has(command.name))
  if (extra.length > 0) {
    lines.push(`[${t('help.group.other')}]`)
    for (const command of extra) lines.push(`  /${command.name}  ${t(command.hintKey)}`)
  }
  lines.push('', t('help.keys'), `  ${t('help.keysList')}`, `  ${t('help.bang')}`)
  if (skills.length > 0) lines.push('', `${t('overlay.skills')}: ${skills.slice(0, 8).map(skill => skill.name).join(', ')}${skills.length > 8 ? ' …' : ''}`)
  lines.push('', t('help.tail'))
  return lines
}

    async function runHelp(cmd, arg) {
      const { t, skills, setLocal } = cmd
      setLocal(previous => previous.concat({
        tone: 'dim',
        text: formatHelp(cmd.commands, cmd.helpGroups, t, skills).join('\n'),
      }))
    }

    async function runStatus(cmd, arg) {
      const { setOverlay } = cmd
      const rest = arg.rest
      setOverlay('status')
    }

    /**
     * `/shell` — the switch for the local `!command` mode.
     *
     * The Host is the only authority: `state` is read back on every call (a
     * switch flipped in another pane or an older build is never trusted), and
     * the enabled line is a warning, not a status: a bang command runs on the
     * user's machine and its output never enters the conversation.
     */
    async function runShell(cmd, arg) {
      const { t, setLocal, shell } = cmd
      const action = String(arg && arg.rest !== undefined ? arg.rest : '').trim().split(/\s+/)[0].toLowerCase()
      if (!shell || typeof shell.status !== 'function') return
      if (action === '' || action === 'status') {
        const state = await shell.status()
        const enabled = state && state.enabled === true
        setLocal(previous => previous.concat({
          tone: 'dim',
          text: enabled ? t('shell.statusOn') : t('shell.statusOff'),
        }))
        return
      }
      if (action === 'on' || action === 'off') {
        const result = await shell.enable(action === 'on')
        const enabled = result && result.enabled === true
        if (action === 'on' && enabled) {
          setLocal(previous => previous.concat({ tone: 'warn', text: t('shell.enableWarn') }))
          return
        }
        setLocal(previous => previous.concat({
          tone: result && result.message ? 'error' : 'dim',
          text: result && result.message
            ? t('shell.switchFailed', { message: result.message })
            : (enabled ? t('shell.statusOn') : t('shell.statusOff')),
        }))
        return
      }
      setLocal(previous => previous.concat({ tone: 'dim', text: t('shell.usage') }))
    }

    /**
     * `/sidebar` — the switch for the optional three-layer sidebar list.
     * `cli` installs this plugin's list, `host` restores the host browser;
     * the controller persists the choice and owns the runtime fallback.
     */
    async function runSettings(cmd) {
      const { t, setLocal } = cmd
      try {
        SETTINGS_UI.open()
        setLocal(previous => previous.concat({ tone: 'dim', text: t('settings.opened') }))
      } catch (error) {
        setLocal(previous => previous.concat({ tone: 'error', text: t('settings.unavailable') }))
      }
    }

    async function runHome(cmd, arg) {
      const { t, setLocal } = cmd
      const action = String(arg && arg.rest !== undefined ? arg.rest : '').trim().split(/\s+/)[0].toLowerCase()
      if (action === '' || action === 'status') {
        setLocal(previous => previous.concat({ tone: 'dim', text: t('cmd.homeStatus', { mode: HOME }) }))
        return
      }
      if (action !== 'conversation' && action !== 'panel') {
        setLocal(previous => previous.concat({ tone: 'dim', text: t('cmd.homeUsage') }))
        return
      }
      try { localStorage.setItem('dsh-cli.home', action) } catch { /* storage is optional */ }
      setLocal(previous => previous.concat({ tone: 'dim', text: t('cmd.homeSet', { mode: action }) }))
    }

    async function runSidebar(cmd, arg) {
      const { t, setLocal, sidebar } = cmd
      const action = String(arg && arg.rest !== undefined ? arg.rest : '').trim().split(/\s+/)[0].toLowerCase()
      if (!sidebar || typeof sidebar.getMode !== 'function') {
        setLocal(previous => previous.concat({ tone: 'error', text: t('cmd.sidebarUnavailable') }))
        return
      }
      if (action === '' || action === 'status') {
        setLocal(previous => previous.concat({ tone: 'dim', text: t('cmd.sidebarStatus', { mode: sidebar.getMode() }) }))
        return
      }
      if (action !== 'cli' && action !== 'host') {
        setLocal(previous => previous.concat({ tone: 'dim', text: t('cmd.sidebarUsage') }))
        return
      }
      const result = sidebar.setMode(action)
      if (result && result.ok === false) {
        setLocal(previous => previous.concat({ tone: 'error', text: t('cmd.sidebarUnavailable') }))
        return
      }
      setLocal(previous => previous.concat({
        tone: 'dim',
        text: action === 'cli' ? t('cmd.sidebarCli') : t('cmd.sidebarHost'),
      }))
    }

    async function runCost(cmd, arg) {
      const { projectionOf, faceRef, sessionId, t, setLocal } = cmd
      const rest = arg.rest
      const meter = projectionOf(faceRef.current, 'tokenMeter') || projectionOf(faceRef.current, 'usage')
      const lines = [`session ${sessionId}`]
      if (meter && typeof meter === 'object') {
        for (const key of ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'totalTokens', 'contextUsedRatio']) {
          if (meter[key] !== undefined) lines.push(`${key}: ${typeof meter[key] === 'number' ? Math.round(meter[key] * 100) / 100 : meter[key]}`)
        }
      } else {
        lines.push(t('cmd.noUsage'))
      }
      setLocal(previous => previous.concat({ tone: 'dim', text: lines.join('\n') }))
    }

    async function runUsage(cmd, arg) {
      const { usageNow, pressureNow, sessionId, shortNumber, t, setLocal } = cmd
      const rest = arg.rest
      const usage = usageNow()
      const pressure = pressureNow()
      const lines = [`session ${sessionId}`]
      if (usage) {
        for (const key of ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens']) {
          if (usage[key] !== undefined && usage[key] !== null) lines.push(`${key}: ${shortNumber(usage[key])}`)
        }
      }
      if (pressure) {
        const windowTokens = Number(pressure.contextWindow)
        const rawTokens = pressure.pressureTokens ?? pressure.projectedTokens
        const usedTokens = Number(rawTokens)
        if (Number.isFinite(windowTokens) && Number.isFinite(usedTokens) && windowTokens > 0) {
          lines.push(`context: ${Math.round((usedTokens / windowTokens) * 100)}% (${shortNumber(usedTokens)} / ${shortNumber(windowTokens)})`)
        }
      }
      if (usage === null && pressure === null) lines.push(t('cmd.noUsage'))
      // There is no billing projection in the Session, so cost is reported as absent.
      lines.push(t('cmd.noCost'))
      setLocal(previous => previous.concat({ tone: 'dim', text: lines.join('\n') }))
    }

    async function runContext(cmd, arg) {
      const { pressureNow, breakdownNow, shortNumber, setLocal, t } = cmd
      const rest = arg.rest
      const pressure = pressureNow()
      const breakdown = breakdownNow()
      const lines = []
      if (pressure) {
        const windowTokens = Number(pressure.contextWindow)
        const pressureTokens = Number(pressure.pressureTokens)
        const projected = Number(pressure.projectedTokens)
        if (Number.isFinite(windowTokens)) lines.push(`window: ${shortNumber(windowTokens)}`)
        if (Number.isFinite(pressureTokens)) lines.push(`pressure: ${shortNumber(pressureTokens)}`)
        if (Number.isFinite(projected)) lines.push(`projected: ${shortNumber(projected)}`)
        if (Number.isFinite(windowTokens) && windowTokens > 0 && Number.isFinite(projected)) {
          lines.push(`percent: ${Math.round((projected / windowTokens) * 100)}%`)
        }
      }
      if (breakdown) {
        for (const key of ['systemTokens', 'toolsTokens', 'messageTokens']) {
          if (breakdown[key] !== undefined) lines.push(`${key}: ${shortNumber(breakdown[key])}`)
        }
      }
      setLocal(previous => previous.concat({ tone: 'dim', text: lines.length > 0 ? lines.join('\n') : t('cmd.noContext') }))
    }

    async function runPlan(cmd, arg) {
      const { projectionOf, faceRef, todosNow, t, setLocal } = cmd
      const rest = arg.rest
      const plan = projectionOf(faceRef.current, 'plan')
      const todos = todosNow()
      const lines = []
      if (plan && typeof plan === 'object') {
        const state = plan.active === true ? t('status.active') : t('status.inactive')
        lines.push(`plan: ${state}${plan.pending === true ? ` · ${t('status.pending')}` : ''}`)
      }
      for (const todo of todos) {
        const mark = todo.status === 'completed' ? '☑' : todo.status === 'in_progress' ? '◐' : '☐'
        lines.push(`${mark} ${String(todo.content || todo.text || todo.title || '')}`)
      }
      if (lines.length === 0) lines.push(t('cmd.noPlan'))
      setLocal(previous => previous.concat({ tone: 'dim', text: lines.join('\n') }))
    }

    async function runDiff(cmd, arg) {
      const { entries, editSummaryOf, setLocal, t } = cmd
      const rest = arg.rest
      const edits = []
      for (const entry of entries) {
        if (!entry || entry.type !== 'event' || !entry.event || entry.event.type !== 'tool/call') continue
        const edit = editSummaryOf(entry.event.data)
        if (edit === null) continue
        edits.push({
          tone: 'edit',
          text: `✎ ${edit.file}${edit.added > 0 ? `  +${edit.added}` : ''}${edit.removed > 0 ? ` −${edit.removed}` : ''}`,
          path: edit.file,
          file: edit.file,
          added: edit.added,
          removed: edit.removed,
          diff: edit.diff,
        })
      }
      if (edits.length === 0) {
        setLocal(previous => previous.concat({ tone: 'dim', text: t('cmd.noDiff') }))
        return
      }
      setLocal(previous => previous.concat(
        { tone: 'dim', text: t('cmd.diffHeader', { count: edits.length }) },
        edits.slice(-40),
      ))
    }

    async function runCopy(cmd, arg) {
      const { assistantTexts, setLocal, t, setNotice, copyToClipboard } = cmd
      const rest = arg.rest
      const replies = assistantTexts()
      if (replies.length === 0) {
        setLocal(previous => previous.concat({ tone: 'dim', text: t('cmd.noCopy') }))
        return
      }
      const index = rest === '' ? 1 : Number(rest)
      if (!Number.isInteger(index) || index < 1) {
        setLocal(previous => previous.concat({ tone: 'error', text: t('cmd.copyUsage') }))
        return
      }
      if (index > replies.length) {
        setNotice(t('cmd.copyOutOfRange', { count: replies.length }))
        return
      }
      const body = replies[replies.length - index]
      copyToClipboard(body).then(ok => setNotice(ok ? t('cmd.copyDone', { index }) : t('cmd.exportFailed')))
    }

    async function runModel(cmd, arg) {
      const { setCursor, setOverlay } = cmd
      const rest = arg.rest
      setCursor(typeof cmd.modelCursor === 'function' ? cmd.modelCursor() : 0)
      setOverlay('model')
    }

    async function runEffort(cmd, arg) {
      const { effortNow, serviceOf, ctx, t, setLocal } = cmd
      const rest = arg.rest
      const current = effortNow()
      const sessionService = serviceOf(ctx, 'remote.session')
      const lines = []
      if (current === null) {
        lines.push(t('cmd.effortUnavailable'))
      } else {
        lines.push(`model: ${current.provider} / ${current.model}`)
        lines.push(`effort: ${current.effort === '' ? t('status.defaultEffort') : current.effort}`)
        let note = ''
        let options = null
        if (!sessionService || typeof sessionService.modelCatalog !== 'function') {
          note = t('cmd.effortUnavailable')
        } else {
          try {
            const result = await sessionService.modelCatalog()
            if (!cmd.isAlive || !cmd.isAlive()) return
            if (!result || result.ok === false) {
              note = result && result.error ? `${result.error.code}: ${result.error.message}` : t('cmd.effortUnavailable')
            } else {
              for (const group of result.value.groups || []) {
                for (const model of group.models || []) {
                  if (group.id !== current.provider || model.id !== current.model) continue
                  if (model.reasoning && Array.isArray(model.reasoning.efforts)) {
                    options = { efforts: model.reasoning.efforts, defaultEffort: model.reasoning.defaultEffort }
                  }
                }
              }
            }
          } catch (error) {
            note = String(error && error.message || error)
          }
        }
        if (options === null) {
          lines.push(note === '' ? t('cmd.effortUnavailable') : note)
        } else {
          lines.push('options:')
          for (const effort of options.efforts) {
            const id = String(effort.id)
            const name = effort.name ? ` (${effort.name})` : ''
            const active = current.effort !== '' && id === current.effort
            const fallback = options.defaultEffort !== undefined && String(options.defaultEffort) === id
            lines.push(`  ${id}${name}${active ? ' ←' : fallback ? ` · ${t('status.defaultEffort')}` : ''}`)
          }
        }
      }
      setLocal(previous => previous.concat({ tone: 'dim', text: lines.join('\n') }))
    }

    async function runFocus(cmd, arg) {
      const { focus, setFocus, sessionId, setNotice, t } = cmd
      const rest = arg.rest
      const next = !focus
      setFocus(next)
      try { localStorage.setItem(`dsh-cli.focus.${sessionId}`, next ? '1' : '0') } catch { /* optional */ }
      setNotice(next ? t('cmd.focusOn') : t('cmd.focusOff'))
    }

    async function runBranch(cmd, arg) {
      const { canSwitchSession, switchSession, setNotice, t, sessions, maxSeqNow, sessionId, branchEchoRef, addTab, title, serviceOf, ctx, setTabTitles } = cmd
      const rest = arg.rest
      // The pane layout owns its active session; only the in-column view is
      // a true read-only view that cannot switch away.
      if (!canSwitchSession()) { setNotice(t('cmd.fixedViewNoSwitch')); return }
      if (!sessions || typeof sessions.fork !== 'function') { setNotice(t('cmd.branchFailed')); return }
      const cut = maxSeqNow()
      try {
        const request = { sessionId }
        if (cut > 0) request.atSeq = cut
        const child = await sessions.fork(request)
        if (!cmd.isAlive || !cmd.isAlive()) return
        const created = typeof child === 'string'
          ? child
          : child && (child.sessionId || child.id || (child.session && child.session.sessionId))
        if (typeof created !== 'string' || created === '') { setNotice(t('rewind.failed')); return }
        const oldId = String(sessionId)
        // Full ids: the echo tells the user to run /resume <old>, so a
        // truncated suffix would not be usable.
        const echo = t('cmd.branchDone', { id: created, old: oldId })
        // The session switch resets local rows; hand the echo across that reset.
        branchEchoRef.current.push({ tone: 'dim', text: echo })
        addTab(created)
        switchSession(created)
        const oldTitle = title || ''
        const sessionService = serviceOf(ctx, 'remote.session')
        if (oldTitle !== '' && sessionService && typeof sessionService.rename === 'function') {
          let renamed = null
          try {
            renamed = await sessionService.rename({ sessionId: created, title: `${oldTitle} (Branch)` })
            if (!cmd.isAlive || !cmd.isAlive()) return
          } catch (error) {
            renamed = { ok: false, error: { message: String(error && error.message || error) } }
          }
          if (renamed && renamed.ok !== false) setTabTitles(titles => ({ ...titles, [created]: `${oldTitle} (Branch)` }))
          else setNotice(t('cmd.branchRenameFailed'))
        }
      } catch (reason) {
        setNotice(String(reason && reason.message || reason))
      }
    }

    async function runDoctor(cmd, arg) {
      const { VERSION, sessionId, summary, sessions, serviceOf, ctx, PROBLEMS, TABS, setLocal } = cmd
      const rest = arg.rest
      const checks = [
        ['version', VERSION],
        ['session', sessionId === null ? '-' : sessionId],
        ['cwd', summary && summary.cwd ? summary.cwd : '-'],
        ['sessions', sessions ? 'ok' : 'missing'],
        ['remote', serviceOf(ctx, 'remote') ? 'ok' : 'missing'],
        ['sidebarRight', serviceOf(ctx, 'sidebarRight') ? 'ok' : 'missing'],
        ['uiWorkspace', serviceOf(ctx, 'uiWorkspace') ? 'ok' : 'missing'],
        ['shortcuts', serviceOf(ctx, 'shortcuts') ? 'ok' : 'missing'],
        ['problems', String(PROBLEMS.length)],
        ['tabs', String(TABS.list.length)],
      ]
      // @ needs a directory backend; report it instead of failing silently later.
      let backend = 'unknown'
      try {
        const workspace = serviceOf(ctx, 'uiWorkspace')
        const host = serviceOf(ctx, 'remote')
        const home = host && host.$host && host.$host.home ? host.$host.home : undefined
        if (workspace && typeof workspace.listDirectory === 'function' && home) {
          const listing = await workspace.listDirectory(home)
          if (!cmd.isAlive || !cmd.isAlive()) return
          const count = listing && Array.isArray(listing.entries) ? listing.entries.length : 0
          backend = `ok (${count} entries)`
        } else {
          backend = 'missing'
        }
      } catch (error) {
        backend = String(error && error.message || error).slice(0, 60)
      }
      checks.push(['directoryBackend', backend])
      setLocal(previous => previous.concat({ tone: 'dim', text: checks.map(([k, v]) => `${k}: ${v}`).join('\n') }))
    }

    async function runProbe(cmd, arg) {
      const { faceRef, setLocal } = cmd
      const rest = arg.rest
      const face = faceRef.current
      const lines = []
      try {
        lines.push(`face keys: ${Object.keys(face).sort().join(', ')}`)
      try {
        const projections = face.projections
        lines.push(`projection object: ${projections ? Object.keys(projections).sort().join(', ') : 'none'}`)
        const known = ['tokenMeter', 'usage', 'sessionStats', 'plan', 'todo', 'todos', 'context', 'model']
        for (const key of known) {
          try {
            const value = projections && typeof projections.faceOf === 'function' ? projections.faceOf(key) : undefined
            if (value !== undefined && value !== null) lines.push(`proj ${key}: ${JSON.stringify(value).slice(0, 140)}`)
          } catch (error) {
            lines.push(`proj ${key} threw`)
          }
        }
      } catch (error) {
        lines.push(`projection probe failed: ${String(error && error.message || error).slice(0, 60)}`)
      }
      } catch (error) {
        lines.push(`face keys failed: ${String(error && error.message || error)}`)
      }
      try {
        const snapshot = face.getSnapshot()
        lines.push(`snapshot keys: ${Object.keys(snapshot).sort().join(', ')}`)
      } catch (error) {
        lines.push(`snapshot failed: ${String(error && error.message || error)}`)
      }
      try {
        const remote = face && face.remote
        if (remote && typeof remote === 'object') {
          lines.push(`remote keys: ${Object.keys(remote).sort().join(', ')}`)
          if (remote.session && typeof remote.session === 'object') {
            lines.push(`fn search: ${typeof remote.session.search}, fn control: ${typeof remote.session.control}, fn page: ${typeof remote.session.page}`)
            if (remote.session.control && typeof remote.session.control === 'object') {
              lines.push(`control keys: ${Object.keys(remote.session.control).sort().join(', ')}`)
            }
          }
          if (remote.session && typeof remote.session === 'object') {
            lines.push(`remote.session keys: ${Object.keys(remote.session).sort().join(', ')}`)
          }
        }
      } catch (error) {
        lines.push(`remote failed: ${String(error && error.message || error)}`)
      }
      try {
        const remote = face && face.remote
        if (remote && remote.session && typeof remote.session.search === 'function') {
          const shapes = [
            ['string', 'test'],
            ['{text}', { text: 'test' }],
            ['{q}', { q: 'test' }],
            ['{query,limit}', { query: 'test', limit: 5 }],
            ['{query,scope}', { query: 'test', scope: 'all' }],
          ]
          for (const [label, arg] of shapes) {
            try {
              const outcome = await remote.session.search(arg)
              const code = outcome && outcome.ok === false ? `ERR ${outcome.error && outcome.error.code}` : `OK ${JSON.stringify(outcome).slice(0, 80)}`
              lines.push(`search ${label} → ${code}`)
            } catch (error) {
              lines.push(`search ${label} threw: ${String(error && error.message || error).slice(0, 60)}`)
            }
          }
        }
      } catch (error) {
        lines.push(`search error: ${String(error && error.message || error).slice(0, 200)}`)
      }
      try {
        const remote = face && face.remote
        if (remote && remote.session && typeof remote.session.control === 'function') {
          try {
            const outcome = await remote.session.control()
            lines.push(`control() → ${outcome && outcome.ok === false ? `ERR ${outcome.error && outcome.error.code}` : JSON.stringify(outcome).slice(0, 220)}`)
          } catch (error) {
            lines.push(`control() threw: ${String(error && error.message || error).slice(0, 90)}`)
          }
        }
      } catch (error) {
        lines.push(`control probe failed: ${String(error && error.message || error).slice(0, 60)}`)
      }
      for (const name of ['clear', 'reset', 'compact', 'fork', 'rewind', 'setPermissionPreset', 'setPreset']) {
        if (face && typeof face[name] === 'function') lines.push(`fn ${name}: yes`)
      }
      if (!cmd.isAlive || !cmd.isAlive()) return
      setLocal(previous => previous.concat({ tone: 'dim', text: lines.join('\n') }))
    }

    async function runJobs(cmd, arg) {
      const { projectionOf, faceRef, setLocal, t } = cmd
      const rest = arg.rest
      const candidates = ['jobs', 'backgroundJobs', 'tasks', 'subagents', 'agents', 'plan', 'tokenMeter']
      const lines = []
      for (const key of candidates) {
        const value = projectionOf(faceRef.current, key)
        if (value !== undefined && value !== null) {
          const text = typeof value === 'object' ? JSON.stringify(value).slice(0, 120) : String(value)
          lines.push(`${key}: ${text}`)
        }
      }
      setLocal(previous => previous.concat({ tone: 'dim', text: lines.length > 0 ? lines.join('\n') : t('cmd.noJobs') }))
    }

    async function runVim(cmd, arg) {
      const { setVim, setVimNormal, setNotice, vim, t } = cmd
      const rest = arg.rest
      setVim(value => !value)
      setVimNormal(false)
      setNotice(vim ? t('cmd.vimOff') : t('cmd.vimOn'))
    }

    async function runExport(cmd, arg) {
      const { displayRows, setNotice, t, copyToClipboard } = cmd
      const rest = arg.rest
      // Export keeps the terminal transcript: marker glyphs are the log view
      // model's, so it is built here rather than read off the neutral cells.
      const body = CORE.buildLogRows(displayRows, t).map(row => row.text).join('\n')
      if (body.trim() === '') {
        setNotice(t('cmd.nothingToExport'))
        return
      }
      copyToClipboard(body).then(ok => setNotice(ok ? t('cmd.exported') : t('cmd.exportFailed')))
    }

    async function runNew(cmd, arg) {
      const { canSwitchSession, setNotice, t, setOverlay, openNewSession } = cmd
      const rest = arg.rest
      if (!canSwitchSession()) {
        setNotice(t('cmd.fixedViewNoSwitch'))
        return
      }
      setOverlay(null)
      await openNewSession()
    }

    async function runInit(cmd, arg) {
      const { submit, t } = cmd
      const rest = arg.rest
      // Ask the agent directly instead of leaving a prompt in the box.
      await submit(t('cmd.initPrompt'))
    }

    async function runClear(cmd, arg) {
      const { face, setLocal, setExpanded, setViewCleared, setNotice, t } = cmd
      const rest = arg.rest
      // Prefer a Host /clear (which drops context); fall back to clearing the view.
      let handled = false
      try {
        const result = await face.command('/clear')
        if (!cmd.isAlive || !cmd.isAlive()) return
        handled = Boolean(result && result.ok !== false && result.value && result.value.matched !== false)
      } catch {
        handled = false
      }
      setLocal([])
      setExpanded({ native: new Set(), cards: new Set(), log: new Set() })
      setViewCleared(true)
      setNotice(handled ? t('cmd.clearedHost') : t('cmd.cleared'))
    }

    async function runCompact(cmd, arg) {
      const { face, setNotice, t } = cmd
      const rest = arg.rest
      try {
        const result = await face.command('/compact')
        if (!cmd.isAlive || !cmd.isAlive()) return
        if (result && result.ok === false) setNotice(`${result.error.code}: ${result.error.message}`)
        else if (result && result.value && result.value.matched === false) setNotice(t('cmd.noCompact'))
        else setNotice(t('cmd.compacted'))
      } catch (reason) {
        setNotice(String(reason && reason.message || reason))
      }
    }

    async function runResume(cmd, arg) {
      const { canSwitchSession, setNotice, t, setPickQuery, setPicking } = cmd
      const rest = arg.rest
      // The in-column view cannot switch Sessions, so it says so instead of
      // showing a list whose rows would silently do nothing.
      if (!canSwitchSession()) {
        setNotice(t('cmd.fixedViewNoSwitch'))
        return
      }
      setPickQuery('')
      setPicking(true)
    }

    async function runRename(cmd, arg) {
      const { face, setLocal, setNotice, setTabTitles, sessionId, t } = cmd
      const rest = arg.rest
      if (rest === '') {
        setLocal(previous => previous.concat({ tone: 'error', text: t('cmd.renameUsage') }))
        return
      }
      try {
        const result = await face.rename(rest)
        if (!cmd.isAlive || !cmd.isAlive()) return
        if (result && result.ok === false) setNotice(`${result.error.code}: ${result.error.message}`)
        else {
          setTabTitles(titles => ({ ...titles, [sessionId]: rest }))
          setLocal(previous => previous.concat({ tone: 'dim', text: t('cmd.renamedTo', { title: rest }) }))
        }
      } catch (reason) {
        setNotice(String(reason && reason.message || reason))
      }
    }

    async function runRewind(cmd, arg) {
      const { openRewind } = cmd
      const rest = arg.rest
      openRewind()
    }

var COMMAND_SPECS = [
  { name: 'status', hintKey: 'cmd.status', group: 'display', order: 0, run: runStatus },
  { name: 'rename', hintKey: 'cmd.rename', group: 'session', order: 3, run: runRename },
  { name: 'resume', hintKey: 'cmd.resume', group: 'session', order: 2, run: runResume },
  { name: 'rewind', hintKey: 'cmd.rewind', group: 'session', order: 1, run: runRewind },
  { name: 'branch', hintKey: 'cmd.branch', group: 'session', order: 0, run: runBranch },
  { name: 'help', hintKey: 'cmd.help', group: 'input', order: 0, run: runHelp },
  { name: 'clear', hintKey: 'cmd.clear', group: 'session', order: 5, run: runClear },
  { name: 'compact', hintKey: 'cmd.compact', group: 'session', order: 6, run: runCompact },
  { name: 'cost', hintKey: 'cmd.cost', group: 'display', order: 3, run: runCost },
  { name: 'usage', hintKey: 'cmd.usage', group: 'display', order: 1, run: runUsage },
  { name: 'context', hintKey: 'cmd.context', group: 'display', order: 2, run: runContext },
  { name: 'plan', hintKey: 'cmd.plan', group: 'display', order: 9, run: runPlan },
  { name: 'diff', hintKey: 'cmd.diff', group: 'display', order: 4, run: runDiff },
  { name: 'copy', hintKey: 'cmd.copy', group: 'display', order: 5, run: runCopy },
  { name: 'focus', hintKey: 'cmd.focus', group: 'display', order: 6, run: runFocus },
  { name: 'model', hintKey: 'cmd.model', group: 'display', order: 7, run: runModel },
  { name: 'effort', hintKey: 'cmd.effort', group: 'display', order: 8, run: runEffort },
  { name: 'doctor', hintKey: 'cmd.doctor', group: 'diag', order: 0, run: runDoctor },
  { name: 'init', hintKey: 'cmd.init', group: 'diag', order: 3, run: runInit },
  { name: 'new', hintKey: 'cmd.new', group: 'session', order: 4, run: runNew },
  { name: 'export', hintKey: 'cmd.export', group: 'display', order: 11, run: runExport },
  { name: 'vim', hintKey: 'cmd.vim', group: 'display', order: 10, run: runVim },
  { name: 'jobs', hintKey: 'cmd.jobs', group: 'diag', order: 1, run: runJobs },
  { name: 'probe', hintKey: 'cmd.probe', group: 'diag', order: 2, run: runProbe },
  { name: 'shell', hintKey: 'cmd.shell', group: 'diag', order: 4, run: runShell },
  { name: 'sidebar', hintKey: 'cmd.sidebar', group: 'diag', order: 5, run: runSidebar },
  { name: 'home', hintKey: 'cmd.home', group: 'diag', order: 6, run: runHome },
  { name: 'settings', hintKey: 'cmd.settings', group: 'display', order: 12, run: runSettings },
]

// ---------------------------------------------------------------- overlays
// One entry per `setOverlay(id)` value. Unknown ids resolve to nothing; there
// is deliberately no "default to the model picker" branch any more.

var HIST_SCOPES = ['anywhere', 'session', 'project']

var KEY_SHEET = [
  ['!', 'for shell mode'],
  ['/', 'for commands'],
  ['@', 'for file paths'],
  ['/btw', 'for side question'],
  ['esc esc', 'to clear input'],
  ['ctrl+shift+m', 'to cycle modes'],
  ['ctrl+o', 'to see full transcript'],
  ['ctrl+t', 'to toggle tasks'],
  ['opt+p', 'to switch model'],
  ['backslash (\\) then enter', 'for newline'],
  ['ctrl+shift+_', 'to undo'],
  ['ctrl+z', 'to suspend'],
  ['ctrl+v', 'to paste images'],
  ['ctrl+s', 'to stash prompt'],
  ['ctrl+g', 'to edit in $EDITOR'],
  ['/keybindings', 'to customize'],
]

/** The table key for one keyboard event; history uses Ctrl+S as a scope key. */
function overlayKeyId(event) {
  if ((event.ctrlKey || event.metaKey) && event.code === 'KeyS') return 'Ctrl+S'
  return event.key
}

/** Dispatch one overlay key through its table entry. Unknown ids/keys are no-ops. */
function dispatchOverlayKey(id, event, view) {
  const spec = OVERLAY_SPECS[id]
  if (!spec) return false
  const handler = spec.keys[overlayKeyId(event)]
  if (typeof handler !== 'function') return false
  // A handler returns false when the key belongs to the field it was pressed
  // in (a caret in typed text). Only a consumed key may preventDefault, and
  // only a consumed key may keep the capture-phase marker set.
  const consumed = handler(event, view)
  return consumed === false ? false : true
}

function overlayTitleFor(id, view) {
  const spec = OVERLAY_SPECS[id]
  return spec ? spec.title(view) : ''
}

function overlayBodyFor(id, view) {
  const spec = OVERLAY_SPECS[id]
  return spec ? spec.body(view) : null
}

/**
 * The host's permission presets. The values are the catalog keys the Host
 * folds into the `permissions` projection; the labels are ours so the chip
 * reads the same in both UI languages.
 */
var PERMISSION_PRESETS = [
  { value: 'read-only', labelKey: 'perm.readOnly' },
  { value: 'workspace-write', labelKey: 'perm.workspaceWrite' },
  { value: 'danger-full-access', labelKey: 'perm.fullAccess' },
]

/** Read one Session's permission value; '' when the host has no service. */
function permissionValueOf(face) {
  try {
    const raw = face && face.projections ? face.projections.faceOf('permissions').getSnapshot() : undefined
    if (!raw) return ''
    if (typeof raw === 'string') return raw
    return String(raw.currentValue || raw.value || '')
  } catch {
    return ''
  }
}

/** Display label for one permission value (known presets, else the raw key). */
function permissionLabelOf(t, value) {
  if (value === '') return ''
  const known = PERMISSION_PRESETS.find(item => item.value === value)
  if (known) return t(known.labelKey)
  if (value === 'auto') return t('perm.auto')
  if (value === 'custom') return t('perm.custom')
  return value.replace(/-/g, ' ').replace(/^./, first => first.toUpperCase())
}

/**
 * Keep the highlighted row readable.
 *
 * Called from the active row's ref, so it runs when the row mounts (the menu
 * opens) and whenever the highlight moves to another row. Hover alone is a CSS
 * state and never re-renders the list, so it never scrolls. `scrollIntoView`
 * brings the row (not just its text) back into the list's viewport; the label
 * then rewinds to its first character and, when the name is still wider than
 * the row, follows the overflow to its last one.
 */
function revealMenuRow(row) {
  if (!row) return
  if (typeof row.scrollIntoView === 'function') {
    row.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }
  if (typeof row.querySelector !== 'function') return
  const label = row.querySelector('.dsh-cli-menu-row-label')
  if (!label) return
  // The ellipsis lives on the label, not the row: non-selected rows keep their
  // plain ellipsis, the selected one is made fully readable.
  const overflow = Math.max(0, Number(label.scrollWidth || 0) - Number(label.clientWidth || 0))
  label.scrollLeft = overflow
  row.scrollLeft = 0
}

/**
 * Keep the highlighted row of a keyboard list inside its scroll viewport.
 *
 * Called from the active row's `ref`, so it runs when that row mounts (the
 * list opens) and whenever the highlight moves to another row. A stable
 * function identity means React does not call it on a plain re-render: hover,
 * a notice or a new reply never re-scrolls the list under the user. `nearest`
 * leaves an already-visible row exactly where it is.
 */
function revealActiveRow(row) {
  if (!row || typeof row.scrollIntoView !== 'function') return
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/**
 * The list body of a preset menu.
 *
 * A group header is never a row: no role=option, no focus, no click, no
 * `data-active`. The active index still counts models only, so ↑/↓ walk the
 * models continuously and pass over the titles between groups.
 */
function renderMenuList(view, options) {
  const h = view.h
  const items = options.items
  const active = options.active
  const id = options.id || 'item'
  const children = []
  let current = null
  items.forEach((item, index) => {
    const group = item.group === undefined || item.group === null ? null : String(item.group)
    if (group !== null && group !== current) {
      children.push(h('div', {
        key: `group-${group}`,
        className: 'dsh-cli-menu-group',
        role: 'presentation',
        'data-provider': group,
      }, item.groupName || group))
    }
    current = group
    children.push(h('button', {
      key: `${id}-${index}`,
      type: 'button',
      role: 'option',
      'aria-selected': index === active ? 'true' : 'false',
      'data-provider': group === null ? undefined : group,
      className: `dsh-cli-menu-row${index === active ? ' is-active' : ''}`,
      ref: index === active ? revealMenuRow : undefined,
      onClick: item.onClick,
    }, [
      h('span', { key: 'label', className: 'dsh-cli-menu-row-label' }, item.label),
      index === active ? h('span', { key: 'check', className: 'dsh-cli-menu-check' }, '\u2713') : null,
    ]))
  })
  return h('div', {
    key: 'list',
    className: 'dsh-cli-menu-list',
    role: 'listbox',
  }, children)
}

/**
 * The ONE body renderer behind the access-mode menu and the model menu.
 *
 * Both used to draw their own list: permission rendered `.dsh-cli-matches`
 * while model rendered a full-panel dialog, so row height, padding, font and
 * selection all drifted. This function owns the list, the active row and the
 * footer; a spec only says `align` ('left' hugs the permission chip, 'right'
 * hugs the model chip) and passes its items. CSS carries the shared metrics
 * (32px rows, 13/20 UI font, 8px selected radius, no outline).
 */
function renderOverlayMenu(view, options) {
  const h = view.h
  const items = Array.isArray(options.items) ? options.items : []
  const active = Number.isInteger(options.active) ? options.active : -1
  return h('div', {
    className: `dsh-cli-menu-body dsh-cli-menu-body-${options.align === 'right' ? 'right' : 'left'}`,
  }, [
    items.length === 0
      ? h('div', { key: 'empty', className: 'dsh-cli-menu-empty' }, options.empty || '')
      : renderMenuList(view, { items, active, id: options.id }),
    // The one divider the menu keeps: between the model list and the effort
    // row. Groups themselves are separated by whitespace only.
    options.after ? h('div', { key: 'rule', className: 'dsh-cli-menu-rule' }) : null,
    // One extra row under the list (the model menu's effort selector). It is
    // passed already built so this renderer stays the only owner of row
    // metrics, not of every menu's controls.
    options.after ? h('div', { key: 'after', className: 'dsh-cli-menu-after' }, [options.after]) : null,
    options.footer ? h('div', { key: 'foot', className: 'dsh-cli-menu-foot' }, options.footer) : null,
  ])
}

/**
 * The model menu's horizontal effort selector.
 *
 * One 32px row with the same 12px inset and 13/20 type as a menu row: a
 * secondary-colour label, two step buttons and the pending level in the
 * primary colour. Stepping only moves the draft; Enter commits model + effort
 * together, so Esc keeps meaning "close without applying".
 */
function renderEffortRow(view, options) {
  const h = view.h
  const t = view.t
  const entry = options.entry
  const efforts = entry && Array.isArray(entry.efforts) ? entry.efforts : []
  const disabled = efforts.length === 0 || options.disabled === true
  const value = options.value === '' || options.value === undefined
    ? t('overlay.effortDefault')
    : String(options.value)
  const step = delta => event => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault()
    if (disabled || typeof options.onStep !== 'function') return
    options.onStep(delta)
  }
  return h('div', {
    className: `dsh-cli-menu-effort${disabled ? ' is-disabled' : ''}`,
    role: 'group',
    'aria-label': t('overlay.effort'),
  }, [
    h('span', { key: 'l', className: 'dsh-cli-menu-effort-label' }, t('overlay.effort')),
    h('button', {
      key: 'p',
      type: 'button',
      className: 'dsh-cli-menu-effort-step',
      'aria-label': t('overlay.effortLower'),
      disabled,
      onClick: step(-1),
    }, '\u2039'),
    h('span', { key: 'v', className: 'dsh-cli-menu-effort-value', 'data-effort': String(options.value || '') }, value),
    h('button', {
      key: 'n',
      type: 'button',
      className: 'dsh-cli-menu-effort-step',
      'aria-label': t('overlay.effortRaise'),
      disabled,
      onClick: step(1),
    }, '\u203a'),
  ])
}

/**
 * The history overlay's row prefix: a fixed-width `[MM-DD HH:MM]` stamp, no
 * year, no project column. Rows with no timestamp still get a same-width
 * placeholder, so every row starts at the same x and the list never collapses.
 */
function historyStamp(at) {
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return '[??-?? ??:??]'
  const date = new Date(at)
  const pad = value => String(value).padStart(2, '0')
  return `[${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}]`
}

/** One row is one line: newlines and runs of whitespace become one space. */
function historyOneLine(text) {
  return String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim()
}

var OVERLAY_SPECS = {
  preview: {
    id: 'preview',
    titleKey: 'overlay.preview',
    title: view => `${view.t('overlay.preview')} · ${view.preview ? view.preview.path : ''}`,
    body: view => {
      const { h, t, setOverlay, preview } = view
      return h('div', { className: 'dsh-cli-file-view' }, [
        h('pre', { key: 't', className: 'dsh-cli-pre' }, preview ? String(preview.text).slice(0, 20000) : ''),
        h('div', { key: 'f', className: 'dsh-cli-file-foot' }, [
          h('span', { key: 'n' }, preview ? `${CORE.countLines(String(preview.text))} ${t('preview.lines')} · ${preview.size} B` : ''),
          h('button', { key: 'x', type: 'button', className: 'dsh-cli-cta', onClick: () => setOverlay(null) }, t('preview.close')),
        ]),
      ])
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
    },
  },

  turns: {
    id: 'turns',
    titleKey: 'overlay.turns',
    title: view => view.t('overlay.turns'),
    body: view => {
      const { h, t, setOverlay, turnNumbers, flowRef, groupRows, displayRows, setGroups } = view
      return h('div', { className: 'dsh-cli-matches' }, turnNumbers.length === 0
        ? [h('div', { key: 'none', className: 'dsh-cli-empty' }, t('overlay.noTurns'))]
        : turnNumbers.slice().reverse().map(turn => h('button', {
          key: turn,
          type: 'button',
          onClick: () => {
            setOverlay(null)
            const findTarget = () => flowRef.current && flowRef.current.querySelector(`[data-turn="${turn}"]`)
            const target = findTarget()
            if (!target) {
              // The row may live inside a collapsed process group; open them and retry once.
              setGroups(() => {
                const next = {}
                for (const group of groupRows(displayRows)) next[group.key] = true
                return next
              })
              setTimeout(() => {
                const later = findTarget()
                if (later && typeof later.scrollIntoView === 'function') later.scrollIntoView({ block: 'center' })
              }, 120)
            } else if (typeof target.scrollIntoView === 'function') {
              target.scrollIntoView({ block: 'center' })
            }
          },
        }, `${t('overlay.turn')} ${turn}`)))
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
    },
  },

  todos: {
    id: 'todos',
    titleKey: 'overlay.todos',
    title: view => view.t('overlay.todos'),
    body: view => {
      const { h, t, todosNow } = view
      return h('div', { className: 'dsh-cli-matches' }, todosNow().length === 0
        ? [h('div', { key: 'none', className: 'dsh-cli-empty' }, t('overlay.noTodos'))]
        : todosNow().map((todo, index) => h('div', {
          key: index,
          className: 'dsh-cli-todo',
        }, `${todo.status === 'completed' ? '☑' : todo.status === 'in_progress' ? '◐' : '☐'} ${String(todo.content || todo.text || todo.title || '')}`)))
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
    },
  },

  files: {
    id: 'files',
    titleKey: 'overlay.files',
    title: view => view.t('overlay.files'),
    body: view => {
      const { h, t, atEntries, atNote, query, atDir, setDraft, setQuery, loadAtEntries, setOverlay } = view
      return h('div', { className: 'dsh-cli-matches' }, [
        atEntries.length === 0
          ? h('div', { key: 'none', className: 'dsh-cli-empty' }, `${t('overlay.noFiles')} · ${atNote}`)
          : null,
        ...atEntries
          .filter(name => query === '' || name.toLowerCase().includes(query.toLowerCase()))
          .map((name, index) => h('button', {
            key: index,
            type: 'button',
            onClick: () => {
              const full = atDir ? `${String(atDir).replace(/\/+$/, '')}/${name}` : name
              setDraft(value => value.replace(/@[^\s@]*$/, `@${full}${full.endsWith('/') ? '' : '/'}`))
              setQuery('')
              loadAtEntries(full)
              setOverlay('files')
            },
          }, `${name}${name.endsWith('/') ? '' : '/'}`)),
      ])
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
    },
  },

  history: {
    id: 'history',
    titleKey: 'overlay.history',
    title: view => {
      const list = view.historyList === null ? [] : (view.historyList.rows || [])
      const at = list.length === 0 ? 0 : Math.max(1, Math.min(Number(view.cursor) + 1, list.length))
      return `${view.t('overlay.history')} · ${at}/${list.length}`
    },
    body: view => {
      const { h, t, historyList, cursor, query, setQuery, setDraft, setDraftEntry, switchSession, setOverlay, setNotice, dispatchOverlayKey } = view
      const listed = historyList === null ? [] : (historyList.rows || [])
      const imageBadge = (count, key) => (count > 0
        ? h('span', { key, className: 'dsh-cli-hist-images' }, t('history.imageCount', { count }))
        : null)
      /** Adopt one row into the input: its text and its attachments together. */
      const adopt = item => {
        if (item === null || item === undefined) return
        if (typeof setDraftEntry === 'function') setDraftEntry({ text: item.text, images: item.images || [] })
        else setDraft(item.text)
        setOverlay(null)
      }
      // ONE flat list: cross-session hits and this session's prompts arrive in
      // one newest-first array (historyEntries merges, dedupes and drops bare
      // slash commands), so there is no second section and no project column.
      // A click keeps each half's old meaning: a remote hit jumps to its
      // Session, a local row adopts into the input.
      return h('div', { className: 'dsh-cli-hist dsh-cli-hist-flat', ref: view.historyRef }, [
        h('input', {
          key: 'q',
          className: 'dsh-cli-search',
          autoFocus: true,
          value: query,
          placeholder: t('overlay.search'),
          onChange: event => setQuery(event.target.value),
          onKeyDown: event => { dispatchOverlayKey('history', event) },
        }),
        listed.length === 0
          ? h('div', { key: 'none', className: 'dsh-cli-empty' }, t('overlay.noMatch'))
          : h('div', { key: 'list', className: 'dsh-cli-matches dsh-cli-hist-list' },
            listed.map((row, index) => {
              const active = index === cursor
              const stamp = historyStamp(row.at)
              return h('button', {
                key: index,
                type: 'button',
                className: `dsh-cli-hist-hit${active ? ' dsh-cli-match-active' : ''}`,
                ref: active ? revealActiveRow : undefined,
                onClick: () => {
                  if (row.kind !== 'remote') { adopt(row); return }
                  const switched = switchSession(row.sessionId)
                  setOverlay(null)
                  if (switched) setNotice(`${t('overlay.openedFrom')} ${String(row.sessionId).slice(-8)}`)
                },
              }, [
                h('span', { key: 't', className: 'dsh-cli-hist-time' }, stamp),
                h('span', { key: 'x', className: 'dsh-cli-hist-text' }, active
                  ? String(row.text === undefined || row.text === null ? '' : row.text)
                  : historyOneLine(row.text)),
                imageBadge(Number.isFinite(row.imageCount) ? row.imageCount : 0, 'i'),
              ])
            })),
        view.remoteLoading ? h('div', { key: 'searching', className: 'dsh-cli-hist-searching' }, t('overlay.searching')) : null,
        h('div', { key: 'keys', className: 'dsh-cli-hist-keys' }, t('overlay.historyKeys')),
      ])
    },
    keys: {
      Escape: (event, view) => {
        event.preventDefault()
        view.setOverlay(null)
        restoreComposerFocus('history')
      },
      'Ctrl+S': (event, view) => {
        event.preventDefault()
        view.setHistScope(value => HIST_SCOPES[(HIST_SCOPES.indexOf(value) + 1) % HIST_SCOPES.length])
      },
      ArrowDown: (event, view) => {
        event.preventDefault()
        const length = view.historyList === null ? 0 : (view.historyList.rows || []).length
        view.setCursor(value => Math.max(0, Math.min(length - 1, value + 1)))
      },
      ArrowUp: (event, view) => {
        event.preventDefault()
        const length = view.historyList === null ? 0 : (view.historyList.rows || []).length
        view.setCursor(value => Math.max(0, Math.min(length - 1, value - 1)))
      },
      Tab: (event, view) => {
        event.preventDefault()
        const length = view.historyList === null ? 0 : (view.historyList.rows || []).length
        const step = event.shiftKey ? -1 : 1
        view.setCursor(value => Math.max(0, Math.min(length - 1, value + step)))
      },
      Enter: (event, view) => {
        event.preventDefault()
        const list = view.historyList === null ? [] : (view.historyList.rows || [])
        const pick = list[Math.max(0, Math.min(view.cursor, list.length - 1))]
        if (pick === undefined) return
        // Enter only fills the input (with its attachments); it never submits.
        if (pick.kind === 'local' && typeof view.setDraftEntry === 'function') {
          view.setDraftEntry({ text: pick.text, images: pick.images || [] })
        } else {
          view.setDraft(pick.text)
        }
        view.setOverlay(null)
      },
      // Ctrl-Y copies the selected prompt. overlayKeyId reports the letter, so
      // the handler checks the modifier itself and stays inert for a plain `y`
      // typed into the search field.
      y: (event, view) => {
        if ((event.ctrlKey !== true && event.metaKey !== true) || event.altKey === true || event.shiftKey === true) return false
        event.preventDefault()
        const list = view.historyList === null ? [] : (view.historyList.rows || [])
        const pick = list[Math.max(0, Math.min(view.cursor, list.length - 1))]
        if (pick === undefined) return true
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(String(pick.text === undefined || pick.text === null ? '' : pick.text))
          }
        } catch { /* clipboard is best effort */ }
        return true
      },
    },
  },

  commands: {
    id: 'commands',
    titleKey: 'overlay.commands',
    title: view => view.t('overlay.commands'),
    body: view => {
      const { h, t, commands, query, cursor, setDraft, setOverlay, hostCommands, skills } = view
      const visibleCommands = commands.filter(command => query === '' || `/${command.name}`.startsWith(`/${query}`))
      const visibleHost = hostCommands.filter(name => query === '' || name.startsWith(query))
      const visibleSkills = skills.filter(skill => query === '' || skill.name.startsWith(query))
      let index = 0
      const row = (key, className, label, onClick) => {
        const active = index === cursor
        index += 1
        return h('button', {
          key,
          type: 'button',
          className: active ? `dsh-cli-match-active${className ? ` ${className}` : ''}` : className,
          ref: active ? revealActiveRow : undefined,
          onClick,
        }, label)
      }
      return h('div', { className: 'dsh-cli-matches dsh-cli-palette', ref: view.commandsListRef }, [
        ...visibleCommands.map((command, itemIndex) => row(
          `c${itemIndex}`,
          undefined,
          `/${command.name}  ${command.hint}`,
          () => { setDraft(`/${command.name} `); setOverlay(null) },
        )),
        visibleHost.length === 0 ? null : h('div', { key: 'hst', className: 'dsh-cli-empty' }, t('overlay.hostCmds')),
        ...visibleHost.map((name, itemIndex) => row(
          `h${itemIndex}`,
          undefined,
          `/${name}  ${t('overlay.fromHost')}`,
          () => { setDraft(`/${name}`); setOverlay(null) },
        )),
        visibleSkills.length === 0 ? null : h('div', { key: 'sh', className: 'dsh-cli-empty' }, t('overlay.skills')),
        ...visibleSkills.map((skill, itemIndex) => row(
          `s${itemIndex}`,
          undefined,
          `⌁ ${skill.name}  ${skill.description}`,
          () => { setDraft(`${t('skill.prefix')}${skill.name}`); setOverlay(null) },
        )),
      ])
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
      ArrowDown: (event, view) => {
        event.preventDefault()
        view.paletteMoved.current = true
        const length = commandPaletteLength(view)
        view.setCursor(value => Math.max(0, Math.min(length - 1, value + 1)))
      },
      ArrowUp: (event, view) => {
        event.preventDefault()
        view.paletteMoved.current = true
        const length = commandPaletteLength(view)
        view.setCursor(value => Math.max(0, Math.min(length - 1, value - 1)))
      },
      Tab: (event, view) => {
        event.preventDefault()
        const item = commandPaletteItems(view)[view.cursor]
        const next = item === undefined
          ? ''
          : item.kind === 'command' ? `/${item.command.name} `
            : item.kind === 'host' ? `/${item.name}`
              : `${view.t('skill.prefix')}${item.skill.name}`
        if (next !== '') {
          view.setDraft(next)
          view.setOverlay(null)
          view.setQuery('')
        }
      },
      Enter: (event, view) => {
        event.preventDefault()
        const typed = view.query.trim()
        const moved = view.paletteMoved.current
        if (!moved) {
          const exactHost = view.hostCommands.find(name => name === typed)
          if (exactHost !== undefined) {
            view.paletteMoved.current = false
            view.setOverlay(null)
            view.setDraft('')
            view.submit(`/${exactHost}`)
            return
          }
          const exact = view.commands.find(command => command.name === typed)
          if (exact !== undefined) {
            view.paletteMoved.current = false
            view.setOverlay(null)
            view.setDraft('')
            view.submit(`/${exact.name}`)
            return
          }
        }
        const item = commandPaletteItems(view)[view.cursor]
        if (item) {
          view.paletteMoved.current = false
          if (item.kind === 'command') view.setDraft(`/${item.command.name} `)
          else if (item.kind === 'host') view.setDraft(`/${item.name}`)
          else view.setDraft(`${view.t('skill.prefix')}${item.skill.name}`)
          view.setOverlay(null)
        }
      },
    },
  },

  status: {
    id: 'status',
    titleKey: 'overlay.status',
    title: view => view.t('overlay.status'),
    body: view => {
      const { h, statusSections } = view
      return h('div', { className: 'dsh-cli-status' }, statusSections().map((section, index) => h('section', {
        key: index,
        className: 'dsh-cli-status-section',
      }, [
        h('h4', { key: 't', className: 'dsh-cli-status-title' }, section.title),
        ...(section.rows || []).map((row, rowIndex) => h('div', {
          key: `r${rowIndex}`,
          className: 'dsh-cli-status-row',
        }, [
          h('span', { key: 'k', className: 'dsh-cli-status-k' }, row[0]),
          h('span', { key: 'v', className: 'dsh-cli-status-v', title: row[1] }, row[1]),
        ])),
        section.list === undefined ? null : h('ul', { key: 'l', className: 'dsh-cli-status-list' },
          section.list.map((item, itemIndex) => h('li', { key: itemIndex }, item))),
        section.pre === undefined ? null : h('pre', { key: 'p', className: 'dsh-cli-status-pre' }, section.pre),
      ])))
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
      // The status sheet is taller than a short window, so the reading keys page
      // the dialog itself (the only scroller it has). Esc still closes, and a key
      // held down in the composer never reaches the caret: preventDefault runs
      // before the default move.
      PageDown: (event, view) => { event.preventDefault(); view.overlayScroll('pageDown') },
      PageUp: (event, view) => { event.preventDefault(); view.overlayScroll('pageUp') },
      Home: (event, view) => { event.preventDefault(); view.overlayScroll('top') },
      End: (event, view) => { event.preventDefault(); view.overlayScroll('bottom') },
    },
  },

  keys: {
    id: 'keys',
    titleKey: 'overlay.keys',
    title: view => view.t('overlay.keys'),
    body: view => {
      const { h, t, keySheet } = view
      const half = Math.ceil(keySheet.length / 2)
      const cells = []
      for (let index = 0; index < half; index += 1) {
        const left = keySheet[index]
        const right = keySheet[index + half]
        cells.push(h('span', { key: `k${index}`, className: 'dsh-cli-keys-key' }, left[0]))
        cells.push(h('span', { key: `d${index}`, className: 'dsh-cli-keys-desc' }, left[1]))
        if (right !== undefined) {
          cells.push(h('span', { key: `k${index}r`, className: 'dsh-cli-keys-key' }, right[0]))
          cells.push(h('span', { key: `d${index}r`, className: 'dsh-cli-keys-desc' }, right[1]))
        }
      }
      return h('div', null, [
        h('div', { key: 'grid', className: 'dsh-cli-keys' }, cells),
        h('div', { key: 'foot', className: 'dsh-cli-hist-more' }, t('overlay.keysFoot')),
      ])
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
      '?': (event, view) => { event.preventDefault(); view.setOverlay(null) },
    },
  },

  rewind: {
    id: 'rewind',
    titleKey: 'overlay.rewind',
    title: view => view.t('overlay.rewind'),
    body: view => {
      const { h, t, targets, rewindTo } = view
      return h('div', { className: 'dsh-cli-matches' }, targets.length === 0
        ? [h('div', { key: 'e', className: 'dsh-cli-empty' }, t('overlay.noRewind'))]
        : targets.map((target, index) => h('button', {
          key: index, type: 'button',
          onClick: () => { rewindTo(target.seq) },
        }, target.text)))
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
    },
  },

  permission: {
    id: 'permission',
    titleKey: 'overlay.permission',
    hintKey: 'overlay.permissionHint',
    align: 'left',
    title: view => view.t('overlay.permission'),
    body: view => {
      const { t, permissionValue, choosePermission } = view
      const current = PERMISSION_PRESETS.findIndex(item => item.value === permissionValue)
      return renderOverlayMenu(view, {
        id: 'permission',
        align: 'left',
        active: current,
        items: PERMISSION_PRESETS.map(item => ({
          label: t(item.labelKey),
          onClick: () => choosePermission(item.value),
        })),
        footer: t('perm.hint'),
      })
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
    },
  },

  model: {
    id: 'model',
    titleKey: 'overlay.model',
    hintKey: 'overlay.modelHint',
    align: 'right',
    title: view => view.t('overlay.model'),
    body: view => {
      const { t, models, modelNote, cursor, chooseModel } = view
      const active = models.length === 0 ? -1 : Math.max(0, Math.min(cursor, models.length - 1))
      const entry = active < 0 ? undefined : models[active]
      return renderOverlayMenu(view, {
        id: 'model',
        align: 'right',
        active,
        items: models.map(item => ({
          label: item.name,
          group: item.provider,
          groupName: item.providerName || item.provider,
          onClick: () => { chooseModel(item) },
        })),
        empty: t('overlay.modelPick'),
        // Under the list: the horizontal effort selector. It shows the level
        // of the Session's model (browsing the list must not reset it), steps
        // a draft only, and Enter is the single write.
        after: entry === undefined ? null : renderEffortRow(view, {
          entry,
          value: view.effortDraft,
          onStep: delta => {
            view.stepEffort(delta)
            if (typeof view.focusInput === 'function') view.focusInput()
          },
        }),
        footer: modelNote === '' ? t('overlay.modelFoot') : modelNote,
      })
    },
    keys: {
      Escape: (event, view) => { event.preventDefault(); view.setOverlay(null) },
      ArrowDown: (event, view) => {
        event.preventDefault()
        view.moveModel(1)
      },
      ArrowUp: (event, view) => {
        event.preventDefault()
        view.moveModel(-1)
      },
      // ←/→ belong to the effort row only when the composer's caret is not in
      // typed text; otherwise the handler declines and the caret moves.
      ArrowLeft: (event, view) => {
        if (typeof view.effortKeysFree === 'function' && !view.effortKeysFree()) return false
        event.preventDefault()
        view.stepEffort(-1)
        return true
      },
      ArrowRight: (event, view) => {
        if (typeof view.effortKeysFree === 'function' && !view.effortKeysFree()) return false
        event.preventDefault()
        view.stepEffort(1)
        return true
      },
      Enter: (event, view) => {
        event.preventDefault()
        view.commitModel()
      },
    },
  },
}

function commandPaletteItems(view) {
  const commands = view.commands.filter(command => view.query === '' || `/${command.name}`.startsWith(`/${view.query}`))
  const host = view.hostCommands.filter(name => view.query === '' || name.startsWith(view.query))
  const skills = view.skills.filter(skill => view.query === '' || skill.name.startsWith(view.query))
  return [
    ...commands.map(command => ({ kind: 'command', command })),
    ...host.map(name => ({ kind: 'host', name })),
    ...skills.map(skill => ({ kind: 'skill', skill })),
  ]
}

function commandPaletteLength(view) {
  return commandPaletteItems(view).length
}


// ------------------------------------------------------------------- keys
// Every key that the panel handles is one row here. The textarea dispatcher,
// the single window listener and shortcuts.register all read this table.

/** The keys an open overlay owns before the composer's own handlers see them. */
var OVERLAY_NAV_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab']

/**
 * Give the open overlay first refusal on the navigation keys.
 *
 * Ctrl+R leaves the composer text area mounted, so the arrows used to reach
 * `historyWalk` (the input's own history recall) before the list could move.
 * Any overlay that maps the key consumes it here; a key it does not map falls
 * through to the specs below, which keeps the composer's bindings intact.
 * The event is marked on the native object because the window listener runs in
 * the capture phase and the textarea handler runs after it: one key, one move.
 */
function dispatchOverlayKeysFirst(context, event) {
  if (!context || context.overlay === null || context.overlay === undefined) return false
  if (typeof context.dispatchOverlayKey !== 'function') return false
  if (!event || !OVERLAY_NAV_KEYS.includes(event.key)) return false
  const target = event.target
  // The overlay's own inputs already dispatch through the overlay table.
  if (target && typeof target.closest === 'function' && target.closest('.dsh-cli-overlay') !== null) return false
  const native = event.nativeEvent || event
  if (native.__dshCliOverlayKey === true) return true
  native.__dshCliOverlayKey = true
  if (context.dispatchOverlayKey(context.overlay, event)) return true
  delete native.__dshCliOverlayKey
  return false
}

function dispatchKeys(specs, context, event, surface) {
  if (dispatchOverlayKeysFirst(context, event)) return true
  for (const spec of specs) {
    if (!spec.surface.includes(surface)) continue
    if (surface === 'textarea' && spec.beforeComposition !== true
      && event.nativeEvent && event.nativeEvent.isComposing) continue
    if (!spec.when(context, event, surface)) continue
    spec.run(context, event, surface)
    return true
  }
  return false
}

function fallbackShortcutOf(event) {
  if (!event) return ''
  if (event.code === 'KeyR' && (event.ctrlKey === true || event.metaKey === true)
    && event.altKey !== true && event.shiftKey !== true) return 'KeyR+ctrl/meta'
  if (event.code === 'KeyP' && event.altKey === true
    && event.ctrlKey !== true && event.metaKey !== true && event.shiftKey !== true) return 'KeyP+alt'
  return ''
}

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false
  const tag = String(target.tagName || '').toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable === true
}

function referencedImageIds(text) {
  return new Set([...String(text || '').matchAll(/\[img#([^\]]+)\]/g)].map(match => String(match[1])))
}

function referencedPasteIds(text) {
  return new Set([...String(text || '').matchAll(/\[pasted #([^\s+\]]+)/g)].map(match => String(match[1])))
}

function referencedImages(pastes, text) {
  const ids = referencedImageIds(text)
  return (pastes || []).filter(image => image && ids.has(String(image.id)))
}

/**
 * The input model carried attachments as the literal text `[img#<id>]`, so the
 * token was visible in the textarea and the only copy of the bytes lived in
 * React state. The token is a zero-width sentinel now: a chip is one character
 * the human cannot see but can still delete, and the Nth sentinel is the Nth
 * attachment. The clean text and the image metadata are stored separately.
 */
var IMAGE_SENTINEL = '\u25A3'
/** One draft image above this is stored without its bytes. */
var IMAGE_DATA_LIMIT = 512 * 1024
/** The whole draft image set above this drops bytes and says so. */
var IMAGE_DATA_TOTAL_LIMIT = 2 * 1024 * 1024

function imageSlotText(text) {
  return String(text === undefined || text === null ? '' : text)
}

function imageSlotCount(text) {
  let count = 0
  for (const char of imageSlotText(text)) if (char === IMAGE_SENTINEL) count += 1
  return count
}

/**
 * Resolve one path to a host right-sidebar resource address.
 *
 * The host claims only session-scoped addresses (`canOpen` requires
 * `scope === 'session'`; the absolute scope has no tab type), so a path outside
 * the Session cwd keeps its absolute spelling INSIDE the session scope. The
 * extra empty segment after `<sid>/` is what stops the host from resolving the
 * remainder against the cwd (`cwd/tmp/x.html`): the address for `/tmp/x.html`
 * is `dsh-resource://file/session/<sid>//tmp/x.html`.
 *
 * @param sessionId - the Session whose scope the tab is opened in.
 * @param cwd - the Session working directory (a trailing slash is ignored).
 * @param path - a relative path, or an absolute path in any directory.
 * @returns the address, or `null` when no Session or no usable path remains.
 */
function rightbarAddress(sessionId, cwd, path) {
  const sid = String(sessionId === undefined || sessionId === null ? '' : sessionId)
  if (sid === '') return null
  const raw = String(path === undefined || path === null ? '' : path).trim()
  if (raw === '') return null
  const base = String(cwd === undefined || cwd === null ? '' : cwd).replace(/\/+$/, '')
  const absolute = raw.startsWith('/')
  const insideCwd = absolute && base !== '' && (raw === base || raw.startsWith(`${base}/`))
  const relative = absolute
    ? (insideCwd ? (raw === base ? '' : raw.slice(base.length + 1)) : raw)
    : raw.replace(/^\.\//, '')
  const segments = relative.split('/').filter(segment => segment !== '' && segment !== '.' && segment !== '..')
  if (segments.length === 0) return `dsh-resource://file/session/${sid}/${absolute && !insideCwd ? '/' : ''}`
  const outside = absolute && !insideCwd
  return `dsh-resource://file/session/${sid}/${outside ? '/' : ''}${segments.map(segment => encodeURIComponent(segment)).join('/')}`
}

/** The human text: sentinels are zero-width, so they leave no trace. */
function stripImageSlots(text) {
  return imageSlotText(text).split(IMAGE_SENTINEL).join('')
}

/** Rebuild the editable value: the clean text plus one sentinel per image. */
function stampImageSlots(text, count) {
  const slots = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  return `${stripImageSlots(text)}${IMAGE_SENTINEL.repeat(slots)}`
}

/** Remove the ordinal-th sentinel; `-1` returns the input unchanged. */
function removeImageSlot(text, ordinal) {
  const value = imageSlotText(text)
  const want = Number(ordinal)
  if (!Number.isFinite(want) || want < 0) return value
  let seen = 0
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== IMAGE_SENTINEL) continue
    if (seen === want) return `${value.slice(0, index)}${value.slice(index + 1)}`
    seen += 1
  }
  return value
}

/** The attachment ordinal just before `caret`, or -1 when the caret is not on one. */
function imageSlotBefore(text, caret) {
  const value = imageSlotText(text)
  const at = Number(caret)
  if (!Number.isFinite(at) || at <= 0 || value[at - 1] !== IMAGE_SENTINEL) return -1
  return imageSlotCount(value.slice(0, at - 1))
}

/** The attachment ordinal just after `caret`, or -1. */
function imageSlotAfter(text, caret) {
  const value = imageSlotText(text)
  const at = Number(caret)
  if (!Number.isFinite(at) || at < 0 || value[at] !== IMAGE_SENTINEL) return -1
  return imageSlotCount(value.slice(0, at))
}

/**
 * Which attachment ordinals an edit removed. Comparing the two values is the
 * one derivation that stays right when a selection covers several chips.
 * @returns number[] ascending ordinals.
 */
function imageSlotsRemoved(previous, next) {
  const before = imageSlotText(previous)
  const after = imageSlotText(next)
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1
  let suffix = 0
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1
  const removed = before.slice(prefix, before.length - suffix)
  const count = imageSlotCount(removed)
  if (count === 0) return []
  const start = imageSlotCount(before.slice(0, prefix))
  return Array.from({ length: count }, (_, offset) => start + offset)
}

/** Old drafts/history stored `[img#id]` in the text; the id is gone by now. */
function legacyImageText(text) {
  return imageSlotText(text)
    .replace(/\[img#[^\]]+\]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/g, '')
}

/** The sha inside an `attachmentId` (`sha256:<64 hex>`), or ''. */
function shaOfAttachment(image) {
  const raw = String(image && image.attachmentId || '')
  const match = /sha256:([0-9a-f]{64})/i.exec(raw)
  return match === null ? '' : match[1].toLowerCase()
}

/** The browser source for one chip / one restored attachment. */
function imagePreviewSrc(image) {
  const record = image || {}
  if (typeof record.data === 'string' && record.data !== '') {
    if (record.data.startsWith('data:')) return record.data
    return `data:${record.mediaType || 'image/png'};base64,${record.data}`
  }
  const sha = shaOfAttachment(record)
  return sha === '' ? '' : `/api/dsh-cli/attachment?sha=${sha}`
}

/** The image part's display name: the original file name, else the sha prefix. */
function imageNameOf(image) {
  const record = image || {}
  if (typeof record.name === 'string' && record.name.trim() !== '') return record.name
  const sha = shaOfAttachment(record)
  return sha === '' ? 'image' : sha.slice(0, 8)
}

/** The base64 payload (no `data:` prefix) the Host accepts for an image part. */
function imageDataOf(image) {
  const record = image || {}
  const data = String(record.data || '')
  if (data === '') return ''
  const comma = data.startsWith('data:') ? data.indexOf(',') : -1
  return comma < 0 ? data : data.slice(comma + 1)
}

/**
 * One image part for `prompt`. `name` is the original file name, so the
 * transcript's alt text and lightbox are not all "image"; an image restored
 * from a draft only has its sha, which becomes an 8-character fallback.
 */
function imagePartOf(image) {
  const record = image || {}
  const part = { type: 'image', mediaType: record.mediaType || 'image/png' }
  const data = imageDataOf(record)
  if (data !== '') part.data = data
  else if (typeof record.attachmentId === 'string' && record.attachmentId !== '') {
    part.attachment = { attachmentId: record.attachmentId }
  }
  part.name = imageNameOf(record)
  return part
}

/**
 * One plain image record for localStorage. Only fields that survive a reload
 * are kept; `id` and React handlers are dropped.
 */
function imageRecordOf(image) {
  if (!image || typeof image !== 'object') return null
  const out = {}
  if (typeof image.attachmentId === 'string' && image.attachmentId !== '') out.attachmentId = image.attachmentId
  if (typeof image.mediaType === 'string' && image.mediaType !== '') out.mediaType = image.mediaType
  if (Number.isFinite(image.width) && image.width > 0) out.width = Math.floor(image.width)
  if (Number.isFinite(image.height) && image.height > 0) out.height = Math.floor(image.height)
  if (Number.isFinite(image.bytes) && image.bytes > 0) out.bytes = Math.floor(image.bytes)
  if (typeof image.name === 'string' && image.name !== '') out.name = image.name
  const data = imageDataOf(image)
  if (data !== '') out.data = data
  if (image.unsaved === true || (out.data === undefined && out.attachmentId === undefined)) out.unsaved = true
  return out
}

/**
 * The durable form of the chip strip. Bytes are kept only while they are
 * small: a single image above 512 KB or a set above 2 MB is stored as
 * `unsaved`, never as a silent empty slot.
 */
function imageRecordsForStorage(images) {
  const out = []
  let total = 0
  for (const image of Array.isArray(images) ? images : []) {
    const record = imageRecordOf(image)
    if (record === null) continue
    if (typeof record.data === 'string' && record.data !== '') {
      const bytes = Math.floor(record.data.length * 3 / 4)
      if (bytes > IMAGE_DATA_LIMIT || total + bytes > IMAGE_DATA_TOTAL_LIMIT) {
        delete record.data
        record.unsaved = true
      } else {
        total += bytes
        if (!Number.isFinite(record.bytes) || record.bytes <= 0) record.bytes = bytes
      }
    }
    if (record.data === undefined && record.attachmentId === undefined) record.unsaved = true
    out.push(record)
  }
  return out
}

/** One stored image record as a live chip entry. */
function pasteOfRecord(image, seq) {
  const record = imageRecordOf(image) || {}
  const data = imageDataOf(record)
  const attachmentId = typeof record.attachmentId === 'string' ? record.attachmentId : ''
  return {
    id: `restored-${seq === undefined ? 0 : seq}`,
    mediaType: record.mediaType || 'image/png',
    attachmentId,
    data,
    bytes: record.bytes,
    name: record.name,
    unsaved: data === '' && attachmentId === '',
  }
}

/** The structured `{text, images}` value written under `dsh-cli.draft.*`. */
function draftRecordOf(text, images) {
  return {
    text: stripImageSlots(text).replace(/[ \t]+$/gm, '').trim(),
    images: imageRecordsForStorage(images),
  }
}

/**
 * Read a stored draft in either shape: the structured record this build writes,
 * or the bare string older builds left behind. Never throws.
 */
function parseDraftRecord(raw) {
  const stored = imageSlotText(raw)
  if (stored === '') return { text: '', images: [] }
  let parsed = null
  try { parsed = JSON.parse(stored) } catch { parsed = null }
  if (typeof parsed === 'string') return { text: legacyImageText(parsed), images: [] }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.text === 'string') {
    return {
      text: legacyImageText(parsed.text),
      images: (Array.isArray(parsed.images) ? parsed.images : []).map(imageRecordOf).filter(Boolean),
    }
  }
  return { text: legacyImageText(stored), images: [] }
}

/** One history row in either shape (old plain string, new `{text, images}`). */
function normalizePromptEntry(entry) {
  // Legacy builds stored bare strings (and later `{text, images}`); both migrate
  // to the one shape, with `at: null` when no timestamp was ever recorded.
  if (typeof entry === 'string') return { text: legacyImageText(entry).trim(), images: [], at: null }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  if (typeof entry.text !== 'string') return null
  const at = Number(entry.at)
  return {
    text: legacyImageText(entry.text).trim(),
    images: (Array.isArray(entry.images) ? entry.images : []).map(imageRecordOf).filter(Boolean),
    at: Number.isFinite(at) && at > 0 ? at : null,
  }
}

/**
 * Pasted long text is kept per panel instance: the draft token is the only
 * reference, and a prune must never reach into another pane's payload. A
 * module-level array was shared by every pane, so typing in pane B deleted the
 * paste pane A still had in its draft.
 *
 * Entries also carry the session that pasted them. One panel serves every
 * session it is switched to, and the input value of session B prunes with B's
 * own draft text: without the owner tag, opening B deleted A's payload and
 * sending A afterwards asked the user to paste it again.
 */
function createPasteStash() {
  const texts = new Map()
  const ownerOf = value => (value === undefined || value === null || value === '' ? null : String(value))
  return {
    remember(id, text, owner) {
      if (id === undefined || id === null) return ''
      const key = String(id)
      if (typeof text === 'string') texts.set(key, { text, owner: ownerOf(owner) })
      return key
    },
    text(id) { const entry = texts.get(String(id)); return entry === undefined ? undefined : entry.text },
    has(id) { return texts.has(String(id)) },
    size() { return texts.size },
    ids() { return [...texts.keys()] },
    /** Every payload, whoever pasted it: submission expands by id, not by owner. */
    entries() { return [...texts.entries()].map(([id, entry]) => [id, entry.text]) },
    /** The payloads one session still owns (diagnostics and tests). */
    entriesOf(owner) {
      const key = ownerOf(owner)
      return [...texts.entries()].filter(([, entry]) => entry.owner === key).map(([id, entry]) => [id, entry.text])
    },
    /**
     * Remove the entries `owner` pasted that the given draft no longer uses.
     * Another session's payloads are untouchable: that is the whole point of
     * the owner tag.
     */
    prune(text, owner) {
      const keep = referencedPasteIds(text)
      const key = ownerOf(owner)
      for (const [id, entry] of [...texts.entries()]) {
        if (entry.owner !== key) continue
        if (!keep.has(id)) texts.delete(id)
      }
      return texts.size
    },
    clear() { texts.clear() },
  }
}

function restoredScrollTop(snapshot, scrollHeight, clientHeight) {
  if (!snapshot) return 0
  if (snapshot.pinned === true) return Math.max(0, Number(scrollHeight) || 0)
  const oldMax = Math.max(1, Number(snapshot.height) - Number(snapshot.client))
  const nextMax = Math.max(0, Number(scrollHeight) - Number(clientHeight))
  const ratio = Math.max(0, Math.min(1, Number(snapshot.top) / oldMax))
  return Math.min(nextMax, Math.round(ratio * nextMax))
}

function activityText(elapsed, steps, stalled) {
  return stalled === true
    ? `● 等待响应 · ${elapsed}s`
    : `● 工作中 · ${elapsed}s · 步骤 ${steps}/99`
}

function shouldShowScrollButton(node) {
  if (!node) return false
  const top = Number(node.scrollTop)
  const client = Number(node.clientHeight)
  const height = Number(node.scrollHeight)
  if (!Number.isFinite(top) || !Number.isFinite(client) || !Number.isFinite(height)) return false
  return top + client < height - 24
}

/**
 * The node that scrolls a transcript.
 *
 * 1.0.5 made `.dsh-cli-flow` the only scroller: the content column around it
 * no longer scrolls and the grid row owns the height, so there is nothing to
 * find by walking up. Returning the content node keeps one identity for the
 * follow, the scroll button and the persistence listener.
 */
function scrollerOf(flow) {
  return flow && typeof flow === 'object' ? flow : null
}

/**
 * Stable key per display row.
 *
 * `renderLimit` only decides how many rows are painted, so an index in the
 * sliced list is not a row identity: 80 -> 200 renumbers everything and the
 * expanded map lands on the wrong rows. The key is built from the fields that
 * make a row what it is (tone, turn, step, tool id) plus the occurrence of
 * that signature, so it is computed once over the full list and sliced in
 * parallel with it.
 * @param rows - display rows in log order.
 * @returns one string key per row, in the same order.
 */
function rowKeys(rows) {
  const seen = new Map()
  const keys = []
  for (const row of rows || []) {
    const tone = row && typeof row.tone === 'string' ? row.tone : 'row'
    const turn = row && row.turn !== undefined ? String(row.turn) : 'x'
    const step = row && row.step !== undefined ? String(row.step) : 'x'
    const tool = row && row.toolId !== undefined && row.toolId !== null ? String(row.toolId) : ''
    const base = `${tone}:${turn}:${step}${tool === '' ? '' : `:${tool}`}`
    const count = (seen.get(base) || 0) + 1
    seen.set(base, count)
    keys.push(`${base}#${count}`)
  }
  return keys
}

/**
 * The keys of the rows that can expand: a folded body (`full`), an inline
 * diff, or a tool call whose output is folded one level down.
 * @param rows - display rows in log order.
 * @param keys - `rowKeys(rows)` for the same list.
 */
/** Legacy key/row pair helper kept for the registry contract. */
function expandableKeys(rows, keys) {
  const out = []
  for (let index = 0; index < (rows || []).length; index += 1) {
    const row = rows[index]
    if (!row || keys[index] === undefined) continue
    if (row.body !== undefined || row.full !== undefined || row.diff !== undefined
      || row.tone === 'tool' || row.tone === 'edit') out.push(keys[index])
  }
  return out
}

/** Expandable stable ids, used by Ctrl+O on the live mode's row list. */
function expandableIds(rows) {
  const out = []
  for (const row of rows || []) {
    if (!row || row.rowId === undefined) continue
    if (row.body !== undefined || row.full !== undefined || row.diff !== undefined
      || row.tone === 'tool' || row.tone === 'edit' || row.tone === 'reason'
      || row.tone === 'todo' || row.tone === 'job' || row.injected === true) out.push(row.rowId)
  }
  return out
}

/**
 * Rebind a listener whenever the DOM node changes identity.
 *
 * A boolean "attached" flag was set once on mount. Opening and closing
 * `/resume` unmounts `.dsh-cli-flow` and mounts a fresh node, but the flag
 * stayed true, so `attach()` returned early and the scroll listener stayed on
 * the detached node forever: the position was never captured again and the
 * scroll-to-bottom button froze.
 *
 * `bind(node)` returns the detach function for that node. `sync(next)` returns
 * true only when it actually rebound.
 */
function createNodeBinder(bind) {
  let node = null
  let detach = null
  return {
    sync(next) {
      if (next === node) return false
      if (typeof detach === 'function') detach()
      node = next === undefined ? null : next
      detach = node && typeof bind === 'function' ? bind(node) : null
      return true
    },
    node() { return node },
    detach() {
      if (typeof detach === 'function') detach()
      detach = null
      node = null
    },
  }
}

/**
 * A host composer that the CLI view has hidden is not an external editable
 * field for ownership purposes: focus can remain inside it while display:none,
 * and rejecting every window shortcut there was the "nothing works" failure.
 */
function isVisibleEditable(target) {
  if (!isEditableTarget(target)) return false
  try {
    if (typeof target.closest === 'function' && target.closest('.dsh-cli-hide-composer')) return false
    if (target.offsetParent === null) return false
    if (typeof target.getBoundingClientRect === 'function') {
      const rect = target.getBoundingClientRect()
      if (!rect || rect.width === 0 || rect.height === 0) return false
    }
  } catch {
    return false
  }
  return true
}

/**
 * One key event belongs to one panel only.
 * - focus inside a panel root: that panel owns it;
 * - focus in any other editable field: nobody owns it;
 * - focus on the page/browser chrome: the active panel (or the sole panel).
 */
function ownsWindow(ctx, event) {
  const target = event && event.target
  const root = target && typeof target.closest === 'function'
    ? target.closest('.dsh-cli-root[data-panel-id]')
    : null
  if (root) return root.getAttribute('data-panel-id') === String(ctx.panelId)
  const active = typeof document !== 'undefined' && document ? document.activeElement : null
  if (isVisibleEditable(target) || isVisibleEditable(active)) return false
  return ctx.active() === true || ctx.sole() === true
}

var HISTORY_SHORTCUT = {
  id: 'dsh-cli.history',
  labelKey: 'shortcut.history',
  intent: 'history',
  defaults: {
    'desktop:macos': { code: 'KeyR', modifiers: ['control'] },
    'desktop:windows': { code: 'KeyR', modifiers: ['control', 'shift'] },
    'desktop:linux': { code: 'KeyR', modifiers: ['control', 'shift'] },
  },
}
var MODEL_SHORTCUT = {
  id: 'dsh-cli.model',
  labelKey: 'shortcut.model',
  intent: 'model',
  defaults: {
    'desktop:macos': { code: 'KeyP', modifiers: ['alt'] },
    'desktop:windows': { code: 'KeyP', modifiers: ['alt'] },
    'desktop:linux': { code: 'KeyP', modifiers: ['alt'] },
  },
}
/** Cycles native -> cards -> log from the input box and from the page. */
var MODE_SHORTCUT = {
  id: 'dsh-cli.mode',
  labelKey: 'shortcut.mode',
  intent: 'mode',
  defaults: {
    'desktop:macos': { code: 'KeyM', modifiers: ['control', 'shift'] },
    'desktop:windows': { code: 'KeyM', modifiers: ['control', 'shift'] },
    'desktop:linux': { code: 'KeyM', modifiers: ['control', 'shift'] },
  },
}

var KEY_SPECS = [
  {
    // A running local shell command owns Ctrl+C and (with no overlay open)
    // Escape: the kill request is the whole action, the key must not also
    // clear the draft or stop the model turn.
    id: 'shellInterrupt',
    surface: ['textarea', 'window'],
    beforeComposition: true,
    when: (ctx, event, surface) => {
      if (typeof ctx.shellRunning !== 'function' || ctx.shellRunning() !== true) return false
      // Same ownership rule as every other window key: a foreign input or
      // another panel's focus never reaches this panel's shell.
      const mine = surface === 'textarea'
        || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))
      if (!mine) return false
      if (event.key === 'c' && (event.ctrlKey === true || event.metaKey === true)) return true
      return event.key === 'Escape' && ctx.overlay === null
    },
    run: (ctx, event, surface) => {
      event.preventDefault()
      if (surface === 'window' && typeof event.stopPropagation === 'function') event.stopPropagation()
      ctx.shellKill()
    },
  },
  {
    id: 'pickingEscape',
    surface: ['window'],
    when: (ctx, event) => {
      if (!ctx.picking || event.key !== 'Escape') return false
      const node = event.target
      if (node && node.closest && node.closest('.dsh-cli-search')) return false
      return ownsWindow(ctx, event)
    },
    run: (ctx, event) => {
      event.preventDefault()
      ctx.setPicking(false)
    },
  },
  {
    id: 'overlayEscapeWindow',
    surface: ['window'],
    when: (ctx, event) => {
      if (ctx.overlay === null || event.key !== 'Escape') return false
      const input = ctx.inputRef.current
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (input && active === input) return false
      return ownsWindow(ctx, event)
    },
    run: (ctx, event) => {
      event.preventDefault()
      if (!ctx.dispatchOverlayKey(ctx.overlay, event)) ctx.setOverlay(null)
    },
  },
  {
    id: 'lightbox',
    surface: ['textarea', 'window'],
    when: (ctx, event) => ctx.lightbox !== null
      && (event.key === 'Escape' || event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      && ownsWindow(ctx, event),
    run: (ctx, event, surface) => {
      event.preventDefault()
      // The window listener captures before the textarea sees the key; one
      // stop here keeps a single ArrowRight from stepping twice.
      if (surface === 'window' && typeof event.stopPropagation === 'function') event.stopPropagation()
      if (event.key === 'Escape') ctx.closeImage()
      else ctx.stepImage(event.key === 'ArrowLeft' ? -1 : 1)
    },
  },
  {
    id: 'history',
    surface: ['textarea', 'window'],
    beforeComposition: true,
    code: 'KeyR',
    mods: ['ctrl', 'meta'],
    shortcut: HISTORY_SHORTCUT,
    when: (ctx, event, surface) => (event.ctrlKey || event.metaKey) && event.code === 'KeyR'
      && (surface === 'textarea' || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))),
    run: (ctx, event, surface) => {
      event.preventDefault()
      if (surface === 'window') event.stopPropagation()
      ctx.setQuery('')
      ctx.setCursor(0)
      ctx.setOverlay('history')
      const face = ctx.faceRef.current
      if (face && typeof face.loadOlder === 'function') {
        for (let page = 0; page < 6; page += 1) face.loadOlder().catch(() => {})
      }
    },
  },
  {
    id: 'model',
    surface: ['textarea', 'window'],
    beforeComposition: true,
    code: 'KeyP',
    mods: ['alt'],
    shortcut: MODEL_SHORTCUT,
    when: (ctx, event, surface) => event.altKey && (event.code === 'KeyP' || event.key === 'π')
      && (surface === 'textarea' || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))),
    run: (ctx, event, surface) => {
      event.preventDefault()
      if (surface === 'window') event.stopPropagation()
      // Open locally in every panel; the shortcut service still routes through
      // the intent channel when it owns the key outside the textarea.
      ctx.setCursor(typeof ctx.modelCursor === 'function' ? ctx.modelCursor() : 0)
      ctx.setOverlay('model')
    },
  },
  {
    id: 'modeCycle',
    surface: ['textarea', 'window'],
    beforeComposition: true,
    code: 'KeyM',
    mods: ['ctrl', 'shift'],
    shortcut: MODE_SHORTCUT,
    // Ctrl/Cmd+Shift+M: a real chord on every desktop profile, no text input
    // conflict, and it fires inside the composer's textarea like on the page.
    when: (ctx, event, surface) => (event.ctrlKey || event.metaKey) && event.shiftKey === true
      && (event.code === 'KeyM' || event.key === 'M' || event.key === 'm')
      && (surface === 'textarea' || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))),
    run: (ctx, event, surface) => {
      event.preventDefault()
      if (surface === 'window' && typeof event.stopPropagation === 'function') event.stopPropagation()
      const next = typeof ctx.nextMode === 'function' ? ctx.nextMode(ctx.mode) : ctx.mode
      if (typeof ctx.setMode === 'function') ctx.setMode(next)
    },
  },
  {
    id: 'overlayKeys',
    surface: ['textarea'],
    when: (ctx, event) => {
      if (ctx.overlay === null) return false
      const key = overlayKeyId(event)
      if (key === 'Ctrl+S') return false
      return Boolean(OVERLAY_SPECS[ctx.overlay] && OVERLAY_SPECS[ctx.overlay].keys[key])
    },
    run: (ctx, event) => { ctx.dispatchOverlayKey(ctx.overlay, event) },
  },
  {
    id: 'keysOpen',
    surface: ['textarea'],
    when: (ctx, event) => event.key === '?' && !event.altKey && !event.ctrlKey && !event.metaKey
      && ctx.overlay === null && ctx.draft === '',
    run: (ctx, event) => {
      event.preventDefault()
      ctx.setOverlay('keys')
    },
  },
  {
    id: 'turns',
    surface: ['textarea', 'window'],
    code: 'KeyG',
    mods: ['ctrl', 'meta'],
    when: (ctx, event, surface) => (event.ctrlKey || event.metaKey) && event.code === 'KeyG'
      && (surface === 'textarea' || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))),
    run: (ctx, event, surface) => {
      event.preventDefault()
      if (surface === 'window') {
        event.stopPropagation()
        ctx.setOverlay('turns')
      } else {
        ctx.setOverlay(value => (value === 'turns' ? null : 'turns'))
      }
    },
  },
  {
    id: 'todos',
    surface: ['textarea', 'window'],
    code: 'KeyT',
    mods: ['ctrl', 'meta'],
    when: (ctx, event, surface) => (event.ctrlKey || event.metaKey) && event.code === 'KeyT'
      && (surface === 'textarea' || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))),
    run: (ctx, event, surface) => {
      event.preventDefault()
      if (surface === 'window') {
        event.stopPropagation()
        ctx.setOverlay('todos')
      } else {
        ctx.setOverlay(value => (value === 'todos' ? null : 'todos'))
      }
    },
  },
  {
    id: 'expand',
    surface: ['textarea', 'window'],
    code: 'KeyO',
    mods: ['ctrl', 'meta'],
    when: (ctx, event, surface) => (event.ctrlKey || event.metaKey) && event.code === 'KeyO'
      && (surface === 'textarea' || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))),
    run: (ctx, event, surface) => {
      event.preventDefault()
      if (surface === 'window') event.stopPropagation()
      const rows = surface === 'textarea' ? ctx.allRows : (ctx.rowsRef.current || [])
      // Routes to the live mode: three modes hold three independent sets, and
      // the keys are stable rowIds, never painted indices. A tool call folds
      // its output one level down, so both keys are written.
      const scope = ctx.mode === 'cards' ? 'cards' : ctx.mode === 'log' ? 'log' : 'native'
      const keys = expandableIds(rows)
      ctx.setExpanded(previous => {
        const current = previous && previous[scope] instanceof Set ? previous[scope] : new Set()
        // Every fold a row can own: its own body, the native/cards tool body,
        // and the log's result / diff / write folds. Ctrl+O must open them all,
        // not just the body (INFO-14/17/20 and D-73).
        const byId = new Map()
        for (const row of rows || []) {
          if (row && row.rowId !== undefined) byId.set(String(row.rowId), row)
        }
        const foldsOf = key => {
          const row = byId.get(String(key)) || {}
          const out = [String(key), `${key}:out`]
          if (row.tone === 'edit') out.push(`${key}:diff`, `${key}:write`)
          if (row.tone === 'output' || row.tone === 'error') out.push(`${key}:res0`)
          return out
        }
        const anyOpen = keys.some(key => foldsOf(key).some(name => current.has(name)))
        const next = new Set(current)
        for (const key of keys) {
          for (const name of foldsOf(key)) {
            next.delete(name)
            if (!anyOpen) next.add(name)
          }
        }
        return { ...previous, [scope]: next }
      })
    },
  },
  {
    id: 'stash',
    surface: ['textarea'],
    code: 'KeyS',
    mods: ['ctrl', 'meta'],
    when: (ctx, event) => (event.ctrlKey || event.metaKey) && event.code === 'KeyS',
    run: (ctx, event) => {
      event.preventDefault()
      const stash = ctx.stashFor(`${ctx.paneKey}:${ctx.sessionId}`)
      if (ctx.draft.trim() !== '') {
        stash.push(ctx.draft)
        ctx.setDraft('')
        ctx.setNotice(`${ctx.t('input.stashed')} ${stash.length}`)
      } else if (stash.length > 0) {
        ctx.setDraft(stash.pop())
        ctx.setNotice(ctx.t('input.restored'))
      } else {
        ctx.setNotice(ctx.t('input.stashEmpty'))
      }
    },
  },
  {
    id: 'clearView',
    surface: ['textarea', 'window'],
    code: 'KeyL',
    mods: ['ctrl', 'meta'],
    when: (ctx, event, surface) => (event.ctrlKey || event.metaKey) && event.code === 'KeyL'
      && (surface === 'textarea' || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))),
    run: (ctx, event, surface) => {
      event.preventDefault()
      if (surface === 'window') {
        event.stopPropagation()
        ctx.setViewCleared(true)
        return
      }
      ctx.setViewCleared(true)
      ctx.setLocal([])
      ctx.setExpanded({})
    },
  },
  {
    id: 'clearDraft',
    surface: ['textarea'],
    code: 'KeyC',
    mods: ['ctrl', 'meta'],
    when: (ctx, event) => (event.ctrlKey || event.metaKey) && event.code === 'KeyC'
      && String(event.target && event.target.value || '') !== '',
    run: (ctx, event) => {
      event.preventDefault()
      ctx.setDraft('')
    },
  },
  {
    id: 'vim',
    surface: ['textarea'],
    when: (ctx, event) => ctx.vim && ctx.overlay === null
      && (event.key === 'Escape'
        || (ctx.vimNormal && ['i', 'a', 'h', 'l', '0', '$', 'x'].includes(event.key))),
    run: (ctx, event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        ctx.setVimNormal(true)
        return
      }
      const node = event.currentTarget
      const start = node.selectionStart
      const value = node.value
      if (event.key === 'i') { event.preventDefault(); ctx.setVimNormal(false); return }
      if (event.key === 'a') {
        event.preventDefault()
        ctx.setVimNormal(false)
        node.setSelectionRange(Math.min(value.length, start + 1), Math.min(value.length, start + 1))
        return
      }
      if (event.key === 'h') { event.preventDefault(); node.setSelectionRange(Math.max(0, start - 1), Math.max(0, start - 1)); return }
      if (event.key === 'l') { event.preventDefault(); node.setSelectionRange(Math.min(value.length, start + 1), Math.min(value.length, start + 1)); return }
      if (event.key === '0') { event.preventDefault(); node.setSelectionRange(0, 0); return }
      if (event.key === '$') { event.preventDefault(); node.setSelectionRange(value.length, value.length); return }
      if (event.key === 'x') {
        event.preventDefault()
        if (start < value.length) {
          const next = value.slice(0, start) + value.slice(start + 1)
          ctx.setDraft(next)
          node.setSelectionRange(start, start)
        }
      }
    },
  },
  {
    id: 'historyWalk',
    surface: ['textarea'],
    when: (ctx, event) => {
      if (ctx.overlay !== null) return false
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false
      if (ctx.historyFor(ctx.sessionId).length === 0) return false
      const node = event.currentTarget && typeof event.currentTarget.value === 'string'
        ? event.currentTarget
        : ctx.inputRef && ctx.inputRef.current
      const value = node && typeof node.value === 'string' ? node.value : String(ctx.draft ?? '')
      const start = node && Number.isInteger(node.selectionStart) ? node.selectionStart : value.length
      const end = node && Number.isInteger(node.selectionEnd) ? node.selectionEnd : start
      if (start !== end) return false
      return event.key === 'ArrowUp' ? start === 0 : end === value.length
    },
    run: (ctx, event) => {
      event.preventDefault()
      // Entering the history must not destroy what the user was typing:
      // keep it aside and put it back when they walk past the newest entry.
      if (event.key === 'ArrowUp' && ctx.historyWalk.current < 0) ctx.historyDraft.current = ctx.draft
      const length = ctx.historyFor(ctx.sessionId).length
      const next = event.key === 'ArrowUp'
        ? Math.min(length - 1, ctx.historyWalk.current + 1)
        : Math.max(-1, ctx.historyWalk.current - 1)
      ctx.historyWalk.current = next
      const value = next < 0 ? ctx.historyDraft.current : ctx.historyFor(ctx.sessionId)[length - 1 - next]
      ctx.setDraft(value)
      // Keep the cursor at the edge the same key expects, so another ArrowUp/
      // ArrowDown continues the walk instead of moving inside the recalled text.
      const node = event.currentTarget && typeof event.currentTarget.setSelectionRange === 'function'
        ? event.currentTarget
        : ctx.inputRef && ctx.inputRef.current
      if (node && typeof node.setSelectionRange === 'function') {
        const position = event.key === 'ArrowUp' ? 0 : String(value || '').length
        const place = () => { try { node.setSelectionRange(position, position) } catch { /* closed */ } }
        place()
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(place)
      }
    },
  },
  {
    id: 'tab',
    surface: ['textarea'],
    when: (ctx, event) => event.key === 'Tab',
    run: (ctx, event) => {
      event.preventDefault()
      if (ctx.overlay !== 'commands') return
      const command = ctx.commands.filter(item => ctx.query === '' || item.name.startsWith(ctx.query)).at(ctx.cursor)
      const skill = ctx.skills.find(item => ctx.query !== '' && item.name.startsWith(ctx.query))
      const next = command !== undefined
        ? `/${command.name} `
        : skill !== undefined ? `${ctx.t('skill.prefix')}${skill.name}` : ''
      if (next !== '') {
        ctx.setDraft(next)
        ctx.setOverlay(null)
        ctx.setQuery('')
      }
    },
  },
  {
    id: 'queueNow',
    surface: ['textarea', 'window'],
    when: (ctx, event, surface) => event.key === 'Enter' && (event.ctrlKey || event.metaKey)
      && (surface === 'textarea'
        || (event.target !== ctx.inputRef.current && ownsWindow(ctx, event))),
    run: (ctx, event) => {
      event.preventDefault()
      event.stopPropagation()
      ctx.sendQueuedNow()
    },
  },
  {
    id: 'enter',
    surface: ['textarea'],
    when: (ctx, event) => {
      if (event.key !== 'Enter' || event.shiftKey) return false
      // A held key or a duplicate keydown must not enqueue the same line twice.
      if (event.repeat === true) return false
      if (event.nativeEvent && event.nativeEvent.isComposing) return false
      // P0: `send` is the default — only an explicit `newline` switches it off,
      // so a missing/unreadable settings snapshot can never eat Enter.
      try { return settingsValues()['input.enterBehavior'] !== 'newline' } catch { return true }
    },
    run: (ctx, event) => {
      const node = event.currentTarget
      const value = node && typeof node.value === 'string' ? node.value : ctx.draft
      const start = node && typeof node.selectionStart === 'number' ? node.selectionStart : value.length
      const end = node && typeof node.selectionEnd === 'number' ? node.selectionEnd : start
      if (start === end && start > 0 && value.charAt(start - 1) === '\\') {
        // `\\` + Enter is the terminal newline: drop the backslash and break the
        // line instead of sending. Shift+Enter keeps working as before.
        event.preventDefault()
        const next = `${value.slice(0, start - 1)}\n${value.slice(start)}`
        ctx.setDraft(next)
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            try { node.setSelectionRange(start, start) } catch { /* detached */ }
          })
        }
        return
      }
      event.preventDefault()
      ctx.submit()
    },
  },
  {
    id: 'escape',
    surface: ['textarea'],
    when: (ctx, event) => event.key === 'Escape' && ctx.overlay === null,
    run: (ctx, event) => {
      event.preventDefault()
      const now = Date.now()
      if (now - ctx.lastEscapeRef.current < 500) {
        ctx.lastEscapeRef.current = 0
        if (ctx.runningNow()) {
          // Double Escape stops the running turn, like the CLI habit.
          const face = ctx.faceRef.current
          if (face && typeof face.cancel === 'function') face.cancel().catch(() => {})
        } else {
          // Idle: only the second press clears the draft.
          ctx.setDraft('')
          ctx.setNotice('')
        }
        return
      }
      // A single Escape only arms the 500 ms window in Claude Code; it must
      // not eat the draft.
      ctx.lastEscapeRef.current = now
    },
  },
]

// Registry exit for Node tests. The live panel builds its contexts per render;
// this exposes the tables themselves (ids, labels, projections, runners).
    function hudSnapshot(face, entries, summary, t, tools) {
      const describeModel = tools && typeof tools.describeModel === 'function' ? tools.describeModel : () => '—'
      const projectionOf = tools && typeof tools.projectionOf === 'function' ? tools.projectionOf : () => undefined
      const shortNumber = tools && typeof tools.shortNumber === 'function' ? tools.shortNumber : value => (value === undefined || value === null ? '' : String(value))
          const segments = []
          /** Auxiliary readouts (tokens, cache, context) go to the right edge. */
          const meter = []
          const model = describeModel(face)
          if (model !== '—') segments.push(model)
          if (summary && summary.cwd) segments.push(summary.cwd.split('/').slice(-2).join('/'))
          let turns = 0
          for (const entry of entries) {
            if (entry && entry.type === 'event' && entry.event && entry.event.type === 'turn/start') turns += 1
          }
          let steps = 0
          for (const entry of entries) {
            if (entry && entry.type === 'event' && entry.event && entry.event.type === 'step/start') steps += 1
          }
          segments.push(`${t('hud.turns')} ${turns} / ${steps} ${t('hud.steps')}`)
          const preset = projectionOf(face, 'permissionPreset')
          if (preset) {
            const effort = preset.reasoningEffort || preset.effort || preset.reasoning
            segments.push(effort ? `${String(preset.preset || preset.id || preset)} · ${t('hud.effort')} ${effort}` : String(preset.preset || preset.id || preset))
          }
          try {
            const snapshot = face.getSnapshot()
            const rawPending = snapshot ? snapshot.pendingSubmissions : 0
            const pending = Array.isArray(rawPending) ? rawPending.length : typeof rawPending === 'number' ? rawPending : 0
            const sub = snapshot && snapshot.subagent
            if (sub && sub !== null && sub !== false) {
              const label = typeof sub === 'string' ? sub : String(sub.state || sub.status || sub.name || 'active')
            }
          } catch {
            // Snapshot may be unavailable while opening.
          }
          const plan = projectionOf(face, 'plan')
          if (plan && (plan.active === true || plan.pending === true)) segments.push(t('hud.plan'))
          const usage = projectionOf(face, 'tokenUsage') || projectionOf(face, 'tokenMeter')
            || projectionOf(face, 'usage') || projectionOf(face, 'sessionStats')
          if (usage && typeof usage === 'object') {
            const total = shortNumber(usage.totalTokens || usage.outputTokens)
            if (total !== '') meter.push(`${t('hud.tokens')} ${total}`)
            if (typeof usage.cacheReadTokens === 'number' && usage.cacheReadTokens > 0) {
              meter.push(`${t('hud.cache')} ${shortNumber(usage.cacheReadTokens)}`)
            }
          }
          const pressure = projectionOf(face, 'contextPressure') || projectionOf(face, 'context')
          if (pressure && typeof pressure === 'object') {
            const windowTokens = Number(pressure.contextWindow)
            const used = Number(pressure.projectedTokens ?? pressure.pressureTokens)
            if (Number.isFinite(windowTokens) && windowTokens > 0 && Number.isFinite(used)) {
              const percent = Math.round((used / windowTokens) * 100)
              meter.push(percent >= 85 ? `${percent}% ⚠ /compact` : `${percent}%`)
            }
          }
          // Composer stats. Each group mirrors the native composer's own
          // formula; a value that cannot be derived stays null (the pill is
          // then omitted) instead of showing a made-up number.
          let totalTokens = null
          if (usage && typeof usage === 'object') {
            const buckets = ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
            if (buckets.some(key => typeof usage[key] === 'number')) {
              totalTokens = buckets.reduce((sum, key) => sum + (Number(usage[key]) || 0), 0)
            } else if (typeof usage.totalTokens === 'number') {
              totalTokens = usage.totalTokens
            }
          }
          // cache hit = cacheRead / (uncachedInput + cacheRead + cacheWrite),
          // the same billing buckets the native stats pill divides.
          let cacheHit = null
          if (usage && typeof usage === 'object') {
            const read = Number(usage.cacheReadTokens)
            const billed = Number(usage.uncachedInputTokens) + Number(usage.cacheReadTokens) + Number(usage.cacheWriteTokens)
            if (Number.isFinite(read) && Number.isFinite(billed) && billed > 0) cacheHit = Math.min(1, read / billed)
          }
          let contextPercent = null
          if (pressure && typeof pressure === 'object') {
            const windowTokens = Number(pressure.contextWindow)
            const used = Number(pressure.projectedTokens ?? pressure.pressureTokens)
            if (Number.isFinite(windowTokens) && windowTokens > 0 && Number.isFinite(used)) {
              contextPercent = Math.round((used / windowTokens) * 100)
            }
          }
          // tok/s over a sliding window of the last three completed steps:
          // each step contributes outputTokens / (assistant message time -
          // first streamed chunk). Without a streamed chunk the step start is
          // the anchor and the whole figure is marked as an estimate (`≈`).
          // The server never sends a rate, so this is the only honest source.
          let tps = null
          let tpsEstimated = false
          {
            const windows = []
            let stepStart = null
            let firstChunk = null
            let output = null
            let doneAt = null
            for (const entry of entries) {
              const event = entry && (entry.type === 'event' || entry.type === 'transient') ? entry.event : null
              if (!event) continue
              const time = typeof event.time === 'number' ? event.time : null
              if (event.type === 'step/start') { stepStart = time; firstChunk = null; output = null; doneAt = null; continue }
              if (time === null) continue
              const delta = entry.type === 'transient' || /delta|chunk|stream/.test(String(event.type))
              if (delta && firstChunk === null) firstChunk = time
              if (event.type === 'assistant/message') {
                const raw = event.data && event.data.usage && event.data.usage.outputTokens
                if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) { output = raw; doneAt = time }
                const from = firstChunk !== null ? firstChunk : stepStart
                if (output !== null && doneAt !== null && from !== null && doneAt > from) {
                  windows.push({ output, ms: doneAt - from, estimated: firstChunk === null })
                  if (windows.length > 3) windows.shift()
                }
              }
            }
            if (windows.length > 0) {
              const tokensOut = windows.reduce((sum, item) => sum + item.output, 0)
              const elapsed = windows.reduce((sum, item) => sum + item.ms, 0)
              if (elapsed > 0) {
                tps = tokensOut / (elapsed / 1000)
                tpsEstimated = windows[windows.length - 1].estimated === true
              }
            }
          }
      return {
        left: segments.filter(Boolean),
        right: meter.filter(Boolean),
        stats: { turns, steps, tps, tpsEstimated, totalTokens, cacheHit, contextPercent },
      }
    }

    function createMarkdownCache() {
      const values = new Map()
      let hits = 0
      let misses = 0
      return {
        render(key, make) {
          if (values.has(key)) { hits += 1; return values.get(key) }
          misses += 1
          const value = make()
          values.set(key, value)
          if (values.size > 200) values.delete(values.keys().next().value)
          return value
        },
        get hits() { return hits },
        get misses() { return misses },
        clear() { values.clear(); hits = 0; misses = 0 },
      }
    }

    function createAliveGate() {
      let alive = true
      const controllers = new Set()
      return {
        get alive() { return alive },
        isAlive: () => alive,
        guard(fn) { if (alive) fn(); return alive },
        track(controller) { if (controller) controllers.add(controller); return controller },
        done(controller) { controllers.delete(controller) },
        signal() {
          if (typeof AbortController !== 'function') return undefined
          const controller = new AbortController()
          controllers.add(controller)
          return controller.signal
        },
        dispose() {
          alive = false
          for (const controller of controllers) {
            try { controller.abort() } catch { /* already gone */ }
          }
          controllers.clear()
        },
      }
    }

var REGISTRY = {
  modes: MODES,
  modeOrder: MODE_ORDER,
  defaultMode: DEFAULT_MODE,
  normalizeMode,
  nextMode,
  commands: COMMAND_SPECS,
  helpGroups: HELP_GROUPS,
  formatHelp,
  overlays: OVERLAY_SPECS,
  overlayIds: Object.keys(OVERLAY_SPECS),
  overlayTitleFor,
  overlayBodyFor,
  overlayKeyId,
  keySheet: KEY_SHEET,
  keys: KEY_SPECS,
  dispatchKeys,
  ownsWindow,
  isVisibleEditable,
  shouldShowScrollButton,
  scrollerOf,
  rowKeys,
  expandableKeys,
  expandableIds,
  writeScrollTop,
  createNodeBinder,
  stripSystemReminders,
  followBottom,
  pruneScrollStore,
  activityText,
  restoredScrollTop,
  referencedImageIds,
  referencedPasteIds,
  referencedImages,
  createPasteStash,
  createAliveGate,
  createMarkdownCache,
  hudSnapshot,
}
if (typeof globalThis !== 'undefined') globalThis.__DSH_CLI_REGISTRY__ = REGISTRY

// Dual exit: Node gets the same object the factory closes over.
if (typeof module !== 'undefined' && module.exports) module.exports = CORE
if (typeof globalThis !== 'undefined') globalThis.__DSH_CLI_CORE__ = CORE

// The same duplicate evaluation must not register the panel twice.
if (typeof window !== 'undefined' && window.__ModuleLoader__ && window.__DSH_CLI_PANEL_REGISTERED__ !== true) {
  window.__DSH_CLI_PANEL_REGISTERED__ = true
  window.__ModuleLoader__.load({
  id: 'dsh-cli-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    /** Kit props of the main slot entry, reused by the embedded host Conversation. */
    const EMBED_KIT = typeof React.createContext === 'function'
      ? React.createContext(null)
      : { Provider: props => props.children, Consumer: () => null }
    /** Read the kit; the Node test doubles ship no context runtime. */
    const readEmbedKit = () => {
      if (typeof React.useContext !== 'function') return null
      try { return React.useContext(EMBED_KIT) } catch { return null }
    }

    // Same function objects as CORE, not a second definition.
    const {
      asText, describeEnd, clip, previewArguments, editSummaryOf, rowsOfEntry,
      isUserAuthored, trimPromptHistory, readPromptHistory, writePromptHistory,
      buildRows, buildNativeRows, buildCardRows, buildLogRows, focusRows, groupRows, shortNumber, ansiSegments, stripAnsi,
      linkify, markdownBlocks, loadHostUi, createHostMarkdown, hostMarkdownProps, toolLabelOf, toolVariantOf, toolTitleKeyOf, toolArgsOf,
      toolSummaryOf, toolFieldsOf, toolBlocksOf, toolResultSummaryOf,
      logArgsOf, logToolLine, logResultOf, tokenShort,
    } = CORE

    /** Optional Host UI accelerator; `null` keeps the hand-written renderer. */
    const HOST_UI = loadHostUi(require)
    /** The renderer wrapper, built once from the Host component. */
    const HostMarkdown = HOST_UI === null ? null : createHostMarkdown(React, h, HOST_UI.MarkdownText)

    /** Set by `apply`: the right-panel entry points and the Session in view. */
    const OPEN = { url: null, file: null, html: null }
    const CURRENT = { sessionId: null, cwd: null }
    /** Set right before the CLI panel unmounts for the rightbar handover; the
     *  next mount consumes it once, so the reader learns where the file went. */
    const RIGHTBAR_NOTICE = { pending: null }
    /** BUG1: one handover at a time. A newer handover clears the pending
     *  reveals and bumps the generation, so a stale timer can never push the
     *  previous session's resource into the sidebar. */
    const RIGHTBAR_REVEAL = { gen: 0, handles: [] }

    function cancelRightbarReveal() {
      for (const handle of RIGHTBAR_REVEAL.handles) clearTimeout(handle)
      RIGHTBAR_REVEAL.handles = []
    }

    function scheduleRightbarReveal(reveal) {
      RIGHTBAR_REVEAL.gen += 1
      const gen = RIGHTBAR_REVEAL.gen
      cancelRightbarReveal()
      for (const delay of [500, 1500]) {
        const handle = setTimeout(() => {
          if (gen !== RIGHTBAR_REVEAL.gen) return
          reveal()
        }, delay)
        RIGHTBAR_REVEAL.handles.push(handle)
      }
    }
    /** Set by `apply`: the `/sidebar` switch controller (null before apply). */
    let SIDEBAR_CTRL = null
    /** The Session a CLI panel shows; the optional sidebar list highlights it. */
    const VIEWER = { sessionId: null, listeners: new Set() }
    function publishViewer(id) {
      const next = typeof id === 'string' && id !== '' ? id : null
      if (VIEWER.sessionId === next) return
      VIEWER.sessionId = next
      for (const listener of [...VIEWER.listeners]) {
        try { listener() } catch { /* one listener must not stop the rest */ }
      }
    }

    const NS = 'dsh-cli'
    /** Single source of the displayed build marker. */
    const VERSION = '1.0.82'

    // ---------------------------------------------------------------------- css

    const CSS = `
/* The column above the view decides its height; this rule only makes the host
   a flex item that fills it. The JS measurement in CliView stays as a
   fallback and is applied as max-height, so CSS keeps priority. */
.dsh-cli-view-host { display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; height: 100%;
  max-height: 100%; overflow: hidden;
  /* The host window is translucent; this wrapper must paint an opaque surface
     or the desktop material shows through as a grey veil. */
  background: var(--dsw-alias-bg-base, #ffffff); }
.dsh-cli-view-host > .dsh-cli-root { flex: 1 1 auto; min-height: 0; height: auto; }
/* Panel metrics and light-theme surface palette. The pane chrome wraps
   .dsh-cli-root, so the two containers that own it seed the same block and the
   chrome inherits from them. Host tokens win where their shipped light value is
   identical (--dsw-alias-bg-base = #fff); the other chrome greys have no exact
   host token in the shipped light theme, so the panel variable keeps the
   measured value. This block is the single place a theme overrides. */
.dsh-cli-root, .dsh-cli-panes, .dsh-cli-view-host {
  --dcli-fs: 12.5px;
  --dcli-ui-font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --dcli-lh: 1.6;
  --dcli-row-gap: 0px;
  --dcli-pad-x: 10px;
  --dcli-card-pad: 6px 10px;
  --dcli-radius: 8px;
  /* No chat-column cap: the transcript is as wide as the pane it lives in. */
  /* One self-growth cap for the textarea: CSS max-height and the JS clamp both
     read this value, so there is exactly one number to change. */
  --dcli-input-max: 168px;
  /* Live height of the composer, written by the panel's ResizeObserver; the
     transcript reserves it so the last rows can scroll above the input. */
  --dcli-composer-h: 96px;
  /* S11b: our version/mode row is the CLI's bottom-most line; the host
     statistics dock keeps its natural flow on the same row (never moved with
     transform/fixed: its composer seat is a fixed containing block). */
  --dcli-statline-h: 22px;
  --dcli-surface: var(--dsw-alias-bg-base, #ffffff);
  --dcli-surface-2: #f6f7f9;
  --dcli-surface-raised: #fafbfc;
  --dcli-border: #e3e6ea;
  --dcli-border-strong: #dfe3e8;
  --dcli-muted: #6b7280;
  --dcli-ink: #1d2126;
  --dcli-ink-soft: #4b5563;
  --dcli-subtle: #9aa3b2;
  --dcli-hover: #f3f4f6;
  --dcli-shadow-1: rgba(16, 24, 40, 0.06);
  --dcli-shadow-2: rgba(16, 24, 40, 0.12);
  --dcli-shadow-3: rgba(16, 24, 40, 0.05);
  /* Native surface values measured from the host chat in the isolated
     instance; each one prefers the host token when the host defines it. */
  --dcli-bubble: var(--dsw-alias-bg-brand-light, #EDF3FE);
  --dcli-code-bg: var(--dsw-alias-markdown-code-block, #F9FAFB);
  --dcli-code-inline: var(--dsw-alias-markdown-inline-code, #FAFAFA);
  --dcli-rule: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.1));
  /* Density knobs kept with their previous computed values. */
  --dsh-cli-flow-pad: 0 var(--dcli-pad-x) 12px;
  --dsh-cli-row-gap: var(--dcli-row-gap);
}
/* Three regions, exactly: top chrome (auto), content (the only flexible row)
   and the composer, which is painted over the content instead of being a grid
   row: growing the input or opening an overlay can never change the height of
   the transcript viewport. Overlays live in .dsh-cli-layer (absolute). */
.dsh-cli-root { position: relative; height: 100%; min-height: 0; display: grid;
  grid-template-rows: auto minmax(0, 1fr); overflow: hidden;
  background: var(--dcli-surface); color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--dcli-fs); line-height: var(--dcli-lh); -webkit-font-smoothing: antialiased; }
.dsh-cli-top { grid-row: 1; min-width: 0; flex: none; }
.dsh-cli-content { grid-row: 2; position: relative; min-height: 0; overflow: hidden; }
/* Composer surface: a floating card like the native one (measured radius 28 /
   ring shadow; 20 here because the panel is narrower than a chat column). It
   is painted over the content, so its height never moves the transcript. */
/* The composer is a quiet light bottom sheet, not a second white card: the
   typed line itself is the white card (see .dsh-cli-input), so the controls and
   the status strip sit on a faint gradient under one hairline. Both mixes are
   derived from the theme's own surface and ink tokens, never a hard white, so a
   dark theme gets its own two values from the same rule. */
.dsh-cli-composer { position: absolute; left: 10px; right: 10px;
  bottom: calc(8px + var(--dcli-statline-h, 22px) + 8px); z-index: 10;
  display: flex; flex-direction: column; min-width: 0;
  /* Keep an opaque background-color: the host window is a translucent vibrancy
     material, so a gradient shorthand leaves backgroundColor transparent and the
     desktop shows through as a grey veil. The image paints the same two values. */
  background-color: var(--dsw-alias-bg-base, #ffffff);
  background-image: linear-gradient(180deg,
    color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 97%, var(--dsw-alias-label-primary, #0f1115)),
    color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) 93%, var(--dsw-alias-label-primary, #0f1115)));
  border-top: 1px solid var(--dsw-alias-border-l1);
  border-radius: 14px; padding: 8px 6px 2px;
  box-shadow: 0 0 0 0.5px var(--dcli-rule), 0 6px 18px rgba(0, 0, 0, 0.05); }
/* Row 1: attachment, permission chip, model chip. Metrics are the host
   composer's own measured ones (13px/20 chips, 28px tall, 14px glyphs); the
   mode labels live on the status line, so this row holds only these three. */
.dsh-cli-cbar { display: flex; align-items: center; gap: 8px; height: 28px; box-sizing: border-box;
  padding: 0 4px; min-width: 0; }
/* The host composer's own + button, measured: 28x28 circle, 999px radius, the
   selector fill, 14px primary glyph. It opens the same command menu that the
   slash key does. */
.dsh-cli-cadd { flex: none; width: 28px; height: 28px; padding: 0; border: 0;
  border-radius: 999px; background: var(--dsw-specific-selector, #f5f6f7);
  color: var(--dsw-alias-label-primary); display: inline-flex; align-items: center;
  justify-content: center; cursor: pointer; }
.dsh-cli-cadd svg { width: 14px; height: 14px; }
.dsh-cli-cadd:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06)); }
/* Host chip metrics, measured on the native composer: 28px tall, 13px/20 type,
   0 4px 0 8px padding, 8px radius, transparent and borderless. The contrast is
   lowered by COLOUR (secondary ink), never by shrinking the type below the
   host's; only our own mode labels are quieter than this. */
.dsh-cli-cchip { display: inline-flex; align-items: center; gap: 4px; height: 28px;
  max-width: 62%; padding: 0 4px 0 8px; border: 0; border-radius: 8px; background: none;
  color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 13px; line-height: 20px; font-weight: 400;
  cursor: pointer; white-space: nowrap; }
.dsh-cli-cperm { max-width: 220px; }
.dsh-cli-cmodel { max-width: 360px; }
.dsh-cli-cperm .dsh-cli-cchip-label { font-weight: 500; }
.dsh-cli-cchip:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
  color: var(--dsw-alias-label-primary); }
.dsh-cli-cchip:hover .dsh-cli-cchip-label { color: inherit; }
.dsh-cli-cchip svg { flex: none; width: 14px; height: 14px; }
.dsh-cli-cchip-label { overflow: hidden; text-overflow: ellipsis; }
/* The model name is a setting, not the headline: secondary like the permission
   chip, never the primary ink the typed message uses. */
.dsh-cli-cmodel .dsh-cli-cchip-label { color: var(--dsw-alias-label-secondary); }
.dsh-cli-cspacer { flex: 1 1 auto; min-width: 4px; }
/* Row 2: the status strip. Fixed height: it never grows with its content. */
/* N6: version + mode switch sit on the same visual row as the host statistics
   dock (which stays in the embedded composer at the bottom of the flow area).
   This is our own element, so moving it is free; the host nodes are untouched. */
/* S11: the classic v1 composer preset (1.0.26 df70287) restores appearance and
   layout only. Statistics keep using the host dock; the in-card line carries
   the version + mode switch and draws no statistics of its own. */
[data-composer="v1"] .dsh-cli-composer { border-top: 0; border-radius: 28px; padding: 8px 0 0;
  background: var(--dcli-surface); background-image: none;
  box-shadow: 0 0 0 0.5px var(--dcli-rule), 0 4px 16px rgba(0, 0, 0, 0.03); }
[data-composer="v1"] .dsh-cli-cbar { height: 36px; gap: 4px; padding: 0 10px 2px; }
[data-composer="v1"] .dsh-cli-cadd { border-radius: 50%; background: var(--dsw-alias-bg-module-platform, #f5f6f7); }
[data-composer="v1"] .dsh-cli-input { margin: 0; padding: 2px 14px 4px; border: 0; border-radius: 0;
  background: transparent; box-shadow: none; }
[data-composer="v1"] .dsh-cli-input textarea { font-size: 12.5px; }
/* Running work (subagents / background jobs / live shell) sits between the
   permission chip and the model chip. The Host's own subagent catalog is a
   slot entry (conversation.session.header.actions, id subagent-catalog), not a
   factory, and renderSlot only permits 'root' for other slots, so it cannot be
   referenced here: this chip is deliberately drawn by the panel from the
   sessions/jobs services. */
.dsh-cli-runwrap { position: relative; flex: none; display: inline-flex; align-items: center; }
.dsh-cli-runchip { display: inline-flex; align-items: center; gap: 5px; height: 28px; max-width: 260px;
  padding: 0 6px; border: 0; border-radius: 8px; background: none; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; white-space: nowrap; }
.dsh-cli-runchip:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
  color: var(--dsw-alias-label-primary); }
.dsh-cli-rundot { flex: none; width: 7px; height: 7px; border-radius: 50%;
  background: var(--dsw-alias-label-tertiary, #81858c); }
.dsh-cli-rundot.is-live { background: var(--dsw-alias-state-success-primary, #16a34a); }
.dsh-cli-runpop { position: absolute; left: 0; bottom: calc(100% + 6px); z-index: 30;
  width: min(420px, calc(100vw - 16px)); display: flex; flex-direction: column;
  max-height: min(60vh, 420px); padding: 0; border-radius: 12px; overflow: hidden;
  border: 1px solid var(--dcli-border-strong); background: var(--dcli-surface);
  box-shadow: 0 8px 24px var(--dcli-shadow-2); }
.dsh-cli-runpop.is-below { bottom: auto; top: calc(100% + 6px); }
.dsh-cli-runhead { flex: none; display: flex; align-items: center; justify-content: space-between;
  padding: 2px 4px 2px 10px; border-bottom: 1px solid var(--dcli-border); }
.dsh-cli-runhead-title { color: var(--dcli-muted); }
.dsh-cli-runclose { width: 28px; height: 28px; display: inline-flex; align-items: center;
  justify-content: center; border: 0; border-radius: 6px; background: none; color: inherit;
  font: inherit; cursor: pointer; }
.dsh-cli-runclose:hover { background: var(--dsw-alias-bg-layer-1, #f5f6f8); }
.dsh-cli-runlist { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px 6px; }
.dsh-cli-runfoot { flex: none; padding: 3px 10px 5px; color: var(--dcli-muted); font-size: 11px; }
.dsh-cli-runrow { display: flex; align-items: center; gap: 8px; padding: 3px 6px; border-radius: 6px; cursor: pointer; }
.dsh-cli-runrow:hover { background: var(--dsw-alias-bg-layer-1, #f5f6f8); }
.dsh-cli-runmain { flex: 1 1 auto; min-width: 0; }
.dsh-cli-runlabel { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-runsub { font-size: 11px; color: var(--dcli-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-runtok { flex: none; font-size: 11px; color: var(--dcli-muted); font-variant-numeric: tabular-nums; }
.dsh-cli-runempty { padding: 4px 6px; color: var(--dcli-muted); }
.dsh-cli-statline { position: absolute; left: 10px; right: 10px; height: var(--dcli-statline-h, 22px);
  display: flex; align-items: center; justify-content: flex-end; pointer-events: none; z-index: 11;
  bottom: 8px; }
.dsh-cli-statline .dsh-cli-stats { pointer-events: auto; flex: 0 0 auto; justify-content: flex-end;
  padding: 0 8px; border-radius: 6px; background: var(--dcli-surface); }
.dsh-cli-stats { display: flex; align-items: center; gap: 8px; height: 22px; box-sizing: border-box;
  padding: 0 4px; font-size: 11px; line-height: 18px;
  color: var(--dsw-alias-label-tertiary, #81858c); white-space: nowrap; overflow: hidden; }
/* One dot between the groups, so the strip reads as a single quiet sentence. */
  border-radius: 8px; font: inherit; color: inherit; font-variant-numeric: tabular-nums;
  min-width: 0; overflow: hidden; }
.dsh-cli-layer { position: absolute; inset: 0; z-index: 20; pointer-events: none; }
/* The session picker is a full-height list, not the three-region layout. */
.dsh-cli-picker { display: flex; flex-direction: column; }
.dsh-cli-picker > .dsh-cli-pick { flex: 1 1 auto; min-height: 0; }
.dsh-cli-bar-model { max-width: 18ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0.85; }
/* Option B: every pane owns a single-line bar pinned to its own top edge. */
.dsh-cli-bar { display: flex; align-items: center; gap: 6px; padding: 0 var(--dcli-pad-x); min-width: 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary);
  font-size: 11.5px; flex: 0 0 34px; height: 34px; flex-wrap: nowrap; overflow: hidden; white-space: nowrap; }
.dsh-cli-bar > b { flex: 1 1 auto; min-width: 4ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-bar > span { flex: 0 0 auto; white-space: nowrap; }
.dsh-cli-bar-cwd { flex: 0 1 auto; min-width: 0; max-width: 24ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-bar button { flex: 0 0 auto; white-space: nowrap; margin-left: auto; background: none;
  border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font: inherit;
  font-size: 11px; padding: 1px 8px; border-radius: 4px; cursor: pointer; }
.dsh-cli-tabs { display: flex; gap: 2px; align-items: center; flex: none; flex-wrap: nowrap;
  padding: 2px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1);
  overflow: hidden; overflow-x: auto; }
.dsh-cli-bar b { color: var(--dsw-alias-label-primary); font-weight: 500; }
.dsh-cli-bar button:hover { border-color: var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); }
.dsh-cli-tab { display: inline-flex; align-items: center; border-radius: 4px; max-width: 200px; }
.dsh-cli-tab.active { background: var(--dsw-alias-bg-layer-2); }
.dsh-cli-tab-label { background: none; border: 0; font: inherit; font-size: 11px; color: var(--dsw-alias-label-secondary);
  padding: 1px 6px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dsh-cli-tab.active .dsh-cli-tab-label { color: var(--dsw-alias-label-primary); }
.dsh-cli-pane-head { display: flex; align-items: flex-end; gap: 2px; padding: 0 64px 0 8px; margin-top: -2px; background: var(--dcli-surface-raised); border-radius: 6px 6px 0 0; border-bottom: 1px solid var(--dsw-alias-border-l1); position: relative; }
/* L5/L7: a protruding tab strip. The strip is the only horizontally scrollable
   region; a fade mask marks the cut edge, and the active tab is scrolled into
   view by the render below. */
.dsh-cli-pane-tabs { display: flex; align-items: flex-end; gap: 2px; min-width: 0; flex: 1 1 auto; margin-top: -2px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none;
  -ms-overflow-style: none; mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); }
.dsh-cli-pane-tabs::-webkit-scrollbar { display: none; height: 0; }
/* L5: tabs protrude from the pane top: flush with the top edge, only the two
   top corners rounded, open bottom sharing the content edge. Unselected tabs
   sit 2px lower and read dimmer; the active one is pure white and overlaps the
   content hairline (z-index). */
.dsh-cli-pane-tab { display: inline-flex; align-items: center; gap: 6px; max-width: 200px; flex: 0 0 auto; padding: 5px 10px 4px; border: 1px solid transparent; border-bottom: none; border-radius: 9px 9px 0 0; font-size: 12px; color: var(--dcli-muted); cursor: pointer; white-space: nowrap; overflow: hidden; transform: translateY(2px); background: color-mix(in srgb, var(--dcli-surface) 55%, transparent); }
.dsh-cli-pane-tab.active { background: #fff; border-color: var(--dcli-border); border-bottom-color: transparent; color: var(--dcli-ink); font-weight: 500; position: relative; z-index: 2; transform: none; box-shadow: 0 -2px 6px rgba(0, 0, 0, 0.05); }
.dsh-cli-pane-tab-label { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dsh-cli-pane-tab-x { border: 0; background: none; color: inherit; cursor: pointer; opacity: 0; font: inherit; padding: 0 1px; }
.dsh-cli-pane-tab:hover .dsh-cli-pane-tab-x { opacity: 0.7; }
.dsh-cli-bar .dsh-cli-bar-mode { margin-left: 0; }
.dsh-cli-pane-add { margin-left: auto; border: 0; background: none; color: var(--dsw-alias-label-secondary); cursor: pointer; font: inherit; padding: 2px 6px; }
.dsh-cli-pane-empty { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; position: relative; }
.dsh-cli-pane-pick { border: 1px dashed var(--dsw-alias-border-l2); border-radius: var(--dcli-radius); background: none; color: var(--dsw-alias-label-secondary); font: inherit; padding: 10px 16px; cursor: pointer; }
/* The host window is translucent (vibrancy material + its tint), so every
   surface this panel paints must be OPAQUE or the desktop material shows
   through as a grey veil. The token is opaque in both shipped themes; the
   fallback is the same white the host resolves it to when the token is not
   defined (an isolated profile). Themed, never a hard-coded white: a dark
   theme gets its own value from the same variable. */
.dsh-cli-root, .dsh-cli-content, .dsh-cli-pane {
  background: var(--dsw-alias-bg-base, #ffffff); }
/* The composer is opaque too, but its own gradient above (mixed from the same
   opaque token) is the paint: it must not be flattened back to plain white. */
.dsh-cli-panes { display: flex; flex: 1 1 auto; flex-wrap: nowrap; min-width: 0; min-height: 0; gap: 8px; padding: var(--dcli-pad-x); position: relative; overflow: auto; background: var(--dcli-surface-2); }
/* L2 (1.0.35): the panes are a 3x3 grid. Rows/columns come from the persisted
   layout; every pane is one cell in order. The splitters are a one-dimensional
   concept and stay hidden inside the grid (weights still persist). */
.dsh-cli-view { position: relative; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
/* L8/N1/N2: one view-level chrome at the top-right corner. It is outside the
   per-pane map, so the host factories get exactly one instance at any pane
   count. The right side of the first row is free (tabs are left-aligned). */
.dsh-cli-chrome { position: absolute; top: 6px; right: 8px; z-index: 20; display: flex; align-items: center; gap: 2px; pointer-events: none; }
.dsh-cli-chrome > * { pointer-events: auto; }
/* Host metrics: the compact ghost Button is 28px wide with no padding and no
   border; the glyph is the host's own 16x16 outline icon drawn at 15x15. */
.dsh-cli-chrome-btn { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0;
  border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; cursor: pointer; }
.dsh-cli-chrome-btn:hover { background: var(--dsw-alias-bg-layer-1, #f5f6f8); color: var(--dsw-alias-label-primary); }
.dsh-cli-chrome-btn[aria-pressed="true"] { color: var(--dsw-alias-brand-primary); }
.dsh-cli-chrome-btn svg { width: 15px; height: 15px; }
/* The host rightbar entry uses the left sidebar's panel icon mirrored. */
.dsh-cli-chrome-mirror svg { transform: scaleX(-1); }
/* The ellipsis keeps the host Button and its accessible label; only the label padding
   is removed so the icon-only box matches the sibling 28px ghost button. */
.dsh-cli-chrome-more { width: 28px !important; min-width: 28px !important; padding: 0 !important; }
.dsh-cli-chrome-more svg { width: 16px; height: 16px; }
/* S1/S2: the gear beside `+` and the full-area settings page. */
.dsh-cli-csettings { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0;
  border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.dsh-cli-csettings:hover { background: var(--dsw-alias-bg-layer-1, #f5f6f8); color: var(--dsw-alias-label-primary); }
.dsh-cli-csettings svg { width: 15px; height: 15px; }
.dsh-cli-settings { position: absolute; inset: 0; z-index: 12; display: flex; flex-direction: column;
  min-height: 0; overflow: hidden; background: var(--dcli-surface); color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px; line-height: 18px; padding: 0; }
.dsh-cli-set-tabs { display: flex; align-items: center; gap: 8px; flex: none; height: 22px; padding: 0 10px; }
.dsh-cli-set-tab { padding: 0 6px; color: var(--dsw-alias-label-secondary); }
.dsh-cli-set-tab.is-active { background: var(--dsw-alias-label-primary, #1b1f24); color: var(--dcli-surface); }
.dsh-cli-set-tabs .dsh-cli-set-esc { margin-left: auto; color: var(--dcli-muted); cursor: pointer; }
.dsh-cli-set-searchrow { flex: none; padding: 0 10px; margin: 2px 0 2px; }
.dsh-cli-set-search { display: flex; align-items: center; gap: 6px; height: 20px; padding: 0 6px;
  border: 1px solid var(--dcli-border-strong); border-radius: 0; }
.dsh-cli-set-search .dsh-cli-set-key { color: var(--dcli-muted); flex: none; }
.dsh-cli-set-search input { flex: 1 1 auto; min-width: 0; border: 0; outline: 0; background: transparent;
  color: inherit; font: inherit; height: 18px; padding: 0; }
.dsh-cli-set-list { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 0 10px; }
.dsh-cli-set-row { display: flex; align-items: center; height: 18px; line-height: 18px; padding: 0;
  border: 0; border-radius: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.dsh-cli-set-row .dsh-cli-set-label { flex: none; width: 46%; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-set-row .dsh-cli-set-pick { display: inline-block; width: 1ch; }
.dsh-cli-set-row .dsh-cli-set-value { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; text-align: left; }
.dsh-cli-set-row.is-active { background: #1b1f24; color: #c8d0da; }
.dsh-cli-set-row.is-active .dsh-cli-set-pick { color: #c8d0da; }
.dsh-cli-set-warn { height: 18px; line-height: 18px; color: var(--dcli-muted); white-space: nowrap; }
.dsh-cli-set-foot { flex: none; display: flex; align-items: center; justify-content: space-between;
  gap: 12px; padding: 2px 10px; color: var(--dcli-muted); }
.dsh-cli-set-acts { flex: none; display: flex; align-items: center; }
.dsh-cli-set-act { color: inherit; cursor: pointer; margin-left: 16px; }
.dsh-cli-set-json { position: absolute; left: -9999px; width: 1px; height: 1px; opacity: 0; }
.dsh-cli-panes-grid { display: grid; align-content: stretch; grid-template-columns: repeat(var(--dsh-grid-cols, 1), minmax(0, 1fr)); grid-template-rows: repeat(var(--dsh-grid-rows, 1), minmax(0, 1fr)); overflow: hidden; }
.dsh-cli-panes-grid > .dsh-cli-pane { min-width: 0; min-height: 0; max-width: none; max-height: none; }
.dsh-cli-panes-grid > .dsh-cli-pane-splitter { display: none !important; }
/* V4: the focused pane carries the brand outline; the focus state comes from
   the existing activatePanel/PANEL_STACK writer, not a second focus system. */
.dsh-cli-pane[data-focused="true"] { border-color: #2f6feb; box-shadow: 0 0 0 3px rgba(47, 111, 235, 0.10); }
.dsh-cli-grid-empty { display: flex; align-items: center; justify-content: center; min-width: 0; min-height: 0; border: 1px dashed var(--dcli-border); border-radius: 6px; color: var(--dsw-alias-label-tertiary, #81858c); }
/* Zero layout width: the 2px line and the 6px drag zone are painted by
   pseudo-elements, so the panes keep their 4px gap instead of paying 8px for
   a bar nobody sees. */
.dsh-cli-panes .dsh-cli-pane-splitter { flex: 0 0 0; width: 0; align-self: stretch; cursor: col-resize; position: relative; z-index: 3; }
.dsh-cli-panes .dsh-cli-pane-splitter::before { content: ''; position: absolute; top: 0; bottom: 0; left: -3px; right: -3px; cursor: col-resize; background: transparent; }
.dsh-cli-panes .dsh-cli-pane-splitter::after { content: ''; position: absolute; top: 6px; bottom: 6px; left: -1px; width: 2px; border-radius: 1px; background: var(--dcli-border-strong); }
.dsh-cli-panes .dsh-cli-pane-splitter:hover::after { background: var(--dsw-alias-brand-primary); }
.dsh-cli-pane-splitter-column { flex: 0 0 0; width: auto; height: 0; cursor: row-resize; }
.dsh-cli-pane-splitter-column::before { content: ''; position: absolute; left: 0; right: 0; top: -3px; bottom: -3px; cursor: row-resize; }
.dsh-cli-pane-splitter-column::after { content: ''; position: absolute; left: 6px; right: 6px; top: -1px; height: 2px; width: auto; border-radius: 1px; background: var(--dcli-border-strong); }
.dsh-cli-pane-splitter-column:hover::after { background: var(--dsw-alias-brand-primary); }
/* Drop feedback: the same pane element reports which gesture the pointer
   means, so the user can tell "merge into this tab strip" from "split on this
   edge" before releasing. Both indicators reuse the brand color only. */
.dsh-cli-pane[data-drop-mode="merge"] { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px;
  background: var(--dsw-alias-bg-brand-light, #EDF3FE); }
.dsh-cli-pane[data-drop-mode="split"] { outline: 2px dashed var(--dsw-alias-brand-primary); outline-offset: -3px; }
.dsh-cli-pane[data-drop-mode="split"]::after { content: ''; position: absolute; z-index: 4; pointer-events: none;
  background: var(--dsw-alias-brand-primary); opacity: 0.85; }
.dsh-cli-pane[data-drop-mode="split"][data-drop-side="left"]::after { left: 0; top: 0; bottom: 0; width: 4px; }
.dsh-cli-pane[data-drop-mode="split"][data-drop-side="right"]::after { right: 0; top: 0; bottom: 0; width: 4px; }
.dsh-cli-pane[data-drop-mode="split"][data-drop-side="top"]::after { top: 0; left: 0; right: 0; height: 4px; }
.dsh-cli-pane[data-drop-mode="split"][data-drop-side="bottom"]::after { bottom: 0; left: 0; right: 0; height: 4px; }
/* One visible line when a drop is refused by the pane cap. */
.dsh-cli-panes-notice { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); z-index: 30;
  max-width: 60%; padding: 4px 12px; border: 1px solid var(--dsw-alias-border-l2, #e3e6ea); border-radius: 999px;
  background: var(--dsw-alias-bg-base, #ffffff); color: var(--dsw-alias-label-primary);
  box-shadow: 0 4px 16px var(--dcli-shadow-2); font-size: 11.5px; line-height: 1.5; pointer-events: none; }
.dsh-cli-pane { flex: 1 1 0; min-width: 0; min-height: 0; max-height: 100%; display: flex;
  flex-direction: column; border: 1px solid var(--dcli-border-strong); border-radius: 10px;
  overflow: visible; position: relative; background: var(--dcli-surface);
  /* Flat panes: a shadow made the two panes read as two floating cards with a
     void between them. */
  box-shadow: none; }
.dsh-cli-panes-three .dsh-cli-pane { flex: 1 1 0; max-width: none; }
.dsh-cli-panes-column { flex-direction: column; flex-wrap: nowrap; overflow: auto; }
.dsh-cli-panes-column .dsh-cli-pane { width: 100%; max-width: 100%; flex: 1 1 auto; min-height: 120px; }
.dsh-cli-panes-column.dsh-cli-panes-three .dsh-cli-pane { flex: 1 1 0; max-height: none; }
.dsh-cli-panes-single .dsh-cli-pane { flex: 1 1 100%; max-width: 100%; max-height: 100%; }
.dsh-cli-panes-dir { position: absolute; right: 8px; bottom: 6px; z-index: 3; background: none; border: 0; color: inherit; cursor: pointer; font: inherit; opacity: 0.6; }
.dsh-cli-pane > .dsh-cli-root { flex: 1 1 auto; min-height: 0; }
.dsh-cli-pane-close { position: absolute; top: 2px; right: 4px; z-index: 2; background: none; border: 0; color: inherit; cursor: pointer; font: inherit; }
.dsh-cli-bar-action { background: none; border: 0; color: inherit; cursor: pointer; font: inherit; padding: 0 4px; }
.dsh-cli-tab-add { background: none; border: 0; color: var(--dsw-alias-label-secondary); font: inherit;
  font-size: 13px; padding: 0 8px; cursor: pointer; line-height: 1; }
.dsh-cli-tab-add:hover { color: var(--dsw-alias-brand-primary); }
.dsh-cli-tab-close { background: none; border: 0; color: var(--dsw-alias-label-secondary); font: inherit;
  font-size: 11px; padding: 0 4px; cursor: pointer; }
.dsh-cli-flow-wrap { height: 100%; min-height: 0; display: flex; position: relative; overflow: hidden; }
/* The one scroller of the transcript. Its height is decided by grid row 2, so
   neither the composer nor an overlay can resize it. */
.dsh-cli-flow { flex: 1; height: 100%; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
  padding: 0; white-space: pre-wrap; word-break: break-word; }
/* The transcript fills its pane: the column is the flow's width and the text
   starts at the left padding, never centred. */
.dsh-cli-column { width: 100%; max-width: none; margin: 0; padding: 16px 12px 24px;
  padding-bottom: calc(24px + var(--dcli-composer-h, 96px)); min-height: 100%; box-sizing: border-box; }
.dsh-cli-scroll-bottom { position: absolute; right: 14px; bottom: calc(var(--dcli-composer-h, 96px) + 12px); z-index: 5;
  border: 1px solid var(--dcli-border); border-radius: 999px; background: var(--dcli-surface);
  color: var(--dsw-alias-label-secondary); box-shadow: 0 2px 8px var(--dcli-shadow-1);
  font: inherit; font-size: 11.5px; line-height: 1.4; padding: 3px 10px; cursor: pointer; }
.dsh-cli-scroll-bottom:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }
.dsh-cli-row { margin: 0 0 var(--dsh-cli-row-gap, 0px); }
.dsh-cli-row.user { color: var(--dsw-alias-brand-primary); margin-top: 8px; }
.dsh-cli-card-user-text { white-space: pre-wrap; word-break: break-word; }
.dsh-cli-row.assistant { color: var(--dsw-alias-label-primary); margin-top: 0;
  display: block; align-self: stretch; width: 100%; max-width: 100%; box-sizing: border-box; }
.dsh-cli-row.tool { color: var(--dsw-alias-state-warn-primary); margin-top: 2px; }
.dsh-cli-todo { font-size: 12.5px; padding: 1px 0; }
.ansi-red { color: #e5534b; }
.ansi-green { color: #57ab5a; }
.ansi-yellow { color: #c69026; }
.ansi-blue { color: #539bf5; }
.ansi-magenta { color: #b083f0; }
.ansi-cyan { color: #39c5cf; }
.ansi-dim { opacity: 0.65; }
.ansi-black, .ansi-white { color: inherit; }
.dsh-cli-row.reason { border-left: 2px solid var(--dsw-alias-border-l2); padding-left: 6px;
  font-style: italic; opacity: 0.82; margin-top: 2px; }
.dsh-cli-details { margin: 2px 0; }
.dsh-cli-details > summary { list-style: none; cursor: pointer; }
.dsh-cli-details > summary::-webkit-details-marker { display: none; }
.dsh-cli-details > summary::before { content: '▸ '; opacity: 0.6; }
.dsh-cli-details[open] > summary::before { content: '▾ '; }
.dsh-cli-details-body { padding: 4px 0 4px 14px; }
.dsh-cli-row-collapsible { cursor: pointer; }
.dsh-cli-row-collapsible:hover { background: var(--dsw-alias-bg-layer-1); }
.dsh-cli-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%;
  margin-right: 5px; vertical-align: middle; background: var(--dsw-alias-label-secondary); }
.dsh-cli-dot-ok { background: #57ab5a; }
.dsh-cli-dot-fail { background: #e5534b; }
.dsh-cli-dot-run { background: #c69026; }
.dsh-cli-pre-wrap { position: relative; }
.dsh-cli-pre-copy { position: absolute; top: 4px; right: 4px; opacity: 0.5; }
.dsh-cli-pre-wrap:hover .dsh-cli-pre-copy { opacity: 1; }
.dsh-cli-diff-n { display: inline-block; width: 30px; opacity: 0.45; user-select: none; }
.dsh-cli-group-toggle { background: none; border: 0; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 11.5px; padding: 2px 0; cursor: pointer; }
.dsh-cli-group-toggle:hover { color: var(--dsw-alias-brand-primary); }
.dsh-cli-row.edit { color: var(--dsw-alias-state-success-primary); margin-top: 2px; }
.dsh-cli-row.output { color: var(--dsw-alias-label-secondary); padding-left: 10px; }
.dsh-cli-row.dim { color: var(--dsw-alias-state-idle-primary); }
.dsh-cli-row.error { color: var(--dsw-alias-state-error-primary); }

/* ------------------------------------------------ terminal (log) mode ---- */
/* §3.0 is the baseline: 13/20 grid, the record glyph takes 2 columns, the
   result glyph takes 4, tool lines carry no colour, nothing is bold, and
   results are 12.5/18. */
.dsh-cli-column[data-mode="log"] { font-size: 13px; line-height: 20px; }
.dsh-cli-column[data-mode="log"] .dsh-cli-row.user { margin: 12px 0 6px; }
.dsh-cli-column[data-mode="log"] .dsh-cli-row.tool,
.dsh-cli-column[data-mode="log"] .dsh-cli-row.edit { color: var(--dsw-alias-label-primary); margin: 4px 0 0; font-weight: 400; }
.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant { margin: 12px 0 0; }
.dsh-cli-column[data-mode="log"] .dsh-cli-row.output { color: var(--dsw-alias-label-secondary); margin: 0; padding-left: 0; font-size: 12.5px; line-height: 18px; }
.dsh-cli-column[data-mode="log"] .dsh-cli-row.dim { margin: 2px 0; }
.dsh-cli-column[data-mode="log"] .dsh-cli-group-toggle { margin: 4px 0; }
.dsh-cli-log-tool { display: grid; grid-template-columns: 2ch 1fr; margin: 0; }
.dsh-cli-log-tool .dsh-cli-log-toolline { grid-column: 2; white-space: pre-wrap; }
.dsh-cli-log-prefix { grid-column: 1; white-space: pre; }
.dsh-cli-log-result { color: var(--dsw-alias-label-secondary); }
.dsh-cli-log-rline { display: grid; grid-template-columns: 4ch 1fr; }
.dsh-cli-log-rline > span:last-child { grid-column: 2; white-space: pre-wrap; }
.dsh-cli-log-code { padding-left: 3ch; font-size: 12.5px; line-height: 18px; }
.dsh-cli-log-codeline { display: grid; grid-template-columns: 5ch 1fr; }
.dsh-cli-log-lineno { text-align: right; opacity: 0.45; user-select: none; white-space: pre; }
.dsh-cli-log-codetext { white-space: pre-wrap; }
.dsh-cli-log-diffline { display: grid; grid-template-columns: 6ch 1ch 1fr; }
.dsh-cli-log-diffline.add { background: rgba(87, 171, 90, 0.12); color: var(--dsw-alias-state-success-primary); }
.dsh-cli-log-diffline.del { background: rgba(229, 83, 75, 0.12); color: var(--dsw-alias-state-error-primary); }
.dsh-cli-log-diffline.ctx { opacity: 0.75; }
.dsh-cli-log-fold { margin: 0; }
.dsh-cli-log-fold > summary { list-style: none; cursor: pointer; display: grid; grid-template-columns: 4ch 1fr; color: var(--dsw-alias-label-secondary); }
.dsh-cli-log-fold > summary::-webkit-details-marker { display: none; }
.dsh-cli-log-fold > summary::before { content: none; }
.dsh-cli-log-fold > summary:hover { color: var(--dsw-alias-brand-primary); }
.dsh-cli-log-full { margin: 2px 0 0; padding: 2px 0 0 4ch; font: inherit; font-size: 12px; line-height: 18px; white-space: pre-wrap; color: var(--dsw-alias-label-secondary); }
.dsh-cli-row.reason.dsh-cli-log-think { border-left: 0; padding-left: 0; margin: 2px 0; font-style: normal; opacity: 1; color: var(--dsw-alias-label-secondary); }
.dsh-cli-log-think > summary { list-style: none; cursor: pointer; font-style: normal; }
.dsh-cli-log-think > summary::-webkit-details-marker { display: none; }
.dsh-cli-log-think > summary::before { content: none; }
.dsh-cli-log-think > summary::before { content: none; }
.dsh-cli-log-thinkmark { opacity: 0.85; }
.dsh-cli-log-thinkbody { margin: 0; padding: 2px 0 2px 2ch; border: 0; font: inherit; font-size: 12.5px; line-height: 18px; white-space: pre-wrap; color: var(--dsw-alias-label-secondary); opacity: 0.8; }
.dsh-cli-log-turn { margin: 10px 0 4px; color: var(--dsw-alias-label-secondary); opacity: 0.85; }
.dsh-cli-log-md { margin: 12px 0 0; display: flow-root; }
/* N8: both bodies sit at the same left edge (305px from the window at 1440):
   the column keeps its 12px padding; the cards card loses 9px of inner
   padding and the log body gains 2px of margin. */
.dsh-cli-column[data-mode="cards"] .dsh-cli-card { padding-left: 1px; }
.dsh-cli-column[data-mode="log"] .dsh-cli-log-md,
.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant { margin-left: 2px; }
/* N5: cards/log match the native conversation type scale (14/24) and heading
   ladder (24/18/15/14); the native renderer keeps its own values. */
.dsh-cli-column[data-mode="cards"] .dsh-cli-card,
.dsh-cli-column[data-mode="cards"] .dsh-cli-row,
.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant,
.dsh-cli-column[data-mode="log"] .dsh-cli-log-md { font-size: 14px; line-height: 24px; }
.dsh-cli-column[data-mode="cards"] .dsh-cli-h1, .dsh-cli-column[data-mode="log"] .dsh-cli-h1 { font-size: 24px; line-height: 30px; margin: 16px 0 8px; }
.dsh-cli-column[data-mode="cards"] .dsh-cli-h2, .dsh-cli-column[data-mode="log"] .dsh-cli-h2 { font-size: 18px; line-height: 26px; margin: 16px 0 6px; }
.dsh-cli-column[data-mode="cards"] .dsh-cli-h3, .dsh-cli-column[data-mode="log"] .dsh-cli-h3 { font-size: 15px; line-height: 24px; margin: 14px 0 4px; }
.dsh-cli-column[data-mode="cards"] .dsh-cli-h4, .dsh-cli-column[data-mode="log"] .dsh-cli-h4 { font-size: 14px; line-height: 24px; margin: 12px 0 4px; }
.dsh-cli-column[data-mode="cards"] .dsh-cli-p, .dsh-cli-column[data-mode="log"] .dsh-cli-p { margin: 16px 0 0; }
.dsh-cli-column[data-mode="cards"] .dsh-cli-p:first-child, .dsh-cli-column[data-mode="log"] .dsh-cli-p:first-child { margin-top: 0; }
.dsh-cli-column[data-mode="cards"] .dsh-cli-quote, .dsh-cli-column[data-mode="log"] .dsh-cli-quote { margin: 16px 0 0; }
.dsh-cli-assistant-meta { display: flex; align-items: center; gap: 8px; margin-top: 6px;
  font-size: 11px; line-height: 16px; color: var(--dcli-muted); font-variant-numeric: tabular-nums; }
.dsh-cli-assistant-stats { opacity: 0.9; }
.dsh-cli-log-md .dsh-cli-h, .dsh-cli-log-md strong, .dsh-cli-log-md b,
.dsh-cli-column[data-mode="log"] .dsh-cli-table th, .dsh-cli-column[data-mode="log"] .dsh-cli-h { font-weight: 500; }
/* §3.0.2: Claude never emits bold in the terminal; hierarchy is dim + grey only. */
.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant * { font-weight: inherit; }
.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant .dsh-cli-h,
.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant strong,
.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant b,
.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant th { font-weight: 500; }
/* Host injection (INFO-18): never a bubble, never the prompt glyph, never
   brand colour. */
.dsh-cli-note-inject { margin: 8px 0; padding: 5px 10px 5px 9px; border-left: 3px solid var(--dsw-alias-border-l2);
  background: rgba(16, 24, 40, 0.04); border-radius: 0 6px 6px 0; color: var(--dsw-alias-label-secondary);
  font-size: 12.5px; line-height: 18px; font-family: var(--dcli-ui-font); }
.dsh-cli-notice-head { display: flex; gap: 6px; align-items: flex-start; }
.dsh-cli-notice-icon { flex: none; order: -1; opacity: 0.7; }
.dsh-cli-notice-text { flex: 1 1 auto; min-width: 0; white-space: pre-wrap; word-break: break-word; }
.dsh-cli-notice-text.is-clamped { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.dsh-cli-notice-more { margin: 4px 0 0 16px; border: 0; background: none; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 11.5px; line-height: 16px; cursor: pointer; padding: 0; text-decoration: underline; }
.dsh-cli-notice-more:hover { color: var(--dsw-alias-brand-primary); }
/* Native mode embeds the host conversation, which cannot carry our local
   rows; the shell strip floats over its bottom edge instead. */
.dsh-cli-embed-shells { position: absolute; left: 10px; right: 10px; bottom: 10px; z-index: 4;
  max-height: 46%; overflow: auto; padding: 8px 12px; border-radius: 8px;
  background: var(--dsw-alias-bg-base, #ffffff); border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 4px 16px var(--dcli-shadow-2); }
/* Local bang-command rows: command line, output gutter, exit footer. The
   gutter is 5 columns so a continuation line lines up under the first one. */
.dsh-cli-shell { margin: 8px 0; font-family: var(--dcli-mono); font-size: 12.5px; line-height: 18px; color: var(--dsw-alias-label-primary); }
.dsh-cli-shell-cmd { white-space: pre-wrap; word-break: break-word; font-weight: 600; }
.dsh-cli-shell-out { margin-top: 1px; }
.dsh-cli-shell-line { display: flex; align-items: flex-start; }
.dsh-cli-shell-gutter { flex: 0 0 auto; white-space: pre; color: var(--dsw-alias-label-tertiary); user-select: none; }
.dsh-cli-shell-text { flex: 1 1 auto; min-width: 0; white-space: pre-wrap; word-break: break-word; }
.dsh-cli-shell-line.is-stderr .dsh-cli-shell-text { color: var(--dsw-alias-state-error-primary); }
.dsh-cli-shell-foot { display: flex; align-items: flex-start; color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
.dsh-cli-shell-foot.is-error { color: var(--dsw-alias-state-error-primary); }
.dsh-cli-shell-foot.is-killed { color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-shell-more { margin: 2px 0 2px 5px; border: 0; background: none; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 11.5px; line-height: 16px; cursor: pointer; padding: 0; text-decoration: underline; }
.dsh-cli-shell-more:hover { color: var(--dsw-alias-brand-primary); }
.dsh-cli-shell.is-running .dsh-cli-shell-cmd::after { content: ' ●'; color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-cta { margin-top: 8px; padding: 4px 10px; font: inherit; font-size: 12px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; background: none; color: inherit; }
.dsh-cli-cta:hover { border-color: var(--dsw-alias-brand-primary); }
.dsh-cli-empty { color: var(--dsw-alias-state-idle-primary); }
.dsh-cli-crash { padding: 14px; color: var(--dsw-alias-state-error-primary); white-space: pre-wrap; }
/* A: the typed line is the one white card (12px radius, hairline, 1px shadow).
   It stays the loudest surface in the composer: 13.5px primary ink against the
   11.5px secondary controls below it. */
.dsh-cli-input { display: flex; align-items: flex-start; gap: 8px; flex: none;
  margin: 0 2px 6px; padding: 7px 10px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12)); border-radius: 12px;
  background: var(--dsw-alias-bg-base, #ffffff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
  color: var(--dsw-alias-state-success-primary); }
.dsh-cli-input textarea { flex: 1; resize: none; border: 0; outline: 0; background: transparent;
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 13.5px; padding: 0;
  max-height: var(--dcli-input-max, 168px);
  overflow-y: auto; line-height: var(--dcli-lh); }
.dsh-cli-input textarea::placeholder { color: var(--dsw-alias-state-idle-primary); }
.dsh-cli-hud-version { flex: none; font-size: 10px; color: var(--dsw-alias-label-tertiary, #81858c); opacity: .8; }
/* Moved out of the control row: the mode labels end the status line, one
   colour step below the chips, and never grow the 18px line they sit on. */
.dsh-cli-stats .dsh-cli-mode-switch, .dsh-cli-stats .dsh-cli-mode-pick { height: 18px; margin-left: 4px; }
.dsh-cli-stats .dsh-cli-mode-switch button.dsh-cli-mode { height: 18px; line-height: 18px; padding: 0 4px; }
.dsh-cli-stats .dsh-cli-mode-toggle { height: 18px; min-width: 18px; line-height: 18px; padding: 0 4px; }
.dsh-cli-pick-version { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); opacity: .7; margin-left: auto; }
/* N9: this is the one host-targeting rule that is not scoped by
   .dsh-cli-embed; it must also require one of our own roots to exist, so a
   stale body class left by an abnormal panel unmount can never hide the
   native composer. */
body.dsh-cli-hide-composer:has(.dsh-cli-root) [data-slot="conversation.composer"],
body.dsh-cli-hide-composer:has(.dsh-cli-embed) [data-slot="conversation.composer"] { display: none !important; }
/* Native mode embeds the host Conversation body. The outer flow stops
   scrolling itself AND stops above the floating composer: the host occurrence
   paints its transcript down to its own bottom edge, which used to run under
   the CLI input. --dcli-composer-bottom is the measured card height plus its
   8px bottom gap (written by the composer ResizeObserver), so the transcript
   viewport ends exactly where the input card starts. */
.dsh-cli-flow[data-embed="1"] { display: block; overflow: hidden; position: absolute;
  top: 0; left: 0; right: 0; bottom: var(--dcli-composer-bottom, 104px); height: auto; }
.dsh-cli-embed-host { height: 100%; min-height: 0; display: flex; flex-direction: column; }
.dsh-cli-embed { flex: 1 1 auto; height: 100%; min-height: 0; overflow: hidden;
  display: flex; flex-direction: column;
  /* The host centers its main-pane transcript at min(100% - 32px, 920px) and
     gives the column auto side margins. Inside the CLI pane the transcript owns
     the whole pane: no cap, no centering, and the CLI's own gutter. */
  --dsh-chat-content-width: 100%;
  --dsh-composer-card-max-width: 100%;
  --dsh-composer-height: 0px;
  /* Do not leak the panel's terminal typography into the host Conversation:
     the host components size against the host app's own inherited values. */
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  font-size: 16px; line-height: normal; white-space: normal; word-break: normal; }
/* The host transcript column: no max-width, no auto margins, left aligned, and
   a 14px gutter so text starts at the pane's padding edge. Scoped through the
   embedded occurrence's own scrollport so no host pane column is touched. The
   host chat view pads its own scroll wrapper by 24px (composer clearance); the
   wrapper is cancelled so the gutter is the CLI's and the full pane width is
   used (:has targets whichever element directly owns the column). */
.dsh-cli-embed [data-conversation-scroll] :has(> [class*="column"]) { padding-left: 0 !important; padding-right: 0 !important; }
.dsh-cli-embed [data-conversation-scroll] [class*="column"] { max-width: none !important; width: 100% !important;
  margin-left: 0 !important; margin-right: 0 !important; box-sizing: border-box;
  padding-left: 14px; padding-right: 14px; }
.dsh-cli-embed > [data-conversation-content] { flex: 1 1 auto; min-height: 0; height: 100%; overflow: hidden; }
/* The host scrollport owns scrolling, but its height must be the embed's, not
   its content's: min-height: 0 plus height: 100% is what stops a long
   transcript from overflowing the pane. */
.dsh-cli-embed [data-conversation-scroll] { flex: 1 1 auto; min-height: 0; height: 100%; overflow-y: auto; }
/* The CLI renders user input literally: the host's default user-text factory
   collapses single newlines (Markdown paragraph rule). The embed overrides that
   factory for its own subtree and keeps the line breaks with pre-wrap. */
.dsh-cli-embed-user-text { display: inline; white-space: pre-wrap; }
.dsh-cli-embed-note { padding: 16px; color: var(--dsw-alias-state-warn-primary, #b7791f); font-size: 12px; }
/* The embedded occurrence carries the host composer; the CLI owns input, so
   hide only the input card and the goal/objective dock. The statistics dock
   (conversation.composer.dock) and its whole ancestor chain stay in the
   natural flow, untouched: the host pills must keep their own geometry, their
   CSS anchors and their event path. Their row is reserved by the CLI's own
   status line below (N6). */
.dsh-cli-embed [data-composer-seat] [data-slot="conversation.input.dock"] { display: none !important; }
/* K6: the host composer card (contenteditable + permission/model chips + send)
   used to stay visible above the CLI composer because the old rule only matched
   a textarea. Hide the card itself — the dock is a SIBLING of the card inside
   the same bar root, so it stays mounted and keeps its real statistics pills. */
.dsh-cli-embed [data-composer-seat] [data-slot="conversation.composer.bar"] > div > div:has([contenteditable]) { display: none !important; }
.dsh-cli-embed [data-composer-seat] [data-slot="conversation.composer.bar"] > div > div:has(textarea) { display: none !important; }
.dsh-cli-kbd { font-size: 10.5px; opacity: 0.6; margin-left: 6px; }
.dsh-cli-pastes { display: flex; gap: 8px; flex-wrap: wrap; }
/* S3 instant item: hide only the attachment chip row; sentinels/send keep working. */
.dsh-cli-no-thumbs .dsh-cli-pastes { display: none; }
.dsh-cli-paste-chip { position: relative; display: inline-flex; align-items: center; justify-content: center;
  box-sizing: border-box; width: 54px; height: 54px; padding: 0;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; font-size: 11px;
  background: var(--dsw-alias-bg-base); }
/* Requirement I2: one 54x54 chip per image. The thumbnail fills the box and
   covers it, so a portrait and a landscape image keep the same chip size. */
.dsh-cli-paste-img { display: block; box-sizing: border-box; width: 54px; height: 54px;
  border-radius: 7px; object-fit: cover; }
.dsh-cli-paste-missing { display: inline-block; max-width: 160px; padding: 6px 8px; border-radius: 6px;
  color: var(--dsw-alias-state-warn-primary, #b7791f); background: rgba(183, 121, 31, 0.08);
  font-size: 10.5px; line-height: 14px; }
.dsh-cli-paste-remove { position: absolute; top: -6px; right: -6px; width: 16px; height: 16px; padding: 0;
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 50%; background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; line-height: 14px; cursor: pointer; }
.dsh-cli-paste-remove:hover { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.dsh-cli-hint { flex: none; padding: 0 var(--dcli-pad-x) 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-cli-queue-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dsh-cli-queue-first { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-queue-toggle, .dsh-cli-queue-send { flex: 0 0 auto; border: 1px solid var(--dcli-border); background: none;
  color: inherit; font: inherit; font-size: 10.5px; padding: 0 6px; border-radius: 4px; cursor: pointer; }
.dsh-cli-queue-toggle:hover, .dsh-cli-queue-send:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); }
.dsh-cli-queue-list { display: flex; flex-direction: column; gap: 2px; margin-top: 3px; }
.dsh-cli-queue-item { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dsh-cli-queue-index { flex: none; opacity: .6; }
.dsh-cli-queue-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-queue-age { flex: none; opacity: .6; font-size: 10.5px; }
.dsh-cli-queue-send { flex: none; }
.dsh-cli-queue-delete { flex: none; border: 0; background: none; color: var(--dsw-alias-label-secondary); font: inherit;
  font-size: 13px; line-height: 1; padding: 1px 4px; cursor: pointer; }
.dsh-cli-queue-delete:hover { color: var(--dsw-alias-state-error-primary); }
.dsh-cli-queue-send:disabled { opacity: .35; cursor: not-allowed; }
.dsh-cli-pick { flex: 1; overflow-y: auto; padding: 14px; }
.dsh-cli-pick-head { display: flex; align-items: baseline; gap: 10px; margin: 0 0 10px; }
.dsh-cli-pick-head b { flex: 0 0 auto; white-space: nowrap; font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-cli-pick-head .dsh-cli-search { flex: 1 1 auto; min-width: 60px; }
.dsh-cli-pick-head span { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.dsh-cli-group { margin: 0 0 14px; }
.dsh-cli-group-head { display: flex; align-items: baseline; gap: 8px; padding: 4px 0 5px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); margin-bottom: 4px; }
.dsh-cli-group-head b { flex: none; white-space: nowrap; font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-cli-group-path { flex: 1; min-width: 0; font-size: 10.5px; color: var(--dsw-alias-label-secondary);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dsh-cli-group-count { flex: none; white-space: nowrap; font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
.dsh-cli-session { display: flex; align-items: baseline; gap: 12px; width: 100%; text-align: left;
  background: none; border: 0; border-radius: 5px; padding: 5px 8px; cursor: pointer; }
.dsh-cli-session-active { background: var(--dsw-alias-bg-layer-1); }
.dsh-cli-session:hover { background: var(--dsw-alias-bg-layer-1); }
.dsh-cli-session-title { flex: 1; min-width: 0; font-size: 13px; color: var(--dsw-alias-label-primary);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dsh-cli-session-age { flex: none; font-size: 11px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.dsh-cli-pick h4 { margin: 0 0 8px; font-size: 11.5px; font-weight: 500;
  color: var(--dsw-alias-label-secondary); letter-spacing: .04em; }
.dsh-cli-pick button { display: block; width: 100%; text-align: left; background: none; border: 0;
  border-radius: 4px; color: var(--dsw-alias-label-primary); font: inherit; padding: 4px 8px; cursor: pointer; }
.dsh-cli-pick button:hover { background: var(--dsw-alias-bg-layer-1); }
.dsh-cli-pick span { color: var(--dsw-alias-label-secondary); margin-left: 8px; font-size: 11px; }
/* Overlays never enter the grid flow: they are painted in .dsh-cli-layer
   (absolute, inset 0), so opening one cannot resize the transcript. */
.dsh-cli-overlay { pointer-events: auto; display: flex; flex-direction: column;
  padding: 8px var(--dcli-pad-x); overflow: hidden; }
/* A dialog spans the layer, so inset: 0 already pins its height to the panel:
   it can never be grown past the screen by its content. Long dialogs (/status
   with every shortcut registered, the shortcut sheet) must therefore SCROLL
   inside that height: overflow: hidden here used to clip the bottom section
   with no scrollbar in a short window. The bottom padding guarantees the last
   row can be brought fully into view instead of ending flush against the edge. */
.dsh-cli-dialog { position: absolute; inset: 0; border-top: 0;
  background: var(--dcli-surface); z-index: 20;
  overflow-y: auto; overscroll-behavior: contain; padding-bottom: 16px; }
/* Menus anchored to the composer (/, @) hang above the input itself. */
.dsh-cli-menu { position: absolute; left: 0; right: 0; bottom: 100%; z-index: 21;
  max-height: min(42vh, 360px); border: 1px solid var(--dcli-border); border-radius: 8px 8px 0 0;
  background: var(--dcli-surface); box-shadow: 0 -6px 20px var(--dcli-shadow-1); }
/* The access-mode and model menus are ONE component (renderOverlayMenu). They
   differ only in the anchor: permission hugs the left edge, model the right.
   Every metric below is shared so the two cannot drift again. */
.dsh-cli-menu.dsh-cli-menu-preset { box-sizing: border-box; width: 380px;
  min-width: min(260px, calc(100% - 16px)); max-width: min(420px, 60vw, calc(100% - 16px));
  padding: 0; bottom: calc(100% + 6px); border-radius: 12px; overflow: hidden;
  font-family: var(--dcli-ui-font); box-shadow: 0 8px 28px var(--dcli-shadow-2), 0 0 0 0.5px var(--dcli-rule); }
.dsh-cli-menu-preset.dsh-cli-menu-anchor-left { left: 8px; right: auto; }
.dsh-cli-menu-preset.dsh-cli-menu-anchor-right { right: 8px; left: auto; }
.dsh-cli-menu-preset .dsh-cli-overlay-head { flex: none; display: flex; align-items: center;
  gap: 8px; margin: 0; padding: 10px 12px 4px; font-size: 13px; line-height: 20px;
  color: var(--dsw-alias-label-primary); letter-spacing: 0; }
.dsh-cli-menu-preset .dsh-cli-overlay-head-title { flex: 1 1 auto; min-width: 0; font-size: 13px;
  line-height: 20px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-menu-head-hint { flex: 0 0 auto; font-size: 12px; line-height: 20px; font-weight: 400;
  color: var(--dsw-alias-label-tertiary, #81858c); }
.dsh-cli-menu-list { display: flex; flex-direction: column; box-sizing: border-box;
  padding: 6px; max-height: min(42vh, 360px); overflow-y: auto; }
/* Provider titles: a 24px line with 6px above/below, secondary colour and a
   4px gap between groups. Never a row: no focus ring, no hover, no check. */
.dsh-cli-menu-group { display: block; flex: none; box-sizing: border-box; padding: 6px 12px;
  font-size: 12px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-secondary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-menu-group:not(:first-child) { margin-top: 4px; }
.dsh-cli-menu-row { display: flex; flex: none; align-items: center; box-sizing: border-box; width: 100%;
  height: 32px; margin: 0; padding: 0 12px; border: 0; border-radius: 8px; background: none;
  color: var(--dsw-alias-label-primary); font-family: inherit; font-size: 13px; line-height: 20px;
  font-weight: 400; text-align: left; cursor: pointer; outline: none; }
.dsh-cli-menu-row:focus, .dsh-cli-menu-row:focus-visible { outline: none; }
.dsh-cli-menu-row:hover { background: #f5f6f8; }
.dsh-cli-menu-row.is-active { background: #eceef1; }
.dsh-cli-menu-row.is-active:hover { background: #eceef1; }
.dsh-cli-menu-row-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; font-family: inherit; font-size: 13px; line-height: 20px; }
.dsh-cli-menu-row-label, .dsh-cli-menu-check { font-family: inherit; }
.dsh-cli-menu-check { flex: 0 0 auto; width: 16px; text-align: right; font-size: 13px;
  line-height: 20px; color: var(--dsw-alias-label-secondary); }
.dsh-cli-menu-foot { box-sizing: border-box; padding: 4px 12px 8px; font-size: 12px; line-height: 20px;
  color: var(--dsw-alias-label-tertiary, #81858c); }
.dsh-cli-menu-empty { padding: 10px 12px; font-size: 13px; line-height: 20px;
  color: var(--dsw-alias-label-secondary); }
/* The one divider a preset menu keeps: the rule above the effort row. */
.dsh-cli-menu-rule { box-sizing: border-box; height: 0; margin: 0;
  border-top: 0.5px solid var(--dcli-rule); }
/* The model menu's horizontal effort selector: same 32px row, same 12px inset,
   same 13/20 type as a menu row; only the parts differ (secondary label, two
   20px step buttons hugging a primary-colour value). */
.dsh-cli-menu-after { box-sizing: border-box; padding: 0 6px; }
.dsh-cli-menu-effort { display: flex; align-items: center; gap: 4px; box-sizing: border-box;
  width: 100%; height: 32px; padding: 0 12px; margin: 0;
  font-family: inherit; font-size: 13px; line-height: 20px; }
.dsh-cli-menu-effort-label { flex: 0 0 auto; margin-right: 8px;
  color: var(--dsw-alias-label-secondary); }
.dsh-cli-menu-effort-value { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; color: var(--dsw-alias-label-primary); }
.dsh-cli-menu-effort.is-disabled .dsh-cli-menu-effort-value { color: var(--dsw-alias-label-tertiary, #81858c); }
.dsh-cli-menu-effort-step { display: inline-flex; align-items: center; justify-content: center;
  flex: 0 0 auto; width: 20px; height: 20px; margin: 0; padding: 0;
  border: 0; border-radius: 4px; background: none; outline: none; cursor: pointer;
  color: var(--dsw-alias-label-secondary); font-family: inherit; font-size: 13px; line-height: 20px; }
.dsh-cli-menu-effort-step:hover { background: #f5f6f8; color: var(--dsw-alias-label-primary); }
.dsh-cli-menu-effort-step:focus, .dsh-cli-menu-effort-step:focus-visible { outline: none; }
.dsh-cli-menu-effort-step:disabled { cursor: default; opacity: .45; background: none; }
.dsh-cli-overlay-head { flex: none; display: flex; align-items: baseline; gap: 10px; font-size: 11px;
  color: var(--dsw-alias-label-secondary); margin-bottom: 4px; letter-spacing: .04em; }
.dsh-cli-overlay-head-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dsh-cli-overlay-head-scope { flex: 0 0 auto; color: var(--dsw-alias-brand-primary); opacity: .9; }
.dsh-cli-matches button { display: block; box-sizing: border-box; width: 100%; text-align: left; background: none; border: 0;
  color: var(--dsw-alias-label-primary); font: inherit; padding: 1px 0; cursor: pointer;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dsh-cli-hist { display: flex; flex: 1 1 auto; gap: 12px; align-items: stretch; min-height: 0; max-height: min(46vh, 420px); overflow: hidden; }
.dsh-cli-hist-left { flex: 1 1 auto; min-width: 0; min-height: 0; overflow-y: auto; overflow-x: hidden;
  padding-right: 4px; display: flex; flex-direction: column; gap: 4px; }
.dsh-cli-hist .dsh-cli-matches { max-height: none; overflow: visible; }
/* A focused history row is marked by the highlight only: the browser's focus
   ring painted a pair of square brackets around the row (no background, no
   radius). */
.dsh-cli-hist-left button:focus, .dsh-cli-hist-left button:focus-visible { outline: none; }
.dsh-cli-hist-left .dsh-cli-matches button.dsh-cli-match-active { border-radius: 6px; }
.dsh-cli-hist .dsh-cli-matches button { display: flex; align-items: baseline; min-width: 0; }
.dsh-cli-hist-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-hist-images { flex: 0 0 auto; margin-left: 6px; padding: 0 5px; border-radius: 4px;
  font-size: 10.5px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); }
.dsh-cli-hist-left > .dsh-cli-empty { margin: 4px 0; }
.dsh-cli-hist-more { font-size: 11px; opacity: 0.6; }
.dsh-cli-hist-searching { font-size: 11px; opacity: 0.55; padding: 2px 0; }
/* 1.0.30: the history overlay is ONE flat list and the list is its only
   scroller. The highlighted row itself shows the full text (the CSS below
   wraps it), so there is no second pane to keep in sync. */
.dsh-cli-hist-flat { display: flex; flex-direction: column; align-items: stretch; gap: 6px;
  flex: 1 1 auto; min-height: 0; max-height: none; overflow: hidden; }
.dsh-cli-hist-flat .dsh-cli-hist-list { flex: 1 1 auto; min-height: 0; max-height: none;
  overflow-y: auto; overflow-x: hidden; }
.dsh-cli-hist-flat .dsh-cli-hist-list button { display: flex; align-items: baseline; gap: 8px;
  min-width: 0; padding: 2px 6px; border-radius: 6px; }
/* Focus and selection are the same thing here: the browser ring painted
   square brackets around the row, so it is removed and the highlight carries
   the state. */
.dsh-cli-hist-flat .dsh-cli-hist-list button:focus,
.dsh-cli-hist-flat .dsh-cli-hist-list button:focus-visible { outline: none; }
.dsh-cli-hist-flat .dsh-cli-hist-list button.dsh-cli-match-active { border-left: 0; padding-left: 6px;
  border-radius: 6px; box-shadow: none;
  background: var(--dcli-surface-2, var(--dsw-alias-bg-layer-2, #f6f7f9)); }
/* The highlighted row is the full-text view: it wraps instead of truncating,
   so a prompt with newlines is readable in place. */
.dsh-cli-hist-flat .dsh-cli-hist-list button.dsh-cli-match-active .dsh-cli-hist-text {
  white-space: pre-wrap; overflow: visible; text-overflow: clip; }
.dsh-cli-hist-keys { flex: none; font-size: 11px; line-height: 18px; padding-top: 2px;
  color: var(--dsw-alias-label-tertiary, #81858c); white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis; }
.dsh-cli-search { width: 100%; border: 0; outline: 0; background: transparent;
  color: var(--dsw-alias-label-primary); font: inherit; padding: 0 0 4px; }
.dsh-cli-search::placeholder { color: var(--dsw-alias-state-idle-primary); }
.dsh-cli-matches { max-height: 168px; overflow-y: auto; }
/* The / palette is a keyboard surface, not a four-row suggestion list: at
   168px it showed seven rows and the rest could only be reached by typing.
   It is the one list that gets the tall cap (10+ rows on a 600px window, all
   rows on a tall one); every other .dsh-cli-matches list keeps 168px. A
   max-height (not height) keeps the menu content-sized for a short query,
   and the menu box itself drops its 42vh cap below so it cannot cut the list. */
.dsh-cli-matches.dsh-cli-palette { max-height: min(60vh, 560px); }
.dsh-cli-menu.dsh-cli-menu-palette { max-height: none; }
.dsh-cli-matches button.dsh-cli-match-active { background: var(--dcli-surface-2, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary);
  border-left: 2px solid var(--dsw-alias-brand-primary); padding-left: 8px; border-radius: 4px;
  box-shadow: inset 0 0 0 1px var(--dcli-border); }
.dsh-cli-matches button:hover { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.dsh-cli-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dcli-radius);
  padding: var(--dcli-card-pad); margin: 6px 0; font-family: inherit; font-size: 13px;
  line-height: var(--dcli-lh); }
.dsh-cli-card.user { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l2); }
.dsh-cli-card.assistant { background: var(--dsw-alias-bg-layer-1); display: block;
  align-self: stretch; width: 100%; max-width: 100%; box-sizing: border-box; }
.dsh-cli-card.meta { border: 0; padding: 0; margin: 2px 0; }
.dsh-cli-p { margin: 0 0 4px; }
.dsh-cli-h { margin: 8px 0 3px; font-weight: 600; }
.dsh-cli-h1 { font-size: 16px; }
.dsh-cli-h2 { font-size: 15px; }
.dsh-cli-h3 { font-size: 14px; }
.dsh-cli-h4 { font-size: 13px; }
.dsh-cli-h5 { font-size: 12px; }
.dsh-cli-h6 { font-size: 11px; }
/* The mode switcher lives in the composer bar, right of the input and left of
   the model chip. One metric set, taken from the menu row it opens: 24px line,
   12px type, 8px side padding, a 6px highlight on the active label. */
.dsh-cli-mode-switch { display: inline-flex; align-items: center; gap: 2px; flex: none;
  height: 24px; max-width: 100%; white-space: nowrap; }
.dsh-cli-mode-switch button.dsh-cli-mode { flex: 0 0 auto; height: 24px; min-width: 24px; margin: 0; padding: 0 6px;
  border: 0; border-radius: 6px; background: transparent; cursor: pointer;
  color: var(--dsw-alias-label-tertiary, #81858c); font-family: var(--dcli-ui-font);
  font-size: 11px; line-height: 24px; font-weight: 400; opacity: .9; }
.dsh-cli-mode-switch button.dsh-cli-mode:hover { background: var(--dsw-alias-bg-layer-1, #f5f6f8); color: var(--dsw-alias-label-secondary); opacity: 1; }
/* The active label is weight plus primary ink now: the grey block made the row
   read louder than the text it sits under. */
.dsh-cli-mode-switch button.dsh-cli-mode.active { background: transparent; color: var(--dsw-alias-label-primary); font-weight: 600; opacity: 1; }
.dsh-cli-mode-pick { position: relative; flex: none; display: inline-flex; }
.dsh-cli-mode-toggle { height: 24px; min-width: 24px; padding: 0 6px; border: 0; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-tertiary, #81858c); font-family: var(--dcli-ui-font);
  font-size: 11px; line-height: 24px; cursor: pointer; }
.dsh-cli-mode-toggle:hover, .dsh-cli-mode-toggle[aria-expanded="true"] { background: #eceef1; color: var(--dsw-alias-label-primary); }
.dsh-cli-mode-menu { position: absolute; right: 0; bottom: calc(100% + 6px); z-index: 22;
  width: 152px; box-sizing: border-box; padding: 0; border: 1px solid var(--dcli-border);
  border-radius: 12px; overflow: hidden; background: var(--dcli-surface);
  box-shadow: 0 -8px 28px var(--dcli-shadow-2), 0 0 0 0.5px var(--dcli-rule); }
.dsh-cli-mode-menu .dsh-cli-menu-list { max-height: 220px; }
.dsh-cli-bar-version { opacity: 0.55; margin-left: 4px; flex: none; }
.dsh-cli-bar-vim { color: inherit; }
.dsh-cli-bar-vim.is-normal { color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-bar-notice { color: var(--dsw-alias-state-error-primary); max-width: 40ch;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-bar button.dsh-cli-bar-button-flush { margin-left: 0; }
.dsh-cli-bar button.dsh-cli-bar-button-gap { margin-left: 6px; }
.dsh-cli-empty-hint { margin-top: 6px; opacity: 0.8; }
.dsh-cli-img { max-width: 320px; max-height: 220px; border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1); margin: 4px 0; display: block; }
.dsh-cli-file-view { max-height: 320px; overflow: auto; }
.dsh-cli-file-foot { display: flex; justify-content: space-between; align-items: center; gap: 12px;
  font-size: 11px; opacity: 0.75; padding-top: 6px; }
.dsh-cli-pre { background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 6px; padding: 6px 8px; margin: 4px 0; font-size: 11px;
  font-family: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; overflow-x: hidden; }
.dsh-cli-add { color: var(--dsw-alias-state-success-primary); }
.dsh-cli-del { color: var(--dsw-alias-state-error-primary); }
.dsh-cli-hunk { color: var(--dsw-alias-label-secondary); }
.dsh-cli-code { background: var(--dsw-alias-bg-base); border-radius: 3px; padding: 0 3px; font-size: .95em; }
.dsh-cli-table-wrap { width: 100%; overflow-x: auto; }
.dsh-cli-table { width: 100%; border-collapse: collapse; margin: 4px 0; font-size: 12.5px; }
.dsh-cli-table th, .dsh-cli-table td { border: 1px solid var(--dsw-alias-border-l1); padding: 3px 10px; text-align: left; }
.dsh-cli-table th { background: var(--dsw-alias-bg-layer-2); font-weight: 600; }
.dsh-cli-list { margin: 0 0 4px 16px; padding: 0; }
.dsh-cli-quote { margin: 6px 0; padding-left: 10px; border-left: 2px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary); }
.dsh-cli-html { border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; margin: 6px 0; overflow: hidden; }
.dsh-cli-html-bar { display: flex; align-items: center; gap: 8px; padding: 2px 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 11px; }
.dsh-cli-html-bar button { margin-left: auto; background: none; border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 4px; color: var(--dsw-alias-label-secondary); font: inherit; padding: 0 6px; cursor: pointer; }
.dsh-cli-frame { display: block; width: 100%; height: 220px; border: 0; background: var(--dcli-surface); }
.dsh-cli-more { background: none; border: 0; color: var(--dsw-alias-brand-primary); font: inherit;
  font-size: 11px; padding: 0 4px; cursor: pointer; }
.dsh-cli-link { color: var(--dsw-alias-brand-primary); text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
/* native transcript: the DSH chat surface, not a terminal.
   Every number below is the getComputedStyle reading from the host chat in the
   isolated instance at 1440x900 (see the 1.0.5 changelog); where the host
   exposes a token it is used instead of the raw value. */
.dsh-cli-native { white-space: normal;
  font-family: -apple-system, "system-ui", "Segoe UI", "PingFang SC", "Helvetica Neue", sans-serif;
  font-size: 14px; line-height: 24px; color: var(--dsw-alias-label-primary); }
.dsh-cli-native-user { display: flex; justify-content: flex-end; margin: 16px 0 0; }
/* measured: #EDF3FE, radius 20, padding 10/16, no border, 14/22. The cap is
   relative to the full-width column: 82% of whatever the pane gives us. */
.dsh-cli-native-bubble { max-width: min(100%, 82%); padding: 10px 16px;
  border: 0; border-radius: 20px; background: var(--dcli-bubble);
  white-space: pre-wrap; font-size: 14px; line-height: 22px; word-break: break-word; }
/* Attachments keep their intrinsic ratio: no width/height are forced, CSS only
   caps the height at 120px and lets object-fit contain a clamped panorama.
   Several images wrap; the badge appears only when there is more than one. */
.dsh-cli-thumbs { position: relative; display: flex; flex-wrap: wrap; gap: 8px;
  margin: 8px 0 0; max-width: 100%; }
.dsh-cli-native-bubble .dsh-cli-thumbs:first-child { margin-top: 0; }
.dsh-cli-thumb { display: block; flex: 0 0 auto; max-width: 100%; padding: 0; border: 0;
  border-radius: 8px; background: none; cursor: zoom-in; line-height: 0; font: inherit; }
.dsh-cli-thumb:focus, .dsh-cli-thumb:focus-visible { outline: none; }
.dsh-cli-thumb-img { display: block; box-sizing: border-box; width: auto; height: auto; max-width: 100%; max-height: 120px;
  object-fit: contain; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dcli-surface-2); }
.dsh-cli-thumb-img { min-width: 96px; min-height: 96px; object-fit: contain; }
.dsh-cli-thumb { min-width: 96px; min-height: 96px; }
.dsh-cli-thumb-fallback { display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 6px; box-sizing: border-box; width: 168px; max-width: 100%;
  height: 120px; padding: 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary);
  font-size: 11px; line-height: 1.4; }
.dsh-cli-thumb-icon { font-size: 24px; line-height: 1; }
.dsh-cli-thumb-name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-thumbs-count { position: absolute; top: -6px; right: -6px; min-width: 18px; height: 18px;
  padding: 0 5px; box-sizing: border-box; border-radius: 9px; background: var(--dsw-alias-label-primary);
  color: var(--dcli-surface); font-family: var(--dcli-ui-font); font-size: 11px; line-height: 18px;
  text-align: center; }
/* The large preview is painted in .dsh-cli-layer: absolute, so it never
   pushes the transcript, the composer or the scroller. */
.dsh-cli-lightbox { position: absolute; inset: 0; z-index: 30; pointer-events: auto;
  display: flex; align-items: center; justify-content: center; padding: 24px;
  background: rgba(12, 14, 18, 0.72); font-family: var(--dcli-ui-font); }
.dsh-cli-lightbox-img { display: block; width: auto; height: auto;
  max-width: calc(100% - 96px); max-height: calc(100% - 96px); object-fit: contain;
  border-radius: 8px; background: #fff; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35); }
.dsh-cli-lightbox-top { position: absolute; top: 12px; left: 16px; right: 16px;
  display: flex; align-items: center; gap: 12px; color: #fff;
  font-size: 13px; line-height: 20px; }
.dsh-cli-lightbox-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; opacity: 0.9; }
.dsh-cli-lightbox-count { flex: none; opacity: 0.7; font-variant-numeric: tabular-nums; }
.dsh-cli-lightbox-close { flex: none; width: 28px; height: 28px; border: 0; border-radius: 8px;
  background: rgba(255, 255, 255, 0.14); color: #fff; font: inherit; font-size: 18px;
  line-height: 1; cursor: pointer; }
.dsh-cli-lightbox-close:hover { background: rgba(255, 255, 255, 0.24); }
.dsh-cli-lightbox-nav { position: absolute; top: 50%; transform: translateY(-50%); width: 36px;
  height: 36px; border: 0; border-radius: 50%; background: rgba(255, 255, 255, 0.14);
  color: #fff; font: inherit; font-size: 22px; line-height: 1; cursor: pointer; }
.dsh-cli-lightbox-nav:hover { background: rgba(255, 255, 255, 0.24); }
.dsh-cli-lightbox-prev { left: 16px; }
.dsh-cli-lightbox-next { right: 16px; }
.dsh-cli-lightbox-fallback { display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 8px; box-sizing: border-box; width: min(420px, 80%);
  padding: 28px; border-radius: 12px; background: #fff; color: #444;
  font-size: 13px; line-height: 20px; text-align: center; }
.dsh-cli-lightbox-icon { font-size: 40px; line-height: 1; }
.dsh-cli-lightbox-note { font-size: 12px; color: #888; }
/* Assistant content is a full-width block. It is never fit-content or
   inline-block: a shrinking box wraps a short streaming delta at its minimum
   content width (2-4 characters per line). */
.dsh-cli-native-answer { display: block; margin: 16px 0 0; align-self: stretch;
  width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; }
.dsh-cli-native-answer > * { max-width: 100%; }
.dsh-cli-native-answer > :first-child { margin-top: 0; }
/* Streaming fallback: a half-parsed markdown source renders as one plain
   pre-wrap block instead of several fragments. */
.dsh-cli-native-stream { display: block; width: 100%; max-width: 100%; white-space: pre-wrap;
  word-break: break-word; }
.dsh-cli-native .dsh-cli-p { margin: 16px 0 0; white-space: pre-wrap; }
.dsh-cli-native .dsh-cli-h { margin: 32px 0 16px; font-weight: 700; line-height: 1.4; }
.dsh-cli-native .dsh-cli-h1 { font-size: 21px; line-height: 30px; }
.dsh-cli-native .dsh-cli-h2 { font-size: 19px; line-height: 28px; }
.dsh-cli-native .dsh-cli-h3 { font-size: 18px; line-height: 26px; }
.dsh-cli-native .dsh-cli-h4, .dsh-cli-native .dsh-cli-h5, .dsh-cli-native .dsh-cli-h6 {
  margin: 16px 0 0; font-size: 14px; line-height: 24px; font-weight: 600; }
.dsh-cli-native .dsh-cli-list { margin: 16px 0 0; padding-left: 18px; }
.dsh-cli-native .dsh-cli-list li { margin: 0; }
.dsh-cli-native .dsh-cli-list li + li { margin-top: 6px; }
.dsh-cli-native .dsh-cli-quote { margin: 16px 0 0; padding: 0 0 0 14px;
  border-left: 2px solid var(--dcli-rule); color: var(--dsw-alias-label-primary); }
.dsh-cli-native .dsh-cli-table { width: 100%; margin: 16px 0 0; font-size: 13px; line-height: 22px;
  border-collapse: collapse; }
.dsh-cli-native .dsh-cli-table th, .dsh-cli-native .dsh-cli-table td { padding: 10px 16px;
  border: 0; border-bottom: 0.5px solid var(--dsw-alias-border-l2, #0000001a); text-align: left;
  background: transparent; vertical-align: top; }
.dsh-cli-native .dsh-cli-table th { font-weight: 500;
  border-bottom-color: var(--dsw-alias-border-l3, #0000001f); }
.dsh-cli-native .dsh-cli-table tr > :first-child { padding-left: 0; }
.dsh-cli-native .dsh-cli-table tr > :last-child { padding-right: 0; }
.dsh-cli-native .dsh-cli-table tbody tr:nth-child(even) { background: transparent; }
.dsh-cli-native .dsh-cli-code { background: var(--dcli-code-inline);
  border: 0.5px solid var(--dcli-rule); border-radius: 8px; padding: 0 5px;
  font-size: 0.875em; font-family: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.dsh-cli-native .dsh-cli-link { color: var(--dsw-alias-brand-primary); }
.dsh-cli-native-code { margin: 16px 0 11px; border: 0; border-radius: 16px; overflow: hidden;
  background: var(--dcli-code-bg); }
.dsh-cli-native-code-bar { display: flex; align-items: center; gap: 12px; padding: 9px 14px;
  background: var(--dcli-code-bg); border-bottom: 0; border-radius: 16px 16px 0 0;
  font-size: 11px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-cli-native-code-lang { flex: 1 1 auto; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-native-code-copy { margin-left: auto; background: none; border: 0; border-radius: 8px;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px;
  padding: 0 4px; cursor: pointer; }
.dsh-cli-native-code-copy:hover { color: var(--dsw-alias-brand-primary); }
.dsh-cli-native-code-pre { margin: 0; padding: 6px 22px 20px; overflow-x: auto;
  font-family: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; line-height: 19px; color: var(--dsw-alias-label-primary); }
.dsh-cli-native-think { margin: 0; font-size: 13px; line-height: 24px;
  color: var(--dsw-alias-label-secondary); }
.dsh-cli-native-think, .dsh-cli-native-tool-result, .dsh-cli-native-output { display: block; width: 100%; box-sizing: border-box; }
.dsh-cli-native-think > summary, .dsh-cli-native-tool-result > summary, .dsh-cli-native-output > summary { display: block; min-width: 0; }
.dsh-cli-native-think-body, .dsh-cli-native-tool-pre { width: 100%; box-sizing: border-box; }
.dsh-cli-native-output { margin: 0; font-size: 13px; line-height: 24px; color: var(--dsw-alias-label-secondary); }
.dsh-cli-native-output > summary { cursor: pointer; list-style: none; padding: 0; }
.dsh-cli-native-output > summary::-webkit-details-marker { display: none; }
.dsh-cli-native-output > summary::before { content: '\\25B8 '; opacity: .7; }
.dsh-cli-native-output[open] > summary::before { content: '\\25BE '; }
.dsh-cli-pulse { color: var(--dsw-alias-brand-primary); animation: dsh-cli-pulse 1.4s ease-in-out infinite; }
@keyframes dsh-cli-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
.dsh-cli-native-think > summary { cursor: pointer; list-style: none; padding: 0; }
.dsh-cli-native-think > summary::-webkit-details-marker { display: none; }
.dsh-cli-native-think > summary::before { content: '\\25B8 '; opacity: .7; }
.dsh-cli-native-think[open] > summary::before { content: '\\25BE '; }
.dsh-cli-native-think-body { margin: 2px 0 0; padding: 0 0 0 14px;
  border-left: 2px solid var(--dcli-rule); color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap; font-size: 13px; line-height: 22px; }
/* one 24px line: 16px icon, 13/24 title, 2px dot, 13/24 summary */
.dsh-cli-native-tool { margin: 0; border: 0; border-radius: 0; background: transparent; overflow: visible; }
/* Native tool cards, shaped by tool family (INFO-05…INFO-12). Head stays the
   24px row; everything below it is the card body. */
.dsh-cli-native-tool { margin: 2px 0 6px; }
.dsh-cli-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.dsh-cli-native-tool-dot.is-error { background: var(--dsw-alias-state-error-primary); opacity: 1; }
.dsh-cli-tool-status { flex: 0 0 auto; margin-left: auto; font-size: 11.5px; line-height: 16px;
  color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dsh-cli-tool-status.is-running { color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-tool-status.is-error { color: var(--dsw-alias-state-error-primary); }
.dsh-cli-tool-fields { display: grid; grid-template-columns: max-content minmax(0, 1fr);
  align-items: baseline; gap: 2px 12px; margin: 2px 0 6px; padding: 0 0 0 22px;
  font-size: 12px; line-height: 18px; }
.dsh-cli-tool-field { display: contents; }
.dsh-cli-tool-dt { color: var(--dsw-alias-label-secondary); font-size: 11.5px; line-height: 18px; }
.dsh-cli-tool-dd { margin: 0; min-width: 0; color: var(--dsw-alias-label-primary);
  white-space: pre-wrap; word-break: break-word; }
.dsh-cli-tool-dd.is-mono { font-family: var(--dcli-mono); font-size: 11.5px; }
.dsh-cli-tool-block { margin: 2px 0 6px; padding-left: 22px; }
.dsh-cli-tool-block > summary { cursor: pointer; list-style: none; font-size: 11.5px;
  line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsh-cli-tool-block > summary::-webkit-details-marker { display: none; }
.dsh-cli-tool-block > summary::before { content: '\\203A  '; opacity: .8; }
.dsh-cli-tool-block[open] > summary::before { content: '\\25BE  '; opacity: .8; }
.dsh-cli-tool-block-body { margin: 4px 0 0; padding: 6px 10px; max-height: 240px; overflow: auto;
  border-radius: 8px; background: var(--dcli-code-bg); font-family: var(--dcli-mono);
  font-size: 11.5px; line-height: 18px; white-space: pre-wrap; word-break: break-word; }
.dsh-cli-tool-todos { list-style: none; margin: 4px 0 0; padding: 0; }
.dsh-cli-tool-todo { display: flex; gap: 6px; font-size: 12px; line-height: 18px; }
.dsh-cli-tool-todo.is-done { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
.dsh-cli-tool-todo.is-active { color: var(--dsw-alias-label-primary); }
.dsh-cli-tool-todo-mark { flex: 0 0 auto; opacity: .8; }
/* INFO-20 todos: shared by native (block), cards (card) and log (☐/☑ rows). */
.dsh-cli-todo-block { margin: 8px 0; }
.dsh-cli-todo-card { margin: 6px 0; background: var(--dsw-alias-bg-layer-1); }
.dsh-cli-todo-head { display: flex; align-items: baseline; gap: 8px; }
.dsh-cli-todo-title { flex: 1 1 auto; font-size: 12.5px; line-height: 20px; color: var(--dsw-alias-label-primary); }
.dsh-cli-todo-list { list-style: none; margin: 2px 0 0; padding: 0; }
.dsh-cli-todo-item { display: flex; gap: 6px; font-size: 12.5px; line-height: 19px; }
.dsh-cli-todo-item.is-done { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
.dsh-cli-todo-item.is-active { color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-todo-item.is-pending { color: var(--dsw-alias-label-secondary); }
.dsh-cli-todo-mark { flex: 0 0 auto; opacity: .85; }
.dsh-cli-todo-more { margin: 2px 0 0; border: 0; background: none; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 11.5px; line-height: 16px; cursor: pointer; padding: 0; text-decoration: underline; }
.dsh-cli-todo-more:hover { color: var(--dsw-alias-brand-primary); }
.dsh-cli-log-todo { margin: 6px 0; }
.dsh-cli-log-todo-head { color: var(--dsw-alias-label-secondary); }
.dsh-cli-log-todo-list { margin: 0; }
.dsh-cli-log-todoitem { padding-left: 2ch; }
/* INFO-17 background jobs: one card per jobId in every mode. */
.dsh-cli-job-card { margin: 6px 0; padding: 6px 10px; border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px; background: var(--dsw-alias-bg-layer-1); }
.dsh-cli-job-card.is-running { border-color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-job-card.is-failed { border-color: var(--dsw-alias-state-error-primary); }
.dsh-cli-job-head { display: flex; align-items: baseline; gap: 8px; }
.dsh-cli-job-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; font-size: 12.5px; line-height: 20px; }
.dsh-cli-job-status { flex: 0 0 auto; font-size: 11.5px; color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums; }
.dsh-cli-job-card.is-running .dsh-cli-job-status { color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-job-card.is-failed .dsh-cli-job-status { color: var(--dsw-alias-state-error-primary); }
.dsh-cli-job-details { margin-top: 2px; }
.dsh-cli-job-details > summary { list-style: none; cursor: pointer; font-size: 11.5px;
  color: var(--dsw-alias-label-secondary); }
.dsh-cli-job-details > summary::-webkit-details-marker { display: none; }
.dsh-cli-job-details > summary::before { content: '\\25B8 '; opacity: .7; }
.dsh-cli-job-details[open] > summary::before { content: '\\25BE '; }
.dsh-cli-job-body { margin: 2px 0 0; font: inherit; font-size: 11.5px; line-height: 18px;
  white-space: pre-wrap; color: var(--dsw-alias-label-secondary); max-height: 200px; overflow: auto; }
.dsh-cli-log-jobhead { color: var(--dsw-alias-label-primary); }
.dsh-cli-log-job.is-done .dsh-cli-log-jobhead { color: var(--dsw-alias-label-secondary); }
/* INFO-14 failed/interrupted turns: red vs amber, never the dim notice. */
.dsh-cli-row.warn { color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-turnfail.is-error { color: var(--dsw-alias-state-error-primary); }
.dsh-cli-turnfail.is-interrupted { color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-native-note.dsh-cli-turnfail.is-error { color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary); }
.dsh-cli-native-note.dsh-cli-turnfail.is-interrupted { color: var(--dsw-alias-state-warn-primary);
  border-color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-tool-result { margin: 4px 0; padding: 4px 8px 6px; border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px; background: var(--dsw-alias-bg-layer-1); }
.dsh-cli-tool-result[data-failed="true"] { border-color: var(--dsw-alias-state-error-primary); }
.dsh-cli-tool-result-bar { display: flex; align-items: center; gap: 8px; }
.dsh-cli-tool-result-label { font-size: 11.5px; line-height: 18px;
  color: var(--dsw-alias-label-secondary); }
.dsh-cli-tool-result[data-failed="true"] .dsh-cli-tool-result-label,
.dsh-cli-tool-result[data-failed="true"] .dsh-cli-tool-result-body,
.dsh-cli-tool-result[data-failed="true"] .dsh-cli-tool-result-line {
  color: var(--dsw-alias-state-error-primary); }
.dsh-cli-tool-result-body { font-size: 12px; line-height: 18px; white-space: pre-wrap;
  word-break: break-word; color: var(--dsw-alias-label-primary); }
.dsh-cli-tool-view { margin-left: auto; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px;
  background: none; color: inherit; font: inherit; font-size: 11px; line-height: 16px;
  padding: 0 6px; cursor: pointer; }
.dsh-cli-tool-view:hover { border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary); }
.dsh-cli-tool-diff { margin: 2px 0 6px 22px; }

.dsh-cli-native-tool-head { display: flex; align-items: center; gap: 6px; height: 24px; padding: 0;
  font-size: 13px; line-height: 24px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dsh-cli-native-tool-icon { flex: 0 0 16px; width: 16px; height: 16px; font-size: 13px;
  line-height: 16px; text-align: center; opacity: 1; }
.dsh-cli-native-tool-name { flex: 0 0 auto; font-family: inherit; color: var(--dsw-alias-label-primary); }
.dsh-cli-native-tool-dot { flex: 0 0 2px; width: 2px; height: 2px; border-radius: 50%;
  background: var(--dsw-alias-label-secondary); opacity: .6; }
.dsh-cli-native-tool-args { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  font-family: inherit; font-size: 13px; }
.dsh-cli-native-tool-result { border-top: 0; }
.dsh-cli-native-tool-result > summary { cursor: pointer; list-style: none; padding: 0;
  font-size: 13px; line-height: 24px; color: var(--dsw-alias-label-secondary); }
.dsh-cli-native-tool-result > summary::-webkit-details-marker { display: none; }
.dsh-cli-native-tool-result > summary::before { content: '\\25B8 '; opacity: .7; }
.dsh-cli-native-tool-result[open] > summary::before { content: '\\25BE '; }
.dsh-cli-native-tool-pre { margin: 4px 0 11px; padding: 6px 22px 20px; border: 0; border-radius: 16px;
  background: var(--dcli-code-bg);
  font-family: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px;
  line-height: 19px; color: var(--dsw-alias-label-secondary); white-space: pre-wrap;
  word-break: break-word; max-height: 320px; overflow: auto; }
.dsh-cli-native-note { margin: 4px 0; padding: 3px 8px; border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 6px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary);
  font-size: 12px; line-height: 1.55; white-space: pre-wrap; }
.dsh-cli-native-note.warn { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }
.dsh-cli-native-note.error { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.dsh-cli-native-meta { display: flex; justify-content: flex-end; margin: 1px 0;
  font-size: 11.5px; color: var(--dsw-alias-state-idle-primary); font-variant-numeric: tabular-nums; }
.dsh-cli-native-img { max-height: 240px; max-width: 100%; border-radius: var(--dcli-radius);
  border: 1px solid var(--dsw-alias-border-l1); }
/* status panel (/status) and the read-only shortcut sheet (?) */
/* One column of sections at its natural height. flex: none keeps the dialog's
   column layout from shrinking it (which clipped the tail); the dialog scrolls
   instead, so no vh cap is written here and the content can use the full
   overlay height. */
.dsh-cli-status { display: flex; flex: none; flex-direction: column; gap: 8px; }
.dsh-cli-status-section { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dcli-radius); padding: 6px 10px; }
.dsh-cli-status-title { font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-label-secondary);
  margin: 0 0 4px; letter-spacing: .04em; }
.dsh-cli-status-pre { margin: 6px 0 0; padding: 6px 8px; border: 1px solid var(--dcli-border); border-radius: 6px;
  background: var(--dcli-surface-2); color: var(--dsw-alias-label-secondary);
  font: 10.5px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow: auto; }
.dsh-cli-status-row { display: flex; gap: 10px; font-size: 12px; line-height: 1.7; }
.dsh-cli-status-k { flex: 0 0 9ch; color: var(--dsw-alias-label-secondary); }
.dsh-cli-status-v { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-cli-status-list { margin: 0; padding-left: 1.2em; font-size: 12px; line-height: 1.7;
  color: var(--dsw-alias-label-secondary); }
.dsh-cli-keys { display: grid; grid-template-columns: max-content 1fr max-content 1fr;
  gap: 2px 16px; font-size: 12px; line-height: 1.7; align-items: baseline; }
.dsh-cli-keys-key { color: var(--dsw-alias-label-primary); white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.dsh-cli-keys-desc { color: var(--dsw-alias-label-secondary); }
.dsh-cli-hist-time { flex: 0 0 auto; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; margin-right: 8px; white-space: nowrap; }
`

    // The conversation-header entry point is the one `>_` button that can exist
    // without a mounted panel, so its stylesheet travels with it.
    const HEADER_CSS = `
.dsh-cli-open-button { font: inherit; font-size: 11px; padding: 1px 8px; margin-right: 4px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 4px; background: none;
  color: var(--dsw-alias-label-secondary); cursor: pointer; }
`

    // The optional sidebar session list (`localStorage['dsh-cli.sidebar']='cli'`).
    // Metrics follow the panel's measured sidebar: 28px rows, 12px start pad,
    // 13/20 titles, 11px secondary group labels.
    const SIDEBAR_CSS = `
.dsh-cli-sb { display:flex; flex-direction:column; flex:1 1 auto; box-sizing:border-box;
  min-height:0; max-height:100cqh;
  font-size:13px; line-height:20px; color:var(--dsw-alias-label-primary,#1d2126);
  -webkit-user-select:none; user-select:none; }
.dsh-cli-sb-scroll { flex:1 1 auto; min-height:0; overflow-y:auto; overflow-x:hidden;
  overscroll-behavior:contain; padding:0 0 10px; }
.dsh-cli-sb-section { display:flex; flex-direction:column; }
.dsh-cli-sb-head { display:flex; align-items:center; gap:6px; box-sizing:border-box;
  min-height:22px; margin:8px 0 2px; padding:0 12px; font-size:11px; line-height:22px;
  color:var(--dsw-alias-label-secondary,#6b7280); letter-spacing:.02em; }
.dsh-cli-sb-head.pinned { color:var(--dsw-alias-label-secondary,#6b7280); }
.dsh-cli-sb-head-label { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dsh-cli-sb-head-count { flex:none; font-variant-numeric:tabular-nums; opacity:.85; }
.dsh-cli-sb-caret { flex:none; width:16px; height:16px; display:inline-flex; align-items:center;
  justify-content:center; border:0; padding:0; margin:0; background:none; color:inherit;
  font:inherit; cursor:pointer; }
.dsh-cli-sb-arch-toggle { display:flex; align-items:center; gap:6px; width:100%; box-sizing:border-box;
  min-height:22px; margin:8px 0 2px; padding:0 12px; border:0; background:none; font:inherit;
  font-size:11px; line-height:22px; color:var(--dsw-alias-label-secondary,#6b7280);
  letter-spacing:.02em; cursor:pointer; }
.dsh-cli-sb-arch-toggle:hover { color:var(--dsw-alias-label-primary,#1d2126); }
.dsh-cli-sb-row { display:flex; align-items:center; gap:6px; box-sizing:border-box;
  height:28px; margin:0 4px; padding:0 8px 0 12px; border:0; border-radius:6px;
  background:none; color:var(--dsw-alias-label-primary,#1d2126); font:inherit;
  text-align:left; cursor:pointer; }
.dsh-cli-sb-row:hover { background:var(--dsw-alias-interactive-bg-hover,#f3f4f6); }
.dsh-cli-sb-row.selected { background:var(--dsw-alias-interactive-bg-hover,#eef1f5); }
.dsh-cli-sb-row.archived { color:var(--dsw-alias-label-secondary,#6b7280); }
.dsh-cli-sb-row.drop-before { box-shadow:inset 0 2px 0 var(--dsw-alias-state-business-primary,#3b82f6); }
.dsh-cli-sb-row.drop-after { box-shadow:inset 0 -2px 0 var(--dsw-alias-state-business-primary,#3b82f6); }
.dsh-cli-sb-title { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis;
  white-space:nowrap; font-size:13px; line-height:20px; }
.dsh-cli-sb-time { flex:none; font-size:11px; line-height:20px; color:var(--dsw-alias-label-tertiary,#9aa3b2);
  font-variant-numeric:tabular-nums; white-space:nowrap; }
.dsh-cli-sb-dot { flex:none; width:6px; height:6px; border-radius:50%;
  background:var(--dsw-alias-state-success-primary,#22c55e); }
.dsh-cli-sb-menu-btn { flex:none; width:18px; height:18px; display:none; align-items:center; justify-content:center;
  border:0; padding:0; margin:0; border-radius:4px; background:none; color:var(--dsw-alias-label-secondary,#6b7280);
  font:inherit; line-height:14px; cursor:pointer; }
.dsh-cli-sb-row:hover .dsh-cli-sb-menu-btn, .dsh-cli-sb-row.menu-open .dsh-cli-sb-menu-btn { display:inline-flex; }
.dsh-cli-sb-rename { flex:1 1 auto; min-width:0; height:22px; box-sizing:border-box; padding:0 6px;
  border:1px solid var(--dsw-alias-border-l1,#d9dde3); border-radius:4px; background:var(--dsw-alias-bg-base,#fff);
  color:inherit; font:inherit; font-size:13px; line-height:20px; outline:none; }
.dsh-cli-sb-rename:focus { border-color:var(--dsw-alias-state-business-primary,#3b82f6); }
.dsh-cli-sb-menu { position:fixed; z-index:60; min-width:132px; padding:4px;
  border:1px solid var(--dsw-alias-border-l1,#e3e6ea); border-radius:8px;
  background:var(--dsw-alias-bg-base,#fff); box-shadow:0 8px 24px rgba(16,24,40,.14); }
.dsh-cli-sb-menu-item { display:flex; align-items:center; width:100%; box-sizing:border-box;
  height:26px; padding:0 8px; border:0; border-radius:5px; background:none; color:inherit;
  font:inherit; font-size:12px; line-height:20px; text-align:left; cursor:pointer; }
.dsh-cli-sb-menu-item:hover { background:var(--dsw-alias-interactive-bg-hover,#f3f4f6); }
.dsh-cli-sb-notice { margin:4px 12px 2px; padding:4px 8px; border-radius:6px;
  background:var(--dsw-alias-bg-layer-1,#f6f7f9); color:var(--dsw-alias-label-secondary,#6b7280);
  font-size:11px; line-height:16px; }
.dsh-cli-sb-empty { padding:8px 12px; color:var(--dsw-alias-label-tertiary,#9aa3b2); font-size:12px; }
.dsh-cli-sb-rail { flex:none; align-items:center; }
.dsh-cli-sb-rail-btn { width:36px; height:36px; display:inline-flex; align-items:center; justify-content:center;
  border:0; border-radius:8px; background:none; color:var(--dsw-alias-label-secondary,#6b7280);
  font:inherit; font-size:12px; font-weight:600; cursor:pointer; }
.dsh-cli-sb-rail-btn:hover { background:var(--dsw-alias-interactive-bg-hover,#f3f4f6); }
`

    // ---------------------------------------------------------------- components

    function PanelIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 18
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M5 7l4.5 5L5 17' }),
        h('path', { d: 'M12.5 17H19' }),
      )
    }

    function formatAge(ms) {
      if (typeof ms !== 'number' || ms <= 0) return ''
      const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000))
      if (minutes < 1) return 'now'
      if (minutes < 60) return `${minutes}m`
      const hours = Math.round(minutes / 60)
      if (hours < 24) return `${hours}h`
      return `${Math.round(hours / 24)}d`
    }

    /**
     * The mode switcher: three small labels in the composer bar, right of the
     * input and left of the model chip. Under 700px of window width it folds
     * into one `▾` button that opens the same three rows in a menu (the row
     * markup is the shared `renderMenuList`, so the metrics cannot drift).
     */
    const MODE_NARROW_AT = 700

    function useWindowNarrow(limit) {
      const [narrow, setNarrow] = React.useState(() => (typeof window !== 'undefined' ? window.innerWidth < limit : false))
      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const measure = () => setNarrow(previous => {
          const next = window.innerWidth < limit
          return previous === next ? previous : next
        })
        measure()
        window.addEventListener('resize', measure)
        return () => window.removeEventListener('resize', measure)
      }, [limit])
      return narrow
    }

    function ModeSwitcher(props) {
      const current = normalizeMode(props.mode)
      const list = Array.isArray(props.modes) && props.modes.length > 0 ? props.modes : MODE_ORDER
      const narrow = useWindowNarrow(MODE_NARROW_AT)
      const [open, setOpen] = React.useState(false)
      React.useEffect(() => { if (!narrow && open) setOpen(false) }, [narrow, open])
      // A click anywhere outside the picker closes it; Escape does too.
      React.useEffect(() => {
        if (!open || typeof document === 'undefined') return undefined
        const close = event => {
          const root = event.target && event.target.closest ? event.target.closest('.dsh-cli-mode-pick') : null
          if (root === null) setOpen(false)
        }
        const escape = event => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('mousedown', close, true)
        document.addEventListener('keydown', escape, true)
        return () => {
          document.removeEventListener('mousedown', close, true)
          document.removeEventListener('keydown', escape, true)
        }
      }, [open])
      if (narrow) {
        return h('div', {
          className: `dsh-cli-mode-pick ${props.className || ''}`.trim(),
          'data-narrow': '1',
        }, [
          h('button', {
            key: 'toggle',
            type: 'button',
            className: 'dsh-cli-mode-toggle',
            title: props.title,
            'aria-label': props.title,
            'aria-haspopup': 'menu',
            'aria-expanded': open ? 'true' : 'false',
            onClick: () => setOpen(previous => !previous),
          }, '\u25BE'),
          open ? h('div', { key: 'menu', className: 'dsh-cli-mode-menu' }, renderMenuList({ h }, {
            items: list.map(id => ({
              label: props.t(MODES[id].labelKey),
              onClick: () => { props.onSelect(id); setOpen(false) },
            })),
            active: list.indexOf(current),
            id: 'mode',
          })) : null,
        ])
      }
      return h('div', {
        className: `dsh-cli-mode-switch ${props.className || ''}`.trim(),
        role: 'group',
        'aria-label': props.title,
        'data-narrow': '0',
      }, list.map(id => h('button', {
        key: id,
        type: 'button',
        className: `dsh-cli-mode${id === current ? ' active' : ''}`,
        'aria-pressed': id === current ? 'true' : 'false',
        title: props.t(MODES[id].labelKey),
        onClick: () => props.onSelect(id),
      }, props.t(MODES[id].labelKey))))
    }

    function pendingTextOf(item) {
      if (typeof item === 'string') return item
      if (!item || typeof item !== 'object') return ''
      for (const key of ['text', 'prompt', 'message', 'input']) {
        if (typeof item[key] === 'string' && item[key] !== '') return item[key]
      }
      const data = item.data && typeof item.data === 'object' ? item.data : {}
      for (const key of ['text', 'prompt', 'message']) {
        if (typeof data[key] === 'string' && data[key] !== '') return data[key]
      }
      for (const blocks of [item.content, data.content, item.parts, data.parts]) {
        if (Array.isArray(blocks)) {
          const text = blocks.map(block => (block && typeof block.text === 'string' ? block.text : '')).join(' ').trim()
          if (text !== '') return text
        }
      }
      return ''
    }

    /**
     * Relative age in the shape Claude Code prints in the history list
     * (`45s ago`, `1m ago`, `1h ago`, `3d ago`).
     * @param at - epoch milliseconds, an ISO string, or undefined.
     * @param now - reference instant, defaults to the current time.
     * @returns the label, or '' when the instant is unknown.
     */
    function relativeAgo(at, now) {
      let value = at
      if (typeof value === 'string') value = Date.parse(value)
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
      const reference = typeof now === 'number' ? now : Date.now()
      const seconds = Math.max(0, Math.round((reference - value) / 1000))
      if (seconds < 60) return `${seconds}s ago`
      const minutes = Math.round(seconds / 60)
      if (minutes < 60) return `${minutes}m ago`
      const hours = Math.round(minutes / 60)
      if (hours < 24) return `${hours}h ago`
      return `${Math.round(hours / 24)}d ago`
    }

    /**
     * Keep a render failure visible instead of letting the panel go blank: an
     * empty main column is indistinguishable from "the click did nothing".
     */
    class CliBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      render() {
        if (this.state.error) {
          const error = this.state.error
          const text = String(error && error.stack || error && error.message || error)
          return h(
            'div',
            { className: 'dsh-cli-root' },
            h('style', null, CSS),
            h('div', { className: 'dsh-cli-crash' }, `${this.props.t ? this.props.t('panel.crashed') : 'CLI panel crashed'}:\n\n${text}`),
          )
        }
        return this.props.children
      }
    }

    /**
     * @param props - `main` slot props (`useSessions`) plus the shared runtime.
     */
    /** Open CLI sessions, kept across panel unmounts so tabs survive navigation. */
    const TABS = { list: [], listeners: new Set() }
    /** BUG2: one submit per gesture (same draft text inside 400ms). */
    /** N2: the rightbar toggle's own on/off. The host column is 0px wide while a
     *  main panel owns the focus, so DOM width is not a reliable open flag; this
     *  lives at module scope so it survives the handover remount. */
    const CHROME_RIGHTBAR = { open: false }
    const TABS_KEY = 'dsh-cli.tabs'
    /* L4/L4b: 20 sessions across the CLI, and a 21st is refused with a notice.
       `TABS.refusal` carries "why" to the mounted panes so the refusal is
       never silent. There is no shift()/eviction path. */
    function useSettings() {
      const [snapshot, setSnapshot] = React.useState(SETTINGS_VALUES)
      React.useEffect(() => {
        const listener = value => setSnapshot(value)
        SETTINGS_LISTENERS.add(listener)
        return () => { SETTINGS_LISTENERS.delete(listener) }
      }, [])
      return snapshot
    }
    const TAB_LIST_MAX = CORE.TABS_MAX
    const TABS_NOTICE = { refusal: '' }
    try {
      const saved = JSON.parse(localStorage.getItem(TABS_KEY) || '[]')
      if (Array.isArray(saved)) {
        TABS.list.push(...saved.filter(id => typeof id === 'string').slice(-settingsValues()['caps.totalTabs']))
        // S3c: the stored list is normalised on load, so the cap is observable
        // even before any tab is added or dropped.
        try { localStorage.setItem(TABS_KEY, JSON.stringify(TABS.list)) } catch { /* optional */ }
      }
    } catch {
      // Storage is optional.
    }
    function touchTabs() {
      try { localStorage.setItem(TABS_KEY, JSON.stringify(TABS.list)) } catch { /* optional */ }
      for (const listener of TABS.listeners) listener()
    }
    function addTab(id) {
      const result = CORE.tabsAppend(TABS.list, id, settingsValues()['caps.totalTabs'])
      if (result.capped === true) {
        TABS_NOTICE.refusal = 'global'
        for (const listener of TABS.listeners) listener()
        return false
      }
      if (result.added !== true) return false
      TABS.list = result.list
      touchTabs()
      return true
    }
    function dropTab(id) {
      const index = TABS.list.indexOf(id)
      if (index < 0) return
      TABS.list.splice(index, 1)
      touchTabs()
    }

    /** Cross-mount intent channel: shortcuts resolve outside React. */
    const INTENT = { kind: null, seq: 0 }
    const INTENT_LISTENERS = new Set()
    const HISTORIES = new Map()
    const historyFor = id => {
      const key = id == null ? '' : String(id)
      if (!HISTORIES.has(key)) HISTORIES.set(key, [])
      return HISTORIES.get(key)
    }
    /** Drafts survive a remount of the panel (the slot may re-render on new events). */
    const DRAFTS = new Map()
    /** Every mounted draft controller, so submitting in one panel clears the same session in the others. */
    const DRAFT_CONTROLLERS = new Set()
    /** Last raw submitted text per session; hydration drops it if an old pane copy survived. */
    const LAST_SUBMITTED = new Map()
    const STORAGE_VERSION_KEY = 'dsh-cli.storage.version'
    const STORAGE_VERSION = 2
    /** Ctrl+S stashes the draft so it can be recalled later. */
    const STASHES = new Map()
    const stashFor = key => {
      if (!STASHES.has(key)) STASHES.set(key, [])
      return STASHES.get(key)
    }
    let PASTE_SEQ = 0
    const nextPasteId = () => ++PASTE_SEQ
    /** Image ids are generated in one place so the token and the payload always agree. */
    let IMAGE_SEQ = 0
    const nextImageId = () => `img-${Date.now().toString(36)}-${(++IMAGE_SEQ).toString(36)}`

    /**
     * Attach dropped files to one panel. Images get a generated id BEFORE the
     * token is written; an id-less payload was pruned by the token filter on the
     * next render, so the chip flashed and disappeared. The panel root and the
     * session picker both call this one helper.
     */
    function attachDroppedFiles(files, sink) {
      for (const file of Array.from(files || [])) {
        if (!file) continue
        if (String(file.type).startsWith('image/')) {
          const id = nextImageId()
          sink.setPastes(list => list.concat({ id, mediaType: file.type, data: '', name: file.name, bytes: file.size }))
          sink.setDraft(value => `${value}${value === '' || /\s$/.test(value) ? '' : ' '}${IMAGE_SENTINEL}`)
          if (typeof FileReader !== 'function') continue
          const reader = new FileReader()
          reader.onload = () => {
            if (!sink.isAlive()) return
            const result = String(reader.result || '')
            const comma = result.indexOf(',')
            if (comma < 0) return
            sink.setPastes(list => list.map(image => (image.id === id ? { ...image, data: result.slice(comma + 1) } : image)))
          }
          reader.readAsDataURL(file)
          continue
        }
        if (file.size <= 200000 && typeof file.text === 'function') {
          file.text().then(text => {
            if (!sink.isAlive()) return
            const id = nextPasteId()
            // The token lands in the session that is on screen right now; tag
            // the payload with it so another session's prune cannot delete it.
            sink.pasteStash.remember(id, text, sink.sessionId === undefined ? null : sink.sessionId)
            const lines = CORE.countLines(text)
            sink.setDraft(value => `${value}${value === '' || /\s$/.test(value) ? '' : ' '}[pasted #${id} +${lines} lines]`)
          }).catch(() => {})
          continue
        }
        sink.setDraft(value => `${value}${value === '' || /\s$/.test(value) ? '' : ' '}${file.name}`)
      }
    }
    /** Registration failures worth showing, since the console is not reachable from the UI. */
    const PROBLEMS = []
    /** /status diagnostics: registration outcome per shortcut, newest last. */
    const SHORTCUT_DIAG = []
    /** Ring buffer of the last 20 window keydown events (see installKeyDiagnostics). */
    const KEY_EVENTS = []
    const KEY_DIAG = { installed: false }
    const LAST_KEYDOWN = new Map()
    let KEYUP_FALLBACK_COUNT = 0
    let panelMounted = 0
    // The panel touches two page-level surfaces (the host composer and the body
    // cursor). Refcount them so two mounted panels cannot remove each other's
    // state; one panel behaves exactly as before.
    let composerHides = 0
    let cursorHolds = 0

    function holdComposerHidden() {
      composerHides += 1
      document.body.classList.add('dsh-cli-hide-composer')
      return () => {
        composerHides = Math.max(0, composerHides - 1)
        if (composerHides === 0) document.body.classList.remove('dsh-cli-hide-composer')
      }
    }

    function holdBodyCursor(value) {
      cursorHolds += 1
      document.body.style.cursor = value
      return () => {
        cursorHolds = Math.max(0, cursorHolds - 1)
        if (cursorHolds === 0) document.body.style.cursor = ''
      }
    }

    function emitIntent(kind, panelId) {
      INTENT.kind = kind
      INTENT.panel = panelId === undefined ? null : panelId
      INTENT.seq += 1
      for (const listener of INTENT_LISTENERS) listener()
    }

    function useIntent() {
      const [snapshot, setSnapshot] = React.useState(INTENT)
      React.useEffect(() => {
        const listener = () => setSnapshot({ ...INTENT })
        INTENT_LISTENERS.add(listener)
        return () => { INTENT_LISTENERS.delete(listener) }
      }, [])
      return snapshot
    }

    /** Read the current provider/model out of the Session projection, defensively. */
    function describeModel(face) {
      try {
        const raw = face && face.projections ? face.projections.faceOf('modelSelection').getSnapshot() : undefined
        if (!raw) return '—'
        if (typeof raw === 'string') return raw
        const value = raw.current || raw.selection || raw.value || raw.lastUsed || raw.next || raw
        if (!value || typeof value !== 'object') return '—'
        const provider = value.provider || value.providerId || value.providerKey || ''
        const model = value.model || value.modelId || value.name || value.id || ''
        if (provider === '' && model === '') {
          return '—'
        }
        return [provider, model].filter(Boolean).join(' / ')
      } catch {
        return '—'
      }
    }


    // ------------------------------------------------- markdown (card mode)







    /** Plain-text linkifier for terminal rows: URLs and absolute paths only. */
    const PANE_STORE = 'dsh-cli.panes'
    const MODE_STORE = 'dsh-cli.modes'
    function loadModes() {
      try {
        const raw = JSON.parse(localStorage.getItem(MODE_STORE) || '{}')
        if (!raw || typeof raw !== 'object') return {}
        // Only the three transcript modes are stored, so a stale value can never
        // reach the renderer as an unknown mode.
        const out = {}
        for (const [key, value] of Object.entries(raw)) {
          if (Object.prototype.hasOwnProperty.call(MODES, value)) out[key] = value
        }
        return out
      } catch { return {} }
    }
    const MODE_LISTENERS = new Set()
    const LEGACY_MODE_KEY = 'dsh-cli.mode'
    function storeModes(modes) {
      try { localStorage.setItem(MODE_STORE, JSON.stringify(modes)) } catch { /* optional */ }
      for (const listener of [...MODE_LISTENERS]) listener()
    }
    function modeForSession(sid) {
      if (sid === null || sid === undefined) return DEFAULT_MODE
      const modes = loadModes()
      return modes[sid] !== undefined ? modes[sid] : DEFAULT_MODE
    }
    function saveModeForSession(sid, next) {
      if (sid === null || sid === undefined) return
      const modes = loadModes()
      modes[sid] = normalizeMode(next)
      storeModes(modes)
      try { localStorage.removeItem(LEGACY_MODE_KEY) } catch { /* optional */ }
    }
    function consumeLegacyMode() {
      try {
        const raw = localStorage.getItem(LEGACY_MODE_KEY)
        if (raw === null) return null
        localStorage.removeItem(LEGACY_MODE_KEY)
        return normalizeMode(raw)
      } catch { return null }
    }
    /**
     * Read the persisted layout. 1.0.35 stores `{ grid:{rows,cols}, list, weights }`;
     * the older shape `{ list, stacked, weights }` migrates to a grid (stacked ->
     * one column, side by side -> one row) and is rewritten in the new shape.
     */
    function loadPanes() {
      try {
        const raw = JSON.parse(localStorage.getItem(PANE_STORE) || '{}')
        // The persisted list holds pane objects (key/tabs/active/mode); the legacy
        // form was a bare session id. Keep both, or a reload silently collapses a
        // multi-pane layout back to one pane.
        const list = Array.isArray(raw.list)
          ? raw.list.filter(item => typeof item === 'string'
            || (item !== null && typeof item === 'object' && Array.isArray(item.tabs)))
          : []
        // Split ratios are written by the splitter only. Keep positive finite
        // numbers here; the pane count is checked where the panes are restored.
        const weights = Array.isArray(raw.weights)
          ? raw.weights.filter(value => typeof value === 'number' && Number.isFinite(value) && value > 0)
          : []
        const legacyStacked = raw.stacked === true
        const count = Math.max(1, Math.min(list.length || 1, CORE.PANE_MAX))
        const stored = raw.grid && typeof raw.grid === 'object' ? raw.grid : null
        let grid
        if (stored !== null) {
          grid = {
            rows: Math.max(1, Math.min(CORE.GRID_MAX, Math.floor(Number(stored.rows) || 1))),
            cols: Math.max(1, Math.min(CORE.GRID_MAX, Math.floor(Number(stored.cols) || 1))),
          }
          // Clamp an out-of-range pair (e.g. 3x3 with 20 panes) to a legal one.
          while (grid.rows * grid.cols > CORE.PANE_MAX) {
            if (grid.rows > 1) grid.rows -= 1
            else if (grid.cols > 1) grid.cols -= 1
            else break
          }
        } else {
          grid = legacyStacked
            ? { rows: Math.min(CORE.GRID_MAX, count), cols: 1 }
            : { rows: 1, cols: Math.min(CORE.GRID_MAX, count) }
          // Always fit the restored panes into the migrated grid.
          while (grid.rows * grid.cols < count && CORE.canAddCell(grid.rows, grid.cols, grid.rows < CORE.GRID_MAX && grid.cols <= grid.rows ? 'bottom' : 'right')) {
            if (grid.cols <= grid.rows && grid.cols < CORE.GRID_MAX) grid.cols += 1
            else if (grid.rows < CORE.GRID_MAX) grid.rows += 1
            else break
          }
        }
        return { list, grid, stacked: legacyStacked, weights }
      } catch { return { list: [], grid: { rows: 1, cols: 1 }, stacked: false, weights: [] } }
    }
    /** A per-panel lifetime gate: all async continuations check it before setState. */
    /** Small parsed-markdown cache keyed by mode + slot + source. */
    /** One consistent HUD read, memoized per entries/summary change. */
    function useHud(face, entries, summary, t, deps) {
      return React.useMemo(() => hudSnapshot(face, entries, summary, t, { describeModel, projectionOf, shortNumber }), deps)
    }

    /** One pass over the face's projections; no panel state, so tests can call it. */
    function useAlive() {
      const ref = React.useRef(null)
      if (ref.current === null) ref.current = createAliveGate()
      React.useEffect(() => () => { if (ref.current) ref.current.dispose() }, [])
      return ref.current
    }

    /**
     * Retain the Session this pane embeds, with the pane as the owner.
     *
     * Acquisition happens during render on purpose: a move renders the new
     * pane before the old pane's effect cleanup runs, so the new pane holds the
     * (shared) reference before the old pane releases it. The react effect then
     * releases only the Sessions this pane no longer shows, and unmounting the
     * pane releases its remaining ownership.
     */
    function useEmbedReference(registry, sessionId) {
      const owner = React.useRef(null)
      if (owner.current === null) owner.current = {}
      const held = React.useRef([])
      const id = sessionId === null || sessionId === undefined ? null : sessionId
      if (id !== null && !held.current.some(item => item.id === id)) {
        const reference = registry.acquire(id, owner.current)
        if (reference !== null) held.current = held.current.concat([{ id, reference }])
      }
      React.useEffect(() => {
        const stale = held.current.filter(item => item.id !== id)
        held.current = held.current.filter(item => item.id === id)
        for (const item of stale) registry.release(item.id, owner.current)
      })
      React.useEffect(() => () => { registry.releaseOwner(owner.current); held.current = [] }, [registry])
      const current = id === null ? undefined : held.current.find(item => item.id === id)
      return current === undefined ? null : current.reference
    }

    const PANEL_SINKS = new Map()
    /** Activity order; the last entry is the current panel for link/open routing. */
    const PANEL_STACK = []
    /** V4: who is focused, without a second focus system: activatePanel is the
        single writer and the view subscribes to it. */
    const PANEL_FOCUS_LISTENERS = new Set()
    /** panel id -> pane key, published by each mounted CliPanel. */
    const PANE_OF_PANEL = new Map()

    function activatePanel(id) {
      const at = PANEL_STACK.indexOf(id)
      if (at >= 0) PANEL_STACK.splice(at, 1)
      PANEL_STACK.push(id)
      activePanelId = id
      for (const listener of PANEL_FOCUS_LISTENERS) {
        try { listener(activePanelId) } catch { /* a listener must not break focus */ }
      }
    }

    function deactivatePanel(id) {
      const at = PANEL_STACK.indexOf(id)
      if (at >= 0) PANEL_STACK.splice(at, 1)
      activePanelId = PANEL_STACK.length > 0 ? PANEL_STACK[PANEL_STACK.length - 1] : 0
    }
    const PANEL_CTX = new Map()
    let PANEL_SEQ = 0
    let activePanelId = 0

    /** Copy helper usable from the pure renderers (they have no React state). */
    function copyToClipboard(text) {
      if (!navigator.clipboard || !navigator.clipboard.writeText) return Promise.resolve(false)
      return navigator.clipboard.writeText(text).then(() => true).catch(() => false)
    }

    /** Safe read of one Session projection value. */
    function projectionOf(face, key) {
      try {
        const snapshot = face && face.projections ? face.projections.faceOf(key).getSnapshot() : undefined
        return snapshot
      } catch {
        return undefined
      }
    }


    /** Cordis throws for an uninjected service, so every optional lookup is guarded. */
    function serviceOf(ctx, name) {
      try {
        return ctx.get(name)
      } catch {
        return undefined
      }
    }

    /**
     * Per-panel scroll-to-bottom control; rAF-throttled so a wheel burst is one
     * render. The listeners follow the flow node by identity: the /resume
     * picker unmounts it and mounts a new one, and a one-shot "attached" flag
     * left them on the detached node (see `createNodeBinder`).
     */
    function useScrollToBottom(flowRef, rowSignal, pinned) {
      const [state, setState] = React.useState({ show: false, newCount: 0 })
      const rafRef = React.useRef(0)
      const awayRef = React.useRef(false)
      const scrollerRef = React.useRef(null)
      const lastSignalRef = React.useRef(rowSignal)
      const measureRef = React.useRef(null)
      const scheduleRef = React.useRef(null)
      const lastMetricsRef = React.useRef({ top: 0, height: 0, client: 0, pinned: true })
      const binderRef = React.useRef(null)
      const bindChain = node => {
        const nodes = new Set()
        let current = node
        for (let depth = 0; depth < 4 && current; depth += 1) {
          nodes.add(current)
          current = current.parentElement
        }
        for (const target of nodes) {
          if (target && typeof target.addEventListener === 'function') target.addEventListener('scroll', scheduleRef.current, { passive: true })
        }
        return () => {
          for (const target of nodes) {
            if (target && typeof target.removeEventListener === 'function') target.removeEventListener('scroll', scheduleRef.current)
          }
        }
      }
      if (binderRef.current === null) binderRef.current = createNodeBinder(bindChain)

      const measure = () => {
        const flow = flowRef.current
        if (!flow) return
        const node = scrollerOf(flow) || flow
        scrollerRef.current = node
        const show = shouldShowScrollButton(node)
        lastMetricsRef.current = { top: Number(node.scrollTop) || 0, height: Number(node.scrollHeight) || 0, client: Number(node.clientHeight) || 0, pinned: !show }
        awayRef.current = show
        setState(previous => {
          if (previous.show === show) return show ? previous : (previous.newCount === 0 ? previous : { show: false, newCount: 0 })
          return { show, newCount: 0 }
        })
      }
      measureRef.current = measure

      const schedule = () => {
        if (rafRef.current) return
        const run = () => { rafRef.current = 0; if (measureRef.current) measureRef.current() }
        if (typeof requestAnimationFrame === 'function') rafRef.current = requestAnimationFrame(run)
        else rafRef.current = setTimeout(run, 16)
      }
      scheduleRef.current = schedule

      const attach = () => {
        binderRef.current.sync(flowRef.current)
      }

      React.useEffect(() => () => {
        binderRef.current.detach()
        if (rafRef.current) {
          if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafRef.current)
          else clearTimeout(rafRef.current)
          rafRef.current = 0
        }
      }, [])

      // Every commit: the node may have been replaced (picker open/close) and
      // the signal only tells us whether new rows arrived while scrolled away.
      React.useEffect(() => {
        const changed = lastSignalRef.current !== rowSignal
        lastSignalRef.current = rowSignal
        if (changed && awayRef.current) setState(previous => ({ ...previous, newCount: previous.newCount + 1 }))
        attach()
        schedule()
      })

      const toBottom = () => {
        const node = scrollerRef.current || scrollerOf(flowRef.current) || flowRef.current
        if (!node) return
        awayRef.current = false
        // The button is an explicit "follow again": the pinned flag must flip
        // before the smooth scroll settles or the next growth re-pins elsewhere.
        if (pinned && typeof pinned === 'object') pinned.current = true
        setState({ show: false, newCount: 0 })
        try {
          if (typeof node.scrollTo === 'function') node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
          else node.scrollTop = node.scrollHeight
        } catch {
          node.scrollTop = node.scrollHeight
        }
        schedule()
      }

      return { show: state.show, newCount: state.newCount, toBottom, snapshot: () => lastMetricsRef.current }
    }

    /**
     * Keep a pinned transcript glued to the bottom.
     *
     * Runs on every commit and on any resize of the content node. The content
     * node is the only observed box: after 1.0.5 the column around it never
     * scrolls, so observing a parent only produced a second writer for the
     * same position. While a mount/session restore owns the position the
     * follow stays out of the way.
     */
    function usePinnedFollow(flowRef, pinned, restoringRef) {
      const followRef = React.useRef(() => false)
      const binderRef = React.useRef(null)
      followRef.current = () => {
        if (restoringRef && restoringRef.current === true) return false
        const flow = flowRef.current
        if (!flow) return false
        return followBottom(scrollerOf(flow), pinned.current === true, writeScrollTop)
      }
      if (binderRef.current === null) {
        binderRef.current = createNodeBinder(node => {
          // No ResizeObserver (older host, Node): the per-commit follow still
          // covers every React-driven growth.
          if (typeof ResizeObserver !== 'function') return null
          const observer = new ResizeObserver(() => { followRef.current() })
          observer.observe(node)
          return () => observer.disconnect()
        })
      }
      const layoutEffect = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect
      layoutEffect(() => {
        binderRef.current.sync(flowRef.current)
        followRef.current()
      })
      React.useEffect(() => () => { binderRef.current.detach() }, [])
      return followRef.current
    }

    /** The transcript: log / cards / native all project the same rows. */
    /**
     * One attachment thumbnail. DSH already records the intrinsic width and
     * height, but the image is left to its natural ratio: CSS caps the height
     * at 120px and `object-fit: contain` protects a clamped panorama. A failed
     * load swaps the empty `<img>` for a file-type icon plus the file name.
     */
    function ImageThumb(props) {
      const [broken, setBroken] = React.useState(false)
      const image = props.image || {}
      const label = image.name || 'image'
      const fallback = broken || image.sha === ''
      const icon = /pdf/i.test(String(image.mediaType || '')) ? '\u{1F4C4}'
        : /zip|archive/i.test(String(image.mediaType || '')) ? '\u{1F5DC}'
          : '\u{1F5BC}'
      return h('button', {
        key: props.index,
        type: 'button',
        className: 'dsh-cli-thumb',
        title: label,
        'aria-label': label,
        onClick: () => { if (typeof props.onOpen === 'function') props.onOpen(props.images, props.index) },
      }, fallback
        ? h('span', { className: 'dsh-cli-thumb-fallback' }, [
          h('span', { key: 'i', className: 'dsh-cli-thumb-icon' }, icon),
          h('span', { key: 'n', className: 'dsh-cli-thumb-name' }, label),
        ])
        : h('img', {
          className: 'dsh-cli-thumb-img',
          src: `/api/dsh-cli/attachment?sha=${image.sha}`,
          alt: label,
          loading: 'lazy',
          onError: () => setBroken(true),
        }))
    }

    /**
     * Large-image preview painted in `.dsh-cli-layer`: absolute, so opening it
     * never reflows the transcript. Esc and a backdrop click close; the two
     * arrows step when the message carried more than one image.
     */
    function LightboxView(props) {
      const [broken, setBroken] = React.useState(false)
      const images = Array.isArray(props.images) ? props.images : []
      const index = Math.max(0, Math.min(Number(props.index) || 0, images.length - 1))
      const image = images[index] || {}
      const label = image.name || 'image'
      const multiple = images.length > 1
      const close = () => { if (typeof props.onClose === 'function') props.onClose() }
      return h('div', {
        className: 'dsh-cli-lightbox',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': label,
        onClick: close,
      }, [
        h('div', { key: 'top', className: 'dsh-cli-lightbox-top', onClick: event => event.stopPropagation() }, [
          h('span', { key: 'n', className: 'dsh-cli-lightbox-name' }, label),
          h('span', { key: 'c', className: 'dsh-cli-lightbox-count' }, `${index + 1} / ${images.length}`),
          h('button', {
            key: 'x',
            type: 'button',
            className: 'dsh-cli-lightbox-close',
            title: props.closeLabel || 'close',
            onClick: close,
          }, '\u00D7'),
        ]),
        broken || image.sha === ''
          ? h('div', { key: 'broken', className: 'dsh-cli-lightbox-fallback' }, [
            h('span', { key: 'i', className: 'dsh-cli-lightbox-icon' }, '\u{1F5BC}'),
            h('span', { key: 'n' }, label),
            h('span', { key: 'h', className: 'dsh-cli-lightbox-note' }, props.brokenLabel || ''),
          ])
          : h('img', {
            key: 'img',
            className: 'dsh-cli-lightbox-img',
            src: `/api/dsh-cli/attachment?sha=${image.sha}`,
            alt: label,
            onClick: event => event.stopPropagation(),
            onError: () => setBroken(true),
          }),
        multiple ? h('button', {
          key: 'prev',
          type: 'button',
          className: 'dsh-cli-lightbox-nav dsh-cli-lightbox-prev',
          onClick: event => { event.stopPropagation(); if (typeof props.onStep === 'function') props.onStep(-1) },
        }, '\u2039') : null,
        multiple ? h('button', {
          key: 'next',
          type: 'button',
          className: 'dsh-cli-lightbox-nav dsh-cli-lightbox-next',
          onClick: event => { event.stopPropagation(); if (typeof props.onStep === 'function') props.onStep(1) },
        }, '\u203A') : null,
      ])
    }

    function TranscriptView(props) {
      const {
        t, mode, displayRows, nativeRows, cardGroups, logRows, segments, expanded, setExpanded, groups, setGroups,
        flowRef, pinned, setNotice, markdownCache, openImage,
      } = props
      const embed = props.embed
      // Expansion state is per mode: the same stable rowId can be folded in log
      // while it stays open in cards, and Ctrl+O only touches the live mode.
      const scope = mode === 'cards' ? 'cards' : mode === 'log' ? 'log' : 'native'
      const opened = rowKey => Boolean(expanded && expanded[scope] instanceof Set && expanded[scope].has(String(rowKey)))
      const writeOpen = (rowKey, value) => setExpanded(previous => {
        const current = previous && previous[scope] instanceof Set ? previous[scope] : new Set()
        if (current.has(String(rowKey)) === value) return previous
        const next = new Set(current)
        if (value) next.add(String(rowKey))
        else next.delete(String(rowKey))
        return { ...previous, [scope]: next }
      })
      // A running tool card ticks its own `用时 Ns`: the clock lives here, one
      // second per frame, and only while at least one call is still open.
      const toolRunning = displayRows.some(row => (row.tone === 'tool' || row.tone === 'edit') && row.state === 'running')
      // A running background job also owns the clock: `已运行 Ns` ticks once a
      // second without waiting for another event (INFO-17).
      const jobRunning = displayRows.some(row => row.tone === 'job' && row.settled !== true
        && !/fail|error|cancel|completed|done|ok|success/i.test(String(row.status || '')))
      const [, setClock] = React.useState(0)
      React.useEffect(() => {
        if (!toolRunning && !jobRunning) return undefined
        const timer = setInterval(() => setClock(value => value + 1), 1000)
        if (timer && typeof timer.unref === 'function') timer.unref()
        return () => clearInterval(timer)
      }, [toolRunning, jobRunning])
      const now = toolRunning || jobRunning ? Date.now() : undefined
      /** Attachment strip shared by the native bubble and the cards/log rows. */
      const renderThumbs = images => {
        if (!Array.isArray(images) || images.length === 0) return null
        return h('div', { className: 'dsh-cli-thumbs' }, [
          ...images.map((image, index) => h(ImageThumb, {
            key: `t${index}`,
            image,
            index,
            images,
            onOpen: openImage,
          })),
          images.length > 1
            ? h('span', { key: 'count', className: 'dsh-cli-thumbs-count' }, String(images.length))
            : null,
        ])
      }
      /** Host markdown labels. Rebuilt only when the translator changes: a new
       *  object per frame would rebuild the Host's component table. */
      const hostLabels = React.useMemo(() => ({
        code: {
          copyLabel: t('row.copy'),
          copiedLabel: t('row.copied'),
          toolbarLabels: {
            codeLabel: t('code.label'),
            wrapLabel: t('code.wrap'),
            unwrapLabel: t('code.unwrap'),
          },
        },
        footnotes: t('code.footnotes'),
      }), [t])
      /**
       * The one markdown funnel: every mode reaches the transcript through it.
       * A usable Host component renders the whole body (`streaming` picks its
       * incremental branch); otherwise the hand-written parser is unchanged.
       * `prefix` stays the React key namespace, never a visible glyph.
       */
      const renderMarkdown = (key, text, prefix, options) => {
        const settings = options || {}
        if (HOST_UI !== null) {
          return [h(HostMarkdown, {
            key: `hm-${prefix}`,
            text: String(text),
            labels: hostLabels,
            streaming: settings.streaming === true,
          })]
        }
        if (markdownCache === undefined || markdownCache === null) return markdownBlocks(h, text, prefix, settings)
        return markdownCache.render(key, () => markdownBlocks(h, text, prefix, settings))
      }
      /** A streaming body whose fences are still open is one plain block, never
       *  a pile of fragments; a parser throw degrades the same way. The Host
       *  renderer owns the partial-fence case itself, so it is not pre-empted. */
      const renderAssistantBlocks = (key, text, prefix, options, streaming) => {
        const settings = { ...(options || {}), streaming: streaming === true }
        if (HOST_UI !== null) {
          try {
            return renderMarkdown(key, text, prefix, settings)
          } catch {
            return [h('div', { key, className: 'dsh-cli-native-stream' }, text)]
          }
        }
        const fences = (String(text).match(/^\s*```/gm) || []).length
        if (streaming === true && fences % 2 !== 0) return [h('div', { key, className: 'dsh-cli-native-stream' }, text)]
        try {
          return renderMarkdown(key, text, prefix, settings)
        } catch {
          return [h('div', { key, className: 'dsh-cli-native-stream' }, text)]
        }
      }
        /**
         * Host-injected notice (INFO-18). Never a user bubble: left aligned,
         * no bubble, 12.5px secondary, one leading glyph, a weak tint with a
         * 3px left rule, and 3 lines until the reader expands it.
         */
        function renderNotice(row, rowKey) {
          const text = stripAnsi(String(row.text || ''))
          const lines = text.split('\n')
          const open = opened(rowKey)
          const head = open ? lines : lines.slice(0, 3)
          const more = Math.max(0, lines.length - 3)
          // A single long paragraph wraps past three rows without having four
          // logical lines, so the block is also long when its text is.
          const long = more > 0 || text.length > 180
          return h('div', {
            key: `n${rowKey}`,
            className: 'dsh-cli-note-inject',
            'data-turn': row.turn === undefined ? undefined : String(row.turn),
          }, [
            // Text first, glyph second: the row's textContent must begin with
            // the Host's notice prefix (`Background job …`), not with the
            // decoration, or a reader that classifies by leading text misses it.
            h('div', { key: 'h', className: 'dsh-cli-notice-head' }, [
              h('span', { key: 't', className: `dsh-cli-notice-text${long && !open ? ' is-clamped' : ''}` }, head.join('\n')),
              h('span', { key: 'i', className: 'dsh-cli-notice-icon' }, '\u2726'),
            ]),
            long ? h('button', {
              key: 'm',
              type: 'button',
              className: 'dsh-cli-notice-more',
              'aria-expanded': open ? 'true' : 'false',
              onClick: () => writeOpen(rowKey, !open),
            }, open ? t('row.less') : (more > 0 ? `${t('row.expand')} \u00b7 \u2026 +${more}` : t('row.expand'))) : null,
          ])
        }

        /** `  ⎿\u00A0` — 2 spaces + U+23BF + NBSP, four columns in the grid. */
        const termPrefix = () => h('span', { key: 'p', className: 'dsh-cli-log-prefix' }, '  \u23BF\u00A0')

        /** One rendered result line, prefixed with the four-column `⎿` gutter. */
        function termLine(line, order, extra) {
          return h('div', { key: `l${order}`, className: `dsh-cli-log-rline${extra === undefined ? '' : ` ${extra}`}` }, [
            termPrefix(),
            h('span', { key: 't' }, line),
          ])
        }

        /**
         * A fold control whose summary keeps the `  ⎿ ` prefix (D-53).
         * `control` makes it a controlled fold: the log's result/diff/write
         * folds all share `expanded.log`, so Ctrl+O can open them together.
         */
        function termFold(summary, body, key, control) {
          const props = { key, className: 'dsh-cli-log-fold' }
          if (control && control.controlled === true) {
            props.open = control.open === true
            props.onToggle = event => control.onToggle(event.currentTarget.open)
          }
          return h('details', props, [
            h('summary', { key: 's' }, [termPrefix(), h('span', { key: 't' }, summary)]),
            body,
          ])
        }

        /**
         * A local `!command` row. All three modes share this body: the command
         * line, the streamed output under the `⎿` gutter (stderr tinted), the
         * `… +N lines` fold above 200 lines, and the exit/interrupt footer.
         * Data comes from the pure `CORE.shellCell`; this function only paints.
         */
        function renderShell(row, rowKey, variant) {
          const cell = CORE.shellCell(row && row.shell, t)
          const open = opened(rowKey)
          const shown = open ? cell.lines : cell.lines.slice(0, cell.visible)
          const lines = shown.map((line, index) => h('div', {
            key: `s${index}`,
            className: `dsh-cli-shell-line${line.stream === 'stderr' ? ' is-stderr' : ''}`,
          }, [
            h('span', { key: 'g', className: 'dsh-cli-shell-gutter' }, index === 0 ? '  \u23BF\u00A0 ' : '     '),
            h('span', { key: 't', className: 'dsh-cli-shell-text' }, line.text === '' ? '\u00a0' : line.text),
          ]))
          const more = cell.more > 0 ? h('button', {
            key: 'm',
            type: 'button',
            className: 'dsh-cli-shell-more',
            'aria-expanded': open ? 'true' : 'false',
            onClick: event => { event.stopPropagation(); writeOpen(rowKey, !open) },
          }, open ? t('row.less') : cell.moreLabel) : null
          return h('div', {
            key: `sh${rowKey}`,
            className: `dsh-cli-shell dsh-cli-shell-${variant}${cell.failed ? ' is-error' : ''}${cell.killed ? ' is-killed' : ''}${cell.running ? ' is-running' : ''}`,
            'data-shell-cmd': cell.cmd,
            'data-shell-status': cell.status,
          }, [
            h('div', { key: 'c', className: 'dsh-cli-shell-cmd' }, cell.header),
            lines.length === 0 ? null : h('div', { key: 'o', className: 'dsh-cli-shell-out' }, lines),
            more,
            h('div', {
              key: 'f',
              className: `dsh-cli-shell-foot${cell.failed || cell.exitError ? ' is-error' : ''}${cell.killed ? ' is-killed' : ''}`,
            }, [
              h('span', { key: 'g', className: 'dsh-cli-shell-gutter' }, '     '),
              h('span', { key: 't' }, `(${cell.footer})`),
            ]),
          ])
        }

        /** Write body: line numbers are real (a whole-file write starts at 1). */
        function termWriteBody(content, key, control) {
          const lines = String(content === undefined ? '' : content).replace(/\r/g, '').split('\n')
          const shown = lines.slice(0, 3).map((line, order) => h('div', { key: `c${order}`, className: 'dsh-cli-log-codeline' }, [
            h('span', { key: 'n', className: 'dsh-cli-log-lineno' }, String(order + 1).padStart(4, ' ')),
            h('span', { key: 't', className: 'dsh-cli-log-codetext' }, line),
          ]))
          const more = lines.length - 3
          if (more <= 0) return h('div', { key, className: 'dsh-cli-log-code' }, shown)
          return h('div', { key, className: 'dsh-cli-log-code' }, [
            ...shown,
            termFold(
              `\u2026 +${more} lines`,
              h('pre', { key: 'b', className: 'dsh-cli-log-full' }, lines.slice(3).join('\n')),
              'fold',
              control,
            ),
          ])
        }

        /**
         * Update body. The Host gives no real file line numbers, so there is no
         * number column at all — never an array index posing as one (D-79).
         */
        function termDiffBody(diff, key, control) {
          const lines = Array.isArray(diff) ? diff : []
          const rowsOf = list => list.map((line, order) => {
            const marker = line.charAt(0)
            const text = line.slice(1)
            const cls = marker === '+' ? 'add' : marker === '-' ? 'del' : 'ctx'
            return h('div', { key: `d${order}`, className: `dsh-cli-log-diffline ${cls}` }, [
              h('span', { key: 'g', className: 'dsh-cli-log-gutter' }),
              h('span', { key: 'm', className: 'dsh-cli-log-marker' }, marker),
              h('span', { key: 't', className: 'dsh-cli-log-codetext' }, text),
            ])
          })
          const limit = 20
          if (lines.length <= limit) return h('div', { key, className: 'dsh-cli-log-code' }, rowsOf(lines))
          return h('div', { key, className: 'dsh-cli-log-code' }, [
            ...rowsOf(lines.slice(0, limit)),
            termFold(
              `\u2026 +${lines.length - limit} lines`,
              h('pre', { key: 'b', className: 'dsh-cli-log-full' }, lines.slice(limit).join('\n')),
              'fold',
              control,
            ),
          ])
        }

        /** Tool line + (for edit/write) the summary Claude prints and its body. */
        function renderLogTool(row, rowKey) {
          const editish = row.tone === 'edit'
          const tool = h('div', {
            key: 't',
            className: `dsh-cli-row ${editish ? 'edit' : 'tool'} dsh-cli-log-tool`,
          }, [
            h('span', { key: 'p', className: 'dsh-cli-log-prefix' }, '\u23FA '),
            h('span', { key: 'l', className: 'dsh-cli-log-toolline' }, logToolLine(row).slice(2)),
          ])
          const edit = row.edit
          if (!editish || edit === undefined) return tool
          const summary = logResultOf(row).head[0]
          const foldKey = edit.name === 'Write' ? `${rowKey}:write` : `${rowKey}:diff`
          const foldOpen = opened(foldKey)
          const control = { controlled: true, open: foldOpen, onToggle: value => writeOpen(foldKey, value) }
          const body = edit.name === 'Write' ? termWriteBody(edit.content, 'body', control) : termDiffBody(edit.diff, 'body', control)
          return h('div', { key: `b${rowKey}`, className: 'dsh-cli-log-block' }, [
            tool,
            h('div', { key: 'r', className: 'dsh-cli-row output dsh-cli-log-result' }, [termLine(summary, 0)]),
            body,
          ])
        }

        /** Result block: 3 lines (5 for a failure) + a focusable fold control. */
        function renderLogResult(row, rowKey) {
          // A Write/Update already printed its summary on the edit block; the
          // raw Host result ("File written") would duplicate it.
          if (row.edit !== undefined) return null
          const info = logResultOf(row)
          const failed = row.tone === 'error'
          const nodes = info.head.map((line, order) => termLine(
            order === 0 && failed ? `Error: ${String(line).replace(/^Error:\s*/, '')}` : line,
            order,
          ))
          if (info.more > 0) {
            const full = String(row.raw === undefined ? row.text : row.raw).slice(0, 2400)
            const foldKey = `${rowKey}:res0`
            nodes.push(termFold(
              `\u2026 +${info.more} lines`,
              h('pre', { key: 'b', className: 'dsh-cli-log-full' }, full),
              'fold',
              { controlled: true, open: opened(foldKey), onToggle: value => writeOpen(foldKey, value) },
            ))
          }
          return h('div', {
            key: `o${rowKey}`,
            className: `dsh-cli-row output dsh-cli-log-result${failed ? ' error' : ''}`,
          }, nodes)
        }

        /** `✻ 思考` — one marker, no `▸`, no `⋯`, no character count. */
        function renderLogThink(row, rowKey) {
          const body = String(row.full !== undefined ? row.full : row.text || '').slice(0, 4000)
          return h('details', {
            key: `t${rowKey}`,
            className: 'dsh-cli-row reason dsh-cli-log-think',
            open: opened(rowKey),
            onToggle: event => writeOpen(rowKey, event.currentTarget.open),
          }, [
            h('summary', { key: 's' }, [
              h('span', { key: 'm', className: 'dsh-cli-log-thinkmark' }, '\u273B '),
              h('span', { key: 't' }, t('row.thinking')),
            ]),
            h('pre', { key: 'b', className: 'dsh-cli-log-thinkbody' }, body),
          ])
        }

        /** Turn status line: `✻ 4.9s · ↓ 1.2k tokens`, dim. */
        function renderLogTurn(row, rowKey) {
          const stats = row.turnStats || {}
          const tokens = tokenShort(stats.tokens)
          return h('div', { key: `s${rowKey}`, className: 'dsh-cli-row dim dsh-cli-log-turn' },
            `\u273B ${stats.seconds === undefined ? '' : `${stats.seconds}s`}${tokens === '' ? '' : ` \u00B7 \u2193 ${tokens} tokens`}`)
        }

        function renderLogDim(row, rowKey) {
          return h('div', {
            key: `x${rowKey}`,
            className: `dsh-cli-row ${row.tone}`,
          }, linkify(h, stripAnsi(String(row.text || '')), OPEN))
        }

        /* ---------------------------------------------- INFO-20 todos -- */
        const todoStatusOf = status => (/^(completed|done)$/i.test(String(status || ''))
          ? 'done'
          : /^(in_progress|running|active)$/i.test(String(status || '')) ? 'active' : 'pending')
        const todoGlyphOf = status => (status === 'done' ? '\u2611' : status === 'active' ? '\u25D0' : '\u2610')

        /** Shared block: header `☑ 待办 · 3/5`, 8 items, `+N 项` fold. */
        function renderTodo(row, rowKey, variant) {
          const todos = Array.isArray(row.todos) ? row.todos : []
          const total = todos.length
          if (total === 0) return null
          const done = todos.filter(item => todoStatusOf(item.status) === 'done').length
          const open = opened(rowKey)
          const shown = total > 8 && !open ? todos.slice(0, 8) : todos
          const more = total - shown.length
          const head = variant === 'log'
            ? h('div', { key: 'h', className: 'dsh-cli-log-todo-head' }, `\u2611 ${t('todo.title')} \u00B7 ${done}/${total}`)
            : h('div', { key: 'h', className: 'dsh-cli-todo-head' }, [
              h('span', { key: 't', className: 'dsh-cli-todo-title' }, `\u2611 ${t('todo.title')} \u00B7 ${done}/${total}`),
              more > 0
                ? h('button', {
                  key: 'm',
                  type: 'button',
                  className: 'dsh-cli-todo-more',
                  'aria-expanded': open ? 'true' : 'false',
                  onClick: () => writeOpen(rowKey, !open),
                }, `+${more} ${t('todo.items')}`)
                : null,
            ])
          const items = shown.map((item, order) => {
            const state = todoStatusOf(item.status)
            const common = {
              key: `i${order}`,
              className: `dsh-cli-todo-item is-${state}${variant === 'log' ? ' dsh-cli-log-todoitem' : ''}`,
              'data-todo-status': state,
            }
            const mark = h('span', { key: 'm', className: 'dsh-cli-todo-mark' }, todoGlyphOf(state))
            const text = h('span', { key: 't', className: 'dsh-cli-todo-text' }, item.content)
            return variant === 'log'
              ? h('div', common, [mark, text])
              : h('li', common, [mark, text])
          })
          if (variant === 'log') {
            return h('div', {
              key: `todo${rowKey}`,
              className: 'dsh-cli-row dim dsh-cli-log-todo',
              'data-todo-done': String(done),
              'data-todo-total': String(total),
            }, [
              head,
              h('div', { key: 'l', className: 'dsh-cli-log-todo-list' }, items),
              more > 0 ? h('button', {
                key: 'm',
                type: 'button',
                className: 'dsh-cli-todo-more',
                'aria-expanded': open ? 'true' : 'false',
                onClick: () => writeOpen(rowKey, !open),
              }, `+${more} ${t('todo.items')}`) : null,
            ])
          }
          return h('div', {
            key: `todo${rowKey}`,
            className: variant === 'cards' ? 'dsh-cli-todo-card dsh-cli-card' : 'dsh-cli-todo-block',
            'data-todo-done': String(done),
            'data-todo-total': String(total),
          }, [head, h('ul', { key: 'l', className: 'dsh-cli-todo-list' }, items)])
        }

        /* ------------------------------------------ INFO-17 jobs -- */
        const jobFailed = row => /fail|error|cancel/i.test(String(row.status || ''))
        const jobDone = row => row.settled === true || /completed|done|ok|success/i.test(String(row.status || ''))
        function jobSeconds(row, now) {
          if (typeof row.startedAt !== 'number') return null
          const end = typeof row.finishedAt === 'number' ? row.finishedAt : (typeof now === 'number' ? now : null)
          return end === null ? null : Math.max(0, Math.round((end - row.startedAt) / 1000))
        }
        function jobStatusText(row, now) {
          const seconds = jobSeconds(row, now)
          const suffix = seconds === null ? '' : ` ${seconds}s`
          if (jobFailed(row)) return t('job.failed')
          if (jobDone(row)) return `${t('job.done')}${suffix}`
          return `${t('job.running')}${suffix}`
        }
        function jobStateOf(row) {
          if (jobFailed(row)) return 'failed'
          if (jobDone(row)) return 'done'
          return 'running'
        }
        /** `⏱ 后台任务 · <label>` + status + foldable job body. */
        function renderJobCard(row, rowKey, now) {
          const state = jobStateOf(row)
          const label = clip(String(row.label || row.jobId || ''), 100)
          const body = String(row.jobOutput || row.detail || row.label || '')
          return h('div', {
            key: `job${rowKey}`,
            className: `dsh-cli-job-card is-${state}`,
            'data-job-id': row.jobId,
            'data-job-state': state,
          }, [
            h('div', { key: 'h', className: 'dsh-cli-job-head' }, [
              h('span', { key: 't', className: 'dsh-cli-job-title' }, `\u23F1 ${t('job.title')} \u00B7 ${label}`),
              h('span', { key: 's', className: 'dsh-cli-job-status' }, jobStatusText(row, now)),
            ]),
            body === '' ? null : h('details', {
              key: 'b',
              className: 'dsh-cli-job-details',
              open: opened(rowKey),
              onToggle: event => writeOpen(rowKey, event.currentTarget.open),
            }, [
              h('summary', { key: 's' }, t('job.body')),
              h('pre', { key: 'p', className: 'dsh-cli-job-body' }, body),
            ]),
          ])
        }
        function renderLogJob(row, rowKey, now) {
          const state = jobStateOf(row)
          const label = clip(String(row.label || row.jobId || ''), 120)
          const body = String(row.jobOutput || row.detail || row.label || '')
          return h('div', {
            key: `job${rowKey}`,
            className: `dsh-cli-row tool dsh-cli-job-log is-${state}`,
            'data-job-id': row.jobId,
            'data-job-state': state,
          }, [
            h('div', { key: 'h', className: 'dsh-cli-log-jobhead' }, `\u23F5 ${label} \u00B7 ${jobStatusText(row, now)}`),
            body === '' ? null : termFold(
              t('job.body'),
              h('pre', { key: 'b', className: 'dsh-cli-log-full' }, body),
              'body',
              { controlled: true, open: opened(rowKey), onToggle: value => writeOpen(rowKey, value) },
            ),
          ])
        }

        /* ------------------------------------ INFO-14 turn failures -- */
        function turnFailText(row) {
          if (row.failKind === 'error') {
            const summary = String(row.summary || '').trim()
            return `\u2715 ${t('turn.failed')}${summary === '' ? '' : ` \u00B7 ${summary}`}`
          }
          return `\u23F8 ${t('turn.interrupted')}`
        }
        function renderTurnFail(row, rowKey, variant) {
          const text = turnFailText(row)
          const error = row.failKind === 'error'
          const tone = error ? 'is-error' : 'is-interrupted'
          if (variant === 'native') {
            return h('div', {
              key: `tf${rowKey}`,
              className: `dsh-cli-native-note ${error ? 'error' : 'warn'} dsh-cli-turnfail ${tone}`,
              'data-turn-fail': row.failKind,
            }, text)
          }
          return h('div', {
            key: `tf${rowKey}`,
            className: `dsh-cli-row ${error ? 'error' : 'warn'} dsh-cli-turnfail ${tone}`,
            'data-turn-fail': row.failKind,
          }, text)
        }

        /** The terminal row, one per row of the log view model. */
        function renderLogLine(row) {
          const rowKey = row.rowId
          if (row.injected === true) return renderNotice(row, rowKey)
          if (row.tone === 'todo') return renderTodo(row, rowKey, 'log')
          if (row.tone === 'job') return renderLogJob(row, rowKey, now)
          if (row.tone === 'turnend') return renderTurnFail(row, rowKey, 'log')
          if (row.tone === 'shell') return renderShell(row, rowKey, 'log')
          if (row.turnStats !== undefined) return renderLogTurn(row, rowKey)
          if (row.tone === 'reason') return renderLogThink(row, rowKey)
          if (row.tone === 'tool' || row.tone === 'edit') return renderLogTool(row, rowKey)
          if (row.tone === 'output' || row.tone === 'error') return renderLogResult(row, rowKey)
          if (row.tone === 'assistant') {
            return h('div', {
              key: `a${rowKey}`,
              className: 'dsh-cli-row assistant dsh-cli-log-md',
              'data-turn': row.turn === undefined ? undefined : String(row.turn),
            }, [].concat(renderAssistantBlocks(`log:${rowKey}`, String(row.text || ''), `lg${rowKey}-`, {
              links: OPEN,
              copy: copyToClipboard,
              labels: { copy: t('row.copy'), html: t('row.html'), open: t('row.open'), preview: t('row.htmlPreview') },
            }, row.streaming === true), [renderAssistantMeta([row])]))
          }
          if (row.tone === 'user') {
            const text = String(row.text || '')
            const images = Array.isArray(row.images) ? row.images : []
            return h('div', {
              key: `u${rowKey}`,
              className: 'dsh-cli-row user dsh-cli-log-user',
              'data-turn': row.turn === undefined ? undefined : String(row.turn),
            }, [
              linkify(h, text, OPEN),
              // The log row has no thumbnail strip; it says how many images the
              // message carried, in the same secondary ink as its meta.
              images.length === 0 ? null : h('span', {
                key: 'img',
                className: 'dsh-cli-log-images',
              }, t('row.imageCount', { count: images.length })),
            ])
          }
          return renderLogDim(row, rowKey)
        }

        /**
         * One meta row inside a cards view. Cards own this shape; it never
         * calls the log renderer and never reads a terminal-only field.
         */
        const parseTokenShort = value => {
          const text = String(value || '').replace(/,/g, '').trim().toLowerCase()
          const hit = /^([0-9]*\.?[0-9]+)\s*(k|m)?$/.exec(text)
          if (hit === null) return 0
          const number = Number(hit[1]) || 0
          return Math.round(hit[2] === 'm' ? number * 1000000 : hit[2] === 'k' ? number * 1000 : number)
        }
        const pad2 = value => String(value).padStart(2, '0')
        const formatAssistantStamp = at => {
          const date = typeof at === 'number' && at > 0 ? new Date(at) : null
          if (date === null) return ''
          return `${date.getMonth() + 1}\u6708${date.getDate()}\u65e5 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
        }
        /** N4: every assistant row shows a timestamp plus one usage chip in
         *  the cards/log renderers, matching the native metadata (the host's
         *  action bar cannot be referenced, so only these two are drawn). */
        function renderAssistantMeta(rows) {
          const list = Array.isArray(rows) ? rows : []
          const stamped = list.find(row => row && typeof row.at === 'number' && row.at > 0)
          const tokens = list.reduce((sum, row) => sum + (Number(row && row.tokens) || 0), 0)
          const seconds = list.reduce((sum, row) => sum + (Number(row && row.seconds) || 0), 0)
          const nodes = []
          if (stamped) nodes.push(h('span', { key: 't', className: 'dsh-cli-assistant-time' }, formatAssistantStamp(stamped.at)))
          const stat = [seconds > 0 ? `${Math.round(seconds * 10) / 10}s` : '', tokens > 0 ? `\u2193 ${tokenShort(tokens)} tokens` : ''].filter(Boolean).join(' \u00b7 ')
          nodes.push(h('span', { key: 's', className: 'dsh-cli-assistant-stats' }, stat === '' ? '\u00b7' : stat))
          return nodes.length === 0 ? null : h('div', { className: 'dsh-cli-assistant-meta' }, nodes)
        }
        function renderCardMeta(row) {
          const rowKey = row.rowId
          if (row.injected === true) return renderNotice(row, rowKey)
          if (row.tone === 'todo') return renderTodo(row, rowKey, 'cards')
          if (row.tone === 'job') return renderJobCard(row, rowKey, now)
          if (row.tone === 'turnend') return renderTurnFail(row, rowKey, 'cards')
          if (row.tone === 'shell') return renderShell(row, rowKey, 'cards')
          if (row.full !== undefined && row.diff === undefined) {
            return h('details', {
              key: `cr${rowKey}`,
              className: `dsh-cli-details ${row.tone}`,
              'data-turn': row.turn === undefined ? undefined : String(row.turn),
              open: opened(rowKey),
              onToggle: event => writeOpen(rowKey, event.currentTarget.open),
            }, [
              h('summary', { key: 's', className: `dsh-cli-row ${row.tone}` }, [
                row.dot === undefined ? null : h('span', { key: 'dot', className: `dsh-cli-dot dsh-cli-dot-${row.dot}` }),
                h('span', { key: 'txt' }, stripAnsi(row.text)),
              ]),
              h('div', { key: 'body', className: 'dsh-cli-details-body' }, [
                h('pre', { key: 'pre', className: 'dsh-cli-pre' }, ansiSegments(row.full).map((segment, order) => (
                  segment.className === undefined
                    ? h('span', { key: `p${order}` }, segment.text)
                    : h('span', { key: `p${order}`, className: segment.className }, segment.text)
                ))),
                row.path === undefined ? null : h('button', {
                  key: 'open',
                  type: 'button',
                  className: 'dsh-cli-more',
                  title: t('row.openFile'),
                  onClick: event => { event.stopPropagation(); if (OPEN.file) OPEN.file(row.path) },
                }, '\u2197'),
              ]),
            ])
          }
          const collapsible = row.full !== undefined || row.diff !== undefined
          return h('div', {
            key: `cr${rowKey}`,
            className: `dsh-cli-row ${row.tone}${collapsible ? ' dsh-cli-row-collapsible' : ''}`,
            'data-turn': row.turn === undefined ? undefined : String(row.turn),
            onClick: collapsible ? () => writeOpen(rowKey, !opened(rowKey)) : undefined,
          }, [
            row.dot === undefined ? null : h('span', { key: 'dot', className: `dsh-cli-dot dsh-cli-dot-${row.dot}` }),
            row.diff !== undefined && opened(rowKey)
              ? h('pre', { key: 'diff', className: 'dsh-cli-pre dsh-cli-diff' }, row.diff.map((line, i) => h('div', {
                key: i,
                className: line.startsWith('+') ? 'dsh-cli-add' : line.startsWith('-') ? 'dsh-cli-del' : undefined,
              }, [
                h('span', { key: 'n', className: 'dsh-cli-diff-n' }, String(i + 1).padStart(3, ' ')),
                line,
              ])))
              : h('span', { key: 'txt' }, (() => {
                const value = row.full !== undefined && opened(rowKey) ? row.full : row.text
                if (typeof value !== 'string' || value === '') return []
                const segments = ansiSegments(value)
                if (segments.length === 1 && segments[0].className === undefined) return linkify(h, value, OPEN)
                return segments.map((segment, order) => (segment.className === undefined
                  ? h('span', { key: `a${order}` }, linkify(h, segment.text, OPEN))
                  : h('span', { key: `a${order}`, className: segment.className }, segment.text)))
              })()),
            row.diff === undefined ? null : h('button', {
              key: 'diffToggle',
              type: 'button',
              className: 'dsh-cli-more',
              onClick: event => { event.stopPropagation(); writeOpen(rowKey, !opened(rowKey)) },
            }, opened(rowKey) ? t('row.less') : t('row.expand')),
            row.path === undefined ? null : h('button', {
              key: 'open',
              type: 'button',
              className: 'dsh-cli-more',
              title: t('row.openFile'),
              onClick: event => { event.stopPropagation(); if (OPEN.file) OPEN.file(row.path) },
            }, '\u2197'),
            row.full !== undefined && row.diff === undefined ? h('button', {
              key: 'more',
              type: 'button',
              className: 'dsh-cli-more',
              onClick: () => writeOpen(rowKey, !opened(rowKey)),
            }, opened(rowKey) ? t('row.less') : t('row.expand')) : null,
            row.images === undefined ? null : renderThumbs(row.images),
          ])
        }

        function renderGroup(segment) {
          // Tool blocks are visible by default (Claude's output is the tool line
          // plus its first three result lines); the toggle folds them away.
          const open = groups[segment.id] !== false
          return h('div', { key: `g${segment.id}`, className: 'dsh-cli-group' }, [
            h('button', {
              key: 'toggle',
              type: 'button',
              className: 'dsh-cli-group-toggle',
              onClick: () => setGroups(value => ({ ...value, [segment.id]: !open })),
            }, `${open ? '▾' : '▸'} ${segment.items.length} ${open ? t('row.rows') : t('row.rowsFolded')}`),
            ...(open ? segment.items.map(item => renderLogLine(item.row)) : []),
          ])
        }

        /** Tool icon for the native cards; no terminal prefixes anywhere. */
        function nativeToolIcon(name) {
          const lower = String(name || '').toLowerCase()
          if (lower === '') return '\u2699'
          if (/bash|shell|exec|terminal|run/.test(lower)) return '\u203A_'
          if (/read|cat|open|list/.test(lower)) return '\u25EB'
          if (/grep|search|find|glob/.test(lower)) return '\u2315'
          if (/web|fetch|http|browse/.test(lower)) return '\u2B21'
          if (/todo|plan|task/.test(lower)) return '\u2611'
          return '\u2699'
        }

        /** One `dt`+`dd` pair of the card's field grid (values are arg text). */
        function renderToolField(field) {
          const label = field.label === '' || field.label === undefined ? field.key : t(field.label)
          return h('div', {
            key: field.key,
            className: 'dsh-cli-tool-field',
            'data-field': field.key,
          }, [
            h('dt', { key: 't', className: 'dsh-cli-tool-dt' }, label),
            h('dd', { key: 'd', className: `dsh-cli-tool-dd${field.mono === true ? ' is-mono' : ''}` }, field.value),
          ])
        }

        /** A foldable sub-block: `任务内容` (subagent) or the to-do items. */
        function renderToolBlock(block) {
          const body = Array.isArray(block.items)
            ? h('ul', { key: 'b', className: 'dsh-cli-tool-todos' }, block.items.map((item, order) => h('li', {
              key: `i${order}`,
              className: `dsh-cli-tool-todo ${/^(completed|done)$/i.test(item.status) ? 'is-done' : /^(in_progress|running|active)$/i.test(item.status) ? 'is-active' : 'is-pending'}`,
            }, [
              h('span', { key: 'g', className: 'dsh-cli-tool-todo-mark' }, /^(completed|done)$/i.test(item.status) ? '\u2713' : /^(in_progress|running|active)$/i.test(item.status) ? '\u25B6' : '\u25CB'),
              h('span', { key: 't' }, item.content),
            ])))
            : h('pre', { key: 'b', className: 'dsh-cli-tool-block-body' }, block.text)
          return h('details', { key: block.key, className: 'dsh-cli-tool-block' }, [
            h('summary', { key: 's' }, t(block.labelKey)),
            body,
          ])
        }

        /**
         * One tool card, shaped by the call's tool family: title + typed summary
         * on the 24px head row, a `dl` field grid, foldable argument blocks, and
         * a `调用结果` area with the `查看` control. Reads `row.result`, which
         * `buildRows` attached by connecting `message.source.callId` back to the
         * `tool/call`.
         */
        function renderNativeToolCard(row, outputs, now) {
          const rowKey = row.rowId
          const name = String(row.toolName || 'tool')
          const variant = toolVariantOf(name)
          const title = variant === 'generic'
            ? `${t('tool.title.generic')} \u00B7 ${name.replace(/^mcp__[^_]+_+/, '')}`
            : t(toolTitleKeyOf(name))
          const summary = toolSummaryOf(name, row.toolArgsRaw)
          const running = row.state === 'running'
          const failed = row.state === 'error' || (row.result !== undefined && row.result.failed === true)
          let seconds = row.seconds
          if (seconds === undefined && row.startedAt !== undefined) {
            const clock = typeof now === 'number' ? now : Date.now()
            seconds = Math.max(0, Math.floor((clock - row.startedAt) / 1000))
          }
          const statusText = failed ? t('tool.status.failed') : running ? t('tool.status.started') : t('tool.status.done')
          const status = `${statusText}${seconds === undefined ? '' : ` \u00B7 ${t('tool.elapsed')} ${seconds}s`}`
          const head = h('div', { key: 'h', className: 'dsh-cli-native-tool-head' }, [
            h('span', { key: 'i', className: 'dsh-cli-native-tool-icon' }, nativeToolIcon(name)),
            h('span', { key: 'n', className: 'dsh-cli-native-tool-name' }, title),
            // The wire name stays in the accessibility tree: the visual title is
            // localized, the audit and a screen reader still get `subagent`.
            h('span', { key: 'sr', className: 'dsh-cli-sr' }, name),
            h('span', { key: 'dot', className: failed ? 'dsh-cli-native-tool-dot is-error' : 'dsh-cli-native-tool-dot' }),
            h('span', { key: 'a', className: 'dsh-cli-native-tool-args', title: summary }, summary),
            h('span', {
              key: 's',
              className: `dsh-cli-tool-status${running ? ' is-running' : ''}${failed ? ' is-error' : ''}`,
            }, status),
          ])
          const fields = toolFieldsOf(name, row.toolArgsRaw, {
            edit: row.edit,
            id: row.callId,
            name: row.meta && typeof row.meta === 'object' ? row.meta.name : '',
          })
          const children = [head]
          if (fields.length > 0) {
            children.push(h('dl', { key: 'f', className: 'dsh-cli-tool-fields' },
              fields.map(field => renderToolField(field))))
          }
          for (const block of toolBlocksOf(name, row.toolArgsRaw)) children.push(renderToolBlock(block))
          if (Array.isArray(row.diff) && row.diff.length > 0) {
            children.push(h('pre', { key: 'diff', className: 'dsh-cli-native-tool-pre dsh-cli-tool-diff' },
              row.diff.map((line, order) => h('div', {
                key: order,
                className: line.startsWith('+') ? 'dsh-cli-add' : line.startsWith('-') ? 'dsh-cli-del' : undefined,
              }, line))))
          }
          const resultText = row.result !== undefined && row.result.text !== undefined
            ? String(row.result.text)
            : outputs.map(output => String(output.row.text || '')).join('\n')
          const detailKey = `${rowKey}:out`
          const open = opened(detailKey)
          if (resultText !== '') {
            const result = toolResultSummaryOf(name, { text: resultText, failed, edit: row.edit })
            children.push(h('div', {
              key: 'r',
              className: 'dsh-cli-tool-result',
              'data-failed': failed ? 'true' : 'false',
            }, [
              h('div', { key: 'bar', className: 'dsh-cli-tool-result-bar' }, [
                h('span', { key: 'l', className: 'dsh-cli-tool-result-label' }, t('tool.result')),
                h('button', {
                  key: 'v',
                  type: 'button',
                  className: 'dsh-cli-tool-view',
                  'aria-expanded': open ? 'true' : 'false',
                  title: t('tool.viewHint'),
                  onClick: () => writeOpen(detailKey, !open),
                }, t('tool.view')),
              ]),
              h('div', { key: 'b', className: 'dsh-cli-tool-result-body' },
                result.head.map((line, order) => h('div', {
                  key: `l${order}`,
                  className: 'dsh-cli-tool-result-line',
                }, order === 0 && failed && !/^Error:/.test(String(line)) ? `Error: ${line}` : String(line)))),
              h('details', {
                key: 'full',
                className: 'dsh-cli-native-tool-result',
                open,
                onToggle: event => writeOpen(detailKey, event.currentTarget.open),
              }, [
                h('summary', { key: 's' }, `${t('native.output')} \u00B7 ${CORE.countLines(resultText)} ${t('native.lines')}`),
                h('pre', { key: 'p', className: 'dsh-cli-native-tool-pre' }, resultText.slice(0, 24000)),
              ]),
            ]))
          }
          return h('div', {
            key: `nt${rowKey}`,
            className: 'dsh-cli-native-tool',
            'data-tool': name,
            'data-call-id': row.callId,
            'data-state': running ? 'running' : failed ? 'error' : 'ok',
            'data-variant': variant,
            'data-turn': row.turn === undefined ? undefined : String(row.turn),
          }, children)
        }

        /**
         * Native transcript: the DSH chat surface. It consumes the same `buildRows`
         * model as log/cards — only the presentation differs.
         */
        function renderNative(rows, now) {
          const nodes = []
          let index = 0
          let block = 0
          const nextKey = () => `nb${block += 1}`
          const turnOf = row => (row.turn === undefined ? undefined : String(row.turn))
          while (index < rows.length) {
            const row = rows[index]
            // A result whose call row owns a card is painted inside that card;
            // the row itself stays in the model for log/cards.
            if (row.absorbed === true) { index += 1; continue }
            if (row.injected === true) {
              nodes.push(renderNotice(row, row.rowId))
              index += 1
              continue
            }
            if (row.tone === 'todo') {
              nodes.push(renderTodo(row, row.rowId, 'native'))
              index += 1
              continue
            }
            if (row.tone === 'job') {
              nodes.push(renderJobCard(row, row.rowId, now))
              index += 1
              continue
            }
            if (row.tone === 'turnend') {
              nodes.push(renderTurnFail(row, row.rowId, 'native'))
              index += 1
              continue
            }
            if (row.tone === 'shell') {
              nodes.push(renderShell(row, row.rowId, 'native'))
              index += 1
              continue
            }
            if (row.tone === 'user') {
              const text = String(row.text || '').replace(/^\u276F /, '').trim()
              nodes.push(h('div', { key: nextKey(), className: 'dsh-cli-native-user', 'data-turn': turnOf(row) },
                h('div', { className: 'dsh-cli-native-bubble' }, [
                  text === '' ? null : h('div', { key: 'text', className: 'dsh-cli-native-user-text' }, text),
                  renderThumbs(row.images),
                ])))
              index += 1
              continue
            }
            if (row.tone === 'assistant') {
              const group = []
              while (index < rows.length && rows[index].tone === 'assistant') {
                group.push(rows[index])
                index += 1
              }
              const text = group.map(item => item.text).join('\n')
              const streaming = group.some(item => item.streaming === true)
              // `markdownBlocks` is the one parser all modes share; a half
              // written body falls back to one plain block.
              nodes.push(h('div', {
                key: nextKey(),
                className: 'dsh-cli-native-answer',
                'data-turn': turnOf(group[0]),
              }, renderAssistantBlocks(`native:${index}:${text}`, text, `nm${index}-`, { native: true, copyLabel: t('row.copy'), links: OPEN, copy: copyToClipboard, labels: { copy: t('row.copy'), html: t('row.html'), open: t('row.open'), preview: t('row.htmlPreview') } }, streaming)))
              continue
            }
            if (row.tone === 'reason') {
              const body = row.full !== undefined ? String(row.full) : String(row.text || '')
              // Native folds thinking to "Think" plus a one-line preview of the
              // body instead of a character count.
              const previewLine = String(body).split('\n').map(line => line.trim()).find(line => line !== '') || ''
              const previewText = previewLine.length > 72 ? `${previewLine.slice(0, 72)}…` : previewLine
              const thinkKey = row.rowId
              nodes.push(h('details', {
                key: nextKey(),
                className: 'dsh-cli-native-think',
                'data-turn': turnOf(row),
                open: opened(thinkKey),
                // Same contract as the tool detail: read `open` during the
                // dispatch, because the updater runs after React nulls it.
                onToggle: event => writeOpen(thinkKey, event.currentTarget.open),
              }, [
                h('summary', { key: 's' }, [
                  row.streaming === true ? h('span', { key: 'd', className: 'dsh-cli-pulse' }, '● ') : null,
                  `${t('native.think')}${previewText === '' ? '' : `  ${previewText}`}`,
                ]),
                h('div', { key: 'b', className: 'dsh-cli-native-think-body' }, body),
              ]))
              index += 1
              continue
            }
            if (row.tone === 'tool' || row.tone === 'edit') {
              const outputs = []
              let cursor = index + 1
              while (cursor < rows.length && (rows[cursor].tone === 'output' || rows[cursor].tone === 'error')) {
                if (rows[cursor].absorbed !== true) outputs.push({ row: rows[cursor], key: cursor })
                cursor += 1
              }
              nodes.push(renderNativeToolCard(row, outputs, now))
              index = cursor
              continue
            }
            if (row.tone === 'output' || row.tone === 'error') {
              const text = stripAnsi(String(row.text || ''))
              if (row.tone === 'output') {
                const lines = CORE.countLines(String(row.text || ''))
                const outKey = row.rowId
                nodes.push(h('details', {
                  key: nextKey(),
                  className: 'dsh-cli-native-output',
                  open: opened(outKey),
                  // Same contract again: capture `open` before returning.
                  onToggle: event => writeOpen(outKey, event.currentTarget.open),
                }, [
                  h('summary', { key: 's' }, [
                    row.streaming === true ? h('span', { key: 'd', className: 'dsh-cli-pulse' }, '● ') : null,
                    `${row.streaming === true ? t('native.outputNow') : t('native.output')} \u00B7 ${lines} ${t('native.lines')}`,
                  ]),
                  h('pre', { key: 'b', className: 'dsh-cli-native-tool-pre' }, text.includes('\n') ? text : linkify(h, text, OPEN)),
                ]))
              } else {
                nodes.push(h('div', {
                  key: nextKey(),
                  className: 'dsh-cli-native-note error',
                }, text.includes('\n') ? text : linkify(h, text, OPEN)))
              }
              index += 1
              continue
            }
            if (row.tone === 'image' && row.sha !== undefined) {
              nodes.push(h('img', {
                key: nextKey(),
                className: 'dsh-cli-native-img',
                loading: 'lazy',
                src: `/api/dsh-cli/attachment?sha=${row.sha}`,
                alt: String(row.sha).slice(0, 8),
              }))
              index += 1
              continue
            }
            const text = stripAnsi(String(row.text || '')).replace(/^\u00B7\s*/, '')
            const warning = /fail|retry|retrying|ended|interrupt/i.test(text)
            const longText = text.indexOf('\n') >= 0 || text.length > 80
            const className = row.tone === 'error'
              ? 'dsh-cli-native-note error'
              : warning ? 'dsh-cli-native-note warn'
                : longText ? 'dsh-cli-native-note' : 'dsh-cli-native-meta'
            nodes.push(h('div', { key: nextKey(), className }, text))
            index += 1
          }
          return nodes
        }

      if (embed) {
        // The host conversation owns the durable transcript, but a local row
        // (a `/` notice or a `!command`) has no host event behind it: repaint
        // those here, shell rows through the same renderer as the other modes.
        const embedLocal = (displayRows || []).filter(row => row && typeof row.rowId === 'string'
          && (row.rowId.startsWith('local:') || row.rowId.startsWith('shell:')))
        const embedShells = embedLocal.map((row, index) => {
          if (row.tone === 'shell') return renderShell(row, row.rowId === undefined ? `shell-embed-${index}` : row.rowId, 'native')
          return h('div', { key: `lo${index}`, className: 'dsh-cli-native-note' }, stripAnsi(String(row.text || '')))
        })
        return h('div', {
          className: 'dsh-cli-flow',
          ref: flowRef,
          'data-embed': '1',
          onScroll: event => {
            // The inner host scroll body owns scrolling; this outer node never
            // scrolls, so the scroll writer only has to keep "pinned" truthful.
            if (SCROLL_WRITER.programmatic > 0) return
            const node = event.currentTarget
            pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32
          },
        }, embedShells.length === 0 ? embed : [embed, h('div', {
          key: 'shells',
          className: 'dsh-cli-embed-shells',
        }, embedShells)])
      }

      return h(
        'div',
        {
          className: 'dsh-cli-flow',
          ref: flowRef,
          onScroll: event => {
            // Only the reader moves the transcript: a write the panel made
            // itself (follow, restore, to-bottom) is not a position change.
            if (SCROLL_WRITER.programmatic > 0) return
            const node = event.currentTarget
            pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32
          },
        },
        h('div', { className: 'dsh-cli-column', 'data-mode': mode },
          displayRows.length === 0
            ? h('div', { className: 'dsh-cli-empty' }, [
              h('div', { key: 'a' }, t('panel.empty')),
              h('div', { key: 'b', className: 'dsh-cli-empty-hint' }, t('panel.emptyHint')),
            ])
            : MODES[mode].project({
              rows: displayRows,
              native: () => h('div', { key: 'native', className: 'dsh-cli-native' }, renderNative(nativeRows, now)),
              cards: () => cardGroups.map((group, index) => h(
                'div',
                { key: group.key === undefined ? index : group.key, className: `dsh-cli-card ${group.tone}`, 'data-turn': (group.rows.find(r => r.turn !== undefined) || {}).turn },
                group.tone === 'meta'
                  ? group.rows.map(row => renderCardMeta(row))
                  : [
                    // A user turn is literal input, never Markdown: running it
                    // through the Markdown parser collapsed single newlines and
                    // joined a numbered list into one paragraph.
                    group.tone === 'user'
                      ? h('div', { key: 'usertext', className: 'dsh-cli-card-user-text' }, group.rows.map(row => String(row.text || '')).join('\n'))
                      : renderAssistantBlocks(`cards:${index}:${group.rows.map(row => row.text).join('\n')}`, group.rows.map(row => row.text).join('\n'), `c${index}-`, { links: OPEN, copy: copyToClipboard, labels: { copy: t('row.copy'), html: t('row.html'), open: t('row.open'), preview: t('row.htmlPreview') } }, group.rows.some(row => row.streaming === true)),
                    group.tone === 'user'
                      ? renderThumbs(group.rows.reduce((all, item) => all.concat(item.images || []), []))
                      : null,
                    group.tone === 'assistant' ? renderAssistantMeta(group.rows) : null,
                    h('button', {
                      key: 'copy',
                      type: 'button',
                      className: 'dsh-cli-more',
                      title: t('row.copy'),
                      onClick: () => {
                        const text = group.rows.map(row => row.text).join('\n')
                        if (navigator.clipboard && navigator.clipboard.writeText) {
                          navigator.clipboard.writeText(text).then(() => setNotice(t('row.copied'))).catch(() => {})
                        }
                      },
                    }, '⧉'),
                  ],
              )),
              log: () => segments.map(segment => (segment.kind === 'row' ? renderLogLine(segment.row) : renderGroup(segment))),
            }),
        ),
      )
    }

    const Transcript = typeof React.memo === 'function' ? React.memo(TranscriptView) : TranscriptView

    /** Session picker root: /resume, forcePicker and the "+" menu all use it. */
    const ICON_PLUS = { d: 'M8 3v10M3 8h10' }
    const ICON_CHEVRON = { d: 'M4 6l4 4 4-4' }
    const ICON_SHIELD = { d: 'M8 1.8l5 1.9v3.6c0 4-2.6 5.6-5 6.7-2.4-1.1-5-2.7-5-6.7V3.7z' }
    const ICON_GAUGE = { d: 'M8 13a5 5 0 1 1 5-5M8 8l3-2' }
    const ICON_DB = { d: 'M3 4.5c0-1 2.2-1.8 5-1.8s5 .8 5 1.8-2.2 1.8-5 1.8-5-.8-5-1.8zM3 4.5v7c0 1 2.2 1.8 5 1.8s5-.8 5-1.8v-7' }
    const ICON_CONTEXT = { d: 'M2.5 11a5.5 5.5 0 1 1 11 0z' }

    function LineIcon(props) {
      const paths = props.paths || []
      return h('svg', {
        width: props.size || 16,
        height: props.size || 16,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      }, paths.map((d, index) => h('path', { key: index, d })))
    }

    /**
     * Composer row 1: attachment, permission chip, model chip — the native
     * composer's own controls. Both chips are real controls: the permission
     * chip writes through `/permission <preset>`, the model chip opens the
     * same picker as Opt+P.
     */
    /** L12: running subagents / background jobs / live shell, one chip. */
    function RunningChip(props) {
      const { t, ctx, sessionId, local } = props
      const onOpenAgentSession = typeof props.onOpenAgentSession === 'function' ? props.onOpenAgentSession : null
      const life = useAlive()
      const [catalog, setCatalog] = React.useState([])
      const [childValues, setChildValues] = React.useState({})
      const [jobs, setJobs] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const [placement, setPlacement] = React.useState('above')
      const [offsetX, setOffsetX] = React.useState(0)
      const wrapRef = React.useRef(null)
      const readRef = React.useRef(null)
      const refreshedRef = React.useRef(new Set())
      const shellRows = Array.isArray(local) ? local.filter(row => row && row.tone === 'shell' && row.shell && row.shell.status === 'running') : []
      const runningCount = catalog.filter(row => childValues[row.id] && childValues[row.id].running === true).length
      React.useEffect(() => {
        const sessions = serviceOf(ctx, 'sessions')
        if (!sessions || !sessions.list || typeof sessions.list.getSnapshot !== 'function') return undefined
        let alive = true
        const read = () => {
          if (!alive) return
          try {
            const snap = sessions.list.getSnapshot()
            const node = snap.projectionsBySession && snap.projectionsBySession[sessionId]
            const values = node && node.values ? node.values : {}
            const rows = Array.isArray(values.subagentCatalog) ? values.subagentCatalog : []
            const child = {}
            for (const row of rows) {
              const childNode = snap.projectionsBySession && snap.projectionsBySession[row.id]
              const childVals = childNode && childNode.values ? childNode.values : {}
              child[row.id] = {
                running: Boolean(snap.byId && snap.byId[row.id] && snap.byId[row.id].running === true),
                timing: childVals.subagentTiming,
                usage: childVals.tokenUsage,
              }
            }
            setCatalog(rows)
            setChildValues(child)
            // Historical catalogs are projected before their children are, so
            // tokenUsage/subagentTiming are missing until each child session is
            // refreshed. Do it once per child, then re-read.
            try {
              if (refreshedRef.current && typeof sessions.refreshProjections === 'function') {
                for (const row of rows) {
                  const known = child[row.id] || {}
                  if (known.usage && known.timing) continue
                  if (refreshedRef.current.has(row.id) || refreshedRef.current.size >= 24) continue
                  refreshedRef.current.add(row.id)
                  const pending = sessions.refreshProjections(row.id)
                  if (pending && typeof pending.then === 'function') pending.then(read).catch(() => {})
                }
              }
            } catch { /* optional */ }
          } catch { /* service restarting */ }
        }
        readRef.current = read
        read()
        let unsubscribe = null
        try { if (typeof sessions.list.subscribe === 'function') unsubscribe = sessions.list.subscribe(read) } catch { /* optional */ }
        // Without this refresh `subagentCatalog` is undefined and the chip never appears.
        try {
          const refresh = typeof sessions.refreshProjections === 'function' ? sessions.refreshProjections(sessionId) : null
          if (refresh && typeof refresh.then === 'function') refresh.then(read).catch(() => {})
        } catch { /* optional */ }
        return () => {
          alive = false
          readRef.current = null
          if (typeof unsubscribe === 'function') unsubscribe()
        }
      }, [ctx, sessionId])
      // One 1s tick only while something is actually running; it refreshes
      // the elapsed time, never the catalog itself.
      React.useEffect(() => {
        if (runningCount === 0) return undefined
        const timer = setInterval(() => {
          if (!life.isAlive()) return
          if (typeof readRef.current === 'function') readRef.current()
        }, 1000)
        return () => clearInterval(timer)
      }, [runningCount])
      // The jobs service is not declared in package.json; inject lazily and
      // hide the segment entirely when it is unavailable instead of showing 0.
      React.useEffect(() => {
        let dispose = null
        try {
          if (typeof ctx.inject === 'function') {
            const maybe = ctx.inject(['jobs'], scope => {
              const service = scope && scope.jobs
              const readJobs = () => {
                try {
                  const state = service && service.state
                  const rows = state && state.rows ? state.rows[sessionId] : undefined
                  const list = Array.isArray(rows) ? rows : []
                  setJobs(list.map(row => ({
                    id: String(row.id || row.key || ''),
                    label: String(row.label || row.title || row.kind || row.id || ''),
                    live: row.status === 'running' || row.status === 'stopping',
                  })))
                } catch { setJobs(null) }
              }
              readJobs()
              const timer = setInterval(readJobs, 2000)
              return () => clearInterval(timer)
            })
            if (typeof maybe === 'function') dispose = maybe
          }
        } catch { setJobs(null) }
        return () => { if (typeof dispose === 'function') dispose() }
      }, [ctx, sessionId])
      React.useEffect(() => {
        if (!open) return undefined
        const onKey = event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
          restoreComposerFocus('chip')
        }
        document.addEventListener('keydown', onKey, true)
        return () => document.removeEventListener('keydown', onKey, true)
      }, [open])
      React.useEffect(() => {
        if (!open) return undefined
        const onPointer = event => {
          const wrap = wrapRef.current
          if (wrap && event && event.target && typeof wrap.contains === 'function' && wrap.contains(event.target)) return
          // Outside dismissal also hands the focus back to the composer.
          setOpen(false)
          restoreComposerFocus('chip')
        }
        document.addEventListener('pointerdown', onPointer, true)
        return () => document.removeEventListener('pointerdown', onPointer, true)
      }, [open])
      const jobList = Array.isArray(jobs) ? jobs : []
      const liveJobs = jobList.filter(row => row.live === true)
      if (catalog.length === 0 && liveJobs.length === 0 && shellRows.length === 0) return null
      const parts = []
      if (catalog.length > 0) parts.push(`${catalog.length} ${t('run.agents')}`)
      if (runningCount > 0) parts.push(`${runningCount} ${t('run.running')}`)
      if (liveJobs.length > 0) parts.push(`${liveJobs.length} ${t('run.jobs')}`)
      if (shellRows.length > 0) parts.push(`!${shellRows.length}`)
      const live = runningCount > 0 || liveJobs.length > 0 || shellRows.length > 0
      const openSession = id => {
        try {
          const ui = serviceOf(ctx, 'uiWorkspace')
          if (ui && typeof ui.openSession === 'function') ui.openSession(id)
        } catch { /* host may be disposed */ }
        setOpen(false)
      }
      const msText = value => {
        if (!value || typeof value !== 'object') return ''
        const total = Number(value.settledMs || 0) + (value.active && typeof value.active.since === 'number' ? Date.now() - value.active.since : 0)
        return total > 0 ? `${Math.max(1, Math.round(total / 1000))}s` : ''
      }
      const tokOf = usage => usage ? Number(usage.uncachedInputTokens || 0) + Number(usage.outputTokens || 0) + Number(usage.cacheReadTokens || 0) + Number(usage.cacheWriteTokens || 0) : 0
      const statusOf = child => child.running === true
        ? t('run.running')
        : (child.timing && child.timing.lastTurnCompleted ? t('run.done') : t('run.idle'))
      const settledOf = child => child.timing && Number.isFinite(child.timing.settledMs) ? child.timing.settledMs : 0
      // L12b: one predicate (byId[id].running) drives the chip dot, the count
      // and every row dot; running rows sort first, then most recently settled.
      const ordered = catalog.slice().sort((left, right) => {
        const leftRunning = childValues[left.id] && childValues[left.id].running === true
        const rightRunning = childValues[right.id] && childValues[right.id].running === true
        if (leftRunning !== rightRunning) return leftRunning ? -1 : 1
        const settled = settledOf(childValues[right.id] || {}) - settledOf(childValues[left.id] || {})
        if (settled !== 0) return settled
        return Number(right.createdAt || 0) - Number(left.createdAt || 0)
      })
      const closePopover = () => {
        setOpen(false)
        restoreComposerFocus('chip')
      }
      const toggle = () => {
        if (open) { closePopover(); return }
        try {
          const wrap = wrapRef.current
          const rect = wrap && typeof wrap.getBoundingClientRect === 'function' ? wrap.getBoundingClientRect() : null
          if (rect) {
            setPlacement(rect.top < 480 ? 'below' : 'above')
            const width = Math.min(420, window.innerWidth - 16)
            const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
            setOffsetX(left - rect.left)
          }
        } catch { /* geometry is best-effort */ }
        setOpen(true)
      }
      return h('span', { className: 'dsh-cli-runwrap', ref: wrapRef }, [
        h('button', {
          key: 'chip',
          type: 'button',
          className: 'dsh-cli-runchip',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          'data-run-agents': String(catalog.length),
          'data-run-running': String(runningCount),
          onClick: toggle,
        }, [
          h('span', { key: 'd', className: `dsh-cli-rundot${live ? ' is-live' : ''}` }),
          h('span', { key: 'x' }, parts.join(' · ')),
          h('span', { key: 'c' }, '▾'),
        ]),
        open ? h('div', {
          key: 'pop',
          className: `dsh-cli-runpop${placement === 'below' ? ' is-below' : ''}`,
          role: 'dialog',
          'aria-label': t('run.header'),
          style: { left: offsetX },
        }, [
          h('div', { key: 'head', className: 'dsh-cli-runhead' }, [
            h('span', { key: 't', className: 'dsh-cli-runhead-title' }, t('run.header')),
            h('button', {
              key: 'x',
              type: 'button',
              className: 'dsh-cli-runclose',
              'aria-label': t('run.close'),
              onClick: closePopover,
            }, '×'),
          ]),
          h('div', { key: 'list', className: 'dsh-cli-runlist' }, [
            ...ordered.map(row => {
              const child = childValues[row.id] || {}
              const label = String(row.label || row.name || row.id)
              const sub = [row.name && row.name !== label ? row.name : '', row.mode || '', statusOf(child), msText(child.timing)].filter(Boolean).join(' · ')
              const tokens = tokOf(child.usage)
              return h('div', { key: row.id, className: `dsh-cli-runrow${child.running === true ? ' is-live' : ''}`, onClick: event => {
                const native = Boolean(event && (event.metaKey === true || event.ctrlKey === true))
                if (onOpenAgentSession !== null) onOpenAgentSession(row.id, { native })
                else openSession(row.id)
                setOpen(false)
              } }, [
                h('span', { key: 'd', className: `dsh-cli-rundot${child.running === true ? ' is-live' : ''}` }),
                h('span', { key: 'm', className: 'dsh-cli-runmain' }, [
                  h('div', { key: 'l', className: 'dsh-cli-runlabel' }, label),
                  sub === '' ? null : h('div', { key: 's', className: 'dsh-cli-runsub' }, sub),
                ]),
                tokens > 0 ? h('span', { key: 't', className: 'dsh-cli-runtok' }, `${tokens} tok`) : null,
                h('span', { key: 'g', className: 'dsh-cli-runtok' }, '›'),
              ])
            }),
            ...jobList.map(row => h('div', { key: `job:${row.id}`, className: 'dsh-cli-runrow' }, [
              h('span', { key: 'd', className: `dsh-cli-rundot${row.live ? ' is-live' : ''}` }),
              h('span', { key: 'm', className: 'dsh-cli-runmain' }, [
                h('div', { key: 'l', className: 'dsh-cli-runlabel' }, row.label),
                h('div', { key: 's', className: 'dsh-cli-runsub' }, t('run.job')),
              ]),
            ])),
            ...shellRows.map(row => h('div', { key: `shell:${row.rowId}`, className: 'dsh-cli-runrow' }, [
              h('span', { key: 'd', className: 'dsh-cli-rundot is-live' }),
              h('span', { key: 'm', className: 'dsh-cli-runmain' }, [
                h('div', { key: 'l', className: 'dsh-cli-runlabel' }, String(row.shell.command || '!')),
                h('div', { key: 's', className: 'dsh-cli-runsub' }, t('run.shell')),
              ]),
            ])),
            ordered.length === 0 && liveJobs.length === 0 && shellRows.length === 0
              ? h('div', { key: 'empty', className: 'dsh-cli-runempty' }, t('run.empty'))
              : null,
          ]),
          h('div', { key: 'foot', className: 'dsh-cli-runfoot' }, t('run.foot')),
        ]) : null,
      ])
    }

    function ComposerBar(props) {
      const { t, face, modelLabel, permissionValue, onOpenModel, onOpenPermission, onOpenCommands, onPickFiles, fileRef, onOpenSettings, composerStyle, mode, onSelectMode } = props
      const described = modelLabel || describeModel(face)
      // A panel without a bound Session (the main view before a session is
      // picked) has no modelSelection projection. Keep the chip visible and
      // labelled so it still opens the same picker as Opt+P; never invent a
      // model name.
      const model = described === '' || described === '—' ? t('composer.model') : described
      const permissionLabel = permissionLabelOf(t, permissionValue)
      return h('div', { className: 'dsh-cli-cbar' }, [
        h('button', {
          key: 'settings',
          type: 'button',
          className: 'dsh-cli-csettings',
          title: t('settings.button'),
          'aria-label': t('settings.button'),
          onClick: () => { if (typeof onOpenSettings === 'function') onOpenSettings() },
        }, h('svg', {
          xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 16 16', fill: 'none', strokeWidth: '1', 'aria-hidden': true,
        }, [
          h('path', { key: 'gear', d: 'M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z', stroke: 'currentColor' }),
          h('path', { key: 'lens', d: 'M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z', stroke: 'currentColor' }),
        ])),
        h('button', {
          key: 'add',
          type: 'button',
          className: 'dsh-cli-cadd',
          title: t('composer.attach'),
          'aria-label': t('composer.attach'),
          onClick: () => { if (typeof onOpenCommands === 'function') onOpenCommands() },
        }, h(LineIcon, { paths: [ICON_PLUS.d], size: 14 })),
        h('input', {
          key: 'file',
          ref: fileRef,
          type: 'file',
          multiple: true,
          hidden: true,
          onChange: event => {
            const files = event.target && event.target.files ? Array.from(event.target.files) : []
            if (typeof onPickFiles === 'function' && files.length > 0) onPickFiles(files)
            if (event.target) event.target.value = ''
          },
        }),
        composerStyle === 'v1'
          ? h(ModeSwitcher, {
            key: 'mode',
            className: 'dsh-cli-composer-mode',
            title: t('panel.modeHint'),
            t,
            mode,
            modes: props.modes,
            onSelect: onSelectMode,
          })
          : null,
        permissionLabel === '' ? null : h('button', {
          key: 'perm',
          type: 'button',
          className: 'dsh-cli-cchip dsh-cli-cperm',
          title: `${t('composer.permission')}: ${permissionLabel}`,
          'aria-label': `${t('composer.permission')}: ${permissionLabel}`,
          'aria-haspopup': 'menu',
          onClick: onOpenPermission,
        }, [
          h(LineIcon, { key: 'i', paths: [ICON_SHIELD.d] }),
          h('span', { key: 'l', className: 'dsh-cli-cchip-label' }, permissionLabel),
          h(LineIcon, { key: 'c', paths: [ICON_CHEVRON.d], size: 14 }),
        ]),
        props.runningChip === undefined ? null : props.runningChip,
        h('span', { key: 'spacer', className: 'dsh-cli-cspacer' }),
        h('button', {
          key: 'model',
          type: 'button',
          className: 'dsh-cli-cchip dsh-cli-cmodel',
          title: `${t('composer.model')}: ${model}`,
          'aria-label': `${t('composer.model')}: ${model}`,
          'aria-haspopup': 'menu',
          onClick: onOpenModel,
        }, [
          h('span', { key: 'l', className: 'dsh-cli-cchip-label' }, model),
          h(LineIcon, { key: 'c', paths: [ICON_CHEVRON.d], size: 14 }),
        ]),
      ])
    }

    /**
     * Composer row 2: the status strip. Values come from `hudSnapshot.stats`,
     * which follows the native formulas; a value that cannot be derived is
     * omitted rather than invented. The running line is the first segment, so
     * it never changes the row height.
     */
    function StatusRow(props) {
      const { t, mode, onSelectMode } = props
      // S11: the classic v1 preset shows the switch in the chip row, so its
      // in-card line carries the version only (never a second switch).
      const showMode = props.modeSwitch !== false
      // N6: the activity / usage / context numbers are the host's own pills,
      // rendered by the embedded composer dock and left in their natural flow.
      // This row draws no statistics: version + mode switch only.
      return h('div', { className: 'dsh-cli-stats' }, [
        h('span', { key: 'spacer', className: 'dsh-cli-cspacer' }),
        h('span', { key: 'v', className: 'dsh-cli-hud-version', title: t('panel.label') }, `v${VERSION}`),
        showMode ? h(ModeSwitcher, {
          key: 'mode',
          className: 'dsh-cli-stats-mode',
          title: t('panel.modeHint'),
          t,
          mode,
          modes: props.modes,
          onSelect: onSelectMode,
        }) : null,
      ])
    }

    function PaneTabs(props) {
      const { hidden, t, sessionId, setSessionId, byId, tabTitles, dropTab, setAutoPick } = props
      if (hidden) return null
      return h(
        'div',
        { className: 'dsh-cli-tabs' },
        TABS.list.map(id => h(
          'span',
          { key: id, className: `dsh-cli-tab${id === sessionId ? ' active' : ''}`, 'data-session': id, draggable: true, onDragStart: event => { event.dataTransfer.setData('text/dsh-session', id) } },
          h('button', {
            type: 'button',
            className: 'dsh-cli-tab-label',
            title: (byId[id] && byId[id].displayTitle) || id,
            onClick: () => setSessionId(id),
          }, (tabTitles[id] || (byId[id] && byId[id].displayTitle) || id)),
          h('button', {
            type: 'button',
            className: 'dsh-cli-tab-close',
            title: t('panel.close'),
            onClick: () => {
              dropTab(id)
              if (id !== sessionId) return
              const remaining = TABS.list[TABS.list.length - 1]
              if (remaining === undefined) {
                setAutoPick(false)
                setSessionId(null)
              } else {
                setSessionId(remaining)
              }
            },
          }, '×'),
        )),
        h('button', {
          type: 'button',
          className: 'dsh-cli-tab-add',
          title: t('panel.newHint'),
          onClick: () => { setAutoPick(false); setSessionId(null) },
        }, '+'),
      )
    }

    function PaneBar(props) {
      const {
        hidden, t, title, vim, vimNormal, modelLabel, faceRef,
        PROBLEMS, summary, fixedSessionId, openNewSession, setAutoPick, setSessionId,
      } = props
      if (hidden || fixedSessionId !== null) return null
      const modelText = modelLabel || describeModel(faceRef.current)
      return h(
        'div',
        { className: 'dsh-cli-bar' },
        h('b', null, t('panel.bar', { title: title || '—' })),
        h('span', { className: 'dsh-cli-bar-version' }, `v${VERSION}`),
        vim ? h('span', { key: 'vim', className: `dsh-cli-bar-model dsh-cli-bar-vim${vimNormal ? ' is-normal' : ''}` }, vimNormal ? 'NORMAL' : 'INSERT') : null,
        h('span', { key: 'model', className: 'dsh-cli-bar-model', title: modelText }, modelText),
        PROBLEMS.length === 0 ? null : h('span', {
          title: PROBLEMS.join('\n'),
          className: 'dsh-cli-bar-notice',
        }, `! ${PROBLEMS.length} problem${PROBLEMS.length > 1 ? 's' : ''}`),
        summary && summary.cwd ? h('span', { key: 'cwd', className: 'dsh-cli-bar-cwd', title: summary.cwd }, summary.cwd) : null,
        fixedSessionId === null ? h(
          'button',
          {
            type: 'button',
            className: 'dsh-cli-bar-button-flush',
            onClick: () => { setAutoPick(false); setSessionId(null) },
          },
          t('panel.switch'),
        ) : null,
        fixedSessionId === null ? h(
          'button',
          { type: 'button', className: 'dsh-cli-bar-button-gap', onClick: () => { openNewSession() } },
          t('panel.new'),
        ) : null,
      )
    }

    function InputBar(props) {
      const {
        t, vim, vimNormal, draft, inputRef, keyCtxRef, pastes, setPastes, pasteStash,
        notice, queued, queueCount, hostQueueCount, sendQueuedNow, sendQueuedItem, deleteQueued, api,
      } = props
      const {
        overlay, summary, atDir, ctx, serviceOf, loadAtEntries,
        setAtEntries, setAtNote, paletteMoved, life, setQuery, setOverlay,
      } = api
      const [value, setValue] = React.useState(() => draft.get())
      const [queueOpen, setQueueOpen] = React.useState(false)
      const totalQueued = Number.isFinite(queueCount) ? queueCount : queued.length
      const valueRef = React.useRef(value)
      valueRef.current = value

      const setLocal = next => {
        const current = draft.get()
        const nextValue = typeof next === 'function' ? next(current) : String(next ?? '')
        draft.input(nextValue)
        valueRef.current = nextValue
        setValue(nextValue)
      }

      React.useEffect(() => draft.attach(setValue), [draft])
      // Self-growth reads its cap from the stylesheet (--dcli-input-max): one
      // number, one place, and CSS max-height keeps the same limit. Past the
      // cap the textarea scrolls inside itself instead of growing the column.
      const inputMax = () => {
        const node = inputRef.current
        const root = node && typeof node.closest === 'function' ? node.closest('.dsh-cli-root') : null
        if (root && typeof getComputedStyle === 'function') {
          const px = parseFloat(getComputedStyle(root).getPropertyValue('--dcli-input-max'))
          if (Number.isFinite(px) && px > 0) return px
        }
        return 168
      }
      const resizeInput = node => {
        if (!node || !node.style) return
        node.style.height = 'auto'
        node.style.height = `${Math.min(Number(node.scrollHeight) || 0, inputMax())}px`
      }
      React.useEffect(() => { resizeInput(inputRef.current) }, [value])

      // Chips are the source of truth for attachments now; the sentinel count
      // is the only thing the text carries. A trailing deletion trims the list
      // here, a deletion in the middle is resolved by `imageSlotsRemoved` in
      // onChange. The paste stash is this panel's own, and the prune is scoped
      // to the session that owns the visible draft: switching to session B must
      // not delete the payload session A is about to send.
      React.useEffect(() => {
        // Read the controller, not the render prop: hydration writes the
        // newest value there first, and a prune from the previous render must
        // not clear chips the new value owns.
        const current = String(draft.get() || '')
        const slots = CORE.imageSlotCount(current)
        setPastes(list => {
          const next = list.slice(0, slots)
          return next.length === list.length ? list : next
        })
        // The session is read here rather than listed as a dependency: the
        // prune must run for the value that belongs to it, and that value lands
        // one render after the session changes.
        pasteStash.prune(current, draft.sessionId())
        // Bytes arrive after the paste; persist the draft again once they do.
        draft.refresh?.()
      }, [value, pasteStash, pastes])

      /** Remove one chip and the sentinel it owns, in one edit. */
      const removeChip = index => {
        setLocal(current => CORE.removeImageSlot(current, index))
        setPastes(list => list.filter((item, at) => at !== index))
      }

      /**
       * One Backspace/Delete on a sentinel drops the whole attachment. The
       * chip and the character are the same edit, so neither can outlive the
       * other.
       */
      const removeSlotAtCaret = event => {
        if (event.key !== 'Backspace' && event.key !== 'Delete') return false
        const node = event.currentTarget
        if (!node) return false
        const start = node.selectionStart == null ? value.length : node.selectionStart
        const end = node.selectionEnd == null ? start : node.selectionEnd
        if (start !== end) return false
        const ordinal = event.key === 'Backspace'
          ? CORE.imageSlotBefore(value, start)
          : CORE.imageSlotAfter(value, start)
        if (ordinal < 0) return false
        event.preventDefault()
        removeChip(ordinal)
        if (typeof node.setSelectionRange === 'function') {
          const caret = event.key === 'Backspace' ? start - 1 : start
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => node.setSelectionRange(caret, caret))
          else node.setSelectionRange(caret, caret)
        }
        return true
      }

      const onKeyDown = React.useCallback(event => {
        if (removeSlotAtCaret(event)) return
        const keyContext = keyCtxRef.current
        if (keyContext) dispatchKeys(KEY_SPECS, keyContext, event, 'textarea')
      }, [keyCtxRef, value])

      return h(React.Fragment, null,
        pastes.length === 0 ? null : h('div', { className: 'dsh-cli-hint dsh-cli-pastes' }, pastes.map((image, index) => h('span', {
          key: image.id || index,
          className: `dsh-cli-paste-chip${image.unsaved === true ? ' is-missing' : ''}`,
          title: image.unsaved === true ? t('input.imageMissing') : CORE.imageNameOf(image),
        }, [
          image.unsaved === true
            ? h('span', { key: 'm', className: 'dsh-cli-paste-missing' }, `⚠ ${t('input.imageMissing')}`)
            : h('img', {
              key: 'i',
              className: 'dsh-cli-paste-img',
              src: CORE.imagePreviewSrc(image),
              alt: CORE.imageNameOf(image),
              loading: 'lazy',
            }),
          h('button', {
            key: 'x',
            type: 'button',
            className: 'dsh-cli-paste-remove',
            title: t('input.removeImage'),
            onClick: () => removeChip(index),
          }, '×'),
        ]))),
        notice === '' ? null : h('div', { className: 'dsh-cli-hint' }, notice),
        hostQueueCount > 0 ? h('div', { className: 'dsh-cli-hint dsh-cli-host-queue' }, `${t('input.hostQueue')} ${hostQueueCount}`) : null,
        queued.length === 0 ? null : h('div', { className: 'dsh-cli-hint dsh-cli-queued' }, [
          h('div', { key: 'head', className: 'dsh-cli-queue-head' }, [
            h('span', { key: 'l' }, `${t('input.queued')} ${totalQueued}: `),
            h('span', { key: 'v', className: 'dsh-cli-queue-first', title: queued[0].text }, String(queued[0].text || '').slice(0, 90)),
            totalQueued > 1 ? h('button', {
              key: 'toggle',
              type: 'button',
              className: 'dsh-cli-queue-toggle',
              onClick: () => setQueueOpen(open => !open),
            }, queueOpen ? t('input.collapse') : t('input.expand')) : null,
            h('button', {
              key: 'send',
              type: 'button',
              className: 'dsh-cli-cta',
              title: t('input.sendNowHint'),
              onClick: () => sendQueuedNow(),
            }, t('input.sendNow')),
            h('span', { key: 'h', className: 'dsh-cli-kbd' }, 'Ctrl+Enter'),
          ]),
          queueOpen ? h('div', { key: 'list', className: 'dsh-cli-queue-list' }, queued.map((item, index) => h('div', {
            key: item.id === undefined ? index : item.id,
            className: 'dsh-cli-queue-item',
          }, [
            h('span', { key: 'n', className: 'dsh-cli-queue-index' }, `${index + 1}.`),
            h('span', { key: 't', className: 'dsh-cli-queue-text', title: item.text }, String(item.text || '')),
            h('span', { key: 'a', className: 'dsh-cli-queue-age' }, relativeAgo(item.at)),
            h('button', {
              key: 's',
              type: 'button',
              className: 'dsh-cli-queue-send',
              title: t('input.sendNowHint'),
              onClick: () => sendQueuedItem(item.id),
            }, t('input.sendNow')),
            h('button', {
              key: 'x',
              type: 'button',
              className: 'dsh-cli-queue-delete',
              title: t('input.queueDeleteTitle'),
              onClick: () => deleteQueued(item.id),
            }, '×'),
          ]))) : null,
        ]),
        h(
          'div',
          { className: 'dsh-cli-input' },
          h('span', { key: 'prompt' }, vim ? (vimNormal ? 'NORMAL' : 'INSERT') : '❯'),
          h('textarea', {
            ref: inputRef,
            rows: 1,
            value,
            placeholder: t('panel.placeholder'),
            onPaste: event => {
              const pastedText = event.clipboardData && typeof event.clipboardData.getData === 'function' ? event.clipboardData.getData('text/plain') : ''
              if (typeof pastedText === 'string' && pastedText.length > 800 && !(event.clipboardData && event.clipboardData.files && event.clipboardData.files.length > 0)) {
                event.preventDefault()
                const id = nextPasteId()
                pasteStash.remember(id, pastedText, draft.sessionId())
                const lines = CORE.countLines(pastedText)
                const token = `[pasted #${id} +${lines} lines]`
                const node = event.currentTarget
                const start = node.selectionStart == null ? 0 : node.selectionStart
                const end = node.selectionEnd == null ? start : node.selectionEnd
                const current = valueRef.current
                const next = `${current.slice(0, start)}${token}${current.slice(end)}`
                setLocal(next)
                const caret = start + token.length
                if (typeof node.setSelectionRange === 'function') {
                  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => node.setSelectionRange(caret, caret))
                  else node.setSelectionRange(caret, caret)
                }
                return
              }
              const items = event.clipboardData && event.clipboardData.files ? Array.from(event.clipboardData.files) : []
              const files = items.filter(item => /^image\//.test(item.type))
              if (files.length === 0) return
              event.preventDefault()
              const node = event.currentTarget
              const start = node.selectionStart == null ? valueRef.current.length : node.selectionStart
              const end = node.selectionEnd == null ? start : node.selectionEnd
              // The sentinel belongs at the ordinal the caret names, and the
              // chip list must be spliced at the same place: chips and
              // characters share one order.
              const slotAt = CORE.imageSlotCount(valueRef.current.slice(0, start))
              const base = `${valueRef.current.slice(0, start)}${valueRef.current.slice(end)}`
              const additions = []
              for (const file of files) {
                const id = nextImageId()
                additions.push({ id, mediaType: file.type, data: '', name: file.name, bytes: file.size })
                const reader = new FileReader()
                reader.onload = () => {
                  if (!life.isAlive()) return
                  const result = String(reader.result || '')
                  const comma = result.indexOf(',')
                  if (comma < 0) return
                  setPastes(list => list.map(image => (image.id === id ? { ...image, data: result.slice(comma + 1) } : image)))
                }
                reader.readAsDataURL(file)
              }
              let nextValue = base
              let cursor = start
              for (let index = 0; index < additions.length; index += 1) {
                const prefix = nextValue.slice(0, cursor)
                const pad = prefix === '' || /\s$/.test(prefix) ? '' : ' '
                nextValue = `${prefix}${pad}${IMAGE_SENTINEL}${nextValue.slice(cursor)}`
                cursor += pad.length + 1
              }
              setLocal(nextValue)
              setPastes(list => list.slice(0, slotAt).concat(additions, list.slice(slotAt)))
              if (typeof node.setSelectionRange === 'function') {
                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => node.setSelectionRange(cursor, cursor))
                else node.setSelectionRange(cursor, cursor)
              }
            },
            onChange: event => {
              const nextValue = event.target.value
              // A selection that covered chips removed them from the text; take
              // the same ordinals out of the chip strip before the write.
              const removed = CORE.imageSlotsRemoved(valueRef.current, nextValue)
              if (removed.length > 0) setPastes(list => list.filter((item, at) => !removed.includes(at)))
              setLocal(nextValue)
              const at = /(?:^|\s)@([^\s@]*)$/.exec(nextValue)
              if (at !== null) {
                const workspace = serviceOf(ctx, 'uiWorkspace')
                const dir = summary && summary.cwd ? summary.cwd : undefined
                setQuery(at[1])
                setOverlay('files')
                if (atDir === null) loadAtEntries(undefined)
                if (workspace && typeof workspace.listDirectory === 'function') {
                  workspace.listDirectory(dir).then(listing => {
                    if (!life.isAlive()) return
                    const entries = Array.isArray(listing)
                      ? listing
                      : listing && Array.isArray(listing.entries) ? listing.entries
                        : listing && Array.isArray(listing.items) ? listing.items
                          : listing && Array.isArray(listing.children) ? listing.children : []
                    setAtEntries(entries.map(entry => String(entry.name || entry.path || '')).filter(Boolean).slice(0, 40))
                  }).catch(error => { if (life.isAlive()) { setAtEntries([]); setAtNote(`dir: ${dir || '(undefined)'} · ${String(error && error.message || error)}`) } })
                }
              } else if (/^\/[a-z]*$/.test(nextValue.trim())) {
                // Typing again makes the highlight the user's own again.
                paletteMoved.current = false
                setQuery(nextValue.trim().slice(1))
                setOverlay('commands')
              } else if (overlay === 'commands') {
                setOverlay(null)
              }
              const node = event.target
              resizeInput(node)
            },
            onKeyDown,
          }),
        ),
      )
    }

    function SessionPicker(props) {
      const {
        t, bar, tabs, panelId, ids, byId, pickQuery, setPickQuery, pickCursor,
        setPickCursor, picking, setPicking, chooseSession, openNewSession, setPastes, setDraft,
        pasteStash, isAlive, draftSessionId, onCancel, forced,
      } = props
      const needle = pickQuery.trim().toLowerCase()
      const rowsOfPicker = (ids || [])
        .map(id => byId[id])
        .filter(Boolean)
        // E6: child-agent sessions are not selectable targets (host rule: a
        // session with origin 'subagent' is hidden from its own lists).
        .filter(row => row.origin !== 'subagent')
        .filter(row => needle === ''
          || String(row.displayTitle || '').toLowerCase().includes(needle)
          || String(row.cwd || '').toLowerCase().includes(needle))
        .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
        .slice(0, 60)
      const groups = []
      const seen = new Map()
      for (const row of rowsOfPicker) {
        const key = row.cwd || ''
        if (!seen.has(key)) { seen.set(key, { key, rows: [] }); groups.push(seen.get(key)) }
        seen.get(key).rows.push(row)
      }
      const flatIndex = new Map(rowsOfPicker.map((row, index) => [row.id, index]))
      const groupNodes = groups.map(group => h('section', { key: group.key || 'none', className: 'dsh-cli-group' }, [
        h('header', { key: 'h', className: 'dsh-cli-group-head' }, [
          h('b', { key: 'n' }, (group.key || '').split('/').filter(Boolean).slice(-1)[0] || t('panel.defaultWorkspace')),
          h('span', { key: 'p', className: 'dsh-cli-group-path', title: group.key }, group.key || '—'),
          h('span', { key: 'c', className: 'dsh-cli-group-count' }, group.rows.length),
          h('button', {
            key: 'add',
            type: 'button',
            className: 'dsh-cli-tab-add',
            title: `${t('panel.new')} · ${group.key || t('panel.defaultWorkspace')}`,
            onClick: () => { openNewSession(group.key || undefined) },
          }, '+'),
        ]),
        ...group.rows.map(row => h('button', {
          key: row.id,
          type: 'button',
          className: `dsh-cli-session${flatIndex.get(row.id) === pickCursor ? ' dsh-cli-session-active' : ''}`,
          'data-origin': row.origin === undefined ? '' : String(row.origin),
          ref: flatIndex.get(row.id) === pickCursor ? revealActiveRow : undefined,
          title: row.displayTitle + '\n' + (row.cwd || '') + '\n' + row.id,
          onClick: () => chooseSession(row.id),
        }, [
          h('span', { key: 't', className: 'dsh-cli-session-title' }, row.displayTitle || row.id),
          h('span', { key: 'a', className: 'dsh-cli-session-age' }, formatAge(row.updatedAt)),
        ])),
      ]))
      return h('div', {
            className: 'dsh-cli-root dsh-cli-picker',
            'data-panel-id': String(panelId),
            onMouseDownCapture: () => activatePanel(panelId),
            onFocusCapture: () => activatePanel(panelId),
            onDragOver: event => { event.preventDefault() },
            onDrop: event => {
              const files = event.dataTransfer && event.dataTransfer.files
              if (!files || files.length === 0) return
              event.preventDefault()
              attachDroppedFiles(Array.from(files), {
                setPastes,
                setDraft,
                pasteStash,
                // The picker has no session of its own yet; the draft still
                // belongs to whichever session the panel is leaving.
                sessionId: draftSessionId === undefined ? null : draftSessionId(),
                isAlive,
              })
            },
          }, [
            h('style', { key: 'css' }, CSS),
            bar,
            tabs,
            h('div', { key: 'pick', className: 'dsh-cli-pick' }, [
              h('div', { key: 'head', className: 'dsh-cli-pick-head' }, [
                h('b', { key: 'b' }, t('panel.pick')),
                h('input', {
                  key: 'q',
                  className: 'dsh-cli-search',
                  value: pickQuery,
                  placeholder: t('panel.filter'),
                  autoFocus: true,
                  onChange: event => { setPickQuery(event.target.value); setPickCursor(0) },
                  onKeyDown: event => {
                    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rowsOfPicker.length > 0) {
                      event.preventDefault()
                      setPickCursor(value => Math.max(0, Math.min(rowsOfPicker.length - 1, value + (event.key === 'ArrowDown' ? 1 : -1))))
                      return
                    }
                    if (event.key === 'Enter' && rowsOfPicker.length > 0) {
                      event.preventDefault()
                      const target = rowsOfPicker[Math.max(0, Math.min(pickCursor, rowsOfPicker.length - 1))]
                      chooseSession(target.id)
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      // `Esc` closes `/resume`; a forced picker (the `+` menu) has
                      // no session to fall back to, so it reports the cancel to
                      // its owner and the owner restores the composer focus.
                      if (picking) setPicking(false)
                      else if (forced === true && typeof onCancel === 'function') {
                        setPickQuery('')
                        onCancel()
                      } else setPickQuery('')
                    }
                  },
                }),
                h('span', { key: 'c' }, `${rowsOfPicker.length} ${t('panel.sessions')} · ${groups.length} ${t('panel.workspaces')}`),
                h('span', { key: 'v', className: 'dsh-cli-pick-version' }, `v${VERSION}`),
              ]),
              rowsOfPicker.length === 0
                ? h('div', { key: 'empty', className: 'dsh-cli-empty' }, [
                  h('div', { key: 'txt' }, `${t('panel.noSessions')} ${t('panel.pickHint')}`),
                  h('button', {
                    key: 'cta',
                    type: 'button',
                    className: 'dsh-cli-cta',
                    onClick: () => { openNewSession() },
                  }, t('panel.new')),
                ])
                : null,
              ...groupNodes,
            ]),
          ])

    }

    /** Commands that mutate a panel; all receive the panel in one explicit api. */
    /** Draft persistence, history recall state, paste chips and the input resize. */
    /** Session catalog + retain/subscribe/release; the panel only reads the result. */
    /** Overlay id + palette/picker cursors; unknown ids close themselves. */
    function useOverlayHost() {
      const [overlay, setOverlay] = React.useState(null)

      const [query, setQuery] = React.useState('')
      const [cursor, setCursor] = React.useState(0)
      const [pickQuery, setPickQuery] = React.useState('')
      const [pickCursor, setPickCursor] = React.useState(0)
      const [picking, setPicking] = React.useState(false)
      const [atEntries, setAtEntries] = React.useState([])
      const [atDir, setAtDir] = React.useState(null)
      const [atNote, setAtNote] = React.useState('')
      const [hostCommands, setHostCommands] = React.useState([])
      // Three independent expansion sets, one per mode. Keys are stable rowIds.
      const emptyExpanded = () => ({ native: new Set(), cards: new Set(), log: new Set() })
      const [expanded, setExpanded] = React.useState(emptyExpanded)
      const [groups, setGroups] = React.useState({})
      const [viewCleared, setViewCleared] = React.useState(false)
      const [vim, setVim] = React.useState(false)
      const [vimNormal, setVimNormal] = React.useState(false)
      const [preview, setPreview] = React.useState(null)
      const [targets, setTargets] = React.useState([])
      const [histScope, setHistScope] = React.useState('anywhere')
      const [remoteHits, setRemoteHits] = React.useState([])
      const [remoteLoading, setRemoteLoading] = React.useState(false)
      const [modelLabel, setModelLabel] = React.useState('')
      const [skills, setSkills] = React.useState([])
      const [models, setModels] = React.useState([])
      const [modelNote, setModelNote] = React.useState('')
      /** Pending reasoning level in the model menu; Enter is the only write. */
      const [effortDraft, setEffortDraft] = React.useState('')
      /** Large-image preview: `{ images, index }` or null. Lives in the layer. */
      const [lightbox, setLightbox] = React.useState(null)
      /** Last permission value written by this panel; the projection wins on read. */
      const [permissionValue, setPermissionValue] = React.useState('')
      React.useEffect(() => {
        if (overlay !== null && !Object.prototype.hasOwnProperty.call(OVERLAY_SPECS, overlay)) setOverlay(null)
      }, [overlay])
      return {
        overlay, setOverlay, query, setQuery, cursor, setCursor, pickQuery,
        setPickQuery, pickCursor, setPickCursor, picking, setPicking, atEntries,
        setAtEntries, atDir, setAtDir, atNote, setAtNote, hostCommands,
        setHostCommands, expanded, setExpanded, groups, setGroups, viewCleared,
        setViewCleared, vim, setVim, vimNormal, setVimNormal, preview, setPreview,
        targets, setTargets, histScope, setHistScope, remoteHits, setRemoteHits, remoteLoading, setRemoteLoading,
        modelLabel, setModelLabel, skills, setSkills, models, setModels,
        modelNote, setModelNote, effortDraft, setEffortDraft,
        lightbox, setLightbox, permissionValue, setPermissionValue,
      }
    }

    function useSessionBinding(sessions, sessionId, options) {
      const { pendingRef, setNotice, onPending, t, onError } = options
      const [listState, setListState] = React.useState(() => (sessions ? sessions.list.getSnapshot() : null))
      React.useEffect(() => {
        if (!sessions) return undefined
        setListState(sessions.list.getSnapshot())
        return sessions.list.subscribe(() => setListState(sessions.list.getSnapshot()))
      }, [sessions])
      const ids = listState ? listState.ids : []
      const byId = listState && listState.byId ? listState.byId : {}
      const [entries, setEntries] = React.useState([])
      const [running, setRunning] = React.useState(false)
      const [pendingItems, setPendingItems] = React.useState(null)
      const [pendingSessionId, setPendingSessionId] = React.useState(null)
      const lastPendingRef = React.useRef('')
      const faceRef = React.useRef(null)
      const readyIdRef = React.useRef(null)

      React.useEffect(() => {
        if (sessionId === null || !sessions) return undefined
        let alive = true
        let unsubscribe = () => {}
        let reference
        setRunning(false)
        setPendingItems(null)
        setPendingSessionId(null)
        lastPendingRef.current = ''
        try {
          reference = sessions.retain(sessionId, { source: 'gateway' })
        } catch (reason) {
          if (typeof onError === 'function') onError()
          setNotice(t('panel.retainFailed', { message: String(reason && reason.message || reason) }))
          return undefined
        }
        reference.ready
          .then(binding => {
            if (!alive) return
            faceRef.current = binding.session
            readyIdRef.current = sessionId
            const queued = pendingRef.current
            if (queued !== null) {
              pendingRef.current = null
              onPending(queued)
            }
            try {
              if (sessionStorage.getItem('dsh-cli.probed') !== '1') {
                sessionStorage.setItem('dsh-cli.probed', '1')
                binding.session.command(`/dsh-cli-probe v${VERSION}`).catch(() => {})
              }
            } catch {
              // Diagnostic only.
            }
            const source = binding.eventSource
            const readPending = snapshot => {
              const raw = snapshot && snapshot.pendingSubmissions
              const isRunning = snapshot && snapshot.running === true
              setRunning(previous => (previous === isRunning ? previous : isRunning))
              // The Host publishes accepted-not-yet-settled echoes as
              // pendingSubmissions; once an item is inserted into the durable
              // inbox projection it leaves that array but is still queued. Read
              // both, preferring the inbox so the dock follows the real queue.
              let inboxItems = []
              try {
                const inbox = projectionOf(binding.session, 'inbox')
                if (inbox && typeof inbox === 'object') {
                  for (const key of ['next-turn', 'next-step']) {
                    if (Array.isArray(inbox[key])) inboxItems = inboxItems.concat(inbox[key])
                  }
                }
              } catch { inboxItems = [] }
              const items = inboxItems.length > 0
                ? inboxItems
                : Array.isArray(raw)
                  ? raw
                  : Number.isFinite(raw) && raw > 0 ? Array.from({ length: Math.floor(raw) }, () => null) : []
              let signature = ''
              try { signature = JSON.stringify(items) } catch { signature = String(items.length) }
              if (signature !== lastPendingRef.current) {
                lastPendingRef.current = signature
                setPendingItems(items)
                setPendingSessionId(sessionId)
              }
            }
            const read = () => {
              const snapshot = source.getSnapshot()
              setEntries(snapshot.entries)
              try { readPending(binding.session.getSnapshot()) } catch { /* opening */ }
            }
            read()
            unsubscribe = source.subscribe(read)
            // BUG4: the session observable notifies on every change; the
            // previous 700ms timer per pane only re-read the same snapshot.
            const pendingOff = typeof binding.session.subscribe === 'function'
              ? binding.session.subscribe(() => {
                try { readPending(binding.session.getSnapshot()) } catch { /* session closing */ }
              })
              : null
            const oldCleanup = unsubscribe
            unsubscribe = () => {
              oldCleanup()
              if (typeof pendingOff === 'function') pendingOff()
            }
          })
          .catch(reason => {
            if (!alive) return
            setNotice(t('panel.openFailed', { message: String(reason && reason.message || reason) }))
          })
        return () => {
          alive = false
          unsubscribe()
          faceRef.current = null
          try {
            reference.release()
          } catch {
            // The generation may already be gone.
          }
        }
      }, [sessionId, sessions])

      return { listState, ids, byId, entries, setEntries, faceRef, readyIdRef, running, pendingItems, pendingSessionId }
    }

    const DRAFT_DEBOUNCE_MS = 300

    /** One-time migration: old draft/queue keys are not compatible with v6.15.0. */
    function migrateStorage() {
      try {
        const current = Number(localStorage.getItem(STORAGE_VERSION_KEY) || 0)
        if (Number.isFinite(current) && current >= STORAGE_VERSION) return
        const doomed = []
        if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
          for (let index = 0; index < localStorage.length; index += 1) {
            const key = localStorage.key(index)
            if (typeof key === 'string' && (key.startsWith('dsh-cli.draft.') || key.startsWith('dsh-cli.queue.'))) doomed.push(key)
          }
        }
        for (const key of doomed) localStorage.removeItem(key)
        DRAFTS.clear()
        localStorage.setItem(STORAGE_VERSION_KEY, String(STORAGE_VERSION))
      } catch {
        // storage is optional; never block the panel
      }
    }

    function clearDraftForSession(sid, submittedText) {
      if (sid === null || sid === undefined) return
      if (typeof submittedText === 'string') LAST_SUBMITTED.set(String(sid), submittedText)
      for (const key of [...DRAFTS.keys()]) {
        if (key.endsWith(`:${sid}`)) DRAFTS.delete(key)
      }
      for (const controller of [...DRAFT_CONTROLLERS]) {
        if (!controller || typeof controller.sessionId !== 'function') continue
        if (controller.sessionId() !== sid) continue
        controller.clearLocal()
      }
      try {
        localStorage.removeItem(`dsh-cli.draft.${sid}`)
        if (typeof localStorage.length === 'number' && typeof localStorage.key === 'function') {
          for (let index = localStorage.length - 1; index >= 0; index -= 1) {
            const key = localStorage.key(index)
            if (typeof key === 'string' && key.startsWith(`dsh-cli.draft.${sid}#`)) localStorage.removeItem(key)
          }
        }
      } catch {
        // storage is optional
      }
    }

    function useDraftAndHistory(api) {
      const {
        sessionId, paneKey, panelIdRef,
        setLocal, setViewCleared, branchEchoRef, setModelLabel,
        setExpanded, setGroups, pendingRef, historyWalk, historyDraft,
        setPreview, setNotice, setFocus, inputRef, draftHydrated, lastDraftSession,
        bindingErrorRef,
      } = api
      const [pastes, setPastes] = React.useState([])
      /** The chip strip as it is right now; persistence reads this ref. */
      const pastesRef = React.useRef(pastes)
      pastesRef.current = pastes
      const restoreSeq = React.useRef(0)
      const pasteStashRef = React.useRef(null)
      if (pasteStashRef.current === null) pasteStashRef.current = createPasteStash()
      const valueRef = React.useRef('')
      const setterRef = React.useRef(null)
      const sessionRef = React.useRef(sessionId)
      const paneKeyRef = React.useRef(paneKey)
      const pendingWrite = React.useRef(null)
      const writtenRef = React.useRef(new Map())
      const scheduleRef = React.useRef(null)
      const flushRef = React.useRef(null)
      sessionRef.current = sessionId
      paneKeyRef.current = paneKey

      const draftKey = (sid, pane) => `dsh-cli.draft.${sid}#${pane}`
      const sessionDraftKey = sid => `dsh-cli.draft.${sid}`
      const writtenKey = (sid, pane) => `${sid}#${pane}`

      const write = pending => {
        if (!pending || !pending.record) return
        const record = pending.record
        if (record.text === '' && record.images.length === 0) return
        const serialized = JSON.stringify(record)
        const key = writtenKey(pending.sessionId, pending.paneKey)
        if (writtenRef.current.get(key) === serialized) return
        writtenRef.current.set(key, serialized)
        try {
          localStorage.setItem(draftKey(pending.sessionId, pending.paneKey), serialized)
          // A session-level copy survives a pane whose key changed on remount.
          localStorage.setItem(sessionDraftKey(pending.sessionId), serialized)
        } catch {
          // storage is optional
        }
      }

      const flush = () => {
        const pending = pendingWrite.current
        if (!pending) return
        pendingWrite.current = null
        if (pending.timer) clearTimeout(pending.timer)
        write(pending)
      }

      const purge = () => {
        const pending = pendingWrite.current
        if (pending && pending.timer) clearTimeout(pending.timer)
        pendingWrite.current = null
        const sid = sessionRef.current
        if (sid === null) return
        const pane = paneKeyRef.current
        DRAFTS.delete(`${panelIdRef.current}:${sid}`)
        writtenRef.current.delete(writtenKey(sid, pane))
        try {
          localStorage.removeItem(draftKey(sid, pane))
          localStorage.removeItem(sessionDraftKey(sid))
        } catch {
          // storage is optional
        }
      }

      const schedule = value => {
        const sid = sessionRef.current
        if (sid === null) return
        if (value === '') { purge(); return }
        const pane = paneKeyRef.current
        const record = draftRecordOf(value, pastesRef.current)
        DRAFTS.set(`${panelIdRef.current}:${sid}`, record)
        const existing = pendingWrite.current
        if (existing && existing.timer) clearTimeout(existing.timer)
        const timer = setTimeout(() => {
          const pending = pendingWrite.current
          if (!pending) return
          pendingWrite.current = null
          write(pending)
        }, DRAFT_DEBOUNCE_MS)
        pendingWrite.current = { sessionId: sid, paneKey: pane, record, timer }
      }
      scheduleRef.current = schedule
      flushRef.current = flush

      const controllerRef = React.useRef(null)
      if (controllerRef.current === null) {
        controllerRef.current = {
          get: () => valueRef.current,
          set: next => {
            const value = typeof next === 'function' ? next(valueRef.current) : String(next ?? '')
            valueRef.current = value
            if (setterRef.current) setterRef.current(value)
            if (stripImageSlots(value) !== LAST_SUBMITTED.get(sessionRef.current)) LAST_SUBMITTED.delete(sessionRef.current)
            if (value === '') purge()
            else scheduleRef.current?.(value)
            return value
          },
          input: value => {
            const next = String(value ?? '')
            valueRef.current = next
            if (stripImageSlots(next) !== LAST_SUBMITTED.get(sessionRef.current)) LAST_SUBMITTED.delete(sessionRef.current)
            if (next === '') purge()
            else scheduleRef.current?.(next)
          },
          /**
           * Adopt a structured history/draft entry: the clean text plus one
           * sentinel per restored attachment, and the chips it belongs to.
           */
          setEntry: entry => {
            const record = entry && typeof entry === 'object' ? entry : parseDraftRecord(entry)
            const images = Array.isArray(record.images) ? record.images : []
            const next = stampImageSlots(String(record.text || ''), images.length)
            valueRef.current = next
            if (setterRef.current) setterRef.current(next)
            LAST_SUBMITTED.delete(sessionRef.current)
            setPastes(images.map(image => pasteOfRecord(image, ++restoreSeq.current)))
            if (next === '') purge()
            else scheduleRef.current?.(next)
            return next
          },
          /** Re-persist after the chip bytes arrive asynchronously. */
          refresh: () => {
            if (valueRef.current === '') return
            scheduleRef.current?.(valueRef.current)
          },
          clear: () => {
            valueRef.current = ''
            if (setterRef.current) setterRef.current('')
            purge()
          },
          /**
           * Replace the visible draft without scheduling a write. Hydration is
           * not an edit: persisting here is exactly how session A's text landed
           * in session B's storage key.
           */
          hydrate: value => {
            const next = typeof value === 'function' ? value(valueRef.current) : String(value ?? '')
            valueRef.current = next
            if (setterRef.current) setterRef.current(next)
            return next
          },
          clearLocal: () => {
            valueRef.current = ''
            if (setterRef.current) setterRef.current('')
            purge()
          },
          sessionId: () => sessionRef.current,
          attach: setter => {
            setterRef.current = setter
            if (typeof setter === 'function') setter(valueRef.current)
            return () => {
              if (setterRef.current === setter) setterRef.current = null
            }
          },
          focus: () => { if (inputRef.current) inputRef.current.focus() },
          flush: () => flushRef.current?.(),
        }
      }

      DRAFT_CONTROLLERS.add(controllerRef.current)
      React.useEffect(() => () => { DRAFT_CONTROLLERS.delete(controllerRef.current) }, [])

      React.useEffect(() => {
        // Persist the previous session/pane before hydrating the next one.
        flushRef.current?.()
        if (sessionId === null) return undefined
        let saved = DRAFTS.get(`${panelIdRef.current}:${sessionId}`)
        if (!saved || typeof saved !== 'object') {
          let raw = ''
          try {
            raw = localStorage.getItem(draftKey(sessionId, paneKey)) || localStorage.getItem(sessionDraftKey(sessionId)) || ''
          } catch { raw = '' }
          // Old builds stored the bare string; `parseDraftRecord` migrates it.
          saved = raw === '' ? { text: '', images: [] } : parseDraftRecord(raw)
        }
        if (saved.text !== '' && LAST_SUBMITTED.get(sessionId) === saved.text) saved = { text: '', images: [] }
        const restored = (Array.isArray(saved.images) ? saved.images : []).map((image, index) => pasteOfRecord(image, index))
        const nextSaved = stampImageSlots(saved.text, restored.length)
        // A different session hydrates strictly from its own draft. Keeping the
        // live value here copied A's unsent text into B and then wrote it back
        // to B's key; `lastDraftSession` existed but was never read.
        if (lastDraftSession.current !== sessionId) {
          controllerRef.current.hydrate(nextSaved)
        } else if (valueRef.current === '' && nextSaved !== '') {
          controllerRef.current.hydrate(nextSaved)
        }
        lastDraftSession.current = sessionId
        draftHydrated.current = true
        setLocal([])
        setPastes(restored)
        setViewCleared(false)
        if (branchEchoRef.current.length > 0) {
          setLocal(branchEchoRef.current)
          branchEchoRef.current = []
        }
        setModelLabel('')
        setExpanded({ native: new Set(), cards: new Set(), log: new Set() })
        setGroups({})
        pendingRef.current = null
        historyWalk.current = -1
        historyDraft.current = ''
        setPreview(null)
        try { setFocus(localStorage.getItem(`dsh-cli.focus.${sessionId}`) === '1') } catch { setFocus(false) }
        // Keep a retain/open failure visible; a normal switch still clears.
        const keepNotice = Boolean(bindingErrorRef && bindingErrorRef.current)
        if (bindingErrorRef) bindingErrorRef.current = false
        if (!keepNotice) setNotice('')
        return () => { flushRef.current?.() }
      }, [sessionId])

      return { draft: controllerRef.current, pastes, setPastes, pasteStash: pasteStashRef.current }
    }

    function usePanelActions(api) {
      const {
        t, ctx, sessions, props, fixedSessionId, faceRef, readyIdRef, pendingRef,
        sessionId, entries, displayRows, allRows, rows, summary, title, skills, panelIdRef,
        PROBLEMS, TABS, VERSION, branchEchoRef, life, queued, pastes, getDraft,
        historyWalk, historyDraft, sentQueued, paletteMoved, historyFor,
        stashFor, pasteStash, query, remoteHits, histScope, targets, tabTitles,
        modelLabel, focus, vim, vimNormal, ids, byId, setLocal, setOverlay, setNotice, setExpanded,
        shellApi, sidebar, cwdNow,
        setViewCleared, setVim, setVimNormal, setSessionId, setTabTitles,
        switchSession, canSwitchSession,
        setPickQuery, setPicking, setCursor, setFocus, setAutoPick, setDraft, clearDraftForSession, setPastes,
        setQueued, nextQueueId, setTargets, setModels, setModelNote, setPreview, setAtEntries,
        setAtDir, setAtNote, setQuery, setGroups, setModelLabel, setModelTitle, setPermissionValue, setRemoteHits,
        setSkills, addTab, dropTab, emitIntent, serviceOf, projectionOf,
        describeModel, editSummaryOf, copyToClipboard, shortNumber, groupRows,
        markdownBlocks, linkify, stripAnsi, ansiSegments, focusRows, relativeAgo,
        formatAge, normalizeMode, nextMode, MODES, KEY_SHEET, COMMAND_SPECS,
        HELP_GROUPS, OVERLAY_SPECS, KEY_SPECS, dispatchOverlayKey, overlayTitleFor,
        overlayBodyFor, formatHelp, committedEffortRef,
      } = api
        /**
         * Write one model + reasoning selection through the Host.
         *
         * The Host's `session/selectModel` takes the effort as an optional
         * field of the same request (`SessionSelectModelRequest extends
         * ModelSelection`); an empty effort means the provider default and is
         * omitted rather than sent as `''`.
         */
        async function chooseModel(entry, effort) {
          const sessionService = serviceOf(ctx, 'remote.session')
          if (!sessionService || sessionId === null) return
          const requested = effort === undefined || effort === null ? '' : String(effort)
          const request = { sessionId, provider: entry.provider, model: entry.model }
          if (requested !== '') request.reasoningEffort = requested
          try {
            const result = await sessionService.selectModel(request)
            if (!life.isAlive()) return
            if (result && result.ok === false) {
              setModelNote(`${result.error.code}: ${result.error.message}`)
              return
            }
            setOverlay(null)
            const selected = result && result.value && result.value.selected ? result.value.selected : null
            const applied = selected && selected.reasoningEffort !== undefined && selected.reasoningEffort !== null
              ? String(selected.reasoningEffort)
              : requested
            if (committedEffortRef && committedEffortRef.current !== undefined) {
              committedEffortRef.current = {
                sessionId,
                provider: entry.provider,
                model: entry.model,
                effort: applied,
                set: true,
              }
            }
            setModelLabel(`${entry.provider} / ${entry.name || entry.model}`)
            setModelTitle(`${entry.name || entry.model || ''}${applied === '' ? '' : ` · ${applied}`}`)
            // The bottom chip already carries the model; a transcript line per
            // switch is permanent noise, so nothing is appended here.
          } catch (error) {
            setModelNote(String(error && error.message || error))
          }
        }

        /**
         * Switch this session's permission preset.
         *
         * The Host exposes the catalog read-only (`permissionPresets.catalog`)
         * but folds the session value from `permission/preset` events, and the
         * `/permission <preset>` command is the documented write path (the
         * native chip submits the same command). Full access is confirmed
         * first, like the native menu.
         */
        async function choosePermission(value) {
          const face = faceRef.current
          if (!face || sessionId === null || typeof face.command !== 'function') {
            setNotice(t('perm.unavailable'))
            return
          }
          if (value === 'danger-full-access' && typeof window !== 'undefined'
            && typeof window.confirm === 'function' && !window.confirm(t('perm.confirmFull'))) return
          try {
            const result = await face.command(`/permission ${value}`)
            if (!life.isAlive()) return
            if (result && result.ok === false) {
              setNotice(`${result.error.code}: ${result.error.message}`)
              return
            }
            if (result && result.value && result.value.matched === false) {
              setNotice(t('perm.unavailable'))
              return
            }
            setPermissionValue(value)
            setNotice(t('perm.switched', { name: permissionLabelOf(t, value) }))
            setOverlay(null)
          } catch (error) {
            setNotice(String(error && error.message || error))
          }
        }

        /** A closed generation reports nothing, so every snapshot read is guarded. */
        function runningNow() {
          try {
            return faceRef.current.getSnapshot().running === true
          } catch {
            return false
          }
        }

        /** Usage totals: the current projection keys first, then the older aliases. */
        function usageNow() {
          for (const key of ['tokenUsage', 'tokenMeter', 'usage']) {
            const value = projectionOf(faceRef.current, key)
            if (value && typeof value === 'object') return value
          }
          return null
        }

        /** Occupancy projection (`contextPressure`; older runtimes exposed `context`). */
        function pressureNow() {
          for (const key of ['contextPressure', 'context']) {
            const value = projectionOf(faceRef.current, key)
            if (value && typeof value === 'object') return value
          }
          return null
        }

        function breakdownNow() {
          const value = projectionOf(faceRef.current, 'contextBreakdown')
          return value && typeof value === 'object' ? value : null
        }

        /** Effort in force: the last used selection, else the pending one. */
        function effortNow() {
          const selection = projectionOf(faceRef.current, 'modelSelection')
          if (!selection || typeof selection !== 'object') return null
          const used = selection.lastUsed && typeof selection.lastUsed === 'object' ? selection.lastUsed : null
          const pending = selection.pending && typeof selection.pending === 'object' ? selection.pending : null
          const value = used || pending
          if (!value) return null
          return {
            provider: String(value.provider || ''),
            model: String(value.model || ''),
            effort: value.reasoningEffort === undefined || value.reasoningEffort === null ? '' : String(value.reasoningEffort),
          }
        }

        /** Highest event seq in the loaded window; the `/branch` boundary. */
        function maxSeqNow() {
          let max = 0
          for (const entry of entries) {
            const seq = entry && entry.type === 'event' && entry.event ? Number(entry.event.seq) : 0
            if (Number.isFinite(seq) && seq > max) max = seq
          }
          return max
        }

        /** Assistant replies as plain text, oldest first (`/copy` reads this). */
        function assistantTexts() {
          return allRows
            .filter(row => row.tone === 'assistant' && typeof row.text === 'string' && row.text.trim() !== '')
            .map(row => row.text.trim())
        }

        /** `/status` sections: one row per fact, `null` marking a host-less value. */
        function statusSections() {
          const face = faceRef.current
          const usage = usageNow()
          const pressure = pressureNow()
          const breakdown = breakdownNow()
          const effort = effortNow()
          const missing = t('status.notExposed')
          const usageRows = []
          if (usage) {
            const pairs = [
              [t('status.input'), usage.uncachedInputTokens],
              [t('status.output'), usage.outputTokens],
              [t('status.cacheRead'), usage.cacheReadTokens],
              [t('status.cacheWrite'), usage.cacheWriteTokens],
              [t('status.total'), usage.totalTokens],
            ]
            for (const [label, value] of pairs) {
              if (value !== undefined && value !== null) usageRows.push([label, shortNumber(value)])
            }
          }
          const windowTokens = pressure && pressure.contextWindow !== undefined ? Number(pressure.contextWindow) : NaN
          const pressureTokens = pressure && pressure.pressureTokens !== undefined
            ? Number(pressure.pressureTokens)
            : pressure && pressure.projectedTokens !== undefined ? Number(pressure.projectedTokens) : NaN
          const percent = Number.isFinite(windowTokens) && windowTokens > 0 && Number.isFinite(pressureTokens)
            ? Math.round((pressureTokens / windowTokens) * 100)
            : null
          let hostVersion = ''
          try {
            const remote = serviceOf(ctx, 'remote')
            const host = remote && remote.$host
            if (host) hostVersion = String(host.version || host.appVersion || host.dshVersion || '')
          } catch {
            hostVersion = ''
          }
          const contextRows = []
          if (usageRows.length > 0) contextRows.push(...usageRows)
          contextRows.push([t('status.window'), Number.isFinite(windowTokens) ? shortNumber(windowTokens) : missing])
          contextRows.push([t('status.pressure'), Number.isFinite(pressureTokens) ? shortNumber(pressureTokens) : missing])
          contextRows.push([t('status.percent'), percent === null ? missing : `${percent}%`])
          contextRows.push([t('status.system'), breakdown ? shortNumber(breakdown.systemTokens) : missing])
          contextRows.push([t('status.tools'), breakdown ? shortNumber(breakdown.toolsTokens) : missing])
          contextRows.push([t('status.messages'), breakdown ? shortNumber(breakdown.messageTokens) : missing])
          return [
            {
              title: t('status.session'),
              rows: [
                [t('status.sessionId'), sessionId === null ? '—' : String(sessionId)],
                [t('status.title'), title || '—'],
                [t('status.cwd'), summary && summary.cwd ? summary.cwd : '—'],
                [t('status.running'), runningNow() ? t('status.runningNow') : t('status.idle')],
                [t('status.events'), String(entries.length)],
              ],
            },
            {
              title: t('status.model'),
              rows: [
                [t('status.modelNow'), describeModel(face)],
                [t('status.effort'), effort && effort.effort !== '' ? effort.effort : missing],
              ],
            },
            { title: t('status.context'), rows: contextRows },
            {
              title: t('status.version'),
              rows: [
                [t('status.pluginVersion'), VERSION],
                [t('status.hostVersion'), hostVersion === '' ? missing : hostVersion],
              ],
            },
            {
              title: t('status.limits'),
              list: [
                t('status.limit.rightPanel'),
                t('status.limit.permission'),
                t('status.limit.rewind'),
              ],
            },
            {
              title: '快捷键注册',
              rows: (() => {
                const nameOf = id => id === HISTORY_SHORTCUT.id
                  ? 'HISTORY_SHORTCUT'
                  : id === MODEL_SHORTCUT.id ? 'MODEL_SHORTCUT' : id
                const rows = SHORTCUT_DIAG.length === 0
                  ? [['状态', '尚未注册']]
                  : SHORTCUT_DIAG.map(item => [nameOf(item.id), item.status === 'ok'
                    ? 'ok'
                    : `${item.status}: ${item.message || '—'}`])
                rows.push(['panelMounted', String(panelMounted)])
                rows.push(['activePanelId', String(activePanelId)])
                rows.push(['PANEL_STACK', PANEL_STACK.length === 0 ? '（空）' : PANEL_STACK.map(id => String(id)).join(' → ')])
                return rows
              })(),
            },
            {
              title: '按键诊断',
              rows: [
                ['window 监听已安装', KEY_DIAG.installed ? 'true' : 'false'],
                ['本面板 id', String(panelIdRef.current)],
                ['是否 sole', panelMounted <= 1 ? 'true' : 'false'],
                ['是否 active', activePanelId === panelIdRef.current ? 'true' : 'false'],
                ['keyup 兜底触发', String(KEYUP_FALLBACK_COUNT)],
              ],
              pre: (() => {
                if (KEY_EVENTS.length === 0) return '（还没有记录。按任意键后再回来。）'
                return KEY_EVENTS.map(event => {
                  let stamp = ''
                  try { stamp = new Date(event.time).toLocaleTimeString('zh-CN', { hour12: false }) } catch { stamp = String(event.time) }
                  const mods = [event.ctrl ? 'Ctrl' : '', event.alt ? 'Alt' : '', event.meta ? 'Meta' : '', event.shift ? 'Shift' : '']
                    .filter(Boolean).join('+')
                  return `${stamp} ${mods ? `${mods}+` : ''}${event.code || event.key} key=${event.key} target=${event.target} active=${event.active} handled=${event.handled ? 'true' : 'false'}${event.panelId ? ` panel=${event.panelId}` : ''}`
                }).join('\n')
              })(),
            },
          ]
        }

        /** Pick one listed session through the one switch path of this panel. */
        function chooseSession(id) {
          if (typeof id !== 'string' || id === '') return
          setPicking(false)
          setPickQuery('')
          switchSession(id)
        }

        async function openNewSession(cwdOverride) {
          const sessionService = serviceOf(ctx, 'remote.session')
          if (!sessionService || typeof sessionService.create !== 'function') {
            setNotice(t('panel.createUnavailable'))
            return
          }
          // A Session needs a Workspace; creating one is the fallback when the
          // profile has none (fresh install) instead of silently doing nothing.
          let workspaceId
          try {
            const workspaces = serviceOf(ctx, 'workspaces')
            const listing = workspaces && workspaces.list ? workspaces.list.getSnapshot() : null
            const ids = listing && Array.isArray(listing.ids) ? listing.ids : []
            const rows = listing && Array.isArray(listing.rows) ? listing.rows
              : listing && listing.byId && typeof listing.byId === 'object' ? Object.values(listing.byId) : []
            const wanted = summary && summary.cwd ? String(summary.cwd) : ''
            const match = wanted === '' ? undefined : rows.find(row => {
              if (!row || typeof row.path !== 'string' || row.path === '') return false
              const root = row.path.replace(/\/+$/, '')
              return wanted === row.path || wanted.startsWith(`${root}/`)
            })
            workspaceId = (match && (match.id || match.workspaceId)) || (ids.length > 0 ? ids[0] : undefined)
            if (workspaceId === undefined && workspaces && typeof workspaces.create === 'function') {
              const host = serviceOf(ctx, 'remote')
              const home = host && host.$host && host.$host.home ? host.$host.home : undefined
              const path = (summary && summary.cwd) || home
              if (path) {
                const created = await workspaces.create({ path })
                if (!life.isAlive()) return
                workspaceId = created && (created.id || created.workspaceId)
              }
            }
          } catch (error) {
            setNotice(String(error && error.message || error))
          }
          const targetCwd = cwdOverride || (summary && summary.cwd)
          const request = cwdOverride !== undefined
            ? { cwd: cwdOverride }
            : workspaceId !== undefined ? { workspaceId } : targetCwd ? { cwd: targetCwd } : {}
          try {
            const result = await sessionService.create(request)
            if (!life.isAlive()) return
            if (result && result.ok === false) {
              setNotice(`${result.error.code}: ${result.error.message}`)
              return
            }
            const created = result && result.value ? result.value.sessionId : ''
            if (!created) {
              setNotice(t('panel.createNoId'))
              return
            }
            setLocal([])
            switchSession(created)
            setPicking(false)
          } catch (error) {
            setNotice(String(error && error.message || error))
          }
        }

        function openRewind() {
          const list = []
          for (const entry of entries) {
            if (!entry || entry.type !== 'event') continue
            const event = entry.event
            if (!event || event.type !== 'user/message') continue
            const data = event.data || {}
            const blocks = Array.isArray(data.content) ? data.content : null
            const raw = blocks !== null
              ? blocks.map(block => (block && typeof block.text === 'string' ? block.text : '')).join(' ')
              : asText(data.content ?? data.message ?? data)
            const source = String(data.source ?? data.origin ?? data.kind ?? '')
            if (/inject|system|goal|cron|reminder|schedule|team|subagent|continuation/i.test(source)) continue
            const text = stripSystemReminders(String(raw))
              .replace(/\s+/g, ' ')
              .trim()
            if (text === '' || text.startsWith('[SCHEDULE REMINDER BATCH]') || text.includes('This is a scheduled message from the user')) continue
            list.push({ seq: event.seq, text: text.slice(0, 90) })
          }
          setTargets(list.slice(-30).reverse())
          setOverlay('rewind')
        }

        async function rewindTo(atSeq) {
          setOverlay(null)
          if (!canSwitchSession()) { setNotice(t('cmd.fixedViewNoSwitch')); return }
          try {
            const created = await sessions.fork({ sessionId, atSeq })
            if (!life.isAlive()) return
            const childId = typeof created === 'string'
              ? created
              : created && (created.sessionId || created.id || (created.session && created.session.sessionId))
            if (typeof childId !== 'string' || childId === '') {
              setNotice(t('rewind.failed'))
              return
            }
            setLocal([])
            addTab(childId)
            switchSession(childId)
            setNotice(`${t('rewind.done', { seq: atSeq })} (${String(childId).slice(-8)})`)
          } catch (reason) {
            setNotice(String(reason && reason.message || reason))
          }
        }


        function handleDroppedFiles(files) {
          attachDroppedFiles(files, {
            setPastes,
            setDraft,
            pasteStash,
            sessionId,
            isAlive: () => life.isAlive(),
          })
        }

        const flushGuard = React.useRef(false)

        async function sendQueuedItem(itemId) {
          const face = faceRef.current
          const item = queued.find(entry => entry.id === itemId)
          if (!face || !item) return
          if (sentQueued.current.has(item.id)) return
          sentQueued.current.add(item.id)
          const parts = []
          if (String(item.text || '').trim() !== '') parts.push({ type: 'text', text: item.text })
          for (const image of item.images || []) {
            if (image && image.unsaved !== true) parts.push(CORE.imagePartOf(image))
          }
          const remove = () => setQueued(list => list.filter(entry => entry.id !== item.id))
          const restore = () => setQueued(list => [item, ...list.filter(entry => entry.id !== item.id)])
          const failure = result => result && result.error
            ? `${result.error.code}: ${result.error.message}`
            : t('input.sendFailed')
          let running = false
          try { running = face.getSnapshot().running === true } catch { running = false }
          if (!running) {
            try {
              const result = await face.prompt(parts, 'queue')
              if (!life.isAlive()) return
              if (result && result.ok === false) {
                sentQueued.current.delete(item.id)
                setNotice(failure(result))
                return
              }
              remove()
              setNotice(t('input.sentNow'))
            } catch (error) {
              sentQueued.current.delete(item.id)
              setNotice(String(error && error.message || error))
            }
            return
          }
          let steered
          try {
            steered = await face.prompt(parts, 'steer')
          } catch (error) {
            steered = null
          }
          if (steered && steered.ok !== false) {
            if (!life.isAlive()) return
            remove()
            setNotice(t('input.steered'))
            return
          }
          let canceled = false
          try {
            const result = await face.cancel()
            canceled = !result || result.ok !== false
          } catch {
            canceled = false
          }
          try {
            const result = await face.prompt(parts, 'queue')
            if (!life.isAlive()) return
            if (result && result.ok === false) {
              sentQueued.current.delete(item.id)
              restore()
              setNotice(failure(result))
              return
            }
            remove()
            setNotice(canceled ? t('input.steerFallback') : t('input.sentNow'))
          } catch (error) {
            sentQueued.current.delete(item.id)
            restore()
            setNotice(String(error && error.message || error))
          }
        }

        async function sendQueuedNow() {
          if (queued.length === 0) return
          await sendQueuedItem(queued[0].id)
        }

        function deleteQueued(itemId) {
          setQueued(list => list.filter(item => item.id !== itemId))
        }

        async function flushQueued() {
          const face = faceRef.current
          if (!face || readyIdRef.current !== sessionId || flushGuard.current) return
          const items = queued.slice()
          if (items.length === 0) return
          const text = items.map(item => String(item.text || '')).filter(value => value.trim() !== '').join('\n\n').trim()
          const images = items.flatMap(item => item.images || []).filter(image => image && image.unsaved !== true)
          if (text === '' && images.length === 0) return
          flushGuard.current = true
          const parts = []
          if (text !== '') parts.push({ type: 'text', text })
          for (const image of images) parts.push(CORE.imagePartOf(image))
          try {
            const result = await face.prompt(parts, 'queue')
            if (!life.isAlive()) return
            if (result && result.ok === false) {
              setNotice(`${result.error.code}: ${result.error.message}`)
              return
            }
            const sent = new Set(items.map(item => item.id))
            setQueued(list => list.filter(item => !sent.has(item.id)))
            setNotice(t('input.mergedSent', { count: items.length }))
          } catch (error) {
            setNotice(String(error && error.message || error))
          } finally {
            flushGuard.current = false
          }
        }

        async function submit(override) {
          const rawDraft = typeof override === 'string' ? override : getDraft()
          const slots = CORE.imageSlotCount(rawDraft)
          const text = CORE.stripImageSlots(rawDraft).trim()
          const activePastes = pastes.slice(0, slots).filter(image => image && image.unsaved !== true)
          if (text === '' && activePastes.length === 0) return
          // A `!command` line is a local shell command, not a prompt: no
          // history entry, no model request, and the input is cleared here.
          // It is checked before the session-ready guard so a bang never joins
          // the pending-prompt queue, and before the history write so
          // `dsh-cli.history.*` never sees it. `!!x` is not a bang.
          const bang = CORE.parseBang(text)
          if (bang !== null && shellApi) {
            setViewCleared(false)
            setNotice('')
            clearDraftForSession(sessionId, text)
            setPastes([])
            await shellApi.run(bang.cmd)
            return
          }
          const face = faceRef.current
          if (!face || readyIdRef.current !== sessionId) {
            // Queue it: the session may still be opening right after a switch.
            pendingRef.current = text
            setNotice(t('panel.queued'))
            return
          }
          setViewCleared(false)
          setNotice('')
          const mine = historyFor(sessionId)
          // History keeps the human text and the attachment records; the
          // bytes ride along only while they are small (see the storage rule).
          mine.push({ text, images: CORE.imageRecordsForStorage(pastes.slice(0, slots)), at: Date.now() })
          if (mine.length > 200) mine.shift()
          // One filter guards the durable list: host notices can never enter it.
          try { writePromptHistory(localStorage, sessionId, mine) } catch { /* optional */ }

          const pasteById = new Map(pasteStash.entries().map(([id, text]) => [String(id), text]))
          const missing = [...referencedPasteIds(text)].filter(id => !pasteById.has(String(id)))
          if (missing.length > 0) {
            setDraft(rawDraft)
            setNotice(t('panel.pasteLost'))
            return
          }
          clearDraftForSession(sessionId, text)
          const expandedText = text.replace(/\[pasted #([^\s+\]]+) \+\d+ lines?\]/g, (match, id) => pasteById.get(String(id)) || match)
          const [head, ...tail] = expandedText.replace(/\[img#[^\]]+\]/g, ' ').trim().split(/\s+/)
          const rest = tail.join(' ').trim()

          const command = head.startsWith('/')
            ? COMMAND_SPECS.find(item => `/${item.name}` === head)
            : undefined
          if (command !== undefined) {
            await command.run(cmdCtx, { text, rest, expandedText })
            return
          }

          try {
            if (text.startsWith('/')) {
              const result = await face.command(text)
              if (!life.isAlive()) return
              if (result && result.ok === false) {
                // P0: a refused command keeps the line in the composer.
                setDraft(rawDraft)
                setNotice(`${result.error.code}: ${result.error.message}`)
              } else if (result && result.value && result.value.matched === false) {
                setNotice(t('cmd.unknown', { name: text.split(/\s+/)[0] }))
              }
            } else {
              // Declared before the queue branch: React may evaluate a state
              // updater eagerly, and a temporal-dead-zone read of cleanText threw
              // away the whole send whenever a turn was running.
              // The user's line breaks are the message: `submitText` keeps
              // `\n` and never folds a newline into a space.
              const cleanText = CORE.submitText(expandedText)
              let running = false
              try { running = face.getSnapshot().running === true } catch { running = false }
              if (running) {
                setQueued(list => list.concat({
                  id: nextQueueId(),
                  // Text and attachments are stored side by side; no `[image]`
                  // placeholder string can be mistaken for a human line.
                  text: cleanText,
                  images: activePastes.slice(),
                  at: Date.now(),
                }))
                setPastes([])
                setNotice(t('input.queued'))
                return
              }
              const parts = []
              if (cleanText !== '') parts.push({ type: 'text', text: cleanText })
              for (const image of activePastes) parts.push(CORE.imagePartOf(image))
              const result = await face.prompt(parts, 'queue')
              if (!life.isAlive()) return
              if (result && result.ok === false) {
                // P0: a rejected send must not eat the draft (text + chips).
                setDraft(rawDraft)
                setPastes(activePastes)
                setNotice(`${result.error.code}: ${result.error.message}`)
                return
              }
              setPastes([])
            }
          } catch (reason) {
            // P0: a thrown send restores the draft too.
            setDraft(rawDraft)
            setNotice(String(reason && reason.message || reason))
          }
        }

        function loadAtEntries(requested) {
          const workspace = serviceOf(ctx, 'uiWorkspace')
          if (!workspace || typeof workspace.listDirectory !== 'function') return
          const host = serviceOf(ctx, 'remote')
          const home = host && host.$host && host.$host.home ? host.$host.home : undefined
          const dir = requested || (summary && summary.cwd) || home
          setAtDir(dir)
          setAtNote(`dir: ${dir || '(undefined)'}`)
          workspace.listDirectory(dir).then(listing => {
            if (!life.isAlive()) return
            const entries = Array.isArray(listing)
              ? listing
              : listing && Array.isArray(listing.entries) ? listing.entries
                : listing && Array.isArray(listing.items) ? listing.items : []
            setAtEntries(entries.map(entry => String(entry.name || entry.path || '')).filter(Boolean).slice(0, 60))
          }).catch(error => { if (life.isAlive()) { setAtEntries([]); setAtNote(`dir: ${dir || '(undefined)'} · ${String(error && error.message || error)}`) } })
        }

        function todosNow() {
          for (let index = entries.length - 1; index >= 0; index -= 1) {
            const entry = entries[index]
            if (!entry || entry.type !== 'event' || !entry.event || entry.event.type !== 'todo/write') continue
            const data = entry.event.data || {}
            const list = data.todos || data.items || data.list
            if (Array.isArray(list)) return list.slice(0, 30)
          }
          return []
        }

        function historyMatches() {
          const needle = query.trim().toLowerCase()
          // Stored entries are `{text, images}`; transcript rows are text only.
          const source = historyFor(sessionId).slice().reverse()
            .map(entry => normalizePromptEntry(entry))
            .filter(entry => entry !== null)
            .concat(rows.filter(row => row.tone === 'user' && row.authored !== false)
              .map(row => ({ text: row.text.replace(/^❯ /, ''), images: [] }))
              .reverse())
          const seen = new Set()
          const out = []
          for (const candidate of source) {
            const text = String(candidate && candidate.text || '').trim()
            if (text === '' || seen.has(text)) continue
            if (needle !== '' && !text.toLowerCase().includes(needle)) continue
            seen.add(text)
            const images = Array.isArray(candidate.images) ? candidate.images : []
            out.push({ text, images, at: Number.isFinite(candidate.at) && candidate.at > 0 ? candidate.at : null })
            if (out.length >= 10) break
          }
          return out
        }

        /**
         * The ONE derivation behind the history overlay: scope filter, keyword
         * filter, dedupe across hosts and this session, and the unified list the
         * title, the cursor bounds, the rendered rows and Enter all read.
         * @returns `{ local, scoped, rows }` — `rows` is the flat, deduped,
         *          newest-first list the overlay renders (`unified` is kept as
         *          the same array for older callers).
         */
        function historyEntries() {
          const needle = query.trim().toLowerCase()
          const matches = historyMatches()
          /** P0: child-agent sessions are not user history. */
          const sessionOrigin = (() => {
            try {
              const store = serviceOf(ctx, 'sessions')
              const snapshot = store && store.list && typeof store.list.getSnapshot === 'function'
                ? store.list.getSnapshot() : null
              const byId = snapshot && snapshot.byId ? snapshot.byId : null
              return id => (byId && byId[id] && byId[id].origin) || ''
            } catch { return () => '' }
          })()
          const projectCwd = summary && summary.cwd ? String(summary.cwd).replace(/\/+$/, '') : ''
          // The Host indexes sessions by directory name, which decodes separators
          // lossily, so compare a collapsed form as well as the raw path.
          const canonical = value => String(value || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
          const candidates = []
          for (const hit of remoteHits) {
            if (!hit || typeof hit !== 'object') continue
            if (sessionOrigin(hit.sessionId) === 'subagent') continue
            const text = String(hit.text || '')
            if (needle !== '' && !text.toLowerCase().includes(needle)) continue
            if (histScope === 'session' && String(hit.sessionId) !== String(sessionId)) continue
            if (histScope === 'project') {
              const hitCwd = String(hit.cwd || '').replace(/\/+$/, '')
              if (projectCwd === '' || hitCwd === '') continue
              const samePath = hitCwd === projectCwd
                || hitCwd.startsWith(`${projectCwd}/`)
                || projectCwd.startsWith(`${hitCwd}/`)
              if (!samePath && (canonical(hitCwd) === '' || canonical(hitCwd) !== canonical(projectCwd))) continue
            }
            candidates.push(hit)
          }
          // One row per session: an injected newest hit is skipped, not turned
          // into "this session has nothing". Only an all-injection group goes.
          const scoped = CORE.userSearchHits(candidates)
          const seen = new Set()
          for (const hit of candidates) {
            if (!CORE.isUserAuthored(hit)) continue
            const key = String(hit.text || '').trim().toLowerCase()
            if (key !== '') seen.add(key)
          }
          const local = matches.filter(entry => !seen.has(String(entry.text || '').trim().toLowerCase()))
          const timeOfLocal = (text, storedAt) => {
            if (Number.isFinite(storedAt) && storedAt > 0) return storedAt
            const row = rows.find(item => item.tone === 'user' && item.text === `❯ ${text}`)
            return row && typeof row.at === 'number' ? row.at : null
          }
          // One flat list: merge both sources, order newest first, drop bare
          // slash commands and collapse duplicate texts onto their newest row.
          const merged = scoped.map(hit => ({
            kind: 'remote',
            text: hit.text,
            images: [],
            imageCount: Number.isFinite(hit.imageCount) ? hit.imageCount : 0,
            sessionId: hit.sessionId,
            at: hit.at,
          })).concat(local.map(entry => ({
            kind: 'local',
            text: entry.text,
            images: entry.images,
            imageCount: entry.images.length,
            at: timeOfLocal(entry.text, entry.at),
          })))
          const ordered = merged
            .map((row, index) => ({ row, index }))
            .sort((left, right) => {
              const aOk = Number.isFinite(left.row.at) && left.row.at > 0
              const bOk = Number.isFinite(right.row.at) && right.row.at > 0
              if (!aOk && !bOk) return left.index - right.index
              if (!aOk) return 1
              if (!bOk) return -1
              return right.row.at - left.row.at || left.index - right.index
            })
            .map(item => item.row)
          const rowsOut = []
          const seenText = new Set()
          for (const row of ordered) {
            const flat = historyOneLine(row.text)
            if (flat === '' || /^\/\S*$/.test(flat)) continue
            const key = flat.toLowerCase()
            if (seenText.has(key)) continue
            seenText.add(key)
            rowsOut.push(row)
          }
          return { local, scoped, rows: rowsOut, unified: rowsOut }
        }


      // The command context is built here, from the same values the panel uses.
      const cmdCtx = {
        t, ctx, sessions, props, fixedSessionId, face: faceRef.current,
        faceRef, sessionId, entries, displayRows, title, summary, skills,
        PROBLEMS, TABS, VERSION, branchEchoRef,
        addTab, openNewSession, openRewind, rewindTo, switchSession, canSwitchSession,
        setOverlay, setLocal, setNotice, setExpanded, setViewCleared,
        setVim, setVimNormal, setSessionId, setTabTitles, setPickQuery,
        setPicking, setCursor, setFocus, setAutoPick, focus: api.focus, vim: api.vim,
        usageNow, pressureNow, breakdownNow, effortNow, maxSeqNow,
        assistantTexts, todosNow, statusSections,
        projectionOf, serviceOf, editSummaryOf, copyToClipboard, shortNumber,
        submit, commands: COMMAND_SPECS, helpGroups: HELP_GROUPS,
        modelCursor: () => api.modelCursor(),
        isAlive: () => life.isAlive(),
        shell: shellApi,
        sidebar,
        cwdNow,
      }
      return {
        chooseModel, choosePermission, runningNow, usageNow, pressureNow, breakdownNow, effortNow,
        maxSeqNow, assistantTexts, statusSections, chooseSession, openNewSession,
        openRewind, rewindTo, handleDroppedFiles, sendQueuedNow, sendQueuedItem, deleteQueued, flushQueued, submit,
        loadAtEntries, todosNow, historyEntries, cmdCtx,
      }
    }

    /**
     * Native mode renders the host Conversation by default. `?cliEmbed=0`
     * (or `localStorage['dsh-cli.embed'] = '0'`) keeps the 1.0.20 renderer so a
     * host-side regression can be isolated without reverting the release.
     */
    const EMBED_DEFAULT = true

    function embedRequested() {
      try {
        if (typeof location !== 'undefined' && location.search) {
          const value = new URLSearchParams(location.search).get('cliEmbed')
          if (value === '0' || value === 'off') return false
          if (value === '1' || value === 'on') return true
        }
      } catch { /* no location */ }
      try {
        const stored = localStorage.getItem('dsh-cli.embed')
        if (stored === '0' || stored === 'off') return false
        if (stored === '1' || stored === 'on') return true
      } catch { /* storage is optional */ }
      return EMBED_DEFAULT
    }

    /** Probe (1.0.48): where the CLI lives. 'panel' is the shipped shape; the
     *  opt-in 'conversation' mounts it in the host's `main.conversation` seat so
     *  no main panel is selected and the host rightbar can open without the CLI
     *  being unmounted. Read once per client load. */
    function homeRequested() {
      // The hash survives the host's token consumption (which clears the
      // whole query); it is the reliable URL channel for this switch.
      try {
        const hash = typeof location !== 'undefined' ? String(location.hash || '') : ''
        const hit = /(?:^|[#&?])cliHome=(conversation|panel)/.exec(hash)
        if (hit !== null) return hit[1]
      } catch { /* no location */ }
      try {
        if (typeof location !== 'undefined' && location.search) {
          const value = new URLSearchParams(location.search).get('cliHome')
          if (value === 'conversation' || value === 'panel') return value
        }
      } catch { /* no location */ }
      try {
        const stored = localStorage.getItem('dsh-cli.home')
        if (stored === 'conversation' || stored === 'panel') return stored
      } catch { /* storage is optional */ }
      // L9d: the conversation seat is the default in a real browser. Node and
      // the render harness have no `location`; there the panel shape is the
      // mount the tests exercise, so they keep the old default.
      // The panel shape is the default again: the conversation seat takes over
      // the main.conversation slot for EVERY session, which hid the native
      // conversation. It stays available as an explicit opt-in (hash / query /
      // localStorage / `/home conversation`).
      return 'panel'
    }

    const HOME = homeRequested()
    // A panel that unmounts through an abnormal path can leave the body class
    // behind; sweep it whenever no CLI root exists instead of hiding the host
    // composer forever. The CSS rule above is already guarded, this only keeps
    // the DOM clean for the next mount.
    try {
      if (typeof setInterval === 'function' && typeof document !== 'undefined') {
        const sweep = setInterval(() => {
          try {
            if (document.body.classList.contains('dsh-cli-hide-composer') && document.querySelectorAll('.dsh-cli-root').length === 0) {
              document.body.classList.remove('dsh-cli-hide-composer')
              console.warn('[dsh-cli-panel] stale composer-hide class cleared')
            }
          } catch { /* page going away */ }
        }, 5000)
        if (sweep && typeof sweep.unref === 'function') sweep.unref()
      }
    } catch { /* no timers */ }
    /** Runtime home (the fallback can flip it without a reload). */
    let HOME_RUNTIME = HOME

    function createPanel(ctx, t) {
      const sessions = serviceOf(ctx, 'sessions')
      // One reference registry per panel factory: the pane owns the lifetime.
      const embedRegistry = createEmbedReferenceRegistry(id => (sessions ? sessions.retain(id, { source: 'cliEmbed' }) : null))

      function CliPanel(props) {
        const life = useAlive()
        const markdownCacheRef = React.useRef(null)
        if (markdownCacheRef.current === null) markdownCacheRef.current = createMarkdownCache()
        const fixedSessionId = props && props.fixedSessionId !== undefined ? props.fixedSessionId : null
        const overlayHost = useOverlayHost()
        const {
          overlay, setOverlay, query, setQuery, cursor, setCursor, pickQuery,
          setPickQuery, pickCursor, setPickCursor, picking, setPicking, atEntries,
          setAtEntries, atDir, setAtDir, atNote, setAtNote, hostCommands,
          setHostCommands, expanded, setExpanded, groups, setGroups, viewCleared,
          setViewCleared, vim, setVim, vimNormal, setVimNormal, preview, setPreview,
          targets, setTargets, histScope, setHistScope, remoteHits, setRemoteHits, remoteLoading, setRemoteLoading,
          modelLabel, setModelLabel, skills, setSkills, models, setModels,
          modelNote, setModelNote, effortDraft, setEffortDraft,
          lightbox, setLightbox, permissionValue, setPermissionValue,
        } = overlayHost
        const settings = useSettings()
        const [settingsOpen, setSettingsOpen] = React.useState(false)
        React.useEffect(() => {
          // S2: only the focused pane answers the command; the gear button is
          // already pressed inside its own pane (root mousedown activates it).
          const listener = () => {
            const focused = String(activePanelId) === String(panelIdRef.current)
            if (focused || document.querySelectorAll('.dsh-cli-pane').length <= 1) setSettingsOpen(true)
          }
          SETTINGS_UI.listeners.add(listener)
          return () => { SETTINGS_UI.listeners.delete(listener) }
        }, [])
        // Read the catalog from the service directly instead of relying on the
        // slot's standard props: the panel must survive a runtime that does not
        // hand `useSessions` to a root panel.
        const [sessionIdState, setSessionId] = React.useState(null)
        const [autoPick, setAutoPick] = React.useState(() => props.forcePicker !== true)
        /** `/resume` opens the session list in place without dropping this pane's session. */
        const forcedPicker = props.forcePicker === true
        const sessionId = fixedSessionId !== null && !forcedPicker ? fixedSessionId : sessionIdState
        const [notice, setNotice] = React.useState('')
        const [queued, setQueued] = React.useState([])
        const queuedRef = React.useRef([])
        const queueSessionRef = React.useRef(null)
        const queueSeqRef = React.useRef(0)
        const writeQueue = items => {
          const sid = queueSessionRef.current
          if (sid === null) return
          const key = `dsh-cli.queue.${sid}`
          try {
            if (items.length === 0) { localStorage.removeItem(key); return }
            localStorage.setItem(key, JSON.stringify(items.map(item => ({
              text: String(item.text || ''),
              // Attachments travel with the queued text. An image whose bytes
              // could not be kept is marked `unsaved`, never written as a
              // `[image]` placeholder string.
              images: CORE.imageRecordsForStorage(item.images || []),
              at: Number.isFinite(item.at) ? item.at : Date.now(),
            }))))
          } catch {
            // storage is optional
          }
        }
        const nextQueueId = () => `q-${Date.now().toString(36)}-${(queueSeqRef.current++).toString(36)}`
        const updateQueued = next => {
          const sid = queueSessionRef.current
          if (sid === null || sid !== sessionId) return
          const items = typeof next === 'function' ? next(queuedRef.current) : next
          queuedRef.current = items
          setQueued(items)
          writeQueue(items)
        }
        const draftHydrated = React.useRef(false)
        const lastDraftSession = React.useRef(null)
        const rowsRef = React.useRef([])
        const paneKey = typeof props.paneKey === 'string' && props.paneKey !== '' ? props.paneKey : 'main'
        const cwdRef = React.useRef(null)
        React.useEffect(() => {
          if (typeof fetch !== 'function') return undefined
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          const signal = controller ? controller.signal : undefined
          fetch('/api/dsh-cli/commands', signal ? { signal } : undefined)
            .then(response => response.json())
            .then(payload => {
              if (!life.isAlive()) return
              const names = []
              for (const attempt of (payload && payload.attempts) || []) {
                for (const name of attempt.names || []) {
                  const clean = String(name || '')
                  if (clean === '' || names.includes(clean)) continue
                  if (COMMAND_SPECS.some(command => command.name === clean)) continue
                  names.push(clean)
                }
              }
              setHostCommands(names)
            })
            .catch(() => {})
          return () => { if (controller) controller.abort() }
        }, [])

        const panelIdRef = React.useRef(null)
        if (panelIdRef.current === null) panelIdRef.current = ++PANEL_SEQ
        // Mounting is activity: a panel opened from the sidebar owns page-level
        // keys even before the user clicks its body.
        React.useEffect(() => {
          const id = panelIdRef.current
          activatePanel(id)
          return () => deactivatePanel(id)
        }, [])
        React.useEffect(() => {
          const id = panelIdRef.current
          // Each panel owns its sink; the module only keeps the id -> sink route.
          PANEL_SINKS.set(id, {
            preview: payload => { if (life.isAlive()) { setPreview(payload); setOverlay('preview') } },
            local: payload => { if (life.isAlive()) setLocal(previous => previous.concat(payload)) },
            notice: key => { if (life.isAlive()) setNotice(t(key)) },
            isAlive: () => life.isAlive(),
            track: controller => life.track(controller),
          })
          return () => {
            PANEL_SINKS.delete(id)
            PANEL_CTX.delete(id)
            deactivatePanel(id)
          }
        }, [setNotice, life])
        React.useEffect(() => {
          if (sessionId === null) return
          let saved = []
          try { saved = readPromptHistory(localStorage, sessionId) } catch { saved = [] }
          const restore = historyFor(sessionId)
          restore.length = 0
          restore.push(...saved)
        }, [sessionId])
        const commandsListRef = React.useRef(null)
        /** The open dialog itself: it is the scrollport for PageUp/PageDown. */
        const overlayRef = React.useRef(null)
        const historyWalk = React.useRef(-1)
        const historyDraft = React.useRef('')
        const pinned = React.useRef(true)
        /** `/branch` echo must survive the session-switch reset of `local`. */
        const branchEchoRef = React.useRef([])
        /** Queue entries already handed to the model, so `turn/end` retires only those. */
        const sentQueued = React.useRef(new Set())
        /** The term the overlay is actually showing: a late reply for another term is dropped. */
        const histSearchTerm = React.useRef('')
        /** Set once the user moves the `/` palette highlight, so Enter cannot execute by accident. */
        const paletteMoved = React.useRef(false)
        const [local, setLocal] = React.useState([])

        // -------------------------------------------------- local shell (`!`)
        // The Host owns execution (`/api/dsh-cli/shell*`); this panel owns one
        // EventSource per command, one `local` row that the stream appends to,
        // and the id a Ctrl+C / Esc / unmount has to kill. Nothing here ever
        // reaches the model: a bang submit never calls `face.prompt`.
        const shellRef = React.useRef(null)
        if (shellRef.current === null) shellRef.current = { enabled: null, active: null, seq: 0 }
        const shellApiRef = React.useRef(null)
        const SHELL_KEEP = 400 * 1024
        /** Replace one shell row's payload in place; streaming chunks land here. */
        function updateShellRow(key, mutate) {
          if (!life.isAlive()) return
          setLocal(previous => previous.map(item => {
            if (!item || item.tone !== 'shell' || item.rowId !== key) return item
            return { ...item, shell: mutate(item.shell) }
          }))
        }
        /** The Host is the only authority: read the switch back every time. */
        async function shellStatus() {
          try {
            const response = await fetch('/api/dsh-cli/shell/state', { headers: { accept: 'application/json' } })
            if (!response || !response.ok) throw new Error(`HTTP ${response ? response.status : '?'}`)
            const payload = await response.json()
            const enabled = Boolean(payload && payload.ok !== false && payload.enabled === true)
            shellRef.current.enabled = enabled
            return { enabled }
          } catch (error) {
            shellRef.current.enabled = false
            return { enabled: false, message: String(error && error.message || error) }
          }
        }
        async function shellEnable(on) {
          try {
            const response = await fetch('/api/dsh-cli/shell/enable', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ on: on === true }),
            })
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload || payload.ok === false) {
              return { enabled: shellRef.current.enabled === true, message: String(payload && payload.error || `HTTP ${response.status}`) }
            }
            const enabled = payload.enabled === true
            shellRef.current.enabled = enabled
            return { enabled }
          } catch (error) {
            return { enabled: false, message: String(error && error.message || error) }
          }
        }
        /** Ctrl+C / Esc: stop the command, not the turn. */
        function killShell() {
          const active = shellRef.current.active
          if (active === null || active === undefined) return false
          shellRef.current.active = null
          active.done = true
          try { active.source.close() } catch { /* already closed */ }
          try {
            fetch('/api/dsh-cli/shell/kill', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: active.id }),
            }).catch(() => {})
          } catch { /* the fetch itself threw */ }
          updateShellRow(active.key, entry => ({
            ...entry,
            status: 'killed',
            interrupted: true,
            ms: Math.max(0, Date.now() - Number(entry.startedAt || Date.now())),
          }))
          return true
        }
        /** Unmount / pane close: never leave an orphan process behind. */
        function disposeShell() {
          const active = shellRef.current.active
          if (active === null || active === undefined) return
          shellRef.current.active = null
          active.done = true
          try { active.source.close() } catch { /* already closed */ }
          try {
            fetch('/api/dsh-cli/shell/kill', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: active.id }),
              keepalive: true,
            }).catch(() => {})
          } catch { /* the fetch itself threw */ }
        }
        /**
         * Run one `!command`.
         *
         * 1. read `/state`; disabled means a hint line, never an execution;
         * 2. POST the command with the pane's cwd (null lets the Host pick);
         * 3. attach the SSE stream and append every chunk to the same row;
         * 4. the row's footer becomes the exit line, the error, or `已中断`.
         */
        async function runBang(text) {
          const cmd = String(text === undefined || text === null ? '' : text)
          if (cmd === '') return
          const state = await shellStatus()
          if (!life.isAlive()) return
          if (!state.enabled) {
            setLocal(previous => previous.concat({ tone: 'dim', text: t('shell.disabled') }))
            return
          }
          shellRef.current.seq += 1
          const key = `shell:${Date.now().toString(36)}:${shellRef.current.seq}`
          setLocal(previous => previous.concat({
            tone: 'shell',
            rowId: key,
            shell: { cmd, stdout: '', stderr: '', status: 'running', truncated: false, startedAt: Date.now() },
          }))
          let id = ''
          try {
            const response = await fetch('/api/dsh-cli/shell', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ cmd, cwd: cwdRef.current || null }),
            })
            const payload = await response.json().catch(() => null)
            if (!life.isAlive()) return
            if (!response.ok || !payload || payload.ok === false) {
              const raw = String(payload && payload.error || `HTTP ${response.status}`)
              updateShellRow(key, entry => ({
                ...entry,
                status: 'error',
                message: raw === 'shell-disabled' ? t('shell.disabled') : raw,
                ms: Math.max(0, Date.now() - Number(entry.startedAt || Date.now())),
              }))
              return
            }
            id = payload.id === undefined || payload.id === null ? '' : String(payload.id)
            if (id === '') {
              updateShellRow(key, entry => ({ ...entry, status: 'error', message: t('shell.failed') }))
              return
            }
          } catch (error) {
            if (!life.isAlive()) return
            updateShellRow(key, entry => ({ ...entry, status: 'error', message: String(error && error.message || error) }))
            return
          }
          if (typeof EventSource !== 'function') {
            updateShellRow(key, entry => ({ ...entry, status: 'error', message: t('shell.streamLost') }))
            return
          }
          let source
          try {
            source = new EventSource(`/api/dsh-cli/shell/stream?id=${encodeURIComponent(id)}`)
          } catch (error) {
            updateShellRow(key, entry => ({ ...entry, status: 'error', message: String(error && error.message || error) }))
            return
          }
          const active = { id, key, source, done: false }
          shellRef.current.active = active
          const finish = outcome => {
            if (active.done) return
            active.done = true
            try { source.close() } catch { /* already closed */ }
            if (shellRef.current.active === active) shellRef.current.active = null
            updateShellRow(key, entry => ({ ...entry, ...outcome }))
          }
          const append = (stream, chunk) => {
            if (active.done || chunk === '') return
            updateShellRow(key, entry => {
              const name = stream === 'stderr' ? 'stderr' : 'stdout'
              const next = `${String(entry[name] || '')}${chunk}`
              return { ...entry, [name]: next.length > SHELL_KEEP ? next.slice(next.length - SHELL_KEEP) : next }
            })
          }
          source.addEventListener('chunk', event => {
            if (!life.isAlive() || active.done) return
            let data = null
            try { data = JSON.parse(event.data) } catch { return }
            if (!data || typeof data !== 'object') return
            append(data.stream === 'stderr' ? 'stderr' : 'stdout', String(data.text === undefined ? '' : data.text))
          })
          source.addEventListener('exit', event => {
            let data = {}
            try { data = JSON.parse(event.data) || {} } catch { data = {} }
            finish({
              status: 'done',
              code: Number.isFinite(Number(data.code)) ? Number(data.code) : 0,
              signal: data.signal === undefined ? null : data.signal,
              ms: Number.isFinite(Number(data.ms)) ? Math.max(0, Math.round(Number(data.ms))) : 0,
              truncated: data.truncated === true,
              message: '',
            })
          })
          source.addEventListener('error', event => {
            // A named `error` event carries a payload; a transport failure does
            // not. The first one is the Host's message, the second a dead pipe.
            if (event && typeof event.data === 'string' && event.data !== '') {
              let data = {}
              try { data = JSON.parse(event.data) || {} } catch { data = {} }
              finish({ status: 'failed', message: String(data.message || t('shell.failed')) })
              return
            }
            if (source.readyState === 2) finish({ status: 'failed', message: t('shell.streamLost') })
          })
        }
        const shellApi = {
          status: shellStatus,
          enable: shellEnable,
          run: runBang,
          kill: killShell,
          dispose: disposeShell,
          running: () => shellRef.current.active !== null,
        }
        shellApiRef.current = shellApi
        React.useEffect(() => () => {
          if (shellApiRef.current !== null) shellApiRef.current.dispose()
        }, [])

        const [tabTitles, setTabTitles] = React.useState({})
        /** `Ctrl+S` inside the history overlay cycles these three scopes. */
        /** `/focus` hides tools and thinking, remembered per session. */
        const [focus, setFocus] = React.useState(false)
        // The table is the single source for the palette, /help and dispatch;
        // `hint` is the only rendered value, resolved through the host locale.
        const COMMANDS = COMMAND_SPECS.map(command => ({ ...command, hint: t(command.hintKey) }))
        React.useEffect(() => {
          if (overlay !== 'commands' || skills.length > 0) return undefined
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          fetch('/api/dsh-cli/catalog', controller ? { signal: controller.signal } : undefined)
            .then(response => (response.ok ? response.json() : null))
            .then(payload => {
              if (!life.isAlive() || !payload || !Array.isArray(payload.skills)) return
              setSkills(payload.skills.slice(0, 60))
            })
            .catch(() => {})
          return () => { if (controller) controller.abort() }
        }, [overlay, skills.length])

        /**
         * The one session-switch path. A pane owns its layout (`onSwitch`), a
         * picker owns the list (`onPick`), and a root panel owns its own state;
         * only the in-column view cannot switch and says so.
         */
        function switchSession(id) {
          if (typeof id !== 'string' || id === '') return false
          if (typeof props.onPick === 'function') { props.onPick(id); return true }
          if (typeof props.onSwitch === 'function') { props.onSwitch(id); return true }
          if (fixedSessionId !== null) { setNotice(t('cmd.fixedViewNoSwitch')); return false }
          setAutoPick(true)
          setSessionId(id)
          return true
        }
        function canSwitchSession() {
          return fixedSessionId === null
            || typeof props.onPick === 'function'
            || typeof props.onSwitch === 'function'
        }

        const submitRef = React.useRef(null)
        const pendingRef = React.useRef(null)
        /** A retain/open failure must survive the session-switch notice reset. */
        const bindingErrorRef = React.useRef(false)
        const binding = useSessionBinding(sessions, sessionId, {
          pendingRef,
          setNotice,
          t,
          onError: () => { bindingErrorRef.current = true },
          onPending: text => { const run = submitRef.current; if (run) run(text) },
        })
        const { listState, ids, byId, entries, setEntries, faceRef, readyIdRef, running, pendingItems, pendingSessionId } = binding
        /** Index of the model in force, used as the menu's initial selected row. */
        const modelCursor = () => {
          if (models.length === 0) return 0
          const now = describeModel(faceRef.current)
          const at = models.findIndex(entry => now === `${entry.provider} / ${entry.name}` || now === `${entry.provider} / ${entry.model}`)
          return at < 0 ? 0 : at
        }
        /** Open the large preview for one message's image list. */
        const openImage = React.useCallback((images, index) => {
          if (!Array.isArray(images) || images.length === 0) return
          setOverlay(null)
          setLightbox({
            images,
            index: Math.max(0, Math.min(Number(index) || 0, images.length - 1)),
          })
        }, [setOverlay, setLightbox])
        const closeImage = React.useCallback(() => setLightbox(null), [setLightbox])
        const stepImage = React.useCallback(delta => {
          setLightbox(current => {
            if (current === null || !Array.isArray(current.images) || current.images.length === 0) return current
            const count = current.images.length
            return { images: current.images, index: ((current.index + delta) % count + count) % count }
          })
        }, [setLightbox])

        /** Normalize the Host's provider-authored reasoning metadata for a row. */
        function reasoningOf(model) {
          const reasoning = model && model.reasoning
          const efforts = reasoning && Array.isArray(reasoning.efforts)
            ? reasoning.efforts.map(item => ({ id: String(item.id), name: String(item.name || item.id) }))
            : []
          const raw = reasoning && reasoning.defaultEffort
          return {
            efforts,
            defaultEffort: raw === undefined || raw === null ? '' : String(raw),
          }
        }

        React.useEffect(() => {
          if (overlay !== 'model' || models.length > 0) return
          const sessionService = serviceOf(ctx, 'remote.session')
          if (!sessionService || typeof sessionService.modelCatalog !== 'function') {
            setModelNote(t('panel.modelCatalogUnavailable'))
            return
          }
          sessionService.modelCatalog().then(result => {
            if (!life.isAlive()) return
            if (!result.ok) {
              setModelNote(`${result.error.code}: ${result.error.message}`)
              return
            }
            const flat = []
            for (const group of result.value.groups || []) {
              // The catalogue's own display name, not the provider id: the
              // menu header must read `Magpie` / `DeepSeek Account`. The id is
              // kept as the grouping key and the fallback title.
              const providerName = String(group.name || group.id || '')
              for (const model of group.models || []) {
                const reasoning = reasoningOf(model)
                flat.push({
                  provider: group.id,
                  providerName,
                  model: model.id,
                  name: model.name || model.id,
                  efforts: reasoning.efforts,
                  defaultEffort: reasoning.defaultEffort,
                })
              }
            }
            setModels(flat)
            const now = describeModel(faceRef.current)
            const at = flat.findIndex(entry => now === `${entry.provider} / ${entry.name}` || now === `${entry.provider} / ${entry.model}`)
            if (at >= 0) setCursor(at)
          }).catch(error => { if (life.isAlive()) setModelNote(String(error && error.message || error)) })
        }, [overlay, models.length])

        const [modeState, setModeState] = React.useState(() => modeForSession(sessionId))
        const mode = props.mode === undefined ? normalizeMode(modeState, DEFAULT_MODE) : normalizeMode(props.mode, modeState)
        const setMode = next => {
          const value = normalizeMode(next, DEFAULT_MODE)
          setModeState(value)
          saveModeForSession(sessionId, value)
        }
        React.useEffect(() => {
          if (sessionId === null) { setModeState(DEFAULT_MODE); return undefined }
          const modes = loadModes()
          if (modes[sessionId] !== undefined) {
            // A session record wins; the old global key is retired.
            try { localStorage.removeItem(LEGACY_MODE_KEY) } catch { /* optional */ }
            setModeState(modes[sessionId])
            return undefined
          }
          const legacy = consumeLegacyMode()
          if (legacy !== null) {
            setModeState(legacy)
            saveModeForSession(sessionId, legacy)
          } else {
            setModeState(DEFAULT_MODE)
          }
          return undefined
        }, [sessionId])
        React.useEffect(() => {
          const listener = () => {
            if (sessionId === null) return
            const next = loadModes()[sessionId]
            if (next !== undefined) setModeState(next)
          }
          MODE_LISTENERS.add(listener)
          return () => { MODE_LISTENERS.delete(listener) }
        }, [sessionId])
        /** A switch made from the composer must reach the pane owner too. */
        // M4: the conversation.view entry has no host embed kit, so its native
        // mode would be the fallback renderNative (not acceptable). The marker
        // is explicit (topEntry) and only active in a real browser: the render
        // harness has no `location` and mounts this same component to test the
        // renderers, where all three modes must stay available.
        const topEntryMode = props.topEntry === true && typeof location !== 'undefined'
        const nativeAvailable = topEntryMode !== true
        const allowedModes = nativeAvailable ? MODE_ORDER : MODE_ORDER.filter(id => id !== 'native')
        const selectMode = next => {
          let value = normalizeMode(next, DEFAULT_MODE)
          if (!nativeAvailable && value === 'native') value = 'cards'
          setMode(value)
          if (typeof props.onModeSelect === 'function') props.onModeSelect(value)
        }
        const nextAllowedMode = () => {
          const at = allowedModes.indexOf(normalizeMode(mode, DEFAULT_MODE))
          return allowedModes[(at + 1) % allowedModes.length]
        }
        React.useEffect(() => {
          if (nativeAvailable) return
          if (sessionId === null || sessionId === undefined) return
          if (props.mode !== undefined) return
          if (normalizeMode(modeState, DEFAULT_MODE) !== 'native') return
          setModeState('cards')
          saveModeForSession(sessionId, 'cards')
        }, [nativeAvailable, sessionId])
        // Native mode's host Conversation. The reference is retained by this
        // pane (see useEmbedReference); a missing kit, a throw, a host variant
        // change or an explicit switch falls back to renderNative below.
        const embedKit = readEmbedKit()
        const embedReference = useEmbedReference(embedRegistry, sessionId)
        const [embedBroken, setEmbedBroken] = React.useState('')
        React.useEffect(() => { setEmbedBroken('') }, [sessionId])
        const embedReason = embedBroken !== ''
          ? embedBroken
          : embedRequested() ? embedFallbackReason(embedKit, sessionId, embedReference) : 'switch-off'
        const embedActive = embedReason === ''
        const modeRef = React.useRef({ mode, selectMode, nextMode: nextAllowedMode })
        modeRef.current = { mode, selectMode, nextMode: nextAllowedMode }

        // A shorter filtered command list must never leave the cursor pointing
        // past the end (which looked like "nothing is selected").
        React.useEffect(() => {
          if (overlay === 'commands') setCursor(0)
        }, [overlay, query])
        // A filtered list must also start at its own top, not keep the scroll
        // offset of the unfiltered one.
        React.useEffect(() => {
          if (overlay !== 'commands') return
          const list = commandsListRef.current
          if (list) list.scrollTop = 0
        }, [overlay, query])

        const intent = useIntent()

        React.useEffect(() => {
          panelMounted += 1
          return () => { panelMounted -= 1 }
        }, [])

        /**
         * Hand a changed-file card to the host's own right sidebar.
         *
         * The host paints rightbar content only while no main panel owns focus,
         * and a plugin cannot clear focus directly. Opening the pane's Session
         * in the host main view is the public path that yields
         * `activePanelId === null`; it also unmounts this panel, so the notice
         * is deferred to the next mount. Addresses must be session-scoped and
         * relative to the Session cwd: the absolute scope has no tab type that
         * claims it (`sidebarRight: no registered tab type claims ...`).
         */
        const openCardInRightbar = path => {
          try {
            const raw = String(path === undefined || path === null ? '' : path).trim()
            if (raw === '') return
            const cwd = String(summary && summary.cwd ? summary.cwd : (CURRENT.cwd || '')).replace(/\/+$/, '')
            const home = globalThis.process && globalThis.process.env ? globalThis.process.env.HOME : undefined
            let clean = raw
            if (clean.startsWith('~/') && home) clean = home + clean.slice(1)
            // Any real path is openable: a path outside the cwd keeps its
            // absolute spelling inside the session scope (see the builder).
            const address = CORE.rightbarAddress(sessionId, cwd, clean)
            if (address === null) {
              setNotice(t('preview.outsideCwd', { name: String(clean).split('/').pop() }))
              return
            }
            const uiWorkspace = serviceOf(ctx, 'uiWorkspace')
            const layout = serviceOf(ctx, 'layout')
            const right = serviceOf(ctx, 'sidebarRight')
            if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function'
              || !layout || typeof layout.openRightbar !== 'function'
              || !right || typeof right.openResourceIn !== 'function') {
              setNotice(t('preview.rightbarUnavailable'))
              return
            }
            // home=conversation: no main panel owns the focus, so the rightbar
            // paints without the handover round-trip (the CLI is not unmounted).
            if (HOME_RUNTIME === 'conversation') {
              try {
                layout.openRightbar(true, false)
                right.openResourceIn(sessionId, address)
                setTimeout(() => {
                  try {
                    layout.openRightbar(true, false)
                    right.openResourceIn(sessionId, address)
                  } catch { /* best effort */ }
                }, 400)
              } catch (error) {
                setNotice(t('preview.rightbarUnavailable'))
              }
              return
            }
            RIGHTBAR_NOTICE.pending = { path: clean, sessionId }
            // The Session must be the host main view's Session before the
            // rightbar has a surface to paint, and the column must be open
            // before the resource can land in a visible tab. `openSession`
            // re-renders the shell, so the rightbar calls are retried after it
            // settles: doing them in the same tick let the shell's navigation
            // reset the column back to collapsed (measured rightbar width 0).
            const reveal = () => {
              try {
                const layoutNow = serviceOf(ctx, 'layout')
                const rightNow = serviceOf(ctx, 'sidebarRight')
                if (layoutNow && typeof layoutNow.openRightbar === 'function') layoutNow.openRightbar(true, false)
                if (rightNow && typeof rightNow.openResourceIn === 'function') rightNow.openResourceIn(sessionId, address)
              } catch { /* best effort: the host may have disposed the services */ }
            }
            uiWorkspace.openSession(sessionId)
            scheduleRightbarReveal(reveal)
          } catch (error) {
            setNotice(t('preview.rightbarUnavailable'))
          }
        }

        React.useEffect(() => {
          // Deferred one beat: the shell may briefly remount this panel while
          // it switches the main view, and an early consume would eat the
          // notice before a visible panel ever paints it.
          const timer = setTimeout(() => {
            const pending = RIGHTBAR_NOTICE.pending
            if (pending === null) return
            RIGHTBAR_NOTICE.pending = null
            const name = String(pending.path || '').split('/').pop()
            setNotice(t('preview.rightbarNotice', { name }))
          }, 700)
          return () => clearTimeout(timer)
        }, [])

        React.useEffect(() => {
          if (intent.kind === null) return
          const focusedNode = typeof document !== 'undefined' ? document.activeElement : null
          const focusedRoot = focusedNode && focusedNode.closest ? focusedNode.closest('.dsh-cli-root[data-panel-id]') : null
          const focusedIsMine = Boolean(focusedRoot && focusedRoot.getAttribute('data-panel-id') === String(panelIdRef.current))
          if (typeof intent.panel === 'number' && intent.panel !== panelIdRef.current && !focusedIsMine) return
          if (intent.kind === 'history') {
            setQuery('')
            setCursor(0)
            setOverlay('history')
            // The window may hold only the newest turns; page back so the search
            // actually covers the conversation instead of two entries.
            const face = faceRef.current
            if (face && typeof face.loadOlder === 'function') {
              for (let page = 0; page < 6; page += 1) {
                face.loadOlder().catch(() => {})
              }
            }
          } else if (intent.kind === 'model') {
            setCursor(modelCursor())
            setOverlay('model')
          } else if (intent.kind === 'mode') {
            modeRef.current.selectMode(modeRef.current.nextMode())
          }
          INTENT.kind = null
        }, [intent.seq])

        const lastEscapeRef = React.useRef(0)
        const flowRef = React.useRef(null)
        // --------------------------------------------------------- scroll memory
        // A view switch unmounts this whole panel, so the scroll position is
        // stored per (session × pane) and restored after the first layout.
        const scrollStoreKey = sessionId === null ? null : `dsh-cli.scroll.${sessionId}#${paneKey}`
        const scrollKeyRef = React.useRef(scrollStoreKey)
        scrollKeyRef.current = scrollStoreKey
        const scrollEpochRef = React.useRef({ key: null, saved: null, pending: false })
        // True while a mount/session restore owns the position; the per-commit
        // follow stays out of the way until it finishes.
        const restoringRef = React.useRef(false)
        const lastScrollRef = React.useRef(null)
        const scrollFlushTimer = React.useRef(0)

        /** Saved position for one (session × pane); null on the first visit. */
        function readSavedScroll(key) {
          if (key === null) return null
          try {
            const value = JSON.parse(localStorage.getItem(key) || 'null')
            if (!value || typeof value !== 'object') return null
            return value
          } catch {
            return null
          }
        }

        /** Capture the live metrics; cheap, also called from the restore loop. */
        function captureScroll(node) {
          const key = scrollKeyRef.current
          if (key === null || !node) return null
          const snapshot = CORE.scrollSnapshot(node.scrollTop, node.scrollHeight, node.clientHeight)
          lastScrollRef.current = { key, snapshot }
          return snapshot
        }

        /**
         * Flush the last captured position under the key it was captured for.
         * `at` is the last-use stamp the store pruner keeps: without one the
         * oldest surviving key was a guess.
         */
        function flushScroll() {
          const last = lastScrollRef.current
          if (last === null) return
          try { localStorage.setItem(last.key, JSON.stringify({ ...last.snapshot, at: Date.now() })) } catch { /* optional */ }
        }

        /**
         * Keep the store bounded and orphan-free at start-up. Keys only ever
         * grew: one per (session × pane) that was ever viewed, kept after the
         * session itself was gone, until the 5 MB quota started rejecting every
         * draft write.
         */
        React.useEffect(() => {
          if (sessionId === null || !Array.isArray(ids) || ids.length === 0) return
          try {
            if (typeof localStorage.length !== 'number' || typeof localStorage.key !== 'function') return
            const entries = []
            for (let index = 0; index < localStorage.length; index += 1) {
              const key = localStorage.key(index)
              if (typeof key !== 'string' || !key.startsWith('dsh-cli.scroll.')) continue
              let at = 0
              try {
                const parsed = JSON.parse(localStorage.getItem(key) || 'null')
                if (parsed && Number.isFinite(parsed.at)) at = Number(parsed.at)
              } catch {
                // A corrupt entry is still an entry: age 0 makes it the first to go.
              }
              entries.push({ key, at })
            }
            if (entries.length === 0) return
            const kept = pruneScrollStore(entries, { keep: 50, now: Date.now(), live: ids })
            const keep = new Set(kept.map(entry => entry.key))
            for (const entry of entries) {
              if (!keep.has(entry.key)) localStorage.removeItem(entry.key)
            }
          } catch {
            // storage is optional
          }
        }, [sessionId, Array.isArray(ids) ? ids.join('\u0000') : ''])

        function scheduleScrollFlush() {
          if (scrollFlushTimer.current) return
          scrollFlushTimer.current = setTimeout(() => {
            scrollFlushTimer.current = 0
            flushScroll()
          }, 250)
        }

        const previousScrollKeyRef = React.useRef(scrollStoreKey)

        React.useEffect(() => {
          const previous = previousScrollKeyRef.current
          previousScrollKeyRef.current = scrollStoreKey
          if (previous !== scrollStoreKey) flushScroll()
          const saved = readSavedScroll(scrollStoreKey)
          scrollEpochRef.current = { key: scrollStoreKey, saved, pending: scrollStoreKey !== null }
          restoringRef.current = scrollStoreKey !== null
          // A saved middle position must keep the "new rows" effect from
          // yanking the panel to the bottom while the restore is pending.
          pinned.current = saved === null || saved.pinned === true
        }, [scrollStoreKey])

        // One native listener owns persistence: the memoized Transcript only
        // flips `pinned`, and a remount never gets to run that handler again.
        //
        // It rebinds by node identity on every commit. Opening and closing
        // `/resume` unmounts `.dsh-cli-flow` and mounts a fresh node; the old
        // effect was keyed on the storage key only, so the listener stayed on
        // the detached node and the position was never captured again.
        const scrollBinderRef = React.useRef(null)
        if (scrollBinderRef.current === null) {
          scrollBinderRef.current = createNodeBinder(node => {
            if (typeof node.addEventListener !== 'function') return null
            const onScroll = () => {
              const snapshot = captureScroll(node)
              if (snapshot === null) return
              // Only a real scroll by the reader decides the follow. A write
              // the panel made (restore, follow, to-bottom) must not flip it.
              if (SCROLL_WRITER.programmatic === 0) pinned.current = snapshot.pinned
              scheduleScrollFlush()
            }
            node.addEventListener('scroll', onScroll, { passive: true })
            return () => node.removeEventListener('scroll', onScroll)
          })
        }
        React.useEffect(() => {
          // No deps: after every commit, but a no-op unless the node changed.
          scrollBinderRef.current.sync(flowRef.current)
        })
        React.useEffect(() => () => {
          scrollBinderRef.current.detach()
          if (scrollFlushTimer.current) {
            clearTimeout(scrollFlushTimer.current)
            scrollFlushTimer.current = 0
          }
          flushScroll()
        }, [])

        const inputRef = React.useRef(null)
        const historyRef = React.useRef(null)
        const historySelectedRef = React.useRef('')
        const lastHistoryLengthRef = React.useRef(0)

        // No "current session" is readable from a root panel, so open the most
        // recently updated Session and let the picker change it.
        const openedOnce = React.useRef(false)
        React.useEffect(() => {
          if (fixedSessionId !== null) return
          if (picking) return
          if (!autoPick || openedOnce.current) return
          if (sessionId !== null) return
          openedOnce.current = true
          // A panel window is a conversation of its own, not a lens on whatever the
          // conversation column happens to show: reopen the last tab, else create one.
          const lastTab = TABS.list[TABS.list.length - 1]
          if (lastTab !== undefined) {
            setSessionId(lastTab)
            return
          }
          openNewSession()
        }, [ids, byId, sessionId, autoPick, fixedSessionId, picking])

        React.useEffect(() => { setPicking(false) }, [sessionId])

        const [tabVersion, setTabVersion] = React.useState(0)
        React.useEffect(() => {
          const listener = () => setTabVersion(v => v + 1)
          TABS.listeners.add(listener)
          return () => { TABS.listeners.delete(listener) }
        }, [])

        React.useEffect(() => {
          if (notice === '') return undefined
          const timer = setTimeout(() => setNotice(''), 4000)
          return () => clearTimeout(timer)
        }, [notice])

        React.useEffect(() => {
          CURRENT.sessionId = sessionId
          // The optional sidebar list highlights the Session a CLI panel shows.
          publishViewer(sessionId)
          return () => { if (VIEWER.sessionId === sessionId) publishViewer(null) }
        }, [sessionId])
        React.useEffect(() => {
          if (typeof sessionId === 'string' && sessionId !== '' && typeof props.onSession === 'function') props.onSession(sessionId)
        }, [sessionId])
        const keyCtxRef = React.useRef(null)
        // The single window listener: every window-level binding comes from KEY_SPECS.
        React.useEffect(() => {
          if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
          const onKey = event => {
            const keyContext = keyCtxRef.current
            const handled = keyContext ? dispatchKeys(KEY_SPECS, keyContext, event, 'window') : false
            const diag = event && event.__dshCliKeyDiag
            if (diag) {
              if (handled) diag.handled = true
              diag.panelId = String(panelIdRef.current)
            }
          }
          const onKeyUp = event => {
            const combo = fallbackShortcutOf(event)
            if (combo === '') return
            const seen = LAST_KEYDOWN.get(combo)
            // A normal keydown (handled locally or by the host shortcut layer)
            // must never be re-fired from keyup.
            if (seen !== undefined && Date.now() - seen < 600) return
            const keyContext = keyCtxRef.current
            if (!keyContext) return
            const input = keyContext.inputRef && keyContext.inputRef.current
            const surface = input && (event.target === input
              || (typeof document !== 'undefined' && document.activeElement === input)) ? 'textarea' : 'window'
            const handled = dispatchKeys(KEY_SPECS, keyContext, event, surface)
            if (handled) {
              KEYUP_FALLBACK_COUNT += 1
              event.preventDefault()
            }
          }
          window.addEventListener('keydown', onKey, true)
          window.addEventListener('keyup', onKeyUp, true)
          return () => {
            window.removeEventListener('keydown', onKey, true)
            window.removeEventListener('keyup', onKeyUp, true)
          }
        }, [])

        React.useEffect(() => {
          const term = query.trim()
          // Bind every reply to the term in the box right now: the 180 ms debounce
          // is much shorter than one Host scan, so an empty-query answer can land
          // after the user already typed a keyword.
          histSearchTerm.current = term
          if (overlay !== 'history') {
            setRemoteHits([])
            setRemoteLoading(false)
            return undefined
          }
          // Keep the previous hits visible until this query's response lands;
          // replacing them with [] first caused the "local list flash" on open.
          setRemoteLoading(true)
          let alive = true
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          const timer = setTimeout(() => {
            const request = controller === null ? undefined : { signal: controller.signal }
            fetch(`/api/dsh-cli/search?q=${encodeURIComponent(term)}`, request)
              .then(response => response.json())
              .then(payload => {
                if (!alive || histSearchTerm.current !== term) return
                setRemoteHits(payload && Array.isArray(payload.hits) ? payload.hits : [])
                setRemoteLoading(false)
              })
              .catch(() => { if (alive && histSearchTerm.current === term) setRemoteLoading(false) })
          }, 180)
          return () => { alive = false; clearTimeout(timer); if (controller !== null) controller.abort() }
        }, [overlay, query])

        const { draft, pastes, setPastes, pasteStash } = useDraftAndHistory({
          sessionId, paneKey, panelIdRef,
          setLocal, setViewCleared, branchEchoRef, setModelLabel,
          setExpanded, setGroups, pendingRef, historyWalk, historyDraft,
          setPreview, setNotice, setFocus, inputRef, draftHydrated, lastDraftSession,
          bindingErrorRef,
        })

        React.useEffect(() => { if (sessionId !== null) addTab(sessionId) }, [sessionId])
        React.useEffect(() => { if (sessionId !== null) activatePanel(panelIdRef.current) }, [sessionId])
        React.useEffect(() => {
          PANE_OF_PANEL.set(panelIdRef.current, props.paneKey || 'main')
          return () => { PANE_OF_PANEL.delete(panelIdRef.current) }
        }, [props.paneKey])

        // Queue is local: submissions while the turn runs never touch the Host
        // until the turn ends, when all remaining entries are merged into one
        // prompt. The dock only uses the Host inbox as a separate hint.
        React.useEffect(() => {
          queueSessionRef.current = sessionId
          if (sessionId === null) {
            queuedRef.current = []
            setQueued([])
            return
          }
          let saved = []
          try {
            const raw = JSON.parse(localStorage.getItem(`dsh-cli.queue.${sessionId}`) || '[]')
            if (Array.isArray(raw)) {
              saved = raw.filter(item => item && typeof item.text === 'string').slice(-20).map(item => ({
                id: typeof item.id === 'string' && item.id !== '' ? item.id : nextQueueId(),
                text: String(item.text || ''),
                at: Number.isFinite(item.at) ? item.at : Date.now(),
                images: (Array.isArray(item.images) ? item.images : [])
                  .map((image, index) => pasteOfRecord(image, index))
                  .filter(image => image.unsaved !== true),
              }))
            }
          } catch { saved = [] }
          queuedRef.current = saved
          setQueued(saved)
        }, [sessionId])

        const rows = React.useMemo(() => (viewCleared ? [] : buildRows(entries, 600, t)), [entries, viewCleared, t])

        // Follow the bottom while pinned, on every commit and on any resize of
        // the content node. A pending mount/session restore owns the position,
        // so the follow skips while it runs.
        usePinnedFollow(flowRef, pinned, restoringRef)

        React.useEffect(() => {
          if (inputRef.current) inputRef.current.focus()
        }, [sessionId])

        const summary = sessionId !== null && byId ? byId[sessionId] : undefined
        const summaryCwd = summary && summary.cwd ? summary.cwd : null
        React.useEffect(() => {
          CURRENT.cwd = summaryCwd
          cwdRef.current = summaryCwd
          PANEL_CTX.set(panelIdRef.current, { session: () => sessionId, cwd: () => cwdRef.current })
        }, [sessionId, summaryCwd])
        const title = summary ? summary.displayTitle : ''

        const localRows = React.useMemo(() => local.map((row, index) => (
          row.rowId === undefined ? { ...row, rowId: `local:${index}` } : row
        )), [local])
        const allRows = React.useMemo(() => (localRows.length === 0 ? rows : rows.concat(localRows)), [rows, localRows])
        // Focus view hides tools and thinking, but never hides a command's own output.
        const displayRows = React.useMemo(() => (focus ? focusRows(rows).concat(local) : allRows), [focus, rows, local, allRows])
        const [renderLimit, setRenderLimit] = React.useState(80)
        React.useEffect(() => { setRenderLimit(80) }, [sessionId])
        React.useEffect(() => {
          if (renderLimit >= displayRows.length) return undefined
          let cancelled = false
          let timer = 0
          const step = () => {
            if (cancelled) return
            setRenderLimit(previous => Math.min(displayRows.length, previous + 120))
          }
          if (typeof requestIdleCallback === 'function') timer = requestIdleCallback(step, { timeout: 120 })
          else timer = setTimeout(step, 16)
          return () => {
            cancelled = true
            if (typeof cancelIdleCallback === 'function' && typeof requestIdleCallback === 'function') cancelIdleCallback(timer)
            else clearTimeout(timer)
          }
        }, [renderLimit, displayRows.length])
        const renderRows = displayRows.length > renderLimit ? displayRows.slice(displayRows.length - renderLimit) : displayRows
        // Each mode gets its own row model; the shared cells in `displayRows`
        // stay free of glyphs, prefixes and fold copy. `rowId` is assigned once
        // over the whole list, so a 80 -> 200 paint batch never renumbers it.
        const nativeRows = React.useMemo(() => buildNativeRows(renderRows, t), [renderRows, t])
        const cardGroups = React.useMemo(() => buildCardRows(renderRows, t), [renderRows, t])
        const logRows = React.useMemo(() => buildLogRows(renderRows, t), [renderRows, t])
        const lastRow = renderRows.length > 0 ? renderRows[renderRows.length - 1] : null
        const rowSignal = `${renderRows.length}:${lastRow && typeof lastRow.text === 'string' ? lastRow.text.length : 0}`
        const scrollBottom = useScrollToBottom(flowRef, rowSignal, pinned)
        // A restore owns the position, so the layout follow above stays out of
        // the way until it finishes. A batch that prepends rows therefore used
        // to paint once with the previous scrollTop: the passive restore could
        // land one frame late, showing the top of the transcript for a frame
        // (measured 2 of 5 mounts of a 318-row session). While a restore is
        // pending and its target is the bottom, re-glue in the layout phase so
        // the first painted frame is already the newest content. A saved middle
        // is left to the restore loop, and a reader who scrolled away is never
        // pulled back.
        const savedForRestore = React.useMemo(() => readSavedScroll(scrollStoreKey), [scrollStoreKey])
        const paintSafe = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect
        paintSafe(() => {
          if (scrollStoreKey === null) return
          const epoch = scrollEpochRef.current
          if (epoch.key !== scrollStoreKey || !epoch.pending) return
          if (savedForRestore !== null && savedForRestore.pinned !== true) return
          if (pinned.current !== true) return
          const node = flowRef.current
          if (!node) return
          const client = node.clientHeight
          if (client <= 0) return
          const max = Math.max(0, node.scrollHeight - client)
          if (max <= 0) return
          if (Math.abs(node.scrollTop - max) > 1) writeScrollTop(node, max)
        }, [scrollStoreKey, renderRows.length, savedForRestore])
        // The view path is a fresh mount every switch. Restore once the host
        // has measured its height and the transcript has stopped growing:
        // an early write would be reset to 0 by the late layout, and a write
        // while renderLimit still prepends rows would land mid-transcript.
        //
        // This is the ONLY writer besides the follow and the to-bottom button.
        // Mode / focus / expansion changes keep the snapshot but never write
        // the position back: that second write was the +51..81px drift the
        // user saw when a tool output was expanded mid-transcript.
        React.useEffect(() => {
          const epoch = scrollEpochRef.current
          if (epoch.key !== scrollStoreKey || !epoch.pending) return undefined
          let cancelled = false
          let frame = 0
          let attempts = 0
          let lastHeight = -1
          let quiet = 0
          const deadline = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 2000
          const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

          const finish = () => {
            epoch.pending = false
            restoringRef.current = false
          }
          const apply = () => {
            frame = 0
            if (cancelled || !epoch.pending) return
            const node = flowRef.current
            if (!node) { schedule(); return }
            const client = node.clientHeight
            if (client <= 0) { schedule(); return }
            const height = node.scrollHeight
            if (height === lastHeight) quiet += 1
            else { quiet = 0; lastHeight = height }
            const top = CORE.resolveInitialScroll({
              saved: epoch.saved !== null,
              pinned: epoch.saved !== null && epoch.saved.pinned === true,
              ratio: epoch.saved === null ? 0 : epoch.saved.ratio,
              scrollHeight: height,
              clientHeight: client,
            })
            if (Math.abs(node.scrollTop - top) > 1) writeScrollTop(node, top)
            // The restore owns the position now: a saved middle must not be
            // re-pinned by the follow effect that runs on the next commit.
            pinned.current = Math.max(0, height - client) - top < 32
            captureScroll(node)
            const complete = displayRows.length > 0 && renderRows.length >= displayRows.length
            if ((complete && quiet >= 2) || now() >= deadline) {
              finish()
              return
            }
            schedule()
          }
          const schedule = () => {
            attempts += 1
            if (cancelled || attempts > 140) return
            if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(apply)
            else frame = setTimeout(apply, 16)
          }
          // Any real input cancels the loop: the reader has taken over. Keyboard
          // scrolling (PageDown / arrows / Home / End) was missing from this
          // list, so the restore pulled the position back for up to 2s.
          const cancel = () => { finish() }
          const cancelKeys = event => {
            const key = event && event.key
            if (key === 'PageUp' || key === 'PageDown' || key === 'ArrowUp' || key === 'ArrowDown'
              || key === 'Home' || key === 'End' || key === ' ' || key === 'Spacebar') cancel()
          }
          apply()
          let node = flowRef.current
          if (node && typeof node.addEventListener === 'function') {
            node.addEventListener('wheel', cancel, { passive: true })
            node.addEventListener('touchstart', cancel, { passive: true })
            node.addEventListener('pointerdown', cancel, { passive: true })
            node.addEventListener('keydown', cancelKeys)
          }
          return () => {
            cancelled = true
            restoringRef.current = false
            node = flowRef.current
            if (node && typeof node.removeEventListener === 'function') {
              node.removeEventListener('wheel', cancel)
              node.removeEventListener('touchstart', cancel)
              node.removeEventListener('pointerdown', cancel)
              node.removeEventListener('keydown', cancelKeys)
            }
            if (frame) {
              if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
              else clearTimeout(frame)
            }
          }
        }, [scrollStoreKey, renderRows.length])
        const [modelTitle, setModelTitle] = React.useState('')
        // Resolve the current selection through the Host catalog so the chip
        // reads like the native one (display name + reasoning effort), not the
        // raw provider/model id.
        React.useEffect(() => {
          let alive = true
          // The chip must move in the same frame as the write. `modelTitle` is
          // the pretty catalogue name (plus effort); it resolves asynchronously
          // and, when the catalogue cannot match the new route, it stayed on
          // the previous model forever. Clear it so the optimistic `modelLabel`
          // from `chooseModel` is visible immediately, then upgrade it again.
          setModelTitle('')
          const sessionService = serviceOf(ctx, 'remote.session')
          if (!sessionService || typeof sessionService.modelCatalog !== 'function') return undefined
          sessionService.modelCatalog().then(result => {
            if (!alive || !life.isAlive()) return
            if (!result || result.ok === false) return
            const groups = result.value && Array.isArray(result.value.groups) ? result.value.groups : []
            // Prefer the optimistic label written by `chooseModel`: the
            // projection updates a moment later, and reading only the
            // projection re-applied the previous title after every switch.
            const current = String(modelLabel || describeModel(faceRef.current) || '')
            const slash = current.indexOf(' / ')
            const provider = slash < 0 ? '' : current.slice(0, slash)
            const model = slash < 0 ? current : current.slice(slash + 3)
            for (const group of groups) {
              for (const entry of group.models || []) {
                if (group.id !== provider || (entry.id !== model && entry.name !== model)) continue
                const effort = effortNow()
                const committed = committedEffortRef.current
                // The panel's own write is trusted over a projection frame that
                // may still describe the previous route for one render.
                const applied = committed && committed.set === true && committed.sessionId === sessionId
                  && committed.provider === group.id && committed.model === entry.id
                  ? committed.effort
                  : (effort && effort.provider === group.id && effort.model === entry.id ? effort.effort : '')
                const suffix = applied === '' ? '' : ` · ${applied}`
                setModelTitle(`${entry.name || entry.id}${suffix}`)
                return
              }
            }
          }).catch(() => {})
          return () => { alive = false }
        }, [sessionId, modelLabel])

        /** Last selection this panel wrote, used to keep the chip ahead of the projection. */
        const committedEffortRef = React.useRef({ sessionId: '', provider: '', model: '', effort: '', set: false })

        const actionApi = {
          t, ctx, sessions, props, fixedSessionId, faceRef, readyIdRef, pendingRef, panelIdRef,
          shellApi, sidebar: SIDEBAR_CTRL, cwdNow: () => cwdRef.current,
          sessionId, entries, displayRows, allRows, rows, summary, title, ids, byId,
          local, skills, PROBLEMS, TABS, VERSION, branchEchoRef, life, cwdRef,
          queued, pastes, getDraft: draft.get, targets, tabTitles, remoteHits, histScope, query,
          modelLabel, focus, vim, vimNormal, historyWalk, historyDraft, sentQueued,
          flowRef, inputRef, lastEscapeRef, rowsRef, histSearchTerm,
          paletteMoved, historyFor, stashFor, pasteStash,
          setLocal, setOverlay, setNotice, setExpanded, setViewCleared, setVim,
          setVimNormal, setSessionId, setTabTitles, setPickQuery, setPicking,
          switchSession, canSwitchSession,
          setCursor, setFocus, setAutoPick, setEntries, setDraft: draft.set, clearDraftForSession, setPastes, setQueued: updateQueued, nextQueueId,
          setTargets, setModels, setModelNote, setPreview, setAtEntries, setAtDir,
          setAtNote, setHostCommands, setQuery, setGroups, setModelLabel, setPermissionValue, setModelTitle,
          setHistScope, setRemoteHits, setSkills, addTab, dropTab, emitIntent,
          modelCursor,
          serviceOf, projectionOf, describeModel, editSummaryOf, copyToClipboard,
          shortNumber, groupRows, markdownBlocks, linkify, stripAnsi, ansiSegments,
          focusRows, relativeAgo, formatAge, normalizeMode, nextMode, MODES,
          KEY_SHEET, COMMAND_SPECS, HELP_GROUPS, OVERLAY_SPECS, KEY_SPECS,
          dispatchOverlayKey, overlayTitleFor, overlayBodyFor, formatHelp,
          committedEffortRef,
        }
        const actions = usePanelActions(actionApi)
        const {
          submit, cmdCtx, chooseModel, choosePermission, openNewSession, openRewind, rewindTo,
          handleDroppedFiles, sendQueuedNow, sendQueuedItem, deleteQueued, flushQueued, chooseSession, statusSections,
          loadAtEntries, todosNow, historyEntries, runningNow, usageNow,
          pressureNow, breakdownNow, effortNow, maxSeqNow, assistantTexts,
        } = actions
        submitRef.current = submit

        /**
         * Levels one model row can pick. The provider-default state is not a
         * slot: it is what the row shows before an effort is chosen, and the
         * first ←/→ leaves it for the nearest declared level.
         */
        function effortSlots(entry) {
          const efforts = entry && Array.isArray(entry.efforts) ? entry.efforts : []
          return efforts.map(item => item.id)
        }

        /** Level a row opens on: the one in force on that route, else its declared default. */
        function effortForEntry(entry, applied) {
          const slots = effortSlots(entry)
          if (slots.length === 0) return ''
          if (applied && applied.provider === entry.provider && applied.model === entry.model
            && slots.includes(applied.effort)) return applied.effort
          if (entry.defaultEffort && slots.includes(entry.defaultEffort)) return entry.defaultEffort
          return ''
        }

        function currentModelEntry() {
          if (models.length === 0) return undefined
          return models[Math.max(0, Math.min(cursor, models.length - 1))]
        }

        /** Selection in force: this panel's last write first, then the projection. */
        function appliedSelection() {
          const committed = committedEffortRef.current
          if (committed && committed.set === true && committed.sessionId === sessionId) {
            return { provider: committed.provider, model: committed.model, effort: committed.effort }
          }
          return effortNow()
        }

        function entryOfSelection(selection) {
          if (!selection) return undefined
          return models.find(item => item.provider === selection.provider && item.model === selection.model)
        }

        /**
         * Levels the effort row offers. The row belongs to the Session's model,
         * not to the highlighted list row: ↑/↓ only browse, so browsing must
         * never rewrite the level the user is about to commit.
         */
        function effortSlotsInForce() {
          const entry = entryOfSelection(appliedSelection()) || currentModelEntry()
          return effortSlots(entry)
        }

        /** ↓/↑ move the highlighted model; the effort draft stays put. */
        function moveModel(delta) {
          if (models.length === 0) return
          setCursor(value => Math.max(0, Math.min(models.length - 1, value + delta)))
        }

        /** ←/→ and the ‹ › buttons step the pending level only; Enter writes it. */
        function stepEffort(delta) {
          const slots = effortSlotsInForce()
          if (slots.length === 0) return
          setEffortDraft(previous => {
            const at = slots.indexOf(previous)
            if (at < 0) return delta > 0 ? slots[0] : slots[slots.length - 1]
            return slots[((at + delta) % slots.length + slots.length) % slots.length]
          })
        }

        /** Enter: one Host write carrying the highlighted model and pending level. */
        function commitModel() {
          const entry = currentModelEntry()
          if (entry === undefined) { setOverlay(null); return }
          const slots = effortSlots(entry)
          // A model that does not offer the pending level falls back to its own
          // default (or the provider default), exactly like the native selector.
          const effort = slots.includes(effortDraft) ? effortDraft : effortForEntry(entry, effortNow())
          setEffortDraft(effort)
          chooseModel(entry, effort)
        }

        /** Open the menu on the level in force for this Session. */
        function seedEffortDraft() {
          const applied = appliedSelection()
          const entry = entryOfSelection(applied) || currentModelEntry()
          setEffortDraft(entry === undefined ? '' : effortForEntry(entry, applied))
        }

        /**
         * ←/→ stay with the caret while the composer holds typed text and is
         * focused; an empty or blurred composer hands them to the effort row.
         */
        function effortKeysFree() {
          // The model menu owns ←/→ while it is open: they adjust the effort,
          // never the composer caret, even when a draft is sitting in the box.
          if (overlay === 'model') return true
          const input = inputRef.current
          const active = typeof document !== 'undefined' ? document.activeElement : null
          const focused = input !== null && input !== undefined && active === input
          if (!focused) return true
          let text = ''
          try { text = String(draft.get() || '') } catch { text = '' }
          return text === ''
        }

        /** Return focus to the composer so the overlay's key table keeps hearing arrows. */
        function focusInput() {
          const node = inputRef.current
          if (node && typeof node.focus === 'function') node.focus()
        }

        // Opening the menu re-seeds the effort draft from the selection in
        // force. Browsing the list (cursor) deliberately does not re-seed it.
        React.useEffect(() => {
          if (overlay !== 'model') return
          seedEffortDraft()
        }, [overlay, models.length])
        const wasRunningRef = React.useRef(false)
        React.useEffect(() => {
          const was = wasRunningRef.current
          wasRunningRef.current = running === true
          if (was && running !== true) flushQueued()
        }, [running, flushQueued])
        const hud = useHud(faceRef.current, entries, summary, t, [entries, summary, t, sessionId, modelLabel])

        // The projection is the truth; a value just written through
        // `/permission` is used until the projection reports it, then dropped
        // so a change made elsewhere (native chip, another pane) shows up.
        const permissionProjected = permissionValueOf(faceRef.current)
        const permissionNow = permissionValue || permissionProjected
        React.useEffect(() => {
          if (permissionValue !== '' && permissionProjected === permissionValue) setPermissionValue('')
        }, [permissionValue, permissionProjected])
        React.useEffect(() => { setPermissionValue('') }, [sessionId])
        const fileInputRef = React.useRef(null)

        const tabs = h(PaneTabs, {
          hidden: !(fixedSessionId === null && !props.hideTabs),
          t,
          sessionId,
          setSessionId,
          byId,
          tabTitles,
          dropTab,
          setAutoPick,
        })

        const bar = h(PaneBar, {
          hidden: props.hideTabs || fixedSessionId !== null,
          t,
          title,
          vim,
          vimNormal,
          modelLabel,
          faceRef,
          mode,
          setMode,
          PROBLEMS,
          summary,
          fixedSessionId,
          openNewSession,
          setAutoPick,
          setSessionId,
        })

        rowsRef.current = displayRows

        // Consecutive tool/output/edit rows fold into one process group, the way a
        // terminal agent keeps a burst of work to one line until asked.
        const segments = React.useMemo(() => {
          const out = []
          let openGroup = null
          for (const row of logRows) {
            const inGroup = row.tone === 'tool' || row.tone === 'output' || row.tone === 'edit'
            if (inGroup) {
              if (openGroup === null) {
                openGroup = { kind: 'group', id: row.rowId, items: [] }
                out.push(openGroup)
              }
              openGroup.items.push({ row })
            } else {
              openGroup = null
              out.push({ kind: 'row', row })
            }
          }
          return out
        }, [logRows])

        /** Same list the overlay body renders; title and cursor read this too. */
        const historyList = overlay === 'history' ? historyEntries() : null
        const historyLength = historyList === null ? 0 : (historyList.rows || []).length
        React.useEffect(() => {
          if (overlay !== 'history') {
            historySelectedRef.current = ''
            lastHistoryLengthRef.current = 0
            return
          }
          const list = historyList === null ? [] : (historyList.rows || [])
          if (list.length === 0) {
            setCursor(0)
            historySelectedRef.current = ''
            lastHistoryLengthRef.current = 0
            return
          }
          if (list.length !== lastHistoryLengthRef.current && historySelectedRef.current !== '') {
            const keep = list.findIndex(item => item.text === historySelectedRef.current)
            if (keep >= 0) {
              lastHistoryLengthRef.current = list.length
              setCursor(keep)
              historySelectedRef.current = list[keep].text
              return
            }
          }
          setCursor(value => Math.min(value, list.length - 1))
          const current = list[Math.min(cursor, list.length - 1)]
          historySelectedRef.current = current === undefined ? '' : current.text
          lastHistoryLengthRef.current = list.length
        }, [overlay, historyLength, cursor, query])
        const turnNumbers = []
        for (const row of displayRows) {
          if (row.turn !== undefined && !turnNumbers.includes(row.turn)) turnNumbers.push(row.turn)
        }
        // One view object for every overlay body/key handler. The table itself
        // lives at file scope; this is the only place it is bound to a panel.
        // The open dialog is its own scrollport (`inset: 0` + `overflow-y:auto`),
        // so the keyboard needs this one writer to page through it; the page is
        // one viewport minus a two-line overlap, matching the browser's own rule.
        const overlayScroll = mode => {
          const node = overlayRef.current
          if (!node) return false
          if (mode === 'top') node.scrollTop = 0
          else if (mode === 'bottom') node.scrollTop = node.scrollHeight
          else {
            const page = Math.max(40, Number(node.clientHeight || 0) - 48)
            const next = Number(node.scrollTop || 0) + (mode === 'pageUp' ? -page : page)
            node.scrollTop = Math.max(0, next)
          }
          return true
        }
        const overlayView = {
          h, t, setOverlay, preview, turnNumbers, setGroups, groupRows, displayRows,
          flowRef, todosNow, atEntries, atNote, query, atDir, commandsListRef, setDraft: draft.set, setDraftEntry: draft.setEntry, loadAtEntries,
          setQuery, historyList, cursor, setCursor, setHistScope, relativeAgo, remoteLoading,
          setAutoPick, setSessionId, switchSession, setNotice, commands: COMMANDS, hostCommands,
          skills, statusSections, keySheet: KEY_SHEET, models, modelNote,
          historyRef,
          describeModel, faceRef, targets, rewindTo, chooseModel, paletteMoved,
          effortDraft, moveModel, stepEffort, commitModel, effortKeysFree, focusInput,
          submit, permissionValue: permissionNow, choosePermission, overlayScroll,
        }
        overlayView.dispatchOverlayKey = (id, event) => dispatchOverlayKey(id, event, overlayView)


        // Keyboard context: the table stays pure; the panel supplies live state.
        const keyCtx = {
          t, overlay, picking, vim, vimNormal, sessionId, paneKey, mode,
          setMode: selectMode, nextMode: nextAllowedMode,
          get draft() { return draft.get() },
          inputRef, faceRef, rowsRef, lastEscapeRef, historyWalk, historyDraft,
          historyFor, stashFor, allRows, expanded, setExpanded, setDraft: draft.set,
          setNotice, setOverlay, setViewCleared, setLocal, setVimNormal,
          setPicking, setQuery, setCursor, sendQueuedNow, submit, emitIntent,
          panelId: panelIdRef.current,
          active: () => activePanelId === panelIdRef.current,
          sole: () => panelMounted <= 1,
          runningNow, commands: COMMANDS, hostCommands, skills, query, cursor,
          modelCursor, lightbox, closeImage, stepImage, paletteMoved, overlayView,
          shellRunning: () => shellRef.current.active !== null,
          shellKill: () => killShell(),
          dispatchOverlayKey: (id, event) => dispatchOverlayKey(id, event, overlayView),
        }
        keyCtxRef.current = keyCtx
        const overlayTitle = overlay === null ? '' : overlayTitleFor(overlay, overlayView)
        const overlayBody = overlay === null ? null : overlayBodyFor(overlay, overlayView)

        // The two preset menus are one component; only the anchor differs.
        const isPresetMenu = overlay === 'permission' || overlay === 'model'
        const presetSpec = isPresetMenu ? OVERLAY_SPECS[overlay] : null
        const overlayHint = presetSpec && presetSpec.hintKey ? t(presetSpec.hintKey) : ''
        const overlayHead = h('div', { key: 'head', className: 'dsh-cli-overlay-head' }, [
          h('span', { key: 't', className: 'dsh-cli-overlay-head-title' }, overlayTitle),
          overlayHint === ''
            ? null
            : h('span', { key: 'h', className: 'dsh-cli-menu-head-hint' }, overlayHint),
        ])
        // `/` and `@` are anchored to the input box and hang above it; every
        // other overlay is a full-panel dialog. Both are absolute, so opening
        // one never resizes the transcript viewport.
        const isMenuOverlay = overlay === 'commands' || overlay === 'files' || isPresetMenu
        const presetAnchor = isPresetMenu ? ` dsh-cli-menu-preset dsh-cli-menu-anchor-${presetSpec.align === 'right' ? 'right' : 'left'}` : ''
        // The `/` palette is the one menu that needs its own, taller box cap.
        const paletteMenu = overlay === 'commands' ? ' dsh-cli-menu-palette' : ''
        const overlayBodyNode = overlay === null || overlayBody === null ? null : h('div', {
          className: `dsh-cli-overlay${isMenuOverlay ? ` dsh-cli-menu${presetAnchor}${paletteMenu}` : ' dsh-cli-dialog'}`,
          ref: isMenuOverlay ? undefined : overlayRef,
        }, [overlayHead, overlayBody])
        const menuNode = isMenuOverlay ? overlayBodyNode : null
        const layerNode = isMenuOverlay ? null : overlayBodyNode
        const lightboxNode = lightbox === null ? null : h(LightboxView, {
          key: `lightbox-${lightbox.index}`,
          images: lightbox.images,
          index: lightbox.index,
          closeLabel: t('preview.close'),
          brokenLabel: t('image.broken'),
          onClose: closeImage,
          onStep: stepImage,
        })

        // The composer's height is a CSS variable (--dcli-composer-h) that the
        // transcript reserves at its own bottom, so the input can grow without
        // taking a single pixel away from the content viewport.
        const composerRef = React.useRef(null)
        const rootRef = React.useRef(null)
        React.useEffect(() => {
          const node = composerRef.current
          const root = rootRef.current
          if (!node || !root || !root.style) return undefined
          const write = () => {
            // The card floats 8px above the panel edge and 10px in from the
            // sides; the transcript reserves the card plus its bottom gap.
            const height = Math.round(node.getBoundingClientRect().height)
            if (height > 0) {
              // Card top from the viewport bottom = card height + the status
              // row (22) + its 8px bottom gap + the 8px gap above the card.
              const reserved = height + 38
              root.style.setProperty('--dcli-composer-h', `${reserved}px`)
              root.style.setProperty('--dcli-composer-bottom', `${reserved}px`)
            }
          }
          write()
          if (typeof ResizeObserver !== 'function') return undefined
          const observer = new ResizeObserver(write)
          observer.observe(node)
          return () => observer.disconnect()
        }, [sessionId])



        if (sessionId === null || picking) {
          const pickCancel = forcedPicker && typeof props.onPickCancel === 'function' ? props.onPickCancel : null
          return h(SessionPicker, {
            forced: forcedPicker,
            onCancel: pickCancel,
            t,
            bar,
            tabs,
            panelId: panelIdRef.current,
            ids,
            byId,
            pickQuery,
            setPickQuery,
            pickCursor,
            setPickCursor,
            picking,
            setPicking,
            chooseSession,
            openNewSession,
            setPastes,
            setDraft: draft.set,
            draftSessionId: () => draft.sessionId(),
            pasteStash,
            isAlive: () => life.isAlive(),
          })
        }

        const composerStyle = settings['input.composerStyle'] === 'v1' ? 'v1' : 'v2'
        const closeSettings = () => {
          setSettingsOpen(false)
          // The composer stays mounted underneath; the shared helper retries a
          // few frames in case the overlay unmount lands after this call.
          restoreComposerFocus('settings')
        }
        return h(
          'div',
          {
            className: `dsh-cli-root${settings['input.showThumbs'] === false ? ' dsh-cli-no-thumbs' : ''}`,
            ref: rootRef,
            'data-panel-id': String(panelIdRef.current),
            'data-native-embed': mode === 'native' ? (embedActive ? 'host' : 'fallback') : 'none',
            'data-embed-reason': mode === 'native' && !embedActive ? embedReason : undefined,
            // The mode is observable even in native mode, where there is no
            // `.dsh-cli-column` to carry it: the switch must be auditable and
            // the embed must unmount on the very same render.
            'data-mode': mode,
            'data-composer': composerStyle,
            onMouseDownCapture: () => activatePanel(panelIdRef.current),
            onFocusCapture: () => activatePanel(panelIdRef.current),
            onDragOver: event => { event.preventDefault() },
            onDrop: event => {
              if (event.defaultPrevented) return
              const sessionDropped = event.dataTransfer && event.dataTransfer.getData('text/dsh-session')
              if (sessionDropped) {
                // A session drag is owned by the pane wrapper it lands on: only
                // that node knows whether the pointer means "merge into this
                // tab strip" or "split on this edge". Blank space outside any
                // pane does nothing at all (no phantom pane, no clone).
                event.preventDefault()
                return
              }
              const files = event.dataTransfer && event.dataTransfer.files
              if (!files || files.length === 0) return
              event.preventDefault()
              handleDroppedFiles(Array.from(files))
            },
          },
          props.noCss === true ? null : h('style', null, CSS),
          h('div', { key: 'top', className: 'dsh-cli-top' }, [
            bar,
            tabs,
          ]),
          h('div', { key: 'content', className: 'dsh-cli-content' }, [
            h('div', { key: 'flowwrap', className: 'dsh-cli-flow-wrap' }, [
              h(Transcript, {
                key: 'flow',
                t,
                mode,
                embed: embedActive && mode === 'native'
                  ? h(EmbeddedConversation, {
                    key: 'embed',
                    autoFocus: false,
                    kit: embedKit,
                    t,
                    sessionId,
                    reference: embedReference,
                    expectRows: renderRows.length > 0,
                    // Any image row in our own model must be visible in native
                    // mode; the embed reports when the host paints none.
                    expectImages: nativeRows.some(row => row && row.tone === 'image'),
                    onFail: reason => setEmbedBroken(reason),
                    onFileCard: path => openCardInRightbar(path),
                  })
                  : null,
                displayRows: renderRows,
                nativeRows,
                cardGroups,
                logRows,
                segments,
                expanded,
                setExpanded,
                groups,
                setGroups,
                flowRef,
                pinned,
                setNotice,
                openImage,
                markdownCache: markdownCacheRef.current,
              }),
              scrollBottom.show ? h('button', {
                key: 'bottom',
                type: 'button',
                className: 'dsh-cli-scroll-bottom',
                onClick: scrollBottom.toBottom,
                title: t('flow.toBottom'),
              }, scrollBottom.newCount > 0
                ? `${t('flow.newMessages')}${scrollBottom.newCount > 1 ? ` ${scrollBottom.newCount}` : ''}`
                : t('flow.toBottom')) : null,
            ]),
          ]),
          h('div', { key: 'layer', className: 'dsh-cli-layer' }, [layerNode, lightboxNode]),
          h('div', {
            key: 'composer',
            ref: composerRef,
            className: 'dsh-cli-composer',
          }, [
            menuNode,
            h(InputBar, {
              key: 'input',
              t,
              vim,
              vimNormal,
              draft,
              inputRef,
              keyCtxRef,
              pastes,
              setPastes,
              pasteStash,
              notice,
              queued,
              queueCount: queued.length,
              hostQueueCount: pendingSessionId === sessionId && pendingItems !== null ? pendingItems.length : 0,
              sendQueuedNow,
              sendQueuedItem,
              deleteQueued,
              api: {
                overlay,
                summary,
                atDir,
                ctx,
                serviceOf,
                loadAtEntries,
                setAtEntries,
                setAtNote,
                paletteMoved,
                life,
                setQuery,
                setOverlay,
              },
            }),
            h(ComposerBar, {
              key: 'bar',
              t,
              face: faceRef.current,
              modelLabel: modelTitle || modelLabel,
              permissionValue: permissionNow,
              onOpenModel: () => { setCursor(modelCursor()); setOverlay('model') },
              onOpenPermission: () => { setOverlay(overlay === 'permission' ? null : 'permission') },
              onOpenCommands: () => { setQuery(''); setOverlay(overlay === 'commands' ? null : 'commands') },
              onOpenSettings: () => setSettingsOpen(true),
              onPickFiles: files => handleDroppedFiles(files),
              fileRef: fileInputRef,
              composerStyle,
              mode,
              onSelectMode: selectMode,
              modes: allowedModes,
              runningChip: h(RunningChip, {
                key: 'run',
                t,
                ctx,
                sessionId,
                local,
                onOpenAgentSession: props.onOpenAgentSession,
              }),
            }),
          ]),
          // L12/S11: one bottom row for both presets: host statistics on the
          // left, version (and the v2 mode switch) on the right, outside the
          // composer card. v1 keeps its switch in the chip row instead.
          settings['input.showStats'] === true
            ? h(StatusLine, { key: 'statline', t, mode, onSelectMode: selectMode, modes: allowedModes })
            : null,
          settingsOpen === true
            ? h(SettingsPage, {
              key: 'settings',
              t,
              values: settings,
              host: {
                permission: permissionNow,
                model: modelTitle || modelLabel,
                mode,
                onPermission: () => { setSettingsOpen(false); setOverlay('permission') },
                onModel: () => { setSettingsOpen(false); setCursor(modelCursor()); setOverlay('model') },
                onMode: selectMode,
              },
              onClose: closeSettings,
            })
            : null,
        )
      }

      /** Version + mode switch, on the host statistics dock's row (N6). */
      function StatusLine(props) {
        const { t, mode, onSelectMode } = props
        return h('div', { key: 'statline', className: 'dsh-cli-statline' },
          h(StatusRow, { t, mode, onSelectMode, modeSwitch: props.modeSwitch, modes: props.modes }))
      }

      /** Caller-selected Conversation local slot: fixed Chat view, never the host view roster. */
      function FixedChatView(props) {
        return props.renderSlot('conversation.session', { view: 'chat' })
      }

      /**
       * User input is literal text, not Markdown. The host's default
       * `conversation.user.text` factory runs the collapse-whitespace rule,
       * which turns single newlines into spaces; inside the CLI pane the
       * user's own line breaks must survive. This local factory override is
       * scoped to the embedded occurrence through `renderFactorySlot` options,
       * so the host's own panes keep their default. Assistant markdown is not
       * touched.
       */
      function EmbedUserText(props) {
        const text = props && props.text === undefined ? '' : String(props.text)
        return h('span', { className: 'dsh-cli-embed-user-text' }, text)
      }

      /** Factory overrides for the embedded occurrence (views + literal user text). */
      // Only slots the `conversation.content` factory itself declares can be
      // overridden here (views, widthControls); nested factories are validated
      // by the slot runtime and reject anything else.
      const EMBED_SLOTS = { views: FixedChatView }

      /**
       * Keep the CLI alive when the host Conversation throws: the boundary
       * reports the failure, the panel switches native back to renderNative,
       * so a host-side regression can never blank the pane.
       */
      class EmbedBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { failed: false }
        }

        static getDerivedStateFromError() { return { failed: true } }

        componentDidCatch(error) {
          if (typeof this.props.onFail === 'function') this.props.onFail('slot-error')
        }

        render() {
          if (this.state.failed) return h('div', { className: 'dsh-cli-embed-note' }, this.props.t('panel.embedFailed'))
          return this.props.children
        }
      }

      /**
       * The host's own Conversation body, embedded under the CLI panel.
       *
       * `conversation.content` is a factory slot: the CLI pins the local view
       * to the plain Chat view, passes the embedded variant and wraps the
       * occurrence in the host `SessionProvider` for the retained reference.
       * Every failure path reports a reason through `onFail`, and the caller
       * falls back to `renderNative`.
       */
      /**
       * The file a clicked row names, when that row is a changed-file card.
       *
       * The host card paints one row per path and exposes the path as the
       * row's text and/or its accessibility text. The predicate is deliberately
       * narrow (path-shaped first token only) so tool rows and ordinary buttons
       * are never swallowed.
       */
      const EMBED_FILE_ROW = /^(?:[~.]?\/[\w.@%+~-]+(?:\/[\w.@%+~-]+)*|[\w.@%+~-]+\.[A-Za-z0-9]{1,8})(?::\d+)?$/
      function embeddedFilePath(node) {
        if (!node || typeof node.closest !== 'function') return ''
        const row = node.closest('button, a, [role="button"], [role="link"]')
        if (!row) return ''
        if (String(row.tagName || '').toLowerCase() === 'a') {
          const href = String(row.getAttribute('href') || '')
          if (/^(?:https?:)?\/\//i.test(href)) return ''
        }
        const first = String(row.textContent || '').split('\n')[0].replace(/\s+/g, ' ').trim().split(' ')[0]
        if (EMBED_FILE_ROW.test(first)) return first
        for (const name of ['aria-label', 'title', 'data-path', 'data-file']) {
          const value = String(row.getAttribute(name) || '').trim()
          if (value === '') continue
          const token = value.split(/\s+/)[0]
          if (EMBED_FILE_ROW.test(token)) return token
        }
        return ''
      }

      function EmbeddedConversation(props) {
        const { kit, sessionId, reference, t, onFail, expectRows, expectImages, onFileCard } = props
        const hostRef = React.useRef(null)
        React.useEffect(() => {
          if (typeof onFail !== 'function') return undefined
          // The host may take a moment to mount the occurrence; after that a
          // content root with no flow items while our own model has rows means
          // the host variant no longer renders this seat: fall back.
          const timer = setTimeout(() => {
            const node = hostRef.current
            const content = node && node.querySelector ? node.querySelector('[data-conversation-content]') : null
            if (!content) { onFail('no-content'); return }
            if (expectRows === true
              && content.querySelectorAll('[data-chat-flow-kind]').length === 0
              && content.getAttribute('data-content-phase') !== 'hero') onFail('no-flow')
            // Images: the host renders user attachments through its own image
            // gallery (`loadImage` from the conversation service). When the
            // occurrence paints zero `<img>` while our own model carries image
            // rows, the host path cannot show them: fall back to renderNative,
            // whose thumbnails go through /api/dsh-cli/attachment.
            if (expectImages === true && content.querySelectorAll('img').length === 0) onFail('no-images')
          }, 4500)
          return () => clearTimeout(timer)
        }, [reference, sessionId, expectRows, expectImages, onFail])
        if (!kit || typeof kit.renderFactorySlot !== 'function' || typeof kit.SessionProvider !== 'function') {
          return h('div', { className: 'dsh-cli-embed-note' }, t('panel.embedFailed'))
        }
        let body
        try {
          body = kit.renderFactorySlot('conversation.content', {
            variant: 'embedded',
            phase: reference === null ? 'hero' : 'active',
            hero: reference === null,
          }, { slots: EMBED_SLOTS })
        } catch (error) {
          if (typeof onFail === 'function') setTimeout(() => onFail('slot-threw'), 0)
          return h('div', { className: 'dsh-cli-embed-note' }, t('panel.embedFailed'))
        }
        if (body === null || body === undefined) {
          if (typeof onFail === 'function') setTimeout(() => onFail('empty-slot'), 0)
          return h('div', { className: 'dsh-cli-embed-note' }, t('panel.embedFailed'))
        }
        // The host's openFile delegation needs a right-sidebar session surface
        // this pane does not mount, so a file-card click would only raise the
        // host's error dialog. Capture it before the host's own handler (which
        // runs in the bubble phase at the root) and hand the path to the panel,
        // which moves the Session to the host main view and opens the file in
        // the host's own right sidebar. External links are excluded by
        // embeddedFilePath, so they still reach the host's normal path.
        const interceptCardClick = event => {
          const path = embeddedFilePath(event.target)
          if (path === '') return
          event.preventDefault()
          event.stopPropagation()
          if (typeof onFileCard === 'function') onFileCard(path)
        }
        const inner = h('div', { className: 'dsh-cli-embed', onClickCapture: interceptCardClick }, body)
        return h('div', { ref: hostRef, className: 'dsh-cli-embed-host' },
          h(EmbedBoundary, { t, onFail },
            reference === null ? inner : h(kit.SessionProvider, { session: reference }, inner)))
      }

      /** S2: the full-area settings page. One row per schema item; keys work
          without a pointer (`↑↓` move, `←→`/Enter change, Esc closes). */
      function SettingsPage(props) {
        const { t, values, host, onClose } = props
        const schema = CORE.settingsSchema()
        const [cursor, setCursorState] = React.useState(0)
        const [query, setQuery] = React.useState('')
        const [searchOpen, setSearchOpen] = React.useState(false)
        const [copied, setCopied] = React.useState('')
        const searchRef = React.useRef(null)
        // A number the host clamped on load is reported under its row.
        const [clamped] = React.useState(() => {
          const out = {}
          try {
            const raw = JSON.parse(localStorage.getItem('dsh-cli.settings') || '{}')
            for (const item of CORE.settingsSchema()) {
              if (item.kind !== 'number') continue
              const stored = raw[item.key]
              if (typeof stored === 'number' && stored !== values[item.key]) out[item.key] = true
            }
          } catch { /* settings are optional */ }
          return out
        })
        const change = (item, delta) => {
          if (item.kind === 'bool') { settingsPatch(item.key, values[item.key] !== true); return }
          if (item.kind === 'enum') {
            const at = item.options.findIndex(option => option.value === values[item.key])
            const next = item.options[(at + delta + item.options.length) % item.options.length]
            settingsPatch(item.key, next.value)
            return
          }
          settingsPatch(item.key, (Number(values[item.key]) || item.defaultValue) + delta * (item.step || 1))
        }
        const valueText = (item, rowValues) => {
          if (item.kind === 'bool') return rowValues[item.key] === true ? t('settings.on') : t('settings.off')
          if (item.kind === 'enum') {
            const option = item.options.find(entry => entry.value === rowValues[item.key]) || item.options[0]
            return t(option.labelKey)
          }
          return String(rowValues[item.key])
        }
        const hostRows = [
          { kind: 'host', key: 'session.permission', name: t('settings.permission'), value: host.permission === undefined ? '—' : String(host.permission), action: host.onPermission },
          { kind: 'host', key: 'session.model', name: t('settings.model'), value: host.model === undefined ? '—' : String(host.model), action: host.onModel },
          { kind: 'host', key: 'session.mode', name: t('settings.mode'), value: host.mode === undefined ? '—' : String(host.mode), action: () => host.onMode(nextMode(host.mode)) },
        ]
        const baseRows = [
          ...hostRows,
          ...schema.map(item => ({ kind: 'set', key: item.key, item, name: t(item.labelKey), value: valueText(item, values) })),
        ]
        const needle = query.trim().toLowerCase()
        const rows = needle === '' ? baseRows : baseRows.filter(row => `${row.name} ${row.value}`.toLowerCase().includes(needle))
        const cursorNow = rows.length === 0 ? 0 : Math.min(cursor === undefined ? 0 : cursor, rows.length - 1)
        const setCursor = next => setCursorState(typeof next === 'function' ? next(cursorNow) : next)
        const openSearch = () => {
          setSearchOpen(true)
          const focus = () => { if (searchRef.current && typeof searchRef.current.focus === 'function') searchRef.current.focus() }
          focus()
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus)
        }
        const leaveSearch = () => {
          setQuery('')
          setSearchOpen(false)
          try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur() } catch { /* optional */ }
        }
        const onKeyDown = event => {
          if (!event) return
          if (event.key === 'Escape') {
            event.preventDefault()
            if (query !== '' || searchOpen === true) { leaveSearch(); return }
            onClose()
            return
          }
          if ((event.ctrlKey === true || event.metaKey === true) && String(event.key).toLowerCase() === 'f') {
            event.preventDefault()
            openSearch()
            return
          }
          if (event.key === 'ArrowDown') { event.preventDefault(); setCursor(current => Math.min(rows.length - 1, current + 1)); return }
          if (event.key === 'ArrowUp') { event.preventDefault(); setCursor(current => Math.max(0, current - 1)); return }
          const row = rows[cursorNow]
          if (!row) return
          if (row.kind === 'host') {
            if (event.key === 'Enter') { event.preventDefault(); if (typeof row.action === 'function') row.action() }
            return
          }
          if (event.key === 'ArrowRight') { event.preventDefault(); change(row.item, 1); return }
          if (event.key === 'ArrowLeft') { event.preventDefault(); change(row.item, -1) }
        }
        const copyJson = () => {
          const text = JSON.stringify(values, null, 2)
          // The readonly field is the visible, verifiable copy target: it is
          // populated even when the clipboard write succeeds.
          setCopied(text)
          try { navigator.clipboard.writeText(text).catch(() => {}) } catch { /* clipboard is optional */ }
        }
        React.useEffect(() => {
          const handler = event => { onKeyDown(event) }
          document.addEventListener('keydown', handler, true)
          return () => document.removeEventListener('keydown', handler, true)
        })
        const rowNodes = []
        for (const row of rows) {
          const active = row === rows[cursorNow]
          rowNodes.push(h('div', {
            key: row.key,
            className: `dsh-cli-set-row${active ? ' is-active' : ''}`,
            'data-row': row.key,
            role: 'option',
            'aria-selected': active,
            onMouseDown: () => setCursorState(rows.indexOf(row)),
            onClick: () => {
              if (row.kind === 'host') { if (typeof row.action === 'function') row.action(); return }
              change(row.item, 1)
            },
          }, [
            h('span', { key: 'l', className: 'dsh-cli-set-label' }, [
              h('span', { key: 'p', className: 'dsh-cli-set-pick' }, active ? '❯' : ' '),
              row.name,
            ]),
            h('span', { key: 'v', className: 'dsh-cli-set-value' }, row.kind === 'host' ? `${row.value} ›` : row.value),
          ]))
          if (row.kind === 'set' && clamped[row.key] === true) {
            rowNodes.push(h('div', { key: `${row.key}#warn`, className: 'dsh-cli-set-warn' }, `⚠ ${t('settings.clamped', { value: values[row.key] })}`))
          }
        }
        return h('div', {
          className: 'dsh-cli-root dsh-cli-settings',
          tabIndex: -1,
          'data-term': 'settings',
          'data-setting-rows': String(rows.length),
        }, [
          h('div', { key: 'tabs', className: 'dsh-cli-set-tabs' }, [
            h('span', { key: 'tab', className: 'dsh-cli-set-tab is-active' }, t('settings.title')),
            h('span', { key: 'esc', className: 'dsh-cli-set-esc', role: 'button', onClick: onClose }, t('settings.escBack')),
          ]),
          h('div', { key: 'search', className: 'dsh-cli-set-searchrow' }, [
            h('div', { className: 'dsh-cli-set-search' }, [
              h('span', { key: 'k', className: 'dsh-cli-set-key' }, '^F'),
              h('input', {
                key: 'q',
                ref: searchRef,
                type: 'text',
                value: query,
                placeholder: t('settings.searchPlaceholder'),
                'aria-label': t('settings.searchPlaceholder'),
                onChange: event => { setQuery(event.target.value); setCursorState(0) },
              }),
            ]),
          ]),
          h('div', { key: 'list', className: 'dsh-cli-set-list', role: 'listbox' }, rowNodes),
          copied === '' ? null : h('input', { key: 'json', readOnly: true, value: copied, className: 'dsh-cli-set-json' }),
          h('div', { key: 'foot', className: 'dsh-cli-set-foot' }, [
            h('span', { key: 'hint' }, t('settings.termKeys')),
            h('span', { key: 'acts', className: 'dsh-cli-set-acts' }, [
              h('span', { key: 'reset', className: 'dsh-cli-set-act', role: 'button', onClick: () => settingsReset() }, t('settings.reset')),
              h('span', { key: 'copy', className: 'dsh-cli-set-act', role: 'button', onClick: copyJson }, copied === '' ? t('settings.copy') : t('settings.copied')),
            ]),
          ]),
        ])
      }

      return CliPanel
    }

    // -------------------------------------------------------------------- apply

    const DICTIONARIES = {
      en: {
        'panel.label': 'CLI',
        'sidebar.currentProject': 'current project · {title}',
        'sidebar.pinned': 'pinned',
        'sidebar.archived': 'archived · {n}',
        'sidebar.empty': 'no sessions',
        'sidebar.untitled': 'untitled',
        'sidebar.rename': 'Rename',
        'sidebar.pin': 'Pin',
        'sidebar.unpin': 'Unpin',
        'sidebar.archive': 'Archive',
        'sidebar.unarchive': 'Restore',
        'sidebar.crossGroup': 'cross-project drag is not supported: the host has no move-session API',
        'sidebar.archivedNotOpenable': 'an archived session cannot be opened — restore it first',
        'sidebar.archiveFailed': 'archive failed: {message}',
        'sidebar.restoreFailed': 'restore failed: {message}',
        'sidebar.pinFailed': 'pin failed: {message}',
        'sidebar.unpinFailed': 'unpin failed: {message}',
        'sidebar.renameFailed': 'rename failed: {message}',
        'sidebar.moveFailed': 'reorder failed: {message}',
        'sidebar.openFailed': 'open failed: {message}',
        'sidebar.time.now': 'now',
        'sidebar.time.minutes': '{n}min ago',
        'sidebar.time.days': '{n}d ago',
        'sidebar.running': 'running',
        'sidebar.menu': 'Session actions',
        'sidebar.archivedToggle': 'Show archived sessions',
        'sidebar.row': 'Session {name}',
        'cmd.sidebar': 'sidebar session list: cli / host',
        'cmd.sidebarUsage': 'usage: /sidebar [cli|host]',
        'cmd.sidebarStatus': 'sidebar: {mode} (cli = this plugin three-layer list, host = native host list)',
        'cmd.sidebarCli': 'sidebar switched to the CLI list',
        'cmd.sidebarHost': 'sidebar restored to the host native list',
        'cmd.sidebarUnavailable': 'sidebar slot unavailable — the host native list stays',
        'panel.bar': '{title}',
        'panel.switch': 'Switch session',
        'panel.new': 'New',
        'panel.notReady': 'session is still opening — the draft is kept, press Enter again',
        'panel.split': 'split this session into a new pane',
        'panel.addSession': 'add a session to this pane',
        'panel.splitCapped': 'at most 3 rows x 3 columns (9 panes) — this drop was refused',
        'chrome.more': 'More actions',
        'cmd.home': 'switch home (conversation|panel)',
        'cmd.settings': 'open settings',
        'settings.title': 'Settings',
        'settings.button': 'Settings',
        'settings.close': 'Close settings',
        'settings.opened': 'settings opened',
        'settings.unavailable': 'settings unavailable',
        'settings.on': 'on',
        'settings.off': 'off',
        'settings.keys': '↑↓ select · ←→ adjust · Esc back',
        'settings.reset': 'Reset to defaults',
        'settings.copy': 'Copy JSON',
        'settings.copied': 'Copied',
        'settings.applyNew': 'applies to new layouts',
        'settings.applyInstant': 'applies immediately',
        'settings.group.layout': 'Layout',
        'settings.group.caps': 'Limits',
        'settings.group.input': 'Input',
        'settings.group.session': 'Session',
        'settings.columns': 'columns',
        'settings.rows': 'rows',
        'settings.panes': 'panes',
        'settings.paneTabs': 'sessions per pane',
        'settings.totalTabs': 'sessions total',
        'settings.showStats': 'status row',
        'settings.showThumbs': 'thumbnails',
        'settings.enterBehavior': 'Enter key',
        'settings.enterSend': 'send',
        'settings.enterNewline': 'newline',
        'settings.permission': 'Permission',
        'settings.model': 'Model',
        'settings.mode': 'Output mode',
        'settings.columnsHint': 'grid column cap for new layouts',
        'settings.rowsHint': 'grid row cap for new layouts',
        'settings.panesHint': 'pane cap for new layouts',
        'settings.paneTabsHint': 'session cap per pane',
        'settings.totalTabsHint': 'session cap across the CLI',
        'settings.showStatsHint': 'show the status row',
        'settings.showThumbsHint': 'show attachment thumbnails',
        'settings.enterBehaviorHint': 'Enter sends or inserts a newline',
        'settings.composerStyle': 'input layout',
        'settings.composerStyleHint': 'v1 is the classic look; statistics still use the host dock',
        'settings.composerV1': 'v1 classic',
        'settings.composerV2': 'v2 current',
        'settings.escBack': 'Esc back',
        'settings.termKeys': '↑↓ select  ←→ adjust  Enter open  Esc back',
        'settings.searchPlaceholder': 'search settings…',
        'settings.clamped': 'applied the cap ({value})',
        'run.agents': 'agents',
        'run.jobs': 'jobs',
        'run.job': 'background job',
        'run.shell': 'shell command',
        'run.title': 'Running work',
        'run.empty': 'No subagents are running',
        'run.header': 'Subagents',
        'run.close': 'Close',
        'run.running': 'in progress',
        'run.done': 'done',
        'run.idle': 'idle',
        'run.foot': 'Esc closes · ⌘/Ctrl+click opens the native view',
        'cmd.homeStatus': 'home: {mode} (panel is the default; reload after changing)',
        'cmd.homeSet': 'home set to {mode} — reload to apply',
        'cmd.homeUsage': 'usage: /home conversation|panel',
        'chrome.rightbar': 'Right sidebar',
        'chrome.rightbarFailed': 'the right sidebar could not open',
        'chrome.rightbarHandover': 'the right sidebar needs the host view — switching over…',
        'chrome.rightbarNoSession': 'open a session before using the right sidebar',
        'panel.paneTabsCapped': 'at most 5 sessions per pane — open another pane or close one first',
        'panel.tabsCapped': 'session limit reached (20) — close some sessions before opening new ones',
        'panel.pickSession': '＋ choose a session',
        'panel.modeHint': 'switch this session between native, cards and log',
        'panel.embedFailed': 'host conversation view unavailable — showing the built-in native renderer',
        'mode.log': 'log',
        'mode.cards': 'cards',
        'mode.native': 'native',
        'panel.direction': 'switch between side-by-side and stacked panes',
        'panel.newHint': 'pick a workspace, then + to start a conversation there',
        'panel.pasteLost': 'this draft refers to a paste that is no longer in memory — paste it again',
        'panel.queued': 'session is opening — the message will send automatically',
        'panel.pickHint': 'press + on a workspace to start one there.',
        'panel.shellViaAgent': 'no shell in the panel — the command is routed through the agent',
        'panel.shellPrompt': 'Run this command with the bash tool and reply with its raw output only: ',
        'panel.defaultWorkspace': 'default workspace',
        'panel.close': 'Close',
        'panel.crashed': 'CLI panel crashed',
        'panel.retainFailed': 'retain failed: {message}',
        'panel.openFailed': 'open failed: {message}',
        'panel.createUnavailable': 'session create is not reachable',
        'panel.createNoId': 'session create returned no id',
        'panel.modelCatalogUnavailable': 'model catalog is not reachable',
        'row.image': 'image',
        'row.images': 'images',
        'image.broken': 'image unavailable',
        'row.interrupted': 'interrupted',
        'row.turnEnded': 'turn {turn} ended: {reason}',
        'row.retrying': 'retrying model request',
        'row.compacted': 'context compacted',
        'row.html': 'html',
        'row.open': 'open',
        'row.htmlPreview': 'html preview',
        'cmd.copyUsage': 'usage: /copy [n]',
        'cmd.renameUsage': 'usage: /rename <title>',
        'cmd.unknown': 'unknown command: {name}',
        'cmd.renamedTo': '· renamed to {title}',
        'row.more': 'collapsed',
        'row.expand': 'expand',
        'row.copy': 'copy',
        'row.thinking': 'thinking',
        'todo.title': 'todos',
        'todo.items': 'items',
        'job.title': 'background job',
        'job.running': 'running',
        'job.done': 'done',
        'job.failed': 'failed',
        'job.body': 'job output',
        'turn.failed': 'turn failed',
        'turn.interrupted': 'interrupted',
        'row.failHint': 'failed — press Ctrl+O to expand the full output',
        'row.openFile': 'open this file in the right panel',
        'row.rows': 'rows',
        'row.rowsFolded': 'rows (collapsed)',
        'row.copied': 'copied',
        'code.label': 'code',
        'code.wrap': 'wrap',
        'code.unwrap': 'unwrap',
        'code.footnotes': 'footnotes',
        'row.toolTook': 'took',
        'row.elapsed': 'took',
        'row.less': 'collapse',
        'hud.turns': 'turns',
        'hud.tokens': 'tok',
        'hud.cache': 'cache',
        'hud.plan': 'plan',
        'hud.effort': 'effort',
        'hud.steps': 'steps',
        'panel.pick': 'Pick a session',
        'panel.sessions': 'sessions',
        'panel.filter': 'filter by title or path',
        'input.queued': 'queued',
        'input.hostQueue': 'host queue',
        'input.queueDeleteTitle': 'delete this queued message',
        'input.steered': 'steered into the current turn',
        'input.steerFallback': 'interrupted the current turn and sent this',
        'input.mergedSent': 'sent {count} queued messages together',
        'input.sendFailed': 'send failed',
        'input.sendNow': 'send now',
        'input.expand': 'expand',
        'input.collapse': 'collapse',
        'input.sendAfterPrev': 'wait for the previous message',
        'input.queuedItem': 'queued message',
        'input.sendNowHint': 'send the queued message immediately',
        'input.sentNow': 'queued message sent',
        'input.stashed': 'draft stashed:',
        'input.restored': 'draft restored',
        'input.stashEmpty': 'nothing stashed',
        'input.image': 'image attached',
        'input.imageMissing': 'image not saved — paste it again',
        'input.removeImage': 'remove this image',
        'history.imageCount': '{count} images',
        'row.imageCount': '[{count} images]',
        'panel.workspaces': 'workspaces',
        'panel.noSessions': 'No sessions yet. Start one from the Conversation.',
        'panel.empty': 'No history in this window.',
        'flow.toBottom': '↓',
        'flow.newMessages': '↓ new messages',
        'panel.emptyHint': 'Type a message, or / for commands · Ctrl+R searches history · Tab completes',
        'panel.placeholder': 'Message, or /command — Enter sends, Shift+Enter or \\+Enter breaks',
        'overlay.history': 'reverse search · Ctrl+R',
        'overlay.historyKeys': 'Enter fills the input · ↑↓ select · Ctrl-Y copy · Esc cancel',
        'overlay.search': 'type to filter history',
        'overlay.searching': 'searching other sessions…',
        'overlay.model': 'model',
        'overlay.modelHint': 'Opt+P',
        'overlay.permissionHint': 'Shift+Tab',
        'overlay.modelFoot': '\u2191\u2193 model \u00B7 \u2190\u2192 effort \u00B7 Enter confirm \u00B7 Esc close',
        'overlay.effort': 'effort',
        'overlay.effortDefault': 'Default',
        'overlay.effortLower': 'lower reasoning effort',
        'overlay.effortRaise': 'raise reasoning effort',
        'overlay.modelNow': 'current:',
        'overlay.modelPick': 'no model in the catalogue',
        'shortcut.history': 'CLI: search prompt history',
        'shortcut.model': 'CLI: show the current model',
        'shortcut.mode': 'CLI: cycle native, cards and log',
        'mode.toCards': 'cards',
        'mode.toLog': 'log',
        'overlay.commands': 'commands · /',
        'overlay.files': 'files · @',
        'overlay.todos': 'todos · Ctrl+T',
        'overlay.turns': 'turns · Ctrl+G',
        'overlay.preview': 'file preview',
        'preview.lines': 'lines',
        'preview.failed': 'cannot preview',
        'preview.directory': 'that path is a directory',
        'preview.close': 'close',
        'preview.rightbarNotice': 'opened {name} in the native right sidebar — click CLI in the sidebar to return',
        'preview.outsideCwd': 'invalid path, cannot open in the native right sidebar: {name}',
        'preview.rightbarUnavailable': 'the host right sidebar is not available in this build',
        'overlay.crossSession': 'other sessions',
        'overlay.thisSession': 'this session',
        'overlay.openedFrom': 'opened',
        'overlay.more': 'more · ↑↓ to browse',
        'overlay.noMatch': 'no match',
        'overlay.noFiles': 'no directories here',
        'overlay.turn': 'turn',
        'overlay.noTurns': 'no turns in this window',
        'overlay.noTodos': 'no todo list in this window',
        'overlay.hostCmds': 'host commands',
        'overlay.fromHost': 'host',
        'overlay.skills': 'skills',
        'skill.prefix': '使用技能 ',
        'overlay.rewind': 'branch from a message · /rewind',
        'cmd.status': 'session status',
        'cmd.rightPanelNote': 'per-session — switch the conversation to this session to preview its files',
        'cmd.rename': 'rename the session',
        'cmd.resume': 'switch session',
        'cmd.rewind': 'branch from a message',
        'cmd.help': 'list commands',
        'cmd.clear': 'clear the view',
        'cmd.compact': 'compact the context',
        'cmd.cost': 'token usage of this session',
        'cmd.doctor': 'check the panel wiring',
        'cmd.init': 'draft a project brief prompt',
        'cmd.new': 'start a new conversation here',
        'cmd.fixedViewNoSwitch': 'this view follows the conversation; open the sidebar CLI panel to switch sessions',
        'cmd.export': 'copy the visible transcript',
        'cmd.vim': 'toggle vim keys (Esc · hjkl · x · i/a)',
        'cmd.jobs': 'probe host projections for jobs and agents',
        'cmd.probe': 'list session methods and snapshot keys',
        'cmd.shell': 'local shell for !command (status / on / off)',
        'shell.statusOn': 'shell: enabled',
        'shell.statusOff': 'shell: disabled',
        'shell.enableWarn': 'Local shell enabled: a !command runs directly on this machine. Its output stays out of the conversation context.',
        'shell.disabled': 'shell is off — type /shell on to enable it',
        'shell.running': 'running…',
        'shell.exit': 'exit {code} · {ms}ms',
        'shell.interrupted': 'interrupted',
        'shell.failed': 'the command could not be started',
        'shell.truncated': '(output truncated)',
        'shell.more': '… +{count} lines',
        'shell.usage': 'usage: /shell [status|on|off]',
        'shell.switchFailed': 'shell switch failed: {message}',
        'shell.streamLost': 'the output stream closed unexpectedly',
        'help.bang': '!command  run a command in the local shell (/shell on)',
        'row.shell': 'shell',
        'cmd.noJobs': 'the host exposes none of: jobs, tasks, subagents, plan',
        'cmd.vimOn': 'vim keys on — Esc for normal mode',
        'cmd.vimOff': 'vim keys off',
        'cmd.exported': 'transcript copied',
        'cmd.exportFailed': 'clipboard is not available',
        'cmd.nothingToExport': 'nothing to export',
        'cmd.noUsage': 'no usage projection on this session',
        'cmd.initPrompt': 'Write an AGENTS.md for this project: overview, layout, commands, conventions.',
        'cmd.cleared': 'view cleared',
        'cmd.clearedHost': 'cleared by the Host',
        'open.hint': 'opened in the right column — it is per-session, so switch the conversation to this session if it looks empty',
        'cmd.noCompact': 'no /compact command on the Host',
        'cmd.compacted': 'context compaction requested',
        'overlay.noRewind': 'no user message in the loaded window.',
        'rewind.failed': 'the fork returned no session id',
        'rewind.done': 'branched from #{seq}',
        'help.tail': 'any other /line goes to the Host command registry.',
        'help.keys': 'keys:',
        'help.keysList': 'Ctrl+R history (Ctrl+S cycles the scope) · Ctrl+O expand all · Ctrl+T todos · Ctrl+G turns · Ctrl+L clear view · Ctrl+S stash · Alt+P model · Esc Esc cancels a running turn or clears an idle draft · ? key sheet · Tab complete',
        'help.text': '/status  /rename <title>  /resume  /rewind  /help\nany other /line runs a Host command.',
        'composer.attach': 'Add files or paste',
        'composer.permission': 'Access mode',
        'composer.model': 'Model',
        'composer.current': 'current',
        'composer.turns': '{turns} turns',
        'composer.steps': '{steps} steps',
        'composer.cacheHit': 'cache hit',
        'composer.usageHint': 'Token usage of this session',
        'composer.contextHint': 'Context window occupancy',
        'composer.tpsEstimate': 'Estimated from this step\'s decode window',
        'perm.readOnly': 'Read Only',
        'perm.workspaceWrite': 'Workspace Write',
        'perm.fullAccess': 'Full access',
        'perm.auto': 'Auto review',
        'perm.custom': 'Custom',
        'perm.hint': 'Switches this session through the Host /permission command',
        'perm.switched': 'permission: {name}',
        'perm.unavailable': 'this host exposed no permission command',
        'perm.confirmFull': 'Enable full access for this session?',
        'overlay.permission': 'access mode',
        'native.think': 'Think',
        'native.thinking': 'thinking',
        'native.chars': 'chars',
        'native.output': 'output',
        'native.outputNow': 'outputting…',
        'native.lines': 'lines',
        'native.thinkingNow': 'thinking…',
        'native.diff': 'diff',
        'native.edit': 'edit',
        'tool.title.bash': 'Run command',
        'tool.title.read': 'Read',
        'tool.title.readImage': 'Read image',
        'tool.title.write': 'Write',
        'tool.title.edit': 'Edit',
        'tool.title.grep': 'Search file contents',
        'tool.title.glob': 'Find files',
        'tool.title.webFetch': 'Web fetch',
        'tool.title.webSearch': 'Web search',
        'tool.title.subagent': 'Create subagent',
        'tool.title.subagentFork': 'Fork subagent',
        'tool.title.todo': 'Update to-do list',
        'tool.title.sendMessage': 'Send message',
        'tool.title.jobOutput': 'Read job output',
        'tool.title.generic': 'Tool call',
        'tool.status.started': 'started',
        'tool.status.done': 'done',
        'tool.status.failed': 'failed',
        'tool.elapsed': 'elapsed',
        'tool.result': 'Result',
        'tool.view': 'View',
        'tool.viewHint': 'show the full tool result',
        'tool.field.command': 'command',
        'tool.field.workdir': 'directory',
        'tool.field.description': 'description',
        'tool.field.file': 'file',
        'tool.field.offset': 'offset',
        'tool.field.limit': 'limit',
        'tool.field.lines': 'lines',
        'tool.field.added': 'added',
        'tool.field.removed': 'removed',
        'tool.field.pattern': 'pattern',
        'tool.field.path': 'path',
        'tool.field.include': 'include',
        'tool.field.url': 'url',
        'tool.field.query': 'query',
        'tool.field.name': 'name',
        'tool.field.id': 'id',
        'tool.field.task': 'Task content',
        'tool.field.progress': 'progress',
        'tool.field.todos': 'Items',
        'tool.field.agent': 'agent',
        'tool.field.message': 'message',
        'tool.field.jobId': 'job id',

        'overlay.status': 'status · /status',
        'overlay.keys': 'shortcuts · ?',
        'overlay.keysFoot': 'Esc or ? closes this sheet',
        'scope.anywhere': 'everywhere',
        'scope.session': 'session',
        'scope.project': 'project',
        'status.session': 'session',
        'status.sessionId': 'session id',
        'status.title': 'title',
        'status.cwd': 'cwd',
        'status.running': 'running',
        'status.runningNow': 'running',
        'status.idle': 'idle',
        'status.events': 'events',
        'status.model': 'model',
        'status.modelNow': 'model',
        'status.context': 'context',
        'status.input': 'input',
        'status.output': 'output',
        'status.cacheRead': 'cache read',
        'status.cacheWrite': 'cache write',
        'status.total': 'total',
        'status.window': 'window',
        'status.pressure': 'pressure',
        'status.percent': 'percent',
        'status.system': 'system prompt',
        'status.tools': 'tool schemas',
        'status.messages': 'messages',
        'status.effort': 'effort',
        'status.defaultEffort': 'default',
        'status.active': 'active',
        'status.inactive': 'inactive',
        'status.pending': 'pending',
        'status.version': 'version',
        'status.pluginVersion': 'plugin',
        'status.hostVersion': 'host app',
        'status.limits': 'limits',
        'status.notExposed': 'not exposed by the host',
        'status.limit.rightPanel': 'right panel is per-session; paths preview inside the panel',
        'status.limit.permission': 'Shift+Tab permission cycle: the host exposes no write path',
        'status.limit.rewind': 'file-level rewind: no file snapshots, /rewind forks the session only',
        'help.group.session': 'session',
        'help.group.display': 'display',
        'help.group.input': 'input',
        'help.group.diag': 'diagnostics',
        'help.group.other': 'other',
        'help.group.missing': 'not implemented',
        'cmd.branch': 'branch at the end of this conversation',
        'cmd.usage': 'cost and usage summary',
        'cmd.context': 'what fills the context',
        'cmd.plan': 'show the current plan',
        'cmd.diff': 'list the edits of this session',
        'cmd.copy': 'copy the last reply (/copy 2 for the one before)',
        'cmd.model': 'open the model picker',
        'cmd.effort': 'show the model effort options',
        'cmd.focus': 'toggle the focus view',
        'cmd.noCost': 'cost: the host exposes no billing projection',
        'cmd.noContext': 'the host exposes no context projection',
        'cmd.noPlan': 'no plan right now',
        'cmd.noDiff': 'no edit tool call in this window',
        'cmd.diffHeader': '{count} edit(s) in this session',
        'cmd.noCopy': 'no assistant reply to copy',
        'cmd.copyDone': 'copied reply #{index}',
        'cmd.copyOutOfRange': 'only {count} replies in this window',
        'cmd.effortUnavailable': 'the host does not expose effort options for this model',
        'cmd.branchDone': "Branched session. You're now in the new one ({id}). Back to the original: /resume {old}",
        'cmd.branchFailed': 'this runtime exposes no session fork',
        'cmd.branchRenameFailed': 'branched, but the title rename was refused',
        'cmd.focusOn': 'focus view on — tools and thinking hidden',
        'cmd.focusOff': 'focus view off',
      },
      zh: {
        'panel.label': 'CLI',
        'sidebar.currentProject': '当前项目 · {title}',
        'sidebar.pinned': '置顶',
        'sidebar.archived': '归档 · {n}',
        'sidebar.empty': '没有会话',
        'sidebar.untitled': '未命名',
        'sidebar.rename': '重命名',
        'sidebar.pin': '置顶',
        'sidebar.unpin': '取消置顶',
        'sidebar.archive': '归档',
        'sidebar.unarchive': '恢复',
        'sidebar.crossGroup': '跨项目拖拽不支持：宿主没有移动会话的接口',
        'sidebar.archivedNotOpenable': '归档会话不可打开，请先恢复',
        'sidebar.archiveFailed': '归档失败：{message}',
        'sidebar.restoreFailed': '恢复失败：{message}',
        'sidebar.pinFailed': '置顶失败：{message}',
        'sidebar.unpinFailed': '取消置顶失败：{message}',
        'sidebar.renameFailed': '重命名失败：{message}',
        'sidebar.moveFailed': '排序失败：{message}',
        'sidebar.openFailed': '打开失败：{message}',
        'sidebar.time.now': '刚刚',
        'sidebar.time.minutes': '{n} 分钟前',
        'sidebar.time.days': '{n} 天前',
        'sidebar.running': '运行中',
        'sidebar.menu': '会话操作',
        'sidebar.archivedToggle': '展开归档会话',
        'sidebar.row': '会话 {name}',
        'cmd.sidebar': '侧栏会话列表：cli / host',
        'cmd.sidebarUsage': '用法：/sidebar [cli|host]',
        'cmd.sidebarStatus': '侧栏：{mode}（cli = 本插件三层列表，host = 宿主原生列表）',
        'cmd.sidebarCli': '侧栏已切换为 CLI 列表',
        'cmd.sidebarHost': '侧栏已恢复宿主原生列表',
        'cmd.sidebarUnavailable': '侧栏槽位不可用，保持宿主原生列表',
        'panel.bar': '{title}',
        'panel.switch': '切换会话',
        'panel.new': '新建',
        'panel.notReady': '会话仍在打开，草稿已保留，稍后再按 Enter',
        'panel.split': '把当前会话拆到新窗格',
        'overlay.crossSession': '其他会话',
        'overlay.thisSession': '本会话',
        'overlay.openedFrom': '来自',
        'panel.direction': '在并排与上下叠放之间切换',
        'panel.addSession': '把会话加入这一格',
        'panel.splitCapped': '最多 3 行 × 3 列（9 个窗格），本次拖放已拒绝',
        'chrome.more': '更多操作',
        'cmd.home': '切换 home（conversation|panel）',
        'cmd.settings': '打开设置',
        'settings.title': '设置',
        'settings.button': '设置',
        'settings.close': '关闭设置',
        'settings.opened': '设置已打开',
        'settings.unavailable': '设置不可用',
        'settings.on': '开',
        'settings.off': '关',
        'settings.keys': '↑↓ 选择 · ←→ 调整 · Esc 返回',
        'settings.reset': '重置为默认',
        'settings.copy': '复制 JSON',
        'settings.copied': '已复制',
        'settings.applyNew': '下次新建生效',
        'settings.applyInstant': '立即生效',
        'settings.group.layout': '布局',
        'settings.group.caps': '上限',
        'settings.group.input': '输入',
        'settings.group.session': '会话',
        'settings.columns': '列数',
        'settings.rows': '行数',
        'settings.panes': '窗格数',
        'settings.paneTabs': '单格会话数',
        'settings.totalTabs': '会话总数',
        'settings.showStats': '状态行',
        'settings.showThumbs': '缩略图',
        'settings.enterBehavior': 'Enter 行为',
        'settings.enterSend': '发送',
        'settings.enterNewline': '换行',
        'settings.permission': '权限',
        'settings.model': '模型',
        'settings.mode': '输出模式',
        'settings.columnsHint': '新建布局的列数上限',
        'settings.rowsHint': '新建布局的行数上限',
        'settings.panesHint': '新建布局的窗格上限',
        'settings.paneTabsHint': '每个窗格的会话上限',
        'settings.totalTabsHint': '整个 CLI 的会话上限',
        'settings.showStatsHint': '显示状态行',
        'settings.showThumbsHint': '显示附件缩略图',
        'settings.enterBehaviorHint': 'Enter 发送或插入换行',
        'settings.composerStyle': '输入框布局',
        'settings.composerStyleHint': 'v1 为经典外观；统计仍使用宿主控件',
        'settings.composerV1': 'v1 经典',
        'settings.composerV2': 'v2 当前',
        'settings.escBack': 'Esc 返回',
        'run.agents': '个子智能体',
        'run.jobs': '个任务',
        'run.job': '后台任务',
        'run.shell': 'shell 命令',
        'run.title': '运行中的工作',
        'run.empty': '没有正在运行的子智能体',
        'run.header': '子智能体',
        'run.close': '关闭',
        'run.running': '进行中',
        'run.done': '已完成',
        'run.idle': '空闲',
        'run.foot': 'Esc 关闭 · ⌘/Ctrl+点击在原生视图打开',
        'settings.termKeys': '↑↓ 选择  ←→ 调整  Enter 打开  Esc 返回',
        'settings.searchPlaceholder': '搜索设置…',
        'settings.clamped': '已按上限 {value} 生效',
        'cmd.homeStatus': 'home：{mode}（默认 panel；切换后需刷新生效）',
        'cmd.homeSet': 'home 已设为 {mode}，刷新后生效',
        'cmd.homeUsage': '用法：/home conversation|panel',
        'chrome.rightbar': '右栏',
        'chrome.rightbarFailed': '右栏打开失败',
        'chrome.rightbarHandover': '右侧栏需要离开 CLI 面板，正在切到宿主视图…',
        'chrome.rightbarNoSession': '先打开一个会话再用右栏',
        'panel.paneTabsCapped': '每个窗格最多 5 个会话，换个窗格开，或先关掉一个',
        'panel.tabsCapped': '会话总数已达 20 个上限，先关掉一些会话再开新的',
        'panel.pickSession': '＋ 选择一个会话',
        'panel.modeHint': '切换该会话的原生/卡片/日志显示',
        'panel.embedFailed': '宿主会话视图不可用 — 已回落到内置 native 渲染',
        'mode.log': '日志',
        'mode.cards': '卡片',
        'mode.native': '原生',
        'panel.newHint': '先选工作区，再点该组的 + 新建会话',
        'panel.pasteLost': '草稿里的粘贴内容已不在内存，请重新粘贴一次',
        'panel.queued': '会话正在打开，消息会在就绪后自动发送',
        'panel.pickHint': '在工作区标题上点 + 即可在该目录新建。',
        'panel.shellViaAgent': '面板内没有 shell，命令已转交给 agent 执行',
        'panel.shellPrompt': '用 bash 工具执行这条命令，只回显原始输出：',
        'panel.defaultWorkspace': '默认工作区',
        'panel.close': '关闭',
        'panel.crashed': 'CLI 面板崩溃',
        'panel.retainFailed': '会话绑定失败：{message}',
        'panel.openFailed': '打开失败：{message}',
        'panel.createUnavailable': '会话创建接口不可用',
        'panel.createNoId': '会话创建未返回 id',
        'panel.modelCatalogUnavailable': '模型目录不可用',
        'row.image': '张图片',
        'row.images': '张图片',
        'image.broken': '图片无法加载',
        'row.interrupted': '已中断',
        'row.turnEnded': '第 {turn} 回合结束：{reason}',
        'row.retrying': '正在重试模型请求',
        'row.compacted': '上下文已压缩',
        'row.html': 'HTML',
        'row.open': '打开',
        'row.htmlPreview': 'HTML 预览',
        'cmd.copyUsage': '用法：/copy [n]',
        'cmd.renameUsage': '用法：/rename <标题>',
        'cmd.unknown': '未知命令：{name}',
        'cmd.renamedTo': '· 已重命名为 {title}',
        'row.more': '已折叠',
        'row.expand': '展开',
        'row.copy': '复制',
        'row.thinking': '思考',
        'todo.title': '待办',
        'todo.items': '项',
        'job.title': '后台任务',
        'job.running': '已运行',
        'job.done': '完成',
        'job.failed': '失败',
        'job.body': '任务正文',
        'turn.failed': '回合失败',
        'turn.interrupted': '已中断',
        'row.failHint': '执行失败 — 按 Ctrl+O 展开完整输出',
        'row.openFile': '在右栏打开该文件',
        'row.rows': '行',
        'row.rowsFolded': '行（已折叠）',
        'row.copied': '已复制',
        'code.label': '代码',
        'code.wrap': '折行',
        'code.unwrap': '取消折行',
        'code.footnotes': '脚注',
        'row.toolTook': '耗时',
        'row.elapsed': '耗时',
        'row.less': '收起',
        'hud.turns': '轮',
        'hud.steps': '步',
        'hud.cache': '缓存',
        'hud.plan': '计划中',
        'hud.effort': '深度',
        'hud.tokens': 'tok',
        'panel.pick': '选择一个会话',
        'panel.sessions': '个会话',
        'panel.filter': '按标题或路径过滤',
        'input.image': '已附图片',
        'input.imageMissing': '图片未保存，请重新粘贴',
        'input.removeImage': '移除这张图片',
        'history.imageCount': '{count} 张图片',
        'row.imageCount': '[图片 {count} 张]',
        'input.queued': '排队中',
        'input.hostQueue': '宿主队列',
        'input.queueDeleteTitle': '删除这条排队消息',
        'input.steered': '已插送到当前回合',
        'input.steerFallback': '已中断当前回合，并发出这条',
        'input.mergedSent': '已合并发出 {count} 条排队消息',
        'input.sendFailed': '发送失败',
        'input.sendNow': '立即发送',
        'input.expand': '展开',
        'input.collapse': '收起',
        'input.sendAfterPrev': '需等前一条发出',
        'input.queuedItem': '排队消息',
        'input.sendNowHint': '立即提交排队消息',
        'input.sentNow': '排队消息已发出',
        'input.stashed': '已暂存：',
        'input.restored': '已恢复暂存',
        'input.stashEmpty': '没有暂存内容',
        'panel.workspaces': '个工作区',
        'panel.noSessions': '还没有会话，请先在对话里新建一个。',
        'panel.empty': '当前窗口没有历史记录。',
        'flow.toBottom': '↓',
        'flow.newMessages': '↓ 新消息',
        'panel.emptyHint': '直接输入消息，或按 / 打开命令 · Ctrl+R 搜历史 · Tab 补全',
        'panel.placeholder': '输入消息或 /命令 — Enter 发送，Shift+Enter 或 \\+Enter 换行',
        'overlay.history': '反向搜索历史 · Ctrl+R',
        'overlay.historyKeys': 'Enter 回填输入框 · ↑↓ 选择 · Ctrl-Y 复制 · Esc 取消',
        'overlay.search': '输入以过滤历史',
        'overlay.searching': '正在搜索其他会话…',
        'overlay.model': '模型',
        'overlay.modelHint': '⌥P',
        'overlay.permissionHint': '⇧Tab',
        'overlay.modelFoot': '↑↓ 模型 · ←→ 强度 · Enter 确认 · Esc 关闭',
        'overlay.effort': '思考强度',
        'overlay.effortDefault': '默认',
        'overlay.effortLower': '降低思考强度',
        'overlay.effortRaise': '提高思考强度',
        'overlay.modelNow': '当前：',
        'overlay.modelPick': '目录里没有可用模型',
        'shortcut.history': 'CLI：搜索历史输入',
        'shortcut.model': 'CLI：查看当前模型',
        'shortcut.mode': 'CLI：循环切换 native / cards / log',
        'mode.toCards': '卡片',
        'mode.toLog': '日志',
        'overlay.commands': '命令 · /',
        'overlay.files': '文件 · @',
        'overlay.todos': '待办 · Ctrl+T',
        'overlay.turns': '回合 · Ctrl+G',
        'overlay.preview': '文件预览',
        'preview.lines': '行',
        'preview.failed': '无法预览',
        'preview.directory': '该路径是目录，不是文件',
        'preview.close': '关闭',
        'preview.rightbarNotice': '已在原生右栏打开 {name}，点侧栏 CLI 可回到面板',
        'preview.outsideCwd': '路径无效，无法在右栏打开：{name}',
        'preview.rightbarUnavailable': '当前构建没有可用的宿主右栏',
        'overlay.more': '条更早 · ↑↓ 浏览',
        'overlay.noMatch': '没有匹配',
        'overlay.noFiles': '这里没有子目录',
        'overlay.turn': '第',
        'overlay.noTurns': '当前窗口没有回合',
        'overlay.noTodos': '当前窗口没有待办',
        'overlay.hostCmds': '宿主命令',
        'overlay.fromHost': '宿主',
        'overlay.skills': '技能',
        'skill.prefix': '使用技能 ',
        'overlay.rewind': '从某条消息分叉 · /rewind',
        'cmd.status': '会话状态',
        'cmd.rightPanelNote': '按会话隔离 — 要看文件请把对话切到本会话',
        'cmd.rename': '重命名会话',
        'cmd.resume': '切换会话',
        'cmd.rewind': '从某条消息分叉',
        'cmd.help': '命令列表',
        'cmd.clear': '清空视图',
        'cmd.compact': '压缩上下文',
        'cmd.cost': '本会话 token 用量',
        'cmd.doctor': '检查面板接线',
        'cmd.init': '起草项目说明提示词',
        'cmd.new': '在当前目录新建会话',
        'cmd.fixedViewNoSwitch': '此视图跟随当前对话；要切换会话请打开侧边栏的 CLI 面板',
        'cmd.export': '复制当前可见的对话',
        'cmd.vim': '切换 vim 键位（Esc · hjkl · x · i/a）',
        'cmd.jobs': '探测宿主的后台任务/子代理投影',
        'cmd.probe': '列出会话方法与快照字段',
        'cmd.shell': '本地 shell 开关（status / on / off），配 !命令 使用',
        'shell.statusOn': 'shell：已启用',
        'shell.statusOff': 'shell：未启用',
        'shell.enableWarn': '已启用本地 shell：输入 !命令 将直接在你的机器上执行，输出不进对话上下文',
        'shell.disabled': 'shell 未启用，输入 /shell on 开启',
        'shell.running': '运行中…',
        'shell.exit': '退出码 {code} · {ms}ms',
        'shell.interrupted': '已中断',
        'shell.failed': '命令未能启动',
        'shell.truncated': '（输出已截断）',
        'shell.more': '… 另有 {count} 行',
        'shell.usage': '用法：/shell [status|on|off]',
        'shell.switchFailed': 'shell 切换失败：{message}',
        'shell.streamLost': '输出流异常断开',
        'help.bang': '!命令  在本地 shell 里执行（/shell on 开启）',
        'row.shell': 'shell',
        'cmd.noJobs': '宿主未暴露 jobs / tasks / subagents / plan 中的任何一项',
        'cmd.vimOn': 'vim 键位已开启 — Esc 进入普通模式',
        'cmd.vimOff': 'vim 键位已关闭',
        'cmd.exported': '对话已复制',
        'cmd.exportFailed': '剪贴板不可用，没有复制',
        'cmd.nothingToExport': '没有可导出的内容',
        'cmd.noUsage': '该会话没有用量投影',
        'cmd.initPrompt': '为本项目编写 AGENTS.md：概述、目录结构、常用命令、编码约定。',
        'cmd.cleared': '视图已清空',
        'cmd.clearedHost': '已由 Host 清空',
        'open.hint': '已在右栏打开；右栏按会话隔离，若为空请先在对话中切到该会话',
        'cmd.noCompact': 'Host 未提供 /compact',
        'cmd.compacted': '已请求压缩上下文',
        'overlay.noRewind': '当前窗口内没有用户消息。',
        'rewind.failed': '分叉没有返回会话 id',
        'rewind.done': '已从 #{seq} 分叉',
        'help.tail': '其他 / 开头的内容会交给 Host 命令表。',
        'help.keys': '快捷键：',
        'help.keysList': 'Ctrl+R 历史（Ctrl+S 切换范围） · Ctrl+O 全部展开 · Ctrl+T 待办 · Ctrl+G 回合 · Ctrl+L 清屏 · Ctrl+S 暂存 · Alt+P 模型 · Esc Esc 中断（空闲时清草稿） · ? 快捷键表 · Tab 补全',
        'help.text': '/status  /rename <标题>  /resume  /rewind  /help\n其他 /开头的内容交给 Host 命令。',
        'composer.attach': '添加文件或粘贴',
        'composer.permission': '访问模式',
        'composer.model': '模型',
        'composer.current': '当前',
        'composer.turns': '{turns} 轮',
        'composer.steps': '{steps} 步',
        'composer.cacheHit': '缓存命中',
        'composer.usageHint': '本会话累计 token 用量',
        'composer.contextHint': '上下文窗口占用',
        'composer.tpsEstimate': '按本步解码窗口估算',
        'perm.readOnly': '仅可查看',
        'perm.workspaceWrite': '工作区内修改',
        'perm.fullAccess': '完全权限',
        'perm.auto': '自动审查',
        'perm.custom': '自定义',
        'perm.hint': '通过宿主 /permission 命令切换本会话',
        'perm.switched': '权限：{name}',
        'perm.unavailable': '该宿主未提供权限命令',
        'perm.confirmFull': '为本会话启用完全权限？',
        'overlay.permission': '访问模式',
        'native.think': '思考',
        'native.thinking': '思考',
        'native.chars': '字',
        'native.output': '输出',
        'native.outputNow': '输出中…',
        'native.lines': '行',
        'native.thinkingNow': '思考中…',
        'native.diff': '改动',
        'native.edit': '编辑',
        'tool.title.bash': '运行命令',
        'tool.title.read': '读取',
        'tool.title.readImage': '读取图片',
        'tool.title.write': '写入',
        'tool.title.edit': '编辑',
        'tool.title.grep': '搜索文件内容',
        'tool.title.glob': '查找文件',
        'tool.title.webFetch': '网页获取',
        'tool.title.webSearch': '网页搜索',
        'tool.title.subagent': '创建子智能体',
        'tool.title.subagentFork': '派生子智能体',
        'tool.title.todo': '更新待办列表',
        'tool.title.sendMessage': '发送消息',
        'tool.title.jobOutput': '读取任务输出',
        'tool.title.generic': '工具调用',
        'tool.status.started': '已启动',
        'tool.status.done': '已完成',
        'tool.status.failed': '失败',
        'tool.elapsed': '用时',
        'tool.result': '调用结果',
        'tool.view': '查看',
        'tool.viewHint': '查看完整工具结果',
        'tool.field.command': '命令',
        'tool.field.workdir': '目录',
        'tool.field.description': '描述',
        'tool.field.file': '文件',
        'tool.field.offset': '起行',
        'tool.field.limit': '行数',
        'tool.field.lines': '行数',
        'tool.field.added': '新增',
        'tool.field.removed': '删除',
        'tool.field.pattern': '模式',
        'tool.field.path': '路径',
        'tool.field.include': '范围',
        'tool.field.url': '地址',
        'tool.field.query': '查询',
        'tool.field.name': '名称',
        'tool.field.id': 'ID',
        'tool.field.task': '任务内容',
        'tool.field.progress': '进度',
        'tool.field.todos': '条目',
        'tool.field.agent': '智能体',
        'tool.field.message': '消息',
        'tool.field.jobId': '任务 ID',

        'overlay.status': '状态 · /status',
        'overlay.keys': '快捷键 · ?',
        'overlay.keysFoot': 'Esc 或 ? 关闭本表',
        'scope.anywhere': '所有会话',
        'scope.session': '本会话',
        'scope.project': '本项目',
        'status.session': '会话',
        'status.sessionId': '会话 id',
        'status.title': '标题',
        'status.cwd': '目录',
        'status.running': '运行状态',
        'status.runningNow': '运行中',
        'status.idle': '空闲',
        'status.events': '事件',
        'status.model': '模型',
        'status.modelNow': '模型',
        'status.context': '上下文',
        'status.input': '输入',
        'status.output': '输出',
        'status.cacheRead': '缓存读',
        'status.cacheWrite': '缓存写',
        'status.total': '合计',
        'status.window': '窗口',
        'status.pressure': '占用',
        'status.percent': '占比',
        'status.system': '系统提示',
        'status.tools': '工具声明',
        'status.messages': '消息',
        'status.effort': '深度',
        'status.defaultEffort': '默认',
        'status.active': '进行中',
        'status.inactive': '未启用',
        'status.pending': '待生效',
        'status.version': '版本',
        'status.pluginVersion': '插件',
        'status.hostVersion': '宿主应用',
        'status.limits': '限制',
        'status.notExposed': '宿主未暴露',
        'status.limit.rightPanel': '右栏按会话隔离，路径只在面板内预览',
        'status.limit.permission': 'Shift+Tab 权限轮换：宿主未暴露写接口',
        'status.limit.rewind': '文件级回滚：无文件快照，/rewind 只分叉会话',
        'help.group.session': '会话',
        'help.group.display': '显示',
        'help.group.input': '输入',
        'help.group.diag': '诊断',
        'help.group.other': '其他',
        'help.group.missing': '未实现',
        'cmd.branch': '在当前位置分叉会话',
        'cmd.usage': '成本与用量汇总',
        'cmd.context': '上下文占用明细',
        'cmd.plan': '查看当前计划',
        'cmd.diff': '列出本次会话的改动',
        'cmd.copy': '复制最后一条回复（/copy 2 为前一条）',
        'cmd.model': '打开模型选择',
        'cmd.effort': '查看模型 effort 选项',
        'cmd.focus': '切换聚焦视图',
        'cmd.noCost': '成本：宿主未暴露计费投影',
        'cmd.noContext': '宿主未暴露上下文投影',
        'cmd.noPlan': '当前没有计划',
        'cmd.noDiff': '当前窗口没有编辑类工具改动',
        'cmd.diffHeader': '本次会话共 {count} 处改动',
        'cmd.noCopy': '没有可复制的助手回复',
        'cmd.copyDone': '已复制第 {index} 条回复',
        'cmd.copyOutOfRange': '当前窗口只有 {count} 条回复',
        'cmd.effortUnavailable': '宿主未暴露该模型的 effort 选项',
        'cmd.branchDone': '已分叉会话。你现在在新会话（{id}）。返回原会话：/resume {old}',
        'cmd.branchFailed': '该运行时没有 sessions.fork',
        'cmd.branchRenameFailed': '已分叉，但标题重命名被拒',
        'cmd.focusOn': '聚焦视图已开启 — 隐藏工具与思考',
        'cmd.focusOff': '聚焦视图已关闭',
      },
    }

    function nodeLabelOf(node) {
      if (!node || typeof node !== 'object') return '—'
      const tag = String(node.tagName || node.nodeName || '?')
      let cls = ''
      try {
        cls = typeof node.className === 'string'
          ? node.className
          : node.className && typeof node.className.baseVal === 'string' ? node.className.baseVal : ''
      } catch { cls = '' }
      const clean = String(cls).trim().replace(/\s+/g, '.')
      return `${tag}${clean ? `.${clean}` : ''}`.slice(0, 100)
    }

    /** Install once, before any panel listener, so every key is visible in /status. */
    function installKeyDiagnostics() {
      if (KEY_DIAG.installed) return
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
      const record = event => {
        const combo = fallbackShortcutOf(event)
        if (combo !== '') LAST_KEYDOWN.set(combo, Date.now())
        const active = typeof document !== 'undefined' && document ? document.activeElement : null
        const entry = {
          code: String(event.code || ''),
          key: String(event.key || ''),
          ctrl: event.ctrlKey === true,
          alt: event.altKey === true,
          meta: event.metaKey === true,
          shift: event.shiftKey === true,
          target: nodeLabelOf(event.target),
          active: nodeLabelOf(active),
          handled: false,
          panelId: null,
          time: Date.now(),
        }
        KEY_EVENTS.push(entry)
        while (KEY_EVENTS.length > 20) KEY_EVENTS.shift()
        try { event.__dshCliKeyDiag = entry } catch { /* frozen event */ }
      }
      window.addEventListener('keydown', record, true)
      KEY_DIAG.installed = true
    }

    function apply(ctx) {
      // One line per apply, so a reader can tell which renderer is live.
      console.info(`[dsh-cli-panel] host markdown: ${HOST_UI === null ? 'fallback' : 'on'}`)
      console.info(`[dsh-cli-panel] native embed: ${embedRequested() ? 'host view' : 'renderNative (switch off)'}`)
      migrateStorage()
      installKeyDiagnostics()
      const locale = serviceOf(ctx, 'locale')
      let translate = key => key
      if (locale) {
        try {
          for (const [id, dict] of Object.entries(DICTIONARIES)) locale.register(NS, id, dict)
        } catch {
          // Older locale services may reject an unknown locale id.
        }
        try {
          translate = locale.bind(NS)
        } catch {
          // Keep the key fallback.
        }
      }
      const t = (key, params) => {
        const raw = translate(key)
        if (typeof raw !== 'string') return key
        if (!params) return raw
        return raw.replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole))
      }

      const CliPanel = createPanel(ctx, t)

      // ------------------------------------------- optional sidebar session list
      // Off unless localStorage['dsh-cli.sidebar'] === 'cli'. The registration
      // shadows the host browser at priority -1 in the single `sidebar.workspaces`
      // cell; every failure path (register, render, 3 s without a root) disposes
      // that one entry so the still-registered host browser takes the seat back.
      const SIDEBAR_KEY = 'dsh-cli.sidebar'
      const SIDEBAR_ARCHIVE_KEY = 'dsh-cli.sidebar.archive'
      function useViewerSession() {
        const [value, setValue] = React.useState(() => VIEWER.sessionId)
        React.useEffect(() => {
          const update = () => setValue(VIEWER.sessionId)
          VIEWER.listeners.add(update)
          update()
          return () => { VIEWER.listeners.delete(update) }
        }, [])
        return value
      }
      function readSidebarMode() {
        try {
          if (typeof localStorage === 'undefined' || !localStorage) return 'host'
          return CORE.sidebarModeOf(localStorage.getItem(SIDEBAR_KEY))
        } catch { return 'host' }
      }
      function writeSidebarMode(value) {
        try {
          if (typeof localStorage !== 'undefined' && localStorage) {
            localStorage.setItem(SIDEBAR_KEY, CORE.sidebarModeOf(value))
          }
        } catch { /* storage optional */ }
      }
      function readArchiveCollapsed() {
        try {
          if (typeof localStorage === 'undefined' || !localStorage) return true
          return localStorage.getItem(SIDEBAR_ARCHIVE_KEY) !== 'open'
        } catch { return true }
      }
      function writeArchiveCollapsed(collapsed) {
        try {
          if (typeof localStorage !== 'undefined' && localStorage) {
            localStorage.setItem(SIDEBAR_ARCHIVE_KEY, collapsed ? 'closed' : 'open')
          }
        } catch { /* storage optional */ }
      }
      /** Diagnostic: `?sidebarCrash=1` or `window.__DSH_CLI_SIDEBAR_CRASH__` throws in the entry. */
      function sidebarCrashRequested() {
        try {
          if (typeof window !== 'undefined' && window.__DSH_CLI_SIDEBAR_CRASH__ === true) return true
          return typeof location !== 'undefined' && typeof URLSearchParams === 'function'
            && new URLSearchParams(location.search).get('sidebarCrash') === '1'
        } catch { return false }
      }
      /** A hook over a bare snapshot source, for hosts without the standard hooks. */
      function makeSourceHook(source, initial) {
        return selector => {
          const read = () => {
            try { return source && typeof source.getSnapshot === 'function' ? source.getSnapshot() : initial } catch { return initial }
          }
          const [value, setValue] = React.useState(read)
          React.useEffect(() => {
            if (!source || typeof source.subscribe !== 'function') return undefined
            let alive = true
            const pull = () => { if (alive) setValue(read()) }
            pull()
            let stop = null
            try { stop = source.subscribe(pull) } catch { stop = null }
            return () => {
              alive = false
              if (typeof stop === 'function') { try { stop() } catch { /* already gone */ } }
            }
          }, [source])
          return typeof selector === 'function' ? selector(value) : value
        }
      }
      const FALLBACK_SESSIONS_HOOK = makeSourceHook(
        ctx.sessions && ctx.sessions.list ? ctx.sessions.list : null,
        { ids: [], byId: {} },
      )
      const FALLBACK_WORKSPACES_HOOK = makeSourceHook(
        serviceOf(ctx, 'workspaces') && serviceOf(ctx, 'workspaces').list ? serviceOf(ctx, 'workspaces').list : null,
        { items: [], archivedSessionIds: [], pinnedSessionIds: [] },
      )
      function currentCwdOf(sessions) {
        if (typeof CURRENT.cwd === 'string' && CURRENT.cwd !== '') return CURRENT.cwd
        const byId = sessions && sessions.byId && typeof sessions.byId === 'object' ? sessions.byId : {}
        for (const row of Object.values(byId)) {
          if (row && row.retainedBy && Number(row.retainedBy.mainView) > 0 && typeof row.cwd === 'string') return row.cwd
        }
        const viewer = VIEWER.sessionId
        const row = viewer !== null && byId[viewer] ? byId[viewer] : null
        return row && typeof row.cwd === 'string' ? row.cwd : ''
      }
      /** One sidebar callback set, shared by the inject face and the closure fallback. */
      function sidebarAttempt(operation, label) {
        return Promise.resolve().then(operation).then(
          () => ({ ok: true }),
          error => ({ ok: false, message: `${label}: ${String(error && error.message ? error.message : error)}` }),
        )
      }
      function sidebarOpen(sessionId) {
        try {
          const ui = serviceOf(ctx, 'uiWorkspace')
          if (ui && typeof ui.openSession === 'function') {
            ui.openSession(sessionId)
            return { ok: true }
          }
        } catch (error) {
          return { ok: false, message: String(error && error.message ? error.message : error) }
        }
        return { ok: false, message: 'uiWorkspace.openSession is not available' }
      }
      const SIDEBAR_ACTIONS = {
        openSession: sidebarOpen,
        renameSession: (sessionId, title) => sidebarAttempt(async () => {
          const sessions = serviceOf(ctx, 'sessions')
          if (!sessions || typeof sessions.using !== 'function') throw new Error('sessions.using is not available')
          const result = await sessions.using(sessionId, { source: 'workspaceOperation' }, reference => reference.binding.session.rename(title))
          if (result && result.ok === false) throw new Error(`${result.error.code}: ${result.error.message}`)
        }, 'renameSession'),
        archiveSession: sessionId => sidebarAttempt(() => {
          const workspaces = serviceOf(ctx, 'workspaces')
          if (!workspaces || typeof workspaces.archiveSession !== 'function') throw new Error('workspaces.archiveSession is not available')
          return workspaces.archiveSession(sessionId)
        }, 'archiveSession'),
        unarchiveSession: sessionId => sidebarAttempt(() => {
          const workspaces = serviceOf(ctx, 'workspaces')
          if (!workspaces || typeof workspaces.unarchiveSession !== 'function') throw new Error('workspaces.unarchiveSession is not available')
          return workspaces.unarchiveSession(sessionId)
        }, 'unarchiveSession'),
        pinSession: sessionId => sidebarAttempt(() => {
          const workspaces = serviceOf(ctx, 'workspaces')
          if (!workspaces || typeof workspaces.pinSession !== 'function') throw new Error('workspaces.pinSession is not available')
          return workspaces.pinSession(sessionId)
        }, 'pinSession'),
        unpinSession: sessionId => sidebarAttempt(() => {
          const workspaces = serviceOf(ctx, 'workspaces')
          if (!workspaces || typeof workspaces.unpinSession !== 'function') throw new Error('workspaces.unpinSession is not available')
          return workspaces.unpinSession(sessionId)
        }, 'unpinSession'),
        reorderSession: (workspaceId, sessionId, beforeSessionId) => sidebarAttempt(() => {
          const workspaces = serviceOf(ctx, 'workspaces')
          if (!workspaces || typeof workspaces.insertSessionBefore !== 'function') throw new Error('workspaces.insertSessionBefore is not available')
          // The Host API is positional: (workspaceId, sessionId, beforeSessionId?).
          return workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId)
        }, 'reorderSession'),
      }

      class SidebarBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { error: null }
        }
        static getDerivedStateFromError(error) {
          return { error }
        }
        componentDidCatch(error) {
          sidebarFallback(error)
        }
        render() {
          return this.state.error ? null : this.props.children
        }
      }

      function SidebarSessionList(props) {
        const injected = props && typeof props.openSession === 'function' ? props : SIDEBAR_ACTIONS
        if (sidebarCrashRequested()) throw new Error('sidebar crash probe (?sidebarCrash=1)')
        const sessions = (typeof props.useSessions === 'function' ? props.useSessions : FALLBACK_SESSIONS_HOOK)(state => state) || {}
        const workspaceState = (typeof props.useWorkspaces === 'function' ? props.useWorkspaces : FALLBACK_WORKSPACES_HOOK)(state => state) || {}
        const viewer = useViewerSession()
        const sectionScroller = typeof props.useSectionScroller === 'function' ? props.useSectionScroller() : null
        const bindScrollerRef = sectionScroller && typeof sectionScroller.bindScrollerRef === 'function'
          ? sectionScroller.bindScrollerRef : undefined
        const rootRef = React.useRef(null)
        const [collapsed, setCollapsed] = React.useState(readArchiveCollapsed)
        const [menu, setMenu] = React.useState(null)
        const [renaming, setRenaming] = React.useState(null)
        const [notice, setNotice] = React.useState('')
        const noticeTimer = React.useRef(0)
        const [drag, setDrag] = React.useState(null)
        const [dropId, setDropId] = React.useState(null)
        const [cursor, setCursor] = React.useState(-1)
        const showNotice = text => {
          setNotice(text)
          if (noticeTimer.current) clearTimeout(noticeTimer.current)
          noticeTimer.current = setTimeout(() => setNotice(''), 4000)
        }
        React.useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current) }, [])
        React.useEffect(() => {
          // The requirement is a rendered list; a seat that never commits is a
          // failed takeover, so give the host its list back after three seconds.
          const timer = setTimeout(() => {
            if (!rootRef.current) sidebarFallback(new Error('sidebar list did not render within 3 s'))
          }, 3000)
          return () => clearTimeout(timer)
        }, [])
        React.useEffect(() => {
          if (menu === null || typeof document === 'undefined') return undefined
          const close = event => {
            const target = event.target
            if (target && typeof target.closest === 'function' && target.closest('.dsh-cli-sb-menu')) return
            setMenu(null)
          }
          const escape = event => { if (event.key === 'Escape') setMenu(null) }
          document.addEventListener('mousedown', close)
          document.addEventListener('keydown', escape)
          return () => {
            document.removeEventListener('mousedown', close)
            document.removeEventListener('keydown', escape)
          }
        }, [menu])
        const byId = sessions.byId && typeof sessions.byId === 'object' ? sessions.byId : {}
        const archivedSet = new Set(Array.isArray(workspaceState.archivedSessionIds) ? workspaceState.archivedSessionIds : [])
        const sections = CORE.sidebarSections({ sessions, workspaces: workspaceState, cwd: currentCwdOf(sessions) })
        const activeId = (() => {
          if (viewer !== null && byId[viewer] && !archivedSet.has(viewer)) return viewer
          for (const row of Object.values(byId)) {
            if (row && row.retainedBy && Number(row.retainedBy.mainView) > 0) return row.id
          }
          return null
        })()
        const titleOf = id => CORE.sidebarRowTitle(byId[id]) || t('sidebar.untitled')
        const timeOf = id => {
          const info = CORE.sidebarTimeLabel(byId[id] ? byId[id].updatedAt : 0, Date.now())
          if (info.kind === 'now') return t('sidebar.time.now')
          if (info.kind === 'minutes') return t('sidebar.time.minutes', { n: info.n })
          if (info.kind === 'clock') return info.clock
          if (info.kind === 'days') return t('sidebar.time.days', { n: info.n })
          return info.date
        }
        const rows = []
        for (const id of sections.pinned) rows.push({ id, section: 'pinned', workspaceId: '' })
        for (const group of sections.groups) {
          for (const id of group.sessionIds) rows.push({ id, section: 'workspace', workspaceId: group.workspaceId })
        }
        if (!collapsed) for (const id of sections.archived) rows.push({ id, section: 'archived', workspaceId: '' })
        const openRow = row => {
          if (!row) return
          if (row.section === 'archived') { showNotice(t('sidebar.archivedNotOpenable')); return }
          const result = injected.openSession(row.id)
          if (result && result.ok === false) showNotice(t('sidebar.openFailed', { message: result.message }))
        }
        const openMenu = (id, x, y) => {
          const width = 150
          const left = Math.max(8, Math.min(Number(x) || 8, (typeof window !== 'undefined' ? window.innerWidth : 1024) - width - 8))
          setMenu({ id, x: left, y: Math.max(8, Number(y) || 8) })
        }
        const runAction = async (action, id) => {
          setMenu(null)
          if (action === 'rename') {
            setRenaming({ id, text: titleOf(id) })
            return
          }
          const result = action === 'pin' ? await injected.pinSession(id)
            : action === 'unpin' ? await injected.unpinSession(id)
              : action === 'archive' ? await injected.archiveSession(id)
                : await injected.unarchiveSession(id)
          if (result && result.ok === false) {
            const key = action === 'pin' ? 'sidebar.pinFailed'
              : action === 'unpin' ? 'sidebar.unpinFailed'
                : action === 'archive' ? 'sidebar.archiveFailed' : 'sidebar.restoreFailed'
            showNotice(t(key, { message: result.message }))
          }
        }
        const commitRename = async () => {
          const current = renaming
          if (!current) return
          const title = String(current.text || '').trim()
          setRenaming(null)
          if (title === '' || title === titleOf(current.id)) return
          const result = await injected.renameSession(current.id, title)
          if (result && result.ok === false) showNotice(t('sidebar.renameFailed', { message: result.message }))
        }
        const dropOnRow = async (target, event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault()
          const moving = drag
          setDropId(null)
          setDrag(null)
          if (!moving || !target || moving.id === target.id) return
          if (moving.section !== 'workspace' || target.section !== 'workspace') {
            showNotice(t('sidebar.crossGroup'))
            return
          }
          if (moving.workspaceId !== target.workspaceId) {
            showNotice(t('sidebar.crossGroup'))
            return
          }
          const result = await injected.reorderSession(moving.workspaceId, moving.id, target.id)
          if (result && result.ok === false) showNotice(t('sidebar.moveFailed', { message: result.message }))
        }
        const rowNode = row => {
          const summary = byId[row.id] || {}
          const selected = row.id === activeId
          const renamingThis = renaming !== null && renaming.id === row.id
          const dragging = drag !== null && drag.id === row.id
          return h('div', {
            key: `${row.section}:${row.id}`,
            role: 'treeitem',
            tabIndex: -1,
            className: `dsh-cli-sb-row${selected ? ' selected' : ''}${row.section === 'archived' ? ' archived' : ''}${dropId === row.id ? ' drop-before' : ''}${dragging ? ' dragging' : ''}${menu !== null && menu.id === row.id ? ' menu-open' : ''}`,
            'data-dsh-cli-session-row': '',
            'data-session-id': row.id,
            'data-dsh-cli-section': row.section,
            'data-dsh-cli-workspace-id': row.workspaceId === '' ? undefined : row.workspaceId,
            'data-running': summary.running === true ? '1' : undefined,
            'aria-selected': selected ? 'true' : 'false',
            'aria-label': t('sidebar.row', { name: titleOf(row.id) }),
            title: titleOf(row.id),
            draggable: row.section === 'workspace',
            onClick: () => openRow(row),
            onContextMenu: event => {
              event.preventDefault()
              event.stopPropagation()
              openMenu(row.id, event.clientX, event.clientY)
            },
            onDoubleClick: event => {
              if (row.section === 'archived') return
              event.stopPropagation()
              setRenaming({ id: row.id, text: titleOf(row.id) })
            },
            onDragStart: event => {
              if (row.section !== 'workspace') return
              try {
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', row.id)
                }
              } catch { /* a synthetic event may carry none */ }
              setDrag({ id: row.id, workspaceId: row.workspaceId, section: row.section })
            },
            onDragEnd: () => { setDrag(null); setDropId(null) },
            onDragOver: event => {
              if (drag === null) return
              if (typeof event.preventDefault === 'function') event.preventDefault()
              try { if (event.dataTransfer) event.dataTransfer.dropEffect = 'move' } catch { /* ignore */ }
              if (drag.section === 'workspace' && row.section === 'workspace' && drag.workspaceId === row.workspaceId) setDropId(row.id)
              else setDropId(null)
            },
            onDrop: event => { dropOnRow(row, event) },
          }, [
            renamingThis
              ? h('input', {
                key: 'rename',
                className: 'dsh-cli-sb-rename',
                type: 'text',
                value: renaming.text,
                'aria-label': t('sidebar.rename'),
                ref: node => {
                  if (node && node.__dshCliFocused !== true) {
                    node.__dshCliFocused = true
                    try { node.focus(); node.select() } catch { /* detached */ }
                  }
                },
                onChange: event => {
                  const value = event.target && typeof event.target.value === 'string' ? event.target.value : ''
                  setRenaming(current => (current === null ? current : { ...current, text: value }))
                },
                onClick: event => event.stopPropagation(),
                onKeyDown: event => {
                  if (event.key === 'Enter') { event.preventDefault(); commitRename() }
                  else if (event.key === 'Escape') { event.preventDefault(); setRenaming(null) }
                },
                onBlur: () => { setRenaming(null) },
              })
              : h('span', { key: 'title', className: 'dsh-cli-sb-title' }, titleOf(row.id)),
            renamingThis ? null : h('span', { key: 'time', className: 'dsh-cli-sb-time' }, timeOf(row.id)),
            summary.running === true
              ? h('span', { key: 'dot', className: 'dsh-cli-sb-dot', title: t('sidebar.running'), 'aria-label': t('sidebar.running') })
              : null,
            renamingThis
              ? null
              : h('button', {
                key: 'menu',
                type: 'button',
                className: 'dsh-cli-sb-menu-btn',
                'aria-label': t('sidebar.menu'),
                onClick: event => {
                  event.stopPropagation()
                  const rect = event.currentTarget && typeof event.currentTarget.getBoundingClientRect === 'function'
                    ? event.currentTarget.getBoundingClientRect() : { left: 0, bottom: 0 }
                  openMenu(row.id, rect.left, rect.bottom)
                },
              }, '⋯'),
          ])
        }
        const headNode = (key, label, extra) => h('div', {
          key,
          className: `dsh-cli-sb-head${key === 'pinned' ? ' pinned' : ''}`,
          'data-dsh-cli-group-title': '',
          'data-dsh-cli-section-head': key,
        }, [h('span', { key: 'label', className: 'dsh-cli-sb-head-label' }, label)].concat(extra || []))
        const nodes = []
        nodes.push(h('style', { key: 'css' }, SIDEBAR_CSS))
        if (notice !== '') nodes.push(h('div', { key: 'notice', className: 'dsh-cli-sb-notice', role: 'status' }, notice))
        // A stable marker even when nothing is pinned: O2 reads this seat.
        if (sections.pinned.length === 0) {
          nodes.push(h('div', {
            key: 'pinned-empty',
            'data-dsh-cli-section': 'pinned',
            'data-dsh-cli-pinned': '',
            'data-dsh-cli-pinned-empty': '',
            style: { display: 'none' },
          }))
        } else {
          nodes.push(h('div', { key: 'pinned', className: 'dsh-cli-sb-section', 'data-dsh-cli-section': 'pinned', 'data-dsh-cli-pinned': '' }, [
            headNode('pinned', `★ ${t('sidebar.pinned')}`, [h('span', { key: 'count', className: 'dsh-cli-sb-head-count' }, String(sections.pinned.length))]),
            ...sections.pinned.map(id => rowNode({ id, section: 'pinned', workspaceId: '' })),
          ]))
        }
        for (const group of sections.groups) {
          nodes.push(h('section', {
            key: `group:${group.workspaceId}`,
            className: 'dsh-cli-sb-section',
            'data-dsh-cli-group': 'workspace',
            'data-dsh-cli-workspace-id': group.workspaceId,
          }, [
            headNode(`group:${group.workspaceId}`, group.current ? t('sidebar.currentProject', { title: group.title }) : group.title),
            ...group.sessionIds.map(id => rowNode({ id, section: 'workspace', workspaceId: group.workspaceId })),
          ]))
        }
        if (sections.groups.length === 0 && sections.pinned.length === 0 && sections.archived.length === 0) {
          nodes.push(h('div', { key: 'empty', className: 'dsh-cli-sb-empty', 'data-dsh-cli-empty': '' }, t('sidebar.empty')))
        }
        const archiveRows = collapsed ? [] : sections.archived.map(id => rowNode({ id, section: 'archived', workspaceId: '' }))
        nodes.push(h('section', {
          key: 'archived',
          className: 'dsh-cli-sb-section',
          'data-dsh-cli-group': 'archived',
          'data-dsh-cli-collapsed': collapsed ? '1' : '0',
        }, [
          h('button', {
            key: 'toggle',
            type: 'button',
            className: 'dsh-cli-sb-arch-toggle',
            'data-dsh-cli-archive-toggle': '',
            'aria-expanded': collapsed ? 'false' : 'true',
            'aria-label': t('sidebar.archivedToggle'),
            onClick: () => {
              setCollapsed(current => {
                writeArchiveCollapsed(!current)
                return !current
              })
            },
          }, [
            h('span', { key: 'caret', className: 'dsh-cli-sb-caret' }, collapsed ? '▸' : '▾'),
            h('span', { key: 'label', className: 'dsh-cli-sb-head-label' }, t('sidebar.archived', { n: sections.archived.length })),
          ]),
          ...archiveRows,
        ]))
        const onKeyDown = event => {
          const target = event.target
          if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
            if (event.key === 'Enter' && cursor >= 0 && rows[cursor]) {
              event.preventDefault()
              openRow(rows[cursor])
            }
            return
          }
          event.preventDefault()
          setCursor(current => {
            const next = event.key === 'ArrowDown'
              ? Math.min(rows.length - 1, current + 1)
              : Math.max(0, current - 1)
            return rows.length === 0 ? -1 : next
          })
        }
        if (props.wide === false) {
          // The 56px rail gets one launcher: the full list only renders wide.
          return h('div', {
            className: 'dsh-cli-sb dsh-cli-sb-rail',
            'data-dsh-cli-sidebar': '',
            'data-dsh-cli-sidebar-mode': 'cli',
            'data-dsh-cli-sidebar-rail': '',
          }, [
            h('style', { key: 'css' }, SIDEBAR_CSS),
            h('button', {
              key: 'expand',
              type: 'button',
              className: 'dsh-cli-sb-rail-btn',
              title: t('panel.label'),
              'aria-label': t('panel.label'),
              onClick: () => { if (typeof props.expandSidebar === 'function') props.expandSidebar() },
            }, '>_'),
          ])
        }
        return h('div', {
          className: 'dsh-cli-sb',
          'data-dsh-cli-sidebar': '',
          'data-dsh-cli-sidebar-mode': 'cli',
          role: 'tree',
          tabIndex: 0,
          onKeyDown,
          onContextMenu: event => event.preventDefault(),
        }, [
          nodes[0],
          h('div', {
            key: 'scroll',
            className: 'dsh-cli-sb-scroll',
            ref: node => {
              rootRef.current = node
              if (node && node.__dshCliScroller !== true) {
                node.__dshCliScroller = true
                if (typeof bindScrollerRef === 'function') bindScrollerRef(node)
              }
            },
          }, nodes.slice(1)),
          menu === null ? null : h('div', {
            key: 'menu',
            className: 'dsh-cli-sb-menu',
            role: 'menu',
            'data-dsh-cli-menu': '',
            style: { left: `${menu.x}px`, top: `${menu.y}px` },
          }, [
            h('button', {
              key: 'rename', type: 'button', role: 'menuitem', className: 'dsh-cli-sb-menu-item',
              onClick: () => { runAction('rename', menu.id) },
            }, t('sidebar.rename')),
            h('button', {
              key: 'pin', type: 'button', role: 'menuitem', className: 'dsh-cli-sb-menu-item',
              onClick: () => {
                const workspaceStatePinned = new Set(Array.isArray(workspaceState.pinnedSessionIds) ? workspaceState.pinnedSessionIds : [])
                runAction(workspaceStatePinned.has(menu.id) ? 'unpin' : 'pin', menu.id)
              },
            }, new Set(Array.isArray(workspaceState.pinnedSessionIds) ? workspaceState.pinnedSessionIds : []).has(menu.id)
              ? t('sidebar.unpin') : t('sidebar.pin')),
            h('button', {
              key: 'archive', type: 'button', role: 'menuitem', className: 'dsh-cli-sb-menu-item',
              onClick: () => { runAction(archivedSet.has(menu.id) ? 'unarchive' : 'archive', menu.id) },
            }, archivedSet.has(menu.id) ? t('sidebar.unarchive') : t('sidebar.archive')),
          ]),
        ])
      }

      function SidebarEntry(props) {
        return h(SidebarBoundary, null, h(SidebarSessionList, props))
      }

      /**
       * The sidebar switch/installation controller. `/sidebar cli|host`, the
       * localStorage key and the runtime fallback all go through this one
       * object, so there is exactly one live registration at a time.
       */
      const sidebar = {
        mode: readSidebarMode(),
        failed: false,
        injectDispose: null,
        registerDispose: null,
        getMode() { return this.mode },
        install() {
          if (this.mode !== 'cli' || this.failed || this.injectDispose !== null) return
          try {
            const dispose = ctx.slots.inject('sidebar.workspaces', () => {
              if (sidebar.failed || sidebar.mode !== 'cli' || sidebar.registerDispose !== null) {
                return () => {}
              }
              let disposeRegister = null
              try {
                disposeRegister = ctx.slots.register(
                  { name: 'sidebar.workspaces', priority: -1, inject: () => SIDEBAR_ACTIONS },
                  SidebarEntry,
                )
              } catch (error) {
                sidebar.failed = true
                sidebar.mode = 'host'
                writeSidebarMode('host')
                console.info('[dsh-cli-panel] sidebar: fallback to host')
                console.info(`[dsh-cli-panel] sidebar register failed: ${error && error.message ? error.message : String(error)}`)
                return () => {}
              }
              sidebar.registerDispose = disposeRegister
              console.info('[dsh-cli-panel] sidebar: cli')
              return () => {
                if (sidebar.registerDispose === disposeRegister) sidebar.registerDispose = null
                try { disposeRegister() } catch { /* already disposed */ }
              }
            })
            this.injectDispose = typeof dispose === 'function' ? dispose : null
          } catch (error) {
            this.failed = true
            this.mode = 'host'
            writeSidebarMode('host')
            console.info('[dsh-cli-panel] sidebar: fallback to host')
            console.info(`[dsh-cli-panel] sidebar install failed: ${error && error.message ? error.message : String(error)}`)
          }
        },
        uninstall() {
          const register = this.registerDispose
          this.registerDispose = null
          if (typeof register === 'function') { try { register() } catch { /* already disposed */ } }
          const inject = this.injectDispose
          this.injectDispose = null
          if (typeof inject === 'function') { try { inject() } catch { /* already disposed */ } }
        },
        setMode(value) {
          this.mode = CORE.sidebarModeOf(value)
          writeSidebarMode(this.mode)
          if (this.mode === 'cli') {
            this.failed = false
            this.install()
            return this.failed ? { ok: false } : { ok: true }
          }
          this.uninstall()
          return { ok: true }
        },
      }

      /** Dispose the entry so the host browser wins again; persists the safe default. */
      SIDEBAR_CTRL = sidebar

      function sidebarFallback(reason) {
        console.info('[dsh-cli-panel] sidebar: fallback to host')
        if (reason !== undefined) {
          console.info(`[dsh-cli-panel] sidebar fallback reason: ${reason && reason.message ? reason.message : String(reason)}`)
        }
        sidebar.failed = true
        sidebar.mode = 'host'
        writeSidebarMode('host')
        sidebar.uninstall()
      }
      // Same panel lifecycle: a plugin unload must release the seat too.
      ctx.effect(() => () => { sidebar.uninstall() }, 'dsh-cli: sidebar registration')
      if (sidebar.mode === 'cli') sidebar.install()

      // The main panel can host more than one session side by side. Each extra
      // pane is a full CliPanel bound to a fixed session.
      // Panes are the only layout unit: each owns its own tab group. Splitting
      // happens by dragging a tab onto a pane edge; a pane with no tabs closes
      // itself unless it is the last one (then it shows the + placeholder).
      function useSessionTitles(sessionStore) {
        const [ids, setIds] = React.useState(() => {
          try {
            const snapshot = sessionStore && sessionStore.list ? sessionStore.list.getSnapshot() : null
            return snapshot && Array.isArray(snapshot.ids) ? snapshot.ids.slice() : []
          } catch { return [] }
        })
        const [tick, setTick] = React.useState(0)
        React.useEffect(() => {
          if (!sessionStore || !sessionStore.list) return undefined
          const pull = () => {
            try {
              const snapshot = sessionStore.list.getSnapshot()
              if (snapshot && Array.isArray(snapshot.ids)) setIds(snapshot.ids.slice())
              setTick(value => value + 1)
            } catch { /* ignore */ }
          }
          pull()
          try { return sessionStore.list.subscribe(pull) } catch { return undefined }
        }, [sessionStore])
        const titles = React.useMemo(() => {
          try {
            const snapshot = sessionStore && sessionStore.list ? sessionStore.list.getSnapshot() : null
            return snapshot && snapshot.byId ? snapshot.byId : {}
          } catch { return {} }
        }, [ids, tick, sessionStore])
        return { ids, titles }
      }

      function CliMulti(props) {
        const loaded = React.useRef(null)
        if (loaded.current === null) loaded.current = loadPanes()
        const normalize = list => {
          const mapped = list
            .map(item => (typeof item === 'string' ? { key: `k${item}`, tabs: [item], active: item } : item))
            .filter(item => item && Array.isArray(item.tabs))
            .map(item => {
              const tabs = item.tabs.filter(id => TABS.list.includes(id))
              const mode = item.mode === undefined ? undefined : normalizeMode(item.mode)
              return { key: item.key || `k${tabs[0] || Math.random()}`, tabs, active: tabs.includes(item.active) ? item.active : tabs[0], mode }
            })
          // A stored layout may predate the dedupe rule: one session must not be
          // restored into two panes, and empty panes are recycled on load too.
          const seen = new Set()
          return CORE.recyclePanes(mapped
            .map(pane => {
              const tabs = pane.tabs.filter(id => {
                if (seen.has(id)) return false
                seen.add(id)
                return true
              })
              return { ...pane, tabs, active: tabs.includes(pane.active) ? pane.active : tabs[0] }
            })
            .filter(pane => pane.tabs.length > 0))
        }
        const [panes, setPanes] = React.useState(() => {
          const restored = normalize(loaded.current.list || [])
          return restored.length > 0 ? restored : [{ key: 'main', tabs: [], active: null, mode: undefined }]
        })
        const [grid, setGrid] = React.useState(() => {
          const stored = loaded.current.grid
          if (stored && Number.isFinite(stored.rows) && Number.isFinite(stored.cols)) {
            return { rows: Math.max(1, Math.min(CORE.GRID_MAX, stored.rows)), cols: Math.max(1, Math.min(CORE.GRID_MAX, stored.cols)) }
          }
          return { rows: 1, cols: 1 }
        })
        const stacked = grid.cols === 1 && grid.rows > 1
        const [menuFor, setMenuFor] = React.useState(null)
        const sessionStore = (props && props.sessions) || serviceOf(ctx, 'sessions')
        const { ids: sessionIds, titles } = useSessionTitles(sessionStore)
        const [modes, setModes] = React.useState(() => loadModes())
        const [touched, setTouched] = React.useState(false)
        const [weights, setWeights] = React.useState(() => {
          const stored = loaded.current.weights
          if (!Array.isArray(stored) || stored.length !== panes.length) return []
          if (!stored.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0)) return []
          // Persisted ratios are used as-is; nothing resets them on render, only a
          // splitter drag or a split writes a new vector.
          return stored.slice()
        })

        React.useEffect(() => {
          // A child panel may migrate/save a session mode before this parent's
          // initial effect runs; merge instead of overwriting the store with {}.
          storeModes({ ...loadModes(), ...modes })
        }, [modes])
        React.useEffect(() => {
          const listener = () => {
            const next = loadModes()
            setModes(previous => {
              const keys = Object.keys(next)
              const same = keys.length === Object.keys(previous).length
                && keys.every(key => previous[key] === next[key])
              return same ? previous : next
            })
          }
          MODE_LISTENERS.add(listener)
          listener()
          return () => { MODE_LISTENERS.delete(listener) }
        }, [])

        React.useEffect(() => {
          const listener = id => {
            setFocusedPanelId(id)
            try { document.documentElement.setAttribute('data-cli-active-panel', String(id)) } catch { /* diagnostic only */ }
          }
          PANEL_FOCUS_LISTENERS.add(listener)
          listener(activePanelId)
          return () => { PANEL_FOCUS_LISTENERS.delete(listener) }
        }, [])
        React.useEffect(() => {
          const payload = { grid, weights, list: panes.map(pane => ({ key: pane.key, tabs: pane.tabs, active: pane.active, mode: pane.mode })) }
          try { localStorage.setItem(PANE_STORE, JSON.stringify(payload)) } catch { /* optional */ }
        }, [panes, grid, weights])
        // L2: merge / close can leave the grid larger than needed; shrink it to
        // the tightest fit. Growth is always driven by an explicit split drop,
        // so this effect never grows the layout under the user.
        const lastPaneCount = React.useRef(panes.length)
        React.useEffect(() => {
          const previous = lastPaneCount.current
          lastPaneCount.current = panes.length
          // Only a removal (merge / close) shrinks the grid. A restore that
          // deliberately seeded empty cells keeps them.
          if (panes.length >= previous) return
          setGrid(current => {
            if (panes.length >= current.rows * current.cols) return current
            const fit = CORE.fitGrid(current.rows, current.cols, panes.length)
            return fit.rows === current.rows && fit.cols === current.cols ? current : fit
          })
        }, [panes.length])

        const update = (key, patch) => setPanes(list => {
          setTouched(true)
          const next = list.map(pane => (pane.key === key ? { ...pane, ...patch(pane) } : pane))
          // Recycling lives in one place: a pane that lost its last tab never
          // survives as an empty shell.
          return CORE.recyclePanes(next)
        })
        /** A cap refusal is a visible one-liner, never a silent no-op. */
        const rightbarVisible = () => {
          try {
            const col = document.querySelector('[data-rightbar-col]')
            return Boolean(col && col.getBoundingClientRect().width > 0)
          } catch { return false }
        }
        /** Esc from a forced picker: close the picker and hand the focus back to
         *  the composer of the pane (or the first pane for an empty cell). */
        const cancelPicker = () => {
          const key = typeof menuFor === 'string' ? menuFor : null
          setMenuFor(null)
          restoreComposerFocus('picker', key && key.indexOf('#') < 0
            ? `.dsh-cli-pane[data-pane-key="${key}"] textarea`
            : '.dsh-cli-pane textarea')
        }
        const [rightbarOpen, setRightbarOpen] = React.useState(() => CHROME_RIGHTBAR.open === true)
        const [focusedPanelId, setFocusedPanelId] = React.useState(activePanelId)
        const [capNotice, setCapNotice] = React.useState('')
        React.useEffect(() => {
          if (capNotice === '') return undefined
          const timer = setTimeout(() => setCapNotice(''), 2600)
          return () => clearTimeout(timer)
        }, [capNotice])
        // N2: the button reflects the real rightbar, not just a local flag: the
        // panel remounts after the handover and must still read aria-pressed.
        React.useEffect(() => { setRightbarOpen(CHROME_RIGHTBAR.open === true) }, [])
        // L4b: every mounted pane hears a refused 21st session, so the limit is
        // never a silent no-op.
        React.useEffect(() => {
          const listener = () => {
            if (TABS_NOTICE.refusal !== 'global') return
            TABS_NOTICE.refusal = ''
            setCapNotice(t('panel.tabsCapped', { max: settingsValues()['caps.totalTabs'] }))
          }
          TABS.listeners.add(listener)
          return () => { TABS.listeners.delete(listener) }
        }, [t])
        const evenWeights = count => Array.from({ length: count }, () => 1)
        /** Put `id` in `key` and activate it; the session leaves any other pane
            first, so it can never sit in two panes at once. */
        const claim = (key, id) => {
          const result = CORE.paneMoveToPane(panes, key, id, settingsValues()['caps.paneTabs'])
          if (result.capped === true) {
            setCapNotice(t('panel.paneTabsCapped', { max: settingsValues()['caps.paneTabs'] }))
            return
          }
          if (result.changed !== true) return
          setTouched(true)
          setPanes(result.list)
          if (result.list.length !== panes.length || weights.length !== result.list.length) {
            setWeights(evenWeights(result.list.length))
          }
        }
        const addTab = (key, id) => claim(key, id)
        /** Ensure the session exists in the global tab list before a pane can
            take it; returns false (with the global-cap notice) when refused. */
        const ensureGlobalSession = id => {
          if (TABS.list.includes(id)) return true
          const result = CORE.tabsAppend(TABS.list, id, settingsValues()['caps.totalTabs'])
          if (result.capped === true) {
            setCapNotice(t('panel.tabsCapped', { max: settingsValues()['caps.totalTabs'] }))
            return false
          }
          if (result.added !== true) return false
          TABS.list = result.list
          touchTabs()
          return true
        }
        /** L12a: open a subagent conversation INSIDE the cli panes. A plain
            click reuses an existing tab, appends to the focused pane, opens a
            new pane when that pane is full, and only the native shortcut hands
            over to the host conversation (uiWorkspace.openSession). */
        const openAgentInPane = (id, options) => {
          if (typeof id !== 'string' || id === '') return
          if (options && options.native === true) {
            try {
              const ui = serviceOf(ctx, 'uiWorkspace')
              if (ui && typeof ui.openSession === 'function') ui.openSession(id)
            } catch { /* host may be disposed */ }
            return
          }
          const existing = panes.find(pane => Array.isArray(pane.tabs) && pane.tabs.includes(id))
          if (existing) {
            claim(existing.key, id)
            restoreComposerFocus('agent', `.dsh-cli-pane[data-pane-key="${existing.key}"] textarea`)
            return
          }
          if (!ensureGlobalSession(id)) return
          const paneCap = settingsValues()['caps.paneTabs']
          const focusedKey = PANE_OF_PANEL.get(focusedPanelId) || (panes[0] ? panes[0].key : null)
          const target = panes.find(pane => pane.key === focusedKey) || panes[0]
          if (target && (Array.isArray(target.tabs) ? target.tabs.length : 0) < paneCap) {
            claim(target.key, id)
            restoreComposerFocus('agent', `.dsh-cli-pane[data-pane-key="${target.key}"] textarea`)
            return
          }
          const maxPanes = Math.min(CORE.PANE_MAX, settingsValues()['layout.panes'])
          if (panes.length < maxPanes) {
            addPaneAt(panes.length, id)
            restoreComposerFocus('agent', '.dsh-cli-pane:last-child textarea')
            return
          }
          setCapNotice(t('panel.splitCapped', { max: maxPanes }))
        }
        const dropTab = (key, id) => update(key, pane => {
          const tabs = pane.tabs.filter(item => item !== id)
          return { tabs, active: tabs.includes(pane.active) ? pane.active : tabs[0] }
        })
        /** Drop on the tab strip: merge into that pane, then recycle the source
            pane when it is empty. */
        const mergeInto = (targetKey, id) => {
          if (!TABS.list.includes(id)) return
          const result = CORE.paneMoveToPane(panes, targetKey, id, settingsValues()['caps.paneTabs'])
          if (result.capped === true) {
            setCapNotice(t('panel.paneTabsCapped', { max: settingsValues()['caps.paneTabs'] }))
            return
          }
          if (result.changed !== true) return
          setTouched(true)
          setPanes(result.list)
          if (result.list.length !== panes.length || weights.length !== result.list.length) {
            setWeights(evenWeights(result.list.length))
          }
        }
        /** Drop on a pane edge: grow the grid by one row/column, but decide the
            cap first so a refusal is one visible notice, never a trimmed layout. */
        const splitAt = (targetKey, id, side) => {
          if (!TABS.list.includes(id)) return
          const edge = side === 'left' || side === 'top' || side === 'bottom' ? side : 'right'
          if (CORE.canAddCell(grid.rows, grid.cols, edge, {
            columns: settingsValues()['layout.columns'],
            rows: settingsValues()['layout.rows'],
            panes: settingsValues()['layout.panes'],
          }) !== true) {
            setCapNotice(t('panel.splitCapped', { max: settingsValues()['layout.panes'] }))
            return
          }
          const result = CORE.paneSplit(panes, targetKey, id, edge, settingsValues()['layout.panes'])
          if (result.capped === true) {
            setCapNotice(t('panel.splitCapped', { max: settingsValues()['layout.panes'] }))
            return
          }
          if (result.changed !== true) return
          setTouched(true)
          setGrid(current => ({
            rows: edge === 'top' || edge === 'bottom' ? Math.min(CORE.GRID_MAX, current.rows + 1) : current.rows,
            cols: edge === 'top' || edge === 'bottom' ? current.cols : Math.min(CORE.GRID_MAX, current.cols + 1),
          }))
          setPanes(result.list)
          if (result.list.length !== panes.length || weights.length !== result.list.length) {
            setWeights(evenWeights(result.list.length))
          }
        }
        /** Create one new pane in the empty grid cell at `index` (L2). The pane
            is inserted at that index so the cell keeps its position; the
            placeholder itself is never a pane and holds no session. */
        const addPaneAt = (index, id) => {
          if (!TABS.list.includes(id)) return
          const key = `e${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
          setPanes(list => {
            const at = Math.max(0, Math.min(index, list.length))
            return list.slice(0, at).concat([{ key, tabs: [id], active: id }], list.slice(at))
          })
          setTouched(true)
          setMenuFor(null)
        }
        /** The tab strip is the merge target, the 25% edge band splits, and a
            blank area inside the pane does nothing at all. */
        const dropActionOf = (node, event) => {
          const rect = node && typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
          const head = node && typeof node.querySelector === 'function' ? node.querySelector('.dsh-cli-pane-head') : null
          const headRect = head && typeof head.getBoundingClientRect === 'function' ? head.getBoundingClientRect() : null
          return CORE.paneDropAction(rect, headRect, { clientX: event && event.clientX, clientY: event && event.clientY })
        }
        const isSessionDrag = event => {
          const transfer = event && event.dataTransfer
          if (!transfer) return false
          try { return Array.from(transfer.types || []).includes('text/dsh-session') } catch { return false }
        }

        const titleOf = id => {
          const record = titles ? titles[id] : null
          const label = record && (record.displayTitle || record.title)
          return typeof label === 'string' && label !== '' ? label : String(id || '').slice(-6)
        }

        const beginResize = (event, index) => {
          event.preventDefault()
          const container = event.currentTarget.parentElement
          const total = container ? container.getBoundingClientRect().width : 1
          const sum = weights.length === panes.length ? weights.reduce((acc, item) => acc + item, 0) : 0
          const start = weights.length === panes.length && Number.isFinite(sum) && sum > 0
            ? weights.map(item => item / sum)
            : panes.map(() => 1 / panes.length)
          const startX = event.clientX
          const move = ev => {
            const delta = (ev.clientX - startX) / total
            const next = start.slice()
            next[index] = Math.max(0.12, start[index] + delta)
            next[index + 1] = Math.max(0.12, start[index + 1] - delta)
            const sum = next.reduce((acc, item) => acc + item, 0)
            setWeights(next.map(item => item / sum))
          }
          const releaseCursor = holdBodyCursor('col-resize')
          const up = () => {
            window.removeEventListener('mousemove', move)
            window.removeEventListener('mouseup', up)
            window.removeEventListener('blur', up)
            window.removeEventListener('pointercancel', up)
            releaseCursor()
          }
          window.addEventListener('mousemove', move)
          window.addEventListener('mouseup', up)
          window.addEventListener('blur', up)
          window.addEventListener('pointercancel', up)
        }

        const nodes = []
        panes.forEach((pane, paneIndex) => {
          const paneMode = modes[pane.active] || pane.mode
          if (paneIndex > 0) nodes.push(h('div', {
            key: `sp-${pane.key}`,
            className: `dsh-cli-pane-splitter${grid.rows > 1 && grid.cols === 1 ? ' dsh-cli-pane-splitter-column' : ''}`,
            onMouseDown: event => beginResize(event, paneIndex - 1),
          }))
          nodes.push(h('div', {
          key: pane.key,
          className: 'dsh-cli-pane',
          'data-pane-key': pane.key,
          'data-focused': PANE_OF_PANEL.get(focusedPanelId) === pane.key ? 'true' : 'false',
          style: panes.length > 1
            ? { flex: `${weights.length === panes.length ? weights[panes.indexOf(pane)] : 1 / panes.length} 1 0px` }
            : undefined,
          onKeyDown: event => {
            // K2: Ctrl+Tab / Ctrl+Shift+Tab cycle this pane's own tabs. The
            // handler sits on the pane, so a focused pane only ever hears its
            // own keys and other panes stay untouched. Host probe: the page
            // receives Ctrl+Tab with defaultPrevented=false.
            if (event.ctrlKey !== true || event.altKey === true) return
            if (event.key !== 'Tab' && event.code !== 'Tab') return
            if (pane.tabs.length < 2) return
            event.preventDefault()
            event.stopPropagation()
            const at = Math.max(0, pane.tabs.indexOf(pane.active))
            const step = event.shiftKey === true ? -1 : 1
            const next = pane.tabs[(at + step + pane.tabs.length) % pane.tabs.length]
            if (next !== pane.active) update(pane.key, () => ({ active: next }))
            return
          },
          onDragOver: event => {
            if (!isSessionDrag(event)) return
            const action = dropActionOf(event.currentTarget, event)
            const dataset = event.currentTarget.dataset
            if (action === null) {
              // Invalid/blank area: claim no drop at all, so the browser shows
              // the "no drop" cursor and nothing is created.
              if (dataset) { delete dataset.dropMode; delete dataset.dropSide }
              return
            }
            event.preventDefault()
            if (dataset) {
              dataset.dropMode = action.mode
              if (action.mode === 'split') dataset.dropSide = action.side
              else delete dataset.dropSide
            }
          },
          onDragLeave: event => {
            const dataset = event.currentTarget && event.currentTarget.dataset
            if (dataset) { delete dataset.dropMode; delete dataset.dropSide }
          },
          onDrop: event => {
            const dropped = event.dataTransfer && event.dataTransfer.getData('text/dsh-session')
            const dataset = event.currentTarget && event.currentTarget.dataset
            if (!dropped) {
              if (dataset) { delete dataset.dropMode; delete dataset.dropSide }
              return
            }
            // The dragover pass already classified this pointer; recompute only
            // when it did not run (tests, synthetic drops).
            let action = null
            if (dataset && dataset.dropMode === 'merge') action = { mode: 'merge' }
            else if (dataset && dataset.dropMode === 'split') action = { mode: 'split', side: dataset.dropSide || 'right' }
            if (action === null) action = dropActionOf(event.currentTarget, event)
            if (dataset) { delete dataset.dropMode; delete dataset.dropSide }
            if (action === null) return
            event.preventDefault()
            event.stopPropagation()
            if (!TABS.list.includes(dropped)) return
            if (action.mode === 'merge') mergeInto(pane.key, dropped)
            else splitAt(pane.key, dropped, action.side)
          },
        }, [
          h('div', { key: 'head', className: 'dsh-cli-pane-head' }, [
            h('div', {
              key: 'tabs',
              className: 'dsh-cli-pane-tabs',
              // L7: a plain wheel over the strip slides it horizontally.
              onWheel: event => {
                const node = event.currentTarget
                if (!node || event.deltaY === 0) return
                node.scrollLeft += event.deltaY
              },
            },
              pane.tabs.map(id => h('span', {
                key: id,
                className: `dsh-cli-pane-tab${id === pane.active ? ' active' : ''}`,
                title: id,
                ref: id === pane.active
                  ? node => {
                    if (!node || typeof node.scrollIntoView !== 'function') return
                    const run = () => node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
                    else run()
                  }
                  : undefined,
                draggable: true,
                onDragStart: event => { event.dataTransfer.setData('text/dsh-session', id) },
                onClick: () => update(pane.key, p => (p.active === id ? {} : { active: id })),
              }, [
                h('span', { key: 'l', className: 'dsh-cli-pane-tab-label' }, titleOf(id)),
                h('button', {
                  key: 'x', type: 'button', className: 'dsh-cli-pane-tab-x',
                  onClick: event => { event.stopPropagation(); dropTab(pane.key, id) },
                }, '×'),
              ]))),
            h('button', {
              key: 'add', type: 'button', className: 'dsh-cli-pane-add', title: t('panel.addSession'),
              onClick: () => setMenuFor(menuFor === pane.key ? null : pane.key),
            }, '＋'),
          ]),
          menuFor === pane.key
            ? h(CliBoundary, { key: 'picker', t }, h(CliPanel, {
              fixedSessionId: null,
              forcePicker: true,
              hideTabs: true,
              noCss: true,
              paneKey: `${pane.key}#pick`,
              onPickCancel: cancelPicker,
              onPick: id => { addTab(pane.key, id); setMenuFor(null) },
            }))
            : pane.tabs.length === 0 && TABS.list.length > 0 && touched
            ? h('div', { key: 'empty', className: 'dsh-cli-pane-empty' }, [
              h('button', {
                key: 'pick', type: 'button', className: 'dsh-cli-pane-pick',
                onClick: () => setMenuFor(menuFor === pane.key ? null : pane.key),
              }, t('panel.pickSession')),
            ])
            : h(CliBoundary, { key: 'panel', t }, h(CliPanel, {
              fixedSessionId: pane.active,
              hideTabs: true,
              noCss: true,
              paneKey: pane.key,
              mode: paneMode === undefined ? undefined : normalizeMode(paneMode),
              onModeSelect: next => setModes(map => ({ ...map, [pane.active]: normalizeMode(next) })),
              onSplit: (id, side) => splitAt(pane.key, id, side),
              onSession: id => claim(pane.key, id),
              onSwitch: id => claim(pane.key, id),
              onOpenAgentSession: openAgentInPane,
            }))]))
        })
        // L2: every empty grid cell is a placeholder with its own add button.
        // Placeholders are not panes: no tabs, no composer, no retain, no TABS
        // entry, and they never react to pane drops.
        const cells = grid.rows * grid.cols
        for (let index = panes.length; index < cells; index += 1) {
          const cellKey = `empty-${index}`
          if (menuFor === cellKey) {
            nodes.push(h('div', { key: cellKey, className: 'dsh-cli-grid-empty', 'data-empty-cell': String(index) },
              h(CliBoundary, { t }, h(CliPanel, {
                fixedSessionId: null,
                forcePicker: true,
                hideTabs: true,
                noCss: true,
                paneKey: `${cellKey}#pick`,
                onPickCancel: cancelPicker,
                onPick: id => addPaneAt(index, id),
              }))))
            continue
          }
          nodes.push(h('div', { key: cellKey, className: 'dsh-cli-grid-empty', 'data-empty-cell': String(index) },
            h('button', {
              type: 'button',
              className: 'dsh-cli-pane-pick',
              onClick: () => setMenuFor(cellKey),
            }, t('panel.pickSession'))))
        }
        if (capNotice !== '') {
          nodes.push(h('div', { key: 'cap-notice', className: 'dsh-cli-panes-notice', role: 'status' }, capNotice))
        }
        // L8/N1: the host `contextMenu.button` factory (root scope) is rendered
        // once here, outside the pane map, so a nine-pane layout still has one
        // `…`; its menu items are the host's own registrations.
        const kit = readEmbedKit()
        const focusedPanelSession = (() => {
          try {
            const entry = PANEL_CTX.get(activePanelId)
            return entry && typeof entry.session === 'function' ? entry.session() : null
          } catch { return null }
        })()
        const chromeSession = focusedPanelSession
          || (panes.find(pane => pane && typeof pane.active === 'string') || {}).active
          || null
        const moreNode = chromeSession !== null && kit && typeof kit.renderFactorySlot === 'function'
          ? kit.renderFactorySlot('contextMenu.button', {
            target: { kind: 'sessionHeader', value: { sessionId: chromeSession } },
            label: t('chrome.more'),
            className: 'dsh-cli-chrome-more',
            size: 'sm',
          })
          : null
        const chromeNodes = [moreNode]
        // N2: the rightbar toggle. Opening reuses the file-card handover that
        // 1.0.29 verified: return the session to the host, then open the column
        // after it settles (the host navigation resets it in the same tick).
        // Closing is layout.closeRightbar() alone. Nothing is swallowed: a
        // failure is warned and surfaced through the pane notice line.
        const toggleRightbar = () => {
          if (CHROME_RIGHTBAR.open === true) {
            try {
              const layoutNow = serviceOf(ctx, 'layout')
              if (layoutNow && typeof layoutNow.closeRightbar === 'function') layoutNow.closeRightbar()
              CHROME_RIGHTBAR.open = false
              setRightbarOpen(false)
            } catch (error) {
              console.warn('[dsh-cli-panel] rightbar:', error)
              setCapNotice(t('chrome.rightbarFailed'))
            }
            return
          }
          if (HOME_RUNTIME === 'conversation') {
            try {
              const layoutNow = serviceOf(ctx, 'layout')
              if (!layoutNow || typeof layoutNow.openRightbar !== 'function') {
                setCapNotice(t('chrome.rightbarFailed'))
                return
              }
              layoutNow.openRightbar(true, false)
              setTimeout(() => {
                try {
                  const again = serviceOf(ctx, 'layout')
                  if (again && typeof again.openRightbar === 'function') again.openRightbar(true, false)
                } catch { /* best effort */ }
              }, 400)
              CHROME_RIGHTBAR.open = true
              setRightbarOpen(true)
            } catch (error) {
              console.warn('[dsh-cli-panel] rightbar:', error)
              setCapNotice(t('chrome.rightbarFailed'))
            }
            return
          }
          if (chromeSession === null) {
            setCapNotice(t('chrome.rightbarNoSession'))
            return
          }
          try {
            const ui = serviceOf(ctx, 'uiWorkspace')
            const layout = serviceOf(ctx, 'layout')
            if (!layout || typeof layout.openRightbar !== 'function') {
              console.warn('[dsh-cli-panel] rightbar: layout.openRightbar is not available')
              setCapNotice(t('chrome.rightbarFailed'))
              return
            }
            // The panel shape cannot open the host sidebar in place, so the
            // handover is announced first; the switch itself waits one beat so
            // the message is painted before the panel unmounts.
            setCapNotice(t('chrome.rightbarHandover'))
            setTimeout(() => {
              try {
                const now = serviceOf(ctx, 'uiWorkspace')
                if (now && typeof now.openSession === 'function') now.openSession(chromeSession)
              } catch { /* best effort */ }
              scheduleRightbarReveal(reveal)
            }, 350)
            const reveal = () => {
              try {
                const layoutNow = serviceOf(ctx, 'layout')
                if (layoutNow && typeof layoutNow.openRightbar === 'function') layoutNow.openRightbar(true, false)
              } catch (error) {
                console.warn('[dsh-cli-panel] rightbar:', error)
                setCapNotice(t('chrome.rightbarFailed'))
              }
            }
            CHROME_RIGHTBAR.open = true
            setRightbarOpen(true)
          } catch (error) {
            console.warn('[dsh-cli-panel] rightbar:', error)
            setCapNotice(t('chrome.rightbarFailed'))
          }
        }
        // Host glyph, verbatim from the renderer icon table
        // (`panel-left-outline/regular`, viewBox 0 0 16 16, stroke 1, mirrored
        // by the host's own ExpandButton CSS).
        chromeNodes.push(h('button', {
          key: 'rightbar',
          type: 'button',
          className: 'dsh-cli-chrome-btn dsh-cli-chrome-mirror dsh-cli-chrome-rightbar',
          title: t('chrome.rightbar'),
          'aria-label': t('chrome.rightbar'),
          'aria-pressed': rightbarOpen ? 'true' : 'false',
          onClick: toggleRightbar,
        }, h('svg', {
          xmlns: 'http://www.w3.org/2000/svg',
          viewBox: '0 0 16 16',
          fill: 'none',
          strokeWidth: '1',
          'aria-hidden': true,
        }, [
          h('path', { key: 'rect', d: 'M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z', stroke: 'currentColor' }),
          h('path', { key: 'divider', d: 'M5.5 1.5V14.5', stroke: 'currentColor' }),
        ])))
        return h('div', { className: 'dsh-cli-view' }, [
          // BUG2: one stylesheet for the whole view instead of one per pane.
          h('style', { key: 'css' }, CSS),
          h('div', { key: 'chrome', className: 'dsh-cli-chrome' }, chromeNodes),
          h('div', {
            key: 'panes',
            className: `dsh-cli-panes${grid.cols === 1 && grid.rows > 1 ? ' dsh-cli-panes-column' : ''} dsh-cli-panes-grid${panes.length === 1 ? ' dsh-cli-panes-single' : ''}${panes.length >= 3 ? ' dsh-cli-panes-three' : ''}`,
            'data-grid-rows': String(grid.rows),
            'data-grid-cols': String(grid.cols),
            style: { '--dsh-grid-rows': String(grid.rows), '--dsh-grid-cols': String(grid.cols) },
          }, nodes),
        ])
      }

      const GuardedPanel = props => h(EMBED_KIT.Provider, { value: props }, h(CliBoundary, { t }, h(CliMulti, props)))

      function OpenCliButton() {
        // The header button renders outside any panel, so the panel stylesheet is
        // not in the document when only this entry point is mounted. Its rule
        // travels with the button instead of using an inline style.
        return h(
          React.Fragment,
          null,
          h('style', { key: 'css' }, HEADER_CSS),
          h(
            'button',
            {
              key: 'button',
              type: 'button',
              title: t('panel.label'),
              className: 'dsh-cli-open-button',
              onClick: () => {
                try {
                  serviceOf(ctx, 'layout').selectPanel('cli')
                } catch (error) {
                  console.error('[dsh-cli] selectPanel failed', error)
                }
              },
            },
            '>_',
          ),
        )
      }

      // Shortcuts are the one thing that must never break the panel: a rejected
      // or conflicting binding is logged and skipped, the panel still mounts.
      const shortcuts = serviceOf(ctx, 'shortcuts')
      SHORTCUT_DIAG.length = 0
      for (const spec of KEY_SPECS) {
        if (spec.shortcut) SHORTCUT_DIAG.push({ id: spec.shortcut.id, status: 'skipped', message: '没有 shortcuts 服务' })
      }
      if (shortcuts) {
        // Only entries carrying shortcut metadata are registered; the panel-local
        // handler and these bindings come from the same KEY_SPECS row. Windows
        // keeps Ctrl+R for refresh and Web rejects Alt combinations, and one
        // conflicting profile rejects the whole registration, so the defaults
        // stay limited to the profiles that can hold each binding.
        let diagIndex = 0
        for (const spec of KEY_SPECS) {
          if (!spec.shortcut) continue
          const binding = spec.shortcut
          const diag = SHORTCUT_DIAG[diagIndex]
          diagIndex += 1
          try {
            ctx.effect(() => shortcuts.register({
              id: binding.id,
              label: () => t(binding.labelKey),
              aliases: [],
              defaults: binding.defaults,
              regions: ['editable', 'page'],
              modals: [],
              resolve: () => {
                if (panelMounted <= 0) return { status: 'pass' }
                const node = typeof document !== 'undefined' ? document.activeElement : null
                const root = node && node.closest ? node.closest('.dsh-cli-root[data-panel-id]') : null
                const focused = root ? Number(root.getAttribute('data-panel-id')) : NaN
                // Never steal a shortcut from a host input/textarea/contentEditable.
                if (!root && isVisibleEditable(node)) return { status: 'pass' }
                let target = Number.isInteger(focused) ? focused : activePanelId
                if (!Number.isInteger(target) || target === 0) {
                  if (panelMounted === 1) target = PANEL_STACK[0] ?? PANEL_SINKS.keys().next().value
                }
                if (!Number.isInteger(target) || target === 0) return { status: 'pass' }
                return {
                  status: 'handled',
                  run: () => emitIntent(binding.intent, target),
                }
              },
            }), `dsh-cli: ${binding.id}`)
            diag.status = 'ok'
            diag.message = ''
          } catch (error) {
            diag.status = 'rejected'
            diag.message = String(error && error.message || error)
            PROBLEMS.push(`shortcut ${binding.id}: ${diag.message}`)
            console.error(`[dsh-cli] shortcut ${binding.id} rejected`, error)
          }
        }
      }

      // Right panel entry points: http(s) opens the browser tab, a path opens the
      // document tab through its resource address.
      // Resolve the right-panel service per click: at apply time it may not be
      // mounted yet, and a captured null would silently disable every link.
      const rightNow = () => serviceOf(ctx, 'sidebarRight')
      /** Opening a resource only creates a tab; the column stays collapsed until told. */
      const revealRight = tab => {
        try {
          const layout = serviceOf(ctx, 'layout')
          if (layout && typeof layout.openRightbar === 'function') layout.openRightbar(true, false)
        } catch (error) {
          console.error('[dsh-cli] reveal right panel failed', error)
        }
        return tab
      }

      OPEN.url = url => {
        try {
          const right = rightNow()
          const ctxNow = PANEL_CTX.get(activePanelId)
          const sidNow = (ctxNow && ctxNow.session()) || CURRENT.sessionId
          if (right && sidNow && typeof right.openTabIn === 'function') { revealRight(); right.openTabIn(sidNow, 'browser', { params: { url } }) }
          else if (right && typeof right.openTab === 'function') { revealRight(); right.openTab('browser', { params: { url } }) }
          else if (right && typeof right.openResource === 'function') { revealRight(); right.openResource(url) }
          else window.open(url, '_blank', 'noreferrer')
        } catch (error) {
          console.error('[dsh-cli] open url failed', error)
          window.open(url, '_blank', 'noreferrer')
        }
      }
      OPEN.html = source => {
        try {
          const url = URL.createObjectURL(new Blob([source], { type: 'text/html' }))
          const right = rightNow()
          const sidNow = CURRENT.sessionId
          if (right && sidNow && typeof right.openTabIn === 'function') { revealRight(); right.openTabIn(sidNow, 'browser', { params: { url } }) }
          else if (right && typeof right.openTab === 'function') { revealRight(); right.openTab('browser', { params: { url } }) }
        } catch (error) {
          console.error('[dsh-cli] open html failed', error)
        }
      }
      OPEN.file = path => {
        try {
          let clean = String(path)
          const home = globalThis.process && globalThis.process.env ? globalThis.process.env.HOME : undefined
          if (clean.startsWith('~/') && home) clean = home + clean.slice(1)
          const ctxCwd = PANEL_CTX.get(activePanelId)
          const cwdNow = (ctxCwd && ctxCwd.cwd()) || CURRENT.cwd
          if (!clean.startsWith('/') && cwdNow) clean = `${String(cwdNow).replace(/\/+$/, '')}/${clean}`
          if (!clean.startsWith('/')) return
          // The document tab reads through the Session scope only: the absolute
          // scope has no tab type that claims it. An absolute path keeps its
          // spelling inside the session scope (the builder adds the empty
          // segment that stops it resolving against the cwd).
          const ctxSid = PANEL_CTX.get(activePanelId)
          const sid = (ctxSid && ctxSid.session()) || CURRENT.sessionId
          const address = CORE.rightbarAddress(sid, cwdNow || '', clean)
          if (address === null) return
          const right = rightNow()
          // The sink is the panel instance that was active when the link was
          // clicked; the route table is the only module-level part. If that panel
          // unmounted, its gate aborts the fetch and the continuation is a no-op.
          const sinks = PANEL_SINKS.get(activePanelId) || null
          if (typeof fetch === 'function' && sinks && typeof sinks.preview === 'function') {
            const controller = typeof AbortController === 'function' ? sinks.track(new AbortController()) : null
            const report = (message) => {
              if (!sinks.isAlive()) return
              const friendly = /not a file/i.test(message) ? t('preview.directory') : message
              const text = `· ${t('preview.failed')} ${clean}: ${friendly}`
              if (typeof sinks.local === 'function') sinks.local({ tone: 'dim', text })
              if (typeof sinks.notice === 'function') sinks.notice('preview.failed')
            }
            fetch(`/api/dsh-cli/file?path=${encodeURIComponent(clean)}`, controller ? { signal: controller.signal } : undefined)
              .then(response => response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` })))
              .then(payload => {
                if (!sinks.isAlive()) return
                if (payload && payload.ok) sinks.preview(payload)
                else report(String(payload && payload.error || 'preview unavailable'))
              })
              .catch(error => {
                if (controller && controller.signal.aborted) return
                report(String(error && error.message || error))
              })
            return
          }
          if (right && sid && typeof right.openResourceIn === 'function') {
            revealRight()
            right.openResourceIn(sid, address)
            if (sinks && sinks.isAlive()) sinks.notice('open.hint')
          }
          else if (right && typeof right.openResource === 'function') { revealRight(); right.openResource(address) }
        } catch (error) {
          console.error('[dsh-cli] open file failed', error)
        }
      }
      // The Conversation View variant follows whatever Session the middle column
      // shows, so the CLI is reachable without leaving the conversation.
      function CliView(props) {
        // The conversation keeps its own composer; it is redundant while the CLI
        // view owns the input, so it is hidden while this view is mounted.
        React.useEffect(() => holdComposerHidden(), [])
        // The host conversation column does not constrain its child, so CSS
        // alone cannot always give the view a height. The measurement stays as
        // a FALLBACK and is applied as max-height: when the column does define
        // a height, the flex rules in `.dsh-cli-view-host` win and the cap is
        // never reached.
        const hostRef = React.useRef(null)
        const [height, setHeight] = React.useState(null)
        const layoutEffect = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect
        layoutEffect(() => {
          if (typeof window === 'undefined') return undefined
          const measure = () => {
            const node = hostRef.current
            if (!node) return
            const top = node.getBoundingClientRect().top
            const available = Math.max(240, Math.floor(window.innerHeight - Math.max(0, top)))
            setHeight(previous => (previous === available ? previous : available))
          }
          measure()
          let observer = null
          if (typeof ResizeObserver === 'function') {
            observer = new ResizeObserver(measure)
            const node = hostRef.current
            // The column above the view changes size when the window, the side
            // panels or the host composer change; a window resize listener alone
            // missed every one of those.
            if (node) {
              observer.observe(node)
              if (node.parentElement) observer.observe(node.parentElement)
            }
          }
          if (typeof window.addEventListener === 'function') window.addEventListener('resize', measure)
          const timer = setTimeout(measure, 0)
          return () => {
            clearTimeout(timer)
            if (observer) observer.disconnect()
            if (typeof window.removeEventListener === 'function') window.removeEventListener('resize', measure)
          }
        }, [])
        return h('div', {
          ref: hostRef,
          className: 'dsh-cli-view-host',
          style: height === null ? undefined : { maxHeight: `${height}px` },
        }, h(CliBoundary, { t }, h(CliPanel, {
          fixedSessionId: props && props.sessionId ? props.sessionId : null,
          paneKey: 'view',
          topEntry: true,
        })))
      }

      ctx.slots.inject('conversation.view', () => ctx.slots.register(
        // No session-scoped child here on purpose: the view is rendered inside
        // the host's own `conversation.content` factory, so embedding that
        // factory again is a recursive render (the slot runtime rejects it with
        // "recursive render of factory 'conversation.content'"). The view mount
        // therefore falls back to renderNative (`data-embed-reason=no-kit`),
        // which already is full width, unclipped, image-capable and switchable.
        { name: 'conversation.view', id: 'cli', order: 20, label: 'CLI' },
        CliView,
      ))
      // The Session-scoped child is declared for its kit effect: only an entry
      // with a non-root child receives the SessionProvider seat, and native
      // mode embeds the host Conversation through it.
      // Probe 1.0.48: `home=conversation` mounts the CLI in the host's
      // `main.conversation` single seat (no main panel selected → the native
      // rightbar renders while the CLI stays mounted). Default stays 'panel'.
      const HOME_STATE = { mode: HOME, failed: false }
      const writeHome = mode => {
        try { localStorage.setItem('dsh-cli.home', mode) } catch { /* storage is optional */ }
      }
      let homeConversationDispose = null
      let homeMainDispose = null
      const HomePanel = props => {
        React.useEffect(() => {
          try {
            const layoutNow = serviceOf(ctx, 'layout')
            const snapshot = layoutNow && layoutNow.panelInfo && typeof layoutNow.panelInfo.getSnapshot === 'function'
              ? layoutNow.panelInfo.getSnapshot() : null
            const active = snapshot && snapshot.activePanelId !== undefined ? snapshot.activePanelId : 'unknown'
            document.documentElement.setAttribute('data-cli-active-panel', String(active))
          } catch { /* diagnostic only */ }
          const timer = setTimeout(() => {
            if (!document.documentElement.querySelector('.dsh-cli-root')) {
              homeFallback(new Error('conversation seat rendered no cli root within 3s'))
            }
          }, 3000)
          return () => clearTimeout(timer)
        }, [])
        return h(EMBED_KIT.Provider, { value: props }, h(CliBoundary, { t }, h(CliMulti, props)))
      }
      function installHomeMain() {
        if (homeMainDispose !== null) return
        ctx.slots.inject('main', () => {
          try {
            homeMainDispose = ctx.slots.register({
              name: 'main',
              key: 'cli',
              children: { 'cli.embed.scope': { kind: 'single', scope: 'session' } },
            }, GuardedPanel)
          } catch (error) {
            console.info('[dsh-cli-panel] home: fallback to panel')
            console.info(`[dsh-cli-panel] home register failed: ${error && error.message ? error.message : String(error)}`)
            return () => {}
          }
          return () => {
            const dispose = homeMainDispose
            homeMainDispose = null
            if (typeof dispose === 'function') { try { dispose() } catch { /* already disposed */ } }
          }
        })
      }
      function homeFallback(reason) {
        console.info('[dsh-cli-panel] home: fallback to panel')
        if (reason !== undefined) {
          console.info(`[dsh-cli-panel] home fallback reason: ${reason && reason.message ? reason.message : String(reason)}`)
        }
        HOME_STATE.failed = true
        HOME_STATE.mode = 'panel'
        HOME_RUNTIME = 'panel'
        writeHome('panel')
        const dispose = homeConversationDispose
        homeConversationDispose = null
        if (typeof dispose === 'function') { try { dispose() } catch { /* already disposed */ } }
        installHomeMain()
      }
      function installHomeConversation() {
        try {
          const dispose = ctx.slots.inject('main.conversation', () => {
            try {
              homeConversationDispose = ctx.slots.register({
                name: 'main.conversation',
                priority: -1,
                // The kit only carries `SessionProvider` when the entry declares a
                // session-scope child; without it the embed falls back to renderNative.
                children: { 'cli.embed.scope': { kind: 'single', scope: 'session' } },
              }, HomePanel)
            } catch (error) {
              homeFallback(error)
              return () => {}
            }
            console.info('[dsh-cli-panel] home: conversation')
            return homeConversationDispose
          })
          ctx.effect(() => () => {
            if (typeof dispose === 'function') { try { dispose() } catch { /* already disposed */ } }
          }, 'dsh-cli: home conversation registration')
        } catch (error) {
          homeFallback(error)
        }
      }
      // L9d: the conversation seat is the default. Registering the main panel
      // at the same time made the host select it (activePanelId != null) and the
      // seat never rendered, so conversation mode keeps the original single
      // registration; `/home panel` writes the preference and reloads into the
      // panel entry.
      if (HOME_STATE.mode === 'conversation') installHomeConversation()
      else installHomeMain()
      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register(
        { name: 'conversation.session.header.actions', id: 'cli-open', order: 0 },
        OpenCliButton,
      ))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
        { name: 'sidebar.panellist', id: 'cli', order: 20, label: 'CLI' },
        PanelIcon,
      ))
    }

    return {
      inject: ['slots', 'sessions', 'workspaces', 'locale', 'shortcuts'],
      apply,
    }
  },
  })
}
