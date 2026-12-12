# RENDER-SPEC · 三模式渲染规格（原生 / 卡片 / 日志）

> 状态：**规格（spec）**，不是提案。本文件是后续实现与审计的唯一依据；实现必须逐条对齐 §3，审计按 §6 的 D-xx 判定。
> 测量基线：`client.js`（13,990 行，v1.0.31，测试断言 1,368：core 401 / registry 493 / render 474）、`~/.dsh/sessions/**/session.v4.jsonl.zstd` + `/tmp/dsh-audit/sessions` 共 **1142 个会话文件、696594 行、510454 条可解析 entry**（2026-12-10 实测）。
> 尺寸单位一律 px；颜色优先 `--dsw-alias-*`，本插件自有 token 写 `--dcli-*`，都没有的写具体色值。

---

## 1. 三种模式的定位

| 模式 | 给谁 · 干嘛 | 一句话区别 |
| --- | --- | --- |
| **原生 native**（默认） | 要**读完整答复**的人：长文、表格、代码、图片。形态对齐宿主对话窗（DSH chat surface）。 | 唯一使用**富文本 markdown + 比例字体 14/24 + 右侧圆角气泡**的模式；工具调用是 24px 紧凑行，不出现终端前缀。 |
| **卡片 cards** | 要**扫读与引用**的人：一屏看清几轮问答，逐块批注/复制。 | 只有**用户消息与 assistant 正文**各自成一张 1px 边框、8px 圆角卡片；工具/输出/状态行不是卡片，退回单行日志行。 |
| **日志 log** | 有**终端肌肉记忆**的人（**参照 Claude Code CLI，字节级对齐**）：`❯` / `⏺` / `  ⎿ ` 形状，13/20 等宽。 | 唯一使用**终端前缀 + 等宽字体 + 连续工具行折叠成一组**的模式；行模板、缩进列、颜色语义**照抄 Claude Code 实测值**（见 §3.0），不自创。 |

### 1.1 三者共享什么

- **共享：只有原始数据层**。`rowsOfEntry` + `buildRows` 的 8 种 `tone`（`user` / `assistant` / `reason` / `tool` / `edit` / `output` / `error` / `dim`）是三者唯一共同输入；`row.full`、`row.diff`、`row.images`、`row.seconds`、`row.turn` 是唯一共用字段。
- 共享的纯函数：`stripAnsi` / `ansiSegments` / `linkify` / `countLines` / `shortNumber` / `previewArguments` / `editSummaryOf` / `scrollSnapshot`；行窗口上限 600 行（`buildRows` 的 `limit`）。
- 共享 chrome：滚动容器 `.dsh-cli-flow`、列 `.dsh-cli-column`、模式切换器、输入行、状态行、浮层、快捷键。

### 1.2 三者**不**共享什么

| 维度 | native | cards | log |
| --- | --- | --- | --- |
| 字体 | `-apple-system, system-ui, …, sans-serif`，14px | `inherit`（宿主 UI 字体），13px | transcript 13px（根 chrome 12.5px），等宽由 `--dcli-mono` 提供 |
| 行高 | 24px（正文），气泡 22px | `--dcli-lh` = 1.6 | 20px（12.5 × 1.6） |
| 终端前缀 `❯ ⏺ ⎿ ⋯` | **禁止** | 保留（meta 行） | **必须** |
| markdown 解析 | 用（`markdownBlocks`） | 用（同一个 `markdownBlocks`） | 不用（纯文本 + ANSI） |
| 代码围栏 | `dsh-cli-native-code`（语言条 + 复制） | 同一个围栏组件（同名 class） | `<pre>` 原样 |
| 折叠策略 | 思考/输出默认折叠，工具头常显 | 与日志行一致（`details`） | 工具/输出/编辑整组默认折叠 |
| 分组 | 不分组 | 连续同 tone 合卡（`groupRows`） | 连续 `tool|output|edit` 合组 |
| 容器 | 无边框 | 1px 边框卡片 | 无边框 |

---

## 2. 输出信息清单（核心表）

宿主真实事件共 **50 种**（实测 `entry.type` 频次），工具名 **44 个**。下表把"能变成一行/一块的东西"归并成 26 种信息类型；频次列是实测原始事件数，用于排优先级。

| 编号 | 信息类型 | 触发来源（事件 type / 字段） | 关键字段 | 数据是否拿得到 | 实测频次 |
| --- | --- | --- | --- | --- | --- |
| INFO-01 | 用户消息 | `user/message`，`data.source.kind === 'user'` | `content[].text`、`time` | 拿到 | 3737 |
| INFO-02 | 用户消息带图片 | 同上，`content[].type === 'image'` | `attachment.attachmentId`(`sha256:…`)、`mediaType`、`width`、`height`、`bytes`、`name` | 拿到（含原始文件名），二进制走 `/api/dsh-cli/attachment?sha=` | 413 |
| INFO-03 | assistant 正文 | `assistant/message`（`content[].type='text'`）+ 流式 `assistant/chunk`(`text-delta`)、`text-chunks`、`transient assistant/live-chunk` | `message.content[].text`、`streaming` | 拿到 | 77147 / 25972 / 4000 |
| INFO-04 | 思考 | `assistant/message`(`type='reasoning'`)、`reasoning-chunks`(`texts[]`)、`chunk.type='reasoning-delta'` | `content[].text`、`chars` | 拿到（正文）；**思考耗时拿不到** | 55123 + 14594 |
| INFO-05 | 工具调用 · Bash | `tool/call`，`data.name === 'bash'` | `arguments`（**JSON 字符串**：`command`、`description`） | 拿到 | 32603 |
| INFO-06 | 工具调用 · Read | `tool/call`，`name === 'read'` / `read_image` | `arguments.file_path`、`offset`、`limit` | 拿到 | 21520 + 1726 |
| INFO-07 | 工具调用 · Edit/Write | `tool/call`，`name ∈ {edit, write, str_replace_editor, create_file}` → `editSummaryOf` | `arguments.file_path`、`old_string`、`new_string`/`content` | 拿到（diff 为**推导**值，见 §5.3） | 16972 + 2252 |
| INFO-08 | 工具调用 · Grep/Glob | `tool/call`，`name ∈ {grep, glob}` | `arguments.pattern`、`path`、`glob` | 拿到 | 4688 + 2946 |
| INFO-09 | 工具调用 · Web | `tool/call`，`name ∈ {web_search, web_fetch, mcp__exa__*, mcp__web-search-prime__*, mcp__glm-web-reader__*}` | `arguments.query` / `url` | 拿到（标题/引用列表要解析结果正文，为**部分**） | 83+58+35+32+22+2 |
| INFO-10 | 工具调用 · Task/子智能体 | `tool/call`，`name ∈ {subagent, subagent_fork, send_message, wait_agent, list_agents, interrupt_agent}`；`subagent/catalog`、`subagent/descriptor` | `arguments.description`、`prompt`；catalog `childId/label/mode` | **部分**：子会话正文在子 session 文件里，本面板拿不到 | 452+528+4965+8+61+2 / 960 |
| INFO-11 | 工具调用 · 其他 | 其余所有 `tool/call` | `name`、`arguments` | 拿到 | 约 30 个工具 |
| INFO-12 | 工具结果 | `tool/result` | `message.content[].text`、`message.isError`、`meta.cwd`、`step`、`turn` | 拿到 | 106077 |
| INFO-13 | diff | 由 INFO-07 的 `arguments` 推导（`editSummaryOf`） | `added`/`removed`（行数）、`diff[]`（≤200 行） | **部分**：不是宿主权威 diff，无 hunk 上下文 | 同 INFO-07 |
| INFO-14 | 错误 | `tool/result`（`message.isError` / `data.error={code,name}`）、`turn/end`（`reason.kind ∈ {error, aborted, interrupted}`） | `code`、`name`、`reason.kind` | 拿到 | 1247 / 4436+226+123+35 |
| INFO-15 | 命令输出 | `tool/result.text`（Bash 实际输出，含 ANSI） | 正文、行数 | 拿到（ANSI 由 `ansiSegments` 解析） | 106077 |
| INFO-16 | 子智能体卡片（运行中/耗时） | `job/registered`（已消费） + `job/settled`（已消费）（`owner=subagent`）+ `user/message`(`source.kind='subagent-settled'`) | `jobId`、`label`、`kind`、`status`、`startedAt`、`finishedAt`、`detail`、`producerReported` | **部分**：状态与耗时拿到；子会话输出/工具数拿不到 | 28749 + 28731 + 1804 |
| INFO-17 | 后台任务通知 | `job/registered`（已消费）、`job/settled`（已消费）（`owner=job`）、`user/message`(`source.kind='tool-jobs'`) | 同上 + `toolCall.callId/rootCallId`、`cause` | 拿到（通知文本） | 57480 / 2144 |
| INFO-18 | 宿主注入通知 | `user/message` 且 `source.kind ∉ {user, agent-message}`：`time-context`、`runtime-context`、`skill-catalog`、`schedule`、`goal`、`agent-instructions`、`plugin*`、`model-selection`、`tool-goal`、`repeat-tool-reminder`、`compact-checkpoint`、`working-directory`、`user-approval`、`skill-invocation`；以及 `system/message`、`developer/message` | `source.kind`、`content[].text`、`data.headerSeq` | 拿到 | 共约 13000 |
| INFO-19 | 文件引用 | `editSummaryOf.file`（工具行）、`deliverables/presented.files[]`、`workspace/changes`（只有 `turn`） | `path`、`description` | **部分**：`workspace/changes` 无文件清单 | 1357 / 253 |
| INFO-20 | 计划/待办 | `todo/write`（已消费）（`todos[]`）、`/plan` 的 `plan` projection、`update_goal`/`goal/change` | `todos[].content`、`todos[].status`、`goal.objective`、`phase` | 拿到 | 1947 / 784 |
| INFO-21 | 命令（`/xxx`）调用与结果 | `command/run`（`name`、`args`、`source.kind`）、`command/done`（`kind`、`text`） | `name`、`args`、`text` | 拿到（`command/done.text` 常为空，见 §5.7） | 726 + 726 |
| INFO-22 | 系统提示 | `system/message`、`developer/message`、`request/header`（`header.tools[]`、`config`）、`request/context`（`systemPromptUpdate`） | `content[].text`、`header.tools[].name` | **部分**：完整 system prompt 拿不到（只有增量与工具清单） | 1474 + 770 + 2950 + 1127 |
| INFO-23 | 运行中活动状态 | **客户端状态**（非事件）：`activityText(elapsed, steps, stalled)`；`session.getSnapshot().running` | 运行时长、步数、卡住标志 | 拿到（客户端计算） | 每次运行 |
| INFO-24 | token/耗时统计 | `assistant/message.usage`（`inputTokens`/`outputTokens`/`totalTokens`/`cacheReadTokens`/`cacheWriteTokens`）；`turn/start.time`→`turn/end.time`；`tool/call.time`→`tool/result.time`；`compaction/summary.usage` | 上述 5 个 usage 字段、两个 time | 拿到（逐回合 token 有，逐**步骤**实时 token 只有窗口估算） | 77169 次 usage |
| INFO-25 | 压缩/上下文事件 | `compaction/start`、`compaction/end`、`compaction/prune`、`compaction/summary`、`request/context.contextWindow` | `shadowedRange`、`shadowedTokenCount`、`summary`、`usage` | 拿到 | 68+68+3147+62 |
| INFO-26 | 回合/步骤边界 | `turn/start`、`turn/end`、`step/start`、`step/end`、`llm/retry`、`llm/retry-started` | `turn`、`step`、`reason`、`delayMs`、`retry` | 拿到 | 4843+4820+77530+77461+408 |

