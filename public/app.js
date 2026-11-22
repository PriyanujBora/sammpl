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
    LOOKAHEAD_MS: 1300,
    WARM_PARK_MS: 400,
    MAX_LEAD_MS: 600,
    STORAGE_KEY: 'ytkeys_state_v2',
    LEGACY_STORAGE_KEY: 'ytkeys_state_v1',
    HINT_KEY: 'ytkeys_hint_done',
    BEATS_KEY: 'ytkeys_beats_v1',
    BEATS_MAX: 200,
    BASE_PLAYER_VARS: { playsinline: 1, disablekb: 1, rel: 0, modestbranding: 1, iv_load_policy: 3 }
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

  /* ---------------------------------------------------------------------
     STATE
  --------------------------------------------------------------------- */
  const state = {
    videoId: null,
    title: '',
    duration: 0,
    layout: IS_TOUCH ? 16 : 36,
    length: 0,          // 0 = sound lasts as long as the key is held
    times: new Array(36).fill(0),
    origTimes: new Array(36).fill(0), // where each key started (for Reset)
    selected: 0,
    take: null          // { events: [{i, t, d}], ms }
  };

  const slots = [];
  for (let v = 0; v < CONFIG.VOICES; v++) slots.push(makeSlot(v));

  const padWarm = [];
  for (let w = 0; w < 36; w++) padWarm.push({ warmedAt: 0, hits: 0 });
  const warmSession = new Array(36).fill(0);
  let warmTimer = null;
  let lastWarmerVoice = -1;
  let lastHitPad = -1;
  let lastPadHitAt = 0;


  let apiReady = false;
  let playersCreated = false;
  let gatePassed = false;
  let started = false;
  let modalOpen = false;
  let shareInvalid = false;
  let pendingLayout = null;
  let bootFromShare = false;
  let shareBy = null;        // username of whoever shared the link, if signed in
  let autoPlayTake = false;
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
  const replay = { on: false, start: 0, idx: 0, timer: null, events: [], downTimers: [] };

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
      playing: false,
      parkedPad: null,
      parkedTime: 0,
      parkedClean: false,
      recEvent: null,
      unlockTimer: null,
      awaitingUnlock: false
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
  const SC_NOT_USERS = ['discover', 'search', 'you', 'stream', 'charts', 'upload', 'settings', 'pages', 'mobile',
    'messages', 'notifications', 'people', 'tags', 'popular', 'terms-of-use', 'imprint', 'jobs', 'pro', 'artists'];
  const SC_NOT_TRACKS = ['sets', 'tracks', 'likes', 'reposts', 'albums', 'popular-tracks', 'followers', 'following',
    'comments', 'spotlight', 'toptracks'];
  const artCache = {};

  function isSongId(id) { id = String(id || ''); return YT_ID_RE.test(id) || SC_ID_RE.test(id); }
  function kindOf(id) { return SC_ID_RE.test(String(id || '')) ? 'sc' : 'yt'; }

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
  const pools = { yt: [], sc: [] };
  const poolState = { yt: 'idle', sc: 'idle' };
  let activeKind = 'yt';

  function ensurePool(kind) {
    if (poolState[kind] !== 'idle') return;
    poolState[kind] = 'loading';
    if (kind === 'yt') loadYouTubeApi(); else loadSoundCloudApi();
  }

  function useKind(kind) {
    if (kind === activeKind && poolState[kind] !== 'idle') return;
    if (kind !== activeKind) {
      stopReplay(true);
      slots.forEach(function (s) {
        clearSlotTimers(s);
        try { if (s.player) s.player.pauseVideo(); } catch (err) { /* ignore */ }
      });
    }
    activeKind = kind;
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
      createPlayers();
    };
    let tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.async = true;
    tag.onerror = function () {
      toast("Can't reach YouTube — check your connection or ad-blocker", 'error');
    };
    document.head.appendChild(tag);
    setTimeout(function () {
      if (!apiReady) toast("Can't reach YouTube — check your connection or ad-blocker", 'error');
    }, CONFIG.API_TIMEOUT_MS);
  }

  function createPlayers() {
    if (playersCreated) return;
    playersCreated = true;
    for (let i = 0; i < CONFIG.VOICES; i++) createPlayer(i);
  }

  function createPlayer(index) {
    let vars = Object.assign({}, CONFIG.BASE_PLAYER_VARS, { controls: index === 0 ? 1 : 0 });
    let player;
    let startId = kindOf(state.videoId) === 'yt' && state.videoId ? state.videoId : CONFIG.DEFAULT_VIDEO.id;
    try {
      player = new window.YT.Player('player' + index, {
        width: index === 0 ? '100%' : 320,
        height: index === 0 ? '100%' : 180,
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

  function onPlayerReady(index) {
    let slot = slots[index];
    slot.ready = true;
    try { slot.player.setPlaybackQuality('small'); } catch (err) { /* ignore */ }
    if (index === 0) updateTitleFromPlayer();

    if (started) {
      if (state.videoId) {
        try {
          if (index === 0) slot.player.loadVideoById({ videoId: state.videoId });
          else slot.player.cueVideoById({ videoId: state.videoId });
        } catch (err) { /* not ready for commands yet */ }
      }
      unlockSlot(index);
      setTimeout(function () {
        if (slot.activePad === null && slot.ready) parkSlot(index, state.times[activeList()[0]], activeList()[0]);
      }, 750);
    }
    if (gatePassed) maybeStart();
  }

  /* The gate gesture: a muted play warms the decoder, then pause + unmute. */
  function unlockSlot(index) {
    let slot = slots[index];
    if (!slot.player || !slot.ready) return;
    clearTimeout(slot.unlockTimer);
    slot.awaitingUnlock = true;
    try {
      slot.player.mute();
      slot.player.playVideo();
    } catch (err) { /* ignore */ }
    slot.unlockTimer = setTimeout(function () { finishUnlock(index); }, 450);
  }

  function finishUnlock(index) {
    let slot = slots[index];
    if (!slot.awaitingUnlock) return;
    slot.awaitingUnlock = false;
    clearTimeout(slot.unlockTimer);
    slot.unlockTimer = null;
    try {
      if (Date.now() > loadGuardUntil && slot.activePad === null) slot.player.pauseVideo();
      if (!(loadMuted && index === 0)) slot.player.unMute();
      slot.player.setVolume(100);
    } catch (err) { /* ignore */ }
  }

  function onPlayerStateChange(index, event) {
    let slot = slots[index];
    if (!slot) return;
    let PS = (window.YT && window.YT.PlayerState) || { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 };
    if (event.data === PS.PLAYING) {
      let firstPlay = !slot.playing;
      slot.playing = true;
      clearTimeout(slot.blockTimer);
      slot.blockTimer = null;
      if (slot.awaitingUnlock) finishUnlock(index);
      if (slot.activePad !== null && firstPlay) onVoiceSounding(index);
    } else if (event.data === PS.PAUSED) {
      slot.playing = false;
    } else if (event.data === PS.ENDED) {
      slot.playing = false;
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
    try { slot.player.setPlaybackQuality('small'); } catch (err) { /* ignore */ }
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
      // seekTo() on a merely cued player starts playback; re-cue instead.
      if ((playerState === 5 || playerState === -1) && state.videoId) {
        slot.player.cueVideoById({ videoId: state.videoId, startSeconds: target });
      } else {
        slot.player.pauseVideo();
        slot.player.seekTo(target, true);
      }
    } catch (err) { /* ignore */ }
  }

  function parkVoicesInitial(force) {
    let list = activeList();
    for (let i = 0; i < CONFIG.VOICES; i++) {
      let slot = slots[i];
      if (!slot.ready) continue;
      if (force || (slot.activePad === null && !slot.awaitingUnlock)) {
        let padIndex = list[Math.round(i * list.length / CONFIG.VOICES) % list.length];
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
    if (!gatePassed || !started || replay.on) return false;
    if (!state.duration || loadMuted) return false;
    if (document.hidden) return false;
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
      if (i === lastHitPad || parked[i] || warmSession[i] >= 2) return;
      if (pad === -1) { pad = i; return; }
      let a = padWarm[i];
      let b = padWarm[pad];
      if (a.warmedAt < b.warmedAt || (a.warmedAt === b.warmedAt && a.hits > b.hits)) pad = i;
    });
    if (pad === -1) { stopWarmCycle(); return; }

    let voice = -1;
    for (let pass = 0; pass < 2 && voice === -1; pass++) {
      for (let i = 1; i < CONFIG.VOICES; i++) {
        let s = slots[i];
        if (!s.ready || s.failed || s.activePad !== null || s.awaitingUnlock) continue;
        if (pass === 0 && i === lastWarmerVoice) continue;
        voice = i;
        break;
      }
    }
    if (voice === -1 || !canWarm()) { armWarmTimer(); return; }

    parkSlot(voice, state.times[pad], pad);
    padWarm[pad].warmedAt = Date.now();
    warmSession[pad] += 1;
    lastWarmerVoice = voice;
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

  function pickSlot(padIndex, reserved) {
    let usable = usableSlots();
    if (!usable.length) return -1;
    let free = usable.filter(function (s) { return s.activePad === null; });
    // 1. A free voice already parked on this exact spot: no seek needed.
    for (let a = 0; a < free.length; a++) {
      if (free[a].parkedPad === padIndex && free[a].parkedClean &&
          Math.abs(free[a].parkedTime - state.times[padIndex]) < 0.05) return free[a].index;
    }
    // 2. Any free voice (round-robin), avoiding ones reserved for replay.
    for (let k = 0; k < CONFIG.VOICES; k++) {
      let s = slots[(rr + k) % CONFIG.VOICES];
      if (free.indexOf(s) === -1) continue;
      if (reserved && reserved[s.index]) continue;
      rr = (s.index + 1) % CONFIG.VOICES;
      return s.index;
    }
    if (free.length) return free[0].index;
    // 3. Steal: prefer a voice whose key is no longer held, then the oldest.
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
      if (s.pressedAt < slot.pressedAt) stopSlot(s.index);
    });
  }

  /* opts: { source: 'live' | 'replay' | 'preview', held: bool, dur: ms } */
  function press(padIndex, opts) {
    opts = opts || {};
    if (!readyToPlay()) return -1;
    if (padIndex < 0 || padIndex > 35) return -1;
    let source = opts.source || 'live';

    // Replay picks its voice ahead of time (it presses early by that voice's delay).
    let slotIndex = opts.slotIndex !== undefined && slots[opts.slotIndex] && slots[opts.slotIndex].ready &&
      slots[opts.slotIndex].activePad === null ? opts.slotIndex : pickSlot(padIndex, opts.reserved);
    if (slotIndex === -1) { toast('No YouTube voice is available', 'error'); return -1; }
    let slot = slots[slotIndex];

    padWarm[padIndex].hits += 1;
    lastHitPad = padIndex;
    lastPadHitAt = Date.now();
    warmSession.fill(0);
    if (!warmTimer) armWarmTimer();

    // Taking over a voice that was still sounding another pad.
    let previousPad = slot.activePad;
    if (previousPad !== null) closeRecEvent(slot);
    clearSlotTimers(slot);
    if (slot.awaitingUnlock) finishUnlock(slotIndex);

    let time = state.times[padIndex];
    let alreadyThere = slot.parkedClean && slot.parkedPad === padIndex &&
      Math.abs(slot.parkedTime - time) < 0.05;

    slot.activePad = padIndex;
    slot.source = source;
    slot.held = !!opts.held;
    slot.releasePending = false;
    // Replays use the exact heard length; live taps get at least a short blip.
    slot.timedMs = opts.dur ? Math.max(source === 'replay' ? 30 : CONFIG.MIN_SOUND_MS, opts.dur)
      : (opts.held ? null : Math.round((state.length || 0.5) * 1000));
    slot.lastUsedAt = now();
    slot.pressedAt = now();
    // A voice that has sat parked on this spot for a while starts almost
    // instantly; a freshly parked or seeking one takes a few hundred ms.
    slot.warmHit = alreadyThere && now() - (slot.parkedAt || 0) > CONFIG.WARM_PARK_MS;
    slot.playing = false;
    slot.parkedClean = false;

    try {
      slot.player.unMute();
      slot.player.setVolume(100);
      if (!alreadyThere) slot.player.seekTo(Math.max(0, time), true);
      slot.player.playVideo();
    } catch (err) {
      toast('Playback was blocked — press the key again', 'warn');
    }

    // Safety net in case PLAYING never arrives (blocked or very slow).
    if (slot.timedMs) {
      slot.fallbackTimer = setTimeout(function () { stopSlot(slotIndex); }, slot.timedMs + 3000);
    }
    // A voice stolen mid-play may seek inside its buffer and never emit a
    // new PLAYING event; notice that ourselves.
    [90, 260].forEach(function (ms) {
      setTimeout(function () {
        if (slot.activePad !== padIndex || slot.playing) return;
        let ps = -1;
        try { ps = slot.player.getPlayerState(); } catch (err) { ps = -1; }
        if (ps === 1) { slot.playing = true; onVoiceSounding(slotIndex); }
      }, ms);
    });

    slot.blockTimer = setTimeout(function () {
      if (slot.activePad !== padIndex || slot.playing) return;
      let ps = -1;
      try { ps = slot.player.getPlayerState(); } catch (err) { ps = -1; }
      if (ps === 3) return;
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

  /* The voice actually started making sound. */
  function onVoiceSounding(index) {
    let slot = slots[index];
    slot.playStartedAt = now();
    if (slot.source === 'live') chokeEarlier(slot);
    if (slot.source === 'replay') learnLatency(slot, now() - slot.pressedAt);
    // The beat records when sound was actually heard, not when the key went down.
    if (slot.recEvent && slot.recEvent.t === null && rec.status === 'rec') {
      slot.recEvent.t = Math.round(now() - rec.start);
    }
    clearTimeout(slot.stopTimer);
    if (slot.timedMs) {
      slot.stopTimer = setTimeout(function () { stopSlot(index); }, slot.timedMs);
    } else if (slot.releasePending) {
      slot.stopTimer = setTimeout(function () { stopSlot(index); }, CONFIG.MIN_SOUND_MS);
    }
  }

  function release(padIndex) {
    slots.forEach(function (slot) {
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
        slot.fallbackTimer = setTimeout(function () { stopSlot(slot.index); }, 2500);
      }
    });
  }

  function clearSlotTimers(slot) {
    clearTimeout(slot.stopTimer);
    clearTimeout(slot.fallbackTimer);
    clearTimeout(slot.blockTimer);
    slot.stopTimer = slot.fallbackTimer = slot.blockTimer = null;
  }

  function stopSlot(index) {
    let slot = slots[index];
    clearSlotTimers(slot);
    closeRecEvent(slot);
    let padIndex = slot.activePad;
    slot.activePad = null;
    slot.source = null;
    slot.held = false;
    slot.releasePending = false;
    slot.timedMs = null;
    slot.playing = false;
    try { slot.player.pauseVideo(); } catch (err) { /* ignore */ }
    if (padIndex !== null) {
      refreshGlow(padIndex);
      // Re-park at the pad's start so the next hit of this key is instant.
      parkSlot(index, state.times[padIndex], padIndex);
    }
  }

  function stopAll(quiet) {
    stopReplay(true);
    stopWarmCycle();
    Object.keys(downKeys).forEach(function (k) { delete downKeys[k]; setDown(Number(k), false); });
    slots.forEach(function (slot) {
      if (slot.activePad !== null) stopSlot(slot.index);
    });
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
     RECORD / REPLAY
     A beat is a list of key events — never audio. Replaying it just sends
     the same play/seek/pause commands to YouTube's player, ahead of time
     where possible so voices are parked before each hit lands.
  --------------------------------------------------------------------- */
  function toggleRec() {
    if (rec.status === 'idle') {
      if (!state.duration) { toast('Wait for the song to load', 'warn'); return; }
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
    renderRec();
    saveSoon();
    if (addBeat(state.take)) {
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
    if (rec.status !== 'idle') finishRecording();
    stopAll(true);
    replay.on = true;
    replay.events = state.take.events.slice().sort(function (a, b) { return a.t - b.t; });
    replay.idx = 0;
    stopWarmCycle();
    renderRec();

    // Pre-roll: park every voice on the first distinct pads of the beat.
    let firstPads = [];
    replay.events.forEach(function (e) {
      if (firstPads.length < CONFIG.VOICES && firstPads.indexOf(e.i) === -1) firstPads.push(e.i);
    });
    // A voice that has never played is only "cued": nothing is buffered and
    // its first start is slow and unpredictable. Play those silently for a
    // moment first, then park them.
    let priming = 0;
    replayVoices().forEach(function (s, k) {
      let pad = firstPads.length ? firstPads[k % firstPads.length] : 0;
      let ps = -1;
      try { ps = s.player.getPlayerState(); } catch (err) { ps = -1; }
      if (ps === 5 || ps === -1) {
        priming += 1;
        primeVoice(s, pad, function () { priming -= 1; });
      } else if (k < firstPads.length) {
        parkSlot(s.index, state.times[pad], pad);
      }
    });
    replay.events.forEach(function (e) { e.fired = false; });
    // Count in: at least 1.1 s for the parks to settle, longer while any
    // cold voice is still warming up (capped so it never hangs).
    let begun = now();
    (function waitReady() {
      if (!replay.on) return;
      let waited = now() - begun;
      if (waited < 1100 || (priming > 0 && waited < 3200)) {
        replay.timer = setTimeout(waitReady, 50);
        return;
      }
      // Start the clock slightly "before zero" so early hits can be pressed
      // ahead of time to land on the beat.
      replay.start = now() + CONFIG.MAX_LEAD_MS;
      replayTick();
    })();
  }

  // Play a never-played voice silently until it's really running, then
  // park it, so its first real hit isn't a cold start.
  function primeVoice(s, pad, done) {
    let t = state.times[pad] || 0;
    let began = now();
    try {
      s.player.mute();
      s.player.seekTo(Math.max(0, t), true);
      s.player.playVideo();
    } catch (err) { /* ignore */ }
    (function check() {
      let ps = -1;
      try { ps = s.player.getPlayerState(); } catch (err) { ps = -1; }
      let running = ps === 1;
      if (!running && now() - began < 2500) { setTimeout(check, 80); return; }
      setTimeout(function () {
        if (s.activePad === null) {
          try { s.player.pauseVideo(); } catch (err) { /* ignore */ }
          parkSlot(s.index, t, pad);
        }
        try { s.player.unMute(); s.player.setVolume(100); } catch (err) { /* ignore */ }
        // Give the re-park a moment to settle before the count-in ends.
        setTimeout(done, 450);
      }, running ? 150 : 0);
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

  /* Replay plays on the hidden voices: their start delay is steady
     (~280 ms) so pressing early lands hits accurately. The visible player
     swings between ~20 ms and ~280 ms depending on its buffer, which made
     replays drift, so it only helps out when every hidden voice is busy. */
  function replayVoices() {
    if (activeKind !== 'yt') return usableSlots(); // only YouTube's visible player is erratic
    let hidden = usableSlots().filter(function (s) { return s.index !== 0; });
    return hidden.length >= 2 ? hidden : usableSlots();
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
    // Nothing parked here: a free hidden voice (not one saved for a coming
    // hit) will have to seek.
    let pick = null;
    free.forEach(function (s) { if (!pick && !(reserved && reserved[s.index])) pick = s; });
    if (!pick && free.length) pick = free[0];
    if (pick) return { slot: pick.index, lead: Math.min(CONFIG.MAX_LEAD_MS, lat()[pick.index].c) };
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
    for (let k = replay.idx; k < replay.events.length; k++) {
      let e = replay.events[k];
      if (e.t > elapsed + CONFIG.LOOKAHEAD_MS) break;
      if (e.fired) continue;
      if (needed.indexOf(e.i) === -1) needed.push(e.i);
    }
    if (!needed.length) return;
    let covered = {};
    replayVoices().forEach(function (s) {
      if (s.activePad === null && s.parkedClean && s.parkedPad !== null) covered[s.parkedPad] = s.index;
    });
    needed.forEach(function (pad) {
      if (covered[pad] !== undefined) return;
      let candidate = null;
      replayVoices().forEach(function (s) {
        if (candidate || s.activePad !== null) return;
        if (s.parkedClean && needed.indexOf(s.parkedPad) !== -1) return;
        candidate = s;
      });
      if (candidate) {
        parkSlot(candidate.index, state.times[pad], pad);
        covered[pad] = candidate.index;
      }
    });
  }

  function stopReplay(quiet) {
    if (!replay.on) return;
    replay.on = false;
    clearTimeout(replay.timer);
    replay.downTimers.forEach(clearTimeout);
    replay.downTimers = [];
    slots.forEach(function (s) { if (s.activePad !== null && s.source === 'replay') stopSlot(s.index); });
    for (let i = 0; i < 36; i++) if (!downKeys[i]) setDown(i, false);
    renderRec();
    if (!quiet) armWarmTimer();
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
    loadGuardUntil = Date.now() + 2500;
    clearTimeout(pollTimer);
    loadToken += 1;
    stopWarmCycle();

    setTitle(state.title, 'Loading…');
    setAmbient(videoId);
    document.body.classList.add('is-loading');

    slots.forEach(function (slot) {
      clearSlotTimers(slot);
      slot.activePad = null;
      slot.source = null;
      slot.held = false;
      slot.playing = false;
      slot.failed = false;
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
    function tick() {
      if (token !== loadToken || loadFailed) return;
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
        toast("Couldn't load that video — try another", 'warn');
        return;
      }
      pollTimer = setTimeout(tick, CONFIG.POLL_MS);
    }
    pollTimer = setTimeout(tick, 120);
  }

  function onDurationReady(duration) {
    state.duration = duration;
    if (pendingLayout && pendingLayout.videoId === state.videoId) {
      state.times = pendingLayout.times.map(function (t) { return round(clamp(t, 0, Math.max(0, duration - 0.2)), 2); });
      state.origTimes = (pendingLayout.origTimes || pendingLayout.times).map(function (t) { return round(clamp(t, 0, Math.max(0, duration - 0.2)), 2); });
      if (pendingLayout.take) state.take = pendingLayout.take;
    } else {
      scatterPads();
    }
    pendingLayout = null;
    if (demoEngine) placeDemoMarks();
    resetWarmState();

    updateTitleFromPlayer();
    document.body.classList.remove('is-loading');
    renderBoard();
    renderTimeline();
    renderRec();
    syncEditor();
    parkVoicesInitial(true);
    loadMuted = false;
    slots.forEach(function (slot) {
      if (!slot.ready) return;
      try { slot.player.pauseVideo(); slot.player.unMute(); slot.player.setVolume(100); } catch (err) { /* ignore */ }
    });
    saveNow();
    armWarmTimer();
    setTimeout(updateTitleFromPlayer, 700);
    // SoundCloud fills the title in a little late.
    setTimeout(updateTitleFromPlayer, 400);

    if (bootFromShare) {
      bootFromShare = false;
      // Leave /b/<id> or #s=… so a refresh is a normal visit.
      try { history.replaceState(null, '', '/' + location.search); } catch (err) { /* ignore */ }
      document.title = 'samppl — turn any song into an instrument';
    }
    if (autoPlayTake && state.take) {
      autoPlayTake = false;
      setTimeout(playTake, 900);
    } else if (shareInvalid) {
      shareInvalid = false;
      toast("That shared link was broken — here's a fresh start", 'warn');
    }
  }

  /* Key placement is random: every load and every Shuffle is a surprise.
     The keys on screen get one per equal slice of the song (so they cover
     all of it), then the other keys fill in around them. Every key stays at
     least minKeyGap() apart from every other, whatever the layout. (A
     lyric-guided version was tried in Round 13 and set aside: the plain
     random one played better. See SAMPLER_PLAN.md.) */
  function scatterPads() {
    let d = state.duration;
    let list = activeList();
    let rest = [];
    for (let i = 0; i < 36; i++) if (list.indexOf(i) === -1) rest.push(i);
    let gap = minKeyGap(d);
    let first = spreadTimes(list.length, d, [], gap);
    let second = spreadTimes(rest.length, d, first, gap);
    first.sort(function (a, b) { return a - b; });
    second.sort(function (a, b) { return a - b; });
    list.forEach(function (padIndex, k) { state.times[padIndex] = round(clamp(first[k], 0, Math.max(0, d - 0.5)), 2); });
    rest.forEach(function (padIndex, k) { state.times[padIndex] = round(clamp(second[k], 0, Math.max(0, d - 0.5)), 2); });
    state.origTimes = state.times.slice();
  }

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
    if (!state.duration) { toast('Wait for the song to load', 'warn'); return; }
    stopAll(true);
    scatterPads();
    if (state.take) { state.take = null; renderRec(); }
    renderBoard();
    renderTimeline();
    syncEditor();
    resetWarmState();
    parkVoicesInitial(false);
    armWarmTimer();
    saveSoon();
    toast('Keys shuffled to new spots');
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
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTyping(event.target)) return;
    if (SITE_MODE === 'landing' && demoEngine && event.key === 'Enter') return;
    if (!gatePassed) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onGateClick(); return; }
      demoKey(CANON.indexOf(charFromEvent(event)), true);
      return;
    }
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
    press(padIndex, { source: 'live', held: state.length === 0 });
  }

  function onKeyUp(event) {
    if (!gatePassed) { demoKey(CANON.indexOf(charFromEvent(event)), false); return; }
    let padIndex = padFromChar(charFromEvent(event));
    if (padIndex === -1 || !downKeys[padIndex]) return;
    delete downKeys[padIndex];
    setDown(padIndex, false);
    if (state.length === 0) release(padIndex);
  }

  function releaseEverything() {
    Object.keys(downKeys).forEach(function (k) {
      let i = Number(k);
      delete downKeys[k];
      setDown(i, false);
      if (state.length === 0) release(i);
    });
    Object.keys(downPointers).forEach(function (id) {
      let i = downPointers[id];
      delete downPointers[id];
      setDown(i, false);
      if (state.length === 0) release(i);
    });
  }

  function onPadPointerDown(event) {
    let button = event.currentTarget;
    let padIndex = Number(button.getAttribute('data-pad'));
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    try { button.setPointerCapture(event.pointerId); } catch (err) { /* ignore */ }
    downPointers[event.pointerId] = padIndex;
    setDown(padIndex, true);
    press(padIndex, { source: 'live', held: state.length === 0 });
  }

  function onPadPointerUp(event) {
    let padIndex = downPointers[event.pointerId];
    if (padIndex === undefined) return;
    delete downPointers[event.pointerId];
    if (!downKeys[padIndex]) setDown(padIndex, false);
    if (state.length === 0) release(padIndex);
  }

  // Clicking into the YouTube player moves keyboard focus into its iframe,
  // where our keys can't hear anything. Say so, and offer a one-click fix.
  function onWindowBlur() {
    releaseEverything();
    setTimeout(function () {
      let a = document.activeElement;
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
    if (includeTake && state.take) data.k = encodeTake(state.take);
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
      return {
        videoId: raw.id,
        title: typeof raw.t === 'string' && raw.t ? raw.t.slice(0, 200) : 'YouTube video',
        layout: raw.n === 16 ? 16 : 36,
        length: CONFIG.LENGTHS.indexOf(Number(raw.l)) !== -1 ? Number(raw.l) : 0,
        times: raw.p.map(function (t) { t = Number(t); return isFinite(t) && t >= 0 ? t : 0; }),
        origTimes: Array.isArray(raw.o) && raw.o.length === 36
          ? raw.o.map(function (t) { t = Number(t); return isFinite(t) && t >= 0 ? t : 0; }) : null,
        take: decodeTake(raw.k)
      };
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
        let layout = normalizeLayout(JSON.parse(raw));
        if (layout) {
          // Old sessions keep their song, but get the new full keyboard.
          if (layout.legacy && !IS_TOUCH) layout.layout = 36;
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
      if (boot.fromShare && L.take) autoPlayTake = true;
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

  async function onShare() {
    if (!state.videoId || !state.duration) { toast('Wait for the song to load', 'warn'); return; }
    if (rec.status === 'rec') finishRecording();
    shareData(serialize(true), !!state.take, songName());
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
      'nameSignOut', 'authOr', 'authDevLink'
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
    dom.videoSub.textContent = sub !== undefined ? sub
      : (state.duration ? formatTime(state.duration, 0) + ' · ' + activeList().length + ' keys' : '');
  }

  function setAmbient(id) {
    if (!dom.ambient) return;
    let src = id ? thumbUrl(id) : '';
    dom.ambient.style.backgroundImage = src ? 'url("' + src + '")' : '';
  }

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
        button.setAttribute('data-pad', String(i));
        button.setAttribute('aria-label', 'Key ' + ch.toUpperCase());
        button.appendChild(el('span', 'pad-key', ch.toUpperCase()));
        let track = el('span', 'pad-pos');
        let dot = el('i');
        track.appendChild(dot);
        button.appendChild(track);
        button.addEventListener('pointerdown', onPadPointerDown);
        button.addEventListener('pointerup', onPadPointerUp);
        button.addEventListener('pointercancel', onPadPointerUp);
        button.addEventListener('contextmenu', function (e) { e.preventDefault(); });
        rowEl.appendChild(button);
        padEls[i] = { el: button, pos: dot };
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
      let pct = state.duration ? (state.times[k] / state.duration) * 100 : 0;
      padEls[k].pos.style.left = clamp(pct, 0, 100) + '%';
    });
  }

  function renderTimeline() {
    dom.tlTrack.querySelectorAll('.tl-mark').forEach(function (n) { n.remove(); });
    markEls = {};
    activeList().forEach(function (i) {
      let mark = el('span', 'tl-mark');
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
    dom.tlEnd.textContent = formatTime(state.duration, 0);
    positionMarks();
    for (let i = 0; i < 36; i++) refreshGlow(i);
    selectPad(state.selected);
  }

  function positionMarks() {
    Object.keys(markEls).forEach(function (k) {
      let pct = state.duration ? (state.times[k] / state.duration) * 100 : 0;
      markEls[k].style.left = clamp(pct, 0, 100) + '%';
    });
  }

  function selectPad(index) {
    if (index === undefined || index < 0 || index > 35) return;
    state.selected = index;
    Object.keys(padEls).forEach(function (k) { padEls[k].el.classList.toggle('is-selected', Number(k) === index); });
    Object.keys(markEls).forEach(function (k) { markEls[k].classList.toggle('is-selected', Number(k) === index); });
    syncEditor();
  }

  function isMoved(i) { return Math.abs(state.times[i] - state.origTimes[i]) >= 0.05; }

  function syncEditor() {
    let i = state.selected;
    dom.edKey.textContent = keyLabel(i);
    dom.edTime.textContent = state.duration ? formatTime(state.times[i], 1) : '–:––';
    let moved = !!state.duration && isMoved(i);
    dom.resetKey.hidden = !moved;
    dom.edHelp.textContent = moved ? 'Moved · it started at ' + formatTime(state.origTimes[i], 1) : 'Drag its mark to move it';
    dom.resetAll.hidden = !state.duration || !activeList().some(isMoved);
  }

  function resetKey() {
    let i = state.selected;
    if (!state.duration || !isMoved(i)) return;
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
    renderTimeline();
    resetWarmState();
    parkVoicesInitial(false);
    armWarmTimer();
    saveSoon();
    toast('Every key is back where it started', 'ok');
  }

  function refreshGlow(index) {
    let on = slots.some(function (s) { return s.activePad === index; });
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
    let any = false;
    slots.forEach(function (s, v) {
      let head = headEls[v];
      if (!head) return;
      if (s.activePad === null || !state.duration) { head.classList.remove('is-on'); return; }
      any = true;
      let t = state.times[s.activePad];
      if (s.playing) { try { t = s.player.getCurrentTime() || t; } catch (err) { /* ignore */ } }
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
    stopAll(true);
    state.layout = value;
    renderBoard();
    renderTimeline();
    parkVoicesInitial(false);
    resetWarmState();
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
      dom.takeLen.textContent = (state.take.ms / 1000).toFixed(1) + 's';
      dom.takePlayLabel.textContent = replay.on ? 'Stop' : 'Play samppl';
      dom.takePlay.classList.toggle('is-playing', replay.on);
    }
    dom.shareLabel.textContent = state.take ? 'Share samppl' : 'Share';
    document.body.classList.toggle('is-recording', status === 'rec');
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
    return { time: state.duration * x / Math.max(1, rect.width), x: x, width: rect.width };
  }

  function onTimelineDown(event) {
    if (!state.duration) return;
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    let hit = timeFromPointer(event);
    let best = -1;
    let bestDist = 12;
    activeList().forEach(function (i) {
      let px = state.times[i] / state.duration * hit.width;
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
    state.times[index] = round(clamp(time, 0, Math.max(0, state.duration - 0.2)), 2);
    if (markEls[index]) markEls[index].style.left = (state.times[index] / state.duration * 100) + '%';
    if (padEls[index]) padEls[index].pos.style.left = (state.times[index] / state.duration * 100) + '%';
    syncEditor();
  }

  function commitPad(index) {
    if (state.take) { state.take = null; renderRec(); }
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
    movePad(state.selected, state.times[state.selected] + delta);
    commitPad(state.selected);
    preview(state.selected);
  }

  function captureCurrent() {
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
    let list = [beat].concat(readBeats()).slice(0, CONFIG.BEATS_MAX);
    if (!writeBeats(list)) {
      beatsCache = null;
      toast("Couldn't save — browser storage is full or blocked", 'error');
      return false;
    }
    renderBeatsCount();
    cloudPush(beat);
    return true;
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
    return {
      videoId: b.videoId,
      title: b.title,
      layout: b.layout === 16 ? 16 : 36,
      length: CONFIG.LENGTHS.indexOf(Number(b.length)) !== -1 ? Number(b.length) : 0,
      times: b.times.map(function (t) { t = Number(t); return isFinite(t) && t >= 0 ? t : 0; }),
      take: decodeTake(b.take)
    };
  }

  function shareBeat(b) {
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
    closeBeats();
    stopReplay(true);
    stopAll(true);
    if (rec.status !== 'idle') { rec.status = 'idle'; clearTimeout(rec.timer); clearInterval(rec.clock); }
    state.layout = L.layout;
    state.length = L.length;
    renderSegs();

    if (L.videoId === state.videoId && state.duration) {
      state.times = L.times.map(function (t) { return round(clamp(t, 0, Math.max(0, state.duration - 0.2)), 2); });
      state.origTimes = state.times.slice();
      state.take = L.take;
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
    dom.authDevLink.hidden = !r.data.devLink;
    if (r.data.devLink) dom.authDevLink.href = r.data.devLink;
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
    dom.landingSignIn.hidden = !auth.on || !!auth.user;
    // Signed out: a sign-in button. Signed in: your initial, opening a menu.
    dom.topSignIn.hidden = !auth.on || !!auth.user;
    dom.topSignIn.classList.toggle('has-google', !!auth.providers.google);
    dom.topSignInLabel.textContent = auth.providers.google ? 'Sign in with Google' : 'Sign in';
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
      let uploads = readBeats().filter(function (b) { return !b.owner && !remote[b.id]; });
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
    tip.setAttribute('role', 'tooltip');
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
      tip.classList.add('is-shown');
      place(target);
      target.setAttribute('aria-describedby', 'tip');
    }

    function hide() {
      clearTimeout(timer);
      if (current) current.removeAttribute('aria-describedby');
      current = null;
      tip.classList.remove('is-shown');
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
    buildDemo();
    // On the app's own address the keys load straight away (no start
    // screen). Browsers still need one tap or key press before sound is
    // allowed, so the first key pressed both turns sound on and plays.
    // Shared links keep their screen: it says what you're about to hear.
    if (SITE_MODE === 'app' && !(bootFromShare && pendingLayout)) { skipGate(); return; }
    if (!(bootFromShare && pendingLayout)) startHeroWords();
    if (bootFromShare && pendingLayout) {
      let name = songOnly(pendingLayout.title) || 'a song';
      if (name.length > 48) name = name.slice(0, 45) + '…';
      dom.gate.classList.add('is-share');
      dom.gateNote.textContent = (kindOf(pendingLayout.videoId) === 'sc' ? 'Plays through SoundCloud.' : 'Plays through YouTube.') +
        ' Nothing to install.';
      let who = shareBy ? '@' + shareBy : 'Someone';
      if (pendingLayout.take) {
        dom.gateEyebrow.textContent = 'A samppl for you';
        dom.gateTitle.textContent = who + ' shared a samppl, give it a go <3';
        dom.gateSub.textContent = 'Made out of “' + name + '” on their keyboard. Hit play, then make your own.';
        dom.gateBtnLabel.textContent = 'Play the samppl';
      } else {
        dom.gateEyebrow.textContent = 'A song set up for you';
        dom.gateTitle.textContent = '“' + name + '”, ready to play.';
        dom.gateSub.textContent = who + ' set this song up as a keyboard for you. Hold any key to play a part of it.';
        dom.gateBtnLabel.textContent = 'Start playing';
      }
    }
  }

  function skipGate() {
    gatePassed = true;
    stopDemo();
    dom.gate.hidden = true;
    dom.gate.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('gate-open');
    maybeStart();
  }

  // Hero: "Turn any song into" + a word that keeps changing (Luma-style).
  // 'samppl' shows as the Allo Pop logo itself (and stays up a little longer).
  const HERO_WORDS = ['samppl', 'a drum kit.', 'an instrument.'];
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
    showHeroWord(word, HERO_WORDS[0]);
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
    dom.gateBtn.disabled = true;
    dom.gate.classList.add('is-out');
    dom.gate.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('gate-open');
    setTimeout(function () { dom.gate.hidden = true; }, 420);
    maybeStart();
  }

  function maybeStart() {
    if (!gatePassed || started || waitingForStart) return;
    waitingForStart = true;
    let began = Date.now();
    (function tick() {
      if (!gatePassed || started) { waitingForStart = false; return; }
      let allReady = slots.every(function (s) { return s.ready; });
      if (slots[0].ready && (allReady || Date.now() - began > 2600)) {
        waitingForStart = false;
        startSession();
        return;
      }
      if (Date.now() - began > 8000) {
        waitingForStart = false;
        if (slots[0].ready) startSession();
        else toast("Can't reach YouTube — check your connection or ad-blocker", 'error');
        return;
      }
      setTimeout(tick, 200);
    })();
  }

  function startSession() {
    if (started) return;
    started = true;
    slots.forEach(function (s) { if (s.ready) unlockSlot(s.index); });
    clearTimeout(startLoadTimer);
    startLoadTimer = setTimeout(function () {
      loadSong(state.videoId || CONFIG.DEFAULT_VIDEO.id, state.title || CONFIG.DEFAULT_VIDEO.title);
    }, 700);
    setTimeout(function () {
      slots.forEach(function (s) {
        if (loadMuted && s.index === 0) return;
        try { if (s.player) { s.player.unMute(); s.player.setVolume(100); } } catch (err) { /* ignore */ }
      });
    }, 1600);
  }

  /* ---------------------------------------------------------------------
     BOOT
  --------------------------------------------------------------------- */
  function bindEvents() {
    dom.gateBtn.addEventListener('click', onGateClick);
    let demoBtn = document.getElementById('demoPlay');
    if (demoBtn) demoBtn.addEventListener('click', onDemoPlay);
    document.querySelectorAll('#hearLink, .js-hear').forEach(function (link) {
      link.addEventListener('click', function (e) {
        e.preventDefault();
        document.getElementById('hear').scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
    document.querySelectorAll('.js-start').forEach(function (b) { b.addEventListener('click', onGateClick); });
    dom.settingsBtn.addEventListener('click', onSettingsButton);
    dom.menuSignIn.addEventListener('click', function () { openAuth(); });
    dom.menuBeats.addEventListener('click', function () { closeMenu(); openBeats('beats'); });
    dom.menuSignOut.addEventListener('click', signOut);
    dom.landingSignIn.addEventListener('click', function () {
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
    dom.topSignIn.addEventListener('click', function () {
      if (auth.providers.google) onGoogle(); else openAuth();
    });

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', function () { dom.focusShield.hidden = true; });
    document.addEventListener('visibilitychange', function () { if (document.hidden) releaseEverything(); });
    document.addEventListener('pointerdown', function (e) {
      let t = e.target && e.target.closest ? e.target : null;
      if (!t || !t.closest('.omnibox')) closePanel();
      if (auth.menuOpen && (!t || (!t.closest('#userMenu') && !t.closest('#settingsBtn')))) closeMenu();
    });
  }

  // "#song=<id>&t=<title>" (from the landing page's song cards) opens the
  // app straight on that song, with fresh keys, like picking it in search.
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
    state.videoId = id;
    state.title = title.slice(0, 120);
    state.take = null;
  }

  function boot() {
    // An old long share link opened on the landing address: hand it to the app.
    if (SITE_MODE === 'landing' && /^#s=/.test(location.hash)) { location.replace(APP_URL + location.hash); return; }
    cacheDom();
    applyBootState();
    openSongFromHash();
    bindEvents();
    setupTooltips();
    setupGate();
    try { if (localStorage.getItem(CONFIG.HINT_KEY) === '1') dom.hint.classList.add('is-done'); } catch (err) { /* ignore */ }
    renderBoard();
    renderTimeline();
    renderRec();
    renderBeatsCount();
    if (SITE_MODE !== 'landing') setupAccounts();
    setTitle(state.title, 'Loading…');
    setAmbient(state.videoId);
    // The landing address never plays anything, so it doesn't load the players.
    if (SITE_MODE !== 'landing') useKind(kindOf(state.videoId || CONFIG.DEFAULT_VIDEO.id));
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
    auth: auth
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
