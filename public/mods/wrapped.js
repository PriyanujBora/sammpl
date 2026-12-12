// samppl Wrapped (lazy-loaded): your year, from real numbers the Worker
// counts (GET /api/wrapped). One card, a few big numbers, and a plain-text
// version to paste anywhere. No AI, nothing made up: a stat that is zero is
// left out rather than dressed up.

const CSS = `
.wr-back{position:fixed;inset:0;z-index:80;display:grid;place-items:center;background:rgba(10,6,30,.72);padding:16px;}
.wr-card{position:relative;width:min(420px,100%);max-height:calc(100vh - 32px);overflow:auto;border-radius:24px;padding:28px 24px 22px;
  background:linear-gradient(160deg,#FF5FA8 0%,#FFB13D 45%,#FFD23F 100%);color:#1B0F45;box-shadow:0 24px 60px rgba(0,0,0,.45);}
.wr-eyebrow{margin:0;font-size:13px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;opacity:.8;}
.wr-title{margin:6px 0 18px;font-size:34px;line-height:1.05;font-weight:900;letter-spacing:-.02em;}
.wr-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
.wr-stat{background:rgba(255,255,255,.55);border-radius:16px;padding:12px 14px;}
.wr-stat.wide{grid-column:1 / -1;}
.wr-n{display:block;font-size:30px;font-weight:900;line-height:1.05;}
.wr-l{display:block;margin-top:2px;font-size:13px;font-weight:600;opacity:.8;}
.wr-empty{margin:8px 0 0;font-size:15px;font-weight:600;}
.wr-foot{display:flex;gap:8px;margin-top:18px;}
.wr-btn{flex:1;height:42px;border:0;border-radius:12px;font:inherit;font-weight:700;cursor:pointer;}
.wr-btn.primary{background:#1B0F45;color:#fff;}
.wr-btn.quiet{background:rgba(255,255,255,.6);color:#1B0F45;}
.wr-x{position:absolute;top:12px;right:12px;width:34px;height:34px;border:0;border-radius:50%;background:rgba(255,255,255,.5);color:#1B0F45;font-size:20px;cursor:pointer;}
`;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
function num(n) { return Number(n || 0).toLocaleString(); }

// The stats worth showing, in order.
export function statsOf(d) {
  const out = [];
  if (d.samppls) out.push({ n: num(d.samppls), l: d.samppls === 1 ? 'samppl made' : 'samppls made' });
  if (d.hits) out.push({ n: num(d.hits), l: 'keys played in them' });
  if (d.sounds) out.push({ n: num(d.sounds), l: d.sounds === 1 ? 'sound flipped' : 'sounds flipped' });
  if (d.month) out.push({ n: d.month, l: 'your busiest month' });
  if (d.top && d.top.title) out.push({ n: d.top.title, l: 'flipped ' + d.top.n + (d.top.n === 1 ? ' time' : ' times'), wide: true });
  if (d.daily && d.daily.posts) out.push({ n: num(d.daily.posts), l: d.daily.posts === 1 ? 'Daily Samppl posted' : 'Daily Samppls posted' });
  if (d.daily && d.daily.fires) out.push({ n: num(d.daily.fires) + ' \u{1F525}', l: 'fires from everyone' });
  if (d.daily && d.daily.picks) out.push({ n: num(d.daily.picks), l: d.daily.picks === 1 ? 'staff pick' : 'staff picks' });
  if (d.shares) out.push({ n: num(d.shares), l: d.shares === 1 ? 'link shared' : 'links shared' });
  if (d.remixes) out.push({ n: num(d.remixes), l: d.remixes === 1 ? 'remix of your samppls' : 'remixes of your samppls' });
  return out;
}

export function wrappedText(d, url) {
  const lines = [`My ${d.year} in samppl`];
  statsOf(d).forEach((s) => lines.push(`${s.n} · ${s.l}`));
  if (url) lines.push(url);
  return lines.join('\n');
}

export function openWrapped(d, opts = {}) {
  if (!document.getElementById('wr-style')) {
    const st = document.createElement('style');
    st.id = 'wr-style';
    st.textContent = CSS;
    document.head.append(st);
  }
  const back = el('div', 'wr-back');
  back.setAttribute('role', 'dialog');
  back.setAttribute('aria-modal', 'true');
  back.setAttribute('aria-label', `Your ${d.year} in samppl`);
  const card = el('div', 'wr-card');
  const x = el('button', 'wr-x', '×');
  x.type = 'button';
  x.setAttribute('aria-label', 'Close');
  card.append(x, el('p', 'wr-eyebrow', 'samppl Wrapped'), el('h2', 'wr-title', (d.by ? '@' + d.by + '’s ' : 'Your ') + d.year));
  const stats = statsOf(d);
  if (stats.length) {
    const grid = el('div', 'wr-grid');
    stats.forEach((s) => {
      const c = el('div', 'wr-stat' + (s.wide ? ' wide' : ''));
      c.append(el('span', 'wr-n', s.n), el('span', 'wr-l', s.l));
      grid.append(c);
    });
    card.append(grid);
  } else {
    card.append(el('p', 'wr-empty', 'Nothing saved this year yet. Make a samppl and save it, and this fills up.'));
  }
  const foot = el('div', 'wr-foot');
  const copy = el('button', 'wr-btn primary', 'Copy it');
  copy.type = 'button';
  const close = el('button', 'wr-btn quiet', 'Close');
  close.type = 'button';
  foot.append(copy, close);
  if (stats.length) card.append(foot); else card.append((foot.firstChild.remove(), foot));
  back.append(card);
  document.body.append(back);
  const prev = document.activeElement;
  function done() {
    back.remove();
    document.removeEventListener('keydown', onKey, true);
    if (prev && prev.focus) prev.focus({ preventScroll: true });
  }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } }
  document.addEventListener('keydown', onKey, true);
  x.addEventListener('click', done);
  close.addEventListener('click', done);
  back.addEventListener('click', (e) => { if (e.target === back) done(); });
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(wrappedText(d, opts.url)); copy.textContent = 'Copied'; }
    catch (err) { copy.textContent = 'Couldn’t copy'; }
  });
  close.focus();
  return done;
}
