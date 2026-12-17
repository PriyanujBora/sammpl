// Daily Samppl sheet: one modal that shows today's sound and today's board.
// Usage: const sheet = createDailySheet(host); sheet.open();
// All user content (handles, titles) is written with textContent, never innerHTML.

const PALETTE = ['#FF5FA8', '#FF9A2E', '#FFD93D', '#8BEA3A', '#45D7FF', '#FFC9A8'];
const STYLE_ID = 'daily-sheet-css';
const SVG_NS = 'http://www.w3.org/2000/svg';
const PLAY_PATH = 'M8 5v14l11-7z';
const DOTS_PATH = 'M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z';
const POST_ERR = {
  signin: 'Sign in to post',
  limit: "You've posted 3 today — come back tomorrow",
  too_long: 'Keep it under 30 seconds',
};
const POST_ERR_DEFAULT = "Couldn't post — try again";
const POST_REASON = {
  'no-take': "Play today's sound, record a samppl, then post it here.",
  'other-track': "Your samppl isn't on today's sound — play today's sound and record one.",
};

const CSS = `
.dly-backdrop{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(7,7,9,.62);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);}
.dly-backdrop[hidden],.dly-panel [hidden]{display:none !important;}
.dly-panel{box-sizing:border-box;width:min(520px,calc(100vw - 32px));max-height:min(86vh,760px);display:flex;flex-direction:column;background:var(--surface,#141418);color:var(--ink,#F4F2EE);border:1px solid var(--line-2,rgba(255,255,255,.12));border-radius:20px;box-shadow:0 24px 64px rgba(0,0,0,.55);font-family:var(--font-ui,system-ui,-apple-system,"Segoe UI",sans-serif);font-size:15px;line-height:1.4;overflow:hidden;animation:dly-in .22s var(--ease,ease-out);}
.dly-head{display:flex;align-items:flex-start;gap:12px;padding:20px 20px 14px;border-bottom:1px solid var(--line,rgba(255,255,255,.07));flex:none;}
.dly-head-text{flex:1;min-width:0;}
.dly-eyebrow{margin:0 0 4px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--pop-pink,#FF5FA8);}
.dly-title{margin:0;font-family:var(--font-display,var(--font-ui,system-ui,sans-serif));font-size:22px;line-height:1.2;font-weight:700;color:var(--ink,#F4F2EE);}
.dly-pick{display:inline-block;margin-left:8px;padding:1px 7px;border-radius:999px;background:var(--pop-pink,#FF5FA8);color:var(--pop-ink,#1B0F45);font-size:11px;font-weight:700;vertical-align:1px;}
.dly-pick[hidden]{display:none;}
.dly-theme{margin:8px 0 0;padding:6px 10px;border-radius:10px;background:rgba(255,210,63,.12);color:var(--ink-2,#C9C7C0);font-size:13px;line-height:1.35;}
.dly-theme b{color:var(--pop-yellow,#FFD23F);font-weight:700;}
.dly-track{margin:4px 0 0;font-size:14px;color:var(--ink-3,#86847E);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.dly-body{flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:18px 20px 22px;}
.dly-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border-radius:999px;border:1px solid transparent;font:inherit;font-weight:700;font-size:15px;cursor:pointer;}
.dly-primary{width:100%;background:var(--pop-pink,#FF5FA8);color:var(--pop-ink,#141217);}
.dly-secondary{background:var(--surface-3,#22222A);color:var(--ink,#F4F2EE);border-color:var(--line-2,rgba(255,255,255,.12));}
.dly-small{min-height:36px;padding:0 14px;font-size:14px;}
.dly-btn:disabled{opacity:.5;cursor:default;}
.dly-link-btn{min-height:36px;padding:0 6px;background:none;border:0;font:inherit;font-weight:700;color:var(--pop-yellow,#FFD93D);text-decoration:underline;text-underline-offset:3px;cursor:pointer;border-radius:8px;}
.dly-icon-btn{box-sizing:border-box;flex:none;width:36px;height:36px;display:inline-flex;align-items:center;justify-content:center;padding:0;border-radius:50%;border:1px solid var(--line-2,rgba(255,255,255,.12));background:var(--surface-2,#1B1B21);color:var(--ink,#F4F2EE);font:inherit;font-size:22px;line-height:1;cursor:pointer;}
.dly-post{margin:16px 0 22px;padding:14px;border:1px solid var(--line,rgba(255,255,255,.07));border-radius:14px;background:var(--surface-2,#1B1B21);display:flex;flex-direction:column;gap:10px;}
.dly-msg{margin:0;font-size:14px;color:var(--ink-2,#BDBAB4);}
.dly-msg.dly-err{color:#FF8FB8;}
.dly-msg.dly-muted{color:var(--ink-3,#86847E);}
.dly-post-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}
.dly-post-actions:empty{display:none;}
.dly-post-actions .dly-secondary{width:100%;}
.dly-grid-wrap{display:flex;flex-direction:column;gap:10px;width:100%;}
.dly-grid{margin:0;font-size:20px;line-height:1.15;letter-spacing:1px;white-space:pre;text-align:center;}
.dly-board-head{display:flex;align-items:baseline;gap:8px;margin:0 0 4px;}
.dly-h3{margin:0;font-size:16px;font-weight:700;color:var(--ink,#F4F2EE);}
.dly-count{font-size:13px;color:var(--ink-3,#86847E);font-variant-numeric:tabular-nums;}
.dly-note{margin:8px 0 0;padding:8px 12px;border-radius:10px;background:var(--surface-2,#1B1B21);font-size:14px;color:var(--ink-2,#BDBAB4);}
.dly-list{list-style:none;margin:0;padding:0;}
.dly-item{border-bottom:1px solid var(--line,rgba(255,255,255,.07));}
.dly-item:last-child{border-bottom:0;}
.dly-row{display:flex;align-items:center;gap:12px;padding:10px 0;min-width:0;}
.dly-avatar{flex:none;width:28px;height:28px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:var(--pop-ink,#141217);}
.dly-meta{flex:1;min-width:0;}
.dly-handle{font-weight:700;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.dly-sub{margin-top:2px;font-size:13px;color:var(--ink-3,#86847E);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.dly-actions{display:flex;align-items:center;gap:2px;flex:none;}
.dly-fire{box-sizing:border-box;height:36px;min-width:52px;padding:0 10px;display:inline-flex;align-items:center;gap:4px;border-radius:999px;border:1px solid var(--line-2,rgba(255,255,255,.12));background:transparent;color:var(--ink,#F4F2EE);font:inherit;font-size:14px;font-weight:700;cursor:pointer;}
.dly-fire[aria-pressed="true"]{border-color:var(--pop-yellow,#FFD93D);background:rgba(255,217,61,.12);}
.dly-fire:disabled{cursor:default;opacity:1;}
.dly-fire-n{font-variant-numeric:tabular-nums;}
.dly-fire[aria-pressed="true"] .dly-fire-n{color:var(--pop-yellow,#FFD93D);}
.dly-text-btn{height:36px;padding:0 8px;background:none;border:0;border-radius:8px;font:inherit;font-size:14px;font-weight:600;color:var(--ink-2,#BDBAB4);cursor:pointer;}
.dly-more-wrap{position:relative;}
.dly-menu{position:absolute;right:0;top:calc(100% + 6px);z-index:5;min-width:140px;padding:6px;display:flex;flex-direction:column;background:var(--surface-3,#22222A);border:1px solid var(--line-2,rgba(255,255,255,.12));border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.45);}
.dly-menu-item{min-height:36px;padding:0 12px;border:0;border-radius:8px;background:none;color:var(--ink,#F4F2EE);font:inherit;font-size:14px;text-align:left;cursor:pointer;}
.dly-menu-item:hover{background:var(--surface-2,#1B1B21);}
.dly-confirm{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:0 0 12px 40px;font-size:14px;color:var(--ink-2,#BDBAB4);}
.dly-confirm-text{flex:1 1 100%;}
.dly-status{position:relative;padding:12px 0 4px;}
.dly-empty-text{margin:0 0 12px;font-size:14px;color:var(--ink-3,#86847E);}
.dly-sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;padding:0;}
.dly-skel{pointer-events:none;}
.dly-skel-dot,.dly-skel-bar,.dly-skel-pill{background:linear-gradient(90deg,var(--surface-2,#1B1B21) 25%,var(--surface-3,#22222A) 50%,var(--surface-2,#1B1B21) 75%);background-size:200% 100%;animation:dly-shimmer 1.3s linear infinite;}
.dly-skel-dot{flex:none;width:28px;height:28px;border-radius:50%;}
.dly-skel-lines{flex:1;display:flex;flex-direction:column;gap:8px;min-width:0;}
.dly-skel-bar{height:12px;border-radius:6px;}
.dly-w1{width:40%;}
.dly-w2{width:65%;}
.dly-skel-pill{flex:none;width:96px;height:36px;border-radius:999px;}
.dly-panel button:focus{outline:none;}
.dly-panel button:focus-visible{outline:2px solid #FFD93D;outline-offset:2px;}
@keyframes dly-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes dly-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media (max-width:560px){
  .dly-backdrop{align-items:flex-end;padding:0;}
  .dly-panel{width:100%;max-height:88vh;border-radius:20px 20px 0 0;border-bottom:0;animation-name:dly-sheet-in;}
  .dly-head{padding:18px 16px 14px;}
  .dly-body{padding:16px 16px 22px;}
  .dly-post{margin-top:14px;}
  .dly-confirm{padding-left:40px;}
}
@keyframes dly-sheet-in{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){
  .dly-panel,.dly-skel-dot,.dly-skel-bar,.dly-skel-pill{animation:none !important;}
  .dly-backdrop{-webkit-backdrop-filter:none;backdrop-filter:none;}
}
`;

