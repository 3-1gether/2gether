# Setting up a 2gether server

The 2gether app has no central server. Calls go through a server that you, or someone you trust,
run for your family and friends. The app asks for that server's address the first time it opens.
This guide sets one up.

1. [What you need](#what-you-need), and [which ports to open or forward](#ports)
2. Install it, one of:
   [Docker Compose](#docker-compose) ·
   [At home, without a fixed address](#at-home-without-a-fixed-address) ·
   [Without Docker](#without-docker-linux-raspberry-pi) ·
   [Kubernetes](#kubernetes) ·
   ([not Cloudflare Workers](#cloudflare-workers-and-other-serverless-platforms))
3. [The first administrator](#the-first-administrator)
4. [Adding people](#adding-people)
5. [Ringing closed apps](#ringing-closed-apps) (Firebase, recommended)
6. [Updating and backups](#updating-and-backups)

## What you need

- **A machine that stays on**, with Linux: a small cloud server, or a computer or Raspberry Pi at
  home (a Raspberry Pi 4 runs one for a family).
- **A name for it** (DNS), such as `calls.example.com`, so that it gets a trusted HTTPS
  certificate: the apps connect only to a server whose certificate the phone trusts (from
  Let's Encrypt, for example), never to a self-signed one. At home, where the address can
  change, a dynamic DNS service gives you a name that follows it, or
  [this setup](#at-home-without-a-fixed-address) keeps your own name on it.
- **Open ports**, and at home a router that forwards them: [below](#ports).

## Ports

Open these in the machine's firewall. At home, also forward each of them in the router, to the
same port on the machine:

| Port | Protocol | For | Without it |
|---|---|---|---|
| 443 | TCP | the apps, the web pages and the back office, with Caddy or nginx in front | nobody can connect |
| 80 | TCP | getting and renewing the Let's Encrypt certificate (Caddy, certbot) | the certificate can fail to renew; the apps then refuse the server |
| 8443 | TCP | instead of 443, if the server does HTTPS itself | nobody can connect |
| 1194 | UDP | the relay, for phones that no direct connection reaches | some calls have no picture or sound |
| 1194 | **TCP** | the same relay, for networks that let no UDP through | calls from those networks have no picture or sound |

**Forward 1194 for both UDP and TCP**, with two rules if your router makes one per protocol. With
TCP missing, most calls work, but from some networks a call rings, is answered, and then nothing
is seen or heard.

**Behind a home router** (or in a cloud that gives the machine only a private address), the relay
must also announce the public address: start the server with `-turn <public address>:1194`, where
the address is the public IP or your DNS name (looked up when the server starts, so restart it
when the address changes). Without it the server has no relay there: its log says
`TURN: no public addresses`, and port 1194 stays closed.

Not to forward:

- **Other UDP ports.** Sound and video try ports of the server's own choosing first, for a direct
  connection. The server opens those from the inside; where that fails, calls use the relay.
- **8444**, plain http for the Caddy or nginx beside the server. Keep it closed to the internet.
  On Kubernetes it listens on the node's address, so close it in the node's firewall.

The server itself must reach the internet on TCP 443, to ring closed apps (Google, Apple).

To check TCP 1194, run this on another network, such as a phone's mobile data. It should say that
the port is open. (UDP can't be checked this way: the relay doesn't answer what `nc` sends.)

```sh
nc -vz calls.example.com 1194
```

## Docker Compose

The easiest way, on a Linux machine with Docker. [Caddy](https://caddyserver.com/) in front gets
and renews the HTTPS certificate. The server's image, `ghcr.io/3-1gether/2gether`, isn't published
yet: build it first (on a Raspberry Pi, with a 64-bit system; it takes a while there), and write
`image: twogether` in `docker-compose.yml`, which you download below:

```sh
docker build -t twogether https://github.com/3-1gether/2gether.git
```

```sh
mkdir 2gether && cd 2gether
curl -O https://raw.githubusercontent.com/3-1gether/2gether/main/deploy/docker-compose.yml
curl -O https://raw.githubusercontent.com/3-1gether/2gether/main/deploy/Caddyfile
mkdir data groups
echo '{"writableGroups": true, "proxyURL": "https://calls.example.com/"}' > data/config.json
sudo chown -R 10001:10001 data groups     # the server's user in the image
```

Then put your DNS name in place of `calls.example.com` in `Caddyfile` and `data/config.json`
(`proxyURL` tells the server its public address; `writableGroups` lets the back office add
accounts). Behind a home router, add `"-turn", "<public address>:1194"` to `command` in
`docker-compose.yml`, and forward the [ports](#ports) in the router: 443 and 80 (TCP), and 1194
(UDP and TCP). Start it:

```sh
docker compose up -d
docker compose logs twogether | grep administrator    # the first administrator's link, below
```

The containers use the host's network (`network_mode: host`): calls need UDP ports that Docker's
port mapping can't announce to phones. So there is no `ports:` list to fill in: the server opens
its ports, 1194 for UDP and TCP among them, on the machine itself. Use a Linux machine: this setup
isn't made for Docker Desktop on macOS or Windows, which runs containers in a virtual machine (the
next one works there).

## At home, without a fixed address

Most home connections get a new public address now and then. This setup follows it by itself, with
your own domain and no other service in the calls' path: the files are in
[deploy/dynamic-ip](../deploy/dynamic-ip). It also runs on Docker Desktop, as all sound and video
goes through the relay on port 1194, the only one it needs besides 443.

```
phone ── 443 TCP ────────▶ router ──▶ Caddy ──▶ 2gether
      ── 1194 UDP or TCP ▶ router ──▶ 2gether's relay
Cloudflare DNS: calls.example.com ◀── dns.py: this home's address, checked every minute
```

- `dns.py` puts the new address in the name's DNS record at Cloudflare when it changes.
- `start.sh` starts the server with the relay at that address, and again when the name moves.
- Caddy gets its certificate over port 443, so port 80 stays closed.

It needs:

- **A public IPv4 address of your own**, even if it changes. The address the router shows for its
  internet connection must be the one that `curl -4 https://1.1.1.1/cdn-cgi/trace` prints after
  `ip=`. If they differ, your provider shares one address among customers (CGNAT), and no port can
  be forwarded.
- **A domain whose DNS is at Cloudflare** (free). For another DNS provider, replace the `dns`
  service with its own updater; the rest stays.
- **A router that lets devices at home reach the home's own public address** (NAT loopback; most
  do). Without it, calls work from everywhere but your own Wi-Fi.

1. In Cloudflare, under DNS, add an **A** record for `calls` with your address of now, as
   **"DNS only"** (grey cloud). Calls can't go through Cloudflare's proxy, and some networks block
   the proxy's addresses.
2. [Create an API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
   with one permission, **Zone → DNS → Edit**, for this zone only. The zone's ID is on the domain's
   Overview page.
3. In the router, forward to this machine: TCP 443, and UDP and TCP 1194 ([ports](#ports)). Give the
   machine a fixed address in the home network.
4. Build the image and fill in `.env`. It holds the token: keep it out of git.

   ```sh
   git clone https://github.com/3-1gether/2gether.git && cd 2gether
   docker build -t twogether .
   cd deploy/dynamic-ip
   ```

   ```sh
   # .env
   SERVER_NAME=calls.example.com
   CF_DNS_TOKEN=<the token>
   CF_ZONE_ID=<the zone's ID>
   # Only if port 443 is taken on this machine: forward the router's 443 to this port instead.
   #HTTPS_PORT=18443
   ```

5. Start it. The log ends with `Relay test successful` when the relay can be reached.

   ```sh
   docker compose up -d
   docker compose logs dns twogether
   ```

When the address changes, calls going on end, and the server is back in two or three minutes: up to
a minute until `dns.py` sees it, and another until the old DNS answer runs out. Anyone who knows the
name can look up your home's address. The machine must stay at home: on another network, no port
leads to it.


## Without Docker (Linux, Raspberry Pi)

Build the server with [Rust](https://rustup.rs/) and [Node.js](https://nodejs.org/), which compiles
the web pages and isn't needed to run the server (on a Raspberry Pi 4 the first build takes a while),
and install it with its own user:

```sh
git clone https://github.com/3-1gether/2gether.git && cd 2gether
npm ci --ignore-scripts
cargo build --release -p twogether
sudo install target/release/twogether /usr/local/bin/
sudo useradd --system --user-group --home-dir /var/lib/twogether twogether
sudo install -d -o twogether -g twogether /var/lib/twogether /var/lib/twogether/data /var/lib/twogether/groups
sudo install -m 644 deploy/twogether.service /etc/systemd/system/
sudo systemctl enable --now twogether
journalctl -u twogether | grep administrator         # the first administrator's link, below
```

HTTPS, one of:

- **The server itself**, on port 8443 (as in `deploy/twogether.service`): it uses
  `data/cert.pem` and `data/key.pem` (for example from [certbot](https://certbot.eff.org/)), and
  reloads them when they change. Without them it makes a self-signed certificate, for trying it
  out in a browser (which warns about it): the apps refuse it.
- **nginx or Caddy in front**, with your other websites: start the server with
  `-insecure -http 127.0.0.1:8444`, proxy your name to it (WebSockets included), and set
  `"proxyURL": "https://calls.example.com/"` in `data/config.json`. With nginx:

  ```nginx
  location / {
      proxy_pass http://127.0.0.1:8444;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection "upgrade";
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_read_timeout 1h;

      # Smaller pages: see below. The map goes above the server { … } block.
      gzip on;
      gzip_vary on;
      gzip_types text/css text/javascript application/json image/svg+xml;
      proxy_set_header If-None-Match $page_tag;
  }
  ```

  ```nginx
  map $http_if_none_match $page_tag {
      default                $http_if_none_match;
      "~^W/(?<tag>\".+\")$"  $tag;
  }
  ```

  The `X-Forwarded-For` line tells the server who is asking, so that someone guessing at a
  password makes only themselves wait, not the account's owner. The server only compares that
  address; it never stores or logs it.

  **Smaller pages.** The server sends its pages as they are, and the proxy compresses them: about
  85 to 95 KB instead of 300 KB when a phone first opens them, or after an update. With Caddy it's
  one line, `encode zstd gzip`, already in `deploy/Caddyfile`. With nginx it's the `gzip` lines and
  the `map`: nginx puts `W/` before the tag by which a phone asks whether a page has changed, and the
  `map` takes it off again. Without it, every visit loads everything anew.

Behind a home router, add `-turn <public address>:1194` to `ExecStart`, and forward the
[ports](#ports) in the router. The other flags are in the [README](../README.md#run).

## Kubernetes

`deploy/kubernetes.yaml` runs one replica (the server keeps its state in files and in memory)
with host networking (for the calls' UDP ports, on the node's address), its files on a
persistent volume, and HTTPS at your Ingress, which must pass WebSockets. Put your DNS name in
place of `calls.example.com` (three places), then:

```sh
kubectl apply -f deploy/kubernetes.yaml
kubectl logs deploy/twogether | grep administrator    # the first administrator's link, below
```

The node needs the [ports](#ports) open; if it has only a private address, add
`"-turn", "<public address>:1194"` to `args`. Pin the pod to one node if the relay's address is
a node's.

## Cloudflare Workers and other serverless platforms

Not possible. The server is a program that runs all the time and receives the calls' sound and
video as UDP on its own ports, which these platforms don't offer:

- [Cloudflare Containers](https://developers.cloudflare.com/containers/) are reached only
  through a Worker, which receives HTTP requests and routes them to the container.
- [Workers' inbound UDP](https://developers.cloudflare.com/workers/runtime-apis/handlers/connect/)
  (a public beta) reaches a Worker through
  [Spectrum, one port per application](https://developers.cloudflare.com/spectrum/how-to/route-traffic-to-a-worker/),
  not a server like this one.
- [Cloudflare Tunnel's public hostnames](https://developers.cloudflare.com/tunnel/concepts/routing/)
  carry HTTP, and other services only to clients that run `cloudflared`; UDP isn't among them.

Cloudflare's DNS works: set the server's record to "DNS only" (grey cloud), as calls don't
go through Cloudflare's proxy.

## The first administrator

When a new server starts and no administrator has a password yet, it makes the account `admin`
and writes a link to its log:

```
Calls: no administrator yet. Within 90 days, open https://<this server's address>/invite/admin?code=… to choose the password of the account admin; the back office is then at https://<this server's address>/admin/
```

Put your server's address in its place: the log never holds an address or a name.

Open the link, choose a password, and you're signed in. The back office is at
`https://<your server>/admin/`, in a web browser. Each restart makes a new link until `admin`
has a password. Give your own account the administrator role later, in the back office, if you
like.

## Adding people

In the back office, **Add account** for each person, then choose the link to send them (by
message or email). On their phone, it opens the 2gether app if it's installed (from Google
Play), or else a browser:

- **Invite link**: they choose their own password.
- **Sign-in link**: you set a password first, and the link signs them in without it: opening it goes
  straight to their contacts. For anyone who finds passwords hard. It works once, for 24 hours, so
  install the app on their Android phone first. A mail service that opens links to check them can
  use it up: then make a new one, and send it another way.

The back office also sets up their app for them: contacts, photo, simple mode for big photos and
one-tap calls, and language.

Tap a person for a new link at any time. Once they have a password, **Invite link** gives a link
that only fills in their username: send it with the password. **Reset password** signs them out
everywhere and lets them choose a new one. Each link's window says what the person will see.

## Ringing closed apps

Without this, calls ring only while the app is open on the phone. With it, phones ring like a
phone call, even when locked. For Android it takes a free Firebase project, once:

1. In the [Firebase console](https://console.firebase.google.com/), create a project. Add an
   Android app with the package `you.me.twogether` (the app from Google Play), and one with
   `app.twogether` if you also use builds from Android Studio. Download `google-services.json`
   after adding the last one: it then describes both.
2. Put it in the server's data directory as `data/google-services.json`. It holds only public
   IDs, which the server gives to the app.
3. In the console, Project settings → Service accounts → Generate new private key. Save it as
   `data/fcm-service-account.json`, readable only by the server's user (it's a secret: it lets
   the server send notifications). Then write `{"fcm": "fcm-service-account.json"}` in
   `data/calls.json`.

The server reads these files again when they change; no restart. With Docker, `data/` is the
folder next to `docker-compose.yml`: `sudo install -o 10001 -g 10001 -m 600 <file> data/`. For
iPhones, see [ios/README.md](../ios/README.md). The back office says when this isn't set up.

## Updating and backups

- **Updating**: `docker compose pull && docker compose up -d`; without Docker, build again,
  install the binary and `sudo systemctl restart twogether`. A restart ends the calls going on.
- **Backups**: the server makes one a day of its accounts, contacts, call history and keys, in
  `data/backups` (the newest 10). Copy them off the machine now and then. Settings, and how to
  restore one, are in [docs/calls-api.md](calls-api.md) (Settings, `backups`).
