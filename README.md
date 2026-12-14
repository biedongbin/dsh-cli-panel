<h1 align="center">dsh-cli-panel</h1>

<p align="center">
  <b>A Claude Code-shaped terminal workspace for DeepSeek Harness.</b><br>
  Full-window panes, one scrolling transcript, one input row, keyboard first.
</p>

<p align="center">
  <a href="README.md"><b>English</b></a> | <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img alt="release v1.0.82" src="https://img.shields.io/badge/release-v1.0.82-blue?style=flat-square">
  <img alt="license: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square">
  <img alt="1,459 test assertions" src="https://img.shields.io/badge/tests-1459%20assertions-brightgreen?style=flat-square">
  <img alt="platform macOS" src="https://img.shields.io/badge/platform-macOS-lightgrey?style=flat-square">
  <img alt="DSH 0.2.2-rc.5" src="https://img.shields.io/badge/DSH-%E2%89%A5%200.2.2--rc.5-blueviolet?style=flat-square">
  <img alt="GitHub stars" src="https://img.shields.io/github/stars/biedongbin/dsh-cli-panel?label=stars&style=flat-square">
  <img alt="GitHub issues" src="https://img.shields.io/github/issues/biedongbin/dsh-cli-panel?label=issues&style=flat-square">
  <img alt="CI" src="https://github.com/biedongbin/dsh-cli-panel/actions/workflows/check.yml/badge.svg">
</p>

> The release / tests / license / platform / DSH badges are still static and updated by hand with each release; the stars, issues and CI badges are live.

---
> The CLI runs as a **panel** by default, so the host conversation view is unaffected. `home=conversation` (`?cliHome=` / `#cliHome=` / `localStorage["dsh-cli.home"]` / `/home conversation`) is an **opt-in** shape that takes over the conversation area of **every** session.

## What it is

**dsh-cli-panel** is a client plugin for [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) (DSH) that replaces the chat surface with a terminal-shaped workspace: a full-window panel, a continuous transcript, a single input row, and keyboard-driven everything. Sessions, tools, permissions and persistence stay DSH's own — the plugin is the surface, not a second runtime.

It is a real, iterated plugin: 1.0.0 is the first public release and corresponds to the internal iteration **6.15.4**; the release notes explain the renumbering. There is no npm package and no build step — this repository is the artifact.

## Demo

<p align="center">
  <img src="docs/assets/demo.gif" alt="dsh-cli-panel demo: prompt, markdown table and code copy, Ctrl+R history search, / palette, ? key sheet, cards/log/native modes" width="900">
</p>

A prompt answered with a markdown table and a framed code block, `Ctrl+R` reverse history search filtered to `sleep`, the `/` palette, the `?` shortcut sheet, then a walk through the cards, log and native transcript modes. Captured on an isolated DSH instance at 1440×900 and cropped to the panel, **sampled at ~10 fps from real screenshots — it is a frame sequence, not a screen recording**; the model wait between send and reply is cut out. The status line in the clip reads `v6.15.4` because it was captured during the 6.15.4 internal iteration; this release stamps `v1.0.82`.

| Cards mode | Log mode |
| --- | --- |
| <img src="docs/assets/mode-cards.png" alt="cards transcript mode with one card per message" width="440"> | <img src="docs/assets/mode-log.png" alt="log transcript mode with ANSI colour and a folded tool group" width="440"> |

| Split panes | In-panel file preview |
| --- | --- |
| <img src="docs/assets/split-panes.png" alt="three panes side by side, each bound to a different session" width="440"> | <img src="docs/assets/file-preview.png" alt="in-panel file preview with line and byte counts" width="440"> |

*All stills are captures of the real app, taken during the 6.x internal iterations.*

## Features

### Three transcript modes

The same session can be read three ways; the chips in the pane header switch modes per session, and the choice is persisted.

