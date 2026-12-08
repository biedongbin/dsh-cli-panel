#!/usr/bin/env bash
#
# agy.sh — 把任务委派给 agy（Antigravity CLI），实时可见、可中途追加指令。
#
# 用法
#   scripts/agy.sh start <名字> <提示词或提示词文件> [选项]
#       后台启动一个 agy 任务。提示词先落盘到 .agy/<名字>.prompt，再把完整命令行
#       记到 .agy/<名字>.cmd。打印 runner PID 与日志路径。
#       选项：
#         --safe              不加 --dangerously-skip-permissions（默认是加的）。
#                           后台跑没有 tty，遇到权限询问会卡住，纯问答任务再考虑用。
#         --mode <m>          agy --mode（accept-edits | auto | plan）
#         --model <m>         agy --model
#         --agent <a>         agy --agent
#         --effort <e>        agy --effort（low|medium|high|xhigh|max）
#         --add-dir <dir>     agy --add-dir，可重复
#         --cwd <dir>         agy 的工作目录，默认仓库根（agy 本身没有 --cwd，靠 chdir 实现）
#
#   scripts/agy.sh tail <名字> [行数] [-f|--follow]
#       看它现在在做什么。默认打印最后 40 行；-f 持续跟随。
#
#   scripts/agy.sh say <名字> <追加指令>
#       追加指令。agy 有会话续接（--conversation <id> / --continue），所以追加
#       复用同一个会话，不丢上下文。指令先进 .agy/<名字>.queue/ 队列，由 runner
#       在当前回合结束后用同一 conversation_id 续接执行；当前没有 runner 时
#       会新起一个 drain runner 接着跑。
#
#   scripts/agy.sh stop <名字>
#       先 SIGTERM，5 秒后仍在则 SIGKILL 兜底（整棵进程树）。
#
#   scripts/agy.sh list
#       列出所有任务：状态 / PID / conversation_id / 日志字节数。
#
#   scripts/agy.sh where
#       打印仓库根、运行目录、agy 可执行文件与版本。
#
# 日志约定
#   .agy/<名字>.log     人读日志：agy 的回答原文 + 以 [agy-runner] 开头的元信息
#   .agy/<名字>.jsonl   agy --output-format stream-json 的原始 NDJSON（逐事件落盘）
#   .agy/<名字>.prompt  提示词原文（start 用它喂 agy，避免 shell 转义破坏中文）
#   .agy/<名字>.cmd     完整可复现命令行
#   .agy/<名字>.conv    本任务绑定的 conversation_id，say 靠它续接
#   .agy/<名字>.pid     runner 进程号
#   .agy/<名字>.status  running | finished exit=<rc> | stopped
#   .agy/<名字>.opts    额外 agy 参数（每行一个）
#   .agy/ 已加入 .gitignore。
#
# 为什么用 stream-json：agy 的 -p 默认 text 输出实测先有约 30 秒完全无输出
# （5s / 15s 时日志都是 0 字节），之后才按块吐正文，且看不到工具调用与思考；
# --output-format stream-json 会实时吐 init / step_update（含 thinking_delta、
# text_delta）/ result 事件，这里用零依赖的 awk 渲染器把它翻成"人读日志"，
# 原始 NDJSON 同时留档。
#
set -u

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
SCRIPT_PATH="$SCRIPT_DIR/$(basename -- "$0")"
REPO_ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd)
RUN_DIR="$REPO_ROOT/.agy"
META="[agy-runner]"

# ---------------------------------------------------------------- 基础工具

die() { printf '%s ERROR: %s\n' "$META" "$*" >&2; exit 1; }
info() { printf '%s %s\n' "$META" "$*"; }

