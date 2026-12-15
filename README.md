# Callbox

An always-on, self-hosted video callbox. A visitor opens the Callbox page and
asks to talk. The request rings on the host machine, the host accepts, and a
peer-to-peer WebRTC video call starts in a dedicated Chromium app window.

No accounts, no third-party video service, no recording. The server relays
signaling only; audio and video go directly between the two browsers (or through
a TURN relay you configure).

```
 visitor browser
       │  HTTPS + WSS
       ▼
 Cloudflare Named Tunnel (public TLS, no router ports)
       │  http://127.0.0.1:8080
       ▼
 Callbox Node server ───── WebSocket signaling ─────┐
       │  /  /host  /ws  /healthz                   │
       │  WebRTC SDP / ICE                          │
       ▼                                            ▼
 host Chromium app window  ◀── DTLS-SRTP media ──▶  visitor browser
```

## What it does

1. A small Node server listens on `127.0.0.1:8080`.
2. The host console is opened locally in a Chromium app window with a secret
   key. It waits for calls.
3. A visitor opens `/`, enters their name (required), and clicks
   **Request a video call**. Their camera and microphone are requested at that
   moment, and they join a short queue.
4. The host window rings, shows the caller's name, and offers **Accept** /
   **Decline**.
5. On accept, the two browsers negotiate a direct media connection. Either side
   can hang up, mute, turn the camera off, or go fullscreen.
6. If the host is already on a call, the visitor header shows **On a call** and
   new visitors wait in line (configurable limit). The next caller rings
   automatically when the call ends.
7. The host can flip **Available for calls** to **Offline** in the console. While
   offline, visitors see **Host is offline** and cannot request a call; the
   choice is saved in the config and survives restarts.
8. The host can create **Trusted callers** with personal links that auto-answer
   (video + audio or audio only) when the host is online and free. If the host is
   already in a call, a trusted caller instead prompts the host to accept and
   kick the current caller.

## Requirements

- **Linux desktop** with systemd, X11 or Wayland. Hyprland/Omarchy and i3 setups
  are auto-detected by the installer.
- **Chromium** for the host console.
- **Node.js 20+** and npm.
- **Cloudflare** (recommended): a domain on Cloudflare DNS and a free Cloudflare
  Named Tunnel for a stable HTTPS/WSS URL. A Cloudflare Quick Tunnel works
  without a domain but rotates URLs.
- A camera and microphone that Linux can use. A USB webcam/microphone works
  well; use the host console's device picker if internal devices are the
  default.

The installer is per-user. It does not need root except for optional steps
(lingering, Tailscale operator permission).

## Quick start

```bash
cd callbox

# 1. See what the OS can actually capture.
./scripts/check-media.sh

# 2. Install the service, host launcher, autostart, and (optionally) Funnel.
./scripts/install.sh --owner-name "Your Name"

# 3. Open the console if the installer did not do it for you.
callbox host
```

The installer prints:

- the local **host console URL** (contains the secret host key),
- the **public Callbox URL** once a tunnel/domain is configured,
- the config path.

On the host console, click **Enable desktop notifications** once, and use
**Detect devices** to pick the camera/microphone if the internal devices are the
default. Keep the window open. That is the whole always-on setup.

Test it from a phone on cellular data (not the same Wi-Fi): open the public
Callbox URL, request a call, accept it on the host.

### Stable URL: Cloudflare Named Tunnel

A Cloudflare Named Tunnel is free, works with a domain on Cloudflare DNS, and
keeps one stable hostname. One-time setup on the host (replace the tunnel
name/domain with your own):

