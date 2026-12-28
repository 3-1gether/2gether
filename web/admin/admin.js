// The back office: accounts, the calls going on and past calls, for administrators (accounts
// with the calls group's admin permission).  Browser only, English only.  API: docs/calls-api.md,
// "Back office".

'use strict';

const API = '/calls-api/v1/';
const SESSION_KEY = 'twogether-admin-session';
const LOCALE = 'en-GB';
const $ = id => document.getElementById(id);

/** Fills {placeholders}. */
const t = (s, vars) => vars ? s.replace(/\{(\w+)\}/g, (m, k) => k in vars ? String(vars[k]) : m) : s;
const digits = String;

const TITLE = document.title;
let session = null, me = '', accounts = [], serverName = null, timer = null, toastTimer = null, current = null;
try {
    session = localStorage.getItem(SESSION_KEY);
} catch(e) {
    /* private mode: sign in every time */
}

class ApiError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

async function api(method, path, body) {
    let headers = {};
    if(session)
        headers.Authorization = `Bearer ${session}`;
    let blob = body instanceof Blob;
    if(body !== undefined)
        headers['Content-Type'] = blob ? body.type : 'application/json';
    let r;
    try {
        r = await fetch(API + path, {method, headers, body: body === undefined || blob ? body : JSON.stringify(body)});
    } catch(e) {
        throw new ApiError(0, t("Couldn't reach the server. Check your internet connection and try again."));
    }
    let data = null;
    if(r.status !== 204) {
        try {
            data = await r.json();
        } catch(e) {
            data = null;
        }
    }
    if(!r.ok) {
        // A proxy's 502 or 503 (the server is down) has no JSON.
        let message = (data && data.error) || (r.status >= 500 ? "The server isn't working right now. Try again later." : `${r.status} ${r.statusText}`);
        if(session && path !== 'login' && (r.status === 401 || message === 'this account is not an administrator'))
            signedOut(t(r.status === 401 ? 'You have been signed out. Please sign in again.' : 'This account is not an administrator.'));
        throw new ApiError(r.status, t(message));
    }
    return data;
}

function el(tag, className, text) {
    let e = document.createElement(tag);
    if(className)
        e.className = className;
    if(text !== undefined)
        e.textContent = text;
    return e;
}

function toast(message) {
    let e = $('toast');
    // Into the open window, if any: behind it a message is dimmed, and a screen reader skips it.
    ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append(e);
    e.textContent = message;
    e.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { e.hidden = true; }, 4000);
}

function saveSession(s) {
    session = s;
    try {
        if(s)
            localStorage.setItem(SESSION_KEY, s);
        else
            localStorage.removeItem(SESSION_KEY);
    } catch(e) {
        /* private mode */
    }
}

function show(id) {
    for(let s of ['in-app', 'auth', 'office'])
        $(s).hidden = s !== id;
}

/* ---------- formatting ---------- */

const shown = a => a.name || a.username;
const nameOf = u => shown(accounts.find(a => a.username === u) || {username: u});

/** A time of day today, "yesterday 21:18", or a date. */
function when(ms) {
    let d = new Date(ms), now = new Date();
    let time = d.toLocaleTimeString(LOCALE, {hour: '2-digit', minute: '2-digit'});
    if(d.toDateString() === now.toDateString())
        return time;
    if(d.toDateString() === new Date(now - 86400000).toDateString())
        return t('yesterday {time}', {time});
    return d.toLocaleDateString(LOCALE, {day: 'numeric', month: 'short'});
}

const PLATFORMS = {android: 'Android', ios: 'iPhone', 'ios-sandbox': 'iPhone (development)'};

/** "Android 1.3 (4)"; with details, when it last registered (the apps do on every start). */
function device(d, details) {
    let s = [PLATFORMS[d.platform] || d.platform, d.version].filter(Boolean).join(' ');
    if(details && d.registered)
        s = t('{device}, registered {when}', {device: s, when: when(d.registered)});
    return s;
}

