<h1 align="center">dsh-cli-panel</h1>

<p align="center">
  <b>DeepSeek Harness 的 Claude Code 形状终端工作区。</b><br>
  整窗面板、一条连续 transcript、一行输入、键盘优先。
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.zh-CN.md"><b>简体中文</b></a>
</p>

<p align="center">
  <img alt="release v1.0.82" src="https://img.shields.io/badge/release-v1.0.82-blue?style=flat-square">
  <img alt="license: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square">
  <img alt="1,459 条测试断言" src="https://img.shields.io/badge/tests-1459%20assertions-brightgreen?style=flat-square">
  <img alt="platform macOS" src="https://img.shields.io/badge/platform-macOS-lightgrey?style=flat-square">
  <img alt="DSH 0.2.2-rc.5" src="https://img.shields.io/badge/DSH-%E2%89%A5%200.2.2--rc.5-blueviolet?style=flat-square">
  <img alt="GitHub stars" src="https://img.shields.io/github/stars/biedongbin/dsh-cli-panel?label=stars&style=flat-square">
  <img alt="GitHub issues" src="https://img.shields.io/github/issues/biedongbin/dsh-cli-panel?label=issues&style=flat-square">
  <img alt="CI" src="https://github.com/biedongbin/dsh-cli-panel/actions/workflows/check.yml/badge.svg">
</p>

> release / tests / license / platform / DSH 这五枚徽章仍是静态的，随每次发版手工更新；stars、issues 与 CI 三枚是动态的。

---
> CLI 默认以**面板形态**运行，宿主原生对话不受影响。`home=conversation`（`?cliHome=`/`#cliHome=`/`localStorage["dsh-cli.home"]="/home conversation"`）是**可选**形态，会接管**所有会话**的对话主区。

## 是什么

**dsh-cli-panel** 是 [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh)（DSH）的客户端插件：把聊天界面换成终端形状的工作区——整窗面板、连续 transcript、单行输入、一切以键盘为主。会话、工具、权限与持久化仍由 DSH 提供；插件只负责表面与交互习惯，不是第二个运行时。

它是一个已经迭代多版的真实插件：1.0.0 是首次公开发布，对应内部迭代号 **6.15.4**，版本号换算写在 release 说明里。没有 npm 包，也没有构建步骤——这个仓库本身就是产物。

## 演示

<p align="center">
  <img src="docs/assets/demo.gif" alt="dsh-cli-panel 演示：发提示词、markdown 表格与代码复制、Ctrl+R 历史搜索、/ 命令面板、? 快捷键表、卡片／日志／原生三种模式" width="900">
</p>

一次提示词得到 markdown 表格与带复制按钮的代码块，`Ctrl+R` 反向历史搜索并按 `sleep` 过滤，`/` 命令面板，`?` 快捷键表，最后在卡片、日志、原生三种 transcript 模式之间切换。录制自隔离 DSH 实例，1440×900，已裁到面板区域，**由真实截图按约 10 fps 采样而成——这是截图串，不是录屏**；发送到回复之间的模型等待被剪掉。片段里状态行显示 `v6.15.4`，因为录制发生在 6.15.4 内部迭代期间；本次发布打的是 `v1.0.82`。

| 卡片模式 | 日志模式 |
| --- | --- |
| <img src="docs/assets/mode-cards.png" alt="卡片 transcript 模式，每条消息一张卡片" width="440"> | <img src="docs/assets/mode-log.png" alt="日志 transcript 模式，ANSI 颜色与折叠的工具组" width="440"> |

| 分屏 | 面板内文件预览 |
| --- | --- |
| <img src="docs/assets/split-panes.png" alt="三个窗格并排，各自绑定不同会话" width="440"> | <img src="docs/assets/file-preview.png" alt="面板内文件预览，带行数与字节数" width="440"> |

*所有静态图都是真机截图，取自 6.x 内部迭代期间。*

## 功能

### 三种 transcript 模式

同一个会话有三种读法；窗格右上角的模式按钮按会话切换，选择会被持久化。

