#!/usr/bin/env node
'use strict';

/*
 * Callbox server
 *
 * One process: serves the visitor page and the host console, and relays
 * WebRTC signaling over a WebSocket. Media flows peer-to-peer; this server
 * never sees audio or video.
 *
 * Design notes:
 *  - Only one host connection is allowed. Visitors request a call, the host
 *    accepts or declines, and a single room is active at a time.
 *  - The host key is compared in constant time and never logged.
 *  - The HTTP server binds to 127.0.0.1 by default; Tailscale Funnel (or any
 *    HTTPS reverse proxy) is the intended way to expose it.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

let WebSocketServer;
try {
  ({ WebSocketServer } = require('ws'));
} catch {
  console.error('Callbox: missing dependency "ws". Run `npm install` in ' + __dirname);
  process.exit(1);
}

const APP_DIR = __dirname;
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const WS_OPEN = 1;
const MAX_MESSAGE_BYTES = 128 * 1024;

const DEFAULTS = {
  port: 8080,
  hostConsolePort: 0,
  host: '127.0.0.1',
  siteName: 'Callbox',
  ownerName: 'the host',
  hostKey: '',
  publicUrl: '',
  requestTimeoutSec: 45,
  maxQueue: 3,
  acceptingCalls: true,
  trustedCallers: [],
  ringCommand: '',
  turnUrl: '',
  turnUsername: '',
  turnPassword: ''
};

const argv = process.argv.slice(2);
const argValue = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (argv.includes('-h') || argv.includes('--help')) {
  console.log(`Callbox server

Usage: node server.js [options]

Options:
  --config <path>     Config file (default: ~/.config/callbox/config.json,
                      falling back to ./data/config.json)
  --port <number>     Override the configured port
  --host <address>    Bind address (default 127.0.0.1)
  --print-host-url    Print the local host console URL and exit
  --rotate-key        Generate a new host key, save it, and exit
  -h, --help          Show this help

Environment:
  CALLBOX_CONFIG, CALLBOX_PORT, CALLBOX_HOST_CONSOLE_PORT, CALLBOX_HOST,
  CALLBOX_SITE_NAME, CALLBOX_OWNER_NAME, CALLBOX_PUBLIC_URL,
  CALLBOX_RING_CMD, CALLBOX_STUN (comma-separated STUN URLs, or "none"),
  TURN_URL, TURN_USERNAME, TURN_PASSWORD
`);
  process.exit(0);
}

function resolveConfigPath() {
  const cli = argValue('--config');
  if (cli) return path.resolve(cli);
  if (process.env.CALLBOX_CONFIG) return path.resolve(process.env.CALLBOX_CONFIG);
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const userPath = path.join(xdg, 'callbox', 'config.json');
  if (fs.existsSync(userPath)) return userPath;
  return path.join(APP_DIR, 'data', 'config.json');
}

const CONFIG_PATH = resolveConfigPath();
const CONFIG_DIR = path.dirname(CONFIG_PATH);
const MESSAGES_PATH = path.join(CONFIG_DIR, 'messages.json');
const CALLERS_PATH = path.join(CONFIG_DIR, 'callers.json');
const MAX_MESSAGES = 100;
const MAX_CALLERS = 500;
const MESSAGE_MAX_CHARS = 140;

function isValidKey(value) {
  return typeof value === 'string' && /^[a-f0-9]{32,}$/.test(value);
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function loadConfig() {
  let raw = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (err) {
      console.error(`Callbox: cannot read ${CONFIG_PATH}: ${err.message}`);
      process.exit(1);
    }
  }

  const cfg = { ...DEFAULTS, ...raw };

  if (process.env.CALLBOX_PORT) cfg.port = process.env.CALLBOX_PORT;
  if (process.env.CALLBOX_HOST_CONSOLE_PORT) {
    cfg.hostConsolePort = process.env.CALLBOX_HOST_CONSOLE_PORT;
  }
  if (process.env.CALLBOX_HOST) cfg.host = process.env.CALLBOX_HOST;
  if (process.env.CALLBOX_SITE_NAME) cfg.siteName = process.env.CALLBOX_SITE_NAME;
  if (process.env.CALLBOX_OWNER_NAME) cfg.ownerName = process.env.CALLBOX_OWNER_NAME;
  if (process.env.CALLBOX_PUBLIC_URL) cfg.publicUrl = process.env.CALLBOX_PUBLIC_URL;
  if (process.env.CALLBOX_RING_CMD) cfg.ringCommand = process.env.CALLBOX_RING_CMD;

  cfg.port = clampInt(cfg.port, DEFAULTS.port, 1, 65535);
  const defaultHostPort = cfg.port < 65535 ? cfg.port + 1 : 8081;
  if (raw.hostConsolePort === undefined && !process.env.CALLBOX_HOST_CONSOLE_PORT) {
    cfg.hostConsolePort = defaultHostPort;
  } else {
    cfg.hostConsolePort = clampInt(cfg.hostConsolePort, defaultHostPort, 1, 65535);
  }
  if (cfg.hostConsolePort === cfg.port) cfg.hostConsolePort = defaultHostPort === cfg.port ? 8081 : defaultHostPort;
  cfg.requestTimeoutSec = clampInt(cfg.requestTimeoutSec, DEFAULTS.requestTimeoutSec, 10, 300);
  cfg.maxQueue = clampInt(cfg.maxQueue, DEFAULTS.maxQueue, 0, 10);
  cfg.acceptingCalls = cfg.acceptingCalls !== false;
  cfg.trustedCallers = sanitizeTrustedCallers(cfg.trustedCallers);
  cfg.host = String(cfg.host || DEFAULTS.host);
  cfg.siteName = String(cfg.siteName || DEFAULTS.siteName).slice(0, 60);
  cfg.ownerName = String(cfg.ownerName || DEFAULTS.ownerName).slice(0, 60);
  cfg.publicUrl = String(cfg.publicUrl || '');
  cfg.ringCommand = String(cfg.ringCommand || '');
  cfg.turnUrl = String(cfg.turnUrl || '');
  cfg.turnUsername = String(cfg.turnUsername || '');
  cfg.turnPassword = String(cfg.turnPassword || '');

  if (!isValidKey(cfg.hostKey)) {
    cfg.hostKey = crypto.randomBytes(24).toString('hex');
  }

  saveConfig(cfg);
  return cfg;
}

function saveConfig(cfg) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(CONFIG_PATH, 0o600);
  } catch {
    /* best effort */
  }
}

