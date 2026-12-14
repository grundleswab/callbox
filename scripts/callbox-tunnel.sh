#!/usr/bin/env bash
# Callbox Cloudflare Quick Tunnel.
#
# Exposes the local Callbox server on a random https://*.trycloudflare.com URL.
# The URL is written into the Callbox config and the server is restarted so the
# host console can show it. Quick Tunnel URLs change when this service restarts.
set -euo pipefail

CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/callbox/config.json"
NODE="${CALLBOX_NODE:-$HOME/.local/bin/node}"
CLOUDFLARED="${CALLBOX_CLOUDFLARED:-$HOME/.local/bin/cloudflared}"
LOG="${XDG_DATA_HOME:-$HOME/.local/share}/callbox/cloudflared.log"
PORT="${CALLBOX_PORT:-8080}"

[ -x "$NODE" ] || NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "callbox-tunnel: node not found" >&2; exit 1; }
[ -x "$CLOUDFLARED" ] || { echo "callbox-tunnel: $CLOUDFLARED not found" >&2; exit 1; }
[ -f "$CONFIG" ] || { echo "callbox-tunnel: $CONFIG not found" >&2; exit 1; }

mkdir -p "$(dirname "$LOG")"
: >"$LOG"

"$CLOUDFLARED" tunnel --url "http://127.0.0.1:${PORT}" --no-autoupdate 2>&1 | while IFS= read -r line; do
  printf '%s\n' "$line" | tee -a "$LOG"

  if [ "${UPDATED:-0}" = "0" ]; then
    URL="$(printf '%s\n' "$line" \
      | grep -oE 'https://[A-Za-z0-9.-]+\.trycloudflare\.com' \
      | grep -v '://api\.' \
      | head -1 || true)"
    if [ -n "$URL" ]; then
      UPDATED=1
      "$NODE" - "$CONFIG" "$URL" <<'NODE'
const fs = require('fs');
const [file, url] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
cfg.publicUrl = url;
fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
NODE
      systemctl --user restart callbox.service || true
      printf 'callbox-tunnel: public URL %s\n' "$URL" >&2
    fi
  fi
done