> 说明：INFO-16/17 在事件层是"同一族"（`job/*`），但语义不同——16 是**工具调用触发的子智能体**（有 `subagent/catalog` 与 label），17 是**后台任务**（跨回合存活、由 `job_output` 收割）。两者必须分开渲染，不允许合并成一种块。

---

## 3. 每种信息 × 每种模式：具体样式规格

**通用容器（三模式共用，作为基准）**：`.dsh-cli-column` 宽 `100%`、`max-width: none`、`padding: 16px 20px 24px`（底部再叠 `+ var(--dcli-composer-h)`）；`.dsh-cli-flow` 是唯一滚动容器；列内边距与行距由模式各自定义。**不设 680/720px 之类的阅读列宽上限**——满宽是硬要求。

### 3.0 日志模式的权威基线（Claude Code CLI 字节实测）

> **优先级**：本节是**日志模式的硬基线**，与下文各 INFO 的日志条目冲突时**以本节为准**；各 INFO 条目只补充"某类信息填什么文本"。
> 全部数值来自对 Claude Code CLI 输出流的字节级实测（字符即真值），**不得用推测值替换**。

### 3.0.1 行模板（字符逐字，缩进是列数）

```text
⏺ Bash(ls -la /etc | head -5)                    ← "⏺ " 占 2 列，正文第 3 列
  ⎿  <结果首行>                                   ← 2 空格 + ⎿ + NBSP，共 4 列，正文第 5 列
  ⎿  … +46 lines                                 ← 结果超过 3 行才出现，且必须是可点控件
⏺ Read(/etc/hosts)
  ⎿  Read 14 lines                               ← Read 永不展示内容，只给行数
⏺ Write(/tmp/x.txt)
  ⎿  Wrote 3 lines to /tmp/x.txt
       1 第一行                                  ← 代码正文第 9 列，行号右对齐、约 5 列宽
⏺ Update(/tmp/x.txt)
  ⎿  Updated /tmp/x.txt with 1 addition and 1 removal
      12 上下文行
      13 -旧行
      13 +新行
⏺ Grep(TODO, src/)
  ⎿  12 matches in 4 files
  ⎿  Error: <首行>                                ← 红色，最多 3 行
✻ 4.9s · ↓ 1.2k tokens                           ← 回合状态行，dim
```

- 缩进阶梯（1 基列 → 实现偏移）：工具行第 1 列（offset 0）、结果第 5 列（offset 4）、代码正文第 9 列（offset 8）、diff 的 `+/-` 第 10 列（offset 9）。
- 括号内参数**按工具类型摘要**（Bash→`command`、Read/Write/Update→`file_path`、Grep→`pattern, path`、Web→`url`），**不是 `previewArguments` 的 JSON `key=value` 预览**。
- `⎿` 前缀的 4 列 = `2 空格 + U+23BF + U+00A0`；NBSP 不可换成普通空格（等宽网格里二者同宽，但实现必须一致，便于断言）。

### 3.0.2 颜色（SGR 频次实测）

- **全程没有 `ESC[1m`**：工具名**不加粗、不染色**；层级只靠 `dim`、灰阶（`38;5;236` 是很暗的灰）与缩进。
- 蓝色**只**给用户提示符（`❯`）；红色给**删除行**与**错误**。
- 新增/删除行除文字颜色外还有 **12% 底色**（新增对应 `48;5;195`，删除对应 `48;5;160`）；主题里没有对应 token 时换算成 `rgba(<success|error>, 0.12)`。
- **警告黄只给真正的 warn/retry，工具行禁用**（现状把每个工具都涂黄 `--dsw-alias-state-warn-primary`，语义错误）。

### 3.0.3 折叠规则（实测阈值）

| 对象 | 规则 |
| --- | --- |
| 工具结果 | 显示前 **3 行**；第 4 行起显示 `  ⎿  … +N lines`，`N = 总行数 − 3` |
| Read | **永不**展开内容，只给 `Read N lines` |
| Write | 摘要 `Wrote N lines to <path>` + 前 3 行带行号内容 |
| Update | 摘要 + diff；hunk 上下文压到 **2 行**；diff 总行 > **20** 折叠 |
| 思考 | 默认折叠、可展开；展开上限 **4000 字符** |
| 失败结果 | 默认展开前 **5 行**（错误必须可见） |

折叠态**必须是 `<button>` 或 `<details>`**（键盘可达），**不能**是拼进正文的一段字符串。

### 3.0.4 垂直节奏（px，实测）

基础 13/20；结果 12.5/18；diff 18。用户块 `上 12 / 下 6`，块后 10；assistant 段间 8；**工具行与结果紧贴 0**；工具块之间 4；工具块与正文 12；回合状态行 `上 10 / 下 4`。

### 3.0.5 状态行与思考提示

- spinner 字符轮换集实测：`✻ ✢ ✳ ✽ ✶ ·`（按帧轮换，不是每个都用作静态图标）。
- 流式态：`<spinner> <动名词>… (Ns · ↓ n tokens · thinking…)`。
- 收敛态：`✻ 16s · ↓ 842 tokens · thought for 8s`。
- 思考提示**单标记**：日志模式为 `✻ 思考 · 12s`（展开正文缩进 2、dim、**不要左边框**），禁止 `▸ ⋯ 思考 · 203` 这种双标记 + 字符数。

---

### INFO-01 用户消息

```
原生   …………………………………… [ 气泡右对齐 ]
                          ┌──────────────────────────┐
                          │ 帮我看看这个渲染问题       │
                          └──────────────────────────┘
卡片   ┌────────────────────────────────────────────┐
       │ 帮我看看这个渲染问题                        │
       └────────────────────────────────────────────┘
日志   ❯ 帮我看看这个渲染问题
```

- **原生**：`row.tone='user'` → 去 `❯ ` 前缀；`.dsh-cli-native-user` flex 右对齐、`margin: 16px 0 0`；气泡 `.dsh-cli-native-bubble` `max-width: min(100%, 82%)`、`padding: 10px 16px`、`border-radius: 20px`、`background: var(--dcli-bubble)`、`font-size:14px; line-height:22px; white-space:pre-wrap`；正文色 `--dsw-alias-label-primary`（**不用** brand 色）。默认展开、不可折叠。
- **卡片**：`groupRows` 把连续 user 行合成一张；`.dsh-cli-card.user` 1px `--dsw-alias-border-l2` 边框、`border-radius: var(--dcli-radius)`(8px)、`padding: var(--dcli-card-pad)`(6px 10px)、`margin: 6px 0`、`background: var(--dsw-alias-bg-layer-1)`、`font-size:13px`；正文走 markdown（用户写的 `#`、`-`、```` ``` ```` 会被渲染）；右下角 `⧉` 复制按钮（11px，`--dsw-alias-label-secondary`，hover 变 brand）。
- **日志**：单行 `.dsh-cli-row.user`，文本以 `❯ ` 开头（U+276F + 一个空格）；`color: var(--dsw-alias-brand-primary)`；`margin-top: 8px`；字号继承根 12.5px、行高 20px；保留 markdown 原文不解析；行尾 `⧉` 复制。
- **降级**：`text === ''` 且无图 → 不生成行（现状如此，保留）。超长消息不截断、不折叠（三模式一致）。

### INFO-02 用户消息带图片

```
原生   气泡内： [img 120px 高] [img 120px 高]      ②
卡片   卡片内： [img 120px 高] [img 120px 高]      ②
日志   [图片 N 张]（次要色文字，紧跟 ❯ 行正文；不渲染缩略图）
```

- 原生 / 卡片共用 `renderThumbs` + `ImageThumb`（日志模式不渲染缩略图，只在正文后追加 `[图片 N 张]`，`.dsh-cli-log-images` 11.5px、`--dsw-alias-label-secondary`）：`.dsh-cli-thumb-img` `max-height:120px; max-width:100%; border-radius:8px; border:1px solid --dsw-alias-border-l1; object-fit:contain`；多图 `.dsh-cli-thumbs` `display:flex; flex-wrap:wrap; gap:8px; margin:8px 0 0`；数量角标 `.dsh-cli-thumbs-count` 18×18、圆角 9px、底色 `--dsw-alias-label-primary`、字 `--dcli-surface` 11px，**仅当图片数 > 1 时**出现在右上角 `top:-6px; right:-6px`。
- **原生**：图在气泡内、文字下方（`order` 由 DOM 决定：文字在前、图在后）。
- **卡片**：图在卡片内、正文之后；`group.rows` 的 `images` 数组拼接后统一渲染。
- **日志**：图渲染在该 user 行**之后**的同一父节点内，`margin: 8px 0 0`，无额外缩进。
- 交互：点击缩略图打开 lightbox（`.dsh-cli-lightbox` 绝对定位、`padding:24px`、遮罩 `--dcli-shadow`），`cursor: zoom-in`；`Esc` 关闭。
- **降级**：取图失败（`/api/dsh-cli/attachment?sha=` 404/超时）→ `.dsh-cli-thumb-fallback` 固定 **168×120**、`border-radius:8px`、11px 文字、展示 `⛰` 图标 + 原始文件名（`attachment.name`，超长省略）；拿不到 `name` 时显示 `row.image`/`row.images` 的本地化文案（`image` / `image`→zh `张图片`）。

### INFO-03 assistant 正文

```
原生   # 渲染问题定位                 ← 21px/30px，margin 32px 0 16px
       正文段落，比例字体 14/24，段间距 16px
       ┌ lang                          ┐   ← 代码围栏：语言条 9px 14px
       │ code…                    复制 │
       └───────────────────────────────┘
卡片   （同样 markdown，容器是卡片；标题 16px/15px/14px 三级）
日志   # 渲染问题定位                  ← 原文，不解析
       正文段落，13/20，等宽
```

- **原生**：`.dsh-cli-native-answer` `display:block; width:100%; margin:16px 0 0`；段落 `.dsh-cli-p` `margin:16px 0 0; white-space:pre-wrap`；标题 H1 21/30、H2 19/28、H3 18/26、H4–H6 14/24 且 `margin:16px 0 0`；列表 `padding-left:18px`、`li+li margin-top:6px`；引用 `padding-left:14px; border-left:2px --dcli-rule`；表格 `width:100%`、`font-size:13px; line-height:22px`、单元格 `padding:10px 16px`、仅底边 0.5px `--dsw-alias-border-l2`、无斑马纹；行内码 `.dsh-cli-code` `padding:0 5px; border-radius:8px; border:0.5px --dcli-rule; font-size:0.875em`；链接 `--dsw-alias-brand-primary`。代码围栏 `.dsh-cli-native-code` `margin:16px 0 11px; border-radius:16px; background:var(--dcli-code-bg)`，语言条 `padding:9px 14px; font-size:11px; line-height:18px`，`pre` `padding:6px 22px 20px; font-size:11px; line-height:19px; overflow-x:auto`，复制按钮 **代码块内常显**（`⧉ copy`）。
- **卡片**：同一个 `markdownBlocks`，标题降一档：H1 16px、H2 15px、H3 14px、H4 13px、H5 12px、H6 11px，`.dsh-cli-h` `margin:8px 0 3px`；段落 `.dsh-cli-p` `margin:0 0 4px`；围栏仍是 `dsh-cli-native-code` 组件（**与原生逐像素相同**），不因卡片变小。
- **日志**：**必须复用 `renderAssistantBlocks`**（与原生/卡片同一个 markdown 解析器），等宽 13/20；代码围栏、行内码、表格、列表全部渲染。**不允许反引号/围栏/表格裸奔**（当前实现正是裸奔，见 §4.4 缺陷 L1）。ANSI 序列按 `ansiSegments` 上色；链接与绝对路径经 `linkify` 变可点击。
- **流式**：三模式都显示 `streaming` 状态。原生若围栏未闭合（```` ``` ```` 计数为奇）→ 整块回退为 `.dsh-cli-native-stream` 纯文本，避免碎片；日志/卡片同理回退。流式结束后必须与 `assistant/message` 去重（`buildRows` 的 `settled` 文本匹配），同一段文字**只出现一次**。
- **降级**：`markdownBlocks` 抛错 → 原样 `pre-wrap` 文本（三模式一致）。

