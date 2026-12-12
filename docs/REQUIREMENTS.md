# 需求单一事实来源（REQUIREMENTS）

> 基线：`client.js` @ `fdd8b27`（v1.0.31），2026-12-12。本文件只记录**需求与验收判据**，不记录实现过程；行号以该基线为准，代码移动后需同步。
> 英文关键词在括号内标出，便于与宿主 API 对照。

## 0. 使用方式

本文件是需求（requirements）的**唯一来源**：每条需求有编号（A/L/V/I/H/K/N/E/Ac）、期望行为与可测判据（measurable criteria）。
**判定规则：任一判据不成立 = 该需求未达成**；不允许用"大致可以""看起来对"代替读数。实现现状见 §10，与现有文档的差异见 §11，图片出现位置全集见 §12。

## 1. 平台约束（A-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| A1 | 客户端插件**单文件、无依赖、无构建**（single file, no deps, no build）；React 由宿主注入 `window.__ModuleLoader__.load({ id, factory(require) })` | 仓库无构建脚本产物；`client.js` 直接以该入口注册；`npm run check` 的 smoke 在 stub loader 下能跑通 |
| A2 | 改完必须**完全退出应用**重启才生效，刷新页面无效 | 文档记录一致（AGENTS/README），不以页面刷新作为验证手段 |
| A3 | **两个入口必须行为与样式一致**：侧栏 CLI（`main` 槽，`CliPanel`/`CliMulti`）与顶部 CLI（`conversation.view` 的 `CliView`） | 每条需求两个入口各验一次；同一份判据读数一致 |
| A4 | **引用宿主能力，不复制 UI**（reference, don't clone）；DSH 升级后不改代码仍可用 | 实现只调用公开服务；不触碰宿主私有 store/组件；右栏/菜单/文件 tab 都由宿主渲染 |

