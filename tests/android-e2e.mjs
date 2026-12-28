// The Android app as a person uses it: Grandma's phone (an emulator) against a real server, with
// Sam, who calls her from a real browser (headless Chromium with a pretend camera). What Grandma
// does and sees is in android/app/src/androidTest; this script is everything around the phone, and
// the tests reach it at http://localhost:8541:
//
//   POST /reset                    nobody is in a call, nothing waits to be delivered, Sam is at home
//   POST /link                     → a new sign-in link for Grandma, as the back office gives it
//   POST /sam/tap <label>          Sam taps what has this text or label (waits for it)
//   POST /sam/sees <text>          waits until Sam's screen says so (or one of several: a|b); 504 with what it says instead
//   POST /sam/hears-and-sees       waits until Grandma's sound and picture arrive; "sound": just the sound
//   POST /sam/draws                Sam draws a line across the picture
//   POST /sam/photo                Sam has an orange picture now
//   POST /mina/calls ["video"]     Mina calls too (without a browser: just the ringing)
//   POST /elsewhere <what>         Grandma's tablet answers or declines ("accept", "decline") what rings
//   POST /network <on|off>         the way from the phone to the server
//   POST /ring                     → the next message Google would bring to the phone, or 204 after half a second
//
// Only Google is a stand-in: the server's pushes come here (TWOGETHER_FCM_URL), and the test hands
// them to the app as Android does.
//
// Run: make e2e-android, with an emulator running (Android 14 or newer, best without sound and
// window: emulator -avd <name> -no-audio -no-window). Never a real phone: the tests set a PIN, the
// ringer and Do Not Disturb. Env: SERIAL=<emulator-…> if there are several, BIN (the server),
// CHROMIUM=/usr/bin/chromium. The arguments are the command to run once all is ready.
// Logs: target/e2e/android.