const cfg = loadConfig();

if (argv.includes('--rotate-key')) {
  cfg.hostKey = crypto.randomBytes(24).toString('hex');
  saveConfig(cfg);
  console.log('New host key generated. Restart Callbox and the host window to use it:');
  console.log(`  http://127.0.0.1:${cfg.hostConsolePort}/host?key=${cfg.hostKey}`);
  process.exit(0);
}

if (argv.includes('--print-host-url')) {
  console.log(`http://127.0.0.1:${cfg.hostConsolePort}/host?key=${cfg.hostKey}`);
  process.exit(0);
}

function isLocalHostname(hostHeader) {
  const hostname = String(hostHeader || '').trim().toLowerCase();
  return /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(hostname);
}

function keyMatches(candidate) {
  if (!isValidKey(candidate)) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(cfg.hostKey);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function buildIceServers() {
  const servers = [];
  const stunEnv = process.env.CALLBOX_STUN;
  if (stunEnv !== 'none' && stunEnv !== 'off') {
    if (stunEnv) {
      for (const url of stunEnv.split(',').map((s) => s.trim()).filter(Boolean)) {
        servers.push({ urls: url });
      }
    } else {
      servers.push({ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] });
    }
  }
  if (process.env.TURN_URL || cfg.turnUrl) {
    servers.push({
      urls: process.env.TURN_URL || cfg.turnUrl,
      username: process.env.TURN_USERNAME || cfg.turnUsername || '',
      credential: process.env.TURN_PASSWORD || cfg.turnPassword || ''
    });
  }
  return servers;
}

const ICE_SERVERS = buildIceServers();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

function securityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; " +
      "object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

const PORTFOLIO_HOSTS = new Set(['swab.party', 'www.swab.party']);
const HEALTH_CORS_ORIGINS = new Set(['https://swab.party', 'https://www.swab.party']);

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch]);
}

