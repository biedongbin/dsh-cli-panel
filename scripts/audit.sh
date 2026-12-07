#!/bin/sh
# Boot an isolated dsh instance that serves this plugin, and print its token URL.
# Usage: scripts/audit.sh [port]
#
# WARNING: the isolated profile borrows your real DSH credentials -- $HOME/.dsh/
# {.credentials.yaml,.env,settings.yaml} are copied into /tmp/dsh-audit/. The URL
# printed at the end carries a live access token: do not paste it into a public
# issue, a screenshot or a commit.
set -e
PORT="${1:-52050}"
BASE=/tmp/dsh-audit
PROFILE="$BASE/profiles/audit"

pkill -f "profile audit" 2>/dev/null || true
sleep 1

if [ ! -d "$PROFILE" ]; then
  mkdir -p "$PROFILE"
  cp "$HOME/.dsh/profiles/desktop/package.json" "$HOME/.dsh/profiles/desktop/cordis.yml" "$HOME/.dsh/profiles/desktop/cordis.patch.yml" "$PROFILE/" 2>/dev/null || true
  ln -sfn "$HOME/.dsh/profiles/desktop/node_modules" "$PROFILE/node_modules"
  sed -i '' 's/"name": "dsh-profile-desktop"/"name": "dsh-profile-audit"/' "$PROFILE/package.json"
fi
for f in .credentials.yaml .env settings.yaml; do
  [ -f "$HOME/.dsh/$f" ] && cp "$HOME/.dsh/$f" "$BASE/" 2>/dev/null || true
done

DSH_HOME="$BASE" nohup dsh --profile audit --port "$PORT" --no-open > /tmp/dsh-audit.log 2>&1 &
sleep 26
grep -a "token=" /tmp/dsh-audit.log | tail -1
