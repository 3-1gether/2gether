// 2gether calls: one-to-one video and voice calls (docs/calls-api.md).
//
// Signs in to the calls API, keeps an event socket open (incoming calls, presence),
// and runs a call by joining its Galène group with the per-call token through
// protocol.js, publishing the camera/microphone and receiving the peer's.

'use strict';

const API = new URL('../calls-api/v1/', location.href).href;
const GALENE_WS = new URL('../ws', location.href).href.replace(/^http/, 'ws');
const SESSION_KEY = 'twogether-calls-session';
const USER_KEY = 'twogether-calls-user';
const NAME_KEY = 'twogether-calls-name';
const AVATAR_KEY = 'twogether-calls-avatar';
const SEEN_KEY = 'twogether-calls-seen';
const SIMPLE_KEY = 'twogether-calls-simple';
const VOICE_KEY = 'twogether-calls-voice';
const CLOCK_KEY = 'twogether-calls-clock';
translatePage();
const TITLE = document.title;

/* ---------- icons (Lucide, ISC licence) ---------- */

const ICONS = {
    'more-vertical': '<circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>',
    video: '<path d="m16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.87a.5.5 0 0 0-.75-.43L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
    'video-off': '<path d="M10.66 6H14a2 2 0 0 1 2 2v2.5l5.25-3.06a.5.5 0 0 1 .75.43v8.2"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/><path d="m2 2 20 20"/>',
    mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
    'mic-off': '<path d="m2 2 20 20"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><path d="M12 19v3"/>',
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
    'phone-off': '<path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><path d="M22 2 2 22"/>',
    'switch-camera': '<path d="M11 19H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/><path d="M13 5h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-5"/><circle cx="12" cy="12" r="3"/><path d="m18 22-3-3 3-3"/><path d="m6 2 3 3-3 3"/>',
    'arrow-in': '<path d="M17 7 7 17"/><path d="M17 17H7V7"/>',
    'arrow-out': '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
    'user-plus': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    'log-out': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    'chevron-right': '<path d="m9 18 6-6-6-6"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    contrast: '<circle cx="12" cy="12" r="10"/><path d="M12 18a6 6 0 0 0 0-12v12z"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
    image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    'layout-grid': '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
    'screen-share': '<path d="M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="m17 8 5-5"/><path d="M17 3h5v5"/>',
    'screen-share-off': '<path d="M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="m22 3-5 5"/><path d="m17 3 5 5"/>',
    'volume-2': '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>',
    bluetooth: '<path d="m7 7 10 10-5 5V2l5 5L7 17"/>',
    headphones: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
    'battery-low': '<rect width="16" height="10" x="2" y="7" rx="2" ry="2"/><path d="M22 11v2"/><path d="M6 11v2"/>',
    signal: '<path d="M2 20h.01"/><path d="M7 20v-4"/><path d="M12 20v-8"/>',
    'bell-ring': '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M22 8c0-2.3-.8-4.3-2-6"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/><path d="M4 2C2.8 3.7 2 5.7 2 8"/>',
    'bell-off': '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742"/><path d="m2 2 20 20"/><path d="M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05"/>',
    flashlight: '<path d="M18 6c0 2-2 2-2 4v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V10c0-2-2-2-2-4V2h12z"/><line x1="6" x2="18" y1="6" y2="6"/><line x1="12" x2="12" y1="12" y2="12"/>',
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
};

type IconName = keyof typeof ICONS;
const isIcon = (name: string | undefined): name is IconName => name !== undefined && name in ICONS;

function setIcon(svg: SVGElement, name: IconName) {
    svg.dataset.icon = name;
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name];
}

function icon(name: IconName) {
    let svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    setIcon(svg, name);
    return svg;
}

/* ---------- small helpers ---------- */

function load(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function save(key: string, value: string | null) {
    try {
        if(value === null)
            localStorage.removeItem(key);
        else
            localStorage.setItem(key, value);
    } catch(e) {
        console.warn(e);
    }
}

/** What to call a user: their name, or their username if they have none. */
function shown(name: string | undefined, username: string): string {
    return name || username;
}

/** Object URLs of pictures by "username:version"; fetched with the session, so not an <img src>. */
const pictures = new Map<string, Promise<string | null>>();

function picture(username: string, version: number): Promise<string | null> {
    let key = `${username}:${version}`;
    let url = pictures.get(key);
    if(!url) {
        url = fetch(`${API}avatars/${encodeURIComponent(username)}?v=${version}`, {headers: {Authorization: `Bearer ${session}`}})
            .then(r => r.ok ? r.blob() : Promise.reject(new Error(String(r.status))))
            .then(b => URL.createObjectURL(b), () => {
                pictures.delete(key); // try again next time
                return null;
            });
        pictures.set(key, url);
    }
    return url;
}

/** The user's picture if they have one (version > 0), over the initial of their label. */
function setAvatar(e: HTMLElement, label: string, username: string, version: number) {
    e.textContent = [...label][0] || '?';
    tint(e, label);
    let key = version ? `${username}:${version}` : '';
    e.dataset.picture = key;
    if(key)
        picture(username, version).then(url => {
            if(url && e.dataset.picture === key) {
                let img = el('img');
                img.alt = '';
                img.src = url;
                e.prepend(img);
            }
        });
}

function avatar(label: string, username: string, version: number, online?: boolean) {
    let a = el('span', 'avatar');
    a.setAttribute('aria-hidden', 'true');
    setAvatar(a, label, username, version);
    if(online !== undefined)
        a.append(el('span', 'dot' + (online ? ' online' : '')));
    return a;
}

function iconButton(name: IconName, label: string, onclick: () => void) {
    let b = el('button', 'icon-btn');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.append(icon(name));
    b.onclick = onclick;
    return b;
}

let toastTimer: number | undefined;
function hideToast() {
    clearTimeout(toastTimer);
    $('toast').hidden = true;
}
function toast(message: string) {
    let t = $('toast');
    // Into the open window, if any: behind it a message is dimmed, and a screen reader skips it.
    (openDialogs().at(-1) ?? document.body).append(t);
    t.textContent = message;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 4000);
}

function announce(message: string) {
    let a = $('announcer');
    a.textContent = '';
    setTimeout(() => { a.textContent = message; }, 50);
}

