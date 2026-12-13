// Video integrity test: what a subscriber decodes must be what the publisher sent, also
// when the subscriber's link loses packets.  A publisher Chromium sends a horizontally
// scrolling testsrc2 pattern (fake camera from a y4m file); a receiver Chromium with
// emulated WebRTC packet loss watches it.  The test fails if the receiver's VP8 decoder
// rejects a frame as corrupt (desktop libvpx detects truncated frames that a mobile
// hardware decoder shows as streaks), or if a presented frame's content does not match
// its RTP timestamp (a frame decoded against the wrong reference).
//
// The server must serve tests/meeting-ui (-static) and have a public group "test" with a wildcard user that
// may present, e.g. groups/test.json: {"public": true, "wildcard-user": {"password": {"type": "wildcard"}, "permissions": "present"}}.
// Needs ffmpeg and Chromium.
//
// Run:  BASE_URL=http://127.0.0.1:8500 node tests/video-integrity.mjs
// Env:  BASE_URL (required), GROUP=test, CHROMIUM=/usr/bin/chromium, SECS=40,
//       LOSS=5 (percent, receiver side), LATENCY=60 (ms), SIMULCAST=off|on|auto,
//       DOWN=<bytes/s> to throttle the receiver (makes the server drop temporal layers).

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.env.BASE_URL || '').replace(/\/$/, '');
if (!BASE) {
  console.error('Set BASE_URL, e.g. BASE_URL=http://127.0.0.1:8500');
  process.exit(2);
}
const GROUP_URL = `${BASE}/group/${encodeURIComponent(process.env.GROUP || 'test')}/`;
const SECS = +(process.env.SECS || 40);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const work = mkdtempSync(join(tmpdir(), 'twogether-video-'));
const y4m = join(work, 'scroll.y4m');
// One screen width every 600 frames, so that the 20 s loop of the fake camera is seamless.
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=30',
  '-vf', 'scroll=horizontal=1/600', '-t', '20', '-pix_fmt', 'yuv420p', y4m]);

const browsers = [];
async function launch(name, extra) {
  const p = spawn(process.env.CHROMIUM || '/usr/bin/chromium', ['--headless=new',
    '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--remote-debugging-port=0', `--user-data-dir=${join(work, name)}`, '--no-first-run',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--enable-logging=stderr', '--v=0', ...extra, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const b = { p, log: '' };
  browsers.push(b);
  const ws = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Chromium did not start')), 20000);
    p.stderr.on('data', (d) => {
      b.log += d;
      const m = b.log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
  });
  const browser = connect(ws);
  await browser.opened;
  const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank' });
  const page = connect(`ws://${new URL(ws).host}/devtools/page/${targetId}`);
  await page.opened;
  await page.call('Page.enable');
  return Object.assign(page, { browser: b });
}

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) for (const l of listeners) l(m);
  };
  const call = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const opened = new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('CDP connect failed')); });
  return { call, on: (f) => listeners.push(f), opened };
}

async function ev(page, expression) {
  const r = await page.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
}
async function waitFor(page, expr, label, timeout = 30000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(250)) {
    try { if (await ev(page, expr)) return; } catch {}
  }
  throw new Error(`timed out waiting for ${label}`);
}
async function goto(page, url) {
  const loaded = new Promise((r) => page.on((m) => { if (m.method === 'Page.loadEventFired') r(); }));
  await page.call('Page.navigate', { url });
  await Promise.race([loaded, sleep(10000)]);
}
async function login(page, user, present, settings) {
  await goto(page, GROUP_URL);
  await ev(page, `sessionStorage.setItem('settings', JSON.stringify(${JSON.stringify(settings)})); true`);
  await goto(page, GROUP_URL);
  await waitFor(page, `!!document.querySelector('#loginform') && !document.querySelector('#loginform').closest('[hidden]')`, 'login form');
  await ev(page, `(() => { for (const [s, v] of [['#username', ${JSON.stringify(user)}], ['#password', 'x']]) { const e = document.querySelector(s); e.value = v; e.dispatchEvent(new Event('input', {bubbles: true})); } document.querySelector('${present}').click(); document.querySelector('#connectbutton').click(); return true; })()`);
  await waitFor(page, `document.querySelectorAll('#users .user').length > 0`, `${user} joined`);
}

