export function wavePeaks(buffer: AudioBuffer, count: number) {
  let out = new Float32Array(count);
  let chans = [];
  for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) chans.push(buffer.getChannelData(c));
  let len = chans[0].length;
  let step = len / count;
  for (let i = 0; i < count; i++) {
    let a = Math.floor(i * step);
    let b = Math.min(len, Math.floor((i + 1) * step));
    let stride = Math.max(1, Math.floor((b - a) / 160));
    let m = 0;
    for (let c = 0; c < chans.length; c++) {
      let d = chans[c];
      for (let s = a; s < b; s += stride) { let x = d[s] < 0 ? -d[s] : d[s]; if (x > m) m = x; }
    }
    out[i] = m;
  }
  let top = 0;
  for (let i = 0; i < count; i++) if (out[i] > top) top = out[i];
  if (top > 0) for (let i = 0; i < count; i++) out[i] = Math.pow(out[i] / top, 0.8);
  return out;
}

// Mono, roughly 22 kHz copy for analysis (half the memory of a full copy).
export function auMonoForAnalysis(buffer: AudioBuffer) {
  let factor = Math.max(1, Math.round(buffer.sampleRate / 22050));
  let len = Math.floor(buffer.length / factor);
  let mono = new Float32Array(len);
  let chs = buffer.numberOfChannels;
  let scale = 1 / (chs * factor);
  for (let c = 0; c < chs; c++) {
    let d = buffer.getChannelData(c);
    for (let i = 0, k = 0; i < len; i++) {
      let s2 = 0;
      for (let j = 0; j < factor; j++) s2 += d[k++];
      mono[i] += s2 * scale;
    }
  }
  return { pcm: mono, sr: buffer.sampleRate / factor };
}

export function decodeAudio(ctx: BaseAudioContext, bytes: ArrayBuffer) {
  return new Promise<AudioBuffer>(function (resolve, reject) {
    let done = false;
    let p;
    try {
      p = ctx.decodeAudioData(bytes, function (b) { if (!done) { done = true; resolve(b); } },
        function (e) { if (!done) { done = true; reject(e || new Error('decode')); } });
    } catch (err) { reject(err); return; }
    if (p && p.then) p.then(function (b) { if (!done) { done = true; resolve(b); } }, function (e) { if (!done) { done = true; reject(e); } });
  });
}

export function encodeWav(samples: Float32Array, sr: number) {
  let buf = new ArrayBuffer(44 + samples.length * 2);
  let v = new DataView(buf);
  let w = function (o: number, s: string) { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0, o = 44; i < samples.length; i++, o += 2) {
    let s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

// Mono, resampled region of the current sound.
export function auRegion(b: AudioBuffer, start: number, len: number, sr: number) {
  let srcSr = b.sampleRate;
  let out = new Float32Array(Math.max(0, Math.floor(len * sr)));
  let chs = [];
  for (let c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c));
  let ratio = srcSr / sr;
  let base = start * srcSr;
  let last = b.length - 1;
  for (let i = 0; i < out.length; i++) {
    let pos = base + i * ratio;
    let i0 = Math.floor(pos);
    if (i0 >= last) break;
    let fr = pos - i0;
    let s = 0;
    for (let c = 0; c < chs.length; c++) s += chs[c][i0] + (chs[c][i0 + 1] - chs[c][i0]) * fr;
    out[i] = s / chs.length;
  }
  return out;
}
