// Board, preview and effects rendering on <canvas>.
//
// Block sprites are pre-rendered per (colour, style, size) into offscreen
// canvases, so each frame is mostly drawImage calls. Particles and floating
// text live on a full-screen overlay canvas so they can fly outside the
// board.

import { COLS, ROWS, HIDDEN, VISIBLE_ROWS, CLEAR_DELAY_MS } from './game.js';
import { ROTATIONS } from './pieces.js';
import { N_, locale, t as tr } from './i18n.js';

// Floating label by number of rows cleared.
const CLEARS = ['', N_('SINGLE'), N_('DOUBLE'), N_('TRIPLE'), 'TETROX!'];

// ------------------------------------------------------------ colour utils

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function shade(hex, amt) {
  // amt in -1..1: negative darkens, positive lightens
  const [r, g, b] = hexToRgb(hex);
  const f = (c) => Math.round(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt);
  return `rgb(${f(r)}, ${f(g)}, ${f(b)})`;
}

function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInCubic = (t) => t * t * t;

// Symbols for the "outlined" style so pieces are distinguishable without colour.
const GLYPHS = { I: 'bar', O: 'square', T: 'tri', S: 'dot', Z: 'cross', J: 'ring', L: 'diamond', G: 'none' };

// --------------------------------------------------------------- sprites

class SpriteCache {
  constructor() {
    this.map = new Map();
  }

  get(color, style, size, type) {
    const key = `${color}|${style}|${size}|${style === 'outline' ? type : ''}`;
    let c = this.map.get(key);
    if (!c) {
      c = makeBlock(color, style, size, type);
      if (this.map.size > 400) this.map.clear();
      this.map.set(key, c);
    }
    return c;
  }
}

/** Pad around each sprite so glows are not clipped. */
const PAD = 0.3;

