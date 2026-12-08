# Tetrox – Security and Hardening

Tetrox is an Internet-facing service, so it is built with defence in depth:
several independent layers each limit what an attacker could do if another
layer fails. None of them needs root after start-up, and all of them can be
used together.

```
 ┌───────────────────────────── kernel / host ─────────────────────────────┐
 │ SELinux type enforcement (tetrox_t)  or  AppArmor profile                │
 │ ┌────────────────────────── systemd sandbox ───────────────────────────┐ │
 │ │ dedicated user · no new privileges · read-only OS · private /tmp,   │ │
 │ │ /dev · syscall filter · namespace/realtime/address-family limits   │ │
 │ │ ┌──────────────────── in-process sandbox ─────────────────────────┐ │ │
 │ │ │ zero capabilities · Landlock (fs + net) · seccomp denylist       │ │ │
 │ │ │ ┌──────────────── application ────────────────────────────────┐ │ │ │
 │ │ │ │ memory-safe Go · strict input validation · CSP · rate limits │ │ │ │
 │ │ │ └─────────────────────────────────────────────────────────────┘ │ │ │
 │ │ └─────────────────────────────────────────────────────────────────┘ │ │
 │ └─────────────────────────────────────────────────────────────────────┘ │
 └─────────────────────────────────────────────────────────────────────────┘
```

## 1. Application layer

* **Memory-safe language, minimal dependencies** – Go standard library only;
  no third-party modules, no cgo. Static binary, built with `-trimpath`.
* **No filesystem access while serving** – the web client is embedded and
  served from memory. The only files touched at runtime are the highscore
  file (atomic replace), ACME challenge files and the TLS certificate on
  reload.
* **Strict input handling** – JSON bodies are limited to 8 KiB, must have the
  right content type, unknown fields are rejected; difficulty ids, levels and
  scores are range-checked; names are normalised and restricted to a safe
  character set; ACME tokens must match `[A-Za-z0-9_-]`.