function duration(seconds: number) {
    seconds = Math.max(0, Math.round(seconds));
    let h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
    let mm = h ? String(m).padStart(2, '0') : String(m);
    return digits((h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0'));
}

/** How long a call took: "45 sec", "12 min", "1 hr 5 min" ("12:00" would look like a time), or
 *  'long': "1 hour and 5 minutes". */
function took(seconds: number, unitDisplay: 'short' | 'long' = 'short') {
    let locale = LANG === 'fa' ? 'fa-IR' : 'en', unit = (n: number, unit: string) => n.toLocaleString(locale, {style: 'unit', unit, unitDisplay});
    let s = Math.max(0, Math.round(seconds)), m = Math.round(s / 60), h = Math.floor(m / 60);
    if(s < 60)
        return unit(s, 'second');
    let parts = [h && unit(h, 'hour'), m % 60 && unit(m % 60, 'minute')].filter(x => x !== 0);
    return unitDisplay === 'long' ? new Intl.ListFormat(locale).format(parts) : parts.join(' ');
}

const DAY_MS = 86400000;
/** '12' or '24' hours, as chosen in the settings; until then as the language has it. */
type Hours = '12' | '24';
const LANGUAGE_CLOCK: Hours = new Intl.DateTimeFormat(LOCALE, {hour: 'numeric'}).resolvedOptions().hour12 ? '12' : '24';
const hoursOf = (choice: string | null): Hours => choice === '12' || choice === '24' ? choice : LANGUAGE_CLOCK;
let clockHours = hoursOf(load(CLOCK_KEY));
const clock = (d: Date, timeZone?: string, hours = clockHours) =>
    d.toLocaleTimeString(LOCALE, {hour: 'numeric', minute: '2-digit', timeZone, hourCycle: hours === '12' ? 'h12' : 'h23'});
const isToday = (d: Date) => d.toDateString() === new Date().toDateString();
const isYesterday = (d: Date) => d.toDateString() === new Date(Date.now() - DAY_MS).toDateString();

/** A day as a heading: "Today", "Yesterday", "Monday, 21 December". */
function dayText(d: Date) {
    if(isToday(d))
        return t('Today');
    if(isYesterday(d))
        return t('Yesterday');
    return d.toLocaleDateString(LOCALE, {weekday: 'long', day: 'numeric', month: 'long',
                                         year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric'});
}

/** "02:30 there": the time where someone is; '' if we don't know it. */
function timeThere(timeZone: string | undefined): string {
    try {
        return timeZone ? t('{time} there', {time: clock(new Date(), timeZone)}) : '';
    } catch { // a zone this browser doesn't know
        return '';
    }
}

/** Whether it's night where someone is, by the hours they chose (the same one twice: never). */
function nightThere({timezone, night}: {timezone?: string, night?: Night}) {
    if(!night || !timeThere(timezone))
        return false;
    let hour = Number(new Date().toLocaleString('en', {timeZone: timezone, hour: 'numeric', hourCycle: 'h23'}));
    return night.from <= night.to ? hour >= night.from && hour < night.to : hour >= night.from || hour < night.to;
}

/** Whose time each "02:30 there" on the page shows. */
const thereOf = new WeakMap<HTMLElement, Contact>();

/** The time there, with a moon at night. */
function fillThere(e: HTMLElement) {
    let contact = thereOf.get(e);
    if(contact)
        e.replaceChildren(...(nightThere(contact) ? [icon('moon')] : []), timeThere(contact.timezone));
}

function thereLabel(contact: Contact) {
    let e = el('span', 'there');
    thereOf.set(e, contact);
    fillThere(e);
    return e;
}
setInterval(() => findAll(document, '.there', HTMLElement).forEach(fillThere), 10000);

/** The Android or iOS app's bridge (window.TwogetherNative), when running in one. */
function native<F extends keyof TwogetherNative>(fn: F, ...args: Parameters<NonNullable<TwogetherNative[F]>>) {
    let n = window.TwogetherNative, f = n?.[fn];
    if(typeof f !== 'function')
        return;
    try {
        Reflect.apply(f, n, args);
    } catch(e) {
        console.warn(`TwogetherNative.${fn}:`, e);
    }
}

/* ---------- what the server and the app send (docs/calls-api.md) ---------- */

interface Person {
    username: string;
    name: string;
    avatar: number;
}

const readPerson = (x: unknown): Person => {
    let o = asRecord(x);
    return {username: asText(o.username), name: optText(o.name), avatar: maybe(o.avatar, asNumber) ?? 0};
};

const readSignedIn = (x: unknown) => ({...readPerson(x), session: asText(asRecord(x).session)});

const readMe = (x: unknown) => {
    let o = asRecord(x);
    return {...readPerson(x), settings: maybe(o.settings, readSettings), server: optText(o.server), commit: optText(o.commit)};
};

const readConfig = (x: unknown) => {
    let o = asRecord(x);
    return {registration: !!o.registration, push: !!o.push};
};

interface Contact extends Person {
    online: boolean;
    seen: number;
    joined?: boolean;
    timezone?: string;
    night?: Night;
}

const readContact = (x: unknown): Contact => {
    let o = asRecord(x);
    return {
        ...readPerson(x), online: !!o.online, seen: maybe(o.seen, asNumber) ?? 0,
        joined: maybe(o.joined, asFlag),
        timezone: maybe(o.timezone, asText), night: maybe(o.night, readNight),
    };
};

interface Member extends Person {
    state: string;
}

const readMember = (x: unknown): Member => ({...readPerson(x), state: asText(asRecord(x).state)});

interface IncomingCall {
    id: string;
    from: string;
    name: string;
    avatar: number;
    video: boolean;
    with?: Person[];
}

const readIncoming = (x: unknown): IncomingCall => {
    let o = asRecord(x);
    return {
        id: asText(o.id), from: asText(o.from), name: optText(o.name), avatar: maybe(o.avatar, asNumber) ?? 0,
        video: !!o.video, with: maybe(o.with, l => asList(l, readPerson)),
    };
};

interface HistoryEntry {
    id: string;
    peer: string;
    name: string;
    avatar: number;
    direction: 'in' | 'out';
    video: boolean;
    started: string;
    answered: string | null;
    ended: string | null;
    status: string;
    with?: Person[];
}

const readHistory = (x: unknown): HistoryEntry[] => asList(x, y => {
    let o = asRecord(y);
    return {
        id: asText(o.id), peer: asText(o.peer), name: optText(o.name), avatar: maybe(o.avatar, asNumber) ?? 0,
        direction: o.direction === 'in' ? 'in' : 'out', video: !!o.video, started: asText(o.started),
        answered: maybe(o.answered, asText) ?? null, ended: maybe(o.ended, asText) ?? null,
        status: asText(o.status), with: maybe(o.with, l => asList(l, readPerson)),
    };
});

/** How a phone rings: 'blocked', 'silent', 'vibrate', 'sound' (at a volume in percent), 'open' or 'loud'. */
interface Ringer {
    ringer: string;
    volume?: number;
    dnd?: boolean;
}

const readRinger = (x: unknown): Ringer => {
    let o = asRecord(x);
    return {ringer: asText(o.ringer), volume: maybe(o.volume, asNumber), dnd: maybe(o.dnd, asFlag)};
};

/** The call's group and the token that lets us in. */
const readTicket = (x: unknown) => {
    let o = asRecord(x);
    return {id: asText(o.id), group: asText(o.group), token: asText(o.token)};
};

type ServerEvent =
    | {type: 'incoming', id?: undefined, call: IncomingCall}
    | {type: 'ringer', id: string, ringer: Ringer}
    | {type: 'members', id: string, members: Member[]}
    | {type: 'accepted' | 'answered-elsewhere' | 'declined' | 'cancelled' | 'missed' | 'ended', id: string}
    | {type: 'presence', id?: undefined, username: string, online: boolean, seen: number}
    | {type: 'profile', id?: undefined, username: string, name: string, avatar: number}
    | {type: 'settings', id?: undefined, settings: Settings}
    | {type: 'server', id?: undefined, name: string}
    | {type: 'contacts', id?: undefined};

/** An event of the server; null for one that only a newer page knows. */
function readEvent(x: unknown): ServerEvent | null {
    let o = asRecord(x);
    switch(o.type) {
    case 'incoming': return {type: o.type, call: readIncoming(o.call)};
    case 'ringer': return {type: o.type, id: asText(o.id), ringer: readRinger(o.ringer)};
    case 'members': return {type: o.type, id: asText(o.id), members: asList(o.members, readMember)};
    case 'accepted':
    case 'answered-elsewhere':
    case 'declined':
    case 'cancelled':
    case 'missed':
    case 'ended': return {type: o.type, id: asText(o.id)};
    case 'presence': return {type: o.type, username: asText(o.username), online: asFlag(o.online), seen: maybe(o.seen, asNumber) ?? 0};
    case 'profile': return {type: o.type, ...readPerson(x)};
    case 'settings': return {type: o.type, settings: readSettings(o.settings)};
    case 'server': return {type: o.type, name: optText(o.name)};
    case 'contacts': return {type: o.type};
    default: return null;
    }
}

/* ---------- the API ---------- */

let session = load(SESSION_KEY);
let resumed = false; // signed in already when this page opened, not anew
let me = load(USER_KEY) || '';
let myName = load(NAME_KEY) || '';
let myAvatar = Number(load(AVATAR_KEY)) || 0;
let config = {registration: false, push: false};

async function api(method: string, path: string, body?: unknown): Promise<unknown> {
    let headers: Record<string, string> = {};
    if(session)
        headers.Authorization = `Bearer ${session}`;
    if(body !== undefined)
        headers['Content-Type'] = body instanceof Blob ? body.type : 'application/json';
    let r: Response;
    try {
        r = await fetch(API + path, {
            method, headers, body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
        });
    } catch {
        throw new ApiError(0, t("Couldn't reach the server. Check your internet connection and try again."));
    }
    let data: unknown = null;
    if(r.status !== 204) {
        try {
            data = await r.json();
        } catch {
            data = null;
        }
    }
    if(!r.ok) {
        if(r.status === 401 && session && path !== 'login' && path !== 'register')
            signedOut(t('You have been signed out. Please sign in again.'));
        // A proxy's 502 or 503 (the server is down) has no JSON.
        throw new ApiError(r.status, translate((isRecord(data) && optText(data.error)) ||
            (r.status >= 500 ? "The server isn't working right now. Try again later, or tell the person who runs it." : `${r.status} ${r.statusText}`)));
    }
    return data;
}

/* ---------- signing in ---------- */

let registering = false;

function showScreen(name: 'auth' | 'home' | 'settings' | '') {
    hideAgain();
    stopCheck(); // also when the session ends: the camera and microphone never stay on behind
    $('auth').hidden = name !== 'auth';
    $('home').hidden = name !== 'home';
    $('settings').hidden = name !== 'settings';
}

/** An invite code for an account without a password ({user, code}): the form chooses it. With
 * `direct`, a sign-in link's code: no password at all. */
let claiming: {user: string, code: string, direct: boolean} | null = null;

/** Whether the form asks for a password. */
function askPassword(on: boolean) {
    let input = $input('auth-password'), field = input.closest('.field');
    input.required = on;
    if(field instanceof HTMLElement)
        field.hidden = !on;
}

function setRegistering(r: boolean) {
    registering = r && config.registration;
    claiming = null;
    $input('auth-username').readOnly = false;
    $('auth-title').textContent = t(registering ? 'Create an account' : 'Sign in');
    $('auth-submit').textContent = t(registering ? 'Create account' : 'Sign in');
    $input('auth-password').autocomplete = registering ? 'new-password' : 'current-password';
    askPassword(true);
    $('auth-hint').hidden = !registering;
    $('auth-switch').hidden = !config.registration;
    $('auth-help').hidden = config.registration;
    $('auth-switch-text').textContent = t(registering ? 'Already have an account?' : 'New here?');
    $('auth-toggle').textContent = t(registering ? 'Sign in' : 'Create an account');
    $('auth-error').textContent = '';
}

function setClaiming(user: string, code: string, direct = false) {
    setRegistering(false);
    claiming = {user, code, direct};
    if(direct) {
        $input('auth-username').value = user;
        $input('auth-username').readOnly = true;
        askPassword(false);
        $('auth-switch').hidden = true;
        return;
    }
    $('auth-title').textContent = t('Choose your password');
    $('auth-submit').textContent = t('Set password and sign in');
    $input('auth-username').value = user;
    $input('auth-username').readOnly = true;
    $input('auth-password').autocomplete = 'new-password';
    $('auth-hint').hidden = false;
    $('auth-switch').hidden = true;
    $('auth-help').hidden = true;
}

$('auth-toggle').onclick = () => {
    setRegistering(!registering);
    $input('auth-username').focus();
};

$('auth-form').onsubmit = e => {
    e.preventDefault();
    askNotificationPermission();
    unlockAudio();
    signIn();
};

/** Signs in with what the form says, or with the code of the link that filled it in (`claiming`). */
async function signIn() {
    let username = $input('auth-username').value.trim();
    let password = $input('auth-password').value;
    $button('auth-submit').disabled = true;
    $('auth-error').textContent = '';
    try {
        let r = readSignedIn(!claiming ? await api('POST', registering ? 'register' : 'login', {username, password}) :
            claiming.direct ? await api('POST', 'sign-in', {username, code: claiming.code}) :
            await api('POST', 'claim', {username, code: claiming.code, password}));
        $input('auth-password').value = '';
        if(claiming)
            setRegistering(false);
        signedIn(r.session, r.username, r.name, r.avatar);
    } catch(err) {
        if(claiming && statusOf(err) === 410) {
            let direct = claiming.direct;
            setRegistering(false); // back to signing in, in case they already chose one
            $('auth-error').textContent = direct ?
                t('This sign-in link has expired or was already used. Sign in with your password, or ask for a new link.') :
                t('This invite link has expired or was already used. Sign in, or ask for a new link.');
            return;
        }
        // Also what an account waiting after wrong passwords gets: answered alike, it tells no one which names exist.
        $('auth-error').textContent = statusOf(err) === 401 ? t('Wrong username or password. After five wrong tries, wait a few minutes.') : messageOf(err);
    } finally {
        $button('auth-submit').disabled = false;
    }
}

function signedIn(s: string, username: string, name: string, avatar: number) {
    resumed = s === session;
    session = s;
    me = username;
    save(SESSION_KEY, s);
    save(USER_KEY, username);
    setMyProfile(name, avatar);
    showScreen('home');
    native('registerPush', location.origin, s);
    openEvents();
    refreshContacts();
    refreshHistory();
    runPendingLink();
}

function signedOut(message = '') {
    if(!session)
        return;
    native('unregisterPush');
    session = null;
    save(SESSION_KEY, null);
    save(USER_KEY, null);
    save(NAME_KEY, null);
    save(AVATAR_KEY, null);
    pictures.clear();
    closeEvents();
    if(current)
        endCall();
    for(let id of [...incoming.keys()])
        dismissIncoming(id);
    contacts = [];
    contactsLoaded = false;
    historyEntries = [];
    setVoiceTaps(false);
    setSimple(false); // the account's: the next one brings its own
    renderHistory();
    showScreen('auth');
    setRegistering(false);
    $('auth-error').textContent = message;
    $input('auth-username').focus();
}

$('signout').onclick = async () => {
    if(!await confirmDialog(t('Sign out?'), t('To use 2gether here again, you need your password or a new sign-in link.'), t('Sign out')))
        return;
    let s = session;
    signedOut();
    fetch(API + 'logout', {method: 'POST', headers: {Authorization: `Bearer ${s}`}, signal: AbortSignal.timeout(5000)})
        .catch(() => {})
        // The app shows its server picker now, and only now.
        .finally(() => native('signedOut'));
};

$('password-button').onclick = () => {
    $('password-error').textContent = '';
    $form('password-form').reset();
    openDialog($dialog('password-dialog'));
};


$('password-form').onsubmit = async e => {
    e.preventDefault();
    try {
        await api('POST', 'password', {old: $input('old-password').value, new: $input('new-password').value});
        $dialog('password-dialog').close();
        toast(t('Your password was changed.'));
    } catch(err) {
        // The server says only this, also while the account waits after wrong ones (as at sign-in).
        $('password-error').textContent = messageOf(err) === t('wrong password') ?
            t('Wrong password. After five wrong tries, wait a few minutes.') : messageOf(err);
    }
};

function setMyProfile(name: string, avatar: number) {
    myName = name;
    myAvatar = avatar;
    save(NAME_KEY, name || null);
    save(AVATAR_KEY, avatar ? String(avatar) : null);
    $('settings-name').textContent = shown(name, me);
    $('settings-username').textContent = me;
    setAvatar($('settings-avatar'), shown(name, me), me, avatar);
    setAvatar($('me-avatar'), shown(name, me), me, avatar);
    setAvatar($('self-icon'), shown(name, me), me, avatar);
    setAvatar($('profile-avatar'), shown(name, me), me, avatar);
    $('name-button').setAttribute('aria-label', t('Your profile: {name}. Change your name or photo', {name: shown(name, me)}));
    $('photo-remove').hidden = !avatar;
}

$('photo-choose').onclick = () => $input('photo-input').click();

$input('photo-input').onchange = async () => {
    let file = $input('photo-input').files?.[0];
    $input('photo-input').value = '';
    if(!file)
        return;
    try {
        let photo = await choosePhoto(file);
        if(!photo)
            return;
        let r = asRecord(await api('PUT', 'avatar', photo));
        setMyProfile(myName, asNumber(r.avatar));
        toast(t('Your photo was changed.'));
    } catch(err) {
        toast(err instanceof ApiError ? messageOf(err) : t("Couldn't read that picture."));
    }
};

$('photo-remove').onclick = async () => {
    if(!await confirmDialog(t('Remove your photo?'), t('People see your initial instead.'), t('Remove')))
        return;
    try {
        await api('DELETE', 'avatar');
        setMyProfile(myName, 0);
        toast(t('Your photo was removed.'));
    } catch(err) {
        toast(messageOf(err));
    }
};

/* ---------- settings ---------- */

// Faint at the bottom of Settings, before the links: the app's version (1.9.2+), and the commit these pages are from.
try {
    $('app-version').textContent = ['2gether', window.TwogetherNative?.appVersion?.(), window.COMMIT].filter(Boolean).join(' ');
} catch(e) {
    console.warn('TwogetherNative.appVersion:', e);
}

// A history entry, so that the back button (the phone's too) closes the settings.
function openSettings() {
    history.pushState({settings: true}, '', '#settings');
    showScreen('settings');
    $('settings-back').focus();
}

// In simple mode only a touch held on the button opens them, so a stray touch changes nothing.
let settingsHold: number | undefined, settingsHeld = false;
function settingsHoldDone() {
    clearTimeout(settingsHold);
    if(!settingsHeld) {
        settingsHeld = true;
        openSettings();
    }
}
$('settings-button').onpointerdown = () => {
    settingsHeld = false;
    if(simple)
        settingsHold = setTimeout(settingsHoldDone, 700);
};
$('settings-button').onpointerup = $('settings-button').onpointerleave = $('settings-button').onpointercancel =
    () => clearTimeout(settingsHold);
// Android's own touch and hold, which comes even if the browser took the touch over meanwhile.
$('settings-button').oncontextmenu = e => {
    if(!simple)
        return;
    e.preventDefault();
    settingsHoldDone();
};
$('settings-button').onclick = e => {
    // A hold may end without a click (Android's touch and hold), so the flag can be stale here.
    let held = settingsHeld;
    settingsHeld = false;
    if(!simple || e.detail === 0) // the keyboard always opens them
        openSettings();
    else if(!held)
        toast(t('Touch and hold to open the settings.'));
};
$('settings-back').onclick = () => history.back();
window.addEventListener('popstate', () => {
    if(!$('settings').hidden) {
        showScreen('home');
        $('settings-button').focus();
    }
});

/* Sound and camera check: see yourself, hear yourself, hear the ringtone. Nothing leaves the device. */

/** The check while its dialog is open. */
interface MediaCheck {
    stream?: MediaStream;
    voice?: MediaStream;
    audio?: AudioContext;
    recorder?: MediaRecorder;
    meter?: number;
    recordTimer?: number;
    ringing?: number;
}
let check: MediaCheck | null = null;
const RECORD_MS = 4000;
const CHECK_RING_MS = 9000;

/** The camera and the microphone, or the one there is, and what's wrong with the other. */
async function checkMedia(): Promise<{stream: MediaStream, errors: {audio?: Error, video?: Error}}> {
    let errors: {audio?: Error, video?: Error} = {}, tracks: MediaStreamTrack[] = [];
    if(!navigator.mediaDevices)
        return {stream: new MediaStream(), errors: {audio: new Error(t('Calls need a secure (https) connection to use the microphone.'))}};
    try {
        return {stream: await navigator.mediaDevices.getUserMedia({audio: true, video: {facingMode: 'user'}}), errors};
    } catch {
        // One of them is missing or refused: ask for each, to say which.
    }
    for(let kind of ['audio', 'video'] as const) {
        try {
            tracks.push(...(await navigator.mediaDevices.getUserMedia(kind === 'audio' ? {audio: true} : {video: true})).getTracks());
        } catch(e) {
            errors[kind] = new Error(t(kind === 'audio' ? "Couldn't use the microphone: {error}" : "Couldn't use the camera: {error}", {error: messageOf(e)}));
        }
    }
    return {stream: new MediaStream(tracks), errors};
}

$('check-button').onclick = async () => {
    let c: MediaCheck = {};
    check = c;
    for(let id of ['check-video', 'check-camera-error', 'check-mic', 'check-ring-text'])
        $(id).hidden = true;
    $('check-mic-text').textContent = '';
    $button('check-record').disabled = true;
    $('check-record').textContent = t('Record and listen');
    $('check-ring').textContent = t('Play the ringtone');
    openDialog($dialog('check-dialog'));
    let {stream, errors} = await checkMedia();
    if(check !== c) { // closed meanwhile
        stopStream(stream);
        return;
    }
    c.stream = stream;
    $video('check-video').hidden = !stream.getVideoTracks().length;
    $video('check-video').srcObject = new MediaStream(stream.getVideoTracks()); // as showSelf
    $('check-camera-error').hidden = !errors.video;
    $('check-camera-error').textContent = errors.video ? errors.video.message : '';
    let voice = stream.getAudioTracks();
    $('check-mic').hidden = !voice.length;
    $('check-mic-text').textContent = errors.audio ? errors.audio.message : t('Say something: the bar moves when your microphone hears you.');
    if(!voice.length)
        return;
    c.voice = new MediaStream(voice);
    let audio = c.audio = new AudioContext();
    audio.resume().catch(() => {});
    $button('check-record').disabled = typeof MediaRecorder !== 'function';
    let hears = audio.createAnalyser(), wave = new Float32Array(hears.fftSize), heard = 0;
    audio.createMediaStreamSource(c.voice).connect(hears);
    c.meter = setInterval(() => {
        hears.getFloatTimeDomainData(wave);
        let level = Math.min(1, 5 * Math.sqrt(wave.reduce((sum, x) => sum + x * x, 0) / wave.length));
        $('check-level').style.transform = `scaleX(${level.toFixed(2)})`;
        if(level > .15 && ++heard === 5)
            $('check-mic-text').textContent = t('Your microphone works.');
    }, 60);
};

/** Turns everything of the check off, and closes it: also when a call comes or starts. */
function stopCheck() {
    let c = check;
    if(!c)
        return;
    check = null;
    clearInterval(c.meter);
    clearTimeout(c.recordTimer);
    if(c.recorder && c.recorder.state !== 'inactive')
        c.recorder.stop();
    stopCheckRing(c);
    stopStream(c.stream);
    c.audio?.close().catch(() => {});
    $video('check-video').srcObject = null;
    $dialog('check-dialog').close();
}
$dialog('check-dialog').addEventListener('close', stopCheck);
// Another app in front. Not while Android asks for the camera and microphone.
document.addEventListener('visibilitychange', () => document.hidden && check?.stream && stopCheck());

$('check-record').onclick = () => {
    let c = check, button = $button('check-record'), parts: Blob[] = [], recorder: MediaRecorder;
    let voice = c?.voice, audio = c?.audio;
    if(!c || !voice || !audio)
        return;
    let done = () => {
        if(check === c) {
            button.disabled = false;
            button.textContent = t('Record and listen');
        }
    };
    let failed = (e: unknown) => {
        console.warn(e);
        if(check === c)
            toast(t("Couldn't play your recording."));
        done();
    };
    stopCheckRing(c); // it would be recorded too
    try {
        recorder = c.recorder = new MediaRecorder(voice);
        recorder.ondataavailable = e => parts.push(e.data);
        recorder.onstop = async () => {
            if(check !== c)
                return;
            button.textContent = t('Playing…');
            try {
                let sound = audio.createBufferSource();
                sound.buffer = await audio.decodeAudioData(await new Blob(parts).arrayBuffer());
                sound.connect(audio.destination);
                sound.onended = done;
                sound.start();
            } catch(e) {
                failed(e);
            }
        };
        recorder.start();
    } catch(e) {
        failed(e);
        return;
    }
    button.disabled = true;
    button.textContent = t('Recording: say something…');
    c.recordTimer = setTimeout(() => recorder.stop(), RECORD_MS);
};

function stopCheckRing(c: MediaCheck) {
    if(!c.ringing)
        return;
    clearTimeout(c.ringing);
    c.ringing = undefined;
    stopTone();
    $('check-ring').textContent = t('Play the ringtone');
}

$('check-ring').onclick = () => {
    let c = check;
    if(!c)
        return;
    if(c.ringing) {
        stopCheckRing(c);
        return;
    }
    // As for a call: the phone's own ringtone in the Android app, with your name if it says names.
    let r = ringPhone('check', {name: myName, from: me});
    if(!r)
        tone('ring');
    c.ringing = setTimeout(() => stopCheckRing(c), CHECK_RING_MS);
    $('check-ring').textContent = t('Stop');
    let says: Phrase = !r ? 'This is how a call sounds here.' :
        r.dnd ? 'Do Not Disturb is on: calls may make no sound.' :
        r.ringer === 'vibrate' ? 'Your phone is on vibrate: calls make no sound.' :
        r.ringer === 'silent' ? 'Your phone is on silent: calls make no sound.' :
        r.volume == null ? 'This is how your phone rings. If you hear nothing, check silent mode, Focus and the ringer volume.' : // an iPhone, which doesn't tell
        r.volume < 30 ? 'Your phone rings quietly (volume {n}%). Turn the ring volume up.' :
        'Your phone rings at volume {n}%.';
    $('check-ring-text').hidden = false;
    $('check-ring-text').textContent = t(says, {n: digits(r?.volume ?? 0)});
};

/** Changes the account's settings, which the back office shows and can change too; false if it couldn't. */
async function saveSettings(change: Partial<Settings>) {
    try {
        await api('PUT', 'settings', change);
        return true;
    } catch(err) {
        toast(messageOf(err));
        return false;
    }
}

/* Switches only the Android app has, by the setting's name: the phone keeps them too, as it rings without the page. */
const phoneSwitches: {say?: (on: boolean) => void, flash?: (on: boolean) => void} = {};

function phoneSwitch(name: 'say' | 'flash', on: boolean, setter: 'setSayCaller' | 'setRingFlash') {
    let toggle = $input(`${name}-toggle`);
    let set = (on: boolean) => {
        toggle.checked = on;
        native(setter, on);
    };
    phoneSwitches[name] = set;
    toggle.checked = on;
    toggle.onchange = async () => {
        let on = toggle.checked;
        if(await saveSettings(name === 'say' ? {say: on} : {flash: on}))
            set(on);
        else
            toggle.checked = !on;
    };
    $(`${name}-row`).hidden = false;
}

/* Say who is calling (the Android app, 1.9.9+). */
try {
    let n = window.TwogetherNative;
    if(typeof n?.setSayCaller === 'function')
        phoneSwitch('say', !!n.saysCaller?.(), 'setSayCaller');
} catch(e) {
    console.warn('TwogetherNative.saysCaller:', e);
}

/* Blink while it rings (the Android app, 1.9.10+): "on", "off", or "" on a phone without a light. */
try {
    let blinks = window.TwogetherNative?.ringFlash?.();
    if(blinks)
        phoneSwitch('flash', blinks === 'on', 'setRingFlash');
    if(typeof window.TwogetherNative?.setNight === 'function')
        $('flash-hint').textContent = t('The camera light blinks when someone calls, on silent too, but not at night');
} catch(e) {
    console.warn('TwogetherNative.ringFlash:', e);
}

/* Theme and language: a row with the current choice; tapping it opens a menu of the options. */
const THEMES = {system: 'System', light: 'Light', dark: 'Dark'} as const;
const LANGS = {system: 'System', en: 'English', fa: 'فارسی'};
const CLOCKS = {'12': '12 hours', '24': '24 hours'} as const;

function showChoices() {
    $('theme-value').textContent = t(THEMES[twogetherTheme.chosen()]);
    let l = langChoice();
    $('lang-value').textContent = l === 'system' ? t('System') : LANGS[l];
    $('lang-value').lang = l === 'system' ? '' : l;
    $('clock-value').textContent = t(CLOCKS[clockHours]);
}
showChoices();

for(let [button, dialog, chosen] of [['theme-button', 'theme-dialog', twogetherTheme.chosen], ['lang-button', 'lang-dialog', langChoice],
                                     ['clock-button', 'clock-dialog', () => clockHours]] as const) {
    $(button).onclick = () => {
        // Tick the stored choice: a page restored from history (the app does that when a new
        // language restarts its screen) brings its old radios back.
        for(let radio of findAll($(dialog), 'input', HTMLInputElement))
            radio.checked = radio.value === chosen();
        openDialog($dialog(dialog));
    };
}

function setTheme(theme: string) {
    if(theme === twogetherTheme.chosen())
        return;
    twogetherTheme.set(theme);
    native('setTheme', theme);
    showChoices();
}

for(let radio of findAll(document, 'input[name=theme]', HTMLInputElement)) {
    radio.onchange = async () => {
        $dialog('theme-dialog').close();
        if(await saveSettings({theme: radio.value}))
            setTheme(radio.value);
    };
}

/** '12', '24', or anything else for what's usual in the language. */
function setClock(choice: string) {
    let hours = hoursOf(choice);
    save(CLOCK_KEY, hours === choice ? choice : null);
    if(hours === clockHours)
        return;
    clockHours = hours;
    showChoices();
    setNight(myNight);
    renderContacts();
    renderHistory();
}

for(let radio of findAll(document, 'input[name=clock]', HTMLInputElement)) {
    radio.nextElementSibling?.append(` (${clock(new Date(2000, 0, 1, 14, 30), undefined, hoursOf(radio.value))})`);
    radio.onchange = async () => {
        $dialog('clock-dialog').close();
        if(await saveSettings({clock: radio.value}))
            setClock(radio.value);
    };
}

for(let radio of findAll(document, 'input[name=lang]', HTMLInputElement)) {
    radio.onchange = async () => {
        try {
            await api('PUT', 'settings', {lang: radio.value}); // the back office shows it, and can change it
        } catch(err) {
            $dialog('lang-dialog').close();
            toast(messageOf(err));
            return;
        }
        setLanguage(radio.value);
    };
}

/** Restarts the page in [lang] ('system', 'en' or 'fa'), unless it can't be kept. */
function setLanguage(lang: string) {
    save(LANG_KEY, lang === 'system' ? null : lang);
    if(langChoice() !== lang)
        return; // private mode: it would come back as it was
    native('setLanguage', lang);
    location.reload();
}

/* Simple mode: big photos of the contacts, in the order they were added; one tap, a video call
   (or a voice call, as chosen). No Recent, no adding; the settings open only when held. */
let simple = load(SIMPLE_KEY) === '1';
let voiceTaps = load(VOICE_KEY) === '1';

function setSimple(on: boolean) {
    simple = on;
    save(SIMPLE_KEY, on ? '1' : null);
    native('setSimple', on); // for calls over the lock screen
    $('home').classList.toggle('simple', on);
    $input('simple-toggle').checked = on;
    $('tap-button').hidden = !on;
    $('settings-button').setAttribute('aria-label', t(on ? 'Settings (touch and hold)' : 'Settings'));
    $('settings-button').title = $('settings-button').getAttribute('aria-label') ?? '';
    if(on) {
        selectTab('contacts');
        $dialog('contact-dialog').close(); // no cards here, so no removing: the back office can switch while one is open
    }
    renderContacts();
}

$input('simple-toggle').onchange = async () => {
    let on = $input('simple-toggle').checked;
    try {
        await api('PUT', 'settings', {simple: on});
        setSimple(on);
    } catch(err) {
        $input('simple-toggle').checked = simple;
        toast(messageOf(err));
    }
};

function setVoiceTaps(on: boolean) {
    voiceTaps = on;
    save(VOICE_KEY, on ? '1' : null);
    $('tap-value').textContent = t(on ? 'Voice call' : 'Video call');
    if(simple)
        renderContacts();
}

$('tap-button').onclick = () => {
    for(let radio of findAll($dialog('tap-dialog'), 'input', HTMLInputElement))
        radio.checked = radio.value === (voiceTaps ? 'voice' : 'video');
    openDialog($dialog('tap-dialog'));
};
for(let radio of findAll(document, 'input[name=tap]', HTMLInputElement)) {
    radio.onchange = async () => {
        $dialog('tap-dialog').close();
        try {
            await api('PUT', 'settings', {voice: radio.value === 'voice'});
            setVoiceTaps(radio.value === 'voice');
        } catch(err) {
            toast(messageOf(err));
        }
    };
}

/* Their night, in whole hours: contacts see a moon then, and are asked before they call. */
let myNight = {from: 22, to: 7}; // until the server says
const hourText = (hour: number) => clock(new Date(2000, 0, 1, hour));

function setNight(night: Night) {
    myNight = night;
    native('setNight', night.from, night.to); // the camera light doesn't blink then
    $('night-value').textContent = night.from === night.to ? t('Off') : `${hourText(night.from)} – ${hourText(night.to)}`;
}

const chosenNight = (): Night => ({from: Number($select('night-from').value), to: Number($select('night-to').value)});

/** How long the chosen night is: "10 AM to 9 AM" is easily a slip. */
function showNightLength() {
    let {from, to} = chosenNight(), time = took((to - from + 24) % 24 * 3600, 'long');
    $('night-length').textContent = from === to ? t('No night') : from < to ? time : t('{time}, until the next day', {time});
}
$select('night-from').onchange = $select('night-to').onchange = showNightLength;

$('night-button').onclick = () => {
    for(let end of ['from', 'to'] as const)
        $select('night-' + end).replaceChildren(...Array.from({length: 24}, (_, hour) => new Option(hourText(hour), String(hour), false, hour === myNight[end])));
    showNightLength();
    openDialog($dialog('night-dialog'));
};
$('night-form').onsubmit = async e => {
    e.preventDefault();
    $dialog('night-dialog').close();
    let night = chosenNight();
    if(await saveSettings({night}))
        setNight(night);
};

/** The account's settings, which the back office can change too: from GET me and the event socket. */
function applySettings(s: Settings | undefined) {
    if(!s)
        return;
    if(s.voice !== voiceTaps)
        setVoiceTaps(s.voice);
    if(s.simple !== simple)
        setSimple(s.simple);
    setNight(s.night);
    setClock(s.clock);
    // Before 2026-12-28 each device kept these. The account takes over what someone still signed in had
    // chosen here; whoever signs in anew starts without the last person's choices.
    let kept: Partial<Settings> = {};
    if(!s.theme && resumed && twogetherTheme.chosen() !== 'system')
        kept.theme = twogetherTheme.chosen();
    else
        setTheme(s.theme || 'system');
    for(let name of ['say', 'flash'] as const) {
        let set = phoneSwitches[name];
        if(!set)
            continue;
        let on = $input(`${name}-toggle`).checked;
        if(s[name] === null && resumed && on)
            kept[name] = true;
        else if(!!s[name] !== on)
            set(!!s[name]);
    }
    if(Object.keys(kept).length)
        api('PUT', 'settings', kept).catch(() => {}); // or the next time it connects
    // Empty: never chosen for the account, each device keeps its own. Not during a call:
    // the next start or reconnection brings it.
    if(s.lang && s.lang !== langChoice() && !current && !incoming.size)
        setLanguage(s.lang);
}

$('name-button').onclick = () => {
    $('name-error').textContent = '';
    $input('name-input').value = myName;
    $('name-hint').textContent = t('Your contacts see this name. They find you by your username, {username}.', {username: me});
    openDialog($dialog('name-dialog'));
};


$('name-form').onsubmit = async e => {
    e.preventDefault();
    let name = $input('name-input').value.trim();
    try {
        await api('PUT', 'name', {name});
        setMyProfile(name, myAvatar);
        $dialog('name-dialog').close();
        toast(t(name ? 'Your name was changed.' : 'Your contacts now see your username.'));
    } catch(err) {
        $('name-error').textContent = messageOf(err);
    }
};

/* ---------- the event socket ---------- */

let events: WebSocket | null = null;
let eventsDelay = 1000;
let eventsTimer: number | undefined;

function openEvents() {
    closeEvents();
    if(!session)
        return;
    // The session goes inside the socket, not in its URL, which servers log.
    let ws = new WebSocket(`${API.replace(/^http/, 'ws')}events`);
    events = ws;
    let s = session;
    ws.onopen = () => {
        ws.send(JSON.stringify({session: s}));
        eventsDelay = 1000;
        $('offline').hidden = true;
        refreshContacts();
        refreshHistory();
        api('GET', 'me').then(readMe).then(r => {
            applySettings(r.settings);
            setServerName(r.server);
            newCommit = r.commit === window.COMMIT ? null : r.commit;
            renewPage();
        }, () => {});
        // For our contacts: the time where we are. Each time we connect, as phones travel.
        api('PUT', 'timezone', {timezone: Intl.DateTimeFormat().resolvedOptions().timeZone}).catch(() => {});
    };
    ws.onmessage = e => {
        try {
            let ev = readEvent(JSON.parse(asText(e.data)));
            if(ev)
                handleEvent(ev);
        } catch(err) {
            console.error(err);
        }
    };
    ws.onclose = () => {
        if(events !== ws)
            return;
        events = null;
        $('offline').hidden = false;
        // A revoked session is refused: the API answers 401 and we sign out.
        api('GET', 'me').catch(() => {});
        eventsTimer = setTimeout(openEvents, eventsDelay);
        eventsDelay = Math.min(eventsDelay * 2, 30000);
    };
}

function closeEvents() {
    clearTimeout(eventsTimer);
    eventsTimer = undefined;
    if(events) {
        let ws = events;
        events = null;
        ws.close();
    }
    $('offline').hidden = true;
}

function reconnectNow() {
    if(session && !events) {
        eventsDelay = 1000;
        openEvents();
    }
}
window.addEventListener('online', reconnectNow);
document.addEventListener('visibilitychange', () => {
    if(!document.hidden)
        reconnectNow();
    renewPage();
});

/** The server's commit, when it isn't this page's: the server was updated. */
let newCommit: string | null = null;

/** Starts the page again with the server's new pages: the apps keep it open for days. Only when it
 *  interrupts nothing (else when the app is next left or opened), and once for each version. */
function renewPage() {
    if(!newCommit || current || incoming.size || events?.readyState !== WebSocket.OPEN ||
       document.querySelector('dialog[open]') ||
       !document.hidden && ($('home').hidden || document.activeElement?.matches('input')))
        return;
    try {
        if(sessionStorage.getItem('commit') === newCommit)
            return;
        sessionStorage.setItem('commit', newCommit);
    } catch {
        return; // it could go on for ever
    }
    location.reload();
}

const ENDED = {
    declined: {out: t('Call declined'), in: t('Call declined')},
    cancelled: {out: t('Call cancelled'), in: t('Call cancelled')},
    missed: {out: t('No answer'), in: t('Missed call')},
    ended: {out: t('Call ended'), in: t('Call ended')},
};
const isEnding = (status: string): status is keyof typeof ENDED => status in ENDED;

function handleEvent(ev: ServerEvent) {
    // A call we're starting has no ID until the server's reply, which its first events can beat (their
    // phone reports at once, and calling us at the same moment is an answer): startCall repeats them.
    if(current && current.dir === 'out' && !current.id && ev.id)
        (current.early ||= []).push(ev);
    switch(ev.type) {
    case 'incoming':
        gotIncoming(ev.call);
        break;
    case 'ringer':
        if(current && current.id === ev.id && current.dir === 'out') {
            current.ringer = ev.ringer;
            renderAlerts();
        }
        break;
    case 'accepted':
        if(current && current.id === ev.id && current.dir === 'out' && current.state === 'ringing') {
            current.state = 'connecting';
            stopTone();
            setStatus(t('Connecting…'));
            renderAlerts();
            joinCall();
        }
        break;
    case 'answered-elsewhere':
        // also sent to the device that accepted
        if(!(current && current.id === ev.id))
            dismissIncoming(ev.id);
        break;
    case 'declined':
    case 'cancelled':
    case 'missed':
    case 'ended': {
        let call = incoming.get(ev.id);
        if(call) {
            dismissIncoming(ev.id);
            if(ev.type !== 'declined')
                notify(t('Missed call from {name}', {name: shown(call.name, call.from)}), t(call.video ? 'Video call' : 'Voice call'), 'missed-' + ev.id);
        }
        if(current && current.id === ev.id)
            endCall(ENDED[ev.type][current.dir]);
        refreshHistory();
        break;
    }
    case 'members':
        if(current && current.id === ev.id) {
            let peer = current.peer;
            current.members = ev.members;
            current.wasGroup ||= ev.members.some(m => m.state === 'joined' && m.username !== me && m.username !== peer);
            renderStage();
            renderAlerts();
        }
        break;
    case 'presence':
        setPresence(ev.username, ev.online, ev.seen);
        break;
    case 'profile':
        profileChanged(ev.username, ev.name, ev.avatar);
        break;
    case 'settings':
        applySettings(ev.settings);
        break;
    case 'server': // renamed in the back office
        setServerName(ev.name);
        break;
    case 'contacts': // changed on another device or in the back office
        refreshContacts();
        break;
    }
}

/* ---------- contacts ---------- */

let contacts: Contact[] = [];
/** Whether contacts has been fetched since signing in (Recent offers to add the others). */
let contactsLoaded = false;

async function refreshContacts() {
    try {
        contacts = asList(await api('GET', 'contacts'), readContact);
        contactsLoaded = true;
        renderContacts();
        renderHistory();
    } catch(e) {
        console.warn(e);
    }
}

function renderContacts() {
    let ul = $('contacts');
    let active = document.activeElement, focused = active && ul.contains(active) && active.getAttribute('aria-label');
    ul.textContent = '';
    // The most recent call with you first, then alphabetical.
    let lastCall = new Map<string, number>();
    for(let h of historyEntries) {
        let t = Date.parse(h.started) || 0;
        if(t > (lastCall.get(h.peer) || 0))
            lastCall.set(h.peer, t);
    }
    let called = (c: Contact) => lastCall.get(c.username) || 0;
    // Those without an account yet always last; simple mode: where they were put, never moving.
    let sorted = [...contacts].sort((a, b) => (Number(joined(b)) - Number(joined(a))) || (simple ? 0 :
        (called(b) - called(a)) || shown(a.name, a.username).localeCompare(shown(b.name, b.username))));
    ul.style.setProperty('--n', String(sorted.length));
    for(let c of sorted) {
        let label = shown(c.name, c.username);
        if(simple) {
            let li = el('li', 'big-contact' + (joined(c) ? '' : ' not-joined'));
            li.dataset.username = c.username;
            let b = el('button');
            b.type = 'button';
            let hint = el('span', 'big-hint'), missed = missedText(c.username), there = thereLabel(c);
            if(joined(c)) {
                b.setAttribute('aria-label', [t(voiceTaps ? 'Voice call {name}' : 'Video call {name}', {name: label}), missed, there.textContent]
                    .filter(Boolean).join(', '));
                hint.append(icon(voiceTaps ? 'phone' : 'video'), el('span', '', t(voiceTaps ? 'Voice call' : 'Video call')));
                b.onclick = () => startCall(c.username, !voiceTaps, c);
            } else {
                b.disabled = true;
                hint.append(el('span', '', presenceText(c)));
            }
            b.append(avatar(label, c.username, c.avatar, c.online), el('span', 'big-name', label));
            if(missed) {
                let m = el('span', 'big-missed');
                m.append(icon('arrow-in'), el('span', '', missed));
                b.append(m);
            }
            b.append(there, hint);
            li.append(b);
            ul.append(li);
            continue;
        }
        let li = el('li', 'row' + (joined(c) ? '' : ' not-joined'));
        li.dataset.username = c.username;
        let main = el('span', 'row-main');
        let sub = el('span', 'row-sub' + (c.online ? ' online' : ''));
        sub.append(el('span', '', presenceText(c)));
        main.append(rowTitle(c.name, c.username), sub, thereLabel(c));
        // The person: their card, to call or remove them.
        let open = el('button', 'row-open');
        open.type = 'button';
        open.setAttribute('aria-haspopup', 'dialog');
        open.append(avatar(label, c.username, c.avatar, c.online), main);
        open.onclick = () => showContact(c.username);
        li.append(open);
        ul.append(li);
        if(!joined(c))
            continue;
        let voice = iconButton('phone', t('Voice call {name}', {name: label}), () => startCall(c.username, false, c));
        voice.classList.add('call-voice');
        let video = iconButton('video', t('Video call {name}', {name: label}), () => startCall(c.username, true, c));
        video.classList.add('call-video');
        li.append(voice, video);
    }
    $('contacts-empty').hidden = contacts.length > 0 || !contactsLoaded;
    $('contacts-empty-text').textContent = t(simple ? 'No contacts yet.' : 'No contacts yet. Add someone by their exact username.');
    $('empty-add').hidden = simple;
    $('add-open').hidden = !contacts.length; // the button in the middle instead
    let card = $dialog('contact-dialog');
    if(card.open)
        fillContact(card.dataset.username ?? '');
    if(focused)
        findAll(ul, 'button', HTMLButtonElement).find(b => b.getAttribute('aria-label') === focused)?.focus();
}

/** Whether they made their account (an older server doesn't say: yes); until then nothing rings them. */
const joined = (c: Contact) => c.joined !== false || c.online;

/** A user changed their name or picture: us (on another device) or one of our contacts. */
function profileChanged(username: string, name: string, avatar: number) {
    if(username === me) {
        setMyProfile(name, avatar);
        return;
    }
    for(let x of [...contacts.filter(c => c.username === username),
                  ...historyEntries.filter(h => h.peer === username)])
        Object.assign(x, {name, avatar});
    for(let call of incoming.values())
        if(call.from === username)
            Object.assign(call, {name, avatar});
    renderContacts();
    renderHistory();
    if(current && current.peer === username) {
        Object.assign(current, {name, avatar});
        $('call-name').textContent = shown(name, username);
        setCallPicture(shown(name, username), username, avatar);
    }
}

function setPresence(username: string, online: boolean, seen: number) {
    let c = contacts.find(c => c.username === username);
    if(c && (c.online !== online || (seen && c.seen !== seen))) {
        c.online = online;
        c.joined ||= online;
        if(seen)
            c.seen = seen;
        renderContacts();
    }
}

/** Whether a name says who it is: one of our contacts, and no other contact goes by it. */
function knownBy(name: string, username: string) {
    let same = (s: string) => s.trim().toLowerCase() === name.trim().toLowerCase();
    return contacts.some(c => c.username === username) &&
        !contacts.some(c => c.username !== username && (same(c.name) || same(c.username)));
}

/** A row's title: the name, then the username unless the name says who it is (anyone can pick
 *  any name). */
function rowTitle(name: string, username: string) {
    let title = el('span', 'row-title', shown(name, username));
    if(name && !knownBy(name, username))
        title.append(el('span', 'row-username', username));
    return title;
}

/** "Online", or when they were last online. */
function presenceText(c: Contact) {
    if(c.online)
        return t('Online');
    if(!joined(c))
        return t('No account yet');
    if(!c.seen)
        return t('Never seen');
    let d = new Date(c.seen), time = clock(d);
    if(isToday(d))
        return t('Seen {time}', {time});
    if(isYesterday(d))
        return t('Seen yesterday {time}', {time});
    return t('Seen {date}', {date: d.toLocaleDateString(LOCALE, {day: 'numeric', month: 'short'})});
}

/** Simple mode has no Recent: "Called you at 14:20" on the photo, if their last call is one we
 *  missed, until the next call between us, or for less than a week. */
function missedText(username: string) {
    let h = historyEntries.find(h => h.peer === username);
    if(!h || !isMissed(h))
        return '';
    let d = new Date(h.started);
    if(Date.now() - d.getTime() > 6 * DAY_MS)
        return '';
    return isToday(d) ? t('Called you at {time}', {time: clock(d)}) : isYesterday(d) ? t('Called you yesterday') :
        t('Called you on {day}', {day: d.toLocaleDateString(LOCALE, {weekday: 'long'})});
}

/** Adds a contact by exact username; rejects with the API's error (404: no such user). */
async function addContact(username: string) {
    await api('PUT', `contacts/${encodeURIComponent(username)}`);
    await refreshContacts();
}

/** Adds someone we had a call with, and says so. */
function offerContact(username: string, label: string) {
    addContact(username).then(
        () => toast(t('{name} added to your contacts.', {name: label})),
        err => toast(statusOf(err) === 404 ? t('{name} no longer has an account.', {name: label}) : messageOf(err)));
}

// The round button at the bottom: a contact by their exact username.
$('add-open').onclick = $('empty-add').onclick = () => {
    $input('add-username').value = '';
    $('add-error').textContent = '';
    openDialog($dialog('add-dialog'));
    $input('add-username').focus();
};

$('add-form').onsubmit = async e => {
    e.preventDefault();
    let username = $input('add-username').value.trim();
    if(!username)
        return;
    $('add-error').textContent = '';
    try {
        await addContact(username);
        $dialog('add-dialog').close();
        announce(t('{name} added to your contacts.', {name: username}));
    } catch(err) {
        $('add-error').textContent = statusOf(err) === 404 ?
            t('There is no user called “{name}”.', {name: username}) : messageOf(err);
    }
};

/** Asks a yes/no question in a modal dialog; resolves to true if confirmed. */
for(let b of findAll(document, '[data-close]', HTMLElement))
    b.onclick = () => b.closest('dialog')?.close('cancel');

/** Android's back button (MainActivity): closes the dialog on top as its ✕ or Escape does, one a
 *  press; false when none is open, and the app goes back as before. */
function closeTopDialog() {
    let top = openDialogs().sort((a, b) => Number(b.dataset.order) - Number(a.dataset.order))[0];
    if(!top)
        return false;
    if(top.dispatchEvent(new Event('cancel', {cancelable: true})))
        top.close('cancel');
    return true;
}

/** What a dialog just shown is closed with; '' if it's shown again before that is known. Its
 *  close event comes after the closing, so an earlier showing's can still be on its way: taken
 *  for this one's, a question asked right after another would be answered no while still open. */
function closing(d: HTMLDialogElement): Promise<string> {
    let order = d.dataset.order; // this showing (openDialog, common.ts)
    return new Promise(resolve => {
        let closed = () => {
            let mine = d.dataset.order === order;
            if(mine && d.open)
                return;
            d.removeEventListener('close', closed);
            resolve(mine ? d.returnValue : '');
        };
        d.addEventListener('close', closed);
    });
}

function confirmDialog(title: string, text: string, ok: string, safe = false): Promise<boolean> {
    let d = $dialog('confirm-dialog');
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-ok').textContent = ok;
    $('confirm-ok').className = 'btn ' + (safe ? 'primary' : 'danger'); // red for what can't be undone
    d.returnValue = '';
    openDialog(d);
    $('confirm-no').focus(); // nothing happens unless chosen
    return closing(d).then(v => v === 'ok');
}


/** A contact's card: a large picture, name, presence, the last calls; call them or remove them. */
function showContact(username: string) {
    if(fillContact(username))
        openDialog($dialog('contact-dialog'));
}

/** Also while open, when their name, picture or presence changes; closes once they're gone. */
function fillContact(username: string) {
    let c = contacts.find(x => x.username === username), card = $dialog('contact-dialog');
    if(!c) {
        card.close();
        return false;
    }
    let label = shown(c.name, c.username);
    card.dataset.username = c.username;
    let photo = $('contact-photo');
    if(photo.dataset.for !== `${label}:${c.avatar}`) {
        photo.dataset.for = `${label}:${c.avatar}`;
        setAvatar(photo, label, c.username, c.avatar);
    }
    $('contact-name').textContent = label;
    $('contact-username').textContent = c.username;
    $('contact-username').hidden = !c.name;
    $('contact-presence').textContent = presenceText(c);
    $('contact-presence').classList.toggle('online', !!c.online);
    $('contact-there').replaceChildren(thereLabel(c));
    $('contact-calls').replaceChildren(...historyEntries.filter(h => h.peer === username).slice(0, 3).map(h => {
        let li = el('li'), line = callLine(h), d = new Date(h.started);
        line.append(el('span', 'row-when', isToday(d) ? clock(d) : isYesterday(d) ? t('Yesterday') :
            d.toLocaleDateString(LOCALE, {day: 'numeric', month: 'short'})));
        li.append(line);
        return li;
    }));
    $('contact-voice').hidden = $('contact-video').hidden = !joined(c);
    $('contact-voice').onclick = () => {
        card.close();
        startCall(c.username, false, c);
    };
    $('contact-video').onclick = () => {
        card.close();
        startCall(c.username, true, c);
    };
    $('contact-remove').onclick = () => {
        card.close();
        removeContact(c.username, label);
    };
    return true;
}

async function removeContact(username: string, label: string) {
    let ok = await confirmDialog(t('Remove {name}?', {name: label}),
        t('{name} will no longer be in your contacts. You can add them again later.', {name: label}),
        t('Remove'));
    if(!ok)
        return;
    try {
        await api('DELETE', `contacts/${encodeURIComponent(username)}`);
        await refreshContacts();
        toast(t('{name} removed from your contacts', {name: label}));
    } catch(err) {
        toast(messageOf(err));
    }
}

/* ---------- history ---------- */

let historyEntries: HistoryEntry[] = [];

async function refreshHistory() {
    // What rings or starts while the answer is on its way is newer than it: someone who left a call
    // and is added again at once would lose the ring.
    let ringing = [...incoming], c = current;
    try {
        historyEntries = readHistory(await api('GET', 'calls'));
    } catch(e) {
        console.warn(e);
        return;
    }
    renderHistory();
    renderContacts(); // sorted by recent calls too
    // Catch up with what happened while the event socket was down.
    for(let [id, call] of ringing) {
        let h = historyEntries.find(h => h.id === id);
        if(h && h.status !== 'ringing' && incoming.get(id) === call)
            dismissIncoming(id);
    }
    if(current && current === c && current.id) {
        let {id, dir} = current, h = historyEntries.find(h => h.id === id);
        if(h && !['ringing', 'active'].includes(h.status))
            endCall(isEnding(h.status) ? ENDED[h.status][dir] : t('Call ended'));
    }
}

function isMissed(h: HistoryEntry) {
    return h.direction === 'in' && (h.status === 'missed' || h.status === 'cancelled');
}

function describe(h: HistoryEntry): string {
    const kind = h.video ? 'video call' : 'voice call', Kind = h.video ? 'Video call' : 'Voice call';
    switch(h.status) {
    case 'completed': {
        let call = t(`${h.direction === 'in' ? 'Incoming' : 'Outgoing'} ${kind}`);
        if(!h.answered || !h.ended)
            return call;
        return t('{call}, {duration}', {call, duration: took((Date.parse(h.ended) - Date.parse(h.answered)) / 1000)});
    }
    case 'missed': return t(h.direction === 'in' ? `Missed ${kind}` : `${Kind}, no answer`);
    case 'cancelled': return t(h.direction === 'in' ? `Missed ${kind}` : `${Kind}, cancelled`);
    case 'declined': return t(`${Kind}, declined`);
    case 'busy': return t(`${Kind}, busy`);
    case 'active': return t(`${Kind} in progress`);
    default: return t(`${Kind}, ringing`);
    }
}

/** A call in a line: an arrow and what became of it, red if missed. */
function callLine(h: HistoryEntry) {
    let sub = el('span', 'row-sub' + (isMissed(h) ? ' missed' : ''));
    sub.append(icon(h.direction === 'in' ? 'arrow-in' : 'arrow-out'), el('span', 'status', describe(h)));
    return sub;
}

/** Recent's rows: calls with one person after another on one day share a row. Not group calls:
 *  each names who was in it. */
function historyRows() {
    let rows: [HistoryEntry, ...HistoryEntry[]][] = [];
    for(let h of historyEntries) {
        let row = rows.at(-1), last = row?.at(-1);
        if(row && last && last.peer === h.peer && !last.with?.length && !h.with?.length &&
           new Date(last.started).toDateString() === new Date(h.started).toDateString())
            row.push(h);
        else
            rows.push([h]);
    }
    return rows;
}

/** The rows opened to show each of their calls, by their oldest call. */
const openedRows = new Set<string>();

function renderHistory() {
    let ul = $('history'), day = '';
    ul.textContent = '';
    for(let calls of historyRows()) {
        let h = calls[0], started = new Date(h.started);
        if(day !== started.toDateString()) {
            day = started.toDateString();
            let heading = el('li', 'day');
            heading.append(el('h2', '', dayText(started)));
            ul.append(heading);
        }
        let li = el('li', 'row' + (isMissed(h) ? ' missed' : ''));
        li.dataset.id = h.id;
        li.dataset.username = h.peer;
        let label = shown(h.name, h.peer);
        let title = rowTitle(h.name, h.peer);
        let photo: HTMLElement = avatar(label, h.peer, h.avatar);
        let second = h.with?.[0];
        if(h.with && second) {
            title.classList.add('names');
            title.append(el('span', 'row-username', '+ ' + h.with.map(w => shown(w.name, w.username)).join(', ')));
            let pair = el('span', 'pair');
            pair.append(photo, avatar(shown(second.name, second.username), second.username, second.avatar));
            photo = pair;
        }
        if(contacts.some(c => c.username === h.peer)) { // a tap on the photo: their card
            let open = el('button', 'photo-open');
            open.type = 'button';
            open.setAttribute('aria-haspopup', 'dialog');
            open.setAttribute('aria-label', label);
            open.append(photo);
            open.onclick = () => showContact(h.peer);
            photo = open;
        }
        let main = el(calls.length > 1 ? 'button' : 'div', 'row-main'), top = el('span', 'row-top');
        top.append(title, el('span', 'row-when', clock(started)));
        main.append(top, callLine(h));
        if(calls.length > 1) {
            // "Alice (3)": a tap shows each of them.
            let key = (calls.at(-1) ?? h).id, more = el('span', 'row-more');
            title.firstChild?.after(el('span', 'row-count', `(${digits(calls.length)})`));
            for(let x of calls.slice(1)) {
                let one = callLine(x);
                one.append(el('span', 'row-when', clock(new Date(x.started))));
                more.append(one);
            }
            let open = (on: boolean) => {
                more.hidden = !on;
                main.setAttribute('aria-expanded', String(on));
            };
            open(openedRows.has(key));
            main.setAttribute('type', 'button');
            main.onclick = () => {
                if(!openedRows.delete(key))
                    openedRows.add(key);
                open(openedRows.has(key));
            };
            main.append(more);
        }
        let back = iconButton(h.video ? 'video' : 'phone',
                              t(h.video ? 'Call {name} back (video)' : 'Call {name} back (voice)', {name: label}),
                              () => startCall(h.peer, h.video, h));
        back.classList.add('call-back');
        li.append(photo, main);
        // Someone who called (or was called) but isn't a contact yet.
        if(contactsLoaded && !contacts.some(c => c.username === h.peer))
            li.append(iconButton('user-plus', t('Add {name} to contacts', {name: label}), () => offerContact(h.peer, label)));
        li.append(back);
        ul.append(li);
    }
    $('history-empty').hidden = historyEntries.length > 0;
    updateMissedBadge();
}

function updateMissedBadge() {
    let seen = Number(load(SEEN_KEY)) || 0;
    let n = $('history-panel').hidden ?
        historyEntries.filter(h => isMissed(h) && Date.parse(h.started) > seen).length : 0;
    $('missed-badge').hidden = n === 0;
    $('missed-badge').textContent = digits(n);
    $('missed-badge').setAttribute('aria-label', t('{n} missed', {n: digits(n)}));
}

/* ---------- tabs ---------- */

function selectTab(name: 'contacts' | 'history') {
    for(let t of ['contacts', 'history']) {
        let on = t === name;
        $('tab-' + t).setAttribute('aria-selected', String(on));
        $('tab-' + t).tabIndex = on ? 0 : -1;
        $(t + '-panel').hidden = !on;
    }
    if(name === 'history')
        save(SEEN_KEY, String(Date.now()));
    updateMissedBadge();
}

$('tab-contacts').onclick = () => selectTab('contacts');
$('tab-history').onclick = () => selectTab('history');

// A finger slides from one to the other; not one from the screen's edge, Android's way back.
interface Swipe {
    x: number;
    y: number;
    /** The finger moved far enough: the lists follow it. */
    on: boolean;
    /** The list it began on. */
    from: 0 | 1;
    width: number;
    moved: number;
    /** The most it had moved. */
    far: number;
}
let swipe: Swipe | null = null, settled: (() => void) | null = null;

/** Puts the two lists side by side, `at` between Contacts (0) and Recent (1). */
function slideTabs(at: number) {
    let side = document.documentElement.dir === 'rtl' ? -100 : 100;
    $('contacts-panel').style.translate = `${-at * side}% 0`;
    $('history-panel').style.translate = `${(1 - at) * side}% 0`;
    $('tab-line').style.translate = `${at * side}% 0`;
    $('add-open').style.opacity = String(1 - at);
}

$('home').addEventListener('touchstart', e => {
    let p = e.touches[0];
    settled?.(); // still sliding from the last swipe
    endSwipe(true); // a second finger
    if(p && e.touches.length === 1 && !simple && p.clientX > 24 && p.clientX < innerWidth - 24)
        swipe = {x: p.clientX, y: p.clientY, on: false, from: 0, width: 0, moved: 0, far: 0};
}, {passive: true});

$('home').addEventListener('touchmove', e => {
    const SLOP = 10;
    let s = swipe, p = e.touches[0];
    if(!s || !p)
        return;
    let x = p.clientX - s.x, y = Math.abs(p.clientY - s.y);
    if(document.documentElement.dir === 'rtl')
        x = -x;
    if(!s.on) {
        s.from = $('history-panel').hidden ? 0 : 1;
        if(y > SLOP && 2 * y > Math.abs(x) || Math.abs(x) > SLOP && (x < 0) === (s.from === 1)) {
            swipe = null; // up or down, or no list on that side
            return;
        }
        if(Math.abs(x) <= SLOP)
            return;
        let home = $('home'), other = $(s.from ? 'contacts-panel' : 'history-panel');
        Object.assign(s, {on: true, width: home.clientWidth});
        // The other list from its top, however far this one is scrolled.
        other.style.top = `${$('tab-line').getBoundingClientRect().bottom + 1 - home.getBoundingClientRect().top}px`;
        other.classList.add('arriving');
        other.hidden = false;
        home.classList.add('swiping');
    }
    s.moved = Math.min(s.width, Math.max(0, (s.from ? x : -x) - SLOP));
    s.far = Math.max(s.far, s.moved);
    slideTabs(Math.abs(s.from - s.moved / s.width));
}, {passive: true});

$('home').addEventListener('touchend', () => endSwipe(false), {passive: true});
$('home').addEventListener('touchcancel', () => endSwipe(true), {passive: true});

/** The lists slide on to the other one, or back after a short swipe or one that turned round. */
function endSwipe(cancelled: boolean) {
    let s = swipe, home = $('home');
    swipe = null;
    if(!s?.on)
        return;
    let to = !cancelled && s.moved >= 50 && s.far - s.moved < 20 ? 1 - s.from : s.from, timer: number | undefined;
    settled = () => {
        clearTimeout(timer);
        settled = null;
        home.classList.remove('swiping', 'settling');
        for(let e of [$('contacts-panel'), $('history-panel'), $('tab-line'), $('add-open')]) {
            e.classList.remove('arriving');
            e.style.translate = e.style.top = e.style.opacity = '';
        }
        selectTab(to ? 'history' : 'contacts');
        if(to !== s.from)
            scrollTo(0, 0); // where the arriving list was shown
    };
    if(matchMedia('(prefers-reduced-motion: reduce)').matches) {
        settled();
        return;
    }
    home.classList.add('settling');
    slideTabs(to);
    timer = setTimeout(settled, 270);
}

for(let t of findAll(document, '[role=tab]', HTMLElement)) {
    t.onkeydown = e => {
        if(e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')
            return;
        const other = t.id === 'tab-contacts' ? 'history' : 'contacts';
        selectTab(other);
        $('tab-' + other).focus();
    };
}

/* ---------- sounds and notifications ---------- */

let audioCtx: AudioContext | null = null;
let toneGain: GainNode | null = null;
let toneTimer: number | undefined;

// Created on a tap so that tones may play later, but suspended while silent: on a phone a
// running context is a media player, which would take the volume keys away from the call.
// Not in the Android app, which plays without a tap: Chromium plays what starts before the
// microphone is on at the media volume, and the call at the call volume, so the ringing the
// caller hears would have another volume than the call (it reuses a stream for 5 seconds).
function unlockAudio(now = false) {
    if(!now && typeof window.TwogetherNative?.ring === 'function')
        return;
    try {
        audioCtx = audioCtx || new AudioContext();
        if(!toneGain)
            audioCtx.suspend().catch(() => {});
    } catch(e) {
        console.warn(e);
    }
}
document.addEventListener('pointerdown', () => unlockAudio());

/** A ringtone ('ring') or the ringback tone the caller hears ('ringback'), synthesised. */
function tone(kind: 'ring' | 'ringback' | 'waiting') {
    stopTone();
    unlockAudio(true);
    if(!audioCtx)
        return;
    let ctx = audioCtx;
    ctx.resume().catch(() => {});
    let gain = ctx.createGain();
    gain.connect(ctx.destination);
    toneGain = gain;
    let beep = (freqs: number[], start: number, length: number, volume: number) => {
        for(let f of freqs) {
            let o = ctx.createOscillator();
            let g = ctx.createGain();
            o.frequency.value = f;
            g.gain.setValueAtTime(0, start);
            g.gain.linearRampToValueAtTime(volume, start + 0.02);
            g.gain.setValueAtTime(volume, start + length - 0.03);
            g.gain.linearRampToValueAtTime(0, start + length);
            o.connect(g).connect(gain);
            o.start(start);
            o.stop(start + length);
        }
    };
    let play = () => {
        let t = ctx.currentTime + 0.05;
        if(kind === 'ring') {
            for(let i = 0; i < 6; i++)
                beep([i % 2 ? 784 : 659], t + i * 0.18, 0.16, 0.22);
        } else if(kind === 'waiting') {
            beep([440], t, 0.2, 0.08);
            beep([440], t + 0.4, 0.2, 0.08);
        } else {
            beep([440, 480], t, 1.6, 0.06);
        }
    };
    play();
    toneTimer = setInterval(play, kind === 'ring' ? 2600 : kind === 'waiting' ? 3000 : 4000);
    if(kind === 'ring' && navigator.vibrate) {
        try {
            navigator.vibrate([700, 500, 700, 500, 700, 500, 700, 500, 700]);
        } catch {
            /* not allowed yet */
        }
    }
}

function stopTone() {
    native('stopRinging');
    clearInterval(toneTimer);
    toneTimer = undefined;
    if(toneGain) {
        toneGain.disconnect();
        toneGain = null;
    }
    if(audioCtx)
        audioCtx.suspend().catch(() => {});
    if(navigator.vibrate) {
        try {
            navigator.vibrate(0);
        } catch {
            /* ignore */
        }
    }
}

function askNotificationPermission() {
    if('Notification' in window && Notification.permission === 'default')
        Notification.requestPermission().catch(() => {});
}

/** A system notification, only when the page is hidden and we may. */
function notify(title: string, body: string, tag: string) {
    if(!document.hidden || !('Notification' in window) || Notification.permission !== 'granted')
        return null;
    try {
        let n = new Notification(title, {body, tag, icon: '/favicon.svg', requireInteraction: !tag.startsWith('missed-')});
        n.onclick = () => {
            window.focus();
            n.close();
        };
        return n;
    } catch {
        // Chrome on Android only allows notifications from a service worker.
        return null;
    }
}

/* ---------- incoming calls ---------- */

/** Calls ringing for us, by id. */
const incoming = new Map<string, IncomingCall>();
let shownIncoming: string | null = null;
let incomingNotification: Notification | null = null;

function gotIncoming(call: IncomingCall) {
    if(incoming.has(call.id) || (current && current.id === call.id))
        return;
    incoming.set(call.id, call);
    if(current && !current.id && current.dir === 'out' && current.peer === call.from)
        return; // we're calling them at this moment too: startCall answers this
    if(current)
        showWaiting();
    else if(!shownIncoming)
        showIncoming(call);
}

/** A caller's username beside the name they chose (anyone can pick any name); nothing without a name. */
function setCallerUsername(e: HTMLElement, call: IncomingCall) {
    e.textContent = call.from;
    e.hidden = !call.name;
}

function showIncoming(call: IncomingCall) {
    stopCheck();
    hideAgain();
    // A modal dialog makes the rest of the page inert: Accept and Decline wouldn't react.
    for(let d of openDialogs())
        d.close('cancel');
    shownIncoming = call.id;
    let label = shown(call.name, call.from);
    setAvatar($('incoming-avatar'), label, call.from, call.avatar);
    // The caller's picture over the whole screen, once it's here.
    let box = $('incoming');
    box.classList.remove('photo');
    box.style.removeProperty('--caller-photo');
    if(call.avatar)
        picture(call.from, call.avatar).then(url => {
            if(url && shownIncoming === call.id) {
                box.style.setProperty('--caller-photo', `url("${url}")`);
                box.classList.add('photo');
            }
        });
    $('incoming-name').textContent = label;
    setCallerUsername($('incoming-username'), call);
    let others = call.with || [];
    $('incoming-kind').textContent = others.length ? t(call.video ? 'Group video call' : 'Group voice call') :
        t(call.video ? 'Incoming video call' : 'Incoming voice call');
    $('incoming-with').hidden = !others.length;
    $('incoming-with').textContent = others.length ? t('with {names}', {names: others.map(o => shown(o.name, o.username)).join(', ')}) : '';
    // Simple mode: one large button, which answers as they called; nothing to choose while it rings.
    $('incoming').classList.toggle('simple', simple);
    $('accept-voice-wrap').hidden = simple && call.video;
    $('accept-video-wrap').hidden = !call.video;
    $('accept-voice').setAttribute('aria-label', t(simple ? 'Answer' : call.video ? 'Accept as a voice call' : 'Accept'));
    $('accept-voice-label').textContent = t(call.video ? 'Voice' : 'Accept');
    $('accept-video').setAttribute('aria-label', t(simple ? 'Answer' : 'Accept with video'));
    $('incoming').hidden = false;
    document.title = t('{name} is calling…', {name: label});
    announce(t(call.video ? 'Incoming video call from {name}' : 'Incoming voice call from {name}', {name: label}));
    if(!appHidden())
        ringHere(call.id, document.visibilityState === 'visible');
    // Not on Accept: a stray Enter or Space would answer, maybe with the camera on.
    $('decline').focus();
    incomingNotification = notify(t('{name} is calling', {name: label}), t(call.video ? 'Video call' : 'Voice call'), call.id);
}

/** Has the Android app ring the phone for a call, and say {name, from} if that's on (1.9.9+): how
 *  it rings, or null without the app. */
function ringPhone(id: string, {name, from}: {name: string, from: string}): Ringer | null {
    try {
        let n = window.TwogetherNative;
        if(!n || typeof n.ring !== 'function')
            return null;
        let report = readRinger(JSON.parse(n.ring(id)));
        native('sayCaller', id, name, from);
        return report;
    } catch {
        return null;
    }
}

/**
 * Rings for a call shown here. The Android app (1.8+) rings the phone at its ring volume, as it does
 * from the background, and says how for the caller (Ring louder); elsewhere the page plays its tone,
 * at the media volume, and the caller learns it rings on an open page (if it's seen).
 */
function ringHere(id: string, seen: boolean) {
    let call = incoming.get(id);
    if(!call)
        return;
    let report = ringPhone(id, call);
    if(!report) {
        tone('ring');
        report = seen ? {ringer: 'open'} : null;
    }
    if(report)
        api('POST', `calls/${id}/ringer`, report).catch(() => {});
}

/** In the Android app while it's in the background: the phone rings instead, from the push. */
function appHidden(): boolean {
    let n = window.TwogetherNative;
    try {
        return !!n && typeof n.onScreen === 'function' && !n.onScreen();
    } catch {
        return false;
    }
}

/** Called by the Android app when it comes to the front: the phone stopped ringing, so the page rings. */
function appShown() {
    if(!shownIncoming || current)
        return;
    ringHere(shownIncoming, true);
}

function dismissIncoming(id: string) {
    incoming.delete(id);
    // Answered, declined or over: the app stops ringing for it, and for a Ring louder push that comes
    // late (the server sends the phone that answered or declined no cancel).
    native('incomingOver', id);
    if(current)
        showWaiting();
    if(shownIncoming !== id)
        return;
    shownIncoming = null;
    // The focus goes to the page first: until something outside it has the focus, Chromium 149 takes the
    // aria-modal window for open, and a screen reader finds nothing else on the page. blur() isn't enough.
    if($('incoming').contains(document.activeElement)) {
        document.body.tabIndex = -1;
        document.body.focus({preventScroll: true});
        document.body.removeAttribute('tabindex');
    }
    $('incoming').hidden = true;
    document.title = TITLE;
    stopTone();
    if(incomingNotification) {
        incomingNotification.close();
        incomingNotification = null;
    }
    let next = incoming.values().next().value;
    if(next && !current)
        showIncoming(next);
}

$('decline').onclick = () => {
    let id = shownIncoming;
    if(!id)
        return;
    dismissIncoming(id);
    api('POST', `calls/${id}/decline`).catch(e => console.warn(e));
};
function acceptShown(video: boolean) {
    let call = incoming.get(shownIncoming ?? '');
    if(call)
        accept(call, video);
}
$('accept-voice').onclick = () => acceptShown(false);
$('accept-video').onclick = () => acceptShown(true);

/* ---------- deep links: #accept=<id>, #decline=<id>, #call=<username>[&video=1] ---------- */

let pendingLink: {action: string, id: string, video: boolean} | null = null;

function readLink() {
    // Only the apps' notifications make these links (#call= is "Call back" on the missed-call one),
    // and the apps let no other link through with them. In a browser any site could open one, and
    // make this page call someone, or answer, with the camera on.
    if(!window.TwogetherNative)
        return;
    // #call= is "Call back" on the apps' missed-call notifications.
    let m = location.hash.match(/^#(accept|decline)=([A-Za-z0-9_-]+)$/) || location.hash.match(/^#(call)=([^&]+)(?:&video=([01]))?$/);
    let [, action, who, video] = m ?? [];
    if(!action || !who)
        return;
    history.replaceState(null, '', location.pathname + location.search);
    let id: string;
    try {
        id = decodeURIComponent(who);
    } catch {
        return;
    }
    pendingLink = {action, id, video: video === '1'};
}
/* ---------- invite links: #u=<username> ---------- */

/**
 * An invite (docs/calls-api.md, Invite links) names the account to sign in with; the
 * password never travels in a link.  Read once and removed from the address.
 */
function readInvite(): boolean {
    // #u=…[&code=…] from links, ?u=… from the app (an intent: URL can't carry a fragment)
    let params = new URLSearchParams(location.search);
    let link = location.hash.startsWith('#u=') ? new URLSearchParams(location.hash.slice(1)) :
        params.has('u') ? params : null;
    if(!link)
        return false;
    let user = (link.get('u') || '').trim();
    let code = link.get('code') || '';
    let signin = link.get('signin') || '';
    for(let k of ['u', 'code', 'signin'])
        params.delete(k);
    history.replaceState(null, '', location.pathname + (params.size ? '?' + params.toString() : ''));
    if(session || !user) {
        // already signed in, maybe as someone else: keep that
        if(session && signin)
            toast(t('You are already signed in. To use this sign-in link, sign out first.'));
        return false;
    }
    if(signin) {
        setClaiming(user, signin, true);
    } else if(code) {
        setClaiming(user, code);
    } else {
        setRegistering(false);
        $input('auth-username').value = user;
    }
    (signin ? $('auth-submit') : $input('auth-password')).focus();
    // In an Android phone's browser, offer the app, which opens the same page: the Play app only,
    // as /invite/ does, since any app can claim twogether:// and a code signs in; without it, its
    // Play page. Not on iPhones and iPads, which have no app.
    // shortcut: assumes the server is on https (the app always opens https), true but for local tests.
    let inApp = new URLSearchParams({u: user});
    if(code)
        inApp.set('code', code);
    if(signin)
        inApp.set('signin', signin);
    let play = encodeURIComponent('https://play.google.com/store/apps/details?id=you.me.twogether');
    find(document, '#open-app', HTMLAnchorElement).href = `intent://${location.host}${location.pathname}?${inApp}#Intent;scheme=twogether;package=you.me.twogether;S.browser_fallback_url=${play};end`;
    let offersApp = !window.TwogetherNative && /Android/i.test(navigator.userAgent);
    $('open-app').hidden = !offersApp;
    // A sign-in link signs in by itself, and the form shows only if that fails: it's for people who
    // wouldn't know what to do with one. Not in an Android phone's browser: used up there, the link
    // would no longer work in the app, where calls ring.
    if(signin && !offersApp) {
        showScreen('');
        document.addEventListener('click', askNotificationPermission, {once: true}); // browsers want a tap for it
        signIn().finally(() => {
            if(session)
                return;
            showScreen('auth');
            (claiming ? $('auth-submit') : $input('auth-password')).focus();
        });
    }
    return true;
}

window.addEventListener('hashchange', () => {
    readInvite();
    readLink();
    if(session && !$('home').hidden)
        runPendingLink();
});

async function runPendingLink() {
    let link = pendingLink;
    pendingLink = null;
    if(!link)
        return;
    if(link.action === 'call') {
        startCall(link.id, link.video, contacts.find(x => x.username === link.id) || {});
        return;
    }
    if(link.action === 'decline') {
        dismissIncoming(link.id);
        try {
            await api('POST', `calls/${link.id}/decline`);
            toast(t('Call declined'));
        } catch(e) {
            if(statusOf(e) !== 401)
                toast(t('This call has already ended.'));
        }
        return;
    }
    let call = incoming.get(link.id);
    if(!call) {
        try {
            let h = readHistory(await api('GET', 'calls')).find(h => h.id === link.id);
            if(h && h.direction === 'in' && h.status === 'ringing')
                call = {id: h.id, from: h.peer, name: h.name, avatar: h.avatar, video: h.video};
        } catch(e) {
            console.warn(e);
        }
    }
    if(call)
        accept(call, call.video);
    else
        toast(t('This call has already ended.'));
}

/* ---------- the call ---------- */

/** A call, from the moment we call or answer. */
interface Call {
    /** From the server: not there until it answered that it rings. */
    id?: string;
    group?: string;
    token?: string;
    /** The other person's username, name and picture. */
    peer: string;
    name: string;
    avatar: number;
    video: boolean;
    dir: 'in' | 'out';
    state: 'ringing' | 'connecting' | 'active' | 'ended';
    /** Events that came before the ID (handleEvent). */
    early?: ServerEvent[];
    members?: Member[];
    /** It had more than two people in it. */
    wasGroup?: boolean;
    /** When it was answered. */
    since?: number;

    sendVideo: boolean;
    facing?: 'user' | 'environment';
    /** The others' streams, by ID. */
    remotes?: Map<string, Stream>;
    /** Whose camera is off, by the ID of their connection. */
    cameraOff?: Map<string, boolean>;
    peerCameraOff?: boolean;
    /** The media server's refusals in a row, and the timer of the next try. */
    refusals?: number;
    retry?: number;

    /** How their phone rings, and whether we asked it to ring louder, or can't at their night. */
    ringer?: Ringer;
    askedLouder?: boolean;
    quietTime?: boolean;

    /** Our own connection and battery, as last told to the others, and theirs, by the ID of their connection. */
    weak?: boolean;
    statusTimer?: number;
    sentStatus?: {weak: boolean, battery: number | null};
    status?: Map<string, {username: string, weak: boolean, battery: number | null}>;

    screen?: SharedScreen | null;
    /** Whose screen we asked for. */
    screenAsk?: {peer: string, asked: boolean, timer: number} | null;
    /** How often in a row we said no to each. */
    screenRefused?: Map<string, number>;
    drawAsked?: boolean;
    drawHint?: boolean;
    /** Who was told, and who told us, that a drawing can't be seen. */
    drawOff?: Set<string>;
    drawOffShown?: Set<string>;

    /** People in the media server's group that aren't in the call: since when, and those we warned about. */
    strangerSince?: Map<string, number>;
    strangersTold?: Set<string>;
}

/** Our shared screen. */
interface SharedScreen {
    stream: MediaStream;
    /** Cleans up its source. */
    stop?: () => void;
    up?: Stream;
    /** Android's whole screen, which others can draw on. */
    native?: boolean;
}

let current: Call | null = null;
/** The Galène connection of the current call. */
let sc: ServerConnection | null = null;
let localStream: MediaStream | null = null;
let timer: number | undefined;

/** The other person's picture on the call screen, and a blurred copy of it behind (or their colour). */
function setCallPicture(label: string, username: string, version: number) {
    setAvatar($('call-avatar'), label, username, version);
    let call = $('call');
    call.style.setProperty('--peer-h', String(nameColour(label)[0]));
    call.style.removeProperty('--peer-photo');
    if(version)
        picture(username, version).then(url => {
            if(url && current && current.peer === username)
                call.style.setProperty('--peer-photo', `url("${url}")`);
        });
}

/** Tells the other side whether our camera is on, so they show our picture instead of black video. */
function sendCamera(conn: ServerConnection | null) {
    let v = localStream?.getVideoTracks()[0];
    if(conn && v)
        try {
            conn.userMessage('camera', '', {on: v.enabled}, true);
        } catch(e) {
            console.warn(e);
        }
}

function setStatus(text: string) {
    $('call-status').textContent = text;
}

function showCall() {
    stopCheck();
    hideAgain();
    let c = current;
    if(!c)
        return;
    $('call-name').textContent = shown(c.name, c.peer);
    setCallPicture(shown(c.name, c.peer), c.peer, c.avatar);
    setStatus(t(c.dir === 'out' ? 'Calling…' : 'Connecting…'));
    $('call-timer').hidden = true;
    showDetails(false);
    $('call').hidden = false;
    $('call').className = 'call theme-dark';
    updateControls();
    $('hangup').setAttribute('aria-label', t(c.dir === 'out' && c.state === 'ringing' ? 'Cancel call' : 'End call'));
    $('hangup').focus();
    native('callState', 'incall', c.video);
}

function updateControls() {
    let c = current;
    if(!c)
        return;
    let audio = localStream?.getAudioTracks()[0];
    let video = localStream?.getVideoTracks()[0];
    let muted = !!audio && !audio.enabled;
    $('mute').setAttribute('aria-pressed', String(muted));
    $('mute').setAttribute('aria-label', t(muted ? 'Unmute microphone' : 'Mute microphone'));
    setIcon(find($('mute'), 'svg', SVGElement), muted ? 'mic-off' : 'mic');
    $('mute-word').textContent = t(muted ? 'Unmute' : 'Mute');
    // A voice call has no camera yet: the button turns it on (addCamera).
    let cameraOff = !video || !video.enabled;
    $('flip').hidden = !video || cameraOff;
    let torch = !!video && torchOn === video;
    $('torch').hidden = !hasTorch(video);
    $('torch').setAttribute('aria-pressed', String(torch));
    $('torch').setAttribute('aria-label', t(torch ? 'Turn flashlight off' : 'Turn flashlight on'));
    $('add-person').hidden = c.state !== 'active' || !c.id;
    let share = $('share-screen');
    share.hidden = c.state !== 'active' || !canShareScreen();
    let theirScreen = [...(c.remotes?.values() ?? [])].some(s => s.label === 'screenshare');
    $('ask-screen').hidden = !screenPeer(c) || !!c.screen || theirScreen;
    find(share, 'bdi', HTMLElement).textContent = t(c.screen ? 'Stop sharing your screen' : 'Share your screen');
    setIcon(find(share, 'svg', SVGElement), c.screen ? 'screen-share-off' : 'screen-share');
    updateAudioButton();
    $('camera').setAttribute('aria-pressed', String(cameraOff));
    $('camera').setAttribute('aria-label', t(cameraOff ? 'Turn camera on' : 'Turn camera off'));
    setIcon(find($('camera'), 'svg', SVGElement), cameraOff ? 'video-off' : 'video');
    let call = $('call');
    call.classList.toggle('local-video', !!video && !cameraOff);
    call.classList.toggle('preview', !!video && !cameraOff && c.state !== 'active');
    $video('local-video').classList.toggle('mirror', c.facing !== 'environment');
    let rv = $video('remote-video').srcObject;
    let peerVideo = c.state === 'active' && rv instanceof MediaStream && rv.getVideoTracks().length > 0;
    call.classList.toggle('remote-video', peerVideo && !c.peerCameraOff);
    call.classList.toggle('peer-camera-off', peerVideo && !!c.peerCameraOff);
}

function stopStream(s: MediaStream | null | undefined) {
    if(s)
        for(let t of s.getTracks())
            t.stop();
}

/** Real time first: when the network or the phone can't keep up, the browser lowers the
 *  resolution and keeps the frame rate, rather than letting the video stutter or lag. */
function motion(track: MediaStreamTrack | undefined) {
    if(track)
        track.contentHint = 'motion';
}

/** Our own picture, without the microphone: Chromium plays a video's sound even when it's muted,
 *  as a silent player beside the call, and the phone's volume keys then have two to choose from. */
function showSelf() {
    let video = localStream?.getVideoTracks();
    $video('local-video').srcObject = video?.length ? new MediaStream(video) : null;
}

async function getMedia(c: Call): Promise<boolean> {
    if(!navigator.mediaDevices)
        throw new Error(t('Calls need a secure (https) connection to use the microphone.'));
    let stream: MediaStream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: c.sendVideo ? {facingMode: 'user', width: {ideal: 1280}, height: {ideal: 720}} : false,
        });
    } catch(e) {
        if(!c.sendVideo)
            throw new Error(t("Couldn't use the microphone: {error}", {error: messageOf(e)}));
        try {
            stream = await navigator.mediaDevices.getUserMedia({audio: true});
        } catch(e2) {
            throw new Error(t("Couldn't use the microphone: {error}", {error: messageOf(e2)}));
        }
        c.sendVideo = false;
        toast(t("Couldn't use the camera; this is a voice call."));
    }
    if(current !== c) {
        stopStream(stream);
        return false;
    }
    localStream = stream;
    native('audioRoutes'); // the app answers with nativeAudio()
    motion(stream.getVideoTracks()[0]);
    c.facing = 'user';
    showSelf();
    updateControls();
    return true;
}

/** Calls a username; `who` has their name and picture, if known. */
/** The call opens as a circle around the photo that was tapped, which flies to its place in it. */
function growFrom(username: string) {
    let from = findAll(document, `#home [data-username="${CSS.escape(username)}"] .avatar`, HTMLElement)
        .map(a => a.getBoundingClientRect()).find(r => r.width && r.bottom > 0 && r.top < innerHeight);
    let photo = $('call-avatar'), to = photo.getBoundingClientRect();
    if(!from || !to.width || matchMedia('(prefers-reduced-motion: reduce)').matches)
        return;
    let x = from.left + from.width / 2, y = from.top + from.height / 2;
    let timing = {duration: 420, easing: 'cubic-bezier(.3, .9, .4, 1)'};
    photo.animate({translate: [`${x - to.left - to.width / 2}px ${y - to.top - to.height / 2}px`, '0px 0px'],
                   scale: [from.width / to.width, 1]}, timing);
    $('call').animate({clipPath: [from.width / 2, Math.hypot(innerWidth, innerHeight)].map(r => `circle(${r}px at ${x}px ${y}px)`)}, timing);
}

async function startCall(peer: string, video: boolean, who: {name?: string, avatar?: number} = {}) {
    if(current)
        return;
    // At night there it asks first, unless it's the same time and night here too, or they called or talked to us within the hour.
    let them = contacts.find(c => c.username === peer), now = new Date();
    let here = {timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, night: myNight};
    if(them && nightThere(them) && !(clock(now, them.timezone) === clock(now) && nightThere(here)) &&
       !historyEntries.some(h => h.peer === peer && (h.direction === 'in' || h.answered) && now.getTime() - Date.parse(h.ended || h.started) < 3600000)) {
        let ok = await confirmDialog(t('Call {name} now?', {name: shown(who.name, peer)}),
            t("It's {time} where they are. They may be asleep.", {time: clock(now, them.timezone)}), t('Call'), true);
        if(!ok || current)
            return;
    }
    unlockAudio();
    let c: Call = {peer, name: who.name ?? '', avatar: who.avatar ?? 0, video, dir: 'out', state: 'ringing', sendVideo: video};
    current = c;
    showCall();
    growFrom(peer);
    try {
        if(!await getMedia(c))
            return;
    } catch(e) {
        endCall(messageOf(e));
        return;
    }
    let r: ReturnType<typeof readTicket>;
    try {
        r = readTicket(await api('POST', 'calls', {to: peer, video}));
    } catch(e) {
        if(current !== c)
            return;
        if(statusOf(e) === 409 && await answerTheirs(c))
            return;
        if(current !== c)
            return;
        if(statusOf(e) === 409) {
            setStatus(t('{name} is on another call', {name: shown(c.name, peer)}));
            setTimeout(() => current === c && endCall(), 2500);
        } else {
            endCall(messageOf(e));
        }
        refreshHistory();
        return;
    }
    if(current !== c) {
        api('POST', `calls/${r.id}/cancel`).catch(() => {});
        return;
    }
    Object.assign(c, {id: r.id, group: r.group, token: r.token});
    setStatus(t('Ringing…'));
    tone('ringback');
    for(let ev of c.early || []) {
        if(ev.id === r.id)
            handleEvent(ev);
    }
    refreshHistory();
}

/** Busy because they're calling us at the same moment: calling them was our answer, so this call
 *  becomes theirs. False if they aren't. */
async function answerTheirs(c: Call): Promise<boolean> {
    let theirs = (await api('GET', 'calls').then(readHistory).catch((): HistoryEntry[] => [])).find(h => h.peer === c.peer && h.direction === 'in' && h.status === 'ringing');
    if(!theirs || current !== c)
        return false;
    // Whoever chose video shows theirs, as after turning the camera on in a voice call.
    Object.assign(c, {id: theirs.id, dir: 'in', state: 'connecting', video: c.video || theirs.video});
    dismissIncoming(theirs.id);
    setStatus(t('Connecting…'));
    $('hangup').setAttribute('aria-label', t('End call'));
    updateControls();
    native('callState', 'incall', c.video);
    await answer(c);
    return true;
}

/** Tells the server we answer the call, and joins it. */
async function answer(c: Call) {
    try {
        let r = readTicket(await api('POST', `calls/${c.id}/accept`));
        if(current !== c) {
            api('POST', `calls/${c.id}/end`).catch(() => {});
            return;
        }
        Object.assign(c, {group: r.group, token: r.token});
        joinCall();
    } catch(e) {
        if(current === c)
            endCall(statusOf(e) === 404 || statusOf(e) === 409 ? t('This call has already ended.') : messageOf(e));
    }
    refreshHistory();
}

async function accept(call: IncomingCall, video: boolean) {
    if(current)
        return;
    unlockAudio();
    dismissIncoming(call.id);
    let c: Call = {id: call.id, peer: call.from, name: call.name, avatar: call.avatar, video: call.video, dir: 'in', state: 'connecting', sendVideo: video && call.video};
    current = c;
    showCall();
    try {
        if(!await getMedia(c))
            return;
    } catch(e) {
        if(current === c)
            endCall(messageOf(e));
        refreshHistory();
        return;
    }
    await answer(c);
}

function closeConnection() {
    if(sc) {
        let conn = sc;
        sc = null;
        conn.close();
    }
}

/** Joins the call's group, publishes our media and asks for the peer's. */
function joinCall() {
    let c = current;
    let group = c?.group;
    if(!c || !group)
        return;
    closeConnection();
    let conn = new ServerConnection();
    sc = conn;
    conn.onconnected = () => {
        conn.join(group, me, {type: 'token', token: c.token ?? ''}).catch(e => console.error(e));
    };
    conn.onjoined = (kind, _group, _permissions, _status, _data, error, message) => {
        if(sc !== conn || current !== c)
            return;
        if(kind === 'fail' && message === 'too many connections') {
            // This account's connections from before a network change count until the server
            // drops them (within a minute): try again, less often, while the call lasts.
            closeConnection();
            c.refusals = (c.refusals || 0) + 1;
            c.retry = setTimeout(() => current === c && joinCall(), Math.min(1000 * 2 ** c.refusals, 5000));
        } else if(kind === 'fail') {
            hangup(t("Couldn't join the call: {error}", {error: message || error || ''}));
        } else if(kind === 'join') {
            c.refusals = 0;
            publish(conn);
            publishScreen(conn);
            // A shared screen reaches voice calls too.
            // Video in a voice call too: it comes once someone turns their camera on.
            conn.request({'': ['audio', 'video'], screenshare: ['video']});
            sendCamera(conn);
        }
    };
    conn.onusermessage = (id, _dest, username, _time, _privileged, kind, _error, value) => {
        // The server passes on messages without a sender: nobody to name.
        if(sc !== conn || current !== c || !id || !username)
            return;
        let said = isRecord(value) ? value : {};
        if(kind === 'camera') {
            (c.cameraOff ||= new Map<string, boolean>()).set(id, !said.on);
            renderStage();
        } else if(kind === 'status') {
            gotStatus(id, username, value);
        } else if(kind === 'screen-request') {
            if(said.to === me)
                askedForScreen(username);
        } else if(kind === 'screen-asked') {
            if(said.to === me && c.screenAsk && c.screenAsk.peer === username)
                waitForScreen(c, username, true);
        } else if(kind === 'screen-reply') {
            if(said.to === me) {
                stopWaiting(c);
                toast(t(said.why === 'declined' ? '{name} said not now' : "{name} can't share their screen from this device",
                    {name: nameIn(c, username)}));
            }
        } else if(kind === 'draw') {
            gotDrawing(conn, id, username, said);
        } else if(kind === 'draw-off') {
            // once a call each: they can't see what we draw
            if(!(c.drawOffShown ||= new Set<string>()).has(id)) {
                c.drawOffShown.add(id);
                let why = said.why;
                toast(t(why === 'permission' ? "{name} can't see your drawing yet: their phone must let 2gether display over other apps" :
                    why === 'update' ? '{name} needs the latest 2gether app to see your drawing' : "{name} can't see your drawing on this device",
                    {name: nameIn(c, username)}));
            }
        }
    };
    // Everyone in the call's group: anyone the server doesn't count in the call is named under it.
    conn.onuser = () => sc === conn && current === c && renderAlerts();
    conn.ondownstream = s => {
        // they (re)joined: tell them how our camera, connection and battery are
        sendCamera(conn);
        sendStatus(conn);
        s.ondowntrack = () => gotRemote(s);
        s.onclose = replace => {
            if(replace || current !== c || !c.remotes || c.remotes.get(s.id) !== s)
                return;
            c.remotes.delete(s.id);
            if(c.remotes.size === 0 && c.state === 'active' && !(c.members || []).some(m => m.state === 'ringing'))
                setStatus(t('Reconnecting…'));
            renderStage();
        };
        s.onerror = e => console.warn(e);
    };
    conn.onerror = e => console.warn(e);
    conn.onclose = () => {
        if(sc !== conn)
            return;
        sc = null;
        // A dropped network: rejoin while the call lasts (the token is valid until it ends).
        if(current === c && c.state !== 'ended') {
            setStatus(t('Reconnecting…'));
            c.retry = setTimeout(() => current === c && joinCall(), 2000);
        }
    };
    conn.connect(GALENE_WS);
}

/** A camera sends at most 1 Mbit/s, enough for a face in 720p. More hardly looks better, costs
 *  mobile data, and when a connection suddenly gets slow, everything sent too fast has to arrive
 *  first, with the sound behind it: at 1.5 Mbit/s the call was late by twice as much. */
const CAMERA_ENCODINGS = [{maxBitrate: 1000000}];

function publish(conn: ServerConnection) {
    if(!localStream)
        return;
    let up = conn.newUpStream();
    up.label = 'camera';
    up.setStream(localStream);
    up.onerror = e => console.warn(e);
    for(let t of localStream.getTracks()) {
        let init: RTCRtpTransceiverInit = {direction: 'sendonly', streams: [localStream]};
        if(t.kind === 'audio')
            preferRed(up.pc.addTransceiver(t, init));
        else
            preferBestVideo(up.pc.addTransceiver(t, {...init, sendEncodings: CAMERA_ENCODINGS}));
    }
}

/** Video in the best codec this phone can send: AV1, then VP9, then VP8. The server answers
 *  in the offer's order, and keeps only those it takes. */
function preferBestVideo(transceiver: RTCRtpTransceiver) {
    try {
        let canSend = (RTCRtpSender.getCapabilities('video')?.codecs ?? []).map(c => c.mimeType.toLowerCase());
        let rank = (c: RTCRtpCodec) => {
            let i = ['video/av1', 'video/vp9', 'video/vp8'].indexOf(c.mimeType.toLowerCase());
            return i < 0 || !canSend.includes(c.mimeType.toLowerCase()) ? 3 : i;
        };
        let codecs = RTCRtpReceiver.getCapabilities('video')?.codecs ?? [];
        transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)));
    } catch(e) {
        console.warn(e);
    }
}

