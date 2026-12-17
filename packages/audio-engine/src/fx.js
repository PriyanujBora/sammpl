// samppl sound shaping for your own sounds (lazy-loaded by the studio runtime):
// Colour, Era and Space. They sit between the keys and the mix, live and in
// every render (Print, Trackouts, Export). Songs from YouTube and SoundCloud
// never pass through here: their audio never enters the page.
//
//   Colour  -100..100   one knob: below 0 a low-pass closes (darker, the
//                       classic filtered sample), above 0 a high-pass opens
//                       (thinner, for intros and builds), 0 is untouched.
//   Era     '' | 'sp' | 'mpc' | 'sk' | 'vinyl'
//                       sp    SP-1200: 12-bit at 26.04 kHz, its gritty top end
//                       mpc   MPC60: 12-bit at 40 kHz, warm and nearly clean
//                       sk    Casio SK-1: 8-bit at 9.38 kHz, lo-fi toy crunch
//                       vinyl dust, crackle and a rolled-off top
//   Space   0..100      a room-to-hall reverb, mixed in on top of the dry sound.

export const ERAS = {
  '': { name: 'Clean' },
  sp: { name: 'SP-1200', bits: 12, rate: 26040, lp: 13000 },
  mpc: { name: 'MPC60', bits: 12, rate: 40000, lp: 18000 },
  sk: { name: 'SK-1', bits: 8, rate: 9380, lp: 4600 },
  vinyl: { name: 'Vinyl', bits: 0, rate: 0, lp: 9500, hp: 35, dust: 1 }
};
export const ERA_IDS = ['', 'sp', 'mpc', 'sk', 'vinyl'];

export function cleanFx(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const c = Math.round(Number(o.c) || 0);
  const s = Math.round(Number(o.s) || 0);
  return {
    c: Math.max(-100, Math.min(100, c)),
    e: ERA_IDS.includes(o.e) ? o.e : '',
    s: Math.max(0, Math.min(100, s))
  };
}
export function isFlat(fx) { const f = cleanFx(fx); return !f.c && !f.e && !f.s; }

// The Era processor: sample-and-hold down to the machine's rate, then
// quantise to its bit depth; vinyl adds hiss and the odd crackle instead.
const WORKLET = `
class SampplEra extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'bits', defaultValue: 0 }, { name: 'rate', defaultValue: 0 }, { name: 'dust', defaultValue: 0 }];
  }
  constructor() { super(); this.ph = 0; this.hold = [0, 0]; this.seed = 22222; this.pop = 0; }
  rnd() { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    const bits = p.bits[0], rate = p.rate[0], dust = p.dust[0];
    const step = rate > 0 ? Math.min(1, rate / sampleRate) : 1;
    const q = bits > 0 ? Math.pow(2, bits - 1) : 0;
    const n = out[0] ? out[0].length : 128;
    for (let i = 0; i < n; i++) {
      this.ph += step;
      const take = this.ph >= 1;
      if (take) this.ph -= 1;
      let noise = 0;
      if (dust > 0) {
        noise = (this.rnd() - 0.5) * 0.0035;
        if (this.pop > 0) { noise += (this.rnd() - 0.5) * this.pop; this.pop *= 0.6; }
        else if (this.rnd() < 0.00012) this.pop = 0.18 + this.rnd() * 0.25;
      }
      for (let ch = 0; ch < out.length; ch++) {
        const x = inp[ch] ? inp[ch][i] : (inp[0] ? inp[0][i] : 0);
        if (take || step >= 1) this.hold[ch] = q ? Math.round(x * q) / q : x;
        out[ch][i] = this.hold[ch] + noise;
      }
    }
    return true;
  }
}
registerProcessor('samppl-era', SampplEra);
`;

const workletReady = new WeakMap();
async function ensureWorklet(ctx) {
  if (!ctx.audioWorklet) return false;
  if (!workletReady.has(ctx)) {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    workletReady.set(ctx, ctx.audioWorklet.addModule(url).then(() => true, () => false).finally(() => URL.revokeObjectURL(url)));
  }
  return workletReady.get(ctx);
}

// A stereo impulse: noise that dies away, a little darker as it goes.
function impulse(ctx, seconds) {
  const sr = ctx.sampleRate;
  const len = Math.max(1, Math.round(seconds * sr));
  const buf = ctx.createBuffer(2, len, sr);
  let seed = 1234;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      seed = (seed * 16807) % 2147483647;
      const w = seed / 2147483647 * 2 - 1;
      const t = i / len;
      const k = 0.35 + 0.6 * t;             // darker tail
      lp = lp + (w - lp) * (1 - k);
      d[i] = lp * Math.pow(1 - t, 2.4) * (i < sr * 0.012 ? i / (sr * 0.012) : 1);
    }
  }
  return buf;
}

/* buildChain(ctx, input, output, fx) wires input -> Colour -> Era -> (dry + Space) -> output
   and returns { set(fx), dispose(), ready } . Works on AudioContext and
   OfflineAudioContext alike; without AudioWorklet the Era keeps only its filter. */
