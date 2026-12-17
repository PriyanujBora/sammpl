// Piano roll for a samppl's layers (lazy-loaded by the studio runtime the first time the
// Layers tab opens). Rows are the keys the take uses, time runs left to right
// across the loop. Hits can be selected (click, shift-click, drag a box),
// moved (drag, snapped to the grid), resized (drag the right edge), deleted
// (Delete / Backspace) and nudged (arrow keys). The roll never owns the data:
// it edits the host's take.events in place and reports every change.
//
// host = {
//   take()            -> the take ({ events: [{ i, t, d, l }], ... }) or null
//   span()            -> ms shown across the roll (the loop length)
//   beatMs()          -> one beat, for grid lines
//   stepMs()          -> snap step in ms (0 = 10 ms steps)
//   layerOf(e)        -> the event's layer number (1-based)
//   colorOf(layer)    -> CSS colour for that layer
//   isMuted(layer)    -> boolean
//   label(i)          -> key label ("Q")
//   loopTake()        -> true when time wraps (a loop): hits may sit anywhere in it
//   before()          -> called once before an edit, so the host can snapshot for undo
//   changed(final)    -> events moved / resized / deleted (final = pointer up / key)
//   selection(n)      -> how many hits are selected now
//   preview(e)        -> play this hit once (a plain click on it)
//   undo()            -> Ctrl/Cmd+Z inside the roll
//   visible(e)        -> optional: false hides a hit (another pattern of its lane)
// }

const MIN_D = 30;

