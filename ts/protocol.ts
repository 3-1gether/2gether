// Copyright (c) 2020 by Juliusz Chroboczek.

// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.

'use strict';

/**
 * toHex formats an array as a hexadecimal string.
 *
 * @param array - the array to format
 * @returns the hexadecimal representation of array
 */
function toHex(array: number[]|Uint8Array): string {
    let a = new Uint8Array(array);
    function hex(x: number): string {
        let h = x.toString(16);
        if(h.length < 2)
            h = '0' + h;
        return h;
    }
    return a.reduce((x, y) => x + hex(y), '');
}

/**
 * newRandomId returns a random string of 32 hex digits (16 bytes).
 */
function newRandomId(): string {
    let a = new Uint8Array(16);
    crypto.getRandomValues(a);
    return toHex(a);
}

let localIdCounter = 0;

/**
 * newLocalId returns a string that is unique in this session.
 */
function newLocalId(): string {
    let id = `${localIdCounter}`
    localIdCounter++;
    return id;
}

interface User {
    username: string;
    permissions: string[];
    data: Record<string, unknown>;
    streams: Record<string, Record<string, boolean>>;
}

/** What we send. */
interface Message {
    type: string;
    version?: string[];
    kind?: string;
    id?: string;
    replace?: string | null;
    source?: string;
    dest?: string;
    username?: string | null;
    password?: string;
    token?: string;
    data?: Record<string, unknown>;
    group?: string;
    value?: unknown;
    noecho?: boolean | undefined;
    sdp?: string;
    candidate?: RTCIceCandidateInit;
    label?: string | null;
    request?: Record<string, string[]> | string[];
}

type Credentials = string
    | {type: 'password', password: string}
    | {type: 'token', token: string}
    | {type: 'authServer', authServer: string, location: string, password: string};

/** The ICE candidate in a message. */
function readCandidate(x: unknown): RTCIceCandidateInit {
    let o = asRecord(x);
    return {
        candidate: optText(o.candidate),
        sdpMid: maybe(o.sdpMid, asText) ?? null,
        sdpMLineIndex: maybe(o.sdpMLineIndex, asNumber) ?? null,
        usernameFragment: maybe(o.usernameFragment, asText) ?? null,
    };
}

/** The ICE servers that the server tells us to use. */
function readRtcConfiguration(x: unknown): RTCConfiguration {
    let o = asRecord(x);
    let conf: RTCConfiguration = {
        iceServers: maybe(o.iceServers, l => asList(l, y => {
            let e = asRecord(y);
            let server: RTCIceServer = {urls: typeof e.urls === 'string' ? e.urls : asList(e.urls, asText)};
            if(typeof e.username === 'string')
                server.username = e.username;
            if(typeof e.credential === 'string')
                server.credential = e.credential;
            return server;
        })) ?? [],
    };
    if(o.iceTransportPolicy === 'relay' || o.iceTransportPolicy === 'all')
        conf.iceTransportPolicy = o.iceTransportPolicy;
    return conf;
}

/**
 * ServerConnection encapsulates a websocket connection to the server and
 * all the associated streams.
 */
class ServerConnection {
    /**
     * The id of this connection.
     */
    id: string = newRandomId();
    /**
     * The group that we have joined, or null if we haven't joined yet.
     */
    group: string | null = null;
    /**
     * The username we joined as.
     */
    username: string | null = null;
    // No prototype, as up, down and a user's streams: their keys come from the network ("__proto__").
    /**
     * The set of users in this group, including ourself.
     */
    users: Record<string, User> = dictionary();
    /**
     * The underlying websocket.
     */
    socket: WebSocket | null = null;
    /**
     * The negotiated protocol version.
     */
    version: string | null = null;
    /**
     * The set of all up streams, indexed by their id.
     */
    up: Record<string, Stream> = dictionary();
    /**
     * The set of all down streams, indexed by their id.
     */
    down: Record<string, Stream> = dictionary();
    /**
     * The ICE configuration used by all associated streams.
     */
    rtcConfiguration: RTCConfiguration | null = null;
    /**
     * The permissions granted to this connection.
     */
    permissions: string[] = [];
    /**
     * userdata is a convenient place to attach data to a ServerConnection.
     * It is not used by the library.
     */
    userdata: Record<string, unknown> = {};
    /**
     * The time at which we last received a message from the server.
     */
    lastServerMessage: number | null = null;
    /**
     * The interval handler which checks for liveness.
     */
    pingHandler: number | null = null;

    /* Callbacks */

    /**
     * onconnected is called when the connection has been established
     */
    onconnected: ((this: ServerConnection) => void) | null = null;
    /**
     * onerror is called whenever a fatal error occurs.  The stream will
     * then be closed, and onclose called normally.
     */
    onerror: ((this: ServerConnection, error: unknown) => void) | null = null;
    /**
     * onclose is called when the connection is closed
     */
    onclose: ((this: ServerConnection, code: number, reason: string) => void) | null = null;
    /**
     * onpeerconnection is called before we establish a new peer connection.
     * It may either return null, or a new RTCConfiguration that overrides
     * the value obtained from the server.
     */
    onpeerconnection: ((this: ServerConnection) => RTCConfiguration | null) | null = null;
    /**
     * onuser is called whenever a user in the group changes.  The users
     * array has already been updated.
     */
    onuser: ((this: ServerConnection, id: string, kind: string) => void) | null = null;
    /**
     * onjoined is called whenever we join or leave a group or whenever the
     * permissions we have in a group change.
     *
     * kind is one of 'join', 'fail', 'change' or 'leave'.
     */
    onjoined: ((this: ServerConnection, kind: string, group: string, permissions: string[], status: Record<string, unknown>, data: Record<string, unknown>, error: string | null, message: string | null) => void) | null = null;
    /**
     * ondownstream is called whenever a new down stream is added.  It
     * should set up the stream's callbacks; actually setting up the UI
     * should be done in the stream's ondowntrack callback.
     */
    ondownstream: ((this: ServerConnection, stream: Stream) => void) | null = null;
    /**
     * onchat is called whenever a new chat message is received.
     */
    onchat: ((this: ServerConnection, id: string, source: string, dest: string, username: string, time: Date | null, privileged: boolean, history: boolean, kind: string, message: string) => void) | null = null;
    /**
     * onusermessage is called when an application-specific message is
     * received.  Id is null when the message originated at the server,
     * a user-id otherwise.
     *
     * 'kind' is typically one of 'error', 'warning', 'info' or 'mute'.  If
     * 'id' is non-null, 'privileged' indicates whether the message was
     * sent by an operator.
     */
    onusermessage: ((this: ServerConnection, id: string | null, dest: string, username: string, time: Date | null, privileged: boolean, kind: string, error: string, message: unknown) => void) | null = null;
    /**
     * The set of files currently being transferred.
    */
    transferredFiles: Record<string, TransferredFile> = {};
    /**
     * onfiletransfer is called whenever a peer offers a file transfer.
     *
     * If the transfer is accepted, it should set up the file transfer
     * callbacks and return immediately.  It may also throw an exception
     * in order to reject the file transfer.
     */
    onfiletransfer: ((this: ServerConnection, f: TransferredFile) => void) | null = null;

