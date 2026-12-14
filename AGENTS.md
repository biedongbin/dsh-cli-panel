<!-- Created: 2026-12-07 | Updated: 2026-12-07 -->

# dsh-cli-panel

## Purpose

DeepSeek Harness 客户端插件包：在 DSH 会话之上铺一层 Claude Code 形状的终端界面——整窗面板、连续 transcript、单行输入、键盘优先。后端（会话、工具、权限、持久化）全部复用 DSH 自身，插件只负责表面与交互习惯。

平台硬约束：客户端插件**单文件、无依赖、无构建步骤**，React 由宿主注入（`window.__ModuleLoader__.load({id, factory(require)})`）。这是 asar 里 `DshClientManifest` 的契约，不是风格选择。改完 `client.js` **必须重启应用**才生效，刷新页面无效。

## 规则

### R1 · 执行与调度分离（2026-12-07）

**所有具体执行工作一律交由 agent 完成；主线程只做调度与整体统筹。**

- **执行**指一切会产生改动或产生输出的动作：读代码定位、写/改代码、跑测试、跑真机验证、写文档、调研、发版打 tag、截图读数。全部由 subagent 承担。
- **主线程**只做六件事：拆解任务、确定顺序与并行关系、派单、汇总结果、拍板取舍、向用户汇报。
- **判定标准**：一个动作如果会让 `git status` 多出一行改动，或产生一条命令输出，它就是"执行"，必须派出去。
- **主线程可以做**：只读审查（读文件、看 diff、看 agent 回的读数）用于判断能否进入下一步；这是统筹的一部分，不是执行。
- **唯一例外**：本文件 `AGENTS.md` 由主线程维护（它是调度契约本身）；用户明确要求主线程直接动手时按用户意图执行，并在回复中说明。
- **禁止"顺手改一下"**：哪怕一行、哪怕明显是笔误，也要派给 agent。主线程一旦自己动手，单写者与独立验收就失效了。

### R2 · `agy` 委派协议（2026-12-08）

用户说「让 agy ×××」时，理解为：**把这件事作为任务交给 `agy` 这个对等 agent 去做**。不是"让 agy 只读审查"，不是"仅供参考"。

- **`agy` 是对等 agent**：Antigravity CLI（`~/.local/bin/agy`，`-p/--print` 一次性提示词，`--dangerously-skip-permissions` 放行工具）。它有完整工具面，能读能写能执行，能力与 DSH 相当。**不要把它降级成只读脚本，不要默认关进 `/tmp` 副本**——只有任务本身要求隔离时才隔离。
- **必须实时可见**：委派以**后台作业**运行，输出实时落盘到日志，主线程随时能读到它正在做什么、进行到哪一步、在想什么。**禁止"跑完才给结果"。**
- **必须可追加**：任务进行中，用户或主线程要能给它补充指令而不中断会话。具体机制以 `agy` 实际支持的 flag 为准（见 `scripts/agy.sh`）。
- **结论归 `agy`**：跨来源冲突时，`agy` 的结论优先于主线程自述。主线程**不得转述未核实的 `agy` 输出**，也不得用自己派的 agent 去"验收"`agy` 的产出而不注明。
- **不拿零碎问题打扰用户**：中间过程自己收，攒成一次结论。

## 运转约定

以下不是规则，是让 R1 可执行的当前做法，可以随情况调整。

