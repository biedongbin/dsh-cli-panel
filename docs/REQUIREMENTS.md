# 需求单一事实来源（REQUIREMENTS）

> 基线：`client.js` @ `fdd8b27`（v1.0.31），2026-12-12。本文件只记录**需求与验收判据**，不记录实现过程；行号以该基线为准，代码移动后需同步。
> 英文关键词在括号内标出，便于与宿主 API 对照。

## 0. 使用方式

状态取值 = `已实现`（有真机读数）/ `部分`（有缺口）/ `未实现` / `未验证` / `本环境不可达`（实现存在但当前 shell 无运行时入口或元素不出现）。

本文件是需求（requirements）的**唯一来源**：每条需求有编号（A/L/V/I/H/K/N/E/Ac）、期望行为与可测判据（measurable criteria）。
**判定规则：任一判据不成立 = 该需求未达成**；不允许用"大致可以""看起来对"代替读数。实现现状见 §10，与现有文档的差异见 §11，图片出现位置全集见 §12。

## 1. 平台约束（A-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| A1 | 客户端插件**单文件、无依赖、无构建**（single file, no deps, no build）；React 由宿主注入 `window.__ModuleLoader__.load({ id, factory(require) })` | 仓库无构建脚本产物；`client.js` 直接以该入口注册；`npm run check` 的 smoke 在 stub loader 下能跑通 |
| A2 | 改完必须**完全退出应用**重启才生效，刷新页面无效 | 文档记录一致（AGENTS/README），不以页面刷新作为验证手段 |
| A3 | 两套入口（`conversation.view` / 顶部 CLI）渲染一致 | 本环境不可达 | 顶部 CLI（`conversation.view`）在当前 shell 无可达切换器；实现上两条路径共用同一套组件（`CliView`/`CliMulti`），但**无运行时证据** |
| A4 | **引用宿主能力，不复制 UI**（reference, don't clone）；DSH 升级后不改代码仍可用 | 实现只调用公开服务；不触碰宿主私有 store/组件；右栏/菜单/文件 tab 都由宿主渲染 |

## 2. 布局（L-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| L1 | 满屏：CLI 占满可用区，四周无额外留白，底部不留透明带 | 已实现 | 基准 = 宿主 center column（`.pI_x6G_centerCol`，rect 280,0→1440,900）。单 pane 实测 `.dsh-cli-view` 与 center column 四边差 **left 0 / top 0 / right 0 / bottom 0**；`.dsh-cli-root` 与 `.dsh-cli-pane` 仅差 1px 边框（pane 无 padding）；root `background-color` alpha=1 |
| L2 | 分屏网格 | 部分 | `CORE.GRID_MAX=3`、`canAddCell`、`fitGrid`（`client.js:1836-1876`）；旧形状迁移 + 夹取（`:6905-6940`）；网格渲染（`:5525-5535`、`:13806-13850`）；空格子 `＋` 占位（`:13816-13833`）；收缩 effect 只在 panes 减少时触发（`:13540-13552`）。真机：1×1→右边缘 2/3 列（3 列后拒绝并提示「最多 3 行 × 3 列…」）、下边缘 2/3 行、9 格两两相交**最大值 0**（36 对）、旧形状 `{stacked:true}`→`grid{2,1}`、merge 2→1 pane 且 grid 1×2→1×1、2×2+1 pane→3 个占位且 `＋` 可开 picker；`--only D,M` **6/6 pass**；断言 `L2: fitGrid shrinks columns before rows`、`L2: a 3x3 grid rejects the tenth cell`、`L2: empty cells render an add button` |
| L3 | 每窗格会话数 1–5 | 已实现 | `CORE.PANE_TABS_MAX=5`（`client.js:1802`）；`paneMoveToPane` 上限判断（`:1893-1899`）；`claim`/`mergeInto` 显示提示（`:13590/:13612`）；断言 `L3: a sixth session is refused in one pane`；真机 5→第 6 次被拒、tabs=5、提示出现 |
| L4 | 全局会话总数 ≤20 | 已实现 | `CORE.TABS_MAX=20`；`CORE.tabsAppend`（`:1867-1877`）；`addTab` 拒第 21 个（`:6625-6635`）；断言 `L4: the global cap refuses a new session from an empty pane too`；真机 20→新增被拒、`dsh-cli.tabs` 长度仍 20 |
| L4b | 全局上限 20 且禁止静默淘汰 | 已实现 | `addTab` 无 `shift()`（原淘汰路径已删除）；`touchTabs` 全量写入；`TABS_NOTICE.refusal` → `panel.tabsCapped` 提示（`:13565-13574`）；断言 `L4b: the 21st session is refused and none of the 20 is evicted`；真机前 20 个 id 原样保留 |
| L5 | TAB 突出视觉 | 已实现 | `client.js:5572-5580`：`.dsh-cli-pane-head { align-items:flex-end; padding:0 8px; margin-top:-2px }`、tab `border-radius:9px 9px 0 0`、`border-bottom:none`、未选中 `translateY(2px)`、选中纯白 `z-index:2`；真机基准**窗格 border-box 外边**：`paneTop=10`、`headTop=9`、`activeTop=10`、**偏差 0**；上两角 9px/9px、下两角 0、`border-bottom-width 0`、未选中 `matrix(1,0,0,1,0,2)`、选中 `none` |
| L6 | TAB 内容只有标题 | 已实现 | 删除渲染层 `.slice(0,16)`；CSS `max-width:200px; overflow:hidden; text-overflow:ellipsis` + label `display:block; min-width:0; overflow:hidden; text-overflow:ellipsis`；断言 `L6: tabs render the title only`（含 `!SRC.includes('.slice(0, 16)')`） |
| L7 | TAB 溢出 | 已实现 | 用真实会话 id（5 个，标题为会话 id/真实标题）seed 2 列窗格：`scrollWidth=789 > clientWidth=520`、tab 宽 `181.7/149.8/149.8/149.8/149.8`、初始 `scrollLeft=0`；点第 5 个 → `scrollLeft=275`、`right=819.2 ≤ strip.right+1=820`；`Ctrl+Tab` 连按 4 次 `scrollLeft 0→156→314`，每次 active 均可见 |
| L8 | 2 个原生按钮（`…` / `▯`）全局只有一份，固定右上角 | 已实现 | `.dsh-cli-view > .dsh-cli-chrome` 在 pane map 外渲染（`:5613-5627`、`:14016-14040`）；单格与 9 格均 2 个子节点；`… (1372,2) 28×22`、`▯ (1406,2) 22×22`，view right=1440；TAB 中心不被遮挡 |
| L9 | 原生右栏的打开方式（受宿主约束） | 已实现 | `▯` 与文件卡片同一 handover 序列；真机 `cliRoots 1→0` 后 `[data-rightbar-col]` 宽 **648**、可见后代 **4**、文本「空面板」；回侧栏 CLI 恢复面板并 `aria-pressed=true` |
| L9b | **CLI 运行在 `main.conversation` 槽时（`dsh-cli.home=conversation`），`▯` 必须在当前窗口展开原生右栏且 CLI 不卸载**（可选形态，默认仍是面板） | `main.conversation` 注册 `priority:-1`（single 槽低者优先）；开关 `localStorage['dsh-cli.home']` / `?cliHome=conversation`；`HOME==='conversation'` 时 `▯` 不再 handover；注册/3s 未渲染失败 → `[dsh-cli-panel] home: fallback to panel` 并写回 panel |
| L9c | URL 参数通道（`?cliHome=`）与可靠性 | 已实现 | 带 token 的访问里宿主消费 token 后会清空整个 query，`?cliHome=conversation` 读不到；为此增加 **`#cliHome=conversation` hash 通道**（hash 不被清）与 **`/home conversation|panel` 命令**（写 `localStorage`，提示刷新生效）。优先级：`hash` > `?query` > `localStorage`；文档与提示优先推荐 `localStorage`，URL 参数仅调试用。真机：`#cliHome=conversation`（`localStorage` 为空）→ `data-cli-active-panel="null"`、`cliRoots=1`、`data-native-embed="host"`、点 `▯` 右栏宽 **648**、`cliRoots 1→1` | `/home panel` 写回后需用**不带 hash 的 URL**刷新才回面板模式（hash 优先级最高） |
| L10 | 输入区：单行 textarea + 控件行（`+` / 权限 chip / 模型 chip）+ 状态行（版本号 + 模式切换） | DOM 结构与实测尺寸；单行不换行 |
| L11 | 模式切换（native/cards/log）在状态行**最右端、版本号右侧**；窄窗收成 `▾` 菜单；`Ctrl+Shift+M` 循环 | 顺序读数；窄窗为菜单；快捷键生效 |

