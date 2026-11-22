# samppl

This file explains how samppl works today: what it is, how each part is built, the fonts and design, where it runs, and how it was deployed. It is written to be read start to finish by someone new to the project. The other docs in this folder go deeper on single topics:

| File | What it covers |
| --- | --- |
| `DEPLOY.md` | Step-by-step setup on Cloudflare, Google and Resend |
| `PROJECT_LOG.md` | A dated diary of every change and why it was made |
| `AUTH_PLAN.md` | The original plan for accounts (now built) |
| `SAMPLER_PLAN.md` | The "smart key placement" idea (tried, then parked) |

---

## 1. What samppl is

**samppl turns any song on YouTube or SoundCloud into a keyboard instrument.**

- Every key on your keyboard (36 of them: `1`–`0`, `Q`–`P`, `A`–`L`, `Z`–`M`) starts the song at a different moment.
- Hold a key and that moment plays for as long as you hold it. Let go and it stops.
- Press several keys in rhythm and you have a beat.
- You can record a beat and share it as a short link. When a friend opens the link, your beat plays back on their screen, and then it's their turn.
- Beats and key layouts can be saved, and optionally synced to an account (Google sign-in).

**What it never does:** download, record, rip or separate audio. It only sends play / seek / pause commands to the official YouTube and SoundCloud embedded players. A "beat" is just a list of which keys were pressed and when, never sound.

**History:** the project started as **YT-KEYS** (YouTube only, at `ytkeys.priybora01.workers.dev`). It was renamed **samppl** when the domain `samppl.space` was bought, and SoundCloud support was added. Some internal names (`ytkeys` database, `ytkeys_*` storage keys, `ytk_session` cookie) keep the old name on purpose, so existing data and sign-ins keep working.

---

## 2. The stack at a glance

