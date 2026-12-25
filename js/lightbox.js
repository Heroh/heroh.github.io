/* Lightbox — the full-screen image viewer, shared by the gallery page
   (js/gallery.js) and article figures (js/article-figures.js).

     var viewer = Lightbox({
       label: 'Gallery — image viewer',      // accessible name of the dialog
       title: 'Gallery',                      // caption fallback
       images: [{ src, alt, caption, video }],// caption falls back to alt, then title;
                                              // video: [{ src, type }] plays instead of
                                              // the image (src is then its poster)
       returnFocus: function (i) { return el; }, // element to focus on close
       browse: true                           // false: one image at a time, no
                                              // prev / next, counter or swipe
     });
     viewer.open(0);
     viewer.setImages(list);                  // swap the set (e.g. after filtering)

   Click the image to zoom in (move the mouse, or drag on touch, to look
   around); click again to zoom out. Prev / next buttons, arrow keys and swipes
   change image; Esc, Close or a click beside the image exits. The buttons live
   in fixed bars above and below the image area, so they never move whatever
   the image's shape.

   Not a native <dialog>: that renders in the browser's top layer, above the
   custom cursor (js/cursor.js), which would then disappear in the viewer.
   Load with `defer`, before the script that uses it. */
(function () {
  var mq = function (q) { return window.matchMedia && window.matchMedia(q).matches; };

  // Diagonal "expand" arrows; currentColor follows the button's text colour.
  // Shared with the thumbnails' hint buttons.
  var EXPAND_ICON =
    '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">' +
    '<path d="M9.5 1.5H14.5V6.5M14.5 1.5L9 7M6.5 14.5H1.5V9.5M1.5 14.5L7 9" fill="none" ' +
    'stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function Lightbox(opts) {
    var images = opts.images || [];
    var count = images.length;
    var title = opts.title || '';
    var returnFocus = opts.returnFocus || function () { return null; };
    var browse = opts.browse !== false;
    var canStep = browse && count > 1;
    var reduceMotion = mq('(prefers-reduced-motion: reduce)');
    var touchFirst = mq('(hover: none)');

    var lb = document.createElement('div');
    lb.className = 'lightbox' + (browse ? '' : ' lightbox-single');
    lb.hidden = true;
    lb.setAttribute('role', 'dialog');
    lb.setAttribute('aria-modal', 'true');
    lb.setAttribute('aria-label', opts.label || 'Image viewer');
    lb.innerHTML =
      '<div class="lightbox-top">' +
        '<div class="lightbox-meta">' +
          '<p class="lightbox-caption"></p>' +
          '<p class="lightbox-hint"></p>' +
        '</div>' +
        '<button type="button" class="button-compact lightbox-close">Close ✕</button>' +
      '</div>' +
      '<div class="lightbox-stage">' +
        '<img class="lightbox-img is-loading" role="button" tabindex="0" alt="" />' +
        '<video class="lightbox-img lightbox-video" muted loop playsinline controls hidden></video>' +
      '</div>' +
      (browse
        ? '<div class="lightbox-bottom">' +
            '<button type="button" class="button-compact lightbox-prev">← Prev</button>' +
            '<p class="lightbox-counter" aria-live="polite"></p>' +
            '<button type="button" class="button-compact lightbox-next">Next →</button>' +
          '</div>'
        : '');
    document.body.appendChild(lb);

    var stage = lb.querySelector('.lightbox-stage');
    var view = lb.querySelector('img.lightbox-img');
    var vid = lb.querySelector('.lightbox-video');
    var caption = lb.querySelector('.lightbox-caption');
    var hintEl = lb.querySelector('.lightbox-hint');
    var counter = lb.querySelector('.lightbox-counter');
    var closeBtn = lb.querySelector('.lightbox-close');
    var prevBtn = lb.querySelector('.lightbox-prev');
    var nextBtn = lb.querySelector('.lightbox-next');

    // Swap the image set. With fewer than two images prev / next keep their
    // space so the bar doesn't change shape; they're just hidden.
    function setImages(list) {
      images = list || [];
      count = images.length;
      canStep = browse && count > 1;
      if (browse) prevBtn.style.visibility = nextBtn.style.visibility = canStep ? '' : 'hidden';
    }
    setImages(images);

    var current = 0;
    var isOpen = false;
    var zoomed = false;
    var scale = 1;
    var origin = { x: 0.5, y: 0.5 };   // zoom focus, 0..1 across the image
    var inerted = [];
    var loadId = 0;
    var hideTimer = 0;
    var drag = null;
    var suppressClick = false;

    var VERB = touchFirst ? 'Tap' : 'Click';
    var LOOK = touchFirst ? 'Drag to look around' : 'Move to look around';

    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function clamp01(v) { return Math.max(0, Math.min(1, v)); }

    function isVideo() { return !!(images[current] && images[current].video); }

    function updateLabels() {
      var alt = images[current].alt;
      if (isVideo()) {
        vid.setAttribute('aria-label', alt || title);
        hintEl.textContent = 'Video';
        return;
      }
      view.setAttribute('aria-label', (zoomed ? 'Zoom out' : 'Zoom in') + (alt ? ': ' + alt : ''));
      hintEl.textContent = zoomed
        ? LOOK + ' · ' + VERB.toLowerCase() + ' to zoom out'
        : VERB + ' the image to zoom';
    }

    function applyTransform() {
      view.style.transformOrigin = (origin.x * 100) + '% ' + (origin.y * 100) + '%';
      view.style.transform = zoomed ? 'scale(' + scale + ')' : '';
    }

    // Point on screen -> zoom focus. offsetLeft/Width are the image's untransformed
    // box inside the stage, so this stays right while zoomed.
    function originFromPoint(x, y) {
      var r = stage.getBoundingClientRect();
      origin.x = clamp01((x - r.left - view.offsetLeft) / view.offsetWidth);
      origin.y = clamp01((y - r.top - view.offsetTop) / view.offsetHeight);
    }

    function setZoom(on, point) {
      zoomed = !!on && !isVideo() && view.naturalWidth > 0;
      if (zoomed) {
        // Up to the image's real pixel size, at least 2x, at most 4x
        scale = Math.min(4, Math.max(2, view.naturalWidth / view.offsetWidth));
        if (point) originFromPoint(point.x, point.y);
        else origin.x = origin.y = 0.5;
      }
      applyTransform();
      lb.classList.toggle('is-zoomed', zoomed);
      updateLabels();
    }

    function show(i) {
      current = (i + count) % count;
      var image = images[current];
      setZoom(false);                 // also refreshes the labels for the new image
      if (counter) counter.textContent = pad(current + 1) + ' / ' + pad(count);
      caption.textContent = image.caption || image.alt || title;

      var id = ++loadId;
      if (image.video) {
        // Video: plays muted on a loop (paused with reduced motion; it has controls)
        view.hidden = true;
        vid.hidden = false;
        vid.poster = image.src;
        vid.innerHTML = '';
        image.video.forEach(function (v) {
          var source = document.createElement('source');
          source.src = v.src;
          if (v.type) source.type = v.type;
          vid.appendChild(source);
        });
        vid.load();
        if (!reduceMotion) {
          var playing = vid.play();
          if (playing && playing.catch) playing.catch(function () {});
        }
        return;
      }
      stopVideo();
      view.hidden = false;

      var started = performance.now();
      view.classList.add('is-loading');
      var pre = new Image();
      pre.onload = pre.onerror = function () {
        if (id !== loadId) return;
        // Give the previous image time to fade out before swapping
        var wait = Math.max(0, (reduceMotion ? 0 : 180) - (performance.now() - started));
        setTimeout(function () {
          if (id !== loadId) return;
          view.src = image.src;
          view.alt = image.alt || '';
          view.classList.remove('is-loading');
        }, wait);
      };
      pre.src = image.src;

      // Warm up the neighbours so prev/next feel instant
      if (canStep) {
        new Image().src = images[(current + 1) % count].src;
        new Image().src = images[(current - 1 + count) % count].src;
      }
    }

    function stopVideo() {
      if (vid.hidden) return;
      vid.pause();
      vid.innerHTML = '';
      vid.removeAttribute('poster');
      vid.load();                      // drops the old source
      vid.hidden = true;
    }

    function open(i) {
      if (!count) return;
      clearTimeout(hideTimer);
      show(i);
      lb.hidden = false;
      void lb.offsetWidth;            // commit the hidden state so the fade-in runs
      lb.classList.add('is-open');
      document.documentElement.classList.add('is-lightbox-open');
      // Everything behind the viewer is out of reach for keyboard / screen readers
      Array.prototype.forEach.call(document.body.children, function (el) {
        if (el !== lb && !el.inert) { el.inert = true; inerted.push(el); }
      });
      isOpen = true;
      closeBtn.focus({ preventScroll: true });
    }

    function close() {
      if (!isOpen) return;
      isOpen = false;
      setZoom(false);
      if (!vid.hidden) vid.pause();
      lb.classList.remove('is-open');
      document.documentElement.classList.remove('is-lightbox-open');
      inerted.forEach(function (el) { el.inert = false; });
      inerted = [];
      hideTimer = setTimeout(function () { lb.hidden = true; }, reduceMotion ? 0 : 400);

      // Back to the thumbnail of the image that was showing
      var item = returnFocus(current);
      if (!item) return;
      item.focus({ preventScroll: true });
      var r = item.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) item.scrollIntoView({ block: 'center' });
    }

    closeBtn.addEventListener('click', close);
    if (browse) {
      prevBtn.addEventListener('click', function () { show(current - 1); });
      nextBtn.addEventListener('click', function () { show(current + 1); });
    }

    // Keyboard: Esc, arrows, and keep Tab inside the viewer
    document.addEventListener('keydown', function (e) {
      if (!isOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (zoomed) setZoom(false); else close();
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && canStep) {
        e.preventDefault();
        show(current + (e.key === 'ArrowRight' ? 1 : -1));
      } else if (e.key === 'Tab') {
        var focusables = [closeBtn, isVideo() ? vid : view].concat(canStep ? [prevBtn, nextBtn] : []);
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    view.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setZoom(!zoomed);
      }
    });

    // Pointer: click/tap to zoom, mouse-move or drag to pan, swipe to change image
    stage.addEventListener('pointerdown', function (e) {
      drag = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY,
               moved: false, touch: e.pointerType !== 'mouse' };
    });

    stage.addEventListener('pointermove', function (e) {
      if (drag && (Math.abs(e.clientX - drag.x) > 6 || Math.abs(e.clientY - drag.y) > 6)) drag.moved = true;
      if (zoomed) {
        if (e.pointerType === 'mouse') {
          originFromPoint(e.clientX, e.clientY);
          applyTransform();
        } else if (drag) {
          // Moving the focus by d shifts the picture by -(scale - 1) * d,
          // so this keeps the picture under the finger.
          lb.classList.add('is-dragging');
          origin.x = clamp01(origin.x - (e.clientX - drag.lastX) / ((scale - 1) * view.offsetWidth));
          origin.y = clamp01(origin.y - (e.clientY - drag.lastY) / ((scale - 1) * view.offsetHeight));
          applyTransform();
        }
      }
      if (drag) { drag.lastX = e.clientX; drag.lastY = e.clientY; }
    });

    stage.addEventListener('pointerup', function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      var dy = e.clientY - drag.y;
      if (!zoomed && drag.touch && canStep && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        show(current + (dx < 0 ? 1 : -1));
      }
      suppressClick = drag.moved;
      drag = null;
      lb.classList.remove('is-dragging');
    });

    stage.addEventListener('pointercancel', function () {
      drag = null;
      lb.classList.remove('is-dragging');
    });

    stage.addEventListener('click', function (e) {
      if (suppressClick) { suppressClick = false; return; }
      if (e.target === vid) return;   // its own controls handle clicks
      if (e.target === view) setZoom(!zoomed, { x: e.clientX, y: e.clientY });
      else if (zoomed) setZoom(false);
      else close();                   // click on the empty space around the image
    });

    // The page behind must not scroll (also stops js/smooth-scroll.js, which
    // skips wheel events that were already handled)
    lb.addEventListener('wheel', function (e) { e.preventDefault(); }, { passive: false });

    return { open: open, close: close, setImages: setImages };
  }

  Lightbox.EXPAND_ICON = EXPAND_ICON;
  window.Lightbox = Lightbox;
})();
