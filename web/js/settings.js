// Player settings (persisted in localStorage), key bindings and themes.

import { N_, t as tr } from './i18n.js';

const STORAGE_KEY = 'tetrox.settings.v1';

export const ACTIONS = [
  { id: 'left', label: N_('Move left') },
  { id: 'right', label: N_('Move right') },
  { id: 'softDrop', label: N_('Soft drop') },
  { id: 'hardDrop', label: N_('Hard drop') },
  { id: 'rotateCW', label: N_('Rotate clockwise') },
  { id: 'rotateCCW', label: N_('Rotate counter-clockwise') },
  { id: 'rotate180', label: N_('Rotate 180°') },
  { id: 'hold', label: N_('Hold piece') },
  { id: 'pause', label: N_('Pause / resume') },
  { id: 'restart', label: N_('Restart game') },
  { id: 'mute', label: N_('Toggle music') },
];

export const DEFAULT_KEYS = {
  left: ['ArrowLeft', 'KeyJ'],
  right: ['ArrowRight', 'KeyL'],
  softDrop: ['ArrowDown', 'KeyK'],
  hardDrop: ['Space', 'KeyI'],
  rotateCW: ['ArrowUp', 'KeyX'],
  rotateCCW: ['KeyZ', 'ControlLeft'],
  rotate180: ['KeyA', ''],
  hold: ['KeyC', 'ShiftLeft'],
  pause: ['Escape', 'KeyP'],
  restart: ['F2', ''],
  mute: ['KeyM', ''],
};

/**
 * Themes: piece colours, UI accent colours and the board look. Piece keys
 * match piece types; G is garbage.
 */
export const THEMES = {
  neon: {
    name: N_('Neon Night'),
    pieces: { I: '#22E4FF', O: '#FFD93D', T: '#B266FF', S: '#3DFF8B', Z: '#FF4D6D', J: '#4D7CFF', L: '#FF9A3D', G: '#5B6378' },
    accent: '#6C8CFF', accent2: '#FF3CAC', text: '#EAF0FF', panel: 'rgba(14, 18, 40, 0.62)',
    board: 'rgba(6, 8, 22, 0.78)', grid: 'rgba(120, 140, 255, 0.07)', bgHue: 230, block: 'glossy',
  },
  aurora: {
    name: N_('Aurora'),
    pieces: { I: '#5EF2D6', O: '#F7F48B', T: '#C08CFF', S: '#7CFFB2', Z: '#FF7EB6', J: '#6FB7FF', L: '#FFC16B', G: '#56627A' },
    accent: '#5EF2D6', accent2: '#C08CFF', text: '#EFFFFB', panel: 'rgba(8, 28, 36, 0.6)',
    board: 'rgba(4, 16, 22, 0.78)', grid: 'rgba(94, 242, 214, 0.07)', bgHue: 170, block: 'glass',
  },
  sunset: {
    name: N_('Synth Sunset'),
    pieces: { I: '#FF6EC7', O: '#FFE066', T: '#A06CFF', S: '#FFB86B', Z: '#FF5470', J: '#6B8BFF', L: '#FF8E3C', G: '#6B5470' },
    accent: '#FF6EC7', accent2: '#FFB86B', text: '#FFF2F8', panel: 'rgba(40, 10, 40, 0.6)',
    board: 'rgba(24, 6, 28, 0.8)', grid: 'rgba(255, 110, 199, 0.08)', bgHue: 320, block: 'neon',
  },
  ocean: {
    name: N_('Deep Ocean'),
    pieces: { I: '#4CF2FF', O: '#E6F77A', T: '#7F8CFF', S: '#40E0A8', Z: '#FF7A90', J: '#3A7BFF', L: '#FFB15C', G: '#4A5B6E' },
    accent: '#4CC9F0', accent2: '#4361EE', text: '#E8F7FF', panel: 'rgba(4, 22, 44, 0.62)',
    board: 'rgba(2, 12, 28, 0.8)', grid: 'rgba(76, 201, 240, 0.07)', bgHue: 205, block: 'glossy',
  },
  candy: {
    name: N_('Candy Pop'),
    pieces: { I: '#8BE9FD', O: '#FFF59D', T: '#D7A8FF', S: '#A5FFC9', Z: '#FFA8C5', J: '#A8C5FF', L: '#FFD1A8', G: '#9A94A8' },
    accent: '#FF8FC8', accent2: '#8BE9FD', text: '#FFFFFF', panel: 'rgba(60, 30, 70, 0.55)',
    board: 'rgba(40, 20, 50, 0.72)', grid: 'rgba(255, 255, 255, 0.07)', bgHue: 290, block: 'flat',
  },
  retro: {
    name: N_('Retro Arcade'),
    pieces: { I: '#00F0F0', O: '#F0F000', T: '#A000F0', S: '#00F000', Z: '#F00000', J: '#0050F0', L: '#F0A000', G: '#707070' },
    accent: '#F0F000', accent2: '#00F0F0', text: '#FFFFFF', panel: 'rgba(0, 0, 0, 0.7)',
    board: 'rgba(0, 0, 0, 0.85)', grid: 'rgba(255, 255, 255, 0.06)', bgHue: 250, block: 'pixel',
  },
  mono: {
    name: N_('Monochrome'),
    pieces: { I: '#F5F5F5', O: '#DADADA', T: '#BDBDBD', S: '#A0A0A0', Z: '#E8E8E8', J: '#C8C8C8', L: '#B0B0B0', G: '#5A5A5A' },
    accent: '#FFFFFF', accent2: '#9E9E9E', text: '#FFFFFF', panel: 'rgba(20, 20, 20, 0.65)',
    board: 'rgba(8, 8, 8, 0.85)', grid: 'rgba(255, 255, 255, 0.06)', bgHue: 0, bgSat: 0, block: 'glass',
  },
  contrast: {
    name: N_('High Contrast (colour-blind friendly)'),
    pieces: { I: '#56B4E9', O: '#F0E442', T: '#CC79A7', S: '#009E73', Z: '#D55E00', J: '#0072B2', L: '#E69F00', G: '#888888' },
    accent: '#F0E442', accent2: '#56B4E9', text: '#FFFFFF', panel: 'rgba(0, 0, 0, 0.85)',
    board: 'rgba(0, 0, 0, 0.92)', grid: 'rgba(255, 255, 255, 0.12)', bgHue: 220, block: 'outline',
  },
};

