#!/bin/sh
# Close every Tabbit tab pointing at a local DSH instance (or left on about:blank).
# Usage: scripts/tabs-clean.sh
set -e
CLI="${TABBIT_CLI:-$HOME/.local/bin/tabbit-cli}"
CLAIMS=$("$CLI" diagnose 2>&1 | python3 -c '
import json, sys
raw = sys.stdin.read()
start = raw.find("{")
data = json.loads(raw[start:]) if start >= 0 else {}
ids = [str(t["tabId"]) for t in data.get("available", {}).get("tabs", [])
       if "127.0.0.1" in t.get("url", "") or t.get("url") == "about:blank"]
print(" ".join("--claim tab:%s" % i for i in ids))
')
if [ -z "$CLAIMS" ]; then echo "nothing to close"; exit 0; fi
"$CLI" nodejs --task "dsh-cli tabs clean" --request-id "clean-$$" --timeout-ms 60000 $CLAIMS <<'JS'
const pages = page.context().pages();
let closed = 0;
for (const p of pages) {
  if (p === page) continue;
  try { await p.close(); closed += 1; } catch {}
}
try { await page.close(); closed += 1; } catch {}
return { closed };
JS
