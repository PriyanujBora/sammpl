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

samppl is a browser sampler. Start with the built-in lo-fi kit, import an audio file or record a sound. Play the slices on 16 pads or 36 keys, layer a beat, arrange sections and export tracks.

The optional YouTube and SoundCloud sources use their official players. They store references and timings. File and microphone recordings use Web Audio and can be split, processed, or shared as audio.

### Make your first loop

1. Record a few seconds with **Mic** or import a file. **Chop** divides the sound into pads. **Split** separates the hits from sustained tones.
2. In **Chop**, pick Even, Drums, Melody or Voice. Tap a colour to audition it, drag its edges and use **Focus slice** for detail. For long recordings, tap outside the coloured area to move the group. Apply the cuts with **Set pads**.
3. To turn one sound into a keyboard, open **Play as instrument**, choose a pad and a scale, and map the pads. Check the estimated note by ear. A steady single note gives better results than a chord. Fit to bars uses the current tempo and the selected pad's stretch limits.
4. Press **Record**, play the pads and stop. **Make loop** sets up repeating playback. Use **+ Track** to play another part. **Arrange** lets you save different combinations of tracks and patterns as sections, then reorder them into a song.
5. Try dragging the dot in **FX** during playback. Use **Mixer** for track levels, pan, echo, tone and solo. Solo is temporary. Mutes and mix settings are saved. **Export** renders a WAV of one pad, a beat range, a loop or a song. Kit, stem and MIDI downloads are available when supported.

The arrows above the pads undo and redo up to 40 edits in the current sound. Ctrl or Cmd with Z undoes an edit. Add Shift to redo. Use the clock button to save and restore up to 12 versions on the current device. Versions rely on the sounds in browser storage, so export anything you need to keep outside that browser.

The expand button switches to performance mode. On mobile, hold a pad outside performance mode to open its editor. Haptics and browser fullscreen depend on device support.

**History:** the project started as **YT-KEYS** (YouTube only, at `ytkeys.priybora01.workers.dev`). It was renamed **samppl** when the domain `samppl.space` was bought, and SoundCloud support was added. Some internal names (`ytkeys` database, `ytkeys_*` storage keys, `ytk_session` cookie) keep the old name on purpose, so existing data and sign-ins keep working.

---

## 2. The stack at a glance