/** The account's state, its last call and its phones. */
function status(a, details) {
    let parts = [];
    if(!a.password)
        parts.push(a.invite ? t('Invited, not joined yet') : t('Not joined; the invite has expired'));
    else if(a.online)
        parts.push(t('Online'));
    else
        parts.push(a.seen ? t('Seen {time}', {time: when(a.seen)}) : t('Never seen'));
    if(a.lastCall)
        parts.push(t('last call {when}', {when: when(Date.parse(a.lastCall))}));
    for(let d of a.devices)
        parts.push(device(d, details));
    return parts.flatMap((p, i) => i ? [' · ', p] : [p]);
}

/** Most recent first: online now, else the latest of last seen and last call. */
const activity = a => a.online ? Infinity : Math.max(a.seen || 0, Date.parse(a.lastCall) || 0);

function rate(bps) {
    return bps >= 1e6 ? t('{n} Mbit/s', {n: (bps / 1e6).toLocaleString(LOCALE, {maximumFractionDigits: 1})})
        : t('{n} kbit/s', {n: Math.round(bps / 1000).toLocaleString(LOCALE)});
}

const percent = x => new Intl.NumberFormat(LOCALE, {style: 'percent', maximumFractionDigits: 1}).format(x);
const ms = x => digits(Math.round(x));
const codecs = list => list && list.length ? ` (${list.map(c => ({opus: 'Opus', red: 'Opus + RED'})[c] || c).join(', ')})` : '';
/** Highlighted: over 5 % of packets lost, or a round trip over 300 ms. */
const poor = s => s && (s.loss > 0.05 || s.rtt > 300);