import { spawn, execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [, , command, ...args] = process.argv;
const BIN = process.env.BIN || 'target/release/twogether';
const emulators = execFileSync('adb', ['devices'], { encoding: 'utf8' }).split('\n').filter((l) => /^emulator-\d+\tdevice$/.test(l)).map((l) => l.split('\t')[0]);
const SERIAL = process.env.SERIAL || (emulators.length === 1 ? emulators[0] : '');
if (!command || !emulators.includes(SERIAL)) {
  console.error(`Start one Android emulator, or choose one with SERIAL=…; running: ${emulators.join(', ') || 'none'}`);
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quote = JSON.stringify;

// ---------- three servers: hers, someone else's, and one with a certificate nobody vouches for ----------

const DIR = 'target/e2e/android';
rmSync(DIR, { recursive: true, force: true });
const PORT = 8541;
const running = [];
function serve(name, port, flags, env = {}) {
  const data = join(DIR, name), groups = join(data, 'groups');
  mkdirSync(groups, { recursive: true });
  writeFileSync(join(data, 'config.json'), quote({ writableGroups: true, users: { admin: { password: 'adminpw', permissions: 'admin' } } }));
  const log = openSync(join(DIR, `${name}.log`), 'w');
  const server = spawn(BIN, [...flags, '-http', `127.0.0.1:${port}`, '-static', 'web', '-data', data, '-groups', groups, '-turn', ''], { stdio: ['ignore', log, log], env: { ...process.env, ...env } });
  server.on('exit', () => { console.error(`the server on port ${port} stopped: see ${DIR}/${name}.log`); process.exit(1); });
  running.push(server);
  return `http${flags.includes('-insecure') ? '' : 's'}://127.0.0.1:${port}`;
}
const BASE = serve('hers', 8540, ['-insecure'], { TWOGETHER_RING_TIMEOUT_SECS: '20', TWOGETHER_FCM_URL: `http://127.0.0.1:${PORT}` });
const OTHER = serve('other', 8542, ['-insecure']);
serve('bad', 8543, []);
const DATA_DIR = join(DIR, 'hers');
process.on('exit', () => { for (const p of running) p.kill(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));
for (const url of [BASE, OTHER]) for (let i = 0; !(await fetch(url).catch(() => 0)); i++) {
  if (i > 100) { console.error(`${url} didn't start: see ${DIR}`); process.exit(1); }
  await sleep(100);
}

const PASSWORD = 'correct horse';
const PHONE = 'grandmas-phone'; // the name Google knows the phone by

// ---------- the server's accounts, as an administrator makes them ----------

async function api(method, path, body, authorization, base = BASE) {
  const r = await fetch(`${base}/calls-api/v1/${path}`, { method, body: body && quote(body), headers: { Authorization: authorization, 'Content-Type': 'application/json' } });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}
const ADMIN = 'Basic ' + Buffer.from('admin:adminpw').toString('base64');

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
writeFileSync(join(DATA_DIR, 'fcm.json'), quote({ type: 'service_account', project_id: 'test-project', client_email: 'test@test-project.example', private_key: privateKey, token_uri: `http://127.0.0.1:${PORT}/token` }));
writeFileSync(join(DATA_DIR, 'google-services.json'), quote({
  project_info: { project_number: '123456789012', project_id: 'test-project' },
  client: [{ client_info: { mobilesdk_app_id: '1:123456789012:android:abc', android_client_info: { package_name: 'app.twogether' } }, api_key: [{ current_key: 'test-key' }] }],
}));
writeFileSync(join(DATA_DIR, 'calls.json'), quote({ fcm: 'fcm.json' }));

const session = {};
for (const [username, name] of [['grandma', 'Grandma'], ['sam', 'Sam'], ['mina', 'Mina']]) {
  const { code } = await api('POST', 'admin/accounts', { username, name }, ADMIN);
  session[username] = (await api('POST', 'claim', { username, code, password: PASSWORD }, '')).session;
}
for (const [a, b] of [['grandma', 'sam'], ['sam', 'grandma'], ['mina', 'grandma']]) await api('PUT', `contacts/${b}`, undefined, `Bearer ${session[a]}`);
const other = await api('POST', 'admin/accounts', { username: 'grandma', name: 'Grandma' }, ADMIN, OTHER);
// The one step only Google can do is giving the phone its address for messages: done for it here.
await api('POST', 'push', { platform: 'android', token: PHONE, version: '1.0 (1)' }, `Bearer ${session.grandma}`, BASE.replace('127.0.0.1', 'localhost'));

// ---------- Sam's browser ----------

const profile = mkdtempSync(join(tmpdir(), 'twogether-android-'));
const chrome = spawn(process.env.CHROMIUM || '/usr/bin/chromium', [
  '--mute-audio', '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-size=1280,800', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
running.push(chrome);
const closed = new Promise((r) => chrome.on('exit', r));
const devtools = await new Promise((resolve, reject) => {
  let out = '';
  setTimeout(() => reject(new Error('Chromium did not start')), 20000).unref();
  chrome.stderr.on('data', (d) => { out += d; const m = out.match(/DevTools listening on ws:\/\/([^/]+)/); if (m) resolve(m[1]); });
});
const target = (await (await fetch(`http://${devtools}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let last = 0;
const answers = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); answers.get(m.id)?.(m); answers.delete(m.id); };
const cdp = (method, params = {}) => new Promise((resolve, reject) => {
  answers.set(++last, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(quote({ id: last, method, params }));
});
async function ev(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function until(what, check, seconds = 20) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(150)) if (await check().catch(() => false)) return;
  throw new Error(`Sam waited for ${what}. Sam's screen: ${await screen().catch((e) => e.message)}`);
}
const screen = () => ev(`document.body.innerText + ' [' + [...document.querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => b.getAttribute('aria-label') || b.innerText).join(', ') + ']'`);
const mouse = (type, x, y, buttons = 0) => cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: 1 });

/** Where the visible thing with this text or label is, if a tap would reach it. */
const at = (label) => ev(`(() => {
  const same = (s) => s?.trim() === ${quote(label)};
  for (const e of [...document.querySelectorAll('button, a, label, summary, [role=button], [role=switch]')].reverse()) {
    const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (!r.width || e.disabled || !(same(e.innerText) || same(e.getAttribute('aria-label')) || [...e.querySelectorAll('span')].some((s) => same(s.innerText)))) continue;
    if (e.contains(document.elementFromPoint(x, y))) return { x, y };
  }
})()`);

const sam = {
  async tap(label) {
    let p;
    await until(`“${label}” to tap`, async () => { // where it stands still: a menu slides in
      const last = p;
      p = await at(label);
      return p && last && p.x === last.x && p.y === last.y;
    });
    await mouse('mouseMoved', p.x, p.y);
    await mouse('mousePressed', p.x, p.y, 1);
    await mouse('mouseReleased', p.x, p.y);
  },
  sees: (text) => until(`“${text}”`, () => ev(`${quote(text.split('|'))}.some((s) => document.body.innerText.includes(s) || document.title.includes(s))`)),
  // What arrives, by the browser's own count: the picture's frames and the sound's bytes must go on rising.
  async 'hears-and-sees'(only) {
    const arrived = () => ev(`(async () => { const r = {audio: 0, video: 0};
      for (const s of Object.values(sc ? sc.down : {})) (await s.pc.getStats()).forEach((x) => { if (x.type === 'inbound-rtp') r[x.kind] += x.kind === 'video' ? x.framesDecoded || 0 : x.bytesReceived; });
      return r; })()`);
    const before = await arrived();
    await until(only === 'sound' ? 'the sound' : 'the sound and the picture', async () => {
      const now = await arrived();
      return now.audio > before.audio + 500 && (only === 'sound' || now.video > before.video + 10);
    });
  },
  async draws() {
    const r = await ev(`(() => { const v = [...document.querySelectorAll('video, canvas')].map((e) => e.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]; return {x: v.x, y: v.y, w: v.width, h: v.height}; })()`);
    const p = (f) => [r.x + r.w * (0.46 + 0.08 * f), r.y + r.h * (0.3 + 0.3 * f)]; // an upright phone's picture is a narrow strip in the middle
    await mouse('mousePressed', ...p(0), 1);
    for (let f = 0; f <= 1; f += 0.05) { await mouse('mouseMoved', ...p(f), 1); await sleep(20); }
    await mouse('mouseReleased', ...p(1));
  },
};

await cdp('Page.enable');
await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('twogether-calls-session', ${quote(session.sam)});` });

async function reset() {
  connected = true;
  await cdp('Page.navigate', { url: 'about:blank' }); // Sam's call ends with the page
  for (const username of ['grandma', 'sam', 'mina']) {
    for (const c of await api('GET', 'admin/calls', undefined, ADMIN)) if ([c.caller, c.callee].includes(username)) {
      await api('POST', `calls/${c.id}/${c.caller === username && !c.answered ? 'cancel' : c.answered ? 'end' : 'decline'}`, undefined, `Bearer ${session[username]}`).catch(() => {});
    }
  }
  await api('DELETE', 'admin/avatars/sam', undefined, ADMIN).catch(() => {});
  await api('PUT', 'admin/settings/grandma', { simple: false, voice: false, lang: 'system', night: { from: 22, to: 7 }, theme: 'system', clock: 'system', say: false, flash: false }, ADMIN);
  await api('PUT', 'admin/settings/sam', { night: { from: 22, to: 7 } }, ADMIN);
  await cdp('Page.navigate', { url: `${BASE}/calls/` });
  await sam.sees('Grandma');
  await sleep(200);
  messages.length = 0;
}

// ---------- Google's place, and the tests' door to all this ----------

const messages = [];
const routes = {
  '/token': () => ({ access_token: 'test', expires_in: 3600, token_type: 'Bearer' }),
  '/v1/projects/test-project/messages:send': (body) => {
    const { token, data } = JSON.parse(body).message;
    if (token === PHONE) messages.push(data);
    return { name: 'projects/test-project/messages/1' };
  },
  '/ring': async () => { for (let i = 0; i < 10 && !messages.length; i++) await sleep(50); return messages.shift(); },
  '/reset': reset,
  '/link': async () => `${BASE.replace('127.0.0.1', 'localhost')}/invite/grandma?signin=${(await api('POST', 'admin/sign-ins/grandma', undefined, ADMIN)).code}`,
  '/sam/photo': async () => {
    const { data } = await cdp('Runtime.evaluate', { returnByValue: true, expression: `(() => { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); g.fillStyle = '#ff8000'; g.fillRect(0, 0, 256, 256); return c.toDataURL('image/jpeg').split(',')[1]; })()` }).then((r) => ({ data: r.result.value }));
    const r = await fetch(`${BASE}/calls-api/v1/avatar`, { method: 'PUT', headers: { Authorization: `Bearer ${session.sam}`, 'Content-Type': 'image/jpeg' }, body: Buffer.from(data, 'base64') });
    if (!r.ok) throw new Error(`avatar: ${r.status}`);
  },
  '/night': async (hours) => { for (const who of ['grandma', 'sam']) await api('PUT', `admin/settings/${who}`, { night: JSON.parse(hours) }, ADMIN); },
  '/other-link': () => `${OTHER.replace('127.0.0.1', 'localhost')}/invite/grandma?code=${other.code}`,
  '/mina/calls': async (video) => { await api('POST', 'calls', { to: 'grandma', video: !!video }, `Bearer ${session.mina}`); },
  '/elsewhere': async (what) => {
    for (const c of await api('GET', 'admin/calls', undefined, ADMIN)) if (c.callee === 'grandma' && !c.answered) await api('POST', `calls/${c.id}/${what}`, undefined, `Bearer ${session.grandma}`);
  },
  '/network': (state) => {
    connected = state === 'on';
    if (!connected) for (const s of lines) s.destroy();
  },
  ...Object.fromEntries(Object.entries(sam).map(([k, f]) => [`/sam/${k}`, f])),
};
const door = createServer(async (request, response) => {
  let body = '';
  for await (const d of request) body += d;
  try {
    if (!routes[request.url]) return response.writeHead(404).end(); // as any website that isn't 2gether
    const answer = await routes[request.url](body);
    response.writeHead(answer === undefined ? 204 : 200).end(typeof answer === 'string' ? answer : quote(answer));
  } catch (e) {
    response.writeHead(504).end(e.message);
  }
});
await new Promise((r) => door.listen(PORT, '127.0.0.1', r));

// The phone's way to her server goes through here, to cut it (/network).
let connected = true;
const lines = new Set();
const LINE = 8544;
await new Promise((r) => createTcpServer((phone) => {
  if (!connected) return phone.destroy();
  const server = connect(Number(new URL(BASE).port), '127.0.0.1');
  for (const [from, to] of [[phone, server], [server, phone]]) {
    lines.add(from);
    from.on('error', () => {}).on('close', () => { lines.delete(from); to.destroy(); }).pipe(to);
  }
}).listen(LINE, '127.0.0.1', r));
// Two wrong addresses: a website with a page for whatever is asked, and a computer that never answers.
const [WEBSITE, SILENT] = [8546, 8545];
await new Promise((r) => createServer((_, response) => response.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Somebody\'s photos</h1>')).listen(WEBSITE, '127.0.0.1', r));
await new Promise((r) => createTcpServer((phone) => phone.on('error', () => {})).listen(SILENT, '127.0.0.1', r));
// It reaches this computer's servers as "localhost", where a page may use the camera without https.
for (const [phone, here] of [[8540, LINE], [PORT, PORT], [8542, 8542], [8543, 8543], [8544, WEBSITE], [8545, SILENT]]) execFileSync('adb', ['-s', SERIAL, 'reverse', `tcp:${phone}`, `tcp:${here}`]);
const test = spawn(command, args, { stdio: 'inherit', env: { ...process.env, ANDROID_SERIAL: SERIAL } });
const code = await new Promise((r) => test.on('exit', r));
execFileSync('adb', ['-s', SERIAL, 'reverse', '--remove-all']);
chrome.kill();
await closed; // until then it writes to its folder
rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
process.exit(code ?? 1);
