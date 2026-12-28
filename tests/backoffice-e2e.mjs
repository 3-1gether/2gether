// Browser end-to-end test for the back office (web/admin/, docs/calls-api.md "Back office"):
// browser only, administrators only; accounts (add with an invite link, rename, roles, new
// sign-in link, set a password, delete; phones and their app's version), the calls
// going on with their quality, and past calls with theirs.  Also: the site has no
// start page or meeting, admin or stats pages any more.  Headless Chromium over CDP with a
// fake camera, no npm dependencies (Node >= 22).
//
// The server needs writable groups and a global admin (to make the first administrator):
//   D/data/config.json: {"writableGroups": true, "users": {"admin": {"password": "adminpw", "permissions": "admin"}}}
//   twogether -insecure -http 127.0.0.1:8580 -static web -data D/data -groups D/groups -turn ""
//
// Run:  BASE_URL=http://127.0.0.1:8580 node tests/backoffice-e2e.mjs
// Env:  BASE_URL (required), ADMIN_USER=admin, ADMIN_PASS=adminpw, CHROMIUM=/usr/bin/chromium,
//       SCREENSHOTS=<dir> to save screenshots.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.env.BASE_URL || '').replace(/\/$/, '');
if (!BASE) { console.error('Set BASE_URL, e.g. BASE_URL=http://127.0.0.1:8580'); process.exit(2); }
const SHOTS = process.env.SCREENSHOTS || '';
const RUN = Math.random().toString(36).slice(2, 7);
const [BOSS, PAT, KIM, NEWBIE, GRANDMA, GRANDPA] = ['boss', 'pat', 'kim', 'new', 'grandma', 'grandpa'].map((n) => `${n}-${RUN}`);
const PASSWORD = 'correct horse';
const OFFICE = `${BASE}/admin/`;
const API = `${BASE}/calls-api/v1/`;
const basic = 'Basic ' + Buffer.from(`${process.env.ADMIN_USER || 'admin'}:${process.env.ADMIN_PASS || 'adminpw'}`).toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, body, auth = basic) {
  const r = await fetch(API + path, { method, headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
}

/** An account with a password (through an invite, as people get one); its session. */
async function account(username, admin = false) {
  const inv = await call('POST', 'admin/accounts', { username });
  if (inv.status !== 201) throw new Error(`add ${username}: ${inv.status}`);
  const c = await call('POST', 'claim', { username, code: inv.body.code, password: PASSWORD });
  if (admin) await call('PUT', `admin/roles/${username}`, { admin: true });
  return c.body.session;
}

// ---------- browser ----------

const profile = mkdtempSync(join(tmpdir(), 'twogether-office-'));
const chrome = spawn(process.env.CHROMIUM || '/usr/bin/chromium', [
  '--mute-audio', '--headless=new', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--autoplay-policy=no-user-gesture-required', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=1280,800', 'about:blank',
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
const tabs = [];

/** A tab in its own browser context; with app=true, a fake Android bridge. */
async function tab(name, { app = false } = {}) {
  const { browserContextId } = await browser.call('Target.createBrowserContext', {});
  const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank', browserContextId });
  const page = connect(`ws://${new URL(browserWs).host}/devtools/page/${targetId}`);
  await page.opened;
  const logs = [];
  page.on((m) => {
    if (m.method === 'Runtime.exceptionThrown')
      logs.push('EXCEPTION ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  });
  await page.call('Runtime.enable');
  await page.call('Page.enable');
  await page.call('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (app) await page.call('Page.addScriptToEvaluateOnNewDocument', { source: 'window.TwogetherNative = {};' });
  const ev = async (expression) => {
    const r = await page.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const t = {
    name, ev, logs,
    async goto(url) {
      const loaded = new Promise((r) => page.on((m) => { if (m.method === 'Page.loadEventFired') r(); }));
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
    click: (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) throw new Error('no ' + ${JSON.stringify(sel)}); e.click(); return true; })()`),
    fill: (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; return true; })()`),
    submit: (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).requestSubmit(); true`),
    async shot(file) {
      if (!SHOTS) return;
      const { data } = await page.call('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SHOTS, `${file}.png`), Buffer.from(data, 'base64'));
    },
    async files(sel, paths) {
      const { result } = await page.call('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)})` });
      await page.call('DOM.setFileInputFiles', { files: paths, objectId: result.objectId });
    },
    phone: (width = 390) => page.call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 2, mobile: true }),
  };
  tabs.push(t);
  return t;
}

const visible = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; })()`;
const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '')`;
const row = (u) => `document.querySelector('#accounts .row[data-username=${JSON.stringify(u)}]')`;
const rowText = (u) => `(${row(u)}?.textContent ?? '')`;
const manage = async (t, u) => {
  await t.ev(`${row(u)}.querySelector('button').click(); true`);
  await t.waitFor(visible('#account-dialog'), `${u}'s dialog`);
};
const contactRow = (u) => `[...document.querySelectorAll('#contacts .row')].find((r) => r.dataset.username === ${JSON.stringify(u)})`;

