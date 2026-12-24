// Tetrox audio engine.
//
// Everything here is synthesized at runtime with plain Web Audio nodes: no
// audio files, no AudioWorklets, no blob URLs (the page runs under a strict
// CSP). The module provides:
//
//   * Procedural background music: one deterministic song per level, generated
//     from a seeded PRNG (key, mode, tempo, progression, bass/arp/drum styles,
//     composed lead melody with call/response phrasing, instrument timbres).
//     Played with a lookahead scheduler on the AudioContext clock and
//     crossfaded when the level changes.
//   * Synthesized sound effects for game events, with per-effect throttling so
//     rapid-fire events (piece movement) never pile up.
//
// Signal graph (built once in unlock()):
//
//   song voices -> per-song channel buses -> per-song fade gains (dry/dly/rev)
//       dry -> musicTone(highshelf) ┐
//       dly -> musicDelay(feedback) ├-> musicSum -> musicVol -> musicDuck ┐
//       rev -> musicReverb(conv)    ┘                                    │
//   sfx voices -> sfxIn / sfx reverb sends -> sfxSum -> sfxVol ───────────┤
//                                                                         v
//                                    master -> compressor -> limiter -> destination
//
// Every public method is wrapped in try/catch: audio problems must never
// break the game.

import { N_ } from './i18n.js';

const DEFAULT_TOTAL_LEVELS = 30;
const LOOKAHEAD_SEC = 0.15; // how far ahead notes are scheduled
const TICK_MS = 25; // scheduler tick
const CROSSFADE_SEC = 1.0;