function makeBlock(color, style, size, type) {
  const pad = Math.ceil(size * PAD);
  const c = document.createElement('canvas');
  c.width = c.height = size + pad * 2;
  const x = c.getContext('2d');
  x.translate(pad, pad);
  const s = size;
  const inset = Math.max(1, s * 0.04);
  const r = s * 0.16;

  switch (style) {
    case 'flat': {
      roundRect(x, inset, inset, s - inset * 2, s - inset * 2, r * 0.6);
      x.fillStyle = color;
      x.fill();
      x.strokeStyle = shade(color, -0.25);
      x.lineWidth = Math.max(1, s * 0.05);
      x.stroke();
      break;
    }
    case 'glass': {
      roundRect(x, inset, inset, s - inset * 2, s - inset * 2, r);
      const g = x.createLinearGradient(0, 0, s, s);
      g.addColorStop(0, rgba(color, 0.65));
      g.addColorStop(1, rgba(color, 0.28));
      x.fillStyle = g;
      x.fill();
      x.lineWidth = Math.max(1, s * 0.07);
      x.strokeStyle = shade(color, 0.35);
      x.stroke();
      x.save();
      x.clip();
      x.fillStyle = 'rgba(255,255,255,0.28)';
      x.beginPath();
      x.moveTo(0, 0);
      x.lineTo(s * 0.75, 0);
      x.lineTo(0, s * 0.75);
      x.closePath();
      x.fill();
      x.restore();
      break;
    }
    case 'neon': {
      x.shadowColor = color;
      x.shadowBlur = s * 0.35;
      roundRect(x, inset * 2, inset * 2, s - inset * 4, s - inset * 4, r);
      x.fillStyle = rgba(color, 0.22);
      x.fill();
      x.lineWidth = Math.max(1.5, s * 0.09);
      x.strokeStyle = color;
      x.stroke();
      x.shadowBlur = 0;
      x.lineWidth = Math.max(1, s * 0.03);
      x.strokeStyle = 'rgba(255,255,255,0.75)';
      x.stroke();
      break;
    }
    case 'pixel': {
      const b = Math.max(2, Math.round(s * 0.14));
      x.fillStyle = color;
      x.fillRect(0, 0, s, s);
      x.fillStyle = shade(color, 0.45);
      x.beginPath();
      x.moveTo(0, 0); x.lineTo(s, 0); x.lineTo(s - b, b); x.lineTo(b, b); x.lineTo(b, s - b); x.lineTo(0, s);
      x.closePath();
      x.fill();
      x.fillStyle = shade(color, -0.45);
      x.beginPath();
      x.moveTo(s, s); x.lineTo(0, s); x.lineTo(b, s - b); x.lineTo(s - b, s - b); x.lineTo(s - b, b); x.lineTo(s, 0);
      x.closePath();
      x.fill();
      x.fillStyle = shade(color, 0.15);
      x.fillRect(b * 1.6, b * 1.6, s * 0.18, s * 0.18);
      x.strokeStyle = 'rgba(0,0,0,0.5)';
      x.lineWidth = 1;
      x.strokeRect(0.5, 0.5, s - 1, s - 1);
      break;
    }
    case 'outline': {
      roundRect(x, inset, inset, s - inset * 2, s - inset * 2, r * 0.5);
      x.fillStyle = shade(color, -0.55);
      x.fill();
      x.lineWidth = Math.max(2, s * 0.12);
      x.strokeStyle = color;
      x.stroke();
      drawGlyph(x, GLYPHS[type] || 'none', s, color);
      break;
    }
    default: {
      // glossy
      roundRect(x, inset, inset, s - inset * 2, s - inset * 2, r);
      const g = x.createLinearGradient(0, 0, 0, s);
      g.addColorStop(0, shade(color, 0.3));
      g.addColorStop(0.5, color);
      g.addColorStop(1, shade(color, -0.35));
      x.fillStyle = g;
      x.fill();
      x.save();
      x.clip();
      // inner bevel
      x.lineWidth = s * 0.12;
      x.strokeStyle = 'rgba(255,255,255,0.25)';
      x.beginPath();
      x.moveTo(inset, s - inset);
      x.lineTo(inset, inset);
      x.lineTo(s - inset, inset);
      x.stroke();
      x.strokeStyle = 'rgba(0,0,0,0.28)';
      x.beginPath();
      x.moveTo(s - inset, inset);
      x.lineTo(s - inset, s - inset);
      x.lineTo(inset, s - inset);
      x.stroke();
      // gloss
      const gl = x.createLinearGradient(0, 0, 0, s * 0.55);
      gl.addColorStop(0, 'rgba(255,255,255,0.55)');
      gl.addColorStop(1, 'rgba(255,255,255,0.02)');
      x.fillStyle = gl;
      roundRect(x, s * 0.14, s * 0.1, s * 0.72, s * 0.38, s * 0.14);
      x.fill();
      x.restore();
      roundRect(x, inset, inset, s - inset * 2, s - inset * 2, r);
      x.lineWidth = Math.max(1, s * 0.035);
      x.strokeStyle = shade(color, -0.5);
      x.stroke();
    }
  }
  return c;
}

function drawGlyph(x, glyph, s, color) {
  x.save();
  x.translate(s / 2, s / 2);
  x.fillStyle = color;
  x.strokeStyle = color;
  x.lineWidth = Math.max(1.5, s * 0.08);
  const k = s * 0.17;
  x.beginPath();
  switch (glyph) {
    case 'bar': x.fillRect(-k * 1.3, -k * 0.35, k * 2.6, k * 0.7); break;
    case 'square': x.fillRect(-k, -k, k * 2, k * 2); break;
    case 'tri': x.moveTo(0, -k * 1.2); x.lineTo(k * 1.1, k); x.lineTo(-k * 1.1, k); x.closePath(); x.fill(); break;
    case 'dot': x.arc(0, 0, k, 0, Math.PI * 2); x.fill(); break;
    case 'cross': x.moveTo(-k, -k); x.lineTo(k, k); x.moveTo(k, -k); x.lineTo(-k, k); x.stroke(); break;
    case 'ring': x.arc(0, 0, k, 0, Math.PI * 2); x.stroke(); break;
    case 'diamond': x.moveTo(0, -k * 1.2); x.lineTo(k * 1.2, 0); x.lineTo(0, k * 1.2); x.lineTo(-k * 1.2, 0); x.closePath(); x.fill(); break;
    default: break;
  }
  x.restore();
}

