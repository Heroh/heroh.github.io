/* Holofoil — pastel holographic foil for every `.holofoil` panel (WebGL):
   the study cards' info panels, the work tiles' info panels, the gallery intro.
   Coral → cream → lavender → violet → blue gradient that shifts with the
   pointer, plus halftone dots, crackle lines, a moving glare and grain.
   Falls back to the panel's CSS background if WebGL isn't available.
   Load with `defer`. */
(function () {
  var panels = document.querySelectorAll('.holofoil');
  if (!panels.length) return;

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Render resolution in device pixels per CSS pixel, capped. The foil is
  // soft, so 1 holds up even on 2x screens and costs a quarter of the GPU work
  // of rendering at 2x. Raise it (up to 2) for crisper halftone dots and grain.
  var MAX_SCALE = 1;
  // Panels that aren't hovered shimmer at this frame rate; the hovered one
  // runs at the display's full rate.
  var IDLE_FPS = 30;

  // Read a foil colour token from the stylesheet as a GLSL vec3 literal.
  // The fallback (same value as the CSS) is used if the token is missing.
  var rootStyle = getComputedStyle(document.documentElement);
  function foilColor(i, fallback) {
    var hex = rootStyle.getPropertyValue('--foil-' + i).trim() || fallback;
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex) ? hex.slice(1) : fallback.slice(1);
    if (m.length === 3) m = m.replace(/./g, '$&$&');
    var n = parseInt(m, 16);
    return 'vec3(' + [n >> 16 & 255, n >> 8 & 255, n & 255].map(function (c) {
      return (c / 255).toFixed(3);
    }).join(', ') + ')';
  }

  var VERT = [
    'attribute vec2 aPos;',
    'void main() { gl_Position = vec4(aPos, 0.0, 1.0); }'
  ].join('\n');

  var FRAG = [
    'precision highp float;',
    'uniform vec2  uRes;',      // canvas size in device pixels
    'uniform float uDpr;',
    'uniform float uTime;',
    'uniform vec2  uPointer;',  // 0..1 inside the panel (smoothed)
    'uniform float uHover;',    // 0..1 (smoothed)
    'uniform vec2  uOffset;',   // panel's top-left inside its card, CSS px

    'float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }',
    'vec2 hash2(vec2 p) {',
    '  return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453);',
    '}',

    'float noise(vec2 p) {',
    '  vec2 i = floor(p), f = fract(p);',
    '  vec2 u = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),',
    '             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);',
    '}',

    'float fbm(vec2 p) {',
    '  float v = 0.0, a = 0.5;',
    '  for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }',
    '  return v;',
    '}',

    // Distance to the nearest crackle edge (Voronoi F2 - F1)
    'float crackle(vec2 p) {',
    '  vec2 i = floor(p), f = fract(p);',
    '  float d1 = 8.0, d2 = 8.0;',
    '  for (int y = -1; y <= 1; y++) {',
    '    for (int x = -1; x <= 1; x++) {',
    '      vec2 g = vec2(float(x), float(y));',
    '      vec2 o = hash2(i + g);',
    '      float d = length(g + o - f);',
    '      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }',
    '    }',
    '  }',
    '  return d2 - d1;',
    '}',

    // Looping pastel iridescent palette (matches images/holofoil-texture.webp):
    // pink -> peach -> pale yellow-green -> mint -> sky blue -> lavender -> pink
    'vec3 palette(float t) {',
    // Colours come from --foil-1 … --foil-6 in css/style.css (section 1)
    '  vec3 c0 = ' + foilColor(1, '#f5cce0') + ';', // pink
    '  vec3 c1 = ' + foilColor(2, '#fadbc9') + ';', // peach
    '  vec3 c2 = ' + foilColor(3, '#e3f2c9') + ';', // pale yellow-green
    '  vec3 c3 = ' + foilColor(4, '#c9f0e6') + ';', // mint
    '  vec3 c4 = ' + foilColor(5, '#ccdef5') + ';', // sky blue
    '  vec3 c5 = ' + foilColor(6, '#dbcff2') + ';', // lavender
    '  t = fract(t) * 6.0;',
    '  vec3 c = mix(c0, c1, smoothstep(0.0, 1.0, t));',
    '  c = mix(c, c2, smoothstep(1.0, 2.0, t));',
    '  c = mix(c, c3, smoothstep(2.0, 3.0, t));',
    '  c = mix(c, c4, smoothstep(3.0, 4.0, t));',
    '  c = mix(c, c5, smoothstep(4.0, 5.0, t));',
    '  c = mix(c, c0, smoothstep(5.0, 6.0, t));',
    '  return c;',
    '}',

    'void main() {',
    // Everything is laid out in CSS pixels anchored to the card, so when the
    // panel widens on hover it reveals more foil instead of stretching it.
    '  vec2 size = uRes / uDpr;',
    '  vec2 local = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;', // top-left origin
    '  vec2 px = local + uOffset;',
    '  vec2 q = px / 420.0;',
    '  vec2 tilt = (uPointer - 0.5) * uHover;',

    // Liquid pattern flowing diagonally up-left: sampling further down-right
    // over time makes the shapes travel towards the top-left corner.
    '  vec2 flow = vec2(1.0, 1.0) * uTime * 0.07;',
    '  vec2 w = q * 0.9 + flow;',
    // Domain warp -> soft swirls like the fallback texture
    '  vec2 warp = vec2(fbm(w + vec2(1.7, 9.2)), fbm(w + vec2(8.3, 2.8)));',
    '  float field = fbm(w + warp * 1.6);',
    // Diagonal waves rolling up-left on top of the swirls
    '  float diag = q.x + q.y;',
    '  float wave = sin(diag * 5.0 + uTime * 0.9 + field * 3.0) * 0.06;',
    '  float t = field * 1.8 + diag * 0.35 + wave;',
    '  t += tilt.x * 0.35 + tilt.y * 0.2;',  // pointer "tilts" the foil
    '  vec3 col = palette(t);',

    // Moving glare: soft spot at the pointer + diagonal streak
    '  vec2 g = (local - uPointer * size) / 420.0;',
    '  float spot = exp(-dot(g, g) * 3.5);',
    '  float streak = exp(-pow(dot(g, normalize(vec2(1.0, -0.7))) * 6.0, 2.0));',
    '  col += (spot * 0.22 + streak * 0.10) * uHover;',

    // Halftone dot grid (rotated 45deg, 4px pitch), stronger in darker areas
    '  float luma = dot(col, vec3(0.299, 0.587, 0.114));',
    '  vec2 hp = mat2(0.7071, -0.7071, 0.7071, 0.7071) * px / 4.0;',
    '  float hd = length(fract(hp) - 0.5);',
    '  float r = 0.16 + 0.22 * (1.0 - luma);',
    '  float dots = 1.0 - smoothstep(r, r + 0.12, hd);',
    '  col *= 1.0 - dots * 0.13 * (1.15 - luma);',

    // Crackle lines (~30px cells), faintly lighter
    '  float edge = crackle(px / 30.0 + vec2(3.7, 1.3));',
    '  float lines = 1.0 - smoothstep(0.0, 0.05, edge);',
    '  col = mix(col, min(col * 1.05 + 0.05, 1.0), lines * 0.35);',

    // Grain (static; re-randomising it every frame reads as flicker)
    '  col += (hash(floor(px * uDpr)) - 0.5) * 0.035;',

    '  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);',
    '}'
  ].join('\n');

  function compile(gl, type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn('Holofoil shader error:', gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }

  /* One shared WebGL context =============================================
     Every panel is rendered by this one offscreen context and copied into the
     panel's own 2D canvas. Before, each panel had its own WebGL context, which
     compiled this heavy shader once per panel and counted towards the
     browser's cap on live contexts. */

  var glCanvas = document.createElement('canvas');
  var gl = glCanvas.getContext('webgl', {
    alpha: false, depth: false, stencil: false, antialias: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false
  });
  if (!gl) return;

  var vs = compile(gl, gl.VERTEX_SHADER, VERT);
  var fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return;

  var prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);

  // Full-screen triangle
  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  var loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  var u = {
    res: gl.getUniformLocation(prog, 'uRes'),
    dpr: gl.getUniformLocation(prog, 'uDpr'),
    time: gl.getUniformLocation(prog, 'uTime'),
    pointer: gl.getUniformLocation(prog, 'uPointer'),
    hover: gl.getUniformLocation(prog, 'uHover'),
    offset: gl.getUniformLocation(prog, 'uOffset')
  };

  // The offscreen canvas only ever grows, so it always fits the biggest panel
  function fitGL(w, h) {
    if (glCanvas.width < w || glCanvas.height < h) {
      glCanvas.width = Math.max(glCanvas.width, w);
      glCanvas.height = Math.max(glCanvas.height, h);
    }
  }


  /* Panels ================================================================= */

  function createFoil(panel) {
    var canvas = document.createElement('canvas');
    canvas.className = 'holofoil-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;

    var card = panel.closest('.study-card, .work-tile') || panel;

    panel.insertBefore(canvas, panel.firstChild);
    panel.classList.add('has-holofoil');

    var foil = {
      panel: panel,
      card: card,
      visible: false,
      dirty: true,                   // needs a redraw regardless of the frame rate cap
      lastDraw: -Infinity,
      pointer: { x: 0.5, y: 0.5 },   // smoothed
      target: { x: 0.5, y: 0.5 },
      hover: 0,
      hoverTarget: 0,
      scale: 1,
      w: 0,                          // panel's current size in render pixels
      h: 0,
      offset: { x: 0, y: 0 },
      client: null,                  // last pointer position (viewport px) while hovering
      resize: function () {
        var rect = panel.getBoundingClientRect();
        var cardRect = card.getBoundingClientRect();
        var scale = Math.min(window.devicePixelRatio || 1, MAX_SCALE);
        // The canvas is as big as the whole card (the panel never outgrows it)
        // and the panel clips it. So when the panel grows on hover the canvas
        // keeps its size; resizing a canvas reallocates and wipes it.
        var cw = Math.max(1, Math.ceil(cardRect.width * scale));
        var ch = Math.max(1, Math.ceil(cardRect.height * scale));
        if (canvas.width !== cw || canvas.height !== ch) {
          canvas.width = cw;
          canvas.height = ch;
          canvas.style.width = cw / scale + 'px';
          canvas.style.height = ch / scale + 'px';
        }
        fitGL(cw, ch);
        // Only the panel's current box is rendered
        foil.w = Math.min(cw, Math.ceil(rect.width * scale));
        foil.h = Math.min(ch, Math.ceil(rect.height * scale));
        foil.scale = scale;
        foil.offset.x = rect.left - cardRect.left;
        foil.offset.y = rect.top - cardRect.top;
        foil.dirty = true;
      },
      // Pointer target relative to the panel's *current* box (it moves while
      // the card's columns animate, so recompute every frame).
      updateTarget: function () {
        if (!foil.client) return;
        var rect = panel.getBoundingClientRect();
        foil.target.x = (foil.client.x - rect.left) / rect.width;
        foil.target.y = (foil.client.y - rect.top) / rect.height;
      },
      draw: function (time, now) {
        var w = foil.w, h = foil.h;
        if (!w || !h) return;
        gl.viewport(0, 0, w, h);
        gl.uniform2f(u.res, w, h);
        gl.uniform1f(u.dpr, foil.scale);
        gl.uniform1f(u.time, time);
        gl.uniform2f(u.pointer, foil.pointer.x, foil.pointer.y);
        gl.uniform1f(u.hover, foil.hover);
        gl.uniform2f(u.offset, foil.offset.x, foil.offset.y);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        // WebGL's origin is bottom-left, so the panel sits at the bottom of the offscreen canvas
        ctx.drawImage(glCanvas, 0, glCanvas.height - h, w, h, 0, 0, w, h);
        foil.lastDraw = now;
        foil.dirty = false;
      }
    };

    // Track the pointer across the whole card
    card.addEventListener('pointermove', function (e) {
      foil.client = { x: e.clientX, y: e.clientY };
      foil.hoverTarget = 1;
      foil.dirty = true;
      requestFrame();
    });
    card.addEventListener('pointerleave', function () {
      foil.client = null;
      foil.hoverTarget = 0;
      foil.target.x = 0.5;
      foil.target.y = 0.5;
      foil.dirty = true;
      requestFrame();
    });

    foil.resize();
    return foil;
  }

  var foils = [];
  var byElement = new Map();         // panel or card -> its foil
  Array.prototype.forEach.call(panels, function (panel) {
    var f = createFoil(panel);
    if (!f) return;
    foils.push(f);
    byElement.set(f.panel, f);
    byElement.set(f.card, f);
  });
  if (!foils.length) return;

  // Only render panels that are on screen
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        var f = byElement.get(entry.target);
        if (!f) return;
        f.visible = entry.isIntersecting;
        f.dirty = true;
      });
      requestFrame();
    });
    foils.forEach(function (f) { io.observe(f.panel); });
  } else {
    foils.forEach(function (f) { f.visible = true; });
  }

  var start = performance.now();
  var frameId = 0;
  var lastTime = 0;

  // Panels change size every frame while the card's hover transition runs.
  // Redraw right away in the same callback (ResizeObserver runs after layout,
  // before paint) so the newly revealed strip never shows stale foil.
  function resizeAndRedraw(list) {
    var now = performance.now();
    list.forEach(function (f) {
      f.resize();
      if (f.visible) f.draw(lastTime, now);
    });
    requestFrame();
  }

  if ('ResizeObserver' in window) {
    var ro = new ResizeObserver(function (entries) {
      var changed = [];
      entries.forEach(function (entry) {
        var f = byElement.get(entry.target);
        if (f && changed.indexOf(f) < 0) changed.push(f);
      });
      resizeAndRedraw(changed);
    });
    foils.forEach(function (f) {
      ro.observe(f.panel);
      if (f.card !== f.panel) ro.observe(f.card);
    });
  } else {
    window.addEventListener('resize', function () { resizeAndRedraw(foils); });
  }

  function requestFrame() {
    if (!frameId) frameId = requestAnimationFrame(tick);
  }

  var IDLE_INTERVAL = 1000 / IDLE_FPS - 2;   // small allowance for frame timing jitter

  function tick(now) {
    frameId = 0;
    var time = reduceMotion ? 0 : (now - start) / 1000;
    lastTime = time;
    var keepGoing = false;

    foils.forEach(function (f) {
      f.updateTarget();
      // Ease pointer + hover towards their targets
      var k = reduceMotion ? 1 : 0.08;
      f.pointer.x += (f.target.x - f.pointer.x) * k;
      f.pointer.y += (f.target.y - f.pointer.y) * k;
      f.hover += (f.hoverTarget - f.hover) * k;
      var settling = Math.abs(f.target.x - f.pointer.x) > 0.001 ||
                     Math.abs(f.target.y - f.pointer.y) > 0.001 ||
                     Math.abs(f.hoverTarget - f.hover) > 0.001;

      if (!f.visible) return;
      // Hovered (or easing back) panels run at full rate; the rest shimmer
      // at IDLE_FPS, which looks the same for this slow drift.
      var active = settling || f.hover > 0.001;
      if (f.dirty || active || (!reduceMotion && now - f.lastDraw >= IDLE_INTERVAL)) {
        f.draw(time, now);
      }
      // With reduced motion, only keep going while the pointer response settles
      if (!reduceMotion || settling) keepGoing = true;
    });

    if (keepGoing) requestFrame();
  }

  requestFrame();
})();
