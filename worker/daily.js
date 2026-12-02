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
