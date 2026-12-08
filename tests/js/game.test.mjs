// Unit tests for the browser game engine. Run with: node --test tests/js
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, ROWS, COLS, secondsPerRow } from '../../web/js/game.js';
import { Bag, mulberry32, PIECE_TYPES, ROTATIONS } from '../../web/js/pieces.js';

const normal = {
  id: 'normal', gravity_multiplier: 1, lines_per_level: 10, lock_delay_ms: 500, preview_count: 5,
  ghost_allowed: true, hold_allowed: true, start_garbage_rows: 0, garbage_interval_sec: 0, score_multiplier: 1,
};

function newGame(opts = {}) {
  const events = [];
  const g = new Game({
    difficulty: { ...normal, ...(opts.diff || {}) }, startLevel: opts.level || 1, totalLevels: 30,
    rng: mulberry32(42), onEvent: (t, d) => events.push([t, d]),
  });
  return { g, events };
}

test('7-bag contains every piece once per bag', () => {
  const bag = new Bag(mulberry32(1));
  for (let n = 0; n < 5; n++) {
    const seven = Array.from({ length: 7 }, () => bag.next()).sort();
    assert.deepEqual(seven, [...PIECE_TYPES].sort());
  }
});

test('every rotation state has four cells', () => {
  for (const t of PIECE_TYPES) for (const r of ROTATIONS[t]) assert.equal(r.length, 4);
});

test('gravity gets faster every level and respects multiplier', () => {
  for (let l = 1; l < 30; l++) assert.ok(secondsPerRow(l + 1) < secondsPerRow(l));
  assert.ok(secondsPerRow(5, 2) < secondsPerRow(5, 1));
});

test('piece moves are blocked by walls', () => {
  const { g } = newGame();
  g.start();
  let moves = 0;
  while (g.move(-1)) moves++;
  assert.ok(moves > 0 && moves < COLS);
  assert.equal(g.move(-1), false);
});

test('hard drop scores 2 points per row and locks', () => {
  const { g, events } = newGame();
  g.start();
  const d = g.dropDistance();
  g.hardDrop();
  assert.equal(g.score, 2 * d);
  assert.ok(events.some(([t]) => t === 'lock'));
  assert.equal(g.stats.pieces, 1);
});

test('clearing four lines scores a tetrox and advances lines', () => {
  const { g, events } = newGame({ level: 3 });
  g.start();
  // Fill the bottom four rows except column 0, then drop a vertical I there.
  for (let y = ROWS - 4; y < ROWS; y++) for (let x = 1; x < COLS; x++) g.board[y][x] = 'G';
  g.piece = { type: 'I', rot: 1, x: -2, y: 0 };
  g.lastAction = null;
  const before = g.score;
  const d = g.dropDistance();
  g.hardDrop();
  const clear = events.find(([t]) => t === 'clear')[1];
  assert.equal(clear.lines, 4);
  assert.equal(clear.perfect, true);
  // 800*level + perfect clear 2000*level + hard drop
  assert.equal(g.score - before, 800 * 3 + 2000 * 3 + 2 * d);
  assert.equal(g.lines, 4);
  assert.equal(g.state, 'clearing');
  g.update(1000);
  assert.equal(g.state, 'playing');
  assert.ok(g.board.every((row) => row.every((c) => c === null)));
});

test('level increases after lines_per_level lines', () => {
  const { g, events } = newGame({ diff: { lines_per_level: 2 } });
  g.start();
  for (let y = ROWS - 2; y < ROWS; y++) for (let x = 1; x < COLS; x++) g.board[y][x] = 'G';
  g.board[ROWS - 3][5] = 'G'; // avoid perfect clear
  g.piece = { type: 'I', rot: 1, x: -2, y: 0 };
  g.hardDrop();
  assert.equal(g.lines, 2);
  assert.equal(g.level, 2);
  assert.ok(events.some(([t, d]) => t === 'levelUp' && d.level === 2));
});

test('T-spin double is detected', () => {
  const { g, events } = newGame();
  g.start();
  // Classic TSD slot at columns 3-5 on the bottom two rows.
  const b = g.board;
  for (let x = 0; x < COLS; x++) {
    b[ROWS - 1][x] = x === 4 ? null : 'G';
    b[ROWS - 2][x] = x >= 3 && x <= 5 ? null : 'G';
  }
  b[ROWS - 3][3] = 'G'; // overhang
  b[ROWS - 3][7] = 'G';
  g.piece = { type: 'T', rot: 2, x: 3, y: ROWS - 3 }; // pointing down into the slot
  assert.ok(g.fits(g.piece));
  g.lastAction = 'rotate';
  g.lastKick = 0;
  g.lock();
  const clear = events.find(([t]) => t === 'clear')[1];
  assert.equal(clear.tspin, 'full');
  assert.equal(clear.lines, 2);
});

test('rising garbage can end the game', () => {
  const { g, events } = newGame({ diff: { garbage_interval_sec: 1 } });
  g.start();
  for (let y = 0; y < ROWS; y++) g.board[y][0] = 'G';
  g.update(1001);
  assert.equal(g.state, 'over');
  assert.ok(events.some(([t]) => t === 'gameOver'));
});

test('hold swaps once per piece and respects hold_allowed', () => {
  const { g } = newGame();
  g.start();
  const first = g.piece.type;
  assert.equal(g.hold(), true);
  assert.equal(g.holdType, first);
  assert.equal(g.hold(), false);
  const { g: g2 } = newGame({ diff: { hold_allowed: false } });
  g2.start();
  assert.equal(g2.hold(), false);
});

test('score multiplier is applied', () => {
  const { g } = newGame({ diff: { score_multiplier: 3 } });
  g.start();
  const d = g.dropDistance();
  g.hardDrop();
  assert.equal(g.score, 3 * 2 * d);
});
