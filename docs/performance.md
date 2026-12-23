# Performance: twogether vs Galène

CPU and memory of the twogether server compared with the reference Galène (Go) under the same load: real browsers publishing and receiving camera and microphone through each server, measured with `tests/bench-servers.mjs`.

> The measuring scripts (`tests/bench-servers.mjs`, `tests/video-integrity.mjs`) and the meeting page they drove (`tests/meeting-ui/`) were removed after 1.9.6: they need Galène's group pages, which this server no longer serves. They are in the repository's history, last in the 1.9.6 commit.

This document has two parts:

1. [After optimisation](#after-optimisation): twogether after the CPU and memory work of 2026-12-13, with every change measured on its own, including the ones that did not pay off and were dropped.
2. [Original comparison](#original-comparison-before-optimisation): the first, detailed comparison of 2026-12-12/13, before any optimisation. The setup, method, fairness checks and huge-page analysis there also apply to part 1.

Raw results (JSON) are in `/tmp/claude-1000/s/281327703383/scratchpad/bench/` (original) and `/tmp/claude-1000/s/281327703383/scratchpad/perfsteps/` (optimisation). These scratch directories will not survive a reboot. Rerun the script to reproduce the results.

## After optimisation

Same machine and method as the original comparison (server pinned to CPUs 0–3), with identical media on both servers: client "send: lowest", 150 kbit/s per camera, simulcast off. Each value is the median of interleaved runs: every build and Galène in turn, scenario by scenario, with nothing else running. The window is 30 s after a 10 s warm-up.

New metric: **user-space CPU cycles per forwarded packet**, counted by `perf stat` (`PERF=1`). It does not depend on the clock speed, which on this power-limited laptop varies with everything else that runs, so it compares builds more reliably than CPU %.

### Summary

| Scenario | RSS before | RSS now | RSS Galène | CPU before | CPU now | CPU Galène | cycles/packet before → now | Galène |
|---|---|---|---|---|---|---|---|---|
| idle | 9.6 MiB | **8.5 MiB** | 17.2 MiB | 0.00 % | 0.00 % | 0.22 % | – | – |
| 2 participants | 18.7 MiB | **16.3 MiB** | 24.4 MiB | 2.88 % | **2.52 %** | 3.62 % | 217k → **172k** | 167k |
| 4 participants | 26.0 MiB | **21.8 MiB** | 32.9 MiB | 8.18 % | **7.08 %** | 6.23 % | 136k → **106k** | 72k |
| 6 participants | 36.9 MiB | **29.5 MiB** | 44.5 MiB | 20.5 % | **17.3 %** | 14.6 % | 99k → **78k** | 50k |

All from one interleaved campaign (2 runs each). A second campaign measured the final code at 8.5 / 16.2 / 21.6 / 29.6 MiB and 175k / 106k / 78k cycles per packet. Galène came out at 18.0 / 23.5 / 32.9 / 43.3 MiB and 166k / 71k / 51k.

- **Memory: 11–20 % less than before**: −1.1 MiB idle, −2.4 / −4.2 / −7.4 MiB with 2 / 4 / 6 participants. Heap alone (`RssAnon`) went from 23.6 to 17.4 MiB with 6 participants, 26 % less. twogether now needs a third less than Galène under load: 29.5 vs 44.5 MiB with 6 participants. Part of Galène's figure is transparent huge pages on this machine (see [Idle memory](#idle-memory)).
- **CPU: 21–22 % fewer cycles per forwarded packet** and 12–16 % less CPU time. With 2 participants twogether is now level with Galène per packet (172k vs 167k) and uses 30 % less CPU. With 4 and 6 participants Galène still needs fewer cycles per packet. The ratio went from 1.9–2.0× down to 1.5×, and from 1.3–1.4× down to 1.14–1.19× in CPU %.
- **Why Galène is still cheaper per packet:** only 3 % of twogether's cycles are in its own code. The rest is the webrtc-rs stack it is built on (see [What is left](#what-is-left)). Going further means changing webrtc-rs itself.
- **The static musl build uses much more memory under load than the glibc build**: 54.5 vs 29.6 MiB with 6 participants, from musl's malloc. The Raspberry Pi used that build until 2026-12-13. See [musl vs glibc](#static-musl-build-vs-glibc).

### Step by step

Each step was built on top of the previous kept one. Steps 0–5 ran in one campaign, steps 5b–6 in a second and step 7 in a third. Each campaign included the previous kept build, so every step is compared within the same campaign; the step 3 build measured the same in campaigns 1 and 2. CPU is in % of one core; RSS is the average over the window in MiB.

| # | change | kept | cycles/packet 2 / 4 / 6 | CPU % 2 / 4 / 6 | RSS idle / 2 / 4 / 6 |
|---|---|---|---|---|---|
| 0 | baseline (the build in the original comparison) | – | 217k / 136k / 99.4k | 2.88 / 8.18 / 20.5 | 9.6 / 18.7 / 26.0 / 36.9 |
| 1 | direct fan-out instead of one task per subscriber track | yes | 200k / 124k / 91.2k | 2.77 / 7.95 / 19.7 | 9.4 / 18.8 / 26.3 / 36.8 |
| 2 | fat LTO, `codegen-units = 1` | yes | 167k / 106k / 78.0k | 2.40 / 7.13 / 17.2 | 8.7 / 17.4 / 24.8 / 35.6 |
| 3 | NACK send buffer 1024 → 256 packets per video track | yes | 172k / 106k / 77.6k | 2.52 / 7.08 / 17.3 | 8.5 / 16.3 / 21.8 / 29.5 |
| 4 | mimalloc instead of the system allocator | **no** | 179k / 109k / 79.9k | 2.57 / 7.33 / 17.5 | 14.9 / 47.0 / 66.7 / 90.8 |
| 5 | strip header extensions once per packet, not per subscriber (with 4) | **no** | 179k / 109k / 82.1k | 2.57 / 7.03 / 18.3 | 14.8 / 43.3 / 65.5 / 84.7 |
| | *campaign 2, step 3 again:* | | 175k / 106k / 77.5k | 2.52 / 7.27 / 17.5 | 8.5 / 16.2 / 21.6 / 29.6 |
| 5b | step 5 without mimalloc | **no** | 171k / 107k / 77.7k | 2.52 / 7.07 / 17.7 | 8.8 / 16.3 / 21.9 / 29.7 |
| 6 | opt out of transparent huge pages (`prctl(PR_SET_THP_DISABLE)`) | yes, for the Pi | 175k / 105k / 78.6k | 2.47 / 7.12 / 18.2 | 8.7 / 16.3 / 21.9 / 29.5 |
| | *campaign 3, step 5b again (3 runs each):* | | 175k / 107k / 77.1k | 2.47 / 6.97 / 16.8 | – / 16.3 / 21.7 / 30.1 |
| 7 | SRTP AES-GCM on subscriber connections | **no** | 174k / 104k / 77.6k | 2.43 / 7.07 / 17.7 | – / 16.3 / 21.8 / 29.4 |

The cycles per packet with 2 participants are the least precise number: only 142 packets/s are forwarded, so timers and other fixed costs weigh more. Differences under about 3 % are within run-to-run noise.

**1. Direct fan-out (kept: −8 % cycles per packet).** Before, every published track fed a tokio broadcast channel. Every subscriber track had its own task that woke up for each packet, rewrote it and called `write_rtp`. Now the publisher's read loop hands each packet straight to every subscriber's track, using a non-blocking write. When a subscriber's queue is full, the packet is dropped for that subscriber only and a keyframe is requested, so a slow subscriber can never hold up the others. This removes one task wake-up per packet per subscriber. Instructions per packet fell 6.5 % with 6 participants. VP8/VP9 layer flags are now parsed once per packet instead of once per subscriber. The broadcast channel is created only when a recording subscribes. Throttled subscribers also recover better: in the throttled `video-integrity` test (40 kbit/s downlink) the subscriber decoded 47 frames, against 32 before.

**2. Link-time optimisation (kept: −14 to −17 % cycles per packet).** `lto = "fat"` and `codegen-units = 1` in the release profile let the compiler inline across crates, from twogether through webrtc-rs and tokio. It also shrinks the binary from 25 to 18 MB, and idle RSS by 0.7 MiB because less code is mapped. The cost is release builds that take about 1 m 45 s instead of about 1 m.

**3. Smaller NACK send buffer (kept: −1.1 / −3.0 / −6.1 MiB with 2 / 4 / 6 participants).** webrtc-rs keeps the last 1024 packets of every *sent* video track for retransmission, so one buffer per subscriber per video stream. That is up to 1.2 MiB per subscriber per video stream at full-size packets. twogether now configures 256 packets, still about 1 s of video at 2.5 Mbit/s. Galène keeps one cache per *published* track, normally 128 packets and at most 1024. The measured saving understates the steady state. At 150 kbit/s a stream sends about 21 video packets/s (about 900 bytes each), so a 1024-packet buffer takes about 50 s to fill, longer than these runs. Once full, the difference with 6 participants (30 streams) is about 30 × 768 × 0.9 KB ≈ 20 MiB. It also grows with bitrate. CPU was unchanged.

**4. mimalloc (rejected).** It was meant to replace musl's slow malloc in the static build. It cut no cycles: 2–4 % more per packet on glibc, and on musl between −5 % and +4 % depending on the scenario. Its memory cost was large: +6 MiB idle and 2.5–3× the RSS under load (90.8 vs 29.5 MiB with 6 participants on glibc, 80 vs 55 on musl). At idle most of the extra is transparent huge pages. Under load it is mimalloc's per-thread caching, which with tokio's work stealing holds on to freed memory on every thread.

**5. Strip header extensions once (rejected: no measurable effect).** Each subscriber's write already clears the publisher's header extensions in its own copy of the packet, so doing it once beforehand saved nothing measurable (5b against 3).

**6. Transparent huge pages off (kept, for the Pi).** No measurable effect here: Arch's glibc never got huge pages for its heap, and the extra memory of the musl build (below) is not huge pages either. On the Pi it matters. Its glibc (Ubuntu 2.43) marks every malloc arena for huge pages even in THP's `madvise` mode, so each thread's first allocation pins 2 MiB. Measured there on a fresh server: 12.3 MiB of heap, 10 MiB of it huge pages. With `GLIBC_TUNABLES=glibc.malloc.hugetlb=0` it was 2.3 MiB, and the same with the opt-out. twogether now sets `PR_SET_THP_DISABLE` before the runtime starts its worker threads, which create the arenas, so no environment setting is needed.

**7. SRTP AES-GCM (rejected: no gain in cycles).** Chromium offers AES-CM before AES-GCM, and webrtc-rs by default lets the client's order win. Galène lets its own order win and gets GCM on its subscriber connections. Making twogether prefer its own order did switch the subscriber connections to GCM, and instructions per packet fell 4–5 %, but cycles per packet did not change. The Pi 4's Cortex-A72 has no AES or polynomial-multiply instructions, so on the deployment target GCM could even be slower. Dropped.

### Static musl build vs glibc

The Pi ran a static `aarch64-unknown-linux-musl` build at the time (since 2026-12-13 a glibc one, below). The same code built for `x86_64-unknown-linux-musl` with musl's own malloc, measured here in campaigns 1 and 2:

| | idle | 2 participants | 4 participants | 6 participants |
|---|---|---|---|---|
| RSS, glibc | 8.5 MiB | 16.2 MiB | 21.6 MiB | 29.6 MiB |
| RSS, musl | 6.8 MiB | 16.0 MiB | 32.4 MiB | **54.5 MiB** |
| heap (`RssAnon`), glibc / musl | 0.8 / 1.5 MiB | 4.2 / 6.5 MiB | 9.6 / 22.9 MiB | 17.5 / 45.0 MiB |
| cycles per packet, glibc / musl | – | 175k / 172k | 106k / 106k | 78k / 80k |
| instructions per packet, glibc / musl | – | 52k / 66k | 34k / 43k | 30k / 39k |

Idle, the musl build is smaller because nothing is mapped from shared libraries. Under load, musl's malloc keeps freed memory and fragments: with 6 participants it holds 2.6× glibc's heap. It also executes 25–27 % more instructions per packet, though at about the same cycles. On the Pi, the running musl build had 11.4 MiB of heap (15.1 MiB RSS) while idle after some use, against 1.5 MiB for a fresh build here. Since 2026-12-13 the Pi runs an `aarch64-unknown-linux-gnu` build (the Pi has Ubuntu with glibc 2.43, the binary needs 2.36). Freshly started, after its TURN relay self-test, it had 5.9 MiB of heap and 17.4 MiB RSS, about 11 MiB of which is the binary and glibc mapped from disk. The same applies to the THP and mimalloc results above: both were measured on musl too, and neither helped.

### What is left

A `perf record` profile of user-space cycles with 6 participants after the optimisation, grouped by component:

| component | share |
|---|---|
| webrtc-rs sans-IO pipeline and interceptors (`rtc`, `rtc_*`) | 25 % |
| webrtc-rs async layer (`webrtc`: per-connection driver task, event loop, write polling) | 18 % |
| glibc (memcpy/memmove, malloc/free, clock, epoll) | 15 % |
| tokio scheduler, timers and I/O driver | 12 % |
| futures locks, async channels, event listeners, hashing | 10 % |
| drop and allocation glue | 9 % |
| SRTP crypto (AES-CTR, HMAC-SHA1) | 6 % |
| **twogether's own code** | **3 %** |

webrtc-rs 0.21 sends every outgoing packet through its peer connection's driver task. `write_rtp` takes a lock and posts the packet into a channel; the driver wakes, runs one event-loop iteration, pushes the packet down a sans-IO pipeline that visits every protocol handler (`RTCPeerConnection::flush_writes` alone is 6.7 % of all cycles), sends it, and re-arms its timer. pion, under Galène, encrypts and sends in the writing goroutine itself. Closing the remaining 1.5× would take changes inside webrtc-rs, such as draining several packets per driver wake-up or skipping idle handlers, or a different Rust WebRTC stack. Neither is a change to twogether's own code.

## Original comparison (before optimisation)

Everything from here on is the first measurement, of the unoptimised build (binary `a361b966…`, step 0 above).

### Summary

Server process only, pinned to 4 logical CPUs (2 performance cores). The window is 60 s after warm-up. Each value is the median of 3 runs. CPU is in % of one core; RSS is the average `VmRSS` over the window.

| Scenario | RSS twogether | RSS Galène | twogether/Galène | CPU twogether | CPU Galène | twogether/Galène | forwarded, twogether / Galène |
|---|---|---|---|---|---|---|---|
| idle | 9.6 MiB | 14.5 MiB ¹ | 0.66 | 0.00 % | 0.08 % | – | – |
| 2 participants | 20.5 MiB | 22.2 MiB | 0.92 | 2.70 % | 3.17 % | 0.85 | 1.01 / 1.02 Mbit/s |
| 4 participants | 29.0 MiB | 32.9 MiB | 0.88 | 9.60 % | 6.45 % | 1.49 | 6.06 / 6.11 Mbit/s |
| 6 participants | 40.6 MiB | 46.2 MiB | 0.88 | 24.4 % | 15.6 % | 1.57 | 13.2 / 11.3 Mbit/s ² |
| *same media on both (client "send: lowest", 150 kbit/s per camera):* | | | | | | | |
| 2 participants | 19.1 MiB | 24.4 MiB | 0.78 | 2.57 % | 2.97 % | 0.87 | 0.35 / 0.35 Mbit/s |
| 4 participants | 27.2 MiB | 32.3 MiB | 0.84 | 7.65 % | 5.37 % | 1.43 | 2.12 / 2.16 Mbit/s |
| 6 participants | 38.3 MiB | 45.7 MiB | 0.84 | 20.2 % | 13.0 % | 1.56 | 5.32 / 5.32 Mbit/s |

¹ Galène's idle RSS depends on transparent huge pages. It was 14.3–14.6 MiB in the three idle runs, but 17.9 MiB at startup in most later runs. twogether was 8.8–9.3 MiB at startup in every run. See [Idle memory](#idle-memory).
² Default client settings. With 6 participants, Galène's senders encoded about 15 % less video than twogether's, because the browsers' bandwidth estimates for Galène's streams were lower. See [Fairness check](#fairness-check). The "same media" rows remove that difference.

In short:

- **Memory: twogether uses less, but under load most of the gap here comes from transparent huge pages.** Idle, twogether needs a third to a half less (9.6 vs 14.5–18 MiB). Loaded, it needs 8–22 % less with both servers at their defaults (for example 38 vs 46 MiB with 6 participants). The difference is heap; mapped code is similar (about 13 MiB for twogether including glibc, 12 MiB for Galène). This machine has THP set to `always`, and Go's heap gets 2 MiB pages there. With that disabled for Galène (`GODEBUG=disablethp=1`, side experiment E), its loaded RSS was within 2 % of twogether's: 20.8 / 28.8 / 41.3 MiB vs 20.5 / 29.0 / 40.6 MiB for 2 / 4 / 6 participants. Without huge pages, twogether is clearly smaller only at idle (9.6 vs 14.7 MiB).
- **CPU at idle and with 2 participants: twogether uses less.** It is at 0.00 % idle (Galène 0.08 %), and 13–15 % less with 2 participants.
- **CPU with 4 and 6 participants: Galène wins clearly.** twogether needs 1.4–1.6× Galène's CPU for the same forwarded media, pinned or not, with or without simulcast. Both spend the same time in the kernel: with 6 participants and identical media, system time was 6.9 % vs 6.4 %. The whole difference is user-space work: 13.4 % vs 6.7 % (2.0×).
- **Why:** per forwarded packet, twogether executes 1.7× as many user-space instructions as Galène (perf counters, independent of clock speed). The time goes to the webrtc-rs layers and to tokio task wake-ups: one task per subscriber track, plus a hand-off to each peer connection's driver task. twogether's own code and SRTP crypto are minor. See [Where twogether spends its CPU](#where-twogether-spends-its-cpu).
- **Threads:** pinned to 4 CPUs, twogether runs 5 threads (4 tokio workers and the main thread) and Galène 9–10. Unpinned on 16 CPUs, it is 17 vs 10 idle and 17 vs 18–20 under load.
- **Fairness:** both servers forwarded the same media in every comparison except default settings with 6 participants, where Galène forwarded 15 % fewer bytes because Chromium's REMB estimates were lower for its streams. Batch B, with identical media, gives the same CPU ratio.

### Setup

| | |
|---|---|
| CPU | 12th Gen Intel Core i7-1270P: 4 performance cores (CPUs 0–7 with hyper-threading, up to 4.8 GHz) and 8 efficiency cores (CPUs 8–15, up to 3.5 GHz); 16 logical CPUs |
| RAM | 31 GiB (17 GiB available at the start) |
| OS | Arch Linux, kernel 7.2.14-arch1-1 (`CONFIG_HZ=1000`, `CONFIG_IRQ_TIME_ACCOUNTING=y`), `intel_pstate` governor `powersave` with EPP `balance_performance`, AC power, transparent huge pages `always` |
| Browser | Chromium 158.0.8127.88 (Arch package), headless |
| Driver | Node v26.13.1 |
| twogether | current tree, `cargo build --release -p twogether` with rustc 1.100.1. Default release profile (opt-level 3, no LTO, not stripped), glibc malloc, tokio 1.54.2, webrtc-rs `webrtc`/`rtc` 0.21.3. Binary sha256 `a361b966…` |
| Galène | `github.com/jech/galene` at git `a625c003` (2026-12-03, unmodified), go1.27.4, `CGO_ENABLED=0`, plain `go build` (not stripped, with DWARF), pion/webrtc v4.2.26. Binary sha256 `7d4df58d…` |

Binary sizes:

| | as built | stripped | notes |
|---|---|---|---|
| twogether | 24.6 MB (24,607,080 B) | 18.8 MB | dynamically linked against glibc; embeds the web UI (0.37 MB) |
| Galène | 20.4 MB (20,372,983 B) | 13.6 MB | statically linked; serves the web UI from `-static` |

Both servers ran with the same command line and a minimal environment (`PATH` and `HOME` only: no `GOGC`, `GODEBUG`, `GOMAXPROCS` or `RUST_LOG`). Each run got fresh copies of the same group and data files:

    <binary> -insecure -http 127.0.0.1:<port> -turn "" -static <repo>/web \
             -groups <run>/groups -data <run>/data -recordings <run>/recordings

`groups/test.json` is the end-to-end test group: public, with a wildcard user that may present and an op `bob`. `data/config.json` has one admin. UDP uses the defaults (one ephemeral port per peer connection), with no TURN server. Both servers negotiated the same media with Chromium: VP8 and Opus, RTCP feedback `goog-remb`, `nack`, `nack pli` and `ccm fir`, and no `abs-send-time` or `transport-cc` header extensions. DTLS was the same on both (DTLS 1.2, `TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256`), but SRTP was not. On the publisher connections both used `AES128_CM_HMAC_SHA1_80`. On the subscriber connections, where most packets go, Galène used `AEAD_AES_256_GCM` and twogether used `AES128_CM_HMAC_SHA1_80`, although webrtc-rs's own default list puts GCM first. Media went between host addresses of the same machine on both servers. twogether also creates `groups/calls.json` at startup for its calls feature; Galène has no equivalent.

### Method

For each server, scenario and repeat, `tests/bench-servers.mjs` does the following:

1. Starts a fresh server process. Only one server runs at a time, on a port in 127.0.0.1:8600–8619.
2. Reads `VmRSS` and `Threads` as soon as the HTTP port is listening ("at listen"), and again 10 s later.
3. For loaded scenarios, starts one headless Chromium with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` and one browser context per participant. Each participant:
   - opens `/group/test/` with the client settings preset in `sessionStorage` (simulcast `off`; send `normal`, a 700 kbit/s cap, unless stated otherwise);
   - logs in as a different wildcard user;
   - presents camera and microphone: the fake 640x480 camera at 20 fps, encoded as VP8, plus Opus audio.

   Receiving is left at its default, "everything", so every participant receives every other one.
4. Waits until every participant decodes advancing video from every other participant: `getStats()` inbound `framesDecoded` must increase over one second for n−1 distinct senders. Then it warms up for 15 s.
5. Measures for 60 s:
   - **server CPU:** `utime + stime` from `/proc/<pid>/stat`, as the delta over the window in % of one core, also split into user and system time;
   - **server memory:** `VmRSS` (with `RssAnon`, `RssFile` and `RssShmem`) and `Threads` from `/proc/<pid>/status` every second, giving the average and the maximum, plus `VmHWM` at the end;
   - **media actually forwarded:** from `getStats()` at the start and end of the window, every receiver's inbound bytes, frames, packets, losses, NACKs, PLIs and freezes, and every sender's outbound bytes, frames and quality-limitation time;
   - **host load:** busy time from `/proc/stat` for all CPUs, the server's CPUs and the browser's CPUs; the CPU time of the whole Chromium process tree; `/proc/loadavg`; and the clock frequency of the server's CPUs.
6. Closes Chromium and stops the server (SIGTERM, then SIGKILL after 5 s).

Scenarios: idle (no participants; the 60 s window starts 10 s after startup), 2, 4 and 6 participants. Each combination ran 3 times, alternating servers (twogether, Galène, twogether, …). Tables give the median and, in parentheses, the min–max range.

Runs (each 3 repeats per server):

| batch | settings | scenarios |
|---|---|---|
| A, main | simulcast off, send normal (700 kbit/s cap) | idle, 2, 4, 6 |
| B, same media | simulcast off, send lowest (150 kbit/s cap) | 2, 4, 6 |
| C | simulcast on, send normal | 4 |
| D, unpinned | simulcast off, send normal, no CPU pinning | idle, 4 |
| E, side experiment | Galène only, `GODEBUG=disablethp=1`, otherwise as A | idle, 2, 4, 6 |

**Why "send: lowest" for an equal-load comparison.** Both servers implement the same rate control: a loss-based estimate per subscriber, capped by the subscriber's REMB, with the minimum over subscribers sent to the publisher as REMB. Galène never asks a publisher for less than 200 kbit/s, so a 150 kbit/s client cap is below anything either server requests. Both servers then forward exactly the same media. With the browser's cap at 150 kbit/s, Chromium also lowers the camera to 480x360 on both.

**CPU pinning.** The i7-1270P is a hybrid CPU. The same work costs noticeably more CPU time on an efficiency core (lower clock and IPC) than on a performance core, and the scheduler moves threads between them depending on what else runs. To keep runs comparable, `taskset` pinned the server to CPUs 0–3 (two performance cores with their hyper-threads) and Chromium to CPUs 4–15. Both runtimes size themselves from the affinity mask: Go uses `GOMAXPROCS=4` and tokio starts 4 worker threads. Other processes on the machine were not excluded from CPUs 0–3. Batch D repeats idle and 4 participants without pinning, where both runtimes see 16 CPUs.

### Results

All values are the median of 3 runs, with (min–max) in parentheses. CPU is in % of one core. "Anon" is `RssAnon`, the heap and stacks. Mapped code (`RssFile + RssShmem`) is not repeated per row: it was 13.0–13.5 MiB for twogether under load (8.6 MiB idle) and 12.2 MiB for Galène (11.4 MiB idle). The binaries were on tmpfs, so their pages appear as `RssShmem`; they would count as `RssFile` from disk, with the same total.

#### A: default client settings (send normal, simulcast off)

| n | server | CPU % | RSS avg MiB | RSS max MiB | VmHWM MiB | anon MiB | threads |
|---|---|---|---|---|---|---|---|
| idle | twogether | 0.00 (0.00–0.00) | 9.6 (9.5–9.6) | 9.6 (9.5–9.7) | 9.6 (9.5–9.7) | 1.0 | 5 |
| idle | Galène | 0.08 (0.07–0.10) | 14.5 (14.4–14.6) | 14.5 (14.5–14.6) | 14.5 (14.5–14.6) | 3.1 | 9 |
| 2 | twogether | 2.70 (2.58–2.70) | 20.5 (20.3–20.7) | 20.8 (20.6–21.0) | 20.8 (20.6–21.0) | 7.2 | 5 |
| 2 | Galène | 3.17 (3.07–3.22) | 22.2 (20.8–25.9) | 25.3 (21.0–26.5) | 25.3 (21.0–26.5) | 10.0 | 9 |
| 4 | twogether | 9.60 (9.27–10.05) | 29.0 (28.6–29.1) | 29.3 (28.7–29.3) | 29.3 (28.7–29.3) | 15.6 | 5 |
| 4 | Galène | 6.45 (6.25–6.52) | 32.9 (32.9–33.0) | 33.1 (33.0–35.0) | 33.1 (33.0–35.0) | 20.8 | 10 |
| 6 | twogether | 24.4 (23.9–24.4) | 40.6 (40.5–40.8) | 41.1 (40.9–41.2) | 41.1 (40.9–41.2) | 27.4 | 5 |
| 6 | Galène | 15.6 (15.6–15.9) | 46.2 (45.4–47.9) | 47.7 (45.7–49.7) | 47.7 (45.7–49.7) | 34.0 | 10 |

#### B: same media on both (send lowest, simulcast off)

| n | server | CPU % | user % | system % | RSS avg MiB | RSS max MiB | VmHWM MiB | anon MiB | threads |
|---|---|---|---|---|---|---|---|---|---|
| 2 | twogether | 2.57 (2.35–2.63) | 1.80 | 0.72 | 19.1 (19.1–19.5) | 19.7 (19.7–20.1) | 19.7 (19.7–20.1) | 6.0 | 5 |
| 2 | Galène | 2.97 (2.92–3.02) | 1.53 | 1.40 | 24.4 (24.4–24.4) | 24.4 (24.4–24.4) | 24.4 (24.4–24.4) | 12.2 | 9 |
| 4 | twogether | 7.65 (7.50–7.90) | 5.15 | 2.43 | 27.2 (27.1–27.5) | 28.2 (28.0–28.5) | 28.2 (28.0–28.5) | 14.0 | 5 |
| 4 | Galène | 5.37 (5.30–5.55) | 2.82 | 2.55 | 32.3 (31.1–32.4) | 33.0 (33.0–33.0) | 33.0 (33.0–33.0) | 20.1 | 10 |
| 6 | twogether | 20.2 (19.8–23.3) ³ | 13.40 | 6.85 | 38.3 (38.1–38.4) | 39.7 (39.5–39.8) | 39.7 (39.5–39.8) | 25.3 | 5 |
| 6 | Galène | 13.0 (12.9–13.1) | 6.68 | 6.37 | 45.7 (44.0–47.4) | 47.3 (45.6–48.0) | 47.3 (45.6–48.0) | 33.5 | 10 |

³ The 23.3 % run was disturbed. Other processes on the machine used two cores during that window, compared with 0.8 in the other runs. Chromium stalled (15.7 fps and 364 video freezes, against 19.6 fps and none in the other two runs), and the server CPUs ran at 1.2 GHz instead of 1.65 GHz.

Normalised by forwarded packets (video and audio, all receivers), twogether needs 9.0 and 9.5 % of a core per 1000 packets/s with 4 and 6 participants. Galène needs 6.3 and 6.1. With 2 participants it is 18.0 vs 20.9 in twogether's favour. The ratio is the same with default settings (batch A): 7.2 vs 4.9 with 4 participants and 7.8 vs 5.4 with 6.

#### C: simulcast on (4 participants, send normal)

| server | CPU % | user % | system % | RSS avg MiB | RSS max MiB | anon MiB | threads | forwarded | received from senders |
|---|---|---|---|---|---|---|---|---|---|
| twogether | 8.35 (8.30–8.45) | 5.50 | 2.88 | 28.7 (28.4–28.8) | 30.0 (29.7–30.1) | 15.2 | 5 | 1.50 Mbit/s, 847 packets/s | 0.385 Mbit/s per sender |
| Galène | 5.60 (5.53–5.90) | 3.08 | 2.60 | 35.0 (34.6–35.2) | 37.0 (35.0–37.1) | 22.9 | 10 | 1.50 Mbit/s, 847 packets/s | 0.294 Mbit/s per sender |

Both servers forwarded only the low layer (320x240, about 97 kbit/s, 20 fps) to every receiver, while receiving both layers. Egress was identical, but ingress was not. twogether's publishers sent the high layer at about 290 kbit/s and Galène's at about 200 kbit/s, close to Galène's 204.8 kbit/s floor for a layer nobody receives. So twogether asks publishers for more bitrate on a layer that is forwarded to no one. That is a behavioural difference I did not investigate further. twogether's CPU ratio (1.49×) matches the non-simulcast runs.

#### D: without CPU pinning (send normal, simulcast off)

Both runtimes see all 16 CPUs here: Go uses `GOMAXPROCS=16` and tokio starts 16 workers.

| n | server | CPU % | user % | system % | RSS avg MiB | RSS max MiB | anon MiB | threads |
|---|---|---|---|---|---|---|---|---|
| idle | twogether | 0.00 (0.00–0.00) | 0.00 | 0.00 | 9.6 (9.6–9.8) | 9.7 (9.7–9.8) | 1.2 | 17 |
| idle | Galène | 0.10 (0.08–0.10) | 0.05 | 0.05 | 19.8 (18.1–19.9) | 19.9 (18.1–20.0) | 8.4 | 10 |
| 4 | twogether | 13.3 (13.0–14.2) | 8.93 | 4.37 | 30.0 (29.9–32.1) | 30.5 (30.4–32.9) | 16.8 | 17 |
| 4 | Galène | 8.9 (8.7–9.5) | 4.83 | 4.05 | 36.2 (35.2–38.1) | 37.2 (35.3–39.3) | 24.0 | 18–20 |

Forwarded media was the same as in batch A (6.05 vs 6.10 Mbit/s). Without pinning, both servers use about 40 % more CPU than when pinned, probably because their threads also run on the slower efficiency cores. The ratio is unchanged: 1.50× overall and 1.85× in user time. twogether keeps one tokio worker per CPU, so it runs 17 threads even when idle. Galène's idle RSS was 18–20 MiB unpinned, of which 6–8 MiB were huge pages.

#### Idle memory

RSS of a fresh server with nobody connected, over all runs:

| server | starts | RSS at listen MiB | RSS after 10 s MiB | huge pages at listen | threads at listen → after 10 s |
|---|---|---|---|---|---|
| twogether, pinned | 24 | 9.1 (8.8–9.3) | 9.3 (9.0–9.5) | 0 | 6 → 5 |
| twogether, unpinned | 6 | 9.3 (9.2–9.4) | 9.5 (9.4–9.6) | 0 | 18 → 17 |
| Galène, pinned | 24 | 17.9 (14.2–18.0) | 17.9 (14.3–20.0) | 6 MiB | 9 → 9 |
| Galène, unpinned | 6 | 18.0 (17.9–20.0) | 18.1 (17.9–20.0) | 6–8 MiB | 10 → 10 |
| Galène, pinned, `GODEBUG=disablethp=1` | 6 | 14.3 (14.2–14.5) | 14.6 (14.2–14.7) | 0 | 9 → 9 |

Huge pages are `AnonHugePages` from `/proc/<pid>/smaps_rollup`, recorded from batch C on. Idle twogether has 1.0 MiB of anonymous memory; the rest is mapped code (its binary, glibc and the other shared libraries). Idle Galène without huge pages has 3.1 MiB of anonymous memory and 11.4 MiB of code.

**Transparent huge pages.** This machine has THP set to `always`. Go keeps its heap in large aligned regions, and the kernel backs them with 2 MiB pages whenever it has free ones; touched-but-unused parts of those pages then count in RSS. That is why Galène's idle RSS jumps between 14.3 and 17.9 MiB. The first five Galène starts of batch A got no huge pages and every later one got three (6 MiB); which one you get depends on how fragmented the host's free memory is. twogether's glibc heap never got a huge page in any run. Under load, huge pages make up most of Galène's anonymous memory: 20–22 MiB of its 23–24 MiB with 4 participants (batches C and D).

To measure Galène without them, batch E reran Galène alone with `GODEBUG=disablethp=1`, which tells the Go runtime not to use huge pages for its heap. Same setup as batch A, 3 runs each:

| n | twogether (A) | Galène (A) | Galène without THP (E) | Galène CPU, THP / without |
|---|---|---|---|---|
| idle | 9.6 | 14.5 | 14.7 (14.4–14.8) | 0.08 / 0.10 % |
| 2 | 20.5 | 22.2 | 20.8 (20.7–20.8) | 3.17 / 3.22 % |
| 4 | 29.0 | 32.9 | 28.8 (28.4–29.2) | 6.45 / 6.58 % |
| 6 | 40.6 | 46.2 | 41.3 (41.0–42.1) ⁴ | 15.6 / 16.5 % |

⁴ In these runs Galène again forwarded less than twogether (9.2–11.5 vs 13.0–13.3 Mbit/s); see [Fairness check](#fairness-check).

So on a host where Go's heap gets no huge pages, Galène's loaded RSS is within 2 % of twogether's (and slightly lower with 4 participants), while Galène's CPU rose by about 2 % with 2 and 4 participants and by about 12 % per forwarded packet with 6. twogether keeps a clear advantage only when idle (9.6 vs 14.7 MiB). This side experiment is not part of the main comparison, which runs both servers with the defaults.

#### Fairness check

In every run all n·(n−1) video streams were decoded for the whole window (2/2, 12/12, 30/30). No stream restarted, every participant stayed connected, and there were no lost packets, NACKs or PLIs. All video was VP8.

| batch | n | video kbit/s per stream, twogether / Galène | fps per stream | forwarded Mbit/s | forwarded packets/s |
|---|---|---|---|---|---|
| A | 2 | 479 / 481 | 20.0 / 20.0 | 1.01 / 1.02 | 221 / 221 |
| A | 4 | 475 / 481 | 20.0 / 20.0 | 6.06 / 6.11 | 1326 / 1329 |
| A | 6 | **414 / 350** | 17.6 / 17.7 | **13.2 / 11.3** | 3091 / 2873 |
| B | 2 | 150 / 149 | 20.0 / 20.0 | 0.35 / 0.35 | 142 / 142 |
| B | 4 | 150 / 150 | 20.0 / 20.0 | 2.12 / 2.16 | 854 / 854 |
| B | 6 | 149 / 149 | 19.6 / 19.1 | 5.32 / 5.32 | 2131 / 2126 |
| C | 4 | 97 / 97 (low layer) | 20.0 / 20.0 | 1.50 / 1.50 | 847 / 847 |
| D | 4 | 475 / 481 | 20.0 / 20.0 | 6.05 / 6.10 | 1325 / 1328 |

Media was comparable everywhere except batch A with 6 participants. There, Galène's publishers encoded only 307–373 kbit/s per camera, against 408–417 kbit/s for twogether's. The difference starts at the senders, so it is not packet loss inside the server. The cause is bandwidth estimation, not the measurement:

- Both servers send each publisher the minimum, over its subscribers, of the subscriber's loss-based estimate and its REMB.
- During an extra 6-participant run, I polled each server's own statistics (`/galene-api/v0/.stats`). The subscribers' REMB values for Galène's streams repeatedly fell to 100–170 kbit/s. For twogether's they mostly stayed between 250 and 650 kbit/s.
- Neither server negotiates `abs-send-time` or `transport-cc`, so Chromium's receive-side estimator works from RTP timestamps and arrival times. Any jitter the forwarding path adds lowers the estimate. I did not measure that jitter directly, so the precise cause is not established.

With 4 or fewer participants (Chromium less busy), the estimates stayed above what VP8 needed for the fake camera (about 480 kbit/s under the client's 700 kbit/s cap), so both servers forwarded the same media.

So the batch A comparison with 6 participants slightly flatters Galène: it forwarded 7 % fewer packets and 15 % fewer bytes. That is why batch B exists. With identical media there the ratio is 1.56×, and batch A gives a similar per-packet ratio (twogether 7.8 vs Galène 5.4 % per 1000 packets/s, 1.45×). The CPU comparison is therefore valid, and the bitrate difference is worth knowing about in its own right: on a busy client, twogether's streams were judged less congested.

#### Host load

Medians per scenario. "Other" is the CPU used by everything except the server and Chromium (desktop, editors, the benchmark driver), in % of one core.

| batch | n | server | host busy % (16 CPUs) | server CPUs (0–3) busy % | browser CPUs (4–15) busy % | Chromium, % of one core | other, % of one core | server CPU clock MHz |
|---|---|---|---|---|---|---|---|---|
| A | idle | twogether / Galène | 3.2 / 3.2 | 4.0 / 3.9 | 3.0 / 3.0 | 0 / 0 | 51 / 51 | 973 / 863 |
| A | 2 | twogether / Galène | 10.1 / 9.8 | 5.0 / 4.6 | 11.7 / 11.5 | 113 / 110 | 46 / 45 | 1456 / 1774 |
| A | 4 | twogether / Galène | 19.6 / 19.1 | 7.8 / 6.7 | 23.3 / 23.3 | 246 / 247 | 63 / 59 | 2577 / 2537 |
| A | 6 | twogether / Galène | 44.6 / 43.0 | 17.4 / 14.5 | 53.7 / 52.1 | 586 / 575 | 98 / 96 | 1451 / 1505 |
| B | 2 | twogether / Galène | 9.8 / 10.1 | 5.2 / 5.0 | 11.2 / 11.8 | 103 / 104 | 50 / 54 | 1485 / 1474 |
| B | 4 | twogether / Galène | 16.5 / 18.0 | 6.6 / 6.3 | 19.8 / 21.8 | 206 / 231 | 54 / 52 | 2750 / 2599 |
| B | 6 | twogether / Galène | 36.1 / 36.2 | 14.0 / 12.0 | 43.3 / 44.2 | 478 / 478 | 81 / 87 | 1657 / 1635 |

The machine was far from saturated: at most 54 % of the browser's CPUs were busy. Within each scenario, both servers ran under the same conditions, the same Chromium load and similar clock speeds, with one exception: in batch A with 2 participants, Galène's CPUs averaged 1.77 GHz against twogether's 1.46 GHz. A lower clock makes a given amount of work take more CPU time, so that difference, if anything, favoured Galène.

#### Where twogether spends its CPU

One extra 6-participant session per server (default settings, pinned as above). First `perf stat` counted user-space cycles and instructions of the server for 20 s; then `perf record` sampled user-space cycles for 20 s. Kernel time could not be profiled (`perf_event_paranoid=2`), but it is the same for both servers anyway (see the system % columns above).

| | twogether | Galène |
|---|---|---|
| user-space cycles in 20 s | 4.71 G | 2.34 G |
| user-space instructions in 20 s | 2.14 G | 1.06 G |
| instructions per cycle | 0.45 | 0.45 |
| forwarded packets/s | 3079 | 2645 |
| **user cycles per forwarded packet** | **≈ 76,000** | **≈ 44,000** |
| user instructions per forwarded packet | ≈ 34,700 | ≈ 20,100 |

This is independent of clock speed. Per forwarded packet, twogether executes 1.7× as many user-space instructions as Galène at the same IPC, which matches the 1.8–2.0× ratio of user CPU time in batches B, C and D.

Where the user-space cycles go (flat profile, grouped by crate or package):

| twogether | share | Galène | share |
|---|---|---|---|
| webrtc-rs sans-IO core (`rtc`, `rtc_*`: interceptor chain, SRTP/ICE handlers, RTP sender) | 27 % | pion (webrtc, srtp, interceptor, ice, transport) | 26 % |
| webrtc-rs async layer (`webrtc`: PeerConnectionDriver event loop, write polling, a `HashMap<String, Sender>` behind a mutex) | 22 % | Go scheduler, netpoll, locks, channels, select | 29 % |
| tokio scheduler and sync | 13 % | other Go runtime | 13 % |
| glibc (malloc/free 3 %, the rest unresolved: no symbols for glibc) | 15 % | Go memory allocation, GC, memmove | 3 % |
| SRTP crypto (AES-CTR, HMAC-SHA1) | 6 % | SRTP crypto (AES-GCM) | 7 % |
| twogether's own code | 2 % | Galène's own code | 6 % |
| other (event-listener, bytes, quinn-udp, hashing, clock) | 14 % | syscall/net, sync, other | 14 % |

The webrtc-rs layers alone take about half of twogether's user cycles, about 38,000 cycles per packet. That is nearly as much as everything Galène does in user space per packet (about 44,000). twogether sends each packet through:

1. a tokio broadcast channel that wakes one task per subscriber track;
2. `TrackLocalStaticRTP::write_rtp`, which hands the packet to the peer connection's driver task;
3. the driver's event loop and the sans-IO interceptor chain (sender reports, NACK responder);
4. the SRTP and ICE handlers;
5. `quinn-udp`.

Galène's writer goroutines call pion's interceptors and SRTP session directly. In both servers most of the time goes to the WebRTC stack and runtime, not to the server's own code. Crypto is not the main difference: per packet twogether spends about 1.5× as many cycles on it (HMAC-SHA1 plus AES-CTR instead of AES-GCM), but that is about 1,600 of the 32,000 extra cycles. Profiles and counter output were written to `/tmp/claude-1000/s/281327703383/scratchpad/bench/profile/`.

This is the performance problem this comparison found: **twogether's per-packet forwarding cost is about 1.7× Galène's, and it sits in how twogether drives webrtc-rs (one task per subscriber track, plus the async layer's per-write hand-off and event loop), not in the kernel or in crypto.** Possible directions, none tried here: batch writes per peer connection instead of one `write_rtp` per packet per subscriber, reduce task wake-ups per packet, and negotiate AES-GCM for SRTP. The packet-forwarding path should be profiled with call graphs before changing anything.

*Follow-up:* the task per subscriber track was removed (step 1, −8 % cycles per packet) and AES-GCM was tried (step 7, no gain in cycles); see [Step by step](#step-by-step). Batching writes would have to happen inside webrtc-rs; see [What is left](#what-is-left).

## Caveats

- **Localhost only.** Servers and browsers ran on one machine, so there was no real network: no loss, no reordering, sub-millisecond round trips. Every run had 0 lost packets and 0 NACKs, so retransmission and loss-based rate control never ran. On a real network both servers do more work (retransmissions, keyframe requests, rate changes), and the relative costs could differ.
- **Chromium shares the machine.** With 6 participants Chromium used 4.7–6 cores (on the 12 CPUs it was pinned to, 43–54 % busy) and delivered 16.7–19.6 fps instead of 20 (15.7 in one disturbed run). Chromium never reported CPU-limited encoding, and the machine coped, but the frame-rate drop shows that Chromium was already the limit. 6 participants was the largest scenario run. The package is also power-limited: with 6 participants the server's CPUs averaged 1.45–1.65 GHz, against 2.5–2.75 GHz with 4. So **CPU % cannot be compared across scenarios, only between the two servers within a scenario**, where both saw similar clock speeds (see [Host load](#host-load)).
- **How CPU time is counted.** `utime`/`stime` are sampled at the 1000 Hz tick. With `CONFIG_IRQ_TIME_ACCOUNTING`, softirq time, where much of the kernel's UDP receive processing runs, is not charged to the process. This should be about equal for both servers since they handle the same packets, but the absolute numbers understate the total cost. Other processes on the machine (desktop, editors, the benchmark driver) used about 0.5–1 core during the windows. They could run on the server's CPUs too, which pinning does not prevent.
- **Go garbage collector and Galène's RSS.** Galène's RSS depends on when the collector last ran. It also depends on `GOGC` (default 100: the heap may grow to twice the live data before a collection) and on how fast the runtime returns freed pages to the kernel. That is why Galène's RSS varied by up to 3.4 MiB between identical runs (up to 1.1 MiB with huge pages disabled), while twogether's (glibc malloc) varied by at most 0.5 MiB when pinned. A lower `GOGC` or a `GOMEMLIMIT` would reduce Galène's RSS at some CPU cost; this was not measured. Transparent huge pages add to Galène's RSS on this machine (see [Idle memory](#idle-memory)).
- **webrtc-rs vs pion.** twogether ports Galène's logic (rate control, layer switching, the protocol), and both use the same web client, but the WebRTC stacks differ: SRTP and DTLS, interceptors (NACK, RTCP reports), packet buffering, and the fan-out of packets to subscribers. twogether originally used a tokio broadcast channel per published track and one task per subscriber track; since optimisation step 1 the publisher's read loop writes to every subscriber's track directly. Galène uses a packet cache per published track and writer goroutines that each serve up to 4 subscriber tracks (√n in larger meetings). The CPU difference is in this layer (see [Where twogether spends its CPU](#where-twogether-spends-its-cpu)), not in the kernel.
- **Pinned to 4 CPUs.** Thread counts and scheduling overhead depend on how many CPUs a runtime sees. Batch D shows the unpinned case.
- **Small scale and short runs.** At most 6 participants, 30 forwarded video streams and about 13 Mbit/s; each run lasted about 2 minutes (about 1 minute in the optimisation campaigns, which is too short for the NACK buffers to fill: see step 3). The per-packet ratio (about 1.5× for twogether once there is fan-out) is the number most likely to carry over to larger meetings. Not measured: recording, screen sharing, TURN, many groups, long-term memory growth, and real network conditions.
- **Tuning.** Galène is a plain `go build` (no PGO). In the original comparison twogether used the default release profile; since optimisation step 2 it builds with fat LTO and `codegen-units = 1`. Neither uses PGO.

## Reproducing

With the scripts from the repository's history (see the note at the top) and a server built with Galène's group pages:

    cargo build --release -p twogether
    TWOGETHER_BIN=target/release/twogether GALENE_BIN=/path/to/galene \
      node tests/bench-servers.mjs                                  # batch A
    TWOGETHER_BIN=… GALENE_BIN=… SEND=lowest SCENARIOS=2,4,6 node tests/bench-servers.mjs     # B
    TWOGETHER_BIN=… GALENE_BIN=… SIMULCAST=on SCENARIOS=4 node tests/bench-servers.mjs        # C
    TWOGETHER_BIN=… GALENE_BIN=… SERVER_CPUS= BROWSER_CPUS= SCENARIOS=0,4 node tests/bench-servers.mjs  # D
    GALENE_BIN=… SERVERS=galene SERVER_ENV=GODEBUG=disablethp=1 node tests/bench-servers.mjs          # E

    # optimisation campaigns: any <NAME>_BIN is a server called <name>, e.g. to compare builds;
    # PERF=1 adds user-space cycles and instructions per forwarded packet (perf stat)
    OLD_BIN=… NEW_BIN=… GALENE_BIN=… SERVERS=old,new,galene SEND=lowest SCENARIOS=0,2,4,6 \
      REPEATS=2 WARMUP=10 WINDOW=30 PERF=1 node tests/bench-servers.mjs

Each invocation prints a summary table and writes `<OUT>/<LABEL>.json` (default `OUT=bench-results`) with every run, the 1 s RSS series, the per-stream media statistics and the host load, plus the server logs. A full batch A takes about 40 minutes. The script assumes CPUs 0–3 are fast cores; set `SERVER_CPUS` and `BROWSER_CPUS` to suit another machine.