### INFO-04 思考

```
原生   ▸ Think  先看 buildRows 的 tone 分支…        ← 72 字符预览，单行省略
       （展开后）左侧 2px 竖线，13/22
卡片   ▸ ⋯ 思考 · 1284
日志   ✻ 思考 · 12s
       （展开）正文缩进 2 列，dim，无左边框
```

- **原生**：`<details class="dsh-cli-native-think">`，`font-size:13px; line-height:24px; color:--dsw-alias-label-secondary`；`summary::before` 用 `▸ ` / `▾ `（`\25B8` / `\25BE`，opacity .7）；标题文案 `Think`（zh 同 `Think`），后接**正文首个非空行截断到 72 字符 + `…`**（超长才加省略号）；**不显示字符数**；streaming 时标题前加 `.dsh-cli-pulse` 的 `● `（1.4s 呼吸）。展开体 `.dsh-cli-native-think-body`：`padding-left:14px; border-left:2px --dcli-rule; 13px/22px; white-space:pre-wrap`。默认**收起**。
- **卡片**：不使用原生样式；该行落入 `meta` 组，按 `renderLogRow` 渲染，摘要文本同样是**单标记** `✻ 思考 · 12s`（13px、行高 1.6；无 `⋯`、无字符数、耗时取不到就省略）；为避免"▸ + ✻"双标记，该行 `summary::before { content: none }`，展开态由 `✻` 的呼吸/旋转表达，键盘仍可聚焦。展开体 `.dsh-cli-details-body` `padding:4px 0 4px 14px`，正文 `<pre class="dsh-cli-pre">` `12px`、`padding:6px 8px`、`border-radius:6px`、`background:--dsw-alias-bg-base`。默认**收起**。
- **日志**：**单标记** `<details>`，摘要文本 `✻ 思考 · 12s`（spinner 取 `✻`，来自轮换集 `✻ ✢ ✳ ✽ ✶ ·`；`12s` = 思考耗时，**取不到就整段省略**，不显示字符数、不出现 `⋯`、不出现双标记）。展开体：正文缩进 **2 列**（offset 2）、`dim`、13/20、**无左边框**（`border-left: 0`）、上限 4000 字符。默认收起。
- **降级**：`row.full` 缺失（>4000 字符时 `full` 被 `slice(0,4000)`）→ 只显示前 4000 字符，末尾追加一行 `… +N 字符（已截断）`；`chars` 缺失 → 只显示 `⋯ 思考`。

### INFO-05 工具调用 · Bash

```
原生   ›_ Bash · ls -la                       ← 24px 单行，icon 16px，gap 6px
       ▸ output · 12 lines · 0.8s             ← 结果默认收起
卡片   ⏺ Bash(command="ls -la")               ← 不是卡片，是一行
日志   ⏺ Bash(ls -la)
         ⎿  total 24
         ⎿  … +46 lines
```

- **原生**：容器 `.dsh-cli-native-tool`（无边框/无背景）；头 `.dsh-cli-native-tool-head` `display:flex; align-items:center; gap:6px; height:24px; font-size:13px; line-height:24px`。图标 `.dsh-cli-native-tool-icon` 16×16，Bash 用 `›_`（U+203A U+005F），字体 `SF Mono` 13px。工具名 `.dsh-cli-native-tool-name` `--dsw-alias-label-primary`；分隔点 `.dsh-cli-native-tool-dot` 2×2 圆点、`--dsw-alias-label-secondary` opacity .6；参数 `.dsh-cli-native-tool-args` `flex:1; min-width:0; text-overflow:ellipsis; white-space:nowrap`，内容优先取 `arguments.command`（单行压缩），缺失时退化为 `previewArguments` 的 `key=value` 串。**无 `⏺` 前缀**。
- **卡片**：`meta` 组内 `renderLogRow`：`⏺ Bash(command="ls -la")` 一行，`color:--dsw-alias-state-warn-primary`（工具色），`margin-top:2px`；`row.full` 存在（>140 字）时该行是 `<details>`，`summary::before` `▸ `，展开体 `padding:4px 0 4px 14px`。
- **日志**：`⏺ Bash(ls -la)` —— `⏺ ` 占 **2 列**，正文第 3 列；括号内取 `arguments.command` **原文摘要**（非 JSON 预览），单行、超长按工具摘要长度截断（命令 120 字符）。工具行**不着色**（不用 warn 黄），颜色继承 `--dsw-alias-label-primary`，层级只靠 `dim` 与缩进。结果行紧随其后、**紧贴 0 间距**：`  ⎿\u00A0`（2 空格 + `⎿` + NBSP，共 4 列，正文第 5 列），前 **3 行**，第 4 行起追加 `  ⎿  … +N lines`（`N = 总行数 − 3`），该提示**必须是可点 `<button>` 或 `<details>` 的摘要文本**，点击展开 `row.full`。行首**不放** 7px 彩色状态点（Claude 无此元素；状态只体现在结果/错误上）。
- **细节深度**：结果默认折叠（原生）；日志/卡片折叠到 **3 行**；原生展开体上限 `max-height:320px` 内滚。
- **交互**：原生头部整行可点击展开结果；日志/卡片整行可点击切换 `row.full`；`↗` 按钮打开文件（仅当 `row.path` 存在）。
- **降级**：`arguments` 非法 JSON → 直接显示原始字符串（截断 140）；`tool/result` 缺失 → 头行保留、状态点停在 `run`（黄），并在行尾追加 `· 未返回结果`（11.5px dim）。

### INFO-06 工具调用 · Read / ReadImage

```
原生   ◫ Read · src/client.js  ·  120-180
卡片   ⏺ Read(file_path="src/client.js" offset=120 limit=60)
日志   ⏺ Read(/etc/hosts)
         ⎿  Read 14 lines
```

- **原生**：图标 `◫`（U+25EB）；`name` 后参数为 `file_path`，`:从行号` 仅当 `offset` 存在；`limit` 以 `+N` 追加（例 `client.js:120+60`）；文件名取 `basename`，完整路径放 `title`。
- **卡片 / 日志**：`⏺ Read(/etc/hosts)`——括号内只有 `file_path`，**不出现 `key=` 前缀、不出现 offset/limit 的 JSON**（offset 用 `:120` 后缀，且仅当日志模式需要精确定位时附加）。`read_image` 同形。
- **细节深度**：**日志模式的 Read 永不展示内容**，结果行固定为 `  ⎿  Read 14 lines`（行数 = `countLines(结果)`）；卡片模式按 INFO-12 走 3 行摘要。原生在头行右侧显示 `· N lines`。
- **降级**：`file_path` 缺失 → 参数区显示 `(no path)`（dim）；`offset/limit` 非法 → 忽略。

### INFO-07 工具调用 · Edit / Write（含 diff 摘要）

```
原生   ✎ Edit  src/client.js  +18 −4            ← 无括号、文件名可点
       ▸ output · 3 lines · 0.4s
       （展开） - old line
                + new line
卡片   ✎ src/client.js  +18 −4                   ← 正文第 3 列，不着色
日志   ⏺ Update(/tmp/x.txt)
         ⎿  Updated /tmp/x.txt with 1 addition and 1 removal
             12 上下文行
             13 -旧行
             13 +新行
```

- **原生**：`row.tone='edit'` 走工具卡分支，但头是 `✎`（U+270E）+ `Edit`/`Write`（本地化 `native.edit`）+ 文件名 + `+N` / `−N`（U+2212）。`+` 用 `--dsw-alias-state-success-primary`，`−` 用 `--dsw-alias-state-error-primary`，文件名 `--dsw-alias-label-primary`；文件名 `title` = 完整路径；**必须有 `↗` 打开文件按钮**（16px，hover 变 brand，点击走 `OPEN.file`）——现状缺失，见 §4。
- **卡片**：`✎ src/client.js  +18 −4` 一行（`.dsh-cli-row.edit`），**不着 success 绿**（绿色只留给 `+` 行与新增底色），`+18` 用 success 色、`−4` 用 error 色，文件名 primary；`row.diff` 存在时点击展开 `<pre class="dsh-cli-pre dsh-cli-diff">`，`+` 行 success 色 + 12% 底色、`-` 行 error 色 + 12% 底色；行尾 `↗`。
- **日志**：工具名用 `Write` / `Update`（不叫 `Edit`）：
  - `⏺ Write(/tmp/x.txt)` → `  ⎿  Wrote 3 lines to /tmp/x.txt` → 前 3 行带行号内容（正文第 9 列、行号右对齐约 5 列宽）；
  - `⏺ Update(/tmp/x.txt)` → `  ⎿  Updated /tmp/x.txt with 1 addition and 1 removal` → diff，`+/-` 标记在第 10 列，hunk 上下文压到 2 行、diff 总行 > 20 折叠。
  - 工具行不着色；折叠提示是 `<details>` 摘要，不是正文里的字符串。
- **细节深度**：diff 最多 **200 行**（`editSummaryOf` 的 `slice(0,200)`），超出追加 `… +N 行（已截断）`；默认收起；`+18 −4` 的计数是 `countLines(new)/countLines(old)`，**不是** diff 算法结果（见 §5.3）。
- **降级**：`old_string`/`new_string` 都缺失（如 `write` 新建文件）→ 只显示 `+N`，不显示 `−`，无 diff 体，点击无效；`file_path` 缺失 → `editSummaryOf` 返回 `null`，该调用**退回 INFO-11 通用工具行**（`⏺ write(…)`）。

### INFO-08 工具调用 · Grep / Glob

```
原生   ⌕ Grep · "dsh-cli-native-tool" · src/
卡片   ⏺ Grep(pattern="dsh-cli-native-tool" path="src")
日志   ⏺ Grep(dsh-cli-native-tool)
```

- 图标 `⌕`（U+2315）。参数优先 `pattern`，其次 `glob`，再 `path`；原生用 ` · ` 串联 `pattern · path`，单行省略。
- **结果增强（目标）**：结果行头部显示 `· N matches`（`tool/result` 正文中按 `:` 行匹配计数）或 `· N files`（glob 按行计数）；日志在 `⎿` 行首显示同一计数。计数拿不到（结果非行式）→ 省略该段，不显示 `0`。
- **降级**：`arguments` 非 JSON → 原文截断 140。

### INFO-09 工具调用 · Web

```
原生   ⬡ WebSearch · "deepseek harness plugin"
卡片   ⏺ WebSearch(query="deepseek harness plugin")
日志   ⏺ WebSearch("deepseek harness plugin")
```

- 图标 `⬡`（U+2B21）。`web_fetch`/`webReader`/`web_fetch_exa` 的 `name` 渲染为 `WebFetch`，参数为 URL（去掉 `https://` 前缀缩短，完整 URL 入 `title`）。
- **结果增强（目标）**：结果折叠标题显示 `· N sources`（`tool/result` 中 `http` 链接数去重）；原生在展开体内把结果中的引用渲染为 `[1] title — host` 列表（标题从结果正文首行提取，拿不到则显示域名）。
- **降级**：无链接 → 只显示行数；`mcp__*` 前缀在展示名中剥掉（`mcp__exa__web_search_exa` → `WebSearch`），原始名入 `title`。

### INFO-10 工具调用 · Task / 子智能体

```
原生   ⚙ Task · 审计渲染层                          ● 运行中 01:24
       ▸ output · 12 lines · 84.3s
卡片   ⏺ Task(description="审计渲染层")
日志   ⏺ Task(审计渲染层)
```

