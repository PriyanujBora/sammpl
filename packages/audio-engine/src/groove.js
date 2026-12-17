/* samppl · studio drum engine (lazy module, loaded on first use).
   Zero external audio files: every kit is crafted with multi-layered analog/FM
   synthesis, authentic 6-oscillator metallic hi-hats, soft-clipped saturation,
   bus glue compression and a subtle drum room. Timing is driven by the studio's
   AudioContext look-ahead clock. */

// One character per 1/16 step: x hit · o softer · - ghost · r quick roll · . rest
function steps(s) {
  return s.split('').map(function (c) {
    return c === 'x' ? 1 : c === 'o' ? 0.62 : c === '-' ? 0.34 : c === 'r' ? -1 : 0;
  });
}

export const PATTERNS = [
  {
    id: 'boombap', name: 'Boom-Bap', kit: 'boombap', bpm: 90, swing: 0.16, tone: 10500,
    hits: {
      kick: steps('x......o..x..-..'),
      snare: steps('....x..-...-x...'),
      hat: steps('x.o.x.o.x.o.x.oo'),
      open: steps('..............o.'),
      rim: steps('...........-....')
    }
  },
  {
    id: 'lofi', name: 'Lo-Fi', kit: 'lofi', bpm: 84, swing: 0.22, tone: 5400,
    hits: {
      kick: steps('x......o.x......'),
      snare: steps('....x.......x..-'),
      hat: steps('o.-.o.-.o.-.o.--'),
      rim: steps('.......-.......-')
    }
  },
  {
    id: 'trap', name: 'Trap', kit: 'trap', bpm: 140, swing: 0, tone: 16500,
    hits: {
      k808: steps('x......x..x...o.'),
      kick: steps('x.........x.....'),
      clap: steps('....x.......x...'),
      snare: steps('....o.......o..-'),
      hat: steps('xoxoxoxrxoxoxorr')
    }
  },
  {
    id: 'house', name: 'House / UKG', kit: 'house', bpm: 124, swing: 0.12, tone: 15500,
    hits: {
      kick: steps('x...x...x...x...'),
      clap: steps('....x.......x...'),
      open: steps('..x...x...x...x.'),
      hat: steps('o.-.o.-.o.-.o.o-'),
      rim: steps('.......-..o.....')
    }
  }
];

const BY_ID = {};
PATTERNS.forEach(function (p) { BY_ID[p.id] = p; });

// Deterministic noise & saturation curves cached per BaseAudioContext.
const noiseCache = new WeakMap();
function noise(ctx) {
  let buf = noiseCache.get(ctx);
  if (!buf) {
    buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 1.2), ctx.sampleRate);
    let d = buf.getChannelData(0);
    let seed = 1234567;
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 16807) % 2147483647;
      d[i] = (seed / 2147483647) * 2 - 1;
    }
    noiseCache.set(ctx, buf);
  }
  return buf;
}

const satCurves = new Map();
function satCurve(drive) {
  let key = Math.round(drive * 10);
  let curve = satCurves.get(key);
  if (!curve) {
    let n = 1024;
    curve = new Float32Array(n);
    let norm = Math.tanh(drive);
    for (let i = 0; i < n; i++) {
      let x = (i / (n - 1)) * 2 - 1;
      // Subtle 2nd-harmonic asymmetry for analog punch.
      curve[i] = (Math.tanh((x + 0.04 * x * x) * drive) - Math.tanh(0.04 * drive)) / norm;
    }
    satCurves.set(key, curve);
  }
  return curve;
}

function makeDrive(ctx, drive) {
  let ws = ctx.createWaveShaper();
  ws.curve = satCurve(drive);
  ws.oversample = '2x';
  return ws;
}

const roomCache = new WeakMap();
function drumRoom(ctx) {
  let buf = roomCache.get(ctx);
  if (!buf) {
    let sr = ctx.sampleRate;
    let len = Math.max(1, Math.floor(sr * 0.26));
    buf = ctx.createBuffer(2, len, sr);
    let seed = 918273;
    for (let ch = 0; ch < 2; ch++) {
      let d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        seed = (seed * 16807) % 2147483647;
        let w = (seed / 2147483647) * 2 - 1;
        let p = i / len;
        // Early reflection density + fast warm decay.
        lp += (w - lp) * (0.45 - 0.3 * p);
        let env = Math.pow(1 - p, 2.8) * (i < sr * 0.004 ? i / (sr * 0.004) : 1);
        d[i] = lp * env;
      }
    }
    roomCache.set(ctx, buf);
  }
  return buf;
}

function env(ctx, dest, t, peak, decay, attack) {
  let g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + (attack || 0.0018));
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  g.connect(dest);
  return g;
}

function noiseHit(ctx, dest, t, peak, decay, type, freq, q, offset) {
  let src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  let f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  if (q) f.Q.value = q;
  src.connect(f);
  f.connect(env(ctx, dest, t, peak, decay));
  src.start(t, offset != null ? offset : Math.random() * 0.6);
  src.stop(t + decay + 0.025);
}

