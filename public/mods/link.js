// samppl Link (lazy-loaded): joins an Ableton Link session through the small
// helper in bridge/ (Carabiner + samppl-link.mjs on the same computer). A web
// page can't speak Link itself, so the helper passes the session's tempo and
// beat over a local WebSocket. Only timing crosses: no audio.

export const DEFAULT_URL = 'ws://127.0.0.1:17001';

// onChange(state) on every update; state: { up, bpm, peers, playing }.
export function connectLink(onChange, url = DEFAULT_URL) {
  const st = { up: false, open: false, bpm: 0, peers: 0, playing: false, beat: 0, at: 0 };
  let ws = null, closed = false, retry = 0, opened = false;
  let resolveFirst;
  const first = new Promise((r) => { resolveFirst = r; });

  function open() {
    try { ws = new WebSocket(url); } catch (err) { resolveFirst(false); return; }
    ws.onopen = () => { opened = true; st.open = true; };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.t === 'status') {
        Object.assign(st, { up: true, bpm: m.bpm, peers: m.peers, playing: !!m.playing, beat: m.beat, at: performance.now() });
      } else if (m.t === 'down') st.up = false;
      onChange(st);
      resolveFirst(true);   // the helper always speaks first: status, or down without Carabiner
    };
    ws.onclose = () => {
      st.open = false; st.up = false;
      if (!opened) { resolveFirst(false); return; }
      onChange(st);
      if (!closed) retry = setTimeout(open, 2000);
    };
    ws.onerror = () => {};
  }
  open();

  return {
    ready: first,                     // true once the helper answers
    state: st,
    // The session's beat right now (Link counts from 0; a bar is 4 beats).
    beatNow() { return st.up ? st.beat + (performance.now() - st.at) / 1000 * st.bpm / 60 : null; },
    // Seconds until the next bar line of the session.
    toNextBar(quantum = 4) {
      const b = this.beatNow();
      if (b === null || !st.bpm) return null;
      const phase = ((b % quantum) + quantum) % quantum;
      return (quantum - phase) * 60 / st.bpm;
    },
    setBpm(bpm) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'bpm', bpm })); },
    close() { closed = true; clearTimeout(retry); if (ws) ws.close(); }
  };
}
