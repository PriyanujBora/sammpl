/* samppl · cleared studio crates (lazy module, loaded on first visit or crate pick).
   Every crate is rendered offline in stereo at 44.1 kHz with zero external
   licensing constraints—so Pitch, Stretch, Reverse, FX, Mixer, WAV export and
   9:16 Story videos with audio all work out of the box.

   36-key layout (16-pad layout uses the first four of each row):
     1 2 3 4 5 6 7 8 9 0   melody / vocal / bell chops
     q w e r t y u i o p   chords (Q W E R = core 4-bar progression)
     a s d f g h j k l     bass / 808 stabs (A S D F follow Q W E R)
     z x c v b n m         mastered drums (kick snare hat open-hat clap rim 808) */

export const STARTER_BPM = 84;

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function hz(name) {
  let m = /^([A-G])(#|b)?(\d)$/.exec(name);
  let semi = NOTE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  let midi = 12 * (Number(m[3]) + 1) + semi;
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const DRUMS = ['kick', 'snare', 'hat', 'open', 'clap', 'rim', 'k808'];
const DRUM_NAMES = ['kick', 'snare', 'hat', 'open hat', 'clap', 'rim', '808'];

export const CRATES = [
  {
    id: 'au:5a3e7e000001',
    title: 'Lo-fi Rhodes',
    short: 'Lo-fi Rhodes',
    bpm: 84,
    key: 'C',
    groove: 'lofi',
    kit: 'lofi',
    color: '#FF5FA8',
    style: 'rhodes',
    plucks: ['E5', 'G5', 'A5', 'C6', 'D5', 'D6', 'E6', 'G6', 'C5', 'A6'],
    chords: [
      ['F3', 'A3', 'C4', 'E4', 'G4'],
      ['E3', 'G3', 'B3', 'D4', 'G4'],
      ['D3', 'F3', 'A3', 'C4', 'E4'],
      ['C3', 'E3', 'G3', 'B3', 'D4'],
      ['A3', 'C4', 'E4', 'G4', 'B4'],
      ['G3', 'B3', 'D4', 'E4', 'A4'],
      ['F4', 'A4', 'C5', 'E5'],
      ['G4', 'B4', 'D5', 'E5'],
      ['F4', 'A4', 'C5', 'D5'],
      ['G3', 'C4', 'E4', 'B4']
    ],
    chordNames: ['Fmaj9', 'Em7', 'Dm9', 'Cmaj9', 'Am9', 'G6/9', 'Fmaj7', 'Em7', 'Dm7', 'C/G'],
    bass: ['F2', 'E2', 'D2', 'C2', 'A2', 'G2', 'C3', 'D3', 'E3']
  },
  {
    id: 'au:5a3e7e000002',
    title: 'Soul Chop',
    short: 'Soul Chop',
    bpm: 90,
    key: 'Fm',
    groove: 'boombap',
    kit: 'boombap',
    color: '#FF9A2E',
    style: 'soul',
    plucks: ['C5', 'Eb5', 'F5', 'G5', 'Ab5', 'Bb5', 'C6', 'Eb6', 'F4', 'G4'],
    chords: [
      ['F3', 'Ab3', 'C4', 'Eb4', 'G4'],
      ['Db3', 'F3', 'Ab3', 'C4', 'Eb4'],
      ['Bb3', 'Db4', 'F4', 'Ab4', 'C5'],
      ['C3', 'Eb3', 'G3', 'Bb3', 'D4'],
      ['Ab3', 'C4', 'Eb4', 'G4', 'Bb4'],
      ['Eb3', 'G3', 'Bb3', 'D4', 'F4'],
      ['F3', 'Ab3', 'C4', 'G4'],
      ['Db3', 'F3', 'Ab3', 'Eb4'],
      ['Bb3', 'Db4', 'F4', 'C5'],
      ['C3', 'E3', 'G3', 'Bb3', 'Db4']
    ],
    chordNames: ['Fm9', 'Dbmaj9', 'Bbm9', 'Cm9', 'Abmaj9', 'Ebmaj9', 'Fm(add9)', 'Db(add9)', 'Bbm(add9)', 'C7b9'],
    bass: ['F2', 'Db2', 'Bb1', 'C2', 'Ab2', 'Eb2', 'F1', 'G2', 'Ab1']
  },
  {
    id: 'au:5a3e7e000003',
    title: 'Midnight House',
    short: 'Midnight House',
    bpm: 124,
    key: 'Am',
    groove: 'house',
    kit: 'house',
    color: '#45D7FF',
    style: 'house',
    plucks: ['A4', 'C5', 'D5', 'E5', 'G5', 'A5', 'C6', 'E6', 'G4', 'D6'],
    chords: [
      ['A3', 'C4', 'E4', 'G4', 'B4'],
      ['F3', 'A3', 'C4', 'E4', 'G4'],
      ['D3', 'F3', 'A3', 'C4', 'E4'],
      ['E3', 'G3', 'B3', 'D4', 'G4'],
      ['C3', 'E3', 'G3', 'B3', 'D4'],
      ['G3', 'B3', 'D4', 'F4', 'A4'],
      ['A3', 'C4', 'E4', 'B4'],
      ['F3', 'A3', 'C4', 'G4'],
      ['D3', 'F3', 'A3', 'E4'],
      ['E3', 'G#3', 'B3', 'D4']
    ],
    chordNames: ['Am9', 'Fmaj9', 'Dm9', 'Em7', 'Cmaj9', 'G9', 'Am(add9)', 'F(add9)', 'Dm(add9)', 'E7'],
    bass: ['A1', 'F1', 'D2', 'E2', 'C2', 'G1', 'A2', 'G2', 'E1']
  },
  {
    id: 'au:5a3e7e000004',
    title: 'Dark Trap',
    short: 'Dark Trap',
    bpm: 140,
    key: 'C#m',
    groove: 'trap',
    kit: 'trap',
    color: '#FFD93D',
    style: 'trap',
    plucks: ['C#5', 'E5', 'F#5', 'G#5', 'A5', 'B5', 'C#6', 'D#6', 'G#4', 'E6'],
    chords: [
      ['C#3', 'E3', 'G#3', 'B3'],
      ['A2', 'C#3', 'E3', 'G#3'],
      ['F#2', 'A2', 'C#3', 'E3'],
      ['G#2', 'B2', 'D#3', 'F#3'],
      ['E3', 'G#3', 'B3', 'D#4'],
      ['B2', 'D#3', 'F#3', 'A3'],
      ['C#3', 'E3', 'G#3', 'D#4'],
      ['A2', 'C#3', 'E3', 'B3'],
      ['F#3', 'A3', 'C#4', 'G#4'],
      ['G#2', 'C3', 'D#3', 'F#3']
    ],
    chordNames: ['C#m7', 'Amaj7', 'F#m7', 'G#m7', 'Emaj7', 'B7', 'C#m9', 'A(add9)', 'F#m9', 'G#7'],
    bass: ['C#2', 'A1', 'F#1', 'G#1', 'E2', 'B1', 'C#1', 'D#2', 'E1']
  },
  {
    id: 'au:5a3e7e000005',
    title: 'Dusty Jazz',
    short: 'Dusty Jazz',
    bpm: 88,
    key: 'Dm',
    groove: 'boombap',
    kit: 'boombap',
    color: '#8BEA3A',
    style: 'jazz',
    plucks: ['D5', 'F5', 'G5', 'A5', 'C6', 'D6', 'E6', 'F6', 'A4', 'C5'],
    chords: [
      ['D3', 'F3', 'A3', 'C4', 'E4'],
      ['G3', 'B3', 'D4', 'F4', 'A4'],
      ['C3', 'E3', 'G3', 'B3', 'D4'],
      ['A3', 'C4', 'E4', 'G4', 'B4'],
      ['Bb3', 'D4', 'F4', 'A4', 'C5'],
      ['E3', 'G3', 'Bb3', 'D4'],
      ['A2', 'C#3', 'E3', 'G3', 'Bb3'],
      ['D3', 'F3', 'A3', 'E4'],
      ['F3', 'A3', 'C4', 'E4', 'G4'],
      ['G3', 'Bb3', 'D4', 'F4', 'A4']
    ],
    chordNames: ['Dm9', 'G13', 'Cmaj9', 'Am9', 'Bbmaj9', 'Em7b5', 'A7b9', 'Dm(add9)', 'Fmaj9', 'Gm9'],
    bass: ['D2', 'G1', 'C2', 'A1', 'Bb1', 'E2', 'A2', 'F2', 'G2']
  },
  {
    id: 'au:5a3e7e000006',
    title: 'Vocal Haze',
    short: 'Vocal Haze',
    bpm: 76,
    key: 'Gm',
    groove: 'lofi',
    kit: 'lofi',
    color: '#FFC9A8',
    style: 'vocal',
    plucks: ['G4', 'Bb4', 'C5', 'D5', 'F5', 'G5', 'A5', 'Bb5', 'D4', 'F4'],
    chords: [
      ['G3', 'Bb3', 'D4', 'F4', 'A4'],
      ['Eb3', 'G3', 'Bb3', 'D4', 'F4'],
      ['C3', 'Eb3', 'G3', 'Bb3', 'D4'],
      ['D3', 'F3', 'A3', 'C4', 'E4'],
      ['Bb3', 'D4', 'F4', 'A4', 'C5'],
      ['F3', 'A3', 'C4', 'E4', 'G4'],
      ['G3', 'Bb3', 'D4', 'A4'],
      ['Eb3', 'G3', 'Bb3', 'F4'],
      ['C3', 'Eb3', 'G3', 'D4'],
      ['D3', 'F#3', 'A3', 'C4']
    ],
    chordNames: ['Gm9', 'Ebmaj9', 'Cm9', 'Dm9', 'Bbmaj9', 'Fmaj9', 'Gm(add9)', 'Eb(add9)', 'Cm(add9)', 'D7'],
    bass: ['G1', 'Eb2', 'C2', 'D2', 'Bb1', 'F1', 'G2', 'F2', 'D1']
  }
];

const CRATE_MAP = Object.fromEntries(CRATES.map(function (c) { return [c.id, c]; }));
export function crateById(id) { return CRATE_MAP[id] || CRATES[0]; }
export function isCrateId(id) { return !!CRATE_MAP[id]; }

function crateNames(c) {
  return []
    .concat(c.plucks.map(function (n) { return n.replace(/\d$/, ''); }))
    .concat(c.chordNames)
    .concat(c.bass.map(function (n) { return n.replace(/\d$/, '') + ' bass'; }))
    .concat(DRUM_NAMES);
}

export const STARTER_NAMES = crateNames(CRATES[0]);
export const STARTER_ROLES = []
  .concat(CRATES[0].plucks.map(function () { return 'melody'; }))
  .concat(CRATES[0].chords.map(function () { return 'chords'; }))
  .concat(CRATES[0].bass.map(function () { return 'bass'; }))
  .concat(DRUMS.map(function () { return 'drums'; }));

const LEN = { pluck: 1.0, chord: 2.3, bass: 0.95, drum: 0.55, k808: 1.0 };
const GAP = 0.08;

function softClip(ctx, amount) {
  let n = 1024;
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

const roomDataCache = new Map();
function makeRoom(ctx, seconds, bright) {
  let sr = ctx.sampleRate;
  let key = sr + ':' + Math.round(seconds * 100) + ':' + (bright ? 1 : 0);
  let pair = roomDataCache.get(key);
  let len = Math.max(1, Math.floor(sr * seconds));
  if (!pair) {
    let L = new Float32Array(len), R = new Float32Array(len);
    let seed = 43219;
    for (let ch = 0; ch < 2; ch++) {
      let d = ch === 0 ? L : R;
      let lp = 0;
      for (let i = 0; i < len; i++) {
        seed = (seed * 16807) % 2147483647;
        let w = (seed / 2147483647) * 2 - 1;
        let p = i / len;
        lp += (w - lp) * ((bright ? 0.55 : 0.34) * (1 - 0.6 * p));
        d[i] = lp * Math.pow(1 - p, 2.4) * (i < sr * 0.01 ? i / (sr * 0.01) : 1);
      }
    }
    pair = [L, R];
    roomDataCache.set(key, pair);
  }
  let buf = ctx.createBuffer(2, len, sr);
  buf.copyToChannel(pair[0], 0);
  buf.copyToChannel(pair[1], 1);
  let conv = ctx.createConvolver();
  conv.buffer = buf;
  return conv;
}

/* Warm Fender Rhodes electric piano: fundamental + decaying FM bark + metallic tine click. */
function epNote(ctx, dest, warble, t, f, vel, hold, pan, bright) {
  let car = ctx.createOscillator();
  car.frequency.value = f;
  let mod = ctx.createOscillator();
  mod.frequency.value = f;
  let modGain = ctx.createGain();
  modGain.gain.setValueAtTime(f * (bright ? 2.1 : 1.5), t);
  modGain.gain.exponentialRampToValueAtTime(f * 0.2, t + 0.55);
  mod.connect(modGain);
  modGain.connect(car.frequency);

  // Rhodes mechanical tine bell transient (7× harmonic click, 75ms)
  let tine = ctx.createOscillator();
  tine.type = 'sine';
  tine.frequency.value = Math.min(9500, f * 7);
  let tineGain = ctx.createGain();
  tineGain.gain.setValueAtTime(0.0001, t);
  tineGain.gain.linearRampToValueAtTime(vel * (bright ? 0.14 : 0.08), t + 0.004);
  tineGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
  tine.connect(tineGain);

  let oct = ctx.createOscillator();
  oct.frequency.value = f * 2;
  let octGain = ctx.createGain();
  octGain.gain.setValueAtTime(0.16, t);
  octGain.gain.exponentialRampToValueAtTime(0.01, t + 0.5);
  oct.connect(octGain);

  let amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.linearRampToValueAtTime(vel, t + 0.007);
  amp.gain.setTargetAtTime(vel * 0.54, t + 0.01, 0.72);
  amp.gain.setTargetAtTime(0.0001, t + hold, 0.16);

  let p = ctx.createStereoPanner();
  p.pan.value = pan;
  car.connect(amp);
  octGain.connect(amp);
  tineGain.connect(amp);
  amp.connect(p);
  p.connect(dest);
  [car, mod, oct, tine].forEach(function (o) {
    warble.connect(o.detune);
    o.start(t);
    o.stop(t + hold + 0.8);
  });
}

/* Ethereal dual-formant vocal choir pad (Clams Casino / soul chop vibe). */
function vocalNote(ctx, dest, warble, t, f, vel, hold, pan, vowel) {
  let src1 = ctx.createOscillator();
  src1.type = 'sawtooth';
  src1.frequency.value = f;
  src1.detune.value = -8;
  let src2 = ctx.createOscillator();
  src2.type = 'sawtooth';
  src2.frequency.value = f;
  src2.detune.value = 8;

  // Dual vocal formants: Ooh [350, 740] vs Aah [680, 1140]
  let fA = vowel ? 680 : 360;
  let fB = vowel ? 1140 : 760;
  let bp1 = ctx.createBiquadFilter();
  bp1.type = 'bandpass'; bp1.frequency.value = fA; bp1.Q.value = 4.2;
  let bp2 = ctx.createBiquadFilter();
  bp2.type = 'bandpass'; bp2.frequency.value = fB; bp2.Q.value = 5.0;
  let g2 = ctx.createGain(); g2.gain.value = 0.65;

  let amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.linearRampToValueAtTime(vel * 1.45, t + 0.09);
  amp.gain.setTargetAtTime(vel * 1.05, t + 0.12, 0.6);
  amp.gain.setTargetAtTime(0.0001, t + hold, 0.24);

  let p = ctx.createStereoPanner();
  p.pan.value = pan;
  [src1, src2].forEach(function (o) {
    o.connect(bp1);
    o.connect(bp2);
    warble.connect(o.detune);
    o.start(t);
    o.stop(t + hold + 0.85);
  });
  bp1.connect(amp);
  bp2.connect(g2); g2.connect(amp);
  amp.connect(p);
  p.connect(dest);
}

/* Lush Juno-106 detuned chorus synth stab. */
function synthNote(ctx, dest, warble, t, f, vel, hold, pan, dark) {
  let lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = dark ? 3.2 : 2.2;
  lp.frequency.setValueAtTime(dark ? 1850 : 3600, t);
  lp.frequency.exponentialRampToValueAtTime(dark ? 480 : 950, t + 0.42);

  let amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.linearRampToValueAtTime(vel, t + 0.01);
  amp.gain.setTargetAtTime(vel * 0.5, t + 0.02, 0.45);
  amp.gain.setTargetAtTime(0.0001, t + hold, 0.15);

  let p = ctx.createStereoPanner();
  p.pan.value = pan;
  [-11, 0, 11].forEach(function (det, idx) {
    let o = ctx.createOscillator();
    o.type = idx === 1 ? 'triangle' : 'sawtooth';
    o.frequency.value = f;
    o.detune.value = det;
    o.connect(lp);
    warble.connect(o.detune);
    o.start(t);
    o.stop(t + hold + 0.75);
  });
  lp.connect(amp);
  amp.connect(p);
  p.connect(dest);
}

/* Warm stereo tape-echo bell / pluck / vibraphone. */
function pluckNote(ctx, dest, warble, t, f, vel, style) {
  if (style === 'vocal') {
    vocalNote(ctx, dest, warble, t, f, vel * 0.85, 0.55, 0, f > 500);
    return;
  }
  let taps = style === 'trap' ? [[0, 1], [0.21, 0.4], [0.42, 0.18]] : [[0, 1], [0.18, 0.34], [0.36, 0.14]];
  taps.forEach(function (echo, k) {
    let at = t + echo[0];
    let v = vel * echo[1];
    let o1 = ctx.createOscillator();
    o1.type = style === 'jazz' || style === 'trap' ? 'sine' : 'triangle';
    o1.frequency.value = f;
    let o2 = ctx.createOscillator();
    o2.type = style === 'jazz' ? 'sine' : style === 'trap' ? 'triangle' : 'sawtooth';
    o2.frequency.value = style === 'jazz' ? f * 3.98 : style === 'trap' ? f * 2 : f;
    o2.detune.value = style === 'jazz' ? 0 : 8;
    let mix2 = ctx.createGain();
    mix2.gain.value = style === 'jazz' ? 0.16 : 0.24;
    o2.connect(mix2);
    let lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1.8;
    lp.frequency.setValueAtTime(style === 'trap' ? 2800 : 3800, at);
    lp.frequency.exponentialRampToValueAtTime(720, at + 0.28);
    let amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, at);
    amp.gain.linearRampToValueAtTime(v, at + 0.003);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + (style === 'jazz' ? 0.65 : 0.52));
    let p = ctx.createStereoPanner();
    p.pan.value = k === 1 ? -0.38 : (k === 2 ? 0.38 : 0);
    o1.connect(lp);
    mix2.connect(lp);
    lp.connect(amp);
    amp.connect(p);
    p.connect(dest);
    [o1, o2].forEach(function (o) {
      warble.connect(o.detune);
      o.start(at);
      o.stop(at + 0.7);
    });
  });
}

/* Fat Moog/Juno analog bass with punchy resonant filter envelope + sub weight. */
function bassNote(ctx, dest, t, f, vel, style) {
  let sub = ctx.createOscillator();
  sub.type = 'sine';
  sub.frequency.setValueAtTime(f * 1.04, t);
  sub.frequency.exponentialRampToValueAtTime(f, t + 0.032);

  let body = ctx.createOscillator();
  body.type = style === 'jazz' ? 'triangle' : 'sawtooth';
  body.frequency.value = f;
  body.detune.value = 4;
  let bodyGain = ctx.createGain();
  bodyGain.gain.value = style === 'trap' ? 0.42 : style === 'house' ? 0.5 : 0.34;
  body.connect(bodyGain);

  let lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = style === 'house' ? 3.4 : style === 'trap' ? 2.2 : 1.9;
  lp.frequency.setValueAtTime(style === 'house' ? 1650 : style === 'jazz' ? 900 : 1250, t);
  lp.frequency.exponentialRampToValueAtTime(style === 'trap' ? 220 : 320, t + 0.16);

  let drive = softClip(ctx, style === 'trap' ? 2.6 : 1.7);
  let amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.linearRampToValueAtTime(vel * 1.15, t + 0.005);
  amp.gain.setTargetAtTime(vel * 0.65, t + 0.01, 0.14);
  amp.gain.setTargetAtTime(0.0001, t + 0.54, 0.09);

  sub.connect(lp);
  bodyGain.connect(lp);
  lp.connect(drive);
  drive.connect(amp);
  amp.connect(dest);
  [sub, body].forEach(function (x) { x.start(t); x.stop(t + 0.92); });
}

/* One slice in its own short offline render. */
async function renderSlice(groove, s, sr, crate) {
  let ctx = new OfflineAudioContext(2, Math.ceil(s.len * sr), sr);
  if (s.kind === 'drum') {
    groove.renderHit(ctx, ctx.destination, s.name, 0, 0.95, crate.kit);
    return ctx.startRendering();
  }
  let tonal = ctx.createGain();
  tonal.gain.value = 0.88;
  let warm = ctx.createBiquadFilter();
  warm.type = 'lowpass';
  warm.frequency.value = crate.style === 'house' ? 9200 : crate.style === 'trap' ? 7000 : 6000;
  warm.Q.value = 0.5;
  let sat = softClip(ctx, 1.55);

  // Subtle stereo room space on chords & melodies (skip on bass for clean punch & faster boot).
  tonal.connect(warm);
  warm.connect(sat);
  if (s.kind === 'bass') {
    sat.connect(ctx.destination);
  } else {
    let room = makeRoom(ctx, crate.style === 'vocal' ? 0.68 : 0.38, crate.style === 'house');
    let wet = ctx.createGain();
    wet.gain.value = crate.style === 'vocal' ? 0.34 : 0.16;
    let dry = ctx.createGain();
    dry.gain.value = 0.92;
    sat.connect(dry); dry.connect(ctx.destination);
    sat.connect(room); room.connect(wet); wet.connect(ctx.destination);
  }

  // Gentle analog pitch drift / tape warble.
  let lfo = ctx.createOscillator();
  lfo.frequency.value = crate.style === 'vocal' ? 0.42 : 0.58;
  let warble = ctx.createGain();
  warble.gain.value = crate.style === 'house' ? 3 : 6.5;
  lfo.connect(warble);
  lfo.start(0);
  lfo.stop(s.len);

  if (s.kind === 'pluck') pluckNote(ctx, tonal, warble, 0, s.f, 0.44, crate.style);
  else if (s.kind === 'bass') bassNote(ctx, tonal, 0, s.f, 0.44, crate.style);
  else {
    let trem = ctx.createGain();
    trem.gain.value = 0.9;
    if (crate.style === 'rhodes' || crate.style === 'soul' || crate.style === 'jazz') {
      let tl = ctx.createOscillator();
      tl.frequency.value = crate.style === 'jazz' ? 5.1 : 4.2;
      let tdepth = ctx.createGain();
      tdepth.gain.value = 0.1;
      tl.connect(tdepth);
      tdepth.connect(trem.gain);
      tl.start(0);
      tl.stop(s.len);
    }
    trem.connect(tonal);
    let per = 0.36 / Math.sqrt(s.fs.length);
    s.fs.forEach(function (f, k) {
      let pan = (k / Math.max(1, s.fs.length - 1) - 0.5) * 0.58;
      if (crate.style === 'vocal') vocalNote(ctx, trem, warble, k * 0.015, f, per, 1.5, pan, s.idx % 2 === 0);
      else if (crate.style === 'house' || crate.style === 'trap') synthNote(ctx, trem, warble, k * 0.008, f, per, 1.4, pan, crate.style === 'trap');
      else epNote(ctx, trem, warble, k * 0.012, f, per, 1.5, pan, crate.style === 'soul');
    });
  }
  return ctx.startRendering();
}

/* groove = the drum module (for the drum slices). Returns
   { buffer, times[36], bpm, title, names, roles, groove, id }. */
export async function renderStarter(groove, shift, crateId) {
  let crate = crateById(crateId);
  let sh = Math.round(shift || 0);
  let up = function (f) { return f * Math.pow(2, sh / 12); };
  let plan = [];
  crate.plucks.forEach(function (n) { plan.push({ kind: 'pluck', f: up(hz(n)), len: LEN.pluck }); });
  crate.chords.forEach(function (c, idx) { plan.push({ kind: 'chord', idx: idx, fs: c.map(hz).map(up), len: LEN.chord }); });
  crate.bass.forEach(function (n) { plan.push({ kind: 'bass', f: up(hz(n)), len: LEN.bass }); });
  DRUMS.forEach(function (d) { plan.push({ kind: 'drum', name: d, len: d === 'k808' ? LEN.k808 : LEN.drum }); });

  let total = 0.05;
  let times = plan.map(function (s) { let t = total; total += s.len + GAP; return Math.round(t * 1000) / 1000; });
  let sr = 44100;
  let slices = await Promise.all(plan.map(function (s) { return renderSlice(groove, s, sr, crate); }));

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
  if (peak > 0) {
    let g = 0.9 / peak;
    for (let c = 0; c < 2; c++) {
      let d = buffer.getChannelData(c);
      for (let k = 0; k < d.length; k++) d[k] *= g;
    }
  }
  let baseNames = crateNames(crate);
  return {
    id: crate.id,
    buffer: buffer,
    times: times,
    bpm: crate.bpm,
    groove: crate.groove,
    title: crate.id === CRATES[0].id ? 'Starter kit · lo-fi keys' : crate.title,
    names: sh ? baseNames.map(function (n, i) { return moveName(n, sh, STARTER_ROLES[i]); }) : baseNames,
    roles: STARTER_ROLES
  };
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
export function shiftFor(key) {
  let m = /^([A-G])(#|b)?(m)?$/.exec(String(key || ''));
  if (!m) return 0;
  let r = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  if (m[3]) r += 3;
  r = ((r % 12) + 12) % 12;
  return r > 6 ? r - 12 : r;
}
export function namesFor(shift) {
  let sh = Math.round(shift || 0);
  return sh ? STARTER_NAMES.map(function (n, i) { return moveName(n, sh, STARTER_ROLES[i]); }) : STARTER_NAMES.slice();
}
export function sliceTimes() {
  let lens = [];
  CRATES[0].plucks.forEach(function () { lens.push(LEN.pluck); });
  CRATES[0].chords.forEach(function () { lens.push(LEN.chord); });
  CRATES[0].bass.forEach(function () { lens.push(LEN.bass); });
  DRUMS.forEach(function (d) { lens.push(d === 'k808' ? LEN.k808 : LEN.drum); });
  let total = 0.05;
  return lens.map(function (l) { let t = total; total += l + GAP; return Math.round(t * 1000) / 1000; });
}