- 展示名：`subagent`/`subagent_fork` → `Task`；`send_message` → `Send`；`wait_agent` → `Wait`；`list_agents` → `Agents`；`interrupt_agent` → `Interrupt`。图标 `⚙`（U+2699）。
- **目标（尚未实现，见 §4）**：Task 行右侧追加子智能体状态徽标 `● 运行中 01:24` / `✓ 完成 2m14s` / `✗ 失败`，数据来自 `job/registered|job/settled`（按 `toolCall.callId` 关联）。徽标字号 11.5px，运行中 `--dsw-alias-state-warn-primary` + `●` 呼吸，完成 `--dsw-alias-state-success-primary`，失败 `--dsw-alias-state-error-primary`。
- **降级**：关联不到 job → 不显示徽标；`arguments.description` 缺失 → 参数取 `prompt` 首 60 字符；都缺失 → `(no description)`。

### INFO-11 工具调用 · 其他

```
原生   ⚙ ToolName · key=value key=value
卡片   ⏺ ToolName(key=value …)
日志   ⏺ ToolName(<按工具类型的摘要>)
```

- 图标 `⚙`；`name` 原样（`mcp__` 前缀剥离）；参数 `previewArguments`（每项 60 字符、总 140）；原生参数区 `title` = 完整 `toolArgs`。日志模式优先用**类型化摘要**（Bash→命令、文件类→路径、搜索类→pattern、Web→url）；只有未知工具才退回 `key=value`（单行、总 120 字符）。
- **降级**：`name` 缺失 → `tool`；`arguments` 为空 → 括号内为空 `()`。

### INFO-12 工具结果

```
原生   ▸ output · 12 lines · 0.8s
       （展开）整段等宽 11/19，最大 320px 内滚
卡片   output 前 3 行…                          ← 挂在工具行之后
       … +N 行（折叠控件）
日志   ⎿  output 前 3 行…
         ⎿  … +46 lines
```

- **原生**：工具卡内 `<details class="dsh-cli-native-tool-result">`；`summary` 文案 `output` 或 `output now`（流式中）+ ` · N lines` + ` · Xs`（`row.seconds` 存在时）；`summary` 13/24、`--dsw-alias-label-secondary`、`::before` `▸/▾`；展开体 `.dsh-cli-native-tool-pre`：`margin:4px 0 11px; padding:6px 22px 20px; border-radius:16px; background:var(--dcli-code-bg); font-size:11px; line-height:19px; max-height:320px; overflow:auto; white-space:pre-wrap; word-break:break-word`。若该工具行没有结果（`outputs` 为空）→ 不渲染 `details`。
- **卡片 / 日志**：`row.tone='output'` 独立行，文本 = 前 **3 行** + 第 4 行起的折叠提示（`row.more` 本地化，日志形如 `  ⎿  … +N lines`，`N = 总行数 − 3`），`--dsw-alias-label-secondary`、结果字号 **12.5/18**（日志）、13/20（卡片）；日志行以 `  ⎿\u00A0` 前缀起（正文第 5 列），**工具行与结果行间距 0**；`row.full` 存在（>3 行）时，折叠提示**必须是可聚焦的 `<button>`/`<details>` 摘要**，点击展开/收起，文案 `展开` / `收起`；展开后显示 `row.full`（`raw.slice(0, 2400)`）。工具行与结果行之间**不加 `row-gap`**，块末尾才留白。
- **行数口径**：`countLines`——尾随单个 `\n` 不算多一行，`\r\n` 的 `\r` 丢弃。
- **降级**：结果为空字符串 → 不生成行（现状保留）；只有空行 → 显示 `（空输出）`（11.5px dim）。

### INFO-13 diff

- **原生**：渲染在工具卡体内（`.dsh-cli-native-tool-pre` 同款容器），`+`/`-` 行分别 success/error 色，**无行号**；最多 200 行；超出后追加 `… +N 行（已截断）`；diff 与 output 同时存在时：diff 在前、output 的 `details` 在后、两者之间 `margin-top:4px`。
- **卡片**：同 INFO-07 的 `<pre class="dsh-cli-pre dsh-cli-diff">`，`+` 行 success 色 + 12% 底色、`-` 行 error 色 + 12% 底色；**行号只在拿到真实文件行号时才显示**（现状把数组下标当行号，❌）。
- **日志**：`⏺ Update(<path>)` + `  ⎿  Updated <path> with N addition(s) and M removal(s)` + diff；`+/-` 标记第 10 列、代码正文第 9 列；hunk 上下文压到 2 行、diff 总行 > 20 折叠。
- **行号降级（硬规定）**：宿主 entries **没有 diff 的真实文件行号** → **降级为无行号 diff + 加减计数**（`+18 −4` 放在摘要行）。**禁止**用数组下标冒充行号；未来若接入真实行号，行号右对齐约 5 列宽、位于第 9 列之前。
- **降级**：`row.diff` 为 `undefined`（纯新增文件、或参数不可解析）→ 只显示 `+N −0` 头行，点击无效。

### INFO-14 错误

```
原生   ╭─ error ──────────────────────────────╮
       │ ENOENT: no such file or directory    │   ← 12/1.55，红边
       ╰──────────────────────────────────────╯
卡片   ⏺ Bash(rm /nope)                          ← 结果行变红
       ⎿  Error: ENOENT…
日志   ⏺ Bash(rm /nope)
         ⎿  Error: ENOENT: no such file or directory
         ⎿  <后续错误行，默认可见前 5 行>
```

- **原生**：`.dsh-cli-native-note.error`：`margin:4px 0; padding:3px 8px; border:1px solid --dsw-alias-state-error-primary; border-radius:6px; font-size:12px; line-height:1.55; color:--dsw-alias-state-error-primary`。**工具头必须同步体现失败**：`.dsh-cli-native-tool-dot` 在失败时改为 `--dsw-alias-state-error-primary`（现状恒为 secondary，见 §4）。
- **卡片 / 日志**：`row.tone='error'` 行，颜色 `--dsw-alias-state-error-primary`；日志前缀 `  ⎿  Error: ` + 首行（最多 3 行摘要），**失败结果默认展开前 5 行**（错误必须可见），其后才折叠；`buildRows` 额外追加一行 `· 失败（本地化 row.failHint）`，11.5px dim（仅卡片/原生保留该提示，日志不重复）。
- **错误来源**：`tool/result.message.isError`、`data.error = {code, name}`（实测 1247 条）；`turn/end.reason.kind ∈ {error, aborted, interrupted}`（226 / 123 / 35 条）→ 走 `dim` 行的 `· 第 N 回合结束：error`。
- **降级**：错误文本为空但有 `code` → 显示 `code: name`；都缺 → `未知错误`。

### INFO-15 命令输出（ANSI）

- **日志 / 卡片**：`ansiSegments` 解析 SGR → `ansi-red #e5534b`、`ansi-green #57ab5a`、`ansi-yellow #c69026`、`ansi-blue #539bf5`、`ansi-magenta #b083f0`、`ansi-cyan #39c5cf`、`ansi-dim opacity .65`、`ansi-black/white inherit`；`stripAnsi` 只用于测量行数（`countLines` 前不剥，避免行数错位）。
- **原生**：`.dsh-cli-native-tool-pre` 目前 `stripAnsi` 后渲染 → **ANSI 颜色丢失**（见 §4）。目标：保留 `ansiSegments` 分段落色，容器样式不变。
- **降级**：非法/未终止的 CSI（`\x1b[` 无 `m`）→ 原样文本，不吞字符。

### INFO-16 子智能体卡片（运行中状态与耗时）

```
原生   ⚙ Task · 审计渲染层                    ● 运行中 01:24
       （完成）✓ 完成 2m14s · 12 次工具调用（工具数拿不到，缺则省略）
卡片   ┌ Task · 审计渲染层 ───────────── ● 01:24 ┐
       │ 状态 运行中 · 已用 01:24                  │
       └──────────────────────────────────────────┘
日志   ⚙ Task(审计渲染层)  ● 01:24
       ⎿  子智能体运行中 · 01:24
```

- **目标规格（三模式统一数据，形状各异）**：
  - 状态徽标：`● 运行中 MM:SS`（运行中，`●` 1.4s 呼吸，`--dsw-alias-state-warn-primary`）/ `✓ 完成 Xs`（`--dsw-alias-state-success-primary`）/ `✗ 失败 Xs`（`--dsw-alias-state-error-primary`）。耗时 = `finishedAt - startedAt`（ms→s，<60s 显示 `12.4s`，≥60s 显示 `2m14s`）。
  - **原生**：工具卡头右侧徽标（`margin-left:auto`，11.5px）；不新增卡片容器。
  - **卡片**：**必须**升级为真卡片（现状退回日志行）：1px `--dsw-alias-border-l1`、`border-radius:8px`、`padding:6px 10px`、`margin:6px 0`；标题行 `Task · <label>` + 右侧徽标；第二行 11.5px dim：`运行中 · 已用 01:24`；可点击 → 展开该子智能体的 job 详情（`jobId`、`owner`、`cause`、`detail`）。
  - **日志**：工具行尾追加徽标（同行）；`⎿` 行显示 `子智能体运行中 · 01:24`，完成后变为 `子智能体完成 · 2m14s`，失败加 `· <reason>`。
- **数据缺失降级**：只有 `job/registered`（已消费）（无 settled）→ 显示运行中且耗时持续累加；只有 settled（窗口从中间开始）→ 只显示完成态与时长；`label` 缺失 → 显示 `childId` 前 8 位。

### INFO-17 后台任务通知

```
原生   ╭─ 后台任务 ──────────────────────────────╮
       │ ⏵ job-3 · "npm run check" · 运行中 00:42  │
       ╰───────────────────────────────────────────╯
卡片   （meta 行）⏵ job-3 · npm run check · 00:42
日志   ⏵ job-3 · npm run check · 00:42
```

- 语义：`job/registered`（已消费） 开始、`job/settled`（已消费） 结束（`status`、`cause`、`finishedAt`、`producerReported`）。`owner` 为 `job` 的进本节；`owner` 为 `subagent` 的进 INFO-16。
- **原生**：`.dsh-cli-native-note`（中性边框 `--dsw-alias-border-l1`、`background:--dsw-alias-bg-layer-1`、12px/1.55），左侧 `⏵`；运行中用 warn 色边框，完成回中性，失败用 `.error`。
- **卡片**：`meta` 行，13px / 行高 1.6，`⏵ job-3 · <label> · 00:42`，`--dsw-alias-label-secondary`。
- **日志**：同卡片，不加缩进（顶层行）；`⎿` 行显示 `cause`/`status`（若有）。
- **降级**：`label` 缺失 → `jobId`；`startedAt` 缺失 → 不显示耗时，只显示状态词。

### INFO-18 宿主注入通知

```
原生   · 上下文已更新（time-context）                ← 右对齐 11.5px meta
卡片   · 上下文已更新（time-context）
日志   · 上下文已更新（time-context）
```

- **铁律**：注入消息**永远不得渲染成用户气泡**、**不得进入 `❯` 行**、**不得进入 Ctrl+R 历史**（`authored=false` 已保证后者）。现状：`source` 为对象时保留整行，导致 2144 条 `tool-jobs` 与 1804 条 `subagent-settled` 以用户气泡出现（见 §4）。
- 呈现分三档（按 `source.kind`）：
  1. **静默**（不生成行）：`time-context`、`runtime-context`、`skill-catalog`、`agent-instructions`、`plugin*`、`model-selection`、`compact-checkpoint`、`working-directory`、`user-approval`、`repeat-tool-reminder`、`skill-invocation`、`tool-goal`、`goal`、`schedule` → **默认全部静默**，只在 `/status` 里可见计数。
  2. **meta 行**（`dim` tone）：`agent-message` → `· 子智能体消息 · <8 字摘要>`；`subagent-settled` → `· 子智能体结束`；`tool-jobs` → 进 INFO-17 而不是这里。
  3. **开发者可见**（可选，默认关）：`system/message`、`developer/message` → 原生 `.dsh-cli-native-note`、卡片/日志 `dim` 行，前缀 `· `，最多 3 行 + `… +N 行`。