export function createRoll(root, host) {
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  let ROW = coarse ? 26 : 23;
  let tracks = false;
  const rowIndex = e => rows.indexOf(tracks ? host.layerOf(e) : e.i);
  const LABEL_W = 26;

  root.classList.add('roll');
  root.tabIndex = 0;
  root.setAttribute('role', 'application');
  root.setAttribute('aria-roledescription', 'piano roll');
  root.setAttribute('aria-label', 'Piano roll. Arrow keys move selected hits, Delete removes them.');

  const labels = document.createElement('div');
  labels.className = 'roll-keys';
  const grid = document.createElement('div');
  grid.className = 'roll-grid';
  const ruler = document.createElement('div');
  ruler.className = 'beat-ruler';
  const drums = document.createElement('div');
  drums.className = 'drum-grid';
  const lines = document.createElement('div');
  lines.className = 'roll-lines';
  const hitsEl = document.createElement('div');
  hitsEl.className = 'roll-hits';
  const box = document.createElement('div');
  box.className = 'roll-box';
  box.hidden = true;
  const head = document.createElement('div');
  head.className = 'roll-head';
  head.hidden = true;
  grid.append(ruler, lines, drums, hitsEl, box, head);
  root.append(labels, grid);

  let rows = [];            // key indexes, top to bottom
  let els = new Map();      // event -> element
  let selected = new Set(); // events
  let drag = null;

  function take() { const t = host.take(); return t && t.events ? t : null; }
  // The hits on show: a lane plays one pattern at a time, the roll shows that one.
  function shown(tk) { return tk ? (host.visible ? tk.events.filter(host.visible) : tk.events) : []; }
  function span() { return Math.max(1, host.span()); }
  function gridW() { return grid.clientWidth || 1; }
  function msPerPx() { return span() / gridW(); }
  function snap(ms) {
    const s = host.stepMs();
    return s > 0 ? Math.round(ms / s) * s : Math.round(ms / 10) * 10;
  }
  function tell() { host.selection(selected.size); }

  // The same events, drag gestures and selection power both views.
  function paintDrums(beat, total) {
    drums.replaceChildren();
    const row = rows.indexOf(0);
    const pattern = tracks && row !== -1 && host.drums();
    if (!pattern) return;
    drums.style.top = row * ROW + 'px';
    drums.style.opacity = pattern.muted ? '0.25' : '1';
    const voices = Object.values(pattern.hits);
    const steps = total / beat * 4;
    const fragment = document.createDocumentFragment();
    voices.forEach((notes, j) => {
      for (let i = Math.ceil(pattern.offset); i - pattern.offset < steps && i < 1024; i++) {
        const x = (i - pattern.offset) / steps;
        const v = notes[(i + 16) % 16];
        if (!v || x < 0) continue;
        const hit = document.createElement('i');
        hit.style.left = x * 100 + '%';
        hit.style.width = 66 / steps + '%';
        hit.style.top = j * 100 / voices.length + '%';
        hit.style.height = 75 / voices.length + '%';
        hit.style.opacity = Math.max(0.4, Math.abs(v));
        fragment.append(hit);
      }
    });
    drums.append(fragment);
  }

  // Tiny envelopes from the original sound help identify each chop.
  function envelope(e, el) {
    const s = host.sample(e);
    if (!s || !s.buffer || e.d / span() < 0.045) return;
    const data = s.buffer.getChannelData(0);
    const start = Math.floor(s.start * s.buffer.sampleRate);
    const step = Math.min(data.length - start, e.d * s.rate * s.buffer.sampleRate / 1000) / 64;
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#221633';
    for (let x = 0; x < 64; x++) {
      let peak = 0;
      for (let k = 0; k < 16; k++) peak = Math.max(peak, Math.abs(data[Math.floor(start + (x + k / 16) * step)] || 0));
      const height = Math.max(1, Math.sqrt(peak) * 32);
      ctx.fillRect(x * 2, 16 - height / 2, 1.5, height);
    }
    el.append(canvas);
  }

  function render() {
    const tk = take();
    const evs = shown(tk);
    // Forget selected hits that no longer exist.
    selected.forEach(function (e) { if (evs.indexOf(e) === -1) selected.delete(e); });
    const used = new Set(evs.map(function (e) { return e.i; }));
    const lanes = host.trackRows();
    tracks = !!lanes;
    const expanded = document.body.classList.contains('arranging');
    ROW = tracks ? (expanded ? 74 : coarse ? 42 : 38) : (expanded ? 36 : coarse ? 26 : 23);
    rows = lanes || Array.from(used).sort(function (a, b) { return a - b; });
    labels.hidden = tracks;
    root.setAttribute('aria-roledescription', tracks ? 'track timeline' : 'piano roll');
    root.setAttribute('aria-label', (tracks ? 'Tracks' : 'Piano roll') + '. Arrow keys move selected hits, Delete removes them.');
    const h = Math.max(1, rows.length) * ROW;
    root.style.setProperty('--row', ROW + 'px');
    root.style.setProperty('--label-w', LABEL_W + 'px');
    grid.style.height = h + 'px';
    labels.style.height = h + 'px';

    labels.textContent = '';
    if (!tracks) rows.forEach(function (i) {
      const k = document.createElement('div');
      k.className = 'roll-key';
      k.textContent = host.label(i);
      labels.appendChild(k);
    });

    // Beat lines; every 4th is a bar line.
    lines.textContent = '';
    const beat = host.beatMs();
    const total = span();
    ruler.replaceChildren();
    paintDrums(beat, total);
    const stride = Math.max(1, 2 ** Math.ceil(Math.log2(total / beat * 38 / gridW())));
    for (let b = 0; b * beat < total - 1; b += stride) {
      const tick = document.createElement('span');
      tick.textContent = b % 4 === 0 ? 'Bar ' + (b / 4 + 1) : String(b % 4 + 1);
      tick.style.left = (b * beat / total * 100) + '%';
      ruler.append(tick);
    }
    grid.style.setProperty('--subdivision', (beat / total * 25) + '%');
    if (beat > 0 && total / beat <= 128) {
      for (let b = 1, x = beat; x < total - 1; b++, x += beat) {
        const ln = document.createElement('i');
        if (b % 4 === 0) ln.className = 'is-bar';
        ln.style.left = (x / total * 100) + '%';
        lines.appendChild(ln);
      }
    }

    hitsEl.textContent = '';
    els = new Map();
    evs.forEach(function (e) {
      const el = document.createElement('div');
      el.className = 'roll-hit';
      if (tracks) {
        const key = document.createElement('b');
        key.textContent = host.label(e.i);
        el.append(key);
        envelope(e, el);
      }
      const edge = document.createElement('span');
      edge.className = 'roll-edge';
      el.appendChild(edge);
      hitsEl.appendChild(el);
      els.set(e, el);
      place(e);
    });
    tell();
  }

  function place(e) {
    const el = els.get(e);
    if (!el) return;
    const total = span();
    const row = rowIndex(e);
    const l = host.layerOf(e);
    const left = Math.max(0, Math.min(e.t, total)) / total * 100;
    let w = Math.max(e.d || MIN_D, 1) / total * 100;
    if (left + w > 100) w = 100 - left;
    el.style.left = left + '%';
    el.style.width = 'max(4px, ' + w + '%)';
    el.style.top = (row * ROW + (tracks ? 5 : 2)) + 'px';
    el.style.setProperty('--c', host.colorOf(l));
    el.classList.toggle('is-sel', selected.has(e));
    el.classList.toggle('is-muted', !!host.isMuted(l));
  }

  function hitAt(target) {
    const el = target.closest && target.closest('.roll-hit');
    if (!el) return null;
    for (const [e, node] of els) if (node === el) return e;
    return null;
  }

  function selectOnly(list) {
    selected = new Set(list);
    els.forEach(function (el, e) { el.classList.toggle('is-sel', selected.has(e)); });
    tell();
  }

  function selectLayer(layer) {
    const tk = take();
    if (!tk) return;
    selectOnly(shown(tk).filter(function (e) { return host.layerOf(e) === layer; }));
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function onDown(ev) {
    if (ev.button !== undefined && ev.button !== 0) return;
    const tk = take();
    if (!tk) return;
    root.focus({ preventScroll: true });
    const e = hitAt(ev.target);
    const rect = grid.getBoundingClientRect();
    const add = ev.shiftKey || ev.ctrlKey || ev.metaKey;
    if (e) {
      ev.preventDefault();
      const onEdge = ev.target.classList.contains('roll-edge');
      if (add && !onEdge) {
        if (selected.has(e)) selected.delete(e); else selected.add(e);
        selectOnly(Array.from(selected));
        return;
      }
      if (!selected.has(e)) selectOnly([e]);
      const start = new Map();
      selected.forEach(function (s) { start.set(s, { t: s.t, d: s.d }); });
      drag = { mode: onEdge ? 'size' : 'move', anchor: e, x0: ev.clientX, start: start, moved: false, snapped: false };
    } else {
      if (!add) selectOnly([]);
      drag = { mode: 'box', x0: ev.clientX - rect.left, y0: ev.clientY - rect.top, keep: new Set(selected), moved: false };
    }
    try { grid.setPointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
  }

  function onMove(ev) {
    if (!drag) return;
    const tk = take();
    if (!tk) return;
    const dx = ev.clientX - (drag.mode === 'box' ? grid.getBoundingClientRect().left + drag.x0 : drag.x0);
    if (!drag.moved && Math.abs(dx) < 3 && (drag.mode !== 'box' || Math.abs(ev.clientY - grid.getBoundingClientRect().top - drag.y0) < 3)) return;
    if (!drag.moved && drag.mode !== 'box') host.before();
    drag.moved = true;
    const total = span();
    if (drag.mode === 'move') {
      const a0 = drag.start.get(drag.anchor);
      const want = snap(a0.t + dx * msPerPx()) - a0.t;
      // Keep every selected hit inside the roll.
      let lo = -Infinity, hi = Infinity;
      const looped = host.loopTake();
      drag.start.forEach(function (s0) {
        lo = Math.max(lo, -s0.t);
        // In a loop a hit may start anywhere in it (its tail wraps); otherwise it must end inside the roll.
        const room = looped ? total - 10 : total - Math.min(s0.d, total);
        hi = Math.min(hi, room - s0.t);
      });
      const delta = clamp(want, lo, Math.max(lo, hi));
      drag.start.forEach(function (s0, s) { s.t = Math.round(s0.t + delta); place(s); });
      host.changed(false);
    } else if (drag.mode === 'size') {
      const e = drag.anchor;
      const s0 = drag.start.get(e);
      const end = snap(s0.t + s0.d + dx * msPerPx());
      e.d = Math.round(clamp(end - e.t, MIN_D, total - e.t));
      place(e);
      host.changed(false);
    } else {
      const rect = grid.getBoundingClientRect();
      const x1 = clamp(ev.clientX - rect.left, 0, rect.width);
      const y1 = clamp(ev.clientY - rect.top, 0, rect.height);
      const L = Math.min(drag.x0, x1), R = Math.max(drag.x0, x1);
      const T = Math.min(drag.y0, y1), B = Math.max(drag.y0, y1);
      box.hidden = false;
      box.style.left = L + 'px'; box.style.top = T + 'px';
      box.style.width = (R - L) + 'px'; box.style.height = (B - T) + 'px';
      const pick = new Set(drag.keep);
      shown(tk).forEach(function (e) {
        const x = e.t / total * rect.width;
        const w = Math.max(4, (e.d || MIN_D) / total * rect.width);
        const y = rowIndex(e) * ROW;
        if (x < R && x + w > L && y < B && y + ROW > T) pick.add(e);
      });
      selectOnly(Array.from(pick));
    }
  }

  function onUp(ev) {
    if (!drag) return;
    const d = drag;
    drag = null;
    box.hidden = true;
    try { grid.releasePointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
    if (tracks && d.mode === 'box' && !d.moved && ev.type === 'pointerup') {
      host.draw(rows[Math.floor(d.y0 / ROW)], d.x0 * msPerPx());
    }
    if ((d.mode === 'move' || d.mode === 'size') && d.moved) host.changed(true);
    else if (d.mode === 'move' && !d.moved && d.anchor) host.preview(d.anchor);
  }

  function nudge(dir, big) {
    if (!selected.size) return;
    const total = span();
    const step = big ? host.beatMs() : (host.stepMs() || 10);
    let delta = dir * step;
    selected.forEach(function (e) {
      delta = dir < 0 ? Math.max(delta, -e.t) : Math.min(delta, total - 10 - e.t);
    });
    if (!delta) return;
    host.before();
    selected.forEach(function (e) { e.t = Math.round(e.t + delta); place(e); });
    host.changed(true);
  }

  function deleteSelected() {
    const tk = take();
    if (!tk || !selected.size) return 0;
    const n = selected.size;
    host.before();
    tk.events = tk.events.filter(function (e) { return !selected.has(e); });
    selected = new Set();
    host.changed(true, n);
    return n;
  }

  function onKey(ev) {
    const k = ev.key;
    const mod = ev.ctrlKey || ev.metaKey;
    if (k === 'Delete' || k === 'Backspace') {
      if (selected.size) { ev.preventDefault(); ev.stopPropagation(); deleteSelected(); }
      return;
    }
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      if (!selected.size) return;
      ev.preventDefault(); ev.stopPropagation();
      nudge(k === 'ArrowLeft' ? -1 : 1, ev.shiftKey);
      return;
    }
    if (k === 'Escape' && selected.size) { ev.preventDefault(); ev.stopPropagation(); selectOnly([]); return; }
    if (mod && (k === 'a' || k === 'A')) {
      ev.preventDefault(); ev.stopPropagation();
      const tk = take();
      selectOnly(shown(tk));
      return;
    }
    if (mod && (k === 'z' || k === 'Z')) { ev.preventDefault(); ev.stopPropagation(); host.undo(); }
  }

  function setPlayhead(frac) {
    if (frac === null || frac === undefined || !isFinite(frac)) { head.hidden = true; return; }
    head.hidden = false;
    head.style.left = (Math.max(0, Math.min(1, frac)) * 100) + '%';
  }

  grid.addEventListener('pointerdown', onDown);
  grid.addEventListener('pointermove', onMove);
  grid.addEventListener('pointerup', onUp);
  grid.addEventListener('pointercancel', onUp);
  root.addEventListener('keydown', onKey);

  return {
    render: render,
    setPlayhead: setPlayhead,
    selectLayer: selectLayer,
    clearSelection: function () { selectOnly([]); },
    deleteSelected: deleteSelected,
    selectionCount: function () { return selected.size; },
  };
}
