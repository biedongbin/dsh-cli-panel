# 架构文档 · dsh-cli-panel

## 总体形态

一个 bundle，两半。

```
dsh-cli-panel/
├── package.json        dsh.bundle.patch + dsh.client（web、immediately）
├── cordis.patch.yml    插入 Host 插件行
├── index.js            Host：探测命令、5 条 exact 路由、/file 白名单
├── client.js           Client：纯核心（顶层 CORE）+ 插槽、面板、输入、状态行
├── test/               语法、冒烟、纯核心、渲染台
└── docs/
```

## Host 半边

- `inject = ['commands', 'skills', 'webServer']`。
- 注册 `dsh-cli-probe`：面板每个页面加载周期调一次，Host 把 `时间 / pid / agent / 版本` 追加到 `/tmp/dsh-cli-probe.log`，用于在看不到界面时也能拿到运行时证据。
- 五条 exact 路由由一张表统一注册：

```js
const ROUTES = [
  { path: '/api/dsh-cli/search',     label: 'dsh-cli: search route',     handler: searchHandler },
  { path: '/api/dsh-cli/attachment', label: 'dsh-cli: attachment route', handler: attachmentHandler },
  { path: '/api/dsh-cli/commands',   label: 'dsh-cli: command route',    handler: … },
  { path: '/api/dsh-cli/file',       label: 'dsh-cli: file route',       handler: fileHandler },
  { path: '/api/dsh-cli/catalog',    label: 'dsh-cli: catalog route',    handler: … },
]
for (const route of ROUTES) registerRoute(ctx, route)
```

`registerRoute` 负责 `ctx.webServer.register` + `ctx.effect(..., label)` + try/catch；路径、状态码和响应结构不变。

`/api/dsh-cli/file` 只允许 realpath 落在 `$HOME`、host 当前 cwd 或 `/tmp` 之下的普通文件（符号链接按 realpath 判），否则 403；目录/FIFO/设备 400；>256KB 413；错误只回显 basename。`/api/dsh-cli/search` 透传 `searchSessions` 的 `truncated`，后者按 8MB 解压上限逐帧停止，并优先从会话元数据取 `cwd`。

## Client 半边

`client.js` 仍是**一个 bundle**（平台契约），但内部有两层：

```
client.js
├─ CORE（文件顶层 IIFE，纯 JS）
│   文本 asText/clip/describeEnd/previewArguments/editSummaryOf
│   transcript rowsOfEntry/buildRows/focusRows
│   行模型 ansiSegments/stripAnsi/groupRows/shortNumber
│   markdown inlineNodes(h,…)/linkify(h,…)/markdownBlocks(h,…,options)
├─ REGISTRY（文件顶层，纯数据 + 显式 context 函数）
│   MODES         { id, labelKey, project(view) }
│   COMMAND_SPECS { name, hintKey, group, order, run(cmd, arg) }
│   OVERLAY_SPECS { id, titleKey, title(view), body(view), keys }
│   KEY_SPECS     { id, surfaces, code/mods, when(ctx,event), run(ctx,event), shortcut }
│   normalizeMode / formatHelp / dispatchKeys / overlayTitleFor / overlayBodyFor
├─ 双出口
│   module.exports = CORE / globalThis.__DSH_CLI_CORE__ = CORE
│   globalThis.__DSH_CLI_REGISTRY__ = { modes, commands, overlays, keys, … }
│   if (window.__ModuleLoader__) window.__ModuleLoader__.load({ id, factory })
└─ factory（宿主里的运行时）
    React 组件、模块级单例、apply：四个插槽 + 两条快捷键
```

四张表都在文件顶层，**不持有任何面板状态**：每条命令/浮层/键位的 run 都接收显式 context（`cmdCtx`、`overlayView`、`keyCtx`），由面板在每次渲染时组装。这样 `test/registry.mjs` 可以直接 import 并断言表本身，而 `apply` 注册快捷键也直接遍历 `KEY_SPECS`，不再有第二份键位字符串。

