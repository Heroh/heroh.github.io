/* dan.dsgns — site script
   Load in <head> without defer/async so the theme is applied before first paint.
   1. Theme (dark / light) + toggle button
   2. Reveal-on-scroll animations
   3. Image fade-in
*/
(function () {
  var root = document.documentElement;

  // Lets CSS hide [data-reveal] elements only when this script runs.
  root.classList.add('js');


  /* 1. Theme ============================================================== */

  var STORAGE_KEY = 'theme';
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function getStored() {
    try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
  }

  function setStored(value) {
    try { localStorage.setItem(STORAGE_KEY, value); } catch (e) { /* storage blocked */ }
  }

  function systemTheme() {
    return media && media.matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    var btn = document.getElementById('theme-toggle');
    if (btn) {
      var isDark = theme === 'dark';
      btn.setAttribute('aria-pressed', String(isDark));
      btn.setAttribute('title', isDark ? 'Switch to light mode' : 'Switch to dark mode');
    }
  }

  // Saved choice first, otherwise the OS preference.
  applyTheme(getStored() || systemTheme());

  // Follow OS changes until the visitor picks a theme themselves.
  if (media) {
    var onSystemChange = function () { if (!getStored()) applyTheme(systemTheme()); };
    if (media.addEventListener) media.addEventListener('change', onSystemChange);
    else if (media.addListener) media.addListener(onSystemChange);
  }

  function mountToggle() {
    if (document.getElementById('theme-toggle')) return;
    var btn = document.createElement('button');
    btn.id = 'theme-toggle';
    btn.className = 'theme-toggle';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Dark mode');
    btn.innerHTML = '<span class="theme-toggle-plate" aria-hidden="true"><span class="theme-toggle-rocker"></span></span>';
    btn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      setStored(next);
      applyTheme(next);
    });
    document.body.appendChild(btn);
    applyTheme(root.getAttribute('data-theme'));
  }


  /* 2. Reveal on scroll ===================================================
     <div data-reveal="bottom" data-reveal-delay="400">
     Direction: top | bottom | left | right. Delay is in ms, counted from page
     load: the intro sequence plays in order on load, and anything scrolled
     to later appears straight away instead of waiting out its delay. */

  function initReveal() {
    var els = document.querySelectorAll('[data-reveal]');

    function reveal(el) {
      var delay = parseInt(el.getAttribute('data-reveal-delay'), 10) || 0;
      var remaining = Math.max(0, delay - performance.now());
      el.style.setProperty('--reveal-delay', Math.round(remaining) + 'ms');
      el.classList.add('is-revealed');
    }

    if (!('IntersectionObserver' in window)) {
      Array.prototype.forEach.call(els, reveal);
      return;
    }

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        reveal(entry.target);
        observer.unobserve(entry.target);
      });
    });

    Array.prototype.forEach.call(els, function (el) { observer.observe(el); });
  }


  /* 3. Image fade-in =====================================================
     CSS keeps images transparent until they're marked .is-loaded, then fades
     them in. Load and error events don't bubble, so one listener in the
     capture phase catches every image, including ones added later
     (gallery tiles, the viewer). This script runs in <head>, before any
     image can load; the sweep on ready is a safety net. */

  function markLoaded(e) {
    var el = e.target;
    if (el && el.tagName === 'IMG') el.classList.add('is-loaded');
  }
  document.addEventListener('load', markLoaded, true);
  document.addEventListener('error', markLoaded, true);

  function sweepImages() {
    Array.prototype.forEach.call(document.images, function (img) {
      if (img.complete && (img.naturalWidth || !img.currentSrc)) img.classList.add('is-loaded');
    });
  }


  function onReady() {
    sweepImages();
    mountToggle();
    initReveal();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady);
  else onReady();
})();
