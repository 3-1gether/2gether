// The back office: accounts and the calls going on, for administrators (accounts with the
// calls group's admin permission).  Browser only, English only.  API: docs/calls-api.md,
// "Back office".

'use strict';

const API = '/calls-api/v1/';
const SESSION_KEY = 'twogether-admin-session';
const LOCALE = 'en-GB';
const $ = id => document.getElementById(id);

/** Fills {placeholders}. */
const t = (s, vars) => vars ? s.replace(/\{(\w+)\}/g, (m, k) => k in vars ? String(vars[k]) : m) : s;
const digits = String;

let session = null, me = '', accounts = [], timer = null, toastTimer = null, current = null;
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
    if(body !== undefined)
        headers['Content-Type'] = 'application/json';
    let r = await fetch(API + path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)});
    let data = null;
    if(r.status !== 204) {
        try {
            data = await r.json();
        } catch(e) {
            data = null;
        }
    }
    if(!r.ok) {
        let message = (data && data.error) || `${r.status} ${r.statusText}`;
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

function status(a) {
    let parts = [];
    if(!a.password)
        parts.push(a.invite ? t('Invited, not joined yet') : t('Not joined; the invite has expired'));
    else if(a.online)
        parts.push(t('Online'));
    else
        parts.push(a.seen ? t('Seen {time}', {time: when(a.seen)}) : t('Never seen'));
    if(a.lastCall)
        parts.push(t('last call {when}', {when: when(Date.parse(a.lastCall))}));
    if(a.devices)
        parts.push(a.devices === 1 ? t('1 phone') : t('{n} phones', {n: digits(a.devices)}));
    return parts.join(' · ');
}

/** Most recent first: online now, else the latest of last seen and last call. */
const activity = a => a.online ? Infinity : Math.max(a.seen || 0, Date.parse(a.lastCall) || 0);

function rate(bps) {
    return bps >= 1e6 ? t('{n} Mbit/s', {n: (bps / 1e6).toLocaleString(LOCALE, {maximumFractionDigits: 1})})
        : t('{n} kbit/s', {n: Math.round(bps / 1000).toLocaleString(LOCALE)});
}

const percent = x => new Intl.NumberFormat(LOCALE, {style: 'percent', maximumFractionDigits: 1}).format(x);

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
    let h = 0;
    for(let c of label)
        h = (h * 31 + c.codePointAt(0)) % 360;
    e.style.setProperty('--h', h);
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
        sub.append(el('span', '', status(a)));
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
    let side = (s, text) => s && t(text, {rate: rate(s.bitrate), loss: percent(s.loss), jitter: digits(Math.round(s.jitter))})
        + (s.codecs && s.codecs.length ? ` (${s.codecs.map(c => ({opus: 'Opus', red: 'Opus + RED'})[c] || c).join(', ')})` : '');
    let parts = [side(p.up, 'sends {rate}, {loss} lost, jitter {jitter} ms'), side(p.down, 'gets {rate}, {loss} lost, jitter {jitter} ms')];
    let line = el('span', 'row-sub quality' + ([p.up, p.down].some(s => s && s.loss > 0.05) ? ' bad' : ''));
    line.append(el('span', '', `${p.username}: ${parts.filter(Boolean).join(' · ') || t('connecting')}`));
    return line;
}

function renderCalls(calls) {
    let ul = $('live');
    ul.textContent = '';
    $('live-empty').hidden = calls.length > 0;
    let name = u => shown(accounts.find(a => a.username === u) || {username: u});
    for(let c of calls) {
        let li = el('li', 'row live-call');
        li.dataset.call = c.id;
        let main = el('div', 'row-main');
        let added = (c.added || []).map(a => name(a.username) + (a.state === 'ringing' ? ' (ringing)' : ''));
        main.append(el('span', 'row-title', `${name(c.caller)} → ${name(c.callee)}` + (added.length ? ` + ${added.join(', ')}` : '')));
        let what = [t(c.video ? 'Video call' : 'Voice call'), c.answered ? elapsed(Date.now() - Date.parse(c.answered)) : t('Ringing…')];
        let sub = el('span', 'row-sub');
        sub.append(el('span', '', what.join(' · ')));
        main.append(sub, ...c.people.map(quality));
        li.append(main);
        ul.append(li);
    }
}

async function refresh() {
    try {
        let [list, calls] = await Promise.all([api('GET', 'admin/accounts'), api('GET', 'admin/calls')]);
        accounts = list;
        renderAccounts();
        renderCalls(calls);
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
    show('office');
    await refresh();
    clearInterval(timer);
    timer = setInterval(() => { if(!document.hidden) refresh(); }, 5000);
}

function signedOut(message) {
    if(session)
        fetch(API + 'logout', {method: 'POST', headers: {Authorization: `Bearer ${session}`}}).catch(() => {});
    saveSession(null);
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
        $('auth-error').textContent = err.message;
    }
};

$('signout').onclick = () => signedOut('');

/* ---------- actions ---------- */

for(let b of document.querySelectorAll('[data-close]'))
    b.onclick = () => b.closest('dialog').close();

function confirmAction(text, action) {
    return new Promise(resolve => {
        $('confirm-text').textContent = text;
        $('confirm-ok').textContent = action;
        $('confirm-ok').onclick = () => { $('confirm-dialog').close(); resolve(true); };
        $('confirm-dialog').onclose = () => resolve(false);
        $('confirm-dialog').showModal();
    });
}

function showLink(a, invite) {
    let url = `${location.origin}/invite/${encodeURIComponent(a.username)}?code=${encodeURIComponent(invite.code)}`;
    let date = new Date(invite.expires).toLocaleDateString(LOCALE, {day: 'numeric', month: 'short'});
    $('link-title').textContent = a.password ? t('New sign-in link') : t('Invite link');
    $('link-text').textContent = t('Send this link to {name}. It works once, until {date}.', {name: shown(a), date});
    $('link-url').value = url;
    $('link-copy').onclick = () => navigator.clipboard.writeText(url).then(() => toast(t('Copied')), () => $('link-url').select());
    $('link-share').hidden = !navigator.share;
    $('link-share').onclick = () => navigator.share({title: '2gether', text: t('Join me on 2gether'), url}).catch(() => {});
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
        let invite = await api('POST', 'admin/accounts', {username, name});
        $('add-dialog').close();
        await refresh();
        showLink({username, name, password: false}, invite);
    } catch(err) {
        $('add-error').textContent = err.message;
    }
};

function openAccount(username) {
    let a = accounts.find(x => x.username === username);
    if(!a)
        return;
    current = a;
    avatar($('account-avatar'), a);
    $('account-name').textContent = shown(a);
    $('account-status').textContent = (a.name ? a.username + ' · ' : '') + status(a);
    $('account-invite').textContent = a.password ? t('New sign-in link') : t('Invite link');
    $('account-role').textContent = a.admin ? t('Remove admin role') : t('Make admin');
    $('account-role').hidden = a.admin && a.username === me;
    $('account-delete').hidden = a.username === me;
    $('account-dialog').showModal();
}

async function act(f) {
    try {
        await f();
    } catch(e) {
        toast(e.message);
    }
    await refresh();
}

$('account-invite').onclick = () => act(async () => {
    let a = current;
    if(a.password && !await confirmAction(t('{name} will be signed out on all their phones and choose a new password with the new link.', {name: shown(a)}), t('Make a new link')))
        return;
    let invite = await api('POST', `admin/invites/${encodeURIComponent(a.username)}`, a.password ? {reset: true} : undefined);
    $('account-dialog').close();
    showLink(a, invite);
});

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