```bash
# Authenticate cloudflared with the Cloudflare account that owns the domain.
~/.local/bin/cloudflared tunnel login

# Create the named tunnel; note the UUID it prints.
~/.local/bin/cloudflared tunnel create callbox

# Write ~/.cloudflared/config.yml (use the UUID and credentials path it gave):
cat > ~/.cloudflared/config.yml <<'YAML'
tunnel: <TUNNEL-UUID>
credentials-file: /home/<user>/.cloudflared/<TUNNEL-UUID>.json
ingress:
  - hostname: <your-domain>
    service: http://127.0.0.1:8080
  - hostname: www.<your-domain>
    service: http://127.0.0.1:8080
  - service: http_status:404
YAML

# Create the DNS routes.
~/.local/bin/cloudflared tunnel route dns callbox <your-domain>
~/.local/bin/cloudflared tunnel route dns callbox www.<your-domain>

# Install and start the user service instead of the Quick Tunnel.
install -Dm644 systemd/callbox-named-tunnel.service \
  ~/.config/systemd/user/callbox-named-tunnel.service
systemctl --user daemon-reload
systemctl --user enable --now callbox-named-tunnel.service

# Point Callbox at the base domain, then retire the Quick Tunnel.
# Edit ~/.config/callbox/config.json: "publicUrl": "https://<your-domain>"
systemctl --user restart callbox
systemctl --user disable --now callbox-tunnel.service
```

`callbox public` prints `https://<your-domain>/`. The host console
displays the Callbox page URL, and trusted-caller links use
`https://<your-domain>/p/<token>`. WebRTC media still goes peer-to-peer;
the tunnel only carries the HTTP pages and WebSocket signaling.

### If no domain is available: Cloudflare Quick Tunnel

A Cloudflare Quick Tunnel needs no account or domain, and only carries the page
and signaling traffic; WebRTC media stays peer-to-peer. Its
`*.trycloudflare.com` URL changes when the service restarts, so it is best for
temporary/preview use while a named tunnel is being set up.

```bash
curl -fL -o ~/.local/bin/cloudflared \
  https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
chmod +x ~/.local/bin/cloudflared

install -Dm755 scripts/callbox-tunnel.sh ~/.local/bin/callbox-tunnel
install -Dm644 systemd/callbox-tunnel.service ~/.config/systemd/user/callbox-tunnel.service

systemctl --user daemon-reload
systemctl --user enable --now callbox-tunnel.service
callbox public
```

The wrapper writes the current URL into `publicUrl` and restarts Callbox so the
host console shows it. Quick Tunnel URLs change when the tunnel restarts or the
machine reboots.

## Routes

| Route | Serves |
|---|---|
| `/` | Callbox visitor page |
| `/p/<token>` | Trusted caller page |
| `/host` | Host console on the separate local console port (host key required; not served on the public port) |
| `/<asset>` | Callbox CSS/JS/logo/favicon/font assets |
| `/ws` | WebSocket signaling |
| `/healthz` | Health JSON |
| `/callbox/...` | Legacy paths permanently redirect to the matching root path |

## How it works

### Server

`server.js` is one process with no framework beyond `ws`:

- serves the Callbox visitor page and the key-protected host console,
- exposes `/healthz`,
- handles one host connection, a visitor queue, accept/decline, timeouts, and
  hangup,
- relays SDP offers/answers and ICE candidates between the two peers,
- never receives or stores media, names, or visitor IPs in a database.

The HTTP listener binds to `127.0.0.1` by default. Expose it through Cloudflare
Tunnel or another HTTPS reverse proxy; do not expose port 8080 directly.

### Host console

`public/host.html` runs in a dedicated Chromium profile. The launcher:

- opens `http://127.0.0.1:<hostConsolePort>/host?key=<key>` in `--app` mode
  (default console port is `port + 1`, bound to loopback only),
- keeps the display awake with a screen wake lock,
- blocks system sleep with `systemd-inhibit`,
- auto-approves camera/microphone prompts **for this local profile only**
  (`--use-fake-ui-for-media-stream`), so an unattended console can answer,
- disables background throttling and page freezing so the socket and ringtone
  keep working,
- rings with WebAudio, shows a modal, sends a desktop notification if allowed,
- shows the public **Callbox page** link,
- has an **Available for calls** switch to toggle online/offline without closing
  the console; going offline dismisses a ringing request and returns waiting
  visitors to the lobby with an offline notice,
