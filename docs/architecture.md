# Tetrox – Architecture

This document describes how Tetrox is put together: the components, how they
talk to each other, where state lives and why things are built the way they
are. For the game rules and visual/audio design see [design.md](design.md);
for the security model see [security.md](security.md).

## Overview

Tetrox is a single, statically linked Go binary. It embeds the complete
browser client (HTML, CSS, JavaScript, SVG icon) and serves it together with a
tiny JSON API for configuration, game sessions and the highscore lists. The
game itself runs entirely in the browser.

```
 Browser                                         tetrox (Go, single binary)
┌─────────────────────────────────────┐          ┌──────────────────────────────────────┐
│ index.html + css + ES modules       │  HTTPS   │ net/http server (HTTP/1.1, HTTP/2)    │
│                                     │◀────────▶│  ├─ middleware: access log, recover,  │
│  main.js ── controller / UI         │          │  │   security headers (CSP, HSTS …)   │
│   ├─ game.js      rules engine      │          │  ├─ static handler (embedded, gzip,   │
│   ├─ renderer.js  canvas + effects  │ GET /    │  │   ETag, in-memory)                  │
│   ├─ background.js animated scenery │ GET /js/*│  ├─ /api/* (rate limited per IP)       │
│   ├─ audio.js     WebAudio synth    │          │  │   ├─ GET  /api/config               │
│   ├─ input.js     keyboard/touch    │ /api/*   │  │   ├─ POST /api/session  ──┐         │
│   ├─ settings.js  themes, storage   │          │  │   ├─ GET  /api/scores     │ HMAC    │
│   └─ api.js       fetch wrapper     │          │  │   └─ POST /api/scores  ◀──┘ tokens  │
│                                     │          │  ├─ /healthz                           │
│ localStorage: player settings       │          │  └─ /.well-known/acme-challenge/*      │
└─────────────────────────────────────┘          │                                        │
                                                 │ scores.Store ──▶ /var/lib/tetrox/      │
  HTTP :80 ──▶ redirect listener ──301──▶ :443   │                   scores.json          │
                                                 │ sandbox: Landlock · seccomp · caps     │
                                                 └──────────────────────────────────────┘
```

## Repository layout

| Path | Purpose |
|------|---------|
| `cmd/tetrox/` | `main` package: start-up sequence, listeners, signals |
| `internal/config/` | Configuration model, defaults, JSON loading, flag parsing, validation |
| `internal/server/` | HTTP handlers, middleware, static file serving, TLS helpers |
| `internal/scores/` | Persistent top‑N leaderboard (JSON file, atomic writes) |
| `internal/session/` | HMAC-signed single-use game session tokens |
| `internal/harden/` | Linux sandbox: Landlock, seccomp-BPF, capabilities, user switch |
| `web/` | Browser client, embedded with `//go:embed` |
| `tests/js/` | Node unit tests for the game engine |
| `configs/` | Example configuration files |
| `deploy/systemd/` | Hardened unit, sysusers.d and tmpfiles.d snippets |
| `deploy/selinux/` | SELinux policy module (`tetrox_t`) and installer |
| `deploy/apparmor/` | AppArmor profile and installer |
| `scripts/` | Install/uninstall, self-signed and Let's Encrypt certificate tools |

## Server

### Start-up sequence

The order in `cmd/tetrox/main.go` matters, because privileges are given up
step by step:

1. **Configuration** – defaults → JSON file → command line flags, then
   validation (`config.Parse`, `Config.Validate`). `-check-config` and
   `-dump-config` stop here.
2. **State** – create the data directory, load `scores.json`, read the optional
   session secret, load the TLS key pair. All files the process will ever
   *read* outside its sandbox are read now.
3. **Bind** – open the main listener and, with TLS, the optional HTTP redirect
   listener. Ports below 1024 need `CAP_NET_BIND_SERVICE` only for this step.
4. **Sandbox** – `harden.Apply`:
   1. drop the capability bounding set (when root),
   2. switch to the unprivileged user (when root and `-user` is set),
   3. `PR_SET_NO_NEW_PRIVS`, `PR_SET_DUMPABLE=0`,
   4. clear all remaining capabilities,
   5. Landlock: allow read-only access to the TLS directory and the ACME
      webroot, read-write access to the data directory, *nothing else*; with
      Landlock ABI ≥ 4 forbid every further TCP `bind()`/`connect()`;
      with ABI ≥ 6 also scope signals and abstract UNIX sockets,
   6. install the seccomp filter (synchronised to all threads).
