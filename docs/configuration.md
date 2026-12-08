# Tetrox – Configuration Reference

Tetrox is configured with, in increasing order of precedence:

1. built-in defaults,
2. a JSON file given with `-config FILE` (or the `TETROX_CONFIG` environment
   variable),
3. command line flags.

Only the keys you want to change need to be present in the file. Unknown keys
are rejected, so typos are caught. Durations are strings like `"15s"`, `"2m"`,
`"12h"` (a plain number means seconds).

Useful commands:

```bash
tetrox -help                                  # all flags with their effective defaults
```

```bash
tetrox -config /etc/tetrox/tetrox.json -check-config   # validate and exit
```

```bash
tetrox -config /etc/tetrox/tetrox.json -dump-config    # print the merged configuration
```

Full examples: [`configs/tetrox.example.json`](../configs/tetrox.example.json)
(production) and [`configs/tetrox.dev.json`](../configs/tetrox.dev.json)
(development).

## `server`

| Key | Flag | Default | Description |
|-----|------|---------|-------------|
| `listen` | `-listen` | `""` | Address to bind; empty = all interfaces. `127.0.0.1` behind a proxy, `::` for IPv6 |
| `port` | `-port` | `8080` | **Network port** of the game (HTTP or HTTPS) |
| `http_redirect_port` | `-http-redirect-port` | `0` | With TLS: also listen here and redirect to HTTPS (typically `80`); `0` disables |
| `read_header_timeout` | – | `5s` | Time allowed to send request headers |
| `read_timeout` | `-read-timeout` | `15s` | Time allowed to read the whole request |
| `write_timeout` | `-write-timeout` | `30s` | Time allowed to write the response |
| `idle_timeout` | `-idle-timeout` | `2m` | Keep-alive idle timeout |
| `shutdown_timeout` | – | `10s` | Grace period for open requests on SIGTERM |
| `max_header_bytes` | – | `16384` | Maximum request header size |
| `max_body_bytes` | – | `8192` | Maximum API request body (≥ 512) |
| `trust_proxy_headers` | `-trust-proxy` | `false` | Use `X-Forwarded-For` / `X-Real-IP` as client address. **Only** behind a trusted reverse proxy |
| `cache_max_age` | – | `1h` | Reserved for cache tuning of static assets |

## `tls`

HTTPS is enabled when both `cert` and `key` are set.

| Key | Flag | Default | Description |
|-----|------|---------|-------------|
| `cert` | `-tls-cert` | `""` | PEM certificate chain (leaf first) |
| `key` | `-tls-key` | `""` | PEM private key (ECDSA or RSA) |
| `min_version` | `-tls-min-version` | `"1.2"` | `"1.2"` or `"1.3"` |
| `hsts` | `-hsts` | `true` | Send `Strict-Transport-Security` over HTTPS |
| `hsts_max_age` | – | `31536000` | HSTS max-age in seconds |
| `acme_webroot` | `-acme-webroot` | `""` | Serve `/.well-known/acme-challenge/<token>` from `<dir>/.well-known/acme-challenge/` (for `certbot --webroot`) |

Send `SIGHUP` (`systemctl reload tetrox`) to reload the certificate.

## `storage`

| Key | Flag | Default | Description |
|-----|------|---------|-------------|
| `data_dir` | `-data-dir` | `./data` | Directory for persistent data; created (0750) if missing |
| `scores_file` | `-scores-file` | `scores.json` | Highscore file, relative to `data_dir` unless absolute |

## `game`

| Key | Flag | Default | Description |
|-----|------|---------|-------------|
| `title` | `-title` | `"Tetrox"` | Title shown in the browser |
| `levels` | `-levels` | `30` | Number of levels, 25–99 |
| `max_start_level` | `-max-start-level` | `15` | Highest selectable start level |
| `top_n` | `-top` | `10` | Entries per highscore list (1–100) |
| `max_name_length` | `-max-name-length` | `16` | Maximum player name length (3–32) |
| `default_difficulty` | `-difficulty` | `"normal"` | Difficulty preselected for new players |
| `session_max_age` | – | `12h` | Longest game that can still submit a score |
| `motd` | `-motd` | `""` | Message of the day on the title screen |
| `difficulties` | – | six built-in | List of difficulty objects, see below |

### Difficulty objects