1. **三段式派单**：审计（只读，出问题清单与优先级）→ 实现（唯一写者）→ 验收（只读，独立复验，不信实现侧自述）。同一时刻只有一个 agent 有写权限。
2. **并行优先**：互不依赖的活在同一条消息里并行派出（`subagent`/`workflow`）；有依赖的串行。审计与验收可以并行去核不同维度。
3. **派单自带自足上下文**：subagent 不共享本会话。每条派单必须写清——目标、允许改的文件、禁止改的清单、验收标准、怎么自测、交付物形状（改了哪些文件 + 计数/读数/截图路径）。只写"修一下 X"会得到一堆猜测。
4. **失败不接手**：agent 失败、超时、结论空泛 → 换 agent、拆小、补上下文重派。主线程不得因为"这样快"就接手实现。
5. **汇报纪律**：只报可计数、可测量的东西（行数、断言数、毫秒、像素、块数），不写"应该可以""大概没问题"。没验证过的必须标注"未验证"。中文回复、中文文档。
6. **发版纪律**：版本号、`docs/CHANGELOG.md`、tag、push 由实现 agent 做，验收 agent 复验版本链一致，主线程只确认三者对得上。
7. **新增规则**：追加在 R 列表末尾并递增编号，写上日期；不要改写既有编号。

## 项目要点（派单时要给 agent 的最小上下文）

- 仓库：本仓库（GitHub `biedongbin/dsh-cli-panel`），当前 **v1.0.72**。
- 装载方式：软链进 `~/.dsh/profiles/desktop/node_modules/dsh-cli-panel`；改完需完全退出应用再开。
- 代码：`client.js`（面板/transcript/输入/浮层/状态行）、`index.js`（Host：10 条 exact 路由，含 5 条 `/api/dsh-cli/shell*` + `/file` 白名单）、`search.js`（跨会话搜索，每会话最多 3 条 + `sourceKind`，8MB 解压上限）。
- 本地 shell（1.0.25）：`!命令` 由 Host 执行（`bash -lc`、detached、输出上限 1MB、超时 300s、客户端断开即 SIGKILL），开关在插件自己的 `~/.dsh/profiles/desktop/dsh-cli.shell.json`，fail-closed；命令行与输出只进 transcript，不进对话上下文、不写输入历史；`/shell status|on|off` 切换。
- 侧栏会话列表（1.0.26，可选，默认 host）：`localStorage['dsh-cli.sidebar'] === 'cli'` 或 `/sidebar cli` 时，本插件用 `priority:-1` 注册进宿主的 single 槽 `sidebar.workspaces`，顶替宿主原生会话列表；置顶／按项目分组／归档三层由纯函数 `CORE.sidebarSections` 生成，组内顺序读 `workspace.sessionIds`，拖拽走 `workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId)`（位置参数）；单击行走 `ctx.uiWorkspace.openSession(id)`。注册抛错／渲染抛错（ErrorBoundary）／3 秒未渲染都打印 `[dsh-cli-panel] sidebar: fallback to host`、卸载条目并把开关写回 host。宿主没有跨项目移动和删除会话接口：跨组拖拽只提示，删除用归档代替。
- 架构骨架：顶层纯核心 `CORE` IIFE（无 React，可被 Node 直接 import）+ 四张注册表 `MODES`/`COMMAND_SPECS`/`OVERLAY_SPECS`/`KEY_SPECS` + `useAlive` 生命周期门 + 中性 cell 层（`rowsOfEntry`/`buildRows`，只出数据与稳定 `rowId`）+ 卡片／日志各自的 `build*Rows` 与 `render*`，展开状态三份（`expanded.{native,cards,log}`）。**native 模式改为嵌入宿主 Conversation**（`renderFactorySlot('conversation.content', {variant:'embedded'})`，pane 持有 `sessions.retain(..., {source:'cliEmbed'})` 引用），宿主席位不可用/抛错/变体变化时回落 `renderNative`（本轮保留，下一轮再删）；`?cliEmbed=0` 或 `localStorage['dsh-cli.embed']='0'` 强制回落。模式切换器默认（v2 预设）在状态行最右端（`.dsh-cli-statline`，版本号右边）；v1 预设收在 chip 行内（`+` 之后、权限 chip 之前）；<700px 收成 `▾` 菜单，`Ctrl+Shift+M` 循环切换。**Enter 只在 `textarea` 有焦点时生效**（`KEY_SPECS` 的 `surface:['textarea']`，window 级监听不派发）；合成事件探针必须先 focus，否则会出现"按了没反应"的假象。
- 安全边界（1.0.59）：**10 条 exact 路由每条开头都跑 `guard()`，复用宿主 `connection.admit()`**（Host/Origin/sec-fetch-site 栅栏 + 签名会话 cookie；服务缺失 fail-closed 503）；POST 非 JSON → 415；`/api/dsh-cli/file` 只允许 `$HOME`/host cwd/`/tmp` 三处 realpath 下的普通文件，并拒绝 `~/.dsh`、`~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.config`、`.env*`、`*.pem|key|p12`、`id_rsa*`、`.credentials.yaml`、`.netrc`（403）；越权 403、超大 413、目录 400，错误只回显 basename；`/attachment` 超 8MB → 413。
- 已知限制（不是 bug，别去"修"）：`/compact`、`Shift+Tab` 权限轮换、`/usage` 金额、文件级 rewind、后台任务面板、窗格拖拽重排、侧栏跨项目移动会话、删除会话——宿主没有对应通道，详见 [README.md](README.md) 的 Compatibility and limits 表。