async function signInCalls(t, user) {
  await t.goto(`${BASE}/calls/`);
  await t.waitFor(visible('#auth-form'), 'calls sign-in');
  await t.fill('#auth-username', user);
  await t.fill('#auth-password', PASSWORD);
  await t.click('#auth-submit');
  await t.waitFor(visible('#home'), `${user} in calls`);
}

const results = [];
async function step(name, f) {
  const t0 = Date.now();
  try {
    await f();
    results.push(true);
    console.log(`ok   ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    results.push(false);
    console.log(`FAIL ${name}: ${e.message}`);
    for (const t of tabs) await t.shot(`fail-${results.length}-${t.name}`).catch(() => {});
    throw e;
  }
}

// ---------- tests ----------

let exitCode = 0;
try {
  const boss = await tab('boss');
  let newbieSession, patSession;

  await step('the site is the calls app: no start page, meeting, admin or stats pages', async () => {
    const root = await fetch(`${BASE}/`, { redirect: 'manual' });
    if (root.status < 300 || root.status > 308 || root.headers.get('location') !== '/calls/') throw new Error(`/: ${root.status} ${root.headers.get('location')}`);
    for (const p of ['/index.html', '/manage.html', '/stats.html', '/change-password.html', '/group/test/', '/mainpage.js'])
      if ((await fetch(BASE + p)).status !== 404) throw new Error(`${p} still exists`);
    await boss.goto(`${BASE}/calls/`);
    const brand = await boss.ev(`(() => { const b = document.querySelector('#home .brand'); return [b.tagName, b.textContent, !!b.querySelector('img.logo')].join(); })()`);
    if (brand !== 'SPAN,2gether,true') throw new Error(`calls title: ${brand}`);
  });

  await step('in the Android app: only a note to use a browser', async () => {
    const app = await tab('app', { app: true });
    await app.goto(OFFICE);
    await app.waitFor(`${visible('#in-app')} && !${visible('#auth')} && !${visible('#office')}`, 'browser-only note');
  });

  await step('a calling account that is not an administrator is turned away', async () => {
    await account(BOSS, true);
    patSession = await account(PAT);
    await account(KIM);
    await boss.goto(OFFICE);
    await boss.waitFor(visible('#auth-form'), 'sign-in form');
    if (await boss.ev(`document.documentElement.lang + document.documentElement.dir`) !== 'enltr') throw new Error('not English');
    await boss.fill('#auth-username', PAT);
    await boss.fill('#auth-password', PASSWORD);
    await boss.submit('#auth-form');
    await boss.waitFor(`${text('#auth-error')} === 'This account is not an administrator.' && !${visible('#office')} && !localStorage.getItem('twogether-admin-session')`, 'refused');
    await boss.fill('#auth-password', 'wrong password');
    await boss.submit('#auth-form');
    await boss.waitFor(`${text('#auth-error')} === 'Wrong username or password.'`, 'wrong password');
  });

  await step('an administrator signs in and sees every account', async () => {
    await boss.fill('#auth-username', BOSS);
    await boss.fill('#auth-password', PASSWORD);
    await boss.submit('#auth-form');
    await boss.waitFor(`${visible('#office')} && ${text('#office-user')} === ${JSON.stringify(BOSS)} && !!${row(PAT)} && !!${row(BOSS)}`, 'office');
    const tags = await boss.ev(`[${row(BOSS)}.querySelector('.tag')?.textContent, ${row(PAT)}.querySelector('.tag')?.textContent ?? null, ${row(PAT)}.querySelector('.row-sub').textContent].join('|')`);
    if (tags !== 'Admin||Never seen') throw new Error(`rows: ${tags}`);
    await boss.goto(OFFICE);
    await boss.waitFor(`${visible('#office')} && !!${row(PAT)}`, 'still signed in after a reload');
    // The server's version in the title and the tab; not before signing in, where anyone could read it.
    await boss.waitFor(`/^\\d+\\.\\d+\\.\\d+ \\([\\w+-]+\\)$/.test(${text('#office-version')}) && document.title === 'Back office · 2gether ' + ${text('#office-version')}`, 'version in the title');
    await boss.shot('office');
  });

  await step("the server's name: asked for until it has one (no closing it), then changed; the apps get it", async () => {
    const dialog = `document.getElementById('server-dialog')`;
    await boss.waitFor(`${dialog}.open && !${visible('#server-close')} && ${text('#server-dialog-title')} === 'Name this server' && ${text('#server-name')} === 'No name yet'`, 'asked for a name');
    const kept = await boss.ev(`(() => { const e = new Event('cancel', { cancelable: true }); ${dialog}.dispatchEvent(e); return e.defaultPrevented; })()`);
    if (!kept) throw new Error('Escape would close it');
    await boss.shot('server-name');
    // Blank is refused by the server too.
    await boss.fill('#server-input', '   ');
    await boss.submit('#server-form');
    await boss.waitFor(`${dialog}.open && ${text('#server-error')}.includes('1 to 64 characters')`, 'blank refused');
    await boss.fill('#server-input', 'Test server');
    await boss.submit('#server-form');
    await boss.waitFor(`!${dialog}.open && ${text('#server-name')} === 'Test server'`, 'named');
    // Changing it: the same window, closable now, with the name in it.
    // The name is the title: tapping it (or its pen) opens the window again.
    await boss.click('#server-edit');
    await boss.waitFor(`${dialog}.open && ${visible('#server-close')} && ${text('#server-dialog-title')} === 'Change the server name' && document.getElementById('server-input').value === 'Test server'`, 'change window');
    await boss.fill('#server-input', 'Home server');
    await boss.submit('#server-form');
    await boss.waitFor(`!${dialog}.open && ${text('#server-name')} === 'Home server'`, 'renamed');
    const me = await call('GET', 'me', undefined, `Bearer ${patSession}`);
    if (me.body?.server !== 'Home server') throw new Error(`GET me: ${JSON.stringify(me.body)}`);
    // Still named after a reload: no window.
    await boss.goto(OFFICE);
    await boss.waitFor(`${visible('#office')} && ${text('#server-name')} === 'Home server'`, 'after a reload');
    await sleep(1000);
    if (await boss.ev(`${dialog}.open`)) throw new Error('asked again');
  });

  await step('phones: their app and version, as each last reported it', async () => {
    const push = (version) => call('POST', 'push', { token: `pat-phone-${RUN}`, platform: 'android', version }, `Bearer ${patSession}`);
    if ((await push('1.3 (4)')).status !== 204) throw new Error('push registration refused');
    await boss.waitFor(`${rowText(PAT)}.includes('Android 1.3 (4)')`, "pat's phone", 12000);
    await push('1.4 (5)');
    await boss.waitFor(`${rowText(PAT)}.includes('Android 1.4 (5)')`, 'its new version', 12000);
    // Apps update from Google Play only: the server offers no APK.
    if ((await fetch(`${API}app/android`)).status !== 404) throw new Error('the server still offers an APK');
  });

  await step('add an account: an invite link that works once', async () => {
    await boss.click('#add-button');
    await boss.waitFor(visible('#add-dialog'), 'add dialog');
    await boss.fill('#add-username', PAT);
    await boss.submit('#add-form');
    await boss.waitFor(`${text('#add-error')} === 'this username is taken'`, 'taken');
    await boss.fill('#add-username', NEWBIE);
    await boss.fill('#add-name', 'Newbie N');
    await boss.submit('#add-form');
    await boss.waitFor(`${visible('#added-dialog')} && !${visible('#add-dialog')} && ${text('#added-title')} === 'Newbie N has an account now'`, 'which link');
    await boss.shot('which-link');
    await boss.click('#added-invite');
    await boss.waitFor(`!${visible('#added-dialog')} && ${visible('#link-dialog')} && ${text('#link-text')}.startsWith('Send this link to Newbie N.') && ${text('#link-points')}.includes('They choose their own password')`, 'invite link');
    await boss.shot('invite-link');
    const url = new URL(await boss.ev(`document.getElementById('link-url').value`));
    if (url.origin + url.pathname !== `${BASE}/invite/${NEWBIE}` || !url.searchParams.get('code')) throw new Error(`link: ${url}`);
    await boss.click('#link-dialog .dialog-close');
    await boss.waitFor(`${rowText(NEWBIE)}.includes('Invited, not joined yet') && ${row(NEWBIE)}.querySelector('.row-title').textContent === 'Newbie N' + ${JSON.stringify(NEWBIE)}`, 'invited row');
    const claim = (password) => call('POST', 'claim', { username: NEWBIE, code: url.searchParams.get('code'), password }, '');
    const c = await claim(PASSWORD);
    if (c.status !== 200) throw new Error(`claim: ${c.status}`);
    newbieSession = c.body.session;
    if ((await claim('another password')).status !== 410) throw new Error('the link worked twice');
    await boss.waitFor(`${rowText(NEWBIE)}.includes('Never seen')`, 'joined', 12000);
  });

  await step('an invite link for an account with a password: no code, nothing changes', async () => {
    await manage(boss, NEWBIE);
    if (await boss.ev(text('#account-invite')) !== 'Invite link' || await boss.ev(visible('#account-reset')) !== true) throw new Error('account buttons');
    await boss.click('#account-invite');
    await boss.waitFor(`${visible('#link-dialog')} && ${text('#link-title')} === 'Invite link' && ${text('#link-text')}.includes('with the password you gave them') && ${text('#link-points')}.includes('Their username is filled in')`, 'plain invite');
    await boss.shot('plain-invite-link');
    const url = new URL(await boss.ev(`document.getElementById('link-url').value`));
    if (url.href !== `${BASE}/invite/${NEWBIE}`) throw new Error(`link: ${url}`);
    await boss.click('#link-dialog .dialog-close');
    if ((await call('GET', 'me', undefined, `Bearer ${newbieSession}`)).status !== 200) throw new Error('signed out by a plain invite');
  });

  await step('a sign-in link: signs them in without the password, once; their other sessions stay', async () => {
    await manage(boss, NEWBIE);
    await boss.click('#account-signin');
    await boss.waitFor(`${visible('#link-dialog')} && ${text('#link-title')} === 'Sign-in link' && ${text('#link-points')}.includes('right away, without their password')`, 'sign-in link');
    await boss.shot('sign-in-link');
    const url = new URL(await boss.ev(`document.getElementById('link-url').value`));
    if (url.origin + url.pathname !== `${BASE}/invite/${NEWBIE}` || !url.searchParams.get('signin')) throw new Error(`link: ${url}`);
    await boss.click('#link-dialog .dialog-close');
    const n = await tab('newbie');
    // Someone else used this browser before, in the dark theme.
    await n.goto(`${BASE}/privacy.html`);
    await n.ev(`localStorage.setItem('twogether-theme', 'dark'); true`);
    await n.goto(url.href);
    // Opening it is all they do.
    await n.waitFor(`${visible('#home')} && ${visible('#contacts-empty')} && location.hash === ''`, 'signed in by the link');
    await n.waitFor(`twogetherTheme.chosen() === 'system' && api('GET', 'me').then((r) => r.settings.theme === '')`, "not the last person's theme");
    if ((await call('POST', 'sign-in', { username: NEWBIE, code: url.searchParams.get('signin') }, '')).status !== 410) throw new Error('the link worked twice');
    if ((await call('GET', 'me', undefined, `Bearer ${newbieSession}`)).status !== 200) throw new Error('signed out elsewhere');
  });

  /** Saves a suggested password in the window a sign-in link asks for first, and signs in with the link. */
  const linkAfterPassword = async (user) => {
    await boss.waitFor(`${visible('#password-dialog')} && ${text('#password-title')} === 'Set a password first' && ${text('#password-save')} === 'Save and make the link'`, 'asked for a password');
    await boss.click('#password-suggest');
    await boss.shot('password-for-sign-in-link');
    const password = await boss.ev(`document.getElementById('password-input').value`);
    await boss.submit('#password-form');
    await boss.waitFor(`document.querySelectorAll('dialog[open]').length === 1 && ${visible('#link-dialog')} && ${text('#link-title')} === 'Sign-in link'`, 'the link, and no other window');
    const code = new URL(await boss.ev(`document.getElementById('link-url').value`)).searchParams.get('signin');
    if ((await call('POST', 'sign-in', { username: user, code }, '')).status !== 200) throw new Error('the link signs nobody in');
    if ((await call('POST', 'login', { username: user, password }, '')).status !== 200) throw new Error('the password was not saved');
    await boss.click('#link-dialog .dialog-close');
  };
  const add = async (user) => {
    await boss.click('#add-button');
    await boss.fill('#add-username', user);
    await boss.submit('#add-form');
    await boss.waitFor(visible('#added-dialog'), 'which link');
  };

  await step('add an account with a sign-in link: asks for a password first', async () => {
    await add(GRANDMA);
    await boss.click('#added-signin');
    // Changed their mind: back to the choice.
    await boss.waitFor(visible('#password-dialog'), 'password window');
    await boss.click('#password-dialog .dialog-close');
    await boss.waitFor(`!${visible('#password-dialog')} && ${visible('#added-dialog')}`, 'the choice again');
    await boss.click('#added-signin');
    await linkAfterPassword(GRANDMA);
  });

  await step('a sign-in link for someone who has not joined: asks for a password first, then never again', async () => {
    await add(GRANDPA);
    await boss.click('#added-dialog .dialog-close'); // no link yet
    await boss.waitFor(`${rowText(GRANDPA)}.includes('Invited, not joined yet')`, 'added all the same');
    await manage(boss, GRANDPA);
    if (!await boss.ev(visible('#account-signin'))) throw new Error('no sign-in link offered');
    await boss.shot('account-not-joined');
    await boss.click('#account-signin');
    await linkAfterPassword(GRANDPA);
    await boss.waitFor(`!${rowText(GRANDPA)}.includes('Invited')`, 'has a password');
    await manage(boss, GRANDPA);
    await boss.click('#account-signin');
    await boss.waitFor(`${visible('#link-dialog')} && !${visible('#password-dialog')} && ${text('#link-title')} === 'Sign-in link'`, 'the link right away');
    await boss.click('#link-dialog .dialog-close');
  });

  await step('set a password: they sign in with it; their phone stays signed in', async () => {
    await manage(boss, NEWBIE);
    if (await boss.ev(text('#account-password')) !== 'Change password') throw new Error('password button');
    await boss.click('#account-password');
    await boss.waitFor(`${visible('#password-dialog')} && ${text('#password-title')} === 'Change password' && ${text('#password-text')}.includes('stay signed in')`, 'password dialog');
    await boss.click('#password-suggest');
    let suggested = await boss.ev(`document.getElementById('password-input').value`);
    if (!/^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[1-9][0-9]$/.test(suggested)) throw new Error(`suggested ${suggested}`);
    if (await boss.ev(`document.getElementById('password-input').type`) !== 'text') throw new Error('the suggestion is hidden');
    await boss.click('#password-input + .eye');
    await boss.fill('#password-input', 'a new password');
    await boss.click('#password-input + .eye');
    if (await boss.ev(`document.getElementById('password-input').type`) !== 'text') throw new Error('the eye shows no password');
    await boss.shot('set-password');
    await boss.submit('#password-form');
    await boss.waitFor(`!${visible('#password-dialog')} && ${visible('#account-dialog')}`, 'saved');
    if (await boss.ev(`document.getElementById('password-input').type`) !== 'password') throw new Error('still shown after saving');
    if ((await call('POST', 'login', { username: NEWBIE, password: 'a new password' }, '')).status !== 200) throw new Error('the new password');
    if ((await call('POST', 'login', { username: NEWBIE, password: PASSWORD }, '')).status !== 401) throw new Error('the old password still works');
    if ((await call('GET', 'me', undefined, `Bearer ${newbieSession}`)).status !== 200) throw new Error('signed out');
    await boss.click('#account-dialog .dialog-close');
  });

  await step('rename, roles (never your own), a password reset link that signs them out', async () => {
    await manage(boss, BOSS);
    if (await boss.ev(`${visible('#account-role')} || ${visible('#account-delete')}`)) throw new Error('can change their own role or delete themselves');
    await boss.click('#account-dialog .dialog-close');
    await manage(boss, NEWBIE);
    await boss.click('#account-rename');
    await boss.fill('#rename-input', 'Nina');
    await boss.submit('#rename-form');
    await boss.waitFor(`!${visible('#account-dialog')} && ${row(NEWBIE)}.querySelector('.row-title').firstChild.textContent === 'Nina'`, 'renamed');
    await manage(boss, NEWBIE);
    if (await boss.ev(text('#account-role')) !== 'Make admin') throw new Error('role button');
    await boss.click('#account-role');
    // Asked first, in red: an admin can manage every account.
    await boss.waitFor(`${visible('#confirm-dialog')} && ${text('#confirm-ok')} === 'Make admin' && document.getElementById('confirm-ok').classList.contains('danger')`, 'asked first');
    await boss.click('#confirm-ok');
    await boss.waitFor(`${row(NEWBIE)}.querySelector('.tag')?.textContent === 'Admin'`, 'admin now');
    await manage(boss, NEWBIE);
    await boss.click('#account-role');
    await boss.waitFor(`${visible('#confirm-dialog')} && ${text('#confirm-ok')} === 'Remove admin role'`, 'asked again');
    await boss.click('#confirm-ok');
    await boss.waitFor(`!${row(NEWBIE)}.querySelector('.tag')`, 'not admin');
    await manage(boss, NEWBIE);
    await boss.click('#account-reset');
    await boss.waitFor(`${visible('#confirm-dialog')} && ${text('#confirm-text')}.includes('signed out')`, 'confirm');
    await boss.click('#confirm-ok');
    await boss.waitFor(`${visible('#link-dialog')} && ${text('#link-title')} === 'Password reset link' && ${text('#link-points')}.includes('choose a new password')`, 'new link');
    await boss.click('#link-dialog .dialog-close');
    if ((await call('GET', 'me', undefined, `Bearer ${newbieSession}`)).status !== 401) throw new Error('still signed in');
    await boss.waitFor(`${rowText(NEWBIE)}.includes('Invited, not joined yet')`, 'invited again');
  });

  await step('calls now: who is calling whom, and how well it flows', async () => {
    const [p, k] = [await tab('pat'), await tab('kim')];
    await signInCalls(p, PAT);
    await signInCalls(k, KIM);
    await p.fill('#add-username', KIM);
    await p.submit('#add-form');
    await p.waitFor(`!!${contactRow(KIM)}`, 'kim in contacts');
    await p.ev(`${contactRow(KIM)}.querySelector('.call-video').click(); true`);
    await k.waitFor(visible('#incoming'), 'kim rings');
    await k.click('#accept-video');
    const accepted = Date.now();
    await boss.waitFor(`(() => { const r = document.querySelector('#live .live-call');
      return !!r && r.querySelector('.row-title').textContent === ${JSON.stringify(`${PAT} → ${KIM}`)}
        && /^Video call · \\d\\d:\\d\\d$/.test(r.querySelector('.row-sub').textContent)
        && [...r.querySelectorAll('.quality')].filter((q) => /sends (\\d+ kbit|[\\d.]+ Mbit)\\/s, [^·]* ms \\(AV1, Opus \\+ RED\\)/.test(q.textContent)).length === 2; })()`, 'the call with both sides flowing, and its codecs', 30000);
    if (await boss.ev(visible('#live-empty'))) throw new Error('"no calls" shown during a call');
    await boss.shot('calls-now');
    await sleep(accepted + 6000 - Date.now()); // the server samples a call's quality every 5 s
    await p.click('#hangup');
    await boss.waitFor(`!document.querySelector('#live .live-call') && ${visible('#live-empty')}`, 'call over', 12000);
    await boss.waitFor(`${rowText(PAT)}.includes('last call')`, 'last call shown');
    // Then a past call, with how each side's connection went (the server's round trips included).
    await boss.waitFor(`(() => { const r = document.querySelector('#past tbody tr');
      const cells = r ? [...r.cells].map((c) => c.textContent) : [];
      return ${visible('#past')} && !${visible('#past-empty')} && cells[1] === ${JSON.stringify(`${PAT} → ${KIM}`)}
        && cells[2] === 'Video' && cells[3] === 'Completed' && /^\\d\\d:\\d\\d$/.test(cells[4])
        && [...r.cells[5].querySelectorAll('.quality')].filter((q) => /^(pat|kim)-\\w+: [\\d.]+% lost \\(worst [\\d.]+%\\), RTT \\d+ ms, .*sends .+, gets .+ \\(AV1, Opus \\+ RED\\)/.test(q.textContent)).length === 2; })()`,
      "the past call, with both sides' quality", 12000);
    await boss.shot('past-calls');
  });

  await step("setting up someone's phone: contacts, simple mode, photo and language, live on it", async () => {
    const p = tabs.find((t) => t.name === 'pat');
    await p.phone();
    const simple = `document.getElementById('home').classList.contains('simple')`;
    await manage(boss, PAT);
    // Contacts: kim (pat added them), then boss; kim removed.
    await boss.click('#account-contacts');
    await boss.waitFor(`${visible('#contacts-dialog')} && document.querySelectorAll('#contact-list .row').length === 1`, 'their one contact');
    await boss.fill('#contact-pick', BOSS);
    await boss.submit('#contacts-form');
    await boss.waitFor(`document.querySelectorAll('#contact-list .row').length === 2 && ![...document.getElementById('contact-pick').options].some((o) => o.value === ${JSON.stringify(BOSS)})`, 'two contacts');
    await p.waitFor(`!!${contactRow(BOSS)}`, "boss on pat's phone");
    await boss.shot('their-contacts');
    await boss.ev(`document.querySelector('#contact-list .row button').click(); true`);
    await boss.waitFor(`${visible('#confirm-dialog')} && ${text('#confirm-ok')} === 'Remove'`, 'asked first');
    await boss.click('#confirm-ok');
    await p.waitFor(`!${contactRow(KIM)} && !!${contactRow(BOSS)}`, "kim gone from pat's phone");
    await boss.click('#contacts-dialog [data-close]');
    await boss.waitFor(`${text('#account-contacts-count')} === '1'`, 'the count');
    await boss.shot('their-app');

    // Simple mode: big photos, no Recent or adding; one tap calls with video.
    await boss.click('#account-simple');
    await p.waitFor(`${simple} && !${visible('#tab-history')} && !${visible('#add-open')}
      && document.querySelector('#contacts .big-contact button')?.getAttribute('aria-label') === ${JSON.stringify(`Video call ${BOSS}`)}`, 'pat in simple mode');
    await p.shot('simple-mode');
    // A tap on the settings button only says how; holding it opens them.
    const button = `document.getElementById('settings-button')`;
    await p.ev(`${button}.dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1})); true`);
    await p.waitFor(`${text('#toast')} === 'Touch and hold to open the settings.' && !${visible('#settings')}`, 'a tap only hints');
    await p.ev(`${button}.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})); true`);
    await p.waitFor(`${visible('#settings')} && document.getElementById('simple-toggle').checked`, 'held: the settings, simple mode on');
    await p.ev(`${button}.dispatchEvent(new PointerEvent('pointerup', {bubbles: true})); ${button}.dispatchEvent(new MouseEvent('click', {bubbles: true, detail: 1})); history.back(); true`);
    await p.waitFor(`${visible('#home')} && ${simple}`, 'home again');
    await p.ev(`document.querySelector('#contacts .big-contact button').click(); true`);
    await p.waitFor(`${visible('#call')} && document.getElementById('call-name').textContent === ${JSON.stringify(BOSS)}`, 'one tap calls');
    await p.click('#hangup');
    await p.waitFor(`${visible('#home')}`, 'call over', 10000);
    // The back office makes a tap a voice call.
    await boss.click('#account-tap');
    await boss.waitFor(`document.getElementById('tap-dialog').open && document.getElementById('tap-video').checked`, 'the two kinds of call, video chosen');
    await boss.click('#tap-voice');
    await boss.waitFor(`!document.getElementById('tap-dialog').open && ${text('#account-tap-value')} === 'A voice call'`, 'the row says voice');
    await p.waitFor(`document.querySelector('#contacts .big-contact button')?.getAttribute('aria-label') === ${JSON.stringify(`Voice call ${BOSS}`)}`, 'a tap calls with voice');
    await p.ev(`document.querySelector('#contacts .big-contact button').click(); true`);
    await p.waitFor(`${visible('#call')} && current && current.video === false`, 'a voice call');
    await p.click('#hangup');
    await p.waitFor(`${visible('#home')}`, 'voice call over', 10000);
    // And sets pat's night.
    const pick = (id, hour) => boss.ev(`(() => { const s = document.getElementById('${id}'); s.value = '${hour}'; s.dispatchEvent(new Event('change')); return true; })()`);
    if (!await boss.ev(`${text('#account-night-value')} === '22:00 – 7:00'`)) throw new Error('the night before it is chosen');
    await boss.click('#account-night');
    await boss.waitFor(`${visible('#night-dialog')} && ${text('#night-length')} === '9 hours, until the next day'`, 'the night window');
    await pick('night-from', 9);
    await pick('night-to', 10);
    await boss.waitFor(`${text('#night-length')} === '1 hour'`, 'one hour in the morning');
    await pick('night-to', 9);
    await boss.waitFor(`${text('#night-length')} === 'No night'`, 'the same time twice');
    await pick('night-from', 20);
    await pick('night-to', 7);
    await boss.shot('account-night');
    await boss.submit('#night-form');
    await p.waitFor(`myNight.from === 20 && myNight.to === 7`, "pat's night");
    await boss.waitFor(`!document.getElementById('night-dialog').open && ${text('#account-night-value')} === '20:00 – 7:00'`, 'the row says when');
    // All the rest of the app's settings: the same in the app and here, whichever changed them.
    for (const name of ['say', 'flash']) {
      await boss.click(`#account-${name}`);
      await p.waitFor(`api('GET', 'me').then((r) => r.settings.${name} === true)`, `${name}, for pat's phone`);
    }
    await boss.click('#account-theme');
    await boss.waitFor(`document.getElementById('theme-dialog').open && document.getElementById('theme-system').checked`, 'the themes');
    await boss.click('#theme-dark');
    await p.waitFor(`document.documentElement.dataset.theme === 'dark' && ${text('#theme-value')} === 'Dark'`, 'pat in the dark');
    await boss.click('#account-clock');
    await boss.waitFor(`document.getElementById('clock-dialog').open && document.getElementById('clock-system').checked`, 'the clocks');
    await boss.shot('account-clock');
    await boss.click('#clock-24');
    await p.waitFor(`${text('#clock-value')} === '24 hours' && ${text('#night-value')} === '20:00 – 07:00'`, "24 hours on pat's phone");
    await p.ev(`document.getElementById('clock-button').click(); document.getElementById('clock-12').click(); true`);
    await boss.waitFor(`${text('#account-clock-value')} === '12 hours (2:30 PM)' && ${text('#account-theme-value')} === 'Dark' && ${text('#account-night-value')} === '20:00 – 7:00'
      && document.getElementById('account-say').checked && document.getElementById('account-flash').checked`, 'what pat chose shows here', 12000);
    await boss.shot('account-rows');
    await boss.ev(`document.getElementById('account-clock').scrollIntoView({ block: 'end' }); true`);
    await boss.shot('account-rows-below');
    await boss.click('#account-theme');
    await boss.click('#theme-system');
    await p.waitFor(`twogetherTheme.chosen() === 'system'`, "the phone's theme again");
    // Android's own touch and hold (contextmenu) opens the settings too; pat goes back to video there.
    await p.ev(`${button}.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})); ${button}.dispatchEvent(new PointerEvent('pointercancel', {bubbles: true}));
      ${button}.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true})); true`);
    await p.waitFor(`${visible('#settings')} && ${visible('#tap-button')} && ${text('#tap-value')} === 'Voice call'`, 'held the Android way: the settings, voice chosen');
    await p.click('#tap-button');
    await p.click('#tap-video');
    await p.waitFor(`!document.getElementById('tap-dialog').open && ${text('#tap-value')} === 'Video call'`, 'video again');
    await boss.waitFor(`${text('#account-tap-value')} === 'A video call'`, 'the back office shows video', 12000);
    await p.ev(`history.back(); true`);
    await p.waitFor(`${visible('#home')} && document.querySelector('#contacts .big-contact button')?.getAttribute('aria-label') === ${JSON.stringify(`Video call ${BOSS}`)}`, 'a tap calls with video again');
    // Pat turns it off in the app's settings; the back office sees it.
    await p.ev(`${button}.dispatchEvent(new KeyboardEvent('keydown')); ${button}.click(); true`);
    await p.waitFor(visible('#settings'), 'the keyboard opens the settings');
    await p.click('#simple-toggle');
    await p.ev(`history.back(); true`);
    await p.waitFor(`${visible('#home')} && !${simple} && ${visible('#tab-history')} && !!${contactRow(BOSS)}`, 'the usual home');
    await boss.waitFor(`!document.getElementById('account-simple').checked`, 'the back office shows it off', 12000);

    // Their photo, from here.
    const jpeg = await boss.ev(`(() => { const c = document.createElement('canvas'); c.width = c.height = 300;
      const x = c.getContext('2d'); x.fillStyle = '#e91e63'; x.fillRect(0, 0, 300, 300); return c.toDataURL('image/jpeg').split(',')[1]; })()`);
    const photo = join(profile, 'photo.jpg');
    writeFileSync(photo, Buffer.from(jpeg, 'base64'));
    // A square to crop first: cancelled, nothing changes; then used.
    const crop = `!!document.querySelector('.crop-dialog')?.open`;
    await boss.files('#account-photo-input', [photo]);
    await boss.waitFor(crop, 'crop dialog');
    await boss.click('.crop-dialog .dialog-close');
    await boss.waitFor(`!${crop} && !document.querySelector('#account-avatar img') && !${visible('#account-photo-remove')}`, 'cancelled: no photo');
    await boss.files('#account-photo-input', [photo]);
    await boss.waitFor(crop, 'crop dialog again');
    await boss.click('.crop-dialog button[value=ok]');
    await boss.waitFor(`${text('#toast')} === 'Photo changed' && ${visible('#account-photo-remove')} && !!document.querySelector('#account-avatar img')`, 'photo changed');
    await p.waitFor(`!!document.querySelector('#me-avatar img')`, 'pat has it');
    await boss.click('#account-photo-remove');
    await boss.waitFor(`${visible('#confirm-dialog')} && ${text('#confirm-text')}.startsWith("Remove ")`, 'asked first');
    await boss.click('#confirm-ok');
    await boss.waitFor(`!${visible('#account-photo-remove')}`, 'photo removed');
    await p.waitFor(`!document.querySelector('#me-avatar img')`, 'gone on pat\'s phone too');

    // The language: pat's app restarts in it.
    await boss.click('#account-lang');
    await boss.waitFor(`document.getElementById('lang-dialog').open`, 'the languages');
    await boss.shot('account-language');
    await boss.click('#lang-fa');
    await boss.waitFor(`!document.getElementById('lang-dialog').open && ${text('#account-lang-value')} === 'فارسی'`, 'the row says Persian');
    await p.waitFor(`document.documentElement.lang === 'fa' && document.documentElement.dir === 'rtl' && ${visible('#home')}`, 'pat in Persian', 20000);
    if ((await call('PUT', `admin/settings/${PAT}`, { lang: 'en' })).status !== 204) throw new Error('back to English');
    await p.waitFor(`document.documentElement.lang === 'en' && ${visible('#home')}`, 'pat in English', 20000);
    await boss.click('#account-dialog .dialog-close');
  });

  await step('delete an account: confirmed, then gone', async () => {
    await manage(boss, NEWBIE);
    await boss.click('#account-delete');
    await boss.waitFor(`${visible('#confirm-dialog')} && ${text('#confirm-text')}.startsWith('Delete Nina?')`, 'confirm');
    await boss.click('#confirm-dialog [data-close]');
    if (!await boss.ev(`!!${row(NEWBIE)}`)) throw new Error('deleted without confirming');
    await manage(boss, NEWBIE);
    // Asked, closed and asked again in one go: the first question's close event comes after the
    // second is open, and isn't its answer.
    await boss.ev(`document.getElementById('account-delete').click(); document.querySelector('#confirm-dialog [data-close]').click(); document.getElementById('account-delete').click(); true`);
    await sleep(300);
    await boss.waitFor(visible('#confirm-dialog'), 'confirm again, still open');
    await boss.click('#confirm-ok');
    await boss.waitFor(`!${row(NEWBIE)} && ${text('#toast')} === 'Nina was deleted'`, 'deleted');
    if ((await call('GET', 'admin/accounts')).body.some((a) => a.username === NEWBIE)) throw new Error('still on the server');
  });

  await step('phone width: no sideways scrolling', async () => {
    await boss.phone();
    await boss.goto(OFFICE);
    await boss.waitFor(`${visible('#office')} && !!${row(PAT)}`, 'office on a phone');
    const w = await boss.ev(`[document.documentElement.scrollWidth, innerWidth].join()`);
    const [sw, iw] = w.split(',').map(Number);
    if (sw > iw) throw new Error(`scrolls sideways: ${w}`);
    for (const width of [390, 340]) {
      await boss.phone(width);
      const h = await boss.ev(`(() => { const r = (s) => { const { left, top, bottom, right } = document.querySelector(s).getBoundingClientRect(); return { left, top, bottom, right, y: (top + bottom) / 2 }; };
        return { name: r('#office .brand'), pill: r('#office .pill'), version: r('#office-version'), out: r('#signout'), wide: document.documentElement.scrollWidth - innerWidth }; })()`);
      if (!(Math.abs(h.name.y - h.pill.y) < 3 && h.pill.right < h.out.left && h.version.top >= h.name.bottom && h.version.bottom - h.version.top < 24 && h.wide <= 0))
        throw new Error(`not the name and "Back office", then the version, at ${width}px: ${JSON.stringify(h)}`);
    }
    await boss.phone();
    await boss.shot('office-phone');
  });

  await step('sign out: the session ends', async () => {
    const s = await boss.ev(`localStorage.getItem('twogether-admin-session')`);
    await boss.click('#signout');
    await boss.waitFor(`${visible('#auth-form')} && !localStorage.getItem('twogether-admin-session')`, 'signed out');
    await sleep(500);
    if ((await call('GET', 'me', undefined, `Bearer ${s}`)).status !== 401) throw new Error('session still valid');
  });

  await step('no script errors', async () => {
    const bad = tabs.flatMap((t) => t.logs.map((l) => `${t.name}: ${l}`));
    if (bad.length) throw new Error(bad.join('\n'));
  });
} catch (e) {
  exitCode = 1;
  for (const t of tabs) if (t.logs.length) console.log(`\n${t.name}:\n  ` + t.logs.slice(-10).join('\n  '));
} finally {
  try { await browser.call('Browser.close'); } catch {}
  chrome.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(exitCode || (failed ? 1 : 0));