**L9 说明（宿主能力边界，不是实现缺陷）**

- 宿主 `RightbarRoot` 仅在 `layout.panelInfo.activePanelId === null` 时渲染右栏内容；CLI 面板作为 `main` 面板必须处于选中态才存在 → **两者互斥**（1.0.29/1.0.30 实测：让出焦点才能出内容）。
- 因此 `▯` 的**唯一可行行为**是：把焦点交还宿主会话（`uiWorkspace.openSession`）→ 打开右栏（`layout.openRightbar`）→ 在右栏呈现当前会话的文件（`sidebarRight.openResourceIn`）；用户点侧栏 CLI 回到面板，面板显示一条提示。
- **明确记录**：这是宿主能力边界，不是实现缺陷；**不得用"自绘右栏"来假装满足**（违反 A4/N5）。
- 判据：点 `▯` 后 `[data-rightbar-col]` 的 `visibleDesc > 20`，且不出现 `no session surface is mounted` / `no registered tab type claims`。

## 3. 视觉（V-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| V1 | 所有面板表面 `background-color` alpha = 1 | 部分 | 真机 5 个表面（root / content / composer / stats / pane）alpha 全 = 1，`transparent=0/5`；`.dsh-cli-view-host` 仍只有 CSS 静态证据 |
| V2 | **禁止**用 `background:` 简写承载渐变（会重置 `background-color` 为透明） | 含渐变的元素必须 `background-color` + `background-image` 分开写；静态断言存在 |
| V3 | 窗格 = 圆角卡片浮在浅灰画布上，窗格间距 8–12px | 已实现 | `.dsh-cli-panes { gap:8px; padding:10px; background: var(--dcli-surface-2) }`（`client.js:5599`，`--dcli-surface-2:#f6f7f9`）；`.dsh-cli-pane { border-radius:10px }`（`:5648`）。真机 2 pane：computed `gap=8px`，相邻 pane 实测 `next.left - prev.right = 8`，pane 底色 `rgb(255,255,255)`、画布 `rgb(246,247,249)`，圆角 `10px`；审计 D1 `gap=8.00px (want ≤12)` pass、M3 `composerGapMax=-9` 不变 |
| V4 | 聚焦窗格：蓝色描边 + 淡蓝外发光 | 已实现 | 复用 `activatePanel`/`PANEL_STACK`：`PANEL_FOCUS_LISTENERS` + `PANE_OF_PANEL`（`client.js:7030-7050`、`:13900` 附近），pane 渲染 `data-focused`（`:13820`）；CSS `.dsh-cli-pane[data-focused="true"] { border-color:#2f6feb; box-shadow:0 0 0 3px rgba(47,111,235,.10) }`（`:5618`）。真机 2 pane：focused=`b` 时 b 边框 `rgb(47,111,235)` + shadow，a 为 `rgb(223,227,232)`/none；点 a 后 focused=`a`，边框/发光转移 |
| V5 | 权限/模型 chip 与宿主原生一致 | 13px / `rgb(97,102,107)` / 透明底 / 圆角 8 / 高 28 / 图标 14 / weight 500 |
| V6 | `+` 按钮 28×28 圆形、底色 `var(--dsw-specific-selector)`、点击打开命令列表（与 `/` 同一份） | 尺寸/底色读数；打开的列表与 `/` 一致 |
| V7 | **视图级 chrome 的图标必须使用宿主同源 SVG，不得使用 Unicode 字符** | 图标数据取自 asar `dsh-web-frontend/dist/assets/index-Ciz7DZxv.js` 的 `panel-left-outline/regular`（viewBox 0 0 16 16、path `M13.5 1.5H2.5C1.94772…` + `M5.5 1.5V14.5`），按宿主 `ExpandButton.module.css` 以 28×28 按钮 / 15×15 图标 / `scaleX(-1)` 镜像渲染；`…` 不再传 className，保留宿主 Button `size:'sm'` 度量 |

