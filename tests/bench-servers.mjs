// Server resource benchmark: CPU and memory of twogether vs the reference Galène
// under the same load.  The load is real WebRTC: one headless Chromium with one
// browser context per participant; every participant joins group "test" as a
// wildcard user, publishes the fake camera (640x480) and microphone, and
// receives everyone else.  Results feed docs/performance.md.
//
// For every server, scenario (number of participants) and repeat it starts a
// fresh server process with fresh copies of the group and data files, then:
//   - RSS right after the HTTP port is listening, and 10 s later;
//   - with participants: joins them, waits until every participant decodes
//     advancing video from every other one (getStats framesDecoded), warms up;
//   - measures for WINDOW seconds: server CPU from /proc/<pid>/stat
//     (utime+stime delta, % of one core, also split into user and system),
//     VmRSS/RssAnon/RssFile/RssShmem and Threads from /proc/<pid>/status every
//     second, VmHWM and AnonHugePages (smaps_rollup) at the end; per-receiver
//     inbound video bitrate/fps (getStats) to check that both servers forwarded
//     comparable media; host, Chromium and other load to judge contention.
// Servers alternate (twogether, galene, twogether, ...); only one runs at a time.
// No npm dependencies (Node >= 22: built-in WebSocket).  Linux only (/proc).
//
// Run:
//   TWOGETHER_BIN=target/release/twogether GALENE_BIN=/path/to/galene \
//     node tests/bench-servers.mjs
// Env:  TWOGETHER_BIN, GALENE_BIN, or any <NAME>_BIN (those named in SERVERS), SERVERS=twogether,galene (order),
//       SCENARIOS=0,2,4,6 (participants; 0 = idle), REPEATS=3, WARMUP=15,
//       WINDOW=60 (seconds), SIMULCAST=off|on|auto and SEND=normal|low|lowest|
//       unlimited (client settings; SEND caps the video bitrate: 700, 300, 150 kbps),
//       PORT=8600 (runs use PORT..PORT+19), WEB=<repo>/tests/meeting-ui (-static for both),
//       SERVER_CPUS=0-3, BROWSER_CPUS=4-15 (taskset CPU lists, chosen for a
//       hybrid CPU whose 0-7 are performance cores; empty = no pinning), CHROMIUM=/usr/bin/chromium, OUT=bench-results (directory for
//       the JSON results and server logs), LABEL=<name for the results file>,
//       PERF=1 (also user-space cycles/instructions per forwarded packet, via perf stat),
//       SERVER_ENV="K=V ..." extra environment for the servers (side experiments
//       only, e.g. GODEBUG=disablethp=1; empty for the comparison).
// Server command line (identical for both):
//   <bin> -insecure -http 127.0.0.1:<port> -turn "" -static <WEB>
//         -groups <run>/groups -data <run>/data -recordings <run>/recordings
// started with a minimal environment (PATH, HOME): no GOGC/GODEBUG/RUST_LOG.

