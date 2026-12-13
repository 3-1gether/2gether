// 2gether group page.
//
// The behaviour (login automaton, media handling, commands, protocol
// callbacks) follows Galène's galene.js, Copyright (c) 2020 by Juliusz
// Chroboczek, MIT licence (see THIRD-PARTY.md).  The user interface is
// 2gether's own.

'use strict';

/* ======================================================================
 * Icons (Lucide, ISC licence), inlined so nothing is loaded from a CDN.
 * ==================================================================== */

const VC_ICONS = {
    mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
    'mic-off': '<path d="m2 2 20 20"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><path d="M12 19v3"/>',
    video: '<path d="m16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.87a.5.5 0 0 0-.75-.43L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
    'video-off': '<path d="M10.66 6H14a2 2 0 0 1 2 2v2.5l5.25-3.06a.5.5 0 0 1 .75.43v8.2"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2"/><path d="m2 2 20 20"/>',
    screen: '<path d="m9 10 3-3 3 3"/><path d="M12 13V7"/><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4"/><path d="M8 21h8"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    leave: '<path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><path d="M22 2 2 22"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    settings: '<path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4"/>',
    hand: '<path d="M18 11V6a2 2 0 0 0-4 0"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
    pip: '<path d="M2 10V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/><rect x="2" y="13" width="10" height="7" rx="1"/>',
    volume: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    'volume-off': '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/>',
    play: '<path d="M6 3l14 9-14 9z"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>',
    'user-plus': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/>',
    file: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    'log-out': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
    eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
};

function svgIcon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${VC_ICONS[name] || ''}</svg>`;
}

function fillIcons(root) {
    root.querySelectorAll('[data-icon]').forEach(el => {
        el.innerHTML = svgIcon(el.dataset.icon);
    });
}

/* ======================================================================
 * State
 * ==================================================================== */

/** The name of the group that we join. */
let group;
/** @type {ServerConnection} */
let serverConnection;
/** The group status, fetched over HTTP and updated on join. */
let groupStatus = {};
/** True if we authenticated with a password (for the change-password link). */
let pwAuth = false;
/**
 * The invitation token we log in with.  Unlike Galène, it is kept (and
 * remembered in localStorage by meetings.js) so that the user can rejoin.
 */
let token = null;
/** The password login in use, kept in memory only, for "New meeting". */
let lastLogin = null;
/** @type {"probing" | "need-username" | "success"} */
let probingState = null;
/** Set when the user asked to leave, to tell that apart from a lost connection. */
let leaving = false;
/** Why we were disconnected, shown on the login card. */
let disconnectReason = null;
/** Number of chat messages received while the chat panel was closed. */
let unreadCount = 0;

function byId(id) {
    return document.getElementById(id);
}

function getSelectElement(id) {
    let elt = byId(id);
    if(!(elt instanceof HTMLSelectElement))
        throw new Error(`Couldn't find ${id}`);
    return elt;
}

function getInputElement(id) {
    let elt = byId(id);
    if(!(elt instanceof HTMLInputElement))
        throw new Error(`Couldn't find ${id}`);
    return elt;
}

function setVisibility(id, visible) {
    byId(id).hidden = !visible;
}

function hasPerm(p) {
    return !!(serverConnection && serverConnection.permissions &&
              serverConnection.permissions.indexOf(p) >= 0);
}

const initials = name => (name || '?').split(/\s+/).filter(Boolean).slice(0, 2)
      .map(w => [...w][0]).join('').toUpperCase() || '?';
const nameHue = s => [...(s || '')].reduce((h, c) => (h * 31 + c.codePointAt(0)) % 360, 7);

function isMobileLayout() {
    return window.matchMedia('(max-width: 760px)').matches;
}

function isSafari() {
    let ua = navigator.userAgent.toLowerCase();
    return ua.indexOf('safari') >= 0 && ua.indexOf('chrome') < 0;
}

function isFirefox() {
    return navigator.userAgent.toLowerCase().indexOf('firefox') >= 0;
}

/* ======================================================================
 * Settings
 * ==================================================================== */

/** Ensure that the UI reflects the stored settings. */
function reflectSettings() {
    let settings = getSettings();
    let store = false;

    setLocalMute(settings.localMute);

    for(let [key, id] of [['video', 'videoselect'], ['audio', 'audioselect']]) {
        let select = getSelectElement(id);
        if(!settings.hasOwnProperty(key) ||
           !selectOptionAvailable(select, settings[key])) {
            settings[key] = selectOptionDefault(select);
            store = true;
        }
        select.value = settings[key];
    }

    if(settings.hasOwnProperty('filter')) {
        getSelectElement('filterselect').value = settings.filter;
    } else {
        let s = getSelectElement('filterselect').value;
        if(s) {
            settings.filter = s;
            store = true;
        }
    }

    for(let [key, id] of [['request', 'requestselect'], ['send', 'sendselect'],
                          ['simulcast', 'simulcastselect']]) {
        if(settings.hasOwnProperty(key)) {
            getSelectElement(id).value = settings[key];
        } else {
            settings[key] = getSelectElement(id).value;
            store = true;
        }
    }

    for(let [key, id] of [['blackboardMode', 'blackboardbox'],
                          ['mirrorView', 'mirrorbox'],
                          ['activityDetection', 'activitybox'],
                          ['displayAll', 'displayallbox'],
                          ['preprocessing', 'preprocessingbox'],
                          ['hqaudio', 'hqaudiobox']]) {
        if(settings.hasOwnProperty(key)) {
            getInputElement(id).checked = settings[key];
        } else {
            settings[key] = getInputElement(id).checked;
            store = true;
        }
    }

    if(store)
        storeSettings(settings);
}

function addSelectOption(select, label, value) {
    if(!value)
        value = label;
    for(let child of select.options) {
        if(child.value === value) {
            if(child.label !== label)
                child.label = label;
            return;
        }
    }
    let option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
}

function selectOptionAvailable(select, value) {
    for(let child of select.options)
        if(child.value === value)
            return true;
    return false;
}

function selectOptionDefault(select) {
    for(let child of select.options)
        if(child.value)
            return child.value;
    return '';
}

let mediaChoicesDone = false;

/**
 * Populate the device menus.  Called twice, the second time once we have
 * permission, so that the menus get user-readable labels.
 */
async function setMediaChoices(done) {
    if(mediaChoicesDone)
        return;
    let devices = [];
    try {
        if('mediaDevices' in navigator)
            devices = await navigator.mediaDevices.enumerateDevices();
    } catch(e) {
        console.error(e);
        return;
    }
    let cn = 1, mn = 1;
    devices.forEach(d => {
        let label = d.label;
        if(d.kind === 'videoinput') {
            addSelectOption(getSelectElement('videoselect'),
                            label || `Camera ${cn}`, d.deviceId);
            cn++;
        } else if(d.kind === 'audioinput') {
            addSelectOption(getSelectElement('audioselect'),
                            label || `Microphone ${mn}`, d.deviceId);
            mn++;
        }
    });
    mediaChoicesDone = done;
}

/* ======================================================================
 * Views
 * ==================================================================== */

/** Switch between the login card and the call. */
function setView(call) {
    setVisibility('main', call);
    setVisibility('login-container', !call);
    if(!call) {
        closeNav();
        closeMenu();
        let note = byId('login-note');
        note.textContent = disconnectReason || '';
        note.hidden = !disconnectReason;
        disconnectReason = null;
        updateLoginForm();
    } else {
        requestAnimationFrame(layout);
    }
}

/** Called whenever we connect to or disconnect from the server. */
function setConnected(connected) {
    if(connected) {
        clearChat();
        // this causes the camera test to stop running
        byId('test-camera').open = false;
        setVisibility('profile', true);
        displayUsername();
    } else {
        setVisibility('profile', false);
        setView(false);
        let input = byId('username');
        if(!byId('userform').hidden)
            input.focus();
    }
}

/**
 * With an invitation, the login card only asks for what the token lacks
 * (a username, if anything) and joining skips the probe.
 */
function updateLoginForm() {
    let invited = !!token;
    setVisibility('passwordform', !invited);
    setVisibility('use-password', invited);
    if(invited && probingState === null)
        probingState = byId('userform').hidden ? 'success' : 'need-username';
    byId('connectbutton').textContent =
        invited && savedInvite(group) ? 'Rejoin' : 'Join';
}

byId('use-password').onclick = function() {
    forgetInvite(group);
    token = null;
    probingState = null;
    setVisibility('userform', true);
    updateLoginForm();
    byId('username').focus();
};

async function gotConnected() {
    setConnected(true);
    await join();
}

function setChangePassword(username) {
    let a = byId('change-password');
    if(username) {
        a.href = `/change-password.html?group=${encodeURIComponent(group)}&username=${encodeURIComponent(username)}`;
        a.target = '_blank';
        a.hidden = false;
    } else {
        a.removeAttribute('href');
        a.hidden = true;
    }
}

/** Join a group. */
async function join() {
    let username = getInputElement('username').value.trim();
    let credentials;
    if(token) {
        pwAuth = false;
        credentials = {type: 'token', token: token};
        switch(probingState) {
        case null:
            // When logging in with a token, give the user a chance to
            // interact with the page (for autoplay): probe the group first
            // in order to determine whether we need a username.
            probingState = 'probing';
            username = null;
            break;
        case 'need-username':
        case 'success':
            probingState = null;
            break;
        default:
            console.warn(`Unexpected probing state ${probingState}`);
            probingState = null;
            break;
        }
    } else {
        if(probingState !== null) {
            console.warn(`Unexpected probing state ${probingState}`);
            probingState = null;
        }
        let pw = getInputElement('password').value;
        getInputElement('password').value = '';
        if(!groupStatus.authServer) {
            pwAuth = true;
            credentials = pw;
            lastLogin = {username: username, password: pw};
        } else {
            pwAuth = false;
            credentials = {
                type: 'authServer',
                authServer: groupStatus.authServer,
                location: location.href,
                password: pw,
            };
        }
    }

    try {
        await serverConnection.join(group, username, credentials);
    } catch(e) {
        console.error(e);
        displayError(e);
        serverConnection.close();
    }
}

function onPeerConnection() {
    if(!getSettings().forceRelay)
        return null;
    let conf = Object.assign({}, this.rtcConfiguration);
    conf.iceTransportPolicy = 'relay';
    return conf;
}

function gotClose(code, reason) {
    closeUpMedia();
    closeSafariStream();
    lastLogin = null;
    if(!disconnectReason && !byId('main').hidden && !leaving)
        disconnectReason = 'The connection to the server was lost.';
    else if(!disconnectReason && leaving)
        disconnectReason = 'You have left the group.';
    leaving = false;
    setConnected(false);
    if(code !== 1000)
        console.warn('Socket close', code, reason);
}

function gotDownStream(c) {
    c.userdata.created = Date.now();
    c.onclose = function(replace) {
        if(!replace)
            delMedia(c.localId);
    };
    c.onerror = function(e) {
        console.error(e);
        displayError(e);
    };
    c.ondowntrack = function(track, transceiver, stream) {
        setMedia(c);
    };
    c.onnegotiationcompleted = function() {
        resetMedia(c);
        // the set of tracks may have changed (e.g. a new receive filter)
        setMedia(c);
    };
    c.onstatus = function(status) {
        setMediaStatus(c);
    };
    setMedia(c);
}

/* ======================================================================
 * Buttons and settings handlers
 * ==================================================================== */

byId('presentbutton').onclick = async function(e) {
    e.preventDefault();
    let button = this;
    // the user might click twice before the stream is set up
    button.disabled = true;
    try {
        if(!findUpMedia('camera'))
            await addLocalMedia();
    } finally {
        button.disabled = false;
    }
};

byId('unpresentbutton').onclick = function(e) {
    e.preventDefault();
    closeUpMedia('camera');
    layout();
};

/** Shows and hides UI elements depending on the protocol state. */
function setButtonsVisibility() {
    let connected = serverConnection && serverConnection.socket;
    let canWebrtc = typeof RTCPeerConnection !== 'undefined';
    let md = 'mediaDevices' in navigator;
    let canPresent = canWebrtc && md &&
        ('getUserMedia' in navigator.mediaDevices) && hasPerm('present');
    let canShare = canWebrtc && md &&
        ('getDisplayMedia' in navigator.mediaDevices) && hasPerm('present');
    let local = !!findUpMedia('camera');

    // don't allow multiple presentations
    setVisibility('presentbutton', canPresent && !local);
    setVisibility('unpresentbutton', local);
    setVisibility('mutebutton', !connected || canPresent);
    // allow multiple shared screens
    setVisibility('sharebutton', canShare);
    setVisibility('mediaoptions', canPresent);
    setVisibility('sendform', canPresent);
    setVisibility('simulcastform', canPresent);
    setVisibility('invite-button',
                  serverConnection && serverConnection.version !== '1' &&
                  hasPerm('token'));
    setVisibility('op-actions', hasPerm('op'));
}

/** Sets the local mute state.  If reflect is true, updates the settings. */
function setLocalMute(mute, reflect) {
    muteLocalTracks(mute);
    let button = byId('mutebutton');
    button.innerHTML = svgIcon(mute ? 'mic-off' : 'mic');
    button.classList.toggle('off', !!mute);
    button.title = mute ? 'Unmute microphone' : 'Mute microphone';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', mute ? 'true' : 'false');
    if(reflect)
        updateSettings({localMute: mute});
}

