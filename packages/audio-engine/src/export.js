// samppl export tools (lazy-loaded by the studio runtime): key detection and the plain-text
// sampler formats a kit ships with. The audio itself is rendered by the studio runtime
// through mods/song.js (renderTimeline, encodeWav, zipStore). Only sounds that
// live in the page are ever exported: your recordings, uploads, the starter
// kit and prints of them. Songs from YouTube and SoundCloud never reach here.

/* ---------- key detection ----------
   A chromagram (energy per pitch class) from FFT frames of a mono 11 kHz copy,
   matched against the Krumhansl–Kessler major and minor key profiles. Good
   enough to name a file ("Am", "F#"); it says null when the sound has no
   clear key (drums, noise, speech). */
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

function corr(a, b) {
  const ma = a.reduce((s, x) => s + x, 0) / 12, mb = b.reduce((s, x) => s + x, 0) / 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

// buffer: AudioBuffer · from, to: seconds (optional) -> { key: 'Am' | 'C' | null, score }
export function detectKey(buffer, from = 0, to = 0) {
  const sr = buffer.sampleRate;
  const step = Math.max(1, Math.round(sr / 11025));
  const fsr = sr / step;
  const a = Math.max(0, Math.floor(from * sr));
  const b = Math.min(buffer.length, to > from ? Math.floor(to * sr) : Math.min(buffer.length, a + Math.floor(120 * sr)));
  const chs = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) chs.push(buffer.getChannelData(c));
  const len = Math.floor((b - a) / step);
  if (len < 4096) return { key: null, score: 0 };
  const x = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let s = 0;
    for (const ch of chs) s += ch[a + i * step];
    x[i] = s / chs.length;
  }
  const N = 4096;
  const hop = 2048;
  const chroma = new Float64Array(12);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  // Which pitch class each FFT bin belongs to (55 Hz .. 2 kHz).
  const pc = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const f = k * fsr / N;
    if (f < 55 || f > 2000) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    const near = Math.round(midi);
    if (Math.abs(midi - near) < 0.35) pc[k] = ((near % 12) + 12) % 12;
  }
  const re = new Float64Array(N), im = new Float64Array(N);
  let frames = 0;
  for (let s = 0; s + N <= len && frames < 400; s += hop) {
    for (let i = 0; i < N; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const frame = new Float64Array(12);
    let tot = 0;
    for (let k = 1; k < N / 2; k++) {
      if (pc[k] < 0) continue;
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      frame[pc[k]] += m;
      tot += m;
    }
    if (tot > 1e-3) { for (let i = 0; i < 12; i++) chroma[i] += frame[i] / tot; frames++; }
  }
  if (frames < 4) return { key: null, score: 0 };
  const c = Array.from(chroma);
  let best = { key: null, score: -1 };
  for (let r = 0; r < 12; r++) {
    const rot = c.slice(r).concat(c.slice(0, r));
    const ma = corr(rot, MAJOR), mi = corr(rot, MINOR);
    if (ma > best.score) best = { key: NAMES[r], score: ma };
    if (mi > best.score) best = { key: NAMES[r] + 'm', score: mi };
  }
  // Flat chroma (drums, noise): no key.
  const mean = c.reduce((s, v) => s + v, 0) / 12;
  const spread = Math.sqrt(c.reduce((s, v) => s + (v - mean) * (v - mean), 0) / 12) / (mean || 1);
  if (best.score < 0.55 || spread < 0.18) return { key: null, score: best.score };
  return best;
}

// The root (0..11) and mode of a key name, and a key's name for a MIDI note.
export function keyRoot(key) {
  const m = /^([A-G]#?)(m?)$/.exec(String(key || ''));
  if (!m) return null;
  return { pc: NAMES.indexOf(m[1]), minor: !!m[2] };
}
export function noteName(midi) { return NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1); }

/* ---------- names ---------- */
// "samppl_<name>_<bpm>bpm_<key>": the filename is the real contract, since
// DAWs read the WAV chunks unevenly.
export function slug(s, max = 32) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '') || 'sound';
}
export function baseName(name, bpm, key) {
  return 'samppl_' + slug(name) + (bpm ? '_' + Math.round(bpm) + 'bpm' : '') + (key ? '_' + key.replace('#', 's') : '');
}

/* ---------- sampler formats ----------
   keys: [{ file, note, label, len }] (file: path inside the kit folder) */