resolve_agy() {
  if [ -n "${AGY_BIN:-}" ] && [ -x "${AGY_BIN}" ]; then
    printf '%s\n' "$AGY_BIN"; return 0
  fi
  if [ -n "${AGY_BIN:-}" ]; then
    printf '%s\n' "$AGY_BIN"; return 0
  fi
  if command -v agy >/dev/null 2>&1; then
    command -v agy; return 0
  fi
  if [ -x "$HOME/.local/bin/agy" ]; then
    printf '%s\n' "$HOME/.local/bin/agy"; return 0
  fi
  return 1
}
AGY_BIN=$(resolve_agy) || AGY_BIN=""
[ -n "$AGY_BIN" ] || die "找不到 agy（试过 PATH 与 \$HOME/.local/bin/agy；可用 AGY_BIN=... 指定）"

valid_name() {
  case "$1" in
    ''|*[!A-Za-z0-9._-]*) return 1 ;;
    .|..) return 1 ;;
  esac
  return 0
}

p_log()    { printf '%s/%s.log'    "$RUN_DIR" "$1"; }
p_raw()    { printf '%s/%s.jsonl'  "$RUN_DIR" "$1"; }
p_prompt() { printf '%s/%s.prompt' "$RUN_DIR" "$1"; }
p_conv()   { printf '%s/%s.conv'   "$RUN_DIR" "$1"; }
p_pid()    { printf '%s/%s.pid'    "$RUN_DIR" "$1"; }
p_status() { printf '%s/%s.status' "$RUN_DIR" "$1"; }
p_cmd()    { printf '%s/%s.cmd'    "$RUN_DIR" "$1"; }
p_opts()   { printf '%s/%s.opts'   "$RUN_DIR" "$1"; }
p_safe()   { printf '%s/%s.safe'   "$RUN_DIR" "$1"; }
p_cwd()    { printf '%s/%s.cwd'    "$RUN_DIR" "$1"; }
p_queue()  { printf '%s/%s.queue'  "$RUN_DIR" "$1"; }

alive() { # pid
  [ -n "${1:-}" ] || return 1
  kill -0 "$1" 2>/dev/null
}

kill_tree() { # pid signal
  local pid="$1" sig="$2" kid kids
  kids=$(pgrep -P "$pid" 2>/dev/null) || kids=""
  for kid in $kids; do
    kill_tree "$kid" "$sig"
  done
  kill -"$sig" "$pid" 2>/dev/null || true
}

# rotate_file <文件> [保留份数]
# 旧文件存在且有内容时轮转成 <文件>.1，已有 .1 顺移到 .2，以此类推（.1 最新），
# 最多保留 N 份（默认 5，超出丢弃最旧的）。轮转成功时打印 .1 的路径，否则返回 1。
rotate_file() {
  local f="$1" max="${2:-5}" i
  [ -f "$f" ] || return 1
  [ -s "$f" ] || return 1
  case "$max" in ''|*[!0-9]*) max=5 ;; esac
  [ "$max" -ge 1 ] || max=1
  rm -f -- "$f.$max"
  i=$((max - 1))
  while [ "$i" -ge 1 ]; do
    if [ -f "$f.$i" ]; then mv -f -- "$f.$i" "$f.$((i + 1))"; fi
    i=$((i - 1))
  done
  mv -f -- "$f" "$f.1" || return 1
  printf '%s\n' "$f.1"
}

# ------------------------------------------------- 事件渲染器（NDJSON -> 人读）