5. **Serve** – `http.Server.Serve`/`ServeTLS` on the already-open listeners.
6. **Signals** – `SIGHUP` re-reads the certificate (Let's Encrypt renewals),
   `SIGINT`/`SIGTERM` trigger a graceful shutdown.

Go runs on many OS threads, and Linux credentials, `no_new_privs`, Landlock
domains and capability sets are per thread. Every step therefore uses
`syscall.AllThreadsSyscall` (or `SECCOMP_FILTER_FLAG_TSYNC`), which requires a
binary built with `CGO_ENABLED=0`. The `Makefile` always builds that way, which
also produces a fully static binary with no runtime dependencies.

### HTTP layer

* **Static files** are walked once at start-up from the embedded `fs.FS`,
  each one is pre-compressed with gzip (if it helps) and hashed for an ETag.
  Requests are served straight from memory; the filesystem is never touched,
  which is what makes the very small Landlock policy possible. Assets are not
  fingerprinted, so `Cache-Control: no-cache` + ETag gives cheap `304`
  revalidation without stale mixed versions after an upgrade.
* **Middleware** (outermost first): access log + panic recovery → security
  headers → router. `/api/*` additionally passes through a per-IP token-bucket
  rate limiter.
* **JSON API** – bodies are size-limited (`server.max_body_bytes`), must be
  `application/json`, and unknown fields are rejected.
* **Timeouts** – read-header, read, write and idle timeouts plus a header size
  limit protect against slow-loris style resource exhaustion.
* **TLS** – Go's `crypto/tls` with TLS 1.2+ (configurable 1.3-only), AEAD
  ciphers with forward secrecy only, X25519MLKEM768 hybrid post-quantum key
  exchange preferred, HTTP/2 via ALPN, certificate served through
  `GetCertificate` so it can be swapped at runtime.

### API

| Method & path | Request | Response |
|---------------|---------|----------|
| `GET /api/config` | – | title, version, levels, max start level, top N, name length, default difficulty, difficulty definitions, message of the day |
| `POST /api/session` | `{difficulty, start_level}` | `{token}` |
| `GET /api/scores?difficulty=ID` | `ID` or `all` | `{difficulty, scores:[{rank,name,score,lines,level,difficulty,duration_ms,date}]}` |
| `POST /api/scores` | `{token, name, score, lines, level, duration_ms}` | same as above plus `rank` (0 = did not qualify) |
| `GET /healthz` | – | `ok` |

Errors are `{"error": "message"}` with an appropriate status code
(400, 403, 404, 413, 415, 429, 500).

### Game sessions and score validation

The game runs client-side, so the server cannot know the true result of a
game. It does make cheating and spamming inconvenient:

1. When a game starts the client requests a **session token**: the server
   signs `{random id, difficulty, start level, start time}` with HMAC-SHA256.
   The key is random per process (or loaded from `session_secret_file` so that
   tokens survive restarts).
2. A score submission must carry the token. The server verifies the signature
   and age (`game.session_max_age`) and **consumes** it – each token can be
   used exactly once.
3. The claimed result is checked for consistency: level between the start
   level and `levels`, level consistent with the number of lines, play time
   not longer than the real time since the token was issued, and the score
   below a generous upper bound derived from the scoring rules.
4. The player name is normalised (whitespace collapsed) and restricted to
   letters, digits, spaces and a few punctuation characters; control
   characters are rejected. The browser always renders names with
   `textContent`, never as HTML.

### Highscore storage

`scores.Store` keeps one top‑N list per difficulty in memory, protected by a
RW mutex. Every successful insert writes the whole file atomically: write to a
temporary file in the same directory, `fsync`, `rename`. A crash can therefore
never leave a half-written file. The file is tiny (6 × 10 entries), so a
database would add attack surface and operational cost without benefit. The
`all` list is computed on demand by merging all lists.

## Browser client

The client is plain ES modules – no framework, no build step, no third-party
code. Everything is loaded from the same origin, which allows a strict
Content Security Policy without `unsafe-inline` or `unsafe-eval`.

| Module | Responsibility |
|--------|----------------|
| `main.js` | Application state machine (`menu → countdown → playing ⇄ paused → over`), screens, settings UI, highscore UI, HUD, main loop (`requestAnimationFrame`) |
| `game.js` | Pure rules engine: 10×22 board (2 hidden rows), SRS rotation with wall kicks, 7-bag randomiser, gravity curve, lock delay with move reset, hold, scoring (T-spins, back-to-back, combos, perfect clears), levels, garbage. Emits events, knows nothing about rendering or sound. |
| `pieces.js` | Piece shapes, rotation tables, SRS kick tables, 7-bag, seeded PRNG |
| `renderer.js` | Canvas rendering of board, hold and next queue; cached block sprites in seven styles; particles, floating text, shockwave rings, hard-drop trails, lock flashes, line-clear and collapse animations, screen shake, board "bump" spring |
| `background.js` | Full-screen animated background (aurora, starfield, synthwave grid, bokeh, waves) with per-level palettes and crossfades |
| `audio.js` | Web Audio engine: procedural music per level (seeded composition, lookahead scheduler, crossfades), synthesized sound effects, convolution reverb, compressor |
| `input.js` | Keyboard mapping with DAS/ARR auto-repeat, key capture for rebinding, on-screen touch buttons |
| `settings.js` | Defaults, persistence in `localStorage`, key bindings, themes, block styles |
| `api.js` | `fetch` wrapper and the offline fallback configuration |

### Data flow inside the client

```
 keyboard / touch ─▶ Input ─▶ main.onAction ─▶ Game.move/rotate/hardDrop/hold
                                                   │
                                   Game.onEvent(type, data)
                     ┌──────────────────┬──────────┴─────────┬───────────────┐
                     ▼                  ▼                    ▼               ▼
               Renderer.onEvent   AudioEngine.sfx     Background.kick   HUD / banners
               (particles, text)  playLevelMusic      configure(level)  (main.js)

 requestAnimationFrame ─▶ Input.update(dt) ─▶ Game.update(dt) ─▶ Background.render ─▶ Renderer.render
```

The engine uses a variable time step (clamped to 50 ms per frame) and
accumulates gravity in milliseconds, so behaviour is identical at 60 Hz,
120 Hz or 144 Hz. The renderer interpolates the falling piece between rows and
eases horizontal movement for a smooth look without affecting game logic.

### Offline mode

If `/api/config` cannot be reached the client falls back to a built-in copy of
the default configuration, the game is fully playable and highscore features
are disabled with a notice.

## Configuration

Configuration has three layers, lowest precedence first: built-in defaults,
the JSON file (`-config` or `$TETROX_CONFIG`), command line flags. The config
file is located by pre-scanning the arguments; flags are then registered with
the merged values as their defaults, so `tetrox -config x.json -help` shows
the effective values. Unknown JSON keys are an error, so typos cannot silently
fall back to defaults. See [configuration.md](configuration.md).

## Deployment architecture

```
                    ┌────────────────────── systemd (tetrox.service) ──────────────────────┐
 Internet ─▶ :443 ─▶│ User=tetrox · AmbientCapabilities=CAP_NET_BIND_SERVICE                │
          ─▶ :80  ─▶│ ProtectSystem=strict · PrivateDevices · SystemCallFilter · …          │
                    │   ┌──────────── SELinux domain tetrox_t / AppArmor profile ─────────┐ │
                    │   │  tetrox: Landlock + seccomp + zero capabilities after bind      │ │
                    │   │   reads  /etc/tetrox/tls/*      (tetrox_cert_t)                  │ │
                    │   │   writes /var/lib/tetrox/*      (tetrox_var_lib_t)               │ │
                    │   │   reads  /var/lib/tetrox-acme/* (tetrox_acme_t)                  │ │
                    │   └──────────────────────────────────────────────────────────────────┘ │
                    └────────────────────────────────────────────────────────────────────────┘
 certbot/acme.sh (root, timer) ──writes──▶ /var/lib/tetrox-acme ; deploy hook copies certs
                                          to /etc/tetrox/tls and runs `systemctl reload tetrox`
```

Tetrox can also run behind a reverse proxy (nginx, Caddy, HAProxy). Then run it
on a local port without TLS and enable `trust_proxy_headers` so that rate
limiting uses the real client address from `X-Forwarded-For`.

## Testing

* `go test -race ./...` – configuration precedence and validation, leaderboard
  ordering and persistence, token signing/expiry/replay, API flows (including
  rejection of bad names, implausible scores, replays, oversized bodies and
  unknown fields), security headers, gzip/ETag, path traversal, rate limiter,
  redirect handler, and the seccomp BPF program (interpreted in the test).
* `node --test tests/js/*.test.mjs` – the browser game engine: 7-bag, rotation
  tables, gravity curve, wall collisions, hard drop scoring, Tetrox + perfect
  clear scoring, level progression, T-spin detection, garbage game over, hold,
  difficulty score multiplier.
* `make test` runs both, plus `go vet` and a `gofmt` check.
