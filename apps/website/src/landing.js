import './preview.js'
/* ==========================================================================
   samppl Landing Interactivity
   The playable preview initializes before these visual effects.
   ========================================================================== */
(function () {
  'use strict';

  var gate = document.getElementById('gate');
  var docSite = document.documentElement.getAttribute('data-site');
  var localSite = /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
    ? new URLSearchParams(location.search).get('site') : null;
  if (docSite === 'app' || localSite === 'app' || !gate || gate.hidden || gate.classList.contains('is-share')) return;

  // Local preview of accent options: http://localhost:8123/?site=landing&accent=lime
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
    var acc = new URLSearchParams(location.search).get('accent');
    if (acc) document.documentElement.setAttribute('data-accent', acc);
  }

  // A colour variable as [r, g, b], read from CSS so the footer wave follows the theme.
  function cssRgb(name, fallback) {
    var v = gate ? getComputedStyle(gate).getPropertyValue(name).trim() : '';
    var m = /^#?([0-9a-f]{6})$/i.exec(v);
    if (!m) return fallback;
    var n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function accentRgb() { return cssRgb('--l-accent', [255, 201, 168]); }
  var prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Song art comes from YouTube and SoundCloud. Offline or blocked, show the plain tile
  // rather than a broken-image mark; a card whose art changes shows again once it loads.
  gate.addEventListener('error', function (e) {
    if (e.target && e.target.tagName === 'IMG') e.target.style.visibility = 'hidden';
  }, true);
  gate.addEventListener('load', function (e) {
    if (e.target && e.target.tagName === 'IMG' && e.target.style.visibility === 'hidden') e.target.style.visibility = '';
  }, true);

  /* ------------------------------------------------------------------------
     Lightweight Web Audio Micro-Synth (zero external files, warm lo-fi chops)
     Only created on explicit user pointer gestures.
  ------------------------------------------------------------------------ */
  var actx = null;
  function getAudio() {
    if (!actx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      actx = new AC();
    }
    if (actx.state === 'suspended') {
      try { actx.resume(); } catch (e) { /* ignore */ }
    }
    return actx;
  }

  // Unlock Web Audio during the real tap, before the async player loads.
  const playDemo = document.getElementById('demoPlay');
  function unlockDemo() { if (playDemo) playDemo.audioContext = getAudio(); }
  playDemo?.addEventListener('click', unlockDemo, { capture: true });
  document.getElementById('hearLink')?.addEventListener('click', unlockDemo);

  function playChord(freqs, dur, gainPeak, filterHz) {
    var ctx = getAudio();
    if (!ctx) return;
    var now = ctx.currentTime;
    var filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(filterHz || 1600, now);
    filter.frequency.exponentialRampToValueAtTime(520, now + dur);

    var master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.linearRampToValueAtTime(gainPeak || 0.14, now + 0.015);
    master.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    filter.connect(master);
    master.connect(ctx.destination);

    freqs.forEach(function (f, idx) {
      var osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, now);
      osc.detune.setValueAtTime((idx - 1) * 5, now);
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + dur + 0.03);
    });
  }

  function playKick() {
    var ctx = getAudio();
    if (!ctx) return;
    var now = ctx.currentTime;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.14);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  function playSnare() {
    var ctx = getAudio();
    if (!ctx) return;
    var now = ctx.currentTime;
    var bufLen = Math.floor(ctx.sampleRate * 0.13);
    var buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < bufLen; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufLen, 1.8);
    var src = ctx.createBufferSource();
    src.buffer = buf;

    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1900, now);
    bp.Q.setValueAtTime(0.9, now);

    var gain = ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);

    var body = ctx.createOscillator();
    var bg = ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(210, now);
    body.frequency.exponentialRampToValueAtTime(110, now + 0.07);
    bg.gain.setValueAtTime(0.12, now);
    bg.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
    body.connect(bg);
    bg.connect(ctx.destination);
    body.start(now);
    body.stop(now + 0.09);
  }

  function playVinylTick(pitch) {
    var ctx = getAudio();
    if (!ctx) return;
    var now = ctx.currentTime;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch || 540, now);
    osc.frequency.exponentialRampToValueAtTime((pitch || 540) * 0.55, now + 0.045);
    gain.gain.setValueAtTime(0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  /* ------------------------------------------------------------------------
     1. Nav logo: smooth scroll to top of landing page on click
  ------------------------------------------------------------------------ */
  document.querySelectorAll('.brand').forEach(function (brand) {
    brand.addEventListener('click', function (e) {
      if (brand.tagName === 'A' && brand.getAttribute('href') === '/' && gate && !gate.hidden) {
        e.preventDefault();
        gate.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  });

  /* ------------------------------------------------------------------------
     2. Sticky Nav Blur + Smooth Anchor Scroll inside .gate
  ------------------------------------------------------------------------ */
  var navWrap = document.getElementById('lNavWrap');
  if (navWrap) {
    gate.addEventListener('scroll', function () {
      navWrap.classList.toggle('is-scrolled', gate.scrollTop > 18);
    }, { passive: true });
  }

  gate.querySelectorAll('a[href^="#"]').forEach(function (link) {
    link.addEventListener('click', function (e) {
      var id = link.getAttribute('href').slice(1);
      var target = id ? document.getElementById(id) : null;
      if (!target) return;
      e.preventDefault();
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  /* ------------------------------------------------------------------------
     4. Clickable Demo Keyboard (#demoBoard)
     Lets visitors tap/click keys directly in the demo section too!
  ------------------------------------------------------------------------ */
  var demoBoard = document.getElementById('demoBoard');
  var PENTA = [196.0, 220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25];
  if (demoBoard) {
    demoBoard.addEventListener('pointerdown', function (e) {
      var keyEl = e.target.closest('.demo-key');
      if (!keyEl) return;
      var span = keyEl.querySelector('span');
      var ch = span ? span.textContent.trim().toLowerCase() : '';
      keyEl.classList.add('is-on');
      var demoBtn = document.getElementById('demoPlay');
      var demoLabel = document.getElementById('demoPlayLabel');
      var engineActive = demoBtn && (demoBtn.classList.contains('is-playing') ||
        (demoLabel && demoLabel.textContent === 'Play again'));

      if (engineActive && ch) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
      } else {
        var idx = Math.abs((ch.charCodeAt(0) || 0)) % PENTA.length;
        playChord([PENTA[idx], PENTA[(idx + 2) % PENTA.length]], 0.34, 0.1, 1700);
      }

      function release() {
        keyEl.classList.remove('is-on');
        if (engineActive && ch) {
          window.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
        }
        window.removeEventListener('pointerup', release);
        window.removeEventListener('pointercancel', release);
      }
      window.addEventListener('pointerup', release);
      window.addEventListener('pointercancel', release);
    });
  }

  /* ------------------------------------------------------------------------
     5. Interactive Bento Cards (Spotlight Glow + 4 Playable Micro-Demos)
  ------------------------------------------------------------------------ */
  // Track Switcher
  var songItems = document.querySelectorAll('#bentoSongs li');
  songItems.forEach(function (item, idx) {
    item.addEventListener('click', function () {
      songItems.forEach(function (el) { el.classList.remove('is-active'); });
      item.classList.add('is-active');
      playChord([220 * (1 + idx * 0.15), 330 * (1 + idx * 0.15)], 0.25, 0.08, 1500);
    });
  });

  // Hold-to-Play Interactive Key
  var holdBtn = document.getElementById('holdKeyBtn');
  var holdFill = document.getElementById('holdMeterFill');
  var holdTime = document.getElementById('holdTime');
  var holdState = document.getElementById('holdState');
  if (holdBtn && holdFill) {
    var holdActive = false;
    var holdStart = 0;
    var holdOsc = null;
    var holdGain = null;
    var holdRaf = 0;
    var userTouchedHold = false;

    function startHold(withSound) {
      holdActive = true;
      holdStart = performance.now();
      holdBtn.classList.add('is-held');
      if (holdState) holdState.textContent = 'Sounding…';
      if (withSound) {
        var ctx = getAudio();
        if (ctx) {
          var now = ctx.currentTime;
          holdOsc = ctx.createOscillator();
          holdGain = ctx.createGain();
          var filt = ctx.createBiquadFilter();
          filt.type = 'lowpass';
          filt.frequency.setValueAtTime(1100, now);
          holdOsc.type = 'triangle';
          holdOsc.frequency.setValueAtTime(261.63, now);
          holdGain.gain.setValueAtTime(0.0001, now);
          holdGain.gain.linearRampToValueAtTime(0.11, now + 0.03);
          holdOsc.connect(filt);
          filt.connect(holdGain);
          holdGain.connect(ctx.destination);
          holdOsc.start(now);
        }
      }
      cancelAnimationFrame(holdRaf);
      (function tick() {
        if (!holdActive) return;
        var sec = Math.min(2.4, (performance.now() - holdStart) / 1000);
        holdFill.style.width = ((sec / 2.4) * 100).toFixed(1) + '%';
        if (holdTime) holdTime.textContent = sec.toFixed(1) + 's';
        if (sec < 2.4) holdRaf = requestAnimationFrame(tick);
      })();
    }

    function stopHold() {
      if (!holdActive) return;
      holdActive = false;
      cancelAnimationFrame(holdRaf);
      holdBtn.classList.remove('is-held');
      if (holdState) holdState.textContent = 'Press & hold';
      if (holdGain && actx) {
        var now = actx.currentTime;
        holdGain.gain.cancelScheduledValues(now);
        holdGain.gain.setTargetAtTime(0.0001, now, 0.025);
        if (holdOsc) {
          try { holdOsc.stop(now + 0.12); } catch (e) { /* ignore */ }
        }
      }
      holdOsc = null;
      holdGain = null;
      setTimeout(function () {
        if (!holdActive) {
          holdFill.style.transition = 'width 0.25s ease';
          holdFill.style.width = '0%';
          if (holdTime) holdTime.textContent = '0.0s';
          setTimeout(function () { holdFill.style.transition = ''; }, 260);
        }
      }, 120);
    }

    holdBtn.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      userTouchedHold = true;
      startHold(true);
    });
    window.addEventListener('pointerup', stopHold);
    window.addEventListener('pointercancel', stopHold);

    // Gentle idle animation until user tries it
    if (!prefersReduced) {
      setInterval(function () {
        if (userTouchedHold || document.hidden || gate.hidden || gate.classList.contains('is-out')) return;
        startHold(false);
        setTimeout(function () { if (!userTouchedHold) stopHold(); }, 1100);
      }, 3200);
    }
  }

  // Interactive Shuffle Slices
  var shuffleRail = document.getElementById('shuffleRail');
  var shuffleBtn = document.getElementById('shuffleDemoBtn');
  if (shuffleRail) {
    var pins = [];
    for (var sp = 0; sp < 14; sp++) {
      var pin = document.createElement('i');
      pin.className = 'shuffle-pin' + (sp % 4 === 1 ? ' is-lit' : '');
      pin.style.left = (6 + sp * 6.7) + '%';
      shuffleRail.appendChild(pin);
      pins.push(pin);
    }
    function scatterPins(withAudio) {
      pins.forEach(function (pin, i) {
        var base = 5 + (i / pins.length) * 86;
        var jitter = (Math.random() - 0.5) * 8;
        pin.style.left = Math.max(4, Math.min(96, base + jitter)).toFixed(1) + '%';
        pin.classList.toggle('is-lit', Math.random() > 0.65);
      });
      if (withAudio) playVinylTick(740);
    }
    if (shuffleBtn) {
      shuffleBtn.addEventListener('click', function () { scatterPins(true); });
    }
  }

  // Interactive 12-Step Mini Sequencer
  var seqGrid = document.getElementById('seqGrid');
  if (seqGrid) {
    var defaultPattern = [1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0];
    var steps = defaultPattern.map(function (on, idx) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seq-step' + (on ? ' is-on' : '');
      btn.setAttribute('aria-label', 'Toggle step ' + (idx + 1));
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.addEventListener('click', function () {
        var next = !btn.classList.contains('is-on');
        btn.classList.toggle('is-on', next);
        btn.setAttribute('aria-pressed', next ? 'true' : 'false');
        playVinylTick(next ? 620 : 320);
      });
      seqGrid.appendChild(btn);
      return btn;
    });

    if (!prefersReduced) {
      var seqCursor = 0;
      setInterval(function () {
        if (document.hidden || gate.hidden || gate.classList.contains('is-out')) return;
        steps.forEach(function (s, i) { s.classList.toggle('is-now', i === seqCursor); });
        seqCursor = (seqCursor + 1) % steps.length;
      }, 210);
    }
  }

  /* ------------------------------------------------------------------------
     6. Scroll Reveal Observer (scoped to .gate scrolling root)
  ------------------------------------------------------------------------ */
  var reveals = document.querySelectorAll('.js-reveal');
  if ('IntersectionObserver' in window && !prefersReduced) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          io.unobserve(entry.target);
        }
      });
    }, { root: gate, rootMargin: '0px 0px 140px 0px', threshold: 0.01 });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add('is-in'); });
  }

  /* ------------------------------------------------------------------------
     7. Animated footer: harmonic dot-wave canvas + kinetic Allo wordmark
  ------------------------------------------------------------------------ */
  var footerStage = document.getElementById('footerStage');
  var footerCanvas = document.getElementById('footerCanvas');
  var footerWordmark = document.getElementById('footerWordmark');

  // Split the giant wordmark into individual reactive characters
  var wordChars = [];
  if (footerWordmark) {
    var text = footerWordmark.textContent.trim();
    footerWordmark.textContent = '';
    for (var ci = 0; ci < text.length; ci++) {
      var span = document.createElement('span');
      span.className = 'l-fw-char';
      span.textContent = text[ci];
      span.setAttribute('data-c', text[ci]);   // for the glitch copies
      footerWordmark.appendChild(span);
      wordChars.push(span);
    }
  }

  if (footerStage && footerCanvas) {
    var ctx2d = footerCanvas.getContext('2d');
    var cw = 0;
    var ch = 0;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var footerVisible = false;
    var pointer = { x: -9999, y: -9999, active: false };
    var ripples = [];

    function resizeCanvas() {
      var rect = footerCanvas.getBoundingClientRect();
      cw = Math.max(1, rect.width);
      ch = Math.max(1, rect.height);
      footerCanvas.width = Math.floor(cw * dpr);
      footerCanvas.height = Math.floor(ch * dpr);
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    var footerRaf = 0;
    function startFooterLoop() {
      if (footerRaf || !footerVisible || gate.hidden || gate.classList.contains('is-out')) return;
      footerRaf = requestAnimationFrame(renderFooter);
    }

    if ('IntersectionObserver' in window) {
      var fio = new IntersectionObserver(function (entries) {
        footerVisible = entries[0] && entries[0].isIntersecting;
        if (footerVisible) { resizeCanvas(); startFooterLoop(); }
      }, { root: gate, threshold: 0.01 });
      fio.observe(footerStage);
    } else {
      footerVisible = true;
      startFooterLoop();
    }

    function updateWordmarkKinetic(clientX, clientY) {
      if (!wordChars.length || prefersReduced) return;
      wordChars.forEach(function (chEl) {
        var r = chEl.getBoundingClientRect();
        var cx = r.left + r.width / 2;
        var cy = r.top + r.height / 2;
        var dist = Math.hypot(clientX - cx, clientY - cy);
        var influence = Math.max(0, 1 - dist / 240);
        if (influence > 0.02) {
          var lift = -influence * 9;               // a small, unbothered lift
          var scale = 1 + influence * 0.025;
          var tilt = ((clientX - cx) / 240) * -3 * influence;
          chEl.style.transform = 'translateY(' + lift.toFixed(1) + 'px) scale(' + scale.toFixed(3) + ') rotate(' + tilt.toFixed(1) + 'deg)';
          chEl.classList.toggle('is-near', influence > 0.18);
          chEl.classList.toggle('is-peak', influence > 0.56);
        } else {
          chEl.style.transform = '';
          chEl.classList.remove('is-near', 'is-peak');
        }
      });
    }

    footerStage.addEventListener('pointermove', function (e) {
      var r = footerCanvas.getBoundingClientRect();
      pointer.x = e.clientX - r.left;
      pointer.y = e.clientY - r.top;
      pointer.active = true;
      updateWordmarkKinetic(e.clientX, e.clientY);
    });

    footerStage.addEventListener('pointerleave', function () {
      pointer.active = false;
      wordChars.forEach(function (chEl) {
        chEl.style.transform = '';
        chEl.classList.remove('is-near', 'is-peak');
      });
    });

    footerStage.addEventListener('pointerdown', function (e) {
      if (e.target.closest && e.target.closest('a, button')) return; // links just work
      var r = footerCanvas.getBoundingClientRect();
      ripples.push({ x: e.clientX - r.left, y: e.clientY - r.top, radius: 0, alpha: 1 });
      playChord([220, 329.63, 440], 0.4, 0.07, 1400);
    });

    var startTime = performance.now();
    var ACC = accentRgb();
    var GLOW = cssRgb('--p-ink', [74, 53, 255]);
    function renderFooter(now) {
      footerRaf = 0;
      if (!footerVisible || gate.hidden || gate.classList.contains('is-out')) return;
      footerRaf = requestAnimationFrame(renderFooter);

      var t = (now - startTime) * 0.001;
      ctx2d.clearRect(0, 0, cw, ch);

      // Warm horizon glow beneath the wave (follows the pointer)
      var grad = ctx2d.createRadialGradient(
        pointer.active ? pointer.x : cw * 0.5, ch * 0.78, 10,
        cw * 0.5, ch * 0.78, Math.max(cw * 0.6, 420)
      );
      grad.addColorStop(0, 'rgba(' + GLOW[0] + ',' + GLOW[1] + ',' + GLOW[2] + ',0.30)');
      grad.addColorStop(0.45, 'rgba(' + GLOW[0] + ',' + GLOW[1] + ',' + GLOW[2] + ',0.09)');
      grad.addColorStop(1, 'rgba(7, 7, 9, 0)');
      ctx2d.fillStyle = grad;
      ctx2d.fillRect(0, 0, cw, ch);

      // Expanding click ripples
      for (var ri = ripples.length - 1; ri >= 0; ri--) {
        ripples[ri].radius += 9;
        ripples[ri].alpha *= 0.96;
        if (ripples[ri].alpha < 0.02) ripples.splice(ri, 1);
      }

      // Poster scanlines (after the "Easy Does" print): thin ultramarine
      // lines that swell into slow, soft blotches; near the cursor (and in
      // click ripples) they thicken and warm toward peach.
      var pitch = cw < 640 ? 4 : 5;           // line spacing (fine)
      var ts = t * 0.3;                         // slow drift
      var seg = cw < 640 ? 6 : 8;             // horizontal resolution
      var rows = Math.ceil(ch / pitch);
      var cols = Math.ceil(cw / seg) + 1;
      for (var r = 0; r < rows; r++) {
        var y = r * pitch;
        var normY = y / ch;                     // 0 top -> 1 bottom
        var rowWarp = Math.sin(y * 0.011 + ts * 0.35) * 1.8;
        for (var c = 0; c < cols; c++) {
          var x = c * seg;
          // two slow interfering waves make the blotches
          var n = Math.sin(x * 0.0065 + ts * 0.45 + rowWarp) * Math.cos(y * 0.017 - ts * 0.3 + x * 0.002);
          var e = Math.max(0, n) * (0.35 + normY * 0.65);
          var warm = 0;
          if (pointer.active) {
            var pd = Math.hypot(x - pointer.x, y - pointer.y);
            if (pd < 200) { var prox = 1 - pd / 200; e = Math.min(1, e + prox * 0.8); warm = prox; }
          }
          for (var k = 0; k < ripples.length; k++) {
            var rp = ripples[k];
            var band = Math.max(0, 1 - Math.abs(Math.hypot(x - rp.x, y - rp.y) - rp.radius) / 40);
            if (band > 0) { e = Math.min(1, e + band * rp.alpha); warm = Math.max(warm, band * rp.alpha); }
          }
          var h = 0.4 + e * (pitch - 2.4);      // line thickness
          var alpha = 0.05 + e * 0.36;
          if (normY < 0.3) alpha *= normY / 0.3;
          var cr = Math.round(GLOW[0] + (ACC[0] - GLOW[0]) * warm);
          var cg = Math.round(GLOW[1] + (ACC[1] - GLOW[1]) * warm);
          var cb = Math.round(GLOW[2] + (ACC[2] - GLOW[2]) * warm);
          ctx2d.fillStyle = 'rgba(' + cr + ',' + cg + ',' + cb + ',' + alpha.toFixed(3) + ')';
          ctx2d.fillRect(x, y + (pitch - h) / 2, seg + 0.5, h);
        }
      }
    }

    startFooterLoop();
  }
})();