# 输入：agy --output-format stream-json 的 NDJSON 流
# 输出：人读日志。agy 的回答正文原样流式打印；其余（思考、步骤、结果、stderr）
#       一律加 "[agy-runner] " 前缀，与 agy 正文可分辨。
render_stream() {
  local name="$1"
  awk -v convf="$(p_conv "$name")" -v rawf="$(p_raw "$name")" '
  function extract(line, key,   needle, p, i, n, c, out, esc, hex) {
    needle = "\"" key "\":\""
    p = index(line, needle); if (p == 0) return ""
    i = p + length(needle); n = length(line); out = ""; esc = 0
    while (i <= n) {
      c = substr(line, i, 1)
      if (esc) {
        if (c == "n") out = out "\n"
        else if (c == "t") out = out "\t"
        else if (c == "r" || c == "b" || c == "f") out = out ""
        else if (c == "u") {
          hex = tolower(substr(line, i + 1, 4))
          if (hex == "0026") out = out "&"
          else if (hex == "003c") out = out "<"
          else if (hex == "003e") out = out ">"
          else out = out "?"
          i = i + 4
        }
        else out = out c
        esc = 0
      } else if (c == "\\") { esc = 1 }
      else if (c == "\"") { break }
      else { out = out c }
      i++
    }
    return out
  }
  function extract_raw(line, key,   needle, p, i, n, c, out) {
    needle = "\"" key "\":"
    p = index(line, needle); if (p == 0) return ""
    i = p + length(needle); n = length(line); out = ""
    while (i <= n) {
      c = substr(line, i, 1)
      if (c == "," || c == "}" || c == " ") break
      out = out c; i++
    }
    return out
  }
  function flush_text() { if (txt_open) { printf "\n"; txt_open = 0; fflush() } }
  function flush_think() {
    if (think_buf != "") {
      printf "[agy-runner] (thinking) %s\n", think_buf; think_buf = ""; fflush()
    }
  }
  BEGIN { txt_open = 0; think_buf = "" }
  {
    if (substr($0, 1, 1) != "{") {
      flush_think(); flush_text()
      printf "[agy-runner] stderr| %s\n", $0; fflush(); next
    }
    print $0 >> rawf
    ev = extract($0, "event")

    if (ev == "init") {
      cid = extract($0, "conversation_id")
      flush_think(); flush_text()
      printf "[agy-runner] init conversation_id=%s\n", cid
      if (cid != "") { printf "%s\n", cid > convf; close(convf) }
      fflush(); next
    }
    if (ev == "step_update") {
      st = extract($0, "step_type"); ste = extract($0, "state")
      td = extract($0, "text_delta")
      if (td != "") {
        flush_think(); printf "%s", td; txt_open = 1; fflush(); next
      }
      th = extract($0, "thinking_delta")
      if (th != "") {
        think_buf = think_buf th
        while ((pos = index(think_buf, "\n")) > 0) {
          flush_text()
          printf "[agy-runner] (thinking) %s\n", substr(think_buf, 1, pos - 1)
          think_buf = substr(think_buf, pos + 1); fflush()
        }
        next
      }
      flush_think(); flush_text()
      printf "[agy-runner] step=%s state=%s\n", st, ste
      fflush(); next
    }
    if (ev == "result") {
      flush_think(); flush_text()
      status = extract($0, "status")
      dur    = extract_raw($0, "duration_seconds")
      err    = extract($0, "error")
      printf "[agy-runner] result status=%s duration_seconds=%s", status, dur
      if (err != "") printf " error=%s", err
      printf "\n"; fflush(); next
    }
    flush_think(); flush_text()
    printf "[agy-runner] event=%s\n", ev; fflush(); next
  }
  END { flush_think(); flush_text() }
  '
}

# ------------------------------------------------------------ 单个回合的执行

# run_one_turn <名字> <回合号> <提示词文件> <会话模式: new|conv|continue>
# 返回 agy 的退出码（不是渲染器的）。
run_one_turn() {
  local name="$1" turn="$2" file="$3" mode="$4"
  local -a args
  local opts_line ptext rc label

  args=( "--output-format" "stream-json" )
  if [ ! -f "$(p_safe "$name")" ]; then
    args+=( "--dangerously-skip-permissions" )
  fi
  if [ -f "$(p_opts "$name")" ]; then
    while IFS= read -r opts_line; do
      [ -n "$opts_line" ] || continue
      args+=( "$opts_line" )
    done < "$(p_opts "$name")"
  fi
  if [ "$mode" = "conv" ]; then
    label="conv:$(cat "$(p_conv "$name")" 2>/dev/null)"
    args+=( "--conversation" "$(cat "$(p_conv "$name")" 2>/dev/null)" )
  elif [ "$mode" = "continue" ]; then
    label="continue"
    args+=( "--continue" )
  else
    label="new"
  fi
  ptext=$(cat -- "$file")
  args+=( "--print" "$ptext" )

  printf '%s ---- turn %s (session=%s) ----\n' "$META" "$turn" "$label"
  "$AGY_BIN" "${args[@]}" < /dev/null 2>&1 | render_stream "$name"
  rc=${PIPESTATUS[0]}
  printf '%s ---- turn %s end exit=%s ----\n' "$META" "$turn" "$rc"
  return "$rc"
}