function elapsed(ms) {
    let s = Math.max(0, Math.floor(ms / 1000));
    let mm = String(Math.floor(s / 60) % 60).padStart(2, '0'), ss = String(s % 60).padStart(2, '0');
    return digits(s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${mm}:${ss}`);
}

/* ---------- avatars ---------- */

const pictures = new Map();

function avatar(e, a) {
    let label = shown(a);
    e.textContent = [...label][0] || '?';
    tint(e, label);
    if(!a.avatar)
        return;
    let key = `${a.username}:${a.avatar}`;
    e.dataset.picture = key;
    if(!pictures.has(key))
        pictures.set(key, fetch(`${API}avatars/${encodeURIComponent(a.username)}?v=${a.avatar}`, {headers: {Authorization: `Bearer ${session}`}})
            .then(r => r.ok ? r.blob() : null).then(b => b && URL.createObjectURL(b)).catch(() => null));
    pictures.get(key).then(url => {
        if(url && e.dataset.picture === key) {
            let img = el('img');
            img.alt = '';
            img.src = url;
            e.prepend(img);
        }
    });
}

/* ---------- lists ---------- */

function renderAccounts() {
    $('accounts-title').textContent = t('Accounts ({count})', {count: digits(accounts.length)});
    let ul = $('accounts');
    ul.textContent = '';
    let sorted = [...accounts].sort((a, b) => (activity(b) - activity(a)) || shown(a).localeCompare(shown(b)));
    for(let a of sorted) {
        let li = el('li', 'row');
        li.dataset.username = a.username;
        let pic = el('span', 'avatar');
        pic.setAttribute('aria-hidden', 'true');
        avatar(pic, a);
        if(a.online)
            pic.append(el('span', 'dot online'));
        let main = el('div', 'row-main');
        let title = el('span', 'row-title', shown(a));
        if(a.name)
            title.append(el('span', 'row-username', a.username));
        if(a.admin)
            title.append(el('span', 'tag', t('Admin')));
        let sub = el('span', 'row-sub' + (a.online ? ' online' : ''));
        let state = el('span');
        state.append(...status(a));
        sub.append(state);
        main.append(title, sub);
        let more = el('button', 'btn ghost small', t('Manage'));
        more.type = 'button';
        more.setAttribute('aria-label', t('Manage {name}', {name: shown(a)}));
        more.onclick = () => openAccount(a.username);
        li.append(pic, main, more);
        ul.append(li);
    }
}

function quality(p) {
    let side = (s, text) => s && t(text, {rate: rate(s.bitrate), loss: percent(s.loss), jitter: ms(s.jitter)})
        + (s.rtt ? t(', RTT {rtt} ms', {rtt: ms(s.rtt)}) : '') + codecs(s.codecs);
    let parts = [side(p.up, 'sends {rate}, {loss} lost, jitter {jitter} ms'), side(p.down, 'gets {rate}, {loss} lost, jitter {jitter} ms')];
    let line = el('span', 'row-sub quality' + ([p.up, p.down].some(poor) ? ' bad' : ''));
    line.append(el('span', '', `${p.username}: ${parts.filter(Boolean).join(' · ') || t('connecting')}`));
    return line;
}

function renderCalls(calls) {
    let ul = $('live');
    ul.textContent = '';
    $('live-empty').hidden = calls.length > 0;
    for(let c of calls) {
        let li = el('li', 'row live-call');
        li.dataset.call = c.id;
        let main = el('div', 'row-main');
        let added = (c.added || []).map(a => nameOf(a.username) + (a.state === 'ringing' ? ' (ringing)' : ''));
        main.append(el('span', 'row-title', `${nameOf(c.caller)} → ${nameOf(c.callee)}` + (added.length ? ` + ${added.join(', ')}` : '')));
        let what = [t(c.video ? 'Video call' : 'Voice call'), c.answered ? elapsed(Date.now() - Date.parse(c.answered)) : t('Ringing…')];
        let sub = el('span', 'row-sub');
        sub.append(el('span', '', what.join(' · ')));
        main.append(sub, ...c.people.map(quality));
        li.append(main);
        ul.append(li);
    }
}

const STATUS = {completed: 'Completed', missed: 'Missed', declined: 'Declined', cancelled: 'Cancelled', busy: 'Busy'};

/** One person's connection over a past call. */
function pastQuality(p) {
    let parts = [t('{loss} lost (worst {worst})', {loss: percent(p.loss), worst: percent(p.maxLoss)})];
    if(p.rtt !== null)
        parts.push(t('RTT {rtt} ms', {rtt: ms(p.rtt)}));
    if(p.jitter !== null)
        parts.push(t('jitter {jitter} ms', {jitter: ms(p.jitter)}));
    parts.push(t('sends {up}, gets {down}', {up: rate(p.up), down: rate(p.down)}));
    let line = el('span', 'quality' + (poor(p) ? ' bad' : ''), `${nameOf(p.username)}: ${parts.join(', ')}${codecs(p.codecs)}`);
    if(poor(p))
        line.append(' ', el('span', 'tag warn', t('poor')));
    return line;
}

function renderPast(calls) {
    let body = $('past').tBodies[0];
    body.textContent = '';
    $('past-wrap').hidden = !calls.length;
    $('past-empty').hidden = calls.length > 0;
    for(let c of calls) {
        let tr = el('tr');
        tr.dataset.call = c.id;
        let started = el('time', '', new Date(c.started).toLocaleString(LOCALE, {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'}));
        started.dateTime = c.started;
        // Those who joined are just named; the others with what became of their ringing.
        let added = c.added.map(a => nameOf(a.username) + (a.state === 'joined' || a.state === 'left' ? '' : ` (${t(a.state)})`));
        let people = `${nameOf(c.caller)} → ${nameOf(c.callee)}` + (added.length ? ` + ${added.join(', ')}` : '');
        let duration = c.answered ? elapsed(Date.parse(c.ended) - Date.parse(c.answered)) : '–';
        let quality = el('td');
        quality.append(...c.quality.map(pastQuality));
        let time = el('td');
        time.append(started);
        tr.append(time, el('td', '', people), el('td', '', t(c.video ? 'Video' : 'Voice')),
            el('td', 'status ' + c.status, t(STATUS[c.status] || c.status)), el('td', 'num', duration), quality);
        body.append(tr);
    }
}

async function refresh() {
    try {
        let [list, calls, past, server] = await Promise.all([api('GET', 'admin/accounts'), api('GET', 'admin/calls'),
            api('GET', 'admin/history?limit=50'), api('GET', 'admin/server')]);
        accounts = list;
        serverName = server.name;
        // Only here, after signing in: the sign-in page tells no one which version runs.
        $('office-version').textContent = server.version;
        document.title = `${TITLE} ${server.version}`;
        renderServer();
        renderAccounts();
        renderCalls(calls);
        renderPast(past);
        current = current && (accounts.find(a => a.username === current.username) || current);
        if(current && $('account-dialog').open)
            fillAccount(current.username);
        if(current && $('contacts-dialog').open)
            fillContacts();
    } catch(e) {
        console.warn(e);
    }
}

/* ---------- sign in and out ---------- */

async function start() {
    try {
        me = (await api('GET', 'me')).username;
        await api('GET', 'admin/accounts');
    } catch(e) {
        if(session)
            signedOut(e.message);
        return;
    }
    $('office-user').textContent = me;
    api('GET', 'config').then(c => {
        $('push-off-text').textContent = !c.push ? t("Phones ring only while 2gether is open on them: this server can't send call notifications yet.") :
            !c.firebase ? t('Android phones ring only while 2gether is open on them: the server has no data/google-services.json.') : '';
        $('push-off').hidden = !$('push-off-text').textContent;
    }, () => {});
    show('office');
    await refresh();
    clearInterval(timer);
    timer = setInterval(() => { if(!document.hidden) refresh(); }, 5000);
}

function signedOut(message) {
    if(session)
        fetch(API + 'logout', {method: 'POST', headers: {Authorization: `Bearer ${session}`}}).catch(() => {});
    saveSession(null);
    document.title = TITLE;
    clearInterval(timer);
    for(let d of document.querySelectorAll('dialog[open]'))
        d.close();
    $('auth-error').textContent = message || '';
    show('auth');
}

$('auth-form').onsubmit = async e => {
    e.preventDefault();
    $('auth-error').textContent = '';
    try {
        let r = await api('POST', 'login', {username: $('auth-username').value.trim(), password: $('auth-password').value});
        saveSession(r.session);
        $('auth-password').value = '';
        await start();
    } catch(err) {
        $('auth-error').textContent = err.status === 401 ? t('Wrong username or password.') : err.message;
    }
};

$('signout').onclick = () => signedOut('');

/* ---------- actions ---------- */

/** The server's name is required: until it has one, the back office asks for it and can't be
 *  closed (refresh() opens it again if it was). */
function renderServer() {
    $('server-name').textContent = serverName || t('No name yet');
    if(!serverName && !$('server-dialog').open)
        openServerDialog();
}

function openServerDialog() {
    $('server-dialog-title').textContent = serverName ? t('Change the server name') : t('Name this server');
    $('server-input').value = serverName || '';
    $('server-error').textContent = '';
    $('server-close').hidden = !serverName;
    $('server-dialog').showModal();
}

$('server-edit').onclick = openServerDialog;
$('server-dialog').addEventListener('cancel', e => {
    if(!serverName)
        e.preventDefault();
});
$('server-form').onsubmit = async e => {
    e.preventDefault();
    let name = $('server-input').value.trim();
    try {
        await api('PUT', 'admin/server', {name});
    } catch(err) {
        $('server-error').textContent = err.message;
        return;
    }
    serverName = name;
    $('server-dialog').close();
    renderServer();
    toast(t('The server is now called {name}', {name}));
};

for(let b of document.querySelectorAll('[data-close]'))
    b.onclick = () => b.closest('dialog').close();

function confirmAction(text, action) {
    return new Promise(resolve => {
        $('confirm-text').textContent = text;
        $('confirm-ok').textContent = action;
        $('confirm-ok').onclick = () => { $('confirm-dialog').close(); resolve(true); };
        $('confirm-dialog').showModal();
        // Not while it's open: that is the close event of an earlier question, on its way still.
        $('confirm-dialog').onclose = () => $('confirm-dialog').open || resolve(false);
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
function showLink(a, kind, invite) {
    for(let d of document.querySelectorAll('dialog[open]'))
        d.close();
    let url = `${location.origin}/invite/${encodeURIComponent(a.username)}`;
    if(invite)
        url += `?${kind === 'signin' ? 'signin' : 'code'}=${encodeURIComponent(invite.code)}`;
    let date = invite && new Date(invite.expires).toLocaleString(LOCALE,
        kind === 'signin' ? {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'} : {day: 'numeric', month: 'short'});
    $('link-title').textContent = t(LINKS[kind].title);
    $('link-text').textContent = invite ?
        t('Send this link to {name}. It works once, until {date}.', {name: shown(a), date}) :
        t('Send this link to {name}, with the password you gave them. Nothing changes on their account.', {name: shown(a)});
    $('link-points').replaceChildren(...LINKS[kind].points.map(p => el('li', '', t(p))));
    $('link-url').value = url;
    $('link-copy').onclick = () => navigator.clipboard.writeText(url).then(() => toast(t('Copied')), () => $('link-url').select());
    $('link-share').hidden = !navigator.share;
    let text = kind === 'signin' ? t('Your sign-in link for 2gether') : t('Join me on 2gether');
    $('link-share').onclick = () => navigator.share({title: '2gether', text, url}).catch(() => {});
    $('link-dialog').showModal();
    $('link-url').select();
}

$('add-button').onclick = () => {
    $('add-form').reset();
    $('add-error').textContent = '';
    $('add-dialog').showModal();
};

$('add-form').onsubmit = async e => {
    e.preventDefault();
    let username = $('add-username').value.trim(), name = $('add-name').value.trim();
    try {
        await api('POST', 'admin/accounts', {username, name});
        $('add-dialog').close();
        current = {username, name, password: false};
        $('added-title').textContent = t('{name} has an account now', {name: shown(current)});
        $('added-dialog').showModal();
        await refresh();
    } catch(err) {
        $('add-error').textContent = err.message;
    }
};

function openAccount(username) {
    if(fillAccount(username))
        $('account-dialog').showModal();
}

/** The account dialog, again after each refresh. */
function fillAccount(username) {
    let a = accounts.find(x => x.username === username);
    if(!a)
        return false;
    current = a;
    avatar($('account-avatar'), a);
    $('account-name').textContent = shown(a);
    $('account-status').replaceChildren(...(a.name ? [a.username + ' · '] : []), ...status(a, true));
    $('account-password').textContent = a.password ? t('Change password') : t('Set password');
    $('account-reset').hidden = !a.password;
    $('account-role').textContent = a.admin ? t('Remove admin role') : t('Make admin');
    $('account-role').hidden = a.admin && a.username === me;
    $('account-delete').hidden = a.username === me;
    $('account-photo-remove').hidden = !a.avatar;
    $('account-contacts-count').textContent = digits(a.contacts.length);
    for(let name of SWITCHES)
        $(`account-${name}`).checked = !!a.settings[name];
    for(let [name, {now}] of Object.entries(CHOICES)) {
        let label = document.querySelector(`#${name}-${now()} + label`);
        $(`account-${name}-value`).textContent = label.textContent;
        $(`account-${name}-value`).lang = label.lang;
    }
    let {from, to} = a.settings.night;
    $('account-night-value').textContent = from === to ? t('Off') : `${from}:00 – ${to}:00`;
    return true;
}

