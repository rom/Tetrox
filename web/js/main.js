// Tetrox web client: application controller. Wires together the game engine,
// renderer, background, audio, input, settings UI and highscore API.

import { Game } from './game.js';
import { Renderer } from './renderer.js';
import { Background } from './background.js';
import { Input } from './input.js';
import { AudioEngine } from './audio.js';
import { api, OFFLINE_CONFIG } from './api.js';
import {
  ACTIONS, BACKGROUNDS, BLOCK_STYLES, THEMES, keyLabel, loadSettings, resetSettings, resolveTheme, saveSettings,
} from './settings.js';
import { PIECE_TYPES } from './pieces.js';
import { liveText, locale, onLang, pickLang, setLang, t as tr } from './i18n.js';
import { mountFlags, showFlags } from './flags.js';

const $ = (id) => document.getElementById(id);

const app = {
  cfg: OFFLINE_CONFIG,
  online: false,
  settings: loadSettings(),
  theme: null,
  game: null,
  mode: 'menu', // menu | countdown | playing | paused | over
  difficulty: null,
  startLevel: 1,
  token: null,
  screen: null,
  screenStack: [],
  displayScore: 0,
  best: {}, // difficulty -> best score
  scoresTab: null,
  lastRank: 0,
  overScores: null, // what is shown under the final score
};

setLang(pickLang(app.settings.lang)); // before the page is filled in

const audio = new AudioEngine({ totalLevels: 30 });
const bg = new Background($('bg'));
const renderer = new Renderer({
  board: $('board'), hold: $('hold'), next: $('next'), fx: $('fx'), stage: $('stage'),
  getSettings: () => app.settings,
});
const input = new Input({
  getSettings: () => app.settings,
  onAction,
  onSoftDrop: (on) => app.game && app.game.setSoftDrop(on),
  isActive: () => app.mode === 'playing',
});

// ------------------------------------------------------------- utilities

function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function fmtNum(n) {
  return Math.round(n).toLocaleString(locale());
}

let toastTimer = 0;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

function difficultyById(id) {
  return app.cfg.difficulties.find((d) => d.id === id) || app.cfg.difficulties[0];
}

function persist() {
  saveSettings(app.settings);
}

// ------------------------------------------------------------- screens

function showScreen(name, push = true) {
  showFlags(true);
  if (push && app.screen && app.screen !== name) app.screenStack.push(app.screen);
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== `screen-${name}`;
  $('overlay').classList.remove('hidden');
  app.screen = name;
  if (name === 'scores') loadScoresScreen(app.scoresTab || app.difficulty.id);
  if (name === 'settings') buildSettings();
  if (name === 'help') buildKeysHelp();
  const scr = $(`screen-${name}`);
  const first = scr.querySelector('.btn-primary') || scr.querySelector('button');
  if (first && name !== 'over') first.focus({ preventScroll: true });
}

function back() {
  audio.sfx('menu');
  const prev = app.screenStack.pop();
  if (prev) showScreen(prev, false);
  else showScreen(app.mode === 'paused' ? 'pause' : 'title', false);
}

function hideOverlay() {
  $('overlay').classList.add('hidden');
  for (const s of document.querySelectorAll('.screen')) s.hidden = true;
  app.screen = null;
  app.screenStack = [];
  updateFlags();
}

/** The flags stay beside the top bar, except where that floats over the game. */
function updateFlags() {
  showFlags(!!app.screen || !document.body.classList.contains('short'));
}

/** Everything the page shows that setLang() cannot translate by itself. */
function relabel() {
  buildDifficulties();
  $('stat-diff').textContent = tr(app.difficulty.name);
  buildScoreTabs();
  updateVersionNote();
  updateBest();
  $('song-title').textContent = songName(app.game ? app.game.level : app.startLevel);
  if (app.screen === 'scores') loadScoresScreen(app.scoresTab);
  if (app.screen === 'settings') buildSettings();
  if (app.screen === 'help') buildKeysHelp();
  if (app.screen === 'over') buildFinalStats();
}

// ---------------------------------------------------------------- layout