/** Audio with redundancy (RED) first: each packet also carries the previous bit of speech, so
 *  a lost packet doesn't make a gap. Plain Opus if the server doesn't take it. */
function preferRed(transceiver: RTCRtpTransceiver) {
    try {
        let codecs = RTCRtpReceiver.getCapabilities('audio')?.codecs ?? [];
        let red = codecs.filter(c => c.mimeType.toLowerCase() === 'audio/red');
        if(red.length)
            transceiver.setCodecPreferences([...red, ...codecs.filter(c => !red.includes(c))]);
    } catch(e) {
        console.warn(e);
    }
}

/** One entry of the browser's statistics. */
type Stats = Record<string, unknown>;
/** A stream's statistics as they are now: its sound's and its picture's. */
interface Playing {
    audio?: Stats;
    video?: Stats;
}
const isKind = (x: unknown): x is 'audio' | 'video' => x === 'audio' || x === 'video';
/** A number of the statistics; not every browser has every one. */
const num = (x: unknown): number => typeof x === 'number' ? x : NaN;

/** What we notice of each stream: when its picture last moved, when it was last heard, when its person
 *  last talked, and what we say over the picture while it stands still. */
const watched = new WeakMap<Stream, {movedAt: number, heardAt: number, talked: number, still: string}>();