/* ---------- setting up their app: photo, contacts, simple mode, language ---------- */

const user = () => encodeURIComponent(current.username);

$('account-photo').onclick = () => $('account-photo-input').click();

$('account-photo-input').onchange = () => act(async () => {
    let file = $('account-photo-input').files[0];
    $('account-photo-input').value = '';
    if(!file)
        return;
    let photo;
    try {
        photo = await choosePhoto(file);
    } catch(e) {
        throw new Error(t("Couldn't read that picture."));
    }
    if(!photo)
        return;
    await api('PUT', `admin/avatars/${user()}`, photo);
    toast(t('Photo changed'));
});

$('account-photo-remove').onclick = () => act(async () => {
    if(!await confirmAction(t("Remove {name}'s photo? People see their initial instead.", {name: shown(current)}), t('Remove')))
        return;
    await api('DELETE', `admin/avatars/${user()}`);
    toast(t('Photo removed'));
});

const SWITCHES = ['simple', 'say', 'flash'];
for(let name of SWITCHES)
    $(`account-${name}`).onchange = () => act(() => api('PUT', `admin/settings/${user()}`, {[name]: $(`account-${name}`).checked}));

/* Rows with the current choice, which open a window with all of them, as in the app. */
const CHOICES = {
    tap: {now: () => current.settings.voice ? 'voice' : 'video', change: value => ({voice: value === 'voice'})},
    theme: {now: () => current.settings.theme || 'system', change: value => ({theme: value})},
    lang: {now: () => current.settings.lang || 'system', change: value => ({lang: value})},
    clock: {now: () => current.settings.clock || 'system', change: value => ({clock: value})},
};