    /**
     * close forcibly closes a server connection.  The onclose callback will
     * be called when the connection is effectively closed.
     */
    close(): void {
        this.socket && this.socket.close(1000, 'Close requested by client');
        this.socket = null;
    }

    /**
     * error forcibly closes a server connection and invokes the onerror
     * callback.  The onclose callback will be invoked when the connection
     * is effectively closed.
     */
    error(e: unknown): void {
        if(this.onerror)
            this.onerror.call(this, e);
        this.close();
    }

    /**
      * send sends a message to the server.
      * @param m - the message to send.
      */
    send(m: Message): void {
        if(!this.socket || this.socket.readyState !== this.socket.OPEN) {
            // send on a closed socket doesn't throw
            throw(new Error('Connection is not open'));
        }
        this.socket.send(JSON.stringify(m));
    }

    /**
     * connect connects to the server.
     *
     * @param url - The URL to connect to.
     */
    connect(url: string): void {
        let sc = this;
        if(sc.socket)
            throw new Error("Attempting to connect stale connection");

        let socket = new WebSocket(url);
        sc.socket = socket;

        sc.pingHandler = setInterval(() => {
            if(!sc.lastServerMessage) {
                sc.error(new Error('Timeout'));
                return;
            }
            let d = new Date().valueOf() - sc.lastServerMessage;
            if(d > 65000) {
                sc.error(new Error('Timeout'));
                return;
            }
            if(sc.version && d >= 15000)
                sc.send({type: 'ping'});
        }, 10000);

        socket.onerror = function(e) {
            if(sc.onerror)
                sc.onerror.call(sc, new Error('Socket error: ' + e.type));
        };
        socket.onopen = function() {
            try {
                sc.send({
                    type: 'handshake',
                    version: ['2'],
                    id: sc.id,
                });
            } catch(e) {
                sc.error(e);
                return;
            }
        };
        socket.onclose = function(e) {
            sc.permissions = [];
            for(let id in sc.up)
                sc.up[id]?.close();
            for(let id in sc.down)
                sc.down[id]?.close();
            for(let id in sc.users) {
                delete(sc.users[id]);
                if(sc.onuser)
                    sc.onuser.call(sc, id, 'delete');
            }
            if(sc.group && sc.onjoined)
                sc.onjoined.call(sc, 'leave', sc.group, [], {}, {}, '', '');
            sc.group = null;
            sc.username = null;
            if(sc.pingHandler) {
                clearInterval(sc.pingHandler);
                sc.pingHandler = null;
            }
            if(sc.onclose)
                sc.onclose.call(sc, e.code, e.reason);
        };
        socket.onmessage = function(e) {
            let m: Record<string, unknown>;
            try {
                m = asRecord(JSON.parse(asText(e.data)));
            } catch(e) {
                sc.error(e);
                return;
            }
            if(m.type !== 'handshake' && !sc.version) {
                sc.error(new Error("Server didn't send handshake"));
                return;
            }
            sc.lastServerMessage = new Date().valueOf();
            switch(m.type) {
            case 'handshake': {
                if((m.version instanceof Array) && m.version.includes('2')) {
                    sc.version = '2';
                } else {
                    sc.version = null;
                    sc.error(new Error(`Unknown protocol version ${String(m.version)}`));
                    return;
                }
                if(sc.onconnected)
                    sc.onconnected.call(sc);
                break;
            }
            case 'offer':
                sc.gotOffer(asText(m.id), optText(m.label), optText(m.source),
                            optText(m.username), asText(m.sdp), optText(m.replace));
                break;
            case 'answer':
                sc.gotAnswer(asText(m.id), asText(m.sdp));
                break;
            case 'renegotiate':
                sc.gotRenegotiate(asText(m.id));
                break;
            case 'close':
                sc.gotClose(asText(m.id));
                break;
            case 'abort':
                sc.gotAbort(asText(m.id));
                break;
            case 'ice':
                sc.gotRemoteIce(asText(m.id), readCandidate(m.candidate));
                break;
            case 'joined': {
                let permissions = maybe(m.permissions, l => asList(l, asText)) ?? [];
                if(m.kind === 'leave' || m.kind === 'fail') {
                    for(let id in sc.users) {
                        delete(sc.users[id]);
                        if(sc.onuser)
                            sc.onuser.call(sc, id, 'delete');
                    }
                    sc.username = null;
                    sc.permissions = [];
                    sc.rtcConfiguration = null;
                } else if(m.kind === 'join' || m.kind === 'change') {
                    if(m.kind === 'join' && sc.group) {
                        throw new Error('Joined multiple groups');
                    } else if(m.kind === 'change' && m.group !== sc.group) {
                        console.warn('join(change) for inconsistent group');
                        break;
                    }
                    sc.group = asText(m.group);
                    sc.username = maybe(m.username, asText) ?? null;
                    sc.permissions = permissions;
                    sc.rtcConfiguration = maybe(m.rtcConfiguration, readRtcConfiguration) ?? null;
                }
                if(sc.onjoined)
                    sc.onjoined.call(sc, asText(m.kind), optText(m.group),
                                     permissions,
                                     maybe(m.status, asRecord) ?? {}, maybe(m.data, asRecord) ?? {},
                                     optText(m.error) || null, optText(m.value) || null);
                break;
            }
            case 'user': {
                let id = asText(m.id), known = sc.users[id];
                let user: User = {
                    username: optText(m.username),
                    permissions: maybe(m.permissions, l => asList(l, asText)) ?? [],
                    data: maybe(m.data, asRecord) ?? {},
                    streams: {},
                };
                switch(m.kind) {
                case 'add':
                    if(known)
                        console.warn(`Duplicate user ${id} ${user.username}`);
                    sc.users[id] = user;
                    break;
                case 'change':
                    if(!known) {
                        console.warn(`Unknown user ${id} ${user.username}`);
                        sc.users[id] = user;
                    } else {
                        known.username = user.username;
                        known.permissions = user.permissions;
                        known.data = user.data;
                    }
                    break;
                case 'delete':
                    if(!known)
                        console.warn(`Unknown user ${id} ${user.username}`);
                    for(let f of Object.values(sc.transferredFiles)) {
                        if(f.userid === id)
                            f.fail('user has gone away');
                    }
                    delete(sc.users[id]);
                    break;
                default:
                    console.warn(`Unknown user action ${String(m.kind)}`);
                    return;
                }
                if(sc.onuser)
                    sc.onuser.call(sc, id, m.kind);
                break;
            }
            case 'chat':
            case 'chathistory':
                if(sc.onchat)
                    sc.onchat.call(
                        sc, optText(m.id), optText(m.source), optText(m.dest), optText(m.username), parseTime(m.time),
                        !!m.privileged, m.type === 'chathistory', optText(m.kind),
                        String(m.value),
                    );
                break;
            case 'usermessage':
                if(m.kind === 'filetransfer') {
                    // 2gether: a page without file transfer drops these, unanswered.
                    if(sc.onfiletransfer)
                        sc.fileTransfer(asText(m.source), optText(m.username), asRecord(m.value));
                } else if(sc.onusermessage)
                    sc.onusermessage.call(
                        sc, maybe(m.source, asText) ?? null, optText(m.dest), optText(m.username), parseTime(m.time),
                        !!m.privileged, optText(m.kind), optText(m.error), m.value,
                    );
                break;
            case 'ping':
                sc.send({
                    type: 'pong',
                });
                break;
            case 'pong':
                /* nothing */
                break;
            default:
                console.warn('Unexpected server message', m.type);
                return;
            }
        };
    }

