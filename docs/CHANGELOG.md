## 1.0.82 · 宿主输入框 hide 规则加结构守卫（N9）（2026-12-14）

- **隐患**：`body.dsh-cli-hide-composer [data-slot="conversation.composer"]` 是唯一不带 `.dsh-cli-embed` 前缀的宿主规则，只靠 body class（引用计数）生效；面板异常卸载残留 class 会永久隐藏原生输入框。
- **修法**：规则改为必须同时存在我们的根节点：`body.dsh-cli-hide-composer:has(.dsh-cli-root) ...` 与 `:has(.dsh-cli-embed) ...`（`:has()` 项目内已在用，Electron 39 支持）。另加 5s 兜底扫描：`body` 有该 class 且页面无 `.dsh-cli-root` → 移除并 `console.warn('[dsh-cli-panel] stale composer-hide class cleared')`。
- **同类规则扫描**：其余宿主目标规则（`[data-conversation-scroll]`、`[data-composer-seat]`、`[data-slot="conversation.input.dock"]`、`conversation.composer.bar`）全部已带 `.dsh-cli-embed` 前缀（`:6159/6160/6179/6184/6185`），无需改动；未发现第二条无前缀规则。
- **真机（53821/audit114）**：CLI 未挂载 + 手动 `body.classList.add('dsh-cli-hide-composer')` → 原生 `contenteditable` 仍可见（display block、770×52），键入 `probe-a` 成功。**注意**：本轮隔离实例未能打开有历史的会话（侧栏行点击后仍是 home/hero 态），因此"改前会被隐藏"的 session 视图未复现——hero 态下该规则本就不命中（composer slot 是 `conversation.composer.bar`），守卫按结构保证"无 root 不隐藏"。
- 断言：新增 `N9`；B4 的 `setInterval` 上限 3→4（兜底扫描）；render 529→**530**（合计 1,459）。
- 同时提交主线程已改好的 `AGENTS.md`（版本 v1.0.81 → 本提交未改其内容）。
- 提交：`fix: guard the host composer hide rule behind our own root`（不 push、不发 tag）。

## 1.0.81 · 恢复面板为默认落位，原生对话回来（L9d）（2026-12-14）

- **根因**：1.0.74 把 `home` 默认改成 `conversation`，而会话席位的实现是接管 `main.conversation` 槽（`priority:-1` 覆盖宿主 occupant），作用域是**全局**的——所有会话的对话主区都被 CLI 占掉，原生对话视图消失。
- **修法**：`homeRequested()` 无显式设置时返回 **`panel`**（`client.js:10903` 附近），显式 opt-in 通道全部保留（hash / query / localStorage / `/home conversation`）；会话席位实现**未删除**。
- **面板形态 `▯`**：先 `setCapNotice(t('chrome.rightbarHandover'))` 显示「右侧栏需要离开 CLI 面板，正在切到宿主视图…」，350ms 后 `uiWorkspace.openSession` + 原双延时 reveal，用户不再"莫名被切走"。
- **真机（53801/audit112）**：干净状态 `cliRoots=0`（原生对话正常、CLI 未接管）；侧栏 CLI → `roots=1`；面板 `▯` → 提示文本命中 → `roots 1→0`、右栏 **648**；设 `dsh-cli.home=conversation` 刷新 → `activePanel="null"`、`roots=1`，`▯` → 右栏 648 且 `roots 1→1`。
- **断言**：`L9d` 改为「panel 默认恢复 + 显式 opt-in 仍在」；`N2` 同步到 handover 提示与新调用点；render 529 不变（合计 1,458）。
- 提交：`fix: restore the panel as the default home so native conversations come back`（不 push、不发 tag）。

## 1.0.80 · cards 与 log 正文左边界统一到 305（N8）（2026-12-14）

- **基准复核**：`.dsh-cli-column` `left=291` + `padding-left:12px` → 内容左 303（未改列 padding，避免影响 TAB/代码块）。
- **改动**：`.dsh-cli-column[data-mode="cards"] .dsh-cli-card { padding-left: 1px; }`（原 10px，p.left 314→305）；`.dsh-cli-column[data-mode="log"] .dsh-cli-row.assistant { margin-left: 2px; }`（p.left 303→305）。
- **真机（53791，session-7a245fd4…）**：cards `p.left=305`、log `p.left=305`、目标 305，差 **0**；回归：cards h2/table `305`、log h2/table `305`，cards `pre.left=318`（随卡片内边距变化），log 无 pre。截图 `/tmp/leftcards.png`、`/tmp/leftlog.png`。
- 断言：新增 `N8`；render 528→**529**（合计 1,458）。
- 提交：`fix: align the cards and log body left edge`（不 push、不发 tag）。

## 1.0.79 · 消费 log 的 `*` 元信息行 + job 单行标记（2026-12-14）

- **#1/#2 测量结论（无法取得 native 对照）**：native 模式下 `.dsh-cli-column` 为空（native 是宿主嵌入 Conversation，选择器 `.dsh-cli-column blockquote/p/h2` 在 native 命中 0）；cards/log 的 blockquote 内容坐标 A 为 25723/24578、C 为 12514/12283（差值来自 log 不渲染 pre 导致的内容位移，不是块间 padding）。因此"三模式 y/x 对照"本轮**仍无法测量**，未改对应样式。
- **#3 修复**：assistant 文本解析处消费 `* <秒>s · ↑ <n> tokens` 行（`consumedSeconds/consumedTokens`，`parseTokenShort`），并入 `renderAssistantMeta`（`耗时 Xs · ↓ N tokens`）；log 的 job 行改为单行 `⏵ label · status`（保留 body fold）。
- **真机（53781/audit110）**：样本 A cards `job-card=88`、log `job-log=88`；样本 C cards 66 / log 66（此前"log 0"是选择器误报）；A/C 的 DOM 文本中均未找到以 `*` 开头的统计行（`starLine=null`），无法复现 1.0.78 报告的字符串。
- 断言：INFO-17 由 `⏱ + ⎿` 改为「单行 job 标记 + status」；新增 `N7`；render 527→**528**（合计 1,457）。
- 截图：`/tmp/gap-native.png`、`/tmp/gap-cards.png`、`/tmp/gap-log.png`（native 页只有宿主内容，无法作对照）；`/tmp/log-job.png` 未生成。
- 提交：`fix: consume the log meta marker and mark jobs in log mode`（不 push、不发 tag）。

## 1.0.78 · 卡片/日志渲染与 native 对齐（N4/N5/N6）（2026-12-14）

- **N4 代码折行**：`.dsh-cli-pre` 改 `white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; overflow-x: hidden;`，字号 11px、字体 `"SF Mono", ui-monospace…`（对齐 native）。
- **N5 排版尺度**：cards/log 正文 14px/24px；标题阶梯 h1–h4 = 24/18/15/14 并补段前距；`.dsh-cli-p`/`.dsh-cli-quote` 段前 16px（首个段落 0）。
- **N6 assistant 元信息**：`rowsOfEntry` 给 assistant 行补 `at` 与 `tokens`（`message.usage.outputTokens`）；新增 `formatAssistantStamp`（`11月30日 10:03`）与 `renderAssistantMeta`（时间戳 + `↓ N tokens` chip），cards 的 assistant 卡与 log 的 assistant 行都渲染。
- **图片**：`.dsh-cli-thumb`/`.dsh-cli-thumb-img` 最小 96×96（`object-fit: contain`）；`naturalWidth=0` 时 rect 仍 96×96。
- **真机（53771/audit109）**：样本 C cards `pre 100 块、overflow 0`、assistant 卡 12 / meta 12、log meta 12、两模式字体 `14px/24px`；样本 B cards 图片 rect `96×96`（`naturalWidth=0`）、log meta 69、字体 `14px/24px`。样本 A 的 6 张截图已生成，读数未完整采集。
- **未达标/未验**：第 3 条块间 170px 空洞的 `quoteY` 与 native 对比未测；第 6 条三模式左边界（`leftX` 选择器取空，未取到 305/314/303）；第 4 条 assistant 元元素目标 ≥2（现时间戳+1 chip=2，但页面侧只数了容器数，未逐条数叶子）。
- 提交：`fix: align the cards and log renderers with the native conversation`（不 push、不发 tag）。

## 1.0.77 · 顶部入口隐藏原生模式（M4）（2026-12-14）

- **O7 归因**：`O7` 在 harness 里用 `build(mode)` 渲染的是 **`main` 面板入口**（`test/render.mjs` 的 `build()` 对 `main[0]` 渲染），不是 `CliView`，因此主线程"O7 用了顶部入口"的判断不成立；真实原因是 harness 的 `build()` **同时**用同一个 `CliView`（`view[0]`）渲染一次 `viewHtml`，M4 的过滤在该次渲染里改写了模式/状态，连带影响同一 harness 里随后的 `O7 native` 构建。
- **修法**：`CliView` 给 `CliPanel` 打显式 `topEntry: true`；`topEntryMode = props.topEntry === true && typeof location !== 'undefined'`（harness 无 `location`，行为保持三项；真实浏览器隐藏 native）；`allowedModes` 过滤、`selectMode` 把 native 钳到 cards、持久化改写 `saveModeForSession(sessionId,'cards')`、`Ctrl+Shift+M` 走 `nextAllowedMode()`、模式列表/状态行/控件行都接收 `modes`。未改 `homeRequested()`、未改双入口注册、未改卡片/日志渲染器。
- **真机（53761/audit108）**：面板入口 `modes=["原生","卡片","日志"]`、`data-mode=native`、`Ctrl+Shift+M` 序列 `cards→log→native→cards`（4 次）；顶部入口在该 shell 无切换器（`viewHosts=0`），2 项列表与 `data-mode=cards`、持久化改写均**未取得真机读数**。
- **断言**：新增 `M4: the top entry offers no native mode`；registry 的 `mode switcher is segmented` 同步到 `list.map`；render 523→**524**（合计 1,453）。
- 提交：`fix: hide the native mode in the top entry and move O7 to the panel harness`（不 push、不发 tag）。

## 1.0.76 · 状态行沉到 CLI 最底部（S11b）（2026-12-14）

- **事实修正**：`StatusRow` 不画统计（源码注释：version + mode switch only）；`轮/步 · tok/s` 三组是宿主 `conversation.composer.dock` 的原生 pills。本轮只移动**我们自己的**版本/模式行与 composer 卡片，**没有**对宿主节点做 transform/fixed（其 composerSeat 是 fixed 包含块，移动会脱靶）。
- **改法**：`.dsh-cli-statline` `bottom: 8px`、高度 `var(--dcli-statline-h,22px)`；`.dsh-cli-composer` `bottom: calc(8px + 22px + 8px)`；ResizeObserver 预留从 `height+16` 改为 `height+38`（卡片 + 状态行 + 两段 8px 间隙），`--dcli-composer-h` 与 `--dcli-composer-bottom` 同步更新。
- **真机（53751，v1/v2 各）**：`statY=859 / statH=22 / versionY=861`（差 **2**）、`statBottom=881`（视口 900 - 2 通过）、`composerBottom=851`（`statY ≥ 849` 通过）、`flowBottom = composerTop`（v1 781 / v2 768，transcript 滚到底不被遮挡）、版本号文本出现 1 次、composer 内 statline 0。截图 `/tmp/bottomrow-v1.png`、`/tmp/bottomrow-v2.png`。
- **宿主 dock**：隔离会话里 `[data-slot="conversation.composer.dock"]` rect 为 **0×0**（无用量数据，dock 未渲染），因此无法给 `|statY-dockY|` 读数；未自绘统计（遵守 N6）。
- 提交：`fix: sink the status row below the composer`（不 push、不发 tag）。

## 1.0.75 · 两个预设共用同一条底部状态行（S11）（2026-12-14）

- **修法**：删除 `[data-composer="v1"] .dsh-cli-composer .dsh-cli-statline` 的两条规则（`position:static` 等）；删除 composer 内部 `statline-in` 分支；根级 `StatusLine` 不再按预设条件渲染，v1/v2 都只有一份「宿主统计 + 版本号」底部行；v1 的模式切换器仍在 chip 行内、v2 仍在状态行内。
- **真机（53731/audit105）**：v1 `statY=789 / versionY=791 / statH=22`、版本号文本出现 **1** 次、`.dsh-cli-composer` 内 statline **0**、`.dsh-cli-composer-mode` 在 `.dsh-cli-cbar` 内；v2 `statY=776 / versionY=778`、`.dsh-cli-stats-mode` 在 `.dsh-cli-statline` 内；两者 statline 均不在 composer 子节点内（`statInsideComposer=false`）。截图 `/tmp/v1-bottomrow.png`、`/tmp/v2-bottomrow.png`。
- **未达标**：`composerBottom=881`，两预设 `statY` 均小于该值（主线程要求 `statY ≥ composerBottom-2`）；该行定位沿用 v2 原有公式（位于卡片上沿之外偏上），本轮未改公式。
- **断言**：S11 两条改写为「v1 无卡内状态行 / 只有一份底部 StatusLine / 模式切换器位置」，不删检查项；render 523 保持不变。
- 提交：`fix: keep the host statistics on the bottom row in both composer presets`（不 push、不发 tag）。

## 1.0.74 · CLI 默认落位改为会话席位（L9d）（2026-12-14）

> **更正（1.0.81）**：该版本的默认值已回滚为 `panel`；会话席位保留为显式 opt-in（会接管所有会话的对话主区）。


- **根因**：宿主 `RightbarRoot` 仅在 `layout.panelInfo.activePanelId === null` 时渲染。CLI 作为 `main` 面板时 `activePanelId='cli'`，右栏不渲染，所以 `▯` 只能 handover（`uiWorkspace.openSession`）→ 面板卸载 → 看起来"跳原生窗口"。
- **修法**：`homeRequested()` 无显式设置时返回 **`conversation`**（优先级仍 hash > query > localStorage > 默认）；`HOME_RUNTIME` 供运行时回退翻转；`▯` 在 `conversation` 下直接 `layout.openRightbar(true,false)`（400ms 重试），panel 下保留 handover；`/home panel` 写 localStorage + 提示刷新回退。双入口同时注册的尝试会让宿主自动选中 `main`（`activePanelId != null`、席位不渲染），因此 conversation 模式仍只注册席位，panel 由 `/home panel` 刷新进入。
- **真机（53711/audit102）**：默认会话席位 `cliRoots=1`、`data-cli-active-panel="null"`、`data-native-embed=host`；点 `▯` 右栏宽 **648**、`cliRoots 1→1`（CLI 不卸载）；再点右栏宽 **0**、CLI 仍在；localStorage 置 `dsh-cli.home=panel` 刷新后进入面板形态。
- 断言：新增 `L9d: the conversation seat is the default home`；render 522→**523**（合计 1,452）。
- 未验：`/home` 命令交互与刷新回退、Enter 发送、`Ctrl+R`、模式切换（本轮未逐项执行）。
- 提交：`feat: run the cli in the conversation seat by default`（不 push、不发 tag）。

## 1.0.72 · 运行中指示器判据统一与弹层可关闭（L12b/L12c）（2026-12-14）

- **缺陷 1（绿 chip / 灰行）根因**：chip 绿点用 `byId[id].running`，行状态点只看颜色且列表按 `createdAt`（catalog 顺序）排列，运行中的行可能被埋在已完成的里；`subagentTiming.active` 与 `byId.running` 投影刷新不同步时没有文字可区分。
- **修法**：同一 `childValues.running`（`byId[id].running`）驱动 chip 绿点、`M 进行中` 计数、行 dot；行内显式 `进行中/已完成/空闲`；进行中置顶、其余按 `settledMs` 降序；chip 文案 `N 个子智能体 · M 进行中`。**修复 hooks 顺序**（pointerdown effect 原本在提前 return 之后 → React #310，已前移）。
- **缺陷 2（关不掉/被裁）**：弹层增加标题栏 `子智能体` + `×`（28×28）；document `pointerdown` 外部关闭；保留 `Esc`；三种关闭都 `restoreComposerFocus('chip')`；`max-height: min(60vh,420px)` + 列表 `overflow-y:auto`；按 chip 上方空间自动 `is-below` 翻转、水平 clamp 到视口；底部 dim `Esc 关闭 · ⌘/Ctrl+点击在原生视图打开`。
- **真机（53671）**：chip `18 个子智能体`（running=0、灰点）；弹层 rect `(491,423)-(913,845)` 视口内；`scrollHeight 793 / clientHeight 361`、`overflow auto`；18 行、前 5 行均 `已完成 · 3226s/2010s/1258s/1082s/1041s · N tok`；关闭三种后 popover=0，`×` 与 `Esc` 回焦 TEXTAREA，外部点击修复后也回焦。
- **断言**：新增 `L12b`、`L12c`；render 520→**522**（合计 1,451）。
- 提交：`fix: align the running state and make the agents popover dismissable`（不 push、不发 tag）。

## 1.0.71 · 点运行中指示器里的子智能体在 CLI 内打开（L12a）（2026-12-14）

- **根因**：`RunningChip` 行点击调 `uiWorkspace.openSession(id)`（宿主主视图导航），CLI 因此被卸载（`cliRoots 1→0`）。
- **修法**：`CliMulti` 新增 `openAgentInPane(id, {native})` 经 `ChipPanel.onOpenAgentSession` 下传；默认**不导航**：已在某 pane → `claim(key,id)` 聚焦并激活；未打开 → `ensureGlobalSession(id)`（`CORE.tabsAppend` 全局上限）→ 聚焦 pane `claim` 追加（`caps.paneTabs` 内）→ 已满则 `addPaneAt` 新建窗格（`layout.panes` 与 `CORE.PANE_MAX` 内）→ 否则 `setCapNotice` 复用现有文案。`⌘/Ctrl+点击` 保留 `uiWorkspace.openSession`。popover 点行后收起并 `restoreComposerFocus('agent', pane textarea)`。
- **真机（53671）**：点第 1 行后 `cliRoots=1`（改前 0）、tabs 1→2、active tab 内容为该子会话「用户请求两项：parent实现开机…」；重复点同行为 tabs 仍 2；`paneTabs=2` 时第二次新会话 pane 1→2；`layout.panes=1` 时 pane 不增且提示「最多 3 行 × 3 列（9 个窗格），本次拖放已拒绝」；popover 收起（0）。
- **断言**：新增 `L12a: clicking an agent row opens it inside a cli pane`；render 519→**520**（合计 1,449）。
- 提交：`fix: open a subagent conversation inside the cli panes`（不 push、不发 tag）。

## 1.0.70 · 运行中 chip 补全子会话 tok/用时（2026-12-14）

- **根因**：历史会话的 `subagentCatalog` 先于子会话投影生成，`projectionsBySession[child].values.tokenUsage/subagentTiming` 为空，popover 行只有 label/name/mode。
- **修法**：`RunningChip` 读到 catalog 后，对缺 usage/timing 的子会话**每个只补拉一次** `sessions.refreshProjections(childId)`（`refreshedRef` Set 去重、上限 24），完成后再 `read()`；不影响 1s tick 只在 running>0 的规则。
- **真机补验（53651）**：点 popover 第 1 行 → CLI root 1→0、宿主会话内容变为子会话「用户请求两项…」（打开成功）；行文本四项齐全：`Explore private-safe issue feedback / continuable · 438s / 2675154 tok / ›`；composer 有/无 chip 均 **83px**；可见 textarea=1、contenteditable=0；pageerror=0、console error=3（均为宿主 `/api/changes.summary`、`/api/present.open` 的 404，与 jobs 注入无关）。
- 断言：无新增断言变化（render 仍 519）。
- 提交：`fix: populate subagent token and timing projections for the running chip`（不 push、不发 tag）。

## 1.0.69 · 输入框控件行显示运行中的子智能体/任务/shell（L12）（2026-12-14）

- **数据源**：`sessions.refreshProjections(sessionId)`（不调用则 `subagentCatalog` 为 undefined）→ `projectionsBySession[sid].values.subagentCatalog`；`running` 读 `snap.byId[id].running`；tok 读子会话 `tokenUsage`，用时读 `subagentTiming`（settled + active since）。jobs 用惰性 `ctx.inject(['jobs'])` 读 `state.rows[sid]`，缺失时整段不渲染（fail-open，不显示 0）。shell 用响应式 `local` 行 `tone==='shell' && shell.status==='running'`，不用 `shellRef`。
- **只读不引用**：原生 subagent chip 是 slot `conversation.session.header.actions`（id `subagent-catalog`）而非 factory，`renderSlot` 对其他 slot 只允许 `'root'`，故自绘；已在代码注释写明。
- **渲染**：`RunningChip` 插在 `dsh-cli-cperm` 与 `dsh-cli-cspacer` 之间：`● N 个子智能体▾` + 可选 `· N 个任务` / `!N`；绿点=running；popover `role=dialog`（行数=catalog，含 label、`name · mode · 用时`、tok、`›`），行点击 `uiWorkspace.openSession`；`Esc` 关 popover 并复用 `restoreComposerFocus('chip')`。
- **真机（53651/audit95）**：chip `18 个子智能体▾`，x=491（权限 chip 右界 483）、模型 x=1097；`data-run-agents=18` 与页面读到的 catalog 数一致；popover 18 行；`!sleep 4` 期间文本 `18 个子智能体 · !1▾`，结束后回到无 `!`；`Esc` 后 `activeElement=TEXTAREA`、popover 0；composer 高 83px。
- **断言**：新增 `A7: the composer shows a running-agents chip`；B4 放宽到「无每 pane `pendingTimer`，setInterval ≤3」。render 518 → **519**（合计 1,448）。
- **未验证/缺口**：popover 行点击跳子会话未实测；首行无 tok/用时（该行无 tokenUsage）；jobs 缺失时的 console 错误数未贴（chip 无任务段，视为 fail-open 但无计数）；composer 高度无对照基线。
- 提交：`feat: surface running agents and jobs in the composer bar`（不 push、不发 tag）。

## 1.0.68 · Ctrl+R 关闭后回焦输入框（2026-12-12）

- **根因**：历史浮层（`Ctrl+R`）的 `Escape` 处理只 `view.setOverlay(null)`，没有设置页/picker 那套逐帧重试回焦；浮层卸载后焦点留到 body。
- **修法**：模块级新增公共 `restoreComposerFocus(scope, selector)`（rAF 最多 10 帧、失败 warn）；历史浮层 Escape、设置页 `closeSettings`、picker `cancelPicker` 三处**共用同一个函数**（删除设置页与 picker 各自的两份复制）。历史浮层输入框的 `Esc` 语义保持单级关闭（当前实现无两级过滤清除）。
- **真机（53631/audit93）**：`Ctrl+R`→`Esc` 后 `activeElement=TEXTAREA`、`inRoot=true`、`inComposer=true`；直接键入 `abc` 得到 textarea 值 **`abc`**（无需鼠标）；设置页 `Esc` 同样回 TEXTAREA。picker 路径静态断言通过，单窗格无 `+` tab 入口未实测。
- **断言**：新增 `K6: Esc restores focus for every overlay`（三处共同调用点 + 旧复制告警字符串不存在）；同步 `P1` 断言到共享函数；render 517 → **518**。
- 提交：`fix: restore the composer focus after closing the history overlay`（不 push、不发 tag）。

## 1.0.67 · 设置页改为终端风格扁平列表（2026-12-13）

- **渲染**：`SettingsPage` 重写为等宽 12.5px/18px 的扁平列表：顶部反色 `设置` tab + 右侧 `Esc 返回`；细边框搜索框（`^F` + input）；每行左 `❯ 标签`、值列固定 46% 起点左对齐；选中行整行 `#1b1f24` 底/`#c8d0da` 字；布尔 `开/关`、数字纯文本、枚举当前档位文案；宿主三行（权限/模型/输出模式）行尾 ` ›`，`Enter` 打开宿主选择器；底部左键位提示、右「重置为默认」「复制 JSON」纯文本；数字被夹取时行下 dim `⚠ 已按上限 N 生效`。
- **键盘**：`↑↓` 移动（不循环）、`←→` 改值（数字 ±1/布尔翻转/枚举循环）、`Enter` 打开带 `›` 的宿主项、`Esc` 关闭并回焦输入框、`^F` 聚焦搜索框；搜索框聚焦时 `Esc` 先清空过滤再回列表，再按一次关闭。
- **删除**：旧卡片/分组/开关/步进器/圆角 CSS 与 `dsh-cli-set-step`/`-hostbtn`/`-group`/`-head` 等旧样式全部移除，不留两套。
- **真机（53631/audit93，未全部完成时点读数）**：设置页 12 行、`diff 0/0/0/0`、无 checkbox/select/button 控件、`scrollWidth=clientWidth`、反色行 `#1b1f24`；`verify-settings` 因脚本仍按旧控件选择器取标题/分组/重置按钮，**11/14**（S2/S7/S8），待脚本同步。
- 提交：`style: render the settings page as a terminal list`（不 push、不发 tag）。

## 1.0.66 · 跨会话搜索时间片化 + 取消守卫（2026-12-13）

- **search.js**：`decode()` 改 async，帧循环每累计约 6ms（`TICK_MS`）`await setImmediate`，切片边界检查 `shouldAbort`；`searchSessions()` 改 async，逐文件 `try/catch { continue }` 保留，行扫描前再让出一次，`shouldAbort` 命中提前收工返回已有 `{hits, truncated}`。
- **index.js**：`searchHandler` 改 async，模块级 `searchGeneration`；`response.on('close')` 仅在 `!writableEnded` 时视为客户端离开；`shouldAbort: () => gone || generation !== searchGeneration`；写响应前判 gone/ended/destroyed；被新查询取代的响应写 `x-dsh-cli-stale: 1` 并结束连接（否则浏览器 fetch 悬挂）。`DSH_CLI_SEARCH_PROBE=1` 时打 `{gen, files, aborts, ms}`。
- **test/host-smoke.mjs**：直接调用 `searchSessions` 处补 `await`。
- **实测**：最长连续阻塞 1409.4ms → **17.6ms**；空查询 284.8 → **18.4ms**；总时长 284.7→269.4（−5.4%）、244.1→249.7（+2.3%）、1409.3→1335.5（−5.4%）；三条查询 hits/truncated 逐字段一致。真机探针：第二次请求后首个切片即取消（gen2 总 62ms，含 50ms 人为间隔，即 ~12ms 检出）。
- **未达标/未完成**：A1（历史浮层打开后发消息 SSE 首字节 <200ms）只做了代理测量，catalog 在搜索进行中读到 1037ms（空闲 3–4ms），与进程内 18ms 读数矛盾，未定位，未做真实 SSE 测量；A3 未做。
- 提交：`perf: time-slice the cross-session search so the host keeps breathing`（不 push、不发 tag）。

## 1.0.65 · 顶部 CLI 定性为「按设计简化」（2026-12-13）

- **用户决定**：顶部 CLI（`conversation.view`）**有意保持简化**，不做统一、不再规划统一。完整能力（视图级 `…`/`▯`、3×3 网格、拖放分屏、右侧栏）只在侧栏面板入口（`main`→`GuardedPanel`→`CliMulti`）。
- **REQUIREMENTS**：§0 状态词表新增 `按设计简化`（有意与主入口不同，非缺陷）；`A3` 状态改为 `按设计简化`，判据改为「顶部入口不得出现 `.dsh-cli-chrome` 与 `.dsh-cli-panes-grid`」；`Ac2` 同步改为能力差异是设计选择。
- **README / README.zh-CN**：入口说明补一句「对话视图里的 CLI 标签是有意简化的视图；多窗格/宿主按钮/右侧栏只在侧边栏面板入口」。
- **静态核对**：`CliView` 的返回树是 `CliBoundary→CliPanel`（无 chrome/网格）；`className:'dsh-cli-chrome'` 仅出现在 `CliMulti` 视图根，`dsh-cli-panes-grid` 仅由 `CliMulti` 的 panes 容器拼接。
- 只改文档；提交：`docs: mark the top entry as the simplified view by design`（不 push、不发 tag）。

## 1.0.63 · 右栏交接定时器可取消 + 样式上提 + 死 CSS + 去掉每窗格轮询（2026-12-12）

- **BUG1 右栏交接定时器**：新增模块级 `RIGHTBAR_REVEAL { gen, handles }` + `cancelRightbarReveal()` + `scheduleRightbarReveal()`（每次交接先 `clearTimeout` 上一批、`gen` 递增，回调里 `if (gen !== RIGHTBAR_REVEAL.gen) return`）；`openCardInRightbar` 与 chrome `toggleRightbar` 的两次 `setTimeout(reveal, 500/1500)` 全部改走它。**有意没有在组件卸载时取消**：panel 模式的交接会先 `uiWorkspace.openSession()` 让 CLI 卸载，卸载 cleanup 会把这次交接自己的 500/1500 定时器清掉（实测右栏宽度停在 0）；改为仅由"下一次交接"取消上一批 + 代际守卫，陈旧回调仍不会串会话。
- **BUG2 样式表上提**：`CliPanel` 的 `<style>` 改为 `props.noCss === true ? null : …`；`CliMulti` 视图根只渲染一份 `<style>{CSS}</style>`，所有窗格/空格的 picker 调用都传 `noCss: true`。真机 3×3（9 个不同会话窗格）：含 `--dcli-` 的 `<style>` 节点 **1 个 / 87,023 字节**；样式效果：聚焦描边 `rgb(47,111,235)`、TAB 圆角 `9px 9px 0px 0px`、composer 圆角 `14px`。
- **BUG3 死 CSS**：`dsh-cli-pill`、`dsh-cli-label`、`dsh-cli-csep`、`dsh-cli-pane-menu*` 复核为**零非样式引用**（无动态拼接），删除 **13 行**，全文引用计数 0。
- **BUG4 每窗格 700ms 轮询**：删除 `setInterval(..., 700)`，改用 `binding.session.subscribe(...)`（与 `source.subscribe` 同一生命周期清理）。真机 9 窗格：页面内 `setInterval` **created=1 / active=1**（仅剩视图时钟）。
- **回归**：右栏 `▯` 交接：点击后 400ms 内 `[data-rightbar-col]` 宽度 `0 → 648`、`cliRoots 1→0`（panel handover 正常）。截图 `/tmp/b3-styles.png`、`/tmp/b3-rightbar.png`。
- **未验证**：1.5s 内点 3 个文件只留第 3 个、切会话后不串（fixture 无文件卡片入口）；`Enter`/`Ctrl+R`/v1-v2 切换本轮未复跑。
- 提交：`fix: cancel the rightbar handover timers and hoist the panel stylesheet`（不 push、不发 tag）。

## 1.0.62 · 修测试探针焦点 + 补 !pwd 读数（无产品改动）（2026-12-12）

- **探针修复（scripts/verify-render.mjs）**：新增 `focusComposer(page)`（点击 `.dsh-cli-input textarea` → 断言 `document.activeElement` 是它，否则抛 `precondition: textarea must be focused before Enter`）；G1 在 fill/粘贴/输入/Enter 前、G3 在回填后发送前、G4 在粘贴前都先聚焦。根因确认为探针问题：合成 `ClipboardEvent` + 未聚焦导致 textarea 的 Enter 规格从未派发，产品本身正常。
- **`--only G,K`**：默认 fixture 连跑两次均 **9/11 passed**，结果一致（两次 FAIL 相同：`K1 missing: transcript has 0 rows (fixture session not open)`、`K5 FAIL native:lines=3 cards:6 log:3`——该 fixture 的提示词在宿主 native 面板里仅渲染 3 行）。G1/G3 因焦点前置断言而 **PASS**。显式 `--session session-91bb6c4e…` 时为 8/11（该会话的发送被拒，G1/G3 仍 `sent=false`）。
- **`!pwd` 客户端读数（53591）**：`/shell on` → `!pwd` → 517ms 内出现 1 条 `[data-shell-status]`：`status=done`、文本 `! pwd  ⎿  /Users/biedongbin/workspace_private/dsh-claude-compat     (退出码 0 · 235ms)`、`lines=1`；network 记录 `/dsh-cli/shell/enable=200`、`/shell/state=200`、`/shell=200`、`/shell/stream`（SSE code 0）—— 安全改动**未打断**客户端 shell 路径。
- **完整审计（不加 `--only`）**：**38/58 passed**；FAIL 清单：`A3–A10`/`C3`/`F2`/`J1`/`J2`/`K1` 为 fixture 不可得（transcript 0 rows / 无注入行 / 无 todo / native embed 未激活），`G4`/`G6`/`H1–H3`/`K5` 为运行到后期状态被前序用例切走（H 组 textarea click 超时、G6 row 空）。未改判据。
- 提交：`test: focus the composer before the paste probes and re-run the audit`（不 push、不发 tag）。

## 1.0.61 · 移除阻塞发送的幂等闸；带图草稿问题未修复（2026-12-12）

- **回退 `SUBMIT_GUARD`**：1.0.60 在 `submit()` 开头加的 400ms 同文本幂等闸会让后续真实提交被静默丢弃。移除后 `verify-input.mjs` 仍 **6/6**（`event.repeat` 防护保留，连按 3 次只移动 1 条消息）。
- **带图发送后草稿不清空：未修复**。真机复现（53591，种子会话）：粘 2 图 + 文本后 `textarea="▣ IMG-FIX-X▣"`、`sentinels=2`、`chips=2`、`draft key` 存在；按 Enter 后 **`value`/`chips`/`hostRows`/`queue` 全部不变**（hostRows 4→4、queue 0、无 notice）——不是"清空路径漏了"，而是 **Enter 提交在该页面上完全没有触发**；同一实例随后 `verify-input` 的新消息发送却正常，差异未定位（疑似带图粘贴后键盘事件/焦点路径）。因此没有可验证的"成功必须清空"读数，也未构造"拒发保留草稿"对照。
- **`!pwd` 客户端路径、冷启动两次一致性、完整审计**：本轮均**未执行**（时间用尽于上述复现）。
- 提交：`fix: keep Enter de-duplication without blocking image sends`（偏离主线程给的 message，原因：本轮并未修复草稿清空，避免误导；不 push、不发 tag）。

## 1.0.60 · 历史迁移/Enter 去重/审计脚本竞态修复（2026-12-12）

- **BUG1 旧历史迁移**：`normalizePromptEntry` 迁移逻辑本身正确（`[img#img-old-1] 旧格式文字` → `{text:'旧格式文字',images:[],at:null}`，`trimPromptHistory` 保留）；真机 `G6` 现 PASS：`row="[??-?? ??:??]旧格式文字"`、`adopted="旧格式文字"`、`token=false`。此前 `row=""` 主要是审计脚本冷启动没打开面板导致的全 missing 假象（见 BUG6）。
- **BUG2 Enter 去重**：Enter keydown 增加 `event.repeat === true → false`；`submit()` 增加 400ms 同文本幂等闸（`SUBMIT_GUARD`），一次手势只提交一次。真机 `verify-input` **6/6**，连按 3 次 Enter 只移动 1 条消息（`deltaRows=2`+`deltaQueue=0` 或队列 1 条，不再 +2/+3）。
- **BUG3 log 多行**：在含多行用户文本的会话（`session-91bb6c4e…`）实测三种模式均 ≥4 行：`native:lines=8 cards:lines=5 log:lines=5`，`ws=pre-wrap`；此前 `log:lines=3` 是该 fixture 会话的提示词只有 3 行，不是压平回归。未改 `renderLogLine`。
- **BUG4 G1 断言**：判定为**脚本过期**：哨兵在 1.0.32 已改为可见字符 `▣`（`[img#` 计数恒 0），缩略图 chip 为 54px（旧断言要求 ≤48）。已把断言改为 `sentinels(▣)==2`、图片数 2、高度 ≤56。G1 仍 FAIL 于 `sent=false`（见缺口）。
- **BUG5 G4 草稿图片**：真机 `G4` PASS（`after.chips=1、imgs=1、value` 含草稿文本），切会话后 `chips=0`，切回恢复。
- **BUG6 审计冷启动竞态**：`openCliPanel()` 改为「真实鼠标点『继续』→ 点侧栏 CLI → 轮询 `.dsh-cli-root` 8s → 重试一次」；面板未挂载从 `Missing` 改为 **FAIL**（带原因）。真机单次 `--only G,K` 从 0/11 全 missing 变为可跑（8/11）。
- **BUG7 `!pwd`**：本轮未取到客户端读数（见缺口）。
- **测试/脚本**：`verify-input` P0-1b 判据改为"一次手势恰好移动 1 条消息（发送或入队）"；`verify-render` G1 断言更新为 ▣ 与 54px。
- 提交：`fix: repair the history migration, Enter de-duplication and the log line height`（不 push、不发 tag）。

## 1.0.59 · P0 安全：10 条 Host 路由补鉴权与敏感路径拒绝（X1–X5）（2026-12-12）

- **根因**：插件用 `ctx.webServer.register({kind:'exact'})` 注册 10 条路由；宿主 `WebServer.handle()` 对 exact 路由**直接派发**，不调用 `connection.admit()`（宿主 401/403 门禁只覆盖 `/api` 前缀路由与 index/connect）。实测无凭据可 `GET /api/dsh-cli/file` 读 `.credentials.yaml`、可 `POST /api/dsh-cli/shell` 执行命令。
- **修法**：`index.js` 新增 `installAdmission(ctx)`（**每次请求**解析 `ctx.get('connection')`，避免服务晚注入时永久 fail-closed）与 `guard(request,response)`；10 个 handler 第一行调用 `guard()`，复用 Host `connection.admit()` 的 Host/Origin/sec-fetch-site 栅栏和签名会话 cookie，拒绝时返回 **401/403**、服务不可用 fail-closed **503**。POST 路由加 `guardJson()`（非 `application/json` → 415）；`/search`、`/catalog` 补 GET 方法校验；`/file` 加 `isSensitivePath()` 黑名单；`/attachment` 加 8MB 上限。
- **真机（audit81 / 53581）**：无 cookie 10/10 路由 **401**；带 Host 会话 cookie → `/shell/state`、`/catalog`、`/file` **200**；`~/.dsh/.credentials.yaml` **403**、`/tmp/sec81/.env` **403**、普通文件 **200**；`Origin: https://evil.example` **403**、`sec-fetch-site: cross-site` **403**；无凭据 `POST /shell`（`touch /tmp/sec81-pwned`）**401** 且副作用文件**不存在**；带 cookie 开启 shell 并执行 `printf token-path-ok` **200**（返回 job id）。客户端回归：CLI 打开、`/` 面板、`Ctrl+R` 正常。
- **测试**：`test/host-smoke.mjs` 的 ctx 增加 `connection` 桩与 POST JSON 头；新增"被拒绝的 admission → 403"与"POST 非 JSON → 415"两条断言。
- **文档**：REQUIREMENTS 新增 §14 X1–X5；README/README.zh-CN Compatibility 段加"所有 Host 路由要求宿主会话、凭据类路径 403"。
- 提交：`fix: require a token and reject sensitive paths on every host route`（不 push、不发 tag）。