/* "Hear a beat" in the hero scrolls to the demo and starts it. */
(function () {
  var gate = document.getElementById('gate');
  if (!gate || gate.hidden || gate.classList.contains('is-share')) return;
  var hear = document.getElementById('hearLink');
  var play = document.getElementById('demoPlay');
  if (!hear || !play) return;
  hear.addEventListener('click', function () {
    if (play.classList.contains('is-playing') || play.classList.contains('is-loading')) return;
    setTimeout(function () { play.click(); }, 350);
  });
})();

/* On the landing page itself (samppl.space), Sign in is always offered; it
   opens the app's sign-in. */
(function () {
  var btn = document.getElementById('landingSignIn');
  if (!btn) return;
  var site = document.documentElement.getAttribute('data-site');
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? new URLSearchParams(location.search).get('site') : null;
  if (site === 'landing' || local === 'landing') btn.hidden = false;
})();


/* ------------------------------------------------------------------------
   Hero song cards (Luma-style): real songs floating around the message.
   Each one opens the app straight on that song.
------------------------------------------------------------------------ */
(function () {
  var gate = document.getElementById('gate');
  var site = document.documentElement.getAttribute('data-site');
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? new URLSearchParams(location.search).get('site') : null;
  if (site === 'app' || local === 'app' || !gate || gate.hidden || gate.classList.contains('is-share')) return;
  var wrap = document.getElementById('heroFloats');
  if (!wrap) return;
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Where the app lives (samppl.space -> app.samppl.space; local preview -> ?site=app)
  var appUrl = document.documentElement.getAttribute('data-app-url') || (local === 'landing' ? '/?site=app' : '/');

  // [youtube id, title, artist, slot]
  var SONGS = [
    ['UYIAfiVGluk', 'Hide and Seek', 'Imogen Heap', 'a'],
    ['djV11Xbc914', 'Take On Me', 'a-ha', 'b'],
    ['FTQbiNvZqaY', 'Africa', 'Toto', 'c'],
    ['OPf0YbXqDm0', 'Uptown Funk', 'Mark Ronson ft. Bruno Mars', 'd'],
    ['fJ9rUzIMcZQ', 'Bohemian Rhapsody', 'Queen', 'e'],
    ['5yBBaK1vGh4', 'Just for Now', 'Imogen Heap', 'f'],
    ['hTWKbfoikeg', 'Smells Like Teen Spirit', 'Nirvana', 'g'],
    ['YQHsXMglC9A', 'Hello', 'Adele', 'h'],
    ['kXYiU_JCYtU', 'Numb', 'Linkin Park', 'i'],
    ['1w7OgIMMRc4', 'Sweet Child O\' Mine', 'Guns N\' Roses', 'j'],
    ['4NRXx6U8ABQ', 'Blinding Lights', 'The Weeknd', 'k']   // the one peeking in from the top
  ];

  // More songs waiting in the wings: a supercharged card swaps to one of these.
  var POOL = [
    ['kJQP7kiw5Fk', 'Despacito', 'Luis Fonsi'],
    ['JGwWNGJdvx8', 'Shape of You', 'Ed Sheeran'],
    ['RgKAFK5djSk', 'See You Again', 'Wiz Khalifa'],
    ['60ItHLz5WEA', 'Faded', 'Alan Walker'],
    ['hT_nvWreIhg', 'Counting Stars', 'OneRepublic'],
    ['CevxZvSJLk8', 'Roar', 'Katy Perry'],
    ['fRh_vgS2dFE', 'Sorry', 'Justin Bieber'],
    ['e-ORhEE9VVg', 'Blank Space', 'Taylor Swift'],
    ['nfWlot6h_JM', 'Shake It Off', 'Taylor Swift'],
    ['09R8_2nJtjg', 'Sugar', 'Maroon 5'],
    ['YykjpeuMNEk', 'Hymn for the Weekend', 'Coldplay'],
    ['1G4isv_Fylg', 'Paradise', 'Coldplay'],
    ['PT2_F-1esPk', 'Closer', 'The Chainsmokers'],
    ['lp-EO5I60KA', 'Thinking Out Loud', 'Ed Sheeran'],
    ['2Vv-BfVoq4g', 'Perfect', 'Ed Sheeran'],
    ['dQw4w9WgXcQ', 'Never Gonna Give You Up', 'Rick Astley']
  ];

  function escapeText(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }

  // Put a song on a card (its link, artwork, title and a fresh key map).
  function fillCard(a, song, seed) {
    a._song = song;
    a.href = appUrl + '#song=' + encodeURIComponent(song[0]) + '&t=' + encodeURIComponent(song[2] + ' — ' + song[1]);
    a.setAttribute('aria-label', 'Play ' + song[1] + ' by ' + song[2] + ' in samppl');
    var marks = '';
    for (var k = 0; k < 12; k++) marks += '<i style="--i:' + k + '"' + ((k * 7 + seed * 3) % 5 === 0 ? ' class="on"' : '') + '></i>';
    a.innerHTML =
      '<span class="hf-art"><img src="https://i.ytimg.com/vi/' + song[0] + '/mqdefault.jpg" alt="" referrerpolicy="no-referrer">' +
      '<span class="hf-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 4.7v14.6a1 1 0 0 0 1.5.86l12-7.3a1 1 0 0 0 0-1.72l-12-7.3A1 1 0 0 0 7 4.7z"/></svg></span></span>' +
      '<span class="hf-meta"><b>' + escapeText(song[1]) + '</b><small>' + escapeText(song[2]) + '</small></span>' +
      '<span class="hf-marks" aria-hidden="true">' + marks + '</span>';
  }

  var cards = SONGS.map(function (song, i) {
    var a = document.createElement('a');
    a.className = 'hf-card hf-' + song[3];
    a.style.setProperty('--d', (i * 0.09).toFixed(2) + 's');
    fillCard(a, song, i);
    wrap.appendChild(a);
    return a;
  });

  // After a card is supercharged it fades away and comes back as a new song.
  // The new artwork is loaded first, so the card never shows up empty.
  function swapCard(a) {
    if (a._swapping || !POOL.length) return;
    a._swapping = true;
    var pick = POOL.splice(Math.floor(Math.random() * POOL.length), 1)[0];
    var img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.src = 'https://i.ytimg.com/vi/' + pick[0] + '/mqdefault.jpg';
    var ready = (img.decode ? img.decode() : Promise.resolve()).catch(function () {});
    a.classList.add('is-leaving');
    Promise.all([ready, new Promise(function (r) { setTimeout(r, 460); })]).then(function () {
      var old = a._song;
      fillCard(a, pick, Math.floor(Math.random() * 20));
      if (old) POOL.push([old[0], old[1], old[2]]);
      a.classList.remove('is-leaving');
      a.classList.add('is-entering');
      setTimeout(function () { a.classList.remove('is-entering'); a._swapping = false; }, 700);
    });
  }
  document.addEventListener('samppl:cardcharged', function (e) {
    if (e.detail && e.detail.card) swapCard(e.detail.card);
  });

  requestAnimationFrame(function () { wrap.classList.add('is-in'); });

  // Gentle parallax: cards drift a little with the pointer, deeper ones more.
  if (reduced) return;
  var hero = wrap.parentElement;
  var tx = 0, ty = 0, cx = 0, cy = 0, raf = null;
  hero.addEventListener('pointermove', function (e) {
    var r = hero.getBoundingClientRect();
    tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
    if (!raf) raf = requestAnimationFrame(step);
  });
  hero.addEventListener('pointerleave', function () { tx = 0; ty = 0; if (!raf) raf = requestAnimationFrame(step); });
  function step() {
    cx += (tx - cx) * 0.08;
    cy += (ty - cy) * 0.08;
    cards.forEach(function (c, i) {
      var depth = 6 + (i % 3) * 5;
      c.style.setProperty('--px', (-cx * depth).toFixed(2) + 'px');
      c.style.setProperty('--py', (-cy * depth).toFixed(2) + 'px');
    });
    raf = (Math.abs(tx - cx) > 0.002 || Math.abs(ty - cy) > 0.002) ? requestAnimationFrame(step) : null;
  }
})();