- **`native`**（默认）——直接嵌入宿主自己的 Conversation（通过 `conversation.content` factory slot、`embedded` 变体）：气泡、markdown、代码块、工具卡、时间戳都由宿主渲染，与本插件无关；宿主该席位不可用、抛错或变体变化时回落到本插件自己的 native 渲染器（本轮仍保留），`?cliEmbed=0` 或 `localStorage['dsh-cli.embed'] = '0'` 可强制回落。嵌入视图**满宽左对齐**（宿主那条 `min(100% - 32px, 920px)` 居中列宽与 24px 滚动内衬被取消，只保留 14px 内边距）；正文视口**在输入框上沿结束**（`embedRect.bottom === composerRect.top`，实测 gap 0px）；图片缩略图由宿主图库渲染，宿主画面 0 个 `<img>` 而本插件模型有图片行时自动回落 `renderNative`（走 `/api/dsh-cli/attachment`）；切到卡片/日志时嵌入**卸载**（`data-native-embed="none"`）再挂回。
- **`cards`**——每条消息或工具调用是一张卡片；ANSI 颜色、diff 行号与锚点都保留。
- **`log`**——经典终端日志：`❯` 提示前缀、ANSI 颜色、连续工具调用折叠成一行。

模式切换器：默认 v2 预设下位于**状态行最右端、版本号右边**（`.dsh-cli-statline`）；v1 预设收在 chip 行内（`+` 之后、权限 chip 之前）；窄窗（<700px）收成 `▾`；`Ctrl+Shift+M` 循环。

### 面板与分屏：最多 3×3

- 面板是整窗界面，四个入口都能进：侧边栏 **CLI** 一行、对话标题栏的 `>_` 按钮、对话视图里的 **CLI** 标签、主面板。**对话视图里的 CLI 标签是有意简化的视图**：只提供 transcript、输入、浮层与设置；多窗格、右上角宿主按钮（`…`/`▯`）与右侧栏只在侧边栏面板入口提供。
- 把会话标签拖到窗格边缘即可拆分，拖分隔条改比例。窗格上限 **9**（3×3）；支持上下堆叠与左右并排两种布局。
- 每个窗格各有自己的标签组、活动会话、transcript 模式与草稿；在一个窗格里切换、重命名或分叉会话，不影响其他窗格。
- 窗格栏的 `＋` 打开该窗格的会话选择器；拆分靠把会话标签拖到窗格边缘，每个窗格的草稿在切换页面、切换会话、浮层开合与拆分之后都还在。

### 键盘优先

`KEY_SPECS` 里有 **21** 条键位。最常用的几条：