纯核心不引用 React、DOM、window 或宿主服务；`h`、链接跳转和剪贴板都从参数注入。Node 可以直接 `import('./client.js')` 后读 `globalThis.__DSH_CLI_CORE__`，`test/core.mjs` 因此测的是面板真正执行的同一份函数，而不是复刻的假实现。工厂里只解构引用这些函数，不复制第二份。

Client `inject = ['slots', 'sessions', 'locale', 'shortcuts']`。其余服务（`layout` / `sidebarRight` / `remote` / `remote.session` / `uiWorkspace` / `workspaces`）全部走 `serviceOf` 软失败：缺一个只关掉对应按钮或提示，不会让整个插件不挂载。注意 `remote.session` 必须通过 `serviceOf(ctx, 'remote.session')` 取，直接读 `remote.session` 在未 inject 时会抛 “cannot get property … without inject”。

CSS 顶部是面板变量层：`.dsh-cli-root`、包住它的 `.dsh-cli-panes` 与 `.dsh-cli-view-host` 定义 `--dcli-fs` / `--dcli-lh` / `--dcli-row-gap` / `--dcli-pad-x` / `--dcli-card-pad` / `--dcli-radius` / `--dcli-surface` / `--dcli-surface-2` / `--dcli-border` / `--dcli-muted` 等；面板 chrome 从这些容器继承，密度或主题只需要覆盖这一块。`body.dsh-cli-hide-composer` 与 `document.body.style.cursor` 用引用计数，多面板不会互相拆台。

四个注册，全部走 `ctx.slots`：

| 插槽 | 身份 | 用途 |
| --- | --- | --- |
| `main` | key `cli` | 整窗面板 |
| `conversation.view` | id `cli` | 列内视图，绑定该列当前会话 |
| `sidebar.panellist` | id `cli` | 侧边栏按钮 |
| `conversation.session.header.actions` | id `cli-open` | 对话标题栏的 `>_` 按钮 |

快捷键走 `ctx.shortcuts`，按平台分别声明；每一条注册都包在 `try/catch` 里，失败写入 `PROBLEMS` 数组并以红色角标显示，不会只躺在控制台里。

## 数据流

```
ctx.sessions.retain(id)  →  reference.ready  →  binding
   binding.session            prompt / command / rename / cancel / projections
   binding.eventSource        连续的事件窗口（可订阅）
        │
        ▼
 CORE（顶层，Node 可 import）
   rowsOfEntry → buildRows（纯函数）  →  行模型  ─┬→ 日志模式：linkify 后的纯行
                                                   ├→ 卡片模式：groupRows → markdownBlocks
                                                   └→ 原生模式：气泡 + markdownBlocks(native) + 工具卡片
```

事件窗口就是 transcript 的数据源，三种模式共用；`native` 只是渲染层分支。折叠、markdown 子集、链接化、分组都在顶层 `CORE` 里，不依赖 React，Node 直接测试，未来做 TUI 可直接复用。

## 输入与浮层

一个 textarea 独占键盘。面板本地的按键处理放在**输入法组合判断之前**，覆盖 `Ctrl/Cmd+R`、`Alt+P`、`Tab`，因为这些组合在部分平台无法通过快捷键服务绑定。浮层状态是一个枚举（`history` / `commands` / `files` / `rewind` / `model`），快捷键通过模块级的 intent 通道打开浮层，不必持有 React 状态。

## 状态

- 实例内 React 状态：草稿、浮层、事件、提示。
- 模块级：打开的标签、intent 通道、输入历史、注册问题。标签跨面板切换保留，并写入 `localStorage` 跨重启保留。
- 持久化：transcript 模式（`localStorage`）、聚焦视图（按会话）、标签列表与窗格布局（`localStorage`）。

## 失败模型

