// The owner curates the daily sound here: one entry per UTC day. Days with no entry
// fall back to the built-in starter kit (always available, nothing to load).
export const DAILY_EPOCH = '2026-12-01';   // Daily Samppl #1
export const SCHEDULE = [
  // { day: '2026-12-02', id: 'dQw4w9WgXcQ', title: 'Artist - Song', bpm: 92 },
];
export const FALLBACK = { id: 'au:5a3e7e000001', title: 'Starter kit · lo-fi keys', bpm: 84 };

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
  if (!e) return { id: FALLBACK.id, title: FALLBACK.title, bpm: FALLBACK.bpm, n: 36, p: null };
  return {
    id: e.id,
    title: e.title,
    bpm: e.bpm,
    n: e.n === 16 ? 16 : 36,
    p: Array.isArray(e.p) && e.p.length === 36 ? e.p.map(Number) : null
  };
}

// Weekly theme: one creative rule a week (weeks start Monday, UTC), the same
// for everyone, shown with the Daily Samppl. A prompt, not a rule the server checks.
const THEMES = [
  { t: 'Eight keys only', r: 'Make the whole samppl with eight keys or fewer.' },
  { t: 'No drums', r: 'Leave the drums off. The chops carry the groove.' },
  { t: 'Backwards', r: 'Flip at least one key to play backwards.' },
  { t: 'Slow it down', r: 'Under 80 BPM. Tape some keys down.' },
  { t: 'One-take', r: 'Record it in one go. No layers, no edits.' },
  { t: 'Two sections', r: 'Keep a verse and a hook, and make it a song.' },
  { t: 'Your voice', r: 'Record your own voice into at least one key.' },
  { t: 'Era hop', r: 'Pick a Shape era you have never used.' }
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
