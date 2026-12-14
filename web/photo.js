// Profile photos, for the calls app's settings and the back office.

'use strict';

const PHOTO_SIZE = 1024; // shown full screen to the people one calls
const PHOTO_BYTES = 256 * 1024; // the server's limit

/** The middle square of a picture as a JPEG: up to PHOTO_SIZE (never enlarged), smaller if
 *  needed to fit in PHOTO_BYTES. */
async function squarePhoto(file) {
    let img = await createImageBitmap(file);
    let side = Math.min(img.width, img.height);
    let size = Math.min(side, PHOTO_SIZE), blob;
    try {
        for(;;) {
            let canvas = document.createElement('canvas');
            canvas.width = canvas.height = size;
            canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side,
                                              0, 0, size, size);
            blob = await new Promise((resolve, reject) =>
                canvas.toBlob(b => b ? resolve(b) : reject(new Error('no JPEG')), 'image/jpeg', 0.85));
            if(blob.size <= PHOTO_BYTES || size <= 256)
                return blob;
            size = Math.max(256, Math.round(size * 0.75));
        }
    } finally {
        img.close();
    }
}
