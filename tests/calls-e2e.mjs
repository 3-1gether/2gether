// Browser end-to-end test for one-to-one calls (web/calls.html, docs/calls-api.md):
// registration, contacts, presence, video and voice calls with media flowing both
// ways, decline, cancel, missed, busy, history, deep links, the Android bridge and
// the phone layout.  Same approach as ui-e2e.mjs: headless Chromium over CDP with a
// fake camera, one browser context per user, no npm dependencies (Node >= 22).
//
// The server must have writable groups (accounts are users of the calls group) and a
// short ring timeout, e.g. with a fresh data directory D:
//   D/data/config.json: {"writableGroups": true, "users": {"admin": {"password": "adminpw", "permissions": "admin"}}}
//   TWOGETHER_RING_TIMEOUT_SECS=8 twogether -insecure -http 127.0.0.1:8530 -data D/data -groups D/groups -turn ""
// (the calls group, groups/calls.json, is created at startup).
//
// Run:  BASE_URL=http://127.0.0.1:8530 DATA_DIR=D/data node tests/calls-e2e.mjs
// Env:  BASE_URL and DATA_DIR (required; data/calls.json is rewritten to switch
//       registration on and off), RING_TIMEOUT=8 (the server's), CHROMIUM=/usr/bin/chromium,
//       HEADFUL=1 to watch, SCREENSHOTS=<dir> to save screenshots, ADMIN_USER=admin and
//       ADMIN_PASS=adminpw (a global admin in data/config.json, to name the server).
//
// Side effects: accounts alice-<run>, bob-<run> and carol-<run> are created.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.env.BASE_URL || '').replace(/\/$/, '');
const DATA_DIR = process.env.DATA_DIR || '';
if (!BASE || !DATA_DIR) {
  console.error('Set BASE_URL and DATA_DIR, e.g. BASE_URL=http://127.0.0.1:8530 DATA_DIR=/tmp/x/data');
  process.exit(2);
}
const RING_TIMEOUT = Number(process.env.RING_TIMEOUT || 8);
const SHOTS = process.env.SCREENSHOTS || '';
const RUN = Math.random().toString(36).slice(2, 7);
const [ALICE, BOB, CAROL] = ['alice', 'bob', 'carol'].map((n) => `${n}-${RUN}`);
const PASSWORD = 'correct horse';
const APP = `${BASE}/calls/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const setRegistration = (on) => writeFileSync(join(DATA_DIR, 'calls.json'), JSON.stringify({ registration: on }));

// ---------- browser ----------

const profile = mkdtempSync(join(tmpdir(), 'twogether-calls-'));
const chrome = spawn(process.env.CHROMIUM || '/usr/bin/chromium', [
  '--mute-audio', // the ringtones and beeps would play on this computer's speakers
  ...(process.env.HEADFUL ? [] : ['--headless=new']),
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  '--remote-debugging-port=0',
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--window-size=1280,800',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

const browserWs = await new Promise((resolve, reject) => {
  let buf = '';
  const t = setTimeout(() => reject(new Error('Chromium did not start')), 20000);
  chrome.stderr.on('data', (d) => {
    buf += d;
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) { clearTimeout(t); resolve(m[1]); }
  });
  chrome.on('exit', (code) => reject(new Error(`Chromium exited (${code})`)));
});

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else if (m.method) for (const l of listeners) l(m);
  };
  const call = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const opened = new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('CDP connect failed')); });
  return { ws, call, on: (f) => listeners.push(f), opened };
}

const browser = connect(browserWs);
await browser.opened;
const tabs = [];

// A tab in its own browser context (own localStorage: another phone).  With
// bridge=true, a fake Android bridge records what the page tells the app.
async function tab(name, { bridge = false } = {}) {
  const { browserContextId } = await browser.call('Target.createBrowserContext', {});
  const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank', newWindow: true, browserContextId });
  const page = connect(`ws://${new URL(browserWs).host}/devtools/page/${targetId}`);
  await page.opened;
  const logs = [];
  page.on((m) => {
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type))
      logs.push(`${m.params.type}: ` + m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Runtime.exceptionThrown')
      logs.push('EXCEPTION ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  });
  await page.call('Runtime.enable');
  await page.call('Page.enable');
  await page.call('Emulation.setFocusEmulationEnabled', { enabled: true });
  // Every WebSocket address the page opens, to check that no session is ever in one.
  await page.call('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.wsUrls = []; { const W = WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(u, p); wsUrls.push(String(u)); } }; }`,
  });
  if (bridge)
    await page.call('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.bridgeCalls = []; window.TwogetherNative = {
        registerPush: (server, session) => bridgeCalls.push(['registerPush', server, session]),
        unregisterPush: () => {
          // like the app, which DELETEs its push token with the session (synchronously)
          const x = new XMLHttpRequest();
          x.open('GET', '/calls-api/v1/me', false);
          x.setRequestHeader('Authorization', 'Bearer ' + localStorage.getItem('twogether-calls-session'));
          x.send();
          bridgeCalls.push(['unregisterPush', x.status]);
        },
        callState: (s, video) => bridgeCalls.push(['callState', s, video]),
        setTheme: (t) => bridgeCalls.push(['setTheme', t]),
        setSimple: (on) => { window.appSimple = on; },
        signedOut: () => bridgeCalls.push(['signedOut']),
        // The app rings at the phone's ring volume and says how (1.8+).
        ring: (id) => { bridgeCalls.push(['ring', id]); return JSON.stringify({ ringer: 'sound', volume: 70, dnd: false }); },
        sayCaller: (id, name, from) => bridgeCalls.push(['sayCaller', id, name, from]),
        saysCaller: () => localStorage.getItem('test-says') === 'true', // the app keeps it
        setSayCaller: (on) => localStorage.setItem('test-says', on),
        ringFlash: () => localStorage.getItem('test-flash') || 'off',
        setRingFlash: (on) => localStorage.setItem('test-flash', on ? 'on' : 'off'),
        stopRinging: () => bridgeCalls.push(['stopRinging']),
        incomingOver: (id) => bridgeCalls.push(['incomingOver', id]),
      };`,
    });
  const ev = async (expression, userGesture = false) => {
    const r = await page.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture });
    if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const t = {
    name, page, ev, logs,
    async goto(url) {
      const loaded = new Promise((r) => { const f = (m) => { if (m.method === 'Page.loadEventFired') r(); }; page.on(f); });
      await page.call('Page.navigate', { url });
      await Promise.race([loaded, sleep(10000)]);
    },
    async waitFor(expr, label, timeout = 15000) {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        try { last = await ev(expr); if (last) return last; } catch (e) { last = e.message; }
        await sleep(200);
      }
      throw new Error(`${name}: timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
    },
    click: (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`, true),
    fill: (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', {bubbles: true})); return true; })()`),
    async shot(file) {
      if (!SHOTS) return;
      const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SHOTS, `${file}.png`), Buffer.from(data, 'base64'));
    },
    phone: () => page.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 2, mobile: true }),
    close: () => browser.call('Target.closeTarget', { targetId }),
  };
  tabs.push(t);
  return t;
}

// ---------- page helpers ----------

const visible = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; })()`;
const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '')`;
const contactRow = (name) => `[...document.querySelectorAll('#contacts .row')].find((r) => r.dataset.username === ${JSON.stringify(name)})`;
const contactButton = (name, cls) => `${contactRow(name)}.querySelector('.${cls}')`;
const inCall = `(typeof current !== 'undefined' && current && current.state === 'active' && ${visible('#call')})`;
const idle = `(!current && document.getElementById('call').hidden && document.getElementById('incoming').hidden)`;
const ringingFrom = (name) => `(${visible('#incoming')} && ${text('#incoming-name')} === ${JSON.stringify(name)})`;
// Offered in the call's ⋮ menu (the ⋮ button shown, the choice in it).
const inMenu = (sel) => `(!document.getElementById('call-menu-button').hidden && !document.querySelector(${JSON.stringify(sel)}).hidden)`;
// Opens the ⋮ menu, takes a choice; the menu closes.
async function fromMenu(t, sel) {
  await t.click('#call-menu-button');
  await t.waitFor(`document.getElementById('call-menu').open && ${visible(sel)}`, `${sel} in the menu`);
  await t.click(sel);
  await t.waitFor(`!document.getElementById('call-menu').open`, 'the menu closed');
}
const toast = (s) => `(${visible('#toast')} && ${text('#toast')}.includes(${JSON.stringify(s)}))`;
// A real tap reaches it: nothing is over it, and no modal dialog is open.
const tappable = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}), r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`;
const confirmTitle = (s) => `(document.getElementById('confirm-dialog').open && ${text('#confirm-title')} === ${JSON.stringify(s)})`;
const shareAsked = (title) => `(document.getElementById('share-dialog').open && ${text('#share-title')} === ${JSON.stringify(title)})`;
// What the peer connections have received: {audio: {bytes}, video: {bytes, frames}}.
const received = `(async () => {
  const r = {};
  for (const s of Object.values(sc ? sc.down : {}))
    (await s.pc.getStats()).forEach((x) => {
      if (x.type === 'inbound-rtp') r[x.kind] = { bytes: x.bytesReceived, frames: x.framesDecoded || 0 };
    });
  return r;
})()`;

async function signIn(t, user, password = PASSWORD) {
  await t.waitFor(visible('#auth-form'), 'sign-in form');
  await t.fill('#auth-username', user);
  await t.fill('#auth-password', password);
  await t.click('#auth-submit');
  await t.waitFor(visible('#home') + ` && ${text('#settings-username')} === ${JSON.stringify(user)}`, `${user} signed in`);
}

async function addContact(t, name) {
  await t.click('#add-open');
  await t.waitFor(visible('#add-dialog'), 'the add dialog');
  await t.fill('#add-username', name);
  await t.ev(`document.getElementById('add-form').requestSubmit(); true`, true);
  await t.waitFor(`!!${contactRow(name)} && !document.getElementById('add-dialog').open`, `${name} in contacts`);
}

async function history(t) {
  return t.ev(`(async () => (await api('GET', 'calls')))()`);
}

// A Galène connection of the test's own, joining a call's group with someone's pass: its socket,
// and whether it got in (else the server's reason).
async function galeneJoin(group, username, token) {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws`);
  const got = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'ping') ws.send('{"type":"pong"}'); else got.push(m); };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('galene socket')); });
  ws.send(JSON.stringify({ type: 'handshake', version: ['2'], id: `e2e-${Math.random().toString(36).slice(2)}` }));
  ws.send(JSON.stringify({ type: 'join', kind: 'join', group, username, token }));
  for (const end = Date.now() + 5000; Date.now() < end; await sleep(20)) {
    const m = got.find((m) => m.type === 'joined');
    if (m) return { ws, joined: m.kind === 'join', why: m.value };
  }
  ws.close();
  throw new Error('no answer to a join');
}

// What one side sends of [kind] stops (as on a bad connection), until it's let go again.
const holdBack = (t, kind) => t.ev(`(async () => { for (const up of Object.values(sc.up)) for (const s of up.pc.getSenders())
  if (s.track?.kind === '${kind}') { (window.heldBack ||= []).push([s, s.track]); await s.replaceTrack(null); } return heldBack.length; })()`);
const letGo = (t) => t.ev(`(async () => { for (const [s, track] of heldBack.splice(0)) await s.replaceTrack(track); return true; })()`);

async function mediaFlows(t, kinds) {
  let first;
  await t.waitFor(`(async () => {
    const r = await ${received};
    window.__first = window.__first || r;
    return ${JSON.stringify(kinds)}.every((k) => r[k] && r[k].bytes > 0 && (k !== 'video' || r[k].frames > 5)) && r;
  })()`, `${kinds} received`, 20000);
  first = await t.ev(received);
  await sleep(1500);
  const later = await t.ev(received);
  for (const k of kinds)
    if (!(later[k].bytes > first[k].bytes)) throw new Error(`${t.name}: ${k} stopped flowing ${JSON.stringify([first, later])}`);
  if (kinds.includes('video') && !(later.video.frames > first.video.frames)) throw new Error(`${t.name}: no new video frames`);
  return later;
}

// ---------- tests ----------

