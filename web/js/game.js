// Core game rules: board, movement, SRS rotation, gravity, lock delay,
// scoring, levels, garbage. Pure logic; rendering, audio and input live
// elsewhere and react to events emitted through `onEvent`.

import { Bag, BOX_SIZE, kicksFor, ROTATIONS } from './pieces.js';

export const COLS = 10;
export const ROWS = 22; // the top HIDDEN rows are above the visible field
export const HIDDEN = 2;
export const VISIBLE_ROWS = ROWS - HIDDEN;

const MAX_LOCK_RESETS = 15;
export const CLEAR_DELAY_MS = 420;

const LINE_POINTS = [0, 100, 300, 500, 800];
const TSPIN_POINTS = [400, 800, 1200, 1600];
const MINI_POINTS = [100, 200, 400];
const PERFECT_POINTS = [0, 800, 1200, 1800, 2000];

/**
 * Seconds per row of gravity at a level. A smooth exponential curve from one
 * row per second at level 1 to ~80 rows per second at level 30, scaled by
 * the difficulty's gravity multiplier.
 */
export function secondsPerRow(level, multiplier = 1) {
  return Math.max(1 / 1200, Math.pow(0.86, level - 1) / multiplier);
}

export class Game {
  /**
   * @param {object} o
   * @param {object} o.difficulty   difficulty from /api/config
   * @param {number} o.startLevel
   * @param {number} o.totalLevels
   * @param {number} [o.softDropFactor] gravity multiplier while soft dropping (0 = instant)
   * @param {function} [o.onEvent]  (type, data) => void
   * @param {function} [o.rng]
   */
  constructor(o) {
    this.diff = o.difficulty;
    this.startLevel = o.startLevel || 1;
    this.totalLevels = o.totalLevels || 30;
    this.softDropFactor = o.softDropFactor ?? 20;
    this.onEvent = o.onEvent || (() => {});
    this.rng = o.rng || Math.random;

    this.board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    this.bag = new Bag(this.rng);
    this.piece = null;
    this.holdType = null;
    this.holdUsed = false;

    this.score = 0;
    this.lines = 0;
    this.level = this.startLevel;
    this.combo = -1;
    this.b2b = false;
    this.timeMs = 0;
    this.stats = { pieces: 0, singles: 0, doubles: 0, triples: 0, quads: 0, tspins: 0, maxCombo: 0, perfect: 0 };

    this.state = 'ready'; // ready | playing | clearing | over
    this.gravityAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.lowestY = 0;
    this.softDrop = false;
    this.lastAction = null;
    this.lastKick = 0;
    this.clearRows = [];
    this.clearTimer = 0;
    this.garbageTimer = 0;
    this.garbageHole = Math.floor(this.rng() * COLS);
  }

  emit(type, data = {}) {
    try {
      this.onEvent(type, data);
    } catch (e) {
      console.error('event handler failed', type, e);
    }
  }

  // ----------------------------------------------------------------- setup

  start() {
    for (let i = 0; i < (this.diff.start_garbage_rows || 0); i++) this.pushGarbageRow();
    this.state = 'playing';
    this.spawn();
  }

  get previewCount() {
    return this.diff.preview_count ?? 5;
  }

  get queue() {
    return this.bag.peek(this.previewCount);
  }

  get speed() {
    return secondsPerRow(this.level, this.diff.gravity_multiplier || 1);
  }

  // ------------------------------------------------------------- geometry

  cells(p = this.piece, dx = 0, dy = 0, rot = p.rot) {
    return ROTATIONS[p.type][rot].map(([cx, cy]) => [p.x + cx + dx, p.y + cy + dy]);
  }

  isFree(x, y) {
    return x >= 0 && x < COLS && y < ROWS && (y < 0 || this.board[y][x] === null);
  }

  fits(p, dx = 0, dy = 0, rot = p.rot) {
    return this.cells(p, dx, dy, rot).every(([x, y]) => this.isFree(x, y));
  }

  onGround() {
    return this.piece && !this.fits(this.piece, 0, 1);
  }

  dropDistance(p = this.piece) {
    let d = 0;
    while (this.fits(p, 0, d + 1)) d++;
    return d;
  }

  ghostY() {
    return this.piece ? this.piece.y + this.dropDistance() : 0;
  }

  /** Fractional extra fall (0..1) used by the renderer for smooth motion. */
  fallProgress() {
    if (this.state !== 'playing' || !this.piece || this.onGround()) return 0;
    const spr = this.currentSpr();
    return spr <= 1000 / 60 ? 0 : Math.min(1, this.gravityAcc / spr);
  }

  // --------------------------------------------------------------- spawn

