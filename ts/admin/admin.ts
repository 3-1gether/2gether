// The back office: accounts, the calls going on and past calls, for administrators (accounts
// with the calls group's admin permission).  Browser only, English only.  API: docs/calls-api.md,
// "Back office".

'use strict';

const API = '/calls-api/v1/';
const SESSION_KEY = 'twogether-admin-session';
const LOCALE = 'en-GB';

/** Fills {placeholders}: the back office is English only. */
const t = (s: string, vars: Record<string, string | number> = {}) => s.replace(/\{(\w+)\}/g, (m, k: string) => k in vars ? String(vars[k]) : m);

const TITLE = document.title;
let session = load(SESSION_KEY), me = '', accounts: Account[] = [], serverName = '';
let timer: number | undefined;
/** The account whose window is open. */
let current: Account | null = null;

/* ---------- what the server sends (docs/calls-api.md, Back office) ---------- */

interface Device {
    platform: string;
    version: string;
    registered: number;
}

interface Account {
    username: string;
    name: string;
    avatar: number;
    admin: boolean;
    password: boolean;
    invite: string | null;
    online: boolean;
    seen: number;
    lastCall: string | null;
    devices: Device[];
    contacts: string[];
    settings: Settings;
}

const readAccount = (x: unknown): Account => {
    let o = asRecord(x);
    return {
        username: asText(o.username), name: asText(o.name), avatar: asNumber(o.avatar), admin: asFlag(o.admin), password: asFlag(o.password),
        invite: maybe(o.invite, asText) ?? null, online: asFlag(o.online), seen: asNumber(o.seen), lastCall: maybe(o.lastCall, asText) ?? null,
        devices: asList(o.devices, y => {
            let d = asRecord(y);
            return {platform: asText(d.platform), version: optText(d.version), registered: asNumber(d.registered)};
        }),
        contacts: asList(o.contacts, asText), settings: readSettings(o.settings),
    };
};

/** An account just made, until the next list has it. */
const newAccount = (username: string, name: string): Account => ({
    username, name, avatar: 0, admin: false, password: false, invite: null, online: false, seen: 0, lastCall: null, devices: [], contacts: [],
    settings: {simple: false, voice: false, lang: '', theme: '', clock: '', night: {from: 22, to: 7}, say: null, flash: null},
});

/** Someone's connection in one direction: bit/s, the share lost (0 to 1) and ms. */
const readLink = (x: unknown) => {
    let o = asRecord(x);
    return {
        bitrate: asNumber(o.bitrate), loss: asNumber(o.loss), jitter: asNumber(o.jitter), rtt: asNumber(o.rtt), codecs: asList(o.codecs, asText),
    };
};
type Link = ReturnType<typeof readLink>;

/** What a call going on and a past one have in common. */
const readAnyCall = (x: unknown) => {
    let o = asRecord(x);
    return {
        id: asText(o.id), caller: asText(o.caller), callee: asText(o.callee), video: asFlag(o.video), answered: maybe(o.answered, asText) ?? null,
        added: asList(o.added, y => ({username: asText(asRecord(y).username), state: asText(asRecord(y).state)})),
    };
};

const readCaller = (x: unknown) => {
    let o = asRecord(x);
    return {username: asText(o.username), up: maybe(o.up, readLink) ?? null, down: maybe(o.down, readLink) ?? null};
};

const readCall = (x: unknown) => ({...readAnyCall(x), people: asList(asRecord(x).people, readCaller)});

/** One person's connection over a past call: averages. */
const readQuality = (x: unknown) => {
    let o = asRecord(x);
    return {
        username: asText(o.username), codecs: asList(o.codecs, asText), loss: asNumber(o.loss), maxLoss: asNumber(o.maxLoss),
        rtt: maybe(o.rtt, asNumber) ?? null, jitter: maybe(o.jitter, asNumber) ?? null, up: asNumber(o.up), down: asNumber(o.down),
    };
};

const readPastCall = (x: unknown) => {
    let o = asRecord(x);
    return {
        ...readAnyCall(x), started: asText(o.started), ended: asText(o.ended), status: asText(o.status), quality: asList(o.quality, readQuality),
    };
};

const readCode = (x: unknown) => {
    let o = asRecord(x);
    return {code: asText(o.code), expires: asText(o.expires)};
};

