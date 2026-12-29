// Browser test for the client library, protocol.js: people who join a group on a real server, talk,
// send their cameras and give each other files, and servers and people who misbehave.  Headless
// Chromium over CDP, no npm dependencies, no sound.  Everyone is a connection in one page.
//
// Run:  BASE_URL=http://127.0.0.1:8580 GROUPS_DIR=… node tests/protocol-e2e.mjs
// Env:  BASE_URL and GROUPS_DIR (required; the group calls-rooms/talk is written there), CHROMIUM=/usr/bin/chromium,
//       COVERAGE=1 to list the lines of protocol.js that didn't run

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.env.BASE_URL || '').replace(/\/$/, '');
if (!BASE || !process.env.GROUPS_DIR) { console.error('BASE_URL and GROUPS_DIR are required'); process.exit(2); }
const LEAST = 90; // percent of protocol.js's lines that must run

// Among the calls' groups: 2gether's server lets nobody join another.
mkdirSync(join(process.env.GROUPS_DIR, 'calls-rooms'), { recursive: true });
writeFileSync(join(process.env.GROUPS_DIR, 'calls-rooms/talk.json'), JSON.stringify({
  users: {
    olga: { password: 'op-pw', permissions: 'op' },
    paul: { password: 'pw', permissions: 'present' },
    mia: { password: 'pw', permissions: 'message' },
  },
}));