function tone(ctx, dest, t, type, f0, f1, glide, peak, decay, attack) {
  let o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + glide);
  o.connect(env(ctx, dest, t, peak, decay, attack));
  o.start(t);
  o.stop(t + decay + 0.025);
}

// Roland TR-808 6-oscillator metallic cymbal ratios.
const METAL_HZ = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];

function metalHat(ctx, dest, t, v, decay, bright) {
  let bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = bright ? 9200 : 7600;
  bp.Q.value = 1.4;
  let hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = bright ? 6800 : 5800;
  let g = env(ctx, dest, t, v * 0.24, decay, 0.0012);
  bp.connect(hp);
  hp.connect(g);
  for (let k = 0; k < METAL_HZ.length; k++) {
    let o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = METAL_HZ[k] * (bright ? 1.12 : 1.0);
    o.connect(bp);
    o.start(t);
    o.stop(t + decay + 0.02);
  }
  // Crisp air sizzle layered subtly on top.
  noiseHit(ctx, dest, t, v * (bright ? 0.14 : 0.09), decay * 0.85, 'highpass', bright ? 8200 : 6800);
}

const VOICES = {
  // Punchy 3-layer analog/MPC kick: sub sweep + woody mid thump + beater click + tape drive.
  kick: function (ctx, dest, t, v, kit) {
    let punch = makeDrive(ctx, kit === 'boombap' ? 2.4 : kit === 'house' ? 2.1 : 1.75);
    punch.connect(dest);
    let f0 = kit === 'house' ? 185 : kit === 'lofi' ? 142 : 168;
    let f1 = kit === 'house' ? 50 : kit === 'lofi' ? 46 : 45;
    let dur = kit === 'house' ? 0.34 : kit === 'lofi' ? 0.38 : 0.44;
    // Sub body
    let o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + 0.055);
    o.frequency.exponentialRampToValueAtTime(f1 * 0.82, t + dur);
    o.connect(env(ctx, punch, t, v * 1.05, dur, 0.0015));
    o.onended = function () { try { punch.disconnect(); } catch (e) { /* done */ } };
    o.start(t);
    o.stop(t + dur + 0.03);
    // Mid-punch knock
    tone(ctx, punch, t, 'triangle', f0 * 1.45, 88, 0.024, v * 0.44, 0.065, 0.001);
    // Beater attack click
    noiseHit(ctx, punch, t, v * (kit === 'lofi' ? 0.12 : 0.24), 0.012, 'bandpass', kit === 'house' ? 3200 : 2100, 1.2);
  },

  // Hard Spinz-style saturated 808 with pitch punch and warm harmonic overdrive.
  k808: function (ctx, dest, t, v) {
    let drive = makeDrive(ctx, 3.1);
    let lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(980, t);
    lp.frequency.exponentialRampToValueAtTime(340, t + 0.28);
    lp.Q.value = 1.1;
    drive.connect(lp);
    lp.connect(dest);
    let o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(132, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.048);
    o.frequency.exponentialRampToValueAtTime(41, t + 0.85);
    o.connect(env(ctx, drive, t, v * 1.0, 0.88, 0.002));
    o.onended = function () { try { drive.disconnect(); lp.disconnect(); } catch (e) { /* done */ } };
    o.start(t);
    o.stop(t + 0.92);
    // Subtle 2nd harmonic so the 808 cuts through laptop & phone speakers.
    tone(ctx, drive, t, 'triangle', 132 * 2, 90, 0.045, v * 0.2, 0.28, 0.002);
  },

  // 3-layer acoustic/MPC snare: shell tone + woody crack + crisp wire snap.
  snare: function (ctx, dest, t, v, kit) {
    let sat = makeDrive(ctx, kit === 'boombap' ? 2.0 : 1.5);
    sat.connect(dest);
    let bodyHz = kit === 'lofi' ? 185 : kit === 'trap' ? 230 : 205;
    // Shell fundamental + resonant overtone
    tone(ctx, sat, t, 'sine', bodyHz * 1.35, bodyHz * 0.82, 0.035, v * 0.56, 0.12, 0.0012);
    tone(ctx, sat, t, 'triangle', bodyHz * 1.9, bodyHz * 1.5, 0.025, v * 0.24, 0.07, 0.001);
    // Stick crack transient
    noiseHit(ctx, sat, t, v * 0.42, 0.022, 'bandpass', 1850, 1.3);
    // Snare wires
    let wireDecay = kit === 'lofi' ? 0.13 : kit === 'trap' ? 0.15 : 0.19;
    let tail = ctx.createBufferSource();
    tail.buffer = noise(ctx);
    let wireF = ctx.createBiquadFilter();
    wireF.type = 'bandpass'; wireF.frequency.value = kit === 'lofi' ? 2400 : 3600; wireF.Q.value = 0.75;
    tail.connect(wireF);
    wireF.connect(env(ctx, sat, t + 0.002, v * 0.52, wireDecay));
    tail.onended = function () { try { sat.disconnect(); } catch (e) { /* done */ } };
    tail.start(t + 0.002, Math.random() * 0.6);
    tail.stop(t + 0.002 + wireDecay + 0.03);
    noiseHit(ctx, sat, t + 0.003, v * 0.26, wireDecay * 0.85, 'highpass', 4200);
  },

  // Multi-flam studio handclap with 1.2kHz chest resonance and room tail.
  clap: function (ctx, dest, t, v) {
    let sat = makeDrive(ctx, 1.5);
    sat.connect(dest);
    let flams = [0, 0.010, 0.021, 0.032];
    for (let k = 0; k < flams.length; k++) {
      noiseHit(ctx, sat, t + flams[k], v * (0.44 - k * 0.04), 0.024 + k * 0.006, 'bandpass', 1350 + k * 140, 1.2);
    }
    let tail = ctx.createBufferSource();
    tail.buffer = noise(ctx);
    let cf = ctx.createBiquadFilter();
    cf.type = 'bandpass'; cf.frequency.value = 1550; cf.Q.value = 0.85;
    tail.connect(cf);
    cf.connect(env(ctx, sat, t + 0.032, v * 0.42, 0.19));
    tail.onended = function () { try { sat.disconnect(); } catch (e) { /* done */ } };
    tail.start(t + 0.032, Math.random() * 0.6);
    tail.stop(t + 0.25);
    noiseHit(ctx, sat, t + 0.032, v * 0.18, 0.14, 'highpass', 3200);
  },

  // Metallic 808/909 closed hi-hat.
  hat: function (ctx, dest, t, v, kit) {
    let bright = kit === 'trap' || kit === 'house';
    let dec = kit === 'lofi' ? 0.038 : kit === 'trap' ? 0.044 : 0.052;
    metalHat(ctx, dest, t, v * (0.85 + Math.random() * 0.18), dec, bright);
  },

  // Shimmering metallic open hi-hat.
  open: function (ctx, dest, t, v, kit) {
    let bright = kit === 'trap' || kit === 'house';
    metalHat(ctx, dest, t, v * 0.9, kit === 'house' ? 0.28 : 0.24, bright);
  },

  // Woody acoustic rimshot / sidestick.
  rim: function (ctx, dest, t, v) {
    tone(ctx, dest, t, 'triangle', 520, 440, 0.015, v * 0.34, 0.038, 0.001);
    tone(ctx, dest, t, 'sine', 1240, 1080, 0.012, v * 0.22, 0.028, 0.001);
    noiseHit(ctx, dest, t, v * 0.3, 0.018, 'bandpass', 2400, 2.2);
  }
};

