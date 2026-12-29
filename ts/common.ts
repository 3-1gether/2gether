// What the calls app and the back office share: finding elements, asking the server and checking what comes from
// outside. Each has its own `API`, `session` and `t()`.

'use strict';

/* ---------- elements ---------- */

/** The element of that kind (a class, such as HTMLInputElement) that `selector` finds; throws without one. */
function find<T extends Element>(where: ParentNode, selector: string, kind: new () => T): T {
    let e = where.querySelector(selector);
    if(!(e instanceof kind))
        throw new Error(`no ${kind.name} ${selector}`);
    return e;
}

/** All the elements of that kind that `selector` finds. */
function findAll<T extends Element>(where: ParentNode, selector: string, kind: new () => T): T[] {
    return [...where.querySelectorAll(selector)].filter((e): e is T => e instanceof kind);
}

/** The page's element with that ID: any, or of a kind. */
const $ = (id: string) => find(document, '#' + id, HTMLElement);
const $button = (id: string) => find(document, '#' + id, HTMLButtonElement);
const $dialog = (id: string) => find(document, '#' + id, HTMLDialogElement);
const $form = (id: string) => find(document, '#' + id, HTMLFormElement);
const $input = (id: string) => find(document, '#' + id, HTMLInputElement);
const $select = (id: string) => find(document, '#' + id, HTMLSelectElement);
const $video = (id: string) => find(document, '#' + id, HTMLVideoElement);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    let e = document.createElement(tag);
    if(className)
        e.className = className;
    if(text !== undefined)
        e.textContent = text;
    return e;
}

/** The windows (dialogs) that are open; the one on top, opened last, comes last. */
const openDialogs = () => findAll(document, 'dialog[open]', HTMLDialogElement).sort((a, b) => Number(a.dataset.order) - Number(b.dataset.order));

let dialogOrder = 0;
function openDialog(d: HTMLDialogElement) {
    d.dataset.order = String(++dialogOrder);
    // Over a call: dark like it, and out of its edge rather than a card in the middle.
    let over = !!document.querySelector('#call:not([hidden])');
    d.classList.toggle('over-call', over);
    d.classList.toggle('theme-dark', over);
    d.showModal();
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

/* ---------- what the browser keeps ---------- */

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

/* ---------- days ---------- */

const DAY_MS = 86400000;
const isToday = (d: Date) => d.toDateString() === new Date().toDateString();
const isYesterday = (d: Date) => d.toDateString() === new Date(Date.now() - DAY_MS).toDateString();

/* ---------- data from outside ----------
   What the server, the app or another device sends is `unknown` until one of these has looked at it.
   They throw for anything else than what they are named after. */

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

function asRecord(x: unknown): Record<string, unknown> {
    if(!isRecord(x))
        throw new TypeError(`not an object: ${String(x)}`);
    return x;
}

function asText(x: unknown): string {
    if(typeof x !== 'string')
        throw new TypeError(`not text: ${String(x)}`);
    return x;
}

function asNumber(x: unknown): number {
    if(typeof x !== 'number')
        throw new TypeError(`not a number: ${String(x)}`);
    return x;
}

function asFlag(x: unknown): boolean {
    if(typeof x !== 'boolean')
        throw new TypeError(`not true or false: ${String(x)}`);
    return x;
}

function asList<T>(x: unknown, item: (x: unknown) => T): T[] {
    if(!Array.isArray(x))
        throw new TypeError(`not a list: ${String(x)}`);
    return x.map(y => item(y));
}

/** An empty dictionary without a prototype: a key from the network ("__proto__") is only a key there. */
function dictionary<T>(): Record<string, T> {
    let o: Record<string, T> = {};
    Object.setPrototypeOf(o, null);
    return o;
}

/** Something that may be missing (or null). */
const maybe = <T>(x: unknown, as: (x: unknown) => T): T | undefined => x === undefined || x === null ? undefined : as(x);

/** Text that may be missing: empty then. */
const optText = (x: unknown): string => maybe(x, asText) ?? '';

/* ---------- errors ---------- */

/** The API's refusal: its HTTP status (0 without an answer) and its message, translated. */
class ApiError extends Error {
    status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

/** What a caught error says: some of the browser's aren't an Error (OverconstrainedError). */
const messageOf = (e: unknown): string => isRecord(e) && typeof e.message === 'string' ? e.message : String(e);

const statusOf = (e: unknown): number => e instanceof ApiError ? e.status : 0;

/** Asks the server, as whoever is signed in: its answer, and the JSON in it (null without any). */
async function request(method: string, path: string, body?: unknown): Promise<{r: Response, data: unknown}> {
    let headers: Record<string, string> = {};
    if(session)
        headers.Authorization = `Bearer ${session}`;
    if(body !== undefined)
        headers['Content-Type'] = body instanceof Blob ? body.type : 'application/json';
    let r: Response;
    try {
        r = await fetch(API + path, {method, headers, body: body === undefined || body instanceof Blob ? body : JSON.stringify(body)});
    } catch {
        throw new ApiError(0, t("Couldn't reach the server. Check your internet connection and try again."));
    }
    return {r, data: r.status === 204 ? null : await r.json().catch(() => null)};
}

/* ---------- an account's settings, in the app and in the back office ---------- */

interface Night {
    from: number;
    to: number;
}

const readNight = (x: unknown): Night => {
    let o = asRecord(x);
    return {from: asNumber(o.from), to: asNumber(o.to)};
};

/** Empty or null: never chosen. */
interface Settings {
    simple: boolean;
    voice: boolean;
    lang: string;
    theme: string;
    clock: string;
    night: Night;
    say: boolean | null;
    flash: boolean | null;
}

const readSettings = (x: unknown): Settings => {
    let o = asRecord(x);
    return {
        simple: asFlag(o.simple), voice: asFlag(o.voice), lang: asText(o.lang), theme: asText(o.theme), clock: asText(o.clock),
        night: readNight(o.night), say: maybe(o.say, asFlag) ?? null, flash: maybe(o.flash, asFlag) ?? null,
    };
};

/** What the window for the night has chosen. */
const chosenNight = (): Night => ({from: Number($select('night-from').value), to: Number($select('night-to').value)});