for(let [name, {now, change}] of Object.entries(CHOICES)) {
    $(`account-${name}`).onclick = () => {
        $(`${name}-${now()}`).checked = true;
        $(`${name}-dialog`).showModal();
    };
    for(let radio of document.querySelectorAll(`input[name=${name}]`)) {
        radio.onchange = () => {
            $(`${name}-dialog`).close();
            act(() => api('PUT', `admin/settings/${user()}`, change(radio.value)));
        };
    }
}

const chosenNight = () => ({from: Number($('night-from').value), to: Number($('night-to').value)});

/** How long the chosen night is: 10:00 to 9:00 is easily a slip. */
function showNightLength() {
    let {from, to} = chosenNight(), hours = (to - from + 24) % 24;
    $('night-length').textContent = !hours ? t('No night') :
        t(hours === 1 ? '1 hour' : '{hours} hours', {hours}) + (from < to ? '' : t(', until the next day'));
}

for(let select of [$('night-from'), $('night-to')]) {
    select.append(...Array.from({length: 24}, (_, hour) => new Option(`${hour}:00`, hour)));
    select.onchange = showNightLength;
}

$('account-night').onclick = () => {
    $('night-from').value = current.settings.night.from;
    $('night-to').value = current.settings.night.to;
    showNightLength();
    $('night-dialog').showModal();
};

