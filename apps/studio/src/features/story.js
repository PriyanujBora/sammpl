// samppl Story Mode: a 9:16 stage drawn on a canvas, plus a canvas+audio recorder.
// Self-contained ES module. Exports: createStage, pickVideoMime,
// startVideoRecording, videoFileName.

const W = 1080;
const H = 1920;
const MARGIN = 72;

const BG = '#0B0B0F';
const TEXT = '#F4F2EE';
const MUTED = '#86847E';
const PAD_IDLE = '#1A1A20';
const PAD_STROKE = '#2A2A33';
const LOGO = '#FF5FA2';

const GAP_RATIO = 0.12;
const RADIUS_RATIO = 0.18;
const GRID_TOP = 520;
const GRID_BOTTOM = 1500;
const PROGRESS_OFFSET = 90;

const TITLE_TOP = 170;
const TITLE_LINE = 76;
const TITLE_FONT = '600 64px Inter, system-ui, sans-serif';
const HANDLE_FONT = '500 40px Inter, system-ui, sans-serif';
const WATERMARK_FONT = '600 38px Inter, system-ui, sans-serif';
const WATERMARK_TEXT = 'samppl.space';
const WATERMARK_Y = 1800;

const VIDEO_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
];

function clamp01(v) {
  v = Number(v);
  if (!(v > 0)) return 0;
  return v > 1 ? 1 : v;
}