# 从队列取最早的一条追加指令，打印其内容并从队列删除。无则返回 1。
next_instruction() {
  local name="$1" q f
  q=$(p_queue "$name")
  [ -d "$q" ] || return 1
  f=$(ls -1 "$q" 2>/dev/null | sort | head -n 1)
  [ -n "$f" ] || return 1
  cat -- "$q/$f"
  rm -f -- "$q/$f"
  return 0
}

queue_depth() {
  local q
  q=$(p_queue "$1")
  [ -d "$q" ] || { printf '0'; return 0; }
  ls -1 "$q" 2>/dev/null | wc -l | tr -d ' '
}

# --------------------------------------------------------------- 后台 runner

# 内部子命令：__run <名字> [drain]
#   - 不带 drain：先跑 .prompt 的首回合，再排空追加指令队列；
#   - 带 drain：只排空队列（任务已结束后补跑的 say）。
cmd__run() {
  local name="$1" drain="${2:-}"
  local log status pidfile conv_file rc=0 turn=0 instr_file mode cid workdir

  log=$(p_log "$name"); status=$(p_status "$name"); pidfile=$(p_pid "$name")
  conv_file=$(p_conv "$name")

  printf '%s\n' "$$" > "$pidfile"
  printf 'running\n' > "$status"
  if [ -n "$drain" ]; then printf '%s runner start pid=%s drain=yes\n' "$META" "$$"
  else printf '%s runner start pid=%s drain=no\n' "$META" "$$"; fi
  turn=$(cat "$RUN_DIR/$name.turns" 2>/dev/null) || turn=0
  case "$turn" in ''|*[!0-9]*) turn=0 ;; esac

  workdir=$(cat "$(p_cwd "$name")" 2>/dev/null) || workdir=""
  [ -n "$workdir" ] && [ -d "$workdir" ] || workdir="$REPO_ROOT"
  cd -- "$workdir" || die "cd 失败: $workdir"
  printf '%s cwd=%s\n' "$META" "$workdir"

  if [ -z "$drain" ]; then
    turn=1
    rc=0
    run_one_turn "$name" "$turn" "$(p_prompt "$name")" "new" || rc=$?
    printf '%s\n' "$turn" > "$RUN_DIR/$name.turns"
    if [ "$rc" -ne 0 ]; then
      printf '%s turn 1 失败 exit=%s，停止继续排空队列\n' "$META" "$rc"
      printf 'finished exit=%s\n' "$rc" > "$status"
      return 0
    fi
  fi

  while : ; do
    instr_file="$RUN_DIR/$name.instr.$$"
    if ! next_instruction "$name" > "$instr_file" 2>/dev/null; then
      rm -f -- "$instr_file"
      break
    fi
    if [ ! -s "$instr_file" ]; then
      rm -f -- "$instr_file"
      continue
    fi
    turn=$((turn + 1))
    cid=$(cat "$conv_file" 2>/dev/null) || cid=""
    if [ -n "$cid" ]; then mode="conv"; else mode="continue"; fi
    if [ "$mode" = "continue" ]; then
      printf '%s 没有 conversation_id，退回 --continue（最近会话）\n' "$META"
    fi
    rc=0
    run_one_turn "$name" "$turn" "$instr_file" "$mode" || rc=$?
    if [ "$rc" -ne 0 ] && [ "$mode" = "conv" ]; then
      printf '%s 绑定 conversation_id 续接失败 exit=%s，改用 --continue 重试一次\n' "$META" "$rc"
      rc=0
      run_one_turn "$name" "$turn" "$instr_file" "continue" || rc=$?
    fi
    if [ "$rc" -ne 0 ]; then
      # 这一回合没成功：把指令放回队列，等下次 say / drain 再试，别静默丢掉
      cp -- "$instr_file" "$(p_queue "$name")/9999-retry-$$" 2>/dev/null || true
      rm -f -- "$instr_file"
      printf '%s turn %s 失败 exit=%s，指令已放回队列，停止继续排空\n' "$META" "$turn" "$rc"
      printf 'finished exit=%s\n' "$rc" > "$status"
      return 0
    fi
    rm -f -- "$instr_file"
    printf '%s\n' "$turn" > "$RUN_DIR/$name.turns"
  done

  printf 'finished exit=0 turns=%s\n' "$turn" > "$status"
  printf '%s runner done turns=%s\n' "$META" "$turn"
}