import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, openSync, closeSync } from 'node:fs';
import { cpus, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const env = process.env;
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Every <NAME>_BIN in the environment is a server named <name>, e.g. to compare builds.
const BINS = Object.fromEntries(Object.entries(env).filter(([k, v]) => k.endsWith('_BIN') && v).map(([k, v]) => [k.slice(0, -4).toLowerCase(), v]));
const SERVERS = (env.SERVERS || 'twogether,galene').split(',');
for (const s of SERVERS) if (!BINS[s]) { console.error(`Set ${s.toUpperCase()}_BIN`); process.exit(2); }
const SCENARIOS = (env.SCENARIOS || '0,2,4,6').split(',').map(Number);
const REPEATS = +(env.REPEATS || 3);
const WARMUP = +(env.WARMUP || 15);
const WINDOW = +(env.WINDOW || 60);
const IDLE_WAIT = 10;
const SIMULCAST = env.SIMULCAST || 'off';
const SEND = env.SEND || 'normal';
const PORT0 = +(env.PORT || 8600);
const WEB = resolve(env.WEB || join(REPO, 'tests', 'meeting-ui'));
const SERVER_CPUS = env.SERVER_CPUS ?? '0-3';
const BROWSER_CPUS = env.BROWSER_CPUS ?? '4-15';
const CHROMIUM = env.CHROMIUM || '/usr/bin/chromium';
const OUT = resolve(env.OUT || 'bench-results');
const SERVER_ENV = Object.fromEntries((env.SERVER_ENV || '').split(/\s+/).filter(Boolean).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
const LABEL = env.LABEL || `bench-${SIMULCAST}-${SEND}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const TICK = 100; // USER_HZ (getconf CLK_TCK) is 100 on Linux
// PERF=1: also count the server's user-space cycles and instructions over the window with
// `perf stat` (works at perf_event_paranoid 2 for one's own processes). Unlike CPU %, these
// don't depend on the clock speed, so runs at different times compare per forwarded packet.
const PERF = env.PERF === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The group of tests/ui-e2e.mjs (bob's bcrypt password is "1234"), and its data/config.json.
const GROUP_JSON = '{"displayName":"Test group","description":"End-to-end test group","public":true,"allow-recording":true,"users":{"bob":{"password":{"type":"bcrypt","key":"$2a$08$Mqm9yO6P6yfObaiyyKmXBOsW1XE7KmICTwulDO84jR0GO0n013lUi"},"permissions":"op"}},"wildcard-user":{"password":{"type":"wildcard"},"permissions":"present"}}\n';
const CONFIG_JSON = '{"users": {"admin": {"password": "adminpw", "permissions": "admin"}}, "writableGroups": true}\n';

// ---------- /proc ----------

const read = (p) => readFileSync(p, 'utf8');
function procStat(pid) {
  const s = read(`/proc/${pid}/stat`);
  const f = s.slice(s.lastIndexOf(')') + 2).split(' '); // f[0] is field 3 (state)
  return { ppid: +f[1], utime: +f[11], stime: +f[12], cpu: +f[11] + +f[12], ccpu: +f[13] + +f[14], threads: +f[17] };
}
function procStatus(pid) {
  const o = {};
  for (const m of read(`/proc/${pid}/status`).matchAll(/^(VmRSS|VmHWM|RssAnon|RssFile|RssShmem|Threads):\s+(\d+)/gm)) o[m[1]] = +m[2];
  return o; // kB, except Threads
}
// Transparent huge pages in RSS (THP is often "always"): a page-table walk, so read only a few times.
const anonHugeKB = (pid) => +(read(`/proc/${pid}/smaps_rollup`).match(/^AnonHugePages:\s+(\d+)/m)?.[1] ?? NaN);
const cpuList = (s) => s ? s.split(',').flatMap((r) => { const [a, b = a] = r.split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); }) : [];
function hostCpu() { // busy and total jiffies, for all CPUs and per CPU
  const o = {};
  for (const l of read('/proc/stat').split('\n')) {
    const m = l.match(/^(cpu\d*)\s+(.*)/);
    if (!m) continue;
    const v = m[2].split(' ').map(Number);
    const total = v.slice(0, 8).reduce((a, b) => a + b, 0);
    o[m[1]] = { busy: total - v[3] - v[4], total };
  }
  return o;
}
function busyPct(h0, h1, ids) { // % of the listed CPUs' capacity that was busy
  let b = 0, t = 0;
  for (const k of ids) { b += h1[k].busy - h0[k].busy; t += h1[k].total - h0[k].total; }
  return t ? 100 * b / t : null;
}
function treeCpu(root) { // CPU ticks of a process and all its descendants (Chromium)
  const kids = new Map(), stats = new Map();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try { const s = procStat(d); stats.set(+d, s); if (!kids.has(s.ppid)) kids.set(s.ppid, []); kids.get(s.ppid).push(+d); } catch {}
  }
  let sum = 0, n = 0;
  for (const todo = [root]; todo.length;) {
    const p = todo.pop();
    const s = stats.get(p);
    if (s) { sum += s.cpu + s.ccpu; n++; }
    todo.push(...(kids.get(p) || []));
  }
  return { ticks: sum, procs: n };
}
function listening(port) {
  const hex = port.toString(16).toUpperCase().padStart(4, '0');
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    try { if (read(f).split('\n').some((l) => { const c = l.trim().split(/\s+/); return c[1]?.endsWith(':' + hex) && c[3] === '0A'; })) return true; } catch {}
  }
  return false;
}
const freqMHz = (ids) => { // mean current frequency of the given CPUs
  const v = ids.map((i) => { try { return +read(`/sys/devices/system/cpu/cpu${i}/cpufreq/scaling_cur_freq`) / 1000; } catch { return NaN; } }).filter((x) => x > 0);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const median = (v) => { const s = [...v].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const mean = (v) => v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;

// Self-check of the parsers on our own process.
{
  const s = procStat(process.pid);
  assert(Number.isFinite(s.cpu) && s.threads >= 1 && s.ppid > 0, 'parse /proc/self/stat');
  assert(procStatus(process.pid).VmRSS > 0, 'parse /proc/self/status');
  assert.deepEqual(cpuList('0-2,5'), [0, 1, 2, 5]);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
}

// ---------- processes ----------

const live = new Set(); // child processes to kill on exit
function killAll() { for (const p of live) try { process.kill(p.pid, 'SIGKILL'); } catch {} }
process.on('exit', killAll);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { killAll(); process.exit(130); });

const pinned = (cpusStr, cmd, args) => cpusStr ? ['taskset', ['-c', cpusStr, cmd, ...args]] : [cmd, args];
async function stop(p, grace = 5000) {
  if (p.exitCode !== null || p.signalCode !== null) { live.delete(p); return; }
  const done = new Promise((r) => p.once('exit', r));
  try { process.kill(p.pid, 'SIGTERM'); } catch {}
  if (await Promise.race([done.then(() => true), sleep(grace)]) !== true) { try { process.kill(p.pid, 'SIGKILL'); } catch {} await done; }
  live.delete(p);
}

async function startServer(name, port, dir) {
  for (const d of ['groups', 'data', 'recordings']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'groups', 'test.json'), GROUP_JSON);
  writeFileSync(join(dir, 'data', 'config.json'), CONFIG_JSON);
  const args = ['-insecure', '-http', `127.0.0.1:${port}`, '-turn', '', '-static', WEB,
    '-groups', join(dir, 'groups'), '-data', join(dir, 'data'), '-recordings', join(dir, 'recordings')];
  const logFd = openSync(join(dir, 'server.log'), 'w');
  const [cmd, a] = pinned(SERVER_CPUS, resolve(BINS[name]), args);
  const p = spawn(cmd, a, { cwd: dir, stdio: ['ignore', logFd, logFd], env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: env.HOME, ...SERVER_ENV } });
  closeSync(logFd);
  live.add(p);
  const end = Date.now() + 20000;
  while (!listening(port)) {
    if (p.exitCode !== null || Date.now() > end) throw new Error(`${name} did not start (see ${dir}/server.log)`);
    await sleep(10);
  }
  // taskset execs the server, so the PID is the server's.
  const exe = execFileSync('readlink', [`/proc/${p.pid}/exe`]).toString().trim();
  assert(exe === resolve(BINS[name]), `PID ${p.pid} is ${exe}`);
  return p;
}

// ---------- Chromium over CDP (as in tests/ui-e2e.mjs) ----------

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
  return { ws, call, on: (f) => listeners.push(f), opened };
}

async function launchChromium(dir) {
  const [cmd, a] = pinned(BROWSER_CPUS, CHROMIUM, ['--headless=new',
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0',
    `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--window-size=1280,800', 'about:blank']);
  const p = spawn(cmd, a, { stdio: ['ignore', 'ignore', 'pipe'] });
  live.add(p);
  const wsUrl = await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('Chromium did not start')), 20000);
    const f = (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); p.stderr.off('data', f); p.stderr.resume(); res(m[1]); }
    };
    p.stderr.on('data', f);
    p.on('exit', (c) => rej(new Error(`Chromium exited (${c})`)));
  });
  const browser = connect(wsUrl);
  await browser.opened;
  return { p, browser, host: new URL(wsUrl).host };
}