- **降级**：`source.kind` 缺失（10 条实测）→ 按 **meta 行**处理（不静默、不当用户消息），文案 `· 宿主消息`。

### INFO-19 文件引用

```
原生   ✎ Edit  src/client.js  +18 −4   ↗
日志   · 已产出 3 个文件：docs/RENDER-SPEC.md、…
```

- 现有：`row.path`（编辑调用）在日志/卡片有 `↗`（`.dsh-cli-more`，title `打开文件`，点击 `OPEN.file`）；原生工具卡**没有** `↗`（见 §4）。
- **目标**：`deliverables/presented.files[]`（253 条）渲染为一行文件引用：`· 已产出 <N> 个文件：` + 每个文件 `<path>`（可点，`OPEN.file`）+ 11.5px `description`（有则显示）。三模式同一形状，仅原生用 note 容器、其余用 `dim` 行。
- **降级**：`path` 非绝对路径 → 相对 `CURRENT.cwd` 解析后再点；`description` 缺失 → 只显示文件名；`workspace/changes` 只有 `turn`，**无法**列出变更文件 → 不渲染该事件（见 §5.6）。

### INFO-20 计划/待办

```
���生   ☑ 待办 3 项 · 1 进行中
       ▸ 已读渲染层代码 / ◐ 写规格 / ○ 验收
卡片   ☑ 待办 3 项 · 1 进行中
日志   ☑ 待办 3 项 · 1 进行中
```

- 数据：`todo/write.todos[{content,status}]`（status 实测为 `pending`/`in_progress`/`completed` 三值）。
- **原生**：工具卡风格但无图标框：`☑`（U+2611）+ `待办 N 项 · M 进行中`，24px 行；`<details>` 展开逐项：`✓ content`（completed，success 色）/ `◐ content`（in_progress，warn 色）/ `○ content`（pending，secondary），每项 12.5px、`padding:1px 0`（`.dsh-cli-todo`）。
- **卡片 / 日志**：`☑ 待办 N 项` 一行（dim），默认收起；展开后每项一行，**左侧 2 空格 + 状态符**；不做 markdown。
- **降级**：`todos` 为空数组 → 不渲染（避免"待办 0 项"噪音）；`status` 非法 → 当 `pending`（`○`）。

### INFO-21 命令（`/xxx`）调用与结果

```
原生   ❯ /status                                    ← 命令回显，brand 色
       ╭─ status ─────────────────────────────────╮
       │ session: …                                │
       ╰───────────────────────────────────────────╯
卡片   ❯ /status
       （结果 markdown 卡片）
日志   ❯ /status
       · 结果第 1 行…
```

- 数据：本地内置命令（`COMMAND_SPECS`）用 `setLocal(...)` 生成 `dim`/`error`/`edit` 行；宿主命令走 `command/run` + `command/done`。
- **原生**：命令回显用 `.dsh-cli-native-meta`（右对齐 11.5px，`--dsw-alias-state-idle-primary`）或用户气泡二选一——**规定：命令回显右对齐 meta 行**（区别于真人消息）。结果为 `note`（多行）/`meta`（单行）。
- **卡片**：命令回显 `dim` 行；结果为 `meta` 行（非卡片）。
- **日志**：`❯ /status`（brand）+ `· 结果…`（dim）。
- **降级**：`command/done.text` 为空（实测存在，`kind` 为 `ok` 且无文本）→ 不渲染空行；命令失败 → `error` 行 + `code: message`。

### INFO-22 系统提示

```
原生   · 系统提示 142 字符                        ← 默认不显示正文
       （展开）You are …
卡片   · 系统提示 142 字符
日志   · 系统提示 142 字符
```

- 默认呈现（三模式一致）：`dim` 行 `· 系统提示 <N> 字符`，`N` 来自 `content[].text.length`；可点击展开全文（`<details>`，原生 note 容器 / 其余 `pre`）。
- `request/header.header.tools[]`（41–43 条工具定义）：只在 `/status` 显示 `tools: 43`，**不进 transcript**。
- **降级**：完整 system prompt 拿不到（只有 `request/context.systemPromptUpdate` 增量）→ 显示 `· 系统提示（增量）`；`content` 为空数组（实测存在）→ 不渲染。

### INFO-23 运行中活动状态

```
原生/卡片/日志  ● 工作中 · 12s · 步骤 3/99  ·  2 turns 4 steps       ← 状态行右侧
```

- 与模式无关，固定在状态行（`.dsh-cli-pill.dsh-cli-stat-activity`）：运行中 `● <activityText>`（`●` 呼吸，brand 色），空闲显示 `{turns} turns {steps} steps`。
- 文案（**必须本地化**）：运行 `● 工作中 · {elapsed}s · 步骤 {steps}/99`，无响应 `● 等待响应 · {elapsed}s`（实现见 `activityText`，当前在源码里硬编码中文，英文界面同样显示中文，见 §4）。
- 点击/`Esc Esc` 取消运行；`title` 提供完整文案；`aria-label` 含 `· N tok/s`（有估算时）。
- **降级**：`steps` 未知 → 省略 `步骤` 段；tps 估算不可用 → 不显示 tok/s。

### INFO-24 token / 耗时统计

```
原生/卡片/日志   … 12.3K tokens · cache 8.1K · 42% · 15s       ← 状态行右缘
                 逐工具：output · 12 lines · 0.8s
                 逐回合：· 用时 42.3s
```

- **逐工具耗时**：`tool/call.time` → `tool/result.time`，精度 0.1s（`Math.round((t2-t1)/100)/10`），渲染在结果 `details` 标题尾部（原生 `output · 12 lines · 0.8s`；日志/卡片把 `\n  用时 0.8s` 并进结果首行）。三模式均显示。
- **逐回合耗时**：`turn/start.time` → `turn/end.time`。**日志模式**用 Claude 形状的回合状态行：`✻ 4.9s · ↓ 1.2k tokens`（dim，`上 10 / 下 4` 外边距，`↓ n tokens` 来自本回合 `assistant/message.usage.outputTokens` 求和；拿不到就只显示 `✻ 4.9s`）；**原生/卡片**保留 `· 用时 42.3s` 的 `dim` 行（`row.elapsed`）。三模式都只显示一次/回合。
- **token**：状态行右缘依次 `总 token`（`shortNumber`：`15K` / `775M`，不出现 `15.0k`）、`cache hit`、`context 百分比`；数据来自 `assistant/message.usage`（5 字段）与 `contextPressure` projection。**不进 transcript 行**。
- **降级**：`usage` 缺失 → 状态行不显示 token 段；`turnStart` 缺失（窗口从中间开始）→ 不显示回合耗时。

### INFO-25 压缩 / 上下文事件

```
原生/卡片/日志   · 上下文已压缩 · 释放 12.3K tokens
```

- 现有：仅 `compaction/summary` → `dim` 行 `· 上下文已压缩`。
- **目标**：`compaction/start` → `· 正在压缩上下文…`（streaming 呼吸点）；`compaction/summary` → `· 上下文已压缩 · 释放 <shadowedTokenCount> tokens · 输入 <inputTokens> / 输出 <outputTokens>`；`compaction/prune`（3147 条）默认**静默**；`compaction/end.error` → `error` 行。
- **降级**：`shadowedTokenCount` 缺失 → 省略 token 段。

### INFO-26 回合 / 步骤边界

```
原生/卡片/日志   · 第 3 回合结束：completed        ← 只对非 ok 才显示
                · 正在重试模型请求（第 2 次，2.0s 后）
```

- `turn/end.reason.kind`：`completed`（4436）→ **不显示**（`describeEnd` 已过滤 ok/done/complete/success/stop/end）；`error` / `aborted` / `interrupted` → `dim` 行（`error` 用 error 色）。
- `llm/retry` → `· 正在重试模型请求`（目标：附 `retry`/`maxRetries` 与 `delayMs`，文案 `· 正在重试（第 2/5 次，2.0s 后）`）；`llm/retry-started` 静默。
- `step/start` / `step/end` **不生成行**（77330+ 条，全量渲染会淹没 transcript）；仅在 `CONTINUE`/调试模式可开。
- **降级**：`reason` 为字符串 → 直接用；对象 → 取 `kind|type|reason|code`。

---

## 4. 覆盖矩阵（按代码实际，不按文档）

图例：✅ 已实现 / ⚠️ 部分 / ❌ 未实现 / ➖ 该模式不需要

| 信息类型 | native | cards | log | 判据（现状） |
| --- | --- | --- | --- | --- |
| INFO-01 用户消息 | ✅ | ✅ | ✅ | `renderNative` 气泡 / 卡片 / `❯` 行 |
| INFO-02 图片 | ✅ | ✅ | ⚠️ | native/cards 走 `renderThumbs`；log 为文字 `[图片 N 张]`（`renderLogLine`） |
| INFO-03 assistant 正文 | ✅ | ✅ | ❌ | 日志模式**完全不解析 markdown**（反引号/围栏/表格裸奔，缺陷 L1） |
| INFO-04 思考 | ✅ | ⚠️ | ⚠️ | 日志是 `▸ ⋯ 思考 · 203` 双标记 + 字符数；无 `✻ 思考 · 12s` |
| INFO-05 Bash | ✅ | ⚠️ | ⚠️ | 工具行涂 warn 黄；无 `  ⎿ ` 前缀；结果缩进 10px 而非第 5 列 |
| INFO-06 Read | ⚠️ | ⚠️ | ❌ | 日志把 Read 全文摊开（Claude 只给 `Read N lines`） |
| INFO-07 Edit/Write | ⚠️ | ⚠️ | ⚠️ | 原生缺 `↗`；日志用 `✎`/绿行，无 `Wrote/Updated` 摘要，工具名不叫 `Write/Update` |
| INFO-08 Grep/Glob | ⚠️ | ⚠️ | ⚠️ | 无 `N matches in M files` |
| INFO-09 Web | ⚠️ | ⚠️ | ⚠️ | 无来源计数/引用列表 |
| INFO-10 Task/子智能体 | ❌ | ❌ | ❌ | 仅通用工具行，无状态/耗时 |
| INFO-11 其他工具 | ✅ | ✅ | ✅ | 通用工具行（日志参数摘要待类型化） |
| INFO-12 工具结果 | ✅ | ✅ | ⚠️ | 阈值是 6 行不是 3 行；折叠提示是拼进正文的字符串，不是控件 |
| INFO-13 diff | ⚠️ | ⚠️ | ⚠️ | 行号取的是数组下标（伪造）；真实行号不可得 |
| INFO-14 错误 | ⚠️ | ✅ | ⚠️ | 失败结果未默认展开 5 行；无 `  ⎿  Error:` 前缀 |
| INFO-15 ANSI 命令输出 | ⚠️ | ✅ | ✅ | 原生 `stripAnsi` 丢色；日志保留 |
| INFO-16 子智能体卡片 | ❌ | ❌ | ❌ | `job/*` 全部未消费 |
| INFO-17 后台任务通知 | ❌ | ❌ | ❌ | 同上 |
| INFO-18 宿主注入通知 | ❌ | ❌ | ❌ | 对象型 `source` 以**用户气泡**出现 |
| INFO-19 文件引用 | ⚠️ | ⚠️ | ✅ | 原生无 `↗`；`deliverables` 未渲染 |
| INFO-20 计划/待办 | ❌ | ❌ | ❌ | 仅 Ctrl+T 浮层，无 transcript 行 |
| INFO-21 命令调用/结果 | ⚠️ | ⚠️ | ⚠️ | 宿主 `command/run|done` 未进 transcript |
| INFO-22 系统提示 | ❌ | ❌ | ❌ | `system/message`、`developer/message` 未处理 |
| INFO-23 运行中活动 | ✅ | ✅ | ✅ | 状态行 pill（模式无关） |
| INFO-24 token/耗时 | ✅ | ✅ | ⚠️ | 有耗时，但回合行不是 `✻ 4.9s · ↓ 1.2k tokens` |
| INFO-25 压缩/上下文 | ⚠️ | ⚠️ | ⚠️ | 只有 `summary` 一行 |
| INFO-26 回合/步骤边界 | ⚠️ | ⚠️ | ⚠️ | 只有非 ok 的 `turn/end` + 无次数的 retry |