getSelectElement('videoselect').onchange = function(e) {
    e.preventDefault();
    updateSettings({video: this.value});
    replaceCameraStream();
};

getSelectElement('audioselect').onchange = function(e) {
    e.preventDefault();
    updateSettings({audio: this.value});
    replaceCameraStream();
};

getInputElement('mirrorbox').onchange = function(e) {
    e.preventDefault();
    updateSettings({mirrorView: this.checked});
    // no need to reopen the camera
    replaceUpStreams('camera');
};

getInputElement('blackboardbox').onchange = function(e) {
    e.preventDefault();
    updateSettings({blackboardMode: this.checked});
    replaceCameraStream();
};

getInputElement('preprocessingbox').onchange = function(e) {
    e.preventDefault();
    updateSettings({preprocessing: this.checked});
    replaceCameraStream();
};

getInputElement('hqaudiobox').onchange = function(e) {
    e.preventDefault();
    updateSettings({hqaudio: this.checked});
    replaceCameraStream();
};

byId('mutebutton').onclick = function(e) {
    e.preventDefault();
    let localMute = getSettings().localMute;
    if(localMute && !findUpMedia('camera')) {
        displayMessage('Please use Enable to enable your camera or microphone.');
    } else {
        setLocalMute(!localMute, true);
    }
};

byId('sharebutton').onclick = function(e) {
    e.preventDefault();
    addShareMedia();
};

byId('raisebutton').onclick = function(e) {
    e.preventDefault();
    if(!serverConnection || !serverConnection.users[serverConnection.id])
        return;
    let raised = serverConnection.users[serverConnection.id].data.raisehand;
    serverConnection.userAction('setdata', serverConnection.id,
                                {raisehand: raised ? null : true});
};

getSelectElement('filterselect').onchange = async function(e) {
    updateSettings({filter: this.value});
    let c = findUpMedia('camera');
    if(c) {
        let filter = (this.value && filters[this.value]) || null;
        if(filter)
            c.userdata.filterDefinition = filter;
        else
            delete c.userdata.filterDefinition;
        replaceUpStream(c);
    }
};

/** Returns the desired max video throughput depending on the settings. */
function getMaxVideoThroughput() {
    let v = getSettings().send;
    switch(v) {
    case 'lowest': return 150000;
    case 'low': return 300000;
    case 'normal': return 700000;
    case 'unlimited': return null;
    default:
        console.error('Unknown video quality', v);
        return 700000;
    }
}

getSelectElement('sendselect').onchange = async function(e) {
    updateSettings({send: this.value});
    await reconsiderSendParameters();
};

getSelectElement('simulcastselect').onchange = async function(e) {
    updateSettings({simulcast: this.value});
    await reconsiderSendParameters();
};

/** Maps the state of the receive menu to a protocol request. */
function mapRequest(what) {
    switch(what) {
    case '': return {'': []};
    case 'audio': return {'': ['audio']};
    case 'screenshare': return {screenshare: ['audio', 'video'], '': ['audio']};
    case 'everything-low': return {'': ['audio', 'video-low']};
    case 'everything': return {'': ['audio', 'video']};
    default: throw new Error(`Unknown value ${what} in request`);
    }
}

function mapRequestLabel(what, label) {
    let r = mapRequest(what);
    return (label in r) ? r[label] : r[''];
}

getSelectElement('requestselect').onchange = function(e) {
    e.preventDefault();
    updateSettings({request: this.value});
    serverConnection.request(mapRequest(this.value));
    reconsiderDownRate();
};

getInputElement('activitybox').onchange = function(e) {
    updateSettings({activityDetection: this.checked});
    if(!serverConnection)
        return;
    for(let id in serverConnection.up)
        setMeter(serverConnection.up[id]);
    for(let id in serverConnection.down)
        setMeter(serverConnection.down[id]);
};

getInputElement('displayallbox').onchange = function(e) {
    updateSettings({displayAll: this.checked});
    for(let id in serverConnection.down) {
        let c = serverConnection.down[id];
        let elt = byId('peer-' + c.localId);
        if(elt)
            showHideMedia(c, elt);
    }
    layout();
};

/** Shows the up rate on the stream label. */
function gotUpStats(stats) {
    let c = this;
    let values = [];
    for(let id in stats) {
        if(stats[id] && stats[id]['outbound-rtp']) {
            let rate = stats[id]['outbound-rtp'].rate;
            if(typeof rate === 'number')
                values.push(rate);
        }
    }
    if(values.length === 0) {
        setUpLabel(c, '');
    } else {
        values.sort((x, y) => x - y);
        setUpLabel(c, values.map(x => Math.round(x / 1000).toString())
                   .join('+') + ' kbit/s');
    }
}

/* ======================================================================
 * Activity (speaking) detection, using an AnalyserNode per audio track
 * ==================================================================== */

const activityDetectionInterval = 100;
const activityDetectionPeriod = 700;
const activityDetectionThreshold = 0.02;

let audioContext = null;
/** @type {Map<string, {c: Stream, track: MediaStreamTrack, source: MediaStreamAudioSourceNode, analyser: AnalyserNode, buf: Float32Array, last: number}>} */
const meters = new Map();
let meterTimer = null;

function setMeter(c) {
    let track = null;
    if(getSettings().activityDetection && c.stream &&
       typeof AudioContext !== 'undefined')
        track = c.stream.getAudioTracks()[0] || null;
    let old = meters.get(c.localId);
    if(old && old.track === track && old.c === c)
        return;
    if(old) {
        old.source.disconnect();
        meters.delete(c.localId);
        setActive(c, false);
    }
    if(!track)
        return;
    try {
        if(!audioContext)
            audioContext = new AudioContext();
        if(audioContext.state === 'suspended')
            audioContext.resume().catch(() => {});
        let source = audioContext.createMediaStreamSource(new MediaStream([track]));
        let analyser = audioContext.createAnalyser();
        // ~90ms windows polled every 100ms: short sounds are not missed.
        analyser.fftSize = 4096;
        source.connect(analyser);
        meters.set(c.localId, {
            c, track, source, analyser,
            buf: new Float32Array(analyser.fftSize), last: 0,
        });
    } catch(e) {
        console.warn("Couldn't start activity detection", e);
        return;
    }
    if(!meterTimer)
        meterTimer = setInterval(updateMeters, activityDetectionInterval);
}

function delMeter(localId) {
    let m = meters.get(localId);
    if(m) {
        m.source.disconnect();
        meters.delete(localId);
    }
    if(meters.size === 0 && meterTimer) {
        clearInterval(meterTimer);
        meterTimer = null;
    }
}

function updateMeters() {
    let now = Date.now();
    let activeUsers = new Set();
    for(let [localId, m] of meters) {
        m.analyser.getFloatTimeDomainData(m.buf);
        let sum = 0;
        for(let x of m.buf)
            sum += x * x;
        if(m.track.enabled && Math.sqrt(sum / m.buf.length) > activityDetectionThreshold)
            m.last = now;
        let active = now - m.last < activityDetectionPeriod;
        let tile = byId('peer-' + localId);
        if(tile)
            tile.classList.toggle('speaking', active);
        if(active)
            activeUsers.add(m.c.up ? serverConnection.id : m.c.source);
    }
    for(let row of byId('users').children)
        row.classList.toggle('speaking', activeUsers.has(row.id.slice(5)));
}

function setActive(c, value) {
    let peer = byId('peer-' + c.localId);
    if(peer)
        peer.classList.toggle('speaking', value);
}

/* ======================================================================
 * Up streams
 * ==================================================================== */

function newUpStream(localId) {
    if(!serverConnection)
        throw new Error('Not connected');
    let c = serverConnection.newUpStream(localId);
    c.onstatus = function(status) {
        setMediaStatus(c);
    };
    c.onerror = function(e) {
        console.error(e);
        displayError(e);
    };
    return c;
}

/** Sets an up stream's video throughput and simulcast parameters. */
async function setSendParameters(c, bps, simulcast) {
    if(!c.up)
        throw new Error('Setting throughput of down stream');
    if(c.label === 'screenshare')
        simulcast = false;
    for(let s of c.pc.getSenders()) {
        if(!s.track || s.track.kind !== 'video')
            continue;
        let p = s.getParameters();
        if(!p.encodings ||
           (!simulcast && p.encodings.length !== 1) ||
           (simulcast && p.encodings.length !== 2)) {
            await replaceUpStream(c);
            return;
        }
        p.encodings.forEach(e => {
            if(!e.rid || e.rid === 'h')
                e.maxBitrate = bps || unlimitedRate;
        });
        await s.setParameters(p);
    }
}

let reconsiderParametersTimer = null;

async function reconsiderSendParameters() {
    cancelReconsiderParameters();
    let t = getMaxVideoThroughput();
    let s = doSimulcast();
    let promises = [];
    for(let id in serverConnection.up)
        promises.push(setSendParameters(serverConnection.up[id], t, s));
    await Promise.all(promises);
}

/** Schedules reconsiderSendParameters after a delay, to avoid flapping. */
function scheduleReconsiderParameters() {
    cancelReconsiderParameters();
    reconsiderParametersTimer =
        setTimeout(reconsiderSendParameters, 10000 + Math.random() * 10000);
}

function cancelReconsiderParameters() {
    if(reconsiderParametersTimer) {
        clearTimeout(reconsiderParametersTimer);
        reconsiderParametersTimer = null;
    }
}

const unlimitedRate = 1000000000;
const simulcastRate = 100000;
const hqAudioRate = 128000;

/** Decide whether we want to send simulcast. */
function doSimulcast() {
    switch(getSettings().simulcast) {
    case 'on': return true;
    case 'off': return false;
    default: {
        let count = 0;
        for(let n in serverConnection.users) {
            let perms = serverConnection.users[n].permissions || [];
            if(perms.indexOf('system') < 0) {
                count++;
                if(count > 2)
                    break;
            }
        }
        if(count <= 2)
            return false;
        let bps = getMaxVideoThroughput();
        return bps <= 0 || bps >= 2 * simulcastRate;
    }
    }
}

/** Sets up c to send the given stream. */
async function setUpStream(c, stream) {
    if(c.stream !== null)
        throw new Error('Setting nonempty stream');

    c.setStream(stream);

    // set up the handler early, in case setFilter fails.
    c.onclose = async replace => {
        await removeFilter(c);
        if(!replace) {
            stopStream(c.stream);
            if(c.userdata.onclose)
                c.userdata.onclose.call(c);
            delMedia(c.localId);
        }
    };

    await setFilter(c);

    function addUpTrack(t) {
        let settings = getSettings();
        if(c.label === 'camera') {
            if(t.kind === 'audio') {
                if(settings.localMute)
                    t.enabled = false;
            } else if(t.kind === 'video') {
                if(settings.blackboardMode)
                    t.contentHint = 'detail';
            }
        }
        t.onended = e => {
            stream.onaddtrack = null;
            stream.onremovetrack = null;
            c.close();
        };

        let encodings = [];
        let simulcast = c.label !== 'screenshare' && doSimulcast();
        if(t.kind === 'video') {
            let bps = getMaxVideoThroughput();
            // Firefox doesn't like us setting the RID if we're not simulcasting.
            if(simulcast) {
                encodings.push({rid: 'h', maxBitrate: bps || unlimitedRate});
                encodings.push({rid: 'l', scaleResolutionDownBy: 2,
                                maxBitrate: simulcastRate});
            } else {
                encodings.push({maxBitrate: bps || unlimitedRate});
            }
        } else if(settings.hqaudio) {
            encodings.push({maxBitrate: hqAudioRate});
        }
        let tr = c.pc.addTransceiver(t, {
            direction: 'sendonly',
            streams: [stream],
            sendEncodings: encodings,
        });

        // Firefox before 110 does not implement sendEncodings.
        try {
            let p = tr.sender.getParameters();
            if(!p.encodings) {
                p.encodings = encodings;
                tr.sender.setParameters(p);
            }
        } catch(e) {
        }
    }

    // c.stream might be different from stream if there's a filter
    c.stream.getTracks().forEach(addUpTrack);

    stream.onaddtrack = function(e) {
        addUpTrack(e.track);
    };

    stream.onremovetrack = function(e) {
        let t = e.track;
        let sender = c.pc.getSenders().find(s => s.track === t);
        if(sender)
            c.pc.removeTrack(sender);
        else
            console.warn('Removing unknown track');
        if(!c.pc.getSenders().some(s => s.track)) {
            stream.onaddtrack = null;
            stream.onremovetrack = null;
            c.close();
        }
    };

    c.onstats = gotUpStats;
    c.setStatsInterval(2000);
}

/** Replaces c with a freshly created stream. */
async function replaceUpStream(c) {
    await removeFilter(c);
    let cn = newUpStream(c.localId);
    cn.label = c.label;
    if(c.userdata.filterDefinition)
        cn.userdata.filterDefinition = c.userdata.filterDefinition;
    if(c.userdata.onclose)
        cn.userdata.onclose = c.userdata.onclose;
    let media = byId('media-' + c.localId);
    try {
        await setUpStream(cn, c.stream);
    } catch(e) {
        console.error(e);
        displayError(e);
        cn.close();
        c.close();
        return null;
    }
    await setMedia(cn, cn.label === 'camera' && getSettings().mirrorView,
                   cn.label === 'video' && media);
    return cn;
}