# ---------------------------------------------------------------- start

cmd_start() {
  local name="" prompt_file="" safe=0 cwd="$REPO_ROOT"
  local -a extra=()
  local -a pos=()
  local a

  while [ "$#" -gt 0 ]; do
    a="$1"
    case "$a" in
      --safe)      safe=1; shift ;;
      --mode|--model|--agent|--effort)
        [ "$#" -ge 2 ] || die "$a 需要一个值"
        extra+=( "$a" "$2" ); shift 2 ;;
      --add-dir)
        [ "$#" -ge 2 ] || die "$a 需要一个值"
        extra+=( "$a" "$2" ); shift 2 ;;
      --cwd)
        [ "$#" -ge 2 ] || die "$a 需要一个值"
        cwd="$2"; shift 2 ;;
      --help|-h) usage; exit 0 ;;
      --) shift; while [ "$#" -gt 0 ]; do pos+=( "$1" ); shift; done ;;
      *) pos+=( "$a" ); shift ;;
    esac
  done

  [ "${#pos[@]}" -ge 1 ] || die "start 缺少 <名字>"
  name="${pos[0]}"
  valid_name "$name" || die "名字只能用 [A-Za-z0-9._-]：$name"
  [ "${#pos[@]}" -ge 2 ] || die "start 缺少 <提示词或提示词文件>"

  mkdir -p "$RUN_DIR"
  [ -d "$cwd" ] || die "--cwd 目录不存在：$cwd"

  if [ "${#pos[@]}" -eq 2 ] && [ -f "${pos[1]}" ] && [ -r "${pos[1]}" ]; then
    prompt_file=$(cd -- "$(dirname -- "${pos[1]}")" && pwd)/$(basename -- "${pos[1]}")
    info "prompt 来自文件：$prompt_file"
  else
    local i=1 joined=""
    while [ "$i" -lt "${#pos[@]}" ]; do
      if [ "$i" -eq 1 ]; then joined="${pos[$i]}"; else joined="$joined ${pos[$i]}"; fi
      i=$((i + 1))
    done
    prompt_file="$RUN_DIR/$name.prompt"
    printf '%s\n' "$joined" > "$prompt_file"
  fi

  # 同名任务还活着就别覆盖
  local oldpid=""
  if [ -f "$(p_pid "$name")" ]; then
    oldpid=$(cat "$(p_pid "$name")" 2>/dev/null) || oldpid=""
    if alive "$oldpid"; then
      die "任务 ${name} 还在跑（runner pid=${oldpid}），先 stop 或换名字"
    fi
  fi

  # 提示词统一存到 .agy/<name>.prompt（agy 从这个文件读，不经 shell 转义）
  if [ "$prompt_file" != "$(p_prompt "$name")" ]; then
    cat -- "$prompt_file" > "$(p_prompt "$name")"
  fi

  # 重开同名任务：旧日志先轮转成 .1/.2/…（最多 5 份），不静默截断
  local rotated_log="" rotated_raw=""
  rotated_log=$(rotate_file "$(p_log "$name")" 5) || rotated_log=""
  rotated_raw=$(rotate_file "$(p_raw "$name")" 5) || rotated_raw=""
  : > "$(p_log "$name")"
  : > "$(p_raw "$name")"
  : > "$(p_conv "$name")"
  rm -rf "$(p_queue "$name")"
  mkdir -p "$(p_queue "$name")"
  {
    [ -n "$rotated_log" ] && printf '%s rotated previous log to %s\n' "$META" "$rotated_log"
    [ -n "$rotated_raw" ] && printf '%s rotated previous log to %s\n' "$META" "$rotated_raw"
  } >> "$(p_log "$name")"

  printf '%s\n' "$cwd" > "$(p_cwd "$name")"
  if [ "$safe" -eq 1 ]; then touch "$(p_safe "$name")"; else rm -f "$(p_safe "$name")"; fi
  : > "$(p_opts "$name")"
  if [ "${#extra[@]}" -gt 0 ]; then
    printf '%s\n' "${extra[@]}" > "$(p_opts "$name")"
  fi

  # 可复现命令行
  {
    printf '# agy runner 实际执行的命令（提示词从 %s 读入）\n' ".agy/$name.prompt"
    printf 'cd %q\n' "$cwd"
    printf '%q' "$AGY_BIN"
    printf ' %q' "--output-format" "stream-json"
    if [ "$safe" -eq 0 ]; then printf ' %q' "--dangerously-skip-permissions"; fi
    if [ "${#extra[@]}" -gt 0 ]; then printf ' %q' "${extra[@]}"; fi
    printf ' %q "$(cat %s)"\n' "--print" ".agy/$name.prompt"
    printf '# 续接（say）：同样的参数，额外加 --conversation <会话号>，提示词换成追加指令\n'
    printf '#   %q' "$AGY_BIN"
    printf ' %q' "--output-format" "stream-json"
    if [ "$safe" -eq 0 ]; then printf ' %q' "--dangerously-skip-permissions"; fi
    if [ "${#extra[@]}" -gt 0 ]; then printf ' %q' "${extra[@]}"; fi
    printf ' --conversation "$(cat .agy/%s.conv)" --print "$(cat .agy/%s.instr)"\n' "$name" "$name"
  } > "$(p_cmd "$name")"

  printf '%s\n' "0" > "$RUN_DIR/$name.seq"

  nohup bash "$SCRIPT_PATH" __run "$name" >> "$(p_log "$name")" 2>&1 &
  local rpid=$!
  printf '%s\n' "$rpid" > "$(p_pid "$name")"

  info "started name=$name runner_pid=$rpid"
  info "log=$(p_log "$name")"
  info "cmd=$(p_cmd "$name")"
  info "session=$( [ "$safe" -eq 1 ] && printf 'safe' || printf 'skip-permissions' ) cwd=$cwd"
  if [ "${#extra[@]}" -gt 0 ]; then info "extra=${extra[*]}"; fi
  info "看进度：bash ${SCRIPT_PATH#"$REPO_ROOT"/} tail $name 40 -f"
}