**统计**：26 类型 × 3 模式 = **78 格** → ✅ **24** / ⚠️ **34** / ❌ **20**。整行三项全 ❌ 的有 **6 类**：INFO-10、16、17、18、20、22。

### 4.4（历史快照，1.0.31 基线，已全部修复） 日志模式当前缺陷清单（对照 Claude Code 实测，逐条可验证）

| 编号 | 缺陷（现状） | 正确形态 | 关联检查项 |
| --- | --- | --- | --- |
| L1 | 正文完全不解析 markdown，反引号/围栏/表格裸奔 | 复用 `renderAssistantBlocks`，围栏/表格/行内码全部渲染 | D-86、D-87 |
| L2 | 工具行涂 warn 黄、edit 行涂 success 绿 | 工具行不染色（primary），层级只靠 dim/灰阶/缩进；警告黄只给 warn/retry | D-69、D-70、D-91 |
| L3 | 结果只是 `padding-left:10px` 的纯文本，无 `⎿`、无行数、无折叠控件 | `  ⎿\u00A0` 四列前缀 + 前 3 行 + `⎿ … +N lines` 可点控件 | D-71、D-72、D-73 |
| L4 | 思考是 `▸ ⋯ 思考 · N` 双标记 + 字符数 | 单标记 `✻ 思考 · 12s`（耗时拿不到则省略） | D-81、D-82 |
| L5 | 分组文案 `N 步（已折叠）`，但折叠单位是行 | 改为 `N 行（已折叠）`，术语与折叠对象一致 | D-85 |
| L6 | diff 行号是数组下标，`Update` 的结果块拿不到真实行号 | 真实行号不可得 → **无行号 diff + 加减计数**；禁止伪造 | D-79 |
| L7 | 块间 `row-gap: 0`、末尾大留白，没有垂直节奏 | 工具行↔结果 0、工具块间 4、块与正文 12、用户块上 12 下 6、段间 8、回合行上 10 下 4 | D-83、D-84 |
| L8 | 折叠提示拼在正文文本里（`… +N 行（已折叠）`） | 折叠态必须是 `<button>`/`<details>`，键盘可达 | D-73 |


### 4.1 宿主有、我们没处理（最要紧）

按实测频次降序；"未处理"= `rowsOfEntry`/`buildRows` 完全不消费（不产生任何行）。

| 事件 type | 频次 | 影响 |
| --- | --- | --- |
| `agent/inbox/spliced` | 31976 | 子智能体消息入队/出队不可见 |
| `job/registered`（已消费） | 28749 | 子智能体/后台任务"开始"不可见 |
| `job/settled`（已消费） | 28731 | 结束状态、耗时、失败原因全丢 |
| `assistant/chunk` | 25972 | 只有 `transient assistant/live-chunk` 路径部分覆盖；durable chunk 未消费 |
| `compaction/prune` | 3147 | 剪枝不可见（可接受，但需在 /status 计数） |
| `request/header` | 2950 | 工具清单/模型切换不可见 |
| `todo/write`（已消费） | 1947 | 待办变化不进 transcript |
| `system/message` | 1474 | 系统提示不可见 |
| `workspace/changes` | 1357 | 变更文件数不可见（且数据只有 `turn`） |
| `session/title` | 1225 | 标题变化不可见（可接受） |
| `request/context` | 1127 | 上下文占用变化不可见 |
| `subagent/catalog` | 960 | 子智能体列表不可见 |
| `goal/change` | 784 | goal 创建/完成不可见 |
| `developer/message` | 770 | 开发者消息不可见 |
| `command/run` + `command/done` | 726 + 726 | 宿主命令调用/结果不进 transcript |
| `subagent/descriptor` | 614 | 子智能体模型/预设不可见 |
| `assistant/attempt` | 541 | 尝试次数不可见（可接受） |
| `llm/retry` / `llm/retry-started` | 408 / 408 | 只显示了通用"正在重试"，无次数/延迟 |
| `deliverables/presented` | 253 | 产出文件不可见 |
| `approval/asked` / `approval/decided` | 129 / 129 | 审批请求/结果不可见（宿主另有 UI） |
| `compaction/start` / `compaction/end` | 68 / 68 | 压缩过程不可见 |
| `image/offload` | 26 | 图片被裁剪/转存不可见（可接受） |
| `working-directory/change` | 20 | 目录变化不可见 |
| `session/end-seed`、`session`、`session-log-deepseek/delivery-accepted`、`web/deepseek-search-llm-request`、`session/title-llm-request`、`subagent/model-selection-policy`、`agent-preset/selected`、`model/selection`、`sandbox/mode`、`approval/policy`、`permission/preset` | 各 2–1038 | 元信息，建议只进 `/status`，不进 transcript |

（合计 50 种中，`rowsOfEntry` 显式处理 **7 种** + transient **1 种**；`buildRows` 额外读 `turn/start`、`step/start`、`tool/call.time`。）

### 4.2 行模型有、某模式没渲染

| 行字段/分支 | 缺口 |
| --- | --- |
| `tone='image'` | `renderNative` 有分支，但 `rowsOfEntry` **从不产出** `tone:'image'` → 死分支（图片实际走 `row.images`） |
| `row.images` | 原生只在 user 气泡内渲染；assistant 行带图不渲染（当前数据也不会出现） |
| `row.chars` | 原生只用来定 `Think` 预览，不显示字符数（设计如此，需在规格里固定） |
| `row.dot` | 只有 `renderLogRow` 用（7px 点）；原生用 2px 点且**无状态色** |
| `row.path` | 只有 `renderLogRow` 有 `↗`；原生工具卡没有 |
| `row.diff` + `row.full` 同时存在 | `renderLogRow` 走 `details` 分支（diff 优先），`renderNative` 两者都渲染（diff 在体、full 在 details）→ 行为不一致 |
| `row.seconds` | 卡片/日志把它拼进结果文本首行；原生放 `summary` 尾部 → 位置不一致（可接受，需固定） |

### 4.3 三模式处理方式不一致（需拍板或按 §3 统一）

1. **assistant 正文**：原生/卡片解析 markdown，日志不解析 → **保留差异**（日志定位是 CLI）。
2. **用户消息前缀**：原生/卡片剥 `❯`，日志保留 → 保留。
3. **思考标题**：原生 `Think + 72 字预览`；卡片/日志 `⋯ 思考 · 1284`（字符数）→ 保留（信息密度取向不同），但**首行预览在卡片/日志缺失**，见 §7-Q3。
4. **工具结果耗时**：原生 `summary` 尾部；卡片/日志拼在结果文本里 → §3 已统一为"原生 summary 尾部、其余首行"。
5. **ANSI**：原生丢色、其余保留 → **必须统一为保留**（§3 INFO-15）。
6. **失败态**：原生工具头无红点、卡片/日志有 → **必须统一**（§3 INFO-14）。
7. **`▸/▾` 字符**：原生用 `\25B8/\25BE`（`▸▾`），日志行用相同字符 → 一致，保持。

---

## 5. 数据可得性（逐项：取哪个字段 / 拿不到怎么降级）

| 项 | 取法 | 结论 |
| --- | --- | --- |
| 5.1 工具耗时 | `tool/call.time` → `tool/result.time`（毫秒差 /100 取 0.1s） | **拿到**；但 `buildRows` 用单个 `pendingCallTime` 变量配对，**并行工具调用会串**（后一个 call 覆盖前一个）→ 目标：按 `callId` 建 Map 配对，`tool/result.message.toolCallId` 是现成键 |
| 5.2 工具失败 | `tool/result.message.isError` / `data.error={code,name}` / `data.reason` | 拿到 |
| 5.3 diff 与 +/− 统计 | `editSummaryOf(arguments)`：`old_string`/`old_str` → `-` 行，`content`/`new_string`/`new_str` → `+` 行 | **部分**：非宿主 diff、无 hunk 上下文、`write` 新建时 `removed=0`、`added` 是 `countLines(new)` 而非 diff 增行数；上限 200 行 |
| 5.4 图片原始信息 | `content[].image.attachment`：`attachmentId`（`sha256:<64hex>`）、`mediaType`、`width`、`height`、`bytes`、`name` | **拿到**（含原始文件名，可显示在退化卡上）；二进制只能经 `/api/dsh-cli/attachment?sha=`，取不到即 168×120 退化卡 |
| 5.5 子智能体耗时/状态 | `job/registered.startedAt`、`job/settled.finishedAt/status/cause/detail/producerReported`；关联键 `toolCall.callId` / `owner` | **部分**：状态与耗时**拿到**；子会话的 token/工具数/正文**拿不到**（在子 session 文件，本面板只订阅读当前会话窗口）→ 降级为不显示这些维度 |
| 5.6 变更文件清单 | `workspace/changes` **只有 `{turn}`** | **拿不到**文件列表 → 降级为"本回合编辑调用汇总"（数 `tool/call` 里 `editSummaryOf` 非 null 的条数） |
| 5.7 命令结果文本 | `command/done.{kind,text,sourceEventSeq}` | **部分**：实测存在 `text` 为空、`kind` 非 ok 的 `done`（且 `text` 3933 字符的长文本也会出现）→ 空文本不渲染空行 |
| 5.8 系统提示全文 | `system/message.message.content[].text`、`developer/message`；`request/context.systemPromptUpdate` 仅增量 | **部分**：完整 system prompt 只能从第一条 `request/header` 之前的 `system/message` 拼，窗口不从会话头开始时**拿不到** → 降级为"增量"标签 |
| 5.9 token 统计 | `assistant/message.usage` 5 字段（`inputTokens`/`outputTokens`/`totalTokens`/`cacheReadTokens`/`cacheWriteTokens`）；`compaction/summary.usage` | **拿到**（逐回合）；**逐步骤实时**只有窗口估算 → 标 `≈` |
| 5.10 回合/步骤编号 | `turn/start.data.turn`、`step/start.data.step`；`buildRows` 已把 `turn` 盖到每行 | 拿到；`step` 只盖到 `tool/result` 行 |
| 5.11 待办 | `todo/write.data.todos[{content,status}]` | 拿到；**无 id/优先级/依赖**字段 → 按行序渲染 |
| 5.12 goal | `goal/change.goal.{objective,maxGoalRounds,phase,revision,roundsStarted}` | 拿到；`phase` 为 `active`/`done` 等字符串 |
| 5.13 宿主注入来源 | `user/message.data.source.kind`（21 种实测值） | 拿到；10 条**无 `source`** → 按 meta 行处理 |
| 5.14 状态行上下文占用 | `contextPressure` / `contextBreakdown` projection（客户端已有） | 拿到 |
| 5.15 子智能体"正在跑哪个工具" | 无字段（只有 job 级 label） | **拿不到** → 不显示，避免伪造 |
| 5.16 工具耗时（日志基线） | `tool/result.time − tool/call.time`（毫秒差，显示 0.1s 精度） | **拿到**；但并行调用需按 `callId` 配对，单变量 `pendingCallTime` 会串（见 §5.1） |
| 5.17 思考耗时 | entries **没有** think 起止时间；只能用 `assistant/message.time − step/start.time` **近似** | **拿不到真值** → 近似值带 `~`；近似也取不到（窗口缺 `step/start`）→ `✻ 思考` 后**不显示耗时**，不许编造 |
| 5.18 diff 真实文件行号 | `editSummaryOf` 只有旧/新文本，**无行号** | **拿不到** → 降级为无行号 diff + `+N −M` 计数（§3 INFO-13）；未来接入行号才允许显示 |
| 5.19 退出码 / token / 模型（工具级） | `tool/result` 的 `meta` 只有 `{cwd}`；`error` 只有 `{code,name}`；entries 里**没有** exitCode、单次工具 token、工具所用模型 | **拿不到** → 不显示；失败只显示 `code: name`，不猜 exit code；token 只在会话/回合级显示 |
| 5.20 spinner 轮换相位 | 客户端状态（`activityText`），非事件 | 拿到（本地计时）；帧率由 `requestAnimationFrame`/1.4s 节奏决定，与数据无关 |