  spawn(type = this.bag.next()) {
    const size = BOX_SIZE[type];
    const p = { type, rot: 0, x: Math.floor((COLS - size) / 2), y: 0 };
    if (type === 'O') p.x = 4;
    if (!this.fits(p)) {
      this.piece = p;
      this.gameOver('block-out');
      return;
    }
    if (this.fits(p, 0, 1)) p.y++;
    this.piece = p;
    this.gravityAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.lowestY = p.y;
    this.lastAction = null;
    this.emit('spawn', { type, queue: this.queue });
  }

  // -------------------------------------------------------------- actions

  canAct() {
    return this.state === 'playing' && this.piece;
  }

  /** Lock-delay "move reset": moving or rotating on the ground restarts the timer (limited). */
  resetLock() {
    if (this.lockResets < MAX_LOCK_RESETS) {
      this.lockTimer = 0;
      this.lockResets++;
    }
  }

  move(dx) {
    if (!this.canAct() || !this.fits(this.piece, dx, 0)) return false;
    this.piece.x += dx;
    this.lastAction = 'move';
    if (this.onGround()) this.resetLock();
    this.emit('move', { dx });
    return true;
  }

  rotate(dir) {
    if (!this.canAct()) return false;
    const p = this.piece;
    if (p.type === 'O') {
      this.emit('rotate', { dir, kicked: false });
      return true;
    }
    const to = (p.rot + (dir === 2 ? 2 : dir > 0 ? 1 : 3)) % 4;
    const kicks = kicksFor(p.type, p.rot, to);
    for (let i = 0; i < kicks.length; i++) {
      const [kx, ky] = kicks[i];
      if (this.fits(p, kx, ky, to)) {
        p.x += kx;
        p.y += ky;
        p.rot = to;
        this.lastAction = 'rotate';
        this.lastKick = i;
        if (p.y > this.lowestY) {
          this.lowestY = p.y;
          this.lockResets = 0;
        }
        if (this.onGround()) this.resetLock();
        this.emit('rotate', { dir, kicked: i > 0 });
        return true;
      }
    }
    return false;
  }

  setSoftDrop(on) {
    if (on && !this.softDrop && this.canAct()) this.emit('softDrop');
    this.softDrop = on;
  }

  hardDrop() {
    if (!this.canAct()) return;
    const from = this.cells();
    const d = this.dropDistance();
    this.piece.y += d;
    if (d > 0) this.lastAction = 'drop';
    this.addScore(2 * d);
    this.emit('hardDrop', { distance: d, from, to: this.cells(), type: this.piece.type });
    this.lock();
  }

  hold() {
    if (!this.canAct() || this.holdUsed || this.diff.hold_allowed === false) return false;
    const cur = this.piece.type;
    const held = this.holdType;
    this.holdType = cur;
    this.holdUsed = true;
    this.emit('hold', { type: cur });
    this.spawn(held || this.bag.next());
    this.holdUsed = true;
    return true;
  }

  // --------------------------------------------------------------- update

  currentSpr() {
    const spr = this.speed * 1000;
    if (!this.softDrop) return spr;
    if (this.softDropFactor <= 0) return 0;
    return Math.min(spr, Math.max(1000 / 120, spr / this.softDropFactor));
  }

  update(dt) {
    if (this.state === 'over' || this.state === 'ready') return;
    this.timeMs += dt;

    const gi = (this.diff.garbage_interval_sec || 0) * 1000;
    if (gi > 0) {
      this.garbageTimer += dt;
      if (this.garbageTimer >= gi) {
        this.garbageTimer -= gi;
        this.addGarbage(1);
        if (this.state === 'over') return;
      }
    }

    if (this.state === 'clearing') {
      this.clearTimer -= dt;
      if (this.clearTimer <= 0) this.finishClear();
      return;
    }
    if (!this.piece) return;

    const spr = this.currentSpr();
    this.gravityAcc += dt;
    let moved = 0;
    while (this.gravityAcc >= spr && moved < ROWS) {
      if (!this.fits(this.piece, 0, 1)) {
        this.gravityAcc = 0;
        break;
      }
      this.gravityAcc -= spr;
      this.piece.y++;
      moved++;
      this.lastAction = 'fall';
      if (this.softDrop) this.addScore(1);
      if (this.piece.y > this.lowestY) {
        this.lowestY = this.piece.y;
        this.lockResets = 0;
      }
      if (spr === 0) this.gravityAcc = 0;
    }

    if (this.onGround()) {
      this.gravityAcc = 0;
      this.lockTimer += dt;
      const delay = this.diff.lock_delay_ms ?? 500;
      if (this.lockTimer >= delay) this.lock();
    } else {
      this.lockTimer = 0;
    }
  }

  // ----------------------------------------------------------------- lock

  addScore(base) {
    this.score += Math.round(base * (this.diff.score_multiplier || 1));
  }

