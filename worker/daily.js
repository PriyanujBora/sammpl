// Daily Samppl rotation: custom entries in SCHEDULE take priority; every other
// UTC day rotates through the six cleared built-in studio crates (full FX,
// pitch, stretch, WAV export and 9:16 audio video all work out of the box).
export const DAILY_EPOCH = '2026-12-01';   // Daily Samppl #1
export const SCHEDULE = [
  // { day: '2026-12-20', id: 'au:...', title: 'Artist - Sample', bpm: 92 },
];

export const CRATE_ROTATION = [
  { id: 'au:5a3e7e000001', title: 'Lo-fi Rhodes', bpm: 84 },
  { id: 'au:5a3e7e000002', title: 'Soul Chop', bpm: 90 },
  { id: 'au:5a3e7e000003', title: 'Midnight House', bpm: 124 },
  { id: 'au:5a3e7e000004', title: 'Dark Trap', bpm: 140 },
  { id: 'au:5a3e7e000005', title: 'Dusty Jazz', bpm: 88 },
  { id: 'au:5a3e7e000006', title: 'Vocal Haze', bpm: 76 }
];
export const FALLBACK = CRATE_ROTATION[0];

const DAY = 24 * 3600 * 1000;

// 'YYYY-MM-DD' in UTC for a timestamp.
export function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

// Daily Samppl #1 is the epoch day; never below 1 (dates before it count as #1).
export function dailyNumber(day) {
  const days = Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(DAILY_EPOCH + 'T00:00:00Z')) / DAY);
  return Number.isFinite(days) ? Math.max(1, days + 1) : 1;
}

// The sound for a day. Entries may give a 16-key layout (n) and 36 key times (p).
export function trackFor(day) {
  const e = SCHEDULE.find(x => x.day === day);
  if (e) {
    return {
      id: e.id,
      title: e.title,
      bpm: e.bpm,
      n: e.n === 16 ? 16 : 36,
      p: Array.isArray(e.p) && e.p.length === 36 ? e.p.map(Number) : null
    };
  }
  const num = dailyNumber(day);
  const crate = CRATE_ROTATION[(num - 1) % CRATE_ROTATION.length] || FALLBACK;
  return { id: crate.id, title: crate.title, bpm: crate.bpm, n: 36, p: null };
}

// Weekly theme: one creative rule a week (weeks start Monday, UTC), the same
// for everyone, shown with the Daily Samppl. A prompt, not a rule the server checks.
const THEMES = [
  { t: 'Eight keys only', r: 'Make the whole samppl with eight keys or fewer.' },
  { t: 'No drums', r: 'Leave the drums off. The chops carry the groove.' },
  { t: 'Backwards', r: 'Flip at least one key to play backwards.' },
  { t: 'Slow it down', r: 'Under 80 BPM. Pitch some keys down.' },
  { t: 'One-take', r: 'Record it in one go. No layers, no edits.' },
  { t: 'Two sections', r: 'Keep a verse and a hook, and make it a song.' },
  { t: 'Your voice', r: 'Record your own voice into at least one key.' },
  { t: 'Era hop', r: 'Pick an FX era (SP-1200, MPC60, SK-1, Vinyl) you have never used.' }
];
export function themeFor(day) {
  const t = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(t)) return null;
  const dow = (new Date(t).getUTCDay() + 6) % 7;          // Monday = 0
  const monday = t - dow * DAY;
  const week = Math.floor((monday - Date.parse('2024-01-01T00:00:00Z')) / (7 * DAY));
  const th = THEMES[((week % THEMES.length) + THEMES.length) % THEMES.length];
  return { week: new Date(monday).toISOString().slice(0, 10), title: th.t, rule: th.r };
}
