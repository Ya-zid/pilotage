// Reads the usage numbers a Claude Code statusline script can write to ~/.claude/rate_limits.json
// ({saved_at, five_hour: {used_percentage, resets_at}, seven_day: {…}}, times in seconds; see README → AI usage).
// Without that file the 5-hour / weekly guard has no reading and only Pilotage's own call caps apply.
//
// ~/.claude/rate_limits.json is last-writer-wins: every Claude session's statusline rewrites it, and sessions on
// different models report different weekly limits (all models vs one model), so the file flips between e.g. 69% and
// 48%. Pilotage shows the highest reading of the last FLIP_MS (20 minutes, counted back from the newest reading): a
// flip stays hidden while both kinds of session run, and a real drop (a usage reset granted mid-week keeps the same
// reset time) shows once it has lasted 20 minutes. Keeping the highest reading of the whole window instead held a
// reset week at 98% until the window ended.
import path from 'node:path';
import { CLAUDE_DIR, paths } from '../config.js';
import { readJSONSync, writeJSONSync } from '../util.js';

const SEEN_FILE = path.join(path.dirname(paths.ai), 'usage-seen.json');
// A weekly reading stays valid until its window resets: Pilotage's own `claude -p` calls never refresh the statusline
// file, so dropping it after hours without an interactive session would switch the weekly guard off.
const SEVEN_KEEP = Infinity;
// The same for the 5-hour window: usage only rises inside a window, so an older reading is a safe lower bound until
// its reset. Dropping it after 30 minutes reopened the guard exactly when the user stopped working and Pilotage ran
// alone, which could use up the rest of the window.
const FIVE_KEEP = Infinity;

let seen = null;
let lastSaved = 0;

function loadSeen() {
  if (seen) return seen;
  const d = readJSONSync(SEEN_FILE, null);
  seen = d && typeof d === 'object' ? { five: d.five || {}, seven: d.seven || {} } : { five: {}, seven: {} };
  return seen;
}

/** How long a higher reading outlives newer, lower ones (the flip between two sessions' limits). */
export const FLIP_MS = 20 * 60e3;

/**
 * Remember a reading; returns the highest reading of the last FLIP_MS (counted back from the newest one, so with no
 * new reading the last value stays until its window resets). `store` maps a window (its reset time) to
 * `{resetsAt, pct, at, recent: [{pct, at}]}`; entries written before `recent` existed count as old readings.
 */
export function recordReading(store, { pct, resetsAt, at }, keepMs, now = Date.now()) {
  const upgrade = (e) => {
    if (!Array.isArray(e.recent)) e.recent = typeof e.pct === 'number' ? [{ pct: e.pct, at: 0 }] : [];
    return e;
  };
  if (typeof pct === 'number' && resetsAt && Number.isFinite(at)) {
    const k = String(resetsAt);
    const e = upgrade(store[k] || (store[k] = { resetsAt }));
    const same = e.recent.find((r) => r.pct === pct);
    if (same) same.at = Math.max(same.at, at);
    else e.recent.push({ pct, at });
  }
  let newest = -Infinity;
  for (const [k, e] of Object.entries(store)) {
    upgrade(e);
    if (Number.isFinite(keepMs)) e.recent = e.recent.filter((r) => now - r.at <= keepMs);
    if (!(e.resetsAt > now) || !e.recent.length) {
      delete store[k];
      continue;
    }
    for (const r of e.recent) newest = Math.max(newest, r.at);
  }
  let best = null;
  for (const [k, e] of Object.entries(store)) {
    e.recent = e.recent
      .filter((r) => newest - r.at <= FLIP_MS)
      .sort((a, b) => a.at - b.at)
      .slice(-50);
    if (!e.recent.length) {
      delete store[k]; // superseded: other windows reported for 20 minutes and this one did not
      continue;
    }
    e.pct = Math.max(...e.recent.map((r) => r.pct));
    e.at = Math.max(...e.recent.map((r) => r.at));
    if (!best || e.pct > best.pct) best = e;
  }
  return best ? { pct: best.pct, resetsAt: best.resetsAt } : null;
}

export function usageNow() {
  const rl = readJSONSync(path.join(CLAUDE_DIR, 'rate_limits.json'), {}) || {};
  const est = readJSONSync(path.join(CLAUDE_DIR, 'usage_estimate.json'), {}) || {};
  const nowMs = Date.now();
  const now = nowMs / 1000;
  const fresh = (o) => o && o.saved_at && now - o.saved_at < 30 * 60;
  const s = loadSeen();
  const before = JSON.stringify(s);
  const savedAt = (rl.saved_at || 0) * 1000;

  let five = null;
  // A reset time must look like one (within the next 5 h 10 min): a bogus one (milliseconds from a statusline) kept
  // until "reset" would hold the guard closed for good.
  if (rl.five_hour && typeof rl.five_hour.used_percentage === 'number' && (rl.five_hour.resets_at || 0) > now && rl.five_hour.resets_at < now + 5 * 3600 + 600) {
    const r = recordReading(s.five, { pct: rl.five_hour.used_percentage, resetsAt: (rl.five_hour.resets_at || 0) * 1000, at: savedAt }, FIVE_KEEP, nowMs);
    if (r) five = { ...r, source: 'claude' };
  } else {
    const r = recordReading(s.five, {}, FIVE_KEEP, nowMs);
    if (r) five = { ...r, source: 'claude' };
    else if (fresh(est) && est.five_hour && typeof est.five_hour.used_percentage === 'number') {
      const resets = (est.five_hour.resets_at || 0) * 1000;
      // A fresh estimate whose window already reset means usage restarted from ~0.
      five = { pct: resets && resets < nowMs ? 0 : est.five_hour.used_percentage, resetsAt: resets, source: 'estimate' };
    }
  } // else: nothing fresh → unknown (null); Pilotage's own call caps still apply

  const seven = recordReading(
    s.seven,
    rl.seven_day && typeof rl.seven_day.used_percentage === 'number' ? { pct: rl.seven_day.used_percentage, resetsAt: (rl.seven_day.resets_at || 0) * 1000, at: savedAt || nowMs } : {},
    SEVEN_KEEP,
    nowMs,
  );

  if (JSON.stringify(s) !== before && nowMs - lastSaved > 5000) {
    lastSaved = nowMs;
    try {
      writeJSONSync(SEEN_FILE, s);
    } catch {}
  }
  return { five, seven, at: nowMs };
}
