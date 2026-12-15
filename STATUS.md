# Callbox — Project Status

Updated: 2026-12-14

## Live now

- **Callbox:** https://call.swab.party/callbox/
- **Portfolio:** https://swab.party/ (GitHub Pages; separate static repo)
- **Host:** self-hosted Linux machine with the Chromium host console; host
  configuration and credentials stay local and are not committed
- **Tested on:** Arch Linux with Chromium and a Logitech C270 USB
  webcam/microphone (PipeWire WebRTC echo cancellation)
- **Edge:** Cloudflare Named Tunnel routing `call.swab.party` to
  `http://127.0.0.1:8080` (Quick Tunnel disabled)
- **Services on host:** `callbox.service`, `callbox-named-tunnel.service`,
  `callbox-aec.service`
- **GitHub:** https://github.com/grundleswab

## Working features

- **Callbox** at `/callbox/`
  - Visitor request page with a clean responsive UI
  - Mandatory visitor name (UI + server validation)
  - Host availability toggle (online/offline, persisted as `acceptingCalls`)
  - Queue/ring/accept/decline/timeout/hangup flows
  - Host device picker and screen/sleep keep-awake
  - Host banner sticky/self-healing state sync
  - PipeWire WebRTC echo cancellation on host (`callbox-aec.service`)
- **Trusted priority callers**
  - Personal `/callbox/p/<token>` links managed in the host console
  - Video + audio or audio-only auto-answer when host is online and free
  - Busy host gets a prompt to accept and kick the current call
- **Trusted links / security**
  - Host key required for `/host` and `/callbox/host`; host console routes and
    host WebSocket connections are accepted only from localhost on the host
  - Tokens stored in mode-600 host config; not committed to git
  - Strict CSP, same-origin WebSocket check, bounded queue/rate limit
  - `/healthz` exposes read-only online status with CORS for the portfolio dot
- **Tests**
  - `npm test` — two-peer WebRTC E2E with fake devices
  - Routes, trusted links, auto-answer, busy preemption, online toggle,
    mandatory-name, host-key rejection

## In progress / next

- **Callbox hosting options (future)**
  - Option A: keep the Callbox server on the self-hosted Linux host + free
    Cloudflare Named Tunnel (current, lowest cost, host PC must stay on)
  - Option B: move the Node signaling server to an always-on cloud VM
    (Oracle Cloud Always Free, or a small paid VPS such as Hetzner); the host
    Chromium console still runs on the PC with the camera/microphone
  - Option C: serverless signaling (Cloudflare Workers/Durable Objects) — more
    work; free-tier limits need validation before committing
- **Deployment automation:** add CI checks and a documented deploy script for
  the self-hosted host
- **Polish:** further mobile QA and host-console usability improvements

## Known constraints / notes

- The host PC must be awake with the host Chromium console open to answer
  calls; the Chromium profile and host key are host-local and not in git.
- Secrets (`config.json`, `cert.pem`, tunnel credentials JSON) stay on the host
  under `~/.config/callbox/` and `~/.cloudflared/` and are not committed.
- Cloudflare DNS/tunnel proxies the public domain to the host; media stays
  peer-to-peer over WebRTC.
