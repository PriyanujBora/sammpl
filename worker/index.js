/* samppl Worker
   Serves the static site from ./public and a small JSON API under /api:

     GET    /api/me                       who's signed in + which sign-in options exist
     POST   /api/me/username              pick a username (first sign-in)
     GET    /api/auth/google              start Google sign-in
     GET    /api/auth/google/callback     Google sends people back here
     POST   /api/auth/email               email a one-time sign-in link
     GET    /api/auth/email/verify        the link in the email (shows a "finish" page)
     POST   /api/auth/email/verify        consumes the link, starts a session
     POST   /api/auth/dev                 local testing only (DEV_LOGIN=1 on localhost)
     POST   /api/auth/logout
     GET    /api/search?q=                song search (needs YOUTUBE_API_KEY)
     GET    /api/resolve?u=               where an on.soundcloud.com short link points
     POST   /api/share                    save a layout (+ beat) and get a short link
     GET    /api/share/:id                read a shared layout + its flip count (the landing demo uses this)
     POST   /api/clip                     upload a shared sound (WAV); its audio is kept in R2
     GET    /api/clip/:id                 a shared sound (R2, or D1 for clips from before the move)
     GET    /b/:id                        the app, opened on a shared layout (with link preview)
     GET    /api/beats                    your saved beats
     PUT    /api/beats                    save / update beats (batch)
     PATCH  /api/beats/:id                rename
     DELETE /api/beats/:id

     GET    /api/daily                    today's Daily Samppl: the sound + the flips people made from it
     POST   /api/daily/flips              post a flip of today's sound (signed in, with a username)
     POST   /api/daily/flips/:id/fire     fire a flip (once per person or IP)
     POST   /api/daily/flips/:id/report   report a flip (3 reports hide it)
     DELETE /api/daily/flips/:id          delete your own flip

     GET    /api/pro/checkout             off to the provider's checkout (needs PRO_CHECKOUT_URL)
     POST   /api/pro/webhook              the provider says an order was paid / refunded (signed)

   Sessions: random token in an HttpOnly cookie; only its SHA-256 is stored.
   State-changing requests must come from this site (Origin check +
   SameSite=Lax cookies). */

import { ASSETS_MAP } from './assets.js';
import { dayKey, dailyNumber, trackFor, themeFor } from './daily.js';

const SESSION_COOKIE = 'ytk_session';
const OAUTH_COOKIE = 'ytk_oauth';
const SESSION_DAYS = 60;
const LINK_MINUTES = 15;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const BEAT_ID_RE = /^[A-Za-z0-9_-]{6,24}$/;
const VIDEO_RE = /^[A-Za-z0-9_-]{11}$/;
// A saved song is a YouTube id or "sc:artist/track" (private links keep "/s-…").
const SONG_RE = /^(?:[A-Za-z0-9_-]{11}|sc:[a-z0-9_-]+\/[a-z0-9_-]+(?:\/s-[A-Za-z0-9]+)?|au:[0-9a-f]{12})$/;
const SHARE_ID_RE = /^[A-Za-z0-9]{6,16}$/;
const CLIP_MAX = 1900000;   // what the app sends today (it used to live in a D1 row, max 2 MB)
const ART_RE = /^https:\/\/[a-z0-9.-]*sndcdn\.com\/[^\s"'<>]{1,300}$/;
const TAKE_RE = /^[0-9a-z.,]{1,8000}$/;
const CLIP_ID_RE = /^au:[0-9a-f]{12}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const LENGTHS = [0, 0.25, 0.5, 1, 2];
const MAX_BEATS_PER_USER = 1000;
const MAX_BATCH = 200;
const DAILY_FLIP_RE = /^\/api\/daily\/flips\/([A-Za-z0-9]{8})(\/fire|\/report|\/pick)?$/;
const DAILY_PER_USER = 3;        // flips per person per day
const DAILY_FIRES_PER_DAY = 200; // fires per voter per day
const DAILY_HIDE_REPORTS = 3;    // reports that hide a flip
const DAILY_MAX_MS = 30000;      // longest a daily flip may play
const DAILY_MAX_TOKENS = 400;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Safety switch: YT_VOICES ("1".."5") caps how many YouTube players a
    // page may run. "1" plays every key on the one visible player only.
    ytVoicesCap = /^[1-5]$/.test(String(env.YT_VOICES || "")) ? String(env.YT_VOICES) : "";
    const routed = await routeByHost(request, env, url);
    if (routed) return routed;
    const shareMatch = url.pathname.match(/^\/b\/([A-Za-z0-9]{6,16})\/?$/);
    if (shareMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      try { return await sharePage(request, env, url, shareMatch[1], ctx); }
      catch (err) { console.error('share page error', err && err.stack ? err.stack : err); return env.ASSETS.fetch(new Request(new URL('/', url), request)); }
    }
    // Share sheet before the app's service worker is running: just open the app.
    if (url.pathname === '/share-target') return Response.redirect(new URL('/?shared=none', url).href, 303);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await route(request, env, url, ctx);
    } catch (err) {
      console.error('api error', url.pathname, err && err.stack ? err.stack : err);
      return json({ error: 'server_error' }, 500);
    }
  }
};

/* Addresses (set in wrangler.jsonc vars):
     SITE_HOST (samppl.space)      landing page only; its buttons open the app
     APP_HOST  (app.samppl.space)  the app (no landing HTML/CSS/JS)
     www.SITE_HOST                 -> SITE_HOST
     *.workers.dev                 -> APP_HOST (old address)
   Anywhere else (localhost) the page is the full landing + app, as before;
   ?site=app or ?site=landing mirrors the live host behaviour locally. */
let ytVoicesCap = "";
function applyAssetRewrite(rewriter, opts) {
  const { mode, appUrl, useBuilt, stripLandingJs } = opts || {};
  const stripLanding = mode === 'app';
  rewriter.on('html', {
    element(e) {
      if (mode) e.setAttribute('data-site', mode);
      if (appUrl) e.setAttribute('data-app-url', appUrl);
      if (ytVoicesCap) e.setAttribute('data-yt-voices', ytVoicesCap);
    }
  });
  if (stripLanding) {
    const appTitle = 'samppl — Play & Sample Any Song Online';
    const appDesc = 'Play and sample any song on your keyboard or phone pads. Chop slices, keep time with the metronome, record a beat, and share a short link.';
    const appShortDesc = 'Play and sample any song on your keyboard or phone pads. Chop slices, record a beat, and share a link.';
    rewriter
      .on('title', { element(e) { e.setInnerContent(appTitle); } })
      .on('meta[name="description"]', { element(e) { e.setAttribute('content', appDesc); } })
      .on('link[rel="canonical"]', { element(e) { e.setAttribute('href', 'https://app.samppl.space/'); } })
      .on('meta[property="og:url"]', { element(e) { e.setAttribute('content', 'https://app.samppl.space/'); } })
      .on('meta[property="og:title"]', { element(e) { e.setAttribute('content', appTitle); } })
      .on('meta[property="og:description"]', { element(e) { e.setAttribute('content', appShortDesc); } })
      .on('meta[name="twitter:title"]', { element(e) { e.setAttribute('content', appTitle); } })
      .on('meta[name="twitter:description"]', { element(e) { e.setAttribute('content', appShortDesc); } })
      .on('body', {
        element(e) {
          const cls = (e.getAttribute('class') || '').replace(/\bgate-open\b/g, '').replace(/\s+/g, ' ').trim();
          if (cls) e.setAttribute('class', cls);
          else e.removeAttribute('class');
        }
      })
      .on('#gate', { element(e) { e.remove(); } });
  }
  if (mode === 'landing') {
    rewriter
      .on('link[data-app-only]', { element(e) { e.remove(); } })
      .on('#appLoader', { element(e) { e.remove(); } });
  }
  rewriter
    .on('link[rel="stylesheet"]', {
      element(e) {
        const href = e.getAttribute('href');
        if (stripLanding && href === '/landing.css') { e.remove(); return; }
        if (useBuilt && ASSETS_MAP[href]) e.setAttribute('href', ASSETS_MAP[href]);
      }
    })
    .on('script[src]', {
      element(e) {
        const src = e.getAttribute('src');
        if ((stripLanding || stripLandingJs) && src === '/landing.js') { e.remove(); return; }
        if (useBuilt && ASSETS_MAP[src]) e.setAttribute('src', ASSETS_MAP[src]);
      }
    });
  return rewriter;
}