# ---------------------------------------------------------------- tail

cmd_tail() {
  local name="" lines=40 follow=0 a
  while [ "$#" -gt 0 ]; do
    a="$1"
    case "$a" in
      -f|--follow) follow=1; shift ;;
      --help|-h) usage; exit 0 ;;
      *) if [ -z "$name" ]; then name="$a"; elif [ -z "${lines_set:-}" ]; then lines="$a"; lines_set=1; else die "tail 参数过多：$a"; fi; shift ;;
    esac
  done
  [ -n "$name" ] || die "tail 缺少 <名字>"
  valid_name "$name" || die "非法名字：$name"
  local log; log=$(p_log "$name")
  [ -f "$log" ] || die "没有这个任务的日志：$log"

  case "$lines" in ''|*[!0-9]*) die "行数必须是数字：$lines" ;; esac

  local st="?" pid="?"
  [ -f "$(p_status "$name")" ] && st=$(cat "$(p_status "$name")" 2>/dev/null)
  [ -f "$(p_pid "$name")" ] && pid=$(cat "$(p_pid "$name")" 2>/dev/null)
  printf '%s status=%s pid=%s bytes=%s queue=%s\n' \
    "$META" "$st" "$pid" "$(wc -c < "$log" | tr -d ' ')" "$(queue_depth "$name")" >&2

  if [ "$follow" -eq 1 ]; then
    tail -n "$lines" -f "$log"
  else
    tail -n "$lines" "$log"
  fi
}