// --------------------------------------------------------------- renderer

export class Renderer {
  /**
   * @param {object} o
   * @param {HTMLCanvasElement} o.board
   * @param {HTMLCanvasElement} o.hold
   * @param {HTMLCanvasElement} o.next
   * @param {HTMLCanvasElement} o.fx
   * @param {HTMLElement} o.stage      element shaken on impacts
   * @param {() => object} o.getSettings
   */
  constructor(o) {
    this.o = o;
    this.boardCtx = o.board.getContext('2d');
    this.holdCtx = o.hold.getContext('2d');
    this.nextCtx = o.next.getContext('2d');
    this.fxCtx = o.fx.getContext('2d');
    this.sprites = new SpriteCache();
    this.theme = null;
    this.cell = 30;
    this.pw = 4.4; // side panel width in cells (classic layout)
    this.hud = { strip: false, k: 1, w: 0, holdH: 0, nextH: 0 }; // set by resize()
    this.dpr = 1;

    this.particles = [];
    this.texts = [];
    this.rings = [];
    this.trails = [];
    this.lockFlash = []; // {cells, t}
    this.collapse = null; // {shifts:[], t}
    this.shake = 0;
    this.bump = 0;
    this.bumpV = 0;
    this.visX = null;
    this.overT = 0;
    this.lastClearRows = [];
    this.time = 0;
  }

  setTheme(theme) {
    this.theme = theme;
    this.sprites = new SpriteCache();
  }

  get settings() {
    return this.o.getSettings();
  }

  /** Size canvases for the given cell size (CSS pixels). */
  /**
   * Size all canvases.
   * @param {number} cell  board cell size in CSS px
   * @param {object} [o]
   * @param {number} [o.pw=4.4]      side panel width in cells (classic layout)
   * @param {boolean} [o.strip]      phone portrait: hold/next sit in a row above the board
   * @param {number} [o.stripCell]   preview cell size in the strip, CSS px
   * @param {number} [o.stripNext=3] next pieces shown in the strip
   */
  resize(cell, o = {}) {
    this.cell = cell;
    this.pw = o.pw || 4.4;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const set = (cv, w, h) => {
      w = Math.max(1, Math.round(w));
      h = Math.max(1, Math.round(h));
      cv.style.width = w + 'px';
      cv.style.height = h + 'px';
      cv.width = Math.round(w * this.dpr);
      cv.height = Math.round(h * this.dpr);
    };
    set(this.o.board, cell * COLS, cell * VISIBLE_ROWS);
    if (o.strip) {
      // Horizontal previews: hold shows one piece, next shows up to three.
      // First slot fits a full-size I piece, later (smaller) pieces get less room.
      const s = o.stripCell || cell * 0.5;
      const n = o.stripNext || 3;
      this.hud = { strip: true, s, n, first: s * 4.4, slot: s * 3.6, w: s * 4.4, h: s * 2.6 };
      set(this.o.hold, this.hud.w, this.hud.h);
      set(this.o.next, this.hud.first + this.hud.slot * (n - 1), this.hud.h);
    } else {
      const k = this.pw / 4.4;
      this.hud = { strip: false, k, w: cell * this.pw, holdH: cell * 3.2 * k, nextH: cell * 15 * k };
      set(this.o.hold, this.hud.w, this.hud.holdH);
      set(this.o.next, this.hud.w, this.hud.nextH);
    }
    this.resizeFx();
  }

  resizeFx() {
    const fx = this.o.fx;
    fx.width = Math.round(window.innerWidth * this.dpr);
    fx.height = Math.round(window.innerHeight * this.dpr);
    fx.style.width = window.innerWidth + 'px';
    fx.style.height = window.innerHeight + 'px';
  }

  colorOf(type) {
    return this.theme.pieces[type] || '#888888';
  }