---

## 6. 可审计的验收清单（逐条可判定）

测量约定：所有尺寸用 `getComputedStyle(el)` / `el.offsetHeight` / `el.getBoundingClientRect()`；DOM 存在性用 `querySelector`；文本用 `textContent` 精确匹配（含前导空格）。视口统一 **1440×900**，面板占满中间列。`±1` 表示允许 1px 误差。

### 6.1 容器与共享基线

| 编号 | 模式 | 对象 | 预期值 | 怎么量 |
| --- | --- | --- | --- | --- |
| D-01 | 全部 | 列宽 | 无 max-width 上限，`offsetWidth == .dsh-cli-flow.clientWidth` | 量 `.dsh-cli-column` 的 `offsetWidth` 与 `.dsh-cli-flow` 的 `clientWidth`，误差 ≤ 0 |
| D-02 | 全部 | 列内边距 | `16px 20px 24px`（底边再加 composer 高度） | `getComputedStyle(.dsh-cli-column)` 的 `padding` |
| D-03 | 全部 | 字号/行高 | 根 chrome 12.5px / 20px；**日志 transcript 覆盖为 13px / 20px** | `getComputedStyle(.dsh-cli-root).fontSize` 与 `.dsh-cli-flow` 内首行的计算值 |
| D-04 | 全部 | 表单单滚动 | 页面只有一个滚动容器 `.dsh-cli-flow` | `document.querySelectorAll('.dsh-cli-flow').length === 1` 且其 `overflowY === 'auto'` |

### 6.2 原生

| 编号 | 模式 | 对象 | 预期值 | 怎么量 |
| --- | --- | --- | --- | --- |
| D-05 | 原生 | 用户气泡对齐 | 右对齐（气泡 `right` 距列右内边距 ≤ 1px） | `getBoundingClientRect()` 对比 `.dsh-cli-native-user` 与 `.dsh-cli-column` |
| D-06 | 原生 | 用户气泡宽度上限 | ≤ 列宽 82%（±1px） | `bubble.offsetWidth / column.clientWidth ≤ 0.82 + 0.001` |
| D-07 | 原生 | 气泡圆角 | 20px | `getComputedStyle(.dsh-cli-native-bubble).borderRadius === '20px'` |
| D-08 | 原生 | 气泡内边距 | 10px 16px | `padding` 计算值 |
| D-09 | 原生 | 气泡字号/行高 | 14px / 22px | 同上 |
| D-10 | 原生 | 正文容器 | `width === column 内容宽`，无收缩 | `.dsh-cli-native-answer.offsetWidth` 与 `.dsh-cli-column.clientWidth - 40` 差 ≤ 1 |
| D-11 | 原生 | 正文字体 | 比例字体栈、14px/24px | `fontFamily` 含 `system-ui`；`fontSize==='14px'`；`lineHeight==='24px'` |
| D-12 | 原生 | H1/H2/H3 | 21/30、19/28、18/26 | 三个标题的 `fontSize`/`lineHeight` |
| D-13 | 原生 | 段间距 | 16px | 相邻 `.dsh-cli-p` 的 `marginTop === '16px'` |
| D-14 | 原生 | 代码围栏 | `border-radius:16px`；`pre` `padding:6px 22px 20px`、11/19 | 计算值 |
| D-15 | 原生 | 代码复制按钮 | 代码块内存在，文本 `⧉`+`copy` 文案 | `querySelector('.dsh-cli-native-code-copy')` 非空 |
| D-16 | 原生 | 表格 | `width:100%`，单元格 `padding:10px 16px` | 计算值 |
| D-17 | 原生 | 工具行高 | 24px（±1） | `.dsh-cli-native-tool-head.offsetHeight ∈ [23,25]` |
| D-18 | 原生 | 工具行结构 | icon(16px) + name + 2px dot + args 单行省略 | 四个子节点存在；`.dsh-cli-native-tool-args` 的 `textOverflow==='ellipsis'` 且 `whiteSpace==='nowrap'` |
| D-19 | 原生 | 工具行内边距 | `padding: 0`；`gap: 6px` | 计算值 |
| D-20 | 原生 | 工具前缀禁区 | 原生工具卡内**不得**出现 `⏺` 或 `⎿` | `querySelector('.dsh-cli-native').textContent` 不含这两个字符 |
| D-21 | 原生 | 工具名颜色 | `--dsw-alias-label-primary` 解析值 | `getComputedStyle(name).color` 与 `getComputedStyle(root).getPropertyValue('--dsw-alias-label-primary')` 一致 |
| D-22 | 原生 | 结果折叠标题 | 文本匹配 `^output( · \d+ lines)?( · [\d.]+s)?$` | 正则测 `summary.textContent` |
| D-23 | 原生 | 结果容器 | `max-height:320px`、`overflow:auto`、11/19、`padding:6px 22px 20px` | 计算值 |
| D-24 | 原生 | 思考行 | 13/24，标题 `Think` + 首个非空行 ≤72 字符（超出以 `…` 结尾） | 计算值 + `summary.textContent.length ≤ 78` |
| D-25 | 原生 | 思考展开体 | `padding-left:14px; border-left:2px`；13/22 | 计算值 |
| D-26 | 原生 | 思考默认态 | `<details>` 的 `open === false` | 属性读取 |
| D-27 | 原生 | 错误条 | `.dsh-cli-native-note.error` 存在，12px，边框色为 error 色 | `getComputedStyle.borderColor` |
| D-28 | 原生 | 工具失败态 | 失败调用的头行 dot 颜色 = `--dsw-alias-state-error-primary` | 计算值（目标；现状不通过） |
| D-29 | 原生 | meta 行 | 右对齐、11.5px、`--dsw-alias-state-idle-primary` | 计算值 + `justifyContent==='flex-end'` |
| D-30 | 原生 | 图片 | `max-height:120px`（缩略图）/ `240px`（正文图） | 计算值 |
| D-31 | 原生 | ANSI | 含 `\x1b[31m` 的输出渲染出 `span.ansi-red`（不得丢色） | `querySelector('.dsh-cli-native-tool-pre .ansi-red')` 非空（目标；现状不通过） |
| D-32 | 原生 | Edit 行 | 文本匹配 `^✎ (Edit|Write) .+ \+N( −M)?$`；有 `↗` 按钮 | 正则 + `querySelector('.dsh-cli-native-tool .dsh-cli-more')`（目标） |
| D-33 | 原生 | 注入消息禁区 | 页面上不存在 `❯` 开头的注入行；`source.kind='time-context'` 不产生任何 DOM | 统计 `.dsh-cli-native-user` 数量与期望 user 消息数相等（目标；现状不通过） |

### 6.3 卡片

| 编号 | 模式 | 对象 | 预期值 | 怎么量 |
| --- | --- | --- | --- | --- |
| D-34 | 卡片 | 卡片边框 | `1px solid` 边框、`border-radius:8px` | 计算值 |
| D-35 | 卡片 | 卡片内边距/外边距 | `padding:6px 10px`；`margin:6px 0` | 计算值 |
| D-36 | 卡片 | 卡片字号 | 13px、行高 `1.6×13=20.8px`（±1） | 计算值 |
| D-37 | 卡片 | user 卡片底色 | `--dsw-alias-bg-layer-1` | 计算值 |
| D-38 | 卡片 | assistant 卡片宽度 | 满宽（`offsetWidth === column 内容宽`） | 对比测量 |
| D-39 | 卡片 | 连续同 tone 合卡 | 两条连续 user 消息 → 1 张卡片 | `querySelectorAll('.dsh-cli-card.user').length === 1` |
| D-40 | 卡片 | 工具行不是卡片 | 工具行无 `.dsh-cli-card` 祖先 | `closest('.dsh-cli-card') === null` |
| D-41 | 卡片 | 复制按钮 | 每张 user/assistant 卡片 1 个 `⧉` | 计数 = 卡片数 |
| D-42 | 卡片 | 标题降档 | H1 16px、H2 15px、H3 14px | 计算值（目标；现状 16/15/14 已符合，H4 13 需补） |
| D-43 | 卡片 | diff 行号 | 展开后每行有 `.dsh-cli-diff-n`，宽 30px | 计算值 + 计数 |
| D-44 | 卡片 | 图片 | 卡片内 `max-height:120px` 缩略图 | 计算值 |
| D-45 | 卡片 | 注入消息禁区 | 注入消息不产生 `.dsh-cli-card.user` | 卡片数 = 真人消息组数（目标） |

### 6.4 日志

