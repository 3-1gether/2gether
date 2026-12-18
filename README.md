# 2gether

One-to-one video and voice calls. The server, `twogether` (the program and the Rust crate),
is a videoconference server written in Rust that is a drop-in replacement for
[Galène](https://galene.org): same WebSocket protocol, same `groups/*.json` and
`data/` files, same command-line flags, HTTP routes, admin API and recordings. Galène's
own web client (with `-static`), `galenectl`, and WHIP tools such as OBS work with it
unchanged. Its own web UI is the calls app (`/calls/`, where `/` leads), the back office
for administrators (`/admin/`) and the apps' privacy policy (`/privacy.html`); there are also
Android and iOS apps in `android/` and `ios/`.

**Running a server for your family and friends:** [docs/server-setup.md](docs/server-setup.md)
(Docker Compose, Raspberry Pi, Kubernetes; ports, HTTPS, the first administrator, ringing).

## Run

```sh
cargo build --release
./target/release/twogether -insecure -http :8443        # http, for trying it out
./target/release/twogether                              # https on :8443 (data/cert.pem, else self-signed)
```

Then open `http://localhost:8443/`. A group is a file `groups/<name>.json`, exactly as for
Galène (meetings in a group need Galène's web client, `-static <galene>/static`), e.g.

```json
{
    "public": true,
    "users": {"admin": {"password": "secret", "permissions": "op"}},
    "wildcard-user": {"password": {"type": "wildcard"}, "permissions": "present"}
}
```

Flags (Galène's): `-http`, `-insecure`, `-data`, `-groups`, `-recordings`, `-static`
(serve another web client, e.g. Galène's `static/`), `-udp-range port` (one shared UDP
port) or `-udp-range lo-hi` (a port per connection), `-turn` (built-in TURN server,
`auto` by default, `""` to disable), `-relay-only`, `-mdns`. `TWOGETHER_DEBUG=1` logs every
signalling message.

One-to-one video and voice calls (accounts, contacts, ringing, push to the Android and iOS apps) are
at `/calls/`; see [docs/calls-api.md](docs/calls-api.md).

### Ringing closed apps

Calls ring in open apps with nothing more. To ring phones whose app is closed or locked, the
server needs its own push credentials, set up once:

- **Android** (Firebase Cloud Messaging, free): in the
  [Firebase console](https://console.firebase.google.com/), create a project and add an Android
  app with package `app.twogether` (the server's APK); for the Google Play app, add a second
  one with package `you.me.twogether` and download the file again (it then has both).
  1. Download its `google-services.json` into the data directory, as `data/google-services.json`.
     It holds only public IDs: the server gives them to the app (`GET config`), which sets up
     Firebase with them, so the same APK rings for every server, each through its own project.
  2. In Project settings → Service accounts, generate a private key and save it as
     `data/fcm-service-account.json`, readable by the server's user only: it's the secret that
     lets the server send pushes, and never goes into the app. Then, in `data/calls.json`:
     `{"fcm": "fcm-service-account.json"}`.
- **iOS** (Apple Push Notifications): see [ios/README.md](ios/README.md), Server.

The server re-reads these files when they change; no restart needed. The Android app is in
[android/](android/README.md); a server can also offer it to its phones (docs/calls-api.md,
Android app updates).

`galenectl` (in `crates/galenectl`) manages groups, users and tokens through the admin
API, as Galène's does: `cargo run -p galenectl -- -help`.

## Layout

| Path | What |
|---|---|
| `src/` | The `twogether` binary: Galène plus one-to-one calls (`src/calls/`) and the built-in web UI (`web/`), through `galene::App` |
| `crates/galene` | The Galène server as a library: WebSocket clients, groups, media forwarding (webrtc-rs), HTTP routes, admin API, WHIP, recorder, single-port UDP mux |
| `crates/config` | Group/user/config files, passwords, stateful and JWT tokens |
| `crates/ice` | ICE server configuration and the built-in TURN server |
| `crates/rtputil` | Codec parsing, packet map, jitter/rate estimators (Galène's RTP helpers) |
| `crates/diskwriter` | WebM/Matroska recording |
| `crates/galenectl` | The command-line administration tool |
| `web/` | The web UI, built into the binary: the calls app and the back office (`web/admin/`) |
| `android/` | The Android app (a WebView shell with call support) |
| `ios/` | The iOS app, the same for iPhone (WKWebView, CallKit); source only, see `ios/README.md` |
| `tests/` | Browser end-to-end tests (headless Chromium over CDP); `tests/meeting-ui/` is the old meeting page, kept as a fixture for the media tests |

## Differences from Galène

- A `requestStream` for a stream that was just replaced is ignored; Galène drops the
  client, which happens with its own web client when a third person joins.
- In single-port mode, network interfaces are read at startup.
- JSON keys come out in a different order (same content).