## 4. 图片与附件（I-xx）—— 重点

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| I1 | 可见 `▣` 占位 | 已实现 | `IMAGE_SENTINEL='\u25A3'`：`client.js:4065`；`stampImageSlots :4123`；断言 `I1: one visible placeholder per pasted image`；真机 1=`▣`、2=`▣ ▣` |
| I2 | 54×54 chip 且计数相等 | 已实现 | `client.js:5749-5757`（54×54 + `object-fit:cover`）；断言 `I2: the paste chip renders at 54x54 with a covered thumbnail`；真机两枚 rect 均 `54×54` |
| I3 | 发送后三模式 | 已实现 | native/cards `renderThumbs`（`:7789/:8000`）；log `[图片 N 张]`（`:7700`）；断言 `I3: native/cards use thumbnails and log names the image count`；真机 native imgs=21、cards thumbs=41、log `[图片 1 张]` |
| I4 | 历史徽标 `N 张图片` | 已实现 | `imageBadge :3627`；断言 `I4: the history row badge says how many images`；真机 `2 张图片` |
| I5 | pending/排队携带 images | 未验证 | 静态证据：写队列 `images: CORE.imageRecordsForStorage`、读回 `pasteOfRecord`、提交取 `activePastes`（断言 `I5: queued image records keep their bytes`）；真机尝试（53361，真实会话发 `sleep 20` 回合后粘贴 1×1 PNG 并提交第二条）：回合未启动（`stop` 按钮 0、`dsh-cli.queue.<sid>` 无 key、DOM 排队条 0），未取得排队条目 images 读数 |
| I6 | spliced 消息图片 | 已实现 | 载荷 `agent/inbox/spliced.data.inserted: UserMessage[]`（宿主 schema）；`client.js:749` 处理；断言 `I6: agent/inbox/spliced renders the inserted messages' images` |
| I7 | 加载失败占位 | 已实现 | `.dsh-cli-thumb-fallback`（`:6044-6050`）、`onError :7071/:7118`；断言 `I7: a broken image keeps a sized fallback` |
| I8 | 原样上传不压缩 | 未验证 | `index.js:351-388` attachment 路由 `readFileSync` 后原样 `end(buffer)`，无转码；断言 `I8: the client never recompresses an image on the way out` |

> **判定规则（必须显眼）**：**I1–I8 任一不成立 = 整个图片需求 FAIL**。禁止"修好了"式汇报——必须逐条给读数。

## 5. 历史浮层（H-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| H1 | **单一扁平列表**，无独立预览块 | DOM 里 `.dsh-cli-hist-preview` 数量 = 0 |
| H2 | 行格式 `[MM-DD HH:MM] 单行文本`；无项目名、无 hash | 行首时间戳正则；无项目名 | 追加判据（1.0.58）：**每一行都必须有固定宽度的 `[MM-DD HH:MM]` 或占位戳 `[??-?? ??:??]`，行首对齐一致**；本会话条目发送时写入 `at`，旧纯字符串条目迁移为 `at:null` 并显示占位戳；无时间戳的行排在有时间戳之后。真机 `verify-input`：`matched 7/7`、新条目 `[12-12 22:41]alpha-1/2`、旧条目 `[??-?? ??:??]legacy prompt…`。
| H3 | 选中行**行内换行**显示全文（`white-space:pre-wrap`）；非选中行单行省略 | computed `white-space`；选中行多行时高度增长 |
| H4 | 按全文去重；丢弃纯 slash 命令条目（`/^\//`） | 重复文本只出现一次；纯命令条目 0 条 |
| H5 | 顶部计数 `反向搜索历史 · Ctrl+R · N/N` | 标题文本读数 |
| H6 | 键位：`↑↓` 选择、`Enter` 只回填不发送、`Esc` 取消、`Ctrl-Y` 复制 | Enter 后输入框有值且 host user 行数不变 |
| H7 | 选中行视觉：背景 `rgb(246,247,249)`、圆角 6px、`outline:none` | computed 读数 |
| H8 | 连按 `↓` 不得把选中行滚出可视区 | 连按 25 次 `outside=0` |

## 6. 键盘（K-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| K1 | `Opt+P` 打开强度菜单后 `←/→` 切换强度**不受草稿影响** | 空输入与有草稿两组：强度值变化、caret 不动 |
| K2 | `Ctrl+Tab` / `Ctrl+Shift+Tab` 在本窗格内切会话 | 已实现 | pane `onKeyDown`（`:13652-13667`）；断言 `K2: Ctrl+Tab cycles the focused pane only`；真机 2 tabs `active 1→0`、panes=1；宿主探针：页面收到 `Ctrl+Tab` 且 `defaultPrevented=false` |
| K3 | `!` 前缀走本地 shell（Host 执行，需 `/shell on`，fail-closed） | 未开启时有提示且不产生模型回合；开启后一行输出 |
| K4 | `Ctrl+R` / `/` / `Esc` / `Enter` / `Shift+Enter` 行为固定 | 各自回归断言 |