| 键位 | 作用 |
| --- | --- |
| `Ctrl+R`（macOS）／`Ctrl+Shift+R` | 跨会话反向历史搜索，带相对时间；选中行**行内换行显示全文**，不再有独立预览块。`Ctrl+S` 在搜索打开时循环范围 *所有会话 → 本会话 → 本项目* |
| `Opt+P`／`Alt+P` | 模型选择（macOS 某些键盘布局会发出 `π`，处理器同样接受） |
| `Esc`／`Esc Esc` | 单按 `Esc` 只开一个 500 ms 窗口，别的什么都不做；第二按才取消正在跑的回合，空闲时清空草稿 |
| `Ctrl+C`／`Esc` | 本地 `!命令` 运行时中断它（`Esc` 仅在浮层未打开时生效） |
| `Ctrl+O` | 全部展开／折叠可折叠行，包含 diff 行 |
| `Ctrl+G` | 跳转到某个回合（回合列表浮层） |
| `Ctrl+T` | 待办浮层 |
| `Ctrl+L` | 清空视图 |
| `\` + `Enter` | 换行而不是发送（`Shift+Enter` 同样可以） |
| `?` | 输入框为空时打开快捷键表 |

`Ctrl+R` 搜的是所有会话，不只是当前会话；标题显示当前范围，`Ctrl+S` 循环切换，每行带相对时间，`Enter` 把选中的提示词回填输入框。

完整表见[用法](#用法)。

### 一行输入框

- **草稿会保留。** 草稿按窗格、按会话存；关面板、切会话、开浮层、拆分窗格都不会丢；`↑`／`↓` 在光标边界上翻历史，并把没发出去的草稿放在一边。
- **图片可粘贴。** `Ctrl+V` 把图片挂成缩略图 chip；textarea 里每张图占一个**可见**字符 `▣`（U+25A3）——一张图一个字符，`Backspace` 落在占位符上就删掉对应的那一张。草稿与历史输入按 `{text, images}` 结构化存储，旧字符串仍能读出。
- **长文本折叠。** 长粘贴在输入框里折叠成 `[pasted #N]`，发送时展开还原。原文只在内存里——页面重载后会提示重新粘贴，而不是把占位符发给模型。
- **`/` 打开命令面板**（内置命令 + 宿主命令 + 技能）；`Tab` 补全高亮项，输入完整 `/命令` 按一次 `Enter` 立即执行。
- **`@` 补全文件路径**，走宿主的 workspace 目录服务（宿主没暴露时浮层会直说，而不是静默失败）；点击路径在面板内预览，带行数与字节数——目录与不存在的路径会明确提示。

### 侧栏会话列表（可选）

宿主的会话浏览区可以换成三层列表：置顶会话、按项目分组、归档区。**默认关闭**——升级后侧栏仍是宿主原生列表，除非你显式打开。

`/sidebar cli` 在当前运行的 app 里装上我们的列表并记住选择；`/sidebar host` 恢复宿主浏览器；`/sidebar` 显示当前值和用法。同一个开关是 `localStorage['dsh-cli.sidebar']`（`'cli'` 或 `'host'`）。实现上插件注册进宿主声明为 single 的 `sidebar.workspaces` 槽，`priority: -1`；宿主自己的注册保持默认 0，所以卸载我们的条目后宿主列表立刻回到同一个座位。品牌行、面板图标行、New Session、设置和 footer 都不动。

列表由纯函数 `CORE.sidebarSections` 生成：置顶层取 `pinnedSessionIds` 中未归档者（新的在前）；项目组取 `workspaces.items`，当前 cwd 所属项目排最前，其余按组内最新会话排；组内成员保持宿主保存的 `workspace.sessionIds` 顺序；归档层按 `archivedSessionIds`（默认折叠，折叠状态存在 `dsh-cli.sidebar.archive`）。行高 28px、标题 13/20、相对时间、运行中右侧绿点；显示名是 `title || displayTitle`（DSH 没有单独的 customTitle 字段）。单击行通过宿主自己的 `uiWorkspace.openSession` 打开；右键或 `⋯` 提供重命名（行内输入框）、置顶/取消、归档/恢复。同项目内拖拽调用 `workspaces.insertSessionBefore` 并持久化；跨项目拖拽只给提示，因为宿主没有跨项目移动接口。

任何失败路径都会恢复宿主列表并打印 `[dsh-cli-panel] sidebar: fallback to host`：注册抛错（不接管）、我们条目外层的 React error boundary 捕获渲染异常、或 3 秒内没有渲染出列表。回退同时把开关写回 `host`，因此崩溃不会把人困在可选列表上。`window.__DSH_CLI_SIDEBAR_CRASH__ = true`（或 `?sidebarCrash=1`）是触发 boundary 的诊断入口。

### 本地 shell（`!命令`）

`/shell status|on|off` 是开关。Host 是唯一权威——每条 `!` 命令执行前都重新读回开关状态——开关文件（`~/.dsh/profiles/desktop/dsh-cli.shell.json`）**fail-closed**：文件缺失、损坏或不可读一律视为关闭。关闭时 `!` 开头只打一行 `shell 未启用，输入 /shell on 开启`，不执行、不发模型。

`!命令` 通过 Host 的五条路由在本地执行：`GET /api/dsh-cli/shell/state`、`POST /api/dsh-cli/shell/enable`、`POST /api/dsh-cli/shell`、`GET /api/dsh-cli/shell/stream?id=`、`POST /api/dsh-cli/shell/kill`。Host 用 `/bin/bash -lc <cmd>` 以 detached 方式在窗格 cwd 里执行，输出上限 **1 MB**，超时 **300 s** 强杀，客户端断开即 **SIGKILL**。命令行与输出只进 transcript：不进对话上下文、不调用 `prompt`、不写 `dsh-cli.history.*`。只有单个前导 `!` 才算 shell——`!!x` 与单个 `!` 都按普通提示词处理。

三种 transcript 模式共用 `renderShell` 渲染这一行；`chunk` 事件流式追加到同一行，`exit` / `error` 收尾 footer。命令行是 `! pwd`，输出在 `  ⎿  ` 缩进下，stderr 用错误色，footer 是次级色的 `(退出码 0 · 12ms)`；非 0 退出或启动失败转错误色，撞到 1 MB 上限时追加 `（输出已截断）`。输出超过 **200** 行时只留前 20 行，其余折叠成 `… 另有 N 行`（英文界面为 `… +N lines`）。

命令运行中按 `Ctrl+C`，或浮层未打开时按 `Esc`，会发 kill 请求并把 footer 改成 `(已中断)`；窗格卸载会关闭 `EventSource` 并发 `keepalive` kill，不留孤儿进程。`/shell on` 会打一行警告：`已启用本地 shell：输入 !命令 将直接在你的机器上执行，输出不进对话上下文`。

### 本地队列

回合运行中发的消息进本地队列，不会直接丢进会话。回合结束时合并成一条——各条之间空一行——再按顺序投递。每条排队消息也可以单独立即发送或删除（`Ctrl+Enter` 发送队列里的第一条）。只有 `prompt` 调用成功之后该行才会被移除，且每行都有防重入，连点不会重复发送。

### Host 半边

插件还注册了一个很小的 Host 半边：

- **10 条 exact 路由**——原有五条 `/api/dsh-cli/search`、`/attachment`、`/commands`、`/file`、`/catalog`，加上五条本地 shell 路由（`/shell/state`、`/shell/enable`、`/shell`、`/shell/stream`、`/shell/kill`）。
- **本地 shell 默认关闭且 fail-closed**——开关是插件自己的 `dsh-cli.shell.json`，从不碰宿主配置；文件缺失、损坏或不可读一律视为关闭。
- **`/file` 有白名单**：只有 `realpath` 落在 `$HOME`、host 当前工作目录或 `/tmp` 之下的普通文件才会被送出。越权 `403`；目录、FIFO、设备 `400`；超过 **256 KiB** 的文件 `413`；错误只回显 basename。
- **`/search` 是扫描，不是索引**：走会话存储最近 **30 天**（每次查询最多 **150** 个文件、60 条命中（每会话最多 3 条）、每文件解压上限 **8 MB**），触顶时返回 `truncated`。
- 客户端是**单文件、无依赖、无构建步骤**，React 由宿主注入。这是 manifest 里的平台契约，不是风格选择。

## 安装

**要求：** macOS 上的 DeepSeek Harness 桌面应用，DSH `>=0.2.2-rc.5 <0.3.0`（声明在 `engines` 里）；只有想跑测试套件时才需要 Node.js。

这个 bundle 还没上 npm，所以从 checkout 安装。

**方式 A —— 把 checkout 软链进 desktop profile（开发时就是这么用的）：**

```bash
git clone https://github.com/biedongbin/dsh-cli-panel ~/workspace/dsh-cli-panel
ln -sfn ~/workspace/dsh-cli-panel ~/.dsh/profiles/desktop/node_modules/dsh-cli-panel
```

**方式 B —— 插件管理器：** 打开 **插件 → 添加插件**，填这个目录的绝对路径，安装并启用 `dsh-cli-panel`。

**然后完全退出应用（`Cmd+Q`）再重新打开。**

> **刷新页面没有用。** 客户端插件只在应用启动时读一次，所以改完 `client.js` 必须完全退出应用再开才会生效。如果改代码看起来毫无反应，原因就是这个。

**验证：** 侧边栏出现 `CLI` 一行；面板状态行显示构建版本——本发布里是 `v1.0.82`。

## 用法

### 快捷键

`KEY_SPECS` 共 21 行；其中五行是分发规则（选择器的 `Esc`、焦点在输入框外时的浮层 `Esc`、每个浮层自己的按键、图片预览层按键，以及 shell 中断规则）而不是独立快捷键，为了和注册表数目一致也列在表里。

| # | 键位 | 生效面 | 作用 |
| --- | --- | --- | --- |
| 1 | `Esc` | window | 关闭会话选择器 |
| 2 | `Esc` | window | 焦点不在输入框时关闭已打开的浮层 |
| 3 | `Ctrl+R`／`Ctrl+Shift+R` | 输入框、window | 反向历史搜索 |
| 4 | `Opt+P`／`Alt+P` | 输入框、window | 模型选择 |
| 5 | 浮层按键 | 输入框 | 每个浮层自己的键：`Esc` 关闭、方向键移动、`Enter` 选中 |
| 6 | `?` | 输入框（为空） | 快捷键表 |
| 7 | `Ctrl+G` | 输入框、window | 跳转到某个回合 |
| 8 | `Ctrl+T` | 输入框、window | 待办／任务浮层 |
| 9 | `Ctrl+O` | 输入框、window | 全部展开或折叠可折叠行 |
| 10 | `Ctrl+S` | 输入框 | 暂存草稿，或取回上一份暂存 |
| 11 | `Ctrl+L` | 输入框、window | 清空视图 |
| 12 | `Ctrl+C` | 输入框（非空） | 清空草稿 |
| 13 | vim 键位 | 输入框（`/vim` 开启） | `Esc` 普通模式；`i` `a` `h` `l` `0` `$` `x` |
| 14 | `↑`／`↓` | 输入框 | 在文本两端翻提示历史，并保住未发送的草稿 |
| 15 | `Tab` | 输入框 | 补全高亮的命令或技能 |
| 16 | `Ctrl+Enter`／`Cmd+Enter` | 输入框、window | 立即发送队列里的第一条 |
| 17 | `Enter` | 输入框 | 发送；`\`+`Enter` 与 `Shift+Enter` 是换行 |
| 18 | `Esc` `Esc` | 输入框 | 500 ms 窗口；第二按取消正在跑的回合，空闲时清空草稿 |
| 19 | `Esc`／`←`／`→` | 预览层 | 关闭大图，或在同一条消息的多张图之间切换 |
| 20 | `Ctrl+Shift+M` | 输入框、window | 循环切换 transcript 模式：原生 → 卡片 → 日志 |
| 21 | `Ctrl+C`／`Esc` | 输入框、window | 中断正在运行的本地 `!命令`（`Esc` 仅在浮层未打开时生效） |

### 斜杠命令

28 条内置命令，分组与 `/help` 一致。其他 `/` 开头的内容交给宿主的命令表。

**会话（7）**

| 命令 | 作用 |
| --- | --- |
| `/new` | 在当前目录新建会话 |
| `/resume` | 切换会话 |
| `/rename` | 重命名会话 |
| `/rewind` | 从某条消息分叉 |
| `/branch` | 在当前位置分叉会话 |
| `/clear` | 清空视图 |
| `/compact` | 压缩上下文（需要宿主写通道——见[限制](#兼容性与限制)） |

**显示（12）**

| 命令 | 作用 |
| --- | --- |
| `/status` | 会话状态 |
| `/usage` | 成本与用量汇总（只有 token，没有金额——见限制） |
| `/context` | 上下文占用明细 |
| `/cost` | 本会话 token 用量 |
| `/diff` | 列出本次会话的改动 |
| `/copy` | 复制最后一条回复（`/copy 2` 为前一条） |
| `/focus` | 切换聚焦视图 |
| `/model` | 打开模型选择 |
| `/effort` | 查看模型 effort 选项 |
| `/plan` | 查看当前计划 |
| `/vim` | 切换 vim 键位（`Esc` · `hjkl` · `x` · `i`／`a`） |
| `/export` | 复制当前可见的对话 |

**输入（1）**

| 命令 | 作用 |
| --- | --- |
| `/help` | 命令列表，按组显示 |

**诊断（6）**

| 命令 | 作用 |
| --- | --- |
| `/doctor` | 检查面板接线 |
| `/jobs` | 探测宿主的后台任务／子代理投影 |
| `/probe` | 列出会话方法与快照字段 |
| `/init` | 起草项目说明提示词 |
| `/shell` | `!命令` 的本地 shell 开关：`status`、`on`、`off` |
| `/settings` | 打开全屏设置页 | 是 |
| `/home conversation\|panel` | 切换 CLI 落位（刷新生效） | 是 |
| `/sidebar` | 可选的侧栏三层会话列表：`cli`、`host`、`status` |

## 兼容性与限制

这些是宿主边界，不是待修的 bug。列在这里，是为了没人向外承诺相反的东西：

| 限制 | 原因 |
| --- | --- |
| 跨会话搜索只有文件扫描 | DSH 没有全局索引接口；`/api/dsh-cli/search` 扫最近 30 天的会话文件，触顶返回 `truncated` |
| 文件卡片点击会把会话交给原生右栏 | 宿主只在没有 `main` 面板占用焦点时才渲染右栏，所以「已编辑 N 个文件」里的文件会让出焦点、在宿主右栏打开；面板从侧栏重新进入时会提示去向。transcript 行内的路径链接仍走面板内预览（`/api/dsh-cli/file`） |
| `/compact` 与 `Shift+Tab` 权限轮换不可用 | 宿主没有对应写接口 |
| `/usage` 只有 token，没有金额 | 宿主只暴露 token 投影，没有计费投影 |
| 思考块只有字数，没有时长 | 事件流里没有 reasoning 起止时间 |
| 没有文件级 rewind | 没有文件快照；rewind 只分叉会话 |
| 没有后台任务／子代理面板 | 宿主只有 `plan` 投影 |
| 窗格不能拖拽重排 | 两次实现分别「收不到事件」和「丢布局」，都已回滚 |
| 可选侧栏列表不能把会话移到别的项目 | 宿主的 `insertSessionBefore` 只在单个 Workspace 内生效，跨项目拖拽只提示、不写 |
| 宿主没有删除会话接口 | 最接近的动作是归档，所以行菜单只提供归档/恢复 |
| 可选侧栏列表只显示已分组的会话 | 未分组会话和没有可见会话的项目没有对应层；切回 `host` 时宿主浏览器仍会显示 |
| 长粘贴的原文只在内存 | 页面重载后会提示重新粘贴，而不是把占位符发给模型 |
| 改客户端必须完全重启应用 | bundle 在启动时读取，刷新页面不会重新加载 |

## 检查

```bash
npm run check                                              # 语法 + 冒烟 + 宿主 + 纯核心 + 注册表 + 渲染
scripts/audit.sh 52050                                     # 起隔离实例，打印带 token 的 URL
node scripts/verify-history.mjs --port 52050 --token <tok>  # 真浏览器：Ctrl+R 保留真人输入、滤掉宿主通知
node scripts/verify-settings.mjs --port 52050 --token <token>   # 设置页 10 项验收（S1–S10，含真实鼠标开通配方）
node scripts/verify-input.mjs --port 52050 --token <token>   # 输入与历史：Enter 排队/连按/换行、Ctrl+R 隐藏子会话（P0）
node scripts/verify-render.mjs --port 52050 --token <tok>   # 真浏览器：58 条，含侧栏开关的 O1–O3 与 /status 的 P1
```

## 架构

```
index.js    Host 半边：probe 命令、10 条 exact 路由、/file 白名单
client.js   Client 半边：纯核心、四张注册表、React 组件、apply()、可选侧栏列表
search.js   Host 侧跨会话搜索（每文件 8 MB 上限）
```

- **`CORE`**——文件顶层的 IIFE，不碰 React、DOM 或宿主服务：文本／裁剪助手、`buildRows`、`ansiSegments`、markdown 渲染。Node 可以直接 `import('./client.js')` 后读 `globalThis.__DSH_CLI_CORE__`，所以测试跑的就是面板真正执行的同一份函数。
- **四张注册表**——`MODES`（3）、`COMMAND_SPECS`（26）、`OVERLAY_SPECS`（11）、`KEY_SPECS`（21）。它们不持有任何面板状态；每个 runner 收到的是每次渲染现组装的显式 context。
- **可选的侧栏列表**——`CORE.sidebarSections` 是纯投影（置顶／项目组／归档）；只有 `localStorage['dsh-cli.sidebar'] === 'cli'` 时才在 `sidebar.workspaces` 注册 `priority: -1` 的条目，任何失败路径都会卸载它、把宿主浏览器放回座位。
- **`useAlive`**——一个生命周期门；异步路径（`openResource`、模型目录、会话创建／分叉、`/commands`、`/catalog`）在 `setState` 前先过这道门，卸载后的窗格写不进状态。
- **`rowsOfEntry` / `buildRows`**——共享数据层：只产出中性 cell 与稳定 `rowId`；卡片与日志各自 `buildCardRows` / `buildLogRows` 建行、各自渲染，展开状态每种模式一份 Set。native 改为嵌入宿主 Conversation（`renderFactorySlot('conversation.content', { variant: 'embedded' })`，由 pane 持有的 `SessionProvider` 包裹），`renderNative` 保留为回落。
- **单文件、无依赖、无构建步骤**——这是 manifest 的契约；React 由宿主注入。模块有两个出口，同一个文件既服务浏览器也服务 Node 测试。
- **需求清单**——[docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) 是需求与验收判据的唯一事实来源。

## 项目数据

| 指标 | 数值 | 出处 |
| --- | --- | --- |
| 版本 | 1.0.82 | 本次发布 |
| 测试断言 | **1,459** —— core 425、registry 504、render 530 | `npm run check`；render 条数见 `test/render.mjs` |
| Claude Code 对齐度（斜杠命令） | **65.7 %**（35 条可对齐中 23 条） | 6.9.5 → 6.10.3 的对齐度测量 |
| Claude Code 对齐度（快捷键） | **84.6 %**（13 条可对齐中 11 条） | 6.9.5 → 6.10.3 的对齐度测量 |
| transcript 模式 | 3 —— native、cards、log | `MODES` |
| 单窗口格数 | 最多 9（3×3） | `client.js` 分屏上限 |
| Host 路由 | 10 | `index.js` |
| 内置斜杠命令 | 26 | `COMMAND_SPECS` |
| 浮层 | 11 | `OVERLAY_SPECS` |
| 键盘绑定 | 21 | `KEY_SPECS` |
| `client.js` | 15,683 行 | `wc -l` |
| 翻译键 | 302 | `test/smoke.mjs` |

上表数字随每次发版手工更新，并由 CI 校验；当前 checkout 的实际读数请跑 `npm run check`。

对齐度基准是 Claude Code v2.1.332，测量于 6.9.5 → 6.10.3，没有为 1.0.0 重新测过；只算用户可观察到的行为，宿主无法暴露的能力不进分母。

复现这些数字：

```bash
npm run check
```

它会解析两半代码、在 stub loader 下加载客户端模块、用假对象分别跑两个 `apply`，再直接 import 纯核心与四张注册表跑 1,459 条断言。CI 还会跑 `node scripts/check-docs.mjs`，把本文档里的断言数与 `client.js` 行数和实测值对账。

## 社区

- **Bug 与需求：** [开 issue](https://github.com/biedongbin/dsh-cli-panel/issues)，写清「做了什么 / 期望什么 / 实际什么」，附截图或 `/help` 的输出更好。
- **贡献：** fork → 改 → `npm run check` 必须全绿 → 提 PR。一个 PR 一件事；不要整体重排 `client.js`。
- **行为准则：** 保持体面——默认对方出于善意，批评代码，不批评人。
- **讨论：** 开放式问题与上手求助走 [GitHub Discussions](https://github.com/biedongbin/dsh-cli-panel/discussions)。

## 许可证

[MIT](LICENSE)。

MIT 覆盖插件源码；DeepSeek Harness 本体以及它所借鉴的 Claude Code 交互模型，仍各自遵循其原有条款。

## 致谢

构建在 DeepSeek Harness 之上。交互习惯（transcript 形态、键位、斜杠命令）沿用 Claude Code；本项目与 Anthropic 无关联。

所有 Host 路由都要求宿主签发的浏览器会话（无凭据 → 401/403）；凭据类路径（`~/.dsh`、`~/.ssh`、`*.pem`、`.env` 等）一律 403。 
