#!/usr/bin/env node
'use strict';

/*
 * End-to-end test: boots the real server, opens the visitor page and the host
 * console in two headless Chromium profiles with fake camera/mic, then walks
 * the full request -> ring -> accept -> WebRTC -> hangup flow.
 *
 * Run with: npm test
 * Override the browser with CHROME_PATH=/path/to/chromium.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const puppeteer = require('puppeteer-core');

const APP_DIR = path.join(__dirname, '..');
const PORT = 8200 + Math.floor(Math.random() * 400);
const HOST_CONSOLE_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const HOST_BASE = `http://127.0.0.1:${HOST_CONSOLE_PORT}`;
const HOST_KEY = 'a'.repeat(48);
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'callbox-test-'));
const CONFIG_PATH = path.join(TMP_DIR, 'config.json');
const CONFIG = {
  port: PORT,
  hostConsolePort: HOST_CONSOLE_PORT,
  host: '127.0.0.1',
  siteName: 'Callbox Test',
  ownerName: 'Sam',
  hostKey: HOST_KEY,
  publicUrl: 'https://omarchy.tail1234.ts.net',
  requestTimeoutSec: 30,
  maxQueue: 3,
  ringCommand: ''
};

fs.writeFileSync(CONFIG_PATH, JSON.stringify(CONFIG, null, 2));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChromium() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('No Chromium found. Set CHROME_PATH to a Chromium binary.');
}

function waitForServer(server, output) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start.\n${output()}`)), 10000);
    const check = () => {
      const request = http.get(`${BASE}/healthz`, (response) => {
        response.resume();
        if (response.statusCode === 200) {
          clearTimeout(timer);
          resolve();
        } else {
          setTimeout(check, 150);
        }
      });
      request.on('error', () => setTimeout(check, 150));
      request.setTimeout(1000, () => request.destroy());
    };
    server.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with code ${code}.\n${output()}`));
    });
    check();
  });
}

async function main() {
  const server = spawn(process.execPath, [path.join(APP_DIR, 'server.js')], {
    env: {
      ...process.env,
      CALLBOX_CONFIG: CONFIG_PATH,
      CALLBOX_STUN: 'none',
      CALLBOX_RING_CMD: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let serverLog = '';
  server.stdout.on('data', (chunk) => {
    serverLog += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    serverLog += chunk.toString();
  });

  let browser;
  try {
    await waitForServer(server, () => serverLog);

    // The initial HTML must already carry the configured owner name instead of
    // flashing the generic "the host" placeholder before WebSocket connects.
    const initialHtml = await new Promise((resolve, reject) => {
      http
        .get(`${BASE}/`, (response) => {
          let body = '';
          response.on('data', (chunk) => {
            body += chunk;
          });
          response.on('end', () => resolve(body));
        })
        .on('error', reject);
    });
    assert.match(
      initialHtml,
      /<span id="ownerName">Sam<\/span>/,
      'initial visitor HTML contains the configured owner name'
    );
    assert.ok(
      !initialHtml.includes('{{OWNER_NAME}}') && !initialHtml.includes('{{SITE_NAME}}'),
      'initial visitor HTML has all config placeholders replaced'
    );

    browser = await puppeteer.launch({
      executablePath: findChromium(),
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
        '--window-size=1280,800',
        '--lang=en-US'
      ]
    });

    const hostContext = await browser.createBrowserContext();
    const visitorContext = await browser.createBrowserContext();

    const hostPage = await hostContext.newPage();
    await hostPage.setViewport({ width: 1280, height: 800 });
    hostPage.on('console', (msg) => {
      if (msg.type() === 'error') console.log('[host console]', msg.text());
    });
    hostPage.on('response', (response) => {
      if (response.status() >= 400) console.log('[host http]', response.status(), response.url());
    });

    await hostPage.goto(`${HOST_BASE}/host?key=${HOST_KEY}`, { waitUntil: 'networkidle0' });
    await hostPage.waitForFunction(
      () => window.__callbox?.host?.rpc?.connected === true,
      { timeout: 10000 }
    );
    await hostPage.waitForFunction(
      () => document.querySelector('#hostStatus')?.textContent.includes('Waiting'),
      { timeout: 10000 }
    );
    console.log('host console ready');
    fs.writeFileSync(path.join(TMP_DIR, 'host-idle.png'), await hostPage.screenshot());

    // Exercise the camera picker with the fake device.
    await hostPage.click('#detectDevicesBtn');
    await hostPage
      .waitForFunction(
        () => document.querySelectorAll('#cameraSelect option').length >= 2,
        { timeout: 10000 }
      )
      .catch(() => {});
    const cameraOptions = await hostPage.$$eval('#cameraSelect option', (options) =>
      options.map((option) => ({ value: option.value, text: option.textContent }))
    );
    if (cameraOptions.length > 1) {
      await hostPage.select('#cameraSelect', cameraOptions[1].value);
      console.log(`camera selected: ${cameraOptions[1].text}`);
    }

    const visitorPage = await visitorContext.newPage();
    await visitorPage.setViewport({ width: 1280, height: 800 });
    visitorPage.on('console', (msg) => {
      if (msg.type() === 'error') console.log('[visitor console]', msg.text());
    });
    visitorPage.on('response', (response) => {
      if (response.status() >= 400) console.log('[visitor http]', response.status(), response.url());
    });

    await visitorPage.goto(`${BASE}/`, { waitUntil: 'networkidle0' });
    await visitorPage.waitForFunction(
      () => document.querySelector('#requestBtn') && !document.querySelector('#requestBtn').disabled,
      { timeout: 10000 }
    );
    fs.writeFileSync(path.join(TMP_DIR, 'visitor-lobby.png'), await visitorPage.screenshot());

    // The name is mandatory in both the UI and the server.
    const nameLabel = await visitorPage.$eval('label[for="nameInput"]', (el) =>
      el.textContent.trim()
    );
    assert.ok(!/optional/i.test(nameLabel), `name label is not optional (got: ${nameLabel})`);
    assert.equal(
      await visitorPage.$eval('#nameInput', (el) => el.required),
      true,
      'name input is required'
    );
    await visitorPage.click('#requestBtn');
    await sleep(250);
    assert.equal(
      await visitorPage.$eval('#waitingView', (el) => el.hidden),
      true,
      'an empty name does not start a request'
    );
    const emptyNameHint = await visitorPage.$eval('#lobbyHint', (el) => el.textContent);
    assert.match(emptyNameHint, /enter your name/i, 'empty name shows a validation hint');
    assert.equal(
      await visitorPage.$eval('#nameInput', (el) => el.getAttribute('aria-invalid')),
      'true',
      'empty name marks the input invalid'
    );

    await visitorPage.type('#nameInput', 'Alice');
    await visitorPage.click('#requestBtn');
    await visitorPage.waitForFunction(
      () => !document.querySelector('#waitingView').hidden,
      { timeout: 15000 }
    );
    console.log('call requested');

    await hostPage.waitForFunction(
      () => !document.querySelector('#incomingModal').hidden,
      { timeout: 15000 }
    );
    fs.writeFileSync(path.join(TMP_DIR, 'host-incoming.png'), await hostPage.screenshot());
    fs.writeFileSync(path.join(TMP_DIR, 'visitor-waiting.png'), await visitorPage.screenshot());
    assert.equal(
      await hostPage.$eval('#callerName', (el) => el.textContent.trim()),
      'Alice',
      'host sees the caller name'
    );
    await hostPage.click('#acceptBtn');
    console.log('call accepted');

    await hostPage.waitForFunction(
      () => !document.querySelector('#hostCallView').hidden,
      { timeout: 10000 }
    );
    await visitorPage.waitForFunction(
      () => !document.querySelector('#callView').hidden,
      { timeout: 10000 }
    );

    await hostPage.waitForFunction(
      () => window.__callbox?.host?.peer?.pc.connectionState === 'connected',
      { timeout: 25000 }
    );
    await visitorPage.waitForFunction(
      () => window.__callbox?.visitor?.peer?.pc.connectionState === 'connected',
      { timeout: 25000 }
    );
    console.log('peer connection established');

    await hostPage.waitForFunction(
      () => document.querySelector('#hostRemoteVideo')?.videoWidth > 0,
      { timeout: 20000 }
    );
    await visitorPage.waitForFunction(
      () => document.querySelector('#remoteVideo')?.videoWidth > 0,
      { timeout: 20000 }
    );
    console.log('remote video frames arriving both ways');

    assert.equal(
      await hostPage.$eval('#hostPlayTap', (el) => el.hidden),
      true,
      'host sound prompt is hidden while playing'
    );
    assert.equal(
      await visitorPage.$eval('#playTap', (el) => el.hidden),
      true,
      'visitor sound prompt is hidden while playing'
    );

    await sleep(1600);
    const hostTimer = await hostPage.$eval('#hostCallTimer', (el) => el.textContent);
    const visitorTimer = await visitorPage.$eval('#callTimer', (el) => el.textContent);
    assert.match(hostTimer, /^00:0[1-9]$/, 'host call timer is running');
    assert.match(visitorTimer, /^00:0[1-9]$/, 'visitor call timer is running');

    fs.writeFileSync(path.join(TMP_DIR, 'host.png'), await hostPage.screenshot());
    fs.writeFileSync(path.join(TMP_DIR, 'visitor.png'), await visitorPage.screenshot());

    // A visitor arriving during a call sees that the host is busy.
    const observerContext = await browser.createBrowserContext();
    const observerPage = await observerContext.newPage();
    await observerPage.setViewport({ width: 390, height: 844 });
    await observerPage.goto(`${BASE}/`, { waitUntil: 'networkidle0' });
    await observerPage.waitForFunction(
      () => document.querySelector('#hostStatus')?.textContent.includes('On a call'),
      { timeout: 10000 }
    );
    assert.equal(
      await observerPage.$eval('#hostDot', (el) => el.classList.contains('busy')),
      true,
      'busy status uses the busy dot'
    );
    assert.equal(
      await observerPage.$eval('#hostStatus', (el) => el.textContent.trim()),
      'On a call',
      'visitor sees On a call while the host is busy'
    );
    assert.match(
      await observerPage.$eval('#requestBtn', (el) => el.textContent),
      /Join the waiting list/,
      'busy lobby offers the waiting list'
    );
    await observerContext.close();

    await hostPage.click('#hostHangupBtn');
    await hostPage.waitForFunction(
      () => document.querySelector('#hostCallView').hidden,
      { timeout: 10000 }
    );
    await visitorPage.waitForFunction(
      () => document.querySelector('#callView').hidden,
      { timeout: 10000 }
    );
    assert.ok(
      await visitorPage.$eval('#lobbyView', (el) => !el.hidden),
      'visitor returns to the lobby after hangup'
    );
    console.log('hangup returns both sides to idle');

    // Second request, declined by the host.
    await visitorPage.waitForFunction(
      () => !document.querySelector('#requestBtn').disabled,
      { timeout: 10000 }
    );
    await visitorPage.click('#requestBtn');
    await hostPage.waitForFunction(
      () => !document.querySelector('#incomingModal').hidden,
      { timeout: 15000 }
    );
    await hostPage.click('#declineBtn');
    await visitorPage.waitForFunction(
      () =>
        document.querySelector('#callView').hidden &&
        !document.querySelector('#lobbyView').hidden,
      { timeout: 10000 }
    );
    const lobbyHint = await visitorPage.$eval('#lobbyHint', (el) => el.textContent);
    assert.ok(
      /cannot take the call|declin/i.test(lobbyHint),
      `visitor sees a decline notice (got: ${lobbyHint})`
    );
    console.log('decline path works');

    // The host can go offline and come back online from the console.
    assert.equal(
      await hostPage.$eval('#onlineToggle', (el) => el.getAttribute('aria-checked')),
      'true',
      'host starts online'
    );
    await hostPage.click('#onlineToggle');
    await hostPage.waitForFunction(
      () => document.querySelector('#onlineToggle')?.getAttribute('aria-checked') === 'false',
      { timeout: 10000 }
    );
    await visitorPage.waitForFunction(
      () => document.querySelector('#hostStatus')?.textContent.trim() === 'Offline',
      { timeout: 10000 }
    );
    assert.equal(
      await visitorPage.$eval('#requestBtn', (el) => el.textContent.trim()),
      'Host is offline',
      'visitor cannot request a call while the host is toggled offline'
    );
    assert.match(
      await hostPage.$eval('#hostStatus', (el) => el.textContent),
      /Offline/,
      'host console shows offline status'
    );
    assert.equal(
      await hostPage.$eval('#idleTitle', (el) => el.textContent.trim()),
      "You're offline",
      'host idle view reflects offline state'
    );

    // A stale client that thinks it is online sends another "offline" update:
    // the server must still acknowledge with authoritative state and recover.
    await hostPage.evaluate(() => {
      window.__callbox.host.available = true;
    });
    await hostPage.click('#onlineToggle');
    await hostPage.waitForFunction(
      () =>
        document.querySelector('#onlineToggle')?.disabled === false &&
        document.querySelector('#onlineToggle')?.getAttribute('aria-checked') === 'false',
      { timeout: 10000 }
    );

    // Server-side enforcement: a raw request is refused while offline.
    await visitorPage.evaluate(() => {
      window.__callbox.visitor.rpc.send({ type: 'request', name: 'Alice' });
    });
    await visitorPage.waitForFunction(
      () => /offline/i.test(document.querySelector('#lobbyHint')?.textContent || ''),
      { timeout: 10000 }
    );

    await hostPage.click('#onlineToggle');
    await hostPage.waitForFunction(
      () => document.querySelector('#onlineToggle')?.getAttribute('aria-checked') === 'true',
      { timeout: 10000 }
    );
    await visitorPage.waitForFunction(
      () => document.querySelector('#hostStatus')?.textContent.trim() === 'Available now',
      { timeout: 10000 }
    );
    await visitorPage.waitForFunction(
      () => !document.querySelector('#requestBtn')?.disabled,
      { timeout: 10000 }
    );
    console.log('host online toggle works');

    // Server-side mandatory name check.
    await visitorPage.evaluate(() => {
      window.__callbox.visitor.rpc.send({ type: 'request', name: '   ' });
    });
    await visitorPage.waitForFunction(
      () => /enter your name/i.test(document.querySelector('#lobbyHint')?.textContent || ''),
      { timeout: 10000 }
    );
    assert.equal(
      await visitorPage.$eval('#nameInput', (el) => el.getAttribute('aria-invalid')),
      'true',
      'server rejection marks the name input invalid'
    );

    // Trusted callers: add an audio-only caller and a video caller.
    await hostPage.type('#trustedName', 'Mom');
    await hostPage.select('#trustedMode', 'audio');
    await hostPage.click('#trustedAddBtn');
    await hostPage.waitForFunction(
      () => window.__callbox?.host?.trustedCallers?.length === 1,
      { timeout: 10000 }
    );
    await hostPage.type('#trustedName', 'Dad');
    await hostPage.select('#trustedMode', 'video');
    await hostPage.click('#trustedAddBtn');
    await hostPage.waitForFunction(
      () => window.__callbox?.host?.trustedCallers?.length === 2,
      { timeout: 10000 }
    );
    const trusted = await hostPage.evaluate(() =>
      window.__callbox.host.trustedCallers.map((caller) => ({
        name: caller.name,
        mode: caller.mode,
        token: caller.token,
        url: caller.url
      }))
    );
    const mom = trusted.find((caller) => caller.name === 'Mom');
    const dad = trusted.find((caller) => caller.name === 'Dad');
    assert.ok(mom && dad, 'trusted callers were created');
    assert.equal(mom.mode, 'audio', 'Mom is audio-only');
    assert.equal(dad.mode, 'video', 'Dad is video + audio');
    assert.equal(
      mom.url,
      `https://omarchy.tail1234.ts.net/p/${mom.token}`,
      'trusted link points to the Callbox root /p path'
    );
    console.log('trusted callers added');

    // Mom's trusted link auto-answers audio-only while the host is idle.
    const momContext = await browser.createBrowserContext();
    const momPage = await momContext.newPage();
    await momPage.setViewport({ width: 390, height: 844 });
    await momPage.goto(`${BASE}/p/${mom.token}`, { waitUntil: 'networkidle0' });
    await momPage.waitForFunction(
      () =>
        window.__callbox?.visitor?.rpc?.connected === true &&
        document.querySelector('#nameInput')?.value === 'Mom' &&
        !document.querySelector('#requestBtn')?.disabled,
      { timeout: 10000 }
    );
    await momPage.click('#requestBtn');
    await hostPage.waitForFunction(
      () =>
        window.__callbox?.host?.inCall === true &&
        window.__callbox.host.peer?.pc.connectionState === 'connected',
      { timeout: 25000 }
    );
    await momPage.waitForFunction(
      () =>
        window.__callbox?.visitor?.inCall === true &&
        window.__callbox.visitor.peer?.pc.connectionState === 'connected',
      { timeout: 25000 }
    );
    await hostPage.waitForFunction(
      () => Boolean(window.__callbox?.host?.media?.stream),
      { timeout: 10000 }
    );
    assert.equal(
      await hostPage.$eval('#incomingModal', (el) => el.hidden),
      true,
      'trusted idle call auto-answers without an accept prompt'
    );
    assert.match(
      await hostPage.$eval('#hostCallPeer', (el) => el.textContent),
      /Mom/,
      'host shows the trusted caller label'
    );
    const momHostMedia = await hostPage.evaluate(() => ({
      hasAudio: window.__callbox.host.media.hasAudio,
      hasVideo: window.__callbox.host.media.hasVideo
    }));
    assert.equal(momHostMedia.hasAudio, true, 'audio-only auto-answer uses the mic');
    assert.equal(momHostMedia.hasVideo, false, 'audio-only auto-answer keeps the camera off');
    await momPage.waitForFunction(
      () =>
        !document.querySelector('#remoteFallback')?.hidden &&
        /Camera off/.test(document.querySelector('#remoteFallback')?.textContent || ''),
      { timeout: 10000 }
    );
    console.log('trusted caller auto-answered audio-only');

    // Dad's trusted link rings the busy host with an accept prompt; accepting kicks Mom.
    const dadContext = await browser.createBrowserContext();
    const dadPage = await dadContext.newPage();
    await dadPage.setViewport({ width: 390, height: 844 });
    await dadPage.goto(`${BASE}/p/${dad.token}`, { waitUntil: 'networkidle0' });
    await dadPage.waitForFunction(
      () =>
        window.__callbox?.visitor?.rpc?.connected === true &&
        document.querySelector('#nameInput')?.value === 'Dad' &&
        !document.querySelector('#requestBtn')?.disabled,
      { timeout: 10000 }
    );
    await dadPage.click('#requestBtn');
    await hostPage.waitForFunction(
      () => !document.querySelector('#incomingModal').hidden,
      { timeout: 15000 }
    );
    assert.match(
      await hostPage.$eval('#incomingEyebrow', (el) => el.textContent),
      /Priority caller/,
      'busy trusted caller is marked as priority'
    );
    assert.match(
      await hostPage.$eval('#acceptBtn', (el) => el.textContent),
      /Accept & end call/,
      'busy trusted prompt offers to end the current call'
    );
    assert.match(
      await hostPage.$eval('#incomingMeta', (el) => el.textContent),
      /end the current call/i,
      'busy trusted prompt explains that accepting ends the current call'
    );
    await dadPage.waitForFunction(
      () =>
        !document.querySelector('#waitingView')?.hidden &&
        /Priority call/.test(document.querySelector('#waitingTitle')?.textContent || ''),
      { timeout: 10000 }
    );
    assert.equal(
      await momPage.$eval('#callView', (el) => !el.hidden),
      true,
      'the current caller stays connected until the host accepts'
    );
    await hostPage.click('#acceptBtn');
    await hostPage.waitForFunction(
      () =>
        /Dad/.test(document.querySelector('#hostCallPeer')?.textContent || '') &&
        window.__callbox?.host?.inCall === true &&
        window.__callbox.host.peer?.pc.connectionState === 'connected',
      { timeout: 25000 }
    );
    await dadPage.waitForFunction(
      () =>
        window.__callbox?.visitor?.inCall === true &&
        window.__callbox.visitor.peer?.pc.connectionState === 'connected',
      { timeout: 25000 }
    );
    await momPage.waitForFunction(
      () =>
        document.querySelector('#callView')?.hidden &&
        !document.querySelector('#lobbyView')?.hidden &&
        /priority caller/i.test(document.querySelector('#lobbyHint')?.textContent || ''),
      { timeout: 15000 }
    );
    await hostPage.waitForFunction(
      () => window.__callbox?.host?.media?.stream && window.__callbox.host.media.hasVideo === true,
      { timeout: 10000 }
    );
    console.log('trusted caller prompted and kicked the current caller');

    await hostPage.click('#hostHangupBtn');
    await hostPage.waitForFunction(
      () => document.querySelector('#hostCallView').hidden,
      { timeout: 10000 }
    );
    await dadPage.waitForFunction(
      () => document.querySelector('#callView').hidden && !document.querySelector('#lobbyView').hidden,
      { timeout: 10000 }
    );
    await dadPage.waitForFunction(
      () => !document.querySelector('#requestBtn')?.disabled,
      { timeout: 10000 }
    );
    await sleep(1700);

    // Dad calls again while idle: video auto-answer with no accept prompt.
    await dadPage.click('#requestBtn');
    await hostPage.waitForFunction(
      () =>
        window.__callbox?.host?.inCall === true &&
        /Dad/.test(document.querySelector('#hostCallPeer')?.textContent || '') &&
        window.__callbox.host.peer?.pc.connectionState === 'connected',
      { timeout: 25000 }
    );
    await hostPage.waitForFunction(
      () => window.__callbox?.host?.media?.stream && window.__callbox.host.media.hasVideo === true,
      { timeout: 10000 }
    );
    assert.equal(
      await hostPage.$eval('#incomingModal', (el) => el.hidden),
      true,
      'trusted video call auto-answers without an accept prompt'
    );
    console.log('trusted caller auto-answered video');

    await hostPage.click('#hostHangupBtn');
    await hostPage.waitForFunction(
      () => document.querySelector('#hostCallView').hidden,
      { timeout: 10000 }
    );
    await dadPage.waitForFunction(
      () => document.querySelector('#callView').hidden,
      { timeout: 10000 }
    );
    await momContext.close();
    await dadContext.close();

    await visitorPage.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await sleep(300);
    const mobileStatus = await visitorPage.evaluate(() => {
      const pill = document.querySelector('.lobby-status');
      const status = pill.querySelector('.host-status');
      const style = getComputedStyle(pill);
      const rect = pill.getBoundingClientRect();
      return {
        display: style.display,
        width: rect.width,
        height: rect.height,
        text: status.textContent.trim(),
        headerStatusDisplay: getComputedStyle(
          document.querySelector('.header-tools .brand-status')
        ).display
      };
    });
    assert.notEqual(mobileStatus.display, 'none', 'mobile shows host availability status');
    assert.ok(
      mobileStatus.width > 0 && mobileStatus.height > 0,
      'mobile availability pill has a visible box'
    );
    assert.match(mobileStatus.text, /Available now/, 'mobile shows Available now');
    assert.equal(
      mobileStatus.headerStatusDisplay,
      'none',
      'mobile header leaves availability status to the lobby card'
    );
    fs.writeFileSync(
      path.join(TMP_DIR, 'visitor-mobile.png'),
      await visitorPage.screenshot()
    );

    // Unauthorized host URL is refused before the page is served.
    const probe = await visitorContext.newPage();
    const response = await probe.goto(`${HOST_BASE}/host?key=${'b'.repeat(48)}`, {
      waitUntil: 'domcontentloaded'
    });
    assert.equal(response.status(), 403, 'bad host key is rejected');
    await probe.close();

    // The public listener never serves the host console, even with the key.
    const publicHostStatus = await new Promise((resolve, reject) => {
      const request = http.get(
        `${BASE}/host?key=${HOST_KEY}`,
        { headers: { Host: 'call.swab.party' } },
        (upstream) => {
          upstream.resume();
          resolve(upstream.statusCode);
        }
      );
      request.on('error', reject);
    });
    assert.equal(publicHostStatus, 403, 'public listener refuses host console requests');

    const healthCors = await new Promise((resolve, reject) => {
      const request = http.get(
        `${BASE}/healthz`,
        { headers: { Origin: 'https://swab.party' } },
        (upstream) => {
          resolve(upstream.headers['access-control-allow-origin']);
          upstream.resume();
        }
      );
      request.on('error', reject);
    });
    assert.equal(healthCors, 'https://swab.party', 'health endpoint allows the portfolio origin');

    const foreignCors = await new Promise((resolve, reject) => {
      const request = http.get(
        `${BASE}/healthz`,
        { headers: { Origin: 'https://evil.example' } },
        (upstream) => {
          resolve(upstream.headers['access-control-allow-origin']);
          upstream.resume();
        }
      );
      request.on('error', reject);
    });
    assert.equal(foreignCors, undefined, 'health endpoint denies unknown origins');

    // The host console displays the public Callbox root URL.
    await hostPage.waitForFunction(
      () => document.querySelector('#publicUrl')?.textContent.trim() === 'https://omarchy.tail1234.ts.net/',
      { timeout: 5000 }
    );

    // Portfolio origins can subscribe to live host-state snapshots over WS.
    const observer = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, {
      origin: 'https://swab.party'
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('observer welcome timeout')), 5000);
      observer.on('open', () => {
        observer.send(JSON.stringify({ type: 'hello', role: 'visitor', name: 'Status probe' }));
      });
      observer.on('message', (data) => {
        const message = JSON.parse(data.toString());
        if (message.type === 'welcome') {
          clearTimeout(timer);
          assert.equal(typeof message.snapshot.hostOnline, 'boolean');
          resolve();
        }
      });
      observer.on('error', reject);
    });
    const waitForHostState = (expected) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`hostOnline=${expected} snapshot timeout`)),
          5000
        );
        const handler = (data) => {
          const message = JSON.parse(data.toString());
          if (message.type === 'snapshot' && message.hostOnline === expected) {
            clearTimeout(timer);
            observer.off('message', handler);
            resolve();
          }
        };
        observer.on('message', handler);
      });

    const offlineSnapshot = waitForHostState(false);
    await hostPage.click('#onlineToggle');
    await offlineSnapshot;
    const onlineSnapshot = waitForHostState(true);
    await hostPage.click('#onlineToggle');
    await onlineSnapshot;
    observer.close();

    // Removed or unknown trusted links return the branded 404 page, and a
    // preloaded page with an inactive token is refused.
    const expiredProbe = await visitorContext.newPage();
    const expiredResponse = await expiredProbe.goto(
      `${BASE}/p/removed-token-placeholder`,
      { waitUntil: 'domcontentloaded' }
    );
    assert.equal(expiredResponse.status(), 404, 'unknown trusted link returns 404');
    assert.match(
      await expiredProbe.$eval('body', (el) => el.innerText),
      /isn't active/i,
      'expired trusted link shows the inactive-link page'
    );
    await expiredProbe.close();

    const invalidInvite = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { origin: 'https://swab.party' });
      const timer = setTimeout(() => reject(new Error('invalid invite timeout')), 5000);
      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'hello',
            role: 'visitor',
            name: 'Expired link',
            inviteToken: 'removed-token-placeholder'
          })
        );
        ws.send(JSON.stringify({ type: 'request', name: 'Expired link' }));
      });
      ws.on('message', (data) => {
        const message = JSON.parse(data.toString());
        if (message.type === 'error' && message.code === 'invite-invalid') {
          clearTimeout(timer);
          ws.close();
          resolve(message.code);
        }
      });
      ws.on('error', reject);
    });
    assert.equal(invalidInvite, 'invite-invalid', 'inactive token is rejected at request time');

    // Malformed Callbox links (missing /p/) also return the branded 404 page.
    for (const malformedPath of ['/not-a-valid-callbox-link', '/p/']) {
      const malformedProbe = await visitorContext.newPage();
      const malformedResponse = await malformedProbe.goto(`${BASE}${malformedPath}`, {
        waitUntil: 'domcontentloaded'
      });
      assert.equal(malformedResponse.status(), 404, `${malformedPath} returns 404`);
      assert.match(
        await malformedProbe.$eval('body', (el) => el.innerText),
        /isn't active/i,
        `${malformedPath} shows the branded 404 page`
      );
      await malformedProbe.close();
    }

    // Legacy /callbox paths redirect to the root paths.
    const legacyRedirects = await new Promise((resolve, reject) => {
      const results = [];
      const check = (path) =>
        new Promise((res, rej) => {
          const request = http.get(`${BASE}${path}`, (upstream) => {
            upstream.resume();
            res({ status: upstream.statusCode, location: upstream.headers.location });
          });
          request.on('error', rej);
        });
      Promise.all([check('/callbox/'), check('/callbox/p/example-token?x=1')])
        .then((items) => resolve(items))
        .catch(reject);
    });
    assert.deepEqual(
      legacyRedirects.map((item) => item.status),
      [308, 308],
      'legacy /callbox paths use permanent redirects'
    );
    assert.equal(legacyRedirects[0].location, '/');
    assert.equal(legacyRedirects[1].location, '/p/example-token?x=1');

    console.log('\nE2E PASS');
    console.log(`screenshots: ${TMP_DIR}/host.png, ${TMP_DIR}/visitor.png`);
  } catch (error) {
    console.error('\nE2E FAIL');
    console.error(error);
    console.error('\n--- server log ---');
    console.error(serverLog);
    process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    server.kill('SIGTERM');
    await sleep(400);
    if (process.exitCode || process.env.CALLBOX_KEEP_ARTIFACTS) {
      console.log(`artifacts kept in ${TMP_DIR}`);
    } else {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
