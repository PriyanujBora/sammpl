import { CANON, LAYOUTS, charFromEvent } from '@samppl/shared/src/keys'
import { bindBrandPop, setupTooltips } from '@samppl/ui/src/interactions'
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

const appUrl = document.documentElement.dataset.appUrl
function openStudio() { location.href = appUrl + location.hash }

function previewKey(event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'Enter' || event.key === ' ') {
    if (event.target.closest?.('button,a')) return
    event.preventDefault()
    if (event.type === 'keydown') openStudio()
    return
  }
  demoKey(CANON.indexOf(charFromEvent(event)), event.type === 'keydown')
}

async function playDemo() {
  const button = document.getElementById('demoPlay')
  const label = document.getElementById('demoPlayLabel')
  button.classList.add('is-loading')
  label.textContent = 'Loading the samppl…'
  stopDemo()
  window.removeEventListener('keydown', previewKey)
  window.removeEventListener('keyup', previewKey)
  if (!document.getElementById('demoStyle')) {
    const style = document.createElement('link')
    style.id = 'demoStyle'
    style.rel = 'stylesheet'
    style.href = document.documentElement.dataset.studioStyle
    document.head.insertBefore(style, document.querySelector('link[rel=stylesheet]'))
  }
  try {
    // The studio entry boots the same engine that plays shared links.
    await import(/* @vite-ignore */ document.documentElement.dataset.studio)
  } catch (error) {
    console.error('Could not load the demo', error)
    button.classList.remove('is-loading')
    label.textContent = 'Try again'
    listen()
  }
}

function listen() {
  window.addEventListener('keydown', previewKey)
  window.addEventListener('keyup', previewKey)
  document.getElementById('demoPlay').addEventListener('click', playDemo, { once: true })
}

if (location.hash.startsWith('#s=')) location.replace(appUrl + location.hash)
else {
  bindBrandPop()
  setupTooltips()
  buildDemo()
  startHeroWords()
  listen()
  document.querySelectorAll('#gateBtn, .js-start').forEach(button => button.addEventListener('click', openStudio))
  document.getElementById('landingSignIn').addEventListener('click', () => {
    const url = new URL(appUrl, location.href)
    url.searchParams.set('signin', '1')
    location.href = url.href
  })
}