// Runs in the receiver: for every presented frame, find the horizontal shift of the six
// colour bars (median over rows); between two frames it must move as their RTP
// timestamps say.  Rows that have lost all horizontal detail count as streaks.
const monitor = `(() => {
  const m = window.__mon = { frames: 0, measured: 0, jumps: 0, streaks: 0 };
  const W = 160, H = 120, speed = W / 600; // pixels per frame at 30 fps, leftwards
  const colours = [[255,0,0],[0,255,0],[255,255,0],[0,0,255],[255,0,255],[0,255,255]];
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  let prev = null, hooked = null;
  function check(v, meta) {
    cx.drawImage(v, 0, 0, W, H);
    const d = cx.getImageData(0, 0, W, H).data;
    m.frames++;
    let flat = 0;
    for (let y = 0; y < H; y++) {
      const mn = [255, 255, 255], mx = [0, 0, 0];
      for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) { const p = d[(y*W+x)*4+c]; mn[c] = Math.min(mn[c], p); mx[c] = Math.max(mx[c], p); }
      if (Math.max(mx[0]-mn[0], mx[1]-mn[1], mx[2]-mn[2]) < 48) flat++;
    }
    if (flat > H / 2) m.streaks++;
    const shifts = [];
    for (let y = 6; y < H; y += 12) {
      let best = 1e9, bs = -1;
      for (let sh = 0; sh < W; sh++) {
        let sc = 0;
        for (let x = 0; x < W; x += 2) { const c = colours[Math.floor(x * 6 / W)], i = (y*W + (x+sh) % W)*4; sc += Math.abs(d[i]-c[0]) + Math.abs(d[i+1]-c[1]) + Math.abs(d[i+2]-c[2]); }
        if (sc < best) { best = sc; bs = sh; }
      }
      if (best < 80 * 90) shifts.push(bs); // rows hidden by testsrc2's overlays don't match
    }
    if (shifts.length < 4) return;
    shifts.sort((a, b) => a - b);
    const sh = shifts[shifts.length >> 1], ts = meta.rtpTimestamp;
    m.measured++;
    const dt = prev ? ((ts - prev.ts) | 0) / 3000 : 0;
    // a new stream (another simulcast layer) has another timestamp base
    if (prev && Math.abs(dt) < 90) {
      const err = Math.min(...[-2, -1, 0, 1, 2].map((k) => Math.abs(sh - prev.sh + dt * speed + k * W)));
      if (err > 3) m.jumps++;
    }
    prev = { sh, ts };
  }
  (function hook() {
    const v = document.querySelector('.tile.down.label-camera video');
    if (v && v !== hooked) {
      hooked = v;
      const cb = (now, meta) => { if (v.videoWidth > 0 && meta.rtpTimestamp !== undefined) check(v, meta); v.requestVideoFrameCallback(cb); };
      v.requestVideoFrameCallback(cb);
    }
    setTimeout(hook, 200);
  })();
  return true;
})()`;

let failed = true;
try {
  const pub = await launch('pub', ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`]);
  const rcv = await launch('rcv', []);
  await login(pub, 'video-pub', '#presentboth', { simulcast: process.env.SIMULCAST || 'off' });
  // Applies to peer connections created afterwards.
  await rcv.call('Network.enable');
  await rcv.call('Network.emulateNetworkConditions', {
    offline: false, latency: +(process.env.LATENCY ?? 60), downloadThroughput: +(process.env.DOWN || -1),
    uploadThroughput: -1, packetLoss: +(process.env.LOSS ?? 5), packetQueueLength: 0, packetReordering: false,
  });
  await login(rcv, 'video-rcv', '#presentoff', {});
  await ev(rcv, monitor);
  await waitFor(rcv, `window.__mon.measured > 0`, 'first video frame');
  await sleep(SECS * 1000);
  const m = await ev(rcv, 'window.__mon');
  const corrupt = (rcv.browser.log.match(/Rejecting corrupted VP8 frame|Failed to decode frame/g) || []).length;
  console.log(JSON.stringify({ ...m, corrupt }));
  failed = m.measured < SECS || m.jumps > 0 || m.streaks > 0 || corrupt > 0;
  console.log(failed ? 'FAIL video integrity' : 'ok   video integrity');
} catch (e) {
  console.log(`FAIL video integrity: ${e.message}`);
} finally {
  for (const b of browsers) b.p.kill();
  await sleep(500);
  rmSync(work, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
