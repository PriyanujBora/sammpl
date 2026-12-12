/* samppl · starter kit (lazy module, loaded on a first visit).
   Renders a small royalty-free lo-fi kit offline, in C major at 84 BPM, so the
   keys make music before anyone picks a sound. One slice per key, in the
   order of the 36-key layout (the 16-pad layout uses the first four of each
   row):
     1 2 3 4 5 6 7 8 9 0   melody plucks (C major pentatonic, with an echo)
     q w e r t y u i o p   electric-piano chords (Q W E R = Fmaj9 Em7 Dm9 Cmaj9)
     a s d f g h j k l     bass stabs (A S D F follow Q W E R)
     z x c v b n m         drums (kick snare hat open-hat clap rim 808)
   Everything is synthesised, so nothing is downloaded and nothing is licensed. */

export const STARTER_BPM = 84;

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function hz(name) {
  let m = /^([A-G])(\d)$/.exec(name);
  let midi = 12 * (Number(m[2]) + 1) + NOTE[m[1]];
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const PLUCKS = ['E5', 'G5', 'A5', 'C6', 'D5', 'D6', 'E6', 'G6', 'C5', 'A6'];
const CHORDS = [
  ['F3', 'A3', 'C4', 'E4', 'G4'],   // Fmaj9
  ['E3', 'G3', 'B3', 'D4', 'G4'],   // Em7
  ['D3', 'F3', 'A3', 'C4', 'E4'],   // Dm9
  ['C3', 'E3', 'G3', 'B3', 'D4'],   // Cmaj9
  ['A3', 'C4', 'E4', 'G4', 'B4'],   // Am9
  ['G3', 'B3', 'D4', 'E4', 'A4'],   // G6/9
  ['F4', 'A4', 'C5', 'E5'],         // Fmaj7 (high)
  ['G4', 'B4', 'D5', 'E5'],         // Em7 (high)
  ['F4', 'A4', 'C5', 'D5'],         // Dm7 (high)
  ['G3', 'C4', 'E4', 'B4']          // Cmaj7/G
];
const BASS = ['F2', 'E2', 'D2', 'C2', 'A2', 'G2', 'C3', 'D3', 'E3'];
const DRUMS = ['kick', 'snare', 'hat', 'open', 'clap', 'rim', 'k808'];

// What each key plays, in plain words, for the keycaps (36-key order).
const CHORD_NAMES = ['Fmaj9', 'Em7', 'Dm9', 'Cmaj9', 'Am9', 'G6/9', 'Fmaj7', 'Em7', 'Dm7', 'C/G'];
const DRUM_NAMES = ['kick', 'snare', 'hat', 'open hat', 'clap', 'rim', '808'];
export const STARTER_NAMES = []
  .concat(PLUCKS.map(function (n) { return n.charAt(0); }))
  .concat(CHORD_NAMES)
  .concat(BASS.map(function (n) { return n.charAt(0) + ' bass'; }))
  .concat(DRUM_NAMES);
// Which part of the kit each key belongs to (for colour-coding the rows).
export const STARTER_ROLES = []
  .concat(PLUCKS.map(function () { return 'melody'; }))
  .concat(CHORDS.map(function () { return 'chords'; }))
  .concat(BASS.map(function () { return 'bass'; }))
  .concat(DRUMS.map(function () { return 'drums'; }));

const LEN = { pluck: 1.0, chord: 2.3, bass: 0.95, drum: 0.55, k808: 1.0 };
const GAP = 0.08;

function softClip(ctx, amount) {
  let n = 2048;
  let curve = new Float32Array(n);
  let norm = Math.tanh(amount);
  for (let i = 0; i < n; i++) {
    let x = i / (n - 1) * 2 - 1;
    curve[i] = Math.tanh(x * amount) / norm;
  }
  let ws = ctx.createWaveShaper();
  ws.curve = curve;
  ws.oversample = '2x';
  return ws;
}

/* Electric piano: a 1:1 FM pair (the bark fades as the note rings) plus a soft
   octave partial, with tremolo and a slow tape warble on the pitch. */
function epNote(ctx, dest, warble, t, f, vel, hold, pan) {
  let car = ctx.createOscillator();
  car.frequency.value = f;
  let mod = ctx.createOscillator();
  mod.frequency.value = f;
  let modGain = ctx.createGain();
  modGain.gain.setValueAtTime(f * 1.7, t);
  modGain.gain.exponentialRampToValueAtTime(f * 0.25, t + 0.6);
  mod.connect(modGain);
  modGain.connect(car.frequency);
  let oct = ctx.createOscillator();
  oct.frequency.value = f * 2;
  let octGain = ctx.createGain();
  octGain.gain.setValueAtTime(0.14, t);
  octGain.gain.exponentialRampToValueAtTime(0.01, t + 0.5);
  oct.connect(octGain);

  let amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.linearRampToValueAtTime(vel, t + 0.008);
  amp.gain.setTargetAtTime(vel * 0.5, t + 0.01, 0.7);
  amp.gain.setTargetAtTime(0.0001, t + hold, 0.14);
  let p = ctx.createStereoPanner();
  p.pan.value = pan;
  car.connect(amp);
  octGain.connect(amp);
  amp.connect(p);
  p.connect(dest);
  [car, mod, oct].forEach(function (o) {
    warble.connect(o.detune);
    o.start(t);
    o.stop(t + hold + 0.75);
  });
}

function pluckNote(ctx, dest, warble, t, f, vel) {
  [[0, 1], [0.19, 0.34], [0.38, 0.13]].forEach(function (echo, k) {
    let at = t + echo[0];
    let v = vel * echo[1];
    let o1 = ctx.createOscillator();
    o1.type = 'triangle';
    o1.frequency.value = f;
    let o2 = ctx.createOscillator();
    o2.type = 'sawtooth';
    o2.frequency.value = f;
    o2.detune.value = 7;
    let mix2 = ctx.createGain();
    mix2.gain.value = 0.22;
    o2.connect(mix2);
    let lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2;
    lp.frequency.setValueAtTime(3400, at);
    lp.frequency.exponentialRampToValueAtTime(650, at + 0.25);
    let amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.linearRampToValueAtTime(v, at + 0.003);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
    let p = ctx.createStereoPanner();
    p.pan.value = k === 1 ? -0.35 : (k === 2 ? 0.35 : 0);
    o1.connect(lp);
    mix2.connect(lp);
    lp.connect(amp);
    amp.connect(p);
    p.connect(dest);
    [o1, o2].forEach(function (o) {
      warble.connect(o.detune);
      o.start(at);
      o.stop(at + 0.52);
    });
  });
}

function bassNote(ctx, dest, t, f, vel) {
  let o = ctx.createOscillator();
  o.frequency.setValueAtTime(f * 1.03, t);
  o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
  let o2 = ctx.createOscillator();
  o2.type = 'triangle';
  o2.frequency.value = f * 2;
  let g2 = ctx.createGain();
  g2.gain.value = 0.16;
  o2.connect(g2);
  let lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 720;
  let amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.linearRampToValueAtTime(vel, t + 0.006);
  amp.gain.setTargetAtTime(vel * 0.55, t + 0.01, 0.12);
  amp.gain.setTargetAtTime(0.0001, t + 0.5, 0.08);
  o.connect(lp);
  g2.connect(lp);
  lp.connect(amp);
  amp.connect(dest);
  [o, o2].forEach(function (x) { x.start(t); x.stop(t + 0.9); });
}

/* One slice in its own short offline render: only that slice's nodes are
   processed, for only its length (one long render of every slice took seconds). */
async function renderSlice(groove, s, sr) {
  let ctx = new OfflineAudioContext(2, Math.ceil(s.len * sr), sr);
  // Tonal parts: warm low-pass and a little tape saturation. Drums skip it.
  let tonal = ctx.createGain();
  tonal.gain.value = 0.9;
  let warm = ctx.createBiquadFilter();
  warm.type = 'lowpass';
  warm.frequency.value = 6200;
  warm.Q.value = 0.5;
  let sat = softClip(ctx, 1.5);
  tonal.connect(warm);
  warm.connect(sat);
  sat.connect(ctx.destination);
  // Slow tape warble on the pitch (each slice starts at a different point of it).
  let lfo = ctx.createOscillator();
  lfo.frequency.value = 0.55;
  let warble = ctx.createGain();
  warble.gain.value = 6;                // ± cents
  lfo.connect(warble);
  lfo.start(0);
  lfo.stop(s.len);

  if (s.kind === 'pluck') pluckNote(ctx, tonal, warble, 0, s.f, 0.42);
  else if (s.kind === 'bass') bassNote(ctx, tonal, 0, s.f, 0.4);
  else if (s.kind === 'drum') groove.renderHit(ctx, ctx.destination, s.name, 0, 0.95);
  else {
    // Chord: a light strum, a tremolo shared by its notes.
    let trem = ctx.createGain();
    trem.gain.value = 0.88;
    let tl = ctx.createOscillator();
    tl.frequency.value = 4.3;
    let tdepth = ctx.createGain();
    tdepth.gain.value = 0.12;
    tl.connect(tdepth);
    tdepth.connect(trem.gain);
    tl.start(0);
    tl.stop(s.len);
    trem.connect(tonal);
    let per = 0.34 / Math.sqrt(s.fs.length);
    s.fs.forEach(function (f, k) {
      let pan = (k / Math.max(1, s.fs.length - 1) - 0.5) * 0.5;
      epNote(ctx, trem, warble, k * 0.012, f, per, 1.45, pan);
    });
  }
  return ctx.startRendering();
}

/* groove = the drum module (for the drum slices). Returns
   { buffer, times[36], bpm, title }. */
export async function renderStarter(groove, shift) {
  // shift: semitones to move the tonal parts (the kit is in C major / A minor).
  let sh = Math.round(shift || 0);
  let up = function (f) { return f * Math.pow(2, sh / 12); };
  let plan = [];
  PLUCKS.forEach(function (n) { plan.push({ kind: 'pluck', f: up(hz(n)), len: LEN.pluck }); });
  CHORDS.forEach(function (c) { plan.push({ kind: 'chord', fs: c.map(hz).map(up), len: LEN.chord }); });
  BASS.forEach(function (n) { plan.push({ kind: 'bass', f: up(hz(n)), len: LEN.bass }); });
  DRUMS.forEach(function (d) { plan.push({ kind: 'drum', name: d, len: d === 'k808' ? LEN.k808 : LEN.drum }); });

  let total = 0.05;
  let times = plan.map(function (s) { let t = total; total += s.len + GAP; return Math.round(t * 1000) / 1000; });
  let sr = 44100;
  let slices = await Promise.all(plan.map(function (s) { return renderSlice(groove, s, sr); }));

  // Lay the slices end to end, with a little silence between them.
  let buffer = new OfflineAudioContext(2, 1, sr).createBuffer(2, Math.ceil(total * sr), sr);
  let peak = 0;
  slices.forEach(function (sl, i) {
    let at = Math.round(times[i] * sr);
    for (let c = 0; c < 2; c++) {
      let src = sl.getChannelData(Math.min(c, sl.numberOfChannels - 1));
      let dst = buffer.getChannelData(c);
      let n = Math.min(src.length, dst.length - at);
      for (let k = 0; k < n; k++) {
        let v = src[k];
        dst[at + k] = v;
        if (v > peak) peak = v; else if (-v > peak) peak = -v;
      }
    }
  });
  // Normalise to a safe peak so the kit sits level with other sounds.
  if (peak > 0) {
    let g = 0.89 / peak;
    for (let c = 0; c < 2; c++) {
      let d = buffer.getChannelData(c);
      for (let k = 0; k < d.length; k++) d[k] *= g;
    }
  }
  return { buffer: buffer, times: times, bpm: STARTER_BPM, title: 'Starter kit · lo-fi keys', names: sh ? STARTER_NAMES.map(function (n, i) { return moveName(n, sh, STARTER_ROLES[i]); }) : STARTER_NAMES, roles: STARTER_ROLES };
}

// "Fmaj9" moved up 3 semitones -> "G#maj9" (sharps; drums keep their names).
const PCS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function movePc(name, sh) {
  let m = /^([A-G]#?)/.exec(name);
  if (!m) return name;
  let i = PCS.indexOf(m[1]);
  return PCS[((i + sh) % 12 + 12) % 12] + name.slice(m[1].length);
}
function moveName(n, sh, role) {
  if (role === 'drums') return n;
  return n.split('/').map(function (part) { return movePc(part, sh); }).join('/');
}
// The shift that puts the kit (C major / A minor) in a key such as "Eb", "F#m".
export function shiftFor(key) {
  let m = /^([A-G])(#|b)?(m)?$/.exec(String(key || ''));
  if (!m) return 0;
  let r = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  if (m[3]) r += 3;                       // minor: its relative major
  r = ((r % 12) + 12) % 12;
  return r > 6 ? r - 12 : r;              // the nearest way: never more than 6 semitones
}
// The keycap names of the kit moved by shift semitones.
export function namesFor(shift) {
  let sh = Math.round(shift || 0);
  return sh ? STARTER_NAMES.map(function (n, i) { return moveName(n, sh, STARTER_ROLES[i]); }) : STARTER_NAMES.slice();
}
// Where each slice starts in the kit's sound (the same for every key).
export function sliceTimes() {
  let lens = [];
  PLUCKS.forEach(function () { lens.push(LEN.pluck); });
  CHORDS.forEach(function () { lens.push(LEN.chord); });
  BASS.forEach(function () { lens.push(LEN.bass); });
  DRUMS.forEach(function (d) { lens.push(d === 'k808' ? LEN.k808 : LEN.drum); });
  let total = 0.05;
  return lens.map(function (l) { let t = total; total += l + GAP; return Math.round(t * 1000) / 1000; });
}