- manages **Trusted callers** (add name + auto-answer mode, change mode, copy
  personal link, remove/revoke),
- lists cameras/microphones and remembers your choice,
- requests camera/mic only after you accept, except for trusted idle calls
  which auto-answer in the configured mode.

The host key is removed from the visible URL immediately and kept in
`sessionStorage`. The Chromium profile lives in
`~/.local/share/callbox/chromium`.

### Visitor page

The visitor page includes a `[LIGHT]`/`[DARK]` theme toggle (system preference
by default) using self-hosted JetBrains Mono: a Game Boy/BBS green light theme
and an amber-on-black terminal dark theme.

The visitor page requires a non-empty name, then requests camera/mic when the
visitor clicks **Request**. The server also rejects requests with a blank name.
If permission is denied or no devices exist, the call still proceeds audio-only
or receive-only, with a clear notice. Media is stopped when a request is
declined, times out, or the call ends. While the host is offline or on a call,
the header status reflects that (**Offline** / **On a call**) and the request
button is disabled or offers the waiting list.

### Visitor camera/microphone permissions

The visitor page is HTTPS, but the phone browser still has to allow camera and
microphone for the site. If it is denied, the page shows a guide with **Try
camera again** and **Continue without camera/mic**. On iPhone use Safari (not
an in-app browser) and open the site controls (`aA`/lock) → Website Settings;
on Android use Chrome and the lock/tune icon → Permissions. If the site menu has
no camera entry, enable Camera/Microphone for the browser app in the phone's
system settings. The request is not sent until the visitor chooses to continue
without media.

### WebRTC

- Perfect-negotiation offer/answer logic with polling-free ICE trickling.
- `stun:stun.l.google.com:19302` and `stun:stun.cloudflare.com:3478` by default.
- 640×480 / 24 fps capture by default, capped at ~900 kbps — suitable for
  low-power laptops and tablets.
- Camera-off uses `replaceTrack(null)`, so the remote side sees “Camera off”
  rather than a black frame.
- Optional TURN via `turnUrl` / `turnUsername` / `turnPassword`.

## Always-on details

The installer sets up:

| Piece | Where |
|---|---|
| Server service | `~/.config/systemd/user/callbox.service` |
| Autostart on login | `~/.config/hypr/autostart.lua` (Hyprland), `~/.config/i3/config` (i3), or an XDG entry |
| Launchers | `~/.local/bin/callbox`, `~/.local/bin/callbox-host` |
| Config + host key | `~/.config/callbox/config.json` (mode 600) |
| Chromium profile | `~/.local/share/callbox/chromium` |
| Public tunnel (optional) | `~/.config/systemd/user/callbox-named-tunnel.service` (named) or `callbox-tunnel.service` (Quick Tunnel) |

It enables systemd **lingering** so the server starts at boot and keeps running
after logout. The host window itself needs a graphical session and starts with
Hyprland or i3.

### i3 (X11)

The installer detects `~/.config/i3/config` and appends:

```text
exec --no-startup-id ~/.local/bin/callbox-host
for_window [class="Callbox"] floating enable, resize set 90 ppt 85 ppt, move position center
```

It validates the config with `i3 -C` when i3 is installed, reloads i3, and then
opens the console. If you installed over SSH without a display, reload i3
manually (`i3-msg reload` or `$mod+Shift+r`). The host window is a floating,
centered window at 90% × 85% that stays on one workspace (not sticky). Remove
the `for_window` line if you prefer it tiled, or change the size.

The installer also sets `ringCommand` so an incoming call focuses the console
and switches to its i3 workspace:

```text
I3SOCK=$(/usr/bin/ls /run/user/$(/usr/bin/id -u)/i3/ipc-socket.* 2>/dev/null | /usr/bin/head -1) /usr/sbin/i3-msg '[class="Callbox"] focus' 2>/dev/null || true
```