export function sfz(keys, title) {
  const lines = ['// ' + title + ' - made with samppl (samppl.space)', '// One-shots: each key plays its sample once, at its own pitch.', '', '<global>', 'loop_mode=one_shot', 'amp_veltrack=60', ''];
  keys.forEach((k) => {
    lines.push('// key ' + k.label);
    lines.push('<region> key=' + k.note + ' pitch_keycenter=' + k.note + ' sample=' + k.file.replace(/\//g, '\\'));
  });
  return lines.join('\r\n') + '\r\n';
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Decent Sampler: a free player that runs in every DAW (VST3, AU, AAX).
export function dspreset(keys, title) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<DecentSampler minVersion="1.0.0" title="' + xmlEsc(title) + '">',
    '  <ui width="812" height="375">',
    '    <tab name="main">',
    '      <label x="20" y="20" width="772" height="40" text="' + xmlEsc(title) + '" textSize="28" textColor="FFF4F2EE"/>',
    '      <label x="20" y="62" width="772" height="24" text="made with samppl" textSize="16" textColor="FF86847E"/>',
    '      <labeled-knob x="20" y="110" width="90" textSize="14" textColor="FFF4F2EE" trackForegroundColor="FFFF5FA8" label="Volume" type="float" minValue="0" maxValue="1" value="0.8">',
    '        <binding type="amp" level="instrument" position="0" parameter="AMP_VOLUME"/>',
    '      </labeled-knob>',
    '      <labeled-knob x="120" y="110" width="90" textSize="14" textColor="FFF4F2EE" trackForegroundColor="FFFF5FA8" label="Release" type="float" minValue="0.01" maxValue="3" value="0.08">',
    '        <binding type="amp" level="instrument" position="0" parameter="ENV_RELEASE"/>',
    '      </labeled-knob>',
    '    </tab>',
    '  </ui>',
    '  <groups attack="0.001" decay="0" sustain="1" release="0.08">',
    '    <group trigger="attack">'];
  keys.forEach((k) => {
    out.push('      <sample path="' + xmlEsc(k.file) + '" rootNote="' + k.note + '" loNote="' + k.note + '" hiNote="' + k.note + '" loopEnabled="false"/>');
  });
  out.push('    </group>', '  </groups>', '</DecentSampler>', '');
  return out.join('\n');
}

// Bitwig Studio .multisample: a ZIP holding multisample.xml and the samples
// (the app zips it with the same writer as the kit).
export function bitwigXml(keys, title, frames) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<multisample name="' + xmlEsc(title) + '">',
    '  <generator>samppl</generator>',
    '  <category>Kit</category>',
    '  <creator>samppl</creator>',
    '  <description>Made with samppl (samppl.space)</description>',
    '  <keywords><keyword>samppl</keyword></keywords>',
    '  <layer name="Keys">'];
  keys.forEach((k, j) => {
    const file = k.file.split('/').pop();
    out.push('    <sample file="' + xmlEsc(file) + '" gain="0.000" sample-start="0.000" sample-stop="' + (frames[j] || 0) + '.000" tune="0.0">',
      '      <key root="' + k.note + '" track="0.0000" low="' + k.note + '" high="' + k.note + '"/>',
      '      <velocity/>',
      '      <loop mode="off"/>',
      '    </sample>');
  });
  out.push('  </layer>', '</multisample>', '');
  return out.join('\n');
}