$('night-form').onsubmit = e => {
    e.preventDefault();
    $('night-dialog').close();
    act(() => api('PUT', `admin/settings/${user()}`, {night: chosenNight()}));
};

$('account-contacts').onclick = () => {
    fillContacts();
    $('contacts-dialog').showModal();
};

function fillContacts() {
    let a = current;
    $('contacts-title').textContent = t('Contacts of {name}', {name: shown(a)});
    let ul = $('contact-list');
    ul.textContent = '';
    for(let u of a.contacts) {
        let li = el('li', 'row');
        let pic = el('span', 'avatar small');
        pic.setAttribute('aria-hidden', 'true');
        avatar(pic, accounts.find(x => x.username === u) || {username: u});
        let remove = el('button', 'btn ghost small', t('Remove'));
        remove.type = 'button';
        remove.setAttribute('aria-label', t('Remove {name}', {name: nameOf(u)}));
        remove.onclick = () => act(async () => {
            if(await confirmAction(t("Remove {contact} from {name}'s contacts? You can add them again later.", {contact: nameOf(u), name: shown(current)}), t('Remove')))
                await api('DELETE', `admin/contacts/${user()}/${encodeURIComponent(u)}`);
        });
        let main = el('div', 'row-main');
        main.append(el('span', 'row-title', nameOf(u)));
        li.append(pic, main, remove);
        ul.append(li);
    }
    $('contact-none').hidden = a.contacts.length > 0;
    let pick = $('contact-pick'), chosen = pick.value;
    pick.textContent = '';
    for(let o of accounts.filter(x => x.username !== a.username && !a.contacts.includes(x.username)).sort((x, y) => shown(x).localeCompare(shown(y))))
        pick.append(new Option(o.name ? `${o.name} (${o.username})` : o.username, o.username));
    if([...pick.options].some(o => o.value === chosen))
        pick.value = chosen;
    pick.disabled = $('contact-add').disabled = pick.options.length === 0;
}

$('contacts-form').onsubmit = e => {
    e.preventDefault();
    let u = $('contact-pick').value;
    if(u)
        act(() => api('PUT', `admin/contacts/${user()}/${encodeURIComponent(u)}`));
};

async function act(f) {
    try {
        await f();
    } catch(e) {
        toast(e.message);
    }
    await refresh();
}

const signInLink = async () => showLink(current, 'signin', await api('POST', `admin/sign-ins/${user()}`));

// The server makes a sign-in link only for an account with a password.
$('account-signin').onclick = $('added-signin').onclick = () => current.password ? act(signInLink) : askPassword(true);