/* ---------- the API ---------- */

async function api(method: string, path: string, body?: unknown): Promise<unknown> {
    let {r, data} = await request(method, path, body);
    if(!r.ok) {
        // A proxy's 502 or 503 (the server is down) has no JSON.
        let message = (isRecord(data) && optText(data.error)) || (r.status >= 500 ? "The server isn't working right now. Try again later." : `${r.status} ${r.statusText}`);
        if(session && path !== 'login' && (r.status === 401 || message === 'this account is not an administrator'))
            signedOut(r.status === 401 ? 'You have been signed out. Please sign in again.' : 'This account is not an administrator.');
        throw new ApiError(r.status, message);
    }
    return data;
}

function saveSession(s: string | null) {
    session = s;
    save(SESSION_KEY, s);
}

function show(id: 'in-app' | 'auth' | 'office') {
    for(let s of ['in-app', 'auth', 'office'])
        $(s).hidden = s !== id;
}

/* ---------- formatting ---------- */

const shown = (a: {username: string, name?: string}) => a.name || a.username;
const nameOf = (u: string) => shown(accounts.find(a => a.username === u) || {username: u});

/** A time of day today, "yesterday 21:18", or a date. */
function when(ms: number) {
    let d = new Date(ms), time = d.toLocaleTimeString(LOCALE, {hour: '2-digit', minute: '2-digit'});
    if(isToday(d))
        return time;
    if(isYesterday(d))
        return t('yesterday {time}', {time});
    return d.toLocaleDateString(LOCALE, {day: 'numeric', month: 'short'});
}

const PLATFORMS: Record<string, string> = {android: 'Android', ios: 'iPhone', 'ios-sandbox': 'iPhone (development)'};

/** "Android 1.3 (4)"; with details, when it last registered (the apps do on every start). */
function device(d: Device, details: boolean) {
    let s = [PLATFORMS[d.platform] || d.platform, d.version].filter(Boolean).join(' ');
    if(details && d.registered)
        s = t('{device}, registered {when}', {device: s, when: when(d.registered)});
    return s;
}

/** The account's state, its last call and its phones. */
function stateOf(a: Account, details = false) {
    let parts: string[] = [];
    if(!a.password)
        parts.push(a.invite ? 'Invited, not joined yet' : 'Not joined; the invite has expired');
    else if(a.online)
        parts.push('Online');
    else
        parts.push(a.seen ? t('Seen {time}', {time: when(a.seen)}) : 'Never seen');
    if(a.lastCall)
        parts.push(t('last call {when}', {when: when(Date.parse(a.lastCall))}));
    for(let d of a.devices)
        parts.push(device(d, details));
    return parts.flatMap((p, i) => i ? [' · ', p] : [p]);
}

/** Most recent first: online now, else the latest of last seen and last call. */
const activity = (a: Account) => a.online ? Infinity : Math.max(a.seen, Date.parse(a.lastCall ?? '') || 0);

function rate(bps: number) {
    return bps >= 1e6 ? t('{n} Mbit/s', {n: (bps / 1e6).toLocaleString(LOCALE, {maximumFractionDigits: 1})})
        : t('{n} kbit/s', {n: Math.round(bps / 1000).toLocaleString(LOCALE)});
}

const percent = (x: number) => new Intl.NumberFormat(LOCALE, {style: 'percent', maximumFractionDigits: 1}).format(x);
const ms = (x: number) => String(Math.round(x));
const codecs = (list: string[]) => list.length ? ` (${list.map(c => c === 'opus' ? 'Opus' : c === 'red' ? 'Opus + RED' : c).join(', ')})` : '';
/** Highlighted: over 5 % of packets lost, or a round trip over 300 ms. */
const poor = (s: {loss: number, rtt: number | null} | null) => !!s && (s.loss > 0.05 || (s.rtt ?? 0) > 300);