// Akai MPC (2.x software, MPC Live / One / X / Key and MPC Beats): a
// keygroup program, one keygroup per key, so every key is its own pad.
// The layout follows a real MPC-saved .xpm (File_Version 2.1). RootNote is
// stored one above the MIDI note, a known quirk of the format. Samples sit
// beside the .xpm, which is where the MPC looks for them.
const MPC_QLINKS = [7, 94, 2147483647, 2147483647, 10, 93, 2147483647, 2147483647, 257, 92, 2147483647, 2147483647, 256, 91, 2147483647, 2147483647];
export function mpcXpm(keys, title) {
  const T = (n) => ' '.repeat(n);
  const tag = (n, name, v) => T(n) + '<' + name + '>' + v + '</' + name + '>';
  const route = (n, r) => [T(n) + '<AudioRoute>', tag(n + 2, 'AudioRoute', r), tag(n + 2, 'AudioRouteSubIndex', 0), tag(n + 2, 'AudioRouteChannelBitmap', 3), tag(n + 2, 'InsertsEnabled', 'True'), T(n) + '</AudioRoute>'];
  const sends = (n) => [1, 2, 3, 4].map((s) => tag(n, 'Send' + s, '0.000000'));
  const pads = [];
  for (let p = 0; p < 128; p++) pads.push(T(12) + '&quot;value' + p + '&quot;: 0' + (p < 127 ? ',' : ''));
  const L = ['<?xml version="1.0" encoding="UTF-8"?>', '', '<MPCVObject>', '  <Version>',
    tag(4, 'File_Version', '2.1'), tag(4, 'Application', 'MPC-V'), tag(4, 'Application_Version', '2.1.0.23'), tag(4, 'Platform', 'Windows'),
    '  </Version>', '  <Program type="Keygroup">', tag(4, 'ProgramName', xmlEsc(String(title).slice(0, 48))),
    '    <ProgramPads>{', T(4) + '&quot;ProgramPads&quot;: {', T(8) + '&quot;Universal&quot;: {', T(12) + '&quot;value0&quot;: true', T(8) + '},',
    T(8) + '&quot;Type&quot;: {', T(12) + '&quot;value0&quot;: 1', T(8) + '},', T(8) + '&quot;universalPad&quot;: 32512,', T(8) + '&quot;pads&quot;: {']
    .concat(pads, [T(8) + '},', T(8) + '&quot;UnusedPads&quot;: {', T(12) + '&quot;value0&quot;: 1', T(8) + '}', T(4) + '}', '}</ProgramPads>'])
    .concat(route(4, 2), sends(4), [tag(4, 'Volume', '0.707946'), tag(4, 'Mute', 'False'), tag(4, 'Solo', 'False'), tag(4, 'Pan', '0.500000'),
      tag(4, 'AutomationFilter', 1), tag(4, 'Pitch', '0.000000'), tag(4, 'TuneCoarse', 0), tag(4, 'TuneFine', 0), tag(4, 'Mono', 'False'),
      tag(4, 'Program_Polyphony', 0), '    <Instruments>']);
  const layer = (num, k) => {
    const name = k ? k.file.split('/').pop() : '';
    return [T(10) + '<Layer number="' + num + '">', tag(12, 'Active', 'True'), tag(12, 'Volume', '1.000000'), tag(12, 'Pan', '0.500000'),
      tag(12, 'Pitch', '0.000000'), tag(12, 'TuneCoarse', 0), tag(12, 'TuneFine', 0), tag(12, 'VelStart', 0), tag(12, 'VelEnd', 127),
      tag(12, 'SampleStart', 0), tag(12, 'SampleEnd', 0), tag(12, 'Loop', 'False'), tag(12, 'LoopStart', 0), tag(12, 'LoopEnd', 0),
      tag(12, 'LoopTune', 0), tag(12, 'Mute', 'False'), tag(12, 'RootNote', k ? k.note + 1 : 0), tag(12, 'KeyTrack', 'False'),
      tag(12, 'SampleName', xmlEsc(name.replace(/\.wav$/i, ''))), tag(12, 'SampleFile', xmlEsc(name)), tag(12, 'SliceIndex', 128),
      tag(12, 'Direction', 0), tag(12, 'Offset', 0), tag(12, 'SliceStart', 0), tag(12, 'SliceEnd', 0), tag(12, 'SliceLoopStart', 0),
      tag(12, 'SliceLoop', 0), T(10) + '</Layer>'];
  };
  keys.forEach((k, j) => {
    L.push(T(6) + '<Instrument number="' + (j + 1) + '">');
    L.push.apply(L, route(8, 0).concat(sends(8)));
    [['Volume', '0.707946'], ['Mute', 'False'], ['Solo', 'False'], ['Pan', '0.500000'], ['AutomationFilter', 1], ['TuneCoarse', 0],
      ['TuneFine', 0], ['Mono', 'False'], ['Polyphony', 0], ['FilterKeytrack', '0.000000'], ['LowNote', k.note], ['HighNote', k.note],
      ['IgnoreBaseNote', 'False'], ['ZonePlay', 1], ['MuteGroup', 0], ['MuteTarget1', 0], ['MuteTarget2', 0], ['MuteTarget3', 0],
      ['MuteTarget4', 0], ['SimultTarget1', 0], ['SimultTarget2', 0], ['SimultTarget3', 0], ['SimultTarget4', 0], ['LfoPitch', '0.000000'],
      ['LfoCutoff', '0.000000'], ['LfoVolume', '0.000000'], ['LfoPan', '0.000000'], ['OneShot', 'True'], ['FilterType', 0],
      ['Cutoff', '1.000000'], ['Resonance', '0.000000'], ['FilterEnvAmt', '0.000000'], ['AfterTouchToFilter', '0.000000'],
      ['VelocityToStart', '0.000000'], ['VelocityToFilterAttack', '0.000000'], ['VelocityToFilter', '0.000000'],
      ['VelocityToFilterEnvelope', '0.000000'], ['FilterAttack', '0.000000'], ['FilterDecay', '0.047244'], ['FilterSustain', '1.000000'],
      ['FilterRelease', '0.000000'], ['FilterHold', '0.000000'], ['FilterDecayType', 'True'], ['FilterADEnvelope', 'True'],
      ['VolumeHold', '0.000000'], ['VolumeDecayType', 'True'], ['VolumeADEnvelope', 'True'], ['VolumeAttack', '0.000000'],
      ['VolumeDecay', '0.047244'], ['VolumeSustain', '1.000000'], ['VolumeRelease', '0.000000'], ['VelocityToPitch', '0.000000'],
      ['VelocityToVolumeAttack', '0.000000'], ['VelocitySensitivity', '1.000000'], ['VelocityToPan', '0.000000']]
      .forEach((p) => L.push(tag(8, p[0], p[1])));
    L.push(T(8) + '<LFO>', tag(10, 'Type', 'Sine'), tag(10, 'Rate', '0.500000'), tag(10, 'Sync', 0), tag(10, 'Reset', 'False'), T(8) + '</LFO>',
      tag(8, 'WarpTempo', '120.000000'), tag(8, 'BpmLock', 'True'), tag(8, 'WarpEnable', 'False'), tag(8, 'StretchPercentage', 100), T(8) + '<Layers>');
    [1, 2, 3, 4].forEach((n) => L.push.apply(L, layer(n, n === 1 ? k : null)));
    L.push(T(8) + '</Layers>', T(6) + '</Instrument>');
  });
  L.push('    </Instruments>', '    <PadNoteMap>');
  // Bank A pad 1 plays key 1, pad 2 key 2, and so on; the rest stay chromatic.
  for (let p = 0; p < 128; p++) {
    const note = p < keys.length ? keys[p].note : p;
    L.push(T(6) + '<PadNote number="' + (p + 1) + '">', tag(8, 'Note', note), T(6) + '</PadNote>');
  }
  L.push('    </PadNoteMap>', '    <PadGroupMap>');
  for (let p = 1; p <= 128; p++) L.push(T(6) + '<PadGroup number="' + p + '">', tag(8, 'Group', 0), T(6) + '</PadGroup>');
  L.push('    </PadGroupMap>', tag(4, 'KeygroupMasterTranspose', '0.500000'), tag(4, 'KeygroupNumKeygroups', keys.length),
    tag(4, 'KeygroupPitchBendRange', '0.500000'), tag(4, 'KeygroupWheelToLfo', '1.000000'), tag(4, 'KeygroupAftertouchToFilter', '0.000000'),
    '    <QLinkAssignments>', '      <ProgramMode>');
  MPC_QLINKS.forEach((q, j) => L.push(T(8) + '<QLink index="' + (j + 1) + '">', tag(10, 'Parameter', q), tag(10, 'Momentary', 0), T(8) + '</QLink>'));
  L.push('      </ProgramMode>', '    </QLinkAssignments>', '  </Program>', '</MPCVObject>', '');
  return L.join('\r\n');
}

