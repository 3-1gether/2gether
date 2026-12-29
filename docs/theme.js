// Light or dark, as the system. Loaded in <head> before the stylesheets, so a page never flashes the wrong theme.

'use strict';

const light = matchMedia('(prefers-color-scheme: light)');

function applyTheme() {
    document.documentElement.dataset.theme = light.matches ? 'light' : 'dark';
    document.querySelector('meta[name=theme-color]').content = light.matches ? '#f4f6fb' : '#0b0d12';
}

applyTheme();
light.addEventListener('change', applyTheme);