// Rounded-rect path (own helper, no reliance on ctx.roundRect).
function rrPath(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Forced ellipsis: trims s so that s + "…" fits in maxW.
function ellipsize(ctx, s, maxW) {
  let t = s;
  while (t.length && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t.trimEnd() + '…';
}

function fitText(ctx, s, maxW) {
  if (ctx.measureText(s).width <= maxW) return s;
  return ellipsize(ctx, s, maxW);
}

// Greedy word wrap into at most maxLines lines; the last line gets an ellipsis if cut.
function wrapTitle(ctx, text, maxW, maxLines) {
  const words = text.split(/\s+/).filter(Boolean);
  let lines = [];
  let cur = '';
  for (const word of words) {
    const test = cur ? cur + ' ' + word : word;
    if (ctx.measureText(test).width <= maxW) {
      cur = test;
    } else {
      if (cur) lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);

  let truncated = false;
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    truncated = true;
  }
  return lines.map((line, i) => {
    if (truncated && i === maxLines - 1) return ellipsize(ctx, line, maxW);
    if (ctx.measureText(line).width > maxW) return ellipsize(ctx, line, maxW);
    return line;
  });
}

function rowsSig(rows) {
  let s = '';
  for (const r of rows) s += (r && r.length ? r.join(',') : '') + '|';
  return s;
}

// Square pads, rows centered, grid centered in the GRID_TOP..GRID_BOTTOM band.
function buildLayout(rows) {
  const usable = [];
  for (const r of rows) if (r && r.length) usable.push(r);
  const nRows = usable.length;
  if (!nRows) return { pads: [], bottom: (GRID_TOP + GRID_BOTTOM) / 2 };

  let maxCols = 0;
  for (const r of usable) if (r.length > maxCols) maxCols = r.length;

  const avail = W - 2 * MARGIN;
  const pFromW = avail / (maxCols + GAP_RATIO * (maxCols - 1));
  const pFromH = (GRID_BOTTOM - GRID_TOP) / (nRows + GAP_RATIO * (nRows - 1));
  const s = Math.floor(Math.min(pFromW, pFromH));
  const gap = s * GAP_RATIO;
  const gridH = nRows * s + (nRows - 1) * gap;
  const y0 = (GRID_TOP + GRID_BOTTOM) / 2 - gridH / 2;

  const pads = [];
  for (let r = 0; r < nRows; r++) {
    const row = usable[r];
    const n = row.length;
    const rowW = n * s + (n - 1) * gap;
    const x0 = (W - rowW) / 2;
    const y = y0 + r * (s + gap);
    for (let c = 0; c < n; c++) {
      pads.push({ i: row[c], x: x0 + c * (s + gap), y, s, r: s * RADIUS_RATIO });
    }
  }
  return { pads, bottom: y0 + gridH };
}

export function createStage(canvas, host) {
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  const vignette = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, 1100);
  vignette.addColorStop(0, '#16161E');
  vignette.addColorStop(1, BG);

  let sig = null;
  let layout = { pads: [], bottom: (GRID_TOP + GRID_BOTTOM) / 2 };
  let levels = new Float64Array(0);

  let titleKey = null;
  let titleLines = [];

  let running = false;
  let rafId = 0;

  function ensureLayout() {
    const rows = host.rows() || [];
    const s = rowsSig(rows);
    if (s !== sig) {
      sig = s;
      layout = buildLayout(rows);
      levels = new Float64Array(layout.pads.length);
    }
    return layout;
  }

  function ensureTitle() {
    const title = String(host.title() || '').trim();
    if (title !== titleKey) {
      titleKey = title;
      ctx.font = TITLE_FONT;
      titleLines = title ? wrapTitle(ctx, title, W - 2 * MARGIN, 2) : [];
    }
  }

  function drawPad(p, lv, color, label) {
    const { x, y, s, r } = p;

    // Base (idle) fill.
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.fillStyle = PAD_IDLE;
    rrPath(ctx, x, y, s, s, r);
    ctx.fill();

    // Lit overlay: color with alpha = level, plus glow.
    if (lv > 0) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 56 * lv;
      ctx.globalAlpha = lv;
      ctx.fillStyle = color;
      rrPath(ctx, x, y, s, s, r);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }

    ctx.lineWidth = 2;
    ctx.strokeStyle = PAD_STROKE;
    rrPath(ctx, x, y, s, s, r);
    ctx.stroke();

    // Letter.
    const len = label.length;
    if (len) {
      let size = len === 1 ? s * 0.42 : len === 2 ? s * 0.34 : s * 0.22;
      ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
      const maxW = s * 0.8;
      while (size > 10 && ctx.measureText(label).width > maxW) {
        size -= 2;
        ctx.font = `600 ${size}px Inter, system-ui, sans-serif`;
      }
      ctx.fillStyle = lv > 0.5 ? BG : MUTED;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + s / 2, y + s / 2 + size * 0.04);
    }
  }

  function draw() {
    const L = ensureLayout();
    ensureTitle();

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, W, H);

    // Title and handle.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = TEXT;
    ctx.font = TITLE_FONT;
    let ty = TITLE_TOP;
    for (let i = 0; i < titleLines.length; i++) {
      ctx.fillText(titleLines[i], W / 2, ty);
      ty += TITLE_LINE;
    }
    const handle = String(host.handle() || '').trim();
    if (handle) {
      ctx.font = HANDLE_FONT;
      ctx.fillStyle = MUTED;
      ctx.fillText(
        fitText(ctx, handle, W - 2 * MARGIN),
        W / 2,
        titleLines.length ? ty + 16 : TITLE_TOP
      );
    }

    // Pads: idle first, lit pads last so their glow sits on top.
    const pads = L.pads;
    const n = pads.length;
    for (let k = 0; k < n; k++) levels[k] = clamp01(host.level(pads[k].i));
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < n; k++) {
        const lv = levels[k];
        if ((pass === 0) !== (lv === 0)) continue;
        const p = pads[k];
        const label = String(host.label(p.i) ?? '');
        const color = host.color(p.i) || TEXT;
        drawPad(p, lv, color, label);
      }
    }
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'rgba(0,0,0,0)';
    ctx.globalAlpha = 1;

    // Before / after badge.
    const cap = host.caption ? String(host.caption() || '') : '';
    if (cap) {
      ctx.font = '800 54px Inter, system-ui, sans-serif';
      const hasLS2 = 'letterSpacing' in ctx;
      if (hasLS2) ctx.letterSpacing = '6px';
      const cw = ctx.measureText(cap).width + 80;
      const cy = L.pads.length ? Math.max(TITLE_TOP + 120, L.pads[0].y - 140) : TITLE_TOP + 120;
      ctx.fillStyle = cap === 'AFTER' ? '#8BEA3A' : '#FFD23F';
      rrPath(ctx, (W - cw) / 2, cy, cw, 96, 48);
      ctx.fill();
      ctx.fillStyle = '#1B0F45';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cap, W / 2 + (hasLS2 ? 3 : 0), cy + 50);
      if (hasLS2) ctx.letterSpacing = '0px';
    }

    // Progress bar.
    const prog = host.progress();
    if (prog != null && !isNaN(prog)) {
      const p = clamp01(prog);
      const barY = L.bottom + PROGRESS_OFFSET;
      const trackW = W - 2 * MARGIN;
      ctx.fillStyle = PAD_IDLE;
      rrPath(ctx, MARGIN, barY, trackW, 6, 3);
      ctx.fill();
      if (p > 0) {
        ctx.fillStyle = TEXT;
        rrPath(ctx, MARGIN, barY, trackW * p, 6, 3);
        ctx.fill();
      }
    }

    // Watermark with logo mark.
    ctx.font = WATERMARK_FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const hasLS = 'letterSpacing' in ctx;
    if (hasLS) ctx.letterSpacing = '3px';
    const tw = ctx.measureText(WATERMARK_TEXT).width;
    const mark = 26;
    const markGap = 16;
    const x0 = (W - (mark + markGap + tw)) / 2;
    ctx.fillStyle = LOGO;
    rrPath(ctx, x0, WATERMARK_Y - mark / 2, mark, mark, 7);
    ctx.fill();
    ctx.fillStyle = MUTED;
    ctx.fillText(WATERMARK_TEXT, x0 + mark + markGap, WATERMARK_Y);
    if (hasLS) ctx.letterSpacing = '0px';
  }

  function padAt(x, y) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return -1;
    const px = x * (W / rect.width);
    const py = y * (H / rect.height);
    const L = ensureLayout();
    for (const p of L.pads) {
      if (px >= p.x && px <= p.x + p.s && py >= p.y && py <= p.y + p.s) return p.i;
    }
    return -1;
  }

  function loop() {
    if (!running) return;
    draw();
    rafId = requestAnimationFrame(loop);
  }

  function start() {
    if (running) return;
    running = true;
    rafId = requestAnimationFrame(loop);
  }

  function stop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  return { draw, start, stop, padAt };
}

