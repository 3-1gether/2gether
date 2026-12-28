'use strict';

// An eye button in each password field, to see what was typed. Its label is translated with the
// page (load this before the page's script); sending the form hides the password again.
for(let input of findAll(document, 'input[type=password]', HTMLInputElement)) {
    let box = document.createElement('span');
    box.className = 'password';
    input.replaceWith(box);
    let eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'eye';
    eye.setAttribute('aria-label', 'Show password');
    eye.setAttribute('aria-pressed', 'false');
    eye.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path class="off" d="M3 3l18 18"/></svg>';
    let show = (on: boolean) => {
        input.type = on ? 'text' : 'password';
        eye.setAttribute('aria-pressed', String(on));
    };
    eye.onclick = () => show(input.type === 'password');
    box.append(input, eye);
    input.form?.addEventListener('submit', () => show(false));
}