    /**
     * join requests to join a group.  The onjoined callback will be called
     * when we've effectively joined.
     *
     * @param group - The name of the group to join.
     * @param username - the username to join as.
     * @param credentials - password or authServer.
     * @param data - the initial associated data.
     */
    async join(group: string, username: string | null, credentials: Credentials, data?: Record<string, unknown>): Promise<void> {
        let m: Message = {
            type: 'join',
            kind: 'join',
            group: group,
        };
        if(username !== null)
            m.username = username;

        if(typeof credentials === 'string') {
            m.password = credentials;
        } else {
            let type: string = credentials.type;
            switch(credentials.type) {
            case 'password':
                m.password = credentials.password;
                break;
            case 'token':
                m.token = credentials.token;
                break;
            case 'authServer': {
                let r = await fetch(credentials.authServer, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        location: credentials.location,
                        username: username,
                        password: credentials.password,
                    }),
                });
                if(!r.ok)
                    throw new Error(
                        `The authorisation server said ${r.status} ${r.statusText}`,
                    );
                if(r.status === 204) {
                    // no data, fallback to password auth
                    m.password = credentials.password;
                    break;
                }
                let ctype = r.headers.get("Content-Type");
                if(!ctype)
                    throw new Error(
                        "The authorisation server didn't return a content type",
                    );
                let semi = ctype.indexOf(";");
                if(semi >= 0)
                    ctype = ctype.slice(0, semi);
                ctype = ctype.trim();
                switch(ctype.toLowerCase()) {
                case 'application/jwt': {
                    let body = await r.text();
                    if(!body)
                        throw new Error(
                            "The authorisation server returned an empty token",
                        );
                    m.token = body;
                    break;
                }
                default:
                    throw new Error(`The authorisation server returned ${ctype}`);
                }
                break;
            }
            default:
                throw new Error(`Unknown credentials type ${type}`);
            }
        }

        if(data)
            m.data = data;

        this.send(m);
    }

    /**
     * leave leaves a group.  The onjoined callback will be called when we've
     * effectively left.
     *
     * @param group - The name of the group to join.
     */
    leave(group: string): void {
        this.send({
            type: 'join',
            kind: 'leave',
            group: group,
        });
    }

    /**
     * request sets the list of requested tracks
     *
     * @param what - A dictionary that maps labels to a sequence of 'audio', 'video'
     *     or 'video-low.  An entry with an empty label '' provides the default.
     */
    request(what: Record<string, string[]>): void {
        this.send({
            type: 'request',
            request: what,
        });
    }

    /**
     * findByLocalId finds an active connection with the given localId.
     * It returns null if none was find.
     */
    findByLocalId(localId: string): Stream | null {
        if(!localId)
            return null;

        let sc = this;

        for(let s of Object.values(sc.up)) {
            if(s.localId === localId)
                return s;
        }
        return null;
    }

    /**
     * getRTCConfiguration returns the RTCConfiguration that should be used
     * with this peer connection.  This usually comes from the server, but may
     * be overridden by the onpeerconnection callback.
     */
    getRTCConfiguration(): RTCConfiguration | undefined {
        if(this.onpeerconnection) {
            let conf = this.onpeerconnection.call(this);
            if(conf !== null)
                return conf;
        }
        return this.rtcConfiguration ?? undefined;
    }

    /**
     * newUpStream requests the creation of a new up stream.
     *
     * @param localId - The local id of the stream to create.  If a stream already
     *     exists with the same local id, it is replaced with the new stream.
     */
    newUpStream(localId?: string): Stream {
        let sc = this;
        let id = newRandomId();
        if(sc.up[id])
            throw new Error('Eek!');

        if(typeof RTCPeerConnection === 'undefined')
            throw new Error("This browser doesn't support WebRTC");

        let pc = new RTCPeerConnection(sc.getRTCConfiguration());
        if(!pc)
            throw new Error("Couldn't create peer connection");

        let oldId = null;
        if(localId) {
            let old = sc.findByLocalId(localId);
            if(old) {
                oldId = old.id;
                old.close(true);
            }
        }

        let c = new Stream(this, id, localId || newLocalId(), pc, true);
        if(oldId)
            c.replace = oldId;
        c.username = sc.username;
        sc.up[id] = c;

        pc.onnegotiationneeded = async () => {
            await c.negotiate();
        };

        pc.onicecandidate = e => {
            if(!e.candidate)
                return;
            c.gotLocalIce(e.candidate);
        };

        pc.oniceconnectionstatechange = () => {
            if(c.onstatus)
                c.onstatus.call(c, pc.iceConnectionState);
            if(pc.iceConnectionState === 'failed')
                c.restartIce();
        };

        pc.ontrack = console.error;
        return c;
    }

    /**
     * chat sends a chat message to the server.  The server will normally echo
     * the message back to the client.
     *
     * @param kind - The kind of message, either '', 'me' or an application-specific type.
     * @param dest - The id to send the message to, empty for broadcast.
     * @param value - The text of the message.
     */
    chat(kind: string, dest: string, value: string): void {
        this.send({
            type: 'chat',
            source: this.id,
            dest: dest,
            username: this.username,
            kind: kind,
            value: value,
        });
    }

    /**
     * userAction sends a request to act on a user.
     *
     * @param kind - One of "op", "unop", "kick", "present", "unpresent".
     * @param dest - The id of the user to act upon.
     * @param value - An action-dependent parameter.
     */
    userAction(kind: string, dest: string, value?: unknown): void {
        this.send({
            type: 'useraction',
            source: this.id,
            dest: dest,
            username: this.username,
            kind: kind,
            value: value,
        });
    }

    /**
     * userMessage sends an application-specific message to a user.
     * This is similar to a chat message, but is not saved in the chat history.
     *
     * @param kind - The kind of application-specific message.
     * @param dest - The id to send the message to, empty for broadcast.
     * @param value - An optional parameter.
     * @param noecho - If set, don't echo back the message to the sender.
     */
    userMessage(kind: string, dest: string, value?: unknown, noecho?: boolean): void {
        this.send({
            type: 'usermessage',
            source: this.id,
            dest: dest,
            username: this.username,
            kind: kind,
            value: value,
            noecho: noecho,
        });
    }

    /**
     * groupAction sends a request to act on the current group.
     */
    groupAction(kind: string, data?: unknown): void {
        this.send({
            type: 'groupaction',
            source: this.id,
            kind: kind,
            username: this.username,
            value: data,
        });
    }

    /**
     * gotOffer is called when we receive an offer from the server.  Don't call this.
     */
    async gotOffer(id: string, label: string, source: string, username: string, sdp: string, replace: string): Promise<void> {
        let sc = this;

        if(sc.up[id]) {
            console.error("Duplicate connection id");
            sc.send({
                type: 'abort',
                id: id,
            });
            return;
        }

        let oldLocalId = null;

        if(replace) {
            let old = sc.down[replace];
            if(old) {
                oldLocalId = old.localId;
                old.close(true);
            } else
                console.error("Replacing unknown stream");
        }

        let c = sc.down[id];
        if(c && oldLocalId)
            console.error("Replacing duplicate stream");

        if(!c) {
            let pc: RTCPeerConnection;
            try {
                pc = new RTCPeerConnection(sc.getRTCConfiguration());
            } catch(e) {
                console.error(e);
                sc.send({
                    type: 'abort',
                    id: id,
                });
                return;
            }
            let s = new Stream(this, id, oldLocalId || newLocalId(), pc, false);
            s.label = label;
            sc.down[id] = s;
            c = s;

            pc.onicecandidate = function(e) {
                if(!e.candidate)
                    return;
                s.gotLocalIce(e.candidate);
            };

            pc.oniceconnectionstatechange = () => {
                if(s.onstatus)
                    s.onstatus.call(s, pc.iceConnectionState);
                if(pc.iceConnectionState === 'failed') {
                    sc.send({
                        type: 'renegotiate',
                        id: id,
                    });
                }
            };

            pc.ontrack = function(e) {
                let stream = e.streams[0];
                if(!stream) {
                    console.error("Got track with no stream");
                    return;
                }
                s.stream = stream;
                let changed = recomputeUserStreams(sc, source);
                if(s.ondowntrack) {
                    s.ondowntrack.call(
                        s, e.track, e.transceiver, stream,
                    );
                }
                if(changed && sc.onuser)
                    sc.onuser.call(sc, source, "change");
            };
        }

        c.source = source;
        c.username = username;

        if(sc.ondownstream)
            sc.ondownstream.call(sc, c);

        try {
            await c.pc.setRemoteDescription({
                type: 'offer',
                sdp: sdp,
            });

            await c.flushRemoteIceCandidates();

            let answer = await c.pc.createAnswer();
            if(!answer)
                throw new Error("Didn't create answer");
            await c.pc.setLocalDescription(answer);
            this.send({
                type: 'answer',
                id: id,
                sdp: localSdp(c.pc),
            });
        } catch(e) {
            try {
                if(c.onerror)
                    c.onerror.call(c, e);
            } finally {
                c.abort();
            }
            return;
        }

        c.localDescriptionSent = true;
        c.flushLocalIceCandidates();
        if(c.onnegotiationcompleted)
            c.onnegotiationcompleted.call(c);
    }

    /**
     * gotAnswer is called when we receive an answer from the server.  Don't
     * call this.
     */
    async gotAnswer(id: string, sdp: string): Promise<void> {
        let c = this.up[id];
        if(!c)
            throw new Error('unknown up stream');
        try {
            await c.pc.setRemoteDescription({
                type: 'answer',
                sdp: sdp,
            });
        } catch(e) {
            try {
                if(c.onerror)
                    c.onerror.call(c, e);
            } finally {
                c.close();
            }
            return;
        }
        await c.flushRemoteIceCandidates();
        if(c.onnegotiationcompleted)
            c.onnegotiationcompleted.call(c);
    }

    /**
     * gotRenegotiate is called when we receive a renegotiation request from
     * the server.  Don't call this.
     */
    gotRenegotiate(id: string): void {
        let c = this.up[id];
        if(!c)
            throw new Error('unknown up stream');
        c.restartIce();
    }

    /**
     * gotClose is called when we receive a close request from the server.
     * Don't call this.
     */
    gotClose(id: string): void {
        let c = this.down[id];
        if(!c) {
            console.warn('unknown down stream', id);
            return;
        }
        c.close();
    }

    /**
     * gotAbort is called when we receive an abort message from the server.
     * Don't call this.
     */
    gotAbort(id: string): void {
        let c = this.up[id];
        if(!c)
            throw new Error('unknown up stream');
        c.close();
    }

    /**
     * gotRemoteIce is called when we receive an ICE candidate from the server.
     * Don't call this.
     */
    async gotRemoteIce(id: string, candidate: RTCIceCandidateInit): Promise<void> {
        let c = this.up[id] ?? this.down[id];
        if(!c)
            throw new Error('unknown stream');
        if(c.pc.remoteDescription)
            await c.pc.addIceCandidate(candidate).catch(console.warn);
        else
            c.remoteIceCandidates.push(candidate);
    }

    /**
     * Retrieve a transferred file from the transferredFiles dictionary.
     */
    getTransferredFile(userid: string, fileid: string): TransferredFile | undefined {
        return this.transferredFiles[userid + '-' + fileid];
    }

    /**
     * Initiate a file upload.
     *
     * This will cause the onfiletransfer callback to be called, at which
     * point you should set up the onevent callback.
     */
    sendFile(id: string, file: File): void {
        let sc = this;
        let fileid = newRandomId();
        let user = sc.users[id];
        if(!user)
            throw new Error('offering upload to unknown user');
        let f = new TransferredFile(
            sc, id, fileid, true, user.username, file.name, file.type, file.size,
        );
        f.file = file;

        try {
            if(sc.onfiletransfer)
                sc.onfiletransfer.call(sc, f);
            else
                throw new Error('this client does not implement file transfer');
        } catch(e) {
            f.cancel(e);
            return;
        }

        if(f.state === 'closed') {
            // the client cancelled the transfer
            return;
        }

        sc.transferredFiles[f.fullid()] = f;
        sc.userMessage('filetransfer', id, {
            type: 'invite',
            version: ["1"],
            id: fileid,
            name: f.name,
            size: f.size,
            mimetype: f.mimetype,
        });
        f.event('inviting');
    }

    /**
     * fileTransfer handles a usermessage of kind 'filetransfer'.  Don't call
     * this, it is called automatically as needed.
     */
    fileTransfer(id: string, username: string, message: Record<string, unknown>): void {
        let sc = this, fileid = asText(message.id), type = asText(message.type);
        switch(type) {
        case 'invite': {
            let version: string;
            if((message.version instanceof Array) && message.version.includes('1')) {
                version = '1';
            } else {
                sendFileCancel(sc, id, fileid,
                           `Unknown protocol version ${String(message.version)}; ` +
                           'perhaps you need to upgrade your client ?');
                return;
            }

            let f = new TransferredFile(
                sc, id, fileid, false, username,
                asText(message.name), optText(message.mimetype), asNumber(message.size),
            );
            f.version = version;
            f.state = 'inviting';

            let fid = f.fullid();
            if(fid in sc.transferredFiles) {
                sendFileCancel(sc, id, fileid,
                               'Duplicate file transfer id; ' +
                               'perhaps you have tried to send a file to yourself?');
                return;
            }

            try {
                if(sc.onfiletransfer)
                    sc.onfiletransfer.call(sc, f);
                else {
                    f.cancel('this client does not implement file transfer');
                    return;
                }
            } catch(e) {
                f.cancel(e);
                return;
            }

            sc.transferredFiles[fid] = f;
            break;
        }
        case 'offer': {
            let f = sc.getTransferredFile(id, fileid);
            if(!f) {
                console.error(`Unexpected ${type} for file transfer`);
                return;
            }
            if((message.version instanceof Array) && message.version.includes('1')) {
                f.version = '1';
            } else {
                f.cancel(`Unknown protocol version ${String(message.version)}; ` +
                         'perhaps you need to upgrade your client ?'
                        );
                return;
            }
            f.answer(asText(message.sdp)).catch(e => f.cancel(e));
            break;
        }
        case 'answer': {
            let f = sc.getTransferredFile(id, fileid);
            if(!f) {
                console.error(`Unexpected ${type} for file transfer`);
                return;
            }
            f.receiveFile(asText(message.sdp)).catch(e => f.cancel(e));
            break;
        }
        case 'ice': {
            let candidate = maybe(message.candidate, readCandidate) ?? null;
            let f = sc.getTransferredFile(id, fileid);
            if(!f || !f.pc) {
                console.warn(`Unexpected ${type} for file transfer`);
                return;
            }
            if(f.pc.signalingState === 'stable')
                f.pc.addIceCandidate(candidate).catch(console.warn);
            else
                f.candidates.push(candidate);
            break;
        }
        case 'cancel': {
            let f = sc.getTransferredFile(id, fileid);
            if(!f) {
                console.error(`Unexpected ${type} for file transfer`);
                return;
            }
            f.event('cancelled', message.message || null);
            f.close();
            break;
        }
        case 'upice':
        case 'downice':
        case 'reject':
        case 'abort': {
            let f = sc.getTransferredFile(id, fileid);
            if(f)
                f.cancel(`Obsolete file transfer message ${type};` +
                         ' please upgrade your client');
            return;
        }
        default:
            console.error(`Unknown filetransfer message ${type}`);
            break;
        }
    }
}