/* ------------------------------------------------------------------------
   Celebration: when the hero word becomes the samppl logo, a handful of
   little pop logos burst out around it and float away.
   Set HERO_BURST to false to keep the logo but drop the burst.
------------------------------------------------------------------------ */
(function () {
  var gate = document.getElementById('gate');
  var site = document.documentElement.getAttribute('data-site');
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? new URLSearchParams(location.search).get('site') : null;
  if (site === 'app' || local === 'app' || !gate || gate.hidden || gate.classList.contains('is-share')) return;
  var HERO_BURST = true;
  if (!HERO_BURST) return;
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return;
  var hero = document.querySelector('.l-hero');
  if (!hero) return;
  var layer = document.createElement('div');
  layer.className = 'hero-burst';
  layer.setAttribute('aria-hidden', 'true');
  hero.appendChild(layer);
  var LOGO = '<span class="brand-pop"><i>s</i><i>a</i><i>m</i><i>p</i><i>p</i><i>l</i></span>';

  // The song cards currently on screen, with their centres (hero coordinates).
  function visibleCards(hr) {
    return Array.prototype.slice.call(document.querySelectorAll('.hf-card')).map(function (c) {
      var r = c.getBoundingClientRect();
      if (!r.width || getComputedStyle(c).display === 'none') return null;
      return { el: c, x: r.left + r.width / 2 - hr.left, y: r.top + r.height * 0.42 - hr.top, hits: 0 };
    }).filter(Boolean);
  }

  // A card "eats" a logo: a quick swell, a peach/ultramarine ring, a light
  // sweep across it and its key map lighting up left to right.
  function supercharge(card) {
    if (card._swapping) return;
    card.classList.remove('is-charged');
    void card.offsetWidth;                 // restart if it is hit twice
    card.classList.add('is-charged');
    clearTimeout(card._chargeT);
    // once the charge has played, the card swaps itself for a new song
    card._chargeT = setTimeout(function () {
      card.classList.remove('is-charged');
      document.dispatchEvent(new CustomEvent('samppl:cardcharged', { detail: { card: card } }));
    }, 1150);
  }

  function shuffle(list) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = list[i]; list[i] = list[j]; list[j] = t;
    }
    return list;
  }

  function burst() {
    var gate = document.getElementById('gate');
    if (!gate || gate.hidden || gate.classList.contains('is-share')) return;
    var word = document.getElementById('heroWord');
    if (!word) return;
    var hr = hero.getBoundingClientRect();
    var wr = word.getBoundingClientRect();
    var ox = wr.left + wr.width / 2 - hr.left;
    var oy = wr.top + wr.height / 2 - hr.top;
    var small = hr.width < 640;

    // How many cards get fed this time is properly random: now and then
    // every card on screen (about 1 blast in 6), otherwise anywhere from one
    // card up to all but one.
    var cards = shuffle(visibleCards(hr));
    // Half the cards on screen by default (rounded up); about 1 blast in 6
    // feeds every card instead.
    var fed = !cards.length ? 0 :
      Math.random() < 0.17 ? cards.length : Math.ceil(cards.length * 0.5);
    var targets = cards.slice(0, fed);
    // enough logos for every fed card, plus a few strays as debris
    var n = Math.max(small ? 7 : 11, fed + (small ? 2 : 3));
    // directions of every card, so stray debris can steer clear of them
    var cardAngles = cards.map(function (c) { return Math.atan2(c.y - oy, c.x - ox); });
    function nearCard(ang) {
      return cardAngles.some(function (ca) {
        var d = Math.abs(Math.atan2(Math.sin(ang - ca), Math.cos(ang - ca)));
        return d < 0.26;                // ~15 degrees either side of a card
      });
    }
    var offscreen = Math.hypot(hr.width, hr.height);   // far enough to leave the hero

    for (var i = 0; i < n; i++) {
      var target = targets[i] || null;
      var el = document.createElement('span');
      el.className = 'hb-logo';
      el.innerHTML = LOGO;
      el.style.left = ox + 'px';
      el.style.top = oy + 'px';
      el.style.fontSize = (16 + Math.random() * 16).toFixed(0) + 'px';
      layer.appendChild(el);

      // One fixed direction for the whole trip.
      var ang, total;
      if (target) {
        ang = Math.atan2(target.y - oy, target.x - ox);
        total = Math.hypot(target.x - ox, target.y - oy);
      } else {
        // debris: a direction that misses every card; it just keeps going
        ang = (i / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.7;
        for (var tries = 0; tries < 12 && nearCard(ang); tries++) ang = Math.random() * Math.PI * 2;
        total = offscreen;
      }
      var ux = Math.cos(ang), uy = Math.sin(ang);
      // the blast radius: where the logo slows right down (back to the original size)
      var radius = Math.min(total * 0.62, (small ? 110 : 190) + Math.random() * (small ? 50 : 80));
      var rot = (Math.random() - 0.5) * 40;
      var base = 'translate(-50%, -50%) ';
      var at = function (d, sc, r) {    // d pixels along the line
        return base + 'translate(' + (ux * d).toFixed(1) + 'px, ' + (uy * d).toFixed(1) + 'px) scale(' + sc + ') rotate(' + r + 'deg)';
      };

      // One continuous flight along the line: very fast out, easing to a
      // slow (but never stopped) drift at the blast radius, then smoothly
      // speeding up into the card or off the edge. Built from a cubic
      // Hermite curve sampled into linear keyframes, so speed never jumps.
      var hit = !!target;
      var uR = 0.36;                          // when it reaches the blast radius
      var hB = 1 - uR;                        // the leg to the card / edge
      var rest = Math.max(1, total - radius);
      var vOut = 2.6 * radius / uR;           // launch speed
      var vMid = 0.1 * vOut;                  // slow drift at the radius (never zero)
      // After the drift it picks up right away and glides on. Into a card it
      // eases in to land softly; debris keeps speeding off the edge.
      var vIn = hit ? 0.35 * rest / hB : 1.7 * rest / hB;
      var herm = function (t, p0, p1, m0, m1, h) {
        var t2 = t * t, t3 = t2 * t;
        return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * h * m0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * h * m1;
      };
      var dist = function (u) {
        if (u <= uR) return herm(u / uR, 0, radius, vOut, vMid, uR);
        return herm((u - uR) / hB, radius, total, vMid, vIn, hB);
      };
      var smooth = function (x) { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
      // rotation only ever keeps turning the same way (no twist back)
      var spinTo = hit ? rot * 1.25 : rot * 2.5;
      var frames = [];
      for (var f = 0; f <= 30; f++) {
        var u = f / 30;
        var sc = 0.2 + 0.8 * smooth(u / 0.13);                     // grow in
        if (hit) sc *= 1 - 0.85 * smooth((u - 0.62) / 0.38);         // shrink into the card
        var rr = rot * smooth(u / uR) + (spinTo - rot) * smooth((u - uR) / hB);
        var op = Math.min(1, u / 0.06);
        if (hit) op *= 1 - smooth((u - 0.9) / 0.1);                  // melt into the card
        frames.push({ transform: at(dist(u), sc.toFixed(3), rr.toFixed(1)), opacity: op, offset: u });
      }
      var duration = hit ? 2200 + Math.random() * 200 : 2400 + Math.random() * 250;
      var anim = el.animate(frames, { duration: duration, delay: Math.random() * 140, fill: 'forwards' });
      (function (node, card, a) {
        var t = a.effect.getTiming();
        if (card) setTimeout(function () { supercharge(card.el); }, t.duration * 0.9 + (t.delay || 0));
        a.onfinish = function () { node.remove(); };
      })(el, target, anim);
    }
  }

  document.addEventListener('samppl:heroword', function (e) {
    if (e.detail && e.detail.logo) setTimeout(burst, 120);
  });
})();


/* "you love." in the closing line gets the same pop letters as the hero words. */
(function () {
  var em = document.querySelector('.l-big em');
  if (!em || !window.sampplPopLetters || em.classList.contains('is-popword')) return;  // already in the HTML
  em.innerHTML = window.sampplPopLetters(em.textContent.trim());
  em.classList.add('is-popword');
})();

/* Demo keys light up in the logo's colours: each key gets one (cycling
   pink, orange, yellow, green, cyan, peach), softened so a busy beat
   doesn't turn into a rainbow wall. */
(function () {
  var COLS = ['#FF5FA8', '#FF9A2E', '#FFD93D', '#8BEA3A', '#45D7FF', '#FFC9A8'];
  function tint() {
    var keys = document.querySelectorAll('#demoBoard .demo-key');
    if (!keys.length) return false;
    var marks = document.querySelectorAll('#demoTl i');
    keys.forEach(function (k, i) {
      var c = COLS[(i * 5 + Math.floor(i / 10)) % COLS.length];
      k.style.setProperty('--c', c);
      if (marks[i]) marks[i].style.setProperty('--c', c);
    });
    return true;
  }
  if (!tint()) document.addEventListener('DOMContentLoaded', function () { if (!tint()) setTimeout(tint, 300); });
})();