function elapsed(ms: number) {
    let s = Math.max(0, Math.floor(ms / 1000));
    let mm = String(Math.floor(s / 60) % 60).padStart(2, '0'), ss = String(s % 60).padStart(2, '0');
    return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`;
}

/* ---------- lists ---------- */

function renderAccounts() {
    $('accounts-title').textContent = t('Accounts ({count})', {count: String(accounts.length)});
    let ul = $('accounts');
    ul.textContent = '';
    let sorted = [...accounts].sort((a, b) => (activity(b) - activity(a)) || shown(a).localeCompare(shown(b)));
    for(let a of sorted) {
        let li = el('li', 'row');
        li.dataset.username = a.username;
        let pic = avatar(shown(a), a.username, a.avatar, a.online || undefined);
        let main = el('div', 'row-main');
        let title = el('span', 'row-title', shown(a));
        if(a.name)
            title.append(el('span', 'row-username', a.username));
        if(a.admin)
            title.append(el('span', 'tag', 'Admin'));
        let sub = el('span', 'row-sub' + (a.online ? ' online' : ''));
        let state = el('span');
        state.append(...stateOf(a));
        sub.append(state);
        main.append(title, sub);
        let more = el('button', 'btn ghost small', 'Manage');
        more.type = 'button';
        more.setAttribute('aria-label', t('Manage {name}', {name: shown(a)}));
        more.onclick = () => openAccount(a.username);
        li.append(pic, main, more);
        ul.append(li);
    }
}

function quality(p: ReturnType<typeof readCaller>) {
    let side = (s: Link | null, text: string) => s && t(text, {rate: rate(s.bitrate), loss: percent(s.loss), jitter: ms(s.jitter)})
        + (s.rtt ? t(', RTT {rtt} ms', {rtt: ms(s.rtt)}) : '') + codecs(s.codecs);
    let parts = [side(p.up, 'sends {rate}, {loss} lost, jitter {jitter} ms'), side(p.down, 'gets {rate}, {loss} lost, jitter {jitter} ms')];
    let line = el('span', 'row-sub quality' + ([p.up, p.down].some(poor) ? ' bad' : ''));
    line.append(el('span', '', `${p.username}: ${parts.filter(Boolean).join(' · ') || 'connecting'}`));
    return line;
}

function renderCalls(calls: ReturnType<typeof readCall>[]) {
    let ul = $('live');
    ul.textContent = '';
    $('live-empty').hidden = calls.length > 0;
    for(let c of calls) {
        let li = el('li', 'row live-call');
        li.dataset.call = c.id;
        let main = el('div', 'row-main');
        let added = c.added.map(a => nameOf(a.username) + (a.state === 'ringing' ? ' (ringing)' : ''));
        main.append(el('span', 'row-title', `${nameOf(c.caller)} → ${nameOf(c.callee)}` + (added.length ? ` + ${added.join(', ')}` : '')));
        let what = [c.video ? 'Video call' : 'Voice call', c.answered ? elapsed(Date.now() - Date.parse(c.answered)) : 'Ringing…'];
        let sub = el('span', 'row-sub');
        sub.append(el('span', '', what.join(' · ')));
        main.append(sub, ...c.people.map(quality));
        li.append(main);
        ul.append(li);
    }
}

const STATUS: Record<string, string> = {completed: 'Completed', missed: 'Missed', declined: 'Declined', cancelled: 'Cancelled', busy: 'Busy'};

/** One person's connection over a past call. */
function pastQuality(p: ReturnType<typeof readQuality>) {
    let parts = [t('{loss} lost (worst {worst})', {loss: percent(p.loss), worst: percent(p.maxLoss)})];
    if(p.rtt !== null)
        parts.push(t('RTT {rtt} ms', {rtt: ms(p.rtt)}));
    if(p.jitter !== null)
        parts.push(t('jitter {jitter} ms', {jitter: ms(p.jitter)}));
    parts.push(t('sends {up}, gets {down}', {up: rate(p.up), down: rate(p.down)}));
    let line = el('span', 'quality' + (poor(p) ? ' bad' : ''), `${nameOf(p.username)}: ${parts.join(', ')}${codecs(p.codecs)}`);
    if(poor(p))
        line.append(' ', el('span', 'tag warn', 'poor'));
    return line;
}

function renderPast(calls: ReturnType<typeof readPastCall>[]) {
    let body = find(document, '#past tbody', HTMLTableSectionElement);
    body.textContent = '';
    $('past-wrap').hidden = !calls.length;
    $('past-empty').hidden = calls.length > 0;
    for(let c of calls) {
        let tr = el('tr');
        tr.dataset.call = c.id;
        let started = el('time', '', new Date(c.started).toLocaleString(LOCALE, {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}));
        started.dateTime = c.started;
        // Those who joined are just named; the others with what became of their ringing.
        let added = c.added.map(a => nameOf(a.username) + (a.state === 'joined' || a.state === 'left' ? '' : ` (${a.state})`));
        let people = `${nameOf(c.caller)} → ${nameOf(c.callee)}` + (added.length ? ` + ${added.join(', ')}` : '');
        let duration = c.answered ? elapsed(Date.parse(c.ended) - Date.parse(c.answered)) : '–';
        let quality = el('td');
        quality.append(...c.quality.map(pastQuality));
        let time = el('td');
        time.append(started);
        tr.append(time, el('td', '', people), el('td', '', c.video ? 'Video' : 'Voice'),
            el('td', 'status ' + c.status, STATUS[c.status] || c.status), el('td', 'num', duration), quality);
        body.append(tr);
    }
}

async function refresh() {
    try {
        let [list, calls, past, server] = await Promise.all([api('GET', 'admin/accounts'), api('GET', 'admin/calls'),
            api('GET', 'admin/history?limit=50'), api('GET', 'admin/server')]);
        let {name, version} = asRecord(server);
        accounts = asList(list, readAccount);
        serverName = asText(name);
        // Only here, after signing in: the sign-in page tells no one which version runs.
        $('office-version').textContent = asText(version);
        document.title = `${TITLE} ${asText(version)}`;
        renderServer();
        renderAccounts();
        renderCalls(asList(calls, readCall));
        renderPast(asList(past, readPastCall));
        let open = current?.username;
        current = accounts.find(a => a.username === open) ?? current;
        if(current && $dialog('account-dialog').open)
            fillAccount(current.username);
        if(current && $dialog('contacts-dialog').open)
            fillContacts();
    } catch(e) {
        console.warn(e);
    }
}

/* ---------- sign in and out ---------- */

async function start() {
    try {
        me = asText(asRecord(await api('GET', 'me')).username);
        await api('GET', 'admin/accounts');
    } catch(e) {
        if(session)
            signedOut(messageOf(e));
        return;
    }
    $('office-user').textContent = me;
    api('GET', 'config').then(asRecord).then(c => {
        $('push-off-text').textContent = !c.push ? "Phones ring only while 2gether is open on them: this server can't send call notifications yet." :
            !c.firebase ? 'Android phones ring only while 2gether is open on them: the server has no data/google-services.json.' : '';
        $('push-off').hidden = !$('push-off-text').textContent;
    }, () => {});
    show('office');
    await refresh();
    clearInterval(timer);
    timer = setInterval(() => { if(!document.hidden) refresh(); }, 5000);
}

function signedOut(message: string) {
    if(session)
        fetch(API + 'logout', {method: 'POST', headers: {Authorization: `Bearer ${session}`}}).catch(() => {});
    saveSession(null);
    document.title = TITLE;
    clearInterval(timer);
    for(let d of openDialogs())
        d.close();
    $('auth-error').textContent = message;
    show('auth');
}

$('auth-form').onsubmit = async e => {
    e.preventDefault();
    $('auth-error').textContent = '';
    try {
        let r = asRecord(await api('POST', 'login', {username: $input('auth-username').value.trim(), password: $input('auth-password').value}));
        saveSession(asText(r.session));
        $input('auth-password').value = '';
        await start();
    } catch(err) {
        $('auth-error').textContent = statusOf(err) === 401 ? 'Wrong username or password.' : messageOf(err);
    }
};

$('signout').onclick = () => signedOut('');

/* ---------- actions ---------- */

/** The server's name is required: until it has one, the back office asks for it and can't be
 *  closed (refresh() opens it again if it was). */
function renderServer() {
    $('server-name').textContent = serverName || 'No name yet';
    if(!serverName && !$dialog('server-dialog').open)
        openServerDialog();
}

function openServerDialog() {
    $('server-dialog-title').textContent = serverName ? 'Change the server name' : 'Name this server';
    $input('server-input').value = serverName;
    $('server-error').textContent = '';
    $('server-close').hidden = !serverName;
    openDialog($dialog('server-dialog'));
}

$('server-edit').onclick = openServerDialog;
$dialog('server-dialog').addEventListener('cancel', e => {
    if(!serverName)
        e.preventDefault();
});
$('server-form').onsubmit = async e => {
    e.preventDefault();
    let name = $input('server-input').value.trim();
    try {
        await api('PUT', 'admin/server', {name});
    } catch(err) {
        $('server-error').textContent = messageOf(err);
        return;
    }
    serverName = name;
    $dialog('server-dialog').close();
    renderServer();
    toast(t('The server is now called {name}', {name}));
};

for(let b of findAll(document, '[data-close]', HTMLElement))
    b.onclick = () => b.closest('dialog')?.close();

function confirmAction(text: string, action: string) {
    return new Promise<boolean>(resolve => {
        $('confirm-text').textContent = text;
        $('confirm-ok').textContent = action;
        $('confirm-ok').onclick = () => { $dialog('confirm-dialog').close(); resolve(true); };
        openDialog($dialog('confirm-dialog'));
        // Not while it's open: that is the close event of an earlier question, on its way still.
        $dialog('confirm-dialog').onclose = () => $dialog('confirm-dialog').open || resolve(false);
    });
}

/** The links to send, and what each does for the person who opens it. */
const OPENS = 'On an Android phone with 2gether, it opens the app; anywhere else, the 2gether page in the browser.';
const IGNORED = 'A phone already signed in to 2gether ignores it.';
const LINKS = {
    // A new account: it chooses its password.
    invite: {title: 'Invite link', points: [OPENS, 'They choose their own password, and they’re signed in.',
        'The contacts and settings you set here are already there.',
        'After that, the link no longer works: on another phone they sign in with their password.', IGNORED]},
    // An account with a password: no code, so it never runs out and changes nothing.
    plain: {title: 'Invite link', points: [OPENS, 'Their username is filled in: they type their password and they’re signed in.',
        'It works any number of times and doesn’t expire.', IGNORED]},
    signin: {title: 'Sign-in link', points: [OPENS,
        'It signs them in right away, without their password.',
        'On an Android phone without 2gether, it waits, so they can install the app first.',
        'Their password stays the same, and their other phones stay signed in.', IGNORED]},
    reset: {title: 'Password reset link', points: [OPENS, 'They choose a new password, and they’re signed in.',
        'Until then they can’t sign in: their old password no longer works, and their phones are signed out.', IGNORED]},
};

/** Shows the link of `kind` (LINKS) for account `a`, in place of the windows it was asked from;
 *  `invite` is its code and expiry, none for a plain invite. */
function showLink(a: Account, kind: keyof typeof LINKS, invite: ReturnType<typeof readCode> | null) {
    for(let d of openDialogs())
        d.close();
    let url = `${location.origin}/invite/${encodeURIComponent(a.username)}`;
    if(invite)
        url += `?${kind === 'signin' ? 'signin' : 'code'}=${encodeURIComponent(invite.code)}`;
    let until = (expires: string) => new Date(expires).toLocaleString(LOCALE,
        kind === 'signin' ? {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'} : {day: 'numeric', month: 'short'});
    $('link-title').textContent = LINKS[kind].title;
    $('link-text').textContent = invite ?
        t('Send this link to {name}. It works once, until {date}.', {name: shown(a), date: until(invite.expires)}) :
        t('Send this link to {name}, with the password you gave them. Nothing changes on their account.', {name: shown(a)});
    $('link-points').replaceChildren(...LINKS[kind].points.map(p => el('li', '', p)));
    $input('link-url').value = url;
    $('link-copy').onclick = () => navigator.clipboard.writeText(url).then(() => toast('Copied'), () => $input('link-url').select());
    $('link-share').hidden = !navigator.share;
    let text = kind === 'signin' ? 'Your sign-in link for 2gether' : 'Join me on 2gether';
    $('link-share').onclick = () => navigator.share({title: '2gether', text, url}).catch(() => {});
    openDialog($dialog('link-dialog'));
    $input('link-url').select();
}

$('add-button').onclick = () => {
    $form('add-form').reset();
    $('add-error').textContent = '';
    openDialog($dialog('add-dialog'));
};

$('add-form').onsubmit = async e => {
    e.preventDefault();
    let username = $input('add-username').value.trim(), name = $input('add-name').value.trim();
    try {
        await api('POST', 'admin/accounts', {username, name});
        $dialog('add-dialog').close();
        current = newAccount(username, name);
        $('added-title').textContent = t('{name} has an account now', {name: shown(current)});
        openDialog($dialog('added-dialog'));
        await refresh();
    } catch(err) {
        $('add-error').textContent = messageOf(err);
    }
};

function openAccount(username: string) {
    if(fillAccount(username))
        openDialog($dialog('account-dialog'));
}

/** The account dialog, again after each refresh. */
function fillAccount(username: string) {
    let a = accounts.find(x => x.username === username);
    if(!a)
        return false;
    current = a;
    setAvatar($('account-avatar'), shown(a), a.username, a.avatar);
    $('account-name').textContent = shown(a);
    $('account-status').replaceChildren(...(a.name ? [a.username + ' · '] : []), ...stateOf(a, true));
    $('account-password').textContent = a.password ? 'Change password' : 'Set password';
    $('account-reset').hidden = !a.password;
    $('account-role').textContent = a.admin ? 'Remove admin role' : 'Make admin';
    $('account-role').hidden = a.admin && a.username === me;
    $('account-delete').hidden = a.username === me;
    $('account-photo-remove').hidden = !a.avatar;
    $('account-contacts-count').textContent = String(a.contacts.length);
    for(let name of SWITCHES)
        $input(`account-${name}`).checked = !!a.settings[name];
    for(let [name, {now}] of Object.entries(CHOICES)) {
        let label = find(document, `#${name}-${now()} + label`, HTMLElement);
        $(`account-${name}-value`).textContent = label.textContent;
        $(`account-${name}-value`).lang = label.lang;
    }
    let {from, to} = a.settings.night;
    $('account-night-value').textContent = from === to ? 'Off' : `${from}:00 – ${to}:00`;
    return true;
}