/**
 * Protocol version 1 uses integers for dates, later versions use dates in
 * ISO 8601 format.  This function takes a date in either format and
 * returns a Date object.
 */
function parseTime(value: unknown): Date | null {
    return value && (typeof value === 'string' || typeof value === 'number') ? new Date(value) : null;
}

/** The SDP of what we just set as our description. */
function localSdp(pc: RTCPeerConnection): string {
    if(!pc.localDescription)
        throw new Error('no local description');
    return pc.localDescription.sdp;
}

/** The entries of a browser's statistics. */
const statsOf = (report: RTCStatsReport): Record<string, unknown>[] => [...report.values()].filter(isRecord);

/** What updateStats computes for a track. */
interface TrackStats {
    'outbound-rtp'?: {timestamp: number, bytesSent: number, rate?: number};
    'inbound-rtp'?: {timestamp: number, totalAudioEnergy: number, audioEnergy?: number};
}

/**
 * Stream encapsulates a MediaStream, a set of tracks.
 *
 * A stream is said to go "up" if it is from the client to the server, and
 * "down" otherwise.
 */
class Stream {
    /**
     * The associated ServerConnection, null once the stream is closed.
     */
    sc: ServerConnection | null;
    /**
     * The id of this stream.
     */
    id: string;
    /**
     * The local id of this stream.
     */
    localId: string;
    /**
     * Indicates whether the stream is in the client->server direction.
     */
    up: boolean;
    /**
     * For down streams, the id of the client that created the stream.
     */
    source: string | null = null;
    /**
     * For down streams, the username of the client who created the stream.
     */
    username: string | null = null;
    /**
     * The associated RTCPeerConnection.  This is null before the stream
     * is connected, and may change over time.
     */
    pc: RTCPeerConnection;
    /**
     * The associated MediaStream.  This is null before the stream is
     * connected, and may change over time.
     */
    stream: MediaStream | null = null;
    /**
     * The label assigned by the originator to this stream.
     */
    label: string | null = null;
    /**
     * The id of the stream that we are currently replacing.
     */
    replace: string | null = null;
    /**
     * Indicates whether we have already sent a local description.
     */
    localDescriptionSent: boolean = false;
    /**
     * Buffered local ICE candidates.  This will be flushed by
     * flushLocalIceCandidates after we send a local description.
     */
    localIceCandidates: Array<RTCIceCandidate> = [];
    /**
     * Buffered remote ICE candidates.  This will be flushed by
     * flushRemoteIceCandidates when we get a remote SDP description.
     */
    remoteIceCandidates: Array<RTCIceCandidateInit> = [];
    /**
     * The statistics last computed by the stats handler.  This is
     * a dictionary indexed by track id, with each value a dictionary of
     * statistics.
     */
    stats: Record<string, TrackStats> = {};
    /**
     * The id of the periodic handler that computes statistics, as
     * returned by setInterval.
     */
    statsHandler: number | null = null;
    /**
     * userdata is a convenient place to attach data to a Stream.
     * It is not used by the library.
     */
    userdata: Record<string, unknown> = {};