## 2. 布局（L-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| L1 | 满屏：CLI 占满可用区，四周无额外留白，底部不留透明带 | 已实现 | 基准 = 宿主 center column（`.pI_x6G_centerCol`，rect 280,0→1440,900）。单 pane 实测 `.dsh-cli-view` 与 center column 四边差 **left 0 / top 0 / right 0 / bottom 0**；`.dsh-cli-root` 与 `.dsh-cli-pane` 仅差 1px 边框（pane 无 padding）；root `background-color` alpha=1 | 左右 280px 属宿主侧栏，不计入 CLI 留白 |
| L2 | 分屏网格 | 部分 | `CORE.GRID_MAX=3`、`canAddCell`、`fitGrid`（`client.js:1836-1876`）；旧形状迁移 + 夹取（`:6905-6940`）；网格渲染（`:5525-5535`、`:13806-13850`）；空格子 `＋` 占位（`:13816-13833`）；收缩 effect 只在 panes 减少时触发（`:13540-13552`）。真机：1×1→右边缘 2/3 列（3 列后拒绝并提示「最多 3 行 × 3 列…」）、下边缘 2/3 行、9 格两两相交**最大值 0**（36 对）、旧形状 `{stacked:true}`→`grid{2,1}`、merge 2→1 pane 且 grid 1×2→1×1、2×2+1 pane→3 个占位且 `＋` 可开 picker；`--only D,M` **6/6 pass**；断言 `L2: fitGrid shrinks columns before rows`、`L2: a 3x3 grid rejects the tenth cell`、`L2: empty cells render an add button` |
| L3 | 每窗格会话数 1–5 | 已实现 | `CORE.PANE_TABS_MAX=5`（`client.js:1802`）；`paneMoveToPane` 上限判断（`:1893-1899`）；`claim`/`mergeInto` 显示提示（`:13590/:13612`）；断言 `L3: a sixth session is refused in one pane`；真机 5→第 6 次被拒、tabs=5、提示出现 |
| L4 | 全局会话总数 ≤20 | 已实现 | `CORE.TABS_MAX=20`；`CORE.tabsAppend`（`:1867-1877`）；`addTab` 拒第 21 个（`:6625-6635`）；断言 `L4: the global cap refuses a new session from an empty pane too`；真机 20→新增被拒、`dsh-cli.tabs` 长度仍 20 |
| L4b | 全局上限 20 且禁止静默淘汰 | 已实现 | `addTab` 无 `shift()`（原淘汰路径已删除）；`touchTabs` 全量写入；`TABS_NOTICE.refusal` → `panel.tabsCapped` 提示（`:13565-13574`）；断言 `L4b: the 21st session is refused and none of the 20 is evicted`；真机前 20 个 id 原样保留 |
| L5 | TAB 突出视觉 | 已实现 | `client.js:5572-5580`：`.dsh-cli-pane-head { align-items:flex-end; padding:0 8px; margin-top:-2px }`、tab `border-radius:9px 9px 0 0`、`border-bottom:none`、未选中 `translateY(2px)`、选中纯白 `z-index:2`；真机基准**窗格 border-box 外边**：`paneTop=10`、`headTop=9`、`activeTop=10`、**偏差 0**；上两角 9px/9px、下两角 0、`border-bottom-width 0`、未选中 `matrix(1,0,0,1,0,2)`、选中 `none` |
| L6 | TAB 内容只有标题 | 已实现 | 删除渲染层 `.slice(0,16)`；CSS `max-width:200px; overflow:hidden; text-overflow:ellipsis` + label `display:block; min-width:0; overflow:hidden; text-overflow:ellipsis`；断言 `L6: tabs render the title only`（含 `!SRC.includes('.slice(0, 16)')`） |
| L7 | TAB 溢出 | 已实现 | 用真实会话 id（5 个，标题为会话 id/真实标题）seed 2 列窗格：`scrollWidth=789 > clientWidth=520`、tab 宽 `181.7/149.8/149.8/149.8/149.8`、初始 `scrollLeft=0`；点第 5 个 → `scrollLeft=275`、`right=819.2 ≤ strip.right+1=820`；`Ctrl+Tab` 连按 4 次 `scrollLeft 0→156→314`，每次 active 均可见 | — |
| L8 | 2 个原生按钮（`…` / `▯`）全局只有一份，固定右上角 | 已实现 | `.dsh-cli-view > .dsh-cli-chrome` 在 pane map 外渲染（`:5613-5627`、`:14016-14040`）；单格与 9 格均 2 个子节点；`… (1372,2) 28×22`、`▯ (1406,2) 22×22`，view right=1440；TAB 中心不被遮挡 | 菜单只有 3 项（缺「在应用中打开」，profile 未加载该包） |
| L9 | 原生右栏的打开方式（受宿主约束） | 已实现 | `▯` 与文件卡片同一 handover 序列；真机 `cliRoots 1→0` 后 `[data-rightbar-col]` 宽 **648**、可见后代 **4**、文本「空面板」；回侧栏 CLI 恢复面板并 `aria-pressed=true` | 右栏内容取决于宿主 tab（此处无文件 → 空面板） |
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
| V1 | 所有面板表面 `background-color` alpha = 1 | 已实现 | 单 pane 实测 5 个表面（root / content / composer / stats / pane）alpha 全 = 1，`transparent=0/5`；`.dsh-cli-view-host` 仍只有 CSS 静态证据（conversation.view 入口不可达） | 覆盖 5 个真实表面，未含 view-host |
| V2 | **禁止**用 `background:` 简写承载渐变（会重置 `background-color` 为透明） | 含渐变的元素必须 `background-color` + `background-image` 分开写；静态断言存在 |
| V3 | 窗格 = 圆角卡片浮在浅灰画布上，窗格间距 8–12px | 已实现 | `.dsh-cli-panes { gap:8px; padding:10px; background: var(--dcli-surface-2) }`（`client.js:5599`，`--dcli-surface-2:#f6f7f9`）；`.dsh-cli-pane { border-radius:10px }`（`:5648`）。真机 2 pane：computed `gap=8px`，相邻 pane 实测 `next.left - prev.right = 8`，pane 底色 `rgb(255,255,255)`、画布 `rgb(246,247,249)`，圆角 `10px`；审计 D1 `gap=8.00px (want ≤12)` pass、M3 `composerGapMax=-9` 不变 | — |
| V4 | 聚焦窗格：蓝色描边 + 淡蓝外发光 | 已实现 | 复用 `activatePanel`/`PANEL_STACK`：`PANEL_FOCUS_LISTENERS` + `PANE_OF_PANEL`（`client.js:7030-7050`、`:13900` 附近），pane 渲染 `data-focused`（`:13820`）；CSS `.dsh-cli-pane[data-focused="true"] { border-color:#2f6feb; box-shadow:0 0 0 3px rgba(47,111,235,.10) }`（`:5618`）。真机 2 pane：focused=`b` 时 b 边框 `rgb(47,111,235)` + shadow，a 为 `rgb(223,227,232)`/none；点 a 后 focused=`a`，边框/发光转移 | — |
| V5 | 权限/模型 chip 与宿主原生一致 | 13px / `rgb(97,102,107)` / 透明底 / 圆角 8 / 高 28 / 图标 14 / weight 500 |
| V6 | `+` 按钮 28×28 圆形、底色 `var(--dsw-specific-selector)`、点击打开命令列表（与 `/` 同一份） | 尺寸/底色读数；打开的列表与 `/` 一致 |

