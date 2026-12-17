// Song tools for samppl's lanes (lazy-loaded by the studio runtime): Make it a song, the
// offline render behind Print and Trackouts, and the WAV and ZIP writers.
// Only sounds that live in the page are ever rendered: your recordings,
// uploads, the starter kit and the synthesised drums. Songs from YouTube and
// SoundCloud never reach this file.

/* ---------- Make it a song ----------
   The form most rap and pop beats are taught in: intro 4 bars with the drums
   out, hook 8, verse 16, hook 8, verse 16, hook 8, outro 4. The fullest
   section is the hook, the next fullest the verse; a third section, if you
   kept one, becomes the second verse so the song moves. Every part before a
   hook drops its drums on its last bar, so the hook lands harder.

   secs: [{ hits, lanes, drums }] per section; loopBars: bars in one loop.
   Returns { song: [{ s, n, x }], intro, verse, hook } where s is a section
   index or 'intro' (intro === -1: the app makes one from the verse). */
export function planSong(secs, loopBars) {
  const score = (s) => s.hits + s.lanes * 8 + (s.drums ? 6 : 0);
  const order = secs.map((s, k) => k).sort((a, b) => score(secs[b]) - score(secs[a]) || a - b);
  const hook = order[0];
  const verse = order[1];
  const third = order.slice(2).find((k) => secs[k].hits > 0);
  // A lighter section with no drums opens the song; else the app makes one.
  const intro = secs.findIndex((s, k) => k !== hook && !s.drums && s.hits > 0);
  const loops = (bars) => Math.max(1, Math.min(16, Math.round(bars / Math.max(0.25, loopBars))));
  const ref = intro === -1 ? 'intro' : intro;
  const song = [
    { s: ref, n: loops(4), x: 1 },
    { s: hook, n: loops(8) },
    { s: verse, n: loops(16), x: 1 },
    { s: hook, n: loops(8) },
    { s: third === undefined ? verse : third, n: loops(16), x: 1 },
    { s: hook, n: loops(8) },
    { s: ref, n: loops(4) }
  ];
  return { song, intro, verse, hook };
}

/* ---------- offline render ----------
   o = {
     len        seconds to render
     sr         sample rate
     hits       [{ i, l, at, d }]  key, lane, start s, length s (sorted by at)
     spec       { [i]: { playBuf, playOff, rate, trim, cap, ring } }  per key, as the studio runtime plays it
     drums      [{ at, step, pid }] 1/16 steps of the drum loop
     groove     the groove module (createDrums) or null
     drumVol, sixteenth, swing (share of a step, or undefined for the groove's own)
     only       null = everything · a lane number · 'drums'
     limit      true: the app's gentle limiter on the mix
   } -> AudioBuffer (stereo) */