    /* Callbacks */

    /**
     * onclose is called when the stream is closed.  Replace will be true
     * if the stream is being replaced by another one with the same id.
     */
    onclose: ((this: Stream, replace: boolean) => void) | null = null;
    /**
     * onerror is called whenever a fatal error occurs.  The stream will
     * then be closed, and onclose called normally.
     */
    onerror: ((this: Stream, error: unknown) => void) | null = null;
    /**
     * onnegotiationcompleted is called whenever negotiation or
     * renegotiation has completed.
     */
    onnegotiationcompleted: ((this: Stream) => void) | null = null;
    /**
     * ondowntrack is called whenever a new track is added to a stream.
     * If the stream parameter differs from its previous value, then it
     * indicates that the old stream has been discarded.
     */
    ondowntrack: ((this: Stream, track: MediaStreamTrack, transceiver: RTCRtpTransceiver, stream: MediaStream) => void) | null = null;
    /**
     * onstatus is called whenever the status of the stream changes.
     */
    onstatus: ((this: Stream, status: string) => void) | null = null;
    /**
     * onstats is called when we have new statistics about the connection
     */
    onstats: ((this: Stream, stats: Record<string, TrackStats>) => void) | null = null;

    constructor(sc: ServerConnection, id: string, localId: string, pc: RTCPeerConnection, up: boolean) {
        this.sc = sc;
        this.id = id;
        this.localId = localId;
        this.up = up;
        this.pc = pc;
    }

    /** The ServerConnection of a stream that isn't closed. */
    connection(): ServerConnection {
        if(!this.sc)
            throw new Error('Stream is closed');
        return this.sc;
    }

    /**
     * setStream sets the stream of an upwards connection.
     */
    setStream(stream: MediaStream): void {
        let c = this, sc = c.connection();
        c.stream = stream;
        let changed = recomputeUserStreams(sc, sc.id);
        if(changed && sc.onuser)
            sc.onuser.call(sc, sc.id, "change");
    }

