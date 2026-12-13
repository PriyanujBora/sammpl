// samppl MIDI out (lazy-loaded): every key you play goes out as a note
// (key i = note 36 + i, the same map as the MIDI file export), and a MIDI
// clock (24 per beat, with Start and Stop) follows samppl's tempo while
// anything plays, so a DAW or a hardware box can play along in sync.
// Web MIDI works in Chrome, Edge and Firefox. Safari has none.

export const NOTE_BASE = 36;

export function supported() { return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function'; }

export function createMidiOut() {
  let access = null;
  let out = null;
  let channel = 0;
  const held = new Map();          // note -> true while sounding
  const clock = { on: false, bpm: 120, next: 0, timer: 0 };

  async function open() {
    if (!supported()) throw new Error('unsupported');
    if (!access) access = await navigator.requestMIDIAccess({ sysex: false });
    return list();
  }
  function list() {
    if (!access) return [];
    const res = [];
    access.outputs.forEach((o) => { if (o.state !== 'disconnected') res.push({ id: o.id, name: o.name || 'MIDI out' }); });
    return res;
  }
  function select(id) {
    allOff();
    out = null;
    if (!access || !id) return null;
    access.outputs.forEach((o) => { if (o.id === id) out = o; });
    return out ? { id: out.id, name: out.name || 'MIDI out' } : null;
  }
  function send(bytes, at) {
    if (!out) return;
    try { at ? out.send(bytes, at) : out.send(bytes); } catch (err) { /* port went away */ }
  }
  function note(i, on, vel) {
    const n = NOTE_BASE + i;
    if (n < 0 || n > 127) return;
    if (on) {
      if (held.get(n)) send([0x80 | channel, n, 0]);
      held.set(n, true);
      send([0x90 | channel, n, Math.max(1, Math.min(127, Math.round(vel || 100)))]);
    } else if (held.get(n)) {
      held.delete(n);
      send([0x80 | channel, n, 0]);
    }
  }
  function allOff() {
    held.forEach((_, n) => send([0x80 | channel, n, 0]));
    held.clear();
    if (out) send([0xB0 | channel, 123, 0]);   // all notes off
  }

  // The clock is scheduled ~150 ms ahead with timestamps, so it stays steady
  // even when the page's timers wobble.
  function tick() {
    if (!clock.on) return;
    const horizon = performance.now() + 150;
    const step = 60000 / clock.bpm / 24;
    while (clock.next < horizon) {
      send([0xF8], clock.next);
      clock.next += step;
    }
  }
  // atPerf: when beat 1 lands, on the performance.now() timeline.
  function startClock(bpm, atPerf) {
    stopClock(true);
    clock.on = true;
    clock.bpm = Math.max(20, Math.min(300, bpm || 120));
    const at = Math.max(performance.now() + 5, atPerf || 0);
    send([0xFA], at);
    clock.next = at;
    tick();
    clock.timer = setInterval(tick, 40);
  }
  function setBpm(bpm) {
    if (bpm > 0) clock.bpm = Math.max(20, Math.min(300, bpm));
  }
  function stopClock(quiet) {
    if (!clock.on) return;
    clock.on = false;
    clearInterval(clock.timer);
    if (!quiet) send([0xFC]);
  }
  function close() {
    stopClock();
    allOff();
    out = null;
  }
  return { open, list, select, note, allOff, startClock, setBpm, stopClock, close, get output() { return out ? out.name : null; }, get clockOn() { return clock.on; } };
}