function markPage(response, mode, appUrl, useBuilt = true) {
  const headers = new Headers(response.headers);
  if (useBuilt) {
    const styleHref = ASSETS_MAP['/style.css'] || '/style.css';
    const links = [
      `<${styleHref}>; rel=preload; as=style`,
      '</fonts/AlloVariableFriendly-core.woff2>; rel=preload; as=font; type=font/woff2; crossorigin',
      '</fonts/AlloVariable-core.woff2>; rel=preload; as=font; type=font/woff2; crossorigin'
    ];
    if (mode === 'landing') {
      const landingHref = ASSETS_MAP['/landing.css'] || '/landing.css';
      links.splice(1, 0, `<${landingHref}>; rel=preload; as=style`);
    }
    headers.set('Link', links.join(', '));
    headers.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=600');
  }
  const wrapped = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
  return applyAssetRewrite(new HTMLRewriter(), { mode, appUrl, useBuilt }).transform(wrapped);
}

async function routeByHost(request, env, url) {
  const isPage = url.pathname === '/' || url.pathname === '/index.html';
  const site = env.SITE_HOST;
  const app = env.APP_HOST;
  if (!site || !app) {
    // Local dev (.dev.vars blanks SITE_HOST/APP_HOST because wrangler dev
    // pretends to be the first custom domain in routes).
    if (isPage) {
      const localSite = url.searchParams.get('site');
      const useBuilt = url.searchParams.get('built') === '1';
      if (localSite === 'app' || localSite === 'landing' || useBuilt) {
        const mode = (localSite === 'app' || localSite === 'landing') ? localSite : null;
        return markPage(await env.ASSETS.fetch(request), mode, mode === 'landing' ? '/?site=app' : null, useBuilt);
      }
    }
    return null;
  }
  const host = url.hostname;
  if (host === 'www.' + site) return Response.redirect('https://' + site + url.pathname + url.search, 301);
  if (host.endsWith('.workers.dev')) return Response.redirect('https://' + app + url.pathname + url.search, 301);
  if (host === site) {
    if (url.pathname.startsWith('/b/')) return Response.redirect('https://' + app + url.pathname, 301);
    if (url.pathname.startsWith('/api/share/') && request.method === 'GET') return null; // landing demo
    if (url.pathname.startsWith('/api/')) return json({ error: 'not_found' }, 404);
    if (isPage) return markPage(await env.ASSETS.fetch(request), 'landing', 'https://' + app + '/', true);
    return null;
  }
  if (host === app && isPage) return markPage(await env.ASSETS.fetch(request), 'app', null, true);
  return null;
}

async function route(request, env, url, ctx) {
  const path = url.pathname;
  const method = request.method;

  // The payment provider posts here from its own servers; the signature is the check.
  if (path === '/api/pro/webhook' && method === 'POST') return proWebhook(request, env);
  if (method !== 'GET' && method !== 'HEAD' && !sameOrigin(request, url)) {
    return json({ error: 'bad_origin' }, 403);
  }
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > (path === '/api/clip' ? CLIP_MAX : 1024 * 1024)) return json({ error: 'too_large' }, 413);

  if (path === '/api/me' && method === 'GET') return getMe(request, env);
  if (path === '/api/me/username' && method === 'POST') return setUsername(request, env);
  if (path === '/api/auth/google' && method === 'GET') return googleStart(request, env, url);
  if (path === '/api/auth/google/callback' && method === 'GET') return googleCallback(request, env, url);
  if (path === '/api/auth/email' && method === 'POST') return emailStart(request, env, url);
  if (path === '/api/auth/email/verify' && method === 'GET') return emailVerifyPage(url);
  if (path === '/api/auth/email/verify' && method === 'POST') return emailVerify(request, env, url);
  if (path === '/api/auth/dev' && method === 'POST') return devLogin(request, env, url);
  if (path === '/api/auth/logout' && method === 'POST') return logout(request, env, url);
  if (path === '/api/search' && method === 'GET') return search(request, env, url);
  if (path === '/api/resolve' && method === 'GET') return resolveShortLink(url);
  if (path === '/api/share' && method === 'POST') return createShare(request, env, url);
  if (path === '/api/clip' && method === 'POST') return createClip(request, env);
  const clipRead = path.match(/^\/api\/clip\/([0-9a-f]{12})$/);
  if (clipRead && (method === 'GET' || method === 'HEAD')) return readClip(env, clipRead[1], method, ctx);
  const shareRead = path.match(/^\/api\/share\/([A-Za-z0-9]{6,16})$/);
  if (shareRead && method === 'GET') return readShare(env, shareRead[1]);
  if (path === '/api/beats' && method === 'GET') return listBeats(request, env);
  if (path === '/api/beats' && method === 'PUT') return saveBeats(request, env);

  const m = path.match(/^\/api\/beats\/([A-Za-z0-9_-]{6,24})$/);
  if (m && method === 'PATCH') return renameBeat(request, env, m[1]);
  if (m && method === 'DELETE') return deleteBeat(request, env, m[1]);

  if (path === '/api/daily' && method === 'GET') return getDaily(request, env);
  if (path === '/api/wrapped' && method === 'GET') return getWrapped(request, env, url);
  if (path === '/api/pro/checkout' && method === 'GET') return proCheckout(request, env, url);
  if (path === '/api/daily/flips' && method === 'POST') return createDailyFlip(request, env);
  const flip = path.match(DAILY_FLIP_RE);
  if (flip) {
    const [, flipId, action] = flip;
    if (action === '/fire' && method === 'POST') return fireDailyFlip(request, env, flipId);
    if (action === '/report' && method === 'POST') return reportDailyFlip(request, env, flipId);
    if (action === '/pick' && method === 'POST') return pickDailyFlip(request, env, flipId);
    if (!action && method === 'DELETE') return deleteDailyFlip(request, env, flipId);
  }

  return json({ error: 'not_found' }, 404);
}

/* ------------------------------------------------------------------ Pro
   One-time purchase on the provider's hosted checkout. Off until the owner
   sets PRO_CHECKOUT_URL (a Polar checkout link or a Dodo payment link) and
   the PRO_WEBHOOK_SECRET secret (the endpoint's whsec_… signing secret).
   Optional PRO_PRODUCT_ID: only that product grants Pro.
   Both providers sign webhooks the Standard Webhooks way:
   HMAC-SHA256(secret, "<webhook-id>.<webhook-timestamp>.<raw body>"). */

const PRO_GRANT = new Set(['order.paid', 'payment.succeeded']);
const PRO_REVOKE = new Set(['order.refunded', 'refund.succeeded']);
const WEBHOOK_TOLERANCE_S = 300;

async function proCheckout(request, env, url) {
  if (!env.PRO_CHECKOUT_URL) return redirect('/?pro=off');
  const user = await currentUser(request, env);
  if (!user) return redirect('/?pro=signin');
  if (user.pro_at) return redirect('/?pro=thanks');
  let dest;
  try { dest = new URL(env.PRO_CHECKOUT_URL); } catch { return redirect('/?pro=off'); }
  if (dest.protocol !== 'https:') return redirect('/?pro=off');
  // Polar reads customer_email + reference_id; Dodo reads email + metadata_*.
  // Each ignores the other's names.
  if (user.email) { dest.searchParams.set('customer_email', user.email); dest.searchParams.set('email', user.email); }
  dest.searchParams.set('reference_id', user.id);
  dest.searchParams.set('metadata_samppl_user', user.id);
  return redirect(dest.toString());
}

function b64ToBytes(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

// Standard Webhooks verification; exported for tests.
export async function verifyWebhook(secret, headers, body, nowS) {
  const id = headers.get('webhook-id');
  const ts = headers.get('webhook-timestamp');
  const sigs = headers.get('webhook-signature');
  if (!id || !ts || !sigs || !/^\d{1,12}$/.test(ts)) return false;
  if (Math.abs((nowS || Math.floor(Date.now() / 1000)) - Number(ts)) > WEBHOOK_TOLERANCE_S) return false;
  let keyBytes;
  try {
    keyBytes = b64ToBytes(String(secret).replace(/^whsec_/, ''));
  } catch { return false; }
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(id + '.' + ts + '.' + body)));
  for (const part of sigs.split(' ')) {
    const [ver, val] = part.split(',');
    if (ver !== 'v1' || !val) continue;
    let given;
    try { given = b64ToBytes(val); } catch { continue; }
    if (sameBytes(given, mac)) return true;
  }
  return false;
}

function proProductMatches(env, data) {
  const pid = env.PRO_PRODUCT_ID;
  if (!pid) return true;
  if (data.product_id === pid || (data.product && data.product.id === pid)) return true;
  const lists = [data.product_cart, data.items, data.products].filter(Array.isArray);
  return lists.some((l) => l.some((p) => p && (p.product_id === pid || p.id === pid || (p.product && p.product.id === pid))));
}