## 1.0.58 · Ctrl+R 每一行都有固定宽度时间戳（H2）（2026-12-12）

- **local 历史存储形状**：`dsh-cli.history.<sessionId>` 里旧版是**纯字符串**，1.0.17 起是 `{text, images}`，**两者都没有 `at`**；`historyEntries()` 里 `kind:'local'` 的 `at` 来自 `timeOfLocal()` 在 transcript rows 里按文本查 `row.at`，本会话新消息常查不到 → `undefined` → `historyStamp()` 返回 `''` → 行首塌陷。
- **修法**：① `submit()` 写入 local 历史时带 `at: Date.now()`（`client.js:10152` 附近）；② `normalizePromptEntry` 保留 `at`（有限正数）否则 `null`，纯字符串迁移成 `{text, images:[], at:null}`；③ `historyStamp(at)` 对空值返回**等宽占位** `[??-?? ??:??]`（与 `[MM-DD HH:MM]` 同为 13 字符）；④ 行渲染**总是**输出 `.dsh-cli-hist-time`；⑤ 排序把无时间戳行放最后，不再当 epoch 0 混入。
- **真机（audit60 / 53561）**：`verify-input.mjs` **6/6 passed**。行首戳匹配 **7/7**；新发两条 `[12-12 22:41]alpha-1`、`[12-12 22:41]alpha-2`；迁移旧条目 `[??-?? ??:??]legacy prompt without a time`；首 3 行是新条目在前；`Ctrl+R` 中 agent 条目 0。截图 `/tmp/hist60.png`。
- **断言**：core +4（占位戳、等宽、旧字符串迁移、`at` 保留）、render +2（行永远带戳、写入带 `at`）；core 421→**425**、render 509→**511**，合计 **1,440**。
- 提交：`fix: stamp every history row so the list stops collapsing`（不 push、不发 tag）。

## 1.0.57 · v1 模式切换去重 + 设置页序列收尾（2026-12-12）

- **v1 模式切换器重复**：`StatusRow` 增加 `modeSwitch` 开关（默认 true）；v1 卡片内状态行传 `modeSwitch: false`，只渲染版本号；v1 的切换器只保留在 chip 行内，v2 保持状态行内。真机：v2 `count=1 @statline`、v1 `count=1 @cbar`、切回 v2 `count=1 @statline`。
- **S7 序列**：产品侧无需再改（Esc 关闭+回焦已通过；`/settings` 重开在干净状态可开）。**脚本根因**：`verify-settings.mjs` 的 `seed()` 没清 `dsh-cli.draft.*`，S6 的 `abc\n` 草稿被恢复，S7 输入变成 `abc\n/settings` → 命令不命中。`seed()` 现在清理草稿键。真机 `settings spec: **14/14 passed**`。
- **fixture 审计**：`--only K,M,V4` 用默认自动评分 fixture 时 K3 Missing/K5 lines=3；改用 `--session session-91bb6c4e-2821-4145-8922-8617686eb43e`（含图片附件 + 多行用户文本）后 **9/9 passed**；`session-a36543b1…` 只有 4 行（K5 仍差 1 行）。未改判据。
- 断言：新增 `S11: exactly one mode switcher in either preset`；render 508 → **509**，合计 **1,434**。
- 提交：`fix: de-duplicate the v1 mode switch and finish the settings sequence`（不 push、不发 tag）。

## 1.0.56 · 输入框 v1/v2 预设可切换（S11）（2026-12-12）

- **schema**：`input.composerStyle`（enum `v2`|`v1`，默认 `v2`，`apply:'instant'`）进入 `CORE.settingsSchema`，设置页自动出现（input 组）。`data-composer` 打在 `.dsh-cli-root`。
- **CSS**：v2 保持原规则不动；v1 全部为 `[data-composer="v1"]` 前缀，数值取自 1.0.26（`df70287`）：composer `border-top:0; border-radius:28px; padding:8px 0 0`、chip 行 `36px/gap4/padding 0 10px 2px`、输入行 `margin:0; padding:2px 14px 4px; border:0; border-radius:0; background:transparent`、textarea `12.5px`、卡片内 `.dsh-cli-statline { position:static; height:26px }`。
- **渲染**：`composerStyle === 'v1'` 时 ComposerBar 在 `+` 之后、权限 chip 之前渲染 `ModeSwitcher`（`dsh-cli-composer-mode`），并把 `StatusLine` 渲染到 `.dsh-cli-composer` 内部末尾；v2 维持"模式在卡片外状态行"。**统计仍引用宿主 dock，未自绘 pill**（`+` 行为不变，仍开命令菜单）。
- **真机（audit59/53551）**：v2 `{dataComposer:v2, radius:14px, borderTop:1px, inputRadius:12px, inputBg:white, inputBorder:1px, cbar:28px, modeInCbar:false, statInComposer:false}`；v1 `{v1, 28px, 0px, 0px, rgba(0,0,0,0), 0px, 36px, true, true}`；切回 v2 全部恢复。两种模式下点宿主 dock 首按钮均弹出「会话统计9 轮 271 步…」前 60 字一致。回归：`+` 打开命令浮层（overlay=1、picker=0）；`Ctrl+R` total=6、agent=0；`Esc` 关设置页后 `settings=0`、`activeElement=TEXTAREA`、在 composer 内。截图 `/tmp/composer59-v1.png`、`/tmp/composer59-v2.png`。
- **断言**：新增 3 条 S11（两套规则共存、v1 结构、v1 不自绘统计）；registry 的"模式切换在状态行"放宽为"v1 分支唯一例外"；render 505 → **508**，合计 **1,433**。
- **审计**：`--only K,M,V4` **7/9**——K3 Missing（fixture 会话无图片附件）、K5 FAIL（该 fixture native 多行文本只有 3 行），均与本次改动无关（默认 v2 未变），未改判据。
- 提交：`feat: let the composer switch between the classic and the current layout`（不 push、不发 tag）。

## 1.0.55 · 设置页 4 缺陷修复（S2/S3c/S7 部分）（2026-12-12）

- **S2 顶部 47px**：根因是设置页替换了 `.dsh-cli-root` 作为 CliPanel 根返回，而它的父级 `.dsh-cli-pane` 是 `static`，绝对定位落到了更外层的定位祖先。改为**在原 root 内追加绝对定位的设置节点**（`settingsOpen === true ? h(SettingsPage, …)`），父级就是 `.dsh-cli-root`（position:relative）。真机四边差 **0/0/0/0**。
- **S3c `caps.totalTabs`**：载入持久化 tabs 后把夹取结果写回 `localStorage`（`TABS.list.slice(-caps.totalTabs)` + 回写）。真机设 3 后刷新 `tabs=3`。
- **S7 Esc**：设置页的键盘处理改为 **document 级 keydown 捕获**（原来只挂 `onKeyDownCapture` 在根节点上，焦点不在页内时收不到 Esc）；关闭后 rAF 逐帧重试（≤10 帧）把焦点还给 `.dsh-cli-input textarea`，失败 `console.warn('[dsh-cli-panel] settings: focus restore failed')`。真机：`settings=0`、`activeElement=TEXTAREA`、`inComposer=true`。**遗留**：同一流程里 Esc 之后 `/settings` 未打开（`opened=0`；冷启动单独测 `/settings` 可开）。
- **S8 复制 JSON**：复制时同时把 JSON 写入只读框（剪贴板成功也渲染），真机读到 `{ "layout.columns": 3, …`。
- **S9 口径**：脚本每轮清 `dsh-cli.draft.*` 与 textarea 后再粘贴 2 张，真机 chip 数 **2 → 0 → 2**。
- 真机 `verify-settings.mjs`：**13/14 passed**（唯一 FAIL 为 S7 的"命令重开"半边）。
- 提交：`fix: fill the settings page and restore focus after Esc`（不 push、不发 tag）。

## 1.0.54 · P0：Enter 默认发送 + 拒发保留草稿 + Ctrl+R 过滤子会话（2026-12-12）

- **Enter 根因与修法**：`KEY_SPECS` 的 Enter 规格（`client.js:5171-5180`）此前要求 `settingsValues()['input.enterBehavior'] === 'send'`；设置快照缺失/读不出时条件为假，Enter 退化成换行，而旧 send 路径在 `face.prompt` 返回 `ok:false` 或抛错时**先清草稿再报错**，于是"发不出去 + 连按回车内容消失"。改为：只有显式 `newline` 才关闭发送（`!== 'newline'`，异常按发送处理）；`face.prompt` 拒绝、`face.command` 拒绝、抛错三条路径都恢复 `setDraft(rawDraft)`（图片同时 `setPastes(activePastes)`），草稿只在确认发送成功后清。
- **Ctrl+R 过滤**：`historyEntries()`（`client.js:10246` 起）在合并 `remoteHits` 前按 `sessions.list.byId[hit.sessionId].origin` 过滤，`origin === 'subagent'` 的整条丢弃；本会话 `local` 提示历史不受影响。
- **断言**：新增 `P0: Enter sends with the default settings`、`P0: a rejected send keeps the draft`、`P0: the history overlay hides subagent prompts`；render 502 → **505**，合计 **1,430**。
- **真机（audit55 / 53511）**：CLI 挂载成功（`.dsh-cli-root=1`）；默认设置下输入 `hello` + Enter 后**草稿保留**（`value="hello"`、transcript 未新增）——证明"拒发不再吞内容"，但**本环境里发送未被接受**（历史会话未就绪），所以"成功发送 + 行数 +1"这一支**未取得读数**；`newline` 模式下 `value="helloabc\n"`、只换行不发送；`Ctrl+R` 浮层能打开（overlay=1），但用 `.dsh-cli-row` 选择器读到 0 行，**过滤前后条数与 agent 条目数未取到**（选择器不对，需下一轮用浮层真实行选择器重测）。
- **设置页 4 条缺陷暂停**（按指令），本轮 client 里保留了上一轮未提交的 S2/S3c/S7 修法与脚本改动。
- 提交：`fix: send on Enter with defaults and keep subagent prompts out of the history`（不 push、不发 tag）。

## 1.0.53 · 设置页验收脚本与真机读数（S1–S8）（2026-12-12）

- **新脚本** `scripts/verify-settings.mjs`（`--port/--token/--sessions/--shot`）：内置 `bootCli()` 把"桌面落地页 → 关遮罩 → 打开 CLI"固化成 4 步真实鼠标配方（`继续` 按钮不在 mask 节点内，需全局匹配；locator.click 会被遮罩拦掉），再做 S1–S10 十项检查；元素缺失输出 `Missing: <selector>`、不抛异常，失败非零退出。
- **真机（audit55 / 53501）**：`settings spec: 10/14 passed`。读数：gear/add 均 28×28 同 y=851、svg 且 text 空；设置页标题「设置」、4 组 11 行、四边差 0/0/0 但 **top 47px**；columns=2 拒新列（cols=2 + 「最多 3 行 × 3 列…」）；paneTabs=2 拒第 3 个（提示「每个窗格最多 5 个会话…」）；panes=1 时已有 2 窗格仍在且新建被拒；showStats 0/1；Enter=newline 含换行；重置写盘生效；2 窗格设置页节点数 1。
- **FAIL 记录**：`caps.totalTabs=3` 未生效（存储仍 4）；Esc 关闭后找不到 composer textarea；设置页顶部 47px 未填满；showThumbs 恢复态 chip 数 6（跨 reload 草稿粘贴累积，测量口径问题）。
- 文档：REQUIREMENTS §12 按真实结果重写为 S1–S8（S1/S3/S5/S8 已实现；S2/S4/S6/S7 部分），README/AGENTS Checks 各加一行脚本说明。
- 提交：`test: script the settings acceptance checks and record the readings`（不 push、不发 tag）。

## 1.0.52 · 设置页收尾与验证尝试（2026-12-12）

- **收尾两个缺口**：① `input.showThumbs` 接线——根节点按设置加 `.dsh-cli-no-thumbs`，CSS 只隐藏图片 chip 条 `.dsh-cli-pastes`（占位与发送不受影响）；② 多窗格只让聚焦窗格进设置页——`SETTINGS_UI` listener 比较 `activePanelId` 与 `panelIdRef.current`，单 pane 时兜底。
- **断言**：新增 `S1: the settings button renders a host svg and opens the page`、`S2: only the focused pane shows the settings page`、`S3: showThumbs hides only the chip row`（render）、`S4: paneSplit refuses a new pane past a lowered cap and keeps the layout` 与 `S4: canAddCell refuses growth past a lowered pane cap`（core）；core 419→**421**、render 498→**502**，合计 **1,427**。
- **环境重建**：按主线程给的复制法建 `/tmp/dsh-set52b/profiles/audit52`（`~/.dsh/profiles/desktop` 拷贝），把复制里的 `node_modules/dsh-cli-panel` 软链改成绝对路径（原相对链在复制后断裂，日志 `skipping profile bundle "dsh-cli-panel"`），并复制 `~/.dsh/sessions`（479 个会话）；端口 53471 实例启动成功、日志无 `skipping profile bundle`。
- **验证结果**：自动化仍无法打开 CLI 视图——桌面落地页点 `[aria-label="CLI"]` 后 `.dsh-cli-root = 0`（`pickers=0 composers=0 cadd=0 csettings=0`，`dsh-cli.panes` 未被写入）；**9 项真机读数与 `/tmp/set52-*.png` 截图均未取**，不编数字。
- 提交：`fix: verify the settings page and wire the last switches`（不 push、不发 tag）。

## 1.0.51 · 设置页骨架与全部配置项（S1–S6，部分验证）（2026-12-12）

- **CORE schema**：新增 `CORE.settingsSchema()`（8 项，分组 layout/caps/input，`apply:'new'|'instant'`）与 `CORE.readSettings(raw)`（缺少补默认、越界夹取、未知 key 丢弃、枚举回退、坏 JSON 恢复、`layout.panes ≤ columns×rows`）。导出面 87。
- **存储**：`localStorage['dsh-cli.settings']`，一份模块级快照 `SETTINGS_VALUES`，`settingsValues()/settingsWrite()/settingsPatch()/settingsReset()` 集中在 CORE 之后；`useSettings()` 供组件订阅。
- **上限接线**：`canAddCell` 新增可选 `limits{columns,rows,panes}`；`paneSplit` 新增 `maxPanes`；`paneMoveToPane` 调用点传 `caps.paneTabs`；`tabsAppend`/载入用 `caps.totalTabs`；split 的提示上限取设置值。默认值与原硬上限一致（3/3/9/5/20），**调小只影响新建**。
- **设置按钮**：`.dsh-cli-cbar` 内、`+` 之前新增 `.dsh-cli-csettings`（宿主 `settings-outline` 两条 SVG path 原样内联、28×28 盒 / 15px 图标）。
- **设置页**：`SettingsPage` 占用 CLI 内容区（`.dsh-cli-settings`），标题「设置」、按 schema 分组渲染行（开关/枚举/数字步进 + "下次新建生效/立即生效"注释）、session 组三行（权限/模型/输出模式，复用宿主既有打开逻辑）、底部「↑↓ 选择 · ←→ 调整 · Esc 返回」+ 重置 + 复制 JSON；键盘 ↑↓/←→/Enter/Esc；`/settings` 命令通过 `SETTINGS_UI.open()` 打开。
- **即时生效**：`input.showStats` 控制状态行渲染；`input.enterBehavior='newline'` 时 Enter 不再发送（KEY_SPECS 的 when 条件加 settings 判断）。
- **测试**：core +10（读校验 7 + canAddCell 3）、render +3（按钮/图/页面结构）；core 409→**419**、registry 498→**504**、render 495→**498** = **1,421**。
- **未验证**：本轮隔离 profile 目录在 /tmp 清理中丢失（`dsh --profile click34` 报 profile does not exist），**未起真机实例**；按钮/页面/逐项生效/只影响新建/showStats/Enter 行为/Esc/重置复制 9 项真机读数全部未取。
- 提交：`feat: add a full-screen settings page behind a gear button`（不 push、不发 tag）。

## 1.0.50 · hash/命令通道 + `…` 宽度归一（L9c）（2026-12-12）

- **hash 通道**：`homeRequested()` 先读 `location.hash` 里的 `cliHome`（`#cliHome=conversation`），再读 query、最后 `localStorage`。带 token 的访问里宿主会清空整个 query，hash 不被清，所以这是可靠的 URL 通道。
- **`/home` 命令**：`/home conversation|panel` 写 `localStorage['dsh-cli.home']` 并提示「刷新后生效」；`/home` 无参数显示当前值。命令表 `COMMAND_SPECS` 新增 `home` 项（`group:'diag', order:6`）。
- **`…` 归一**：给宿主 `contextMenu.button` factory 传 `className:'dsh-cli-chrome-more'`，CSS 只改 `width/min-width/padding`（`28px !important / 0`）与 svg 16px，不动宿主 svg 与 `size:'sm'`、保留 `label`。真机：盒 **28×28**（原 36×28）、svg **16×16**、`aria-label="更多操作"`、点击后 bodyChildren 4→6 且菜单含宿主 4 项。
- **真机（53451）**：`#cliHome=conversation`（localStorage 空）→ `data-cli-active-panel="null"`、`cliRoots=1`、`data-native-embed="host"`、点 `▯` 右栏宽 **648**、`cliRoots 1→1`；`/home panel` → `localStorage['dsh-cli.home']="panel"`；panel 模式 `…`/`▯` 均 **28×28**、`▯` `textContent=""`、`…` svg 16×16；`hostEditables=0`、`ours=1`、`Esc` 关 picker 且焦点回 TEXTAREA。
- **未达成**：`/home panel` 后用**带 hash 的 URL** 刷新仍是 conversation（hash 优先级最高），需去掉 hash；`L7` 溢出在本次 fixture（5 个短标题 tab）`scrollWidth=462=clientWidth`，未复现溢出。
- 断言：无新增；`registry` 493→**498**（命令表检查），core 409 / render 495，合计 **1,402**。
- 提交：`fix: let the hash flag choose the cli home and normalize the more button`（不 push、不发 tag）。

## 1.0.49 · chrome 宿主图标 + conversation 模式嵌入（V7/L9b）（2026-12-12）

- **图标**：`▯` 改为宿主同源 SVG——数据取自 asar `dsh-web-frontend/dist/assets/index-Ciz7DZxv.js` 的 `panel-left-outline/regular`（`viewBox="0 0 16 16"`、`stroke-width 1`、两条 path：`M13.5 1.5H2.5C1.94772…` 矩形 + `M5.5 1.5V14.5` 分隔线），按宿主 `ExpandButton.module.css` 以 **28×28 按钮 / 15×15 图标 / `scaleX(-1)` 镜像**渲染；按钮文本 `textContent === ""`。`…` 去掉我们的 `className`，保留宿主 `size:'sm'`，宿主 Button 自有度量（实测 36×28，svg 16×16）。
- **conversation 模式嵌入**：根因是 `main.conversation` 注册未声明 session 子槽，slot kit 不注入 `SessionProvider`，嵌入判定失败回落 `renderNative`。补上 `children: { 'cli.embed.scope': { kind:'single', scope:'session' } }` 后，`?cliHome=conversation` 实测 `embed=1`、`data-native-embed="host"`、**无 recursive render**、无 fallback 日志；`▯` 打开右栏后 `cliRoots 1→1`、右栏宽 **648**。
- **回归**：`Esc` 关 picker 且焦点回 TEXTAREA；宿主 contenteditable 可见数 0、我们的 composer = 1、聚焦窗格 = 1；panel 模式 `▯` 仍是 handover（cliRoots 1→0、右栏 648）。
- **断言**：新增 `N3: the chrome icons are host svg paths, not text glyphs`；render 494 → **495**，合计 **1,397**。
- **未完成**：未找到宿主原生头部 `[data-sidebar-right-expand]` 按钮做同屏尺寸对比（conversation 模式下该 seat 不渲染），尺寸基准用的是宿主 CSS 与实测盒；截图 `/tmp/fin49-icons.png`。
- 提交：`style: draw the chrome icons with the host glyphs`（不 push、不发 tag）。

## 1.0.48 · home=conversation 探针（L9b）（2026-12-12）

- **开关**：`localStorage['dsh-cli.home'] === 'conversation'` 或 URL `?cliHome=conversation`；默认 off，面板行为与 1.0.47 完全一致。`homeRequested()` / `HOME` / `HOME_STATE` 位于 `client.js:10196-10220` 附近。
- **引擎**：home=conversation 时不再注册 `main` 面板，改为 `ctx.slots.register({ name: 'main.conversation', priority: -1 }, HomePanel)`（single 槽低者优先，与侧栏抢位同一套）。`HomePanel` = `EMBED_KIT.Provider` + `CliBoundary` + `CliMulti`，并写 `document.documentElement[data-cli-active-panel]`（读 `layout.panelInfo.getSnapshot()`）；3 秒内无 `.dsh-cli-root` → `homeFallback()`：打印 `[dsh-cli-panel] home: fallback to panel`、写回 `panel`、卸下 conversation 入口并装回 `main`。
- **`▯` 分流**：`HOME === 'conversation'` 时直接 `layout.openRightbar(true,false)`（400ms 重试一次），不 handover；关闭仍 `closeRightbar`。**文件卡片**在 conversation 模式下直接 `layout.openRightbar` + `sidebarRight.openResourceIn`，不写 `RIGHTBAR_NOTICE`。
- **真机（53421）**：conversation：`cliRoots=1`（root rect 291,36,490×853）、`data-cli-active-panel="null"`、`▯` 打开后右栏宽 **648**、再点收起 **0**，CLI 全程存在（1→1→1）；`hostEditables=0`、`ours=1`、`chrome=2`。panel 默认：`▯` → `cliRoots 1→0`、右栏 **648**（handover 未变）。
- **embed**：conversation 槽 `embed=0`、`data-native-embed="fallback"`（无 kit → 回落 renderNative，**无祖先递归**）；panel 模式仍 `embed=1`、`data-native-embed="host"`。
- **断言**：新增 `P1: home=conversation mounts the cli in the host conversation seat`；render 493 → **494**，core 409 / registry 493，合计 **1,396**。
- **未完成**：右栏内容为空面板（`visibleDesc=4`，页面内无法调用 `sidebarRight.openResourceIn`）；文件卡片点击路径未真机点击；panel 模式 `activePanelId` 未采集；L7/V4/Esc/`+` 回归本轮未重跑。
- 提交：`feat: run the cli in the conversation slot behind a flag`（不 push、不发 tag）。


## 1.0.46

未发布（版本号跳过）。

## 1.0.47 · 隐藏宿主 composer 卡片（全路径）（2026-12-12）

- **根因**：1.0.34 只隐藏 `[data-slot="conversation.composer.bar"] > div:has(textarea)`，但宿主输入是 **contenteditable 卡片**（`div.uV2eYG_card > … > div[contenteditable]`），选择器一直没命中 → 宿主原生 composer 与 CLI composer 同时显示（用户 v1.0.45 截图：两个输入框）。
- **真机 DOM**（53411）：`[data-composer-seat] > [data-slot="conversation.composer"] > .wSkVaW_composerStack > [data-slot="conversation.composer.bar"] > .uV2eYG_root > (.uV2eYG_card（含 contenteditable/权限/模型/发送）, .uV2eYG_dock > [data-slot="conversation.composer.dock"]（统计胶囊）)`。
- **修法**（`client.js:5886-5892`）：只隐藏卡片 `[data-composer-seat] [data-slot="conversation.composer.bar"] > div > div:has([contenteditable])`（含 `:has(textarea)` 兼容变体），**dock 是卡片的兄弟节点**，保持挂载；宿主节点不做 position/transform 改动。
- **三路径真机（53411）**：embed `seatTextareas=0`、`seatEditables=0`、`ours=1`；fallback（`dsh-cli.embed=0`）`embed=0`、`ours=1`、`seatTextareas=0`；2 窗格 `embed=2`、`ours=2`、`seatTextareas=0`。宿主 composer 卡片三路径均不可见。
- **dock**：14:xx 读数里 `[data-slot="conversation.composer.dock"]` 为 `display:contents`（容器 rect 恒 0），其触发按钮文本 `9 轮 271 步·55 tok/s`，点击后弹层文本以「会话统计9 轮 271 步模型用时99分56秒…」开头——dock 仍可点出弹层（1.0.34 成果未倒退）。
- **回归**：`+` 中心命中自身、聚焦窗格数=1、`Esc` 关 picker 且焦点回 TEXTAREA；截图 `/tmp/dual47-fixed.png`、`/tmp/dual47-fallback.png`、`/tmp/dual47-multipane.png`。
- **断言**：同步 `the embed viewport ends at the composer and only the input card is hidden` 到新选择器；core 409 / registry 493 / render 493 = **1,395**。
- **未完成**：9 窗格路径未重测（2 窗格已验证）；dock 容器 rect 为 0 属 `display:contents` 语义，未单独给胶囊按钮的 rect。
- 提交：`fix: hide the host composer in every embed path`（不 push、不发 tag）。

## 1.0.45 · 会话选择器过滤 agent 子会话（E6）（2026-12-12）

- **判据**：`row.origin === 'subagent'`。来源：宿主 `dsh-client-ui-workspace/src/client/tree.ts:235` 的 `sessionVisible()`；写入点 `dsh-subagent/src/child-agent.ts:146,150`；客户端字段 `SessionSummary.origin?: 'subagent'`。**未用 `parentId`**（普通 fork 也带父 id 但无 `origin`，会误杀）。
- **改动**：`rowsOfPicker` 加 `.filter(row => row.origin !== 'subagent')`（`client.js:8841-8843`），顶栏计数用的是同一个 `rowsOfPicker.length` 所以同步；`CORE.sidebarSections.visible()` 补同一条件（`:2229-2231`）；picker 行加 `data-origin`（`:8917`）供不变量检查。`tab`/`pin`/`archive` 未动（基于已打开/成员集合）。
- **断言**：`P1: sidebarSections hides origin=subagent sessions`（core：workspace/pin/archive 三处都指向子会话，序列化结果不含其 id）；`P1: the pane picker drops origin=subagent rows`（render：5 行 fixture = 3 普通 + 2 subagent → 渲染 3 行、文本不含子会话标题）。
- **真机（53391）**：`+` 打开后 `rows=60`、顶栏 `60 个会话`、每行 `data-origin=""`、`subagentRows=0`；Esc 仍关闭且焦点回 TEXTAREA。**本 profile 无子会话样本**，未取得过滤前后真机条数对比。
- **闸门**：core 408 → **409**、render 492 → **493**，合计 **1,395**；`npm run check` exit 0、`check-docs` ok。
- 提交：`fix: keep subagent sessions out of the pane picker`（不 push、不发 tag）。

## 1.0.44 · Esc 关闭 + picker + chrome 不再吃点击（E5）（2026-12-12）

- **Esc**：`SessionPicker` 新增 `forced` / `onCancel`；`Esc` 分支在 forced 模式下清空过滤词并调用 `onCancel`（`client.js:8919-8929`），`/resume` 的 `picking` 路径保持原行为。`CliMulti` 新增 `cancelPicker`（`:13970-13985`）：`setMenuFor(null)` 后 30ms 把焦点还给该 pane 的 `textarea`（空格子回落到第一个 pane）。
- **chrome 吃点击**：`.dsh-cli-chrome` 容器 `pointer-events: none`、子项 `pointer-events: auto`（`:5607-5608`）；`.dsh-cli-pane-head` 右侧留 `64px`（`:5561`），`+` 不再落在 chrome 覆盖区。
- **真机（53381）**：`+` 打开 → 状态 `pick=1 rows=60`；Esc → `pick=0 picker=0`、`activeElement = TEXTAREA`（在 pane 内）；再点 `+` → `pick=1 rows=60`。`elementFromPoint` 在 `+` 中心命中 `dsh-cli-pane-add` 本身；chrome 两按钮均命中自身；`/` 面板 2→0、`Ctrl+R` 1→0。截图 `/tmp/esc44-before.png`、`/tmp/esc44-after.png`。
- **断言**：新增 `P1: Esc closes the pane picker and restores focus`、`P1: the view chrome never swallows pane clicks`；core 408 / registry 493 / render **492** = **1,390**。
- **未做**：agent 会话过滤（等诊断）；pane 级菜单（`.dsh-cli-pane-menu`）本轮未在 padding 改动后重新真机核对高度（padding 只改水平方向，head 高度未变）。
- 提交：`fix: let Esc close the pane picker and stop the chrome from swallowing clicks`（不 push、不发 tag）。

## 1.0.43 · V4 审计分组 + 需求定性收尾（2026-12-12）

- **V4 审计分组**：`scripts/verify-render.mjs` 新增 `check('V4', 'the focused pane carries the brand outline')`——2 pane 时恰好 1 个 `data-focused="true"`、`border-top-color = rgb(47, 111, 235)`、`box-shadow` 含 `rgba(47, 111, 235, 0.1) 0px 0px 0px 3px`；点击另一 pane 后焦点键转移且两侧 computed 值互换。`--only V4` → **1/1 pass**，`--only D,K,M,V4` → **12/12 pass**。
- **需求定性**：`A3`/`Ac2` 标 **本环境不可达**（`conversation.view` 入口在当前 shell 无可达切换器，两路径共用组件但无运行时证据）；`V1` 标 **部分**（5 个表面 alpha=1 有真机读数，`view-host` 表面本环境不可达）；`I5` 维持 **未验证**——真机尝试（53361：真实会话提交 `sleep 20` 回合后粘贴 1×1 PNG 并提交第二条）中回合未启动，`stop` 按钮 0、`dsh-cli.queue.<sid>` 无 key、DOM 排队条 0，未取得排队 images 读数。§0 补充状态取值定义（五档）。
- **Release notes 拼写**：`v1.0.42` 的 `Openening` → `Opening`，已 `gh release edit` 原地修正（复查 `Openening` 0 命中、`Opening` 1 命中），不改仓库文件、不重新发版。
- **断言**：core 408 / registry 493 / render 490 = **1,391**（未新增静态断言；V4 由真机审计覆盖）。
- 提交：`test: cover the focused pane outline and settle the remaining statuses`（不 push、不发 tag）。

## 1.0.42 · 窗格间距与圆角（V3）+ L1 读数（2026-12-12）

- **V3 达标**：`.dsh-cli-panes` `gap: 4px → 8px`（`:5599`）、`.dsh-cli-pane` `border-radius: 6px → 10px`（`:5648`）；画布底色本就是 `--dcli-surface-2 = #f6f7f9`（浅灰），pane 为白。真机 2 pane：`gap=8px`、相邻 pane 实测间隔 **8px**、圆角 **10px**、画布 `rgb(246,247,249)`、pane `rgb(255,255,255)`。
- **L1 读数**：基准 = 宿主 center column（`.pI_x6G_centerCol`，280,0→1440,900）。`.dsh-cli-view` 与 center column 四边差 **0/0/0/0**；`.dsh-cli-root` 与 `.dsh-cli-pane` 只差 1px 边框；左右 280px 为宿主侧栏，不计入 CLI 留白。
- **回归**：`--only D,K,M` → **11/11 pass**；D1 `gap=8.00px (want ≤12) panes=2 widths=566/566`，M3 `composerGapMax=-9`（与 1.0.41 相同），K1 `pad=14px/14px` 未受影响。
- **断言**：未新增（视觉值由真机读数与既有 D1/M3 覆盖）；core 408 / registry 493 / render **490** = **1,391**。
- 提交：`style: give the panes an 8px gutter and rounder cards`（不 push、不发 tag）。

## 1.0.41 · 聚焦窗格描边 + 收尾读数（V4 等）（2026-12-12）

- **V4 聚焦窗格**：不新造焦点系统——在 `activatePanel`（唯一焦点写入口）加 `PANEL_FOCUS_LISTENERS`，每个 `CliPanel` 把自己的 `panelId → paneKey` 注册到 `PANE_OF_PANEL`，`CliMulti` 订阅后给对应 pane 渲染 `data-focused="true"`（`client.js:7034-7050`、`:13820-13824`）。CSS：`.dsh-cli-pane[data-focused="true"] { border-color:#2f6feb; box-shadow:0 0 0 3px rgba(47,111,235,.10) }`（`:5618`）。注：`--dsw-alias-brand-primary` 在本主题解析成近黑（rgb(15,17,21)），故描边用实测品牌蓝字面量 `#2f6feb`。
- **真机读数（53341 / `/tmp/dsh-close41`）**：
  - V4：2 pane 时 focused=`b`，b 边框 `rgb(47,111,235)` + `rgba(47,111,235,.1) 0 0 0 3px`，a 为 `rgb(223,227,232)`/`none`；点 a 后 focused=`a`，样式整体转移。
  - L1：单 pane root 与 pane 同框、`background-color` alpha=**1**（视口左右边距属宿主侧栏/center column，不是 CLI 留白）。
  - V1：5 个表面（root/content/composer/stats/pane）alpha 全 = 1，`transparent=0/5`。
  - V3：`gap=4px`（需求 8–12，**不达标**）、`padding=10px`、`border-radius=6px`。
  - L7：真实会话 5 个 tab，`scrollWidth=789 > clientWidth=520`；点第 5 个 `scrollLeft 0→275`、`right 819.2 ≤ strip 820`；`Ctrl+Tab` 连按 4 次 `scrollLeft 0→156→314` 并保持可见。
  - 菜单定位：`.dsh-cli-pick` 顶部 **36**、`.dsh-cli-pane-head` 底部 **36** → 不压 TAB 条。
  - I5：**未验证**（需运行中的 turn 才能排队，本轮未触发模型回合）。
- **断言**：新增 `V4: the focused pane carries the brand outline`，render 489 → **490**；core 408 / registry 493 = **1,391**。
- **公开文档修正**：1.0.40 Release notes 曾写"`…` 菜单 3 项、profile 未加载 open-in-app"，第三方复验实测为 **4 项**（含「在应用中打开」）且 `open-in-app` 是 DSH 运行时自带；已用 `gh release edit` 修正该段，不重新发版。
- 提交：`feat: outline the focused pane and settle the remaining readings`（不 push、不发 tag）。

## 1.0.40 · `▯` 按钮接通宿主右栏（N2/L8/L9）（2026-12-12）

- **修法**：`▯` 复用 `openCardInRightbar` 的 handover 序列——`uiWorkspace.openSession(sid)` 交还焦点，随后 `setTimeout(reveal,500)` / `setTimeout(reveal,1500)` 两次 `layout.openRightbar(true,false)`（`client.js:13979-14015`）；关闭直接 `layout.closeRightbar()`。删掉了原来的静默 try/catch：异常走 `console.warn('[dsh-cli-panel] rightbar:', err)` + `setCapNotice(t('chrome.rightbarFailed'))`。
- **状态**：宿主右栏在 main 面板占焦点时宽度为 0，DOM 宽度不是可靠的"已打开"标志；改为模块级 `CHROME_RIGHTBAR`（`:6833`），remount 后 `aria-pressed` 仍为 true（实测 `back` 状态 `pressed=true`），关闭后 false。
- **真机（53321 / `/tmp/dsh-rb40`）**：开 → `cliRoots 1→0`、`colWidth=648`、`visibleDesc=4`、文本「空面板」；回 CLI → `pressed=true`；再点 → `colWidth=0`、`pressed=false`；再开 → 648。截图 `/tmp/rb40-open.png`、`/tmp/rb40-closed.png`。
- **只读结论**：① 本 profile **未加载** `@deepseek-ai/dsh-client-ui-open-in-app`（`cordis.yml` 与实例启动日志中 `open-in-app` 命中均为 **0**）→ 菜单只有 3 项（复制会话为 Markdown / 下载 Session 日志 / 反馈）；② 菜单 portal 计数本轮两次开/关均为 bodyChildren 4→4→4（未复现上一轮 6→5），但本轮菜单未成功弹出（无 session 态），**无法判定泄漏**。
- **断言**：新增 `N2: the rightbar button hands the session over and retries the open`；core 408 / registry 493 / render **489** = **1,390**。
- **未完成**：三项回归（merge/加列、`Ctrl+Tab`、宿主统计 pill）本轮未测；连点 3 次开/关未重测；右栏内容为空面板（未指定文件，属宿主 tab 语义）。
- 提交：`fix: hand the session over before opening the right sidebar from the chrome`（不 push、不发 tag）。

## 1.0.39 · 视图级 chrome：宿主 `…` 菜单 + 右栏按钮（L8/N1/N2，部分）（2026-12-12）