  sprite(type, size, style = this.theme.blockStyle) {
    return this.sprites.get(this.colorOf(type), style, Math.round(size * this.dpr), type);
  }

  drawBlock(ctx, type, px, py, size, alpha = 1, style) {
    // Shrinking blocks (line-clear animation) can get smaller than one device
    // pixel: that would be a 0×0 sprite, and drawImage() throws on those.
    if (!(Math.round(size * this.dpr) >= 1)) return;
    const sp = this.sprite(type, size, style);
    const pad = (sp.width - Math.round(size * this.dpr)) / 2 / this.dpr;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    ctx.drawImage(sp, px - pad, py - pad, sp.width / this.dpr, sp.height / this.dpr);
    if (alpha !== 1) ctx.globalAlpha = 1;
  }

  /** Screen position (CSS px) of a board cell centre, for particles. */
  cellToScreen(x, y) {
    const r = this.o.board.getBoundingClientRect();
    return [r.left + (x + 0.5) * this.cell, r.top + (y - HIDDEN + 0.5) * this.cell];
  }

  // ---------------------------------------------------------------- events

  onEvent(type, d, game) {
    const s = this.settings;
    switch (type) {
      case 'spawn':
        this.visX = null;
        break;
      case 'hardDrop': {
        if (d.distance > 0 && !s.reducedMotion) {
          this.trails.push({ from: d.from, to: d.to, type: d.type, t: 0 });
          this.bumpV += Math.min(5, 1.2 + d.distance * 0.18) * 60;
        }
        if (s.particles) {
          for (const [x, y] of d.to) {
            const [sx, sy] = this.cellToScreen(x, y);
            this.burst(sx, sy + this.cell / 2, this.colorOf(d.type), 3, 120, 'dust');
          }
        }
        break;
      }
      case 'lock':
        this.lockFlash.push({ cells: d.cells, t: 0 });
        break;
      case 'clear':
        this.onClear(d, game);
        break;
      case 'collapse': {
        // Rows above cleared rows fall: animate them from their old position.
        const rows = this.lastClearRows;
        if (rows.length && !s.reducedMotion) {
          const shifts = Array(ROWS).fill(0);
          let removed = 0;
          for (let y = ROWS - 1; y >= 0; y--) {
            if (rows.includes(y)) removed++;
            else if (y + removed < ROWS) shifts[y + removed] = removed;
          }
          this.collapse = { shifts, t: 0 };
        }
        this.lastClearRows = [];
        break;
      }
      case 'levelUp':
        if (s.particles) {
          const r = this.o.board.getBoundingClientRect();
          for (let i = 0; i < 80; i++) {
            this.particles.push({
              x: r.left + Math.random() * r.width, y: r.bottom, vx: (Math.random() - 0.5) * 60,
              vy: -300 - Math.random() * 500, life: 0, max: 1.2 + Math.random(), size: 2 + Math.random() * 3,
              color: this.colorOf('IOTSZJL'[i % 7]), kind: 'spark', g: 250,
            });
          }
        }
        break;
      case 'garbage':
        if (s.shake) this.shake = Math.max(this.shake, 5);
        break;
      case 'gameOver':
        this.overT = 0.0001;
        if (s.shake) this.shake = 14;
        break;
      default:
        break;
    }
  }

