// Piece definitions, rotation states, wall-kick tables and the 7-bag
// randomiser.
//
// Coordinates: x grows to the right, y grows DOWN (row 0 is the top of the
// board). Kick tables are written in the conventional "y up" notation and
// converted when they are used.

export const PIECE_TYPES = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'];

// Spawn-orientation shapes in their bounding boxes.
const SHAPES = {
  I: [
    [0, 0, 0, 0],
    [1, 1, 1, 1],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ],
  O: [
    [1, 1],
    [1, 1],
  ],
  T: [
    [0, 1, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  S: [
    [0, 1, 1],
    [1, 1, 0],
    [0, 0, 0],
  ],
  Z: [
    [1, 1, 0],
    [0, 1, 1],
    [0, 0, 0],
  ],
  J: [
    [1, 0, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  L: [
    [0, 0, 1],
    [1, 1, 1],
    [0, 0, 0],
  ],
};

function rotateCW(m) {
  const n = m.length;
  const out = [];
  for (let r = 0; r < n; r++) {
    out.push([]);
    for (let c = 0; c < n; c++) out[r].push(m[n - 1 - c][r]);
  }
  return out;
}

function cellsOf(m) {
  const cells = [];
  for (let r = 0; r < m.length; r++) {
    for (let c = 0; c < m.length; c++) if (m[r][c]) cells.push([c, r]);
  }
  return cells;
}

// ROTATIONS[type][state] = list of [x, y] cells relative to the box origin.
export const ROTATIONS = {};
export const BOX_SIZE = {};
for (const t of PIECE_TYPES) {
  let m = SHAPES[t];
  BOX_SIZE[t] = m.length;
  ROTATIONS[t] = [];
  for (let s = 0; s < 4; s++) {
    ROTATIONS[t].push(cellsOf(m));
    m = rotateCW(m);
  }
}

// SRS kick tables, key "from>to", offsets in (x, y-up).
const KICKS_JLSTZ = {
  '0>1': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '1>0': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '1>2': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '2>1': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '2>3': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '3>2': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '3>0': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '0>3': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};

const KICKS_I = {
  '0>1': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '1>0': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '1>2': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
  '2>1': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '2>3': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '3>2': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '3>0': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '0>3': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};

// Simple kicks for 180-degree rotation.
const KICKS_180 = [[0, 0], [0, 1], [1, 0], [-1, 0], [1, 1], [-1, 1], [0, -1]];

/** Returns kick offsets as [dx, dy] in board coordinates (y down). */
export function kicksFor(type, from, to) {
  if (type === 'O') return [[0, 0]];
  let list;
  if ((from + 2) % 4 === to) list = KICKS_180;
  else list = (type === 'I' ? KICKS_I : KICKS_JLSTZ)[`${from}>${to}`];
  return list.map(([x, y]) => [x, -y]);
}

/** Seeded PRNG (mulberry32). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 7-bag randomiser: every run of seven pieces contains each type once, which
 * avoids long droughts and floods.
 */
export class Bag {
  constructor(rng = Math.random) {
    this.rng = rng;
    this.queue = [];
  }

  refill() {
    const bag = PIECE_TYPES.slice();
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    this.queue.push(...bag);
  }

  next() {
    if (this.queue.length <= 7) this.refill();
    return this.queue.shift();
  }

  peek(n) {
    while (this.queue.length < n + 1) this.refill();
    return this.queue.slice(0, n);
  }
}