const results = [];
async function step(name, f) {
  const t0 = Date.now();
  try {
    await f();
    results.push([true, name]);
    console.log(`ok   ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    results.push([false, name]);
    console.log(`FAIL ${name}: ${e.message}`);
    for (const t of tabs) await t.shot(`fail-${results.length}-${t.name}`).catch(() => {});
    throw e;
  }
}

let exitCode = 0;
try {
  const alice = await tab('alice');
  const bob = await tab('bob', { bridge: true });
  const carol = await tab('carol');

  await step('registration off: sign in only', async () => {
    setRegistration(false);
    await alice.goto(APP);
    await alice.waitFor(visible('#auth-form'), 'sign-in form');
    if (await alice.ev(visible('#auth-toggle'))) throw new Error('sign-up offered with registration off');
    const r = await fetch(`${BASE}/calls-api/v1/register`, { method: 'POST', body: JSON.stringify({ username: ALICE, password: PASSWORD }) });
    if (r.status !== 403) throw new Error(`register answered ${r.status}`);
    await alice.fill('#auth-username', ALICE);
    await alice.fill('#auth-password', PASSWORD);
    await alice.click('#auth-submit');
    // The same for an account that waits after wrong passwords: the server answers both alike.
    await alice.waitFor(`${text('#auth-error')} === 'Wrong username or password. After five wrong tries, wait a few minutes.'`, 'refused');
  });

  await step('registration on: two people sign up', async () => {
    setRegistration(true);
    for (const [t, user] of [[alice, ALICE], [bob, BOB]]) {
      await t.goto(APP);
      await t.waitFor(visible('#auth-toggle'), 'sign-up offered');
      await t.click('#auth-toggle');
      await t.waitFor(`${text('#auth-title')} === 'Create an account'`, 'sign-up form');
      await t.fill('#auth-username', user);
      await t.fill('#auth-password', 'short');
      await t.click('#auth-submit');
      await t.waitFor(`${text('#auth-error')}.includes('8 characters')`, 'short password refused');
      await signIn(t, user);
    }
    const r = await fetch(`${BASE}/calls-api/v1/register`, { method: 'POST', body: JSON.stringify({ username: CAROL, password: PASSWORD }) });
    if (r.status !== 201) throw new Error(`carol: ${r.status}`);
    const again = await fetch(`${BASE}/calls-api/v1/register`, { method: 'POST', body: JSON.stringify({ username: BOB, password: PASSWORD }) });
    if (again.status !== 409) throw new Error(`taken username: ${again.status}`);
    const bridge = await bob.ev('bridgeCalls');
    const session = await bob.ev(`localStorage.getItem('twogether-calls-session')`);
    if (JSON.stringify(bridge) !== JSON.stringify([['registerPush', BASE, session]])) throw new Error(`bridge: ${JSON.stringify(bridge)}`);
  });

  await step('invite link: #u= fills in the username; a phone browser is offered the app', async () => {
    await carol.goto(`${APP}#u=${encodeURIComponent(CAROL)}`);
    await carol.waitFor(visible('#auth-form') + ` && document.getElementById('auth-username').value === ${JSON.stringify(CAROL)}`, 'username filled in');
    if (await carol.ev('location.hash') !== '') throw new Error('the invite stays in the address');
    if (await carol.ev(`document.activeElement.id`) !== 'auth-password') throw new Error('password not focused');
    if (await carol.ev(visible('#open-app'))) throw new Error('app offered on a computer');
    // As the app opens it (?u=, from an intent: URL), other parameters kept.
    await carol.goto(`${APP}?u=${encodeURIComponent(CAROL)}&x=1`);
    await carol.waitFor(`document.getElementById('auth-username').value === ${JSON.stringify(CAROL)} && location.search === '?x=1'`, 'username from ?u=');
    await carol.goto(APP);
    // Arriving while the page is open (the app opens links in the same page).
    await carol.ev(`location.hash = '#u=' + encodeURIComponent(${JSON.stringify(BOB)}); true`);
    await carol.waitFor(`document.getElementById('auth-username').value === ${JSON.stringify(BOB)} && location.hash === ''`, 'second invite');
    const ua = await carol.ev('navigator.userAgent');
    await carol.page.call('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36' });
    // Only the Play app may open it, as any app can claim twogether:// (and a code signs in); without it, its Play page.
    const appLink = (codes) => `intent://${new URL(BASE).host}/calls/?u=${encodeURIComponent(CAROL)}${codes}#Intent;scheme=twogether;package=you.me.twogether;S.browser_fallback_url=${encodeURIComponent('https://play.google.com/store/apps/details?id=you.me.twogether')};end`;
    const href = () => carol.ev(`document.getElementById('open-app').getAttribute('href')`);
    await carol.goto(`${APP}#u=${encodeURIComponent(CAROL)}`);
    await carol.waitFor(visible('#open-app'), 'app offered on Android');
    if (await href() !== appLink('')) throw new Error(`app link ${await href()}, wanted ${appLink('')}`);
    await carol.goto(`${APP}#u=${encodeURIComponent(CAROL)}&code=nope`);
    await carol.waitFor(`${visible('#open-app')} && ${text('#auth-title')} === 'Choose your password'`, 'invite on a phone');
    if (await href() !== appLink('&code=nope')) throw new Error(`app link ${await href()}, wanted ${appLink('&code=nope')}`);
    // A sign-in link in a phone's browser: no password, the app offered, the link not used yet.
    await carol.goto(`${APP}#u=${encodeURIComponent(CAROL)}&signin=nope`);
    await carol.waitFor(`${visible('#open-app')} && !${visible('#auth-password')} && document.activeElement.id === 'auth-submit'`, 'sign-in link on a phone');
    if (await href() !== appLink('&signin=nope')) throw new Error(`app link ${await href()}, wanted ${appLink('&signin=nope')}`);
    await sleep(500);
    if (await carol.ev(text('#auth-error'))) throw new Error('used in the browser');
    // No app for iPhones and iPads, where any app could claim twogether://.
    await carol.page.call('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1' });
    await carol.goto(`${APP}#u=${encodeURIComponent(CAROL)}&signin=again`);
    await carol.waitFor(`${text('#auth-error')}.startsWith('This sign-in link has expired') && document.getElementById('open-app').getAttribute('href') === ${JSON.stringify(appLink('&signin=again'))}`, 'sign-in link on an iPhone');
    if (await carol.ev(visible('#open-app'))) throw new Error('app offered on an iPhone');
    await carol.page.call('Emulation.setUserAgentOverride', { userAgent: ua });
    // Elsewhere it's used at once, without a tap; a used or expired one says so and asks for the password.
    const expired = `${text('#auth-error')}.startsWith('This sign-in link has expired') && ${visible('#auth-password')} && document.activeElement.id === 'auth-password' && location.hash === ''`;
    await carol.goto(`${APP}#u=${encodeURIComponent(CAROL)}&signin=nope`);
    await carol.waitFor(expired, 'sign-in link on a computer');
    // In the app on an Android phone too.
    await carol.page.call('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36' });
    await carol.goto(APP);
    await carol.waitFor(visible('#auth'), 'signed out');
    await carol.ev(`window.TwogetherNative = {}; location.hash = ${JSON.stringify(`#u=${encodeURIComponent(CAROL)}&signin=nope`)}; true`);
    await carol.waitFor(`${expired} && !${visible('#open-app')}`, 'sign-in link in the app');
    await carol.page.call('Emulation.setUserAgentOverride', { userAgent: ua });
    await carol.goto(APP);
    // No connection: the one button tries again with the same link.
    await carol.ev(`window.realFetch = fetch; window.fetch = () => Promise.reject(new TypeError('offline')); location.hash = ${JSON.stringify(`#u=${encodeURIComponent(CAROL)}&signin=nope`)}; true`);
    await carol.waitFor(`${text('#auth-error')}.startsWith("Couldn't reach the server") && ${visible('#auth-submit')} && !${visible('#auth-password')} && document.activeElement.id === 'auth-submit'`, 'sign-in link without a connection');
    await carol.ev(`window.fetch = window.realFetch; true`);
    await carol.click('#auth-submit');
    await carol.waitFor(`${text('#auth-error')}.startsWith('This sign-in link has expired') && ${visible('#auth-password')}`, 'tried again');
  });

  await step('a link opened where a dead session is saved works the first time', async () => {
    // A cold start with what a phone keeps after its session was revoked.
    const coldStart = async (link) => {
      await carol.ev(`localStorage.setItem('twogether-calls-session', 'gone'); localStorage.setItem('twogether-calls-user', ${JSON.stringify(CAROL)}); true`);
      await carol.goto('about:blank');
      await carol.goto(`${APP}#u=${encodeURIComponent(CAROL)}&${link}`);
    };
    const forCarol = `document.getElementById('auth-username').value === ${JSON.stringify(CAROL)} && location.hash === '' && localStorage.getItem('twogether-calls-session') === null`;
    await coldStart('code=nope');
    await carol.waitFor(`${text('#auth-title')} === 'Choose your password' && ${forCarol}`, 'the invite link is followed');
    // A sign-in link too.
    await coldStart('signin=nope');
    await carol.waitFor(`${text('#auth-error')}.startsWith('This sign-in link has expired') && ${forCarol}`, 'the sign-in link is followed');
  });

  await step('sign out, sign in again; the session survives a reload', async () => {
    await alice.click('#settings-button');
    await alice.click('#signout');
    // Asked first: signing out isn't undone by a tap.
    await alice.waitFor(`document.getElementById('confirm-dialog').open && ${text('#confirm-title')} === 'Sign out?' && document.getElementById('confirm-ok').classList.contains('danger')`, 'asked first');
    await alice.click('#confirm-ok');
    await alice.waitFor(visible('#auth-form') + ` && localStorage.getItem('twogether-calls-session') === null`, 'signed out');
    await signIn(alice, ALICE);
    // A wrong current password: the server says only that, also while the account waits.
    await alice.click('#password-button');
    await alice.fill('#old-password', 'not her password');
    await alice.fill('#new-password', 'a new password');
    await alice.ev(`document.getElementById('password-form').requestSubmit(); true`, true);
    await alice.waitFor(`${text('#password-error')} === 'Wrong password. After five wrong tries, wait a few minutes.'`, 'wrong current password');
    await alice.click('#password-dialog .dialog-close');
    await alice.goto(APP);
    await alice.waitFor(visible('#home') + ` && ${text('#settings-username')} === ${JSON.stringify(ALICE)}`, 'still signed in after reload');
    // A device signed in before the rename keeps its session under the old key name.
    await alice.ev(`for (const k of Object.keys(localStorage)) if (k.startsWith('twogether-')) { localStorage.setItem('vchat-' + k.slice(10), localStorage.getItem(k)); localStorage.removeItem(k); } true`);
    await alice.goto(APP);
    await alice.waitFor(visible('#home') + ` && ${text('#settings-username')} === ${JSON.stringify(ALICE)} && !Object.keys(localStorage).some((k) => k.startsWith('vchat-'))`, 'old saved session moved to the new name');
    await carol.goto(APP);
    await signIn(carol, CAROL);
  });

  await step('holding a finger on the app selects no text, but in fields and the version it does', async () => {
    const got = await alice.ev(`['body', '.topbar', '#add-username', '#app-version'].map((q) => getComputedStyle(document.querySelector(q)).userSelect).join()`);
    if (got !== 'none,none,text,text') throw new Error(got);
  });
  await step('contacts by exact username, with presence', async () => {
    // With none yet, a button in the middle asks for the username; then a round one at the bottom corner.
    await alice.waitFor(`${visible('#contacts-empty')} && ${visible('#empty-add')} && !${visible('#add-open')}`, 'no contacts yet');
    await alice.shot('no-contacts');
    await alice.click('#empty-add');
    await alice.fill('#add-username', `nobody-${RUN}`);
    await alice.ev(`document.getElementById('add-form').requestSubmit(); true`, true);
    await alice.waitFor(`${text('#add-error')}.includes('There is no user') && document.getElementById('add-dialog').open`, 'unknown user refused');
    await alice.click('#add-dialog .dialog-close');
    await addContact(alice, BOB);
    const fab = await alice.ev(`(() => { const r = document.getElementById('add-open').getBoundingClientRect(); return !${visible('#contacts-empty')} && r.bottom > innerHeight - 100 && r.right > innerWidth / 2; })()`);
    if (!fab) throw new Error('the add button is not at the bottom right');
    await alice.waitFor(`${contactRow(BOB)}.querySelector('.row-sub').textContent === 'Online' && !!${contactRow(BOB)}.querySelector('.dot.online')`, 'bob online');
    await addContact(bob, ALICE);
    await addContact(carol, BOB);
    await addContact(alice, CAROL);
    // presence follows the event socket
    await carol.goto('about:blank');
    await alice.waitFor(`/^Seen \\d?\\d:\\d\\d/.test(${contactRow(CAROL)}.querySelector('.row-sub').textContent)`, 'carol offline');
    await carol.goto(APP);
    await alice.waitFor(`${contactRow(CAROL)}.querySelector('.row-sub').textContent === 'Online'`, 'carol back online');
    const labels = await alice.ev(`[...${contactRow(BOB)}.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))`);
    if (!labels.includes(`Video call ${BOB}`) || !labels.includes(`Voice call ${BOB}`)) throw new Error(`buttons: ${labels}`);
    // Someone who hasn't made their account yet (as GET contacts says): last, grey, nothing to call.
    const NEW = `aaa-${RUN}`;
    await alice.ev(`contacts.push({ username: ${JSON.stringify(NEW)}, name: '', avatar: 0, online: false, seen: 0, joined: false }); renderContacts(); true`);
    const row = await alice.ev(`(() => { const r = ${contactRow(NEW)}; return { last: r === document.querySelector('#contacts .row:last-child'), grey: r.classList.contains('not-joined'), buttons: r.querySelectorAll('.call-voice, .call-video').length, sub: r.querySelector('.row-sub').textContent }; })()`);
    if (!row.last || !row.grey || row.buttons || row.sub !== 'No account yet') throw new Error(`not joined: ${JSON.stringify(row)}`);
    await alice.ev(`showContact(${JSON.stringify(NEW)}); true`);
    await alice.waitFor(`document.getElementById('contact-dialog').open && !${visible('#contact-voice')} && !${visible('#contact-video')}`, 'no call buttons on their card');
    await alice.click('#contact-dialog .dialog-close');
    await alice.ev(`showContact(${JSON.stringify(BOB)}); true`);
    await alice.waitFor(`${visible('#contact-voice')} && ${visible('#contact-video')}`, "bob's card can call");
    await alice.click('#contact-dialog .dialog-close');
    await alice.ev(`contacts = contacts.filter((c) => c.username !== ${JSON.stringify(NEW)}); renderContacts(); true`);
  });

  let videoCallId;
  await step('video call: rings, is accepted, media flows both ways (phone layout)', async () => {
    await alice.phone();
    await bob.phone();
    for (const t of [alice, bob]) await t.ev(`window.buzzes = []; navigator.vibrate = (ms) => { if (ms) buzzes.push(ms); return true; }; true`);
    await alice.ev(`${contactButton(BOB, 'call-video')}.click(); true`, true);
    await alice.waitFor(visible('#call') + ` && ${text('#call-status')} === 'Ringing…'`, 'alice ringing');
    if (await alice.ev(`buzzes.length`)) throw new Error('a buzz before anyone answered');
    await alice.waitFor(`audioCtx && audioCtx.state === 'running'`, 'ringback tone playing');
    if (!await alice.ev(`document.getElementById('call').classList.contains('preview')`)) throw new Error('no self preview while ringing');
    await bob.waitFor(ringingFrom(ALICE) + ` && ${text('#incoming-kind')} === 'Incoming video call'`, 'bob rings');
    const a11y = await bob.ev(`({ role: document.getElementById('incoming').getAttribute('role'), live: document.getElementById('announcer').textContent, focus: document.activeElement.id })`);
    if (a11y.role !== 'alertdialog' || !a11y.live.includes(ALICE) || a11y.focus !== 'decline') throw new Error(`incoming a11y: ${JSON.stringify(a11y)}`);
    await bob.shot('incoming-phone');
    videoCallId = await alice.ev('current.id');
    // In the app the phone rings, not the page (which would at the media volume); the caller hears how.
    if (!(await bob.ev(`bridgeCalls.map((c) => c.join(':'))`)).includes(`ring:${videoCallId}`) || await bob.ev('!!toneTimer')) throw new Error('the page rang, not the app');
    await alice.waitFor(`${text('#call-alerts')}.includes('The phone is ringing') && ${text('#call-alerts')}.includes('Volume 70%')`, "alice sees how bob's phone rings");
    await bob.click('#accept-video');
    await alice.waitFor(inCall, 'alice in call');
    await bob.waitFor(inCall, 'bob in call');
    // Who called feels that they answered; who answered knows.
    const buzz = [await alice.ev(`buzzes.join()`), await bob.ev(`buzzes.join()`)];
    if (buzz[0] !== '80' || buzz[1] !== '') throw new Error(`buzzes: ${JSON.stringify(buzz)}`);
    if (!(await bob.ev(`bridgeCalls.map((c) => c[0])`)).includes('stopRinging')) throw new Error("the app's ringing wasn't stopped");
    // Answered here: a Ring louder that comes late doesn't ring (the server tells this phone nothing more).
    if (!(await bob.ev(`bridgeCalls.map((c) => c.join(':'))`)).includes(`incomingOver:${videoCallId}`)) throw new Error('the app was not told the call was answered');
    // The tone player is off during the call: on a phone it would take the volume keys.
    await alice.waitFor(`audioCtx.state === 'suspended'`, 'tone player suspended');
    const ra = await mediaFlows(alice, ['audio', 'video']);
    const rb = await mediaFlows(bob, ['audio', 'video']);
    console.log(`     alice received ${JSON.stringify(ra)}, bob received ${JSON.stringify(rb)}`);
    // Real time first: the server reports arrivals (transport-cc) for the sender's delay-based
    // congestion control, and the camera gives up resolution before frame rate.
    const rt = await bob.ev(`(() => { const sdp = Object.values(sc.up)[0].pc.remoteDescription.sdp; return { fb: /a=rtcp-fb:\\d+ transport-cc/.test(sdp), ext: sdp.includes('transport-wide-cc'), hint: localStream.getVideoTracks()[0].contentHint }; })()`);
    if (!rt.fb || !rt.ext || rt.hint !== 'motion') throw new Error(`real-time settings: ${JSON.stringify(rt)}`);
    // Calls send audio with redundancy (RED), and it decodes on the other side.
    // (Chrome's stats name the Opus inside; the sender's first negotiated codec is what it sends.)
    const sent = await bob.ev(`Object.values(sc.up)[0].pc.getSenders().find((x) => x.track && x.track.kind === 'audio').getParameters().codecs[0].mimeType`);
    if (sent !== 'audio/red') throw new Error(`call audio sent as ${sent}, not audio/red`);
    // Video in the best codec both browsers have: AV1, then VP9, then VP8.
    const video = await alice.ev(`(async () => { const s = await Object.values(sc.down)[0].pc.getStats(); let id; s.forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'video' && r.framesDecoded > 0) id = r.codecId; }); return id && s.get(id).mimeType; })()`);
    if (video !== 'video/AV1') throw new Error(`call video received as ${video}, not video/AV1`);
    // A camera sends at most 1 Mbit/s, and its packets reach the other side with their send times:
    // without them Chromium takes large pictures for a slow link, and the speed sinks for no reason.
    const most = await bob.ev(`Object.values(sc.up)[0].pc.getSenders().find((x) => x.track && x.track.kind === 'video').getParameters().encodings[0].maxBitrate`);
    if (most !== 1000000) throw new Error(`the camera's limit is ${most}, not 1000000`);
    const timed = await alice.ev(`/m=video[^]*abs-send-time/.test(Object.values(sc.down)[0].pc.localDescription.sdp)`);
    if (!timed) throw new Error('video comes without send times');
    // When the sound comes to wait longer than the picture, the picture is held back at once, and let go again.
    const held = `Object.values(sc.down)[0].pc.getReceivers().find((x) => x.track.kind === 'video').jitterBufferTarget`;
    await alice.ev(`(() => { const pc = Object.values(sc.down)[0].pc; let n = 0; window.ahead = 700; pc.getStats = async () => { n++; const x = { type: 'inbound-rtp', jitterBufferDelay: n * .1, jitterBufferEmittedCount: n * 2 };
      return new Map([['v', { ...x, kind: 'video', estimatedPlayoutTimestamp: 1e6 + window.ahead }], ['a', { ...x, kind: 'audio', estimatedPlayoutTimestamp: 1e6 }]]); }; return true; })()`);
    await alice.waitFor(`${held} >= 690 && ${held} <= 2000`, 'the picture held back', 5000);
    await alice.ev(`window.ahead = -900; true`); await alice.waitFor(`${held} === null`, 'the picture let go', 5000);
    await alice.ev(`delete Object.values(sc.down)[0].pc.getStats; true`);
    // The timer opens the call's details: what each side sends, in which codecs, and the connection.
    await alice.click('#call-timer');
    await alice.waitFor(`(() => { const d = document.getElementById('call-details'); const t = d.textContent;
      return !d.hidden && /^You: AV1 \\d+×\\d+ \\d+ fps [\\d.]+ [kM]b\\/s · (RED|Opus) /.test(d.children[0].textContent)
        && /: AV1 \\d+×\\d+/.test(d.children[1].textContent) && /Connection: (direct|through the relay) · round trip \\d+ ms/.test(t); })()`, 'call details', 10000);
    await alice.shot('call-details-phone');
    await alice.click('#call-timer');
    if (!(await alice.ev(`document.getElementById('call-details').hidden`))) throw new Error('call details stay open');
    // Picture-in-picture (set by the Android app): only the other side's video.
    const pip = await alice.ev(`(() => { document.documentElement.classList.add('pip');
      const shown = ['.call-controls', '#call-name', '#call-timer', '#local-video'].filter((s) => getComputedStyle(document.querySelector(s)).display !== 'none');
      const remote = getComputedStyle(document.getElementById('remote-video')).display;
      document.documentElement.classList.remove('pip'); return { shown, remote }; })()`);
    if (pip.shown.length || pip.remote === 'none') throw new Error(`picture-in-picture: ${JSON.stringify(pip)}`);
    await alice.waitFor(`(async () => { for (const d of Object.values(sc.down)) { const s = await d.pc.getStats(); let ok = false; s.forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'audio' && r.totalSamplesReceived > 48000 && r.concealedSamples < r.totalSamplesReceived / 4) ok = true; }); if (ok) return true; } return false; })()`, 'RED audio decoded');
    await bob.waitFor(`document.getElementById('call').classList.contains('remote-video') && ${visible('#call-timer')} && /^\\d+:\\d\\d$/.test(${text('#call-timer')})`, 'remote video and a running timer');
    // Remote video full screen, self view in a corner, controls on screen.
    const layout = await bob.ev(`(() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect();
      const v = r('remote-video'), l = r('local-video'), h = r('hangup');
      return { w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth, v: [v.width, v.height], l: [l.left, l.top, l.width], hang: [h.bottom] };
    })()`);
    if (layout.v[0] !== layout.w || layout.v[1] !== layout.h) throw new Error(`remote video not full screen: ${JSON.stringify(layout)}`);
    if (!(layout.l[2] < layout.w * 0.4 && layout.l[0] > layout.w / 2 && layout.l[1] < 100)) throw new Error(`self view not in the corner: ${JSON.stringify(layout)}`);
    if (layout.hang[0] > layout.h || layout.sw > layout.w) throw new Error(`controls off screen: ${JSON.stringify(layout)}`);
    await bob.shot('in-call-phone');
    // One player, so the volume keys set the call's volume: no microphone in the self view (Chromium
    // plays it, silent), and in the app no sound made ready before the microphone was on.
    for (const t of [alice, bob])
      if (await t.ev(`document.getElementById('local-video').srcObject.getTracks().map((x) => x.kind).join()`) !== 'video') throw new Error(`${t.name}: the self view has sound`);
    if (await bob.ev(`audioCtx !== null`)) throw new Error('the app made a sound ready');
    // A tap on the video hides the name and buttons; another brings them back.
    const chrome = `['.call-info', '.call-controls'].map((s) => getComputedStyle(document.querySelector(s)).visibility).join()`;
    const tap = `document.elementFromPoint(innerWidth / 2, innerHeight / 2).click(); true`;
    await bob.ev(tap, true);
    await bob.waitFor(`${chrome} === 'hidden,hidden'`, 'name and buttons hidden');
    // They sink away and spring back past their place, wobbling, then stand where they were.
    const spring = await bob.ev(`(async () => {
      const b = document.getElementById('hangup'), top = () => b.getBoundingClientRect().top, seen = [], scales = new Set();
      const low = top();
      document.elementFromPoint(innerWidth / 2, innerHeight / 2).click();
      for (const end = performance.now() + 1100; performance.now() < end; await new Promise(requestAnimationFrame)) {
        seen.push(top() + b.getBoundingClientRect().height / 2);
        scales.add(getComputedStyle(b).scale);
      }
      return { low, end: top(), over: seen.at(-1) - Math.min(...seen), scales: scales.size, last: getComputedStyle(b).scale };
    })()`, true);
    if (!(spring.low > spring.end + 30 && spring.over > 2 && spring.over < 16 && spring.scales > 5 && spring.last === 'none')) throw new Error(`buttons' motion: ${JSON.stringify(spring)}`);
    await bob.waitFor(`${chrome} === 'visible,visible'`, 'name and buttons back');
    // Someone who asked their device for less motion gets none.
    await bob.page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await bob.ev(tap, true);
    if (await bob.ev(`getComputedStyle(document.getElementById('hangup')).translate`) !== 'none') throw new Error('motion despite prefers-reduced-motion');
    await bob.ev(tap, true);
    await bob.page.call('Emulation.setEmulatedMedia', { features: [] });
    await bob.waitFor(`${chrome} === 'visible,visible'`, 'name and buttons back without motion');
    // The self view can be dragged; it settles in the nearest corner, above the buttons.
    const from = await bob.ev(`(() => { const r = document.getElementById('local-video').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    const mouse = (type, [x, y]) => bob.page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', from);
    for (const p of [[200, 400], [80, 560], [60, 600]]) await mouse('mouseMoved', p);
    await mouse('mouseReleased', [60, 600]);
    await bob.waitFor(`(() => {
      const v = document.getElementById('local-video'), l = v.getBoundingClientRect(), h = document.getElementById('hangup').getBoundingClientRect();
      return v.dataset.corner === 'bl' && Math.abs(l.left - 16) < 1 && l.bottom < h.top && getComputedStyle(v).translate === 'none';
    })()`, 'self view in the bottom left corner');
    await bob.shot('in-call-moved-self-view');
    // A tap on it: big, then just the picture (in the same corner, also tappable), then small again.
    const tapAt = async (sel) => {
      const p = await bob.ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      await mouse('mousePressed', p);
      await mouse('mouseReleased', p);
    };
    const smallW = await bob.ev(`document.getElementById('local-video').getBoundingClientRect().width`);
    await tapAt('#local-video');
    await bob.waitFor(`document.getElementById('call').dataset.self === 'big' && document.getElementById('local-video').getBoundingClientRect().width > ${smallW} * 1.5 && Math.abs(document.getElementById('local-video').getBoundingClientRect().left - 16) < 1`, 'self view big, still in its corner');
    await new Promise((r) => setTimeout(r, 700));
    await bob.shot('in-call-self-view-big');
    await bob.waitFor(`!document.getElementById('call').classList.contains('bare')`, 'the tap left the buttons alone');
    await new Promise((r) => setTimeout(r, 700));
    await tapAt('#local-video');
    await bob.waitFor(`(() => {
      const i = document.getElementById('self-icon'), r = i.getBoundingClientRect();
      const ok = document.getElementById('call').dataset.self === 'icon' && !${visible('#local-video')} && ${visible('#self-icon')} && i.dataset.corner === 'bl' && Math.abs(r.left - 16) < 1 && i.textContent.length > 0;
      if (!ok) window.__diag = JSON.stringify([document.getElementById('call').dataset.self, ${visible('#local-video')}, ${visible('#self-icon')}, i.dataset.corner, r.left, i.textContent]);
      return ok;
    })()`, 'self view as a picture in the same corner').catch(async (e) => { throw new Error(e.message + ' ' + await bob.ev('window.__diag')); });
    await new Promise((r) => setTimeout(r, 700));
    await bob.shot('in-call-self-view-icon');
    await tapAt('#self-icon');
    await bob.waitFor(`document.getElementById('call').dataset.self === 'small' && ${visible('#local-video')} && !${visible('#self-icon')}`, 'self view small again');
    await new Promise((r) => setTimeout(r, 700));
    // Back in a top corner, with the buttons hidden it goes to the very top.
    await bob.ev(`document.getElementById('local-video').dataset.corner = 'tr'; document.getElementById('call').classList.add('bare'); true`);
    await bob.waitFor(`Math.abs(document.getElementById('local-video').getBoundingClientRect().top - 16) < 1`, 'self view at the very top');
    await bob.shot('in-call-self-view-top-bare');
    await bob.ev(`document.getElementById('local-video').dataset.corner = 'bl'; document.getElementById('call').classList.remove('bare'); true`);
    await new Promise((r) => setTimeout(r, 400));
    const bridge = await bob.ev(`bridgeCalls.map((c) => c.join(':'))`);
    if (!bridge.includes('callState:incall:true')) throw new Error(`bridge: ${bridge}`);
  });

  await step('in-call controls: mute, camera off, switch camera', async () => {
    // A word under each button, whole and on the screen; none where the button is hidden.
    const words = `[...document.querySelectorAll('.call-controls .control')].filter((c) => c.offsetWidth).map((c) => { const w = c.lastElementChild, r = w.getBoundingClientRect(), b = c.firstElementChild.getBoundingClientRect();
      return w.scrollWidth <= Math.ceil(r.width) && r.top >= b.bottom && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth ? w.textContent : 'cut: ' + w.textContent; }).join()`;
    await alice.waitFor(`${words} === 'Mute,Camera,Flip,End'`, 'words under the buttons');
    await alice.ev(`window.felt_ = []; Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (n) => { felt_.push(n); return true; } }); true`);
    await alice.click('#mute');
    await alice.waitFor(`document.getElementById('mute').getAttribute('aria-pressed') === 'true' && !localStream.getAudioTracks()[0].enabled && ${words} === 'Unmute,Camera,Flip,End'`, 'muted');
    await alice.click('#mute');
    await alice.click('#camera');
    await alice.waitFor(`document.getElementById('camera').getAttribute('aria-pressed') === 'true' && !localStream.getVideoTracks()[0].enabled && !${visible('#local-video')}`, 'camera off');
    if (await alice.ev(`felt_.join()`) !== '25,25,25') throw new Error(`mute, unmute and camera, felt: ${await alice.ev(`felt_.join()`)}`);
    // Bob sees alice's picture, not black video, and is told her camera is off.
    const call = (cls) => `document.getElementById('call').classList.contains('${cls}')`;
    await bob.waitFor(`${call('peer-camera-off')} && !${call('remote-video')} && ${visible('#call-avatar')} && ${visible('#call-camera-off')} && ${text('#call-camera-off')} === 'Camera off'`, 'bob sees her picture');
    const [timer, chip, mid] = await bob.ev(`[...['#call-timer', '#call-camera-off'].map((s) => document.querySelector(s).getBoundingClientRect().toJSON()), innerWidth / 2]`);
    if (!(chip.top >= timer.bottom && [timer, chip].every((r) => Math.abs((r.left + r.right) / 2 - mid) < 1))) throw new Error(`"Camera off" not under the timer: ${JSON.stringify([timer, chip])}`);
    await bob.shot('peer-camera-off-phone');
    await alice.click('#camera');
    await alice.waitFor(`localStream.getVideoTracks()[0].enabled && ${visible('#local-video')}`, 'camera on');
    await bob.waitFor(`${call('remote-video')} && !${call('peer-camera-off')} && !${visible('#call-camera-off')}`, 'bob sees her video again');
    await alice.click('#flip');
    // One fake camera: it says so and keeps sending video.
    await alice.waitFor(`${toast('no other camera')} || current.facing === 'environment'`, 'camera switched or explained');
    await alice.waitFor(`localStream.getVideoTracks()[0].readyState === 'live'`, 'a live camera');
    // The flashlight: only with the back camera, if it has one; off when the camera is turned off.
    if (await alice.ev(visible('#torch'))) throw new Error('a flashlight without one');
    await alice.ev(`(() => { const v = MediaStreamTrack.prototype; window.realTrack = { getCapabilities: v.getCapabilities, applyConstraints: v.applyConstraints }; window.torches = []; v.getCapabilities = () => ({ torch: true }); v.applyConstraints = async (c) => { torches.push(c.advanced[0].torch); }; updateControls(); return true; })()`);
    if (await alice.ev(`current.facing !== 'environment' && ${visible('#torch')}`)) throw new Error('a flashlight with the front camera');
    await alice.ev(`window.facingWas = current.facing; current.facing = 'environment'; updateControls(); true`);
    await alice.waitFor(visible('#torch'), 'flashlight offered');
    await alice.click('#torch');
    await alice.waitFor(`document.getElementById('torch').getAttribute('aria-pressed') === 'true' && torches.join() === 'true'`, 'flashlight on');
    await alice.waitFor(`getComputedStyle(document.getElementById('torch')).backgroundColor === 'rgb(255, 255, 255)'`, 'flashlight button readable when on');
    await alice.shot('flashlight');
    await alice.click('#camera');
    await alice.waitFor(`torches.join() === 'true,false' && !${visible('#torch')} && !localStream.getVideoTracks()[0].enabled`, 'camera and flashlight off');
    await alice.click('#camera');
    await alice.waitFor(`${visible('#torch')} && document.getElementById('torch').getAttribute('aria-pressed') === 'false'`, 'camera on, flashlight still off');
    await alice.ev(`Object.assign(MediaStreamTrack.prototype, realTrack); current.facing = facingWas; updateControls(); true`);
    await mediaFlows(bob, ['video']);
    // Her picture stops: after a few seconds it's blurred and bob reads why, with the buttons hidden too.
    if (await bob.ev(visible('#still'))) throw new Error('a moving picture said to stand still');
    await holdBack(alice, 'video');
    await bob.ev(`document.getElementById('call').classList.add('bare'); true`);
    await bob.waitFor(`${call('still')} && ${visible('#still')} && ${text('#still')} === 'Waiting for the picture…' && getComputedStyle(document.getElementById('remote-video')).filter.includes('blur')`, 'bob told that the picture is missing', 8000);
    await bob.shot('picture-still-phone');
    await holdBack(alice, 'audio');
    await bob.waitFor(`${text('#still')} === 'Weak connection…'`, 'without sound too: the connection', 8000);
    await letGo(alice);
    await bob.waitFor(`!${call('still')} && !${visible('#still')}`, 'moving again', 8000);
    await bob.ev(`document.getElementById('call').classList.remove('bare'); true`);
    // The app's speaker button: where Flip is while the camera is off; while it's on, the ⋮ menu has it.
    await bob.ev(`nativeAudio({ routes: [{ id: 'e', type: 'earpiece', name: '' }, { id: 's', type: 'speaker', name: '' }], current: 's' }); true`);
    await bob.waitFor(`${words} === 'Mute,Camera,Flip,End' && ${inMenu('#audio-route')}`, 'camera on: Flip, and the sound in the menu');
    await bob.click('#camera');
    await bob.waitFor(`${words} === 'Mute,Camera,Speaker,End' && !${inMenu('#audio-route')} && document.getElementById('speaker').getAttribute('aria-pressed') === 'true'`, 'camera off: Speaker in its place');
    await bob.click('#camera');
    await bob.ev(`nativeAudio(null); true`);
    await bob.waitFor(`${words} === 'Mute,Camera,Flip,End' && document.getElementById('audio-route').hidden`, 'as before');
  });

  await step("a shared screen in a video call: big, the sharer's camera small instead of the self view, in three sizes", async () => {
    const call = (cls) => `document.getElementById('call').classList.contains('${cls}')`;
    const mouse = (type, [x, y]) => bob.page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    // Alice shares her screen: on bob's phone it takes the stage, her camera small where his self view was.
    await alice.ev(`(() => { const c = document.createElement('canvas'), x = c.getContext('2d'); [c.width, c.height] = [640, 360];
      window.fakeScreen = setInterval(() => { x.fillStyle = '#2b5797'; x.fillRect(0, 0, 640, 360); x.fillStyle = '#fff'; x.font = 'bold 44px sans-serif'; x.fillText('Holiday photos ' + new Date().getSeconds(), 32, 190); }, 100);
      shareScreen(current, c.captureStream(10)); return true; })()`);
    const floating = (corner) => `(() => { const s = document.querySelector('#grid .tile.screen'), f = document.querySelector('#grid .tile.float');
      if (!s || !f || document.querySelectorAll('#grid .tile').length !== 2 || ${visible('#local-video')} || ${call('bare')}) return false;
      const a = s.getBoundingClientRect(), b = f.getBoundingClientRect(), h = document.getElementById('hangup').getBoundingClientRect();
      const at = ${JSON.stringify(corner)} === 'tr' ? b.top < 100 && b.left > innerWidth / 2 : f.dataset.corner === 'bl' && Math.abs(b.left - 16) < 1 && b.bottom < h.top;
      return at && a.height > innerHeight / 2 && b.width < innerWidth * .4 && s.querySelector('video').videoWidth === 640 && f.querySelector('video').videoWidth > 0 && !f.classList.contains('no-video')
        && !${visible('#grid .tile.float .tile-name')} && getComputedStyle(f).translate === 'none'; })()`;
    await bob.waitFor(floating('tr'), "alice's screen fills bob's phone, her camera small in the corner, no self view", 20000);
    await bob.shot('screen-share-video-phone');
    // Her camera can be moved off what she shows, like the self view (and the drag doesn't hide the buttons).
    const fromF = await bob.ev(`(() => { const r = document.querySelector('#grid .tile.float').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await mouse('mousePressed', fromF);
    for (const p of [[200, 400], [80, 560], [60, 600]]) await mouse('mouseMoved', p);
    await mouse('mouseReleased', [60, 600]);
    await bob.waitFor(floating('bl'), 'her camera in the bottom left corner');
    // A tap on it, as on the self view: big, then just her picture, then small again, in its corner.
    const tapFloat = async () => {
      const p = await bob.ev(`(() => { const r = document.querySelector('#grid .tile.float').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      await mouse('mousePressed', p);
      await mouse('mouseReleased', p);
    };
    const floatIs = (size, test) => `(() => { const f = document.querySelector('#grid .tile.float'), r = f.getBoundingClientRect(), a = f.querySelector('.tile-avatar').getBoundingClientRect();
      return document.getElementById('call').dataset.float === '${size}' && f.getAnimations({ subtree: true }).length === 0 && Math.abs(r.left - 16) < 1 && !${call('bare')} && ${test}; })()`;
    const floatW = await bob.ev(`document.querySelector('#grid .tile.float').getBoundingClientRect().width`);
    await tapFloat();
    await bob.waitFor(floatIs('big', `r.width > ${floatW} * 1.5 && a.width === 0`), 'her camera big');
    await bob.shot('screen-share-camera-big');
    await tapFloat();
    await bob.waitFor(floatIs('icon', `Math.abs(r.width - 56) < 1 && Math.abs(r.height - 56) < 1 && Math.abs(a.width - 56) < 1 && getComputedStyle(f.querySelector('video')).opacity === '0'`), 'just her picture');
    await bob.shot('screen-share-camera-icon');
    await tapFloat();
    await bob.waitFor(floatIs('small', `Math.abs(r.width - ${floatW}) < 1 && a.width === 0`), 'her camera small again');
    await alice.ev(`stopScreenShare(); clearInterval(fakeScreen); true`);
    await bob.waitFor(`!${call('has-screen')} && !${call('group')} && ${call('remote-video')} && ${visible('#local-video')}`, 'her camera full screen again, the self view back');
  });

  await step('end: both sides leave, history says completed', async () => {
    await bob.ev(`toast('about the call'); true`);
    await alice.click('#hangup');
    await alice.waitFor(idle, 'alice idle');
    if (await alice.ev(`felt_.at(-1)`) !== 25) throw new Error('the end button is not felt'); // the end of a call stops all vibrating first
    const over = `${visible('#again')} && /^Call ended\\n(\\d+ hr )?\\d+ (sec|min)$/.test(${text('#again-text')})`;
    await bob.waitFor(`${idle} && ${over} && !${visible('#again-call')}`, 'bob told, with how long it took');
    if (await bob.ev(visible('#toast'))) throw new Error('a message about the call outlived it');
    if (!await bob.ev(`(() => { toast('new'); const a = $('toast').getBoundingClientRect(), b = $('again').getBoundingClientRect(); hideToast(); return a.height > 0 && a.bottom <= b.top; })()`)) throw new Error('a message over the "Call ended" card');
    await bob.shot('call-over-phone');
    for (const t of [alice, bob]) {
      const h = (await history(t))[0];
      if (h.id !== videoCallId || h.status !== 'completed' || !h.answered || !h.ended || !h.video) throw new Error(`${t.name}: ${JSON.stringify(h)}`);
    }
    const bridge = await bob.ev(`bridgeCalls.map((c) => c.join(':'))`);
    if (bridge.at(-1) !== 'callState:idle:true') throw new Error(`bridge: ${bridge}`);
    await alice.page.call('Emulation.clearDeviceMetricsOverride');
  });

  await step('call again: offered to who hung up, for a while; not to the other side, nor after a call that was never answered', async () => {
    const offered = visible('#again-call');
    await alice.ev(`${contactButton(BOB, 'call-video')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    await bob.click('#accept-video');
    for (const t of [alice, bob]) await t.waitFor(`current?.state === 'active'`, `${t.name} in the call`);
    await alice.phone();
    await alice.click('#hangup');
    await alice.waitFor(`${offered} && ${text('#again-text')}.includes('ended') && ${idle}`, 'call again offered');
    await sleep(700); // its wobble
    await alice.shot('call-again-phone');
    await bob.waitFor(idle, 'bob idle');
    if (await bob.ev(offered)) throw new Error('offered to the other side');
    // Bob is in simple mode now: one large button to answer, with video as she called.
    await bob.ev(`setSimple(true); true`);
    await bob.phone();
    await alice.click('#again-call');
    await bob.waitFor(`${ringingFrom(ALICE)} && ${text('#incoming-kind')} === 'Incoming video call'`, 'bob rings again');
    const answers = await bob.ev(`[...document.querySelectorAll('.incoming .round.ok')].filter((b) => b.offsetWidth).map((b) => [b.id, getComputedStyle(b, '::after').content, b.nextElementSibling.offsetWidth, b.offsetWidth > 200, ${tappable('#accept-video')}].join()).join('|')`);
    if (answers !== 'accept-video,"Answer",0,true,true') throw new Error(`simple mode's buttons: ${answers}`);
    await bob.shot('incoming-simple-phone');
    if (!await bob.ev(`appSimple`)) throw new Error('the app was not told of simple mode');
    await bob.ev(`setSimple(false); true`);
    if (await alice.ev(offered)) throw new Error('still offered in the call');
    await alice.click('#hangup'); // not answered yet
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    if (await alice.ev(offered)) throw new Error('offered for a call nobody answered');
    // It goes by itself.
    await alice.ev(`$('again').hidden = false; againTimer = setTimeout(hideAgain, 300); true`);
    await alice.waitFor(`!${visible('#again')}`, 'gone');
    await alice.page.call('Emulation.clearDeviceMetricsOverride');
  });

  // Each of these was a complaint or a fault found while looking into one, and failed before it was mended.
  const callIs = (cls) => `document.getElementById('call').classList.contains('${cls}')`;
  const camera = `localStream.getVideoTracks()[0]`;
  const cameraIs = (on) => `document.getElementById('camera').getAttribute('aria-pressed') === '${!on}'`;
  const turnsCamera = async (t, on) => { if (!(await t.ev(cameraIs(on)))) await t.click('#camera'); await t.waitFor(cameraIs(on), `${t.name}: camera ${on ? 'on' : 'off'}`); };
  const bobSeesHer = async (what) => { await bob.waitFor(`${callIs('remote-video')} && !${callIs('peer-camera-off')} && !${callIs('still')}`, what, 12000); await mediaFlows(bob, ['video']); };
  // Her own picture: there, not black, and moving.
  const seesHerself = async (what) => {
    const look = `(() => { const v = document.getElementById('local-video'), c = document.createElement('canvas'), g = c.getContext('2d'); c.width = c.height = 64; if (!v.offsetWidth || !v.videoWidth) return null; g.drawImage(v, 0, 0, 64, 64); return [...g.getImageData(0, 0, 64, 64).data]; })()`;
    let light, moves, before;
    for (let i = 0; i < 40; i++) {
      const now = await alice.ev(look);
      light = now ? now.reduce((sum, x, k) => sum + (k % 4 === 3 ? 0 : x), 0) / (64 * 64 * 3) : 0;
      moves = !!now && !!before && now.some((x, k) => Math.abs(x - before[k]) > 40);
      if (light > 10 && moves) return;
      before = now;
      await sleep(200);
    }
    throw new Error(`${what}: her own picture is ${light > 10 ? 'standing still' : 'black'}`);
  };

  await step('another video call, for the camera', async () => {
    await alice.ev(`${contactButton(BOB, 'call-video')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    await bob.click('#accept-video');
    for (const t of [alice, bob]) { await t.phone(); await mediaFlows(t, ['audio', 'video']); }
    await seesHerself('in the call');
  });

  await step('camera off: no picture is sent, not even a black one', async () => {
    const pictures = `(async () => { let n = 0; for (const u of Object.values(sc.up)) (await u.pc.getStats()).forEach((r) => { if (r.type === 'outbound-rtp' && r.kind === 'video') n += r.packetsSent; }); return n; })()`;
    await turnsCamera(alice, false);
    await sleep(500);
    const before = await alice.ev(pictures);
    await sleep(1500);
    const sent = await alice.ev(pictures) - before;
    if (sent) throw new Error(`a camera that's off sent ${sent} packets in 1.5 s`);
  });

  await step('camera off: the call\'s details say so, without a picture\'s numbers', async () => {
    await turnsCamera(alice, false);
    for (const [t, line] of [[alice, 0], [bob, 1]]) {
      await t.click('#call-timer');
      await t.waitFor(`/: Camera off · (RED|Opus) \\d/.test(document.getElementById('call-details').children[${line}]?.textContent)`, `${t.name}: "Camera off" in the details`, 5000);
      await t.click('#call-timer');
    }
  });

  await step('both cameras off: the call\'s details stand under the time, in the middle, not beside it', async () => {
    for (const t of [alice, bob]) await turnsCamera(t, false);
    await bob.waitFor(callIs('peer-camera-off'), 'both cameras off');
    await bob.click('#call-timer');
    await bob.waitFor(`document.getElementById('call-details').children.length === 3`, 'the details');
    // As wide as a line can be: short and long numbers alike.
    for (const line of ['Opus 9 kb/s', 'AV1 720×1280 3 fps 11 kb/s · Opus 67 kb/s']) {
      const [time, box, mid] = await bob.ev(`(() => { document.querySelector('#call-details p:nth-child(2)').textContent = ${JSON.stringify(line)};
        return [...['#call-timer', '#call-details'].map((s) => document.querySelector(s).getBoundingClientRect().toJSON()), innerWidth / 2]; })()`);
      if (box.top < time.bottom) throw new Error(`the details (${box.left} to ${box.right}) are beside the time (${time.left} to ${time.right})`);
      for (const r of [time, box]) if (Math.abs((r.left + r.right) / 2 - mid) >= 1) throw new Error(`not in the middle: ${JSON.stringify([time, box])}`);
    }
    await bob.shot('call-details-both-cameras-off');
    await bob.click('#call-timer');
    for (const t of [alice, bob]) await turnsCamera(t, true);
    await bobSeesHer('bob sees her again');
  });

  await step('the connection drops while the camera is off: still "Camera off", and her picture once it\'s on', async () => {
    await turnsCamera(alice, false);
    await alice.ev(`window.wasSc = sc; sc.socket.close(); true`);
    await alice.waitFor(`sc && sc !== wasSc && Object.values(sc.up).length && Object.values(sc.down).length`, 'alice back in the call', 15000);
    await bob.waitFor(`${callIs('peer-camera-off')} && ${visible('#call-camera-off')} && ${visible('#call-avatar')}`, 'still "Camera off" after connecting again', 15000);
    await mediaFlows(bob, ['audio']);
    await alice.click('#camera');
    await bobSeesHer('bob sees her after connecting again');
    await seesHerself('camera on');
  });

  await step('"Flip" keeps the size of the picture', async () => {
    await bob.ev(`${camera}.stop(); true`); // the same pretend camera: opened by nobody else, it has the size asked for
    await sleep(500);
    await alice.click('#flip');
    await alice.waitFor(`${toast('no other camera')} && ${camera}.readyState === 'live'`, 'the only camera, opened again');
    const width = await alice.ev(`${camera}.getSettings().width`);
    if (width !== 1280) throw new Error(`a picture ${width} wide after Flip, not 1280`);
    for (const on of [false, true]) await turnsCamera(bob, on);
  });

  // Android gives the camera to the app that asks last, and tells the page nothing: the track stays, without pictures.
  await step('her picture went to 0, then she turned the camera off and on: not black', async () => {
    await alice.ev(`${camera}.stop(); true`);
    await sleep(1500);
    for (const on of [false, true]) await turnsCamera(alice, on);
    await seesHerself('camera off and on');
    await bobSeesHer('bob sees her too');
  });

  await step('another app had the camera: opened again by itself, but not from the small window', async () => {
    await alice.ev(`document.documentElement.classList.add('pip'); window.lost = ${camera}; lost.stop(); true`);
    await sleep(7000);
    if (await alice.ev(`${camera} !== lost`)) throw new Error('the camera taken back from the other app');
    await alice.ev(`document.documentElement.classList.remove('pip'); true`);
    await seesHerself('back in the app');
    await bobSeesHer('bob sees her again');
  });

  await step('another app had the camera: opened again from the small window once the app says it\'s free, and tried again if it can\'t be', async () => {
    await alice.ev(`window.free = false; window.TwogetherNative = { cameraFree: () => window.free }; document.documentElement.classList.add('pip'); window.lost = ${camera}; lost.stop(); true`);
    try {
      await sleep(7000);
      if (await alice.ev(`${camera} !== lost`)) throw new Error('the camera taken back from the other app');
      // It's taken again in the very moment it's opened: she isn't shown as off, and it's tried again.
      await alice.ev(`window.gum = navigator.mediaDevices.getUserMedia; window.tries = 0; navigator.mediaDevices.getUserMedia = async () => { tries++; throw new Error('Could not start video source'); }; window.free = true; true`);
      await alice.waitFor(`tries >= 2 && ${cameraIs(true)}`, 'tried again, and not off', 15000);
      await alice.ev(`navigator.mediaDevices.getUserMedia = gum; true`);
      await alice.waitFor(`${camera} !== lost && ${camera}.readyState === 'live'`, 'opened again in the small window', 10000);
      await bobSeesHer('bob sees her, and she is still in the other app');
    } finally {
      await alice.ev(`if (window.gum) navigator.mediaDevices.getUserMedia = gum; delete window.TwogetherNative; document.documentElement.classList.remove('pip'); true`);
    }
  });

  await step('another app keeps the camera: it says so and is off for both, and works later', async () => {
    await alice.ev(`window.gum = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = async () => { throw new Error('Could not start video source'); }; ${camera}.stop(); true`);
    try {
      await alice.waitFor(`${toast('Could not start video source')} && ${cameraIs(false)} && !${visible('#local-video')}`, 'the camera said to be off', 10000);
      await bob.waitFor(callIs('peer-camera-off'), 'off for bob too');
      await alice.click('#camera');
      await alice.waitFor(`${toast('Could not start video source')} && ${cameraIs(false)}`, 'still off');
    } finally {
      await alice.ev(`navigator.mediaDevices.getUserMedia = gum; true`);
    }
    await alice.click('#camera');
    await seesHerself('free again');
    await bobSeesHer('bob sees her at last');
  });

  await step('the webcam was unplugged: camera on takes the one that is left', async () => {
    await alice.ev(`(() => { const v = ${camera}; v.getSettings = () => ({ deviceId: 'unplugged' }); v.stop(); return true; })()`);
    for (const on of [false, true]) await turnsCamera(alice, on);
    await seesHerself('with the other camera');
    await bobSeesHer('bob sees her with it');
    await alice.click('#hangup');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    await alice.page.call('Emulation.clearDeviceMetricsOverride');
  });

  await step('a rejoin refused for too many connections is tried again, and the call goes on', async () => {
    await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    await bob.click('#accept-voice');
    for (const t of [alice, bob]) await t.waitFor(inCall, `${t.name} in call`);
    // alice's places (max-clients-per-user, 4 an account): her page and three more connections.
    const { group, token } = await alice.ev('({ group: current.group, token: current.token })');
    const others = [];
    let refused = null;
    while (!refused && others.length < 4) {
      const c = await galeneJoin(group, ALICE, token);
      if (c.joined) others.push(c.ws); else { refused = c.why; c.ws.close(); }
    }
    try {
      if (!refused) {
        console.log('     skipped: this server has no limit per account (max-clients-per-user)');
        return;
      }
      if (refused !== 'too many connections') throw new Error(`refused: ${refused}`);
      // Her network changes: her connection goes, and an old one of hers (here a new one) holds its place.
      const held = others.length;
      await alice.ev(`sc.socket.close(); true`);
      for (const end = Date.now() + 1800; others.length === held && Date.now() < end;) {
        const c = await galeneJoin(group, ALICE, token);
        if (c.joined) others.push(c.ws); else c.ws.close();
      }
      if (others.length === held) throw new Error('her place was not taken in time');
      // Refused, she tries again, still in the call, with no message from the server.
      await alice.waitFor(`current && current.refusals >= 2 && ${text('#call-status')} === 'Reconnecting…' && !${visible('#toast')}`, 'refused twice, still in the call', 15000);
      // A place comes free: she's back, and they hear each other again.
      others.shift().close();
      await alice.waitFor(`current && current.refusals === 0 && !!sc && !!sc.group`, 'back in the call', 15000);
      await mediaFlows(bob, ['audio']);
      await mediaFlows(alice, ['audio']);
    } finally {
      for (const ws of others) ws.close();
      await alice.click('#hangup');
      for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    }
  });

  await step('decline', async () => {
    // The photo she taps grows into the call: from its place in the list, in a circle that opens. Held halfway to see it.
    const grown = await alice.ev(`(() => { const row = ${contactRow(BOB)}.querySelector('.avatar').getBoundingClientRect();
      ${contactButton(BOB, 'call-voice')}.click();
      const run = (e) => e.getAnimations().find((a) => a.effect.getKeyframes().some((k) => k.clipPath || k.translate));
      const photo = document.getElementById('call-avatar'), both = [run(document.getElementById('call')), run(photo)];
      if (both.some((a) => !a)) return 'not running';
      for (const a of both) { a.pause(); a.currentTime = 0; }
      const at = photo.getBoundingClientRect(), off = Math.max(Math.abs(at.left - row.left), Math.abs(at.top - row.top), Math.abs(at.width - row.width));
      for (const a of both) a.currentTime = 90;
      window.growing = both;
      return off < 1 ? 'from her row' : 'off by ' + off; })()`, true);
    if (grown !== 'from her row') throw new Error(`the growing photo: ${grown}`);
    await alice.shot('call-grows');
    await alice.ev(`for (const a of growing) a.play(); true`);
    await alice.waitFor(`growing.every((a) => a.playState === 'finished')`, 'grown');
    await bob.waitFor(ringingFrom(ALICE) + ` && ${text('#incoming-kind')} === 'Incoming voice call' && !${visible('#accept-video')}`, 'bob rings (voice: no video button)');
    // A message from before (a call that just ended) doesn't cover the buttons or their words.
    if (!(await bob.ev(`(() => { toast('Call ended'); const a = document.getElementById('toast').getBoundingClientRect(), b = document.querySelector('.ring-actions').getBoundingClientRect(); return a.height > 0 && a.bottom < b.top; })()`))) throw new Error('a message covers the answer buttons');
    await bob.shot('incoming-with-message');
    await bob.click('#decline');
    await bob.waitFor(idle, 'bob idle');
    await alice.waitFor(idle + ` && ${toast('declined')}`, 'alice told');
    if ((await history(alice))[0].status !== 'declined') throw new Error('history');
    const id = (await history(alice))[0].id;
    if (!(await bob.ev(`bridgeCalls.map((c) => c.join(':'))`)).includes(`incomingOver:${id}`)) throw new Error('the app was not told the call was declined');
  });

  await step('an incoming call closes an open dialog, so it can be answered', async () => {
    await bob.click('#add-open');
    await bob.waitFor(visible('#add-dialog'), 'a dialog open');
    await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(`${ringingFrom(ALICE)} && !document.querySelector('dialog[open]') && ${tappable('#decline')} && ${tappable('#accept-voice')}`, 'bob rings, the dialog gone');
    await bob.click('#decline');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
  });

  await step('cancel: the caller hangs up while it rings', async () => {
    await alice.ev(`${contactButton(BOB, 'call-video')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    await alice.waitFor(`${text('#call-status')} === 'Ringing…' && document.getElementById('hangup').getAttribute('aria-label') === 'Cancel call'`, 'cancel button');
    await alice.click('#hangup');
    await alice.waitFor(idle, 'alice idle');
    await bob.waitFor(idle, 'bob stops ringing');
    if ((await history(bob))[0].status !== 'cancelled') throw new Error('history');
  });

  await step(`missed: nobody answers for ${RING_TIMEOUT}s`, async () => {
    await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    await alice.waitFor(idle + ` && ${toast('No answer')}`, 'alice: no answer', (RING_TIMEOUT + 8) * 1000);
    await bob.waitFor(idle, 'bob stops ringing');
    const h = (await history(bob))[0];
    if (h.status !== 'missed' || h.direction !== 'in') throw new Error(JSON.stringify(h));
  });

  await step('busy: a third person calls someone who is ringing', async () => {
    await alice.ev(`${contactButton(BOB, 'call-video')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    await carol.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await carol.waitFor(`${text('#call-status')}.includes('on another call')`, 'carol told bob is busy');
    await carol.waitFor(idle, 'carol back');
    if ((await history(carol))[0].status !== 'busy') throw new Error('carol history');
    if (await bob.ev(`${text('#incoming-name')}`) !== ALICE) throw new Error('bob rings for someone else');
    // Bob calls alice at that very moment: that answers her call, with his camera off as he chose voice.
    await bob.ev(`startCall(${JSON.stringify(ALICE)}, false)`, true);
    for (const t of [alice, bob]) await t.waitFor(`${inCall} && !${visible('#incoming')} && !${visible('#waiting')}`, `${t.name} in the call`);
    await mediaFlows(bob, ['audio', 'video']);
    if (await bob.ev(`localStream.getVideoTracks().length`)) throw new Error("bob's camera on in a voice call");
    await bob.click('#hangup');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    // Both in the same moment: whoever comes second answers, here before the first one's page has the
    // server's reply to its own call.
    for (const t of [alice, bob]) await t.ev(`window.realApi = api; api = async (...a) => { const r = await realApi(...a); if (a[0] + a[1] === 'POSTcalls') await new Promise((go) => setTimeout(go, 700)); return r; }; true`);
    await Promise.all([[alice, BOB], [bob, ALICE]].map(([t, name]) => t.ev(`startCall(${JSON.stringify(name)}, true)`, true)));
    for (const t of [alice, bob]) await t.waitFor(`${inCall} && !${visible('#incoming')} && !${visible('#waiting')}`, `${t.name} in the call both started`);
    for (const t of [alice, bob]) await t.ev(`api = realApi; true`);
    await alice.click('#hangup');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle again`);
    const [ours, theirs] = [await history(alice), await history(bob)];
    if ([0, 1].some((i) => ours[i].id !== theirs[i].id || ours[i].status !== 'completed' || theirs[i].status !== 'completed'))
      throw new Error(`calling each other: ${JSON.stringify([ours.slice(0, 2), theirs.slice(0, 2)])}`);
  });

  let groupCallId;
  await step('adding people: alice adds carol to a video call with bob; all three see and hear each other', async () => {
    await carol.phone();
    await alice.ev(`${contactButton(BOB, 'call-video')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    if (await alice.ev(inMenu('#add-person'))) throw new Error('can add before the call is answered');
    await bob.click('#accept-video');
    await alice.waitFor(`${inCall} && ${inMenu('#add-person')}`, 'alice in the call, can add someone');
    // The ⋮ button at the top, as in WhatsApp; the self view below it.
    await alice.waitFor(`(() => { const a = document.getElementById('call-menu-button').getBoundingClientRect(), v = document.getElementById('local-video').getBoundingClientRect();
      return a.bottom < 120 && (a.bottom <= v.top || a.right <= v.left); })()`, 'the menu button at the top, clear of the self view once it has slid to its corner', 3000);
    groupCallId = await alice.ev('current.id');
    await fromMenu(alice, '#add-person');
    await alice.waitFor(`${visible('#add-person-dialog')} && [...document.querySelectorAll('#add-person-list .pick')].map((b) => b.dataset.username).join() === ${JSON.stringify(CAROL)}`, 'only carol offered');
    await alice.ev(`document.querySelector('#add-person-list .pick').click(); true`, true);
    await carol.waitFor(`${ringingFrom(ALICE)} && ${text('#incoming-kind')} === 'Group video call' && ${text('#incoming-with')} === ${JSON.stringify(`with ${BOB}`)}`, 'carol rings, bob named');
    await bob.waitFor(`document.getElementById('call').classList.contains('group') && ${text('#grid .tile.ringing .tile-name')} === ${JSON.stringify(`Ringing ${CAROL}…`)}`, 'bob sees carol ringing');
    await carol.shot('incoming-group-phone');
    await carol.click('#accept-video');
    const both = `(document.getElementById('call').classList.contains('group') && document.getElementById('remote-video').srcObject === null
      && document.querySelectorAll('#grid .tile').length === 2 && !document.querySelector('#grid .tile.ringing')
      && [...document.querySelectorAll('#grid .tile video')].every((v) => v.videoWidth > 0 && !v.paused))`;
    for (const t of [alice, bob, carol]) await t.waitFor(both, `${t.name} sees both others`, 20000);
    await mediaFlows(carol, ['audio', 'video']);
    const names = await carol.ev(`[...document.querySelectorAll('#grid .tile-name')].map((n) => n.textContent).sort().join()`);
    if (names !== [ALICE, BOB].sort().join()) throw new Error(`carol's tiles: ${names}`);
    if (await carol.ev(text('#call-name')) !== [ALICE, BOB].join(', ') && await carol.ev(text('#call-name')) !== [BOB, ALICE].join(', ')) throw new Error('call title');
    // A ring around who is talking (the test's microphones beep), none for who is muted.
    const talking = (name) => `[...document.querySelectorAll('#grid .tile')].find((x) => x.querySelector('.tile-name').textContent === ${JSON.stringify(name)}).classList.contains('talking')`;
    await carol.waitFor(`${talking(ALICE)} && ${talking(BOB)}`, 'carol sees both talking', 8000);
    await alice.shot('group-call-phone');
    await bob.click('#mute');
    await carol.waitFor(`${talking(ALICE)} && !${talking(BOB)}`, 'carol sees only alice talking', 8000);
    await bob.click('#mute');
    // Bob's picture stops: said on his tile alone.
    const stills = `[...document.querySelectorAll('#grid .tile')].map((x) => x.querySelector('.tile-name').textContent + ':' + x.dataset.still + ':' + (getComputedStyle(x, '::before').content !== 'none' && x.classList.contains('still'))).sort().join('|')`;
    await holdBack(bob, 'video');
    await carol.waitFor(`${stills} === ${JSON.stringify([`${ALICE}::false`, `${BOB}:Waiting for the picture…:true`].sort().join('|'))}`, "bob's tile says so", 8000);
    await carol.shot('group-picture-still-phone');
    await letGo(bob);
    await carol.waitFor(`!document.querySelector('#grid .tile.still')`, 'moving again', 8000);
  });

  await step('adding people: one leaves and the others go on; an add declined; hanging up ends it', async () => {
    // The server says someone left a moment before their connection goes: not named for that,
    // however long they were in the call (the page's clock is a minute ahead while it's checked).
    if (await alice.ev(`(() => { const all = current.members, now = Date.now; Date.now = () => now() + 60000;
      handleEvent({type: 'members', id: current.id, members: all.filter((m) => m.username !== ${JSON.stringify(CAROL)})});
      const named = ${text('#call-alerts')}.includes('listening in'); handleEvent({type: 'members', id: current.id, members: all}); Date.now = now; return named; })()`))
      throw new Error('someone who just left was named as listening in');
    // Carol's list of calls, asked for as she hangs up, comes only once she rings again.
    await carol.ev(`window.realApi = api; window.late = []; api = async (...a) => { const r = await realApi(...a); if (a.join() === 'GET,calls') await new Promise((go) => late.push(go)); return r; }; true`);
    await carol.click('#hangup');
    await carol.waitFor(idle, 'carol out');
    for (const t of [alice, bob])
      await t.waitFor(`${inCall} && !document.getElementById('call').classList.contains('group') && document.getElementById('call').classList.contains('remote-video')`, `${t.name} back to two`, 15000);
    await fromMenu(alice, '#add-person');
    await alice.waitFor(visible('#add-person-dialog'), 'picker');
    await alice.ev(`document.querySelector('#add-person-list .pick').click(); true`, true);
    await carol.waitFor(visible('#incoming'), 'carol rings again');
    if (!await carol.ev(`api = realApi; late.forEach((go) => go()); late.length`)) throw new Error('no list was on its way');
    await sleep(200);
    if (!await carol.ev(visible('#incoming'))) throw new Error('an old list of calls took the new ring away');
    await carol.click('#decline');
    await alice.waitFor(`${inCall} && !document.getElementById('call').classList.contains('group')`, 'still two after the decline');
    await bob.click('#hangup');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    const c = (await history(carol)).find((x) => x.id === groupCallId);
    if (c.status !== 'declined' || c.peer !== ALICE) throw new Error(`carol's history: ${JSON.stringify(c)}`);
    const a = (await history(alice)).find((x) => x.id === groupCallId);
    if (a.status !== 'completed' || a.with?.[0]?.username !== CAROL) throw new Error(`alice's history: ${JSON.stringify(a)}`);
    await alice.waitFor(`[...document.querySelectorAll('#history .row')].find((r) => r.dataset.id === ${JSON.stringify(groupCallId)})?.querySelector('.row-title').textContent.includes(${JSON.stringify(`+ ${CAROL}`)})`, 'Recent names carol');
  });

  await step('voice call: audio both ways, the camera off until turned on, then seen by the other side', async () => {
    await bob.ev(`${contactButton(ALICE, 'call-voice')}.click(); true`, true);
    await alice.waitFor(ringingFrom(BOB) + ` && ${text('#incoming-kind')} === 'Incoming voice call'`, 'alice rings');
    await alice.click('#accept-voice');
    await alice.waitFor(inCall, 'alice in call');
    await bob.waitFor(inCall, 'bob in call');
    for (const t of [alice, bob]) {
      const r = await mediaFlows(t, ['audio']);
      if (r.video) throw new Error(`${t.name}: video in a voice call`);
      const s = await t.ev(`({ local: localStream.getVideoTracks().length, cam: ${visible('#camera')}, off: document.getElementById('camera').getAttribute('aria-pressed') === 'true', avatar: ${visible('#call-avatar')}, remote: document.getElementById('call').classList.contains('remote-video') })`);
      if (s.local || !s.cam || !s.off || !s.avatar || s.remote) throw new Error(`${t.name}: ${JSON.stringify(s)}`);
    }
    if (!(await bob.ev(`bridgeCalls.map((c) => c.join(':'))`)).includes('callState:incall:false')) throw new Error('bridge: voice call not flagged');
    await bob.shot('voice-call-phone');
    // Bob turns his camera on: alice sees him; his app is told the call has video now.
    await bob.click('#camera');
    await bob.waitFor(`localStream.getVideoTracks().length === 1 && document.getElementById('camera').getAttribute('aria-pressed') === 'false' && document.getElementById('call').classList.contains('local-video')`, 'bob camera on');
    await mediaFlows(alice, ['audio', 'video']);
    await alice.waitFor(`document.getElementById('call').classList.contains('remote-video')`, 'alice sees bob');
    if (!(await bob.ev(`bridgeCalls.map((c) => c.join(':'))`)).includes('callState:incall:true')) throw new Error('bridge: video not flagged');
    await alice.shot('voice-call-their-camera-on');
    // Off again: alice sees his picture instead of black video.
    await bob.click('#camera');
    await alice.waitFor(`document.getElementById('call').classList.contains('peer-camera-off')`, 'alice: his camera off');
    await bob.click('#hangup');
    await alice.waitFor(idle, 'alice idle');
    await bob.waitFor(idle, 'bob idle');
    const h = (await history(alice))[0];
    if (h.status !== 'completed' || h.video || h.direction !== 'in') throw new Error(JSON.stringify(h));
  });

  await step('app: speaker button, audio output choice', async () => {
    // The app's side of the bridge: two routes to start with.
    await bob.ev(`window.routeState = { routes: [{ id: 'e', type: 'earpiece', name: '' }, { id: 's', type: 'speaker', name: '' }], current: 'e' };
      Object.assign(TwogetherNative, {
        audioRoutes: () => { bridgeCalls.push(['audioRoutes']); nativeAudio(routeState); },
        setAudioRoute: (id) => { bridgeCalls.push(['setAudioRoute', id]); routeState.current = id; nativeAudio(routeState); },
      }); true`);
    const routes = `[...document.querySelectorAll('#audio-list .pick')].map((b) => b.textContent + ':' + b.getAttribute('aria-checked')).join()`;
    await bob.ev(`${contactButton(ALICE, 'call-voice')}.click(); true`, true);
    await alice.waitFor(ringingFrom(BOB), 'alice rings');
    await alice.click('#accept-voice');
    // One tap, on and off.
    const speaker = (on) => `${visible('#speaker')} && ${text('#speaker-word')} === 'Speaker' && document.getElementById('speaker').getAttribute('aria-pressed') === '${on}'`;
    await bob.waitFor(`${inCall} && ${speaker(false)} && !${inMenu('#audio-route')}`, 'a speaker button, off');
    if (await alice.ev(`!document.getElementById('audio-route').hidden || ${visible('#speaker')}`)) throw new Error('a browser without the app has an audio output choice');
    await bob.click('#speaker');
    await bob.waitFor(`bridgeCalls.at(-1).join() === 'setAudioRoute,s' && ${speaker(true)}`, 'speaker on');
    await bob.shot('speaker-phone');
    await bob.click('#speaker');
    await bob.waitFor(`bridgeCalls.at(-1).join() === 'setAudioRoute,e' && ${speaker(false)}`, 'speaker off');
    await bob.click('#speaker');
    // A Bluetooth headset connects: a choice of three.
    await bob.ev(`routeState.routes.push({ id: 'b', type: 'bluetooth', name: 'Buds' }); nativeAudio(routeState); true`);
    await bob.click('#speaker');
    await bob.waitFor(`${visible('#audio-dialog')} && ${routes} === 'Phone:false,Speaker:true,Buds:false'`, 'three routes, the speaker chosen');
    await bob.ev(`document.querySelectorAll('#audio-list .pick')[2].click(); true`, true);
    await bob.waitFor(`!document.getElementById('audio-dialog').open && bridgeCalls.at(-1).join() === 'setAudioRoute,b' && ${text('#speaker-word')} === 'Bluetooth' && document.getElementById('speaker').getAttribute('aria-label') === 'Audio output: Buds'`, 'Bluetooth chosen');
  });

  await step('sharing the screen from the app (view only); a desktop browser can share too', async () => {
    // The Android app: 320×640 frames over a message port.
    // Like a phone's settings screen, with a clock that keeps the frames coming.
    await bob.ev(`window.drawn = []; Object.assign(TwogetherNative, {
        startScreenShare: () => {
          bridgeCalls.push(['startScreenShare']);
          const ch = new MessageChannel(), c = document.createElement('canvas'), x = c.getContext('2d');
          [c.width, c.height] = [320, 640];
          let n = 0;
          window.screenPort = ch.port1;
          window.postMessage('twogether-screen', '*', [ch.port2]);
          window.screenTimer = setInterval(() => {
            x.fillStyle = '#f2f2f7'; x.fillRect(0, 0, 320, 640);
            x.fillStyle = '#111'; x.font = '13px sans-serif'; x.fillText('12:' + String(n++ % 60).padStart(2, '0'), 14, 20);
            x.font = 'bold 26px sans-serif'; x.fillText('Settings', 16, 70);
            ['Wi-Fi', 'Bluetooth', 'Sound & vibration', 'Display', 'Battery', 'Apps', 'Accessibility'].forEach((s, i) => {
              x.fillStyle = '#fff'; x.fillRect(12, 96 + i * 62, 296, 54);
              x.fillStyle = ['#0a84ff', '#5e5ce6', '#ff375f', '#ff9f0a', '#30d158', '#64d2ff', '#0a84ff'][i]; x.fillRect(24, 110 + i * 62, 26, 26);
              x.fillStyle = '#111'; x.font = '16px sans-serif'; x.fillText(s, 64, 129 + i * 62);
            });
            ch.port1.postMessage(c.toDataURL('image/jpeg').split(',')[1]);
          }, 100);
        },
        stopScreenShare: () => { bridgeCalls.push(['stopScreenShare']); clearInterval(window.screenTimer); },
        startScreenShareWithChoice: () => { TwogetherNative.startScreenShare(); bridgeCalls.at(-1)[0] = 'startScreenShareWithChoice'; },
        setSharingPip: (on) => bridgeCalls.push(['setSharingPip', on]),
        canDrawOnScreen: () => !!window.drawAllowed,
        allowDrawOnScreen: () => bridgeCalls.push(['allowDrawOnScreen']),
        drawOnScreen: (p, start) => { if (!window.drawAllowed) return false; drawn.push([JSON.parse(p), start]); return true; },
      }); updateControls(); true`);
    const pressed = `(${text('#share-screen')} === 'Stop sharing your screen').toString()`;
    await bob.waitFor(inMenu('#share-screen'), 'share button in the app');
    if (!(await alice.ev(inMenu('#share-screen')))) throw new Error('a desktop browser cannot share');
    // Bob's ⋮ menu, everything in it.
    await bob.click('#call-menu-button');
    await bob.waitFor(`[...document.querySelectorAll('#call-menu .pick')].filter((b) => !b.hidden).map((b) => b.textContent).join() === 'Add someone to the call,Share your screen,Ask to see their screen'`, "bob's menu");
    await sleep(500); // the menu grows out of its button
    await bob.shot('call-menu-phone');
    // It hangs from its button; a tap beside it closes it.
    await bob.ev(`document.getElementById('call-menu').click(); true`, true);
    await bob.waitFor(`!document.getElementById('call-menu').open`, 'menu closed');
    // "Can I see your screen?": alice asks, bob says yes (Android then asks him once more).
    await alice.waitFor(inMenu('#ask-screen'), "alice can ask for bob's screen");
    await fromMenu(alice, '#ask-screen');
    const waiting = `document.getElementById('call-alerts').textContent.includes(${JSON.stringify(`Waiting for ${BOB} to answer`)})`;
    await alice.waitFor(waiting, "alice sees that it waits for bob's answer");
    // Asked, with the small window off unless he turns it on (it would be in his shared screen).
    const pipOff = `(${visible('#share-pip-row')} && !document.getElementById('share-pip').checked && ${text('#share-pip-label')} === ${JSON.stringify(`Show ${ALICE}'s camera in a small window`)})`;
    await bob.waitFor(`${shareAsked(`${ALICE} wants to see your screen`)} && ${pipOff}`, 'bob is asked, the small window off');
    await sleep(500);
    await bob.shot('screen-asked-phone');
    await bob.click('#share-ok');
    // Asked: the whole screen (startScreenShare), not Android's every choice.
    await bob.waitFor(`bridgeCalls.map((c) => c.join(':')).join().endsWith('setSharingPip:false,startScreenShare')`, 'no small window, then the whole screen');
    // Sharing from the app: may alice's drawing show over his apps? Not yet.
    await bob.waitFor(confirmTitle(`Let ${ALICE} point at things on your screen?`), 'bob asked about drawing');
    await sleep(500);
    await bob.shot('draw-allow-phone');
    await bob.click('#confirm-dialog .dialog-close');
    const sees = `(document.getElementById('call').classList.contains('has-screen') && document.querySelectorAll('#grid .tile').length === 2
      && [...document.querySelectorAll('#grid .tile.screen video')].some((v) => v.videoWidth === 320 && !v.paused)
      && ${text('#grid .tile.screen .tile-name')} === ${JSON.stringify(`${BOB}'s screen`)})`;
    await alice.waitFor(sees, "alice sees bob's screen (and his voice tile), in a voice call", 20000);
    if (await bob.ev(pressed) !== 'true') throw new Error('share button not pressed');
    if (await alice.ev(inMenu('#ask-screen'))) throw new Error('"Can I see your screen?" while it is shown');
    await mediaFlows(alice, ['audio']);
    await alice.shot('screen-share');
    // Alice draws on it: told bob's phone must allow it first; then it reaches his phone.
    const drawLine = `(() => { const tile = document.querySelector('#grid .tile.screen'), v = tile.querySelector('video'), r = v.getBoundingClientRect();
      const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight), w = v.videoWidth * k, h = v.videoHeight * k;
      const at = (fx, fy) => ({ clientX: r.left + (r.width - w) / 2 + w * fx, clientY: r.top + (r.height - h) / 2 + h * fy, pointerId: 7, bubbles: true });
      tile.dispatchEvent(new PointerEvent('pointerdown', at(.62, .44)));
      for (let i = 1; i <= 24; i++) { const a = i / 24 * 2 * Math.PI; tile.dispatchEvent(new PointerEvent('pointermove', at(.5 + .32 * Math.sin(a + 1.2), .465 + .05 * Math.cos(a + 1.2)))); }
      tile.dispatchEvent(new PointerEvent('pointerup', at(.62, .44))); return true; })()`;
    await alice.ev(drawLine);
    await alice.waitFor(toast(`${BOB} can't see your drawing yet`), "alice told bob's phone must allow it");
    await bob.ev(`window.drawAllowed = true; true`);
    await alice.ev(drawLine);
    await bob.waitFor(`drawn.length > 0 && drawn[0][1] === true && drawn.slice(1).every((d) => !d[1])
      && drawn.flatMap((d) => d[0]).every((v) => v >= 0 && v <= 1) && drawn.flatMap((d) => d[0]).length >= 40`, "bob's phone draws it, as screen fractions");
    await alice.shot('draw-on-screen');
    await fromMenu(bob, '#share-screen');
    await bob.waitFor(`bridgeCalls.at(-1)[0] === 'stopScreenShare' && ${pressed} === 'false'`, 'bob stopped');
    if (await bob.ev(`bridgeCalls.some((c) => c[0] === 'allowDrawOnScreen')`)) throw new Error("Android's switch opened though bob said not now");
    if (await alice.ev(waiting)) throw new Error('still waiting after the screen was shown');
    // Asked again, bob says not now, five times; after that he isn't asked in this call.
    await alice.waitFor(inMenu('#ask-screen'), 'alice can ask again');
    for (let i = 1; i <= 5; i++) {
      await fromMenu(alice, '#ask-screen');
      await bob.waitFor(shareAsked(`${ALICE} wants to see your screen`), `bob is asked, time ${i}`);
      await alice.waitFor(waiting, `alice waits, time ${i}`);
      if (i === 1) await alice.shot('screen-waiting');
      await bob.click('#share-dialog .dialog-close');
      await alice.waitFor(`${toast(`${BOB} said not now`)} && !${waiting}`, `alice told not now, time ${i}`);
    }
    await fromMenu(alice, '#ask-screen');
    await sleep(700);
    if (await bob.ev(`document.getElementById('share-dialog').open`)) throw new Error('bob asked again after five times not now');
    // Bob's side doesn't answer (it dropped off): alice is told.
    await bob.ev(`window.askedBefore = askedForScreen; askedForScreen = () => {}; true`);
    await fromMenu(alice, '#ask-screen');
    await alice.waitFor(`${toast(`Your question didn't reach ${BOB}`)} && !${waiting}`, "alice told it didn't arrive", 8000);
    await bob.ev(`askedForScreen = window.askedBefore; true`);
    // Bob shares by himself, keeping alice in a small window this time.
    await fromMenu(bob, '#share-screen');
    await bob.waitFor(`${shareAsked('Share your screen')} && ${pipOff}`, 'bob asked first, the small window off');
    await bob.click('#share-pip');
    await bob.click('#share-ok');
    // On his own: Android's every choice, a single app too.
    await bob.waitFor(`bridgeCalls.map((c) => c.join(':')).join().endsWith('setSharingPip:true,startScreenShareWithChoice') && ${pressed} === 'true'`, 'small window on, then sharing with every choice');
    await fromMenu(bob, '#share-screen');
    await bob.waitFor(`bridgeCalls.at(-1)[0] === 'stopScreenShare' && ${pressed} === 'false'`, 'bob stopped again');
    await alice.waitFor(`!document.getElementById('call').classList.contains('has-screen') && !document.querySelector('#grid .tile')`, 'the screen is gone for alice');
    // Stopped from Android's own controls: 'end' on the port. An app before 1.9.7 has no choice to offer: the whole screen.
    await bob.ev(`delete TwogetherNative.startScreenShareWithChoice; true`);
    await fromMenu(bob, '#share-screen');
    await bob.waitFor(shareAsked('Share your screen'), 'bob asked first');
    await bob.click('#share-ok');
    await bob.waitFor(`bridgeCalls.at(-1)[0] === 'startScreenShare'`, 'an older app: the whole screen');
    await alice.waitFor(sees, 'shared again', 20000);
    await bob.ev(`screenPort.postMessage('end'); true`);
    await bob.waitFor(`${pressed} === 'false'`, 'bob stopped by Android');
    await alice.waitFor(`!document.querySelector('#grid .tile')`, 'gone again');
  });

  await step('weak connection and low battery, shown on both sides', async () => {
    await bob.ev(`nativeBattery({ level: 0.1, charging: false }); true`);
    await bob.waitFor(`${text('#call-alerts')}.includes('Your battery is low (10%)')`, 'bob sees his battery');
    await alice.waitFor(`${toast(`${BOB}'s battery is low (10%)`)} && ${text('#call-alerts')}.includes(${JSON.stringify(`${BOB}'s battery is low (10%)`)})`, "alice told about bob's battery");
    await bob.ev(`current.weak = true; updateStatus(); true`);
    await bob.waitFor(`${text('#call-alerts')}.includes('Your connection is weak')`, 'bob sees his connection');
    await alice.waitFor(`${text('#call-alerts')}.includes(${JSON.stringify(`${BOB}'s connection is weak`)})`, "alice sees bob's connection");
    await alice.shot('alerts-phone');
    await bob.ev(`current.weak = false; nativeBattery({ level: 0.1, charging: true }); true`);
    await alice.waitFor(`document.getElementById('call-alerts').hidden`, 'fine again');
    // Only a percentage is shown: the number is the other side's to choose.
    for (const battery of [1e21, -5, 101]) {
      await alice.ev(`gotStatus('x', ${JSON.stringify(BOB)}, {battery: ${battery}}); current.status.delete('x'); true`);
      if (await alice.ev(`${text('#toast')}.includes(${JSON.stringify(`(${Math.round(battery)}%)`)})`)) throw new Error(`battery ${battery} shown`);
    }
    await bob.click('#hangup');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    if (await bob.ev(`!document.getElementById('audio-route').hidden || !document.getElementById('speaker').hidden || ${visible('#call-menu-button')}`)) throw new Error('audio output after the call');
  });

  await step('asking to see a screen: one question at a time, never over an open dialog; a call takes its dialogs with it', async () => {
    const call = async () => {
      await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
      await bob.waitFor(ringingFrom(ALICE), 'bob rings');
      await bob.click('#accept-voice');
      for (const t of [alice, bob]) await t.waitFor(inCall, `${t.name} in call`);
    };
    const over = async () => { for (const t of [alice, bob]) await t.waitFor(`${idle} && !document.querySelector('dialog[open]')`, `${t.name} idle, no dialog left`); };
    await call();
    // Bob is about to share by himself: a request doesn't take his dialog over.
    await fromMenu(bob, '#share-screen');
    await bob.waitFor(shareAsked('Share your screen'), "bob's own dialog");
    await alice.waitFor(inMenu('#ask-screen'), "alice can ask for bob's screen");
    await fromMenu(alice, '#ask-screen');
    await sleep(700);
    if (!(await bob.ev(shareAsked('Share your screen')))) throw new Error("a request took over bob's dialog");
    await bob.click('#share-dialog .dialog-close');
    // Bob says not now. Asked five times at once, he gets one question; closed, he can hang up.
    await fromMenu(alice, '#ask-screen');
    await bob.waitFor(shareAsked(`${ALICE} wants to see your screen`), 'bob is asked');
    await bob.click('#share-dialog .dialog-close');
    await alice.waitFor(toast(`${BOB} said not now`), 'alice told not now');
    await alice.ev(`for (let i = 0; i < 5; i++) sc.userMessage('screen-request', '', { to: ${JSON.stringify(BOB)} }, true); true`);
    await bob.waitFor(shareAsked(`${ALICE} wants to see your screen`), 'bob is asked again');
    await sleep(700);
    await bob.click('#share-dialog .dialog-close');
    await sleep(700);
    if (!(await bob.ev(`!document.querySelector('dialog[open]') && ${tappable('#hangup')}`))) throw new Error('more than one question');
    // The call ends while bob is asked about drawing on his screen, then about sharing it.
    await bob.ev(`window.drawAllowed = false; true`);
    await fromMenu(bob, '#share-screen');
    await bob.waitFor(shareAsked('Share your screen'), 'bob asked first');
    await bob.click('#share-ok');
    await bob.waitFor(confirmTitle(`Let ${ALICE} point at things on your screen?`), 'bob asked about drawing');
    await alice.click('#hangup');
    await over();
    await call();
    await fromMenu(bob, '#share-screen');
    await bob.waitFor(shareAsked('Share your screen'), "bob's dialog again");
    await alice.click('#hangup');
    await over();
  });

  await step("ring status: how the callee's phone rings, and Ring louder (only for their contacts)", async () => {
    setRegistration(true);
    await alice.phone();
    const DAVE = `dave-${RUN}`;
    const reg = await fetch(`${BASE}/calls-api/v1/register`, { method: 'POST', body: JSON.stringify({ username: DAVE, password: PASSWORD }) });
    const { session } = await reg.json();
    const asDave = (method, path, body) => fetch(`${BASE}/calls-api/v1/${path}`,
      { method, headers: { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    await addContact(alice, DAVE);
    let id;
    const callDave = async () => {
      await alice.ev(`${contactButton(DAVE, 'call-video')}.click(); true`, true);
      await alice.waitFor(`!!current && !!current.id && current.state === 'ringing'`, 'alice calls dave');
      id = await alice.ev('current.id');
    };
    await callDave();
    const alerts = text('#call-alerts');
    // Dave's phone (the app) says it's on silent, with Do Not Disturb.
    if ((await asDave('POST', `calls/${id}/ringer`, { ringer: 'silent', volume: 0, dnd: true })).status !== 204) throw new Error('ringer report');
    await alice.waitFor(`${alerts}.includes(${JSON.stringify(`${DAVE} may not hear it`)}) && ${alerts}.includes('The phone is on silent') && ${alerts}.includes('Do Not Disturb is on') && ${visible('#ring-louder')} && ${tappable('#ring-louder')} && !${visible('#toast')}`, "alice sees dave's phone is silent; a tap reaches the button");
    await alice.shot('ring-status-phone');
    await alice.click('#ring-louder');
    await alice.waitFor(`${toast(`Only people in ${DAVE}'s contacts can do that`)} && ${visible('#ring-louder')}`, "alice isn't in dave's contacts");
    await asDave('PUT', `contacts/${encodeURIComponent(ALICE)}`);
    // In dave's night it says why not, and the button goes for this call.
    await asDave('PUT', 'timezone', { timezone: 'UTC' });
    const hour = new Date().getUTCHours(), daveSleeps = (from, to) => asDave('PUT', 'settings', { night: { from, to } });
    await daveSleeps(hour, (hour + 23) % 24);
    await alice.click('#ring-louder');
    await alice.waitFor(`${toast(`It's quiet time for ${DAVE} now, so their phone can't ring louder.`)} && !${visible('#ring-louder')}`, "dave's night");
    await alice.shot('ring-louder-at-night');
    await asDave('POST', `calls/${id}/ringer`, { ringer: 'vibrate', volume: 0, dnd: false });
    await alice.waitFor(`${alerts}.includes('The phone is on vibrate') && !${visible('#ring-louder')}`, 'nor with the next word from his phone');
    await alice.click('#hangup');
    await alice.waitFor(idle, 'alice idle');
    // The next call has it again.
    await daveSleeps(hour, hour);
    await alice.waitFor(`!${contactRow(DAVE)}.querySelector('.there [data-icon=moon]')`, "dave's night over, no question before calling");
    await callDave();
    await asDave('POST', `calls/${id}/ringer`, { ringer: 'silent', volume: 0, dnd: true });
    await alice.waitFor(visible('#ring-louder'), 'the button in the next call');
    await alice.click('#ring-louder');
    // The button makes way for a message, until the phone says it rings loudly.
    const asked = `${alerts}.includes('Asked the phone to ring louder')`;
    await alice.waitFor(`${asked} && !${visible('#ring-louder')}`, 'asked for louder');
    await alice.shot('ring-asked-phone');
    // Reports only get more audible: with its ring volume, at 20% maybe not heard.
    await asDave('POST', `calls/${id}/ringer`, { ringer: 'sound', volume: 20, dnd: false });
    await alice.waitFor(`${alerts}.includes('It rings quietly (volume 20%)') && ${asked}`, 'ringing quietly');
    await asDave('POST', `calls/${id}/ringer`, { ringer: 'sound', volume: 60, dnd: false });
    await alice.waitFor(`${alerts}.includes('Volume 60%') && ${asked}`, 'ringing at 60%');
    await asDave('POST', `calls/${id}/ringer`, { ringer: 'loud', volume: 100, dnd: true });
    await alice.waitFor(`${alerts}.includes('The phone is ringing loudly') && !${asked}`, 'ringing loudly');
    await alice.shot('ring-louder-phone');
    await alice.click('#hangup');
    await alice.waitFor(idle, 'alice idle');
    await alice.page.call('Emulation.clearDeviceMetricsOverride');
  });

  await step('call waiting: carol calls alice during a call; declined, then answered', async () => {
    await addContact(carol, ALICE);
    await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    await bob.click('#accept-voice');
    await alice.waitFor(inCall, 'alice in call');
    await carol.ev(`${contactButton(ALICE, 'call-video')}.click(); true`, true);
    await alice.waitFor(`${visible('#waiting')} && ${text('#waiting-text')} === ${JSON.stringify(`${CAROL} is calling`)} && ${inCall}`, 'alice sees the waiting call, still in hers');
    await carol.waitFor(`${text('#call-status')} === 'Ringing…'`, 'carol hears it ring');
    await alice.shot('call-waiting-phone');
    await alice.click('#waiting-decline');
    await carol.waitFor(idle + ` && ${toast('declined')}`, 'carol declined');
    await alice.waitFor(`!${visible('#waiting')} && ${inCall}`, 'alice still with bob');
    await carol.ev(`${contactButton(ALICE, 'call-video')}.click(); true`, true);
    await alice.waitFor(visible('#waiting'), 'waiting again');
    await alice.click('#waiting-answer');
    await bob.waitFor(idle, 'bob left: alice ended their call');
    await alice.waitFor(`${inCall} && current.peer === ${JSON.stringify(CAROL)}`, 'alice with carol');
    await carol.waitFor(inCall, 'carol with alice');
    await carol.click('#hangup');
    for (const t of [alice, carol]) await t.waitFor(idle, `${t.name} idle`);
  });

  await step('history: missed calls highlighted, call back', async () => {
    await bob.waitFor(`${visible('#missed-badge')} && Number(${text('#missed-badge')}) >= 2`, 'missed badge');
    await bob.click('#tab-history');
    await bob.waitFor(visible('#history') + ` && document.querySelectorAll('#history .status').length >= 6`, 'history listed');
    const rows = await bob.ev(`[...document.querySelectorAll('#history .row-sub')].map((r) => ({ missed: r.classList.contains('missed'), text: r.querySelector('.status').textContent, peer: r.closest('.row').querySelector('.row-title').textContent }))`);
    const missed = rows.filter((r) => r.missed);
    if (missed.length < 2 || !missed.every((r) => r.text.startsWith('Missed'))) throw new Error(JSON.stringify(rows));
    if (!rows.some((r) => !r.missed && r.text.startsWith('Incoming video call, '))) throw new Error(`no completed call: ${JSON.stringify(rows)}`);
    if (await bob.ev(visible('#missed-badge'))) throw new Error('badge still shown');
    // A heading for each day; every call is in a row, with nothing of it cut off.
    const list = await bob.ev(`(() => { const all = [...document.querySelectorAll('#history .row')];
      return { first: document.querySelector('#history > :first-child').textContent, calls: historyEntries.length,
        shown: all.reduce((n, r) => n + 1 + r.querySelectorAll('.row-more .status').length, 0),
        cut: all.flatMap((r) => [...r.querySelectorAll('.row-when, .status')]).filter((e) => e.scrollWidth > e.clientWidth && e.clientWidth).map((e) => e.textContent) }; })()`);
    if (list.first !== 'Today' || list.shown !== list.calls || list.cut.length) throw new Error(JSON.stringify(list));
    await bob.shot('history-phone');
    // Calls with one person after one another on one day share a row, whichever way and missed or
    // not, but a group call never does; a tap shows each, the missed ones in red.
    const at = (day, hour) => `new Date(2026, 5, ${day}, ${hour}, 5).toISOString()`;
    const entry = (id, day, hour, more = '') => `{ id: '${id}', peer: 'mia', name: 'Mia', avatar: 0, direction: 'in', status: 'missed', video: false, started: ${at(`${day}`, hour)}${more} }`;
    const grouped = await bob.ev(`(() => { window.realHistory = historyEntries;
      historyEntries = [${entry('a', 9, 15)}, ${entry('b', 9, 14, ', video: true')}, ${entry('c', 9, 13)}, ${entry('d', 9, 12, ", direction: 'out'")}, ${entry('e', 8, 12, ", direction: 'out'")}, ${entry('f', 8, 11, ", with: [{ username: 'sam', name: 'Sam' }]")}];
      renderHistory();
      const row = document.querySelector('#history .row'), main = row.querySelector('button.row-main'), more = row.querySelector('.row-more');
      const before = [document.querySelectorAll('#history .row').length, document.querySelectorAll('#history .day').length, row.querySelector('.row-count').textContent, more.hidden, main.getAttribute('aria-expanded')].join();
      main.click(); renderHistory(); // stays open when the list is drawn again
      const now = document.querySelector('#history .row .row-more');
      return [before, now.hidden, now.querySelectorAll('.status').length, now.querySelector('.status').textContent,
        [...document.querySelectorAll('#history .row:has(.row-count) .row-sub')].map((e) => +e.classList.contains('missed')).join(''),
        document.querySelectorAll('#history .pair .avatar').length, document.querySelectorAll('#history .photo-open').length,
        [...now.querySelectorAll('.row-when, .status')].filter((e) => !e.clientWidth || e.scrollWidth > e.clientWidth).length].join(); })()`);
    if (grouped !== '3,2,(4),true,false,false,3,Missed video call,1110,2,0,0') throw new Error(`grouped: ${grouped}`);
    await bob.shot('history-grouped');
    // Simple mode has no Recent: a missed call is on the photo, until the next call between them.
    const onPhoto = `document.querySelector('#contacts .big-missed')?.textContent ?? ''`;
    const call = (status, direction) => `{ id: 'x', peer: ${JSON.stringify(ALICE)}, name: '', avatar: 0, direction: '${direction}', status: '${status}', video: true, started: new Date().toISOString() }`;
    // Contacts' cards, where they can be removed, are not in simple mode, not even one open when it starts.
    await bob.ev(`showContact(${JSON.stringify(ALICE)}); true`);
    await bob.waitFor(visible('#contact-remove'), "alice's card");
    await bob.ev(`historyEntries = [${call('missed', 'in')}]; setSimple(true); true`);
    if (await bob.ev(visible('#contact-dialog'))) throw new Error('a card still open in simple mode');
    if (!/^Called you at \d?\d:\d\d/.test(await bob.ev(onPhoto))) throw new Error(`missed, in simple mode: ${await bob.ev(onPhoto)}`);
    await bob.shot('simple-missed');
    // The photos fill the screen: [people, width, height] => how many a row, and the least width of a photo.
    for (const [n, width, height, columns, least] of [[1, 390, 844, 1, 270], [2, 390, 844, 1, 210], [2, 360, 640, 2, 115], [4, 390, 844, 2, 125], [4, 800, 1280, 2, 280], [4, 1280, 800, 4, 210], [6, 800, 1280, 3, 180]]) {
      await bob.page.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
      const r = await bob.ev(`(() => { const saved = contacts; contacts = Array.from({ length: ${n} }, (_, i) => ({ ...saved[0], username: 'u' + i, name: 'Mia' })); renderContacts();
        const b = [...document.querySelectorAll('#contacts .big-contact')].map((x) => x.getBoundingClientRect()), p = document.querySelector('.big-contact .avatar').getBoundingClientRect(), d = document.querySelector('.big-contact .dot').getBoundingClientRect();
        const edge = Math.hypot(d.x + d.width / 2 - p.x - p.width / 2, d.y + d.height / 2 - p.y - p.height / 2) / (p.width / 2);
        const r = { columns: b.filter((x) => x.top === b[0].top).length, photo: p.width, bottom: b.at(-1).bottom, wide: document.documentElement.scrollWidth, edge }; contacts = saved; renderContacts(); return r; })()`);
      if (r.columns !== columns || r.photo < least || r.bottom > height || r.wide > width || Math.abs(r.edge - 1) > .1) throw new Error(`simple mode, ${n} on ${width}x${height}: ${JSON.stringify(r)}`);
    }
    await bob.phone();
    await bob.ev(`historyEntries.unshift(${call('completed', 'out')}); renderContacts(); true`);
    if (await bob.ev(onPhoto)) throw new Error('still "Called you" after a call back');
    await bob.ev(`historyEntries = realHistory; setSimple(false); selectTab('history'); renderHistory(); true`);
    await bob.ev(`document.querySelector('#history .row .call-back').click(); true`, true);
    await alice.waitFor(ringingFrom(BOB), 'alice rings back');
    await bob.click('#hangup');
    await alice.waitFor(idle, 'alice stops ringing');
    // Someone in Recent who isn't a contact can be added from there.
    const addButton = `document.querySelector('#history [aria-label^="Add "]')`;
    if (await bob.ev(`!!${addButton}`)) throw new Error('Add offered for a contact');
    await bob.ev(`api('DELETE', 'contacts/' + encodeURIComponent(${JSON.stringify(ALICE)})).then(refreshContacts).then(() => true)`);
    await bob.waitFor(`!!${addButton}`, 'Add offered once alice is no contact');
    await bob.ev(`${addButton}.click(); true`, true);
    await bob.waitFor(`contacts.some((c) => c.username === ${JSON.stringify(ALICE)}) && !${addButton} && ${toast('added to your contacts')}`, 'alice added from Recent');
    await bob.click('#tab-contacts');
    // Alice sees what time it is where bob is: in her own time zone, far away, and back again.
    const there = `${contactRow(BOB)}.querySelector('.there').textContent`, here = `/\\d?\\d:\\d\\d.* there$/.test(${there}) && ${there} === timeThere(Intl.DateTimeFormat().resolvedOptions().timeZone)`;
    await alice.waitFor(here, 'the time where bob is, the same as hers');
    await bob.ev(`api('PUT', 'timezone', { timezone: 'Pacific/Kiritimati' }).then(() => true)`);
    await alice.waitFor(`/\\d?\\d:\\d\\d.* there$/.test(${there}) && ${there} === timeThere('Pacific/Kiritimati')`, "the time where bob is");
    await alice.shot('time-there');
    await bob.ev(`api('PUT', 'timezone', { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }).then(() => true)`);
    await alice.waitFor(here, 'bob back in the same time zone');
  });

  await step('night where they are: a moon, and it asks before calling, unless they were just in touch', async () => {
    const zoneAt = (hour) => { const off = ((hour - new Date().getUTCHours() + 36) % 24) - 12; return `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`; };
    const here = await bob.ev(`Intl.DateTimeFormat().resolvedOptions().timeZone`), moon = `${contactRow(BOB)}.querySelector('.there [data-icon=moon]')`;
    const [day, night] = await alice.ev(`[${JSON.stringify([12, 13].map(zoneAt))}, ${JSON.stringify([3, 4].map(zoneAt))}].map((z) => z.find((zone) => clock(new Date(), zone) !== clock(new Date())))`);
    const move = (zone) => bob.ev(`api('PUT', 'timezone', { timezone: ${JSON.stringify(zone)} }).then(() => true)`);
    await move(day);
    await alice.waitFor(`${contactRow(BOB)}.querySelector('.there').textContent && !${moon}`, 'day there');
    await move(night);
    await alice.waitFor(`!!${moon}`, 'the moon');
    const call = `${contactButton(BOB, 'call-voice')}.click(); true`, asked = `${visible('#confirm-dialog')} && ${text('#confirm-text')}.includes('asleep')`;
    await alice.ev(`historyEntries = []; ${call}`, true);
    await alice.waitFor(asked, 'asked');
    if (await alice.ev(`document.activeElement.textContent`) !== 'Not now') throw new Error('"Not now" is not what Enter presses');
    await alice.shot('night-asked');
    await alice.click('#confirm-no');
    await sleep(300);
    if (!await alice.ev(idle)) throw new Error('called all the same');
    await alice.ev(`historyEntries = []; ${call}`, true);
    await alice.waitFor(asked, 'asked again');
    await alice.click('#confirm-ok');
    await bob.waitFor(`${ringingFrom(ALICE)} && document.getElementById('incoming-avatar').getBoundingClientRect().width >= 200`, 'bob rings, her initial large');
    await alice.click('#hangup');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    // He called a moment ago: awake.
    await alice.ev(`historyEntries = [{ id: 'x', peer: ${JSON.stringify(BOB)}, direction: 'in', status: 'missed', started: new Date().toISOString() }]; ${call}`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings without a question');
    await alice.click('#hangup');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    // Night where she is too: the moon, but she knows how late it is.
    await alice.page.call('Emulation.setTimezoneOverride', { timezoneId: night });
    await alice.ev(`renderContacts(); historyEntries = []; ${call}`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings without a question, in the same time zone');
    if (!await alice.ev(`!!${moon}`)) throw new Error('no moon in the same time zone');
    await alice.click('#hangup');
    for (const t of [alice, bob]) await t.waitFor(idle, `${t.name} idle`);
    await alice.page.call('Emulation.setTimezoneOverride', { timezoneId: '' });
    await move(here);
    await alice.waitFor(`${contactRow(BOB)}.querySelector('.there').textContent === timeThere(${JSON.stringify(here)})`, 'bob back');
  });

  await step('their own night, and 12 or 24 hours, chosen in the settings', async () => {
    const hour = new Date().getHours(), moon = `!!${contactRow(BOB)}.querySelector('.there [data-icon=moon]')`, night = (from, to) => `api('PUT', 'settings', { night: { from: ${from % 24}, to: ${to % 24} } }).then(() => true)`;
    const choose = async (from, to, length) => {
      await bob.click('#night-button');
      await bob.waitFor(visible('#night-dialog'), 'the hours');
      await bob.ev(`document.getElementById('night-from').value = ${from % 24}; document.getElementById('night-to').value = ${to % 24}; document.getElementById('night-to').dispatchEvent(new Event('change')); true`);
      const says = await bob.ev(text('#night-length'));
      if (says !== length) throw new Error(`the night's length: ${says}`);
      await bob.shot('night-hours');
      await bob.click('#night-form [type=submit]');
    };
    // 24 hours or 12: every time shown follows, at once and after a reload.
    await bob.click('#settings-button');
    for (const [hours, shown] of [['24', '22:00 – 07:00'], ['12', '10:00 PM – 7:00 AM']]) {
      await bob.click('#clock-button');
      await bob.waitFor(visible('#clock-dialog'), 'the two clocks');
      await bob.shot('clock-choice');
      await bob.click(`label[for=clock-${hours}]`);
      await bob.waitFor(`!${visible('#clock-dialog')} && ${text('#clock-value')} === '${hours} hours' && ${text('#night-value')} === '${shown}'`, `${hours} hours`);
      const times = await bob.ev(`[...document.querySelectorAll('#contacts .there, #history .row-when')].map((e) => e.textContent).filter((x) => /:/.test(x))`);
      if (!times.length || times.some((x) => /[AP]M/.test(x) !== (hours === '12'))) throw new Error(`${hours} hours: ${times}`);
    }
    // It's his night now, though not hers: she sees the moon and is asked, in the same time zone.
    for (const t of [alice, bob]) await t.ev(night(hour + 5, hour + 6));
    await alice.waitFor(`myNight.from === ${(hour + 5) % 24} && !${moon}`, 'day for both, whenever this runs');
    await choose(9, 10, '1 hour');
    await choose(10, 9, '23 hours, until the next day');
    await choose(hour, hour + 2, hour < 22 ? '2 hours' : '2 hours, until the next day');
    await bob.waitFor(`!${visible('#night-dialog')} && ${text('#night-value')} === hourText(${hour}) + ' – ' + hourText(${(hour + 2) % 24})`, 'his night in the settings');
    await sleep(300);
    await bob.shot('settings-night');
    await alice.waitFor(moon, 'the moon');
    await alice.ev(`historyEntries = []; ${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await alice.waitFor(`${visible('#confirm-dialog')} && ${text('#confirm-text')}.includes('asleep')`, 'asked');
    await alice.click('#confirm-no');
    await alice.ev(`refreshHistory().then(() => true)`);
    // The same hour twice: no night.
    await choose(hour, hour, 'No night');
    await bob.waitFor(`${text('#night-value')} === 'Off'`, 'no night');
    await alice.waitFor(`!${moon}`, 'no moon');
    for (const t of [alice, bob]) await t.ev(night(22, 7));
    await bob.goto(APP);
    await bob.waitFor(`${visible('#home')} && clockHours === '12' && myNight.from === 22`, 'kept after a reload');
    await bob.ev(`api('PUT', 'settings', { clock: 'system' }).then(() => true)`);
    await bob.waitFor(`clockHours === LANGUAGE_CLOCK && load(CLOCK_KEY) === null`, 'as usual in the language again');
  });

  await step('a setting changed elsewhere while the page connects again is kept', async () => {
    // What the page asked for as it connected, from before the change, comes only after it.
    await bob.ev(`window.realFetch = fetch; window.fetch = async (url, o) => { const r = await realFetch(url, o); if (String(url).endsWith('/me')) await new Promise((late) => setTimeout(late, 1000)); return r; }; window.closed = events; events.close(); true`);
    await bob.waitFor(`events && events !== closed && events.readyState === 1`, 'connected again');
    await sleep(300);
    await bob.ev(`realFetch(API + 'settings', { method: 'PUT', headers: { Authorization: 'Bearer ' + session }, body: JSON.stringify({ clock: '24' }) }).then(() => true)`);
    await bob.waitFor(`clockHours === '24'`, 'the change');
    await sleep(1200);
    if (await bob.ev('clockHours') !== '24') throw new Error('the older answer won');
    await bob.ev(`window.fetch = realFetch; api('PUT', 'settings', { clock: 'system' }).then(() => true)`);
    await bob.waitFor(`clockHours === LANGUAGE_CLOCK`, 'as before');
  });

  await step('how long calls took, in words; a photo in Recent opens the card with the last calls; a swipe changes the tab', async () => {
    const words = await alice.ev(`[0, 45, 59.6, 720, 3590, 3900].map((s) => took(s)).join('|')`);
    if (words !== '0 sec|45 sec|1 min|12 min|1 hr|1 hr 5 min') throw new Error(words);
    const over = await alice.ev(`[8, 60, 2520, 3900].map((s) => { showOver({ peer: ${JSON.stringify(BOB)}, since: Date.now() - s * 1000 }); return $('again-text').textContent; }).join('|')`);
    if (over !== 'Call ended\n8 sec|You talked for 1 minute|You talked for 42 minutes|You talked for 1 hour and 5 minutes') throw new Error(over);
    await alice.shot('call-over-long');
    await alice.ev(`hideAgain(); true`);
    const swipe = async (from, to, dy = 0) => {
      const at = (type, x, y) => alice.page.call('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      await at('touchStart', from, 500); await at('touchMove', (from + to) / 2, 500 + dy / 2); await at('touchMove', to, 500 + dy); await at('touchEnd');
    };
    const recent = visible('#history-panel'), settled = `!document.querySelector('#home.swiping')`;
    await alice.phone();
    // With "Call again" too: the words on one line, the button under them, a message above it all.
    const card = await alice.ev(`(() => { showOver({ peer: ${JSON.stringify(BOB)}, since: Date.now() - 3900000 }, () => {}); toast('new'); const r = (id) => $(id).getBoundingClientRect();
      const x = [r('again-text').height < 30, r('again-call').top >= r('again-text').bottom, r('again-close').top < r('again-call').top, r('toast').bottom <= r('again').top, r('again').right <= innerWidth].join(); hideAgain(); hideToast(); return x; })()`);
    if (card !== 'true,true,true,true,true') throw new Error(`the card with "Call again": ${card}`);
    // Someone who isn't a contact: one tap adds them. Not offered for a contact, nor in simple mode.
    const add = visible('#again-add');
    await alice.ev(`api('DELETE', 'contacts/' + ${JSON.stringify(CAROL)}).then(refreshContacts)`);
    const offers = await alice.ev(`(() => { const x = [${JSON.stringify(BOB)}, ${JSON.stringify(CAROL)}].map((peer) => { showOver({ peer, since: Date.now() - 9000 }); return ${add}; });
      simple = true; showOver({ peer: ${JSON.stringify(CAROL)}, since: Date.now() - 9000 }); x.push(${add}); simple = false;
      showOver({ peer: ${JSON.stringify(CAROL)}, since: Date.now() - 2520000 }, () => {}); toast('new'); const r = (id) => $(id).getBoundingClientRect();
      x.push(r('again-add').top >= r('again-call').bottom, r('toast').bottom <= r('again').top); hideToast(); return x.join(); })()`);
    if (offers !== 'false,true,false,true,true') throw new Error(`add to contacts after a call: ${offers}`);
    await alice.shot('call-over-add-phone');
    await alice.click('#again-add');
    await alice.waitFor(`!!${contactRow(CAROL)} && ${toast(`${CAROL} added to your contacts.`)} && !${add} && ${visible('#again-call')}`, 'carol added');
    await alice.ev(`hideAgain(); hideToast(); true`);
    await swipe(200, 170);
    await swipe(300, 200, 90);
    await swipe(5, 200);
    await alice.waitFor(settled, 'slid back');
    if (await alice.ev(recent)) throw new Error('a short, slanted or edge swipe changed the tab');
    await swipe(300, 120);
    await alice.waitFor(`${settled} && ${recent} && !${visible('#contacts-panel')} && !${visible('#add-open')}`, 'Recent after a swipe');
    await alice.ev(`document.querySelector('#history .photo-open').click(); true`, true);
    await alice.waitFor(`${visible('#contact-dialog')} && document.querySelectorAll('#contact-calls li').length === Math.min(3, historyEntries.filter((h) => h.peer === document.getElementById('contact-dialog').dataset.username).length)`, 'the card with the last calls');
    await alice.shot('card-from-recent-phone');
    await alice.click('#contact-dialog .dialog-close');
    await swipe(120, 300);
    await alice.waitFor(`${settled} && !${recent} && ${visible('#add-open')}`, 'Contacts after a swipe back');
    // The lists and the line under the tabs move with the finger, the other way round in Persian; the
    // round button stays where it is. One that turns round changes nothing.
    const touch = (type, x) => alice.page.call('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: 500 }] });
    for (const dir of ['ltr', 'rtl']) {
      const x = (n) => dir === 'rtl' ? 390 - n : n, start = 'getBoundingClientRect()', edge = dir === 'rtl' ? 'innerWidth - r.right' : 'r.left';
      const at = (id) => `(() => { const r = $('${id}').${start}; return Math.round(${edge}); })()`;
      await alice.ev(`document.documentElement.dir = '${dir}'; window.fabAt = $('add-open').${start}.top; true`);
      await touch('touchStart', x(330)); await touch('touchMove', x(300)); await touch('touchMove', x(200));
      await alice.waitFor(`${at('contacts-panel')} === -120`, 'the list under the finger');
      const held = await alice.ev(`[${at('contacts-panel')}, ${at('history-panel')}, ${at('tab-line')}, $('add-open').${start}.top === fabAt, $('history-panel').${start}.top === $('contacts-panel').${start}.top].join()`);
      if (held !== '-120,270,60,true,true') throw new Error(`${dir}, under the finger: ${held}`);
      if (dir === 'ltr') await alice.shot('swipe-phone');
      await touch('touchMove', x(320)); await touch('touchEnd');
      await alice.waitFor(`${settled} && !${recent} && ${at('contacts-panel')} === 0`, 'back after turning round');
    }
    await alice.ev(`document.documentElement.dir = 'ltr'; true`);
    await swipe(120, 300); // not the browser's way back
    await sleep(500);
    if (!await alice.ev(visible('#home'))) throw new Error('a swipe left the page');
    await alice.page.call('Emulation.clearDeviceMetricsOverride');
  });

  await step('deep links: #accept=<id> and #decline=<id>', async () => {
    await alice.ev(`${contactButton(BOB, 'call-video')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    let id = await alice.ev('current.id');
    await bob.goto('about:blank'); // a cold start, as from the app's notification
    await bob.goto(`${APP}#accept=${id}`);
    await bob.waitFor(inCall + ` && location.hash === ''`, 'bob accepted through the link');
    await alice.waitFor(inCall, 'alice in call');
    await mediaFlows(alice, ['video']);
    // Anyone in the call's group whom the server doesn't count in the call is named under it, and in
    // a toast: also one who reconnects before the 3 s are over, with connection ids that objects have as keys.
    const user = (kind, id) => `sc.socket.onmessage({data: JSON.stringify({type: 'user', kind: '${kind}', id: '${id}', username: 'mallory'})});`;
    await alice.ev(`${user('add', 'constructor')} true`);
    await sleep(2000);
    await alice.ev(`${user('delete', 'constructor')} ${user('add', '__proto__')} true`);
    await alice.waitFor(`${text('#call-alerts')}.includes('mallory is listening in') && ${toast('mallory is listening in')}`, 'someone unseen named, though they reconnected', 2500);
    await alice.ev(`${user('delete', '__proto__')} true`);
    await alice.waitFor(`!${text('#call-alerts')}.includes('mallory')`, 'gone with them');
    // Galène's file transfer isn't part of this page: an offer of a file is dropped, not answered.
    const answered = await alice.ev(`(() => { const send = sc.socket.send, sent = []; sc.socket.send = (d) => sent.push(d);
      sc.socket.onmessage({data: JSON.stringify({type: 'usermessage', kind: 'filetransfer', source: 'x', username: 'mallory', value: {type: 'invite', version: ['1'], id: 'f1', name: 'a.txt', size: 1, mimetype: 'text/plain'}})});
      sc.socket.send = send; return sent.length + Object.keys(sc.transferredFiles).length; })()`);
    if (answered) throw new Error('a file offer was answered');
    // A stream's label is a key too: none reaches every object of the page.
    const clean = await alice.ev(`(() => { const s = Object.values(sc.down)[0], label = s.label; s.label = '__proto__'; recomputeUserStreams(sc, s.source);
      const clean = !('audio' in {}) && !('video' in {}); s.label = label; recomputeUserStreams(sc, s.source); return clean; })()`);
    if (!clean) throw new Error("a stream's label changed every object");
    await bob.click('#hangup');
    await alice.waitFor(idle, 'alice idle');
    await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE), 'bob rings');
    id = await alice.ev('current.id');
    await bob.ev(`location.hash = '#decline=${id}'; true`);
    await alice.waitFor(idle + ` && ${toast('declined')}`, 'declined through the link');
    await bob.waitFor(idle, 'bob idle');
    // #call= ("Call back" on the apps' missed-call notifications)
    await bob.ev(`location.hash = '#call=${encodeURIComponent(ALICE)}&video=0'; true`);
    await alice.waitFor(ringingFrom(BOB) + ` && ${text('#incoming-kind')} === 'Incoming voice call'`, 'the call back rings');
    if (await bob.ev('location.hash') !== '') throw new Error('link kept in the address');
    await alice.click('#decline');
    await bob.waitFor(idle, 'bob idle again');
    // In a browser (no app) they do nothing: any site could open one, with the camera allowed.
    await alice.ev(`location.hash = '#call=${encodeURIComponent(BOB)}&video=1'; true`);
    await sleep(1500);
    if (await alice.ev('!!current')) throw new Error('a browser followed a call link');
  });

  await step('names: set from the top bar, seen live by contacts, when ringing and in history', async () => {
    const NAME = 'Alice in Wonderland';
    const aliceRow = (part) => `${contactRow(ALICE)}.querySelector('.row-${part}').textContent`;
    const saveName = async (value) => {
      await alice.click('#settings-button');
      await alice.waitFor(visible('#settings'), 'settings');
      await alice.click('#name-button');
      await alice.waitFor(visible('#name-dialog') + ` && ${text('#name-hint')}.includes(${JSON.stringify(ALICE)})`, 'name dialog');
      await alice.fill('#name-input', value);
      await alice.ev(`document.getElementById('name-form').requestSubmit(); true`, true);
    };
    await saveName(`  ${NAME} `);
    await alice.waitFor(`!document.getElementById('name-dialog').open && ${text('#settings-name')} === ${JSON.stringify(NAME)}`, 'alice named');
    await alice.shot('named-phone');
    await alice.click('#settings-back');
    await alice.waitFor(visible('#home'), 'back home');
    // Bob has alice as a contact: he sees it at once, and her username too once another contact goes
    // by that name, or in Recent for someone who isn't a contact (anyone can pick any name).
    await bob.waitFor(`${aliceRow('title')} === ${JSON.stringify(NAME)} && ${aliceRow('sub')} === 'Online'`, 'bob sees the name');
    const named = await bob.ev(`(() => { const real = contacts, title = (n) => rowTitle(${JSON.stringify(NAME)}, n).textContent;
      contacts = [...real, { username: 'mallory', name: ${JSON.stringify(` ${NAME.toUpperCase()}`)} }];
      const two = title(${JSON.stringify(ALICE)}); contacts = real; return [two, title('mallory')].join('|'); })()`);
    if (named !== `${NAME}${ALICE}|${NAME}mallory`) throw new Error(`who goes by that name: ${named}`);
    await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(ringingFrom(NAME) + ` && ${visible('#incoming-username')} && ${text('#incoming-username')} === ${JSON.stringify(ALICE)}`, 'bob rings with the name');
    await bob.shot('incoming-named-phone');
    await alice.click('#hangup');
    await bob.waitFor(idle, 'bob idle');
    await bob.click('#tab-history');
    await bob.waitFor(`document.querySelector('#history .row .row-title')?.firstChild.textContent === ${JSON.stringify(NAME)}`, 'history shows the name');
    await bob.click('#tab-contacts');
    // Calling during a call: the bar shows her username with the name too.
    await carol.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(ringingFrom(CAROL), 'bob rings for carol');
    await bob.click('#accept-voice');
    await bob.waitFor(inCall, 'bob with carol');
    await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(`${visible('#waiting-username')} && ${text('#waiting-text')} === ${JSON.stringify(`${NAME} is calling`)} && ${text('#waiting-username')} === ${JSON.stringify(ALICE)}`, 'the waiting call, with her username');
    await bob.shot('call-waiting-named-phone');
    await alice.click('#hangup');
    await carol.click('#hangup');
    for (const t of [alice, bob, carol]) await t.waitFor(idle, `${t.name} idle`);
    // Refused by the server: the dialog stays open and says why.
    await saveName('x'.repeat(65));
    await alice.waitFor(`${text('#name-error')}.includes('64 characters') && document.getElementById('name-dialog').open`, 'too long refused');
    await alice.click('#name-dialog .dialog-close');
    await alice.click('#settings-back');
    // Empty: back to the username.
    await saveName('');
    await alice.waitFor(`${text('#settings-name')} === ${JSON.stringify(ALICE)}`, 'alice unnamed');
    await alice.click('#settings-back');
    await bob.waitFor(`${aliceRow('title')} === ${JSON.stringify(ALICE)} && ${aliceRow('sub')} === 'Online'`, 'bob sees the username again');
  });

  await step("the server's name from the back office: in Settings, live, and when the page opens", async () => {
    const admin = 'Basic ' + Buffer.from(`${process.env.ADMIN_USER || 'admin'}:${process.env.ADMIN_PASS || 'adminpw'}`).toString('base64');
    const name = (n) => fetch(`${BASE}/calls-api/v1/admin/server`, { method: 'PUT', headers: { Authorization: admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n }) });
    await alice.click('#settings-button');
    await alice.waitFor(`${visible('#settings')} && !${visible('#server-row')}`, 'no name yet, no row');
    if ((await name('Test family')).status !== 204) throw new Error('naming the server refused');
    await alice.waitFor(`${visible('#server-row')} && ${text('#server-value')} === 'Test family'`, 'shown at once');
    await alice.shot('server-name-phone');
    await name('Home server');
    await alice.waitFor(`${text('#server-value')} === 'Home server'`, 'renamed while open');
    await alice.goto(APP);
    await alice.waitFor(`${visible('#home')} && !!${contactRow(BOB)} && ${contactRow(BOB)}.querySelector('.row-sub').textContent === 'Online'`, 'home again, loaded');
    await alice.click('#settings-button');
    await alice.waitFor(`${visible('#server-row')} && ${text('#server-value')} === 'Home server'`, 'there when the page opens');
    await alice.click('#settings-back');
    await alice.waitFor(visible('#home'), 'back home');
  });

  await step('photo: chosen in the settings, seen by contacts and when ringing, removed', async () => {
    // A real picture file: a screenshot of the page, not square (it gets cropped).
    const { data } = await alice.page.call('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 300, height: 200, scale: 1 } });
    const file = join(profile, 'photo.png');
    writeFileSync(file, Buffer.from(data, 'base64'));
    const img = (sel) => `!!document.querySelector(${JSON.stringify(sel)})?.querySelector('img')?.naturalWidth`;
    await alice.click('#settings-button');
    await alice.waitFor(visible('#settings') + ` && !${img('#settings-avatar')}`, 'no photo yet');
    // No Photo row: the photo is changed in the profile dialog, from the name row.
    await alice.waitFor(`![...document.querySelectorAll('#settings .settings-row')].some(r => r.contains(document.getElementById('photo-choose')))`, 'no photo row');
    await alice.click('#name-button');
    await alice.waitFor(visible('#name-dialog') + ` && ${visible('#photo-choose')} && document.getElementById('photo-remove').hidden`, 'profile dialog, nothing to remove');
    const { result } = await alice.page.call('Runtime.evaluate', { expression: `document.getElementById('photo-input')` });
    await alice.page.call('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
    // The middle square first; dragging its corner up-left by 40 px (a real mouse) makes it smaller.
    await alice.waitFor(`!!document.querySelector('.crop-dialog')?.open && document.querySelector('.crop-box').offsetWidth > 0`, 'crop dialog');
    // Measured once the dialog has finished opening: mid-animation the corner isn't where it stays.
    await alice.waitFor(`document.getAnimations().every((a) => a.playState !== 'running')`, 'crop dialog open');
    // The photo is laid out a moment later still.
    await alice.waitFor(`(() => { const r = document.querySelector('.crop-handle').getBoundingClientRect(), at = [r.x, r.y].join(), same = window.handleAt === at; window.handleAt = at; return same; })()`, 'the corner stays where it is');
    const scale = await alice.ev(`document.querySelector('.crop-stage img').clientWidth / 300`);
    const [hx, hy] = JSON.parse(await alice.ev(`(() => { const r = document.querySelector('.crop-handle').getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]); })()`));
    const mouse = (type, x, y) => alice.page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', hx, hy);
    await mouse('mouseMoved', hx - 20, hy - 20);
    await mouse('mouseMoved', hx - 40, hy - 40);
    await mouse('mouseReleased', hx - 40, hy - 40);
    await alice.shot('photo-crop');
    await alice.click('.crop-dialog button[value=ok]');
    await alice.waitFor(img('#settings-avatar') + ` && ${img('#me-avatar')} && ${img('#profile-avatar')} && ${toast('photo was changed')} && ${visible('#photo-remove')}`, 'photo set, in the dialog and on the settings button');
    const size = await alice.ev(`document.querySelector('#settings-avatar img').naturalWidth + 'x' + document.querySelector('#settings-avatar img').naturalHeight`);
    const side = Math.round(200 - 40 / scale);
    if (size !== `${side}x${side}`) throw new Error(`photo is ${size}, not ${side}x${side}`); // the square chosen, not enlarged
    await alice.shot('photo-settings');
    await alice.click('#name-dialog .dialog-close');
    await alice.click('#settings-back');
    // Bob has alice as a contact: her row updates at once; her call shows it while ringing.
    await bob.waitFor(`!!${contactRow(ALICE)}.querySelector('.avatar img')?.naturalWidth`, 'bob sees the photo');
    await alice.ev(`${contactButton(BOB, 'call-voice')}.click(); true`, true);
    await bob.waitFor(ringingFrom(ALICE) + ` && document.getElementById('incoming').classList.contains('photo') && getComputedStyle(document.getElementById('incoming')).backgroundImage.includes('blob:')`, 'ringing with the photo full screen');
    await bob.shot('incoming-photo-phone');
    await alice.click('#hangup');
    await bob.waitFor(idle, 'bob idle');
    await alice.click('#settings-button');
    await alice.click('#name-button');
    await alice.waitFor(visible('#photo-remove'), 'remove offered');
    await alice.click('#photo-remove');
    await alice.waitFor(`document.getElementById('confirm-dialog').open && ${text('#confirm-title')} === 'Remove your photo?'`, 'asked first');
    // Android's back button closes the dialog on top only, one a press (MainActivity, closeTopDialog).
    if (await alice.ev(`closeTopDialog()`) !== true) throw new Error('back closed nothing');
    await alice.waitFor(`!document.getElementById('confirm-dialog').open && ${visible('#name-dialog')} && !!${img('#settings-avatar')}`, 'back: the question closed, the photo kept, the profile still open');
    // Asked, closed and asked again in one go: the first question's close event comes after the
    // second is open, and isn't its answer.
    await alice.ev(`document.getElementById('photo-remove').click(); closeTopDialog(); document.getElementById('photo-remove').click(); true`);
    await sleep(300);
    await alice.waitFor(`document.getElementById('confirm-dialog').open`, 'asked again, still open');
    await alice.click('#confirm-ok');
    await alice.waitFor(`!${img('#settings-avatar')} && !${img('#me-avatar')} && document.getElementById('me-avatar').textContent === document.getElementById('settings-name').textContent[0] && ${toast('photo was removed')} && document.getElementById('photo-remove').hidden`, 'photo removed: the initial on the settings button');
    if (await alice.ev(`closeTopDialog()`) !== true) throw new Error('back left the profile open');
    await alice.waitFor(`!document.getElementById('name-dialog').open`, 'back: the profile closed');
    if (await alice.ev(`closeTopDialog()`) !== false) throw new Error('back with no dialog open');
    await alice.click('#settings-back');
    await bob.waitFor(`!${contactRow(ALICE)}.querySelector('.avatar img') && ${contactRow(ALICE)}.querySelector('.avatar').textContent === ${JSON.stringify(ALICE[0])}`, 'bob sees the initial again');
  });

  await step('photo: the square to keep, resized by any corner while the opposite one stays', async () => {
    const { data } = await alice.page.call('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 300, height: 200, scale: 1 } });
    const file = join(profile, 'crop.png');
    writeFileSync(file, Buffer.from(data, 'base64'));
    await alice.click('#settings-button');
    await alice.click('#name-button');
    const { result } = await alice.page.call('Runtime.evaluate', { expression: `document.getElementById('photo-input')` });
    await alice.page.call('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
    await alice.waitFor(`!!document.querySelector('.crop-dialog')?.open && document.querySelector('.crop-box').offsetWidth > 0`, 'crop dialog');
    const square = async () => JSON.parse(await alice.ev(`(() => { const r = document.querySelector('.crop-box').getBoundingClientRect(); return JSON.stringify({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }); })()`));
    let now = await square();
    for (let last; JSON.stringify(last) !== JSON.stringify(now) || !await alice.ev(`document.getAnimations().every((a) => a.playState !== 'running')`);) { await sleep(150); last = now; now = await square(); }
    const mouse = (type, x, y) => alice.page.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
    const wide = (r) => r.right - r.left;
    // Sideways only, as a thumb goes; the last time much too far: it stays large enough to take hold of.
    for (const [x, y, by] of [['right', 'bottom', 40], ['left', 'top', 40], ['left', 'bottom', 40], ['right', 'top', 500]]) {
      const px = now[x] + (x === 'left' ? 3 : -3), py = now[y] + (y === 'top' ? 3 : -3), before = now;
      await mouse('mousePressed', px, py);
      await mouse('mouseMoved', px + (x === 'left' ? by : -by) / 2, py);
      await mouse('mouseMoved', px + (x === 'left' ? by : -by), py);
      await mouse('mouseReleased', px + (x === 'left' ? by : -by), py);
      now = await square();
      const stays = [x, y].every((edge) => Math.abs(now[opposite[edge]] - before[opposite[edge]]) < 1.5);
      const size = by === 40 ? wide(before) - 20 : 96;
      if (!stays || Math.abs(wide(now) - size) > 1.5) throw new Error(`the ${y} ${x} corner, ${by} px in: ${JSON.stringify(before)} became ${JSON.stringify(now)}`);
    }
    await alice.shot('photo-crop-corners');
    await alice.click('.crop-dialog .dialog-close');
    await alice.click('#name-dialog .dialog-close');
    await alice.click('#settings-back');
  });

  await step('what a phone kept by itself becomes the account\'s; the back office\'s changes reach the phone', async () => {
    const mine = (settings) => bob.ev(`api('GET', 'me').then((r) => ${settings})`);
    if (!await mine(`r.settings.theme === '' && r.settings.say === null && r.settings.flash === null`)) throw new Error('chosen already');
    await bob.ev(`localStorage.setItem('twogether-theme', 'light'); localStorage.setItem('test-says', 'true'); true`);
    await bob.goto(APP);
    await bob.waitFor(`api('GET', 'me').then((r) => r.settings.theme === 'light' && r.settings.say === true && r.settings.flash === null)`, 'in the account now');
    // As the back office sends them.
    await bob.ev(`api('PUT', 'settings', { theme: 'system', say: false, flash: true }).then(() => true)`);
    await bob.waitFor(`twogetherTheme.chosen() === 'system' && localStorage.getItem('test-says') === 'false' && localStorage.getItem('test-flash') === 'on'
      && !document.getElementById('say-toggle').checked && document.getElementById('flash-toggle').checked`, 'the phone does as told');
    // What the phone kept no longer counts.
    await bob.ev(`localStorage.setItem('test-says', 'true'); true`);
    await bob.goto(APP);
    await bob.waitFor(`localStorage.getItem('test-says') === 'false' && !document.getElementById('say-toggle').checked`, 'the account decides');
    await bob.ev(`api('PUT', 'settings', { flash: false }).then(() => true)`);
    await bob.waitFor(`!document.getElementById('flash-toggle').checked`, 'as before');
  });

  await step('settings: the theme follows the system, or light or dark as chosen', async () => {
    const theme = 'document.documentElement.dataset.theme';
    const system = (value) => bob.page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    await system('light');
    await bob.waitFor(`${theme} === 'light'`, 'system light');
    await system('dark');
    await bob.waitFor(`${theme} === 'dark'`, 'system dark');
    await bob.click('#settings-button');
    await bob.waitFor(visible('#settings') + ` && document.getElementById('theme-value').textContent === 'System'`, 'settings, following the system');
    if (await bob.ev(`document.getElementById('theme-value').textContent`) !== 'System') throw new Error('theme row value');
    await bob.click('#theme-button');
    await bob.waitFor(visible('#theme-dialog'), 'theme menu open');
    await bob.click('label[for=theme-light]');
    await bob.waitFor(`!${visible('#theme-dialog')} && document.getElementById('theme-value').textContent === 'Light'`, 'menu closed, Light shown');
    await bob.waitFor(`${theme} === 'light' && getComputedStyle(document.body).backgroundColor === 'rgb(244, 246, 251)'`, 'light chosen');
    await sleep(400); // let the colour transitions finish before the screenshot
    await bob.shot('settings-light-phone');
    // At the bottom, small: the website and the privacy policy (no row of its own).
    const links = await bob.ev(`[...document.querySelectorAll('.app-footer a')].filter((a) => a.getClientRects().length).map((a) => a.textContent + ' ' + a.getAttribute('href')).join()`);
    if (links !== 'Website https://3-1gether.github.io/2gether/,Privacy policy /privacy.html') throw new Error(`settings links: ${links}`);
    // The dots between them aren't part of the links (tapping one opens nothing).
    if (await bob.ev(`[...document.querySelectorAll('.app-footer a')].some((a) => getComputedStyle(a, '::before').content !== 'none')`)) throw new Error('a separator inside a link');
    // No tap flash over clickable things.
    if (await bob.ev(`getComputedStyle(document.getElementById('signout')).webkitTapHighlightColor`) !== 'rgba(0, 0, 0, 0)') throw new Error('tap highlight');
    if (await bob.ev(`!!document.querySelector('#settings .settings-row[href]')`)) throw new Error('a privacy row in Settings');
    const themeCalls = `bridgeCalls.filter((c) => c[0] === 'setTheme').map((c) => c[1]).join()`;
    if (await bob.ev(themeCalls) !== 'light') throw new Error(`setTheme bridge: ${await bob.ev(themeCalls)}`);
    // Kept across reloads, whatever the system says; call screens stay dark.
    await bob.goto(APP);
    await bob.waitFor(`${theme} === 'light' && ${visible('#home')}`, 'still light after a reload');
    if (await bob.ev(`getComputedStyle(document.getElementById('incoming-name')).color`) !== 'rgb(232, 235, 242)') throw new Error('the ringing screen is not dark');
    await bob.shot('home-light-phone');
    // The phone's back button closes the settings.
    await bob.click('#settings-button');
    await bob.waitFor(visible('#settings'), 'settings again');
    await bob.ev('history.back(); true');
    await bob.waitFor(visible('#home') + ` && location.hash === ''`, 'back closes the settings');
    await bob.click('#settings-button');
    await bob.click('#theme-button');
    await bob.click('label[for=theme-system]');
    await bob.waitFor(`${theme} === 'dark'`, 'back to the system theme');
    // (the reload reset the recorded bridge calls)
    if (await bob.ev(themeCalls) !== 'system') throw new Error(`setTheme bridge: ${await bob.ev(themeCalls)}`);
    await bob.click('#settings-back');
  });

  await step('settings: the sound and camera check; a call ends it', async () => {
    const live = `check.stream.getTracks().map((x) => x.kind + ':' + x.readyState).sort().join()`;
    const ringText = text('#check-ring-text'), button = text('#check-ring');
    await bob.click('#settings-button');
    await bob.click('#check-button');
    await bob.waitFor(`${visible('#check-dialog')} && check.stream && ${live} === 'audio:live,video:live' && document.getElementById('check-video').videoWidth > 0`, 'own picture');
    await bob.waitFor(`${text('#check-mic-text')} === 'Your microphone works.'`, 'the microphone heard (the fake one beeps)');
    await bob.shot('sound-check-phone');
    // The phone's own ringtone, with your own name; it says how loud; Stop ends it.
    await bob.ev(`bridgeCalls.length = 0; true`);
    await bob.click('#check-ring');
    await bob.waitFor(`${ringText} === 'Your phone rings at volume 70%.' && ${button} === 'Stop'`, 'rings');
    const rang = await bob.ev(`JSON.stringify([bridgeCalls, me])`).then(JSON.parse);
    if (rang[0][0].join() !== 'ring,check' || rang[0][1][0] !== 'sayCaller' || rang[0][1][3] !== rang[1]) throw new Error(`ringtone: ${JSON.stringify(rang)}`);
    await bob.click('#check-ring');
    await bob.waitFor(`${button} === 'Play the ringtone' && bridgeCalls.at(-1)[0] === 'stopRinging'`, 'stopped');
    for (const [report, says] of [
      ['{"ringer":"silent","volume":0,"dnd":false}', 'Your phone is on silent: calls make no sound.'],
      ['{"ringer":"sound","volume":10,"dnd":false}', 'Your phone rings quietly (volume 10%). Turn the ring volume up.'],
    ]) {
      await bob.ev(`window.ringBefore ||= TwogetherNative.ring; TwogetherNative.ring = () => ${JSON.stringify(report)}; true`);
      await bob.click('#check-ring');
      await bob.waitFor(`${ringText} === ${JSON.stringify(says)}`, says);
      await bob.click('#check-ring');
    }
    await bob.ev(`TwogetherNative.ring = ringBefore; true`);
    // Recorded and played back.
    await bob.click('#check-record');
    await bob.waitFor(`${text('#check-record')} === 'Recording: say something…'`, 'recording');
    await bob.waitFor(`${text('#check-record')} === 'Playing…'`, 'playing');
    await bob.waitFor(`${text('#check-record')} === 'Record and listen' && !document.getElementById('check-record').disabled`, 'played');
    // Closed: the camera and microphone are off.
    await bob.ev(`window.checked = check.stream; document.querySelector('#check-dialog [data-close]').click(); true`);
    const off = `checked.getTracks().every((x) => x.readyState === 'ended') && !check && !${visible('#check-dialog')}`;
    await bob.waitFor(off, 'all off');
    // A call while it rings for the check: the check ends, and the call's ringing goes on.
    await bob.click('#check-button');
    await bob.waitFor(`check && check.stream`, 'open again');
    await bob.click('#check-ring');
    await bob.ev(`window.checked = check.stream; bridgeCalls.length = 0; gotIncoming({id: 'made-up', from: 'mom', name: 'Mom', video: false}); true`);
    await sleep(500);
    const calls = await bob.ev(`bridgeCalls.map((c) => c.join(':')).join()`);
    if (!await bob.ev(off) || !calls.endsWith('ring:made-up,sayCaller:made-up:Mom:mom')) throw new Error(`a call during the check: ${calls}`);
    await bob.ev(`dismissIncoming('made-up'); true`);
    // The switch the phone keeps, and the account.
    await bob.waitFor(`${visible('#say-row')} && !document.getElementById('say-toggle').checked`, 'say who is calling, off');
    await bob.click('#say-toggle');
    await bob.waitFor(`localStorage.getItem('test-says') === 'true' && api('GET', 'me').then((r) => r.settings.say)`, 'the app and the account told');
    // The camera light too: the phone keeps it; no switch on a phone without a light.
    await bob.waitFor(`${visible('#flash-row')} && !document.getElementById('flash-toggle').checked`, 'blink while it rings, off');
    await bob.click('#flash-toggle');
    await bob.waitFor(`localStorage.getItem('test-flash') === 'on' && api('GET', 'me').then((r) => r.settings.flash)`, 'the app and the account told to blink');
    await bob.shot('settings-calls-phone');
    await bob.click('#settings-back');
    // Without a camera or microphone it says which is missing; a browser plays the page's own tone.
    await alice.click('#settings-button');
    if (await alice.ev(`${visible('#say-row')} || ${visible('#flash-row')}`)) throw new Error("the app's switches, in a browser");
    await alice.ev(`window.gum = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = async (w) => { if (w.video) throw new Error('no camera'); return gum.call(navigator.mediaDevices, w); }; true`);
    await alice.click('#check-button');
    await alice.waitFor(`${text('#check-camera-error')} === "Couldn't use the camera: no camera" && ${visible('#check-mic')} && !${visible('#check-video')}`, 'no camera, but the microphone');
    await alice.click('#check-ring');
    await alice.waitFor(`${ringText} === 'This is how a call sounds here.' && !!toneGain`, 'the tone');
    await alice.ev(`navigator.mediaDevices.getUserMedia = gum; document.querySelector('#check-dialog [data-close]').click(); true`);
    await alice.waitFor(`!check && !toneGain`, 'closed and quiet');
    await alice.click('#settings-back');
  });

  await step("language: the device's, or Persian or English as chosen (Persian right to left)", async () => {
    const contactsTab = `document.getElementById('tab-contacts').textContent`;
    const ua = await bob.ev('navigator.userAgent');
    const device = (acceptLanguage) => bob.page.call('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage });
    await device('fa-IR,fa');
    await bob.goto(APP);
    await bob.waitFor(`${visible('#home')} && document.documentElement.dir === 'rtl' && ${contactsTab} === 'مخاطبین' && document.title.startsWith('تماس‌ها')`, 'Persian, as the device');
    // A Latin name and username stay apart, the name first (on the right).
    const gap = await bob.ev(`(() => {
      const saved = contacts;
      contacts = ['ladan.a', 'ladan.b'].map((username) => ({username, name: 'Ladan', avatar: 0, online: false, seen: 0}));
      renderContacts();
      const title = document.querySelector('#contacts .row-title');
      const r = document.createRange(); r.selectNodeContents(title.firstChild);
      const name = r.getBoundingClientRect(), user = title.querySelector('.row-username').getBoundingClientRect();
      contacts = saved; renderContacts();
      return name.left - user.right;
    })()`);
    if (!(gap >= 4)) throw new Error(`name and username gap in Persian: ${gap}px`);
    await bob.shot('home-persian-phone');
    const over = await bob.ev(`(() => { showOver({ peer: 'ladan', since: Date.now() - 3900000 }); const s = $('again-text').textContent.replace(/[\\u2068\\u2069]/g, ''); hideAgain(); return s; })()`);
    if (over !== '۱ ساعت و ۵ دقیقه با هم حرف زدید') throw new Error(`a call that ended, in Persian: ${over}`);
    await bob.click('#settings-button');
    await bob.waitFor(`${visible('#settings')} && document.getElementById('lang-value').textContent === 'مانند دستگاه' && document.getElementById('settings-title').textContent === 'تنظیمات'`, 'settings in Persian, following the device');
    await bob.shot('settings-persian-phone');
    // The call screen is mirrored too: the self view top left, the name from the right.
    const rtlCall = await bob.ev(`(() => {
      const c = document.getElementById('call');
      c.hidden = false; c.className = 'call theme-dark remote-video local-video';
      const v = document.getElementById('local-video').getBoundingClientRect(), info = document.querySelector('.call-info');
      const name = document.getElementById('call-name'); name.textContent = 'زهرا';
      const n = name.getBoundingClientRect();
      return { pip: v.left, nameRight: n.right, w: innerWidth, dir: getComputedStyle(info).direction };
    })()`);
    await bob.shot('call-persian-phone');
    await bob.ev(`(() => { const c = document.getElementById('call'); c.hidden = true; c.className = 'call theme-dark'; return true; })()`);
    if (!(rtlCall.dir === 'rtl' && rtlCall.pip < 40 && rtlCall.nameRight > rtlCall.w - 40)) throw new Error(`call screen not mirrored: ${JSON.stringify(rtlCall)}`);
    await bob.click('#lang-button');
    await bob.waitFor(visible('#lang-dialog') + ` && document.getElementById('lang-dialog-title').textContent === 'زبان'`, 'language menu, in Persian');
    await bob.shot('language-menu-persian-phone');
    await bob.click('label[for=lang-en]');
    await bob.waitFor(`document.documentElement.dir === 'ltr' && ${contactsTab} === 'Contacts' && localStorage.getItem('twogether-lang') === 'en'`, 'English chosen over the device');
    // Reopened after the reload (and after a reload of that, as the app does when it restarts the screen): English is the one ticked.
    for (const reload of [false, true]) {
      if (reload) {
        await bob.ev(`location.reload(); true`);
        await bob.waitFor(`${visible('#home')} && ${contactsTab} === 'Contacts'`, 'reloaded');
      }
      await bob.click('#settings-button');
      await bob.click('#lang-button');
      await bob.waitFor(visible('#lang-dialog'), 'language menu');
      const ticked = await bob.ev(`[document.querySelector('input[name=lang]:checked')?.value, document.getElementById('lang-value').textContent].join()`);
      if (ticked !== 'en,English') throw new Error(`language menu after choosing English (reload ${reload}): ${ticked}`);
      await bob.ev(`document.getElementById('lang-dialog').close(); document.getElementById('settings-back').click(); true`);
    }
    // The app restarts its screen after a language change and restores the page from history,
    // radios and all: the menu ticks the stored choice, not the restored one.
    await bob.ev(`addEventListener('unload', () => {}); document.getElementById('lang-fa').checked = true; true`);
    await bob.ev(`location.href = location.pathname + '?away'; true`);
    await bob.waitFor(`location.search === '?away' && ${visible('#home')}`, 'navigated away');
    await bob.ev(`history.back(); true`);
    await bob.waitFor(`location.search === '' && ${visible('#home')} && ${contactsTab} === 'Contacts'`, 'back, restored from history');
    await bob.click('#settings-button');
    await bob.click('#lang-button');
    await bob.waitFor(visible('#lang-dialog'), 'language menu after restore');
    const restored = await bob.ev(`document.querySelector('input[name=lang]:checked')?.value`);
    if (restored !== 'en') throw new Error(`language menu after a history restore: ${restored}`);
    await bob.ev(`document.getElementById('lang-dialog').close(); document.getElementById('settings-back').click(); true`);
    await bob.ev(`localStorage.removeItem('twogether-lang'); true`);
    await device('en-US,en');
    await bob.goto(APP);
    await bob.waitFor(`${visible('#home')} && document.documentElement.dir === 'ltr' && ${contactsTab} === 'Contacts'`, 'back to English');
    // The account's language (English, chosen above) comes from the server then, and starts the page once more.
    await bob.waitFor(`localStorage.getItem('twogether-lang') === 'en' && ${visible('#home')} && events?.readyState === 1`, "the account's language");
  });

  await step('the other side goes offline', async () => {
    // In the app, signing out (and only that) tells it to show its server picker, after logout.
    if (await bob.ev(`bridgeCalls.some((c) => c[0] === 'signedOut')`)) throw new Error('signedOut before signing out');
    await bob.click('#settings-button');
    await bob.click('#signout');
    await bob.waitFor(`document.getElementById('confirm-dialog').open`, 'asked first');
    await bob.click('#confirm-ok');
    await bob.waitFor(visible('#auth-form') + ` && bridgeCalls.at(-1)[0] === 'signedOut'`, 'bob signed out, the app told');
    const bridge = await bob.ev(`bridgeCalls.map((c) => c.join(':'))`);
    if (bridge.at(-2) !== 'unregisterPush:200') throw new Error(`unregisterPush must come before logout: ${bridge}`);
    await alice.waitFor(`/^Seen \\d?\\d:\\d\\d/.test(${contactRow(BOB)}.querySelector('.row-sub').textContent)`, 'bob offline');
  });

  await step('phone layout: no horizontal scrolling', async () => {
    for (const [t, sel] of [[alice, '#home'], [bob, '#auth']]) {
      await t.phone();
      await sleep(300);
      const r = await t.ev(`({ sw: document.documentElement.scrollWidth, w: innerWidth, shown: ${visible(sel)} })`);
      if (r.sw > r.w || !r.shown) throw new Error(`${t.name}: ${JSON.stringify(r)}`);
      await t.shot(`${t.name}-phone`);
    }
  });

  await step('contacts: the most recent call first, then alphabetical (last seen and online do not matter)', async () => {
    const order = await alice.ev(`(() => {
      const saved = [contacts, historyEntries];
      const at = (ms) => new Date(ms).toISOString();
      contacts = [
        {username: 'seen-1000', name: '', avatar: 0, online: false, seen: 1000},
        {username: 'online', name: '', avatar: 0, online: true, seen: 100},
        {username: 'called-5000', name: '', avatar: 0, online: false, seen: 500},
        {username: 'b-never', name: '', avatar: 0, online: false, seen: 0},
        {username: 'called-3000', name: '', avatar: 0, online: false, seen: 9000},
        {username: 'a-never', name: '', avatar: 0, online: false, seen: 0},
      ];
      historyEntries = [
        {id: 'x', peer: 'called-5000', started: at(5000), direction: 'out', video: false, status: 'completed'},
        {id: 'y', peer: 'called-3000', started: at(3000), direction: 'in', video: false, status: 'missed'},
        {id: 'z', peer: 'called-3000', started: at(1000), direction: 'out', video: true, status: 'completed'},
      ];
      renderContacts();
      const o = [...document.querySelectorAll('#contacts .row')].map((r) => r.dataset.username);
      [contacts, historyEntries] = saved;
      renderContacts();
      return o.join();
    })()`);
    const never = await alice.ev(`[...document.querySelectorAll('#contacts .row')].length`) && await alice.ev(`(() => { const saved = contacts; contacts = [{username: 'x', name: '', avatar: 0, online: false, seen: 0}]; renderContacts(); const s = document.querySelector('#contacts .row-sub').textContent; contacts = saved; renderContacts(); return s; })()`);
    if (order !== 'called-5000,called-3000,a-never,b-never,online,seen-1000' || never !== 'Never seen') throw new Error(`contacts order: ${order}; ${never}`);
  });

  await step('event socket: the session goes inside it, never in its address', async () => {
    const urls = await alice.ev('wsUrls');
    if (!urls.some((u) => u.endsWith('/calls-api/v1/events')) || urls.some((u) => /session=/.test(u))) throw new Error(`event socket URLs: ${urls}`);
    // A session in the address counts for nothing (no event comes, however right it is); a wrong one inside is closed.
    const r = await alice.ev(`(async () => {
      const url = API.replace(/^http/, 'ws') + 'events';
      const opened = (ws) => new Promise((ok) => { ws.onopen = () => ok('open'); ws.onclose = () => ok('closed'); });
      const old = new WebSocket(url + '?session=' + encodeURIComponent(session));
      let got = 0; old.onmessage = () => got++;
      await opened(old);
      await api('PUT', 'name', {name: document.getElementById('settings-name').textContent});
      await new Promise((ok) => setTimeout(ok, 700));
      old.close();
      const bad = new WebSocket(url);
      await opened(bad);
      const closed = new Promise((ok) => { bad.onclose = () => ok('closed'); setTimeout(() => ok('still open'), 5000); });
      bad.send(JSON.stringify({session: 'nope'}));
      return { old: got, bad: await closed };
    })()`);
    if (r.old !== 0 || r.bad !== 'closed') throw new Error(JSON.stringify(r));
  });

  await step('the server was updated: the page starts again by itself, not under an open dialog, and once', async () => {
    const reconnected = async () => { await alice.waitFor(`events?.readyState === 1`, 'connected', 35000); await alice.ev(`window.was = events; events.close(); true`); await alice.waitFor(`events && events !== window.was && events.readyState === 1`, 'connected again', 8000); await sleep(700); };
    await alice.ev(`window.old = true; true`); await reconnected();
    if (!await alice.ev(`window.old === true`)) throw new Error('started again without an update');
    await alice.ev(`window.COMMIT = 'older'; document.getElementById('lang-dialog').showModal(); true`); await reconnected();
    if (!await alice.ev(`window.old === true`)) throw new Error('started again under an open dialog');
    await alice.ev(`document.getElementById('lang-dialog').close(); document.dispatchEvent(new Event('visibilitychange')); true`);
    await alice.waitFor(`!window.old && ${visible('#home')} && window.COMMIT !== 'older' && events?.readyState === 1`, 'the new page', 8000);
    await alice.ev(`window.old = true; window.COMMIT = 'older'; true`); await reconnected();
    if (!await alice.ev(`window.old === true`)) throw new Error('started again twice for the same version');
  });
  await step("contacts: a person's card, to call or remove them (no remove button in the list)", async () => {
    if (await alice.ev(`!!${contactRow(CAROL)}.querySelector('.remove')`)) throw new Error('a remove button in the list');
    await alice.ev(`${contactRow(CAROL)}.querySelector('.row-open').click(); true`, true);
    await alice.waitFor(`${visible('#contact-dialog')} && ${text('#contact-name')} === ${JSON.stringify(CAROL)} && ${text('#contact-presence')} !== ''
      && document.getElementById('contact-photo').getBoundingClientRect().width >= 160`, "carol's card, with a large picture");
    await alice.shot('contact-card-phone');
    await alice.click('#contact-voice');
    await carol.waitFor(ringingFrom(ALICE), 'the card calls');
    await alice.click('#hangup');
    await carol.waitFor(idle, 'carol idle');
    await alice.ev(`${contactRow(CAROL)}.querySelector('.row-open').click(); true`, true);
    await alice.waitFor(visible('#contact-dialog'), 'the card again');
    await alice.click('#contact-remove');
    await alice.waitFor(`${visible('#confirm-dialog')} && ${text('#confirm-title')} === ${JSON.stringify(`Remove ${CAROL}?`)}`, 'asked first');
    await alice.click('#confirm-ok');
    await alice.waitFor(`!${contactRow(CAROL)} && ${toast('removed')}`, 'carol removed');
  });

  await step('no script errors', async () => {
    // Not: the server's answer for a stream closed a moment before, or what a stream still says after the call was
    // hung up; protocol.js (Galène's) drops both with an error.
    const late = /^EXCEPTION Error: (unknown (up )?stream\n\s+at ServerConnection\.(gotAnswer|gotRemoteIce) |Connection is not open\n\s+at ServerConnection\.send .*\n\s+at Stream\.(gotLocalIce|abort) )/;
    const bad = tabs.flatMap((t) => t.logs.filter((l) => l.startsWith('EXCEPTION') && !late.test(l)).map((l) => `${t.name}: ${l}`));
    if (bad.length) throw new Error(bad.join('\n'));
  });
} catch (e) {
  exitCode = 1;
  for (const t of tabs) if (t.logs.length) console.log(`\n${t.name} console:\n  ` + t.logs.slice(-15).join('\n  '));
} finally {
  try { await browser.call('Browser.close'); } catch {}
  chrome.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}

const failed = results.filter(([ok]) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(exitCode || (failed ? 1 : 0));