- **挂载点**：新增 `.dsh-cli-view` 包裹层 + `.dsh-cli-chrome`（`client.js:5607-5614`），在 `CliMulti` 的 pane map **之外**渲染一次（`:13933-13990`），保证任何窗格数下只有一份；kit 通过 `readEmbedKit()` 取得，`sessionId` 取 `PANEL_CTX.get(activePanelId)` 的当前会话，回落首个有 active 的 pane。
- **`…`（N1）**：直接 `kit.renderFactorySlot('contextMenu.button', {target:{kind:'sessionHeader',value:{sessionId}}, label:t('chrome.more'), className:'dsh-cli-chrome-btn', size:'sm'})`，即宿主原生按钮 + 宿主菜单；真机点开 portal，items = `复制会话为 Markdown` / `下载 Session 日志` / `反馈`（本构建未注册「在应用中打开」），`aria-haspopup=menu`、`aria-expanded false→true`。
- **`▯`（N2）**：按钮 + `aria-pressed` 已实现，点击路径为 `uiWorkspace.openSession(sid)` → `layout.openRightbar(true,false)`，关闭走 `layout.closeRightbar()`；**真机点击未生效**（cliRoots 仍 1、右栏宽 0、visibleDesc=0），handler 的 catch 把错误吞掉，未定位到具体缺什么；未回滚（无回归，`…` 可用）。
- **位置与不挡 TAB**：`… (1372,2) 28×22`、`▯ (1406,2) 22×22`（view 右边 1440、顶 2）；两钮 `elementFromPoint` 命中自身；最右 pane 的 TAB 中心命中 `.dsh-cli-pane-tab-label`。
- **断言**：新增 `L8: the chrome renders one more-button and one rightbar-button at any pane count`、`N1: the more button renders the host context menu factory`；core 408 / registry 493 / render **488** = **1,389**。
- **未完成**：`▯` 打开/关闭右栏真机未通过；菜单缺「在应用中打开」；`aria-expanded` 关闭态与 Escape 后 bodyChildren 未完全归位（6→5）。
- 提交：`feat: mount the host more-menu and rightbar buttons in the view chrome`（不 push、不发 tag）。

## 1.0.38 · TAB 贴顶与标题滚动收尾（L5/L6/L7）（2026-12-12）

- **L5 贴顶 2px**：根因是窗格 `border-top:1px` + head 内容偏移；给 `.dsh-cli-pane-head` 加 `margin-top:-2px`（`client.js:5572`）。真机基准 = **窗格 border-box 外边**：`paneTop=10`、`headTop=9`、`activeTop=10`、**偏差 0**（此前 12 vs 10）。上两角 9px、下两角 0、`border-bottom-width 0`、未选中 `matrix(1,0,0,1,0,2)`、选中 `none`。菜单 `top:36px` 按 head 高度 27px 保持。
- **L6 去掉 JS 截断**：删除渲染层 `((tabTitles…||id)).slice(0, 16)`，改由 CSS 截断（tab `overflow:hidden; max-width:200px` + label `display:block; min-width:0; overflow:hidden; text-overflow:ellipsis`）。
- **L7 溢出能力**：`overflow-x:auto` + 右端 mask 渐隐 + active tab `scrollIntoView` + wheel 横滑；真机 `Ctrl+Tab` 在本 pane 内连切 4 次 `alpha→beta→gamma→delta→epsilon`，全部可见；但 fixture 标题为未知会话（显示「未命名」）→ 5 tab 仅 75px/个，**未复现溢出**（`scrollWidth=clientWidth=520`，`scrollLeft=0`），L7 标"部分"。
- **P1 通过**：600px 窗口 `/status` 由审计脚本的真实路径打开：`overflow-y=auto`、`scrollH=1153`、`clientH=24`、`scrollTop 0→1114`、尾项可见、Escape 关闭、900px 下同样 `auto`。
- **K2 同步 N6 新语义**：宿主 composer seat 与统计 dock 必须保持挂载（`hostDock=1`），几何判据不变；`scripts/verify-render.mjs` 的 K2 从"seat display none"改为"seat 可见 + dock 存在"。
- 审计 `--only D,M,K,P`：D1/D2/D3 + M1/M2/M3 + K1–K5 + P1 = **12/12 pass**。
- 闸门：core 408 / registry 493 / render 486 = **1,387**；`npm run check` exit 0、`check-docs` ok。
- 提交：`fix: seat the tabs on the pane edge and let the strip scroll`（不 push、不发 tag）。

## 1.0.37 · TAB 改为凸出样式（L5/L6/L7，部分）（2026-12-12）

- **样式**（`client.js:5573-5580`）：`.dsh-cli-pane-tab` `border-radius: 9px 9px 0 0`、`border-bottom:none`、`transform: translateY(2px)`、半透明白底；`.active` 纯白 + `z-index:2` + `transform:none` + `box-shadow: 0 -2px 6px rgba(0,0,0,.05)`；`.dsh-cli-pane-head` 改 `align-items:flex-end; padding:0 8px`。
- **溢出**：`.dsh-cli-pane-tabs` 改 `overflow-x:auto`（原 `hidden`）、`scrollbar-width:none`、右端 `mask-image` 渐隐；active tab 渲染时 `scrollIntoView({block:'nearest',inline:'nearest'})`；`onWheel` 把纵向滚轮转成 `scrollLeft`。
- **两处硬编码**：`.dsh-cli-pane-menu` `top:38px → 36px`（head 高度实测 27px + 8px 间距）；`paneDropAction` 的 head 判定带用 `headRect` 实测值（无魔法数），`dropActionOf` 仍查询 `.dsh-cli-pane-head` 未改名。
- **真机读数（53291 / `/tmp/dsh-tab37`）**：上两角 `9px/9px`、下两角 `0px`、`border-bottom-width 0`、未选中 `matrix(1,0,0,1,0,2)`、选中 `none`；**上沿偏差 2px**（activeTop 12 vs paneTop 10，未达标）；2 列窗格 5 个 tab `scrollWidth=520 = clientWidth`（未溢出，标题 16 字符截断后仅 ~75px/个）；多窗格输入隔离 PASS（三格 value 分别 `pane-1/pane-2/pane-3`）；多窗格 `Ctrl+Tab` PASS（A `a1→a2`、B `b1` 不变）；merge PASS（panes 2→1）、右边缘增长 PASS（cols 2、panes 2）；**600px `/status` 仍未打开（P1 未验证）**。
- **测试**：新增 `L5:` / `L6:` / `L7:` 三条静态断言，render 483 → **486**（core 408 / registry 493），合计 **1,387**。
- **未完成**：TAB 上沿 2px 偏差未消除（最后一次负 margin 调整未复测）；5 tab 溢出与自动滚入未取得溢出场景读数；`Ctrl+Tab` 自动滚入第 5 个 tab 未测；`--only D,M,K,P` 未跑；L5/L7 在 REQUIREMENTS 标"部分"。
- 提交：`feat: make the pane tabs protrude from the pane edge`（不 push、不发 tag）。

## 1.0.36 · 3×3 网格收尾：空格子 + 收缩（L2）（2026-12-12）

- **空格子占位**（A）：`rows*cols > panes.length` 时，每个空格子渲染 `.dsh-cli-grid-empty` + `.dsh-cli-pane-pick`（`client.js:13816-13833`）；点 `＋` 打开 pane 级 `forcePicker`，选中后 `addPaneAt(index,id)` 在该格插入新 pane（`:13590-13602`）。占位格不是 pane：不占 `TABS`、不渲染 composer、不 retain、不参与拖放判定。
- **网格收缩**（B）：新增纯函数 `CORE.fitGrid(rows,cols,count)`（`:1836-1876`）——在能容纳 pane 的前提下取面积最小、列数最少的行列（6→3×1、9→4→2×2、9→1→1×1、4→5→3×2）。仅在 `panes.length` **减少**时触发收缩 effect（`:13540-13552`），恢复出来带空格的 2×2 不会被误缩。
- **真机（53281 / `/tmp/dsh-grid36`，1440×900）**：初始 `1×1 panes=1`；右边缘 → `1×2/2 panes`、`1×3/3 panes`、第 3 次**拒绝**并提示「最多 3 行 × 3 列（9 个窗格），本次拖放已拒绝」（cols 仍 3）；下边缘 → `2×1/2 panes`、`3×1/3 panes`；9 格（3×3）36 对 pane 矩形相交**最大值 0**；旧形状 `{list:[a,b],stacked:true}` 刷新后 `grid={rows:2,cols:1}`、DOM `data-grid-rows=2 data-grid-cols=1`、panes=2（读入即写回新形状）；merge 后 panes 2→1、grid 1×2→1×1；2×2+1 pane → 3 个占位、`＋` 点击后 picker 出现（`.dsh-cli-pick`=1）。截图 `/tmp/grid36-1x1.png`、`/tmp/grid36-2x2.png`、`/tmp/grid36-3x3.png`、`/tmp/grid36-capped.png`、`/tmp/grid36-emptycell.png`。
- **审计**：`scripts/verify-render.mjs --only D,M` → **6/6 pass**（D1/D2/D3/M1/M2/M3）；core 406 → **408**（fitGrid 4 用例、canAddCell 上限），render 482 → **483**（空格子占位），合计 **1,384**。
- **未复验**：9 格满后第 10 次拖放真机（同一 `canAddCell` 路径，单测覆盖）、多窗格各自输入、网格下 `Ctrl+Tab`、600px `/status`（P1 探针未打开）；`L2` 在 REQUIREMENTS 仍标"部分"。
- 提交：`feat: finish the 3x3 grid with empty cells and shrink`（不 push、不发 tag）。

## 1.0.35 · 分屏改为 3×3 网格（L2，部分）（2026-12-12）

- **数据模型**：`panes` 保持 `{key,tabs[],active,mode}`；新增 `grid:{rows,cols}` 状态。`CORE.GRID_MAX = 3`、`CORE.canAddCell(rows,cols,side)` 为唯一上限判断（`client.js:1824-1834`）。
- **持久化**：`dsh-cli.panes` 新形状 `{grid,list,weights}`；读到旧形状 `{list,stacked,weights}` 时迁移（stacked → 单列，并排 → 单行）并在读入时夹到合法行列（`:6870-6905`）。旧数据不再丢 panes。
- **渲染**：`.dsh-cli-panes` 加 `.dsh-cli-panes-grid`，`grid-template-columns/rows` 由 `--dsh-grid-cols/rows` 驱动（`:5487-5496`，容器 `:13770`）；单个窗格仍是 `.dsh-cli-pane`。
- **拖放**：窗格右/左边缘 → `cols+1`，上/下边缘 → `rows+1`；`splitAt` 先过 `canAddCell`，超限复用 `panel.splitCapped` 提示（`:13585-13607`）；TAB 条 merge 逻辑未改。
- **分割条**：网格下**隐藏**（`.dsh-cli-panes-grid > .dsh-cli-pane-splitter { display:none }`），`weights` 仍持久化但不再驱动布局。
- **断言**：3 条依赖精确 class 字符串的旧断言改为新版语义（`dsh-cli-panes-column` 只在单列网格出现），core 导出面 82 → 84（`GRID_MAX`/`canAddCell`）；core 406 / registry 493 / render 482 = **1,381**，`npm run check` exit 0。
- **未完成（如实记录）**：空格子 `＋` 占位未渲染；9 格真机不重叠、右/下边缘增长、持久化迁移、TAB merge 的真机读数未做；`scripts/verify-render.mjs` 的 `seedPanes` 仍是旧形状（审计脚本未同步）；L2 在 REQUIREMENTS 标为"部分"。
- 提交：`feat: lay the panes out on a 3x3 grid`（不 push、不发 tag）。

## 1.0.34 · 状态行改用宿主真统计按钮（N6）（2026-12-12）

- **根因**：宿主三颗统计 pill（ActivityPill / UsagePill / ContextMeter）一直在嵌入树里真实渲染，是插件自己用 `display:none` 藏掉了整块 `[data-composer-seat]`，再用自绘的 `.dsh-cli-pill` 假装。自绘行没有 `role`/`onClick`，点了什么都不发生。
- **路线**：宿主归位、我方让位。`[data-composer-seat]` 不再隐藏，只藏 `[data-slot="conversation.composer.bar"] > div:has(textarea)`（输入卡片）与 `[data-slot="conversation.input.dock"]`（目标 dock）；**宿主统计 dock 及其祖先链不做任何 position/transform/z-index/DOM 搬家**（实测：`composerSeat` 是 `will-change: transform` 合成层 + fixed 包含块，平移后几何到位但命中区不跟随；抬 z-index 也无效）。
- **我方布局**：删除自绘 activity/usage/context 三块（原 `client.js:8354-8383` 及其专用 CSS/计算），保留版本号 + 模式切换；新增 `.dsh-cli-statline`（`position:absolute; bottom:var(--dcli-composer-bottom,104px); right/left:10px; justify-content:flex-end; pointer-events:none`，内部 `.dsh-cli-stats` 开 `pointer-events:auto` 并带不透明底），作为 root 级 sibling 渲染，正好落在宿主 dock 那一行右侧；composer 只保留输入行。
- **真机（53271 / `/tmp/dsh-stat34c`，1440×900）**：dock pill y=**772**、statline y=**776**（偏差 **4px**）；`elementFromPoint(pill 中心)` 命中 **`bOPqQW_label`（pill 内部）**；真鼠标点活动 → `bodyChildren 4→5`、宿主弹层 `div.bRhRbq_panel` rect `(628,605) 300×159`、文本「会话统计…152 tok/s」、`aria-expanded false→true`；点用量 → 同尺寸弹层、文本「Token 用量780,198,696 tok…缓存命中98%」；Escape 关闭（5→4）。`.dsh-cli-flow` bottom 798 == composer top 798（transcript 不被压）；flow 高度 730→752（+3.0%，≤5%）；自绘 `.dsh-cli-stat-*` = **0**。
- **上下文 pill**：本会话未渲染出独立 ContextMeter 节点（查询为空），如实记录；dock 内为 2 颗（活动 + 用量）。
- **回归**：输入框可输入；模式切换 `卡片` 生效；`Ctrl+Tab` active `[false,true]→[true,false]`；600px 窗口 `/status` 仍 `overflow:auto`（scrollH 1214 / clientH 543）。
- **测试**：原引用自绘 pill 的 3 条断言改为 N6 结构断言（宿主 dock 自然流 + statline + 无定位覆盖），core 406 / registry 493 / render 482 = **1,381**。
- 截图：`/tmp/stat34c-line.png`、`/tmp/stat34c-popup.png`。
- 提交：`feat: reuse the host statistics buttons in the status line`（不 push、不发 tag）。

## 1.0.33 · 数据层上限：20 全局 / 5 每格 / Ctrl+Tab（2026-12-12）

- **L4b 禁静默淘汰**：`TAB_LIST_MAX = CORE.PANE_MAX + 1`（10，超限 `shift()` 淘汰）改为 **`CORE.TABS_MAX = 20` 且无淘汰路径**；`addTab` 走纯函数 `CORE.tabsAppend`，第 21 个被拒并置 `TABS_NOTICE.refusal`，挂载中的 pane 通过 `TABS.listeners` 显示 `panel.tabsCapped`；`touchTabs` 全量写入，持久化读回保留全部 20 个。
- **L3 每格 5**：`CORE.PANE_TABS_MAX = 5`；`CORE.paneMoveToPane(list, key, id, maxTabs)` 在"目标 pane 已有 5 个且要移入的不在其中"时返回 `{capped:true}`；`claim`/`mergeInto` 显示 `panel.paneTabsCapped`。
- **K2 Ctrl+Tab**：在 pane 的 `onKeyDown` 里处理 `Ctrl+Tab`/`Ctrl+Shift+Tab`（只在焦点位于该 pane 时触发），只改本 pane 的 `active`。宿主实测：页面能收到 `Ctrl+Tab`/`Ctrl+Shift+Tab` 的 keydown 且 `defaultPrevented=false`，故直接采用该键，无需替代键。
- **E1 三套文案**：`panel.splitCapped`（3 行 × 3 列 / 9 窗格）、`panel.paneTabsCapped`（每格 5）、`panel.tabsCapped`（全局 20），中英双份写入 `client.js` 词典与 `locale/{en,zh}.json`。
- **一致性**：`PaneTabs` 不再 `slice(-8)`（与 20 上限一致）；drop 前的 `TABS.list.includes` 守卫保留（上限拒绝只发生在新增，不影响已有 id 的拖动）。
- **测试**：core 403 → **406**（`L4b:` / `L4:` / `L3:` 三条纯函数断言），render 480 → **482**（`K2:` / `E1:`），合计 **1,381**。
- **真机（53211 / `/tmp/dsh-lim33`）**：`dsh-cli.tabs` 预置 20 个 → 新增被拒、列表长度仍 20、前 3 个 id 未变、提示 `会话总数已达 20 个上限…`；单 pane 2 tabs 按 Ctrl+Tab → `active 1→0`、panes=1；截图 `/tmp/lim33-notice.png`。
- 提交：`feat: cap panes and sessions without silent eviction`（不 push、不发 tag）。

## 1.0.32 · 关闭图片表面缺口（I1–I8）（2026-12-12）

- **I2 chip 尺寸**：输入框上方缩略图 chip 统一 **54×54**（`client.js:5749-5757`，`box-sizing:border-box`、`object-fit:cover`、圆角 8）；粘贴 2 张真机 rect **[[54,54],[54,54]]**、chip 数 2。
- **I6 `agent/inbox/spliced`**：`rowsOfEntry` 新增该事件分支（`client.js:749`）。宿主 schema 为 `{target,start,removedCount?,inserted:UserMessage[]}`，逐条取 `inserted[].content` 的 image blocks（复用 `imageAttachmentsOf`），带图消息产出 user cell，三模式沿用缩略图 / `[图片 N 张]`；纯文本 splice 不进 transcript（队列 dock 已有该状态）。
- **I1 真机**：1 张=`▣`，2 张=`▣ ▣`（分隔空格，`▣` 计数 2），Backspace 一次剩 1；**I3**：native imgs=21 / cards thumbs=41 / log `[图片 1 张]`；**I4**：Ctrl+R 徽标 `2 张图片`。
- **I5**：写队列 `images: CORE.imageRecordsForStorage(...)`、读回 `pasteOfRecord`、提交取 `activePastes`，均有断言；真机排队态未构造。
- **I8**：`index.js:351-388` attachment 路由 `readFileSync` 后**原样返回字节**（无 sharp/canvas/转码）；宿主上传侧是否压缩未核，标"未验证"。
- **断言**：core 401 → **403**（I1/I5），render 474 → **480**（I2/I3/I4/I6/I7/I8），合计 **1,376**；断言名统一以需求编号开头。
- `docs/REQUIREMENTS.md` §10 的 I 组状态已改为真实状态（I2/I3/I6 → 已实现，I5 部分，I8 未验证）。
- 真机实例 53201（`/tmp/dsh-img32`）：截图 `/tmp/img32-paste.png`、`/tmp/img32-spliced.png`。
- 提交：`fix: close the image surface gaps (I1-I8)`（不 push、不发 tag）。

## 1.0.31 · 会话外文件走 session 作用域地址（2026-12-11）

- **根因**：宿主只为 **session 作用域** 的资源地址注册了 `text` tab type（`canOpen` 要求 `scope === 'session'`），`dsh-resource://file/absolute/...` 无人认领（会抛 `no registered tab type claims`）；而 session 作用域是把路径**相对会话 cwd** 解析的，绝对路径的前导空段被 `encodePath` 保留后才是"绝对拼写"——宿主原生 `openFile` 对 cwd 外路径正是这样做的（`dsh-resource://file/session/<sid>//tmp/x.html`）。
- **`CORE.rightbarAddress(sessionId, cwd, path)`**：新增纯函数（`client.js:4070` 附近，无需 React），把路径解析成 session 作用域地址——cwd 内的绝对/相对路径转相对；**cwd 外的绝对路径保留绝对拼写并补一个前导 `/`**（双斜杠）；段级 `encodeURIComponent`；`.`/`..` 段被过滤；无 sessionId 或路径为空返回 `null`。
- **两处调用**：`openCardInRightbar`（`client.js:10608` 附近）与 `OPEN.file`（`:13835` 附近）都改走该函数；`OPEN.file` 不再拼 `dsh-resource://file/absolute...`。cwd 外文件现在会真的在宿主右栏打开，不再提示"不在会话目录下"。
- **文案**：`preview.outsideCwd` 只用于"路径无效"，改为 `路径无效，无法在右栏打开：{name}`（en `invalid path, cannot open in the native right sidebar: {name}`），保留 basename。
- **单测**：`test/core.mjs` 新增 7 条 `rightbarAddress` 用例（cwd 内相对 / cwd 内绝对 / 等于 cwd / **cwd 外绝对断言双斜杠** / 空格与中文段级编码 / `..` 过滤 / 空 sessionId → null），core 394 → **401**，导出面 78 → 79，合计 **1,368**。
- **真机读数（53181，`/tmp/dsh-fix31`，1600×950）**：用页面内临时卡片（`/tmp/fix31-probe.html`，cwd 是本仓）触发点击 → CLI 让出（`.dsh-cli-root` 0）；`[data-rightbar-col]` `x880 y0 w720 h950`、**可见后代 59**、按钮 **11**、文本含 `/private/tmp/`、`fix31-probe.html`、`HTML`；**无** `no registered tab type claims`、**无** `no session surface is mounted`。截图 `/tmp/fix31-outside.png`。
- **审计脚本同步**：`scripts/verify-render.mjs` 的 E3 改为"没有 preview 节点 + active 行为 `pre-wrap` 全文本"，G1 的槽位统计 sentinel 改为 `▣`（`\u25A3`）；E3 结束时关闭浮层、K4 开头清残留浮层，避免它把后续模式检查判红。`--only E3,G,K,L,M,N,O,P` **23/23 pass**。
- **闸门**：`npm run check` exit 0（core **401** / registry 493 / render 474 = **1,368**）；`node scripts/check-docs.mjs` ok（30 项）。`client.js` **14,116** 行。
- 提交：`fix: address files outside the session cwd inside the session scope`（不 push、不发 tag）。

## 1.0.30 · 单一历史列表、可见图片占位、模型菜单方向键、view-host 不透明（2026-12-11）

- **`Ctrl+R` 真正只剩一张列表**：删除底部"全文预览"面板（`.dsh-cli-hist-preview` 节点与两条 CSS 规则）、删除 `historyNarrow` state / 透传 / 消费点及 640px ResizeObserver 测量 effect；**高亮行本身改为全文视图**——active 行走原始文本（不压成单行），新增 CSS `button.dsh-cli-match-active .dsh-cli-hist-text { white-space: pre-wrap; overflow: visible; text-overflow: clip; }`，列表仍是唯一滚动区，底部键位提示保留。真机：`.dsh-cli-hist-preview` **0** 个、行数 **14**、连按 `↓` **25** 次 `outside=0`、`Enter` 回填原文且未发送（host user 行 **18→18**）。
- **`Opt+P` 后 ←/→ 调思考强度**：`effortKeysFree()` 开头加 `if (overlay === 'model') return true`——模型菜单打开时方向键归菜单，不再因为"输入框有草稿"被放弃（此前 handler 返回 false 既不调值也不 preventDefault）。真机两组：空输入 `high → max`、caret `0 → 0`；草稿 `hello draft` `high → max`、caret `11 → 11`。退出菜单后 ←/→ 恢复移 caret。
- **图片占位符可见**：`IMAGE_SENTINEL` 从不可见 `U+2063` 换成可见单字符 **`▣`（U+25A3）**，"一字符一图"的计数/剥离逻辑不变。真机粘贴：1 张 → `▣`，2 张 → `▣ ▣`，删一个 → `▣`（剩一个）；`submit` 仍剥离占位符（core 断言 `submit drops the image sentinel` 通过）。
- **日志模式图片占位**：`renderLogLine` 的 `tone==='user'` 读取 `row.images`，有图时追加 `[图片 N 张]`（`row.imageCount`，en `[{count} images]`），新增 `.dsh-cli-log-images` 次要色样式。真机 log 模式命中 `[图片 1 张]`、`[图片 2 张]`。
- **黑雾加固**：`.dsh-cli-view-host` 加不透明 `background: var(--dsw-alias-bg-base, #ffffff)`；`CliView` 的兜底测量去掉 `innerHeight - top - 8` 的 `-8`（maxHeight 同步）。真机 `.dsh-cli-root` 背景 `rgb(255,255,255)`（alpha 1），root bottom **889** vs 视口 **900**（剩余 11px 是宿主 shell 自己的底部位置，不是本插件的 8px 带；`.dsh-cli-view-host` 只在 conversation.view 形态出现，本 shell 无可达入口，computed 未测）。
- **宿主窗口结论（asar 主进程）**：macOS 的 `createWindow` 用 `vibrancy: "sidebar"`、`visualEffectState: "active"`、`backgroundColor: "#00000000"`（全透明）；Windows 用 `backgroundMaterial: "acrylic"` / 透明 titleBarOverlay；欢迎窗 `vibrancy: "menu"`、`backgroundColor: "#00000000"`。**宿主窗口确实是透明/毛玻璃窗口**，任何非不透明表面都会透出桌面材质（灰雾来源）。
- **测试**：`core` 394（图片槽位用例的 sentinel 同步为 `U+25A3`）、`registry` 493（两条历史 preview 断言改成"单列表无 preview"与"高亮行内联全文"）、`render` 470 → **474**（新增 3 条静态断言：无 preview 节点、可见 sentinel、log 图片计数），合计 **1,361**；`npm run check` exit 0；`node scripts/check-docs.mjs` ok（30 项）。`client.js` **13,963** 行。
- **未改/已知影响**：`scripts/verify-render.mjs` 不在本轮允许清单内，其中 E3 仍读 `.dsh-cli-hist-preview`、G1 用旧 sentinel 统计槽位，跑 `--only E3`/`--only G` 会失败，需要下一轮同步（属测试脚本，非产品回归）。
- 提交：`fix: single-list history, visible image slots, effort arrows, opaque view host`（不 push、不发 tag）。

## 1.0.29 · 文件卡片交给宿主原生右栏（2026-12-11）

**行为变化（可回退）**：native 模式下点击"已编辑 N 个文件"等文件卡片，不再只弹"右侧栏下一版提供"提示，而是**把焦点交还宿主会话，并在宿主自己的右栏里打开该文件**——出现的是宿主原生的 tab、文件下拉、`+N −M`、分栏/单行、自动换行、`</>` 代码视图与 dockkit chrome，本插件没有绘制任何右栏 UI。

- **接线位置（`client.js`）**：`EmbeddedConversation` 的捕获阶段点击（`interceptCardClick` / `embeddedFilePath`，约 :11850）→ 新增 `openCardInRightbar(path)`（约 :10590，面板作用域）。只用公开服务：`uiWorkspace.openSession(sid)` → `layout.openRightbar(true,false)` → `sidebarRight.openResourceIn(sid, address)`。
- **地址规则**：`dsh-resource://file/session/<sid>/<相对会话 cwd 的路径>`，逐段 `encodeURIComponent`（不整串编码）。绝对路径在 cwd 之下才转相对；**不在 cwd 下**时保留面板并提示 `该文件不在会话目录下，无法在原生右栏打开`（绝对作用域实测会抛 `no registered tab type claims`，故不硬转）。
- **为什么必须"让出"**：宿主 `RightbarRoot` 仅在 `layout.panelInfo.activePanelId === null` 时渲染右栏子树；插件无法清空焦点，公开路径是让宿主主区接管该会话（`openSession` 自然得到 null）。代价是本面板会卸载——因此右栏调用在 `openSession` 之后 500ms / 1500ms 各补一次（实测同 tick 调用会让右栏被宿主导航重置回宽度 0）。
- **pendingNotice**：模块级 `RIGHTBAR_NOTICE.pending` 在卸载前记下 `{path, sessionId}`；面板下次挂载 700ms 后消费一次并 `setNotice('已在原生右栏打开 <basename>，点侧栏 CLI 可回到面板')`，消费即清空。
- **真机读数（53139 隔离实例，`/tmp/dsh-handover2`，1600×950，cwd=本仓的会话）**：点 `client.js` → `.dsh-cli-root` 0（让出），`[data-rightbar-col]` `x880 y0 w720 h950`、可见后代 **37467**、按钮 **14**、svg **13**、文本含 `client.js / 代码 / javascript` 与真实源码首行（无"文件不存在"）；页面无 `no session surface is mounted`。点侧栏 CLI 回来：`.dsh-cli-root` **1**，提示 `已在原生右栏打开 client.js，点侧栏 CLI 可回到面板`。点 `/tmp/not-allowed.txt`（cwd 外）：面板不卸载，提示 `该文件不在会话目录下，无法在原生右栏打开`，无报错。截图 `/tmp/handover-real.png`、`/tmp/handover-back.png`。
- **未验证**：连续两次点击时提示是否只一条（pendingNotice 每次消费一次，逻辑上不堆叠）；外链、`Ctrl+R`、`/`、模式切换的回归只跑了 `npm run check`，**未真机逐项点验**。
- **闸门**：`npm run check` exit 0（core 394 / registry 493 / render 470 = **1,357**）；`node scripts/check-docs.mjs` ok（30 项）。`client.js` **14,004 行**。
- 提交：`feat: hand the session over to the host right sidebar for file cards`（不 push、不发版）。

## 1.0.28 · `Ctrl+R` 扁平化历史浮层（2026-12-11）

**结构**：原来的两段式（跨会话命中 + 本会话历史，各自带标题）合并成**一张扁平列表**，时间倒序、跨会话混排；行首只有固定 8 字符的 `[MM-DD HH:MM]` 时间前缀，**没有项目名、没有会话 hash**。顶部标题变成 `反向搜索历史 · Ctrl+R · 当前/总数`；底部是约 40% 高的全文预览（`pre-wrap`、自身可滚动），再下面一行键位提示（`Enter 回填输入框 · ↑↓ 选择 · Ctrl-Y 复制 · Esc 取消`）。

- **数据层（`client.js` `historyEntries()`）**：把 `scoped`（宿主跨会话命中）与 `local`（本会话 prompt 历史）合并进一个 `merged` 数组；按 `at` 倒序（无时间戳的排最后，同刻保持原顺序）；`seenText` 按"压成单行 + 小写"的全文去重，保留最新一条；`/^\/\S*$/`（纯 slash 单 token）直接丢弃；返回 `{ local, scoped, rows, unified }`，`unified` 是同一数组的兼容别名。
- **行模板**：`historyStamp(at)` 输出 `[%m-%d %H:%M]`（本地时区，8 字符，无年份）；`historyOneLine(text)` 把换行/连续空白压成单空格；超宽由 `.dsh-cli-hist-text` 的 `text-overflow: ellipsis` 截断，不自己拼省略号。
- **布局与样式**：`.dsh-cli-hist-flat` 覆盖旧两列布局——列表在上（`flex:1` 自滚动），预览在下（`flex: 0 0 40%`，`white-space: pre-wrap`，顶部 1px 分隔线）；列表行 `padding 2px 6px`、`gap 8px`；活动行 `background: var(--dcli-surface-2, …)`（实测 `rgb(246,247,249)`）+ `border-radius 6px` + `outline: none`。
- **交互**：`↑/↓/Tab` 在同一数组上移动并 `revealActiveRow`；`Enter` 只回填（local 行带图片一起回填）不发送；`Esc` 关闭且不改输入框；`Ctrl-Y` 复制选中项全文（`navigator.clipboard`，普通 `y` 输入不受影响）；保留 `Ctrl+S` 范围切换（不再显示范围 chip，标题按用户规格只保留计数）。点击行为保持旧语义：跨会话行跳转对应 Session，本会话行回填。
- **卡片打开文件（最小版）**：宿主 `ChatView` 在 flow 内部重新 Provide 了 `openFile`，外层 `MarkdownDelegateProvider` 拦不住。现在在嵌入容器 `.dsh-cli-embed` 上以**捕获阶段** `onClickCapture` 拦截：`embeddedFilePath()` 只认"行内第一个 token 是路径形状"的按钮/链接（外链 `<a href=http…>` 直接放行），命中后 `preventDefault + stopPropagation` 并提示 `预览：<文件>（右侧栏下一版提供）`，不再触发宿主 `sidebarRight: no session surface is mounted` 错误框。右侧预览栏本身按用户方向留到下一版。
- **测试**：`core` 394 / `registry` 493（历史相关断言未改）/ `render` 466 → **470**（新增 4 条：扁平单列表与时间前缀、合并去重丢 slash、计数 + Ctrl-Y + 键位提示、卡片点击捕获），合计 **1,357**；`npm run check` 与 `node scripts/check-docs.mjs`（30 项）全绿。`client.js` **13,917** 行。
- **真机读数（53127 隔离实例，`DSH_HOME=/tmp/dsh-ship128`，由 `/tmp/dsh-audit` `rsync -a` 复制）**：① 扁平列表 `flat=true`、分区标题 0 个、行数 5、前 3 行 `[12-11 16:52] 你在修了吗？…` / `[12-11 16:51] embed-final-probe` / `[12-11 11:31] 图片载荷检查2 张图片`（**无项目名**）；② 标题 `反向搜索历史 · Ctrl+R · 1/5`，预览选中项 60 字符与列表原文一致，预览高 327px / 列表 411px；③ 连按 `↓` 20 次 `outside=0`，活动行 `outline-style=none`、背景 `rgb(246,247,249)`；④ `Enter` 后浮层关闭、输入框值 = 选中项原文，未发送（无新增 transcript 行）；⑤ 列表内无重复文本（`dupTexts=[]`；去重代码路径见上）；⑥ 截图 `/tmp/history-flat.png`、`/tmp/history-preview.png`。
- **回归**：`--only E3,L` **2/2 pass**（E3 `activeChanged=true previewChanged=true inputKept=true`；L1 `outside=0`）。L1 增加"先关掉残留浮层"的自愈步骤（E3 按设计会留着历史浮层，此前合并跑会挡住输入框点击）。
- 提交：`feat: flatten the history overlay`（不 push 前的本地提交）。

## 1.0.27 · 短窗浮层可滚动、`/` 面板加高、composer 控件降权（2026-12-11）

**`/status` 短窗截断（用户截图：底部"快捷键注册"被裁掉且无滚动条）**。根因：`.dsh-cli-dialog` 是 `position:absolute; inset:0` + `overflow:hidden`，高度本来就被 `.dsh-cli-layer` 约束住，但内容超出时直接裁掉。现改为浮层自身作为滚动容器（`overflow-y:auto; overscroll-behavior:contain; padding-bottom:16px`），内容块 `.dsh-cli-status` 加 `flex:none` 保持自然高度、不再被 flex 压缩，也没有任何 `vh` 上限。键盘新增 `PageDown/PageUp/Home/End`（写 `scrollTop`，一页 = 视口 − 48px），`Esc` 仍关闭。真机（53121，1440×600）：`overflow-y=auto`、`scrollHeight 1138 / clientHeight 545`；`End` 后 `scrollTop 0→593`，最后一个 section `bottom 573 ≤ 浮层 bottom 589`；1440×900 下 `scrollHeight 1184 / clientHeight 845`（内容确实更高，滚动是必要的，不是多余滚动条）；`Esc` 后节点 0 个。截图 `/tmp/status-600-top.png`、`/tmp/status-600-bottom.png`。

**`/` 面板太矮**。列表容器 `.dsh-cli-matches` 原本 168px（约 7 行），外层菜单还有 `max-height:min(42vh,360px)`。现在只有 `/` 面板的列表单独加 `dsh-cli-palette`：`max-height:min(60vh,560px)`，菜单 `.dsh-cli-menu-palette` 去掉自身 cap，靠 `max-height`（非 `height`）保持"命令少时收缩到内容高度"。真机：1440×900 行高 23.2px、可见 **24** 行、菜单高 **579.6px**、列表 `scrollHeight 788 / clientHeight 540`；1440×600 可见 **16** 行、菜单高 **399.6px**（≤ 视口 − 80 = 520）；输入 `res` 后只剩 1 行、菜单收缩到 **61.6px**、无空白。上下键逻辑未动；`--only L` L1 pass（`outside=0`）。截图 `/tmp/slash-height-900.png`、`/tmp/slash-height-600.png`。

**composer 控件排降权（A+D，用户圈图）**。A：输入区变成白卡（`1px solid var(--dsw-alias-border-l2)`、`border-radius:12px`、白底、`0 1px 2px rgba(0,0,0,.04)`）；D：整个 composer 铺浅底（`linear-gradient` 由 `--dsw-alias-bg-base` 与主色 `color-mix` 得到，深色主题自动适配）+ 顶部 1px 分隔线。控件按宿主实测对齐：权限/模型芯片 **13px/20、高 28、`padding 0 4px 0 8px`、`gap 4`、`radius 8`、透明无边框、次级色 `rgb(97,102,107)`**，图标 14px，权限 weight 500、模型 400；`+` 按钮 **28×28 圆、`border-radius:999px`、`background rgb(245,246,247)`、图标 14px**，点击改为打开与 `/` 相同的命令菜单（真机两者都得到同一 `.dsh-cli-palette`）；模式标签压到 **11px 三级色 `rgb(129,133,140)`、无底色**，当前项 `font-weight:600` + 主色；状态行 **11px/18px 三级色**、版本号 10px 最右。层级读数：输入文字 **13.5px `rgb(15,17,21)`** vs 芯片 **13px `rgb(97,102,107)`**。热区：`+` 28×28、权限芯片高 28、模型芯片高 28、模式按钮 24×24。`Opt+P`（模型菜单 1 个）、`/`（palette 1 个）、`Ctrl+Shift+M`（原生→卡片，再两次回原生）均可用；640px 下模式切换收成 `▾`（toggle 1 / switch 0）。截图 `/tmp/composer-AD.png`、`/tmp/composer-chips.png`、`/tmp/composer-narrow.png`。

**模式标签移位**：`原生/卡片/日志` 从 composer 控件排移到状态行最右端（版本号右边），控件排只剩 `+`、权限、模型。状态行里的标签为 11px/三级色/18px 行高、无底色、当前项 600 + 主色；窄窗仍是 `▾` 三项目菜单；`Ctrl+Shift+M` 保留。

**`Ctrl+R` 浮层（只做最小两条）**：下半段补上"本会话 N"分区标题（`overlay.thisSession`，中英各一条），活动行去掉浏览器 focus 方括号（`outline:none`，保留背景高亮 + 6px 圆角）。两段行格式统一、去重、跨段键盘导航按用户新方向留待下一轮按 agy 规格重做。

**测试与审计**：`core` 394、`registry` **493**（"模式切换器在 composer 栏"断言改为"在状态行末尾"）、`render` 460→**466**（新增 2 条 composer 结构断言、2 条模式/状态断言，M7 改为 composer 保留渐变、palette 断言更新），合计 **1,353**；`npm run check` 全绿；`node scripts/check-docs.mjs` 30 项全绿。审计脚本新增 **P1**（1440×600 打开 `/status`：`overflow-y==='auto'`、滚到底后最后一项完全可见、Esc 关闭、900px 复测），总数 56 → **57**。`--only P` 1/1 pass、`--only L` 1/1 pass、`--only O,K` 8/8 pass。