const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Deterministic 32-bit PRNG. Returns floats in [0, 1). */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash (murmur3 finalizer) so neighbouring levels get unrelated seeds. */
function hashInt(n) {
  let h = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const mod = (n, m) => ((n % m) + m) % m;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

/** Convenience wrapper around a seeded PRNG. */
function makeRandom(seed) {
  const f = mulberry32(seed);
  return {
    f,
    int: (n) => Math.floor(f() * n),
    range: (lo, hi) => lo + f() * (hi - lo),
    chance: (p) => f() < p,
    pick: (arr) => arr[Math.floor(f() * arr.length)],
    /** Weighted pick from [{w, ...}] items. */
    wpick(items) {
      const total = items.reduce((s, it) => s + it.w, 0);
      let r = f() * total;
      for (const it of items) {
        r -= it.w;
        if (r <= 0) return it;
      }
      return items[items.length - 1];
    },
  };
}

// ---------------------------------------------------------------------------
// Musical material
// ---------------------------------------------------------------------------

// `harm` is the 7-note scale used for chords; `mel` (if present) restricts the
// melody (pentatonic flavours). `avoid` lists degrees whose triads are
// diminished/augmented, which we keep out of progressions.
const SCALES = [
  { name: N_('major'), harm: [0, 2, 4, 5, 7, 9, 11], avoid: [6] },
  { name: N_('natural minor'), harm: [0, 2, 3, 5, 7, 8, 10], avoid: [1] },
  { name: N_('dorian'), harm: [0, 2, 3, 5, 7, 9, 10], avoid: [5] },
  { name: N_('phrygian'), harm: [0, 1, 3, 5, 7, 8, 10], avoid: [4] },
  { name: N_('lydian'), harm: [0, 2, 4, 6, 7, 9, 11], avoid: [3] },
  { name: N_('mixolydian'), harm: [0, 2, 4, 5, 7, 9, 10], avoid: [2] },
  { name: N_('harmonic minor'), harm: [0, 2, 3, 5, 7, 8, 11], avoid: [1, 2, 6] },
  { name: N_('major pentatonic'), harm: [0, 2, 4, 5, 7, 9, 11], mel: [0, 2, 4, 7, 9], avoid: [6] },
  { name: N_('minor pentatonic'), harm: [0, 2, 3, 5, 7, 8, 10], mel: [0, 3, 5, 7, 10], avoid: [1] },
];

// Chord progressions as 0-based scale degrees, one chord per bar.
const PROGRESSIONS = [
  [0, 5, 3, 4], [0, 3, 4, 3], [0, 4, 5, 3], [5, 3, 0, 4], [0, 6, 5, 6],
  [0, 3, 0, 4], [0, 2, 3, 4], [1, 4, 0, 0], [0, 5, 1, 4], [0, 3, 5, 4],
  [0, 0, 3, 4], [0, 1, 0, 6], [0, 3, 6, 0], [0, 1, 0, 1], [0, 1, 5, 4],
  [0, 6, 3, 0], [0, 3, 0, 3], [0, 4, 3, 0],
];

// Drum patterns (16 sixteenth steps per bar) with the energy band they suit.
const KICKS = [
  { lo: 0, hi: 0.4, p: 'x.......x.......' },
  { lo: 0, hi: 0.6, p: 'x.......x.x.....' },
  { lo: 0.2, hi: 0.8, p: 'x.....x...x.....' },
  { lo: 0.3, hi: 1, p: 'x..x..x...x..x..' },
  { lo: 0.5, hi: 1, p: 'x...x...x...x...' },
  { lo: 0.65, hi: 1, p: 'x...x...x...x.x.' },
];
const SNARES = [
  { lo: 0, hi: 0.35, p: '........x.......' },
  { lo: 0, hi: 1, p: '....x.......x...' },
  { lo: 0.4, hi: 1, p: '....x.......x..x' },
  { lo: 0.6, hi: 1, p: '....x..x....x...' },
];
const HATS = [
  { lo: 0, hi: 0.4, p: '..x...x...x...x.' },
  { lo: 0, hi: 0.75, p: 'x.x.x.x.x.x.x.x.' },
  { lo: 0.3, hi: 1, p: 'x.xxx.xxx.xxx.xx' },
  { lo: 0.5, hi: 1, p: 'xxxxxxxxxxxxxxxx' },
];

const BASS_STYLES = [
  { name: 'whole', lo: 0, hi: 0.4 },
  { name: 'half', lo: 0, hi: 0.65 },
  { name: 'walk', lo: 0, hi: 0.6 },
  { name: 'pulse8', lo: 0.2, hi: 1 },
  { name: 'syncop', lo: 0.2, hi: 1 },
  { name: 'octave', lo: 0.35, hi: 1 },
  { name: 'gallop', lo: 0.6, hi: 1 },
];

const ARP_ORDERS = {
  up: [0, 1, 2, 3],
  down: [3, 2, 1, 0],
  updown: [0, 1, 2, 3, 2, 1],
  pinky: [0, 2, 1, 2],
  broken: [0, 2, 1, 3],
  leap: [0, 3, 1, 3, 2, 3],
};

// Rhythm cells for one beat (4 sixteenths): [[onset, duration], ...].
// `e` = minimum energy at which the cell becomes available.
const RHYTHM_CELLS = [
  { w: 3, e: 0, n: [[0, 4]] },
  { w: 3, e: 0, n: [[0, 2], [2, 2]] },
  { w: 2, e: 0.15, n: [[0, 3], [3, 1]] },
  { w: 2, e: 0.35, n: [[0, 1], [1, 1], [2, 2]] },
  { w: 2, e: 0.35, n: [[0, 2], [2, 1], [3, 1]] },
  { w: 1, e: 0.6, n: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  { w: 1, e: 0.1, n: [[2, 2]] },
  { w: 2, e: 0, n: [] },
];

const LEAD_TIMBRES = [
  { types: ['sawtooth', 'sawtooth'], det: 9, cut: 2000, q: 1.5, a: 0.01, d: 0.25, s: 0.55, r: 0.18 },
  { types: ['square', 'square'], det: 6, cut: 1700, q: 1.2, a: 0.008, d: 0.2, s: 0.6, r: 0.14 },
  { types: ['triangle', 'sine'], det: 4, cut: 5000, q: 0.7, a: 0.012, d: 0.3, s: 0.7, r: 0.2 },
  { types: ['sawtooth', 'triangle'], det: 12, cut: 1500, q: 2.5, a: 0.02, d: 0.3, s: 0.6, r: 0.22 },
  { types: ['square', 'sawtooth'], det: 14, cut: 2400, q: 1, a: 0.006, d: 0.18, s: 0.5, r: 0.12 },
];
const BASS_TYPES = ['sawtooth', 'square', 'triangle', 'sawtooth'];
const ARP_TYPES = ['square', 'triangle', 'sawtooth', 'triangle'];

const TITLE_ADJ = [
  'Neon', 'Crystal', 'Velvet', 'Midnight', 'Solar', 'Pixel', 'Cobalt', 'Electric',
  'Quantum', 'Lunar', 'Amber', 'Hyper', 'Silent', 'Golden', 'Frozen', 'Turbo',
  'Cosmic', 'Prism', 'Echo', 'Sapphire', 'Retro', 'Scarlet', 'Ghost', 'Chrome',
  'Static', 'Orbital', 'Ivory', 'Hollow', 'Stellar', 'Rapid', 'Copper', 'Emerald',
];
const TITLE_NOUN = [
  'Drift', 'Cascade', 'Circuit', 'Horizon', 'Tower', 'Pulse', 'Gardens', 'Rain',
  'Stack', 'Engine', 'Mirage', 'Voyage', 'Avalanche', 'Lattice', 'Comet', 'Labyrinth',
  'Tides', 'Signal', 'Fortress', 'Waltz', 'Run', 'Bloom', 'Skyline', 'Vortex',
  'Spiral', 'Rush', 'Nocturne', 'Arcade', 'Overdrive', 'Monolith', 'Meridian',
];

// ---------------------------------------------------------------------------
// Song generation (pure, deterministic)
// ---------------------------------------------------------------------------

/** Map a (possibly negative / > 7) scale degree to a MIDI note. */
function degToMidi(deg, base, scale) {
  return base + scale[mod(deg, 7)] + 12 * Math.floor(deg / 7);
}

/** Snap a MIDI note to the nearest note of `set` (intervals relative to keyPc). */
function snapToSet(midi, keyPc, set) {
  for (let off = 0; off < 6; off++) {
    for (const cand of [midi - off, midi + off]) {
      if (set.includes(mod(cand - keyPc, 12))) return cand;
    }
  }
  return midi;
}

/** Nearest degree to `deg` that is a chord tone (root/3rd/5th) of chord `c`. */
function nearestChordTone(deg, c) {
  let best = deg;
  let bestDist = Infinity;
  for (let d = deg - 3; d <= deg + 3; d++) {
    const rel = mod(d - c, 7);
    if (rel === 0 || rel === 2 || rel === 4) {
      const dist = Math.abs(d - deg) + (d < deg ? 0.1 : 0); // tie -> prefer up
      if (dist < bestDist) {
        bestDist = dist;
        best = d;
      }
    }
  }
  return best;
}

/** Make a 2-bar (32 step) motif rhythm. */
function makeMotif(R, energy) {
  const cells = RHYTHM_CELLS.filter((c) => c.e <= energy + 0.15);
  const notes = [];
  for (let beat = 0; beat < 7; beat++) {
    let cell;
    if (beat === 0) {
      cell = R.wpick(cells.filter((c) => c.n.length && c.n[0][0] === 0));
    } else if (beat === 6) {
      cell = R.chance(0.6) ? RHYTHM_CELLS[0] : RHYTHM_CELLS[1];
    } else {
      cell = R.wpick(cells);
    }
    for (const [on, dur] of cell.n) notes.push({ s: beat * 4 + on, d: dur });
  }
  // Let the last note ring to the end of the phrase (beat 8 is breathing room).
  const last = notes[notes.length - 1];
  last.d = Math.max(last.d, 30 - last.s);
  return notes;
}

/** Make a melodic contour: a list of scale-degree moves, mostly stepwise. */
function makeMoves(R, count) {
  const MOVES = [
    { w: 5, m: 1 }, { w: 5, m: -1 }, { w: 2, m: 2 }, { w: 2, m: -2 },
    { w: 1.5, m: 0 }, { w: 0.7, m: 3 }, { w: 0.7, m: -3 }, { w: 0.4, m: 4 },
  ];
  const out = [];
  for (let i = 0; i < count; i++) out.push(R.wpick(MOVES).m);
  return out;
}

/**
 * Generate a full song description for a level. Same inputs always give the
 * same song. The result holds a flat per-step event table for the scheduler.
 */
function generateSong(level, totalLevels = DEFAULT_TOTAL_LEVELS, difficulty = '') {
  const L = Math.max(1, Math.floor(Number(level)) || 1);
  const N = Math.max(1, Math.floor(Number(totalLevels)) || DEFAULT_TOTAL_LEVELS);
  const R = makeRandom(hashInt(L * 7919 + 17));
  const energy = N > 1 ? clamp((L - 1) / (N - 1), 0, 1) : 0;

  // Key cycles through the circle of fourths and mode cycles with a coprime
  // stride, so key+mode never repeat within 36 consecutive levels.
  const keyPc = mod(0 + (L - 1) * 5, 12);
  const scale = SCALES[mod((L - 1) * 4, SCALES.length)];
  const H = scale.harm;

  // Tempo: ~92 BPM at level 1 to ~170 at the last level, with small jitter.
  let bpm = 92 + 78 * Math.pow(energy, 0.9) + R.range(-3, 3);
  const diff = String(difficulty || '').toLowerCase();
  if (diff === 'easy' || diff === 'casual') bpm -= 4;
  else if (diff === 'hard' || diff === 'expert' || diff === 'insane') bpm += 5;
  bpm = Math.round(clamp(bpm, 84, 176));
  const stepDur = 60 / bpm / 4; // sixteenth note

  // Registers.
  let bassRoot = 36 + keyPc;
  if (bassRoot > 42) bassRoot -= 12; // 30..42
  const leadBase = bassRoot + 24;
  const padLo = 52;
  const arpLo = 62;

  // Harmony.
  const okProgs = PROGRESSIONS.filter((p) => p.every((d) => !scale.avoid.includes(d)));
  const progA = R.pick(okProgs);
  let progB = R.pick(okProgs);
  for (let i = 0; i < 4 && progB === progA; i++) progB = R.pick(okProgs);
  // 16-bar form: A A' B A''
  const chords = [...progA, ...progA, ...progB, ...progA];
  const useSevenths = R.chance(0.45);

  // Arrangement / styles.
  const inBand = (x) => energy >= x.lo - 0.001 && energy <= x.hi + 0.001;
  const bassStyle = R.pick(BASS_STYLES.filter(inBand)).name;
  const kickPat = R.pick(KICKS.filter(inBand)).p;
  const snarePat = R.pick(SNARES.filter(inBand)).p;
  const hatPat = R.pick(HATS.filter(inBand)).p;
  const arpOrderName = R.pick(Object.keys(ARP_ORDERS));
  const arpOrder = ARP_ORDERS[arpOrderName];
  const arpRate = energy > 0.4 && R.chance(0.5 + energy * 0.4) ? 1 : 2; // steps per arp note
  const padStyle = energy > 0.55 && R.chance(0.5) ? 'stab' : 'hold';
  const swing = energy < 0.5 && R.chance(0.35) ? R.range(0.06, 0.14) : 0;
  const openHat = energy > 0.45 && R.chance(0.6);
  const fills = energy > 0.3;

  // Timbres: brighter with energy.
  const bright = 0.75 + energy * 0.75;
  const leadT = R.pick(LEAD_TIMBRES);
  const timbre = {
    lead: { ...leadT, cut: leadT.cut * bright },
    bassType: R.pick(BASS_TYPES),
    bassCut: R.range(320, 650) * (0.8 + energy * 0.8),
    arpType: R.pick(ARP_TYPES),
    arpCut: R.range(1400, 2600) * bright,
    padCut: R.range(700, 1300) * bright,
    padDet: R.range(8, 16),
    leadVib: R.chance(0.7),
  };

  // --- Event table -------------------------------------------------------
  const BARS = 16;
  const totalSteps = BARS * 16;
  const steps = Array.from({ length: totalSteps }, () => []);
  const add = (bar, step, ev) => steps[bar * 16 + step].push(ev);

  // Pads, bass, arp, drums per bar.
  for (let bar = 0; bar < BARS; bar++) {
    const c = chords[bar];
    const next = chords[(bar + 1) % BARS];
    const phrase = bar >> 2;
    const tones = [c, c + 2, c + 4];
    if (useSevenths) tones.push(c + 6);

    // Pad: close voicing folded into one octave.
    const padNotes = [c, c + 2, c + 4].map((d) => {
      let m = degToMidi(d, keyPc + 48, H);
      while (m < padLo) m += 12;
      while (m >= padLo + 12) m -= 12;
      return m;
    });
    if (padStyle === 'hold') {
      add(bar, 0, { i: 'pad', m: padNotes, d: 16, v: 1 });
    } else {
      for (const s of [0, 6, 10]) add(bar, s, { i: 'pad', m: padNotes, d: 3, v: 0.9 });
    }

    // Bass.
    let root = degToMidi(c, bassRoot, H);
    while (root > bassRoot + 7) root -= 12;
    const fifth = root + mod(H[mod(c + 4, 7)] - H[mod(c, 7)], 12);
    const third = root + mod(H[mod(c + 2, 7)] - H[mod(c, 7)], 12);
    let nextRoot = degToMidi(next, bassRoot, H);
    while (nextRoot > bassRoot + 7) nextRoot -= 12;
    const b = (s, m, d, v = 1) => add(bar, s, { i: 'bass', m, d, v });
    switch (bassStyle) {
      case 'whole': b(0, root, 14); break;
      case 'half': b(0, root, 7); b(8, R.chance(0.5) ? fifth : root, 7, 0.85); break;
      case 'walk':
        b(0, root, 3.5); b(4, third, 3.5, 0.8); b(8, fifth, 3.5, 0.85);
        b(12, nextRoot + (nextRoot > root ? -1 : 1), 3.5, 0.8);
        break;
      case 'pulse8': for (let s = 0; s < 16; s += 2) b(s, root, 1.6, s % 4 ? 0.75 : 1); break;
      case 'syncop': b(0, root, 2.5); b(3, root, 2); b(6, root + 12, 1.5, 0.8); b(10, fifth, 2.5, 0.9); b(13, root, 2, 0.8); break;
      case 'octave': for (let s = 0; s < 16; s += 2) b(s, s % 4 ? root + 12 : root, 1.6, s % 4 ? 0.7 : 1); break;
      case 'gallop': for (let s = 0; s < 16; s += 4) { b(s, root, 1.6); b(s + 2, root, 0.8, 0.7); b(s + 3, root, 0.8, 0.7); } break;
      default: b(0, root, 14);
    }

    // Arp: quiet in the first phrase for calm songs, always on otherwise.
    if (!(energy < 0.25 && phrase === 0)) {
      const arpTones = tones.map((d) => {
        let m = degToMidi(d, keyPc + 60, H);
        while (m < arpLo) m += 12;
        while (m >= arpLo + 12) m -= 12;
        return m;
      }).sort((x, y) => x - y);
      if (arpTones.length < 4) arpTones.push(arpTones[0] + 12);
      let k = 0;
      for (let s = 0; s < 16; s += arpRate, k++) {
        const m = arpTones[arpOrder[k % arpOrder.length] % arpTones.length] + (phrase === 2 ? 12 : 0);
        add(bar, s, { i: 'arp', m, d: arpRate * 0.9, v: s % 4 === 0 ? 1 : 0.7 });
      }
    }

    // Drums.
    const fillBar = fills && (bar === 7 || bar === 15);
    const introLite = energy < 0.3 && phrase === 0;
    for (let s = 0; s < 16; s++) {
      if (fillBar && s >= 12) {
        add(bar, s, { i: 'snare', v: 0.45 + (s - 12) * 0.15 });
        continue;
      }
      if (kickPat[s] === 'x') add(bar, s, { i: 'kick', v: s % 8 === 0 ? 1 : 0.85 });
      if (!introLite && snarePat[s] === 'x') add(bar, s, { i: 'snare', v: 1 });
      if (openHat && s === 14 && bar % 2 === 1) add(bar, s, { i: 'ohat', v: 0.8 });
      else if (hatPat[s] === 'x') add(bar, s, { i: 'hat', v: s % 4 === 0 ? 1 : s % 2 === 0 ? 0.75 : 0.5 });
    }
    if (energy > 0.5 && (bar === 0 || bar === 8)) add(bar, 0, { i: 'crash', v: 0.8 });
  }

  // Lead melody: motif A (call) + response, repeated with variation, B section
  // with its own motif in a higher register, final cadence onto the tonic.
  const motifA = makeMotif(R, energy);
  const movesA = makeMoves(R, motifA.length);
  const motifB = makeMotif(R, Math.min(1, energy + 0.2));
  const movesB = makeMoves(R, motifB.length);
  const responseKind = R.pick(['invert', 'shift', 'tail']);
  const tailMoves = makeMoves(R, motifA.length);
  const startA = R.pick([0, 2, 4]);
  const startB = R.pick([2, 4, 5]);
  const LO = -2;
  const HI = 10;

  /**
   * Realise a motif over 2 bars starting at `bar0`. `ending`: 'open' (any
   * chord tone), 'tonic' (resolve to the key's root).
   */
  const realise = (motif, moves, bar0, startDeg, ending, vel = 1) => {
    let deg = chords[bar0] + startDeg;
    motif.forEach((n, idx) => {
      if (idx > 0) {
        deg += moves[idx];
        if (deg > HI) deg -= 2 * Math.abs(moves[idx]) || 1;
        if (deg < LO) deg += 2 * Math.abs(moves[idx]) || 1;
        deg = clamp(deg, LO, HI);
      }
      const bar = bar0 + (n.s >> 4);
      const s = n.s & 15;
      const isLast = idx === motif.length - 1;
      let d = deg;
      if (s % 8 === 0 || isLast) d = nearestChordTone(deg, chords[bar]);
      if (isLast && ending === 'tonic') d = Math.round(d / 7) * 7;
      deg = d;
      let m = degToMidi(d, leadBase, H);
      if (scale.mel) m = snapToSet(m, keyPc, scale.mel);
      add(bar, s, { i: 'lead', m, d: n.d, v: vel * (s % 4 === 0 ? 1 : 0.82) });
    });
  };
  const responseMoves = (moves) => {
    if (responseKind === 'invert') return moves.map((m) => -m);
    if (responseKind === 'tail') return moves.map((m, i) => (i < moves.length / 2 ? m : tailMoves[i]));
    return moves;
  };
  const respStart = responseKind === 'shift' ? (startA + 2) % 7 : startA;

  realise(motifA, movesA, 0, startA, 'open');
  realise(motifA, responseMoves(movesA), 2, respStart, 'open', 0.92);
  realise(motifA, movesA, 4, startA, 'open');
  realise(motifA, tailMoves, 6, respStart, 'open', 0.92);
  realise(motifB, movesB, 8, startB, 'open');
  realise(motifB, movesB.map((m) => -m), 10, startB, 'open', 0.92);
  realise(motifA, movesA, 12, startA, 'open');
  realise(motifA, responseMoves(movesA), 14, respStart, 'tonic', 0.95);

  // Title: unique adjective/noun pairing for the first levels.
  const i = L - 1;
  const title = `${TITLE_ADJ[i % TITLE_ADJ.length]} ${TITLE_NOUN[(i * 7 + Math.floor(i / TITLE_ADJ.length)) % TITLE_NOUN.length]}`;
  const key = NOTE_NAMES[keyPc];

  return {
    level: L, title, key, keyPc, scale: scale.name, bpm, stepDur, energy, swing,
    totalSteps, steps, timbre, bassStyle, arpOrderName,
    name: `${title} in ${key} ${scale.name}`,
  };
}

// ---------------------------------------------------------------------------
// SFX throttling config: minimum gap between triggers and max overlapping voices.
// ---------------------------------------------------------------------------
const SFX_LIMITS = {
  move: { gap: 0.03, max: 2 },
  softDrop: { gap: 0.035, max: 2 },
  rotate: { gap: 0.03, max: 3 },
  menu: { gap: 0.03, max: 2 },
  lock: { gap: 0.03, max: 3 },
  hold: { gap: 0.05, max: 2 },
  hardDrop: { gap: 0.03, max: 3 },
  garbage: { gap: 0.08, max: 2 },
};
const SFX_DEFAULT_LIMIT = { gap: 0.01, max: 4 };

// ---------------------------------------------------------------------------
// AudioEngine
// ---------------------------------------------------------------------------

export class AudioEngine {
  constructor(options = {}) {
    // No AudioContext yet: browsers require a user gesture first.
    this.ctx = null;
    this._unlocking = null;
    this._totalLevels = Math.max(1, Math.floor(options.totalLevels) || DEFAULT_TOTAL_LEVELS);
    this._vol = { master: 0.8, music: 0.6, sfx: 0.8 };
    this._musicEnabled = true;
    this._sfxEnabled = true;
    this._paused = false;
    this._intensity = 0;
    this._want = null; // {level, opts} desired music state
    this._player = null; // currently scheduled song player
    this._timer = null;
    this._songCache = new Map();
    this._sfxState = new Map(); // name -> {last, ends: number[]}
  }

  // ---- lifecycle ----------------------------------------------------------

  /** Create/resume the AudioContext. Call from a user gesture; idempotent. */
  async unlock() {
    try {
      if (!this.ctx) {
        const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
        if (!AC) return false;
        this.ctx = new AC({ latencyHint: 'interactive' });
        this._buildGraph();
      }
      if (this.ctx.state !== 'running') {
        // resume() is called synchronously inside the gesture handler.
        if (!this._unlocking) {
          this._unlocking = this.ctx.resume().catch(() => {}).finally(() => { this._unlocking = null; });
        }
        await this._unlocking;
      }
      if (!this._timer) this._timer = setInterval(() => this._tick(), TICK_MS);
      this._applyLevels(0.02);
      this._syncMusic();
      return this.ready;
    } catch (e) {
      return false;
    }
  }

  get ready() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  _buildGraph() {
    const ctx = this.ctx;
    const g = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };

    // Shared assets: one noise buffer, one reverb impulse response.
    this._noiseBuf = this._makeNoise(2);
    const ir = this._makeImpulse(2.4, 3.2);

    // Master chain: gentle glue compressor followed by a fast safety limiter.
    this._master = g(0);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 3;
    comp.attack.value = 0.01; comp.release.value = 0.25;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20;
    limiter.attack.value = 0.002; limiter.release.value = 0.1;
    this._master.connect(comp); comp.connect(limiter); limiter.connect(ctx.destination);

    // Music bus.
    this._musicIn = g();
    this._musicTone = ctx.createBiquadFilter();
    this._musicTone.type = 'highshelf';
    this._musicTone.frequency.value = 3200;
    this._musicTone.gain.value = 0;
    this._musicSum = g();
    this._musicVol = g(0);
    this._musicDuck = g(1);
    this._musicIn.connect(this._musicTone); this._musicTone.connect(this._musicSum);

    // Tempo-synced feedback delay with darkening filters in the loop.
    this._musicDlyIn = g();
    this._musicDelay = ctx.createDelay(2);
    this._musicDelay.delayTime.value = 0.375;
    const fb = g(0.32);
    const dlyLp = ctx.createBiquadFilter(); dlyLp.type = 'lowpass'; dlyLp.frequency.value = 2600;
    const dlyHp = ctx.createBiquadFilter(); dlyHp.type = 'highpass'; dlyHp.frequency.value = 250;
    this._musicDlyIn.connect(this._musicDelay);
    this._musicDelay.connect(dlyLp); dlyLp.connect(dlyHp); dlyHp.connect(fb); fb.connect(this._musicDelay);
    const dlyOut = g(0.8);
    dlyHp.connect(dlyOut); dlyOut.connect(this._musicSum);

    this._musicRevIn = g();
    const musicConv = ctx.createConvolver(); musicConv.buffer = ir;
    this._musicRevIn.connect(musicConv);
    const revOut = g(0.9);
    musicConv.connect(revOut); revOut.connect(this._musicSum);
    const dlyToRev = g(0.25); dlyOut.connect(dlyToRev); dlyToRev.connect(this._musicRevIn);

    this._musicSum.connect(this._musicVol); this._musicVol.connect(this._musicDuck);
    this._musicDuck.connect(this._master);

    // SFX bus with its own reverb (same IR buffer).
    this._sfxIn = g();
    this._sfxSum = g();
    this._sfxVol = g(0);
    this._sfxRevLo = g(0.12);
    this._sfxRevHi = g(0.4);
    const sfxConv = ctx.createConvolver(); sfxConv.buffer = ir;
    this._sfxRevLo.connect(sfxConv); this._sfxRevHi.connect(sfxConv);
    sfxConv.connect(this._sfxSum);
    this._sfxIn.connect(this._sfxSum);
    this._sfxSum.connect(this._sfxVol); this._sfxVol.connect(this._master);
  }

  _makeNoise(seconds) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  /** Procedural reverb IR: decaying stereo noise that darkens over time. */
  _makeImpulse(seconds, decay) {
    const ctx = this.ctx;
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const buf = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const n = Math.random() * 2 - 1;
        const k = 0.9 - 0.75 * t; // one-pole lowpass closes as the tail decays
        lp += k * (n - lp);
        const preDelay = i < rate * 0.012 ? 0 : 1;
        d[i] = lp * Math.pow(1 - t, decay) * preDelay * 0.6;
      }
    }
    return buf;
  }

  // ---- volume / enable ----------------------------------------------------

  setMasterVolume(v) { this._setVol('master', v); }
  setMusicVolume(v) { this._setVol('music', v); }
  setSfxVolume(v) { this._setVol('sfx', v); }

  _setVol(which, v) {
    try {
      const n = Number(v);
      this._vol[which] = clamp(Number.isFinite(n) ? n : 0, 0, 1);
      this._applyLevels();
    } catch (e) { /* ignore */ }
  }

  /** Push volume/enable state to the gain nodes (perceptual square curve). */
  _applyLevels(tc = 0.05) {
    if (!this.ctx || !this._master) return;
    const t = this.ctx.currentTime;
    const sq = (x) => x * x;
    this._master.gain.setTargetAtTime(sq(this._vol.master), t, tc);
    this._musicVol.gain.setTargetAtTime(this._musicEnabled ? sq(this._vol.music) * 0.9 : 0, t, tc);
    this._sfxVol.gain.setTargetAtTime(this._sfxEnabled ? sq(this._vol.sfx) : 0, t, tc);
  }

  setMusicEnabled(on) {
    try {
      this._musicEnabled = !!on;
      this._applyLevels(0.15);
      this._syncMusic();
    } catch (e) { /* ignore */ }
  }

  setSfxEnabled(on) {
    try {
      this._sfxEnabled = !!on;
      this._applyLevels();
    } catch (e) { /* ignore */ }
  }

  setIntensity(x) {
    try {
      const n = Number(x);
      this._intensity = clamp(Number.isFinite(n) ? n : 0, 0, 1);
      if (this.ctx && this._musicTone) {
        // Subtle brightening as danger rises (+0..5 dB high shelf).
        this._musicTone.gain.setTargetAtTime(this._intensity * 5, this.ctx.currentTime, 0.3);
      }
    } catch (e) { /* ignore */ }
  }

  // ---- music control --------------------------------------------------------

  _getSong(level, opts = {}) {
    const total = Math.max(1, Math.floor(opts.totalLevels) || this._totalLevels);
    const diff = opts.difficulty || '';
    const key = `${level}|${total}|${diff}`;
    let song = this._songCache.get(key);
    if (!song) {
      if (this._songCache.size > 48) this._songCache.clear();
      song = generateSong(level, total, diff);
      this._songCache.set(key, song);
    }
    return song;
  }

  describeSong(level) {
    try {
      const s = this._getSong(Math.max(1, Math.floor(Number(level)) || 1), this._want ? this._want.opts : {});
      return { name: s.name, title: s.title, key: s.key, scale: s.scale, bpm: s.bpm };
    } catch (e) {
      return { name: 'Tetrox Theme', title: 'Tetrox Theme', key: 'C', scale: 'major', bpm: 100 };
    }
  }

  playLevelMusic(level, opts = {}) {
    try {
      const L = Math.max(1, Math.floor(Number(level)) || 1);
      const o = { ...(opts || {}) };
      if (o.totalLevels) this._totalLevels = Math.max(1, Math.floor(o.totalLevels) || this._totalLevels);
      const same = this._want && this._want.level === L &&
        (this._want.opts.difficulty || '') === (o.difficulty || '');
      this._want = { level: L, opts: o };
      if (same && this._player && !this._player.stopping) return;
      if (this._player && !same) this._stopPlayer(this._player, CROSSFADE_SEC);
      this._syncMusic();
    } catch (e) { /* ignore */ }
  }

  stopMusic(fadeSec = 0.8) {
    try {
      this._want = null;
      if (this._player) this._stopPlayer(this._player, fadeSec);
    } catch (e) { /* ignore */ }
  }

  pauseMusic() {
    try {
      this._paused = true;
      if (this.ctx) this._musicDuck.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
    } catch (e) { /* ignore */ }
  }

  resumeMusic() {
    try {
      if (!this._paused) return;
      this._paused = false;
      if (this.ctx) {
        const t = this.ctx.currentTime;
        this._musicDuck.gain.cancelScheduledValues(t);
        this._musicDuck.gain.setTargetAtTime(1, t, 0.12);
        if (this._player) this._player.nextTime = t + 0.06;
      }
      this._syncMusic();
    } catch (e) { /* ignore */ }
  }

  /** Reconcile desired music state with what's actually playing. */
  _syncMusic() {
    if (!this.ctx || !this._master) return;
    const want = this._musicEnabled && this._want;
    if (!want) {
      if (this._player) this._stopPlayer(this._player, 0.6);
      return;
    }
    if (!this._player) {
      this._player = this._startPlayer(this._getSong(this._want.level, this._want.opts), CROSSFADE_SEC);
    }
  }

  _startPlayer(song, fadeIn) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const nodes = [];
    const gain = (v) => { const n = ctx.createGain(); n.gain.value = v; nodes.push(n); return n; };

    // Fade gains for the three outputs (dry, delay send, reverb send).
    const fades = [gain(0), gain(0), gain(0)];
    fades[0].connect(this._musicIn);
    fades[1].connect(this._musicDlyIn);
    fades[2].connect(this._musicRevIn);
    for (const f of fades) {
      f.gain.setValueAtTime(0, t);
      f.gain.linearRampToValueAtTime(1, t + fadeIn);
    }

    // Per-instrument channels with fixed send levels and optional panning.
    const channel = (level, dly, rev, pan = 0) => {
      const input = gain(level);
      let out = input;
      if (pan && ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        nodes.push(p);
        input.connect(p);
        out = p;
      }
      out.connect(fades[0]);
      if (dly) { const s = gain(dly); out.connect(s); s.connect(fades[1]); }
      if (rev) { const s = gain(rev); out.connect(s); s.connect(fades[2]); }
      return input;
    };
    const ch = {
      lead: channel(0.8, 0.22, 0.28, 0.05),
      bass: channel(1, 0, 0.04),
      arp: channel(0.55, 0.3, 0.3, -0.25),
      pad: channel(0.6, 0, 0.45, 0.1),
      drums: channel(0.9, 0, 0.1),
      hats: channel(0.55, 0, 0.08, 0.2),
    };

    // Sync delay to a dotted eighth of this tempo.
    this._musicDelay.delayTime.setTargetAtTime(clamp(song.stepDur * 3, 0.05, 1.5), t, 0.2);

    return { song, ch, fades, nodes, step: 0, nextTime: t + 0.08, stopping: false };
  }

  _stopPlayer(p, fadeSec) {
    if (!p || p.stopping) return;
    p.stopping = true;
    if (this._player === p) this._player = null;
    try {
      const t = this.ctx.currentTime;
      const f = Math.max(0.02, Number(fadeSec) || 0);
      for (const g of p.fades) {
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(g.gain.value, t);
        g.gain.linearRampToValueAtTime(0, t + f);
      }
      setTimeout(() => {
        for (const n of p.nodes) { try { n.disconnect(); } catch (e) { /* ignore */ } }
      }, (f + 0.5) * 1000);
    } catch (e) { /* ignore */ }
  }

  // ---- scheduler --------------------------------------------------------------

  _tick() {
    try {
      const ctx = this.ctx;
      const p = this._player;
      if (!ctx || ctx.state !== 'running' || !p || p.stopping || this._paused) return;
      const now = ctx.currentTime;
      // Background tabs throttle timers to ~1s: schedule further ahead then.
      const hidden = typeof document !== 'undefined' && document.hidden;
      const horizon = now + (hidden ? 1.3 : LOOKAHEAD_SEC);
      if (p.nextTime < now - 0.2) p.nextTime = now + 0.05; // fell behind: resync
      let guard = 0;
      while (p.nextTime < horizon && guard++ < 256) {
        this._scheduleStep(p, p.step, p.nextTime);
        p.nextTime += p.song.stepDur;
        p.step = (p.step + 1) % p.song.totalSteps;
      }
    } catch (e) { /* ignore */ }
  }

  _scheduleStep(p, step, time) {
    const song = p.song;
    const sd = song.stepDur;
    const t = time + (step % 2 === 1 ? song.swing * sd : 0);
    const T = song.timbre;
    const inten = this._intensity;
    for (const ev of song.steps[step]) {
      switch (ev.i) {
        case 'lead': {
          const lt = T.lead;
          const dur = ev.d * sd * 0.92;
          this._tone(p.ch.lead, t, {
            types: lt.types, det: lt.det, freq: mtof(ev.m), dur,
            a: lt.a, d: lt.d, s: lt.s, r: lt.r, vel: 0.11 * ev.v,
            cutoff: lt.cut * (1 + inten * 0.5), q: lt.q, fenv: 2.2, fdecay: 0.12,
            vib: T.leadVib && dur > 0.35 ? { rate: 5.2, depth: 10, delay: 0.18 } : null,
          });
          break;
        }
        case 'bass':
          this._tone(p.ch.bass, t, {
            types: [T.bassType, 'sine'], det: 0, freq: mtof(ev.m), dur: ev.d * sd,
            a: 0.006, d: 0.15, s: 0.7, r: 0.08, vel: 0.2 * ev.v,
            cutoff: T.bassCut * (1 + inten * 0.4), q: 3, fenv: 3, fdecay: 0.06,
          });
          break;
        case 'arp':
          this._tone(p.ch.arp, t, {
            types: [T.arpType], freq: mtof(ev.m), dur: ev.d * sd * 0.6,
            a: 0.004, d: 0.08, s: 0.25, r: 0.1, vel: 0.09 * ev.v,
            cutoff: T.arpCut * (1 + inten * 0.6), q: 2, fenv: 2.5, fdecay: 0.05,
          });
          break;
        case 'pad': {
          const dur = ev.d * sd;
          const long = ev.d > 8;
          for (const m of ev.m) {
            this._tone(p.ch.pad, t, {
              types: ['sawtooth', 'sawtooth'], det: T.padDet, freq: mtof(m), dur,
              a: long ? Math.min(0.35, dur * 0.3) : 0.01, d: 0.4, s: 0.8, r: long ? 0.5 : 0.15,
              vel: (long ? 0.045 : 0.05) * ev.v, cutoff: T.padCut * (1 + inten * 0.5), q: 0.8,
            });
          }
          break;
        }
        case 'kick': this._kick(p.ch.drums, t, 0.55 * ev.v); break;
        case 'snare': this._snare(p.ch.drums, t, 0.28 * ev.v); break;
        case 'hat': this._hat(p.ch.hats, t, 0.06 * ev.v, 0.035); break;
        case 'ohat': this._hat(p.ch.hats, t, 0.05 * ev.v, 0.2); break;
        case 'crash':
          this._noise(p.ch.hats, t, { ftype: 'highpass', freq: 5000, dur: 0.05, a: 0.002, r: 1.2, vel: 0.07 * ev.v });
          break;
        default: break;
      }
    }
    // Tension: extra off-beat ticks when the stack is high.
    if (inten > 0.65 && step % 2 === 1) this._hat(p.ch.hats, t, 0.025 * inten, 0.025);
  }

  // ---- synthesis primitives -------------------------------------------------

  /** Connect node to one or many destinations. */
  _connect(node, dest) {
    if (Array.isArray(dest)) for (const d of dest) node.connect(d);
    else node.connect(dest);
  }

  /**
   * Oscillator voice: one or more (detuned) oscillators -> optional filter
   * (with envelope) -> ADSR gain -> dest. Nodes are disconnected on end.
   * Options: types, det (cents spread), freq, freq2 + glide, dur (gate time),
   * a, d, s, r, vel, cutoff, q, ftype, fenv (cutoff multiplier at attack),
   * fdecay, vib {rate, depth (cents), delay}.
   */
  _tone(dest, t, o) {
    const ctx = this.ctx;
    const a = o.a ?? 0.005;
    const d = o.d ?? 0.1;
    const s = o.s ?? 0.5;
    const r = o.r ?? 0.1;
    const dur = Math.max(o.dur ?? 0.1, a + 0.002);
    const peak = o.vel ?? 0.1;
    const end = t + dur + r + 0.05;
    const nodes = [];

    const g = ctx.createGain();
    nodes.push(g);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    if (s < 1) g.gain.setTargetAtTime(peak * s, t + a, Math.max(0.003, d / 3));
    g.gain.setTargetAtTime(0, t + dur, Math.max(0.003, r / 4));
    this._connect(g, dest);

    let input = g;
    if (o.cutoff) {
      const f = ctx.createBiquadFilter();
      nodes.push(f);
      f.type = o.ftype || 'lowpass';
      f.Q.value = o.q ?? 0.7;
      const c = clamp(o.cutoff, 30, 18000);
      if (o.fenv) {
        f.frequency.setValueAtTime(clamp(c * o.fenv, 30, 18000), t);
        f.frequency.setTargetAtTime(c, t + a, o.fdecay ?? 0.08);
      } else {
        f.frequency.setValueAtTime(c, t);
      }
      if (o.cutoff2) f.frequency.exponentialRampToValueAtTime(clamp(o.cutoff2, 30, 18000), t + (o.fglide ?? dur));
      f.connect(g);
      input = f;
    }

    const types = o.types || [o.type || 'sine'];
    const n = types.length;
    const mix = ctx.createGain();
    nodes.push(mix);
    mix.gain.value = 1 / Math.sqrt(n);
    mix.connect(input);

    let lfoGain = null;
    if (o.vib) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = o.vib.rate;
      lfoGain = ctx.createGain();
      lfoGain.gain.setValueAtTime(0, t);
      lfoGain.gain.linearRampToValueAtTime(0, t + (o.vib.delay || 0));
      lfoGain.gain.linearRampToValueAtTime(o.vib.depth, t + (o.vib.delay || 0) + 0.2);
      lfo.connect(lfoGain);
      lfo.start(t);
      lfo.stop(end);
      nodes.push(lfo, lfoGain);
    }

    let first = null;
    types.forEach((type, i) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(o.freq, t);
      if (o.freq2) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.freq2), t + (o.glide ?? dur));
      const spread = n > 1 ? (o.det || 0) * ((i / (n - 1)) * 2 - 1) : 0;
      osc.detune.setValueAtTime(spread + (o.cents || 0), t);
      if (lfoGain) lfoGain.connect(osc.detune);
      osc.connect(mix);
      osc.start(t);
      osc.stop(end);
      nodes.push(osc);
      if (!first) first = osc;
    });
    first.onended = () => {
      for (const nd of nodes) { try { nd.disconnect(); } catch (e) { /* ignore */ } }
    };
    return end;
  }

  /** Filtered noise burst from the shared noise buffer. */
  _noise(dest, t, o) {
    const ctx = this.ctx;
    const a = o.a ?? 0.002;
    const dur = o.dur ?? 0.05;
    const r = o.r ?? 0.05;
    const end = t + a + dur + r + 0.05;
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.ftype || 'lowpass';
    f.Q.value = o.q ?? 0.7;
    f.frequency.setValueAtTime(o.freq ?? 2000, t);
    if (o.freq2) f.frequency.exponentialRampToValueAtTime(o.freq2, t + (o.glide ?? dur + r));
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(o.vel ?? 0.1, t + a);
    g.gain.setTargetAtTime(0, t + a + dur, Math.max(0.003, r / 4));
    src.connect(f); f.connect(g); this._connect(g, dest);
    src.start(t, Math.random() * 1.5);
    src.stop(end);
    src.onended = () => { try { src.disconnect(); f.disconnect(); g.disconnect(); } catch (e) { /* ignore */ } };
    return end;
  }

  /** Kick drum: sine with fast downward pitch sweep plus a soft click. */
  _kick(dest, t, vel, f0 = 150, f1 = 45, decay = 0.32) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + 0.09);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vel, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0005, t + decay);
    osc.connect(g); this._connect(g, dest);
    osc.start(t); osc.stop(t + decay + 0.02);
    osc.onended = () => { try { osc.disconnect(); g.disconnect(); } catch (e) { /* ignore */ } };
    this._noise(dest, t, { ftype: 'lowpass', freq: 3000, dur: 0.004, r: 0.01, vel: vel * 0.15 });
  }

  /** Snare: band-limited noise body plus a short tonal "thwack". */
  _snare(dest, t, vel) {
    this._noise(dest, t, { ftype: 'bandpass', freq: 2400, q: 0.6, dur: 0.02, r: 0.16, vel });
    this._tone(dest, t, { types: ['triangle'], freq: 200, freq2: 150, glide: 0.06, dur: 0.02, a: 0.001, s: 0.3, d: 0.03, r: 0.06, vel: vel * 0.6 });
  }

  _hat(dest, t, vel, len) {
    this._noise(dest, t, { ftype: 'highpass', freq: 7500, q: 0.5, dur: 0.005, a: 0.001, r: len, vel });
  }

  // ---- sound effects ----------------------------------------------------------

  /** Throttle gate: returns false if this effect should be skipped. */
  _sfxGate(name, now) {
    const lim = SFX_LIMITS[name] || SFX_DEFAULT_LIMIT;
    let st = this._sfxState.get(name);
    if (!st) { st = { last: -1, ends: [] }; this._sfxState.set(name, st); }
    if (now - st.last < lim.gap) return null;
    st.ends = st.ends.filter((e) => e > now);
    if (st.ends.length >= lim.max) return null;
    st.last = now;
    return st;
  }

  sfx(name, opts = {}) {
    try {
      if (!this._sfxEnabled || !this.ready || !this._master) return;
      const fn = SFX[name];
      if (typeof fn !== 'function') return;
      const now = this.ctx.currentTime;
      const st = this._sfxGate(name, now);
      if (!st) return;
      const end = fn.call(this, now + 0.005, opts || {});
      st.ends.push(typeof end === 'number' ? end : now + 0.3);
    } catch (e) { /* ignore */ }
  }
}