# ---------------------------------------------------------------- say

cmd_say() {
  local name="" instr="" a
  while [ "$#" -gt 0 ]; do
    a="$1"
    case "$a" in
      --help|-h) usage; exit 0 ;;
      *) if [ -z "$name" ]; then name="$a"; else
           if [ -z "$instr" ]; then instr="$a"; else instr="$instr $a"; fi
         fi; shift ;;
    esac
  done
  [ -n "$name" ] || die "say 缺少 <名字>"
  valid_name "$name" || die "非法名字：$name"
  [ -n "$instr" ] || die "say 缺少 <追加指令>"
  [ -f "$(p_prompt "$name")" ] || die "没有这个任务：${name}（先 start）"

  local q; q=$(p_queue "$name")
  mkdir -p "$q"
  local seqf="$RUN_DIR/$name.seq" seq fn
  seq=$(cat "$seqf" 2>/dev/null) || seq=0
  case "$seq" in ''|*[!0-9]*) seq=0 ;; esac
  seq=$((seq + 1))
  printf '%s\n' "$seq" > "$seqf"
  fn=$(printf '%04d-%s' "$seq" "$$")
  printf '%s\n' "$instr" > "$q/$fn"

  local log; log=$(p_log "$name")
  printf '%s say queued #%s bytes=%s\n' "$META" "$seq" "$(printf '%s' "$instr" | wc -c | tr -d ' ')" >> "$log"

  local pid=""
  [ -f "$(p_pid "$name")" ] && pid=$(cat "$(p_pid "$name")" 2>/dev/null)
  if alive "$pid"; then
    local cid_hint; cid_hint=$(cat "$(p_conv "$name")" 2>/dev/null) || cid_hint=""
    if [ -n "$cid_hint" ]; then
      info "queued #${seq} for ${name}：当前回合结束后用同一会话（--conversation ${cid_hint}）续接"
    else
      info "queued #${seq} for ${name}：会话号还没产生，等首回合 init 后自动续接"
    fi
  else
    info "任务当前没在跑，起一个 drain runner 处理队列（续接同一会话）"
    nohup bash "$SCRIPT_PATH" __run "$name" drain >> "$log" 2>&1 &
    printf '%s\n' "$!" > "$(p_pid "$name")"
    printf 'running\n' > "$(p_status "$name")"
    info "drain runner pid=$!"
  fi
}

# ---------------------------------------------------------------- stop

cmd_stop() {
  local name="${1:-}"
  [ -n "$name" ] || die "stop 缺少 <名字>"
  valid_name "$name" || die "非法名字：$name"
  local pid="" log
  log=$(p_log "$name")
  [ -f "$(p_pid "$name")" ] && pid=$(cat "$(p_pid "$name")" 2>/dev/null)

  if ! alive "$pid"; then
    info "任务 $name 不在运行（pid=${pid:-无}）"
    # 已结束的任务不改写 .status：保留 finished exit=<rc> turns=<n>，list 才看得到退出码。
    # 但残留的队列指令必须清掉，否则后续 drain runner 会把上一轮的废指令捡走。
    local q n
    q=$(p_queue "$name")
    n=$(queue_depth "$name")
    if [ -d "$q" ]; then
      rm -rf "$q"
      info "cleared $n stale queued instruction(s)"
    fi
    return 0
  fi

  info "SIGTERM pid=${pid}（整棵进程树）"
  kill_tree "$pid" TERM
  local i=0
  while [ "$i" -lt 5 ]; do
    sleep 1
    i=$((i + 1))
    alive "$pid" || break
  done
  if alive "$pid"; then
    info "5 秒内没退，SIGKILL"
    kill_tree "$pid" KILL
    sleep 1
  fi
  if alive "$pid"; then
    info "警告：pid=$pid 仍未退出"
  else
    info "已停止 pid=$pid"
    printf 'stopped\n' > "$(p_status "$name")"
    if [ -f "$log" ]; then
      # 若日志停在半行正文（正在流式输出时被停），先补一个换行，别让元信息粘在正文后面
      [ -n "$(tail -c 1 "$log" 2>/dev/null)" ] && printf '\n' >> "$log"
      printf '%s stopped by user\n' "$META" >> "$log"
    fi
  fi
  local q; q=$(p_queue "$name"); [ -d "$q" ] && rm -rf "$q"
}