function touchWanted() {
  const t = app.settings.touchControls;
  if (t === 'on') return true;
  if (t === 'off') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * Responsive game layout. Three arrangements, chosen by screen shape:
 *
 * - classic: hold + stats left of the board, next queue right of it
 *   (desktops, tablets, wide windows);
 * - strip: on portrait phones the side panels would eat most of the
 *   width, so hold | stats | next move into one row above the board;
 * - touch-side: touch screens in landscape put the touch controls in two
 *   thumb clusters at the screen edges instead of below the board. On short
 *   screens (phones) the top bar also floats, giving the board the full height.
 *
 * The board cell size is the largest that fits; strip is used when it gives
 * a clearly bigger board than classic.
 */
function layout() {
  const body = document.body;
  const root = document.documentElement.style;
  const touch = $('touch');
  const wantTouch = touchWanted();
  touch.hidden = !wantTouch;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const landscape = W > H;
  const side = wantTouch && landscape;
  const short = side && H < 560;
  body.classList.toggle('touch-side', side);
  body.classList.toggle('short', short);
  updateFlags();

  // Thumb-cluster button size and the width each cluster reserves.
  const tb = side ? Math.round(Math.max(46, Math.min(66, H * 0.13, W * 0.055))) : 54;
  root.setProperty('--tb', tb + 'px');
  const reserve = side ? 3 * tb + 2 * 8 + 24 : 0;

  body.classList.remove('strip');
  const topbar = short ? 0 : document.querySelector('.topbar').offsetHeight;
  const touchH = wantTouch && !side ? touch.offsetHeight : 0;
  const availH = H - topbar - touchH;
  const clamp = (v) => Math.max(10, Math.min(46, Math.floor(v)));

  // classic: wide side panels unless narrow ones give a bigger board
  const classicCell = (w) => clamp(Math.min((availH - 28) / 20.6, (W - 2 * reserve - 16 - 64) / (10 + 2 * w + 1.2)));
  const narrow = classicCell(3.1) > classicCell(4.4);
  const pw = narrow ? 3.1 : 4.4;
  const classic = classicCell(pw);

  // strip (portrait only)
  let mode = 'classic';
  let cell = classic;
  let stripCell = 0;
  const stripNext = W < 400 ? 2 : 3;
  if (!landscape && W < 600) {
    // Width: hold (4.4 s) + next (4.4 s + 3.6 s per extra piece) + ~160 px of stats + gaps.
    stripCell = Math.max(8, Math.min(16, Math.floor((W - 16 - 36 - 160) / (8.8 + 3.6 * (stripNext - 1)))));
    const stripH = Math.max(62, stripCell * 2.6 + 26);
    const strip = clamp(Math.min((availH - stripH - 30) / 20.2, (W - 22) / 10));
    if (strip > classic) {
      mode = 'strip';
      cell = strip;
    }
  }

  body.classList.toggle('strip', mode === 'strip');
  body.classList.toggle('compact', mode === 'classic' && narrow);
  root.setProperty('--cell', cell + 'px');
  root.setProperty('--pw', pw);
  root.setProperty('--reserve', reserve + 'px');
  renderer.resize(cell, { pw, strip: mode === 'strip', stripCell, stripNext });

  if (mode === 'strip') {
    // Refine with the strip's real height now that it is laid out.
    const row = document.querySelector('.stage .stats').offsetHeight;
    const hold = document.querySelector('.panel-left .card').offsetHeight;
    const stripH = Math.max(row, hold);
    const refined = clamp(Math.min((availH - stripH - 30) / 20.2, (W - 22) / 10));
    if (refined !== cell) {
      root.setProperty('--cell', refined + 'px');
      renderer.resize(refined, { pw, strip: true, stripCell, stripNext });
    }
  }
}

// ----------------------------------------------------------------- theme

function applyTheme() {
  const t = resolveTheme(app.settings);
  app.theme = t;
  const root = document.documentElement.style;
  root.setProperty('--accent', t.accent);
  root.setProperty('--accent2', t.accent2);
  root.setProperty('--text', t.text);
  root.setProperty('--panel', t.panel);
  renderer.setTheme(t);
  bg.configure(app.game ? app.game.level : app.startLevel, t, app.settings.background);
  buildLogo();
}

function applySettings() {
  const s = app.settings;
  applyTheme();
  audio.setMasterVolume(s.masterVolume);
  audio.setMusicVolume(s.musicVolume);
  audio.setSfxVolume(s.sfxVolume);
  audio.setMusicEnabled(s.music);
  audio.setSfxEnabled(s.sfx);
  $('btn-music').classList.toggle('off', !s.music);
  document.body.classList.toggle('reduced-motion', s.reducedMotion);
  bg.motion = s.reducedMotion ? 0.15 : 1;
  $('song-card').hidden = !s.showSongTitle;
  layout();
}

function buildLogo() {
  const logo = $('logo');
  logo.replaceChildren();
  const letters = 'TETROX';
  const order = ['T', 'I', 'L', 'S', 'Z', 'J'];
  [...letters].forEach((ch, i) => {
    const span = el('span', { text: ch });
    span.style.setProperty('--c', app.theme.pieces[order[i]]);
    span.style.setProperty('--i', String(i));
    logo.append(span);
  });
}

// ------------------------------------------------------------- title menu

function buildDifficulties() {
  const grid = $('difficulty-grid');
  grid.replaceChildren();
  for (const d of app.cfg.difficulties) {
    const card = el('button', {
      type: 'button', class: 'diff-card', role: 'radio', 'aria-checked': String(d.id === app.difficulty.id),
      onclick: () => selectDifficulty(d.id, true),
    },
    el('span', { class: 'name', text: tr(d.name) }),
    el('span', { class: 'desc', text: tr(d.description || '') }),
    el('span', { class: 'mult', text: `×${d.score_multiplier.toLocaleString(locale())}` }));
    card.style.setProperty('--dc', d.color || 'var(--accent)');
    card.dataset.id = d.id;
    grid.append(card);
  }
}

function selectDifficulty(id, sound) {
  app.difficulty = difficultyById(id);
  app.settings.difficulty = app.difficulty.id;
  persist();
  for (const c of document.querySelectorAll('.diff-card')) c.setAttribute('aria-checked', String(c.dataset.id === id));
  const badge = $('stat-diff');
  badge.textContent = tr(app.difficulty.name);
  badge.style.color = app.difficulty.color || '';
  if (sound) audio.sfx('select');
  refreshBest();
}

async function refreshBest() {
  if (!app.online) return;
  try {
    const r = await api.scores(app.difficulty.id);
    app.best[app.difficulty.id] = r.scores.length ? r.scores[0].score : 0;
  } catch {
    /* ignore */
  }
  updateBest();
}

function updateBest() {
  const b = app.best[app.difficulty.id];
  setFitText('stat-best', b ? fmtNum(b) : '—');
}

// ------------------------------------------------------------------- game

function onAction(action) {
  if (action === 'pause') {
    if (app.mode === 'playing') pauseGame();
    else if (app.mode === 'paused' && app.screen === 'pause') resumeGame();
    return;
  }
  if (action === 'mute') {
    toggleMusic();
    return;
  }
  if (app.mode !== 'playing') return;
  const g = app.game;
  switch (action) {
    case 'left':
      if (g.move(-1)) audio.sfx('move');
      break;
    case 'right':
      if (g.move(1)) audio.sfx('move');
      break;
    case 'rotateCW':
      g.rotate(1);
      break;
    case 'rotateCCW':
      g.rotate(-1);
      break;
    case 'rotate180':
      g.rotate(2);
      break;
    case 'hardDrop':
      g.hardDrop();
      break;
    case 'hold':
      g.hold();
      break;
    case 'restart':
      startGame();
      break;
    default:
      break;
  }
}

let hardDropped = false;

function onGameEvent(type, d) {
  const g = app.game;
  renderer.onEvent(type, d, g);
  switch (type) {
    case 'rotate':
      audio.sfx('rotate');
      break;
    case 'softDrop':
      audio.sfx('softDrop');
      break;
    case 'hardDrop':
      hardDropped = true;
      audio.sfx('hardDrop');
      break;
    case 'lock':
      if (!hardDropped) audio.sfx('lock');
      hardDropped = false;
      break;
    case 'hold':
      audio.sfx('hold');
      break;
    case 'clear':
      if (d.lines > 0) audio.sfx('clear', { lines: d.lines, combo: Math.max(0, d.combo), b2b: d.b2b, tspin: !!d.tspin });
      else if (d.tspin) audio.sfx('tspin');
      bg.kick(0.25 * d.lines + (d.lines >= 4 ? 0.6 : 0));
      break;
    case 'levelUp':
      audio.sfx('levelUp');
      setLevelMusic(d.level);
      bg.configure(d.level, app.theme, app.settings.background);
      bg.kick(1);
      showBanner(tr('LEVEL {n}', { n: d.level }), app.settings.showSongTitle ? `♫ ${songName(d.level)}` : '');
      break;
    case 'garbage':
      audio.sfx('garbage');
      break;
    case 'gameOver':
      onGameOver();
      break;
    default:
      break;
  }
}

function songName(level) {
  try {
    const s = audio.describeSong(level);
    return tr('{title} in {key} {scale}', { title: s.title, key: s.key, scale: tr(s.scale) });
  } catch {
    return tr('Level {n}', { n: level });
  }
}

function setLevelMusic(level) {
  audio.playLevelMusic(level, { difficulty: app.difficulty.id, totalLevels: app.cfg.levels });
  $('song-title').textContent = songName(level);
}

function showBanner(big, small) {
  const b = $('banner');
  b.replaceChildren(el('span', { class: 'big', text: big }), small ? el('span', { class: 'small', text: small }) : null);
  b.classList.remove('show');
  void b.offsetWidth; // restart the CSS animation
  b.classList.add('show');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let gameSerial = 0;

async function startGame() {
  audio.unlock();
  const serial = ++gameSerial;
  app.startLevel = Number($('start-level').value) || 1;
  const diff = app.difficulty;
  hardDropped = false;
  app.game = new Game({
    difficulty: diff,
    startLevel: app.startLevel,
    totalLevels: app.cfg.levels,
    softDropFactor: app.settings.softDropFactor,
    onEvent: (t, d) => onGameEvent(t, d),
  });
  app.displayScore = 0;
  app.lastRank = 0;
  renderer.reset();
  input.releaseAll();
  bg.configure(app.startLevel, app.theme, app.settings.background);
  setLevelMusic(app.startLevel);
  hideOverlay();
  app.mode = 'countdown';
  $('board-wrap').classList.remove('danger');
  updateBest();

  app.token = null;
  if (app.online) {
    api.newSession(diff.id, app.startLevel)
      .then((r) => { if (serial === gameSerial) app.token = r.token; })
      .catch((e) => console.warn('session', e));
  }

  const cd = $('countdown');
  const steps = app.settings.reducedMotion ? ['GO'] : ['3', '2', '1', 'GO'];
  for (const s of steps) {
    if (serial !== gameSerial) return;
    cd.replaceChildren(el('span', { text: s === 'GO' ? tr('GO') : s }));
    cd.classList.remove('tick');
    void cd.offsetWidth;
    cd.classList.add('tick');
    audio.sfx(s === 'GO' ? 'go' : 'countdown');
    await sleep(s === 'GO' ? 350 : 600);
  }
  cd.replaceChildren();
  if (serial !== gameSerial) return;
  app.game.start();
  app.mode = 'playing';
  showBanner(tr('LEVEL {n}', { n: app.startLevel }), app.settings.showSongTitle ? `♫ ${songName(app.startLevel)}` : '');
}

function pauseGame() {
  if (app.mode !== 'playing') return;
  app.mode = 'paused';
  input.releaseAll();
  if (app.game) app.game.setSoftDrop(false);
  audio.pauseMusic();
  audio.sfx('pause');
  showScreen('pause');
}

function resumeGame() {
  if (app.mode !== 'paused') return;
  hideOverlay();
  audio.resumeMusic();
  audio.sfx('select');
  app.mode = 'playing';
}

function quitToMenu() {
  gameSerial++;
  app.mode = 'menu';
  app.game = null;
  renderer.reset();
  audio.stopMusic();
  showScreen('title', false);
  app.screenStack = [];
}

async function onGameOver() {
  const g = app.game;
  app.mode = 'over';
  input.releaseAll();
  audio.stopMusic(1.2);
  audio.sfx('gameOver');
  $('board-wrap').classList.remove('danger');
  const serial = gameSerial;
  await sleep(1400);
  if (serial !== gameSerial) return;

  app.overScores = null;
  buildFinalStats();
  const form = $('name-form');
  form.hidden = true;
  liveText($('name-msg'), null);
  showScreen('over', false);
  app.screenStack = [];

  let list = [];
  if (app.online) {
    try {
      list = (await api.scores(app.difficulty.id)).scores;
    } catch {
      /* offline */
    }
  }
  const topN = app.cfg.top_n;
  const qualifies = g.score > 0 && (list.length < topN || g.score > list[list.length - 1].score);
  if (qualifies && app.online && app.token) {
    form.hidden = false;
    const inp = $('name-input');
    inp.maxLength = app.cfg.max_name_length;
    inp.value = app.settings.playerName || '';
    inp.focus();
    inp.select();
    audio.sfx('highscore');
  } else if (qualifies && !app.online) {
    app.overScores = { offline: true };
  }
  if (list.length) app.overScores = { list, rank: 0 };
  buildFinalStats();
  if (!form.hidden) return;
  $('btn-again').focus();
}

/** The numbers and the score table on the game over screen. */
function buildFinalStats() {
  const g = app.game;
  if (!g) return;
  $('final-score').textContent = fmtNum(g.score);
  const items = [
    [tr('Level'), g.level], [tr('Lines'), g.lines], [tr('Time'), fmtTime(g.timeMs)], [tr('Pieces'), g.stats.pieces],
    ['Tetrox', g.stats.quads], [tr('T-Spins'), g.stats.tspins], [tr('Max combo'), Math.max(0, g.stats.maxCombo)],
    [tr('PPS'), (g.stats.pieces / Math.max(1, g.timeMs / 1000)).toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })],
  ];
  $('final-stats').replaceChildren(
    ...items.map(([k, v]) => el('div', {}, el('span', { text: k }), el('strong', { text: String(v) }))));
  const o = app.overScores;
  $('over-scores').replaceChildren(...(!o ? [] : o.offline
    ? [el('p', { class: 'hint', text: tr('Server unreachable – high scores cannot be saved in offline mode.') })]
    : [scoresTable(o.list, o.rank, true)]));
}