/* ---------- setting up their app: photo, contacts, simple mode, language ---------- */

/** The account whose window is open. */
function managed(): Account {
    if(!current)
        throw new Error('no account chosen');
    return current;
}
const user = () => encodeURIComponent(managed().username);

$('account-photo').onclick = () => $input('account-photo-input').click();

$input('account-photo-input').onchange = () => act(async () => {
    let file = $input('account-photo-input').files?.[0];
    $input('account-photo-input').value = '';
    if(!file)
        return;
    let photo: Blob | null;
    try {
        photo = await choosePhoto(file);
    } catch {
        throw new Error("Couldn't read that picture.");
    }
    if(!photo)
        return;
    await api('PUT', `admin/avatars/${user()}`, photo);
    toast('Photo changed');
});

$('account-photo-remove').onclick = () => act(async () => {
    if(!await confirmAction(t("Remove {name}'s photo? People see their initial instead.", {name: shown(managed())}), 'Remove'))
        return;
    await api('DELETE', `admin/avatars/${user()}`);
    toast('Photo removed');
});

const SWITCHES = ['simple', 'say', 'flash'] as const;
for(let name of SWITCHES)
    $(`account-${name}`).onchange = () => act(() => api('PUT', `admin/settings/${user()}`, {[name]: $input(`account-${name}`).checked}));