The desktop notification is closed when the request is accepted, declined,
cancelled, or expires; a missed-call notification replaces it if the caller
disconnected or the request timed out.

On X11 the launcher disables the screensaver/DPMS with `xset s off -dpms` while
the console runs and restores `xset s on +dpms` when it exits (this needs
`xorg-xset`, normally installed with i3). Set `CALLBOX_X11_KEEP_AWAKE=0` in the
session environment if you do not want that. A separate locker (`xss-lock`,
`light-locker`, `xidlehook`) can still lock the screen; disable it or add an
exception if the console must stay visible.

Notifications go through the desktop notification daemon (for example dunst on
i3 setups). The ringtone and in-window prompt do not depend on it.

### Screen and lock behavior

The host page holds a **screen wake lock**, and the launcher inhibits sleep
(`systemd-inhibit --what=sleep`). On X11 it additionally turns off DPMS as
described above.

On Omarchy, the shell's idle **lock** is separate: if you want the host to stay
unlocked and ready to answer, set both timeouts to `0` in
`~/.config/omarchy/shell.json`:

```json
"idle": {
  "screensaver": 0,
  "lock": 0
}
```

This is a real security trade-off: anyone who walks up to the host can answer a
call. If that is not acceptable, leave the lock on and accept that someone must
unlock the machine before answering.

Lid-close behavior still follows `/etc/systemd/logind.conf`; a closed lid
normally suspends. If the machine is a dedicated callbox, keep it open or change
`HandleLidSwitch`.

## Camera and microphone selection

The host console has **Camera** and **Microphone** dropdowns. Click **Detect
devices** once to grant access and reveal the names, then choose the desired
webcam/microphone. The choice is stored in the dedicated Chromium profile and
applies to the next call. If the chosen device is unplugged, Callbox falls back
to the system default and then to audio-only.

Visitors use their own browser's default devices; the picker is only for the
host.

### Trusted callers

In the host console, **Trusted callers** creates a personal URL containing a
random token, for example `https://…/p/<token>`. Add a name and choose:

- **Video + audio** — auto-answer with the camera and microphone.
- **Audio only** — auto-answer with the microphone, leaving the host camera off
  (the visitor can still see “Camera off” on their side).

Behavior:

- The host must be **Online**. Toggling offline pauses auto-answer just like
  normal requests; trusted links get the same offline refusal.
- If the host is idle, the trusted request starts immediately. If a normal
  caller was ringing at that moment, that normal caller is put back at the front
  of the queue and rings after the trusted call ends.
- If the host is already in a call, the trusted caller sees a priority waiting
  screen, and the host gets a **Priority caller** prompt over the current call:
  **Accept & end call** kicks the current caller and starts the trusted call;
  **Keep current call** leaves the existing call untouched.
- Trusted callers bypass the normal waiting-list limit. Their configured name is
  what the host sees, not the name typed on the page (the page still requires a
  name).
- Removing a trusted caller revokes the link immediately; the link returns the
  branded 404/inactive-link page, and an already-open page cannot submit a call
  with the removed token.
- Auto-answer turns on the host mic (and camera unless audio only) without a
  click, so treat a trusted link as a secret and keep the **Online** switch as
  the master pause. Tokens are stored in the local config file (mode 600) so
  the console can show and copy links again.

### Echo

The webcam microphone hears the host's speakers, so the far end hears itself.
**Use wired headphones on the host** — that breaks the acoustic loop. The host
call screen shows the active microphone and whether Chrome reports echo
cancellation (`AEC` / `no AEC`). Chrome can report AEC on Linux while doing
little; if so, use PipeWire's echo cancel module:

```bash
# Find the real device names first:
wpctl inspect @DEFAULT_AUDIO_SOURCE@ | grep node.name
wpctl inspect @DEFAULT_AUDIO_SINK@ | grep node.name

pactl load-module module-echo-cancel \
  source_name=callbox_aec \
  source_master=<mic node.name> \
  sink_master=<sink node.name> \
  aec_method=webrtc
pactl set-default-source callbox_aec
pactl set-default-sink echo-cancel-sink
```