export const VOICE_NAMES = Object.keys(VOICES);

/* One drum hit into any context (also used offline by the starter crates). */
export function renderHit(ctx, dest, name, t, vel, kit) {
  let voice = VOICES[name];
  if (voice) voice(ctx, dest, t, vel == null ? 1 : vel, kit || 'boombap');
}

/* The live & offline drum bus with tape saturation, glue compression and a tight room. */
export function createDrums(ctx, out) {
  let bus = ctx.createGain();
  let filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = 0.45;
  filter.frequency.value = 16000;

  let sat = makeDrive(ctx, 1.35);
  let glue = ctx.createDynamicsCompressor();
  glue.threshold.value = -13;
  glue.knee.value = 6;
  glue.ratio.value = 3.5;
  glue.attack.value = 0.008;
  glue.release.value = 0.11;

  // Subtle short drum room so the kit breathes in a real space.
  let room = ctx.createConvolver();
  room.buffer = drumRoom(ctx);
  let roomWet = ctx.createGain();
  roomWet.gain.value = 0.11;

  let master = ctx.createGain();
  master.gain.value = 0.88 * 0.85;

  bus.connect(filter);
  filter.connect(sat);
  sat.connect(glue);
  glue.connect(master);
  sat.connect(room);
  room.connect(roomWet);
  roomWet.connect(master);
  master.connect(out);

  let toneFor = '';

  return {
    patterns: PATTERNS,
    has: function (id) { return !!BY_ID[id]; },
    setVolume: function (v) {
      let g = Math.max(0, Math.min(1, v)) * 0.88;
      master.gain.setTargetAtTime(g, ctx.currentTime, 0.02);
    },
    /* step 0..15 of the bar, starting at `time`; sixteenth = seconds per step. */
    schedule: function (id, step, time, sixteenth, swing) {
      let p = BY_ID[id];
      if (!p) return;
      if (toneFor !== id) {
        toneFor = id;
        filter.frequency.setTargetAtTime(p.tone, ctx.currentTime, 0.04);
      }
      let sw = typeof swing === 'number' && isFinite(swing) ? swing : p.swing;
      let t = time + (step % 2 === 1 ? sw * sixteenth : 0);
      Object.keys(p.hits).forEach(function (name) {
        let v = p.hits[name][step];
        if (v > 0) VOICES[name](ctx, bus, t, v, p.kit);
        else if (v === -1) {
          for (let k = 0; k < 3; k++) VOICES[name](ctx, bus, t + k * sixteenth / 3, 0.48 + k * 0.16, p.kit);
        }
      });
    }
  };
}