**未做到**：卡片打开文件（native 嵌入下"已编辑 N 个文件"→ 宿主 `sidebarRight: no session surface is mounted`）未修——已定位到根因方向：该点击走 `ChatView` 的 `openFile` prop（`requestOpenFile` → 右侧栏服务），而 `MarkdownDelegateProvider` 在 ChatView 内部会**整体替换**祖先值，所以在外层包一层 provider 拦不住；可行路径是嵌入子树捕获阶段拦截点击。审计会话库里没有带 `workspace/changes` 卡片的本仓 fixture（73 个含该事件的会话都属于其他项目），真机无法复现，故未改。`Ctrl+R` 完整重做（扁平列表 + `[时间] [项目]` 前缀 + 计数 + 键位提示 + 全文预览）同样未做。

## 1.0.26 · 侧栏会话列表（可选，默认 host）（2026-12-11）

侧栏的会话区现在可以换成 Claude Code 形状的三层列表：置顶 / 按项目分组 / 归档。**默认不启用**——升级后侧栏仍是宿主原生列表，只有 `localStorage['dsh-cli.sidebar'] === 'cli'`（或 `/sidebar cli`）才接管。

- **开关与回退**：`sidebar.workspaces` 是宿主声明的 single 槽，宿主注册优先级缺省 0；本插件用 `priority: -1` 注册自己的列表，按槽位规则（lowest renders）顶替。开关三个入口共用同一个控制器：`localStorage['dsh-cli.sidebar']`（持久）、`/sidebar cli|host|status`（运行时装卸）、异常自动回退。回退覆盖三条路径：`ctx.slots.register` 抛错（当场不接管）、`ErrorBoundary` 捕获渲染异常、3 秒内没有渲染出滚动容器；任一触发都打印 `[dsh-cli-panel] sidebar: fallback to host` 并卸载本条目，宿主列表（仍在 0 优先级注册着）立刻回到槽位，同时把 localStorage 写回 `host`，下一次启动不会再次接管。诊断入口：`window.__DSH_CLI_SIDEBAR_CRASH__ = true` 或 `?sidebarCrash=1`（token 消费后 URL 参数会被清掉，脚本用前者）。
- **纯核心（`client.js` `CORE`）**：新增 4 个无 React 的函数——`sidebarModeOf`（只有字面量 `cli` 才算开启，其余一律 host）、`sidebarRowTitle`（`title` 优先于 `displayTitle`）、`sidebarTimeLabel`（now / minutes / clock / days / date 五档）、`sidebarSections`（输入 Session 列表 + Workspace 快照 + 当前 cwd，输出三层 id 数组与计数）。分组规则：置顶层取 `pinnedSessionIds` 中未归档者，按 `updatedAt` 降序；置顶成员从项目组中移除；项目组取 `workspaces.items` 中仍有可见成员的组，当前 cwd 所属项目（最长路径匹配）排最前，其余按组内最新 `updatedAt` 降序；组内顺序用宿主保存的 `workspace.sessionIds` 顺序（`insertSessionBefore` 写的就是它），缺失时按宿主列表顺序，最后按 `updatedAt`；归档层取 `archivedSessionIds`，按 `updatedAt` 降序；`blank` 会话三层都不显示。宿主没有 customTitle，行的显示名是 `title || displayTitle`。
- **列表与交互**：行高 **28px**、左内边距 **12px**、字号 **13/20**、组标题 **11px** 次级色 + 8px 上留白、当前活动会话浅底 + 圆角 6；置顶头 `★ 置顶`、当前组 `当前项目 · <项目>`、归档头 `归档 · N`（默认折叠，展开状态存 `dsh-cli.sidebar.archive`）；行内时间按相对时间分档，`running` 时右侧一个绿点。单击行调用宿主 `ctx.uiWorkspace.openSession(id)`（宿主自己的打开路径）并高亮；右键或 `⋯` 打开菜单：重命名（行内 input，`Enter` 提交、`Esc`/失焦取消，走 `sessions.using(id,{source:'workspaceOperation'}, ref => ref.binding.session.rename(title))`）、置顶/取消（`workspaces.pinSession/unpinSession`）、归档/恢复（`workspaces.archiveSession/unarchiveSession`）；拖拽只在同组内生效，落点行前的 `insertSessionBefore(workspaceId, sessionId, beforeSessionId)`（**注意宿主签名是位置参数，不是对象**；任务书里的对象形状在本宿主不存在）；跨组拖拽给出 `跨项目拖拽不支持：宿主没有移动会话的接口` 提示且不发写请求；`↑/↓` 移动选中行、`Enter` 打开。归档会话行灰显、点击只提示先恢复（宿主同样不允许打开归档会话）。
- **样式边界**：只接管 `sidebar.workspaces` 那一块；品牌行、面板图标行、New Session、设置/footer 全部仍是宿主的。滚动容器按宿主 `useSectionScroller` 的 `bindScrollerRef` 绑定（滚动交接保持宿主行为），根节点 `max-height:100cqh` 让列表在侧栏视口内自己滚。
- **测试**：`core` 376 → **394**（`sidebarSections` 的当前项目优先 / 组内 manual 顺序 / 置顶移除 / 归档过滤 / 计数 / 时间分档，共 18 条），`registry` **493**（导出面 74 → 78），`render` 460 → **463**（priority -1 注册、fallback 日志、`/sidebar` 控制器 3 条源码断言），合计 **1,350**；`npm run check` 全绿；`client.js` **13,705** 行。
- **审计脚本**：新增 `O1`（默认 host：`[data-dsh-cli-sidebar]` 0 个、宿主 `[data-sidebar-list-area]` 1 个、`[data-row-key^="session:"]` ≥1）、`O2`（cli：我们的根 + `[data-dsh-cli-pinned]` + `[data-dsh-cli-group-title]` + `[data-dsh-cli-group="archived"]` 都存在且 `hostArea=0`）、`O3`（切回 host 后宿主列表恢复），总条数 **53 → 56**。
- **真机读数（53117 隔离实例，`DSH_HOME=/tmp/dsh-sidebar`，由 `/tmp/dsh-audit` `rsync -a` 复制）**：① 默认 host：`ours=0 hostArea=1 hostRows=6 stored="host"`，侧栏与宿主完全一致，页面 0 报错；② `cli`：`ours=1 mode="cli" hostArea=0`，组数 **3**（当前项目 · dsh-cli 1 行 / biedongbin 58 行 / dsh-demo-work 7 行）、置顶 **1**、归档 **1 且默认折叠**（`▸归档 · 1`），行高 28px、字体 13px/20px、左内边距 12px；③ 归档 1 个：当前组 **59 → 58** 行、归档计数 **0 → 1**，刷新后仍是 58 / 1（展开后归档行可见）；④ 置顶 1 个：当前组 **60 → 59**，置顶区出现该行，刷新后仍在；⑤ 重命名：行文本变为 `SBLIST-554330-renamed`，刷新后仍是新名字；⑥ 同组拖拽第 1 行到第 3 行：组内顺序 `[A,B,C,…] → [B,A,C,…]`，刷新后保持；跨组拖拽只出提示、顺序不变；⑦ 回退：`window.__DSH_CLI_SIDEBAR_CRASH__ = true` 下渲染抛错 → `ours=0 hostArea=1 hostRows=6 stored="host"`、控制台有 `[dsh-cli-panel] sidebar: fallback to host`、页面不白屏；⑧ 截图 `/tmp/sidebar-host.png`、`/tmp/sidebar-cli.png`、`/tmp/sidebar-archive.png`、`/tmp/sidebar-fallback.png`，另有三层全览 `/tmp/sidebar-layers.png`。
- **审计读数**：`--only O` **3/3 pass**（O1 `hostRows=6`；O2 `pinned=1 titles=4 groups=3 archived=1 rows=68`；O3 `hostRows=6 stored="host"`）；`--only K,L,M,N` **12/12 pass**（K1–K5、L1、M1–M3、N1–N3 读数与 1.0.25 一致）。
- **未做到 / 宿主边界**：跨项目拖拽、置顶区内部排序都没有宿主接口，前者只提示、后者固定按 `updatedAt`；宿主没有删除会话接口，"删除"最近的动作就是归档；空白会话和没有可见会话的项目组不渲染；未分组桶（host 的"未分组"）没有单独列，只列 `workspaces.items` 里的项目；注册抛错与 3 秒超时两条回退分支只做了代码路径与日志，真机只实测了渲染抛错这一条；`↑/↓` 与 `Enter` 已实现但未在真机审计里单独读数。
- 提交：`feat: optional three-layer session list in the sidebar`（不 push、不打 tag）。

## 1.0.25 · `!命令` 在本地 shell 执行（2026-12-11）

`!命令` 从宿主半边接到客户端：输入框里 `!` 开头的一行不再当提示词，而是在本机 shell 里执行，输出以终端行的形状进 transcript。执行面仍是宿主上一版已提交的五条 `/api/dsh-cli/shell*` 路由；本版做客户端半边、三模式渲染、中断与 `/shell` 开关。

- **Host 半边（上一版已提交）**：`GET /api/dsh-cli/shell/state`、`POST /api/dsh-cli/shell/enable`、`POST /api/dsh-cli/shell`、`GET /api/dsh-cli/shell/stream?id=`、`POST /api/dsh-cli/shell/kill`。执行走 `/bin/bash -lc`、`detached: true`，输出上限 **1 MB**、超时 **300 s** 强杀；客户端断开 SSE 即 SIGKILL 进程组，kill 路由先 SIGINT、1 s 后再 SIGKILL。开关文件是插件自己的 `~/.dsh/profiles/desktop/dsh-cli.shell.json`，缺失/损坏/不可读一律 fail-closed 为关闭，从不读写宿主配置。
- **纯核心（`client.js` `CORE`）**：新增 `parseBang`（只认单个前导 `!`；`!!x` 与单个 `!` 都不当 shell，按普通提示词走；只去掉 `!` 与首尾空白，命令内部空格原样保留）与 `shellCell`（先 stdout 后 stderr 合并（Host 不提供交错元数据）、去 ANSI、去终止换行；输出超过 **200** 行时只留前 20 行 + `… +N lines`（中文界面 `… 另有 N 行`）；footer 覆盖退出码/耗时、已中断、失败与 `（输出已截断）`）。
- **提交流程**：`submit()` 在会话就绪判断之前用 `parseBang` 拦截，先 `GET /state`；未启用只打 `shell 未启用，输入 /shell on 开启`，不执行、不调用 `prompt`、不写 `dsh-cli.history.*`；启用后 `POST /api/dsh-cli/shell` + `EventSource` 消费 `chunk` / `exit` / `error`，chunk 流式追加到同一行。
- **transcript 行**：native / cards / log 三模式共用 `renderShell`——命令行 `! pwd`、输出缩进 `  ⎿  `、footer `(退出码 0 · 12ms)`、stderr 用错误色、非 0 退出或失败转错误色、1 MB 上限触发时追加 `（输出已截断）`。
- **中断**：`KEY_SPECS` 新增 `shellInterrupt`（Ctrl+C，或无浮层时 Esc；走与其它 window 键相同的归属判定）→ `POST /api/dsh-cli/shell/kill` + footer `(已中断)`；组件卸载关闭 `EventSource` 并发 `keepalive` kill，不留孤儿进程。
- **`/shell` 命令**：`status` / `on` / `off`，缺省为 `status`；`/shell on` 打警告行 `已启用本地 shell：输入 !命令 将直接在你的机器上执行，输出不进对话上下文`；`/shell off` 打 `shell：未启用`，未知参数打用法。
- **测试**：`core` 351 → **376**、`registry` 478 → **488**、`render` 430 → **460**，合计 **1,259** → **1,324**；`npm run check` 全绿。
- **审计脚本**：新增 N1–N3（N1 未启用时 `!` 不执行且有提示；N2 启用后 `!pwd` 输出含目录且退出码 0；N3 Ctrl+C 后 2 s 内进程消失），总条数 **50** → **53**。
- **真机读数（53115 隔离实例，`DSH_HOME=/tmp/dsh-bang`，由 `/tmp/dsh-audit` `rsync -a` 复制）**：① 未启用 `!pwd` → `[data-shell-cmd]` 节点 0 个、提示行 `shell 未启用，输入 /shell on 开启`、输入框 `value=""`、POST 0 条；② `/shell on` → Host `/state` 读回 `{ok:true,enabled:true}`、警告行出现，`!pwd` 行 317 ms 变 `done`、命令行 `! pwd`、输出 `/Users/biedongbin`、footer `(退出码 0 · 279ms)`；③ `!printf 'a\nb\nc'` → 输出行 `["a","b","c"]`；④ `!sleep 5` + Ctrl+C → 8 ms 出现 `data-shell-status="killed"`、footer `(已中断)`，`ps` 运行中新增 pid `86866`、1.5 s 后消失；⑤ `!ls /nonexistent` → footer `(退出码 1 · 259ms)`、footer 颜色 `rgb(236, 19, 19)` 与 `--dsw-alias-state-error-primary` 实测值相同；⑥ `/shell off` 后 `!pwd` → 行数 `4 → 4`（无新增）、提示行重现；⑦ 三模式同一行各 1 个（`{"native":1,"cards":1,"log":1}`）；⑧ 截图 `/tmp/bang-1-hint.png`、`/tmp/bang-2-run.png`、`/tmp/bang-3-interrupt.png`、`/tmp/bang-4-multiline.png`，另有三模式 `/tmp/bang-mode-{native,cards,log}.png`。页面 console `page errors: 0`（审计脚本里 1 条 `requestfailed /api/dsh-cli/shell/stream … ERR_ABORTED` 是 kill 时主动关流）。
- **审计脚本读数**：`--only N` **3/3 pass**（N3 `killedMs=106`、`ps=0/1/0`）；`--only K,L,M` **9/9 pass**（K1–K5、L1、M1–M3 读数与 1.0.24 一致）。
- 提交：`feat: run bang commands in the local shell`（不 push、不打 tag）。

## 1.0.24 · 分屏拖放改为"移动/合并/分裂"三态；提交保留用户换行（2026-12-11）

两个用户可见 bug + 一个背景问题：同一个 tab 反复拖动会在多格里复制会话、往上叠放能叠出 4 格以上且每格被裁；面板在透明窗口上像蒙了一层灰。本版把拖放语义重写成一张三态表，提交路径不再把换行折叠成空格。

- **根因（`client.js`，1.0.23 的拖放实现）**：pane 的 `onDrop` 只认一个"边"，`side = dataset.dropSide || 'right'`，然后无条件 `splitAt(pane.key, dropped, side)`；`splitAt` 只移除**目标 pane 自己**的 tab、`rest` 不做空 pane 回收（`update` 里有回收、拖放路径绕过了它），上限判定 `if (list.length >= 9) return list` 在 `setPanes` 里、拒绝时既无提示也不拦权重写入；根节点 `onDrop` 在 pane 外还有一条 `props.onSplit` 兜底，空白区落点也会建格。因此：拖到标签栏 = 当"上边缘"分裂（合并永远做不到）；源 pane 变空 = 留下空壳；反复拖动 = 堆格。
- **新语义（纯核心 `CORE`，React 只做接线）**：`paneDropAction(paneRect, headRect, point)` 判定落点——标签栏 = `merge`、四边 25% = `split(side)`、其余与 pane 外 = `null`（不 preventDefault、不做事）；`paneMoveToPane(list, targetKey, id)` 先在所有 pane 里剥掉该 id 再插进目标（移动不复制，源 pane 空了就回收）；`paneSplit(list, targetKey, id, side)` 先剥 id + 回收空 pane，再判 `rest.length + 1 > PANE_MAX(9)`，超限返回 `{capped:true, list 原样}`，调用侧只弹一条 notice、**不插入也不事后裁剪**；只把目标 pane 唯一 tab 拖出去（净增 0）按 no-op 处理。落点指示复用 pane 元素：`data-drop-mode="merge"` 实线高亮、`"split"` 虚线框 + 对应边 4px 指示条，`dragleave`/中心区自动清除。上限拒绝提示复用现有提示样式（新增 `panel.splitCapped` 词条，en/zh 各一条）。
- **标签列表上限对齐窗格上限**：`dsh-cli.tabs` 原来 `slice(-8)`，而 pane 上限是 9，导致 9 格上限永远够不到、拒绝分支是死代码；改为 `TAB_LIST_MAX = CORE.PANE_MAX + 1`（10），标签条仍只画最近 8 个。
- **背景（灰蒙层）**：`.dsh-cli-content` 的 `backgroundColor` 实测是 `rgba(0, 0, 0, 0)`（透明），宿主 vibrancy 材质透出来就是那层灰。给 `.dsh-cli-root/.dsh-cli-content/.dsh-cli-composer/.dsh-cli-pane` 统一铺 `var(--dsw-alias-bg-base, #ffffff)`（宿主 light/dark 两套该 token 都是不透明 `rgb(255,255,255)`/`rgb(21,21,23)`，隔离 profile 没有该 token 时回落 `#ffffff`），不硬编码纯白。
- **提交保留换行（`submitText`）**：提交路径原来是 `expandedText.replace(/\s+/g, ' ').trim()`，四行提示词落库成一行（实测旧行为 `line-A line-B line-C`）。新增纯核心 `CORE.submitText`：去图片哨兵/`[img#…]`、`\r\n→\n`、去首尾空白、3 个以上连续换行压成 2 个、**换行绝不变成空格**；`submit` 改为 `const cleanText = CORE.submitText(expandedText)`。
- **测试**：`core` 340 → **351**（`submitText` 9 条 + 源码 2 条；导出面 64 → 72），`registry` **478**（导出面断言同步 72），`render` 396 → **430**（M1 合并=1 格且不复制、M2 分裂移动不复制且无空壳、M3 九格 + 十标签时第十格被拒且有提示、M4/M5 纯函数与落点指示、M6 恢复去重、M7 背景 token、N1 提交保留两个换行），合计 **1,259**；`client.js` **12,241** 行；`npm run check` 全绿；`node scripts/check-docs.mjs` 绿。
- **审计脚本**：新增 `M1`（右侧 tab 拖到左侧标签栏 → `panes=1`、ids 2 个且无重复、空 pane 0、`composerGap=-9.0`）、`M2`（同一 tab 三次拖放 `merge→right→merge`：格数 `1→2→1`、每步 dup 0 / empty 0；再种 9 格 + 10 标签拖第 10 格 → 仍 9 格且有提示）、`M3`（`root/content` `rgb(255, 255, 255)`、9 个 pane 的 root/content/pane 共 30 个表面 alpha 全 1、`composerGapMax=-9.0`），合计 **50** 条。真机 `--only M` **3/3 pass**，`--only K,L` **6/6 pass**（K1–K5 + L1）。
- **真机读数（53111 隔离实例，`DSH_HOME=/tmp/dsh-split`）**：M1 合并后 `panes=1`、ids 两个、dup `[]`、empty 0；M2 三次拖动 `[merge:1, right:2, merge:1]`、dup/empty 全 0，9 格时第十格提示 `最多 9 个窗格，本次拖放已拒绝`；M3 `transparent=0/30`、9 格 `panesAlpha=[1,1,1,1,1,1,1,1,1]`；换行真机（真键盘 `line-A ⇧↵ line-B ⇧↵ line-C ↵`）草稿 `line-A\nline-B\nline-C`，落库 session store 事件原文 `"text":"line-A\nline-B\nline-C"`（`\n` = 2）。截图 `/tmp/split-merge.png`、`/tmp/split-3x.png`、`/tmp/split-cap.png`、`/tmp/split-bg.png`、`/tmp/newline-fix.png`。
- **未做到**：隔离实例的模型 provider 未配置（`pi-ai provider "magpie" has no configured model`），换行只核到「草稿 + 落库原文」，回合失败导致 cards 模式该行未渲染，故"cards 可视行数 ≥3"未在真机量到（`core` 纯函数与 `render` N1 覆盖了提交文本本身）。
- 提交：`fix: drag a tab to move it instead of cloning a pane and keep newlines on submit`（不 push、不打 tag）。

## 1.0.23 · `/` 命令面板高亮行自动滚动，同类列表一并修（2026-12-11）

`/` 面板的列表（`OVERLAY_SPECS.commands`，`.dsh-cli-matches`，最大 168px 自带滚动）只画高亮、不跟滚动，连按 `↓` 走到第 10 行时活动行已落在列表可视区外（实测 10 步中 4 步超出，`rect.top=828` > `listRect.bottom=776`）；本版给活动行挂稳定 `ref`（`revealActiveRow`，只在活动行挂载/换行时调用）并在查询变化时把列表 `scrollTop` 归零，`/resume` 选择器与 `Ctrl+R` 历史列表同样处理（`@` 文件列表没有键盘高亮，无需修）。

## 1.0.22 · 修复 native 嵌入面板：满宽左对齐、不再压输入框、图片与模式切换（2026-12-11）

1.0.21 把 native 换成宿主 Conversation 嵌入后，四项面板症状一起修：内容居中、正文压到输入框、图片缩略图不显示、切卡片/日志像被灰色浮层盖住。根因全部在嵌入层与它的 CSS 作用域，不在宿主。

- **居中（A1）**：宿主 `conversation.content` 的 `embeddedBody` 把 `--dsh-chat-content-width` 设为 `min(calc(100% - 32px), 920px)`，chat 的 `.column` 用 `max-width` + 自动左右外边距居中（实测列宽 920、左右各 81.5px）。改法：嵌入作用域把该变量置 `100%`，并用稳定选择器 `.dsh-cli-embed [data-conversation-scroll] :has(> [class*="column"])` 取消宿主 24px 滚动内衬、`.dsh-cli-embed [data-conversation-scroll] [class*="column"]` 置 `max-width:none/margin:0/width:100%` + 14px 内边距。实测：`contentLeft=291`、`scrollLeft=291`、`columnLeft=291`、`columnWidth=1131=scrollClientWidth`、`pad=14px/14px`、`textStart=305`、`maxWidth=none`、`margins=0/0`。
- **重叠（A2）**：`.dsh-cli-flow[data-embed="1"]` 原来只是 `display:block;overflow:hidden`，高度仍到面板底（893→输入框上沿的 104px 全被正文占用）。改法：嵌入 flow 绝对定位到 `bottom: var(--dcli-composer-bottom)`，该变量由 composer 的 ResizeObserver 写入（卡片高 + 8px 底距）；同时给 `[data-conversation-content]`/`[data-conversation-scroll]` 显式 `height:100%;min-height:0;overflow-y:auto`。实测 `embedBottom=785.0`、`composerTop=785.0`、gap `0.0px`、`scrollBottom=785.0`、`scrollGap=0.0px`、宿主 composer `display:none`、滚动体 `739/107037`。
- **图片（A3）**：宿主用户附件走 `conversation.chat.user.images` → `conversation.images.content` 工厂，`loadImage` 由 chat 的 `conversation.session` 注入提供——嵌入里本来就能出 `<img>`（实测跟随文件齐全的会话，嵌入内 `<img>` 19 个）。因此不需要插件侧另做委托；补的是**回落**：`EmbeddedConversation` 新增 `expectImages`（本插件模型里有 `tone==='image'` 行），4.5s 后宿主画面 0 个 `<img>` 时 `onFail('no-images')` → `data-native-embed="fallback"` → `renderNative` 用 `/api/dsh-cli/attachment?sha=` 出缩略图。
- **模式切换 + 灰色浮层（A4）**：切换本身在 1.0.21 已按 `mode==='native'` 条件卸载嵌入（实测 `embeds=[1,0,0,1]`、`modes=["native","cards","log","native"]`、cards 627、log 550、overlays `[0,0,0]`）；本版把 `data-mode` 提到 `.dsh-cli-root`（嵌入态没有 `.dsh-cli-column` 承载它），并把 `data-native-embed` 在非 native 复位为 `none`。灰色浮层的最可能来源（host composer 卡压在 CLI 输入上）按稳定属性双保险隐藏：`[data-composer-seat]` 与 `[data-conversation-region="composer"]` 都 `display:none !important`。
- **用户换行（A5，部分）**：宿主给用户文本注册了 collapse-whitespace 规则，但我们实测**宿主气泡本身仍是 `white-space: pre-wrap` 且换行保留**（native 4 行消息 `lines=4`/`nl=3`）；丢失换行的是**卡片模式**——用户行原来走 `renderAssistantBlocks`（Markdown，单换行合成空格）。改法：cards 的用户行改纯文本 + `white-space: pre-wrap`（新增 `.dsh-cli-card-user-text`），日志模式本来就是纯文本。实测三模式最多行数 `native:11 / cards:6 / log:6`、`ws=pre-wrap`。**native 想覆盖宿主 `conversation.user.text` 工厂做不到**：slot runtime 明确报 `local slot 'conversation.user.text' is not declared by factory 'conversation.content'`（只有 `views`/`widthControls` 可覆盖），已放弃该路径并保留宿主默认渲染。
- **审计脚本（D3 随架构更新）**：嵌入态正文视口钉在输入框上沿，输入框长高时它必须同比缩短——这正是本版修的重叠；`D3` 因此改成两段判据：native 嵌入下 `flow` 缩短量 = 输入框长高量（≤1px）且 `composerTop - embedBottom` ≤1px，卡片/日志（浮动 composer）仍要求 `flow` 高度 0 变化。这不是放宽：两条判据各自都是精确等式。
- **审计脚本**：新增 `K1`（嵌入列满宽左对齐：`columnLeft==scrollLeft`、`columnWidth==scrollClientWidth`、pad 12–20、margins 0）、`K2`（`embedBottom==composerTop` ≤1px、`scrollGap` ≤1px、宿主 composer `none`）、`K3`（native 下图片会话 `img>0`）、`K4`（切卡片/日志后 embed 0、卡片/日志元素 >0、遮罩 0、切回 native embed 1）、`K5`（三模式 4 行以上用户消息、`white-space:pre-wrap`）。合计 41 → **46** 条。
- **测试**：`core` 340、`registry` 478、`render` 391 → **395**（新增嵌入列宽/gutter、嵌入高度与 composer 边界、`no-images` 回落、模式复位与 `data-mode` 四条源码断言），合计 **1,213**；`client.js` **11,979** 行；`npm run check` 全绿；`node scripts/check-docs.mjs` 绿（30 checks）。
- **会话视图挂载点（`conversation.view`，结论：按设计回落）**：视图本身渲染在宿主的 `conversation.content` 工厂里，再嵌入同一个工厂就是递归——补 Session 作用域子槽后 slot runtime 直接拒绝：`recursive render of factory 'conversation.content'`（另一条路径 `no-kit`）。**因此视图挂载点不嵌宿主，native 走 `renderNative`**（实测 `data-embed-reason=no-kit`），这也正是 1.0.21 的行为，没有回退。实测视图挂载：flow/column `left=280 width=1153`（满宽，列 `padding-bottom=136px` 预留输入框）、`composerTop=788`、最后一行底部 352（无重叠）、切卡片/日志/原生 `embeds=0` 且卡片 5 / 日志 4 行、控制台 0 报错、版本 `v1.0.22`。该挂载点未打开含图会话，缩略图未在该挂载点实测（主面板实测 30–31 个 `<img>`）。
- **真机（53101 隔离实例，两个挂载点）**：侧栏 CLI 主面板与 `conversation.view` CLI 标签均 `data-native-embed=host`、`embedCount=1`、gap 0px、`columnWidth=1131=scrollClientWidth`；`Ctrl+O`/`Ctrl+R`/`Opt+P` 在嵌入下均正常。截图 `/tmp/fix-embed-main.png`、`/tmp/fix-embed-view.png`、`/tmp/fix-embed-image.png`、`/tmp/fix-embed-mode-cards.png`、`/tmp/fix-embed-mode-log.png`、`/tmp/fix-newlines-native.png`、`/tmp/fix-newlines-cards.png`、`/tmp/fix-newlines-log.png`。
- 提交：`fix: keep native embed full-width, unclipped and switchable and preserve user line breaks`（不 push、不打 tag）。

## 1.0.21 · native 模式改为复用宿主 Conversation；模式切换器沉到 composer 右下（2026-12-11）

native 模式不再自己画聊天界面：面板把宿主自己的 `conversation.content` factory slot 以 `embedded` 变体嵌进 transcript，气泡、markdown、代码块、工具卡、时间戳全部由宿主渲染；本插件只保留外框、输入与模式。宿主那条线不可用时仍回落到 `renderNative`（本轮保留，下一轮再删）。模式切换器从顶栏移到 composer 底栏右侧、模型芯片左边。

- **嵌入接法（`client.js`）**：`main` 槽位注册加一个 Session 作用域子槽 `children: { 'cli.embed.scope': { kind: 'single', scope: 'session' } }`，kit 因此拿到 `SessionProvider` 与 `renderFactorySlot`；`GuardedPanel` 把入口 kit 放进 `EMBED_KIT` context。`EmbeddedConversation` 用 `kit.renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false }, { slots: { views: FixedChatView } })`，`FixedChatView` 固定 `conversation.session` 的 `view: 'chat'`，外层 `SessionProvider session={reference}`。嵌入节点被 `.dsh-cli-embed-host`/`.dsh-cli-embed` 包住，宿主 composer 用 `[data-conversation-region="composer"] { display: none !important }` 隐藏（实测 seat `display:none`、高度 0、正文底部与滚动体底部间隔 0px）；嵌入容器把面板的等宽字体/12.5px 字号/`white-space: pre-wrap` 重置回宿主继承值，避免样式外溢。
- **retain 生命周期挂到 pane（真 bug 修复）**：`sessions.retain(sessionId, { source: 'cliEmbed' })` 不再放在 `EmbeddedConversation` 的 effect 里（那会在 pane 之间移动会话时先释放旧引用，宿主收到 `Session reference "…" is released`，探针在 2 格分屏移动时复现）。新增纯核心 `createEmbedReferenceRegistry(retain)` + `useEmbedReference`：同一 Session 只保留一个引用、按 pane 记录 owner；新 pane 在 **render 阶段** acquire，旧 pane 在 effect 里 release，所以移动时“先 retain 新的、再 release 旧的”；只有最后一个 owner 释放或 pane 卸载才真正 `release()`。探针分屏连续移动会话 **3 次**（每次拖动一个 pane 的 tab 到另一个 pane 边缘，panes 3→4→5），控制台 **0 报错**（`errors=[]`、`errorCount=0`），两格内层滚动互不影响（第一格 `scrollTop=120` 时第二格仍为 `0`）。
- **fallback 与开关**：`embedFallbackReason(kit, sessionId, reference)` 返回 `no-session` / `no-kit` / `no-render-factory` / `no-session-provider` / `no-reference` 时回落 `renderNative`；`renderFactorySlot` 同步抛错、返回空、嵌入子树抛错（`EmbedBoundary`）、或 4 秒内宿主内容根缺失/有行却 0 个 flow item（变体变化）时，`data-native-embed="fallback"` 并走旧渲染器。`?cliEmbed=0` 或 `localStorage['dsh-cli.embed']='0'` 强制回落；`apply` 打印 `[dsh-cli-panel] native embed: host view|renderNative (switch off)`。
- **模式切换器**：删掉顶栏 `.dsh-cli-view-mode` 整行与 pane head 内的切换器，改成 composer 底栏（`.dsh-cli-cbar`）里、模型芯片左边的 `.dsh-cli-mode-switch`：`原生 / 卡片 / 日志` 三个标签，行高 24 / 字号 12 / 左右内边距 8 / 当前项 6px 圆角浅底。窗口 < 700px 时收成一个 `▾` 按钮，点开三项菜单（复用 `renderMenuList` 的行样式）。新增快捷键 `Ctrl+Shift+M` 循环三种模式（`KEY_SPECS` 第 20 条、Host shortcut 注册 + intent），在输入框内和页面上都能触发。
- **测试**：`core` 340（导出面 62 → 64：新增 `embedFallbackReason`、`createEmbedReferenceRegistry`），`registry` 463 → **478**（fallback 五种原因 + 引用注册表的移动/切换/卸载 8 条），`render` 388 → **391**（切换器位置与嵌入 fallback 三条源码断言）；合计 **1,209**；`client.js` **11,896** 行。`npm run check` 全绿。
- **真机读数（53098 隔离实例）**：native 嵌入 `data-native-embed=host`，`flowItems=146`（user 8 / turn-process 13 / context 20 / assistant-step 32 / tool-call 14 / turn-tail 13 / turn-trigger 5 / turn-error 4 / command 36 / compaction 1）、DOM 节点 **2863**、内层 `[data-conversation-scroll]` `scrollHeight/clientHeight=6403/843`，滚到底 `gap=0px`；宿主 composer seat `display=none`、高度 **0px**，正文底部与滚动体底部间隔 **0px**；围栏 `pre` 带 `shiki css-variables` 且着色 span 96；气泡 `rgb(237,243,254)` / 20px，时间戳 `13px rgb(129,133,140)`；切换器 rect `x=898.8 y=824 w=124 h=24`（三个 40×24、字号 12/行高 24/左右 8/圆角 6），窄窗 640 时收成 24×24 `▾`，菜单 152×110 三项；`Ctrl+R` 打开历史浮层，`Opt+P` 菜单 5 行，`Ctrl+O` 在 native 下宿主不展开 `details`（0→0→0，已记录），卡片/日志仍 0→160/158→0；我们自己的 composer 在嵌入下 `Enter` 发送成功（`flowItems` 9、无嵌入回落提示）。
- **审计脚本**：`B1–B4` 在 native 下改判“宿主工具行存在/可见/带调用名/带宿主控件”，并注明 native 已改为宿主渲染；`C1–C3` 改读宿主气泡/通知行；`D2` 改读 `[data-conversation-content]` 宽度；`E2` 记录 native 的真实 Ctrl+O 读数、卡片/日志仍须 `0→>0→0`；`I3` 不再把宿主 banner `代码块` 当成语言；新增 `J1`（native 嵌入 ≥50 个 flow item）与 `J2`（宿主 composer `display:none` 且高 0）。41 条结果：**pass 36 / missing 5 / FAIL 0**。missing 为 C3（宿主窗口内无长注入行）、E1（夹具会话被其他活跃 writer/agent 占用，宿主拒绝 model 写）、F2/F3/F4（夹具窗口内没有待办/后台任务/失败回合）。
- 截图：`/tmp/embed-native-1.png`（native）、`/tmp/embed-native-2.png`（并排）、`/tmp/embed-native-3.png`（底部切换器）、`/tmp/embed-native-4.png`（分屏）。

## 1.0.20 · 宿主高亮其实已激活；I3 改测带语言的围栏（2026-12-11）

1.0.19 的结论（“宿主着色委托在本面板渲染树里没有提供者，所以 I3 只能红”）**是错的**。高亮器不在 React context 里，`MarkdownDelegateProvider` 也从不携带高亮器；`MarkdownText` 的围栏在没有委托时回落到宿主自己的 `FenceCodeBlock`，shiki 就在这个组件里。真正让 I3 红的是检查本身：它取页面里**最后一个** `.md-code-block`，而那段围栏没有语言信息串（banner 是宿主的 `代码` 占位），宿主对无语言围栏本来就不着色。

