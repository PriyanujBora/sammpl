function clamp(value, min, max) {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

/* ---------------------------------------------------------------------
   TOOLTIPS
   Anything with data-tip gets a small light pill (same look as the
   toast) after a short hover, or right away on keyboard focus. Mouse and
   pen only: touch screens skip them.
--------------------------------------------------------------------- */
export function setupTooltips() {
  let tip = document.createElement('div');
  tip.className = 'tip';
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

// Logo pop: replay the glitch on every hover-in and every tap. A class (not
// :hover/:active) so a quick tap doesn't cut it short and it always restarts.
export function bindBrandPop() {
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
