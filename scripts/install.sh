#!/usr/bin/env bash
# Install Callbox for the current user (Omarchy/Hyprland or Archcraft/i3).
set -euo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
PORT=8080
SITE_NAME=""
OWNER_NAME=""
DO_FUNNEL=1
DO_AUTOSTART=1
DO_LINGER=1
START_HOST=1

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Install Callbox for the current user (Omarchy/Hyprland or Archcraft/i3).

Usage: ./scripts/install.sh [options]

Options:
  --port N             HTTP port on 127.0.0.1 (default 8080)
  --site-name NAME     Name shown on the public page
  --owner-name NAME    Name shown as the host
  --no-funnel          Do not configure Tailscale Funnel
  --no-autostart       Do not add the host window to the desktop autostart
  --no-linger          Do not enable systemd lingering
  --no-start           Do not open the host window right now
  -h, --help           Show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="${2:-}"; shift 2 ;;
    --site-name) SITE_NAME="${2:-}"; shift 2 ;;
    --owner-name) OWNER_NAME="${2:-}"; shift 2 ;;
    --no-funnel) DO_FUNNEL=0; shift ;;
    --no-autostart) DO_AUTOSTART=0; shift ;;
    --no-linger) DO_LINGER=0; shift ;;
    --no-start) START_HOST=0; shift ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
done

if [ "$(id -u)" -eq 0 ]; then
  die "run this as your desktop user, not as root"
fi

case "$PORT" in
  '' | *[!0-9]*) die "--port must be a number" ;;
esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
  die "--port must be between 1 and 65535"
fi

NODE_BIN="$(command -v node || true)"
NPM_BIN="$(command -v npm || true)"
if command -v omarchy >/dev/null 2>&1; then
  PKG_HINT="omarchy pkg add"
else
  PKG_HINT="sudo pacman -S"
fi
[ -n "$NODE_BIN" ] || die "Node.js not found. Install Node 20+: $PKG_HINT nodejs npm"
NODE_VERSION="$("$NODE_BIN" -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
[ "$NODE_MAJOR" -ge 20 ] || die "Node 20+ is required (found $NODE_VERSION)."

CHROMIUM=""
for candidate in chromium chromium-browser google-chrome-stable google-chrome; do
  if command -v "$candidate" >/dev/null 2>&1; then
    CHROMIUM="$(command -v "$candidate")"
    break
  fi
done
[ -n "$CHROMIUM" ] || die "Chromium not found. Install it: $PKG_HINT chromium"

if [ ! -d "$APP_DIR/node_modules/ws" ]; then
  [ -n "$NPM_BIN" ] || die "npm not found; cannot install the ws dependency."
  say "Installing Node dependencies…"
  (cd "$APP_DIR" && "$NPM_BIN" install --omit=dev --no-audit --no-fund)
fi

if systemctl --user is-active --quiet callbox.service 2>/dev/null; then
  say "Stopping the existing Callbox service for the upgrade…"
  systemctl --user stop callbox.service || true
fi

if command -v ss >/dev/null 2>&1; then
  if ss -ltn 2>/dev/null | awk '{print $4}' | grep -qE "[:.]${PORT}$"; then
    die "port $PORT is already in use. Pick another with --port."
  fi
fi

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/callbox"
CONFIG="$CONFIG_DIR/config.json"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
BIN_DIR="$HOME/.local/bin"
HYPR_AUTOSTART="${XDG_CONFIG_HOME:-$HOME/.config}/hypr/autostart.lua"
I3_CONFIG=""
for candidate in "${XDG_CONFIG_HOME:-$HOME/.config}/i3/config" "$HOME/.i3/config"; do
  if [ -f "$candidate" ]; then
    I3_CONFIG="$candidate"
    break
  fi
done
XDG_AUTOSTART_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"

mkdir -p "$CONFIG_DIR" "$UNIT_DIR" "$BIN_DIR"
chmod 700 "$CONFIG_DIR"

