/* Gallery page: builds the grid, the filters and the image viewer for
   gallery.html?g=<key>, from the data in js/gallery-data.js (no key or an
   unknown one shows window.GALLERY_DEFAULT, or else the first gallery).

   Two layouts:
   - Bento (project galleries): tiles alternate 16:9 / 9:16 by position.
   - Mixed (a gallery whose images have `type` / `project` / `shape`): each
     tile takes its image's own shape (landscape / portrait / square) and the
     grid packs them, so any filtered subset still lays out cleanly.

   Filters: one row of chips per field in FILTER_GROUPS (currently just
   `type`), shown when the gallery's images have at least two different
   values for it. Chips are multi-select: the grid shows images matching any
   selected chip. "All" (or unselecting the last chip) resets the row. The
   selection is kept in the URL (gallery.html?g=misc&type=logo,print) so a
   filtered view can be linked to.

   Click a thumbnail to open it in the shared image viewer (js/lightbox.js:
   zoom, pan, prev / next, keyboard and swipe); prev / next only step through
   the images currently shown.
   Load with `defer`, after js/gallery-data.js and js/lightbox.js. */
(function () {
  var grid = document.getElementById('gallery-grid');
  if (!grid) return;

  var galleries = window.GALLERIES || {};
  var tagDefs = window.GALLERY_TAGS || {};
  var keys = Object.keys(galleries);
  if (!keys.length) return;

  // Unknown or missing ?g= falls back to the default gallery (then the first one)
  var params = new URLSearchParams(window.location.search);
  var key = params.get('g');
  var fallback = galleries[window.GALLERY_DEFAULT] ? window.GALLERY_DEFAULT : keys[0];
  var gallery = galleries[keys.indexOf(key) >= 0 ? key : fallback];

  // Canonical URL for search engines: one address per gallery, without filter
  // parameters (?type=…). The default gallery is plain gallery.html.
  var shownKey = keys.indexOf(key) >= 0 ? key : fallback;
  var canonical = document.querySelector('link[rel="canonical"]');
  if (canonical) {
    canonical.href = 'https://dandsgns.com/gallery.html' + (shownKey === window.GALLERY_DEFAULT ? '' : '?g=' + shownKey);
  }

  var titleEl = document.getElementById('gallery-title');
  var tagsEl = document.getElementById('gallery-tags');
  var filtersEl = document.getElementById('gallery-filters');

  var images = gallery.images || [];
  var count = images.length;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Filter rows, in display order: data field + its name for screen readers
  // ("Filter by type"). Add { field: 'project', label: 'Project' } for a
  // project row; images already carry `project`.
  var FILTER_GROUPS = [
    { field: 'type', label: 'Type' }
  ];

  function slug(v) {
    return String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  // Distinct values per row, in first-seen order; a row needs two or more
  var groups = FILTER_GROUPS.map(function (g) {
    var seen = {};
    var values = [];
    images.forEach(function (im) {
      var v = im[g.field];
      if (v && !seen[v]) { seen[v] = true; values.push(v); }
    });
    return { field: g.field, label: g.label, values: values, selected: [], chips: [] };
  }).filter(function (g) { return g.values.length > 1; });

  var mixed = groups.length > 0 || images.some(function (im) { return im.shape; });


  /* 1. Page header ========================================================= */

  document.title = 'dan.dsgns - ' + gallery.title;
  titleEl.textContent = gallery.title;

  (gallery.tags || []).forEach(function (name) {
    var def = tagDefs[name] || {};
    var tag = document.createElement('div');
    tag.className = 'info-tag';
    if (def.icon) {
      var icon = document.createElement('img');
      icon.src = def.icon;
      icon.alt = '';
      icon.width = def.width || 15;
      icon.className = 'info-tag-icon';
      tag.appendChild(icon);
    }
    var label = document.createElement('p');
    label.className = 'tag-label';
    label.textContent = name;
    tag.appendChild(label);
    tagsEl.appendChild(tag);
  });


  /* 2. Grid ================================================================ */

  if (mixed) grid.classList.add('gallery-grid-mixed');

  // Landscape / portrait / square from the image's real size, for images
  // without a `shape` in the data (applied once the file has loaded)
  function shapeOf(w, h) {
    var r = w / h;
    return r > 1.2 ? 'landscape' : r < 0.83 ? 'portrait' : 'square';
  }

  function setShape(item, shape) {
    item.classList.remove('is-landscape', 'is-portrait', 'is-square');
    item.classList.add('is-' + shape);
  }

  var visible = images.map(function (_, i) { return i; });   // indices shown, in order

  var items = images.map(function (image, i) {
    var item = document.createElement('button');
    item.type = 'button';
    item.className = 'gallery-item';
    item.setAttribute('aria-label', 'Open image' + (image.alt ? ': ' + image.alt : ''));
    // Reveal-on-scroll (js/site.js runs after this, on DOMContentLoaded)
    item.setAttribute('data-reveal', 'bottom');
    item.setAttribute('data-reveal-delay', String(Math.min(600 + i * 80, 1400)));

    var img = document.createElement('img');
    img.className = 'gallery-item-img media-img';
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    // fit: 'contain' shows the whole image in the tile instead of cropping it
    if (image.fit === 'contain') item.classList.add('is-contain');

    if (mixed) {
      setShape(item, image.shape || 'square');
      if (!image.shape) {
        img.addEventListener('load', function () {
          if (img.naturalWidth) setShape(item, shapeOf(img.naturalWidth, img.naturalHeight));
        });
      }
    }
    // Grid shows the small thumbnail when there is one; the viewer uses src
    img.src = image.thumb || image.src;

    var hint = document.createElement('span');
    hint.className = 'button-compact media-hint';   // looks like the site's buttons
    hint.setAttribute('aria-hidden', 'true');
    hint.innerHTML = 'Expand' + Lightbox.EXPAND_ICON;

    item.appendChild(img);
    item.appendChild(hint);
    item.addEventListener('click', function () {
      var pos = visible.indexOf(i);
      if (pos >= 0) viewer.open(pos);
    });
    grid.appendChild(item);
    return item;
  });

  if (!count) return;


  /* 3. Viewer ============================================================== */

  var viewer = Lightbox({
    label: gallery.title + ' — image viewer',
    title: gallery.title,
    images: images,
    returnFocus: function (pos) { return items[visible[pos]]; }
  });


  /* 4. Filters ============================================================= */

  if (!groups.length || !filtersEl) return;

  var countEl;
  var switchTimer = 0;

  // In each row: nothing selected = everything; otherwise any selected value
  function matches(image, except) {
    return groups.every(function (g) {
      return g === except || !g.selected.length || g.selected.indexOf(image[g.field]) >= 0;
    });
  }

  function updateChips() {
    groups.forEach(function (g) {
      g.chips.forEach(function (chip) {
        var v = chip.value;
        var on = v === null ? !g.selected.length : g.selected.indexOf(v) >= 0;
        chip.el.setAttribute('aria-pressed', String(on));
        // With several rows: a value is available if some image has it and
        // matches the other rows (one row: always available)
        chip.el.disabled = v !== null && !images.some(function (im) {
          return im[g.field] === v && matches(im, g);
        });
      });
    });
  }

  function updateUrl() {
    var p = new URLSearchParams(window.location.search);
    groups.forEach(function (g) {
      if (!g.selected.length) p.delete(g.field);
      else p.set(g.field, g.selected.map(slug).join(','));
    });
    var qs = p.toString().replace(/%2C/g, ',');
    history.replaceState(null, '', window.location.pathname + (qs ? '?' + qs : '') + window.location.hash);
  }

  function apply(animate) {
    visible = [];
    images.forEach(function (im, i) { if (matches(im)) visible.push(i); });
    viewer.setImages(visible.map(function (i) { return images[i]; }));
    updateChips();
    var n = visible.length;
    countEl.textContent = n + (n === 1 ? ' image' : ' images');

    function swap() {
      items.forEach(function (item, i) { item.hidden = visible.indexOf(i) < 0; });
      grid.classList.remove('is-switching');
    }
    clearTimeout(switchTimer);
    if (animate && !reduceMotion) {
      // Fade the grid out, swap the tiles, fade back in (see .is-switching)
      grid.classList.add('is-switching');
      switchTimer = setTimeout(swap, 200);
    } else {
      swap();
    }
  }

  // "All" clears the row; a value toggles. Unselecting the last one = All.
  function toggle(g, value) {
    if (value === null) {
      if (!g.selected.length) return;
      g.selected = [];
    } else {
      var at = g.selected.indexOf(value);
      if (at >= 0) g.selected.splice(at, 1); else g.selected.push(value);
    }
    updateUrl();
    apply(true);
  }

  // Build the rows: chips only ("All" first); the row's name is for screen readers
  groups.forEach(function (g) {
    var row = document.createElement('div');
    row.className = 'gallery-filter-row';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Filter by ' + g.label.toLowerCase());

    var chipsEl = document.createElement('div');
    chipsEl.className = 'gallery-filter-chips';
    [null].concat(g.values).forEach(function (v) {
      var el = document.createElement('button');
      el.type = 'button';
      el.className = 'filter-chip';
      el.textContent = v === null ? 'All' : v;
      el.addEventListener('click', function () { toggle(g, v); });
      chipsEl.appendChild(el);
      g.chips.push({ value: v, el: el });
    });
    row.appendChild(chipsEl);
    filtersEl.appendChild(row);
  });

  countEl = document.createElement('p');
  countEl.className = 'gallery-filter-count';
  countEl.setAttribute('aria-live', 'polite');
  filtersEl.appendChild(countEl);

  // Start from the URL (?type=logo,print); unknown values are ignored
  groups.forEach(function (g) {
    var want = (params.get(g.field) || '').split(',').filter(Boolean);
    g.values.forEach(function (v) {
      if (want.indexOf(slug(v)) >= 0) g.selected.push(v);
    });
  });
  // A link combining values that never occur together: keep the first row's choice
  if (!images.some(function (im) { return matches(im); })) {
    groups.slice(1).forEach(function (g) { g.selected = []; });
  }

  filtersEl.hidden = false;
  apply(false);
})();