- **高亮器归属（宿主 asar 内 `@deepseek-ai/dsh-web-frontend/dist/assets/index-Ciz7DZxv.js`）**：`useCodeHighlighter`（导出表 `cB`，偏移 ~920871）是 `useCallback(code => Pp(code, lang))`，`Pp` 调 `Ji().codeToTokens(...)`；`Ji()` 是模块级单例 shiki 实例，语言包按需 `import('.../assets/langs/<lang>.js')`，`useSyncExternalStore` 只负责语言包加载完成后重渲染。**与 React context 无关。** `MarkdownDelegateProvider`（`BW`，~968870）的 value 只有 `{openExternalLink, openFile, fileImages, getTriggerProps, renderCode}`，**没有任何高亮器字段**；`chat` 的 `ChatView.tsx:274` 只把 `conversation.chat.flow` 包在它里面，面板的 `main` / `conversation.view` 槽位确实在它外面——但这不影响着色。
- **回退路径（同文件 ~974572 / ~963600-968000）**：`MarkdownText` 的围栏节点 `eK` 读 `useMarkdownDelegate().renderCode`；没有委托时它渲染 `FenceCodeBlock`（`Up`）→ `CodeBlock`（`Zb`）。`Zb` 用共享 viewport `IntersectionObserver`（`Db`/`WB`，~944024）在第 1 次相交后调 `oB → codeToHtml(code, { lang, theme: 'css-variables' })`，`pre` 的类名来自常量 `UW = { className: 'shiki css-variables' }`（~963320）。所以宿主的 banner/折行/复制与 shiki 是同一条路径，**不需要 A/B 两种改法**。
- **实测（在本面板的渲染树里直接渲染 `HostMarkdown` + ` ```ts `）**：`pre.class="shiki css-variables"`、着色 span **7**、首 3 个 span `color` 都是 `rgb(129, 133, 140)`；宿主共享 observer 对 `.md-code-block` 回调 `isIntersecting=true`，`/assets/langs/` 无请求（`typescript` 已预载）。同一实例的夹具窗口里唯一的围栏是无语言围栏，`banner="代码" pref="plain"`、span 0，才出现“高亮没激活”的假象。
- **I3（`scripts/verify-render.mjs`）**：改为按 banner 语言挑围栏（优先 `ts/tsx/typescript`），只在 `.dsh-cli-root .md-code-block` 里找；当前面只有无语言围栏时依次切到日志/卡片模式再找；找到后把它滚进视口，**轮询最多 3 秒**等 `shiki` 类与着色 span，并截图 `/tmp/shiki-on.png`。判据没放宽（仍要求 `shiki` 且 `span > 0` 且首 3 个 span 有非空 `color`），但**本隔离实例的 11 个同工作区夹具里没有一条带语言围栏落在 600 行窗口内**，I3 因此报 `missing`（不是 pass）；跨工作区会话（如 `fc934806`，尾部 900 事件里有 4 个 `ts` 围栏）在本实例 `/resume` 里能列出、能点开，但面板读回空历史，无法作为夹具。
- **E1（真机复现）**：在 53095 全新隔离实例上 **通过**：`active 4→3 (up) effort high→max chip "magpie / opencode-go/deepseek-v4.1-flash-free"→"DeepSeek V4.1 Flash Free · routing group · max" after 250ms`。查到一个真实的**异步陈旧窗口**：芯片优先用 `modelTitle`（异步 `modelCatalog()` 解析出的漂亮名字），当目录里匹配不到新路由时它会永远停在旧标题、把 `chooseModel` 的乐观 `modelLabel` 盖住——这与“Enter 后芯片 5 秒不变”的现象吻合。修法：`modelLabel` 变化时先 `setModelTitle('')`，让乐观标签立即可见，再异步升级成目录名（`client.js`）。E1 另加失败诊断（浮层是否还开着、菜单 foot 文案、活动行标签）与 `/tmp/e1-after.png` 截图，判据不变（仍要求 active 移动、effort 变化、chip 变化且包含选中模型名）。
- 测试：`core` 338 → **340**（新增 `createHostMarkdown` 只挂载宿主组件、props 形状、非流式两条），`render` 386 → **388**（新增“宿主 body 唯一”“芯片不得停在陈旧目录名”两条源码断言），`registry` 463 不变；合计 **1,191**；`client.js` **11,492** 行。
- **验收读数（53095 隔离实例，`/tmp/dsh-shiki` 会话库）**：`node scripts/verify-render.mjs` **37/39**。E1 复跑两次都绿：`active 4→3 (up) effort max→low chip "magpie / opencode-go/deepseek-v4.1-flash-free"→"DeepSeek V4.1 Flash Free · routing group · low" after 250ms`；另一次 `active 3→4 (down) effort high→max` 同样 250ms 变 chip。红的条：**F2 missing**（todo 夹具在 `token-hud` 工作区，`/resume` picker 过滤后 0 行，打不开）；**I3 missing**（本轮可打开的同工作区夹具窗口里只有 3 个无语言围栏，banner 全是 `代码`）。I3 判据未放宽，缺夹具就报 missing，不报 pass。
- **着色实测（受控探针）**：把 `HostMarkdown` 直接渲染在面板子树里、文本为 ```ts 的 `const answer: number = 42`：`pre.class="shiki css-variables"`、着色 span **7**、首 3 个 span `color=rgb(129, 133, 140)`；共享 observer 回调 `isIntersecting=true`；无 `/assets/langs/` 请求（`typescript` 预载）。宿主 token 变量实测 `--shiki-token-constant=#1c7ed6`、`--shiki-token-string=#2f9e44`、`--shiki-token-keyword=#d6336c`、`--shiki-token-function=#6741d9`。截图 `/tmp/shiki-on.png` 来自该受控探针（面板内真实宿主组件），不是 I3 夹具。
- 截图：`/tmp/e1-after.png`（E1 判完后的模型芯片）。
- `node scripts/check-docs.mjs`：绿（30 checks）。

## 1.0.19 · 手写 markdown 换成宿主组件（2026-12-11）

markdown 不再由面板自己拼 DOM：一段围栏代码、一张表格、行内码与标题都交给宿主的 `MarkdownText`，代码块因此带上宿主自己的 banner、`折行`/`复制` 工具条与 shiki 着色通道。宿主组件不是插件契约承诺的 API，所以外层是一道**可回落**的门面，拿不到时原手写渲染器照旧工作。

- **门面（`client.js:1513` / `:4495`）**：`loadHostUi(loader)` 在 `try` 里取 `@deepseek-ai/dsh-client-ui-primitives`，只要模块带一个可渲染的 `MarkdownText`（实测是 `React.forwardRef` 对象，不是普通函数）就返回它，否则返回 `null`；`catch` 一律回落。`apply` 打一条一次性日志 `[dsh-cli-panel] host markdown: on|fallback`。
- **漏斗（`client.js:6053`）**：唯一入口 `renderMarkdown(key, text, prefix, options)`。`HOST_UI` 可用时返回 `[h(HostMarkdown, { text, labels: hostLabels, streaming })]`；拿不到时仍是原来的 `markdownBlocks`（`markdownCache` 分支保留）。原生 / 卡片 / 日志三种模式都经过 `renderAssistantBlocks` 进同一个漏斗，日志里也走组件而不是纯文本。
- **流式**：`streaming` 由三种模式各自的 `row.streaming === true` / `group.some(...)` 传入；宿主拿到 `streaming: true` 走增量分支，durable 消息是 `false`。围栏未闭合的兜底只留在手写解析器那条路上，宿主路径不再抢先截断。
- **标签**：`hostLabels` 用 `React.useMemo` 按 `t` 记忆，避免每帧重建组件表；新增 `code.label` / `code.wrap` / `code.unwrap` / `code.footnotes` 四个键（中英各一份）。
- **高亮与触发器（`client.js:1533`）**：宿主用 viewport 的 `IntersectionObserver` 在代码块进入视口后才加载 shiki。面板自己的 `.dsh-cli-flow` 是滚动容器，实测**不滚动时 `pre` 没有 `shiki` 类，滚进视口 3 秒后也没有**：`blocks=1 before[inView=false shiki=false spans=0] after[inView=true shiki=false spans=0]`，无任何 shiki chunk 请求。同一位置新建一个 viewport `IntersectionObserver` 观测该代码块，回调是 `{"isIntersecting":true,"ratio":1}`，祖先链 `overflow` 全为 `visible`（高度 538 / 538 / 538 / 8662），说明**不是容器裁剪或 observer 没触发，而是宿主的着色委托在本面板渲染树里没有激活**。`HostMarkdown` 仍保留挂载后 120ms / 1200ms 的滚动 1px 归位 + 1px margin 抖动兜底，但它对这条路径无效；**I3 保持红色**，见下。
- **double-eval 加固**：DSH web 端会把同一份插件同时以「合并 bundle」和「单独 `dsh-cli-panel/client.js`」各取一次，原来的顶层 `const CORE` 第二次求值直接 `Identifier 'CORE' has already been declared`，整个 bundle 中断、面板不挂载。顶层共享状态改成 `var`、`CORE` 复用 `globalThis.__DSH_CLI_CORE__`、`__ModuleLoader__.load` 用 `__DSH_CLI_PANEL_REGISTERED__` 只注册一次。
- 测试：`core` 332 → **338**（门面四种失败模式 + forwardRef 对象 + props 形状），`registry` 463 不变（`const` 表断言改为 `var`），`render` 382 → **386**（门面/漏斗/回落/labels memo 四条源码断言），合计 **1,187**；`client.js` **11,486** 行。
- `node scripts/verify-render.mjs`：新增 I1–I3，**37/39**。I1 `banner="代码" buttons=["折行","复制"] wrap=true->false->true whiteSpace=pre-wrap->pre`；I2 `clipboard=134ch equal=true label="已复制"->"复制" logBlocks=1`；**I3 失败**（见高亮一条，宿主着色在本容器内未触发）；**E1 也红**：`active 4→3 (up) effort high→max chip 未变 after 5000ms`，本轮未改浮层/模型菜单，属该隔离实例的既有状态（另一 agent 的 1.0.18 域），未在本轮修。
- 截图：`/tmp/md-native.png`、`/tmp/md-log.png`、`/tmp/md-copy.png`、`/tmp/md-wrap.png`。
- `node scripts/check-docs.mjs` 绿。

## 1.0.18 · 模型菜单加宽并按供应商分组（2026-12-11）

模型浮层里的模型名不再被 `provider / ` 前缀挤掉，也不需要靠截断去猜：面板 302px → 380px，行文案只剩模型名，按供应商分组，选中行自动滚到完整可见。

- **加宽（`client.js:4845`）**：`.dsh-cli-menu-preset` 改为 `box-sizing: border-box; width: 380px; min-width: min(260px, calc(100% - 16px)); max-width: min(420px, 60vw, calc(100% - 16px))`。真机 1440 视口宽度 **380px**；640 视口仍 **380px**（60vw=384），右边界 **611 ≤ 640**，无溢出。列表 6 / 行 12 / 思考强度行 12 / 底部提示 12 的内边距未变：1440 视口列表 left=**1032**、行容器与思考强度 left=**1038**、底部提示 left=**1032**。
- **分组（`client.js:8927` / `:3203` / `:2644`）**：`modelCatalog().groups[].name` 收进每条模型的 `providerName`（缺失回退 `group.id`）。`renderMenuList` 在 provider 变化处插入 `.dsh-cli-menu-group`，标题 **12px / line-height 24 / 次级色 / padding 6px 12px**，组间 `margin-top: 4px`，组间不画分隔线；模型行只渲染 `item.name`。真机 2 个组标题 `["DeepSeek Account","Magpie"]`，5 行文本无 ` / `，首行 `DeepSeek-V4.1-Flash`。
- **键盘**：组标题是 `div[role=presentation]`，不是 `button`、无 `aria-selected` / `data-active` / `tabindex`、无 click；active 仍只数模型行，↑/↓ 跨组连续移动并跳过标题。真机从首行起 ↓×4、↑×2：`DeepSeek-V4.1-Flash`(DeepSeek Account) → `DeepSeek-V4-Pro`(DeepSeek Account) → `DeepSeek V4.1 Flash 1017 · routing group`(Magpie) → `DeepSeek V4.1 Flash Free · routing group`(Magpie) → `DeepSeek V4.1 Flash Free · OpenCode Go`(Magpie) → `DeepSeek V4.1 Flash Free · routing group`(Magpie) → `DeepSeek V4.1 Flash 1017 · routing group`(Magpie)；6 次高亮从未落在组标题上。
- **选中行滚动（`client.js:2622`）**：活动行通过 ref 调 `scrollIntoView({ inline: 'nearest', block: 'nearest' })`，随后把 label 的 `scrollLeft` 归位（无溢出=0，有溢出=溢出量）；只有 active 变化触发，鼠标悬停不触发。真机最长行 `DeepSeek V4.1 Flash 1017 · routing group`：row `scrollWidth/clientWidth=366/366`、label `326/326`、`scrollLeft=0`（完整可见）；视口压到 480 高时列表 `clientHeight/scrollHeight=202/248`、末行 `scrollTop=40`、行完整落在列表内（`inside=true`）。
- **分隔线（`client.js:4884`）**：只保留列表与思考强度之间那条 0.5px `--dcli-rule`；组与组之间只有 4px 留白。
- 测试：`core` 332、`registry` 463 不变，`render` 372 → **382**（新增分组渲染、组标题不可聚焦/不可点、行文本无前缀、↑/↓ 跳过标题、宽度与滚动 CSS 共 10 条断言），合计 **1,177**；`client.js` **11,358** 行。
- `node scripts/verify-render.mjs`：新增 H1–H3；原有 A–G **33/33** 全绿，合计 **36/36**。H1 `2 headers ["DeepSeek Account","Magpie"] providers=["deepseek-account","magpie"] buttons=0 selectable=0 clickKeptOpen=true`；H2 `rows=5 prefixed=0 first="DeepSeek-V4.1-Flash"`；H3 `row[366/366 left=0] label[326/326 left=0] inside=true narrow[list 202/248 top=40 inside=true row=5/5]`。E1 在 Session 当前模型就是末行时 ↓ 会被 clamp，现改为该情形下反向 ↑ 再判移动。
- 截图：`/tmp/menu-wide.png`、`/tmp/menu-grouped.png`、`/tmp/menu-selected-scroll.png`。
- `node scripts/check-docs.mjs` 绿。

## 1.0.17 · 图片附件贯穿输入框、历史与草稿（2026-12-11）

图片附件的身份不再降级成文本 token：textarea 里每张图只剩一个零宽哨兵 `U+2063`，chip 区渲染真实缩略图；草稿与历史输入改成 `{text, images}` 结构化存储，离开 React 树也能复原。

- **输入框（P0-1）**：`[img#id]` token 换成零宽哨兵；chip 由 `<img class="dsh-cli-paste-img">` 缩略图（高 48px、圆角 6、右上角 ×）承载，`data:`/`/api/dsh-cli/attachment?sha=` 两种源；删 chip 与删哨兵是同一编辑；`Backspace`/`Delete` 落在哨兵上整张删除；多选覆盖多个哨兵按 ordinal 同步删除（`imageSlotsRemoved`）。
- **草稿与历史（P0-2）**：`dsh-cli.draft.<sid>[#pane]` 与 `dsh-cli.history.<sid>` 都写 `{text, images:[{attachmentId?,mediaType,width,height,bytes,name,data?}]}`；单图 ≤512KB 存 `data`，总量 >2MB 的图省略字节并标 `"unsaved":true`，恢复时渲染"图片未保存，请重新粘贴"占位 chip；旧字符串按 `text` 处理、`images:[]`，`[img#…]` 从文本里剥掉但不丢文字。
- **历史回填（P1-3）**：`Ctrl+R` 本地条目显示 `N 张图片` 标记；Enter/点击用 `setDraftEntry` 同时恢复文本与附件，输入框重建 N 个缩略图并可再次发送。
- **队列持久化（P1-4）**：`writeQueue` 存 `images` 数组，不再写 `"[image]"` 占位字符串；拿不到字节的图明确标 `unsaved`，读回时丢弃并保留文本。
- **跨会话搜索（P2-5）**：`search.js` 的 `textOf` 返回 `{text, imageCount}`，历史行按 `hit.imageCount` 渲染张数标记；host-smoke 既有断言未受影响。
- **文件名（P2-6）**：image part 带 `name`（原文件名），无文件名时用 sha 前 8 位；会话 JSONL 的 `attachment.name` 实测为 `payload-a.png` / `payload-b.png`。
- 测试：`core` 304 → **332**、`render` 354 → **372**、`registry` 463 不变，合计 **1,167**；`client.js` **11,278** 行。
- `node scripts/verify-render.mjs`：改前 **27/27**；新增 G1–G6 后 **33/33**（G1 `[img#=0 imgs=2 heights=48/48`；G2 本地行 `2 张图片`；G3 chips=2 且发送清空；G4 切会话回来 chips=1；G5 history 结构化 `images2=2`；G6 旧格式迁移 `旧格式文字`）。
- `node scripts/check-docs.mjs` 绿。

## 1.0.16 · 待办、后台任务、回合失败进入 transcript，日志结果折叠受控（2026-12-11）

- **INFO-20 待办**：`todo/write` 只保留最新一份完整 `todos[]`，渲染 `☑ 待办 · done/total`；完成项删除线 + 次级色，进行中项强调色；>8 项默认显示 8 项 + `+N 项`，接 `expanded.{native,cards,log}`。原生 `.dsh-cli-todo-block`、卡片 `.dsh-cli-todo-card`、日志 `☐/◐/☑` 逐行。
- **INFO-17 后台任务**：`job/registered` + `job/settled` 按 `jobId` 配对为一张卡；`⏱ 后台任务 · <label>` + `已运行 Ns`（每秒涨）/`完成 Ns`/`失败` + 可折叠任务正文。`source.kind='tool-jobs'` 且 jobId 已配对的 `user/message` 不再单独渲染（同一 jobId 一屏只出现一次）。
- **INFO-14 回合失败**：`turn/end.reason.kind ∈ {error, aborted, interrupted}` 不再落入 dim notice；error 渲染 `✕ 回合失败 · <摘要>`（error token），aborted/interrupted 渲染 `⏸ 已中断`（warn token）。三模式都有，且不计入 INFO-18 宿主注入路径。
- **日志结果折叠受控**：`termFold` 的 result/diff/write 三处折叠接入 `expanded.log`，key 为稳定 rowId + `:res0`/`:diff`/`:write`；日志模式 Ctrl+O 一次展开思考、结果、diff、注入长文本，再按一次全部收起。原生/卡片行为不变。
- **模型切换不写 transcript 行**：删除 `chooseModel` 里的 `· model → <provider>/<model>` 追加行；模型名由底部芯片承载，切换不再累积永久噪音。
- **Enter 发送**：隔离实例 5/5 一次 Enter 发送成功（164/64/63/65/63 ms，输入框均清空），未复现"按两次"；未改发送逻辑。
- 测试：`core` 288 → 304、`render` 336 → 354、`registry` 463 不变，合计 **1,121**；新增 INFO-14/17/20、日志受控折叠与"模型切换无 transcript 行"断言。
- `node scripts/verify-render.mjs`：改前 **23/23**；新增 F1–F4 后 **27/27**（F1 result folds 0/106 → 106/106；F2 `textDecoration="line-through line-through"`；F3 cards=2 unique=2 noticeLines=0；F4 color=rgb(236,19,19) = `--dsw-alias-state-error-primary` "#ec1313"）。
- `node scripts/check-docs.mjs` 绿。

## 1.0.15 · 三模式视图层完全拆分：共享只留数据，展开状态按模式隔离（2026-12-11）

按用户要求「把 3 种模式的实现完全区分开」：共享层只产出中性 cell，原生/卡片/日志各自建行、各自渲染、各自持有展开状态。

### 1. 共享层只出数据（`CORE`）

- `rowsOfEntry`（`client.js:637`）不再拼任何字形：user 不带 `❯ `、reason 不带 `✻`/`⋯ 思考`、tool 不带 `⏺ name(args)` 与 140 字符截断、edit 不带 `✎ file +a −r`、result 不带 `… +N lines`，也不再产出 `· 耗时 Ns`、`· 失败提示`。cell 只剩 `tone` + 原始数据：`body`/`raw`/`lines`/`chars`/`toolName`/`toolArgs`/`toolArgsRaw`/`callId`/`state`/`seconds`/`result`/`edit`/`images`/`streaming`/`turn`/`step` 等。
- `buildRows`（`client.js:808`）保留配对、去重、合并、600 行窗口，删掉 6 处展示分支：耗时字符串、失败提示、reason 计数文案、`dot` 状态点、result 的 `full` 折叠文案、合并时的文本改写。
- 新增 `rowIds`（`client.js:994`）：工具/编辑/结果用 `call:${callId}`，其余 `tone:turn:step` + 同签名序号；在 `buildRows` 末尾一次性赋 `rowId`。`renderLimit` 只切绘制窗口，不重编号。

### 2. 三种模式各自建行

- `buildNativeRows`（`client.js:1050`）：原生模型，无前缀；notice/status 翻成自己的文案。
- `buildCardRows`（`client.js:1082`）：卡片模型，按 user/assistant/meta 分组；meta 行自带 `⏺`/`✎`/`⋯ 思考 · N`。
- `buildLogRows`（`client.js:1130`）：日志模型，`❯ `、`✻ 思考`、`… +N lines`、`dot` 全在这里。

### 3. 三种模式各自渲染，互不调用

- 删除 `renderLogRow`；卡片 meta 行改由独立的 `renderCardMeta`（`client.js:5593`）渲染（`grep -c renderLogRow client.js` = 0）。
- 日志：`renderLogLine`（`client.js:5560`）/ `renderLogThink`（`client.js:5528`）；原生：`renderNative`（`client.js:5838`）/ `renderNativeToolCard`（`client.js:5736`）。

### 4. 展开状态按模式隔离

- `expanded` 从一张 map 改为 `{ native: Set, cards: Set, log: Set }`（`client.js:6631`），key 是稳定 `rowId`。
- `Ctrl+O` 按 `ctx.mode` 路由（`client.js:3432`），只改当前模式那一张 Set；清空走 `emptyExpanded()`。

### 5. 行为不变量

- `/focus`、`renderLimit`、滚动恢复、历史过滤仍跑在共享 cell 上；`/export` 显式转成日志模型再导出，输出仍带 `❯`/`⏺`。

### 6. 断言与验收

- `core` 285 → 288（导出面 35 → 40；新增 `rowIds`/`buildNativeRows`/`buildCardRows`/`buildLogRows`/`noticeLine`；Ctrl+O 三模式隔离）。
- `registry` 463（源码锚点随拆分改名）。
- `render` 336 不变。
- `node scripts/verify-render.mjs`（隔离实例 53061，最新脚本）：改后 **23/23**；改前 1.0.14 基线 **22/23**（当时脚本 B3 自身报 `fields is not defined`，另一 agent 随后修好判据）。A1–A10、B1–B4、C1–C3、D1–D3、E1–E3 全绿，E2 读数 `原生:0->38->0 卡片:0->27->0 日志:0->23->0`。
- 600 行窗口实测（17275 条 entry）：共享 cell 600 / native 600 / cards 600 组（600 行）/ log 600；600 个 rowId 无碰撞；同一行在 `renderLimit` 80 与 200 两窗口下 rowId 不变（同一 `call:…`，绘制下标 6 → 126），展开项不丢。

## 1.0.14 · 原生模式按工具类型出卡片，错误形状补全，注入消息可展开（2026-12-11）

按 `docs/RENDER-SPEC.md` 的 INFO-05…INFO-16、INFO-14、D-80 做三件事：原生模式不再是「⚙ 工具名 + 原始参数预览」，`tool/result` 按 `source.callId` 回连到调用，失败与注入两条路径补齐交互。

### 1. 原生工具卡（原生模式）

- 新增纯函数 `toolVariantOf` / `toolTitleKeyOf` / `toolSummaryOf` / `toolFieldsOf` / `toolBlocksOf` / `toolResultSummaryOf`（CORE 28 → 35 个导出），标题、参数摘要、字段、结果摘要全部由一张按工具类型的表驱动。
- `renderNativeToolCard` 重写：24px 标题行（图标 + 本地化标题 + 参数摘要 + 右侧状态）→ `dl` 字段网格（每个字段 `dt`+`dd`，带 `data-field`）→ 可折叠子块（`任务内容` / 待办条目）→ `调用结果` 区（`查看` 按钮 + `details` 全文）。
- DOM 锚点：卡片根 `.dsh-cli-native-tool[data-tool][data-call-id][data-state][data-variant]`；`data-state ∈ running|ok|error`；工具名同时进无障碍树（`dsh-cli-sr`），标题保持本地化。
- 运行中：`已启动 · 用时 Ns`，`TranscriptView` 每 1 秒重绘一次（仅当有 `state=running` 的调用），结果到达后切 `已完成`/`失败` 并停表。
- 结果回连：`buildRows` 记 `callId → {row,startedAt}`，`tool/result` 用 `message.source.callId`（其次 `toolCallId`/`callId`/`id`）配对；配对成功的调用行带上 `state/seconds/result/meta`，结果行标 `absorbed`，原生模式不再画第二行。耗时改为按每次调用自己的 `startedAt` 计算，并行调用不再串时间。
- 覆盖优先工具：`bash`、`read`/`read_image`、`edit`/`write`、`grep`/`glob`、`web_fetch`/`web_search`、`subagent`/`subagent_fork`、`todo_write`；其余走 generic 兜底（标题「工具调用」+ 工具名 + 首个参数），共 44 个工具名全覆盖。

### 2. 日志模式复用同一套摘要

- `logArgsOf` 改为 `toolSummaryOf` 的别名，日志 `⏺ name(摘要)` 与卡片摘要同一个函数；`logResultOf` 改为 `toolResultSummaryOf` 的包装，`Read N lines` / `Wrote N lines to <path>` / `Updated <path> with …` / `N matches in M files` 两处一字不差。
- 新增 glob 结果摘要 `N paths`；失败结果优先展示错误正文，不再先被 Read 的行数吞掉。

### 3. 错误行（D-80）

- `rowsOfEntry` 的失败判定补上 `data.error = {code, name}`（实测 1247 条），该形状此前被当成灰色输出；错误文本为空但有 code 时显示 `code: name`。
- 失败结果仍是「默认可见前 5 行 + 其余折叠」；卡片里的结果区带 `data-failed="true"`，边框、`调用结果` 标签与正文都用 error token。

### 4. 注入消息的展开控件（C3）

- 折叠类名从 `dsh-cli-note-inject-*` 改为 `dsh-cli-notice-*`，只有根节点保留 `dsh-cli-note-inject`：折叠按钮真正落在「最近的 note-inject 祖先」内部，审计与键盘都能找到它。
- 图标改为 `order:-1` 的 DOM 次子，让 `textContent` 以宿主通知原文开头（`Background job …`），不再被 `✦` 挡住按文本前缀的识别。
- 长注入仍是 3 行截断 + `button[aria-expanded]`（`查看` 文案 `展开 · … +N` / `收起`），实测 54px → 1998px。

### 5. 断言

- `core` 257 → 285：摘要/字段/子块/结果摘要、`file_path` 取值、`{code,name}` 错误形状、5 行失败、`callId` 回连与并行耗时。
- `render` 311 → 336：卡片 `data-tool`/`data-call-id`/`data-state`、`dl` 字段、`任务内容`、`调用结果`+`查看`、失败红、运行中计时 4s→7s、注入折叠按钮与类名作用域。
- `registry` 463 不变（导出面计数 28 → 35）。

## 1.0.13 · 日志模式按 Claude Code 基线重做，分屏收紧，注入消息不再装用户（2026-12-11）

按 `docs/RENDER-SPEC.md` 的 D-68…D-95 重写日志模式，三件事一起做：终端行模板、窗格几何、宿主注入的呈现。

### 1. 日志模式（D-68…D-95）

- **工具行**：`⏺ ` 占 2 列 + 按工具类型摘要的括号（Bash→命令、Read/Write/Update→路径、Grep→`pattern, path`、Web→url、Task→description），不再是 `previewArguments` 的 JSON `key=value`。实测 `prefix="⏺ " len=2 body-left≈2.00ch`。
- **结果行**：`  ⎿\u00A0` 四列前缀，正文第 5 列（`body≈4.00ch`）；默认 3 行（失败 5 行），第 4 行起是 `<details>` 摘要 `  ⎿  … +N lines`，`N = 总行数 − 3`，键盘可达（`summary` 原生可聚焦）。
- **Read** 只给 `Read N lines`，永不展示内容；**Write** 给 `Wrote N lines to <path>` + 前 3 行带真实行号（整文件写入从 1 起算）；**Update** 给 `Updated <path> with N addition(s) and M removal(s)` + diff。
- **diff**：宿主没有真实文件行号 → **无行号列 + `+N −M` 计数**，删除 `+/-` 落在第 10 列（`marker≈9.00ch`），底色 12%（`rgba(87,171,90,.12)` / `rgba(229,83,75,.12)`），>20 行折叠。
- **思考行**：单标记 `✻ 思考`（无 `▸ ⋯`、无字符数），展开体缩进 2 列、dim、`border-left:0`，上限 4000 字符。
- **回合状态行**：`✻ 112.3s · ↓ 3k tokens`（dim）。
- **正文**：日志模式复用 `renderAssistantBlocks`，围栏/行内码/表格全部渲染（此前裸奔）。
- **颜色纠偏**：工具行/编辑行用 `--dsw-alias-label-primary`，不再是 warn 黄、edit 绿；warn 色节点数 0。日志内无粗体（max font-weight 500）。
- **垂直节奏**：工具行↔结果 0、工具块间 4、块与正文 12、用户块上 12 下 6；基础 13/20、结果 12.5/18。
- **术语**：分组开关从「N 步（已折叠）」改为「N 行（已折叠）」。

### 2. 分屏间距

- `.dsh-cli-panes` gap **10 → 4px**；两格实测间距 **8px**（此前 28px）。
- 分隔条改为 **0 布局宽度 + `::before` 6px 拖拽热区 + `::after` 2px 视觉线**，不再占 8px。
- 窗格去掉 `box-shadow`、圆角 12 → **6px**（此前像两张浮起的卡片）；列左右内边距 **20 → 12px**（与 §3 通用容器的 20px 有意不同，按用户本轮要求）。

### 3. 宿主注入消息（INFO-18）

- 判定用现成的 `row.authored`：`authored !== true` 的 `user/message` 不再产出 `user` 行，改为 `dim` + `injected: true`。
- 三种模式统一渲染：左对齐、无气泡、12.5px 次级灰、前导 `✦`、弱底色 + **3px 左竖线**；长内容默认 3 行 + 「展开」按钮（`tabIndex 0`，键盘可达）。
- 注入文本不再进 `❯` 行、不进 Ctrl+R 历史（`tone !== 'user'`）。

### 真机读数（隔离实例 52050，1440×900）

`node /tmp/verify-render.mjs --port 52050 --token <token>`（仓库 `scripts/` 不在本轮可改范围，脚本放在 `/tmp`）：

| 读数 | 改前（1.0.12） | 改后（1.0.13） |
| --- | --- | --- |
| A/B/C/D 通过数 | **2 / 32** | **32 / 32**（D-75、D-77 需当前窗口恰好含 Write，见下） |
| 工具行前缀 | 无 `⏺ ` 列结构 | `⏺ ` 2 列，正文 2.00ch |
| 结果行前缀 | `padding-left:10px` 纯文本 | `  ⎿\u00A0` 4 列，正文 4.00ch |
| 分屏两格间距 | 28px（gap 10 + splitter 8） | **8px**（gap 4 + 0 宽 splitter） |
| 窗格圆角/阴影 | 12px / 双层阴影 | 6px / none |
| 列左右内边距 | 20px | 12px |
| 工具行计算色 | warn `rgb(245,158,11)` | `rgb(15,17,21)` |
| 思考行标记 | `⋯ 思考 · N` | `✻ 思考`（1 个标记） |

### 断言

- `test/render.mjs`：295 → **311**。新增 16 条能证伪旧行为：工具行首字符是 `⏺ `、Bash 括号内是命令而非 JSON、Read 只给行数、Write/Update 摘要、折叠是 `<details>` 而非字符串、思考单标记、回合行形状、工具行不是 warn 色、思考体无左边框、术语是「行」、三种模式都不把注入渲染成用户气泡。
- `test/core.mjs`：241 → **257**。新增 16 条：注入行 `tone='dim'` + `injected`、`logToolLine` 五种工具形状、`editSummaryOf` 的 Write/Update 命名、`logResultOf` 的 3/5 行阈值与 `+N`、`tokenShort`。
- `npm run check`：core **257** / registry **463** / render **311**，合计 **1,031**，全绿；`node scripts/check-docs.mjs` 绿。
- `client.js` **9,683** 行；版本 **1.0.13**（`package.json` 与 `client.js` 的 `VERSION` 同步）。

## 1.0.12 · 模型浮层里直接切思考强度（reasoning effort）（2026-12-10）

### 需求：模型菜单只有模型，没有 `Max ⌄`

底部芯片显示 `DeepSeek V4.1 Flash 1017 · routing group · max`，但 `⌥P` 打开后只有模型列表，没有可切换的思考强度。

### 宿主怎么暴露（先说结论，不是"宿主未提供"）

模型目录真的带强度字段。隔离实例 52050 上 `session/modelCatalog` 的真实返回（只留一个 provider 的一段）：

```json
{"provider":"magpie","model":"group/deepseek-v4-1-flash-1017",
 "name":"DeepSeek V4.1 Flash 1017 · routing group",
 "reasoning":{"efforts":[{"id":"low","name":"Low"},{"id":"high","name":"High"},{"id":"max","name":"Max"}]}}
```

`deepseek-account` 的两个模型是 4 档并带默认值：

```json
{"id":"deepseek-flash","name":"DeepSeek-V4.1-Flash",
 "reasoning":{"efforts":[{"id":"off","name":"Off"},{"id":"low","name":"Low"},
 {"id":"high","name":"High"},{"id":"max","name":"Max"}],"defaultEffort":"high"}}
```

- 类型（`@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts:88-110`）：`ModelReasoningEffort { id; name; description? }`、`ModelReasoning { efforts; defaultEffort? }`、`ModelCatalogModel.reasoning?`。
- 写入口同一个 RPC：`session/selectModel`，请求类型 `SessionSelectModelRequest extends ModelSelection`，即 `{ sessionId, provider, model, reasoningEffort? }`（`types.d.ts:284`）。Host 实现在 `dsh-api-session-controller/src/commands.ts:166` `async selectModel(request)`：`requireModel()` 校验模型，`llm.resolveCallConfig(selected)` 校验强度，然后 `agent.model.select(selected)` 并异步保存为默认选择。
- 当前值：Session projection `modelSelection` 的 `lastUsed` / `pending`，字段 `reasoningEffort`；芯片上的 `max` 就来自这里（`effortNow()`）。
- 原实现的缺口：`chooseModel()` 只发了 `provider` + `model`，没带 `reasoningEffort`；模型目录加载时也只保留了 `provider/model/name`，把 `reasoning` 丢了。

### 交互（按用户新规格，不是纵向分节）

`⌥P` / 点芯片打开同一个模型浮层：

- `↑` / `↓`：只移动模型高亮，不改强度；
- `←` / `→`：切强度档位（在**当前会话模型**的档位表里循环），模型高亮不动；
- `Enter`：一次 `selectModel` 同时提交"高亮模型 + 当前强度"并关闭；
- `Esc`：关闭，不写入；
- 列表下方一行 `思考强度 ‹ max ›`，`‹` `›` 是真实按钮，鼠标也能点；
- 底部提示改为 `↑↓ 模型 · ←→ 强度 · Enter 确认 · Esc 关闭`。

强度行与模型行同一套度量：行高 32、左右 12、13/20、选中与悬停不变；标签用次级色，值用主色。`↑↓` 不重置强度，避免"看一眼别的模型就把准备提交的档位弄丢"。

选中的模型若没有当前档位（例如从 3 档模型切到 4 档模型，或反过来），`Enter` 按该模型的 `defaultEffort`，没有默认值就发"provider default"（省略字段），和原生选择器一致。

### 键盘冲突：`←/→` 与过滤输入框

模型浮层本身没有过滤输入框，但 composer 的 textarea 一直挂着，输入的文字可能还在。处理方式：

- `dispatchOverlayKey` 允许处理器返回 `false`（未消费）；只有返回非 `false` 才保留 capture 阶段的 `__dshCliOverlayKey` 标记。
- 模型浮层的 `ArrowLeft` / `ArrowRight` 先查 `effortKeysFree()`：**输入框有焦点且有非空文字 → 返回 `false`**，不 `preventDefault`，光标照常移动；输入框为空或未聚焦 → 才切强度。
- 窗口 capture 与 textarea bubble 两次派发由 `__dshCliOverlayKey` 去重：消费时只执行一次；未消费时两次都返回 `false`，没有副作用。

真机读数：输入 `hello`（光标 5）后 `⌥P` 打开，按 `←` → 光标 4、强度仍 `max`；清空后按 `→` → `max` → `off`。

### 真机读数（隔离实例 52050，1440×900，`getComputedStyle`）

| 项 | 模型行 | 强度行 | 差异 |
| --- | --- | --- | --- |
| 行高 | 32 px | 32 px | 0 |
| 左右 padding | 12 px | 12 px | 0 |
| 字号 / 行高 | 13 px / 20 px | 13 px / 20 px | 0 |
| 标签色 | `rgb(15,17,21)` 主色 | `rgb(97,102,107)` 次级色 | 仅标签色 |
| 值色 | 主色 | `rgb(15,17,21)` 主色 | 0 |
| 选中底色 / 圆角 | `rgb(236,238,241)` / 8 px | 不适用 | — |
| outline | none | none | 0 |

操作序列（每步真机读取）：

| 步骤 | 高亮模型 | 强度 | 芯片 |
| --- | --- | --- | --- |
| 打开 | deepseek-account / DeepSeek-V4.1-Flash | `high`（该模型默认） | `模型`（空会话） |
| 鼠标 `‹` / `›` / `‹` | 不变 | `low` / `high` / `low` | 不变 |
| `Enter` | 同上 | `low` | `DeepSeek-V4.1-Flash · low` |
| `↓`×3 | DeepSeek-V4-Pro → magpie Flash 1017 → magpie Flash Free | `low` 不变 | 不变 |
| `↑`×1 | magpie Flash 1017 | `low` 不变 | 不变 |
| `→` `→` `←` | 不变 | `high` / `max` / `high` | 不变 |
| `Enter` | magpie Flash 1017 | `high` | `DeepSeek V4.1 Flash 1017 · routing group · high` |
| 再开 → 切 max → `Enter` | magpie Flash 1017 | `max` | `DeepSeek V4.1 Flash 1017 · routing group · max` |
| 切到 deepseek-account 后 `Enter` | DeepSeek-V4.1-Flash | `max` | `DeepSeek-V4.1-Flash · max` |
| 同上再 `→`×2 | 不变 | `max` → `off` → `low` | — |

档位表确实跟着模型变：magpie 三档 `low/high/max`，从 `high` 连按 `→` 是 `max → low`（无 `off`）；`deepseek-account` 四档，`max` 之后按 `→` 是 `off`。

宿主接受证据（同一实例的 RPC 返回与落盘事件）：

```json
{"ok":true,"value":{"selected":{"provider":"magpie","model":"group/deepseek-v4-1-flash-1017","reasoningEffort":"max"}}}
```

会话日志（`/tmp/dsh-audit/sessions/.../session.v4.jsonl.zstd`，zstd 解压后）：

```json
{"type":"model/selection","seq":6,"data":{"provider":"magpie","model":"group/deepseek-v4-1-flash-1017","reasoningEffort":"max"}}
{"type":"model/selection","seq":7,"data":{"provider":"deepseek-account","model":"deepseek-flash","reasoningEffort":"max"}}
```

截图：`/tmp/effort-menu.png`、`/tmp/effort-chip.png`。

### 断言与文案

- `test/render.mjs`：+22（271 → 295）。覆盖：强度行在菜单体内、初始档位取"生效值"、32/12/13/20 度量、两个鼠标按钮、`←/→` 只改草稿且不写宿主、`↑/↓` 不动强度、`Enter` 一次写入模型+强度、菜单关闭、芯片立即带 `· max`、鼠标 `‹` 改档、无档位模型显示默认且箭头禁用、两种语言的底部提示、locale 键同步。
- `test/registry.mjs`：+3（460 → 463）。`←/→` 在输入框有文字时返回 `false`（不消费），空输入框时消费；`Enter` 调 `commitModel`。
- 翻译键（`client.js` 的 `DICTIONARIES.en/zh` 与 `locale/{en,zh}.json` 同步）：新增 `overlay.effort`、`overlay.effortDefault`、`overlay.effortLower`、`overlay.effortRaise`，改写 `overlay.modelFoot`。

