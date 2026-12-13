import { wavePeaks, auMonoForAnalysis } from './pcm'

/* ---------- analysis (runs in a worker) ---------- */

// Self-contained so it can run inside a Worker (or inline as a fallback).
function auAnalyzeCore(pcm, sr) {
  // 1. Mono ~22 kHz copy.
  let factor = Math.max(1, Math.round(sr / 22050));
  let n = Math.floor(pcm.length / factor);
  let x = new Float32Array(n);
  for (let i = 0, k = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < factor; j++) s += pcm[k++];
    x[i] = s / factor;
  }
  let fs = sr / factor;
  let N = 1024;
  let hop = 512;
  let hopS = hop / fs;
  let frames = Math.max(0, Math.floor((n - N) / hop) + 1);
  // FFT tables.
  let win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  let rev = new Uint16Array(N);
  for (let i = 0, bits = Math.log2(N); i < N; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  let cosT = new Float32Array(N / 2);
  let sinT = new Float32Array(N / 2);
  for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos(2 * Math.PI * i / N); sinT[i] = -Math.sin(2 * Math.PI * i / N); }
  let re = new Float32Array(N);
  let im = new Float32Array(N);
  let half = N / 2;
  let prev = new Float32Array(half);
  let flux = new Float32Array(frames);
  let rms = new Float32Array(frames);
  let lowE = new Float32Array(frames);
  let midE = new Float32Array(frames);
  let highE = new Float32Array(frames);
  let cent = new Float32Array(frames);
  let binHz = fs / N;
  let lowBin = Math.max(1, Math.round(160 / binHz));
  let highBin = Math.round(3000 / binHz);
  for (let f = 0; f < frames; f++) {
    let o = f * hop;
    let e = 0;
    for (let i = 0; i < N; i++) {
      let s = x[o + i];
      e += s * s;
      re[rev[i]] = s * win[i];
      im[rev[i]] = 0;
    }
    rms[f] = Math.sqrt(e / N);
    for (let size = 2; size <= N; size <<= 1) {
      let hs = size >> 1;
      let step = N / size;
      for (let st = 0; st < N; st += size) {
        for (let j = 0, t = 0; j < hs; j++, t += step) {
          let a = st + j;
          let b = a + hs;
          let tr = re[b] * cosT[t] - im[b] * sinT[t];
          let ti = re[b] * sinT[t] + im[b] * cosT[t];
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
    let fl = 0, lo = 0, mi = 0, hi = 0, cw = 0, ct = 0;
    for (let k = 1; k < half; k++) {
      let p = re[k] * re[k] + im[k] * im[k];
      let m = Math.log(1 + 60 * Math.sqrt(p));
      let d = m - prev[k];
      if (d > 0) fl += d;
      prev[k] = m;
      if (k < lowBin) lo += p; else if (k < highBin) mi += p; else hi += p;
      cw += k * p; ct += p;
    }
    flux[f] = fl;
    lowE[f] = lo; midE[f] = mi; highE[f] = hi;
    cent[f] = ct > 0 ? (cw / ct) * binHz : 0;
  }
  // 2. Onset envelope: flux above its local average.
  let env = new Float32Array(frames);
  let w = Math.max(3, Math.round(0.4 / hopS));
  let acc = 0;
  for (let f = 0; f < frames; f++) {
    acc += flux[f];
    if (f - 2 * w >= 0) acc -= flux[f - 2 * w];
    let mean = acc / Math.min(f + 1, 2 * w);
    let c = f - w;
    if (c >= 0) env[c] = Math.max(0, flux[c] - mean);
  }
  let envMax = 0;
  for (let f = 0; f < frames; f++) if (env[f] > envMax) envMax = env[f];
  let rmsSorted = Array.prototype.slice.call(rms).sort(function (a, b) { return a - b; });
  let p90 = rmsSorted[Math.floor(rmsSorted.length * 0.9)] || 1e-6;
  // 3. Tempo from the onset envelope's autocorrelation (70-180 BPM).
  let bpm = 0;
  if (frames > 64) {
    let bestLag = 0, best = 0;
    let minLag = Math.round(60 / 180 / hopS), maxLag = Math.round(60 / 70 / hopS);
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0;
      for (let f = 0; f + lag < frames; f++) s += env[f] * env[f + lag];
      let b = 60 / (lag * hopS);
      s *= Math.exp(-0.5 * Math.pow(Math.log2(b / 115) / 0.9, 2));
      if (s > best) { best = s; bestLag = lag; }
    }
    if (bestLag) {
      // Parabolic peak refinement between whole-frame lags (sharper tempo).
      let ac = function (lag) { let q = 0; for (let f = 0; f + lag < frames; f++) q += env[f] * env[f + lag]; return q; };
      let y0 = ac(bestLag - 1), y1 = ac(bestLag), y2 = ac(bestLag + 1);
      let den = y0 - 2 * y1 + y2;
      let shift = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0;
      bpm = Math.round(60 / ((bestLag + shift) * hopS));
    }
  }
  // Beat grid (phase) and which beat of four is the downbeat (most kick).
  let grid = null;
  if (bpm) {
    let P = 60 / bpm / hopS;
    let bestPh = 0, bestSum = -1;
    for (let ph = 0; ph < P; ph += 0.5) {
      let sum = 0;
      for (let q = ph; q < frames; q += P) sum += env[Math.round(q)] || 0;
      if (sum > bestSum) { bestSum = sum; bestPh = ph; }
    }
    let lowAcc = [0, 0, 0, 0];
    let bi = 0;
    for (let q = bestPh; q < frames; q += P, bi++) {
      let fr = Math.round(q);
      // Beat 1 usually brings the bass / chord change with the kick;
      // snares (noisy, bright) sit on 2 and 4.
      let fr2 = Math.min(frames - 1, fr + Math.round(0.3 / hopS));
      // Rise of the low + middle bands only (kick, bass, chords); bright
      // snare noise is ignored. Extra credit if it keeps ringing.
      let lmNow = Math.sqrt(lowE[fr] + midE[fr]);
      let lmBefore = Math.sqrt(lowE[Math.max(0, fr - 2)] + midE[Math.max(0, fr - 2)]);
      let rise = Math.max(0, lmNow - lmBefore);
      let ring = Math.min(1, Math.sqrt(lowE[fr2] + midE[fr2]) / (lmNow + 1e-9));
      lowAcc[bi % 4] += rise * (1 + 2 * ring);
    }
    grid = { t0: bestPh * hopS, period: 60 / bpm, down: lowAcc.indexOf(Math.max.apply(null, lowAcc)) };
  }
  // Section loudness (3 s average) so hits in quieter, more exposed parts
  // (where a single sound is clean) get a little credit.
  let secW = Math.max(4, Math.round(1.5 / hopS));
  let secRms = new Float32Array(frames);
  let accR = 0;
  for (let q = 0; q < frames + secW; q++) {
    if (q < frames) accR += rms[q];
    if (q - 2 * secW >= 0 && q - 2 * secW < frames) accR -= rms[q - 2 * secW];
    let c2 = q - secW;
    if (c2 >= 0 && c2 < frames) secRms[c2] = accR / Math.min(2 * secW, q + 1);
  }
  let medR = rmsSorted[Math.floor(rmsSorted.length * 0.5)] || 1e-6;
  // 4. Peak-pick onsets and describe each one.
  let cands = [];
  let near = Math.max(1, Math.round(0.06 / hopS));
  let lw = Math.max(4, Math.round(0.75 / hopS));
  let after = Math.max(2, Math.round(0.25 / hopS));
  let tail = Math.max(after + 2, Math.round(0.6 / hopS));
  for (let f = 1; f < frames - 1; f++) {
    let v = env[f];
    if (v <= 0 || v < envMax * 0.04) continue;
    let isPeak = true;
    for (let j = Math.max(0, f - near); j <= Math.min(frames - 1, f + near); j++) {
      if (env[j] > v) { isPeak = false; break; }
    }
    if (!isPeak) continue;
    let s = 0, cnt = 0;
    for (let j = Math.max(0, f - lw); j <= Math.min(frames - 1, f + lw); j++) { s += env[j]; cnt++; }
    if (v < (s / cnt) * 1.35) continue;
    // Exact start: the 2 ms block where the energy jumps the most compared
    // with just before it. Works for ringing/melodic sounds too, where the
    // previous note never goes quiet.
    let blk = Math.max(16, Math.round(fs * 0.002));
    let start = Math.max(0, (f - 1) * hop - blk * 4);
    let stop = Math.min(n - blk, (f + 1) * hop + N / 2);
    let es = [];
    let eMax = 0;
    for (let p = start; p < stop; p += blk) {
      let e2 = 1e-10;
      for (let q = p; q < p + blk; q++) e2 += x[q] * x[q];
      es.push(e2);
      if (e2 > eMax) eMax = e2;
    }
    let bestJ = 0, bestRise = -Infinity;
    for (let j = 3; j < es.length; j++) {
      if (es[j] < eMax * 0.05) continue;
      let base = Math.min(es[j - 1], es[j - 2], es[j - 3]);
      let rise = Math.log(es[j] / base);
      if (rise > bestRise) { bestRise = rise; bestJ = j; }
    }
    let at = start + bestJ * blk;
    let t = Math.max(0, at / fs - 0.003);
    let l1 = 0, l2 = 0, lo = 0, mi = 0, hi = 0, cc = 0, k1 = 0, k2 = 0;
    for (let j = f; j < Math.min(frames, f + tail); j++) {
      if (j < f + after) { l1 += rms[j]; k1++; lo += lowE[j]; mi += midE[j]; hi += highE[j]; cc += cent[j]; }
      else { l2 += rms[j]; k2++; }
    }
    l1 = k1 ? l1 / k1 : 0;
    l2 = k2 ? l2 / k2 : 0;
    let tot = lo + mi + hi || 1;
    let loud = Math.min(1.5, l1 / p90);
    let sus = l1 > 0 ? Math.min(1.2, l2 / l1) : 0;
    let strength = envMax > 0 ? v / envMax : 0;
    let score = 0.45 * Math.sqrt(strength) + 0.4 * Math.min(1, loud) + 0.15 * Math.min(1, sus);
    if (loud < 0.12) score *= 0.25;                    // near-silence makes a bad key
    // On the beat? On the downbeat (beat 1 of the bar)?
    let onBeat = 0;
    if (grid) {
      let pos = (t - grid.t0) / grid.period;
      let idx = Math.round(pos);
      if (Math.abs(pos - idx) * grid.period < 0.045) onBeat = (((idx - grid.down) % 4) + 4) % 4 === 0 ? 2 : 1;
    }
    let exposed = Math.max(0, Math.min(1, 1.2 - secRms[f] / medR));
    cands.push({
      t: Math.round(t * 1000) / 1000,
      s: Math.round(score * 1000) / 1000,
      b: onBeat,
      x: Math.round(exposed * 100) / 100,
      f: [lo / tot, mi / tot, hi / tot, Math.min(1, (cc / Math.max(1, k1)) / 5000), Math.min(1, sus), Math.min(1, loud)]
    });
  }
  return { cands: cands, bpm: bpm, grid: grid, dur: n / fs };
}

let auWorkerUrl = null;

export function auAnalyze(buffer) {
  // Mono mix on the main thread (fast), the heavy part in a worker.
  let m = auMonoForAnalysis(buffer);
  let finish = function (res) {
    res.peaks = wavePeaks(buffer, 1600);
    res.dur = buffer.duration;
    return res;
  };
  return new Promise(function (resolve) {
    let done = false;
    let inline = function () {
      if (done) return;
      done = true;
      let m2 = m.pcm.byteLength ? m : auMonoForAnalysis(buffer);   // rebuilt if it was handed to the worker
      resolve(finish(auAnalyzeCore(m2.pcm, m2.sr)));
    };
    try {
      if (!auWorkerUrl) {
        let code = 'var core = ' + auAnalyzeCore.toString() + ';\n' +
          'onmessage = function (e) { postMessage(core(e.data.pcm, e.data.sr)); };';
        auWorkerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      }
      let wk = new Worker(auWorkerUrl);
      let timer = setTimeout(function () { try { wk.terminate(); } catch (err) { /* ignore */ } inline(); }, 20000);
      wk.onmessage = function (e) {
        clearTimeout(timer);
        wk.terminate();
        if (done) return;
        done = true;
        resolve(finish(e.data));
      };
      wk.onerror = function () { clearTimeout(timer); try { wk.terminate(); } catch (err) { /* ignore */ } inline(); };
      wk.postMessage({ pcm: m.pcm, sr: m.sr }, [m.pcm.buffer]);
    } catch (err) { inline(); }
  });
}