| Layer | Technology |
| --- | --- |
| Front end | Plain HTML, CSS and JavaScript. **No framework and no build step.** |
| Back end | One **Cloudflare Worker** (`worker/index.js`) |
| Database | **Cloudflare D1** (SQLite), database name `ytkeys` |
| Static files | Served by the same Worker via **Workers Static Assets** (`public/`) |
| Search cache | Cloudflare **Cache API** (24 hours) |
| Sound | Official **YouTube IFrame Player API** and **SoundCloud Widget API** |
| Sign-in | **Google OAuth 2.0** (live); email magic links via **Resend** (built, not yet switched on) |
| Fonts | **Allo** and **Allo Friendly** by Josh Puckett (SIL Open Font License), self-hosted |
| Icons | **Tabler Icons** style, inline SVG, one stroke weight |
| Domain | `samppl.space`, registered at **Spaceship**, DNS on **Cloudflare** |
| Tooling | **Wrangler 4** (Cloudflare's CLI), Node/npm for running it |

---

## 3. Folder layout

```
another test/
├── public/                  everything the browser downloads
│   ├── index.html           landing page + the app, in one page
│   ├── style.css            all styles (~2,400 lines)
│   ├── app.js               all front-end logic (~3,700 lines)
│   ├── privacy.html         the privacy page (samppl.space/privacy)
│   ├── _headers             security + caching headers for static files
│   └── fonts/
│       ├── AlloVariable.woff2
│       ├── AlloVariableFriendly.woff2
│       └── OFL.txt          the font licence
├── worker/
│   └── index.js             the Worker: routing, API, sign-in, share pages (~750 lines)
├── migrations/              database tables, applied in order
│   ├── 0001_init.sql
│   ├── 0002_art.sql
│   └── 0003_shares_and_keys.sql
├── lab/sc-test.html         a scratch page used while building SoundCloud support
├── screenshots/             screenshots taken during development
├── wrangler.jsonc           Cloudflare settings (public values only)
├── .dev.vars                local-only settings (never uploaded, git-ignored)
├── package.json             npm scripts
├── .claude/launch.json      how the Claude app starts the local dev server
└── *.md                     documentation
```

`.gitignore` excludes `node_modules/`, `.wrangler/` and `.dev.vars`.

---

## 4. Addresses and how traffic is routed

| Address | What it serves |
| --- | --- |
| `https://samppl.space` | The **landing page** only. No players load. Its buttons open the app. |
| `https://app.samppl.space` | The **app**. Opens straight onto the keys (no start screen). |
| `https://app.samppl.space/b/<id>` | A **shared beat**: the app, opened on that beat, with a link preview for chat apps. |
| `https://samppl.space/privacy` | The privacy page. |
| `https://www.samppl.space/…` | 301 redirect → `https://samppl.space/…` |
| `https://samppl.space/b/…` | 301 redirect → `https://app.samppl.space/b/…` |
| `https://ytkeys.priybora01.workers.dev/…` | 301 redirect → `https://app.samppl.space/…` (the old address, kept so old links still work) |

### How one Worker serves two sites

All three domains point at the **same Worker**. The Worker looks at the address the visitor used (`routeByHost` in `worker/index.js`), using two settings from `wrangler.jsonc`:

- `SITE_HOST = samppl.space`
- `APP_HOST = app.samppl.space`

Then:

1. `www.` → redirect to the bare domain.
2. `*.workers.dev` → redirect to the app address.
3. On `samppl.space`:
   - `/b/…` → redirect to the app.
   - `GET /api/share/<id>` is allowed (the landing demo can read a shared beat).
   - Any other `/api/…` → 404 (the landing page has no API).
   - The page itself is served with `<html data-site="landing" data-app-url="https://app.samppl.space/">`.
4. On `app.samppl.space`, the page is served with `<html data-site="app">`.

The marking is done with Cloudflare's **HTMLRewriter**, which edits the HTML as it streams out. The front end reads `data-site` and behaves accordingly:

| `data-site` | Behaviour |
| --- | --- |
| `landing` | Only the landing page. The audio engine and accounts never start. "Start playing" goes to the app. |
| `app` | Skips the landing page and opens on the keys. Shared links still show a short "Someone made a beat out of …" screen first. |
| none (`all`) | Landing page and app in one page. Used locally. |

**Locally** you can preview each mode by adding `?site=landing` or `?site=app` to `http://localhost:8123`. This override only works on `localhost` / `127.0.0.1`.

### Which requests the Worker sees first

Workers Static Assets normally serves files directly without running the Worker. `run_worker_first` in `wrangler.jsonc` makes the Worker run first for:

- `/` and `/index.html` (to mark the page as landing or app)
- `/api/*` (the API)
- `/b/*` (share pages)

Everything else (`style.css`, `app.js`, fonts, `privacy.html`) is served straight from the edge.

---

## 5. The front end

All of it lives in three files: `public/index.html`, `public/style.css` and `public/app.js`. `app.js` is a single script wrapped in one function. It has no dependencies and loads the YouTube and SoundCloud player scripts only when needed.

### 5.1 The page structure (`index.html`)

- **The gate (`#gate`)**: the landing page. It sits on top of the app and is hidden once you start playing. It contains:
  - **Nav:** logo and "Open the app".
  - **Hero:** "Turn any song into *a beat.*" The last words rotate between *a beat.*, *a sampler.*, *an instrument.*, *a drum kit.* and *a remix.*
  - **Mosaic (bento grid):** the playable demo as a large tile, plus "Any song", "Hold to play", "Record a beat" and "Send it as a link" tiles.
  - **Closing:** "Your next beat is hiding in a song you love." and a button.
  - **Footer:** laid out like luma.com's, with a hairline row holding the logo and links on the left and an email icon on the right, then a row of small grey legal links.
- **Top bar:** logo, My beats (with count), My keys (shown once a layout is saved), Share, Sign in with Google, account menu.
- **Stage:** the visible video player (or SoundCloud artwork screen), the song card, and the **key map** (a timeline strip showing where each key starts, with drag handles).
- **Key editor:** nudge ‹ ›, "Use video spot", reset a moved key.
- **Deck bar:** sound length (Hold, ¼s, ½s, 1s, 2s), layout (16 / 36 keys), and on the right Shuffle, Save keys and Record.
- **Keyboard board:** the drawn keycaps.
- **My beats sheet**, **sign-in dialog**, and hidden **voice mounts** (where the extra players live).

### 5.2 The sound engine: five voices

A single YouTube player can only play one spot at a time, and seeking takes time. So samppl runs **five players ("voices")** per source:

- **Voice 0** is the visible video.
- **Voices 1–4** are hidden off-screen. They are never `display: none`, because browsers slow down hidden iframes.

When you press a key, the engine picks a voice in this order:

1. A free voice already **parked** at exactly that key's spot (paused there, so no seek is needed).
2. Any free voice.
3. A voice whose key is no longer held (stolen).
4. The oldest voice.

After a sound ends, the voice **re-parks** at its key's start, so the next press of that key is fast. While you're idle, hidden voices visit cold key positions to pre-load them ("warming", every 3 s after 2 s idle).

**Choke rule:** a new hit cuts the previous sound unless you're still holding its key, so sounds never pile up. The cut happens when the new sound actually starts (`chokeEarlier`), not on the key press, so there is no gap of silence.

Main settings (`CONFIG` at the top of `app.js`):

| Setting | Value | Meaning |
| --- | --- | --- |
| `VOICES` | 5 | players per source |
| `LENGTHS` | 0, 0.25, 0.5, 1, 2 | sound length choices (0 = hold) |
| `MIN_SOUND_MS` | 120 | shortest sound, so taps are audible |
| `WARM_INTERVAL_MS` / `WARM_IDLE_MS` | 3000 / 2000 | background warming |
| `REC_MAX_MS` / `REC_MAX_EVENTS` | 60,000 / 600 | longest recording |
| `LOOKAHEAD_MS` | 1300 | how far ahead replay prepares voices |
| `MAX_LEAD_MS` | 600 | most a replayed press is sent early |

YouTube player options: `playsinline`, `disablekb` (so the video doesn't steal keys), `rel: 0`, `modestbranding`, `iv_load_policy: 3`.

### 5.3 SoundCloud support (`ScPlayer`)

SoundCloud's widget works differently from YouTube's, so `ScPlayer` is a small adapter that makes a SoundCloud widget look like a YouTube player to the engine (same `playVideo`, `seekTo`, `pauseVideo`, `getCurrentTime` and similar calls).

Quirks it handles:

- SoundCloud says "playing" **before** sound actually starts, so the adapter only reports playing once the position has moved.
- A late PAUSE message can arrive while a new start is in progress; it is ignored.
- A cold spot takes about 270–600 ms to start, a just-played one about 40 ms. So `park()` **primes** each spot by playing it silently for a moment, then pausing. Recording waits for priming to finish.

Song ids look like `sc:artist/track`, or `sc:artist/track/s-token` for private links. `on.soundcloud.com/…` short links are resolved by the Worker (`/api/resolve`). Limits: tracks with embedding turned off won't play, Go+ tracks give only a 30-second preview, and there is no SoundCloud name search (their API is closed to new apps).

### 5.4 Where keys land (placement)

Placement is **random on purpose**. A "smart" lyric-guided version was built and tested, but the random version sounded better, so it was reverted (see `SAMPLER_PLAN.md`).

- The keys you can see get one spot per equal slice of the song; the rest fill in around them.
- **Every key stays at least 1.2 s from every other key** (`minKeyGap`). It only gets tighter for very short songs where 36 keys can't fit 1.2 s apart.
- Spacing is checked across all keys together (`spreadTimes`, `farthestSpot`). An earlier bug placed the two key groups separately, which let two keys (D and 6) land almost on top of each other.
- **Shuffle** scatters every key to new spots under the same rules.
- Keys can be moved by dragging their mark on the key map, nudged by 0.1 s, or set to wherever the video is paused ("Use video spot"). A moved key remembers where it started, and can be reset alone or all together.

### 5.5 Keyboard handling

- Keys follow their **physical position** (`event.code`), so Shift or a non-English keyboard layout doesn't break them.
- 36-key layout (desktop default) mirrors the keyboard; 16-key layout (phone default) is a 4×4 pad grid `1234 / QWER / ASDF / ZXCV`.
- **Enter** starts and stops recording. **Space** or **Esc** stops everything.
- If you click inside the video, it takes keyboard focus; the board then shows "Click here to keep playing".

### 5.6 Recording and faithful replay

A recording is a list of events: which key, when it started, how long it lasted. It is stored compactly as `key.start.length` in **base-36 centiseconds**, for example `k.0.23,m.29.23`. A 20-second beat fits in a short string.

**Replay fidelity** took the most work. The problem: a voice takes a different amount of time to become audible depending on which voice it is and whether it is parked. Played naively, a replay doesn't sound like what you played. The fixes:

1. **Record what was heard, not what was pressed.** A hit's start time is set when its voice actually starts sounding, and its length when the sound stops.
2. **Learn each voice's delay.** For every voice, the engine keeps two numbers: delay when parked ("warm") and delay when it must seek ("cold"). They update as you play (60% old + 40% new) and are saved in the browser (`ytkeys_latency_v2`), separately for YouTube and SoundCloud. Typical values: the visible YouTube player is about 20–30 ms when parked, hidden ones about 280 ms.
3. **Press early by the predicted delay.** During replay, each hit is sent early by its voice's learned delay, so it lands on time.
4. **Use hidden voices only for YouTube replay.** The visible YouTube player's delay swings between about 20 ms and 280 ms, which made replays drift. The hidden ones are steady.
5. **Prepare ahead.** Replay parks voices at upcoming spots 1.3 s ahead.

Result: YouTube replays land within about ±20–60 ms; SoundCloud within about 0.1–0.25 s.

### 5.7 Saving: My beats and My keys

- Every finished recording is saved automatically to **My beats**. A beat remembers the song and all 36 key spots, so playing it later restores everything.
- **Save keys** saves just the key layout for a song (no recording). These appear under **My keys**, a separate list.
- From the list: play, share, rename, delete (with Undo).
- Stored in the browser under `ytkeys_beats_v1` (up to 200), and synced to the account when signed in (up to 1,000 per person).

Browser storage keys used:

| Key | Holds |
| --- | --- |
| `ytkeys_state_v2` | the current song, layout and keys (`v1` is read for old saves) |
| `ytkeys_beats_v1` | saved beats and key layouts |
| `ytkeys_latency_v2` | learned voice delays |
| `ytkeys_hint_done` | whether the first-time hint was shown |
| `ytkeys_signin_nudged` | whether the "sign in to keep your beats" message was shown |

### 5.8 Sharing

**Share data format (v2):**

```json
{ "v": 2, "id": "<YouTube id or sc:…>", "t": "<title>", "n": 36, "l": 0,
  "p": [36 start times in seconds], "k": "<encoded beat>", "a": "<SoundCloud artwork>" }
```

- `n` = layout (16 or 36), `l` = sound length, `k` and `a` are optional.

**Short links:** Share sends this to `POST /api/share`. The Worker returns an 8-character id and the link `app.samppl.space/b/<id>`.

- The id comes from a SHA-256 hash of the content plus who shared it, so sharing the same beat twice gives the same link.
- If the server can't be reached, the app falls back to a long self-contained link (`#s=` plus base64 data). Old long links still open.
- On phones, the system share sheet opens; on desktop the link is copied.

**The share page (`/b/<id>`):** the Worker loads the share, then uses HTMLRewriter to add:

- Link-preview tags (`og:title`, `og:description`, `og:image` with the song's picture, Twitter card) so chat apps show "Someone made a beat out of 'Take On Me'" (or "@username made…").
- A `window.YTKEYS_SHARE` script holding the data, so the app opens on the beat without another request. Characters that could break out of the script (`<`, U+2028, U+2029) are escaped.

### 5.9 Song search

- Paste a YouTube or SoundCloud link, or type a song name.
- Name search goes through the Worker (`/api/search`), which holds the YouTube Data API key, so players never need their own key. There is no settings screen.
- The search runs by itself **450 ms after you stop typing** (no Enter needed). Results are cached in the browser for the session and on Cloudflare for 24 hours.
- Each fresh YouTube search costs 100 of the free 10,000 daily quota units (about 100 fresh searches a day).

### 5.10 The landing demo

The large mosaic tile is a drawn keyboard that plays a pattern by itself. Pressing **Play the beat** starts the **real engine** on the landing page: it loads "Just for Now" by Imogen Heap (YouTube `5yBBaK1vGh4`), replays a recorded beat while the drawn keys light up, and then the visitor can jam along on their own keyboard.

- The beat currently in it is a placeholder (16 hits at about 74 BPM).
- `LANDING_DEMO_SHARE` in `app.js` can be set to a short-link id; the demo then plays that shared beat instead. The plan is for a real "Just for Now" flip to be recorded in the app and its id dropped in here.
- The demo never saves anything into the visitor's own data (`noSave`), and Enter doesn't start recording on the landing page.

### 5.11 Tooltips and toasts

Buttons use a `data-tip` attribute; `setupTooltips` shows a custom dark tooltip in the same style as the app's toast messages, instead of the browser's default `title` box.

---

## 6. The back end (`worker/index.js`)

### 6.1 API routes

| Method and path | Does |
| --- | --- |
| `GET /api/me` | Who is signed in, and which sign-in options are available |
| `POST /api/me/username` | Pick a username on first sign-in |
| `GET /api/auth/google` | Start Google sign-in |
| `GET /api/auth/google/callback` | Google sends people back here |
| `POST /api/auth/email` | Email a one-time sign-in link |
| `GET /api/auth/email/verify` | The link in the email; shows a "finish signing in" page |
| `POST /api/auth/email/verify` | Uses up the link and starts a session |
| `POST /api/auth/dev` | Local testing only (`DEV_LOGIN=1` on localhost) |
| `POST /api/auth/logout` | Sign out |
| `GET /api/search?q=` | YouTube song search |
| `GET /api/resolve?u=` | Where an `on.soundcloud.com` short link points |
| `POST /api/share` | Save a layout (and beat) and get a short link |
| `GET /api/share/:id` | Read a shared layout |
| `GET /b/:id` | The app opened on a shared beat, with link preview |
| `GET /api/beats` | Your saved beats |
| `PUT /api/beats` | Save or update beats (in batches of up to 200) |
| `PATCH /api/beats/:id` | Rename |
| `DELETE /api/beats/:id` | Delete |

### 6.2 Security

- **Sessions:** a random token in a cookie named `ytk_session` (`HttpOnly`, `SameSite=Lax`, and `Secure` whenever the site is on HTTPS). The database stores only a SHA-256 of it. Sessions last 60 days.
- **Requests from other sites:** every request that changes something (anything but GET/HEAD) must carry this site's `Origin` header, or it gets a 403.
- **Request size:** bodies over 1 MB are refused.
- **Google sign-in:** OAuth 2.0 with **PKCE** (S256) and a state value in a short-lived cookie (`ytk_oauth`). It asks only for `openid email profile`, with `prompt=select_account`. People are matched by Google account id, or by verified email.
- **Email links:** single use, expire after 15 minutes, stored hashed. Opening the link shows a page with a button that submits a form, so email scanners that pre-open links can't use them up. At most 5 links per address and 20 per network per hour. The verify page uses `Referrer-Policy: same-origin` (an earlier `no-referrer` sent `Origin: null` and broke the check).
- **Beats:** you can only list, change or delete your own. Each person can keep up to 1,000.
- **Shares:** anyone can create one, up to 60 an hour per network. IP addresses are stored only as a hash, for that limit. Payloads are cleaned and checked against strict patterns (`SONG_RE`, `TAKE_RE`, `ART_RE`) and capped at 12,000 characters.
- **Usernames:** 3–20 characters of `a-z 0-9 _`, unique regardless of capitals.
- **Static headers** (`public/_headers`): `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, and a `Permissions-Policy` that turns off camera, microphone and location. `app.js` and `style.css` are always re-checked; fonts are cached for a year.

### 6.3 The database (D1)

Applied in order from `migrations/`:

**`0001_init.sql`**

- `users`: id, email, google_sub, username, display name, created_at.
- `sessions`: hashed token id, user_id, created and expiry times.
- `login_tokens`: hashed email-link tokens, with email, ip, expiry, used_at.
- `beats`: id, user_id, name, video_id, title, layout, length, times (JSON of 36 numbers), take (encoded beat), ms, hits, and reserved columns for later (parent_id, is_public, plays), plus timestamps.

**`0002_art.sql`**

- `beats.art`: SoundCloud artwork address. YouTube pictures come from the video id.

**`0003_shares_and_keys.sql`**

- `shares`: id, payload, user_id, ip_hash, created_at, views.
- `beats.kind`: `'beat'` or `'keys'` (a saved key layout).

All three are applied to both the local and the live database.

---

## 7. Design

### 7.1 Look and feel

- **Monochrome dark ("Night Keys").** One family of stepped greys, no neon. Earlier lime/neon and colourful versions were removed at the owner's request, and later the purple gradients on the landing page were removed too.
- **Primary buttons are white.** A sounding key turns pale grey.
- **Red appears only while recording.**
- Keys are drawn as keycaps with a small dot showing where in the song each one starts.
- The current song's artwork shows as a faint blurred glow behind the top of the stage.
- No settings screen: everything is on the main screen.

Main colour tokens (`:root` in `style.css`):

| Token | Value | Used for |
| --- | --- | --- |
| `--bg` | `#0B0B0D` | page background |
| `--surface` / `-2` / `-3` / `-4` | `#141518` / `#1B1C20` / `#25262B` / `#2E3036` | cards and raised layers |
| `--ink` / `-2` / `-3` / `-4` | `#F3F3EF` / `#B9BAC0` / `#85878E` / `#5A5C63` | text, strongest to faintest |
| `--accent` | `#F3F3EF` | white primary buttons |
| `--lit` | `#C9CAC6` | a key that is sounding |
| `--rec` | `#FF4D4F` | recording only |
| `--key` / `--key-top` / `--key-edge` | `#1E1F23` / `#24252A` / `#08080A` | keycaps |

Motion uses one easing curve (`cubic-bezier(0.22, 0.61, 0.36, 1)`) and a springy one for small bounces. Animations are turned off for people who ask for reduced motion.

### 7.2 Fonts

Both fonts are **Allo by Josh Puckett**, released under the **SIL Open Font License 1.1** (licence text in `public/fonts/OFL.txt`; it builds on Inter). They are self-hosted as variable WOFF2 files, so nothing is loaded from Google Fonts or another server.

| Font | File | Used for |
| --- | --- | --- |
| **Allo** (display cut) | `AlloVariable.woff2` | headlines, the hero, key letters, the "samppl" wordmark |
| **Allo Friendly** | `AlloVariableFriendly.woff2` | all interface text: buttons, labels, body copy |

CSS variables:

```css
--font-ui:      "Allo Friendly", "Segoe UI", system-ui, -apple-system, sans-serif;
--font-display: "Allo", "Allo Friendly", "Segoe UI", system-ui, sans-serif;
```

Being variable fonts, they are tuned with `font-variation-settings`:

- **`wght`** (weight): headlines around 580–620; UI text 420–580; the wordmark 800.
- **`ROND`** (roundness): 0 for crisp headlines and key letters; **100** for the soft, friendly wordmark.
- **`opsz`** (optical size): matched to the text size (for example 72 for big headlines, 28–32 for small display text).
- Times and counters use tabular figures (`font-feature-settings: "tnum"`), so digits don't jump around.

### 7.3 Logo

- **Mark:** seven rounded vertical bars of different heights, like a small sound wave, in an SVG. They currently use a violet → magenta → pink gradient (`#8B5CF6` → `#D946EF` → `#F472B6`). On hover the bars bounce briefly.
- **Wordmark:** "samppl" in Allo, weight 800, roundness 100, tight letter spacing.
- **Favicon:** the mark on a dark rounded square, embedded in the HTML as a data URI.

The gradient on the mark is the only colour left on the landing page. Making it white to match is an open option.

---

## 8. Running it on your computer

```powershell
npm install
```

```powershell
npm run db:migrate:local
```

```powershell
npm run dev
```

Then open `http://localhost:8123` (add `?site=landing` or `?site=app` to preview each live mode).

npm scripts (`package.json`):

| Script | Runs |
| --- | --- |
| `dev` | `wrangler dev --port 8123` |
| `deploy` | `wrangler deploy` |
| `db:migrate:local` | apply migrations to the local database |
| `db:migrate:remote` | apply migrations to the live database |

**`.dev.vars`** (local only, never committed or uploaded):

- `DEV_LOGIN=1`: email sign-in works locally **without sending email**; the dialog shows a button to open the link directly. It only works on localhost.
- `SITE_HOST=` and `APP_HOST=` left blank, so local runs in "landing + app in one page" mode. Without this, `wrangler dev` pretends to be the first custom domain and the routing gets confused.
- Optionally `GOOGLE_CLIENT_SECRET` and `YOUTUBE_API_KEY` for testing those locally.

To wipe the local database, delete `.wrangler/state` and run the migrate command again.

YouTube refuses to play embeds on `file://` pages (error 153), so always open the app through the dev server.

---

## 9. How and where it is deployed

### 9.1 Cloudflare

- **Account:** the owner's existing Cloudflare account (it already hosts another project; samppl is a separate Worker).
- **Worker name:** `ytkeys`.
- **Database:** D1 `ytkeys`, id `217449fc-d6f6-4ef2-8858-f2a6055965fa`.
- **Observability** (logs) is on.
- **Deploying:** `npx wrangler deploy` (or `npm run deploy`). Wrangler uploads the Worker code and the `public/` folder together, so one command updates both.
- **Rule:** whenever a new file appears in `migrations/`, run `npm run db:migrate:remote` **before** deploying.
- The last live deploy was version `0bdc57a2`. The mosaic landing page described in this guide is built and tested locally but not deployed yet.

### 9.2 `wrangler.jsonc` (what each part does)

```jsonc
{
  "name": "ytkeys",
  "main": "worker/index.js",
  "compatibility_date": "2026-01-01",
  "assets": {
    "directory": "./public",           // static files
    "binding": "ASSETS",               // the Worker reads them via env.ASSETS
    "not_found_handling": "none",
    "run_worker_first": ["/", "/index.html", "/api/*", "/b/*"]
  },
  "d1_databases": [{ "binding": "DB", "database_name": "ytkeys",
                     "database_id": "217449fc-…", "migrations_dir": "migrations" }],
  "workers_dev": true,                 // keep the old *.workers.dev address alive
  "routes": [                          // custom domains
    { "pattern": "samppl.space",     "custom_domain": true },
    { "pattern": "app.samppl.space", "custom_domain": true },
    { "pattern": "www.samppl.space", "custom_domain": true }
  ],
  "vars": {                            // public settings
    "SITE_HOST": "samppl.space",
    "APP_HOST": "app.samppl.space",
    "GOOGLE_CLIENT_ID": "316599352328-….apps.googleusercontent.com",
    "EMAIL_FROM": ""                   // empty = email sign-in off
  },
  "observability": { "enabled": true }
}
```

Adding `routes` turns the `workers.dev` address off unless `"workers_dev": true` is set, which is why that line is there.

### 9.3 Secrets

Secrets are **never** written in files or chat. They are stored on Cloudflare with `npx wrangler secret put <NAME>`:

| Secret | Status | For |
| --- | --- | --- |
| `GOOGLE_CLIENT_SECRET` | set | Google sign-in |
| `YOUTUBE_API_KEY` | set | song search by name |
| `RESEND_API_KEY` | not set | email sign-in links (optional) |

### 9.4 The domain: Spaceship + Cloudflare

1. `samppl.space` was bought at **Spaceship**.
2. The site was added to Cloudflare (free plan). Cloudflare gave two nameservers: **`etta.ns.cloudflare.com`** and **`lex.ns.cloudflare.com`**.
3. At Spaceship, the domain's nameservers were changed to those two (replacing Spaceship's own). After propagation, the Cloudflare zone became **Active**.
4. The three hostnames were attached to the Worker as **custom domains** (through `routes` in `wrangler.jsonc`). Cloudflare creates the DNS records and HTTPS certificates for them automatically.

Still to do by the owner:

- **DNSSEC:** turn it on in Cloudflare (DNS → Settings), then copy the DS record it shows into Spaceship's DNSSEC settings.
- **Always Use HTTPS:** turn on in Cloudflare (SSL/TLS → Edge Certificates).

### 9.5 Google

One Google Cloud project is used for both sign-in and search.

- **OAuth consent screen:** External, published. Branding to update to app name **samppl**, homepage `https://samppl.space`, privacy policy `https://samppl.space/privacy`, authorized domain `samppl.space`. Support and contact email: the address on the privacy page.
- **OAuth client (Web application):** client id is in `wrangler.jsonc`.
  - Authorized JavaScript origins should include `https://app.samppl.space` (and the old `workers.dev` address).
  - Authorized redirect URIs should include `https://app.samppl.space/api/auth/google/callback`.
  - `localhost` was deliberately left out of production credentials.
- **YouTube Data API v3** is enabled, with an API key restricted to it (stored as `YOUTUBE_API_KEY`).

### 9.6 Email (optional, not on)

Email sign-in links are fully built but switched off. To turn them on: create a Resend account, verify `samppl.space` (add its DNS records in Cloudflare), store `RESEND_API_KEY`, set `EMAIL_FROM` (for example `samppl <login@samppl.space>`), and deploy.

---

## 10. Privacy

`public/privacy.html` (live at `samppl.space/privacy`) explains in plain words:

- Songs play through YouTube's and SoundCloud's official players, under their own policies.
- Without an account, everything stays in the browser.
- With an account: the email, Google id, username and saved beats are stored on Cloudflare.
- Shared links store the beat and a hashed IP address (for rate limiting).
- Third parties involved: Cloudflare (hosting), Google (sign-in and search), Resend (email, if used), YouTube and SoundCloud (players).
- A contact email for questions and deletion requests.

---

## 11. Problems hit along the way (and the fixes)

| Problem | Fix |
| --- | --- |
| Replays didn't sound like what was played | Record heard timing, learn per-voice delay, press early, use only hidden voices for YouTube replay (section 5.6) |
| Fixed-length mode swallowed some live hits | Choke only when the new sound starts |
| SoundCloud hits lost during replay | Ignore late PAUSE messages during a start |
| Cold SoundCloud spots were slow | Prime spots with a silent play, then pause |
| Two keys (D and 6) landed together | One spacing check across all keys; fixed a shared retry counter |
| Share page previews broke | `cleanSongTitle` had been deleted along with the lyric code; restored |
| Email sign-in gave 403 | Verify page sent `Origin: null` due to `no-referrer`; changed to `same-origin` |
| Page broke under `/b/…` | All asset paths made absolute (`/style.css`, `/app.js`, `/fonts/…`) |
| `wrangler dev` forced the live hostname | Blank `SITE_HOST` / `APP_HOST` in `.dev.vars` |
| Adding custom domains turned off `workers.dev` | `"workers_dev": true` |
| Apex domain showed error 523 right after attaching | Temporary; fine on retry |
| Search needed Enter | Search runs 450 ms after typing stops, with caching |
| Top bar overflowed on phones | Compact phone styles; Share becomes icon-only under 480 px |

Decisions the owner reversed after trying them (kept out on purpose):

- Lyric-guided "smart" key placement → back to random.
- A redesigned Record button → back to the original style.
- Neon/lime and colourful UI → monochrome.
- Purple gradients on the landing page → removed.
- A settings screen with a personal YouTube key → removed; search goes through the Worker.

---

## 12. What's still open

- [ ] Record the real "Just for Now" flip in the app, share it, and put its id in `LANDING_DEMO_SHARE`.
- [ ] Deploy the new mosaic landing page.
- [ ] Decide whether the logo mark goes white to match the monochrome page.
- [ ] Google Cloud: add the `app.samppl.space` origin and callback; update branding to samppl.
- [ ] Cloudflare + Spaceship: turn on DNSSEC.
- [ ] Cloudflare: turn on Always Use HTTPS.
- [ ] Optional: Resend email sign-in; Google branding verification through Search Console.
- [ ] Clean up two test share links in the live database (`dcyWhvU3`, `cyZc8gjd`).

**Parked ideas:** an "Audio Mode" using your own audio file (zero delay), MIDI pads, a step sequencer, a per-beat preview image, monetization.