# ---------------------------------------------------------------- list / where

cmd_list() {
  [ -d "$RUN_DIR" ] || { info "还没有任务（$RUN_DIR 不存在）"; return 0; }
  local f name pid st conv bytes
  printf '%-18s %-9s %-8s %-10s %s\n' NAME STATUS PID BYTES CONV
  for f in "$RUN_DIR"/*.prompt; do
    [ -f "$f" ] || continue
    name=$(basename -- "$f" .prompt)
    pid=""; st="?"
    [ -f "$(p_pid "$name")" ] && pid=$(cat "$(p_pid "$name")" 2>/dev/null)
    [ -f "$(p_status "$name")" ] && st=$(cut -d" " -f1 "$(p_status "$name")" 2>/dev/null)
    if alive "$pid"; then st="running"; fi
    conv=""; [ -f "$(p_conv "$name")" ] && conv=$(cat "$(p_conv "$name")" 2>/dev/null)
    bytes=0; [ -f "$(p_log "$name")" ] && bytes=$(wc -c < "$(p_log "$name")" | tr -d ' ')
    printf '%-18s %-9s %-8s %-10s %s\n' "$name" "$st" "$pid" "$bytes" "$conv"
  done
}

cmd_where() {
  info "repo=$REPO_ROOT"
  info "run_dir=$RUN_DIR"
  info "agy=$AGY_BIN"
  info "agy_version=$("$AGY_BIN" --version 2>/dev/null | head -n 1)"
  info "stream_mode=--output-format stream-json"
}

# ---------------------------------------------------------------- usage

usage() {
  cat <<'EOF'
agy.sh — 把任务委派给 agy（Antigravity CLI），实时可见、可中途追加指令

用法：
  agy.sh start <名字> <提示词或提示词文件> [选项]
      --safe              不加 --dangerously-skip-permissions（后台无 tty，遇到权限
                          询问会卡住，纯问答类任务再考虑用）
      --mode <m>          agy --mode（accept-edits|auto|plan）
      --model <m>         agy --model
      --agent <a>         agy --agent
      --effort <e>        agy --effort（low|medium|high|xhigh|max）
      --add-dir <dir>     agy --add-dir，可重复
      --cwd <dir>         agy 工作目录，默认仓库根
  agy.sh tail <名字> [行数] [-f|--follow]   默认最后 40 行
  agy.sh say  <名字> <追加指令>            同一会话续接（--conversation <id>）
  agy.sh stop <名字>                        SIGTERM，5s 后 SIGKILL
  agy.sh list                              列出任务
  agy.sh where                             打印路径与 agy 版本

日志：.agy/<名字>.log（人读，[agy-runner] 开头的是元信息）
      .agy/<名字>.jsonl（stream-json 原始事件）
EOF
}

# ---------------------------------------------------------------- 入口

[ "$#" -ge 1 ] || { usage; exit 1; }
cmd="$1"; shift

case "$cmd" in
  start) cmd_start "$@" ;;
  tail)  cmd_tail  "$@" ;;
  say)   cmd_say   "$@" ;;
  stop)  cmd_stop  "$@" ;;
  list)  cmd_list ;;
  where) cmd_where ;;
  __run) cmd__run "$@" ;;
  help|--help|-h|usage) usage ;;
  *) usage; exit 1 ;;
esac