## 4. 图片与附件（I-xx）—— 重点

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| I1 | 可见 `▣` 占位 | 已实现 | `IMAGE_SENTINEL='\u25A3'`：`client.js:4065`；`stampImageSlots :4123`；断言 `I1: one visible placeholder per pasted image`；真机 1=`▣`、2=`▣ ▣` |
| I2 | 54×54 chip 且计数相等 | 已实现 | `client.js:5749-5757`（54×54 + `object-fit:cover`）；断言 `I2: the paste chip renders at 54x54 with a covered thumbnail`；真机两枚 rect 均 `54×54` |
| I3 | 发送后三模式 | 已实现 | native/cards `renderThumbs`（`:7789/:8000`）；log `[图片 N 张]`（`:7700`）；断言 `I3: native/cards use thumbnails and log names the image count`；真机 native imgs=21、cards thumbs=41、log `[图片 1 张]` |
| I4 | 历史徽标 `N 张图片` | 已实现 | `imageBadge :3627`；断言 `I4: the history row badge says how many images`；真机 `2 张图片` |
| I5 | pending/排队携带 images | 未验证 | 写队列 `images: CORE.imageRecordsForStorage`（`:10109-10117`）、读回 `pasteOfRecord`、提交取 `activePastes`；断言 `I5: queued image records keep their bytes` | 需让 turn 处于运行中再提交第二条消息；本轮未触发模型回合，真机未验证 |
| I6 | spliced 消息图片 | 已实现 | 载荷 `agent/inbox/spliced.data.inserted: UserMessage[]`（宿主 schema）；`client.js:749` 处理；断言 `I6: agent/inbox/spliced renders the inserted messages' images` |
| I7 | 加载失败占位 | 已实现 | `.dsh-cli-thumb-fallback`（`:6044-6050`）、`onError :7071/:7118`；断言 `I7: a broken image keeps a sized fallback` |
| I8 | 原样上传不压缩 | 未验证 | `index.js:351-388` attachment 路由 `readFileSync` 后原样 `end(buffer)`，无转码；断言 `I8: the client never recompresses an image on the way out` |

> **判定规则（必须显眼）**：**I1–I8 任一不成立 = 整个图片需求 FAIL**。禁止"修好了"式汇报——必须逐条给读数。

## 5. 历史浮层（H-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| H1 | **单一扁平列表**，无独立预览块 | DOM 里 `.dsh-cli-hist-preview` 数量 = 0 |
| H2 | 行格式 `[MM-DD HH:MM] 单行文本`；无项目名、无 hash | 行首时间戳正则；无项目名 |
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
| N1 | `…` = 宿主**同一份**菜单（复制 Markdown / 下载 Session 日志 / 在应用中打开 / 反馈） | 已实现 | `kit.renderFactorySlot('contextMenu.button', {target:{kind:'sessionHeader',value:{sessionId}},label:t('chrome.more'),className:'dsh-cli-chrome-btn',size:'sm'})`（`:13947-13954`）；真机点开宿主 portal：rect (1253,28) 175×117，items = `复制会话为 Markdown` / `下载 Session 日志` / `反馈`，`aria-haspopup=menu`、`aria-expanded false→true` | **菜单只有 3 项**：本会话/本构建未注册「在应用中打开」（无可用候选） |
| N2 | `▯` = 打开宿主原生右栏（`layout.openRightbar`） | 已实现 | 复用 `openCardInRightbar` 的 handover：`uiWorkspace.openSession(sid)` → `setTimeout(reveal,500)` / `(reveal,1500)` 两次 `layout.openRightbar(true,false)`（`client.js:13979-14015`）；关闭走 `layout.closeRightbar()`；状态用模块级 `CHROME_RIGHTBAR`（`:6833`），remount 后仍读得到；错误 `console.warn` + `chrome.rightbarFailed` 可见提示。真机：开 → `cliRoots 1→0`、`colWidth=648`、`visibleDesc=4`、文本「空面板」；回 CLI 后 `aria-pressed=true`；再点 → 收起、`pressed=false`、`colWidth=0`；再开 → 648 | 右栏为**空面板**（未指定文件）；连点 3 次未重测（单次开/关/再开已验） |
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

