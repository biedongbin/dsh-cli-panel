> **本文档冻结于 v1.0.14，现状以 README / REQUIREMENTS 为准。**

# CLI panel

A full-window, terminal-styled view of one Session. The sidebar gains a `>_` entry that selects a central panel occupying the whole middle column instead of the chat column.

## What it does

- Binds one Session through the client session service and subscribes to that Session's contiguous event window.
- Renders the durable log as terminal rows: prompts as `❯`, assistant text as plain lines, tool calls as `⏺ name(args)`, tool output as dim indented text, retries and compaction as dim notes, non-OK turn ends as red notes.
- Three transcript modes, switched from the right end of the status line (right of the version label; a `▾` menu on narrow panes; `Ctrl+Shift+M` cycles) and remembered per session: `native` (the default; the DSH chat surface), `cards` and `log`. All three consume the same `buildRows` row model; only the render layer branches.
  - `native`: user prompts become right-aligned light bubbles (11px radius, at most 82% wide); assistant text is a full-width block in the proportional `system-ui` stack at 14px / 1.72 with 0.6em paragraph spacing. The shared markdown subset renders headings, paragraphs, ordered/unordered lists, blockquotes, bordered tables with an optional zebra stripe, inline code and links; fenced code becomes a framed block with a header bar (language + copy) over `--dsw-alias-bg-layer-1` and a 1px border. Reasoning folds into `<details>` with a grey body. Tool calls are compact cards (`icon + tool name + argument summary`, output folded into `<details>`); edit calls show the file and the coloured diff. Failures and retries are small warning bars. There are no `⏺` / `⎿` terminal prefixes and no new colour tokens: only `--dsw-alias-bg-*`, `-label-*`, `-border-l*`, `-brand-primary` and `-state-*`.
  - `log` renders every row as one terminal line; `cards` groups user and assistant messages into bordered cards and renders the same markdown subset inside them. Tool and output rows stay monospace in both.
- Density follows the Claude Code measurement: the transcript body has no width cap, left padding is 0, right padding is 10px, rows carry no bottom margin and paragraphs are separated by at most one compact gap. The panel exposes one knob, `.dsh-cli-root { --dsh-cli-flow-pad: 0 10px 12px }`, instead of a compact/standard UI switch. Auxiliary readouts (token counts, cache, context ratio) sit at the right edge of the status line.
- One input row: `Enter` sends a prompt, `Shift+Enter` and `\`+`Enter` break the line, `?` on an empty box opens a read-only shortcut sheet (the Claude Code General page, verbatim; `Esc` or `?` closes), and `Escape` only clears an idle draft on the second press inside 500 ms — a single press just opens that window, while a double press on a running turn cancels it. A line beginning with `/` is executed as a slash command against the Session instead of being sent to the model.
- The header switches sessions; with no selection the panel lists recent Sessions.
- Built-in commands, handled locally so they can open pickers: `/status` opens a sectioned panel (session / model / context / version / limits, with "not exposed by the host" where a projection is missing); `/rename <title>` renames and pins the session title; `/resume` opens the session picker; `/rewind` lists user messages and branches at the chosen one; `/branch` forks at the end of the conversation (`sessions.fork({ sessionId, atSeq })`), echoes the Claude Code wording, switches to the child and renames it to `<title> (Branch)`; `/usage` and `/context` read the `tokenUsage` / `contextPressure` / `contextBreakdown` projections (with the older `tokenMeter` / `usage` / `context` keys as fallbacks) and say so when a value does not exist; `/diff` lists every edit call of the loaded session through the shared `editSummaryOf`; `/copy [n]` copies the n-th newest reply; `/model` opens the model picker; `/effort` lists the catalogue's `reasoning.efforts` for the selected model; `/focus` keeps only the last prompt and its final answer and remembers that per session in `localStorage['dsh-cli.focus.<sessionId>']`; `/plan` reads the `plan` projection plus the newest todo list. `/help` groups the commands (session / display / input / diagnostics / not implemented) and states that `!` shell mode is not implemented because it needs a new host execution route. Any other `/line` is forwarded to the Host command registry.
- `Ctrl+R` and `⌥P` are registered through the shortcut service, so macOS no longer inserts `π`.

## Limits in this version

- A root-level panel cannot read the Conversation's "current Session", so the panel opens the most recently updated Session and keeps its own selection afterwards.
- Only the loaded event window is shown; older history is not paged in yet.
- `/rewind` branches with `sessions.fork({ atSeq })`; it does not truncate the log in place and does not restore files.
- Live assistant chunks, reasoning, diffs, images, attachments, and `@` references are not rendered yet.
- An `html` fenced block renders inline in card mode inside a sandboxed iframe (`sandbox="allow-scripts"`, no same-origin), with an `open` control that hands the fragment to the browser tab as a `data:` URL.
- Card mode routes clicks to the right panel: `http(s)` URLs open the `browser` tab, while file paths (absolute and `~/`) open the document tab through a **session-scoped** address: `dsh-resource://file/session/<sessionId>/<path>`. A path outside the session cwd keeps its absolute spelling with one extra `/` after the session id (`…/session/<sid>//tmp/x.html`); the `absolute` scope has no tab type that claims it (it throws `no registered tab type claims`). Log-mode rows linkify bare URLs and absolute paths through the same two routes.
- `Open with` is not implemented by this plugin: it comes from the shipped document tab and the open-in-app plugin, so it appears only if those are mounted.
- `native` is now the default transcript mode; a session that never stored a choice opens native, and any stored choice (`native` / `cards` / `log`) is kept.
- Closing the last tab (or `Switch session`) stops the automatic pick, so the panel stays on the picker instead of reopening the most recently updated Session.