async function submitScore(ev) {
  ev.preventDefault();
  const g = app.game;
  const name = $('name-input').value.trim();
  if (!name) return;
  $('btn-submit').disabled = true;
  try {
    const r = await api.submit({
      token: app.token, name, score: g.score, lines: g.lines, level: g.level, duration_ms: Math.max(1, Math.round(g.timeMs)),
    });
    app.settings.playerName = name;
    persist();
    app.token = null;
    $('name-form').hidden = true;
    app.lastRank = r.rank;
    if (r.scores.length) app.best[app.difficulty.id] = r.scores[0].score;
    app.overScores = { list: r.scores, rank: r.rank };
    buildFinalStats();
    toast(r.rank ? tr('You placed #{n}!', { n: r.rank }) : tr('Score saved.'));
    audio.sfx('select');
    $('btn-again').focus();
  } catch (e) {
    liveText($('name-msg'), () => tr('Could not save score: {error}', { error: tr(e.message) }));
  } finally {
    $('btn-submit').disabled = false;
  }
}

// ------------------------------------------------------------ highscores

function scoresTable(list, highlight, compact) {
  const table = el('table', { class: 'scores' });
  if (compact) {
    table.append(el('thead', {}, el('tr', {},
      el('th', { text: '#' }), el('th', { text: tr('Name') }), el('th', { class: 'num', text: tr('Score') }),
      el('th', { class: 'num', text: tr('Level') }))));
  }
  const body = el('tbody');
  fillScores(body, list, highlight, compact);
  table.append(body);
  return table;
}

