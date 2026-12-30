# One-to-one calls (2gether extension)

WhatsApp-style calling on top of the Galène-compatible server. Galène itself has no such
feature; nothing here changes Galène's protocol, files or API, so Galène clients keep working.

## Model

- **Accounts** are the users of one ordinary group, `calls` by default (`groups/calls.json`,
  created at startup if missing with `{"users": {}}`; it has no subgroups: at startup the server
  turns `auto-subgroups` off, since a subgroup takes its group's users, passwords and all).
  Administrators manage them in the back office (`/admin/`, below). An administrator is an account with Galène's `admin` permission in the calls group.
  A new server needs no file edited by hand: at startup, without a `data/config.json` it writes
  `{"writableGroups": true}` (so the back office may add accounts), and while no administrator
  has a password it makes the account `admin` (an administrator without a password) and logs
  an invite link for it (a new one at each start, see Invite links; with
  `<this server's address>` where the address goes: the log never names it).
- **Settings** live in `data/calls.json` (2gether-only file; absent means defaults):

  ```json
  {
      "group": "calls",
      "registration": false,
      "fcm": "fcm-service-account.json",
      "apns": {"key": "AuthKey_ABC123DEFG.p8", "keyId": "ABC123DEFG", "teamId": "TEAM123456"},
      "backups": {"dir": "backups", "keep": 10}
  }
  ```

  `registration`: open sign-up (accounts are group users, so it also needs `"writableGroups":
  true` in `data/config.json`, as the admin API does). `fcm`: Firebase service-account key file, relative to the data
  directory; absent → no push to Android (calls ring only in open apps). `apns`: for the iOS app,
  the APNs key file (Apple Developer → Keys, with Apple Push Notifications service) relative to the
  data directory, its key id, the team id, and `topic` (default `app.twogether.voip`: the app's
  bundle id + `.voip`); absent → no push to iPhones. `backups` (on by default, as above): once a
  day (UTC), from ten minutes after the start and then hourly, the server makes
  `2gether-<date>.tar.gz` in `dir` (relative to the data directory, or absolute; created
  owner-only, as are the files: they hold password hashes and keys) with the system's `tar`:
  the data directory without `app/` (the app on offer, rebuilt from the source) and the backups
  themselves, and the groups directory. It keeps the newest `keep` (`0` turns backups off).
  Restore: stop the server, unpack one next to where the two directories are
  (`tar -xzf 2gether-<date>.tar.gz -C <their parent>`), start it. Re-read on change.
- **The Firebase app** is `data/google-services.json` (a fixed name, not a setting): the file
  the Firebase console gives for the Android apps `you.me.twogether` (the Google Play app) and
  `app.twogether` (builds from Android Studio, and the retired APK; either or both) in the
  same project as the `fcm` key. Its public IDs go to the apps in `GET config`; the Android
  app has no Firebase project of its own and sets up Firebase with them, so its tokens are for
  this server's project. Absent → the app can't set up Firebase (calls ring only in open apps). Read
  again whenever the file changes.
- **A call** is the auto-subgroup `calls-rooms/<id>` (`id`: 22 random base64url characters) of
  the rooms group, `<accounts group>-rooms` (`groups/calls-rooms.json`, created at startup if
  missing with `{"auto-subgroups": true, "max-clients-per-user": 4}`). `max-clients-per-user`
  holds each person to 4 Galène connections in all their calls together (a call's pass works on
  any number of connections, each with its own ports): a fifth join is refused with `joined`
  `fail` "too many connections" until one closes, and a connection that dropped without closing
  holds its place until Galène gives it up (after 45 to 55 s of silence). At startup the server
  adds the field to a file that lacks it, the rest of the file as it was, but only with a galene
  that reads it: galene 0.2.1 refuses a group file with a field it doesn't know, so with it
  the server takes the field out instead (a server rolled back from a newer galene). The rooms group has no users, so nobody gets in with
  a password, and only a call's subgroup can be joined at all (the accounts group and the rooms
  group answer as groups that don't exist): each participant joins with a Galène stateful token the server issues for that
  subgroup, their username and permissions `present`, `message`; it expires 12 hours after
  issue and is revoked when they leave or the call ends. Deleting an account, or resetting its
  password, takes it out of its calls (as hanging up, or declining or cancelling one still
  ringing). Unless the calls group lists its own `codecs`, a call offers
  video as AV1, then VP9, then VP8 (each phone sends the first it can encode; the server
  forwards it without re-encoding, so the others must be able to decode it), and audio as
  RED (Opus with each packet also carrying the previous one), then Opus.
- **Busy and call waiting**: a call (or an add) for someone is refused as `busy` while a call
  rings for them (one they haven't answered, or an add still ringing) or while they ring someone
  (their own call not yet answered), so two never ring at once. Two who call each other at the same
  moment: the second is refused too, without a `busy` entry in their history, and the page then
  answers the first one's call (it finds it in `GET calls`). So `accepted` can reach the first
  before the reply to their `POST calls`: keep a new call's events until then. Someone in an
  answered call can still be rung: the new call rings as usual (the apps show it as a waiting call). Accepting it
  takes them out of the call they're in first, as `end` there would (a two-person call ends for
  the other too; a group call goes on without them).
- **Sessions**: login returns a random bearer token (32 bytes, base64url), valid 180 days,
  stored hashed (SHA-256) in `data/var/call-sessions.json`. Changing their own password
  (`POST password`, which keeps the session that made the change), a reset by the admin
  (`POST admin/invites` with `reset`) or deleting the account revokes that user's sessions; a
  password the admin sets (`PUT admin/passwords`) keeps them. A revoked session's push tokens
  are dropped and its event sockets closed. An account keeps its 32 newest sessions: a 33rd
  login revokes the oldest.
- **Username and name**: the *username* is the account's fixed identity: it signs in, and
  contacts are added and calls placed by it. The *name* is what others see, set by the user
  (`PUT name`) and empty until then, when clients show the username instead. Nobody passes for
  someone else: a name that is another account's name or username is refused (409 `this name
  is taken`), and so is a new account whose username is another account's name or username
  (409 `this username is taken`). They are compared without case, spaces and invisible
  characters (`Alice Liddell`, `alice  LIDDELL` and `A l i c e` against the account `alice`
  named `Alice Liddell`). Names from before this rule stay, and an account can always save its
  own name as it is. Letters of different alphabets that look alike are not caught, so clients
  keep the username visible next to a name.
- **Picture**: optional, a JPEG of at most 256 KiB and 2048 pixels a side (the web app crops it
  to a square of at most 1024 before sending; the server reads only the size it states), stored
  as sent in `data/var/calls/avatars/<username>.jpg`. Its
  *version* (`avatar`, the upload time in ms; 0 for none) changes with every upload, so
  clients fetch `avatars/<username>?v=<version>` and cache it for good.
- **Name**, **contacts** (per user, by exact username), **time zone**, **call history** (last 200 calls per user) and
  **push tokens** (each with the session and the server URL it was registered with, the app's
  version, its device ID and when it last registered; a token belongs to the last account that
  registered it, a device keeps only its latest token in an account, and an account the 8
  tokens that registered last)
  are stored in `data/var/calls/<username>.json`.
- **Past calls** for the back office (the last 1000, with each person's connection quality) are
  stored in `data/var/call-log.json`.
- **A file of `data/var` that can't be read** (cut short by a power cut, say) starts again empty,
  and the server first renames it `<name>.unreadable-<unix seconds>` and logs its directory, so it
  can be repaired and put back by hand (with the server stopped). Files are written whole and
  flushed to disk under another name, then renamed, by one thread in the background a moment
  after a change (changes made meanwhile go in one write; most requests don't wait for it).
  Stopped with SIGINT or SIGTERM, the server writes what is left, for at most 5 s, before it
  exits; what a crash cut short (`<name>.<n>.tmp`, and `<name>.tmp` from servers until 1.9.7)
  is removed at the next start, as it can hold a deleted account's data. A picture is on disk
  before its upload is answered, and an account the back office deletes or makes before that is
  (a crash then can't give a new account a deleted one's data). An invite or sign-in link that
  is used, or that a password set in the back office ends, is gone from the disk before the
  password is set or the session's token is given: after a crash it would sign in without the
  password. So is a link that a reset (`POST admin/invites` with `reset`) or a new sign-in link
  replaces, before the password goes or the new link is given. Those requests, but for the
  picture, which its request writes, wait for the thread's next write rather than a turn of
  their own at the disk, which a busy disk could put off for ever; one dropped meanwhile (its
  client gave up) still finishes what it started: the password chosen with an invite, or set in
  the back office, is set, and a used sign-in link's session is made (its token, though, is
  lost with the answer).
  Accounts (the calls group's file) change through a group store of the server's own: Galène's,
  which every request and join reads them through, keeps its lock while it flushes the file.

## HTTP API

Base path `/calls-api/v1/`. JSON bodies, `Authorization: Bearer <session>` unless noted.
Errors: `{"error": "<message>"}` with 400 (bad input), 401 (no/expired session or bad
login), 403 (registration closed, or accounts not writable), 404 (no such user/call), 409 (username or name taken, call state), 429 (too many calls, `POST calls`; never for a password).
A failed login is answered 401 `wrong username or password`, 300 ms after it arrived (Galène too
delays wrong passwords), whatever failed: bcrypt, which only an account with a password needs,
is done by then. Password checks take turns, at most half the server's cores at once, so that
many at once neither slow calls nor come back later for an account than for a made-up name; and
one username has at most two checks at once (waiting or running), so that one account's logins,
which its right password doesn't limit, can't take everyone's turns. A check beyond those, or
whose turn hasn't come in 150 ms, isn't done, and fails as a wrong password. One started is
waited for, so on a very busy server the right password gets in late rather than not at all,
and a wrong one is answered late too. After five wrong passwords for an account from one
sender, its password isn't checked for that sender for a while (30 seconds, doubling up to 15
minutes), and even the right one gets that same answer; other senders aren't affected until
fifty wrong ones from all of them together. Usernames that aren't accounts are never counted,
and a waiting account answers as they do, so no answer tells which usernames are accounts
(until 1.9.7 a waiting username got 429, which could tell them from made-up names). The back
office's Basic credentials are checked the same way. The sender is the peer, or behind a
reverse proxy on the same host the last address in `X-Forwarded-For`; it is only compared in
memory, never stored or logged.

| Method and path | Body → response |
|---|---|
| `GET config` (no auth) | → `{"registration": bool, "push": bool, "firebase"?: {"projectId", "senderId", "appId", "apiKey", "apps": {<package>: {"appId", "apiKey"}}}}`; `firebase`: the Firebase app's public IDs from `data/google-services.json` (`project_info.project_id`, `project_info.project_number`, and for each client whose `package_name` is `app.twogether` or `you.me.twogether`: `mobilesdk_app_id`, `api_key[0].current_key`); the app (1.9+) takes its own package's from `apps`, older ones the top-level `appId` and `apiKey` (`app.twogether`'s, else `you.me.twogether`'s); absent without that file or either client |
| `POST register` (no auth) | `{"username", "password"}` → 201 `{"session", "username"}`. Usernames: 1–64 chars, no `/`, `\` or control characters, not starting with `.`; password ≥ 8 chars, ≤ 72 bytes (bcrypt). 409 `this username is taken`: it is an account's username, or looks like another account's name or username (Username and name, above). |
| `POST sign-in` (no auth) | `{"username", "code"}` → `{"session", "username", "name", "avatar"}`: the holder of a sign-in link's code (`POST admin/sign-ins/<username>`) is signed in without the password, which stays, as do the account's other sessions. The code then stops working. 410 if the code is wrong, expired or used, or the account has no password. |
| `POST claim` (no auth) | `{"username", "code", "password"}` → `{"session", "username", "name", "avatar"}`: the holder of an invite code chooses the password of an account that has none, and is signed in. The code then stops working. 410 if the code is wrong, expired or used, or the account has a password; 400 for a bad password (the code still works). |
| `POST login` (no auth) | `{"username", "password"}` → `{"session", "username", "name", "avatar"}` |
| `POST logout` | → 204 (this session only) |
| `GET me` | → `{"username", "name", "avatar", "settings": {"simple": bool, "lang": ""\|"system"\|"en"\|"fa", "voice": bool, "night": {"from": hour, "to": hour}, "theme": ""\|"system"\|"light"\|"dark", "clock": ""\|"system"\|"12"\|"24", "say": bool\|null, "flash": bool\|null}, "server", "commit"}`: `server` is the server's name, set in the back office (`GET admin/server`; "" until then), which the app shows in its settings; `commit` is what the server was built from (Web app, below) |
| `PUT settings` | `{"simple"?: bool, "lang"?: "system"\|"en"\|"fa", "voice"?: bool, "night"?: {"from": 0–23, "to": 0–23}, "theme"?: "system"\|"light"\|"dark", "clock"?: "system"\|"12"\|"24", "say"?: bool, "flash"?: bool}` → 204 (400 for any other value): the account's settings, all of which the back office can change too. A device takes over a change while the app is open on it, or when it opens next. `simple` is simple mode (the home screen is big photos of the contacts, in the order added; one tap starts a video call, or a voice call with `voice`; no Recent, no adding, the settings open when their button is held). `lang` is empty until chosen in the app or the back office; until then each device keeps its own. `clock` is how the app writes the time (`system`, or empty: as usual in its language). `say` and `flash` are "Say who is calling" and "Blink while it rings", which only Android phones can do. `theme`, `say` and `flash` are empty or null until chosen: a device whose user chose one before accounts kept them (2026-12-28) sends it once. Sends a `settings` event. |
| `PUT timezone` | `{"timezone"}` → 204: the IANA name of the time zone the device is in, such as `Asia/Tehran` (400 for anything that can't be one); the page sends it whenever it connects for events. Contacts who have each other see it (`GET contacts`); those online get a `contacts` event when it changes. |
| `PUT name` | `{"name"}` → 204. Trimmed; at most 64 characters, no control characters or bidirectional overrides (400 otherwise); empty clears it. 409 `this name is taken` if it is another account's name or username (Username and name, above). Sends a `profile` event. |
| `PUT avatar` | body: the JPEG (any `Content-Type`) → `{"avatar": version}`; 400 if not a JPEG, 413 over 256 KiB or 2048 pixels a side. Sends a `profile` event. |
| `DELETE avatar` | → 204. Sends a `profile` event if there was one. |
| `GET avatars/<username>` | → the picture, `image/jpeg`, cacheable for a year (ask with `?v=<version>`); 404 if none. Any signed-in user may fetch any picture, as with names. |
| `POST password` | `{"old", "new"}` → 204; 400 if `old` is wrong |
| `GET contacts` | → `[{"username", "name", "avatar", "online": bool, "seen", "joined": bool, "timezone"?, "night"?}]`; `timezone` (`PUT timezone`) and `night` (`PUT settings`) only of those who have you as a contact too, once their device said where it is; `seen`: when they were last online (their last event socket closed), ms since the epoch, 0 if never; `joined` false until they make their account (choose a password): the app lists them last, grey, without call buttons |
| `PUT contacts/<username>` | → 204; 404 if no such account, 400 yourself. Added at the end; sends a `contacts` event to the user's sockets. |
| `DELETE contacts/<username>` | → 204. Sends a `contacts` event if it was one. |
| `POST calls` | `{"to", "video": bool}` → 201 `{"id", "group", "token"}`; rings the callee. 409 `busy` if a call rings for the callee or they ring someone (Busy and call waiting, above; the caller's history gets a `busy` entry). 429 after 20 at once from the account, then more than one every 6 s, busy ones included: pushes go out one at a time for everyone, and each call's pass is revoked with a flushed write that joins wait for. |
| `POST calls/<id>/accept` | → `{"id", "group", "token"}` (the callee, or someone added while it rings for them); first leaves any other call they're in, as `end` would |
| `POST calls/<id>/decline` | → 204 (the same) |
| `POST calls/<id>/cancel` | → 204 (caller, before answer) |
| `POST calls/<id>/add` | `{"to"}` → 204: someone in the answered call adds another account; it rings for them as a call from the adder (`incoming` with `with`), for 45 s. 409 `already in the call`, `busy` (as for `POST calls`), `the call is full` (6 people, those ringing included) or `you are not in the call`; 404 no such user. |
| `POST calls/<id>/ringer` | `{"ringer": "blocked"\|"silent"\|"vibrate"\|"sound"\|"open"\|"loud", "volume"?: 0–100, "dnd"?: bool}` → 204 (the callee, while it rings; 400 for another `ringer`): how this device rings (see Ring status). |
| `POST calls/<id>/louder` | → 204 (the caller, while it rings): the callee's Android devices ring again at full volume, even on silent or vibrate (see Ring status). 403 unless the caller is in the callee's contacts. Once a call: asked again, 204 and nothing is sent. |
| `POST calls/<id>/end` | → 204 (anyone in it, after answer). Two people: the call ends for both. A group call (anyone was added): they leave, and it goes on while two people are in it, or one with someone ringing; otherwise it ends. |
| `GET calls` | → history, newest first: `[{"id", "peer", "name", "avatar" (the peer's current ones), "direction": "in"\|"out", "video", "started", "answered", "ended", "status": "ringing"\|"active"\|"completed"\|"missed"\|"declined"\|"cancelled"\|"busy", "with"?}]` (times RFC 3339, `null` until set). In a group call `peer` is whom you called or who added you, and `with` the others who were in it, `[{"username", "name", "avatar"}]`. |
| `POST push` | `{"token": "<FCM registration token>", "platform": "android", "version"?: "1.3 (4)", "device"?: "<device ID>"}`, or the iOS app's VoIP push token (hex) with `"platform": "ios"` (`"ios-sandbox"` when run from Xcode) → 204; another platform, a token that is empty, over 4096 bytes or with anything but visible ASCII characters, an iOS token that isn't hex, a `version` over 32 characters or with control characters, or a `device` over 64 characters or with anything but letters, digits and `-` → 400. The apps register on every start, which keeps the version and registration time up to date. An account keeps 8 tokens: a ninth drops the one that registered longest ago (pushes go out one after the other, so a pile of dead tokens would delay everyone's ringing). `device` (Android 1.8+) stays the same after a reinstall: the device's older entries in the same account are dropped, not another account's (a device ID is only what the app says; the same token, though, moves from any account). The Android app sends the lowercase hex SHA-256 of Android's `ANDROID_ID`, `\n` and the server as `registerPush` got it (`location.origin`): 64 characters, different for each server, so one server can't learn the ID another knows the phone by (until 1.9.7, `ANDROID_ID` itself). An Android app with a `version` also drops the account's Android entries without one: Android 1.0 left them behind when it was reinstalled. |
| `DELETE push/<token>` | → 204 |

### Back office

The back office (`/admin/`, English only) is for browsers: in the Android app it only says
so. It signs in with `POST login` like the calls app, and these requests take that session
from an administrator (403 `this account is not an administrator` otherwise), or the admin
API's credentials (HTTP Basic: a global admin, or a calls account with the `admin` permission;
401 otherwise, 300 ms after the request arrived, as a failed login is; 403 from another site's
page, since a browser sends Basic credentials it has cached with any site's requests). An administrator can't remove their own role or delete their own account (409).

| Request | |
|---|---|
| `GET admin/accounts` | → `[{"username", "name", "avatar", "admin": bool, "password": bool, "invite", "online": bool, "seen", "lastCall", "devices", "contacts": [username, …], "settings"}, …]`: `contacts` in the order added, `settings` as in `GET me`; `password` false for an account that hasn't chosen one (then `invite` is its pending invite's expiry, or null if it expired); `seen` as in `GET contacts`; `lastCall` the start of the latest call in its history (or null); `devices` the phones that get its calls (push tokens), `[{"platform": "android"\|"ios"\|"ios-sandbox", "version": "1.3 (4)" ("" if the app didn't say), "registered": ms since the epoch (0 if unknown)}]` |
| `POST admin/accounts` | `{"username", "name"?}` → 201 `{"code", "expires"}`: a new account without a password, and its invite. 400 bad username or name; 409 `this username is taken` or `this name is taken`, as for `POST register` and `PUT name`. A deleted account's leftovers never reach a new one with the same name. |
| `POST admin/sign-ins/<username>` | → `{"code", "expires"}`: a sign-in link's code for an account with a password (`POST sign-in`), valid once for 24 hours; it replaces an earlier one. Kept with the invites, which only accounts without a password have. 409 if the account has no password (send an invite), 404 if no such account. |
| `PUT admin/passwords/<username>` | `{"password"}` → 204: sets the account's password (the rules of `POST register`; 400 otherwise, 404 if no such account). Its phones stay signed in (sessions a password change elsewhere already ended stay ended); a pending invite or sign-in link stops working, since with a password an invite's code would sign in like a sign-in link. `POST admin/invites` with `reset` is the way to sign someone out everywhere. |
| `POST admin/invites/<username>` | → `{"code", "expires"}` for an account without a password: its current invite code, or a new one valid for 90 days (`data/var/call-invites.json`). 409 if it has a password, unless the body is `{"reset": true}`: then the password goes, the account is signed out everywhere, and a new code is made. 404 if no such account. |
| `PUT admin/names/<username>` | `{"name"}` → 204, with the rules of `PUT name`; 404 if no such account. Sends a `profile` event. |
| `PUT admin/settings/<username>` | as `PUT settings`, for that account (setting up someone's phone from the back office) |
| `PUT admin/avatars/<username>`, `DELETE admin/avatars/<username>` | as `PUT avatar` and `DELETE avatar` |
| `PUT admin/contacts/<username>/<contact>`, `DELETE admin/contacts/<username>/<contact>` | as `PUT contacts/<contact>` and `DELETE contacts/<contact>`, for `<username>`. These four answer 404 if there is no such account. |
| `PUT admin/roles/<username>` | `{"admin": bool}` → 204: gives or takes the `admin` permission (the account's other permissions stay) |
| `DELETE admin/accounts/<username>` | → 204: the account, its sessions, invite, data and picture |
| `GET admin/server` | → `{"name", "version"}`: the server's name ("" until set; `data/var/call-server.json`) and its version with the commit (`"1.9.10 (17ff52e)"`; a `+` after it if files differed from the commit), which the back office shows in its title. The back office asks for one until it has it. |
| `PUT admin/server` | `{"name"}` → 204: renames the server (trimmed; 1 to 64 characters, no control characters, else 400). Every open event socket gets a `server` event; apps that aren't open read it from `GET me` when they next open. |
| `GET admin/calls` | → `[{"id", "caller", "callee", "added": [{"username", "state"}], "video", "answered", "people": [{"username", "up", "down"}]}]`: the calls ringing (`answered` null) or going on; `up` is what the server receives from that person and `down` what it sends them, each `{"bitrate"` (bit/s), `"loss"` (0–1, the worst track), `"jitter"`, `"rtt"` (ms, 0 if not measured), `"codecs"` (video first, e.g. `["AV1", "opus"]`)`}` or null. `rtt` is the round trip of the connection's ICE consent checks. |
| `GET admin/history?limit=` | → past calls, newest first (`limit` default 100, at most the 1000 kept): `[{"id", "caller", "callee", "added": [{"username", "by", "state": "joined"\|"left"\|"declined"\|"missed"}], "video", "started", "answered" (null if never), "ended", "status": "completed"\|"missed"\|"declined"\|"cancelled"\|"busy", "quality": [{"username", "codecs", "loss", "maxLoss", "rtt", "jitter", "up", "down"}]}]` (times RFC 3339). `quality` is sampled every 5 s while an answered call goes on, from what `GET admin/calls` shows: per person the averages of `loss` (0–1) and `rtt` and `jitter` (ms, null if never measured), each the worse of the two directions, the worst loss, and the average bit rates it sent (`up`) and got (`down`). Whether someone went through the TURN relay isn't known: with the built-in TURN server behind a NAT, relayed packets reach the server from a local address. Calls going on when the server stops are not kept. |

A call rings for 45 s, then becomes `missed`. An answered call ends on `end`, or when both
participants have left its group (with a 30 s grace period for reconnecting); anyone still in
the group is then kicked out, and its chat goes (Galène keeps an empty group's chat for hours;
someone leaving a group call that goes on leaves it to the others). For tests, `TWOGETHER_RING_TIMEOUT_SECS` and `TWOGETHER_CALL_GRACE_SECS`
override these, `TWOGETHER_FCM_URL` / `TWOGETHER_FCM_TOKEN_URL` the FCM and OAuth endpoints,
and `TWOGETHER_APNS_URL` Apple's (`http://` for HTTP/2 without TLS).

## Events

`GET /calls-api/v1/events` upgrades to a WebSocket. The client's first message is
`{"session": "<session>"}`, within 10 s; a missing, wrong or expired session closes the socket
(the client then learns from the API why, a 401). A session in the address is ignored (until
1.9.7 `events?session=<session>` worked too): a URL ends up in server and proxy logs. The server
then sends JSON text frames; the client sends nothing else (pings are handled by the WebSocket
layer). An open event socket also counts as being *online*. An account keeps at most 16 open:
one more closes the oldest, and a socket that takes no event for 20 s is closed.

```json
{"type": "incoming", "call": {"id", "from", "name", "avatar", "video": true, "with"?: [{"username", "name", "avatar"}]}}
{"type": "members",   "id": "…", "members": [{"username", "name", "avatar", "state": "joined"|"ringing", "by"?}]}
{"type": "accepted",  "id": "…", "group": "calls/…"}
{"type": "declined",  "id": "…"}
{"type": "cancelled", "id": "…"}
{"type": "missed",    "id": "…"}
{"type": "ended",     "id": "…"}
{"type": "answered-elsewhere", "id": "…"}
{"type": "presence",  "username": "…", "online": true, "seen": 0}
{"type": "profile",   "username": "…", "name": "…", "avatar": 0}
{"type": "settings",  "settings": {"simple": false, "lang": "fa", "voice": false, "night": {"from": 22, "to": 7}, "theme": "", "clock": "", "say": null, "flash": null}}
{"type": "contacts"}
{"type": "server",    "name": "…"}
{"type": "ringer",    "id": "…", "ringer": {"ringer": "silent", "volume": 0, "dnd": true}}
```

On connect the server first sends `incoming` for any call currently ringing for this user, then
`members` for each answered call they are in (someone may have been added while the device was
offline; the page would take them for a stranger).
`declined`, `cancelled`, `missed` and `ended` go to both users (so the callee's other devices
stop ringing); `answered-elsewhere` goes to all the callee's sockets, including the one of the
device that accepted, which ignores it for the call it is accepting. When someone is added
(`with` names the others in the call; `from` is who added them), `members` goes to everyone in
the call whenever who is in it or ringing for it changes; someone who leaves a group call gets
`ended`, and an add that isn't answered `declined` or `missed` (to that person). Each side of a
call also tells the others whether its camera is on with a Galène user message,
`{"type": "usermessage", "kind": "camera", "value": {"on": bool}}`, sent to the call's group
when it joins, when someone else's stream arrives and when it switches the camera. `presence` goes to the
online users who have that user as a contact; `profile` (a changed name or picture) too, and to the user's own sockets.
`settings` and `contacts` (fetch them again) go to the user's own sockets, whether the change
came from one of their devices or the back office. The web app applies a new language by
restarting its page, but not during a call or while a call rings: then the next start or
reconnection does.

### Ring status

While a one-to-one call rings, the callee's devices say how they ring, and the caller sees it:
the Android app when it shows the call (`POST calls/<id>/ringer`), the web app when it shows
the call on screen (`open`). `ringer` is, from the least to the most likely to be heard:
`blocked` (2gether's notifications or its ringing channel are off: nothing shows or rings),
`silent`, `vibrate`, `sound` (with `volume`, the ring volume in percent), `open` and `loud`;
`dnd` is Do Not Disturb. Of several devices the server keeps, and sends the caller as
`ringer`, the most audible so far. The web app shows the caller the ring volume with `sound`
("The phone is ringing", "Volume 60%"); under 30 %, on silent, on vibrate or with Do Not Disturb it
says "Bob may not hear it" and why.

On silent, on vibrate, quiet (under 30 %) or with Do Not Disturb, the web app offers the caller
**Ring louder** (`POST calls/<id>/louder`), for someone in the callee's contacts; once asked,
the button makes way for "Asked the phone to ring louder" until the phone reports `loud`. In the
callee's night (`night` in `PUT settings`, by the clock where their device last said it is) the server
answers 409 `night there`; the web app says that it's quiet time for them, and hides the button for the rest of that call. The
server sends the callee's Android devices the `incoming` push again with `"loud": "1"` (once a
call: each would ring them all again), and the
app plays the phone's ringtone itself on the alarm stream at full alarm volume, which plays on
silent and vibrate and through Do Not Disturb unless that silences alarms too; its notification
moves to a silent "ringing-louder" channel (1.6+; before, the channel's own alarm sound, which
some phones kept quiet on silent). The alarm volume goes back when the ringing stops. It then
reports `loud`. A Ring louder push that comes late, for a call that is over on the phone
(declined, answered, cancelled or missed there), doesn't ring; and when `POST calls/<id>/ringer`
answers 404 (the call is gone), the app stops ringing.

### Seeing and drawing on a shared screen

Galène user messages in the call's group (the web app; no server state):

- `screen-request`, `{"to": "<username>"}`, to the group: "Can I see your screen?". The person
  asked confirms, and shares as with its own button; or answers `screen-reply`,
  `{"to": "<asker>", "why": "declined"|"cannot"}` (`cannot`: a phone browser, or an iPhone app
  that can't share, as one older than 1.9.10).
  A request that arrives while the question is open doesn't open another, and after five
  `declined` in a row the same person's later requests in that call get `declined` without a
  question: the question covers the call's buttons.
- `screen-asked`, `{"to": "<asker>"}`, to the group: the question is on the asked person's screen.
  The asker shows that it waits for an answer, for a minute at most; without a `screen-asked`
  or `screen-reply` within 5 s, that the question didn't arrive.
- `draw`, to the sharer's peer id: `{"p": [x, y, …], "start": bool}`, points as fractions
  (0–1) of the shared picture, batched every 50 ms; `start` begins a stroke. Both sides show
  strokes for 2 s, then fade them over 1 s.
- `draw-off`, to the drawer: `{"why": "permission"|"update"|"unsupported"}`, once a call: the
  sharer can't show drawings (the Android app isn't allowed to display over other apps or is
  older than 1.4; `unsupported`: the screen is shared from a computer or an iPhone).

## Push (Firebase Cloud Messaging, APNs)

Sent with the FCM HTTP v1 API (OAuth 2 token from the service-account key, RS256 JWT), to
tokens of the server's own Firebase project (the Android app sets up Firebase with the IDs in
`GET config`).
Data-only messages, `android.priority = "high"`; `incoming` pushes have a `ttl`: what is left
of the ring when the push goes out, in whole seconds rounded up (`"45s"` when it goes at once).
Pushes go out one at a time; one still waiting when its ring is over isn't sent. A device whose
`incoming` push still waits when the call stops ringing for it (cancelled, declined or
answered meanwhile) gets neither that push nor the `cancelled` one: one account's burst of
calls would otherwise hold up everyone's ringing. That `cancelled` push may be a missed call's
(as it is when the caller gives up), so the phone then shows no missed call; the call is in the
history. A Ring louder push still waiting then goes too, but the `cancelled` push follows a
first one that went.
All values are strings:

```json
{"type": "incoming", "id": "…", "caller": "alice", "name": "Alice Liddell", "avatar": "1765615200123", "video": "1", "server": "https://host:8443"}
{"type": "cancelled", "id": "…", "server": "https://host:8443"}
{"type": "cancelled", "id": "…", "missed": "1", "caller": "alice", "name": "Alice Liddell", "avatar": "1765615200123", "video": "1", "server": "https://host:8443"}
```

FCM reserves the data keys `from`, `message_type`, `notification` and any key starting with
`google` or `gcm` (it rejects the whole message), hence `caller`.

`server`, in every push, is the base URL of that device's own `POST push` request (stored with
the token): the app ignores pushes whose `server` isn't the server it registered with, and a
caller may reach the server under another address than the callee.

`cancelled` is sent to the devices still ringing for a call so they stop: the callee's when the
call is cancelled, missed (45 s without an answer), declined on another device or answered
elsewhere; someone added's when they don't answer in time, decline or answer on another device,
or the call ends while they still ring. When the person missed the call (the caller cancelled
it or it rang out, or for someone added, it rang out or ended first), it also carries
`"missed": "1"` and who called, as `incoming` does (`caller`, `name`, `avatar`, `video`; for
someone added, `caller` is who added them), so the app can show a missed-call notification.
Declined or answered on another device: no `missed`. Tokens that FCM reports as
`UNREGISTERED` or `SENDER_ID_MISMATCH` are dropped.

iOS tokens get the same data as an Apple VoIP push (PushKit): HTTP/2 `POST /3/device/<token>` to
`api.push.apple.com` (`api.sandbox.push.apple.com` for `ios-sandbox`), `apns-push-type: voip`,
`apns-topic` from the settings, `apns-priority: 10`, `apns-expiration` the end of the ring for
`incoming` (as the `ttl` above; 0, now or never, for `cancelled`), authorised with an ES256 provider token (`kid` the key id,
`iss` the team id, renewed every 40 minutes). The body is the data object itself. Tokens Apple
answers with 410, `BadDeviceToken` or `DeviceTokenNotForTopic` are dropped.

## Web app

`/calls/` (`web/calls.html`): sign in or register, contacts, video and voice call buttons,
the incoming-call screen, the in-call screen (joins `group` with `token` through
`protocol.js`), and history (Recent; people there who aren't contacts can be added from it). It deep-links `/calls/#accept=<id>` (accept the call and join it),
`#decline=<id>` and `#call=<username>&video=0|1` (call someone: "Call back" on the apps'
missed-call notifications), on load and on `hashchange` (the app may open the link in a page
that already shows `/calls/`), only in the apps (`window.TwogetherNative`): only their
notifications make these links, and the apps let none through from elsewhere (twogether://
links keep only an invite's `#u=…`; an https intent needs the app's own secret), since any site
could otherwise make the page call someone, or answer, with the camera on. Under the call, the
page names anyone in the call's group the server doesn't count in the call ("… is listening
in"), which only a call's tokens could let in.

**Server updates**: the apps keep the page open for days. It has the commit it came with from
`/version.js` (`window.COMMIT`, public like the pages themselves; build.rs), and compares it with
`commit` in `GET me` each time its event socket connects, so also after the restart that an update
brings. If they differ it starts again: once for each commit, and not during a call, under an open
dialog, while typing or outside the home screen; then when the app is next left or opened. Settings
shows the page's commit after the app's version.

Both pages come with one Content-Security-Policy of their own: scripts only from the server
and no `eval`, connections only to it (`connect-src 'self' ws://<host> wss://<host>`, the host as
in the server's own address: not every web view takes `'self'` for WebSockets), `base-uri 'none'`,
`form-action 'self'`, `object-src 'none'` and `frame-ancestors 'none'` (no site may frame them),
with `Cross-Origin-Opener-Policy: same-origin`. Their files' own addresses, `/calls.html` and
`/admin/index.html`, redirect (308) to `/calls/` and `/admin/`, query included.

**Sharing the screen** (view only; desktop browsers through `getDisplayMedia`, the Android and
iOS apps through the bridge below; phone browsers can't): a second up stream labelled
`screenshare`. Everyone requests `{"": [kinds], "screenshare": ["video"]}`, so a shared screen
also reaches voice calls; it shows as large as it gets, the people in a row under it.
The label matters to the server: for a `screenshare` stream it asks the sharer for a bitrate
from the viewers' packet loss only, not from their browsers' receive estimates, which follow
what they receive and would hold a screen that was still a moment ago to 200 kbit/s (galene
0.2.1).

Galène user messages in the call's group (`userMessage(kind, dest, value)`), besides `camera`:

- `status`, to everyone, `{"weak": bool, "battery": percent | null}`: the sender's own link to
  the server is weak (a round trip over 400 ms or over 5 % loss of what it sends, twice in a row
  at 2 s apart; fine again after three good looks), and its battery is at 15 % or less and not
  charging. Sent when either changes and to anyone who joins; everyone shows them under the
  name ("Alice's connection is weak", "Your battery is low (12%)"), and a low battery once as a
  notice.

**Call waiting**: an `incoming` call during a call shows as a bar on the call screen, with a
quiet beep, **Decline** and **End this call and answer** (the server rings someone in an
answered call; see Model).

### Invite links

`/invite/<username>` is the link to send: chat apps make https links tappable (not
`twogether://` ones). It redirects (302) an Android browser to
`intent://<host>/calls/?u=<username>#Intent;scheme=twogether;package=you.me.twogether;S.browser_fallback_url=<the web page>;end`,
which opens the Google Play app and no other (any app can claim `twogether://`, and the link may
carry an invite or sign-in code; builds from Android Studio, `app.twogether`, get the web page),
or the web page if it isn't installed; anything else, including in-app
web views and plain-http servers, goes to `/calls/#u=<username>`. The page also takes `?u=`.

An account made without a password (the back office makes them that way) can't
sign in until its owner chooses one: its invite link carries a one-time code,
`/invite/<username>?code=<code>`, passed on as `&code=<code>` (in `#u=…` or `?u=…`), and the page
then asks for a new password and sends `POST claim`.

A sign-in link, `/invite/<username>?signin=<code>` (passed on as `&signin=<code>`), signs an
account with a password in without it: the page sends `POST sign-in` at once and shows the sign-in
form only if that fails (from 1.9.7 to 1.9.14 it waited for a tap on Sign in). Only an Android
phone's browser waits for the tap, so the person can open the app instead: the code works once.
Two things to know: only an administrator can make such a link, but whoever opens one while signed
out is then in that account; and a link checker that runs the page's script uses the code up. A
device that is already signed in ignores the link and says so.

`/calls/#u=<username>` fills in the username on the sign-in form (unless someone is signed in
on that device) and is then removed from the address; being a fragment, it never reaches the
server or its logs. In an Android phone's browser the form also offers "Open in the 2gether
app", `intent://<host>/calls/?u=<username>#Intent;scheme=twogether;package=you.me.twogether;S.browser_fallback_url=<the app's Play page>;end`
(with the invite's `&code=` or the link's `&signin=`), which opens the Google Play app and no
other, as the redirect above does, or its Play page if it isn't installed; not on iPhones and
iPads, which have no app (until 1.9.7, `twogether://<host>/calls/#u=<username>`, there too).
The app opens it as `https://<host>/calls/?u=<username>`, asking first if it uses another server
(until 1.9.14, also if it had none yet). Since 1.9.13 the app's field for the server's address takes any of these links
too, also inside a message pasted whole: it uses the link's server and opens
`/calls/#u=<username>` with its code there. The back office gives an account's invite link. Links never carry a password.

## App bridge (Android, iOS)

The WebView exposes `window.TwogetherNative` when running in an app. Versions below are the Android
app's; "Android" alone means iOS has no such function, and the page hides what needs it. On iOS
(1.9.10) each function posts a message to the app (`webkit.messageHandlers.twogether`) and returns at
once, so there `unregisterPush` doesn't wait for `DELETE push` (`POST logout` drops the session's
tokens anyway); what has an answer (`appVersion`, `onScreen`, `ring`) the bridge script answers itself.
The Android app (1.9.16+) takes a page for 2gether's, and keeps its address, if it has the function
`signedIn`, so that name never changes:

- `TwogetherNative.appVersion()` (1.9.2+): the app's version and build, `"1.9.2 (12)"`, which
  Settings shows at the bottom, before small links to the website and the privacy policy.
- `TwogetherNative.registerPush(server, session)`: called by the web app after sign-in, with
  `server` = `location.origin`. The app keeps `server` and `session` (private storage), sets up
  Firebase with the server's IDs from `GET config` (Android; saved for later starts, also those
  a push starts; a different project takes over at the next start, and a server that can't be
  reached keeps the IDs saved last), gets its FCM token, and calls `POST push` itself; it
  repeats this when FCM rotates the token. Before it gives its token to a server other than the
  one that had it last (and once after an update from 1.9.7 or older), the Android app deletes
  its FCM token and gets a new one: a server given the phone's token could register it with an
  account of its own on another server, where a token goes to the account that registered it last.
- `TwogetherNative.unregisterPush()`: on sign-out, before `POST logout`; it returns once the app's
  `DELETE push` is done. It acts only on the page of the server the phone rings for,
  and sends `DELETE push` only to the server that was given that token, else nothing (`POST
  logout` still drops the session's tokens).
- `TwogetherNative.signedOut()`: after the user signs out (the Sign out button, once `POST logout`
  is done; not when a session expires). The app shows its server picker, which otherwise appears
  only on first start: back from the first page leaves the app, and an unreachable server gets a
  retry screen.
- `TwogetherNative.callState(state, video)`: `"incall"` or `"idle"`, and whether the call is a
  video call, so the app can hold the screen on, use the proximity sensor for voice calls, and
  keep the foreground service up.
- `TwogetherNative.sayCaller(id, name, from)` (1.9.9+): after `ring(id)`, for the call it
  rings for: the phone's text-to-speech says who is calling, if the user switched that on; `name`
  is `""` if the caller chose none. `saysCaller()` and `setSayCaller(on)` (Android) read and set the
  switch. The account has it (`say` in `PUT settings`), and the phone keeps it too: it also counts for
  calls that ring while the app is closed. Settings shows the switch only if the app has these. On iOS `sayCaller` is what makes the phone ring (see
  `ring`), with this name on the call screen; saying it is iOS's own setting (Announce Calls).
- `TwogetherNative.ringFlash()` and `setRingFlash(on)` (Android, 1.9.10+): whether the camera light
  blinks while the phone rings: `"on"`, `"off"`, or `""` on a phone without a light (Settings then
  shows no switch). The account has it (`flash`) and the phone keeps it, as `saysCaller()`.
- `TwogetherNative.setNight(from, to)` (Android, since 1.9.15): the night chosen in Settings, in hours of the
  phone's clock, at each start of the page and when it changes. The camera light doesn't blink then.
- `TwogetherNative.setLanguage(lang)`: `"system"`, `"en"` or `"fa"`, the choice in Settings →
  Language (stored as `twogether-lang`; the web app follows the device's language until then,
  ts/i18n.ts), so the app's own screens and notifications follow it (Android 13 and later).
- `TwogetherNative.setSimple(on)` (Android, 1.9.13+): simple mode, at each start of the page and when
  it changes. The app's incoming-call screen, also over the lock screen, then has one wide **Answer**
  button beside Decline, instead of a round Accept. On iOS that screen is CallKit's.
- `TwogetherNative.setTheme(theme)`: `"system"`, `"light"` or `"dark"`, the choice in Settings,
  so the app's own screens follow it (Android 12 and later).
- `TwogetherNative.audioRoutes()`: in a call, once the microphone is on. The app answers, and
  again whenever the choice or the connected devices change, by calling the page's
  `nativeAudio({"routes": [{"id", "type", "name"}], "current": id})`; `type` is `earpiece`,
  `speaker`, `wired` or `bluetooth`, `name` a Bluetooth device's name. The first request in a
  call picks the default, as WhatsApp does: a headset if connected, else the earpiece for a
  voice call and the speaker for a video call. While the user's camera is off, the page shows a
  speaker button where Flip would be, which with three or more routes opens a choice; while it's
  on, the choice is in the ⋮ menu.
- `TwogetherNative.setAudioRoute(id)`: one of those routes.
- `TwogetherNative.startScreenShare()`: the app asks Android or iOS to capture the
  screen (it asks the user every time), then posts the page a message `"twogether-screen"`
  with a `MessagePort`, over which it sends each changed frame as a base64 JPEG (at most 10 a
  second, 1280 px at most, the phone's current orientation) and `"end"` when the user stops it
  from the phone's own controls or the call's notification (Android, **Stop sharing**). The page draws
  them on a canvas and sends its `captureStream()`. On iOS a ReplayKit broadcast extension captures
  the screen, always all of it, and passes the frames to the app through their App Group; an app
  signed without that group has none of the three functions for sharing.
  Android 14+ is asked for the whole screen only (no "a single app" choice): the page calls this
  when someone asked to see the screen.
- `TwogetherNative.startScreenShareWithChoice()` (Android, 1.9.7+): as `startScreenShare()`, with
  Android's every choice (a single app too); the page calls it for sharing on one's own, and
  `startScreenShare()` when the app has no such method.
- `TwogetherNative.stopScreenShare()`.
- `TwogetherNative.setSharingPip(on)` (1.9.2+): before each share, whether the call goes to
  picture-in-picture while the screen is shared (the page's dialog: off unless chosen, as the small
  window would be in the shared screen too). Without it, the app keeps going to picture-in-picture.
- `TwogetherNative.canDrawOnScreen()`, `allowDrawOnScreen()` and `drawOnScreen(points, start)`
  (Android, 1.4+): whether others' drawing can show over every app (Android's "Display over
  other apps"), that switch in Android's settings, and a `draw` batch (`points` a JSON array of
  x, y fractions of the whole screen); `drawOnScreen` returns false without the permission. On iOS
  no app can draw over others, so the page answers a `draw` with `draw-off` `unsupported`.
- `TwogetherNative.onScreen()` (1.6+): whether the app is on screen. While it isn't,
  the page doesn't ring for an incoming call (it would at the media volume, even on silent): the
  phone rings, from the push. When the app comes to the front during the ringing, it stops that
  and calls the page's `appShown()`, which rings again as below.
- `TwogetherNative.cameraFree()` (Android, 1.9.18+): whether no app uses a camera. Android gives the
  camera to the app that opens it last and tells the page nothing. Back on the screen, the page opens its
  own again; in the small window (`html.pip`) only once this says so, as the other app may still need it.
- Android's back button (1.9.3+): the app first calls the page's `closeTopDialog()`, which closes the
  dialog opened last as its ✕ does and returns true; with none open (false, or a page without it),
  back never leaves a call (only its red button hangs up), and otherwise goes back a page or out
  of the app.
- `TwogetherNative.ring(id)` and `stopRinging()` (1.8+): the page shows an incoming call
  and the app rings for it, as the push does from the background (the ringtone at the ring volume,
  silent on silent, vibrating unless silent, nothing on Do Not Disturb), without a notification;
  `ring` returns the ringer report (see Ring status), which the page posts. A Ring louder push
  while the page shows the call makes the app ring louder there. Without it (browsers, older
  apps) the page plays its own tone, at the media volume, and reports `open` if the page is seen.
  On iOS CallKit rings, once `sayCaller` follows: the phone's own ringtone, silent on silent and in a
  Focus. Apps can't tell either, nor the ring volume, so `ring` returns `open`.
- `TwogetherNative.incomingOver(id)` (1.9.8+): the page no longer shows the call `id` (answered,
  declined or over): the app stops ringing for it, and doesn't start for a push that comes late.
- `navigator.vibrate(ms)`: WebKit has none, so the iOS app adds one, with iOS's own single buzz.
- Volume keys (Android, 1.8+): in a call, the call's volume. Android sets the call volume in call
  mode, which the WebView turns on with the microphone, but the WebView plays a call as media when
  the microphone wasn't open as its sound started, and switches to media after a microphone or
  camera change ([crbug.com/40275979](https://issues.chromium.org/issues/40275979)); so the app
  sets the media volume while media plays and the call volume otherwise. In picture-in-picture
  and over the lock screen Android handles the keys (the call volume). On the calls page outside
  a call they set the ring volume; while it rings louder, the first press stops that ring (also on
  the incoming-call screen, and since 1.9.12 over any app), since Android would set the media volume.
- `TwogetherNative.watchBattery()` (iOS only; WebKit has no `navigator.getBattery`): during the
  call the app calls the page's `nativeBattery({level, charging})` now and on every change.

Incoming push → a full-screen call notification (CallStyle) with a ringtone. **Accept** opens
`<server>/calls/#accept=<id>` in the app; **Decline** calls `POST calls/<id>/decline` with the
stored session, without opening the app. A `cancelled` push with `missed` shows "Missed voice
call" (or video) from the caller, with their picture, whose **Call back** opens `<server>/calls/#call=<caller>&video=…`
(not while the calls page is on screen: it shows missed calls itself). iOS does the same with a
local notification. During a call an `incoming` push doesn't ring (the call's page shows it as
call waiting); iOS reports and ends it at once, as it must.

On iOS the push rings with CallKit (the system's call screen, also on the lock screen; the name,
with the username next to a chosen name, but no picture). **Accept** opens the same page once the
app is on screen (after unlocking); **Decline**, or the 45 s timeout, as on Android. Once it rings,
the app posts `{"ringer": "sound"}` (without a volume, which iOS doesn't tell) to `calls/<id>/ringer`.
With the calls page on screen CallKit rings too, once for the push and the page together; answering
or declining in one place ends the ringing in the other. CallKit's call ends as the page takes the
call. iOS requires every VoIP push to report a call, so a `cancelled` push, or an `incoming` one the
page has already answered or declined, reports one and ends it at once.