| Layer | Technology |
| --- | --- |
| Front end | Astro for the website, React + Vite + TypeScript for the studio |
| Back end | One **Cloudflare Worker** (`worker/index.js`) |
| Database | **Cloudflare D1** (SQLite), database name `ytkeys` |
| Static files | Served by the same Worker via **Workers Static Assets** (`dist/`) |
| Search cache | Cloudflare **Cache API** (24 hours) |
| Audio storage | Cloudflare R2 via the `CLIPS` binding |
| Sound | Web Audio, official **YouTube IFrame Player API** and **SoundCloud Widget API** |
| Sign-in | **Google OAuth 2.0** (live); email magic links via **Resend** (built, not yet switched on) |
| Fonts | **Allo** and **Allo Friendly** by Josh Puckett (SIL Open Font License), self-hosted |
| Icons | **Tabler Icons** style, inline SVG, one stroke weight |
| Domain | `samppl.space`, registered at **Spaceship**, DNS on **Cloudflare** |
| Tooling | **Wrangler 4** (Cloudflare's CLI), Node/npm for running it |

---

## 3. Folder layout

| Path | Purpose |
| --- | --- |
| `apps/website/src/` | Astro pages, homepage sections, animations and demo preview |
| `apps/studio/src/` | React components, Zustand view state, TanStack Query, styles, runtime and lazy tools |
| `packages/audio-engine/src/` | Audio analysis, PCM conversion, effects, synthesis, MIDI, splitting and export |
| `packages/shared/src/` | Key layouts and saved beat encoding |
| `packages/design-tokens/` and `packages/ui/src/` | Fonts, colours, shared styles, wordmark and tooltips |
| `public/` | Fonts, icons, crawler files, cache rules, manifest and service worker |
| `worker/` and `migrations/` | Cloudflare routing, APIs and D1 schema |
| `tests/` | Audio unit tests and browser regression checks |

## 4. Addresses and routing

One Worker serves two builds. Wrangler runs `scripts/build.mjs` before local development and deployment. Vite produces a hashed studio entry and lazy chunks. Astro uses the entry from the Vite manifest for the playable demo, renders the website and copies static files. The build combines both outputs in `dist/`. Keep the two builds together.

- `samppl.space/` serves the static Astro homepage. Guides and privacy keep their existing URLs.
- `app.samppl.space/` serves the React app. The Worker resolves the studio document internally so the visible URL stays at the root.
- `/b/:id` opens the studio with share metadata and project data supplied by the Worker.
- `/api/*` handles server requests. Static assets under `/_astro/` and `/studio/assets/` are content-hashed and cacheable.
- Local development uses `/?site=landing` and `/?site=app`. The local root opens the website.

## 5. The front end

### 5.1 Studio and website

React mounts the workspace in `apps/studio/src/main.tsx`. Zustand publishes structural changes to the track headers, pads, key controls and navigation. The existing JavaScript controller in `runtime.js` still owns recording, playback, project edits and several native event handlers. Pad meters and the playhead update directly during playback. Keep React renders out of the audio clock.

The Astro website starts its interactive cards, wordmark, demo keyboard and footer independently. Playing the recorded demo loads the studio engine on demand. If the embed fails, a one-shot version of the synthesized starter beat plays instead. The demo does not save over a project.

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

Main settings (`CONFIG` at the top of `apps/studio/src/runtime.js`):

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

The demo is a drawn keyboard that plays a pattern by itself. Pressing **Play the samppl** starts the **real engine** on the landing page: it loads "Just for Now" by Imogen Heap (YouTube `5yBBaK1vGh4`), replays a recorded beat while the drawn keys light up, and then the visitor can jam along on their own keyboard.

- The beat currently in it is a placeholder (16 hits at about 74 BPM).
- `LANDING_DEMO_SHARE` in `apps/studio/src/runtime.js` can be set to a short-link id; the demo then plays that shared beat instead. The plan is for a real "Just for Now" flip to be recorded in the app and its id dropped in here.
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
- The rules in `public/_headers` allow same-origin microphone use and cache hashed files and fonts for a year.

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

Main colour tokens (`:root` in `packages/design-tokens/index.css`):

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

The six Allo letters use the shared pop colours and a hover or tap animation. The landing page emits miniature logos when the rotating headline returns to the wordmark. The floating song cards respond to those bursts.

## 8. Running it on your computer

Use Node 24 and npm from the repository root.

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
| `build` | Build Vite and Astro into `dist/` |
| `typecheck` | Check the TypeScript modules |
| `test` | Run audio and beat compatibility tests |
| `test:browser` | With the local Worker running, exercise the UI in installed Chrome. Creates a share in local D1 and uses a simulated video player. |
| `dev` | `wrangler dev --port 8123` |
| `deploy` | `wrangler deploy` |
| `db:migrate:local` | apply migrations to the local database |
| `db:migrate:remote` | apply migrations to the live database |

**`.dev.vars`** (local only, never committed or uploaded):

- `DEV_LOGIN=1`: email sign-in works locally **without sending email**; the dialog shows a button to open the link directly. It only works on localhost.
- Leave `SITE_HOST=` and `APP_HOST=` blank for local previews if Wrangler emulates the first custom domain.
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
- **Deploying:** `npx wrangler deploy` (or `npm run deploy`). Wrangler uploads the Worker code and the `dist/` folder together, so one command updates both.
- **Rule:** whenever a new file appears in `migrations/`, run `npm run db:migrate:remote` **before** deploying.
- The last live deploy was version `0bdc57a2`. The mosaic landing page described in this guide is built and tested locally but not deployed yet.

### 9.2 `wrangler.jsonc` (what each part does)

```jsonc
{
  "name": "ytkeys",
  "main": "worker/index.js",
  "compatibility_date": "2026-01-01",
  "assets": {
    "directory": "./dist",           // static files
    "binding": "ASSETS",               // the Worker reads them via env.ASSETS
    "not_found_handling": "none",
    "run_worker_first": ["/", "/index.html", "/api/*", "/b/*", "/share-target", "/studio", "/studio/", "/studio/index.html"]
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

`apps/website/src/pages/privacy.astro` (live at `samppl.space/privacy`) explains in plain words:

- Songs play through YouTube's and SoundCloud's official players, under their own policies.
- Unshared local recordings stay in the browser.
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
- [ ] Google Cloud: add the `app.samppl.space` origin and callback; update branding to samppl.
- [ ] Cloudflare + Spaceship: turn on DNSSEC.
- [ ] Cloudflare: turn on Always Use HTTPS.
- [ ] Optional: Resend email sign-in; Google branding verification through Search Console.
- [ ] Clean up two test share links in the live database (`dcyWhvU3`, `cyZc8gjd`).

**Parked ideas** include per-beat preview images.