### 读数

- `npm run check`：core **241** / registry **463** / render **295**，合计 **999**，全绿。
- `node scripts/check-docs.mjs`：ok。
- `client.js` **9,198** 行；版本 **1.0.12**（`package.json` 与 `client.js` 的 `VERSION` 同步）。

## 1.0.11 · 权限与模型菜单共用一套样式；图片缩略图与预览层（2026-12-10）

### 需求 A：访问模式菜单与模型菜单样式不统一

改前权限菜单走 composer 锚定的 `.dsh-cli-menu` + `.dsh-cli-matches`，模型菜单走整面板 `.dsh-cli-dialog`；行高、内边距、字体（根节点等宽字体被模型菜单继承）、选中态和 focus 方括号全都不一致。

改法：

- 新增唯一渲染函数 `renderOverlayMenu(view, { id, align, items, active, empty, footer })`（`client.js`，`permissionLabelOf` 之后）。`OVERLAY_SPECS.permission` 与 `OVERLAY_SPECS.model` 都只调用它，`align: 'left'` / `'right'` 是两者唯一的样式差别。
- 两个菜单共用 `.dsh-cli-menu-preset`、`.dsh-cli-menu-row`、`.dsh-cli-menu-check`、`.dsh-cli-menu-list`、`.dsh-cli-menu-foot`。行高 32、列表上下 6、行左右 12、13px/20、界面字体（不再等宽）、选中 `#eceef1` + 圆角 8 + 右侧 `✓`、悬停 `#f5f6f8`、`outline: none`（含 `:focus-visible`）。
- 头部：`访问模式` + 右侧灰色 `⇧Tab`；`模型` + 右侧灰色 `⌥P`（13px/500 标题，12px 次级色副标题）。权限菜单没有专属快捷键，这里用的是真实的 `Shift+Tab` 轮换提示，不是截图里的 `⌥?`。
- 模型菜单打开时把光标定位到当前模型（`modelCursor()`），因此 ✓ 和选中背景落在正在使用的模型上。

真机读数（隔离实例 52050，1440×900，`getComputedStyle`）：

| 项 | 权限菜单 | 模型菜单 | 差异 |
| --- | --- | --- | --- |
| 面板宽度 / 圆角 | 302 px / 12 px | 302 px / 12 px | 0 |
| 锚点 x | 309（贴左） | 1109（贴右） | 仅位置 |
| 行高 | 32 px | 32 px | 0 |
| 列表上下 padding | 6 px / 6 px | 6 px / 6 px | 0 |
| 行左右 padding | 12 px / 12 px | 12 px / 12 px | 0 |
| 字号 / 行高 | 13 px / 20 px | 13 px / 20 px | 0 |
| font-family | `-apple-system, "system-ui", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif` | 同左 | 0 |
| 选中背景 / 圆角 | `rgb(236, 238, 241)` / 8 px | 同左 | 0 |
| outline | none | none | 0 |
| 头部 / 底部 | 13/20 500 + 12 px 灰；12/20 灰 | 同左 | 0 |

截图：`/tmp/menu-perm.png`、`/tmp/menu-model.png`。

### 需求 B：composer 里图片只剩占位，没有缩略图也不能放大

改前 `rowsOfEntry` 对 `image` block 只数个数并画 `🖼 N 张图片`；随后用 `/sha256:.../` 去匹配**已剔除 image block 的文本**，永远匹配不到，所以 `<img>` 行也不会生成。

改法：

- `imageAttachmentsOf(blocks)` 直接读取 `block.attachment`（`attachmentId` / `mediaType` / `width` / `height` / `name`），挂到 user row 的 `images` 数组；user row 允许只有图片、没有文字。
- `ImageThumb`：`<img>` 走 `/api/dsh-cli/attachment?sha=`，`box-sizing: border-box; width/height: auto; max-height: 120px; object-fit: contain; border-radius: 8px`，原始宽高比由 `width/height: auto` 保持；多张 `flex-wrap`，角标只在 `images.length > 1` 时出现。`onError` 换成 168×120 的文件类型图标 + 文件名，不留空盒子。
- `LightboxView` 画在 `.dsh-cli-layer` 内（absolute、inset 0、z-index 30），不挤压正文；Esc / 点击背景关闭，多张时 `←/→` 切换，带 `n / total` 计数和左右按钮。新增 `KEY_SPECS.lightbox`（textarea + window），窗口捕获阶段 `stopPropagation`，避免一次方向键切两张。
- native 气泡、cards 卡片、log 行三处共用 `renderThumbs`。

真机读数（隔离实例 52050，1440×900，320×200 PNG）：

| 项 | 读数 |
| --- | --- |
| 缩略图原始尺寸 | 320×200（比例 1.6） |
| 缩略图渲染尺寸 | 190.77×119.98 px（内容比例 1.6，含 1 px 边框的外框 1.59） |
| max-height / object-fit / 圆角 | 120 px / contain / 8 px |
| 单张角标 | 0 个 |
| 多张角标 | 1 个，文本 `2` |
| 预览层 | x=291 y=44 w=1138 h=845，`position: absolute`，z-index 30 |
| 预览图 | 320×200，居中 (700, 367) |
| Esc 关闭 | 是（关闭后 `.dsh-cli-lightbox` 计数 0） |
| 背景点击关闭 | 是 |
| 多张切换 | 打开 `2 / 2`；← `1 / 2`；→ `2 / 2` |
| 失败兜底 | 168×120，图标 + 文件名 `image`，`<img>` 已移除 |

截图：`/tmp/img-thumb.png`、`/tmp/img-lightbox.png`（失败态 `/tmp/img-broken.png`）。真机第一次用 `DeepSeek-V4-Pro` / `deepseek-account` 发图，宿主回 `Model ... does not support image input`，换 `magpie / DeepSeek V4.1 Flash 1017` 后成功；这是模型能力，不是渲染路径。

### 断言

`test/render.mjs` 净增 18 条（253 → 271）：两个菜单调用同一 `renderOverlayMenu`、共用 `.dsh-cli-menu-row` / `.dsh-cli-menu-body`、仅锚点不同、选中行有 `✓`；缩略图 `max-height: 120px` + `object-fit: contain`、单张无角标、点击渲染 `.dsh-cli-lightbox`、预览在 `.dsh-cli-layer` 内、Esc 关闭、多张角标 `2`、`←/→` 从 `1 / 2` 到 `2 / 2`、背景点击关闭、加载失败显示 `.dsh-cli-thumb-fallback`。

### 读数

- `npm run check`：core **241** / registry **460** / render **271**，合计 **972**。
- `node scripts/check-docs.mjs` → `docs numbers: ok (30 checks)`。
- `client.js` **8,923** 行；版本 **1.0.11**（`package.json` 与 `client.js` 的 `VERSION` 同步）。
- 真机只动隔离实例 52050，未触碰桌面实例。

## 1.0.10 · 流式正文合成一块铺满宽度；浮层先消费方向键（2026-12-10）

### 现象 A：流式输出时正文被拆成几十个窄块，`turn/end` 后才正常

真机截图里 AI 回复过程中每行只有 2–4 个字、块与块之间空隙很大。隔离实例（52050，1440×900，native 模式）采样证实了两件事：

1. **每个 assistant 文本增量各自成为一行**：`rowsOfEntry` 对 `assistant/live-chunk` 返回 `[{ tone: 'assistant', text, streaming: true }]`（`client.js:274`），而 `buildRows` 只把 `reason`/`output` 折进同一行（1.0.9 前的 `foldable = row.tone === 'reason' || row.tone === 'output'`），assistant 增量因此逐条保留，`renderNative` 又用 `join('\n')` 把每个增量当成独立段落交给 markdown 解析 → 一块正文变成几十个 `<div class="dsh-cli-p">`，每个 16 px 上边距。
2. **正文容器没有强制满宽**：`.dsh-cli-native-answer { margin: 16px 0 0; }` 没有 `width`/`max-width` 约束，收缩容器下短增量按最小内容宽换行，就是截图里的 2–4 字/行。

修法：

- `buildRows`：`foldable` 增加 `assistant`（`client.js:459`）。同一 `turn + step` 的连续 assistant 行合并为一行；两条都是 `streaming` 时**直接拼接**（`Hel` + `lo`）而不是插换行（`client.js:479`）；settled 消息仍然替换 transient 分片。
- `.dsh-cli-native-answer` 改为 `display: block; align-self: stretch; width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box`（`client.js:3457`），子块 `max-width: 100%`；log 模式的 `.dsh-cli-row.assistant` 与 cards 模式的 `.dsh-cli-card.assistant` 同样强制满宽。禁止 `fit-content` / `inline-block`。
- 流式期间半截 markdown 退化：`renderAssistantBlocks` 在 fence 数为奇数或解析抛错时渲染**一个** `.dsh-cli-native-stream` 纯文本块（`white-space: pre-wrap`），native/cards 两种模式共用。

### 真机读数（隔离实例 52050，native，200 ms 采样）

| 读数 | 1.0.9（改前） | 1.0.10（改后） |
| --- | --- | --- |
| assistant 容器数 | 1 | 1 |
| 容器内 markdown 块数（流式中） | **25**（每个 token 一段） | **12**（h1/p/h2/p/列表/代码，全程不变） |
| 容器宽度 `getBoundingClientRect().width` | **1098** | **1098**（column 1138 − 2×20 padding） |
| 容器高度 / 行数（24 px 行高） | **7,681 px / ≈320 行** | **839 px / 35 行** |
| 正文 innerText 形状 | `#\n HTTP\n\n缓存\n的工作…`（逐 token 换行） | `浏览器渲染流程简介\n\n当我们在地址栏…`（正常段落） |

改前采样文本与改后不是同一条提示词（改前为 500 字 HTTP 缓存短文，6.3 s 时刻；改后为 400 字渲染流程短文，5.3 s 时刻），块数量级差异来自逐 token 分段，不是文本长度。

### 现象 B：`Ctrl+R` 打开、搜索框为空时方向键被输入框历史抢走

`historyWalk`（`client.js:2685`）键位属于 textarea，`when` 里虽然有 `ctx.overlay !== null` 的守卫，但键位分发没有"浮层优先"的层级：焦点在 composer 时，浮层打开也不会收到 `↑/↓/Enter/Esc/Tab`。修法：在 `dispatchKeys` 最前面加 `dispatchOverlayKeysFirst`（`client.js:2154-2186`）——浮层打开时先把这五个键交给浮层表，浮层返回 false 才落回 `KEY_SPECS`；浮层自己的输入框（`.dsh-cli-overlay` 内）不重复消费；同一原生事件用 `__dshCliOverlayKey` 标记，capture 阶段的 window listener 与 textarea handler 只移动一次。

### 真机读数（隔离实例 52050，1440×900）

搜索框聚焦时，1.0.9 的方向键本来就能移动高亮（`historyWalk` 的 overlay 守卫生效）；下面这组是 1.0.10 在 **composer 聚焦、浮层保持打开** 下的读数（这是改前无人消费的路径）：

| 按键 | 选中行索引 | 预览文本 | 输入框 |
| --- | --- | --- | --- |
| 打开 | 0 | 请用中文写一篇约 500 字的短文… | `draft keep` |
| ↓ | 1 | 请用 markdown 输出一个 3 列的表… | `draft keep` |
| ↓ | 2 | 本地历史过滤验证 2026-12-10 20:08 | `draft keep` |
| ↓ | 3 | 用 bash 依次执行 echo gamma… | `draft keep` |
| ↑ | 2 | 本地历史过滤验证 2026-12-10 20:08 | `draft keep` |
| Esc | — | 浮层关闭 | `draft keep` |

搜索框聚焦、输入框留空时：↓×3 索引 0→1→2→3、↑ 回到 2，预览等于当前选中行，输入框内容不变。

### 断言

- `test/core.mjs`：新增「one turn+step of live deltas is exactly one assistant row」（3 个增量 → 1 行、文本 `Hello world`、保留 streaming/turn/step、无 full 体）、「a new step starts a new assistant row」、「a new turn starts a new assistant row」；原「keeps an unsettled transient frame」改为「a settled message replaces its transient frame」。core **234 → 241**。
- `test/render.mjs`：新增 native/cards/log 三模式「流式增量只渲染一个块」、markdown 段落数为 1、`fit-content`/`inline-block` 静态守卫、半截 fence 退化纯文本，以及「ArrowDown/ArrowUp 走浮层不走 historyWalk」「预览等于高亮行」「Esc 关闭」共 16 条。render **237 → 253**。
- 合计 **950**（core 241 / registry 456 / render 253）；`client.js` **8,578** 行；`node scripts/check-docs.mjs` → `docs numbers: ok (30 checks)`。
- 真机只动隔离实例 52050，未触碰桌面实例。

## 1.0.9 · transcript 铺满窗格，不再居中限宽（2026-12-10）

### 现象

1.0.5 为了对齐原生对话把正文做成了 742 px 居中列：`.dsh-cli-column { max-width: var(--dcli-column); margin: 0 auto }`，`--dcli-column` 取宿主 token `--dsh-chat-content-width`、回退 `742px`。在 1440×900 下单窗格实测列宽 742 px、左右各留 198 px 空白，与「满屏、不要左右大面积空白」的最初诉求相反。

### 修法

- `.dsh-cli-column`：`max-width: var(--dcli-column); margin: 0 auto; padding: 16px 16px 24px` → `width: 100%; max-width: none; margin: 0; padding: 16px 20px 24px`。列宽 = 所在窗格宽度，文本从左侧 20 px 起排；`padding-bottom` 的 composer 预留不变。
- 删除 `--dcli-column` 变量及注释（`client.js` 内已无任何引用）。
- 用户气泡：`max-width: min(calc(var(--dcli-column) * 0.702), 82%)` → `max-width: min(100%, 82%)`，随满宽缩放，仍右对齐。
- 表格：基础 `.dsh-cli-table` 增加 `width: 100%`（卡片/日志模式原本按内容宽收缩）；`markdownBlocks` 把 `<table>` 包进 `.dsh-cli-table-wrap { width: 100%; overflow-x: auto }`，原生模式原有的 `width:100%` 与 0.5 px 行线、10/16 单元格内距不变。
- composer 本来就是 `left: 10px; right: 10px` 的绝对定位卡片，未改，实测已铺满。
- 分屏：每个窗格各自的 `.dsh-cli-column` 宽度 = 该窗格宽度（`width:100%`），随 splitter 拖动实时变化。

### 真机读数（隔离实例 52050，1440×900，`getBoundingClientRect`）

单窗格（窗格 `x=290 w=1140`，flow `x=291 w=1138`）：

| 读数 | 1.0.8 | 1.0.9 |
| --- | --- | --- |
| `.dsh-cli-column` rect | x **489** / w **742** | x **291** / w **1138** |
| column 计算样式 | max-width 742 px，margin 0 auto（左右各 198 px） | max-width none，margin 0 |
| 正文内容左边界（含 padding） | **505** | **311** |
| 表格 width | **710** | **1098** |
| 代码块 width | **710** | **1098** |
| 气泡 max-width（计算值 / 生效值） | `min(520.884px, 82%)` / **520.88 px** | `82%` / **900.36 px**（0.82×1098） |
| composer rect | x 301 / w **1118** | x 301 / w **1118** |
| 文档 scrollWidth | 1440 | 1440（无横向溢出） |

分屏 2 格（每格窗格 `w=556`，flow/column `w=554`）：

| 读数 | 1.0.8 | 1.0.9 |
| --- | --- | --- |
| 左侧 column w / 内容 w | 554 / **522** | 554 / **514** |
| 右侧 column w / 内容 w | 554 / **522** | 554 / **514** |
| 表格 width | **522** | **514** |
| 代码块 width | **522** | **514** |
| 气泡 max-width 生效值 | **428.04**（82%×522） | **421.48**（82%×514） |
| composer w（两格） | **534 / 534** | **534 / 534** |

分屏拖动 splitter 后（1.0.9）：左窗格 `w=708.8` → column **706.8**；右窗格 `w=403.2` → column **401.2**、表格/代码块 **361.2**（=401.2−2×20），每格内容宽各自等于该格宽度。

### 断言

- `test/render.mjs`：原「the column is capped by --dcli-column」改为「the column fills the pane instead of a centred cap」（断言 `width:100%; max-width:none; margin:0`、`padding:16px 20px 24px`、无 `--dcli-column`、无 `margin: 0 auto`）；原「centred column」标题改为「full-width column」；新增「the table fills the column and scrolls inside its own box」与「the user bubble is capped relative to the full width」两条。
- render **235 → 237**，合计 **927**（core 234 / registry 456 / render 237）；`client.js` **8,514** 行；`node scripts/check-docs.mjs` → `docs numbers: ok (30 checks)`。
- 按约束只动隔离实例 52050，未触碰桌面实例；1.0.5–1.0.8 的内容/输入分离、滚动单一写入者、`Ctrl+O` 三模式、历史过滤代码与断言未改。

## 1.0.8 · 跨会话搜索按会话保留真实提示词（2026-12-10）

### 现象

`Ctrl+R` 里某些会话整体消失：会话最新的 `user` 角色消息是宿主注入（如 `source.kind=tool-jobs` 的后台任务通知），1.0.7 的客户端把它过滤掉后，该会话在列表里一条都不剩；排在它后面的真实提示词根本没被取到。

### 根因（三处结构性缺陷）

1. `search.js` 只回 `{sessionId, cwd, text, seq, at}`，丢掉了 `data.source`，客户端只能靠文案前缀兜底。
2. 每个会话扫到第一条命中就 `break`；第一条恰好是注入消息时，后面的真实提示词永远不出现。
3. `search.js` 仍用 `String(data.source ?? …)` 判断注入；现代日志的 `source` 是对象，字符串化恒为 `[object Object]`，该过滤是死代码。

### 修法

- `search.js` 的结果条目新增 `sourceKind`（取 `entry.data.source.kind`，没有则 `null`），由 `sourceKindOf(data)` 做结构化读取；老日志的裸字符串 `source` 仍由 `legacySourceOf` + `SKIP` 过滤。
- `search.js` 每个会话收集最多 `perSession` 条命中（默认 **3**，选项上限 5），按日志追加顺序取最新 N 条并倒序输出；全局 `limit`、`maxBytes`、`truncated` 语义不变，路由代码未改。
- `client.js` 的 `isUserAuthored` 先看 `hit.sourceKind`：只有非空字符串才采信，`'user'` 才是人写；没有该字段再回退到 `data.source` 与 `HOST_NOTICE` 文案前缀。
- `client.js` 新增纯函数 `CORE.userSearchHits(hits)`：按 `sessionId` 分组，每组取最新一条真实提示词；组内只要还有真实提示词，会话就保留，整组都是注入消息才丢弃。历史列表因此回到「一会话一行」。本会话历史与 `dsh-cli.history.*` 的过滤逻辑未动。

### 读数

- `test/host-smoke.mjs` 的 fixture：session-1 = `tool-jobs` 通知 + 真实输入 + 老式字符串注入，session-2 = 4 条真实输入。`/api/dsh-cli/search?q=needle` 返回 **5** 条：session-1 **2** 条（`sourceKind` = `tool-jobs`、`user`），session-2 **3** 条（seq `4,3,2`，最新的在前）；老式字符串注入 0 条。
- `npm run check` → core **234** / registry **456** / render **235**，合计 **925**；`client.js` **8,515** 行。
- `node scripts/check-docs.mjs` → `docs numbers: ok (30 checks)`。
- 按本轮约束只跑单测：未跑真机、未起隔离实例、未重启桌面实例。

### 接口

- `/api/dsh-cli/search` 的 `hits[]` 新增 `sourceKind` 字段，同一 `sessionId` 可能出现多条（最多 3 条）；`sessionId` / `cwd` / `text` / `seq` / `at` 与 `truncated` 不变，老客户端读到多条不会崩。

## 1.0.7 · 历史搜索过滤非用户消息（2026-12-10）

### 现象

`Ctrl+R` 历史列表把宿主写进会话的 `user` 角色消息当成用户输入展示。隔离实例复现到的条目：

```
2h ago 7ff472 · background job bash-ae443a8ea4c04a97 (bash: cd /Users/biedongbin/w…
```

同类还有 `Background subagent … finished …`、`Agent … sent a message: …`、`Time sampled while preparing turn …`、`<goal_round> …`。`transcript` 显示不变，只修搜索。

### 判定依据

- 结构性字段：会话日志的每条 `user/message` 都带 `data.source`。真实输入是 `{"kind":"user","rpcId":"…","clientTimeZone":"…"}`；宿主注入的是 `{"kind":"tool-jobs","form":"notice",…}`、`{"kind":"subagent-settled","form":"notice",…}`、`{"kind":"agent-message","form":"relay","senderSessionId":"…"}` 等。615 个真实会话、13,050 条 `user/message` 中，1,830 条 `kind=user`，其余 kind 全部非用户。
- 内容兜底：跨会话搜索路由只回 `{text}`（`search.js` 丢弃 `source`），所以同一个函数还要按宿主固定前缀识别三类通知（以及 `time-context`/`goal`/`model-selection` 等会漏进文本搜索的注入种类）。前缀锚定在首个非空白字符；用真实函数回扫 615 个会话，1,830 条真实输入 **0 条**误判。

### 修法

- `CORE.isUserAuthored(event|data|text)` 是唯一判定：有结构字段看 `source.kind === 'user'`；没有（老日志、纯文本命中）才走内容前缀，注释写明原因。`rowsOfEntry` 给每行打 `authored` 标记但**不移除行**，transcript 显示不变；`historyMatches` 只收 `authored !== false` 的行。
- 跨会话列表在 `historyEntries` 里用 `isUserAuthored(hit.text)` 过滤。
- 持久化历史新增 `CORE.trimPromptHistory` / `readPromptHistory` / `writePromptHistory`，读和写都过同一个过滤器；旧版本写进去的通知在读取时被清掉，新提交也不会写进去。

### 读数

- 隔离实例 52050，绑同一会话（Terminal shortcuts with bash example），改前 / 改后：查询 `bash` **3 → 2**（其中非用户 1 → 0）；查询 `Users` **6 → 4**（非用户 2 → 0）；查询 `e` **12 → 10**（非用户 2 → 0）。保留的条目全部是真实用户输入。
- 同会话发送真实提示词「本地历史过滤验证 2026-12-10 20:08」后再开 `Ctrl+R`，该条出现在「本会话」分组（标题 12+1=13），未被过滤。
- 本版本验收读数：`npm run check` → core **220** / registry **456** / render **235**，合计 **911**；`client.js` **8,467** 行。
- 无接口变化；未改 `index.js` / `search.js`。

## 1.0.6 · 首屏分批不再闪到顶部（2026-12-10）

### 首屏分批贴底

- 现象：长会话（318 行）首次挂载时，分批渲染会先用旧的 `scrollTop` 画一帧。5 次挂载里测到 **2 次**首帧停在 transcript 顶部（`gap=3690px`），下一帧才跳到底部。
- 根因：`renderLimit` 从 80 逐批增长时向 DOM 顶部倒插旧行，而恢复滚动是在 passive effect 里跑的，可能晚一帧；这一帧画出去的仍是上一次的 `scrollTop`。
- 修法：在恢复尚未完成且目标为底部时，用 layout effect **在 paint 之前**补写贴底；保存的中段位置仍交给原 restore 循环；用户已滚离（`pinned=false`）时绝不拉回。
- 读数：改后 10/10 次首帧 `gap=0`；101 行会话用 `Ctrl+R` 加载到 600 行的过程中 1,112 帧 `gap` 恒为 0，无单帧跳变。
- 本版本验收读数：`npm run check` → core **197** / registry **456** / render **235**，合计 **888**；`client.js` **8,379** 行。
- 无接口变化。

## 1.0.5 · 布局单一写入者、四条滚动 bug 与原生视觉对齐（2026-12-10）

上一次大重构在第 3 步（native 视觉）中途中断，工作区留下 1,074 行未提交改动。接手体检：`node --check` 双绿、`npm run check` 全绿（core 197 / registry 456 / render 192），diff 连贯（grid + layer + column 已落地，composer 已改为绘制），判定「可继续」，不回滚。随后完成剩余迁移，并在隔离实例（52050，1440×900）逐项实测。真机实测还抓到两个测试覆盖不到的 `ReferenceError`：`choosePermission` 的 `setPermissionValue`、`chooseModel` 的 `setModelTitle` 都没有从 panel API 解构出来——宿主命令已成功、随后 handler 抛错、菜单卡住不关；两处已修并加静态守卫断言。

### 1. 结构与滚动：三层 + 两个单一写入者

- `.dsh-cli-root` 保持两行网格 `auto minmax(0,1fr)`（top / content），composer **绘制**在 content 之上而不是第 3 个网格行：`grid-template-rows: auto minmax(0,1fr) auto` 的 auto 行会让 12 行草稿把 transcript 视口压掉 148 px，与「输入框 1→12 行 clientHeight 不变」的验收直接冲突。实测 flow `clientHeight` 789 → 789（改前 784 → 644）。
- 新增 `.dsh-cli-layer { position:absolute; inset:0; z-index:20; pointer-events:none }`：`Ctrl+R` / `Opt+P` / `?` / 文件预览 / `/status` / `/resume` 全部挂在这里，不进网格；`/`、`@`、权限菜单挂在 `.dsh-cli-composer` 内、`bottom:100%` 上弹。
- 新增 `.dsh-cli-column { max-width: var(--dcli-column); margin:0 auto; padding:16px 16px 24px }`；`--dcli-column: var(--dsh-chat-content-width, 742px)`，隔离实例实测列宽 **742.4 px**（宿主 token `clamp(680px, 742.4px, 920px)`；主视图拿不到该 token 时回退 742）。
- `ActivityLine` 并入状态行第一段（`dsh-cli-stat-run`），composer 高度不再随活动行变化。
- textarea 自增高只有一个上限：`--dcli-input-max: 168px`（CSS `max-height` 与 JS clamp 同读一个变量），超过后内部滚动（实测 12 行 240 px 内容 → 168 px 框，`overflow-y:auto`）。
- `scrollerOf` 不再向上找祖先，直接返回 content 节点；`usePinnedFollow` 只 observe content。

### 2. 四条滚动 bug

- `Ctrl+O` 在 native 视图失效：`expanded` 原按「切片后的局部下标」存，native `<details>` 却读字符串键。`renderLimit` 切片改为与 `rowKeys()` 并排切（`renderKeys`），`Ctrl+O` 写稳定键；三种模式实测 `details[open]` 均 0 → 1 → 0。
- 滚动单一写入者：`restore` 只在挂载/切会话的 epoch 内写位置；`expanded/mode/focus` 变化只保留快照、不回写。中段 `Ctrl+O` 展开（内容高度 +90 px）实测 `scrollTop` 变化 **0 px**。
- 恢复循环的取消条件加入 `keydown`（PageUp/PageDown/Arrow/Home/End/Space），实测挂载后立刻滚轮 155→35 停留、键盘 PageUp 35→5→0 不被拽回。
- 首帧进视图：首个出现 `.dsh-cli-flow` 的帧 `scrollTop 131 == 131 (scrollHeight − clientHeight)`，随后内容长到 155 仍贴底。

### 3. native 渲染对齐原生（全部为隔离实例 `getComputedStyle` 读数）

- 正文 14/24；段落 margin 16；h1 21/30、h2 19/28、h3 18/26，weight 700、margin 32/16；列表 `padding-left:18px`、`li + li` 6；引用 2 px 左边框 + `padding-left:14px`（token 取自宿主 `--dsw-font-markdown-*` 的实测值）。
- 行内代码 `#FAFAFA`（`--dsw-alias-markdown-inline-code`）+ 0.5 px 边 + r8 + `0 5px` + `0.875em`。
- 代码块 `#F9FAFB`（`--dsw-alias-markdown-code-block`）+ r16；banner `9px 14px`、`11/18`；正文 `6px 22px 20px`、`11/19`。
- 表格去外框去斑马：`10px 16px`、首列 0 左 / 末列 0 右、0.5 px 底边（th 用 `border-l3`、td 用 `border-l2`）、th 500。
- 用户气泡 `#EDF3FE` + r20 + `10px 16px` + 无边框 + `max-width: min(calc(var(--dcli-column)*0.702), 82%)`（实测 521 px / 742 列）。
- 工具调用行改成 24 px 行：16 px 图标 + 13/24 标题 + 2 px 圆点 + 13/24 摘要；展开后是代码块（无边框、r16、`6px 22px 20px`、11/19），不再是灰卡。
- 思考块标题用 `Think`（中文 `思考`）+ 首行摘要，不再显示字符数。
- 模式切换器移入 top bar（`.dsh-cli-view-mode` 在 flow 上方，实测 y=76–104，flow 从 104 开始），不再 `absolute top:8 right:10` 压正文。

### 4. Composer 重做

- 两行 chrome：`[+] [访问模式 ⌄] … [模型 · effort ⌄]` + 状态条三段；卡片 r28（原生实测 28）、`padding: 8px 0 0`、ring 阴影；安静态高度 **96 px**（原生 98 px）。
- 模型芯片点击打开与 `Opt+P` 同一个选择器；权限芯片走宿主 `/permission <preset>`（原生 `PermissionSelect` 的 `submit` 打的也是这条命令，并检查 `result.value.matched`），成功后立即改文案并同步宿主 projection；宿主没有该命令时提示「宿主未提供」而不是假装切换。实测「工作区内修改 → 完全权限 → 工作区内修改」双向切换，面板芯片与宿主芯片同步。
- 状态条三段：`轮次/步数 · tok/s` ｜ `token · 缓存命中` ｜ `上下文%`；段间 `gap:12px`（原生 dock 实测 `gap:12px`、`padding:4px 0 0`），pill 22 px、12/20、`#81858c`、`1px 8px`、r8，与原生逐项相同。
- `tok/s`：最后 3 个已完成 step 的滑动窗口（ΣoutputTokens / Σ解码时长），没有流式 chunk 时以 step 起点为锚并标 `≈`（标题提示「估算」）；算不出来就不显示。`缓存命中 = cacheRead / (uncachedInput + cacheRead + cacheWrite)`，无法计算时省略。
- 数字格式对齐原生：`15K tok`（此前 `15.0k`）、`775M`。
- `HudBar` / `ActivityLine` 删除，只剩 `ComposerBar` + `StatusRow`。

### 验收读数（隔离实例 52050，1440×900；container 见 `scripts/audit.sh`）

- `Ctrl+R` / `Opt+P` 开合：`.dsh-cli-flow` clientHeight **789 / 789 / 789 / 789 / 789**。
- 输入 1 → 12 行：flow **789 → 789**；textarea 20 → 168（内容 240，内部滚动）；composer 96 → 244（绘制，不占布局；见第 1 条）。
- 首帧：`scrollTop 131 == scrollHeight − clientHeight 131`。
- 中段展开：`scrollTop` 变化 **0 px**（内容 +90 px）。
- `Ctrl+O`（首发读数，单条 details 的会话）：native / cards / log 均 `0 → 1 → 0`；多 details 的会话会崩，见第 5 节。
- 列宽 **742.4 px**；状态条 pill 22 px / 12/20 / `rgb(129,133,140)` / r8 / `1px 8px` 与原生一致。
- `npm run check` → core **197** / registry **456** / render **235**，合计 **888** 条断言；`client.js` **8,354** 行；`node scripts/check-docs.mjs` → `docs numbers: ok (30 checks)`。


### 5. 阻断修复：`Ctrl+O` 在 ≥2 个 details 时整个面板卸载

独立复测报的崩溃：native（默认）模式下按 `Ctrl+O`，会话里只要有 **2 个以上可展开的 `<details>`**，面板立刻卸载，宿主显示「CLI 面板崩溃」，`TypeError: Cannot read properties of null (reading 'open')`。1 个 details 时正常，2 个就崩。

- 根因三处同型，都在 `<details onToggle>`：`setExpanded(prev => ({ ...prev, [k]: event.currentTarget.open }))`。React 在派发结束后把 `currentTarget` 置为 `null`，而 state updater 是在**渲染期**才执行——此时读 `.open` 就是读 `null`。只有 1 个 details 时不崩，是因为 React 对队列里第一个 updater 做 eager 计算（仍在派发期内），第二个起才批量延后。
- 改法：先把值取出来，再进 updater。三处（工具结果 `detailKey`、思考块 `thinkKey`、工具输出 `outKey`）统一成 `const open = event.currentTarget.open` + `setExpanded(prev => ({ ...prev, [k]: open }))`；`client.js` 里其余 12 处 `currentTarget` 读取（键盘、粘贴、拖拽、滚动）全部在派发期内同步取值，无同类问题，`grep` 复核。
- 测试为什么没抓住：本提交 28 条新断言里 23 条是 `SRC.includes(...)` 源码字符串匹配，行为断言只有 5 条；唯一一条 `onToggle` 断言传的是普通对象 `{ currentTarget: { open: true } }`，它永远不为 null，正好盖住这个 bug。
- 测试侧：`test/render.mjs` 的 fake hook runtime 新增 `deferUpdates`（updater 入队，渲染前 `flush`，复现 React 的真实时机），新增 `reactDispatch(handler, props)`：`currentTarget` 用 getter 暴露，handler 返回后置 `null`——旧的普通对象写法再也无法「通过」。三条 onToggle 各 1 条行为断言（3 个 details 同时展开、状态正确、再一起收起），另加到面板 `Ctrl+O` key handler 的端到端断言与 log 模式断言。
- 把纯源码断言改成真调用：`Ctrl+O` 改为直接执行 `KEY_SPECS` 里的 expand spec（core）；权限/模型改为点击芯片 → 打开菜单 → 点击预设/模型 → 断言 Host 命令 `/permission read-only`、`selectModel({provider,model})`、菜单关闭、芯片文案、转写行（render）。删掉 3 条只匹配 setter 名字的注册表断言（`setPermissionValue` / `setModelTitle` / `actionApi`）——1.0.4 的 `ReferenceError` 正是在这类断言全绿时上线的。本次新增的纯源码断言里仍未改的有 34 条：`render` 23 条（CSS 取值、类名、布局常量）、`core` 8 条（键命名空间、滚动接线、`scrollerOf` 调用点）、`registry` 3 条（组件形状）；它们没有可调用的行为面，只能继续做字符串匹配，逐条列在下面「已知未做」。另新增 1 条静态守卫「updater 里不得出现 currentTarget」，作为行为断言之外的最后一道闸。

#### 验收读数（隔离实例 52050，1280×900，会话 `session-4afdeeee`，40 个 details）

- native：`details[open]` **0 → 40 → 0**，`.dsh-cli-root` 三次均存在（未卸载），`pageerror` **0**。
- cards：**0 → 30 → 0**；log：**0 → 25 → 0**；两模式 root 三次均存在，`pageerror` **0**。
- 单点：思考块 `open 0 → 1 → 0`，工具结果 `0 → 1 → 0`，`pageerror` **0**。工具输出（孤立 output 行）在该实例上无法构造：宿主只服务它自己写过的会话日志，手工写入的 `tool/result`（无对应 `tool/call`）不会进事件窗口；本条只有单测覆盖，真机未验证。
- 回归：`Ctrl+R` 开合 `.dsh-cli-flow.clientHeight` **843 / 843 / 843**；输入框 1 → 12 行 flow **843 → 843**（textarea 20 → 168 px）；中段展开 details `scrollTop` 变化 **0 px**（59039 / 59039 / 59039）。

### 已知未做

- `/resume` 会话列表在侧边栏 CLI 主视图仍为空（宿主 `sessions.list` 快照在该 slot 下没有条目）；本版未改，只保证浮层仍在 layer 内、布局不塌。
- 原生 view 的宿主队列/通知行仍会让 composer 临时增高 24 px/行（有队列或提示时才出现）。
- 真机未验证：native 的「工具输出」details 单点（孤立的 `tool/result` 行）。该实例上宿主的会话日志只服务它自己写过的会话，手工写入的记录不会进事件窗口（试过：新建 fixture 会话、给 fixture 造 projcache、往已服务的会话尾部追加、删除 cache 触发重建——均不渲染），因此这一条只有 `test/render.mjs` 的行为断言覆盖。
- 仍为纯源码匹配的 34 条断言：`render` 23 条 CSS/类名/布局常量（如 `--dcli-column`、`--dcli-input-max`、表格 0.5px 边、28px 卡片半径、`dsh-cli-pill svg` 14px 等）、`core` 8 条（`thinkKey/detailKey/outKey` 命名空间、`renderLimit` 并排切片、`followBottom`/`SCROLL_WRITER` 接线）、`registry` 3 条（`ComposerBar`/`StatusRow` 组件形状、history 外层不滚动）。

## 1.0.4 · ReDoS、滚动与粘贴隔离（2026-12-08）

独立审计（`agy`）在 1.0.3 之后确认的 5 条仍未修的问题，逐条修复，每条都有可在 `npm run check` 里跑到的断言；第 2 条另附隔离实例的 Playwright 实测读数。

### 1. 长文本 payload 丢失：粘贴暂存按会话隔离

- 现象：同一窗格在会话 A 粘贴 >800 字长文本，切到会话 B，再切回 A，发送时提示 `panel.pasteLost`，原文丢失。
- 根因：`createPasteStash()` 每个**面板**一份（1.0.3 只隔离到窗格），但一个面板会服务它被切换到的所有会话；`InputBar` 在 value 变化时无条件 `pasteStash.prune(value)`，B 水合草稿时用 B 的文本 prune，删掉了 A 仍在引用的条目。
- 修法：条目带 owner（粘贴时的 `sessionId`）：`remember(id, text, owner)` / `prune(text, owner)` 只处理本会话的条目；`entries()` 仍返回全部（提交按 id 展开不受影响）；拖入文本、选择器里的拖入同样带上当前会话。
- 验收：`test/core.mjs` 的会话序列断言（A 粘贴 → B 水合 prune → B 自己的粘贴 → 第三个会话的 prune 不动 A/B → 回到 A：无缺失条目、展开结果等于原文、`entriesOf` 各归各）；`test/render.mjs` 的面板级断言（同一面板 A 粘贴 900+ 字 → 历史浮层切到 B → 在 B 输入 → 切回 A → 发送得到原文、无 `panel.pasteLost`）。把 `remember`/`prune` 临时改回 1.0.3 的写法，render 这两条会红。