function gotRemote(s: Stream) {
    let c = current;
    if(!c)
        return;
    c.remotes ||= new Map<string, Stream>();
    if(c.remotes.get(s.id) !== s) {
        c.remotes.set(s.id, s);
        keepLipSync(c, s);
    }
    if(c.state !== 'active') {
        c.state = 'active';
        native('audioRoutes');
        watchStatus(c);
        stopTone();
        startTimer(c);
        if(c.dir === 'out')
            navigator.vibrate?.(80); // they answered: felt with the phone at the ear
        $('hangup').setAttribute('aria-label', t('End call'));
    }
    if(s.label === 'screenshare')
        stopWaiting(c);
    setStatus('');
    renderStage();
}

/** Lips and sound together again soon after a connection got slow. The sound then waits up to a
 *  second longer than the picture, and Chrome moves the two together by 80 ms a second at most.
 *  Here the picture is held back at once, to within MARGIN of the sound, and let go as the sound
 *  catches up; Chrome does the rest. Never the sound: that would make people talk over each other. */
function keepLipSync(c: Call, s: Stream) {
    const MARGIN = 60, FAR = 150;
    watched.set(s, {movedAt: Date.now(), heardAt: Date.now(), talked: 0, still: ''});
    let shownBefore: Stats | undefined, before: Stats | undefined, heard: Stats | undefined;
    let held = 0, aheadBefore = 0, busy = false, wait = 0;
    let timer = setInterval(async () => {
        if(current !== c || !c.remotes || c.remotes.get(s.id) !== s) {
            clearInterval(timer);
            return;
        }
        let receiver = s.pc.getReceivers().find(r => r.track.kind === 'video');
        let group = $('call').classList.contains('group');
        if(!receiver && !group || busy)
            return;
        busy = true;
        let playing: Playing = {};
        try {
            for(let x of statsOf(await s.pc.getStats()))
                if(x.type === 'inbound-rtp' && isKind(x.kind))
                    playing[x.kind] = x;
        } catch(e) {
            console.warn(e);
        }
        busy = false;
        let {audio, video} = playing;
        checkStill(c, s, {audio: heard, video: shownBefore}, playing);
        shownBefore = video;
        if(group)
            showTalking(s, heard, audio);
        heard = audio;
        if(!receiver || !('jitterBufferTarget' in receiver))
            return;
        // When what is seen and heard now was recorded: the picture later than the sound is ahead.
        let ahead = num(video?.estimatedPlayoutTimestamp) - num(audio?.estimatedPlayoutTimestamp);
        let last = before;
        before = video;
        // In the first moment the readings jump: the lower of two starts it.
        let sure = Math.min(ahead, aheadBefore);
        aheadBefore = ahead;
        if(!last || !video || !(Math.abs(ahead) < 5000) || video.jitterBufferEmittedCount === last.jitterBufferEmittedCount)
            return; // not known yet, or the picture stands still
        if(wait > 0) {
            wait--;
            return;
        }
        if(!held && !(sure > FAR))
            return;
        let delay = held || 1000 * (num(video.jitterBufferDelay) - num(last.jitterBufferDelay)) /
            (num(video.jitterBufferEmittedCount) - num(last.jitterBufferEmittedCount));
        let next = Math.min(Math.max(delay + (held ? ahead : sure) - MARGIN, 0), 2000);
        if(next > held + FAR)
            wait = 2; // until it shows in the readings, or the same step would be taken twice
        held = next;
        if(held < 50)
            held = 0;
        receiver.jitterBufferTarget = held || null;
    }, 500);
}

