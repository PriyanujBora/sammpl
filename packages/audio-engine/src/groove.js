/* samppl · drum loop engine (lazy module, loaded on first use).
   Zero dependencies: every drum is synthesised from Web Audio nodes when it is
   scheduled. Timing is NOT kept here: app.js runs one look-ahead scheduler on
   the AudioContext clock (shared with the metronome and Snap to beat) and
   calls schedule() for each 1/16 step a little ahead of time. */

// One character per 1/16 step: x hit · o softer · - ghost · r quick roll · . rest
function steps(s) {
  return s.split('').map(function (c) {
    return c === 'x' ? 1 : c === 'o' ? 0.6 : c === '-' ? 0.34 : c === 'r' ? -1 : 0;
  });
}

export const PATTERNS = [
  {
    id: 'boombap', name: 'Boom-Bap', bpm: 90, swing: 0.14, tone: 9000,
    hits: {
      kick: steps('x......o..x.....'),
      snare: steps('....x.......x...'),
      hat: steps('x.o.x.o.x.o.x.oo'),
      rim: steps('...........-....')
    }
  },
  {
    id: 'lofi', name: 'Lo-Fi', bpm: 82, swing: 0.22, tone: 4200,
    hits: {
      kick: steps('x......x.x......'),
      snare: steps('....x.......x...'),
      hat: steps('o.-.o.-.o.-.o.--'),
      rim: steps('.......-.......-')
    }
  },
  {
    id: 'trap', name: 'Trap', bpm: 140, swing: 0, tone: 16000,
    hits: {
      k808: steps('x......x..x...o.'),
      clap: steps('....x.......x...'),
      hat: steps('xoxoxoxrxoxoxorr')
    }
  },
  {
    id: 'house', name: 'House / UKG', bpm: 124, swing: 0.1, tone: 15000,
    hits: {
      kick: steps('x...x...x...x...'),
      clap: steps('....x.......x...'),
      open: steps('..x...x...x...x.'),
      hat: steps('.-.-.-.-.-.-.-.-')
    }
  }
];

const BY_ID = {};
PATTERNS.forEach(function (p) { BY_ID[p.id] = p; });

const noiseCache = new WeakMap();
function noise(ctx) {
  let buf = noiseCache.get(ctx);
  if (!buf) {
    buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 1), ctx.sampleRate);
    let d = buf.getChannelData(0);
    let seed = 1234567;
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 16807) % 2147483647;          // tiny PRNG: the same hiss every time
      d[i] = (seed / 2147483647) * 2 - 1;
    }
    noiseCache.set(ctx, buf);
  }
  return buf;
}

function env(ctx, dest, t, peak, decay, attack) {
  let g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + (attack || 0.002));
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  g.connect(dest);
  return g;
}

function noiseHit(ctx, dest, t, peak, decay, type, freq, q) {
  let src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  let f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  if (q) f.Q.value = q;
  src.connect(f);
  f.connect(env(ctx, dest, t, peak, decay));
  src.start(t, Math.random() * 0.5);
  src.stop(t + decay + 0.02);
}

function tone(ctx, dest, t, type, f0, f1, glide, peak, decay) {
  let o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + glide);
  o.connect(env(ctx, dest, t, peak, decay));
  o.start(t);
  o.stop(t + decay + 0.02);
}

const VOICES = {
  kick: function (ctx, dest, t, v) {
    tone(ctx, dest, t, 'sine', 165, 48, 0.085, v * 1.0, 0.42);
    noiseHit(ctx, dest, t, v * 0.2, 0.014, 'highpass', 3200);
  },
  k808: function (ctx, dest, t, v) {
    tone(ctx, dest, t, 'sine', 118, 43, 0.07, v * 0.95, 0.9);
    tone(ctx, dest, t, 'triangle', 236, 86, 0.05, v * 0.12, 0.12);
  },
  snare: function (ctx, dest, t, v) {
    noiseHit(ctx, dest, t, v * 0.5, 0.17, 'highpass', 1500);
    tone(ctx, dest, t, 'triangle', 205, 160, 0.05, v * 0.42, 0.1);
  },
  clap: function (ctx, dest, t, v) {
    for (let k = 0; k < 3; k++) noiseHit(ctx, dest, t + k * 0.011, v * 0.42, 0.03 + k * 0.004, 'bandpass', 1500, 0.9);
    noiseHit(ctx, dest, t + 0.03, v * 0.36, 0.19, 'bandpass', 1350, 0.8);
  },
  hat: function (ctx, dest, t, v) {
    noiseHit(ctx, dest, t, v * (0.2 + Math.random() * 0.05), 0.045, 'highpass', 7600);
  },
  open: function (ctx, dest, t, v) {
    noiseHit(ctx, dest, t, v * 0.17, 0.3, 'highpass', 7000);
  },
  rim: function (ctx, dest, t, v) {
    tone(ctx, dest, t, 'square', 820, 780, 0.02, v * 0.16, 0.035);
    noiseHit(ctx, dest, t, v * 0.18, 0.025, 'bandpass', 2600, 2);
  }
};

export const VOICE_NAMES = Object.keys(VOICES);

/* One drum hit into any context (also used offline by the starter kit). */
export function renderHit(ctx, dest, name, t, vel) {
  let voice = VOICES[name];
  if (voice) voice(ctx, dest, t, vel == null ? 1 : vel);
}

/* The live drum loop. out = the app's master input (limiter follows). */
export function createDrums(ctx, out) {
  let bus = ctx.createGain();
  let filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = 0.4;
  filter.frequency.value = 16000;
  bus.gain.value = 0.8 * 0.85;
  bus.connect(filter);
  filter.connect(out);
  let toneFor = '';

  return {
    patterns: PATTERNS,
    has: function (id) { return !!BY_ID[id]; },
    setVolume: function (v) {
      let g = Math.max(0, Math.min(1, v)) * 0.85;
      bus.gain.setTargetAtTime(g, ctx.currentTime, 0.02);
    },
    /* step 0..15 of the bar, starting at `time`; sixteenth = seconds per step. */
    // swing: share of a 1/16 step that every second step lands late; leave it
    // out to use the pattern's own feel.
    schedule: function (id, step, time, sixteenth, swing) {
      let p = BY_ID[id];
      if (!p) return;
      if (toneFor !== id) { toneFor = id; filter.frequency.setTargetAtTime(p.tone, ctx.currentTime, 0.05); }
      let sw = typeof swing === 'number' && isFinite(swing) ? swing : p.swing;
      let t = time + (step % 2 === 1 ? sw * sixteenth : 0);
      Object.keys(p.hits).forEach(function (name) {
        let v = p.hits[name][step];
        if (v > 0) VOICES[name](ctx, bus, t, v);
        else if (v === -1) {
          for (let k = 0; k < 3; k++) VOICES[name](ctx, bus, t + k * sixteenth / 3, 0.45 + k * 0.15);
        }
      });
    }
  };
}