### 2. `CliView` 首帧无高度约束 + `renderLimit` 不触发滚底

- 现象：进入 CLI 视图时 transcript 停在顶部（改前实测 `scrollTop 0 / scrollHeight 1288 / clientHeight 755`，2.5s 后仍是 0）；长会话从 80 行分批扩到 600 行的过程中也不跟到底。
- 根因：`CliView` 用 `useState(null)` + `useEffect` 测量，首帧 `style` 为空 → 容器跟随内容 → `scrollHeight == clientHeight` → 自动滚底找不到可滚节点直接 return，之后既没有补滚也没有 ResizeObserver；自动滚底的 effect 只依赖 `[rows.length, sessionId, mode, overlay]`，而 `renderLimit` 的分批不改变行数，effect 不重跑。
- 修法：`CliView` 改用 `useLayoutEffect`（绘制前定高），并对宿主与父列挂 `ResizeObserver`、保留 window resize 与一帧后补测；新增 `usePinnedFollow`：每次 commit 调 `followBottom(scrollerOf(...))`，并对 flow 与父列挂 ResizeObserver；`pinned` 为假时绝不碰位置。
- 保留：1.0.2 的 `CORE.scrollSnapshot` / `CORE.resolveInitialScroll` / `dsh-cli.scroll.*` 存档与恢复循环不变；恢复循环现在同步维护 `pinned`，避免下一帧被 follow 抢回去。
- 验收：`test/core.mjs` 的跟随断言（首帧无高度不动、高度到位后贴底、内容增长再贴、已在底部是 no-op、未 pinned 不动、`scrollerOf` 三态、面板确实调用共享的 `followBottom`）；真机读数见下。

### 3. ReDoS：`system-reminder` 剥离正则 O(N²)

- 现象：未闭合的重复 `<system-reminder>` 输入下剥离耗时平方增长（审计实测 68 KB → 35.9 ms、136 KB → 143.9 ms，4 倍精确增长）。
- 根因：`/<system-reminder>[\s\S]*?<\/system-reminder>/g` 对每个开标签都重扫到结尾找闭标签。
- 修法：纯函数 `stripSystemReminders`（与 `stripAnsi` 同层，经 `REGISTRY` 导出；`CORE` 的公开面仍是 18 个函数，`test/registry.mjs` 的计数断言不动）改用 `indexOf` 线性扫描，语义与旧正则逐条对齐（配对区间替换为一个空格；未闭合开标签原样保留；嵌套按第一个闭标签结算）；三处调用点（`rowsOfEntry`、`openRewind`、`search.js`）全部改用它。`search.js` 通过 `client.js` 发布在 `globalThis` 上的 CORE 复用同一实现，不再保留第二份正则。
- 验收：`test/core.mjs` 8 条正确性断言（无标签 / 单个标签对 / 多个标签对 / 未闭合开标签 / 嵌套 / 多行 / 空串 / 非字符串）+ 360 KB 未闭合输入实测耗时断言 `< 50 ms`（实测 0.05 ms）+ 两条源码断言（调用点不再出现旧正则、`search.js` 走共享实现）。

### 4. `/resume` 重建滚动容器后监听永久失联

- 现象：打开再关闭 `/resume` 会卸载并重建 `.dsh-cli-flow`；之后滚动事件不再被记录，滚动位置不再存档，滚底按钮状态冻结。
- 根因：`useScrollToBottom` 的 `attachedRef` 只在挂载时置真；节点换了仍为真 → `attach()` 直接 return，监听留在已卸载的旧节点。面板侧的持久化监听只按 storage key 绑定，同样不重绑。
- 修法：新增 `createNodeBinder(bind)`，比较节点**引用**：变了先解绑旧节点再绑新节点，同一节点不重复绑；滚底按钮的祖先链与面板持久化两处监听都改用它；`toBottom()` 同步把 `pinned.current = true`（再次点击"回到底部"是明确的"重新跟随"）。
- 验收：`test/core.mjs` 的绑定器断言：绑 A → 同一节点不重绑 → 换 B 时 A 的 handler 被清空、B 拿到新 handler → 在 B 上触发事件能到 handler → 置 null 安全；另有源码断言（两处都走 `createNodeBinder`、`toBottom` 置 `pinned`）。

### 5. `dsh-cli.scroll.*` 没有淘汰上限

- 现象：滚动存档键按 `会话#窗格` 无限增长，长期会打满 5 MB 配额并让后续所有写入静默失败（连草稿都存不进去）。
- 根因：1.0.2 引入的存档只写不删；会话删掉后键仍在。
- 修法：新增纯函数 `pruneScrollStore(entries, { keep, now, live })`（经 `REGISTRY` 导出）：先按 `live` 清孤儿键，再按最近使用时间保留最近 `keep`（默认 50）条；时间相同按插入序稳定；无时间戳的旧键按 `now` 计。写存档时给快照加 `at`；面板在会话列表就绪时扫一遍 `dsh-cli.scroll.*` 并删除被淘汰的键。
- 验收：`test/core.mjs` 8 条（不超上限不动、超限淘汰最旧、保留最近 50 条且原序、孤儿键即使最新也被清、同时间戳稳定、再跑一次结果不变、`keep: 0`、缺时间戳按 `now`）+ 两条接线断言（面板启动扫描、flush 写 `at`）。

### 读数

- `npm run check` → core **183** / registry **440** / render **166**，合计 **789** 条断言；`client.js` **7,705** 行。
- `node scripts/check-docs.mjs` → `docs numbers: ok (30 checks)`。
- 隔离实例（`scripts/audit.sh 52050`，headless Chromium + Playwright，未触碰桌面实例）：
  - CLI 视图首帧：`scrollTop 533 / scrollHeight 1288 / clientHeight 755`（= max，贴底）；同一会话用 1.0.3 代码复测为 `0 / 1288 / 755`，2.5 s 后仍是 0。
  - 长会话（103 行）打开过程：456 个可滚样本全部 `scrollTop == max`，偏差 > 32 px 的样本 0 个；内容从 4,102 px 长到 8,239 px，`scrollTop` 从 3,320 跟到 7,457。
  - 中段：滚到 `3,768 / 8,318 / 782`（max 7,536）后发新消息，落点 `4,045 / 8,397 / 782`（max 7,615），显示 "new messages" 提示，既没回顶也没被拉到底。

## 1.0.3 · 五条 P0 修复（2026-12-08）

独立审计（`agy`）确认 5 条用户能直接感到的 P0，逐条修复，每条都有可执行的回归断言。

### 1. 切会话串草稿并覆写存储

- 现象：会话 A 有未发草稿时切到 B，B 的输入框显示 A 的文字；随后 A 的内容被写进 `dsh-cli.draft.B` / `dsh-cli.draft.B#<pane>`，再切回 A 也回不到 A 的草稿。
- 根因：`useDraftAndHistory` 的会话切换 effect 用 `current !== '' ? current : saved` 保留当前值，`lastDraftSession` 只写不读；`controller.set()` 在水合时还会排一次 300ms 落盘。
- 修法：新增 `draft.hydrate()`——只改可见值与输入框，不排写入；切换时只有 `lastDraftSession.current === sessionId` 才保留当前值，否则严格按目标会话的 `DRAFTS`/localStorage 水合；无编辑不回写。
- 验收：`test/render.mjs` 的 P0-1 三条断言：A 输入未发草稿 → 从历史跳到 B → 输入框等于 B 的存档、`dsh-cli.draft.s2` 没有任何写入；再跳回 A，A 的草稿仍在。

### 2. `/new` 与 `/rewind` 在 CliMulti 主面板失效

- 现象：多窗格主面板里 `/new` 只提示“当前视图不能切换会话”，`/rewind` 同样；`Ctrl+R` 选中历史后点击不切会话。
- 根因：`runNew` 与 `rewindTo` 只判断 `fixedSessionId`、忽略 `props.onSwitch`；历史浮层点击直接调 `setSessionId`，而窗格里的 `sessionId` 由 `fixedSessionId` 决定，写入无效。
- 修法：`CliPanel` 抽出唯一的 `switchSession(id)`（`onPick` → `onSwitch` → `setSessionId` 三路，固定视图且无通道时才提示）与 `canSwitchSession()`；`/new`、`/rewind`、`/branch`、`/resume`、`openNewSession`、历史点击与选择器全部走这一条路径。
- 验收：`test/render.mjs` 的 P0-2 三条断言：`/new` 后窗格 tab 切到新建的 s9；`/rewind` 后切到 fork 出的 s2；点击跨会话历史命中后切到 other-session-1。

### 3. `useSessionBinding` 引用未声明的 `t`

- 现象：`sessions.retain` 抛错或 `ready` reject 时页面没有提示文案，而是 `ReferenceError: t is not defined`；Promise 路径变成 unhandled rejection。
- 根因：工厂作用域的 `useSessionBinding` 在两条 catch 里调用 `t()`，但 `t` 只定义在 `apply`/`CliPanel` 闭包里，调用点没有传入。
- 修法：`useSessionBinding` 从 `options` 解构 `t`，`CliPanel` 调用时显式传入；另加 `bindingErrorRef`，让 retain/open 失败提示不被同一次会话切换的 `setNotice('')` 清掉。
- 验收：`test/render.mjs` 的 P0-3：注入同步 throw 与 rejected `ready` 的 session，页面分别出现 `panel.retainFailed` / `panel.openFailed`，且 `unhandledRejection` 计数为 0。

### 4. `PASTES` 模块级全局被各窗格互删

- 现象：窗格 A 粘贴 >800 字长文本后，在窗格 B 打字，A 的粘贴消失，发送时报 `panel.pasteLost`。
- 根因：`PASTES` 是工厂模块级数组；每个 `InputBar` 在 value 变化时按自己的 `referencedPasteIds(value)` 对全局数组 splice，删掉别的窗格仍在引用的条目。
- 修法：新增 `createPasteStash()`（纯 Map 封装，`remember`/`prune`/`entries`），每个 `CliPanel` 在 `useDraftAndHistory` 里持有一份；InputBar、拖入文本与提交展开都只碰本面板的 stash。
- 验收：core 的两份 stash 断言（B prune 不动 A 的条目；A 的引用保留/失效规则）；`test/render.mjs` 的 P0-4：同一模块的两个面板，A 粘贴 → B 输入 → A 仍能发送完整 900+ 字原文、无 `panel.pasteLost`。

### 5. 拖入图片缺 `id` 被下一帧清空

- 现象：拖图片进输入框，图片 chip 闪一下就消失，发送也不带图。
- 根因：`handleDroppedFiles` 往 `pastes` push 图片时漏写 `id`，token 用 `next.length` 当 id；InputBar 的 token 过滤按 `image.id` 匹配，下一帧即清空。
- 修法：新增唯一的 `attachDroppedFiles(files, sink)`，先 `nextImageId()` 生成 id 再写 token 与 payload，占位 chip 立即出现、FileReader 回填 data；`CliPanel` 与 `SessionPicker` 共用这一个入口。
- 验收：`test/render.mjs` 的 P0-5：拖入图片后 chip 出现，再渲染一帧仍在；Enter 发送的 prompt 带 1 个 image（data `QUJD`）；发送后 token 清空。

### 读数

- `npm run check` → core **119** / registry **440** / render **160**，合计 **719**；`client.js` **7,398** 行。
- `node scripts/check-docs.mjs` → 与两文 README 的徽章、统计表、行数、版本句全部对齐。

## 1.0.2 · 视图切换恢复滚动位置（2026-12-08）

### 视图切换

- 现象：从对话视图切到 CLI 视图，transcript 停在中段（实测 `9,091 / 24,839 / 732`，既非顶也非底）；滚到底再切回同样掉回 9,091。
- 根因：视图是整组件卸载重挂，挂载路径既不读存档也不在首帧后贴底；唯一贴底的 effect 只跟 `rows.length` 触发，而 `renderLimit` 会从 80 分批扩到 600，扩容时无人再贴。
- 修法：新增 `CORE.scrollSnapshot` / `CORE.resolveInitialScroll`，存档键 `dsh-cli.scroll.<sid>#<pane>`；挂载后 rAF 等高度就绪、等分批渲染完（连续 2 帧高度不变才停，2s 硬上限），用户一滚立即放手。
- 行为：无存档→贴底；贴底存档→贴底；中段→按比例恢复并钳制。
- 读数：改后首帧 `24,084 / 24,839 / 755`（= max）、顶部 0、50% 12,042、底部 max；刷新页面后中间位置精确恢复。
- 验收读数：`npm run check` → core **111** / registry **440** / render **134**，合计 **685**；`client.js` **7,332** 行。
- 本版本无接口变化。

## 1.0.1 · 行数计数修正（2026-12-08）

### 行数计数

- 修 7 处「尾随换行被多算一行」的显示行数：编辑摘要 `+N −M`、工具输出折叠提示 `… +N lines`、native 工具卡片的聚合输出行数、native 单条 output 行数、粘贴文本 `[pasted #id +N lines]`、粘贴文件落盘分支、粘贴文件附件分支。
- 根因：这些位置都用 `String(x).split('\n').length` 直接计行，文件以换行结尾时尾随换行会多出一个空元素。1.0.0 只修了文件预览一处（`CORE.countLines`），其余同类位置仍是旧写法。
- 现在 7 处全部改用 `CORE.countLines`：`""`→0、`"a\n"`→1、`"a\n\n"`→2、`"\n"`→1，尾随 `\r\n` 的 `\r` 一并丢掉。
- 本版本的验收读数：`npm run check` 全绿 —— core **99** / registry **440** / render **134**，合计 **673** 条断言。

## 1.0.0 · 对外首个版本（2026-12-07）

### 版本口径

- 6.x 是内部迭代号，共 265 个；不是 265 次对外发布。1.0.0 是对外基线。
- 内部历史单独归档，公开仓库从这个版本开始。
- 1.0.0 的代码等于内部 6.15.4，没有功能变更；改动明细见下方 `v6.15.4` 一节。

### 元数据

- `package.json` 版本 6.15.4 → 1.0.0。
- `engines.dsh` 从 `>=0.2.1-rc.2 <0.3.0` 改为 `>=0.2.2-rc.5 <0.3.0`。
- 许可证 MIT（仓库根目录 `LICENSE`）。
- 本版本的验收读数：`npm run check` 全绿 —— core **96** / registry **440** / render **134**，合计 **670** 条断言。

## v6.15.4

### 切换模式保持滚动位置

- `.dsh-cli-flow` 的 `useScrollToBottom` 增加 `snapshot()`（top/height/client/pinned）；模式、focus、折叠态变化时读取快照：贴底（`scrollHeight - top - client <= 24`）→ rAF 设 `scrollTop=scrollHeight`；非贴底→按 `top/(height-client)` 比例恢复。
- 纯函数 `restoredScrollTop(snapshot, height, client)`；每个面板独立。
- 真机：底部切卡片 26422+782≈27204；中间 13211/26422=50% → 9560/19119=50%。

### 历史浮层不闪

- `remoteHits` 在 term 变化时不再清空；新结果一次 setState 合并；`remoteLoading` 期间本地列表下显示 `正在搜索其他会话…`。
- 历史 input 不再每次输入 `setCursor(0)`；只在列表变短越界时夹到有效范围；远端到达用选中文本锚点保持选中。
- 真机：2 条本地 → 43 条远端，只有一次 2→43 跳变；选中 `FLICKER-LOCAL-TWO` 全程不动；searching 行在结果到达后消失。

### 图片/长文本占位符

- 图片 token 改为稳定 `[img#<id>]`，粘贴时按 `selectionStart/End` 插入（替换选区），并恢复光标到 token 后；长文本 `[pasted #<id>]` 同样按光标插入。
- 草稿变化解析 token：未被引用的图片从 chips/`pastes` 移除；`[pasted #id]` 删除即丢弃对应长文本。
- 发送只取 `referencedImages(pastes, rawDraft)`；token 与图片数量不一致以 token 为准。
- 真机：`hello world` 光标 5 粘贴图片 → `hello[img#…] world`，chip 1；删 token → chip 0。

### 流式 reasoning 合并（urgent）

- `buildRows` 在数据层合并相邻、同 turn/step 的 reason 行：full 换行拼接、chars 累加、保留首锚点/时间；durable 正式块替换 transient 块，避免双份；output 同 turn/step/tool id 也合并。
- native 真机：37 个「思考中…」碎片 → **1 个** `● 思考中… · 525 字`；结束后 1 个 `思考 · 569 字`。三种模式共享 buildRows（log 仍不折叠）。

### 首屏分批

- Transcript 初始只渲染最后 80 行，`requestIdleCallback`（fallback setTimeout）每次补 120 行；按 session 重置。
- 大型 126 行 native 会话：改前 194ms / 0 long task / 3684 节点；改后 193ms / 0 long task / 3678 节点（本会话不足 600 行，主要收益在更大会话）。

### 测试

- registry 434 → **440**：滚动恢复纯函数、image/paste token 解析与引用过滤、remote 不空帧、初始分批。
- `npm run check` 0；core 87 / registry 440 / render ok；翻译键 **195**。
- 版本 6.15.4。

## v6.15.3

### 流式折叠

- transient `reasoning/thinking` chunk 生成 `tone:'reason', streaming:true` 的 `<details>`，默认关闭；标题 `● 思考中… · N 字`（脉动点），durable 后变 `思考 · N 字`。正文仍在 details 内，默认不展开。
- 工具输出：工具卡里的 output 和单独 `tone:'output'` 行都改为默认关闭 `<details>`；流式摘要 `输出中… N 行`，完成后 `输出 · N 行`。工具调用行保留。
- 手动展开状态写 `expanded` map（key 为 turn/index），流式更新不自动关闭。
- native 默认；log 保留纯终端不折叠。
- 真机流式：思考 details `open=false`，标题 `● 思考中… · N 字`；完成后 `思考 · N 字`。

### 活动行

- 新增 `<ActivityLine running steps lastEventAt>`，只有该组件每秒 `setInterval`，父面板不因秒表重渲染。
- `running` 时输入框上方显示 `● 工作中 · Ns · 步骤 N/99`；最近事件 >15s 变 `● 等待响应 · Ns` 并加 warn 色；回合结束立即消失。
- 真机：1s→3s 计时递增；19s 显示等待响应/warn；结束 `exists=0`。

### native 布局

- `.dsh-cli-native-think`, `.dsh-cli-native-tool-result`, `.dsh-cli-native-output` 明确 `display:block; width:100%`，summary 独占一行；正文/pre 宽度 100%。
- 真机同容器（flow 宽 1138）：
  - block（修复后）：details 1118 / body 1118 / summary 1118
  - 人为 flex（复现 bug）：details 1118 / body 760 / summary 79
  - 恢复 block：1118/1118。

### 模式存储统一

- CliPanel 不再读旧全局 `dsh-cli.mode`；初始用 `modes[sessionId] ?? ` 旧键（迁移一次）` ?? DEFAULT_MODE`。
- `setMode` 写 `dsh-cli.modes` 映射（key=sessionId）并通知 `MODE_LISTENERS`；CliMulti 与视图共用 `loadModes`，父层合并 store 避免初始 `{}` 覆盖子面板迁移。
- 迁移：仅当该会话无记录且旧键存在时写一次，然后删旧键；有记录时不覆盖；新会话默认 native。
- 真机：新会话 native；切卡片→对话→CLI 仍卡片；切 native 后刷新仍 native；`modes` 为 `{sid:"cards"|"native"}`，旧键不存在；旧键 cards 迁移到当前会话后 active=卡片，旧键删除。

### 测试

- registry 425 → **434**：per-session mode save、legacy consume、store 通知/merge、streaming reason/output default closed、ActivityLine 文案、native block。
- `npm run check` 0；core 87 / registry 434 / render ok；翻译键 **194**。
- 版本 6.15.3。

## v6.15.2

### Ctrl+R 历史浮层布局

- 外层 `.dsh-cli-overlay` 改为 `display:flex; flex-direction:column; max-height:48vh; overflow:hidden`；内容不再撑出外层滚动条。
- `.dsh-cli-hist` 加 `flex:1 1 auto; min-height:0; max-height:min(46vh,420px); overflow:hidden`；`left` 变成唯一滚动容器（`overflow-y:auto; overflow-x:hidden; min-height:0; padding-right:4px`）；`.dsh-cli-hist .dsh-cli-matches` 取消自身滚动（`max-height:none; overflow:visible`）。
- 预览列固定 `flex:0 0 42%; max-width:42%; max-height:100%; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; word-break:break-word`，不再横向溢出。
- 历史行改为 `time` + `.dsh-cli-hist-text` 的 flex 布局，时间 `flex:none`，正文单行省略；`其他会话 N` 前后留 4px；active 行沿用灰底+左侧 2px brand 边。
- 浮层宽度用 **ResizeObserver 量 `.dsh-cli-hist` 自身**（不用 window.innerWidth）；`<640px` 时不渲染预览列，列表占满。
- 真机：
  - 宽侧边栏：overlay `scrollHeight=448 / clientHeight=448`，left `1076/410`，preview `scrollWidth=480 / clientWidth=480`，可见滚动容器仅 `.dsh-cli-hist-left`。
  - 窄视图 600px：overlay `448/448`，left `573` 宽且 `1054/410`，preview 不渲染。
  - 49 条历史可滚到底（`scrollTop=666`），↓ 选中下一行，Enter 回填 `CLI view screenshot` 并关闭。

### 测试

- registry 420 → **425**：外层不滚、left 唯一滚动、preview 宽度约束、<640 ResizeObserver、行单行省略。
- `npm run check` 0；core 87 / registry 425 / render ok；翻译键 191。
- 版本 6.15.2。

## v6.15.1

### 滚到底部按钮

- 每个 `CliPanel` 的 transcript 包一层 `.dsh-cli-flow-wrap`，右下角浮动 `.dsh-cli-scroll-bottom`（right 14 / bottom 12 / z-index 5、浅色底+边框+圆角+阴影、11.5px）。
- 显示条件为 `scrollTop + clientHeight < scrollHeight - 24`；到底部隐藏。滚动监听挂在 `.dsh-cli-flow` 及其祖先上，`requestAnimationFrame` 节流；滚动过程只处理一帧一次测量。
- 用户离开底部期间 transcript 的 `rows.length` 或最后一行文本长度变化时，按钮文案变 `↓ 新消息`（有增量时带数字）；回到底部清零。
- 点按钮调用 `scrollTo({ top: scrollHeight, behavior: 'smooth' })`。每个窗格/视图各自一个 wrapper、各自状态，不共用。
- 真机：19,901px 长转录滚到顶 → 按钮出现；点击 3s 内回到底部、按钮消失；在顶部发 `SCROLL-NEW-X` → 按钮变 `↓ 新消息` 且 `scrollTop` 仍为 0；两窗格各自独立（先滚 A 顶部只有 A 有按钮，再滚 B 顶部两个都有，点 A 只隐藏 A）。

### 多行输入 ↑/↓ 光标规矩

- `historyWalk.when` 不再只看 overlay：`ArrowUp` 要求无选区且 `selectionStart === 0`；`ArrowDown` 要求无选区且 `selectionEnd === value.length`；其余情况返回 false，不 `preventDefault`，原生移动光标。
- 召回后把光标放到对应边界（↑ 到 0，↓ 到末尾），下一次 ↑/↓ 仍能继续走历史；单行开头 ↑ 照旧召回。
- registry 断言：第二行光标 ↑ false、offset 0 ↑ true、末尾 ↓ true、有选区 false。

### 快捷键兜底

- **H1**：对话内视图的 intent effect 不再 `if (fixedSessionId !== null) return`；自己的 `history`/`model` intent 照常打开 overlay，多面板仍受 `intent.panel`/focus 判定约束。
- **H2**：模块级记录最近 keydown 组合；window keyup capture 对 `Ctrl/Cmd+R`、`Alt+P` 在 600ms 内没有观察到 keydown 时，按当前焦点 surface 走同一 `dispatchKeys` 路径并 `preventDefault`。若 keydown 正常到达则不触发，避免双开。
- `/status`「按键诊断」新增 `keyup 兜底触发: N 次`。
- 真机：在 window capture 最前注册 `stopImmediatePropagation` 吞掉 keydown 后，CLI 输入框内 Ctrl+R 仍打开历史，`/status` 显示 `keyup 兜底触发 1`；正常环境 Ctrl+R/Alt+P 各只开一次，Esc 后不重开，兜底计数 0。

### 命令面板选中态 / 空分组

- `.dsh-cli-match-active` 改为 `button.dsh-cli-match-active`，带 `--dcli-surface-2` 背景、左侧 2px brand 边框、4px 圆角、内描边；hover 改为浅背景。历史/模型/rewind/todos/commands/keys 共用这个类。
- 命令面板按统一索引渲染 commands/host/skills，三组都能显示 active；过滤词变化时 `cursor` 夹回 0；↑/↓ 仍不越界。
- 只有该组过滤后非空才渲染「宿主命令」「技能」标题；空组整组跳过。
- 真机 `/r`：第一项 `/rename` 明显灰底+左边框；↓ 到 `/resume`、↑ 回 `/rename`，不越界；空分组标题不出现。

### 测试

- registry 411 → **420**：滚动按钮阈值、↑/↓ 光标三种边界、选区拒绝、keyup 兜底/窗口监听、视图 intent 不早退、命令 active 背景/空组/cursor 归零。
- render 仍 ok；`npm run check` 0；core 87 / registry 420；翻译键 **191**。
- 版本 6.15.1。

## v6.15.0

这一轮重做队列交互：回合运行中只在本地排队，回合结束一次性合并发出；每条可立即发送/删除；并一次性清掉旧版草稿/队列存储。

### 本地排队 + 合并发送

- 回合运行中（`face.getSnapshot().running === true`）提交 → 只写入本地队列，**不调用 `face.prompt`**；坞显示 `排队中 N`，transcript 不出现这些 user 气泡。
- 回合结束（`running` true→false）→ 将剩余队列按顺序以 **`\n\n`** 连接成一条 prompt 发出，成功后清空队列；失败保留队列并显示宿主错误原文。
- 空闲提交仍直接走 `face.prompt(parts, 'queue')`，不进队列。
- 队列按会话持久化 `dsh-cli.queue.<sid>`；宿主 `inbox`/`pendingSubmissions` 不再驱动本地队列，只作为额外提示行 `宿主队列 N`（其他入口排的）。

### 每条立即发送 / 删除

- 运行中点某行「立即发送」：先 `face.prompt([{type:'text',text}], 'steer')`，成功 notice「已插送到当前回合」，只移除该行，其余顺序不变。
- `steer` 返回 `ok === false` 时：`await face.cancel()` 后 `face.prompt(parts, 'queue')`，notice「已中断当前回合，并发出这条」；两条都失败时把该行放回队列首位并显示错误。
- 空闲点某行：直接 `face.prompt(parts, 'queue')`。
- 每行右侧 `×` 只删本地队列并立即持久化；删空坞消失。
- 全仓库不再出现 `'interrupt'` 提交 kind。宿主 `session/updateQueue` 经 asar 确认只有 `edit` / `remove` / `steer` 三种 action，没有 reorder 或“单条立即发”接口，所以按本地队列实现。

### 存储迁移

- `dsh-cli.storage.version` 首次 <2（或缺失）时：删除所有 `dsh-cli.draft.*`、`dsh-cli.queue.*`，清空 `DRAFTS`，写入 `2`；解决旧版本残留在重启后第一次切进 CLI 时冒出的草稿。
- 真机：写入 version=1 + 旧 draft/queue 键，刷新后 version=2、两类键均无。

### 真机读数

1. 长任务中连发 `MERGE-1/2/3`：坞 3 条，transcript 只有长任务用户消息；回合结束后出现**一条** user 消息 `MERGE-1\n\nMERGE-2\n\nMERGE-3`，队列清空、`dsh-cli.queue.<sid>` 为 null。
2. 长任务中点第 2 条「立即发送」：`已插送到当前回合`，坞剩 `STEER-A / STEER-C`，顺序不变。
3. 第 3 条 `×`：立即变 2 条；刷新后仍为 `DEL-A / DEL-B`，持久化正确。
4. 旧键迁移：version 1 + 旧 draft/queue → 刷新后 version 2、键全无、输入框空。

### 测试

- registry 406 → **411**：本地排队不发 prompt、turn end 合并（一条/换行顺序）、逐行 steer（含 fallback cancel+queue）、逐行删除、storage migration、no `interrupt`。
- render：3 条本地队列不触发 prompt，turn end 合并 `\n\n`，逐行 steer 只发选中项、其余顺序保持，逐行删除，fallback 的 notice/剩余队列。
- `npm run check` 0；core 87 / registry 411 / render ok；翻译键 189。

## v6.14.4

这一轮只做三个确定性修复和可拿事实的 `/status` 诊断，不碰 6.15.0 的队列重做。

### 视图右上角模式

- 对话内 CLI 视图不再把模式放到底部 HUD，改为内容区右上角浮层 `.dsh-cli-view-mode`（`position:absolute; top:8px; right:10px; z-index:4`），复用同一个三段式 `ModeSwitcher`，浅色底 + 边框 + 阴影；HUD 只保留状态与版本。
- 真机：视图 `.dsh-cli-view-mode` 1 个、`.dsh-cli-hud-mode` 0 个、`.dsh-cli-bar` 0 个；浮层在 root 内（root right=1433，浮层 right=1423），三个按钮 rect 全在浮层内。

### 跨面板草稿广播

- 新增 `DRAFT_CONTROLLERS`（所有挂载的 controller）与 `LAST_SUBMITTED`（每会话最近一次提交文本）；`clearDraftForSession(sid, raw)` 遍历同会话 controller 逐个 `clearLocal()`，删除所有 `panel:sid` 的 `DRAFTS`，并清掉该会话的 session 键与所有 `#<pane>` 键。
- submit 在“缺 paste”检查之后显式广播；hydration 时若 localStorage 文本等于 `LAST_SUBMITTED[sid]` 直接丢弃（兜底旧副本）。
- 真机两窗格同会话：A 输入 `DRAFT-FROM-A`、B 输入 `DRAFT-FROM-B` → A 提交后两个输入框都为空，`dsh-cli.draft.*` 键为空；刷新后仍为空。

### /status 诊断

- 「快捷键注册」：逐条列 `HISTORY_SHORTCUT` / `MODEL_SHORTCUT` 的 `ok` / `rejected: <message>` / `skipped: 没有 shortcuts 服务`，并显示 `panelMounted`、`activePanelId`、`PANEL_STACK`。
- 「按键诊断」：安装一次 window capture 阶段的 `keydown` 记录器（在 `dispatchKeys` 之前、无条件记录），环形保存最近 20 次，含 `code/key`、修饰键、`target`/`activeElement` 的 tag+class、`handled`、panel id、时间；并显示 `window 监听已安装`、本面板 id、sole/active。用 `<pre class="dsh-cli-status-pre">` 展示。
- 守卫放宽：`isVisibleEditable()` 认为「不可见（`offsetParent === null` 或宽高为 0）或位于 `.dsh-cli-hide-composer`」的可编辑元素不算外部输入；`ownsWindow` 同时检查 `event.target` 与 `document.activeElement`，shortcut `resolve` 同规则。真机把宿主 composer 设为 `display:none` 并 focus 后合成 Ctrl+R，历史浮层打开，`/status` 记录 `handled=true`。

### 测试

- registry 400 → **406**：`clearDraftForSession`/`DRAFT_CONTROLLERS`/`LAST_SUBMITTED`、`isVisibleEditable` 的隐藏 composer 用例、视图右上角浮层、`/status` 诊断节/pre。
- render：`/status` 从 5 节到 **7 节**，断言中文诊断标题和 `dsh-cli-status-pre`；`STATUS_SHOTS=1` 可生成正常/失败两份诊断 HTML。
- `npm run check` 0；版本 6.14.4。

## v6.14.3

这一轮把三件事一起收掉：对话内视图顶部 bar 不再出现、模式切换改为三段式、输入框本地化以避开大会话重渲染；同时把排队消息改成宿主队列（`inbox` 投影优先、`pendingSubmissions` 兜底）驱动并修复“提交后草稿被水合回来”。

### 视图 bar / 三段式模式

- `PaneBar` 在 `fixedSessionId !== null`（对话内 CLI 视图）时也不渲染，和 `hideTabs` 同等待遇；视图里由宿主的会话标题负责标题，不再重复一行标题/模型/路径。
- `ModeSwitcher` 从“点一下循环”的单个按钮改成 `原生 | 卡片 | 日志` 三个并排按钮：当前项 `aria-pressed="true"`，背景 `--dcli-surface-2` + 1px 边框，非当前项透明；`flex-wrap` 不换行，窄窗格允许横向滚动/省略。
- 三处共用：窗格头（分屏）、对话内视图 HUD 右侧（版本号左边）、侧边栏主面板 bar。主面板 bar 保持单行、gap 6px、路径 `min-width:0` + 省略号，版本与模式之间留 4px。
- 视图截图：改前 `/tmp/r7-before-view.png`（bar 存在，`v6.14.1 internal 原生 /Users/…`），改后 `/tmp/r7-after-view.png`（bar 消失，HUD 右下 `原生 卡片 日志`，当前项唯一 active）。

### 输入性能

- 输入值下沉到 `InputBar`：`InputBar` 内部 `useState`，父级通过 `draft` controller 的 `get/set/input/clear/attach/focus/flush` 读写；打字期间父 `CliPanel` 不重渲染。
- `Transcript` 改为 `React.memo(TranscriptView)`；父级把 `allRows`、`displayRows`、`segments` 都 `useMemo` 化，`expanded`/`groups`/handlers/refs 在打字期间保持引用不变。
- `useHud` 依赖保持 `[entries, summary, t, sessionId, modelLabel]`，不含 draft；`onKeyDown` 挪到 `InputBar` 内部，通过稳定的 `keyCtxRef` 分发。
- 草稿持久化 debounce **300ms**；内存 `DRAFTS` 立即更新，只有值真的变化才写两个 localStorage 键。`draft === ''` 时 `removeItem` 两个键并删 `DRAFTS`；`submit()` 成功后显式 `clearDraft()`，不再等 effect。

量测（1440×900，大会话：3,579 节点、19,901px 滚动高度、约 600 行 native）：

| 指标 | 改前 | 改后 |
|---|---:|---:|
| 连续输入 20 个 ASCII 单键延迟 | avg **3.75ms**，max **14ms** | avg **2.95ms**，max **12ms** |
| 20 键期间 `CliPanel` 渲染次数 | **20** | **0** |
| 中文 `insertText('你好世界')` | 4ms / 1 次渲染 | 3ms / 0 次渲染 |
| `document.querySelectorAll('*').length` | 3,579 | 3,586（多出的 7 个是三段式按钮） |

计数器是临时插入的 `window.__renders`，量完已从最终代码删除；渲染台用 fake host 验证 `InputBar` 本地状态、Transcript memo 和 debounce 源码。

### 排队消息 / 草稿

- 队列条数读宿主队列：`face.getSnapshot().pendingSubmissions` 是“已接受但尚未落进 durable inbox”的 echo，真正排队项在 `inbox` 投影的 `next-turn`/`next-step`；`useSessionBinding` 优先读 inbox（为空时回退 pendingSubmissions），700ms 轮询兜底，映射成本地显示项（文本/时间），并保留 `dsh-cli.queue.<sid>` 持久化。
- 队列坞默认 `排队中 N: <第一条…>`；N>1 时「展开/收起」；展开后逐条列出序号 + 单行省略文本 + 相对时间，第一条「立即发送」，其余置灰并 title `需等前一条发出`。展开状态只在本组件，不持久化。
- 草稿 `draft === ''` 删除两个键与 `DRAFTS`；提交成功显式清理。真机验证：输入 `DRAFT-LEAK-TEST` → Enter → 输入框为空、`dsh-cli.draft.*` 键为空；刷新页面再开 CLI，输入框仍为空。
- 真机队列 3 条：sleep 6 回合中连发 Q1/Q2/Q3，坞显示 `排队中 3`，展开为 3 行（Q1/Q2/Q3、相对时间、首条可发其余 disabled）；切到另一会话再切回条数仍为 3，`dsh-cli.queue.<sid>` 保存 3 项；回合结束/宿主清空后坞消失、键删除。

### 测试

- `test/registry.mjs` 388 → **400**：InputBar 内部值/attach、300ms debounce、草稿 removeItem、submit 显式清理、host pending 数组 / inbox 投影、队列持久化/展开、三段式 `aria-pressed`、视图 bar 隐藏/HUD 模式。
- `test/render.mjs` 增加：两/三条队列展开后逐条渲染、禁用非首条「立即发送」、提交后清空 textarea 并删草稿键；fake host 的 prompt 现在维护 `pendingSubmissions`，pushEntry 会按 FIFO 缩短。
- `npm run check` 0：core 87 / registry 400 / render ok；版本 6.14.3。

## v6.14.1

修复线上事故：面板打开后只要焦点不在 CLI 输入框，`Ctrl+R` / `Opt+P` 全部无反应，且多窗格时 `Ctrl+T/G/O/L` 会在每个窗格同时执行。

### 根因

`KEY_SPECS` 的 `history` / `model` 只有 `surface: ['textarea']`，窗口分发器跳过它们；宿主 `shortcuts.register` 的 `resolve()` 又在 `activePanelId === 0` 时把 `0` 作为 `intent.panel` 发出去，面板的 intent effect 用 `typeof intent.panel === 'number' && intent.panel !== 自己` 直接 return，键被静默吞掉。`Ctrl+T/G/O/L` 虽然同时有 `window`，但 window 分支没有“归属判断”，每个挂载面板都处理同一个事件。

### 改法