The host console should show the echo-cancel source. The reference sink must be
the host's real output so the module can subtract the speaker audio. A user
service can run this at login (for example
`~/.config/systemd/user/callbox-aec.service`).

### Tested capture setup

Callbox has been tested on Arch Linux with Chromium and a Logitech C270 USB
webcam/microphone. When Chrome's own AEC is insufficient, PipeWire's echo
cancel module can run the capture path above with `aec_method=webrtc` and
noise suppression/AGC disabled; keep the host console microphone on **System
default** so the echo-cancel source is used. Selecting the raw webcam
microphone directly bypasses the echo cancellor (clean audio, but full echo).
Headphones remain the cleanest way to remove residual echo.

If selecting the echo-cancel source still causes capture artifacts on a
particular machine, try the raw webcam microphone or a headset; audio device
behavior depends on the host's PipeWire/ALSA setup.

## Tested hardware and low-power notes

- The host UI has been tested on Arch-based Linux desktops using Chromium with
  both i3/X11 and Hyprland/Wayland sessions.
- A Logitech C270 USB webcam/microphone works as a host capture device; use the
  host console's device picker if an internal camera/mic is the default.
- Callbox requests 640×480 / 24 fps (~900 kbps max) by default, suitable for
  low-power x86 laptops and tablets. On 2 GB RAM hosts, close other apps and
  prefer audio-only or reduced video quality for long calls.
- Some built-in tablet/convertible cameras need out-of-tree drivers.
  `scripts/check-media.sh` tests whether a V4L2 node delivers frames; if not,
  use a USB webcam or audio-only calls (Callbox degrades cleanly).
- Touch works on touchscreens; the host window opens maximized on Hyprland and
  as a large floating window on i3.
- Notifications: allow them once in the host console; the ringtone and
  in-window prompt still work if notifications are denied.

## Security model

- The **host key** is 48 hex characters, generated on install, stored mode 600,
  compared in constant time, and never sent to visitors.
- The host console runs on a separate `127.0.0.1` listener (default `port + 1`) that is never included in the Cloudflare Tunnel ingress. The public listener returns `403` for `/host` and `/host.html`, and host WebSocket connections only work on the local console listener with a valid key.
- The server accepts **one host** at a time; a second console replaces the first.
- Visitors need no account because the intended flow is “ring the front desk”.
  Anyone with the public link can request a call. Protections:
  - one request per visitor connection at a time,
  - a 1.5 s minimum gap and at most 6 requests per 10 minutes per client IP,
  - a bounded queue (default 3 waiting),
  - requests expire after 45 seconds,
  - the host can decline.
- Trusted-caller links contain random tokens (`/p/<token>`); a valid
  token identifies the caller and enables auto-answer or the busy-host priority
  prompt. Tokens are sent only to the authenticated host console, compared with
  constant-time matching on request, and stored in the mode-600 config. Removing
  the caller revokes the token. Auto-answer still respects the **Online** switch.
- Media is encrypted in transit by WebRTC (DTLS-SRTP). The server only sees
  signaling.
- The page sets a strict CSP, same-origin WebSocket checks, `noindex`, and
  `Permissions-Policy` limited to camera/microphone for self.
- Nothing is recorded. There is no database.

If you need to revoke a leaked host link:

```bash
node server.js --rotate-key        # writes a new key
systemctl --user restart callbox
pkill -f 'callbox/chromium'        # close the old console
callbox host                       # open it with the new key
```

The public visitor link does not change.

## Configuration

`~/.config/callbox/config.json`:

| Key | Default | Meaning |
|---|---|---|
| `port` | `8080` | Public local HTTP/WS port (tunnel target) |
| `hostConsolePort` | `port + 1` | Separate loopback-only host console port |
| `host` | `127.0.0.1` | Bind address; keep local |
| `siteName` | `Callbox` | Title shown on the public page |
| `ownerName` | `the host` | Name shown to visitors |
| `hostKey` | generated | Secret for the host console |
| `publicUrl` | `""` | Base public Callbox URL; trusted links use `<publicUrl>/p/<token>` |
| `requestTimeoutSec` | `45` | How long a ring lasts |
| `maxQueue` | `3` | Visitors allowed to wait (10–300 / 0–10 enforced) |
| `acceptingCalls` | `true` | Host availability; toggled in the console and saved here |
| `trustedCallers` | `[]` | Managed in the console: `{id,name,mode,token}` entries for personal auto-answer links |
| `ringCommand` | `""` | Optional shell command run on each ring |
| `turnUrl` | `""` | Optional TURN URL (`turn:` or `turns:`) |
| `turnUsername` | `""` | TURN username |
| `turnPassword` | `""` | TURN credential |

`ringCommand` gets `CALLER_NAME` and `CALLBOX_SITE_NAME` in its environment. It
runs detached as `/bin/sh -c`. Example for an extra desktop notification:

```json
"ringCommand": "notify-send -u critical -a Callbox 'Incoming call' \"${CALLER_NAME:-Someone} is calling\""
```

The browser modal and ringtone do not depend on this.

Environment overrides (useful for development): `CALLBOX_CONFIG`,
`CALLBOX_PORT`, `CALLBOX_HOST_CONSOLE_PORT`, `CALLBOX_HOST`, `CALLBOX_SITE_NAME`, `CALLBOX_OWNER_NAME`,
`CALLBOX_PUBLIC_URL`, `CALLBOX_RING_CMD`, `CALLBOX_STUN` (comma-separated, or
`none`), `TURN_URL`, `TURN_USERNAME`, `TURN_PASSWORD`.

### TURN (when direct P2P fails)

Most home and mobile NAT combinations connect with STUN alone. If calls stay in
“Connecting…” on both sides, or connect but carry no media, use a TURN relay.
Any service that gives you a URL/username/password works; a coturn server on a
small VPS is the classic option (open UDP 3478 and 49152–65535).

```json
"turnUrl": "turn:turn.example.com:3478?transport=udp",
"turnUsername": "callbox",
"turnPassword": "…"
```

Then `systemctl --user restart callbox`. TURN carries the media, so capacity and
bandwidth are on that server.

### Running behind something else

`host` can be `0.0.0.0` if you put your own HTTPS reverse proxy in front, but
browsers only allow camera access on HTTPS or `localhost`. Do not bind publicly
without TLS and the host-key protection.

## Operations

```bash
callbox url          # local host console URL
callbox public       # public Callbox page URL (/)
callbox host         # open the host console window
callbox status       # systemd user service
callbox health       # curl the local health endpoint
callbox logs         # follow the journal
callbox restart      # restart the server
```

Updates:

```bash
cd ~/Projects/callbox
git pull                 # or copy the new files
npm install --omit=dev
systemctl --user restart callbox
pkill -f 'callbox/chromium' && callbox host   # reload the console's client code
```

After editing `config.json`, run `callbox restart` (and reopen the host window if
you changed the key or `publicUrl`).

Uninstall (keeps the project directory and, by default, the config):

```bash
./scripts/uninstall.sh            # remove service, launchers, autostart (Hyprland/i3/XDG), Funnel
./scripts/uninstall.sh --purge    # also delete the host key/config/profile
./scripts/uninstall.sh --keep-funnel
```

Back up `~/.config/callbox/config.json` if you want to keep the same host link.

## Troubleshooting