/* Rows with the current choice, which open a window with all of them, as in the app. */
const CHOICES: Record<string, {now: () => string, change: (value: string) => Partial<Settings>}> = {
    tap: {now: () => managed().settings.voice ? 'voice' : 'video', change: value => ({voice: value === 'voice'})},
    theme: {now: () => managed().settings.theme || 'system', change: value => ({theme: value})},
    lang: {now: () => managed().settings.lang || 'system', change: value => ({lang: value})},
    clock: {now: () => managed().settings.clock || 'system', change: value => ({clock: value})},
};

for(let [name, {now, change}] of Object.entries(CHOICES)) {
    $(`account-${name}`).onclick = () => {
        $input(`${name}-${now()}`).checked = true;
        openDialog($dialog(`${name}-dialog`));
    };
    for(let radio of findAll(document, `input[name=${name}]`, HTMLInputElement)) {
        radio.onchange = () => {
            $dialog(`${name}-dialog`).close();
            act(() => api('PUT', `admin/settings/${user()}`, change(radio.value)));
        };
    }
}

/** How long the chosen night is: 10:00 to 9:00 is easily a slip. */
function showNightLength() {
    let {from, to} = chosenNight(), hours = (to - from + 24) % 24;
    $('night-length').textContent = !hours ? 'No night' :
        t(hours === 1 ? '1 hour' : '{hours} hours', {hours}) + (from < to ? '' : ', until the next day');
}