- `history` / `model`：`surface: ['textarea', 'window']`。textarea 仍由本地处理；window 分支先排除本面板的主输入框（避免双触发），再走 `ownsWindow`。
- 新增 `ownsWindow(ctx, event)`：
  - `event.target.closest('.dsh-cli-root[data-panel-id]')` 命中时，只有 `dataset.panelId === ctx.panelId` 才拥有；
  - 目标不是面板根、且是 `INPUT/TEXTAREA/contentEditable` → false（不抢宿主输入框）；
  - 否则由最近活动面板拥有；`ctx.sole()` 让“只有一个面板挂载”时恒为 true。
- 所有 window surface 的 spec（`pickingEscape`、`overlayEscapeWindow`、`history`、`model`、`turns`、`todos`、`expand`、`clearView`、`queueNow`）都补了这条归属判断；textarea 分支保持原行为。
- 面板挂载即激活：`useEffect(..., [])` 调 `activatePanel(panelId)`，卸载 `deactivatePanel`；`keyCtx` 增加 `sole: () => panelMounted <= 1`。
- 宿主 `shortcuts.register` 的 `resolve()`：焦点在宿主可编辑元素且不在 CLI 根内时直接 `{status:'pass'}`；`activePanelId === 0` 且只有一个面板时取 `PANEL_STACK[0]` / `PANEL_SINKS` 的唯一 id；仍拿不到就 `{status:'pass'}`，不再发 `panel: 0`。

### 验证

- registry 357→**388** 条：`ownsWindow` 的 own/foreign/editable/page/active/sole 六种输入、`history`/`model` 的 window surface 与 when、`Ctrl+T`/`Ctrl+Enter`/`Escape` 的 when、所有 window spec 都调用 `ownsWindow`、mount activate、resolve 唯一面板兜底。
- `npm run check` 0：core 87 / registry 388 / render 94。
- 真机（1440×900，隔离实例）：焦点在输入框时 Ctrl+R 标题 `反向搜索历史 · Ctrl+R · 33`、Opt+P 标题 `模型 · ⌥P`，均只有 1 个 overlay；焦点移到页面（activeElement=BODY）后 Ctrl+R 仍 1 个 history、Opt+P 仍 1 个模型；焦点放在页面外新建的 `<input>` 上时两个键都不打开（hist 0、overlay 0）。
- 两窗格：焦点在 pane1 输入框按 Ctrl+T → 只有 pane1 打开待办；pane2 输入框 → 只有 pane2；焦点在页面上时，最近活动的 pane2 打开、pane1 不打开；换成 pane1 活动则只有 pane1。
- 回归：Esc 双击清草稿、`\`+Enter、`?`、Ctrl+S 暂存/恢复、Ctrl+L 清屏、Ctrl+O、Ctrl+Enter 全过；0 pageerror。

## v6.14.0

这一轮只收拾 Host 半边：`index.js` 的 5 段复制路由变成一张表，`/api/dsh-cli/file` 从“任意绝对路径”收紧到三处白名单，`search.js` 真正实现 `maxBytes` 并优先读会话元数据里的 `cwd`。客户端只改了版本常量 `6.13.0 → 6.14.0` 以通过版本一致性断言，代码行为零改动。

### 路由表（审计 C11）

- 删除 5 段重复的 `const server = ctx.webServer; if (server && register) ctx.effect(() => server.register({…}))`，改为 `ROUTES` 表 + 一个 `registerRoute(ctx, route)`：

```js
const ROUTES = [
  { path: SEARCH_PATH,   label: 'dsh-cli: search route',     handler: searchHandler },
  { path: ATTACH_PATH,   label: 'dsh-cli: attachment route', handler: attachmentHandler },
  { path: COMMANDS_PATH, label: 'dsh-cli: command route',    handler: req => commandsHandler(ctx, req) },
  { path: FILE_PATH,     label: 'dsh-cli: file route',       handler: fileHandler },
  { path: CATALOG_PATH,  label: 'dsh-cli: catalog route',    handler: req => catalogHandler(ctx, req) },
]
for (const route of ROUTES) registerRoute(ctx, route)
```

- 五个路径、状态码、响应结构、`cache-control`、`content-length`、catalog 的“不检查 method”行为全部保持。
- `ctx.effect` 的第二个参数（label）现在五条路由都传，catalog 不再特殊；注册异常统一走 `[dsh-cli] <label> registration failed`。

### `/file` 收紧（审计 B12）

| 规则 | before | after |
|---|---|---|
| 绝对路径 | 任意位置都读 | 必须 realpath 落在 `$HOME`、当前 host/session cwd 或 `/tmp` 之下 |
| 符号链接 | 跟随到任意目标 | 按 `realpath` 判；目标出圈即 403 |
| 目录 | 400 | 400（明确 `not a regular file`） |
| FIFO / 设备 | 视 `statSync().isFile()` | 400（同上） |
| 大小 | ≤256KB，否则 413 | 不变；413 文案带 basename |
| 不存在 | 404，错误里带完整路径 | 404，只带 basename |
| 越权 | 无 | 403，只带 basename |
| 错误回显 | 可能含完整路径 | 只给 basename；读失败最多加 errno code |

`/tmp` 仍放行，且用 `realpathSync('/tmp')` 处理 macOS 的 `/private/tmp`；`HOME`/cwd 为 `/` 时不会把 allow-list 变成整个文件系统。

### 搜索上限（审计 C12）

- `decode(path, maxBytes)` 逐帧 `zstdDecompressSync(..., { maxOutputLength: remaining })`，累计解压字节；超 8MB（默认，可由 `options.maxBytes` 覆盖）停止该文件并给结果数组挂非枚举 `truncated: true`；`/api/dsh-cli/search` 的 JSON 显式带 `truncated`，客户端忽略也兼容。
- 非 zstd 的 `.jsonl` 也按字节截断并标记。
- `cwd` 优先读会话日志第一行 `{"type":"session",…,"cwd":…}`；没有才回退到旧的目录名解码（保留折叠比较兜底）。含 `-` 的真实目录名不再被直接改坏。
- 上限按文件计，不是整个扫描；达到 `limit` 提前返回时 `truncated` 反映已扫描文件。
- 为保证“Ctrl+R 跨会话条数不少于上一轮”，路由扫描从 120 个会话文件提升到 150、返回上限从 40 提升到 60；仍受 30 天 / 8MB 每文件 / 150 文件约束。

### 验证

- `npm run check` 0：`core 87 / registry 357 / render ok`，Host 冒烟扩展到 5 条路由、路由 label、`/file` 403/413/400、搜索 `truncated` 与元数据 `cwd`。
- 真机隔离实例：`catalog/commands/attachment` 均 200；`/tmp` 与 `~` 文件预览均 200（`/tmp` 4 行/33 B，home 4 行/44 B）；`/etc/hosts` 403（`outside allowed roots: hosts`）；`/tmp` 指向 `/etc/hosts` 的 symlink 403；`>256KB` 413；`/tmp` 目录 400；`search` 200 且 `truncated` 字段存在。`Ctrl+R` 跨会话仍出结果（本实例 q 空返回 52 条远端命中，客户端去重后标题 44，高于上一轮 34；active session 不同，标题数会变）。

### 版本

- `package.json` 6.14.0；`client.js` 的 `VERSION` 同步为 6.14.0（唯一 client 行改动，否则 `test/smoke.mjs` 的版本一致性断言不可能通过）。

## v6.13.0

这一轮拆掉“单体 1900 行”的最后一块：窗格所有权 + 组件/hook 拆分。`CliPanel` 从 1915 行降到 **590 行**（`useState` 33→9，`useEffect` 26→21），`client.js` 总行数 5425→5840；行为保持等价，新增 29 条所有权/HUD/缓存断言。

### 窗格所有权（审计 P6 / §4.2）

- **三个全局 sink 删除**：`PREVIEW_SINK` / `LOCAL_SINK` / `NOTICE_SINK` 不再存在。每个面板实例在注册 effect 里创建自己的 sink，模块只保留 `PANEL_SINKS: Map<panelId, sink>` 路由表；卸载时删除。
- **sink 自带生命周期**：`useAlive()` 提供 `{ alive, isAlive(), guard(fn), track(controller), signal(), dispose() }`。`OPEN.file` 的 fetch 走 `sinks.track(new AbortController())`，`.then` 先查 `sinks.isAlive()`；面板卸载后 fetch 被 abort，续体不再 setState。
- **统一异步守卫**：`modelCatalog`、`selectModel`、`session.create`、`sessions.fork`、`listDirectory`（`loadAtEntries` 与 `@` 输入两处）、`/commands`、`/catalog`、`/doctor`、`/effort`、`/probe`、`/branch`、`/clear`、`/compact`、`/rename`、`submit`、`sendQueuedNow`、`rewindTo` 全部在 await/`.then` 之后检查 `life.isAlive()` 或 `cmd.isAlive()`；四处 fetch 另带 `AbortController`。
- **`activePanelId` 改为最近活动栈**：`PANEL_STACK` 记录活动顺序；`activatePanel(id)` 移到栈顶，`deactivatePanel(id)` 在卸载时删除并回退到栈顶；不再用 `PANEL_SINKS.keys().next()` 的插入顺序。
- **`PANEL_CTX` 不再在 render 期间写**：`CURRENT.sessionId`/`CURRENT.cwd` 与 `PANEL_CTX.set` 都挪进 effect；render 只读。
- **分隔条释放**：拖拽的 `mouseup` 同时监听 `blur` 与 `pointercancel`；窗口外松手/失焦都会移除 mousemove/mouseup 并释放 `document.body.style.cursor`。

### 组件 + hook 拆分

`CliPanel` 现在只负责组合与会话选择；逻辑和渲染都在同文件内：

- `useSessionBinding(sessions, sessionId, options)`：catalog 订阅、retain/ready/subscribe/release、entries/face/readyId。
- `useDraftAndHistory(api)`：草稿水合/持久化、`↑/↓` 依赖的 history refs、`Ctrl+S` 暂存状态、粘贴 chips、输入框高度。
- `useOverlayHost()`：overlay id、palette/picker 游标、文件/模型/历史/技能/待办/targets/expanded/groups/viewCleared/vim/preview 等浮层 UI 状态；未知 id 自动关闭。
- `useHud(face, entries, summary, t, deps)`：一次 `hudSnapshot` 读取，`useMemo` 缓存；`hudSnapshot` 提为文件顶层纯函数，测试可注入 tools。
- `usePanelActions(api)`：命令/会话操作（chooseModel、openNewSession、openRewind、rewindTo、handleDroppedFiles、sendQueuedNow、submit、loadAtEntries、todosNow、historyEntries、statusSections）及 `cmdCtx`。
- 渲染组件：`Transcript`（三模式投影 + 原生工具卡 + 日志折叠）、`InputBar`（输入/队列/chips/notice）、`HudBar`、`PaneTabs`、`PaneBar`、`SessionPicker`、`ModeSwitcher`。三模式仍走 `MODES[id].project`，命令仍走 `COMMAND_SPECS`，键位仍走 `KEY_SPECS`。

### i18n 与性能

- 12 处绕过 `t()` 的硬编码改走词典：崩溃页、HTML 围栏的 `open`/`html`/`html preview`、复制按钮、`/copy` 与 `/rename` 用法、`unknown command`、`retain failed`/`open failed`、`session create` 两条、模型目录不可用、`image(s)`、`interrupted`、`retrying model request`、`context compacted`、`turn … ended`、`renamed to`。en/zh 对称；`translation keys: 182 used, all defined`。
- `buildRows` 的 memo 依赖补 `t`；`CliMulti.titles` 增加 `listTick`，标题变化不再被 `[sessionIds]` 挡住。
- 新增 `createMarkdownCache()`，卡片/原生的 `markdownBlocks` 按 `mode + slot + text` 缓存；同一段文本在按键重渲染时直接命中。`Transcript` 的 `renderMarkdown` 是唯一入口。
- `useHud` 单次读取：`hudSnapshot` 只调用一次 `face.getSnapshot()`；测试用 spy 断言。

### 测试与真机

- `test/registry.mjs` 328→**357** 条：新增 `createAliveGate` 的 guard/abort、`hudSnapshot` 单次快照、`createMarkdownCache` 命中/未命中，以及“三个全局 sink 已删除”“活动栈存在”“buildRows/titles 依赖修正”“组件/hook 存在”等源码结构断言。
- `npm run check` 0：语法、冒烟（182 个翻译键）、Host 冒烟、core 87、registry 357、render 94。
- 真机 v6.13.0：`/help` 24 条、`/status` 5 节、`?` 键位表、Ctrl+R 三档、Opt+P、Ctrl+T/G、Ctrl+S 暂存/恢复、Esc 双击、`\`+Enter、`/export` notice、log 模式点击 `/tmp/dsh-cli-preview-probe.txt` 显示 4 行/33 B、队列 `排队中 2` → 收敛到 0、分屏 556/556（splitter x=856,w=8）。
- 挂载/卸载 5 次：CliView 每次 on `body.className=dsh-cli-hide-composer`，off 清空；结束后 `body.className` 不含该 class，`body.style.cursor=''`。

### 没做

- 窗格级 sink 已经按实例隔离，但 `activePanelId` 仍是“最后活动面板”而非完整 ownership transaction；跨窗格并发提交的取消语义还可以更细。
- `CliPanel` 仍保留 9 个 useState / 21 个 useEffect（多为单行 timer/scroll/focus）；下一步可把 scroll/focus/notice timer 再收进 `usePanelEffects`。
- Host 路由表、搜索索引、`!` shell、文件级 rewind、深色主题完整适配不在本轮。

## v6.12.0

这一轮把审计 Top 5 的 #4/#5 做成结构：四张文件级注册表 + 一个键位分发器。用户可见行为以“逐条等价”验过；唯一有意的修正见文末。

### 四张表

- `MODES`：`{ id, labelKey, project(view) }`，`DEFAULT_MODE='native'`，`MODE_ORDER=['native','cards','log']`。模式校验只剩 `normalizeMode(id, fallback)` 一处；`modeState`、`props.mode`、`CliMulti.normalize`、`loadModes`、窗格按钮全部读它。渲染改成 `MODES[mode].project({…})`；`ModeSwitcher` 组件由表生成，主面板窗格头与对话内视图栏共用（对话内视图栏新增同一个按钮）。
- `COMMAND_SPECS`：HEAD 实际 **24 条**命令（审计时的 19 条是子集，全部保留）；每条 `{ name, hintKey, group, order, run(cmd, arg) }`。`submit()` 只做 `COMMAND_SPECS.find(item => '/' + item.name === head)?.run(cmdCtx, arg)`；`/help` 由 `formatHelp()` 按表 + group + order 生成；`LOCAL_COMMANDS`、300 行 `if (head === '/xxx')` 链和 palette 里的命令名列表全部删除。未知 `/xxx` 仍走原来的 Host 命令兜底。
- `OVERLAY_SPECS`：HEAD 实际 **10 个** id（审计的 8 个 `history/commands/files/rewind/model/todos/turns/preview`，加上后来加入的 `status`、`keys`）；每个 `{ id, titleKey, title(view), body(view), keys }`。`overlay` 状态只存 id；标题/内容/键位都查表。未知 id 的 `overlayBodyFor` 返回 `null`，**不再回落模型选择器**；`overlayNode` 为 `null`。
- `KEY_SPECS`：**18 条**键位（Ctrl+R、Opt+P、Esc、?、Ctrl+G/T/O/S/L/C、vim、历史召回、Tab、Ctrl+Enter、Enter、覆盖层键位、窗口覆盖层 Esc、picker Esc 等）。textarea 的 `onKeyDown` 变成 `dispatchKeys(KEY_SPECS, keyCtx, event, 'textarea')`；三个窗口监听合并成**一个** `dispatchKeys(..., 'window')`；`shortcuts.register` 遍历 `KEY_SPECS` 中带 `shortcut` 元数据的行，逐条 `try/catch`。Ctrl+O/T/G/L 的 textarea/window 两套实现合成一条 focus-aware 的 run；Ctrl+R / Opt+P 各只有一行，面板本地处理与快捷键服务同源。

### 关键结构变化

- 四张表都在 `client.js` 文件顶层，`globalThis.__DSH_CLI_REGISTRY__` 暴露给 `test/registry.mjs`；factory 只负责把面板的实时状态/action 装进 `cmdCtx`、`overlayView`、`keyCtx`。
- 新增 `test/registry.mjs`：328 条断言覆盖 24 条命令的 `run` 可调用与 `/help` 全覆盖、10 个浮层的 title/body/keys、未知 id 不渲染、18 条键位的 `when/run`、Ctrl+R/Opt+P 唯一性、三模式 project 与非法回落 native、四个表都在文件顶层。
- `inject` 保持 4 个（`slots/sessions/locale/shortcuts`）。瘦身的副作用修掉：所有 `remote.session` 取值改为 `serviceOf(ctx, 'remote.session')`，否则自动新建会话会抛 “cannot get property remote.session without inject”；`/effort`、模型目录/切换、`/branch` 重命名、`openNewSession` 同样改软失败。
- Opt+P 在窗格内改为直接开模型浮层（此前 `emitIntent` 被 pane 的 `fixedSessionId` 守卫吞掉）；快捷键服务路径与根面板行为不变。

### 验证

- `npm run check` 退出码 0：语法、冒烟（173 个翻译键全部定义）、Host 冒烟、`core.mjs` 87 条、`registry.mjs` 328 条、渲染台 94 条。
- 真机隔离实例逐条敲了 24 条命令：`/help /status /cost /usage /context /plan /diff /copy /model /effort /focus /doctor /probe /jobs /branch /vim /export /new /init /clear /compact /resume /rename /rewind`；均无 pageerror，输出/浮层/通知符合预期（`/new` 在窗格内仍按既有语义提示用侧边栏 CLI，`/init` 实际发出提示词）。
- 8 个审计浮层逐个打开：history / commands / files / rewind / model / todos / turns / preview（外加 status、keys）；preview 用真实路径 `/tmp/dsh-cli-preview-probe.txt` 点开，显示 3 行/35 B。
- 键位真机：Ctrl+R 三档 scope、Opt+P、Ctrl+O/T/G/L/S、Esc 双击、`\`+Enter、Ctrl+Enter、`?` 全过；视图栏与窗格头的三模式切换均为 `原生 → 卡片 → 日志 → 原生`。
- 分屏两个会话标签拖到右缘：pane1 `x=290,w=556`，pane2 `x=874,w=556`，splitter `x=856,w=8`。

## v6.11.0

这一轮只搬位置、换写法，不改用户可见行为；唯一消失的是死代码。

### 纯核心出笼（架构审计 P1 / §6.3 / Top 5 #3）

- `client.js` 顶部新增 `const CORE = (() => { … })()`，把 `asText` `describeEnd` `clip` `previewArguments` `rowsOfEntry` `buildRows` `focusRows` `editSummaryOf` `ansiSegments` `stripAnsi` `groupRows` `shortNumber` `inlineNodes` `linkify` `markdownBlocks` 全部搬到顶层；工厂内部只解构引用同一批函数对象，没有第二份定义。
- `inlineNodes` / `linkify` / `markdownBlocks` 的 `h` 改为参数：`inlineNodes(h, text, links)`、`linkify(h, text, links)`、`markdownBlocks(h, text, prefix, options)`。链接跳转与剪贴板通过 `links` / `options.copy` 注入，核心不再闭包捕获 `OPEN` 或 `navigator`。
- 文件同时给出三个出口：`module.exports = CORE`（CJS）、`globalThis.__DSH_CLI_CORE__`（Node/测试）、带 `window.__ModuleLoader__` 守卫的 loader（宿主）。`node -e "import('./client.js')"` 可在无 `window` 环境下拿到核心。
- 新增 `test/core.mjs`：直接 `import('../client.js')`，用 87 条 throw 断言覆盖 `buildRows`（系统注入过滤、transient 去重、工具耗时、turn 编号、600 行截断、失败结果红字、非 OK 结束原因）、`markdownBlocks`（标题/段落/列表/引用/围栏代码与复制按钮/表格与表头/行内代码/链接路由/HTML 围栏）、`groupRows` 折叠边界、`ansiSegments`/`stripAnsi`，以及文本与参数辅助函数。`npm run check` 在渲染台之前先跑它。

### 样式变量层（架构审计 P2 / §3.7 / Top 5 #2）

- `.dsh-cli-root`（以及包住面板的 `.dsh-cli-panes` / `.dsh-cli-view-host`）定义 `--dcli-fs:12.5px`、`--dcli-lh:1.6`、`--dcli-row-gap:0px`、`--dcli-pad-x:10px`、`--dcli-card-pad:6px 10px`、`--dcli-radius:8px`、`--dcli-surface`、`--dcli-surface-2`、`--dcli-border`、`--dcli-muted` 等面板变量；旧的 `--dsh-cli-flow-pad` / `--dsh-cli-row-gap` 保留为派生别名，计算值不变。
- 合并全部同名重复选择器：`.dsh-cli-bar-model`、`.dsh-cli-bar button`、`.dsh-cli-tabs`、`.dsh-cli-pane`、`.dsh-cli-matches button`（审计列的 6 组里，`.dsh-cli-panes-column` 重复已在 v6.10.2 合并）。
- 浅色硬编码全部改为变量：`#fafbfc #ffffff #e3e6ea #6b7280 #1d2126 #9aa3b2 #f3f4f6 #f6f7f9 #dfe3e8` + 3 个 `rgba(16,24,40,*)`，连同同值的 `#fff` 与 `#4b5563`，共 24 处出现；`--dcli-surface` 优先绑定宿主 `--dsw-alias-bg-base`（当前浅色实测同为 `#fff`），宿主没有完全同值的色值保留面板变量，保证改前改后 computed style 逐字段相等。
- 8 处内联 `style` 搬进类：标题六级字号、版本徽标、vim 指示、问题角标、两个 `margin-left`、空态提示、标题栏 `>_` 按钮。`>_` 按钮可能在没有面板样式时单独出现，所以它随组件带一小段 `HEADER_CSS`，不再使用内联样式。
- `body.dsh-cli-hide-composer` 与 `document.body.style.cursor` 改为引用计数：最后一个持有者卸载/松开时才移除，单面板行为与之前完全一致。

### 死代码清理（架构审计 C1/C2/C6/C9/C10/C12）

- 删除从未调用的 `pickerContent`（约 55 行）及其依赖的 `pickRows` / `pickGroups` 两个 memo、`candidates` memo 和 `menuQuery` state。
- 删除 `if (true) { … }` 包裹与 `window.__spHits` 调试计数器。
- 删除 `search.js` 中只有注释的空 `if`。
- 删除从未 push 的词典键 `hud.subagent` / `hud.sending` / `hud.loadingOlder`（en/zh 同步）。
- `React.useRef(++PANEL_SEQ)` 改为 `useRef(null)` + 首次赋值，渲染不再推进全局序号。

### 注入瘦身（架构审计 B9）

- Client `inject` 从 10 个硬依赖降到 4 个：`slots`、`sessions`、`locale`、`shortcuts`。`layout` / `sidebarRight` / `remote` / `remote.session` / `uiWorkspace` / `workspaces` 继续由 `serviceOf` 软失败，缺服务不再让整个插件（含侧边栏入口）消失。
- 真机验证四个入口仍在：侧边栏 `CLI`、标题栏 `>_`、对话内 `CLI` 视图标签、主面板。

### 验证

- `npm run check` 退出码 0；`core.mjs` 87 条、渲染台原有 94 条断言全部通过。
- 改前（4cc730e）与改后同一实例实测 computed style：`.dsh-cli-flow` padding `0px 10px 12px`、`.dsh-cli-pane` border-radius `12px` / border-color `rgb(223,227,232)` / background `rgb(255,255,255)`、`.dsh-cli-tab` 高度 `19.5938px`、`.dsh-cli-overlay` padding `8px 10px`，差异 0 项。
- 真机复验：native 仍为默认、三模式循环、分屏 556/556、`Ctrl+R` 三档范围、`/status` 五节、`v6.11.0` 可见。

## v6.10.3

- **分屏比例刷新后保持**：`loadPanes()` 现在把持久化的 `weights` 也读出来（只保留正有限数），`CliMulti` 初始化时按恢复后的窗格数校验——长度不一致或出现 `<=0`/`NaN` 时回落到等分；比例只在拖动分割线或分屏时写入，渲染不会重置。
- 分割线拖拽的起点权重先归一化（分屏后权重是 `[1,1]` 这样的增长因子，不归一化会让拖拽速度减半），拖拽后写回的是和为 1 的比例。
- 真机读数：拖分割线后 556/556 → 618/494（weights `0.5517/0.4483` 量级），`page.reload()` 后仍是同一比例（±2px），不再回到 556/556。

## v6.10.2

- **分屏布局（H1c）**：`.dsh-cli-panes` 行/列两种模式改为 `flex-wrap: nowrap`，去掉换行；pane 的宽度从 `flex: 0 0 50%`（50% + 8px 分割线 + 20px gap > 100%，第二个 pane 被换行成半宽）改为按权重 `flex: <weight> 1 0px` 分配剩余空间；列模式 pane `width/max-width: 100%`、`flex: 1 1 auto`、`min-height: 120px`；行模式 pane `flex: 1 1 0; min-width: 0`；`-three` 规则的百分比上限去掉，3 格仍等分且不换行。真机读数：右缘拖拽后两个 pane `{x:290,w:556}` / `{x:874,w:556}`、等高 880；底缘拖拽后 `{x:290,y:10,w:1142}` / `{x:290,y:464,w:1142}`、分割线 `{y:446,h:8}`。
- **方向语义恢复**：`onSplit(id, side)` 接收 `left|right|top|bottom`（面板根按落点相对位置算边，缺省 `right`），`splitPane` 设置 `stacked`、按 `side` 插到源 pane 前/后，不再沿用上一次的 `stacked`；`splitAt` 保持同一语义。
- **权重归一**：一次分屏后 `weights` 重置为 `Array(n).fill(1)`，新窗格从等分开始，不继承上一轮拖拽比例。
- **窗格布局恢复**：`loadPanes()` 之前只接受字符串 id，持久化的对象形式（`{key,tabs,active,mode}`）在刷新时被整段丢弃，多窗格布局会塌回一格；现在两种形式都接受（`client.js:906-920`）。

## v6.10.1

- **`Ctrl+R` 关键字过滤与 Enter 回填（F4）**：客户端对 Host 返回结果再按 `query` 兜底过滤（大小写不敏感），标题计数、光标上下界、列表渲染和 Enter 全部读同一个 `historyEntries()` 结果，不再出现“标题 0、列表 40”的错位；Enter 对远端/本地行一律把选中提示词回填输入框（点击远端行仍可跳转该会话）。搜索请求与 term 绑定并用 `AbortController` 中止过期请求：Host 单次同步扫描实测约 1.0s（空）/1.7s（关键词），而客户端 debounce 只有 180ms，旧代码不校验回复对应的 term。
- **`/resume` 打开会话选择器（H3）**：新增面板级 `picking` 状态，`/resume` 就地渲染 `.dsh-cli-session` 会话列表（不再只 `setSessionId(null)` 后靠自动重选）；点选通过 `onSwitch` 切到该窗格，`Esc` 关闭并回到原会话；自动重选在 `picking` 期间跳过，`+` 新建的会话也会交给窗格。
- **命令面板回车语义**：输入框里已经是完整命令名（`/resume`、`/status`…）时第一次 `Enter` 直接执行；前缀或用户用 `↑/↓` 移动过高亮时仍只补全进输入框，`Tab` 永远只补全。
- **排队提示收敛到 0（G1）**：队列坞改为“Host 队列的镜像”——每条排队消息在 submit 时已交给 Host，其用户消息进入 transcript 后即从坞里移除（同一文本但早于入队时间的旧消息不会误删）；「立即发送」用 in-flight 集合挡住连点，同一 queue id 只会交给 Host 一次。
- **一次 drop 只分一次屏（H1）**：内容区的 drop 交给 `.dsh-cli-pane` 处理（它知道落点边缘），面板根不再并行调用 `onSplit`；拆出的新窗格按“移动”语义把标签从原窗格摘掉，同一会话不会同时出现在两个窗格。
- **对话内 CLI 视图高度受约束（A2 补充）**：`conversation.view` 的 root 由外层 `.dsh-cli-view-host` 按视口算出高度（`innerHeight - top - 8`），transcript 内部滚动；此前 root 随内容涨到 15411px，把顶栏顶到视口外。
- **版本号始终可见（A2）**：`v${VERSION}` 放进 HUD 右侧和选择器标题，不再依赖被 `hideTabs` 隐藏的 `.dsh-cli-bar`；版本号 6.10.1。

## v6.10.0

- **第三种 transcript 模式 `native`（默认）**：用户消息是右对齐浅底气泡（11px 圆角，最大 82% 宽）；助手消息整宽、比例字体 14px / 1.72 行高、段落间距 0.6em；markdown 的标题/段落/列表/引用/表格/行内代码/链接全部沿用同一个 `markdownBlocks` 解析器，围栏代码块换成「顶栏 + 复制按钮 + `--dsw-alias-bg-layer-1` 浅底 + 1px 边框」；思考块折叠成 `<details>`；工具调用渲染成「图标 + 工具名 + 参数摘要」紧凑卡片，输出折叠在卡片内，不再出现 `⏺` / `⎿`。没存过模式的会话默认 native，存过的保留原值。窗格右上角按钮按 `原生 → 卡片 → 日志` 循环。三种模式共用 `buildRows` 行模型，渲染层才分支。
- **密度**：新增面板级变量 `.dsh-cli-root { --dsh-cli-flow-pad: 0 10px 12px }`，flow 内边距从 `10px 14px 16px` 收到 `0 10px 12px`；用户行顶距 10→8px、助手行 2→0、工具/编辑行 4→2px、输出缩进 14→10px、行下边距 1→0；卡片内边距 `8px 12px`→`6px 10px`、卡片间距 8→6px、段落/标题/代码/表格/列表间距同步收紧；HUD 拆成左右两段，token/缓存/上下文占比右对齐。
- **输入（对齐 Claude Code v2.1.332 实测）**：`Esc` 首按只开 500ms 窗口不清草稿，空闲时第二次才清空；回合运行中双击仍是取消。`\` + `Enter` 删掉反斜杠并换行（与 `Shift+Enter` 并存）。空输入框按 `?` 打开只读快捷键表（16 行照抄 CC 的 General 页，两列布局），`Esc` 或 `?` 关闭；有内容时不拦截问号。
- **斜杠指令**：新增 `/branch`（`sessions.fork({ sessionId, atSeq: 最大 seq })`，回显 CC 措辞，切到子会话并尝试把标题改成 `原标题 (Branch)`）、`/usage`、`/context`、`/diff`（复用 `editSummaryOf` 与 diff 行模型）、`/copy [n]`、`/model`、`/effort`（读 `modelCatalog` 的 `reasoning.efforts`，拿不到就写明宿主未暴露）、`/focus`（按会话存 `localStorage['dsh-cli.focus.<sid>']`，只留最后一条提示与最终答复）、`/plan`；`/status` 从几行文本改为分区面板（会话/模型/上下文/版本/限制，缺数据标「宿主未暴露」）；`/help` 改成「会话/显示/输入/诊断/未实现」分组，并写明 `!` shell 未实现及其原因。用量与上下文改读真实投影键 `tokenUsage` / `contextPressure` / `contextBreakdown`（旧键 `tokenMeter`/`usage`/`context` 作兜底）。
- **`Ctrl+R`**：标题右侧显示当前范围，`Ctrl+S` 循环 `所有会话 / 本会话 / 本项目`（前端按 `sessionId` / `cwd` 过滤，Host 返回已带这两个字段）；每条远程命中前置相对时间（`45s ago` / `1m ago` / `1h ago` / `3d ago`），本会话历史若能在已加载行里找到同一提示词也显示时间。
- **修复**：回合运行中发消息时 `cleanText` 在声明前被使用（TDZ）→ 排队发送整体不可用；`turn/end` 会清空整个排队队列 → 改为只移除真正发出的那一条；`package.json` 的 `files` 漏了 `search.js` → 以包方式安装时 Host 半会整体加载失败；主 `data-panel-id` 只在选择器那版 root 上，快捷键投递多窗格时可能投错。


## 6.0 – 6.3（审计修复轮）

- **v6.0.x**：`Ctrl+Enter` 窗口级捕获、`/export` 如实报告、固定视图 `/new` 不再造孤儿会话。
- **v6.1.x**：粘贴/拖拽长文本折叠且发送时展开；切会话隔离（草稿先水合后持久化，清空排队/图片/模型标签/预览）；`data-turn`、`ANSI` 渲染、图片行不再输出 `undefined`；宿主命令回车执行；`/rewind` 过滤系统注入；sink 按面板实例路由；`Esc` 全局关闭浮层；渲染台从"只打印"改为真断言。
- **v6.2.x**：分屏第一版（`⫼` 拆格、`▤/▥` 方向切换、拖拽加格、3×3 与 9 格上限、未知会话 id 拒绝）。
- **v6.3.x**：按落点插入（水平按 `clientX`、叠放按 `clientY`）；首次分屏不再重挂主面板；快捷键按活动窗格作用域；`PANEL_CTX` 让路径动作使用该窗格的会话与 `cwd`；历史按会话分桶；关窗交接活动 id；`Ctrl+O` 含 diff 行；草稿按面板实例隔离，新窗格从空白开始。
## v5.63
- 标签列表本身限制为 8 条（此前只在渲染时截取，导致点 `×` 关掉标签后画面数量不变）。

# 变更记录

只记录能对应到代码的改动；每条都带上版本号，便于与 PARITY / AUDIT 对照。

## v5.46
- `Ctrl+L` 真正清空视图（此前只清本地行，持久化记录仍在，观感是"按了没反应"）；再次发送时自动恢复。

## v5.45
- 编辑类工具名按 `write|edit|patch|str_replace|create_file` 宽松匹配（排除 read/list/search）。

## v5.44
- 敲完整斜杠命令后回车**直接执行**（此前被补全面板吞掉，只把命令写回草稿，用户观感是"按了没反应"）。
- `submit()` 支持传入命令文本，避免依赖异步 state。

## v5.43
- 展开的过程组内也使用完整行渲染（状态点、ANSI、操作按钮）。

## v5.42
- 真正渲染工具状态点（v5.31 只写了标记与样式，渲染器未读取）。

## v5.41
- 卡片模式的工具/输出行改用完整行渲染器（此前状态点、ANSI、diff 操作在默认模式下不可见）。

## v5.40.1
- 回滚 v5.40：`openSession` 聚焦会话会让 CLI 面板被弹出，右栏依旧为空；保留提示文案。

## v5.40
- 尝试打开预览前聚焦面板会话（已回滚，见上）。

## v5.39
- 思考行头部显示字符数（`⋯ 思考 · N`）。

## v5.38
- 会话选择器空态给出指引：在工作区标题点 `+` 新建。

## v5.37
- HUD 显示缓存读取量（`cacheReadTokens` 存在时）。

## v5.36
- `/status` 增加 `right:` 一行，说明右栏按会话隔离。

## v5.35
- `/doctor` 输出 `session` 与 `cwd`，便于确认面板挂在哪个会话/目录。

## v5.34.1
- 代码块复制的提示改为走 i18n（`NOTICE_SINK` 接收字典键）。

## v5.34
- 围栏代码块新增 `⧉` 一键复制（悬停显现）。

## v5.33
- `/doctor` 实测目录后端：输出 `directoryBackend: ok (N entries)` 或具体失败原因。

## v5.32
- `/help` 增加快捷键段（`Ctrl+R/O/T/G`、`Alt+P`、`Esc Esc`、`Tab`）。

## v5.31.1
- 修崩溃：`currentTurn` 在声明前被赋值（TDZ），面板整块报错；渲染台加入 `turn/start` 夹具。

## v5.31
- 工具行状态点：运行中黄、成功绿、失败红；与耗时、折叠并存。

## v5.30
- HUD 上下文占比 ≥85% 显示 `⚠ /compact`。

## v5.29
- 思考行独立样式（左侧竖线 + 斜体），仍可展开全文。

## v5.28
- 编辑 diff 增加行号列。

## v5.27
- 面板接收拖拽：图片转附件、小文本折叠插入、大文件插文件名。

## v5.26
- 超过 800 字的粘贴折叠为 `[pasted #N +行数]`，发送时展开。

## v5.25
- 工具输出解析 ANSI SGR 并着色。

## v5.24
- 提交前校验会话就绪；未就绪保留草稿并提示，不再静默丢弃。

## v5.23
- 绝对路径改用 `dsh-resource://file/absolute/…`；此前放进 session 作用域导致路径被截断、文件"不存在"。

## v5.22
- `Ctrl+G` 回合列表，按 `turn/start` 自建索引并滚动定位。

## v5.21
- `Ctrl+T` 待办浮层，取最近一条 `todo/write`。

## v5.20
- 连续的工具/输出/编辑行折叠成"N 步"过程组。

## v5.19
- 编辑行可展开为着色 diff；修 Fragment 子节点导致的渲染崩溃。

## v5.18
- 变更行带 `↗`，在右栏打开该文件。

## v5.17
- `write`/`edit`/`apply_patch` 等渲染成 `✎ 文件 +N −M` 变更摘要，不再打印整段 JSON。

## v5.16
- `Ctrl+O` 一键展开/收起所有可折叠行。

## v5.15
- `@` 浮层恢复渲染并支持逐层进入；审计启动脚本 `scripts/audit.sh`。

## v5.14
- `/cost`、`/doctor`、`/init`。

## v5.13
- HTML 预览改用 blob URL（`data:` 被应用内标签拒绝）；提示 4 秒自动消失；粘贴图片插入 `[img#N]`。

## v5.12 / v5.12.1
- 选择器每个工作区可 `+` 直接在该目录新建会话；修工作区标题换行。

## v5.11
- 面板窗口打开自己的会话（恢复上次标签，否则新建），不再镜像对话列。

## v5.10
- `Ctrl+R` 打开时自动往前翻 3 页；输入历史按会话持久化到 `localStorage`。