    /**
     * close closes a stream.
     *
     * For streams in the up direction, this may be called at any time.  For
     * streams in the down direction, this will be called automatically when
     * the server signals that it is closing a stream.
     *
     * @param replace - true if the stream is being replaced by another one with the same id
     */
    close(replace?: boolean): void {
        let c = this, sc = c.sc;

        if(!sc) {
            console.warn('Closing closed stream');
            return;
        }

        if(c.statsHandler) {
            clearInterval(c.statsHandler);
            c.statsHandler = null;
        }

        c.pc.close();

        if(c.up && !replace && c.localDescriptionSent) {
            try {
                sc.send({
                    type: 'close',
                    id: c.id,
                });
            } catch {
            }
        }

        let userid: string | null;
        if(c.up) {
            userid = sc.id;
            if(sc.up[c.id] === c)
                delete(sc.up[c.id]);
            else
                console.warn('Closing unknown stream');
        } else {
            userid = c.source;
            if(sc.down[c.id] === c)
                delete(sc.down[c.id]);
            else
                console.warn('Closing unknown stream');
        }
        let changed = recomputeUserStreams(sc, userid);
        if(changed && userid !== null && sc.onuser)
            sc.onuser.call(sc, userid, "change");

        if(c.onclose)
            c.onclose.call(c, !!replace);

        c.sc = null;
    }

    /**
     * abort requests that the server close a down stream.
     */
    abort(): void {
        let c = this;
        if(c.up)
            throw new Error("Abort called on an up stream");
        c.connection().send({
            type: 'abort',
            id: c.id,
        });
    }

    /**
     * gotLocalIce is Called when we get a local ICE candidate.  Don't call this.
     */
    gotLocalIce(candidate: RTCIceCandidate): void {
        let c = this;
        if(c.localDescriptionSent)
            c.connection().send({type: 'ice',
                       id: c.id,
                       candidate: candidate,
                      });
        else
            c.localIceCandidates.push(candidate);
    }

    /**
     * flushLocalIceCandidates flushes any buffered local ICE candidates.
     * It is called when we send an offer.
     */
    flushLocalIceCandidates(): void {
        let c = this;
        let candidates = c.localIceCandidates;
        c.localIceCandidates = [];
        candidates.forEach(candidate => {
            try {
                c.connection().send({type: 'ice',
                           id: c.id,
                           candidate: candidate,
                          });
            } catch(e) {
                console.warn(e);
            }
        });
        c.localIceCandidates = [];
    }

    /**
     * flushRemoteIceCandidates flushes any buffered remote ICE candidates.  It is
     * called automatically when we get a remote description.
     */
    async flushRemoteIceCandidates(): Promise<void> {
        let c = this;
        let candidates = c.remoteIceCandidates;
        c.remoteIceCandidates = [];
        await Promise.all(candidates.map(candidate => c.pc.addIceCandidate(candidate).catch(console.warn)));
    }

    /**
     * negotiate negotiates or renegotiates an up stream.  It is called
     * automatically when required.  If the client requires renegotiation, it
     * is probably better to call restartIce which will cause negotiate to be
     * called asynchronously.
     *
     * @param restartIce - Whether to restart ICE.
     */
    async negotiate(restartIce?: boolean): Promise<void> {
        let c = this;
        if(!c.up)
            throw new Error('not an up stream');

        let options: RTCOfferOptions = {};
        if(restartIce)
            options = {iceRestart: true};
        let offer = await c.pc.createOffer(options);
        if(!offer)
            throw(new Error("Didn't create offer"));
        await c.pc.setLocalDescription(offer);

        c.connection().send({
            type: 'offer',
            source: c.connection().id,
            username: c.connection().username,
            kind: this.localDescriptionSent ? 'renegotiate' : '',
            id: c.id,
            replace: this.replace,
            label: c.label,
            sdp: localSdp(c.pc),
        });
        this.localDescriptionSent = true;
        this.replace = null;
        c.flushLocalIceCandidates();
    }

    /**
     * restartIce causes an ICE restart on a stream.  For up streams, it is
     * called automatically when ICE signals that the connection has failed,
     * but may also be called by the application.  For down streams, it
     * requests that the server perform an ICE restart.  In either case,
     * it returns immediately, negotiation will happen asynchronously.
     */
    restartIce(): void {
        let c = this;
        if(!c.up) {
            c.connection().send({
                type: 'renegotiate',
                id: c.id,
            });
            return;
        }

        if('restartIce' in c.pc) {
            try {
                c.pc.restartIce();
                return;
            } catch(e) {
                console.warn(e);
            }
        }

        // negotiate is async, but this returns immediately.
        c.negotiate(true);
    }

    /**
     * request sets the list of tracks.  If this is not called, or called with
     * a null argument, then the default is provided by ServerConnection.request.
     *
     * @param what - a sequence of 'audio', 'video' or 'video-low'.
     */
    request(what: string[]): void {
        let c = this;
        c.connection().send({
            type: 'requestStream',
            id: c.id,
            request: what,
        });
    }

    /**
     * updateStats is called periodically, if requested by setStatsInterval,
     * in order to recompute stream statistics and invoke the onstats handler.
     */
    async updateStats(): Promise<void> {
        let c = this;
        let old = c.stats;
        let stats: Record<string, TrackStats> = {};

        for(let t of c.pc.getTransceivers()) {
            let stid = t.sender.track && t.sender.track.id;
            let rtid = t.receiver.track && t.receiver.track.id;

            let report = null;
            if(stid) {
                try {
                    report = await t.sender.getStats();
                } catch {
                }
            }

            if(report) {
                for(let r of statsOf(report)) {
                    if(stid && r.type === 'outbound-rtp') {
                        // Firefox doesn't implement rid, use ssrc
                        // to discriminate simulcast tracks.
                        let id = stid + '-' + String(r.ssrc);
                        if(typeof r.bytesSent !== 'number' || typeof r.timestamp !== 'number')
                            continue;
                        let now: TrackStats['outbound-rtp'] = {timestamp: r.timestamp, bytesSent: r.bytesSent};
                        let before = old[id]?.['outbound-rtp'];
                        if(before)
                            now.rate =
                            ((now.bytesSent - before.bytesSent) * 1000 /
                             (now.timestamp - before.timestamp)) * 8;
                        stats[id] = {...stats[id], 'outbound-rtp': now};
                    }
                }
            }

            report = null;
            if(rtid) {
                try {
                    report = await t.receiver.getStats();
                } catch(e) {
                    console.error(e);
                }
            }

            if(report) {
                for(let r of statsOf(report)) {
                    if(rtid && r.type === 'inbound-rtp') {
                        if(typeof r.totalAudioEnergy !== 'number' || typeof r.timestamp !== 'number')
                            continue;
                        let now: TrackStats['inbound-rtp'] = {timestamp: r.timestamp, totalAudioEnergy: r.totalAudioEnergy};
                        let before = old[rtid]?.['inbound-rtp'];
                        if(before)
                            now.audioEnergy =
                            (now.totalAudioEnergy - before.totalAudioEnergy) * 1000 /
                            (now.timestamp - before.timestamp);
                        stats[rtid] = {...stats[rtid], 'inbound-rtp': now};
                    }
                }
            }
        }

        c.stats = stats;

        if(c.onstats)
            c.onstats.call(c, c.stats);
    }

    /**
     * setStatsInterval sets the interval in milliseconds at which the onstats
     * handler will be called.  This is only useful for up streams.
     *
     * @param ms - The interval in milliseconds.
     */
    setStatsInterval(ms: number): void {
        let c = this;
        if(c.statsHandler) {
            clearInterval(c.statsHandler);
            c.statsHandler = null;
        }

        if(ms <= 0)
            return;

        c.statsHandler = setInterval(() => {
            c.updateStats();
        }, ms);
    }
}