  detectTSpin() {
    const p = this.piece;
    if (p.type !== 'T' || this.lastAction !== 'rotate') return null;
    const cx = p.x + 1;
    const cy = p.y + 1;
    const occ = (x, y) => !this.isFree(x, y) || y < 0;
    const tl = occ(cx - 1, cy - 1);
    const tr = occ(cx + 1, cy - 1);
    const bl = occ(cx - 1, cy + 1);
    const br = occ(cx + 1, cy + 1);
    if (tl + tr + bl + br < 3) return null;
    const front = [
      [tl, tr],
      [tr, br],
      [bl, br],
      [tl, bl],
    ][p.rot];
    if ((front[0] && front[1]) || this.lastKick === 4) return 'full';
    return 'mini';
  }

  lock() {
    const p = this.piece;
    const cells = this.cells();
    const tspin = this.detectTSpin();
    for (const [x, y] of cells) if (y >= 0) this.board[y][x] = p.type;
    this.stats.pieces++;
    this.piece = null;
    this.holdUsed = false;

    if (cells.every(([, y]) => y < HIDDEN)) {
      this.emit('lock', { cells, type: p.type });
      this.gameOver('lock-out');
      return;
    }

    const rows = [];
    for (let y = 0; y < ROWS; y++) if (this.board[y].every((c) => c !== null)) rows.push(y);
    const n = rows.length;
    this.emit('lock', { cells, type: p.type, cleared: n });

    // ---- scoring
    let base = 0;
    if (tspin === 'full') base = TSPIN_POINTS[n];
    else if (tspin === 'mini') base = MINI_POINTS[Math.min(n, 2)];
    else base = LINE_POINTS[n];

    const difficult = n === 4 || (tspin && n > 0);
    let b2bApplied = false;
    if (n > 0) {
      if (difficult && this.b2b) {
        base *= 1.5;
        b2bApplied = true;
      }
      this.b2b = difficult;
    }
    let points = base * this.level;
    if (n > 0) {
      this.combo++;
      if (this.combo > 0) points += 50 * this.combo * this.level;
      this.stats.maxCombo = Math.max(this.stats.maxCombo, this.combo);
    } else {
      this.combo = -1;
    }

    // Perfect clear: nothing left after removing the full rows.
    let perfect = false;
    if (n > 0) {
      perfect = this.board.every((row, y) => rows.includes(y) || row.every((c) => c === null));
      if (perfect) {
        points += PERFECT_POINTS[n] * this.level;
        this.stats.perfect++;
      }
    }
    const before = this.score;
    this.addScore(points);

    if (tspin) this.stats.tspins++;
    if (n) this.stats[['', 'singles', 'doubles', 'triples', 'quads'][n]]++;

    if (n > 0 || tspin) {
      this.emit('clear', {
        rows, lines: n, tspin, b2b: b2bApplied, combo: this.combo, perfect,
        points: this.score - before, type: p.type,
      });
    }

    if (n > 0) {
      this.clearRows = rows;
      this.clearTimer = CLEAR_DELAY_MS;
      this.state = 'clearing';
      this.lines += n;
      const newLevel = Math.min(this.totalLevels, this.startLevel + Math.floor(this.lines / this.diff.lines_per_level));
      if (newLevel > this.level) {
        this.level = newLevel;
        this.emit('levelUp', { level: newLevel });
      }
    } else {
      this.spawn();
    }
  }

  finishClear() {
    const rows = new Set(this.clearRows);
    const kept = this.board.filter((_, y) => !rows.has(y));
    while (kept.length < ROWS) kept.unshift(Array(COLS).fill(null));
    this.board = kept;
    this.clearRows = [];
    this.state = 'playing';
    this.emit('collapse', {});
    this.spawn();
  }

  // -------------------------------------------------------------- garbage

  pushGarbageRow() {
    if (this.rng() < 0.3) this.garbageHole = Math.floor(this.rng() * COLS);
    const overflow = this.board[0].some((c) => c !== null);
    this.board.shift();
    const row = Array(COLS).fill('G');
    row[this.garbageHole] = null;
    this.board.push(row);
    return !overflow;
  }

  addGarbage(n) {
    for (let i = 0; i < n; i++) {
      if (!this.pushGarbageRow()) {
        this.gameOver('garbage');
        return;
      }
    }
    if (this.piece && !this.fits(this.piece)) {
      if (this.fits(this.piece, 0, -n)) this.piece.y -= n;
      else {
        this.gameOver('garbage');
        return;
      }
    }
    // Clearing animation rows shift up too.
    this.clearRows = this.clearRows.map((y) => y - n);
    this.emit('garbage', { rows: n });
  }

  // ------------------------------------------------------------ game over

  gameOver(reason) {
    if (this.state === 'over') return;
    this.state = 'over';
    this.emit('gameOver', { reason, score: this.score, lines: this.lines, level: this.level });
  }

  /** Height of the stack in rows (0..VISIBLE_ROWS), used for danger effects. */
  stackHeight() {
    for (let y = 0; y < ROWS; y++) if (this.board[y].some((c) => c !== null)) return ROWS - y;
    return 0;
  }
}
