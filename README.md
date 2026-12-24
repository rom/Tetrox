# Tetrox

A falling-block puzzle game for the web browser, served by a single hardened
Go binary. Steer the falling pieces, complete rows to clear them and score
points, and survive as long as you can – the game is over when the stack
reaches the top.

* **30 levels** (configurable 25–99), each with its own procedurally composed
  **music**, colour palette and animated background
* **Six difficulties**: Super Easy, Easy, Normal, Hard, Super Hard, Insane
* **Top‑10 highscore list** per difficulty, with replay-proof session tokens
* High-quality canvas graphics: glossy/glass/neon/pixel block styles,
  particles, shockwaves, smooth motion, 8 themes, custom colours
* Synthesized **sound effects** and music via Web Audio – no asset files
* **Settings**: key rebinding, DAS/ARR, themes, colours, volumes, reduced
  motion, touch controls
* **English and Swedish**: follows the browser, or pick a flag in the top right
  corner
* Modern rules: SRS rotation with wall kicks, 7-bag, hold, ghost, lock delay,
  T-spins, combos, back-to-back, perfect clears
* Configuration via **command line** and/or **JSON config file** (port, TLS,
  levels, difficulties, limits …)
* **Hardened for Linux**: Landlock (filesystem + network), seccomp-BPF,
  capability dropping, no_new_privs, privilege drop, hardened systemd unit,
  SELinux policy module, AppArmor profile, strict CSP and security headers
* TLS with hot reload; scripts for **self-signed** and **Let's Encrypt**
  certificates (certbot or acme.sh, automatic renewal)

## Screenshots

![Title screen with difficulty selection](docs/images/title.jpg)

![Gameplay: hold, next queue, ghost piece and level music](docs/images/gameplay.jpg)

| Line clear: Tetrox, back-to-back and combo | Sunset theme with neon blocks |
| :---: | :---: |
| ![Line clear effects](docs/images/line-clear.jpg) | ![Sunset theme](docs/images/theme-sunset.jpg) |
| **Settings: key bindings** | **Settings: graphics and themes** |
| ![Key binding settings](docs/images/settings-controls.jpg) | ![Graphics settings](docs/images/settings-graphics.jpg) |

| Top‑10 highscores | Phone layout with touch controls |
| :---: | :---: |
| ![Highscore list](docs/images/highscores.jpg) | <img src="docs/images/mobile.jpg" alt="Mobile layout" width="300"> |

## Quick start

```bash
make run
```

Then open <http://localhost:8080>. Without make:

```bash
CGO_ENABLED=0 go build -o bin/tetrox ./cmd/tetrox && ./bin/tetrox -port 8080
```

Production install as a hardened systemd service:

```bash
make build && sudo ./scripts/install.sh --selinux   # or --apparmor
```

```bash
sudo ./scripts/letsencrypt.sh -d game.example.com -e you@example.com -c standalone
```

```bash
sudo systemctl enable --now tetrox
```

## Documentation

| Document | Contents |
|----------|----------|
| [docs/usage.md](docs/usage.md) | Playing, controls, settings, highscores, running the server |
| [docs/installation.md](docs/installation.md) | Building, installing, systemd, certificates, SELinux, AppArmor, proxies, troubleshooting |
| [docs/configuration.md](docs/configuration.md) | Every configuration key and command line flag |
| [docs/design.md](docs/design.md) | Game rules, scoring, levels, difficulties, visual and audio design |
| [docs/architecture.md](docs/architecture.md) | Components, API, data flow, storage, testing |
| [docs/security.md](docs/security.md) | Hardening layers and threat model |

## Development

```bash
make test     # go vet + gofmt check + Go tests (-race) + JavaScript engine tests
```

The web client lives in `web/` as plain ES modules (no build step) and is
embedded into the binary at compile time. Open `http://localhost:8080/?debug`
to expose the app state as `window.__tetrox` for scripted UI testing.

## License

GPL-3.0 – see [LICENSE](LICENSE).