async function sendBranded404(req, res) {
  const file = path.join(PUBLIC_DIR, '404.html');
  try {
    const stat = await fsp.stat(file);
    res.writeHead(404, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

async function handleRequest(req, res, { consoleServer = false } = {}) {
  securityHeaders(res);

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (!consoleServer && url.pathname === '/healthz') {
    const origin = req.headers.origin;
    if (origin && HEALTH_CORS_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    sendJson(res, 200, {
      ok: true,
      hostOnline: isHostOnline(),
      hostConnected: Boolean(host),
      acceptingCalls: cfg.acceptingCalls,
      busy: Boolean(room),
      queue: queue.length,
      ringing: Boolean(pending),
      uptimeSec: Math.round(process.uptime())
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (!consoleServer) {
    // Legacy API paths under /callbox now live at the root of call.swab.party.
    if (pathname === '/callbox' || pathname === '/callbox/' || pathname.startsWith('/callbox/')) {
      let target = pathname.slice('/callbox'.length) || '/';
      if (!target.startsWith('/')) target = `/${target}`;
      res.writeHead(308, {
        Location: `${target}${url.search}`,
        'Cache-Control': 'no-store'
      });
      res.end();
      return;
    }
  }

  let relative = pathname;
  let statusCode = 200;
  if (!consoleServer) {
    if (pathname === '/host' || pathname === '/host.html') {
      res.writeHead(403, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end('Host console is only available on the local host console port.');
      return;
    }
    if (pathname === '/' || pathname === '/index.html') {
      relative = '/index.html';
    } else if (/^\/p\/[^/]+\/?$/.test(pathname)) {
      const token = pathname.split('/')[2] || '';
      if (findTrustedByToken(token)) {
        relative = '/index.html';
      } else {
        relative = '/404.html';
        statusCode = 404;
      }
    }
  } else if (pathname === '/host' || pathname === '/host.html') {
    relative = '/host.html';
  }

  const full = path.normalize(path.join(PUBLIC_DIR, relative));
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  const hostPagePath = path.join(PUBLIC_DIR, 'host.html');
  if (full === hostPagePath) {
    if (!consoleServer) {
      res.writeHead(403, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end('Host console is only available on the local host console port.');
      return;
    }
    if (!isLocalHostname(req.headers.host)) {
      res.writeHead(403, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end('Host console is only available locally on the host machine.');
      return;
    }
    if (!keyMatches(url.searchParams.get('key'))) {
      res.writeHead(403, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end('Host key required. Open the host console link printed by the installer.');
      return;
    }
  }

  let stat;
  try {
    stat = await fsp.stat(full);
  } catch {
    if (!consoleServer) return sendBranded404(req, res);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  if (!stat.isFile()) {
    if (!consoleServer) return sendBranded404(req, res);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext];
  if (!type) {
    if (!consoleServer) return sendBranded404(req, res);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  if (!consoleServer && full === path.join(PUBLIC_DIR, 'index.html')) {
    try {
      const template = await fsp.readFile(full, 'utf8');
      const rendered = template
        .replaceAll('{{SITE_NAME}}', escapeHtml(cfg.siteName))
        .replaceAll('{{OWNER_NAME}}', escapeHtml(cfg.ownerName));
      res.writeHead(statusCode, {
        'Content-Type': type,
        'Content-Length': Buffer.byteLength(rendered),
        'Cache-Control': 'no-store'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(rendered);
      return;
    } catch {
      return sendBranded404(req, res);
    }
  }

  res.writeHead(statusCode, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store'
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(full);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function createHttpServer(consoleServer) {
  return http.createServer((req, res) => {
    handleRequest(req, res, { consoleServer }).catch((err) => {
      console.error('Callbox: request error:', err.message);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal error');
    });
  });
}

const server = createHttpServer(false);
const hostServer = createHttpServer(true);

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_MESSAGE_BYTES,
  perMessageDeflate: false
});

function attachWebSocket(httpServer, consoleServer) {
  httpServer.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    // Same-origin check. Tunnel preserves Host; X-Forwarded-Host is a fallback.
    const origin = req.headers.origin;
    if (origin) {
      let originHost;
      try {
        originHost = new URL(origin).host;
      } catch {
        socket.destroy();
        return;
      }
      const allowedHosts = new Set(
        [req.headers.host, consoleServer ? '' : req.headers['x-forwarded-host']].filter(Boolean)
      );
      if (!consoleServer) {
        for (const host of PORTFOLIO_HOSTS) allowedHosts.add(host);
        if (cfg.publicUrl) {
          try {
            allowedHosts.add(new URL(cfg.publicUrl).host);
          } catch {
            /* ignore malformed publicUrl */
          }
        }
      }
      if (!allowedHosts.has(originHost)) {
        socket.destroy();
        return;
      }
    }

    req.callboxHostConsole = consoleServer;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });
}

attachWebSocket(server, false);
attachWebSocket(hostServer, true);

/* ------------------------------------------------------------------ */
/* State                                                              */
/* ------------------------------------------------------------------ */

let host = null;
/** @type {{id:string, visitor:any, startedAt:number, timer:any}|null} */
let pending = null;
/** @type {{id:string, host:any, visitor:any, startedAt:number}|null} */
let room = null;
/** @type {any[]} */
const queue = [];
const requestTimes = new Map();
const messageTimes = new Map();
let messages = loadMessages();
let callers = loadCallers();

const nowMs = () => Date.now();
const later = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  if (timer.unref) timer.unref();
  return timer;
};

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function send(ws, message) {
  if (ws && ws.readyState === WS_OPEN) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      /* socket went away */
    }
  }
}

function sendError(ws, code, message) {
  send(ws, { type: 'error', code, message });
}

function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

function sanitizeTrustedCallers(value) {
  if (!Array.isArray(value)) return [];
  const seenIds = new Set();
  const seenTokens = new Set();
  const result = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const name = cleanName(raw.name);
    const token =
      typeof raw.token === 'string' && /^[A-Za-z0-9_-]{16,96}$/.test(raw.token)
        ? raw.token
        : '';
    let id =
      typeof raw.id === 'string' && /^[A-Za-z0-9_-]{6,32}$/.test(raw.id) ? raw.id : '';
    if (!id) id = crypto.randomBytes(6).toString('hex');
    if (!name || !token) continue;
    if (seenIds.has(id) || seenTokens.has(token)) continue;
    seenIds.add(id);
    seenTokens.add(token);
    result.push({
      id,
      name,
      mode: raw.mode === 'audio' ? 'audio' : 'video',
      token
    });
    if (result.length >= 50) break;
  }
  return result;
}

function findTrustedByToken(token) {
  if (typeof token !== 'string' || !token) return null;
  for (const entry of cfg.trustedCallers) {
    const candidate = Buffer.from(token);
    const expected = Buffer.from(entry.token);
    if (
      candidate.length === expected.length &&
      crypto.timingSafeEqual(candidate, expected)
    ) {
      return entry;
    }
  }
  return null;
}

function trustedCallersForHost() {
  return cfg.trustedCallers.map((entry) => ({
    id: entry.id,
    name: entry.name,
    mode: entry.mode,
    token: entry.token,
    url: cfg.publicUrl
      ? `${cfg.publicUrl.replace(/\/+$/, '')}/p/${entry.token}`
      : `/p/${entry.token}`
  }));
}

function isHostOnline() {
  return Boolean(host && host.readyState === WS_OPEN && cfg.acceptingCalls);
}

function publicConfig() {
  return {
    siteName: cfg.siteName,
    ownerName: cfg.ownerName,
    requestTimeoutSec: cfg.requestTimeoutSec,
    maxQueue: cfg.maxQueue
  };
}

function snapshotFor(ws) {
  const queuePosition = queue.indexOf(ws);
  return {
    type: 'snapshot',
    hostOnline: isHostOnline(),
    busy: Boolean(room),
    pending: Boolean(pending),
    queue: queue.length,
    ringing: Boolean(pending && pending.visitor === ws),
    position: queuePosition >= 0 ? queuePosition + 1 : 0,
    inCall: Boolean(room && room.visitor === ws),
    maxQueue: cfg.maxQueue
  };
}

function sendSnapshot() {
  for (const client of wss.clients) {
    if (client.readyState !== WS_OPEN) continue;
    if (client.role === 'visitor') {
      send(client, snapshotFor(client));
    } else if (client.role === 'host') {
      send(client, {
        type: 'host-state',
        online: true,
        available: cfg.acceptingCalls,
        busy: Boolean(room),
        queue: queue.length,
        ringing: Boolean(pending)
      });
    }
  }
}

function runRingCommand(callerName) {
  if (!cfg.ringCommand) return;
  try {
    const child = spawn('/bin/sh', ['-c', cfg.ringCommand], {
      env: {
        ...process.env,
        CALLER_NAME: callerName,
        CALLBOX_SITE_NAME: cfg.siteName
      },
      stdio: 'ignore',
      detached: true
    });
    child.unref();
  } catch (err) {
    log('ring command failed:', err.message);
  }
}

function rateOk(ws, ip) {
  const now = nowMs();
  if (ws.lastRequestAt && now - ws.lastRequestAt < 1500) return false;

  // Behind Funnel without X-Forwarded-For every visitor appears to come from
  // loopback. Do not lump them into one bucket; the per-connection gap and the
  // queue limit still apply.
  const sharedAddress =
    !ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (!sharedAddress) {
    const recent = (requestTimes.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (recent.length >= 6) return false;
    recent.push(now);
    requestTimes.set(ip, recent);
  }

  ws.lastRequestAt = now;
  return true;
}

function cleanMessageText(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return Array.from(cleaned).slice(0, MESSAGE_MAX_CHARS).join('');
}

function loadMessages() {
  try {
    const raw = JSON.parse(fs.readFileSync(MESSAGES_PATH, 'utf8'));
    if (!Array.isArray(raw)) return [];
    const list = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue;
      const name = cleanName(entry.name);
      const text = cleanMessageText(entry.text);
      if (!name || !text) continue;
      const at =
        typeof entry.at === 'string' && !Number.isNaN(Date.parse(entry.at))
          ? entry.at
          : new Date().toISOString();
      const id =
        typeof entry.id === 'string' && /^[a-f0-9]{6,32}$/.test(entry.id)
          ? entry.id
          : crypto.randomBytes(6).toString('hex');
      const ip = typeof entry.ip === 'string' ? entry.ip.slice(0, 64) : '';
      list.push({ id, name, text, at, ip });
    }
    return list.slice(-MAX_MESSAGES);
  } catch {
    return [];
  }
}

function saveMessages() {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(MESSAGES_PATH, JSON.stringify(messages, null, 2) + '\n', { mode: 0o600 });
    try {
      fs.chmodSync(MESSAGES_PATH, 0o600);
    } catch {
      /* best effort */
    }
  } catch (err) {
    log('message save failed:', err.message);
  }
}

function publicMessage(record) {
  return {
    id: record.id,
    name: record.name,
    text: record.text,
    at: record.at,
    ip: record.ip || ''
  };
}

function messageRateOk(ws, ip) {
  const now = nowMs();
  if (ws.lastMessageAt && now - ws.lastMessageAt < 2000) return false;
  const sharedAddress =
    !ip || ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (!sharedAddress) {
    const recent = (messageTimes.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (recent.length >= 10) return false;
    recent.push(now);
    messageTimes.set(ip, recent);
  }
  ws.lastMessageAt = now;
  return true;
}

function normalizeIpKey(value) {
  const ip = String(value || 'unknown').trim().slice(0, 64);
  return ip || 'unknown';
}

function loadCallers() {
  try {
    const raw = JSON.parse(fs.readFileSync(CALLERS_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const result = {};
    for (const [key, value] of Object.entries(raw)) {
      if (typeof key !== 'string' || !key || key.length > 64) continue;
      if (!value || typeof value !== 'object') continue;
      const name = cleanName(value.name || '');
      const rings = clampInt(value.rings, 0, 0, 1000000);
      const blocked = Boolean(value.blocked);
      const callerName = cleanName(value.callerName || '');
      const lastCallAt =
        typeof value.lastCallAt === 'string' && !Number.isNaN(Date.parse(value.lastCallAt))
          ? value.lastCallAt
          : '';
      const names = Array.isArray(value.names)
        ? value.names.map((item) => cleanName(item)).filter(Boolean).slice(0, 20)
        : callerName
          ? [callerName]
          : [];
      if (name || rings || blocked || callerName || lastCallAt || names.length) {
        result[key] = { name, rings, blocked, callerName, names, lastCallAt };
      }
      if (Object.keys(result).length >= MAX_CALLERS) break;
    }
    return result;
  } catch {
    return {};
  }
}

function saveCallers() {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(CALLERS_PATH, JSON.stringify(callers, null, 2) + '\n', { mode: 0o600 });
    try {
      fs.chmodSync(CALLERS_PATH, 0o600);
    } catch {
      /* best effort */
    }
  } catch (err) {
    log('caller save failed:', err.message);
  }
}

function recordRing(ip, providedName) {
  const key = normalizeIpKey(ip);
  const callerName = cleanName(providedName || '');
  const entry =
    callers[key] || { name: '', rings: 0, blocked: false, callerName: '', names: [], lastCallAt: '' };
  entry.rings = Math.min(1000000, (entry.rings || 0) + 1);
  if (callerName) {
    entry.callerName = callerName;
    if (!Array.isArray(entry.names)) entry.names = [];
    entry.names = entry.names.filter((item) => item !== callerName);
    entry.names.unshift(callerName);
    entry.names = entry.names.slice(0, 20);
  }
  entry.lastCallAt = new Date().toISOString();
  callers[key] = entry;
  const keys = Object.keys(callers);
  if (keys.length > MAX_CALLERS) {
    delete callers[keys[0]];
  }
  saveCallers();
  return {
    ip: key,
    customName: entry.name || '',
    rings: entry.rings,
    blocked: Boolean(entry.blocked),
    callerName: entry.callerName || '',
    lastCallAt: entry.lastCallAt || ''
  };
}

function callerInfoFor(ip) {
  const key = normalizeIpKey(ip);
  const entry = callers[key];
  return {
    ip: key,
    customName: entry && entry.name ? entry.name : '',
    rings: entry && entry.rings ? entry.rings : 0,
    blocked: Boolean(entry && entry.blocked),
    callerName: entry && entry.callerName ? entry.callerName : '',
    names: entry && Array.isArray(entry.names) ? entry.names : [],
    lastCallAt: entry && entry.lastCallAt ? entry.lastCallAt : ''
  };
}

function isBlockedIp(ip) {
  const key = normalizeIpKey(ip);
  const entry = callers[key];
  return Boolean(entry && entry.blocked);
}

setInterval(() => {
  const cutoff = nowMs() - 10 * 60 * 1000;
  for (const [ip, times] of requestTimes) {
    const keep = times.filter((t) => t > cutoff);
    if (keep.length) requestTimes.set(ip, keep);
    else requestTimes.delete(ip);
  }
  for (const [ip, times] of messageTimes) {
    const keep = times.filter((t) => t > cutoff);
    if (keep.length) messageTimes.set(ip, keep);
    else messageTimes.delete(ip);
  }
}, 5 * 60 * 1000).unref();

/* ------------------------------------------------------------------ */
/* Call flow                                                          */
/* ------------------------------------------------------------------ */

function maybeRing() {
  if (!isHostOnline() || room || pending) return;

  while (queue.length && queue[0].readyState !== WS_OPEN) queue.shift();
  if (!queue.length) return;

  const visitor = queue.shift();
  const call = recordRing(visitor.clientIp, visitor.name);
  const request = {
    id: crypto.randomBytes(6).toString('hex'),
    visitor,
    startedAt: nowMs(),
    timer: null
  };
  pending = request;

  send(host, {
    type: 'incoming',
    id: request.id,
    name: visitor.name,
    queue: queue.length,
    ip: call.ip,
    rings: call.rings,
    customName: call.customName,
    blocked: call.blocked,
    callerName: call.callerName,
    lastCallAt: call.lastCallAt
  });
  send(visitor, { type: 'ringing' });
  request.timer = later(() => expirePending(request), cfg.requestTimeoutSec * 1000);
  runRingCommand(visitor.name);
  sendSnapshot();
  log(`ringing: ${visitor.name} (${queue.length} more waiting) ip=${visitor.clientIp || 'unknown'}`);
}

function clearPending(reason, notifyHost = true) {
  if (!pending) return;
  const request = pending;
  pending = null;
  clearTimeout(request.timer);
  if (notifyHost && host) {
    send(host, { type: 'incoming-cancelled', id: request.id, reason });
  }
  return request;
}

function requeuePending() {
  if (!pending) return;
  const request = pending;
  pending = null;
  clearTimeout(request.timer);
  if (request.visitor && request.visitor.readyState === WS_OPEN) {
    queue.unshift(request.visitor);
    send(request.visitor, { type: 'queued', position: 1 });
  }
  if (host) {
    send(host, { type: 'incoming-cancelled', id: request.id, reason: 'priority' });
  }
  log(`request bumped for priority caller: ${request.visitor ? request.visitor.name : 'unknown'}`);
}

function expirePending(request) {
  if (pending !== request) return;
  clearPending('expired');
  send(request.visitor, { type: 'timeout' });
  sendSnapshot();
  maybeRing();
}

function startRoom(hostSocket) {
  if (!pending) return;
  const request = pending;
  const visitor = request.visitor;
  const id = request.id;
  clearTimeout(request.timer);
  pending = null;

  if (!visitor || visitor.readyState !== WS_OPEN) {
    sendError(hostSocket, 'caller-left', 'The caller disconnected.');
    sendSnapshot();
    maybeRing();
    return;
  }

  if (room) {
    endRoom('preempted', 'priority', { notifyHost: false, scheduleNext: false });
  }

  room = {
    id,
    host: hostSocket,
    visitor,
    startedAt: nowMs(),
    priority: Boolean(request.priority),
    autoAnswer: Boolean(request.autoAnswer),
    mediaMode: request.mediaMode === 'audio' ? 'audio' : 'video'
  };

  const callMeta = {
    callId: id,
    iceServers: ICE_SERVERS,
    priority: room.priority,
    autoAnswer: room.autoAnswer,
    mediaMode: room.mediaMode
  };
  send(visitor, {
    type: 'call-start',
    role: 'visitor',
    peerName: cfg.ownerName,
    ...callMeta
  });
  send(hostSocket, {
    type: 'call-start',
    role: 'host',
    peerName: visitor.name,
    caller: callerInfoFor(visitor.clientIp),
    ...callMeta
  });

  sendSnapshot();
  log(
    `${room.priority ? 'priority call' : 'call'} started: ${visitor.name} <-> host` +
      (room.priority ? ` (${room.mediaMode}${room.autoAnswer ? ', auto-answered' : ''})` : '')
  );
}

function endRoom(reason, by, { notifyHost = true, scheduleNext = true } = {}) {
  if (!room) return;
  const { host: hostSocket, visitor } = room;
  room = null;

  if (notifyHost) send(hostSocket, { type: 'ended', reason, by });
  send(visitor, { type: 'ended', reason, by });
  sendSnapshot();
  if (scheduleNext) later(maybeRing, 1500);
  log(`call ended: ${reason}${by ? ` by ${by}` : ''}`);
}

/* ------------------------------------------------------------------ */
/* WebSocket protocol                                                 */
/* ------------------------------------------------------------------ */

function handleHello(ws, message) {
  if (message.role === 'host') {
    if (!ws.isHostConsole || !ws.isLocalHost) {
      sendError(ws, 'host-local-only', 'Host console must connect locally on the host machine.');
      later(() => ws.close(4003, 'host local only'), 30);
      return;
    }
    if (!keyMatches(message.key)) {
      send(ws, { type: 'error', code: 'bad-key', message: 'Invalid host key.' });
      later(() => ws.close(4003, 'bad key'), 30);
      return;
    }

    if (host && host !== ws) {
      const old = host;
      host = ws;
      ws.role = 'host';
      send(old, { type: 'replaced' });
      old.close(4000, 'replaced');
    } else {
      host = ws;
      ws.role = 'host';
    }

    send(ws, {
      type: 'host-ready',
      config: publicConfig(),
      publicUrl: cfg.publicUrl,
      available: cfg.acceptingCalls,
      trustedCallers: trustedCallersForHost(),
      messages: messages.map(publicMessage),
      callers: Object.fromEntries(
        Object.entries(callers).map(([ip, entry]) => [
          ip,
          {
            name: entry.name || '',
            rings: entry.rings || 0,
            blocked: Boolean(entry.blocked),
            callerName: entry.callerName || '',
            names: Array.isArray(entry.names) ? entry.names : [],
            lastCallAt: entry.lastCallAt || ''
          }
        ])
      ),
      queue: queue.length,
      busy: Boolean(room)
    });
    sendSnapshot();
    if (pending) {
      send(ws, {
        type: 'incoming',
        id: pending.id,
        name: pending.visitor.name,
        queue: queue.length
      });
    }
    maybeRing();
    log('host console connected');
    return;
  }

  if (message.role === 'visitor') {
    if (ws.isHostConsole) {
      sendError(ws, 'bad-role', 'Visitor connections must use the public Callbox page.');
      ws.close(4002, 'bad role');
      return;
    }
    if (isBlockedIp(ws.clientIp)) {
      sendError(ws, 'blocked', 'This Callbox access has been blocked.');
      later(() => ws.close(4003, 'blocked'), 30);
      return;
    }
    ws.role = 'visitor';
    ws.name = cleanName(message.name) || 'Guest';
    ws.inviteToken = typeof message.inviteToken === 'string' ? message.inviteToken : '';
    const trusted = findTrustedByToken(ws.inviteToken);
    const welcome = {
      type: 'welcome',
      config: publicConfig(),
      snapshot: snapshotFor(ws)
    };
    if (trusted) welcome.trustedName = trusted.name;
    send(ws, welcome);
    sendSnapshot();
    return;
  }

  ws.close(4002, 'bad role');
}

function handleVisitorMessage(ws, message) {
  switch (message.type) {
    case 'request': {
      if (room && room.visitor === ws) return;
      if (pending && pending.visitor === ws) return;
      if (queue.includes(ws)) return;

      const inviteToken =
        (typeof message.inviteToken === 'string' && message.inviteToken) ||
        ws.inviteToken ||
        '';
      const trusted = findTrustedByToken(inviteToken);
      if (inviteToken && !trusted) {
        sendError(ws, 'invite-invalid', 'This Callbox link is no longer active.');
        return;
      }

      if (isBlockedIp(ws.clientIp)) {
        sendError(ws, 'blocked', 'This Callbox access has been blocked.');
        return;
      }

      const name = cleanName(message.name);
      if (!name) {
        sendError(ws, 'name-required', 'Please enter your name.');
        return;
      }

      if (!isHostOnline()) {
        sendError(ws, 'host-offline', 'The host is offline right now.');
        return;
      }

      if (trusted) {
        if (!rateOk(ws, ws.clientIp || 'unknown')) {
          sendError(ws, 'rate-limited', 'Too many requests. Wait a moment and try again.');
          return;
        }
        if (room && pending) {
          sendError(ws, 'busy', 'The host is already handling another priority call.');
          return;
        }
        if (!room && pending && pending.priority) {
          sendError(ws, 'busy', 'The host is already handling another priority call.');
          return;
        }

        ws.name = trusted.name;
        const id = crypto.randomBytes(6).toString('hex');

        if (room) {
          // Busy: ask the host first. Accepting will kick the current caller.
          const request = {
            id,
            visitor: ws,
            startedAt: nowMs(),
            timer: null,
            priority: true,
            autoAnswer: false,
            mediaMode: trusted.mode,
            trustedName: trusted.name
          };
          pending = request;
          const call = recordRing(ws.clientIp, ws.name);
          send(host, {
            type: 'incoming',
            id,
            name: ws.name,
            queue: queue.length,
            priority: true,
            autoAnswer: false,
            busy: true,
            mediaMode: trusted.mode,
            ip: call.ip,
            rings: call.rings,
            customName: call.customName,
            blocked: call.blocked,
            callerName: call.callerName,
            lastCallAt: call.lastCallAt
          });
          send(ws, { type: 'ringing', priority: true });
          request.timer = later(() => expirePending(request), cfg.requestTimeoutSec * 1000);
          runRingCommand(ws.name);
          sendSnapshot();
          log(`priority call waiting for busy host: ${ws.name}`);
          return;
        }

        // Free: bump any normal pending caller back into the queue and
        // auto-answer the trusted call immediately.
        if (pending) requeuePending();
        const request = {
          id,
          visitor: ws,
          startedAt: nowMs(),
          timer: null,
          priority: true,
          autoAnswer: true,
          mediaMode: trusted.mode,
          trustedName: trusted.name
        };
        pending = request;
        recordRing(ws.clientIp, ws.name);
        runRingCommand(ws.name);
        startRoom(host);
        return;
      }

      const hostIdleNow = !room && !pending && queue.length === 0;
      if (!hostIdleNow && queue.length >= cfg.maxQueue) {
        sendError(ws, 'queue-full', 'The waiting list is full. Try again in a few minutes.');
        return;
      }
      if (!rateOk(ws, ws.clientIp || 'unknown')) {
        sendError(ws, 'rate-limited', 'Too many requests. Wait a moment and try again.');
        return;
      }

      ws.name = name;
      queue.push(ws);
      send(ws, { type: 'queued', position: queue.length });
      sendSnapshot();
      log(`request: ${ws.name} (queue ${queue.length}) ip=${ws.clientIp || 'unknown'}`);
      maybeRing();
      return;
    }

    case 'message': {
      if (isBlockedIp(ws.clientIp)) {
        send(ws, {
          type: 'message-error',
          code: 'message-blocked',
          message: 'This Callbox access has been blocked.'
        });
        return;
      }
      const text = cleanMessageText(message.text);
      if (!text) {
        send(ws, {
          type: 'message-error',
          code: 'message-required',
          message: 'Write a short message first.'
        });
        return;
      }
      const name =
        cleanName(message.name) || (ws.name && ws.name !== 'Guest' ? ws.name : '');
      if (!name) {
        send(ws, {
          type: 'message-error',
          code: 'message-name-required',
          message: 'Please enter your name first.'
        });
        return;
      }
      if (!messageRateOk(ws, ws.clientIp || 'unknown')) {
        send(ws, {
          type: 'message-error',
          code: 'message-rate-limited',
          message: 'Too many messages. Wait a moment and try again.'
        });
        return;
      }
      const record = {
        id: crypto.randomBytes(6).toString('hex'),
        name,
        text,
        at: new Date().toISOString(),
        ip: ws.clientIp || ''
      };
      messages.push(record);
      if (messages.length > MAX_MESSAGES) messages = messages.slice(-MAX_MESSAGES);
      saveMessages();
      send(ws, { type: 'message-sent', id: record.id, at: record.at });
      if (host) {
        send(host, {
          type: 'message',
          message: publicMessage(record),
          caller: callerInfoFor(record.ip)
        });
      }
      log(`message received: ${name} ip=${record.ip || 'unknown'}`);
      return;
    }

    case 'cancel': {
      const index = queue.indexOf(ws);
      if (index >= 0) queue.splice(index, 1);
      if (pending && pending.visitor === ws) {
        clearPending('cancelled');
        maybeRing();
      }
      send(ws, { type: 'cancelled' });
      sendSnapshot();
      log(`request cancelled: ${ws.name}`);
      return;
    }

    case 'hangup': {
      if (room && (room.host === ws || room.visitor === ws)) {
        endRoom('hangup', room.host === ws ? 'host' : 'visitor');
      }
      return;
    }

    case 'signal': {
      if (!room || room.visitor !== ws || !message.data || typeof message.data !== 'object') return;
      send(room.host, { type: 'signal', data: message.data });
      return;
    }

    default:
      return;
  }
}

function handleHostMessage(ws, message) {
  switch (message.type) {
    case 'trusted-list': {
      send(ws, { type: 'trusted-list', trustedCallers: trustedCallersForHost() });
      return;
    }

    case 'clear-messages': {
      messages = [];
      saveMessages();
      send(ws, { type: 'messages-cleared' });
      log('messages cleared by host');
      return;
    }

    case 'caller-label': {
      const ip = normalizeIpKey(message.ip);
      const name = cleanName(message.name || '');
      const entry = callers[ip] || { name: '', rings: 0, blocked: false, callerName: '', names: [], lastCallAt: '' };
      entry.name = name;
      callers[ip] = entry;
      saveCallers();
      send(ws, {
        type: 'caller-label-updated',
        ip,
        customName: name,
        rings: entry.rings || 0,
        blocked: Boolean(entry.blocked)
      });
      log(`caller label updated: ip=${ip} name=${name || '(cleared)'}`);
      return;
    }

    case 'caller-block': {
      const ip = normalizeIpKey(message.ip);
      const blocked = Boolean(message.blocked);
      const entry = callers[ip] || { name: '', rings: 0, blocked: false, callerName: '', names: [], lastCallAt: '' };
      entry.blocked = blocked;
      callers[ip] = entry;
      saveCallers();
      send(ws, { type: 'caller-block-updated', ip, blocked });
      if (blocked) {
        for (const client of wss.clients) {
          if (client.role !== 'visitor' || normalizeIpKey(client.clientIp) !== ip) continue;
          const index = queue.indexOf(client);
          if (index >= 0) queue.splice(index, 1);
          if (pending && pending.visitor === client) {
            clearPending('blocked');
          }
          if (room && room.visitor === client) {
            endRoom('blocked', 'host');
          }
          sendError(client, 'blocked', 'This Callbox access has been blocked.');
          try {
            client.close(4003, 'blocked');
          } catch {
            /* ignore */
          }
        }
        sendSnapshot();
        later(maybeRing, 300);
      }
      log(`caller ${blocked ? 'blocked' : 'unblocked'}: ip=${ip}`);
      return;
    }

    case 'trusted-add': {
      const name = cleanName(message.name);
      if (!name) {
        sendError(ws, 'trusted-name', 'Enter a name for the trusted caller.');
        return;
      }
      if (cfg.trustedCallers.length >= 50) {
        sendError(ws, 'trusted-full', 'Too many trusted callers.');
        return;
      }
      const entry = {
        id: crypto.randomBytes(6).toString('hex'),
        name,
        mode: message.mode === 'audio' ? 'audio' : 'video',
        token: crypto.randomBytes(18).toString('base64url')
      };
      cfg.trustedCallers.push(entry);
      saveConfig(cfg);
      send(ws, { type: 'trusted-list', trustedCallers: trustedCallersForHost() });
      log(`trusted caller added: ${entry.name} (${entry.mode})`);
      return;
    }

    case 'trusted-update': {
      const entry = cfg.trustedCallers.find((item) => item.id === message.id);
      if (!entry) return;
      entry.mode = message.mode === 'audio' ? 'audio' : 'video';
      saveConfig(cfg);
      send(ws, { type: 'trusted-list', trustedCallers: trustedCallersForHost() });
      log(`trusted caller updated: ${entry.name} (${entry.mode})`);
      return;
    }

    case 'trusted-remove': {
      const before = cfg.trustedCallers.length;
      cfg.trustedCallers = cfg.trustedCallers.filter((item) => item.id !== message.id);
      if (cfg.trustedCallers.length === before) return;
      saveConfig(cfg);
      send(ws, { type: 'trusted-list', trustedCallers: trustedCallersForHost() });
      log('trusted caller removed');
      return;
    }

    case 'set-available': {
      const available = Boolean(message.available);
      const changed = cfg.acceptingCalls !== available;
      cfg.acceptingCalls = available;
      if (changed) {
        saveConfig(cfg);
        log(available ? 'host is online' : 'host went offline');
      }

      if (!available) {
        if (pending) {
          const request = clearPending('went-offline');
          if (request) send(request.visitor, { type: 'host-offline' });
        }
        for (const visitor of queue.splice(0)) {
          send(visitor, { type: 'host-offline' });
        }
      }

      // Always acknowledge with the authoritative state, even when the value
      // did not change, so a stale client can resync and recover its toggle.
      sendSnapshot();
      if (available) maybeRing();
      return;
    }

    case 'sync-state': {
      send(ws, {
        type: 'host-state',
        online: true,
        available: cfg.acceptingCalls,
        busy: Boolean(room),
        queue: queue.length,
        ringing: Boolean(pending)
      });
      return;
    }

    case 'accept': {
      if (!pending || message.id !== pending.id) {
        sendError(ws, 'no-request', 'That call request is no longer waiting.');
        return;
      }
      startRoom(ws);
      return;
    }

    case 'decline': {
      if (!pending || message.id !== pending.id) return;
      const request = clearPending('declined', false);
      if (request) send(request.visitor, { type: 'declined' });
      send(ws, { type: 'incoming-cancelled', id: message.id, reason: 'declined' });
      sendSnapshot();
      later(maybeRing, 2000);
      log(`request declined: ${request ? request.visitor.name : 'unknown'}`);
      return;
    }

    case 'hangup': {
      if (room && room.host === ws) endRoom('hangup', 'host');
      return;
    }

    case 'signal': {
      if (!room || room.host !== ws || !message.data || typeof message.data !== 'object') return;
      send(room.visitor, { type: 'signal', data: message.data });
      return;
    }

    default:
      return;
  }
}

function handleClose(ws) {
  if (ws.role === 'host' && host === ws) {
    host = null;
    if (room && room.host === ws) endRoom('host-disconnected');
    if (pending) {
      const request = clearPending('host-disconnected', false);
      if (request) send(request.visitor, { type: 'host-offline' });
    }
    for (const visitor of queue.splice(0)) {
      send(visitor, { type: 'host-offline' });
    }
    sendSnapshot();
    log('host console disconnected');
    return;
  }

  if (ws.role === 'visitor') {
    const index = queue.indexOf(ws);
    if (index >= 0) queue.splice(index, 1);

    if (pending && pending.visitor === ws) {
      clearPending('caller-left');
      maybeRing();
    }
    if (room && room.visitor === ws) endRoom('visitor-disconnected');
    sendSnapshot();
  }
}

wss.on('connection', (ws, req) => {
  if (wss.clients.size > 100) {
    ws.close(1013, 'busy');
    return;
  }

  ws.isAlive = true;
  ws.isHostConsole = Boolean(req.callboxHostConsole);
  ws.isLocalHost = isLocalHostname(req.headers.host);
  ws.role = null;
  ws.name = 'Guest';
  ws.lastRequestAt = 0;
  const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
  const forwardedIp = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  ws.clientIp = cfIp || forwardedIp || req.socket.remoteAddress || 'unknown';

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (buffer) => {
    if (buffer.length > MAX_MESSAGE_BYTES) {
      ws.close(1009, 'message too large');
      return;
    }

    let message;
    try {
      message = JSON.parse(buffer.toString('utf8'));
    } catch {
      sendError(ws, 'bad-message', 'Malformed message.');
      return;
    }
    if (!message || typeof message.type !== 'string') return;

    if (!ws.role) {
      if (message.type === 'hello') handleHello(ws, message);
      else ws.close(4002, 'hello required');
      return;
    }

    if (ws.role === 'visitor') handleVisitorMessage(ws, message);
    else if (ws.role === 'host') handleHostMessage(ws, message);
  });

  ws.on('close', () => handleClose(ws));
  ws.on('error', () => {
    /* handled by close */
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      /* ignore */
    }
  }
}, 30000);
heartbeat.unref();

function handleServerError(err, label, port) {
  if (err.code === 'EADDRINUSE') {
    console.error(`Callbox: ${label} port ${port} is already in use.`);
  } else {
    console.error(`Callbox: ${label} error:`, err.message);
  }
  process.exit(1);
}

server.on('error', (err) => handleServerError(err, 'public', cfg.port));
hostServer.on('error', (err) => handleServerError(err, 'host console', cfg.hostConsolePort));

server.listen(cfg.port, cfg.host, () => {
  console.log(`Callbox listening on http://${cfg.host}:${cfg.port}`);
  if (cfg.publicUrl) console.log(`Public page: ${cfg.publicUrl}`);
  console.log(`Config: ${CONFIG_PATH}`);
});

hostServer.listen(cfg.hostConsolePort, '127.0.0.1', () => {
  console.log(`Host console listening on http://127.0.0.1:${cfg.hostConsolePort}`);
  if (process.stdout.isTTY) {
    console.log(`Host console URL: http://127.0.0.1:${cfg.hostConsolePort}/host?key=${cfg.hostKey}`);
  }
});

function shutdown() {
  log('shutting down');
  clearInterval(heartbeat);
  for (const ws of wss.clients) {
    try {
      ws.close(1001, 'server shutting down');
    } catch {
      /* ignore */
    }
  }
  wss.close();
  let openServers = 2;
  const closed = () => {
    openServers -= 1;
    if (openServers <= 0) process.exit(0);
  };
  server.close(closed);
  hostServer.close(closed);
  later(() => process.exit(0), 3000);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