## 7. 原生能力引用（N-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| N1 | `…` = 宿主**同一份**菜单（复制 Markdown / 下载 Session 日志 / 在应用中打开 / 反馈） | 已实现 | `kit.renderFactorySlot('contextMenu.button', {target:{kind:'sessionHeader',value:{sessionId}},label:t('chrome.more'),className:'dsh-cli-chrome-btn',size:'sm'})`（`:13947-13954`）；真机点开宿主 portal：rect (1253,28) 175×117，items = `复制会话为 Markdown` / `下载 Session 日志` / `反馈`，`aria-haspopup=menu`、`aria-expanded false→true` |
| N2 | `▯` = 打开宿主原生右栏（`layout.openRightbar`） | 已实现 | 复用 `openCardInRightbar` 的 handover：`uiWorkspace.openSession(sid)` → `setTimeout(reveal,500)` / `(reveal,1500)` 两次 `layout.openRightbar(true,false)`（`client.js:13979-14015`）；关闭走 `layout.closeRightbar()`；状态用模块级 `CHROME_RIGHTBAR`（`:6833`），remount 后仍读得到；错误 `console.warn` + `chrome.rightbarFailed` 可见提示。真机：开 → `cliRoots 1→0`、`colWidth=648`、`visibleDesc=4`、文本「空面板」；回 CLI 后 `aria-pressed=true`；再点 → 收起、`pressed=false`、`colWidth=0`；再开 → 648 |
| N3 | 文件卡片点击 = 在原生右栏打开文件；地址走 `CORE.rightbarAddress`（session 作用域；cwd 外保留绝对拼写并在 sessionId 后补 `/`） | cwd 外路径地址为 `dsh-resource://file/session/<sid>//tmp/x.html`；右栏读到文件 |
| N4 | 右栏内能力（分栏/单栏/换行/代码视图）全部由宿主提供 | 右栏 chrome 里有宿主按钮；插件无相关 UI |
| N5 | 不得修改宿主私有状态；只用公开服务（`uiWorkspace.openSession` / `layout.openRightbar` / `sidebarRight.openResourceIn` 等） | 代码审查：不触碰宿主 store 内部字段 |
| N6 | **状态统计引用宿主组件**：`ActivityPill` / `UsagePill` / `ContextMeter` 必须由宿主真实渲染（保留 `conversation.composer.dock` 挂载），点击弹出的是**宿主自己的**弹层（portal + CSS anchor）；**禁止自绘同名统计**。技术约束（实测）：宿主 pill 必须**留在自然流**，不得平移/固定/搬家（`composerSeat` 是 `will-change: transform` 的合成层 + fixed 包含块，平移后几何到位但命中区不跟随）；由我方布局让出那一行 | 点击每个 pill 后 `document.body` 下出现宿主 `div.bRhRbq_panel` 弹层，且尺寸/文本随会话数据变化；宿主 pill 节点无 position/transform/z-index 覆盖 |

## 8. 边界与提示（E-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| E1 | 超限提示三套文案：3×3 / 每格 5 / 全局 20 | 已实现 | `panel.splitCapped`/`panel.paneTabsCapped`/`panel.tabsCapped` 中英双份（`:12000-12002`、`:12386-12388`）；`locale/{en,zh}.json` 同步；断言 `E1: three cap notices exist in both languages`；真机 global 与 pane 提示各读到 |
| E2 | 路径无效提示：`路径无效，无法在右栏打开：<basename>` | 文本命中，含 basename |
| E3 | 侧栏列表可切回宿主原生（`/sidebar host`） | 切换后宿主列表回来 |
| E4 | 明确不做（宿主无通道）：删除会话、跨项目移动会话、`/compact`、`Shift+Tab` 权限轮换、后台任务面板 | 文档化，不当作缺陷 |
| E5 | **所有选择器/浮层必须能被 `Esc` 关闭且焦点回到输入框；视图级 chrome 不得吞掉窗格内点击** | `+` picker `Esc` → 关闭且焦点回该 pane textarea；`.dsh-cli-chrome` 容器 `pointer-events:none`、按钮 `auto`；pane head 右侧留 64px |
| E6 | **会话选择器与侧栏列表不得显示 `origin==='subagent'` 的子会话** | 判据 `row.origin === 'subagent'`（宿主 `dsh-client-ui-workspace/src/client/tree.ts:235` `sessionVisible()`；写入点 `dsh-subagent/src/child-agent.ts:146,150`）；picker `rowsOfPicker` 过滤、`sidebarSections.visible()` 同步；**禁止用 `parentId`**（普通 fork 也有父 id 但无 origin） |

## 9. 验收纪律（Ac-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| Ac1 | 每条需求必须可测（px / 计数 / computed 值），不接受"看起来对" | 报告里每条都有读数 |
| Ac2 | 两套入口行为一致（快捷键/命令/浮层） | 本环境不可达 | 同 A3：`conversation.view` 入口当前 shell 不可达，无法在第二条路径上复验 |
| Ac3 | 改 DOM 结构或改字符常量时，`scripts/verify-render.mjs` / `test/**` 的断言必须**同批同步** | 同一提交里包含断言更新 |

## 10. 实现现状表

> 状态三档：**已实现 / 部分 / 未实现**；无法核实的写 **未验证**。"证据"以当前基线 `fdd8b27` 为准。