| Symptom | Check |
|---|---|
| Public page says **Host is offline** | `callbox health`; the host console may be closed, or the **Available for calls** switch may be off. `callbox health` shows both `hostConnected` and `acceptingCalls`. |
| Public URL returns 502 | `systemctl --user status callbox`; `systemctl --user status callbox-named-tunnel`; the local port must answer `/healthz`. |
| Request rings but no prompt appears | Host window closed or on another workspace; `callbox host`; check the autostart block. |
| Visitor: camera/mic denied | Allow the site in browser settings; open in Safari/Chrome rather than an in-app browser; the page's guide has Retry and Continue without camera/mic. |
| Android: no sound, or volume keys adjust “Call” volume | Chrome routes WebRTC audio through the media stream. Raise **Media** volume (Settings → Sound & vibration → Media), not the call volume; disconnect Bluetooth. |
| Echo on the far end | Use headphones on the host; the webcam mic picks up the speakers. Lower the host volume, move the mic away, or try the built-in/headset mic. The host mic label shows AEC status. |
| No ringtone | Chromium launched without the autoplay flag? Use the installed `callbox-host`, not a normal browser tab. |
| No desktop notification | Click **Enable desktop notifications** in the console; check the desktop notification daemon. |
| Camera is black | `./scripts/check-media.sh`; close other camera apps; use the host console's camera picker to choose the right device; see the tested hardware notes above. |
| Visitor sees no video | Check both sides' camera toggles, then TURN. In Chromium, `chrome://webrtc-internals` shows ICE/selected candidate pairs. |
| Audio missing one way | Default source/sink on the host; `wpctl status`; use the microphone picker; mute buttons on both pages. |
| Call connects but freezes | Try TURN; keep the default 480p profile on low-power hosts. |
| Screen locks while idle | Omarchy: set `idle.screensaver` and `idle.lock` to `0` in `~/.config/omarchy/shell.json`. i3: disable `xss-lock`/`light-locker`/`xidlehook`, or keep `CALLBOX_X11_KEEP_AWAKE=1` (default). |
| Host window gone after reboot | Log in graphically; the server runs via linger, but Chromium needs the session. Check `~/.config/hypr/autostart.lua` on Hyprland or `~/.config/i3/config` on i3. |
| Public URL changed | Named Tunnel hostnames are stable; Quick Tunnel URLs change when the tunnel restarts. Run `callbox public`; the wrapper updates the console automatically. |
| “Host key was rejected” | The key was rotated; restart the console (`callbox host`) or reinstall. |

## Development

```bash
npm install
CALLBOX_CONFIG=/tmp/callbox-dev.json node server.js --print-host-url
# then run the server and open the returned URL
node server.js

npm test    # two headless Chromium peers with fake camera/mic
CALLBOX_KEEP_ARTIFACTS=1 npm test   # keep screenshots in the temp dir
```

The test boots the real server, checks the mandatory visitor name, requests a
call, accepts, verifies a connected peer connection and video frames in both
directions, checks that another visitor sees **On a call**, hangs up, checks the
decline path and the host online/offline toggle, adds trusted callers, verifies
audio-only and video auto-answer, verifies a busy trusted caller prompts to
accept and kick the current caller, and checks host-key rejection. It needs
Chromium; set `CHROME_PATH` if it is not at `/usr/bin/chromium`.

## File map

```
server.js                        HTTP, routing, WebSocket signaling, queue and call state
public/index.html                Callbox visitor page (/)
public/host.html                 host console (/host)
public/call.js                   WebRTC peer, media, ringtone, notifications, socket
public/visitor.js                visitor state machine
public/host.js                   host state machine
public/app.css                   Callbox UI
public/logo-mark.webp            Callbox header mark
public/favicon.svg               Callbox icon
scripts/install.sh               per-user installer
scripts/uninstall.sh             remover
scripts/callbox-tunnel.sh        Cloudflare Quick Tunnel wrapper
scripts/callbox-host.in          Chromium app-window launcher template
scripts/callbox.in               operator helper
scripts/check-media.sh           V4L2/PipeWire preflight
systemd/callbox.service.in
systemd/callbox-tunnel.service   Quick Tunnel (temporary URL)
systemd/callbox-named-tunnel.service Cloudflare Named Tunnel (stable domain)
test/e2e.js                      two-peer call test
STATUS.md                        project status and in-progress notes
```