async function proWebhook(request, env) {
  if (!env.PRO_WEBHOOK_SECRET) return json({ error: 'not_found' }, 404);
  if (Number(request.headers.get('Content-Length') || 0) > 256 * 1024) return json({ error: 'too_large' }, 413);
  const body = await request.text();
  if (!(await verifyWebhook(env.PRO_WEBHOOK_SECRET, request.headers, body))) return json({ error: 'bad_signature' }, 401);
  let evt;
  try { evt = JSON.parse(body); } catch { return json({ error: 'bad_json' }, 400); }
  const type = String((evt && evt.type) || '');
  const data = (evt && evt.data) || {};
  const ref = String(data.payment_id || data.id || '').slice(0, 80) || null;

  if (PRO_REVOKE.has(type)) {
    if (!ref) return json({ ok: true, matched: false });
    const r = await env.DB.prepare('UPDATE users SET pro_at = NULL WHERE pro_ref = ?1').bind(ref).run();
    return json({ ok: true, matched: !!(r.meta && r.meta.changes) });
  }
  if (!PRO_GRANT.has(type)) return json({ ok: true, ignored: type });
  if (!proProductMatches(env, data)) return json({ ok: true, ignored: 'product' });

  const md = data.metadata || {};
  const customer = data.customer || {};
  const uid = String(md.samppl_user || md.reference_id || md.referenceId || customer.external_id || '').slice(0, 40);
  const email = String(customer.email || data.customer_email || data.email || '').slice(0, 254);
  let user = null;
  if (uid) user = await env.DB.prepare('SELECT id FROM users WHERE id = ?1').bind(uid).first();
  if (!user && email) user = await env.DB.prepare('SELECT id FROM users WHERE email = ?1').bind(email).first();
  // 200 even with no match, so the provider doesn't retry forever; the
  // owner can find the order in the provider's dashboard.
  if (!user) return json({ ok: true, matched: false });
  await env.DB.prepare('UPDATE users SET pro_at = COALESCE(pro_at, ?1), pro_ref = ?2 WHERE id = ?3').bind(Date.now(), ref, user.id).run();
  return json({ ok: true, matched: true });
}

/* ------------------------------------------------------------------ helpers */

function json(data, status = 200, cookies = []) {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  cookies.forEach(c => headers.append('Set-Cookie', c));
  return new Response(JSON.stringify(data), { status, headers });
}

function redirect(location, cookies = [], status = 302) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  cookies.forEach(c => headers.append('Set-Cookie', c));
  return new Response(null, { status, headers });
}

function sameOrigin(request, url) {
  const origin = request.headers.get('Origin');
  return !!origin && origin === url.origin;
}

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(bytes = 32) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return b64url(a);
}

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return b64url(new Uint8Array(digest));
}

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) {
      try { return decodeURIComponent(part.slice(i + 1)); } catch { return null; }
    }
  }
  return null;
}

function setCookie(url, name, value, maxAgeSeconds) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

function clearCookie(url, name) { return setCookie(url, name, '', 0); }

function clampInt(value, min, max) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}

function isLocal(url) {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
}

function providers(env) {
  const dev = env.DEV_LOGIN === '1';
  return {
    google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    email: !!(env.RESEND_API_KEY && env.EMAIL_FROM) || dev,
    pro: !!env.PRO_CHECKOUT_URL,
    dev
  };
}

/* ------------------------------------------------------------------ users + sessions */

async function currentUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const id = await sha256(token);
  return env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ?1 AND s.expires_at > ?2`
  ).bind(id, Date.now()).first();
}

async function startSession(env, url, userId) {
  const token = randomToken(32);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(await sha256(token), userId, now, now + SESSION_DAYS * DAY).run();
  // Housekeeping: drop this user's expired sessions.
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1 AND expires_at <= ?2').bind(userId, now).run();
  return setCookie(url, SESSION_COOKIE, token, SESSION_DAYS * 24 * 3600);
}

function suggestUsername(user) {
  const base = String(user.display || user.email || '').split('@')[0].split(/\s+/)[0];
  let name = base.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);
  if (name.length < 3) name = (name + 'beats').slice(0, 8);
  return name;
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username || null,
    email: user.email || null,
    pro: !!user.pro_at,
    suggested: user.username ? null : suggestUsername(user)
  };
}

async function findOrCreateByEmail(env, email, display) {
  const existing = await env.DB.prepare('SELECT * FROM users WHERE email = ?1').bind(email).first();
  if (existing) return existing;
  const user = { id: randomToken(12), email, display: display || null, created_at: Date.now() };
  await env.DB.prepare('INSERT INTO users (id, email, display, created_at) VALUES (?1, ?2, ?3, ?4)')
    .bind(user.id, user.email, user.display, user.created_at).run();
  return user;
}

async function getMe(request, env) {
  const user = await currentUser(request, env);
  return json({ user: user ? publicUser(user) : null, providers: providers(env) });
}

async function setUsername(request, env) {
  const user = await currentUser(request, env);
  if (!user) return json({ error: 'signed_out' }, 401);
  const body = await readJson(request);
  const name = String((body && body.username) || '').toLowerCase();
  if (!USERNAME_RE.test(name)) return json({ error: 'invalid' }, 400);
  try {
    await env.DB.prepare('UPDATE users SET username = ?1 WHERE id = ?2').bind(name, user.id).run();
  } catch (err) {
    if (/UNIQUE/i.test(String(err && err.message))) return json({ error: 'taken' }, 409);
    throw err;
  }
  return json({ user: publicUser({ ...user, username: name }) });
}

async function logout(request, env, url) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(await sha256(token)).run();
  return json({ ok: true }, 200, [clearCookie(url, SESSION_COOKIE)]);
}

/* ------------------------------------------------------------------ Google */

async function googleStart(request, env, url) {
  if (!providers(env).google) return redirect('/?auth_error=google_off');
  const state = randomToken(16);
  const verifier = randomToken(32);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: url.origin + '/api/auth/google/callback',
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account'
  });
  return redirect('https://accounts.google.com/o/oauth2/v2/auth?' + params, [
    setCookie(url, OAUTH_COOKIE, state + '.' + verifier, 600)
  ]);
}

async function googleCallback(request, env, url) {
  const clear = clearCookie(url, OAUTH_COOKIE);
  const fail = code => redirect('/?auth_error=' + code, [clear]);
  if (url.searchParams.get('error')) return fail('cancelled');

  const saved = (readCookie(request, OAUTH_COOKIE) || '').split('.');
  const code = url.searchParams.get('code');
  if (saved.length !== 2 || !code || url.searchParams.get('state') !== saved[0]) return fail('google');

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: url.origin + '/api/auth/google/callback',
      grant_type: 'authorization_code',
      code_verifier: saved[1]
    })
  });
  const tokens = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokens.access_token) return fail('google');

  const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: 'Bearer ' + tokens.access_token }
  });
  const info = await infoRes.json().catch(() => ({}));
  if (!infoRes.ok || !info.sub) return fail('google');

  const email = info.email && info.email_verified ? String(info.email).toLowerCase() : null;
  const display = info.given_name || info.name || null;
  let user = await env.DB.prepare('SELECT * FROM users WHERE google_sub = ?1').bind(info.sub).first();
  if (!user && email) {
    user = await env.DB.prepare('SELECT * FROM users WHERE email = ?1').bind(email).first();
    if (user) await env.DB.prepare('UPDATE users SET google_sub = ?1, display = COALESCE(display, ?2) WHERE id = ?3')
      .bind(info.sub, display, user.id).run();
  }
  if (!user) {
    user = { id: randomToken(12), email, google_sub: info.sub, display, created_at: Date.now() };
    await env.DB.prepare('INSERT INTO users (id, email, google_sub, display, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(user.id, user.email, user.google_sub, user.display, user.created_at).run();
  }
  return redirect('/?signed_in=1', [await startSession(env, url, user.id), clear]);
}

/* ------------------------------------------------------------------ email link */

async function emailStart(request, env, url) {
  const p = providers(env);
  if (!p.email) return json({ error: 'email_off' }, 400);
  const body = await readJson(request);
  const email = String((body && body.email) || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ error: 'invalid_email' }, 400);

  const now = Date.now();
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const perEmail = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_tokens WHERE email = ?1 AND created_at > ?2')
    .bind(email, now - HOUR).first();
  const perIp = ip ? await env.DB.prepare('SELECT COUNT(*) AS n FROM login_tokens WHERE ip = ?1 AND created_at > ?2')
    .bind(ip, now - HOUR).first() : { n: 0 };
  if (perEmail.n >= 5 || perIp.n >= 20) return json({ error: 'rate_limited' }, 429);

  const token = randomToken(32);
  await env.DB.prepare('INSERT INTO login_tokens (id, email, ip, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(await sha256(token), email, ip, now, now + LINK_MINUTES * 60 * 1000).run();
  await env.DB.prepare('DELETE FROM login_tokens WHERE created_at < ?1').bind(now - DAY).run();

  const link = url.origin + '/api/auth/email/verify?token=' + encodeURIComponent(token);
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    const sent = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [email],
        subject: 'Your samppl sign-in link',
        text: `Sign in to samppl:\n\n${link}\n\nThe link works once and expires in ${LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.`,
        html: emailHtml(link)
      })
    });
    if (!sent.ok) {
      console.error('resend failed', sent.status, await sent.text().catch(() => ''));
      return json({ error: 'email_failed' }, 502);
    }
    return json({ ok: true });
  }
  // DEV_LOGIN without an email sender: hand the link back for local testing.
  console.log('[dev] sign-in link for', email, link);
  return json({ ok: true, devLink: isLocal(url) ? link : undefined });
}

function emailHtml(link) {
  return `<div style="font-family:system-ui,sans-serif;max-width:440px;margin:0 auto;padding:24px;color:#141518">
  <p style="font-size:18px;font-weight:600;margin:0 0 12px">Sign in to samppl</p>
  <p style="margin:0 0 20px;color:#555">Tap the button to finish signing in. It works once and expires in ${LINK_MINUTES} minutes.</p>
  <p><a href="${link}" style="display:inline-block;padding:12px 20px;border-radius:12px;background:#0B0B0D;color:#fff;text-decoration:none;font-weight:600">Sign in</a></p>
  <p style="margin:24px 0 0;color:#888;font-size:13px">If you didn't ask for this, you can ignore it.</p></div>`;
}