export const BLOCK_STYLES = {
  theme: N_('Theme default'),
  glossy: N_('Glossy'),
  glass: N_('Glass'),
  neon: N_('Neon glow'),
  flat: N_('Flat'),
  pixel: N_('Pixel bevel'),
  outline: N_('Outlined'),
};

export const BACKGROUNDS = {
  auto: N_('Changes every level'),
  aurora: N_('Aurora'),
  starfield: N_('Starfield'),
  grid: N_('Synthwave grid'),
  bokeh: N_('Bokeh lights'),
  waves: N_('Waves'),
  plain: N_('Plain gradient'),
};

export const DEFAULT_SETTINGS = {
  keys: DEFAULT_KEYS,
  das: 150, // ms before auto-repeat starts
  arr: 33, // ms between auto-repeat moves (0 = instant)
  softDropFactor: 20, // x gravity (0 = instant)
  theme: 'neon',
  blockStyle: 'theme',
  background: 'auto',
  customColors: {}, // piece type -> colour override
  ghost: true,
  grid: true,
  particles: true,
  shake: true,
  smooth: true,
  reducedMotion: false,
  showSongTitle: true,
  masterVolume: 0.8,
  musicVolume: 0.55,
  sfxVolume: 0.8,
  music: true,
  sfx: true,
  difficulty: null, // null = server default
  startLevel: 1,
  playerName: '',
  touchControls: 'auto', // auto | on | off
  lang: '', // en | sv | '' = as the browser
};

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

export function loadSettings() {
  const s = clone(DEFAULT_SETTINGS);
  let saved = {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      saved = JSON.parse(raw) || {};
      for (const k of Object.keys(s)) if (k in saved && k !== 'keys') s[k] = saved[k];
      if (saved.keys) for (const a of Object.keys(s.keys)) if (Array.isArray(saved.keys[a])) s.keys[a] = saved.keys[a].slice(0, 2);
    }
  } catch (e) {
    console.warn('could not load settings', e);
  }
  if (!window.matchMedia) return s;
  if (!('reducedMotion' in saved) && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    s.reducedMotion = true;
    s.shake = false;
  }
  return s;
}

export function saveSettings(s) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch (e) {
    console.warn('could not save settings', e);
  }
}

export function resetSettings() {
  return clone(DEFAULT_SETTINGS);
}

/** Effective theme with custom colour overrides applied. */
export function resolveTheme(settings) {
  const base = THEMES[settings.theme] || THEMES.neon;
  const t = { ...base, pieces: { ...base.pieces } };
  for (const [k, v] of Object.entries(settings.customColors || {})) {
    if (/^#[0-9a-fA-F]{6}$/.test(v)) t.pieces[k] = v;
  }
  t.blockStyle = settings.blockStyle === 'theme' ? base.block : settings.blockStyle;
  return t;
}

/** Human readable label for a KeyboardEvent.code. */
export function keyLabel(code) {
  if (!code) return '—';
  const map = {
    ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: tr('Space'),
    ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl',
    AltLeft: 'L-Alt', AltRight: 'R-Alt', Escape: 'Esc', Enter: 'Enter', Backspace: 'Bksp',
    MetaLeft: 'L-Meta', MetaRight: 'R-Meta', Tab: 'Tab', CapsLock: 'Caps',
  };
  if (map[code]) return map[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code;
}
