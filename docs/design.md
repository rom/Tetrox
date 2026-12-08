# Tetrox – Game Design

Tetrox is an original falling-block puzzle game. Pieces made of four squares
fall into a well that is 10 cells wide and 20 cells high. The player moves and
rotates each piece before it lands. A completely filled row disappears and
scores points; the game ends when the stack reaches the top of the well.

## Core rules

| Topic | Rule |
|-------|------|
| Board | 10 × 20 visible cells plus 2 hidden rows above, where new pieces appear |
| Pieces | The seven four-cell shapes I, O, T, S, Z, J, L |
| Randomiser | "7-bag": every group of seven pieces contains each shape once – no long droughts |
| Rotation | Clockwise, counter-clockwise and 180°, with SRS-style wall kicks, so pieces can be rotated against walls and into tight gaps |
| Gravity | One row per second on level 1, ~80 rows per second on level 30 (exponential curve `0.86^(level-1)` seconds per row), scaled by the difficulty |
| Soft drop | Holding *down* multiplies gravity (default 20×, configurable, or instant) |
| Hard drop | Drops the piece instantly and locks it |
| Lock delay | A landed piece can still be moved/rotated for the difficulty's lock delay; each move resets the timer, at most 15 times per piece (prevents infinite stalling) |
| Hold | Store the current piece and take it out later, once per piece (disabled on *Insane*) |
| Ghost | An outline shows where the piece will land (not available on *Super Hard* and *Insane*) |
| Next queue | 1–6 upcoming pieces depending on difficulty |
| Game over | A new piece cannot be placed (block out), a piece locks entirely above the visible field (lock out) or rising garbage pushes blocks off the top |

## Scoring

Points for clears are multiplied by the current level, then by the
difficulty's score multiplier.

| Action | Points × level |
|--------|----------------|
| Single / Double / Triple | 100 / 300 / 500 |
| **Tetrox** (four rows at once) | 800 |
| T-Spin (no lines / single / double / triple) | 400 / 800 / 1200 / 1600 |
| Mini T-Spin (no lines / single / double) | 100 / 200 / 400 |
| Back-to-back Tetrox or T-Spin clear | × 1.5 |
| Combo (consecutive clearing pieces) | + 50 × combo count |
| Perfect clear (board empty afterwards) | + 800 / 1200 / 1800 / 2000 for 1–4 lines |
| Soft drop / hard drop | 1 / 2 per row (not multiplied by level) |

A T-spin is detected with the common three-corner rule: the last action was a
rotation of a T piece and at least three of the four cells diagonal to its
centre are occupied. It is a full T-spin when both "front" corners are filled
(or the last, largest wall kick was used), otherwise a mini.

## Levels

There are **30 levels** by default (configurable from 25 to 99). The player
advances one level every `lines_per_level` cleared lines. Each level:

* falls faster (gravity curve above),
* has **its own music** – a different procedurally composed song,
* has its own colour palette and, in automatic mode, background style,
* is announced with a banner showing the level and the song title.

After the last level the game continues at maximum speed ("MAX") so that a
game always ends with a game over and every score is comparable.

Players may start on any level up to `max_start_level` (default 15).

## Difficulties

Six difficulties are built in; all values can be changed and new difficulties
added in the configuration file.

| | Super Easy | Easy | Normal | Hard | Super Hard | Insane |
|---|---|---|---|---|---|---|
| Gravity multiplier | 0.35 | 0.6 | 1.0 | 1.5 | 2.2 | 3.5 |
| Lines per level | 12 | 10 | 10 | 8 | 8 | 6 |
| Lock delay | 1000 ms | 750 ms | 500 ms | 400 ms | 300 ms | 200 ms |
| Next previews | 5 | 5 | 4 | 3 | 2 | 1 |
| Ghost piece | ✔ | ✔ | ✔ | ✔ | – | – |
| Hold | ✔ | ✔ | ✔ | ✔ | ✔ | – |
| Garbage rows at start | 0 | 0 | 0 | 2 | 4 | 6 |
| Rising garbage | – | – | – | – | every 45 s | every 20 s |
| Score multiplier | ×0.5 | ×0.75 | ×1 | ×1.5 | ×2 | ×3 |

Garbage rows are grey and have one hole; consecutive rows usually share the
hole column so that they can be dug out efficiently.

Each difficulty has its own top‑10 list; an "All" view merges them (scores are
already weighted by the multiplier).

## Visual design

The look is "neon glass": dark, deep backgrounds, glowing saturated pieces,
frosted translucent panels.