// Email scanners open links to check them, so the link shows a page that
// submits a POST instead of signing in on GET.
function emailVerifyPage(url) {
  const token = (url.searchParams.get('token') || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 100);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Signing in… — samppl</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0B0B0D;color:#F3F3EF;font:16px/1.5 system-ui,sans-serif}
form{text-align:center;padding:24px}p{color:#85878E;margin:0 0 20px}
button{height:48px;padding:0 24px;border:0;border-radius:14px;background:#F3F3EF;color:#0B0B0D;font:600 16px system-ui,sans-serif;cursor:pointer}</style>
</head><body><form method="POST" action="/api/auth/email/verify" id="f">
<input type="hidden" name="token" value="${token}"><p>Finishing sign-in…</p>
<button type="submit">Continue to samppl</button></form>
<script>document.getElementById('f').submit()</script></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' } });
  // (Not no-referrer: that also makes the browser send "Origin: null" on the
  // form POST, which the origin check rightly refuses.)
}

async function emailVerify(request, env, url) {
  let token = '';
  try { token = String((await request.formData()).get('token') || ''); } catch { token = ''; }
  if (!token) return redirect('/?auth_error=link_expired', [], 303);
  const id = await sha256(token);
  const now = Date.now();
  const row = await env.DB.prepare('SELECT * FROM login_tokens WHERE id = ?1 AND used_at IS NULL AND expires_at > ?2')
    .bind(id, now).first();
  if (!row) return redirect('/?auth_error=link_expired', [], 303);
  const claimed = await env.DB.prepare('UPDATE login_tokens SET used_at = ?1 WHERE id = ?2 AND used_at IS NULL').bind(now, id).run();
  if (!claimed.meta || claimed.meta.changes !== 1) return redirect('/?auth_error=link_expired', [], 303);
  const user = await findOrCreateByEmail(env, row.email, null);
  return redirect('/?signed_in=1', [await startSession(env, url, user.id)], 303);
}

async function devLogin(request, env, url) {
  if (env.DEV_LOGIN !== '1' || !isLocal(url)) return json({ error: 'not_found' }, 404);
  const body = await readJson(request);
  const email = String((body && body.email) || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ error: 'invalid_email' }, 400);
  const user = await findOrCreateByEmail(env, email, body.name || null);
  return json({ user: publicUser(user) }, 200, [await startSession(env, url, user.id)]);
}

/* ------------------------------------------------------------------ search */

// Song search for the box at the top. The YouTube Data API key stays here
// (secret YOUTUBE_API_KEY), results are cached for 24 hours to save quota
// (each search costs 100 of the default 10,000 daily units), and only this
// site's own pages may call it.
async function search(request, env, url) {
  if (!env.YOUTUBE_API_KEY) return json({ error: 'search_off' }, 501);
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return json({ error: 'bad_origin' }, 403);
  const q = String(url.searchParams.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!q) return json({ results: [] });

  const cacheKey = new Request('https://search-cache.ytkeys.internal/?q=' + encodeURIComponent(q.toLowerCase()));
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return new Response(hit.body, hit);

  const api = 'https://www.googleapis.com/youtube/v3/search?' + new URLSearchParams({
    part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '8', q, key: env.YOUTUBE_API_KEY
  });
  const res = await fetch(api);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = data && data.error && data.error.errors && data.error.errors[0] ? data.error.errors[0].reason : '';
    console.error('youtube search failed', res.status, reason);
    return json({ error: /quota|dailyLimit|rateLimit/i.test(reason) ? 'quota' : 'search_failed' }, 503);
  }
  const results = (Array.isArray(data.items) ? data.items : [])
    .filter(it => it && it.id && VIDEO_RE.test(it.id.videoId || ''))
    .map(it => {
      const sn = it.snippet || {};
      const thumb = sn.thumbnails && sn.thumbnails.medium ? sn.thumbnails.medium.url : '';
      return { id: it.id.videoId, title: sn.title || '', channel: sn.channelTitle || '', thumb };
    });
  const response = json({ results });
  response.headers.set('Cache-Control', 'public, max-age=86400');
  await cache.put(cacheKey, response.clone());
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

/* ------------------------------------------------------------------ short share links */

// The same shape the app puts in long #s= links: song, title, layout,
// sound length, 36 key times, optional beat (k) and SoundCloud artwork (a).
function cleanTime(t) {
  t = Number(t);
  return Number.isFinite(t) && t >= 0 && t < 86400 ? Math.round(t * 100) / 100 : 0;
}

// Extra sounds on the keys (1 or 2): each a shared clip with its own key
// times, plus which sound every key uses (ps). Anything off drops both.
function cleanExtras(raw) {
  if (!Array.isArray(raw.xs) || raw.xs.length < 1 || raw.xs.length > 2) return null;
  const xs = [];
  for (const x of raw.xs) {
    if (!x || typeof x !== 'object' || !CLIP_ID_RE.test(String(x.id || ''))) return null;
    if (!Array.isArray(x.p) || x.p.length !== 36) return null;
    const e = { id: String(x.id), t: String(x.t || '').slice(0, 200), p: x.p.map(cleanTime) };
    if (x.x === 1) e.x = 1;
    xs.push(e);
  }
  if (!Array.isArray(raw.ps) || raw.ps.length !== 36) return null;
  if (!raw.ps.every(v => Number.isInteger(v) && v >= 0 && v <= xs.length)) return null;
  return { xs, ps: raw.ps.slice() };
}

// Drum machine for a shared beat: kit, tempo and pattern phase. Anything off drops it.
const DRUM_KITS = ['boombap', 'lofi', 'trap', 'house'];
const LAYER_RE = /^[1-9a-z]+$/;   // one base36 digit per beat event (which layer it plays on)
function cleanDrums(raw) {
  if (!raw || typeof raw !== 'object' || !DRUM_KITS.includes(raw.p)) return null;
  if (!Number.isFinite(raw.bpm) || raw.bpm < 40 || raw.bpm > 240) return null;
  if (!Number.isInteger(raw.ph) || raw.ph < 0 || raw.ph > 15) return null;
  const out = { p: raw.p, bpm: Math.round(raw.bpm * 10) / 10, ph: raw.ph };
  if (SWING_STEPS.includes(raw.sw) && raw.sw !== 50) out.sw = raw.sw;
  return out;
}
const SWING_STEPS = [50, 54, 58, 62, 66, 70, 75];

// A looped samppl's build (lanes' patterns, sections, the song), as app.js
// writes it: lp loop ms, pe pattern per hit, pk pattern per lane, lm muted
// lanes, dm drums muted, sc sections, sg song. Anything malformed is dropped.
const SC_RE = /^[0-3-]{5}[0blth](\.[0-3-]{5}[0blth]){0,7}$/;
const SG_RE = /^[1-8]:\d{1,2}!?(,[1-8]:\d{1,2}!?){0,23}$/;
function cleanBuild(raw, hits) {
  const out = {};
  const lp = Number(raw.lp);
  if (!Number.isInteger(lp) || lp < 250 || lp > 60000) return out;
  out.lp = lp;
  if (typeof raw.pe === 'string' && raw.pe.length === hits && /^[0-3]+$/.test(raw.pe)) out.pe = raw.pe;
  if (typeof raw.pk === 'string' && /^[0-3]{5}$/.test(raw.pk)) out.pk = raw.pk;
  if (typeof raw.lm === 'string' && /^[1-9]{1,9}$/.test(raw.lm)) out.lm = raw.lm;
  if (raw.dm === 1) out.dm = 1;
  if (typeof raw.sc === 'string' && SC_RE.test(raw.sc)) {
    out.sc = raw.sc;
    const n = raw.sc.split('.').length;
    if (typeof raw.sg === 'string' && SG_RE.test(raw.sg) &&
        raw.sg.split(',').every(p => Number(p.split(':')[0]) <= n)) out.sg = raw.sg;
  }
  return out;
}

// Per-key Tape / Reverse / Trim on own sounds: 36 comma-separated items,
// each "<semitones>?r?p?(e<centiseconds base36>)?(x<stretch % base36>)?"
// (r = reversed, p = rings over other hits, x = time-stretch). Anything off drops it.
const KF_ITEM_RE = /^(?:-?\d{1,2})?r?p?(?:e[0-9a-z]{1,3})?(?:x[0-9a-z]{1,3})?$/;
function cleanKeyFx(raw) {
  if (typeof raw !== 'string' || raw.length > 600) return null;
  const parts = raw.split(',');
  if (parts.length !== 36 || !parts.every(p => KF_ITEM_RE.test(p))) return null;
  if (!parts.some(p => p)) return null;
  return raw;
}

// Shape on own sounds: "c<colour -100..100>.e<era or ->.s<space 0..100>".
const SHAPE_RE = /^c(-?\d{1,3})\.e(sp|mpc|sk|vinyl|-)\.s(\d{1,3})$/;
function cleanShape(raw) {
  const m = SHAPE_RE.exec(typeof raw === 'string' ? raw : '');
  if (!m) return null;
  const c = Number(m[1]), s = Number(m[3]);
  if (c < -100 || c > 100 || s > 100 || (!c && m[2] === '-' && !s)) return null;
  return raw;
}

function cleanShare(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== 2) return null;
  const id = String(raw.id || '');
  if (!SONG_RE.test(id) || !Array.isArray(raw.p) || raw.p.length !== 36) return null;
  const out = {
    v: 2,
    id,
    t: String(raw.t || '').slice(0, 200),
    n: Number(raw.n) === 16 ? 16 : 36,
    l: LENGTHS.includes(Number(raw.l)) ? Number(raw.l) : 0,
    p: raw.p.map(cleanTime)
  };
  if (raw.k !== undefined && raw.k !== null && raw.k !== '') {
    const k = String(raw.k);
    if (!TAKE_RE.test(k)) return null;
    out.k = k;
  }
  if (raw.a && ART_RE.test(String(raw.a))) out.a = String(raw.a);
  // Drums and layers only go with a beat; le needs one digit per beat event.
  if (out.k) {
    const dr = cleanDrums(raw.dr);
    if (dr) out.dr = dr;
    const le = typeof raw.le === 'string' ? raw.le : '';
    if (LAYER_RE.test(le) && le.length <= 4000 && le.length === out.k.split(',').length) out.le = le;
    Object.assign(out, cleanBuild(raw, out.k.split(',').length));
  }
  if (raw.x === 1 && id.startsWith('au:')) out.x = 1;
  // Remix lineage (rf: the share this one was made from) and the "no remixes" ask (nr).
  if (out.k && typeof raw.rf === 'string' && SHARE_ID_RE.test(raw.rf)) out.rf = raw.rf;
  if (out.k && raw.nr === 1) out.nr = 1;
  const kf = cleanKeyFx(raw.kf);
  if (kf) out.kf = kf;
  const fx = cleanShape(raw.fx);
  if (fx) out.fx = fx;
  if (raw.xs !== undefined || raw.ps !== undefined) {
    const ext = cleanExtras(raw);
    if (ext) { out.xs = ext.xs; out.ps = ext.ps; }   // invalid extras are dropped, the share still saves
  }
  return out;
}

