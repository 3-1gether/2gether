// Profile photos, for the calls app's settings and the back office.

'use strict';

const PHOTO_SIZE = 1024; // shown full screen to the people one calls
const PHOTO_BYTES = 256 * 1024; // the server's limit

/** [hue, lightness] of the circle behind the initial of someone without a photo: clearly different
 *  from each other, a white letter readable on each (4.7:1 or more), no olive or brown. */
const NAME_COLOURS = [[19, 45], [135, 34], [185, 35], [220, 48], [240, 48], [270, 48], [305, 48], [340, 48]];

function nameColour(name) {
    let h = 0;
    for(let c of name)
        h = (h * 31 + c.codePointAt(0)) % 1009;
    return NAME_COLOURS[h % NAME_COLOURS.length];
}

/** Colours a circle (.avatar) for a name. */
function tint(e, name) {
    let [h, l] = nameColour(name);
    e.style.setProperty('--h', h);
    e.style.setProperty('--l', `${l}%`);
}

/** Asks which square of the picture to keep (the middle one at first): the square as a JPEG,
 *  or null if cancelled. Throws for a file that isn't a picture. */
async function choosePhoto(file) {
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

/** The square to keep, {x, y, side} in the picture's pixels, or null if cancelled. */
function cropDialog(img) {
    let dialog = document.createElement('dialog');
    dialog.className = 'dialog crop-dialog';
    dialog.innerHTML = `<form method="dialog" class="dialog-form">
  <button type="button" class="icon-btn subtle dialog-close" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
  <h2>Crop the photo</h2>
  <div class="crop-stage"><div class="crop-box" tabindex="0" aria-label="Part of the photo to keep: arrow keys move it, + and − resize it"><span class="crop-handle"></span></div></div>
  <p class="muted">Drag the square to move it, or its corner to resize it.</p>
  <div class="dialog-actions"><button class="btn primary" value="ok" autofocus>Use photo</button></div>
</form>`;
    dialog.querySelector('.dialog-close').onclick = () => dialog.close('cancel');
    let stage = dialog.querySelector('.crop-stage'), box = dialog.querySelector('.crop-box');
    stage.prepend(img);
    if(typeof translatePage === 'function')
        translatePage(dialog);
    let w = img.naturalWidth, h = img.naturalHeight;
    let min = Math.min(w, h, 64);
    let crop = {side: Math.min(w, h)};
    crop.x = (w - crop.side) / 2;
    crop.y = (h - crop.side) / 2;
    let place = () => {
        let scale = img.clientWidth / w;
        Object.assign(box.style, {left: crop.x * scale + 'px', top: crop.y * scale + 'px',
                                  width: crop.side * scale + 'px', height: crop.side * scale + 'px'});
    };
    // Within the picture and at least `min` wide; a resize by the corner keeps the top left one.
    let set = (x, y, side, byCorner) => {
        crop.side = Math.max(min, Math.min(side, w, h, ...(byCorner ? [w - x, h - y] : [])));
        crop.x = Math.max(0, Math.min(x, w - crop.side));
        crop.y = Math.max(0, Math.min(y, h - crop.side));
        place();
    };
    box.onpointerdown = e => {
        e.preventDefault();
        box.setPointerCapture(e.pointerId);
        let resize = e.target.classList.contains('crop-handle');
        let scale = img.clientWidth / w, start = {...crop}, sx = e.clientX, sy = e.clientY;
        box.onpointermove = m => {
            let dx = (m.clientX - sx) / scale, dy = (m.clientY - sy) / scale;
            if(resize)
                set(start.x, start.y, start.side + Math.max(dx, dy), true);
            else
                set(start.x + dx, start.y + dy, start.side);
        };
    };
    box.onpointerup = box.onpointercancel = () => box.onpointermove = null;
    box.onkeydown = e => {
        let step = Math.max(1, Math.min(w, h) / 50);
        let moves = {ArrowLeft: [-step, 0, 0], ArrowRight: [step, 0, 0], ArrowUp: [0, -step, 0], ArrowDown: [0, step, 0],
                     '+': [-step, -step, 2 * step], '=': [-step, -step, 2 * step], '-': [step, step, -2 * step]}[e.key];
        if(!moves)
            return;
        e.preventDefault();
        set(crop.x + moves[0], crop.y + moves[1], crop.side + moves[2]);
    };
    new ResizeObserver(place).observe(img);
    document.body.append(dialog);
    dialog.showModal();
    return new Promise(resolve => dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(dialog.returnValue === 'ok' ? {x: Math.round(crop.x), y: Math.round(crop.y), side: Math.round(crop.side)} : null);
    }));
}

/** That square as a JPEG: up to PHOTO_SIZE (never enlarged), smaller if needed to fit in PHOTO_BYTES. */
async function squareJpeg(img, {x, y, side}) {
    let size = Math.min(side, PHOTO_SIZE);
    for(;;) {
        let canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(img, x, y, side, side, 0, 0, size, size);
        let blob = await new Promise((resolve, reject) =>
            canvas.toBlob(b => b ? resolve(b) : reject(new Error('no JPEG')), 'image/jpeg', 0.85));
        if(blob.size <= PHOTO_BYTES || size <= 256)
            return blob;
        size = Math.max(256, Math.round(size * 0.75));
    }
}