/** Their picture stands still for a few seconds though their camera is on: it's blurred, and says
 *  why, also while the name and buttons are hidden. Without sound too, it's the connection (ours or
 *  theirs); with sound, only the picture is missing. Not a shared screen, which may well stand still. */
function checkStill(c: Call, s: Stream, before: Playing, now: Playing) {
    const STILL = 2500, SILENT = 1000;
    let time = Date.now(), w = watched.get(s);
    if(!w)
        return;
    if(now.audio?.packetsReceived !== before.audio?.packetsReceived)
        w.heardAt = time;
    if(now.video?.framesDecoded !== before.video?.framesDecoded || document.hidden || s.label === 'screenshare' ||
       !s.stream?.getVideoTracks().length || c.cameraOff?.get(s.source ?? ''))
        w.movedAt = time;
    let still = time - w.movedAt < STILL ? '' : t(time - w.heardAt < SILENT ? 'Waiting for the picture…' : 'Weak connection…');
    if(still !== w.still) {
        w.still = still;
        showStill();
    }
}

/** The tiles of a call of more people. */
const tiles = () => findAll($('grid'), '.tile', HTMLElement);

function showStill() {
    let streams = [...(current?.remotes?.values() ?? [])], group = $('call').classList.contains('group');
    let stillOf = (s: Stream | undefined) => s && watched.get(s)?.still || '';
    let still = group ? '' : stillOf(streams[0]);
    $('call').classList.toggle('still', !!still);
    $('still').textContent = still;
    for(let tile of tiles()) {
        let still = stillOf(streams.find(x => tile.dataset.key === 's:' + x.id));
        tile.classList.toggle('still', !!still);
        tile.dataset.still = still;
    }
}