for(let select of [$select('night-from'), $select('night-to')]) {
    select.append(...Array.from({length: 24}, (_, hour) => new Option(`${hour}:00`, String(hour))));
    select.onchange = showNightLength;
}

$('account-night').onclick = () => {
    let {from, to} = managed().settings.night;
    $select('night-from').value = String(from);
    $select('night-to').value = String(to);
    showNightLength();
    openDialog($dialog('night-dialog'));
};

$('night-form').onsubmit = e => {
    e.preventDefault();
    $dialog('night-dialog').close();
    act(() => api('PUT', `admin/settings/${user()}`, {night: chosenNight()}));
};

$('account-contacts').onclick = () => {
    fillContacts();
    openDialog($dialog('contacts-dialog'));
};

function fillContacts() {
    let a = managed();
    $('contacts-title').textContent = t('Contacts of {name}', {name: shown(a)});
    let ul = $('contact-list');
    ul.textContent = '';
    for(let u of a.contacts) {
        let li = el('li', 'row');
        let pic = avatar(nameOf(u), u, accounts.find(x => x.username === u)?.avatar ?? 0);
        pic.classList.add('small');
        let remove = el('button', 'btn ghost small', 'Remove');
        remove.type = 'button';
        remove.setAttribute('aria-label', t('Remove {name}', {name: nameOf(u)}));
        remove.onclick = () => act(async () => {
            if(await confirmAction(t("Remove {contact} from {name}'s contacts? You can add them again later.", {contact: nameOf(u), name: shown(managed())}), 'Remove'))
                await api('DELETE', `admin/contacts/${user()}/${encodeURIComponent(u)}`);
        });
        let main = el('div', 'row-main');
        main.append(el('span', 'row-title', nameOf(u)));
        li.append(pic, main, remove);
        ul.append(li);
    }
    $('contact-none').hidden = a.contacts.length > 0;
    let pick = $select('contact-pick'), chosen = pick.value;
    pick.textContent = '';
    for(let o of accounts.filter(x => x.username !== a.username && !a.contacts.includes(x.username)).sort((x, y) => shown(x).localeCompare(shown(y))))
        pick.append(new Option(o.name ? `${o.name} (${o.username})` : o.username, o.username));
    if([...pick.options].some(o => o.value === chosen))
        pick.value = chosen;
    pick.disabled = $button('contact-add').disabled = pick.options.length === 0;
}