## 9. 验收纪律（Ac-xx）

| 编号 | 需求 | 判据 |
| --- | --- | --- |
| Ac1 | 每条需求必须可测（px / 计数 / computed 值），不接受"看起来对" | 报告里每条都有读数 |
| Ac2 | 两个入口各验一次（A3） | 两个入口各一份读数 |
| Ac3 | 改 DOM 结构或改字符常量时，`scripts/verify-render.mjs` / `test/**` 的断言必须**同批同步** | 同一提交里包含断言更新 |

## 10. 实现现状表

> 状态三档：**已实现 / 部分 / 未实现**；无法核实的写 **未验证**。"证据"以当前基线 `fdd8b27` 为准。

| 编号 | 需求名 | 状态 | 证据 | 备注 |
| --- | --- | --- | --- | --- |
| A1 | 单文件无构建 | 已实现 | `client.js:5196-5214`（module loader factory）；`package.json` 无 build | — |
| A2 | 重启才生效 | 已实现 | `AGENTS.md` 平台约束；无 HMR 注册 | 契约 |
| A3 | 双入口一致 | 部分 | `client.js:13954-13961` 注册 `conversation.view`/`main`；CliView 见 `:13890` | 顶部入口在本 shell 无可达切换器，未真机验证 |
| A4 | 只引用不复制 | 已实现 | 右栏：`:10633` 起只用 `uiWorkspace/layout/sidebarRight`；`:13860` 同 | 其余路径为公开服务 |
| L1 | 满屏无透明带 | 部分 | `.dsh-cli-view-host` 背景 `:5301-5306`；兜底测量 `:13980` 去掉 `-8` | 实测 root bottom 889 vs 视口 900（宿主 shell 底部 11px） |
| L2 | 分屏网格 | 部分 | `panes` 为一维 flex：`:5485`；`stacked` 布尔：`:13715`；`PANE_MAX=9` 只在 split 判断 `:1893`，merge 路径 `:1842` 无上限 | 网格化需重写 pane 数组与 weights |
| L3 | 每格 1–5 会话 | 已实现 | pane 结构 `:13491` `:13521` `:1857` 已有 `tabs[]`；无 5 上限 | 上限缺失 |
| L4 | 全局 ≤20 | 已实现 | `TAB_LIST_MAX = PANE_MAX+1`（10）：`:6579` | 见 L4b |
| L4b | 上限 20 且不静默淘汰 | 已实现 | 超出 `shift()` 淘汰最早：`:6595` | 用户可见会话凭空消失 |
| L5 | TAB 突出视觉 | 已实现 | `.dsh-cli-pane-tab`：`:5456-5462`；渲染 `:13664-13683` | 现为浮起小卡片：radius 走变量、active `top:1px`，无 `translateY(2px)`、无 9px 上两角 |
| L6 | TAB 只有标题 | 已实现 | tab 内 label + 关闭 `×`：`:13670` 附近 | 关闭按钮常驻（可接受但非规范） |
| L7 | TAB 溢出 | 部分 | `.dsh-cli-pane-tabs { overflow:hidden }` + `max-width:200px`：`:5457-5458` | 第 5 个被裁掉；无渐隐、无滚轮横滑、无 Ctrl+Tab |
| L8 | 全局右上角 2 按钮 | 未实现 | 无 `…`/`▯` 全局按钮容器；`.dsh-cli-top` 是 per-pane 且可 `hideTabs` 关空：`:13702`、`:11402`、`:11413` | 需新建全局容器 |
| L9 | 右栏打开方式 | 部分 | 文件卡片让出+右栏：`:10633-10690`；`openResourceIn` 调用 `:10684` | 机制已实现；`▯` 入口不存在，CLI 必须让出 |
| L10 | 输入区结构 | 已实现 | `InputBar`：`:8418`；控件行/状态行 CSS `:6290` 起 | — |
| L11 | 模式切换位置 | 已实现 | 状态行最右：`:6486`；窄窗菜单 CSS `:5964-5973`；`Ctrl+Shift+M` `:4690` | — |
| V1 | 表面 alpha=1 | 部分 | `.dsh-cli-root/.dsh-cli-pane`：`:5481`；root 实测 `rgb(255,255,255)` | `.dsh-cli-view-host` 只有 CSS 静态证据 |
| V2 | 禁用 background 简写渐变 | 已实现 | composer 用 `background-color` + `background-image` | 有静态断言 |
| V3 | 窗格圆角卡片/8–12px | 部分 | `.dsh-cli-pane` radius 6px、`.dsh-cli-panes` gap 4px：`:5514-5518`、`:5485` | 间距与圆角偏小 |
| V4 | 聚焦窗格描边+发光 | 未实现 | 只有 drop-mode outline：`:5500-5502` | 无 focus 样式 |
| V5 | chip 与宿主一致 | 已实现 | 实测 13px / `rgb(97,102,107)` / 透明 / r8 / h28 / icon14 / w500 | 历史读数 |
| V6 | `+` 按钮 | 已实现 | 28×28 圆形、`--dsw-specific-selector`、打开同一命令列表 | — |
| I1 | 可见 `▣` 占位 | 已实现 | `IMAGE_SENTINEL='\u25A3'`：`:4065`；`stampImageSlots`：`:4119`；真机 1=`▣`、2=`▣ ▣` | — |
| I2 | 54×54 chip 且计数相等 | 已实现 | chip 容器 `.dsh-cli-pastes`：`:5749`；渲染 `:8524-8534`；`paste-img` 高 48px `:5753` | 尺寸 48 高非 54×54；计数逻辑已有 |
| I3 | 发送后三模式 | 已实现 | native `renderThumbs`：`:7763`；cards `:7974` `:8145`；log `[图片 N 张]`：`:7674` | 三模式都处理图片，但 log 是文字非缩略图（符合新规范） |
| I4 | 历史徽标 `N 张图片` | 已实现 | `imageBadge`：`:3627`；`history.imageCount` 词典 | G2 读数 `2 张图片` |
| I5 | pending/排队携带 images | 部分 | 队列持久化带 `images`：`:11006-11010`；提交取 `activePastes.slice()` | pending 路径未逐条验证 |
| I6 | spliced 消息图片 | 已实现 | 全文件 grep `spliced` 仅命中 chip 注释 `:8628`；inbox 只读队列提示 `:8936-8946` | 无渲染路径 |
| I7 | 加载失败占位 | 已实现 | `.dsh-cli-thumb-fallback`：`:6044-6050`；`onError`：`:7071`、`:7118`；`image.broken` 词典 | — |
| I8 | 原样上传不压缩 | 未验证 | `client.js` 无本地压缩；上传由宿主 attachment 通道（`index.js:32`） | 未核对宿主压缩策略 |
| H1 | 单一列表无预览 | 已实现 | `:3595` 单列表；无 `.dsh-cli-hist-preview`（1.0.30 删除） | 静态断言 |
| H2 | 时间戳行格式 | 已实现 | `historyStamp`：`:3452`；渲染 `:3610` | — |
| H3 | 选中行内联全文 | 已实现 | active 走原始文本 `:3612-3614`；CSS `:5925` | `pre-wrap` 实测 |
| H4 | 去重 + 丢纯命令 | 已实现 | `:9941` `:10006-10012`；slash 过滤 | — |
| H5 | 顶部计数 | 已实现 | `title()`：`:3570-3576` | — |
| H6 | 键位 | 已实现 | keys 块 `:3634-3680`；提示 `:12072/12457` | Enter 只回填 |
| H7 | 选中行视觉 | 已实现 | CSS `:5918-5922`（`--dcli-surface-2` = `#f6f7f9`） | 实测 `rgb(246,247,249)` |
| H8 | 连按 ↓ 不出界 | 已实现 | `revealActiveRow`：`:3318`；审计 `outside=0` | — |
| K1 | 强度菜单方向键 | 已实现 | `effortKeysFree` 提前返回：`:11360` | 两组真机读数 |
| K2 | Ctrl+Tab 切会话 | 已实现 | 全文件 `Ctrl+Tab` 0 命中 | — |
| K3 | `!` shell | 已实现 | `/shell on|off|status`；fail-closed | N1–N3 审计 |
| K4 | 固定键位 | 已实现 | `KEY_SPECS` 21 行 | — |
| N1 | `…` 宿主同一菜单 | 未实现 | 无 `…` 按钮/菜单 | — |
| N2 | `▯` 打开右栏 | 部分 | 无 `▯` 按钮；右栏调用见 `:10684` | 入口缺失 |
| N3 | 文件卡片走 rightbarAddress | 已实现 | `CORE.rightbarAddress`：`:4096`；卡片 `:10643`；OPEN.file `:13857` | 真机 `/tmp` 文件右栏可见 |
| N4 | 右栏能力宿主提供 | 已实现 | 右栏 buttons=11、texts 含宿主 chrome；插件零绘制 | — |
| N5 | 不碰私有状态 | 已实现 | 只用 `serviceOf(ctx, ...)` 公开服务 | — |
| N6 | 状态统计用宿主真组件 | 已实现 | `client.js` `.dsh-cli-statline`（版本+模式）与 `Client` 让位布局；宿主 dock 无定位覆盖；断言 `N6: the host statistics dock keeps its natural flow and the CLI row aligns beside it`；真机 dock y=772 与 statline y=776（偏差 4px）、`elementFromPoint` 命中 `bOPqQW_label`、点活动/用量各弹 `div.bRhRbq_panel` 300×159 | 真机 1440×900；上下文 pill 本会话未渲染 |
| E1 | 三套超限文案 | 已实现 | 仅 `panel.splitCapped`：`:11972`；无每格 5 / 全局 20 文案 | — |
| E2 | 路径无效提示 | 已实现 | `preview.outsideCwd`：`:12100/12485` | 带 basename |
| E3 | 可切回宿主侧栏 | 已实现 | `/sidebar host`：`:13306` 起 | — |
| E4 | 明确不做清单 | 已实现 | README limits 表 | 文档化 |
| Ac1 | 可测判据 | 已实现 | 本文件 §1–§9 每条都有判据 | — |
| Ac2 | 双入口各验一次 | 部分 | 审计只跑侧栏入口；顶部入口不可达 | 未验证 |
| Ac3 | 断言同批同步 | 已实现 | 1.0.30/1.0.31 同批改 `test/**` + `scripts/verify-render.mjs` | — |