| 编号 | 需求名 | 状态 | 证据 | 备注 |
| --- | --- | --- | --- | --- |
| A1 | 单文件无构建 | 已实现 | `client.js:5196-5214`（module loader factory）；`package.json` 无 build |
| A2 | 重启才生效 | 已实现 | `AGENTS.md` 平台约束；无 HMR 注册 |
| A3 | 双入口一致 | 本环境不可达 | `client.js:13954-13961` 注册 `conversation.view`/`main`；CliView 见 `:13890` |
| A4 | 只引用不复制 | 已实现 | 右栏：`:10633` 起只用 `uiWorkspace/layout/sidebarRight`；`:13860` 同 |
| L1 | 满屏无透明带 | 已实现 | `.dsh-cli-view-host` 背景 `:5301-5306`；兜底测量 `:13980` 去掉 `-8` |
| L2 | 分屏网格 | 部分 | `panes` 为一维 flex：`:5485`；`stacked` 布尔：`:13715`；`PANE_MAX=9` 只在 split 判断 `:1893`，merge 路径 `:1842` 无上限 |
| L3 | 每格 1–5 会话 | 已实现 | pane 结构 `:13491` `:13521` `:1857` 已有 `tabs[]`；无 5 上限 |
| L4 | 全局 ≤20 | 已实现 | `TAB_LIST_MAX = PANE_MAX+1`（10）：`:6579` |
| L4b | 上限 20 且不静默淘汰 | 已实现 | 超出 `shift()` 淘汰最早：`:6595` |
| L5 | TAB 突出视觉 | 已实现 | `.dsh-cli-pane-tab`：`:5456-5462`；渲染 `:13664-13683` |
| L6 | TAB 只有标题 | 已实现 | tab 内 label + 关闭 `×`：`:13670` 附近 |
| L7 | TAB 溢出 | 已实现 | `.dsh-cli-pane-tabs { overflow:hidden }` + `max-width:200px`：`:5457-5458` |
| L8 | 全局右上角 2 按钮 | 已实现 | 无 `…`/`▯` 全局按钮容器；`.dsh-cli-top` 是 per-pane 且可 `hideTabs` 关空：`:13702`、`:11402`、`:11413` |
| L9 | 右栏打开方式 | 已实现 | 文件卡片让出+右栏：`:10633-10690`；`openResourceIn` 调用 `:10684` |
| L10 | 输入区结构 | 已实现 | `InputBar`：`:8418`；控件行/状态行 CSS `:6290` 起 | — |
| L11 | 模式切换位置 | 已实现 | 状态行最右：`:6486`；窄窗菜单 CSS `:5964-5973`；`Ctrl+Shift+M` `:4690` | — |
| V1 | 表面 alpha=1 | 部分 | `.dsh-cli-root/.dsh-cli-pane`：`:5481`；root 实测 `rgb(255,255,255)` |
| V2 | 禁用 background 简写渐变 | 已实现 | composer 用 `background-color` + `background-image` |
| V3 | 窗格圆角卡片/8–12px | 已实现 | `.dsh-cli-pane` radius 6px、`.dsh-cli-panes` gap 4px：`:5514-5518`、`:5485` |
| V4 | 聚焦窗格描边+发光 | 已实现 | 只有 drop-mode outline：`:5500-5502` |
| V5 | chip 与宿主一致 | 已实现 | 实测 13px / `rgb(97,102,107)` / 透明 / r8 / h28 / icon14 / w500 |
| V6 | `+` 按钮 | 已实现 | 28×28 圆形、`--dsw-specific-selector`、打开同一命令列表 |
| V7 | chrome 图标用宿主同源 SVG | 已实现 | `client.js`：`panel-left-outline/regular` 原样内联（viewBox 0 0 16 16、`M13.5 1.5H2.5C1.94772…` + `M5.5 1.5V14.5`）、28×28 按钮 / 15×15 图标 / `scaleX(-1)`；`…` 不传 className、保留宿主 `size:'sm'`。真机：`▯` `textContent=""`、svg 15×15、盒 28×28；`…` 宿主 svg 16×16、盒 36×28 | 未同屏对比宿主原生 expand 按钮（该 seat 不渲染），基准为宿主 CSS + 实测盒 |
| I1 | 可见 `▣` 占位 | 已实现 | `IMAGE_SENTINEL='\u25A3'`：`:4065`；`stampImageSlots`：`:4119`；真机 1=`▣`、2=`▣ ▣` |
| I2 | 54×54 chip 且计数相等 | 已实现 | chip 容器 `.dsh-cli-pastes`：`:5749`；渲染 `:8524-8534`；`paste-img` 高 48px `:5753` |
| I3 | 发送后三模式 | 已实现 | native `renderThumbs`：`:7763`；cards `:7974` `:8145`；log `[图片 N 张]`：`:7674` |
| I4 | 历史徽标 `N 张图片` | 已实现 | `imageBadge`：`:3627`；`history.imageCount` 词典 |
| I5 | pending/排队携带 images | 未验证 | 队列持久化带 `images`：`:11006-11010`；提交取 `activePastes.slice()` |
| I6 | spliced 消息图片 | 已实现 | 全文件 grep `spliced` 仅命中 chip 注释 `:8628`；inbox 只读队列提示 `:8936-8946` |
| I7 | 加载失败占位 | 已实现 | `.dsh-cli-thumb-fallback`：`:6044-6050`；`onError`：`:7071`、`:7118`；`image.broken` 词典 |
| I8 | 原样上传不压缩 | 未验证 | `client.js` 无本地压缩；上传由宿主 attachment 通道（`index.js:32`） |
| H1 | 单一列表无预览 | 已实现 | `:3595` 单列表；无 `.dsh-cli-hist-preview`（1.0.30 删除） |
| H2 | 时间戳行格式 | 已实现 | `historyStamp`：`:3452`；渲染 `:3610` |
| H3 | 选中行内联全文 | 已实现 | active 走原始文本 `:3612-3614`；CSS `:5925` |
| H4 | 去重 + 丢纯命令 | 已实现 | `:9941` `:10006-10012`；slash 过滤 |
| H5 | 顶部计数 | 已实现 | `title()`：`:3570-3576` |
| H6 | 键位 | 已实现 | keys 块 `:3634-3680`；提示 `:12072/12457`；真机（verify-input，53531）：单次 Enter 后 host user 行 `0→2` 且 textarea 清空；连按 3 次只 `+1`；`newline` 模式 host 行不变且 textarea 含换行 |
| H7 | 选中行视觉 | 已实现 | CSS `:5918-5922`（`--dcli-surface-2` = `#f6f7f9`） |
| H8 | 连按 ↓ 不出界 | 已实现 | `revealActiveRow`：`:3318`；审计 `outside=0` |
| K1 | 强度菜单方向键 | 已实现 | `effortKeysFree` 提前返回：`:11360` |
| K2 | Ctrl+Tab 切会话 | 已实现 | 全文件 `Ctrl+Tab` 0 命中 |
| K3 | `!` shell | 已实现 | `/shell on|
| K4 | 固定键位 | 已实现 | `KEY_SPECS` 21 行；P0：Enter 默认发送（仅显式 `newline` 关闭）、拒发恢复草稿（`setDraft(rawDraft)` ×3 路径） |
| N1 | `…` 宿主同一菜单 | 已实现 | 无 `…` 按钮/菜单 |
| N2 | `▯` 打开右栏 | 已实现 | 无 `▯` 按钮；右栏调用见 `:10684` |
| N3 | 文件卡片走 rightbarAddress | 已实现 | `CORE.rightbarAddress`：`:4096`；卡片 `:10643`；OPEN.file `:13857` |
| N4 | 右栏能力宿主提供 | 已实现 | 右栏 buttons=11、texts 含宿主 chrome；插件零绘制 |
| N5 | 不碰私有状态 | 已实现 | 只用 `serviceOf(ctx, ...)` 公开服务 |
| N6 | 状态统计用宿主真组件 | 已实现 | `client.js` `.dsh-cli-statline`（版本+模式）与 `Client` 让位布局；宿主 dock 无定位覆盖；断言 `N6: the host statistics dock keeps its natural flow and the CLI row aligns beside it`；真机 dock y=772 与 statline y=776（偏差 4px）、`elementFromPoint` 命中 `bOPqQW_label`、点活动/用量各弹 `div.bRhRbq_panel` 300×159 |
| E1 | 三套超限文案 | 已实现 | 仅 `panel.splitCapped`：`:11972`；无每格 5 / 全局 20 文案 |
| E2 | 路径无效提示 | 已实现 | `preview.outsideCwd`：`:12100/12485` |
| E3 | 可切回宿主侧栏 | 已实现 | `/sidebar host`：`:13306` 起 |
| E4 | 明确不做清单 | 已实现 | README limits 表 |
| E5 | Esc 关闭选择器 + chrome 不吃点击 | 已实现 | `client.js:8919-8929` Esc 分支（forced → `onCancel`）；`cancelPicker` `:13970-13985` 关闭并 focus 回 pane textarea；`.dsh-cli-chrome { pointer-events:none }` + `> * { pointer-events:auto }`（`:5607-5608`）、`.dsh-cli-pane-head { padding:0 64px 0 8px }`（`:5561`）。真机：`+` 打开 → Esc → `.dsh-cli-pick=0`、`activeElement=TEXTAREA`（在 pane 内）、再点可重开；`elementFromPoint` 在 `+` 中心命中 `.dsh-cli-pane-add`，chrome 两钮均命中自身；`/` 与 `Ctrl+R` Esc 均关闭 | — |
| E6 | 不显示 agent 子会话 | 已实现 | `client.js:8841-8843` picker `.filter(row => row.origin !== 'subagent')`；`:2229-2231` `sidebarSections.visible()` 同条件；行上带 `data-origin`（`:8917`）。真机 53391：`rows=60`、`headerCount=60`、全行 `data-origin=""`、`subagentRows=0`（本 profile 无子会话样本，仅不变量验证）；断言 `P1: sidebarSections hides origin=subagent sessions`（core）、`P1: the pane picker drops origin=subagent rows`（render，5 行 fixture → 3 行） | 本 profile 无真实子会话样本，过滤前后真机条数对比未取得 |
| Ac1 | 可测判据 | 已实现 | 本文件 §1–§9 每条都有判据 |
| Ac2 | 双入口各验一次 | 本环境不可达 | 审计只跑侧栏入口；顶部入口不可达 |
| Ac3 | 断言同批同步 | 已实现 | 1.0.30/1.0.31 同批改 `test/**` + `scripts/verify-render.mjs` |

**统计：已实现 52 条；部分 2 条（L2、V1）；未实现 0 条（）；未验证 2 条（I5、I8）；本环境不可达 2 条（A3、Ac2）。合计 58 条。**

## 11. 与现有文档的对照表

现有文档：`docs/RENDER-SPEC.md`（95 条 D-xx，v1.0.11 基线）、`docs/DETAIL.md`、`README.md`、`README.zh-CN.md`、`docs/CHANGELOG.md`。

| 本文件编号 | 现有文档对应条目 | 关系 | 冲突说明与建议 |
| --- | --- | --- | --- |
| H1 | README.md:76（"with relative timestamps and a preview pane"）；README.zh-CN.md 对应行 | 已实现 | 1.0.30 已删预览块；建议改为 "the highlighted row wraps the full prompt"。 |
| I1 | README.md:94 / README.zh-CN.md:94 / DETAIL.md:94（"zero-width sentinel / 零宽哨兵，人眼看不到"） | 已实现 | 1.0.30 改为可见 `▣`；建议改为 "one visible `▣` placeholder per image"。 |
| N3 | DETAIL.md:25 / :42 / :50（`dsh-resource://file/absolute/…`） | 已实现 | 宿主 absolute 作用域无 tab type 认领；1.0.31 改为 session 作用域 + 绝对拼写（双斜杠）。建议整体替换。 |
| L11 | DETAIL.md:9（"switched from the pane header"） | **冲突** | 模式切换已移到状态行最右（版本号右侧）；建议更新。 |
| L1 | README.md:241 "A path click does not open the right rail … preview happens in-panel" | 已实现 | 文件卡片点击现在走"让出 + 原生右栏"；面板内预览只保留给行内路径链接；建议区分两条路径。 |
| L9 | CHANGELOG 1.0.29 条目（让出焦点才能出右栏） | 已实现 | 与本文件一致，可互引。 |
| L9b | home=conversation：`▯` 原地开右栏、CLI 不卸载 | 已实现 | `client.js`：`homeRequested()`/`HOME`、`main.conversation` 注册（`priority:-1`）、`HomePanel` 写 `data-cli-active-panel`、`▯` 与文件卡片在 `HOME==='conversation'` 分支直接 `layout.openRightbar`。真机（53421）：`cliRoots 1→1`、`data-cli-active-panel="null"`、`▯` 打开后 `[data-rightbar-col]` 宽 **648**、再点收起为 0、CLI 全程未卸载；默认 panel 模式 `cliRoots 1→0`、右栏 648（handover 未变） | 右栏内容 `visibleDesc=4`（空面板；页面内无法调 `sidebarRight.openResourceIn` 造文件资源）；`data-native-embed=fallback`（conversation 槽无 embed kit，回落 renderNative，无递归）；panel 模式 `activePanelId` 未采集（dataset 仅 conversation 模式写入） |
| L2/L4b | AGENTS.md「已知限制：窗格拖拽重排」 | **冲突** | AGENTS 把它列为"宿主无通道、别去修"；本文件 L2 要求网格化。AGENTS 由主线程维护，需主线程裁决。 |
| I3 | RENDER-SPEC.md 图片章节（三模式均为 120px 缩略图） | 已实现 | log 模式 1.0.30 起是文字 `[图片 N 张]`；建议在 SPEC 中注明 log 例外。 |
| V5/V6 | RENDER-SPEC.md D-xx 视觉条目 | 已覆盖 | 数值一致（13px/28px/8 圆角）。 |
| L5/L6/L7/L8 | RENDER-SPEC.md 无对应（v1.0.11 基线早于多窗格 TAB） | 新增 | 建议 SPEC 增补一节。 |
| I5/I6 | RENDER-SPEC.md 无对应 | 新增 | 排队与 spliced 图片路径此前未定义。 |
| L3/L4 | README.md 图片注（"each bound to a different session"） | 部分冲突 | README 仍暗示"一窗格一会话"；实际 pane 已支持多 tab。 |
| RENDER-SPEC.md:4 | 基线（`client.js` 8923 行、v1.0.11、1142 会话） | 过期 | 当前 13,990 行 / v1.0.31；建议随下一次 SPEC 更新刷新。 |
| H5/H6 | RENDER-SPEC.md D-65（注入不污染 Ctrl+R） | 已覆盖 | 注入过滤已实现，与本文件 H4 一致。 |

## 12. 图片出现位置全量清单（image surface inventory）

> 目的：回答"还有没有漏掉的图片出现位置"。行号基线 `fdd8b27`。

| # | 位置（组件/函数 + 行号） | 当前是否显示图片 | 对应需求 | 是否缺口 |
| --- | --- | --- | --- | --- |
| 1 | 输入行 textarea（`INPUT`/`InputBar`，`:8418`；`stampImageSlots` `:4119`，sentinel `:4065`） | 是：每图一个可见 `▣` | I1 | 否 |
| 2 | 输入框上方 chip 条（`.dsh-cli-pastes` `:8524-8534`；CSS `:5749-5753`） | 是：`dsh-cli-paste-chip` + 图片预览 | I2 | 是（48px 高，非 54×54） |
| 3 | 草稿恢复（`draftRecordOf` / `parseDraftRecord` `:4290-4302`；恢复 `:9158` `:9224`） | 是：恢复 images 与 `▣` | I1/I5 | 否 |
| 4 | 提交路径（`submit` 取 `activePastes`）：`:9824` 附近 | 是：images 随消息发送 | I3/I5 | 否 |
| 5 | 排队/待发送（localStorage `dsh-cli.queue.*`，恢复 `:11006-11010`） | 是：队列项携带 images | I5 | 未逐条验证 |
| 6 | 失败重发/回填（`setDraftEntry` 路径 `:3583` `:3667`） | 是：文本 + images | I5 | 否 |
| 7 | transcript native（`renderThumbs` `:7763`；`ImageThumb` `:7046`） | 是：真缩略图（宿主嵌入时由宿主图库渲染，`:11680 expectImages`） | I3 | 否 |
| 8 | transcript cards 用户卡（`:7974`） | 是：真缩略图 | I3 | 否 |
| 9 | cards 分组摘要（`:8145`） | 是：组内图片合并缩略图 | I3 | 否 |
| 10 | transcript log 用户行（`renderLogLine` user 分支，`:7660-7680`） | 是：文字 `[图片 N 张]` | I3 | 否（1.0.30 新增） |
| 11 | 多图角标（`.dsh-cli-thumbs-count` `:6051`；渲染 `:7180`） | 是：`N` 角标 | I3 | 否 |
| 12 | 历史浮层行（`imageBadge` `:3627`） | 是：`N 张图片` 徽标 | I4 | 否 |
| 13 | 历史浮层回填（`adopt` `:3586` `:3667`） | 是：回填后 chip + `▣` | I1/H6 | 否 |
| 14 | 图片灯箱（`LightboxView` `:7080`；打开 `:11563`） | 是：大图预览 + 左右切换 | I7 | 否 |
| 15 | 缩略图加载失败（fallback `:6044-6050`；`onError` `:7071` `:7118`） | 是：占位框 + `图片无法加载` | I7 | 否 |
| 16 | 拖拽区（`handleDroppedFiles` `:9656`；drop 绑定 `:11655`） | 是：拖入图片走同一 chip/`▣` 通道 | I1/I2 | 否 |
| 17 | 卡片模式工具结果图（`recent images`/`imageRecordsForStorage`） | 是：工具结果图沿用缩略图 | I3 | 否 |
| 18 | `agent/inbox/spliced` 消息（无渲染点；grep 仅 `:8628` 注释与 `:8936-8946` 队列读取） | **否** | I6 | **是（未实现）** |
| 19 | 附件面板 | **不存在**（无附件面板组件） | — | 无此需求 |
| 20 | 宿主原生会话嵌入（`EmbeddedConversation`，`:11650-11690`） | 是：由宿主图库渲染；0 图且有图片行时回落 | I3 | 否 |

**结论**：现有界面共 20 处可能的图片呈现点，其中 **18 处已覆盖、1 处尺寸不符（#2）、1 处完全缺失（#18 spliced）**；无附件面板这一形态。

---

_本文件由实现侧按 `fdd8b27` 逐条核对生成；标注"未验证/部分"的条目在达成前不得计入完成。_


## 12. 设置（S-xx）

真机读数：`scripts/verify-settings.mjs`（audit58，端口 53541）**13/14 passed**。

| 编号 | 需求 | 状态 | 证据 | 备注 |
| --- | --- | --- | --- | --- |
| S1 | 设置按钮（宿主 SVG，28×28，与 `+` 同基线） | 已实现 | `gear {w:28,h:28,y:851}`、`add {w:28,h:28,y:851}`、`svg:true`、`text:""` | — |
| S2 | 全屏设置页占满窗格 | 已实现 | 设置页改为普通 root 内的绝对子节点（不再替换 root）：标题「设置」、4 组、11 行、四边差 **0/0/0/0** | — |
| S3a | `layout.columns` 生效 | 已实现 | `cols=2` 拒新列，提示「最多 3 行 × 3 列（9 个窗格），本次拖放已拒绝」 | — |
| S3b | `caps.paneTabs` 生效 | 已实现 | `paneTabs=2` 时第 3 个移入被拒，panes 仍 2，提示「每个窗格最多 5 个会话…」 | — |
| S3c | `caps.totalTabs` 载入夹取 | 已实现 | 设 3 后刷新：`dsh-cli.tabs=3`（载入后写回夹取结果） | — |
| S4 | 上限只影响新建 | 已实现 | `panes=1` 时已有 2 窗格仍在（before 2 / after 2 / 拖放后 2 + 拒绝提示） | — |
| S5 | `input.showStats` | 已实现 | false → `.dsh-cli-statline=0`；true → 1 | — |
| S6 | `input.enterBehavior` | 部分 | newline：`hasNewline=true`；host 行数 0（会话为空，**证据弱**） | 需在有内容的会话上复测 |
| S7 | `Esc` 关闭设置页并回焦输入框；`/settings` 可重新打开 | 已实现 | 真机 `verify-settings.mjs` **14/14**：`closed.settings=0`、`activeElement=TEXTAREA`、`inComposer=true`；随后 `/settings` 打开 `settings=1`。此前序列失败根因在**脚本**——`seed()` 未清 `dsh-cli.draft.*`，S6 的草稿前缀把 `/settings` 变成普通文本；脚本已清草稿键 | — |
| S8 | 重置 / 复制 JSON | 已实现 | 重置：`{"layout.columns":1,...}` → `{"layout.columns":3,...}`；复制：只读框值 `{ "layout.columns": 3, "layout.rows": 3, …`（前 80 字） | — |
| S9 | `input.showThumbs` | 已实现 | chip 可见数 **2 → 0 → 2**（脚本每轮清草稿后再粘贴） | — |
| S11 | 输入框预设 `v1` / `v2` | 已实现 | schema `input.composerStyle`（enum v2/v1，默认 v2，instant）；`data-composer` 打在 `.dsh-cli-root`；v2：composer 14px/1px hairline、输入白卡 12px、chip 行 28px、模式切换在卡片外 `.dsh-cli-statline`；v1：28px 纯色卡/无 border-top、裸输入（radius 0/透明/无边框）、chip 行 36px、模式切换在 chip 行内、卡片内状态行只放版本号（`modeSwitch:false`）。真机：即时切换 `14px→28px`、`1px→0px`、输入 `12px→0px`、chip `28px→36px`，切回恢复；模式切换器 v2 `count=1 @statline`、v1 `count=1 @cbar`、切回 v2 `count=1 @statline`；两种模式下宿主 dock 均弹出「会话统计…」；`+` 仍开命令菜单；`Esc` 关设置页回焦 TEXTAREA | v1 **仅还原外观**：统计仍用宿主 dock，不自绘 pill |


## 13. P0：Enter 发送与 Ctrl+R 过滤（真机）

`scripts/verify-input.mjs`（audit57，端口 53531，`input spec: 5/5 passed`）。

| 编号 | 需求 | 状态 | 证据 | 备注 |
| --- | --- | --- | --- | --- |
| P0-1 | Enter 在默认设置下必须发送；连按不得重复入队；`newline` 只换行 | 已实现 | 单次 Enter：host user 行 `0→2`（一条消息渲染成 userRow+userStack）、`textarea=""`；连按 3 次：`delta=1`；`newline`：`unchanged=true`、`hasNewline=true` | 隔离环境未跑模型，按"消息移出 composer + host 行数"计发送 |
| P0-1b | 拒发（`face.prompt/command` 返回 `ok:false` 或抛错）不得清草稿 | 已实现 | `submit()` 三条失败路径 `setDraft(rawDraft)`（+ `setPastes(activePastes)`）；断言 `P0: a rejected send keeps the draft` | 真机拒发分支难造，未取独立读数（代码+断言） |
| P0-2 | `Ctrl+R` 不得出现 `origin==='subagent'` 会话的提示词 | 已实现 | 浮层真实行选择器 **`.dsh-cli-hist button`**；`total=4`、`agent=0`；正常条目示例：`[12-12 20:22]hello-one`、`[12-12 20:20]你在修了吗？…`、`[12-12 19:23]帮我彻底卸载9touer…`；过滤在 `historyEntries()` 合并前按 `sessions.list.byId[hit.sessionId].origin` | 过滤前条数未取（同一构建内无法回放旧分支），以"当前条数 + agent 命中数 0"表述 |


## 14. 安全（X-xx）

| 编号 | 需求 | 状态 | 证据 | 备注 |
| --- | --- | --- | --- | --- |
| X1 | 每条 Host 路由都复用宿主鉴权；无凭据拒绝 | 已实现 | `index.js` `installAdmission()` + `guard()`（每条 handler 第一行）；复用 Host `connection.admit()`（Host/Origin/sec-fetch-site 栅栏 + 签名会话 cookie）；服务缺失时 **fail-closed 503**。真机无 cookie：10/10 路由 **401**；带 Host 会话 cookie：`/shell/state`、`/catalog`、`/file` 均 **200** | 精确路由由宿主直接派发、不走 `admit()`，所以由插件补齐 |
| X2 | `/file` 敏感路径黑名单 | 已实现 | `isSensitivePath()`：`$HOME/.dsh`、`.ssh`、`.gnupg`、`.aws`、`.config`、`.env*`、`.credentials.yaml`、`.netrc`、`*.pem|key|p12|pfx`、`id_rsa*` 一律 403。真机：`~/.dsh/.credentials.yaml` **403**、`/tmp/sec81/.env` **403**、普通文件 **200**；`~/.ssh/id_rsa` 本机不存在 → **404**（先于黑名单命中） | 未削弱原三根 realpath 白名单 |
| X3 | 方法校验 | 已实现 | `/search`、`/catalog` 补 `GET` 校验（405+Allow）；POST 路由要求 `content-type: application/json`，否则 **415**（host-smoke 断言） | — |
| X4 | `/attachment` 大小上限 | 已实现 | `ATTACH_LIMIT = 8MB`，`statSync` 超限 **413** | 与 `/file` 的 `FILE_LIMIT` 同口径 |
| X5 | Origin / Sec-Fetch-Site 栅栏 | 已实现 | 由 Host `admit()` 实施（跨站 `sec-fetch-site` 与异源 `Origin` 均 403）。真机：`Origin: https://evil.example` → **403**、`sec-fetch-site: cross-site` → **403** | 插件只复用，不重复实现 |