* **Replay-proof sessions** – HMAC-SHA256 signed, single-use, time-limited
  tokens bound to difficulty and start level (see
  [architecture.md](architecture.md#game-sessions-and-score-validation)).
* **Rate limiting** – per-IP token bucket on all API endpoints (default
  5 req/s, burst 20) with a hard cap on tracked clients.
* **HTTP timeouts and limits** – header, read, write and idle timeouts and a
  16 KiB header limit against slow-loris attacks.
* **TLS** – TLS 1.2+ (or 1.3 only), forward-secret AEAD suites only, hybrid
  post-quantum key exchange (X25519MLKEM768) preferred, HSTS, HTTP→HTTPS
  redirect, hot certificate reload.

### Browser security headers

| Header | Value / effect |
|--------|----------------|
| `Content-Security-Policy` | `default-src 'none'`; scripts, styles, images, fonts, fetches only from `'self'`; no inline code, no `eval`; `frame-ancestors 'none'`, `base-uri 'none'`, `form-action 'none'` |
| `Strict-Transport-Security` | `max-age=31536000` when serving HTTPS |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` (clickjacking) |
| `Referrer-Policy` | `no-referrer` |
| `Cross-Origin-Opener-Policy` / `-Embedder-Policy` / `-Resource-Policy` | `same-origin` / `require-corp` / `same-origin` – cross-origin isolation |
| `Permissions-Policy` | camera, microphone, geolocation, sensors, payment, USB … disabled |

The client never inserts untrusted data as HTML (only `textContent`), so even
a stored malicious name could not execute script.

## 2. In-process sandbox (`internal/harden`)

Applied right after the listening sockets are opened and before the first
request is served. Every protection is applied to **all threads** of the Go
runtime (`syscall.AllThreadsSyscall`, seccomp TSYNC).

| Protection | What it does | Flag / config |
|------------|--------------|---------------|
| User switch | When started as root: drop supplementary groups, `setgid`, `setuid` to `-user`; verifies root cannot be regained | `-user`, `-group` |
| No new privileges | `PR_SET_NO_NEW_PRIVS`: setuid binaries and file capabilities can never grant privileges | `-no-new-privs` |
| Not dumpable | `PR_SET_DUMPABLE=0`: no core dumps, no ptrace by same-uid processes | always |
| Capabilities | Clears the bounding set (when permitted), ambient, inheritable, permitted and effective sets. `CAP_NET_BIND_SERVICE` is only held while binding | `-drop-caps` |
| Landlock (filesystem) | Only these paths are accessible: data directory (read/write/create/remove/truncate files), TLS certificate directories and ACME webroot (read-only), cgroup files for the Go runtime (read-only). Everything else – `/etc`, `/home`, `/proc/<other>`, `/usr`, `/dev` … – is denied, as is executing anything | `-landlock` |
| Landlock (network, ABI ≥ 4) | All further TCP `bind()` and `connect()` calls are denied: the process cannot open new ports or make outbound connections (no SSRF, no reverse shells) | `-landlock` |
| Landlock (scoping, ABI ≥ 6) | Cannot signal processes or connect to abstract UNIX sockets outside its domain | `-landlock` |
| seccomp-BPF | Kills the process on a foreign syscall ABI; denies x32 syscalls; returns `EPERM` for ~70 syscalls a game server never needs: `execve(at)`, `fork`, `ptrace`, `process_vm_*`, mount family, `chroot`, `pivot_root`, `unshare`, `setns`, namespace-creating `clone` flags (`clone3` → `ENOSYS`), module loading, `kexec`, `bpf`, `perf_event_open`, `userfaultfd`, `io_uring_*`, keyrings, clock/hostname changes, `iopl`/`ioperm`, `personality`, `open_by_handle_at`, all `set*id`/`setgroups` and `capset` | `-seccomp` |

The result is logged at start:

```
msg="sandbox applied" sandbox.user=tetrox sandbox.no_new_privs=true sandbox.caps_dropped=true
    sandbox.landlock_abi=7 sandbox.landlock_net=true sandbox.seccomp_denied_syscalls=69
```

If a protection cannot be applied the server **refuses to start** (fail
closed) and tells you which flag disables it. Missing Landlock support in an
old kernel is the only exception: it is logged as a warning.

## 3. systemd sandbox (`deploy/systemd/tetrox.service`)

Highlights of the unit (see comments in the file for every directive):

* `User=tetrox`, `NoNewPrivileges=yes`, `SecureBits=noroot-locked`,
  `RestrictSUIDSGID=yes`, `RemoveIPC=yes`, `UMask=0077`.
* `AmbientCapabilities=CAP_NET_BIND_SERVICE` and
  `CapabilityBoundingSet=CAP_NET_BIND_SERVICE` – the only capability ever
  available; the binary drops it after binding.
* `ProtectSystem=strict` (whole OS read-only), `StateDirectory=tetrox` (the
  only writable path), `ProtectHome`, `PrivateTmp`, `PrivateDevices`,
  `PrivateMounts`, `PrivateIPC`, `DevicePolicy=closed`.
* `NoExecPaths=/` + `ExecPaths=` the tetrox binary (and `kill` for reload).
* `ProtectKernelTunables/Modules/Logs`, `ProtectClock`, `ProtectHostname`,
  `ProtectControlGroups`, `ProtectProc=invisible`, `ProcSubset=pid`.
* `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`, `RestrictNamespaces`,
  `RestrictRealtime`, `LockPersonality`, `MemoryDenyWriteExecute`.
* `SystemCallArchitectures=native`,
  `SystemCallFilter=@system-service @sandbox ~@privileged ~@resources`
  (+ `capset`, needed so the binary can drop its own capabilities).
* Resource limits: `MemoryMax=256M`, `TasksMax=64`, `LimitNOFILE`, `LimitCORE=0`.
* `ExecStartPre` validates the configuration before start.

Check the exposure score with:

```bash
systemd-analyze security tetrox.service
```

## 4. Mandatory access control

### SELinux (`deploy/selinux/`)

A reference-policy module confines the daemon in its own domain:

| Type | Label on | tetrox_t may |
|------|----------|--------------|
| `tetrox_exec_t` | `/usr/local/bin/tetrox` | entrypoint (`init_daemon_domain`) |
| `tetrox_etc_t` | `/etc/tetrox` | read |
| `tetrox_cert_t` | `/etc/tetrox/tls` | read (private type: other services cannot read the key) |
| `tetrox_var_lib_t` | `/var/lib/tetrox` | manage files and directories |
| `tetrox_acme_t` | `/var/lib/tetrox-acme` | read |
| `tetrox_port_t` | 8080, 8443 (configurable) | `name_bind`; `http_port_t` (80/443) is also allowed |

Everything else – executing programs, outbound connections, reading other
services' files – is denied by the kernel even if all other layers failed.
Install with `deploy/selinux/install.sh` (see
[installation.md](installation.md#selinux)).

### AppArmor (`deploy/apparmor/`)

For Debian/Ubuntu/SUSE: a profile for `/usr/local/bin/tetrox` that allows TCP
sockets, read access to `/etc/tetrox/**` and `/var/lib/tetrox-acme/**`,
read/write to `/var/lib/tetrox/**`, the capabilities needed at start-up, and
explicitly denies `ptrace`, `mount` and execution of any program. Local
additions go in `/etc/apparmor.d/local/usr.local.bin.tetrox`.

## 5. Operational recommendations

* Use real certificates (`scripts/letsencrypt.sh`) and keep
  `security.strict_require_tls=true` in production so that a configuration
  mistake can never serve plain HTTP.
* Keep `trust_proxy_headers=false` unless Tetrox is only reachable through a
  reverse proxy – otherwise clients could spoof their IP for the rate limiter.
* Set `session_secret_file` (≥ 16 random bytes, readable only by root:tetrox
  `0640`) if you restart often and do not want running games to lose the
  ability to submit scores.
* Watch the journal: `journalctl -u tetrox -f`; with `log.format=json` logs can
  be shipped to a SIEM directly.
* The highscore list is inherently forgeable by a determined player (the game
  runs in their browser). The server-side checks make it inconvenient, not
  impossible. Treat the leaderboard as entertainment.

## Threat model summary

| Threat | Mitigation |
|--------|-----------|
| XSS via player names | strict name charset, `textContent` rendering, CSP without inline scripts |
| Clickjacking | `frame-ancestors 'none'`, `X-Frame-Options: DENY` |
| Leaderboard spam / replay | single-use signed tokens, plausibility checks, rate limiting |
| Resource exhaustion | timeouts, body/header limits, rate limiter cap, systemd `MemoryMax`/`TasksMax` |
| Remote code execution in the server | memory-safe Go; if it still happened: no exec (seccomp, Landlock, systemd, SELinux), no new sockets or outbound connections (Landlock net, SELinux), no capabilities, read-only filesystem except the score file |
| Privilege escalation | non-root user, no capabilities, no_new_privs, seccomp blocks set*id/capset/namespaces/bpf/io_uring/userfaultfd/modules |
| Eavesdropping / MITM | TLS 1.2+/1.3, HSTS, HTTP→HTTPS redirect |
| Key theft by other services | `tetrox_cert_t`, `root:tetrox 0640` key files |