function fillScores(body, list, highlight, compact) {
  body.replaceChildren();
  if (!list.length) {
    body.append(el('tr', { class: 'empty' }, el('td', { colspan: '7', text: tr('No scores yet – be the first!') })));
    return;
  }
  list.forEach((s, i) => {
    const rank = s.rank || i + 1;
    const tr = el('tr', { class: `rank-${rank}${rank === highlight ? ' highlight' : ''}` },
      el('td', { text: String(rank) }),
      el('td', { text: s.name }),
      el('td', { class: 'num', text: fmtNum(s.score) }));
    if (!compact) {
      tr.append(
        el('td', { class: 'num', text: String(s.lines) }),
        el('td', { class: 'num', text: String(s.level) }),
        el('td', { class: 'num hide-xs', text: fmtTime(s.duration_ms) }),
        el('td', { class: 'hide-sm', text: new Date(s.date).toLocaleDateString(locale()) }),
      );
    } else tr.append(el('td', { class: 'num', text: String(s.level) }));
    body.append(tr);
  });
}

function buildScoreTabs() {
  const tabs = $('score-tabs');
  tabs.replaceChildren();
  const all = [...app.cfg.difficulties.map((d) => [d.id, tr(d.name)]), ['all', tr('All')]];
  for (const [id, name] of all) {
    tabs.append(el('button', {
      type: 'button', class: 'tab', role: 'tab', dataset: { id },
      text: name, onclick: () => { audio.sfx('menu'); loadScoresScreen(id); },
    }));
  }
}