## Key Files

| File | Description |
| --- | --- |
| `package.json` | bundle manifest（`dsh.bundle.patch` + `dsh.client`）与版本号 |
| `cordis.patch.yml` | 本 bundle 插入的 Host 行 |
| `client.js` | 客户端全部：纯核心、注册表、组件、`CliPanel`/`CliMulti`/`CliView`、可选侧栏列表、`apply` |
| `index.js` | Host 半边：命令探测、10 条路由、`/file` 白名单 |
| `search.js` | Host 跨会话搜索（frame-aware zstd、每文件 8MB 上限） |
| `locale/{en,zh}.json` | Plugin Manager 显示元数据（11 个叶子键）；**302 条 UI 词条在 `client.js` 内**，由 `test/smoke.mjs` 校验成对 |
| `test/` | `smoke` `host-smoke` `core`（425）`registry`（504）`render`（515 断言） |
| `scripts/audit.sh` | 起隔离实例（`scripts/audit.sh 52050`），不动用户 profile |

## Checks

```bash
npm run check          # 语法 + 冒烟 + Host 冒烟 + 纯核心 + 注册表 + 渲染断言，全绿才算完
scripts/audit.sh 52050 # 隔离实例真机验证，打印带 token 的 URL
node scripts/verify-history.mjs --port 52050 --token <token>  # 真浏览器验 Ctrl+R 历史过滤（13 项断言，失败非零退出）
node scripts/verify-settings.mjs --port 53501 --token <token> --sessions <DSH_HOME>/sessions  # 设置页 S1–S10（含遮罩+真实鼠标开通 CLI 的 bootCli）
node scripts/verify-input.mjs --port 53531 --token <token> --sessions <DSH_HOME>/sessions  # P0：Enter 排队/连按/换行 + Ctrl+R 过滤子会话
node scripts/verify-render.mjs --port 52050 --token <token>   # 真浏览器验渲染验收 A1–A10 + B1–B4 + C1–C3 + D1–D3 + E1–E3 + F1–F4 + G1–G6 + H1–H3 + I1–I3 + J1–J2 + K1–K5 + L1 + M1–M3 + N1–N3 + O1–O3（侧栏 host/cli/host）+ P1（/status 在 600px 窗口内滚动）+ V4（聚焦描边），合计 **58 条**（失败非零退出）
```

## 文档地图

- [README.md](README.md) / [README.zh-CN.md](README.zh-CN.md)：功能、用法、限制表
- [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)：**需求唯一来源**（编号 + 状态 + 可测判据，验收照此执行）
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：模块划分与数据流
- [docs/DETAIL.md](docs/DETAIL.md)：渲染与交互细节
- [docs/CHANGELOG.md](docs/CHANGELOG.md)：逐版本明细