  onClear(d, game) {
    const s = this.settings;
    this.lastClearRows = d.rows.slice();
    const big = d.lines >= 4 || (d.tspin && d.lines >= 2) || d.perfect;
    if (s.shake && !s.reducedMotion) this.shake = Math.max(this.shake, d.lines * 2.5 + (big ? 7 : 0));
    if (s.particles) {
      for (const y of d.rows) {
        for (let x = 0; x < COLS; x++) {
          const t = game.board[y][x];
          const [sx, sy] = this.cellToScreen(x, y);
          this.burst(sx, sy, this.colorOf(t === 'G' ? 'G' : t), big ? 7 : 4, big ? 520 : 340, 'spark');
          if (Math.random() < 0.4) this.burst(sx, sy, '#ffffff', 1, 200, 'square');
        }
      }
      if (big) {
        const r = this.o.board.getBoundingClientRect();
        const [, cy] = this.cellToScreen(0, d.rows[Math.floor(d.rows.length / 2)]);
        this.rings.push({ x: r.left + r.width / 2, y: cy, t: 0, color: this.theme.accent2 });
        this.rings.push({ x: r.left + r.width / 2, y: cy, t: -0.12, color: this.theme.accent });
      }
    }
    // Floating label
    const labels = [];
    if (d.perfect) labels.push([tr('PERFECT CLEAR'), '#ffffff']);
    if (d.tspin) labels.push([[d.tspin === 'mini' ? tr('MINI') : '', tr('T-SPIN'), d.lines ? tr(CLEARS[d.lines]) : ''].join(' ').trim(), this.colorOf('T')]);
    else if (d.lines) labels.push([tr(CLEARS[d.lines]), d.lines === 4 ? this.colorOf('I') : this.theme.text]);
    if (d.b2b) labels.push([tr('BACK-TO-BACK'), this.theme.accent2]);
    if (d.combo > 0) labels.push([tr('{n} COMBO', { n: d.combo }), this.theme.accent]);
    const r = this.o.board.getBoundingClientRect();
    const y0 = d.rows.length ? this.cellToScreen(0, d.rows[0])[1] : r.top + r.height / 2;
    labels.forEach(([text, color], i) => {
      this.texts.push({
        text, color, x: r.left + r.width / 2, y: y0 + i * this.cell * 0.9, t: 0, max: 1.4,
        size: (i === 0 ? (big ? 1.25 : 0.95) : 0.7) * this.cell,
      });
    });
    if (d.points > 0) {
      this.texts.push({
        text: `+${d.points.toLocaleString(locale())}`, color: '#ffffff', x: r.left + r.width / 2,
        y: y0 + labels.length * this.cell * 0.9, t: 0, max: 1.2, size: this.cell * 0.6,
      });
    }
  }