The in-column `CLI` view does not answer the global shortcuts, so both entry points can be mounted without drawing the history or model overlay twice.

A tab strip above the transcript keeps the Sessions opened in this panel and ends with `+`, which creates a Session in the same directory as the Session in view (the plugin's own default workspace when there is none); the button title names that directory. (up to eight, oldest dropped); `New` adds one, `×` closes one, and the tabs survive panel switches.
- `Cmd+R` is additionally bound to the history search on macOS where the platform lets go of it; a rejected binding is logged, never fatal.
- `New` on the panel header creates a fresh Session in the same workspace and switches the panel to it; `Switch session` opens the picker. The panel never moves the conversation column.
- `Tab` completes the highlighted `/` entry into the input and keeps focus in it; the palette never lets Tab move focus to the surrounding chrome.
- `Escape` clears the draft; a second `Escape` within 500 ms cancels the running turn through `session.cancel()`.
- Host-registered slash commands are not discoverable from the client: `ctx.commands.list(agent)` needs an agent, and a route has none, so the palette lists built-in commands plus skills only.
- `Ctrl+R` opens reverse search over locally typed lines and the loaded prompts, with the Host's cross-session hits. The overlay header shows the current scope and `Ctrl+S` cycles `everywhere / session / project`; session and project are filtered client-side on the `sessionId` and `cwd` fields the Host route already returns. Every Host hit is prefixed with a relative age (`45s ago`, `1m ago`, `1h ago`, `3d ago`). `⌥P` opens the model picker: it reads `session/modelCatalog`, lists every provider/model, and switches through `session.selectModel`.

## Verification record

`npm run check` runs four checks and all pass: client-module syntax, Host syntax, a client smoke test (module loads, `apply` registers two shortcuts with six profiles each, the `main` panel, the header button and the sidebar entry), a Host smoke test (command registers and writes the probe), and the render harness. The harness clicks every rendered link and records the right-panel calls: a path becomes a session-scoped `dsh-resource://file/session/<sid>/Users/me/report.html` address, and a URL becomes `openTab('browser', …)`.

The harness also presses `Escape` twice against a running fake turn (exactly one `cancel()` call) and against an idle one (no call at all), which is the new single/double-press split.

The Host half serves `GET /api/dsh-cli/catalog` through `ctx.webServer.register`; it returns the globally enumerable skill catalog from `ctx.skills.list()`. The client fetches it when the `/` palette opens and lists skills beside the built-in commands; picking one inserts a prompt asking for that skill. `curl` against a live instance returns `200` with the real catalog, and the palette was read in the browser showing the five commands plus the skill group.

Verified in a real browser against an isolated `dsh` instance (v2.0): the sidebar entry opens the panel, the header shows the version, `Ctrl+R` opens reverse search and `Escape` closes it, `Alt+P` opens the model picker, and typing `/` opens the command palette with `/status /rename /resume /rewind /help`. That run also found two real defects now fixed: the Host half was missing `inject = ['commands']`, and the client half was missing the dotted `remote.session` injection, which crashed the panel the first time the model picker opened.

The address is accepted by contract: the shipped document preview declares `patterns: ['dsh-resource://file/[\s\S]+']`, which matches every `dsh-resource://file/…` address; the `absolute` scope itself is not claimed by any tab type, so this plugin only builds session-scoped addresses (`dsh-resource://file/session/<sid>/<path>`, with the absolute spelling preserved behind an extra `/` for paths outside the cwd). `Open with` likewise comes from `dsh-client-ui-open-in-app`, which registers into `sidebar.right.tab.document.actions`; any file opened in that tab gets those actions.

What no static check can settle: that the real Desktop session renders the same, with a real file path from a real turn.

## Panel lifetime and ownership

Each `CliPanel` creates a sink in an effect and registers it in the module-level route table (`PANEL_SINKS: panelId -> sink`); the old `PREVIEW_SINK` / `LOCAL_SINK` / `NOTICE_SINK` globals are gone. The sink carries `preview`, `local`, `notice`, `isAlive()` and `track(controller)`. `OPEN.file` reads the sink for `activePanelId`, starts its fetch with an `AbortController` registered through `track`, and every `.then` checks `isAlive()` before touching state.

`useAlive()` returns a `createAliveGate()` with `alive`, `isAlive()`, `guard(fn)`, `track(controller)`, `signal()` and `dispose()`; unmount disposes the gate and aborts tracked controllers. All async continuations that can outlive a panel (model catalogue, model selection, session creation, forks, directory listings, `/commands`, `/catalog`, `/doctor`, `/effort`, `/probe`, `/branch`, `/clear`, `/compact`, `/rename`, submit, send-now, rewind) check the gate after awaits.

`activePanelId` is the top of `PANEL_STACK`, not the oldest Map key; focus/mousedown and session-open push a panel, unmount removes it and falls back to the previous top. `PANEL_CTX` and `CURRENT.cwd` are written from an effect, never during render. The splitter's mouseup path also listens for `blur` and `pointercancel`, so a drag that ends outside the window still releases `document.body.style.cursor`.

`CliPanel` itself is a composition shell (590 lines): `useSessionBinding`, `useDraftAndHistory`, `useOverlayHost`, `useHud`, `usePanelActions`, plus the `Transcript`, `InputBar`, `HudBar`, `PaneTabs`, `PaneBar` and `SessionPicker` components. The dispatch tables remain the only source for modes, commands, overlays and keys.

## Registry checks

The four dispatch tables live at file scope (`MODES`, `COMMAND_SPECS`, `OVERLAY_SPECS`, `KEY_SPECS`) and are exported to Node through `globalThis.__DSH_CLI_REGISTRY__`. `test/registry.mjs` imports `client.js` directly and asserts that all 24 commands have callable `run` functions and are covered by the table-generated `/help`; that all 10 overlays resolve a title and body (unknown ids resolve to nothing); that `Ctrl+R` and `Opt+P` are each declared once; and that every mode projects through the table with unknown ids falling back to `native`. The panel supplies live state through explicit `cmdCtx`, `overlayView` and `keyCtx` objects, so the tables themselves stay free of React and of module-level panel state.

## Core checks (Node can import the panel file)

The pure core is a top-level `CORE` IIFE in `client.js` with three exits: the CommonJS `module.exports`, `globalThis.__DSH_CLI_CORE__`, and the guarded `window.__ModuleLoader__.load(...)` used by the host. `test/core.mjs` therefore runs `import('../client.js')` under plain Node (no `window`, no React, no fake hook runtime) and asserts the exact functions the panel executes: `buildRows` (system-injection filtering, transient/settled dedupe, tool durations, turn stamping, the 600-row tail, failed-tool red rows), `markdownBlocks` (headings, paragraphs, lists, quotes, fenced code with language/copy, tables, inline code, http/path routing), `groupRows`, `ansiSegments`/`stripAnsi`, and the text helpers. The markdown functions take `h` plus a `links`/`options` object, so the test passes `(type, props, ...children) => ({ type, props, children })` and inspects the element tree directly.

`test/render.mjs` mounts the panel with a minimal hook runtime, a fake Session (two user messages, two assistant messages — one carrying a heading, a table, a path, a URL and an `html` fence, the other a reasoning block and a `js` fence — an edit call and a bash call with their outputs), and renders it to HTML in all three modes. It then asserts, with real `throw`-style failures rather than logs: native renders a right-aligned user bubble, a copy button inside the code frame, a `<table>`, and compact tool cards with a collapsible output and no `⏺` / `⎿` terminal prefixes; the same content tokens (prompt, heading, table cell, path, code) appear in all three modes with the prompt exactly once; double Escape cancels a running turn exactly once and an idle one not at all; `\`+Enter breaks the line instead of sending; `?` opens and closes the shortcut sheet; and the source still declares `cleanText` before the queue branch and retires only the sent queue entry on `turn/end`. `docs/assets/mode-log.png` and `docs/assets/mode-cards.png` are screenshots of the log and cards transcripts.

## Diagnostics

The Host half registers one command, `dsh-cli-probe`, and the panel runs it once per page load after a Session opens. It appends `time, pid, agent id, version` to `/tmp/dsh-cli-probe.log`. It exists so a panel that mounts but looks wrong still leaves evidence outside the window, and it is safe to delete together with the caller in `client.js`.

## Two entry points

`main` key `cli` (the sidebar `>_` button) owns its Session, lists recent ones when nothing is open, and can create a new one (`remote.session.create`) so the panel is not tied to the conversation column. `conversation.view` id `cli` renders the same panel inside the middle column for whatever Session that column shows, so the CLI follows the current conversation without a picker; that variant hides the session switch.

## Where it registers

| Slot | Identity | Purpose |
| --- | --- | --- |
| `main` | key `cli` | the panel |
| `sidebar.panellist` | id `cli` | the sidebar button that selects the panel |
| `conversation.view` | id `cli` | the in-column variant that follows the current Session |