Replacing `difficulties` replaces the whole list, so copy the defaults from
the example file and edit them. You can add your own (e.g. `"marathon"`) – the
menu and the highscore tabs adapt automatically.

| Key | Range | Description |
|-----|-------|-------------|
| `id` | `[a-z0-9-]`, ≤ 32 chars, unique | Identifier (used in the API and the score file) |
| `name` | non-empty | Display name |
| `description` | | Shown on the difficulty card |
| `gravity_multiplier` | (0, 20] | Falling speed factor (1 = standard curve) |
| `lines_per_level` | 1–100 | Lines needed to advance one level |
| `lock_delay_ms` | 0–5000 | Grace time after landing |
| `preview_count` | 0–6 | Pieces shown in the next queue |
| `ghost_allowed` | bool | Whether the landing shadow may be shown |
| `hold_allowed` | bool | Whether the hold slot is available |
| `start_garbage_rows` | 0–12 | Garbage rows at game start |
| `garbage_interval_sec` | ≥ 0 | A garbage row rises every N seconds (0 = never) |
| `score_multiplier` | (0, 10] | Applied to all points |
| `color` | CSS colour | Accent colour in menus |

## `security`

| Key | Flag | Default | Description |
|-----|------|---------|-------------|
| `landlock` | `-landlock` | `true` | Landlock filesystem/network sandbox |
| `seccomp` | `-seccomp` | `true` | seccomp syscall denylist |
| `drop_capabilities` | `-drop-caps` | `true` | Drop all capabilities after binding |
| `no_new_privs` | `-no-new-privs` | `true` | `PR_SET_NO_NEW_PRIVS` (forced on when Landlock or seccomp is enabled) |
| `user` | `-user` | `""` | When started as root: switch to this user after binding. Not needed (and blocked by the syscall filter) under the provided systemd unit, which starts as `tetrox` |
| `group` | `-group` | `""` | Group for `user` (default: the user's primary group) |
| `rate_limit_per_sec` | `-rate-limit` | `5` | API requests per second per client IP |
| `rate_limit_burst` | `-rate-burst` | `20` | Burst size per client IP |
| `session_secret_file` | `-session-secret-file` | `""` | File with ≥ 16 bytes of secret for signing game tokens; random per start when empty |
| `strict_require_tls` | – | `false` | Refuse to start without TLS |

Generate a session secret:

```bash
head -c 32 /dev/urandom | base64 | sudo install -m 0640 -o root -g tetrox /dev/stdin /etc/tetrox/session.key
```

## `log`

| Key | Flag | Default | Description |
|-----|------|---------|-------------|
| `level` | `-log-level` | `info` | `debug`, `info`, `warn`, `error` |
| `format` | `-log-format` | `text` | `text` (logfmt) or `json` |
| `access_log` | `-access-log` | `true` | One line per HTTP request |

Logs go to standard error (the journal under systemd).

## Other flags

| Flag | Description |
|------|-------------|
| `-config FILE` | Configuration file (also `$TETROX_CONFIG`) |
| `-check-config` | Validate and exit (used by `ExecStartPre`) |
| `-dump-config` | Print the effective configuration as JSON and exit |
| `-version` | Print the version and exit |

## Examples

Change the port:

```bash
tetrox -port 9000
```

HTTPS on 8443 with a redirect from 8080:

```bash
tetrox -port 8443 -http-redirect-port 8080 -tls-cert tls/cert.pem -tls-key tls/key.pem
```

A 50-level server with a top 20, JSON logs and a greeting:

```bash
tetrox -config /etc/tetrox/tetrox.json -levels 50 -top 20 -log-format json -motd "Friday tournament!"
```

Running as root without systemd, dropping to `nobody` after binding port 443:

```bash
sudo tetrox -port 443 -tls-cert /etc/tetrox/tls/cert.pem -tls-key /etc/tetrox/tls/key.pem -user nobody -data-dir /var/lib/tetrox
```

(The data directory must be writable by that user.)

## Player settings (browser)

Per-player settings are stored in the browser's `localStorage`, not on the
server: key bindings, DAS/ARR, soft drop speed, theme, block style,
background, custom piece colours, ghost/grid/particles/shake/smooth movement,
reduced motion, volumes, music/effects on/off, song title display, touch
controls, chosen difficulty and start level, and the player name. See
[usage.md](usage.md#settings).