let uid = 0;

function el(tag, opts, kids) {
  const node = document.createElement(tag);
  if (opts) {
    if (opts.cls) node.className = opts.cls;
    if (opts.text !== undefined) node.textContent = String(opts.text);
    if (opts.attrs) {
      for (const k of Object.keys(opts.attrs)) {
        const v = opts.attrs[k];
        if (v === false || v === null || v === undefined) continue;
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    if (opts.on) for (const t of Object.keys(opts.on)) node.addEventListener(t, opts.on[t]);
  }
  if (kids) for (const c of kids) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

function icon(d) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '16');
  s.setAttribute('height', '16');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('focusable', 'false');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', d);
  p.setAttribute('fill', 'currentColor');
  s.append(p);
  return s;
}

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement('style');
  s.id = STYLE_ID;
  s.textContent = CSS;
  document.head.append(s);
}

function cleanHandle(by) {
  return String(by || '').replace(/^@+/, '') || 'someone';
}

function colorFor(handle) {
  let hash = 0;
  for (const ch of handle) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

function subText(data) {
  const k = data && typeof data.k === 'string' ? data.k : '';
  const toks = k ? k.split(',').filter(Boolean) : [];
  let maxEnd = 0;
  for (const tok of toks) {
    const parts = tok.split('.');
    const t = parseInt(parts[1], 36) || 0;
    const d = parseInt(parts[2], 36) || 0;
    if (t + d > maxEnd) maxEnd = t + d;
  }
  const secs = (maxEnd / 100).toFixed(1);
  return `${toks.length} ${toks.length === 1 ? 'hit' : 'hits'} · ${secs}s`;
}

function trackLine(track) {
  if (!track) return 'Today’s sound unavailable';
  const bpm = track.bpm ? ` · ${track.bpm} BPM` : '';
  return `${track.title || 'Untitled'}${bpm}`;
}

export function createDailySheet(host) {
  const h = host || {};
  const id = ++uid;
  const titleId = `dly-title-${id}`;
  const boardId = `dly-board-${id}`;
  const ui = {};
  let built = false;
  let isOpen = false;
  let daily = null;
  let flips = [];
  let loadState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
  let loadSeq = 0;
  let lastNote = '';
  let postNote = null; // { text, err, signin }
  let postBusy = false;
  let postDone = false;
  let openMenuCloser = null;

  // Fire-and-forget host call (play, sign-in, lifecycle). Never throws into the sheet.
  function callHost(name, ...args) {
    const fn = h[name];
    if (typeof fn !== 'function') return;
    try {
      const r = fn(...args);
      if (r && typeof r.catch === 'function') r.catch((err) => console.error(err));
    } catch (err) {
      console.error(err);
    }
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    if (openMenuCloser) openMenuCloser();
    ui.backdrop.hidden = true;
    try {
      if (typeof h.onClose === 'function') h.onClose();
    } catch (err) {
      console.error(err);
    }
  }

  function focusables() {
    return Array.from(ui.panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter((n) => !n.disabled && !n.closest('[hidden]'));
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (openMenuCloser) openMenuCloser();
      else close();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = focusables();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = ui.panel.contains(active);
    if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  }

  function build() {
    ensureStyle();

    ui.close = el('button', {
      cls: 'dly-icon-btn',
      attrs: { type: 'button', 'aria-label': 'Close' },
      text: '×',
      on: { click: () => close() },
    });
    ui.eyebrow = el('p', { cls: 'dly-eyebrow', text: 'Daily Samppl' });
    ui.title = el('h2', { cls: 'dly-title', attrs: { id: titleId }, text: "Today's sound" });
    ui.track = el('p', { cls: 'dly-track', text: 'Loading…' });
    ui.theme = el('p', { cls: 'dly-theme', attrs: { hidden: true } });
    const head = el('header', { cls: 'dly-head' }, [
      el('div', { cls: 'dly-head-text' }, [ui.eyebrow, ui.title, ui.track, ui.theme]),
      ui.close,
    ]);

    ui.play = el('button', {
      cls: 'dly-btn dly-primary',
      attrs: { type: 'button', disabled: true },
      text: "Play today's sound",
      on: { click: onPlayToday },
    });

    ui.postMsg = el('p', { cls: 'dly-msg', attrs: { role: 'status' } });
    ui.postActions = el('div', { cls: 'dly-post-actions' });
    ui.post = el('div', { cls: 'dly-post' }, [ui.postMsg, ui.postActions]);

    ui.count = el('span', { cls: 'dly-count' });
    ui.order = el('select', {
      attrs: { 'aria-label': 'Sort community remixes' },
      on: { change: renderBoard },
    }, ['Popular', 'Newest', 'Fewest votes'].map(text => el('option', {text})));
    ui.note = el('p', { cls: 'dly-note', attrs: { role: 'status', hidden: true } });
    ui.list = el('ul', { cls: 'dly-list' });
    ui.status = el('div', { cls: 'dly-status', attrs: { hidden: true } });
    ui.board = el('section', { cls: 'dly-board', attrs: { 'aria-labelledby': boardId, 'aria-busy': 'false' } }, [
      el('div', { cls: 'dly-board-head' }, [
        el('h3', { cls: 'dly-h3', attrs: { id: boardId }, text: "Today's board" }),
        ui.count,
        ui.order,
      ]),
      ui.note,
      ui.list,
      ui.status,
    ]);

    ui.body = el('div', { cls: 'dly-body' }, [ui.play, ui.post, ui.board]);
    ui.panel = el('div', {
      cls: 'dly-panel',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    }, [head, ui.body]);
    ui.backdrop = el('div', { cls: 'dly-backdrop', attrs: { hidden: true } }, [ui.panel]);

    ui.backdrop.addEventListener('click', (e) => {
      if (e.target === ui.backdrop) close();
    });
    ui.panel.addEventListener('keydown', onKey);
    ui.panel.addEventListener('click', (e) => {
      if (openMenuCloser && !e.target.closest('.dly-more-wrap')) openMenuCloser();
    });
    document.body.append(ui.backdrop);
    built = true;
  }

  function onPlayToday() {
    if (!daily || !daily.track) return;
    close();
    callHost('playTrack', daily);
  }

  function renderHead() {
    if (daily) {
      ui.eyebrow.textContent = daily.num != null ? `Daily Samppl #${daily.num}` : 'Daily Samppl';
      ui.track.textContent = trackLine(daily.track);
      const th = daily.theme;
      if (th && th.title) {
        ui.theme.replaceChildren(el('b', { text: 'This week · ' + th.title }), document.createTextNode(th.rule ? ' ' + th.rule : ''));
        ui.theme.hidden = false;
      } else ui.theme.hidden = true;
    } else {
      ui.eyebrow.textContent = 'Daily Samppl';
      ui.track.textContent = loadState === 'error' ? "Couldn't load today's sound." : 'Loading…';
    }
  }

  function renderPlay() {
    ui.play.disabled = !(daily && daily.track);
  }

  function signInButton() {
    return el('button', {
      cls: 'dly-link-btn',
      attrs: { type: 'button' },
      text: 'Sign in',
      on: {
        click: () => {
          close();
          callHost('signIn');
        },
      },
    });
  }

  function postButton() {
    const btn = el('button', {
      cls: 'dly-btn dly-secondary',
      attrs: { type: 'button' },
      text: "Post your samppl to today's board",
    });
    btn.addEventListener('click', () => onPost(btn));
    return btn;
  }

  // After posting: your samppl as coloured squares, to paste in a chat or a post.
  function gridButton() {
    let text = '';
    try { text = typeof h.gridText === 'function' ? h.gridText(daily) : ''; } catch (_) { text = ''; }
    if (!text) return null;
    const btn = el('button', { cls: 'dly-btn dly-secondary', attrs: { type: 'button' }, text: 'Copy your grid' });
    const preview = el('pre', { cls: 'dly-grid', attrs: { 'aria-hidden': 'true' }, text: text.split('\n').slice(1, -2).join('\n') });
    btn.addEventListener('click', async () => {
      let ok = false;
      try { ok = typeof h.copy === 'function' ? !!(await h.copy(text)) : false; } catch (_) { ok = false; }
      btn.textContent = ok ? 'Copied — paste it anywhere' : "Couldn't copy";
      setTimeout(() => { btn.textContent = 'Copy your grid'; }, 2400);
    });
    const wrap = el('div', { cls: 'dly-grid-wrap' }, [preview, btn]);
    return wrap;
  }

  async function onPost(btn) {
    if (postBusy) return;
    postBusy = true;
    btn.disabled = true;
    btn.textContent = 'Posting…';
    let res;
    try {
      res = await h.post();
    } catch (_) {
      res = { error: 'network' };
    }
    postBusy = false;
    if (res && res.id) {
      postDone = true;
      postNote = { text: "Posted — it's on the board", err: false, signin: false };
      renderPost();
      refresh();
      return;
    }
    const code = (res && res.error) || 'network';
    postNote = { text: POST_ERR[code] || POST_ERR_DEFAULT, err: true, signin: code === 'signin' };
    renderPost();
  }

  function renderPost() {
    const actions = ui.postActions;
    actions.textContent = '';
    ui.postMsg.textContent = '';
    ui.postMsg.className = 'dly-msg';

    let ps = { ok: false, reason: 'no-take' };
    try {
      if (typeof h.postState === 'function') ps = h.postState() || ps;
    } catch (_) {
      // keep the safe default above
    }

    if (postNote) {
      ui.postMsg.textContent = postNote.text;
      if (postNote.err) ui.postMsg.classList.add('dly-err');
      if (postNote.signin) {
        actions.append(signInButton());
        return;
      }
    }
    if (postDone) {
      const grid = gridButton();
      if (grid) actions.append(grid);
      return;
    }
    if (ps.ok) {
      actions.append(postButton());
      return;
    }
    if (postNote) return;
    if (ps.reason === 'signin') {
      ui.postMsg.textContent = 'Sign in to post your samppl.';
      actions.append(signInButton());
      return;
    }
    ui.postMsg.textContent = POST_REASON[ps.reason] || POST_REASON['no-take'];
    ui.postMsg.classList.add('dly-muted');
  }

  function skeletonRow() {
    return el('li', { cls: 'dly-item dly-skel', attrs: { 'aria-hidden': 'true' } }, [
      el('div', { cls: 'dly-row' }, [
        el('span', { cls: 'dly-skel-dot' }),
        el('span', { cls: 'dly-skel-lines' }, [
          el('span', { cls: 'dly-skel-bar dly-w1' }),
          el('span', { cls: 'dly-skel-bar dly-w2' }),
        ]),
        el('span', { cls: 'dly-skel-pill' }),
      ]),
    ]);
  }

  function renderBoard() {
    const ready = loadState === 'ready';
    ui.count.textContent = ready ? String(flips.length) : '';
    ui.order.hidden = !ready || flips.length < 2;
    ui.board.setAttribute('aria-busy', loadState === 'loading' ? 'true' : 'false');
    ui.note.hidden = !lastNote;
    ui.note.textContent = lastNote;
    ui.list.textContent = '';
    ui.status.textContent = '';
    ui.status.hidden = true;
    ui.list.hidden = false;
    openMenuCloser = null;

    if (loadState === 'loading') {
      for (let i = 0; i < 3; i++) ui.list.append(skeletonRow());
      ui.status.hidden = false;
      ui.status.append(el('p', { cls: 'dly-sr', text: "Loading today's board…" }));
    } else if (loadState === 'error') {
      ui.list.hidden = true;
      ui.status.hidden = false;
      ui.status.append(
        el('p', { cls: 'dly-empty-text', text: "Couldn't load today's board." }),
        el('button', {
          cls: 'dly-btn dly-secondary dly-small',
          attrs: { type: 'button' },
          text: 'Try again',
          on: {
            click: () => {
              loadState = 'loading';
              renderBoard();
              load();
            },
          },
        }),
      );
    } else if (ready && !flips.length) {
      ui.list.hidden = true;
      ui.status.hidden = false;
      ui.status.append(el('p', {
        cls: 'dly-empty-text',
        text: "No samppls yet today. Be the first — play today's sound and post yours.",
      }));
    } else if (ready) {
      const ordered = flips.slice();
      if (ui.order.value === 'Newest') ordered.sort((a,b) => b.at-a.at);
      if (ui.order.value === 'Fewest votes') ordered.sort((a,b) => a.fires-b.fires || b.at-a.at);
      for (const flip of ordered) ui.list.append(rowItem(flip));
    }
  }

  function rowItem(flip) {
    const handle = cleanHandle(flip.by);
    const avatar = el('span', {
      cls: 'dly-avatar',
      attrs: { 'aria-hidden': 'true' },
      text: handle.charAt(0).toUpperCase() || '?',
    });
    avatar.style.background = colorFor(handle);

    const pickBadge = el('span', { cls: 'dly-pick', text: 'Staff pick', attrs: { hidden: !flip.pick } });
    const meta = el('div', { cls: 'dly-meta' }, [
      el('div', { cls: 'dly-handle' }, [document.createTextNode('@' + handle), pickBadge]),
      el('div', { cls: 'dly-sub', text: subText(flip.data) }),
    ]);

    const playBtn = el('button', {
      cls: 'dly-icon-btn',
      attrs: { type: 'button', 'aria-label': `Play @${handle}'s samppl` },
      on: {
        click: () => {
          close();
          callHost('playFlip', flip, daily);
        },
      },
    }, [icon(PLAY_PATH)]);

    const fireN = el('span', { cls: 'dly-fire-n' });
    const fireBtn = el('button', { cls: 'dly-fire', attrs: { type: 'button' } }, [
      el('span', { attrs: { 'aria-hidden': 'true' }, text: '\u{1F525}' }),
      fireN,
    ]);
    const paintFire = () => {
      const n = flip.fires || 0;
      fireN.textContent = String(n);
      fireBtn.setAttribute('aria-label', `Fire, ${n}`);
      fireBtn.setAttribute('aria-pressed', flip.fired ? 'true' : 'false');
      fireBtn.disabled = !!flip.fired;
    };
    fireBtn.addEventListener('click', () => onFire(flip, paintFire));
    paintFire();

    const remixBtn = el('button', {
      cls: 'dly-text-btn',
      attrs: { type: 'button' },
      text: 'Remix',
      on: {
        click: () => {
          close();
          callHost('remixFlip', flip, daily);
        },
      },
    });

    // "More" menu with one item: Report (or Delete on your own samppl).
    const confirmText = el('span', { cls: 'dly-confirm-text' });
    const yesBtn = el('button', { cls: 'dly-btn dly-small dly-primary', attrs: { type: 'button' }, text: 'Yes' });
    const noBtn = el('button', { cls: 'dly-btn dly-small dly-secondary', attrs: { type: 'button' }, text: 'No' });
    const confirmBox = el('div', { cls: 'dly-confirm', attrs: { hidden: true } }, [confirmText, yesBtn, noBtn]);
    let pendingKind = '';

    const ask = (kind) => {
      pendingKind = kind;
      confirmText.textContent = kind === 'delete' ? 'Delete this samppl from the board?' : 'Report this samppl?';
      yesBtn.disabled = false;
      confirmBox.hidden = false;
      noBtn.focus();
    };

    yesBtn.addEventListener('click', () => confirmAction(flip, pendingKind, yesBtn, confirmText));
    noBtn.addEventListener('click', () => {
      confirmBox.hidden = true;
      moreBtn.focus();
    });

    const menuItem = el('button', {
      cls: 'dly-menu-item',
      attrs: { type: 'button' },
      text: flip.mine ? 'Delete' : 'Report',
      on: {
        click: () => {
          closeMenu();
          ask(flip.mine ? 'delete' : 'report');
        },
      },
    });
    const menuKids = [menuItem];
    if (daily && daily.admin && h.pick) {
      const pickItem = el('button', {
        cls: 'dly-menu-item',
        attrs: { type: 'button' },
        text: flip.pick ? 'Unpick' : 'Staff pick',
        on: {
          click: () => {
            closeMenu();
            const want = !flip.pick;
            Promise.resolve().then(() => h.pick(flip.id, want)).then(() => {
              flip.pick = want ? 1 : 0;
              pickBadge.hidden = !flip.pick;
              pickItem.textContent = flip.pick ? 'Unpick' : 'Staff pick';
            }).catch(() => {});
          },
        },
      });
      menuKids.push(pickItem);
    }
    const menu = el('div', { cls: 'dly-menu', attrs: { hidden: true } }, menuKids);
    const moreBtn = el('button', {
      cls: 'dly-icon-btn dly-more',
      attrs: { type: 'button', 'aria-label': 'More actions', 'aria-haspopup': 'true', 'aria-expanded': 'false' },
    }, [icon(DOTS_PATH)]);
    const moreWrap = el('div', { cls: 'dly-more-wrap' }, [moreBtn, menu]);

    function closeMenu() {
      menu.hidden = true;
      moreBtn.setAttribute('aria-expanded', 'false');
      if (openMenuCloser === closeMenu) openMenuCloser = null;
    }

    moreBtn.addEventListener('click', () => {
      const willOpen = menu.hidden;
      if (openMenuCloser) openMenuCloser();
      if (willOpen) {
        menu.hidden = false;
        moreBtn.setAttribute('aria-expanded', 'true');
        openMenuCloser = closeMenu;
        menuItem.focus();
      }
    });

    const row = el('div', { cls: 'dly-row' }, [
      avatar,
      meta,
      el('div', { cls: 'dly-actions' }, [playBtn, fireBtn, remixBtn, moreWrap]),
    ]);
    return el('li', { cls: 'dly-item' }, [row, confirmBox]);
  }

  function onFire(flip, paint) {
    if (flip.fired) return;
    flip.fired = true;
    flip.fires = (flip.fires || 0) + 1;
    paint();
    Promise.resolve()
      .then(() => h.fire(flip.id))
      .then((res) => {
        if (res && typeof res.fires === 'number') flip.fires = res.fires;
        flip.fired = true;
      })
      .catch(() => {
        flip.fired = false;
        flip.fires = Math.max(0, (flip.fires || 1) - 1);
      })
      .then(paint);
  }

  async function confirmAction(flip, kind, yes, text) {
    yes.disabled = true;
    try {
      if (kind === 'delete') await h.remove(flip.id);
      else await h.report(flip.id);
    } catch (_) {
      yes.disabled = false;
      text.textContent = kind === 'delete' ? "Couldn't delete — try again." : "Couldn't report — try again.";
      return;
    }
    flips = flips.filter((f) => f !== flip);
    lastNote = kind === 'report' ? 'Thanks — reported' : '';
    renderBoard();
  }

  async function load() {
    const seq = ++loadSeq;
    let data = null;
    try {
      data = await h.fetchDaily();
    } catch (_) {
      if (seq !== loadSeq) return;
      loadState = 'error';
      renderHead();
      renderPlay();
      renderBoard();
      return;
    }
    if (seq !== loadSeq) return;
    daily = data || null;
    flips = data && Array.isArray(data.flips) ? data.flips.slice() : [];
    loadState = 'ready';
    const top = ui.body.scrollTop;
    renderHead();
    renderPlay();
    renderBoard();
    ui.body.scrollTop = top;
  }

  function open() {
    if (!built) build();
    if (isOpen) return;
    isOpen = true;
    daily = null;
    flips = [];
    postDone = false;
    postNote = null;
    lastNote = '';
    loadState = 'loading';
    ui.backdrop.hidden = false;
    ui.body.scrollTop = 0;
    renderHead();
    renderPlay();
    renderPost();
    renderBoard();
    ui.close.focus();
    load();
  }

  function refresh() {
    if (!built) return Promise.resolve();
    return load();
  }

  return {
    open,
    close,
    refresh,
    isOpen: () => isOpen,
  };
}
