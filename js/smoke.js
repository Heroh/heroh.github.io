/* Cursor trail — soft, glowing liquid that follows the cursor (WebGL).
   Modelled on the shaders.com homepage cursor effect: a thick, blurry stroke
   whose colour depends on the direction the cursor moves, with a base-colour
   glow around its edges. The colour keeps flowing in the direction it was
   pushed (momentum) before fading out.
   Under the hood it's a small GPU fluid simulation (stable fluids) carrying
   coloured dye. Skipped on touch-only devices, with reduced motion, or without
   WebGL float render targets. Load with `defer`. */
(function () {
  function cssColor(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return /^#[0-9a-f]{6}$/i.test(v) ? v : fallback;
  }

  var CONFIG = {
    // Colours: read from --trail-base / -up / -right / -down / -left in
    // css/style.css (section 1); these values are only fallbacks. The stroke
    // cycles through them in this order as the cursor travels:
    // base -> up -> right -> down -> left -> base…
    // baseColor is also the glow around the edges of the liquid.
    baseColor:  cssColor('--trail-base',  '#ae00ff'),
    upColor:    cssColor('--trail-up',    '#7105ff'),
    downColor:  cssColor('--trail-down',  '#4642ff'),
    leftColor:  cssColor('--trail-left',  '#5900ff'),
    rightColor: cssColor('--trail-right', '#00ff95'),
    colorDistance: 300,         // px of cursor travel to blend from one colour to the next

    opacity: 0.7,
    radius: 0.001,              // stroke thickness
    intensity: 0.45,            // how much colour each movement adds
    momentum: 0.25,             // lower = colour keeps flowing longer (velocity fade per second)
    fade: 0.9,                  // how fast the liquid disappears (per second)
    push: 2600,                 // how hard the cursor pushes the liquid
    swirl: 3,                   // a touch of curl so it moves like liquid, not a decal
    edgeGlow: 0.6,              // how far the base colour reaches into the stroke

    // Elements that cover content with a solid background (e.g. the sticky
    // header) get a copy of the trail drawn behind their own content, so the
    // trail looks continuous instead of being hidden by them.
    mirrorSelector: '.section-header',
    // The copy only runs while the cursor has recently been within this many
    // px of a mirrored element; elsewhere the trail can't reach it, so the
    // per-frame copy is skipped.
    mirrorMargin: 200,
    mirrorHold: 5000,           // ms the copy keeps running after the cursor leaves that area (the liquid fades meanwhile)

    simResolution: 128,         // velocity / pressure grid (short side)
    dyeResolution: 160,         // colour texture (short side) — lower is softer/blurrier
    pressureIterations: 10,     // solver passes per frame; more is slightly more accurate swirls, at GPU cost
    idleTimeout: 6000           // ms after the last move before the sim sleeps
  };

  var mq = function (q) { return window.matchMedia && window.matchMedia(q).matches; };
  if (mq('(prefers-reduced-motion: reduce)') || !mq('(hover: hover) and (pointer: fine)')) return;

  var canvas = document.createElement('canvas');
  canvas.className = 'smoke-canvas';
  canvas.setAttribute('aria-hidden', 'true');

  var ctxParams = { alpha: true, depth: false, stencil: false, antialias: false, premultipliedAlpha: true };
  var gl = canvas.getContext('webgl2', ctxParams);
  var isWebGL2 = !!gl;
  if (!gl) gl = canvas.getContext('webgl', ctxParams);
  if (!gl) return;

  // Half-float render targets with linear filtering
  var halfFloatType, internalFormat;
  if (isWebGL2) {
    if (!gl.getExtension('EXT_color_buffer_float')) return;
    halfFloatType = gl.HALF_FLOAT;
    internalFormat = gl.RGBA16F;
  } else {
    var hf = gl.getExtension('OES_texture_half_float');
    if (!hf || !gl.getExtension('OES_texture_half_float_linear')) return;
    halfFloatType = hf.HALF_FLOAT_OES;
    internalFormat = gl.RGBA;
  }

  function hexToRgb(hex) {
    var n = parseInt(hex.replace('#', ''), 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
  }

  var COLORS = {
    base: hexToRgb(CONFIG.baseColor),
    up: hexToRgb(CONFIG.upColor),
    down: hexToRgb(CONFIG.downColor),
    left: hexToRgb(CONFIG.leftColor),
    right: hexToRgb(CONFIG.rightColor)
  };


  /* Shaders ================================================================ */

  var BASE_VS = [
    'precision highp float;',
    'attribute vec2 aPosition;',
    'uniform vec2 texelSize;',
    'varying vec2 vUv, vL, vR, vT, vB;',
    'void main() {',
    '  vUv = aPosition * 0.5 + 0.5;',
    '  vL = vUv - vec2(texelSize.x, 0.0);',
    '  vR = vUv + vec2(texelSize.x, 0.0);',
    '  vT = vUv + vec2(0.0, texelSize.y);',
    '  vB = vUv - vec2(0.0, texelSize.y);',
    '  gl_Position = vec4(aPosition, 0.0, 1.0);',
    '}'
  ].join('\n');

  var HEAD = 'precision highp float;\nvarying vec2 vUv, vL, vR, vT, vB;\n';

  var FS = {
    clear: HEAD + [
      'uniform sampler2D uTexture;',
      'uniform float value;',
      'void main() { gl_FragColor = value * texture2D(uTexture, vUv); }'
    ].join('\n'),

    // Adds a soft gaussian blob. Velocity uses .xy; dye uses rgb = colour * amount, a = amount.
    splat: HEAD + [
      'uniform sampler2D uTarget;',
      'uniform float aspectRatio;',
      'uniform vec4 color;',
      'uniform vec2 point;',
      'uniform float radius;',
      'void main() {',
      '  vec2 p = vUv - point;',
      '  p.x *= aspectRatio;',
      '  gl_FragColor = texture2D(uTarget, vUv) + exp(-dot(p, p) / radius) * color;',
      '}'
    ].join('\n'),

    advection: HEAD + [
      'uniform sampler2D uVelocity;',
      'uniform sampler2D uSource;',
      'uniform vec2 simTexelSize;',
      'uniform float dt;',
      'uniform float dissipation;',
      'void main() {',
      '  vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * simTexelSize;',
      '  gl_FragColor = texture2D(uSource, coord) / (1.0 + dissipation * dt);',
      '}'
    ].join('\n'),

    divergence: HEAD + [
      'uniform sampler2D uVelocity;',
      'void main() {',
      '  float L = texture2D(uVelocity, vL).x;',
      '  float R = texture2D(uVelocity, vR).x;',
      '  float T = texture2D(uVelocity, vT).y;',
      '  float B = texture2D(uVelocity, vB).y;',
      '  vec2 C = texture2D(uVelocity, vUv).xy;',
      '  if (vL.x < 0.0) L = -C.x;',
      '  if (vR.x > 1.0) R = -C.x;',
      '  if (vT.y > 1.0) T = -C.y;',
      '  if (vB.y < 0.0) B = -C.y;',
      '  gl_FragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);',
      '}'
    ].join('\n'),

    curl: HEAD + [
      'uniform sampler2D uVelocity;',
      'void main() {',
      '  float L = texture2D(uVelocity, vL).y;',
      '  float R = texture2D(uVelocity, vR).y;',
      '  float T = texture2D(uVelocity, vT).x;',
      '  float B = texture2D(uVelocity, vB).x;',
      '  gl_FragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);',
      '}'
    ].join('\n'),

    vorticity: HEAD + [
      'uniform sampler2D uVelocity;',
      'uniform sampler2D uCurl;',
      'uniform float curl;',
      'uniform float dt;',
      'void main() {',
      '  float L = texture2D(uCurl, vL).x;',
      '  float R = texture2D(uCurl, vR).x;',
      '  float T = texture2D(uCurl, vT).x;',
      '  float B = texture2D(uCurl, vB).x;',
      '  float C = texture2D(uCurl, vUv).x;',
      '  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));',
      '  force /= length(force) + 0.0001;',
      '  force *= curl * C;',
      '  force.y *= -1.0;',
      '  vec2 vel = texture2D(uVelocity, vUv).xy + force * dt;',
      '  gl_FragColor = vec4(clamp(vel, -1000.0, 1000.0), 0.0, 1.0);',
      '}'
    ].join('\n'),

    pressure: HEAD + [
      'uniform sampler2D uPressure;',
      'uniform sampler2D uDivergence;',
      'void main() {',
      '  float L = texture2D(uPressure, vL).x;',
      '  float R = texture2D(uPressure, vR).x;',
      '  float T = texture2D(uPressure, vT).x;',
      '  float B = texture2D(uPressure, vB).x;',
      '  float div = texture2D(uDivergence, vUv).x;',
      '  gl_FragColor = vec4((L + R + B + T - div) * 0.25, 0.0, 0.0, 1.0);',
      '}'
    ].join('\n'),

    gradientSubtract: HEAD + [
      'uniform sampler2D uPressure;',
      'uniform sampler2D uVelocity;',
      'void main() {',
      '  float L = texture2D(uPressure, vL).x;',
      '  float R = texture2D(uPressure, vR).x;',
      '  float T = texture2D(uPressure, vT).x;',
      '  float B = texture2D(uPressure, vB).x;',
      '  vec2 vel = texture2D(uVelocity, vUv).xy - vec2(R - L, T - B);',
      '  gl_FragColor = vec4(vel, 0.0, 1.0);',
      '}'
    ].join('\n'),

    // Dense core shows the direction colours; thin edges fall back to the
    // base colour, which gives the glowing rim around the stroke.
    display: HEAD + [
      'uniform sampler2D uTexture;',
      'uniform vec3 baseColor;',
      'uniform float opacity;',
      'uniform float edgeGlow;',
      'void main() {',
      '  vec4 d = texture2D(uTexture, vUv);',
      '  float density = max(d.a, 0.0);',
      '  vec3 dirColor = d.rgb / max(density, 0.0001);',
      '  float core = smoothstep(0.0, edgeGlow, density);',
      '  vec3 col = mix(baseColor, dirColor, core);',
      // Slight lift in the thickest part, like light catching the liquid
      '  col += smoothstep(0.6, 1.6, density) * 0.18;',
      '  float a = (1.0 - exp(-density * 2.5)) * opacity;',
      '  gl_FragColor = vec4(clamp(col, 0.0, 1.0) * a, a);',
      '}'
    ].join('\n')
  };


  /* GL helpers ============================================================= */

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  var baseVS;

  function createProgram(fsSrc) {
    var p = gl.createProgram();
    gl.attachShader(p, baseVS);
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.bindAttribLocation(p, 0, 'aPosition');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    var uniforms = {};
    var count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < count; i++) {
      var name = gl.getActiveUniform(p, i).name;
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    return { u: uniforms, use: function () { gl.useProgram(p); } };
  }

  function createFBO(w, h) {
    gl.activeTexture(gl.TEXTURE0);
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, gl.RGBA, halfFloatType, null);
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('FBO incomplete');
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return {
      fbo: fbo, width: w, height: h, texel: [1 / w, 1 / h],
      attach: function (id) {
        gl.activeTexture(gl.TEXTURE0 + id);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        return id;
      }
    };
  }

  function createDoubleFBO(w, h) {
    var a = createFBO(w, h), b = createFBO(w, h);
    return {
      width: w, height: h, texel: a.texel,
      read: function () { return a; },
      write: function () { return b; },
      swap: function () { var t = a; a = b; b = t; }
    };
  }

  function blit(target) {
    if (target) {
      gl.viewport(0, 0, target.width, target.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    } else {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  }

  function gridSize(res) {
    var w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    var aspect = w / h;
    var long = Math.round(res * (aspect < 1 ? 1 / aspect : aspect));
    return aspect >= 1 ? [long, res] : [res, long];
  }


  /* Setup ================================================================== */

  var P, velocity, dye, pressure, divergenceFBO, curlFBO;
  var cssW = 1, cssH = 1;        // canvas size in CSS px (= the viewport)

  try {
    document.body.appendChild(canvas);
    sizeCanvas();

    baseVS = compile(gl.VERTEX_SHADER, BASE_VS);
    P = {};
    for (var key in FS) P[key] = createProgram(FS[key]);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);

    initFramebuffers();
  } catch (e) {
    console.warn('Cursor trail disabled:', e.message);
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    return;
  }

  function sizeCanvas() {
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    // Cached so per-frame / per-move code doesn't read layout
    cssW = canvas.clientWidth;
    cssH = canvas.clientHeight;
    var w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      return true;
    }
    return false;
  }

  function initFramebuffers() {
    var sim = gridSize(CONFIG.simResolution);
    var dyeSize = gridSize(CONFIG.dyeResolution);
    velocity = createDoubleFBO(sim[0], sim[1]);
    pressure = createDoubleFBO(sim[0], sim[1]);
    divergenceFBO = createFBO(sim[0], sim[1]);
    curlFBO = createFBO(sim[0], sim[1]);
    dye = createDoubleFBO(dyeSize[0], dyeSize[1]);
  }


  /* Simulation ============================================================= */

  function splat(s) {
    P.splat.use();
    gl.uniform1f(P.splat.u.aspectRatio, canvas.width / canvas.height);
    gl.uniform2f(P.splat.u.point, s.x, s.y);
    gl.uniform1f(P.splat.u.radius, CONFIG.radius);
    gl.uniform2f(P.splat.u.texelSize, velocity.texel[0], velocity.texel[1]);

    gl.uniform1i(P.splat.u.uTarget, velocity.read().attach(0));
    gl.uniform4f(P.splat.u.color, s.dx, s.dy, 0, 0);
    blit(velocity.write());
    velocity.swap();

    var a = s.amount;
    gl.uniform1i(P.splat.u.uTarget, dye.read().attach(0));
    gl.uniform4f(P.splat.u.color, s.color[0] * a, s.color[1] * a, s.color[2] * a, a);
    blit(dye.write());
    dye.swap();
  }

  function step(dt) {
    var t = velocity.texel;

    if (CONFIG.swirl > 0) {
      P.curl.use();
      gl.uniform2f(P.curl.u.texelSize, t[0], t[1]);
      gl.uniform1i(P.curl.u.uVelocity, velocity.read().attach(0));
      blit(curlFBO);

      P.vorticity.use();
      gl.uniform2f(P.vorticity.u.texelSize, t[0], t[1]);
      gl.uniform1i(P.vorticity.u.uVelocity, velocity.read().attach(0));
      gl.uniform1i(P.vorticity.u.uCurl, curlFBO.attach(1));
      gl.uniform1f(P.vorticity.u.curl, CONFIG.swirl);
      gl.uniform1f(P.vorticity.u.dt, dt);
      blit(velocity.write());
      velocity.swap();
    }

    P.divergence.use();
    gl.uniform2f(P.divergence.u.texelSize, t[0], t[1]);
    gl.uniform1i(P.divergence.u.uVelocity, velocity.read().attach(0));
    blit(divergenceFBO);

    P.clear.use();
    gl.uniform1i(P.clear.u.uTexture, pressure.read().attach(0));
    gl.uniform1f(P.clear.u.value, 0.8);
    blit(pressure.write());
    pressure.swap();

    P.pressure.use();
    gl.uniform2f(P.pressure.u.texelSize, t[0], t[1]);
    gl.uniform1i(P.pressure.u.uDivergence, divergenceFBO.attach(0));
    for (var i = 0; i < CONFIG.pressureIterations; i++) {
      gl.uniform1i(P.pressure.u.uPressure, pressure.read().attach(1));
      blit(pressure.write());
      pressure.swap();
    }

    P.gradientSubtract.use();
    gl.uniform2f(P.gradientSubtract.u.texelSize, t[0], t[1]);
    gl.uniform1i(P.gradientSubtract.u.uPressure, pressure.read().attach(0));
    gl.uniform1i(P.gradientSubtract.u.uVelocity, velocity.read().attach(1));
    blit(velocity.write());
    velocity.swap();

    P.advection.use();
    gl.uniform2f(P.advection.u.texelSize, t[0], t[1]);
    gl.uniform2f(P.advection.u.simTexelSize, t[0], t[1]);
    gl.uniform1f(P.advection.u.dt, dt);
    var velId = velocity.read().attach(0);
    gl.uniform1i(P.advection.u.uVelocity, velId);
    gl.uniform1i(P.advection.u.uSource, velId);
    gl.uniform1f(P.advection.u.dissipation, CONFIG.momentum);
    blit(velocity.write());
    velocity.swap();

    gl.uniform2f(P.advection.u.texelSize, dye.texel[0], dye.texel[1]);
    gl.uniform1i(P.advection.u.uVelocity, velocity.read().attach(0));
    gl.uniform1i(P.advection.u.uSource, dye.read().attach(1));
    gl.uniform1f(P.advection.u.dissipation, CONFIG.fade);
    blit(dye.write());
    dye.swap();
  }

  function render() {
    P.display.use();
    gl.uniform2f(P.display.u.texelSize, dye.texel[0], dye.texel[1]);
    gl.uniform1i(P.display.u.uTexture, dye.read().attach(0));
    gl.uniform3f(P.display.u.baseColor, COLORS.base[0], COLORS.base[1], COLORS.base[2]);
    gl.uniform1f(P.display.u.opacity, CONFIG.opacity);
    gl.uniform1f(P.display.u.edgeGlow, CONFIG.edgeGlow);
    blit(null);
    updateMirrors();
  }


  /* Mirrors ================================================================
     Copy the part of the trail under each mirrored element into a 2D canvas
     inside it. Runs right after render(), while the WebGL frame is still valid.
     Copying from WebGL into a 2D canvas makes the browser wait for the GPU,
     so it only happens while the cursor has recently been near the element. */

  var mirrors = Array.prototype.map.call(document.querySelectorAll(CONFIG.mirrorSelector), function (el) {
    var c = document.createElement('canvas');
    c.className = 'smoke-mirror';
    c.setAttribute('aria-hidden', 'true');
    el.insertBefore(c, el.firstChild);
    return {
      el: el, canvas: c, ctx: c.getContext('2d'),
      rect: null,                // cached box (viewport px)
      stale: true,               // rect needs measuring again
      animating: false,          // e.g. the page-load reveal sliding the header in
      until: 0,                  // keep copying until this time (ms)
      drawn: false               // canvas holds a copy that needs clearing
    };
  }).filter(function (m) { return m.ctx; });

  // The sticky header doesn't move, so its box is measured once and again
  // only when it resizes, animates or the page scrolls, not every frame.
  function markMirrorsStale() {
    mirrors.forEach(function (m) { m.stale = true; });
  }

  mirrors.forEach(function (m) {
    m.el.addEventListener('animationstart', function (e) {
      if (e.target === m.el) m.animating = true;
    });
    ['animationend', 'animationcancel'].forEach(function (type) {
      m.el.addEventListener(type, function (e) {
        if (e.target !== m.el) return;
        m.animating = false;
        m.stale = true;
      });
    });
  });
  if (mirrors.length) {
    if ('ResizeObserver' in window) {
      var mirrorRO = new ResizeObserver(markMirrorsStale);
      mirrors.forEach(function (m) { mirrorRO.observe(m.el); });
    }
    window.addEventListener('resize', markMirrorsStale);
    window.addEventListener('scroll', markMirrorsStale, { passive: true });
  }

  function mirrorRect(m) {
    if (!m.rect || m.stale || m.animating) {
      m.rect = m.el.getBoundingClientRect();
      m.stale = false;
    }
    return m.rect;
  }

  // Called on every pointer move: wake the copy for elements the cursor is near
  function wakeMirrors(x, y, now) {
    var pad = CONFIG.mirrorMargin;
    mirrors.forEach(function (m) {
      var r = mirrorRect(m);
      if (x > r.left - pad && x < r.right + pad && y > r.top - pad && y < r.bottom + pad) {
        m.until = now + CONFIG.mirrorHold;
      }
    });
  }

  function clearMirror(m) {
    if (!m.drawn) return;
    m.ctx.clearRect(0, 0, m.canvas.width, m.canvas.height);
    m.drawn = false;
  }

  function updateMirrors() {
    if (!mirrors.length) return;
    var now = performance.now();
    var scaleX = canvas.width / cssW;
    var scaleY = canvas.height / cssH;
    mirrors.forEach(function (m) {
      // Cursor hasn't been near this element for a while: no copy needed
      if (now > m.until) { clearMirror(m); return; }
      var r = mirrorRect(m);
      var w = Math.max(1, Math.round(r.width * scaleX));
      var h = Math.max(1, Math.round(r.height * scaleY));
      if (m.canvas.width !== w || m.canvas.height !== h) {
        m.canvas.width = w;      // also clears it
        m.canvas.height = h;
        m.drawn = false;
      } else {
        clearMirror(m);
      }
      // Source rect = the element's box on the full-viewport trail canvas
      var sx = r.left * scaleX, sy = r.top * scaleY;
      if (r.bottom <= 0 || r.top >= cssH) return;
      m.ctx.drawImage(canvas, sx, sy, w, h, 0, 0, w, h);
      m.drawn = true;
    });
  }

  function clearMirrors() {
    mirrors.forEach(clearMirror);
  }

  function clearAll() {
    [velocity, pressure, dye].forEach(function (d) {
      [d.read(), d.write()].forEach(function (f) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      });
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    clearMirrors();
  }


  /* Input + loop =========================================================== */

  // Colour by distance travelled: every `colorDistance` px of cursor movement
  // the stroke blends smoothly into the next colour of the cycle.
  var CYCLE = [COLORS.base, COLORS.up, COLORS.right, COLORS.down, COLORS.left];
  var travelled = 0;             // total cursor travel in px

  function cycleColor(distance) {
    var t = distance / CONFIG.colorDistance;
    var i = Math.floor(t) % CYCLE.length;
    var f = t - Math.floor(t);
    f = f * f * (3 - 2 * f);     // smoothstep, so each colour lingers a little
    var a = CYCLE[i], b = CYCLE[(i + 1) % CYCLE.length];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }

  var pointer = null;            // last position in uv (0..1, y up)
  var queue = [];                // pending splats
  var lastInput = 0;
  var frameId = 0;
  var lastFrame = 0;

  window.addEventListener('pointermove', function (e) {
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    var x = e.clientX / cssW;
    var y = 1 - e.clientY / cssH;
    if (pointer) {
      var dx = x - pointer.x, dy = y - pointer.y;
      var aspect = cssW / cssH;
      // Fill in fast movements so the stroke stays continuous
      var distPx = Math.hypot(dx * cssW, dy * cssH);
      var steps = Math.min(16, Math.max(1, Math.ceil(distPx / 8)));
      var fx = dx * CONFIG.push * (aspect < 1 ? aspect : 1);
      var fy = dy * CONFIG.push / (aspect > 1 ? aspect : 1);
      // More colour for faster strokes, within limits
      var amount = Math.min(1, 0.25 + distPx / 40) * CONFIG.intensity / steps;
      for (var i = 1; i <= steps; i++) {
        queue.push({
          x: pointer.x + dx * i / steps,
          y: pointer.y + dy * i / steps,
          dx: fx / steps,
          dy: fy / steps,
          // Colour picked per sub-step, so a fast stroke still gets a smooth gradient
          color: cycleColor(travelled + distPx * i / steps),
          amount: amount
        });
      }
      travelled += distPx;
    }
    pointer = { x: x, y: y };
    lastInput = performance.now();
    wakeMirrors(e.clientX, e.clientY, lastInput);
    start();
  }, { passive: true });

  document.addEventListener('pointerleave', function () { pointer = null; });

  window.addEventListener('resize', function () {
    if (sizeCanvas()) {
      initFramebuffers();
      if (!frameId) render();
    }
  });

  function start() {
    if (!frameId) {
      lastFrame = performance.now();
      frameId = requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    frameId = 0;
    var dt = Math.min(Math.max((now - lastFrame) / 1000, 0.001), 1 / 30);
    lastFrame = now;

    queue.splice(0, 64).forEach(splat);

    step(dt);
    render();

    if (now - lastInput < CONFIG.idleTimeout || queue.length) {
      frameId = requestAnimationFrame(tick);
    } else {
      clearAll();          // the liquid has faded out; sleep until the next move
    }
  }
})();
