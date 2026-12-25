/* Smoothed custom cursor.
   Browsers can't animate the real cursor, so this hides it and draws the
   arrow / hand SVGs in an element that eases towards the mouse position.
   Shows the hand over anything clickable (same list as the CSS fallback).
   Skipped on touch-only devices; the native SVG cursors from the CSS stay in
   place if this script doesn't run. Load with `defer`. */
(function () {
  var SMOOTHING = 40;   // higher = snappier, lower = floatier (per-second rate)

  var POINTER_SELECTOR = [
    'a', 'button:not(:disabled)', 'label', 'summary', '[role="button"]',
    'input[type="submit"]', 'input[type="button"]',
    'input[type="checkbox"]', 'input[type="radio"]', 'select'
  ].join(',');

  var mq = function (q) { return window.matchMedia && window.matchMedia(q).matches; };
  if (!mq('(hover: hover) and (pointer: fine)')) return;
  // With reduced motion: same custom cursor, no easing.
  var reduceMotion = mq('(prefers-reduced-motion: reduce)');

  var el = document.createElement('div');
  el.className = 'cursor';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML =
    '<img class="cursor-img cursor-img-default" src="images/cursor-default.svg" alt="">' +
    '<img class="cursor-img cursor-img-pointer" src="images/cursor-pointer.svg" alt="">';
  document.body.appendChild(el);
  document.documentElement.classList.add('has-custom-cursor');

  var target = { x: 0, y: 0 };
  var pos = { x: 0, y: 0 };
  var visible = false;
  var frameId = 0;
  var lastFrame = 0;

  function setPointerState(node) {
    var isPointer = !!(node && node.closest && node.closest(POINTER_SELECTOR));
    el.classList.toggle('is-pointer', isPointer);
  }

  function place() {
    el.style.transform = 'translate3d(' + pos.x + 'px,' + pos.y + 'px,0)';
  }

  function tick(now) {
    frameId = 0;
    var dt = Math.min(Math.max((now - lastFrame) / 1000, 0), 0.05);
    lastFrame = now;
    // Frame-rate independent easing towards the real mouse position
    var k = reduceMotion ? 1 : 1 - Math.exp(-SMOOTHING * dt);
    pos.x += (target.x - pos.x) * k;
    pos.y += (target.y - pos.y) * k;
    if (Math.abs(target.x - pos.x) < 0.05 && Math.abs(target.y - pos.y) < 0.05) {
      pos.x = target.x;
      pos.y = target.y;
    } else {
      frameId = requestAnimationFrame(tick);
    }
    place();
  }

  function kick() {
    if (!frameId) {
      lastFrame = performance.now();
      frameId = requestAnimationFrame(tick);
    }
  }

  function hide() {
    visible = false;
    el.classList.remove('is-visible');
  }

  window.addEventListener('pointermove', function (e) {
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    target.x = e.clientX;
    target.y = e.clientY;
    if (!visible) {
      // Appear exactly at the mouse instead of gliding in from the old spot
      pos.x = target.x;
      pos.y = target.y;
      place();
      visible = true;
      el.classList.add('is-visible');
    }
    setPointerState(e.target);
    kick();
  }, { passive: true });

  // Content moves under a still mouse when scrolling, so re-check what's under it
  window.addEventListener('scroll', function () {
    if (visible) setPointerState(document.elementFromPoint(target.x, target.y));
  }, { passive: true });

  document.documentElement.addEventListener('mouseleave', hide);
  window.addEventListener('blur', hide);
})();
