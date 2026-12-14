#!/usr/bin/env bash
# Remove Callbox from this user account. The project directory is left alone.
#
#   ./scripts/uninstall.sh [--purge] [--keep-funnel]
#
#   --purge        also delete ~/.config/callbox (host key, settings)
#   --keep-funnel  leave the Tailscale Funnel configuration in place
set -euo pipefail

PURGE=0
KEEP_FUNNEL=0
for arg in "$@"; do
  case "$arg" in
    --purge) PURGE=1 ;;
    --keep-funnel) KEEP_FUNNEL=1 ;;
    -h | --help)
      sed -n '2,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "unknown option: $arg" >&2; exit 1 ;;
  esac
done

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/callbox"
CONFIG="$CONFIG_DIR/config.json"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
BIN_DIR="$HOME/.local/bin"
XDG_AUTOSTART_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"

PORT=8080
if [ -f "$CONFIG" ] && command -v node >/dev/null 2>&1; then
  PORT="$(node -e 'const c=require(process.argv[1]); console.log(c.port||8080)' "$CONFIG" 2>/dev/null || echo 8080)"
fi

echo "Stopping the host window (if any)…"
pkill -f -- "callbox/chromium" 2>/dev/null || true
pkill -f -- "$BIN_DIR/callbox-host" 2>/dev/null || true

echo "Stopping and removing the service…"
systemctl --user disable --now callbox.service >/dev/null 2>&1 || true
rm -f "$UNIT_DIR/callbox.service"
systemctl --user daemon-reload

rm -f "$BIN_DIR/callbox-host" "$BIN_DIR/callbox"

remove_block() {
  local file="$1"
  [ -f "$file" ] || return 0
  grep -q '>>> callbox >>>' "$file" || return 0
  cp "$file" "$file.bak.$(date +%s)"
  local tmp
  tmp="$(mktemp)"
  awk '
    /^[#-]+ >>> callbox >>>$/ { skip = 1; next }
    /^[#-]+ <<< callbox <<<$/ { skip = 0; next }
    !skip
  ' "$file" >"$tmp"
  chmod --reference="$file" "$tmp" 2>/dev/null || true
  mv "$tmp" "$file"
  echo "Removed the Callbox block from $file"
}

remove_block "${XDG_CONFIG_HOME:-$HOME/.config}/hypr/autostart.lua"
remove_block "${XDG_CONFIG_HOME:-$HOME/.config}/i3/config"
remove_block "$HOME/.i3/config"

if [ -f "$XDG_AUTOSTART_DIR/callbox-host.desktop" ]; then
  rm -f "$XDG_AUTOSTART_DIR/callbox-host.desktop"
  echo "Removed the XDG autostart entry"
fi

if command -v i3-msg >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then
  i3-msg reload >/dev/null 2>&1 || true
fi

if [ "$KEEP_FUNNEL" -eq 0 ] && command -v tailscale >/dev/null 2>&1; then
  if tailscale funnel status >/dev/null 2>&1; then
    echo "Resetting Tailscale Funnel (this clears all serve/funnel mappings on 443)…"
    tailscale funnel reset >/dev/null 2>&1 || sudo tailscale funnel reset || true
  fi
fi

if [ "$PURGE" -eq 1 ]; then
  rm -rf "$CONFIG_DIR"
  rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/callbox"
  echo "Removed $CONFIG_DIR and the Chromium profile."
else
  echo "Kept $CONFIG (use --purge to delete it)."
fi

echo "Callbox uninstalled. Stop here if you want to remove the project directory too."