/** Replaces all up streams with the given label (all if label is null). */
async function replaceUpStreams(label) {
    let promises = [];
    for(let id in serverConnection.up) {
        let c = serverConnection.up[id];
        if(label && c.label !== label)
            continue;
        promises.push(replaceUpStream(c));
    }
    await Promise.all(promises);
}

/** Closes and reopens the camera then replaces the camera stream. */
function replaceCameraStream() {
    let c = findUpMedia('camera');
    if(c)
        addLocalMedia(c.localId);
}

async function addLocalMedia(localId) {
    let settings = getSettings();

    let audio = settings.audio ? {deviceId: settings.audio} : false;
    let video = settings.video ? {deviceId: settings.video} : false;

    if(video) {
        let resolution = settings.resolution;
        if(resolution) {
            video.width = {ideal: resolution[0]};
            video.height = {ideal: resolution[1]};
        } else if(settings.blackboardMode) {
            video.width = {min: 640, ideal: 1920};
            video.height = {min: 400, ideal: 1080};
        } else {
            video.aspectRatio = {ideal: 4 / 3};
        }
    }

    if(audio && !settings.preprocessing) {
        audio.echoCancellation = false;
        audio.noiseSuppression = false;
        audio.autoGainControl = false;
    }

    let old = serverConnection.findByLocalId(localId);
    if(old) {
        // make sure that the camera is released before we try to reopen it
        await removeFilter(old);
        stopStream(old.stream);
    }

    let stream = null;
    try {
        stream = await navigator.mediaDevices.getUserMedia({audio, video});
    } catch(e) {
        displayError(e);
        return;
    }

    setMediaChoices(true);

    let c;
    try {
        c = newUpStream(localId);
    } catch(e) {
        console.log(e);
        displayError(e);
        return;
    }

    c.label = 'camera';

    if(video && settings.filter) {
        let filter = filters[settings.filter];
        if(filter)
            c.userdata.filterDefinition = filter;
        else
            displayWarning(`Unknown filter ${settings.filter}`);
    }

    try {
        await setUpStream(c, stream);
        await setMedia(c, settings.mirrorView);
    } catch(e) {
        console.error(e);
        displayError(e);
        c.close();
    }
    setButtonsVisibility();
}

let safariScreenshareDone = false;

async function addShareMedia() {
    if(!safariScreenshareDone) {
        if(isSafari()) {
            let ok = confirm(
                'Screen sharing in Safari is broken.  ' +
                    'It will work at first, ' +
                    'but then your video will randomly freeze.  ' +
                    'Are you sure that you wish to enable screensharing?'
            );
            if(!ok)
                return;
        }
        safariScreenshareDone = true;
    }

    let stream = null;
    try {
        if(!('getDisplayMedia' in navigator.mediaDevices))
            throw new Error('Your browser does not support screen sharing');
        stream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: true,
        });
    } catch(e) {
        console.error(e);
        displayError(e);
        return;
    }

    let c = newUpStream();
    c.label = 'screenshare';
    await setUpStream(c, stream);
    await setMedia(c);
    setButtonsVisibility();
}

async function addFileMedia(file) {
    let url = URL.createObjectURL(file);
    let video = document.createElement('video');
    video.src = url;
    video.controls = true;
    let stream;
    if(video.captureStream)
        stream = video.captureStream();
    else if(video.mozCaptureStream)
        stream = video.mozCaptureStream();
    else {
        displayError("This browser doesn't support file playback");
        return;
    }

    let c = newUpStream();
    c.label = 'video';
    c.userdata.onclose = function() {
        let media = byId('media-' + this.localId);
        if(media && media.src) {
            URL.revokeObjectURL(media.src);
            media.src = null;
        }
    };
    await setUpStream(c, stream);

    let presenting = !!findUpMedia('camera');
    let muted = getSettings().localMute;
    if(presenting && !muted) {
        setLocalMute(true, true);
        displayWarning('You have been muted');
    }

    await setMedia(c, false, video);
    c.userdata.play = true;
    setButtonsVisibility();
}

function stopStream(s) {
    s.getTracks().forEach(t => {
        try {
            t.stop();
        } catch(e) {
            console.warn(e);
        }
    });
}

/** Closes all up streams with the given label (all if label is null). */
function closeUpMedia(label) {
    for(let id in serverConnection.up) {
        let c = serverConnection.up[id];
        if(label && c.label !== label)
            continue;
        c.close();
    }
}

function findUpMedia(label) {
    if(!serverConnection)
        return null;
    for(let id in serverConnection.up) {
        let c = serverConnection.up[id];
        if(c.label === label)
            return c;
    }
    return null;
}

function muteLocalTracks(mute) {
    if(!serverConnection)
        return;
    for(let id in serverConnection.up) {
        let c = serverConnection.up[id];
        if(c.label === 'camera') {
            c.stream.getTracks().forEach(t => {
                if(t.kind === 'audio')
                    t.enabled = !mute;
            });
        }
    }
}

/* ======================================================================
 * Down rate
 * ==================================================================== */

function forceDownRate(id, force, value) {
    let c = serverConnection.down[id];
    if(!c)
        throw new Error('Unknown down stream');
    if('requested' in c.userdata) {
        if(force)
            c.userdata.requested.force = !!value;
        else
            delete(c.userdata.requested.force);
    } else if(force) {
        c.userdata.requested = {force: value};
    }
    reconsiderDownRate(id);
}

/** Maps 'video' to 'video-low'.  Returns null if nothing changed. */
function mapVideoToLow(requested) {
    let found = false;
    let result = requested.map(r => {
        if(r === 'video') {
            found = true;
            return 'video-low';
        }
        return r;
    });
    return found ? result : null;
}

/** Request low-rate video for streams displayed in small tiles. */
function reconsiderDownRate(id) {
    if(!serverConnection)
        return;
    if(!id) {
        for(let id in serverConnection.down)
            reconsiderDownRate(id);
        return;
    }
    let c = serverConnection.down[id];
    if(!c)
        throw new Error('Unknown down stream');
    // Galène drops the connection when we ask for a stream it has just
    // replaced, which senders do right after someone joins (simulcast).  So
    // leave new streams alone for a while; setMediaStatus calls us again.
    let ice = c.pc && c.pc.iceConnectionState;
    if(ice !== 'connected' && ice !== 'completed')
        return;
    let age = Date.now() - (c.userdata.created || 0);
    if(age < downRateGracePeriod) {
        setTimeout(scheduleReconsiderDownRate, downRateGracePeriod - age);
        return;
    }
    let normalrequest = mapRequestLabel(getSettings().request, c.label);
    let requestlow = mapVideoToLow(normalrequest);
    if(requestlow === null)
        return;

    let old = c.userdata.requested;
    let low = false;
    if(old && ('force' in old)) {
        low = old.force;
    } else {
        let media = byId('media-' + c.localId);
        if(!media)
            return;
        let w = media.scrollWidth;
        let h = media.scrollHeight;
        if(w && h && w * h <= 320 * 240)
            low = true;
    }

    if(low !== !!(old && old.low)) {
        if('requested' in c.userdata)
            c.userdata.requested.low = low;
        else
            c.userdata.requested = {low: low};
        c.request(low ? requestlow : null);
    }
}

const downRateGracePeriod = 4000;
let reconsiderDownRateTimer = null;

function scheduleReconsiderDownRate() {
    if(reconsiderDownRateTimer)
        return;
    reconsiderDownRateTimer = setTimeout(() => {
        reconsiderDownRateTimer = null;
        reconsiderDownRate();
    }, 200);
}

/* ======================================================================
 * Video tiles
 * ==================================================================== */

/** Stage streams (screen shares and files) get the big area. */
function isStageLabel(label) {
    return label === 'screenshare' || label === 'video';
}

/**
 * setMedia adds or updates the tile for stream c.
 *
 * @param {Stream} c
 * @param {boolean} [mirror] - whether to mirror the video
 * @param {HTMLVideoElement} [video] - an element with native controls to use
 */
async function setMedia(c, mirror, video) {
    let div = byId('peer-' + c.localId);
    if(!div) {
        div = byId('tile-tpl').content.firstElementChild.cloneNode(true);
        div.id = 'peer-' + c.localId;
        div.classList.add(c.up ? 'up' : 'down');
        if(c.label)
            div.classList.add('label-' + c.label);
        div.dataset.source = c.up ? serverConnection.id : (c.source || '');
        let avatar = div.querySelector('.avatar span');
        avatar.textContent = initials(c.username);
        avatar.style.setProperty('--hue', nameHue(c.username || ''));
        (isStageLabel(c.label) ? byId('stage') : byId('peers')).appendChild(div);
    }

    showHideMedia(c, div);

    let media = byId('media-' + c.localId);
    if(!media) {
        if(video) {
            media = video;
        } else {
            media = document.createElement('video');
            if(c.up)
                media.muted = true;
        }
        media.classList.add('media');
        media.autoplay = true;
        media.playsInline = true;
        media.id = 'media-' + c.localId;
        div.prepend(media);
        addCustomControls(media, div, c, !!video);
    }

    media.classList.toggle('mirror', !!mirror);

    if(!video && media.srcObject !== c.stream)
        media.srcObject = c.stream;

    if(!c.up) {
        div.onfullscreenchange = function(e) {
            forceDownRate(c.id, document.fullscreenElement === div, false);
        };
    }

    let hasVideo = !!video ||
        !!(c.stream && c.stream.getVideoTracks().length > 0);
    div.classList.toggle('no-video', !hasVideo);

    let label = div.querySelector('.label');
    if(!label.dataset.init) {
        label.dataset.init = '1';
        label.dataset.showFallback = 'false';
        label.onclick = function(e) {
            e.stopPropagation();
            label.dataset.showFallback =
                label.dataset.showFallback === 'true' ? 'false' : 'true';
            updateLabelElement(label);
        };
    }

    setUpLabel(c, '');
    setMediaStatus(c);
    setTileUserStatus(div);
    setMeter(c);
    layout();
}

/** Hide audio-only down streams unless "display all" is set. */
function showHideMedia(c, elt) {
    let display = c.up || getSettings().displayAll;
    if(!display && c.stream)
        display = c.stream.getVideoTracks().length > 0;
    elt.classList.toggle('peer-hidden', !display);
}

/** Reset the source of the media element, unfreezing frozen frames. */
function resetMedia(c) {
    let media = byId('media-' + c.localId);
    if(!media) {
        console.error('Resetting unknown media element');
        return;
    }
    media.srcObject = media.srcObject;
}

function addCustomControls(media, container, c, toponly) {
    let controls = container.querySelector('.tile-controls');
    if(toponly) {
        controls.remove();
    } else {
        media.controls = false;
        if(c.up && c.label === 'camera')
            controls.querySelector('.volume').remove();
        else
            setVolumeButton(media.muted,
                            controls.querySelector('.volume-mute'),
                            controls.querySelector('.volume-slider'));
    }
    if(!c.up)
        container.querySelector('.video-stop').remove();
    registerControlHandlers(c.localId, media, container);
}

function setVolumeButton(muted, button, slider) {
    button.innerHTML = svgIcon(muted ? 'volume-off' : 'volume');
    button.title = muted ? 'Unmute' : 'Mute';
    button.setAttribute('aria-label', button.title);
    slider.disabled = muted;
}

function registerControlHandlers(localId, media, container) {
    let play = container.querySelector('.video-play');
    if(play) {
        play.onclick = function(e) {
            e.preventDefault();
            media.play().catch(e => displayError(e));
        };
    }
    media.addEventListener('pause', () => container.classList.add('paused'));
    media.addEventListener('playing', () => container.classList.remove('paused'));

    let stop = container.querySelector('.video-stop');
    if(stop) {
        stop.onclick = function(e) {
            e.preventDefault();
            try {
                let c = serverConnection.findByLocalId(localId);
                if(!c)
                    throw new Error('Closing unknown stream');
                c.close();
            } catch(e) {
                console.error(e);
                displayError(e);
            }
        };
    }

    let mute = container.querySelector('.volume-mute');
    let slider = container.querySelector('.volume-slider');
    if(mute && slider) {
        mute.onclick = function(e) {
            e.preventDefault();
            media.muted = !media.muted;
            setVolumeButton(media.muted, mute, slider);
        };
        slider.oninput = function() {
            media.volume = parseFloat(slider.value) / 100;
        };
    }

    let pip = container.querySelector('.pip');
    if(pip) {
        if(HTMLVideoElement.prototype.requestPictureInPicture) {
            pip.onclick = function(e) {
                e.preventDefault();
                media.requestPictureInPicture().catch(e => displayError(e));
            };
        } else {
            pip.remove();
        }
    }

    let fs = container.querySelector('.fullscreen');
    let toggleFullscreen = function() {
        if(document.fullscreenElement === container)
            document.exitFullscreen();
        else if(container.requestFullscreen)
            container.requestFullscreen().catch(e => displayError(e));
        else if(media.webkitEnterFullscreen)
            media.webkitEnterFullscreen();
        else
            displayWarning('Full screen not supported!');
    };
    if(fs) {
        if(container.requestFullscreen || media.webkitEnterFullscreen) {
            fs.onclick = function(e) {
                e.preventDefault();
                toggleFullscreen();
            };
        } else {
            fs.remove();
        }
    }
    container.addEventListener('dblclick', e => {
        if(e.target === media && !media.controls)
            toggleFullscreen();
    });
}