| 编号 | 模式 | 对象 | 预期值 | 怎么量 |
| --- | --- | --- | --- | --- |
| D-46 | 日志 | 用户前缀 | 文本以 `❯ `（`\u276F` + 空格）开头，且用户行颜色 = brand 色（**蓝色只给用户**） | `startsWith('❯ ')` + `getComputedStyle().color` |
| D-47 | 日志 | 工具前缀 | 文本匹配 `^⏺ [A-Za-z]`；`⏺ ` 占 2 列，正文第 3 列 | 正则 + `summary.firstChild.getBoundingClientRect().left ≈ row.left + 2ch` |
| D-48 | 日志 | 结果前缀 | 文本匹配 `^  ⎿\u00A0`（2 空格 + `⎿` + NBSP，共 4 列），正文第 5 列 | `textContent.startsWith('  ⎿\u00A0')` + `getBoundingClientRect().left ≈ row.left + 4ch`（±1ch） |
| D-49 | 日志 | 结果缩进实现 | 用列偏移（`padding-left: 4ch` 或等宽网格），**不得**是 `10px` 这种与字体无关的固定值 | `getComputedStyle(.dsh-cli-row.output).paddingLeft` 含 `ch` 或换算后 ≈ 4 字符宽 |
| D-50 | 日志 | 结果折叠阈值 | 4 行输出 → 显示 3 行 + 折叠提示 `… +1 lines`；3 行输出 → 无提示 | 数 `\n` + 正则 `/… \+1 lines?/` |
| D-51 | 日志 | 无伪造状态点 | 工具行内**不得**出现 `.dsh-cli-dot`（Claude 无此元素） | `querySelectorAll('.dsh-cli-row.tool .dsh-cli-dot').length === 0`（目标） |
| D-52 | 日志 | 工具组折叠 | 连续 3 个工具行 → 1 个组，toggle 文本为 `▸ 3 行（已折叠）`（术语是"行"不是"步"） | 组数 === 1 + 正则 `/^▸ 3 行/` |
| D-53 | 日志 | 折叠摘要前缀 | 日志的结果折叠摘要以 `  ⎿ ` 起（**不是** `▸ `） | `details > summary` 文本前缀匹配 |
| D-54 | 日志 | details 缩进 | 展开体与结果同列（offset 4ch），行内 `padding-left` 一致 | 计算值 |
| D-55 | 日志 | markdown 必须解析 | 含 ```` ```js ```` 的正文渲染出代码块（`.dsh-cli-native-code` 或日志等价）；含 `|a|b|` 渲染出 `<table>` | `querySelector` 非空 |
| D-56 | 日志 | 字号/行高 | 基础 13px / 20px；结果 12.5px / 18px；diff 行高 18px | 三个计算值 |
| D-57 | 日志 | ANSI 保留 | `span.ansi-green` 存在；`ansi-dim` 为 `opacity .65` | `querySelector` + 计算值 |
| D-58 | 日志 | 注入消息禁区 | 无 `❯` 开头的注入行 | 计数比对（目标） |

### 6.5 跨模式（数据/去重/性能）

| 编号 | 模式 | 对象 | 预期值 | 怎么量 |
| --- | --- | --- | --- | --- |
| D-59 | 全部 | 行窗口上限 | 最多 600 行（`buildRows` limit） | 构造 1000 条事件，数行数 ≤ 600 |
| D-60 | 全部 | 流式去重 | 同一段文字出现次数 = 1 | 先 `transient` 再 durable，`textContent` 计数 |
| D-61 | 全部 | 工具耗时精度 | 显示 `X.Ys`，且 `|显示−真实| ≤ 0.05s` | 注入已知 time 的 call/result，读文本 |
| D-62 | 全部 | 回合耗时 | `dim` 行 `· 用时 Xs` 出现 1 次/回合 | 计数 + 正则 |
| D-63 | 全部 | 无效事件静默 | `step/start|step/end` 不产生行；`compaction/prune` 不产生行 | 数 DOM 行数增量 = 0 |
| D-64 | 全部 | 子智能体徽标（目标） | `job/registered`（已消费） + settled 后，行内出现 `✓ 完成` 与 `\d+(\.\d+)?s` | 正则 + 文本 |
| D-65 | 全部 | 注入不污染历史 | Ctrl+R 不含注入文本 | 打开历史浮层，匹配注入首 12 字符为 0 命中 |
| D-66 | 全部 | 模式切换保位 | 切换三模式后滚动位置偏差 ≤ 32px | 切前/切后 `scrollTop` 差 |
| D-67 | 全部 | 失败用例可复现 | 用 test/render.mjs 的同一 fixture，三模式均不抛异常 | 断言渲染函数返回节点数 > 0 |

### 6.6 日志模式 · Claude Code 字节基线

| 编号 | 模式 | 对象 | 预期值 | 怎么量 |
| --- | --- | --- | --- | --- |
| D-68 | 日志 | 工具行网格 | `⏺ ` 前缀 2 列；工具名与左括号紧随，无 `name = ` 之类填充 | `firstChild.textContent === '⏺ '`（长度 2） |
| D-69 | 日志 | 工具行颜色 | **不是** warn 色：`computed color !== resolved(--dsw-alias-state-warn-primary)`，也 ≠ success/error | `getComputedStyle(row).color` 与三色 token 对比 |
| D-70 | 日志 | edit 行颜色 | 行文本本身不是 success 绿；绿色只出现在 `+` 与新增行 | 同上 |
| D-71 | 日志 | 结果前缀 | `"  ⎿\u00A0"`（4 列），正文第 5 列 | `textContent` 前缀 + `rect.left − row.left ≈ 4ch ±1` |
| D-72 | 日志 | 结果折叠阈值 | 第 4 行起才出现 `⎿ … +N lines`，`N = 总−3` | 注入 5 行文本，正则取 `N` 是否为 2 |
| D-73 | 日志 | 折叠可达性 | 折叠提示是 `<button>`/`<details>`（`tabIndex >= 0` 或 `details` 内 summary），不是正文里的裸字符串 | `querySelector('button, details')` 非空 + `document.activeElement` 可聚焦 |
| D-74 | 日志 | Read 不展内容 | Read 结果文本匹配 `/^Read \d+ lines$/`，且**不含**文件内容 | 正则 + 内容首行不出现在 `textContent` |
| D-75 | 日志 | Write 摘要 | `Wrote N lines to <path>` | 正则 `/Wrote \d+ lines to /` |
| D-76 | 日志 | Update 摘要 | `Updated <path> with N addition(s) and M removal(s)` | 正则 `/Updated .+ with \d+ addition/` |
| D-77 | 日志 | 代码正文缩进 | 写入内容/代码正文起始列 = 9（offset 8ch，±1ch），行号右对齐约 5 列宽 | 测首个内容字符的 `rect.left − row.left`；行号区右边界一致（±1px） |
| D-78 | 日志 | diff 标记列 | `+`/`-` 标记位于第 10 列（offset 9ch，±1ch） | 同 D-77 |
| D-79 | 日志 | diff 行号不伪造 | 无真实行号时不渲染行号列；**禁止**输出 1,2,3… 的连续下标 | 若源码/数据无真实行号，`querySelectorAll('.dsh-cli-diff-n').length === 0` |
| D-80 | 日志 | 失败默认展开 | 失败结果默认可见前 5 行（`details.open === true` 或直接渲染 5 行） | 属性/行数断言 |
| D-81 | 日志 | 思考提示单标记 | 摘要匹配 `/^✻ 思考 · \d+s$/` 或（无耗时时）`/^✻ 思考$/`；**不含** `⋯`、不含字符数 | 正则 + `!/[⋯·]\s*\d{2,}/` |
| D-82 | 日志 | 思考展开体 | `padding-left = 2ch`，`border-left-width === '0px'`，颜色 = dim | 计算值 |
| D-83 | 日志 | 垂直节奏 | 工具行↔结果 `0`；工具块间 `4px`；块与正文 `12px`；用户块 `上 12 下 6`；assistant 段间 `8px`；回合行 `上 10 下 4` | 各相邻节点的 `marginTop/marginBottom` |
| D-84 | 日志 | 字号/行高矩阵 | 基础 13/20、结果 12.5/18、diff 18 | 三个计算值 |
| D-85 | 日志 | 分组术语 | toggle 文本用 `N 行`；**不得**出现 `N 步` | 正则 `/步/` 命中数 === 0 |
| D-86 | 日志 | 围栏渲染 | ```` ``` ```` 围栏渲染出代码块容器，反引号不出现在文本里 | `querySelector('.dsh-cli-native-code, pre')` 非空 + 文本不含 ```` ``` ```` |
| D-87 | 日志 | 表格渲染 | `|a|b|` 渲染 `<table>` | `querySelector('table')` 非空 |
| D-88 | 日志 | spinner 集合 | 运行态的 spinner 字符 ∈ `{✻, ✢, ✳, ✽, ✶, ·}` | 取文本首字符比对集合 |
| D-89 | 日志 | 回合状态行 | 匹配 `/^✻ \d+(\.\d+)?s( · ↓ \d+(\.\d+)?k? tokens)?$/`，dim 色 | 正则 + `color` |
| D-90 | 日志 | 无粗体 | 日志模式内所有可见文本 `fontWeight <= 500` | 遍历 `getComputedStyle` 取 max |
| D-91 | 日志 | 警告黄准入 | 只有 retry/warn 行使用 warn 色；工具行与 edit 行为 0 | 统计 warn 色节点，比对预期集合 |
| D-92 | 日志 | 增减底色 | `+` 行 background ≈ 12% success、`-` 行 ≈ 12% error（无色值时用 `rgba(...,0.12)`） | `getComputedStyle().backgroundColor` 解析 alpha ≈ 0.12 |
| D-93 | 日志 | 蓝色唯一 | brand 色只出现在 `❯` 与链接/复制按钮 | 统计 brand 色节点类型 |
| D-94 | 日志 | 思考展开上限 | 展开内容 ≤ 4000 字符，超出显示截断提示 | `textContent.length <= 4000` + 提示文案存在 |
| D-95 | 日志 | 参数类型摘要 | Bash 行内是命令原文（含空格/管道）；Read 是路径；Grep 是 `pattern, path`；Web 是 url；**不含** `{"` 或 `key=`（未知工具除外） | 正则 `!/\{"|\\"/` + 各工具形状断言 |

**合计 95 条**（D-01 … D-95，其中 D-46…D-58 与 D-68…D-95 属日志模式）。标注"目标；现状不通过"的必须由红转绿：D-28、D-31、D-32、D-33、D-42、D-45、D-48、D-49、D-50、D-51、D-52、D-53、D-55、D-56、D-58、D-64、D-68…D-95（日志基线整组）。

---

## 7. 待确认项

| 编号 | 取舍 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | 日志模式 diff 的展开上限 | A. 与 Claude 一致：hunk 上下文 2 行、diff 总行 > 20 即折叠，展开后最多 20 行；B. 展开到 200 行（当前 `editSummaryOf` 上限） | **A**：实测基线就是 20，超过只留摘要 + `… +N lines`；但需保留 `row.full` 供 `/diff` 看全文 |
| Q2 | 卡片模式的工具调用是否升级为真卡片 | A. 保持现状（退回单行日志行，卡片只属于 user/assistant）；B. 每个工具调用一张 8px 卡片 | **A**：与"卡片只做消息级扫读"定位一致；B 会让长回答被工具卡切成碎片，且与 README 现有截图不符（README 需要同步改，见 Q6） |
| Q3 | 日志/卡片思考行是否保留预览文本 | A. 只显示 `✻ 思考 · 12s`（照 Claude，无预览）；B. 追加 72 字符预览 | **A**（已按实测定案）：Claude 不给预览，一眼判断靠耗时；原生保留 72 字符预览，作为"富文本模式更啰嗦"的差异 |
| Q8 | 日志里 Read 之外的只读工具（Grep/Glob）是否也只给计数不给内容 | A. 照 Claude：先给 `12 matches in 4 files`，内容折叠在控件里；B. 直接给前 3 行命中 | **A**：与 Read 的"永不摊开"一致，且日志用户的下一步通常是再查而不是读全文 |
| Q4 | 注入通知（time-context/runtime-context/skill-catalog…）是否允许出现在 transcript | A. 全部静默，只在 `/status` 计数；B. 折叠成一行 `· 宿主注入（N 条）` 的聚合行 | **A**：用户明确厌恶"假用户消息"，聚合行仍会打断阅读节奏；`/status` 已能承载诊断需求 |
| Q5 | `agent-message`（子智能体 → 父的 send_message）如何呈现 | A. meta 行 `· 子智能体消息`（不进历史）；B. 当作可回复的用户气泡 | **A**：它不是用户输入，Ctrl+R 与"重发"语义都会错；需要回复时走 `send_message` 工具 |
| Q6 | 是否同步修正 README/DETAIL 的过时描述（本文件不改它们） | A. 另开任务改；B. 保留，以本文件为准 | **A**：`docs/DETAIL.md:10,11,12,23` 与 `README.zh-CN.md:58` 已与代码相反，留着会误导审计；但按本次铁律不由本文件改动 |
| Q7 | 原生的 `↗` 打开文件按钮放哪 | A. 工具头右侧（与徽标同区）；B. 展开体底部 | **A**：头行是唯一常显区域，放体里折叠后就点不到 |

---

## 附：本文件依赖的实测数据摘要

- 会话文件：**1142** 个（`~/.dsh/sessions` + `/tmp/dsh-audit/sessions`），解析行 **510454**，坏行 **0**。
- 事件 type：**50** 种；工具名：**44** 个；`user/message.source.kind`：**21** 种（含 `none` 10 条）；assistant content block：`tool-call` 102889 / `reasoning` 55123 / `text` 16849 / `tool_use` 30（旧格式）。
- `assistant/chunk` 子类型：`block-end` 6828、`block-start/tool-call` 4770、`usage` 4240、`finish` 4240、`block-start/text` 1652、`reasoning-delta` 1442、`tool-call-delta` 1384、`block-start/reasoning` 814、`text-delta` 602。
- `turn/end.reason.kind`：`completed` 4436、`error` 226、`aborted` 123、`interrupted` 35、缺失 2。
- `tool/result.error` 形状：`{code,name}`，共 1247 条。
- `assistant/message.usage` 字段出现次数：`inputTokens`/`outputTokens` 77169、`totalTokens` 72693、`cacheReadTokens` 70952、`cacheWriteTokens` 14。
