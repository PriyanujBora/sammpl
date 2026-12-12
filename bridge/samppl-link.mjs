#!/usr/bin/env node
/* samppl Link helper
   Puts samppl in an Ableton Link session (Live, Bitwig, Traktor, phone apps
   and anything else with Link). A browser tab can't join Link itself: Link
   finds its peers over UDP multicast, which web pages can't use. So two small
   programs run on your computer:

     Carabiner (github.com/Deep-Symmetry/carabiner)   joins Link, speaks plain text over TCP 127.0.0.1:17000
     this helper                                       turns that into a WebSocket on 127.0.0.1:17001 for samppl

   Run:   node samppl-link.mjs            (Node 18 or newer, no installs)
   Flags: --carabiner 17000  --port 17001  --origin https://example.com (extra allowed site)

   Only samppl pages may connect (the Origin is checked), and both ports
   listen on 127.0.0.1 only. */

import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';

const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def; };
const CARABINER_PORT = Number(arg('carabiner', 17000));
const PORT = Number(arg('port', 17001));
const ORIGINS = new Set(['https://samppl.space', 'https://app.samppl.space', arg('origin', '')].filter(Boolean));
const okOrigin = (o) => ORIGINS.has(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o || '');

/* ---------- Carabiner side ---------- */
let car = null, carBuf = '', status = null, linkNow = null;
const clients = new Set();

// Carabiner answers in edn: `status { :peers 1 :bpm 120.000000 :start 7374 :beat 597.7 }`
export function parseEdn(line) {
  const m = /^([a-z-]+)\s*(\{.*\})?\s*$/.exec(line.trim());
  if (!m) return null;
  const out = { type: m[1] };
  if (m[2]) for (const p of m[2].matchAll(/:([a-z-]+)\s+("[^"]*"|[^\s}]+)/g)) {
    const v = p[2];
    out[p[1]] = v === 'true' ? true : v === 'false' ? false : v.startsWith('"') ? v.slice(1, -1) : Number(v);
  }
  return out;
}

function carSend(cmd) { if (car && !car.destroyed) car.write(cmd + '\n'); }

function connectCarabiner() {
  car = net.connect(CARABINER_PORT, '127.0.0.1');
  car.setEncoding('utf8');
  car.on('connect', () => {
    log('Connected to Carabiner on ' + CARABINER_PORT);
    carSend('enable-start-stop-sync');
    carSend('status');
  });
  car.on('data', (d) => {
    carBuf += d;
    let i;
    while ((i = carBuf.indexOf('\n')) >= 0) {
      const line = carBuf.slice(0, i); carBuf = carBuf.slice(i + 1);
      const msg = parseEdn(line);
      if (!msg) continue;
      if (msg.type === 'status') {
        status = msg;
        // Link's clock at this status: ask where this beat sits on the timeline.
        carSend('time-at-beat ' + msg.beat + ' 4');
        broadcast({ t: 'status', bpm: msg.bpm, beat: msg.beat, peers: msg.peers, playing: msg.playing === true });
      } else if (msg.type === 'time-at-beat') {
        linkNow = { when: msg.when, at: process.hrtime.bigint() };
      }
    }
  });
  const retry = () => {
    if (status) { status = null; broadcast({ t: 'down' }); log('Carabiner went away; retrying…'); }
    car = null;
    setTimeout(connectCarabiner, 2000);
  };
  car.on('error', () => {});
  car.on('close', retry);
}

// Link's clock now, in microseconds, from the last time-at-beat answer.
function linkMicros() {
  if (!linkNow) return null;
  return Math.round(linkNow.when + Number(process.hrtime.bigint() - linkNow.at) / 1000);
}

// Keep the beat fresh: Carabiner only speaks up on changes.
setInterval(() => carSend('status'), 1000);

/* ---------- WebSocket side (RFC 6455, text frames only) ---------- */
function frame(text) {
  const p = Buffer.from(text);
  const head = p.length < 126 ? Buffer.from([0x81, p.length])
    : p.length < 65536 ? Buffer.from([0x81, 126, p.length >> 8, p.length & 255])
      : null;
  return head ? Buffer.concat([head, p]) : null;
}

function broadcast(obj) {
  const f = frame(JSON.stringify(obj));
  for (const s of clients) if (!s.destroyed) s.write(f);
}

function onClientMessage(text) {
  let m;
  try { m = JSON.parse(text); } catch { return; }
  if (m.t === 'bpm' && Number.isFinite(m.bpm) && m.bpm >= 20 && m.bpm <= 999) carSend('bpm ' + m.bpm.toFixed(3));
  if ((m.t === 'play' || m.t === 'stop') && linkMicros() !== null) carSend((m.t === 'play' ? 'start-playing ' : 'stop-playing ') + linkMicros());
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('samppl Link helper · Carabiner ' + (status ? 'connected, ' + status.peers + ' Link peer(s) at ' + status.bpm.toFixed(1) + ' BPM' : 'not running') + '\n');
});

server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || !okOrigin(req.headers.origin)) { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock.setNoDelay(true);
  clients.add(sock);
  log('samppl connected (' + req.headers.origin + ')');
  sock.write(frame(JSON.stringify(status ? { t: 'status', bpm: status.bpm, beat: status.beat, peers: status.peers, playing: status.playing === true } : { t: 'down' })));
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const op = buf[0] & 15, masked = buf[1] & 128;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { sock.destroy(); return; }   // nothing samppl sends is that big
      if (!masked) { sock.destroy(); return; }            // clients must mask
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4), data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (op === 1) onClientMessage(data.toString('utf8'));
      else if (op === 8) { sock.end(Buffer.from([0x88, 0])); return; }
      else if (op === 9) sock.write(Buffer.concat([Buffer.from([0x8a, data.length]), data]));
    }
  });
  const bye = () => { if (clients.delete(sock)) log('samppl disconnected'); };
  sock.on('close', bye);
  sock.on('error', bye);
});

function log(s) { console.log(new Date().toTimeString().slice(0, 8) + '  ' + s); }

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  server.listen(PORT, '127.0.0.1', () => {
    log('samppl Link helper on ws://127.0.0.1:' + PORT + ' · looking for Carabiner on ' + CARABINER_PORT);
    log('In samppl: open the metronome and turn on "Link"');
  });
  connectCarabiner();
}