- **`native`** (default) — the harness's own Conversation, embedded in the panel through the `conversation.content` factory slot (variant `embedded`): the same bubbles, markdown, code blocks, tool cards and timestamps as the chat surface, rendered by the host rather than by this plugin. When that seat is unavailable, throws, or the host variant changes, the panel falls back to its own native renderer (still shipped); `?cliEmbed=0` or `localStorage['dsh-cli.embed'] = '0'` forces the fallback. The embedded view is **full width and left aligned** (the host's `min(100% - 32px, 920px)` centred column and its 24px scroll gutter are cancelled; only a 14px gutter remains); its transcript viewport **ends at the composer's top edge** (`embedRect.bottom === composerRect.top`, measured gap 0px); image attachments render through the host gallery, falling back to `renderNative` + `/api/dsh-cli/attachment` when the host paints zero `<img>` while our model carries image rows; switching to cards/log **unmounts** the embed (`data-native-embed="none"`) before remounting on native.
- **`cards`** — each message or tool call is a card; ANSI colour, diff numbers and anchors survive.
- **`log`** — the classic terminal log: `❯` prompt prefix, ANSI colour, tool bursts folded into one row.

Cards and log are projections of one row model (`buildRows`); native is the host Conversation and is owned by the harness. Switching never drops the session, and the user prompt appears exactly once. The switcher sits in the composer bar, right of the input and left of the model chip (`原生 / 卡片 / 日志`); under 700px it folds into a `▾` menu, and `Ctrl+Shift+M` cycles the three modes from the input box or the page.

### Panes and splits, up to 3×3

- The panel is a full-window surface reachable from four entries: the sidebar **CLI** row, the `>_` button in a conversation header, the **CLI** tab in a conversation view, and the main panel. The **CLI tab in a conversation view is a deliberately simplified view**: transcript, input, overlays and settings only; multi-pane layouts, the host chrome buttons (`…`/`▯`) and the right sidebar live in the sidebar panel entry.
- Drag a session tab to a pane edge to split; drag the splitter to resize. The pane limit is **9** (a 3×3 grid); stacked and side-by-side splits are both supported.
- Every pane owns its own tab group, active session, transcript mode and draft. Switching, renaming or rewinding a session in one pane does not disturb the others.
- The `＋` button in the pane bar opens the session picker for that pane; splitting is a drag of a session tab onto a pane edge, and each pane's draft survives page switches, session switches, overlay open/close and splits.

### Keyboard first

`KEY_SPECS` holds **21** bindings. The ones you will use hourly:

| Binding | What it does |
| --- | --- |
| `Ctrl+R` (macOS) / `Ctrl+Shift+R` | Reverse history search across sessions, with relative timestamps; the highlighted row shows the whole prompt inline (wrapped over lines) instead of opening a separate preview block. `Ctrl+S` cycles the scope *everywhere → session → project* while the search is open |
| `Opt+P` / `Alt+P` | Model picker (the handler also accepts the `π` some macOS layouts emit) |
| `Esc` / `Esc Esc` | A single `Esc` opens a 500 ms window and nothing else; the second press cancels a running turn, or clears an idle draft |
| `Ctrl+C` / `Esc` | While a `!command` runs: interrupt the local shell job (`Esc` only when no overlay is open) |
| `Ctrl+O` | Expand or collapse every foldable row, diff rows included |
| `Ctrl+G` | Jump to a turn (turn list overlay) |
| `Ctrl+T` | Todos overlay |
| `Ctrl+L` | Clear the view |
| `\` + `Enter` | Insert a newline instead of sending (`Shift+Enter` also works) |
| `?` | Shortcut sheet, on an empty composer |

`Ctrl+R` searches every session, not just this one; the header shows the current scope and `Ctrl+S` cycles it, each row carries a relative timestamp, and `Enter` puts the selected prompt back in the composer.

The full table is under [Usage](#usage).

### One input row

- **Drafts persist.** A draft is stored per pane and per session; closing the panel, switching sessions, opening an overlay or splitting a pane does not lose it, and `↑`/`↓` walk prompt history while keeping the unsent draft aside.
- **Images paste.** `Ctrl+V` attaches images as thumbnail chips; the textarea carries one **visible** `▣` character (U+25A3) per image — one image, one character — so `Backspace` at a placeholder removes exactly that attachment. Drafts and prompt history store `{text, images}`; a legacy string still reads back.
- **Long pastes fold.** A long paste collapses to `[pasted #N]` in the composer and expands back on send. The original text lives in memory only — after a page reload the panel asks you to paste again instead of sending the placeholder.
- **`/` opens the command palette** (built-in commands plus host commands and skills); `Tab` completes the highlighted entry, `Enter` runs a full `/command` immediately.
- **`@` completes file paths** through the host's workspace directory service (when the host does not expose it, the overlay says so instead of failing silently), and a clicked path is previewed inside the panel with line and byte counts — directories and missing paths say so.

### Local shell (`!command`)

`/shell status|on|off` is the switch. The host is the only authority — every `!` line reads the switch back before running — and the switch file (`~/.dsh/profiles/desktop/dsh-cli.shell.json`) is **fail-closed**: missing, corrupt or unreadable means off. While it is off a `!` line only prints `shell is off — type /shell on to enable it`; nothing runs and no prompt is sent.

A `!command` line runs on your machine through five host routes: `GET /api/dsh-cli/shell/state`, `POST /api/dsh-cli/shell/enable`, `POST /api/dsh-cli/shell`, `GET /api/dsh-cli/shell/stream?id=` and `POST /api/dsh-cli/shell/kill`. The host runs `/bin/bash -lc <cmd>` detached in the pane's cwd, caps output at **1 MB**, kills a job after **300 s**, and kills it with **SIGKILL** as soon as the stream drops. The command line and its output live in the transcript only: they never enter the conversation context, never call `prompt`, and never write `dsh-cli.history.*`. Only a single leading `!` counts — `!!x` and a lone `!` are ordinary prompts.

The row is painted by `renderShell` in all three modes: `chunk` events append to the same row as they arrive, and `exit` / `error` close out the footer. The command line is `! pwd`, output sits under the `  ⎿  ` gutter, stderr uses the error colour, and the footer is `(exit 0 · 12ms)` in the secondary colour; a non-zero exit or a failed start turns the footer red, and hitting the 1 MB cap appends `(output truncated)`. Above **200** output lines the row keeps the first 20 and folds the rest behind `… +N lines`.

While a command runs, `Ctrl+C` — or `Esc` when no overlay is open — sends the kill request and the footer becomes `(interrupted)`; closing the pane closes the `EventSource` and sends a `keepalive` kill, so no orphan process is left behind. `/shell on` prints a warning line: `Local shell enabled: a !command runs directly on this machine. Its output stays out of the conversation context.`

### Sidebar session list (optional)

The host's session browser can be replaced by a three-layer list: pinned sessions, one group per project, and an archived section. **It is off by default** — after an upgrade the sidebar is the host-native list until you ask for ours.

`/sidebar cli` installs it for the running app and persists the choice; `/sidebar host` restores the host browser; `/sidebar` prints the current value and the usage. The same switch is `localStorage['dsh-cli.sidebar']` (`'cli'` or `'host'`). Implementation-wise the plugin registers into the host's single `sidebar.workspaces` cell at `priority: -1`; the host registration stays at the default 0, so disposing ours puts the host list back in the same seat. The brand row, panel icons, New Session, Settings and footer are untouched.

The list is built by the pure `CORE.sidebarSections`: the pinned layer comes from `pinnedSessionIds` (newest first), groups come from `workspaces.items` with the current project's cwd first and the rest by newest session, members keep the host's saved `workspace.sessionIds` order, and the archived layer follows `archivedSessionIds` (collapsed by default, fold state in `dsh-cli.sidebar.archive`). Rows are 28 px tall with a 13/20 title, a relative timestamp, and a green dot while the session runs; `title` wins over `displayTitle` because DSH has no separate customTitle field. A click opens the session through the host's own `uiWorkspace.openSession`; right-click or `⋯` offers Rename (inline input), Pin/Unpin, and Archive/Restore. Dragging a row within its project calls `workspaces.insertSessionBefore` and persists; cross-project drags are refused with a notice because the host exposes no move-between-projects API.

Every failure path restores the host list and logs `[dsh-cli-panel] sidebar: fallback to host`: a throwing registration (we never take over), a React error boundary around our entry, or three seconds without a rendered list. The fallback also writes the switch back to `host`, so a crash can never leave someone stuck on the optional list. `window.__DSH_CLI_SIDEBAR_CRASH__ = true` (or `?sidebarCrash=1`) is the diagnostic that exercises the boundary.

### A local queue

Messages sent while a turn is running are queued locally, not dropped into the session. At the end of the turn the queue is merged into one message — entries separated by a blank line — and delivered in order. Each queued line can also be sent on its own right away or deleted (`Ctrl+Enter` sends the first queued line). A row is retired only after its prompt call succeeds, and a per-row guard stops a double send.

### The host half

The plugin also registers a small host half:

- **Ten exact routes** — the original five `/api/dsh-cli/search`, `/attachment`, `/commands`, `/file`, `/catalog`, plus the five local-shell routes (`/shell/state`, `/shell/enable`, `/shell`, `/shell/stream`, `/shell/kill`).
- **The local shell is opt-in and fail-closed** — the switch is the plugin's own `dsh-cli.shell.json`, never the host configuration; a missing, corrupt or unreadable file means disabled.
- **`/file` is whitelisted**: only regular files whose `realpath` lands under `$HOME`, the host's current working directory, or `/tmp` are served. Anything else is `403`; directories, FIFOs and devices are `400`; files above **256 KiB** are `413`; errors echo the basename only.
- **`/search` scans, it does not index**: it walks the session store for the last **30 days** (up to **150** files per query, **60** hits with at most 3 per session, **8 MB** decompressed per file) and reports `truncated` when a file hits the cap.
- The client bundle is a **single file with no dependencies and no build step**; React is injected by the host. That is the platform contract in the manifest, not a style choice.

## Install

**Requirements:** the DeepSeek Harness desktop app on macOS, DSH `>=0.2.2-rc.5 <0.3.0` (declared in `engines`), and Node.js only if you want to run the test suite.

The bundle is not on npm yet, so install it from a checkout.

**Option A — link the checkout into the desktop profile (this is how it is developed):**

```bash
git clone https://github.com/biedongbin/dsh-cli-panel ~/workspace/dsh-cli-panel
ln -sfn ~/workspace/dsh-cli-panel ~/.dsh/profiles/desktop/node_modules/dsh-cli-panel
```

**Option B — plugin manager:** open **Plugins → Add plugin**, point it at the absolute path of this directory, install and enable `dsh-cli-panel`.

**Then quit the app completely (`Cmd+Q`) and start it again.**

> **Reloading the page is not enough.** The client plugin is read once at app start, so a changed `client.js` only appears after a full quit-and-relaunch. If a code change seems to have no effect, this is why.

**Verify:** a `CLI` row appears in the sidebar, and the panel's status line shows the build version — `v1.0.82` in this release.

## Usage

### Keyboard

`KEY_SPECS` has 21 rows; five of them are dispatch rules (the picker `Esc`, the overlay `Esc` outside the composer, per-overlay keys, the image-preview keys, and the shell-interrupt rule) rather than standalone shortcuts, and they are listed here so the count matches the registry.

| # | Binding | Surface | What it does |
| --- | --- | --- | --- |
| 1 | `Esc` | window | Close the session picker |
| 2 | `Esc` | window | Close the open overlay when focus is outside the composer |
| 3 | `Ctrl+R` / `Ctrl+Shift+R` | composer, window | Reverse history search |
| 4 | `Opt+P` / `Alt+P` | composer, window | Model picker |
| 5 | overlay keys | composer | Per-overlay keys: `Esc` closes, arrows move, `Enter` picks |
| 6 | `?` | composer (empty) | Shortcut sheet |
| 7 | `Ctrl+G` | composer, window | Jump to a turn |
| 8 | `Ctrl+T` | composer, window | Todos / tasks overlay |
| 9 | `Ctrl+O` | composer, window | Expand or collapse all foldable rows |
| 10 | `Ctrl+S` | composer | Stash the draft, or restore the last stashed draft |
| 11 | `Ctrl+L` | composer, window | Clear the view |
| 12 | `Ctrl+C` | composer (non-empty) | Clear the draft |
| 13 | vim keys | composer (with `/vim` on) | `Esc` normal mode; `i` `a` `h` `l` `0` `$` `x` |
| 14 | `↑` / `↓` | composer | Walk prompt history at the text edges, keeping the unsent draft |
| 15 | `Tab` | composer | Complete the highlighted command or skill |
| 16 | `Ctrl+Enter` / `Cmd+Enter` | composer, window | Send the first queued line now |
| 17 | `Enter` | composer | Send; `\`+`Enter` and `Shift+Enter` insert a newline |
| 18 | `Esc` `Esc` | composer | 500 ms window; the second press cancels a running turn or clears an idle draft |
| 19 | `Esc` / `←` / `→` | preview layer | Close the large image, or step between the images of one message |
| 20 | `Ctrl+Shift+M` | composer, window | Cycle the transcript mode: native → cards → log |
| 21 | `Ctrl+C` / `Esc` | composer, window | Interrupt a running local `!command` (`Esc` only while no overlay is open) |

### Slash commands

28 built-in commands, grouped the way `/help` groups them. Any other `/line` is handed to the host's command registry.

**Session (7)**

| Command | What it does |
| --- | --- |
| `/new` | Start a new conversation in the current directory |
| `/resume` | Switch session |
| `/rename` | Rename the session |
| `/rewind` | Branch from a message |
| `/branch` | Branch at the end of this conversation |
| `/clear` | Clear the view |
| `/compact` | Compact the context (needs a host write channel — see [limits](#compatibility-and-limits)) |

**Display (12)**

| Command | What it does |
| --- | --- |
| `/status` | Session status |
| `/usage` | Cost and usage summary (tokens; no money — see limits) |
| `/context` | What fills the context |
| `/cost` | Token usage of this session |
| `/diff` | List the edits of this session |
| `/copy` | Copy the last reply (`/copy 2` for the one before) |
| `/focus` | Toggle the focus view |
| `/model` | Open the model picker |
| `/effort` | Show the model effort options |
| `/plan` | Show the current plan |
| `/vim` | Toggle vim keys (`Esc` · `hjkl` · `x` · `i`/`a`) |
| `/export` | Copy the visible transcript |

**Input (1)**

| Command | What it does |
| --- | --- |
| `/help` | List commands, grouped |

**Diagnostics (6)**

| Command | What it does |
| --- | --- |
| `/doctor` | Check the panel wiring |
| `/jobs` | Probe host projections for jobs and subagents |
| `/probe` | List session methods and snapshot keys |
| `/init` | Draft a project brief prompt |
| `/shell` | Local shell switch for `!command`: `status`, `on`, `off` |
| `/settings` | full-screen settings page | yes |
| `/home conversation\|panel` | choose where the CLI lives (reload applies) | yes |
| `/sidebar` | Optional three-layer sidebar list: `cli`, `host`, `status` |

## Compatibility and limits

All Host routes require the browser session issued by the Host (no credential -> 401/403); credential-like paths (`~/.dsh`, `~/.ssh`, `*.pem`, `.env`, …) are refused with 403. 

These are host boundaries, not open bugs. They are listed so nobody promises otherwise:

| Limit | Why |
| --- | --- |
| Cross-session search is a file scan | DSH exposes no global index; `/api/dsh-cli/search` walks the last 30 days of session files and flags `truncated` |
| A file-card click hands the session to the native right sidebar | The host renders rightbar content only while no `main` panel owns focus, so a changed-file card returns focus to the host session and opens the file there; the CLI panel comes back from the sidebar and says where the file went. Inline path links inside the transcript still use the in-panel preview (`/api/dsh-cli/file`) |
| `/compact` and `Shift+Tab` permission cycling are unavailable | The host exposes no write channel for them |
| `/usage` shows tokens, not money | The host exposes a token projection only |
| Reasoning blocks report characters, not durations | The event stream carries no reasoning start/end timestamps |
| No file-level rewind | There are no file snapshots; rewinding branches the conversation |
| No background task / subagent panel | Only the `plan` projection exists |
| Panes cannot be drag-reordered | Two implementations lost layout or never received events; both were reverted |
| The optional sidebar list cannot move a session between projects | The host exposes `insertSessionBefore` only inside one Workspace, so cross-project drags show a notice instead of writing |
| There is no delete-session API | Archive is the closest host-supported action, so the row menu offers Archive/Restore only |
| The optional sidebar list shows grouped sessions only | Ungrouped sessions and projects with no visible session have no layer; the host browser still shows them when the switch is `host` |
| A long paste lives in memory only | After a page reload the panel asks for the paste again instead of sending the placeholder |
| A client change needs a full app restart | The bundle is read at startup; page reloads do not reload it |

## Checks

```bash
npm run check                                              # syntax + smoke + host + core + registry + render
scripts/audit.sh 52050                                     # isolated instance, prints a token URL
node scripts/verify-history.mjs --port 52050 --token <tok>  # real browser: Ctrl+R keeps human prompts, drops host notices
node scripts/verify-settings.mjs --port 52050 --token <token>   # 设置页 10 项验收（S1–S10，含真实鼠标开通配方）
node scripts/verify-input.mjs --port 52050 --token <token>   # 输入与历史：Enter 排队/连按/换行、Ctrl+R 隐藏子会话（P0）
node scripts/verify-render.mjs --port 52050 --token <tok>   # real browser: 58 checks incl. O1-O3 for the sidebar switch
```

## Architecture

```
index.js    host half: probe command, 10 exact routes, /file whitelist
client.js   client half: pure core, four registries, React components, apply(), optional sidebar list
search.js   host-side cross-session search (8 MB cap per file)
```

- **`CORE`** — a top-level IIFE with no React, DOM or host access: text/clip helpers, the neutral `buildRows` cells and the three view-model builders, `ansiSegments`, markdown rendering. Node can `import('./client.js')` and read `globalThis.__DSH_CLI_CORE__`, so the tests exercise the same functions the panel runs.
- **Four registries** — `MODES` (3), `COMMAND_SPECS` (26), `OVERLAY_SPECS` (11), `KEY_SPECS` (21). They hold no panel state; every runner receives an explicit context built per render.
- **Optional sidebar list** — `CORE.sidebarSections` is a pure projection (pinned / workspace groups / archived); the entry registers at `priority: -1` in `sidebar.workspaces` only while `localStorage['dsh-cli.sidebar'] === 'cli'`, and every failure path disposes it so the host browser returns.
- **`useAlive`** — one lifecycle gate; async paths (`openResource`, model catalog, session create/fork, `/commands`, `/catalog`) check it before `setState`, so an unmounted pane cannot write.
- **`rowsOfEntry` / `buildRows`** — the shared data layer: neutral cells plus a stable `rowId`. Cards and log build their own rows (`buildCardRows` / `buildLogRows`) and render them; expansion state is one Set per mode. Native embeds the host Conversation (`renderFactorySlot('conversation.content', { variant: 'embedded' })` under a pane-owned `SessionProvider`) and keeps `renderNative` as the fallback.
- **Single file, no dependencies, no build step** — the manifest contract; React is injected by the host. The module has dual exits so the same file serves the browser and Node tests.
- **Requirements** — [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) is the single source of truth for every requirement and its acceptance criteria (Chinese).

## Project stats

| Metric | Value | Source |
| --- | --- | --- |
| Release | 1.0.82 | this release |
| Test assertions | **1,459** — core 425, registry 504, render 530 | `npm run check`; render count per `test/render.mjs` |
| Claude Code parity, slash commands | **65.7 %** (23 of 35 alignable) | parity measurement on 6.9.5 → 6.10.3 |
| Claude Code parity, shortcuts | **84.6 %** (11 of 13 alignable) | parity measurement on 6.9.5 → 6.10.3 |
| Transcript modes | 3 — native, cards, log | `MODES` |
| Panes per window | up to 9 (3×3) | `client.js` split limit |
| Host routes | 10 | `index.js` |
| Built-in slash commands | 26 | `COMMAND_SPECS` |
| Overlays | 11 | `OVERLAY_SPECS` |
| Keyboard bindings | 21 | `KEY_SPECS` |
| `client.js` | 15,683 lines | `wc -l` |
| Translation keys | 302 | `test/smoke.mjs` |

Counts live in the table above, are updated by hand with each release, and are verified in CI; run `npm run check` for what this checkout actually produces.

Parity was measured against Claude Code v2.1.332 on builds 6.9.5 → 6.10.3 and has not been re-measured for 1.0.0; only user-observable behaviour counts, and capabilities the host cannot expose are kept out of the denominator.

Reproduce the numbers:

```bash
npm run check
```

It parses both halves, loads the client module under a stub loader, runs both `apply` halves against fakes, then imports the pure core and the four registries for 1,459 assertions. CI also runs `node scripts/check-docs.mjs`, which reconciles the assertion counts and the `client.js` line count in this README with the suites.

## Community

- **Bugs and feature requests:** [open an issue](https://github.com/biedongbin/dsh-cli-panel/issues) with what you did, what you expected and what happened; a screenshot or the `/help` output helps.
- **Contributing:** fork → make the change → `npm run check` must be green → open a pull request. One logical change per PR; do not reformat `client.js` wholesale.
- **Code of conduct:** be decent — assume good intent, critique the code, not the person.
- **Discussion:** open-ended questions and setup help go to [GitHub Discussions](https://github.com/biedongbin/dsh-cli-panel/discussions).

## License

[MIT](LICENSE).

MIT covers the plugin source; DeepSeek Harness itself and the Claude Code interaction model it borrows from remain under their own terms.

## Acknowledgements

Built on DeepSeek Harness. The interaction habits (transcript shape, key bindings, slash commands) follow Claude Code; this project is not affiliated with Anthropic.