- `serviceOf(ctx, name)` 包住每一个可选服务读取；Cordis 对未注入的服务会抛错。
- `CliBoundary` 把渲染异常变成面板内的错误文本，而不是空列。
- 快捷键逐条 `try/catch`，一条被拒不影响其它条与其它平台。

## 验证链

### v6.13.0：窗格所有权与组件拆分

`CliPanel` 不再持有全局副作用。每个面板在 effect 里注册自己的 sink，模块只有 `PANEL_SINKS: Map<panelId, sink>`：

```js
const sinks = {
  preview(payload), local(row), notice(key),
  isAlive: () => life.isAlive(),
  track(controller), // unmount -> gate.abort(controller)
}
```

`OPEN.file` 只查 `PANEL_SINKS.get(activePanelId)`，fetch 用 `AbortController` 并从 sink 的 `track` 登记；卸载后 `.then` 先查 `sinks.isAlive()`。其余异步（modelCatalog、selectModel、session.create、sessions.fork、listDirectory、/commands、/catalog、/doctor、/effort、/probe、/branch、/clear、/compact、/rename、submit、sendQueuedNow、rewindTo）统一查 `useAlive()` 的 gate。`activePanelId` 是 `PANEL_STACK` 栈顶，`PANEL_CTX`/`CURRENT.cwd` 只在 effect 里写。

`CliPanel` 现在 590 行，由 `useSessionBinding` / `useDraftAndHistory` / `useOverlayHost` / `useHud` / `usePanelActions` 和 `Transcript` / `InputBar` / `HudBar` / `PaneTabs` / `PaneBar` / `SessionPicker` 组合。三模式、命令、键位仍分别走 `MODES[id].project`、`COMMAND_SPECS`、`KEY_SPECS`，没有为拆分复制逻辑。

`npm run check` = 两端语法 + 客户端冒烟（模块加载、`apply` 注册两条快捷键 × 平台、四个插槽、195 个翻译键）+ Host 冒烟（命令、5 条路由、/file 403/413/400、搜索 truncated）+ 纯核心（Node 直接 import，87 条断言）+ 注册表（24 命令 / 10 浮层 / 18 键位 / 3 模式 + 所有权/HUD/缓存/键位归属/输入队列，440 条断言）+ 渲染台（假会话挂载，断言行/卡片/表格/iframe/链接路由/双击 Esc，134 条断言）。真机验证另起隔离的 `dsh` 实例，用浏览器读 DOM。

## 已知约束

- 根级面板读不到"对话当前会话"，`main` 面板维护自己的会话选择，并可自行新建。
- `ctx.commands.list(agent)` 需要 agent，路由里没有 agent，因此无法枚举 Host 命令。
- 会话日志只追加：`/rewind` 只能分叉，不能原地截断。
- 桌面端启动时加载客户端插件，页面刷新不会重新读取 `client.js`。
- 右栏容器按会话绑定，面板自身会话的文件要对话也切到该会话才显示。

## 可用的会话状态（`/probe` 实测）

面板不能猜状态，只能读真实字段。`/probe` 打印的两个对象（2026-12-03 在 0.2.2-rc.5 上实测）：

- 会话对象自有字段：`eventSource`、`projections`、`running`、`sessionId`、`openState`、`pendingSubmissions`、`promptError`、`lastAgentError`、`hasMore`、`historyLoadStatus`、`baseSeq` 等。
- 快照字段：`awaitingFirstTurn`、`blank`、`hasMore`、`loadingOlder`、`pendingSubmissions`、`running`、`lastAgentError`、`openState`、`subagent`、`sessionId`。

面板据此显示的 HUD 状态：`发送中…`（`awaitingFirstTurn` 或 `pendingSubmissions > 0`）、`加载更早…`（`loadingOlder`）、`子代理 <state>`（`subagent`）、`计划中`（`plan.active/pending`）。

同一对象上**没有** `clear`、`reset`、`compact`、`fork` 方法；分叉走服务层 `sessions.fork({ atSeq })`。