  burst(x, y, color, n, speed, kind) {
    if (this.particles.length > 900) return;
    for (let i = 0; i < n; i++) {
      const a = kind === 'dust' ? -Math.PI / 2 + (Math.random() - 0.5) * 2.2 : Math.random() * Math.PI * 2;
      const v = speed * (0.3 + Math.random() * 0.7);
      this.particles.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (kind === 'spark' ? 120 : 0),
        life: 0, max: kind === 'dust' ? 0.35 + Math.random() * 0.3 : 0.6 + Math.random() * 0.7,
        size: kind === 'square' ? 3 + Math.random() * 4 : 1.5 + Math.random() * 2.5,
        color, kind, g: kind === 'dust' ? 300 : 700, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12,
      });
    }
  }

  // ---------------------------------------------------------------- render

  render(game, dt) {
    const sec = dt / 1000;
    this.time += sec;
    const s = this.settings;

    // spring for the board "bump" on hard drops
    this.bumpV += -this.bump * 900 * sec - this.bumpV * 22 * sec;
    this.bump += this.bumpV * sec;
    this.shake = Math.max(0, this.shake - sec * 30);
    if (this.o.stage) {
      let tx = 0;
      let ty = Math.max(-2, Math.min(8, this.bump));
      if (this.shake > 0 && s.shake) {
        tx += (Math.random() - 0.5) * this.shake;
        ty += (Math.random() - 0.5) * this.shake;
      }
      this.o.stage.style.transform = tx || ty ? `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px)` : '';
    }

    if (game) {
      this.drawBoard(game, dt);
      this.drawHold(game);
      this.drawNext(game);
    }
    this.drawFx(sec);
  }

  drawBoard(game, dt) {
    const ctx = this.boardCtx;
    const c = this.cell;
    const s = this.settings;
    const W = c * COLS;
    const H = c * VISIBLE_ROWS;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // background
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, this.theme.board);
    bg.addColorStop(1, this.theme.board.replace(/[\d.]+\)$/, (m) => Math.min(1, parseFloat(m) + 0.12) + ')'));
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    if (s.grid) {
      ctx.strokeStyle = this.theme.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 1; x < COLS; x++) {
        ctx.moveTo(x * c + 0.5, 0);
        ctx.lineTo(x * c + 0.5, H);
      }
      for (let y = 1; y < VISIBLE_ROWS; y++) {
        ctx.moveTo(0, y * c + 0.5);
        ctx.lineTo(W, y * c + 0.5);
      }
      ctx.stroke();
    }

    // danger glow near the top
    const height = game.stackHeight();
    const danger = Math.max(0, (height - 13) / 6);
    if (danger > 0 && game.state !== 'over') {
      const g = ctx.createLinearGradient(0, 0, 0, H * 0.45);
      g.addColorStop(0, `rgba(255, 40, 70, ${0.32 * Math.min(1, danger) * (0.65 + 0.35 * Math.sin(this.time * 7))})`);
      g.addColorStop(1, 'rgba(255, 40, 70, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H * 0.45);
    }

    // collapse animation offsets
    let shiftAt = null;
    if (this.collapse) {
      this.collapse.t += dt / 140;
      if (this.collapse.t >= 1) this.collapse = null;
      else {
        const k = 1 - easeInCubic(this.collapse.t);
        shiftAt = (y) => this.collapse.shifts[y] * k;
      }
    }

    // locked cells
    const clearing = game.state === 'clearing' ? new Set(game.clearRows) : null;
    const clearP = clearing ? 1 - Math.max(0, game.clearTimer) / CLEAR_DELAY_MS : 0;
    for (let y = HIDDEN; y < ROWS; y++) {
      const row = game.board[y];
      const off = shiftAt ? shiftAt(y) : 0;
      const py = (y - HIDDEN - off) * c;
      if (clearing && clearing.has(y)) {
        this.drawClearingRow(ctx, row, py, clearP);
        continue;
      }
      for (let x = 0; x < COLS; x++) {
        const t = row[x];
        if (t !== null) this.drawBlock(ctx, t, x * c, py, c);
      }
    }

    // game over: grey wash rising from the bottom
    if (game.state === 'over' && this.overT > 0) {
      this.overT += dt / 1000;
      const p = Math.min(1, this.overT / 1.2);
      const top = H * (1 - easeOutCubic(p));
      ctx.fillStyle = 'rgba(10, 10, 20, 0.6)';
      ctx.fillRect(0, top, W, H - top);
    }

    // lock flashes
    for (const f of this.lockFlash) {
      f.t += dt / 180;
      const a = 0.55 * (1 - f.t);
      if (a <= 0) continue;
      ctx.fillStyle = `rgba(255,255,255,${a})`;
      for (const [x, y] of f.cells) if (y >= HIDDEN) ctx.fillRect(x * c, (y - HIDDEN) * c, c, c);
    }
    this.lockFlash = this.lockFlash.filter((f) => f.t < 1);

    // hard drop trails
    for (const tr of this.trails) {
      tr.t += dt / 260;
      const a = 0.5 * (1 - tr.t);
      if (a <= 0) continue;
      const cols = new Map();
      for (const [x, y] of tr.from) cols.set(x, Math.min(cols.get(x) ?? 99, y));
      const ends = new Map();
      for (const [x, y] of tr.to) ends.set(x, Math.min(ends.get(x) ?? 99, y));
      for (const [x, y0] of cols) {
        const y1 = ends.get(x);
        const top = (Math.max(HIDDEN, y0) - HIDDEN) * c;
        const bottom = (y1 - HIDDEN) * c;
        if (bottom <= top) continue;
        const g = ctx.createLinearGradient(0, top, 0, bottom);
        g.addColorStop(0, rgba(this.colorOf(tr.type), 0));
        g.addColorStop(1, rgba(this.colorOf(tr.type), a));
        ctx.fillStyle = g;
        ctx.fillRect(x * c + c * 0.12, top, c * 0.76, bottom - top);
      }
    }
    this.trails = this.trails.filter((t) => t.t < 1);

    // ghost + active piece
    const p = game.piece;
    if (p && game.state === 'playing') {
      const cells = ROTATIONS[p.type][p.rot];
      // smooth horizontal motion
      if (this.visX === null || !s.smooth || s.reducedMotion) this.visX = p.x;
      else this.visX += (p.x - this.visX) * Math.min(1, dt / 35);
      if (Math.abs(this.visX - p.x) < 0.01) this.visX = p.x;
      const fall = s.smooth && !s.reducedMotion ? game.fallProgress() : 0;

      if (s.ghost && game.diff.ghost_allowed !== false) {
        const gy = game.ghostY();
        const color = this.colorOf(p.type);
        if (gy !== p.y) {
          for (const [cx, cy] of cells) {
            const y = gy + cy - HIDDEN;
            if (y < 0) continue;
            const x = (p.x + cx) * c;
            ctx.fillStyle = rgba(color, 0.14);
            ctx.fillRect(x + 1, y * c + 1, c - 2, c - 2);
            ctx.strokeStyle = rgba(color, 0.55);
            ctx.lineWidth = Math.max(1, c * 0.06);
            ctx.strokeRect(x + c * 0.08, y * c + c * 0.08, c * 0.84, c * 0.84);
          }
        }
      }

      const lockP = game.onGround() ? Math.min(1, game.lockTimer / Math.max(1, game.diff.lock_delay_ms ?? 500)) : 0;
      for (const [cx, cy] of cells) {
        const y = p.y + cy + fall - HIDDEN;
        if (y <= -1) continue;
        const px = (this.visX + cx) * c;
        ctx.save();
        if (y < 0) {
          ctx.beginPath();
          ctx.rect(0, 0, W, H);
          ctx.clip();
        }
        this.drawBlock(ctx, p.type, px, y * c, c);
        if (lockP > 0) {
          ctx.fillStyle = `rgba(0,0,0,${lockP * 0.28})`;
          ctx.fillRect(px, y * c, c, c);
        }
        ctx.restore();
      }
    }

    // subtle inner border glow
    ctx.strokeStyle = rgba(this.theme.accent, 0.25 + Math.min(0.5, danger * 0.5));
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, W - 2, H - 2);
  }

  drawClearingRow(ctx, row, py, p) {
    const c = this.cell;
    // phase 1 (0-0.35): flash; phase 2: blocks shrink towards the row centre line
    const flash = p < 0.35 ? p / 0.35 : 1 - (p - 0.35) / 0.65;
    const shrink = p < 0.35 ? 1 : 1 - easeInCubic((p - 0.35) / 0.65);
    for (let x = 0; x < COLS; x++) {
      const t = row[x];
      if (t === null) continue;
      // blocks vanish from the centre outward
      const dist = Math.abs(x - 4.5) / 4.5;
      const k = Math.max(0, Math.min(1, shrink * 1.4 - (1 - dist) * 0.4));
      if (k <= 0) continue;
      const size = c * k;
      this.drawBlock(ctx, t, x * c + (c - size) / 2, py + (c - size) / 2, size);
    }
    ctx.fillStyle = `rgba(255,255,255,${0.85 * Math.max(0, flash)})`;
    ctx.fillRect(0, py + c * (0.5 - 0.5 * shrink), c * COLS, c * shrink);
  }

  drawPiecePreview(ctx, type, cx, cy, size, alpha = 1) {
    const cells = ROTATIONS[type][0];
    let minX = 9, maxX = -9, minY = 9, maxY = -9;
    for (const [x, y] of cells) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const w = (maxX - minX + 1) * size;
    const h = (maxY - minY + 1) * size;
    for (const [x, y] of cells) {
      this.drawBlock(ctx, type, cx - w / 2 + (x - minX) * size, cy - h / 2 + (y - minY) * size, size, alpha);
    }
  }

  drawHold(game) {
    const ctx = this.holdCtx;
    const c = this.cell;
    const h = this.hud;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const W = h.w;
    const H = h.strip ? h.h : h.holdH;
    ctx.clearRect(0, 0, W, H);
    if (game.diff.hold_allowed === false) {
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.font = `600 ${Math.round(h.strip ? h.s * 0.8 : c * 0.4 * h.k)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tr('OFF'), W / 2, H / 2);
      return;
    }
    if (!game.holdType) return;
    const alpha = game.holdUsed ? 0.3 : 1;
    if (h.strip) this.drawPiecePreview(ctx, game.holdType, W / 2, H / 2, h.s, alpha);
    else this.drawPiecePreview(ctx, game.holdType, W / 2, c * 1.6 * h.k, c * 0.82 * h.k, alpha);
  }

  drawNext(game) {
    const ctx = this.nextCtx;
    const c = this.cell;
    const h = this.hud;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (h.strip) {
      ctx.clearRect(0, 0, h.first + h.slot * (h.n - 1), h.h);
      game.queue.slice(0, h.n).forEach((t, i) => {
        const x = i === 0 ? h.first / 2 : h.first + h.slot * (i - 0.5);
        this.drawPiecePreview(ctx, t, x, h.h / 2, i === 0 ? h.s : h.s * 0.75, i === 0 ? 1 : 0.8);
      });
      return;
    }
    const k = h.k;
    ctx.clearRect(0, 0, h.w, h.nextH);
    let y = c * 1.4 * k;
    game.queue.forEach((t, i) => {
      const size = (i === 0 ? c * 0.85 : c * 0.62) * k;
      this.drawPiecePreview(ctx, t, h.w / 2, y, size, i === 0 ? 1 : 0.85);
      y += (i === 0 ? c * 2.8 : c * 2.2) * k;
    });
  }

  drawFx(sec) {
    const ctx = this.fxCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    ctx.globalCompositeOperation = 'lighter';
    for (const p of this.particles) {
      p.life += sec;
      p.vy += p.g * sec;
      p.vx *= Math.pow(0.4, sec);
      p.x += p.vx * sec;
      p.y += p.vy * sec;
      const a = Math.max(0, 1 - p.life / p.max);
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      if (p.kind === 'square') {
        p.rot += p.vr * sec;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.5 + a * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    this.particles = this.particles.filter((p) => p.life < p.max);

    for (const r of this.rings) {
      r.t += sec / 0.7;
      if (r.t <= 0) continue;
      const k = easeOutCubic(Math.min(1, r.t));
      ctx.globalAlpha = Math.max(0, 1 - r.t);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 6 * (1 - k) + 1;
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, this.cell * 14 * k, this.cell * 4 * k, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    this.rings = this.rings.filter((r) => r.t < 1);
    ctx.globalCompositeOperation = 'source-over';

    for (const t of this.texts) {
      t.t += sec;
      const p = t.t / t.max;
      if (p >= 1) continue;
      const pop = p < 0.15 ? easeOutCubic(p / 0.15) * 1.15 : 1.15 - Math.min(0.15, (p - 0.15) * 0.6);
      ctx.globalAlpha = p > 0.7 ? 1 - (p - 0.7) / 0.3 : 1;
      ctx.save();
      ctx.translate(t.x, t.y - p * this.cell * 1.4);
      ctx.scale(pop, pop);
      ctx.font = `800 ${Math.round(t.size)}px "Segoe UI", system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, t.size * 0.16);
      ctx.strokeStyle = 'rgba(0,0,0,0.65)';
      ctx.strokeText(t.text, 0, 0);
      ctx.shadowColor = t.color;
      ctx.shadowBlur = t.size * 0.5;
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, 0, 0);
      ctx.restore();
    }
    this.texts = this.texts.filter((t) => t.t < t.max);
    ctx.globalAlpha = 1;
  }

  reset() {
    this.particles = [];
    this.texts = [];
    this.rings = [];
    this.trails = [];
    this.lockFlash = [];
    this.collapse = null;
    this.overT = 0;
    this.visX = null;
    this.shake = 0;
  }
}