const profile = mkdtempSync(join(tmpdir(), 'twogether-protocol-'));
const chrome = spawn(process.env.CHROMIUM || '/usr/bin/chromium', [
  '--mute-audio', '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--no-first-run', '--no-default-browser-check', 'about:blank',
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
await page.call('Page.enable');
await page.call('Profiler.enable');
await page.call('Profiler.startPreciseCoverage', { callCount: true, detailed: true });

// The authorisation server of some groups: elsewhere, so played here.
const asked = [];
const AUTH = {
  '/auth/token': () => ({ responseCode: 200, type: 'application/jwt; charset=utf-8', body: AUTH.token }),
  '/auth/password': () => ({ responseCode: 204 }),
  '/auth/refused': () => ({ responseCode: 401 }),
  '/auth/empty': () => ({ responseCode: 200, type: 'application/jwt', body: '' }),
  '/auth/page': () => ({ responseCode: 200, type: 'text/html', body: '<p>Hello' }),
  '/auth/typeless': () => ({ responseCode: 200, body: 'x' }),
};
await page.call('Fetch.enable', { patterns: [{ urlPattern: '*/auth/*' }] });
page.on((m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  asked.push(JSON.parse(m.params.request.postData));
  const { responseCode, type, body = '' } = AUTH[new URL(m.params.request.url).pathname]();
  page.call('Fetch.fulfillRequest', {
    requestId: m.params.requestId, responseCode, body: Buffer.from(body).toString('base64'),
    responseHeaders: type ? [{ name: 'Content-Type', value: type }] : [],
  });
});

/** Runs a function in the page. */
const inPage = async (f, ...args) => {
  const r = await page.call('Runtime.evaluate', { expression: `(${f})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
};

const loaded = new Promise((r) => page.on((m) => { if (m.method === 'Page.loadEventFired') r(); }));
await page.call('Page.navigate', { url: `${BASE}/calls/` }); // has protocol.js, and nobody signed in
await loaded;

// What the steps use, in the page.
await inPage(() => {
  window.same = (is, should, what) => {
    if (JSON.stringify(is) !== JSON.stringify(should)) throw new Error(`${what}: ${JSON.stringify(is)}, not ${JSON.stringify(should)}`);
  };
  window.until = async (f, what) => {
    for (let i = 0; i < 400; i++) {
      const is = f();
      if (is) return is;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`never: ${what}`);
  };
  /** What a call throws, or its promise rejects with. */
  window.refusal = async (f) => {
    try { await f(); } catch (e) { return e.message; }
    return 'not refused';
  };
  // Mistakes nobody catches, and what the library writes to the console.
  window.uncaught = [];
  addEventListener('error', (e) => uncaught.push(e.message));
  addEventListener('unhandledrejection', (e) => uncaught.push(e.reason.message));
  window.written = [];
  for (const how of ['warn', 'error']) console[how] = (...what) => written.push(what.join(' '));

  const URL = location.origin.replace('http', 'ws') + '/ws';
  /** A connection that remembers all it is told. */
  window.connection = (url = URL) => {
    const sc = new ServerConnection();
    Object.assign(sc, { joins: [], people: [], chats: [], messages: [], errors: [], closed: null, streams: [], files: [] });
    sc.onjoined = (kind, group, permissions, status, data, error, message) => sc.joins.push({ kind, group, permissions, status, data, error, message });
    sc.onuser = (id, kind) => sc.people.push(`${kind} ${id}`);
    sc.onchat = (id, source, dest, username, time, privileged, history, kind, message) =>
      sc.chats.push({ id, source, dest: dest || '', username, time, privileged: !!privileged, history, kind: kind || '', message });
    sc.onusermessage = (id, dest, username, time, privileged, kind, error, message) => sc.messages.push({ id, username, privileged: !!privileged, kind, error, message });
    sc.onerror = (e) => sc.errors.push(e.message);
    sc.onclose = (code, reason) => { sc.closed = { code, reason }; };
    sc.ondownstream = (s) => {
      if (sc.streams.includes(s)) return; // told again when it changes
      sc.streams.push(s);
      s.log = [];
      s.onclose = (replaced) => s.log.push(replaced ? 'replaced' : 'closed');
      s.onerror = () => s.log.push('error');
      s.onstatus = (status) => s.log.push(status);
      s.onnegotiationcompleted = () => s.log.push('agreed');
      s.ondowntrack = (track) => s.log.push(track.kind);
    };
    sc.connected = new Promise((r) => { sc.onconnected = r; });
    sc.connect(url);
    return sc;
  };
  window.TALK = 'calls-rooms/talk';
  /** Someone in that group. */
  window.person = async (name, credentials = 'pw', data) => {
    const sc = connection();
    await sc.connected;
    await sc.join(TALK, name, credentials, data);
    await until(() => sc.joins.length, `an answer for ${name}`);
    return sc;
  };
  window.last = (list) => list[list.length - 1];
  /** Has the server say something to someone, though this one wouldn't. */
  window.says = (sc, what) => sc.socket.dispatchEvent(new MessageEvent('message', { data: typeof what === 'string' ? what : JSON.stringify(what) }));
  /** Sends someone's camera and microphone. */
  window.camera = async (sc, replace) => {
    const up = sc.newUpStream(replace);
    up.log = [];
    up.onclose = (replaced) => up.log.push(replaced ? 'replaced' : 'closed');
    up.onerror = () => up.log.push('error');
    up.onstatus = (status) => up.log.push(status);
    up.onnegotiationcompleted = () => up.log.push('agreed');
    up.label = 'camera';
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    up.setStream(stream);
    for (const t of stream.getTracks()) up.pc.addTrack(t, stream);
    return up;
  };
  /** Someone who takes part in file transfers. */
  window.takesFiles = (sc) => {
    sc.onfiletransfer = (f) => {
      f.log = [];
      f.onevent = (state, data) => {
        if (last(f.log) !== state) f.log.push(state);
        if (state === 'cancelled') f.why = String(data?.message ?? data);
        if (state === 'done') f.blob = data;
      };
      sc.files.push(f);
    };
    return sc;
  };
  window.file = (size, name = 'letter.txt') => new File([new Uint8Array(size).map((_, i) => i * 7)], name, { type: 'text/plain' });
});

const results = [];
async function step(name, f, ...args) {
  try { await inPage(f, ...args); results.push(true); console.log(`ok   ${name}`); } catch (e) { results.push(false); console.log(`FAIL ${name}: ${e.message}`); }
}

try {
  /* ---------- joining ---------- */

  // First, because the library looks every 10 seconds only; what comes of them is the last step.
  await step('three lines that were quiet for a while', async () => {
    [window.quiet, window.dead, window.mute] = [connection(), connection(), connection()];
    await Promise.all([quiet.connected, dead.connected, mute.connected]);
    const now = Date.now();
    [quiet.lastServerMessage, dead.lastServerMessage, mute.lastServerMessage] = [now - 20_000, now - 70_000, null];
  });

  await step('someone joins with their password and sees who is there', async () => {
    window.olga = await person('olga', 'op-pw');
    const j = olga.joins[0];
    same([j.kind, j.group, j.error, j.message], ['join', TALK, null, null], 'the answer');
    same([olga.group, olga.username, olga.version], [TALK, 'olga', '2'], 'what they are now');
    if (!j.permissions.includes('op') || !olga.permissions.includes('op')) throw new Error(`no operator: ${j.permissions}`);
    same(j.status.name, TALK, "the group's status");
    await until(() => olga.users[olga.id], 'themselves in the list');
    same(olga.users[olga.id].username, 'olga', 'their name in it');
    if (!olga.people.includes(`add ${olga.id}`)) throw new Error(`not told: ${olga.people}`);
  });

  await step('someone else is seen to join, with what they say about themselves, and to go', async () => {
    const mia = await person('mia', { type: 'password', password: 'pw' }, { mood: 'fine' });
    await until(() => olga.people.includes(`add ${mia.id}`), 'told that Mia came');
    same([olga.users[mia.id].username, olga.users[mia.id].data], ['mia', { mood: 'fine' }], 'Mia for Olga');
    mia.leave(TALK);
    await until(() => last(mia.joins).kind === 'leave', 'gone');
    same([mia.username, mia.permissions, Object.keys(mia.users)], [null, [], []], 'what is left');
    if (!mia.people.includes(`delete ${olga.id}`)) throw new Error('Olga still there for Mia');
    await until(() => olga.people.includes(`delete ${mia.id}`) && !olga.users[mia.id], 'told that Mia left');
    mia.close();
    same(mia.socket, null, 'socket');
    await until(() => mia.closed, 'closed');
    same(mia.closed.code, 1000, 'code');
    same(await refusal(() => mia.chat('', '', 'hello')), 'Connection is not open', 'writing after that');
  });

  await step('a wrong password, a wrong group, and unknown credentials', async () => {
    const sc = await person('mia', 'wrong');
    same([sc.joins[0].kind, sc.joins[0].message, sc.username], ['fail', 'not authorised', null], 'wrong password');
    await sc.join('nowhere', 'mia', 'pw');
    await until(() => sc.joins[1], 'an answer');
    same([sc.joins[1].kind, sc.joins[1].message], ['fail', 'group does not exist'], 'wrong group');
    same(await refusal(() => sc.join(TALK, 'mia', { type: 'smile' })), 'Unknown credentials type smile', 'credentials');
    await sc.join(TALK, null, 'pw');
    await until(() => sc.joins[2], 'an answer');
    same(sc.joins[2].kind, 'fail', 'without a name');
    sc.close();
  });

  await step('a second connect, and a server that is not there', async () => {
    const nowhere = olga.socket.url.replace('/ws', '/nowhere');
    same(await refusal(() => olga.connect(nowhere)), 'Attempting to connect stale connection', 'connecting twice');
    const sc = connection(nowhere);
    await until(() => sc.closed, 'closed');
    if (!sc.errors[0]?.startsWith('Socket error')) throw new Error(`errors: ${sc.errors}`);
  });

  /* ---------- talking ---------- */

  await step('a chat message reaches everyone, and later those who come later', async () => {
    window.mia = await person('mia');
    await until(() => olga.users[mia.id], 'Mia there');
    mia.chat('', '', 'hello all');
    const { source, dest, username, time, privileged, history, message } = await until(() => olga.chats[0], 'the message');
    same({ source, dest, username, privileged, history, message }, { source: mia.id, dest: '', username: 'mia', privileged: false, history: false, message: 'hello all' }, 'the message');
    if (!(time instanceof Date) || Math.abs(time - Date.now()) > 60_000) throw new Error(`time: ${time}`);
    olga.chat('me', mia.id, 'waves');
    const waves = await until(() => mia.chats.find((c) => c.kind === 'me'), "Olga's to Mia");
    same([waves.message, waves.dest, waves.privileged], ['waves', mia.id, true], "Olga's to Mia");
    const late = await person('paul');
    const old = await until(() => late.chats[0], 'the first message');
    same([old.message, old.history, late.chats.length], ['hello all', true, 1], 'for someone late');
    late.close();
  });

  await step('a message between the apps, with and without an echo', async () => {
    mia.userMessage('raisehand', '', { up: true });
    const got = await until(() => olga.messages.find((m) => m.kind === 'raisehand'), 'the hand');
    same([got.id, got.username, got.message], [mia.id, 'mia', { up: true }], 'the hand');
    await until(() => mia.messages.some((m) => m.kind === 'raisehand'), 'their own');
    mia.userMessage('lowerhand', '', null, true);
    await until(() => olga.messages.some((m) => m.kind === 'lowerhand'), 'the hand down');
    mia.userMessage('ping', mia.id, 1);
    await until(() => mia.messages.some((m) => m.kind === 'ping'), 'a later one');
    if (mia.messages.some((m) => m.kind === 'lowerhand')) throw new Error('an echo nobody wanted');
  });

  await step('an operator lets someone send, changes the group, and throws someone out', async () => {
    olga.userAction('present', mia.id);
    const change = await until(() => mia.joins.find((j) => j.kind === 'change' && j.permissions.includes('present')), 'the permission');
    same(change.group, TALK, 'group');
    if (!mia.permissions.includes('present')) throw new Error('not remembered');
    await until(() => olga.people.includes(`change ${mia.id}`) && olga.users[mia.id].permissions.includes('present'), 'the others told');
    mia.userAction('setdata', mia.id, { hat: 'red' });
    await until(() => olga.users[mia.id].data.hat === 'red', 'the hat');
    olga.groupAction('setdata', { topic: 'tea' });
    await until(() => last(mia.joins).data?.topic === 'tea', 'the topic');
    mia.groupAction('lock');
    await until(() => mia.messages.some((m) => m.message === 'not authorised'), 'a refusal');
    olga.groupAction('clearchat');
    await until(() => mia.messages.some((m) => m.kind === 'clearchat'), 'the chat cleared');
    const rude = await person('paul');
    await until(() => olga.users[rude.id], 'Paul there');
    olga.userAction('kick', rude.id, 'be nice');
    await until(() => rude.closed, 'Paul out');
    same([rude.group, rude.username, last(rude.joins).kind], [null, null, 'leave'], 'what is left');
    same(rude.messages.find((m) => m.kind === 'kicked')?.message, 'be nice', 'why');
  });

  AUTH.token = await inPage(async () => {
    olga.groupAction('maketoken', { group: TALK, username: 'guest', permissions: ['present', 'message'], expires: new Date(Date.now() + 3600_000).toISOString() });
    return (await until(() => olga.messages.find((m) => m.kind === 'token'), 'a token')).message.token;
  });
  await step('a guest joins with a token, also from an authorisation server', async (token) => {
    const guest = await person(null, { type: 'token', token });
    same([guest.joins[0].kind, guest.username], ['join', 'guest'], 'with the token');
    guest.close();
    const ask = (what) => ({ type: 'authServer', authServer: `/auth/${what}`, location: 'https://talk.example/', password: 'pw' });
    const sent = await person('guest', ask('token'));
    same([sent.joins[0].kind, sent.username], ['join', 'guest'], 'from the authorisation server');
    sent.close();
    const known = await person('mia', ask('password'));
    same(known.joins[0].kind, 'join', 'one that leaves it to the password');
    const why = (what) => refusal(() => known.join(TALK, 'mia', ask(what)));
    if (!(await why('refused')).startsWith('The authorisation server said 401')) throw new Error('refused');
    same(await why('empty'), 'The authorisation server returned an empty token', 'empty');
    same(await why('page'), 'The authorisation server returned text/html', 'a page');
    same(await why('typeless'), "The authorisation server didn't return a content type", 'no type');
    known.close();
  }, AUTH.token);
  if (JSON.stringify(asked[0]) !== '{"location":"https://talk.example/","username":"guest","password":"pw"}') {
    results.push(false);
    console.log(`FAIL what the authorisation server is asked: ${JSON.stringify(asked[0])}`);
  }

  /* ---------- pictures and sound ---------- */

  await step("someone's camera reaches the others", async () => {
    mia.request({ '': ['audio', 'video'] });
    window.up = await camera(olga);
    window.down = await until(() => mia.streams[0], 'the stream');
    await until(() => down.log.includes('audio') && down.log.includes('video') && down.log.includes('connected') && down.log.includes('agreed'), 'sound and picture');
    await until(() => up.log.includes('connected') && up.log.includes('agreed'), 'sent');
    same([down.label, down.source, down.username, down.up, up.up], ['camera', olga.id, 'olga', false, true], 'the stream');
    same([mia.users[olga.id].streams, olga.users[olga.id].streams], [{ camera: { audio: true, video: true } }, { camera: { audio: true, video: true } }], 'streams in the lists');
    if (!mia.people.includes(`change ${olga.id}`)) throw new Error('not told');
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = down.stream;
    video.play();
    await until(() => video.videoWidth > 0 && video.currentTime > 0, 'a moving picture');
    same([olga.findByLocalId(up.localId) === up, olga.findByLocalId('x'), olga.findByLocalId('')], [true, null, null], 'found again');
  });

  await step('how much is sent, and how loud it is', async () => {
    let told = 0;
    up.onstats = () => told++;
    up.setStatsInterval(200);
    down.setStatsInterval(100);
    down.setStatsInterval(200); // instead
    await until(() => Object.values(up.stats).some((s) => s['outbound-rtp']?.rate > 10_000), 'bits a second');
    await until(() => Object.values(down.stats).some((s) => typeof s['inbound-rtp']?.audioEnergy === 'number'), 'loudness');
    up.setStatsInterval(0);
    same(up.statsHandler, null, 'timer');
    if (!told) throw new Error('not told');
  });

  await step('a new way through the network, asked for by either side', async () => {
    const agreed = (s) => s.log.filter((x) => x === 'agreed').length;
    const again = async (s, f, what) => { const n = agreed(s); f(); await until(() => agreed(s) > n, what); };
    await again(up, () => up.restartIce(), 'the sender');
    await again(down, () => down.restartIce(), 'the receiver');
    await again(up, () => says(olga, { type: 'renegotiate', id: up.id }), 'the server');
    up.pc.restartIce = () => { throw new Error("can't"); };
    await again(up, () => up.restartIce(), "a browser that can't by itself");
    delete up.pc.restartIce;
    await until(() => ['connected', 'completed'].includes(up.pc.iceConnectionState) && ['connected', 'completed'].includes(down.pc.iceConnectionState), 'connected again');
  });

  await step('only the sound, please', async () => {
    down.request(['audio']);
    const only = await until(() => Object.values(mia.down).find((s) => s.stream && !s.stream.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted)), 'no picture');
    same(only.stream.getAudioTracks().length, 1, 'sound');
    only.request(['audio', 'video']);
    await until(() => Object.values(mia.down).find((s) => s.stream?.getVideoTracks().some((t) => !t.muted)), 'the picture again');
  });

  await step('another camera takes the place of the first', async () => {
    const [before] = Object.values(mia.down), old = up;
    window.up = await camera(olga, old.localId);
    same([old.log.includes('replaced'), old.sc, up.localId === old.localId], [true, null, true], 'the first');
    const now = await until(() => Object.values(mia.down).find((s) => s !== before && s.log.includes('video')), 'the second');
    same([before.log.includes('replaced'), now.localId === before.localId], [true, true], 'for Mia');
    window.down = now;
  });

  await step("someone doesn't want a stream, and its end", async () => {
    same(await refusal(() => up.abort()), 'Abort called on an up stream', 'refusing their own');
    same(await refusal(() => down.negotiate()), 'not an up stream', 'offering what they get');
    down.abort();
    await until(() => down.log.includes('closed') && !mia.down[down.id], 'gone');
    same(mia.users[olga.id].streams, {}, "Olga's streams for Mia");
    up.setStatsInterval(1000);
    up.close();
    same([last(up.log), olga.up[up.id] === undefined, olga.users[olga.id].streams], ['closed', true, {}], 'closed');
    written.length = 0;
    up.close();
    same(written, ['Closing closed stream'], 'closing it again');
    // A new one ends for the others when its sender ends it.
    const n = mia.streams.length;
    window.up = await camera(olga);
    window.down = await until(() => mia.streams[n]?.log.includes('video') && mia.streams[n], 'a new one');
    up.close();
    await until(() => last(down.log) === 'closed', 'its end');
  });

  await step("someone who may not send a camera can't", async () => {
    olga.userAction('unpresent', mia.id);
    await until(() => !mia.permissions.includes('present'), 'not allowed');
    const mine = await camera(mia);
    await until(() => mine.log.includes('closed'), 'refused');
    await until(() => last(mia.messages).message === 'not authorised', 'told');
  });

  await step('a page with its own network servers', async () => {
    const own = { iceServers: [{ urls: 'stun:127.0.0.1:3478' }] };
    olga.onpeerconnection = () => own;
    same(olga.getRTCConfiguration(), own, 'its own');
    const s = olga.newUpStream();
    same(s.pc.getConfiguration().iceServers[0].urls, ['stun:127.0.0.1:3478'], 'used');
    s.close();
    olga.onpeerconnection = () => null;
    same(olga.getRTCConfiguration(), olga.rtcConfiguration ?? undefined, "the server's");
    olga.onpeerconnection = null;
    // The server's own relay, as it tells when someone joins or something changes.
    const before = olga.rtcConfiguration, relay = {
      iceServers: [{ urls: ['turn:127.0.0.1:1194', 'turn:127.0.0.1:1194?transport=tcp'], username: 'u', credential: 'c' }, { urls: 'stun:127.0.0.1:3478' }],
      iceTransportPolicy: 'relay',
    };
    says(olga, { type: 'joined', kind: 'change', group: TALK, username: 'olga', permissions: olga.permissions, rtcConfiguration: relay });
    same(olga.getRTCConfiguration(), relay, 'the relay');
    const relayed = olga.newUpStream(), used = relayed.pc.getConfiguration();
    same([used.iceTransportPolicy, used.iceServers[0].urls, used.iceServers[0].username, used.iceServers[0].credential], ['relay', relay.iceServers[0].urls, 'u', 'c'], 'used');
    relayed.close();
    olga.rtcConfiguration = before;
  });

  await step('when the line drops, streams and people are gone', async () => {
    olga.userAction('present', mia.id);
    await until(() => mia.permissions.includes('present'), 'allowed');
    const paul = await person('paul');
    paul.request({ camera: ['video'] });
    const his = await camera(paul), hers = await camera(olga);
    const got = await until(() => paul.streams[0]?.log.includes('video') && paul.streams[0], "Olga's");
    same(got.log.includes('audio'), false, 'sound that nobody asked for');
    paul.socket.close();
    await until(() => paul.closed, 'closed');
    same([last(got.log), last(his.log), Object.keys(paul.users), last(paul.joins).kind], ['closed', 'closed', [], 'leave'], 'what is left');
    hers.close();
  });

  /* ---------- files ---------- */

  await step('a file arrives as it was sent', async () => {
    takesFiles(olga);
    takesFiles(mia);
    olga.sendFile(mia.id, file(1_000_000, 'photo.jpg'));
    const [sent] = olga.files, got = await until(() => mia.files[0], 'the offer');
    same([got.name, got.size, got.mimetype, got.username, got.up, sent.up], ['photo.jpg', 1_000_000, 'text/plain', 'olga', false, true], 'the offer');
    same(mia.getTransferredFile(olga.id, got.id) === got, true, 'found again');
    await got.receive();
    same(await refusal(() => got.receive()), 'Download already in progress', 'twice');
    await until(() => last(got.log) === 'closed' && last(sent.log) === 'closed', 'done');
    same([got.log, sent.log], [['connecting', 'connected', 'done', 'closed'], ['inviting', 'connecting', 'connected', 'done', 'closed']], 'how it went');
    const [a, b] = await Promise.all([got.blob, file(1_000_000)].map(async (x) => new Uint8Array(await x.arrayBuffer())));
    same([got.blob.type, a.length, a.every((x, i) => x === b[i])], ['text/plain', 1_000_000, true], 'the file');
    same([Object.keys(olga.transferredFiles), Object.keys(mia.transferredFiles)], [[], []], 'what is left');
    got.close(); // nothing more happens
    got.cancel();
    got.fail();
    same(last(got.log), 'closed', 'afterwards');
  });

  /** Offers a file from Olga to Mia, and gives both sides of it. */
  await inPage(() => {
    window.offer = async (size = 1000) => {
      const [i, j] = [olga.files.length, mia.files.length];
      olga.sendFile(mia.id, file(size));
      return [olga.files[i], await until(() => mia.files[j], 'the offer')];
    };
    /** The end of a transfer. In the middle of one, the closed line may be first to tell: then for any reason. */
    window.ends = async (f, why = '') => {
      await until(() => last(f.log) === 'closed', 'the end of the transfer');
      if (!f.log.includes('cancelled') || !f.why.includes(why)) throw new Error(`ended: ${f.log}, ${f.why}`);
    };
  });

  await step('a file that one of the two calls off', async () => {
    let [sent, got] = await offer();
    got.cancel('no thanks');
    await ends(sent, 'no thanks');
    await ends(got, 'no thanks');
    [sent, got] = await offer();
    sent.cancel();
    await ends(got, 'null');
    // In the middle of it.
    [sent, got] = await offer(20_000_000);
    await got.receive();
    await until(() => got.datalen > 0, 'a part');
    got.cancel(new Error('too long'));
    await ends(got, 'too long');
    await ends(sent);
    // The receiver's page is gone.
    [sent, got] = await offer(20_000_000);
    await got.receive();
    await until(() => got.datalen > 0, 'a part');
    got.dc.onclose = null;
    got.dc.close();
    await ends(sent);
    // Or the sender's.
    [sent, got] = await offer(20_000_000);
    await got.receive();
    await until(() => got.datalen > 0, 'a part');
    sent.dc.onclose = null;
    same(await refusal(() => sent.answer('')), 'Transfer already in progress', 'a second answer');
    sent.dc.close();
    await ends(got);
  });

  await step('a file for someone who left, was never there, or is oneself', async () => {
    const paul = takesFiles(await person('paul'));
    await until(() => olga.users[paul.id], 'Paul there');
    olga.sendFile(paul.id, file(10));
    const sent = last(olga.files);
    await until(() => paul.files[0], 'the offer');
    paul.close();
    await ends(sent, 'user has gone away');
    same(await refusal(() => olga.sendFile('nobody', file(10))), 'offering upload to unknown user', 'nobody');
    olga.sendFile(olga.id, file(10));
    await ends(last(olga.files), 'Duplicate file transfer id');
  });

  await step("pages that don't take files", async () => {
    const paul = await person('paul');
    await until(() => olga.users[paul.id] && paul.users[olga.id], 'both there');
    olga.sendFile(paul.id, file(10));
    const sent = last(olga.files);
    paul.sendFile(olga.id, file(10)); // nothing happens
    olga.userMessage('later', paul.id);
    await until(() => paul.messages.some((m) => m.kind === 'later'), 'what came after the offer');
    paul.onfiletransfer = () => { throw new Error('disk full'); };
    olga.sendFile(paul.id, file(10));
    await ends(last(olga.files), 'disk full');
    same(sent.log, ['inviting'], 'the first, unanswered');
    paul.close();
    await ends(sent, 'user has gone away');
  });

  await step('someone whose file is not what they said', async () => {
    let [sent, got] = await offer(5000);
    got.size = 100;
    got.receive();
    await ends(got, 'extra data at end of file');
    await ends(sent);
    // Someone who talks back instead of "done", or opens a second channel.
    [sent, got] = await offer(20_000_000);
    await got.receive();
    await until(() => got.datalen > 0, 'a part');
    got.dc.send('hello');
    await ends(sent, 'unexpected data from receiver');
    [sent, got] = await offer(20_000_000);
    await got.receive();
    await until(() => got.datalen > 0, 'a part');
    got.pc.createDataChannel('another');
    await ends(sent, 'Duplicate datachannel');
  });

  await step('a file goes one way only', async () => {
    const [sent, got] = await offer();
    same(await refusal(() => sent.receive()), 'Receiving in wrong direction', 'receive');
    same(await refusal(() => sent.receiveFile('')), 'Receiving in wrong direction', 'receiveFile');
    same(await refusal(() => sent.receiveData(new Blob())), 'Receiving in wrong direction', 'receiveData');
    same(await refusal(() => sent.bufferData(new Blob())), 'buffering data in the wrong direction', 'bufferData');
    same(await refusal(() => sent.getBufferedData()), 'buffering data in wrong direction', 'getBufferedData');
    same(await refusal(() => got.answer('')), 'Sending file in wrong direction', 'answer');
    same(await refusal(() => got.send()), 'sending in wrong direction', 'send');
    same(await refusal(() => got.bufferData('text')), 'unexpected type for received data', 'text');
    got.bufferData(new ArrayBuffer(4));
    got.bufferData(new Blob(['abcd']));
    same([got.datalen, got.getBufferedData().size, got.datalen], [8, 8, 0], 'the parts');
    got.datalen = 9;
    same(await refusal(() => got.getBufferedData()), 'Inconsistent data size', 'a part missing');
    written.length = 0;
    got.close();
    same(written, ['TransferredFile.close called in unexpected state inviting'], 'closing it too early');
    sent.cancel();
  });

  await step('file messages from another version, or about no file', async () => {
    const tells = (value) => mia.userMessage('filetransfer', olga.id, value);
    let [sent] = await offer();
    tells({ type: 'reject', id: sent.id });
    await ends(sent, 'Obsolete file transfer message reject');
    [sent] = await offer();
    tells({ type: 'offer', id: sent.id, version: ['7'], sdp: '' });
    await ends(sent, 'Unknown protocol version 7');
    [sent] = await offer();
    tells({ type: 'offer', id: sent.id, version: ['1'], sdp: 'nonsense' });
    await until(() => last(sent.log) === 'closed', 'a nonsense offer');
    [sent] = await offer();
    tells({ type: 'answer', id: sent.id, sdp: 'nonsense' });
    await ends(sent, 'Receiving in wrong direction');
    // An invitation from a newer page is answered.
    const [n, before] = [olga.files.length, written.length];
    let told = null;
    const heard = mia.fileTransfer;
    mia.fileTransfer = (id, username, message) => { told = message; };
    tells({ type: 'invite', id: 'new', version: ['7'], name: 'x', size: 1, mimetype: '' });
    await until(() => told, 'an answer');
    mia.fileTransfer = heard;
    same([told.type, told.id, told.message.startsWith('Unknown protocol version 7'), olga.files.length], ['cancel', 'new', true, n], 'the answer');
    for (const type of ['offer', 'answer', 'ice', 'cancel', 'abort', 'dance']) tells({ type, id: 'none', version: ['1'], sdp: '', candidate: null });
    await until(() => last(written) === 'Unknown filetransfer message dance', 'the last one');
    same(written.slice(before), [
      'Unexpected offer for file transfer', 'Unexpected answer for file transfer', 'Unexpected ice for file transfer',
      'Unexpected cancel for file transfer', 'Unknown filetransfer message dance',
    ], 'written');
  });

  /* ---------- a server that misbehaves ---------- */

  await step('a server that speaks something else', async () => {
    const hears = async (what) => { const sc = connection(); says(sc, what); same(sc.socket, null, 'socket'); return sc.errors[0]; };
    same(await hears({ type: 'chat', value: 'hi' }), "Server didn't send handshake", 'no handshake');
    same(await hears({ type: 'handshake', version: ['1'] }), 'Unknown protocol version 1', 'an old version');
    if (!(await hears('<html>')).includes('JSON')) throw new Error('not JSON');
    written.length = 0;
    says(olga, { type: 'ping' });
    says(olga, { type: 'pong' });
    says(olga, { type: 'dance' });
    says(olga, { type: 'user', kind: 'dance', id: 'x', username: 'x' });
    same(written, ['Unexpected server message dance', 'Unknown user action dance'], 'written');
    same(olga.errors, [], "Olga's errors");
  });

  await step('a server that is mistaken about people and groups', async () => {
    written.length = 0;
    const user = (kind, username = 'zoe') => says(olga, { type: 'user', kind, id: 'z', username });
    user('change');
    same(olga.users.z, { username: 'zoe', permissions: [], data: {}, streams: {} }, 'someone new');
    user('add', 'zoé');
    same(olga.users.z.username, 'zoé', 'again');
    user('delete');
    user('delete');
    same([olga.users.z, written], [undefined, ['Unknown user z zoe', 'Duplicate user z zoé', 'Unknown user z zoe']], 'written');
    says(olga, { type: 'joined', kind: 'change', group: 'other', permissions: [] });
    same([olga.group, last(written)], [TALK, 'join(change) for inconsistent group'], 'another group');
    uncaught.length = 0;
    says(olga, { type: 'joined', kind: 'join', group: 'other', permissions: [] });
    same([olga.group, uncaught.length, uncaught[0]?.includes('Joined multiple groups')], [TALK, 1, true], 'a second one');
    says(olga, { type: 'chat', id: 'c', source: 'z', username: 'zoe', value: 'when?' });
    same(last(olga.chats).time, null, 'a message without a time');
  });

  await step('a server that is mistaken about streams', async () => {
    uncaught.length = written.length = 0;
    for (const type of ['answer', 'renegotiate', 'abort', 'close', 'ice']) says(olga, { type, id: 'none', sdp: '', candidate: { candidate: '', sdpMid: '0' } });
    await until(() => uncaught.length === 4, `4 refusals: ${uncaught}`);
    same([uncaught.filter((x) => x.includes('unknown up stream')).length, uncaught.some((x) => x.includes('unknown stream')), written], [3, true, ['unknown down stream none']], 'told');
    // An answer that makes no sense ends the stream.
    const mine = await camera(olga);
    await until(() => mine.localDescriptionSent, 'offered');
    olga.gotAnswer(mine.id, 'nonsense');
    await until(() => mine.log.includes('closed'), 'the end');
    same(mine.log.filter((x) => x === 'error' || x === 'closed'), ['error', 'closed'], 'how');
    // As does an offer.
    const offers = (id, more) => says(olga, { type: 'offer', id, label: 'camera', source: mia.id, username: 'mia', sdp: 'nonsense', ...more });
    written.length = 0;
    offers('odd', { replace: 'none' });
    await until(() => olga.streams.some((s) => s.id === 'odd' && s.log.includes('error')), 'the error');
    // The end of `mine` may reach mia only now, before she heard of it.
    same(written.filter((x) => x !== `unknown down stream ${mine.id}`), ['Replacing unknown stream'], 'written');
    await until(() => !olga.down.odd, 'its end');
    // One of our own IDs, or no way to connect.
    const own = olga.newUpStream();
    offers(own.id);
    same(last(written), 'Duplicate connection id', 'our own');
    says(olga, { type: 'ice', id: own.id, candidate: { candidate: '', sdpMid: '0', sdpMLineIndex: 0 } });
    own.gotLocalIce({ candidate: '', sdpMid: '0', sdpMLineIndex: 0 });
    same([own.remoteIceCandidates.length, own.localIceCandidates.length], [1, 1], 'ways to connect that came too early');
    own.flushLocalIceCandidates();
    await own.flushRemoteIceCandidates();
    same([own.remoteIceCandidates.length, own.localIceCandidates.length], [0, 0], 'none left');
    own.close();
    olga.onpeerconnection = () => ({ iceServers: [{ urls: 'nonsense' }] });
    offers('lost');
    olga.onpeerconnection = null;
    same(olga.down.lost, undefined, 'no connection');
    same(olga.errors, [], "Olga's errors");
  });

  await step('a quiet line is asked, a dead one is given up', async () => {
    await until(() => quiet.lastServerMessage > Date.now() - 60_000 && dead.closed, 'an answer');
    await until(() => dead.closed && mute.closed, 'given up');
    same([quiet.errors, dead.errors, mute.errors], [[], ['Timeout'], ['Timeout']], 'errors');
    for (const sc of [quiet, olga, mia]) sc.close();
    await until(() => quiet.closed && olga.closed && mia.closed, 'the end');
  });

  /* ---------- how much of it ran ---------- */

  const { result } = await page.call('Profiler.takePreciseCoverage');
  const script = result.find((s) => s.url.endsWith('/protocol.js'));
  const source = await (await fetch(script.url)).text();
  const ran = new Uint8Array(source.length);
  // From the outside in: a part inside another has its own count.
  for (const { startOffset, endOffset, count } of script.functions.flatMap((f) => f.ranges).sort((a, b) => b.endOffset - b.startOffset - (a.endOffset - a.startOffset)))
    ran.fill(count ? 1 : 0, startOffset, endOffset);
  let at = 0, code = 0;
  const missed = [];
  source.split('\n').forEach((line, i) => {
    const text = line.trim(), start = at + line.indexOf(text);
    at += line.length + 1;
    if (!text || /^(\/\/|\/\*|\*)/.test(text)) return;
    code++;
    if (!ran.subarray(start, start + text.length).includes(1)) missed.push(`${i + 1}: ${text}`);
  });
  const percent = 100 * (code - missed.length) / code;
  if (process.env.COVERAGE) console.log(missed.join('\n'));
  results.push(percent >= LEAST);
  console.log(`${percent >= LEAST ? 'ok  ' : 'FAIL'} ${percent.toFixed(1)} % of protocol.js's ${code} lines ran (at least ${LEAST} %)`);
} finally {
  chrome.kill();
  await new Promise((r) => chrome.once('exit', r));
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