export function pickVideoMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const m of VIDEO_MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch (e) {
      // ignore and try the next candidate
    }
  }
  return '';
}

export function startVideoRecording(canvas, audioStream, opts) {
  const o = opts || {};
  const fps = o.fps ?? 30;
  const maxMs = o.maxMs ?? 60000;
  const videoBitsPerSecond = o.videoBitsPerSecond ?? 6000000;

  const captured = canvas.captureStream(fps);
  const videoTracks = captured.getVideoTracks();
  const tracks = videoTracks.slice();
  if (audioStream) {
    for (const t of audioStream.getAudioTracks()) tracks.push(t);
  }
  const stream = new MediaStream(tracks);

  const mime = pickVideoMime();
  const recOpts = { videoBitsPerSecond, audioBitsPerSecond: 160000 };
  if (mime) recOpts.mimeType = mime;
  const recorder = new MediaRecorder(stream, recOpts);

  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size) chunks.push(e.data);
  };

  let timer = 0;
  const stopCanvasTracks = () => {
    for (const t of videoTracks) {
      try { t.stop(); } catch (e) { /* ignore */ }
    }
  };

  const finished = new Promise((resolve, reject) => {
    recorder.onstop = () => {
      clearTimeout(timer);
      stopCanvasTracks();
      const actual = recorder.mimeType || '';
      const outMime = actual || 'video/webm';
      const ext = actual.indexOf('mp4') >= 0 ? 'mp4' : 'webm';
      resolve({ blob: new Blob(chunks, { type: outMime }), mime: outMime, ext });
    };
    recorder.onerror = (e) => {
      clearTimeout(timer);
      stopCanvasTracks();
      reject((e && e.error) || e);
    };
  });
  finished.catch(() => {}); // avoid unhandled-rejection noise if nobody awaits

  function stop() {
    if (recorder.state !== 'inactive') recorder.stop();
    return finished;
  }

  recorder.start(250);
  timer = setTimeout(() => { stop(); }, maxMs);

  return { stop, recorder };
}

export function videoFileName(title, ext) {
  const slug = String(title || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  const e = ext || 'webm';
  return slug ? `samppl-${slug}.${e}` : `samppl-beat.${e}`;
}