async function createShare(request, env, url) {
  const body = await readJson(request);
  const data = cleanShare(body && body.data);
  if (!data) return json({ error: 'invalid' }, 400);
  if (JSON.stringify(data).length > 12000) return json({ error: 'too_large' }, 413);
  const user = await currentUser(request, env);
  // A remix links to its parent only if the parent exists and allows remixes;
  // g counts the chain (the first samppl is 1).
  if (data.rf) {
    const parent = await env.DB.prepare('SELECT payload FROM shares WHERE id = ?1').bind(data.rf).first();
    let p = null;
    try { p = parent ? JSON.parse(parent.payload) : null; } catch { p = null; }
    if (!p || p.nr === 1 || !p.k) delete data.rf;
    else data.g = Math.min(999, (Number(p.g) || 1) + 1);
  }
  const payload = JSON.stringify(data);
  // Same content from the same person -> same short link.
  const id = (await sha256(payload + '|' + (user ? user.id : ''))).replace(/[-_]/g, '').slice(0, 8);
  const existing = await env.DB.prepare('SELECT id FROM shares WHERE id = ?1').bind(id).first();
  if (!existing) {
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const ipHash = ip ? (await sha256('share-ip|' + ip)).slice(0, 16) : '';
    if (ipHash) {
      const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM shares WHERE ip_hash = ?1 AND created_at > ?2')
        .bind(ipHash, Date.now() - HOUR).first();
      if (recent.n >= 60) return json({ error: 'rate_limited' }, 429);
    }
    await env.DB.prepare('INSERT OR IGNORE INTO shares (id, payload, user_id, ip_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(id, payload, user ? user.id : null, ipHash || null, Date.now()).run();
  }
  return json({ id, url: url.origin + '/b/' + id });
}

// A "flip" is a saved share of the same sound. Any error counts as 0 so the
// share itself still loads.
async function flipCount(env, songId) {
  try {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM shares WHERE json_extract(payload, '$.id') = ?1`)
      .bind(songId).first();
    return row ? Number(row.n) || 0 : 0;
  } catch {
    return 0;
  }
}

// Who this samppl remixes, and how many remixes it has.
async function lineage(env, id, data) {
  const out = { parent: null, remixes: 0, gen: Number(data.g) || 1 };
  try {
    if (data.rf) {
      const row = await env.DB.prepare(
        'SELECT u.username FROM shares s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?1'
      ).bind(data.rf).first();
      if (row) out.parent = { id: data.rf, by: row.username || null };
    }
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM shares WHERE json_extract(payload, '$.rf') = ?1`).bind(id).first();
    out.remixes = n ? Number(n.n) || 0 : 0;
  } catch { /* lineage is extra: the share still loads */ }
  return out;
}

async function readShare(env, id) {
  const row = await env.DB.prepare(
    'SELECT s.payload, u.username FROM shares s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?1'
  ).bind(id).first();
  if (!row) return json({ error: 'not_found' }, 404);
  const data = JSON.parse(row.payload);
  const flips = await flipCount(env, data.id);
  const lin = await lineage(env, id, data);
  return json({ data, by: row.username || null, flips, sid: id, parent: lin.parent, remixes: lin.remixes, gen: lin.gen });
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// "Imogen Heap - Hide And Seek (Official Video)" -> "Imogen Heap - Hide And Seek"
function cleanSongTitle(title) {
  let t = String(title || '');
  t = t.replace(/\s*[\(\[\{][^\)\]\}]*(official|video|audio|lyric|visuali[sz]er|hd|4k|remaster|m\/v|mv)[^\)\]\}]*[\)\]\}]/gi, '');
  t = t.replace(/\s*[|｜].*$/, '');
  t = t.replace(/\s+(official\s+(music\s+)?video|official\s+audio)\s*$/i, '');
  return t.replace(/\s+/g, ' ').trim();
}

function shareSongName(title) {
  const t = cleanSongTitle(title);
  const parts = t.split(/\s+[-–—]\s+/);
  const name = parts.length > 1 ? parts.slice(1).join(' - ') : t;
  return (name || 'a song').slice(0, 80);
}