export async function renderTimeline(o) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OAC) throw new Error('no offline audio');
  const frames = Math.max(1, Math.ceil(o.len * o.sr));
  const ctx = new OAC(2, frames, o.sr);
  const out = ctx.createGain();
  out.gain.value = 0.92;
  if (o.limit) {
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -4;
    comp.knee.value = 4;
    comp.ratio.value = 10;
    comp.attack.value = 0.002;
    comp.release.value = 0.1;
    out.connect(comp);
    comp.connect(ctx.destination);
  } else {
    out.connect(ctx.destination);
  }

  // Keys go through Colour / Era / Space when the build has them (o.fx with
  // o.fxBuild from mods/fx.js); drums go straight to the mix, as live.
  const keysBus = ctx.createGain();
  if (o.fx && o.fxBuild) {
    const chain = o.fxBuild(ctx, keysBus, out);
    chain.set(o.fx);
    await chain.ready;
  } else {
    keysBus.connect(out);
  }

  const mixer = o.createMixer?.(ctx, keysBus, out, false);
  mixer?.update(o.mix || {}, o.bpm);
  // Nodes are made just ahead of when they play, a second at a time: a song's
  // worth made up front would all be processed for the whole render.
  const jobs = [];
  if (o.only !== 'drums') {
    // When each sound stops: its own length, its trim or slice, or the next hit
    // of the same key (unless the key rings), the same rules as live.
    const hits = o.hits.filter((h) => o.spec[h.i] && (o.only === null || o.only === undefined || h.l === o.only));
    const nextSame = new Map();
    const ends = new Array(hits.length);
    for (let k = hits.length - 1; k >= 0; k--) {
      const h = hits[k];
      const s = o.spec[h.i];
      let end = h.at + h.d;
      if (s.cap) end = Math.min(end, h.at + s.cap / s.rate);
      if (s.trim) end = Math.min(end, h.at + s.trim / s.rate);
      const voice = (h.l || 1) + ':' + h.i;
      const nx = nextSame.get(voice);
      let quick = false;
      if (nx !== undefined && !s.ring && nx < end) { end = nx; quick = true; }
      ends[k] = { end, quick };
      nextSame.set(voice, h.at);
    }
    hits.forEach((h, k) => {
      if (h.at >= o.len) return;
      jobs.push({ at: h.at, run: () => playHit(h, k) });
    });
    const playHit = (h, k) => {
      const s = o.spec[h.i];
      const src = ctx.createBufferSource();
      src.buffer = s.playBuf;
      if (s.rate !== 1) src.playbackRate.value = s.rate;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, h.at);
      g.gain.linearRampToValueAtTime(h.velocity ?? 1, h.at + 0.0025);
      const { end, quick } = ends[k];
      const fade = quick ? 0.006 : 0.014;
      const stopAt = Math.max(h.at + 0.003, end);
      g.gain.setTargetAtTime(0, stopAt, fade / 3);
      src.connect(g);
      g.connect(mixer ? mixer.channel(String(h.l || 1)) : keysBus);
      src.start(h.at, s.playOff);
      src.stop(stopAt + fade * 2.5);
      src.onended = () => { src.disconnect(); g.disconnect(); };
    };
  }

  const lane = typeof o.only === 'number';
  if (!lane && o.groove && o.drums && o.drums.length) {
    const eng = o.groove.createDrums(ctx, mixer ? mixer.channel('drums') : out);
    eng.setVolume(o.drumVol == null ? 0.8 : o.drumVol);
    o.drums.forEach((d) => {
      if (d.at < o.len) jobs.push({ at: d.at, run: () => eng.schedule(d.pid, d.step, d.at, o.sixteenth, o.swing) });
    });
  }
  jobs.sort((a, b) => a.at - b.at);
  const CHUNK = 1;
  let next = 0;
  const upTo = (t) => { while (next < jobs.length && jobs[next].at < t) jobs[next++].run(); };
  upTo(CHUNK * 2);
  // At each second, make what plays in the second after next.
  for (let k = 1; (k + 1) * CHUNK < o.len; k++) {
    ctx.suspend(k * CHUNK).then(() => { upTo((k + 2) * CHUNK); ctx.resume(); });
  }
  return ctx.startRendering();
}

/* ---------- WAV ----------
   16-bit stereo PCM with a LIST/INFO chunk (title, "samppl", tempo) that
   most music apps show. Returns a Uint8Array. */