function delMedia(localId) {
    let peer = byId('peer-' + localId);
    if(!peer)
        throw new Error('Removing unknown media');
    let media = byId('media-' + localId);
    if(media)
        media.srcObject = null;
    delMeter(localId);
    peer.remove();
    setButtonsVisibility();
    layout();
}

function setMediaStatus(c) {
    let state = c && c.pc && c.pc.iceConnectionState;
    let good = state === 'connected' || state === 'completed';

    let media = byId('media-' + c.localId);
    if(!media) {
        console.warn('Setting status of unknown media.');
        return;
    }
    let tile = byId('peer-' + c.localId);
    if(good) {
        tile.classList.remove('media-failed');
        if(!c.up)
            scheduleReconsiderDownRate();
        if(c.userdata.play) {
            media.play().catch(e => {
                console.error(e);
                displayError(e);
            });
            delete(c.userdata.play);
        }
    } else {
        tile.classList.add('media-failed');
        tile.querySelector('.tile-status').textContent =
            state === 'failed' ? 'Connection failed, retrying…' : 'Connecting…';
    }

    if(!c.up && state === 'failed') {
        let from = c.username ?
            `from user ${c.username}` : 'from anonymous user';
        displayWarning(`Cannot receive media ${from}, still trying...`);
    }
}

function setUpLabel(c, fallback) {
    let tile = byId('peer-' + c.localId);
    if(!tile)
        return;
    let label = tile.querySelector('.label');
    let name = c.username || '(anon)';
    if(c.label === 'screenshare')
        name += ' · screen';
    else if(c.label === 'video')
        name += ' · file';
    if(c.up && c.label === 'camera')
        name += ' (you)';
    label.dataset.defaultText = name;
    label.dataset.fallbackText = fallback || '';
    updateLabelElement(label);
}

function updateLabelElement(label) {
    let showFallback = label.dataset.showFallback === 'true';
    label.querySelector('.name').textContent = showFallback ?
        (label.dataset.fallbackText || '(unknown)') : label.dataset.defaultText;
    label.classList.toggle('label-fallback', showFallback);
}

/** Show the raised hand on the tiles of a user. */
function setTileUserStatus(tile) {
    let u = serverConnection && serverConnection.users[tile.dataset.source];
    tile.classList.toggle('raised', !!(u && u.data && u.data.raisehand));
}

/**
 * Fit the tiles of a container: pick the column count that makes 16:9
 * tiles as large as possible.
 */
function fitTiles(container) {
    let tiles = [...container.children].filter(t => !t.classList.contains('peer-hidden'));
    let n = tiles.length;
    if(!n || container.classList.contains('strip'))
        return;
    let style = getComputedStyle(container);
    let gap = parseFloat(style.columnGap) || 12;
    let W = container.clientWidth;
    let H = container.clientHeight;
    if(!W || !H)
        return;
    let best = 0;
    for(let cols = 1; cols <= n; cols++) {
        let rows = Math.ceil(n / cols);
        let w = Math.min((W - gap * (cols - 1)) / cols,
                         ((H - gap * (rows - 1)) / rows) * 16 / 9);
        best = Math.max(best, w);
    }
    container.style.setProperty('--tile-w', `${Math.floor(best)}px`);
}

function layout() {
    let stage = byId('stage');
    let peers = byId('peers');
    let visible = el => [...el.children].some(t => !t.classList.contains('peer-hidden'));
    let hasStage = visible(stage);
    let hasPeers = visible(peers);
    stage.hidden = !hasStage;
    peers.classList.toggle('strip', hasStage);
    peers.hidden = !hasPeers;
    setVisibility('empty', !hasStage && !hasPeers);
    fitTiles(stage);
    fitTiles(peers);
    scheduleReconsiderDownRate();
}

new ResizeObserver(() => layout()).observe(byId('video-container'));

/* ======================================================================
 * Users
 * ==================================================================== */

/** Lexicographic order, with case differences secondary. */
function stringCompare(a, b) {
    let la = a.toLowerCase();
    let lb = b.toLowerCase();
    if(la < lb) return -1;
    if(la > lb) return +1;
    if(a < b) return -1;
    if(a > b) return +1;
    return 0;
}

function dateFromInput(v) {
    let d = new Date(v);
    if(d.toString() === 'Invalid Date')
        throw new Error('Invalid date');
    return d;
}

function dateToInput(d) {
    let dd = new Date(d);
    dd.setMinutes(dd.getMinutes() - dd.getTimezoneOffset());
    return dd.toISOString().slice(0, -1);
}

function inviteMenu() {
    let d = byId('invite-dialog');
    if(!('HTMLDialogElement' in window) || !d.showModal) {
        displayError("This browser doesn't support modal dialogs");
        return;
    }
    d.returnValue = '';
    byId('invite-cancel').onclick = function(e) { d.close('cancel'); };
    getInputElement('invite-username').value = '';
    let now = new Date();
    now.setMilliseconds(0);
    now.setSeconds(0);
    let nb = getInputElement('invite-not-before');
    nb.min = dateToInput(now);
    nb.value = '';
    let ex = getInputElement('invite-expires');
    let expires = new Date(now);
    expires.setDate(expires.getDate() + 2);
    ex.min = dateToInput(now);
    ex.value = dateToInput(expires);
    d.showModal();
}

byId('invite-dialog').onclose = function(e) {
    if(this.returnValue !== 'invite')
        return;
    let username = getInputElement('invite-username').value.trim() || null;
    let nb = getInputElement('invite-not-before');
    let notBefore = null;
    if(nb.value) {
        try {
            notBefore = dateFromInput(nb.value);
        } catch(e) {
            displayError(`Couldn't parse ${nb.value}: ${e.message}`);
            return;
        }
    }
    let ex = getInputElement('invite-expires');
    let expires = null;
    if(ex.value) {
        try {
            expires = dateFromInput(ex.value);
        } catch(e) {
            displayError(`Couldn't parse ${ex.value}: ${e.message}`);
            return;
        }
    }
    let template = {};
    if(username)
        template.username = username;
    if(notBefore)
        template['not-before'] = notBefore;
    if(expires)
        template.expires = expires;
    makeToken(template);
};

byId('invite-button').onclick = () => inviteMenu();