// The normal app page, plus: the shared layout for the app to open, and a
// link preview (title, text, picture) for chat apps.
async function sharePage(request, env, url, id, ctx) {
  const page = await env.ASSETS.fetch(new Request(new URL('/', url), { method: 'GET', headers: request.headers }));
  const row = await env.DB.prepare(
    'SELECT s.payload, u.username FROM shares s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?1'
  ).bind(id).first();
  const localDev = isLocal(url) || !env.SITE_HOST || !env.APP_HOST;
  const useBuilt = !localDev || url.searchParams.get('built') === '1';
  const isAppHost = !!(env.APP_HOST && url.hostname === env.APP_HOST);
  if (!row) {
    const rw = applyAssetRewrite(new HTMLRewriter(), { mode: isAppHost ? 'app' : null, useBuilt });
    return rw
      .on('head', { element(e) { e.append('<script>window.YTKEYS_SHARE_MISSING = true;</script>', { html: true }); } })
      .transform(page);
  }
  if (ctx && ctx.waitUntil) ctx.waitUntil(env.DB.prepare('UPDATE shares SET views = views + 1 WHERE id = ?1').bind(id).run());

  const data = JSON.parse(row.payload);
  const flips = await flipCount(env, data.id);
  const who = row.username ? '@' + row.username : 'Someone';
  const song = shareSongName(data.t);
  const title = data.k ? `${who} shared a samppl, give it a go <3`
    : (data.id.startsWith('au:') ? 'A sound, ready to play on your keys' : `“${song}”, ready to play on your keyboard`);
  const isSound = data.id.startsWith('au:');
  const desc = data.k ? (isSound ? 'Made out of a sound they caught. Tap to hear it, then make your own.' : `Made out of “${song}”. Tap to hear it, then make your own.`)
    : (isSound ? 'A sound turned into keys. Hold one to play it.' : 'Every key on your keyboard is a moment in the song. Hold one to play it.');
  // The card text gets the flip count once a sound has been shared a few times.
  const cardDesc = flips >= 2 ? `${desc} ${flips} flips of this ${isSound ? 'sound' : 'track'} so far.` : desc;
  const image = data.id.startsWith('au:') ? url.origin + '/og.png'
    : data.id.startsWith('sc:') ? (data.a || '') : 'https://i.ytimg.com/vi/' + data.id + '/hqdefault.jpg';
  const pageUrl = url.origin + '/b/' + id;
  const lin = await lineage(env, id, data);
  const boot = JSON.stringify({ data, by: row.username || null, flips, sid: id, parent: lin.parent, remixes: lin.remixes, gen: lin.gen })
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const meta = [
    '<meta name="robots" content="noindex, follow">',
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(cardDesc)}">`,
    `<meta property="og:url" content="${escapeHtml(pageUrl)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="samppl">`,
    image ? `<meta property="og:image" content="${escapeHtml(image)}">` : '',
    `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(cardDesc)}">`,
    image ? `<meta name="twitter:image" content="${escapeHtml(image)}">` : '',
    `<script>window.YTKEYS_SHARE = ${boot};</script>`
  ].join('');

  const rw = applyAssetRewrite(new HTMLRewriter(), { useBuilt, stripLandingJs: true });
  const out = rw
    .on('html', { element(e) { if (isAppHost) e.setAttribute('data-site', 'app'); } })
    .on('title', { element(e) { e.setInnerContent(title + ' · samppl'); } })
    .on('link[rel="canonical"]', { element(e) { e.remove(); } })
    .on('script[type="application/ld+json"]', { element(e) { e.remove(); } })
    .on('meta[property^="og:"]', { element(e) { e.remove(); } })
    .on('meta[name^="twitter:"]', { element(e) { e.remove(); } })
    .on('meta[name="description"]', { element(e) { e.setAttribute('content', desc); } })
    .on('head', { element(e) { e.append(meta, { html: true }); } })
    .transform(page);
  const headers = new Headers(out.headers);
  headers.set('Cache-Control', 'no-store');
  return new Response(out.body, { status: 200, headers });
}

/* ------------------------------------------------------------------ daily samppl */

// One sound a day (UTC). People post flips of it; others fire them. Signed-out
// people vote by IP hash, signed-in people by account.
async function dailyVoter(request, user) {
  if (user) return 'u:' + user.id;
  const ip = request.headers.get('CF-Connecting-IP') || '';
  return 'ip:' + (ip ? (await sha256('daily-ip|' + ip)).slice(0, 16) : 'none');
}

function randomFlipId() {
  const FLIP_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => FLIP_CHARS[b % FLIP_CHARS.length]).join('');
}

// Each key token is "i.t.d" (base36): when it starts and how long it rings,
// in centiseconds. Returns the ms the last key stops, and the token count.
function dailyPlayMs(k) {
  const tokens = k.split(',');
  let end = 0;
  for (const tok of tokens) {
    const parts = tok.split('.');
    const t = parseInt(parts[1] || '0', 36) || 0;
    const d = parseInt(parts[2] || '0', 36) || 0;
    end = Math.max(end, (t + d) * 10);
  }
  return { ms: end, count: tokens.length };
}

async function getDaily(request, env) {
  const now = Date.now();
  const day = dayKey(now);
  const track = trackFor(day);
  const user = await currentUser(request, env);
  const voter = await dailyVoter(request, user);
  const { results } = await env.DB.prepare(
    `SELECT f.id, f.payload, f.fires, f.pick, f.created_at, f.user_id, u.username
     FROM daily_flips f JOIN users u ON u.id = f.user_id
     WHERE f.day = ?1 AND f.hidden = 0
     ORDER BY f.pick DESC, f.fires DESC, f.created_at DESC LIMIT 60`
  ).bind(day).all();
  const { results: fires } = await env.DB.prepare(
    'SELECT flip_id FROM daily_fires WHERE voter = ?1 AND day = ?2'
  ).bind(voter, day).all();
  const fired = new Set(fires.map(r => r.flip_id));
  const flips = results.map(r => ({
    id: r.id,
    by: r.username || null,
    at: r.created_at,
    fires: r.fires,
    data: JSON.parse(r.payload),
    mine: !!user && user.id === r.user_id,
    fired: fired.has(r.id),
    pick: r.pick ? 1 : 0
  }));
  return json({ day, num: dailyNumber(day), track: { id: track.id, title: track.title, bpm: track.bpm, n: track.n, p: track.p }, theme: themeFor(day), admin: isAdmin(env, user), flips });
}

async function createDailyFlip(request, env) {
  const user = await currentUser(request, env);
  if (!user || !user.username) return json({ error: 'signin' }, 401);
  const body = await readJson(request);
  const d = body && body.data;
  if (!d || typeof d !== 'object') return json({ error: 'invalid' }, 400);
  const track = trackFor(dayKey(Date.now()));
  const data = cleanShare({ v: 2, id: track.id, t: track.title, n: d.n, l: d.l, p: d.p, k: d.k, le: d.le, dr: d.dr, kf: d.kf, fx: d.fx });
  if (!data || !data.k) return json({ error: 'invalid' }, 400);
  const play = dailyPlayMs(data.k);
  if (play.ms > DAILY_MAX_MS || play.count > DAILY_MAX_TOKENS) return json({ error: 'too_long' }, 400);

  // Only what the page needs to replay the flip is stored.
  const payload = { k: data.k };
  if (data.le) payload.le = data.le;
  if (data.dr) payload.dr = data.dr;
  if (data.kf) payload.kf = data.kf;
  if (data.fx) payload.fx = data.fx;
  Object.assign(payload, { p: data.p, n: data.n, l: data.l });
  const payloadJson = JSON.stringify(payload);
  const day = dayKey(Date.now());

  // The same flip posted again today is the same flip, and doesn't use up a slot.
  const dupe = await env.DB.prepare(
    'SELECT id FROM daily_flips WHERE user_id = ?1 AND day = ?2 AND payload = ?3'
  ).bind(user.id, day, payloadJson).first();
  if (dupe) return json({ id: dupe.id });

  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM daily_flips WHERE user_id = ?1 AND day = ?2')
    .bind(user.id, day).first();
  if (count.n >= DAILY_PER_USER) return json({ error: 'limit' }, 429);

  const id = randomFlipId();
  await env.DB.prepare(
    'INSERT INTO daily_flips (id, day, song_id, user_id, payload, fires, reports, hidden, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, 0, 0, ?6)'
  ).bind(id, day, track.id, user.id, payloadJson, Date.now()).run();
  return json({ id });
}

async function findDailyFlip(env, id, hiddenToo) {
  const sql = hiddenToo
    ? 'SELECT id FROM daily_flips WHERE id = ?1'
    : 'SELECT id FROM daily_flips WHERE id = ?1 AND hidden = 0';
  return env.DB.prepare(sql).bind(id).first();
}

async function fireDailyFlip(request, env, id) {
  if (!(await findDailyFlip(env, id, false))) return json({ error: 'not_found' }, 404);
  const user = await currentUser(request, env);
  const voter = await dailyVoter(request, user);
  const day = dayKey(Date.now());
  const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM daily_fires WHERE voter = ?1 AND day = ?2')
    .bind(voter, day).first();
  if (used.n >= DAILY_FIRES_PER_DAY) return json({ error: 'limit' }, 429);
  // Only a new fire (not a repeat from the same voter) bumps the count.
  const ins = await env.DB.prepare(
    'INSERT OR IGNORE INTO daily_fires (flip_id, voter, day, created_at) VALUES (?1, ?2, ?3, ?4)'
  ).bind(id, voter, day, Date.now()).run();
  if (ins.meta && ins.meta.changes === 1) {
    await env.DB.prepare('UPDATE daily_flips SET fires = fires + 1 WHERE id = ?1').bind(id).run();
  }
  const row = await env.DB.prepare('SELECT fires FROM daily_flips WHERE id = ?1').bind(id).first();
  return json({ fires: row ? row.fires : 0, fired: true });
}