/** A ring around whoever is talking in a call of more people: how loud they were between two
 *  readings, kept over the pauses between words. */
function showTalking(s: Stream, before: Stats | undefined, now: Stats | undefined) {
    const LOUD = .01, PAUSE = 900;
    let w = watched.get(s);
    if(!w)
        return;
    if(Math.sqrt((num(now?.totalAudioEnergy) - num(before?.totalAudioEnergy)) / (num(now?.totalSamplesDuration) - num(before?.totalSamplesDuration))) > LOUD)
        w.talked = Date.now();
    let tile = tiles().find(x => x.dataset.key === 's:' + s.id);
    tile?.classList.toggle('talking', Date.now() - w.talked < PAUSE && s.label !== 'screenshare');
}

/**
 * Who we see.  Two people: the other's video full screen (#remote-video), as always.  More, or
 * someone being added: a tile each (#grid), with their picture when there's no video, and the
 * people ringing.
 */
function renderStage() {
    let c = current;
    if(!c)
        return;
    let streams = [...(c.remotes?.values() ?? [])];
    let isScreen = (s: Stream) => s.label === 'screenshare';
    let others = (c.members || []).filter(m => m.username !== me);
    let group = others.length > 1 || streams.length > 1;
    let cameraOff = (s: Stream) => !!c.cameraOff?.get(s.source ?? '');
    $('call').classList.toggle('group', group);
    let v = $video('remote-video');
    if(!group) {
        clearGrid();
        $('call').classList.remove('has-screen');
        let s = streams[0];
        let stream = s ? s.stream : null;
        if(v.srcObject !== stream) {
            v.srcObject = stream;
            if(stream)
                v.play().catch(() => {});
        }
        c.peerCameraOff = !!s && cameraOff(s);
        // Back to two people: the other may not be the one we called.
        let other = others[0];
        if(other && other.username !== c.peer) {
            Object.assign(c, {peer: other.username, name: other.name, avatar: other.avatar});
            setCallPicture(shown(c.name, c.peer), c.peer, c.avatar);
        }
        $('call-name').textContent = shown(c.name, c.peer);
        updateControls();
        renderAlerts();
        showStill();
        return;
    }
    if(v.srcObject)
        v.srcObject = null;
    let grid = $('grid'), keep = new Set<string | undefined>();
    let tileFor = (key: string, m: Person): [HTMLElement, string] => {
        let tile = tiles().find(x => x.dataset.key === key);
        if(!tile) {
            let made = tile = el('div', 'tile');
            made.dataset.key = key;
            let video = el('video');
            video.autoplay = true;
            video.playsInline = true;
            let pic = el('span', 'avatar tile-avatar');
            pic.setAttribute('aria-hidden', 'true');
            made.append(video, pic, el('span', 'tile-name'));
            draggable(made, () => made.classList.contains('float'), () => nextFloatSize(made)); // a screen's tile draws instead: drawOn
            grid.append(made);
        }
        let label = shown(m.name, m.username), pic = find(tile, '.tile-avatar', HTMLElement);
        if(pic.dataset.for !== `${label}:${m.avatar}`) {
            pic.dataset.for = `${label}:${m.avatar}`;
            setAvatar(pic, label, m.username, m.avatar);
        }
        keep.add(key);
        return [tile, label];
    };
    for(let s of streams) {
        let m: Person = others.find(o => o.username === s.username) || // a call between two has no member list
            (s.username === c.peer ? {username: c.peer, name: c.name, avatar: c.avatar} : {username: s.username ?? '', name: '', avatar: 0});
        let [tile, label] = tileFor('s:' + s.id, m);
        let video = find(tile, 'video', HTMLVideoElement);
        if(video.srcObject !== s.stream) {
            video.srcObject = s.stream;
            video.play().catch(() => {});
        }
        let screen = isScreen(s);
        find(tile, '.tile-name', HTMLElement).textContent = screen ? t("{name}'s screen", {name: label}) : label;
        tile.classList.toggle('screen', screen);
        if(screen) {
            tile.dataset.source = s.source ?? '';
            if(!tile.querySelector('canvas.drawing'))
                drawOn(tile);
            if(!c.drawHint) {
                c.drawHint = true;
                toast(t("Draw on {name}'s screen to point at things", {name: label}));
            }
        }
        tile.classList.toggle('no-video', !s.stream?.getVideoTracks().length || (!screen && (!c.video || cameraOff(s))));
        tile.classList.remove('ringing');
    }
    for(let m of others.filter(o => o.state === 'ringing')) {
        let [tile, label] = tileFor('r:' + m.username, m);
        find(tile, '.tile-name', HTMLElement).textContent = t('Ringing {name}…', {name: label});
        tile.classList.add('no-video', 'ringing');
    }
    for(let tile of tiles())
        if(!keep.has(tile.dataset.key)) {
            find(tile, 'video', HTMLVideoElement).srcObject = null;
            tile.remove();
        }
    let n = grid.children.length;
    // A shared screen as large as it gets; the people in a row under it.
    let screens = grid.querySelectorAll('.tile.screen').length;
    $('call').classList.toggle('has-screen', screens > 0);
    // One other person: the screen takes it all, their camera small in the corner instead of the self view.
    for(let tile of tiles())
        tile.classList.toggle('float', screens > 0 && n - screens === 1 && !tile.classList.contains('screen'));
    grid.style.setProperty('--others', String(Math.max(1, n - screens)));
    grid.style.setProperty('--cols', n <= 2 ? '1' : '2');
    grid.style.setProperty('--cols-wide', n <= 1 ? '1' : n <= 4 ? '2' : '3');
    let names = others.filter(o => o.state === 'joined').map(o => shown(o.name, o.username));
    $('call-name').textContent = names.join(', ') || shown(c.name, c.peer);
    updateControls();
    renderAlerts();
    showStill();
}

function clearGrid() {
    for(let tile of tiles()) {
        find(tile, 'video', HTMLVideoElement).srcObject = null;
        tile.remove();
    }
}

function startTimer(c: Call) {
    let t0 = c.since = Date.now();
    let tick = () => { $('call-timer').textContent = duration((Date.now() - t0) / 1000); };
    tick();
    $('call-timer').hidden = false;
    clearInterval(timer);
    timer = setInterval(tick, 1000);
}

let detailsTimer: number | undefined;
/** Per stats report: the last bytes and packets seen, for rates over the last second. */
const detailsPrev = new Map<unknown, {bytes: number, ts: number, lost: number, got: number}>();

$('call-timer').onclick = () => showDetails(!!$('call-details').hidden);

/** The call's details under the timer (codecs, picture, rates, loss, connection), updated
 *  every second while shown. */
function showDetails(on: boolean) {
    $('call-details').hidden = !on;
    $('call-timer').setAttribute('aria-expanded', String(on));
    clearInterval(detailsTimer);
    detailsTimer = undefined;
    detailsPrev.clear();
    if(on) {
        $('call-details').textContent = t('Connecting…');
        updateDetails();
        detailsTimer = setInterval(updateDetails, 1000);
    }
}

interface MediaLine {
    codec: string;
    w?: number;
    h?: number;
    fps?: number;
    rate?: number;
    loss?: number;
}
interface MediaStats {
    audio?: MediaLine;
    video?: MediaLine;
    rtt?: number;
    relay?: boolean;
}

/** One peer connection's media, by kind, from [type] ('outbound-rtp' or 'inbound-rtp')
 *  reports, and its round trip and whether it goes through the TURN relay. */
async function mediaStats(pc: RTCPeerConnection, type: 'outbound-rtp' | 'inbound-rtp'): Promise<MediaStats> {
    let stats = statsOf(await pc.getStats()), byId = new Map(stats.map(x => [x.id, x])), r: MediaStats = {};
    let known = (x: unknown) => typeof x === 'number' ? x : undefined;
    for(let x of stats) {
        if(x.type !== type || !isKind(x.kind))
            continue;
        let bytes = num(type === 'inbound-rtp' ? x.bytesReceived : x.bytesSent), ts = num(x.timestamp);
        let p = detailsPrev.get(x.id);
        detailsPrev.set(x.id, {bytes, ts, lost: num(x.packetsLost), got: num(x.packetsReceived)});
        let name = optText(byId.get(x.codecId)?.mimeType).split('/')[1] ?? '?';
        let m: MediaLine = {codec: name.toLowerCase() === 'opus' ? 'Opus' : name.toLowerCase() === 'red' ? 'RED' : name,
                            w: known(x.frameWidth), h: known(x.frameHeight), fps: known(x.framesPerSecond)};
        if(p && ts > p.ts)
            m.rate = (bytes - p.bytes) * 8000 / (ts - p.ts);
        if(p && type === 'inbound-rtp') {
            let lost = Math.max(0, num(x.packetsLost) - p.lost), got = num(x.packetsReceived) - p.got;
            m.loss = lost + got > 0 ? lost / (lost + got) : 0;
        }
        r[x.kind] = m;
    }
    for(let x of stats) {
        // What we send: the loss the server reports back.
        let sent = x.type === 'remote-inbound-rtp' && isKind(x.kind) && r[x.kind];
        if(sent)
            sent.loss = known(x.fractionLost);
        if(x.type === 'transport' && x.selectedCandidatePairId) {
            let pair = byId.get(x.selectedCandidatePairId);
            r.rtt = known(pair?.currentRoundTripTime);
            r.relay = byId.get(pair?.localCandidateId)?.candidateType === 'relay';
        }
    }
    return r;
}

