// samppl MIDI export: turns a recorded take into a Standard MIDI File (SMF type 1).
//
// Layout: track 0 is the conductor (name, tempo, 4/4). Then one track per
// non-muted layer that has events, named "Layer N" and placed on its own MIDI
// channel (layer n -> channel index (n-1) mod 15 over the usable channels,
// skipping channel 9, the General MIDI drum channel).
//
// Key mapping: key index i (0..35) -> MIDI note 36 + i (key 0 = C2, key 35 = B4).
// Note-on velocity 100, note-off velocity 64. PPQ 480.
// Ticks: round(ms / (60000 / bpm) * 480).
//
// Exports: takeToMidi(take, opts), midiFileName(title), downloadBytes(bytes, fileName, mime),
// and vlq(n) (variable-length quantity encoder, exposed for testing).

const PPQ = 480;
const NOTE_BASE = 36;
const NOTE_ON_VEL = 100;
const NOTE_OFF_VEL = 64;
const CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15]; // no channel 9

// Variable-length quantity bytes (7 bits per byte, MSB set on all but the last).
export function vlq(n) {
  let v = Math.max(0, Math.floor(Number(n) || 0));
  const out = [v & 0x7f];
  v = Math.floor(v / 128);
  while (v > 0) {
    out.unshift((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  return out;
}

const ascii = (s) => Array.from(String(s), (c) => c.charCodeAt(0) & 0xff);
const u16 = (n) => [(n >>> 8) & 0xff, n & 0xff];
const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
// Meta event with delta time 0 (used for events at the start of a track, and end of track).
const metaEv = (type, data) => [0, 0xff, type, ...vlq(data.length), ...data];
const trk = (body) => [...ascii('MTrk'), ...u32(body.length), ...body];

// Clamp note lengths so that a key never has two overlapping notes in one track.
// Notes are sorted by start; a note starting on the same tick as the previous
// note of its key is pushed 1 tick later; the earlier note is ended at the new start.
function fitNotes(list) {
  list.sort((a, b) => a.on - b.on || a.key - b.key);
  const last = new Map();
  for (const n of list) {
    const prev = last.get(n.key);
    if (prev) {
      if (n.on <= prev.on) n.on = prev.on + 1;
      if (prev.off > n.on) prev.off = n.on;
    }
    if (n.off <= n.on) n.off = n.on + 1;
    last.set(n.key, n);
  }
  return list;
}

export function takeToMidi(take, opts = {}) {
  const bpm = Number(opts.bpm) > 0 ? Number(opts.bpm) : 100;
  const muted = new Set((opts.muted || []).map(Number));
  const src = take || {};
  const events = Array.isArray(src.events) ? src.events : [];
  const loopMs = Number(src.loopMs) > 0 ? Number(src.loopMs) : 0;
  let repeats = Math.floor(Number(opts.repeats));
  if (!(repeats >= 1)) repeats = 1;
  if (!(src.loop && loopMs > 0)) repeats = 1;
  const msToTick = (ms) => Math.round((ms / (60000 / bpm)) * PPQ);

  // Collect notes per layer (skipping muted layers and malformed events).
  const layers = new Map();
  for (const e of events) {
    if (!e) continue;
    const i = Number(e.i), t = Number(e.t), d = Number(e.d);
    const l = e.l == null ? 1 : Math.floor(Number(e.l));
    if (!Number.isInteger(i) || i < 0 || i > 35) continue;
    if (!Number.isFinite(t) || !Number.isFinite(d) || !(l >= 1) || muted.has(l)) continue;
    if (!layers.has(l)) layers.set(l, []);
    const list = layers.get(l);
    for (let r = 0; r < repeats; r++) {
      const start = t + r * loopMs;
      const on = msToTick(start);
      const off = Math.max(on + 1, msToTick(start + Math.max(d, 0)));
      list.push({ key: i, on, off });
    }
  }

  const tracks = [];
  const layerNums = [...layers.keys()].sort((a, b) => a - b);
  for (const l of layerNums) {
    const ch = CHANNELS[(l - 1) % CHANNELS.length];
    const ev = [];
    for (const n of fitNotes(layers.get(l))) {
      ev.push({ tick: n.on, rank: 1, bytes: [0x90 | ch, NOTE_BASE + n.key, NOTE_ON_VEL] });
      ev.push({ tick: n.off, rank: 0, bytes: [0x80 | ch, NOTE_BASE + n.key, NOTE_OFF_VEL] });
    }
    // Ticks ascending; at equal ticks note-offs come before note-ons.
    ev.sort((a, b) => a.tick - b.tick || a.rank - b.rank);
    const body = [...metaEv(0x03, ascii(`Layer ${l}`))];
    let last = 0;
    for (const x of ev) {
      body.push(...vlq(x.tick - last), ...x.bytes);
      last = x.tick;
    }
    body.push(0, 0xff, 0x2f, 0x00);
    tracks.push(trk(body));
  }

  // Conductor track: name, tempo, time signature 4/4, end of track.
  const us = Math.min(0xffffff, Math.max(1, Math.round(60000000 / bpm)));
  // opts.cues: lines of text (a cue sheet: which moment of which song each
  // key plays) as MIDI text events, so the file says where its notes came from.
  const utf8 = (s) => Array.from(new TextEncoder().encode(String(s).slice(0, 240)));
  const cues = (Array.isArray(opts.cues) ? opts.cues : []).slice(0, 48).flatMap((c) => metaEv(0x01, utf8(c)));
  const conductor = trk([
    ...metaEv(0x03, ascii('samppl')),
    ...cues,
    ...metaEv(0x51, [(us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]),
    ...metaEv(0x58, [4, 2, 24, 8]),
    0, 0xff, 0x2f, 0x00,
  ]);

  const header = [...ascii('MThd'), ...u32(6), ...u16(1), ...u16(tracks.length + 1), ...u16(PPQ)];
  return new Uint8Array([...header, ...conductor, ...tracks.flat()]);
}

// "samppl-<slug>.mid": lowercase a-z0-9 and dashes, max 40 chars of slug.
export function midiFileName(title) {
  const slug = String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug ? `samppl-${slug}.mid` : 'samppl-beat.mid';
}

// Triggers a browser download of the given bytes.
export function downloadBytes(bytes, fileName, mime = 'audio/midi') {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'samppl-beat.mid';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
