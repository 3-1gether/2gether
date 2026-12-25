// Browser test: removing a contact in the calls app (web/calls.html) asks for
// confirmation; the ✕ keeps the contact, Remove deletes it.  Same approach as
// ui-e2e.mjs: headless Chromium over CDP, no npm dependencies.
//
// The server needs writable groups and a global admin (to create the two accounts),
// e.g. data/config.json:
//   {"writableGroups": true, "users": {"admin": {"password": "adminpw", "permissions": "admin"}}}
//
// Run:  BASE_URL=http://127.0.0.1:8580 node tests/calls-contacts-e2e.mjs
// Env:  BASE_URL (required), ADMIN_USER=admin, ADMIN_PASS=adminpw, CHROMIUM=/usr/bin/chromium

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.env.BASE_URL || '').replace(/\/$/, '');
if (!BASE) { console.error('BASE_URL is required'); process.exit(2); }
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'adminpw';
const RUN = Math.random().toString(36).slice(2, 8);
const A = `ann-${RUN}`, B = `ben-${RUN}`, PW = 'contacts-pw-1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adminAuth = 'Basic ' + Buffer.from(`${ADMIN_USER}:${ADMIN_PASS}`).toString('base64');
// The back office's API (docs/calls-api.md): this server is built without Galène's own admin API.
const admin = (method, path, body) =>
  fetch(`${BASE}/calls-api/v1/admin/${path}`, { method, body: body && JSON.stringify(body), headers: { Authorization: adminAuth, 'Content-Type': 'application/json' } });

const profile = mkdtempSync(join(tmpdir(), 'twogether-calls-contacts-'));
const chrome = spawn(process.env.CHROMIUM || '/usr/bin/chromium', [
  '--mute-audio', '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--window-size=1280,800', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const browserWs = await new Promise((resolve, reject) => {
  let buf = '';
  const t = setTimeout(() => reject(new Error('Chromium did not start')), 20000);
  chrome.stderr.on('data', (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); resolve(m[1]); } });
});

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map(), listeners = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) for (const l of listeners) l(m);
  };
  const call = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  return { call, on: (f) => listeners.push(f), opened: new Promise((r) => { ws.onopen = r; }) };
}

const browser = connect(browserWs);
await browser.opened;
const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank' });
const page = connect(`ws://${new URL(browserWs).host}/devtools/page/${targetId}`);
await page.opened;
const errors = [];
page.on((m) => { if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
await page.call('Runtime.enable');
await page.call('Page.enable');

const ev = async (expression) => {
  const r = await page.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};
async function waitFor(expr, label, timeout = 10000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await ev(expr); if (last) return last; } catch (e) { last = e.message; }
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
}
async function goto(url) {
  const loaded = new Promise((r) => page.on((m) => { if (m.method === 'Page.loadEventFired') r(); }));
  await page.call('Page.navigate', { url });
  await Promise.race([loaded, sleep(10000)]);
}
const visible = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; })()`;
const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '')`;
const fill = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; return true; })()`);
const row = (name) => `[...document.querySelectorAll('#users .user-row')].find((r) => r.querySelector('.user-name').textContent === ${JSON.stringify(name)})`;

const results = [];
async function step(name, f) {
  try { await f(); results.push(true); console.log(`ok   ${name}`); } catch (e) { results.push(false); console.log(`FAIL ${name}: ${e.message}`); }
}
const contact = (name) => `document.querySelector('#contacts li[data-username=${JSON.stringify(name)}]')`;

try {
  await step('two calling accounts; the first signs in and adds the second', async () => {
    for (const u of [A, B]) {
      const r = await admin('POST', 'accounts', { username: u });
      if (r.status !== 201) throw new Error(`create ${u}: ${r.status}`);
      await admin('PUT', `passwords/${u}`, { password: PW });
    }
    await goto(`${BASE}/calls/`);
    await waitFor(visible('#auth-form'), 'sign-in form');
    await fill('#auth-username', A);
    await fill('#auth-password', PW);
    await ev(`document.getElementById('auth-form').requestSubmit(); true`);
    await waitFor(visible('#empty-add'), 'contacts screen, empty');
    await ev(`document.getElementById('empty-add').click(); true`);
    await waitFor(visible('#add-form'), 'add dialog');
    await fill('#add-username', B);
    await ev(`document.getElementById('add-form').requestSubmit(); true`);
    await waitFor(`!!${contact(B)}`, 'contact listed');
  });

  await step('remove asks for confirmation, and the ✕ keeps the contact', async () => {
    await ev(`${contact(B)}.querySelector('.row-open').click(); true`);
    await waitFor(visible('#contact-dialog'), "the person's card");
    await ev(`document.getElementById('contact-remove').click(); true`);
    await waitFor(`document.getElementById('confirm-dialog').open && ${text('#confirm-title')}.includes(${JSON.stringify(B)})`, 'confirmation');
    if (!(await ev(`document.activeElement.matches('#confirm-dialog .dialog-close')`))) throw new Error('the ✕ is not focused');
    await ev(`document.querySelector('#confirm-dialog .dialog-close').click(); true`);
    await waitFor(`!document.getElementById('confirm-dialog').open`, 'dialog closed');
    await sleep(500);
    if (!(await ev(`!!${contact(B)}`))) throw new Error('contact removed after ✕');
    const r = await fetch(`${BASE}/calls-api/v1/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: A, password: PW }) });
    const { session } = await r.json();
    const list = await (await fetch(`${BASE}/calls-api/v1/contacts`, { headers: { Authorization: 'Bearer ' + session } })).json();
    if (!list.some((c) => c.username === B)) throw new Error('contact gone on the server after ✕');
  });

  await step('confirming removes the contact', async () => {
    await ev(`${contact(B)}.querySelector('.row-open').click(); true`);
    await waitFor(visible('#contact-dialog'), "the person's card");
    await ev(`document.getElementById('contact-remove').click(); true`);
    await waitFor(`document.getElementById('confirm-dialog').open`, 'confirmation');
    await ev(`document.getElementById('confirm-ok').click(); true`);
    await waitFor(`!${contact(B)}`, 'contact removed');
  });

  await step('no script errors', async () => { if (errors.length) throw new Error(errors.join(' | ')); });
} finally {
  for (const u of [A, B]) await admin('DELETE', `accounts/${u}`).catch(() => {});
  try { await browser.call('Browser.close'); } catch {}
  chrome.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