async function loadScoresScreen(id) {
  app.scoresTab = id;
  for (const t of $('score-tabs').children) t.classList.toggle('active', t.dataset.id === id);
  const body = $('scores-body');
  if (!app.online) {
    body.replaceChildren(el('tr', { class: 'empty' }, el('td', { colspan: '7', text: tr('Server unreachable – offline mode.') })));
    return;
  }
  try {
    const r = await api.scores(id);
    if (app.scoresTab !== id) return;
    fillScores(body, r.scores, id === app.difficulty.id ? app.lastRank : 0, false);
  } catch (e) {
    body.replaceChildren(el('tr', { class: 'empty' }, el('td', { colspan: '7', text: tr('Could not load scores: {error}', { error: tr(e.message) }) })));
  }
}

// --------------------------------------------------------------- settings

let settingsBound = false;

function buildKeymap() {
  const km = $('keymap');
  km.replaceChildren();
  const used = new Map();
  for (const [a, codes] of Object.entries(app.settings.keys)) {
    for (const c of codes) if (c) used.set(c, (used.get(c) || 0) + 1);
  }
  for (const a of ACTIONS) {
    km.append(el('span', { class: 'action', text: tr(a.label) }));
    for (let slot = 0; slot < 2; slot++) {
      const code = app.settings.keys[a.id]?.[slot] || '';
      const btn = el('button', {
        type: 'button', class: 'key-slot', text: keyLabel(code), title: tr('Click, then press a key (Backspace clears)'),
      });
      if (code && used.get(code) > 1) btn.classList.add('conflict');
      btn.addEventListener('click', () => {
        for (const b of km.querySelectorAll('.listening')) b.classList.remove('listening');
        btn.classList.add('listening');
        btn.textContent = tr('press a key…');
        input.captureNext((newCode) => {
          const keys = app.settings.keys;
          if (newCode === 'Backspace' || newCode === 'Delete') {
            keys[a.id][slot] = '';
          } else {
            // A key can only do one thing: remove it from other actions.
            for (const other of Object.keys(keys)) {
              keys[other] = keys[other].map((c) => (c === newCode ? '' : c));
            }
            keys[a.id][slot] = newCode;
          }
          persist();
          audio.sfx('select');
          buildKeymap();
        });
      });
      km.append(btn);
    }
  }
}

