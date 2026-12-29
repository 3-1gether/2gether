// Profile photos, in the calls app and the back office: showing them, and cropping a new one.

'use strict';

const PHOTO_SIZE = 1024; // shown full screen to the people one calls
const PHOTO_BYTES = 256 * 1024; // the server's limit

/** [hue, lightness] of the circle behind the initial of someone without a photo: clearly different
 *  from each other, a white letter readable on each (4.7:1 or more), no olive or brown. */
const NAME_COLOURS = [[19, 45], [135, 34], [185, 35], [220, 48], [240, 48], [270, 48], [305, 48], [340, 48]] as const;

function nameColour(name: string): readonly [number, number] {
    let h = 0;
    for(let c of name)
        h = (h * 31 + (c.codePointAt(0) ?? 0)) % 1009;
    return NAME_COLOURS[h % NAME_COLOURS.length] ?? NAME_COLOURS[0];
}

/** Colours a circle (.avatar) for a name. */
function tint(e: HTMLElement, name: string) {
    let [h, l] = nameColour(name);
    e.style.setProperty('--h', String(h));
    e.style.setProperty('--l', `${l}%`);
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

/** Asks which square of the picture to keep (the middle one at first): the square as a JPEG,
 *  or null if cancelled. Throws for a file that isn't a picture. */
async function choosePhoto(file: File): Promise<Blob | null> {
    let url = URL.createObjectURL(file);
    try {
        let img = new Image();
        img.src = url;
        await img.decode();
        let crop = await cropDialog(img);
        return crop && await squareJpeg(img, crop);
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** A square of the picture, in its pixels. */
interface Square {
    x: number;
    y: number;
    side: number;
}

/** The square to keep, or null if cancelled. */
function cropDialog(img: HTMLImageElement): Promise<Square | null> {
    let dialog = document.createElement('dialog');
    dialog.className = 'dialog crop-dialog';
    dialog.innerHTML = `<form method="dialog" class="dialog-form">
  <button type="button" class="icon-btn subtle dialog-close" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
  <h2>Crop the photo</h2>
  <div class="crop-stage"><div class="crop-box" tabindex="0" aria-label="Part of the photo to keep: arrow keys move it, + and − resize it">${[[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([x, y]) => `<span class="crop-handle" data-x="${x}" data-y="${y}"></span>`).join('')}</div></div>
  <p class="muted">Drag the square to move it, or a corner to resize it.</p>
  <div class="dialog-actions"><button class="btn primary" value="ok" autofocus>Use photo</button></div>
</form>`;
    find(dialog, '.dialog-close', HTMLButtonElement).onclick = () => dialog.close('cancel');
    let stage = find(dialog, '.crop-stage', HTMLElement), box = find(dialog, '.crop-box', HTMLElement);
    stage.prepend(img);
    window.translatePage?.(dialog);
    let w = img.naturalWidth, h = img.naturalHeight;
    // Never too small to take hold of on the screen.
    let least = () => Math.min(w, h, Math.max(64, 96 * w / img.clientWidth));
    let all = Math.min(w, h);
    let crop: Square = {x: (w - all) / 2, y: (h - all) / 2, side: all};
    let place = () => {
        let scale = img.clientWidth / w;
        Object.assign(box.style, {left: crop.x * scale + 'px', top: crop.y * scale + 'px',
                                  width: crop.side * scale + 'px', height: crop.side * scale + 'px'});
    };
    let set = (x: number, y: number, side: number) => {
        crop.side = Math.max(least(), Math.min(side, w, h));
        crop.x = Math.max(0, Math.min(x, w - crop.side));
        crop.y = Math.max(0, Math.min(y, h - crop.side));
        place();
    };
    /** Drags a corner (right: 1, left: -1; bottom: 1, top: -1): the opposite one stays where it is. */
    let resize = (from: Square, right: number, bottom: number, dx: number, dy: number) => {
        let endX = from.x + from.side, endY = from.y + from.side;
        let room = Math.min(right > 0 ? w - from.x : endX, bottom > 0 ? h - from.y : endY);
        let side = Math.min(room, Math.max(least(), from.side + (dx * right + dy * bottom) / 2));
        set(right > 0 ? from.x : endX - side, bottom > 0 ? from.y : endY - side, side);
    };
    box.onpointerdown = e => {
        e.preventDefault();
        if(!e.isPrimary)
            return; // a second finger
        box.setPointerCapture(e.pointerId);
        let corner = e.target instanceof HTMLElement && e.target.classList.contains('crop-handle') ? e.target.dataset : null;
        let scale = img.clientWidth / w, start = {...crop}, sx = e.clientX, sy = e.clientY;
        box.onpointermove = m => {
            if(m.pointerId !== e.pointerId)
                return;
            let dx = (m.clientX - sx) / scale, dy = (m.clientY - sy) / scale;
            if(corner)
                resize(start, Number(corner.x), Number(corner.y), dx, dy);
            else
                set(start.x + dx, start.y + dy, start.side);
        };
    };
    box.onpointerup = box.onpointercancel = e => {
        if(e.isPrimary)
            box.onpointermove = null;
    };
    box.onkeydown = e => {
        let step = Math.max(1, Math.min(w, h) / 50);
        let moves: Record<string, [number, number, number]> = {ArrowLeft: [-step, 0, 0], ArrowRight: [step, 0, 0], ArrowUp: [0, -step, 0], ArrowDown: [0, step, 0],
                     '+': [-step, -step, 2 * step], '=': [-step, -step, 2 * step], '-': [step, step, -2 * step]};
        let move = moves[e.key];
        if(!move)
            return;
        e.preventDefault();
        set(crop.x + move[0], crop.y + move[1], crop.side + move[2]);
    };
    new ResizeObserver(place).observe(img);
    document.body.append(dialog);
    openDialog(dialog);
    return new Promise(resolve => dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(dialog.returnValue === 'ok' ? {x: Math.round(crop.x), y: Math.round(crop.y), side: Math.round(crop.side)} : null);
    }));
}

/** That square as a JPEG: up to PHOTO_SIZE (never enlarged), smaller if needed to fit in PHOTO_BYTES. */
async function squareJpeg(img: HTMLImageElement, {x, y, side}: Square): Promise<Blob> {
    let size = Math.min(side, PHOTO_SIZE);
    for(;;) {
        let canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d')?.drawImage(img, x, y, side, side, 0, 0, size, size);
        let blob = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob(b => b ? resolve(b) : reject(new Error('no JPEG')), 'image/jpeg', 0.85));
        if(blob.size <= PHOTO_BYTES || size <= 256)
            return blob;
        size = Math.max(256, Math.round(size * 0.75));
    }
}