// project.txt: everything a collaborator or a future you needs, plus where
// every sound came from.
export function projectTxt(p) {
  const L = [];
  L.push(p.title, '='.repeat(Math.min(60, p.title.length)), '');
  L.push('Made with samppl (samppl.space) on ' + p.date + (p.by ? ' by ' + p.by : '') + '.');
  if (p.bpm) L.push('Tempo: ' + Math.round(p.bpm * 10) / 10 + ' BPM');
  L.push('Key: ' + (p.key || 'not detected (drums, speech or no clear key)'));
  if (p.shape) L.push('Shape: ' + p.shape);
  if (p.swing) L.push('Swing: ' + p.swing + '%');
  L.push('Format: ' + p.format, '');
  L.push('What is inside');
  p.contents.forEach((c) => L.push('  ' + c));
  L.push('');
  L.push('Keys (MIDI note -> key -> where it starts in the sound)');
  p.keys.forEach((k) => L.push('  ' + (k.note + ' (' + noteName(k.note) + ')').padEnd(10) + k.label.padEnd(4) + k.where + (k.fx ? '  ' + k.fx : '')));
  L.push('');
  L.push('Provenance');
  p.sources.forEach((s) => L.push('  ' + s));
  L.push('');
  if (p.userSupplied) {
    L.push('User-supplied audio: an upload is in this kit. You told samppl you own it or have cleared it.');
    L.push('Clearance is your responsibility before you release anything made with it.');
  } else {
    L.push('Every sound here was recorded in samppl or synthesised by it, so it is yours to use.');
  }
  L.push('');
  return L.join('\r\n');
}