// Admins: usernames in the ADMIN_USERS var (comma-separated), set in wrangler config.
function isAdmin(env, user) {
  if (!user || !user.username) return false;
  const list = String(env.ADMIN_USERS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  return list.includes(String(user.username).toLowerCase());
}

async function pickDailyFlip(request, env, id) {
  const user = await currentUser(request, env);
  if (!isAdmin(env, user)) return json({ error: 'forbidden' }, 403);
  const row = await findDailyFlip(env, id, true);
  if (!row) return json({ error: 'not_found' }, 404);
  const body = await readJson(request);
  const pick = body && body.pick === false ? 0 : 1;
  await env.DB.prepare('UPDATE daily_flips SET pick = ?2 WHERE id = ?1').bind(id, pick).run();
  return json({ ok: true, pick });
}

/* ------------------------------------------------------------------ samppl Wrapped
   A year of your samppl, from what is stored: beats you saved, Daily posts and
   the fires they got, links you shared and the remixes made from them. */
async function getWrapped(request, env, url) {
  const user = await currentUser(request, env);
  if (!user) return json({ error: 'signin' }, 401);
  const nowY = new Date().getUTCFullYear();
  const y = clampInt(url.searchParams.get('y') || nowY, 2024, nowY);
  const from = Date.UTC(y, 0, 1), to = Date.UTC(y + 1, 0, 1);
  const one = (sql, ...args) => env.DB.prepare(sql).bind(...args).first();
  const [beats, top, month, sounds, dflips, best, shares, remixes] = await Promise.all([
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(hits), 0) AS hits, COALESCE(SUM(ms), 0) AS ms FROM beats WHERE user_id = ?1 AND kind = 'beat' AND created_at >= ?2 AND created_at < ?3`, user.id, from, to),
    one(`SELECT video_id, MAX(title) AS title, COUNT(*) AS n FROM beats WHERE user_id = ?1 AND kind = 'beat' AND created_at >= ?2 AND created_at < ?3 GROUP BY video_id ORDER BY n DESC LIMIT 1`, user.id, from, to),
    one(`SELECT CAST(strftime('%m', created_at / 1000, 'unixepoch') AS INTEGER) AS m, COUNT(*) AS n FROM beats WHERE user_id = ?1 AND created_at >= ?2 AND created_at < ?3 GROUP BY m ORDER BY n DESC LIMIT 1`, user.id, from, to),
    one(`SELECT COUNT(DISTINCT video_id) AS n FROM beats WHERE user_id = ?1 AND created_at >= ?2 AND created_at < ?3`, user.id, from, to),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(fires), 0) AS fires, COALESCE(SUM(pick), 0) AS picks FROM daily_flips WHERE user_id = ?1 AND created_at >= ?2 AND created_at < ?3`, user.id, from, to),
    one(`SELECT day, fires FROM daily_flips WHERE user_id = ?1 AND created_at >= ?2 AND created_at < ?3 ORDER BY fires DESC, created_at LIMIT 1`, user.id, from, to),
    one(`SELECT COUNT(*) AS n FROM shares WHERE user_id = ?1 AND created_at >= ?2 AND created_at < ?3`, user.id, from, to),
    one(`SELECT COUNT(*) AS n FROM shares c JOIN shares p ON p.id = json_extract(c.payload, '$.rf')
         WHERE p.user_id = ?1 AND c.created_at >= ?2 AND c.created_at < ?3 AND (c.user_id IS NULL OR c.user_id != ?1)`, user.id, from, to)
  ]);
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return json({
    year: y,
    by: user.username || null,
    samppls: beats ? beats.n : 0,
    hits: beats ? beats.hits : 0,
    minutes: beats ? Math.round(beats.ms / 60000) : 0,
    sounds: sounds ? sounds.n : 0,
    top: top && top.n ? { id: top.video_id, title: cleanSongTitle(top.title || '') || null, n: top.n } : null,
    month: month && month.n ? MONTHS[(month.m || 1) - 1] : null,
    daily: { posts: dflips ? dflips.n : 0, fires: dflips ? dflips.fires : 0, picks: dflips ? dflips.picks : 0, best: best && best.fires ? { day: best.day, fires: best.fires } : null },
    shares: shares ? shares.n : 0,
    remixes: remixes ? remixes.n : 0
  });
}

async function reportDailyFlip(request, env, id) {
  if (!(await findDailyFlip(env, id, true))) return json({ error: 'not_found' }, 404);
  const user = await currentUser(request, env);
  const reporter = await dailyVoter(request, user);
  const ins = await env.DB.prepare(
    'INSERT OR IGNORE INTO daily_reports (flip_id, reporter, created_at) VALUES (?1, ?2, ?3)'
  ).bind(id, reporter, Date.now()).run();
  if (ins.meta && ins.meta.changes === 1) {
    await env.DB.prepare(
      'UPDATE daily_flips SET reports = reports + 1, hidden = CASE WHEN reports + 1 >= ?2 THEN 1 ELSE hidden END WHERE id = ?1'
    ).bind(id, DAILY_HIDE_REPORTS).run();
  }
  return json({ ok: true });
}

async function deleteDailyFlip(request, env, id) {
  const user = await currentUser(request, env);
  if (!user) return json({ error: 'forbidden' }, 403);
  const row = await env.DB.prepare('SELECT user_id FROM daily_flips WHERE id = ?1').bind(id).first();
  if (!row) return json({ error: 'not_found' }, 404);
  if (row.user_id !== user.id) return json({ error: 'forbidden' }, 403);
  await env.DB.prepare('DELETE FROM daily_flips WHERE id = ?1 AND user_id = ?2').bind(id, user.id).run();
  return json({ ok: true });
}

/* ------------------------------------------------------------------ shared sounds */

// The app uploads a 22.05 kHz mono WAV (a whole recording, or a kit of the
// keys' slices) right before making a share link. Anyone can upload; it's
// rate limited per IP hash and deduplicated by content hash.
async function createClip(request, env) {
  const type = String(request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'audio/wav') return json({ error: 'invalid' }, 400);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length < 64 || bytes.length > CLIP_MAX) return json({ error: 'too_large' }, 413);
  // Must really be a PCM WAV (RIFF....WAVE).
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return json({ error: 'invalid' }, 400);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const id = Array.from(digest.slice(0, 6), b => b.toString(16).padStart(2, '0')).join('');
  const existing = await env.DB.prepare('SELECT id FROM clips WHERE id = ?1').bind(id).first();
  if (existing) return json({ id });
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const ipHash = ip ? (await sha256('clip-ip|' + ip)).slice(0, 16) : '';
  if (ipHash) {
    const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM clips WHERE ip_hash = ?1 AND created_at > ?2')
      .bind(ipHash, Date.now() - HOUR).first();
    if (recent.n >= 30) return json({ error: 'rate_limited' }, 429);
  }
  const user = await currentUser(request, env);
  // The audio goes to R2; D1 keeps the clip's details (dedupe, rate limit,
  // owner) with an empty data column. Without the bucket binding (an old
  // config) it falls back to storing the audio in D1 as before.
  let stored = bytes;
  if (env.CLIPS) {
    await env.CLIPS.put(clipKey(id), bytes, { httpMetadata: { contentType: 'audio/wav' } });
    stored = new Uint8Array(0);
  }
  await env.DB.prepare('INSERT OR IGNORE INTO clips (id, data, mime, bytes, user_id, ip_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
    .bind(id, stored, 'audio/wav', bytes.length, user ? user.id : null, ipHash || null, Date.now()).run();
  return json({ id });
}

function clipKey(id) { return 'clips/' + id + '.wav'; }

