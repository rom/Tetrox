// Thin client for the Tetrox JSON API.

import { N_ } from './i18n.js';

async function request(method, path, body) {
  const opts = { method, headers: { Accept: 'application/json' }, cache: 'no-store' };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  config: () => request('GET', '/api/config'),
  scores: (difficulty) => request('GET', '/api/scores?difficulty=' + encodeURIComponent(difficulty)),
  newSession: (difficulty, startLevel) =>
    request('POST', '/api/session', { difficulty, start_level: startLevel }),
  submit: (entry) => request('POST', '/api/scores', entry),
};

/** Fallback configuration used when the server cannot be reached. */
export const OFFLINE_CONFIG = {
  title: 'Tetrox',
  version: 'offline',
  levels: 30,
  max_start_level: 15,
  top_n: 10,
  max_name_length: 16,
  default_difficulty: 'normal',
  difficulties: [
    { id: 'super-easy', name: N_('Super Easy'), description: N_('Slow and forgiving.'), gravity_multiplier: 0.35, lines_per_level: 12, lock_delay_ms: 1000, preview_count: 5, ghost_allowed: true, hold_allowed: true, start_garbage_rows: 0, garbage_interval_sec: 0, score_multiplier: 0.5, color: '#7CFFB2' },
    { id: 'easy', name: N_('Easy'), description: N_('Relaxed pace.'), gravity_multiplier: 0.6, lines_per_level: 10, lock_delay_ms: 750, preview_count: 5, ghost_allowed: true, hold_allowed: true, start_garbage_rows: 0, garbage_interval_sec: 0, score_multiplier: 0.75, color: '#5CE1E6' },
    { id: 'normal', name: N_('Normal'), description: N_('The classic experience.'), gravity_multiplier: 1, lines_per_level: 10, lock_delay_ms: 500, preview_count: 4, ghost_allowed: true, hold_allowed: true, start_garbage_rows: 0, garbage_interval_sec: 0, score_multiplier: 1, color: '#6C8CFF' },
    { id: 'hard', name: N_('Hard'), description: N_('Faster and messier.'), gravity_multiplier: 1.5, lines_per_level: 8, lock_delay_ms: 400, preview_count: 3, ghost_allowed: true, hold_allowed: true, start_garbage_rows: 2, garbage_interval_sec: 0, score_multiplier: 1.5, color: '#FFB547' },
    { id: 'super-hard', name: N_('Super Hard'), description: N_('No ghost, rising garbage.'), gravity_multiplier: 2.2, lines_per_level: 8, lock_delay_ms: 300, preview_count: 2, ghost_allowed: false, hold_allowed: true, start_garbage_rows: 4, garbage_interval_sec: 45, score_multiplier: 2, color: '#FF6B6B' },
    { id: 'insane', name: N_('Insane'), description: N_('Good luck.'), gravity_multiplier: 3.5, lines_per_level: 6, lock_delay_ms: 200, preview_count: 1, ghost_allowed: false, hold_allowed: false, start_garbage_rows: 6, garbage_interval_sec: 20, score_multiplier: 3, color: '#FF3CAC' },
  ],
};