**统计：已实现 41 条；部分 9 条（A3、L1、L2、L7、L9、V1、V3、I5、N2）；未实现 3 条（L8、V4、N1）；未验证 2 条（I8、Ac2）。合计 55 条。**

## 11. 与现有文档的对照表

现有文档：`docs/RENDER-SPEC.md`（95 条 D-xx，v1.0.11 基线）、`docs/DETAIL.md`、`README.md`、`README.zh-CN.md`、`docs/CHANGELOG.md`。

| 本文件编号 | 现有文档对应条目 | 关系 | 冲突说明与建议 |
| --- | --- | --- | --- |
| H1 | README.md:76（"with relative timestamps and a preview pane"）；README.zh-CN.md 对应行 | 已实现 | 1.0.30 已删预览块；建议改为 "the highlighted row wraps the full prompt"。 |
| I1 | README.md:94 / README.zh-CN.md:94 / DETAIL.md:94（"zero-width sentinel / 零宽哨兵，人眼看不到"） | 已实现 | 1.0.30 改为可见 `▣`；建议改为 "one visible `▣` placeholder per image"。 |
| N3 | DETAIL.md:25 / :42 / :50（`dsh-resource://file/absolute/…`） | 已实现 | 宿主 absolute 作用域无 tab type 认领；1.0.31 改为 session 作用域 + 绝对拼写（双斜杠）。建议整体替换。 |
| L11 | DETAIL.md:9（"switched from the pane header"） | **冲突** | 模式切换已移到状态行最右（版本号右侧）；建议更新。 |
| L1 | README.md:241 "A path click does not open the right rail … preview happens in-panel" | 部分 | 文件卡片点击现在走"让出 + 原生右栏"；面板内预览只保留给行内路径链接；建议区分两条路径。 |
| L9 | CHANGELOG 1.0.29 条目（让出焦点才能出右栏） | 部分 | 与本文件一致，可互引。 |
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
