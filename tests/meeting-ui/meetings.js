// 2gether: what this device remembers about meetings, shared by the landing
// page and the group page.  Recent meetings and invitation links are kept in
// localStorage, keyed by group name (e.g. "team" or "team/abc-defg-hij").

'use strict';

const INVITES_KEY = 'twogether-invites';
const RECENT_KEY = 'twogether-recent';
const MAX_RECENT = 20;

// Storage may be unavailable (private mode, blocked site data).
function loadStore(key) {
    try {
        return JSON.parse(localStorage.getItem(key)) || {};
    } catch(e) {
        return {};
    }
}

function saveStore(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch(e) {
        console.warn("Couldn't save to localStorage:", e);
    }
}

/** @returns {{token: string, username?: string}|null} */
function savedInvite(group) {
    return loadStore(INVITES_KEY)[group] || null;
}

function saveInvite(group, token, username) {
    let invites = loadStore(INVITES_KEY);
    invites[group] = {token: token, username: username || undefined};
    saveStore(INVITES_KEY, invites);
}

function forgetInvite(group) {
    let invites = loadStore(INVITES_KEY);
    delete invites[group];
    saveStore(INVITES_KEY, invites);
}

/** @returns {Array<{name: string, title: string, path: string, last: number}>} */
function recentMeetings() {
    return Object.entries(loadStore(RECENT_KEY))
        .map(([name, m]) => Object.assign({name: name}, m))
        .sort((a, b) => b.last - a.last);
}

function addRecentMeeting(name, title, path) {
    let recent = loadStore(RECENT_KEY);
    recent[name] = {title: title, path: path, last: Date.now()};
    let old = recentMeetings().slice(MAX_RECENT - 1).map(m => m.name);
    for(let n of old)
        if(n !== name)
            delete recent[n];
    saveStore(RECENT_KEY, recent);
}

/** Removes a meeting from the recent list and forgets its invitation. */
function forgetMeeting(name) {
    let recent = loadStore(RECENT_KEY);
    delete recent[name];
    saveStore(RECENT_KEY, recent);
    forgetInvite(name);
}