export function encodeWav(buffer, info = {}) {
  // info: { title, bpm, bits (16 | 24), root (MIDI note), oneShot, beats,
  //         loop: [startFrame, endFrame], key, artist, comment, date }
  // Writes fmt, smpl (root note and loop, for samplers), acid (tempo, beats,
  // one-shot or loop, for DAWs that read it), LIST/INFO and data.
  const chs = Math.min(2, buffer.numberOfChannels);
  const sr = buffer.sampleRate;
  const n = buffer.length;
  const bits = info.bits === 24 ? 24 : 16;
  const bps = bits / 8;
  const data = [];
  for (let c = 0; c < chs; c++) data.push(buffer.getChannelData(c));
  const pcmBytes = n * chs * bps;
  const enc = new TextEncoder();
  const infoItems = [];
  const add = (id, text) => {
    if (!text) return;
    let b = enc.encode(String(text).slice(0, 400));
    const size = b.length + 1;               // NUL-terminated
    infoItems.push({ id, b, size, pad: size % 2 });
  };
  add('INAM', info.title);
  add('IART', info.artist);
  add('ISFT', 'samppl');
  add('ICRD', info.date);
  add('IKEY', info.key ? 'key ' + info.key : '');
  add('ICMT', [info.bpm ? 'Tempo ' + Math.round(info.bpm * 10) / 10 + ' bpm' : '', info.key ? 'Key ' + info.key : '', info.comment || ''].filter(Boolean).join(' · '));
  const infoBody = infoItems.reduce((s, it) => s + 8 + it.size + it.pad, 4);
  const listBytes = infoItems.length ? 8 + infoBody : 0;
  const hasRoot = Number.isInteger(info.root) && info.root >= 0 && info.root <= 127;
  const loops = Array.isArray(info.loop) && info.loop[1] > info.loop[0] ? 1 : 0;
  const smplBytes = hasRoot || loops ? 8 + 36 + 24 * loops : 0;
  const acidBytes = info.bpm || info.oneShot ? 8 + 24 : 0;
  const total = 12 + 24 + smplBytes + acidBytes + listBytes + 8 + pcmBytes;
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  let o = 0;
  const str = (s) => { for (let i = 0; i < s.length; i++) out[o++] = s.charCodeAt(i); };
  const u32 = (x) => { v.setUint32(o, x >>> 0, true); o += 4; };
  const u16 = (x) => { v.setUint16(o, x, true); o += 2; };
  const f32 = (x) => { v.setFloat32(o, x, true); o += 4; };
  str('RIFF'); u32(total - 8); str('WAVE');
  str('fmt '); u32(16); u16(1); u16(chs); u32(sr); u32(sr * chs * bps); u16(chs * bps); u16(bits);
  if (smplBytes) {
    str('smpl'); u32(36 + 24 * loops);
    u32(0); u32(0); u32(Math.round(1e9 / sr));
    u32(hasRoot ? info.root : 60); u32(0); u32(0); u32(0);
    u32(loops); u32(0);
    if (loops) { u32(0); u32(0); u32(info.loop[0]); u32(info.loop[1] - 1); u32(0); u32(0); }
  }
  if (acidBytes) {
    // ACID: flags (1 one-shot, 2 root set, 4 stretch), root, 2 unused, beats, 4/4, tempo.
    str('acid'); u32(24);
    u32((info.oneShot ? 1 : 4) | (hasRoot ? 2 : 0));
    u16(hasRoot ? info.root : 60); u16(0x8000); f32(0);
    u32(info.oneShot ? 0 : Math.max(0, Math.round(info.beats || 0)));
    u16(4); u16(4);
    f32(info.bpm ? Number(info.bpm) : 0);
  }
  if (listBytes) {
    str('LIST'); u32(infoBody); str('INFO');
    infoItems.forEach((it) => {
      str(it.id); u32(it.size);
      out.set(it.b, o); o += it.b.length;
      out[o++] = 0;
      if (it.pad) out[o++] = 0;
    });
  }
  str('data'); u32(pcmBytes);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < chs; c++) {
      let s = data[c][i];
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      if (bits === 24) {
        const x = Math.round(s < 0 ? s * 0x800000 : s * 0x7FFFFF);
        out[o++] = x & 0xFF; out[o++] = (x >> 8) & 0xFF; out[o++] = (x >> 16) & 0xFF;
      } else {
        v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
        o += 2;
      }
    }
  }
  return out;
}

/* ---------- ZIP (stored, no compression: WAVs barely compress) ----------
   files: [{ name, data: Uint8Array }] -> Blob. Names are UTF-8. */
let CRC_TABLE = null;
function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export function zipStore(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  files.forEach((f) => {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const size = f.data.length;
    const head = new Uint8Array(30 + name.length);
    const h = new DataView(head.buffer);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true);           // UTF-8 names
    h.setUint16(8, 0, true);                // stored
    h.setUint16(10, dosTime, true);
    h.setUint16(12, dosDate, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, size, true);
    h.setUint32(22, size, true);
    h.setUint16(26, name.length, true);
    h.setUint16(28, 0, true);
    head.set(name, 30);
    parts.push(head, f.data);
    const cen = new Uint8Array(46 + name.length);
    const c = new DataView(cen.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true);
    c.setUint16(12, dosTime, true);
    c.setUint16(14, dosDate, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, size, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    cen.set(name, 46);
    central.push(cen);
    offset += head.length + size;
  });
  const cenSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, cenSize, true);
  e.setUint32(16, offset, true);
  return new Blob(parts.concat(central, [end]), { type: 'application/zip' });
}
