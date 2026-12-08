// Animated full-screen backgrounds. Each level gets its own colour palette
// and (in "auto" mode) a different visual style; style changes crossfade.

import { ROTATIONS, PIECE_TYPES, mulberry32 } from './pieces.js';

const STYLES = ['aurora', 'starfield', 'grid', 'bokeh', 'waves'];

export class Background {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.time = 0;
    this.hue = 230;
    this.targetHue = 230;
    this.sat = 70;
    this.style = 'aurora';
    this.prevStyle = null;
    this.fade = 1;
    this.danger = 0;
    this.pulse = 0;
    this.motion = 1;
    this.scale = 0.5; // render at reduced resolution, the content is soft anyway
    this.stars = [];
    this.bokeh = [];
    this.shapes = [];
    this.seed(1);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = Math.max(1, Math.floor(window.innerWidth * this.scale));
    const h = Math.max(1, Math.floor(window.innerHeight * this.scale));
    this.canvas.width = w;
    this.canvas.height = h;
    this.w = w;
    this.h = h;
  }

  seed(level) {
    const r = mulberry32(level * 7919 + 13);
    this.stars = Array.from({ length: 220 }, () => ({
      x: r() * 2 - 1, y: r() * 2 - 1, z: r() * 0.9 + 0.1, tw: r() * Math.PI * 2,
    }));
    this.bokeh = Array.from({ length: 36 }, () => ({
      x: r(), y: r(), r: 0.02 + r() * 0.09, vx: (r() - 0.5) * 0.01, vy: -0.004 - r() * 0.012,
      h: r() * 80 - 40, a: 0.05 + r() * 0.12,
    }));
    this.shapes = Array.from({ length: 10 }, () => ({
      type: PIECE_TYPES[Math.floor(r() * 7)], rot: Math.floor(r() * 4), x: r(), y: r(),
      s: 0.02 + r() * 0.035, vy: 0.004 + r() * 0.01, spin: (r() - 0.5) * 0.3, a: r() * Math.PI * 2,
      h: r() * 120 - 60,
    }));
  }

  /**
   * Configure for a level and theme.
   * @param {number} level
   * @param {object} theme  resolved theme (bgHue, bgSat)
   * @param {string} mode   background setting: auto or a style name
   */
  configure(level, theme, mode) {
    this.targetHue = ((theme.bgHue ?? 230) + (level - 1) * 29) % 360;
    this.sat = theme.bgSat ?? 70;
    let style = mode === 'auto' ? STYLES[(level - 1) % STYLES.length] : mode;
    if (!STYLES.includes(style) && style !== 'plain') style = 'aurora';
    if (style !== this.style) {
      this.prevStyle = this.style;
      this.style = style;
      this.fade = 0;
    }
    this.seed(level);
  }

  /** Short flash of energy (line clears, level ups). */
  kick(amount = 1) {
    this.pulse = Math.min(1.5, this.pulse + amount);
  }

  render(dt) {
    const step = (dt / 1000) * this.motion;
    this.time += step * (1 + this.danger * 0.8 + this.pulse * 1.5);
    this.pulse *= Math.pow(0.15, dt / 1000);
    // shortest-path hue interpolation
    let dh = ((this.targetHue - this.hue + 540) % 360) - 180;
    this.hue = (this.hue + dh * Math.min(1, dt / 900) + 360) % 360;
    this.fade = Math.min(1, this.fade + dt / 1200);

    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    this.drawBase();
    if (this.prevStyle && this.fade < 1) {
      ctx.globalAlpha = 1 - this.fade;
      this.drawStyle(this.prevStyle);
    }
    ctx.globalAlpha = this.prevStyle && this.fade < 1 ? this.fade : 1;
    this.drawStyle(this.style);
    ctx.globalAlpha = 1;
    this.drawShapes();
    this.drawVignette();
  }

  col(dh, s, l, a = 1) {
    const sat = this.sat === 0 ? 0 : Math.min(100, s);
    return `hsla(${(this.hue + dh + 360) % 360}, ${sat}%, ${l}%, ${a})`;
  }

  drawBase() {
    const { ctx, w, h } = this;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, this.col(-20, this.sat * 0.6, 7));
    g.addColorStop(0.6, this.col(10, this.sat * 0.7, 10 + this.pulse * 4));
    g.addColorStop(1, this.col(40, this.sat * 0.8, 14 + this.pulse * 6));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    if (this.danger > 0.01) {
      const d = ctx.createRadialGradient(w / 2, 0, 0, w / 2, 0, h);
      d.addColorStop(0, `rgba(255, 30, 60, ${0.25 * this.danger * (0.7 + 0.3 * Math.sin(this.time * 6))})`);
      d.addColorStop(1, 'rgba(255, 30, 60, 0)');
      ctx.fillStyle = d;
      ctx.fillRect(0, 0, w, h);
    }
  }

  drawStyle(style) {
    switch (style) {
      case 'aurora': return this.drawAurora();
      case 'starfield': return this.drawStars();
      case 'grid': return this.drawGrid();
      case 'bokeh': return this.drawBokeh();
      case 'waves': return this.drawWaves();
      default: return undefined;
    }
  }

  drawAurora() {
    const { ctx, w, h, time: t } = this;
    const base = ctx.globalAlpha;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 4; i++) {
      const y0 = h * (0.25 + i * 0.12);
      const g = ctx.createLinearGradient(0, y0 - h * 0.25, 0, y0 + h * 0.25);
      g.addColorStop(0, this.col(i * 35, 90, 55, 0));
      g.addColorStop(0.5, this.col(i * 35, 90, 55, (0.16 + this.pulse * 0.08) * base));
      g.addColorStop(1, this.col(i * 35, 90, 55, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += w / 40) {
        const nx = x / w;
        const y = y0 + Math.sin(nx * 6 + t * (0.3 + i * 0.1) + i) * h * 0.06 +
          Math.sin(nx * 13 - t * 0.5 + i * 2) * h * 0.03;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  drawStars() {
    const { ctx, w, h, time: t } = this;
    const base = ctx.globalAlpha;
    const cx = w / 2;
    const cy = h / 2;
    for (const s of this.stars) {
      s.z -= 0.0025 * (1 + this.pulse * 6 + this.danger * 2) * this.motion;
      if (s.z <= 0.02) s.z += 1;
      const k = 0.5 / s.z;
      const x = cx + s.x * w * k * 0.5;
      const y = cy + s.y * h * k * 0.5;
      if (x < 0 || x > w || y < 0 || y > h) continue;
      const size = Math.max(0.4, (1 - s.z) * 2.2);
      const a = (1 - s.z) * (0.6 + 0.4 * Math.sin(t * 3 + s.tw));
      ctx.fillStyle = this.col(s.tw * 20, 40, 85, a * base);
      ctx.fillRect(x, y, size, size);
    }
  }

  drawGrid() {
    const { ctx, w, h, time: t } = this;
    const base = ctx.globalAlpha;
    const horizon = h * 0.55;
    // sun
    const sun = ctx.createRadialGradient(w / 2, horizon, 0, w / 2, horizon, h * 0.35);
    sun.addColorStop(0, this.col(40, 100, 65, 0.55 * base));
    sun.addColorStop(1, this.col(40, 100, 65, 0));
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = this.col(0, 100, 65, 0.35 * base);
    ctx.lineWidth = 1;
    ctx.beginPath();
    const off = (t * 0.6) % 1;
    for (let i = 0; i < 18; i++) {
      const z = (i + 1 - off) / 18;
      const y = horizon + (h - horizon) * z * z;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    for (let i = -12; i <= 12; i++) {
      ctx.moveTo(w / 2 + i * w * 0.012, horizon);
      ctx.lineTo(w / 2 + i * w * 0.14, h);
    }
    ctx.stroke();
  }

  drawBokeh() {
    const { ctx, w, h } = this;
    const base = ctx.globalAlpha;
    ctx.globalCompositeOperation = 'lighter';
    const m = Math.min(w, h);
    for (const b of this.bokeh) {
      b.x += b.vx * 0.016 * this.motion * (1 + this.pulse);
      b.y += b.vy * 0.016 * this.motion * (1 + this.pulse * 2);
      if (b.y < -0.15) b.y = 1.15;
      if (b.x < -0.15) b.x = 1.15;
      if (b.x > 1.15) b.x = -0.15;
      const x = b.x * w;
      const y = b.y * h;
      const r = b.r * m * 1.6;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, this.col(b.h, 90, 65, b.a * base * (1 + this.pulse)));
      g.addColorStop(0.7, this.col(b.h, 90, 60, b.a * 0.5 * base));
      g.addColorStop(1, this.col(b.h, 90, 60, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  drawWaves() {
    const { ctx, w, h, time: t } = this;
    const base = ctx.globalAlpha;
    for (let i = 0; i < 6; i++) {
      const y0 = h * (0.45 + i * 0.1);
      ctx.fillStyle = this.col(i * 12 - 20, 80, 30 + i * 6, 0.22 * base);
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += w / 50) {
        const nx = x / w;
        ctx.lineTo(x, y0 + Math.sin(nx * (4 + i) + t * (0.6 + i * 0.15)) * h * 0.03 +
          Math.cos(nx * 9 - t * 0.7) * h * 0.012);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();
    }
  }

  drawShapes() {
    const { ctx, w, h } = this;
    const m = Math.min(w, h);
    ctx.lineWidth = 1;
    for (const s of this.shapes) {
      s.y -= s.vy * 0.016 * this.motion;
      s.a += s.spin * 0.016 * this.motion;
      if (s.y < -0.15) {
        s.y = 1.15;
        s.x = Math.random();
      }
      const size = s.s * m;
      ctx.save();
      ctx.translate(s.x * w, s.y * h);
      ctx.rotate(s.a);
      ctx.fillStyle = this.col(s.h, 80, 70, 0.05);
      ctx.strokeStyle = this.col(s.h, 80, 75, 0.12);
      for (const [cx, cy] of ROTATIONS[s.type][s.rot]) {
        ctx.fillRect((cx - 1.5) * size, (cy - 1.5) * size, size * 0.92, size * 0.92);
        ctx.strokeRect((cx - 1.5) * size, (cy - 1.5) * size, size * 0.92, size * 0.92);
      }
      ctx.restore();
    }
  }

  drawVignette() {
    const { ctx, w, h } = this;
    const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}