if [ -z "$OWNER_NAME" ]; then
  OWNER_NAME="$(getent passwd "$USER" | cut -d: -f5 | cut -d, -f1)"
fi
[ -n "$OWNER_NAME" ] || OWNER_NAME="the host"
[ -n "$SITE_NAME" ] || SITE_NAME="Callbox"

say "Writing $CONFIG"
"$NODE_BIN" - "$CONFIG" "$PORT" "$SITE_NAME" "$OWNER_NAME" <<'NODE'
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const [file, port, site, owner] = process.argv.slice(2);
let cfg = {};
try {
  cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch {
  cfg = {};
}

cfg.port = Number(port) || 8080;
cfg.host = cfg.host || '127.0.0.1';
if (site) cfg.siteName = site;
if (!cfg.siteName) cfg.siteName = 'Callbox';
if (owner) cfg.ownerName = owner;
if (!cfg.ownerName) cfg.ownerName = 'the host';
if (!/^[a-f0-9]{32,}$/.test(cfg.hostKey || '')) {
  cfg.hostKey = crypto.randomBytes(24).toString('hex');
}
cfg.requestTimeoutSec = cfg.requestTimeoutSec || 45;
cfg.maxQueue = Number.isInteger(cfg.maxQueue) ? cfg.maxQueue : 3;
cfg.ringCommand = cfg.ringCommand || '';
cfg.publicUrl = cfg.publicUrl || '';
cfg.turnUrl = cfg.turnUrl || '';
cfg.turnUsername = cfg.turnUsername || '';
cfg.turnPassword = cfg.turnPassword || '';

fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
NODE
chmod 600 "$CONFIG"

# On i3, focus the console when a call rings so the accept modal is visible
# even when the window is on another workspace.
if [ -n "$I3_CONFIG" ]; then
  I3MSG="$(command -v i3-msg || true)"
  [ -n "$I3MSG" ] || I3MSG="/usr/sbin/i3-msg"
  "$NODE_BIN" - "$CONFIG" "$I3MSG" <<'NODE'
const fs = require('fs');
const [file, i3msg] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
if (!cfg.ringCommand) {
  cfg.ringCommand = `I3SOCK=$(/usr/bin/ls /run/user/$(/usr/bin/id -u)/i3/ipc-socket.* 2>/dev/null | /usr/bin/head -1) ${i3msg} '[class="Callbox"] focus' 2>/dev/null || true`;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
}
NODE
fi

HOST_KEY="$("$NODE_BIN" -e 'console.log(require(process.argv[1]).hostKey)' "$CONFIG")"
HOST_CONSOLE_PORT="$("$NODE_BIN" -e '
  const c = require(process.argv[1]);
  const p = Number(c.port || 8080);
  console.log(c.hostConsolePort || (p < 65535 ? p + 1 : 8081));
' "$CONFIG")"
HOST_URL="http://127.0.0.1:${HOST_CONSOLE_PORT}/host?key=${HOST_KEY}"

render() {
  sed \
    -e "s|@APP_DIR@|$APP_DIR|g" \
    -e "s|@NODE@|$NODE_BIN|g" \
    -e "s|@CHROMIUM@|$CHROMIUM|g" \
    -e "s|@CONFIG@|$CONFIG|g" \
    -e "s|@CONFIG_DIR@|$CONFIG_DIR|g" \
    "$1"
}

say "Installing the systemd user service"
render "$APP_DIR/systemd/callbox.service.in" >"$UNIT_DIR/callbox.service"

say "Installing launchers in $BIN_DIR"
render "$APP_DIR/scripts/callbox-host.in" >"$BIN_DIR/callbox-host"
render "$APP_DIR/scripts/callbox.in" >"$BIN_DIR/callbox"
chmod 755 "$BIN_DIR/callbox-host" "$BIN_DIR/callbox"

systemctl --user daemon-reload
systemctl --user enable callbox.service >/dev/null
systemctl --user restart callbox.service

say "Waiting for the local server…"
HEALTHY=0
for _ in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then
    HEALTHY=1
    break
  fi
  sleep 0.25
done
if [ "$HEALTHY" -ne 1 ]; then
  warn "the service did not answer on port $PORT"
  systemctl --user --no-pager --lines=20 status callbox.service || true
  die "installation failed; see the journal above"
fi
say "Server is healthy."

if [ "$DO_LINGER" = 1 ]; then
  LINGER="$(loginctl show-user "$USER" -p Linger 2>/dev/null | cut -d= -f2 || true)"
  if [ "$LINGER" != "yes" ]; then
    say "Enabling lingering so Callbox runs without an active login…"
    if ! loginctl enable-linger "$USER" 2>/dev/null; then
      if [ -t 0 ]; then
        sudo loginctl enable-linger "$USER" || warn "could not enable lingering; run: sudo loginctl enable-linger $USER"
      else
        warn "could not enable lingering; run: sudo loginctl enable-linger $USER"
      fi
    fi
  fi
fi

install_autostart() {
  if [ -f "$HYPR_AUTOSTART" ]; then
    if grep -q '>>> callbox >>>' "$HYPR_AUTOSTART"; then
      return
    fi
    cp "$HYPR_AUTOSTART" "$HYPR_AUTOSTART.bak.$(date +%s)"
    cat >>"$HYPR_AUTOSTART" <<EOF

-- >>> callbox >>>
-- Callbox incoming-call console (installed by scripts/install.sh)
if o and o.launch_on_start then
  o.launch_on_start("$BIN_DIR/callbox-host")
end
-- <<< callbox <<<
EOF
    say "Added the host console to $HYPR_AUTOSTART (Hyprland)"
    return
  fi

  if [ -n "$I3_CONFIG" ]; then
    if grep -q '>>> callbox >>>' "$I3_CONFIG"; then
      return
    fi
    cp "$I3_CONFIG" "$I3_CONFIG.bak.$(date +%s)"
    cat >>"$I3_CONFIG" <<EOF

# >>> callbox >>>
# Callbox incoming-call console (installed by scripts/install.sh)
exec --no-startup-id $BIN_DIR/callbox-host
for_window [class="Callbox"] floating enable, sticky enable, resize set 90 ppt 85 ppt, move position center
# <<< callbox <<<
EOF
    say "Added the host console to $I3_CONFIG (i3)"
    if command -v i3 >/dev/null 2>&1; then
      if i3 -C -c "$I3_CONFIG" >/dev/null 2>&1; then
        say "i3 configuration validates."
      else
        warn "i3 -C reported a problem in $I3_CONFIG; inspect the Callbox block"
      fi
    fi
    if command -v i3-msg >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then
      i3-msg reload >/dev/null 2>&1 || true
    fi
    return
  fi

  mkdir -p "$XDG_AUTOSTART_DIR" 2>/dev/null || true
  if [ -d "$XDG_AUTOSTART_DIR" ]; then
    cat >"$XDG_AUTOSTART_DIR/callbox-host.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Callbox
Comment=Incoming video call console
Exec=$BIN_DIR/callbox-host
Terminal=false
X-GNOME-Autostart-enabled=true
EOF
    say "Installed an XDG autostart entry in $XDG_AUTOSTART_DIR"
    warn "your session must run XDG autostart; otherwise add $BIN_DIR/callbox-host to your WM startup"
  else
    warn "could not find a desktop autostart; start $BIN_DIR/callbox-host at login manually"
  fi
}

if [ "$DO_AUTOSTART" = 1 ]; then
  install_autostart
fi

if [ "${XDG_SESSION_TYPE:-}" != "wayland" ] && [ -n "${DISPLAY:-}" ] \
  && ! command -v xset >/dev/null 2>&1; then
  warn "xset is missing; install xorg-xset for X11 screen keep-awake."
fi

PUBLIC_URL=""
if [ "$DO_FUNNEL" = 1 ]; then
  say "Configuring Tailscale Funnel…"
  if ! command -v tailscale >/dev/null 2>&1; then
    warn "Tailscale is not installed; skipping Funnel ($PKG_HINT tailscale)."
  elif ! tailscale status >/dev/null 2>&1; then
    warn "Tailscale is not running. Run: sudo systemctl enable --now tailscaled && sudo tailscale up"
    warn "then: tailscale funnel --bg $PORT"
  else
    FUNNEL_LOG="$(mktemp)"
    if ! timeout 45 tailscale funnel --bg "$PORT" >"$FUNNEL_LOG" 2>&1; then
      if grep -qiE 'permission|operator|access denied' "$FUNNEL_LOG"; then
        say "Tailscale needs operator permission for $USER."
        if [ -t 0 ]; then
          sudo tailscale set --operator "$USER" || warn "could not set Tailscale operator"
        else
          warn "run: sudo tailscale set --operator $USER"
        fi
        timeout 45 tailscale funnel --bg "$PORT" >>"$FUNNEL_LOG" 2>&1 || true
      fi
    fi
    if grep -qiE 'funnel is not enabled|not available' "$FUNNEL_LOG"; then
      warn "Funnel is not enabled for this tailnet. Use --no-funnel and a Cloudflare tunnel instead (see README)."
    fi
    if [ -s "$FUNNEL_LOG" ]; then
      sed 's/^/  /' "$FUNNEL_LOG"
    fi
    rm -f "$FUNNEL_LOG"

    PUBLIC_URL="$(tailscale funnel status 2>/dev/null | grep -oE 'https://[A-Za-z0-9.-]+\.ts\.net' | head -1 || true)"
  fi
fi

if [ -n "$PUBLIC_URL" ]; then
  "$NODE_BIN" - "$CONFIG" "$PUBLIC_URL" <<'NODE'
const fs = require('fs');
const [file, url] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
cfg.publicUrl = url;
fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
NODE
  systemctl --user restart callbox.service >/dev/null

  say "Checking the public URL…"
  PUBLIC_OK=0
  for _ in $(seq 1 8); do
    if curl -fsS --max-time 12 "${PUBLIC_URL}/healthz" >/dev/null 2>&1; then
      PUBLIC_OK=1
      break
    fi
    sleep 2
  done
  if [ "$PUBLIC_OK" -ne 1 ]; then
    warn "could not reach $PUBLIC_URL yet; Funnel or HTTPS may still be provisioning"
  fi
fi

if [ "$START_HOST" = 1 ] && { [ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ] || [ -n "${DISPLAY:-}" ]; }; then
  if ! pgrep -f -- "$BIN_DIR/callbox-host" >/dev/null 2>&1; then
    say "Opening the host console…"
    setsid "$BIN_DIR/callbox-host" >/dev/null 2>&1 </dev/null &
    sleep 1
  fi
fi

say ""
say "Callbox is installed."
say ""
say "  Host console:  $HOST_URL"
if [ -n "$PUBLIC_URL" ]; then
  say "  Public Callbox: ${PUBLIC_URL%/}/callbox/"
else
  say "  Public Callbox: not configured"
fi
say "  Config:        $CONFIG"
say "  Service:       systemctl --user status callbox"
say "  Helper:        callbox url | status | logs | health"
say ""
say "Next steps:"
say "  - In the host window, click 'Enable desktop notifications' once."
say "  - Use 'Detect devices' to pick the Logitech camera/mic if needed."
say "  - Keep the window open; it rings and waits for calls."
if [ -f "$HYPR_AUTOSTART" ] || [ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]; then
  say "  - If the screen should stay awake, set idle.screensaver and idle.lock"
  say "    to 0 in ~/.config/omarchy/shell.json (Omarchy locks independently)."
else
  say "  - On X11 the launcher disables DPMS while it runs. Disable any screen"
  say "    locker (xss-lock, light-locker, xidlehook) if it should stay visible."
fi
if [ -z "$PUBLIC_URL" ]; then
  say "  - Finish Funnel: open the Tailscale admin console, enable Funnel for"
  say "    this tailnet, then run: tailscale funnel --bg $PORT"
fi