$('contacts-form').onsubmit = e => {
    e.preventDefault();
    let u = $select('contact-pick').value;
    if(u)
        act(() => api('PUT', `admin/contacts/${user()}/${encodeURIComponent(u)}`));
};

async function act(f: () => Promise<unknown>) {
    try {
        await f();
    } catch(e) {
        toast(messageOf(e));
    }
    await refresh();
}

const signInLink = async () => showLink(managed(), 'signin', readCode(await api('POST', `admin/sign-ins/${user()}`)));

// The server makes a sign-in link only for an account with a password.
$('account-signin').onclick = $('added-signin').onclick = () => managed().password ? act(signInLink) : askPassword(true);

// With a password: a plain link (no code), which opens 2gether with their username filled in.
$('account-invite').onclick = $('added-invite').onclick = () => act(async () => {
    let a = managed();
    let invite = a.password ? null : readCode(await api('POST', `admin/invites/${encodeURIComponent(a.username)}`));
    showLink(a, a.password ? 'plain' : 'invite', invite);
});

$('account-reset').onclick = () => act(async () => {
    let a = managed();
    if(!await confirmAction(t('{name} will be signed out on all their phones and choose a new password with the new link.', {name: shown(a)}), 'Make a new link'))
        return;
    let invite = readCode(await api('POST', `admin/invites/${encodeURIComponent(a.username)}`, {reset: true}));
    showLink(a, 'reset', invite);
});

