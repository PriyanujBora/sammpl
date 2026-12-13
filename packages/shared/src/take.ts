export type Hit = { i: number; t: number; d: number; l?: number; p?: number }
export type Take = { events: Hit[]; ms: number }
export const REC_MAX_EVENTS = 600
export const REC_MAX_MS = 60000

export function encodeTake(take: Pick<Take, "events"> | null) {
  if (!take) return '';
  return take.events.map(function (e) {
    return e.i.toString(36) + '.' + Math.round(e.t / 10).toString(36) + '.' + Math.round(e.d / 10).toString(36);
  }).join(',');
}

export function decodeTake(text: unknown): Take | null {
  if (typeof text !== 'string' || !text) return null;
  let events: Hit[] = [];
  text.split(',').forEach(function (part) {
    let bits = part.split('.');
    if (bits.length !== 3) return;
    let i = parseInt(bits[0], 36);
    let t = parseInt(bits[1], 36) * 10;
    let d = parseInt(bits[2], 36) * 10;
    if (!(i >= 0 && i < 36) || !isFinite(t) || !isFinite(d) || t < 0 || d <= 0) return;
    events.push({ i: i, t: t, d: Math.min(d, 30000) });
  });
  if (!events.length) return null;
  events = events.slice(0, REC_MAX_EVENTS);
  let ms = 0;
  events.forEach(function (e) { ms = Math.max(ms, e.t + e.d); });
  if (ms > REC_MAX_MS + 30000) return null;
  return { events: events, ms: ms };
}
