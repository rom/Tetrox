# Tetrox – Usage

## Playing

1. Open the server address in a browser (e.g. `https://game.example.com` or
   `http://localhost:8080`).
2. Pick a **difficulty** – Super Easy, Easy, Normal, Hard, Super Hard or
   Insane – and optionally a **start level**.
3. Press **PLAY** (or Enter). After a 3-2-1 countdown the first piece falls.
4. Move and rotate pieces to complete rows. Every few lines you reach the next
   level: faster pieces, a new song, new colours.
5. When the stack reaches the top the game is over. If your score makes the
   top 10 of that difficulty you are asked for your name.

The screen layout:

* **Left** – hold slot, score, level (with progress to the next level), lines,
  play time, best score for the selected difficulty, difficulty badge.
* **Centre** – the well, with the ghost piece showing where the current piece
  will land.
* **Right** – next pieces and the title of the current level's song.
* **Top right** – music on/off, fullscreen, pause.

See [design.md](design.md) for the full rules and scoring.

## Controls

| Action | Default keys |
|--------|--------------|
| Move left / right | ← / → (or J / L) – hold to auto-repeat |
| Soft drop | ↓ (or K) – hold |
| Hard drop | Space (or I) |
| Rotate clockwise | ↑ (or X) |
| Rotate counter-clockwise | Z (or Left Ctrl) |
| Rotate 180° | A |
| Hold | C (or Left Shift) |
| Pause / resume | Esc (or P) |
| Restart | F2 |
| Toggle music | M |

In menus: Enter starts a game on the title screen, Esc goes back.

**Touch devices** show on-screen buttons (hold, left, soft drop, right, rotate
left, rotate right, drop). In portrait they sit below the board; in landscape
they split into two thumb clusters at the left and right screen edges (moving
and hold on the left, rotating and dropping on the right). They can be forced
on or off in the settings.

The layout adapts to the screen: phones in portrait show hold, score and the
next pieces in a row above the board so the board can use the full width;
tablets and desktops show them beside the board; on low landscape screens the
top bar shrinks to floating buttons. Rotating the device re-lays the game out
immediately, also mid-game.

The game pauses automatically when you switch tabs or the window loses focus.

## Settings

Open **⚙ Settings** from the title screen or the pause menu. Everything is
saved in your browser immediately.

### Controls

* **Key bindings** – every action has two slots. Click a slot, press the new
  key. Backspace/Delete clears the slot. A key assigned to another action is
  removed there automatically; remaining conflicts are marked red.
* **Auto-shift delay (DAS)** – how long you hold left/right before the piece
  starts sliding (40–400 ms).
* **Auto-repeat rate (ARR)** – time between slide steps (0 = instantly to the
  wall).
* **Soft drop speed** – gravity multiplier while holding down (0 = instant).
* **Touch controls** – automatic, always, never.

### Graphics

* **Theme** – Neon Night, Aurora, Synth Sunset, Deep Ocean, Candy Pop, Retro
  Arcade, Monochrome, High Contrast (colour-blind friendly, with symbols).
* **Block style** – theme default, glossy, glass, neon glow, flat, pixel bevel,
  outlined.
* **Background** – changes every level, or fixed: aurora, starfield, synthwave
  grid, bokeh, waves, plain gradient.
* **Piece colours** – a colour picker per piece; "Reset colours" restores the
  theme colours.
* Toggles: ghost piece, grid lines, particles, screen shake, smooth movement,
  reduced motion.

### Audio

Master, music and effects volume; music and effects on/off; show the song
title. "Test sound" plays a sample effect.

### Gameplay

Your player name (pre-filled when you enter a highscore).

**Reset to defaults** restores every setting except your name.

## High scores

**🏆 High scores** shows the top 10 (configurable) for each difficulty, plus an
"All" tab merging every difficulty. Columns: rank, name, score, lines, level
reached, play time and date. Your newest entry is highlighted.

Scores are only accepted for games started while the server was reachable
(each game gets a signed, single-use session token). If the server cannot be
reached the game says "playing offline" – you can still play, but scores are
not saved.

## Running the server

```bash
tetrox                                   # http://0.0.0.0:8080, data in ./data
```

```bash
tetrox -port 3000                        # different port
```

```bash
tetrox -config /etc/tetrox/tetrox.json   # use a config file; flags still override it
```

```bash
tetrox -help                             # list all options
```

All options are described in [configuration.md](configuration.md);
installation as a hardened system service in
[installation.md](installation.md).

### Signals

| Signal | Effect |
|--------|--------|
| `SIGHUP` (`systemctl reload tetrox`) | Reload the TLS certificate and key |
| `SIGTERM` / `SIGINT` | Graceful shutdown (open requests finish, up to `shutdown_timeout`) |

### Health check

`GET /healthz` returns `200 ok` – use it for load balancers and monitoring.

### Managing the highscore file

Scores live in `<data_dir>/scores.json` (one list per difficulty). To reset
the lists, stop the service and delete or edit the file:

```bash
sudo systemctl stop tetrox
```

```bash
sudo rm /var/lib/tetrox/scores.json
```

```bash
sudo systemctl start tetrox
```

Back it up like any other file; it is replaced atomically, so copying it
while the server runs is safe.

### Logs

```bash
journalctl -u tetrox -f
```

Example lines:

```
level=INFO msg="sandbox applied" sandbox.user=tetrox sandbox.landlock_abi=7 sandbox.seccomp_denied_syscalls=69 ...
level=INFO msg=listening addr=[::]:443 scheme=https
level=INFO msg="new highscore" name="Ann" score=48210 difficulty=hard rank=2
level=INFO msg="TLS certificate reloaded"
```