// Four short words and a number (about 34 bits), to read out over the phone; the person can change it.
const WORDS = `apple bread cloud river lamp stone tiger maple ocean piano lemon honey candle garden pepper rabbit
silver window yellow forest island jacket kettle ladder meadow orange pillow rocket tomato violet wallet zebra
anchor basket castle desert engine falcon guitar hammer jungle kitten lizard magnet needle olive parrot quilt
raven salmon tunnel velvet walnut bamboo cactus dolphin eagle feather ginger harbor jelly koala lotus mango
oyster panda ribbon sunset turtle valley willow button cherry copper cotton daisy dragon fossil hazel jasmine
marble orchid pebble puzzle radish sparrow tulip waffle cedar comet coral crane fable grove heron kayak lilac
lunar mocha opal pearl plum prism rhino sage scarf shell tango topaz banana carrot cookie dinner field glove
moon north paper planet robin seed snow spoon summer table train water winter`.split(/\s+/);

function suggestPassword() {
    let [n = 0, ...four] = crypto.getRandomValues(new Uint32Array(5));
    return [...four.map(i => WORDS[i % WORDS.length]), 10 + n % 90].join('-');
}

/** password.js's eye: shows or hides the new password. */
function showNewPassword(on: boolean) {
    if(($input('password-input').type === 'text') !== on)
        find(document, '#password-input + .eye', HTMLElement).click();
}

let passwordForLink = false;

/** Asks for a password for the account; with `forLink`, saving it makes a sign-in link.
 *  new-password: the admin passes it on, and no password manager should fill in or save it as theirs. */
function askPassword(forLink: boolean) {
    let a = managed();
    passwordForLink = forLink;
    let [title, save, text] = forLink ? ['Set a password first', 'Save and make the link',
        "A sign-in link needs an account with a password. {name} won't have to type it. Any link you sent them before stops working."] :
        a.password ? ['Change password', 'Save', "{name}'s phones stay signed in. A sign-in link made for them stops working."] :
        ['Set password', 'Save', '{name} can sign in with it. Their invite link stops working.'];
    $('password-title').textContent = title;
    $('password-save').textContent = save;
    $('password-text').textContent = t(text, {name: shown(a)});
    $input('password-input').value = '';
    showNewPassword(false);
    $('password-error').textContent = '';
    openDialog($dialog('password-dialog'));
}

$('account-password').onclick = () => askPassword(false);

$('password-suggest').onclick = () => {
    $input('password-input').value = suggestPassword();
    showNewPassword(true);
};

$('password-form').onsubmit = async e => {
    e.preventDefault();
    try {
        await api('PUT', `admin/passwords/${user()}`, {password: $input('password-input').value});
        if(passwordForLink) {
            await signInLink();
        } else {
            $dialog('password-dialog').close();
            toast('Password saved');
        }
        await refresh();
    } catch(err) {
        $('password-error').textContent = messageOf(err);
    }
};

$('account-rename').onclick = () => {
    $input('rename-input').value = managed().name;
    $('rename-error').textContent = '';
    openDialog($dialog('rename-dialog'));
};

$('rename-form').onsubmit = async e => {
    e.preventDefault();
    try {
        await api('PUT', `admin/names/${user()}`, {name: $input('rename-input').value});
        $dialog('rename-dialog').close();
        $dialog('account-dialog').close();
        await refresh();
    } catch(err) {
        $('rename-error').textContent = messageOf(err);
    }
};

$('account-role').onclick = () => act(async () => {
    let a = managed();
    if(!await confirmAction(a.admin ? t('{name} will no longer be able to manage accounts on this server.', {name: shown(a)}) :
        t('{name} will be able to manage every account on this server, including yours.', {name: shown(a)}),
        a.admin ? 'Remove admin role' : 'Make admin'))
        return;
    await api('PUT', `admin/roles/${encodeURIComponent(a.username)}`, {admin: !a.admin});
    $dialog('account-dialog').close();
    toast(t(a.admin ? '{name} is no longer an admin' : '{name} is an admin now', {name: shown(a)}));
});

$('account-delete').onclick = () => act(async () => {
    let a = managed();
    if(!await confirmAction(t("Delete {name}? Their contacts, call history and picture go too. This can't be undone.", {name: shown(a)}), 'Delete'))
        return;
    await api('DELETE', `admin/accounts/${encodeURIComponent(a.username)}`);
    $dialog('account-dialog').close();
    toast(t('{name} was deleted', {name: shown(a)}));
});

/* ---------- start ---------- */

if(window.TwogetherNative)
    show('in-app'); // the Android app: the back office is for browsers only
else if(session)
    start();
else
    show('auth');