/**
 * recomputeUserStreams recomputes the user.streams array for a given user.
 * It returns true if anything changed.
 */
function recomputeUserStreams(sc: ServerConnection, id: string | null): boolean {
    let user = id === null ? undefined : sc.users[id];
    if(!user) {
        console.warn("recomputing streams for unknown user");
        return false;
    }

    let old = user.streams;
    let now: User['streams'] = dictionary();
    user.streams = now;
    for(let c of Object.values(id === sc.id ? sc.up : sc.down)) {
        if(!c.stream)
            continue;
        if(c.source !== id && id !== sc.id)
            continue;
        let kinds = now[c.label ?? ''] ??= {};
        c.stream.getTracks().forEach(t => {
            kinds[t.kind] = true;
        });
    }

    return JSON.stringify(old) !== JSON.stringify(now);
}

type TransferredFileState = '' | 'inviting' | 'connecting' | 'connected' | 'done' | 'cancelled' | 'closed';

/**
 * A file in the process of being transferred.
 * These are stored in the ServerConnection.transferredFiles dictionary.
 *
 * State transitions:
 * @example
 * '' -> inviting -> connecting -> connected -> done -> closed
 * any -> cancelled -> closed
 */
class TransferredFile {
    /**
     * The server connection this file is associated with.
     */
    sc: ServerConnection;
    /** The id of the remote peer.
     */
    userid: string;
    /**
     * The id of this file transfer.
     */
    id: string;
    /**
     * The negotiated file-transfer protocol version.
     *
     * This is the version of the file-transfer protocol, and is not
     * necessarily equal to the version of the Galene protocol used by the
     * server connection.
     */
    version: string | null = null;
    /**
     * True if this is an upload.
     */
    up: boolean;
    /**
     * The state of this file transfer.  See the description of the
     * constructor for possible state transitions.
     */
    state: TransferredFileState = '';
    /**
     * The username of the remote peer.
     */
    username: string;
    /**
     * The name of the file being transferred.
     */
    name: string;
    /**
     * The MIME type of the file being transferred.
     */
    mimetype: string;
    /**
     * The size in bytes of the file being transferred.
     */
    size: number;
    /**
     * The file being uploaded.  Unused for downloads.
     */
    file: File | null = null;
    /**
     * The peer connection used for the transfer.
     */
    pc: RTCPeerConnection | null = null;
    /**
     * The datachannel used for the transfer.
     */
    dc: RTCDataChannel | null = null;
    /**
     * Buffered remote ICE candidates.
     */
    candidates: Array<RTCIceCandidateInit | null> = [];
    /**
     * The data received to date, stored as a list of blobs or array buffers,
     * depending on what the browser supports.
     */
    data: Array<Blob|ArrayBuffer> = [];
    /**
     * The total size of the data received to date.
     */
    datalen: number = 0;
    /**
     * The main filetransfer callback.
     *
     * This is called whenever the state of the transfer changes,
     * but may also be called multiple times in a single state, for example
     * in order to display a progress bar.  Call this.cancel in order
     * to cancel the transfer.
     */
    onevent: ((this: TransferredFile, state: TransferredFileState, data: unknown) => void) | null = null;

    constructor(sc: ServerConnection, userid: string, id: string, up: boolean, username: string, name: string, mimetype: string, size: number) {
        this.sc = sc;
        this.userid = userid;
        this.id = id;
        this.up = up;
        this.username = username;
        this.name = name;
        this.mimetype = mimetype;
        this.size = size;
    }

    /**
     * The full id of this file transfer, used as a key in the transferredFiles
     * dictionary.
     */
    fullid(): string {
        return this.userid + '-' + this.id;
    }

    /**
     * Close a file transfer and remove it from the transferredFiles dictionary.
     * Do not call this, call 'cancel' instead.
     */
    close(): void {
        let f = this;
        if(f.state === 'closed')
            return;
        if(f.state !== 'done' && f.state !== 'cancelled')
            console.warn(
                `TransferredFile.close called in unexpected state ${f.state}`,
            );
        if(f.dc) {
            f.dc.onclose = null;
            f.dc.onerror = null;
            f.dc.onmessage = null;
        }
        if(f.pc) {
            f.pc.onicecandidate = null;
            f.pc.close();
        }
        f.dc = null;
        f.pc = null;
        f.data = [];
        f.datalen = 0;
        delete(f.sc.transferredFiles[f.fullid()]);
        f.event('closed');
    }

    /**
     * Buffer a chunk of data received during a file transfer.
     * Do not call this, it is called automatically when data is received.
     */
    bufferData(data: unknown): void {
        let f = this;
        if(f.up)
            throw new Error('buffering data in the wrong direction');
        if(data instanceof Blob) {
            f.data.push(data);
            f.datalen += data.size;
        } else if(data instanceof ArrayBuffer) {
            f.data.push(data);
            f.datalen += data.byteLength;
        } else {
            throw new Error('unexpected type for received data');
        }
    }

    /**
     * Retreive the data buffered during a file transfer.  Don't call this.
     */
    getBufferedData(): Blob {
        let f = this;
        if(f.up)
            throw new Error('buffering data in wrong direction');
        let blob = new Blob(f.data, {type: f.mimetype});
        if(blob.size != f.datalen)
            throw new Error('Inconsistent data size');
        f.data = [];
        f.datalen = 0;
        return blob;
    }

    /**
     * Set the file's state, and call the onevent callback.
     *
     * This calls the callback even if the state didn't change, which is
     * useful if the client needs to display a progress bar.
     */
    event(state: TransferredFileState, data?: unknown): void {
        let f = this;
        f.state = state;
        if(f.onevent)
            f.onevent.call(f, state, data);
    }

    /**
     * Cancel a file transfer.
     *
     * Depending on the state, this will either forcibly close the connection,
     * send a handshake, or do nothing.  It will set the state to cancelled.
     */
    cancel(message?: unknown): void {
        let f = this;
        if(f.state === 'closed')
            return;
        if(f.state !== '' && f.state !== 'done' && f.state !== 'cancelled')
            sendFileCancel(f.sc, f.userid, f.id, message);
        if(f.state !== 'done' && f.state !== 'cancelled')
            f.event('cancelled', message);
        f.close();
    }

    /**
     * Forcibly terminate a file transfer.
     *
     * This is like cancel, but will not attempt to handshake.
     * Use cancel instead of this, unless you know what you are doing.
     */
    fail(data?: unknown): void {
        let f = this;
        if(f.state === 'done' || f.state === 'cancelled' || f.state === 'closed')
            return;
        f.event('cancelled', data);
        f.close();
    }