function rateText(bps: number) {
    return bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} Mb/s` : `${Math.round(bps / 1000)} kb/s`;
}

/** "AV1 1280×720 30 fps 1.2 Mb/s", the same for audio, and the worst loss. */
function mediaParts(m: MediaStats) {
    let parts: string[] = [], loss = 0;
    for(let kind of ['video', 'audio'] as const) {
        let x = m[kind];
        if(!x)
            continue;
        parts.push([x.codec, x.w && `${x.w}×${x.h}`, x.fps && `${Math.round(x.fps)} fps`,
                    x.rate != null && rateText(x.rate)].filter(Boolean).join(' '));
        loss = Math.max(loss, x.loss || 0);
    }
    if(loss >= 0.001)
        parts.push(t('{n}% lost', {n: digits((loss * 100).toFixed(1))}));
    return parts;
}

function detailLine(label: string, parts: string[]) {
    let p = el('p', '', label + ': ');
    parts.forEach((s, i) => {
        if(i)
            p.append(' · ');
        p.append(el('bdi', '', s));
    });
    return p;
}

async function updateDetails() {
    let c = current;
    if(!c || !sc)
        return;
    let lines: [string, string[]][] = [], conn: MediaStats | undefined;
    for(let up of Object.values(sc.up)) {
        let m = await mediaStats(up.pc, 'outbound-rtp');
        conn ||= m;
        lines.push([t('You'), mediaParts(m)]);
    }
    for(let s of Object.values(sc.down)) {
        let m = await mediaStats(s.pc, 'inbound-rtp');
        conn ||= m;
        let who = (c.members || []).find(o => o.username === s.username);
        lines.push([s.username === c.peer ? shown(c.name, c.peer) : shown(who?.name, s.username ?? ''), mediaParts(m)]);
    }
    if(current !== c || $('call-details').hidden || !lines.length)
        return;
    let box = $('call-details');
    box.textContent = '';
    for(let [label, parts] of lines)
        box.append(detailLine(label, parts));
    if(conn && conn.rtt != null)
        box.append(detailLine(t('Connection'), [t(conn.relay ? 'through the relay' : 'direct'),
            t('round trip {ms} ms', {ms: digits(Math.round(conn.rtt * 1000))})]));
}

/** Leaves the call screen; the server is told by hangup(), or already knows. */
function endCall(reason?: string) {
    let c = current;
    if(!c)
        return;
    hideToast(); // about the call
    stopScreenShare();
    clearInterval(c.statusTimer);
    c.state = 'ended';
    current = null;
    clearTimeout(c.retry);
    clearInterval(timer);
    timer = undefined;
    showDetails(false);
    stopTone();
    closeConnection();
    stopStream(localStream);
    localStream = null;
    $video('remote-video').srcObject = null;
    $video('local-video').srcObject = null;
    clearGrid();
    $dialog('call-menu').close();
    $dialog('add-person-dialog').close();
    $dialog('audio-dialog').close();
    // Left open, these would keep the page under them from reacting.
    $dialog('share-dialog').close();
    $dialog('confirm-dialog').close();
    audioRoutes = null;
    updateAudioButton();
    $('waiting').hidden = true;
    $('call-alerts').hidden = true;
    $('call').hidden = true;
    native('callState', 'idle', c.video);
    if(reason === ENDED.ended.in && c.since && !c.wasGroup)
        showOver(c);
    else if(reason)
        toast(reason);
    refreshHistory();
    let next = incoming.values().next().value;
    if(next)
        showIncoming(next);
}

function hangupAction(c: Call) {
    if(c.dir === 'out' && c.state === 'ringing')
        return 'cancel';
    return 'end';
}

function hangup(reason?: string) {
    let c = current;
    if(!c)
        return;
    let over = c.id ? api('POST', `calls/${c.id}/${hangupAction(c)}`).catch(() => {}) : undefined;
    endCall(reason);
    return over;
}

/* After a call between two: their photo and how long it took, for a few seconds. Hung up by
   accident? For a while, one tap calls again. */
const OVER_MS = 5000, AGAIN_MS = 10000;
let againTimer: number | undefined;

/** [again]: calls them again, for who hung up. */
function showOver(c: Call, again?: () => void) {
    hideAgain();
    let label = shown(c.name, c.peer);
    setAvatar($('again-avatar'), label, c.peer, c.avatar);
    let seconds = (Date.now() - (c.since ?? Date.now())) / 1000;
    $('again-text').textContent = seconds < 60 ? `${t('Call ended')}\n${took(seconds)}` :
        t('You talked for {time}', {time: took(seconds, 'long')});
    setIcon(find($('again-call'), 'svg', SVGElement), c.video ? 'video' : 'phone');
    $('again-call').hidden = !again;
    $('again-call').onclick = again ?? null;
    // Someone who isn't a contact yet. Not in simple mode, where others look after the contacts.
    let add = !simple && contactsLoaded && !contacts.some(x => x.username === c.peer);
    $('again-add').hidden = !add;
    $('again-add').onclick = () => {
        $('again-add').hidden = true;
        offerContact(c.peer, label);
    };
    $('again').hidden = false;
    wobble($('again'), 'pop-in');
    againTimer = setTimeout(hideAgain, again || add ? AGAIN_MS : OVER_MS);
}

/** The call's buttons are felt when pressed (Android). */
const felt = () => navigator.vibrate?.(25);

$('hangup').onclick = () => {
    let c = current;
    let over = hangup();
    felt(); // after it: the end of a call stops all vibrating
    // Not from a call of more people: it goes on without us, and this would be another one.
    if(!c || !c.since || c.wasGroup || !$('incoming').hidden)
        return;
    showOver(c, async () => {
        hideAgain();
        await over; // the server would still find them busy with the old call
        startCall(c.peer, c.video, c);
    });
};

function hideAgain() {
    clearTimeout(againTimer);
    $('again').hidden = true;
}
$('again-close').onclick = hideAgain;

// Tapping the other side's video hides the name and buttons; tapping again brings them back, with
// the self view's wobble.
$video('remote-video').onclick = $('grid').onclick = () => {
    if(!$('call').classList.toggle('bare'))
        for(let b of findAll($('call'), '.call-controls .round, .call-top .round', HTMLElement))
            wobble(b, 'wobble');
};

// Adding someone: a contact who isn't in the call; it rings for them.
$('add-person').onclick = () => {
    let c = current;
    if(!c || c.state !== 'active')
        return;
    let inCall = new Set([me, c.peer, ...(c.members || []).map(m => m.username)]);
    let choices = contacts.filter(x => joined(x) && !inCall.has(x.username))
        .sort((a, b) => (Number(b.online) - Number(a.online)) || shown(a.name, a.username).localeCompare(shown(b.name, b.username)));
    let ul = $('add-person-list');
    ul.textContent = '';
    for(let x of choices) {
        let label = shown(x.name, x.username);
        let b = el('button', 'row pick');
        b.type = 'button';
        b.dataset.username = x.username;
        let main = el('span', 'row-main'), sub = el('span', 'row-sub' + (x.online ? ' online' : ''));
        sub.append(el('span', '', presenceText(x)));
        main.append(rowTitle(x.name, x.username), sub);
        b.append(avatar(label, x.username, x.avatar, x.online), main);
        b.onclick = async () => {
            $dialog('add-person-dialog').close();
            try {
                await api('POST', `calls/${c.id}/add`, {to: x.username});
                toast(t('Ringing {name}…', {name: label}));
            } catch(e) {
                toast(statusOf(e) === 409 && messageOf(e) === translate('busy') ? t('{name} is on another call', {name: label}) : messageOf(e));
            }
        };
        let li = el('li');
        li.append(b);
        ul.append(li);
    }
    $('add-person-empty').hidden = choices.length > 0;
    openDialog($dialog('add-person-dialog'));
};

// The self view (and the other's camera over a shared screen) can be dragged; it settles in the nearest corner.
function draggable(v: HTMLElement, can: () => boolean, tap: () => void, twin?: HTMLElement) {
    let start: {x: number, y: number} | null = null;
    v.onclick = e => can() && e.stopPropagation(); // not a tap on the call (that hides the buttons)
    v.onpointerdown = e => {
        if(!can())
            return;
        start = {x: e.clientX, y: e.clientY};
        v.setPointerCapture(e.pointerId);
        v.style.transition = 'none';
    };
    v.onpointermove = e => {
        if(start)
            v.style.translate = `${e.clientX - start.x}px ${e.clientY - start.y}px`;
    };
    v.onpointerup = v.onpointercancel = e => {
        if(!start)
            return;
        let moved = Math.hypot(e.clientX - start.x, e.clientY - start.y);
        start = null;
        if(moved < 10) {
            v.style.translate = '';
            v.style.transition = '';
            tap();
            return;
        }
        let r = v.getBoundingClientRect();
        v.dataset.corner = (r.top + r.height / 2 < innerHeight / 2 ? 't' : 'b') +
            (r.left + r.width / 2 < innerWidth / 2 ? 'l' : 'r');
        v.style.translate = '';
        // Glide from where it was dropped into the corner.
        let to = v.getBoundingClientRect();
        v.style.translate = `${r.left - to.left}px ${r.top - to.top}px`;
        v.getBoundingClientRect();
        v.style.transition = '';
        v.style.translate = '';
        if(twin)
            twin.dataset.corner = v.dataset.corner;
    };
}

// A tap on the self view makes it big, then just your picture (or initials), then small again,
// each change with a wobble that shows where it went.
let selfTimer: number | undefined;
function wobble(e: HTMLElement, name: 'wobble' | 'pop-in') {
    // It grows out of its corner. Not the self view: its mirror flip turns about the same origin.
    if(e.id === 'self-icon' || e.classList.contains('float')) {
        let c = e.dataset.corner || (document.dir === 'rtl' ? 'tl' : 'tr');
        e.style.transformOrigin = (c[0] === 'b' ? 'bottom ' : 'top ') + (c[1] === 'l' ? 'left' : 'right');
    }
    e.classList.remove('wobble', 'pop-in');
    void e.offsetWidth; // restart the animation
    e.classList.add(name);
}
function nextSelfSize() {
    let call = $('call'), v = $video('local-video'), i = $('self-icon');
    clearTimeout(selfTimer);
    v.classList.remove('to-icon');
    let now = call.dataset.self || 'small';
    if(now === 'big') {
        // Shrink into a circle first, then become the picture.
        v.classList.add('to-icon');
        selfTimer = setTimeout(() => {
            v.classList.remove('to-icon');
            call.dataset.self = 'icon';
            wobble(i, 'pop-in');
        }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220);
        return;
    }
    call.dataset.self = now === 'small' ? 'big' : 'small';
    wobble(v, now === 'icon' ? 'pop-in' : 'wobble');
}
/** The same for the other's camera over their shared screen; its tile has the picture in it. */
function nextFloatSize(tile: HTMLElement) {
    let call = $('call'), now = call.dataset.float || 'small';
    call.dataset.float = now === 'small' ? 'big' : now === 'big' ? 'icon' : 'small';
    wobble(tile, 'wobble');
}
const notPreview = () => !$('call').classList.contains('preview');
draggable($video('local-video'), notPreview, nextSelfSize, $('self-icon'));
draggable($('self-icon'), notPreview, nextSelfSize, $video('local-video'));

$('mute').onclick = () => {
    felt();
    let t = localStream?.getAudioTracks()[0];
    if(t)
        t.enabled = !t.enabled;
    updateControls();
};

/* The flashlight, while the back camera is on (where the phone and the browser have it). */
const hasTorch = (v: MediaStreamTrack | undefined) => !!v && v.enabled && current?.facing === 'environment' && !!v.getCapabilities?.().torch;
/** The camera whose flashlight is on. */
let torchOn: MediaStreamTrack | null = null;

async function setTorch(on: boolean) {
    let v = localStream?.getVideoTracks()[0];
    if(!v)
        return;
    try {
        await v.applyConstraints({advanced: [{torch: on}]});
        torchOn = on ? v : null;
    } catch(e) {
        console.warn(e);
        toast(t("The flashlight didn't turn on."));
    }
    updateControls();
}
$('torch').onclick = () => setTorch(!torchOn || torchOn !== localStream?.getVideoTracks()[0]);

/** Chromium learns what a camera can do a moment after it starts. */
function lookForTorch() {
    for(let ms of [500, 1500, 3000])
        setTimeout(updateControls, ms);
}

$('camera').onclick = async () => {
    felt();
    let v = localStream?.getVideoTracks()[0];
    if(v && torchOn === v)
        await setTorch(false); // it would stay on with the camera only paused
    if(v)
        v.enabled = !v.enabled;
    else if(!await addCamera())
        return;
    sendCamera(sc);
    updateControls();
};

/** A voice call's camera, turned on: sent from now on (the connection renegotiates by itself, and
 *  a reconnection publishes it with the rest), and the sound goes from the earpiece to the
 *  speaker, as in a video call. */
async function addCamera() {
    let c = current;
    if(!c || !localStream)
        return false;
    let v: MediaStreamTrack | undefined;
    try {
        let s = await navigator.mediaDevices.getUserMedia({video: {facingMode: 'user', width: {ideal: 1280}, height: {ideal: 720}}});
        v = s.getVideoTracks()[0];
    } catch(e) {
        toast(t("Couldn't use the camera: {error}", {error: messageOf(e)}));
        return false;
    }
    if(!v || current !== c || !localStream) {
        v?.stop();
        return false;
    }
    localStream.addTrack(v);
    showSelf();
    motion(v);
    c.facing = 'user';
    let up = sc && Object.values(sc.up).find(u => u.label === 'camera');
    if(up)
        preferBestVideo(up.pc.addTransceiver(v, {direction: 'sendonly', streams: [localStream], sendEncodings: CAMERA_ENCODINGS}));
    native('callState', 'incall', true);
    let {routes = [], current: used} = audioRoutes ?? {}, speaker = routes.find(r => r.type === 'speaker');
    if(speaker && routes.find(r => r.id === used)?.type === 'earpiece')
        native('setAudioRoute', speaker.id);
    return true;
}

$('flip').onclick = async () => {
    let c = current;
    let old = localStream?.getVideoTracks()[0];
    if(!c || !old)
        return;
    let facing: Call['facing'] = c.facing === 'environment' ? 'user' : 'environment';
    let get = (video: true | MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({video});
    let deviceId = old.getSettings().deviceId;
    // Phones can't always open both cameras at once.
    old.stop();
    let stream: MediaStream | null = null;
    try {
        stream = await get({facingMode: {exact: facing}});
    } catch {
        // No camera facing that way (a laptop): take the next one, if any.
        let cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
        let next = cams[(cams.findIndex(d => d.deviceId === deviceId) + 1) % Math.max(cams.length, 1)];
        if(cams.length > 1 && next)
            stream = await get({deviceId: {exact: next.deviceId}}).catch(() => null);
        if(!stream) {
            toast(t('There is no other camera.'));
            stream = await get(deviceId ? {deviceId: {exact: deviceId}} : true).catch(() => null);
            facing = c.facing;
        }
    }
    let track = stream?.getVideoTracks()[0];
    if(current !== c || !localStream || !track) {
        stopStream(stream);
        return;
    }
    motion(track);
    localStream.removeTrack(old);
    localStream.addTrack(track);
    c.facing = facing;
    for(let up of Object.values(sc?.up ?? {}))
        for(let sender of up.pc.getSenders())
            if(sender.track === old)
                await sender.replaceTrack(track);
    showSelf();
    updateControls();
    lookForTorch();
};

/* ---------- where the call's sound goes (the Android and iOS apps) ---------- */

interface AudioRoute {
    id: string;
    /** 'earpiece', 'speaker', 'wired' or 'bluetooth'. */
    type: string;
    name: string;
}

/** From the app: the ways out for the sound, and the ID of the one in use. */
let audioRoutes: {routes: AudioRoute[], current: string} | null = null;

const ROUTE_ICONS: Record<string, IconName | undefined> = {earpiece: 'phone', speaker: 'volume-2', wired: 'headphones', bluetooth: 'bluetooth'};

/** Called by the app when asked (TwogetherNative.audioRoutes()) and whenever the choice or the devices change. */
function nativeAudio(state: unknown) {
    audioRoutes = current && isRecord(state) && Array.isArray(state.routes) ? {
        routes: asList(state.routes, x => {
            let o = asRecord(x);
            return {id: asText(o.id), type: asText(o.type), name: optText(o.name)};
        }),
        current: optText(state.current),
    } : null;
    updateAudioButton();
    if($dialog('audio-dialog').open) {
        if(audioRoutes && audioRoutes.routes.length > 1)
            fillAudioDialog();
        else
            $dialog('audio-dialog').close();
    }
}

function routeName(r: Pick<AudioRoute, 'type' | 'name'>) {
    return r.type === 'earpiece' ? t('Phone') : r.type === 'speaker' ? t('Speaker') : r.type === 'wired' ? t('Headphones') : r.name || t('Bluetooth');
}

/** The sound's way out now. While our camera is off, a button where Flip would be: Speaker, on or
 *  off, or with more than two ways out (headphones, Bluetooth) the one in use, which opens the choice.
 *  While it's on, the choice is in the ⋮ menu. */
function updateAudioButton() {
    let b = $('audio-route'), speaker = $('speaker'), s = audioRoutes;
    let several = !!current && !!s && s.routes.length > 1;
    speaker.hidden = !several || !$('flip').hidden;
    b.hidden = !several || !speaker.hidden;
    let cur = s?.routes.find(r => r.id === s.current) ?? s?.routes[0];
    if(several && cur) {
        let label = t('Audio output: {name}', {name: routeName(cur)}), sign = ROUTE_ICONS[cur.type] || 'volume-2';
        find(b, 'bdi', HTMLElement).textContent = label;
        setIcon(find(b, 'svg', SVGElement), sign);
        let other = otherRoute();
        speaker.setAttribute('aria-label', other ? t('Speaker') : label);
        speaker.removeAttribute(other ? 'aria-haspopup' : 'aria-pressed');
        speaker.setAttribute(other ? 'aria-pressed' : 'aria-haspopup', other ? String(cur.type === 'speaker') : 'dialog');
        setIcon(find(speaker, 'svg', SVGElement), other ? 'volume-2' : sign);
        $('speaker-word').textContent = other ? t('Speaker') : routeName({type: cur.type, name: ''}); // not a headset's long name
    }
    updateMenu();
}

/** With only the speaker and one other way out: the one not in use. */
function otherRoute() {
    let {routes = [], current: id} = audioRoutes ?? {};
    return routes.length === 2 && routes.some(r => r.type === 'speaker') ? routes.find(r => r.id !== id) : undefined;
}

/** The ⋮ button at the top: there when its menu has something in it. */
function updateMenu() {
    let empty = findAll($dialog('call-menu'), '.pick', HTMLElement).every(b => b.hidden);
    $('call-menu-button').hidden = empty;
    if(empty && $dialog('call-menu').open)
        $dialog('call-menu').close();
}

$('call-menu-button').onclick = () => openDialog($dialog('call-menu'));
// It hangs from its button, without a ✕: a tap beside it closes it.
$dialog('call-menu').onclick = e => e.target === $dialog('call-menu') && $dialog('call-menu').close();
// Closed before the choice runs, so a dialog it opens keeps the focus.
$dialog('call-menu').addEventListener('click', e => e.target instanceof Element && e.target.closest('.pick') && $dialog('call-menu').close(), true);

function fillAudioDialog() {
    let ul = $('audio-list'), s = audioRoutes;
    ul.textContent = '';
    for(let r of s?.routes ?? []) {
        let on = r.id === s?.current;
        let b = el('button', 'pick');
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(on));
        let row = el('span', 'route');
        row.append(icon(ROUTE_ICONS[r.type] || 'volume-2'), el('bdi', '', routeName(r)));
        if(on)
            row.append(icon('check'));
        b.append(row);
        b.onclick = () => {
            $dialog('audio-dialog').close();
            native('setAudioRoute', r.id);
        };
        let li = el('li');
        li.setAttribute('role', 'none');
        li.append(b);
        ul.append(li);
    }
}

function chooseRoute() {
    if(!audioRoutes || audioRoutes.routes.length < 2)
        return;
    fillAudioDialog();
    openDialog($dialog('audio-dialog'));
}
$('audio-route').onclick = chooseRoute;
$('speaker').onclick = () => {
    felt();
    let other = otherRoute();
    if(other)
        native('setAudioRoute', other.id);
    else
        chooseRoute();
};

/* ---------- sharing the screen (view only) ---------- */

/** Desktop browsers, and the Android app, which captures the screen itself
 *  (TwogetherNative.startScreenShare): phone browsers and iPhones can't. */
function canShareScreen() {
    let n = window.TwogetherNative;
    if(n)
        return typeof n.startScreenShare === 'function';
    return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !/Android|iPhone|iPad/i.test(navigator.userAgent);
}

$('share-screen').onclick = async () => {
    let c = current;
    if(!c || c.state !== 'active')
        return;
    if(c.screen) {
        stopScreenShare();
        return;
    }
    // The app asks first (the small window); a browser's own picker is enough.
    if(window.TwogetherNative && !await shareDialog(c, t('Share your screen')))
        return;
    startSharing(c, false);
};

/**
 * Before sharing from the app, or when asked to: what they'll see, and whether the others stay in
 * a small window (picture-in-picture) while the screen is shared, off unless chosen: the window
 * would be in the shared screen too. Only the app (1.9.2+) can leave it out; browsers have none.
 */
function shareDialog(c: Call, title: string, asker?: string): Promise<boolean> {
    let d = $dialog('share-dialog'), n = window.TwogetherNative;
    let pip = !!n && typeof n.setSharingPip === 'function';
    let others = (c.members || []).filter(m => m.username !== me);
    $('share-title').textContent = title;
    $('share-avatar').hidden = !asker;
    if(asker) {
        let m = (c.members || []).find(o => o.username === asker);
        setAvatar($('share-avatar'), nameIn(c, asker), asker, asker === c.peer ? c.avatar : m?.avatar ?? 0);
    }
    $('share-pip-row').hidden = !pip;
    $input('share-pip').checked = false;
    $('share-pip-label').textContent = others.length > 1 ? t("Show the others' cameras in a small window") :
        t("Show {name}'s camera in a small window", {name: shown(c.name, c.peer)});
    d.returnValue = '';
    openDialog(d);
    find(d, '.dialog-close', HTMLElement).focus();
    return closing(d).then(v => {
        let yes = v === 'ok';
        if(yes && pip)
            native('setSharingPip', $input('share-pip').checked);
        return yes;
    });
}


/** Android asks the user, then sends the screen (see 'twogether-screen'); a browser shows its picker.
 *  [asked]: someone wants to see it, so the app asks Android for the whole screen, to follow along
 *  from app to app; on one's own, with Android's every choice (an app before 1.9.7 has only the first). */
async function startSharing(c: Call, asked: boolean) {
    if(current !== c || c.state !== 'active' || c.screen)
        return;
    if(window.TwogetherNative) {
        let choice = !asked && typeof window.TwogetherNative.startScreenShareWithChoice === 'function';
        native(choice ? 'startScreenShareWithChoice' : 'startScreenShare');
        return;
    }
    let stream: MediaStream;
    try {
        stream = await navigator.mediaDevices.getDisplayMedia({video: {frameRate: {ideal: 15, max: 30}}, audio: false});
    } catch(e) {
        if(!(e instanceof DOMException && e.name === 'NotAllowedError')) // the user said no
            toast(t("Couldn't share your screen: {error}", {error: messageOf(e)}));
        return;
    }
    shareScreen(c, stream);
}

/** Sends [stream] as the call's shared screen; [stop] cleans up its source. */
function shareScreen(c: Call, stream: MediaStream, stop?: () => void) {
    if(current !== c || c.screen) {
        stopStream(stream);
        if(stop)
            stop();
        return;
    }
    let track = stream.getVideoTracks()[0];
    // Text stays sharp: when the network can't keep up, fewer frames rather than a blurred screen.
    if(track) {
        track.contentHint = 'detail';
        track.onended = () => current === c && c.screen && c.screen.stream === stream && stopScreenShare(); // the browser's own "Stop sharing"
    }
    c.screen = {stream, stop};
    if(sc)
        publishScreen(sc);
    updateControls();
    announce(t("You're sharing your screen"));
}

function publishScreen(conn: ServerConnection) {
    let s = current?.screen;
    if(!s)
        return;
    let up = conn.newUpStream();
    up.label = 'screenshare';
    up.setStream(s.stream);
    up.onerror = e => console.warn(e);
    for(let track of s.stream.getVideoTracks())
        preferBestVideo(up.pc.addTransceiver(track, {direction: 'sendonly', streams: [s.stream]}));
    s.up = up;
}

function stopScreenShare() {
    let c = current, s = c?.screen;
    if(!c || !s)
        return;
    c.screen = null;
    if(s.up && s.up.sc)
        s.up.close();
    stopStream(s.stream);
    if(s.stop)
        s.stop();
    updateControls();
}

// The Android app's screen: JPEG frames (base64) over a message port, drawn on a canvas whose
// stream is sent; 'end' when the user stops sharing from Android's own controls.
window.addEventListener('message', e => {
    // Only the Android app sends it; in a browser, a window that opened this one could.
    let port = e.ports[0], c = current;
    if(e.data !== 'twogether-screen' || !port || !window.TwogetherNative)
        return;
    if(!c || c.state !== 'active' || c.screen) {
        port.close();
        native('stopScreenShare');
        return;
    }
    // In memory on an iPhone: iOS allows no work on the GPU while another app is in front, as when sharing.
    let canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', {willReadFrequently: !/Android/i.test(navigator.userAgent)});
    let stream = canvas.captureStream();
    let last: ImageBitmap | null = null, pending: string | null = null, busy = false;
    let draw = () => last && ctx?.drawImage(last, 0, 0);
    // A frame now and then even when the screen is still, so people who join get a picture.
    let keep = setInterval(draw, 1000);
    let decode = async () => {
        busy = true;
        while(pending) {
            let data = pending;
            pending = null;
            try {
                let bytes = Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
                let bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/jpeg'}));
                if(canvas.width !== bitmap.width || canvas.height !== bitmap.height)
                    [canvas.width, canvas.height] = [bitmap.width, bitmap.height];
                if(last)
                    last.close();
                last = bitmap;
                draw();
            } catch(err) {
                console.warn(err);
            }
        }
        busy = false;
    };
    port.onmessage = m => {
        if(m.data === 'end') {
            if(current === c && c.screen && c.screen.stream === stream)
                stopScreenShare();
            return;
        }
        // Only the newest frame matters: one that comes while another is decoded replaces it.
        pending = typeof m.data === 'string' ? m.data : pending;
        if(!busy)
            decode();
    };
    shareScreen(c, stream, () => {
        clearInterval(keep);
        port.onmessage = null;
        port.close();
        if(last)
            last.close();
        native('stopScreenShare');
    });
    let shared = current?.screen;
    if(shared?.stream === stream) {
        shared.native = true; // others can draw on it
        offerDrawing(c, shown(c.name, c.peer));
    }
});

/* ---------- "Can I see your screen?" and drawing on a shared screen (docs/calls-api.md) ---------- */

/** Who "Can I see your screen?" asks: the one other person in the call. */
function screenPeer(c: Call | null): string | null {
    if(!c || c.state !== 'active')
        return null;
    let others = (c.members || []).filter(m => m.username !== me && m.state === 'joined');
    return others.length > 1 ? null : others[0]?.username ?? c.peer;
}

$('ask-screen').onclick = () => {
    let c = current, peer = screenPeer(c);
    if(!c || !peer)
        return;
    waitForScreen(c, peer, false);
    try {
        if(!sc)
            throw new Error('not connected');
        sc.userMessage('screen-request', '', {to: peer}, true);
    } catch { // reconnecting
        stopWaiting(c);
        toast(t("Your question didn't reach {name}. Try again.", {name: nameIn(c, peer)}));
    }
};

const ASK_ARRIVES_MS = 5000, ASK_ANSWER_MS = 60000;

/** Shows under the name that we asked [peer] for their screen, until they answer or for a while;
 *  [asked]: their device said it shows the question. */
function waitForScreen(c: Call, peer: string, asked: boolean) {
    stopWaiting(c);
    c.screenAsk = {peer, asked, timer: setTimeout(() => {
        stopWaiting(c);
        if(current === c && screenPeer(c) === peer)
            toast(t(asked ? 'No answer from {name} yet' : "Your question didn't reach {name}. Try again.", {name: nameIn(c, peer)}));
    }, asked ? ASK_ANSWER_MS : ASK_ARRIVES_MS)};
    renderAlerts();
}

function stopWaiting(c: Call) {
    if(!c.screenAsk)
        return;
    clearTimeout(c.screenAsk.timer);
    c.screenAsk = null;
    renderAlerts();
}

const MAX_REFUSALS = 5;

async function askedForScreen(username: string) {
    let c = current;
    if(!c)
        return;
    let name = nameIn(c, username);
    let reply = (why: 'declined' | 'cannot') => sc && sc.userMessage('screen-reply', '', {to: username, why}, true);
    if(c.screen)
        return;
    if(!canShareScreen()) {
        reply('cannot');
        return;
    }
    // A modal dialog stops Hang up and Mute: never over an open one, and someone told no
    // MAX_REFUSALS times in a row isn't shown again in this call.
    let refused = c.screenRefused ||= new Map<string, number>(), times = refused.get(username) || 0;
    if(times >= MAX_REFUSALS) {
        reply('declined');
        return;
    }
    if(sc)
        sc.userMessage('screen-asked', '', {to: username}, true);
    if($dialog('share-dialog').open)
        return;
    if(!await shareDialog(c, t('{name} wants to see your screen', {name}), username)) {
        refused.set(username, times + 1);
        reply('declined');
    } else {
        refused.delete(username);
        startSharing(c, true); // Android, or the browser, asks once more
    }
}

/** Android shows the others' drawing over every app only once 2gether may display over other
 *  apps: asked once a call, when the screen is shared or someone draws. */
async function offerDrawing(c: Call, name: string) {
    let n = window.TwogetherNative;
    if(!n || typeof n.canDrawOnScreen !== 'function' || n.canDrawOnScreen() || c.drawAsked)
        return;
    c.drawAsked = true;
    if(await confirmDialog(t('Let {name} point at things on your screen?', {name}),
        t('Android asks you to let 2gether display over other apps. If it says the setting is restricted, open App info for 2gether, tap ⋮ and Allow restricted settings, then try again.'),
        t('Allow'), true))
        native('allowDrawOnScreen');
}

/** Someone drew on our shared screen: points as x, y fractions of the screen. */
function gotDrawing(conn: ServerConnection, id: string, username: string, value: Record<string, unknown>) {
    let c = current;
    if(!c || !c.screen || !Array.isArray(value.p))
        return;
    let n = window.TwogetherNative;
    let points = value.p.slice(0, 800).map(x => Number(x)).filter(Number.isFinite);
    let why = !c.screen.native ? 'unsupported' :
        // Without it: an old Android app, or an iPhone, where no app may draw over others.
        typeof n?.drawOnScreen !== 'function' ? /Android/i.test(navigator.userAgent) ? 'update' : 'unsupported' :
        n.drawOnScreen(JSON.stringify(points), !!value.start) ? null : 'permission';
    if(!why || (c.drawOff ||= new Set<string>()).has(id))
        return;
    c.drawOff.add(id);
    conn.userMessage('draw-off', id, {why}, true);
    if(why === 'permission')
        offerDrawing(c, nameIn(c, username));
}

const DRAW_HOLD = 2000, DRAW_FADE = 1000;

/** Drawing on someone's shared screen ([tile]): the strokes go to them as fractions of their
 *  screen, and show here too; both fade after a few seconds. */
function drawOn(tile: HTMLElement) {
    interface Stroke {
        points: [number, number][];
        last: number;
    }
    let canvas = el('canvas', 'drawing'), ctx = canvas.getContext('2d');
    if(!ctx)
        return;
    canvas.setAttribute('aria-hidden', 'true');
    tile.append(canvas);
    let video = find(tile, 'video', HTMLVideoElement);
    let strokes: Stroke[] = [], stroke: Stroke | null = null, batch: [number, number][] = [];
    let start = false, timer: number | undefined, frame = 0;
    // Where the picture is in the tile (it's letterboxed).
    let box = () => {
        let r = video.getBoundingClientRect(), vw = video.videoWidth, vh = video.videoHeight;
        if(!vw || !vh)
            return null;
        let k = Math.min(r.width / vw, r.height / vh);
        return {x: r.left + (r.width - vw * k) / 2, y: r.top + (r.height - vh * k) / 2, w: vw * k, h: vh * k};
    };
    let at = (e: PointerEvent): [number, number] | null => {
        let b = box();
        if(!b)
            return null;
        let x = (e.clientX - b.x) / b.w, y = (e.clientY - b.y) / b.h;
        return x < 0 || x > 1 || y < 0 || y > 1 ? null : [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4];
    };
    let send = () => {
        clearTimeout(timer);
        timer = undefined;
        if(batch.length && sc)
            sc.userMessage('draw', tile.dataset.source ?? '', {p: batch.flat(), start}, true);
        batch = [];
        start = false;
    };
    let paint = () => {
        frame = 0;
        let r = tile.getBoundingClientRect(), dpr = devicePixelRatio || 1, now = Date.now(), b = box();
        let w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
        if(canvas.width !== w || canvas.height !== h)
            [canvas.width, canvas.height] = [w, h];
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, r.width, r.height);
        strokes = strokes.filter(s => s === stroke || now - s.last < DRAW_HOLD + DRAW_FADE);
        if(b) {
            ctx.lineCap = ctx.lineJoin = 'round';
            for(let s of strokes) {
                let age = s === stroke ? 0 : now - s.last;
                ctx.globalAlpha = age < DRAW_HOLD ? 1 : Math.max(0, 1 - (age - DRAW_HOLD) / DRAW_FADE);
                ctx.beginPath();
                s.points.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](b.x - r.left + x * b.w, b.y - r.top + y * b.h));
                let [dot] = s.points;
                if(dot && s.points.length === 1) // a tap
                    ctx.lineTo(b.x - r.left + dot[0] * b.w + .01, b.y - r.top + dot[1] * b.h);
                for(let [width, color] of [[10, '#fff'], [6, '#ff3b30']] as const) {
                    ctx.lineWidth = width;
                    ctx.strokeStyle = color;
                    ctx.stroke();
                }
            }
        }
        if(strokes.length)
            frame = requestAnimationFrame(paint);
    };
    let repaint = () => { frame ||= requestAnimationFrame(paint); };
    tile.onpointerdown = e => {
        let p = at(e);
        if(!p)
            return;
        try {
            tile.setPointerCapture(e.pointerId);
        } catch {
            // not a live pointer: drawn all the same
        }
        stroke = {points: [p], last: Date.now()};
        strokes.push(stroke);
        batch = [p];
        start = true;
        send();
        repaint();
    };
    tile.onpointermove = e => {
        let p = stroke && at(e);
        if(!stroke || !p)
            return;
        stroke.points.push(p);
        stroke.last = Date.now();
        batch.push(p);
        timer ||= setTimeout(send, 50);
        repaint();
    };
    tile.onpointerup = tile.onpointercancel = () => {
        if(!stroke)
            return;
        stroke.last = Date.now();
        stroke = null;
        send();
        repaint();
    };
    tile.onclick = e => e.stopPropagation(); // drawing, not hiding the call's buttons
}

/* ---------- call waiting: someone calls during a call ---------- */

function showWaiting() {
    let call = incoming.values().next().value, box = $('waiting');
    if(!call || !current) {
        if(!box.hidden) {
            box.hidden = true;
            stopTone();
        }
        return;
    }
    let label = shown(call.name, call.from);
    box.dataset.id = call.id;
    setAvatar($('waiting-avatar'), label, call.from, call.avatar);
    $('waiting-text').textContent = t('{name} is calling', {name: label});
    setCallerUsername($('waiting-username'), call);
    if(box.hidden) {
        box.hidden = false;
        tone('waiting');
        announce(t(call.video ? 'Incoming video call from {name}' : 'Incoming voice call from {name}', {name: label}));
    }
}

$('waiting-decline').onclick = () => {
    let id = $('waiting').dataset.id ?? '';
    if(!incoming.has(id))
        return;
    dismissIncoming(id);
    api('POST', `calls/${id}/decline`).catch(e => console.warn(e));
};

$('waiting-answer').onclick = () => {
    let call = incoming.get($('waiting').dataset.id ?? '');
    if(!call)
        return;
    hangup();
    accept(call, call.video);
};

/* ---------- weak connection and low battery, on either side ---------- */

const LOW_BATTERY = 0.15;
let battery: BatteryManager | null = null;
/** From the iOS app, which has no navigator.getBattery: {level: 0..1, charging}. */
let nativeBatteryState: {level: number, charging: boolean} | null = null;

function nativeBattery(state: unknown) {
    let o = asRecord(state);
    nativeBatteryState = {level: asNumber(o.level), charging: asFlag(o.charging)};
    updateStatus();
}

/** Our battery's percentage when low and not charging, else null. */
function batteryLow() {
    let b = nativeBatteryState || battery;
    if(!b || b.charging || !(b.level <= LOW_BATTERY))
        return null;
    return Math.round(b.level * 100);
}

/** Every 2 s in a call: our own link to the server (round trip, and the loss of what we
 *  send); weak after two bad looks in a row, fine again after three good ones. */
function watchStatus(c: Call) {
    if(!battery && navigator.getBattery)
        navigator.getBattery().then(b => {
            battery = b;
            b.onlevelchange = b.onchargingchange = updateStatus;
            updateStatus();
        }).catch(() => {});
    native('watchBattery');
    let bad = 0, good = 0;
    c.statusTimer = setInterval(async () => {
        if(current !== c || !sc)
            return;
        let rtt = 0, loss = 0;
        for(let up of Object.values(sc.up)) {
            for(let x of statsOf(await up.pc.getStats())) {
                if(x.type === 'remote-inbound-rtp' && typeof x.fractionLost === 'number')
                    loss = Math.max(loss, x.fractionLost);
                if(x.type === 'candidate-pair' && x.nominated && typeof x.currentRoundTripTime === 'number')
                    rtt = Math.max(rtt, x.currentRoundTripTime);
            }
        }
        if(rtt > 0.4 || loss > 0.05) {
            good = 0;
            bad++;
        } else {
            bad = 0;
            good++;
        }
        if(!c.weak && bad >= 2 || c.weak && good >= 3) {
            c.weak = !c.weak;
            updateStatus();
        }
    }, 2000);
}

/** Tells the others when our connection or battery changed, and shows it. */
function updateStatus() {
    let c = current;
    if(!c || c.state !== 'active')
        return;
    let low = batteryLow();
    if(low != null && c.sentStatus && c.sentStatus.battery == null)
        toast(t('Your battery is low ({n}%)', {n: digits(low)}));
    if(!c.sentStatus || c.sentStatus.weak !== !!c.weak || c.sentStatus.battery !== low)
        sendStatus(sc);
    renderAlerts();
}

function sendStatus(conn: ServerConnection | null) {
    let c = current;
    if(!conn || !c)
        return;
    c.sentStatus = {weak: !!c.weak, battery: batteryLow()};
    try {
        conn.userMessage('status', '', c.sentStatus, true);
    } catch(e) {
        console.warn(e);
    }
}

function gotStatus(id: string, username: string, value: unknown) {
    let c = current;
    if(!c || !isRecord(value))
        return;
    let all = c.status ||= new Map<string, {username: string, weak: boolean, battery: number | null}>(), before = all.get(id);
    // A percentage, or nothing: it is shown as they sent it.
    let left = num(value.battery), low = left >= 0 && left <= 100 ? Math.round(left) : null;
    all.set(id, {username, weak: !!value.weak, battery: low});
    if(low != null && (!before || before.battery == null))
        toast(t("{name}'s battery is low ({n}%)", {name: nameIn(c, username), n: digits(low)}));
    renderAlerts();
}

function nameIn(c: Call, username: string) {
    if(username === c.peer)
        return shown(c.name, c.peer);
    let m = (c.members || []).find(o => o.username === username);
    return shown(m?.name, username);
}

/** How long someone may be in the call's group before the server says they're in the call: one
 *  just added joins the group first. */
const STRANGER_MS = 3000;

/** People in the call's group that the server doesn't count in the call: only the call's tokens
 *  let anyone in, so never, unless something is wrong. */
function strangers(c: Call) {
    let known = new Set([me, c.peer, ...(c.members || []).filter(m => m.state === 'joined').map(m => m.username)]);
    // Since when, by username and kept when they leave the group: reconnecting doesn't start the wait again.
    let since = c.strangerSince ||= new Map<string, number>(), now = Date.now();
    // Forgotten while the server counts them in: one who leaves is still connected for a moment.
    for(let name of known)
        since.delete(name);
    let names = Object.values(sc && current === c ? sc.users : dictionary<User>()).filter(u => !known.has(u.username)).map(u => u.username || '?');
    for(let name of names)
        if(!since.has(name)) {
            since.set(name, now);
            setTimeout(() => current === c && renderAlerts(), STRANGER_MS + 100);
        }
    return [...new Set(names.filter(name => now - (since.get(name) ?? now) >= STRANGER_MS))];
}

/** What the caller reads for how the phone rings, where it's always the same. */
const RINGERS: Record<string, [IconName, Phrase] | undefined> = {
    loud: ['bell-ring', 'The phone is ringing loudly'],
    open: ['bell-ring', '{name} has 2gether open'],
    blocked: ['bell-off', "The phone can't ring"],
};

/** "Your connection is weak", "Alice may not hear it": on a card under the name, while true. */
function renderAlerts() {
    let c = current, box = $('call-alerts');
    box.textContent = '';
    if(!c)
        return;
    let lines: [IconName, string, string[]?][] = [];
    let r = c.dir === 'out' && c.state === 'ringing' ? c.ringer : undefined, name = shown(c.name, c.peer);
    if(r) {
        let n = digits(r.volume || 0), notes: string[] = [];
        if(r.ringer === 'sound' && r.volume != null && r.volume < 30)
            notes.push(t('It rings quietly (volume {n}%)', {n}));
        else if(r.ringer === 'vibrate')
            notes.push(t('The phone is on vibrate'));
        else if(r.ringer === 'silent')
            notes.push(t('The phone is on silent'));
        if(r.dnd && r.ringer !== 'loud' && r.ringer !== 'blocked')
            notes.push(t('Do Not Disturb is on'));
        let [sign, says]: [IconName, Phrase] = c.askedLouder && r.ringer !== 'loud' ? ['bell-ring', 'Asked the phone to ring louder'] : RINGERS[r.ringer] || (notes.length ? ['bell-off', '{name} may not hear it'] : ['bell-ring', 'The phone is ringing']);
        if(r.ringer === 'blocked')
            notes.push(t("2gether's notifications are off there"));
        else if(r.ringer === 'sound' && r.volume != null && !notes.length)
            notes.push(t('Volume {n}%', {n}));
        lines.push([sign, t(says, {name}), notes]);
    }
    // Louder rings through silent, vibrate and Do Not Disturb, but not with notifications off.
    $('ring-louder').hidden = !r || !!c.askedLouder || !!c.quietTime || r.ringer === 'blocked' || r.ringer === 'loud' || r.ringer === 'open' ||
        (r.ringer === 'sound' && (r.volume ?? 0) >= 30 && !r.dnd);
    for(let name of strangers(c)) {
        lines.push(['eye', t('{name} is listening in', {name})]);
        // Once each as a toast too: the line is hidden with the name and buttons (a tap on the video).
        if(!(c.strangersTold ||= new Set<string>()).has(name)) {
            c.strangersTold.add(name);
            toast(t('{name} is listening in', {name}));
        }
    }
    if(c.screenAsk && screenPeer(c) === c.screenAsk.peer)
        lines.push(['eye', t(c.screenAsk.asked ? 'Waiting for {name} to answer…' : 'Asking {name} to show their screen…',
            {name: nameIn(c, c.screenAsk.peer)})]);
    if(c.weak)
        lines.push(['signal', t('Your connection is weak')]);
    let low = batteryLow();
    if(low != null)
        lines.push(['battery-low', t('Your battery is low ({n}%)', {n: digits(low)})]);
    let here = new Set([...(c.remotes?.values() ?? [])].map(s => s.source));
    for(let [id, st] of c.status || []) {
        if(!here.has(id))
            continue;
        let name = nameIn(c, st.username);
        if(st.weak)
            lines.push(['signal', t("{name}'s connection is weak", {name})]);
        if(st.battery != null)
            lines.push(['battery-low', t("{name}'s battery is low ({n}%)", {name, n: digits(st.battery)})]);
    }
    for(let [name, text, notes = []] of lines) {
        let line = el('span', 'alert'), sign = el('span', 'alert-sign'), words = el('span', 'alert-words');
        sign.append(icon(name));
        words.append(el('b', '', text), ...notes.map(note => el('span', '', note)));
        line.append(sign, words);
        box.append(line);
    }
    box.hidden = !lines.length;
}

$('ring-louder').onclick = async () => {
    let c = current;
    if(!c || !c.id || c.state !== 'ringing')
        return;
    let name = shown(c.name, c.peer);
    c.askedLouder = true;
    renderAlerts();
    try {
        await api('POST', `calls/${c.id}/louder`);
    } catch(err) {
        c.askedLouder = false;
        c.quietTime = messageOf(err) === translate('night there'); // no use trying again in this call
        renderAlerts();
        toast(statusOf(err) === 403 ? t("Only people in {name}'s contacts can do that", {name}) :
            c.quietTime ? t("It's quiet time for {name} now, so their phone can't ring louder.", {name}) : messageOf(err));
    }
};

// Leaving the page ends the call (or the ringing) for the other side too, and
// takes us offline: a page kept in the back/forward cache must not look online.
window.addEventListener('pagehide', () => {
    if(current && current.id && session)
        fetch(`${API}calls/${current.id}/${hangupAction(current)}`, {
            method: 'POST', keepalive: true, headers: {Authorization: `Bearer ${session}`},
        }).catch(() => {});
    closeEvents();
});
window.addEventListener('pageshow', e => {
    if(e.persisted) {
        if(current)
            endCall();
        reconnectNow();
    }
});

/** The server's name, from its back office: in Settings, under the account (none from an older server). */
function setServerName(name: string) {
    $('server-value').textContent = name;
    $('server-row').hidden = !name;
}

/* ---------- start ---------- */

async function start() {
    for(let svg of findAll(document, 'svg[data-icon]', SVGElement))
        if(isIcon(svg.dataset.icon))
            setIcon(svg, svg.dataset.icon);
    setVoiceTaps(voiceTaps);
    setSimple(simple); // as last time, until the server says
    try {
        config = readConfig(await api('GET', 'config'));
    } catch(e) {
        console.warn(e);
    }
    if(location.hash === '#settings')
        history.replaceState(null, '', location.pathname + location.search);
    readLink();
    if(session) {
        try {
            let r = readMe(await api('GET', 'me'));
            readInvite(); // dropped: already signed in
            setServerName(r.server);
            signedIn(session, r.username, r.name, r.avatar);
            return;
        } catch {
            // offline: carry on with what we know, the event socket will retry; signed out: the link may sign in
            if(session) {
                readInvite();
                signedIn(session, me, myName, myAvatar);
                return;
            }
        }
    }
    showScreen('auth');
    setRegistering(false);
    // Read only now: a saved session that turned out to be dead (the 401 above) must not hide the link.
    if(!readInvite())
        $input('auth-username').focus();
}

start();
