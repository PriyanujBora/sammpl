/* ==========================================================================
   samppl — turn any song into an instrument
   Vanilla JS, no modules, no build step. Serve over http://localhost
   (YouTube rejects embeds without a referrer — error 153 on file://).

   Sections:
     CONFIG · STATE · HELPERS · PLAYER POOL · WARM-UP · ENGINE
     RECORD / REPLAY · TAP SOUND · LOADING · INPUT · SEARCH
     PERSISTENCE / SHARE · UI · ACCOUNTS · START · BOOT
   ========================================================================== */
(function () {
  'use strict';

  /* ---------------------------------------------------------------------
     CONFIG
     Pads are identified by their key. CANON is the fixed order every pad
     time is stored in, so switching 16 <-> 36 keeps the keys you know.
  --------------------------------------------------------------------- */
  const CANON = '1234567890qwertyuiopasdfghjklzxcvbnm'.split('');
  const LAYOUTS = {
    16: ['1234', 'qwer', 'asdf', 'zxcv'],
    36: ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm']
  };
  const LEGACY_KEYS = ['1', '2', '3', '4', 'q', 'w', 'e', 'r', 'a', 's', 'd', 'f', 'z', 'x', 'c', 'v'];

  const CONFIG = {
    DEFAULT_VIDEO: { id: 'UYIAfiVGluk', title: 'Imogen Heap — Hide and Seek' },
    STARTERS: [
      { id: 'UYIAfiVGluk', title: 'Hide and Seek', artist: 'Imogen Heap' },
      { id: 'djV11Xbc914', title: 'Take On Me', artist: 'a-ha' },
      { id: 'FTQbiNvZqaY', title: 'Africa', artist: 'Toto' },
      { id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', artist: 'Rick Astley' },
      { id: 'OPf0YbXqDm0', title: 'Uptown Funk', artist: 'Mark Ronson ft. Bruno Mars' },
      { id: 'fJ9rUzIMcZQ', title: 'Bohemian Rhapsody', artist: 'Queen' }
    ],
    LENGTHS: [0, 0.25, 0.5, 1, 2],
    MIN_SOUND_MS: 120,
    VOICES: 5,
    WARM_INTERVAL_MS: 3000,
    WARM_IDLE_MS: 2000,
    POLL_MS: 250,
    POLL_TRIES: 40,
    API_TIMEOUT_MS: 10000,
    REC_MAX_MS: 60000,
    REC_MAX_EVENTS: 600,
    LOOKAHEAD_MS: 1800,
    WARM_PARK_MS: 400,
    HOT_IDLE_MS: 4500,
    HOT_V0_MS: 1400,
    MAX_LEAD_MS: 600,
    STORAGE_KEY: 'ytkeys_state_v2',
    LEGACY_STORAGE_KEY: 'ytkeys_state_v1',
    HINT_KEY: 'ytkeys_hint_done',
    BEATS_KEY: 'ytkeys_beats_v1',
    BEATS_MAX: 200,
    BASE_PLAYER_VARS: { playsinline: 1, disablekb: 1, rel: 0, iv_load_policy: 3, enablejsapi: 1 }
  };

  // Which address we're on (set by the Worker): 'landing' (samppl.space)
  // shows only the landing page and sends its buttons to the app; 'app'
  // (app.samppl.space) skips the long landing for a short start screen;
  // 'all' (localhost, anything else) is landing + app in one page.
  // On localhost, ?site=landing or ?site=app previews the live behaviour.
  const LOCAL_SITE = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ?
    new URLSearchParams(location.search).get('site') : null;
  const SITE_MODE = (LOCAL_SITE === 'landing' || LOCAL_SITE === 'app') ? LOCAL_SITE :
    (document.documentElement.getAttribute('data-site') || 'all');
  const APP_URL = LOCAL_SITE === 'landing' ? '/?site=app' : (document.documentElement.getAttribute('data-app-url') || '/');

  const IS_TOUCH = !!(window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches);
  const IS_MOBILE = IS_TOUCH || window.innerWidth <= 760;
  const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  const QS = new URLSearchParams(location.search);
  const DEBUG_MODE = QS.get('debug') === '1';
  // Test switches for A/B runs on real phones (normal visitors never pass them):
  //   ?spread=airy|wide|tight  how keys are placed across the song
  //   ?voices=2..5             how many YouTube players to run
  //   ?hot=0|1                 force the muted "hot" voice pool off/on
  //   ?park=on|off             keep hidden players inside the viewport (behind the page)
  const OPT_SPREAD = /^(airy|wide|tight)$/.test(QS.get('spread') || '') ? QS.get('spread') : null;
  const OPT_VOICES = /^[2-5]$/.test(QS.get('voices') || '') ? Number(QS.get('voices')) : 0;
  // (Tried and dropped: silencing hot voices with volume 0 instead of mute made
  // every tap on Android 2-4x slower, likely several unmuted videos fighting.)
  const OPT_HOT = QS.get('hot') === '1' ? true : (QS.get('hot') === '0' ? false : null);
  const OPT_PARK = /^(on|off)$/.test(QS.get('park') || '') ? QS.get('park') : null;
  //   ?v0=0                    never play keys on the big visible player (only the small hidden ones)
  // Real-phone tests (Android, Nov 2026): taps on the big visible player took
  // ~800-1000 ms vs ~50-300 ms on the small hidden ones, so Android phones play
  // keys only on the hidden players. ?v0=1 brings the old behaviour back.
  const OPT_NOV0 = QS.get('v0') === '0' || (IS_TOUCH && !IS_IOS && QS.get('v0') !== '1');
  // Keep just-used hidden voices playing muted for a few seconds after a live
  // hit so rapid tapping is seek + unmute (~20ms) instead of paused play-start
  // (~280ms). Disabled on iOS WebKit (scripted unmute restrictions).
  const HOT_IDLE = OPT_HOT !== null ? OPT_HOT : !IS_IOS;
  if (OPT_PARK === 'on') document.documentElement.classList.add('voices-onscreen');

  let slowRuntime = false;
  let slowSeekHits = 0;
  let userChoseLayout = false;
  let loadStartedAt = 0;
  let player0ReadyAt = 0;
  let lastAdToastAt = 0;

  function isSlowNet() {
    let c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!c) return false;
    if (c.saveData) return true;
    if (c.effectiveType && /^(slow-2g|2g|3g)$/.test(c.effectiveType)) return true;
    return false;
  }

  function isSlowMode() { return slowRuntime || isSlowNet(); }

  // Fast non-iOS phones run 4 voices (V0+V1 on Cluster 0, V2+V3 on Cluster 1)
  // so rapid double-taps and two-thumb chords in both halves of the 16-pad grid
  // hit warm RAM buffers; iOS and slow connections stay at 3 voices.
  function voiceBudget() {
    if (OPT_VOICES) return OPT_VOICES;
    if (IS_IOS || isSlowMode()) return 3;
    if (IS_TOUCH) return 4;
    return CONFIG.VOICES;
  }

  /* ---------------------------------------------------------------------
     STATE
  --------------------------------------------------------------------- */
  const state = {
    videoId: null,
    title: '',
    duration: 0,
    layout: IS_MOBILE ? 16 : 36,
    length: 0,          // 0 = sound lasts as long as the key is held
    times: new Array(36).fill(0),
    origTimes: new Array(36).fill(0), // where each key started (for Reset)
    padSrc: new Array(36).fill(0),    // 0 = main source, k = extras[k-1]
    selected: 0,
    take: null          // { events: [{i, t, d}], ms }
  };

  const slots = [];
  for (let v = 0; v < CONFIG.VOICES; v++) slots.push(makeSlot(v));

  const padWarm = [];
  for (let w = 0; w < 36; w++) padWarm.push({ warmedAt: 0, hits: 0 });
  const warmSession = new Array(36).fill(0);
  const padAffinity = new Array(36).fill(1); // pad index -> home voice index
  const padReady = new Array(36).fill(true); // false while initial cluster warm-up hasn't buffered this key yet
  let voiceHomes = {};                       // voice index -> earliest pad index in its cluster
  let warmupRun = { token: 0, active: false, startedAt: 0, doneAt: 0, queue: [], inFlight: 0 };
  let lastWarmMs = 0;
  let userVideoClickAt = 0;                  // when the user last clicked into the YouTube iframe (ms, performance.now)
  let chargingSince = 0;                     // when the keys started charging for a new song (0 = not charging)
  let videoHintTimer = 0;
  let videoHoldUntil = 0;                    // a one-off chip (nudge, "play it on the keys") outranks the loading chip until then
  let keysRestoreTimer = 0;
  let loaderLiftMs = 0;                      // page time when the first loader started lifting (debug report)                        // how long the last key warm-up took (debug report)
  let warmTimer = null;
  let lastWarmerVoice = -1;
  let lastHitPad = -1;
  let lastPadHitAt = 0;


  let apiReady = false;
  let ytVoice0Created = false;
  let ytHiddenCreated = false;
  let wantHiddenYt = false;
  let ytVoice0StartId = null;
  let gatePassed = false;
  let started = false;
  let modalOpen = false;
  let shareInvalid = false;
  let pendingLayout = null;
  let bootFromShare = false;
  let shareBy = null;        // username of whoever shared the link, if signed in
  let autoPlayTake = false;
  let remixPending = false;  // a shared samppl: once it has played, invite them to play over it
  let shareFlips = 0;        // how many samppls have been shared from this sound (from the Worker)
  let rr = 0;
  let pollTimer = null;
  let loadToken = 0;
  let loadFailed = false;
  let loadGuardUntil = 0;
  let loadMuted = false;
  let startLoadTimer = null;
  let waitingForStart = false;
  let saveTimer = null;
  let toastTimer = null;
  let hitCount = 0;

  // Keys / pointers physically down right now (pad index -> true).
  const downKeys = {};
  const downPointers = {};

  // Recording + replay.
  const rec = { status: 'idle', start: 0, events: [], timer: null, clock: null };
  const replay = { on: false, start: 0, ctx0: 0, idx: 0, timer: null, events: [], downTimers: [] };

  let padEls = {};      // pad index -> { el, pos }
  let markEls = {};     // pad index -> element
  let headEls = [];     // per-voice playhead dots
  let rafId = 0;
  let drag = null;
  const dom = {};

  function makeSlot(index) {
    return {
      index: index,
      player: null,
      ready: false,
      failed: false,
      activePad: null,
      source: null,
      held: false,
      timedMs: null,
      releasePending: false,
      playStartedAt: 0,
      lastUsedAt: 0,
      stopTimer: null,
      fallbackTimer: null,
      blockTimer: null,
      bufUiTimer: null,
      bufUiShown: false,
      bufLong: false,
      adPlaying: false,
      playing: false,
      parkedPad: null,
      parkedTime: 0,
      parkedClean: false,
      recEvent: null,
      unlockTimer: null,
      awaitingUnlock: false,
      primed: false,
      bufRanges: [],
      lastTime: 0,
      stalledAt: 0,
      warmingJob: null,
      hot: false,
      hotSince: 0,
      hotTimer: null,
      wasAwake: false,
      queuedTap: null,
      queueTimer: null,
      pressSeq: 0,
      dbgEntry: null,
      bufStart: 0,
      lastState: -1
    };
  }

  /* ---------------------------------------------------------------------
     HELPERS
  --------------------------------------------------------------------- */
  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    let node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clamp(value, min, max) {
    if (max < min) return min;
    return Math.min(max, Math.max(min, value));
  }

  function round(value, decimals) {
    let factor = Math.pow(10, decimals || 0);
    return Math.round(value * factor) / factor;
  }

  function now() { return performance.now(); }

  function formatTime(seconds, decimals) {
    let sec = Number(seconds);
    if (!isFinite(sec) || sec < 0) sec = 0;
    let places = decimals === undefined ? 1 : decimals;
    let minutes = Math.floor(sec / 60);
    let rest = sec - minutes * 60;
    let tail = rest.toFixed(places);
    if (parseFloat(tail) >= 60) { minutes += 1; tail = (0).toFixed(places); }
    if (parseFloat(tail) < 10) tail = '0' + tail;
    return minutes + ':' + tail;
  }

  function parseVideoId(input) {
    let text = String(input === undefined || input === null ? '' : input).trim();
    if (!text) return null;
    if (/^[A-Za-z0-9_-]{11}$/.test(text) && /[0-9_-]|[A-Z].*[a-z]|[a-z].*[A-Z]/.test(text)) return text;
    let patterns = [
      /(?:youtube\.com|music\.youtube\.com)\/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]{11})/i,
      /(?:youtube\.com|music\.youtube\.com)\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})/i,
      /youtu\.be\/([A-Za-z0-9_-]{11})/i
    ];
    for (let i = 0; i < patterns.length; i++) {
      let match = text.match(patterns[i]);
      if (match) return match[1];
    }
    return null;
  }

  function lengthLabel(value) {
    if (!value) return 'Hold';
    if (value === 0.25) return '¼s';
    if (value === 0.5) return '½s';
    return value + 's';
  }

  function activeList() {
    let list = [];
    LAYOUTS[state.layout].forEach(function (row) {
      row.split('').forEach(function (ch) { list.push(CANON.indexOf(ch)); });
    });
    return list;
  }

  function isActive(index) {
    return LAYOUTS[state.layout].join('').indexOf(CANON[index]) !== -1;
  }

  function keyLabel(index) { return (CANON[index] || '').toUpperCase(); }

  // "Imogen Heap - Hide And Seek (Official Video)" -> "Imogen Heap - Hide And Seek"
  function cleanTitle(title) {
    let t = String(title || '');
    t = t.replace(/\s*[\(\[\{][^\)\]\}]*(official|video|audio|lyric|visuali[sz]er|hd|4k|remaster|m\/v|mv)[^\)\]\}]*[\)\]\}]/gi, '');
    t = t.replace(/\s*[|｜].*$/, '');
    t = t.replace(/\s+(official\s+(music\s+)?video|official\s+audio)\s*$/i, '');
    return t.trim() || String(title || '');
  }

  // Just the song name, for headlines: the part after "Artist - ".
  function songOnly(title) {
    let t = cleanTitle(title);
    let parts = t.split(/\s+[-–—]\s+/);
    return parts.length > 1 ? parts.slice(1).join(' - ') : t;
  }

  /* Songs come from YouTube (11-character video id) or SoundCloud
     ("sc:artist/track", private links keep their "/s-…" token). The id's
     shape says which player plays it. */
  const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const SC_ID_RE = /^sc:[a-z0-9_-]+\/[a-z0-9_-]+(\/s-[A-Za-z0-9]+)?$/;
  const AU_ID_RE = /^au:(L[A-Za-z0-9]{11}|[0-9a-f]{12})$/;   // a recorded / opened sound
  const AU_CLIP_RE = /^au:[0-9a-f]{12}$/;                    // a sound uploaded for a share link
  const SC_NOT_USERS = ['discover', 'search', 'you', 'stream', 'charts', 'upload', 'settings', 'pages', 'mobile',
    'messages', 'notifications', 'people', 'tags', 'popular', 'terms-of-use', 'imprint', 'jobs', 'pro', 'artists'];
  const SC_NOT_TRACKS = ['sets', 'tracks', 'likes', 'reposts', 'albums', 'popular-tracks', 'followers', 'following',
    'comments', 'spotlight', 'toptracks'];
  const artCache = {};

  function isSongId(id) { id = String(id || ''); return YT_ID_RE.test(id) || SC_ID_RE.test(id) || AU_ID_RE.test(id); }
  function kindOf(id) { id = String(id || ''); return AU_ID_RE.test(id) ? 'au' : (SC_ID_RE.test(id) ? 'sc' : 'yt'); }

  function parseSoundCloud(input) {
    let m = String(input || '').match(/(?:^|\/\/|\s)(?:www\.|m\.)?soundcloud\.com\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)(\/s-[A-Za-z0-9]+)?/i);
    if (!m) return null;
    let user = m[1].toLowerCase();
    let track = m[2].toLowerCase();
    if (SC_NOT_USERS.indexOf(user) !== -1 || SC_NOT_TRACKS.indexOf(track) !== -1) return null;
    return 'sc:' + user + '/' + track + (m[3] || '');
  }

  function parseSongId(input) { return parseSoundCloud(input) || parseVideoId(input); }

  function isSongLink(raw) {
    return !!parseSoundCloud(raw) || (!!parseVideoId(raw) && (/youtu/i.test(raw) || String(raw).trim().length === 11));
  }

  function thumbUrl(id, small) {
    if (kindOf(id) === 'au') return '';
    if (kindOf(id) === 'sc') return artCache[id] || '';
    return 'https://i.ytimg.com/vi/' + id + (small ? '/mqdefault.jpg' : '/hqdefault.jpg');
  }

  /* ---------------------------------------------------------------------
     PLAYER POOLS
     Voice 0 is the visible player; voices 1..4 are hidden. There is one pool
     per source (YouTube, SoundCloud), created the first time a song from
     that source loads. slots[i].player always points at the active pool, so
     the engine below never needs to know which site is playing.
  --------------------------------------------------------------------- */
  const pools = { yt: [], sc: [], au: [], none: [] };
  const poolState = { yt: 'idle', sc: 'idle', au: 'ready', none: 'ready' };
  let activeKind = 'yt';

  function ensurePool(kind) {
    if (kind === 'au' || kind === 'none' || poolState[kind] !== 'idle') return;
    poolState[kind] = 'loading';
    if (kind === 'yt') loadYouTubeApi(); else loadSoundCloudApi();
  }

  function useKind(kind) {
    if (kind === activeKind && poolState[kind] !== 'idle') return;
    if (kind !== activeKind) {
      stopReplay(true);
      if (activeKind === 'au') audioStopAll();
      slots.forEach(function (s) {
        clearSlotTimers(s);
        clearHot(s);
        try { if (s.player) s.player.pauseVideo(); } catch (err) { /* ignore */ }
      });
    }
    activeKind = kind;
    if (kind !== 'au') setStarterMode(false);
    if (kind !== 'yt') setVideoHint('');
    document.body.setAttribute('data-source', kind);
    slots.forEach(function (s, i) {
      let p = pools[kind][i] || null;
      s.player = p;
      s.ready = !!(p && p.__ready);
      s.failed = false;
      s.playing = false;
      s.activePad = null;
      s.source = null;
      s.held = false;
      s.parkedPad = null;
      s.parkedClean = false;
      s.awaitingUnlock = false;
    });
    ensurePool(kind);
  }

  function loadYouTubeApi() {
    if (window.YT && typeof window.YT.Player === 'function') {
      apiReady = true;
      createPlayers();
      return;
    }
    window.onYouTubeIframeAPIReady = function () {
      apiReady = true;
      setLoaderTarget(0.20);
      createPlayers();
    };
    let tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.async = true;
    tag.onerror = function () {
      finishLoader(true);
      toast("Can't reach YouTube — check your connection or ad-blocker", 'error');
    };
    document.head.appendChild(tag);
    setTimeout(function () {
      if (!apiReady) {
        finishLoader(true);
        toast("Can't reach YouTube — check your connection or ad-blocker", 'error');
      }
    }, CONFIG.API_TIMEOUT_MS);
  }

  let ytHiddenTimers = [];

  function createPlayers() {
    if (!ytVoice0Created) {
      ytVoice0Created = true;
      loadStartedAt = now();
      createPlayer(0);
    }
    if (wantHiddenYt || autoPlayTake || demoEngine) ensureHiddenYtVoices();
  }

  function ensureHiddenYtVoices(staggered) {
    wantHiddenYt = true;
    if (!apiReady || activeKind !== 'yt') return;
    let limit = voiceBudget();
    let step = staggered ? (isSlowMode() ? 420 : 220) : (isSlowMode() ? 220 : 90);
    // During initial warm-up, spawn only voices with queued cluster jobs so
    // spare V1 doesn't contend for CPU/bandwidth while other clusters buffer;
    // first key press or Replay spawns any remaining spare voice on demand.
    let onlyWarmNeeded = !!(staggered && warmupRun.active && warmupRun.queue.length);
    let needed = {};
    if (onlyWarmNeeded) {
      warmupRun.queue.forEach(function (j) { needed[j.voice] = true; });
    }
    let queued = 0;
    for (let i = 1; i < limit; i++) {
      if (onlyWarmNeeded && !needed[i]) continue;
      if (pools.yt[i] || ytHiddenTimers[i]) continue;
      (function (idx, delay) {
        if (delay <= 0) {
          createPlayer(idx);
        } else {
          ytHiddenTimers[idx] = setTimeout(function () {
            ytHiddenTimers[idx] = 0;
            if (!pools.yt[idx] && apiReady && activeKind === 'yt') createPlayer(idx);
          }, delay);
        }
      })(i, queued * step);
      queued++;
    }
    ytHiddenCreated = true;
  }

  function createPlayer(index) {
    let vars = Object.assign({}, CONFIG.BASE_PLAYER_VARS, { controls: index === 0 ? 1 : 0 });
    if (location.origin && location.origin !== 'null') vars.origin = location.origin;
    let player;
    let startId = kindOf(state.videoId) === 'yt' && state.videoId ? state.videoId : CONFIG.DEFAULT_VIDEO.id;
    if (index === 0) ytVoice0StartId = startId;
    try {
      player = new window.YT.Player('player' + index, {
        width: index === 0 ? '100%' : 200,
        height: index === 0 ? '100%' : 200,
        videoId: startId,
        playerVars: vars,
        events: {
          onReady: function () {
            pools.yt[index].__ready = true;
            if (activeKind === 'yt') { slots[index].player = pools.yt[index]; onPlayerReady(index); }
          },
          onStateChange: function (e) { if (activeKind === 'yt') onPlayerStateChange(index, e); },
          onError: function (e) { if (activeKind === 'yt') onPlayerError(index, e.data); },
          onAutoplayBlocked: function () { onAutoplayBlocked(); }
        }
      });
    } catch (err) {
      toast('Could not start the YouTube player — reload the page', 'error');
      return;
    }
    player.__startId = startId;
    pools.yt[index] = player;
    if (activeKind === 'yt') slots[index].player = player;
  }

  /* SoundCloud: the official widget, wrapped so it answers the same calls
     the engine makes to a YouTube player. Two differences it hides:
     SoundCloud reports "playing" as soon as play() is called, so we watch
     the position actually move before saying the voice is sounding; and
     loading a track never autoplays. */
  const SC_WIDGET_OPTS = 'auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false' +
    '&show_teaser=false&buying=false&sharing=false&download=false&show_playcount=false';

  function scPageUrl(id) { return 'https://soundcloud.com/' + id.slice(3); }

  function ScPlayer(mount, index, visible, handlers) {
    let self = this;
    this.index = index;
    this.key = state.videoId;
    this.visible = visible;
    this.handlers = handlers;
    this.ps = -1;            // YouTube-style state: -1 none, 5 cued, 1 playing, 2 paused, 3 starting, 0 ended
    this.pos = 0;
    this.dur = 0;
    this.title = '';
    this.vol = 100;
    this.muted = false;
    this.loaded = false;
    this.watchTimer = null;
    this.primeToken = 0;
    this.priming = false;
    this.__ready = false;

    let iframe = document.createElement('iframe');
    iframe.className = 'sc-frame';
    iframe.title = 'SoundCloud player';
    iframe.allow = 'autoplay; encrypted-media';
    iframe.src = 'https://w.soundcloud.com/player/?url=' + encodeURIComponent(scPageUrl(this.key)) + '&' + SC_WIDGET_OPTS +
      '&visual=' + (visible ? 'true' : 'false');
    mount.appendChild(iframe);
    this.iframe = iframe;
    let w = window.SC.Widget(iframe);
    this.w = w;
    let E = window.SC.Widget.Events;
    w.bind(E.READY, function () {
      if (self.__ready) return;
      self.loaded = true;
      self.ps = 5;
      self.refresh(function () {
        self.__ready = true;
        self.handlers.onReady();
      });
    });
    w.bind(E.PLAY_PROGRESS, function (e) { if (e && isFinite(e.currentPosition)) self.pos = e.currentPosition / 1000; });
    w.bind(E.PAUSE, function () {
      // SoundCloud's "paused" message arrives late; one landing just after we
      // started the voice again belongs to the earlier pause, so ignore it.
      if (self.ps === 2 || self.ps === 3) return;
      self.stopWatch();
      self.ps = 2;
      self.handlers.onStateChange({ data: 2 });
    });
    w.bind(E.FINISH, function () {
      self.stopWatch();
      self.ps = 0;
      self.handlers.onStateChange({ data: 0 });
    });
    w.bind(E.ERROR, function () { self.handlers.onError('sc'); });
  }

  ScPlayer.prototype.refresh = function (done) {
    let self = this;
    let key = this.key;
    this.w.getCurrentSound(function (sound) {
      if (self.key !== key) return;
      if (sound) {
        self.dur = (sound.duration || 0) / 1000;
        let user = sound.user && sound.user.username ? sound.user.username : '';
        self.title = (user ? user + ' - ' : '') + (sound.title || 'SoundCloud track');
        let art = sound.artwork_url || (sound.user && sound.user.avatar_url) || '';
        if (art) {
          artCache[key] = art.replace('-large.', '-t500x500.');
          if (key === state.videoId) setAmbient(key);
        }
        if (self.index === 0 && sound.policy === 'SNIP') {
          toast('SoundCloud only allows a 30-second preview of this track here', 'warn', 5000);
        }
      }
      if (done) done();
    });
  };

  ScPlayer.prototype.stopWatch = function () { clearInterval(this.watchTimer); this.watchTimer = null; };

  /* Park = get ready to sound instantly at t. On SoundCloud a spot that has
     just been played starts in ~40 ms, but one jumped to while paused takes
     ~270 ms or more. So play it silently for a moment, then pause there. */
  ScPlayer.prototype.park = function (t) {
    let self = this;
    let token = ++this.primeToken;
    this.stopWatch();
    this.pos = t;
    if (!this.loaded) return;
    this.priming = true;
    this.ps = 2; // to the engine it's simply parked
    this.w.setVolume(0);
    this.w.seekTo(Math.round(t * 1000));
    this.w.play();
    let began = now();
    (function check() {
      if (token !== self.primeToken) return;
      self.w.getPosition(function (ms) {
        if (token !== self.primeToken) return;
        if (ms / 1000 > t + 0.08 || now() - began > 1500) {
          self.w.pause();
          self.w.seekTo(Math.round(t * 1000));
          self.pos = t;
          setTimeout(function () {
            if (token !== self.primeToken) return;
            self.priming = false;
            if (!self.muted) self.w.setVolume(self.vol);
          }, 80);
        } else {
          setTimeout(check, 30);
        }
      });
    })();
  };

  // Anything the engine asks for takes over from a warm-up in progress.
  ScPlayer.prototype.cancelPrime = function () {
    if (!this.priming) return;
    this.primeToken += 1;
    this.priming = false;
    if (!this.muted) this.w.setVolume(this.vol);
  };

  // Report "playing" only once the position really moves past where we started.
  ScPlayer.prototype.watch = function (from) {
    let self = this;
    let began = now();
    this.stopWatch();
    this.watchTimer = setInterval(function () {
      if (self.ps !== 3 || now() - began > 6000) { self.stopWatch(); return; }
      self.w.getPosition(function (ms) {
        self.pos = ms / 1000;
        if (self.ps === 3 && ms / 1000 > from + 0.02) {
          self.stopWatch();
          self.ps = 1;
          self.handlers.onStateChange({ data: 1 });
        }
      });
    }, 20);
  };

  ScPlayer.prototype.playVideo = function () {
    this.cancelPrime();
    if (this.ps === 1) return;
    this.ps = 3;
    this.w.play();
    this.watch(this.pos);
  };

  ScPlayer.prototype.pauseVideo = function () {
    this.cancelPrime();
    this.stopWatch();
    this.w.pause();
    this.ps = this.loaded ? 2 : this.ps;
  };

  ScPlayer.prototype.seekTo = function (sec) {
    this.cancelPrime();
    let t = Math.max(0, Number(sec) || 0);
    this.pos = t;
    this.w.seekTo(Math.round(t * 1000));
    if (this.ps === 3) this.watch(t);
  };

  ScPlayer.prototype.mute = function () { this.muted = true; this.w.setVolume(0); };
  ScPlayer.prototype.unMute = function () { this.muted = false; if (!this.priming) this.w.setVolume(this.vol); };
  ScPlayer.prototype.isMuted = function () { return this.muted; };
  ScPlayer.prototype.setVolume = function (v) { this.vol = v; if (!this.muted && !this.priming) this.w.setVolume(v); };
  ScPlayer.prototype.getPlayerState = function () { return this.ps; };
  ScPlayer.prototype.getCurrentTime = function () { return this.pos; };
  ScPlayer.prototype.getDuration = function () { return this.loaded ? this.dur : 0; };
  ScPlayer.prototype.getVideoData = function () { return { video_id: this.key, title: this.title }; };
  ScPlayer.prototype.setPlaybackQuality = function () {};

  // YouTube's loadVideoById autoplays; here both load without playing.
  ScPlayer.prototype.cueVideoById = function (opts) {
    let self = this;
    let id = opts && opts.videoId;
    let start = Number(opts && opts.startSeconds) || 0;
    if (!id || kindOf(id) !== 'sc') return;
    if (id === this.key && this.loaded) {
      this.pauseVideo();
      this.seekTo(start);
      this.ps = 2;
      return;
    }
    this.stopWatch();
    this.key = id;
    this.loaded = false;
    this.dur = 0;
    this.title = '';
    this.ps = -1;
    this.pos = start;
    let options = { visual: this.visible, auto_play: false, hide_related: true, show_comments: false, show_user: true,
      show_reposts: false, show_teaser: false, buying: false, sharing: false, download: false, show_playcount: false };
    options.callback = function () {
      if (self.key !== id) return;
      self.loaded = true;
      self.ps = 5;
      if (start) self.w.seekTo(Math.round(start * 1000));
      self.refresh();
    };
    this.w.load(scPageUrl(id), options);
  };
  ScPlayer.prototype.loadVideoById = ScPlayer.prototype.cueVideoById;

  function loadSoundCloudApi() {
    let done = function () {
      if (!window.SC || !window.SC.Widget) { poolState.sc = 'idle'; return; }
      createScPlayers();
    };
    if (window.SC && window.SC.Widget) { done(); return; }
    let tag = document.createElement('script');
    tag.src = 'https://w.soundcloud.com/player/api.js';
    tag.async = true;
    tag.onload = done;
    tag.onerror = function () {
      poolState.sc = 'idle';
      toast("Can't reach SoundCloud — check your connection or ad-blocker", 'error');
    };
    document.head.appendChild(tag);
  }

  function createScPlayers() {
    for (let i = 0; i < CONFIG.VOICES; i++) {
      let mount;
      if (i === 0) mount = dom.scScreen;
      else {
        mount = el('div', 'voice-mount');
        mount.setAttribute('aria-hidden', 'true');
        document.body.appendChild(mount);
      }
      (function (index) {
        pools.sc[index] = new ScPlayer(mount, index, index === 0, {
          onReady: function () {
            if (activeKind !== 'sc') return;
            slots[index].player = pools.sc[index];
            onPlayerReady(index);
          },
          onStateChange: function (e) { if (activeKind === 'sc') onPlayerStateChange(index, e); },
          onError: function (code) { if (activeKind === 'sc') onPlayerError(index, code); }
        });
      })(i);
    }
    poolState.sc = 'ready';
  }

  /* Track YouTube's forward read-ahead buffer window per voice. */
  function noteBuffered(slot, t, customEnd) {
    if (!slot || !isFinite(t) || t < 0) return;
    slot.lastTime = t;
    let start = Math.max(0, t - 1.5);
    let end = customEnd && isFinite(customEnd) && customEnd > t
      ? Math.min(state.duration || customEnd, customEnd)
      : (state.duration ? Math.min(state.duration, t + 21) : (t + 21));
    let merged = false;
    for (let i = 0; i < slot.bufRanges.length; i++) {
      let r = slot.bufRanges[i];
      if (start <= r.end + 1 && end >= r.start - 1) {
        r.start = Math.min(r.start, start);
        r.end = Math.max(r.end, end);
        r.at = now();
        merged = true;
        break;
      }
    }
    if (!merged) {
      slot.bufRanges.push({ start: start, end: end, at: now() });
      if (slot.bufRanges.length > 4) slot.bufRanges.shift();
    }
    refreshWarmUI();
  }

  function slotHasBuffered(slot, t) {
    if (!slot || !slot.primed || !slot.bufRanges || !slot.bufRanges.length) return false;
    for (let i = 0; i < slot.bufRanges.length; i++) {
      let r = slot.bufRanges[i];
      if (t >= r.start && t <= r.end) return true;
    }
    return false;
  }

  function padHasAnyBuffer(padIndex) {
    let t = state.times[padIndex];
    for (let v = 0; v < CONFIG.VOICES; v++) {
      if (slots[v].ready && !slots[v].failed && slotHasBuffered(slots[v], t)) return true;
    }
    return false;
  }

  /* "Getting your keys ready": warm each cluster muted on its home voice so
     YouTube's read-ahead buffers every key in that region at once. Always
     playable mid-warmup — pressing any key immediately yields its voice. */
  function cancelSlotWarmup(slot, requeue) {
    if (!slot || !slot.warmingJob) return;
    let job = slot.warmingJob;
    slot.warmingJob = null;
    clearTimeout(job.timer);
    clearInterval(job.poll);
    if (job.token === warmupRun.token) {
      warmupRun.inFlight = Math.max(0, warmupRun.inFlight - 1);
      if (requeue && !job.done) warmupRun.queue.push(job);
      pumpWarmupQueue();
    }
  }

  function stopClusterWarmup() {
    warmupRun.token += 1;
    warmupRun.active = false;
    warmupRun.queue = [];
    warmupRun.inFlight = 0;
    slots.forEach(function (s) {
      if (s.warmingJob) {
        clearTimeout(s.warmingJob.timer);
        clearInterval(s.warmingJob.poll);
        s.warmingJob = null;
        if (s.activePad === null && s.player && s.ready) {
          try {
            s.player.pauseVideo();
            if (!(loadMuted && s.index === 0)) s.player.unMute();
            s.player.setVolume(100);
          } catch (err) { /* ignore */ }
        }
      }
    });
  }

  function triggerAutoPlayTake() {
    if (!autoPlayTake || !state.take || replay.on) return;
    autoPlayTake = false;
    let tok = loadToken;
    let fired = false;
    function go() {
      if (fired) return;
      fired = true;
      if (loadToken === tok && state.take && !replay.on) playTake();
    }
    if (loader.open && !loader.finishing) {
      loader.onDone = go;
      finishLoader();
      setTimeout(go, 950);
    } else {
      setTimeout(go, loader.open ? 380 : 120);
    }
  }

  function refreshWarmUI() {
    if (!state.duration) return;
    // Extra keys never warm from YouTube: they count as ready and are left out of "x / y".
    let all = activeList();
    all.forEach(function (i) { if (extraOf(i)) { padReady[i] = true; markPadWarm(i, false); } });
    let list = all.filter(function (i) { return !extraOf(i); });
    let readyCount = 0;
    if (warmupRun.active && dom.board) dom.board.classList.remove('is-charging');
    for (let k = 0; k < list.length; k++) {
      let i = list[k];
      if (activeKind !== 'yt' || !warmupRun.active || padHasAnyBuffer(i)) padReady[i] = true;
      if (padReady[i]) readyCount++;
      markPadWarm(i, warmupRun.active && !padReady[i]);
    }
    let loadingKeys = warmupRun.active && readyCount < list.length;
    // A one-off line (nudge, "play it on the keys") keeps the chip for its own moment.
    let holding = now() < videoHoldUntil;
    if (!holding) {
      setKeysStatus(loadingKeys ? 'Getting your keys ready · ' + readyCount + ' / ' + list.length : '');
      if (activeKind === 'yt' && loadingKeys) setVideoHint(VIDEO_LOADING_HINT + ' · ' + readyCount + ' / ' + list.length);
    }
    if (warmupRun.active && readyCount >= list.length && warmupRun.inFlight === 0 && !warmupRun.queue.length) {
      warmupRun.active = false;
      warmupRun.doneAt = now();
      setKeysStatus('');
      if (activeKind === 'yt') { videoHoldUntil = 0; showKeysReadyHint(); }
      if (!loader.open) playKeysWave();
      lastWarmMs = Math.round(warmupRun.doneAt - warmupRun.startedAt);
      updateStatusNote();
      if (autoPlayTake && state.take) {
        triggerAutoPlayTake();
        return;
      }
      scheduleSpareVoiceSpawn();
    } else {
      updateStatusNote();
    }
    syncLoaderWarmup(readyCount, list.length);
  }

  function scheduleSpareVoiceSpawn() {
    if (activeKind !== 'yt' || demoEngine || replay.on || voiceBudget() < 2) return;
    let tok = loadToken;
    setTimeout(function () {
      if (loadToken !== tok || activeKind !== 'yt' || !state.duration || warmupRun.active || replay.on) return;
      ensureHiddenYtVoices(true);
      // Also quietly buffer already-created spare voices (e.g. after Shuffle
      // or switching songs) on their home clusters while idle.
      let limit = voiceBudget();
      let n = 0;
      for (let i = 1; i < limit; i++) {
        let s = slots[i];
        if (!s || !s.ready || s.failed || s.activePad !== null || s.awaitingUnlock || s.warmingJob) continue;
        let hp = homePadForVoice(i);
        if (slotHasBuffered(s, state.times[hp])) continue;
        (function (idx, pad, delay) {
          setTimeout(function () {
            if (loadToken !== tok || activeKind !== 'yt' || !state.duration || warmupRun.active || replay.on) return;
            let sl = slots[idx];
            if (sl && sl.ready && !sl.failed && sl.activePad === null && !sl.awaitingUnlock && !sl.warmingJob &&
                !slotHasBuffered(sl, state.times[pad])) {
              unlockSlot(idx, pad);
            }
          }, delay);
        })(i, hp, n * 350);
        n++;
      }
    }, 250);
  }

  function startClusterWarmup() {
    stopClusterWarmup();
    if (!state.duration || demoEngine) return;
    let list = activeList().filter(function (i) { return !extraOf(i); });
    if (activeKind !== 'yt') {
      padReady.fill(true);
      refreshWarmUI();
      return;
    }
    for (let k = 0; k < 36; k++) padReady[k] = !!extraOf(k);
    let token = warmupRun.token;
    let takeFirstOrder = [];
    if (autoPlayTake && state.take && state.take.events) {
      state.take.events.slice().sort(function (a, b) { return a.t - b.t; }).forEach(function (e) {
        if (takeFirstOrder.indexOf(e.i) === -1) takeFirstOrder.push(e.i);
      });
    }
    // Build one warm job per owner cluster, sorted so take-needed clusters warm first.
    let byVoice = {};
    list.forEach(function (padIndex) {
      let v = padAffinity[padIndex];
      if (!byVoice[v]) byVoice[v] = [];
      byVoice[v].push(padIndex);
    });
    let jobs = [];
    Object.keys(byVoice).forEach(function (vk) {
      let v = Number(vk);
      let pads = byVoice[v].slice().sort(function (a, b) { return state.times[a] - state.times[b]; });
      let clusterTakePads = takeFirstOrder.filter(function (p) { return pads.indexOf(p) !== -1; });
      let parkPad = clusterTakePads.length ? clusterTakePads[0] : pads[0];
      // On desktop (5 voices), replay uses hidden voices V1..V4, so don't skip
      // warming V1 just because V0 already buffered 0:00..22s.
      let needOwnVoice = !!(autoPlayTake && clusterTakePads.length && v > 0 && voiceBudget() > 3);
      let isBuffered = needOwnVoice
        ? function (p) { return slotHasBuffered(slots[v], state.times[p]); }
        : padHasAnyBuffer;
      let allBuffered = pads.every(isBuffered);
      if (allBuffered) {
        pads.forEach(function (p) { padReady[p] = true; });
        if (slots[v] && slots[v].ready && slots[v].activePad === null) {
          parkSlot(v, state.times[parkPad], parkPad);
        }
        return;
      }
      let startSec = state.times[pads[0]] || 0;
      let endSec = state.times[pads[pads.length - 1]] || startSec;
      // For a shared beat, ensure every take hit in this cluster sits cleanly
      // inside YouTube's forward read-ahead window (even on mobile 4G).
      if (clusterTakePads.length) {
        let takeTimes = clusterTakePads.map(function (p) { return state.times[p] || 0; });
        let takeMin = Math.min.apply(null, takeTimes);
        let takeMax = Math.max.apply(null, takeTimes);
        if (takeMax - startSec > 13.5) {
          startSec = Math.max(startSec, round(Math.max(0, takeMin - 1.5), 2));
        }
        endSec = Math.max(takeMax, Math.min(endSec, startSec + 17));
      }
      jobs.push({
        token: token,
        voice: v,
        pads: pads,
        parkPad: parkPad,
        takeRank: clusterTakePads.length ? takeFirstOrder.indexOf(clusterTakePads[0]) : 999,
        startSec: startSec,
        endSec: endSec,
        done: false,
        attempts: 0
      });
    });
    jobs.sort(function (a, b) {
      if (a.takeRank !== b.takeRank) return a.takeRank - b.takeRank;
      return a.startSec - b.startSec;
    });
    // If Cluster 0 isn't already buffered on V0 yet (and we aren't auto-playing
    // a shared take on desktop hidden voices), warm it on already-booted V0.
    if (!OPT_NOV0 && !autoPlayTake && jobs.length && jobs[0].voice !== 0 && slots[0].ready && slots[0].activePad === null &&
        !padHasAnyBuffer(jobs[0].pads[0]) && jobs[0].startSec < 25) {
      jobs[0].voice = 0;
    }
    warmupRun.active = jobs.length > 0;
    warmupRun.startedAt = now();
    warmupRun.doneAt = jobs.length ? 0 : now();
    warmupRun.queue = jobs;
    warmupRun.inFlight = 0;
    refreshWarmUI();
    if (jobs.length) pumpWarmupQueue();
  }

  function pumpWarmupQueue() {
    if (!warmupRun.active || replay.on) return;
    let token = warmupRun.token;
    let maxConc = (isSlowMode() || IS_TOUCH || IS_IOS) ? 1 : 2;
    while (warmupRun.inFlight < maxConc && warmupRun.queue.length) {
      // Find first job whose voice is ready & idle.
      let idx = -1;
      for (let i = 0; i < warmupRun.queue.length; i++) {
        let j = warmupRun.queue[i];
        let s = slots[j.voice];
        if (s && s.ready && !s.failed && s.activePad === null && !s.warmingJob) { idx = i; break; }
      }
      if (idx === -1) {
        // Hidden voices may still be booting; check again shortly unless all failed.
        let anyPending = warmupRun.queue.some(function (j) { return !slots[j.voice] || !slots[j.voice].failed; });
        if (anyPending && now() - warmupRun.startedAt < 14000) {
          setTimeout(function () { if (warmupRun.token === token) pumpWarmupQueue(); }, 200);
        } else if (warmupRun.inFlight === 0) {
          finishWarmupRun(token);
        }
        return;
      }
      let job = warmupRun.queue.splice(idx, 1)[0];
      runWarmJob(job);
    }
    if (warmupRun.inFlight === 0 && !warmupRun.queue.length) finishWarmupRun(token);
  }

  /* Detect whether a YouTube voice is currently showing an ad (never skip or
     block ads — only inform the user calmly so stalls aren't mysterious). */
  function isSlotAd(slot) {
    if (activeKind !== 'yt' || !slot || !slot.player || !state.videoId) return false;
    try {
      let data = slot.player.getVideoData ? slot.player.getVideoData() : null;
      if (data && data.video_id && data.video_id !== state.videoId) return true;
      let dur = slot.player.getDuration ? slot.player.getDuration() : 0;
      if (dur > 0 && state.duration > 30 && Math.abs(dur - state.duration) > 5) return true;
    } catch (err) { /* ignore */ }
    return false;
  }

  /* Calm, non-intrusive status text in .np-sub (DESIGN_GUIDE §1 & §2). */
  function updateStatusNote() {
    if (!dom.videoSub || document.body.classList.contains('is-loading')) return;
    let anyAd = slots.some(function (s) { return s.adPlaying; });
    if (anyAd) {
      dom.videoSub.textContent = 'YouTube is playing an ad — keys will resume right after';
      dom.videoSub.classList.add('is-status');
      if (now() - lastAdToastAt > 12000) {
        lastAdToastAt = now();
        toast('YouTube is playing an ad — keys will resume right after', 'warn', 4200);
      }
      return;
    }
    let anyLongBuf = slots.some(function (s) { return s.activePad !== null && !s.playing && s.bufLong; });
    let anyBuf = slots.some(function (s) { return s.activePad !== null && !s.playing && s.bufUiShown; });
    if (anyLongBuf) {
      dom.videoSub.textContent = 'YouTube is buffering — slow connection';
      dom.videoSub.classList.add('is-status');
      return;
    }
    if (anyBuf) {
      dom.videoSub.textContent = 'YouTube is buffering…';
      dom.videoSub.classList.add('is-status');
      return;
    }
    dom.videoSub.classList.remove('is-status');
    if (warmupRun.active && state.duration) {
      let list = activeList();
      let readyCount = 0;
      for (let k = 0; k < list.length; k++) if (padReady[list[k]]) readyCount++;
      dom.videoSub.textContent = 'Getting your keys ready · ' + readyCount + ' / ' + list.length;
    } else if (state.duration) {
      let bpmTxt = activeKind === 'au' && au.analysis && au.analysis.bpm ? ' · ~' + au.analysis.bpm + ' BPM' : '';
      dom.videoSub.textContent = formatTime(state.duration, 0) + ' · ' + activeList().length + ' keys' + bpmTxt;
    }
  }

  /* Start playback on a voice WITHOUT re-fetching the video manifest when the
     voice already has state.videoId loaded (calling loadVideoById on an already
     loaded player costs ~1.2s of manifest reload on 4x CPU and blanks V0!). */
  function startPlayerAt(slot, time, opts) {
    opts = opts || {};
    let t = Math.max(0, Number(time) || 0);
    if (opts.muted) {
      slot.player.mute();
    } else {
      slot.player.unMute();
      slot.player.setVolume(100);
    }
    let ps = -1;
    try { ps = slot.player.getPlayerState(); } catch (e) { ps = -1; }
    let sameVideo = slot.player.__startId === state.videoId;
    if (activeKind === 'yt' && state.videoId && (!sameVideo || (!slot.primed && (ps === -1 || ps === 5) && t > 5))) {
      slot.player.loadVideoById({ videoId: state.videoId, startSeconds: t });
      slot.player.__startId = state.videoId;
      return;
    }
    if (activeKind === 'yt' && (ps === -1 || ps === 5)) {
      // seekTo() on a cued/unstarted player starts playback at t without
      // reloading the video manifest; nudge playVideo() if needed on slow CPUs.
      slot.player.seekTo(t, true);
      let tagPad = slot.activePad;
      let tagJob = slot.warmingJob;
      [90, 280].forEach(function (ms) {
        setTimeout(function () {
          if (!slot.player || !slot.ready) return;
          if (tagPad !== null && slot.activePad !== tagPad) return;
          if (tagJob && slot.warmingJob !== tagJob) return;
          let ps2 = -1;
          try { ps2 = slot.player.getPlayerState(); } catch (e) { ps2 = -1; }
          if (ps2 === -1 || ps2 === 5 || ps2 === 2) {
            try { slot.player.playVideo(); } catch (e) { /* ignore */ }
          }
        }, ms);
      });
      return;
    }
    if (!opts.alreadyThere) slot.player.seekTo(t, true);
    slot.player.playVideo();
  }

  function finishWarmupRun(token) {
    if (warmupRun.token !== token) return;
    warmupRun.active = false;
    warmupRun.doneAt = now();
    lastWarmMs = Math.round(warmupRun.doneAt - warmupRun.startedAt);
    padReady.fill(true);
    activeList().forEach(function (i) {
      markPadWarm(i, false);
    });
    updateStatusNote();
    if (autoPlayTake && state.take) {
      triggerAutoPlayTake();
    } else {
      finishLoader();
      scheduleSpareVoiceSpawn();
    }
  }

  function runWarmJob(job) {
    let slot = slots[job.voice];
    if (!slot || !slot.ready || slot.failed || slot.activePad !== null) {
      pumpWarmupQueue();
      return;
    }
    if (slot.awaitingUnlock) finishUnlock(slot.index, true);
    let targetParkPad = job.parkPad !== undefined ? job.parkPad : job.pads[0];
    let targetParkTime = state.times[targetParkPad] !== undefined ? state.times[targetParkPad] : job.startSec;
    // Already buffered this whole cluster? Just park cleanly and mark done!
    if (slotHasBuffered(slot, job.startSec) && slotHasBuffered(slot, job.endSec)) {
      parkSlot(slot.index, targetParkTime, targetParkPad);
      job.pads.forEach(function (p) { padReady[p] = true; });
      job.done = true;
      refreshWarmUI();
      pumpWarmupQueue();
      return;
    }
    warmupRun.inFlight += 1;
    clearHot(slot);
    slot.warmingJob = job;
    job.beganAt = now();
    job.playAt = 0;
    job.extended = false;
    job.nudges = 0;
    job.lastNudgeAt = 0;
    let hardTimeout = (isSlowMode() || IS_TOUCH) ? 5500 : 3800;
    let maxDwell = (isSlowMode() || IS_TOUCH) ? 2000 : 950;

    function complete(ok) {
      if (slot.warmingJob !== job) return;
      slot.warmingJob = null;
      clearTimeout(job.timer);
      clearInterval(job.poll);
      job.done = true;
      if (job.token === warmupRun.token) warmupRun.inFlight = Math.max(0, warmupRun.inFlight - 1);
      if (slot.activePad === null) {
        try {
          slot.player.pauseVideo();
          if (ok) parkSlot(slot.index, targetParkTime, targetParkPad);
          if (!(loadMuted && slot.index === 0)) slot.player.unMute();
          slot.player.setVolume(100);
        } catch (err) { /* ignore */ }
      }
      if (ok) {
        let loadedEnd = job.startSec + 11;
        try {
          let f = slot.player.getVideoLoadedFraction ? slot.player.getVideoLoadedFraction() : 0;
          if (f > 0 && state.duration) {
            let realEnd = f * state.duration;
            if (realEnd > job.startSec + 1) loadedEnd = realEnd;
          }
        } catch (err) { /* ignore */ }
        noteBuffered(slot, job.startSec, loadedEnd);
        job.pads.forEach(function (p) { padReady[p] = true; });
      }
      refreshWarmUI();
      if (job.token === warmupRun.token) pumpWarmupQueue();
    }

    try {
      startPlayerAt(slot, job.startSec, { muted: true });
    } catch (err) { complete(false); return; }

    function onTimeout() {
      if (slot.warmingJob !== job) return;
      let ps = -1;
      try { ps = slot.player.getPlayerState(); } catch (e) { ps = -1; }
      // If actively buffering (3), give one grace extension instead of aborting!
      if (!job.extended && !job.playAt && ps === 3) {
        job.extended = true;
        job.timer = setTimeout(onTimeout, 2500);
        return;
      }
      complete(!!job.playAt);
    }
    job.timer = setTimeout(onTimeout, hardTimeout);
    job.poll = setInterval(function () {
      if (slot.warmingJob !== job || job.token !== warmupRun.token) { clearInterval(job.poll); return; }
      if (slot.activePad !== null) { cancelSlotWarmup(slot, false); return; }
      let ps = -1;
      try { ps = slot.player.getPlayerState(); } catch (e) { ps = -1; }
      if (!job.playAt && (ps === -1 || ps === 5 || ps === 2) && now() - job.beganAt > 450 && job.nudges < 3) {
        if (now() - job.lastNudgeAt > 650) {
          job.nudges += 1;
          job.lastNudgeAt = now();
          try {
            slot.player.mute();
            if ((ps === -1 || ps === 5) && !slot.primed && state.videoId && job.nudges >= 2) {
              slot.player.loadVideoById({ videoId: state.videoId, startSeconds: job.startSec });
              slot.player.__startId = state.videoId;
            } else {
              if (ps === -1 || ps === 5) slot.player.seekTo(job.startSec, true);
              slot.player.playVideo();
            }
          } catch (err) { /* ignore */ }
        }
      }
      if (ps === 1) {
        slot.primed = true;
        if (!job.playAt) {
          job.playAt = now();
          // Runtime slow-CPU/network check during warmup
          if (job.playAt - job.beganAt > 3800) slowRuntime = true;
        }
        let dwell = now() - job.playAt;
        let loadedEnd = 0;
        try {
          let f = slot.player.getVideoLoadedFraction ? slot.player.getVideoLoadedFraction() : 0;
          if (f > 0 && state.duration) loadedEnd = f * state.duration;
        } catch (err) { /* ignore */ }
        if (loadedEnd >= job.startSec + 2) noteBuffered(slot, job.startSec, loadedEnd);
        if ((loadedEnd >= job.endSec - 0.5 && dwell >= 240) || dwell >= maxDwell) {
          complete(true);
        }
      }
    }, 110);
  }

  /* Partition keys chronologically across voices using natural time-gap
     clusters so each voice owns a tight contiguous window (never straddling
     a 100s jump across clusters when a 3-cluster share opens on desktop). */
  function computeAffinity() {
    let budget = voiceBudget();
    let owners = [];
    if (state.layout === 36 && budget === 3) owners = [0, 1, 2];
    else {
      for (let v = 1; v < budget; v++) owners.push(v);
      if (!owners.length) owners = [0];
    }
    let list = activeList().slice().sort(function (a, b) { return state.times[a] - state.times[b]; });
    voiceHomes = {};
    let n = list.length;
    // Detect natural cluster splits (adjacent timestamp gaps > 12s).
    let gaps = [];
    for (let g = 0; g < n - 1; g++) {
      let diff = (state.times[list[g + 1]] || 0) - (state.times[list[g]] || 0);
      if (diff > 12) gaps.push({ after: g, diff: diff });
    }
    let groups = [];
    if (gaps.length && owners.length > 1) {
      // Keep up to owners.length - 1 largest natural gaps so each natural
      // cluster maps cleanly onto a single voice without straddling jumps.
      gaps.sort(function (a, b) { return b.diff - a.diff; });
      let cuts = gaps.slice(0, owners.length - 1).map(function (x) { return x.after; }).sort(function (a, b) { return a - b; });
      let start = 0;
      cuts.forEach(function (c) {
        groups.push(list.slice(start, c + 1));
        start = c + 1;
      });
      groups.push(list.slice(start));
    } else {
      for (let o = 0; o < owners.length; o++) groups.push([]);
      for (let k = 0; k < n; k++) {
        let bucket = Math.min(owners.length - 1, Math.floor((k * owners.length) / Math.max(1, n)));
        groups[bucket].push(list[k]);
      }
      groups = groups.filter(function (g) { return g.length > 0; });
    }
    groups.forEach(function (grp, idx) {
      let v = owners[Math.min(idx, owners.length - 1)];
      grp.forEach(function (padIdx) {
        padAffinity[padIdx] = v;
        if (voiceHomes[v] === undefined) voiceHomes[v] = padIdx;
      });
    });
    // Voice 0 (visible) shares the first cluster's earliest key so the very first tap is warm.
    if (voiceHomes[0] === undefined && list.length) voiceHomes[0] = list[0];
    // On 4-voice 16-pad mobile (2 clusters), assign spare V3 to Cluster 1's earliest key
    // so both halves of the pad grid have 2 warm RAM voices with zero extra boot time.
    if (voiceHomes[3] === undefined && voiceHomes[2] !== undefined) voiceHomes[3] = voiceHomes[2];
    // Assign inactive pads to whichever owner has the nearest home timestamp.
    for (let i = 0; i < 36; i++) {
      if (list.indexOf(i) !== -1) continue;
      let bestV = owners[0];
      let bestD = Infinity;
      owners.forEach(function (v) {
        let hp = voiceHomes[v];
        if (hp === undefined) return;
        let d = Math.abs(state.times[i] - state.times[hp]);
        if (d < bestD) { bestD = d; bestV = v; }
      });
      padAffinity[i] = bestV;
    }
  }

  function homePadForVoice(index) {
    if (voiceHomes[index] !== undefined) return voiceHomes[index];
    let list = activeList();
    if (!list.length) return 0;
    return list[Math.round(index * list.length / Math.max(1, voiceBudget())) % list.length];
  }

  function onPlayerReady(index) {
    let slot = slots[index];
    slot.ready = true;
    if (index === 0) {
      player0ReadyAt = now();
      setLoaderTarget(0.28);
      updateTitleFromPlayer();
    }

    if (started) {
      if (state.videoId && slot.player.__startId !== state.videoId) {
        try {
          if (index === 0) slot.player.loadVideoById({ videoId: state.videoId });
          else slot.player.cueVideoById({ videoId: state.videoId });
          slot.player.__startId = state.videoId;
        } catch (err) { /* not ready for commands yet */ }
      }
      if (warmupRun.active) {
        setTimeout(pumpWarmupQueue, index === 0 ? 0 : 120);
      } else if (replay.on) {
        // Replay manages its own voice parking/priming.
      } else if (state.duration) {
        let hp = homePadForVoice(index);
        if (!slotHasBuffered(slot, state.times[hp])) unlockSlot(index, hp);
      } else if (index === 0 || activeKind === 'sc') {
        unlockSlot(index);
      }
    }
    if (gatePassed) maybeStart();
  }

  /* Warm a newly ready voice: play muted until PLAYING + brief read-ahead dwell,
     then pause and park at its target spot so it never gets trapped in CUED (5). */
  function unlockSlot(index, targetPad) {
    let slot = slots[index];
    if (!slot.player || !slot.ready) return;
    clearHot(slot);
    clearTimeout(slot.unlockTimer);
    slot.awaitingUnlock = true;
    slot.unlockPad = targetPad !== undefined ? targetPad : null;
    let t = targetPad !== undefined && state.times[targetPad] ? state.times[targetPad] : 0;
    try {
      startPlayerAt(slot, t, { muted: true });
    } catch (err) { /* ignore */ }
    let timeout = isSlowMode() ? 4500 : 2500;
    slot.unlockTimer = setTimeout(function () { finishUnlock(index); }, timeout);
  }

  function finishUnlock(index, immediate) {
    let slot = slots[index];
    if (!slot.awaitingUnlock) return;
    slot.awaitingUnlock = false;
    clearTimeout(slot.unlockTimer);
    slot.unlockTimer = null;
    let pad = slot.unlockPad;
    slot.unlockPad = null;
    try {
      if (!immediate && (Date.now() > loadGuardUntil || state.duration > 0) && slot.activePad === null) {
        slot.player.pauseVideo();
        if (pad !== null && pad !== undefined && state.duration) {
          parkSlot(index, state.times[pad], pad);
        }
      }
      if (!(loadMuted && index === 0)) slot.player.unMute();
      slot.player.setVolume(100);
    } catch (err) { /* ignore */ }
  }

  function onPlayerStateChange(index, event) {
    let slot = slots[index];
    if (!slot) return;
    let PS = (window.YT && window.YT.PlayerState) || { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 };
    if (DEBUG_MODE) dbgOnState(slot, event.data, PS);
    if (event.data === PS.PLAYING) {
      // The user pressed YouTube's own play button in the visible video: that
      // would play the whole song and fight the keys, so stop it and point at the keys.
      if (index === 0 && activeKind === 'yt' && slot.activePad === null && !slot.awaitingUnlock &&
          !slot.warmingJob && !replay.on && userVideoClickAt && now() - userVideoClickAt < 2500) {
        userVideoClickAt = 0;
        try { slot.player.pauseVideo(); } catch (err) { /* ignore */ }
        slot.playing = false;
        slot.parkedPad = null;      // next key press re-seeks instead of trusting the parked position
        slot.parkedClean = false;
        showPlayOnKeysHint();
        reclaimFocus();
        return;
      }
      let firstPlay = !slot.playing;
      slot.playing = true;
      slot.primed = true;
      slot.adPlaying = isSlotAd(slot);
      slot.bufUiShown = false;
      slot.bufLong = false;
      clearTimeout(slot.bufUiTimer);
      slot.bufUiTimer = null;
      if (slot.activePad !== null && padEls[slot.activePad]) padEls[slot.activePad].el.classList.remove('is-buffering');
      updateStatusNote();
      if (!slot.adPlaying) {
        let ct = 0;
        try { ct = slot.player.getCurrentTime ? (slot.player.getCurrentTime() || 0) : 0; } catch (err) { ct = 0; }
        if (ct > 0) noteBuffered(slot, ct);
        else if (slot.activePad !== null) noteBuffered(slot, state.times[slot.activePad] || 0);
        else if (slot.unlockPad !== null && slot.unlockPad !== undefined) noteBuffered(slot, state.times[slot.unlockPad] || 0);
      }
      clearTimeout(slot.blockTimer);
      slot.blockTimer = null;
      if (slot.awaitingUnlock) {
        clearTimeout(slot.unlockTimer);
        let dwell = isSlowMode() ? 420 : 250;
        slot.unlockTimer = setTimeout(function () { finishUnlock(index); }, dwell);
      }
      if (slot.activePad !== null && firstPlay && !slot.adPlaying) onVoiceAwake(index);
    } else if (event.data === PS.BUFFERING) {
      let adNow = isSlotAd(slot);
      if (adNow !== slot.adPlaying) { slot.adPlaying = adNow; updateStatusNote(); }
    } else if (event.data === PS.PAUSED) {
      slot.playing = false;
      if (slot.adPlaying) { slot.adPlaying = isSlotAd(slot); updateStatusNote(); }
    } else if (event.data === PS.ENDED) {
      slot.playing = false;
      if (slot.adPlaying) { slot.adPlaying = false; updateStatusNote(); }
      if (slot.activePad !== null) stopSlot(index);
    }
  }

  function onPlayerError(index, code) {
    console.warn('[samppl] player ' + index + ' error ' + code);
    let messages = {
      sc: "This SoundCloud track can't be played here — it may be private or blocked from embedding",
      2: "That link doesn't point to a video",
      5: "This video can't play here",
      100: 'That video is private or was removed',
      101: "This video's owner blocks playing it on other sites — try another upload",
      150: "This video's owner blocks playing it on other sites — try another upload"
    };
    if (index === 0) {
      loadFailed = true;
      slots[0].failed = true;
      finishLoader(true);
      if (code === 153) {
        toast(location.protocol === 'file:'
          ? 'YouTube blocks local files — run a local server (see README)'
          : 'YouTube rejected the embed (error 153)', 'error');
      } else {
        toast(messages[code] || ('Playback error ' + code), 'error');
      }
      setTitle(state.title, "Couldn't play this one");
    } else {
      slots[index].failed = true;
    }
  }

  // YouTube fires this during the muted warm-up even when sound works fine,
  // so don't warn here. press() warns if a hit genuinely never starts.
  function onAutoplayBlocked() {}

  function updateTitleFromPlayer() {
    if (!slots[0] || !slots[0].player) return;
    try {
      let data = slots[0].player.getVideoData ? slots[0].player.getVideoData() : null;
      if (data && data.title && data.video_id === state.videoId) state.title = data.title;
    } catch (err) { /* ignore */ }
    setTitle(state.title);
    saveSoon();
  }

  /* Park a voice: paused, pre-seeked, ready for an instant hit. */
  function parkSlot(index, time, padIndex) {
    let slot = slots[index];
    if (!slot.player || !slot.ready) return;
    clearHot(slot);
    let target = Number(time);
    if (!isFinite(target) || target < 0) target = 0;
    if (state.duration > 0) target = clamp(target, 0, Math.max(0, state.duration - 0.05));
    slot.parkedTime = target;
    slot.parkedPad = padIndex === undefined ? null : padIndex;
    slot.parkedClean = true;
    slot.parkedAt = now();
    if (slot.player.park) { slot.player.park(target); return; } // SoundCloud warms the spot silently
    let playerState = -1;
    try { playerState = slot.player.getPlayerState(); } catch (err) { playerState = -1; }
    try {
      // Never re-cue a player that already has state.videoId loaded/cued (it
      // wipes the manifest back to cold state 5 and causes 1s+ stalls on 4x CPU).
      if (playerState === 5 || playerState === -1) {
        if (state.videoId && slot.player.__startId !== state.videoId) {
          slot.player.cueVideoById({ videoId: state.videoId, startSeconds: target });
          slot.player.__startId = state.videoId;
        }
        slot.parkedClean = false;
      } else {
        if (playerState !== 2) slot.player.pauseVideo();
        slot.player.seekTo(target, true);
      }
    } catch (err) { /* ignore */ }
  }

  function parkVoicesInitial(force) {
    let limit = voiceBudget();
    for (let i = 0; i < limit; i++) {
      let slot = slots[i];
      if (!slot.ready) continue;
      if (force || (slot.activePad === null && !slot.awaitingUnlock)) {
        let padIndex = homePadForVoice(i);
        parkSlot(i, state.times[padIndex], padIndex);
      }
    }
  }

  /* ---------------------------------------------------------------------
     WARM-UP
     While idle, hidden voices visit cold pad positions so a first hit
     lands closer to already-fetched data. Voice 0 (the visible video) is
     never moved. Two passes per idle session, then it rests.
  --------------------------------------------------------------------- */
  function canWarm() {
    if (activeKind === 'au') return false;
    if (!gatePassed || !started || replay.on || warmupRun.active) return false;
    if (!state.duration || loadMuted) return false;
    if (document.hidden) return false;
    if (!lastPadHitAt && warmupRun.doneAt && now() - warmupRun.doneAt < 6500) return false;
    if (Date.now() - lastPadHitAt < CONFIG.WARM_IDLE_MS) return false;
    return slots.every(function (s) { return s.activePad === null; });
  }

  function stopWarmCycle() { clearTimeout(warmTimer); warmTimer = null; }

  function armWarmTimer() {
    clearTimeout(warmTimer);
    warmTimer = setTimeout(warmTick, CONFIG.WARM_INTERVAL_MS);
  }

  function resetWarmState() {
    for (let i = 0; i < 36; i++) { padWarm[i].warmedAt = 0; padWarm[i].hits = 0; }
    warmSession.fill(0);
    lastWarmerVoice = -1;
    lastHitPad = -1;
    lastPadHitAt = 0;
  }

  function warmTick() {
    warmTimer = null;
    if (!canWarm()) { armWarmTimer(); return; }
    let parked = {};
    slots.forEach(function (s) { if (s.activePad === null && s.parkedPad !== null) parked[s.parkedPad] = true; });

    let pad = -1;
    activeList().forEach(function (i) {
      if (i === lastHitPad || parked[i] || warmSession[i] >= 1) return;
      let homeV = padAffinity[i];
      let homeSlot = slots[homeV];
      if (homeSlot && slotHasBuffered(homeSlot, state.times[i])) return;
      if (pad === -1) { pad = i; return; }
      let a = padWarm[i];
      let b = padWarm[pad];
      if (a.warmedAt < b.warmedAt || (a.warmedAt === b.warmedAt && a.hits > b.hits)) pad = i;
    });
    if (pad === -1) { stopWarmCycle(); return; }

    // Keep key affinity intact: warm each pad only on its home hidden voice.
    let home = padAffinity[pad];
    let s = (home > 0 && home < voiceBudget()) ? slots[home] : null;
    if (!s || !s.ready || s.failed || s.activePad !== null || s.awaitingUnlock) {
      armWarmTimer();
      return;
    }

    unlockSlot(home, pad);
    padWarm[pad].warmedAt = Date.now();
    warmSession[pad] += 1;
    lastWarmerVoice = home;
    armWarmTimer();
  }

  /* ---------------------------------------------------------------------
     ENGINE
     press() starts a pad on a voice; release() ends a held one.
     - Hold mode (length 0): the sound lasts exactly as long as the key.
     - Fixed mode: each hit plays for the chosen length.
     A new live hit cuts any live sound whose key is no longer held, so
     sounds never pile up — they only overlap while you hold several keys.
  --------------------------------------------------------------------- */
  function usableSlots() {
    return slots.filter(function (s) { return s.ready && !s.failed && s.player; });
  }

  function pickSlot(padIndex, reserved, liveReuse) {
    let usable = usableSlots();
    if (!usable.length) return -1;
    if (OPT_NOV0 && liveReuse) {
      let hiddenOnly = usable.filter(function (s) { return s.index !== 0; });
      if (hiddenOnly.length) usable = hiddenOnly;
    }
    let time = state.times[padIndex] || 0;
    let free = usable.filter(function (s) { return s.activePad === null; });
    let healthyFree = free.filter(function (s) { return !s.stalledAt || now() - s.stalledAt > 2000; });
    let pool = healthyFree.length ? healthyFree : free;
    let home = padAffinity[padIndex];

    // 1. Hot buffered voices win first (already playing muted -> ~20ms seek + unmute
    //    vs ~280ms paused play-start). Pick the oldest hot voice so consecutive rapid
    //    taps alternate smoothly across voices (V0<->V1, V2<->V3) instead of hammering one.
    let bufCandidates = pool.filter(function (s) {
      return !(reserved && reserved[s.index]) && slotHasBuffered(s, time);
    });
    if (bufCandidates.length) {
      let hot = bufCandidates.filter(function (s) { return s.hot; });
      if (hot.length) {
        hot.sort(function (x, y) { return x.hotSince - y.hotSince; });
        return hot[0].index;
      }
    }

    // 2. A free voice already parked on this exact spot: no seek needed.
    for (let a = 0; a < pool.length; a++) {
      if (pool[a].parkedPad === padIndex && pool[a].parkedClean &&
          Math.abs(pool[a].parkedTime - time) < 0.05) return pool[a].index;
    }

    // 2a. Any free voice that already has this timestamp in its RAM read-ahead
    //     buffer. On fast desktops and non-iOS phones, prefer visible V0 (~30-60ms
    //     wake vs ~280ms off-screen); on iOS/slow CPUs keep seeks on 200x200 voices.
    if (bufCandidates.length) {
      if (!reserved && !IS_IOS && !isSlowMode()) {
        let v0 = bufCandidates.find(function (s) { return s.index === 0; });
        if (v0) return 0;
      }
      for (let b = 0; b < bufCandidates.length; b++) {
        if (bufCandidates[b].index === home) return home;
      }
      bufCandidates.sort(function (x, y) {
        return Math.abs((x.lastTime || x.parkedTime || 0) - time) - Math.abs((y.lastTime || y.parkedTime || 0) - time);
      });
      return bufCandidates[0].index;
    }

    // 2b. Live play with every buffered voice busy (fast tapping): stay inside
    //     the RAM buffer instead of pulling a cold voice from another cluster
    //     (600-1100ms network seek that also wipes that cluster's buffer).
    //     - one already sounding (ps=1): retrigger oldest immediately (~25ms seek)
    //     - all still waking up: pick the one closest to waking (preferring one
    //       without a queued tap) so press() can queue without resetting its wake!
    if (liveReuse && !reserved) {
      let busy = usable.filter(function (s) {
        return s.activePad !== null && s.source === 'live' && !s.held && slotHasBuffered(s, time);
      });
      if (busy.length) {
        let sounding = busy.filter(function (s) { return s.playing; });
        if (sounding.length) {
          sounding.sort(function (x, y) { return x.pressedAt - y.pressedAt; });
          return sounding[0].index;
        }
        let noQueue = busy.filter(function (s) { return !s.queuedTap; });
        let wakePool = noQueue.length ? noQueue : busy;
        wakePool.sort(function (x, y) { return x.pressedAt - y.pressedAt; });
        return wakePool[0].index;
      }
    }

    // 3. The pad's home affinity voice if free (keeps each voice in its cluster
    //    instead of round-robin flushing buffers across opposite ends of the song).
    for (let h = 0; h < pool.length; h++) {
      if (pool[h].index === home && !(reserved && reserved[home])) return home;
    }

    // 4. Nearest-timestamp free voice (avoiding replay-reserved voices).
    let unreserved = pool.filter(function (s) { return !(reserved && reserved[s.index]); });
    if (unreserved.length) {
      unreserved.sort(function (x, y) {
        return Math.abs((x.lastTime || x.parkedTime || 0) - time) - Math.abs((y.lastTime || y.parkedTime || 0) - time);
      });
      return unreserved[0].index;
    }
    if (free.length) return free[0].index;

    // 5. Steal: prefer a voice whose key is no longer held, then oldest (tie-break: home voice).
    let pick = null;
    usable.forEach(function (s) {
      if (!pick) { pick = s; return; }
      if (pick.held && !s.held) { pick = s; return; }
      if (pick.held === s.held && s.lastUsedAt < pick.lastUsedAt) pick = s;
    });
    return pick.index;
  }

  function readyToPlay() {
    if (!gatePassed) return false;
    if (activeKind === 'none') { nudgeSource(); return false; }
    if (!started) { toast('Warming up — one second', 'warn'); return false; }
    if (!state.duration) { toast(loadFailed ? 'Pick another song first' : 'Song is still loading', 'warn'); return false; }
    return true;
  }

  /* No pile-ups: when a live sound actually starts, it cuts live sounds from
     earlier presses whose key is no longer held. Doing this when the sound
     starts (not when the key is pressed) means fast taps are all heard —
     cutting at press time silenced voices that were still seeking. */
  function chokeEarlier(slot) {
    slots.forEach(function (s) {
      if (s === slot || s.activePad === null || s.source !== 'live' || s.held) return;
      if (s.queuedTap && s.queuedTap.pressedAt >= slot.pressedAt) return;
      if (s.pressedAt < slot.pressedAt) stopSlot(s.index, true);
    });
  }

  /* SNAP TO BEAT
     With the metronome running and Snap on, each tap is matched to the
     nearest 1/16 (or 1/8) note. If the tap came early, the key is started
     early by the engine's measured delay so the sound lands on the beat;
     a tap that came late plays right away, never later than without Snap.
     Either way the recording stores the beat time, so samppls come out tight. */
  let liveLatMs = 0;            // running average: tap -> sound for live hits
  const snapPending = {};       // pad index -> { timer, downAt, released, upAt }

  function snapTarget() {
    if (!metro.snap || !clockOn() || !metro.ctx || !metro.lastClick || replay.on) return null;
    let sub = (60 / metro.bpm) * (4 / metro.snap);
    let tNow = metro.ctx.currentTime;
    let k = Math.round((tNow - metro.lastClick) / sub);
    let gridMs = now() + (metro.lastClick + k * sub - tNow) * 1000;
    return { at: gridMs, ahead: gridMs - now() };
  }

  function livePress(padIndex) {
    onFirstPlay();
    let held = state.length === 0;
    let snap = snapTarget();
    if (!snap) return press(padIndex, { source: 'live', held: held });
    if (activeKind === 'au' || extraOf(padIndex)) {
      let early = snap.ahead > 2 && metro.ctx ? metro.ctx.currentTime + snap.ahead / 1000 : 0;
      return press(padIndex, { source: 'live', held: held, snapAt: snap.at, atCtx: early });
    }
    let wait = Math.round(snap.ahead - (liveLatMs || 120));
    if (wait < 8 || keyNotReadyYet(padIndex) || !readyToPlay()) return press(padIndex, { source: 'live', held: held, snapAt: snap.at });
    // Early tap: hold the start back so the sound lands on the beat.
    let prev = snapPending[padIndex];
    if (prev) clearTimeout(prev.timer);
    let p = { downAt: now(), released: false, upAt: 0 };
    p.timer = setTimeout(function () {
      delete snapPending[padIndex];
      if (!held || !p.released) { press(padIndex, { source: 'live', held: held, snapAt: snap.at }); return; }
      // Let go before the beat arrived: play it for as long as it was held.
      press(padIndex, { source: 'live', held: false, dur: Math.max(CONFIG.MIN_SOUND_MS, p.upAt - p.downAt), snapAt: snap.at });
    }, wait);
    snapPending[padIndex] = p;
    return -1;
  }

  function liveRelease(padIndex) {
    if (state.length !== 0) return;
    let p = snapPending[padIndex];
    if (p) { p.released = true; p.upAt = now(); return; }
    release(padIndex);
  }

  /* opts: { source: 'live' | 'replay' | 'preview', held: bool, dur: ms, snapAt: ms } */
  function press(padIndex, opts) {
    opts = opts || {};
    // An extra key plays from the audio engine and does not wait for the main
    // song's readyToPlay(), so it still sounds while a YouTube song loads.
    if (extraOf(padIndex)) {
      if (!gatePassed || !started) return -1;
      return audioPress(padIndex, opts);
    }
    // A live tap on a key that isn't loaded yet gets a visible "not yet" instead of silence.
    if ((opts.source === undefined || opts.source === 'live') && keyNotReadyYet(padIndex)) { nudgeKey(padIndex); return -1; }
    if (!readyToPlay()) return -1;
    if (padIndex < 0 || padIndex > 35) return -1;
    if (activeKind === 'au') return audioPress(padIndex, opts);
    if (activeKind === 'yt') ensureHiddenYtVoices();
    let source = opts.source || 'live';

    // Replay picks its voice ahead of time (it presses early by that voice's delay).
    let slotIndex = opts.slotIndex !== undefined && slots[opts.slotIndex] && slots[opts.slotIndex].ready &&
      slots[opts.slotIndex].activePad === null ? opts.slotIndex : pickSlot(padIndex, opts.reserved, source === 'live');
    if (slotIndex === -1) { toast('No YouTube voice is available', 'error'); return -1; }
    let slot = slots[slotIndex];

    padWarm[padIndex].hits += 1;
    lastHitPad = padIndex;
    lastPadHitAt = Date.now();
    warmSession.fill(0);
    if (!warmTimer) armWarmTimer();

    // Taking over a voice that was still sounding another pad or warming up.
    let previousPad = slot.activePad;
    let wasPlaying = !!slot.playing;
    let time = state.times[padIndex];
    let timedMs = opts.dur ? Math.max(source === 'replay' ? 30 : CONFIG.MIN_SOUND_MS, opts.dur)
      : (opts.held ? null : Math.round((state.length || 0.5) * 1000));

    // Anti-livelock: NEVER call seekTo() on a voice while it is still mid-seek
    // (!wasPlaying) — YouTube resets its seek pipeline every time, starving rapid
    // rolls into silence. Queue this latest tap on the voice instead; once the
    // current seek finishes and plays a crisp 60ms transient, it fires immediately!
    if (previousPad !== null && !wasPlaying && source === 'live' &&
        slot.source === 'live' && now() - (slot.pressedAt || 0) < 420) {
      slot.queuedTap = {
        pad: padIndex,
        time: time,
        held: !!opts.held,
        releasePending: false,
        timedMs: timedMs,
        pressedAt: now(),
        snapAt: opts.snapAt || 0
      };
      refreshGlow(padIndex);
      selectPad(padIndex);
      startHeads();
      noteHit();
      return slotIndex;
    }

    // A hot voice is still playing muted: seek first, then unmute (no play-start cost).
    let wasHot = !!slot.hot;
    let prevAwake = !!(previousPad !== null && slot.wasAwake);
    let keepAwake = !!(wasHot || wasPlaying || prevAwake);
    clearHot(slot);
    slot.queuedTap = null;
    if (previousPad !== null) closeRecEvent(slot);
    if (DEBUG_MODE) dbgCloseSlot(slot, 'stolen');
    clearSlotTimers(slot);
    if (slot.warmingJob) cancelSlotWarmup(slot, false);
    if (slot.awaitingUnlock) finishUnlock(slotIndex, true);
    padReady[padIndex] = true;
    markPadWarm(padIndex, false);

    let alreadyThere = slot.parkedClean && slot.parkedPad === padIndex &&
      Math.abs(slot.parkedTime - time) < 0.05;

    slot.activePad = padIndex;
    slot.source = source;
    slot.held = !!opts.held;
    slot.releasePending = false;
    slot.timedMs = timedMs;
    slot.lastUsedAt = now();
    slot.pressedAt = now();
    slot.warmHit = alreadyThere && now() - (slot.parkedAt || 0) > CONFIG.WARM_PARK_MS;
    slot.playing = false;
    slot.wasAwake = keepAwake;
    slot.parkedClean = false;
    slot.pressSeq = (slot.pressSeq || 0) + 1;
    slot.snapAt = opts.snapAt || 0;
    let pSeq = slot.pressSeq;
    slot.dbgStart = wasHot ? 'hot' : (keepAwake ? 'awake' : (alreadyThere ? 'parked' : 'paused'));
    if (DEBUG_MODE) dbgOnPress(slot, padIndex, time, alreadyThere, source);

    // On mobile, stop any earlier already-sounded non-held live voice BEFORE
    // starting the new voice so Android AudioFocus / hardware MediaCodec hands
    // over cleanly at 0ms without two unmuted videos contending.
    if (IS_TOUCH && source === 'live') {
      slots.forEach(function (s) {
        if (s !== slot && s.activePad !== null && s.source === 'live' && !s.held && s.playing) {
          stopSlot(s.index, true);
        }
      });
    }

    try {
      if (keepAwake) {
        slot.player.seekTo(time, true);
        if (wasHot) {
          slot.player.unMute();
          slot.player.setVolume(100);
        }
        slot.player.playVideo();
      } else {
        startPlayerAt(slot, time, { muted: false, alreadyThere: alreadyThere });
      }
    } catch (err) {
      toast('Playback was blocked — press the key again', 'warn');
    }

    // Calm buffering indicator if YouTube hasn't started sounding within 650ms.
    slot.bufUiShown = false;
    slot.bufLong = false;
    slot.bufUiTimer = setTimeout(function () {
      if (slot.pressSeq !== pSeq || slot.activePad !== padIndex || slot.playing) return;
      slot.bufUiShown = true;
      if (padEls[padIndex]) padEls[padIndex].el.classList.add('is-buffering');
      updateStatusNote();
    }, 650);

    // Safety net in case PLAYING never arrives (blocked or very slow).
    if (slot.timedMs) {
      slot.fallbackTimer = setTimeout(function () { stopSlot(slotIndex); }, slot.timedMs + 3500);
    }
    armSoundingPoll(slot, padIndex, time, pSeq, alreadyThere, keepAwake);

    slot.blockTimer = setTimeout(function () {
      if (slot.pressSeq !== pSeq || slot.activePad !== padIndex || slot.playing) return;
      if (isSlotAd(slot)) { slot.adPlaying = true; updateStatusNote(); return; }
      let ps = -1;
      try { ps = slot.player.getPlayerState(); } catch (err) { ps = -1; }
      if (ps === 3) {
        slot.bufUiShown = true;
        slot.bufLong = true;
        updateStatusNote();
        return;
      }
      toast('Tap any key once to turn the sound on', 'warn');
    }, 2600);

    if (source === 'live' && rec.status !== 'idle') recordPress(slot, padIndex);

    refreshGlow(padIndex);
    if (previousPad !== null && previousPad !== padIndex) refreshGlow(previousPad);
    if (source !== 'replay') selectPad(padIndex);
    startHeads();
    if (source === 'live') noteHit();
    return slotIndex;
  }

  /* A voice already in ps=1 (hot or retriggered mid-play) may seek inside its
     RAM buffer without emitting a fresh PLAYING event; detect it safely. */
  function armSoundingPoll(slot, padIndex, time, pSeq, alreadyThere, wasAwake) {
    let freshPark = alreadyThere && now() - (slot.parkedAt || 0) < 400;
    let marks = wasAwake ? [35, 80, 140, 220] : [90, 160, 260];
    marks.forEach(function (ms) {
      setTimeout(function () {
        if (slot.pressSeq !== pSeq || slot.activePad !== padIndex || slot.playing) return;
        let ps = -1;
        try { ps = slot.player.getPlayerState(); } catch (err) { ps = -1; }
        if (ps === 1) {
          if (ms < 60 && wasAwake && !alreadyThere) {
            let ct = -99;
            try { ct = slot.player.getCurrentTime ? slot.player.getCurrentTime() : -99; } catch (err) { ct = -99; }
            if (Math.abs(ct - time) > 2.5) return;
          }
          slot.playing = true;
          onVoiceAwake(slot.index);
        } else if (freshPark && ms === 90 && ps === 2) {
          try { slot.player.playVideo(); } catch (err) { /* ignore */ }
        }
      }, ms);
    });
  }

  /* Handle a voice entering PLAYING: ALWAYS let the finished seek sound first
     (never throw away audio in a 0ms livelock!). If a newer spam tap queued
     while seeking, let this transient ring for 60ms then jump to the queued tap. */
  function onVoiceAwake(index) {
    let slot = slots[index];
    onVoiceSounding(index);
    if (slot.queuedTap && slot.activePad !== null) {
      clearTimeout(slot.queueTimer);
      let pSeq = slot.pressSeq;
      slot.queueTimer = setTimeout(function () {
        slot.queueTimer = null;
        if (slot.pressSeq !== pSeq || !slot.queuedTap || slot.activePad === null) return;
        flushQueuedTap(index);
      }, 60);
    }
  }

  function flushQueuedTap(index) {
    let slot = slots[index];
    let q = slot.queuedTap;
    if (!q) return;
    slot.queuedTap = null;
    let prevPad = slot.activePad;
    closeRecEvent(slot);
    if (DEBUG_MODE) dbgCloseSlot(slot, 'stolen');
    clearSlotTimers(slot);
    slot.activePad = q.pad;
    slot.source = 'live';
    slot.held = q.held;
    slot.releasePending = q.releasePending;
    slot.timedMs = q.timedMs;
    slot.lastUsedAt = now();
    slot.pressedAt = q.pressedAt;
    slot.snapAt = q.snapAt || 0;
    slot.warmHit = false;
    slot.playing = false;
    slot.wasAwake = true;
    slot.pressSeq = (slot.pressSeq || 0) + 1;
    let pSeq = slot.pressSeq;
    slot.dbgStart = 'queued';
    if (DEBUG_MODE) dbgOnPress(slot, q.pad, q.time, false, 'live');
    try {
      slot.player.seekTo(q.time, true);
      slot.player.unMute();
      slot.player.setVolume(100);
      slot.player.playVideo();
    } catch (err) { /* ignore */ }
    if (slot.timedMs) {
      slot.fallbackTimer = setTimeout(function () { stopSlot(index); }, slot.timedMs + 3500);
    }
    armSoundingPoll(slot, q.pad, q.time, pSeq, false, true);
    if (rec.status !== 'idle') recordPress(slot, q.pad);
    refreshGlow(q.pad);
    if (prevPad !== null && prevPad !== q.pad) refreshGlow(prevPad);
  }

  /* The voice actually started making sound. */
  function onVoiceSounding(index) {
    let slot = slots[index];
    slot.playStartedAt = now();
    let elapsedStart = slot.playStartedAt - (slot.pressedAt || slot.playStartedAt);
    if (elapsedStart > 950 && !slowRuntime) {
      slowSeekHits += 1;
      if (slowSeekHits >= 2) slowRuntime = true;
    }
    slot.bufUiShown = false;
    slot.bufLong = false;
    clearTimeout(slot.bufUiTimer);
    slot.bufUiTimer = null;
    if (slot.activePad !== null && padEls[slot.activePad]) padEls[slot.activePad].el.classList.remove('is-buffering');
    updateStatusNote();
    if (DEBUG_MODE) dbgOnSounding(slot);
    if (slot.source === 'live') chokeEarlier(slot);
    if (slot.source === 'replay') learnLatency(slot, now() - slot.pressedAt);
    // The beat records when sound was actually heard, not when the key went down.
    if (slot.recEvent && slot.recEvent.t === null && rec.status === 'rec') {
      // A snapped hit is stored on its beat, so the recording comes out tight.
      slot.recEvent.t = Math.max(0, Math.round((slot.snapAt || now()) - rec.start));
    }
    if (slot.source === 'live' && elapsedStart > 0 && elapsedStart < 1500) {
      liveLatMs = liveLatMs ? liveLatMs * 0.8 + elapsedStart * 0.2 : elapsedStart;
    }
    clearTimeout(slot.stopTimer);
    if (slot.timedMs) {
      slot.stopTimer = setTimeout(function () { stopSlot(index); }, slot.timedMs);
    } else if (slot.releasePending) {
      slot.stopTimer = setTimeout(function () { stopSlot(index); }, CONFIG.MIN_SOUND_MS);
    }
  }

  function release(padIndex) {
    if (activeKind === 'au' || extraOf(padIndex)) { audioRelease(padIndex); return; }
    slots.forEach(function (slot) {
      if (slot.queuedTap && slot.queuedTap.pad === padIndex && slot.queuedTap.held) {
        slot.queuedTap.held = false;
        slot.queuedTap.releasePending = true;
      }
      if (slot.activePad !== padIndex || !slot.held) return;
      slot.held = false;
      // The recorded length is closed in stopSlot, when the sound really ends.
      if (slot.playing) {
        let elapsed = now() - slot.playStartedAt;
        if (elapsed >= CONFIG.MIN_SOUND_MS) stopSlot(slot.index);
        else {
          clearTimeout(slot.stopTimer);
          slot.stopTimer = setTimeout(function () { stopSlot(slot.index); }, CONFIG.MIN_SOUND_MS - elapsed);
        }
      } else {
        // Released before the seek finished: let a short blip through so a
        // quick tap is still audible, then stop.
        slot.releasePending = true;
        clearTimeout(slot.fallbackTimer);
        slot.fallbackTimer = setTimeout(function () { stopSlot(slot.index); }, 4000);
      }
    });
  }

  function clearSlotTimers(slot) {
    clearTimeout(slot.stopTimer);
    clearTimeout(slot.fallbackTimer);
    clearTimeout(slot.blockTimer);
    clearTimeout(slot.bufUiTimer);
    clearTimeout(slot.queueTimer);
    slot.stopTimer = slot.fallbackTimer = slot.blockTimer = slot.bufUiTimer = slot.queueTimer = null;
    slot.bufUiShown = false;
    slot.bufLong = false;
  }

  function stopSlot(index, choked) {
    let slot = slots[index];
    clearSlotTimers(slot);
    closeRecEvent(slot);
    if (DEBUG_MODE) dbgCloseSlot(slot, choked ? 'stolen' : 'stalled');
    let padIndex = slot.activePad;
    let didSound = slot.playing;
    let wasLive = slot.source === 'live';
    slot.activePad = null;
    slot.source = null;
    slot.held = false;
    slot.releasePending = false;
    slot.timedMs = null;
    slot.playing = false;
    slot.wasAwake = false;
    slot.queuedTap = null;
    // Keep recently-used hidden voices (and V0 briefly on Android) playing MUTED
    // so rapid taps skip the ~280ms paused play-start tax (~20ms seek + unmute).
    let allowHot = HOT_IDLE && (index > 0 || IS_TOUCH);
    if (allowHot && didSound && wasLive && padIndex !== null && activeKind === 'yt' && !replay.on) {
      try { slot.player.mute(); } catch (err) { /* ignore */ }
      slot.hot = true;
      slot.hotSince = now();
      slot.stalledAt = 0;
      slot.parkedClean = false;
      slot.parkedPad = null;
      clearTimeout(slot.hotTimer);
      let hotMs = index === 0 ? CONFIG.HOT_V0_MS : CONFIG.HOT_IDLE_MS;
      slot.hotTimer = setTimeout(function () { coolSlot(index, padIndex); }, hotMs);
      if (padEls[padIndex]) padEls[padIndex].el.classList.remove('is-buffering');
      refreshGlow(padIndex);
      updateStatusNote();
      return;
    }
    try { slot.player.pauseVideo(); } catch (err) { /* ignore */ }
    if (padIndex !== null) {
      if (padEls[padIndex]) padEls[padIndex].el.classList.remove('is-buffering');
      refreshGlow(padIndex);
      if (didSound) {
        slot.stalledAt = 0;
        // Re-park at the pad's start so the next hit of this key is instant.
        parkSlot(index, state.times[padIndex], padIndex);
      } else if (!choked) {
        // Genuine stall (never sounded and wasn't intentionally choked).
        slot.stalledAt = now();
        slot.parkedClean = false;
      } else {
        slot.parkedClean = false;
      }
    }
    updateStatusNote();
  }

  function clearHot(slot) {
    if (!slot) return;
    clearTimeout(slot.hotTimer);
    slot.hotTimer = null;
    slot.hot = false;
  }

  // A hot voice sat unused: pause it, park it on its last key, then unmute once paused.
  function coolSlot(index, padIndex) {
    let slot = slots[index];
    if (!slot || !slot.hot || slot.activePad !== null) return;
    clearHot(slot);
    try {
      slot.player.pauseVideo();
      if (padIndex !== null && padIndex !== undefined && state.duration) parkSlot(index, state.times[padIndex], padIndex);
    } catch (err) { /* ignore */ }
    setTimeout(function () {
      if (slot.activePad !== null || slot.hot || slot.warmingJob || slot.awaitingUnlock) return;
      try {
        if (!(loadMuted && index === 0)) slot.player.unMute();
        slot.player.setVolume(100);
      } catch (err) { /* ignore */ }
    }, 180);
  }

  function coolAllSlots() {
    slots.forEach(function (s) {
      if (!s.hot) return;
      clearHot(s);
      try { s.player.pauseVideo(); s.player.unMute(); s.player.setVolume(100); } catch (err) { /* ignore */ }
    });
  }

  function stopAll(quiet) {
    stopReplay(true);
    audioStopAll();
    Object.keys(snapPending).forEach(function (k) { clearTimeout(snapPending[k].timer); delete snapPending[k]; });
    stopWarmCycle();
    Object.keys(downKeys).forEach(function (k) { delete downKeys[k]; setDown(Number(k), false); });
    slots.forEach(function (slot) {
      if (slot.activePad !== null) stopSlot(slot.index);
    });
    coolAllSlots();
    for (let i = 0; i < 36; i++) refreshGlow(i);
    if (started && state.duration) armWarmTimer();
    if (!quiet) toast('Stopped');
  }

  function noteHit() {
    hitCount += 1;
    if (hitCount === 6 && dom.hint) {
      dom.hint.classList.add('is-done');
      try { localStorage.setItem(CONFIG.HINT_KEY, '1'); } catch (err) { /* ignore */ }
    }
  }

  /* ---------------------------------------------------------------------
     SAMPLE ANYTHING (audio mode, kind 'au')
     Record with the mic or open any audio file. The sound is decoded into
     memory and played with Web Audio, so a key starts the moment it's hit,
     on phones too (no video players, no network). A background worker finds
     the punchiest, most distinct moments and deals them onto the keys;
     Shuffle deals a fresh set from the same pool in a new flavour.
     Ids: au:L…  = a sound that lives on this device (IndexedDB)
          au:<hex> = a sound uploaded for a share link (/api/clip/<hex>)
  --------------------------------------------------------------------- */
  const AU_MAX_REC_S = 30;
  const AU_MAX_FILE_MB = 80;
  const AU_MAX_FILE_S = 10 * 60;
  const AU_SHARE_SR = 22050;
  const AU_KIT_GAP = 0.12;
  const AU_SHARE_WHOLE_S = 40;   // sounds up to 40 s are shared whole (<= ~1.8 MB)
  const AU_FLAVOURS = ['mix', 'hits', 'phrases'];
  const AU_FLAVOUR_TOAST = {
    mix: 'Fresh chops · a bit of everything',
    hits: 'Fresh chops · drum hits',
    phrases: 'Fresh chops · phrases on the one'
  };
  const au = {
    ctx: null,
    out: null,
    buffer: null,       // decoded AudioBuffer of the current sound
    blob: null,         // original bytes (recording or file), kept for saving
    mime: '',
    origin: 'rec',      // 'rec' | 'file' | 'shared'
    kit: false,         // a shared kit: each key is a short slice, capped
    caps: null,         // pad index -> max seconds (kits only)
    analysis: null,     // { cands, bpm, peaks, dur }
    voices: [],         // sounding / scheduled sources
    used: [],           // candidate times already dealt (Shuffle avoids repeats)
    shuffleN: 0,
    loadTok: 0,
    waveImg: null,      // pre-rendered waveform for the screen
    mic: null           // the recording in progress
  };

  /* Extra sounds: up to two of your own sounds layered onto some keys, on top
     of the main source. state.times keeps the MAIN time for every key, so
     removing an extra gives its keys straight back to the main source. An
     extra key's own start time lives in extra.times[i]. */
  const extras = [];   // { id, title, buffer, analysis, origin, blob, mime, color, times: Array(36), used: [] }
  const EXTRA_MAX = 2;
  const EXTRA_COLORS = ['var(--pop-cyan)', 'var(--pop-green)'];
  function extraOf(i) { return extras[state.padSrc[i] - 1] || null; }
  // Which sound the key map shows: 0 = main, k = extras[k-1]. Follows the selected key.
  let tlSrc = 0;
  function srcExtra() { return tlSrc ? extras[tlSrc - 1] || null : null; }
  function srcDuration() { let ex = srcExtra(); return ex ? ex.buffer.duration : state.duration; }
  // A key's start time in its own sound (extra keys live in extra.times).
  function keyTime(i) { let ex = extraOf(i); return ex ? ex.times[i] : state.times[i]; }

  function isLocalAu(id) { return /^au:L/.test(String(id || '')); }
  // Placeholder id while a file shared from the phone's share sheet is read in.
  const AU_SHARED_ID = 'au:LsharedFile1';
  // The built-in starter kit: rendered on the device (mods/starter.js), never
  // uploaded. It looks like a shared-sound id so share links and saved beats
  // carry it as a plain reference; loadAudioById() renders it instead of fetching.
  const STARTER_ID = 'au:5a3e7e000001';

  /* Lazy modules: loaded with import() the first time a feature needs them.
     The build swaps these '/mods/<name>.js' strings for hashed /v/ files. */
  const MODS = { groove: '/mods/groove.js', starter: '/mods/starter.js', layers: '/mods/layers.js', midi: '/mods/midi.js', story: '/mods/story.js', daily: '/mods/daily.js' };
  const modCache = {};
  function loadMod(name) {
    if (!modCache[name]) {
      modCache[name] = import(MODS[name]).catch(function (err) { delete modCache[name]; throw err; });
    }
    return modCache[name];
  }

  // iPhone: play even with the silent switch on (iOS 17+), and switch to a
  // recording session only while the mic is open.
  function setAudioSession(type) {
    try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch (err) { /* ignore */ }
  }

  function audioCtx() {
    if (!au.ctx) {
      setAudioSession('playback');
      if (metro.ctx) au.ctx = metro.ctx;
      else {
        let AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try { au.ctx = new AC({ latencyHint: 'interactive' }); } catch (err) { au.ctx = new AC(); }
        metro.ctx = au.ctx;
      }
    }
    if (!au.out) {
      // A gentle limiter so overlapping keys never clip harshly.
      let comp = au.ctx.createDynamicsCompressor();
      comp.threshold.value = -4;
      comp.knee.value = 4;
      comp.ratio.value = 10;
      comp.attack.value = 0.002;
      comp.release.value = 0.1;
      let master = au.ctx.createGain();
      master.gain.value = 0.92;
      master.connect(comp);
      comp.connect(au.ctx.destination);
      au.out = master;
      au.comp = comp;          // Story Mode's video recording taps the mix here (keys + drums, no metronome)
    }
    if (au.ctx.state === 'suspended') { try { au.ctx.resume(); } catch (err) { /* ignore */ } }
    return au.ctx;
  }

  /* ---------- playback ---------- */

  // Some phones (often with Bluetooth headphones) add a big delay after the
  // browser hands over the sound. We can't remove it, but we can say so once.
  function checkOutputDelay() {
    let ctx = au.ctx;
    if (!ctx || au.delayNoted || ctx.state !== 'running') return;
    let ms = Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000);
    if (!ctx.outputLatency) return;
    au.delayNoted = true;
    if (ms >= 140) toast('Your audio output adds about ' + ms + ' ms. Bluetooth headphones do this — the phone speaker or wired headphones are faster.', 'warn', 7000);
  }

  function audioPress(padIndex, opts) {
    let ctx = audioCtx();
    let ex = extraOf(padIndex);            // an extra key plays its own sound from its own time
    let buffer = ex ? ex.buffer : au.buffer;
    if (!ctx || !buffer) return -1;
    if (!au.delayNoted && (opts.source || 'live') === 'live') setTimeout(checkOutputDelay, 400);
    let source = opts.source || 'live';
    let dur = buffer.duration;
    let offset = clamp((ex ? ex.times[padIndex] : state.times[padIndex]) || 0, 0, Math.max(0, dur - 0.02));
    let when = opts.atCtx && opts.atCtx > ctx.currentTime ? opts.atCtx : ctx.currentTime;
    // Same key again cuts its last sound; a new live hit cuts earlier live
    // sounds whose key is already up (no pile-ups, same rule as songs).
    au.voices.slice().forEach(function (v) {
      if (v.done) return;
      if (v.pad === padIndex && v.startAt <= when) audioStopVoice(v, when, true);
      else if (source === 'live' && v.source === 'live' && !v.held && v.startAt <= when) audioStopVoice(v, when, true);
    });
    let src = ctx.createBufferSource();
    src.buffer = buffer;
    let g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(1, when + 0.0025);
    src.connect(g);
    g.connect(au.out);
    src.start(when, offset);
    let v = { pad: padIndex, src: src, gain: g, startAt: when, offset: offset, held: !!opts.held,
      source: source, recEvent: null, stopAt: 0, done: false, glowTimer: null, endTimer: null };
    au.voices.push(v);
    if (loop.on && loop.overdub && source === 'live') loopCapture(v, when);
    src.onended = function () { audioDropVoice(v); };
    let timedMs = opts.dur ? Math.max(source === 'replay' ? 30 : CONFIG.MIN_SOUND_MS, opts.dur)
      : (opts.held ? null : Math.round((state.length || 0.5) * 1000));
    let caps = ex ? ex.caps : au.caps;
    let cap = caps && caps[padIndex];
    if (timedMs) audioStopVoice(v, when + timedMs / 1000, false);
    if (cap) audioStopVoice(v, when + cap, false);
    if (source === 'live' && rec.status !== 'idle') {
      recordPress(v, padIndex);
      if (v.recEvent && rec.status === 'rec') {
        let heardAt = opts.snapAt || (now() + (when - ctx.currentTime) * 1000);
        v.recEvent.t = Math.max(0, Math.round(heardAt - rec.start));
      }
    }
    let delayMs = Math.max(0, (when - ctx.currentTime) * 1000);
    if (DEBUG_MODE && source === 'live') {
      // Time to sound = scheduling delay + this device's own audio output delay.
      let outMs = ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000;
      let est = Math.round((opts.atCtx ? 0 : delayMs) + outMs);
      dbgLog.push({ id: ++dbgSeq, key: keyLabel(padIndex), pad: padIndex, targetSec: round(offset, 1), voice: 'A',
        mode: 'mem', start: 'memory', source: source, pressedAt: now(), delayMs: est, estAudioMs: est,
        bufferingMs: 0, buffered: false, ad: false, status: 'ok', snapAt: opts.snapAt || 0 });
      if (dbgLog.length > 200) dbgLog.shift();
      dbgScheduleRender();
    }
    if (delayMs > 8) v.glowTimer = setTimeout(function () { refreshGlow(padIndex); startHeads(); }, delayMs);
    else refreshGlow(padIndex);
    if (source === 'live') { padWarm[padIndex].hits += 1; lastHitPad = padIndex; lastPadHitAt = Date.now(); }
    if (source !== 'replay') selectPad(padIndex);
    startHeads();
    if (source === 'live') noteHit();
    return 0;
  }

  function audioStopVoice(v, at, quick) {
    let ctx = au.ctx;
    if (!ctx || v.done) return;
    at = Math.max(at || 0, ctx.currentTime);
    if (v.stopAt && v.stopAt <= at) return;          // already stopping sooner
    v.stopAt = at;
    let fade = quick ? 0.006 : 0.014;
    let p = v.gain.gain;
    try {
      if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(at); else p.cancelScheduledValues(at);
      p.setTargetAtTime(0, at, fade / 3);
      v.src.stop(at + fade * 2.5);
    } catch (err) { /* ignore */ }
    clearTimeout(v.endTimer);
    v.endTimer = setTimeout(function () {
      if (v.done) return;
      closeRecEvent(v);
      audioDropVoice(v);
    }, Math.max(0, (at - ctx.currentTime) * 1000));
  }

  function audioDropVoice(v) {
    if (v.done) return;
    v.done = true;
    clearTimeout(v.glowTimer);
    clearTimeout(v.endTimer);
    if (v.loopEv) loopCommit(v);
    closeRecEvent(v);
    try { v.src.disconnect(); v.gain.disconnect(); } catch (err) { /* ignore */ }
    let k = au.voices.indexOf(v);
    if (k !== -1) au.voices.splice(k, 1);
    refreshGlow(v.pad);
  }

  function audioRelease(padIndex) {
    let ctx = au.ctx;
    if (!ctx) return;
    au.voices.forEach(function (v) {
      if (v.done || v.pad !== padIndex || !v.held) return;
      v.held = false;
      audioStopVoice(v, Math.max(ctx.currentTime, v.startAt + CONFIG.MIN_SOUND_MS / 1000), false);
    });
  }

  function audioStopAll() {
    au.voices.slice().forEach(function (v) {
      try { v.src.stop(); } catch (err) { /* ignore */ }
      audioDropVoice(v);
    });
  }

  function audioIsOn(padIndex) {
    if (!au.ctx) return false;
    let t = au.ctx.currentTime + 0.004;
    return au.voices.some(function (v) { return !v.done && v.pad === padIndex && v.startAt <= t; });
  }

  // Replay is sample-accurate here: every hit is scheduled on the audio clock.
  function audioPlayTake() {
    let ctx = audioCtx();
    if (!ctx || !au.buffer || !state.take) return;
    if (rec.status !== 'idle') finishRecording();
    if (metro.on) stopMetro();
    stopAll(true);
    replay.on = true;
    replay.events = heardEvents(state.take).slice().sort(function (a, b) { return a.t - b.t; });
    let lead = 0.06;
    let base = ctx.currentTime + lead;
    replay.start = now() + lead * 1000;   // the Layers playhead follows this
    replay.ctx0 = base;
    renderRec();
    drumsForReplay(state.take, base);
    replay.events.forEach(function (e) {
      audioPress(e.i, { source: 'replay', dur: e.d, atCtx: base + e.t / 1000 });
      flashDown(e.i, e.d, lead * 1000 + e.t);
    });
    replay.timer = setTimeout(function () {
      if (!replay.on) return;
      stopReplay(true);
    }, lead * 1000 + (state.take.ms || 0) + 250);
  }

  /* ---------- heads + waveform ---------- */

  function audioHeads() {
    let ctx = au.ctx;
    let live = ctx ? au.voices.filter(function (v) { return !v.done && v.startAt <= ctx.currentTime; }).slice(-headEls.length) : [];
    headEls.forEach(function (head, k) {
      let v = live[k];
      if (!v || !state.duration) { head.classList.remove('is-on'); return; }
      let t = v.offset + Math.max(0, ctx.currentTime - v.startAt);
      head.style.setProperty('--c', padColor(v.pad));
      head.style.left = clamp(t / state.duration * 100, 0, 100) + '%';
      head.classList.add('is-on');
    });
    drawWave(live);
    return au.voices.some(function (v) { return !v.done; });
  }

  function wavePeaks(buffer, count) {
    let out = new Float32Array(count);
    let chans = [];
    for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) chans.push(buffer.getChannelData(c));
    let len = chans[0].length;
    let step = len / count;
    for (let i = 0; i < count; i++) {
      let a = Math.floor(i * step);
      let b = Math.min(len, Math.floor((i + 1) * step));
      let stride = Math.max(1, Math.floor((b - a) / 160));
      let m = 0;
      for (let c = 0; c < chans.length; c++) {
        let d = chans[c];
        for (let s = a; s < b; s += stride) { let x = d[s] < 0 ? -d[s] : d[s]; if (x > m) m = x; }
      }
      out[i] = m;
    }
    let top = 0;
    for (let i = 0; i < count; i++) if (out[i] > top) top = out[i];
    if (top > 0) for (let i = 0; i < count; i++) out[i] = Math.pow(out[i] / top, 0.8);
    return out;
  }

  // The waveform is rendered once per sound (and on resize); each frame only
  // copies it and draws the moving playheads.
  function renderWaveImage() {
    let cv = dom.auWave;
    if (!cv || !au.analysis) return;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let w = Math.max(1, Math.round(cv.clientWidth * dpr));
    let h = Math.max(1, Math.round(cv.clientHeight * dpr));
    cv.width = w;
    cv.height = h;
    let img = document.createElement('canvas');
    img.width = w;
    img.height = h;
    let g = img.getContext('2d');
    let peaks = au.analysis.peaks;
    let bars = Math.max(24, Math.floor(w / (3 * dpr)));
    let bw = w / bars;
    let css = getComputedStyle(document.documentElement);
    let ink = css.getPropertyValue('--ink-3').trim() || '#86847E';
    let waveH = h * 0.8;
    let mid = waveH / 2;
    g.fillStyle = ink;
    g.globalAlpha = 0.75;
    for (let i = 0; i < bars; i++) {
      let p = peaks[Math.min(peaks.length - 1, Math.floor(i / bars * peaks.length))];
      let bh = Math.max(2 * dpr, p * waveH * 0.94);
      g.fillRect(i * bw + bw * 0.18, mid - bh / 2, Math.max(1, bw * 0.64), bh);
    }
    g.globalAlpha = 1;
    // Each key's moment: a small tick in its pop colour along the bottom
    // (not on the starter kit, where the slim bar sits over that edge).
    let tickH = Math.max(6 * dpr, h * 0.09);
    if (!starterMode) activeList().forEach(function (i) {
      let x = Math.round(state.times[i] / state.duration * w);
      g.fillStyle = padColor(i);
      g.fillRect(x, h - tickH, Math.max(2, 2 * dpr), tickH);
    });
    au.waveImg = img;
    drawWave([]);
    drawTlWave();
  }

  // The key map's faint waveform, behind its marks: the sound that map is showing.
  function drawTlWave() {
    let tw = dom.tlWave;
    let an = srcExtra() ? srcExtra().analysis : (activeKind === 'au' ? au.analysis : null);
    if (!tw || !an) return;
    let tdpr = Math.min(2, window.devicePixelRatio || 1);
    tw.width = Math.max(1, Math.round(tw.clientWidth * tdpr));
    tw.height = Math.max(1, Math.round(tw.clientHeight * tdpr));
    let tg = tw.getContext('2d');
    tg.clearRect(0, 0, tw.width, tw.height);
    tg.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--ink-3').trim() || '#86847E';
    let peaks = an.peaks;
    let tb = Math.max(24, Math.floor(tw.width / (3 * tdpr)));
    let tbw = tw.width / tb;
    for (let i = 0; i < tb; i++) {
      let p = peaks[Math.min(peaks.length - 1, Math.floor(i / tb * peaks.length))];
      let bh = Math.max(1, p * tw.height * 0.9);
      tg.fillRect(i * tbw + tbw * 0.2, (tw.height - bh) / 2, Math.max(1, tbw * 0.6), bh);
    }
  }

  function drawWave(live) {
    let cv = dom.auWave;
    if (!cv || !au.waveImg || activeKind !== 'au' || au.mic) return;
    let g = cv.getContext('2d');
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(au.waveImg, 0, 0);
    if (!live || !live.length || !au.ctx) return;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    live.forEach(function (v) {
      let t = v.offset + Math.max(0, au.ctx.currentTime - v.startAt);
      let x = t / state.duration * cv.width;
      let x0 = v.offset / state.duration * cv.width;
      g.fillStyle = padColor(v.pad);
      g.globalAlpha = 0.22;
      g.fillRect(x0, 0, Math.max(2, x - x0), cv.height);
      g.globalAlpha = 1;
      g.fillRect(Math.round(x) - dpr, 0, 2 * dpr, cv.height);
    });
  }

  /* ---------- analysis (runs in a worker) ---------- */

  // Self-contained so it can run inside a Worker (or inline as a fallback).
  function auAnalyzeCore(pcm, sr) {
    // 1. Mono ~22 kHz copy.
    let factor = Math.max(1, Math.round(sr / 22050));
    let n = Math.floor(pcm.length / factor);
    let x = new Float32Array(n);
    for (let i = 0, k = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < factor; j++) s += pcm[k++];
      x[i] = s / factor;
    }
    let fs = sr / factor;
    let N = 1024;
    let hop = 512;
    let hopS = hop / fs;
    let frames = Math.max(0, Math.floor((n - N) / hop) + 1);
    // FFT tables.
    let win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    let rev = new Uint16Array(N);
    for (let i = 0, bits = Math.log2(N); i < N; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r;
    }
    let cosT = new Float32Array(N / 2);
    let sinT = new Float32Array(N / 2);
    for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos(2 * Math.PI * i / N); sinT[i] = -Math.sin(2 * Math.PI * i / N); }
    let re = new Float32Array(N);
    let im = new Float32Array(N);
    let half = N / 2;
    let prev = new Float32Array(half);
    let flux = new Float32Array(frames);
    let rms = new Float32Array(frames);
    let lowE = new Float32Array(frames);
    let midE = new Float32Array(frames);
    let highE = new Float32Array(frames);
    let cent = new Float32Array(frames);
    let binHz = fs / N;
    let lowBin = Math.max(1, Math.round(160 / binHz));
    let highBin = Math.round(3000 / binHz);
    for (let f = 0; f < frames; f++) {
      let o = f * hop;
      let e = 0;
      for (let i = 0; i < N; i++) {
        let s = x[o + i];
        e += s * s;
        re[rev[i]] = s * win[i];
        im[rev[i]] = 0;
      }
      rms[f] = Math.sqrt(e / N);
      for (let size = 2; size <= N; size <<= 1) {
        let hs = size >> 1;
        let step = N / size;
        for (let st = 0; st < N; st += size) {
          for (let j = 0, t = 0; j < hs; j++, t += step) {
            let a = st + j;
            let b = a + hs;
            let tr = re[b] * cosT[t] - im[b] * sinT[t];
            let ti = re[b] * sinT[t] + im[b] * cosT[t];
            re[b] = re[a] - tr; im[b] = im[a] - ti;
            re[a] += tr; im[a] += ti;
          }
        }
      }
      let fl = 0, lo = 0, mi = 0, hi = 0, cw = 0, ct = 0;
      for (let k = 1; k < half; k++) {
        let p = re[k] * re[k] + im[k] * im[k];
        let m = Math.log(1 + 60 * Math.sqrt(p));
        let d = m - prev[k];
        if (d > 0) fl += d;
        prev[k] = m;
        if (k < lowBin) lo += p; else if (k < highBin) mi += p; else hi += p;
        cw += k * p; ct += p;
      }
      flux[f] = fl;
      lowE[f] = lo; midE[f] = mi; highE[f] = hi;
      cent[f] = ct > 0 ? (cw / ct) * binHz : 0;
    }
    // 2. Onset envelope: flux above its local average.
    let env = new Float32Array(frames);
    let w = Math.max(3, Math.round(0.4 / hopS));
    let acc = 0;
    for (let f = 0; f < frames; f++) {
      acc += flux[f];
      if (f - 2 * w >= 0) acc -= flux[f - 2 * w];
      let mean = acc / Math.min(f + 1, 2 * w);
      let c = f - w;
      if (c >= 0) env[c] = Math.max(0, flux[c] - mean);
    }
    let envMax = 0;
    for (let f = 0; f < frames; f++) if (env[f] > envMax) envMax = env[f];
    let rmsSorted = Array.prototype.slice.call(rms).sort(function (a, b) { return a - b; });
    let p90 = rmsSorted[Math.floor(rmsSorted.length * 0.9)] || 1e-6;
    // 3. Tempo from the onset envelope's autocorrelation (70-180 BPM).
    let bpm = 0;
    if (frames > 64) {
      let bestLag = 0, best = 0;
      let minLag = Math.round(60 / 180 / hopS), maxLag = Math.round(60 / 70 / hopS);
      for (let lag = minLag; lag <= maxLag; lag++) {
        let s = 0;
        for (let f = 0; f + lag < frames; f++) s += env[f] * env[f + lag];
        let b = 60 / (lag * hopS);
        s *= Math.exp(-0.5 * Math.pow(Math.log2(b / 115) / 0.9, 2));
        if (s > best) { best = s; bestLag = lag; }
      }
      if (bestLag) {
        // Parabolic peak refinement between whole-frame lags (sharper tempo).
        let ac = function (lag) { let q = 0; for (let f = 0; f + lag < frames; f++) q += env[f] * env[f + lag]; return q; };
        let y0 = ac(bestLag - 1), y1 = ac(bestLag), y2 = ac(bestLag + 1);
        let den = y0 - 2 * y1 + y2;
        let shift = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0;
        bpm = Math.round(60 / ((bestLag + shift) * hopS));
      }
    }
    // Beat grid (phase) and which beat of four is the downbeat (most kick).
    let grid = null;
    if (bpm) {
      let P = 60 / bpm / hopS;
      let bestPh = 0, bestSum = -1;
      for (let ph = 0; ph < P; ph += 0.5) {
        let sum = 0;
        for (let q = ph; q < frames; q += P) sum += env[Math.round(q)] || 0;
        if (sum > bestSum) { bestSum = sum; bestPh = ph; }
      }
      let lowAcc = [0, 0, 0, 0];
      let bi = 0;
      for (let q = bestPh; q < frames; q += P, bi++) {
        let fr = Math.round(q);
        // Beat 1 usually brings the bass / chord change with the kick;
        // snares (noisy, bright) sit on 2 and 4.
        let fr2 = Math.min(frames - 1, fr + Math.round(0.3 / hopS));
        // Rise of the low + middle bands only (kick, bass, chords); bright
        // snare noise is ignored. Extra credit if it keeps ringing.
        let lmNow = Math.sqrt(lowE[fr] + midE[fr]);
        let lmBefore = Math.sqrt(lowE[Math.max(0, fr - 2)] + midE[Math.max(0, fr - 2)]);
        let rise = Math.max(0, lmNow - lmBefore);
        let ring = Math.min(1, Math.sqrt(lowE[fr2] + midE[fr2]) / (lmNow + 1e-9));
        lowAcc[bi % 4] += rise * (1 + 2 * ring);
      }
      grid = { t0: bestPh * hopS, period: 60 / bpm, down: lowAcc.indexOf(Math.max.apply(null, lowAcc)) };
    }
    // Section loudness (3 s average) so hits in quieter, more exposed parts
    // (where a single sound is clean) get a little credit.
    let secW = Math.max(4, Math.round(1.5 / hopS));
    let secRms = new Float32Array(frames);
    let accR = 0;
    for (let q = 0; q < frames + secW; q++) {
      if (q < frames) accR += rms[q];
      if (q - 2 * secW >= 0 && q - 2 * secW < frames) accR -= rms[q - 2 * secW];
      let c2 = q - secW;
      if (c2 >= 0 && c2 < frames) secRms[c2] = accR / Math.min(2 * secW, q + 1);
    }
    let medR = rmsSorted[Math.floor(rmsSorted.length * 0.5)] || 1e-6;
    // 4. Peak-pick onsets and describe each one.
    let cands = [];
    let near = Math.max(1, Math.round(0.06 / hopS));
    let lw = Math.max(4, Math.round(0.75 / hopS));
    let after = Math.max(2, Math.round(0.25 / hopS));
    let tail = Math.max(after + 2, Math.round(0.6 / hopS));
    for (let f = 1; f < frames - 1; f++) {
      let v = env[f];
      if (v <= 0 || v < envMax * 0.04) continue;
      let isPeak = true;
      for (let j = Math.max(0, f - near); j <= Math.min(frames - 1, f + near); j++) {
        if (env[j] > v) { isPeak = false; break; }
      }
      if (!isPeak) continue;
      let s = 0, cnt = 0;
      for (let j = Math.max(0, f - lw); j <= Math.min(frames - 1, f + lw); j++) { s += env[j]; cnt++; }
      if (v < (s / cnt) * 1.35) continue;
      // Exact start: the 2 ms block where the energy jumps the most compared
      // with just before it. Works for ringing/melodic sounds too, where the
      // previous note never goes quiet.
      let blk = Math.max(16, Math.round(fs * 0.002));
      let start = Math.max(0, (f - 1) * hop - blk * 4);
      let stop = Math.min(n - blk, (f + 1) * hop + N / 2);
      let es = [];
      let eMax = 0;
      for (let p = start; p < stop; p += blk) {
        let e2 = 1e-10;
        for (let q = p; q < p + blk; q++) e2 += x[q] * x[q];
        es.push(e2);
        if (e2 > eMax) eMax = e2;
      }
      let bestJ = 0, bestRise = -Infinity;
      for (let j = 3; j < es.length; j++) {
        if (es[j] < eMax * 0.05) continue;
        let base = Math.min(es[j - 1], es[j - 2], es[j - 3]);
        let rise = Math.log(es[j] / base);
        if (rise > bestRise) { bestRise = rise; bestJ = j; }
      }
      let at = start + bestJ * blk;
      let t = Math.max(0, at / fs - 0.003);
      let l1 = 0, l2 = 0, lo = 0, mi = 0, hi = 0, cc = 0, k1 = 0, k2 = 0;
      for (let j = f; j < Math.min(frames, f + tail); j++) {
        if (j < f + after) { l1 += rms[j]; k1++; lo += lowE[j]; mi += midE[j]; hi += highE[j]; cc += cent[j]; }
        else { l2 += rms[j]; k2++; }
      }
      l1 = k1 ? l1 / k1 : 0;
      l2 = k2 ? l2 / k2 : 0;
      let tot = lo + mi + hi || 1;
      let loud = Math.min(1.5, l1 / p90);
      let sus = l1 > 0 ? Math.min(1.2, l2 / l1) : 0;
      let strength = envMax > 0 ? v / envMax : 0;
      let score = 0.45 * Math.sqrt(strength) + 0.4 * Math.min(1, loud) + 0.15 * Math.min(1, sus);
      if (loud < 0.12) score *= 0.25;                    // near-silence makes a bad key
      // On the beat? On the downbeat (beat 1 of the bar)?
      let onBeat = 0;
      if (grid) {
        let pos = (t - grid.t0) / grid.period;
        let idx = Math.round(pos);
        if (Math.abs(pos - idx) * grid.period < 0.045) onBeat = (((idx - grid.down) % 4) + 4) % 4 === 0 ? 2 : 1;
      }
      let exposed = Math.max(0, Math.min(1, 1.2 - secRms[f] / medR));
      cands.push({
        t: Math.round(t * 1000) / 1000,
        s: Math.round(score * 1000) / 1000,
        b: onBeat,
        x: Math.round(exposed * 100) / 100,
        f: [lo / tot, mi / tot, hi / tot, Math.min(1, (cc / Math.max(1, k1)) / 5000), Math.min(1, sus), Math.min(1, loud)]
      });
    }
    return { cands: cands, bpm: bpm, grid: grid, dur: n / fs };
  }

  let auWorkerUrl = null;
  // Mono, roughly 22 kHz copy for analysis (half the memory of a full copy).
  function auMonoForAnalysis(buffer) {
    let factor = Math.max(1, Math.round(buffer.sampleRate / 22050));
    let len = Math.floor(buffer.length / factor);
    let mono = new Float32Array(len);
    let chs = buffer.numberOfChannels;
    let scale = 1 / (chs * factor);
    for (let c = 0; c < chs; c++) {
      let d = buffer.getChannelData(c);
      for (let i = 0, k = 0; i < len; i++) {
        let s2 = 0;
        for (let j = 0; j < factor; j++) s2 += d[k++];
        mono[i] += s2 * scale;
      }
    }
    return { pcm: mono, sr: buffer.sampleRate / factor };
  }

  function auAnalyze(buffer) {
    // Mono mix on the main thread (fast), the heavy part in a worker.
    let m = auMonoForAnalysis(buffer);
    let finish = function (res) {
      res.peaks = wavePeaks(buffer, 1600);
      res.dur = buffer.duration;
      return res;
    };
    return new Promise(function (resolve) {
      let done = false;
      let inline = function () {
        if (done) return;
        done = true;
        let m2 = m.pcm.byteLength ? m : auMonoForAnalysis(buffer);   // rebuilt if it was handed to the worker
        resolve(finish(auAnalyzeCore(m2.pcm, m2.sr)));
      };
      try {
        if (!auWorkerUrl) {
          let code = 'var core = ' + auAnalyzeCore.toString() + ';\n' +
            'onmessage = function (e) { postMessage(core(e.data.pcm, e.data.sr)); };';
          auWorkerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        }
        let wk = new Worker(auWorkerUrl);
        let timer = setTimeout(function () { try { wk.terminate(); } catch (err) { /* ignore */ } inline(); }, 20000);
        wk.onmessage = function (e) {
          clearTimeout(timer);
          wk.terminate();
          if (done) return;
          done = true;
          resolve(finish(e.data));
        };
        wk.onerror = function () { clearTimeout(timer); try { wk.terminate(); } catch (err) { /* ignore */ } inline(); };
        wk.postMessage({ pcm: m.pcm, sr: m.sr }, [m.pcm.buffer]);
      } catch (err) { inline(); }
    });
  }

  /* ---------- dealing moments onto keys ---------- */

  function auFlavourBias(c, flavour) {
    let f = c.f;
    let b = c.b || 0;
    let x = c.x || 0;
    if (flavour === 'hits') return 0.3 * (1 - f[4]) + 0.14 * (f[0] + f[2]) + 0.12 * x + (b ? 0.05 : 0);
    if (flavour === 'phrases') return 0.26 * f[4] + 0.12 * f[1] + (b === 2 ? 0.22 : b === 1 ? 0.08 : 0);
    return (b === 2 ? 0.08 : b === 1 ? 0.04 : 0) + 0.05 * x;
  }

  function featDist(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) { let d = a[i] - b[i]; s += d * d; }
    return Math.sqrt(s);
  }

  // Picks n moments: strong, different from each other, and spread out
  // across the sound (airy), with a little randomness when shuffling.
  // src: { analysis, duration, used } of the sound being picked (an extra sound); default is the main sound.
  function auPick(n, taken, flavour, heat, relaxed, src) {
    let S = src || { analysis: au.analysis, duration: state.duration, used: au.used };
    let dur = S.duration || (S.analysis && S.analysis.dur) || 1;
    let cands = (S.analysis && S.analysis.cands) || [];
    let gapMin = clamp(dur / (n * 3.2), 0.09, 0.9) * (relaxed ? 0.4 : 1);
    let spread = dur / Math.max(1, n);
    let usedT = S.used;
    let picks = [];
    let pickedF = [];
    let all = taken.slice();
    let noise = cands.map(function () { return (Math.random() - 0.5) * heat; });
    for (let k = 0; k < n; k++) {
      let best = -1, bestV = -Infinity;
      for (let i = 0; i < cands.length; i++) {
        let c = cands[i];
        if (c.f[5] < 0.08) continue;                 // near-silence never makes a key
        let tooClose = false;
        let nearT = Infinity;
        for (let j = 0; j < all.length; j++) {
          let d = Math.abs(all[j] - c.t);
          if (d < gapMin) { tooClose = true; break; }
          if (d < nearT) nearT = d;
        }
        if (tooClose) continue;
        let div = 1;
        for (let j = 0; j < pickedF.length; j++) div = Math.min(div, featDist(c.f, pickedF[j]) * 2.2);
        let cover = all.length ? Math.min(1, nearT / spread) : 1;
        let fresh = 0;
        for (let j = 0; j < usedT.length; j++) if (Math.abs(usedT[j] - c.t) < 0.05) { fresh = -0.35; break; }
        let val = c.s + 0.25 * div + 0.35 * cover + auFlavourBias(c, flavour) + fresh + noise[i];
        if (val > bestV) { bestV = val; best = i; }
      }
      let t;
      if (best !== -1) {
        t = cands[best].t;
        pickedF.push(cands[best].f);
      } else if (!relaxed) {
        // Short sound with few hits: allow keys closer together before guessing.
        let more = auPick(n - k, all, flavour, heat, true, src);
        return picks.concat(more);
      } else {
        // Out of distinct hits: reuse the strongest hits rather than guess a
        // spot (an even fill can land in silence). Only a sound with no hits
        // at all gets an even spread.
        let pool = cands.filter(function (c) { return c.f[5] >= 0.08; }).sort(function (a, b) { return b.s - a.s; });
        let fresh = pool.filter(function (c) { return !all.some(function (x) { return Math.abs(x - c.t) < 0.02; }); });
        let pick = fresh[0] || pool[k % Math.max(1, pool.length)];
        t = pick ? pick.t : farthestSpot(all, 0, Math.max(0.05, dur - 0.2));
      }
      picks.push(t);
      all.push(t);
    }
    return picks;
  }

  function auAssign(flavour, heat) {
    let list = activeList();
    let rest = [];
    for (let i = 0; i < 36; i++) if (list.indexOf(i) === -1) rest.push(i);
    let first = auPick(list.length, [], flavour, heat);
    let second = auPick(rest.length, first, flavour, heat);
    first.sort(function (a, b) { return a - b; });
    second.sort(function (a, b) { return a - b; });
    let maxT = Math.max(0, state.duration - 0.05);
    list.forEach(function (p, k) { state.times[p] = round(clamp(first[k], 0, maxT), 3); });
    rest.forEach(function (p, k) { state.times[p] = round(clamp(second[k], 0, maxT), 3); });
    state.origTimes = state.times.slice();
    au.used = au.used.concat(first).slice(-400);
  }

  // Dragging a key's mark on a real waveform snaps to the nearest attack.
  // src: an extra's analysis; without it, the main sound's (only in audio mode).
  function auSnapTime(t, src) {
    let an = src || (activeKind === 'au' ? au.analysis : null);
    if (!an) return t;
    let best = t, bestD = 0.07;
    an.cands.forEach(function (c) { let d = Math.abs(c.t - t); if (d < bestD) { bestD = d; best = c.t; } });
    return best;
  }

  function auShuffle() {
    if (!au.buffer) return;
    stopAll(true);
    au.shuffleN += 1;
    let flavour = AU_FLAVOURS[au.shuffleN % AU_FLAVOURS.length];
    auAssign(flavour, 0.3);
    if (extras.length) shuffleExtras();
    if (state.take) { state.take = null; renderRec(); }
    renderBoard();
    renderSegs();
    renderTimeline();
    syncEditor();
    renderWaveImage();
    saveSoon();
    toast(AU_FLAVOUR_TOAST[flavour]);
    dom.shuffleBtn.classList.remove('spin');
    void dom.shuffleBtn.offsetWidth;
    dom.shuffleBtn.classList.add('spin');
  }

  /* ---------- extra sounds: add, remove, shuffle ---------- */

  // Which keys a role takes, by row of the full 36-key board (the 16-key layout keeps the same rows).
  function extraKeysFor(role) {
    let keys = [];
    LAYOUTS[36].forEach(function (row, r) {
      row.split('').forEach(function (ch, col) {
        // melody = number row only, drums = bottom row only; the middle rows always stay on the main sound.
        let take = role === 'melody' ? r === 0 : role === 'drums' ? r === 3 : col % 2 === 1;
        if (take) keys.push(CANON.indexOf(ch));
      });
    });
    return keys;
  }

  // Deal start times for an extra's keys: keys on screen first, then the rest.
  // Same picker as the main sound, run over the extra's own analysis.
  function dealExtraTimes(ex, keys, flavour) {
    let src = { analysis: ex.analysis, duration: ex.buffer.duration, used: ex.used };
    let active = activeList();
    let first = keys.filter(function (p) { return active.indexOf(p) !== -1; });
    let rest = keys.filter(function (p) { return active.indexOf(p) === -1; });
    let a = auPick(first.length, [], flavour, 0.06, false, src);
    let b = auPick(rest.length, a, flavour, 0.06, false, src);
    a.sort(function (x, y) { return x - y; });
    b.sort(function (x, y) { return x - y; });
    let maxT = Math.max(0, ex.buffer.duration - 0.05);
    first.forEach(function (p, k) { ex.times[p] = round(clamp(a[k], 0, maxT), 3); });
    rest.forEach(function (p, k) { ex.times[p] = round(clamp(b[k], 0, maxT), 3); });
    ex.used = ex.used.concat(a, b).slice(-400);
  }

  async function addExtra(buffer, analysis, meta, role) {
    if (extras.length >= EXTRA_MAX) { toast('You can add up to 2 extra sounds — remove one first', 'warn'); return false; }
    let keys = extraKeysFor(role);
    let id = meta.id || newLocalId();
    let ex = {
      id: id,
      title: meta.title || 'Your sound',
      buffer: buffer,
      analysis: analysis,
      origin: meta.origin || 'file',
      blob: meta.blob || null,
      mime: meta.mime || '',
      color: EXTRA_COLORS[extras.length],
      times: new Array(36).fill(0),
      used: []
    };
    extras.push(ex);
    let k = extras.length;
    keys.forEach(function (p) { state.padSrc[p] = k; });   // may take keys from an earlier extra
    compactExtras();
    let flavour = role === 'melody' ? 'phrases' : role === 'drums' ? 'hits' : 'mix';
    dealExtraTimes(ex, keys, flavour);
    // A key taken from YouTube's warm-up is ready at once: it never needs a YouTube voice.
    keys.forEach(function (p) { padReady[p] = true; });
    afterExtrasChange();
    if (meta.blob && isLocalAu(id)) auStore(id, { blob: meta.blob, mime: ex.mime, title: ex.title, origin: ex.origin });
    playKeysWave();
    return true;
  }

  // Decode the bytes, analyse them, then add them as an extra sound.
  async function addExtraFromBytes(bytes, title, role) {
    if (extras.length >= EXTRA_MAX) { toast('You can add up to 2 extra sounds — remove one first', 'warn'); return false; }
    let ctx = audioCtx();
    if (!ctx) { toast("This browser can't play audio files", 'error'); return false; }
    let blob = new Blob([bytes.slice(0)], { type: '' });   // copy before decode detaches the bytes
    let buffer;
    try { buffer = await decodeAudio(ctx, bytes); } catch (err) { toast("Couldn't read that sound — try another file", 'error'); return false; }
    if (buffer.duration < 0.3) { toast('That sound is too short — try a longer one', 'warn'); return false; }
    if (buffer.duration > AU_MAX_FILE_S + 1) { toast('That file is over 10 minutes — try a shorter one', 'warn'); return false; }
    let analysis = await auAnalyze(buffer);
    return addExtra(buffer, analysis, { id: newLocalId(), title: title, origin: 'file', blob: blob, mime: '' }, role);
  }

  // Give keys k's sound back to the main source and renumber the rest. No rendering here.
  function dropExtra(k) {
    if (!extras[k - 1]) return false;
    let ctx = au.ctx;
    if (ctx) au.voices.slice().forEach(function (v) {
      if (!v.done && state.padSrc[v.pad] === k) audioStopVoice(v, ctx.currentTime, true);
    });
    for (let p = 0; p < 36; p++) {
      let s = state.padSrc[p];
      state.padSrc[p] = s === k ? 0 : (s > k ? s - 1 : s);
    }
    extras.splice(k - 1, 1);
    extras.forEach(function (x, j) { x.color = EXTRA_COLORS[j]; });
    return true;
  }

  // Drop any extra that no longer owns a key.
  function compactExtras() {
    let changed = false;
    for (let k = extras.length; k >= 1; k--) {
      if (state.padSrc.indexOf(k) === -1 && dropExtra(k)) changed = true;
    }
    return changed;
  }

  function afterExtrasChange() {
    renderBoard();
    renderTimeline();
    if (state.duration) startClusterWarmup();
    saveSoon();
  }

  function removeExtra(k) {
    if (!dropExtra(k)) return false;
    afterExtrasChange();
    return true;
  }

  // Re-deal every extra's times (called from Shuffle, after the main sound is reshuffled).
  function shuffleExtras() {
    extras.forEach(function (ex, j) {
      let keys = [];
      for (let p = 0; p < 36; p++) if (state.padSrc[p] === j + 1) keys.push(p);
      ex.shuffleN = (ex.shuffleN || 0) + 1;
      dealExtraTimes(ex, keys, AU_FLAVOURS[ex.shuffleN % AU_FLAVOURS.length]);
    });
  }

  // Bring back saved extras from this device's sound library. Only local sounds
  // can come back; a missing one is skipped and its keys fall back to the main sound.
  // Shared sounds (au:<hex>) come from the Worker's clip store; local ones from this device.
  async function fetchExtraSound(id) {
    if (AU_CLIP_RE.test(id)) {
      try {
        let res = await fetch('/api/clip/' + id.slice(3));
        if (!res.ok) return null;
        return { bytes: await res.arrayBuffer(), origin: 'shared', blob: null, mime: '' };
      } catch (err) { return null; }
    }
    let rec2 = isLocalAu(id) ? await auFetchStored(id) : null;
    if (!rec2 || !rec2.blob) return null;
    return { bytes: await rec2.blob.arrayBuffer(), origin: rec2.origin || 'file', blob: rec2.blob, mime: rec2.mime || '' };
  }

  async function restoreExtras(saved, padSrc) {
    extras.length = 0;
    state.padSrc.fill(0);
    let map = {};
    for (let j = 0; j < saved.length; j++) {
      let s = saved[j];
      let got = await fetchExtraSound(s.id);
      if (!got) continue;
      let buffer;
      try { buffer = await decodeAudio(audioCtx(), got.bytes); } catch (err) { continue; }
      let analysis = await auAnalyze(buffer);
      extras.push({
        id: s.id, title: s.title, buffer: buffer, analysis: analysis,
        origin: got.origin, blob: got.blob, mime: got.mime,
        color: EXTRA_COLORS[extras.length], times: s.times.slice(), used: [],
        kit: !!s.kit, caps: null
      });
      map[j + 1] = extras.length;
    }
    padSrc.forEach(function (v, p) { state.padSrc[p] = map[v] || 0; });
    extras.forEach(function (ex, j) { if (ex.kit) ex.caps = extraKitCaps(ex, j + 1); });
    afterExtrasChange();
    saveSoon();   // persist the restored extras so a reload right after this cannot lose them
  }

  /* ---------- source tabs above the key map ---------- */

  function shortName(title) {
    let s = cleanTitle(title) || 'Your sound';
    return s.length > 24 ? s.slice(0, 23).replace(/\s+$/, '') + '…' : s;
  }

  // One chip per sound on the keys. The chip of the selected key's sound is active.
  function renderSrcTabs() {
    let box = dom.srcTabs;
    if (!box) return;
    let show = activeKind !== 'none' && state.duration > 0;
    box.hidden = !show;
    box.textContent = '';
    if (!show) return;
    let on = state.padSrc[state.selected] || 0;
    // The main chip is a plain button; an extra chip is a pill that holds its own remove button.
    let main = el('button', 'src-tab' + (on === 0 ? ' is-on' : ''));
    main.type = 'button';
    main.setAttribute('data-src', '0');
    main.style.setProperty('--src', 'var(--pop-pink)');
    if (extras.length) main.appendChild(el('i', 'src-dot'));
    main.appendChild(el('span', 'src-tab-label', shortName(state.title)));
    box.appendChild(main);
    extras.forEach(function (ex, j) {
      let k = j + 1;
      let pill = el('div', 'src-tab src-tab-ex' + (on === k ? ' is-on' : ''));
      pill.setAttribute('data-src', String(k));
      pill.setAttribute('role', 'button');
      pill.tabIndex = 0;
      pill.style.setProperty('--src', ex.color);
      pill.appendChild(el('i', 'src-dot'));
      pill.appendChild(el('span', 'src-tab-label', shortName(ex.title)));
      let x = el('button', 'src-tab-x', '×');
      x.type = 'button';
      x.setAttribute('data-src', String(k));
      x.setAttribute('aria-label', 'Remove ' + shortName(ex.title));
      pill.appendChild(x);
      box.appendChild(pill);
    });
    let add = el('button', 'src-tab src-tab-add', '+ Add a sound');
    add.type = 'button';
    add.id = 'srcTabAdd';
    add.hidden = extras.length >= EXTRA_MAX;
    box.appendChild(add);
  }

  // Show sound k's keys: select its first active key, or just switch the map if it has none on screen.
  function switchSource(k) {
    let keys = activeList().filter(function (p) { return (state.padSrc[p] || 0) === k; });
    if (keys.length) selectPad(keys[0]);
    else { tlSrc = k; renderTimeline(); }
  }

  function onSrcTabsClick(e) {
    let x = e.target.closest('.src-tab-x');
    if (x) {
      let ex = extras[Number(x.getAttribute('data-src')) - 1];
      if (!ex) return;
      let name = shortName(ex.title);
      if (removeExtra(extras.indexOf(ex) + 1)) toast('Removed ' + name + ' — its keys went back to ' + shortName(state.title), 'ok');
      return;
    }
    let tab = e.target.closest('.src-tab');
    if (!tab) return;
    if (tab.id === 'srcTabAdd') { askToAdd = true; dom.fileInput.click(); return; }
    switchSource(Number(tab.getAttribute('data-src')));
  }

  /* ---------- add it or start fresh ---------- */

  let addAsk = null;   // the new sound waiting on the sheet: { buffer, analysis, meta }

  function openAddSheet(buffer, analysis, meta) {
    addAsk = { buffer: buffer, analysis: analysis, meta: meta };
    dom.addSheetSub.textContent = shortName(meta.title) + ' · ' + formatTime(buffer.duration, 0);
    let full = extras.length >= EXTRA_MAX;
    dom.addSheet.querySelectorAll('.add-opt[data-role]').forEach(function (b) {
      b.disabled = full && b.getAttribute('data-role') !== 'replace';
    });
    dom.addSheetNote.hidden = !full;
    dom.addSheet.hidden = false;
    let first = dom.addSheet.querySelector('.add-opt:not(:disabled)');
    if (first) first.focus();
  }

  function closeAddSheet() {
    addAsk = null;
    dom.addSheet.hidden = true;
  }

  function chooseAdd(role) {
    let ask = addAsk;
    closeAddSheet();
    if (!ask) return;
    if (role === 'replace') auLoadBuffer(ask.buffer, ask.analysis, ask.meta);
    else addExtra(ask.buffer, ask.analysis, ask.meta, role);
  }

  function cancelAdd() {
    if (dom.addSheet.hidden) return;
    closeAddSheet();
    toast('Not added');
  }

  /* ---------- opening a sound ---------- */

  function decodeAudio(ctx, bytes) {
    return new Promise(function (resolve, reject) {
      let done = false;
      let p;
      try {
        p = ctx.decodeAudioData(bytes, function (b) { if (!done) { done = true; resolve(b); } },
          function (e) { if (!done) { done = true; reject(e || new Error('decode')); } });
      } catch (err) { reject(err); return; }
      if (p && p.then) p.then(function (b) { if (!done) { done = true; resolve(b); } }, function (e) { if (!done) { done = true; reject(e); } });
    });
  }

  function newLocalId() {
    let abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    let out = 'au:L';
    let r = new Uint8Array(11);
    (window.crypto || {}).getRandomValues ? window.crypto.getRandomValues(r) : r.forEach(function (_, i) { r[i] = Math.random() * 255; });
    for (let i = 0; i < 11; i++) out += abc[r[i] % abc.length];
    return out;
  }

  // meta: { id, title, origin, blob, mime, layout (pendingLayout-like), kit }
  let askToAdd = false;           // the next opened sound came from "+ Add a sound"
  async function auOpen(bytes, meta) {
    let tok = ++au.loadTok;
    setKeysCharging(true);
    let ctx = audioCtx();
    if (!ctx) { toast("This browser can't play audio files", 'error'); return false; }
    // Quick sounds pop straight onto the keys; the loader only shows if it takes a beat.
    clearTimeout(au.loaderTimer);
    au.loaderTimer = setTimeout(function () {
      if (tok === au.loadTok && gatePassed && SITE_MODE !== 'landing') showLoader('audio');
    }, 260);
    let buffer;
    let tDec = now();
    let size = bytes.byteLength;
    try { buffer = await decodeAudio(ctx, bytes); } catch (err) {
      if (tok === au.loadTok) { clearTimeout(au.loaderTimer); setKeysCharging(false); finishLoader(true); toast("Couldn't read that sound — try another file", 'error'); }
      return false;
    }
    if (tok !== au.loadTok) return false;
    if (buffer.duration < 0.3) { clearTimeout(au.loaderTimer); setKeysCharging(false); finishLoader(true); toast('That sound is too short — try a longer one', 'warn'); return false; }
    if (buffer.duration > AU_MAX_FILE_S + 1) { clearTimeout(au.loaderTimer); setKeysCharging(false); finishLoader(true); toast('That file is over 10 minutes — try a shorter one', 'warn'); return false; }
    setLoaderTarget(0.55);
    let tAna = now();
    let analysis = await auAnalyze(buffer);
    if (tok !== au.loadTok) return false;
    au.lastLoad = { decodeMs: Math.round(tAna - tDec), analysisMs: Math.round(now() - tAna), seconds: Math.round(buffer.duration), kb: Math.round(size / 1024) };
    // Something is already on the keys: ask whether this joins them or starts fresh.
    // On the bare starter kit, Upload / Record replace it ("make it yours");
    // only "+ Add a sound" layers on top of it.
    let wantAdd = askToAdd;
    askToAdd = false;
    if (meta.ask && activeKind !== 'none' && state.duration > 0 && (wantAdd || !(starterMode && !extras.length))) {
      clearTimeout(au.loaderTimer);
      setKeysCharging(false);
      finishLoader(true);
      openAddSheet(buffer, analysis, meta);
      return false;
    }
    auLoadBuffer(buffer, analysis, meta);
    return true;
  }

  function auLoadBuffer(buffer, analysis, meta) {
    clearTimeout(au.loaderTimer);
    stopReplay(true);
    stopAll(true);
    if (rec.status !== 'idle') { rec.status = 'idle'; clearTimeout(rec.timer); clearInterval(rec.clock); }
    stopClusterWarmup();
    stopWarmCycle();
    useKind('au');
    au.buffer = buffer;
    au.analysis = analysis;
    au.origin = meta.origin || 'rec';
    au.blob = meta.blob || null;
    au.mime = meta.mime || '';
    au.kit = !!meta.kit;
    au.used = [];
    au.shuffleN = 0;
    loadFailed = false;
    state.videoId = meta.id;
    state.title = meta.title || 'Your sound';
    state.duration = buffer.duration;
    let L = meta.layout;
    if (L && L.times) {
      state.times = L.times.map(function (t) { return round(clamp(t, 0, Math.max(0, buffer.duration - 0.05)), 3); });
      state.origTimes = (L.origTimes || L.times).slice();
      state.take = L.take || null;
    } else {
      state.take = null;
      auAssign('mix', 0.06);
    }
    au.caps = au.kit ? auKitCaps() : null;
    if (analysis.bpm >= 70 && analysis.bpm <= 180 && !clockOn()) { metro.bpm = analysis.bpm; renderMetro(); renderDrums(); }
    setStarterMode(meta.id === STARTER_ID);
    if (L && L.padSrc) restoreExtras(L.extras || [], L.padSrc);
    pendingLayout = null;
    document.body.classList.remove('is-loading');
    renderBoard();
    renderTimeline();
    renderSegs();
    renderRec();
    syncEditor();
    setTitle(state.title);
    updateStatusNote();
    requestAnimationFrame(renderWaveImage);
    finishLoader();
    saveNow();
    if (isLocalAu(meta.id) && meta.blob) auStore(meta.id, { blob: meta.blob, mime: meta.mime || '', title: state.title, origin: au.origin });
    if (bootFromShare) {
      bootFromShare = false;
      try { history.replaceState(null, '', '/' + location.search); } catch (err) { /* ignore */ }
      document.title = 'samppl — Play & Sample Any Song Online';
    }
    if (autoPlayTake && state.take) {
      autoPlayTake = false;
      setTimeout(playTake, 350);
    }
  }

  // Kits: each key is a short slice followed by silence; stop before the next.
  function auKitCaps() {
    let caps = {};
    let order = [];
    for (let i = 0; i < 36; i++) order.push(i);
    order.sort(function (a, b) { return state.times[a] - state.times[b]; });
    order.forEach(function (p, k) {
      let next = k + 1 < order.length ? state.times[order[k + 1]] : state.duration;
      let len = next - state.times[p] - AU_KIT_GAP * 0.6;
      if (len > 0.05) caps[p] = len;
    });
    return caps;
  }

  // Load an au: id (from boot, My samppls or a share link).
  async function loadAudioById(id, title) {
    if (id === AU_SHARED_ID) { loadSharedFile(); return; }
    if (id === STARTER_ID) { loadStarter(); return; }
    let L = pendingLayout && pendingLayout.videoId === id ? pendingLayout : null;
    if (isLocalAu(id)) {
      let rec2 = await auFetchStored(id);
      if (!rec2 || !rec2.blob) {
        pendingLayout = null;
        toast("That sound isn't on this device anymore — here's a song instead", 'warn');
        loadSong(CONFIG.DEFAULT_VIDEO.id, CONFIG.DEFAULT_VIDEO.title);
        return;
      }
      let bytes = await rec2.blob.arrayBuffer();
      auOpen(bytes, { id: id, title: title || rec2.title, origin: rec2.origin || 'rec', blob: rec2.blob, mime: rec2.mime, layout: L });
      return;
    }
    showLoader('audio');
    let bytes = null;
    try {
      let res = await fetch('/api/clip/' + id.slice(3));
      if (res.ok) bytes = await res.arrayBuffer();
    } catch (err) { bytes = null; }
    if (!bytes) {
      finishLoader(true);
      pendingLayout = null;
      toast("Couldn't load that sound — here's a song instead", 'warn');
      loadSong(CONFIG.DEFAULT_VIDEO.id, CONFIG.DEFAULT_VIDEO.title);
      return;
    }
    auOpen(bytes, { id: id, title: title, origin: 'shared', layout: L, kit: !!(L && L.kit) });
  }

  // A file shared into the installed app: sw.js parked it in the Cache API.
  async function loadSharedFile() {
    let file = null;
    try {
      if (window.caches) {
        let cache = await caches.open('samppl-share');
        let res = await cache.match('/__shared/file');
        if (res) {
          let blob = await res.blob();
          let name = '';
          try { name = decodeURIComponent(res.headers.get('X-File-Name') || ''); } catch (err) { name = ''; }
          file = { blob: blob, name: name, type: res.headers.get('Content-Type') || blob.type || '' };
          cache.delete('/__shared/file');
        }
      }
    } catch (err) { file = null; }
    let fallback = function (msg) {
      toast(msg, 'warn');
      loadSong(CONFIG.DEFAULT_VIDEO.id, CONFIG.DEFAULT_VIDEO.title);
    };
    if (!file || !file.blob.size) { fallback("Couldn't get that shared file — try Upload instead"); return; }
    if (file.blob.size > AU_MAX_FILE_MB * 1024 * 1024) { fallback('That file is too big — try one under ' + AU_MAX_FILE_MB + ' MB'); return; }
    let title = String(file.name || 'Shared sound').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').slice(0, 120);
    let bytes = await file.blob.arrayBuffer();
    let ok = await auOpen(bytes, { id: newLocalId(), title: title, origin: 'file', blob: file.blob, mime: file.type });
    if (ok) toast('Your file is on the keys — hit Shuffle for new chops', 'ok');
    else loadSong(CONFIG.DEFAULT_VIDEO.id, CONFIG.DEFAULT_VIDEO.title);
  }

  /* ---------- this device's sound library (IndexedDB) ---------- */

  function auDb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('no idb')); return; }
      let r = indexedDB.open('samppl-sounds', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('sounds'); };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }

  async function auStore(id, value) {
    try {
      let db = await auDb();
      value.at = Date.now();
      await new Promise(function (res, rej) {
        let tx = db.transaction('sounds', 'readwrite');
        tx.objectStore('sounds').put(value, id);
        tx.oncomplete = res;
        tx.onerror = function () { rej(tx.error); };
      });
      // Keep the 12 newest sounds plus any a saved samppl still uses.
      let keep = {};
      readBeats().forEach(function (b) {
        if (isLocalAu(b.videoId)) keep[b.videoId] = true;
        (b.xs || []).forEach(function (x) { keep[x.id] = true; });   // extras a saved beat plays
      });
      keep[id] = true;
      extras.forEach(function (x) { keep[x.id] = true; });   // sounds on the keys right now
      let all = await new Promise(function (res) {
        let out = [];
        let tx = db.transaction('sounds', 'readonly');
        let req = tx.objectStore('sounds').openCursor();
        req.onsuccess = function () {
          let c = req.result;
          if (!c) { res(out); return; }
          out.push({ id: c.key, at: (c.value && c.value.at) || 0 });
          c.continue();
        };
        req.onerror = function () { res(out); };
      });
      all.sort(function (a, b) { return b.at - a.at; });
      let tx2 = db.transaction('sounds', 'readwrite');
      all.forEach(function (s, k) { if (k >= 12 && !keep[s.id]) tx2.objectStore('sounds').delete(s.id); });
    } catch (err) { /* private mode or blocked storage: the sound just won't survive a reload */ }
  }

  async function auFetchStored(id) {
    try {
      let db = await auDb();
      return await new Promise(function (res) {
        let req = db.transaction('sounds', 'readonly').objectStore('sounds').get(id);
        req.onsuccess = function () { res(req.result || null); };
        req.onerror = function () { res(null); };
      });
    } catch (err) { return null; }
  }

  /* ---------- open a file ---------- */

  function onFilePicked(e) {
    let file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!started) { toast('Warming up — one second', 'warn'); return; }
    if (file.size > AU_MAX_FILE_MB * 1024 * 1024) { toast('That file is too big — try one under ' + AU_MAX_FILE_MB + ' MB', 'warn'); return; }
    let title = String(file.name || 'Your file').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').slice(0, 120);
    file.arrayBuffer().then(function (bytes) {
      auOpen(bytes, { id: newLocalId(), title: title, origin: 'file', blob: file, mime: file.type || '', ask: true })
        .then(function (ok) { if (ok) toast('Your file is on the keys — hit Shuffle for new chops', 'ok'); });
    }, function () { toast("Couldn't open that file", 'error'); });
  }

  /* ---------- the mic button: hold to record, slide up to lock ---------- */

  const COACH_KEY = 'samppl_coach_v1';
  function showCoach() {
    if (!dom.coach) return;
    let seen = false;
    try { seen = localStorage.getItem(COACH_KEY) === '1'; } catch (err) { seen = true; }
    if (seen) return;
    setTimeout(function () {
      if (!dom.coach || au.mic) return;
      try { if (localStorage.getItem(COACH_KEY) === '1') return; } catch (err) { return; }
      dom.coach.hidden = false;
      requestAnimationFrame(function () { dom.coach.classList.add('is-shown'); });
    }, 1400);
  }
  function dismissCoach() {
    if (!dom.coach || dom.coach.hidden) { try { localStorage.setItem(COACH_KEY, '1'); } catch (err) { /* ignore */ } return; }
    dom.coach.classList.remove('is-shown');
    setTimeout(function () { if (dom.coach) dom.coach.hidden = true; }, 220);
    try { localStorage.setItem(COACH_KEY, '1'); } catch (err) { /* ignore */ }
  }

  function micSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  function pickRecMime() {
    let opts = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
    for (let i = 0; i < opts.length; i++) {
      try { if (MediaRecorder.isTypeSupported(opts[i])) return opts[i]; } catch (err) { /* ignore */ }
    }
    return '';
  }

  function setMicUi(mode, text) {
    if (!dom.micDock) return;
    dom.micDock.setAttribute('data-mode', mode);
    document.body.classList.toggle('is-mic-rec', mode === 'rec' || mode === 'locked' || mode === 'starting');
    if (dom.micCap) dom.micCap.textContent = text || (mode === 'idle' ? 'Sample' : '');
    if (dom.micBtn) dom.micBtn.setAttribute('aria-label', mode === 'idle' ? 'Record a sound' : 'Stop recording');
  }

  async function micStart(lockNow) {
    if (au.mic) return;
    if (!started) { toast('Warming up — one second', 'warn'); return; }
    if (!window.isSecureContext) { toast('Recording needs a secure page (https)', 'warn'); return; }
    if (!micSupported()) { toast("This browser can't record — open a file instead", 'warn'); return; }
    stopAll(true);
    if (metro.on) stopMetro();
    if (groove.on) stopDrums();
    if (rec.status !== 'idle') finishRecording();
    let m = { state: 'starting', locked: !!lockNow, released: false, askedAt: now(), stream: null, rec: null,
      chunks: [], startedAt: 0, timer: null, raf: 0, analyser: null, srcNode: null, level: 0, cancelled: false };
    au.mic = m;
    setMicUi('starting', 'Listening…');
    audioCtx();
    setAudioSession('play-and-record');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
      });
    } catch (err) {
      au.mic = null;
      setAudioSession('playback');
      setMicUi('idle');
      toast(err && err.name === 'NotAllowedError' ? 'Allow the microphone to record a sound' : "Couldn't open the microphone", 'warn');
      return;
    }
    if (au.mic !== m || m.cancelled) { stream.getTracks().forEach(function (t) { t.stop(); }); setAudioSession('playback'); return; }
    m.stream = stream;
    // Let go while the browser was still asking for the mic: just say it's ready.
    if (m.released && !m.locked) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      au.mic = null;
      setAudioSession('playback');
      setMicUi('idle');
      toast('Mic is ready — hold the button to record', 'ok');
      return;
    }
    let mime = pickRecMime();
    try {
      m.rec = mime ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 128000 }) : new MediaRecorder(stream);
    } catch (err) {
      m.rec = new MediaRecorder(stream);
    }
    m.rec.ondataavailable = function (e) { if (e.data && e.data.size) m.chunks.push(e.data); };
    m.rec.onstop = function () { micFinish(m); };
    m.rec.start(200);
    m.startedAt = now();
    m.state = 'rec';
    try {
      let ctx = audioCtx();
      m.srcNode = ctx.createMediaStreamSource(stream);
      m.analyser = ctx.createAnalyser();
      m.analyser.fftSize = 1024;
      m.srcNode.connect(m.analyser);
    } catch (err) { m.analyser = null; }
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) { /* ignore */ } }
    m.timer = setTimeout(function () { micStop(true); }, AU_MAX_REC_S * 1000);
    setMicUi('locked');
    micTick();
  }

  function micTick() {
    let m = au.mic;
    if (!m || m.state !== 'rec') return;
    let secs = (now() - m.startedAt) / 1000;
    if (dom.micCap) dom.micCap.textContent = formatTime(secs, 0) + '\ntap to stop';
    if (dom.micDock) dom.micDock.style.setProperty('--rec-p', Math.min(1, secs / AU_MAX_REC_S).toFixed(4));
    if (m.analyser) {
      let buf = new Float32Array(m.analyser.fftSize);
      m.analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) { let a = buf[i] < 0 ? -buf[i] : buf[i]; if (a > peak) peak = a; }
      m.level = m.level * 0.6 + Math.min(1, peak * 1.6) * 0.4;
      if (dom.micDock) dom.micDock.style.setProperty('--lvl', m.level.toFixed(3));
      drawLiveWave(buf);
    }
    m.raf = requestAnimationFrame(micTick);
  }

  // While recording, the screen shows the sound coming in, scrolling left.
  let liveCols = [];
  function drawLiveWave(buf) {
    let cv = dom.auWave;
    if (!cv) return;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (!w || !h) return;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    let peak = 0;
    for (let i = 0; i < buf.length; i++) { let a = buf[i] < 0 ? -buf[i] : buf[i]; if (a > peak) peak = a; }
    liveCols.push(Math.min(1, Math.pow(peak, 0.7) * 1.3));
    let bw = 4 * dpr;
    let maxCols = Math.ceil(w / bw);
    if (liveCols.length > maxCols) liveCols = liveCols.slice(-maxCols);
    let g = cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#FF375F';
    for (let i = 0; i < liveCols.length; i++) {
      let bh = Math.max(2 * dpr, liveCols[i] * h * 0.86);
      let x = w - (liveCols.length - i) * bw;
      g.globalAlpha = 0.35 + 0.65 * (i / liveCols.length);
      g.fillRect(x + bw * 0.2, (h - bh) / 2, bw * 0.6, bh);
    }
    g.globalAlpha = 1;
  }

  function micStop(keep) {
    let m = au.mic;
    if (!m) return;
    m.keep = keep;
    if (m.state === 'starting') { m.released = true; if (!keep) m.cancelled = true; return; }
    if (m.state !== 'rec') return;
    m.state = 'stopping';
    clearTimeout(m.timer);
    cancelAnimationFrame(m.raf);
    try { m.rec.stop(); } catch (err) { micFinish(m); }
  }

  function micFinish(m) {
    if (m.finished) return;
    m.finished = true;
    let secs = (now() - m.startedAt) / 1000;
    try { m.srcNode && m.srcNode.disconnect(); } catch (err) { /* ignore */ }
    if (m.stream) m.stream.getTracks().forEach(function (t) { t.stop(); });
    if (au.mic === m) au.mic = null;
    setAudioSession('playback');
    liveCols = [];
    setMicUi('idle');
    if (dom.micDock) { dom.micDock.style.removeProperty('--rec-p'); dom.micDock.style.removeProperty('--lvl'); }
    if (!m.keep) { drawWave([]); return; }
    if (secs < 0.5 || !m.chunks.length) {
      drawWave([]);
      toast('That was very short — tap the mic, let it listen, then tap again', 'warn');
      return;
    }
    let type = (m.rec && m.rec.mimeType) || m.chunks[0].type || 'audio/webm';
    let blob = new Blob(m.chunks, { type: type });
    let stamp = new Date();
    let title = 'Recording · ' + stamp.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    blob.arrayBuffer().then(function (bytes) {
      auOpen(bytes, { id: newLocalId(), title: title, origin: 'rec', blob: blob, mime: type, ask: true })
        .then(function (ok) { if (ok) toast('Your sound is on the keys — tap away', 'ok'); });
    });
  }

  function micToggle() {
    dismissCoach();
    if (au.mic) {
      if (au.mic.state === 'starting') { au.mic.cancelled = true; micStop(false); return; }
      micStop(true);
    } else micStart(true);
  }

  function bindMic() {
    let btn = dom.micBtn;
    if (!btn) return;
    // Tap to start, tap again to stop. Fires on pointerdown so it feels instant.
    let toggle = micToggle;
    btn.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      toggle();
    });
    btn.addEventListener('click', function (e) { if (e.detail === 0) toggle(); });   // keyboard Enter / Space
    btn.addEventListener('keydown', function (e) { if (e.key === ' ') e.stopPropagation(); });
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    if (dom.fileBtn) dom.fileBtn.addEventListener('click', function () { dom.fileInput.click(); });
    if (dom.coachClose) dom.coachClose.addEventListener('click', dismissCoach);
    if (dom.takeLayer) dom.takeLayer.addEventListener('click', toggleLayer);
    if (dom.takeUndo) dom.takeUndo.addEventListener('click', undoLayer);
    if (dom.fileInput) dom.fileInput.addEventListener('change', onFilePicked);
    if (dom.dockBeats) dom.dockBeats.addEventListener('click', function () { dismissCoach(); openBeats('beats'); });
    if (dom.fileBtn) dom.fileBtn.addEventListener('click', dismissCoach);
    showCoach();
    // Phones: wake the audio clock on the first touch so the first key is instant.
    document.addEventListener('pointerdown', function () {
      if (activeKind === 'au' || au.ctx) audioCtx();
    }, { capture: true, passive: true });
    window.addEventListener('resize', function () {
      if (activeKind === 'au' && au.analysis) { clearTimeout(au.resizeTimer); au.resizeTimer = setTimeout(renderWaveImage, 120); }
    });
  }

  /* ---------- sharing a sound ---------- */

  function encodeWav(samples, sr) {
    let buf = new ArrayBuffer(44 + samples.length * 2);
    let v = new DataView(buf);
    let w = function (o, s) { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE');
    w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0, o = 44; i < samples.length; i++, o += 2) {
      let s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  // Mono, resampled region of the current sound.
  function auRegion(b, start, len, sr) {
    let srcSr = b.sampleRate;
    let out = new Float32Array(Math.max(0, Math.floor(len * sr)));
    let chs = [];
    for (let c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c));
    let ratio = srcSr / sr;
    let base = start * srcSr;
    let last = b.length - 1;
    for (let i = 0; i < out.length; i++) {
      let pos = base + i * ratio;
      let i0 = Math.floor(pos);
      if (i0 >= last) break;
      let fr = pos - i0;
      let s = 0;
      for (let c = 0; c < chs.length; c++) s += chs[c][i0] + (chs[c][i0 + 1] - chs[c][i0]) * fr;
      out[i] = s / chs.length;
    }
    return out;
  }

  // Builds the WAV to share for one sound. src: { buffer, duration, times, keys
  // (the key indexes that use this sound), caps, kit }. A short sound is shared
  // whole; a long one (or a kit) as just its keys' slices back to back.
  function buildShareAudio(src) {
    let sr = AU_SHARE_SR;
    if (src.duration <= AU_SHARE_WHOLE_S && !src.kit) {
      return { blob: encodeWav(auRegion(src.buffer, 0, src.duration, sr), sr), times: src.times.slice(), kit: false };
    }
    let list = src.keys.slice().sort(function (a, b) { return src.times[a] - src.times[b]; });
    if (!list.length) list = [0];   // no key uses it: keep a valid clip, nothing plays it
    let per = list.length <= 16 ? 2.2 : 0.85;
    let parts = [];
    let times = new Array(36).fill(0);
    let cursor = 0;
    list.forEach(function (p, k) {
      let start = src.times[p];
      let len = Math.max(0.15, Math.min(per, src.duration - start));
      if (src.caps && src.caps[p]) len = Math.min(len, src.caps[p]);
      let seg = auRegion(src.buffer, start, len, sr);
      let fade = Math.min(seg.length, Math.round(sr * 0.012));
      for (let i = 0; i < fade; i++) seg[seg.length - 1 - i] *= i / fade;
      times[p] = round(cursor, 3);
      parts.push(seg);
      cursor += seg.length / sr + AU_KIT_GAP;
      parts.push(new Float32Array(Math.round(AU_KIT_GAP * sr)));
    });
    let total = 0;
    parts.forEach(function (a) { total += a.length; });
    let all = new Float32Array(total);
    let o = 0;
    parts.forEach(function (a) { all.set(a, o); o += a.length; });
    return { blob: encodeWav(all, sr), times: times, kit: true };
  }

  // The main sound's WAV: only the keys that play the main sound go in the kit.
  function auBuildShareAudio() {
    let keys = activeList().filter(function (p) { return (state.padSrc[p] || 0) === 0; });
    return buildShareAudio({ buffer: au.buffer, duration: state.duration, times: state.times, keys: keys, caps: au.caps, kit: au.kit });
  }

  // Uploads a built WAV; returns its shared id ('au:<hex>') or null (a toast says why).
  async function uploadClip(built) {
    if (built.blob.size > 1900000) { toast('That sound is too long to share — try fewer keys', 'warn'); return null; }
    let res = null;
    try {
      let r = await fetch('/api/clip', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'audio/wav' }, body: built.blob });
      res = r.ok ? await r.json() : null;
    } catch (err) { res = null; }
    if (!res || !res.id) { toast("Couldn't upload the sound — check your connection", 'error'); return null; }
    return 'au:' + res.id;
  }

  let auShareCache = null;
  async function auShareData() {
    let base = serialize(true);   // a loop already goes out repeated (shareTakeOf)
    // Already a shared sound (opened from a link, or shared before): reuse it.
    if (!isLocalAu(state.videoId)) {
      if (au.kit) base.x = 1;
      return base;
    }
    let key = state.videoId + '|' + state.times.join(',') + '|' + state.layout;
    let clip = auShareCache && auShareCache.key === key ? auShareCache : null;
    if (!clip) {
      let built = auBuildShareAudio();
      let id = await uploadClip(built);
      if (!id) return null;
      clip = { key: key, id: id, times: built.times, kit: built.kit };
      auShareCache = clip;
    }
    base.id = clip.id;
    base.p = clip.times.map(function (t) { return round(t, 2); });
    if (clip.kit) base.x = 1;
    return base;
  }

  // Extra sounds for a share link: shared sounds are reused as they are, local
  // ones are uploaded (cached like the main sound). null if an upload failed.
  let extraShareCache = {};
  async function extrasShareData() {
    let ps = state.padSrc.slice();
    let xs = [];
    for (let j = 0; j < extras.length; j++) {
      let ex = extras[j];
      let keys = [];
      for (let p = 0; p < 36; p++) if (ps[p] === j + 1) keys.push(p);
      let id = ex.id;
      let times = ex.times;
      let kit = !!ex.kit;
      if (isLocalAu(ex.id)) {
        let key = ex.id + '|' + ex.times.join(',') + '|' + keys.join(',');
        let clip = extraShareCache[key];
        if (!clip) {
          let built = buildShareAudio({ buffer: ex.buffer, duration: ex.buffer.duration, times: ex.times, keys: keys, caps: null, kit: false });
          let shared = await uploadClip(built);
          if (!shared) return null;
          clip = { id: shared, times: built.times, kit: built.kit };
          extraShareCache[key] = clip;
        }
        id = clip.id;
        times = clip.times;
        kit = clip.kit;
      }
      let entry = { id: id, t: String(ex.title || '').slice(0, 120), p: times.map(function (t) { return round(t, 2); }) };
      if (kit) entry.x = 1;
      xs.push(entry);
    }
    return { ps: ps, xs: xs };
  }

  // Kit extras: each key is a slice followed by silence; stop before the next slice of the same sound.
  function extraKitCaps(ex, k) {
    let keys = [];
    for (let p = 0; p < 36; p++) if (state.padSrc[p] === k) keys.push(p);
    keys.sort(function (a, b) { return ex.times[a] - ex.times[b]; });
    let caps = {};
    keys.forEach(function (p, i) {
      let next = i + 1 < keys.length ? ex.times[keys[i + 1]] : ex.buffer.duration;
      let len = next - ex.times[p] - 0.02;
      if (len > 0.05) caps[p] = len;
    });
    return caps;
  }

  // The share data exactly as onShare posts it, without any share UI. null if it can't be built.
  async function buildShareData() {
    let data = activeKind === 'au' ? await auShareData() : serialize(true);
    if (!data) return null;
    delete data.ps;
    delete data.xs;
    if (extras.length) {
      let ext = await extrasShareData();
      if (!ext) return null;
      data.ps = ext.ps;
      data.xs = ext.xs;
    }
    return data;
  }

  /* ---------- looper: layer on top of your samppl (sound mode) ----------
     Tap Layer: the samppl loops on the audio clock (seamless, rounded to whole
     beats) and anything you play is added to the loop where you played it.
     Tap again (Done) to keep the layer; Undo drops the last one. Like a loop
     pedal / Koala's overdub, but every layer stays editable as key hits. */
  const loop = { on: false, overdub: false, startCtx: 0, len: 0, scheduled: -1, timer: null, raf: 0, layer: 1, added: 0, flash: [] };

  function loopLenMs(take) {
    if (take.loopMs) return take.loopMs;
    let beat = 60000 / (metro.bpm || 100);
    let ms = Math.max(beat, take.ms);
    let beats = Math.max(1, Math.ceil(ms / beat - 0.12));
    if (beats > 4 && beats % 4 !== 0 && (4 - beats % 4) <= 1) beats += 4 - beats % 4;   // nearly a bar: make it one
    return Math.round(beats * beat);
  }

  function loopCycleAt(ctxTime) { return Math.floor((ctxTime - loop.startCtx) / loop.len); }

  function startLoop(overdub) {
    let ctx = audioCtx();
    if (!ctx || !au.buffer || !state.take || !state.take.events.length) return;
    if (rec.status !== 'idle') finishRecording();
    if (metro.on) stopMetro();
    stopAll(true);
    state.take.loopMs = loopLenMs(state.take);
    loop.on = true;
    loop.overdub = !!overdub;
    loop.len = state.take.loopMs / 1000;
    loop.startCtx = ctx.currentTime + 0.06;
    drumsForReplay(state.take, loop.startCtx);
    loop.scheduled = -1;
    loop.layer = (state.take.layers || 1) + 1;
    loop.added = 0;
    if (!overdub) replay.on = true;
    clearInterval(loop.timer);
    loop.timer = setInterval(loopTick, 40);
    loopTick();
    cancelAnimationFrame(loop.raf);
    loop.raf = requestAnimationFrame(loopFrame);
    renderRec();
  }

  function loopTick() {
    if (!loop.on || !au.ctx) return;
    let upcoming = loopCycleAt(au.ctx.currentTime + 0.2);
    while (loop.scheduled < upcoming) { loop.scheduled++; scheduleLoopCycle(loop.scheduled); }
  }

  function scheduleLoopEvent(e, cycle) {
    let at = loop.startCtx + cycle * loop.len + e.t / 1000;
    if (at < au.ctx.currentTime - 0.003) return;
    let dur = Math.max(30, Math.min(e.d || 120, state.take.loopMs + 60));
    audioPress(e.i, { source: 'loop', dur: dur, atCtx: at });
    let delay = Math.max(0, (at - au.ctx.currentTime) * 1000);
    loop.flash.push(setTimeout(function () {
      if (!loop.on) return;
      setDown(e.i, true);
      loop.flash.push(setTimeout(function () { if (!downKeys[e.i]) setDown(e.i, false); }, Math.max(90, Math.min(dur, 400))));
    }, delay));
    if (loop.flash.length > 400) loop.flash.splice(0, 200);
  }

  function scheduleLoopCycle(cycle) {
    heardEvents(state.take).forEach(function (e) {
      if (e.t < state.take.loopMs) scheduleLoopEvent(e, cycle);
    });
  }

  function loopFrame() {
    if (!loop.on || !au.ctx) return;
    let p = ((au.ctx.currentTime - loop.startCtx) / loop.len) % 1;
    if (p < 0) p = 0;
    if (dom.takeBar) dom.takeBar.style.setProperty('--loop-p', p.toFixed(4));
    loop.raf = requestAnimationFrame(loopFrame);
  }

  // A key played while layering: remember where in the loop it was heard.
  function loopCapture(v, when) {
    let pos = ((when - loop.startCtx) % loop.len + loop.len) % loop.len;
    // Snap to beat: the new hit repeats on the loop's own 1/16 (or 1/8) grid.
    if (metro.snap) {
      let sub = (60 / (metro.bpm || 100)) * (4 / metro.snap);
      pos = Math.round(pos / sub) * sub;
      if (pos >= loop.len - 0.001) pos = 0;
    }
    v.loopEv = { i: v.pad, t: Math.round(pos * 1000), d: null, l: loop.layer };
  }

  // Its sound ended: add it to the loop (and to cycles already scheduled).
  function loopCommit(v) {
    let ev = v.loopEv;
    v.loopEv = null;
    if (!ev || !loop.on || !state.take) return;
    let end = v.stopAt && v.stopAt < au.ctx.currentTime ? v.stopAt : au.ctx.currentTime;
    ev.d = Math.max(30, Math.min(Math.round((end - v.startAt) * 1000), state.take.loopMs));
    if (state.take.events.length >= CONFIG.REC_MAX_EVENTS) return;
    state.take.events.push(ev);
    loop.added += 1;
    renderLayersSoon();
    let heardCycle = loopCycleAt(v.startAt);
    for (let c = heardCycle + 1; c <= loop.scheduled; c++) scheduleLoopEvent(ev, c);
  }

  function stopLoop() {
    if (!loop.on) return;
    let wasOverdub = loop.overdub;
    loop.on = false;
    clearInterval(loop.timer);
    cancelAnimationFrame(loop.raf);
    loop.flash.forEach(clearTimeout);
    loop.flash = [];
    // Cut the loop's own sounds, including ones already scheduled ahead.
    au.voices.slice().forEach(function (v) {
      if (v.source !== 'loop') return;
      try { v.src.stop(); } catch (err) { /* ignore */ }
      audioDropVoice(v);
    });
    // Live keys still sounding finish their layer events first.
    au.voices.slice().forEach(function (v) { if (v.loopEv) { loop.on = true; loopCommit(v); loop.on = false; } });
    if (dom.takeBar) dom.takeBar.style.removeProperty('--loop-p');
    for (let i = 0; i < 36; i++) if (!downKeys[i]) setDown(i, false);
    if (wasOverdub && state.take) {
      state.take.loop = true;
      state.take.ms = state.take.loopMs;
      if (loop.added) {
        state.take.layers = loop.layer;
        saveLayeredBeat();
        toast('Layer ' + loop.layer + ' added — tap Layer to stack another', 'ok');
      } else {
        toast('Nothing new played — the loop is unchanged');
      }
      saveSoon();
    }
    replay.on = false;
    renderLayersSoon();
  }

  function undoLayer() {
    let t = state.take;
    if (!t || !t.layers || t.layers < 2) return;
    let top = t.layers;
    pushHistory();
    t.events = t.events.filter(function (e) { return layerOf(e) !== top; });
    t.layers = top - 1;
    t.muted = takeMuted(t).filter(function (l) { return l !== top; });
    saveLayeredBeat();
    saveSoon();
    renderRec();
    renderLayersSoon();
    toast('Removed layer ' + top);
  }

  function toggleLayer() {
    if (activeKind !== 'au' || !state.take) return;
    if (loop.on && loop.overdub) { stopLoop(); renderRec(); return; }
    if (loop.on) stopLoop();
    startLoop(true);
    setInfoView('layers');
    toast('Looping — play on top, tap Done when it sounds good');
  }

  /* ---------- layers: mute, delete any layer, edit hits (piano roll) ----------
     Every hit knows its layer (e.l, 1 when missing). Muted layers stay in the
     take but are skipped wherever it plays or leaves the page (loop, replay,
     saved beats, share links). The piano roll itself is a lazy module
     (mods/layers.js) that edits take.events in place. */
  const LAYER_COLORS = ['var(--pop-pink)', 'var(--pop-cyan)', 'var(--pop-yellow)', 'var(--pop-green)', '#B79CFF', '#FF9F5A'];
  function layerColor(l) { return LAYER_COLORS[(Math.max(1, l) - 1) % LAYER_COLORS.length]; }
  function layerOf(e) { return e.l || 1; }
  function takeMuted(take) { return (take && take.muted) || []; }
  function heardEvents(take) {
    if (!take) return [];
    let m = takeMuted(take);
    return m.length ? take.events.filter(function (e) { return m.indexOf(layerOf(e)) === -1; }) : take.events;
  }
  function heardTake(take) {
    if (!take || !takeMuted(take).length) return take;
    let events = heardEvents(take);
    let ms = 0;
    events.forEach(function (e) { ms = Math.max(ms, e.t + e.d); });
    return { events: events, ms: take.loop ? take.ms : ms };
  }
  function layerCount(take) {
    if (!take) return 0;
    let n = take.layers || 1;
    take.events.forEach(function (e) { if (layerOf(e) > n) n = layerOf(e); });
    return n;
  }
  function takeBpm() { return (state.take && state.take.drums && state.take.drums.bpm) || metro.bpm || 100; }
  // What the roll shows across: the loop, or the take rounded up to a whole beat (room to move hits later).
  function takeSpan(take) {
    if (!take) return 1;
    if (take.loop && take.loopMs) return take.loopMs;
    let beat = 60000 / takeBpm();
    return Math.max(beat, Math.ceil(((take.ms || 0) + beat * 0.5) / beat) * beat);
  }

  // Undo for edits made here (roll moves, deletes, layer deletes).
  let takeHistory = [];
  function snapTake(t) {
    let s = Object.assign({}, t);
    s.events = t.events.map(function (e) { let c = { i: e.i, t: e.t, d: e.d }; if (e.l) c.l = e.l; return c; });
    s.muted = takeMuted(t).slice();
    return s;
  }
  function pushHistory() {
    let t = state.take;
    if (!t) return;
    if (!t.beatId) { let id = currentBeatId(); if (id) t.beatId = id; }  // keep editing the beat it came from
    takeHistory.push(snapTake(t));
    if (takeHistory.length > 40) takeHistory.shift();
  }
  function undoTakeEdit() {
    let s = takeHistory.pop();
    if (!s) { toast('Nothing to undo'); return; }
    if (loop.on && loop.overdub) { stopLoop(); }
    state.take = s;
    afterTakeEdit(true);
    if (state.take) setInfoView('layers');
    toast('Undone');
  }

  // Drop layers left with no hits and number the rest 1, 2, 3… again.
  function compactLayers(t) {
    if (loop.on && loop.overdub) return;          // the live layer keeps its number until Done
    let present = [];
    t.events.forEach(function (e) { let l = layerOf(e); if (present.indexOf(l) === -1) present.push(l); });
    present.sort(function (a, b) { return a - b; });
    let map = {};
    present.forEach(function (l, k) { map[l] = k + 1; });
    t.events.forEach(function (e) { let n = map[layerOf(e)]; if (n === 1) delete e.l; else e.l = n; });
    t.muted = takeMuted(t).filter(function (l) { return map[l]; }).map(function (l) { return map[l]; });
    t.layers = Math.max(1, present.length);
  }

  function afterTakeEdit(final) {
    let t = state.take;
    if (!t) return;
    if (!final) return;                            // mid-drag: the roll has already moved the hit
    compactLayers(t);
    if (!t.events.length) {
      clearTake();
      toast('Samppl cleared', '', 5000, { label: 'Undo', fn: undoTakeEdit });
      return;
    }
    if (!t.loop) {
      let ms = 0;
      t.events.forEach(function (e) { ms = Math.max(ms, e.t + e.d); });
      t.ms = ms;
    }
    saveLayeredBeat();
    saveSoon();
    renderRec();
    renderLayers();
  }

  function deleteLayer(n) {
    let t = state.take;
    if (!t) return;
    if (loop.on && loop.overdub) { stopLoop(); renderRec(); }
    pushHistory();
    t.events = t.events.filter(function (e) { return layerOf(e) !== n; });
    t.muted = takeMuted(t).filter(function (l) { return l !== n; });
    afterTakeEdit(true);
    if (state.take) toast('Deleted layer ' + n, '', 5000, { label: 'Undo', fn: undoTakeEdit });
  }

  function toggleMuteLayer(n) {
    let t = state.take;
    if (!t) return;
    let m = takeMuted(t).slice();
    let k = m.indexOf(n);
    if (k === -1) m.push(n); else m.splice(k, 1);
    t.muted = m;
    if (!loop.on) saveLayeredBeat();
    saveSoon();
    renderLayers();
  }

  /* Card tabs: Key map | Layers (once there's a samppl). */
  let infoView = 'keys';
  let roll = null;
  let rollLoading = null;
  let layersRaf = 0;
  let playheadRaf = 0;

  function hasTakeHits() { return !!(state.take && state.take.events && state.take.events.length); }

  function renderInfoTabs() {
    if (!dom.infoTabs) return;
    let has = hasTakeHits();
    dom.infoTabs.hidden = !has;
    dom.timeline.classList.toggle('has-tabs', has);
    if (!has && infoView === 'layers') setInfoView('keys');
    if (has) dom.layersCount.textContent = String(layerCount(state.take));
  }

  // Where the card's height matters (style.css "--ly-overlay"), Layers is drawn
  // over the key map's own room, starting just under the tabs.
  let lyWatch = null;
  function placeLayers() {
    let card = dom.timeline && dom.timeline.closest('.info');
    if (!card) return;
    let overlay = getComputedStyle(card).getPropertyValue('--ly-overlay').trim() === '1';
    card.classList.toggle('ly-overlay', overlay);
    if (overlay) {
      let top = dom.timeline.querySelector('.tl-top');
      let y = top.getBoundingClientRect().bottom - card.getBoundingClientRect().top + 8;
      card.style.setProperty('--ly-top', Math.round(y) + 'px');
    }
    if (!lyWatch && window.ResizeObserver) {
      let raf = 0;
      lyWatch = new ResizeObserver(function () {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(function () { placeLayers(); if (roll && infoView === 'layers') roll.render(); });
      });
      lyWatch.observe(card);
    }
  }

  function setInfoView(view) {
    if (!dom.layersPanel) return;
    if (view === 'layers' && !hasTakeHits()) view = 'keys';
    let changed = infoView !== view;
    infoView = view;
    let on = view === 'layers';
    dom.timeline.classList.toggle('show-layers', on);
    let card = dom.timeline.closest('.info');
    if (card) card.classList.toggle('show-layers', on);
    placeLayers();
    dom.layersPanel.hidden = !on;
    dom.tabKeymap.setAttribute('aria-selected', String(!on));
    dom.tabLayers.setAttribute('aria-selected', String(on));
    dom.tabKeymap.tabIndex = on ? -1 : 0;
    dom.tabLayers.tabIndex = on ? 0 : -1;
    if (on) renderLayers();
    else {
      cancelAnimationFrame(playheadRaf);
      playheadRaf = 0;
      if (changed) drawTlWave();                   // its canvas was hidden: size it again
    }
  }

  function renderLayersSoon() {
    if (infoView !== 'layers' || layersRaf) return;
    layersRaf = requestAnimationFrame(function () { layersRaf = 0; renderLayers(); });
  }

  async function renderLayers() {
    renderInfoTabs();
    if (infoView !== 'layers') return;
    renderLayerList();
    if (!roll) {
      if (!rollLoading) {
        rollLoading = loadMod('layers').then(function (m) {
          roll = m.createRoll(dom.lyRoll, rollHost);
          return roll;
        }).catch(function () {
          rollLoading = null;
          toast("Couldn't open the layers editor — check your connection", 'error');
          return null;
        });
      }
      await rollLoading;
      if (!roll || infoView !== 'layers') return;
    }
    roll.render();
    syncPlayhead();
  }

  const ICO_VOL = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 8a5 5 0 0 1 0 8"/><path d="M6 15h-2a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h2l3.5 -4.5a.8 .8 0 0 1 1.5 .5v14a.8 .8 0 0 1 -1.5 .5l-3.5 -4.5"/></svg>';
  const ICO_MUTE = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15h-2a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h2l3.5 -4.5a.8 .8 0 0 1 1.5 .5v14a.8 .8 0 0 1 -1.5 .5l-3.5 -4.5"/><path d="M16 10l4 4m0 -4l-4 4"/></svg>';
  const ICO_TRASH = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/></svg>';

  function renderLayerList() {
    let t = state.take;
    let list = dom.lyList;
    list.textContent = '';
    if (!t) return;
    let muted = takeMuted(t);
    let live = loop.on && loop.overdub ? loop.layer : 0;
    let n = Math.max(layerCount(t), live);
    for (let l = 1; l <= n; l++) {
      let hits = t.events.filter(function (e) { return layerOf(e) === l; });
      if (!hits.length && l !== live) continue;
      let keys = [];
      hits.forEach(function (e) { let k = keyLabel(e.i); if (keys.indexOf(k) === -1) keys.push(k); });
      let isMuted = muted.indexOf(l) !== -1;
      let chip = document.createElement('div');
      chip.className = 'ly-chip' + (isMuted ? ' is-muted' : '') + (l === live ? ' is-live' : '');
      chip.setAttribute('data-l', String(l));
      chip.style.setProperty('--c', layerColor(l));
      let pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'ly-pick';
      pick.setAttribute('data-act', 'pick');
      pick.setAttribute('data-tip', l === live ? 'Recording this layer now' : 'Select its hits (keys ' + keys.slice(0, 8).join(' ') + ')');
      pick.innerHTML = '<span class="ly-dot" aria-hidden="true"></span><span class="ly-name"></span><span class="ly-n"></span>';
      pick.querySelector('.ly-name').textContent = 'Layer ' + l;
      pick.querySelector('.ly-n').textContent = l === live ? 'rec' : String(hits.length);
      chip.appendChild(pick);
      if (l !== live) {
        let mute = document.createElement('button');
        mute.type = 'button';
        mute.className = 'ly-ico';
        mute.setAttribute('data-act', 'mute');
        mute.setAttribute('aria-pressed', String(isMuted));
        mute.setAttribute('aria-label', (isMuted ? 'Unmute' : 'Mute') + ' layer ' + l);
        mute.setAttribute('data-tip', isMuted ? 'Unmute' : 'Mute');
        mute.innerHTML = isMuted ? ICO_MUTE : ICO_VOL;
        let del = document.createElement('button');
        del.type = 'button';
        del.className = 'ly-ico ly-del';
        del.setAttribute('data-act', 'del');
        del.setAttribute('aria-label', 'Delete layer ' + l);
        del.setAttribute('data-tip', 'Delete layer');
        del.innerHTML = ICO_TRASH;
        chip.appendChild(mute);
        chip.appendChild(del);
      }
      list.appendChild(chip);
    }
    renderLayerFoot(roll ? roll.selectionCount() : 0);
  }

  function renderLayerFoot(n) {
    if (!dom.lyHint) return;
    let coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    dom.lyHint.textContent = n
      ? n + (n === 1 ? ' hit selected' : ' hits selected') + (coarse ? '' : ' · arrows move · Esc clears')
      : (coarse ? 'Tap a hit to hear it · drag to move · pull its edge to resize'
                : 'Drag hits to move · pull an edge to resize · drag empty space to select');
    dom.lyDelete.hidden = !n;
  }

  const rollHost = {
    take: function () { return state.take; },
    span: function () { return takeSpan(state.take); },
    beatMs: function () { return 60000 / takeBpm(); },
    stepMs: function () { return metro.snap ? (60000 / takeBpm()) * 4 / metro.snap : 0; },
    layerOf: layerOf,
    colorOf: layerColor,
    isMuted: function (l) { return takeMuted(state.take).indexOf(l) !== -1; },
    label: keyLabel,
    loopTake: function () { return !!(state.take && state.take.loop); },
    before: pushHistory,
    changed: function (final, deleted) {
      afterTakeEdit(final);
      if (deleted && state.take) toast('Deleted ' + deleted + (deleted === 1 ? ' hit' : ' hits'), '', 5000, { label: 'Undo', fn: undoTakeEdit });
    },
    selection: renderLayerFoot,
    preview: function (e) {
      if (loop.on || replay.on || rec.status !== 'idle') return;
      press(e.i, { source: 'preview', dur: Math.min(Math.max(e.d || 300, 120), 1500) });
    },
    undo: undoTakeEdit
  };

  // Where the samppl is right now, as a fraction of the roll (null when nothing plays).
  function playheadFrac() {
    let t = state.take;
    if (!t) return null;
    if (loop.on && au.ctx && loop.len) {
      let p = ((au.ctx.currentTime - loop.startCtx) / loop.len) % 1;
      return p < 0 ? p + 1 : p;
    }
    if (replay.on && replay.start) {
      let f = (now() - replay.start) / takeSpan(t);
      return f >= 0 && f <= 1 ? f : null;
    }
    return null;
  }

  function syncPlayhead() {
    if (!roll) return;
    let playing = infoView === 'layers' && (loop.on || replay.on);
    if (!playing) { cancelAnimationFrame(playheadRaf); playheadRaf = 0; roll.setPlayhead(null); return; }
    if (playheadRaf) return;
    (function tick() {
      if (!roll || infoView !== 'layers' || !(loop.on || replay.on)) { playheadRaf = 0; if (roll) roll.setPlayhead(null); return; }
      roll.setPlayhead(playheadFrac());
      playheadRaf = requestAnimationFrame(tick);
    })();
  }

  /* Beginner first: the deck shows the keys, BPM, Drums and Record. Sound
     length, 16/36 keys, Shuffle and Save keys sit behind "More" (remembered). */
  const MORE_KEY = 'samppl_more_v1';
  let showMore = false;
  function applyMore() {
    document.body.classList.toggle('is-simple', !showMore);
    if (dom.moreBtn) {
      dom.moreBtn.setAttribute('aria-expanded', String(showMore));
      dom.moreLabel.textContent = showMore ? 'Less' : 'More';
      dom.moreBtn.setAttribute('aria-label', showMore ? 'Fewer settings' : 'More settings');
    }
    fitRecRow();
  }
  function bindMore() {
    try { showMore = localStorage.getItem(MORE_KEY) === '1'; } catch (err) { showMore = false; }
    applyMore();
    if (!dom.moreBtn) return;
    dom.moreBtn.addEventListener('click', function () {
      showMore = !showMore;
      try { localStorage.setItem(MORE_KEY, showMore ? '1' : '0'); } catch (err) { /* blocked */ }
      applyMore();
    });
  }

  /* ---------- Share menu: link · video · MIDI ---------- */
  function toggleShareMenu(open) {
    if (!dom.shareMenu) return;
    let on = open === undefined ? dom.shareMenu.hidden : open;
    dom.shareMenu.hidden = !on;
    dom.shareBtn.setAttribute('aria-expanded', String(on));
    if (on) {
      dom.shareVideoSub.textContent = activeKind === 'au'
        ? '9:16 for TikTok, Reels and Stories'
        : 'A 9:16 stage to screen-record (songs stay on YouTube)';
      let first = dom.shareMenu.querySelector('.share-item');
      if (first) first.focus({ preventScroll: true });
    }
  }

  function fileTitle() { return state.videoId === STARTER_ID ? 'starter kit' : (songOnly(state.title) || state.title || 'beat'); }

  async function exportMidi() {
    let t = state.take;
    if (!t || !t.events.length) return;
    try {
      let mod = await loadMod('midi');
      let reps = t.loop && t.loopMs ? Math.max(1, Math.ceil(8000 / t.loopMs)) : 1;
      let bytes = mod.takeToMidi(t, { bpm: takeBpm(), muted: takeMuted(t), repeats: reps });
      mod.downloadBytes(bytes, mod.midiFileName(fileTitle()));
      toast('MIDI saved — drop it into your music app', 'ok');
    } catch (err) {
      toast("Couldn't make the MIDI file", 'error');
    }
  }

  function downloadBlob(blob, name) {
    let url = URL.createObjectURL(blob);
    let a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* ---------- Story Mode: a 9:16 stage of your keys; video for your own sounds ----------
     The stage (mods/story.js) mirrors the board: a key glows while it sounds.
     Recording captures the stage plus the mix (keys and drums, never the
     metronome) — only for sounds that live in the page, never YouTube/SoundCloud. */
  let story = { stage: null, mod: null, lvl: new Float32Array(36), ctl: null, timer: null, video: null, open: false };

  function cssColor(c) {
    let m = /^var\((--[a-z0-9-]+)\)$/i.exec(c || '');
    return m ? (getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || '#FF5FA8') : (c || '#FF5FA8');
  }

  const storyHost = {
    // A vertical video reads best with a few big pads: with a samppl that uses
    // 16 keys or fewer, show just those keys, 4 to a row; otherwise the board.
    rows: function () {
      let full = LAYOUTS[state.layout].map(function (row) { return row.split('').map(function (ch) { return CANON.indexOf(ch); }); });
      if (!hasTakeHits()) return full;
      let order = [].concat.apply([], full);
      let used = [];
      state.take.events.forEach(function (e) { if (used.indexOf(e.i) === -1) used.push(e.i); });
      if (used.length > 16) return full;
      used.sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); });
      let cols = used.length <= 4 ? used.length : used.length <= 9 ? 3 : 4;
      let rows = [];
      for (let k = 0; k < used.length; k += cols) rows.push(used.slice(k, k + cols));
      return rows;
    },
    label: function (i) {
      let p = padEls[i];
      let nm = p && p.name ? p.name.textContent : '';
      return nm || keyLabel(i);
    },
    color: function (i) {
      let p = padEls[i];
      return cssColor(p ? p.el.style.getPropertyValue('--c') : padColor(i));
    },
    level: function (i) {
      let p = padEls[i];
      let on = !!(p && (p.el.classList.contains('is-on') || p.el.classList.contains('is-down')));
      let v = on ? 1 : story.lvl[i] * 0.86;
      story.lvl[i] = v < 0.02 ? 0 : v;
      return story.lvl[i];
    },
    title: function () { return state.videoId === STARTER_ID ? 'Starter kit · lo-fi keys' : (cleanTitle(state.title) || 'samppl'); },
    handle: function () { return signedIn() ? '@' + auth.user.username : ''; },
    progress: function () { return playheadFrac(); }
  };

  async function openStory() {
    toggleShareMenu(false);
    try { story.mod = story.mod || await loadMod('story'); } catch (err) { toast("Couldn't open Story Mode — check your connection", 'error'); return; }
    if (!story.stage) {
      story.stage = story.mod.createStage(dom.storyCanvas, storyHost);
      bindStoryCanvas();
    }
    story.open = true;
    dom.story.hidden = false;
    document.body.classList.add('story-open');
    let own = activeKind === 'au';
    dom.storyRec.hidden = !own;
    dom.storyDone.hidden = true;
    dom.storyRecLabel.textContent = 'Record video';
    dom.storyHelp.textContent = own
      ? (hasTakeHits() ? 'Record video plays your samppl and saves it as a 9:16 video.' : 'Press Record video, then play your keys. Press it again to stop.')
      : 'Songs play through YouTube, so they can\'t be recorded here. Play your keys and use your phone\'s screen recorder.';
    story.stage.start();
    dom.storyClose.focus({ preventScroll: true });
  }

  function closeStory() {
    if (!story.open) return;
    if (story.ctl) finishStoryRec(true);
    story.open = false;
    dom.story.hidden = true;
    document.body.classList.remove('story-open');
    if (story.stage) story.stage.stop();
    if (dom.shareBtn) dom.shareBtn.focus({ preventScroll: true });
  }

  function bindStoryCanvas() {
    let cv = dom.storyCanvas;
    cv.addEventListener('pointerdown', function (e) {
      let r = cv.getBoundingClientRect();
      let i = story.stage.padAt(e.clientX - r.left, e.clientY - r.top);
      if (i < 0 || !isActive(i)) return;
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      startPointerPad(e.pointerId, i);
    });
    function up(e) {
      let i = downPointers[e.pointerId];
      if (i === undefined) return;
      delete downPointers[e.pointerId];
      setDown(i, false);
      liveRelease(i);
    }
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  async function storyRecord() {
    if (story.ctl) { finishStoryRec(); return; }
    if (activeKind !== 'au') return;
    let ctx = audioCtx();
    if (!ctx || !au.comp || !window.MediaRecorder || !dom.storyCanvas.captureStream) { toast("This browser can't record video", 'error'); return; }
    if (!au.recDest) { au.recDest = ctx.createMediaStreamDestination(); au.comp.connect(au.recDest); }
    stopReplay(true);
    try {
      story.ctl = story.mod.startVideoRecording(dom.storyCanvas, au.recDest.stream, { fps: 30, maxMs: 62000 });
    } catch (err) { story.ctl = null; toast("Couldn't start the video", 'error'); return; }
    dom.storyDone.hidden = true;
    dom.storyRec.classList.add('is-rec');
    dom.storyRecLabel.textContent = 'Stop';
    if (hasTakeHits()) {
      let t = state.take;
      let len = t.loop && t.loopMs ? Math.max(2, Math.ceil(10000 / t.loopMs)) * t.loopMs : (t.ms || 0) + 400;
      len = Math.min(len, 60000);
      dom.storyHelp.textContent = 'Recording your samppl…';
      setTimeout(function () {
        if (!story.ctl) return;
        if (t.loop) startLoop(false); else audioPlayTake();
        renderRec();
      }, 450);
      story.timer = setTimeout(function () { finishStoryRec(); }, 450 + len + 700);
    } else {
      dom.storyHelp.textContent = 'Recording — play your keys, then press Stop.';
    }
  }

  async function finishStoryRec(quiet) {
    clearTimeout(story.timer);
    let ctl = story.ctl;
    story.ctl = null;
    if (!ctl) return;
    stopReplay(true);
    dom.storyRec.classList.remove('is-rec');
    dom.storyRecLabel.textContent = 'Record again';
    let res = null;
    try { res = await ctl.stop(); } catch (err) { res = null; }
    if (quiet) return;
    if (!res || !res.blob || !res.blob.size) { dom.storyHelp.textContent = "That didn't record — try again."; return; }
    story.video = { blob: res.blob, name: story.mod.videoFileName(fileTitle(), res.ext), mime: res.mime };
    let file = null;
    try { file = new File([res.blob], story.video.name, { type: res.mime }); } catch (err) { file = null; }
    let canShare = !!(file && navigator.canShare && navigator.share && IS_TOUCH && navigator.canShare({ files: [file] }));
    story.video.file = file;
    dom.storyShare.hidden = !canShare;
    dom.storyDone.hidden = false;
    dom.storyHelp.textContent = 'Your video is ready (' + (res.ext === 'mp4' ? 'MP4' : 'WebM') + ').';
  }

  /* ---------- Daily Samppl: one sound a day, everyone's samppls on a board ----------
     The board itself is a lazy module (mods/daily.js); this is what it can ask
     the app to do. The Worker (GET /api/daily) says which sound is today's. */
  const DAILY_SEEN_KEY = 'samppl_daily_seen';
  let daily = { sheet: null, last: null };

  function dailyTrackLayout(d, extra) {
    let raw = Object.assign({ v: 2, id: d.track.id, t: d.track.title, n: d.track.n === 16 ? 16 : 36, l: 0 }, extra || {});
    if (!Array.isArray(raw.p) || raw.p.length !== 36) raw.p = new Array(36).fill(0);
    return normalizeLayout(raw);
  }

  // Load a layout (today's sound, or a samppl from the board) like a saved beat.
  function openDailyLayout(L, play) {
    if (!started) { toast('Warming up — one second', 'warn'); return; }
    if (kindOf(L.videoId) === 'yt') ensureHiddenYtVoices();
    stopReplay(true);
    stopAll(true);
    if (rec.status !== 'idle') { rec.status = 'idle'; clearTimeout(rec.timer); clearInterval(rec.clock); }
    state.layout = L.layout;
    state.length = L.length;
    renderSegs();
    let same = L.videoId === state.videoId && state.duration;
    if (same) {
      if (L.hasTimes) state.times = L.times.map(function (t) { return round(clamp(t, 0, Math.max(0, state.duration - 0.2)), 2); });
      state.take = L.take || null;
      takeHistory = [];
      renderBoard();
      renderTimeline();
      renderRec();
      syncEditor();
      saveSoon();
      if (L.take && play) setTimeout(playTake, 300);
    } else {
      if (L.hasTimes) {
        // Restore the poster's key times; the samppl plays once the sound is ready.
        pendingLayout = L;
        autoPlayTake = !!(L.take && play);
      } else {
        // The sound's own key layout (e.g. the starter kit's).
        pendingLayout = null;
        autoPlayTake = false;
      }
      if (!L.hasTimes && L.take) {
        // No key times to restore: load the sound, then put the samppl on once it's ready.
        let take = L.take;
        let want = L.videoId;
        let wait = setInterval(function () {
          if (state.videoId !== want) { clearInterval(wait); return; }
          if (!state.duration) return;
          clearInterval(wait);
          state.take = take;
          takeHistory = [];
          renderRec();
          saveSoon();
          if (play) setTimeout(playTake, 300);
        }, 150);
        setTimeout(function () { clearInterval(wait); }, 20000);
      }
      renderBoard();
      loadSong(L.videoId, L.title);
    }
  }

  const dailyHost = {
    fetchDaily: async function () {
      let r = await api('GET', '/api/daily');
      if (!r.ok || !r.data || !r.data.track) throw new Error('daily');
      daily.last = r.data;
      markDailySeen(r.data);
      return r.data;
    },
    fire: async function (id) {
      let r = await api('POST', '/api/daily/flips/' + id + '/fire');
      if (!r.ok) throw new Error('fire');
      return r.data;
    },
    report: async function (id) {
      let r = await api('POST', '/api/daily/flips/' + id + '/report');
      if (!r.ok) throw new Error('report');
      return r.data;
    },
    remove: async function (id) {
      let r = await api('DELETE', '/api/daily/flips/' + id);
      if (!r.ok) throw new Error('remove');
      return r.data;
    },
    postState: function () {
      let d = daily.last;
      if (!hasTakeHits()) return { ok: false, reason: 'no-take' };
      if (d && state.videoId !== d.track.id) return { ok: false, reason: 'other-track' };
      if (!signedIn()) return { ok: false, reason: 'signin' };
      return { ok: true, reason: '' };
    },
    post: async function () {
      if (!hasTakeHits()) return { error: 'invalid' };
      let s = serialize(true);
      let body = { data: { k: s.k, p: s.p, n: s.n, l: s.l } };
      if (s.le) body.data.le = s.le;
      if (s.dr) body.data.dr = s.dr;
      let r = await api('POST', '/api/daily/flips', body);
      if (r.ok && r.data && r.data.id) return { id: r.data.id };
      if (r.status === 0) return { error: 'network' };
      if (r.status === 401) return { error: 'signin' };
      if (r.status === 429) return { error: 'limit' };
      return { error: (r.data && r.data.error) || 'invalid' };
    },
    playTrack: function (d) {
      let L = dailyTrackLayout(d, Array.isArray(d.track.p) && d.track.p.length === 36 ? { p: d.track.p } : null);
      if (!L) return;
      L.hasTimes = Array.isArray(d.track.p) && d.track.p.length === 36;
      L.take = null;
      if (d.track.bpm) setMetroBpm(d.track.bpm);
      if (L.videoId === state.videoId && state.duration && !L.hasTimes) { toast('Today\'s sound is on your keys — record a samppl, then post it', 'ok'); return; }
      openDailyLayout(L, false);
      toast('Daily Samppl #' + d.num + ' — record a samppl, then post it from Daily', 'ok', 5000);
    },
    playFlip: function (f, d) {
      let L = dailyTrackLayout(d, f.data);
      if (!L || !L.take) { toast("That samppl couldn't be read", 'error'); return; }
      L.hasTimes = Array.isArray(f.data && f.data.p) && f.data.p.length === 36 && f.data.p.some(function (t) { return t > 0; });
      shareBy = f.by || null;
      openDailyLayout(L, true);
    },
    remixFlip: function (f, d) {
      dailyHost.playFlip(f, d);
      remixPending = true;     // once it has played: "your turn — play over it"
    },
    signIn: function () { openAuth(); },
    handle: function () { return signedIn() ? auth.user.username : ''; },
    onClose: function () { if (dom.dailyBtn) dom.dailyBtn.focus({ preventScroll: true }); }
  };

  async function openDaily() {
    toggleShareMenu(false);
    try {
      let mod = await loadMod('daily');
      if (!daily.sheet) daily.sheet = mod.createDailySheet(dailyHost);
      daily.sheet.open();
    } catch (err) {
      toast("Couldn't open Daily Samppl — check your connection", 'error');
    }
  }

  // The topbar button shows today's number and a dot until you've looked today.
  function markDailySeen(d) {
    if (!d || !dom.dailyBtn) return;
    dom.dailyNum.textContent = '#' + d.num;
    try { localStorage.setItem(DAILY_SEEN_KEY, d.day); } catch (err) { /* blocked */ }
    dom.dailyDot.hidden = true;
  }
  async function peekDaily() {
    if (!dom.dailyBtn) return;
    let r = await api('GET', '/api/daily');
    if (!r.ok || !r.data || !r.data.track) { dom.dailyBtn.hidden = true; return; }   // no backend (static hosting): no Daily
    daily.last = r.data;
    dom.dailyNum.textContent = '#' + r.data.num;
    let seen = '';
    try { seen = localStorage.getItem(DAILY_SEEN_KEY) || ''; } catch (err) { seen = ''; }
    dom.dailyDot.hidden = seen === r.data.day;
  }

  function bindShareAndStory() {
    if (dom.dailyBtn) {
      dom.dailyBtn.addEventListener('click', openDaily);
      setTimeout(peekDaily, 1500);
    }
    if (!dom.shareMenu) return;
    dom.shareLinkItem.addEventListener('click', function () { toggleShareMenu(false); shareLink(); });
    dom.shareVideoItem.addEventListener('click', openStory);
    dom.shareMidiItem.addEventListener('click', function () { toggleShareMenu(false); exportMidi(); });
    document.addEventListener('pointerdown', function (e) {
      if (dom.shareMenu.hidden) return;
      if (dom.shareMenu.contains(e.target) || dom.shareBtn.contains(e.target)) return;
      toggleShareMenu(false);
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (story.open) { e.preventDefault(); e.stopPropagation(); closeStory(); return; }
      if (!dom.shareMenu.hidden) { e.preventDefault(); e.stopPropagation(); toggleShareMenu(false); dom.shareBtn.focus(); }
    }, true);
    [dom.takeLayer, dom.recBtn].forEach(function (b) { if (b) b.addEventListener('click', function () { b.classList.remove('is-nudge'); }); });
    dom.storyClose.addEventListener('click', closeStory);
    dom.storyRec.addEventListener('click', storyRecord);
    dom.storySave.addEventListener('click', function () { if (story.video) downloadBlob(story.video.blob, story.video.name); });
    dom.storyShare.addEventListener('click', async function () {
      if (!story.video || !story.video.file) return;
      try { await navigator.share({ files: [story.video.file], title: 'samppl' }); } catch (err) { /* cancelled */ }
    });
  }

  function bindLayerEvents() {
    if (!dom.infoTabs) return;
    dom.tabKeymap.addEventListener('click', function () { setInfoView('keys'); });
    dom.tabLayers.addEventListener('click', function () { setInfoView('layers'); });
    dom.infoTabs.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      setInfoView(infoView === 'layers' ? 'keys' : 'layers');
      (infoView === 'layers' ? dom.tabLayers : dom.tabKeymap).focus();
    });
    dom.lyList.addEventListener('click', function (e) {
      let btn = e.target.closest('button[data-act]');
      let chip = e.target.closest('.ly-chip');
      if (!btn || !chip) return;
      let l = Number(chip.getAttribute('data-l'));
      let act = btn.getAttribute('data-act');
      if (act === 'del') deleteLayer(l);
      else if (act === 'mute') toggleMuteLayer(l);
      else if (act === 'pick' && roll) { roll.selectLayer(l); dom.lyRoll.focus({ preventScroll: true }); }
    });
    dom.lyDelete.addEventListener('click', function () { if (roll) roll.deleteSelected(); });
  }

  // A looped samppl plays (and shares) as its loop repeated, ~16 s or more.
  function expandTake(take) {
    if (!take || !take.loop || !take.loopMs) return heardTake(take);
    let len = take.loopMs;
    let heard = heardEvents(take);
    let reps = Math.max(2, Math.ceil(16000 / len));
    reps = Math.min(reps, Math.max(1, Math.floor(CONFIG.REC_MAX_MS / len)));
    reps = Math.min(reps, Math.max(1, Math.floor(CONFIG.REC_MAX_EVENTS / Math.max(1, heard.length))));
    let events = [];
    for (let r = 0; r < reps; r++) heard.forEach(function (e) { let c = { i: e.i, t: e.t + r * len, d: e.d }; if (e.l) c.l = e.l; events.push(c); });
    return { events: events, ms: reps * len };
  }

  // The take as it leaves the page (share links): heard layers only, loops repeated.
  function shareTakeOf(take) { return take.loop ? expandTake(take) : heardTake(take); }
  function layerString(events) { return events.map(function (e) { return Math.min(35, layerOf(e)).toString(36); }).join(''); }

  // Keep one saved samppl per layering session, updated as layers change.
  function saveLayeredBeat() {
    let full = expandTake(state.take);
    let list = readBeats();
    let b = state.take.beatId ? list.find(function (x) { return x.id === state.take.beatId; }) : null;
    if (b) {
      b.take = encodeTake(full);
      b.ms = full.ms;
      b.hits = full.events.length;
      b.at = Date.now();
      b.synced = false;
      writeBeats(list);
      renderBeatsCount();
    } else {
      let id = addBeat(full);
      if (id) state.take.beatId = id;
    }
  }

  /* ---------------------------------------------------------------------
     RECORD / REPLAY
     A beat is a list of key events — never audio. Replaying it just sends
     the same play/seek/pause commands to YouTube's player, ahead of time
     where possible so voices are parked before each hit lands.
  --------------------------------------------------------------------- */
  function toggleRec() {
    if (activeKind === 'none') { nudgeSource(); return; }
    if (loop.on) { stopLoop(); renderRec(); }
    if (rec.status === 'idle') {
      if (!state.duration) { toast('Wait for the song to load', 'warn'); return; }
      if (activeKind === 'yt') ensureHiddenYtVoices();
      stopReplay(true);
      rec.status = 'armed';
      rec.events = [];
      renderRec();
      toast('Recording starts on your first key');
    } else if (rec.status === 'armed') {
      rec.status = 'idle';
      renderRec();
    } else {
      finishRecording();
    }
  }

  function recordPress(slot, padIndex) {
    if (rec.status === 'armed') {
      rec.status = 'rec';
      rec.start = now();
      rec.clock = setInterval(renderRecClock, 100);
      rec.timer = setTimeout(finishRecording, CONFIG.REC_MAX_MS);
      renderRec();
    }
    if (rec.events.length >= CONFIG.REC_MAX_EVENTS) { finishRecording(); return; }
    // t and d are filled in when the sound starts and stops (onVoiceSounding,
    // closeRecEvent), so the beat stores what was heard.
    let ev = { i: padIndex, t: null, d: null };
    rec.events.push(ev);
    slot.recEvent = ev;
  }

  function closeRecEvent(slot) {
    let ev = slot.recEvent;
    slot.recEvent = null;
    if (!ev || ev.d !== null || ev.t === null) return; // never sounded: nothing was heard
    ev.d = Math.max(30, Math.round(now() - rec.start - ev.t));
  }

  function finishRecording() {
    if (rec.status !== 'rec') { rec.status = 'idle'; renderRec(); return; }
    clearTimeout(rec.timer);
    clearInterval(rec.clock);
    slots.forEach(closeRecEvent);
    au.voices.forEach(closeRecEvent);
    let events = rec.events.filter(function (e) { return e.t !== null && e.d !== null; });
    rec.status = 'idle';
    rec.events = [];
    if (!events.length) { renderRec(); return; }
    // Start the beat at the first sound you heard.
    let first = Math.min.apply(null, events.map(function (e) { return e.t; }));
    events.forEach(function (e) { e.t -= first; });
    let ms = 0;
    events.forEach(function (e) { ms = Math.max(ms, e.t + e.d); });
    state.take = { events: events, ms: ms };
    takeHistory = [];
    let drums = drumsAtWall(rec.start + first);
    if (drums) state.take.drums = drums;
    renderRec();
    setInfoView('layers');
    saveSoon();
    let savedId = addBeat(state.take);
    if (savedId) {
      state.take.beatId = savedId;
      if (!maybeNudge()) toast('Saved to My samppls', 'ok', 3200, { label: 'Open', fn: function () { openBeats('beats'); } });
    }
    else toast('Samppl ready — play it back or share it', 'ok');
  }

  function clearTake() {
    stopReplay(true);
    state.take = null;
    renderRec();
    saveSoon();
  }

  function playTake() {
    if (!state.take || !state.take.events.length) return;
    if (replay.on) { stopReplay(); return; }
    if (!readyToPlay()) return;
    if (activeKind === 'au') {
      if (loop.on) { stopReplay(); renderRec(); return; }
      if (state.take.loop) { startLoop(false); return; }
      audioPlayTake();
      return;
    }
    if (rec.status !== 'idle') finishRecording();
    if (metro.on) stopMetro();
    if (groove.on) stopDrums();
    stopAll(true);
    replay.on = true;
    replay.events = heardEvents(state.take).slice().sort(function (a, b) { return a.t - b.t; });
    if (!replay.events.length) { replay.on = false; toast('Every layer is muted'); renderRec(); return; }
    replay.idx = 0;
    stopClusterWarmup();
    stopWarmCycle();
    // Make sure no voice (especially V0 from initial unlock) is still playing in the background.
    slots.forEach(function (s) {
      if (s.awaitingUnlock) finishUnlock(s.index, true);
      if (s.activePad === null && s.player && s.ready) {
        try {
          s.player.pauseVideo();
          if (!(loadMuted && s.index === 0)) s.player.unMute();
          s.player.setVolume(100);
        } catch (err) { /* ignore */ }
      }
    });
    finishLoader(true);
    renderRec();

    if (activeKind === 'yt') ensureHiddenYtVoices();

    function beginPreRoll() {
      if (!replay.on) return;
      // Pre-roll: pick the first distinct pads of the beat (up to voice count).
      let voices = replayVoices();
      let firstPads = [];
      replay.events.forEach(function (e) {
        if (firstPads.length < voices.length && firstPads.indexOf(e.i) === -1 && !extraOf(e.i)) firstPads.push(e.i);
      });
      // Assign each voice to a firstPad it already buffers or owns (preferring
      // exact home voice first so each cluster stays on its own buffered voice).
      let assigned = {};
      let usedPads = {};
      voices.forEach(function (s) {
        for (let f = 0; f < firstPads.length; f++) {
          let pad = firstPads[f];
          if (usedPads[pad]) continue;
          if (padAffinity[pad] === s.index) {
            assigned[s.index] = pad;
            usedPads[pad] = true;
            break;
          }
        }
      });
      voices.forEach(function (s) {
        if (assigned[s.index] !== undefined) return;
        for (let f = 0; f < firstPads.length; f++) {
          let pad = firstPads[f];
          if (usedPads[pad]) continue;
          if (slotHasBuffered(s, state.times[pad])) {
            assigned[s.index] = pad;
            usedPads[pad] = true;
            break;
          }
        }
      });
      let primeQueue = [];
      let allClean = true;
      voices.forEach(function (s, k) {
        let pad = assigned[s.index];
        if (pad === undefined) {
          for (let f = 0; f < firstPads.length; f++) {
            if (!usedPads[firstPads[f]]) { pad = firstPads[f]; usedPads[pad] = true; break; }
          }
          // Don't waste extra unused voices re-seeking onto duplicate spots if
          // every firstPad is already assigned to another voice.
          if (pad === undefined) return;
        }
        let ps = -1;
        try { ps = s.player.getPlayerState(); } catch (err) { ps = -1; }
        let t = state.times[pad] || 0;
        let needPrime = (ps === 5 || ps === -1) || (activeKind === 'yt' && !slotHasBuffered(s, t));
        if (needPrime) {
          allClean = false;
          // If later hits on this voice jump backward within 16s of t, warm from
          // the earliest hit in that cluster so forward read-ahead covers them all.
          let warmStart = t;
          replay.events.forEach(function (ev) {
            if (extraOf(ev.i)) return;
            let et = state.times[ev.i] || 0;
            if (padAffinity[ev.i] === s.index && et < warmStart && t - et <= 16) warmStart = et;
          });
          primeQueue.push({ slot: s, pad: pad, warmStart: Math.max(0, warmStart - 0.5) });
        } else {
          let alreadyParked = s.parkedClean && s.parkedPad === pad && Math.abs(s.parkedTime - t) < 0.05;
          if (!alreadyParked) {
            allClean = false;
            parkSlot(s.index, t, pad);
          }
        }
      });

      // Run cold voice primes with bounded concurrency (1 on phone/slow, 2 on desktop)
      // so concurrent YouTube iframes don't choke each other into ps = -1.
      let priming = primeQueue.length;
      let primeInFlight = 0;
      let maxPrimeConc = (isSlowMode() || IS_TOUCH || IS_IOS) ? 1 : 2;
      function pumpPrime() {
        if (!replay.on) return;
        while (primeInFlight < maxPrimeConc && primeQueue.length) {
          let item = primeQueue.shift();
          primeInFlight += 1;
          primeVoice(item.slot, item.pad, item.warmStart, function () {
            primeInFlight = Math.max(0, primeInFlight - 1);
            priming = Math.max(0, priming - 1);
            pumpPrime();
          });
        }
      }
      pumpPrime();

      replay.events.forEach(function (e) { e.fired = false; });
      // Count in: quick 320ms settle when every voice is already warmed & parked,
      // otherwise wait for parks/priming (capped so replay never hangs).
      let begun = now();
      let minWait = allClean ? 320 : 850;
      let maxPrimeWait = (isSlowMode() || IS_TOUCH) ? 6500 : 4800;
      (function waitReady() {
        if (!replay.on) return;
        let waited = now() - begun;
        if (waited < minWait || (priming > 0 && waited < maxPrimeWait)) {
          replay.timer = setTimeout(waitReady, 50);
          return;
        }
        // Start the clock slightly "before zero" so early hits can be pressed
        // ahead of time to land on the beat.
        replay.start = now() + CONFIG.MAX_LEAD_MS;
        // Audio-clock time of replay t=0, so extra keys land exactly on their events.
        let rctx = extras.length ? audioCtx() : null;
        replay.ctx0 = rctx ? rctx.currentTime + CONFIG.MAX_LEAD_MS / 1000 : 0;
        replayTick();
      })();
    }

    // If hidden voices were created lazily just now, wait briefly for them to come up.
    if (activeKind === 'yt') {
      let waitStart = now();
      (function waitVoices() {
        if (!replay.on) return;
        let targetHidden = Math.max(1, voiceBudget() - 1);
        let readyHidden = slots.filter(function (s) { return s.index !== 0 && s.ready && !s.failed; }).length;
        let waited = now() - waitStart;
        if (readyHidden >= targetHidden || (readyHidden >= 2 && waited > 1200) || waited > 3500) {
          beginPreRoll();
          return;
        }
        replay.timer = setTimeout(waitVoices, 50);
      })();
    } else {
      beginPreRoll();
    }
  }

  // Play a cold voice silently at warmStart until it's genuinely running & buffered,
  // then pause and park cleanly at pad so its first hit isn't a cold stall.
  function primeVoice(s, pad, warmStart, done) {
    let parkT = state.times[pad] || 0;
    let startT = (typeof warmStart === 'number' && isFinite(warmStart)) ? warmStart : parkT;
    let began = now();
    let timeoutMs = (isSlowMode() || IS_TOUCH) ? 4800 : 3400;
    let dwellMs = (isSlowMode() || IS_TOUCH) ? 380 : 220;
    let nudges = 0;
    let lastNudgeAt = 0;
    try {
      startPlayerAt(s, startT, { muted: true });
    } catch (err) { /* ignore */ }
    (function check() {
      if (!replay.on) { done(); return; }
      let ps = -1;
      try { ps = s.player.getPlayerState(); } catch (err) { ps = -1; }
      let running = ps === 1;
      if (!running && (ps === -1 || ps === 5 || ps === 2) && now() - began > 420 && nudges < 3 && now() - lastNudgeAt > 650) {
        nudges += 1;
        lastNudgeAt = now();
        try {
          s.player.mute();
          if ((ps === -1 || ps === 5) && !s.primed && state.videoId && nudges >= 2) {
            s.player.loadVideoById({ videoId: state.videoId, startSeconds: startT });
            s.player.__startId = state.videoId;
          } else {
            if (ps === -1 || ps === 5) s.player.seekTo(startT, true);
            s.player.playVideo();
          }
        } catch (err) { /* ignore */ }
      }
      if (!running && now() - began < timeoutMs) { setTimeout(check, 80); return; }
      setTimeout(function () {
        if (running) {
          s.primed = true;
          let loadedEnd = startT + 18;
          try {
            let f = s.player.getVideoLoadedFraction ? s.player.getVideoLoadedFraction() : 0;
            if (f > 0 && state.duration) loadedEnd = Math.max(loadedEnd, f * state.duration);
          } catch (err) { /* ignore */ }
          noteBuffered(s, startT, loadedEnd);
        }
        if (s.activePad === null) {
          try { s.player.pauseVideo(); } catch (err) { /* ignore */ }
          parkSlot(s.index, parkT, pad);
        }
        try { s.player.unMute(); s.player.setVolume(100); } catch (err) { /* ignore */ }
        setTimeout(done, 350);
      }, running ? dwellMs : 0);
    })();
  }

  /* How long a replayed hit takes to become audible, learned per voice as
     it plays. It differs a lot: the visible player starts a parked spot in
     ~20 ms, the hidden ones take ~280 ms, and anything that has to seek is
     slower. Playback picks the voice ahead of time and presses that much
     early, so each sound lands when it was heard during recording. */
  // Learned per source: YouTube and SoundCloud players start at different speeds.
  const LATENCY_KEY = 'ytkeys_latency_v2';
  const latencies = { yt: [], sc: [] };
  for (let v = 0; v < CONFIG.VOICES; v++) {
    latencies.yt.push({ w: v === 0 ? 30 : 280, c: 300 });
    latencies.sc.push({ w: 60, c: 300 }); // warmed spots start in ~40-60 ms
  }
  // Delays depend on the device and connection, so remember what we learned.
  try {
    let saved = JSON.parse(localStorage.getItem(LATENCY_KEY) || 'null');
    ['yt', 'sc'].forEach(function (k) {
      if (saved && Array.isArray(saved[k])) saved[k].forEach(function (v, i) {
        if (latencies[k][i] && v && v.w > 0 && v.w < 1000 && v.c > 0 && v.c < 1000) latencies[k][i] = { w: v.w, c: v.c };
      });
    });
  } catch (err) { /* defaults are fine */ }
  let latencySaveTimer = null;

  function lat() { return latencies[activeKind]; }

  function learnLatency(slot, ms) {
    let table = lat();
    if (!(ms > 0 && ms < 2000) || !table[slot.index]) return;
    let key = slot.warmHit ? 'w' : 'c';
    table[slot.index][key] = Math.round(table[slot.index][key] * 0.6 + ms * 0.4);
    clearTimeout(latencySaveTimer);
    latencySaveTimer = setTimeout(function () {
      try { localStorage.setItem(LATENCY_KEY, JSON.stringify(latencies)); } catch (err) { /* ignore */ }
    }, 1000);
  }

  /* On desktop (5 voices), replay uses the 4 hidden voices (V1..V4) for steady
     latency; on phones/slow mode (3 voices), V0 owns Cluster 0 so replay uses
     all 3 voices (V0+V1+V2) with per-voice learned lead times. */
  function replayVoices() {
    if (activeKind !== 'yt') return usableSlots();
    let usable = usableSlots();
    if (voiceBudget() <= 3) return usable;
    let hidden = usable.filter(function (s) { return s.index !== 0; });
    return hidden.length >= 3 ? hidden : usable;
  }

  function predictHit(e, reserved) {
    let t = state.times[e.i];
    let voices = replayVoices();
    let free = voices.filter(function (s) { return s.activePad === null; });
    let parked = null;
    free.forEach(function (s) {
      if (!parked && s.parkedClean && s.parkedPad === e.i && Math.abs(s.parkedTime - t) < 0.05) parked = s;
    });
    if (parked) {
      let warm = now() - (parked.parkedAt || 0) > CONFIG.WARM_PARK_MS;
      return { slot: parked.index, lead: Math.min(CONFIG.MAX_LEAD_MS, lat()[parked.index][warm ? 'w' : 'c']) };
    }
    // Prefer a free replay voice that already buffers this spot or is its home voice.
    let home = padAffinity[e.i];
    let pick = null;
    free.forEach(function (s) {
      if (reserved && reserved[s.index]) return;
      if (slotHasBuffered(s, t) && (!pick || s.index === home)) pick = s;
    });
    if (!pick) {
      free.forEach(function (s) {
        if (!pick && !(reserved && reserved[s.index]) && s.index === home) pick = s;
      });
    }
    if (!pick) {
      free.forEach(function (s) { if (!pick && !(reserved && reserved[s.index])) pick = s; });
    }
    if (!pick && free.length) pick = free[0];
    if (pick) {
      let buffered = slotHasBuffered(pick, t);
      return { slot: pick.index, lead: Math.min(CONFIG.MAX_LEAD_MS, lat()[pick.index][buffered ? 'w' : 'c']) };
    }
    return { slot: undefined, lead: 300 };
  }

  function replayTick() {
    if (!replay.on) return;
    let elapsed = now() - replay.start;
    let events = replay.events;
    for (let k = replay.idx; k < events.length; k++) {
      let e = events[k];
      if (e.t - CONFIG.MAX_LEAD_MS > elapsed) break;
      if (e.fired) continue;
      if (extraOf(e.i)) {
        // Extra keys need no YouTube voice: schedule them on the audio clock at their exact time.
        e.fired = true;
        audioPress(e.i, { source: 'replay', dur: e.d, atCtx: replay.ctx0 + e.t / 1000 });
        flashDown(e.i, e.d, Math.max(0, e.t - elapsed));
        continue;
      }
      let reserved = reservedVoices(elapsed);
      let hit = predictHit(e, reserved);
      if (e.t - hit.lead > elapsed) continue;
      e.fired = true;
      press(e.i, { source: 'replay', dur: e.d, reserved: reserved, slotIndex: hit.slot });
      flashDown(e.i, e.d, hit.lead);
    }
    while (replay.idx < events.length && events[replay.idx].fired) replay.idx++;
    lookAhead(elapsed);
    if (replay.idx >= events.length && elapsed > state.take.ms + 200) {
      stopReplay();
      toast('Your turn — hold any key to play', 'ok');
      return;
    }
    replay.timer = setTimeout(replayTick, 12);
  }

  // Voices already parked for a hit coming up soon: don't grab them early.
  function reservedVoices(elapsed) {
    let upcoming = {};
    for (let k = replay.idx; k < replay.events.length; k++) {
      let e = replay.events[k];
      if (e.t > elapsed + CONFIG.LOOKAHEAD_MS) break;
      if (e.fired) continue;
      upcoming[e.i] = true;
    }
    let reserved = {};
    slots.forEach(function (s) {
      if (s.activePad === null && s.parkedClean && upcoming[s.parkedPad]) reserved[s.index] = true;
    });
    return reserved;
  }

  function lookAhead(elapsed) {
    let needed = [];
    let neededTime = {};
    for (let k = replay.idx; k < replay.events.length; k++) {
      let e = replay.events[k];
      if (e.t > elapsed + CONFIG.LOOKAHEAD_MS) break;
      if (e.fired || extraOf(e.i)) continue;
      if (needed.indexOf(e.i) === -1) {
        needed.push(e.i);
        neededTime[e.i] = e.t;
      }
    }
    if (!needed.length) return;
    let voices = replayVoices();
    let covered = {};
    voices.forEach(function (s) {
      if (s.activePad === null && s.parkedClean && s.parkedPad !== null) covered[s.parkedPad] = s.index;
    });
    needed.forEach(function (pad) {
      if (covered[pad] !== undefined) return;
      let t = state.times[pad] || 0;
      let home = padAffinity[pad];
      // If this pad's home voice already buffers it and is merely finishing a
      // brief hit while we still have > 900ms before this hit is due, wait for
      // the home voice instead of pulling another cluster's voice off its buffer.
      let homeSlot = voices.find(function (s) { return s.index === home; });
      if (homeSlot && homeSlot.activePad !== null && slotHasBuffered(homeSlot, t) && (neededTime[pad] - elapsed) > 900) {
        return;
      }
      let avail = voices.filter(function (s) {
        if (s.activePad !== null) return false;
        if (s.parkedClean && needed.indexOf(s.parkedPad) !== -1) return false;
        return true;
      });
      if (!avail.length) return;
      // Pick the voice that already buffers this timestamp (preferring its home
      // voice), then its home voice, then whichever free voice is closest in time.
      let candidate = null;
      let buffered = avail.filter(function (s) { return slotHasBuffered(s, t); });
      if (buffered.length) {
        candidate = buffered.find(function (s) { return s.index === home; }) || buffered.sort(function (a, b) {
          return Math.abs((a.lastTime || a.parkedTime || 0) - t) - Math.abs((b.lastTime || b.parkedTime || 0) - t);
        })[0];
      }
      if (!candidate) candidate = avail.find(function (s) { return s.index === home; }) || null;
      if (!candidate) {
        avail.sort(function (a, b) {
          return Math.abs((a.lastTime || a.parkedTime || 0) - t) - Math.abs((b.lastTime || b.parkedTime || 0) - t);
        });
        candidate = avail[0];
      }
      if (candidate) {
        parkSlot(candidate.index, t, pad);
        covered[pad] = candidate.index;
      }
    });
  }

  function stopReplay(quiet) {
    if (loop.on) { stopLoop(); renderRec(); }
    if (groove.byReplay) stopDrums();
    if (!replay.on) return;
    replay.on = false;
    clearTimeout(replay.timer);
    replay.downTimers.forEach(clearTimeout);
    replay.downTimers = [];
    if (activeKind === 'au' || extras.length) audioStopAll();
    slots.forEach(function (s) { if (s.activePad !== null && s.source === 'replay') stopSlot(s.index); });
    for (let i = 0; i < 36; i++) if (!downKeys[i]) setDown(i, false);
    renderRec();
    if (!quiet) armWarmTimer();
    if (remixPending && state.take) { remixPending = false; setTimeout(showRemixNudge, 400); }
  }

  // After a shared samppl has played once: "your turn". With a sound that
  // lives in the page you can loop it and add your own layer on top; with a
  // song, record your own take.
  function showRemixNudge() {
    if (!state.take) return;
    let whose = shareBy ? '@' + shareBy + '\'s' : 'their';
    if (activeKind === 'au' && dom.takeLayer) {
      dom.takeLayer.classList.add('is-nudge');
      toast('Your turn — play over ' + whose + ' beat', 'ok', 7000, { label: 'Play over it', fn: function () { dom.takeLayer.classList.remove('is-nudge'); toggleLayer(); } });
    } else {
      dom.recBtn.classList.add('is-nudge');
      toast('Your turn — make your own samppl from it', 'ok', 7000, { label: 'Record', fn: function () { dom.recBtn.classList.remove('is-nudge'); toggleRec(); } });
    }
  }

  // Show the key going down when its sound is due, not when it's pressed early.
  function flashDown(padIndex, ms, delay) {
    replay.downTimers.push(setTimeout(function () {
      if (!replay.on) return;
      setDown(padIndex, true);
      replay.downTimers.push(setTimeout(function () {
        if (!downKeys[padIndex]) setDown(padIndex, false);
      }, Math.max(90, ms)));
    }, delay || 0));
  }

  /* ---------------------------------------------------------------------
     LOADING A SONG
  --------------------------------------------------------------------- */
  function loadSong(videoId, title) {
    if (!videoId || !isSongId(videoId)) { toast("That link doesn't point to a song", 'error'); return; }
    if (!started) { toast('Warming up — one second', 'warn'); return; }
    if (kindOf(videoId) === 'au') { loadAudioById(videoId, title); return; }
    stopReplay(true);
    if (rec.status !== 'idle') { rec.status = 'idle'; clearTimeout(rec.timer); clearInterval(rec.clock); }
    // A fresh load re-scatters the keys, so an old beat would no longer fit.
    if (!(pendingLayout && pendingLayout.videoId === videoId)) state.take = null;
    renderRec();

    state.videoId = videoId;
    state.title = title || (kindOf(videoId) === 'sc' ? 'SoundCloud track' : 'YouTube video');
    state.duration = 0;
    useKind(kindOf(videoId));
    loadFailed = false;
    loadStartedAt = now();
    player0ReadyAt = slots[0].ready ? loadStartedAt : 0;
    loadGuardUntil = Date.now() + 2500;
    clearTimeout(pollTimer);
    loadToken += 1;
    stopClusterWarmup();
    stopWarmCycle();

    setTitle(state.title, 'Loading…');
    setAmbient(videoId);
    document.body.classList.add('is-loading');
    if (!demoEngine && gatePassed && SITE_MODE !== 'landing') showLoader('song');

    slots.forEach(function (slot) {
      clearSlotTimers(slot);
      clearHot(slot);
      slot.queuedTap = null;
      slot.activePad = null;
      slot.source = null;
      slot.held = false;
      slot.playing = false;
      slot.failed = false;
      slot.primed = false;
      slot.bufRanges = [];
      slot.lastTime = 0;
      slot.parkedClean = false;
      slot.parkedPad = null;
    });
    for (let p = 0; p < 36; p++) refreshGlow(p);

    if (slots[0].player && slots[0].ready) {
      // loadVideoById() autoplays; stay muted until the voices are parked.
      loadMuted = true;
      try { slots[0].player.mute(); } catch (err) { /* ignore */ }
      try { slots[0].player.loadVideoById({ videoId: videoId }); } catch (err) { /* ignore */ }
    }
    for (let i = 1; i < CONFIG.VOICES; i++) {
      if (slots[i].player && slots[i].ready) {
        try { slots[i].player.pauseVideo(); slots[i].player.cueVideoById({ videoId: videoId }); } catch (err) { /* ignore */ }
      }
    }
    pollDuration(loadToken);
  }

  function pollDuration(token) {
    let tries = 0;
    let waits = 0;
    function tick() {
      if (token !== loadToken || loadFailed) return;
      if ((!slots[0].player || !slots[0].ready) && waits < 160) { waits += 1; pollTimer = setTimeout(tick, CONFIG.POLL_MS); return; }
      let duration = 0;
      let currentId = '';
      try {
        duration = slots[0].player.getDuration() || 0;
        let data = slots[0].player.getVideoData ? slots[0].player.getVideoData() : null;
        if (data && data.video_id) currentId = data.video_id;
      } catch (err) { duration = 0; }
      if (duration > 0.5 && (!currentId || currentId === state.videoId)) { onDurationReady(duration); return; }
      tries += 1;
      if (tries >= CONFIG.POLL_TRIES) {
        document.body.classList.remove('is-loading');
        finishLoader(true);
        toast("Couldn't load that video — try another", 'warn');
        return;
      }
      pollTimer = setTimeout(tick, CONFIG.POLL_MS);
    }
    pollTimer = setTimeout(tick, 120);
  }

  function onDurationReady(duration) {
    if (player0ReadyAt && now() - player0ReadyAt > 3600) slowRuntime = true;
    state.duration = duration;
    // A ?spread= test always places fresh keys (except for a shared beat).
    if (OPT_SPREAD && !bootFromShare) pendingLayout = null;
    if (pendingLayout && pendingLayout.videoId === state.videoId) {
      state.times = pendingLayout.times.map(function (t) { return round(clamp(t, 0, Math.max(0, duration - 0.2)), 2); });
      state.origTimes = (pendingLayout.origTimes || pendingLayout.times).map(function (t) { return round(clamp(t, 0, Math.max(0, duration - 0.2)), 2); });
      if (pendingLayout.take) state.take = pendingLayout.take;
      if (pendingLayout.padSrc) restoreExtras(pendingLayout.extras || [], pendingLayout.padSrc);
    } else {
      scatterPads(true);
    }
    pendingLayout = null;
    computeAffinity();
    if (demoEngine) placeDemoMarks();
    resetWarmState();

    // Credit Voice 0's initial 0:00 load buffer only once V0 has genuinely
    // played and buffered >= 14s so Cluster 0 is truly hot without extra fetch.
    if (activeKind === 'yt' && slots[0].ready && slots[0].primed && !demoEngine) {
      let v0Loaded = 0;
      try {
        let f = slots[0].player.getVideoLoadedFraction ? slots[0].player.getVideoLoadedFraction() : 0;
        if (f > 0) v0Loaded = f * duration;
      } catch (err) { /* ignore */ }
      if (v0Loaded >= 14) {
        if (slots[0].awaitingUnlock) finishUnlock(0, true);
        noteBuffered(slots[0], 0, Math.max(20.5, v0Loaded));
      }
    }

    updateTitleFromPlayer();
    document.body.classList.remove('is-loading');
    renderBoard();
    renderTimeline();
    renderSegs();
    renderRec();
    syncEditor();
    if (activeKind !== 'yt' || demoEngine || slots[0].primed) {
      parkVoicesInitial(true);
      loadMuted = false;
      slots.forEach(function (slot) {
        if (!slot.ready) return;
        try { slot.player.pauseVideo(); slot.player.unMute(); slot.player.setVolume(100); } catch (err) { /* ignore */ }
      });
    } else {
      loadMuted = false;
    }
    saveNow();
    armWarmTimer();
    if (activeKind === 'yt' && !demoEngine) {
      setLoaderTarget(0.36);
      startClusterWarmup();
      setTimeout(function () { if (activeKind === 'yt' && state.duration) ensureHiddenYtVoices(true); }, 150);
    } else if (!demoEngine) {
      finishLoader();
    }
    setTimeout(updateTitleFromPlayer, 700);
    // SoundCloud fills the title in a little late.
    setTimeout(updateTitleFromPlayer, 400);

    if (bootFromShare) {
      bootFromShare = false;
      // Leave /b/<id> or #s=… so a refresh is a normal visit.
      try { history.replaceState(null, '', '/' + location.search); } catch (err) { /* ignore */ }
      document.title = 'samppl — Play & Sample Any Song Online';
    }
    if (autoPlayTake && state.take) {
      if (!warmupRun.active || demoEngine) {
        autoPlayTake = false;
        setTimeout(playTake, demoEngine ? 900 : 180);
      } else {
        // Wait for startClusterWarmup to finish buffering the shared beat's
        // clusters before lifting the loader and starting replay (with safety cap).
        let shareTok = loadToken;
        let maxShareWait = (isSlowMode() || IS_TOUCH || IS_IOS) ? 10500 : 7500;
        setTimeout(function () {
          if (loadToken === shareTok && autoPlayTake && state.take && !replay.on) {
            triggerAutoPlayTake();
          }
        }, maxShareWait);
      }
    } else if (shareInvalid) {
      shareInvalid = false;
      toast("That shared link was broken — here's a fresh start", 'warn');
    }
  }

  /* Key placement is random but clustered into 2–4 regions across the song
     (one per hidden voice, still ≥1.2 s apart) so YouTube's ~22 s read-ahead
     buffer covers an entire cluster of keys from a single fetch while keeping
     every load and Shuffle fresh across intro, verse, chorus, and bridge. */
  function clusterCountFor(count) {
    let budget = voiceBudget();
    if (count <= 16) return Math.max(2, Math.min(budget >= 5 ? 4 : 2, 4));
    return budget >= 5 ? 4 : 3;
  }

  function clusteredTimes(n, d, taken, gap, numClusters, preferStart, wide) {
    if (d < 65 || numClusters <= 1) return spreadTimes(n, d, taken, gap);
    let usableStart = Math.min(3, d * 0.03);
    let usableEnd = Math.max(usableStart + 10, d - 3);
    let totalSpan = usableEnd - usableStart;
    let out = [];
    let perBase = Math.floor(n / numClusters);
    let rem = n % numClusters;
    let sectionLen = totalSpan / numClusters;
    for (let c = 0; c < numClusters; c++) {
      let kCount = perBase + (c < rem ? 1 : 0);
      if (!kCount) continue;
      let secLo = usableStart + c * sectionLen;
      let secHi = usableStart + (c + 1) * sectionLen;
      // Target a tight single-chunk window (~10.5–13s) so every key in a cluster
      // lives inside YouTube's first read-ahead DASH segment (no 2nd-chunk stall
      // on first click and faster initial warm-up).
      let tightGap = n > 16 ? Math.min(gap, 0.9) : gap;
      let minNeed = Math.max(6.5, kCount * tightGap * 1.18);
      let capWin = n <= 16 ? 11.5 : ((preferStart && c === 0) ? 12.5 : 13.5);
      if (wide) capWin = n <= 16 ? 26 : 28;   // ~2 read-ahead chunks per cluster
      let winSpan = Math.min(capWin, Math.max(minNeed, Math.min(capWin, sectionLen * (wide ? 0.8 : 0.45))));
      if (winSpan > secHi - secLo) winSpan = Math.max(1, secHi - secLo);
      let slack = Math.max(0, (secHi - secLo) - winSpan);
      // On initial load, anchor Cluster 0 near the start [0.6..3.2s] so Voice 0's
      // already-fetched 0:00 buffer covers every Cluster 0 key with zero extra seek.
      let winLo = (preferStart && c === 0)
        ? 0.6 + Math.random() * Math.min(2.6, Math.max(0.4, slack))
        : secLo + slack * (0.1 + Math.random() * 0.8);
      let winHi = Math.min(usableEnd, winLo + winSpan);
      let subSpan = (winHi - winLo) / kCount;
      for (let j = 0; j < kCount; j++) {
        let lo = winLo + j * subSpan;
        let hi = winLo + (j + 1) * subSpan;
        let placed = null;
        for (let tries = 0; tries < 40 && placed === null; tries++) {
          let t = lo + (hi - lo) * (0.1 + Math.random() * 0.8);
          if (distanceTo(taken, t) >= gap && distanceTo(out, t) >= gap) placed = t;
        }
        out.push(placed !== null ? placed : farthestSpot(taken.concat(out), winLo, winHi));
      }
    }
    return out;
  }

  function scatterPads(preferStart) {
    let d = state.duration;
    let list = activeList();
    let rest = [];
    for (let i = 0; i < 36; i++) if (list.indexOf(i) === -1) rest.push(i);
    let gap = minKeyGap(d);
    let clusters = clusterCountFor(list.length);
    let mode = spreadMode();
    let place = function (n, taken, pref) {
      if (mode === 'airy') return spreadTimes(n, d, taken, gap);
      return clusteredTimes(n, d, taken, gap, clusters, pref, mode === 'wide');
    };
    let first = place(list.length, [], !!preferStart);
    let second = rest.length ? place(rest.length, first, false) : [];
    first.sort(function (a, b) { return a - b; });
    second.sort(function (a, b) { return a - b; });
    list.forEach(function (padIndex, k) { state.times[padIndex] = round(clamp(first[k], 0, Math.max(0, d - 0.5)), 2); });
    rest.forEach(function (padIndex, k) { state.times[padIndex] = round(clamp(second[k], 0, Math.max(0, d - 0.5)), 2); });
    state.origTimes = state.times.slice();
    computeAffinity();
  }

  // 'tight' (default): 2-4 short clusters that fit YouTube's first read-ahead
  // chunk. 'wide': same clusters, about twice as long. 'airy': one key per
  // equal slice of the whole song (the original layout).
  // Real-phone tests showed airy keys were 2-4x FASTER than tight clusters on
  // Android (the clusters sat on the slow visible player's buffer), and airy is
  // the layout people liked, so it's the default; ?spread=tight|wide to compare.
  function spreadMode() { return OPT_SPREAD || 'airy'; }

  // 1.2 s normally; tighter only when 36 keys can't fit that apart.
  function minKeyGap(d) { return Math.min(1.2, (d / 36) * 0.5); }

  function distanceTo(points, t) {
    let best = Infinity;
    for (let i = 0; i < points.length; i++) best = Math.min(best, Math.abs(points[i] - t));
    return best;
  }

  // The spot in [lo, hi] farthest from every existing key (fallback when
  // random tries keep landing too close).
  function farthestSpot(points, lo, hi) {
    let best = lo;
    let bestDist = -1;
    for (let k = 0; k <= 60; k++) {
      let t = lo + (hi - lo) * k / 60;
      let dist = distanceTo(points, t);
      if (dist > bestDist) { bestDist = dist; best = t; }
    }
    return best;
  }

  // One key per equal slice of the song, at a random point inside it.
  function spreadTimes(n, d, taken, gap) {
    let out = [];
    let end = Math.max(1, d - 0.5);
    for (let k = 0; k < n; k++) {
      let lo = end * k / n;
      let hi = end * (k + 1) / n;
      let placed = null;
      for (let tries = 0; tries < 40 && placed === null; tries++) {
        let t = lo + (hi - lo) * (0.1 + Math.random() * 0.8);
        if (distanceTo(taken, t) >= gap && distanceTo(out, t) >= gap) placed = t;
      }
      out.push(placed !== null ? placed : farthestSpot(taken.concat(out), lo, hi));
    }
    return out;
  }

  function onShuffle() {
    if (activeKind === 'none') { nudgeSource(); return; }
    if (!state.duration) { toast('Wait for the song to load', 'warn'); return; }
    if (activeKind === 'au') { auShuffle(); return; }
    stopAll(true);
    showLoader('shuffle', {
      onDone: function () { toast('Keys shuffled to new spots'); }
    });
    scatterPads();
    if (extras.length) shuffleExtras();
    if (state.take) { state.take = null; renderRec(); }
    renderBoard();
    renderSegs();
    renderTimeline();
    syncEditor();
    resetWarmState();
    parkVoicesInitial(false);
    startClusterWarmup();
    if (activeKind === 'yt') ensureHiddenYtVoices(true);
    if (!warmupRun.active) finishLoader();
    armWarmTimer();
    saveSoon();
    dom.shuffleBtn.classList.remove('spin');
    void dom.shuffleBtn.offsetWidth;
    dom.shuffleBtn.classList.add('spin');
  }

  /* ---------------------------------------------------------------------
     INPUT — keyboard and pointer
  --------------------------------------------------------------------- */
  function charFromEvent(e) {
    let code = e.code || '';
    if (/^Digit\d$/.test(code)) return code.slice(5);
    if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
    let k = e.key;
    return k && k.length === 1 ? k.toLowerCase() : '';
  }

  function padFromChar(ch) {
    let idx = CANON.indexOf(ch);
    if (idx === -1 || !isActive(idx)) return -1;
    return idx;
  }

  function isTyping(target) {
    return target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' || target.isContentEditable);
  }

  function onKeyDown(event) {
    if (modalOpen) {
      if (event.key === 'Escape') { event.preventDefault(); closeBeats(); closeAuth(); }
      return;
    }
    if (auth.menuOpen && event.key === 'Escape') { event.preventDefault(); closeMenu(); return; }
    if (metro.popOpen && event.key === 'Escape') { event.preventDefault(); closeMetroPop(); return; }
    if (groove.popOpen && event.key === 'Escape') { event.preventDefault(); closeDrumPop(); return; }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTyping(event.target)) return;
    if (SITE_MODE === 'landing' && demoEngine && event.key === 'Enter') return;
    if (!gatePassed) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onGateClick(); return; }
      demoKey(CANON.indexOf(charFromEvent(event)), true);
      return;
    }
    if (loader.open) return;
    if (event.key === 'Enter') {
      let tag = event.target && event.target.tagName;
      if (tag === 'BUTTON' || tag === 'A') return; // let focused buttons work
      event.preventDefault();
      if (!event.repeat) toggleRec();
      return;
    }
    if (event.key === ' ' || event.code === 'Space' || event.key === 'Escape') {
      event.preventDefault();
      if (!event.repeat) stopAll();
      return;
    }
    let padIndex = padFromChar(charFromEvent(event));
    if (padIndex === -1) return;
    event.preventDefault();
    if (event.repeat || downKeys[padIndex]) return;
    downKeys[padIndex] = true;
    setDown(padIndex, true);
    livePress(padIndex);
  }

  function onKeyUp(event) {
    if (!gatePassed) { demoKey(CANON.indexOf(charFromEvent(event)), false); return; }
    let padIndex = padFromChar(charFromEvent(event));
    if (padIndex === -1 || !downKeys[padIndex]) return;
    delete downKeys[padIndex];
    setDown(padIndex, false);
    liveRelease(padIndex);
  }

  function releaseEverything() {
    Object.keys(downKeys).forEach(function (k) {
      let i = Number(k);
      delete downKeys[k];
      setDown(i, false);
      liveRelease(i);
    });
    Object.keys(downPointers).forEach(function (id) {
      let i = downPointers[id];
      delete downPointers[id];
      setDown(i, false);
      liveRelease(i);
    });
  }

  function startPointerPad(pointerId, padIndex) {
    downPointers[pointerId] = padIndex;
    setDown(padIndex, true);
    livePress(padIndex);
  }

  function onPadPointerDown(event) {
    let button = event.currentTarget;
    let padIndex = Number(button.getAttribute('data-pad'));
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    try { button.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
    startPointerPad(event.pointerId, padIndex);
  }

  function onPadPointerUp(event) {
    let padIndex = downPointers[event.pointerId];
    if (padIndex === undefined) return;
    delete downPointers[event.pointerId];
    if (!downKeys[padIndex]) setDown(padIndex, false);
    liveRelease(padIndex);
  }

  function onPadPointerCancel(event) {
    let padIndex = downPointers[event.pointerId];
    if (padIndex === undefined) return;
    delete downPointers[event.pointerId];
    if (!downKeys[padIndex]) setDown(padIndex, false);
    liveRelease(padIndex);
  }

  // Clicking into the YouTube player moves keyboard focus into its iframe,
  // where our keys can't hear anything. Say so, and offer a one-click fix.
  function onWindowBlur() {
    releaseEverything();
    setTimeout(function () {
      let a = document.activeElement;
      if (a && a.tagName === 'IFRAME' && activeKind === 'yt' && a.closest && a.closest('.player-frame')) userVideoClickAt = now();
      if (a && a.tagName === 'IFRAME' && gatePassed) dom.focusShield.hidden = false;
    }, 0);
  }

  function reclaimFocus() {
    dom.focusShield.hidden = true;
    try { if (document.activeElement) document.activeElement.blur(); } catch (err) { /* ignore */ }
    window.focus();
  }

  /* ---------------------------------------------------------------------
     SEARCH — one box: a link loads, words search
  --------------------------------------------------------------------- */
  // Search by name runs through the Worker (/api/search), which holds the
  // YouTube Data API key. Without it (static hosting, no key set), typing a
  // name offers to find the song on YouTube instead. (Not remembered: a key
  // added later works without a reload.)

  function decodeEntities(value) {
    let area = document.createElement('textarea');
    area.innerHTML = String(value === undefined || value === null ? '' : value);
    return area.value;
  }

  function openPanel() { dom.omniPanel.hidden = false; dom.omnibox.classList.add('is-open'); }
  function closePanel() { dom.omniPanel.hidden = true; dom.omnibox.classList.remove('is-open'); }

  function songRow(item) {
    let row = el('button', 'song-row');
    row.type = 'button';
    let img = document.createElement('img');
    img.src = item.thumb || thumbUrl(item.id);
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    row.appendChild(img);
    let meta = el('span', 'song-meta');
    meta.appendChild(el('span', 'song-title', item.title));
    if (item.artist) meta.appendChild(el('span', 'song-artist', item.artist));
    row.appendChild(meta);
    if (item.id === state.videoId) row.appendChild(el('span', 'song-now', 'Playing'));
    row.addEventListener('mousedown', function (e) { e.preventDefault(); });
    row.addEventListener('click', function () {
      clearTimeout(searchTimer);
      latestQuery = '';
      closePanel();
      dom.omniInput.value = '';
      dom.omniInput.blur();
      loadSong(item.id, item.artist ? item.artist + ' — ' + item.title : item.title);
    });
    return row;
  }

  function showPicks() {
    panelShowsResults = false;
    dom.omniPanel.textContent = '';
    dom.omniPanel.appendChild(el('div', 'panel-label', 'Try one of these'));
    CONFIG.STARTERS.forEach(function (s) { dom.omniPanel.appendChild(songRow(s)); });
    dom.omniPanel.appendChild(el('div', 'panel-foot', 'Or paste any YouTube link'));
    openPanel();
  }

  function showNoKey(query) {
    dom.omniPanel.textContent = '';
    let box = el('div', 'panel-note');
    box.appendChild(el('div', 'panel-note-title', 'Paste a YouTube link here'));
    box.appendChild(el('p', null, 'Find the song on YouTube, copy the link from the address bar, and paste it in this box.'));
    let actions = el('div', 'panel-actions');
    let open = el('a', 'btn btn-primary btn-sm', 'Find it on YouTube');
    open.href = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(query);
    open.target = '_blank';
    open.rel = 'noopener noreferrer';
    actions.appendChild(open);
    box.appendChild(actions);
    dom.omniPanel.appendChild(box);
    openPanel();
  }

  // While typing: one clear row saying what Enter will do. Searches only run
  // on Enter or a click, so every keystroke doesn't spend search quota.
  function showTypingHint(raw) {
    panelShowsResults = false;
    let isLink = isSongLink(raw) || /on\.soundcloud\.com\//i.test(raw);
    dom.omniPanel.textContent = '';
    let row = el('button', 'hint-row');
    row.type = 'button';
    row.innerHTML = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">' +
      (isLink
        ? '<path fill="currentColor" stroke="none" d="M7 4.7v14.6a1 1 0 0 0 1.5.86l12-7.3a1 1 0 0 0 0-1.72l-12-7.3A1 1 0 0 0 7 4.7z"/>'
        : '<path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M21 21l-6 -6"/>') +
      '</svg>';
    let label = el('span', 'hint-text');
    if (isLink) label.textContent = /soundcloud/i.test(raw) ? 'Load this track' : 'Load this video';
    else {
      label.appendChild(document.createTextNode('Search YouTube for '));
      label.appendChild(el('b', null, '“' + (raw.length > 60 ? raw.slice(0, 57) + '…' : raw) + '”'));
    }
    row.appendChild(label);
    row.appendChild(el('kbd', null, '↵'));
    row.addEventListener('mousedown', function (e) { e.preventDefault(); });
    row.addEventListener('click', function () { onOmniSubmit(); });
    dom.omniPanel.appendChild(row);
    openPanel();
  }

  function showPanelMessage(text) {
    dom.omniPanel.textContent = '';
    dom.omniPanel.appendChild(el('div', 'panel-empty', text));
    openPanel();
  }

  // on.soundcloud.com short links redirect to the real page; the Worker
  // follows the redirect for us (browsers can't read cross-site redirects).
  async function resolveShortLink(raw) {
    let m = raw.match(/https?:\/\/on\.soundcloud\.com\/[A-Za-z0-9]+/i);
    if (!m) { showPanelMessage("That SoundCloud link doesn't look right."); return; }
    showPanelMessage('Opening SoundCloud link…');
    try {
      let res = await fetch('/api/resolve?u=' + encodeURIComponent(m[0]));
      let data = await res.json().catch(function () { return {}; });
      let id = res.ok && data.url ? parseSoundCloud(data.url) : null;
      if (!id) { showPanelMessage('Open that link once and paste the full soundcloud.com address.'); return; }
      closePanel();
      dom.omniInput.value = '';
      dom.omniInput.blur();
      loadSong(id);
    } catch (err) {
      showPanelMessage('Open that link once and paste the full soundcloud.com address.');
    }
  }

  function onOmniSubmit(event) {
    if (event) event.preventDefault();
    let raw = dom.omniInput.value.trim();
    if (!raw) { showPicks(); return; }
    if (/on\.soundcloud\.com\//i.test(raw)) { resolveShortLink(raw); return; }
    if (isSongLink(raw)) {
      let id = parseSongId(raw);
      closePanel();
      dom.omniInput.value = '';
      dom.omniInput.blur();
      loadSong(id);
      return;
    }
    runSearch(raw);
  }

  /* Search as you type. Each YouTube search costs ~1% of the free daily
     quota, so: wait for a short pause (SEARCH_PAUSE_MS) instead of firing
     per keystroke, start at 3 letters, cancel searches that went stale, and
     remember results (here for the session, on the server for 24 h). */
  const SEARCH_PAUSE_MS = 450;
  const searchCache = new Map();
  let searchTimer = null;
  let searchController = null;
  let latestQuery = '';
  let panelShowsResults = false;

  function searchKey(query) { return query.toLowerCase().replace(/\s+/g, ' ').trim(); }

  function onOmniInput() {
    let raw = dom.omniInput.value.trim();
    clearTimeout(searchTimer);
    if (!raw) { latestQuery = ''; panelShowsResults = false; showPicks(); return; }
    let isLink = isSongLink(raw) || /on\.soundcloud\.com\//i.test(raw);
    if (isLink || raw.length < 3) { latestQuery = ''; panelShowsResults = false; showTypingHint(raw); return; }
    let cached = searchCache.get(searchKey(raw));
    if (cached) { latestQuery = searchKey(raw); renderResults(cached); return; }
    // Keep the last results on screen while typing on; only show
    // "Searching…" when there's nothing better to show.
    if (!panelShowsResults) showPanelMessage('Searching…');
    searchTimer = setTimeout(function () { runSearch(raw); }, SEARCH_PAUSE_MS);
  }

  function renderResults(items) {
    dom.omniPanel.textContent = '';
    items.forEach(function (it) { dom.omniPanel.appendChild(songRow(it)); });
    panelShowsResults = true;
    openPanel();
  }

  async function runSearch(query) {
    clearTimeout(searchTimer);
    let key = searchKey(query);
    latestQuery = key;
    let cached = searchCache.get(key);
    if (cached) { renderResults(cached); return; }
    if (searchController) searchController.abort();
    let controller = new AbortController();
    searchController = controller;
    if (!panelShowsResults) showPanelMessage('Searching…');
    let timeoutId = setTimeout(function () { controller.abort(); }, 12000);
    try {
      let response = await fetch('/api/search?q=' + encodeURIComponent(query), { signal: controller.signal });
      let data = {};
      try { data = await response.json(); } catch (err) { data = {}; }
      if (key !== latestQuery) return; // the person has typed on
      if (response.status === 404 || response.status === 501 || data.error === 'search_off') {
        panelShowsResults = false;
        showNoKey(query);
        return;
      }
      if (!response.ok) {
        panelShowsResults = false;
        if (data.error === 'quota') showPanelMessage('Search is busy right now — paste a YouTube link instead.');
        else showPanelMessage('Search failed — try again in a moment.');
        return;
      }
      let items = (Array.isArray(data.results) ? data.results : []).filter(function (it) {
        return it && /^[A-Za-z0-9_-]{11}$/.test(it.id || '');
      }).map(function (it) {
        return {
          id: it.id,
          title: decodeEntities(it.title || 'Untitled'),
          artist: decodeEntities(it.channel || ''),
          thumb: /^https:[/][/]/.test(it.thumb || '') ? it.thumb : ''
        };
      });
      if (searchCache.size > 60) searchCache.delete(searchCache.keys().next().value);
      searchCache.set(key, items);
      if (!items.length) { panelShowsResults = false; showPanelMessage('No songs found — try other words.'); return; }
      renderResults(items);
    } catch (err) {
      if (err && err.name === 'AbortError' && key !== latestQuery) return; // replaced by a newer search
      if (key !== latestQuery) return;
      panelShowsResults = false;
      showPanelMessage('Search failed — check your connection.');
    } finally {
      clearTimeout(timeoutId);
      if (searchController === controller) searchController = null;
    }
  }

  /* ---------------------------------------------------------------------
     PERSISTENCE / SHARE
     Share payload v2: { v, id, t, n, l, p: [36 times], k: "beat" }.
     A beat is "i.t.d,i.t.d" — key index, start and length, base 36,
     in centiseconds.
  --------------------------------------------------------------------- */
  function encodeTake(take) {
    if (!take) return '';
    return take.events.map(function (e) {
      return e.i.toString(36) + '.' + Math.round(e.t / 10).toString(36) + '.' + Math.round(e.d / 10).toString(36);
    }).join(',');
  }

  function decodeTake(text) {
    if (typeof text !== 'string' || !text) return null;
    let events = [];
    text.split(',').forEach(function (part) {
      let bits = part.split('.');
      if (bits.length !== 3) return;
      let i = parseInt(bits[0], 36);
      let t = parseInt(bits[1], 36) * 10;
      let d = parseInt(bits[2], 36) * 10;
      if (!(i >= 0 && i < 36) || !isFinite(t) || !isFinite(d) || t < 0 || d <= 0) return;
      events.push({ i: i, t: t, d: Math.min(d, 30000) });
    });
    if (!events.length) return null;
    events = events.slice(0, CONFIG.REC_MAX_EVENTS);
    let ms = 0;
    events.forEach(function (e) { ms = Math.max(ms, e.t + e.d); });
    if (ms > CONFIG.REC_MAX_MS + 30000) return null;
    return { events: events, ms: ms };
  }

  function serialize(includeTake) {
    let data = {
      v: 2,
      id: state.videoId,
      t: state.title,
      n: state.layout,
      l: state.length,
      p: state.times.map(function (t) { return round(t, 2); })
    };
    if (extras.length) {
      // Which sound each key plays, and the extra sounds' own key times.
      data.ps = state.padSrc.slice();
      data.xs = extras.map(function (x) {
        let o = { id: x.id, t: x.title, p: x.times.map(function (t) { return round(t, 3); }) };
        if (x.kit) o.x = 1;   // a shared kit: its keys stop at their own slice
        return o;
      });
    }
    if (includeTake && state.take) {
      // What the link plays: muted layers stay home, a loop goes out repeated.
      let st = shareTakeOf(state.take);
      data.k = encodeTake(st);
      if (layerCount(state.take) > 1) data.le = layerString(st.events);
      let dr = state.take.drums;
      if (dr && dr.p && dr.bpm) data.dr = { p: dr.p, bpm: Math.round(dr.bpm * 10) / 10, ph: Math.max(0, Math.min(15, Math.round(dr.ph || 0))) };
    }
    if (kindOf(state.videoId) === 'sc' && artCache[state.videoId]) data.a = artCache[state.videoId];
    return data;
  }

  function toBase64(obj) {
    try { return window.btoa(window.unescape(encodeURIComponent(JSON.stringify(obj)))); } catch (err) { return null; }
  }

  function fromBase64(text) {
    return JSON.parse(decodeURIComponent(window.escape(window.atob(text))));
  }

  function normalizeLayout(raw) {
    if (!raw || typeof raw !== 'object') return null;
    // v2
    if (raw.v === 2 && isSongId(raw.id) && Array.isArray(raw.p) && raw.p.length === 36) {
      let L = {
        videoId: raw.id,
        title: typeof raw.t === 'string' && raw.t ? raw.t.slice(0, 200) : 'YouTube video',
        layout: raw.n === 16 ? 16 : 36,
        length: CONFIG.LENGTHS.indexOf(Number(raw.l)) !== -1 ? Number(raw.l) : 0,
        times: raw.p.map(function (t) { t = Number(t); return isFinite(t) && t >= 0 ? t : 0; }),
        origTimes: Array.isArray(raw.o) && raw.o.length === 36
          ? raw.o.map(function (t) { t = Number(t); return isFinite(t) && t >= 0 ? t : 0; }) : null,
        take: decodeTake(raw.k),
        kit: raw.x === 1,
        padSrc: Array.isArray(raw.ps) && raw.ps.length === 36 && raw.ps.every(function (v) { return Number.isInteger(v) && v >= 0 && v <= EXTRA_MAX; })
          ? raw.ps.slice() : null,
        extras: Array.isArray(raw.xs) ? raw.xs.filter(function (x) {
          return x && typeof x.id === 'string' && (isLocalAu(x.id) || AU_CLIP_RE.test(x.id)) && Array.isArray(x.p) && x.p.length === 36;
        }).slice(0, EXTRA_MAX).map(function (x) {
          return {
            id: x.id,
            title: typeof x.t === 'string' && x.t ? x.t.slice(0, 200) : 'Your sound',
            times: x.p.map(function (t) { t = Number(t); return isFinite(t) && t >= 0 ? t : 0; }),
            kit: x.x === 1
          };
        }) : []
      };
      // Which layer each hit is on (one base-36 digit per hit) and the drum loop it was played over.
      if (L.take && typeof raw.le === 'string' && raw.le.length === L.take.events.length && /^[1-9a-z]+$/.test(raw.le)) {
        let top = 1;
        L.take.events.forEach(function (e, k) { let l = parseInt(raw.le.charAt(k), 36); if (l > 1) { e.l = l; if (l > top) top = l; } });
        L.take.layers = top;
      }
      if (L.take && raw.dr && typeof raw.dr === 'object' && ['boombap', 'lofi', 'trap', 'house'].indexOf(raw.dr.p) !== -1 &&
          Number(raw.dr.bpm) >= 40 && Number(raw.dr.bpm) <= 240 && Number.isInteger(raw.dr.ph) && raw.dr.ph >= 0 && raw.dr.ph <= 15) {
        L.take.drums = { p: raw.dr.p, bpm: Number(raw.dr.bpm), ph: raw.dr.ph };
      }
      return L;
    }
    // v1: 16 pads in 1234/QWER/ASDF/ZXCV order.
    if (/^[A-Za-z0-9_-]{11}$/.test(String(raw.videoId || '')) && Array.isArray(raw.pads) && raw.pads.length === 16) {
      let times = new Array(36).fill(0);
      raw.pads.forEach(function (pad, k) {
        let t = Number(pad && pad.time);
        times[CANON.indexOf(LEGACY_KEYS[k])] = isFinite(t) && t >= 0 ? t : 0;
      });
      return {
        videoId: raw.videoId,
        title: typeof raw.title === 'string' && raw.title ? raw.title : 'YouTube video',
        layout: 16,
        length: 0,
        times: times,
        take: null,
        legacy: true
      };
    }
    return null;
  }

  function saveNow() {
    if (noSave) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!started || !state.videoId || !state.duration) return;
    let data = serialize(true);
    data.o = state.origTimes.map(function (t) { return round(t, 2); }); // local only, not in share links
    data.ul = userChoseLayout ? 1 : 0; // local only: remember explicit 16/36 toggle
    if (state.take && state.take.loop) { data.lp = state.take.loopMs; data.ly = state.take.layers || 1; }  // local only
    if (state.take) {
      // Local only: every hit (muted layers too), which layer each is on, and what's muted.
      data.k = encodeTake(state.take);
      if (layerCount(state.take) > 1) data.le = state.take.events.map(function (e) { return Math.min(35, layerOf(e)).toString(36); }).join('');
      if (takeMuted(state.take).length) data.lm = takeMuted(state.take).slice();
    }
    try { localStorage.setItem(CONFIG.STORAGE_KEY, JSON.stringify(data)); } catch (err) { /* blocked */ }
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 300);
  }

  function readBootState() {
    let shared = window.YTKEYS_SHARE;
    if (shared && shared.data) {
      let layout = normalizeLayout(shared.data);
      if (layout) {
        shareBy = typeof shared.by === 'string' ? shared.by : null;
        shareFlips = Number(shared.flips) > 0 ? Math.floor(Number(shared.flips)) : 0;
        if (shared.data.a && kindOf(layout.videoId) === 'sc') artCache[layout.videoId] = String(shared.data.a);
        return { layout: layout, fromShare: true };
      }
      shareInvalid = true;
    }
    if (window.YTKEYS_SHARE_MISSING) shareInvalid = true;
    let hash = String(location.hash || '');
    if (hash.indexOf('#s=') === 0) {
      try {
        let layout = normalizeLayout(fromBase64(hash.slice(3)));
        if (layout) return { layout: layout, fromShare: true };
      } catch (err) { /* fall through */ }
      shareInvalid = true;
    }
    let keys = [CONFIG.STORAGE_KEY, CONFIG.LEGACY_STORAGE_KEY];
    for (let i = 0; i < keys.length; i++) {
      try {
        let raw = localStorage.getItem(keys[i]);
        if (!raw) continue;
        let parsed = JSON.parse(raw);
        let layout = normalizeLayout(parsed);
        if (layout) {
          if (layout.take && parsed.lp > 0) { layout.take.loop = true; layout.take.loopMs = parsed.lp; layout.take.layers = parsed.ly || 1; }
          if (layout.take && typeof parsed.le === 'string' && parsed.le.length === layout.take.events.length) {
            layout.take.events.forEach(function (e, k) { let l = parseInt(parsed.le.charAt(k), 36); if (l > 1) e.l = l; });
            if (Array.isArray(parsed.lm)) layout.take.muted = parsed.lm.filter(function (l) { return l >= 1 && l <= 35; });
          }
          if (parsed && parsed.ul) {
            userChoseLayout = true;
          } else if (!layout.take) {
            // Keep device default (16 on mobile, 36 on desktop) unless the user
            // explicitly toggled layout or has a saved take that depends on it.
            layout.layout = IS_MOBILE ? 16 : 36;
          }
          return { layout: layout, fromShare: false };
        }
      } catch (err) { /* corrupt or blocked */ }
    }
    return null;
  }

  function applyBootState() {
    let boot = readBootState();
    if (boot) {
      let L = boot.layout;
      state.videoId = L.videoId;
      state.title = L.title;
      state.layout = L.layout;
      state.length = L.length;
      state.times = L.times.slice();
      state.origTimes = (L.origTimes || L.times).slice();
      pendingLayout = L;
      bootFromShare = boot.fromShare;
      if (boot.fromShare && L.take) { autoPlayTake = true; remixPending = true; }
    } else {
      state.videoId = CONFIG.DEFAULT_VIDEO.id;
      state.title = CONFIG.DEFAULT_VIDEO.title;
    }
  }

  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); return true; } catch (err) { /* fall back */ }
    }
    try {
      let area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      document.body.appendChild(area);
      area.select();
      let ok = document.execCommand('copy');
      document.body.removeChild(area);
      return !!ok;
    } catch (err) { return false; }
  }

  function songName() {
    let t = cleanTitle(state.title) || 'a song';
    return t.length > 60 ? t.slice(0, 57) + '…' : t;
  }

  // With a samppl on the keys, Share opens a small menu (link, video, MIDI);
  // without one it just sends the link, as before.
  function onShare() {
    if (activeKind !== 'none' && state.duration && hasTakeHits()) { toggleShareMenu(); return; }
    shareLink();
  }

  async function shareLink() {
    if (activeKind === 'none') { nudgeSource(); return; }
    if (!state.videoId || !state.duration) { toast('Wait for the song to load', 'warn'); return; }
    if (rec.status === 'rec') finishRecording();
    if (activeKind === 'au') toast('Packing your sound…');
    else if (extras.length) toast('Packing your sounds…');
    let data = await buildShareData();
    if (data) shareData(data, !!state.take, songName());
  }

  /* Short links: the Worker stores the layout (+ beat) and answers with
     /b/<id>; that page carries a link preview for chat apps. The same beat
     gets the same link. If the server can't be reached (static hosting,
     offline), fall back to the long self-contained #s= link. */
  let pendingShort = null;

  function shortLink(data) {
    let key = JSON.stringify(data);
    if (pendingShort && pendingShort.key === key) return pendingShort.promise;
    let controller = new AbortController();
    let timer = setTimeout(function () { controller.abort(); }, 6000);
    let promise = fetch('/api/share', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: data }),
      signal: controller.signal
    }).then(function (res) { return res.ok ? res.json() : null; })
      .then(function (r) { return r && r.url ? r.url : null; })
      .catch(function () { return null; })
      .then(function (u) { clearTimeout(timer); return u; });
    pendingShort = { key: key, promise: promise };
    return promise;
  }

  // Start making the link the moment a finger or mouse goes down on Share,
  // so it's ready by the time the click lands.
  function prefetchShare() {
    if (activeKind === 'au' || extras.length) return;   // extras need their uploads first
    if (state.videoId && state.duration) shortLink(serialize(true));
  }

  async function shareData(data, hasTake, name) {
    let url = await shortLink(data);
    if (!url) {
      let encoded = toBase64(data);
      if (!encoded) { toast("Couldn't build the link", 'error'); return; }
      url = location.origin + '/#s=' + encoded;
    }
    let text = hasTake
      ? 'I made a samppl out of "' + name + '" — give it a go <3'
      : 'I turned "' + name + '" into a keyboard — try it:';
    if (navigator.share && IS_TOUCH) {
      try { await navigator.share({ title: 'samppl', text: text, url: url }); return; } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    let copied = await copyText(url);
    if (copied) toast(hasTake ? 'Samppl link copied — send it to a friend' : 'Link copied — send it to a friend', 'ok');
    else {
      try { history.replaceState(null, '', url.replace(location.origin, '')); } catch (err) { /* ignore */ }
      toast('Copy the link from the address bar', 'warn');
    }
  }

  /* ---------------------------------------------------------------------
     UI
  --------------------------------------------------------------------- */
  function cacheDom() {
    [
      'gate', 'gateBtn', 'gateBtnLabel', 'gateTitle', 'gateSub', 'gateEyebrow', 'gateNote', 'ambient', 'omnibox', 'omniInput', 'omniPanel',
      'shareBtn', 'shareLabel', 'settingsBtn', 'videoTitle', 'videoSub', 'timeline', 'tlTrack', 'tlEnd',
      'edKey', 'edTime', 'nudgeDown', 'nudgeUp', 'captureBtn', 'recBtn', 'recLabel', 'takeBar', 'takePlay',
      'takePlayLabel', 'takeLen', 'takeClear', 'lengthSeg', 'layoutSeg', 'shuffleBtn', 'board', 'hint',
      'focusShield', 'toast', 'scScreen', 'saveKeys', 'keysBtn', 'keysCount', 'beatsTitle', 'emptyTitle', 'emptyText', 'resetKey', 'resetAll', 'edHelp', 'topSignIn', 'topSignInLabel', 'beatsBtn', 'beatsCount', 'beatsSheet', 'beatsClose', 'beatList',
      'beatsEmpty', 'beatsStart', 'beatsSub', 'beatsSignIn', 'beatsFootText', 'settingsAvatar', 'userMenu',
      'menuHead', 'menuAvatar', 'menuName', 'menuEmail', 'menuSignIn', 'menuBeats', 'menuSignOut',
      'landingSignIn', 'authModal', 'authStepStart', 'authStepSent', 'authStepName', 'authGoogle', 'authEmailForm',
      'authEmail', 'authEmailBtn', 'authSentTo', 'authBack', 'nameForm', 'nameInput', 'nameHint', 'nameSave',
      'nameSignOut', 'authOr', 'authDevLink',
      'metroWrap', 'metroPill', 'metroToggle', 'metroToggleLabel', 'metroDot', 'metroBpmTxt', 'metroOpen', 'metroPop',
      'metroBeats', 'metroTap', 'metroDown', 'metroUp', 'metroInput', 'metroAccent', 'metroVol', 'metroSnap',
      'drumWrap', 'drumPill', 'drumOpen', 'drumDot', 'drumName', 'drumPop', 'drumPats', 'drumVol', 'drumNote', 'drumToggle', 'drumToggleLabel',
      'srcBar', 'barUpload', 'barRecord', 'barSong', 'barResume',
      'appLoader', 'loaderFill', 'loaderCaption',
      'auWave', 'tlWave', 'micDock', 'micBtn', 'micCap', 'fileBtn', 'fileInput', 'dockBeats', 'dockBeatsCount',
      'coach', 'coachClose', 'takeLayer', 'takeLayerLabel', 'takeUndo',
      'srcTabs', 'addSheet', 'addSheetSub', 'addSheetNote', 'addSheetClose',
      'infoTabs', 'tabKeymap', 'tabLayers', 'layersCount', 'layersPanel', 'lyList', 'lyRoll', 'lyHint', 'lyDelete',
      'moreBtn', 'moreLabel',
      'shareMenu', 'shareLinkItem', 'shareVideoItem', 'shareVideoSub', 'shareMidiItem',
      'story', 'storyCanvas', 'storyHelp', 'storyRec', 'storyRecLabel', 'storyDone', 'storySave', 'storyShare', 'storyClose',
      'dailyBtn', 'dailyNum', 'dailyDot'
    ].forEach(function (id) { dom[id] = $(id); });
  }

  function toast(text, kind, ms, action) {
    if (!dom.toast) return;
    dom.toast.textContent = text;
    if (action) {
      let b = el('button', 'toast-action', action.label);
      b.type = 'button';
      b.addEventListener('click', function () {
        dom.toast.className = 'toast';
        clearTimeout(toastTimer);
        action.fn();
      });
      dom.toast.appendChild(b);
    }
    dom.toast.className = 'toast is-shown' + (kind ? ' is-' + kind : '') + (action ? ' has-action' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      dom.toast.className = 'toast' + (kind ? ' is-' + kind : '');
    }, ms || (kind === 'error' ? 7000 : 2600));
  }

  function setTitle(title, sub) {
    dom.videoTitle.textContent = cleanTitle(title) || 'No song yet';
    dom.videoTitle.setAttribute('data-tip', title || '');
    if (sub !== undefined) {
      dom.videoSub.classList.remove('is-status');
      dom.videoSub.textContent = sub;
    } else {
      updateStatusNote();
    }
  }

  function setAmbient(id) {
    if (!dom.ambient) return;
    let src = id ? thumbUrl(id, true) : '';
    dom.ambient.style.backgroundImage = src ? 'url("' + src + '")' : '';
  }

  const POP_COLORS = ['#FF5FA8', '#FF9A2E', '#FFD93D', '#8BEA3A', '#45D7FF', '#FFC9A8'];
  function padColor(i) { return POP_COLORS[(i * 5 + Math.floor(i / 10)) % POP_COLORS.length]; }

  function renderBoard() {
    document.body.setAttribute('data-layout', String(state.layout));
    dom.board.textContent = '';
    padEls = {};
    LAYOUTS[state.layout].forEach(function (row, r) {
      let rowEl = el('div', 'board-row row-' + r);
      row.split('').forEach(function (ch) {
        let i = CANON.indexOf(ch);
        let button = el('button', 'pad');
        button.type = 'button';
        button.style.setProperty('--c', padColor(i));
        if (extras.length) {
          // Dot in the corner: which sound this key plays (main = pink, an extra = its colour).
          let ex = extraOf(i);
          button.classList.add('has-src');
          button.style.setProperty('--src', ex ? ex.color : 'var(--pop-pink)');
        }
        button.setAttribute('data-pad', String(i));
        button.setAttribute('aria-label', 'Key ' + ch.toUpperCase());
        button.appendChild(el('span', 'pad-key', ch.toUpperCase()));
        let track = el('span', 'pad-pos');
        let dot = el('i');
        track.appendChild(dot);
        button.appendChild(track);
        let meter = el('span', 'pad-meter');
        for (let b = 0; b < 4; b++) meter.appendChild(el('i'));
        button.appendChild(meter);
        let name = el('span', 'pad-name');
        button.appendChild(name);
        let col = row.indexOf(ch);
        button.style.setProperty('--wd', ((col / Math.max(1, row.length - 1)) * 0.42 + r * 0.07).toFixed(3) + 's');
        button.style.setProperty('--md', (-((i * 0.37) % 1)).toFixed(2) + 's');
        button.style.setProperty('--wake', WAKE_POPS[(col + r) % WAKE_POPS.length]);
        button.addEventListener('pointerdown', onPadPointerDown);
        button.addEventListener('pointerup', onPadPointerUp);
        button.addEventListener('pointercancel', onPadPointerCancel);
        button.addEventListener('contextmenu', function (e) { e.preventDefault(); });
        if (warmupRun.active && !padReady[i]) button.classList.add('is-warming');
        rowEl.appendChild(button);
        padEls[i] = { el: button, pos: dot, name: name };
      });
      dom.board.appendChild(rowEl);
    });
    updatePadPositions();
    for (let i = 0; i < 36; i++) { refreshGlow(i); setDown(i, !!downKeys[i]); }
    selectPad(isActive(state.selected) ? state.selected : activeList()[0]);
    renderSegs();
    setTitle(state.title, state.duration ? undefined : dom.videoSub.textContent);
  }

  function updatePadPositions() {
    Object.keys(padEls).forEach(function (k) {
      let ex = extraOf(Number(k));
      let t = ex ? ex.times[k] : state.times[k];
      let dur = ex ? ex.buffer.duration : state.duration;
      let pct = dur ? (t / dur) * 100 : 0;
      padEls[k].pos.style.left = clamp(pct, 0, 100) + '%';
    });
    renderPadNames();
  }

  // On the starter kit every keycap says what it plays ("Fmaj9", "F bass",
  // "kick") and its row's colour says which part of the kit it is. The name
  // follows the slice the key points at, so it stays right after Shuffle or
  // a dragged mark. Keys playing an added sound show nothing.
  let starterInfo = null;     // { times, names, roles } from mods/starter.js
  const ROLE_COLORS = { melody: 'var(--pop-yellow)', chords: 'var(--pop-pink)', bass: 'var(--pop-cyan)', drums: 'var(--pop-green)' };
  function starterSliceOf(t) {
    let s = -1;
    for (let k = 0; k < starterInfo.times.length; k++) if (starterInfo.times[k] <= t + 0.002) s = k;
    return s;
  }
  function renderPadNames() {
    Object.keys(padEls).forEach(function (k) {
      let p = padEls[k];
      if (!p.name) return;
      let i = Number(k);
      let nm = '';
      let role = '';
      if (starterMode && starterInfo && !extraOf(i)) {
        let s = starterSliceOf(state.times[i]);
        if (s >= 0) { nm = starterInfo.names[s] || ''; role = starterInfo.roles[s] || ''; }
      }
      p.name.textContent = nm;
      p.el.classList.toggle('has-name', !!nm);
      if (role) p.el.setAttribute('data-role', role); else p.el.removeAttribute('data-role');
      p.el.style.setProperty('--c', ROLE_COLORS[role] || padColor(i));
      p.el.setAttribute('aria-label', 'Key ' + keyLabel(i) + (nm ? ', ' + nm : ''));
    });
  }

  function renderTimeline() {
    dom.tlTrack.querySelectorAll('.tl-mark').forEach(function (n) { n.remove(); });
    markEls = {};
    if (tlSrc && !extras[tlSrc - 1]) tlSrc = 0;
    // The map shows only the keys of the source it is on.
    activeList().forEach(function (i) {
      if ((state.padSrc[i] || 0) !== tlSrc) return;
      let mark = el('span', 'tl-mark');
      mark.style.setProperty('--c', padColor(i));
      mark.setAttribute('data-key', keyLabel(i));
      dom.tlTrack.appendChild(mark);
      markEls[i] = mark;
    });
    if (!headEls.length) {
      for (let v = 0; v < CONFIG.VOICES; v++) {
        let head = el('span', 'tl-head');
        dom.tlTrack.appendChild(head);
        headEls.push(head);
      }
    }
    dom.tlEnd.textContent = formatTime(srcDuration(), 0);
    positionMarks();
    drawTlWave();
    renderSrcTabs();
    for (let i = 0; i < 36; i++) refreshGlow(i);
    paintSelected();
  }

  function positionMarks() {
    Object.keys(markEls).forEach(function (k) {
      let ex = extraOf(k);
      let dur = ex ? ex.buffer.duration : state.duration;
      let pct = dur ? (keyTime(k) / dur) * 100 : 0;
      markEls[k].style.left = clamp(pct, 0, 100) + '%';
    });
  }

  function selectPad(index) {
    if (index === undefined || index < 0 || index > 35) return;
    state.selected = index;
    // Selecting a key shows its sound in the key map (re-renders, which selects again).
    let src = state.padSrc[index] || 0;
    if (src !== tlSrc) { tlSrc = src; renderTimeline(); return; }
    paintSelected();
  }

  function paintSelected() {
    let index = state.selected;
    Object.keys(padEls).forEach(function (k) { padEls[k].el.classList.toggle('is-selected', Number(k) === index); });
    Object.keys(markEls).forEach(function (k) { markEls[k].classList.toggle('is-selected', Number(k) === index); });
    syncEditor();
  }

  function isMoved(i) { return Math.abs(state.times[i] - state.origTimes[i]) >= 0.05; }

  function syncEditor() {
    let i = state.selected;
    let ex = extraOf(i);
    let dur = ex ? ex.buffer.duration : state.duration;
    dom.edKey.textContent = keyLabel(i);
    dom.edTime.textContent = dur ? formatTime(keyTime(i), 1) : '–:––';
    // Extra keys have no saved start to return to, so they get no reset.
    let moved = !ex && !!state.duration && isMoved(i);
    dom.resetKey.hidden = !moved;
    // "Use video spot" only makes sense for a main key of a song: never for an extra key.
    dom.captureBtn.hidden = !!ex;
    dom.edHelp.textContent = ex ? 'Drag its mark or nudge it' : moved ? 'Moved · it started at ' + formatTime(state.origTimes[i], 1) : 'Drag its mark to move it';
    dom.resetAll.hidden = !state.duration || !activeList().some(isMoved);
  }

  function resetKey() {
    let i = state.selected;
    if (!state.duration || !isMoved(i) || extraOf(i)) return;
    movePad(i, state.origTimes[i]);
    commitPad(i);
    preview(i);
  }

  function resetAllKeys() {
    if (!state.duration) return;
    stopAll(true);
    state.times = state.origTimes.slice();
    if (state.take) { state.take = null; renderRec(); }
    renderBoard();
    renderSegs();
    renderTimeline();
    resetWarmState();
    parkVoicesInitial(false);
    startClusterWarmup();
    if (activeKind === 'yt') ensureHiddenYtVoices(true);
    armWarmTimer();
    saveSoon();
    toast('Every key is back where it started', 'ok');
  }

  function refreshGlow(index) {
    let on = (activeKind === 'au' || extraOf(index)) ? audioIsOn(index) : slots.some(function (s) { return s.activePad === index; });
    if (padEls[index]) padEls[index].el.classList.toggle('is-on', on);
    if (markEls[index]) markEls[index].classList.toggle('is-on', on);
  }

  function setDown(index, down) {
    if (demoEngine) demoKey(index, down);
    if (padEls[index]) padEls[index].el.classList.toggle('is-down', down);
  }

  // Playheads: one dot per sounding voice, riding the song timeline.
  function startHeads() {
    if (!rafId) rafId = requestAnimationFrame(drawHeads);
  }

  function drawHeads() {
    rafId = 0;
    if (activeKind === 'au') { if (audioHeads()) rafId = requestAnimationFrame(drawHeads); return; }
    let any = false;
    slots.forEach(function (s, v) {
      let head = headEls[v];
      if (!head) return;
      if (s.activePad === null || !state.duration) { head.classList.remove('is-on'); return; }
      any = true;
      let t = state.times[s.activePad];
      if (s.playing) { try { t = s.player.getCurrentTime() || t; } catch (err) { /* ignore */ } }
      head.style.setProperty('--c', padColor(s.activePad));
      head.style.left = clamp(t / state.duration * 100, 0, 100) + '%';
      head.classList.add('is-on');
    });
    if (any) rafId = requestAnimationFrame(drawHeads);
  }

  function renderSegs() {
    dom.lengthSeg.querySelectorAll('button').forEach(function (b) {
      let on = Number(b.getAttribute('data-len')) === state.length;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    dom.layoutSeg.querySelectorAll('button').forEach(function (b) {
      let on = Number(b.getAttribute('data-layout')) === state.layout;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function setLength(value) {
    if (CONFIG.LENGTHS.indexOf(value) === -1) return;
    releaseEverything();
    state.length = value;
    renderSegs();
    saveSoon();
    toast(value === 0 ? 'Keys play for as long as you hold them' : 'Every hit plays for ' + lengthLabel(value));
  }

  function setLayout(value) {
    if (!LAYOUTS[value] || value === state.layout) return;
    userChoseLayout = true;
    stopAll(true);
    state.layout = value;
    // A sound gets a fresh airy deal for the new key count (unless keys were
    // moved by hand or a beat depends on them).
    if (activeKind === 'au' && au.analysis && !state.take && !state.times.some(function (t, i) { return isMoved(i); })) {
      auAssign('mix', 0.06);
      syncEditor();
    }
    computeAffinity();
    renderBoard();
    setTimeout(fitBoard, 40);
    renderSegs();
    renderTimeline();
    parkVoicesInitial(false);
    resetWarmState();
    startClusterWarmup();
    if (activeKind === 'yt') ensureHiddenYtVoices(true);
    if (activeKind === 'au') requestAnimationFrame(renderWaveImage);
    armWarmTimer();
    saveSoon();
  }

  function renderRec() {
    if (demoEngine && started && state.duration) setDemoUi(replay.on ? 'playing' : 'ready');
    let status = rec.status;
    dom.recBtn.classList.toggle('is-armed', status === 'armed');
    dom.recBtn.classList.toggle('is-rec', status === 'rec');
    dom.recBtn.setAttribute('aria-pressed', status === 'idle' ? 'false' : 'true');
    if (status === 'armed') dom.recLabel.textContent = 'Press a key…';
    else if (status === 'rec') renderRecClock();
    else dom.recLabel.textContent = state.take ? 'Record again' : 'Record';

    let hasTake = !!state.take && status === 'idle';
    dom.takeBar.hidden = !hasTake;
    if (hasTake) {
      let looping = typeof loop !== 'undefined' && loop.on;
      let layering = looping && loop.overdub;
      dom.takeLen.textContent = ((state.take.loopMs || state.take.ms) / 1000).toFixed(1) + 's' + (state.take.loop ? ' loop' : '');
      dom.takePlayLabel.textContent = layering ? 'Stop' : (replay.on ? 'Stop' : 'Play samppl');
      dom.takePlay.classList.toggle('is-playing', replay.on || looping);
      if (dom.takeLayerLabel) dom.takeLayerLabel.textContent = layering ? 'Done' : 'Layer';
      if (dom.takeLayer) dom.takeLayer.classList.toggle('is-on', layering);
      if (dom.takeUndo) dom.takeUndo.hidden = looping || !(state.take.layers > 1);
      dom.takeBar.classList.toggle('is-looping', looping);
    }
    dom.shareLabel.textContent = state.take ? 'Share samppl' : 'Share';
    document.body.classList.toggle('is-recording', status === 'rec');
    fitRecRow();
    renderInfoTabs();
    syncPlayhead();
  }

  /* A take adds Play samppl · Layer · ✕ to the record row. Rather than let the
     row wrap (and push the keys down), shrink it one step at a time (labels to
     icons, see style.css "record row") until the deck bar is no taller than it
     is without the take. */
  let fitWatch = null;
  function fitRecRow() {
    let rg = dom.takeBar && dom.takeBar.parentElement;
    let bar = rg && rg.parentElement;
    if (!rg || !bar) return;
    if (!fitWatch && window.ResizeObserver) {
      let raf = 0, lastW = bar.clientWidth;
      fitWatch = new ResizeObserver(function () {
        if (bar.clientWidth === lastW) return;
        lastW = bar.clientWidth;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(fitRecRow);
      });
      fitWatch.observe(bar);
    }
    rg.removeAttribute('data-fit');
    if (dom.takeBar.hidden) return;
    dom.takeBar.hidden = true;
    let base = bar.offsetHeight;
    dom.takeBar.hidden = false;
    for (let level = 1; level <= 4 && bar.offsetHeight > base + 1; level++) {
      rg.setAttribute('data-fit', String(level));
    }
  }

  function renderRecClock() {
    if (rec.status !== 'rec') return;
    let s = (now() - rec.start) / 1000;
    dom.recLabel.textContent = 'Stop · ' + s.toFixed(1) + 's';
  }

  /* Timeline: drag a mark to move that key; click the track to move the
     selected key there. Releasing plays the key from its new spot. */
  function timeFromPointer(event) {
    let rect = dom.tlTrack.getBoundingClientRect();
    let x = clamp(event.clientX - rect.left, 0, rect.width);
    return { time: srcDuration() * x / Math.max(1, rect.width), x: x, width: rect.width };
  }

  function onTimelineDown(event) {
    if (!state.duration) return;
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    let hit = timeFromPointer(event);
    let best = -1;
    let bestDist = 12;
    let dur = srcDuration();
    activeList().forEach(function (i) {
      if ((state.padSrc[i] || 0) !== tlSrc) return;
      let px = keyTime(i) / dur * hit.width;
      let dist = Math.abs(px - hit.x) - (i === state.selected ? 4 : 0);
      if (dist < bestDist) { bestDist = dist; best = i; }
    });
    let pad = best === -1 ? state.selected : best;
    selectPad(pad);
    drag = { pad: pad, id: event.pointerId, moved: best === -1 };
    if (best === -1) movePad(pad, hit.time);
    try { dom.tlTrack.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
    dom.timeline.classList.add('is-dragging');
  }

  function onTimelineMove(event) {
    if (!drag || event.pointerId !== drag.id) return;
    drag.moved = true;
    movePad(drag.pad, timeFromPointer(event).time);
  }

  function onTimelineUp(event) {
    if (!drag || event.pointerId !== drag.id) return;
    let pad = drag.pad;
    let moved = drag.moved;
    drag = null;
    dom.timeline.classList.remove('is-dragging');
    if (moved) commitPad(pad);
    preview(pad);
  }

  function movePad(index, time) {
    let ex = extraOf(index);
    let dur = ex ? ex.buffer.duration : state.duration;
    time = ex ? auSnapTime(time, ex.analysis) : (activeKind === 'au' ? auSnapTime(time) : time);
    let t = round(clamp(time, 0, Math.max(0, dur - 0.2)), ex || activeKind === 'au' ? 3 : 2);
    if (ex) ex.times[index] = t; else state.times[index] = t;
    let pct = dur ? (t / dur * 100) : 0;
    if (markEls[index]) markEls[index].style.left = pct + '%';
    if (padEls[index]) padEls[index].pos.style.left = pct + '%';
    syncEditor();
  }

  function commitPad(index) {
    if (state.take) { state.take = null; renderRec(); }
    if (activeKind === 'au' || extraOf(index)) { renderWaveImage(); saveSoon(); return; }
    computeAffinity();
    slots.forEach(function (s) {
      if (s.ready && s.activePad === null && s.parkedPad === index) parkSlot(s.index, state.times[index], index);
    });
    saveSoon();
  }

  function preview(index) {
    press(index, { source: 'preview', dur: 600 });
  }

  function nudge(delta) {
    if (!state.duration) return;
    movePad(state.selected, keyTime(state.selected) + delta);
    commitPad(state.selected);
    preview(state.selected);
  }

  function captureCurrent() {
    if (activeKind === 'au') return;
    let slot = slots[0];
    if (!state.duration || !slot.player) return;
    let current = 0;
    try { current = slot.player.getCurrentTime() || 0; } catch (err) { current = 0; }
    movePad(state.selected, current);
    commitPad(state.selected);
    toast('Key ' + keyLabel(state.selected) + ' now starts at ' + formatTime(state.times[state.selected], 1), 'ok');
  }

  /* ---------------------------------------------------------------------
     MY BEATS (local library)
     Every finished recording is saved here with the song setup it was
     played on, so it can be loaded back onto the keys later. Stored in
     localStorage under BEATS_KEY, newest first. Same fields as the planned
     `beats` table, so signing in later can upload them as they are.
  --------------------------------------------------------------------- */
  let beatsCache = null;
  let renamingId = null;
  let lastDeleted = null;

  function readBeats() {
    if (beatsCache) return beatsCache;
    let list = [];
    try {
      let raw = JSON.parse(localStorage.getItem(CONFIG.BEATS_KEY) || '[]');
      if (Array.isArray(raw)) {
        list = raw.filter(function (b) {
          return b && typeof b.id === 'string' && isSongId(b.videoId) &&
            Array.isArray(b.times) && b.times.length === 36 && typeof b.take === 'string' &&
            (b.take || b.kind === 'keys');
        });
      }
    } catch (err) { list = []; }
    beatsCache = list;
    return list;
  }

  function writeBeats(list) {
    beatsCache = list;
    try {
      localStorage.setItem(CONFIG.BEATS_KEY, JSON.stringify(list));
      return true;
    } catch (err) {
      return false;
    }
  }

  function newBeatId() {
    return 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function defaultBeatName(title) {
    let base = / keys$/.test(title) ? title : (songOnly(title) || cleanTitle(title) || 'Samppl');
    if (base.length > 40) base = base.slice(0, 38) + '…';
    let taken = {};
    readBeats().forEach(function (b) { taken[b.name] = true; });
    if (!taken[base]) return base;
    let n = 2;
    while (taken[base + ' ' + n]) n++;
    return base + ' ' + n;
  }

  function addBeat(take) {
    if (!take || !state.videoId || !state.duration) return false;
    let beat = {
      id: newBeatId(),
      name: defaultBeatName(state.title),
      videoId: state.videoId,
      title: state.title,
      layout: state.layout,
      length: state.length,
      times: state.times.map(function (t) { return round(t, 2); }),
      take: encodeTake(take),
      art: kindOf(state.videoId) === 'sc' ? (artCache[state.videoId] || '') : '',
      ms: take.ms,
      hits: take.events.length,
      at: Date.now(),
      synced: false
    };
    if (extras.length) {
      // Which sound each key plays, and the extra sounds (ids, titles, key times).
      beat.ps = state.padSrc.slice();
      beat.xs = extras.map(function (x) {
        let o = { id: x.id, t: x.title, p: x.times.map(function (t) { return round(t, 3); }) };
        if (x.kit) o.x = 1;
        return o;
      });
    }
    let list = [beat].concat(readBeats()).slice(0, CONFIG.BEATS_MAX);
    if (!writeBeats(list)) {
      beatsCache = null;
      toast("Couldn't save — browser storage is full or blocked", 'error');
      return false;
    }
    renderBeatsCount();
    cloudPush(beat);
    return beat.id;
  }

  function isKeys(b) { return b && b.kind === 'keys'; }

  function sameTimes(a, b) {
    for (let i = 0; i < 36; i++) if (Math.abs(Number(a[i]) - Number(b[i])) > 0.011) return false;
    return true;
  }

  /* Save keys: keep every key's spot for this song in My beats, to come
     back to later. Saved like a beat, without the key events. */
  function saveKeys() {
    if (!state.videoId || !state.duration) { toast('Wait for the song to load', 'warn'); return; }
    let times = state.times.map(function (t) { return round(t, 2); });
    let dup = readBeats().filter(function (b) { return isKeys(b) && b.videoId === state.videoId && sameTimes(b.times, times); })[0];
    if (dup) { toast('These keys are already saved', null, 3200, { label: 'Open', fn: function () { openBeats('keys'); } }); return; }
    let base = songOnly(state.title) || cleanTitle(state.title) || 'Song';
    if (base.length > 34) base = base.slice(0, 32) + '…';
    let item = {
      id: newBeatId(),
      kind: 'keys',
      name: defaultBeatName(base + ' keys'),
      videoId: state.videoId,
      title: state.title,
      layout: state.layout,
      length: state.length,
      times: times,
      take: '',
      art: kindOf(state.videoId) === 'sc' ? (artCache[state.videoId] || '') : '',
      ms: 0,
      hits: 0,
      at: Date.now(),
      synced: false
    };
    if (!writeBeats([item].concat(readBeats()).slice(0, CONFIG.BEATS_MAX))) {
      beatsCache = null;
      toast("Couldn't save — browser storage is full or blocked", 'error');
      return;
    }
    renderBeatsCount();
    cloudPush(item);
    toast('Keys saved to My keys', 'ok', 3200, { label: 'Open', fn: function () { openBeats('keys'); } });
  }

  function findBeat(id) {
    let list = readBeats();
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  // The beat currently on the keys, if it came from (or went into) the library.
  function currentBeatId() {
    if (!state.take) {
      let match = readBeats().filter(function (b) { return isKeys(b) && b.videoId === state.videoId && sameTimes(b.times, state.times); })[0];
      return match ? match.id : null;
    }
    let code = encodeTake(state.take);
    let list = readBeats();
    for (let i = 0; i < list.length; i++) {
      if (list[i].videoId === state.videoId && list[i].take === code) return list[i].id;
    }
    return null;
  }

  // Beats and saved key layouts share one store but are two separate lists:
  // "My beats" and "My keys" (the latter's button appears once there's one).
  let libraryMode = 'beats';

  function renderBeatsCount() {
    let sb = document.getElementById('srcBeatsCount');
    if (sb) { let n0 = readBeats().length; sb.textContent = String(n0); sb.hidden = !n0; }
    if (dom.dockBeatsCount) {
      let nb = readBeats().filter(function (b) { return !isKeys(b); }).length;
      dom.dockBeatsCount.textContent = String(nb);
      dom.dockBeatsCount.hidden = !nb;
    }
    let all = readBeats();
    let nKeys = all.filter(isKeys).length;
    let nBeats = all.length - nKeys;
    dom.beatsCount.textContent = String(nBeats);
    dom.beatsCount.hidden = nBeats === 0;
    dom.keysCount.textContent = String(nKeys);
    dom.keysBtn.hidden = nKeys === 0;
  }

  function agoLabel(at) {
    let s = Math.max(0, (Date.now() - at) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 172800) return 'yesterday';
    if (s < 604800) return Math.floor(s / 86400) + ' days ago';
    return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function openBeats(mode) {
    libraryMode = mode === 'keys' ? 'keys' : 'beats';
    modalOpen = true;
    releaseEverything();
    closePanel();
    renamingId = null;
    document.body.classList.add('modal-open');
    dom.beatsSheet.hidden = false;
    renderBeats();
    syncBeats(false);
    setTimeout(function () { dom.beatsClose.focus(); }, 30);
  }

  function closeBeats() {
    if (dom.beatsSheet.hidden) return;
    modalOpen = false;
    renamingId = null;
    document.body.classList.remove('modal-open');
    dom.beatsSheet.hidden = true;
  }

  const ICONS = {
    play: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M7 4.7v14.6a1 1 0 0 0 1.5.86l12-7.3a1 1 0 0 0 0-1.72l-12-7.3A1 1 0 0 0 7 4.7z"/></svg>',
    share: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 9l5 -5l5 5"/><path d="M12 4l0 12"/></svg>',
    edit: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4"/><path d="M13.5 6.5l4 4"/></svg>',
    keys: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8a2 2 0 0 1 2 -2h16a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2 -2l0 -8"/><path d="M6 10l0 .01"/><path d="M10 10l0 .01"/><path d="M14 10l0 .01"/><path d="M18 10l0 .01"/><path d="M6 14l0 .01"/><path d="M18 14l0 .01"/><path d="M10 14l4 .01"/></svg>',
    trash: '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/></svg>'
  };

  function renderBeats() {
    let keysMode = libraryMode === 'keys';
    let list = readBeats().filter(function (b) { return keysMode ? isKeys(b) : !isKeys(b); });
    let current = currentBeatId();
    dom.beatsTitle.textContent = keysMode ? 'My keys' : 'My samppls';
    dom.emptyTitle.textContent = keysMode ? 'No saved keys yet' : 'No samppls yet';
    dom.emptyText.innerHTML = keysMode
      ? 'Press <b>Save keys</b> next to Record to keep every key\'s spot for a song, and come back to it later.'
      : 'Press <b>Record</b>, play a few keys, then press <b>Stop</b>. Your samppl shows up here.';
    dom.beatsStart.textContent = keysMode ? 'Save these keys' : 'Record one now';
    dom.beatList.textContent = '';
    dom.beatsEmpty.hidden = list.length > 0;
    dom.beatList.hidden = list.length === 0;
    let where = signedIn() ? 'synced to @' + auth.user.username : 'saved in this browser';
    let n = list.length;
    let counted = keysMode ? n + (n === 1 ? ' saved layout' : ' saved layouts') : n + (n === 1 ? ' samppl' : ' samppls');
    dom.beatsSub.textContent = n
      ? counted + ' · ' + where
      : where.charAt(0).toUpperCase() + where.slice(1);
    dom.beatsSignIn.hidden = !auth.on || !!auth.user;
    dom.beatsFootText.textContent = signedIn()
      ? 'Your samppls are saved to your account and show up on any device you sign in on.'
      : auth.on
        ? 'Samppls live in this browser. Sign in to keep them on every device.'
        : 'Samppls live in this browser. Clearing your browsing data removes them.';

    list.forEach(function (b) {
      let li = el('li', 'beat-row' + (b.id === current ? ' is-current' : ''));
      li.setAttribute('data-id', b.id);

      let play = el('button', 'beat-thumb');
      play.type = 'button';
      play.setAttribute('data-act', 'play');
      play.setAttribute('aria-label', (isKeys(b) ? 'Load ' : 'Play ') + b.name);
      let img = document.createElement('img');
      img.src = b.art || thumbUrl(b.videoId, true);
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      play.appendChild(img);
      let badge = el('span', 'beat-play');
      badge.innerHTML = isKeys(b) ? ICONS.keys : ICONS.play;
      play.appendChild(badge);
      li.appendChild(play);

      let meta = el('div', 'beat-meta');
      if (renamingId === b.id) {
        let input = document.createElement('input');
        input.className = 'beat-rename';
        input.value = b.name;
        input.maxLength = 60;
        input.setAttribute('aria-label', 'Samppl name');
        input.addEventListener('keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); commitRename(b.id, input.value); }
          if (e.key === 'Escape') { e.preventDefault(); renamingId = null; renderBeats(); }
        });
        input.addEventListener('blur', function () { if (renamingId === b.id) commitRename(b.id, input.value); });
        meta.appendChild(input);
        setTimeout(function () { input.focus(); input.select(); }, 0);
      } else {
        let name = el('div', 'beat-name');
        name.appendChild(el('span', 'beat-name-text', b.name));
        if (b.id === current) name.appendChild(el('span', 'beat-tag', 'On the keys'));
        meta.appendChild(name);
      }
      // Default names already are the song; only renamed beats repeat it.
      let song = songOnly(b.title) || cleanTitle(b.title) || 'YouTube video';
      let parts = [];
      if (b.name.indexOf(song) !== 0) parts.push(song);
      if (isKeys(b)) parts.push((b.layout === 16 ? '16' : '36') + ' keys saved', agoLabel(b.at));
      else parts.push((b.ms / 1000).toFixed(1) + 's', b.hits + (b.hits === 1 ? ' key' : ' keys'), agoLabel(b.at));
      meta.appendChild(el('div', 'beat-sub', parts.join(' · ')));
      li.appendChild(meta);

      let acts = el('div', 'beat-acts');
      [['share', 'Share ' + b.name], ['edit', 'Rename'], ['trash', 'Delete']].forEach(function (a) {
        let btn = el('button', 'icon-btn sm');
        btn.type = 'button';
        btn.setAttribute('data-act', a[0]);
        btn.setAttribute('aria-label', a[1]);
        btn.setAttribute('data-tip', a[1]);
        btn.innerHTML = ICONS[a[0]];
        acts.appendChild(btn);
      });
      li.appendChild(acts);
      dom.beatList.appendChild(li);
    });
  }

  function onBeatListClick(event) {
    let btn = event.target.closest('[data-act]');
    if (!btn) return;
    let row = btn.closest('.beat-row');
    let beat = row && findBeat(row.getAttribute('data-id'));
    if (!beat) return;
    let act = btn.getAttribute('data-act');
    if (act === 'play') { if (isKeys(beat)) loadKeys(beat); else loadBeat(beat); }
    else if (act === 'share') shareBeat(beat);
    else if (act === 'edit') { renamingId = beat.id; renderBeats(); }
    else if (act === 'trash') deleteBeat(beat.id);
  }

  function commitRename(id, value) {
    renamingId = null;
    let name = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    let list = readBeats().slice();
    let changed = null;
    list.forEach(function (b) { if (b.id === id && name && b.name !== name) { b.name = name; changed = b; } });
    writeBeats(list);
    renderBeats();
    if (changed) cloudRename(changed);
  }

  function deleteBeat(id) {
    let list = readBeats().slice();
    let index = -1;
    list.forEach(function (b, k) { if (b.id === id) index = k; });
    if (index === -1) return;
    lastDeleted = { beat: list[index], index: index };
    list.splice(index, 1);
    writeBeats(list);
    renderBeats();
    renderBeatsCount();
    cloudRemove(lastDeleted.beat);
    toast('Samppl deleted', null, 5000, { label: 'Undo', fn: undoDelete });
  }

  function undoDelete() {
    if (!lastDeleted) return;
    let list = readBeats().slice();
    let beat = lastDeleted.beat;
    list.splice(Math.min(lastDeleted.index, list.length), 0, beat);
    lastDeleted = null;
    writeBeats(list);
    cloudPush(beat);
    renderBeatsCount();
    if (!dom.beatsSheet.hidden) renderBeats();
  }

  function beatLayout(b) {
    let L = {
      videoId: b.videoId,
      title: b.title,
      layout: b.layout === 16 ? 16 : 36,
      length: CONFIG.LENGTHS.indexOf(Number(b.length)) !== -1 ? Number(b.length) : 0,
      times: b.times.map(function (t) { t = Number(t); return isFinite(t) && t >= 0 ? t : 0; }),
      take: decodeTake(b.take)
    };
    // Beats saved with extra sounds keep which sound each key plays.
    if (Array.isArray(b.ps) && b.ps.length === 36 && Array.isArray(b.xs)) {
      L.padSrc = b.ps.slice();
      L.extras = b.xs.filter(function (x) {
        return x && typeof x.id === 'string' && Array.isArray(x.p) && x.p.length === 36;
      }).slice(0, EXTRA_MAX).map(function (x) {
        return {
          id: x.id,
          title: typeof x.t === 'string' && x.t ? x.t.slice(0, 200) : 'Your sound',
          times: x.p.map(function (t) { t = Number(t); return isFinite(t) && t >= 0 ? t : 0; }),
          kit: x.x === 1
        };
      });
    }
    return L;
  }

  function shareBeat(b) {
    // A beat with extra sounds is shared only from the keys, so its extras get uploaded too.
    if (b.xs && b.xs.length) {
      let onKeys = state.videoId === b.videoId && state.duration > 0 && extras.length === b.xs.length &&
        b.xs.every(function (x, i) { return extras[i] && extras[i].id === x.id; }) &&
        JSON.stringify(b.ps) === JSON.stringify(state.padSrc);
      closeBeats();
      if (onKeys) { shareLink(); return; }
      loadBeat(b);
      toast('Opened it — tap Share to send it with its extra sounds', 'ok');
      return;
    }
    let L = beatLayout(b);
    let data = { v: 2, id: L.videoId, t: L.title, n: L.layout, l: L.length, p: L.times.map(function (t) { return round(t, 2); }) };
    if (!isKeys(b)) data.k = b.take;
    if (b.art) data.a = b.art;
    shareData(data, !isKeys(b), songOnly(b.title) || cleanTitle(b.title) || 'a song');
  }

  // Put a saved key layout back (loading its song if needed). Nothing plays.
  function loadKeys(b) {
    if (!started) { toast('Warming up — one second', 'warn'); return; }
    let L = beatLayout(b);
    L.take = null;
    closeBeats();
    stopReplay(true);
    stopAll(true);
    if (rec.status !== 'idle') { rec.status = 'idle'; clearTimeout(rec.timer); clearInterval(rec.clock); }
    state.layout = L.layout;
    state.length = L.length;
    renderSegs();
    if (L.videoId === state.videoId && state.duration) {
      if (kindOf(L.videoId) === 'yt') ensureHiddenYtVoices();
      state.times = L.times.map(function (t) { return round(clamp(t, 0, Math.max(0, state.duration - 0.2)), 2); });
      state.origTimes = state.times.slice();
      state.take = null;
      renderBoard();
      renderTimeline();
      renderRec();
      syncEditor();
      parkVoicesInitial(true);
      resetWarmState();
      saveSoon();
      toast('Keys loaded', 'ok');
    } else {
      pendingLayout = L;
      autoPlayTake = false;
      renderBoard();
      loadSong(L.videoId, L.title);
      toast('Loading the song with your saved keys…');
    }
  }

  // Put a saved beat back on the keys (loading its song if needed), then play it.
  function loadBeat(b) {
    if (!started) { toast('Warming up — one second', 'warn'); return; }
    let L = beatLayout(b);
    if (!L.take) { toast("That beat couldn't be read", 'error'); return; }
    if (kindOf(L.videoId) === 'yt') ensureHiddenYtVoices();
    closeBeats();
    stopReplay(true);
    stopAll(true);
    if (rec.status !== 'idle') { rec.status = 'idle'; clearTimeout(rec.timer); clearInterval(rec.clock); }
    state.layout = L.layout;
    state.length = L.length;
    renderSegs();

    if (L.videoId === state.videoId && state.duration) {
      if (kindOf(L.videoId) === 'yt') ensureHiddenYtVoices();
      state.times = L.times.map(function (t) { return round(clamp(t, 0, Math.max(0, state.duration - 0.2)), 2); });
      state.origTimes = state.times.slice();
      state.take = L.take;
      if (L.padSrc) restoreExtras(L.extras, L.padSrc);
      renderBoard();
      renderTimeline();
      renderRec();
      syncEditor();
      parkVoicesInitial(true);
      resetWarmState();
      saveSoon();
      setTimeout(playTake, 300);
    } else {
      pendingLayout = L;
      autoPlayTake = true;
      renderBoard();
      loadSong(L.videoId, L.title);
    }
  }

  /* ---------------------------------------------------------------------
     ACCOUNTS (optional)
     Backed by the Cloudflare Worker's /api (see worker/index.js). If that
     API isn't there (plain static hosting) or has no sign-in method set up,
     accounts stay off and nothing about them shows. Signing in only adds
     sync: My beats keeps working from localStorage either way, and beats
     carry `owner` + `synced` so we know which ones live in the account.
  --------------------------------------------------------------------- */
  const NUDGE_KEY = 'ytkeys_signin_nudged';
  const auth = { on: false, providers: {}, user: null, syncing: false, resync: false, menuOpen: false };

  const AUTH_ERRORS = {
    cancelled: 'Sign-in was cancelled',
    google: "Google sign-in didn't work — try again or use email",
    google_off: "Google sign-in isn't set up yet",
    link_expired: 'That sign-in link expired or was already used — ask for a new one'
  };

  async function api(method, path, body) {
    try {
      let res = await fetch(path, {
        method: method,
        credentials: 'same-origin',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      let data = null;
      try { data = await res.json(); } catch (err) { data = null; }
      return { ok: res.ok, status: res.status, data: data || {} };
    } catch (err) {
      return { ok: false, status: 0, data: {} };
    }
  }

  async function setupAccounts() {
    let params = new URLSearchParams(location.search);
    let justSignedIn = params.get('signed_in') === '1';
    let error = params.get('auth_error');
    let wantsSignIn = params.get('signin') === '1';   // from the landing page's Sign in
    if (justSignedIn || error || wantsSignIn) {
      params.delete('signed_in');
      params.delete('auth_error');
      params.delete('signin');
      let q = params.toString();
      try { history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash); } catch (err) { /* ignore */ }
    }

    let r = await api('GET', '/api/me');
    if (!r.ok || !r.data.providers) return; // static hosting: accounts off
    let p = r.data.providers;
    if (!p.google && !p.email) return;
    auth.on = true;
    auth.providers = p;
    document.body.classList.add('has-accounts');
    dom.authGoogle.hidden = !p.google;
    dom.authEmailForm.hidden = !p.email;
    dom.authOr.hidden = !(p.google && p.email);
    if (error) toast(AUTH_ERRORS[error] || "Sign-in didn't work — try again", 'warn', 5000);
    onUser(r.data.user, justSignedIn);
    if (wantsSignIn && !r.data.user) openAuth();

    // Opened the email link in another tab? Pick the session up on return.
    window.addEventListener('focus', function () {
      if (!auth.user && !dom.authModal.hidden && !dom.authStepSent.hidden) refreshMe();
    });
    window.addEventListener('online', function () { syncBeats(false); });
  }

  async function refreshMe() {
    let r = await api('GET', '/api/me');
    if (r.ok) onUser(r.data.user, true);
  }

  function signedIn() { return !!(auth.on && auth.user && auth.user.username); }

  function onUser(user, announce) {
    let prev = auth.user;
    auth.user = user || null;
    if (!user) {
      renderAccount();
      if (prev) dropAccountCopies(prev.id);
      return;
    }
    renderAccount();
    if (!user.username) {
      if (!dom.authModal.hidden) showAuthStep('name'); else openAuth('name');
      return;
    }
    if (!dom.authModal.hidden) closeAuth();
    syncBeats(!!announce);
  }

  /* --- sign-in dialog ------------------------------------------------- */
  function openAuth(step) {
    if (!auth.on) return;
    closeMenu();
    closeBeats();
    modalOpen = true;
    releaseEverything();
    document.body.classList.add('modal-open');
    dom.authModal.hidden = false;
    showAuthStep(step || 'start');
  }

  function closeAuth() {
    if (dom.authModal.hidden) return;
    if (!dom.authStepName.hidden && auth.user && !auth.user.username) return; // a username is required
    dom.authModal.hidden = true;
    modalOpen = false;
    document.body.classList.remove('modal-open');
  }

  function showAuthStep(step) {
    dom.authStepStart.hidden = step !== 'start';
    dom.authStepSent.hidden = step !== 'sent';
    dom.authStepName.hidden = step !== 'name';
    if (step === 'start' && auth.providers.email) setTimeout(function () { dom.authEmail.focus(); }, 40);
    if (step === 'name') {
      dom.nameInput.value = (auth.user && auth.user.suggested) || '';
      dom.nameHint.textContent = '3–20 letters, numbers or _';
      dom.nameHint.classList.remove('is-error');
      setTimeout(function () { dom.nameInput.focus(); dom.nameInput.select(); }, 40);
    }
  }

  function onGoogle() {
    saveNow();
    dom.authGoogle.disabled = true;
    location.href = '/api/auth/google';
  }

  async function onEmailSubmit(event) {
    event.preventDefault();
    let email = dom.authEmail.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      toast('That email looks off — check it and try again', 'warn');
      dom.authEmail.focus();
      return;
    }
    dom.authEmailBtn.disabled = true;
    dom.authEmailBtn.textContent = 'Sending…';
    let r = await api('POST', '/api/auth/email', { email: email });
    dom.authEmailBtn.disabled = false;
    dom.authEmailBtn.textContent = 'Email me a sign-in link';
    if (!r.ok) {
      toast(r.status === 429 ? 'Too many tries — wait a bit and try again'
        : r.data.error === 'invalid_email' ? 'That email looks off — check it and try again'
        : "Couldn't send the link — try again", 'error');
      return;
    }
    saveNow();
    dom.authSentTo.textContent = email;
    // Local testing only: the Worker returns devLink on localhost alone, and
    // the button is created here so production HTML never carries it.
    if (dom.authDevLink) dom.authDevLink.hidden = true;
    if (r.data.devLink) {
      if (!dom.authDevLink) {
        let a = document.createElement('a');
        a.className = 'btn btn-primary btn-block dev-link';
        a.id = 'authDevLink';
        a.textContent = 'Open the sign-in link (local testing)';
        dom.authSentTo.closest('p').insertAdjacentElement('afterend', a);
        dom.authDevLink = a;
      }
      dom.authDevLink.href = r.data.devLink;
      dom.authDevLink.hidden = false;
    }
    showAuthStep('sent');
  }

  function cleanUsername(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20);
  }

  async function onNameSubmit(event) {
    event.preventDefault();
    let name = cleanUsername(dom.nameInput.value);
    dom.nameInput.value = name;
    if (name.length < 3) { nameError('At least 3 characters'); return; }
    dom.nameSave.disabled = true;
    let r = await api('POST', '/api/me/username', { username: name });
    dom.nameSave.disabled = false;
    if (!r.ok) {
      if (r.status === 409) nameError('@' + name + ' is taken — try another');
      else if (r.status === 401) { onUser(null); closeAuthForce(); toast('You were signed out — sign in again', 'warn'); }
      else nameError("Couldn't save — check your connection and try again");
      return;
    }
    auth.user = r.data.user;
    dom.authStepName.hidden = true;
    closeAuth();
    renderAccount();
    syncBeats(true);
  }

  function closeAuthForce() {
    dom.authStepName.hidden = true;
    closeAuth();
  }

  function nameError(text) {
    dom.nameHint.textContent = text;
    dom.nameHint.classList.add('is-error');
    dom.nameInput.focus();
  }

  async function signOut() {
    closeMenu();
    let prev = auth.user;
    await api('POST', '/api/auth/logout');
    auth.user = null;
    if (prev) dropAccountCopies(prev.id);
    renderAccount();
    closeAuthForce();
    toast('Signed out. Your samppls are safe in your account', 'ok');
  }

  // Beats already safe in an account don't need to linger on this browser.
  function dropAccountCopies(userId) {
    let list = readBeats().filter(function (b) { return !(b.synced && b.owner === userId); });
    writeBeats(list);
    renderBeatsCount();
    if (!dom.beatsSheet.hidden) renderBeats();
  }

  /* --- menu behind the top-right button ------------------------------- */
  function onSettingsButton() {
    if (!auth.on || !auth.user) return;
    if (auth.menuOpen) closeMenu(); else openMenu();
  }

  function openMenu() {
    auth.menuOpen = true;
    dom.userMenu.hidden = false;
    dom.settingsBtn.setAttribute('aria-expanded', 'true');
  }

  function closeMenu() {
    if (!auth.menuOpen) return;
    auth.menuOpen = false;
    dom.userMenu.hidden = true;
    dom.settingsBtn.setAttribute('aria-expanded', 'false');
  }

  function renderAccount() {
    let inside = signedIn();
    let name = inside ? auth.user.username : '';
    if (dom.landingSignIn) dom.landingSignIn.hidden = !auth.on || !!auth.user;
    // Signed out: a sign-in button. Signed in: your initial, opening a menu.
    dom.topSignIn.hidden = !auth.on || !!auth.user;
    dom.topSignIn.classList.toggle('has-google', !!auth.providers.google);
    dom.topSignInLabel.innerHTML = auth.providers.google
      ? 'Sign in<span class="signin-with"> with Google</span>'
      : 'Sign in';
    dom.settingsBtn.hidden = !auth.on || !auth.user;
    if (!auth.user) closeMenu();
    dom.settingsBtn.classList.toggle('is-account', inside);
    dom.settingsAvatar.textContent = inside ? name.charAt(0).toUpperCase() : '';
    dom.settingsBtn.setAttribute('aria-label', inside ? 'Account: @' + name : 'Account');
    dom.settingsBtn.setAttribute('data-tip', inside ? '@' + name : 'Account');
    dom.menuHead.hidden = !inside;
    dom.menuSignIn.hidden = !!auth.user;
    dom.menuSignOut.hidden = !auth.user;
    if (inside) {
      dom.menuAvatar.textContent = name.charAt(0).toUpperCase();
      dom.menuName.textContent = '@' + name;
      dom.menuEmail.textContent = auth.user.email || '';
    }
    if (!dom.beatsSheet.hidden) renderBeats();
  }

  // A one-time nudge once someone has something worth keeping.
  function maybeNudge() {
    if (!auth.on || auth.user || readBeats().length < 2) return false;
    try {
      if (localStorage.getItem(NUDGE_KEY) === '1') return false;
      localStorage.setItem(NUDGE_KEY, '1');
    } catch (err) { return false; }
    toast("Saved. Sign in so you don't lose your samppls", 'ok', 7000, { label: 'Sign in', fn: function () { openAuth(); } });
    return true;
  }

  /* --- sync ----------------------------------------------------------- */
  function beatPayload(b) {
    return {
      id: b.id, name: b.name, videoId: b.videoId, title: b.title, layout: b.layout, length: b.length,
      times: b.times, take: b.take, ms: b.ms, hits: b.hits, at: b.at, art: b.art || '', kind: isKeys(b) ? 'keys' : 'beat'
    };
  }

  function markSynced(ids) {
    let uid = auth.user && auth.user.id;
    if (!uid || !ids.length) return;
    let list = readBeats().slice();
    list.forEach(function (b) { if (ids.indexOf(b.id) !== -1) { b.synced = true; b.owner = uid; } });
    writeBeats(list);
  }

  // The server said we're signed out (session expired or revoked).
  function lostSession() {
    if (!auth.user) return;
    onUser(null);
    toast('You were signed out — your samppls here are still saved', 'warn');
  }

  async function syncBeats(announce) {
    if (!signedIn()) return;
    if (auth.syncing) { auth.resync = true; return; }
    auth.syncing = true;
    let uid = auth.user.id;
    try {
      let r = await api('GET', '/api/beats');
      if (r.status === 401) { lostSession(); return; }
      if (!r.ok || !Array.isArray(r.data.beats)) throw new Error('sync failed');
      if (!auth.user || auth.user.id !== uid) return;
      let remote = {};
      r.data.beats.forEach(function (b) {
        b.synced = true;
        b.owner = uid;
        remote[b.id] = b;
      });

      // Beats made in this browser that aren't in the account yet.
      let uploads = readBeats().filter(function (b) { return !b.owner && !remote[b.id] && !isLocalAu(b.videoId); });
      let uploaded = [];
      if (uploads.length) {
        let u = await api('PUT', '/api/beats', { beats: uploads.map(beatPayload) });
        if (u.ok && Array.isArray(u.data.saved)) uploaded = u.data.saved;
      }

      // Rebuild from the account, keeping anything local that's unsent.
      let current = readBeats();
      let merged = Object.keys(remote).map(function (id) { return remote[id]; });
      current.forEach(function (b) {
        if (remote[b.id]) return;
        if (b.owner === uid) return;            // deleted on another device
        if (b.owner && b.owner !== uid) return; // left behind by another account
        if (uploaded.indexOf(b.id) !== -1) { b.synced = true; b.owner = uid; }
        merged.push(b);
      });
      merged.sort(function (a, b) { return b.at - a.at; });
      writeBeats(merged.slice(0, CONFIG.BEATS_MAX));
      renderBeatsCount();
      if (!dom.beatsSheet.hidden && !renamingId) renderBeats();
      if (announce) {
        toast(uploaded.length
          ? 'Signed in as @' + auth.user.username + ' · ' + uploaded.length + (uploaded.length === 1 ? ' samppl' : ' samppls') + ' saved to your account'
          : 'Signed in as @' + auth.user.username, 'ok');
      }
    } catch (err) {
      if (announce) toast("Signed in, but your samppls couldn't sync yet — they're safe here", 'warn');
    } finally {
      auth.syncing = false;
      if (auth.resync) { auth.resync = false; syncBeats(false); }
    }
  }

  async function cloudPush(beat) {
    if (!signedIn() || (beat.owner && beat.owner !== auth.user.id)) return;
    if (isLocalAu(beat.videoId)) return;
    let r = await api('PUT', '/api/beats', { beats: [beatPayload(beat)] });
    if (r.status === 401) { lostSession(); return; }
    if (r.ok && Array.isArray(r.data.saved)) markSynced(r.data.saved);
  }

  async function cloudRename(beat) {
    if (!signedIn()) return;
    if (beat.owner !== auth.user.id) { cloudPush(beat); return; }
    let r = await api('PATCH', '/api/beats/' + encodeURIComponent(beat.id), { name: beat.name });
    if (r.status === 404) cloudPush(beat);
  }

  async function cloudRemove(beat) {
    if (!signedIn() || beat.owner !== auth.user.id) return;
    await api('DELETE', '/api/beats/' + encodeURIComponent(beat.id));
  }

  /* ---------------------------------------------------------------------
     TOOLTIPS
     Anything with data-tip gets a small light pill (same look as the
     toast) after a short hover, or right away on keyboard focus. Mouse and
     pen only: touch screens skip them.
  --------------------------------------------------------------------- */
  function setupTooltips() {
    let tip = el('div', 'tip');
    tip.id = 'tip';
    document.body.appendChild(tip);
    let current = null;
    let timer = null;

    function place(target) {
      let r = target.getBoundingClientRect();
      let w = tip.offsetWidth;
      let h = tip.offsetHeight;
      let x = clamp(r.left + r.width / 2 - w / 2, 8, window.innerWidth - w - 8);
      let below = r.top - h - 10 < 8;
      let y = below ? r.bottom + 10 : r.top - h - 10;
      tip.style.left = Math.round(x) + 'px';
      tip.style.top = Math.round(y) + 'px';
      tip.classList.toggle('is-below', below);
    }

    function show(target) {
      let text = target.getAttribute('data-tip');
      if (!text || !document.body.contains(target)) return;
      tip.textContent = text;
      tip.setAttribute('role', 'tooltip');
      tip.classList.add('is-shown');
      place(target);
      target.setAttribute('aria-describedby', 'tip');
    }

    function hide() {
      clearTimeout(timer);
      if (current) current.removeAttribute('aria-describedby');
      current = null;
      tip.classList.remove('is-shown');
      tip.removeAttribute('role');
    }

    document.addEventListener('pointerover', function (e) {
      if (e.pointerType === 'touch') return;
      let target = e.target.closest ? e.target.closest('[data-tip]') : null;
      if (target === current) return;
      hide();
      if (!target) return;
      current = target;
      timer = setTimeout(function () { if (current === target) show(target); }, 380);
    });
    document.addEventListener('pointerout', function (e) {
      if (current && !current.contains(e.relatedTarget)) hide();
    });
    document.addEventListener('focusin', function (e) {
      let target = e.target.closest ? e.target.closest('[data-tip]') : null;
      if (!target) return;
      let visible = false;
      try { visible = e.target.matches(':focus-visible'); } catch (err) { visible = false; }
      if (!visible) return;
      hide();
      current = target;
      show(target);
    });
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('keydown', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
  }

  /* ---------------------------------------------------------------------
     START
  --------------------------------------------------------------------- */
  /* Landing preview: a drawn keyboard that plays a short pattern on loop,
     and lights up for real key presses before the app starts. */
  const DEMO_TIMES = [0.06, 0.31, 0.12, 0.55, 0.22, 0.71, 0.4, 0.86, 0.17, 0.63,
    0.09, 0.48, 0.27, 0.78, 0.35, 0.93, 0.14, 0.58, 0.67, 0.04,
    0.44, 0.81, 0.2, 0.52, 0.74, 0.29, 0.9, 0.38, 0.6,
    0.11, 0.84, 0.33, 0.69, 0.46, 0.25, 0.97];
  // [key, start step, length in steps] over a 16-step bar.
  const DEMO_PATTERN = [
    ['a', 0, 2], ['j', 0, 1], ['j', 2, 1], ['f', 4, 3], ['k', 4, 1], ['j', 6, 1],
    ['a', 8, 2], ['j', 8, 1], ['l', 10, 1], ['g', 12, 2], ['k', 12, 1], ['3', 14, 2]
  ];
  let demo = { keys: [], marks: [], timer: 0, step: 0, live: {}, startedAt: 0 };

  function buildDemo() {
    let board = document.getElementById('demoBoard');
    let tl = document.getElementById('demoTl');
    if (!board || !tl) return;
    LAYOUTS[36].forEach(function (row, r) {
      let rowEl = document.createElement('div');
      rowEl.className = 'demo-row r' + r;
      row.split('').forEach(function (ch) {
        let i = CANON.indexOf(ch);
        let key = document.createElement('div');
        key.className = 'demo-key';
        key.innerHTML = '<span>' + ch.toUpperCase() + '</span>';
        demo.keys[i] = key;
        rowEl.appendChild(key);
      });
      board.appendChild(rowEl);
    });
    DEMO_TIMES.forEach(function (t, i) {
      let m = document.createElement('i');
      m.style.left = (3 + t * 94) + '%';
      demo.marks[i] = m;
      tl.appendChild(m);
    });
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    demo.startedAt = Date.now();
    demo.timer = setInterval(demoTick, 150);
  }

  function demoKey(i, on) {
    if (i < 0 || !demo.keys[i]) return;
    demo.keys[i].classList.toggle('is-on', on);
    if (demo.marks[i]) demo.marks[i].classList.toggle('is-on', on);
  }

  function demoTick() {
    let s = demo.step % 16;
    DEMO_PATTERN.forEach(function (n) {
      let i = CANON.indexOf(n[0]);
      if (n[1] === s) { demoKey(i, true); demo.live[i] = n[2]; }
    });
    Object.keys(demo.live).forEach(function (k) {
      if (demo.live[k]-- <= 0) { demoKey(Number(k), false); delete demo.live[k]; }
    });
    demo.step++;
    let clock = document.getElementById('demoClock');
    if (clock) {
      let sec = Math.floor((Date.now() - demo.startedAt) / 1000) % 60;
      clock.textContent = '0:' + (sec < 10 ? '0' : '') + sec;
    }
  }

  function stopDemo() { clearInterval(demo.timer); }

  /* The landing demo plays a real beat: press play and the actual engine
     loads the song and replays a recorded beat, lighting the drawn keys;
     afterwards the visitor can jam along on their own keyboard.
     LANDING_DEMO_SHARE can name a short link (app.samppl.space/b/<id>) to
     play instead of the built-in placeholder. */
  const LANDING_DEMO_SHARE = '';
  const LANDING_DEMO = {"v": 2, "id": "5yBBaK1vGh4", "t": "Imogen Heap - Just For Now (Official Audio)", "n": 36, "l": 0,
    "p": [26.8, 32.39, 37.98, 43.57, 49.17, 54.76, 60.35, 65.94, 71.54, 77.13, 82.72, 88.31, 93.91, 99.5, 105.09, 110.69, 116.28, 121.87,
      127.46, 133.06, 0.6, 2.9, 5.2, 7.6, 10.0, 12.4, 14.8, 17.2, 19.6, 138.65, 144.24, 149.83, 155.43, 161.02, 166.61, 172.2],
    "k": "k.0.23,m.29.23,l.4i.23,n.6r.23,k.90.23,m.b9.23,o.di.23,n.fs.23,p.i1.23,q.ka.23,o.mj.23,n.os.23,k.r1.23,m.ta.23,r.vj.23,s.xs.23"};
  let demoEngine = false;   // the real engine is running on the landing page
  let noSave = false;       // the demo never overwrites anyone's saved song

  function setDemoUi(mode) {
    let btn = document.getElementById('demoPlay');
    if (!btn) return;
    btn.classList.toggle('is-loading', mode === 'loading');
    btn.classList.toggle('is-playing', mode === 'playing');
    document.getElementById('demoPlayLabel').textContent =
      mode === 'loading' ? 'Loading the samppl…' : mode === 'playing' ? 'Stop' : mode === 'ready' ? 'Play again' : 'Play the samppl';
    if (mode === 'ready' || mode === 'playing') {
      document.getElementById('demoHint').textContent = 'Now you: hold any key on your keyboard to play the song.';
    }
  }

  async function onDemoPlay() {
    if (demoEngine) {
      if (!started || !state.duration || !state.take) return;
      if (replay.on) stopReplay(); else playTake();
      return;
    }
    demoEngine = true;
    noSave = true;
    setDemoUi('loading');
    let data = LANDING_DEMO;
    if (LANDING_DEMO_SHARE) {
      try {
        let res = await fetch('/api/share/' + encodeURIComponent(LANDING_DEMO_SHARE));
        let body = res.ok ? await res.json() : null;
        if (body && body.data) data = body.data;
      } catch (err) { /* keep the built-in beat */ }
    }
    let L = normalizeLayout(data);
    if (!L || !L.take) { demoEngine = false; setDemoUi('idle'); return; }
    stopDemo();
    demo.keys.forEach(function (k, i) { demoKey(i, false); });
    let thumb = document.getElementById('demoThumb');
    if (thumb && kindOf(L.videoId) === 'yt') thumb.src = thumbUrl(L.videoId, true);
    state.videoId = L.videoId;
    state.title = L.title;
    state.layout = L.layout;
    state.length = L.length;
    state.times = L.times.slice();
    pendingLayout = L;
    autoPlayTake = true;
    gatePassed = true;
    useKind(kindOf(L.videoId));
    maybeStart();
  }

  // Put the drawn timeline marks where the demo's keys really start.
  function placeDemoMarks() {
    if (!state.duration) return;
    demo.marks.forEach(function (m, i) { if (m) m.style.left = (3 + clamp(state.times[i] / state.duration, 0, 1) * 94) + '%'; });
  }

  function setupGate() {
    // On the app's own address the keys load straight away (no start
    // screen). Browsers still need one tap or key press before sound is
    // allowed, so the first key pressed both turns sound on and plays.
    // Shared links keep their screen: it says what you're about to hear.
    if (!dom.gate || (SITE_MODE === 'app' && !(bootFromShare && pendingLayout))) { skipGate(); return; }
    if (!(bootFromShare && pendingLayout)) {
      buildDemo();
      startHeroWords();
    }
    if (bootFromShare && pendingLayout) {
      let name = songOnly(pendingLayout.title) || 'a song';
      if (name.length > 48) name = name.slice(0, 45) + '…';
      dom.gate.classList.add('is-share');
      let k = kindOf(pendingLayout.videoId);
      dom.gateNote.textContent = (k === 'au' ? 'Plays right here in your browser.' : k === 'sc' ? 'Plays through SoundCloud.' : 'Plays through YouTube.') +
        ' Nothing to install.' + (shareFlips >= 2 ? ' ' + shareFlips + ' samppls made from this ' + (k === 'au' ? 'sound' : 'track') + ' so far.' : '');
      let who = shareBy ? '@' + shareBy : 'Someone';
      if (pendingLayout.take) {
        dom.gateEyebrow.textContent = 'A samppl for you';
        dom.gateTitle.textContent = who + ' shared a samppl, give it a go <3';
        dom.gateSub.textContent = k === 'au'
          ? 'Made out of a sound they caught, on their keys. Hit play, then make your own.'
          : 'Made out of “' + name + '” on their keyboard. Hit play, then make your own.';
        dom.gateBtnLabel.textContent = 'Play the samppl';
      } else {
        dom.gateEyebrow.textContent = 'A song set up for you';
        dom.gateTitle.textContent = k === 'au' ? 'A sound, ready to play.' : '“' + name + '”, ready to play.';
        dom.gateSub.textContent = who + (k === 'au' ? ' turned a sound into keys for you.' : ' set this song up as a keyboard for you.') + ' Hold any key to play a part of it.';
        dom.gateBtnLabel.textContent = 'Start playing';
      }
    }
  }

  function skipGate() {
    gatePassed = true;
    stopDemo();
    if (dom.gate) {
      dom.gate.hidden = true;
      dom.gate.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('gate-open');
    maybeStart();
  }

  // Hero: "Turn any song into" + a word that keeps changing (Luma-style).
  // 'samppl' shows as the Allo Pop logo itself (and stays up a little longer).
  const HERO_WORDS = ['samppl', 'a drum kit.', 'an instrument.'];
  // Logo pop: replay the glitch on every hover-in and every tap. A class (not
  // :hover/:active) so a quick tap doesn't cut it short and it always restarts.
  function bindBrandPop() {
    function pop(el) {
      el.classList.remove('is-pop');
      void el.offsetWidth;
      el.classList.add('is-pop');
      clearTimeout(el._popT);
      el._popT = setTimeout(function () { el.classList.remove('is-pop'); }, 560);
    }
    document.addEventListener('pointerover', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      let b = e.target.closest && e.target.closest('.brand');
      if (!b || (e.relatedTarget && b.contains(e.relatedTarget))) return;
      pop(b);
    }, { passive: true });
    document.addEventListener('pointerdown', function (e) {
      let b = e.target.closest && e.target.closest('.brand');
      if (b) pop(b);
    }, { passive: true });
  }

  const POP_LOGO = '<span class="brand-pop" aria-hidden="true"><i>s</i><i>a</i><i>m</i><i>p</i><i>p</i><i>l</i></span>' +
    '<span class="vh">samppl</span>';

  // Pop-letter words: white letters, each ringed in the next pop colour
  // (the logo keeps the full colour fill; these are its quieter cousins).
  const POP_RINGS = ['#FF5FA8', '#FF9A2E', '#FFD93D', '#8BEA3A', '#45D7FF', '#FFC9A8'];
  const POP_TILTS = [-5, 3, -3, 4, -4, 5, -2];
  function popLetters(text) {
    let html = '<span class="pop-word" aria-hidden="true">';
    let k = 0;
    for (const ch of text) {
      if (ch === ' ') { html += ' '; continue; }
      let safe = ch.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      html += '<i style="--c:' + POP_RINGS[k % POP_RINGS.length] + ';--r:' + POP_TILTS[k % POP_TILTS.length] + 'deg;--k:' + k + '">' + safe + '</i>';
      k++;
    }
    return html + '</span><span class="vh">' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</span>';
  }
  window.sampplPopLetters = popLetters;   // landing.js uses it for "you love."

  function showHeroWord(word, text) {
    let isLogo = text === 'samppl';
    word.classList.toggle('is-logo', isLogo);
    word.classList.toggle('is-popword', !isLogo);
    if (isLogo) word.innerHTML = POP_LOGO; else word.innerHTML = popLetters(text);
    // landing.js listens for this to celebrate the logo's arrival
    document.dispatchEvent(new CustomEvent('samppl:heroword', { detail: { text: text, logo: isLogo } }));
  }

  function startHeroWords() {
    let word = document.getElementById('heroWord');
    if (!word) return;
    // Render the first word immediately, but dispatch the initial event after
    // deferred landing.js has built the floating cards and attached its burst listener.
    let first = HERO_WORDS[0];
    let isLogo = first === 'samppl';
    word.classList.toggle('is-logo', isLogo);
    word.classList.toggle('is-popword', !isLogo);
    if (isLogo) word.innerHTML = POP_LOGO; else word.innerHTML = popLetters(first);
    setTimeout(function () {
      document.dispatchEvent(new CustomEvent('samppl:heroword', { detail: { text: first, logo: isLogo } }));
    }, 0);
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let k = 0;
    (function next() {
      setTimeout(function () {
        if (gatePassed && !demoEngine) { next(); return; }
        word.classList.add('is-out');
        setTimeout(function () {
          k = (k + 1) % HERO_WORDS.length;
          showHeroWord(word, HERO_WORDS[k]);
          word.classList.remove('is-out');
          next();
        }, 360);
      }, HERO_WORDS[k] === 'samppl' ? 3600 : 2400);
    })();
  }

  function onGateClick() {
    if (SITE_MODE === 'landing') { location.href = APP_URL + (location.hash || ''); return; }
    if (gatePassed) return;
    gatePassed = true;
    stopDemo();
    if (dom.gateBtn) dom.gateBtn.disabled = true;
    if (dom.gate) {
      dom.gate.classList.add('is-out');
      dom.gate.setAttribute('aria-hidden', 'true');
      setTimeout(function () { dom.gate.hidden = true; }, 420);
    }
    document.body.classList.remove('gate-open');
    if (!state.duration || warmupRun.active) showLoader('boot');
    else finishLoader(true);
    maybeStart();
  }

  function maybeStart() {
    if (!gatePassed || started || waitingForStart) return;
    waitingForStart = true;
    let began = Date.now();
    (function tick() {
      if (!gatePassed || started) { waitingForStart = false; return; }
      // A recorded/opened sound needs no players: start straight away.
      if (activeKind === 'au' || activeKind === 'none') { waitingForStart = false; startSession(); return; }
      let needAll = autoPlayTake || activeKind === 'sc';
      let allReady = !needAll || slots.every(function (s) { return s.ready; });
      if (slots[0].ready && (allReady || Date.now() - began > 2600)) {
        waitingForStart = false;
        startSession();
        return;
      }
      if (Date.now() - began > 8000) {
        waitingForStart = false;
        if (slots[0].ready) startSession();
        else {
          finishLoader(true);
          toast("Can't reach YouTube — check your connection or ad-blocker", 'error');
        }
        return;
      }
      setTimeout(tick, 120);
    })();
  }

  function startSession() {
    if (started) return;
    started = true;
    if (activeKind === 'none') return;     // empty start: nothing to load until a source is picked
    if (activeKind === 'sc') slots.forEach(function (s) { if (s.ready) unlockSlot(s.index); });
    else if (slots[0].ready) unlockSlot(0);
    clearTimeout(startLoadTimer);
    let targetId = state.videoId || CONFIG.DEFAULT_VIDEO.id;
    let targetTitle = state.title || CONFIG.DEFAULT_VIDEO.title;
    // Voice 0 already initialized with targetId on YouTube: poll duration right
    // away instead of waiting 700 ms and calling loadVideoById() a second time.
    if (activeKind === 'yt' && ytVoice0StartId === targetId && slots[0].ready) {
      state.videoId = targetId;
      state.title = targetTitle;
      state.duration = 0;
      loadFailed = false;
      loadMuted = true;
      loadGuardUntil = Date.now() + 2500;
      clearTimeout(pollTimer);
      loadToken += 1;
      let tok = loadToken;
      setTitle(state.title, 'Loading…');
      document.body.classList.add('is-loading');
      pollDuration(tok);
      // Fallback if autoplay-muted didn't populate metadata on its own.
      startLoadTimer = setTimeout(function () {
        if (tok === loadToken && !state.duration && !loadFailed && slots[0].player && slots[0].ready) {
          try { slots[0].player.mute(); slots[0].player.loadVideoById({ videoId: targetId }); } catch (err) { /* ignore */ }
        }
      }, 1200);
    } else {
      startLoadTimer = setTimeout(function () {
        loadSong(targetId, targetTitle);
      }, activeKind === 'au' ? 0 : 400);
    }
    setTimeout(function () {
      slots.forEach(function (s) {
        if ((loadMuted && s.index === 0) || s.warmingJob || s.awaitingUnlock) return;
        try { if (s.player) { s.player.unMute(); s.player.setVolume(100); } } catch (err) { /* ignore */ }
      });
    }, 1600);
  }

  /* ---------------------------------------------------------------------
     BOOT
  --------------------------------------------------------------------- */
  function bindEvents() {
    if (dom.gateBtn) dom.gateBtn.addEventListener('click', onGateClick);
    let demoBtn = document.getElementById('demoPlay');
    if (demoBtn) demoBtn.addEventListener('click', onDemoPlay);
    document.querySelectorAll('#hearLink, .js-hear').forEach(function (link) {
      link.addEventListener('click', function (e) {
        let hear = document.getElementById('hear');
        if (!hear) return;
        e.preventDefault();
        hear.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
    document.querySelectorAll('.js-start').forEach(function (b) { b.addEventListener('click', onGateClick); });
    dom.settingsBtn.addEventListener('click', onSettingsButton);
    dom.menuSignIn.addEventListener('click', function () { openAuth(); });
    dom.menuBeats.addEventListener('click', function () { closeMenu(); openBeats('beats'); });
    dom.menuSignOut.addEventListener('click', signOut);
    if (dom.landingSignIn) dom.landingSignIn.addEventListener('click', function () {
      // The landing page has no accounts of its own: open the app's sign-in.
      if (SITE_MODE === 'landing') { location.href = APP_URL + (APP_URL.indexOf('?') >= 0 ? '&' : '?') + 'signin=1'; return; }
      openAuth();
    });
    dom.beatsSignIn.addEventListener('click', function () { openAuth(); });
    dom.authGoogle.addEventListener('click', onGoogle);
    dom.authEmailForm.addEventListener('submit', onEmailSubmit);
    dom.authBack.addEventListener('click', function () { showAuthStep('start'); });
    dom.nameForm.addEventListener('submit', onNameSubmit);
    dom.nameInput.addEventListener('input', function () {
      let v = cleanUsername(dom.nameInput.value);
      if (v !== dom.nameInput.value) dom.nameInput.value = v;
      dom.nameHint.textContent = '3–20 letters, numbers or _';
      dom.nameHint.classList.remove('is-error');
    });
    dom.nameSignOut.addEventListener('click', signOut);
    document.querySelectorAll('.js-auth-close').forEach(function (b) { b.addEventListener('click', closeAuth); });
    dom.authModal.addEventListener('click', function (e) { if (e.target === dom.authModal) closeAuth(); });
    bindBrandPop();
    dom.beatsBtn.addEventListener('click', function () { openBeats('beats'); });
    dom.keysBtn.addEventListener('click', function () { openBeats('keys'); });
    dom.beatsClose.addEventListener('click', closeBeats);
    dom.beatsSheet.addEventListener('click', function (e) { if (e.target === dom.beatsSheet) closeBeats(); });
    dom.beatsStart.addEventListener('click', function () {
      let keysMode = libraryMode === 'keys';
      closeBeats();
      if (keysMode) saveKeys();
      else if (rec.status === 'idle') toggleRec();
    });
    dom.beatList.addEventListener('click', onBeatListClick);
    window.addEventListener('storage', function (e) {
      if (e.key !== CONFIG.BEATS_KEY) return;
      beatsCache = null;
      renderBeatsCount();
      if (!dom.beatsSheet.hidden && !renamingId) renderBeats();
    });
    dom.shareBtn.addEventListener('click', onShare);
    dom.shareBtn.addEventListener('pointerdown', prefetchShare);
    dom.saveKeys.addEventListener('click', saveKeys);

    dom.omnibox.addEventListener('submit', onOmniSubmit);
    dom.omniInput.addEventListener('focus', function () { if (!dom.omniInput.value.trim()) showPicks(); else onOmniInput(); });
    dom.omniInput.addEventListener('input', onOmniInput);
    dom.omniInput.addEventListener('blur', function () { setTimeout(closePanel, 120); });
    dom.omniInput.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closePanel(); dom.omniInput.blur(); }
    });
    dom.omniInput.addEventListener('paste', function () {
      setTimeout(function () {
        let v = dom.omniInput.value;
        if ((parseVideoId(v) && /youtu/i.test(v)) || parseSoundCloud(v) || /on\.soundcloud\.com\//i.test(v)) onOmniSubmit();
      }, 0);
    });

    dom.recBtn.addEventListener('click', toggleRec);
    dom.takePlay.addEventListener('click', playTake);
    dom.takeClear.addEventListener('click', clearTake);
    dom.shuffleBtn.addEventListener('click', onShuffle);
    dom.lengthSeg.addEventListener('click', function (e) {
      let b = e.target.closest('button');
      if (b) setLength(Number(b.getAttribute('data-len')));
    });
    dom.layoutSeg.addEventListener('click', function (e) {
      let b = e.target.closest('button');
      if (b) setLayout(Number(b.getAttribute('data-layout')));
    });

    dom.tlTrack.addEventListener('pointerdown', onTimelineDown);
    dom.tlTrack.addEventListener('pointermove', onTimelineMove);
    dom.tlTrack.addEventListener('pointerup', onTimelineUp);
    dom.tlTrack.addEventListener('pointercancel', onTimelineUp);
    dom.nudgeDown.addEventListener('click', function () { nudge(-0.1); });
    dom.nudgeUp.addEventListener('click', function () { nudge(0.1); });
    dom.captureBtn.addEventListener('click', captureCurrent);
    dom.focusShield.addEventListener('click', reclaimFocus);

    dom.resetKey.addEventListener('click', resetKey);
    dom.resetAll.addEventListener('click', resetAllKeys);
    dom.srcTabs.addEventListener('click', onSrcTabsClick);
    dom.srcTabs.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('src-tab-ex')) { e.preventDefault(); switchSource(Number(e.target.getAttribute('data-src'))); }
    });
    dom.addSheetClose.addEventListener('click', cancelAdd);
    dom.addSheet.addEventListener('click', function (e) { if (e.target === dom.addSheet) cancelAdd(); });
    dom.addSheet.querySelectorAll('.add-opt[data-role]').forEach(function (b) {
      b.addEventListener('click', function () { chooseAdd(b.getAttribute('data-role')); });
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') cancelAdd(); });
    dom.topSignIn.addEventListener('click', function () {
      if (auth.providers.google) onGoogle(); else openAuth();
    });

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('pointerup', onPadPointerUp);
    window.addEventListener('pointercancel', onPadPointerCancel);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', function () { dom.focusShield.hidden = true; });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { releaseEverything(); coolAllSlots(); if (metro.on) stopMetro(); if (groove.on) stopDrums(); }
    });
    document.addEventListener('pointerdown', function (e) {
      let t = e.target && e.target.closest ? e.target : null;
      if (!t || !t.closest('.omnibox')) closePanel();
      if (auth.menuOpen && (!t || (!t.closest('#userMenu') && !t.closest('#settingsBtn')))) closeMenu();
      if (metro.popOpen && (!t || !t.closest('#metroWrap'))) closeMetroPop();
      if (groove.popOpen && (!t || !t.closest('#drumWrap'))) closeDrumPop();
    });
    bindMetroEvents();
    bindDrumEvents();
    bindLayerEvents();
    bindMore();
    bindShareAndStory();
    bindSourceBar();
  }

  /* ---------------------------------------------------------------------
     METRONOME (sample-accurate Web Audio lookahead click + Tap tempo)
     Quiet at rest, flashes pop yellow on beat 1 / peach on beats 2-4.
  --------------------------------------------------------------------- */
  const METRO_KEY = 'ytkeys_metro_v1';
  const METRO_LEVELS = [
    { name: 'Soft', gain: 0.24 },
    { name: 'Medium', gain: 0.48 },
    { name: 'Loud', gain: 0.78 }
  ];
  const metro = {
    on: false,
    popOpen: false,
    bpm: 100,
    accent: true,
    level: 1,
    beat: 0,
    ctx: null,
    timer: null,
    nextTime: 0,
    visualTimers: [],
    taps: [],
    ticks: 0,
    lastClick: 0,     // AudioContext time of the latest scheduled beat (the beat grid)
    step: 0,          // next 1/16 step of the bar (0..15) the clock will schedule
    barAt: 0,         // AudioContext time of the latest scheduled bar start
    snap: 16          // 0 = off, 16 = snap taps to 1/16 notes, 8 = to 1/8 notes (on for first-timers)
  };

  /* Drum loop (mods/groove.js, loaded on first use). It plays on the same
     clock as the metronome, so BPM, tap tempo and Snap to beat all follow it. */
  const DRUMS_KEY = 'samppl_drums_v1';
  const groove = {
    on: false,
    pattern: 'lofi',
    vol: 0.8,
    auto: true,        // start with the first key on the starter kit (until you stop the drums yourself)
    eng: null,
    loading: null,
    byReplay: false,   // started by a replay: stops with it
    popOpen: false,
    vis: []
  };

  function loadMetroPrefs() {
    try {
      let saved = JSON.parse(localStorage.getItem(METRO_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        if (saved.bpm >= 40 && saved.bpm <= 220) metro.bpm = Math.round(saved.bpm);
        if (typeof saved.accent === 'boolean') metro.accent = saved.accent;
        if (saved.level === 0 || saved.level === 1 || saved.level === 2) metro.level = saved.level;
        if (saved.snap === 0 || saved.snap === 8 || saved.snap === 16) metro.snap = saved.snap;
      }
    } catch (err) { /* ignore */ }
  }

  function saveMetroPrefs() {
    try {
      localStorage.setItem(METRO_KEY, JSON.stringify({ bpm: metro.bpm, accent: metro.accent, level: metro.level, snap: metro.snap }));
    } catch (err) { /* ignore */ }
  }

  function ensureMetroCtx() {
    if (!metro.ctx) audioCtx();
    if (!metro.ctx) return null;
    if (metro.ctx.state === 'suspended') {
      try { metro.ctx.resume(); } catch (err) { /* ignore */ }
    }
    return metro.ctx;
  }

  function scheduleMetroClick(time, beatIdx) {
    let ctx = metro.ctx;
    if (!ctx) return;
    let isDown = metro.accent && beatIdx === 0;
    let baseGain = METRO_LEVELS[metro.level].gain;
    let peak = baseGain * (isDown ? 1.0 : 0.64);

    // Musical woodblock click: short pitched sine+triangle drop, zero harshness.
    let osc = ctx.createOscillator();
    let gain = ctx.createGain();
    osc.type = isDown ? 'triangle' : 'sine';
    let f0 = isDown ? 1240 : 860;
    let f1 = isDown ? 860 : 620;
    let dur = isDown ? 0.032 : 0.024;
    osc.frequency.setValueAtTime(f0, time);
    osc.frequency.exponentialRampToValueAtTime(f1, time + 0.016);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peak, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + dur + 0.005);

    let delayMs = Math.max(0, Math.round((time - ctx.currentTime) * 1000));
    let vt = setTimeout(function () {
      metro.ticks += 1;
      flashMetroBeat(beatIdx);
    }, delayMs);
    metro.visualTimers.push(vt);
    if (metro.visualTimers.length > 16) metro.visualTimers.shift();
  }

  function flashMetroBeat(beatIdx) {
    if (!metro.on) return;
    let isDown = metro.accent && beatIdx === 0;
    if (dom.metroDot) {
      dom.metroDot.classList.remove('is-hit', 'is-downbeat');
      void dom.metroDot.offsetWidth;
      dom.metroDot.classList.add(isDown ? 'is-downbeat' : 'is-hit');
      setTimeout(function () {
        if (dom.metroDot) dom.metroDot.classList.remove('is-hit', 'is-downbeat');
      }, 110);
    }
    if (dom.metroBeats) {
      let dots = dom.metroBeats.children;
      for (let i = 0; i < dots.length; i++) dots[i].classList.toggle('is-lit', i === beatIdx);
      setTimeout(function () {
        if (!metro.on && dom.metroBeats) {
          for (let i = 0; i < dots.length; i++) dots[i].classList.remove('is-lit');
        }
      }, 160);
    }
  }

  /* One clock for the metronome click, the drum loop and Snap to beat: a
     look-ahead scheduler on the AudioContext clock (Chris Wilson pattern)
     walking 1/16 steps. setInterval only wakes it up; every sound is
     scheduled at an exact AudioContext time. It runs while the click OR the
     drums are on, and Snap uses its beat grid either way. */
  function clockOn() { return metro.on || groove.on; }

  function metroScheduler() {
    if (!clockOn() || !metro.ctx) return;
    let lookahead = 0.12;
    while (metro.nextTime < metro.ctx.currentTime + lookahead) {
      let sixteenth = 60 / metro.bpm / 4;
      let s = metro.step;
      if (s % 4 === 0) {
        if (s === 0) metro.barAt = metro.nextTime;
        if (metro.on) scheduleMetroClick(metro.nextTime, s / 4);
        if (groove.on) flashDrumsAt(metro.nextTime, s / 4);
        metro.lastClick = metro.nextTime;
      }
      if (groove.on && groove.eng) groove.eng.schedule(groove.pattern, s, metro.nextTime, sixteenth);
      metro.nextTime += sixteenth;
      metro.step = (s + 1) % 16;
    }
  }

  // Start the clock unless it already runs: 1/16 step `step` falls at `at`.
  function startClock(at, step) {
    let ctx = ensureMetroCtx();
    if (!ctx) return false;
    if (metro.timer) return true;
    metro.step = step || 0;
    metro.nextTime = Math.max(at || 0, ctx.currentTime + 0.01);
    metro.lastClick = 0;
    metro.barAt = metro.nextTime - metro.step * (60 / metro.bpm / 4);
    metro.timer = setInterval(metroScheduler, 25);
    metroScheduler();
    return true;
  }

  function stopClockIfIdle() {
    if (clockOn()) return;
    clearInterval(metro.timer);
    metro.timer = null;
    metro.lastClick = 0;
  }

  function startMetro() {
    let ctx = ensureMetroCtx();
    if (!ctx) { toast('Audio is not available in this browser', 'warn'); return; }
    metro.on = true;
    startClock(ctx.currentTime + 0.025, 0);   // already running for the drums: the click joins on the next beat
    renderMetro();
  }

  function stopMetro() {
    metro.on = false;
    stopClockIfIdle();
    metro.visualTimers.forEach(clearTimeout);
    metro.visualTimers = [];
    if (dom.metroDot) dom.metroDot.classList.remove('is-hit', 'is-downbeat');
    if (dom.metroBeats) {
      for (let i = 0; i < dom.metroBeats.children.length; i++) {
        dom.metroBeats.children[i].classList.remove('is-lit');
      }
    }
    renderMetro();
  }

  function toggleMetro() {
    if (metro.on) stopMetro(); else startMetro();
  }

  function setMetroBpm(val) {
    let n = Math.round(clamp(Number(val) || 100, 40, 220));
    metro.bpm = n;
    renderMetro();
    saveMetroPrefs();
  }

  function tapMetro() {
    let t = now();
    if (metro.taps.length && t - metro.taps[metro.taps.length - 1] > 2200) metro.taps = [];
    metro.taps.push(t);
    if (metro.taps.length > 6) metro.taps.shift();
    if (dom.metroTap) {
      dom.metroTap.classList.add('is-tapped');
      setTimeout(function () { if (dom.metroTap) dom.metroTap.classList.remove('is-tapped'); }, 110);
    }
    if (metro.taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < metro.taps.length; i++) sum += metro.taps[i] - metro.taps[i - 1];
      let avgMs = sum / (metro.taps.length - 1);
      if (avgMs > 250 && avgMs < 1600) {
        setMetroBpm(60000 / avgMs);
        if (clockOn() && metro.ctx) {
          // Resync phase cleanly to the user's tap: the tap was beat 1.
          metro.step = 4;
          metro.barAt = metro.ctx.currentTime;
          metro.nextTime = metro.ctx.currentTime + (60 / metro.bpm);
        }
      }
    }
  }

  function openMetroPop() {
    if (!dom.metroPop) return;
    metro.popOpen = true;
    dom.metroPop.hidden = false;
    // Keep popover cleanly inside viewport on every desktop & phone width.
    if (dom.metroWrap) {
      let r = dom.metroWrap.getBoundingClientRect();
      let alignRight = r.left + 230 > window.innerWidth - 12 && r.right >= 230;
      dom.metroPop.style.left = alignRight ? 'auto' : '0';
      dom.metroPop.style.right = alignRight ? '0' : 'auto';
    }
    if (dom.metroOpen) dom.metroOpen.setAttribute('aria-expanded', 'true');
  }

  function closeMetroPop() {
    if (!dom.metroPop) return;
    metro.popOpen = false;
    dom.metroPop.hidden = true;
    if (dom.metroOpen) dom.metroOpen.setAttribute('aria-expanded', 'false');
  }

  function syncMetroInputWidth() {
    if (!dom.metroInput) return;
    let len = Math.max(2, Math.min(3, String(dom.metroInput.value || '').length));
    dom.metroInput.style.width = len + 'ch';
  }

  function renderMetro() {
    if (!dom.metroPill) return;
    dom.metroPill.classList.toggle('is-on', metro.on);
    if (dom.metroToggle) {
      dom.metroToggle.setAttribute('aria-pressed', metro.on ? 'true' : 'false');
      dom.metroToggle.classList.toggle('is-on', metro.on);
    }
    if (dom.metroToggleLabel) dom.metroToggleLabel.textContent = metro.on ? 'Stop' : 'Start';
    if (dom.metroBpmTxt) dom.metroBpmTxt.textContent = String(metro.bpm);
    if (dom.metroInput && document.activeElement !== dom.metroInput) dom.metroInput.value = String(metro.bpm);
    syncMetroInputWidth();
    if (dom.metroAccent) dom.metroAccent.setAttribute('aria-pressed', metro.accent ? 'true' : 'false');
    if (dom.metroVol) dom.metroVol.textContent = METRO_LEVELS[metro.level].name;
    if (dom.metroSnap) {
      dom.metroSnap.textContent = 'Snap to beat · ' + (metro.snap ? '1/' + metro.snap : 'off');
      dom.metroSnap.setAttribute('aria-pressed', metro.snap ? 'true' : 'false');
    }
    renderDrums();
  }

  function bindMetroEvents() {
    loadMetroPrefs();
    renderMetro();
    if (!dom.metroToggle) return;
    dom.metroToggle.addEventListener('click', toggleMetro);
    dom.metroOpen.addEventListener('click', function () {
      if (metro.popOpen) closeMetroPop(); else openMetroPop();
    });
    let readout = dom.metroInput && dom.metroInput.parentElement;
    if (readout) readout.addEventListener('click', function () { dom.metroInput.focus(); dom.metroInput.select(); });
    dom.metroInput.addEventListener('input', syncMetroInputWidth);
    dom.metroTap.addEventListener('pointerdown', function (e) { e.preventDefault(); tapMetro(); });

    function bindHoldStep(btn, dir) {
      let holdTimer = null;
      let repTimer = null;
      function step(big) { setMetroBpm(metro.bpm + dir * (big ? 5 : 1)); }
      function clear() { clearTimeout(holdTimer); clearInterval(repTimer); holdTimer = repTimer = null; }
      btn.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        step(e.shiftKey);
        holdTimer = setTimeout(function () { repTimer = setInterval(function () { step(false); }, 65); }, 340);
      });
      btn.addEventListener('pointerup', clear);
      btn.addEventListener('pointerleave', clear);
      btn.addEventListener('pointercancel', clear);
    }
    bindHoldStep(dom.metroDown, -1);
    bindHoldStep(dom.metroUp, 1);

    dom.metroInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        setMetroBpm(dom.metroInput.value);
        dom.metroInput.blur();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMetroBpm(metro.bpm + (e.shiftKey ? 5 : 1));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMetroBpm(metro.bpm - (e.shiftKey ? 5 : 1));
      }
    });
    dom.metroInput.addEventListener('blur', function () { setMetroBpm(dom.metroInput.value); });
    dom.metroInput.addEventListener('wheel', function (e) {
      e.preventDefault();
      setMetroBpm(metro.bpm + (e.deltaY < 0 ? 1 : -1));
    }, { passive: false });

    dom.metroAccent.addEventListener('click', function () {
      metro.accent = !metro.accent;
      renderMetro();
      saveMetroPrefs();
    });
    dom.metroVol.addEventListener('click', function () {
      metro.level = (metro.level + 1) % METRO_LEVELS.length;
      renderMetro();
      saveMetroPrefs();
    });
    if (dom.metroSnap) dom.metroSnap.addEventListener('click', function () {
      metro.snap = metro.snap === 0 ? 16 : (metro.snap === 16 ? 8 : 0);
      renderMetro();
      saveMetroPrefs();
      if (metro.snap && !clockOn()) toast('Snap works while the metronome or the drums are running');
    });
  }

  /* ---------- drum loop ---------- */
  function loadDrumPrefs() {
    try {
      let saved = JSON.parse(localStorage.getItem(DRUMS_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        if (typeof saved.pattern === 'string') groove.pattern = saved.pattern;
        if (saved.vol >= 0 && saved.vol <= 1) groove.vol = saved.vol;
        if (saved.auto === false) groove.auto = false;
      }
    } catch (err) { /* ignore */ }
  }

  function saveDrumPrefs() {
    try { localStorage.setItem(DRUMS_KEY, JSON.stringify({ pattern: groove.pattern, vol: groove.vol, auto: groove.auto })); } catch (err) { /* ignore */ }
  }

  function ensureDrums() {
    if (groove.eng) return Promise.resolve(groove.eng);
    if (!groove.loading) {
      groove.loading = loadMod('groove').then(function (mod) {
        let ctx = audioCtx();
        if (!ctx || !au.out) throw new Error('no audio');
        groove.eng = mod.createDrums(ctx, au.out);
        groove.eng.setVolume(groove.vol);
        if (!groove.eng.has(groove.pattern)) groove.pattern = 'lofi';
        renderDrums();
        return groove.eng;
      }).catch(function (err) { groove.loading = null; throw err; });
    }
    return groove.loading;
  }

  // opts: { at: AudioContext time for `step` when the clock isn't running yet, step, pattern }
  async function startDrums(opts) {
    opts = opts || {};
    try { await ensureDrums(); } catch (err) { toast("Couldn't load the drums — check your connection", 'warn'); return false; }
    if (opts.pattern && groove.eng.has(opts.pattern)) groove.pattern = opts.pattern;
    groove.on = true;
    groove.byReplay = false;
    let ctx = metro.ctx;
    if (!startClock(opts.at || (ctx ? ctx.currentTime + 0.03 : 0), opts.step || 0)) { groove.on = false; renderDrums(); return false; }
    renderDrums();
    return true;
  }

  function stopDrums() {
    groove.on = false;
    groove.byReplay = false;
    groove.vis.forEach(clearTimeout);
    groove.vis = [];
    stopClockIfIdle();
    renderDrums();
  }

  function flashDrumsAt(time, beat) {
    if (!dom.drumDot || !metro.ctx) return;
    let ms = Math.max(0, Math.round((time - metro.ctx.currentTime) * 1000));
    groove.vis.push(setTimeout(function () {
      if (!groove.on || !dom.drumDot) return;
      dom.drumDot.classList.remove('is-hit', 'is-downbeat');
      void dom.drumDot.offsetWidth;
      dom.drumDot.classList.add(beat === 0 ? 'is-downbeat' : 'is-hit');
      setTimeout(function () { if (dom.drumDot) dom.drumDot.classList.remove('is-hit', 'is-downbeat'); }, 110);
    }, ms));
    if (groove.vis.length > 16) groove.vis.shift();
  }

  /* Where the drum bar was at a moment of a recording (wall ms, now() clock):
     stored with the take so Play samppl brings the drums back in time. */
  function drumsAtWall(wallMs) {
    if (!groove.on || !metro.ctx || !metro.barAt) return null;
    let sixteenth = 60 / metro.bpm / 4;
    let at = metro.ctx.currentTime + (wallMs - now()) / 1000;
    let ph = ((at - metro.barAt) / sixteenth) % 16;
    if (ph < 0) ph += 16;
    return { p: groove.pattern, bpm: metro.bpm, ph: round(ph, 3) };
  }

  // A replay of an own-sound take that starts at AudioContext time `base`.
  function drumsForReplay(take, base) {
    let d = take && take.drums;
    if (!d) { if (groove.on) stopDrums(); return; }
    let wasOn = groove.on && !groove.byReplay;
    if (d.bpm >= 40 && d.bpm <= 220) { metro.bpm = Math.round(d.bpm); renderMetro(); }
    let sixteenth = 60 / metro.bpm / 4;
    let first = Math.ceil(d.ph - 1e-6);
    let at = base + (first - d.ph) * sixteenth;
    // Restart the clock on the take's grid.
    groove.on = false;
    clearInterval(metro.timer);
    metro.timer = null;
    startDrums({ at: at, step: first % 16, pattern: d.p }).then(function (ok) { if (ok) groove.byReplay = !wasOn; });
  }

  function openDrumPop() {
    if (!dom.drumPop) return;
    if (metro.popOpen) closeMetroPop();
    groove.popOpen = true;
    dom.drumPop.hidden = false;
    if (dom.drumWrap) {
      let r = dom.drumWrap.getBoundingClientRect();
      let alignRight = r.left + 240 > window.innerWidth - 12 && r.right >= 240;
      dom.drumPop.style.left = alignRight ? 'auto' : '0';
      dom.drumPop.style.right = alignRight ? '0' : 'auto';
    }
    if (dom.drumOpen) dom.drumOpen.setAttribute('aria-expanded', 'true');
    ensureDrums().catch(function () { /* the Start button reports it */ });
  }

  function closeDrumPop() {
    if (!dom.drumPop) return;
    groove.popOpen = false;
    dom.drumPop.hidden = true;
    if (dom.drumOpen) dom.drumOpen.setAttribute('aria-expanded', 'false');
  }

  function renderDrums() {
    if (!dom.drumPill) return;
    dom.drumPill.classList.toggle('is-on', groove.on);
    let chip = dom.drumPats ? dom.drumPats.querySelector('[data-pat="' + groove.pattern + '"]') : null;
    if (dom.drumName) dom.drumName.textContent = groove.on && chip ? chip.textContent : 'Drums';
    if (dom.drumPats) {
      Array.prototype.forEach.call(dom.drumPats.querySelectorAll('[data-pat]'), function (b) {
        b.setAttribute('aria-checked', b.dataset.pat === groove.pattern ? 'true' : 'false');
      });
    }
    if (dom.drumToggle) {
      dom.drumToggle.setAttribute('aria-pressed', groove.on ? 'true' : 'false');
      dom.drumToggle.classList.toggle('is-on', groove.on);
    }
    if (dom.drumToggleLabel) dom.drumToggleLabel.textContent = groove.on ? 'Stop' : 'Start';
    if (dom.drumVol && document.activeElement !== dom.drumVol) dom.drumVol.value = String(Math.round(groove.vol * 100));
    if (dom.drumNote) dom.drumNote.textContent = 'Locked to ' + metro.bpm + ' BPM · set it in the metronome';
  }

  function bindDrumEvents() {
    loadDrumPrefs();
    renderDrums();
    if (!dom.drumOpen) return;
    dom.drumOpen.addEventListener('click', function () {
      if (groove.popOpen) closeDrumPop(); else openDrumPop();
    });
    dom.drumToggle.addEventListener('click', function () {
      if (groove.on) { stopDrums(); groove.auto = false; saveDrumPrefs(); }
      else startDrums();
    });
    dom.drumPats.addEventListener('click', function (e) {
      let b = e.target.closest ? e.target.closest('[data-pat]') : null;
      if (!b) return;
      groove.pattern = b.dataset.pat;
      saveDrumPrefs();
      renderDrums();
      if (!groove.on) startDrums();
    });
    dom.drumVol.addEventListener('input', function () {
      groove.vol = clamp(Number(dom.drumVol.value) / 100, 0, 1);
      if (groove.eng) groove.eng.setVolume(groove.vol);
      saveDrumPrefs();
    });
  }

  /* ---------- starter kit ----------
     A first visit (or a return after a song) opens on a built-in lo-fi kit
     (mods/starter.js) so the keys play music at once; Upload / Record / Song
     sit in a slim bar on top of it. The first key also starts the drum loop. */
  const STARTER_HINT_KEY = 'samppl_starter_hint';
  let starterMode = false;
  let starterHintOn = false;
  let starterAutoDone = false;

  async function loadStarter() {
    // Not a new au.loadTok: a sound you open meanwhile must win, not be cancelled.
    let tok = au.loadTok;
    let ctx = audioCtx();
    if (!ctx) { toast("This browser can't play audio", 'error'); enterEmptyStart(); return; }
    setKeysCharging(true);
    let L = pendingLayout && pendingLayout.videoId === STARTER_ID ? pendingLayout : null;
    // A song or another sound picked while the kit renders wins.
    function stale() { return tok !== au.loadTok || state.videoId !== STARTER_ID; }
    let kit = null;
    let analysis = null;
    try {
      let mods = await Promise.all([loadMod('groove'), loadMod('starter')]);
      kit = await mods[1].renderStarter(mods[0]);
      if (stale()) return;
      analysis = await auAnalyze(kit.buffer);
    } catch (err) {
      if (stale()) return;
      setKeysCharging(false);
      finishLoader(true);
      toast("Couldn't build the starter kit — pick a sound instead", 'warn');
      enterEmptyStart();
      return;
    }
    if (stale()) return;
    analysis.bpm = kit.bpm;
    if (kit.names && kit.roles) starterInfo = { times: kit.times.slice(), names: kit.names, roles: kit.roles };
    auLoadBuffer(kit.buffer, analysis, { id: STARTER_ID, title: kit.title, origin: 'starter', kit: true, layout: L || { times: kit.times } });
    ensureDrums().catch(function () { /* drums are optional */ });
    setTimeout(showStarterHint, 900);
  }

  // Fallback when the starter kit can't be built: the "What do you want to sample?" card.
  function enterEmptyStart() {
    setStarterMode(false);
    state.videoId = null;
    state.title = '';
    useKind('none');
    setTitle('', '');
    bindSourceCard();
  }

  function setStarterMode(on) {
    let was = starterMode;
    starterMode = !!on;
    document.body.classList.toggle('is-starter', starterMode);
    // The key ticks along the wave sit under the slim bar on the kit: redraw without them.
    if (was !== starterMode && au.analysis && activeKind === 'au') renderWaveImage();
    if (starterMode) dismissCoach();     // the slim bar names the ways in
    if (!starterMode) clearStarterHint(false);
    renderPadNames();
  }

  function showStarterHint() {
    if (!starterMode || !dom.board) return;
    // Wait for the loading wave to finish (it clears the status line).
    if (dom.board.classList.contains('is-charging') || dom.board.classList.contains('is-wave')) { setTimeout(showStarterHint, 250); return; }
    let seen = false;
    try { seen = localStorage.getItem(STARTER_HINT_KEY) === '1'; } catch (err) { seen = false; }
    if (seen) return;
    starterHintOn = true;
    dom.board.classList.add('is-hinting');
    let touch = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    setKeysStatus(touch ? 'Tap the glowing keys to flip' : 'Tap Q · W · E · R to flip');
  }

  function clearStarterHint(seen) {
    if (seen) { try { localStorage.setItem(STARTER_HINT_KEY, '1'); } catch (err) { /* ignore */ } }
    if (!starterHintOn) return;
    starterHintOn = false;
    if (dom.board) dom.board.classList.remove('is-hinting');
    let st = document.getElementById('keysStatus');
    if (st && /to flip$/.test(st.textContent)) setKeysStatus('');
  }

  // Any live key: the hint has done its job; on the starter kit the drums come in.
  function onFirstPlay() {
    if (starterHintOn) clearStarterHint(true);
    if (!starterMode || starterAutoDone || !groove.auto || groove.on || replay.on || loop.on) return;
    starterAutoDone = true;
    let ctx = metro.ctx || audioCtx();
    if (ctx) startDrums({ at: ctx.currentTime + 0.005, step: 0 });
  }

  function focusSongSearch() {
    if (!dom.omniInput) return;
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (err) { window.scrollTo(0, 0); }
    dom.omniInput.focus();
    dom.omniInput.select();
  }

  function bindSourceBar() {
    if (!dom.srcBar || SITE_MODE === 'landing') return;
    if (dom.barUpload) dom.barUpload.addEventListener('click', function () { dismissCoach(); if (dom.fileInput) dom.fileInput.click(); });
    if (dom.barRecord) dom.barRecord.addEventListener('click', function () { dismissCoach(); micToggle(); });
    if (dom.barSong) dom.barSong.addEventListener('click', focusSongSearch);
    if (dom.barResume) {
      if (resumeSong) {
        let name = cleanTitle(resumeSong.title) || 'your last song';
        dom.barResume.querySelector('span').textContent = 'Continue ' + (name.length > 26 ? name.slice(0, 24) + '…' : name);
        dom.barResume.hidden = false;
        dom.barResume.addEventListener('click', openResumeSong);
      } else dom.barResume.hidden = true;
    }
  }

  function openResumeSong() {
    if (!resumeSong) return;
    if (resumeSong.layout) pendingLayout = resumeSong.layout;
    loadSong(resumeSong.id, resumeSong.title);
  }

  // "#song=<id>&t=<title>" (from the landing page's song cards) opens the
  // app straight on that song, with fresh keys, like picking it in search.
  /* The installed app was picked in the phone's share sheet (see sw.js):
     ?shared=file (a sound file), ?shared=link#u=<link>, or ?shared=none. */
  let shareSheetNote = '';
  function openFromShareSheet() {
    if (SITE_MODE === 'landing') return;
    let kind = new URLSearchParams(location.search).get('shared');
    if (!kind) return;
    let link = '';
    let m = /^#u=(.*)$/.exec(location.hash || '');
    if (m) { try { link = decodeURIComponent(m[1]); } catch (err) { link = ''; } }
    let params = new URLSearchParams(location.search);
    params.delete('shared');
    let rest = params.toString();
    try { history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '')); } catch (err) { /* ignore */ }
    let id = '';
    if (kind === 'file') id = AU_SHARED_ID;
    else if (kind === 'link') id = parseSongId(link) || '';
    if (!id) { shareSheetNote = kind === 'link' ? "That link isn't a song samppl can open — try a YouTube or SoundCloud link" : 'Nothing to open in that share — try Upload'; return; }
    bootFromShare = false;
    pendingLayout = null;
    autoPlayTake = false;
    explicitOpen = true;
    state.videoId = id;
    state.title = kind === 'file' ? 'Shared sound' : '';
    state.take = null;
  }

  /* Keys + the floating pill on one screen: the pill sits in the page right
     under the keys (it never covers one), and --fit-h caps key height so
     both fit when the screen allows it. On phones the address bar showing
     or hiding must not resize the keys mid-play, so small height-only
     changes are ignored there. */
  let fitVW = 0, fitVH = 0;
  function fitBoard() {
    let root = document.documentElement;
    let board = dom.board || document.getElementById('board');
    let dock = dom.micDock;
    if (!board || !dock || SITE_MODE === 'landing' || document.body.classList.contains('gate-open')) {
      if (root.style.getPropertyValue('--fit-h')) root.style.removeProperty('--fit-h');
      return;
    }
    let br = board.getBoundingClientRect();
    let below;
    if (dock.offsetHeight) {
      let dr = dock.getBoundingClientRect();
      below = dr.bottom - br.bottom + 20;     // + room for the mic's rim and a little air
    } else {
      below = 26;                             // no dock (nothing picked yet): just the status line
    }
    let fit = Math.floor((fitVH || window.innerHeight) - (br.top + window.scrollY) - below);
    let prev = parseFloat(root.style.getPropertyValue('--fit-h')) || 0;
    if (Math.abs(prev - fit) >= 2) root.style.setProperty('--fit-h', fit + 'px');
  }
  function bindFitBoard() {
    if (SITE_MODE === 'landing') return;
    let touch = window.matchMedia && window.matchMedia('(hover: none)').matches;
    let measure = function () {
      if (!touch || window.innerWidth !== fitVW || Math.abs(window.innerHeight - fitVH) > 150) {
        fitVW = window.innerWidth;
        fitVH = window.innerHeight;
        return true;
      }
      return false;
    };
    measure();
    let queued = false;
    let later = function () {
      if (queued) return;
      queued = true;
      setTimeout(function () { queued = false; fitBoard(); }, 30);
    };
    window.addEventListener('resize', function () { if (measure()) later(); });
    if (window.ResizeObserver) new ResizeObserver(later).observe(document.body);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(later);
    later();
  }

  /* ---------- empty start: "What do you want to sample?" ----------
     app.samppl.space opens on the keys with nothing loaded (no YouTube until
     a song is picked). Your own last sound reopens straight away (it's on
     this device, so it's instant); a last song is offered as "Continue". */
  let explicitOpen = false;
  let emptyStart = false;
  let resumeSong = null;
  function decideEmptyStart() {
    if (SITE_MODE === 'landing' || bootFromShare || explicitOpen) return;
    let id = state.videoId;
    if (id && isLocalAu(id) && id !== AU_SHARED_ID) return;
    if (id === STARTER_ID) return;
    if (id && kindOf(id) !== 'au' && pendingLayout && pendingLayout.videoId === id) resumeSong = { id: id, title: state.title, layout: pendingLayout };
    // Open on the starter kit: the keys make music straight away, and a last
    // song is one tap away ("Continue" in the slim bar).
    state.videoId = STARTER_ID;
    state.title = 'Starter kit';
    pendingLayout = null;
  }

  function bindSourceCard() {
    let card = document.getElementById('srcCard');
    if (!card || card.__bound) return;
    card.__bound = true;
    dismissCoach();      // the card itself names all three ways in
    let up = document.getElementById('srcUpload');
    let mic = document.getElementById('srcRecord');
    let song = document.getElementById('srcSong');
    let resume = document.getElementById('srcResume');
    let beats = document.getElementById('srcBeats');
    if (up) up.addEventListener('click', function () { dismissCoach(); if (dom.fileInput) dom.fileInput.click(); });
    if (mic) {
      mic.addEventListener('pointerdown', function (e) {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        micToggle();
      });
      mic.addEventListener('click', function (e) { if (e.detail === 0) micToggle(); });
      mic.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    }
    if (song) song.addEventListener('click', focusSongSearch);
    if (beats) beats.addEventListener('click', function () { openBeats('beats'); });
    if (resume) {
      if (resumeSong) {
        let name = cleanTitle(resumeSong.title) || 'your last song';
        resume.querySelector('span').textContent = 'Continue ' + (name.length > 34 ? name.slice(0, 32) + '…' : name);
        resume.hidden = false;
        resume.addEventListener('click', openResumeSong);
      } else resume.hidden = true;
    }
    renderBeatsCount();
    // Drop an audio file anywhere to open it.
    document.addEventListener('dragover', function (e) {
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') !== -1) e.preventDefault();
    });
    document.addEventListener('drop', function (e) {
      let f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      e.preventDefault();
      onFilePicked({ target: { files: [f], value: '' } });
    });
  }

  let nudgeAt = 0;
  function nudgeSource() {
    let card = document.getElementById('srcCard');
    if (card) {
      card.classList.remove('is-nudge');
      void card.offsetWidth;
      card.classList.add('is-nudge');
      if (window.innerWidth <= 860) { try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) { /* ignore */ } }
    }
    if (Date.now() - nudgeAt > 3500) { nudgeAt = Date.now(); toast('Pick a sound first — record, upload or find a song'); }
  }

  /* ---------- keys while loading ----------
     No full-screen loader in the app: the keys show it.
     · all keys "charging" (little level meters) while a sound decodes or a
       song's metadata loads;
     · on YouTube each key keeps its meter until that key is really ready,
       then pops once in a logo colour (is-woke);
     · when everything is ready a quick colour wave runs across the keys. */
  const WAKE_POPS = ['var(--pop-pink)', 'var(--pop-orange)', 'var(--pop-yellow)', 'var(--pop-green)', 'var(--pop-cyan)', 'var(--pop-peach)'];
  function reducedMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function setKeysCharging(on) {
    chargingSince = on ? (chargingSince || now()) : 0;
    if (!dom.board || SITE_MODE === 'landing') return;
    dom.board.classList.toggle('is-charging', !!on);
    setKeysStatus(on ? 'Getting your keys ready…' : '');
    if (activeKind !== 'yt') setVideoHint('');
    else if (on) setVideoHint(VIDEO_LOADING_HINT);
    else if (!warmupRun.active && now() >= videoHoldUntil) setVideoHint('');
  }
  function setKeysStatus(text) {
    let el2 = document.getElementById('keysStatus');
    if (!el2) return;
    el2.textContent = text || '';
    el2.classList.toggle('is-on', !!text);
  }

  /* Status chip over the video. ms (optional) hides it again after a while. */
  function setVideoHint(text, ms) {
    let el2 = document.getElementById('videoHint');
    if (!el2) return;
    clearTimeout(videoHintTimer);
    videoHintTimer = 0;
    el2.textContent = text || '';
    el2.classList.toggle('is-on', !!text);
    if (text && ms) videoHintTimer = setTimeout(function () { el2.classList.remove('is-on'); videoHintTimer = 0; }, ms);
  }
  const VIDEO_LOADING_HINT = 'Getting your keys ready… play them below ↓';

  // The first few times a song's keys finish loading, say they can be tapped now.
  function showKeysReadyHint() {
    let seen = 0;
    try { seen = parseInt(localStorage.getItem('samppl_keys_ready_hint'), 10) || 0; } catch (err) { return; }
    if (seen >= 3) return;
    try { localStorage.setItem('samppl_keys_ready_hint', String(seen + 1)); } catch (err) { /* ignore */ }
    videoHoldUntil = now() + 2500;
    setVideoHint('Keys ready — tap them ↓', 2500);
  }

  // The user clicked the YouTube video's own play button: point them at the keys.
  function showPlayOnKeysHint() {
    videoHoldUntil = now() + 3000;
    setVideoHint('This video is just the source — play it on the keys ↓', 3000);
    if (!warmupRun.active && state.duration) playKeysWave();
    else setKeysStatus('Getting your keys ready…');
  }

  // Time since the keys started loading for the current song (0 when unknown).
  function keyWaitMs() {
    if (warmupRun.active && warmupRun.startedAt) return now() - warmupRun.startedAt;
    if (chargingSince) return now() - chargingSince;
    return 0;
  }

  // True while a YouTube key can't play yet and the wait is still short. After
  // 10 s we let presses through as before, so a slow phone never feels dead.
  function keyNotReadyYet(padIndex) {
    if (activeKind !== 'yt' || !gatePassed || !started || loadFailed) return false;
    let charging = !state.duration || !!(dom.board && dom.board.classList.contains('is-charging'));
    let warming = warmupRun.active && !padReady[padIndex];
    if (!charging && !warming) return false;
    return keyWaitMs() < 10000;
  }

  // A tap on a key that isn't ready: shake the key, say why, and point at the lit keys.
  function nudgeKey(i) {
    let pe = padEls[i];
    if (pe && pe.el) {
      pe.el.classList.remove('is-wait');
      void pe.el.offsetWidth;
      pe.el.classList.add('is-wait');
      clearTimeout(pe.el.__waitT);
      pe.el.__waitT = setTimeout(function () { pe.el.classList.remove('is-wait'); }, 420);
    }
    setKeysStatus('That key is still loading — lit keys are ready');
    videoHoldUntil = now() + 1600;
    setVideoHint('Almost — keys are loading ↓', 1600);
    clearTimeout(keysRestoreTimer);
    keysRestoreTimer = setTimeout(restoreKeysStatus, 1650);
  }

  // Put back whichever loading line is true now, after a one-off message ends.
  function restoreKeysStatus() {
    keysRestoreTimer = 0;
    if (activeKind !== 'yt') return;
    if (warmupRun.active) { refreshWarmUI(); return; }
    if (dom.board && dom.board.classList.contains('is-charging')) {
      setKeysStatus('Getting your keys ready…');
      setVideoHint(VIDEO_LOADING_HINT);
      return;
    }
    setKeysStatus('');
    setVideoHint('');
  }
  function markPadWarm(i, on) {
    let pe = padEls[i];
    if (!pe) return;
    let was = pe.el.classList.contains('is-warming');
    if (was === !!on) return;
    pe.el.classList.toggle('is-warming', !!on);
    if (was && !on) wakePad(pe.el);
  }
  function wakePad(el2) {
    if (reducedMotion()) return;
    el2.classList.remove('is-woke');
    void el2.offsetWidth;
    el2.classList.add('is-woke');
    clearTimeout(el2.__wokeT);
    el2.__wokeT = setTimeout(function () { el2.classList.remove('is-woke'); }, 620);
  }
  let waveT = 0;
  function playKeysWave() {
    if (!dom.board || SITE_MODE === 'landing' || reducedMotion() || !state.duration) return;
    dom.board.classList.remove('is-wave');
    void dom.board.offsetWidth;
    dom.board.classList.add('is-wave');
    clearTimeout(waveT);
    waveT = setTimeout(function () { dom.board.classList.remove('is-wave'); }, 1300);
  }
  // The (hidden) loader closed: loading is over for now.
  function keysLoaded() {
    let wasCharging = !!(dom.board && dom.board.classList.contains('is-charging'));
    setKeysCharging(false);
    if (warmupRun.active) return;            // YouTube keys still warming: the wave comes when they're done
    if (wasCharging) playKeysWave();
  }

  // Register the share-sheet worker once the page has settled (app only).
  function registerShareWorker() {
    if (SITE_MODE === 'landing' || !('serviceWorker' in navigator) || !window.isSecureContext) return;
    let go = function () { navigator.serviceWorker.register('/sw.js').catch(function () { /* ignore */ }); };
    if (document.readyState === 'complete') setTimeout(go, 3000);
    else window.addEventListener('load', function () { setTimeout(go, 3000); }, { once: true });
  }

  function openSongFromHash() {
    let m = /^#song=([^&]+)(?:&t=(.*))?$/.exec(location.hash || '');
    if (!m || SITE_MODE === 'landing') return;
    let id = '';
    let title = '';
    try { id = decodeURIComponent(m[1]); title = m[2] ? decodeURIComponent(m[2]) : ''; } catch (err) { return; }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (err) { /* ignore */ }
    if (!isSongId(id) || bootFromShare) return;   // a shared beat wins
    pendingLayout = null;                            // replaces the last saved song
    autoPlayTake = false;
    explicitOpen = true;
    state.videoId = id;
    state.title = title.slice(0, 120);
    state.take = null;
  }

  /* ---------------------------------------------------------------------
     DEBUG OVERLAY (?debug=1 only — local telemetry, nothing sent anywhere)
  --------------------------------------------------------------------- */
  const dbgLog = [];
  let dbgSeq = 0;
  let dbgEl = null;
  let dbgSumEl = null;
  let dbgVoicesEl = null;
  let dbgRowsEl = null;
  let dbgRaf = 0;

  function dbgDetectAd(slot) {
    if (activeKind !== 'yt' || !slot || !slot.player) return false;
    try {
      let data = slot.player.getVideoData ? slot.player.getVideoData() : null;
      if (data && data.video_id && state.videoId && data.video_id !== state.videoId) return true;
      let dur = slot.player.getDuration ? slot.player.getDuration() : 0;
      if (dur > 0 && state.duration > 30 && Math.abs(dur - state.duration) > 5) return true;
    } catch (err) { /* ignore */ }
    return false;
  }

  function dbgFlushBuf(slot) {
    if (!slot || !slot.bufStart) return;
    let delta = Math.max(0, Math.round(now() - slot.bufStart));
    slot.bufStart = 0;
    if (slot.dbgEntry) slot.dbgEntry.bufferingMs += delta;
  }

  function dbgOnPress(slot, padIndex, time, alreadyThere, source) {
    slot.bufStart = 0;
    let entry = {
      id: ++dbgSeq,
      key: keyLabel(padIndex),
      pad: padIndex,
      targetSec: round(time, 1),
      voice: slot.index,
      mode: slot.warmHit ? 'warm' : (alreadyThere ? 'parked' : 'cold'),
      source: source,
      pressedAt: slot.pressedAt,
      snapAt: slot.snapAt || 0,
      start: slot.dbgStart || '?',
      delayMs: null,
      bufferingMs: 0,
      buffered: false,
      ad: dbgDetectAd(slot),
      status: 'pending'
    };
    try {
      if (slot.player && slot.player.getPlayerState && slot.player.getPlayerState() === 3) {
        slot.bufStart = slot.pressedAt;
        entry.buffered = true;
      }
    } catch (err) { /* ignore */ }
    dbgLog.push(entry);
    if (dbgLog.length > 200) dbgLog.shift();
    slot.dbgEntry = entry;
    dbgScheduleRender();
  }

  function dbgOnState(slot, ps, PS) {
    slot.lastState = ps;
    if (ps === PS.BUFFERING) {
      if (slot.dbgEntry && !slot.bufStart) {
        slot.bufStart = now();
        slot.dbgEntry.buffered = true;
      }
    } else {
      dbgFlushBuf(slot);
    }
    if (slot.dbgEntry && dbgDetectAd(slot)) slot.dbgEntry.ad = true;
    dbgScheduleRender();
  }

  function dbgOnSounding(slot) {
    dbgFlushBuf(slot);
    if (!slot.dbgEntry || slot.dbgEntry.delayMs !== null) return;
    let delay = Math.max(0, Math.round(slot.playStartedAt - slot.dbgEntry.pressedAt));
    slot.dbgEntry.delayMs = delay;
    // YouTube's infoDelivery ticks every ~250ms, so currentTime may already be
    // ahead of targetSec when PLAYING arrives; estimate actual silence before sound.
    let estAudio = delay;
    try {
      let ct = slot.player && slot.player.getCurrentTime ? slot.player.getCurrentTime() : 0;
      let aheadMs = Math.round((ct - slot.dbgEntry.targetSec) * 1000);
      if (aheadMs > 0 && aheadMs < 1500 && aheadMs <= delay) estAudio = Math.max(0, delay - aheadMs);
    } catch (err) { /* ignore */ }
    slot.dbgEntry.estAudioMs = estAudio;
    slot.dbgEntry.status = 'ok';
    if (dbgDetectAd(slot)) slot.dbgEntry.ad = true;
    dbgScheduleRender();
  }

  function dbgCloseSlot(slot, pendingStatus) {
    if (!slot.dbgEntry) return;
    dbgFlushBuf(slot);
    if (slot.dbgEntry.status === 'pending') slot.dbgEntry.status = pendingStatus || 'stalled';
    slot.dbgEntry = null;
    dbgScheduleRender();
  }

  function dbgPercentile(sorted, p) {
    if (!sorted.length) return null;
    let idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
  }

  function dbgSummary() {
    let total = dbgLog.length;
    let delays = [];
    let estDelays = [];
    let under150 = 0;
    let estUnder150 = 0;
    let bufCount = 0;
    let bufMsSum = 0;
    let adCount = 0;
    let stalled = 0;
    let warmCount = 0;
    let coldCount = 0;
    dbgLog.forEach(function (e) {
      if (e.mode === 'warm') warmCount++; else coldCount++;
      if (e.buffered) { bufCount++; bufMsSum += e.bufferingMs; }
      if (e.ad) adCount++;
      if (e.delayMs !== null) {
        delays.push(e.delayMs);
        if (e.delayMs < 150) under150++;
        let ea = e.estAudioMs !== undefined ? e.estAudioMs : e.delayMs;
        estDelays.push(ea);
        if (ea < 150) estUnder150++;
      } else if (e.status !== 'pending') {
        stalled++;
      }
    });
    delays.sort(function (a, b) { return a - b; });
    estDelays.sort(function (a, b) { return a - b; });
    let finished = delays.length + stalled;
    return {
      total: total,
      sounded: delays.length,
      stalled: stalled,
      warmCount: warmCount,
      coldCount: coldCount,
      under150Count: under150,
      under150PctAll: finished ? Math.round((under150 / finished) * 100) : 0,
      under150PctSounded: delays.length ? Math.round((under150 / delays.length) * 100) : 0,
      estUnder150PctAll: finished ? Math.round((estUnder150 / finished) * 100) : 0,
      p50Ms: dbgPercentile(delays, 50),
      p90Ms: dbgPercentile(delays, 90),
      estP50Ms: dbgPercentile(estDelays, 50),
      estP90Ms: dbgPercentile(estDelays, 90),
      maxMs: delays.length ? delays[delays.length - 1] : null,
      bufferingCount: bufCount,
      bufferingAvgMs: bufCount ? Math.round(bufMsSum / bufCount) : 0,
      adCount: adCount,
      slowMode: isSlowMode(),
      voiceBudget: voiceBudget()
    };
  }

  function dbgClear() {
    dbgLog.length = 0;
    slots.forEach(function (s) { s.dbgEntry = null; s.bufStart = 0; });
    dbgScheduleRender();
  }

  function dbgScheduleRender() {
    if (!dbgEl || dbgRaf) return;
    dbgRaf = requestAnimationFrame(function () { dbgRaf = 0; dbgRender(); });
  }

  const DBG_STATE_NAMES = { '-1': 'idle', 0: 'end', 1: 'play', 2: 'paus', 3: 'BUF', 5: 'cued' };

  function dbgRender() {
    if (!dbgEl) return;
    let s = dbgSummary();
    dbgSumEl.innerHTML =
      '<span><b>' + s.under150PctAll + '%</b> &lt;150ms</span>' +
      '<span>p50 <b>' + (s.p50Ms !== null ? s.p50Ms + 'ms' : '–') + '</b></span>' +
      '<span>p90 <b>' + (s.p90Ms !== null ? s.p90Ms + 'ms' : '–') + '</b></span>' +
      '<span>buf <b>' + s.bufferingCount + '</b>' + (s.bufferingCount ? ' (' + s.bufferingAvgMs + 'ms)' : '') + '</span>' +
      '<span>miss <b>' + s.stalled + '</b></span>' +
      '<span>ads <b>' + s.adCount + '</b></span>';

    dbgVoicesEl.innerHTML = slots.map(function (sl) {
      let st = sl.ready ? (DBG_STATE_NAMES[sl.lastState] || sl.lastState) : 'off';
      let pk = sl.activePad !== null ? '>' + keyLabel(sl.activePad) : (sl.parkedPad !== null ? '@' + keyLabel(sl.parkedPad) : '–');
      let cls = st === 'BUF' ? ' is-buf' : st === 'play' ? ' is-play' : !sl.ready ? ' is-off' : '';
      return '<i class="dbg-v' + cls + '">V' + sl.index + ' ' + st + ' ' + pk + '</i>';
    }).join('');

    let recent = dbgLog.slice(-16).reverse();
    dbgRowsEl.innerHTML = recent.map(function (e) {
      let dCls = e.delayMs === null ? (e.status === 'pending' ? '' : ' is-bad')
        : (e.delayMs < 150 ? ' is-fast' : e.delayMs < 400 ? ' is-mid' : ' is-bad');
      let dTxt = e.delayMs !== null ? e.delayMs + 'ms' : e.status;
      let bTxt = e.buffered ? (e.bufferingMs ? e.bufferingMs + 'ms' : 'yes') : '–';
      return '<div class="dbg-row">' +
        '<span class="dbg-k">' + e.key + '</span>' +
        '<span>V' + e.voice + '</span>' +
        '<span class="dbg-m">' + e.mode + '</span>' +
        '<span class="dbg-d' + dCls + '">' + dTxt + '</span>' +
        '<span class="dbg-b' + (e.buffered ? ' is-bad' : '') + '">' + bTxt + '</span>' +
        '<span>' + (e.ad ? 'AD' : '–') + '</span>' +
        '</div>';
    }).join('');
  }

  /* Self-test: plays fixed tap patterns through the same press()/release()
     path a finger uses, then summarises real onset times on THIS device.
     Made for real phones, where desktop emulation doesn't tell the truth. */
  const selfTest = { running: false, timers: [], lines: [], fresh: true };

  function stPlan() {
    let list = activeList().slice().sort(function (a, b) { return state.times[a] - state.times[b]; });
    let n = list.length;
    let at = function (f) { return list[Math.min(n - 1, Math.max(0, Math.round(f * (n - 1))))]; };
    let rep = function (keys, count) { let out = []; for (let k = 0; k < count; k++) out.push(keys[k % keys.length]); return out; };
    let first = [0, 5, 2, 7, 4, 1, 6, 3].map(function (k) { return at(k / 7); });
    return [
      { name: 'FIRST_8', gap: 520, hold: 220, taps: first },
      { name: 'GROOVE_12', gap: 300, hold: 160, taps: rep([at(0.02), at(0.55), at(0.1), at(0.6)], 12) },
      { name: 'SPAM_130', gap: 130, hold: 90, taps: rep([at(0.62), at(0.68)], 12) },
      { name: 'CROSS_130', gap: 130, hold: 90, taps: rep([at(0.05), at(0.92)], 12) },
      { name: 'ROLL_100', gap: 100, hold: 70, taps: rep([at(0.3), at(0.36), at(0.42), at(0.48)], 16) }
    ];
  }

  function stTap(pad, hold) {
    setDown(pad, true);
    livePress(pad);
    selfTest.timers.push(setTimeout(function () {
      setDown(pad, false);
      liveRelease(pad);
    }, hold));
  }

  function stStats(run, entries) {
    let est = [];
    entries.forEach(function (e) {
      if (e.delayMs !== null) est.push(e.estAudioMs !== undefined ? e.estAudioMs : e.delayMs);
    });
    est.sort(function (a, b) { return a - b; });
    let over = est.filter(function (v) { return v > 150; }).length;
    let fmt = function (v) { return v === null ? '-' : v + 'ms'; };
    // Snapped hits: how far the sound landed from its beat (+ = late).
    let off = [];
    entries.forEach(function (e) {
      if (e.snapAt && e.delayMs !== null) off.push(Math.round(e.pressedAt + (e.estAudioMs !== undefined ? e.estAudioMs : e.delayMs) - e.snapAt));
    });
    off.sort(function (a, b) { return Math.abs(a) - Math.abs(b); });
    let snapTxt = off.length ? ' · snapped ' + off.length + ', off-beat p50 ' + dbgPercentile(off, 50) + 'ms p90 ' + dbgPercentile(off, 90) + 'ms' : '';
    let groupBy = function (keyFn) {
      let g = {};
      entries.forEach(function (e) {
        if (e.delayMs === null) return;
        let k = keyFn(e);
        (g[k] = g[k] || []).push(e.estAudioMs !== undefined ? e.estAudioMs : e.delayMs);
      });
      return Object.keys(g).sort().map(function (k) {
        let v = g[k].sort(function (a, b) { return a - b; });
        return k + ' ' + dbgPercentile(v, 50) + 'ms×' + v.length;
      }).join(', ');
    };
    let detail = '\n   by player: ' + groupBy(function (e) { return 'V' + e.voice; }) +
      ' | by start: ' + groupBy(function (e) { return e.start; });
    return run.name + ': sounded ' + est.length + '/' + run.taps.length +
      ' · p50 ' + fmt(dbgPercentile(est, 50)) + ' · p90 ' + fmt(dbgPercentile(est, 90)) +
      ' · max ' + fmt(est.length ? est[est.length - 1] : null) + ' · >150ms ' + over + ' · >400ms ' + est.filter(function (v) { return v > 400; }).length + snapTxt + detail;
  }

  function stHeader() {
    let c = navigator.connection || navigator.mozConnection || navigator.webkitConnection || {};
    let list = activeList().map(function (i) { return state.times[i]; }).sort(function (a, b) { return a - b; });
    // Coverage: share of the song within 5 s of some key (tight clusters ~1/3, airy ~all).
    let covered = 0;
    for (let t = 0; t < state.duration; t += 1) {
      if (list.some(function (k) { return Math.abs(k - t) <= 5; })) covered++;
    }
    let gaps = [];
    for (let k = 1; k < list.length; k++) gaps.push(list[k] - list[k - 1]);
    gaps.sort(function (a, b) { return a - b; });
    let medGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
    return [
      'samppl self-test · ' + new Date().toISOString().slice(0, 16).replace('T', ' '),
      'device: ' + (IS_IOS ? 'iOS' : /Android/i.test(navigator.userAgent) ? 'Android' : 'desktop') +
        (IS_TOUCH ? ' touch' : '') + ' · ' + window.innerWidth + 'x' + window.innerHeight +
        ' · cores ' + (navigator.hardwareConcurrency || '?') + ' · mem ' + (navigator.deviceMemory || '?') + 'GB',
      'ua: ' + navigator.userAgent,
      'net: ' + (c.effectiveType || '?') + ' · down ' + (c.downlink !== undefined ? c.downlink + 'Mb' : '?') +
        ' · rtt ' + (c.rtt !== undefined ? c.rtt + 'ms' : '?') + (c.saveData ? ' · saveData' : ''),
      (activeKind === 'au' && au.ctx
        ? 'sound mode: audio delay base ' + Math.round((au.ctx.baseLatency || 0) * 1000) + 'ms + output ' + Math.round((au.ctx.outputLatency || 0) * 1000) + 'ms · sample rate ' + au.ctx.sampleRate +
          (au.lastLoad ? ' · last load ' + au.lastLoad.seconds + 's / ' + au.lastLoad.kb + 'KB: decode ' + au.lastLoad.decodeMs + 'ms + analysis ' + au.lastLoad.analysisMs + 'ms' : '')
        : 'sound mode: off'),
      'engine: voices ' + voiceBudget() + ' (ready ' + usableSlots().length + ') · hot ' + (HOT_IDLE ? 'on' : 'off') +
        ' · spread ' + spreadMode() + ' · park ' + (OPT_PARK || 'off') + ' · v0 ' + (OPT_NOV0 ? 'off' : 'on') +
        ' · snap ' + (metro.snap && metro.on ? '1/' + metro.snap : 'off') + ' · slow ' + (isSlowMode() ? 'yes' : 'no'),
      'song: ' + (state.videoId || '?') + ' · ' + Math.round(state.duration) + 's · ' + list.length + ' keys · covers ' +
        (state.duration ? Math.round(100 * covered / Math.ceil(state.duration)) : 0) + '% · median gap ' + medGap.toFixed(1) + 's' +
        ' · warm-up ' + (lastWarmMs ? lastWarmMs + 'ms' : '?') + ' · loader lifted at ' + (loaderLiftMs ? (loaderLiftMs / 1000).toFixed(1) + 's' : '?'),
      'fresh (no taps before test): ' + (selfTest.fresh ? 'yes' : 'no')
    ];
  }

  function stRender() {
    let out = $('dbgReport');
    if (!out) return;
    out.hidden = !selfTest.lines.length;
    out.value = selfTest.lines.join('\n');
    let btn = $('dbgTestBtn');
    if (btn) btn.textContent = selfTest.running ? 'Running…' : 'Self-test';
  }

  function runSelfTest() {
    if (selfTest.running) return;
    if (!started || !state.duration) { toast('Start playing a song first', 'warn'); return; }
    if (warmupRun.active) { toast('Keys are still warming up — try again in a moment', 'warn'); return; }
    stopReplay(true);
    selfTest.fresh = selfTest.fresh && hitCount === 0;
    selfTest.running = true;
    selfTest.lines = stHeader();
    stRender();
    let plan = stPlan();
    let r = 0;
    function nextRun() {
      if (!selfTest.running) return;
      if (r >= plan.length) {
        selfTest.running = false;
        selfTest.fresh = false;
        stRender();
        toast('Self-test done — tap Copy and paste the report');
        return;
      }
      let run = plan[r++];
      let fromSeq = dbgSeq;
      run.taps.forEach(function (pad, k) {
        let fire = function () { if (selfTest.running) stTap(pad, run.hold); };
        // The first tap runs inside the button's own tap (counts as a user gesture).
        if (k === 0 && r === 1) fire(); else selfTest.timers.push(setTimeout(fire, k * run.gap));
      });
      selfTest.timers.push(setTimeout(function () {
        let entries = dbgLog.filter(function (e) { return e.id > fromSeq && e.source === 'live'; });
        selfTest.lines.push(stStats(run, entries));
        stRender();
        stopAll(true);
        selfTest.timers.push(setTimeout(nextRun, 1200));
      }, run.taps.length * run.gap + 1500));
    }
    nextRun();
  }

  function stopSelfTest() {
    selfTest.running = false;
    selfTest.timers.forEach(clearTimeout);
    selfTest.timers = [];
    stRender();
  }

  function dbgInit() {
    dbgEl = el('aside', 'dbg-panel');
    dbgEl.setAttribute('aria-label', 'Engine debug overlay');
    dbgEl.innerHTML =
      '<div class="dbg-head">' +
        '<b>Engine debug</b>' +
        '<div class="dbg-acts">' +
          '<button type="button" id="dbgTestBtn">Self-test</button>' +
          '<button type="button" id="dbgCopyBtn">Copy</button>' +
          '<button type="button" id="dbgClearBtn">Clear</button>' +
          '<button type="button" id="dbgToggleBtn">Hide</button>' +
        '</div>' +
      '</div>' +
      '<div class="dbg-sum" id="dbgSum"></div>' +
      '<div class="dbg-voices" id="dbgVoices"></div>' +
      '<div class="dbg-cols"><span>Key</span><span>V</span><span>State</span><span>Delay</span><span>Buf</span><span>Ad</span></div>' +
      '<div class="dbg-rows" id="dbgRows"></div>' +
      '<textarea class="dbg-report" id="dbgReport" readonly hidden aria-label="Self-test report"></textarea>';
    document.body.appendChild(dbgEl);
    dbgSumEl = $('dbgSum');
    dbgVoicesEl = $('dbgVoices');
    dbgRowsEl = $('dbgRows');
    $('dbgClearBtn').addEventListener('click', function () { stopSelfTest(); selfTest.lines = []; stRender(); dbgClear(); });
    $('dbgTestBtn').addEventListener('click', function () { if (selfTest.running) stopSelfTest(); else runSelfTest(); });
    $('dbgCopyBtn').addEventListener('click', async function () {
      let text = selfTest.lines.length ? selfTest.lines.join('\n') : stHeader().concat([JSON.stringify(dbgSummary())]).join('\n');
      let ok = await copyText(text);
      if (!ok) {
        // Plain http on a phone may block the clipboard: show the text to copy by hand.
        selfTest.lines = text.split('\n');
        stRender();
        let area = $('dbgReport');
        if (area) { area.focus(); area.select(); }
      }
      toast(ok ? 'Report copied' : 'Select the report and copy it', ok ? 'ok' : 'warn');
    });
    $('dbgToggleBtn').addEventListener('click', function () {
      let min = dbgEl.classList.toggle('is-min');
      $('dbgToggleBtn').textContent = min ? 'Show' : 'Hide';
    });
    dbgRender();
  }

  /* ---------------------------------------------------------------------
     FULL-SCREEN LOGO LOADER
     Fills the Allo Pop samppl wordmark left-to-right as real loading and
     key warm-up advance, with rotating playful captions underneath.
  --------------------------------------------------------------------- */
  const LOADER_LINES = {
    load: [
      'Chopping the song into tiny moments…',
      'Hiding the good parts under your keys…',
      'Waking up the backstage players…',
      'Bribing the buffer elves…',
      'Checking where the chorus hides…',
      'Polishing your secret drum kit…',
      'Teaching every key its cue…',
      'Warming the pads, almost ready…'
    ],
    audio: [
      'Listening for the good bits…',
      'Finding the hits worth keeping…',
      'Slicing your sound into keys…',
      'Counting the beat…'
    ],
    shuffle: [
      'Shaking up the deck…',
      'Hiding fresh moments under your keys…',
      'Scrambling the song into a new kit…',
      'Dealing a brand-new set of slices…',
      'Dropping every key somewhere new…'
    ]
  };
  const loader = {
    open: false,
    finishing: false,
    mode: 'boot',
    token: 0,
    startedAt: 0,
    displayP: 0,
    targetP: 0,
    raf: 0,
    capTimer: null,
    swapTimer: null,
    hideTimer: null,
    safetyTimer: null,
    lines: [],
    lineIdx: 0,
    onDone: null
  };

  function shuffleLines(arr, keepFirst) {
    let list = arr.slice();
    let start = keepFirst ? 1 : 0;
    for (let i = list.length - 1; i > start; i--) {
      let j = start + Math.floor(Math.random() * (i - start + 1));
      let t = list[i]; list[i] = list[j]; list[j] = t;
    }
    return list;
  }

  function clearLoaderTimers() {
    if (loader.raf) { cancelAnimationFrame(loader.raf); loader.raf = 0; }
    clearInterval(loader.capTimer); loader.capTimer = null;
    clearTimeout(loader.swapTimer); loader.swapTimer = null;
    clearTimeout(loader.hideTimer); loader.hideTimer = null;
    clearTimeout(loader.safetyTimer); loader.safetyTimer = null;
  }

  function setLoaderCaptionText(text) {
    if (!dom.loaderCaption || dom.loaderCaption.textContent === text) return;
    clearTimeout(loader.swapTimer);
    dom.loaderCaption.classList.add('is-swapping');
    loader.swapTimer = setTimeout(function () {
      if (!dom.loaderCaption) return;
      dom.loaderCaption.textContent = text;
      dom.loaderCaption.classList.remove('is-swapping');
    }, 180);
  }

  function rotateLoaderCaption() {
    if (!loader.open || loader.finishing) return;
    if (slots.some(function (s) { return s.adPlaying; })) {
      setLoaderCaptionText('YouTube is playing an ad — almost ready…');
      return;
    }
    if (slowRuntime && now() - loader.startedAt > 5200) {
      setLoaderCaptionText('Slow connection — hanging in there…');
      return;
    }
    loader.lineIdx = (loader.lineIdx + 1) % loader.lines.length;
    setLoaderCaptionText(loader.lines[loader.lineIdx]);
  }

  function setLoaderTarget(p) {
    if (!loader.open || loader.finishing) return;
    let next = clamp(Number(p) || 0, 0, 0.98);
    if (next > loader.targetP) loader.targetP = next;
  }

  function syncLoaderWarmup(readyCount, total) {
    if (!loader.open || loader.finishing || !total) return;
    let frac = clamp(readyCount / total, 0, 1);
    let base = loader.mode === 'shuffle' ? 0.16 : 0.36;
    setLoaderTarget(base + (0.98 - base) * frac);
    if (!warmupRun.active && readyCount >= total) finishLoader();
  }

  function stepLoader() {
    loader.raf = 0;
    if (!loader.open || !dom.loaderFill) return;
    if (!loader.finishing && loader.targetP < 0.93) {
      // Gentle micro-creep while waiting on network so the fill glides smoothly.
      loader.targetP = Math.min(0.93, loader.targetP + 0.00055);
    }
    let speed = loader.finishing ? 0.24 : 0.12;
    loader.displayP += (loader.targetP - loader.displayP) * speed;
    if (loader.finishing && loader.targetP - loader.displayP < 0.005) loader.displayP = 1;
    dom.loaderFill.style.setProperty('--p', loader.displayP.toFixed(4));

    if (loader.finishing && loader.displayP >= 0.998) {
      dom.loaderFill.style.setProperty('--p', '1');
      let tok = loader.token;
      let cb = loader.onDone;
      loader.onDone = null;
      let reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      dom.appLoader.classList.add('is-full');
      loader.hideTimer = setTimeout(function () {
        if (loader.token !== tok) return;
        dom.appLoader.classList.add('is-done');
        document.body.classList.remove('is-app-loading');
        setTimeout(fitBoard, 40);
        keysLoaded();
        loader.open = false;
        loader.finishing = false;
        clearLoaderTimers();
        loader.hideTimer = setTimeout(function () {
          if (loader.token !== tok) return;
          dom.appLoader.hidden = true;
          dom.appLoader.classList.remove('is-full', 'is-done', 'is-entering');
          if (cb) cb();
        }, reduced ? 80 : 340);
      }, reduced ? 40 : 210);
      return;
    }
    loader.raf = requestAnimationFrame(stepLoader);
  }

  function showLoader(mode, opts) {
    opts = opts || {};
    if (!dom.appLoader || demoEngine || SITE_MODE === 'landing' || !gatePassed) return;
    clearLoaderTimers();
    loader.token += 1;
    loader.open = true;
    loader.finishing = false;
    loader.mode = mode || 'boot';
    loader.startedAt = now();
    loader.onDone = opts.onDone || null;
    loader.displayP = opts.instant ? 0.06 : 0;
    loader.targetP = loader.mode === 'shuffle' ? 0.20 : 0.14;
    let pool = LOADER_LINES[loader.mode === 'shuffle' ? 'shuffle' : (loader.mode === 'audio' ? 'audio' : 'load')];
    loader.lines = shuffleLines(pool, !!opts.instant);
    loader.lineIdx = 0;

    if (dom.loaderCaption) {
      dom.loaderCaption.classList.remove('is-swapping');
      dom.loaderCaption.textContent = loader.lines[0];
    }
    if (dom.loaderFill) dom.loaderFill.style.setProperty('--p', loader.displayP.toFixed(4));
    dom.appLoader.classList.remove('is-full', 'is-done', 'is-entering');
    dom.appLoader.hidden = false;
    document.body.classList.add('is-app-loading');
    setKeysCharging(true);
    if (!opts.instant) {
      dom.appLoader.classList.add('is-entering');
      void dom.appLoader.offsetWidth;
      dom.appLoader.classList.remove('is-entering');
    }

    loader.capTimer = setInterval(rotateLoaderCaption, 1450);
    let tok = loader.token;
    loader.safetyTimer = setTimeout(function () {
      if (loader.token === tok && loader.open) finishLoader();
    }, 14500);
    loader.raf = requestAnimationFrame(stepLoader);
  }

  function finishLoader(immediate) {
    if (!dom.appLoader) return;
    if (!loaderLiftMs && loader.open) loaderLiftMs = Math.round(now());
    if (!loader.open) {
      dom.appLoader.hidden = true;
      dom.appLoader.classList.remove('is-full', 'is-done', 'is-entering');
      document.body.classList.remove('is-app-loading');
      setTimeout(fitBoard, 40);
      keysLoaded();
      return;
    }
    if (immediate) {
      let cb = loader.onDone;
      loader.onDone = null;
      loader.open = false;
      loader.finishing = false;
      loader.token += 1;
      clearLoaderTimers();
      dom.appLoader.hidden = true;
      dom.appLoader.classList.remove('is-full', 'is-done', 'is-entering');
      document.body.classList.remove('is-app-loading');
      setTimeout(fitBoard, 40);
      keysLoaded();
      if (cb) cb();
      return;
    }
    if (loader.finishing) return;
    clearInterval(loader.capTimer); loader.capTimer = null;
    clearTimeout(loader.safetyTimer); loader.safetyTimer = null;
    // Give very fast shuffles/cached loads a tiny smooth beat so the fill sweeps cleanly.
    let elapsed = now() - loader.startedAt;
    let delay = (loader.mode === 'shuffle' && elapsed < 260) ? (260 - elapsed) : 0;
    let tok = loader.token;
    if (delay > 0) {
      loader.targetP = Math.max(loader.targetP, 0.72);
      setTimeout(function () {
        if (loader.token !== tok || !loader.open) return;
        loader.finishing = true;
        loader.targetP = 1;
        if (!loader.raf) loader.raf = requestAnimationFrame(stepLoader);
      }, delay);
      return;
    }
    loader.finishing = true;
    loader.targetP = 1;
    if (!loader.raf) loader.raf = requestAnimationFrame(stepLoader);
  }

  function boot() {
    // An old long share link opened on the landing address: hand it to the app.
    if (SITE_MODE === 'landing' && /^#s=/.test(location.hash)) { location.replace(APP_URL + location.hash); return; }
    cacheDom();
    applyBootState();
    openSongFromHash();
    openFromShareSheet();
    decideEmptyStart();
    bindEvents();
    if (SITE_MODE !== 'landing') bindMic();
    setupTooltips();
    setupGate();
    if (SITE_MODE !== 'landing') {
      if (gatePassed && !emptyStart) showLoader('boot', { instant: true });
      else if (dom.appLoader) dom.appLoader.hidden = true;
      if (DEBUG_MODE) dbgInit();
      try { if (localStorage.getItem(CONFIG.HINT_KEY) === '1') dom.hint.classList.add('is-done'); } catch (err) { /* ignore */ }
      renderBoard();
      renderTimeline();
      renderSegs();
      renderRec();
      renderBeatsCount();
      setupAccounts();
      if (emptyStart) {
        useKind('none');
        setTitle('', '');
        bindSourceCard();
      } else {
        setTitle(state.title, 'Loading…');
        setAmbient(state.videoId);
        useKind(kindOf(state.videoId || CONFIG.DEFAULT_VIDEO.id));
      }
      if (shareSheetNote) setTimeout(function () { toast(shareSheetNote, 'warn'); }, 600);
      registerShareWorker();
      bindFitBoard();
    }
  }

  /* Debug handle. */
  window.app = {
    config: CONFIG,
    state: state,
    slots: slots,
    press: press,
    release: release,
    loadSong: loadSong,
    stopAll: stopAll,
    playTake: playTake,
    parseVideoId: parseVideoId,
    encodeTake: encodeTake,
    decodeTake: decodeTake,
    rec: rec,
    replay: replay,
    auth: auth,
    extras: {
      list: extras,
      add: addExtraFromBytes,
      remove: removeExtra
    },
    ui: {
      tlSrc: function () { return tlSrc; },
      renderSrcTabs: renderSrcTabs
    },
    debugCanon: CANON,
    groove: { state: groove, start: startDrums, stop: stopDrums, clockOn: clockOn, snapTarget: snapTarget },
    starter: { id: STARTER_ID, load: loadStarter },
    onShuffle: onShuffle,
    buildShare: buildShareData,
    audio: {
      state: au,
      open: function (bytes, title) {
        return auOpen(bytes, { id: newLocalId(), title: title || 'Test sound', origin: 'file', blob: new Blob([bytes.slice(0)], { type: 'audio/wav' }), mime: 'audio/wav' });
      },
      shuffle: auShuffle,
      shareData: auShareData
    },
    metro: {
      state: metro,
      start: startMetro,
      stop: stopMetro,
      toggle: toggleMetro,
      setBpm: setMetroBpm,
      tap: tapMetro,
      open: openMetroPop,
      close: closeMetroPop
    },
    loader: {
      state: loader,
      show: showLoader,
      finish: finishLoader
    },
    debug: {
      enabled: DEBUG_MODE,
      log: dbgLog,
      summary: dbgSummary,
      clear: dbgClear,
      warmup: function () {
        let list = activeList();
        let ready = list.filter(function (i) { return padReady[i]; }).length;
        return {
          active: warmupRun.active,
          ready: ready,
          total: list.length,
          elapsedMs: warmupRun.startedAt ? Math.round((warmupRun.doneAt || now()) - warmupRun.startedAt) : 0
        };
      }
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
