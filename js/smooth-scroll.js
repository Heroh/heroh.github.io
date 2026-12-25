/* Gentle scroll smoothing.
   Mouse-wheel steps are eased towards their destination instead of jumping.
   The page still scrolls natively (window.scrollTo), so sticky/fixed elements,
   the scrollbar, scroll-triggered animations and keyboard scrolling all behave
   normally. Also eases in-page anchor links (e.g. "View studies").
   Skipped on touch-only devices and with reduced motion. Load with `defer`. */
(function () {
  var EASE = 9;          // higher = snappier, lower = smoother (per-second rate)

  var mq = function (q) { return window.matchMedia && window.matchMedia(q).matches; };
  if (mq('(prefers-reduced-motion: reduce)') || !mq('(hover: hover) and (pointer: fine)')) return;

  var root = document.scrollingElement || document.documentElement;
  var target = root.scrollTop;
  var current = root.scrollTop;
  var frameId = 0;
  var lastFrame = 0;
  var lastSet = -1;            // last position *we* scrolled to

  function maxScroll() {
    return root.scrollHeight - window.innerHeight;
  }

  function clamp(v) {
    return Math.max(0, Math.min(maxScroll(), v));
  }

  function scrollToY(y) {
    window.scrollTo({ top: y, behavior: 'instant' });
    lastSet = root.scrollTop;    // browsers may round to device pixels
  }

  function tick(now) {
    frameId = 0;
    // Something else moved the page since our last frame (keyboard, scrollbar,
    // find-in-page…): hand control back instead of fighting it.
    if (lastSet >= 0 && Math.abs(root.scrollTop - lastSet) > 1) {
      target = current = root.scrollTop;
      return;
    }
    var dt = Math.min(Math.max((now - lastFrame) / 1000, 0), 0.05);
    lastFrame = now;
    current += (target - current) * (1 - Math.exp(-EASE * dt));
    if (Math.abs(target - current) < 0.5) {
      current = target;
    } else {
      frameId = requestAnimationFrame(tick);
    }
    scrollToY(current);
  }

  function animateTo(y) {
    target = clamp(y);
    if (!frameId) {
      current = lastSet = root.scrollTop;
      lastFrame = performance.now();
      frameId = requestAnimationFrame(tick);
    }
  }

  // Let nested scrollable areas (if any are ever added) scroll on their own.
  function insideScrollable(node, deltaY) {
    for (; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (node.nodeType !== 1) continue;
      var oy = getComputedStyle(node).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight) {
        if (deltaY < 0 ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight) return true;
      }
    }
    return false;
  }

  window.addEventListener('wheel', function (e) {
    if (e.ctrlKey || e.defaultPrevented) return;                 // pinch / ctrl+wheel zoom
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;         // horizontal scrolling
    if (insideScrollable(e.target, e.deltaY)) return;

    var delta = e.deltaY;
    if (e.deltaMode === 1) delta *= 16;                          // lines -> px
    else if (e.deltaMode === 2) delta *= window.innerHeight;     // pages -> px

    e.preventDefault();
    // Continue from the in-flight target so fast wheel spins add up
    animateTo((frameId ? target : root.scrollTop) + delta);
  }, { passive: false });

  // Keyboard, scrollbar dragging, find-in-page etc.: stop easing and follow along.
  window.addEventListener('scroll', function () {
    if (Math.abs(root.scrollTop - lastSet) < 1) return;          // our own scroll
    if (frameId) { cancelAnimationFrame(frameId); frameId = 0; }
    target = current = root.scrollTop;
  }, { passive: true });

  // Ease same-page anchor links too ("View studies", "where")
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var link = e.target.closest && e.target.closest('a[href^="#"]');
    if (!link) return;
    var hash = link.getAttribute('href');
    if (hash === '#') return;                                     // placeholder links
    var dest = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!dest) return;
    e.preventDefault();
    // Respect scroll-margin-top (set in CSS so targets clear the sticky header)
    var margin = parseFloat(getComputedStyle(dest).scrollMarginTop) || 0;
    animateTo(dest.getBoundingClientRect().top + root.scrollTop - margin);
    try { history.pushState(null, '', hash); } catch (err) { /* e.g. file:// pages */ }
  });
})();