function bindRange(id, outId, get, set, fmt) {
  const inp = $(id);
  const out = $(outId);
  inp.value = get();
  out.textContent = fmt(get());
  if (!settingsBound) {
    inp.addEventListener('input', () => {
      set(Number(inp.value));
      out.textContent = fmt(Number(inp.value));
      persist();
    });
  }
}

function bindCheck(id, key, after) {
  const inp = $(id);
  inp.checked = !!app.settings[key];
  if (!settingsBound) {
    inp.addEventListener('change', () => {
      app.settings[key] = inp.checked;
      persist();
      audio.sfx('menu');
      if (after) after();
    });
  }
}

function fillSelect(id, options, value, onChange) {
  const sel = $(id);
  sel.replaceChildren();
  for (const [v, label] of Object.entries(options)) sel.append(el('option', { value: v, text: tr(label) }));
  sel.value = value;
  if (!settingsBound) sel.addEventListener('change', () => onChange(sel.value));
}

function buildColors() {
  const box = $('colors');
  box.replaceChildren();
  const base = THEMES[app.settings.theme] || THEMES.neon;
  for (const t of PIECE_TYPES) {
    const inp = el('input', { type: 'color', value: app.theme.pieces[t], 'aria-label': tr('Colour of the {piece} piece', { piece: t }) });
    inp.addEventListener('input', () => {
      app.settings.customColors = { ...app.settings.customColors, [t]: inp.value };
      persist();
      applyTheme();
    });
    box.append(el('label', { class: 'color-item' }, inp, el('span', { text: t })));
  }
  box.append(el('button', {
    type: 'button', class: 'btn', text: tr('Reset colours'),
    onclick: () => {
      app.settings.customColors = {};
      persist();
      applyTheme();
      buildColors();
    },
  }));
  void base;
}

function buildSettings() {
  const s = app.settings;
  buildKeymap();
  bindRange('set-das', 'das-out', () => s.das, (v) => (s.das = v), (v) => `${v} ms`);
  bindRange('set-arr', 'arr-out', () => s.arr, (v) => (s.arr = v), (v) => (v === 0 ? tr('instant') : `${v} ms`));
  bindRange('set-sdf', 'sdf-out', () => s.softDropFactor, (v) => {
    s.softDropFactor = v;
    if (app.game) app.game.softDropFactor = v;
  }, (v) => (v === 0 ? tr('instant') : `${v}×`));
  const pct = (v) => `${Math.round(v)}%`;
  bindRange('vol-master', 'vol-master-out', () => s.masterVolume * 100, (v) => { s.masterVolume = v / 100; audio.setMasterVolume(s.masterVolume); }, pct);
  bindRange('vol-music', 'vol-music-out', () => s.musicVolume * 100, (v) => { s.musicVolume = v / 100; audio.setMusicVolume(s.musicVolume); }, pct);
  bindRange('vol-sfx', 'vol-sfx-out', () => s.sfxVolume * 100, (v) => { s.sfxVolume = v / 100; audio.setSfxVolume(s.sfxVolume); }, pct);

  const themes = Object.fromEntries(Object.entries(THEMES).map(([k, v]) => [k, v.name]));
  fillSelect('set-theme', themes, s.theme, (v) => { s.theme = v; persist(); applyTheme(); buildColors(); audio.sfx('select'); });
  fillSelect('set-block', BLOCK_STYLES, s.blockStyle, (v) => { s.blockStyle = v; persist(); applyTheme(); audio.sfx('select'); });
  fillSelect('set-bg', BACKGROUNDS, s.background, (v) => { s.background = v; persist(); applyTheme(); });
  fillSelect('set-touch', { auto: 'Automatic', on: 'Always', off: 'Never' }, s.touchControls, (v) => { s.touchControls = v; persist(); layout(); });
  buildColors();

  bindCheck('set-ghost', 'ghost');
  bindCheck('set-grid', 'grid');
  bindCheck('set-particles', 'particles');
  bindCheck('set-shake', 'shake');
  bindCheck('set-smooth', 'smooth');
  bindCheck('set-reduced', 'reducedMotion', applySettings);
  bindCheck('set-music', 'music', applySettings);
  bindCheck('set-sfx', 'sfx', applySettings);
  bindCheck('set-songtitle', 'showSongTitle', applySettings);

  const name = $('set-name');
  name.maxLength = app.cfg.max_name_length;
  name.value = s.playerName || '';
  if (!settingsBound) {
    name.addEventListener('input', () => { s.playerName = name.value; persist(); });
    $('btn-test-sfx').addEventListener('click', async () => {
      await audio.unlock();
      audio.sfx('clear', { lines: 4, combo: 0, b2b: false, tspin: false });
    });
    $('btn-reset-settings').addEventListener('click', () => {
      const { playerName, lang } = app.settings;
      app.settings = resetSettings();
      app.settings.playerName = playerName;
      app.settings.lang = lang;
      app.settings.difficulty = app.difficulty.id;
      persist();
      applySettings();
      settingsBound = true;
      buildSettings();
      toast(tr('Settings reset to defaults'));
    });
    for (const tab of $('settings-tabs').children) {
      tab.addEventListener('click', () => {
        audio.sfx('menu');
        for (const t of $('settings-tabs').children) t.classList.toggle('active', t === tab);
        for (const p of document.querySelectorAll('.tab-panel')) p.hidden = p.dataset.panel !== tab.dataset.tab;
      });
    }
  }
  settingsBound = true;
}

