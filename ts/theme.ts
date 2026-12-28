// The colour theme: light or dark as chosen in the calls settings, otherwise the system's.
// Loaded in <head> before the stylesheets, so a page never flashes the wrong theme.

'use strict';

const twogetherTheme = (() => {
    // Settings saved before the rename (vchat-…) move to twogether-…, so nobody is signed out.
    // shortcut: drop this once every device has opened a page since 2026-12-13.
    for(let store of ['localStorage', 'sessionStorage'] as const) {
        try {
            let s = window[store];
            for(let k of Object.keys(s)) {
                if(!k.startsWith('vchat-'))
                    continue;
                let k2 = 'twogether-' + k.slice('vchat-'.length), value = s.getItem(k);
                if(value !== null && s.getItem(k2) === null)
                    s.setItem(k2, value);
                s.removeItem(k);
            }
        } catch(e) {}
    }

    const KEY = 'twogether-theme';
    const COLORS = {light: '#f4f6fb', dark: '#0b0d12'};
    const light = matchMedia('(prefers-color-scheme: light)');

    /** 'system', 'light' or 'dark'. */
    function chosen(): 'system' | 'light' | 'dark' {
        try {
            let t = localStorage.getItem(KEY);
            return t === 'light' || t === 'dark' ? t : 'system';
        } catch(e) {
            return 'system';
        }
    }

    function apply() {
        let c = chosen();
        let theme: 'light' | 'dark' = c === 'system' ? (light.matches ? 'light' : 'dark') : c;
        document.documentElement.dataset.theme = theme;
        let meta = document.querySelector('meta[name=theme-color]');
        if(meta instanceof HTMLMetaElement)
            meta.content = COLORS[theme];
    }

    apply();
    light.addEventListener('change', apply);
    // another tab changed it
    window.addEventListener('storage', e => {
        if(e.key === KEY)
            apply();
    });

    return {
        chosen,
        set(t: string) {
            try {
                if(t === 'light' || t === 'dark')
                    localStorage.setItem(KEY, t);
                else
                    localStorage.removeItem(KEY);
            } catch(e) {
                console.warn(e);
            }
            apply();
        },
    };
})();
