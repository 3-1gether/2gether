# 2gether

Private video and voice calls with your own people, one-to-one or with up to six. The server,
`twogether` (the program and the Rust crate), carries the calls with
[galene](https://github.com/3-1gether/galene), a Rust port of the videoconference server
[Galène](https://galene.org). Its web UI is the calls app (`/calls/`, where `/` leads), the back
office for administrators (`/admin/`) and the apps' privacy policy (`/privacy.html`); there are
also Android and iOS apps in `android/` and `ios/`.

It is not a Galène server: it is built without Galène's meeting pages, admin API (`galenectl`),
WHIP (OBS) and recording, which 2gether doesn't use. For those, run
[galene](https://github.com/3-1gether/galene) itself.

**Running a server for your family and friends:** [docs/server-setup.md](docs/server-setup.md)
(Docker Compose, Raspberry Pi, Kubernetes; ports, HTTPS, the first administrator, ringing).

**What changed in each version:** [CHANGELOG.md](CHANGELOG.md)

**Website:** [3-1gether.github.io/2gether](https://3-1gether.github.io/2gether/), with the
[privacy policy](https://3-1gether.github.io/2gether/privacy.html). Questions and problems:
[Issues](https://github.com/3-1gether/2gether/issues).

## Run

```sh
npm ci --ignore-scripts                                 # the pages' TypeScript compiler (Node.js); once, and when package-lock.json changes
cargo build --release                                   # the pages and the server
./target/release/twogether -insecure -http :8443        # http, for trying it out in a browser
./target/release/twogether                              # https on :8443 (data/cert.pem, else self-signed: browsers only)
```

Then open `http://localhost:8443/`. The first administrator is made as in
[docs/server-setup.md](docs/server-setup.md); everyone else gets an account from the back office.

`make` lists the commands for working on it: tests, checks, and the Raspberry Pi and Android builds.

Flags (Galène's): `-http`, `-insecure`, `-data`, `-groups`, `-static` (another directory for the
web pages, such as `web/` while working on them), `-udp-range port` (one shared UDP port) or
`-udp-range lo-hi` (a port per connection), `-turn` (built-in TURN server, `auto` by default, `""`
to disable), `-relay-only`. `GALENE_DEBUG=1` logs every signalling message.

The API of the calls (accounts, contacts, ringing, push to the Android and iOS apps) is in
[docs/calls-api.md](docs/calls-api.md).

### Ringing closed apps

Calls ring in open apps with nothing more. To ring phones whose app is closed or locked, the
server needs its own push credentials, set up once:

- **Android** (Firebase Cloud Messaging, free): in the
  [Firebase console](https://console.firebase.google.com/), create a project and add an Android
  app with package `you.me.twogether` (the Google Play app); for builds from Android Studio,
  add a second one with package `app.twogether` and download the file again (it then has both).
  1. Download its `google-services.json` into the data directory, as `data/google-services.json`.
     It holds only public IDs: the server gives them to the app (`GET config`), which sets up
     Firebase with them, so the same app rings for every server, each through its own project.
  2. In Project settings → Service accounts, generate a private key and save it as
     `data/fcm-service-account.json`, readable by the server's user only: it's the secret that
     lets the server send pushes, and never goes into the app. Then, in `data/calls.json`:
     `{"fcm": "fcm-service-account.json"}`.
- **iOS** (Apple Push Notifications): see [ios/README.md](ios/README.md), Server.

The server re-reads these files when they change; no restart needed. The Android app will come from
Google Play; its source is in [android/](android/README.md).

## What a call costs the server

The server passes sound and video on without converting them, so a call needs little of it. With
nobody in a call it uses about 10 MiB of memory and no measurable CPU. Each call adds roughly:

| Call | CPU, laptop (measured) | CPU, Raspberry Pi 4 (estimate) | Memory | Network, in / out |
|---|---|---|---|---|
| Voice, two people | 0.7 % | 5 % | 2 MiB | 0.1 / 0.1 Mbit/s |
| Video, two people | 2.5 % | 20 % | 4 MiB | 2.2 / 2.2 Mbit/s |
| Video, two people, both through the relay | 9 % | 70 % | 5 MiB | 2.2 / 2.2 Mbit/s |
| Video, six people | 21 % | 170 % | 20 MiB | 6 / 32 Mbit/s |

100 % is one core; a Raspberry Pi 4 has four. The first call takes about 5 MiB more. At home, the
connection's upload is usually the limit before the CPU: 20 Mbit/s carries about nine video calls
between two people.

Measured with an Intel i7-1270P and Chromium sending a busy 720p picture at 30 frames a second;
real calls often send less. CPU and memory are from 2026-12-23, when a camera in a call of two
still sent 1.8 Mbit/s; the network is from 2026-12-24, with today's limit of 1 Mbit/s a camera.
The Raspberry Pi column is not measured: it is the laptop's CPU times eight, from
Geekbench 6 scores (the Pi's, and those of the laptop's sister model i7-1280P), and can be off by
a factor of two. An older, detailed comparison with Galène is in
[docs/performance.md](docs/performance.md).

## Layout

The media server is a separate library, [3-1gether/galene](https://github.com/3-1gether/galene), on
crates.io as `galene` and its parts; Galène's ported tests live and run there, and so does the list of
[where it differs from Galène](https://github.com/3-1gether/galene/blob/main/docs/differences-from-galene.md).

| Path | What |
|---|---|
| `src/` | The `twogether` binary: galene plus the calls (`src/calls/`) and the built-in web UI (`web/`), through `galene::App` |
| `web/` | The web UI, built into the binary: the calls app and the back office (`web/admin/`) |
| `ts/` | Its scripts, in TypeScript: every build of the server compiles them into `web/` (`make pages` only them, `make types` checks them) |
| `android/` | The Android app (a WebView shell with call support) |
| `ios/` | The iOS app, the same for iPhone (WKWebView, CallKit); source only, see `ios/README.md` |
| `deploy/` | Files for running a server: Docker Compose, Caddy, Kubernetes, systemd; and the Raspberry Pi build's linker |
| `docs/` | Setting up a server, the calls' API, performance; and the website, which GitHub Pages serves from here (German and Persian made by `tools/translate.py`) |
| `tests/` | End-to-end tests: the web pages (headless Chromium over CDP), and the Android app with someone calling it |

## License

MIT: [LICENSE](LICENSE). Parts by others in the web pages (Galène's client library, the Lucide icons) keep
their own notices, in [web/THIRD-PARTY.md](web/THIRD-PARTY.md).