// Sound effect recipes. Each is called with `this` = AudioEngine, the start
// time and the options; returns its (approximate) end time.
const SFX = {
  move(t) {
    const dry = this._sfxIn;
    return this._tone(dry, t, {
      types: ['triangle'], freq: 820 + Math.random() * 40, freq2: 700, glide: 0.03,
      dur: 0.012, a: 0.002, d: 0.01, s: 0.5, r: 0.02, vel: 0.045, cutoff: 3000,
    });
  },

  rotate(t) {
    return this._tone([this._sfxIn, this._sfxRevLo], t, {
      types: ['triangle', 'sine'], det: 4, freq: 620, freq2: 990, glide: 0.05,
      dur: 0.035, a: 0.003, d: 0.03, s: 0.5, r: 0.05, vel: 0.07, cutoff: 4000,
    });
  },

  softDrop(t) {
    return this._noise(this._sfxIn, t, { ftype: 'lowpass', freq: 1400, dur: 0.008, r: 0.02, vel: 0.035 });
  },

  hardDrop(t) {
    const out = [this._sfxIn, this._sfxRevLo];
    this._kick(out, t, 0.6, 180, 38, 0.3);
    this._noise(out, t, { ftype: 'lowpass', freq: 2500, freq2: 300, dur: 0.02, r: 0.12, vel: 0.22 });
    return this._tone(this._sfxIn, t, {
      types: ['triangle'], freq: 110, freq2: 55, glide: 0.12, dur: 0.06, a: 0.002, d: 0.05, s: 0.4, r: 0.1, vel: 0.25,
    });
  },

  lock(t) {
    this._noise(this._sfxIn, t, { ftype: 'bandpass', freq: 3200, q: 1.5, dur: 0.004, r: 0.03, vel: 0.06 });
    return this._tone(this._sfxIn, t, {
      types: ['triangle'], freq: 240, freq2: 180, glide: 0.04, dur: 0.02, a: 0.002, d: 0.03, s: 0.3, r: 0.05, vel: 0.1, cutoff: 1800,
    });
  },

  hold(t) {
    this._noise([this._sfxIn, this._sfxRevLo], t, { ftype: 'bandpass', freq: 600, freq2: 3500, q: 2, dur: 0.08, a: 0.02, r: 0.08, vel: 0.06 });
    return this._tone([this._sfxIn, this._sfxRevLo], t, {
      types: ['sine', 'triangle'], det: 5, freq: 523, freq2: 784, glide: 0.09, dur: 0.1, a: 0.01, d: 0.08, s: 0.6, r: 0.1, vel: 0.08,
    });
  },

  clear(t, o) {
    const lines = clamp(Math.floor(o.lines) || 1, 1, 4);
    const combo = Math.max(0, Math.floor(o.combo) || 0);
    const shift = Math.min(12, combo * 1.5);
    const base = 72 + shift;
    const out = [this._sfxIn, this._sfxRevHi];
    const ARP = [0, 4, 7, 12, 16, 19, 24, 28];
    const count = [0, 3, 4, 6, 8][lines];
    const gap = 0.05 - lines * 0.005;
    let end = t;
    for (let i = 0; i < count; i++) {
      const m = base + ARP[i];
      end = Math.max(end, this._tone(out, t + i * gap, {
        types: ['triangle', 'sine'], det: 6, freq: mtof(m), dur: 0.06, a: 0.003, d: 0.12, s: 0.35,
        r: 0.25, vel: 0.1 - i * 0.004, cutoff: 3500 + lines * 1500, fenv: 1.5,
      }));
      if (o.b2b) {
        this._tone(this._sfxRevHi, t + i * gap + 0.02, { types: ['sine'], freq: mtof(m + 12), dur: 0.04, a: 0.002, d: 0.1, s: 0.2, r: 0.2, vel: 0.05 });
      }
    }
    // Rising whoosh, longer and brighter with more lines.
    this._noise(out, t, {
      ftype: 'bandpass', q: 1.2, freq: 500, freq2: 1500 + lines * 1500,
      dur: 0.12 + lines * 0.05, a: 0.03, r: 0.15, vel: 0.05 + lines * 0.015,
    });
    if (lines >= 2) this._kick(this._sfxIn, t, 0.25 + lines * 0.06, 130, 45, 0.35);
    if (lines === 4) {
      // Big moment: open-filter chord swell, sub boom and a sparkle shimmer.
      for (const iv of [0, 4, 7, 11, 14]) {
        this._tone(out, t + 0.05, {
          types: ['sawtooth', 'sawtooth'], det: 14, freq: mtof(base - 12 + iv), dur: 0.55, a: 0.02, d: 0.4,
          s: 0.6, r: 0.6, vel: 0.05, cutoff: 500, cutoff2: 6000, fglide: 0.4, q: 1.5,
        });
      }
      this._kick(this._sfxIn, t + 0.02, 0.55, 110, 32, 0.6);
      for (let i = 0; i < 8; i++) {
        const m = base + 24 + [0, 4, 7, 12, 7, 16, 12, 19][i];
        this._tone(this._sfxRevHi, t + 0.18 + i * 0.06, { types: ['sine'], freq: mtof(m), dur: 0.03, a: 0.002, d: 0.1, s: 0.1, r: 0.3, vel: 0.05 });
      }
      end = Math.max(end, t + 1.4);
    }
    if (o.tspin) SFX.tspin.call(this, t, {});
    return end;
  },

  tspin(t) {
    return this._tone([this._sfxIn, this._sfxRevHi], t, {
      types: ['sawtooth', 'square'], det: 18, freq: 300, freq2: 1200, glide: 0.22, dur: 0.18, a: 0.01, d: 0.1,
      s: 0.6, r: 0.15, vel: 0.07, cutoff: 900, cutoff2: 4000, fglide: 0.2, q: 6, ftype: 'bandpass',
      vib: { rate: 14, depth: 40, delay: 0 },
    });
  },

  levelUp(t) {
    const out = [this._sfxIn, this._sfxRevHi];
    const notes = [72, 76, 79, 84];
    let end = t;
    notes.forEach((m, i) => {
      const last = i === notes.length - 1;
      end = Math.max(end, this._tone(out, t + i * 0.09, {
        types: ['sawtooth', 'square'], det: 8, freq: mtof(m), dur: last ? 0.45 : 0.08, a: 0.008, d: 0.15,
        s: 0.6, r: last ? 0.4 : 0.1, vel: 0.08, cutoff: 2500, fenv: 1.6, q: 1,
        vib: last ? { rate: 5.5, depth: 12, delay: 0.12 } : null,
      }));
    });
    this._tone(out, t + 0.27, { types: ['triangle'], freq: mtof(60), dur: 0.45, a: 0.01, d: 0.2, s: 0.6, r: 0.4, vel: 0.12 });
    return end;
  },

  gameOver(t) {
    const out = [this._sfxIn, this._sfxRevHi];
    const notes = [67, 66, 63, 60];
    let end = t;
    notes.forEach((m, i) => {
      const last = i === notes.length - 1;
      end = Math.max(end, this._tone(out, t + i * 0.32, {
        types: ['sawtooth', 'triangle'], det: 10, freq: mtof(m), freq2: last ? mtof(m - 2) : null, glide: 0.9,
        dur: last ? 0.9 : 0.26, a: 0.02, d: 0.2, s: 0.65, r: last ? 0.7 : 0.15,
        vel: 0.09, cutoff: 1300, q: 1, vib: { rate: 4.5, depth: 15, delay: 0.1 },
      }));
    });
    this._tone(out, t + 0.96, { types: ['triangle'], freq: mtof(36), dur: 0.9, a: 0.05, d: 0.4, s: 0.6, r: 0.7, vel: 0.15 });
    return end;
  },

  menu(t) {
    return this._tone(this._sfxIn, t, { types: ['sine'], freq: 1250, dur: 0.012, a: 0.002, d: 0.02, s: 0.3, r: 0.03, vel: 0.05 });
  },

  select(t) {
    const out = [this._sfxIn, this._sfxRevLo];
    this._tone(out, t, { types: ['triangle', 'sine'], det: 4, freq: 880, dur: 0.04, a: 0.003, d: 0.05, s: 0.4, r: 0.08, vel: 0.08 });
    return this._tone(out, t + 0.06, { types: ['triangle', 'sine'], det: 4, freq: 1320, dur: 0.06, a: 0.003, d: 0.08, s: 0.4, r: 0.15, vel: 0.08 });
  },

  pause(t) {
    const out = [this._sfxIn, this._sfxRevLo];
    this._tone(out, t, { types: ['sine', 'triangle'], freq: 784, dur: 0.05, a: 0.005, d: 0.06, s: 0.4, r: 0.1, vel: 0.07 });
    return this._tone(out, t + 0.08, { types: ['sine', 'triangle'], freq: 523, dur: 0.08, a: 0.005, d: 0.08, s: 0.4, r: 0.15, vel: 0.07 });
  },

  countdown(t) {
    return this._tone([this._sfxIn, this._sfxRevLo], t, {
      types: ['sine', 'triangle'], det: 3, freq: 660, dur: 0.1, a: 0.004, d: 0.08, s: 0.5, r: 0.1, vel: 0.1,
    });
  },

  go(t) {
    const out = [this._sfxIn, this._sfxRevHi];
    this._tone(out, t, { types: ['square', 'sawtooth'], det: 8, freq: 880, dur: 0.25, a: 0.005, d: 0.15, s: 0.5, r: 0.25, vel: 0.07, cutoff: 3500, fenv: 1.5 });
    return this._tone(out, t, { types: ['square', 'sawtooth'], det: 8, freq: 1318.5, dur: 0.25, a: 0.005, d: 0.15, s: 0.5, r: 0.25, vel: 0.05, cutoff: 3500, fenv: 1.5 });
  },

  garbage(t) {
    this._noise(this._sfxIn, t, { ftype: 'lowpass', freq: 260, q: 2, dur: 0.25, a: 0.03, r: 0.2, vel: 0.25 });
    return this._tone(this._sfxIn, t, {
      types: ['sawtooth', 'sine'], det: 20, freq: 55, freq2: 45, glide: 0.4, dur: 0.3, a: 0.02, d: 0.2, s: 0.6, r: 0.2,
      vel: 0.18, cutoff: 220, q: 3, vib: { rate: 9, depth: 60, delay: 0 },
    });
  },

  highscore(t) {
    const out = [this._sfxIn, this._sfxRevHi];
    const seq = [72, 76, 79, 84, 79, 84, 88, 91];
    let end = t;
    seq.forEach((m, i) => {
      const last = i === seq.length - 1;
      end = Math.max(end, this._tone(out, t + i * 0.085, {
        types: ['triangle', 'square'], det: 6, freq: mtof(m), dur: last ? 0.5 : 0.06, a: 0.004, d: 0.1,
        s: 0.5, r: last ? 0.5 : 0.12, vel: 0.075, cutoff: 4500,
      }));
    });
    for (let i = 0; i < 6; i++) {
      this._tone(this._sfxRevHi, t + 0.7 + i * 0.05, { types: ['sine'], freq: mtof(96 + [0, 4, 7, 12, 7, 16][i]), dur: 0.02, a: 0.002, d: 0.08, s: 0.1, r: 0.25, vel: 0.04 });
    }
    return Math.max(end, t + 1.3);
  },
};

export default AudioEngine;