export function buildChain(ctx, input, output) {
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = Math.min(20000, ctx.sampleRate / 2 - 100);
  lp.Q.value = 0.9;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 10;
  hp.Q.value = 0.8;
  const eraLp = ctx.createBiquadFilter();
  eraLp.type = 'lowpass';
  eraLp.frequency.value = Math.min(20000, ctx.sampleRate / 2 - 100);
  eraLp.Q.value = 0.5;
  const eraHp = ctx.createBiquadFilter();
  eraHp.type = 'highpass';
  eraHp.frequency.value = 10;
  const pre = ctx.createGain();
  const post = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  wet.gain.value = 0;
  let conv = null;
  let era = null;
  let cur = cleanFx(null);

  input.connect(lp);
  lp.connect(hp);
  hp.connect(pre);
  // pre -> [era worklet] -> eraLp -> eraHp -> post
  pre.connect(eraLp);
  eraLp.connect(eraHp);
  eraHp.connect(post);
  post.connect(dry);
  dry.connect(output);
  wet.connect(output);

  const ready = ensureWorklet(ctx).then((ok) => {
    if (!ok) return;
    try {
      era = new AudioWorkletNode(ctx, 'samppl-era', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
      pre.disconnect();
      pre.connect(era);
      era.connect(eraLp);
      apply(cur);
    } catch (e) { era = null; }
  });

  function colour(c) {
    const nyq = Math.min(20000, ctx.sampleRate / 2 - 100);
    if (c < 0) {
      const k = -c / 100;                                   // 0..1
      lp.frequency.value = Math.max(220, nyq * Math.pow(220 / nyq, k));
      hp.frequency.value = 10;
    } else if (c > 0) {
      const k = c / 100;
      hp.frequency.value = 20 * Math.pow(2600 / 20, k);
      lp.frequency.value = nyq;
    } else {
      lp.frequency.value = nyq;
      hp.frequency.value = 10;
    }
  }

  function apply(fx) {
    cur = cleanFx(fx);
    colour(cur.c);
    const e = ERAS[cur.e] || ERAS[''];
    const nyq = Math.min(20000, ctx.sampleRate / 2 - 100);
    eraLp.frequency.value = e.lp ? Math.min(nyq, e.lp) : nyq;
    eraHp.frequency.value = e.hp || 10;
    if (era) {
      era.parameters.get('bits').value = e.bits || 0;
      era.parameters.get('rate').value = e.rate || 0;
      era.parameters.get('dust').value = e.dust || 0;
    }
    // A touch quieter when crushed, so switching Era doesn't jump in level.
    post.gain.value = e.bits ? 0.9 : 1;
    if (cur.s > 0 && !conv) {
      conv = ctx.createConvolver();
      conv.buffer = impulse(ctx, 2.6);
      post.connect(conv);
      conv.connect(wet);
    }
    wet.gain.value = cur.s ? Math.pow(cur.s / 100, 1.3) * 0.75 : 0;
    dry.gain.value = 1 - (cur.s / 100) * 0.25;
  }
  apply(cur);

  return {
    ready,
    set: apply,
    get: () => cur,
    dispose() {
      [input, lp, hp, pre, era, eraLp, eraHp, post, dry, wet, conv].forEach((n) => { try { n && n !== input && n.disconnect(); } catch (e) { /* ignore */ } });
      try { input.disconnect(lp); } catch (e) { /* ignore */ }
    }
  };
}

// "c-40.esp.s30" style code for share links and saves; '' when flat.
export function fxCode(fx) {
  const f = cleanFx(fx);
  if (!f.c && !f.e && !f.s) return '';
  return 'c' + f.c + '.e' + (f.e || '-') + '.s' + f.s;
}
export function parseFxCode(code) {
  const m = /^c(-?\d{1,3})\.e([a-z-]{1,5})\.s(\d{1,3})$/.exec(String(code || ''));
  if (!m) return null;
  return cleanFx({ c: Number(m[1]), e: m[2] === '-' ? '' : m[2], s: Number(m[3]) });
}

/* ---------- Stretch: slower, same pitch (WSOLA) ----------
   Overlap-adds Hann-windowed frames read from the input at 1/factor of the
   output hop, each one nudged (±search) to the spot that best continues the
   last frame, so the waveform lines up and the pitch stays put. Mono in,
   mono out. factor 2 = twice as long. */
export function stretchMono(input, sr, factor) {
  const f = Math.max(0.25, Math.min(16, factor || 1));
  const N = sr >= 32000 ? 2048 : 1024;          // ~46 ms frames
  const Hs = N >> 1;                             // output hop
  const Ha = Hs / f;                             // input hop
  const S = N >> 2;                              // search ± samples
  const outLen = Math.floor(input.length * f);
  const out = new Float32Array(outLen + N);
  const norm = new Float32Array(outLen + N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const at = (p) => (p >= 0 && p < input.length ? input[p] : 0);
  let prev = 0;                                  // where the last frame was read
  for (let m = 0, op = 0; op < outLen; m++, op += Hs) {
    const ideal = Math.round(m * Ha);
    let best = ideal;
    if (m > 0) {
      // The natural continuation of the previous frame, Hs samples on.
      const nat = prev + Hs;
      let bestC = -Infinity;
      for (let d = -S; d <= S; d += 2) {
        const cand = ideal + d;
        if (cand < 0) continue;
        let c = 0;
        for (let k = 0; k < Hs; k += 4) c += at(nat + k) * at(cand + k);
        if (c > bestC) { bestC = c; best = cand; }
      }
    }
    for (let k = 0; k < N; k++) {
      out[op + k] += at(best + k) * win[k];
      norm[op + k] += win[k];
    }
    prev = best;
  }
  const res = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) res[i] = norm[i] > 1e-3 ? out[i] / norm[i] : 0;
  return res;
}