function buildKeysHelp() {
  const box = $('keys-help');
  box.replaceChildren();
  for (const a of ACTIONS) {
    const keys = app.settings.keys[a.id].filter(Boolean);
    const row = el('div', {}, `${tr(a.label)}: `);
    keys.forEach((k, i) => {
      if (i) row.append(' / ');
      row.append(el('kbd', { text: keyLabel(k) }));
    });
    box.append(row);
  }
}

function toggleMusic() {
  app.settings.music = !app.settings.music;
  persist();
  applySettings();
  if (app.settings.music && app.game && app.mode !== 'over') setLevelMusic(app.game.level);
  toast(app.settings.music ? tr('Music on') : tr('Music off'), 1200);
}

// ------------------------------------------------------------------ HUD

/** Set text and shrink the font until it fits its box (narrow phone panels). */
function setFitText(id, text) {
  const e = $(id);
  if (e.textContent === text) return;
  const grew = text.length !== e.textContent.length;
  e.textContent = text;
  if (!grew) return;
  e.style.fontSize = '';
  let size = parseFloat(getComputedStyle(e).fontSize);
  while (e.scrollWidth > e.clientWidth && size > 9) {
    size -= 1;
    e.style.fontSize = size + 'px';
  }
}

let lastDanger = false;

function updateHud(dt) {
  const g = app.game;
  if (!g) return;
  // animated score counter
  const diff = g.score - app.displayScore;
  app.displayScore = Math.abs(diff) < 1 ? g.score : app.displayScore + diff * Math.min(1, dt / 120);
  setFitText('stat-score', fmtNum(app.displayScore));
  setFitText('stat-level', g.level >= app.cfg.levels ? `${g.level} MAX` : String(g.level));
  setFitText('stat-lines', String(g.lines));
  setFitText('stat-time', fmtTime(g.timeMs));
  const lpl = g.diff.lines_per_level;
  const into = g.level >= app.cfg.levels ? lpl : g.lines - (g.level - g.startLevel) * lpl;
  $('stat-progress').style.width = `${Math.max(0, Math.min(100, (into / lpl) * 100))}%`;

  const h = g.stackHeight();
  const danger = g.state !== 'over' && h >= 15;
  if (danger !== lastDanger) {
    $('board-wrap').classList.toggle('danger', danger);
    lastDanger = danger;
  }
  const intensity = Math.max(0, Math.min(1, (h - 8) / 10));
  bg.danger += (intensity - bg.danger) * Math.min(1, dt / 500);
  audio.setIntensity(intensity);
}

// ------------------------------------------------------------- main loop

let last = performance.now();
const loopErrors = new Map();
/** Run one part of a frame; an error is logged (once per kind) but never stops the loop. */
function safely(name, fn) {
  try {
    fn();
  } catch (e) {
    const key = `${name}: ${e && e.message}`;
    if (!loopErrors.has(key)) {
      loopErrors.set(key, true);
      console.error(`frame ${name} failed`, e);
    }
  }
}

