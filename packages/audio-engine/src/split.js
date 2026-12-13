// samppl Split (lazy-loaded): pulls an uploaded sound apart into its hits
// (drums, clicks, plucks) and its tones (chords, voice, bass) with
// harmonic/percussive separation: an STFT, a median across time (smooth
// tones) and across frequency (short hits), soft masks, and back again.
// Classic DSP, no model, all in a worker so the page keeps playing.
// Uploads only: songs from YouTube and SoundCloud never reach this.

const WORKER = `
self.onmessage = function (e) {
  const x = e.data.x, sr = e.data.sr;
  const N = 2048, H = 512, B = N / 2 + 1;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const frames = Math.max(1, Math.ceil((x.length + N) / H));
  const re = new Float32Array(frames * B), im = new Float32Array(frames * B), mag = new Float32Array(frames * B);
  const fr = new Float64Array(N), fi = new Float64Array(N);
  function fft(r, m, inv) {
    const n = r.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = r[i]; r[i] = r[j]; r[j] = t; t = m[i]; m[i] = m[j]; m[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (inv ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const xr = r[b] * cr - m[b] * ci, xi = r[b] * ci + m[b] * cr;
          r[b] = r[a] - xr; m[b] = m[a] - xi; r[a] += xr; m[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }
  const at = (p) => (p >= 0 && p < x.length ? x[p] : 0);
  for (let f = 0; f < frames; f++) {
    const s = f * H - N / 2;
    for (let i = 0; i < N; i++) { fr[i] = at(s + i) * win[i]; fi[i] = 0; }
    fft(fr, fi, false);
    for (let k = 0; k < B; k++) {
      const o = f * B + k;
      re[o] = fr[k]; im[o] = fi[k];
      mag[o] = Math.sqrt(fr[k] * fr[k] + fi[k] * fi[k]);
    }
    if ((f & 255) === 0) self.postMessage({ p: 0.4 * f / frames });
  }
  // Medians: 17 frames across time (tones), 17 bins across frequency (hits).
  const L = 8, tmp = new Float32Array(2 * L + 1);
  function median(n) {
    for (let i = 1; i < n; i++) { const v = tmp[i]; let j = i - 1; while (j >= 0 && tmp[j] > v) { tmp[j + 1] = tmp[j]; j--; } tmp[j + 1] = v; }
    return tmp[n >> 1];
  }
  const hm = new Float32Array(frames * B);
  for (let f = 0; f < frames; f++) {
    for (let k = 0; k < B; k++) {
      let n = 0;
      for (let d = -L; d <= L; d++) { const g = f + d; if (g >= 0 && g < frames) tmp[n++] = mag[g * B + k]; }
      const h = median(n);
      n = 0;
      for (let d = -L; d <= L; d++) { const q = k + d; if (q >= 0 && q < B) tmp[n++] = mag[f * B + q]; }
      const p = median(n);
      const h2 = h * h, p2 = p * p;
      hm[f * B + k] = h2 + p2 > 1e-12 ? h2 / (h2 + p2) : 0.5;   // Wiener-style soft mask
    }
    if ((f & 127) === 0) self.postMessage({ p: 0.4 + 0.4 * f / frames });
  }
  // Back to sound, once per part.
  const outH = new Float32Array(x.length), outP = new Float32Array(x.length), norm = new Float32Array(x.length);
  for (let f = 0; f < frames; f++) {
    const s = f * H - N / 2;
    for (let part = 0; part < 2; part++) {
      for (let k = 0; k < B; k++) {
        const o = f * B + k, g = part ? 1 - hm[o] : hm[o];
        fr[k] = re[o] * g; fi[k] = im[o] * g;
        if (k > 0 && k < N / 2) { fr[N - k] = fr[k]; fi[N - k] = -fi[k]; }
      }
      fft(fr, fi, true);
      const dst = part ? outP : outH;
      for (let i = 0; i < N; i++) { const p = s + i; if (p >= 0 && p < x.length) dst[p] += fr[i] / N * win[i]; }
    }
    for (let i = 0; i < N; i++) { const p = s + i; if (p >= 0 && p < x.length) norm[p] += win[i] * win[i]; }
    if ((f & 255) === 0) self.postMessage({ p: 0.8 + 0.2 * f / frames });
  }
  for (let i = 0; i < x.length; i++) { const n = norm[i] > 1e-6 ? norm[i] : 1; outH[i] /= n; outP[i] /= n; }
  self.postMessage({ tones: outH, hits: outP }, [outH.buffer, outP.buffer]);
};
`;

// buffer: AudioBuffer -> Promise<{ tones: Float32Array, hits: Float32Array, sr }> (mono)
export function splitSound(buffer, onProgress) {
  const sr = buffer.sampleRate;
  const n = buffer.length;
  const x = new Float32Array(n);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) x[i] += d[i] / buffer.numberOfChannels;
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = (e) => {
      if (e.data.p !== undefined) { if (onProgress) onProgress(e.data.p); return; }
      w.terminate();
      URL.revokeObjectURL(url);
      resolve({ tones: e.data.tones, hits: e.data.hits, sr });
    };
    w.onerror = (err) => { w.terminate(); URL.revokeObjectURL(url); reject(err); };
    w.postMessage({ x, sr }, [x.buffer]);
  });
}