/** Prefill the chat input with a private message to a user. */
function privateMessageTo(name) {
    let input = byId('input');
    let quoted = /[\s"'\\]/.test(name) ?
        '"' + name.replace(/["\\]/g, '\\$&') + '"' : name;
    input.value = `/msg ${quoted} `;
    setChatVisible(true);
    input.focus();
}

function userMenu(elt) {
    let id = elt.id.slice('user-'.length);
    let user = serverConnection.users[id];
    if(!user)
        throw new Error("Couldn't find user");
    let items = [];
    if(id === serverConnection.id) {
        if(user.data.raisehand)
            items.push({label: 'Lower hand', onClick: () => {
                serverConnection.userAction('setdata', serverConnection.id,
                                            {raisehand: null});
            }});
        else
            items.push({label: 'Raise hand', onClick: () => {
                serverConnection.userAction('setdata', serverConnection.id,
                                            {raisehand: true});
            }});
        if(serverConnection.version !== '1' && hasPerm('token'))
            items.push({label: 'Invite user', onClick: inviteMenu});
        if(hasPerm('present') && canFile())
            items.push({label: 'Broadcast file', onClick: presentFile});
        items.push({label: 'Restart media', onClick: renegotiateStreams});
    } else {
        let perms = user.permissions || [];
        if(user.username)
            items.push({label: 'Send private message', onClick: () => {
                privateMessageTo(user.username);
            }});
        items.push({label: 'Send file', onClick: () => sendFile(id)});
        if(hasPerm('op')) {
            items.push({type: 'separator'});
            if(perms.indexOf('present') >= 0)
                items.push({label: 'Forbid presenting', onClick: () => {
                    serverConnection.userAction('unpresent', id);
                }});
            else
                items.push({label: 'Allow presenting', onClick: () => {
                    serverConnection.userAction('present', id);
                }});
            if(perms.indexOf('op') >= 0)
                items.push({label: 'Remove operator', onClick: () => {
                    serverConnection.userAction('unop', id);
                }});
            else
                items.push({label: 'Make operator', onClick: () => {
                    serverConnection.userAction('op', id);
                }});
            if(perms.indexOf('message') >= 0)
                items.push({label: 'Forbid chatting', onClick: () => {
                    serverConnection.userAction('shutup', id);
                }});
            else
                items.push({label: 'Allow chatting', onClick: () => {
                    serverConnection.userAction('unshutup', id);
                }});
            items.push({label: 'Mute', onClick: () => {
                serverConnection.userMessage('mute', id);
            }});
            items.push({label: 'Identify', onClick: () => {
                serverConnection.userAction('identify', id);
            }});
            items.push({label: 'Kick out', danger: true, onClick: () => {
                serverConnection.userAction('kick', id);
            }});
        }
    }
    openMenu(items, elt.querySelector('.user-btn'));
}

function addUser(id, userinfo) {
    let div = byId('users');
    let user = document.createElement('li');
    user.id = 'user-' + id;
    user.className = 'user';
    let button = document.createElement('button');
    button.type = 'button';
    button.className = 'user-btn';
    button.setAttribute('aria-haspopup', 'menu');
    button.innerHTML =
        '<span class="avatar-sm"></span><span class="user-name"></span>' +
        `<span class="user-icons"><span class="ui-hand" title="Hand raised">${svgIcon('hand')}</span>` +
        `<span class="ui-mic" title="Microphone on">${svgIcon('mic')}</span>` +
        `<span class="ui-cam" title="Sending video">${svgIcon('video')}</span>` +
        `<span class="ui-more">${svgIcon('more')}</span></span>`;
    button.onclick = () => userMenu(user);
    user.appendChild(button);
    setUserStatus(id, user, userinfo);

    let us = div.children;
    if(id === serverConnection.id) {
        div.prepend(user);
    } else {
        let placed = false;
        if(userinfo.username) {
            for(let child of us) {
                let childid = child.id.slice('user-'.length);
                if(childid === serverConnection.id)
                    continue;
                let childuser = serverConnection.users[childid] || null;
                let childname = (childuser && childuser.username) || null;
                if(!childname || stringCompare(childname, userinfo.username) > 0) {
                    div.insertBefore(user, child);
                    placed = true;
                    break;
                }
            }
        }
        if(!placed)
            div.appendChild(user);
    }
    updateUserCount();
}

function changeUser(id, userinfo) {
    let elt = byId('user-' + id);
    if(!elt) {
        console.warn('Unknown user ' + id);
        return;
    }
    setUserStatus(id, elt, userinfo);
}

function setUserStatus(id, elt, userinfo) {
    let name = userinfo.username || '(anon)';
    let self = serverConnection && id === serverConnection.id;
    let nameElt = elt.querySelector('.user-name');
    nameElt.textContent = name;
    if(self) {
        let you = document.createElement('span');
        you.className = 'you';
        you.textContent = ' (you)';
        nameElt.appendChild(you);
    }
    let avatar = elt.querySelector('.avatar-sm');
    avatar.textContent = initials(userinfo.username);
    avatar.style.setProperty('--hue', nameHue(userinfo.username || ''));
    let perms = userinfo.permissions || [];
    elt.classList.toggle('system', perms.indexOf('system') >= 0);
    elt.classList.toggle('op', perms.indexOf('op') >= 0);
    elt.classList.toggle('user-status-raisehand', !!userinfo.data.raisehand);

    let microphone = false, camera = false;
    for(let label in userinfo.streams) {
        for(let kind in userinfo.streams[label]) {
            if(kind === 'audio')
                microphone = true;
            else
                camera = true;
        }
    }
    elt.classList.toggle('user-status-camera', camera);
    elt.classList.toggle('user-status-microphone', microphone);

    let status = [];
    if(userinfo.data.raisehand) status.push('hand raised');
    if(camera) status.push('video');
    if(microphone) status.push('audio');
    elt.querySelector('.user-btn').setAttribute(
        'aria-label', name + (self ? ' (you)' : '') +
            (status.length ? ', ' + status.join(', ') : ''));

    for(let tile of document.querySelectorAll('.tile'))
        if(tile.dataset.source === id)
            setTileUserStatus(tile);

    if(self) {
        let raise = byId('raisebutton');
        raise.classList.toggle('active', !!userinfo.data.raisehand);
        raise.setAttribute('aria-pressed', userinfo.data.raisehand ? 'true' : 'false');
        raise.title = userinfo.data.raisehand ? 'Lower hand' : 'Raise hand';
        raise.setAttribute('aria-label', raise.title);
    }
}

function delUser(id) {
    let user = byId('user-' + id);
    if(user)
        user.remove();
    updateUserCount();
}

function updateUserCount() {
    let users = serverConnection ? serverConnection.users : {};
    let recording = false;
    let n = 0;
    for(let id in users) {
        let perms = users[id].permissions || [];
        if(perms.indexOf('system') >= 0)
            recording = true;
        else
            n++;
    }
    byId('user-count').textContent = n ? String(n) : '';
    setVisibility('recording-pill', recording);
}

function gotUser(id, kind) {
    switch(kind) {
    case 'add':
        addUser(id, serverConnection.users[id]);
        if(Object.keys(serverConnection.users).length === 3)
            reconsiderSendParameters();
        break;
    case 'delete':
        delUser(id);
        if(Object.keys(serverConnection.users).length < 3)
            scheduleReconsiderParameters();
        break;
    case 'change':
        changeUser(id, serverConnection.users[id]);
        updateUserCount();
        break;
    default:
        console.warn('Unknown user kind', kind);
        break;
    }
}

function displayUsername() {
    byId('userspan').textContent = serverConnection.username || '(anon)';
    let avatar = byId('profile-avatar');
    avatar.textContent = initials(serverConnection.username);
    avatar.style.setProperty('--hue', nameHue(serverConnection.username || ''));
    let op = hasPerm('op');
    let present = hasPerm('present');
    let text = '';
    if(op && present)
        text = 'Operator, presenter';
    else if(op)
        text = 'Operator';
    else if(present)
        text = 'Presenter';
    byId('permspan').textContent = text;
}

let presentRequested = null;

function capitalise(s) {
    if(s.length <= 0)
        return s;
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function setTitle(title) {
    title = title || '2gether';
    document.title = title === '2gether' ? title : `${title} · 2gether`;
    byId('title').textContent = title;
    byId('login-title').textContent = title;
}

/**
 * Under Safari, we request access to the microphone at startup in order to
 * enable autoplay.
 */
let safariStream = null;

async function openSafariStream() {
    if(!isSafari())
        return;
    if(!safariStream)
        safariStream = await navigator.mediaDevices.getUserMedia({audio: true});
}

async function closeSafariStream() {
    if(!safariStream)
        return;
    stopStream(safariStream);
    safariStream = null;
}

async function gotJoined(kind, group, perms, status, data, error, message) {
    let present = presentRequested;
    presentRequested = null;

    switch(kind) {
    case 'fail':
        if(probingState === 'probing' && error === 'need-username') {
            probingState = 'need-username';
            setVisibility('passwordform', false);
        } else {
            // Keep the invitation on other failures (locked group, taken
            // username...); forget it once the server rejects it.
            if(token && message === 'not authorised') {
                forgetInvite(group);
                token = null;
                probingState = null;
                setVisibility('userform', true);
                disconnectReason = 'This invitation is no longer valid. ' +
                    'Sign in with a username and password, or ask for a new link.';
            }
            displayError('The server said: ' + message);
        }
        closeSafariStream();
        this.close();
        setButtonsVisibility();
        return;
    case 'redirect':
        closeSafariStream();
        this.close();
        token = null;
        document.location.href = message;
        return;
    case 'leave':
        closeSafariStream();
        this.close();
        setButtonsVisibility();
        setChangePassword(null);
        return;
    case 'join':
    case 'change':
        if(probingState === 'probing') {
            probingState = 'success';
            setVisibility('userform', false);
            setVisibility('passwordform', false);
            closeSafariStream();
            this.close();
            setButtonsVisibility();
            return;
        }
        // don't discard endPoint and friends
        for(let key in status)
            groupStatus[key] = status[key];
        setTitle((status && status.displayName) || capitalise(group));
        if(kind === 'join') {
            if(token)
                saveInvite(group, token, this.username);
            addRecentMeeting(group, byId('title').textContent, location.pathname);
            if(!hasPerm('op'))
                lastLogin = null;
        }
        setVisibility('locked-pill', !!(status && status.locked));
        displayUsername();
        setButtonsVisibility();
        setChangePassword(pwAuth && !!groupStatus.canChangePassword &&
                          serverConnection.username);
        openSafariStream();
        if(kind === 'change')
            return;
        break;
    default:
        token = null;
        displayError('Unknown join message');
        closeSafariStream();
        this.close();
        return;
    }

    setView(true);

    let input = byId('input');
    input.placeholder = 'Type /help for help';
    setTimeout(() => { input.placeholder = 'Message everyone'; }, 8000);

    if(status.locked)
        displayWarning('This group is locked');

    if(typeof RTCPeerConnection === 'undefined')
        displayWarning("This browser doesn't support WebRTC");
    else
        this.request(mapRequest(getSettings().request));

    if(('mediaDevices' in navigator) &&
       ('getUserMedia' in navigator.mediaDevices) &&
       hasPerm('present') && !findUpMedia('camera')) {
        if(present) {
            if(present === 'mike')
                updateSettings({video: ''});
            else if(present === 'both')
                delSetting('video');
            reflectSettings();

            let button = byId('presentbutton');
            button.disabled = true;
            try {
                await addLocalMedia();
            } finally {
                button.disabled = false;
            }
        } else {
            displayMessage('Press Enable to enable your camera or microphone');
        }
    }
}

/* ======================================================================
 * File transfer
 * ==================================================================== */

function gotFileTransfer(f) {
    f.onevent = gotFileTransferEvent;
    let div = document.createElement('div');
    div.id = 'file-' + f.fullid();
    div.className = 'msg private file-transfer';
    let p = document.createElement('p');
    p.className = 'ft-text';
    p.innerHTML = svgIcon('file');
    let text = document.createElement('span');
    if(f.up)
        text.textContent =
            `We have offered to send a file called "${f.name}" to user ${f.username}.`;
    else
        text.textContent =
            `User ${f.username} offered to send us a file called "${f.name}" of size ${f.size}.`;
    p.appendChild(text);
    div.appendChild(p);
    let actions = document.createElement('div');
    actions.className = 'ft-actions';
    if(!f.up) {
        let byes = document.createElement('button');
        byes.type = 'button';
        byes.className = 'btn primary small ft-yes';
        byes.textContent = 'Accept';
        byes.onclick = () => f.receive();
        actions.appendChild(byes);
    }
    let bno = document.createElement('button');
    bno.type = 'button';
    bno.className = 'btn small ft-no';
    bno.textContent = f.up ? 'Cancel' : 'Reject';
    bno.onclick = () => f.cancel();
    actions.appendChild(bno);
    div.appendChild(actions);
    let statusp = document.createElement('p');
    statusp.className = 'ft-status';
    let status = document.createElement('span');
    status.className = 'ft-status-text';
    if(!f.up)
        status.textContent = '(Choosing "Accept" will disclose your IP address.)';
    statusp.appendChild(status);
    div.appendChild(statusp);
    appendToChat(div);
    lastMessage = {};
    return div;
}

function setFileStatus(f, status, value) {
    let div = byId('file-' + f.fullid());
    if(!div)
        throw new Error("Couldn't find file transfer");
    div.querySelector('.ft-status-text').textContent = status;
    if(value) {
        let progress = div.querySelector('progress');
        if(progress) {
            progress.value = value;
            div.querySelector('.ft-percent').textContent =
                `${Math.round(100 * value / progress.max)}%`;
        }
    }
}

function createFileProgress(f, max) {
    let div = byId('file-' + f.fullid());
    let progress = document.createElement('progress');
    progress.max = max;
    progress.value = 0;
    let text = document.createElement('span');
    text.className = 'ft-percent';
    text.textContent = '0%';
    div.querySelector('.ft-status').append(progress, text);
}

function delFileStatusButtons(f, delyes, delno, delprogress) {
    let div = byId('file-' + f.fullid());
    if(!div)
        throw new Error("Couldn't find file div");
    if(delyes)
        div.querySelector('.ft-yes')?.remove();
    if(delno)
        div.querySelector('.ft-no')?.remove();
    if(delprogress) {
        div.querySelector('progress')?.remove();
        div.querySelector('.ft-percent')?.remove();
    }
}

function gotFileTransferEvent(state, data) {
    let f = this;
    switch(state) {
    case 'inviting':
        break;
    case 'connecting':
        delFileStatusButtons(f, true, false);
        setFileStatus(f, 'Connecting...');
        createFileProgress(f, f.size);
        break;
    case 'connected':
        setFileStatus(f, f.up ? 'Sending...' : 'Receiving...', f.datalen);
        break;
    case 'done':
        delFileStatusButtons(f, true, true, true);
        setFileStatus(f, 'Done.');
        if(!f.up) {
            let url = URL.createObjectURL(data);
            let a = document.createElement('a');
            a.href = url;
            a.textContent = f.name;
            a.download = f.name;
            a.type = f.mimetype;
            a.click();
            URL.revokeObjectURL(url);
        }
        break;
    case 'cancelled':
        delFileStatusButtons(f, true, true, true);
        setFileStatus(f, data ? `Cancelled: ${data.toString()}.` : 'Cancelled.');
        break;
    case 'closed':
        break;
    default:
        console.error(`Unexpected state "${state}"`);
        f.cancel(`unexpected state "${state}" (this shouldn't happen)`);
        break;
    }
}

/* ======================================================================
 * User messages
 * ==================================================================== */

function groupsBase() {
    let url = window.location.href;
    if(!url.endsWith(group + '/'))
        return '';
    return url.slice(0, -(group.length + 1));
}

function addButton(elt, title, icon) {
    let button = document.createElement('button');
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.className = 'icon-btn small message-button';
    button.innerHTML = svgIcon(icon);
    elt.appendChild(button);
    return button;
}

function gotUserMessage(id, dest, username, time, privileged, kind, error, message) {
    switch(kind) {
    case 'kicked':
    case 'error':
    case 'warning':
    case 'info': {
        if(!privileged) {
            console.error(`Got unprivileged message of kind ${kind}`);
            return;
        }
        let from = id ? (username || 'Anonymous') : 'The Server';
        if(kind === 'kicked')
            disconnectReason = `You were kicked out. ${from} said: ${message}`;
        displayError(`${from} said: ${message}`, kind);
        break;
    }
    case 'mute': {
        if(!privileged) {
            console.error(`Got unprivileged message of kind ${kind}`);
            return;
        }
        setLocalMute(true, true);
        let by = username ? ' by ' + username : '';
        displayWarning(`You have been muted${by}`);
        break;
    }
    case 'clearchat': {
        if(!privileged) {
            console.error(`Got unprivileged message of kind ${kind}`);
            return;
        }
        clearChat(message && message.id, message && message.userId);
        break;
    }
    case 'token': {
        if(!privileged) {
            console.error(`Got unprivileged message of kind ${kind}`);
            return;
        }
        if(error) {
            displayError(`Token operation failed: ${message}`);
            return;
        }
        if(typeof message !== 'object') {
            displayError('Unexpected type for token');
            return;
        }
        let f = formatToken(message, false);
        let body = formatText(f[0] + ': ' + f[1]);
        body.classList.add('token');
        let actions = document.createElement('div');
        actions.className = 'token-actions';
        if(navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            let button = addButton(actions, 'Copy invitation', 'copy');
            button.onclick = async () => {
                try {
                    await navigator.clipboard.writeText(f[0] + ': ' + f[1]);
                    displayMessage('Invitation copied to clipboard');
                } catch(e) {
                    console.warn('Copy failed:', e);
                    displayError("Couldn't copy invitation");
                }
            };
        }
        if(typeof navigator.share === 'function') {
            let button = addButton(actions, 'Share invitation', 'share');
            button.onclick = async () => {
                try {
                    await navigator.share({
                        title: `Invitation to group ${message.group}`,
                        text: f[0],
                        url: f[1],
                    });
                } catch(e) {
                    if(e.name === 'AbortError')
                        return;
                    console.warn('Share failed:', e);
                    displayError("Couldn't share invitation");
                }
            };
        }
        if(actions.childElementCount)
            body.appendChild(actions);
        localMessage(body);
        setChatVisible(true);
        break;
    }
    case 'tokenlist': {
        if(!privileged) {
            console.error(`Got unprivileged message of kind ${kind}`);
            return;
        }
        if(error) {
            displayError(`Token operation failed: ${message}`);
            return;
        }
        let s = '';
        for(let t of message) {
            let f = formatToken(t, true);
            s = s + f[0] + ': ' + f[1] + '\n';
        }
        localMessage(s || 'No invitations.');
        break;
    }
    case 'userinfo': {
        if(!privileged) {
            console.error(`Got unprivileged message of kind ${kind}`);
            return;
        }
        let u = message.username ?
            'username ' + message.username : 'unknown username';
        let a = message.address ?
            'address ' + message.address : 'unknown address';
        localMessage(`User ${message.id} has ${u} and ${a}.`);
        break;
    }
    case 'subgrouplist': {
        if(id) {
            console.error(`Got message kind ${kind} not from server`);
            return;
        }
        let div = document.createElement('div');
        if(message.length == 0) {
            div.textContent = 'No subgroups.';
        } else {
            let base = groupsBase();
            for(let i = 0; i < message.length; i++) {
                if(i != 0)
                    div.appendChild(document.createElement('br'));
                let sg = message[i];
                let g;
                if(base) {
                    g = document.createElement('a');
                    g.textContent = sg.name;
                    g.href = base + sg.name + '/';
                    g.target = '_blank';
                } else {
                    g = document.createTextNode(sg.name);
                }
                div.appendChild(g);
                let count =
                    !(sg.clientCount) ? ': empty' :
                    sg.clientCount == 1 ? ': 1 client' :
                    `: ${sg.clientCount} clients`;
                div.appendChild(document.createTextNode(count));
            }
        }
        localMessage(div);
        break;
    }
    default:
        console.warn(`Got unknown user message ${kind}`);
        break;
    }
}

function formatToken(token, details) {
    let url = new URL(window.location.href);
    let params = new URLSearchParams();
    params.append('token', token.token);
    url.search = params.toString();
    let foruser = '', by = '', togroup = '';
    if(token.username)
        foruser = ` for user ${token.username}`;
    if(details) {
        if(token.issuedBy)
            by = ' issued by ' + token.issuedBy;
        if(token.issuedAt) {
            if(by === '')
                by = ' issued at ' + (new Date(token.issuedAt)).toLocaleString();
            else
                by = by + ' at ' + (new Date(token.issuedAt)).toLocaleString();
        }
    } else if(token.group) {
        togroup = ' to group ' + token.group;
    }
    let since = '';
    if(token['not-before'])
        since = ` since ${(new Date(token['not-before'])).toLocaleString()}`;
    let expires = null;
    let until = '';
    if(token.expires) {
        expires = new Date(token.expires);
        until = ` until ${expires.toLocaleString()}`;
    }
    return [
        (expires && (expires >= new Date())) ?
            `Invitation${foruser}${togroup}${by} valid${since}${until}` :
            `Expired invitation${foruser}${togroup}${by}`,
        url.toString(),
    ];
}

/* ======================================================================
 * Chat
 * ==================================================================== */

const urlRegexp = /https?:\/\/[-a-zA-Z0-9@:%/._\\+~#&()=?]+[-a-zA-Z0-9@:%/_\\+~#&()=]/g;

/** Turn text into a div, with links made clickable. */
function formatText(text) {
    let r = new RegExp(urlRegexp);
    let div = document.createElement('div');
    let pos = 0;
    while(true) {
        let m = r.exec(text);
        if(!m)
            break;
        div.appendChild(document.createTextNode(text.slice(pos, m.index)));
        let a = document.createElement('a');
        a.href = m[0];
        a.textContent = m[0];
        a.target = '_blank';
        a.rel = 'noreferrer noopener';
        div.appendChild(a);
        pos = m.index + m[0].length;
    }
    div.appendChild(document.createTextNode(text.slice(pos)));
    return div;
}

function formatTime(time) {
    let delta = Date.now() - time.getTime();
    let m = time.getMinutes();
    if(delta > -30000)
        return time.getHours() + ':' + ((m < 10) ? '0' : '') + m;
    return time.toLocaleString();
}

/** The last message displayed, used to group consecutive messages. */
let lastMessage = {};

function appendToChat(elt) {
    let box = byId('box');
    let atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 60;
    box.appendChild(elt);
    if(atBottom || elt.classList.contains('mine'))
        box.scrollTop = box.scrollHeight;
}

function addToChatbox(id, peerId, dest, nick, time, privileged, history, kind, message) {
    if(kind === 'caption') {
        displayCaption(message);
        return;
    }

    let container = document.createElement('div');
    container.className = 'msg';
    let mine = !!serverConnection && (peerId === serverConnection.id ||
                                      (!peerId && id === serverConnection.id));
    if(mine)
        container.classList.add('mine');
    else if(!peerId)
        container.classList.add('system');
    if(dest)
        container.classList.add('private');
    if(history)
        container.classList.add('history');

    if(id)
        container.dataset.id = id;
    if(peerId) {
        container.dataset.peerId = peerId;
        container.dataset.username = nick || '';
        container.addEventListener('dblclick', () => chatMessageMenu(container));
        if(hasPerm('op')) {
            let more = addButton(container, 'Message actions', 'more');
            more.classList.add('msg-menu');
            more.onclick = () => chatMessageMenu(container, more);
        }
    }

    let body;
    if(message instanceof HTMLElement)
        body = message;
    else if(typeof message === 'string')
        body = formatText(message);
    else
        throw new Error('Cannot add element to chatbox');

    if(kind !== 'me') {
        let doHeader = true;
        if(lastMessage.nick !== (nick || null) ||
           lastMessage.peerId !== (peerId || null) ||
           lastMessage.dest !== (dest || null) ||
           !time || !lastMessage.time) {
            doHeader = true;
        } else {
            let delta = time.getTime() - lastMessage.time.getTime();
            doHeader = delta < 0 || delta > 60000;
        }

        if(doHeader) {
            let header = document.createElement('p');
            header.className = 'msg-head';
            // messages with null id are sent by the server
            if(id || nick) {
                let user = document.createElement('span');
                user.className = 'msg-user';
                let u = dest && serverConnection.users[dest];
                let name = u && u.username;
                if(dest)
                    user.textContent = `${nick || '(anon)'} \u2192 ${name || '(anon)'}`;
                else
                    user.textContent = nick || '(anon)';
                header.appendChild(user);
            }
            if(time) {
                let tm = document.createElement('time');
                tm.textContent = formatTime(time);
                tm.dateTime = time.toISOString();
                header.appendChild(tm);
            }
            container.appendChild(header);
        } else {
            container.classList.add('grouped');
        }

        body.classList.add('msg-body');
        container.appendChild(body);
        lastMessage.nick = nick || null;
        lastMessage.peerId = peerId || null;
        lastMessage.dest = dest || null;
        lastMessage.time = time || null;
    } else {
        container.classList.add('me');
        let line = document.createElement('div');
        line.className = 'msg-body';
        let user = document.createElement('span');
        user.className = 'msg-me-user';
        user.textContent = '* ' + (nick || '(anon)') + ' ';
        line.appendChild(user);
        line.append(...body.childNodes);
        container.appendChild(line);
        lastMessage = {};
    }

    appendToChat(container);

    if(!history && !mine && peerId && byId('left').hidden) {
        unreadCount++;
        updateUnread();
    }
}

function chatMessageMenu(elt, anchor) {
    if(!hasPerm('op'))
        return;
    let messageId = elt.dataset.id;
    let peerId = elt.dataset.peerId;
    if(!peerId)
        return;
    let u = elt.dataset.username || 'user';
    let items = [];
    if(messageId)
        items.push({label: 'Delete message', onClick: () => {
            serverConnection.groupAction('clearchat', {id: messageId, userId: peerId});
        }});
    items.push({label: `Delete all from ${u}`, onClick: () => {
        serverConnection.groupAction('clearchat', {userId: peerId});
    }});
    items.push({label: `Identify ${u}`, onClick: () => {
        serverConnection.userAction('identify', peerId);
    }});
    items.push({label: `Kick out ${u}`, danger: true, onClick: () => {
        serverConnection.userAction('kick', peerId);
    }});
    openMenu(items, anchor || elt);
}

function setCaption(message) {
    let container = byId('captions-container');
    let captions = byId('captions');
    if(!message) {
        captions.replaceChildren();
        container.hidden = true;
    } else {
        if(message instanceof HTMLElement)
            captions.replaceChildren(message);
        else
            captions.textContent = message;
        container.hidden = false;
    }
}

let captionsTimer = null;

function displayCaption(message) {
    if(captionsTimer !== null) {
        clearTimeout(captionsTimer);
        captionsTimer = null;
    }
    setCaption(message);
    captionsTimer = setTimeout(() => setCaption(null), 3000);
}

function localMessage(message) {
    return addToChatbox(null, null, null, null, new Date(), false, false, '', message);
}

function clearChat(id, userId) {
    lastMessage = {};
    let box = byId('box');
    if(!id && !userId) {
        box.textContent = '';
        return;
    }
    for(let div of [...box.children]) {
        if((!id || div.dataset.id === id) && div.dataset.peerId === userId)
            div.remove();
    }
}

function updateUnread() {
    let badge = byId('unread');
    badge.hidden = !unreadCount;
    badge.textContent = unreadCount > 9 ? '9+' : String(unreadCount);
}

function setChatVisible(visible) {
    setVisibility('left', visible);
    setVisibility('resizer', visible);
    let button = byId('show-chat');
    button.classList.toggle('active', visible);
    button.setAttribute('aria-expanded', visible ? 'true' : 'false');
    if(visible) {
        unreadCount = 0;
        updateUnread();
        let box = byId('box');
        box.scrollTop = box.scrollHeight;
    }
    requestAnimationFrame(layout);
}

/* ======================================================================
 * Commands
 * ==================================================================== */

/**
 * @typedef {Object} command
 * @property {string} [parameters]
 * @property {string} [description] - null if undocumented
 * @property {() => string} [predicate] - returns null if available
 * @property {(c: string, r: string) => void} f
 */

/** @type {Object.<string,command>} */
let commands = {};

function operatorPredicate() {
    return hasPerm('op') ? null : 'You are not an operator';
}

function recordingPredicate() {
    return hasPerm('record') ? null : 'You are not allowed to record';
}

commands.help = {
    description: 'display this help',
    f: (c, r) => {
        let cs = [];
        for(let cmd in commands) {
            let c = commands[cmd];
            if(!c.description)
                continue;
            if(c.predicate && c.predicate())
                continue;
            cs.push(`/${cmd}${c.parameters ? ' ' + c.parameters : ''}: ${c.description}`);
        }
        localMessage(cs.sort().join('\n'));
    },
};

commands.me = {
    f: (c, r) => {
        // handled as a special case
        throw new Error("this shouldn't happen");
    },
};

commands.set = {
    f: (c, r) => {
        if(!r) {
            let settings = getSettings();
            let s = '';
            for(let key in settings)
                s = s + `${key}: ${JSON.stringify(settings[key])}\n`;
            localMessage(s);
            return;
        }
        let p = parseCommand(r);
        let value = p[1] ? JSON.parse(p[1]) : true;
        updateSetting(p[0], value);
        reflectSettings();
    },
};

commands.unset = {
    f: (c, r) => {
        delSetting(r.trim());
    },
};

commands.leave = {
    description: 'leave group',
    f: (c, r) => {
        if(!serverConnection)
            throw new Error('Not connected');
        leaving = true;
        serverConnection.close();
    },
};

commands.clear = {
    predicate: operatorPredicate,
    description: 'clear the chat history',
    f: (c, r) => {
        serverConnection.groupAction('clearchat');
    },
};

commands.lock = {
    predicate: operatorPredicate,
    description: 'lock this group',
    parameters: '[message]',
    f: (c, r) => {
        serverConnection.groupAction('lock', r);
    },
};

commands.unlock = {
    predicate: operatorPredicate,
    description: 'unlock this group, revert the effect of /lock',
    f: (c, r) => {
        serverConnection.groupAction('unlock');
    },
};

commands.record = {
    predicate: recordingPredicate,
    description: 'start recording',
    f: (c, r) => {
        serverConnection.groupAction('record');
    },
};

commands.unrecord = {
    predicate: recordingPredicate,
    description: 'stop recording',
    f: (c, r) => {
        serverConnection.groupAction('unrecord');
    },
};

commands.subgroups = {
    predicate: operatorPredicate,
    description: 'list subgroups',
    f: (c, r) => {
        serverConnection.groupAction('subgroups');
    },
};

commands.touchsubgroup = {
    f: (c, r) => {
        let p = parseCommand(r);
        if(!p[0])
            throw new Error(`/${c} requires parameters`);
        let url = document.location.href + p[0];
        fetch(url, {method: 'HEAD'})
            .then(r => {
                if(r.status >= 300)
                    displayError(`Group ${p[0]}: ${r.status} ${r.statusText}`);
            })
            .catch(e => displayError(e));
    },
};

commands.msgsubgroup = {
    f: (c, r) => {
        let p = parseCommand(r);
        if(!p[0] || !p[1])
            throw new Error(`/${c} requires parameters`);
        let id = findUserId(p[0]);
        if(!id)
            throw new Error(`Unknown user ${p[0]}`);
        let url = document.location.href + p[1];
        let m = `Please join the group at <${encodeURI(url)}/>.`;
        serverConnection.chat('', id, m);
        addToChatbox(serverConnection.id, null, id, serverConnection.username,
                     new Date(), false, false, '', m);
    },
};

const units = {
    s: 1000,
    min: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    mon: 31 * 24 * 60 * 60 * 1000,
    yr: 365 * 24 * 60 * 60 * 1000,
};

function parseExpiration(s) {
    if(!s)
        return null;
    let e = /^([0-9]+)(s|min|h|d|mon|yr)$/.exec(s);
    if(e) {
        let unit = units[e[2]];
        if(!unit)
            throw new Error(`Couldn't find unit ${e[2]}`);
        return parseInt(e[1]) * unit;
    }
    let d = new Date(s);
    if(d.toString() === 'Invalid Date')
        throw new Error("Couldn't parse expiration date");
    return d;
}

function makeTokenPredicate() {
    return hasPerm('token') ? null : "You don't have permission to create tokens";
}

function editTokenPredicate() {
    return (hasPerm('token') && hasPerm('op')) ? null :
        "You don't have permission to edit or list tokens";
}

function makeToken(template) {
    if(!template)
        template = {};
    let v = {group: group};
    if('username' in template)
        v.username = template.username;
    if('expires' in template)
        v.expires = template.expires;
    else
        v.expires = units.d;
    if('not-before' in template)
        v['not-before'] = template['not-before'];
    if('permissions' in template) {
        v.permissions = template.permissions;
    } else {
        v.permissions = [];
        if(hasPerm('present'))
            v.permissions.push('present');
        if(hasPerm('message'))
            v.permissions.push('message');
    }
    serverConnection.groupAction('maketoken', v);
}

commands.invite = {
    predicate: makeTokenPredicate,
    description: 'create an invitation link',
    parameters: '[username] [expiration]',
    f: (c, r) => {
        let p = parseCommand(r);
        let template = {};
        if(p[0])
            template.username = p[0];
        let expires = parseExpiration(p[1]);
        if(expires)
            template.expires = expires;
        makeToken(template);
    },
};

function parseToken(t) {
    let m = /^https?:\/\/.*?token=([^?]+)/.exec(t);
    if(m)
        return m[1];
    else if(!/^https?:\/\//.exec(t))
        return t;
    else
        throw new Error("Couldn't parse link");
}

commands.reinvite = {
    predicate: editTokenPredicate,
    description: 'extend an invitation link',
    parameters: 'link [expiration]',
    f: (c, r) => {
        let p = parseCommand(r);
        let v = {};
        v.token = parseToken(p[0]);
        v.expires = p[1] ? parseExpiration(p[1]) : units.d;
        serverConnection.groupAction('edittoken', v);
    },
};

commands.revoke = {
    predicate: editTokenPredicate,
    description: 'revoke an invitation link',
    parameters: 'link',
    f: (c, r) => {
        serverConnection.groupAction('edittoken', {
            token: parseToken(r),
            expires: -units.s,
        });
    },
};

commands.listtokens = {
    predicate: editTokenPredicate,
    description: 'list invitation links',
    f: (c, r) => {
        serverConnection.groupAction('listtokens');
    },
};

function renegotiateStreams() {
    for(let id in serverConnection.up)
        serverConnection.up[id].restartIce();
    for(let id in serverConnection.down)
        serverConnection.down[id].restartIce();
}

commands.renegotiate = {
    description: 'renegotiate media streams',
    f: (c, r) => {
        renegotiateStreams();
    },
};

commands.replace = {
    f: (c, r) => {
        replaceUpStreams(null);
    },
};

commands.sharescreen = {
    description: 'start a screen share',
    f: (c, r) => {
        addShareMedia();
    },
};

commands.unsharescreen = {
    description: 'stop screen share',
    f: (c, r) => {
        closeUpMedia('screenshare');
    },
};

/**
 * parseCommand splits a string into two space-separated parts.  The first
 * part may be quoted and may include backslash escapes.
 */
function parseCommand(line) {
    let i = 0;
    while(i < line.length && line[i] === ' ')
        i++;
    let start = ' ';
    if(i < line.length && (line[i] === '"' || line[i] === "'")) {
        start = line[i];
        i++;
    }
    let first = '';
    while(i < line.length) {
        if(line[i] === start) {
            if(start !== ' ')
                i++;
            break;
        }
        if(line[i] === '\\' && i < line.length - 1)
            i++;
        first = first + line[i];
        i++;
    }
    while(i < line.length && line[i] === ' ')
        i++;
    return [first, line.slice(i)];
}

function findUserId(user) {
    if(user in serverConnection.users)
        return user;
    for(let id in serverConnection.users) {
        let u = serverConnection.users[id];
        if(u && u.username === user)
            return id;
    }
    return null;
}

commands.msg = {
    parameters: 'user message',
    description: 'send a private message',
    f: (c, r) => {
        let p = parseCommand(r);
        if(!p[0])
            throw new Error('/msg requires parameters');
        let id = findUserId(p[0]);
        if(!id)
            throw new Error(`Unknown user ${p[0]}`);
        serverConnection.chat('', id, p[1]);
        addToChatbox(serverConnection.id, null, id, serverConnection.username,
                     new Date(), false, false, '', p[1]);
    },
};

function userCommand(c, r) {
    let p = parseCommand(r);
    if(!p[0])
        throw new Error(`/${c} requires parameters`);
    let id = findUserId(p[0]);
    if(!id)
        throw new Error(`Unknown user ${p[0]}`);
    serverConnection.userAction(c, id, p[1]);
}

function userMessage(c, r) {
    let p = parseCommand(r);
    if(!p[0])
        throw new Error(`/${c} requires parameters`);
    let id = findUserId(p[0]);
    if(!id)
        throw new Error(`Unknown user ${p[0]}`);
    serverConnection.userMessage(c, id, p[1]);
}

commands.kick = {
    parameters: 'user [message]',
    description: 'kick out a user',
    predicate: operatorPredicate,
    f: userCommand,
};

commands.identify = {
    parameters: 'user [message]',
    description: 'identify a user',
    predicate: operatorPredicate,
    f: userCommand,
};

commands.op = {
    parameters: 'user',
    description: 'give operator status',
    predicate: operatorPredicate,
    f: userCommand,
};

commands.unop = {
    parameters: 'user',
    description: 'revoke operator status',
    predicate: operatorPredicate,
    f: userCommand,
};

commands.present = {
    parameters: 'user',
    description: 'give user the right to present',
    predicate: operatorPredicate,
    f: userCommand,
};

commands.unpresent = {
    parameters: 'user',
    description: 'revoke the right to present',
    predicate: operatorPredicate,
    f: userCommand,
};

commands.shutup = {
    parameters: 'user',
    description: 'revoke the right to send chat messages',
    predicate: operatorPredicate,
    f: userCommand,
};

commands.unshutup = {
    parameters: 'user',
    description: 'give the right to send chat messages',
    predicate: operatorPredicate,
    f: userCommand,
};

commands.mute = {
    parameters: 'user',
    description: 'mute a remote user',
    predicate: operatorPredicate,
    f: userMessage,
};

commands.muteall = {
    description: 'mute all remote users',
    predicate: operatorPredicate,
    f: (c, r) => {
        serverConnection.userMessage('mute', null, null, true);
    },
};

commands.warn = {
    parameters: 'user message',
    description: 'send a warning to a user',
    predicate: operatorPredicate,
    f: (c, r) => {
        userMessage('warning', r);
    },
};

commands.wall = {
    parameters: 'message',
    description: 'send a warning to all users',
    predicate: operatorPredicate,
    f: (c, r) => {
        if(!r)
            throw new Error('empty message');
        serverConnection.userMessage('warning', '', r);
    },
};

commands.raise = {
    description: 'raise hand',
    f: (c, r) => {
        serverConnection.userAction('setdata', serverConnection.id, {raisehand: true});
    },
};

commands.unraise = {
    description: 'unraise hand',
    f: (c, r) => {
        serverConnection.userAction('setdata', serverConnection.id, {raisehand: null});
    },
};

function canFile() {
    return !!HTMLVideoElement.prototype.captureStream ||
        !!HTMLVideoElement.prototype.mozCaptureStream;
}

function presentFile() {
    let input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*,video/*';
    input.onchange = function(e) {
        for(let file of this.files) {
            addFileMedia(file).catch(e => {
                console.error(e);
                displayError(e);
            });
        }
    };
    input.click();
}

commands.presentfile = {
    description: 'broadcast a video or audio file',
    f: (c, r) => {
        presentFile();
    },
    predicate: () => {
        if(!canFile())
            return 'Your browser does not support presenting arbitrary files';
        if(!hasPerm('present'))
            return 'You are not authorised to present.';
        return null;
    },
};

function sendFile(id) {
    let input = document.createElement('input');
    input.type = 'file';
    input.onchange = function(e) {
        for(let file of this.files) {
            try {
                serverConnection.sendFile(id, file);
            } catch(e) {
                console.error(e);
                displayError(e);
            }
        }
    };
    input.click();
}

commands.sendfile = {
    parameters: 'user',
    description: 'send a file (this will disclose your IP address)',
    f: (c, r) => {
        let p = parseCommand(r);
        if(!p[0])
            throw new Error(`/${c} requires parameters`);
        let id = findUserId(p[0]);
        if(!id)
            throw new Error(`Unknown user ${p[0]}`);
        sendFile(id);
    },
};

/** Test loopback through a TURN relay. */
async function relayTest() {
    if(!serverConnection)
        throw new Error('not connected');
    let conf = Object.assign({}, serverConnection.getRTCConfiguration());
    conf.iceTransportPolicy = 'relay';
    let pc1 = new RTCPeerConnection(conf);
    let pc2 = new RTCPeerConnection(conf);
    pc1.onicecandidate = e => { e.candidate && pc2.addIceCandidate(e.candidate); };
    pc2.onicecandidate = e => { e.candidate && pc1.addIceCandidate(e.candidate); };
    try {
        return await new Promise(async (resolve, reject) => {
            let d1 = pc1.createDataChannel('loopbackTest');
            d1.onopen = e => {
                d1.send(Date.now().toString());
            };
            let offer = await pc1.createOffer();
            await pc1.setLocalDescription(offer);
            await pc2.setRemoteDescription(pc1.localDescription);
            let answer = await pc2.createAnswer();
            await pc2.setLocalDescription(answer);
            await pc1.setRemoteDescription(pc2.localDescription);
            pc2.ondatachannel = e => {
                let d2 = e.channel;
                d2.onmessage = e => {
                    let t = parseInt(e.data);
                    if(isNaN(t))
                        reject(new Error('corrupt data'));
                    else
                        resolve(Date.now() - t);
                };
            };
            setTimeout(() => reject(new Error('timeout')), 5000);
        });
    } finally {
        pc1.close();
        pc2.close();
    }
}

commands['relay-test'] = {
    f: async (c, r) => {
        localMessage('Relay test in progress...');
        try {
            let s = Date.now();
            let rtt = await relayTest();
            let e = Date.now();
            localMessage(`Relay test successful in ${e - s}ms, RTT ${rtt}ms`);
        } catch(e) {
            localMessage(`Relay test failed: ${e}`);
        }
    },
};

function handleInput() {
    let input = byId('input');
    let data = input.value;
    input.value = '';
    autoGrow();

    let message, me;

    if(data === '')
        return;

    if(data[0] === '/') {
        if(data.length > 1 && data[1] === '/') {
            message = data.slice(1);
            me = false;
        } else {
            let cmd, rest;
            let space = data.indexOf(' ');
            if(space < 0) {
                cmd = data.slice(1);
                rest = '';
            } else {
                cmd = data.slice(1, space);
                rest = data.slice(space + 1);
            }

            if(cmd === 'me') {
                message = rest;
                me = true;
            } else {
                let c = commands[cmd];
                if(!c) {
                    displayError(`Unknown command /${cmd}, type /help for help`);
                    return;
                }
                if(c.predicate) {
                    let s = c.predicate();
                    if(s) {
                        displayError(s);
                        return;
                    }
                }
                try {
                    c.f(cmd, rest);
                } catch(e) {
                    console.error(e);
                    displayError(e);
                }
                return;
            }
        }
    } else {
        message = data;
        me = false;
    }

    if(!serverConnection || !serverConnection.socket) {
        displayError('Not connected.');
        return;
    }

    try {
        serverConnection.chat(me ? 'me' : '', '', message);
    } catch(e) {
        console.error(e);
        displayError(e);
    }
}

function autoGrow() {
    let input = byId('input');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
    input.style.overflowY = input.scrollHeight > 160 ? 'auto' : 'hidden';
}

byId('inputform').onsubmit = function(e) {
    e.preventDefault();
    handleInput();
};

byId('input').addEventListener('keydown', function(e) {
    if(e.key === 'Enter' && !e.ctrlKey && !e.shiftKey && !e.metaKey && !e.isComposing) {
        e.preventDefault();
        handleInput();
    }
});
byId('input').addEventListener('input', autoGrow);

/* Chat resizer: drag, or arrow keys when focused. */
function setChatWidth(w) {
    let max = Math.max(300, byId('mainrow').clientWidth - 320);
    w = Math.max(280, Math.min(max, w));
    document.documentElement.style.setProperty('--chat-w', w + 'px');
    layout();
}

byId('resizer').addEventListener('pointerdown', function(e) {
    e.preventDefault();
    let startX = e.clientX;
    let startW = byId('left').offsetWidth;
    let move = ev => setChatWidth(startW - (ev.clientX - startX));
    let up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
});

byId('resizer').addEventListener('keydown', function(e) {
    let step = e.shiftKey ? 60 : 20;
    if(e.key === 'ArrowLeft')
        setChatWidth(byId('left').offsetWidth + step);
    else if(e.key === 'ArrowRight')
        setChatWidth(byId('left').offsetWidth - step);
    else
        return;
    e.preventDefault();
});

/* ======================================================================
 * Toasts
 * ==================================================================== */

/**
 * @param {unknown} message
 * @param {string} [level] - "error", "warning", "info" or "kicked"
 */
function displayError(message, level) {
    if(message instanceof Error)
        message = message.message;
    if(!level)
        level = 'error';
    if(level === 'kicked')
        level = 'error';
    let toast = document.createElement('div');
    toast.className = 'toast ' + level;
    toast.setAttribute('role', level === 'info' ? 'status' : 'alert');
    let text = document.createElement('span');
    text.textContent = String(message);
    let close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', 'Dismiss');
    close.innerHTML = svgIcon('x');
    let remove = () => {
        toast.classList.add('out');
        setTimeout(() => toast.remove(), 250);
    };
    close.onclick = remove;
    toast.append(text, close);
    byId(level === 'info' ? 'toasts-bottom' : 'toasts-top').appendChild(toast);
    setTimeout(remove, 4000);
}

function displayWarning(message) {
    return displayError(message, 'warning');
}

function displayMessage(message) {
    return displayError(message, 'info');
}

/* ======================================================================
 * Context menu
 * ==================================================================== */

let menuReturnFocus = null;

/**
 * @param {Array<{label?: string, type?: string, danger?: boolean, onClick?: () => void}>} items
 * @param {HTMLElement} anchor
 */
function openMenu(items, anchor) {
    let menu = byId('menu');
    menu.replaceChildren();
    for(let it of items) {
        if(it.type === 'separator' || it.type === 'seperator') {
            let sep = document.createElement('div');
            sep.className = 'menu-sep';
            sep.setAttribute('role', 'separator');
            menu.appendChild(sep);
            continue;
        }
        let b = document.createElement('button');
        b.type = 'button';
        b.className = 'menu-item' + (it.danger ? ' danger' : '');
        b.setAttribute('role', 'menuitem');
        b.textContent = it.label;
        b.onclick = () => {
            closeMenu();
            try {
                it.onClick();
            } catch(e) {
                console.error(e);
                displayError(e);
            }
        };
        menu.appendChild(b);
    }
    menu.hidden = false;
    let r = anchor.getBoundingClientRect();
    let mw = menu.offsetWidth, mh = menu.offsetHeight;
    let x = Math.min(r.left, window.innerWidth - mw - 8);
    let y = r.bottom + 4;
    if(y + mh > window.innerHeight - 8)
        y = Math.max(8, r.top - mh - 4);
    menu.style.left = Math.max(8, x) + 'px';
    menu.style.top = y + 'px';
    menuReturnFocus = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    menu.querySelector('.menu-item')?.focus();
}

function closeMenu() {
    let menu = byId('menu');
    if(menu.hidden)
        return;
    menu.hidden = true;
    if(menuReturnFocus) {
        menuReturnFocus.setAttribute('aria-expanded', 'false');
        if(document.contains(menuReturnFocus))
            menuReturnFocus.focus();
        menuReturnFocus = null;
    }
}

byId('menu').addEventListener('keydown', function(e) {
    let items = [...this.querySelectorAll('.menu-item')];
    let i = items.indexOf(document.activeElement);
    if(e.key === 'ArrowDown') {
        items[(i + 1) % items.length].focus();
    } else if(e.key === 'ArrowUp') {
        items[(i - 1 + items.length) % items.length].focus();
    } else if(e.key === 'Home') {
        items[0].focus();
    } else if(e.key === 'End') {
        items[items.length - 1].focus();
    } else if(e.key === 'Escape' || e.key === 'Tab') {
        closeMenu();
    } else {
        return;
    }
    e.preventDefault();
});

document.addEventListener('pointerdown', e => {
    if(!byId('menu').hidden && !byId('menu').contains(e.target))
        closeMenu();
}, true);

/* ======================================================================
 * Login
 * ==================================================================== */

byId('loginform').onsubmit = async function(e) {
    e.preventDefault();
    if(getInputElement('presentboth').checked)
        presentRequested = 'both';
    else if(getInputElement('presentmike').checked)
        presentRequested = 'mike';
    else
        presentRequested = null;
    getInputElement('presentoff').checked = true;
    byId('login-note').hidden = true;
    // Connect to the server, gotConnected will join.
    serverConnect();
};

/** @type {CameraTest} */
let cameraTest = null;

byId('test-camera').ontoggle = async function(e) {
    if(this.open) {
        if(!cameraTest)
            cameraTest = new CameraTest(
                byId('test-video'), byId('test-fft'),
                getSelectElement('test-videoselect'),
                getSelectElement('test-audioselect'),
            );
        try {
            await cameraTest.setMediaChoices();
            cameraTest.reflectSettings();
            if(cameraTest.video.srcObject != null)
                return;
            await cameraTest.setStream(true);
            await cameraTest.setAnalyser();
        } catch(e) {
            displayError(e);
            await cameraTest.stopStream();
            await cameraTest.setAnalyser();
        }
    } else if(cameraTest) {
        try {
            await cameraTest.stopStream();
            await cameraTest.setAnalyser();
        } catch(e) {
            displayError(e);
        }
    }
};

for(let [id, key] of [['test-videoselect', 'video'], ['test-audioselect', 'audio']]) {
    getSelectElement(id).onchange = async function(e) {
        e.preventDefault();
        if(!cameraTest)
            throw new Error('Camera test not started');
        updateSettings({[key]: this.value});
        try {
            await cameraTest.setStream();
            await cameraTest.setAnalyser();
        } catch(e) {
            displayError(e);
        }
    };
}

/* ======================================================================
 * Panels
 * ==================================================================== */

function leave() {
    if(!serverConnection)
        return;
    leaving = true;
    serverConnection.close();
    closeNav();
}

byId('disconnectbutton').onclick = leave;
byId('logoutbutton').onclick = leave;

let navReturnFocus = null;

function openNav() {
    navReturnFocus = document.activeElement;
    setVisibility('sidebarnav', true);
    byId('openside').setAttribute('aria-expanded', 'true');
    byId('clodeside').focus();
}

function closeNav() {
    if(byId('sidebarnav').hidden)
        return;
    setVisibility('sidebarnav', false);
    byId('openside').setAttribute('aria-expanded', 'false');
    if(navReturnFocus && document.contains(navReturnFocus))
        navReturnFocus.focus();
    navReturnFocus = null;
}

byId('openside').onclick = function(e) {
    e.preventDefault();
    if(byId('sidebarnav').hidden)
        openNav();
    else
        closeNav();
};

byId('clodeside').onclick = function(e) {
    e.preventDefault();
    closeNav();
};

function setUsersVisible(visible) {
    byId('left-sidebar').classList.toggle('collapsed', !visible);
    byId('users-toggle').setAttribute('aria-expanded', visible ? 'true' : 'false');
    byId('users-toggle').classList.toggle('active', visible);
    requestAnimationFrame(layout);
}

byId('users-toggle').onclick = () =>
    setUsersVisible(byId('left-sidebar').classList.contains('collapsed'));
byId('users-close').onclick = () => setUsersVisible(false);

// Side panels are full-screen sheets on phones: close them when we get there.
window.matchMedia('(max-width: 760px)').addEventListener('change', e => {
    if(e.matches) {
        setUsersVisible(false);
        setChatVisible(false);
    }
});

byId('show-chat').onclick = () => setChatVisible(byId('left').hidden);
byId('close-chat').onclick = () => setChatVisible(false);

document.addEventListener('keydown', e => {
    if(e.key !== 'Escape' || e.defaultPrevented || byId('invite-dialog').open)
        return;
    if(!byId('sidebarnav').hidden)
        closeNav();
    else if(isMobileLayout() && !byId('left').hidden)
        setChatVisible(false);
    else if(isMobileLayout() && !byId('left-sidebar').classList.contains('collapsed'))
        setUsersVisible(false);
});

/* ======================================================================
 * Start
 * ==================================================================== */

async function serverConnect() {
    if(serverConnection && serverConnection.socket)
        serverConnection.close();
    serverConnection = new ServerConnection();
    serverConnection.onconnected = gotConnected;
    serverConnection.onerror = function(e) {
        console.error(e);
        displayError(e);
    };
    serverConnection.onpeerconnection = onPeerConnection;
    serverConnection.onclose = gotClose;
    serverConnection.ondownstream = gotDownStream;
    serverConnection.onuser = gotUser;
    serverConnection.onjoined = gotJoined;
    serverConnection.onchat = addToChatbox;
    serverConnection.onusermessage = gotUserMessage;
    serverConnection.onfiletransfer = gotFileTransfer;

    let url = groupStatus.endpoint;
    if(!url) {
        console.warn('no endpoint in status');
        url = `ws${location.protocol === 'https:' ? 's' : ''}://${location.host}/ws`;
    }

    try {
        await serverConnection.connect(url);
    } catch(e) {
        console.error(e);
        displayError(`Couldn't connect to ${url}: ${e.message}`);
    }
}

async function start() {
    fillIcons(document);
    fillIcons(byId('tile-tpl').content);

    try {
        let r = await fetch('.status');
        if(!r.ok)
            throw new Error(`${r.status} ${r.statusText}`);
        groupStatus = await r.json();
    } catch(e) {
        console.error(e);
        displayWarning("Couldn't fetch status: " + e);
        groupStatus = {};
    }

    if(groupStatus.name) {
        group = groupStatus.name;
    } else {
        console.warn('no group name in status');
        group = decodeURIComponent(
            location.pathname.replace(/^\/[a-z]*\//, '').replace(/\/$/, ''),
        );
    }

    // Disable simulcast on Firefox by default, it's buggy.
    if(isFirefox())
        getSelectElement('simulcastselect').value = 'off';

    let parms = new URLSearchParams(window.location.search);
    if(window.location.search)
        window.history.replaceState(null, '', window.location.pathname);
    setTitle(groupStatus.displayName || capitalise(group));
    // Subgroups inherit their parent's name; say which meeting this is.
    let description = groupStatus.description ||
        (group.includes('/') ? `Meeting ${group}` : '');
    if(description) {
        byId('login-description').textContent = description;
        setVisibility('login-description', true);
    }
    getInputElement('meeting-link').value =
        groupStatus.location || location.origin + location.pathname;
    byId('meeting-id').textContent = group;
    byId('manage-link').href =
        '/manage.html?group=' + encodeURIComponent(group.split('/')[0]);

    let wide = window.matchMedia('(min-width: 1200px)').matches;
    setUsersVisible(wide);
    setChatVisible(window.matchMedia('(min-width: 1000px)').matches);

    addFilters();
    await setMediaChoices(false);
    reflectSettings();
    setButtonsVisibility();

    let handoff = takeHandoff();
    if(parms.has('token')) {
        token = parms.get('token');
    } else {
        // An invitation used earlier on this device lets the guest rejoin.
        let invite = savedInvite(group);
        if(invite) {
            token = invite.token;
            getInputElement('username').value = invite.username || '';
        }
    }

    if(token) {
        await serverConnect();
    } else if(groupStatus.authPortal) {
        window.location.href = groupStatus.authPortal;
    } else {
        if(handoff) {
            getInputElement('username').value = handoff.username;
            getInputElement('password').value = handoff.password;
            getInputElement('present' + (handoff.present || 'off')).checked = true;
        }
        setView(false);
        byId(handoff ? 'connectbutton' : 'username').focus();
    }
}

/* ======================================================================
 * Meeting link and new meetings
 * ==================================================================== */

/** A random meeting id such as "abc-defg-hij". */
function newMeetingId() {
    let s = Array.from(crypto.getRandomValues(new Uint8Array(10)),
                       b => String.fromCharCode(97 + b % 26)).join('');
    return `${s.slice(0, 3)}-${s.slice(3, 7)}-${s.slice(7)}`;
}

/**
 * The login of an operator who created a new meeting, handed to the new
 * page through sessionStorage and removed as soon as it is read.
 */
function takeHandoff() {
    try {
        let h = JSON.parse(sessionStorage.getItem('twogether-handoff'));
        sessionStorage.removeItem('twogether-handoff');
        return h && h.group === group ? h : null;
    } catch(e) {
        return null;
    }
}

byId('new-meeting').onclick = async function() {
    let id = newMeetingId();
    // A subgroup of the top-level group, whatever our depth.
    let url = new URL('../'.repeat(group.split('/').length - 1) + id + '/',
                      location.href).href;
    this.disabled = true;
    try {
        let r = await fetch(url + '.status');
        if(!r.ok)
            throw new Error(r.status === 404 ?
                "this group doesn't allow new meetings (auto-subgroups is off)" :
                `${r.status} ${r.statusText}`);
    } catch(e) {
        displayError(`Couldn't create a meeting: ${e.message}`);
        return;
    } finally {
        this.disabled = false;
    }
    if(pwAuth && lastLogin) {
        let c = findUpMedia('camera');
        try {
            sessionStorage.setItem('twogether-handoff', JSON.stringify({
                group: group.split('/')[0] + '/' + id,
                username: lastLogin.username,
                password: lastLogin.password,
                present: !c ? '' : c.stream.getVideoTracks().length ? 'both' : 'mike',
            }));
        } catch(e) {
            console.warn("Couldn't store the login:", e);
        }
    }
    location.href = url;
};

async function copyMeetingLink() {
    let input = getInputElement('meeting-link');
    try {
        await navigator.clipboard.writeText(input.value);
    } catch(e) {
        // no Clipboard API outside secure contexts
        input.select();
        if(!document.execCommand('copy')) {
            displayError("Couldn't copy the link; select it and copy it by hand.");
            return;
        }
    }
    displayMessage('Meeting link copied');
}

byId('copy-link').onclick = copyMeetingLink;
byId('copy-link-top').onclick = copyMeetingLink;

start();