function clipResponse(body, mime, method) {
  return new Response(method === 'HEAD' ? null : body, {
    headers: {
      'Content-Type': mime || 'audio/wav',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

// R2 first. A clip from before the move still has its audio in D1: serve it
// from there, copy it into R2 and, once the copy is confirmed, empty its D1
// bytes so old shares move over as they get opened (and never break).
async function readClip(env, id, method, ctx) {
  if (env.CLIPS) {
    const obj = method === 'HEAD' ? await env.CLIPS.head(clipKey(id)) : await env.CLIPS.get(clipKey(id));
    if (obj) return clipResponse(obj.body, (obj.httpMetadata && obj.httpMetadata.contentType) || 'audio/wav', method);
  }
  const row = await env.DB.prepare('SELECT data, mime FROM clips WHERE id = ?1').bind(id).first();
  if (!row || !row.data) return json({ error: 'not_found' }, 404);
  const body = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : new Uint8Array(row.data);
  if (!body.length) return json({ error: 'not_found' }, 404);
  if (env.CLIPS && ctx && ctx.waitUntil) ctx.waitUntil(moveClipToR2(env, id, body, row.mime));
  return clipResponse(body, row.mime, method);
}

async function moveClipToR2(env, id, body, mime) {
  try {
    await env.CLIPS.put(clipKey(id), body, { httpMetadata: { contentType: mime || 'audio/wav' } });
    const check = await env.CLIPS.head(clipKey(id));
    if (!check || check.size !== body.length) return;
    await env.DB.prepare('UPDATE clips SET data = ?1 WHERE id = ?2').bind(new Uint8Array(0), id).run();
  } catch (err) {
    console.error('clip move failed', id, err && err.message ? err.message : err);
  }
}

/* ------------------------------------------------------------------ SoundCloud short links */

// on.soundcloud.com/<code> redirects to the real track page. Browsers can't
// read a cross-site redirect, so the Worker follows it (SoundCloud hosts only).
async function resolveShortLink(url) {
  const u = String(url.searchParams.get('u') || '');
  if (!/^https:\/\/on\.soundcloud\.com\/[A-Za-z0-9]{3,40}$/.test(u)) return json({ error: 'invalid' }, 400);
  let next = u;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(next, { redirect: 'manual', headers: { 'User-Agent': 'samppl link resolver' } });
    const loc = res.headers.get('Location');
    if (!loc) break;
    const target = new URL(loc, next);
    if (!/(^|\.)soundcloud\.com$/.test(target.hostname)) return json({ error: 'invalid' }, 400);
    next = target.toString();
    if (target.hostname !== 'on.soundcloud.com') break;
  }
  if (!/^https:\/\/(www\.|m\.)?soundcloud\.com\//.test(next)) return json({ error: 'not_found' }, 404);
  return json({ url: next.split('?')[0] });
}

/* ------------------------------------------------------------------ beats */

function cleanBeat(b) {
  if (!b || typeof b !== 'object') return null;
  const id = String(b.id || '');
  const name = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const videoId = String(b.videoId || '');
  const kind = b.kind === 'keys' ? 'keys' : 'beat';
  const take = kind === 'keys' ? '' : String(b.take || '');
  if (!BEAT_ID_RE.test(id) || !name || !SONG_RE.test(videoId) || (kind === 'beat' && !TAKE_RE.test(take))) return null;
  if (!Array.isArray(b.times) || b.times.length !== 36) return null;
  const times = b.times.map(t => {
    t = Number(t);
    return Number.isFinite(t) && t >= 0 && t < 86400 ? Math.round(t * 100) / 100 : 0;
  });
  const now = Date.now();
  return {
    id,
    name,
    videoId,
    title: String(b.title || '').slice(0, 200),
    layout: Number(b.layout) === 16 ? 16 : 36,
    length: LENGTHS.includes(Number(b.length)) ? Number(b.length) : 0,
    times,
    take,
    ms: clampInt(b.ms, 0, 10 * 60 * 1000),
    hits: clampInt(b.hits, 0, 100000),
    at: clampInt(b.at, 0, now + DAY) || now,
    art: ART_RE.test(String(b.art || '')) ? String(b.art) : null,
    kind,
    extra: kind === 'beat' ? cleanBeatExtra(b, take.split(',').length) : null
  };
}

// A saved samppl's build (st) and per-key effects (kf), checked the same way
// share links are. Returns a JSON string, or null when there's nothing valid.
function cleanBeatExtra(b, hits) {
  const out = {};
  const st = b.st;
  if (st && typeof st === 'object') {
    const s = cleanBuild(st, hits);
    if (s.lp) {
      if (typeof st.le === 'string' && st.le.length === hits && LAYER_RE.test(st.le)) s.le = st.le;
      const d = st.dr;
      if (d && typeof d === 'object' && DRUM_KITS.includes(d.p) && Number.isFinite(d.bpm) && d.bpm >= 40 && d.bpm <= 240) {
        s.dr = { p: d.p, bpm: Math.round(d.bpm * 100) / 100, ph: Number.isFinite(d.ph) ? Math.min(15.999, Math.max(0, Math.round(d.ph * 1000) / 1000)) : 0 };
        if (SWING_STEPS.includes(d.sw) && d.sw !== 50) s.dr.sw = d.sw;
      }
      out.st = s;
    }
  }
  const kf = cleanKeyFx(b.kf);
  if (kf) out.kf = kf;
  const fx = cleanShape(b.fx);
  if (fx) out.fx = fx;
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

function parseExtra(raw) {
  if (!raw) return {};
  try {
    const x = JSON.parse(raw);
    const out = {};
    if (x && x.st && typeof x.st === 'object') out.st = x.st;
    if (x && typeof x.kf === 'string') out.kf = x.kf;
    if (x && typeof x.fx === 'string') out.fx = x.fx;
    return out;
  } catch { return {}; }
}

function rowToBeat(r) {
  let times = [];
  try { times = JSON.parse(r.times); } catch { times = []; }
  return {
    id: r.id, name: r.name, videoId: r.video_id, title: r.title || '', layout: r.layout,
    length: r.length, times, take: r.take, ms: r.ms, hits: r.hits, at: r.created_at, art: r.art || '',
    kind: r.kind === 'keys' ? 'keys' : 'beat',
    ...parseExtra(r.extra)
  };
}

async function requireMember(request, env) {
  const user = await currentUser(request, env);
  if (!user) return { error: json({ error: 'signed_out' }, 401) };
  if (!user.username) return { error: json({ error: 'needs_username' }, 403) };
  return { user };
}

async function listBeats(request, env) {
  const { user, error } = await requireMember(request, env);
  if (error) return error;
  const { results } = await env.DB.prepare(
    'SELECT * FROM beats WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2'
  ).bind(user.id, MAX_BEATS_PER_USER).all();
  return json({ beats: results.map(rowToBeat) });
}

async function saveBeats(request, env) {
  const { user, error } = await requireMember(request, env);
  if (error) return error;
  const body = await readJson(request);
  const list = Array.isArray(body && body.beats) ? body.beats.slice(0, MAX_BATCH) : [];
  const rejected = list.filter(b => !cleanBeat(b)).map(b => b && b.id);
  let beats = list.map(cleanBeat).filter(Boolean);
  if (!beats.length) return json({ saved: [], rejected });

  // Updates are always fine; new beats only while under the per-person cap.
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM beats WHERE user_id = ?1').bind(user.id).first();
  const { results: owned } = await env.DB.prepare(
    `SELECT id FROM beats WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`
  ).bind(user.id, JSON.stringify(beats.map(b => b.id))).all();
  const ownedIds = new Set(owned.map(r => r.id));
  let room = Math.max(0, MAX_BEATS_PER_USER - count.n);
  beats = beats.filter(b => {
    if (ownedIds.has(b.id)) return true;
    if (room > 0) { room--; return true; }
    rejected.push(b.id);
    return false;
  });
  if (!beats.length) return json({ saved: [], rejected, full: true });
  const now = Date.now();
  // The WHERE on the update keeps one person from overwriting another's beat.
  const sql = `INSERT INTO beats (id, user_id, name, video_id, title, layout, length, times, take, ms, hits, created_at, updated_at, art, kind, extra)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, title = excluded.title, layout = excluded.layout,
      length = excluded.length, times = excluded.times, take = excluded.take, ms = excluded.ms,
      hits = excluded.hits, updated_at = excluded.updated_at, art = excluded.art, extra = excluded.extra
    WHERE beats.user_id = excluded.user_id`;
  const results = await env.DB.batch(beats.map(b => env.DB.prepare(sql).bind(
    b.id, user.id, b.name, b.videoId, b.title, b.layout, b.length, JSON.stringify(b.times), b.take, b.ms, b.hits, b.at, now, b.art, b.kind, b.extra
  )));
  const saved = [];
  results.forEach((r, i) => {
    if (r.meta && r.meta.changes === 1) saved.push(beats[i].id);
    else rejected.push(beats[i].id); // id belongs to someone else
  });
  return json({ saved, rejected });
}

async function renameBeat(request, env, id) {
  const { user, error } = await requireMember(request, env);
  if (error) return error;
  const body = await readJson(request);
  const name = String((body && body.name) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) return json({ error: 'invalid' }, 400);
  const r = await env.DB.prepare('UPDATE beats SET name = ?1, updated_at = ?2 WHERE id = ?3 AND user_id = ?4')
    .bind(name, Date.now(), id, user.id).run();
  return json({ ok: r.meta.changes === 1 }, r.meta.changes === 1 ? 200 : 404);
}

async function deleteBeat(request, env, id) {
  const { user, error } = await requireMember(request, env);
  if (error) return error;
  await env.DB.prepare('DELETE FROM beats WHERE id = ?1 AND user_id = ?2').bind(id, user.id).run();
  return json({ ok: true });
}