function frame(now) {
  // Schedule the next frame first: nothing below may ever freeze the game.
  requestAnimationFrame(frame);
  const dt = Math.min(50, Math.max(0, now - last));
  last = now;
  if (app.mode === 'playing' && app.game) {
    safely('input', () => input.update(dt));
    safely('game', () => app.game.update(dt));
  }
  safely('background', () => bg.render(dt));
  safely('render', () => renderer.render(app.game, dt));
  safely('hud', () => updateHud(dt));
}

// ---------------------------------------------------------------- startup

function bindUi() {
  $('btn-play').addEventListener('click', startGame);
  $('btn-resume').addEventListener('click', resumeGame);
  $('btn-restart').addEventListener('click', startGame);
  $('btn-quit').addEventListener('click', quitToMenu);
  $('btn-again').addEventListener('click', startGame);
  $('btn-menu').addEventListener('click', quitToMenu);
  $('name-form').addEventListener('submit', submitScore);
  $('btn-pause').addEventListener('click', () => (app.mode === 'paused' ? resumeGame() : pauseGame()));
  $('btn-music').addEventListener('click', () => { audio.unlock(); toggleMusic(); });
  $('btn-fullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => toast(tr('Fullscreen not available')));
  });
  for (const b of document.querySelectorAll('[data-screen]')) {
    b.addEventListener('click', () => { audio.unlock(); audio.sfx('menu'); showScreen(b.dataset.screen); });
  }
  for (const b of document.querySelectorAll('[data-back]')) b.addEventListener('click', back);

  const sl = $('start-level');
  sl.max = String(app.cfg.max_start_level);
  sl.value = String(Math.min(app.settings.startLevel || 1, app.cfg.max_start_level));
  $('start-level-value').textContent = sl.value;
  sl.addEventListener('input', () => {
    $('start-level-value').textContent = sl.value;
    app.settings.startLevel = Number(sl.value);
    app.startLevel = Number(sl.value);
    persist();
    bg.configure(app.startLevel, app.theme, app.settings.background);
  });

  // Menu keyboard shortcuts (gameplay keys are handled by Input).
  window.addEventListener('keydown', (e) => {
    if (input.capture) return;
    const tag = e.target && e.target.tagName;
    if (e.code === 'Escape' && app.screen && !['title', 'pause', 'over'].includes(app.screen)) {
      e.preventDefault();
      back();
    } else if (e.code === 'Enter' && app.screen === 'title' && tag !== 'BUTTON' && tag !== 'INPUT') {
      e.preventDefault();
      startGame();
    }
  });

  // First interaction unlocks audio (autoplay policy).
  const unlock = () => audio.unlock();
  window.addEventListener('pointerdown', unlock, { once: true });
  window.addEventListener('keydown', unlock, { once: true });

  // Pause automatically when the tab is hidden or the window loses focus.
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });
  window.addEventListener('blur', () => pauseGame());

  window.addEventListener('resize', () => { layout(); renderer.resizeFx(); });
  // iOS can report the new size a moment after rotating.
  window.addEventListener('orientationchange', () => setTimeout(() => { layout(); renderer.resizeFx(); }, 300));
  input.bindTouch($('touch'));
}

function updateVersionNote() {
  $('version-note').textContent = `${tr('{n} levels', { n: app.cfg.levels })} · v${app.cfg.version}`;
}

async function init() {
  try {
    app.cfg = await api.config();
    app.online = true;
  } catch (e) {
    console.warn('server unreachable, offline mode', e);
    toast(tr('Server unreachable – playing offline'));
  }
  document.title = app.cfg.title || 'Tetrox';
  $('brand-title').textContent = (app.cfg.title || 'Tetrox').toUpperCase();
  $('top-n').textContent = String(app.cfg.top_n);
  updateVersionNote();
  if (app.cfg.motd) {
    $('motd').textContent = app.cfg.motd;
    $('motd').hidden = false;
  }
  audio.totalLevels = app.cfg.levels;
  app.difficulty = difficultyById(app.settings.difficulty || app.cfg.default_difficulty);
  app.startLevel = Math.min(app.settings.startLevel || 1, app.cfg.max_start_level);

  bindUi();
  applySettings();
  buildDifficulties();
  selectDifficulty(app.difficulty.id, false);
  buildScoreTabs();
  $('song-title').textContent = songName(app.startLevel);
  showScreen('title', false);
  mountFlags((code) => {
    app.settings.lang = code;
    persist();
  });
  onLang(relabel);
  requestAnimationFrame(frame);
}

// ?debug exposes internals for automated UI tests.
if (new URLSearchParams(location.search).has('debug')) window.__tetrox = { app, renderer, audio };

init();