// With a password: a plain link (no code), which opens 2gether with their username filled in.
$('account-invite').onclick = $('added-invite').onclick = () => act(async () => {
    let a = current;
    let invite = a.password ? null : await api('POST', `admin/invites/${encodeURIComponent(a.username)}`);
    showLink(a, a.password ? 'plain' : 'invite', invite);
});

$('account-reset').onclick = () => act(async () => {
    let a = current;
    if(!await confirmAction(t('{name} will be signed out on all their phones and choose a new password with the new link.', {name: shown(a)}), t('Make a new link')))
        return;
    let invite = await api('POST', `admin/invites/${encodeURIComponent(a.username)}`, {reset: true});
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
    let n = crypto.getRandomValues(new Uint32Array(5));
    return [n[0], n[1], n[2], n[3]].map(i => WORDS[i % WORDS.length]).join('-') + '-' + (10 + n[4] % 90);
}

/** password.js's eye: shows or hides the new password. */
function showNewPassword(on) {
    if(($('password-input').type === 'text') !== on)
        document.querySelector('#password-input + .eye').click();
}

let passwordForLink = false;

/** Asks for a password for the account; with `forLink`, saving it makes a sign-in link.
 *  new-password: the admin passes it on, and no password manager should fill in or save it as theirs. */
function askPassword(forLink) {
    let a = current;
    passwordForLink = forLink;
    let [title, save, text] = forLink ? ['Set a password first', 'Save and make the link',
        "A sign-in link needs an account with a password. {name} won't have to type it. Any link you sent them before stops working."] :
        a.password ? ['Change password', 'Save', "{name}'s phones stay signed in. A sign-in link made for them stops working."] :
        ['Set password', 'Save', '{name} can sign in with it. Their invite link stops working.'];
    $('password-title').textContent = t(title);
    $('password-save').textContent = t(save);
    $('password-text').textContent = t(text, {name: shown(a)});
    $('password-input').value = '';
    showNewPassword(false);
    $('password-error').textContent = '';
    $('password-dialog').showModal();
}

$('account-password').onclick = () => askPassword(false);

$('password-suggest').onclick = () => {
    $('password-input').value = suggestPassword();
    showNewPassword(true);
};

$('password-form').onsubmit = async e => {
    e.preventDefault();
    try {
        await api('PUT', `admin/passwords/${user()}`, {password: $('password-input').value});
        if(passwordForLink) {
            await signInLink();
        } else {
            $('password-dialog').close();
            toast(t('Password saved'));
        }
        await refresh();
    } catch(err) {
        $('password-error').textContent = err.message;
    }
};

$('account-rename').onclick = () => {
    $('rename-input').value = current.name;
    $('rename-error').textContent = '';
    $('rename-dialog').showModal();
};

$('rename-form').onsubmit = async e => {
    e.preventDefault();
    try {
        await api('PUT', `admin/names/${encodeURIComponent(current.username)}`, {name: $('rename-input').value});
        $('rename-dialog').close();
        $('account-dialog').close();
        await refresh();
    } catch(err) {
        $('rename-error').textContent = err.message;
    }
};

$('account-role').onclick = () => act(async () => {
    let a = current;
    if(!await confirmAction(a.admin ? t('{name} will no longer be able to manage accounts on this server.', {name: shown(a)}) :
        t('{name} will be able to manage every account on this server, including yours.', {name: shown(a)}),
        a.admin ? t('Remove admin role') : t('Make admin')))
        return;
    await api('PUT', `admin/roles/${encodeURIComponent(a.username)}`, {admin: !a.admin});
    $('account-dialog').close();
    toast(t(a.admin ? '{name} is no longer an admin' : '{name} is an admin now', {name: shown(a)}));
});

$('account-delete').onclick = () => act(async () => {
    let a = current;
    if(!await confirmAction(t("Delete {name}? Their contacts, call history and picture go too. This can't be undone.", {name: shown(a)}), t('Delete')))
        return;
    await api('DELETE', `admin/accounts/${encodeURIComponent(a.username)}`);
    $('account-dialog').close();
    toast(t('{name} was deleted', {name: shown(a)}));
});

/* ---------- start ---------- */

if(window.TwogetherNative)
    show('in-app'); // the Android app: the back office is for browsers only
else if(session)
    start();
else
    show('auth');