async function newPage(chrome, name) {
  const { browserContextId } = await chrome.browser.call('Target.createBrowserContext', {});
  const { targetId } = await chrome.browser.call('Target.createTarget', { url: 'about:blank', newWindow: true, browserContextId });
  const page = connect(`ws://${chrome.host}/devtools/page/${targetId}`);
  await page.opened;
  await page.call('Runtime.enable');
  await page.call('Page.enable');
  const ev = async (expression) => {
    const r = await page.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const goto = async (url) => {
    const loaded = new Promise((r) => page.on((m) => { if (m.method === 'Page.loadEventFired') r(); }));
    await page.call('Page.navigate', { url });
    await Promise.race([loaded, sleep(10000)]);
  };
  const waitFor = async (expr, label, timeout = 20000) => {
    let last;
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(250)) {
      try { if ((last = await ev(expr))) return last; } catch (e) { last = e.message; }
    }
    throw new Error(`${name}: timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
  };
  return { name, ev, goto, waitFor };
}

const visible = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; })()`;

async function joinGroup(t, groupUrl) {
  await t.goto(groupUrl);
  await t.ev(`sessionStorage.setItem('settings', JSON.stringify(${JSON.stringify({ simulcast: SIMULCAST, send: SEND })})); true`);
  await t.goto(groupUrl);
  await t.waitFor(visible('#loginform'), 'login form');
  await t.ev(`(() => { for (const [s, v] of [['#username', ${JSON.stringify(t.name)}], ['#password', 'x']]) { const e = document.querySelector(s); e.value = v; e.dispatchEvent(new Event('input', {bubbles: true})); } document.querySelector('#presentboth').click(); document.querySelector('#connectbutton').click(); return true; })()`);
  await t.waitFor(visible('#main') + ` && Object.keys(serverConnection.up).length > 0`, 'joined and publishing');
}

// Everything a participant sees, from the client's peer connections.
const PAGE_STATS = `(async () => {
  const sc = serverConnection;
  const o = { t: Date.now(), connected: !!(sc && sc.socket && sc.socket.readyState === 1), users: Object.keys(sc.users).length, down: [], up: [] };
  for (const [id, c] of Object.entries(sc.down)) {
    const s = { id, source: c.source, label: c.label, v: { bytes: 0, frames: 0, packets: 0, lost: 0, nack: 0, pli: 0, freezes: 0, w: 0, h: 0, codec: '' }, a: { bytes: 0, packets: 0 } };
    const st = await c.pc.getStats(), codecs = {};
    st.forEach((x) => { if (x.type === 'codec') codecs[x.id] = x.mimeType; });
    st.forEach((x) => {
      if (x.type !== 'inbound-rtp') return;
      if (x.kind === 'audio') { s.a.bytes += x.bytesReceived || 0; s.a.packets += x.packetsReceived || 0; return; }
      const v = s.v;
      v.bytes += x.bytesReceived || 0; v.frames += x.framesDecoded || 0; v.packets += x.packetsReceived || 0;
      v.lost += x.packetsLost || 0; v.nack += x.nackCount || 0; v.pli += x.pliCount || 0; v.freezes += x.freezeCount || 0;
      v.w = Math.max(v.w, x.frameWidth || 0); v.h = Math.max(v.h, x.frameHeight || 0); v.codec = codecs[x.codecId] || v.codec;
    });
    o.down.push(s);
  }
  for (const [id, c] of Object.entries(sc.up)) {
    const s = { id, label: c.label, v: [], a: { bytes: 0 } };
    (await c.pc.getStats()).forEach((x) => {
      if (x.type === 'outbound-rtp' && x.kind === 'video')
        s.v.push({ rid: x.rid || '', bytes: x.bytesSent, frames: x.framesEncoded, w: x.frameWidth, h: x.frameHeight, ql: x.qualityLimitationReason, qld: x.qualityLimitationDurations, retx: x.retransmittedBytesSent, nack: x.nackCount, pli: x.pliCount });
      else if (x.type === 'outbound-rtp' && x.kind === 'audio') s.a.bytes += x.bytesSent || 0;
    });
    o.up.push(s);
  }
  return o;
})()`;

// True when every page decodes advancing camera video from n-1 distinct other users.
async function allVideoFlowing(pages, n) {
  const a = await Promise.all(pages.map((t) => t.ev(PAGE_STATS)));
  await sleep(1000);
  const b = await Promise.all(pages.map((t) => t.ev(PAGE_STATS)));
  return pages.every((_, i) => {
    const srcs = new Set();
    for (const d of b[i].down) {
      const before = a[i].down.find((x) => x.id === d.id);
      if (d.label === 'camera' && before && d.v.frames > before.v.frames && d.v.w > 0) srcs.add(d.source);
    }
    return srcs.size >= n - 1;
  });
}

// Per-receiver-stream and per-sender deltas between two PAGE_STATS snapshots.
function mediaDelta(s0, s1) {
  const recv = [], send = [];
  s1.forEach((p1, i) => {
    const p0 = s0[i];
    const dt = (p1.t - p0.t) / 1000;
    for (const d1 of p1.down) {
      const d0 = p0.down.find((x) => x.id === d1.id);
      if (!d0 || d1.v.bytes < d0.v.bytes) { recv.push({ receiver: i, source: d1.source, restarted: true }); continue; }
      recv.push({
        receiver: i, source: d1.source, kbps: (d1.v.bytes - d0.v.bytes) * 8 / dt / 1000, fps: (d1.v.frames - d0.v.frames) / dt,
        pps: (d1.v.packets - d0.v.packets + d1.a.packets - d0.a.packets) / dt, // video + audio packets
        audioKbps: (d1.a.bytes - d0.a.bytes) * 8 / dt / 1000, lost: d1.v.lost - d0.v.lost, nack: d1.v.nack - d0.v.nack,
        pli: d1.v.pli - d0.v.pli, freezes: d1.v.freezes - d0.v.freezes, w: d1.v.w, h: d1.v.h, codec: d1.v.codec,
      });
    }
    for (const u1 of p1.up) {
      const u0 = p0.up.find((x) => x.id === u1.id);
      if (!u0) continue;
      for (const e1 of u1.v) {
        const e0 = u0.v.find((x) => x.rid === e1.rid);
        if (!e0) continue;
        const qld = {};
        for (const k of Object.keys(e1.qld || {})) qld[k] = +(e1.qld[k] - (e0.qld?.[k] || 0)).toFixed(1);
        send.push({ sender: i, rid: e1.rid, kbps: (e1.bytes - e0.bytes) * 8 / dt / 1000, fps: (e1.frames - e0.frames) / dt, w: e1.w, h: e1.h,
          retxKbps: ((e1.retx || 0) - (e0.retx || 0)) * 8 / dt / 1000, nack: e1.nack - e0.nack, pli: e1.pli - e0.pli, ql: e1.ql, qld });
      }
    }
  });
  return { recv, send };
}

// ---------- one run ----------

async function runOne(server, n, rep, port) {
  const dir = mkdtempSync(join(OUT, `run-${server}-${n}p-`));
  const r = { server, participants: n, rep, simulcast: SIMULCAST, send: SEND, serverEnv: SERVER_ENV, port, serverCpus: SERVER_CPUS, browserCpus: BROWSER_CPUS, start: new Date().toISOString() };
  let srv, chrome;
  try {
    srv = await startServer(server, port, dir);
    const pid = srv.pid;
    r.rssStartupKB = procStatus(pid).VmRSS;
    r.threadsStartup = procStatus(pid).Threads;
    r.anonHugeStartupKB = anonHugeKB(pid);
    await sleep(IDLE_WAIT * 1000);
    r.rssIdle10sKB = procStatus(pid).VmRSS;
    r.threadsIdle10s = procStatus(pid).Threads;
    r.anonHugeIdle10sKB = anonHugeKB(pid);

    let pages = [];
    if (n > 0) {
      chrome = await launchChromium(dir);
      const groupUrl = `http://127.0.0.1:${port}/group/test/`;
      for (let i = 0; i < n; i++) {
        const t = await newPage(chrome, `bench-${i + 1}`);
        await joinGroup(t, groupUrl);
        pages.push(t);
      }
      const t0 = Date.now();
      while (!(await allVideoFlowing(pages, n))) {
        if (Date.now() - t0 > 120000) throw new Error('not every participant receives video from every other one');
      }
      r.allVideoAfterJoinS = (Date.now() - t0) / 1000;
      await sleep(WARMUP * 1000);
    }

    // ---- measurement window ----
    const sIds = cpuList(SERVER_CPUS).map((i) => `cpu${i}`), bIds = cpuList(BROWSER_CPUS).map((i) => `cpu${i}`);
    const media0 = n > 0 ? await Promise.all(pages.map((t) => t.ev(PAGE_STATS))) : null;
    const perf = PERF ? spawn('perf', ['stat', '-x,', '-e', 'cycles:u,instructions:u', '-p', String(pid)], { stdio: ['ignore', 'ignore', 'pipe'] }) : null;
    let perfOut = '';
    perf?.stderr.on('data', (d) => { perfOut += d; });
    const p0 = procStat(pid), c0 = p0.cpu, h0 = hostCpu(), w0 = Date.now(), ch0 = chrome ? treeCpu(chrome.p.pid) : null;
    const samples = [];
    for (let i = 1; i <= WINDOW; i++) {
      await sleep(w0 + i * 1000 - Date.now());
      samples.push({ ...procStatus(pid), mhz: freqMHz(cpuList(SERVER_CPUS)) });
    }
    const p1 = procStat(pid), c1 = p1.cpu, h1 = hostCpu(), w1 = Date.now(), ch1 = chrome ? treeCpu(chrome.p.pid) : null;
    if (perf) {
      const done = new Promise((res) => perf.on('exit', res));
      perf.kill('SIGINT');
      await done;
      // Hybrid CPUs report one line per core type (cpu_core/cycles/u, cpu_atom/cycles/u): sum them.
      const count = (ev) => perfOut.split('\n').map((x) => x.split(',')).filter((f) => new RegExp(`(^|/)${ev}(/|:|$)`).test(f[2] || ''))
        .reduce((a, f) => (Number.isFinite(+f[0]) && f[0] !== '' ? (a ?? 0) + +f[0] : a), null);
      r.perf = { userCycles: count('cycles'), userInstructions: count('instructions') };
    }
    const media1 = n > 0 ? await Promise.all(pages.map((t) => t.ev(PAGE_STATS))) : null;
    const wall = (w1 - w0) / 1000;
    const cores = Object.keys(h0).length - 1;

    r.windowS = wall;
    r.cpuPct = 100 * (c1 - c0) / TICK / wall;
    r.cpuUserPct = 100 * (p1.utime - p0.utime) / TICK / wall;
    r.cpuSysPct = 100 * (p1.stime - p0.stime) / TICK / wall;
    r.rssAvgKB = mean(samples.map((s) => s.VmRSS));
    r.rssMaxKB = Math.max(...samples.map((s) => s.VmRSS));
    r.rssAnonAvgKB = mean(samples.map((s) => s.RssAnon));
    // Mapped code and libraries: RssFile, or RssShmem when the binary is on tmpfs.
    r.rssFileShmemAvgKB = mean(samples.map((s) => s.RssFile + s.RssShmem));
    r.hwmKB = procStatus(pid).VmHWM;
    r.anonHugeEndKB = anonHugeKB(pid);
    r.threadsAvg = mean(samples.map((s) => s.Threads));
    r.threadsMax = Math.max(...samples.map((s) => s.Threads));
    r.serverCpuMHzAvg = mean(samples.map((s) => s.mhz).filter((x) => x));
    r.rssSeriesKB = samples.map((s) => s.VmRSS);
    r.host = {
      busyPctAllCpus: busyPct(h0, h1, ['cpu']),
      busyPctServerCpus: sIds.length ? busyPct(h0, h1, sIds) : null,
      busyPctBrowserCpus: bIds.length ? busyPct(h0, h1, bIds) : null,
      chromiumCpuPct: ch0 ? 100 * (ch1.ticks - ch0.ticks) / TICK / wall : 0,
      chromiumProcs: ch1?.procs || 0,
      loadavg: read('/proc/loadavg').trim(),
      cores,
    };
    // CPU used by everything except the server and Chromium, in % of one core.
    r.host.otherCpuPct = r.host.busyPctAllCpus * cores - r.cpuPct - r.host.chromiumCpuPct;

    if (n > 0) {
      const md = mediaDelta(media0, media1);
      r.media = md;
      const ok = md.recv.filter((x) => !x.restarted);
      r.fair = {
        streams: md.recv.length, expectedStreams: n * (n - 1), restarted: md.recv.length - ok.length,
        recvKbpsMean: mean(ok.map((x) => x.kbps)), recvKbpsMin: Math.min(...ok.map((x) => x.kbps)),
        recvFpsMean: mean(ok.map((x) => x.fps)), recvFpsMin: Math.min(...ok.map((x) => x.fps)),
        recvTotalKbps: ok.reduce((a, x) => a + x.kbps + x.audioKbps, 0), recvTotalPps: ok.reduce((a, x) => a + x.pps, 0),
        lost: ok.reduce((a, x) => a + x.lost, 0), nack: ok.reduce((a, x) => a + x.nack, 0), pli: ok.reduce((a, x) => a + x.pli, 0),
        freezes: ok.reduce((a, x) => a + x.freezes, 0),
        forwardedPackets: ok.reduce((a, x) => a + x.pps, 0) * wall,
        sendKbpsMean: mean(md.send.map((x) => x.kbps)), sendFpsMean: mean(md.send.map((x) => x.fps)),
        sendCpuLimitedS: md.send.reduce((a, x) => a + (x.qld?.cpu || 0), 0),
        sendBandwidthLimitedS: md.send.reduce((a, x) => a + (x.qld?.bandwidth || 0), 0),
        resolutions: [...new Set(ok.map((x) => `${x.w}x${x.h}`))], codecs: [...new Set(ok.map((x) => x.codec))],
        stillConnected: media1.every((p) => p.connected && p.users >= n),
      };
    }
    if (r.perf && r.fair?.forwardedPackets) {
      r.perf.userCyclesPerPacket = r.perf.userCycles / r.fair.forwardedPackets;
      r.perf.userInstructionsPerPacket = r.perf.userInstructions / r.fair.forwardedPackets;
    }
    r.ok = true;
  } catch (e) {
    r.ok = false;
    r.error = e.message;
  } finally {
    if (chrome) { try { await chrome.browser.call('Browser.close'); } catch {} await stop(chrome.p, 3000); }
    if (srv) { r.serverExit = await stop(srv).then(() => srv.exitCode ?? srv.signalCode); }
    try { r.serverLogTail = read(join(dir, 'server.log')).split('\n').slice(-20).join('\n'); } catch {}
    mkdirSync(join(OUT, 'logs'), { recursive: true });
    try { writeFileSync(join(OUT, 'logs', `${LABEL}-${server}-${n}p-r${rep}.log`), read(join(dir, 'server.log'))); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
  return r;
}

// ---------- main ----------

mkdirSync(OUT, { recursive: true });
const tryRun = (cmd, args) => { try { return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; } };
const meta = {
  label: LABEL, date: new Date().toISOString(),
  config: { SERVERS, SCENARIOS, REPEATS, WARMUP, WINDOW, IDLE_WAIT, SIMULCAST, SEND, SERVER_ENV, WEB, SERVER_CPUS, BROWSER_CPUS, CHROMIUM },
  machine: {
    cpu: read('/proc/cpuinfo').match(/model name\s*:\s*(.*)/)[1], logicalCpus: cpus().length, ramGiB: +(totalmem() / 2 ** 30).toFixed(1),
    kernel: release(), chromium: tryRun(CHROMIUM, ['--version']), node: process.version, governor: tryRun('cat', ['/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor']),
  },
  binaries: Object.fromEntries(SERVERS.map((s) => [s, { path: resolve(BINS[s]), bytes: statSync(BINS[s]).size }])),
  goBuildInfo: BINS.galene ? tryRun('go', ['version', '-m', BINS.galene]) : null,
  rustcComment: BINS.twogether ? tryRun('readelf', ['-p', '.comment', BINS.twogether]) : null,
};
const outFile = join(OUT, `${LABEL}.json`);
const runs = [];
const save = () => writeFileSync(outFile, JSON.stringify({ meta, runs }, null, 1));

let k = 0;
for (const n of SCENARIOS) {
  for (let rep = 1; rep <= REPEATS; rep++) {
    for (const server of SERVERS) {
      const port = PORT0 + (k++ % 20);
      process.stdout.write(`${server} ${n}p rep ${rep} (port ${port}) ... `);
      const r = await runOne(server, n, rep, port);
      runs.push(r);
      save();
      console.log(r.ok
        ? `cpu ${r.cpuPct.toFixed(1)}%  rss ${(r.rssAvgKB / 1024).toFixed(1)} MiB (max ${(r.rssMaxKB / 1024).toFixed(1)}, hwm ${(r.hwmKB / 1024).toFixed(1)})  threads ${r.threadsMax}` +
          (r.fair ? `  recv ${r.fair.recvKbpsMean.toFixed(0)} kbps ${r.fair.recvFpsMean.toFixed(1)} fps (${r.fair.streams}/${r.fair.expectedStreams})  chromium ${r.host.chromiumCpuPct.toFixed(0)}%` : '') +
          (r.perf?.userCyclesPerPacket ? `  ${Math.round(r.perf.userCyclesPerPacket)} user cycles/pkt` : '')
        : `FAILED: ${r.error}`);
    }
  }
}

// Summary: median [min-max] per server and scenario.
const f = (v, d = 1) => v == null ? '-' : v.toFixed(d);
console.log(`\nsimulcast ${SIMULCAST}, send ${SEND}, server CPUs ${SERVER_CPUS || 'any'}; median [min-max] of ${REPEATS}`);
console.log('server  n  cpu%                rssAvg MiB          rssMax MiB   hwm MiB   startup MiB  10s MiB  threads  recv kbps  recv fps  fwd Mbit/s  cycles/pkt');
for (const n of SCENARIOS) for (const s of SERVERS) {
  const rr = runs.filter((r) => r.ok && r.server === s && r.participants === n);
  if (!rr.length) { console.log(`${s.padEnd(7)} ${n}  no successful runs`); continue; }
  const m = (g, scale = 1) => { const v = rr.map(g).filter((x) => x != null).map((x) => x * scale); return `${f(median(v))} [${f(Math.min(...v))}-${f(Math.max(...v))}]`; };
  console.log([s.padEnd(7), n, m((r) => r.cpuPct).padEnd(19), m((r) => r.rssAvgKB, 1 / 1024).padEnd(19), f(median(rr.map((r) => r.rssMaxKB / 1024))).padEnd(12),
    f(median(rr.map((r) => r.hwmKB / 1024))).padEnd(9), f(median(rr.map((r) => r.rssStartupKB / 1024))).padEnd(12), f(median(rr.map((r) => r.rssIdle10sKB / 1024))).padEnd(8),
    String(median(rr.map((r) => r.threadsMax))).padEnd(8), f(median(rr.map((r) => r.fair?.recvKbpsMean ?? null).filter((x) => x != null)), 0).padEnd(10),
    f(median(rr.map((r) => r.fair?.recvFpsMean ?? null).filter((x) => x != null))).padEnd(9),
    f(median(rr.map((r) => r.fair ? r.fair.recvTotalKbps / 1000 : null).filter((x) => x != null)), 2).padEnd(11),
    f(median(rr.map((r) => r.perf?.userCyclesPerPacket ?? null).filter((x) => x != null)), 0)].join(' '));
}
console.log(`\nraw results: ${outFile}`);