    /**
     * Receive a file.
     *
     * Call this after the onfiletransfer callback has yielded an incoming
     * file (up field set to false).  If you wish to reject the file transfer,
     * call cancel instead.
     */
    async receive(): Promise<void> {
        let f = this;
        if(f.up)
            throw new Error('Receiving in wrong direction');
        if(f.pc)
            throw new Error('Download already in progress');
        let pc = new RTCPeerConnection(f.sc.getRTCConfiguration());
        if(!pc) {
            let err = new Error("Couldn't create peer connection");
            f.fail(err);
            return;
        }
        f.pc = pc;
        f.event('connecting');

        f.candidates = [];
        pc.onsignalingstatechange = function() {
            if(pc.signalingState === 'stable') {
                f.candidates.forEach(c => pc.addIceCandidate(c).catch(console.warn));
                f.candidates = [];
            }
        };
        pc.onicecandidate = function(e) {
            f.sc.userMessage('filetransfer', f.userid, {
                type: 'ice',
                id: f.id,
                candidate: e.candidate,
            });
        };
        let dc = pc.createDataChannel('file');
        f.dc = dc;
        f.data = [];
        f.datalen = 0;
        dc.onclose = function() {
            f.cancel('remote peer closed connection');
        };
        try {
            dc.binaryType = 'blob';
        } catch(e) {
            console.warn(`binaryType blob: ${e}`);
        }
        dc.onmessage = function(e) {
            let data: unknown = e.data;
            f.receiveData(data).catch(e => f.cancel(e));
        };
        dc.onerror = function(e) {
            f.cancel(e.error);
        };
        let offer = await pc.createOffer();
        if(!offer) {
            f.cancel(new Error("Couldn't create offer"));
            return;
        }
        await pc.setLocalDescription(offer);
        f.sc.userMessage('filetransfer', f.userid, {
            type: 'offer',
            version: [f.version],
            id: f.id,
            sdp: localSdp(pc),
        });
    }

    /**
     * Negotiate a file transfer on the sender side.
     * Don't call this, it is called automatically we receive an offer.
     */
    async answer(sdp: string): Promise<void> {
        let f = this;
        if(!f.up)
            throw new Error('Sending file in wrong direction');
        if(f.pc)
            throw new Error('Transfer already in progress');
        let pc = new RTCPeerConnection(f.sc.getRTCConfiguration());
        if(!pc) {
            let err = new Error("Couldn't create peer connection");
            f.fail(err);
            return;
        }
        f.pc = pc;
        f.event('connecting');

        f.candidates = [];
        pc.onicecandidate = function(e) {
            f.sc.userMessage('filetransfer', f.userid, {
                type: 'ice',
                id: f.id,
                candidate: e.candidate,
            });
        };
        pc.onsignalingstatechange = function() {
            if(pc.signalingState === 'stable') {
                f.candidates.forEach(c => pc.addIceCandidate(c).catch(console.warn));
                f.candidates = [];
            }
        };
        pc.ondatachannel = function(e) {
            if(f.dc) {
                f.cancel(new Error('Duplicate datachannel'));
                return;
            }
            let dc = e.channel;
            f.dc = dc;
            dc.onclose = function() {
                f.cancel('remote peer closed connection');
            };
            dc.onerror = function(e) {
                f.cancel(e.error);
            }
            dc.onmessage = function(e) {
                if(e.data === 'done' && f.datalen === f.size) {
                    f.event('done');
                    dc.onclose = null;
                    dc.onerror = null;
                    f.close();
                } else {
                    f.cancel(new Error('unexpected data from receiver'));
                }
            }
            f.send().catch(e => f.cancel(e));
        };

        await pc.setRemoteDescription({
            type: 'offer',
            sdp: sdp,
        });

        let answer = await pc.createAnswer();
        if(!answer)
            throw new Error("Couldn't create answer");
        await pc.setLocalDescription(answer);
        f.sc.userMessage('filetransfer', f.userid, {
            type: 'answer',
            id: f.id,
            sdp: localSdp(pc),
        });

        f.event('connected');
    }

    /**
     * Transfer file data.  Don't call this, it is called automatically
     * after negotiation completes.
     */
    async send(): Promise<void> {
        let f = this;
        if(!f.up)
            throw new Error('sending in wrong direction');
        if(!f.file)
            throw new Error('no file to send');
        let r = f.file.stream().getReader();

        /** The data channel, null once the file is closed. */
        function channel(): RTCDataChannel {
            if(!f.dc)
                throw new Error('File is closed.');
            return f.dc;
        }

        channel().bufferedAmountLowThreshold = 65536;

        async function write(a: Uint8Array<ArrayBuffer>) {
            while(channel().bufferedAmount > channel().bufferedAmountLowThreshold) {
                await new Promise<void>((resolve, reject) => {
                    channel().onbufferedamountlow = function() {
                        if(!f.dc) {
                            reject(new Error('File is closed.'));
                            return;
                        }
                        f.dc.onbufferedamountlow = null;
                        resolve();
                    }
                });
            }
            channel().send(a);
            f.datalen += a.length;
            // we're already in the connected state, but invoke callbacks to
            // that the application can display progress
            f.event('connected');
        }

        while(true) {
            let v = await r.read();
            if(v.done)
                break;
            let data = v.value;
            if(!(data instanceof Uint8Array))
                throw new Error('Unexpected type for chunk');
            /* Base SCTP only supports up to 16kB data chunks.  There are
               extensions to handle larger chunks, but they don't interoperate
               between browsers, so we chop the file into small pieces. */
            if(data.length <= 16384) {
                await write(data);
            } else {
                for(let i = 0; i < v.value.length; i += 16384) {
                    let d = data.subarray(i, Math.min(i + 16384, data.length));
                    await write(d);
                }
            }
        }
    }

    /**
     * Called after we receive an answer.  Don't call this.
     */
    async receiveFile(sdp: string): Promise<void> {
        let f = this;
        if(f.up)
            throw new Error('Receiving in wrong direction');
        if(!f.pc)
            throw new Error('File is closed.');
        await f.pc.setRemoteDescription({
            type: 'answer',
            sdp: sdp,
        });
        f.event('connected');
    }

    /**
     * Called whenever we receive a chunk of data.  Don't call this.
     */
    async receiveData(data: unknown): Promise<void> {
        let f = this;
        if(f.up)
            throw new Error('Receiving in wrong direction');
        f.bufferData(data);

        if(f.datalen < f.size) {
            f.event('connected');
            return;
        }

        let dc = f.dc;
        if(!dc)
            throw new Error('File is closed.');
        dc.onmessage = null;

        if(f.datalen != f.size) {
            f.cancel('extra data at end of file');
            return;
        }

        let blob = f.getBufferedData();
        if(blob.size != f.size) {
            f.cancel("inconsistent data size (this shouldn't happen)");
            return;
        }
        f.event('done', blob);

        // we've received the whole file.  Send the final handshake, but don't
        // complain if the peer has closed the channel in the meantime.
        await new Promise<void>(resolve => {
            let timer = setTimeout(resolve, 2000);
            dc.onclose = function() {
                clearTimeout(timer);
                resolve();
            };
            dc.onerror = function() {
                clearTimeout(timer);
                resolve();
            };
            dc.send('done');
        });

        f.close();
    }
}

/**
 * Send a cancel message for a file transfer.
 *
 * Don't call this, call TransferredFile.cancel instead.
 */
function sendFileCancel(sc: ServerConnection, userid: string, id: string, message?: unknown): void {
    let m: {type: string, id: string, message?: string} = {
        type: 'cancel',
        id: id,
    };
    if(message)
        m.message = String(message);
    sc.userMessage('filetransfer', userid, m);
}

