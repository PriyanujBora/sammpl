import { CANON, LAYOUTS, charFromEvent } from '@samppl/shared/src/keys'
import { encodeTake, decodeTake, REC_MAX_MS, REC_MAX_EVENTS } from '@samppl/shared/src/take'
import { decodeAudio, encodeWav, auRegion } from '@samppl/audio-engine/src/pcm'
import { auAnalyze } from '@samppl/audio-engine/src/analysis'
import { createMixer, cleanMix } from '@samppl/audio-engine/src/mixer'
import { intervals, fadeEdges, pitchClass } from '@samppl/audio-engine/src/chops'
import { bindBrandPop, setupTooltips } from '@samppl/ui/src/interactions'
import { api } from './api'
import { loadMod } from './features'
import { workspace, publishTracks, publishPads } from './workspace'
import { workbench, refreshDesk } from './workbench'

// Called once after the React controls mount. The transport, key presses and
// waveform painting run directly on the audio and animation clocks.
export function startRuntime() {

  /* ---------------------------------------------------------------------
     CONFIG
     Pads are identified by their key. CANON is the fixed order every pad
     time is stored in, so switching 16 <-> 36 keeps the keys you know.
  --------------------------------------------------------------------- */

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
    REC_MAX_MS,
    REC_MAX_EVENTS,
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

  const SITE_MODE = document.documentElement.dataset.site;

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
  const OPT_VOICES = /^[1-5]$/.test(QS.get('voices') || '') ? Number(QS.get('voices')) : 0;
  // Server safety switch (Worker env YT_VOICES): a hard cap on YouTube players.
  // "1" means no hidden players at all, every key plays on the visible one.
  const VOICE_CAP = Number(document.documentElement.getAttribute('data-yt-voices')) || 0;
  // (Tried and dropped: silencing hot voices with volume 0 instead of mute made
  // every tap on Android 2-4x slower, likely several unmuted videos fighting.)
  const OPT_HOT = QS.get('hot') === '1' ? true : (QS.get('hot') === '0' ? false : null);
  const OPT_PARK = /^(on|off)$/.test(QS.get('park') || '') ? QS.get('park') : null;
  //   ?v0=0                    never play keys on the big visible player (only the small hidden ones)
  // Real-phone tests (Android, Nov 2026): taps on the big visible player took
  // ~800-1000 ms vs ~50-300 ms on the small hidden ones, so Android phones play
  // keys only on the hidden players. ?v0=1 brings the old behaviour back.
  const OPT_NOV0 = OPT_VOICES !== 1 && VOICE_CAP !== 1 &&
    (QS.get('v0') === '0' || (IS_TOUCH && !IS_IOS && QS.get('v0') !== '1'));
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
    let n = OPT_VOICES ? OPT_VOICES : (IS_IOS || isSlowMode()) ? 3 : IS_TOUCH ? 4 : CONFIG.VOICES;
    return VOICE_CAP ? Math.min(n, VOICE_CAP) : n;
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
    take: null,         // { events: [{i, t, d}], ms }
    keyFx: null,        // per key { st, rev, len } on your own sounds (Tape, Reverse, Trim)
    fx: { c: 0, e: '', s: 0 },   // Shape on your own sounds: Colour, Era, Space
    kfFor: null         // the sound keyFx belongs to (a new sound starts clean)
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
  let shareFlips = 0;
  // Remix lineage of the shared samppl this page opened on, and of yours.
  let shareLine = { sid: null, parent: null, remixes: 0, gen: 1, noRemix: false };
  const NOREMIX_KEY = 'samppl_noremix_v1';
  let remix = { of: null, vid: null };   // the share your samppl was made from (and its sound)
  function remixAllowed() { try { return localStorage.getItem(NOREMIX_KEY) !== '1'; } catch (err) { return true; } }
  function ordinal(n) { let s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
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
    workbench.getState().open(null);
    if (performanceMode) setPerformance(false);
    document.body.classList.remove('arranging');
    if (kind !== 'au' && dom.splitDialog?.open) dom.splitDialog.close();
    renderShape();
    if (dom.shareMenu && !dom.shareMenu.hidden) toggleShareMenu(false);
    dockMap(kind === 'au');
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
      if (demoEngine) { playStarterDemo(); return; }
      finishLoader(true);
      toast("Can't reach YouTube — check your connection or ad-blocker", 'error');
    };
    document.head.appendChild(tag);
    setTimeout(function () {
      if (!apiReady) {
        if (demoEngine) { playStarterDemo(); return; }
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
    if (demoEngine && index === 0) { playStarterDemo(); return; }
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
    let g = swungGridAt(metro.lastClick, tNow, sub, metro.snap);
    g = tNow + (g - tNow) * metro.snapStr / 100;   // strength: pull part way to the grid
    let gridMs = now() + (g - tNow) * 1000;
    return { at: gridMs, ahead: gridMs - now() };
  }

  function livePress(padIndex) {
    onFirstPlay();
    let held = state.length === 0 && !keyOwnsLen(padIndex);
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
    if (state.length !== 0 || keyOwnsLen(padIndex)) return;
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
    let ownLen = kfx(padIndex) && kfx(padIndex).len;
    let timedMs = opts.dur ? Math.max(source === 'replay' ? 30 : CONFIG.MIN_SOUND_MS, opts.dur)
      : ownLen ? Math.max(CONFIG.MIN_SOUND_MS, Math.round(ownLen * 1000))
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

    if (source === 'live') recordPress(slot, padIndex);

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
    recordPress(slot, q.pad);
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
    if (slot.recEvent && slot.recEvent.t === null && (rec.status === 'rec' || slot.recEvent.wall)) {
      // A snapped hit is stored on its beat, so the recording comes out tight.
      slot.recEvent.t = Math.max(0, Math.round((slot.snapAt || now()) - (slot.recEvent.wall ? 0 : rec.start)));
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
    Object.keys(rolls).forEach(function (k) { stopRoll(Number(k)); });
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
  const AU_MAX_REC_S = 60;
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
  // The built-in starter kit: rendered on the device (@samppl/audio-engine/src/starter.js), never
  // uploaded. It looks like a shared-sound id so share links and saved beats
  // carry it as a plain reference; loadAudioById() renders it instead of fetching.
  const STARTER_ID = 'au:5a3e7e000001';
  const BUILT_IN_CRATES = [
    { id: 'au:5a3e7e000001', short: 'Lo-fi Rhodes', meta: '84 BPM · C', color: 'var(--pop-pink)' },
    { id: 'au:5a3e7e000002', short: 'Soul Chop', meta: '90 BPM · Fm', color: 'var(--pop-orange)' },
    { id: 'au:5a3e7e000003', short: 'Midnight House', meta: '124 BPM · Am', color: 'var(--pop-cyan)' },
    { id: 'au:5a3e7e000004', short: 'Dark Trap', meta: '140 BPM · C#m', color: 'var(--pop-yellow)' },
    { id: 'au:5a3e7e000005', short: 'Dusty Jazz', meta: '88 BPM · Dm', color: 'var(--pop-green)' },
    { id: 'au:5a3e7e000006', short: 'Vocal Haze', meta: '76 BPM · Gm', color: 'var(--pop-peach)' }
  ];
  function isCrateId(id) { return BUILT_IN_CRATES.some(function (c) { return c.id === id; }); }

  // iPhone: play even with the silent switch on (iOS 17+), and switch to a
  // recording session only while the mic is open.
  function setAudioSession(type) {
    try { if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type; } catch (err) { /* ignore */ }
  }

  /* ---------- Shape: Colour, Era and Space on your own sounds (@samppl/audio-engine/src/fx.js) ----------
     One setting for the whole build, saved with it and sent in share links (fx).
     The chain is only built once something is turned on. */
  const shape = { mod: null, chain: null, popOpen: false, loading: null };
  let mix = {}, solo = '', mixer = null;
  let bypassShape = false;
  function updateMixer() {
    const settings = bypassShape ? {...mix, pads:{...mix.pads,effect:0}} : mix;
    mixer?.update(settings, metro.bpm, solo);
  }
  // Timing and pad number seed a repeatable velocity. All passes of a loop
  // and its offline export use exactly the same accents.
  function hitVelocity(e) {
    if (!mix[layerOf(e)]?.feel) return 1;
    return .85 + ((Math.round(e.t / 10) * 31 + e.i * 17) % 16) / 100;
  }
  function restoreMix(value) {
    mix = cleanMix(value);
    bypassShape = false;
    solo = '';
    updateMixer();
  }
  function shapeFlat(fx) { return !fx || (!fx.c && !fx.e && !fx.s); }
  function shapeLoad() {
    if (shape.mod) return Promise.resolve(shape.mod);
    if (!shape.loading) shape.loading = loadMod('fx').then(function (m) { shape.mod = m; return m; }, function (err) { shape.loading = null; throw err; });
    return shape.loading;
  }
  function shapeApply() {
    if (!au.ctx || !au.keysIn || !au.out) return;
    if (shapeFlat(state.fx) && !shape.chain) return;
    if (!shape.mod) { shapeLoad().then(shapeApply, function () { /* stays dry */ }); return; }
    if (!shape.chain) {
      try { au.keysIn.disconnect(); } catch (err) { /* ignore */ }
      shape.chain = shape.mod.buildChain(au.ctx, au.keysIn, au.out);
    }
    shape.chain.set(bypassShape ? {} : state.fx);
  }
  function setShape(fx, quiet) {
    state.fx = { c: clamp(Math.round(Number(fx.c) || 0), -100, 100), e: ['', 'sp', 'mpc', 'sk', 'vinyl'].indexOf(fx.e) > 0 ? fx.e : '', s: clamp(Math.round(Number(fx.s) || 0), 0, 100) };
    shapeApply();
    renderShape();
    if (!quiet) saveSoon();
  }
  function shapeCode(fx) {
    if (shapeFlat(fx)) return '';
    return 'c' + fx.c + '.e' + (fx.e || '-') + '.s' + fx.s;
  }
  function parseShape(code) {
    let m = /^c(-?\d{1,3})\.e([a-z-]{1,5})\.s(\d{1,3})$/.exec(String(code || ''));
    if (!m) return { c: 0, e: '', s: 0 };
    let e = m[2] === '-' ? '' : m[2];
    return { c: clamp(Number(m[1]), -100, 100), e: ['sp', 'mpc', 'sk', 'vinyl'].indexOf(e) !== -1 ? e : '', s: clamp(Number(m[3]), 0, 100) };
  }
  const ERA_NAMES = { '': 'Clean', sp: 'SP-1200', mpc: 'MPC60', sk: 'SK-1', vinyl: 'Vinyl' };
  function renderShape() {
    if (!dom.shapePill) return;
    // Embedded players bypass the effects chain. Added sounds still use it.
    let addedOnly = activeKind !== 'au';
    dom.shapeWrap.hidden = addedOnly && !extras.length;
    if (dom.shapeWrap.hidden) {
      if (shape.popOpen) closeShapePop();
      return;
    }
    dom.shapeOpen.dataset.tip = addedOnly ? 'Shape added sounds only' : 'Shape your sound · Colour, Era, Space';
    let fx = state.fx || { c: 0, e: '', s: 0 };
    let on = !shapeFlat(fx);
    dom.shapePill.classList.toggle('is-on', on);
    let bits = [];
    if (fx.e) bits.push(ERA_NAMES[fx.e]);
    if (fx.c) bits.push(fx.c < 0 ? 'Dark' : 'Thin');
    if (fx.s) bits.push('Space');
    if (dom.shapeName) dom.shapeName.textContent = on ? bits.slice(0, 2).join(' · ') : 'Shape';
    if (dom.shapeColour && document.activeElement !== dom.shapeColour) dom.shapeColour.value = String(fx.c);
    if (dom.shapeSpace && document.activeElement !== dom.shapeSpace) dom.shapeSpace.value = String(fx.s);
    if (dom.shapeEras) Array.prototype.forEach.call(dom.shapeEras.querySelectorAll('[data-era]'), function (b) {
      b.setAttribute('aria-checked', b.dataset.era === fx.e ? 'true' : 'false');
    });
    if (dom.shapeNote) dom.shapeNote.textContent = addedOnly
      ? 'Only affects your added sounds. The song stays unchanged.'
      : 'On your own sounds · saved with the samppl';
    if (dom.shapeReset) dom.shapeReset.hidden = !on;
  }
  function openShapePop() {
    if (!dom.shapePop || dom.shapeWrap.hidden) return;
    if (metro.popOpen) closeMetroPop();
    if (groove.popOpen) closeDrumPop();
    shape.popOpen = true;
    dom.shapePop.hidden = false;
    placePop(dom.shapePop, dom.shapeWrap);
    dom.shapeOpen.setAttribute('aria-expanded', 'true');
    renderShape();
    shapeLoad().catch(function () { /* applied when it arrives */ });
  }
  function closeShapePop() {
    if (!dom.shapePop) return;
    shape.popOpen = false;
    dom.shapePop.hidden = true;
    dom.shapeOpen.setAttribute('aria-expanded', 'false');
  }
  function bindShapeEvents() {
    if (!dom.shapeOpen) return;
    dom.shapeOpen.addEventListener('click', function () { if (shape.popOpen) closeShapePop(); else openShapePop(); });
    dom.shapeColour.addEventListener('input', function () {
      let v = Number(dom.shapeColour.value);
      if (Math.abs(v) < 6) v = 0;                  // a soft detent at the middle
      setShape(Object.assign({}, state.fx, { c: v }));
    });
    dom.shapeColour.addEventListener('dblclick', function () { setShape(Object.assign({}, state.fx, { c: 0 })); });
    dom.shapeSpace.addEventListener('input', function () { setShape(Object.assign({}, state.fx, { s: Number(dom.shapeSpace.value) })); });
    dom.shapeEras.addEventListener('click', function (e) {
      let b = e.target.closest ? e.target.closest('[data-era]') : null;
      if (!b) return;
      setShape(Object.assign({}, state.fx, { e: b.dataset.era }));
    });
    dom.shapeReset.addEventListener('click', function () { setShape({ c: 0, e: '', s: 0 }); });
    renderShape();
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
      // Keys of your own sounds pass through Shape (Colour / Era / Space) on the way in.
      au.keysIn = au.ctx.createGain();
      au.keysIn.connect(master);
      mixer = createMixer(au.ctx, au.keysIn, master, true);
      updateMixer();
      if (shape.mod) shapeApply();
    }
    if (au.ctx.state === 'suspended') { try { au.ctx.resume(); } catch (err) { /* ignore */ } }
    return au.ctx;
  }

  /* ---------- Tape, Reverse, Trim: per key, your own sounds only ----------
     Songs stream through YouTube's and SoundCloud's players, which may only
     be played and timed, never reshaped, so these work on sounds that live
     in the page (mic, uploads, the starter kit). Tape moves pitch and speed
     together, like a varispeed sampler or a 45 played at 33. Reverse plays
     the key's chop backwards so it ends on its start. Trim sets where the
     chop stops. Stretch makes the chop longer or shorter at the same pitch
     (scroll on it in the key map). Saved with the sound and carried in
     share links (kf). */
  const KF_MAX_ST = 12;
  const KF_ITEM_RE = /^(-?\d{1,2})?(r)?(p)?(?:e([0-9a-z]{1,3}))?(?:x([0-9a-z]{1,3}))?$/;
  const SX_MIN = 0.5, SX_MAX = 4;
  function kfOwnKey(i) { return activeKind === 'au' || !!extraOf(i); }
  function kfReset() { state.keyFx = new Array(36).fill(null); state.kfFor = state.videoId; }
  function kfx(i) { return state.keyFx && state.kfFor === state.videoId ? state.keyFx[i] || null : null; }
  function kfRate(i) { let f = kfx(i); return f && f.st ? Math.pow(2, f.st / 12) : 1; }
  function kfSet(i, patch) {
    if (!state.keyFx || state.kfFor !== state.videoId) kfReset();
    let cur = Object.assign({ st: 0, rev: false, len: 0, sx: 0 }, state.keyFx[i] || {}, patch);
    cur.st = clamp(Math.round(cur.st || 0), -KF_MAX_ST, KF_MAX_ST);
    cur.rev = !!cur.rev;
    cur.ring = !!cur.ring;
    cur.len = cur.len > 0 ? round(clamp(cur.len, 0.03, 9.99), 2) : 0;
    cur.sx = cur.sx > 0 ? round(clamp(cur.sx, SX_MIN, SX_MAX), 2) : 0;
    if (Math.abs(cur.sx - 1) < 0.005) cur.sx = 0;
    state.keyFx[i] = (cur.st || cur.rev || cur.ring || cur.len || cur.sx) ? cur : null;
    return state.keyFx[i];
  }
  // "4r,,-5pe1o,…": semitones, r = reversed, p = rings on (not cut by the next hit), e = trim length in centiseconds (base 36), x = stretch in percent (base 36).
  function kfEncode() {
    if (!state.keyFx || state.kfFor !== state.videoId) return null;
    let any = false;
    let parts = state.keyFx.map(function (f) {
      if (!f) return '';
      any = true;
      return (f.st ? String(f.st) : '') + (f.rev ? 'r' : '') + (f.ring ? 'p' : '') + (f.len ? 'e' + Math.round(f.len * 100).toString(36) : '') + (f.sx ? 'x' + Math.round(f.sx * 100).toString(36) : '');
    });
    return any ? parts.join(',') : null;
  }
  function kfDecode(s) {
    if (typeof s !== 'string' || s.length > 600) return null;
    let parts = s.split(',');
    if (parts.length !== 36) return null;
    let any = false;
    let out = parts.map(function (p) {
      let m = KF_ITEM_RE.exec(p);
      if (!p || !m) return null;
      let f = { st: m[1] ? clamp(parseInt(m[1], 10), -KF_MAX_ST, KF_MAX_ST) : 0, rev: !!m[2], ring: !!m[3], len: m[4] ? clamp(parseInt(m[4], 36) / 100, 0, 9.99) : 0, sx: m[5] ? clamp(parseInt(m[5], 36) / 100, SX_MIN, SX_MAX) : 0 };
      if (Math.abs(f.sx - 1) < 0.005) f.sx = 0;
      if (!f.st && !f.rev && !f.ring && !f.len && !f.sx) return null;
      any = true;
      return f;
    });
    return any ? out : null;
  }
  // A reversed copy of a sound, made once and kept while the sound is alive.
  const revCache = new WeakMap();
  function reversedOf(buffer) {
    let r = revCache.get(buffer);
    if (r) return r;
    r = au.ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      let src = buffer.getChannelData(c);
      let dst = r.getChannelData(c);
      for (let k = 0, n = src.length; k < n; k++) dst[k] = src[n - 1 - k];
    }
    revCache.set(buffer, r);
    return r;
  }
  // Where in its sound a key's chop runs out: the key's trim, else the next
  // key of the same sound, at most 2 s (what Reverse plays backwards).
  function kfChopLen(i) {
    let f = kfx(i);
    if (f && f.len) return f.len;
    let ex = extraOf(i);
    let t0 = keyTime(i);
    let dur = ex ? ex.buffer.duration : state.duration;
    let next = dur;
    for (let k = 0; k < 36; k++) {
      if (k === i || (state.padSrc[k] || 0) !== (state.padSrc[i] || 0)) continue;
      let t = keyTime(k);
      if (t > t0 + 0.04 && t < next) next = t;
    }
    return round(clamp(next - t0, 0.08, 2), 2);
  }
  // Where a sounding voice is in its sound right now (for playheads and the waveform).
  function voicePos(v, at) {
    let el = Math.max(0, at - v.startAt) * (v.rate || 1) / (v.sx || 1);
    return v.rev ? Math.max(v.offset, v.offset + v.chop - el) : v.offset + el;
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
    // An extra key plays its own sound from its own time; Tape, Reverse, Trim and ring come with the key.
    let spec = ctx ? keyVoiceSpec(padIndex) : null;
    if (!ctx || !spec) return -1;
    if (!au.delayNoted && (opts.source || 'live') === 'live') setTimeout(checkOutputDelay, 400);
    let source = opts.source || 'live';
    let offset = spec.offset;
    let when = opts.atCtx && opts.atCtx > ctx.currentTime ? opts.atCtx : ctx.currentTime;
    // Same key again cuts its last sound; a new live hit cuts earlier live
    // sounds whose key is already up (no pile-ups, same rule as songs).
    // A key set to ring (like a pad set to poly) is cut by nothing, not even itself.
    let ring = spec.ring;
    const lane = String(opts.lane || (loop.overdub ? loop.layer : 1));
    au.voices.slice().forEach(function (v) {
      if (v.done || v.ring) return;
      if (v.pad === padIndex && v.lane === lane && v.startAt <= when) audioStopVoice(v, when, true);
      else if (source === 'live' && v.source === 'live' && !v.held && v.startAt <= when) audioStopVoice(v, when, true);
    });
    let rate = spec.rate;
    let chop = spec.chop;
    let playBuf = spec.playBuf;
    let playOff = spec.playOff;
    let src = ctx.createBufferSource();
    src.buffer = playBuf;
    if (rate !== 1) src.playbackRate.value = rate;
    let g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(opts.velocity ?? 1, when + 0.0025);
    src.connect(g);
    g.connect(mixer.channel(lane));
    src.start(when, playOff);
    let v = { pad: padIndex, src: src, gain: g, startAt: when, offset: offset, held: !!opts.held,
      rate: rate, rev: spec.rev, chop: chop, ring: ring, sx: spec.sx || 1,
      source: source, lane, recEvent: null, stopAt: 0, done: false, glowTimer: null, endTimer: null };
    au.voices.push(v);
    if (loop.on && loop.overdub && source === 'live') loopCapture(v, when);
    src.onended = function () { audioDropVoice(v); };
    let timedMs = opts.dur ? Math.max(source === 'replay' ? 30 : CONFIG.MIN_SOUND_MS, opts.dur)
      : (opts.held || keyOwnsLen(padIndex) ? null : Math.round((state.length || 0.5) * 1000));
    if (timedMs) audioStopVoice(v, when + timedMs / 1000, false);
    if (spec.cap) audioStopVoice(v, when + spec.cap / rate, false);
    // Trim (or the end of a reversed chop): the key stops there, sped up or slowed by Tape.
    if (spec.trim) audioStopVoice(v, when + spec.trim / rate, false);
    if (source === 'live') {
      recordPress(v, padIndex);
      if (v.recEvent && (rec.status === 'rec' || v.recEvent.wall)) {
        let heardAt = opts.snapAt || (now() + (when - ctx.currentTime) * 1000);
        v.recEvent.t = Math.max(0, Math.round(heardAt - (v.recEvent.wall ? 0 : rec.start)));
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
    // Scheduling the backing tracks must not move the editor away from the selected key.
    if (source !== 'replay' && source !== 'loop') selectPad(padIndex);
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
    // At the stop: the take notes where it ended and the key's glow goes out.
    // Its nodes stay connected until the fade has finished (src.onended, or this
    // fallback), so the release is heard instead of being cut off with a click.
    let stopMs = Math.max(0, (at - ctx.currentTime) * 1000);
    v.endTimer = setTimeout(function () {
      if (v.done) return;
      closeRecEvent(v);
      refreshGlow(v.pad);
      v.endTimer = setTimeout(function () { audioDropVoice(v); }, fade * 2500 + 40);
    }, stopMs);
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
    return au.voices.some(function (v) { return !v.done && v.pad === padIndex && v.startAt <= t && !(v.stopAt && v.stopAt <= t); });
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
      audioPress(e.i, { source: 'replay', lane: layerOf(e), velocity:hitVelocity(e), dur: e.d, atCtx: base + e.t / 1000 });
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
    let live = ctx ? au.voices.filter(function (v) {
      return !v.done && v.startAt <= ctx.currentTime && !(v.stopAt && v.stopAt <= ctx.currentTime) && (state.padSrc[v.pad] || 0) === tlSrc;
    }).slice(-headEls.length) : [];
    let dur = srcDuration();
    let B = selBlock();
    headEls.forEach(function (head, k) {
      let v = live[k];
      if (!v || !dur) { head.classList.remove('is-on'); return; }
      let t = voicePos(v, ctx.currentTime);
      if (B && B.i === v.pad) t = B.a + (t - B.a) * B.sx;      // it crosses the block as drawn
      placeHead(head, Math.max(0, t / dur), padColor(v.pad));
      head.classList.add('is-on');
    });
    paintWave(live);
    return au.voices.some(function (v) { return !v.done; });
  }

  /* The key map's waveform, drawn for the part in view. On your own sounds it
     fills the big screen: the selected key's chop is lit, and bars turn the
     key's colour as it plays through them. The strip underneath always shows
     the whole sound, every key's spot, and the window you're looking through. */
  function renderWaveImage() { drawTlWave(); }
  let waveRaf = 0;
  function drawTlWave() {
    if (waveRaf) return;
    waveRaf = requestAnimationFrame(function () { waveRaf = 0; paintWave(null); });
  }
  function mapAnalysis() { let ex = srcExtra(); return ex ? ex.analysis : (activeKind === 'au' ? au.analysis : null); }
  function mapBuffer() { let ex = srcExtra(); return ex ? ex.buffer : (activeKind === 'au' ? au.buffer : null); }

  // Sizes a canvas to its box; returns its pixel ratio, or 0 while it's not on screen.
  // The box is remembered and kept current by a ResizeObserver: measuring it every
  // frame, right after the playheads move, would force a layout each time.
  const canvasBox = new WeakMap();
  let canvasWatch = null;
  function canvasSize(cv) {
    if (!window.ResizeObserver) return { w: cv.clientWidth, h: cv.clientHeight };
    if (!canvasWatch) {
      canvasWatch = new ResizeObserver(function (entries) {
        entries.forEach(function (en) { canvasBox.set(en.target, { w: en.target.clientWidth, h: en.target.clientHeight }); });
        drawTlWave();
      });
    }
    let b = canvasBox.get(cv);
    if (!b) canvasWatch.observe(cv);
    if (!b || !b.w || !b.h) { b = { w: cv.clientWidth, h: cv.clientHeight }; canvasBox.set(cv, b); }
    return b;
  }
  function fitCanvas(cv) {
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let box = canvasSize(cv);
    let w = Math.round(box.w * dpr), h = Math.round(box.h * dpr);
    if (!w || !h) return 0;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    return dpr;
  }

  // Bar heights for bars first..first+count of total across the sound. Zoomed in past
  // the overview's detail they're read from the sound itself, so you see the real attack.
  const rawTops = new WeakMap();
  const barMemos = [{}, {}];   // the sound, and the selected block (slot)
  function waveBars(an, buf, total, first, count, slot) {
    let key = total + ':' + first + ':' + count;
    let memo = barMemos[slot];
    if (memo.key === key && memo.buf === (buf || an)) return memo.bars;
    let out = new Float32Array(count);
    let peaks = an.peaks;
    if (!buf || total <= peaks.length) {
      for (let i = 0; i < count; i++) {
        let a = Math.floor((first + i) / total * peaks.length);
        let b = Math.max(a + 1, Math.floor((first + i + 1) / total * peaks.length));
        let m = 0;
        for (let k = a; k < b && k < peaks.length; k++) if (peaks[k] > m) m = peaks[k];
        out[i] = m;
      }
    } else {
      let chans = [];
      for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chans.push(buf.getChannelData(c));
      let top = rawTops.get(buf);
      if (top === undefined) {
        top = 0;
        chans.forEach(function (d) { for (let s = 0; s < d.length; s += 7) { let x = d[s] < 0 ? -d[s] : d[s]; if (x > top) top = x; } });
        rawTops.set(buf, top);
      }
      let step = buf.length / total;
      for (let i = 0; i < count; i++) {
        let a = Math.max(0, Math.floor((first + i) * step));
        let b = Math.min(buf.length, Math.max(a + 1, Math.floor((first + i + 1) * step)));
        let stride = Math.max(1, Math.floor((b - a) / 160));
        let m = 0;
        for (let c = 0; c < chans.length; c++) {
          let d = chans[c];
          for (let s = a; s < b; s += stride) { let x = d[s] < 0 ? -d[s] : d[s]; if (x > m) m = x; }
        }
        out[i] = top ? Math.min(1, Math.pow(m / top, 0.8)) : 0;
      }
    }
    barMemos[slot] = { key: key, buf: buf || an, bars: out };
    return out;
  }

  // Design tokens read once: the wave repaints every frame while keys play, and
  // getComputedStyle there would force a style recalculation each time.
  const tokenCache = {};
  function cssToken(name, fallback) {
    if (!(name in tokenCache)) tokenCache[name] = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return tokenCache[name] || fallback;
  }

  // live: the voices sounding now (from audioHeads), or null to look them up.
  function paintWave(live) {
    let tw = dom.tlWave;
    if (!tw) return;
    let an = mapAnalysis();
    tw.style.display = an ? 'block' : 'none';
    dom.tlMap.classList.toggle('has-wave', !!an);
    let dur = srcDuration();
    if (!an || !dur) return;
    let dpr = fitCanvas(tw);
    if (dpr) {
      if (!live) {
        let ctx = au.ctx;
        live = ctx ? au.voices.filter(function (v) { return !v.done && v.startAt <= ctx.currentTime && !(v.stopAt && v.stopAt <= ctx.currentTime) && (state.padSrc[v.pad] || 0) === tlSrc; }) : [];
      }
      let w = tw.width, h = tw.height;
      let g = tw.getContext('2d');
      g.clearRect(0, 0, w, h);
      let quiet = cssToken('--ink-3', '#86847E');
      let ink = cssToken('--ink', '#F3F3EF');
      // Bars sit on a grid tied to the sound, so sliding moves them instead of making them shimmer.
      let total = Math.max(24, Math.round(w / (3 * dpr) * tlView.z));
      let first = Math.floor(tlView.o * total);
      let count = Math.max(0, Math.min(total - first, Math.ceil(total / tlView.z) + 1));
      let bars = waveBars(an, mapBuffer(), total, first, count, 0);
      let bw = w * tlView.z / total;
      // Tint the actual slice extent, including gaps between trimmed pads.
      const slices = activeList().filter(i => (state.padSrc[i] || 0) === tlSrc).sort((a,b) => keyTime(a)-keyTime(b));
      slices.forEach((i,k) => {
        const start = keyTime(i);
        const next = k+1 < slices.length ? keyTime(slices[k+1]) : dur;
        const x = (start/dur - tlView.o) * tlView.z * w;
        const width = Math.min(next-start, chopLenOf(i)) / dur * tlView.z * w;
        if (width < 1 || x > w || x+width < 0) return;
        g.fillStyle = padColor(i);
        g.globalAlpha = state.selected === i ? .18 : .095;
        g.fillRect(x,0,width,h);
        g.globalAlpha = .8;
        g.fillRect(x,h-3*dpr,width,3*dpr);
      });
      g.globalAlpha = 1;
      let runs = live.map(function (v) {
        let a = v.rev ? v.offset + v.chop : v.offset;
        let b = voicePos(v, au.ctx.currentTime);
        return { a: Math.min(a, b), b: Math.max(a, b), c: padColor(v.pad), pad: v.pad };
      });
      // One bar: peak p, at source time t, drawn where the map shows time at.
      let bar = function (p, t, at, lit, from) {
        let run = null;
        for (let r = from.length - 1; r >= 0 && !run; r--) if (t >= from[r].a && t <= from[r].b) run = from[r];
        g.globalAlpha = run ? 1 : lit ? 0.9 : mapDocked ? 0.62 : 0.5;
        g.fillStyle = run ? run.c : lit ? ink : quiet;
        let bh = Math.max(dpr, p * h * 0.94);
        g.fillRect((at / dur - tlView.o) * tlView.z * w - bw * 0.3, (h - bh) / 2, Math.max(1, bw * 0.6), bh);
      };
      // The selected block is drawn as long as it plays: stretched, its wave
      // spreads out (or bunches up) over whatever comes after it.
      let B = selBlock();
      let bEnd = B ? B.a + B.len * B.sx : 0;
      let plain = !B || B.sx === 1;
      let others = plain ? runs : runs.filter(function (r) { return r.pad !== B.i; });
      for (let k = 0; k < count; k++) {
        let t = (first + k + 0.5) / total * dur;
        if (!B || t < B.a || t > bEnd) bar(bars[k], t, t, false, others);
      }
      if (B) {
        let mine = plain ? runs : runs.filter(function (r) { return r.pad === B.i; });
        let va = Math.max(B.a, tlView.o * dur), vb = Math.min(bEnd, (tlView.o + 1 / tlView.z) * dur);
        if (vb > va) {
          let n = Math.max(24, Math.round(total * B.sx));
          let f2 = Math.max(0, Math.floor((B.a + (va - B.a) / B.sx) / dur * n));
          let c2 = Math.max(0, Math.min(n, Math.ceil((B.a + (vb - B.a) / B.sx) / dur * n)) - f2);
          let inside = waveBars(an, mapBuffer(), n, f2, c2, 1);
          for (let k = 0; k < c2; k++) {
            let t = (f2 + k + 0.5) / n * dur;
            if (t >= B.a && t <= B.a + B.len) bar(inside[k], t, B.a + (t - B.a) * B.sx, mapDocked || !plain, mine);
          }
        }
      }
      g.globalAlpha = 1;
    }
    if (mapDocked) paintOverview(an, dur);
  }

  let overKey = '';
  function paintOverview(an, dur) {
    let cv = dom.tlOverWave;
    let dpr = cv ? fitCanvas(cv) : 0;
    if (!dpr) return;
    let keys = activeList().filter(function (i) { return (state.padSrc[i] || 0) === tlSrc; });
    let key = [state.videoId, tlSrc, cv.width, cv.height, mapEnd.toFixed(3), state.selected, keys.map(function (i) { return keyTime(i); }).join()].join('|');
    if (key === overKey) return;
    overKey = key;
    let w = cv.width, h = cv.height;
    let g = cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.fillStyle = cssToken('--ink-3', '#86847E');
    g.globalAlpha = 0.5;
    let sw = w / mapEnd;
    let n = Math.max(24, Math.floor(sw / (2 * dpr)));
    let waveH = h - 7 * dpr;
    for (let k = 0; k < n; k++) {
      let p = an.peaks[Math.min(an.peaks.length - 1, Math.floor(k / n * an.peaks.length))];
      let bh = Math.max(dpr, p * waveH * 0.9);
      g.fillRect(k / n * sw, (waveH - bh) / 2, Math.max(1, sw / n * 0.5), bh);
    }
    g.globalAlpha = 1;
    keys.forEach(function (i) {
      g.fillStyle = padColor(i);
      let on = i === state.selected;
      g.fillRect(Math.round(keyTime(i) / dur * sw), on ? 0 : h - 5 * dpr, 2 * dpr, on ? h : 5 * dpr);
    });
  }

  // After recording, the live picture is wiped; the map (if there's a sound) shows itself again.
  function drawWave() {
    let cv = dom.auWave;
    if (cv && cv.width) cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
    drawTlWave();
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
    if (state.take) { renderLayersSoon(); saveLayeredBeat(); }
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
      if (isVoiceExtra(ex)) return;   // your voice stays where you recorded it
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
    const session = ++restoreGeneration;
    restoringSounds = true;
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
      if (session !== restoreGeneration) return;
      extras.push({
        id: s.id, title: s.title, buffer: buffer, analysis: analysis,
        origin: got.origin, blob: got.blob, mime: got.mime,
        color: EXTRA_COLORS[extras.length], times: s.times.slice(), used: [],
        kit: !!s.kit, caps: null
      });
      map[j + 1] = extras.length;
    }
    if (session !== restoreGeneration) return;
    padSrc.forEach(function (v, p) { state.padSrc[p] = map[v] || 0; });
    extras.forEach(function (ex, j) { if (ex.kit) ex.caps = extraKitCaps(ex, j + 1); });
    // Bass & keys: its keycap names, from the key in its title.
    let ik = extras.filter(function (ex) { return /^Bass & keys · /.test(ex.title); });
    if (ik.length) {
      try {
        let st = await loadMod('starter');
        ik.forEach(function (ex) {
          ex.inKey = true;
          ex.names = st.namesFor(st.shiftFor(ex.title.slice('Bass & keys · '.length)));
          // Its slices start where a fresh render puts them: the sound is that render.
          ex.kitTimes = st.sliceTimes();
        });
      } catch (err) { /* names are a nicety */ }
    }
    if (session !== restoreGeneration) return;
    restoringSounds = false;
    afterExtrasChange();
  }

  /* ---------- source tabs above the key map ---------- */

  function shortName(title) {
    let s = cleanTitle(title) || 'Your sound';
    return s.length > 24 ? s.slice(0, 23).replace(/\s+$/, '') + '…' : s;
  }

  // One chip per sound on the keys. The chip of the selected key's sound is active.
  function renderSrcTabs() {
    renderShape();
    let box = dom.srcTabs;
    if (!box) return;
    let show = activeKind !== 'none' && state.duration > 0;
    box.hidden = !show;
    box.textContent = '';
    if (!show) return;
    let on = state.padSrc[state.selected] || 0;
    // Extra sound sources can also be removed from the waveform header.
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
      pill.appendChild(el('span', 'src-tab-label', /^(Hits|Tones) · /.test(ex.title) ? ex.title.split(' · ')[0] : shortName(ex.title)));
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
    // Your own sound: the starter chords and bass, moved into its key.
    if (activeKind === 'au' && state.videoId !== STARTER_ID && extras.length < EXTRA_MAX && !extras.some(function (x) { return x.inKey; })) {
      let bk = el('button', 'src-tab src-tab-add', '+ Bass & keys');
      bk.type = 'button';
      bk.id = 'srcTabKeys';
      bk.setAttribute('data-tip', 'Chords and bass from the starter kit, in the key of your sound');
      box.appendChild(bk);
    }
    box.classList.toggle('multiple', !!extras.length);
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
    if (tab.id === 'srcTabKeys') { addKeysInKey(); return; }
    switchSource(Number(tab.getAttribute('data-src')));
  }

  // Split an upload into hits and tones, each an extra sound on its own row.
  let splitBusy = false;
  async function splitUpload() {
    if (splitBusy || !au.buffer || activeKind !== 'au') return;
    if (starterMode) return;
    if (extras.length) { toast('Split needs both extra slots · remove your extra sounds first', 'warn'); return; }
    splitBusy = true;
    workspace.setState({ splitting: true });
    renderTimeline();
    let vid = state.videoId;
    toast('Splitting your sound… you can keep playing', 'ok', 4000);
    try {
      let mod = await loadMod('split');
      let last = 0;
      let res = await mod.splitSound(au.buffer, function (p) {
        let pc = Math.round(p * 100);
        if (pc - last >= 25) { last = pc; toast('Splitting · ' + pc + '%'); }
      });
      if (state.videoId !== vid || extras.length) return;
      let ctx = audioCtx();
      let song = await loadMod('song');
      let base = shortName(state.title) || 'Your sound';
      let parts = [['hits', 'drums', res.hits], ['tones', 'melody', res.tones]];
      for (let j = 0; j < parts.length; j++) {
        let data = parts[j][2];
        let pk = 0;
        for (let i = 0; i < data.length; i++) { let a = Math.abs(data[i]); if (a > pk) pk = a; }
        if (pk > 0.01) { let g = 0.89 / pk; for (let i = 0; i < data.length; i++) data[i] *= g; }
        let buf = ctx.createBuffer(1, data.length, res.sr);
        buf.getChannelData(0).set(data);
        let title = (j ? 'Tones' : 'Hits') + ' · ' + base;
        let blob = new Blob([song.encodeWav(buf, { title: title, bits: 16 })], { type: 'audio/wav' });
        let analysis = await auAnalyze(buf);
        if (state.videoId !== vid || extras.length !== j) return;
        await addExtra(buf, analysis, { id: newLocalId(), title: title, origin: 'file', blob: blob, mime: 'audio/wav' }, parts[j][1]);
      }
      toast('Tones on the top row · hits on the bottom row', 'ok', 5000);
    } catch (err) {
      toast("Couldn't split that sound", 'error');
    } finally { splitBusy = false; workspace.setState({ splitting: false }); renderTimeline(); }
  }

  // Bass & keys: detect the key of your sound, render the starter's chords and
  // bass in it, and put them on the Q and A rows as an extra sound.
  let inKeyBusy = false;
  async function addKeysInKey() {
    if (inKeyBusy || !au.buffer) return;
    if (extras.length >= EXTRA_MAX) { toast('You can add up to 2 extra sounds — remove one first', 'warn'); return; }
    inKeyBusy = true;
    toast('Listening for the key…');
    try {
      let mods = await Promise.all([loadMod('export'), loadMod('groove'), loadMod('starter'), loadMod('song')]);
      let key = await soundKey();
      if (!key) { toast("Couldn't hear a clear key in this sound — adding them in C", 'warn'); }
      let shift = mods[2].shiftFor(key || 'C');
      let kit = await mods[2].renderStarter(mods[1], shift);
      let keys = [];
      kit.roles.forEach(function (r, i) { if (r === 'chords' || r === 'bass') keys.push(i); });
      let title = 'Bass & keys · ' + (key || 'C');
      let wav = mods[3].encodeWav(kit.buffer, { title: title, bits: 16 });
      let blob = new Blob([wav], { type: 'audio/wav' });
      let ex = {
        id: newLocalId(), title: title, buffer: kit.buffer, analysis: await auAnalyze(kit.buffer),
        origin: 'kit', blob: blob, mime: 'audio/wav', color: EXTRA_COLORS[extras.length],
        times: kit.times.slice(), kitTimes: kit.times.slice(), used: [], kit: true, inKey: true, names: kit.names
      };
      extras.push(ex);
      let k = extras.length;
      keys.forEach(function (p) { state.padSrc[p] = k; padReady[p] = true; });
      compactExtras();
      ex.caps = extraKitCaps(ex, extras.indexOf(ex) + 1);
      auStore(ex.id, { blob: blob, mime: 'audio/wav', title: title, origin: 'kit' });
      afterExtrasChange();
      toast(key ? 'Your sound is in ' + key + ' · chords on Q–P, bass on A–L' : 'Chords on Q–P, bass on A–L', 'ok', 5000);
    } catch (err) {
      toast("Couldn't make the bass and keys", 'error');
    } finally { inKeyBusy = false; }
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
    lastPitch = {};
    clearTimeout(au.loaderTimer);
    stopReplay(true);
    stopAll(true);
    if (rec.status !== 'idle') { rec.status = 'idle'; clearTimeout(rec.timer); clearInterval(rec.clock); }
    stopClusterWarmup();
    stopWarmCycle();
    useKind('au');
    restoreGeneration++;
    restoringSounds = false;
    journal.id = '';
    if (meta.bpm >= 40 && meta.bpm <= 240) analysis.bpm = meta.bpm;   // a print knows its tempo
    takeHistory = [];
    laneAuto = true;
    laneSel = 1;
    if (!meta.layout) studioView('sound');
    extras.length = 0;
    state.padSrc.fill(0);
    tlSrc = 0;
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
    restoreMix(L?.mx);
    if (Number.isInteger(L?.selected)) state.selected = L.selected;
    kfReset();
    if (L && L.kf) state.keyFx = L.kf.slice();
    setShape(L && L.fx ? L.fx : { c: 0, e: '', s: 0 }, true);
    if (L && L.times) {
      state.times = L.times.map(function (t) { return round(clamp(t, 0, Math.max(0, buffer.duration - 0.05)), 3); });
      state.origTimes = (L.origTimes || L.times).slice();
      state.take = L.take || null;
    } else {
      state.take = null;
      auAssign('mix', 0.06);
    }
    au.caps = au.kit ? auKitCaps() : null;
    let savedTempo = (state.take && ((state.take.drums && state.take.drums.bpm) || state.take.bpm)) || L?.tempo;
    let tempo = savedTempo || (analysis.bpm >= 70 && analysis.bpm <= 180 ? analysis.bpm : 0);
    if (tempo && !clockOn() && !lk.conn) { metro.bpm = clamp(Math.round(tempo), 40, 220); renderMetro(); }
    updateMixer();
    setStarterMode(isCrateId(meta.id));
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
    // A broken share link that fell back to your own sound (or the starter kit) says so too.
    if (shareInvalid) { shareInvalid = false; toast("That shared link was broken — here's a fresh start", 'warn'); }
    saveNow();
    if (isLocalAu(meta.id) && meta.blob) auStore(meta.id, { blob: meta.blob, mime: meta.mime || '', title: state.title, origin: au.origin, bpm: meta.bpm >= 40 && meta.bpm <= 240 ? meta.bpm : 0 });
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
    if (isCrateId(id)) { loadStarter(id); return; }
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
      auOpen(bytes, { id: id, title: title || rec2.title, origin: rec2.origin || 'rec', blob: rec2.blob, mime: rec2.mime, layout: L, bpm: rec2.bpm || 0 });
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
      for (const v of versions) {
        keep[v.data.id] = true;
        for (const x of v.data.xs || []) keep[x.id] = true;
      }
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

  /* ---------- Microphone capture ---------- */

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

  function setMicUi(mode) {
    dom.barRecord.setAttribute('aria-pressed', String(mode !== 'idle'));
    document.body.classList.toggle('is-mic-rec', mode === 'rec' || mode === 'locked' || mode === 'starting');
    if (dom.barRecord) dom.barRecord.querySelector('span').textContent = mode === 'idle' ? 'Mic' : 'Stop mic';
    if (mode === 'starting') studioView('sound');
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
    setMicUi('starting');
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
      try { m.rec = new MediaRecorder(stream); } catch (err2) { m.rec = null; }
    }
    // No recorder at all: let go of the mic, or it stays on with nothing listening.
    if (!m.rec) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      au.mic = null;
      setAudioSession('playback');
      setMicUi('idle');
      toast("This browser can't record — open a file instead", 'warn');
      return;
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
    if (dom.barRecord) dom.barRecord.querySelector('span').textContent = 'Stop ' + formatTime(secs, 0);
    if (m.analyser) {
      let buf = new Float32Array(m.analyser.fftSize);
      m.analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) { let a = buf[i] < 0 ? -buf[i] : buf[i]; if (a > peak) peak = a; }
      m.level = m.level * 0.6 + Math.min(1, peak * 1.6) * 0.4;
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
    if (au.mic) {
      if (au.mic.state === 'starting') { au.mic.cancelled = true; micStop(false); return; }
      micStop(true);
    } else micStart(true);
  }

  function bindMic() {
    if (dom.takeLayer) dom.takeLayer.addEventListener('click', toggleLayer);
    if (dom.takeUndo) dom.takeUndo.addEventListener('click', undoLayer);
    if (dom.fileInput) {
      dom.fileInput.addEventListener('cancel', function () { askToAdd = false; });
      dom.fileInput.addEventListener('change', onFilePicked);
    }
    // Phones: wake the audio clock on the first touch so the first key is instant.
    document.addEventListener('pointerdown', function () {
      if (activeKind === 'au' || au.ctx) audioCtx();
    }, { capture: true, passive: true });
    window.addEventListener('resize', function () {
      if (activeKind === 'au' && au.analysis) { clearTimeout(au.resizeTimer); au.resizeTimer = setTimeout(renderWaveImage, 120); }
    });
  }

  /* ---------- sharing a sound ---------- */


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

  /* ---------- looper: build a samppl in lanes (sound mode) ----------
     Tap Layer: the samppl loops on the audio clock (seamless, rounded to whole
     beats) and what you play is added to a lane, where you played it. Tap Done:
     the pass ends and the loop plays on, so you can keep the moment as a
     section (Enter), switch a lane's pattern, mute a lane, or tap Layer again.
     Like a loop pedal or Koala's overdub, but every hit stays editable. */
  const loop = { on: false, overdub: false, startCtx: 0, len: 0, scheduled: -1, timer: null, raf: 0, layer: 1, added: 0, flash: [],
    song: null, songAt: -1, endTimer: 0 };
  // Record on the next empty track unless the player picked one.
  let laneSel = 1;
  let laneAuto = true;

  function loopLenMs(take) {
    if (take.loopMs) return take.loopMs;
    let beat = 60000 / (metro.bpm || 100);
    let ms = Math.max(beat, take.ms);
    let beats = Math.max(1, Math.ceil(ms / beat - 0.12));
    if (beats > 4 && beats % 4 !== 0 && (4 - beats % 4) <= 1) beats += 4 - beats % 4;   // nearly a bar: make it one
    return Math.round(beats * beat);
  }

  function loopCycleAt(ctxTime) { return Math.floor((ctxTime - loop.startCtx) / loop.len); }

  // opts.song: play the song once through instead of looping what's live.
  function startLoop(overdub, opts) {
    let ctx = audioCtx();
    if (!ctx || !au.buffer || !state.take || !state.take.events.length) return;
    if (rec.status !== 'idle') finishRecording();
    if (metro.on) stopMetro();
    stopAll(true);
    let t = state.take;
    if (t.bpm && !t.drums && !lk.conn) { metro.bpm = t.bpm; renderMetro(); }
    t.loopMs = loopLenMs(t);
    loop.on = true;
    loop.overdub = false;
    loop.song = opts && opts.song ? songPlan(t) : null;
    loop.songAt = -1;
    loop.len = t.loopMs / 1000;
    loop.startCtx = ctx.currentTime + 0.06;
    groove.plan = drumPlanAt;
    drumsForReplay(t, loop.startCtx);
    loop.scheduled = -1;
    replay.on = true;
    if (overdub) beginPass();
    clearInterval(loop.timer);
    loop.timer = setInterval(loopTick, 40);
    loopTick();
    cancelAnimationFrame(loop.raf);
    loop.raf = requestAnimationFrame(loopFrame);
    renderRec();
    renderLayersSoon();
  }

  // A pass: what you play now goes into one lane (and the pattern it plays).
  function beginPass() {
    let t = state.take;
    pushHistory();                         // one undo step per pass
    drawing = false;
    loop.overdub = true;
    replay.on = false;
    loop.layer = laneTarget(t);
    loop.added = 0;
    laneSel = loop.layer;
    // You hear the lane you're playing into.
    if (takeMuted(t).indexOf(loop.layer) !== -1) t.muted = takeMuted(t).filter(function (l) { return l !== loop.layer; });
    renderRec();
    renderLayersSoon();
  }

  // The pass ends; the loop plays on.
  function finishPass(quiet) {
    if (!loop.on || !loop.overdub) return;
    // Keys still sounding finish their hits first.
    au.voices.slice().forEach(function (v) { if (v.loopEv) loopCommit(v); });
    loop.overdub = false;
    replay.on = true;
    let t = state.take;
    if (!t) return;
    t.loop = true;
    t.ms = t.loopMs;
    let l = loop.layer;
    if (loop.added) {
      t.layers = Math.max(layerCount(t), l);
      saveLayeredBeat();
      let p = lanePick(t, l);
      if (!quiet) toast('Track ' + l + (p ? ' · pattern ' + PATTERN_NAMES[p] : '') + ' added · ' + keepHint(), 'ok', 4000);
    } else {
      takeHistory.pop();                   // nothing changed: no undo step
      if (!quiet) toast('Nothing new played — the loop is unchanged');
    }
    loop.added = 0;
    saveSoon();
    renderRec();
    renderLayersSoon();
  }

  function keepHint() { return 'Save sections in Arrange'; }

  function laneHits(t, l) {
    let p = lanePick(t, l);
    let n = 0;
    t.events.forEach(function (e) { if (layerOf(e) === l && patOf(e) === p) n++; });
    return n;
  }
  function laneTarget(t) {
    if (!laneAuto) return clamp(laneSel, 1, LANE_MAX);
    for (let l = 1; l <= LANE_MAX; l++) if (!laneHits(t, l)) return l;
    return LANE_MAX;
  }

  function loopTick() {
    if (!loop.on || !au.ctx) return;
    let upcoming = loopCycleAt(au.ctx.currentTime + 0.2);
    while (loop.scheduled < upcoming) { loop.scheduled++; scheduleLoopCycle(loop.scheduled); }
    // The song ends after its last loop.
    if (loop.song && !loop.endTimer && loop.scheduled >= loop.song.total) {
      let end = loop.startCtx + loop.song.total * loop.len;
      loop.endTimer = setTimeout(function () {
        loop.endTimer = 0;
        if (!loop.on || !loop.song) return;
        stopReplay();
        toast("That's the song · Trackouts packs it for your music app", 'ok', 5000);
      }, Math.max(0, (end - au.ctx.currentTime) * 1000) + 150);
    }
  }

  function scheduleLoopEvent(e, cycle) {
    let at = loop.startCtx + cycle * loop.len + e.t / 1000;
    if (at < au.ctx.currentTime - 0.003) return;
    let dur = Math.max(30, Math.min(e.d || 120, state.take.loopMs + 60));
    audioPress(e.i, { source: 'loop', lane: layerOf(e), velocity:hitVelocity(e), dur: dur, atCtx: at });
    let delay = Math.max(0, (at - au.ctx.currentTime) * 1000);
    loop.flash.push(setTimeout(function () {
      if (!loop.on) return;
      setDown(e.i, true);
      loop.flash.push(setTimeout(function () { if (!downKeys[e.i]) setDown(e.i, false); }, Math.max(90, Math.min(dur, 400))));
    }, delay));
    if (loop.flash.length > 400) loop.flash.splice(0, 200);
  }

  // Each loop plays what's live, or the song's section for that loop. Changes
  // you make while it plays land on the next loop (it's scheduled just ahead).
  function scheduleLoopCycle(cycle) {
    let t = state.take;
    let combo = comboAtCycle(t, loop.song, cycle);
    if (!combo) return;
    if (loop.songRec && !loop.song) songRecNote(t, combo, cycle);
    comboEvents(t, combo).forEach(function (e) {
      if (e.t < t.loopMs) scheduleLoopEvent(e, cycle);
    });
    if (loop.song) {
      let k = entryAt(loop.song, cycle);
      let at = loop.startCtx + cycle * loop.len;
      loop.flash.push(setTimeout(function () {
        if (loop.on && loop.song && loop.songAt !== k) { loop.songAt = k; if (infoView === 'layers') renderLayerList(); }
      }, Math.max(0, (at - au.ctx.currentTime) * 1000)));
    }
  }

  function loopFrame() {
    if (!loop.on || !au.ctx) return;
    let p = ((au.ctx.currentTime - loop.startCtx) / loop.len) % 1;
    if (p < 0) p = 0;
    if (dom.takeBar) dom.takeBar.style.setProperty('--loop-p', p.toFixed(4));
    loop.raf = requestAnimationFrame(loopFrame);
  }

  // A key played during a pass: remember where in the loop it was heard.
  function loopCapture(v, when) {
    let pos = ((when - loop.startCtx) % loop.len + loop.len) % loop.len;
    // Snap to beat: the new hit repeats on the loop's own 1/16 (or 1/8) grid.
    if (metro.snap) {
      let sub = (60 / (metro.bpm || 100)) * (4 / metro.snap);
      pos += (swungGridAt(0, pos, sub, metro.snap) - pos) * metro.snapStr / 100;
      if (pos >= loop.len - 0.001 || pos < 0) pos = 0;
    }
    v.loopEv = { i: v.pad, t: Math.round(pos * 1000), d: null };
    if (loop.layer > 1) v.loopEv.l = loop.layer;
    let p = lanePick(state.take, loop.layer);
    if (p) v.loopEv.p = p;
  }

  // Its sound ended: add it to the loop (and to loops already scheduled).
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
    if (loop.song) return;
    let heardCycle = loopCycleAt(v.startAt);
    for (let c = heardCycle + 1; c <= loop.scheduled; c++) scheduleLoopEvent(ev, c);
  }

  function stopLoop() {
    if (!loop.on) return;
    if (loop.songRec) finishSongRec();
    if (loop.overdub) finishPass();
    loop.on = false;
    loop.song = null;
    loop.songAt = -1;
    groove.plan = null;
    clearTimeout(loop.endTimer);
    loop.endTimer = 0;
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
    if (dom.takeBar) dom.takeBar.style.removeProperty('--loop-p');
    for (let i = 0; i < 36; i++) if (!downKeys[i]) setDown(i, false);
    replay.on = false;
    renderLayersSoon();
  }

  function undoLayer() { undoTakeEdit(); }

  // Layer: start a pass (looping first if needed); Done: end it, the loop plays on.
  function toggleLayer() {
    if (activeKind !== 'au' || !state.take) return;
    if (loop.on && loop.overdub) { finishPass(); return; }
    if (laneAuto && dom.takeLayer.disabled) { toast('Select a track to record on it'); return; }
    if (loop.on && !loop.song) { beginPass(); }
    else startLoop(true);
    showTracks();
    if (loop.on && loop.overdub) toast('Track ' + loop.layer + ' · play on top, tap Done when it sounds good');
  }

  /* ---------- lanes, patterns, sections, song ----------
     A looped samppl is built in lanes: up to five coloured lanes of key hits
     (e.l, 1 when missing) plus the drum loop, the orange lane. Each lane holds
     up to four patterns A–D (e.p, 0 when missing) and plays one at a time
     (take.pick). A muted lane stays in the take but is skipped wherever the
     samppl plays or leaves the page. A section (take.sections) is a snapshot
     of which pattern each lane plays, what's muted and the drums; the song
     (take.song) is an ordered list of sections, each repeated n loops, so
     fixing pattern B fixes every section that uses it. One model, no modes. */
  const LANE_MAX = 5;
  const LANE_COLORS = ['var(--pop-pink)', 'var(--pop-cyan)', 'var(--pop-yellow)', 'var(--pop-green)', 'var(--pop-peach)'];
  const LANE_NAMES = ['pink', 'cyan', 'yellow', 'green', 'peach'];
  const PATTERN_NAMES = ['A', 'B', 'C', 'D'];
  const DRUM_IDS = ['boombap', 'lofi', 'trap', 'house'];
  const DRUM_NAMES = { boombap: 'Boom-Bap', lofi: 'Lo-Fi', trap: 'Trap', house: 'House' };
  const DRUM_CODES = { boombap: 'b', lofi: 'l', trap: 't', house: 'h' };
  const DRUM_BY_CODE = { b: 'boombap', l: 'lofi', t: 'trap', h: 'house' };
  const SECTION_MAX = 8;
  const SONG_MAX = 24;
  const SONG_NS = [1, 2, 4, 8, 16];
  function layerColor(l) { return mix[l]?.color || LANE_COLORS[(Math.max(1, l) - 1) % LANE_COLORS.length]; }
  function layerOf(e) { return e.l || 1; }
  function patOf(e) { return e.p || 0; }
  function takeMuted(take) { return (take && take.muted) || []; }
  function lanePick(take, l) { return (take && take.pick && take.pick[l - 1]) || 0; }

  // What plays: which pattern each lane plays, which lanes are muted, which drums ('' = none).
  function liveCombo(take) {
    let pk = [];
    for (let l = 1; l <= LANE_MAX; l++) pk.push(lanePick(take, l));
    return { pk: pk, mu: takeMuted(take).slice(), d: take && take.drums && !take.dm ? take.drums.p : '' };
  }
  function sectionCombo(sec) { return { pk: sec.pk.slice(), mu: sec.mu.slice(), d: sec.d || '' }; }
  function sameCombo(a, b) {
    return a.pk.join() === b.pk.join() && a.d === b.d &&
      a.mu.slice().sort().join() === b.mu.slice().sort().join();
  }
  function comboEvents(take, combo) {
    if (!take) return [];
    return take.events.filter(function (e) {
      let l = layerOf(e);
      return combo.mu.indexOf(l) === -1 && patOf(e) === (combo.pk[l - 1] || 0);
    });
  }
  function heardEvents(take) {
    if (!take) return [];
    let simple = !takeMuted(take).length && !(take.pick && take.pick.some(Boolean)) && !take.events.some(function (e) { return e.p; });
    return simple ? take.events : comboEvents(take, liveCombo(take));
  }
  function heardTake(take) {
    if (!take || heardEvents(take) === take.events) return take;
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
  // How many bars one loop is.
  function loopBars(take) { return take && take.loopMs ? take.loopMs / (240000 / takeBpm()) : 1; }

  // The song as loops: entries, the loop each starts on, and how many loops in all.
  function songPlan(t) {
    let entries = (t && t.song || []).filter(function (en) { return t.sections && t.sections[en.s]; });
    if (!entries.length) return null;
    let starts = [];
    let c = 0;
    entries.forEach(function (en) { starts.push(c); c += en.n; });
    return { entries: entries, starts: starts, total: c };
  }
  function entryAt(plan, cycle) {
    if (!plan || cycle < 0 || cycle >= plan.total) return -1;
    for (let k = plan.entries.length - 1; k >= 0; k--) if (cycle >= plan.starts[k]) return k;
    return -1;
  }
  function comboAtCycle(t, plan, cycle) {
    if (!plan) return liveCombo(t);
    let k = entryAt(plan, cycle);
    return k === -1 ? null : sectionCombo(t.sections[plan.entries[k].s]);
  }
  // Which drums play at `offset` seconds into the loop/song ('' = none). A song
  // entry marked x drops its drums for the last bar, so the next part hits harder.
  function drumPidAt(t, plan, offset, len) {
    let cycle = Math.max(0, Math.floor((offset + 0.0005) / len));
    let combo = comboAtCycle(t, plan, cycle);
    if (!combo || !combo.d) return '';
    if (plan) {
      let k = entryAt(plan, cycle);
      let en = plan.entries[k];
      if (en && en.x) {
        let end = (plan.starts[k] + en.n) * len;
        let bar = 240 / ((t.drums && t.drums.bpm) || metro.bpm || 100);
        if (offset >= end - Math.min(bar, len) - 0.0005) return '';
      }
    }
    return combo.d;
  }
  // The drum clock asks this every 1/16 while a loop plays.
  function drumPlanAt(time) {
    let t = state.take;
    if (!loop.on || !t || !loop.len) return groove.pattern;
    if (!loop.song && !t.drums) return groove.pattern;      // drums you started yourself keep going
    return drumPidAt(t, loop.song, time - loop.startCtx, loop.len);
  }

  function selectLane(l, quiet) {
    laneSel = clamp(l, 1, LANE_MAX);
    laneAuto = false;
    if (infoView !== 'layers' && hasTakeHits()) showTracks(); else renderLayerList();
    if (!quiet) toast('Track ' + laneSel + ' · Record into it');
  }

  // Switch a track to pattern p (from the next loop while it plays).
  function setLanePattern(l, p) {
    let t = state.take;
    if (!t || !t.loop) return;
    let from = lanePick(t, l);
    if (from === p) return;
    if (!t.pick) t.pick = [0, 0, 0, 0, 0];
    t.pick[l - 1] = p;
    laneSel = l;
    laneAuto = false;
    saveSoon();
    renderLayers();
    let had = t.events.some(function (e) { return layerOf(e) === l && patOf(e) === from; });
    let when = loop.on ? ' from the next loop' : '';
    if (!laneHits(t, l) && had) {
      toast('Track ' + l + ' · pattern ' + PATTERN_NAMES[p] + when + ' · empty, Record into it', '', 5000,
        { label: 'Copy ' + PATTERN_NAMES[from], fn: function () { copyPattern(l, from, p); } });
    } else {
      toast('Track ' + l + ' plays pattern ' + PATTERN_NAMES[p] + when);
    }
  }

  function copyPattern(l, from, to) {
    let t = state.take;
    if (!t) return;
    let src = t.events.filter(function (e) { return layerOf(e) === l && patOf(e) === from; });
    let keep = t.events.filter(function (e) { return !(layerOf(e) === l && patOf(e) === to); });
    if (keep.length + src.length > CONFIG.REC_MAX_EVENTS) { toast('That would be too many hits — clear a pattern first', 'warn'); return; }
    pushHistory();
    t.events = keep.concat(src.map(function (e) {
      let c = { i: e.i, t: e.t, d: e.d };
      if (l > 1) c.l = l;
      if (to) c.p = to;
      return c;
    }));
    afterTakeEdit(true);
    toast('Copied ' + PATTERN_NAMES[from] + ' to ' + PATTERN_NAMES[to] + ' · change it, then keep a section', 'ok');
  }

  // The drum loop as a lane: add it, change its groove, mute it.
  function addDrumLane(pattern) {
    let t = state.take;
    if (!t) return;
    t.drums = { p: pattern || (DRUM_IDS.indexOf(groove.pattern) !== -1 ? groove.pattern : 'lofi'), bpm: metro.bpm, ph: 0 };
    if (metro.swing !== 50) t.drums.sw = metro.swing;
    t.dm = false;
    if (loop.on && au.ctx) {
      // In on the next loop, on the loop's grid.
      let at = loop.startCtx + (loopCycleAt(au.ctx.currentTime) + 1) * loop.len;
      groove.on = false;
      clearInterval(metro.timer);
      metro.timer = null;
      startDrums({ at: at, step: 0, pattern: t.drums.p }).then(function (ok) { if (ok) groove.byReplay = true; });
    }
    saveLayeredBeat();
    saveSoon();
    renderLayers();
    toast('Drums in' + (loop.on ? ' from the next loop' : '') + ' · ' + DRUM_NAMES[t.drums.p]);
  }
  function cycleDrumPattern() {
    let t = state.take;
    if (!t) return;
    if (!t.drums) { addDrumLane(); return; }
    let p = DRUM_IDS[(DRUM_IDS.indexOf(t.drums.p) + 1) % DRUM_IDS.length];
    t.drums.p = p;
    t.dm = false;
    groove.pattern = p;
    renderDrums();
    saveLayeredBeat();
    saveSoon();
    renderLayerList();
    toast('Drums · ' + DRUM_NAMES[p] + (loop.on ? ' from the next step' : ''));
  }
  function toggleDrumLane() {
    let t = state.take;
    if (!t) return;
    if (!t.drums) { addDrumLane(); return; }
    t.dm = !t.dm;
    saveLayeredBeat();
    saveSoon();
    renderLayerList();
    toast(t.dm ? 'Drums out' : 'Drums back in');
  }

  /* Sections: keep what's playing as a numbered section, then build the song from them. */
  function keepSection() {
    let t = state.take;
    if (activeKind !== 'au' || !t) return;
    if (!t.loop) { toast('Tap Layer to loop it first — sections are made from the loop'); return; }
    let c = liveCombo(t);
    if (!comboEvents(t, c).length && !c.d) { toast('Nothing is playing to keep — unmute a lane'); return; }
    t.sections = t.sections || [];
    let same = -1;
    t.sections.forEach(function (s, k) { if (same === -1 && sameCombo(s, c)) same = k; });
    if (same !== -1) { t.cur = same; renderLayerList(); toast('That\'s section ' + (same + 1) + ' already · change a track to make another'); return; }
    if (t.sections.length >= SECTION_MAX) { toast('Eight sections is the most — delete one to keep another', 'warn'); return; }
    pushHistory();
    t.sections.push(c);
    t.cur = t.sections.length - 1;
    saveLayeredBeat();
    saveSoon();
    if (infoView !== 'layers') showTracks(); else renderLayerList();
    let n = t.sections.length;
    toast(n === 1 ? 'Kept section 1 · mute a lane or switch a pattern, then keep section 2'
      : n === 2 ? 'Kept section 2 · Make it a song is ready' : 'Kept section ' + n, 'ok', 4000);
  }

  // Play a section: its patterns, mutes and drums become what's live.
  function loadSection(k) {
    let t = state.take;
    if (!t || !t.sections || !t.sections[k]) return;
    let s = t.sections[k];
    t.pick = s.pk.slice();
    t.muted = s.mu.slice();
    if (s.d && t.drums) { t.drums.p = s.d; t.dm = false; if (groove.on) { groove.pattern = s.d; renderDrums(); } }
    else if (t.drums) t.dm = true;
    t.cur = k;
    saveSoon();
    if (!loop.on || loop.song) startLoop(false);
    renderLayers();
    toast('Section ' + (k + 1) + (loop.on ? ' from the next loop' : ''));
  }
  function stepSection(d) {
    let t = state.take;
    if (!t || !t.sections || !t.sections.length) { toast('No sections yet · ' + keepHint()); return; }
    let n = t.sections.length;
    let k = typeof t.cur === 'number' ? t.cur : -1;
    loadSection(((k + d) % n + n) % n);
  }
  function deleteSection(k) {
    let t = state.take;
    if (!t || !t.sections || !t.sections[k]) return;
    if (loop.song) stopReplay(true);
    pushHistory();
    t.sections.splice(k, 1);
    if (t.song) {
      t.song = t.song.filter(function (en) { return en.s !== k; }).map(function (en) {
        return en.s > k ? Object.assign({}, en, { s: en.s - 1 }) : en;
      });
      if (!t.song.length) delete t.song;
    }
    if (!t.sections.length) delete t.sections;
    if (typeof t.cur === 'number') t.cur = t.cur === k ? undefined : (t.cur > k ? t.cur - 1 : t.cur);
    saveLayeredBeat();
    saveSoon();
    renderLayerList();
    toast('Deleted section ' + (k + 1), '', 5000, { label: 'Undo', fn: undoTakeEdit });
  }

  // Make it a song: lay the sections out as a song (lazy module @samppl/audio-engine/src/song.js).
  async function makeItASong() {
    let t = state.take;
    if (!t || !t.sections || t.sections.length < 2) { toast('Keep two sections first — say a verse and a hook'); return; }
    let mod;
    try { mod = await loadMod('song'); } catch (err) { toast("Couldn't load the song tools — check your connection", 'error'); return; }
    let secs = t.sections.map(function (s) {
      let lanes = {};
      let ev = comboEvents(t, s);
      ev.forEach(function (e) { lanes[layerOf(e)] = true; });
      return { hits: ev.length, lanes: Object.keys(lanes).length, drums: !!s.d };
    });
    let res = mod.planSong(secs, loopBars(t));
    pushHistory();
    let introIdx = res.intro;
    if (introIdx === -1) {
      // No light section: the verse without its drums opens and closes the song.
      let c = sectionCombo(t.sections[res.verse]);
      c.d = '';
      let same = -1;
      t.sections.forEach(function (s, k) { if (same === -1 && sameCombo(s, c)) same = k; });
      if (same !== -1) introIdx = same;
      else if (t.sections.length < SECTION_MAX) { t.sections.push(c); introIdx = t.sections.length - 1; }
      else introIdx = res.verse;
    }
    t.song = res.song.map(function (en) {
      let o = { s: en.s === 'intro' ? introIdx : en.s, n: en.n };
      if (en.x) o.x = 1;
      return o;
    }).slice(0, SONG_MAX);
    saveLayeredBeat();
    saveSoon();
    if (infoView !== 'layers') showTracks(); else renderLayerList();
    toast('Your song: intro, hook, verse, hook, verse, hook, outro · ' + songLength(t) + ' · playing it', 'ok', 5000);
    playSong();
  }
  function songLength(t) {
    let plan = songPlan(t);
    if (!plan) return '0:00';
    let s = Math.round(plan.total * t.loopMs / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function playSong() {
    let t = state.take;
    if (!t || !songPlan(t)) return;
    if (loop.on && loop.song) { stopReplay(); renderRec(); return; }
    startLoop(false, { song: true });
  }
  /* Record song: let the loop play and switch sections live (tap them, or ; and ');
     each loop that plays is written down, and Stop turns the list into the song. */
  function songRecNote(t, combo, cycle) {
    let k = -1;
    (t.sections || []).forEach(function (s, j) { if (k === -1 && sameCombo(s, combo)) k = j; });
    if (k === -1) k = { combo: combo };
    loop.songRec.push(k);
    let at = loop.startCtx + cycle * loop.len;
    loop.flash.push(setTimeout(function () { if (loop.songRec) renderLayersSoon(); }, Math.max(0, (at - au.ctx.currentTime) * 1000)));
  }
  function toggleSongRec() {
    let t = state.take;
    if (loop.songRec) { finishSongRec(); stopReplay(true); return; }
    if (!t || !t.loop || !t.sections || !t.sections.length) { toast('Keep a section or two first, then record the song by switching between them'); return; }
    if (loop.on && (loop.song || loop.overdub)) stopReplay(true);
    if (!loop.on) startLoop(false);
    if (!loop.on) return;
    loop.songRec = [];
    // The song starts with the next loop; loops already scheduled ahead play the take as it is now.
    loop.songRecFrom = Math.max(0, loopCycleAt(au.ctx.currentTime) + 1);
    for (let c = loop.songRecFrom; c <= loop.scheduled; c++) songRecNote(t, liveCombo(t), c);
    toast('Recording the song · switch sections as it loops, then Stop', 'ok', 5000);
    renderLayersSoon();
  }
  function finishSongRec() {
    let t = state.take;
    let log = loop.songRec || [];
    loop.songRec = null;
    // Only loops that started playing count.
    let played = Math.max(0, Math.min(log.length, loopCycleAt(au.ctx.currentTime) - (loop.songRecFrom || 0) + 1));
    log = log.slice(0, Math.max(1, played));
    if (!t || !log.length) { renderLayersSoon(); return; }
    pushHistory();
    // A loop that matched no section becomes one, while there is room.
    log = log.map(function (k) {
      if (typeof k === 'number') return k;
      let j = -1;
      (t.sections || []).forEach(function (s, x) { if (j === -1 && sameCombo(s, k.combo)) j = x; });
      if (j === -1 && t.sections.length < SECTION_MAX) { t.sections.push(sectionCombo(k.combo)); j = t.sections.length - 1; }
      return j;
    }).filter(function (k) { return k >= 0; });
    let song = [];
    log.forEach(function (k) {
      let last = song[song.length - 1];
      if (last && last.s === k && last.n < 16) last.n++;
      else song.push({ s: k, n: 1 });
    });
    song = song.slice(0, SONG_MAX);
    if (!song.length) { takeHistory.pop(); renderLayersSoon(); return; }
    t.song = song;
    saveLayeredBeat();
    saveSoon();
    let loops = song.reduce(function (a, en) { return a + en.n; }, 0);
    toast('Song recorded · ' + loops + (loops === 1 ? ' loop' : ' loops') + ' in ' + song.length + (song.length === 1 ? ' part' : ' parts'), 'ok', 4000, { label: 'Play it', fn: playSong });
    renderLayersSoon();
  }
  function songAdd() {
    let t = state.take;
    if (!t || !t.sections || !t.sections.length) return;
    if (t.song && t.song.length >= SONG_MAX) { toast('That song is as long as it gets', 'warn'); return; }
    let k = typeof t.cur === 'number' && t.sections[t.cur] ? t.cur : t.sections.length - 1;
    pushHistory();
    t.song = (t.song || []).concat([{ s: k, n: Math.max(1, Math.round(4 / Math.max(0.25, loopBars(t)))) }]);
    saveLayeredBeat();
    saveSoon();
    renderLayerList();
  }
  function songCycleN(j) {
    let t = state.take;
    if (!t || !t.song || !t.song[j]) return;
    if (loop.song) stopReplay(true);
    let n = t.song[j].n;
    let k = SONG_NS.indexOf(n);
    t.song[j].n = SONG_NS[(k + 1) % SONG_NS.length];
    saveLayeredBeat();
    saveSoon();
    renderLayerList();
  }
  function songRemove(j) {
    let t = state.take;
    if (!t || !t.song || !t.song[j]) return;
    if (loop.song) stopReplay(true);
    pushHistory();
    t.song.splice(j, 1);
    if (!t.song.length) delete t.song;
    saveLayeredBeat();
    saveSoon();
    renderLayerList();
  }
  function songMove(j, d) {
    let t = state.take;
    if (!t || !t.song || !t.song[j] || !t.song[j + d]) return;
    if (loop.song) stopReplay(true);
    let a = t.song[j];
    t.song[j] = t.song[j + d];
    t.song[j + d] = a;
    saveLayeredBeat();
    saveSoon();
    renderLayerList();
  }

  // Keys for lanes while a samppl of your own sound is on the keys:
  //   /       Layer / Done          [ ]   previous / next lane
  //   , .     lane's pattern        ; '   previous / next section
  //   \       mute the lane         Enter (while it loops) keep a section
  function laneKey(event) {
    let t = state.take;
    if (activeKind !== 'au' || !t || rec.status !== 'idle') return false;
    let c = event.code;
    if (['Slash', 'BracketLeft', 'BracketRight', 'Comma', 'Period', 'Semicolon', 'Quote', 'Backslash'].indexOf(c) === -1) return false;
    event.preventDefault();
    if (event.repeat) return true;
    if (c === 'Slash') { toggleLayer(); return true; }
    if (!t.loop) { toast('Tap Layer (or /) to loop it first'); return true; }
    if (c === 'BracketLeft' || c === 'BracketRight') selectLane(laneSel + (c === 'BracketLeft' ? -1 : 1));
    else if (c === 'Comma' || c === 'Period') setLanePattern(laneSel, (lanePick(t, laneSel) + (c === 'Comma' ? 3 : 1)) % 4);
    else if (c === 'Semicolon' || c === 'Quote') stepSection(c === 'Semicolon' ? -1 : 1);
    else if (c === 'Backslash') {
      toggleMuteLayer(laneSel);
      toast('Track ' + laneSel + (takeMuted(t).indexOf(laneSel) !== -1 ? ' muted' : ' back in') + (loop.on ? ' from the next loop' : ''));
    }
    return true;
  }

  /* ---------- the build as plain strings (local saves, saved samppls, share links) ----------
     lp loop ms · pe pattern per hit · pk pattern per lane · lm muted lanes ·
     dm drums muted · sc sections ("01-00l": pattern per lane or - for muted,
     then the drums: b/l/t/h or 0) · sg song ("1:4,2:8!": section:loops, ! drops
     the drums on the last bar). */
  const SC_RE = /^[0-3-]{5}[0blth](\.[0-3-]{5}[0blth]){0,7}$/;
  const SG_RE = /^[1-8]:\d{1,2}!?(,[1-8]:\d{1,2}!?){0,23}$/;
  function isStructured(t) {
    return !!(t && t.loop && t.loopMs && ((t.sections && t.sections.length) || (t.song && t.song.length) ||
      (t.pick && t.pick.some(Boolean)) || t.dm || t.events.some(function (e) { return e.p; })));
  }
  function sectionCode(s) {
    let out = '';
    for (let k = 0; k < LANE_MAX; k++) out += s.mu.indexOf(k + 1) !== -1 ? '-' : String(s.pk[k] || 0);
    return out + (s.d ? DRUM_CODES[s.d] || '0' : '0');
  }
  function parseSection(code) {
    let pk = [], mu = [];
    for (let k = 0; k < LANE_MAX; k++) {
      let ch = code.charAt(k);
      if (ch === '-') { mu.push(k + 1); pk.push(0); } else pk.push(Number(ch));
    }
    return { pk: pk, mu: mu, d: DRUM_BY_CODE[code.charAt(5)] || '' };
  }
  function takeStructure(t) {
    let o = {};
    if (!t || !t.loop || !t.loopMs) return o;
    o.lp = Math.round(t.loopMs);
    o.bpm = Math.round(t.drums && t.drums.bpm || t.bpm || metro.bpm);
    if (t.events.some(function (e) { return e.p; })) o.pe = t.events.map(function (e) { return String(patOf(e)); }).join('');
    if (t.pick && t.pick.some(Boolean)) o.pk = [0, 1, 2, 3, 4].map(function (k) { return t.pick[k] || 0; }).join('');
    let m = takeMuted(t).filter(function (l) { return l >= 1 && l <= 9; });
    if (m.length) o.lm = m.join('');
    if (t.dm) o.dm = 1;
    if (t.sections && t.sections.length) o.sc = t.sections.map(sectionCode).join('.');
    if (t.song && t.song.length) o.sg = t.song.map(function (en) { return (en.s + 1) + ':' + en.n + (en.x ? '!' : ''); }).join(',');
    return o;
  }
  // Read it back onto a take whose hits (and lanes) are already decoded. Anything malformed is skipped.
  function applyStructure(t, raw) {
    if (!t || !raw || typeof raw !== 'object') return;
    let lp = Number(raw.lp);
    if (lp >= 250 && lp <= CONFIG.REC_MAX_MS) { t.loop = true; t.loopMs = Math.round(lp); t.ms = t.loopMs; }
    if (Number.isInteger(raw.bpm) && raw.bpm >= 40 && raw.bpm <= 220) t.bpm = raw.bpm;
    if (typeof raw.pe === 'string' && raw.pe.length === t.events.length && /^[0-3]+$/.test(raw.pe)) {
      t.events.forEach(function (e, k) { let p = Number(raw.pe.charAt(k)); if (p) e.p = p; else delete e.p; });
    }
    if (typeof raw.pk === 'string' && /^[0-3]{5}$/.test(raw.pk)) t.pick = raw.pk.split('').map(Number);
    if (typeof raw.lm === 'string' && /^[1-9]{1,9}$/.test(raw.lm)) {
      t.muted = raw.lm.split('').map(Number).filter(function (l, k, a) { return a.indexOf(l) === k; });
    }
    if (raw.dm === 1) t.dm = true;
    if (typeof raw.sc === 'string' && SC_RE.test(raw.sc)) t.sections = raw.sc.split('.').slice(0, SECTION_MAX).map(parseSection);
    if (t.sections && typeof raw.sg === 'string' && SG_RE.test(raw.sg)) {
      let song = raw.sg.split(',').map(function (part) {
        let m = /^(\d):(\d{1,2})(!?)$/.exec(part);
        let en = { s: Number(m[1]) - 1, n: clamp(Number(m[2]), 1, 16) };
        if (m[3]) en.x = 1;
        return en;
      }).filter(function (en) { return en.s < t.sections.length; }).slice(0, SONG_MAX);
      if (song.length) t.song = song;
    }
    t.layers = layerCount(t);
  }
  function laneString(events) { return events.map(function (e) { return Math.min(35, layerOf(e)).toString(36); }).join(''); }
  // What a saved samppl keeps of the build (its hits are stored unrepeated).
  function beatStruct(t) {
    if (!t || !t.loop || !t.loopMs) return null;
    let st = takeStructure(t);
    if (layerCount(t) > 1) st.le = laneString(t.events);
    if (t.drums && t.drums.p) st.dr = { p: t.drums.p, bpm: t.drums.bpm, ph: t.drums.ph || 0, sw: t.drums.sw };
    return st;
  }
  function applyBeatStruct(t, st) {
    if (!t || !st || typeof st !== 'object') return;
    if (typeof st.le === 'string' && st.le.length === t.events.length && /^[1-9a-z]+$/.test(st.le)) {
      t.events.forEach(function (e, k) { let l = parseInt(st.le.charAt(k), 36); if (l > 1) e.l = l; });
    }
    let d = st.dr;
    if (d && DRUM_IDS.indexOf(d.p) !== -1 && Number(d.bpm) >= 40 && Number(d.bpm) <= 240) {
      t.drums = { p: d.p, bpm: Number(d.bpm), ph: clamp(Number(d.ph) || 0, 0, 15.999) };
      if (SWING_STEPS.indexOf(d.sw) > 0) t.drums.sw = d.sw;
    }
    applyStructure(t, st);
  }

  /* ---------- rendering a build (Print, Trackouts, the song's MIDI) ---------- */

  // Everything a key needs to sound as it does here: which sound, where, Tape, Reverse, Trim, ring.
  function keyVoiceSpec(i) {
    let ex = extraOf(i);
    let buffer = ex ? ex.buffer : au.buffer;
    if (!buffer) return null;
    let dur = buffer.duration;
    let offset = clamp((ex ? ex.times[i] : state.times[i]) || 0, 0, Math.max(0, dur - 0.02));
    let fx = kfx(i);
    let s = { buffer: buffer, offset: offset, rate: fx && fx.st ? Math.pow(2, fx.st / 12) : 1, rev: false, chop: 0,
      playBuf: buffer, playOff: offset, trim: fx && fx.len ? fx.len : 0, ring: !!(fx && fx.ring), cap: 0 };
    if (fx && fx.rev) {
      // Backwards: play the chop from its end to its start.
      s.rev = true;
      s.chop = Math.max(0.03, Math.min(kfChopLen(i), dur - offset));
      s.playBuf = reversedOf(buffer);
      s.playOff = Math.max(0, dur - (offset + s.chop));
      s.trim = s.chop;
    }
    let caps = ex ? ex.caps : au.caps;
    if (caps && caps[i] && !(starterMode && !ex && fx?.len)) s.cap = caps[i];
    if (fx && fx.sx) {
      // Stretched: the chop, made longer or shorter at the same pitch, ready in the cache
      // (made the moment it's set or loaded; until then the key plays as it was).
      let st = stretchFor(i, s);
      if (st) { s.playBuf = st; s.playOff = 0; s.trim = st.duration; s.cap = 0; s.sx = fx.sx; }
    }
    return s;
  }

  // A key's chop as it plays before Stretch: which buffer, from where, how long.
  function stretchSrc(i, s) {
    let len = Math.min(chopLenOf(i), s.playBuf.duration - s.playOff, 9.9);
    return len >= 0.05 ? { buf: s.playBuf, off: s.playOff, len: len } : null;
  }
  // How long a key sounds before Stretch: Reverse plays its chop; else it stops at its trim
  // or where its note ends (a starter note, a recording), whichever comes first; else at the next key.
  // A key you've given its own end (or stretched) owns its length: it plays to that end
  // whatever the Sound setting, and letting go doesn't cut it. Others follow Sound
  // (Hold, ¼s…2s), and the map shows them reaching the next key.
  function chopLenOf(i) {
    let f = kfx(i);
    let own = kfOwnKey(i);
    let cap = 0;
    if (own) {
      let ex = extraOf(i);
      let caps = ex ? ex.caps : au.caps;
      cap = starterMode && !ex && f?.len ? 0 : (caps && caps[i]) || 0;
      if (f && f.rev) return kfChopLen(i);
    }
    let len = (f && f.len) || (keyOwnsLen(i) ? 0 : state.length) || cap || kfChopLen(i);
    return cap ? Math.min(len, cap) : len;
  }
  function keyOwnsLen(i) {
    let f = kfx(i);
    return !!(f && (f.len || (f.sx && kfOwnKey(i))));
  }
  // Stretched chops, kept per sound while it lives: "offset|len|stretch" -> AudioBuffer.
  const stretchCache = new WeakMap();
  const stretchJobs = {};
  function stretchKeyOf(src, sx) { return round(src.off, 3) + '|' + round(src.len, 3) + '|' + sx; }
  function stretchFor(i, s) {
    let f = kfx(i);
    let src = stretchSrc(i, s);
    if (!f || !f.sx || !src) return null;
    let m = stretchCache.get(src.buf);
    let hit = m && m.get(stretchKeyOf(src, f.sx));
    if (!hit) makeStretch(i);
    return hit || null;
  }
  // Renders key i's stretch into the cache (no-op if it's there). Resolves when ready.
  function makeStretch(i) {
    let f = kfx(i);
    if (!f || !f.sx) return Promise.resolve(false);
    let sx = f.sx;
    let save = state.keyFx[i];
    state.keyFx[i] = Object.assign({}, f, { sx: 0 });
    let s = keyVoiceSpec(i);
    state.keyFx[i] = save;
    let src = s && stretchSrc(i, s);
    if (!src) return Promise.resolve(false);
    let m = stretchCache.get(src.buf);
    if (!m) { m = new Map(); stretchCache.set(src.buf, m); }
    let k = stretchKeyOf(src, sx);
    if (m.has(k)) return Promise.resolve(true);
    let jk = i + ':' + k;
    if (stretchJobs[jk]) return stretchJobs[jk];
    stretchJobs[jk] = loadMod('fx').then(function (fxm) {
      let b = src.buf, sr = b.sampleRate;
      let a = Math.floor(src.off * sr), n = Math.floor(src.len * sr);
      let ch = Math.min(2, b.numberOfChannels);
      let outs = [];
      for (let c = 0; c < ch; c++) {
        let d = b.getChannelData(c).subarray(a, a + n);
        outs.push(fxm.stretchMono(d, sr, Math.min(sx, 9.95 / src.len)));
      }
      let len = outs[0].length;
      let fo = Math.min(len, Math.round(0.015 * sr));
      let out = new AudioBuffer({ numberOfChannels: ch, length: len, sampleRate: sr });
      outs.forEach(function (o, c) {
        for (let j = 0; j < fo; j++) o[len - 1 - j] *= j / fo;
        out.getChannelData(c).set(o.subarray(0, len));
      });
      if (m.size > 48) m.delete(m.keys().next().value);
      m.set(k, out);
      return true;
    }).catch(function () { return false; }).finally(function () { delete stretchJobs[jk]; });
    return stretchJobs[jk];
  }
  // After a sound or its key settings load: get every stretched key ready.
  function warmStretches() {
    if (!state.keyFx) return;
    for (let i = 0; i < 36; i++) { let f = kfx(i); if (f && f.sx && kfOwnKey(i)) makeStretch(i); }
  }

  // The loop (repeated to at least minSec) or the whole song, from 0 s: every hit and drum step.
  function compileArrangement(t, useSong, minSec) {
    let len = t.loopMs / 1000;
    let plan = useSong ? songPlan(t) : null;
    let cycles = plan ? plan.total : Math.max(1, Math.ceil((minSec || 0) / len - 1e-6));
    let bpm = (t.drums && t.drums.bpm) || metro.bpm || 100;
    let sixteenth = 60 / bpm / 4;
    let hits = [];
    for (let c = 0; c < cycles; c++) {
      let combo = comboAtCycle(t, plan, c);
      if (!combo) break;
      comboEvents(t, combo).forEach(function (e) {
        if (e.t >= t.loopMs) return;
        let d = Math.max(CONFIG.MIN_SOUND_MS, Math.max(30, Math.min(e.d || 120, t.loopMs + 60)));
        hits.push({ i: e.i, l: layerOf(e), velocity:hitVelocity(e), at: c * len + e.t / 1000, d: d / 1000 });
      });
    }
    hits.sort(function (a, b) { return a.at - b.at; });
    let total = cycles * len;
    let drums = [];
    if (t.drums && DRUM_IDS.indexOf(t.drums.p) !== -1) {
      let ph = t.drums.ph || 0;
      let first = Math.ceil(ph - 1e-6);
      let at0 = (first - ph) * sixteenth;
      for (let n = 0; ; n++) {
        let at = at0 + n * sixteenth;
        if (at >= total - 1e-6) break;
        let pid = drumPidAt(t, plan, at, len);
        if (pid) drums.push({ at: at, step: (first + n) % 16, pid: pid });
      }
    }
    let sw = t.drums && SWING_STEPS.indexOf(t.drums.sw) > 0 ? 2 * t.drums.sw / 100 - 1 : undefined;
    return { total: total, cycles: cycles, hits: hits, drums: drums, bpm: bpm, sixteenth: sixteenth, swing: sw, song: !!plan };
  }

  function renderOpts(arr, grooveMod) {
    let spec = {};
    arr.hits.forEach(function (h) { if (!spec[h.i]) spec[h.i] = keyVoiceSpec(h.i); });
    return { hits: arr.hits, drums: grooveMod ? arr.drums : [], spec: spec, groove: grooveMod, drumVol: groove.vol,
      sixteenth: arr.sixteenth, swing: arr.swing, sr: 44100,
      createMixer, mix: cleanMix(mix), bpm: arr.bpm || metro.bpm,
      fx: shape.mod && !shape.mod.isFlat(state.fx) ? state.fx : null, fxBuild: shape.mod ? shape.mod.buildChain : null };
  }

  // Print: the loop as it plays now becomes a new sound, chopped onto the keys.
  // This samppl stays in My samppls. The song never leaves; sounds you own do.
  async function printLoop() {
    let t = state.take;
    if (activeKind !== 'au' || !t || !t.loop) { toast('Print works on a looped samppl of your own sound — tap Layer first'); return; }
    let arr = compileArrangement(t, false, 2);
    if (!arr.hits.length && !arr.drums.length) { toast('Nothing is playing to print — unmute a lane'); return; }
    stopReplay(true);
    toast('Printing…', '', 20000);
    let mods;
    try { mods = await Promise.all([loadMod('song'), arr.drums.length ? loadMod('groove') : null]); }
    catch (err) { toast("Couldn't load the print tools — check your connection", 'error'); return; }
    let buf;
    try {
      buf = await mods[0].renderTimeline(Object.assign(renderOpts(arr, mods[1]), { len: arr.total, limit: true }));
    } catch (err) { toast("Couldn't print — try again", 'error'); return; }
    let title = 'Print · ' + (songOnly(state.title) || state.title || 'samppl');
    let bytes = mods[0].encodeWav(buf, { title: title, bpm: arr.bpm });
    // Keep this build in My samppls before the keys change.
    saveLayeredBeat();
    let blob = new Blob([bytes], { type: 'audio/wav' });
    let ok = await auOpen(bytes.buffer.slice(0), { id: newLocalId(), title: title.slice(0, 120), origin: 'file', blob: blob, mime: 'audio/wav', bpm: Math.round(arr.bpm) });
    if (ok) toast('Printed to a new sound · the build you printed is in My samppls', 'ok', 5000, { label: 'Open', fn: function () { openBeats('beats'); } });
  }

  // Trackouts: one WAV per lane plus the drums and the mix, all the same length
  // from bar 1, the lanes as MIDI, and a note of what's what. One zip.
  async function exportTrackouts() {
    let t = state.take;
    if (activeKind !== 'au' || !t || !t.loop) { toast('Trackouts work on a looped samppl of your own sound — tap Layer first'); return; }
    let useSong = !!songPlan(t);
    let arr = compileArrangement(t, useSong, 16);
    if (arr.total > 360) { toast('Trackouts go up to 6 minutes — shorten the song', 'warn'); return; }
    if (!arr.hits.length && !arr.drums.length) { toast('Nothing to export — unmute a lane'); return; }
    stopReplay(true);
    let mods;
    try { mods = await Promise.all([loadMod('song'), loadMod('midi'), arr.drums.length ? loadMod('groove') : null]); }
    catch (err) { toast("Couldn't load the export tools — check your connection", 'error'); return; }
    let song = mods[0];
    let base = fileTitle().replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'samppl';
    let tempo = Math.round(arr.bpm) + ' bpm';
    let lanes = [];
    arr.hits.forEach(function (h) { if (lanes.indexOf(h.l) === -1) lanes.push(h.l); });
    lanes.sort(function (a, b) { return a - b; });
    let jobs = [{ name: '00 Mix', only: null, limit: true }];
    lanes.forEach(function (l, k) { jobs.push({ name: String(k + 1).padStart(2, '0') + ' Lane ' + l + ' ' + (LANE_NAMES[(l - 1) % LANE_NAMES.length]), only: l }); });
    if (arr.drums.length) jobs.push({ name: String(lanes.length + 1).padStart(2, '0') + ' Drums ' + DRUM_NAMES[t.drums.p], only: 'drums' });
    let opts = renderOpts(arr, mods[2]);
    let len = arr.total + 2;              // room for the last sounds to ring out
    let files = [];
    try {
      for (let k = 0; k < jobs.length; k++) {
        toast('Rendering ' + (k + 1) + ' of ' + jobs.length + ' · ' + jobs[k].name.slice(3), '', 60000);
        let buf = await song.renderTimeline(Object.assign({}, opts, { len: len, limit: !!jobs[k].limit, only: jobs[k].only }));
        files.push({ name: jobs[k].name + ' - ' + base + ' ' + tempo + '.wav', data: song.encodeWav(buf, { title: jobs[k].name.slice(3) + ' - ' + base, bpm: arr.bpm }) });
      }
    } catch (err) { toast("Couldn't render the trackouts — try again", 'error'); return; }
    let midiTake = { events: arr.hits.map(function (h) { let e = { i: h.i, t: Math.round(h.at * 1000), d: Math.round(h.d * 1000) }; if (h.l > 1) e.l = h.l; return e; }), ms: Math.round(arr.total * 1000) };
    files.push({ name: base + ' - lanes ' + tempo + '.mid', data: mods[1].takeToMidi(midiTake, { bpm: arr.bpm }) });
    files.push({ name: 'README.txt', data: new TextEncoder().encode(trackoutNotes(t, arr, base, lanes, jobs)) });
    let zip = song.zipStore(files);
    downloadBlob(zip, 'samppl - ' + base + ' - trackouts.zip');
    toast('Trackouts saved · drop the WAVs in at bar 1, ' + tempo, 'ok', 6000);
  }

  function trackoutNotes(t, arr, base, lanes, jobs) {
    let lines = [];
    lines.push(base + ' · trackouts from samppl');
    lines.push('');
    lines.push('Tempo: ' + Math.round(arr.bpm * 10) / 10 + ' bpm' + (t.drums && t.drums.sw ? ' · swing ' + t.drums.sw + '%' : ''));
    lines.push('Length: ' + (arr.song ? 'the song, ' : 'the loop, ') + arr.cycles + ' loops of ' + Math.round(loopBars(t) * 100) / 100 + ' bars (' + (Math.round(arr.total * 10) / 10) + ' s), plus 2 s for the last sounds to ring out');
    lines.push('Every WAV starts at bar 1 and is the same length: drop them all in at the start.');
    lines.push('');
    lines.push('Files:');
    jobs.forEach(function (j) { lines.push('  ' + j.name + (j.only === null ? ' (everything, as heard in samppl)' : '')); });
    lines.push('  ' + base + ' - lanes ' + Math.round(arr.bpm) + ' bpm.mid (one track per lane; key 1 = C3, upward in keyboard order)');
    lines.push('');
    lines.push('Sounds:');
    lines.push('  Main: ' + (state.title || 'your sound') + (state.videoId === STARTER_ID ? ' (samppl starter kit, free to use)' : ' (your own sound)'));
    extras.forEach(function (x, k) { lines.push('  Extra ' + (k + 1) + ': ' + (x.title || 'your sound')); });
    if (t.drums && arr.drums.length) lines.push('  Drums: samppl ' + DRUM_NAMES[t.drums.p] + ' kit (synthesised, free to use)');
    if (arr.song) {
      lines.push('');
      lines.push('Song: ' + t.song.map(function (en) { return 'section ' + (en.s + 1) + ' ×' + en.n; }).join(' → '));
    }
    lines.push('');
    lines.push('Clear any samples you didn\'t make before you release music. Made on samppl.space');
    return lines.join('\r\n');
  }

  // Undo for edits made here (passes, roll moves, deletes, patterns, sections, the song).
  let takeHistory = [];
  function snapTake(t) {
    let s = Object.assign({}, t);
    s.events = t.events.map(function (e) { let c = { i: e.i, t: e.t, d: e.d }; if (e.l) c.l = e.l; if (e.p) c.p = e.p; return c; });
    s.muted = takeMuted(t).slice();
    if (t.pick) s.pick = t.pick.slice();
    if (t.drums) s.drums = Object.assign({}, t.drums);
    if (t.sections) s.sections = t.sections.map(sectionCombo);
    if (t.song) s.song = t.song.map(function (en) { return Object.assign({}, en); });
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
    if (loop.on && loop.overdub) {
      // Undo during a pass: a pass with nothing in it is just cancelled.
      let empty = !loop.added;
      finishPass(true);
      if (empty) { toast('Pass cancelled'); return; }
    }
    let s = takeHistory.pop();
    if (!s) { toast('Nothing to undo'); return; }
    if (loop.song) stopReplay(true);
    state.take = s;
    afterTakeEdit(true);
    if (state.take) showTracks();
    toast('Undone');
  }

  // Lanes keep their numbers (and colours): a lane left empty is just empty.
  function compactLayers(t) {
    t.layers = Math.max(1, layerCount(Object.assign({}, t, { layers: 1 })));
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

  // Clear what a lane plays now (its current pattern; the others stay).
  function deleteLayer(n) {
    let t = state.take;
    if (!t) return;
    if (loop.on && loop.overdub) finishPass(true);
    let p = lanePick(t, n);
    let others = t.events.some(function (e) { return layerOf(e) === n && patOf(e) !== p; });
    pushHistory();
    t.events = t.events.filter(function (e) { return !(layerOf(e) === n && patOf(e) === p); });
    if (!others) t.muted = takeMuted(t).filter(function (l) { return l !== n; });
    afterTakeEdit(true);
    if (state.take) toast('Cleared track ' + n + (others || p ? ' · pattern ' + PATTERN_NAMES[p] : ''), '', 5000, { label: 'Undo', fn: undoTakeEdit });
  }

  function toggleMuteLayer(n) {
    let t = state.take;
    if (!t) return;
    let m = takeMuted(t).slice();
    let k = m.indexOf(n);
    if (k === -1) m.push(n); else m.splice(k, 1);
    t.muted = m;
    if (!loop.overdub) saveLayeredBeat();
    saveSoon();
    renderLayers();
  }

  // Tracks stay visible alongside the sound and key editor.
  let displayedTake = null;
  let pianoMode = false;
  let drawing = false;
  let infoView = 'keys';
  let roll = null;
  let rollLoading = null;
  let layersRaf = 0;
  let playheadRaf = 0;

  function hasTakeHits() { return !!(state.take && state.take.events && state.take.events.length); }

  function syncTrackPanel() {
    let has = hasTakeHits() && rec.status === 'idle';
    let changed = has !== (infoView === 'layers');
    infoView = has ? 'layers' : 'keys';
    dom.layersPanel.hidden = !has;
    dom.trackTools.hidden = !has;
    dom.emptyTrack.hidden = has;
    dom.firstSteps.hidden = activeKind !== 'au' || rec.status !== 'idle' || !state.duration;
    dom.drawNote.hidden = activeKind !== 'au' || pianoMode || loop.overdub;
    dom.emptyTrack.querySelector('span').textContent = rec.status === 'armed' ? 'Play a pad to start recording.'
      : rec.status === 'rec' ? 'Recording your pads… Press Stop to finish.' : dom.firstSteps.hidden ? 'Press Record, then play the pads to make a beat.' : 'Play a pad, then tap a step below. Or press Record.';
    let looped = has && state.take.loop && activeKind === 'au';
    dom.makeLoop.hidden = !has || looped || activeKind !== 'au';
    dom.arrange.hidden = !looped;
    if (!looped) {
      document.body.classList.remove('arranging');
      dom.arrange.setAttribute('aria-expanded','false');
      dom.arrange.textContent = 'Arrange';
    }
    if (dom.stems) dom.stems.hidden = !looped;
    if (dom.tracksToggleLabel) {
      let n = has ? studioTracks().length : 0;
      dom.tracksToggleLabel.textContent = n ? 'Tracks · ' + n : 'Tracks';
    }
    if (!has) {
      displayedTake = null;
      drawing = false;
      dom.takeLayer.disabled = false;
      pianoMode = false;
      dom.viewNotes.setAttribute('aria-pressed', 'false');
      dom.arrange.setAttribute('aria-expanded', 'false');
      if (roll) roll.clearSelection();
    } else if (changed || displayedTake !== state.take) {
      displayedTake = state.take;
      renderLayersSoon();
    }
  }

  function showTracks() {
    syncTrackPanel();
    if (hasTakeHits()) {
      document.body.classList.add('tracks-open');
      if (dom.tracksToggle) dom.tracksToggle.setAttribute('aria-expanded', 'true');
      studioView('tracks');
      renderLayersSoon();
      requestAnimationFrame(fitBoard);
    }
  }

  function renderLayersSoon() {
    if (infoView !== 'layers' || layersRaf) return;
    layersRaf = requestAnimationFrame(function () { layersRaf = 0; renderLayers(); });
  }

  async function renderLayers() {
    syncTrackPanel();
    if (infoView !== 'layers') return;
    renderLayerList();
    if (!roll) {
      if (!rollLoading) {
        rollLoading = loadMod('layers').then(function (m) {
          roll = m.createRoll(dom.lyRoll, rollHost);
          roll.render();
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
    syncPlayhead();
  }

  function lyBtn(act, cls, text, attrs) {
    let b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.setAttribute('data-act', act);
    if (text) b.textContent = text;
    Object.keys(attrs || {}).forEach(function (k) { b.setAttribute(k, attrs[k]); });
    return b;
  }
  function lyRow(cls) { let r = document.createElement('div'); r.className = 'ly-row ' + cls; return r; }

  // These headers share a grid with the draggable notes in features/layers.js.
  function renderLayerList() {
    let t = state.take;
    let list = dom.lyList;
    list.textContent = '';
    if (!t) return;
    let muted = takeMuted(t);
    let live = loop.on && loop.overdub ? loop.layer : 0;
    let looped = !!t.loop && activeKind === 'au';
    const tracks = [];
    let shown = 0;
    let top = Math.max(layerCount(t), live, laneAuto ? 0 : laneSel);
    for (let l = 1; l <= top; l++) {
      let any = t.events.some(function (e) { return layerOf(e) === l; });
      if (!any && l !== live && (laneAuto || l !== laneSel)) continue;
      shown++;
      let p = lanePick(t, l);
      let hits = t.events.filter(function (e) { return layerOf(e) === l && patOf(e) === p; });
      let keys = [];
      hits.forEach(function (e) { let k = keyLabel(e.i); if (keys.indexOf(k) === -1) keys.push(k); });
      let isMuted = muted.indexOf(l) !== -1;
      const roles = starterMode && starterInfo && !hits.some(e => extraOf(e.i))
        ? new Set(hits.map(e => starterInfo.roles[starterSliceOf(state.times[e.i])])) : null;
      const role = roles?.size === 1 && [...roles][0];
      tracks.push({ id: l, color: layerColor(l), muted: isMuted, live: l === live,
        selected: looped && !laneAuto && l === laneSel && l !== live,
        name: mix[l]?.name || (role ? role.charAt(0).toUpperCase() + role.slice(1) : 'Track ' + l),
        count: hits.length, keys, pattern: looped && l <= LANE_MAX ? PATTERN_NAMES[p] : null,
        next: PATTERN_NAMES[(p + 1) % 4] });
    }
    const drums = looped ? { name: t.drums ? DRUM_NAMES[t.drums.p] : null, muted: !!t.dm } : null;
    publishTracks(pianoMode ? null : { tracks, drums, touch: IS_TOUCH });
    dom.takeLayer.disabled = !live && laneAuto && shown >= LANE_MAX && [1, 2, 3, 4, 5].every(function (l) { return laneHits(t, l); });
    dom.takeLayerLabel.textContent = live ? 'Done' : laneAuto ? '+ Track' : 'Record T' + laneSel;
    dom.takeLayer.setAttribute('data-tip', live ? 'Finish this track' : !laneAuto ? 'Record on track ' + laneSel : dom.takeLayer.disabled ? 'All tracks used. Select a track to overdub.' : 'Play the loop and record a new track');
    dom.lyRoll.classList.toggle('by-track', !pianoMode);
    dom.drawNote.setAttribute('aria-pressed', String(drawing));
    dom.lyRoll.classList.toggle('drawing', drawing);

    if (roll) roll.render();
    list.hidden = !looped || dom.arrange.getAttribute('aria-expanded') !== 'true';
    if (list.hidden) { renderLayerFoot(roll ? roll.selectionCount() : 0); return; }

    // Sections: keep what plays now, tap one to play it.
    let secs = t.sections || [];
    let plan = loop.song ? loop.song : null;
    let nowSec = plan && loop.songAt >= 0 ? plan.entries[loop.songAt].s : -1;
    let secRow = lyRow('ly-secs');
    secRow.appendChild(lyBtn('keep', 'ly-keep', 'Save section', { 'data-tip': 'Keep what plays now as a section' + (IS_TOUCH ? '' : ' · Enter while it loops') }));
    secs.forEach(function (s, k) {
      let wrap = document.createElement('span');
      wrap.className = 'ly-sec' + (t.cur === k ? ' is-cur' : '') + (nowSec === k ? ' is-now' : '');
      wrap.appendChild(lyBtn('sec', 'ly-sec-n', String(k + 1), { 'data-k': String(k), 'aria-label': 'Play section ' + (k + 1), 'data-tip': 'Play section ' + (k + 1) + (IS_TOUCH ? '' : ' · ; and \'') }));
      wrap.appendChild(lyBtn('secdel', 'ly-sec-x', '×', { 'data-k': String(k), 'aria-label': 'Delete section ' + (k + 1) }));
      secRow.appendChild(wrap);
    });
    if (secs.length >= 1) {
      let recOn = !!loop.songRec;
      secRow.appendChild(lyBtn('songrec', 'ly-songrec' + (recOn ? ' is-on' : ''), recOn ? 'Stop · ' + loop.songRec.length + (loop.songRec.length === 1 ? ' loop' : ' loops') : 'Record song', { 'aria-pressed': recOn ? 'true' : 'false', 'data-tip': recOn ? 'Stop and keep the song you played' : 'Loop it and switch sections live; samppl writes the song down' }));
    }
    if (secs.length >= 2) secRow.appendChild(lyBtn('make', 'ly-make', t.song ? 'Remake song' : 'Make it a song', { 'data-tip': 'Lay your sections out as intro, hook, verse…' }));
    let out = document.createElement('span');
    out.className = 'ly-out';
    out.appendChild(lyBtn('print', 'ly-tool', 'Resample loop', { 'data-tip': 'Turn the loop as it plays into a new sound to chop' }));

    secRow.appendChild(out);
    list.appendChild(secRow);

    // The song: sections in order, each played n loops.
    if (t.song && t.song.length) {
      let songRow = lyRow('ly-song');
      let playing = !!loop.song;
      let play = lyBtn('songplay', 'ly-songplay' + (playing ? ' is-on' : ''), '', { 'aria-label': playing ? 'Stop the song' : 'Play the song' });
      play.innerHTML = (playing
        ? '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/></svg>'
        : '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M7 4.7v14.6a1 1 0 0 0 1.5.86l12-7.3a1 1 0 0 0 0-1.72l-12-7.3A1 1 0 0 0 7 4.7z"/></svg>') +
        '<span>Song · ' + songLength(t) + '</span>';
      songRow.appendChild(play);
      t.song.forEach(function (en, j) {
        let wrap = document.createElement('span');
        wrap.className = 'ly-ent' + (playing && loop.songAt === j ? ' is-now' : '') + (en.x ? ' has-drop' : '');
        wrap.draggable = !playing;
        wrap.style.setProperty('--section',layerColor(en.s+1));
        wrap.addEventListener('dragstart', e => e.dataTransfer.setData('application/x-samppl-section',String(j)));
        wrap.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('application/x-samppl-section')) e.preventDefault(); });
        wrap.addEventListener('drop', e => {
          const value = e.dataTransfer.getData('application/x-samppl-section');
          if (!value || playing || Number(value) === j || !t.song[Number(value)]) return;
          e.preventDefault();
          t.song.splice(j,0,t.song.splice(Number(value),1)[0]);
          saveLayeredBeat(); saveSoon(); renderLayerList();
        });
        wrap.appendChild(lyBtn('songn', 'ly-ent-n', 'S' + (en.s + 1) + ' · ×' + en.n, { 'data-j': String(j), 'aria-label': 'Section ' + (en.s + 1) + ', ' + en.n + ' loops; tap for more', 'data-tip': 'Section ' + (en.s + 1) + ' · ' + en.n + (en.n === 1 ? ' loop' : ' loops') + ' · tap to change' + (en.x ? ' · drums drop on its last bar' : '') }));
        if (j > 0) wrap.appendChild(lyBtn('songl', 'ly-ent-x', '‹', { 'data-j': String(j), 'aria-label': 'Move earlier' }));
        if (j+1 < t.song.length) wrap.appendChild(lyBtn('songr', 'ly-ent-x', '›', { 'data-j': String(j), 'aria-label': 'Move later' }));
        wrap.appendChild(lyBtn('songrm', 'ly-ent-x', '×', { 'data-j': String(j), 'aria-label': 'Remove from the song' }));
        songRow.appendChild(wrap);
      });
      if (t.song.length < SONG_MAX) songRow.appendChild(lyBtn('songadd', 'ly-add', '+', { 'aria-label': 'Add the current section to the end', 'data-tip': 'Add section ' + ((typeof t.cur === 'number' ? t.cur : secs.length - 1) + 1) + ' at the end' }));
      list.appendChild(songRow);
    }
    renderLayerFoot(roll ? roll.selectionCount() : 0);
  }

  function renderLayerFoot(n) {
    if (!dom.lyHint) return;
    let coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (drawing && !n) {
      dom.lyHint.textContent = 'Tap a spot on a track to place ' + keyLabel(state.selected) + '.';
      dom.lyDelete.hidden = true;
      return;
    }
    dom.lyHint.textContent = n
      ? n + (n === 1 ? ' hit selected' : ' hits selected') + (coarse ? '' : ' · arrows move · Del removes')
      : '';
    dom.lyDelete.hidden = !n;
  }

  function drawHit(track, time) {
    let take = state.take;
    if (!drawing || !take || !track || loop.overdub || activeKind !== 'au') return;
    if (take.events.length >= CONFIG.REC_MAX_EVENTS) { toast('This beat is full', 'warn'); return; }
    let step = 240000 / takeBpm() / (metro.snap || 16);
    let span = takeSpan(take);
    let start = clamp(Math.round(time / step) * step, 0, span - Math.min(step, span));
    let hit = { i: state.selected, t: Math.round(start), d: Math.max(30, Math.round(Math.min(chopLenOf(state.selected) * 1000, step * 0.92))), l: track };
    if (lanePick(take, track)) hit.p = lanePick(take, track);
    if (take.events.length) pushHistory();
    take.events.push(hit);
    take.layers = Math.max(layerCount(take), track);
    afterTakeEdit(true);
    rollHost.preview(hit);
  }

  const rollHost = {
    draw: drawHit,
    take: function () { return state.take; },
    trackRows: function () {
      if (pianoMode) return null;
      return Array.from(dom.lyRoll.querySelectorAll('.track-header')).map(function (node) { return Number(node.dataset.l || 0); });
    },
    drums: function () {
      let d = state.take && state.take.drums;
      let pat = d && groove.eng && groove.eng.patterns.find(function (p) { return p.id === d.p; });
      return pat ? { hits: pat.hits, offset: d.ph || 0, muted: state.take.dm } : null;
    },
    sample: function (e) {
      let ex = extraOf(e.i);
      if (!ex && activeKind !== 'au') return null;
      return { buffer: ex ? ex.buffer : au.buffer, start: keyTime(e.i), rate: kfRate(e.i) };
    },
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
      selectPad(e.i);
      if (loop.on || replay.on || rec.status !== 'idle') return;
      press(e.i, { source: 'preview', dur: Math.min(Math.max(e.d || 300, 120), 1500) });
    },
    undo: undoTakeEdit,
    // A lane shows the pattern it plays.
    visible: function (e) { return patOf(e) === lanePick(state.take, layerOf(e)); }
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

  function studioView(view) {
    workspace.setState({ view });
    document.body.dataset.view = view;
    if (view === 'sound') drawTlWave();
    if (view === 'tracks') renderLayersSoon();
  }

  function showSearch(open) {
    if (!dom.omnibox) return;
    dom.omnibox.classList.toggle('visible', open);
    dom.barSong.setAttribute('aria-expanded', String(open));
    if (!open) closePanel();
  }

  function syncKnobs(i, own, f) {
    dom.editLabel.textContent = keyLabel(i);
    dom.drawNote.textContent = 'Draw ' + keyLabel(i);
    dom.firstSteps.setAttribute('aria-label', 'Place key ' + keyLabel(i) + ' in a one-bar loop');
    const editor = { ready: !!state.duration, edited: !!f, shape: null };
    if (own) {
      const ex = extraOf(i);
      const caps = ex ? ex.caps : au.caps;
      const remaining = (ex ? ex.buffer.duration : state.duration) - keyTime(i);
      const limit = Math.max(0.03, Math.min(9.99, starterMode && !ex && f?.len ? 9.99 : caps?.[i] || 9.99, remaining));
      const len = Math.min(limit, chopLenOf(i));
      editor.shape = { st: f?.st || 0, sx: Math.round((f?.sx || 1) * 100), len,
        limit: Number(limit.toFixed(2)), maxStretch: Math.max(100, Math.min(400, Math.floor(995 / Math.max(0.05, len)))) };
    }
    workspace.setState({ editor });
  }

  // Project history stores edits, not copies of the decoded audio. Keep buffer
  // references for removed sounds so undo never needs another network request.
  const journal = { id: '', past: [], next: [], current: null, busy: false, gesture: false };
  let restoringSounds = false, restoreGeneration = 0;
  const VERSION_KEY = 'samppl.versions.1';
  let versions = [], vibration = false, performanceMode = false;
  try {
    const list = JSON.parse(localStorage.getItem(VERSION_KEY) || '[]');
    if (Array.isArray(list)) versions = list.filter(v => v?.data?.id && v.time);
    vibration = localStorage.getItem('samppl.haptic') === '1';
  } catch { /* Storage is optional. */ }
  function snapshot() {
    const json = JSON.stringify({ times: state.times, origTimes: state.origTimes, padSrc: state.padSrc,
      keyFx: state.kfFor === state.videoId ? state.keyFx : null, fx: state.fx, take: state.take,
      layout: state.layout, length: state.length, bpm: metro.bpm, mix,
      sounds: extras.map(x => [x.id, x.times]) });
    return { json, selected: state.selected, sounds: extras.map(x => ({ ...x, times: x.times.slice() })) };
  }
  function remember() {
    if (SITE_MODE === 'landing' || !state.duration || !state.videoId || journal.busy || restoringSounds ||
        rec.status !== 'idle' || loop.overdub || journal.gesture) return;
    const next = snapshot();
    if (journal.id !== state.videoId) {
      journal.id = state.videoId;
      journal.past = [];
      journal.next = [];
    } else if (journal.current) {
      if (next.json === journal.current.json) return;
      journal.past.push(journal.current);
      if (journal.past.length > 40) journal.past.shift();
      journal.next = [];
    }
    journal.current = next;
    refreshDesk();
  }
  function navigateHistory(forward) {
    if (rec.status !== 'idle' || loop.overdub || !state.duration || restoringSounds) return;
    journal.gesture = false;
    remember();
    const item = (forward ? journal.next : journal.past).pop();
    if (!item) return;
    journal.busy = true;
    try {
      stopReplay(true);
      stopAll(true);
      (forward ? journal.past : journal.next).push(journal.current);
      const { mix: mx, bpm, sounds, fx, ...rest } = JSON.parse(item.json);
      Object.assign(state, rest);
      state.selected = item.selected;
      state.kfFor = state.videoId;
      extras.splice(0, extras.length, ...item.sounds.map(x => ({ ...x, times:x.times.slice() })));
      tlSrc = state.padSrc[state.selected] || 0;
      metro.bpm = bpm;
      restoreMix(mx);
      setShape(fx || {}, true);
      laneAuto = true;
      takeHistory = [];
      roll?.clearSelection();
      renderMetro();
      refreshProject();
      journal.current = snapshot();
    } finally { journal.busy = false; }
    refreshDesk();
  }
  function refreshProject() {
    computeAffinity();
    renderBoard();
    renderTimeline();
    renderSegs();
    renderRec();
    renderLayersSoon();
    if (activeKind !== 'au') { parkVoicesInitial(true); resetWarmState(); startClusterWarmup(); }
    if (state.take?.beatId) saveLayeredBeat();
    saveSoon();
    requestAnimationFrame(fitBoard);
  }
  function storeVersion(data, name) {
    const time = Date.now();
    const saved = { data, time, name: name || 'Auto save', auto: !name };
    // One recent recovery point per sound, alongside named copies.
    const next = [saved, ...versions.filter(v => name || !v.auto || v.data.id !== data.id)].slice(0, 12);
    try {
      localStorage.setItem(VERSION_KEY, JSON.stringify(next));
      versions = next;
      refreshDesk();
    } catch { if (name) toast('Storage is full. Export your work before closing.', 'warn'); }
  }
  async function restoreVersion(time) {
    const saved = versions.find(v => v.time === time);
    const L = normalizeLayout(saved?.data);
    if (!L) return;
    if (isLocalAu(L.videoId) && L.videoId !== STARTER_ID && !(await auFetchStored(L.videoId))?.blob) {
      toast('The audio for this version is no longer on this device.', 'warn');
      return;
    }
    saveNow();
    if (state.videoId === L.videoId && state.duration) storeVersion(projectData());
    workbench.getState().open(null);
    pendingLayout = L;
    autoPlayTake = false;
    explicitOpen = true;
    journal.id = '';
    if (isCrateId(L.videoId)) state.videoId = L.videoId;
    state.layout = L.layout;
    state.length = L.length;
    loadSong(L.videoId, L.title);
  }
  function studioTracks() {
    const t = state.take;
    const ids = [...new Set((t?.events || []).map(layerOf))].sort((a,b) => a-b);
    const labels = workspace.getState().timeline?.tracks;
    const rows = ids.map(id => ({ id:String(id), name: mix[id]?.name || labels?.find(l => l.id === id)?.name || 'Track ' + id,
      color: layerColor(id), mute: takeMuted(t).includes(id) }));
    if (t?.drums) rows.push({ id:'drums', name:'Drums', color:'var(--pop-orange)', mute:!!t.dm });
    return rows;
  }
  let lastPitch = {};
  function padPitch(buffer, i) {
    const at = keyTime(i), len = chopLenOf(i);
    if (lastPitch.buffer !== buffer || lastPitch.at !== at || lastPitch.len !== len) {
      const rate = buffer.sampleRate;
      const pcm = buffer.getChannelData(0).subarray(Math.floor((at+Math.min(.02,len*.1))*rate),Math.floor((at+len)*rate));
      lastPitch = {buffer, at, len, note:pitchClass(pcm,rate)};
    }
    return lastPitch.note;
  }
  function readDesk() {
    const ex = extraOf(state.selected);
    const src = ex || au;
    const own = kfOwnKey(state.selected) && state.duration;
    const keys = own ? activeList().filter(i => extraOf(i) === ex || (!extraOf(i) && !ex)) : [];
    const pads = keys.map(i => ({ i, label:keyLabel(i), color:padColor(i), at:keyTime(i),
      length:Math.min(9.99, chopLenOf(i), src.buffer.duration - keyTime(i)), pitch:kfx(i)?.st || 0 }));
    const t = state.take;
    const bpm = takeBpm();
    const detected = Math.round(src.analysis?.bpm || 0);
    return { source: state.videoId, ready: !!state.duration, local: activeKind === 'au', starter: starterMode && !ex,
      title: ex?.title || state.title, selected: state.selected, pads, duration: own ? src.buffer.duration : 0,
      peaks: src.analysis?.peaks, candidates: src.analysis?.cands || [], fx:state.fx || { c:0, e:'', s:0 },
      undo: !!journal.past.length, redo: !!journal.next.length, playing: loop.on || replay.on, recording: rec.status !== 'idle' || loop.overdub,
      hasBeat: hasTakeHits(), looped: !!t?.loop, song: !!(t && songPlan(t)), bpm, detected,
      scaleKey: xp.keyFor === state.videoId ? xp.key : '', groove: (detected || bpm) >= 125 ? 'house' : (detected || bpm) < 80 ? 'trap' : (detected || bpm) < 95 ? 'lofi' : 'boombap',
      beats: Math.max(1, Math.round((t?.loopMs || t?.ms || 0) * bpm / 60000)),
      pitch:own && workbench.getState().page === 'Chop' ? padPitch(src.buffer,state.selected) : -1,
      mix, solo, tracks: studioTracks(),
      needsConsent: au.origin === 'file' && !attested(state.videoId), performance:performanceMode, vibrate:vibration,
      folderSupported: folderSupported(), folderName: xp.dirName || '' };
  }
  function setPerformance(on) {
    performanceMode = on;
    document.body.classList.toggle('performing', on);
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (on && document.fullscreenEnabled) document.documentElement.requestFullscreen().catch(() => {});
    requestAnimationFrame(() => { fitBoard(); drawTlWave(); renderLayersSoon(); });
    refreshDesk();
  }

  function trackCommand(cmd, id, dest) {
    const t = state.take;
    if (!t || activeKind !== 'au' || loop.overdub) return;
    if (cmd === 'mute') {
      if (id === 'drums') toggleDrumLane(); else toggleMuteLayer(+id);
      refreshDesk();
      return;
    }
    if (cmd === 'solo') { solo = solo === id ? '' : id; updateMixer(); refreshDesk(); return; }
    const lane = +id;
    if (!lane) return;
    const hits = t.events.filter(e => layerOf(e) === lane);
    if (!hits.length) return;
    stopReplay(true);
    if (cmd === 'human') {
      mix[lane] = {...mix[lane],feel:true};
      for (const e of hits) {
        e.t = clamp(e.t + Math.round((Math.random() - .5) * 26), 0, Math.max(0, (t.loopMs || t.ms) - 30));
        e.d = Math.max(30, Math.round(e.d * (.94 + Math.random() * .12)));
      }
    } else if (cmd === 'vary') {
      const shift = Math.round(30000 / takeBpm());
      for (const e of hits) e.t = (e.t + shift) % (t.loopMs || t.ms);
      if (hits.length > 2) {
        const first = hits[0].i;
        hits.forEach((e,k) => e.i = k+1 < hits.length ? hits[k+1].i : first);
      }
    } else {
      const other = +dest;
      if (!other || other === lane) return;
      if (cmd === 'copy') {
        if (t.events.length + hits.length > CONFIG.REC_MAX_EVENTS || laneHits(t,other)) return;
        t.events.push(...hits.map(e => ({...e,l:other})));
        mix[other] = {...mix[lane],name:((mix[lane]?.name || 'Track ' + lane) + ' copy').slice(0,24), color:undefined};
      } else if (cmd === 'merge') {
        for (const e of hits) e.l = other;
        delete mix[lane];
      } else if (cmd === 'swap') {
        for (const e of t.events) {
          const l = layerOf(e);
          if (l === lane) e.l = other;
          else if (l === other) e.l = lane;
        }
        [mix[lane],mix[other]] = [mix[other],mix[lane]];
      }
      const swap = cmd === 'swap';
      const map = n => n === lane ? other : n === other ? lane : n;
      for (const part of [t,...(t.sections || [])]) {
        const mute = part === t ? 'muted' : 'mu';
        const pick = part === t ? 'pick' : 'pk';
        if (part[mute]) part[mute] = swap ? part[mute].map(map) : part[mute].filter(n => n !== (cmd === 'copy' ? other : lane));
        const p = part[pick];
        if (p) {
          while (p.length < Math.max(lane,other)) p.push(0);
          if (swap) [p[lane-1],p[other-1]] = [p[other-1],p[lane-1]];
          else if (cmd === 'copy') p[other-1] = p[lane-1];
          else p[lane-1] = 0;
        }
      }
      restoreMix(mix);
      laneAuto = true;
    }
    t.events.sort((a,b)=>a.t-b.t);
    afterTakeEdit(true);
    refreshDesk();
  }
  async function bounce({ target, rate, bits, from, to, fade }) {
    if (!exportable() || ![44100,48000].includes(rate) || ![16,24].includes(bits)) throw Error('Select a sound first.');
    const id = state.videoId;
    const [song, , drums, key] = await Promise.all([loadMod('song'), shapeLoad(), loadMod('groove'), soundKey()]);
    if (state.videoId !== id) throw Error('The sound has changed. Try again.');
    const t = state.take;
    const bpm = takeBpm();
    let arr, name, offset = 0, duration;
    if (target === 'Pad') {
      const i = state.selected;
      const spec = keyVoiceSpec(i);
      if (kfx(i)?.sx && !spec.sx) throw Error('Stretch is still processing. Try again in a moment.');
      duration = (spec.sx ? spec.trim : chopLenOf(i)) / spec.rate;
      arr = { hits:[{ i, l:1, at:0, d:duration }], drums:[], bpm };
      name = 'Pad ' + keyLabel(i);
    } else {
      if (!t?.events.length) throw Error('Record a beat first.');
      arr = compileArrangement(t.loop ? t : {...t,loopMs:t.ms}, target === 'Song', 0);
      if (!arr.hits.length && !arr.drums.length) throw Error('Unmute a track first.');
      if (arr.total > 360) throw Error('Shorten the song to six minutes or less.');
      name = target;
      duration = arr.total;
      if (target === 'Region') {
        offset = (from - 1) * 60 / bpm;
        duration = Math.min(arr.total, to * 60 / bpm) - offset;
        if (!(duration > 0)) throw Error('Choose a region inside the beat.');
        name = 'Beats ' + from + '-' + to;
      }
    }
    const opts = renderOpts(arr, drums);
    if (arr.hits.some(h => kfx(h.i)?.sx && !opts.spec[h.i]?.sx)) throw Error('Stretch is still processing. Please retry.');
    const result = await song.renderTimeline({ ...opts, sr:rate, len:offset+duration, limit:true });
    const frames = Math.min(result.length - Math.round(offset*rate), Math.round(duration*rate));
    const out = audioCtx().createBuffer(2, frames, rate);
    for (let c=0;c<2;c++) out.copyToChannel(result.getChannelData(c).subarray(Math.round(offset*rate),Math.round(offset*rate)+frames),c);
    if (fade) fadeEdges(out);
    const base = xp.mod.baseName(soundName(), bpm, key);
    const bytes = song.encodeWav(out, { title:name, key, bpm, bits, oneShot:target==='Pad',
      beats:Math.round(duration*bpm/60), loop:target==='Loop' || target==='Region' ? [0,frames] : undefined });
    downloadBlob(new Blob([bytes], { type:'audio/wav' }), base + ' - ' + name + '.wav');
  }

  function deskAction(action, arg) {
    const i = state.selected;
    const ex = extraOf(i);
    const src = ex || au;
    const times = ex ? ex.times : state.times;
    if (action === 'perform') return setPerformance(!performanceMode);
    if (action === 'vibrate') {
      vibration = !vibration;
      try { localStorage.setItem('samppl.haptic', vibration ? '1' : '0'); } catch { /* optional */ }
      if (vibration) navigator.vibrate?.(12);
      return refreshDesk();
    }
    if (action === 'undo' || action === 'redo') return navigateHistory(action === 'redo');
    if (action === 'versions') return restoreVersion(arg);
    if (action === 'copyVersion') {
      return storeVersion(projectData(), arg.trim().slice(0,40) || 'Copy');
    }
    if (action === 'play') {
      if (loop.on || replay.on) stopReplay();
      else if (state.take) playTake();
      else hearKey(i);
      return refreshDesk();
    }
    if (action === 'listen') { selectPad(arg); hearKey(arg); refreshDesk(); return; }
    if (action === 'analyze' && exportable()) { soundKey().then(refreshDesk).catch(() => {}); return; }
    if (action === 'attest') { attest(state.videoId); return refreshDesk(); }
    if (action === 'track') return trackCommand(arg.cmd,arg.id,arg.dest);
    if (action === 'mix') {
      mix = cleanMix({...mix,[arg.id]:{...mix[arg.id], ...arg.value}});
      updateMixer();
      if ('name' in arg.value || 'color' in arg.value) renderLayersSoon();
      saveSoon();
      refreshDesk();
      return;
    }
    if (action === 'commitMix') {
      solo = '';
      bypassShape = false;
      updateMixer();
      shapeApply();
      if (state.take?.beatId) saveLayeredBeat();
      saveSoon();
      return;
    }
    if (action === 'shape') {
      bypassShape = false;
      updateMixer();
      setShape(arg);
      refreshDesk();
      return;
    }
    if (action === 'bypass') {
      bypassShape = arg;
      updateMixer();
      shapeApply();
      return;
    }
    if (action === 'groove' && activeKind === 'au') {
      if (state.take?.loop) addDrumLane(arg);
      else { if (groove.on) stopDrums(); startDrums({pattern:arg}); }
      refreshDesk();
      return;
    }
    if (action === 'arrange') {
      workbench.getState().open(null);
      studioView('tracks');
      document.body.classList.add('arranging');
      if (dom.arrange.getAttribute('aria-expanded') !== 'true') dom.arrange.click();
      requestAnimationFrame(renderLayersSoon);
      return;
    }
    if (action === 'package') {
      if (arg === 'Folder') { pickFolder().then(refreshDesk); return; }
      workbench.getState().open(null);
      if (arg === 'Kit') exportKit();
      if (arg === 'Stems') exportTrackouts();
      if (arg === 'MIDI') exportMidi();
      return;
    }
    if (!kfOwnKey(i) || !src.buffer) return;
    if (action === 'fit') {
      const factor = arg * 240 / takeBpm() * kfRate(i) / chopLenOf(i);
      setStretch(i, factor);
      afterKeyShape(i);
      refreshDesk();
      return;
    }
    if (action === 'instrument') {
      const keys = activeList().filter(k => extraOf(k) === ex);
      const tones = intervals(arg.scale, keys.length, arg.shift);
      const start = keyTime(i), length = chopLenOf(i);
      const base = kfx(i);
      keys.forEach((k,n) => {
        times[k] = start;
        kfSet(k,{st:tones[n],len:length,sx:base?.sx || 0,rev:!!base?.rev,ring:true});
      });
      state.selected = keys[0];
    } else if (action === 'chop') {
      arg.forEach(({ index, start, end }) => {
        if (extraOf(index) !== ex) return;
        times[index] = round(clamp(start,0,src.buffer.duration-.03),3);
        kfSet(index,{len:end-start,sx:0,st:0,rev:false,ring:false});
      });
      state.selected = arg[0].index;
    } else if (action === 'audition') {
      const ctx = audioCtx();
      if (!ctx) return;
      if (src.preview) { try { src.preview.stop(); } catch { /* finished */ } }
      const node = ctx.createBufferSource(), volume = ctx.createGain();
      const length = Math.min(9.99, arg.end - arg.start);
      if (!(length > 0)) return;
      node.buffer = src.buffer;
      node.connect(volume).connect(mixer.channel('1'));
      volume.gain.setValueAtTime(0,ctx.currentTime);
      volume.gain.linearRampToValueAtTime(1,ctx.currentTime+.003);
      volume.gain.setValueAtTime(1,ctx.currentTime+Math.max(.004,length-.008));
      volume.gain.linearRampToValueAtTime(0,ctx.currentTime+length);
      node.start(0,arg.start,length);
      node.onended = () => { volume.disconnect(); if (src.preview === node) src.preview = null; };
      src.preview = node;
      return;
    } else if (action === 'endPreview') {
      if (src.preview) { try { src.preview.stop(); } catch { /* finished */ } }
      return;
    } else return;
    refreshProject();
    refreshDesk();
    hearKey(state.selected);
  }

  function bindStudio() {
    workbench.setState({ bridge:{read:readDesk, run:deskAction, bounce, peak:id => mixer?.peak(id) || 0} });
    document.addEventListener('pointerdown', e => {
      if (e.target.closest('input[type=range],.fx-xy,.tl-track')) journal.gesture = true;
    }, true);
    function finishGesture() {
      if (!journal.gesture) return;
      journal.gesture = false;
      queueMicrotask(remember);
    }
    document.addEventListener('pointerup', finishGesture, true);
    document.addEventListener('pointercancel', finishGesture, true);
    document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && performanceMode) setPerformance(false); });
    window.addEventListener('pagehide', saveNow);
    document.body.classList.add('studio');
    studioView('sound');
    workspace.setState({ selectView: studioView, startStep, actions: {
      listen: () => hearKey(state.selected),
      reset() {
        if (state.keyFx) state.keyFx[state.selected] = null;
        afterKeyShape(state.selected);
      },
      edit(field, value) {
        const i = state.selected;
        if (field === 'sx') setStretch(i, value);
        else {
          const f = kfSet(i, { [field]: value });
          if (field === 'len' && f?.sx) setStretch(i, f.sx);
          syncEditor();
        }
        renderPadFx();
        drawTlWave();
      },
      commit: () => afterKeyShape(state.selected),
      splitMode: () => activeKind !== 'au' || !au.buffer || starterMode ? 'import' : extras.length ? 'full' : 'ready',
      split() {
        if (activeKind !== 'au' || !au.buffer || starterMode) dom.fileInput.click();
        else splitUpload();
      }
    } });
    function startStep(step) {
        if (state.take || activeKind !== 'au' || !au.buffer || rec.status !== 'idle') return;
        let ms = Math.round(240000 / takeBpm());
        state.take = { events: [], loop: true, loopMs: ms, ms: ms, layers: 1 };
        if (groove.on) state.take.drums = { p: groove.pattern, bpm: metro.bpm, ph: 0 };
        takeHistory = [];
        laneAuto = true;
        drawing = true;
        drawHit(1, step * ms / 16);
    }
    dom.makeLoop.addEventListener('click', function () {
      if (!state.take || state.take.loop || activeKind !== 'au') return;
      stopReplay(true);
      pushHistory();
      state.take.loopMs = loopLenMs(state.take);
      state.take.loop = true;
      state.take.ms = state.take.loopMs;
      afterTakeEdit(true);
      playTake();
    });
    dom.drawNote.addEventListener('click', function () {
      drawing = !drawing;
      if (roll) roll.clearSelection();
      renderLayersSoon();
    });
    dom.viewNotes.addEventListener('click', function () {
      drawing = false;
      pianoMode = !pianoMode;
      dom.viewNotes.setAttribute('aria-pressed', String(pianoMode));
      dom.viewNotes.textContent = pianoMode ? 'Tracks' : 'Piano roll';
      renderLayers();
    });
    dom.arrange.addEventListener('click', function () {
      dom.arrange.setAttribute('aria-expanded', String(dom.arrange.getAttribute('aria-expanded') !== 'true'));
      document.body.classList.toggle('arranging', dom.arrange.getAttribute('aria-expanded') === 'true');
      dom.arrange.textContent = document.body.classList.contains('arranging') ? 'Done' : 'Arrange';
      requestAnimationFrame(fitBoard);
      renderLayerList();
      renderLayersSoon();
    });
    if (dom.tracksToggle) dom.tracksToggle.addEventListener('click', function () {
      let open = !document.body.classList.contains('tracks-open');
      document.body.classList.toggle('tracks-open', open);
      dom.tracksToggle.setAttribute('aria-expanded', String(open));
      if (open) renderLayersSoon();
      requestAnimationFrame(fitBoard);
    });
    if (dom.stems) dom.stems.addEventListener('click', exportTrackouts);
    document.addEventListener('pointerdown', function (e) {
      if (!e.target.closest('#omnibox, #barSong')) showSearch(false);
    });
    dom.omniInput.addEventListener('keydown', function (e) { if (e.key === 'Escape') showSearch(false); });
    document.addEventListener('dragover', function (e) {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
    });
    document.addEventListener('drop', function (e) {
      let file = e.dataTransfer && e.dataTransfer.files[0];
      if (!file || modalOpen || dom.splitDialog.open) return;
      e.preventDefault();
      onFilePicked({ target: { files: [file], value: '' } });
    });
  }

  /* ---------- Share menu: link · video · MIDI ---------- */
  function toggleShareMenu(open) {
    if (!dom.shareMenu) return;
    let on = open === undefined ? dom.shareMenu.hidden : open;
    dom.shareMenu.hidden = !on;
    dom.shareBtn.setAttribute('aria-expanded', String(on));
    if (on) {
      renderExportItems();
      let hits = hasTakeHits();
      if (dom.shareMidiItem) dom.shareMidiItem.hidden = !hits;
      if (dom.shareRemixItem) {
        dom.shareRemixItem.hidden = !hits;
        let ok = remixAllowed();
        dom.shareRemixItem.setAttribute('aria-checked', ok ? 'true' : 'false');
        dom.shareRemixSub.textContent = remixHint(ok);
      }
      let linkSub = dom.shareLinkItem.querySelector('small');
      if (linkSub) linkSub.textContent = hits ? 'They can hear your beat and play your keys' : 'They get your keys to play';
      let first = dom.shareMenu.querySelector('.share-item');
      if (first) first.focus({ preventScroll: true });
    }
  }

  function fileTitle() { return isCrateId(state.videoId) ? (state.title || 'samppl crate') : (songOnly(state.title) || state.title || 'beat'); }

  // Where a song key lives in the original: a link that opens the song at that moment.
  function sourceUrl(i) {
    let id = state.videoId, k = kindOf(id);
    let t = Math.max(0, Math.floor(state.times[i] || 0));
    if (k === 'yt' && id) return 'https://www.youtube.com/watch?v=' + encodeURIComponent(id) + (t ? '&t=' + t + 's' : '');
    if (k === 'sc') return 'https://soundcloud.com/' + id.slice(3) + (t ? '#t=' + Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0') : '');
    return '';
  }
  // A cue sheet of a song flip: the song, then which moment each played key is.
  function cueSheet(events) {
    let k = kindOf(state.videoId);
    if (k === 'au' || !state.videoId) return [];
    let used = [];
    (events || []).forEach(function (e) { if (used.indexOf(e.i) === -1 && !extraOf(e.i)) used.push(e.i); });
    used.sort(function (a, b) { return a - b; });
    let lines = ['Source: ' + (cleanTitle(state.title) || state.title || state.videoId) + ' (' + (k === 'sc' ? 'SoundCloud ' + state.videoId.slice(3) : 'YouTube ' + state.videoId) + ')'];
    used.forEach(function (i) { lines.push('Note ' + (36 + i) + ' = key ' + keyLabel(i) + ' = ' + formatTime(state.times[i], 1)); });
    lines.push('Recreate the flip from licensed audio; clearance is your responsibility.');
    return lines;
  }

  async function exportMidi() {
    let t = state.take;
    if (!t || !t.events.length) return;
    try {
      let mod = await loadMod('midi');
      let bytes;
      if (t.loop && t.loopMs && songPlan(t)) {
        // The whole song, one track per lane.
        let arr = compileArrangement(t, true, 0);
        let evs = arr.hits.map(function (h) { let e = { i: h.i, t: Math.round(h.at * 1000), d: Math.round(h.d * 1000) }; if (h.l > 1) e.l = h.l; return e; });
        bytes = mod.takeToMidi({ events: evs, ms: Math.round(arr.total * 1000) }, { bpm: arr.bpm, cues: cueSheet(evs) });
      } else {
        let reps = t.loop && t.loopMs ? Math.max(1, Math.ceil(8000 / t.loopMs)) : 1;
        let evs = heardEvents(t);
        bytes = mod.takeToMidi({ events: evs, loop: t.loop, loopMs: t.loopMs, ms: t.ms }, { bpm: takeBpm(), repeats: reps, cues: cueSheet(evs) });
      }
      mod.downloadBytes(bytes, mod.midiFileName(fileTitle()));
      toast('MIDI saved — drop it into your music app', 'ok');
    } catch (err) {
      toast("Couldn't make the MIDI file", 'error');
    }
  }

  /* ---------- Export: your own sound as files for a DAW or a hardware sampler ----------
     "This key" is one WAV. "Kit" is a ZIP: every key as a 48 kHz / 24-bit one-shot
     (Tape, Reverse, Trim and Shape applied), SFZ, Decent Sampler and Bitwig
     instruments, an SP-404MKII folder, the loop and the song if there is one,
     MIDI of the lanes and project.txt with tempo, key and where every sound
     came from. Filenames carry the contract: samppl_<name>_<bpm>bpm_<key>.
     Songs from YouTube and SoundCloud never export: their audio isn't here. */
  const EXPORT_SR = 48000;
  const ATTEST_KEY = 'samppl_attest_v1';
  const xp = { busy: false, key: null, keyFor: null, dir: null, dirName: '' };

  function exportable() { return activeKind === 'au' && !!au.buffer; }

  // Uploads: ask once per sound that it's theirs or cleared before it leaves samppl.
  function attested(id) {
    try { return (JSON.parse(localStorage.getItem(ATTEST_KEY) || '[]') || []).indexOf(id) !== -1; } catch (err) { return false; }
  }
  function attest(id) {
    try {
      let list = JSON.parse(localStorage.getItem(ATTEST_KEY) || '[]') || [];
      if (list.indexOf(id) === -1) list.unshift(id);
      localStorage.setItem(ATTEST_KEY, JSON.stringify(list.slice(0, 200)));
    } catch (err) { /* blocked */ }
  }
  function needsAttest(run) {
    if (au.origin !== 'file' || attested(state.videoId)) return false;
    toast('Export your upload? Only export sounds you made, own or have cleared', 'warn', 9000, {
      label: 'It\'s mine or cleared', fn: function () { attest(state.videoId); run(); }
    });
    return true;
  }

  async function soundKey() {
    let mod = await loadMod('export');
    xp.mod = mod;
    if (xp.keyFor === state.videoId) return xp.key;
    let r = mod.detectKey(au.buffer);
    xp.key = r.key;
    xp.keyFor = state.videoId;
    return xp.key;
  }
  function soundBpm() {
    let b = (state.take && state.take.drums && state.take.drums.bpm) || (au.analysis && au.analysis.bpm) || 0;
    return b >= 40 && b <= 240 ? b : 0;
  }
  function soundName() { return fileTitle(); }

  // One key, rendered the way it plays here, at 48 kHz.
  async function renderKeyBuffer(song, i) {
    let spec = keyVoiceSpec(i);
    if (!spec) return null;
    let len = spec.sx ? spec.trim : (spec.cap || (spec.rev ? spec.chop : kfChopLen(i)));
    let dur = Math.max(0.05, len / spec.rate);
    let tail = state.fx && state.fx.s ? 1.6 : 0.03;
    let o = renderOpts({ hits: [{ i: i, l: 1, at: 0, d: dur }], drums: [], sixteenth: 0.1, swing: undefined }, null);
    o.sr = EXPORT_SR;
    return song.renderTimeline(Object.assign(o, { len: dur + tail, limit: false }));
  }
  // Same left and right: write it mono, half the size.
  function monoIfSame(buf) {
    if (buf.numberOfChannels < 2) return buf;
    let a = buf.getChannelData(0), b = buf.getChannelData(1);
    for (let k = 0; k < a.length; k += 7) if (Math.abs(a[k] - b[k]) > 1e-5) return buf;
    return { numberOfChannels: 1, sampleRate: buf.sampleRate, length: buf.length, getChannelData: function () { return a; } };
  }
  function keyEntries() {
    let list = activeList().slice().sort(function (a, b) { return a - b; });
    return list.filter(function (i) { return !extraOf(i); });
  }
  function shapeText() {
    let fx = state.fx;
    if (shapeFlat(fx)) return '';
    let bits = [];
    if (fx.c) bits.push('Colour ' + (fx.c < 0 ? 'darker ' : 'thinner ') + Math.abs(fx.c));
    if (fx.e) bits.push('Era ' + ERA_NAMES[fx.e]);
    if (fx.s) bits.push('Space ' + fx.s);
    return bits.join(', ');
  }
  function keyFxText(i) {
    let f = kfx(i);
    if (!f) return '';
    let bits = [];
    if (f.st) bits.push('tape ' + (f.st > 0 ? '+' : '') + f.st);
    if (f.rev) bits.push('reversed');
    if (f.len) bits.push('trim ' + f.len.toFixed(2) + ' s');
    if (f.sx) bits.push('stretched ×' + f.sx);
    if (f.ring) bits.push('rings');
    return bits.join(', ');
  }

  async function exportKeyWav(i) {
    if (!exportable()) { toast('Export works on your own sounds: Record, Upload or the starter kit'); return; }
    if (i === undefined) i = state.selected;
    if (extraOf(i)) { toast('Pick a key of the main sound to export it'); return; }
    if (needsAttest(function () { exportKeyWav(i); })) return;
    let mods;
    try { mods = await Promise.all([loadMod('song'), loadMod('export')]); }
    catch (err) { toast("Couldn't load the export tools — check your connection", 'error'); return; }
    let key = await soundKey();
    let bpm = soundBpm();
    let buf = await renderKeyBuffer(mods[0], i);
    if (!buf) return;
    let base = mods[1].baseName(soundName(), bpm, key);
    let name = base + '_' + String(i + 1).padStart(2, '0') + '-' + mods[1].slug(keyLabel(i), 6) + '.wav';
    let bytes = mods[0].encodeWav(monoIfSame(buf), { bits: 24, title: soundName() + ' · key ' + keyLabel(i), bpm: bpm, key: key, root: 36 + i, oneShot: true, date: new Date().toISOString().slice(0, 10) });
    await deliverFile(new Blob([bytes], { type: 'audio/wav' }), name);
  }

  async function exportKit() {
    if (!exportable()) { toast('Export works on your own sounds: Record, Upload or the starter kit'); return; }
    if (xp.busy) return;
    if (needsAttest(exportKit)) return;
    xp.busy = true;
    try {
      let mods;
      try { mods = await Promise.all([loadMod('song'), loadMod('export'), loadMod('midi')]); }
      catch (err) { toast("Couldn't load the export tools — check your connection", 'error'); return; }
      let song = mods[0], ex = mods[1];
      stopReplay(true);
      toast('Finding the key…', '', 30000);
      let key = await soundKey();
      let bpm = soundBpm();
      let base = ex.baseName(soundName(), bpm, key);
      let date = new Date().toISOString().slice(0, 10);
      let files = [];
      let keys = [];
      let list = keyEntries();
      let frames = [];
      let wavs = [];
      for (let k = 0; k < list.length; k++) {
        let i = list[k];
        if (k % 6 === 0) toast('Rendering keys · ' + (k + 1) + ' of ' + list.length, '', 30000);
        let buf = await renderKeyBuffer(song, i);
        if (!buf) continue;
        let m = monoIfSame(buf);
        let label = keyLabel(i);
        let file = 'one-shots/' + base + '_' + String(i + 1).padStart(2, '0') + '-' + ex.slug(label, 6) + '.wav';
        let data = song.encodeWav(m, { bits: 24, title: soundName() + ' · key ' + label, bpm: bpm, key: key, root: 36 + i, oneShot: true, date: date });
        wavs.push({ i: i, m: m, data: data, label: label });
        files.push({ name: base + '/' + file, data: data });
        frames.push(m.length);
        keys.push({ file: file, note: 36 + i, label: label, where: formatTime(state.times[i], 2), fx: keyFxText(i) });
      }
      let title = soundName();
      files.push({ name: base + '/' + base + '.sfz', data: new TextEncoder().encode(ex.sfz(keys, title)) });
      files.push({ name: base + '/' + base + '.dspreset', data: new TextEncoder().encode(ex.dspreset(keys, title)) });
      // Bitwig: its own little ZIP with the samples beside multisample.xml.
      let bw = [{ name: 'multisample.xml', data: new TextEncoder().encode(ex.bitwigXml(keys, title, frames)) }];
      wavs.forEach(function (w, k) { bw.push({ name: keys[k].file.split('/').pop(), data: w.data }); });
      files.push({ name: base + '/' + base + '.multisample', data: new Uint8Array(await song.zipStore(bw).arrayBuffer()) });
      // SP-404MKII: the first 16 keys as 16-bit 48 kHz WAVs, one per pad (A1 to A16).
      wavs.slice(0, 16).forEach(function (w, k) {
        files.push({ name: base + '/SP-404MKII/A' + String(k + 1).padStart(2, '0') + ' ' + ex.slug(w.label, 6) + '.wav',
          data: song.encodeWav(w.m, { bits: 16, title: soundName() + ' · key ' + w.label, bpm: bpm, key: key, oneShot: true }) });
      });
      // MPC: a keygroup program with its samples beside it (the MPC looks there).
      files.push({ name: base + '/MPC/' + base + '.xpm', data: new TextEncoder().encode(ex.mpcXpm(keys, title)) });
      wavs.forEach(function (w, k) { files.push({ name: base + '/MPC/' + keys[k].file.split('/').pop(), data: w.data }); });
      let contents = ['one-shots/  every key as a 48 kHz / 24-bit WAV (key 1 = MIDI note 36, upward in keyboard order)',
        base + '.sfz  for any SFZ player (sforzando, Sitala, TAL-Sampler and more)',
        base + '.dspreset  for Decent Sampler (free, VST3 / AU / AAX); open it from this folder',
        base + '.multisample  drag into Bitwig Studio\'s Sampler',
        'SP-404MKII/  the first 16 keys as 16-bit WAVs; import with the SP-404MKII app',
        'MPC/  an MPC program (.xpm) with its samples; copy the folder to the MPC and load the .xpm (pad 1 = key 1)',
        'Ableton Live: select every WAV in one-shots/ and drop them together on a Drum Rack pad; they spread across the next pads in key order'];
      // The loop and the song, when there's a looped samppl.
      let t = state.take;
      if (t && t.loop && t.loopMs && t.events.length) {
        let groove = t.drums && t.drums.p ? await loadMod('groove').catch(function () { return null; }) : null;
        toast('Rendering the loop…', '', 30000);
        let arr = compileArrangement(t, false, 0);
        if (arr.hits.length || arr.drums.length) {
          let o = renderOpts(arr, groove);
          o.sr = EXPORT_SR;
          let lb = await song.renderTimeline(Object.assign(o, { len: arr.total, limit: true }));
          let beats = Math.round(arr.total / (60 / arr.bpm));
          files.push({ name: base + '/' + base + '_loop.wav', data: song.encodeWav(lb, { bits: 24, title: title + ' · loop', bpm: arr.bpm, key: key, beats: beats, loop: [0, lb.length], date: date }) });
          contents.push(base + '_loop.wav  the loop as it plays now (' + beats + ' beats at ' + Math.round(arr.bpm) + ' BPM), loop points set');
        }
        if (songPlan(t)) {
          let sa = compileArrangement(t, true, 0);
          if (sa.total <= 360) {
            toast('Rendering the song…', '', 60000);
            let o2 = renderOpts(sa, groove);
            o2.sr = EXPORT_SR;
            let sb = await song.renderTimeline(Object.assign(o2, { len: sa.total + 2, limit: true }));
            files.push({ name: base + '/' + base + '_song.wav', data: song.encodeWav(sb, { bits: 24, title: title + ' · song', bpm: sa.bpm, key: key, date: date }) });
            contents.push(base + '_song.wav  the whole song, mixed (Trackouts in the Lanes tab has every lane on its own)');
          }
        }
        let evs = heardEvents(t);
        let mb = mods[2].takeToMidi({ events: evs, loop: t.loop, loopMs: t.loopMs, ms: t.ms }, { bpm: takeBpm(), repeats: Math.max(1, Math.ceil(8000 / t.loopMs)) });
        files.push({ name: base + '/' + base + '.mid', data: mb });
        contents.push(base + '.mid  the lanes as MIDI (one track per lane), to play the kit from your DAW');
      }
      let sources = ['Main sound: ' + (state.title || 'your sound') + ' (' + (state.videoId === STARTER_ID ? 'samppl starter kit, synthesised, free to use' : au.origin === 'file' ? 'your upload' : au.origin === 'rec' ? 'recorded with your mic in samppl' : 'your own sound') + ')'];
      if (t && t.drums && t.drums.p) sources.push('Drums: samppl ' + DRUM_NAMES[t.drums.p] + ' kit (synthesised, free to use)');
      files.push({ name: base + '/project.txt', data: new TextEncoder().encode(ex.projectTxt({
        title: title, date: date, by: signedIn() ? '@' + auth.user.username : '', bpm: bpm, key: key, shape: shapeText(),
        swing: t && t.drums && t.drums.sw ? t.drums.sw : (metro.swing !== 50 ? metro.swing : 0),
        format: 'WAV, 48 kHz, 24-bit (SP-404MKII folder: 16-bit)', contents: contents, keys: keys, sources: sources,
        userSupplied: au.origin === 'file'
      })) });
      toast('Packing the kit…', '', 30000);
      let zip = song.zipStore(files);
      await deliverFile(zip, base + '_kit.zip');
    } catch (err) {
      toast("Couldn't export the kit — try again", 'error');
    } finally {
      xp.busy = false;
    }
  }

  /* The samppl folder (Chrome, Edge): pick your DAW's sample folder once and
     every export lands there quietly; elsewhere exports download as usual. */
  function prefsDb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('no idb')); return; }
      let r = indexedDB.open('samppl-prefs', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }
  async function prefGet(k) {
    try {
      let db = await prefsDb();
      return await new Promise(function (res) {
        let q = db.transaction('kv', 'readonly').objectStore('kv').get(k);
        q.onsuccess = function () { res(q.result); };
        q.onerror = function () { res(undefined); };
      });
    } catch (err) { return undefined; }
  }
  async function prefSet(k, v) {
    try {
      let db = await prefsDb();
      await new Promise(function (res) {
        let tx = db.transaction('kv', 'readwrite');
        if (v === undefined) tx.objectStore('kv').delete(k); else tx.objectStore('kv').put(v, k);
        tx.oncomplete = res;
        tx.onerror = res;
      });
    } catch (err) { /* ignore */ }
  }
  function folderSupported() { return typeof window.showDirectoryPicker === 'function' && window.isSecureContext; }
  async function loadFolder() {
    if (!folderSupported()) return;
    let h = await prefGet('folder');
    if (h && h.kind === 'directory') { xp.dir = h; xp.dirName = h.name; }
    renderExportItems();
  }
  async function pickFolder() {
    if (!folderSupported()) { toast('Your browser saves exports to Downloads · a samppl folder needs Chrome or Edge on a computer'); return; }
    if (xp.dir) {
      toast('Exports go to "' + xp.dirName + '"', '', 6000, { label: 'Stop using it', fn: function () { xp.dir = null; xp.dirName = ''; prefSet('folder', undefined); renderExportItems(); toast('Exports download as usual again'); } });
      return;
    }
    try {
      let h = await window.showDirectoryPicker({ id: 'samppl', mode: 'readwrite', startIn: 'music' });
      xp.dir = h;
      xp.dirName = h.name;
      await prefSet('folder', h);
      renderExportItems();
      toast('Exports now land in "' + h.name + '" · they show up in your DAW\'s browser', 'ok', 6000);
    } catch (err) { /* cancelled */ }
  }
  // Write into the samppl folder (unzipping a kit into its own folder), or download.
  async function deliverFile(blob, name) {
    if (xp.dir) {
      try {
        let ok = xp.dir.queryPermission ? await xp.dir.queryPermission({ mode: 'readwrite' }) : 'granted';
        if (ok !== 'granted' && xp.dir.requestPermission) ok = await xp.dir.requestPermission({ mode: 'readwrite' });
        if (ok === 'granted') {
          let fh = await xp.dir.getFileHandle(name, { create: true });
          let w = await fh.createWritable();
          await w.write(blob);
          await w.close();
          toast('Saved to ' + xp.dirName + ' · ' + name, 'ok', 6000);
          return;
        }
      } catch (err) { /* fall back to a download */ }
    }
    downloadBlob(blob, name);
    toast(/\.zip$/.test(name) ? 'Kit saved · unzip it and open the folder in your DAW' : 'Saved · ' + name, 'ok', 6000);
  }
  /* Drag out (Chrome, Edge on a computer): drag the key badge in the editor to
     the desktop or a DAW. Chrome fetches the file after the drop, from /dl/
     on this site, which the service worker answers from the samppl-dl cache
     once the WAV is rendered. */
  function dragOutReady() {
    return !IS_TOUCH && !!(navigator.serviceWorker && navigator.serviceWorker.controller) && /Chrome\//.test(navigator.userAgent) && !!window.caches;
  }
  function onKeyDragStart(e) {
    if (!dom.edKey.draggable || !exportable()) { e.preventDefault(); return; }
    let i = state.selected;
    if (au.origin === 'file' && !attested(state.videoId)) { e.preventDefault(); needsAttest(function () { toast('Thanks · now drag the key again', 'ok'); }); return; }
    let token = Math.random().toString(36).slice(2, 10);
    let bpm = soundBpm();
    let key = xp.keyFor === state.videoId ? xp.key : null;
    let mod = xp.mod;   // set once the export tools have loaded (on hover)
    let name = (mod ? mod.baseName(soundName(), bpm, key) : 'samppl_' + String(soundName()).replace(/[^A-Za-z0-9]+/g, '-').slice(0, 32) + (bpm ? '_' + Math.round(bpm) + 'bpm' : '')) + '_' + String(i + 1).padStart(2, '0') + '.wav';
    let url = location.origin + '/dl/' + token + '/' + encodeURIComponent(name);
    try { e.dataTransfer.setData('DownloadURL', 'audio/wav:' + name + ':' + url); } catch (err) { /* ignore */ }
    e.dataTransfer.effectAllowed = 'copy';
    (async function () {
      try {
        let mods = await Promise.all([loadMod('song'), loadMod('export')]);
        let buf = await renderKeyBuffer(mods[0], i);
        if (!buf) return;
        let bytes = mods[0].encodeWav(monoIfSame(buf), { bits: 24, title: soundName() + ' · key ' + keyLabel(i), bpm: bpm, key: key, root: 36 + i, oneShot: true });
        let cache = await caches.open('samppl-dl');
        (await cache.keys()).forEach(function (r) { cache.delete(r); });     // only the latest drag is kept
        await cache.put(url, new Response(new Blob([bytes], { type: 'audio/wav' }), { headers: { 'Content-Type': 'audio/wav', 'Content-Disposition': 'attachment; filename="' + name + '"' } }));
      } catch (err) { /* the drop just fails */ }
    })();
  }
  // DownloadURL needs a service worker that controls the page: register early.
  function bindDragOut() {
    if (!dom.edKey) return;
    dom.edKey.addEventListener('dragstart', onKeyDragStart);
    // Ready the name (tempo and key) before the drag starts: dragstart can't wait.
    dom.edKey.addEventListener('pointerenter', function () {
      if (dom.edKey.draggable) soundKey().catch(function () { /* named without a key */ });
    });
  }

  function renderExportItems() {
    let own = exportable();
    if (dom.shareVideoItem) dom.shareVideoItem.hidden = !own;
    if (dom.shareKitItem) dom.shareKitItem.hidden = !own;
    if (dom.shareKeyItem) dom.shareKeyItem.hidden = !own || !!extraOf(state.selected);
    if (dom.shareKeySub) dom.shareKeySub.textContent = 'Key ' + keyLabel(state.selected) + ' as a 48 kHz / 24-bit WAV';
    if (dom.shareFolderItem) dom.shareFolderItem.hidden = !own || !folderSupported();
    if (dom.shareFolderSub) dom.shareFolderSub.textContent = xp.dir ? 'Exports go to "' + xp.dirName + '"' : 'Pick your DAW\'s sample folder once';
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
     The stage (features/story.js) mirrors the board: a key glows while it sounds.
     Recording captures the stage plus the mix (keys and drums, never the
     metronome) — only for sounds that live in the page, never YouTube/SoundCloud. */
  let story = { stage: null, mod: null, lvl: new Float32Array(36), ctl: null, timer: null, video: null, open: false };

  function cssColor(c) {
    let m = /^var\((--[a-z0-9-]+)\)$/i.exec(c || '');
    return m ? cssToken(m[1], '#FF5FA8') : (c || '#FF5FA8');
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
    progress: function () {
      if (story.phase === 'before' && story.ba) return clamp((now() - story.ba.at) / (story.ba.len * 1000), 0, 1);
      return playheadFrac();
    },
    caption: function () { return story.phase === 'before' ? 'BEFORE' : story.phase === 'after' ? 'AFTER' : ''; }
  };
  // The stretch of the original the samppl draws on most: from its earliest key, up to 5 s.
  function storyBeforeSpan() {
    if (!au.buffer || !hasTakeHits()) return null;
    let ts = [];
    state.take.events.forEach(function (e) { if (!extraOf(e.i) && state.times[e.i] !== undefined) ts.push(state.times[e.i]); });
    if (!ts.length) return null;
    ts.sort(function (a, b) { return a - b; });
    let mid = ts[Math.floor(ts.length / 2)];
    let from = Math.max(0, Math.min(ts[0], mid - 2) - 0.15);
    let len = Math.min(5, au.buffer.duration - from);
    return len > 0.5 ? { from: from, len: len } : null;
  }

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
    if (dom.storyBAWrap) dom.storyBAWrap.hidden = !(own && storyBeforeSpan());
    dom.storyDone.hidden = true;
    dom.storyRecLabel.textContent = 'Record video';
    dom.storyHelp.textContent = own
      ? (hasTakeHits() ? 'Record video plays your samppl and saves it as a 9:16 video.' : 'Press Record video, then play your keys. Press it again to stop.')
      : 'Songs play through YouTube\'s own player, so their sound never goes into a video. Record or upload a sound of your own to make one.';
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
    let span = dom.storyBA && dom.storyBA.checked && !dom.storyBAWrap.hidden ? storyBeforeSpan() : null;
    story.phase = '';
    let lead = 450;
    if (hasTakeHits() && span) {
      // Before: the untouched original, straight from your sound, into the same recording.
      let src = ctx.createBufferSource();
      src.buffer = au.buffer;
      let g = ctx.createGain();
      let t0 = ctx.currentTime + 0.45;
      g.gain.setValueAtTime(1, t0);
      g.gain.setValueAtTime(1, t0 + span.len - 0.25);
      g.gain.linearRampToValueAtTime(0, t0 + span.len);
      src.connect(g);
      g.connect(au.comp);
      src.start(t0, span.from, span.len);
      story.baSrc = src;
      story.phase = 'before';
      story.ba = { at: now() + 450, len: span.len };
      lead = 450 + span.len * 1000 + 350;
      setTimeout(function () { if (story.ctl) story.phase = 'after'; }, lead - 200);
    }
    if (hasTakeHits()) {
      let t = state.take;
      let len = t.loop && t.loopMs ? Math.max(2, Math.ceil(10000 / t.loopMs)) * t.loopMs : (t.ms || 0) + 400;
      len = Math.min(len, 60000);
      dom.storyHelp.textContent = 'Recording your samppl…';
      setTimeout(function () {
        if (!story.ctl) return;
        if (t.loop) startLoop(false); else audioPlayTake();
        renderRec();
      }, lead);
      story.timer = setTimeout(function () { finishStoryRec(); }, lead + len + 700);
    } else {
      dom.storyHelp.textContent = 'Recording — play your keys, then press Stop.';
    }
  }

  async function finishStoryRec(quiet) {
    clearTimeout(story.timer);
    let ctl = story.ctl;
    story.ctl = null;
    story.phase = '';
    if (story.baSrc) { try { story.baSrc.stop(); } catch (err) { /* ignore */ } story.baSrc = null; }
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
     The board itself is a lazy module (features/daily.js); this is what it can ask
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
      if (L.hasTimes) { kfReset(); if (L.kf) state.keyFx = L.kf.slice(); restoreMix(L.mx); setShape(L.fx || { c: 0, e: '', s: 0 }, true); }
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
    pick: async function (id, on) {
      let r = await api('POST', '/api/daily/flips/' + id + '/pick', { pick: !!on });
      if (!r.ok) throw new Error('pick');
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
      let s = serialize(true, true);
      let body = { data: { k: s.k, p: s.p, n: s.n, l: s.l } };
      if (s.le) body.data.le = s.le;
      if (s.dr) body.data.dr = s.dr;
      if (s.kf) body.data.kf = s.kf;
      if (s.fx) body.data.fx = s.fx;
      if (s.mx) body.data.mx = s.mx;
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
    // Your samppl as a grid of coloured squares to paste anywhere, spoiler-free:
    // each row is a bar (or a quarter of the take), each square an eighth note,
    // coloured by the key that landed there.
    gridText: function (d) {
      if (!hasTakeHits()) return '';
      let take = expandTake(state.take);
      let ev = take.events.slice().sort(function (a, b) { return a.t - b.t; });
      let ms = Math.max(1, take.ms || 1);
      let dr = state.take.drums;
      let bpm = dr && dr.bpm ? dr.bpm : (clockOn() ? metro.bpm : 0);
      let bar = bpm ? 240000 / bpm : ms / 4;
      let rows = Math.max(1, Math.min(4, Math.ceil(ms / bar)));
      let SQ = ['🟥', '🟧', '🟨', '🟩', '🟦', '⬜'];
      let grid = [];
      for (let r = 0; r < rows; r++) grid.push(new Array(8).fill('⬛'));
      let keys = {};
      ev.forEach(function (e) {
        keys[e.i] = true;
        let r = Math.floor(e.t / bar);
        let c = Math.min(7, Math.floor((e.t - r * bar) / (bar / 8)));
        if (r >= rows || grid[r][c] !== '⬛') return;
        grid[r][c] = SQ[Math.max(0, POP_COLORS.indexOf(padColor(e.i)))];
      });
      let nk = Object.keys(keys).length;
      let head = 'samppl daily #' + (d && d.num ? d.num : '');
      let facts = ev.length + ' hits · ' + nk + (nk === 1 ? ' key' : ' keys') + (metro.swing !== 50 ? ' · swing ' + metro.swing + '%' : '');
      return [head].concat(grid.map(function (row) { return row.join(''); }), [facts, location.origin + '/#daily']).join('\n');
    },
    copy: function (text) { return copyText(text); },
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

  function remixHint(ok) {
    if (!ok) return 'They can play it, not remix it';
    return activeKind === 'au' ? 'Your link invites them to play over it' : 'They can record a new beat with your keys';
  }

  function bindShareAndStory() {
    if (dom.dailyBtn) {
      dom.dailyBtn.addEventListener('click', openDaily);
      setTimeout(peekDaily, 1500);
    }
    if (!dom.shareMenu) return;
    dom.shareLinkItem.addEventListener('click', function () { toggleShareMenu(false); shareLink(); });
    if (dom.shareRemixItem) dom.shareRemixItem.addEventListener('click', function () {
      let ok = !remixAllowed();
      try { if (ok) localStorage.removeItem(NOREMIX_KEY); else localStorage.setItem(NOREMIX_KEY, '1'); } catch (err) { /* ignore */ }
      dom.shareRemixItem.setAttribute('aria-checked', ok ? 'true' : 'false');
      dom.shareRemixSub.textContent = remixHint(ok);
    });
    dom.shareVideoItem.addEventListener('click', openStory);
    if (dom.shareMidiItem) dom.shareMidiItem.addEventListener('click', function () { toggleShareMenu(false); exportMidi(); });
    if (dom.shareKitItem) dom.shareKitItem.addEventListener('click', function () { toggleShareMenu(false); exportKit(); });
    if (dom.shareKeyItem) dom.shareKeyItem.addEventListener('click', function () { toggleShareMenu(false); exportKeyWav(); });
    if (dom.shareFolderItem) dom.shareFolderItem.addEventListener('click', function () { toggleShareMenu(false); pickFolder(); });
    loadFolder();
    bindDragOut();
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
    dom.layersPanel.addEventListener('click', function (e) {
      let btn = e.target.closest('button[data-act]');
      if (!btn) return;
      let act = btn.getAttribute('data-act');
      let chip = btn.closest('.track-header');
      let l = chip ? Number(chip.getAttribute('data-l')) : 0;
      let k = Number(btn.getAttribute('data-k'));
      let j = Number(btn.getAttribute('data-j'));
      let t = state.take;
      if (act === 'del') deleteLayer(l);
      else if (act === 'mute') toggleMuteLayer(l);
      else if (act === 'pick') {
        if (t && t.loop && activeKind === 'au' && !(loop.on && loop.overdub)) {
          if (!laneAuto && laneSel === l) { laneAuto = true; renderLayerList(); if (roll) roll.clearSelection(); return; }
          selectLane(l, true);
        }
        if (roll) { roll.selectLayer(l); dom.lyRoll.focus({ preventScroll: true }); }
      }
      else if (act === 'pat') setLanePattern(l, (lanePick(t, l) + 1) % 4);
      else if (act === 'dpat') cycleDrumPattern();
      else if (act === 'dmute') toggleDrumLane();
      else if (act === 'keep') { if (loop.on && loop.overdub) finishPass(true); keepSection(); }
      else if (act === 'sec') loadSection(k);
      else if (act === 'secdel') deleteSection(k);
      else if (act === 'make') makeItASong();
      else if (act === 'print') printLoop();
      else if (act === 'songplay') playSong();
      else if (act === 'songn') songCycleN(j);
      else if (act === 'songl') songMove(j, -1);
      else if (act === 'songr') songMove(j, 1);
      else if (act === 'songrm') songRemove(j);
      else if (act === 'songadd') songAdd();
      else if (act === 'songrec') toggleSongRec();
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
    if (!state.take) return;
    // Keep loop timing, tracks, patterns and drums editable in the library.
    let st = beatStruct(state.take);
    let full = st ? state.take : expandTake(state.take);
    if (!state.take.beatId) { let id = currentBeatId(); if (id) state.take.beatId = id; }   // after a reload
    let list = readBeats();
    let b = state.take.beatId ? list.find(function (x) { return x.id === state.take.beatId; }) : null;
    if (b) {
      b.times = state.times.map(function (t) { return round(t, 2); });
      b.length = state.length;
      b.layout = state.layout;
      if (extras.length) {
        b.ps = state.padSrc.slice();
        b.xs = extras.map(function (ex) { return { id: ex.id, t: ex.title, p: ex.times.slice(), x: ex.kit ? 1 : 0 }; });
      } else { delete b.ps; delete b.xs; }
      b.take = encodeTake(full);
      b.ms = full.ms;
      b.hits = full.events.length;
      b.at = Date.now();
      b.synced = false;
      if (st) b.st = st; else delete b.st;
      let kf = kfEncode();
      if (kf) b.kf = kf; else delete b.kf;
      let fxc = shapeCode(state.fx);
      if (fxc) b.fx = fxc; else delete b.fx;
      if (Object.keys(mix).length) b.mx = cleanMix(mix); else delete b.mx;
      writeBeats(list);
      cloudPush(b);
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
    studioView('tracks');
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

  /* Skip Back: while you're not recording, samppl still remembers the last
     30 seconds you played (wall-clock times). "That was good" turns them into
     a samppl, like a sampler's skip-back buffer. Nothing leaves the page. */
  const SKIP_MS = 30000;
  const skip = { events: [], shown: false };
  function skipNote(slot, padIndex) {
    let ev = { i: padIndex, t: null, d: null, wall: true };
    skip.events.push(ev);
    let cut = now() - SKIP_MS - 5000;
    while (skip.events.length && skip.events[0].t !== null && skip.events[0].t < cut) skip.events.shift();
    if (skip.events.length > CONFIG.REC_MAX_EVENTS) skip.events.shift();
    slot.recEvent = ev;
    renderSkip();
  }
  function skipTake() {
    let t0 = now() - SKIP_MS;
    let evs = skip.events.filter(function (e) { return e.t !== null && e.t >= t0; }).map(function (e) {
      return { i: e.i, t: e.t, d: e.d !== null ? e.d : Math.max(60, Math.round(now() - e.t)) };
    });
    if (evs.length < 2) return null;
    // From the first hit after the last long pause (4 s), so it starts where you got going.
    let start = 0;
    for (let k = 1; k < evs.length; k++) if (evs[k].t - (evs[k - 1].t + evs[k - 1].d) > 4000) start = k;
    evs = evs.slice(start);
    if (evs.length < 2) return null;
    let first = evs[0].t;
    let ms = 0;
    evs.forEach(function (e) { e.t -= first; ms = Math.max(ms, e.t + e.d); });
    return { events: evs, ms: Math.min(ms, CONFIG.REC_MAX_MS), first: first };
  }
  function renderSkip() {
    if (!dom.skipBtn) return;
    let n = skip.events.filter(function (e) { return e.t !== null && e.t >= now() - SKIP_MS; }).length;
    let show = rec.status === 'idle' && !replay.on && !loop.on && n >= 4;
    if (show !== !dom.skipBtn.hidden) dom.skipBtn.hidden = !show;
  }
  function keepSkip() {
    let t = skipTake();
    if (!t) { toast('Play a few keys first · samppl keeps the last 30 seconds'); return; }
    stopReplay(true);
    state.take = { events: t.events, ms: t.ms };
    takeHistory = [];
    laneSel = 1;
    laneAuto = true;
    let drums = drumsAtWall(t.first);
    if (drums) state.take.drums = drums;
    skip.events = [];
    renderSkip();
    renderRec();
    showTracks();
    saveSoon();
    let savedId = addBeat(state.take);
    if (savedId) state.take.beatId = savedId;
    toast('Kept the last ' + Math.max(1, Math.round(t.ms / 1000)) + ' s you played · saved to My samppls', 'ok', 4000, { label: 'Play it', fn: playTake });
  }

  /* ---------- Record into a key (and Swap) ----------
     Hold the mic button in the key editor to record straight onto the
     selected key; let go and the take is trimmed of silence and lands on
     that key. Every key you record into shares one extra sound, "Your voice"
     (an extra like + Add a sound, so it works over a song too).
     On a song key this is Swap: the song's moment plays while you hold, so
     you can sing, hum or beatbox along in headphones, and your take replaces
     it on the same key. Headphones matter: without them the mic would pick
     up the song itself, which samppl must never capture. */
  const VOICE_TITLE = 'Your voice';
  const KEYREC_MAX_S = 9.5;
  const SWAP_OK_KEY = 'samppl_swap_ok_v1';
  const kr = { on: false, key: -1, stream: null, rec: null, chunks: [], startedAt: 0, timer: null, swap: false, busy: false };
  const STRETCH_TITLE = 'Stretched';
  function isVoiceExtra(ex) { return !!ex && (ex.voice || ex.title === VOICE_TITLE || ex.title === STRETCH_TITLE); }

  function trimSilence(buf) {
    let chs = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    let n = buf.length, sr = buf.sampleRate;
    let peak = 0;
    for (let i = 0; i < n; i += 4) for (let c = 0; c < chs.length; c++) { let a = Math.abs(chs[c][i]); if (a > peak) peak = a; }
    let thr = Math.max(0.008, peak * 0.06);
    let a = 0, b = n - 1;
    outerA: for (; a < n; a++) for (let c = 0; c < chs.length; c++) if (Math.abs(chs[c][a]) > thr) break outerA;
    outerB: for (; b > a; b--) for (let c = 0; c < chs.length; c++) if (Math.abs(chs[c][b]) > thr) break outerB;
    a = Math.max(0, a - Math.round(0.012 * sr));
    b = Math.min(n - 1, b + Math.round(0.08 * sr));
    let len = b - a + 1;
    if (len < sr * 0.05) return null;
    let mono = new Float32Array(len);
    for (let i = 0; i < len; i++) { let s = 0; for (let c = 0; c < chs.length; c++) s += chs[c][a + i]; mono[i] = s / chs.length; }
    let fi = Math.min(len, Math.round(0.004 * sr)), fo = Math.min(len, Math.round(0.02 * sr));
    for (let i = 0; i < fi; i++) mono[i] *= i / fi;
    for (let i = 0; i < fo; i++) mono[len - 1 - i] *= i / fo;
    // Even out quiet takes a little (to about -3 dBFS peak).
    let pk = 0;
    for (let i = 0; i < len; i++) { let v = Math.abs(mono[i]); if (v > pk) pk = v; }
    if (pk > 0.02 && pk < 0.7) { let g = 0.7 / pk; for (let i = 0; i < len; i++) mono[i] *= g; }
    return { data: mono, sr: sr };
  }

  // Append a take to "Your voice" and point key i at it.
  async function voiceAppend(i, take, title) {
    title = title || VOICE_TITLE;
    let ctx = audioCtx();
    let k = extras.findIndex(function (x) { return x.title === title; }) + 1;
    if (!k && extras.length >= EXTRA_MAX) { toast('Remove an extra sound in the key map first (2 at most)', 'warn'); return false; }
    let old = k ? extras[k - 1].buffer : null;
    let sr = old ? old.sampleRate : take.sr;
    let data = take.data;
    if (take.sr !== sr) {
      // Resample by linear interpolation (rare: only if the context's rate changed).
      let ratio = take.sr / sr, m = Math.floor(data.length / ratio), out = new Float32Array(m);
      for (let j = 0; j < m; j++) { let x = j * ratio, x0 = Math.floor(x), f = x - x0; out[j] = data[x0] * (1 - f) + (data[Math.min(data.length - 1, x0 + 1)] || 0) * f; }
      data = out;
    }
    let gap = Math.round(0.06 * sr);
    let at = old ? old.length + gap : Math.round(0.02 * sr);
    let buf = ctx.createBuffer(1, at + data.length + Math.round(0.05 * sr), sr);
    let d = buf.getChannelData(0);
    if (old) {
      let o = old.getChannelData(0);
      if (old.numberOfChannels > 1) { let o2 = old.getChannelData(1); for (let j = 0; j < old.length; j++) d[j] = (o[j] + o2[j]) / 2; }
      else d.set(o);
    }
    d.set(data, at);
    let song = await loadMod('song');
    let bytes = song.encodeWav(buf, { title: title });
    let analysis;
    try { analysis = await auAnalyze(buf); } catch (err) { analysis = null; }
    if (!analysis || !analysis.peaks) analysis = { cands: [], peaks: [0], dur: buf.duration };
    let blob = new Blob([bytes], { type: 'audio/wav' });
    let ex;
    if (k) {
      ex = extras[k - 1];
      ex.buffer = buf;
      ex.analysis = analysis;
      ex.blob = blob;
      ex.mime = 'audio/wav';
    } else {
      ex = { id: newLocalId(), title: title, buffer: buf, analysis: analysis, origin: 'rec', blob: blob, mime: 'audio/wav',
        color: EXTRA_COLORS[extras.length], times: new Array(36).fill(0), used: [], voice: true };
      extras.push(ex);
      k = extras.length;
    }
    ex.voice = true;
    ex.times[i] = round(at / sr, 3);
    state.padSrc[i] = k;
    padReady[i] = true;
    compactExtras();
    kfSet(i, { len: Math.min(9.99, data.length / sr + 0.02), st: take.keepTape && kfx(i) ? kfx(i).st : 0, rev: false });
    auStore(ex.id, { blob: blob, mime: 'audio/wav', title: title, origin: 'rec' });
    afterExtrasChange();
    syncEditor();
    return true;
  }

  async function keyRecStart() {
    if (kr.on || kr.busy) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) { toast("This browser can't record from the mic", 'warn'); return; }
    let i = state.selected;
    let swap = activeKind !== 'au' && !extraOf(i);
    if (swap) {
      let ok = false;
      try { ok = localStorage.getItem(SWAP_OK_KEY) === '1'; } catch (err) { ok = true; }
      if (!ok) {
        toast('Swap: put on headphones, then hold again and sing along. The mic must not hear the song.', 'warn', 9000, {
          label: 'Headphones on', fn: function () { try { localStorage.setItem(SWAP_OK_KEY, '1'); } catch (err) { /* ignore */ } toast('Hold the mic to swap key ' + keyLabel(state.selected), 'ok'); }
        });
        return;
      }
    }
    kr.busy = true;
    kr.key = i;
    kr.swap = swap;
    setAudioSession('play-and-record');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: swap, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    } catch (err) {
      kr.busy = false;
      setAudioSession('playback');
      toast(err && err.name === 'NotAllowedError' ? 'Allow the microphone to record into a key' : "Couldn't open the microphone", 'warn');
      return;
    }
    kr.busy = false;
    if (kr.cancel) { kr.cancel = false; stream.getTracks().forEach(function (t) { t.stop(); }); setAudioSession('playback'); toast('Hold the mic button while you record', 'warn'); return; }
    kr.stream = stream;
    kr.chunks = [];
    let mime = pickRecMime();
    try { kr.rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); } catch (err) {
      try { kr.rec = new MediaRecorder(stream); } catch (err2) { kr.rec = null; }
    }
    if (!kr.rec) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      kr.stream = null;
      setAudioSession('playback');
      toast("This browser can't record — open a file instead", 'warn');
      return;
    }
    kr.rec.ondataavailable = function (e) { if (e.data && e.data.size) kr.chunks.push(e.data); };
    kr.rec.onstop = keyRecFinish;
    kr.rec.start(100);
    kr.on = true;
    kr.startedAt = now();
    kr.timer = setTimeout(keyRecStop, KEYREC_MAX_S * 1000);
    renderKeyRec();
    // Swap: the song's moment plays (held) while you record over it.
    if (swap) livePress(i);
  }
  function keyRecStop() {
    if (kr.busy && !kr.on) { kr.cancel = true; return; }
    if (!kr.on) return;
    kr.on = false;
    clearTimeout(kr.timer);
    if (kr.swap) liveRelease(kr.key);
    try { kr.rec.stop(); } catch (err) { keyRecFinish(); }
    renderKeyRec();
  }
  async function keyRecFinish() {
    if (kr.stream) kr.stream.getTracks().forEach(function (t) { t.stop(); });
    kr.stream = null;
    setAudioSession('playback');
    let secs = (now() - kr.startedAt) / 1000;
    if (secs < 0.25 || !kr.chunks.length) { toast('Hold the mic button while you record', 'warn'); return; }
    let blob = new Blob(kr.chunks, { type: (kr.rec && kr.rec.mimeType) || 'audio/webm' });
    kr.chunks = [];
    let buf;
    try { buf = await decodeAudio(audioCtx(), await blob.arrayBuffer()); } catch (err) { toast("Couldn't read that recording — try again", 'error'); return; }
    let take = trimSilence(buf);
    if (!take) { toast('Nothing heard — get closer to the mic and try again', 'warn'); return; }
    let ok = await voiceAppend(kr.key, take);
    if (!ok) return;
    let label = keyLabel(kr.key);
    if (kr.swap) {
      // Swap through a samppl: jump to the next key the beat uses.
      let used = state.take ? heardEvents(state.take).map(function (e) { return e.i; }) : [];
      let next = used.filter(function (p, k) { return used.indexOf(p) === k && !extraOf(p); }).sort(function (a, b) { return a - b; })[0];
      toast('Swapped key ' + label + ' for your voice' + (next !== undefined ? ' · next: key ' + keyLabel(next) : ''), 'ok', 5000);
      if (next !== undefined) selectPad(next);
    } else {
      toast('Key ' + label + ' is your voice now · ' + round(take.data.length / take.sr, 1) + ' s', 'ok', 4000, { label: 'Hear it', fn: function () { press(kr.key, { source: 'live' }); } });
    }
  }
  // Stretch ×2: the key's chop, twice as long at the same pitch (own sounds only).
  function renderKeyRec() {
    if (!dom.keyRecBtn) return;
    dom.keyRecBtn.classList.toggle('is-rec', kr.on);
    dom.keyRecBtn.setAttribute('aria-pressed', kr.on ? 'true' : 'false');
    let song = activeKind !== 'au' && !extraOf(state.selected);
    dom.keyRecBtn.setAttribute('data-tip', kr.on ? 'Recording · let go to stop' : (song ? 'Swap · hold and sing along (headphones) to replace this key with your voice' : 'Hold to record into this key'));
    dom.keyRecBtn.setAttribute('aria-label', song ? 'Swap this key for your voice: hold to record' : 'Hold to record into this key');
    if (kr.on && dom.edHelp) dom.edHelp.textContent = (kr.swap ? 'Swapping' : 'Recording into') + ' key ' + keyLabel(kr.key) + ' · let go to stop';
  }
  function bindKeyRec() {
    let b = dom.keyRecBtn;
    if (!b) return;
    b.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      keyRecStart();
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (t) { b.addEventListener(t, function () { if (kr.on || kr.busy) keyRecStop(); }); });
    // Keyboard: Enter / Space toggles.
    b.addEventListener('click', function (e) { if (e.detail === 0) { if (kr.on) keyRecStop(); else keyRecStart(); } });
    b.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  function recordPress(slot, padIndex) {
    if (rec.status === 'idle') { skipNote(slot, padIndex); return; }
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
    ev.d = Math.max(30, Math.round(now() - (ev.wall ? 0 : rec.start) - ev.t));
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
    laneSel = 1;
    laneAuto = true;
    let drums = drumsAtWall(rec.start + first);
    if (drums) state.take.drums = drums;
    renderRec();
    showTracks();
    saveSoon();
    let savedId = addBeat(state.take);
    if (savedId) {
      state.take.beatId = savedId;
      toast('Saved to My samppls', 'ok', 2200, { label: 'Open', fn: function () { openBeats('beats'); } });
    }
    else toast('Samppl ready — play it back or share it', 'ok');
  }

  function clearTake() {
    stopReplay(true);
    state.take = null;
    laneSel = 1;
    laneAuto = true;
    renderRec();
    saveSoon();
  }

  function playTake() {
    if (!state.take || !state.take.events.length) return;
    if (replay.on) { stopReplay(); return; }
    if (!readyToPlay()) return;
    if (activeKind === 'au') {
      if (loop.on) { stopReplay(); renderRec(); return; }
      // A looped samppl plays its song if it has one, else it loops.
      if (state.take.loop) { startLoop(false, { song: !!songPlan(state.take) }); return; }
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
    if (shareLine.noRemix && bootFromShare) {
      toast((shareBy ? '@' + shareBy : 'They') + ' asked not to remix this one · make your own from the sound', 'ok', 7000);
      return;
    }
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
    if (SITE_MODE !== 'landing') studioView('sound');
    takeHistory = [];
    laneAuto = true;
    // A fresh load re-scatters the keys, so an old beat would no longer fit.
    if (!(pendingLayout && pendingLayout.videoId === videoId)) state.take = null;
    renderRec();

    state.videoId = videoId;
    state.title = title || (kindOf(videoId) === 'sc' ? 'SoundCloud track' : 'YouTube video');
    state.duration = 0;
    useKind(kindOf(videoId));
    restoreGeneration++;
    restoringSounds = false;
    journal.id = '';
    extras.length = 0;
    state.padSrc.fill(0);
    tlSrc = 0;
    kfReset();
    if (pendingLayout?.kf) state.keyFx = pendingLayout.kf.slice();
    setShape(pendingLayout?.fx || {}, true);
    restoreMix(pendingLayout?.mx);
    syncEditor();
    syncTrackPanel();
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
        if (demoEngine) { playStarterDemo(); return; }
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
      if (Number.isInteger(pendingLayout.selected)) state.selected = pendingLayout.selected;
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
        const token = loadToken;
        setTimeout(() => { if (token === loadToken && !replay.on) playTake(); }, demoEngine ? 900 : 180);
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
    if (dom.splitDialog && dom.splitDialog.open) return;
    if (!isTyping(event.target) && !modalOpen && SITE_MODE !== 'landing' && (event.ctrlKey || event.metaKey) && ['z','y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      navigateHistory(event.shiftKey || event.key.toLowerCase() === 'y');
      return;
    }
    if (workbench.getState().page && (isTyping(event.target) || event.key === 'Escape' || event.key === 'Enter' || event.key === ' ')) return;
    if (event.key === 'Escape' && performanceMode) { setPerformance(false); return; }
    if (event.key === 'Escape' && document.body.classList.contains('arranging')) { dom.arrange.click(); return; }
    if (modalOpen) {
      if (event.key === 'Escape') { event.preventDefault(); closeBeats(); closeAuth(); }
      return;
    }
    if (auth.menuOpen && event.key === 'Escape') { event.preventDefault(); closeMenu(); return; }
    if (metro.popOpen && event.key === 'Escape') { event.preventDefault(); closeMetroPop(); return; }
    if (groove.popOpen && event.key === 'Escape') { event.preventDefault(); closeDrumPop(); return; }
    if (shape.popOpen && event.key === 'Escape') { event.preventDefault(); closeShapePop(); return; }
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
      if (event.repeat) return;
      // While a loop of your own sound plays, Enter keeps it as a section.
      if (loop.on && !loop.song && activeKind === 'au' && state.take) {
        if (loop.overdub) finishPass(true);
        keepSection();
        return;
      }
      toggleRec();
      return;
    }
    if (event.key === ' ' || event.code === 'Space' || event.key === 'Escape') {
      event.preventDefault();
      if (!event.repeat) stopAll();
      return;
    }
    // - and = : swing down / up.
    if (event.code === 'Minus' || event.code === 'Equal') {
      event.preventDefault();
      stepSwing(event.code === 'Minus' ? -1 : 1);
      return;
    }
    // Arrows while a key is held: shape that key (Tape, nudge, trim).
    if (/^Arrow(Up|Down|Left|Right)$/.test(event.key) || event.code === 'Backslash' || event.code === 'BracketRight') {
      let held = heldPad();
      if (held !== -1) {
        event.preventDefault();
        let what = event.code === 'Backslash' ? 'rev' : event.code === 'BracketRight' ? 'ring' : event.key;
        shapeHeldKey(held, what, event.shiftKey);
        return;
      }
      laneKey(event);
      if (event.code === 'Backslash' || event.code === 'BracketRight') return;
    }
    if (laneKey(event)) return;
    let padIndex = padFromChar(charFromEvent(event));
    if (padIndex === -1) return;
    event.preventDefault();
    if (event.repeat || downKeys[padIndex]) return;
    downKeys[padIndex] = true;
    lastDownPad = padIndex;
    setDown(padIndex, true);
    // Shift + a key of your own sound: note repeat on the grid.
    if (event.shiftKey && kfOwnKey(padIndex) && startRoll(padIndex)) return;
    livePress(padIndex);
  }

  function onKeyUp(event) {
    if (!gatePassed) { demoKey(CANON.indexOf(charFromEvent(event)), false); return; }
    let padIndex = padFromChar(charFromEvent(event));
    if (padIndex === -1 || !downKeys[padIndex]) return;
    delete downKeys[padIndex];
    setDown(padIndex, false);
    if (stopRoll(padIndex)) return;
    liveRelease(padIndex);
  }

  // The key being held right now (the latest one pressed), or -1.
  let lastDownPad = -1;
  function heldPad() {
    if (lastDownPad !== -1 && downKeys[lastDownPad]) return lastDownPad;
    let ks = Object.keys(downKeys);
    return ks.length ? Number(ks[ks.length - 1]) : -1;
  }

  /* Hold a key and use the arrows, like a hardware sampler's knobs:
     ↑ ↓     Tape, one semitone (your own sounds)
     ← →     move the start (10 ms on your own sounds, 0.1 s on a song)
     Shift ← →  trim where the chop stops (50 ms)
     Shift ↑ ↓  stretch it longer or shorter, same pitch
     \       reverse the key
     ]       let it ring (the next hit doesn't cut it) or cut off */
  function shapeHeldKey(i, what, shift) {
    selectPad(i);
    let own = kfOwnKey(i);
    if ((what === 'ArrowLeft' || what === 'ArrowRight') && !shift) {
      let d = what === 'ArrowLeft' ? -1 : 1;
      if (!own) { nudge(d * 0.1); return; }
      let ex = extraOf(i);
      let dur = ex ? ex.buffer.duration : state.duration;
      let t = round(clamp(keyTime(i) + d * 0.01, 0, Math.max(0, dur - 0.05)), 3);
      if (ex) ex.times[i] = t; else state.times[i] = t;
      positionMarks();
      updatePadPositions();
      afterKeyShape(i, null);
      return;
    }
    if (!own) {
      toast('Tape, reverse and trim work on your own sounds — record or upload one', 'warn');
      return;
    }
    let f = kfx(i) || { st: 0, rev: false, ring: false, len: 0, sx: 0 };
    let msg;
    if ((what === 'ArrowUp' || what === 'ArrowDown') && shift) {
      f = setStretch(i, (f.sx || 1) * (what === 'ArrowUp' ? 1.1 : 1 / 1.1));
      msg = 'Key ' + keyLabel(i) + (f && f.sx ? ' · stretched ×' + f.sx + ', same pitch' : ' · not stretched');
    } else if (what === 'ArrowUp' || what === 'ArrowDown') {
      f = kfSet(i, { st: f.st + (what === 'ArrowUp' ? 1 : -1) });
      let st = f ? f.st : 0;
      msg = 'Key ' + keyLabel(i) + ' · tape ' + (st > 0 ? '+' : st < 0 ? '−' : '') + Math.abs(st) + (st === -5 ? ' (45 at 33)' : '');
    } else if (what === 'rev') {
      f = kfSet(i, { rev: !f.rev });
      msg = 'Key ' + keyLabel(i) + (f && f.rev ? ' plays backwards' : ' plays forwards');
    } else if (what === 'ring') {
      f = kfSet(i, { ring: !f.ring });
      msg = 'Key ' + keyLabel(i) + (f && f.ring ? ' rings on · the next hit won\'t cut it' : ' cuts off · the next hit stops it');
    } else {
      let base = f.len || chopLenOf(i);
      f = kfSet(i, { len: base + (what === 'ArrowLeft' ? -0.05 : 0.05) });
      msg = 'Key ' + keyLabel(i) + ' · stops after ' + (f && f.len ? f.len.toFixed(2) + ' s' : 'its chop');
    }
    afterKeyShape(i, msg);
  }

  // A key was reshaped: retune what's sounding, redraw, save, and let you hear it.
  function afterKeyShape(i, msg) {
    let rate = kfRate(i);
    if (au.ctx) au.voices.forEach(function (v) {
      if (v.done || v.pad !== i || v.rev) return;
      try { v.src.playbackRate.setTargetAtTime(rate, au.ctx.currentTime, 0.01); } catch (err) { /* ignore */ }
    });
    renderPadFx();
    syncEditor();
    if (kfOwnKey(i)) { renderWaveImage(); showWholeBlock(i); }
    if (state.take && !loop.overdub) { renderLayersSoon(); saveLayeredBeat(); }
    saveSoon();
    if (msg) toast(msg);
    if (!downKeys[i]) hearKey(i);
  }

  // Play a key as it sounds now. A stretched key waits for its stretch and plays whole.
  function hearKey(i) {
    let f = kfx(i);
    if (!f || (!f.sx && !f.len)) { preview(i); return; }
    if (!f.sx || !kfOwnKey(i)) {
      press(i, { source: 'preview', dur: Math.min(4000, Math.max(300, chopLenOf(i) / kfRate(i) * 1000)) });
      return;
    }
    makeStretch(i).then(function () {
      let s = keyVoiceSpec(i);
      let ms = s && s.sx ? Math.min(4000, Math.max(600, s.trim / s.rate * 1000)) : 600;
      press(i, { source: 'preview', dur: ms });
    });
  }

  // Stretch key i to sx (1 = as recorded), within what a key can hold (10 s).
  function setStretch(i, sx) {
    let len = chopLenOf(i);
    sx = clamp(sx, SX_MIN, Math.min(SX_MAX, 9.95 / Math.max(0.05, len)));
    let f = kfSet(i, { sx: sx });
    renderPadFx();
    syncEditor();
    return f;
  }

  /* Note repeat (hold Shift and a key of your own sound): the key rolls on
     the grid — Snap's 1/16 or 1/8 (1/16 when Snap is off), with swing — for
     as long as you hold it, like an MPC's Note Repeat. Hits are scheduled
     on the audio clock a few ms ahead, so they land exactly on the grid. */
  const rolls = {};   // pad -> { timer, k }
  function startRoll(pad) {
    let ctx = audioCtx();
    if (!ctx || !(au.buffer || extraOf(pad)) || !gatePassed || !started) return false;
    onFirstPlay();
    let div = metro.snap || 16;
    let sub = (60 / (metro.bpm || 100)) * (4 / div);
    let anchor, k;
    if (clockOn() && metro.lastClick) {
      anchor = metro.lastClick;
      k = Math.ceil((ctx.currentTime + 0.004 - anchor) / sub);
    } else {
      anchor = ctx.currentTime + 0.01;
      k = 0;
    }
    let r = { k: k, timer: 0 };
    function tick() {
      let horizon = ctx.currentTime + 0.045;
      for (let guard = 0; guard < 8; guard++) {
        let t = anchor + r.k * sub + ((r.k & 1) ? swingOff(sub, div) : 0);
        if (t > horizon) break;
        r.k += 1;
        if (t < ctx.currentTime - 0.004) continue;
        audioPress(pad, { source: 'live', dur: Math.max(40, Math.round(sub * 920)), atCtx: t,
          snapAt: now() + (t - ctx.currentTime) * 1000 });
      }
    }
    tick();
    r.timer = setInterval(tick, 12);
    rolls[pad] = r;
    return true;
  }
  function stopRoll(pad) {
    let r = rolls[pad];
    if (!r) return false;
    clearInterval(r.timer);
    delete rolls[pad];
    return true;
  }

  function releaseEverything() {
    Object.keys(rolls).forEach(function (k) { stopRoll(Number(k)); });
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

  const padHolds = new Map();
  function onPadPointerDown(event) {
    let button = event.currentTarget;
    let padIndex = Number(button.getAttribute('data-pad'));
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    try { button.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
    startPointerPad(event.pointerId, padIndex);
    if (event.pointerType === 'touch') {
      if (vibration) navigator.vibrate?.(9);
      if (!performanceMode && rec.status === 'idle' && !loop.overdub && window.innerWidth <= 900) {
        padHolds.set(event.pointerId, setTimeout(() => { selectPad(padIndex); studioView('edit'); }, 620));
      }
    }
  }

  function onPadPointerUp(event) {
    clearTimeout(padHolds.get(event.pointerId)); padHolds.delete(event.pointerId);
    let padIndex = downPointers[event.pointerId];
    if (padIndex === undefined) return;
    delete downPointers[event.pointerId];
    if (!downKeys[padIndex]) setDown(padIndex, false);
    liveRelease(padIndex);
  }

  function onPadPointerCancel(event) {
    clearTimeout(padHolds.get(event.pointerId)); padHolds.delete(event.pointerId);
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
    img.onerror = function () { img.style.visibility = 'hidden'; };   // offline or blocked: the plain tile, not a broken-image mark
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
    dom.omniPanel.appendChild(el('div', 'panel-label', 'Cleared crates · full FX & WAV export'));
    let grid = el('div', 'omni-crates');
    BUILT_IN_CRATES.forEach(function (c) {
      let btn = el('button', 'omni-crate' + (state.videoId === c.id ? ' is-on' : ''));
      btn.type = 'button';
      btn.style.setProperty('--c', c.color);
      btn.appendChild(el('b', null, c.short));
      btn.appendChild(el('small', null, c.meta));
      btn.addEventListener('click', function () {
        clearTimeout(searchTimer);
        latestQuery = '';
        closePanel();
        showSearch(false);
        explicitOpen = true;
        pendingLayout = null;
        state.videoId = c.id;
        loadStarter(c.id);
      });
      grid.appendChild(btn);
    });
    dom.omniPanel.appendChild(grid);
    dom.omniPanel.appendChild(el('div', 'panel-label', 'Songs · play & share links'));
    CONFIG.STARTERS.forEach(function (s) { dom.omniPanel.appendChild(songRow(s)); });
    dom.omniPanel.appendChild(el('div', 'panel-foot', 'Or paste a YouTube or SoundCloud link'));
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


  // linear: the take as one stretch of hits (Daily posts), never the build.
  function serialize(includeTake, linear) {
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
      if (remix.of && remix.vid === state.videoId) data.rf = remix.of;
      if (!remixAllowed()) data.nr = 1;
      if (!linear && isStructured(state.take)) {
        // A build goes out whole: every lane and pattern, the sections and the song.
        data.k = encodeTake(state.take);
        if (layerCount(state.take) > 1) data.le = laneString(state.take.events);
        Object.assign(data, takeStructure(state.take));
      } else {
        // What the link plays: muted layers stay home, a loop goes out repeated.
        let st = shareTakeOf(state.take);
        data.k = encodeTake(st);
        if (layerCount(state.take) > 1) data.le = layerString(st.events);
      }
      let dr = state.take.drums;
      if (dr && dr.p && dr.bpm) {
        data.dr = { p: dr.p, bpm: Math.round(dr.bpm * 10) / 10, ph: Math.max(0, Math.min(15, Math.round(dr.ph || 0))) };
        if (SWING_STEPS.indexOf(dr.sw) > 0) data.dr.sw = dr.sw;
      }
    }
    let kf = kfEncode();
    if (kf) data.kf = kf;
    let fxc = shapeCode(state.fx);
    if (fxc) data.fx = fxc;
    if (Object.keys(mix).length) data.mx = cleanMix(mix);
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
        if (SWING_STEPS.indexOf(raw.dr.sw) > 0) L.take.drums.sw = raw.dr.sw;
      }
      if (L.take) applyStructure(L.take, raw);
      L.kf = kfDecode(raw.kf);
      if (raw.fx) L.fx = parseShape(raw.fx);
      L.mx = cleanMix(raw.mx);
      if (Number.isInteger(raw.sel) && raw.sel >= 0 && raw.sel < 36) L.selected = raw.sel;
      if (Number.isInteger(raw.tempo) && raw.tempo >= 40 && raw.tempo <= 220) L.tempo = raw.tempo;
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

  function projectData() {
    let data = serialize(true);
    data.sel = state.selected;
    data.tempo = metro.bpm;
    data.p = state.times.slice();
    data.o = state.origTimes.map(function (t) { return round(t, 2); }); // local only, not in share links
    data.ul = userChoseLayout ? 1 : 0; // local only: remember explicit 16/36 toggle
    delete data.nr;
    if (!data.rf && remix.of && remix.vid === state.videoId && state.take) data.rf = remix.of;
    if (state.take) {
      // Every hit (muted lanes and other patterns too), which lane each is on, and the build.
      delete data.lp; delete data.pe; delete data.pk; delete data.lm; delete data.dm; delete data.sc; delete data.sg;
      data.k = encodeTake(state.take);
      if (layerCount(state.take) > 1) data.le = laneString(state.take.events); else delete data.le;
      Object.assign(data, takeStructure(state.take));
      if (state.take.loop) data.ly = state.take.layers || 1;
      if (state.take.drums && state.take.drums.p) {
        data.dr = { p: state.take.drums.p, bpm: Math.round(state.take.drums.bpm * 10) / 10, ph: Math.max(0, Math.min(15, Math.round(state.take.drums.ph || 0))) };
        if (SWING_STEPS.indexOf(state.take.drums.sw) > 0) data.dr.sw = state.take.drums.sw;
      }
    }
    return data;
  }
  function saveNow() {
    remember();
    if (noSave || restoringSounds) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!started || !state.videoId || !state.duration) return;
    const data = projectData();
    try {
      const raw = localStorage.getItem(CONFIG.STORAGE_KEY);
      let old;
      try { old = JSON.parse(raw); } catch { /* Replace an unreadable save. */ }
      if (old?.id && old.p && old.id !== data.id) storeVersion(old);
      localStorage.setItem(CONFIG.STORAGE_KEY, JSON.stringify(data));
    } catch (err) { /* blocked */ }
  }

  function saveSoon() {
    queueMicrotask(remember);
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
        shareLine = {
          sid: typeof shared.sid === 'string' ? shared.sid : null,
          parent: shared.parent && typeof shared.parent.id === 'string' ? { id: shared.parent.id, by: typeof shared.parent.by === 'string' ? shared.parent.by : null } : null,
          remixes: Number(shared.remixes) > 0 ? Math.floor(Number(shared.remixes)) : 0,
          gen: Number(shared.gen) > 1 ? Math.floor(Number(shared.gen)) : 1,
          noRemix: shared.data.nr === 1
        };
        if (shareLine.sid && layout.take && !shareLine.noRemix) remix = { of: shareLine.sid, vid: layout.videoId };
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
            applyStructure(layout.take, parsed);
          }
          if (typeof parsed.rf === 'string' && /^[A-Za-z0-9]{6,16}$/.test(parsed.rf)) remix = { of: parsed.rf, vid: layout.videoId };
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
    if (activeKind !== 'none' && state.duration && (hasTakeHits() || exportable())) { toggleShareMenu(); return; }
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

  // Credit line for a song flip: the source and the moments the beat uses.
  function shareCredit(data) {
    if (!data || !data.id || kindOf(data.id) === 'au' || !data.k) return '';
    let seen = [];
    String(data.k).split(',').forEach(function (tok) {
      let i = parseInt(tok, 36);
      if (i >= 0 && i < 36 && seen.indexOf(i) === -1) seen.push(i);
    });
    let times = seen.map(function (i) { return Number(data.p && data.p[i]) || 0; }).sort(function (a, b) { return a - b; });
    if (!times.length) return '';
    let shown = times.slice(0, 4).map(function (t) { return formatTime(t, 0); }).join(', ') + (times.length > 4 ? '…' : '');
    return 'Samples: ' + (kindOf(data.id) === 'sc' ? 'SoundCloud' : 'YouTube') + ' at ' + shown;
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
    let credit = shareCredit(data);
    if (credit) text += ' · ' + credit;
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
      'shareBtn', 'shareLabel', 'settingsBtn', 'videoTitle', 'videoSub', 'timeline', 'tlMap', 'mapSlot', 'tlOver', 'tlOverWave', 'tlWin', 'tlTrack', 'tlEnd', 'tlStart', 'tlFit',
      'edKey', 'edTime', 'nudgeDown', 'nudgeUp', 'captureBtn', 'edFx', 'revKey', 'ringKey', 'metroSwing', 'recBtn', 'recLabel', 'skipBtn', 'metroMidi', 'metroLink', 'menuWrapped', 'menuPro', 'keyRecBtn', 'storyBA', 'storyBAWrap', 'shareRemixItem', 'shareRemixSub', 'takeBar', 'takePlay',
      'takePlayLabel', 'takeLen', 'takeClear', 'lengthSeg', 'layoutSeg', 'shuffleBtn', 'board', 'hint',
      'focusShield', 'toast', 'scScreen', 'saveKeys', 'keysBtn', 'keysCount', 'beatsTitle', 'emptyTitle', 'emptyText', 'resetKey', 'resetAll', 'edHelp', 'topSignIn', 'topSignInLabel', 'beatsBtn', 'beatsCount', 'beatsSheet', 'beatsClose', 'beatList',
      'beatsEmpty', 'beatsStart', 'beatsSub', 'beatsSignIn', 'beatsFootText', 'settingsAvatar', 'userMenu',
      'menuHead', 'menuAvatar', 'menuName', 'menuEmail', 'menuSignIn', 'menuBeats', 'menuSignOut',
      'landingSignIn', 'authModal', 'authStepStart', 'authStepSent', 'authStepName', 'authGoogle', 'authEmailForm',
      'authEmail', 'authEmailBtn', 'authSentTo', 'authBack', 'nameForm', 'nameInput', 'nameHint', 'nameSave',
      'nameSignOut', 'authOr', 'authDevLink',
      'metroWrap', 'metroPill', 'metroToggle', 'metroToggleLabel', 'metroDot', 'metroBpmTxt', 'metroOpen', 'metroPop',
      'edSrc', 'metroBeats', 'metroTap', 'metroDown', 'metroUp', 'metroInput', 'metroAccent', 'metroVol', 'metroSnap',
      'shapeWrap', 'shapePill', 'shapeOpen', 'shapeName', 'shapePop', 'shapeColour', 'shapeEras', 'shapeSpace', 'shapeNote', 'shapeReset',
      'drumWrap', 'drumPill', 'drumOpen', 'drumDot', 'drumName', 'drumPop', 'drumPats', 'drumVol', 'drumNote', 'drumToggle', 'drumToggleLabel',
      'srcBar', 'barUpload', 'barRecord', 'barSong', 'barResume',
      'appLoader', 'loaderFill', 'loaderCaption',
      'auWave', 'tlWave', 'fileInput',
      'takeLayer', 'takeLayerLabel', 'takeUndo',
      'srcTabs', 'addSheet', 'addSheetSub', 'addSheetNote', 'addSheetClose',
      'layersPanel', 'lyList', 'lyRoll', 'lyHint', 'lyDelete',
      'makeLoop', 'firstSteps', 'drawNote', 'editLabel', 'splitDialog', 'viewNotes', 'arrange', 'stems', 'trackTools', 'emptyTrack', 'tracksToggle', 'tracksToggleLabel',
      'shareMenu', 'shareLinkItem', 'shareVideoItem', 'shareMidiItem', 'shareKitItem', 'shareKeyItem', 'shareKeySub', 'shareFolderItem', 'shareFolderSub',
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
    showSearch(false);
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
    const rows = LAYOUTS[state.layout].map(row => [...row].map(ch => {
      const i = CANON.indexOf(ch);
      return { i, ch, color: padColor(i), warming: warmupRun.active && !padReady[i],
        source: extras.length ? extraOf(i)?.color || 'var(--pop-pink)' : null };
    }));
    padEls = publishPads(rows, { down: onPadPointerDown, up: onPadPointerUp, cancel: onPadPointerCancel });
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
  let starterInfo = null;     // { times, names, roles } from @samppl/audio-engine/src/starter.js
  const ROLE_COLORS = { melody: 'var(--pop-yellow)', chords: 'var(--pop-pink)', bass: 'var(--pop-cyan)', drums: 'var(--pop-green)' };
  function starterSliceOf(t) {
    let s = -1;
    for (let k = 0; k < starterInfo.times.length; k++) if (starterInfo.times[k] <= t + 0.002) s = k;
    return s;
  }
  function starterTimes(ex) { return ex.kitTimes || (ex.kitTimes = ex.times.slice()); }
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
      let ex = extraOf(i);
      if (ex && ex.inKey && ex.names) {
        // Bass & keys: the slice this key points at, by its start time.
        let t = ex.times[i], best = -1;
        for (let k = 0; k < 36; k++) if (Math.abs((starterTimes(ex)[k] || -9) - t) < 0.01) { best = k; break; }
        if (best >= 0) { nm = ex.names[best] || ''; role = ''; }
      }
      p.name.textContent = nm;
      p.el.classList.toggle('has-name', !!nm);
      if (role) p.el.setAttribute('data-role', role); else p.el.removeAttribute('data-role');
      p.el.style.setProperty('--c', ROLE_COLORS[role] || padColor(i));
      p.el.setAttribute('aria-label', 'Key ' + keyLabel(i) + (nm ? ', ' + nm : ''));
    });
    renderPadFx();
  }

  // A shaped key shows how: its tape in semitones and ◂ when it plays backwards.
  function renderPadFx() {
    Object.keys(padEls).forEach(function (k) {
      let p = padEls[k];
      if (!p.fx) return;
      let f = kfOwnKey(Number(k)) ? kfx(Number(k)) : null;
      let txt = '';
      if (f && f.st) txt += (f.st > 0 ? '+' : '−') + Math.abs(f.st);
      if (f && f.rev) txt += (txt ? ' ' : '') + '◂';
      if (f && f.ring) txt += (txt ? ' ' : '') + '~';
      if (f && f.sx) txt += (txt ? ' ' : '') + '×' + f.sx;
      p.fx.textContent = txt;
      p.el.classList.toggle('has-fx', !!txt);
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
      tlLayer().appendChild(mark);
      markEls[i] = mark;
    });
    if (!headEls.length) {
      for (let v = 0; v < CONFIG.VOICES; v++) {
        let head = el('span', 'tl-head');
        head.style.left = '0';
        tlLayer().appendChild(head);
        headEls.push(head);
      }
    }
    // A different sound (or source tab) starts zoomed out; the same one keeps its view.
    let vk = state.videoId + ':' + tlSrc + ':' + round(srcDuration(), 2);
    if (vk !== tlViewFor) { tlViewFor = vk; tlView.z = 1; tlView.o = 0; mapEnd = 1; }
    setView(tlView.z, tlView.o);
    warmStretches();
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
    keepKeyInView(index);
    syncEditor();
  }

  function isMoved(i) { return Math.abs(state.times[i] - state.origTimes[i]) >= 0.05; }

  function syncEditor() {
    let i = state.selected;
    let ex = extraOf(i);
    let dur = ex ? ex.buffer.duration : state.duration;
    dom.edKey.textContent = keyLabel(i);
    let canDrag = dragOutReady() && exportable() && !ex;
    dom.edKey.draggable = canDrag;
    dom.edKey.classList.toggle('is-drag', canDrag);
    if (canDrag) dom.edKey.setAttribute('data-tip', 'Drag me to your desktop or DAW · a 24-bit WAV'); else dom.edKey.removeAttribute('data-tip');
    dom.edTime.textContent = dur ? formatTime(keyTime(i), 1) : '–:––';
    // Extra keys have no saved start to return to, so they get no reset.
    let moved = !ex && !!state.duration && isMoved(i);
    dom.resetKey.hidden = !moved;
    // "Use video spot" only makes sense for a main key of a song: never for an extra key.
    // Your own sound: no video spot to use, but Tape, Reverse and Trim.
    let own = kfOwnKey(i);
    dom.captureBtn.hidden = own || !dur;
    if (!dom.captureBtn.hidden) {
      let source = activeKind === 'sc' ? 'song' : 'video';
      dom.captureBtn.textContent = 'Use ' + source + ' spot';
      dom.captureBtn.dataset.tip = 'Move this key to where the ' + source + ' is paused';
    }
    if (dom.edSrc) {
      let href = !ex && activeKind !== 'au' && dur ? sourceUrl(i) : '';
      dom.edSrc.hidden = !href;
      if (href) dom.edSrc.href = href;
    }
    let f = own ? kfx(i) : null;
    if (dom.edFx) {
      dom.edFx.hidden = !own || !dur;
      dom.revKey.setAttribute('aria-pressed', f && f.rev ? 'true' : 'false');
      if (dom.ringKey) dom.ringKey.setAttribute('aria-pressed', f && f.ring ? 'true' : 'false');
    }
    let tail = f && f.len ? ' · stops after ' + f.len.toFixed(2) + ' s' : '';
    dom.edHelp.textContent = own
      ? (moved ? 'Moved · it started at ' + formatTime(state.origTimes[i], 1) + tail : (IS_MOBILE ? 'Drag it ↔ to move, ↕ for pitch · pinch it to stretch' : 'Drag it ↔ to move, ↕ for pitch · pull its end · scroll on it to stretch, off it to zoom'))
      : (moved ? 'Moved · it started at ' + formatTime(state.origTimes[i], 1) : 'Drag it to move · pull its end to set how long it plays');
    dom.resetAll.hidden = !state.duration || !activeList().some(isMoved);
    if (SITE_MODE !== 'landing') syncKnobs(i, own && dur, f);
    if (workbench.getState().page || extras.length) refreshDesk();
    if (dom.keyRecBtn) { dom.keyRecBtn.hidden = !dur; renderKeyRec(); }
    renderSpan();
  }

  /* The selected key on the key map, as a block from where it starts to where
     it stops. Drag the block to move the key, pull its end to trim it, and
     scroll on it (pinch on a phone, Shift + ↑↓ while holding the key) to
     stretch it at the same pitch. The block and the wave in it grow to the
     new length, over whatever comes after.
     Double-click it to undo the stretch, then the trim. */
  let spanEl = null;
  function sxOf(i) { let f = kfOwnKey(i) ? kfx(i) : null; return f && f.sx ? f.sx : 1; }
  function shownLen(i) { return chopLenOf(i) * sxOf(i); }
  // The selected key's block on this map: where it starts, its chop in the
  // sound, and the stretch it's drawn at (which glides to the real one).
  function selBlock() {
    let i = state.selected, dur = srcDuration();
    if (!dur || (state.padSrc[i] || 0) !== tlSrc) return null;
    let a = keyTime(i);
    return { i: i, a: a, len: Math.max(0.01, Math.min(chopLenOf(i), dur - a)), sx: easeSx(i) };
  }
  const sxShow = { i: -1, v: 1, raf: 0 };
  function easeSx(i) {
    let to = sxOf(i);
    if (sxShow.i !== i || reducedMotion() || document.hidden) { sxShow.i = i; sxShow.v = to; }
    else if (sxShow.v !== to && !sxShow.raf) {
      sxShow.raf = requestAnimationFrame(function () {
        sxShow.raf = 0;
        let goal = sxOf(sxShow.i);
        sxShow.v = Math.abs(goal - sxShow.v) < 0.006 ? goal : sxShow.v + (goal - sxShow.v) * 0.35;
        renderSpan();
      });
    }
    return sxShow.v;
  }
  function renderSpan() {
    if (!dom.tlTrack) return;
    if (!spanEl) {
      spanEl = el('div', 'tl-span');
      spanEl.innerHTML = '<span class="tl-span-tag"></span><span class="tl-span-end" aria-hidden="true"></span>';
      tlLayer().appendChild(spanEl);
    }
    let i = state.selected;
    let ex = extraOf(i);
    let dur = ex ? ex.buffer.duration : state.duration;
    let show = !!dur && (state.padSrc[i] || 0) === tlSrc;
    let B = show ? selBlock() : null;
    // A block stretched past the end of the sound gets the room it needs.
    let end = B ? Math.max(1, (B.a + B.len * B.sx) / dur) : 1;
    if (Math.abs(end - mapEnd) > 1e-6) {
      let full = mapFull();
      mapEnd = end;
      setView(full ? 0 : tlView.z, tlView.o, true);    // comes back here
      return;
    }
    spanEl.hidden = !show;
    if (!show) { labelMarks(); return; }
    let own = kfOwnKey(i);
    let f = own ? kfx(i) : null;
    let t0 = keyTime(i);
    let len = Math.max(0.01, Math.min(chopLenOf(i), dur - t0));
    let sx = f && f.sx ? f.sx : 1;
    spanEl.style.left = (t0 / dur * 100) + '%';
    spanEl.style.width = (len * B.sx / dur * 100) + '%';
    spanEl.style.setProperty('--c', padColor(i));
    spanEl.classList.toggle('is-own', own);
    spanEl.classList.toggle('is-thin', len * B.sx / dur * tlView.z * trackW() < 18);
    let fl = kfx(i);
    spanEl.classList.toggle('is-trimmed', !!(fl && fl.len));
    let st = f && f.st ? f.st : 0;
    let plays = len * sx / kfRate(i);
    let bits = [];
    if (st) bits.push((st > 0 ? '+' : '−') + Math.abs(st));
    if (sx !== 1) bits.push('×' + sx);
    // A song key on Hold with no end of its own plays for as long as you hold it.
    if (own || (fl && fl.len) || state.length) bits.push(plays.toFixed(2) + ' s');
    spanEl.firstChild.textContent = bits.join(' · ');
    labelMarks();
    if (mapDocked || ex) drawTlWave();
  }
  function onSpanDbl() {
    let i = state.selected;
    let f = kfx(i);
    if (!f) return;
    if (f.sx && kfOwnKey(i)) { kfSet(i, { sx: 0 }); afterKeyShape(i, 'Key ' + keyLabel(i) + ' · stretch off'); }
    else if (f.len) { kfSet(i, { len: 0 }); afterKeyShape(i, 'Key ' + keyLabel(i) + ' · its own end is off · it follows Sound again'); }
    else if (f.st && kfOwnKey(i)) { kfSet(i, { st: 0 }); afterKeyShape(i, 'Key ' + keyLabel(i) + ' · pitch back to normal'); }
  }

  // Scroll on the selected key's block (or pinch on a trackpad): stretch it.
  // It rests at ×1 on the way past, so "as recorded" is easy to find again.
  let wheelAcc = { i: -1, at: 0, v: 0 };
  let wheelTimer = 0;
  let wheelZoomAt = 0;
  function onTimelineWheel(e) {
    let i = state.selected;
    let mult = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    let dy = e.deltaY * mult, dx = e.deltaX * mult;
    if ((!dy && !dx) || !state.duration) return;
    // Pinch on a trackpad, or Ctrl/⌘ + scroll: zoom in or out where you point.
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      hideHover();
      zoomAt(tlView.z * Math.exp(-dy * 0.01), timeFromPointer(e).frac);
      return;
    }
    // Sideways (or Shift + scroll) while zoomed: slide along the sound.
    if (!mapFull() && (Math.abs(dx) > Math.abs(dy) || e.shiftKey)) {
      e.preventDefault();
      let d = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      setView(tlView.z, tlView.o + d / Math.max(1, dom.tlTrack.clientWidth) / tlView.z);
      return;
    }
    if (!dy) return;
    // On the selected key's block (a thin one has some slack) it stretches; anywhere else it zooms.
    let onSel = false;
    if (spanEl && !spanEl.hidden) {
      let r = spanEl.getBoundingClientRect();
      let slack = Math.max(0, 16 - r.width / 2);
      onSel = e.clientX >= r.left - slack && e.clientX <= r.right + slack;
    }
    // One scroll does one thing, even if the block shrinks away from (or zooms in under) the pointer.
    let wt = Date.now();
    if (wheelAcc.i === i && wt - wheelAcc.at < 400) onSel = true;
    else if (wt - wheelZoomAt < 400) onSel = false;
    if (!onSel || !kfOwnKey(i)) {
      if (dy > 0 && mapFull()) return;             // already the whole sound: let the page scroll
      e.preventDefault();
      wheelZoomAt = wt;
      hideHover();
      zoomAt(tlView.z * Math.exp(-dy * 0.0025), timeFromPointer(e).frac);
      return;
    }
    e.preventDefault();
    hideHover();
    let t = Date.now();
    let f = kfx(i);
    if (wheelAcc.i !== i || t - wheelAcc.at > 500) wheelAcc.v = Math.log(f && f.sx ? f.sx : 1);
    wheelAcc.i = i;
    wheelAcc.at = t;
    wheelAcc.v = clamp(wheelAcc.v - dy * 0.0012, Math.log(SX_MIN), Math.log(SX_MAX));
    setStretch(i, Math.abs(wheelAcc.v) < 0.035 ? 1 : Math.exp(wheelAcc.v));
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(function () { afterKeyShape(i, null); }, 280);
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
    if (state.take) { renderLayersSoon(); saveLayeredBeat(); }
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
    if (mo.out && !demoEngine) mo.out.note(index, down, 100);
  }

  /* ---------- MIDI out (@samppl/audio-engine/src/midiout.js) ----------
     The chip in the metronome: off -> each MIDI output -> off. Keys go out as
     notes (36 + key) whenever they light up (played, replayed or looped), and
     a clock with Start/Stop follows the tempo while anything plays. */
  const MO_KEY = 'samppl_midiout_v1';
  const mo = { mod: null, out: null, name: '', playing: false, bpm: 0, watch: 0 };
  function moBpm() {
    let t = state.take;
    if ((loop.on || replay.on) && t && t.drums && t.drums.bpm) return t.drums.bpm;
    return metro.bpm || 100;
  }
  function moPlaying() { return !!(loop.on || replay.on || metro.on || groove.on); }
  function moWatch() {
    if (!mo.out) return;
    let on = moPlaying(), bpm = moBpm();
    if (on && !mo.playing) {
      // Beat 1 is where the loop starts, when one is starting.
      let at = 0;
      if (loop.on && au.ctx) at = performance.now() + Math.max(0, (loop.startCtx - au.ctx.currentTime) * 1000);
      mo.out.startClock(bpm, at);
    } else if (!on && mo.playing) {
      mo.out.stopClock();
      mo.out.allOff();
    } else if (on && bpm !== mo.bpm) mo.out.setBpm(bpm);
    mo.playing = on;
    mo.bpm = bpm;
  }
  function renderMidiOut() {
    if (!dom.metroMidi) return;
    dom.metroMidi.setAttribute('aria-pressed', mo.out ? 'true' : 'false');
    dom.metroMidi.textContent = 'MIDI out · ' + (mo.out ? (mo.name.length > 16 ? mo.name.slice(0, 15) + '…' : mo.name) : 'off');
  }
  async function cycleMidiOut() {
    try { mo.mod = mo.mod || await loadMod('midiout'); } catch (err) { toast("Couldn't load MIDI out", 'error'); return; }
    if (!mo.mod.supported()) { toast('MIDI out works in Chrome, Edge and Firefox. Safari has no Web MIDI', 'warn', 6000); return; }
    let dev = mo.dev || (mo.dev = mo.mod.createMidiOut());
    let outs;
    try { outs = await dev.open(); } catch (err) { toast('Allow MIDI to send your keys to other apps', 'warn'); return; }
    if (!outs.length) { toast('No MIDI outputs found · on Windows add loopMIDI, on a Mac turn on the IAC Driver', 'warn', 8000); return; }
    let k = mo.out ? outs.findIndex(function (o) { return o.name === mo.name; }) : -1;
    let nxt = outs[k + 1];
    if (!nxt) {
      dev.close();
      mo.out = null; mo.name = ''; mo.playing = false;
      clearInterval(mo.watch);
      try { localStorage.removeItem(MO_KEY); } catch (err) { /* ignore */ }
      toast('MIDI out off');
    } else {
      dev.stopClock(true);
      let got = dev.select(nxt.id);
      mo.out = got ? dev : null;
      mo.name = got ? got.name : '';
      mo.playing = false;
      clearInterval(mo.watch);
      if (mo.out) {
        mo.watch = setInterval(moWatch, 50);
        try { localStorage.setItem(MO_KEY, mo.name); } catch (err) { /* ignore */ }
        toast('Keys and clock go to ' + mo.name + ' · key 1 = C1 (note 36)', 'ok', 5000);
      }
    }
    renderMidiOut();
  }

  /* ---------- Ableton Link (features/link.js + bridge/samppl-link.mjs) ----------
     The Link chip: the session's tempo becomes samppl's, the click and drums
     start on the session's next bar, and a tempo you set here goes back to
     the session. Timing only: the helper never sees any audio. */
  const lk = { conn: null, bpmSent: 0 };
  function renderLink() {
    if (!dom.metroLink) return;
    let st = lk.conn && lk.conn.state;
    dom.metroLink.setAttribute('aria-pressed', lk.conn ? 'true' : 'false');
    dom.metroLink.textContent = !lk.conn ? 'Link · off'
      : st && st.up ? 'Link · ' + st.peers + (st.peers === 1 ? ' app' : ' apps')
        : 'Link · no Carabiner';
  }
  function onLinkState(st) {
    if (st.up && st.bpm >= 40 && st.bpm <= 220 && Math.abs(st.bpm - metro.bpm) > 0.005) {
      metro.bpm = Math.round(st.bpm * 100) / 100;
      // A running clock keeps its bar line: re-anchor the step grid.
      renderMetro();
    }
    renderLink();
  }
  async function toggleLink() {
    if (lk.conn) {
      lk.conn.close();
      lk.conn = null;
      renderLink();
      toast('Link off');
      return;
    }
    let mod;
    try { mod = await loadMod('link'); } catch (err) { toast("Couldn't load Link", 'error'); return; }
    let conn = mod.connectLink(onLinkState);
    let ok = await Promise.race([conn.ready, new Promise(function (r) { setTimeout(function () { r(false); }, 2500); })]);
    if (!ok) {
      conn.close();
      toast('Link needs the samppl Link helper running on this computer (Chrome or Edge) · see bridge/README in the samppl download', 'warn', 9000);
      return;
    }
    lk.conn = conn;
    renderLink();
    toast(conn.state.up ? 'Linked · ' + round(conn.state.bpm, 1) + ' BPM' : 'Helper found · start Carabiner to join Link', conn.state.up ? 'ok' : 'warn', 5000);
  }
  // AudioContext time at which the Link session's next bar is *heard*, or 0
  // when not linked. Link lines up what comes out of the speakers, so the
  // output latency comes off (getOutputTimestamp maps the two clocks).
  function linkBarAt(ctx) {
    if (!lk.conn || !ctx) return 0;
    let s = lk.conn.toNextBar(4);
    if (s === null) return 0;
    let perfBar = performance.now() + s * 1000;
    let ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    let at = ts && ts.performanceTime ? ts.contextTime + (perfBar - ts.performanceTime) / 1000 : ctx.currentTime + s;
    while (at < ctx.currentTime + 0.03) at += 4 * 60 / lk.conn.state.bpm;
    return at;
  }

  // Playheads: one dot per sounding voice, riding the song timeline.
  // Moved with a transform (frac of the map's moving layer, in px) rather than
  // `left`: they move every frame, and `left` would make the page lay out again each time.
  function placeHead(head, frac, color) {
    if (head.__c !== color) { head.__c = color; head.style.setProperty('--c', color); }
    head.style.transform = 'translateX(' + (frac * trackW() * tlView.z).toFixed(2) + 'px)';
  }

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
      placeHead(head, clamp(t / state.duration, 0, 1), padColor(s.activePad));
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
    if (activeKind === 'au' && au.analysis && !starterMode && !state.take && !state.times.some(function (t, i) { return isMoved(i); })) {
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
    renderSkip();
    dom.recBtn.setAttribute('data-tip', status === 'idle' && state.take ? 'Record a fresh beat with these pads' : 'Record your pads · Enter');
    dom.recBtn.classList.toggle('is-armed', status === 'armed');
    dom.recBtn.classList.toggle('is-rec', status === 'rec');
    dom.recBtn.setAttribute('aria-pressed', status === 'idle' ? 'false' : 'true');
    if (status === 'armed') dom.recLabel.textContent = 'Press a key…';
    else if (status === 'rec') renderRecClock();
    else dom.recLabel.textContent = state.take ? 'New beat' : 'Record';

    let hasTake = !!state.take && status === 'idle';
    dom.takeBar.hidden = !hasTake;
    dom.recBtn.hidden = loop.overdub;
    dom.viewNotes.textContent = hasTake && pianoMode ? 'Tracks' : 'Piano roll';
    if (hasTake) {
      let looping = typeof loop !== 'undefined' && loop.on;
      let layering = looping && loop.overdub;
      dom.takeLen.textContent = ((state.take.loopMs || state.take.ms) / 1000).toFixed(1) + 's';
      dom.takePlayLabel.textContent = layering ? 'Stop' : (replay.on ? 'Stop' : state.take.loop ? 'Play loop' : 'Play');
      dom.takePlay.classList.toggle('is-playing', replay.on || looping);
      if (dom.takeLayerLabel) dom.takeLayerLabel.textContent = layering ? 'Done' : (laneAuto ? '+ Track' : 'Record T' + laneSel);
      if (dom.takeLayer) {
        dom.takeLayer.classList.toggle('is-on', layering);
        dom.takeLayer.setAttribute('data-tip', layering ? 'Finish recording this track' : laneAuto ? 'Loop this beat and record a new track' : 'Record on track ' + laneSel);
      }
      if (dom.takeUndo) dom.takeUndo.hidden = !layering;
      dom.takeBar.classList.toggle('is-looping', looping);
    }
    dom.shareLabel.textContent = 'Share';
    document.body.classList.toggle('is-recording', status === 'rec');
    refreshDesk();
    syncTrackPanel();
    syncPlayhead();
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
    let frac = x / Math.max(1, rect.width);
    return { time: srcDuration() * (tlView.o + frac / tlView.z), x: x, width: rect.width, frac: frac };
  }

  /* Zooming the key map. Pinch (trackpad or two fingers) or Ctrl/⌘ + scroll
     zooms in where you point; scroll sideways to slide along. Tapping a key
     too thin to grab zooms in on it. "Whole sound" zooms back out. */
  const tlView = { z: 1, o: 0 };   // zoom, and where the view starts (fraction of the sound)
  let mapEnd = 1;                  // where the map ends: 1 = the sound's end, more when a stretched block runs past it
  function mapFull() { return tlView.z * mapEnd <= 1.01; }
  let tlViewFor = '';
  let tlInner = null;
  function tlLayer() {
    if (!tlInner) { tlInner = el('div', 'tl-inner'); dom.tlTrack.appendChild(tlInner); }
    return tlInner;
  }

  /* Where the key map lives. For your own sound it IS the big screen; a song
     has its video there, so its map stays in the card. One map, moved. */
  let mapDocked = false;
  function dockMap(on) {
    if (!dom.tlMap || !dom.mapSlot || on === mapDocked) return;
    mapDocked = on;
    if (on) dom.mapSlot.appendChild(dom.tlMap);
    else dom.timeline.appendChild(dom.tlMap);
    document.body.classList.toggle('map-docked', on);
    overKey = '';
    setView(tlView.z, tlView.o);
  }

  function tlMaxZoom() { return Math.max(1, (srcDuration() || 1) / 1.5); }
  let glideRaf = 0;
  function setView(z, o, gliding) {
    if (!gliding) { cancelAnimationFrame(glideRaf); glideRaf = 0; }
    z = clamp(z, 1 / mapEnd, tlMaxZoom());
    o = clamp(o, 0, Math.max(0, mapEnd - 1 / z));
    tlView.z = z;
    tlView.o = o;
    let L = tlLayer();
    L.style.width = (z * 100) + '%';
    L.style.left = (-o * z * 100) + '%';
    let dur = srcDuration();
    let zoomed = !mapFull();
    if (dom.tlStart) dom.tlStart.textContent = formatTime(o * dur, zoomed ? 1 : 0);
    dom.tlEnd.textContent = formatTime((o + 1 / z) * dur, zoomed ? 1 : 0);
    if (dom.tlFit) dom.tlFit.hidden = !zoomed;
    if (dom.tlWin) { dom.tlWin.style.left = (o / mapEnd * 100) + '%'; dom.tlWin.style.width = (100 / z / mapEnd) + '%'; }
    dom.tlMap.classList.toggle('is-zoomed', zoomed);
    drawTlWave();
    if (spanEl) renderSpan(); else labelMarks();
  }
  // Moves the view there smoothly, so you can see where it went.
  function glideView(z, o) {
    if (reducedMotion() || document.hidden) { setView(z, o); return; }
    z = clamp(z, 1 / mapEnd, tlMaxZoom());
    o = clamp(o, 0, Math.max(0, mapEnd - 1 / z));
    cancelAnimationFrame(glideRaf);
    let z0 = tlView.z, a0 = tlView.o, b0 = a0 + 1 / z0, b1 = o + 1 / z, t0 = now();
    let step = function () {
      let k = clamp((now() - t0) / 240, 0, 1);
      let e = 1 - Math.pow(1 - k, 3);
      let a = a0 + (o - a0) * e, b = b0 + (b1 - b0) * e;
      setView(k === 1 ? z : 1 / Math.max(1e-6, b - a), k === 1 ? o : a, true);
      glideRaf = k < 1 ? requestAnimationFrame(step) : 0;
    };
    glideRaf = requestAnimationFrame(step);
  }
  // Zoom to z, keeping the spot at frac (0..1 across the track) under the pointer.
  function zoomAt(z, frac) {
    let at = tlView.o + frac / tlView.z;
    let nz = clamp(z, 1 / mapEnd, tlMaxZoom());
    setView(nz, at - frac / nz);
  }
  function zoomToKey(i) {
    let dur = srcDuration();
    if (!dur) return;
    let len = shownLen(i);
    let z = clamp(dur / Math.max(3, len * 5), 1, tlMaxZoom());
    glideView(z, (keyTime(i) + len / 2) / dur - 0.5 / z);
  }
  function keepKeyInView(i) {
    if (mapFull() || drag || (state.padSrc[i] || 0) !== tlSrc) return;
    let dur = srcDuration();
    if (!dur) return;
    let a = keyTime(i) / dur, b = (keyTime(i) + shownLen(i)) / dur;
    // A chop longer than the view only needs its start on screen.
    if (a >= tlView.o && Math.min(b, a + 0.5 / tlView.z) <= tlView.o + 1 / tlView.z) return;
    glideView(tlView.z, Math.min((a + b) / 2 - 0.5 / tlView.z, a - 0.08 / tlView.z));
  }

  // A stretch that runs out of view: step back until the whole block shows.
  function showWholeBlock(i) {
    let dur = srcDuration();
    if (mapFull() || drag || !dur || i !== state.selected || (state.padSrc[i] || 0) !== tlSrc || sxOf(i) === 1) return;
    let a = keyTime(i) / dur, len = shownLen(i) / dur;
    if (a >= tlView.o && a + len <= tlView.o + 1 / tlView.z) return;
    let z = Math.min(tlView.z, 1 / (len * 1.2));
    glideView(z, a - (1 / z - len) / 2);
  }

  /* Key letters above the map: the selected key's always, the others wherever
     they fit without touching. Labels at the very edge lean inwards. */
  // The map's width, kept current by the map's ResizeObserver (read on every key press).
  // -1 = not measured yet. A hidden map caches 0 too; the observer updates it once it shows.
  let trackWidth = -1;
  function trackW() {
    if (trackWidth < 0 || !window.ResizeObserver) trackWidth = exactWidth(dom.tlTrack);
    return trackWidth;
  }
  // The map's inner width to the fraction of a pixel (clientWidth rounds, and zoom multiplies the error).
  function exactWidth(e) {
    let s = getComputedStyle(e);
    return Math.max(0, e.getBoundingClientRect().width - (parseFloat(s.borderLeftWidth) || 0) - (parseFloat(s.borderRightWidth) || 0));
  }
  // A block tag's width by its text: measured once per text, not on every key press.
  const tagWidths = new Map();
  function tagWidth() {
    let t = spanEl.firstChild.textContent;
    let w = tagWidths.get(t);
    if (w === undefined || !w) {
      w = spanEl.firstChild.offsetWidth;
      if (tagWidths.size > 300) tagWidths.clear();
      if (w) tagWidths.set(t, w);
    }
    return w;
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { tagWidths.clear(); });
  function labelMarks() {
    let w = trackW(), dur = srcDuration();
    if (!w || !dur) return;
    let xOf = function (i) { return (keyTime(i) / dur - tlView.o) * tlView.z * w; };
    let half = mapDocked ? 8 : 7;
    let sel = state.selected;
    let taken = [];
    // Keys behind a stretched block: their part of the wave isn't showing, so they step out.
    let B = selBlock();
    let hid = function (i) { let t = keyTime(i); return !!B && B.sx !== 1 && t > B.a && t < B.a + B.len * B.sx; };
    if (markEls[sel]) {
      markEls[sel].classList.remove('is-covered');
      let x = xOf(sel);
      let lean = x >= -2 && x <= w + 2 ? clamp(x, 13, w - 13) - x : 0;
      markEls[sel].style.setProperty('--lean', lean + 'px');
      let tagW = spanEl && !spanEl.hidden ? tagWidth() : 0;
      let flip = x + lean + 20 + tagW > w;
      if (spanEl) {
        spanEl.classList.toggle('is-flip', flip);
        spanEl.style.setProperty('--lean', lean + 'px');
      }
      taken.push(flip ? [x + lean - 20 - tagW, x + lean + 13] : [x + lean - 13, x + lean + 20 + tagW]);
    }
    Object.keys(markEls).map(Number).filter(function (i) { return i !== sel; })
      .sort(function (a, b) { return keyTime(a) - keyTime(b); })
      .forEach(function (i) {
        let x = xOf(i);
        let lean = clamp(x, half, w - half) - x;
        let a = x + lean - half, b = x + lean + half;
        let cov = hid(i);
        markEls[i].classList.toggle('is-covered', cov);
        let ok = !cov && x >= -1 && x <= w + 1 && !taken.some(function (r) { return a < r[1] && b > r[0]; });
        markEls[i].classList.toggle('has-label', ok);
        if (ok) { taken.push([a, b]); markEls[i].style.setProperty('--lean', lean + 'px'); }
      });
    if (markEls[sel]) markEls[sel].classList.remove('has-label');
  }

  /* The strip under the big wave: slide its window along, pull the edges to
     zoom. Zoomed out, sweep across the part you want (or tap it). */
  let overDrag = null;
  function bindOverview() {
    let bar = dom.tlOver;
    if (!bar) return;
    let fracOf = function (e) { let r = bar.getBoundingClientRect(); return clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1) * mapEnd; };
    bar.addEventListener('pointerdown', function (e) {
      if (!state.duration || overDrag || (e.button !== undefined && e.button !== 0)) return;
      e.preventDefault();
      bar.removeAttribute('data-tip');         // found it: from here the tip would only cover the wave
      let f = fracOf(e), r = dom.tlWin.getBoundingClientRect();
      let a = tlView.o, b = tlView.o + 1 / tlView.z;
      let mode = 'slide';
      if (Math.abs(e.clientX - r.left) <= 9) mode = 'left';
      else if (Math.abs(e.clientX - r.right) <= 9) mode = 'right';
      else if (mapFull()) mode = 'sweep';
      else if (f < a || f > b) { let half = (b - a) / 2; setView(tlView.z, f - half); a = tlView.o; b = a + 1 / tlView.z; }
      overDrag = { id: e.pointerId, mode: mode, f0: f, a: a, b: b, moved: false };
      bar.classList.toggle('is-pulling', mode === 'left' || mode === 'right');
      bar.classList.add('is-active');
      try { bar.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    bar.addEventListener('pointermove', function (e) {
      let d = overDrag;
      if (!d || e.pointerId !== d.id) return;
      let f = fracOf(e), min = 1 / tlMaxZoom();
      if (Math.abs(f - d.f0) * bar.clientWidth > 3) d.moved = true;
      if (!d.moved) return;
      let a = d.a, b = d.b;
      if (d.mode === 'left') a = clamp(f, 0, b - min);
      else if (d.mode === 'right') b = clamp(f, a + min, mapEnd);
      else if (d.mode === 'sweep') { a = Math.min(f, d.f0); b = Math.max(f, d.f0, a + min); }
      else { setView(tlView.z, d.a + f - d.f0); return; }
      setView(1 / (b - a), a);
    });
    let done = function (e) {
      let d = overDrag;
      if (!d || e.pointerId !== d.id) return;
      overDrag = null;
      bar.classList.remove('is-active', 'is-pulling');
      if (!d.moved && d.mode === 'sweep' && e.type === 'pointerup') { let z = Math.min(5, tlMaxZoom()); glideView(z, d.f0 - 0.5 / z); }
    };
    bar.addEventListener('pointerup', done);
    bar.addEventListener('pointercancel', done);
    bar.addEventListener('wheel', function (e) {
      let dy = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      if (!dy || !state.duration || (dy > 0 && mapFull())) return;
      e.preventDefault();
      zoomAt(tlView.z * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0025)), 0.5);
    }, { passive: false });
    if (window.ResizeObserver) new ResizeObserver(function () {
      trackWidth = exactWidth(dom.tlTrack);
      drawTlWave();
      if (spanEl) renderSpan(); else labelMarks();      // the block's thin/wide look depends on the width
    }).observe(dom.tlTrack);
  }

  // The key whose chop (its start to where it stops) is at this time on the map, or -1.
  // Where chops overlap, the one that starts latest wins: it's the one on top.
  function chopAt(time) {
    let best = -1, bestT = -1;
    let B = selBlock();
    if (B && B.sx !== 1 && time >= B.a && time <= B.a + B.len * B.sx) return B.i;
    activeList().forEach(function (k) {
      if ((state.padSrc[k] || 0) !== tlSrc) return;
      let t0 = keyTime(k);
      if (t0 > time || t0 < bestT) return;
      let len = chopLenOf(k);
      if (B && k === B.i && B.sx !== 1) return;
      if (time <= t0 + len) { best = k; bestT = t0; }
    });
    return best;
  }

  // Hovering the map shows the chop you'd grab (or scroll to stretch).
  let hoverEl = null;
  function hideHover() { if (hoverEl) hoverEl.hidden = true; }
  function onTimelineHover(event) {
    if (drag || event.pointerType === 'touch' || !state.duration) { if (!drag) hideHover(); return; }
    let k = chopAt(timeFromPointer(event).time);
    if (k === -1 || k === state.selected) { hideHover(); return; }
    if (!hoverEl) {
      hoverEl = el('div', 'tl-hover');
      tlLayer().appendChild(hoverEl);
    }
    let ex = extraOf(k);
    let dur = ex ? ex.buffer.duration : state.duration;
    let t0 = keyTime(k);
    let len = Math.min(chopLenOf(k), dur - t0);
    hoverEl.style.left = (t0 / dur * 100) + '%';
    hoverEl.style.width = (len / dur * 100) + '%';
    hoverEl.style.setProperty('--c', padColor(k));
    hoverEl.setAttribute('data-key', keyLabel(k));
    hoverEl.hidden = false;
  }

  let lastSpanDown = { i: -1, at: 0, x: 0 };
  const tlPtrs = new Map();   // fingers on the key map: pointerId -> clientX
  function onTimelineDown(event) {
    if (!state.duration) return;
    tlPtrs.set(event.pointerId, event.clientX);
    // A second finger. Started on your own key's block: pinch stretches it.
    // Anywhere else: pinch zooms the map and sliding moves along it.
    if (tlPtrs.size === 2) {
      let xs = Array.from(tlPtrs.values());
      let onSel = !!(drag && drag.onSpan) && kfOwnKey(state.selected);
      // Whatever the first finger started (moving a key) is taken back.
      if (drag && drag.t0 !== undefined && drag.pad !== undefined) movePad(drag.pad, drag.t0, true);
      dom.tlMap.classList.remove('is-dragging', 'is-trimming', 'is-pitching');
      let rect = dom.tlTrack.getBoundingClientRect();
      if (onSel) {
        let f = kfx(state.selected);
        drag = { pad: state.selected, id: -1, mode: 'pinch', d0: Math.max(24, Math.abs(xs[0] - xs[1])), v0: Math.log(f && f.sx ? f.sx : 1) };
      } else {
        let mid = ((xs[0] + xs[1]) / 2 - rect.left) / Math.max(1, rect.width);
        drag = { id: -1, mode: 'zoom', d0: Math.max(24, Math.abs(xs[0] - xs[1])), z0: tlView.z, at: tlView.o + mid / tlView.z };
      }
      try { dom.tlTrack.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
      event.preventDefault();
      return;
    }
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    let hit = timeFromPointer(event);
    // On the selected key's block: its end trims it, the rest moves it as one piece.
    // Hit by position, not by which element is on top (the key's start line sits on its block).
    // A block too thin to have a separate end is all body: a tap on it zooms in.
    let sr = spanEl && !spanEl.hidden ? spanEl.getBoundingClientRect() : null;
    if (sr && event.clientX >= sr.left - 5 && event.clientX <= sr.right + 8) {
      let i = state.selected;
      // A second press on it within a moment (double-click, double-tap): undo its stretch, then its trim.
      let tNow = Date.now();
      if (lastSpanDown.i === i && tNow - lastSpanDown.at < 380 && Math.abs(event.clientX - lastSpanDown.x) < 8) {
        lastSpanDown.at = 0;
        onSpanDbl();
        return;
      }
      lastSpanDown = { i: i, at: tNow, x: event.clientX };
      let end = sr.width >= 18 && event.clientX >= sr.right - 7;
      let f0 = kfx(i);
      drag = { pad: i, id: event.pointerId, mode: end ? 'end' : 'block', grab: hit.time - keyTime(i), moved: false,
        x0: event.clientX, y0: event.clientY, st0: f0 && f0.st ? f0.st : 0, onSpan: true, t0: keyTime(i) };
      try { dom.tlTrack.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
      dom.tlMap.classList.add('is-dragging');
      if (end) dom.tlMap.classList.add('is-trimming');
      return;
    }
    let best = -1;
    let bestDist = 12;
    let dur = srcDuration();
    activeList().forEach(function (i) {
      if ((state.padSrc[i] || 0) !== tlSrc || (markEls[i] && markEls[i].classList.contains('is-covered'))) return;
      let px = (keyTime(i) / dur - tlView.o) * tlView.z * hit.width;
      let dist = Math.abs(px - hit.x) - (i === state.selected ? 4 : 0);
      if (dist < bestDist) { bestDist = dist; best = i; }
    });
    // Inside another key's chop: pick that key up, where you grabbed it.
    let inChop = best === -1 ? chopAt(hit.time) : -1;
    if (inChop !== -1) {
      let sel0 = state.selected;
      selectPad(inChop);
      let fc = kfx(inChop);
      drag = { pad: inChop, id: event.pointerId, mode: 'block', grab: hit.time - keyTime(inChop), moved: false,
        x0: event.clientX, y0: event.clientY, st0: fc && fc.st ? fc.st : 0, t0: keyTime(inChop), sel0: sel0 };
      hideHover();
      try { dom.tlTrack.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
      dom.tlMap.classList.add('is-dragging');
      return;
    }
    if (best === -1 && !mapFull()) {
      drag = { id: event.pointerId, mode: 'empty', x0: event.clientX, o0: tlView.o, at: hit.time };
      try { dom.tlTrack.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
      return;
    }
    let pad = best === -1 ? state.selected : best;
    let sel0 = state.selected;
    selectPad(pad);
    drag = { pad: pad, id: event.pointerId, moved: best === -1, t0: keyTime(pad), sel0: sel0 };
    if (best === -1) movePad(pad, hit.time);
    try { dom.tlTrack.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
    dom.tlMap.classList.add('is-dragging');
  }

  function onTimelineMove(event) {
    if (tlPtrs.has(event.pointerId)) tlPtrs.set(event.pointerId, event.clientX);
    if (!drag) { onTimelineHover(event); return; }
    if (drag.mode === 'zoom') {
      if (tlPtrs.size < 2) return;
      let xs = Array.from(tlPtrs.values());
      let rect = dom.tlTrack.getBoundingClientRect();
      let mid = ((xs[0] + xs[1]) / 2 - rect.left) / Math.max(1, rect.width);
      let z = clamp(drag.z0 * Math.max(8, Math.abs(xs[0] - xs[1])) / drag.d0, 1 / mapEnd, tlMaxZoom());
      setView(z, drag.at - mid / z);
      return;
    }
    if (drag.mode === 'pinch') {
      if (tlPtrs.size < 2) return;
      let xs = Array.from(tlPtrs.values());
      let v = clamp(drag.v0 + Math.log(Math.max(8, Math.abs(xs[0] - xs[1])) / drag.d0), Math.log(SX_MIN), Math.log(SX_MAX));
      setStretch(drag.pad, Math.abs(v) < 0.035 ? 1 : Math.exp(v));
      return;
    }
    if (event.pointerId !== drag.id) return;
    if (drag.mode === 'empty' || drag.mode === 'slide') {
      let dx = event.clientX - drag.x0;
      if (drag.mode === 'empty' && Math.abs(dx) < 5) return;
      drag.mode = 'slide';
      dom.tlMap.classList.add('is-dragging');
      setView(tlView.z, drag.o0 - dx / Math.max(1, dom.tlTrack.clientWidth) / tlView.z);
      return;
    }
    // The block: the first few pixels decide. Sideways moves it; up and down
    // changes its pitch (Tape, own sounds), a semitone every 14 px.
    if (drag.mode === 'block') {
      let dx = event.clientX - drag.x0, dy = event.clientY - drag.y0;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
      drag.mode = kfOwnKey(drag.pad) && Math.abs(dy) > Math.abs(dx) * 1.3 ? 'pitch' : 'move';
      if (drag.mode === 'pitch') dom.tlMap.classList.add('is-pitching');
    }
    if (drag.mode === 'pitch') {
      let st = clamp(drag.st0 + Math.round((drag.y0 - event.clientY) / 14), -KF_MAX_ST, KF_MAX_ST);
      let cur = kfx(drag.pad);
      if ((cur && cur.st ? cur.st : 0) !== st) {
        drag.moved = true;
        kfSet(drag.pad, { st: st });
        afterKeyShape(drag.pad, null);
      }
      return;
    }
    drag.moved = true;
    let t = timeFromPointer(event).time;
    if (drag.mode === 'end') {
      let ex = extraOf(drag.pad);
      let dur = ex ? ex.buffer.duration : state.duration;
      let t0 = keyTime(drag.pad);
      let caps = kfOwnKey(drag.pad) ? (ex ? ex.caps : au.caps) : null;
      let cap = (caps && caps[drag.pad]) || 9.99;
      kfSet(drag.pad, { len: clamp((t - t0) / sxOf(drag.pad), 0.03, Math.min(9.99, cap, dur - t0)) });
      renderPadFx();
      syncEditor();
      return;
    }
    movePad(drag.pad, drag.mode === 'move' ? t - drag.grab : t);
  }

  function onTimelineUp(event) {
    tlPtrs.delete(event.pointerId);
    if (!drag) return;
    if (drag.mode === 'pinch' || drag.mode === 'zoom') {
      if (tlPtrs.size >= 2) return;
      let p = drag.pad;
      let was = drag.mode;
      drag = null;
      tlPtrs.clear();
      if (was === 'pinch') afterKeyShape(p, null);
      return;
    }
    if (event.pointerId !== drag.id) return;
    if (drag.mode === 'empty' || drag.mode === 'slide') {
      let d = drag;
      drag = null;
      dom.tlMap.classList.remove('is-dragging');
      if (d.mode === 'empty') { movePad(state.selected, d.at); commitPad(state.selected); hearKey(state.selected); }
      return;
    }
    let pad = drag.pad;
    let moved = drag.moved;
    let mode = drag.mode;
    drag = null;
    dom.tlMap.classList.remove('is-dragging', 'is-trimming', 'is-pitching');
    if (mode === 'end') { if (moved) afterKeyShape(pad, null); else hearKey(pad); return; }
    if (mode === 'pitch') {
      let st = (kfx(pad) && kfx(pad).st) || 0;
      if (moved) toast('Key ' + keyLabel(pad) + ' · pitch ' + (st > 0 ? '+' : st < 0 ? '−' : '') + Math.abs(st) + (st ? ' · double-click to reset' : ''));
      return;
    }
    if (moved) commitPad(pad);
    hearKey(pad);
    if (mode === 'block' && spanEl && spanEl.getBoundingClientRect().width < 18) zoomToKey(pad);
  }

  // The browser took the touch over to scroll the page: put back whatever it had started.
  function onTimelineCancel(event) {
    tlPtrs.delete(event.pointerId);
    let d = drag;
    if (!d || (d.id !== -1 && d.id !== event.pointerId)) return;
    drag = null;
    tlPtrs.clear();
    dom.tlMap.classList.remove('is-dragging', 'is-trimming', 'is-pitching');
    if (d.mode === 'pinch') afterKeyShape(d.pad, null);
    else if (d.mode === 'end' || d.mode === 'pitch') saveSoon();
    else if (d.pad !== undefined && d.t0 !== undefined && d.moved) movePad(d.pad, d.t0, true);
    // A scroll that began on the map leaves the selection where it was, too.
    if (d.sel0 !== undefined && d.sel0 !== state.selected) selectPad(d.sel0);
  }

  // exact: put a key back where it was (an undone drag), without snapping it to a nearby hit.
  function movePad(index, time, exact) {
    let ex = extraOf(index);
    let dur = ex ? ex.buffer.duration : state.duration;
    if (!exact) time = ex ? auSnapTime(time, ex.analysis) : (activeKind === 'au' ? auSnapTime(time) : time);
    let t = round(clamp(time, 0, Math.max(0, dur - 0.2)), ex || activeKind === 'au' ? 3 : 2);
    if (ex) ex.times[index] = t; else state.times[index] = t;
    let pct = dur ? (t / dur * 100) : 0;
    if (markEls[index]) markEls[index].style.left = pct + '%';
    if (padEls[index]) padEls[index].pos.style.left = pct + '%';
    syncEditor();
  }

  function commitPad(index) {
    if (state.take) { renderLayersSoon(); saveLayeredBeat(); }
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

  // Reserve space for work that exists only on this device before caching
  // account copies. A full account must never evict a local recording.
  function libraryCache(list) {
    let remaining = Math.max(0, CONFIG.BEATS_MAX - list.filter(b => !b.synced).length);
    return list.filter(b => !b.synced || remaining-- > 0);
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

  /* ---------- the weekly flip goal ----------
     Three finished samppls a week, and a run of weeks you hit it. A missed
     week spends your one freeze instead of breaking the run; hitting the goal
     earns it back. Weekly, not daily: making music isn't an every-day thing,
     and a daily streak punishes the days off it needs. Kept in this browser. */
  const WEEK_KEY = 'samppl_week_v1';
  const WEEK_GOAL = 3;
  function weekStart(ms) {
    let d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));   // Monday
    return d.getTime();
  }
  function readWeek() {
    let w = null;
    try { w = JSON.parse(localStorage.getItem(WEEK_KEY) || 'null'); } catch (err) { w = null; }
    if (!w || typeof w.wk !== 'number') w = { wk: weekStart(Date.now()), n: 0, run: 0, freeze: 1 };
    let cur = weekStart(Date.now());
    if (w.wk < cur) {
      // Weeks that ended: the last one counts if its goal was hit; each one missed spends the freeze or ends the run.
      let missed = Math.round((cur - w.wk) / (7 * 864e5)) - (w.n >= WEEK_GOAL ? 1 : 0);
      for (let k = 0; k < missed && w.run > 0; k++) {
        if (w.freeze > 0) w.freeze -= 1; else w.run = 0;
      }
      w.wk = cur;
      w.n = 0;
    }
    return w;
  }
  function writeWeek(w) { try { localStorage.setItem(WEEK_KEY, JSON.stringify(w)); } catch (err) { /* ignore */ } }
  function weekLine() {
    let w = readWeek();
    let line = Math.min(w.n, WEEK_GOAL) + ' of ' + WEEK_GOAL + ' this week';
    if (w.run > 1) line += ' · ' + w.run + '-week run';
    return line;
  }
  function weekTick() {
    let w = readWeek();
    w.n += 1;
    if (w.n === WEEK_GOAL) {
      w.run += 1;
      w.freeze = 1;
    }
    writeWeek(w);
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
    let kf = kfEncode();
    if (kf) beat.kf = kf;   // Tape / Reverse / Trim on your own sound's keys
    let fxc = shapeCode(state.fx);
    if (fxc) beat.fx = fxc;   // Shape: Colour / Era / Space
    if (Object.keys(mix).length) beat.mx = cleanMix(mix);
    if (take === state.take) { let st = beatStruct(take); if (st) beat.st = st; }
    if (extras.length) {
      // Which sound each key plays, and the extra sounds (ids, titles, key times).
      beat.ps = state.padSrc.slice();
      beat.xs = extras.map(function (x) {
        let o = { id: x.id, t: x.title, p: x.times.map(function (t) { return round(t, 3); }) };
        if (x.kit) o.x = 1;
        return o;
      });
    }
    let list = libraryCache([beat].concat(readBeats()));
    if (!writeBeats(list)) {
      beatsCache = null;
      toast("Couldn't save — browser storage is full or blocked", 'error');
      return false;
    }
    weekTick();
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
    if (!writeBeats(libraryCache([item].concat(readBeats())))) {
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
      : 'Press <b>Record</b>, play a few pads, then press <b>Stop</b>. Your beat will appear here.';
    dom.beatsStart.textContent = keysMode ? 'Save these keys' : 'Record one now';
    dom.beatList.textContent = '';
    dom.beatsEmpty.hidden = list.length > 0;
    dom.beatList.hidden = list.length === 0;
    let where = signedIn() ? 'synced to @' + auth.user.username : 'saved in this browser';
    let n = list.length;
    let counted = keysMode ? n + (n === 1 ? ' saved layout' : ' saved layouts') : n + (n === 1 ? ' samppl' : ' samppls');
    dom.beatsSub.textContent = n
      ? counted + ' · ' + (keysMode ? where : weekLine())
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
      img.onerror = function () { img.style.visibility = 'hidden'; };   // offline or blocked: the plain tile, not a broken-image mark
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
      take: decodeTake(b.take),
      kf: kfDecode(b.kf),
      mx: cleanMix(b.mx),
      fx: b.fx ? parseShape(b.fx) : null
    };
    if (L.take && b.st) applyBeatStruct(L.take, b.st);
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
    if (isLocalAu(b.videoId) || (b.xs && b.xs.length)) {
      let onKeys = state.videoId === b.videoId && state.duration > 0 && currentBeatId() === b.id && extras.length === (b.xs || []).length &&
        (b.xs || []).every(function (x, i) { return extras[i] && extras[i].id === x.id; }) &&
        (!b.ps || JSON.stringify(b.ps) === JSON.stringify(state.padSrc));
      closeBeats();
      if (onKeys) { shareLink(); return; }
      if (isKeys(b)) loadKeys(b); else loadBeat(b);
      toast('Opened it — tap Share to include the audio', 'ok');
      return;
    }
    let L = beatLayout(b);
    let data = { v: 2, id: L.videoId, t: L.title, n: L.layout, l: L.length, p: L.times.map(function (t) { return round(t, 2); }) };
    if (!isKeys(b)) data.k = b.take;
    if (b.art) data.a = b.art;
    if (b.kf) data.kf = b.kf;
    if (b.fx) data.fx = b.fx;
    if (b.mx) data.mx = cleanMix(b.mx);
    if (b.st) Object.assign(data, b.st);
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
    if (L.take) L.take.beatId = b.id;
    takeHistory = [];
    laneAuto = true;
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
      if (L.take.bpm && !lk.conn) { metro.bpm = L.take.bpm; renderMetro(); }
      kfReset();
      if (L.kf) state.keyFx = L.kf.slice();
      setShape(L.fx || { c: 0, e: '', s: 0 }, true);
      restoreMix(L.mx);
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
  const auth = { on: false, providers: {}, user: null, syncing: false, resync: false, menuOpen: false };

  const AUTH_ERRORS = {
    cancelled: 'Sign-in was cancelled',
    google: "Google sign-in didn't work — try again or use email",
    google_off: "Google sign-in isn't set up yet",
    link_expired: 'That sign-in link expired or was already used — ask for a new one'
  };

  // samppl Wrapped: your year, counted by the Worker (features/wrapped.js draws it).
  async function openWrappedCard() {
    closeMenu();
    if (!signedIn()) { toast('Sign in to see your year', 'warn'); return; }
    let mod, r;
    try { [mod, r] = await Promise.all([loadMod('wrapped'), api('GET', '/api/wrapped')]); } catch (err) { r = null; }
    if (!mod || !r || !r.ok || !r.data) { toast("Couldn't load your year — try again", 'error'); return; }
    mod.openWrapped(r.data, { url: location.origin });
  }

  async function setupAccounts() {
    let params = new URLSearchParams(location.search);
    let justSignedIn = params.get('signed_in') === '1';
    let error = params.get('auth_error');
    let wantsSignIn = params.get('signin') === '1';   // from the landing page's Sign in
    let proBack = params.get('pro');   // back from /api/pro/checkout or the provider
    if (proBack) params.delete('pro');
    if (justSignedIn || error || wantsSignIn || proBack) {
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
    if (proBack) proReturn(proBack, r.data.user);

    // Opened the email link in another tab? Pick the session up on return.
    window.addEventListener('focus', function () {
      if (!auth.user && !dom.authModal.hidden && !dom.authStepSent.hidden) refreshMe();
    });
    window.addEventListener('online', function () { syncBeats(false); });
  }

  // Back from the checkout: the webhook can land a few seconds after the
  // provider sends people back, so look again before saying it worked.
  async function proReturn(what, user) {
    if (what === 'signin') { toast('Sign in first, then get Pro from the account menu', '', 5000); if (!user) openAuth(); return; }
    if (what === 'off') { toast("Pro isn't on sale yet", '', 4000); return; }
    if (what !== 'thanks' || !user) return;
    for (let i = 0; i < 6 && !(auth.user && auth.user.pro); i++) {
      if (i) await new Promise(function (r) { setTimeout(r, 2500); });
      let r = await api('GET', '/api/me');
      if (r.ok && r.data.user) { auth.user = r.data.user; renderAccount(); }
    }
    toast(auth.user && auth.user.pro ? 'Thank you — samppl Pro is on' : 'Payment received — Pro turns on in a minute', '', 5000);
  }

  function goPro() {
    closeMenu();
    if (!auth.user || auth.user.pro) return;
    location.assign('/api/pro/checkout');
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
    if (dom.menuWrapped) {
      dom.menuWrapped.hidden = !auth.user;
      dom.menuWrapped.textContent = 'Your ' + new Date().getUTCFullYear() + ' in samppl';
    }
    if (dom.menuPro) {
      // Only once the owner has set up a checkout (providers.pro).
      dom.menuPro.hidden = !(auth.user && auth.providers.pro);
      dom.menuPro.textContent = auth.user && auth.user.pro ? 'samppl Pro · thank you' : 'Get samppl Pro';
    }
    if (inside) {
      dom.menuAvatar.textContent = name.charAt(0).toUpperCase();
      dom.menuName.textContent = '@' + name;
      dom.menuEmail.textContent = auth.user.email || '';
    }
    if (!dom.beatsSheet.hidden) renderBeats();
  }

  /* --- sync ----------------------------------------------------------- */
  function beatPayload(b) {
    return {
      id: b.id, name: b.name, videoId: b.videoId, title: b.title, layout: b.layout, length: b.length,
      times: b.times, take: b.take, ms: b.ms, hits: b.hits, at: b.at, art: b.art || '', kind: isKeys(b) ? 'keys' : 'beat',
      st: b.st || undefined, kf: b.kf || undefined, fx: b.fx || undefined, mx: b.mx || undefined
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
      let uploads = readBeats().filter(function (b) {
        if (isLocalAu(b.videoId) || (b.xs && b.xs.length)) return false;
        return (!b.owner && !remote[b.id]) || (b.owner === uid && !b.synced);
      });
      let sentAt = new Map(uploads.map(b => [b.id, b.at]));
      let uploaded = [];
      if (uploads.length) {
        let u = await api('PUT', '/api/beats', { beats: uploads.map(beatPayload) });
        if (u.ok && Array.isArray(u.data.saved)) uploaded = u.data.saved;
      }

      if (!auth.user || auth.user.id !== uid) return;
      // Rebuild from the account, keeping anything local that's unsent.
      let current = readBeats();
      let merged = Object.keys(remote).map(function (id) { return remote[id]; });
      current.forEach(function (b) {
        let saved = uploaded.includes(b.id) && b.at === sentAt.get(b.id);
        if (remote[b.id]) {
          // These edits happened after the account snapshot was fetched.
          if (b.owner === uid && (b.synced === false || (b.xs && b.xs.length))) {
            if (saved) b.synced = true;
            merged[merged.indexOf(remote[b.id])] = b;
          }
          return;
        }
        if (b.owner && b.owner !== uid) return;
        if (b.owner === uid && b.synced) return;
        if (saved) { b.synced = true; b.owner = uid; }
        merged.push(b);
      });
      merged.sort(function (a, b) { return b.at - a.at; });
      writeBeats(libraryCache(merged));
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
    if (isLocalAu(beat.videoId) || (beat.xs && beat.xs.length)) return;
    let uid = auth.user.id, sentAt = beat.at;
    let r = await api('PUT', '/api/beats', { beats: [beatPayload(beat)] });
    if (r.status === 401) { lostSession(); return; }
    if (auth.user && auth.user.id === uid && beat.at === sentAt && r.ok && Array.isArray(r.data.saved)) markSynced(r.data.saved);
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

  const demo = { keys: [...document.querySelectorAll('.demo-key')], marks: [...document.querySelectorAll('#demoTl i')] };
  function demoKey(i, on) {
    demo.keys[i]?.classList.toggle('is-on', on);
    demo.marks[i]?.classList.toggle('is-on', on);
  }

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
      document.getElementById('demoHint').textContent = demoFallback
        ? 'Play these lo-fi keys with your keyboard or tap the pads.'
        : 'Now you: hold any key on your keyboard to play the song.';
    }
  }

// Embedded songs can be unavailable by region or blocked by the uploader.
  // Play the same one-shot preview controls with our own synthesized kit.
  let demoFallback = false;
  let buildingDemo = false;
  async function playStarterDemo() {
    if (buildingDemo || (demoFallback && state.duration)) return;
    demoFallback = true;
    buildingDemo = true;
    started = true;
    autoPlayTake = false;
    pendingLayout = null;
    loadToken++;
    clearTimeout(startLoadTimer);
    clearTimeout(pollTimer);
    stopReplay(true);
    state.duration = 0;
    state.take = null;
    state.videoId = STARTER_ID;
    useKind('au');
    setDemoUi('loading');
    document.getElementById('demoThumb').src = '/icon-192.png';
    document.getElementById('demoSongTitle').textContent = 'Lo-fi keys';
    document.getElementById('demoSongSub').textContent = 'samppl starter kit';
    try {
      await loadStarter();
      if (!state.take || !au.buffer) throw new Error('No starter sound');
      placeDemoMarks();
      await ensureDrums().catch(() => {});
      if (au.ctx?.state === 'running') playTake();
      else setDemoUi('idle');
    } catch {
      setDemoUi('idle');
      document.getElementById('demoHint').textContent = 'Couldn’t load the sound. Tap Play to retry.';
    } finally {
      buildingDemo = false;
    }
  }

  async function onDemoPlay() {
    if (demoEngine) {
      if (demoFallback && !state.duration) { playStarterDemo(); return; }
      if (!started || !state.duration || !state.take) return;
      if (replay.on) stopReplay(); else playTake();
      return;
    }
    demoEngine = true;
    noSave = true;
    const context = document.getElementById('demoPlay')?.audioContext;
    if (context) metro.ctx = context;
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
    if (SITE_MODE === 'landing') return;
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
        let line = [];
        if (shareLine.parent) line.push('A remix of ' + (shareLine.parent.by ? '@' + shareLine.parent.by + '\'s' : 'a') + ' samppl' + (shareLine.gen > 2 ? ' · ' + ordinal(shareLine.gen) + ' in the chain' : ''));
        if (shareLine.remixes) line.push(shareLine.remixes + (shareLine.remixes === 1 ? ' remix' : ' remixes') + ' so far');
        if (shareLine.noRemix) line.push(who + ' asked not to remix this one');
        if (line.length) dom.gateSub.textContent += ' ' + line.join(' · ') + '.';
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
    if (dom.gate) {
      dom.gate.hidden = true;
      dom.gate.setAttribute('aria-hidden', 'true');
    }
    document.body.classList.remove('gate-open');
    maybeStart();
  }

  function onGateClick() {

    if (gatePassed) return;
    gatePassed = true;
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
        else if (demoEngine) playStarterDemo();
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
    // A shared Daily grid links to /#daily: open today's board.
    if (location.hash === '#daily') {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (err) { /* ignore */ }
      setTimeout(openDaily, 600);
    }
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
    if (SITE_MODE !== 'landing') dom.gateBtn?.addEventListener('click', onGateClick);
    document.getElementById('demoPlay')?.addEventListener('click', onDemoPlay);
    dom.settingsBtn.addEventListener('click', onSettingsButton);
    dom.menuSignIn.addEventListener('click', function () { openAuth(); });
    dom.menuBeats.addEventListener('click', function () { closeMenu(); openBeats('beats'); });
    if (dom.menuWrapped) dom.menuWrapped.addEventListener('click', openWrappedCard);
    if (dom.menuPro) dom.menuPro.addEventListener('click', goPro);
    dom.menuSignOut.addEventListener('click', signOut);
    if (SITE_MODE !== 'landing') dom.landingSignIn?.addEventListener('click', () => openAuth());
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
    if (SITE_MODE !== 'landing') bindBrandPop();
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
    dom.omniInput.addEventListener('blur', function () { setTimeout(function () { if (!dom.omnibox.contains(document.activeElement)) showSearch(false); }, 160); });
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
    if (dom.skipBtn) dom.skipBtn.addEventListener('click', keepSkip);
    bindKeyRec();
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
    dom.tlTrack.addEventListener('pointercancel', onTimelineCancel);
    bindOverview();
    dom.tlTrack.addEventListener('wheel', onTimelineWheel, { passive: false });
    if (dom.tlFit) dom.tlFit.addEventListener('click', function () { glideView(0, 0); });
    dom.tlTrack.addEventListener('pointerleave', function () { if (!drag) hideHover(); });
    dom.nudgeDown.addEventListener('click', function () { nudge(-0.1); });
    dom.nudgeUp.addEventListener('click', function () { nudge(0.1); });
    dom.captureBtn.addEventListener('click', captureCurrent);
    dom.focusShield.addEventListener('click', reclaimFocus);

    dom.resetKey.addEventListener('click', resetKey);
    dom.resetAll.addEventListener('click', resetAllKeys);
    if (dom.revKey) dom.revKey.addEventListener('click', function () { shapeHeldKey(state.selected, 'rev', false); });
    if (dom.ringKey) dom.ringKey.addEventListener('click', function () { shapeHeldKey(state.selected, 'ring', false); });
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
      if (shape.popOpen && (!t || !t.closest('#shapeWrap'))) closeShapePop();
    });
    bindMetroEvents();
    bindDrumEvents();
    bindShapeEvents();
    bindLayerEvents();
    if (SITE_MODE !== 'landing') bindStudio();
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
    snap: 16,         // 0 = off, 16 = snap taps to 1/16 notes, 8 = to 1/8 notes (on for first-timers)
    snapStr: 100,     // quantize strength: 100 = right on the grid, 60 = "human" (keeps 40% of your own timing)
    swing: 50         // Roger Linn's swing: where every second grid step lands (50 = straight, 66 = triplet)
  };

  /* Swing, the MPC way: every second step of the grid (1/16, or 1/8 with
     Snap 1/8) is pushed late. 50% is straight, 54% loosens, 62% is a lazy
     MPC feel, 66% is a full triplet. It bends the drum loop, Snap to beat,
     Layer's grid and note repeat, all from the one clock. */
  const SWING_STEPS = [50, 54, 58, 62, 66, 70, 75];
  const SWING_NAMES = { 50: 'straight', 54: 'loose', 58: 'lazy', 62: 'MPC', 66: 'triplet', 70: 'heavy', 75: 'drunk' };
  // How late every second step lands, as a share of one step. At 50% the
  // drums keep their own pattern feel, and Snap follows it so taps sit in
  // the groove; any other setting replaces it everywhere. `div` is the grid
  // (16 or 8): the drums' feel is defined on 1/16 steps.
  function swingFrac(div) {
    if (metro.swing && metro.swing !== 50) return 2 * metro.swing / 100 - 1;
    if (groove.on && groove.swingOf && (div || 16) === 16) return groove.swingOf(groove.pattern) || 0;
    return 0;
  }
  function swingOff(sub, div) { return swingFrac(div) * sub; }
  // The nearest point of a swung grid that starts at `anchor` (an on-beat time).
  function swungGridAt(anchor, t, sub, div) {
    let off = swingOff(sub, div);
    let k = Math.floor((t - anchor) / sub);
    let best = anchor, bestD = Infinity;
    for (let j = k - 1; j <= k + 2; j++) {
      let g = anchor + j * sub + ((((j % 2) + 2) % 2) === 1 ? off : 0);
      let d = Math.abs(g - t);
      if (d < bestD) { bestD = d; best = g; }
    }
    return best;
  }
  function stepSwing(dir) {
    let i = SWING_STEPS.indexOf(metro.swing);
    if (i === -1) i = 0;
    i = clamp(i + dir, 0, SWING_STEPS.length - 1);
    setSwing(SWING_STEPS[i], true);
  }
  function setSwing(v, announce) {
    metro.swing = SWING_STEPS.indexOf(v) !== -1 ? v : 50;
    renderMetro();
    saveMetroPrefs();
    if (!announce) return;
    if (metro.swing === 50) { toast('Swing off · the drums keep their own feel'); return; }
    let where = clockOn() ? '' : (metro.snap ? ' · start the drums or the click to hear it' : ' · turn on Snap or the drums to hear it');
    toast('Swing ' + metro.swing + '% · ' + SWING_NAMES[metro.swing] + where);
  }

  /* Drum loop (@samppl/audio-engine/src/groove.js, loaded on first use). It plays on the same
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
        if (saved.str === 60) metro.snapStr = 60;
        if (SWING_STEPS.indexOf(saved.swing) !== -1) metro.swing = saved.swing;
      }
    } catch (err) { /* ignore */ }
  }

  function saveMetroPrefs() {
    try {
      localStorage.setItem(METRO_KEY, JSON.stringify({ bpm: metro.bpm, accent: metro.accent, level: metro.level, snap: metro.snap, str: metro.snapStr, swing: metro.swing }));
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
      if (groove.on && groove.eng) {
        // While a loop plays, its lanes say which groove plays (or none): sections, drops.
        let pid = groove.plan ? groove.plan(metro.nextTime) : groove.pattern;
        if (pid && groove.eng.has(pid)) groove.eng.schedule(pid, s, metro.nextTime, sixteenth, metro.swing !== 50 ? swingFrac(16) : undefined);
      }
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
    startClock(linkBarAt(ctx) || ctx.currentTime + 0.025, 0);   // already running for the drums: the click joins on the next beat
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
    let t = state.take;
    if (activeKind === 'au' && t && t.loop && t.loopMs && n !== takeBpm()) {
      if (loop.overdub || loop.songRec) {
        renderMetro();
        toast('Finish recording before changing tempo');
        return;
      }
      let ratio = takeBpm() / n;
      let length = Math.round(t.loopMs * ratio);
      if (length > CONFIG.REC_MAX_MS || length < 250) {
        renderMetro();
        toast('Choose a tempo that keeps the loop between 0.25 and 60 seconds');
        return;
      }
      let playing = loop.on;
      let song = !!loop.song;
      if (playing) stopReplay(true);
      t.loopMs = t.ms = length;
      for (let e of t.events) {
        e.t = Math.min(length - 1, Math.round(e.t * ratio));
        e.d = Math.max(30, Math.round(e.d * ratio));
      }
      t.bpm = n;
      if (t.drums) t.drums.bpm = n;
      metro.bpm = n;
      saveLayeredBeat();
      saveSoon();
      renderRec();
      renderLayersSoon();
      if (playing) startLoop(false, { song });
    }
    metro.bpm = n;
    updateMixer();
    saveSoon();
    renderMetro();
    saveMetroPrefs();
    if (lk.conn) lk.conn.setBpm(n);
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

  /* A pill's pop-up opens under its button and is nudged sideways just
     enough to stay 12px inside the screen, wherever the button sits. */
  function placePop(pop, wrap) {
    pop.style.right = 'auto';
    pop.style.left = '0';
    let vw = document.documentElement.clientWidth;
    let r = wrap.getBoundingClientRect();
    let w = pop.offsetWidth;
    let left = Math.min(0, vw - 12 - (r.left + w));
    left = Math.max(left, 12 - r.left);
    pop.style.left = Math.round(left) + 'px';
  }

  function openMetroPop() {
    if (!dom.metroPop) return;
    metro.popOpen = true;
    dom.metroPop.hidden = false;
    if (dom.metroWrap) placePop(dom.metroPop, dom.metroWrap);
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
      dom.metroSnap.textContent = 'Snap to beat · ' + (metro.snap ? '1/' + metro.snap + (metro.snapStr < 100 ? ' human' : '') : 'off');
      dom.metroSnap.title = metro.snap ? (metro.snapStr < 100 ? 'Pulls taps most of the way to the beat, keeps some of your feel' : 'Puts every tap right on the beat') : 'Taps land exactly when you play them';
      dom.metroSnap.setAttribute('aria-pressed', metro.snap ? 'true' : 'false');
    }
    if (dom.metroSwing) {
      dom.metroSwing.textContent = 'Swing · ' + (metro.swing === 50 ? 'off' : metro.swing + '%');
      dom.metroSwing.setAttribute('aria-pressed', metro.swing !== 50 ? 'true' : 'false');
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
      // off -> 1/16 -> 1/16 human -> 1/8 -> 1/8 human -> off
      let steps = [[0, 100], [16, 100], [16, 60], [8, 100], [8, 60]];
      let at = steps.findIndex(function (st) { return st[0] === metro.snap && (st[0] === 0 || st[1] === metro.snapStr); });
      let nx = steps[(at + 1) % steps.length];
      metro.snap = nx[0];
      metro.snapStr = nx[1];
      renderMetro();
      saveMetroPrefs();
      if (metro.snap && !clockOn()) toast('Snap works while the metronome or the drums are running');
    });
    if (dom.metroMidi) dom.metroMidi.addEventListener('click', cycleMidiOut);
    if (dom.metroLink) dom.metroLink.addEventListener('click', toggleLink);
    if (dom.metroSwing) dom.metroSwing.addEventListener('click', function () {
      let i = SWING_STEPS.indexOf(metro.swing);
      setSwing(SWING_STEPS[(i + 1) % SWING_STEPS.length], true);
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
        groove.eng = mod.createDrums(ctx, mixer.channel('drums'));
        groove.eng.setVolume(groove.vol);
        groove.swingOf = function (id) {
          let p = (groove.eng.patterns || []).find(function (x) { return x.id === id; });
          return p && p.swing ? p.swing : 0;
        };
        if (!groove.eng.has(groove.pattern)) groove.pattern = 'lofi';
        renderDrums();
        renderLayersSoon();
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
    if (!startClock(opts.at || linkBarAt(ctx) || (ctx ? ctx.currentTime + 0.03 : 0), opts.step || 0)) { groove.on = false; renderDrums(); return false; }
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
    let d = { p: groove.pattern, bpm: metro.bpm, ph: round(ph, 3) };
    if (metro.swing !== 50) d.sw = metro.swing;
    return d;
  }

  // A replay of an own-sound take that starts at AudioContext time `base`.
  function drumsForReplay(take, base) {
    let d = take && take.drums;
    if (!d) { if (groove.on) stopDrums(); return; }
    let wasOn = groove.on && !groove.byReplay;
    if (d.bpm >= 40 && d.bpm <= 220) { metro.bpm = Math.round(d.bpm); renderMetro(); }
    // The take's swing comes back with its drums (not saved as your setting).
    metro.swing = SWING_STEPS.indexOf(d.sw) !== -1 ? d.sw : 50;
    renderMetro();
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
    if (dom.drumWrap) placePop(dom.drumPop, dom.drumWrap);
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
      if (state.take && state.take.loop && activeKind === 'au') {
        if (!state.take.drums) addDrumLane(groove.pattern);
        else {
          state.take.drums.p = groove.pattern;
          state.take.dm = false;
          saveLayeredBeat();
          saveSoon();
          renderLayersSoon();
        }
        saveDrumPrefs();
        renderDrums();
        if (!loop.on) playTake();
        return;
      }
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
     (@samppl/audio-engine/src/starter.js) so the keys play music at once; Upload / Record / Song
     sit in a slim bar on top of it. The first key also starts the drum loop. */
  const STARTER_HINT_KEY = 'samppl_starter_hint';
  let starterMode = false;
  let starterHintOn = false;
  let starterAutoDone = false;

  async function loadStarter(crateId) {
    // A sound opened while the kit renders takes priority.
    let targetId = isCrateId(crateId) ? crateId : STARTER_ID;
    state.videoId = targetId;
    state.duration = 0;
    let tok = ++au.loadTok;
    let ctx = audioCtx();
    if (!ctx) { toast("This browser can't play audio", 'error'); enterEmptyStart(); return; }
    setKeysCharging(true);
    let L = pendingLayout && pendingLayout.videoId === targetId ? pendingLayout : null;
    // A song or another sound picked while the kit renders wins.
    function stale() { return tok !== au.loadTok || state.videoId !== targetId; }
    let kit = null;
    let analysis = null;
    try {
      let mods = await Promise.all([loadMod('groove'), loadMod('starter')]);
      kit = await mods[1].renderStarter(mods[0], 0, targetId);
      if (stale()) return;
      analysis = await auAnalyze(kit.buffer);
    } catch (err) {
      if (stale()) return;
      setKeysCharging(false);
      finishLoader(true);
      toast("Couldn't build the crate — pick a sound instead", 'warn');
      enterEmptyStart();
      return;
    }
    if (stale()) return;
    analysis.bpm = kit.bpm;
    if (kit.names && kit.roles) starterInfo = { times: kit.times.slice(), names: kit.names, roles: kit.roles };
    // The first session opens on a playable example. Never replace a restored
    // layout or a shared beat, and don't start playback or save to the library.
    if (targetId === STARTER_ID && (demoFallback || (!L && !bootFromShare && !explicitOpen && !resumeSong))) {
      let beat = 60000 / kit.bpm;
      let events = [[10, 0, 1.8], [11, 2, 1.5], [12, 4, 1.75], [13, 6, 1.75],
        [20, 0, 0.9, 2], [20, 1.5, 0.4, 2], [21, 2, 0.85, 2], [21, 3.25, 0.5, 2],
        [22, 4, 1, 2], [22, 5.5, 0.35, 2], [23, 6, 1, 2], [23, 7.5, 0.35, 2]]
        .map(function ([i, t, d, l]) { return { i, t: Math.round(t * beat), d: Math.round(d * beat), l: l || 1 }; });
      let ms = Math.round(beat * 8);
      L = { times: kit.times, take: { events, ms, loop: !demoFallback, loopMs: ms, layers: 2,
        drums: { p: kit.groove || 'lofi', bpm: kit.bpm, ph: 0 } } };
      state.selected = 10;
    }
    if (kit.groove) { groove.pattern = kit.groove; renderDrums(); }
    auLoadBuffer(kit.buffer, analysis, { id: targetId, title: kit.title, origin: 'starter', kit: true, layout: L || { times: kit.times } });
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
    if (!starterMode) clearStarterHint(false);
    renderPadNames();
  }

  function showStarterHint() {
    if (!starterMode || !dom.board || state.take) return;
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
    if (!starterMode || state.take || starterAutoDone || !groove.auto || groove.on || replay.on || loop.on) return;
    starterAutoDone = true;
    let ctx = metro.ctx || audioCtx();
    if (ctx) startDrums({ at: ctx.currentTime + 0.005, step: 0 });
  }

  function focusSongSearch() {
    if (!dom.omniInput) return;
    showSearch(true);
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (err) { window.scrollTo(0, 0); }
    dom.omniInput.focus();
    dom.omniInput.select();
  }

  function bindSourceBar() {
    if (!dom.srcBar || SITE_MODE === 'landing') return;
    if (dom.barUpload) dom.barUpload.addEventListener('click', function () { askToAdd = false; if (dom.fileInput) dom.fileInput.click(); });
    if (dom.barRecord) dom.barRecord.addEventListener('click', function () { micToggle(); });
    if (dom.barSong) dom.barSong.addEventListener('click', function () {
      if (dom.omnibox.classList.contains('visible')) showSearch(false); else focusSongSearch();
    });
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

  // Fit the board below the timeline. Ignore small address-bar changes on touch screens.
  let fitVW = 0, fitVH = 0;
  function fitBoard() {
    let root = document.documentElement;
    let board = dom.board || document.getElementById('board');
    if (!board || SITE_MODE === 'landing' || document.body.classList.contains('gate-open')) {
      if (root.style.getPropertyValue('--fit-h')) root.style.removeProperty('--fit-h');
      return;
    }
    let br = board.getBoundingClientRect();
    let below = 26;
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
    if (isCrateId(id)) return;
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
    let up = document.getElementById('srcUpload');
    let mic = document.getElementById('srcRecord');
    let song = document.getElementById('srcSong');
    let resume = document.getElementById('srcResume');
    let beats = document.getElementById('srcBeats');
    if (up) up.addEventListener('click', function () { if (dom.fileInput) dom.fileInput.click(); });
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

  function reducedMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function setKeysCharging(on) {
    chargingSince = on ? (chargingSince || now()) : 0;
    if (!dom.board || SITE_MODE === 'landing') return;
    dom.board.classList.toggle('is-charging', !!on);
    setKeysStatus(on ? 'Getting your keys ready…' : '');
    // Loading is told by the line next to the keys; the chip under the video is for one-off hints.
    if (activeKind !== 'yt' || now() >= videoHoldUntil) setVideoHint('');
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
  // Where the keys are, seen from the video: beside it (16 keys on wide screens) or below.
  function keysArrow() {
    let b = dom.board || document.getElementById('board');
    let v = document.querySelector('.screen');
    if (!b || !v) return '↓';
    return b.getBoundingClientRect().left >= v.getBoundingClientRect().right - 4 ? '→' : '↓';
  }

  // The first few times a song's keys finish loading, say they can be tapped now.
  function showKeysReadyHint() {
    let seen = 0;
    try { seen = parseInt(localStorage.getItem('samppl_keys_ready_hint'), 10) || 0; } catch (err) { return; }
    if (seen >= 3) return;
    try { localStorage.setItem('samppl_keys_ready_hint', String(seen + 1)); } catch (err) { /* ignore */ }
    videoHoldUntil = now() + 2500;
    setVideoHint('Keys ready — tap them ' + keysArrow(), 2500);
  }

  // The user clicked the YouTube video's own play button: point them at the keys.
  function showPlayOnKeysHint() {
    videoHoldUntil = now() + 3000;
    setVideoHint('Just the source — play it on the keys ' + keysArrow(), 3000);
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
    setVideoHint('Almost — keys are loading ' + keysArrow(), 1600);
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

    cacheDom();
    if (SITE_MODE !== 'landing') applyBootState();
    openSongFromHash();
    openFromShareSheet();
    decideEmptyStart();
    bindEvents();
    if (SITE_MODE !== 'landing') bindMic();
    if (SITE_MODE !== 'landing') setupTooltips();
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

  boot();
  if (SITE_MODE === 'landing') onDemoPlay();
}