* **Blocks** are pre-rendered sprites in seven styles: *glossy* (gradient,
  bevel and gloss highlight), *glass*, *neon glow*, *flat*, *pixel bevel*
  (retro) and *outlined* (dark fill, bright border and a per-piece symbol so
  shapes can be told apart without colour).
* **Themes**: Neon Night, Aurora, Synth Sunset, Deep Ocean, Candy Pop,
  Retro Arcade, Monochrome and High Contrast (colour-blind-friendly
  Okabe–Ito palette with symbols). Every piece colour can be overridden.
* **Backgrounds**: aurora curtains, warp starfield, synthwave grid with a
  sun, bokeh lights and layered waves, all tinted per level, with slowly
  drifting tetromino silhouettes and a vignette. Style changes crossfade.
  The background reacts to the game: it pulses on line clears and level ups,
  speeds up and glows red when the stack is dangerously high.
* **Animations**:
  * smooth sub-row falling and eased horizontal movement,
  * lock darkening while the lock delay runs out and a white flash on lock,
  * hard-drop light trails, landing dust and a springy board "bump",
  * line clears: rows flash white, blocks shrink from the centre outwards,
    sparks and confetti burst in the piece colours, then the rows above fall
    down with an ease-in animation,
  * big clears (Tetrox, T-spin double+, perfect clear) add shockwave rings
    and screen shake,
  * floating labels ("TETROX!", "T-SPIN DOUBLE", "BACK-TO-BACK", "3 COMBO",
    "+1,350"),
  * level-up banner with the song title and a fountain of sparks,
  * danger state: pulsing red glow at the top of the well and around the
    board,
  * game over: a grey wash rises through the stack,
  * 3-2-1-GO countdown, animated score counter, bouncing title letters.
* **Reduced motion**: honours `prefers-reduced-motion` on first start and can
  be toggled in the settings (no shake, no interpolation, near-static
  background, shorter countdown).
* **Responsive**: `layout()` in `main.js` computes the largest board cell
  that fits and picks one of three arrangements (body classes):
  * *classic* – hold and stats left of the board, next queue right of it,
    with narrower panels (`.compact`) when that gives a bigger board;
  * *strip* (`.strip`, portrait phones under 600 px) – hold | stats | next in
    one row above the board, so the board gets almost the full width; the
    renderer then draws hold/next horizontally;
  * *thumb clusters* (`.touch-side`, touch screens in landscape) – the touch
    buttons move to the left and right screen edges and the board gets the
    full height; on low screens (`.short`) the top bar floats as well.

  Menus adapt too: the high-score table drops columns on narrow screens and
  the title screen compacts on low landscape screens.

## Audio design

All audio is synthesized in real time with the Web Audio API – there are no
audio files.

* **Music**: every level has a different song, generated deterministically
  from the level number with a seeded random generator. Key, mode (major,
  minor, dorian, phrygian, lydian, mixolydian, harmonic minor, pentatonic…),
  tempo (≈92 BPM at level 1 rising to ≈170 BPM), chord progression, bass
  pattern, arpeggio, drum pattern and the lead melody (built from motifs with
  repetition and variation) all vary per level. Instruments use detuned
  oscillators, filter envelopes, a feedback delay and a convolution reverb
  with a generated impulse response. Higher levels are denser and brighter.
  Songs loop seamlessly and crossfade on level change. When the stack gets
  high the mix becomes brighter and tenser.
* **Sound effects**: move, rotate, soft drop, hard drop (punchy thump), lock,
  hold, line clears (1–4 lines escalate; combos raise the pitch; back-to-back
  adds an octave layer), T-spin, level up fanfare, game over phrase, garbage
  rumble, countdown, menu clicks and a highscore jingle. Rapid effects are
  throttled to avoid fatigue.
* Separate master, music and effects volumes; music and effects can be
  switched off; `M` toggles music in game. Audio starts on the first click or
  key press (browser autoplay policy).

## Controls

Default keys (all rebindable, two keys per action):

| Action | Keys |
|--------|------|
| Move left / right | ← / → or J / L |
| Soft drop | ↓ or K |
| Hard drop | Space or I |
| Rotate clockwise | ↑ or X |
| Rotate counter-clockwise | Z or Left Ctrl |
| Rotate 180° | A |
| Hold | C or Left Shift |
| Pause | Esc or P |
| Restart | F2 |
| Toggle music | M |

Horizontal auto-repeat uses DAS (delay before repeating, default 150 ms) and
ARR (repeat interval, default 33 ms, 0 = instantly to the wall); both are
adjustable. The game pauses automatically when the window loses focus.

## Accessibility

High-contrast theme with shape symbols, full key remapping, reduced-motion
mode, adjustable auto-repeat, keyboard-navigable menus with visible focus,
ARIA labels and live regions for score and announcements.
