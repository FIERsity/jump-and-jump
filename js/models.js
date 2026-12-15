/* ============================================================================
 * 跳一跳 v2 — 3D models (window.JumpModels)
 * ----------------------------------------------------------------------------
 * Sculpted matte-ceramic / clay blocks and a lathe-turned lacquered pawn for
 * the v2 "quiet product photograph" look.  Classic script, loaded after
 * vendor/three.bundle.js (global THREE r187 + RoundedBoxGeometry) and before
 * js/scene3d.js.  No lights / floor / environment are created here — the
 * scene owns those; block & pawn meshes only carry geometry + physical
 * materials (with envMapIntensity) and castShadow/receiveShadow = true.
 *
 * Contract: docs/redesign-contract.md §3.  Notes: docs/models-notes.md.
 * ========================================================================== */
(function (global) {
  'use strict';

  /* ---------------------------------------------------------------------- *
   *  Constants / dimensions
   * ---------------------------------------------------------------------- */
  var BLOCK_HEIGHT = 1.15;          // top surface at local y=0, body to y=-1.15
  var PAWN_HEIGHT = 1.62;           // foot bottom at local y=0
  var RADIUS_FACTOR = 0.022;        // footprint half-size s = r * 0.022
  var BLOCK_BEVEL = 0.12;           // box edge radius; cylinder rim radius 0.12
  var BOX_SEGMENTS = 8;             // RoundedBoxGeometry bevel segments (3468 tris)
  var CYL_RADIAL = 72;              // lathe radial segments for cylinders
  var PAWN_RADIAL = 72;             // lathe radial segments for the pawn
  var MOTIF_ROTATION = Math.PI / 4; // motifs' "up" faces away from a camera at azimuth 45°

  /* ---------------------------------------------------------------------- *
   *  Palette — muted Morandi / cultural pigments, satin ceramic
   *  Roughness / clearcoat are the *base* values; a procedural roughness map
   *  (mean ~0.9) scales the effective roughness down by ~10%.
   * ---------------------------------------------------------------------- */
  var PALETTE = {
    coral: {
      hex: '#C2694F', name: 'Terracotta', roughness: 0.66, clearcoat: 0.26,
      clearcoatRoughness: 0.44, sheen: 0.28, envMapIntensity: 0.95, bumpScale: 0.046,
    },
    mustard: {
      hex: '#CFA64D', name: 'Saffron', roughness: 0.63, clearcoat: 0.24,
      clearcoatRoughness: 0.42, sheen: 0.26, envMapIntensity: 0.95, bumpScale: 0.044,
    },
    sage: {
      hex: '#889E82', name: 'Sage', roughness: 0.68, clearcoat: 0.22,
      clearcoatRoughness: 0.46, sheen: 0.32, envMapIntensity: 0.92, bumpScale: 0.048,
    },
    sky: {
      hex: '#6E90AD', name: 'Slate Blue', roughness: 0.64, clearcoat: 0.26,
      clearcoatRoughness: 0.42, sheen: 0.28, envMapIntensity: 0.95, bumpScale: 0.044,
    },
    lilac: {
      hex: '#987D9C', name: 'Plum', roughness: 0.66, clearcoat: 0.24,
      clearcoatRoughness: 0.44, sheen: 0.30, envMapIntensity: 0.94, bumpScale: 0.046,
    },
    teal: {
      hex: '#4E807C', name: 'Deep Teal', roughness: 0.64, clearcoat: 0.28,
      clearcoatRoughness: 0.40, sheen: 0.28, envMapIntensity: 0.96, bumpScale: 0.044,
    },
    rose: {
      hex: '#C5858A', name: 'Dusty Rose', roughness: 0.67, clearcoat: 0.24,
      clearcoatRoughness: 0.46, sheen: 0.32, envMapIntensity: 0.92, bumpScale: 0.048,
    },
    cream: {
      hex: '#E2D3B5', name: 'Bone', roughness: 0.70, clearcoat: 0.20,
      clearcoatRoughness: 0.48, sheen: 0.30, envMapIntensity: 0.88, bumpScale: 0.050,
    },
    music: {
      hex: '#2A3342', name: 'Ink Indigo', roughness: 0.60, clearcoat: 0.34,
      clearcoatRoughness: 0.38, sheen: 0.20, envMapIntensity: 1.02, bumpScale: 0.038,
      inlay: '#C8A15E', motif: 'music-note',
    },
    sun: {
      hex: '#D8A13E', name: 'Honey Amber', roughness: 0.60, clearcoat: 0.30,
      clearcoatRoughness: 0.40, sheen: 0.26, envMapIntensity: 0.98, bumpScale: 0.040,
      inlay: '#EADDBD', motif: 'sun-star',
    },
  };

  var SPECIAL_KEYS = { music: true, sun: true };

  /* ---------------------------------------------------------------------- *
   *  Small utilities
   * ---------------------------------------------------------------------- */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  // deterministic integer hash → [0,1)
  function hash2(ix, iy, seed) {
    var h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967296;
  }

  // tileable value noise, period P in lattice cells
  function valueNoise(x, y, period, seed) {
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var fx = x - x0, fy = y - y0;
    var sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    var xa = ((x0 % period) + period) % period, xb = (xa + 1) % period;
    var ya = ((y0 % period) + period) % period, yb = (ya + 1) % period;
    var a = hash2(xa, ya, seed), b = hash2(xb, ya, seed);
    var c = hash2(xa, yb, seed), d = hash2(xb, yb, seed);
    return lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
  }

  // tileable fbm over 0..1
  function fbm(u, v, basePeriod, octaves, seed) {
    var sum = 0, amp = 0.5, norm = 0, p = basePeriod;
    for (var o = 0; o < octaves; o++) {
      sum += amp * valueNoise(u * p, v * p, p, seed + o * 37);
      norm += amp; amp *= 0.5; p *= 2;
    }
    return sum / norm;
  }

  /* ---------------------------------------------------------------------- *
   *  Procedural textures (shared per THREE instance, disposed by dispose())
   * ---------------------------------------------------------------------- */
  function makeDataTexture(THREE, size, pixelFn, repeat, anisotropy) {
    if (typeof document === 'undefined') return null;
    var canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;
    var img = ctx.createImageData(size, size);
    var data = img.data;
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        var c = pixelFn(x / size, y / size);
        c = Math.max(0, Math.min(255, Math.round(c * 255)));
        var i = (y * size + x) * 4;
        data[i] = c; data[i + 1] = c; data[i + 2] = c; data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    var tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = anisotropy || 4;
    tex.needsUpdate = true;
    return tex;
  }

  function makeTextures(THREE) {
    var tex = {};
    // fine clay / ceramic grain → bump.  avg ~0.5, high frequency, tileable.
    tex.bump = makeDataTexture(THREE, 256, function (u, v) {
      var fine = fbm(u, v, 48, 2, 11);
      var coarse = fbm(u, v, 12, 2, 53);
      return 0.5 + 0.62 * (fine - 0.5) + 0.34 * (coarse - 0.5);
    }, 3, 4);
    // soft mottled glaze density → roughness.  avg ~0.93.
    tex.rough = makeDataTexture(THREE, 256, function (u, v) {
      var n = fbm(u, v, 5, 3, 91);
      var fine = fbm(u, v, 32, 2, 17);
      return 0.90 + 0.16 * (n - 0.5) + 0.07 * (fine - 0.5);
    }, 2, 2);
    return tex;
  }

  /* ---------------------------------------------------------------------- *
   *  Per-THREE cache store
   * ---------------------------------------------------------------------- */
  var STORES = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  var ALL_STORES = [];

  function getStore(T) {
    var store = STORES ? STORES.get(T) : null;
    if (store) return store;
    store = {
      THREE: T,
      geos: new Map(),       // geometry cache (blocks, pawn, inlay, pin)
      mats: new Map(),       // material cache
      templates: new Map(),  // inlay template groups (cloned per block)
      tex: makeTextures(T),
      pawnGeo: null,
      collarGeo: null,
      pinGeo: null,
    };
    if (STORES) STORES.set(T, store);
    ALL_STORES.push(store);
    return store;
  }

  /* ---------------------------------------------------------------------- *
   *  Geometry builders
   * ---------------------------------------------------------------------- */
  function buildBoxGeometry(T, s, H) {
    var geo = new T.RoundedBoxGeometry(2 * s, H, 2 * s, BOX_SEGMENTS, BLOCK_BEVEL);
    // RoundedBoxGeometry is centered; move so the top surface sits at y = 0.
    geo.translate(0, -H / 2, 0);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    geo.name = 'block-box';
    return geo;
  }

  // Rounded-rim lathe cylinder with a barely-there barrel belly on the side
  // (catches a soft vertical highlight; no hard machined edge).
  function buildCylinderGeometry(T, s, H) {
    var rb = Math.min(0.12, s * 0.45, H * 0.3);   // rim radius
    var belly = 0.010;                    // subtle convex side
    var pts = [];
    var i, a, t, r, y;

    pts.push(new T.Vector2(0, -H));
    // bottom rim arc: (s-rb, -H) → (s, -H+rb)
    var ARC = 10;
    for (i = 0; i <= ARC; i++) {
      a = -Math.PI / 2 + (i / ARC) * (Math.PI / 2);
      pts.push(new T.Vector2(s - rb + rb * Math.cos(a), -H + rb + rb * Math.sin(a)));
    }
    // side, t in (0,1): smooth belly r = s + belly * (1 - cos(2πt))/2
    var SIDE = 6;
    for (i = 1; i <= SIDE; i++) {
      t = i / (SIDE + 1);
      r = s + belly * 0.5 * (1 - Math.cos(2 * Math.PI * t));
      y = -H + rb + t * (H - 2 * rb);
      pts.push(new T.Vector2(r, y));
    }
    // top rim arc: (s, -rb) → (s-rb, 0)
    for (i = 0; i <= ARC; i++) {
      a = (i / ARC) * (Math.PI / 2);
      pts.push(new T.Vector2(s - rb + rb * Math.cos(a), -rb + rb * Math.sin(a)));
    }
    pts.push(new T.Vector2(0, 0));

    var geo = new T.LatheGeometry(pts, CYL_RADIAL);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    geo.name = 'block-cylinder';
    return geo;
  }

  function getBlockGeo(store, T, shape, s, H) {
    var key = shape + ':' + s.toFixed(3) + ':' + H.toFixed(2);
    var geo = store.geos.get(key);
    if (geo) return geo;
    geo = shape === 'cylinder' ? buildCylinderGeometry(T, s, H) : buildBoxGeometry(T, s, H);
    store.geos.set(key, geo);
    return geo;
  }

  /* ---- flat orientation helpers ---------------------------------------- */
  // rotate XY geometry onto the XZ plane, centre it on x/z and rest it on y=0
  function layFlat(geo) {
    geo.rotateX(-Math.PI / 2);
    geo.computeBoundingBox();
    var b = geo.boundingBox;
    geo.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }

  function flatTorus(T, radius, tube, radialSeg, tubularSeg) {
    var g = new T.TorusGeometry(radius, tube, radialSeg || 8, tubularSeg || 72);
    g.rotateX(Math.PI / 2); // torus axis Y
    return g;
  }

  /* ---- music note (eighth note, single contour, extrude + bevel) -------- */
  function buildMusicNoteGeo(T) {
    // head: tilted ellipse centred at (-0.04, -0.08), rx .105, ry .072, rot -.32
    var cx = -0.04, cy = -0.08, rx = 0.105, ry = 0.072, rot = -0.32;
    function E(deg) {
      var t = deg * Math.PI / 180;
      var x = rx * Math.cos(t), y = ry * Math.sin(t);
      return [
        cx + x * Math.cos(rot) - y * Math.sin(rot),
        cy + x * Math.sin(rot) + y * Math.cos(rot),
      ];
    }
    var sh = new T.Shape();
    sh.moveTo(0.024, 0.225);                      // stem top-left
    sh.lineTo(0.058, 0.225);                      // stem top-right
    // flag outer sweep → tip → inner sweep back to the stem
    sh.bezierCurveTo(0.118, 0.220, 0.188, 0.160, 0.200, 0.070);
    sh.quadraticCurveTo(0.205, 0.034, 0.176, 0.038);
    sh.bezierCurveTo(0.158, 0.096, 0.120, 0.132, 0.075, 0.142);
    sh.lineTo(0.058, 0.146);
    sh.lineTo(0.058, -0.048);
    // head, clockwise from top-right (θ≈28°) around bottom/left/top to θ=65°
    for (var deg = 28; deg >= 65 - 360; deg -= 6) {
      var p = E(deg);
      sh.lineTo(p[0], p[1]);
    }
    sh.lineTo(0.024, -0.032);
    sh.lineTo(0.024, 0.225);
    sh.closePath();

    var geo = new T.ExtrudeGeometry(sh, {
      depth: 0.011,
      bevelEnabled: true,
      bevelThickness: 0.0026,
      bevelSize: 0.0024,
      bevelSegments: 2,
      curveSegments: 10,
      steps: 1,
    });
    return layFlat(geo);
  }

  /* ---- sun / star rays (8 tapered teardrop rays, extruded) ------------- */
  function buildSunRaysGeo(T) {
    var shapes = [];
    var RAYS = 8;
    for (var k = 0; k < RAYS; k++) {
      var a = (k / RAYS) * Math.PI * 2;
      var ca = Math.cos(a), sa = Math.sin(a);
      // point at (r, w): radial r, tangential ±w
      function P(r, w) { return [ca * r - sa * w, sa * r + ca * w]; }
      var sh = new T.Shape();
      var p0 = P(0.155, 0.045);
      sh.moveTo(p0[0], p0[1]);
      var c1 = P(0.255, 0.040), p1 = P(0.372, 0.0);
      sh.quadraticCurveTo(c1[0], c1[1], p1[0], p1[1]);
      var c2 = P(0.255, -0.040), p2 = P(0.155, -0.045);
      sh.quadraticCurveTo(c2[0], c2[1], p2[0], p2[1]);
      sh.closePath();
      shapes.push(sh);
    }
    var geo = new T.ExtrudeGeometry(shapes, {
      depth: 0.008,
      bevelEnabled: true,
      bevelThickness: 0.0022,
      bevelSize: 0.0022,
      bevelSegments: 2,
      curveSegments: 8,
      steps: 1,
    });
    return layFlat(geo);
  }

  /* ---------------------------------------------------------------------- *
   *  Materials
   * ---------------------------------------------------------------------- */
  function shadeHex(THREE, hex, targetHex, amount) {
    return new THREE.Color(hex).lerp(new THREE.Color(targetHex), amount);
  }

  function getBodyMat(store, T, key) {
    var id = 'body:' + key;
    var mat = store.mats.get(id);
    if (mat) return mat;
    var p = PALETTE[key] || PALETTE.coral;
    mat = new T.MeshPhysicalMaterial({
      color: new T.Color(p.hex),
      roughness: p.roughness,
      metalness: 0.0,
      clearcoat: p.clearcoat,
      clearcoatRoughness: p.clearcoatRoughness,
      sheen: p.sheen,
      sheenColor: new T.Color(p.hex).lerp(new T.Color('#FFF3E2'), 0.55),
      sheenRoughness: 0.8,
      envMapIntensity: p.envMapIntensity,
      bumpMap: store.tex.bump || null,
      bumpScale: p.bumpScale,
      roughnessMap: store.tex.rough || null,
      specularIntensity: 0.85,
      specularColor: new T.Color('#FFF4E6'),
    });
    mat.name = 'ceramic-' + key;
    store.mats.set(id, mat);
    return mat;
  }

  function getBrassMat(store, T) {
    var id = 'brass';
    var mat = store.mats.get(id);
    if (mat) return mat;
    mat = new T.MeshPhysicalMaterial({
      color: new T.Color('#C8A15E'),
      metalness: 0.88,
      roughness: 0.30,
      clearcoat: 0.15,
      clearcoatRoughness: 0.30,
      envMapIntensity: 1.45,
      bumpMap: store.tex.bump || null,
      bumpScale: 0.006,
      roughnessMap: store.tex.rough || null,
    });
    mat.name = 'brushed-brass';
    store.mats.set(id, mat);
    return mat;
  }

  function getGoldStudMat(store, T) {
    var id = 'gold-stud';
    var mat = store.mats.get(id);
    if (mat) return mat;
    // satin gold (kept below full metal so the horizontal stud never goes
    // dark when the environment has no bright zenith): reads as warm brass
    // even under a simple studio env.
    mat = new T.MeshPhysicalMaterial({
      color: new T.Color('#DFB569'),
      metalness: 0.42,
      roughness: 0.32,
      clearcoat: 0.55,
      clearcoatRoughness: 0.22,
      envMapIntensity: 1.15,
    });
    mat.name = 'satin-gold-stud';
    store.mats.set(id, mat);
    return mat;
  }

  function getBoneInlayMat(store, T) {
    var id = 'inlay-bone';
    var mat = store.mats.get(id);
    if (mat) return mat;
    mat = new T.MeshPhysicalMaterial({
      color: new T.Color('#EADDBD'),
      roughness: 0.38,
      metalness: 0.06,
      clearcoat: 0.55,
      clearcoatRoughness: 0.28,
      envMapIntensity: 0.95,
      sheen: 0.18,
      sheenColor: new T.Color('#FFF6E4'),
      sheenRoughness: 0.6,
    });
    mat.name = 'inlay-bone';
    store.mats.set(id, mat);
    return mat;
  }

  // low-contrast engraved registration ring / dot (theme-tinted dark pigment)
  function getMarkMat(store, T, key) {
    var id = 'mark:' + key;
    var mat = store.mats.get(id);
    if (mat) return mat;
    var p = PALETTE[key] || PALETTE.coral;
    mat = new T.MeshPhysicalMaterial({
      color: shadeHex(T, p.hex, '#2A2520', 0.46),
      roughness: 0.76,
      metalness: 0.0,
      clearcoat: 0.10,
      clearcoatRoughness: 0.6,
      envMapIntensity: 0.55,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    mat.name = 'registration-mark-' + key;
    store.mats.set(id, mat);
    return mat;
  }

  // deeper medallion disc behind the music-note inlay
  function getMedallionMat(store, T, key) {
    var id = 'medallion:' + key;
    var mat = store.mats.get(id);
    if (mat) return mat;
    var p = PALETTE[key] || PALETTE.music;
    mat = new T.MeshPhysicalMaterial({
      color: shadeHex(T, p.hex, '#0D1117', 0.30),
      roughness: 0.52,
      metalness: 0.0,
      clearcoat: 0.36,
      clearcoatRoughness: 0.34,
      envMapIntensity: 0.78,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    mat.name = 'medallion-' + key;
    store.mats.set(id, mat);
    return mat;
  }

  function getPinMat(store, T) {
    var id = 'pin';
    var mat = store.mats.get(id);
    if (mat) return mat;
    mat = new T.MeshPhysicalMaterial({
      color: new T.Color('#D46A53'),
      roughness: 0.34,
      metalness: 0.0,
      clearcoat: 0.7,
      clearcoatRoughness: 0.16,
      envMapIntensity: 1.0,
    });
    mat.name = 'coral-pin';
    store.mats.set(id, mat);
    return mat;
  }

  /* ---- pawn materials --------------------------------------------------- */
  function getPawnMat(store, T) {
    var id = 'pawn-porcelain';
    var mat = store.mats.get(id);
    if (mat) return mat;
    // Glazed white porcelain: warm ivory-white body with a deep clearcoat and
    // a soft pearl sheen. Highlights roll over the spherical head and shoulder
    // instead of hitting like plastic; the environment adds cool/warm bounce.
    mat = new T.MeshPhysicalMaterial({
      color: new T.Color('#F1EDE4'),
      roughness: 0.34,
      metalness: 0.0,
      clearcoat: 1.0,
      clearcoatRoughness: 0.085,
      envMapIntensity: 1.12,
      specularIntensity: 1.0,
      specularColor: new T.Color('#FFFFFF'),
      ior: 1.52,
      bumpMap: store.tex.bump || null,
      bumpScale: 0.0022,
      roughnessMap: store.tex.rough || null,
      sheen: 0.55,
      sheenColor: new T.Color('#FFF7EA'),
      sheenRoughness: 0.32,
    });
    mat.name = 'pawn-white-porcelain';
    store.mats.set(id, mat);
    return mat;
  }

  /* ---------------------------------------------------------------------- *
   *  Block inlay templates (unit scale; cloned per block and scaled)
   * ---------------------------------------------------------------------- */
  function mesh(store, T, geoKey, geo, mat, name, y) {
    var m = new T.Mesh(geo, mat);
    m.name = name;
    m.position.y = y || 0;
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }

  function getInlayTemplate(store, T, key) {
    var tpl = store.templates.get(key);
    if (tpl) return tpl;
    var g = new T.Group();
    g.name = 'inlay-' + key;
    var brass = getBrassMat(store, T);
    var special = SPECIAL_KEYS[key] ? key : null;

    if (special === 'music') {
      // dark medallion + two concentric brass rings + extruded eighth note
      var discGeo = store.geos.get('inlay:music-disc');
      if (!discGeo) {
        discGeo = new T.CircleGeometry(0.435, 64);
        layFlat(discGeo);
        store.geos.set('inlay:music-disc', discGeo);
      }
      g.add(mesh(store, T, 'music-disc', discGeo, getMedallionMat(store, T, key), 'music-medallion', 0.0010));

      var ringOuterGeo = store.geos.get('inlay:music-ring-outer');
      if (!ringOuterGeo) {
        ringOuterGeo = flatTorus(T, 0.43, 0.0068, 8, 96);
        store.geos.set('inlay:music-ring-outer', ringOuterGeo);
      }
      var ringMesh = mesh(store, T, 'music-ring', ringOuterGeo, brass, 'music-ring-outer', -0.0018);
      g.add(ringMesh);

      var ringInnerGeo = store.geos.get('inlay:music-ring-inner');
      if (!ringInnerGeo) {
        ringInnerGeo = flatTorus(T, 0.338, 0.0042, 8, 84);
        store.geos.set('inlay:music-ring-inner', ringInnerGeo);
      }
      g.add(mesh(store, T, 'music-ring-inner', ringInnerGeo, brass, 'music-ring-inner', -0.0012));

      var noteGeo = store.geos.get('inlay:music-note');
      if (!noteGeo) {
        noteGeo = buildMusicNoteGeo(T);
        store.geos.set('inlay:music-note', noteGeo);
      }
      var note = mesh(store, T, 'music-note', noteGeo, brass, 'music-note', 0.0030);
      note.scale.setScalar(1.08);
      g.add(note);
      g.rotation.y = MOTIF_ROTATION;
    } else if (special === 'sun') {
      // thin brass ring + bone sun rays + raised brass centre stud
      var sunRingGeo = store.geos.get('inlay:sun-ring');
      if (!sunRingGeo) {
        sunRingGeo = flatTorus(T, 0.41, 0.0065, 8, 96);
        store.geos.set('inlay:sun-ring', sunRingGeo);
      }
      g.add(mesh(store, T, 'sun-ring', sunRingGeo, brass, 'sun-ring', -0.0018));

      var raysGeo = store.geos.get('inlay:sun-rays');
      if (!raysGeo) {
        raysGeo = buildSunRaysGeo(T);
        store.geos.set('inlay:sun-rays', raysGeo);
      }
      g.add(mesh(store, T, 'sun-rays', raysGeo, getBoneInlayMat(store, T), 'sun-rays', 0.0026));

      var studGeo = store.geos.get('inlay:sun-stud');
      if (!studGeo) {
        studGeo = new T.CylinderGeometry(0.072, 0.078, 0.010, 40, 1);
        store.geos.set('inlay:sun-stud', studGeo);
      }
      var stud = mesh(store, T, 'sun-stud', studGeo, getGoldStudMat(store, T), 'sun-stud', 0.0078);
      g.add(stud);
      g.rotation.y = MOTIF_ROTATION;
    } else {
      // registration mark: thin engraved ring + tiny dot, low contrast
      var regRingGeo = store.geos.get('inlay:reg-ring');
      if (!regRingGeo) {
        regRingGeo = flatTorus(T, 0.205, 0.0052, 8, 72);
        store.geos.set('inlay:reg-ring', regRingGeo);
      }
      var regMat = getMarkMat(store, T, key);
      g.add(mesh(store, T, 'reg-ring', regRingGeo, regMat, 'registration-ring', -0.0016));

      var dotGeo = store.geos.get('inlay:reg-dot');
      if (!dotGeo) {
        dotGeo = new T.CircleGeometry(0.026, 24);
        layFlat(dotGeo);
        store.geos.set('inlay:reg-dot', dotGeo);
      }
      g.add(mesh(store, T, 'reg-dot', dotGeo, regMat, 'registration-dot', 0.0012));
    }

    store.templates.set(key, g);
    return g;
  }

  function buildInlay(store, T, key, shape, s) {
    var tpl = getInlayTemplate(store, T, key);
    var inlay = tpl.clone(true);
    var k = clamp(s / 1.0, 0.80, 1.08);
    if (shape === 'cylinder') k *= 1.06;
    inlay.scale.setScalar(k);
    inlay.name = 'inlay';
    inlay.userData.inlay = true;
    return inlay;
  }

  /* ---------------------------------------------------------------------- *
   *  Pawn geometry
   * ---------------------------------------------------------------------- */
  function buildPawnProfile(T) {
    // key body profile [radius, height]: weighted foot → concave taper →
    // soft collar shoulder → neck; head is an exact sphere sampled below.
    var keys = [
      [0.000, 0.000],
      [0.130, 0.000],
      [0.255, 0.006],
      [0.360, 0.028],
      [0.432, 0.070],
      [0.455, 0.128],   // widest point of the weighted base
      [0.448, 0.180],
      [0.420, 0.232],
      [0.372, 0.300],
      [0.320, 0.380],
      [0.270, 0.468],
      [0.228, 0.558],
      [0.197, 0.648],
      [0.178, 0.728],
      [0.168, 0.790],   // slender waist
      [0.176, 0.836],
      [0.206, 0.872],   // collar flare
      [0.230, 0.892],
      [0.236, 0.908],   // collar shelf (brass ring seats here)
      [0.220, 0.928],
      [0.190, 0.948],
      [0.166, 0.968],
      [0.160, 0.985],   // neck
      [0.170, 1.002],
      [0.193, 1.020],
    ];
    // body curve ends at y=1.02 where the head sphere radius is 0.219? Use
    // exact sphere blend: head centre y=1.28, R=0.34.  At y=1.02:
    // sqrt(0.34² - 0.26²) = 0.219; we sample the body up to y=1.00 (r=0.193)
    // and the sphere from y=1.00 to y=1.62 so the join is exact.
    keys = keys.filter(function (p) { return p[1] <= 1.0001; });
    keys[keys.length - 1] = [0.193, 1.000];

    var pts = keys.map(function (p) { return new T.Vector3(p[0], p[1], 0); });
    var curve = new T.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    var SAMPLES = 64;
    var sampled = curve.getPoints(SAMPLES);
    var out = [];
    for (var i = 0; i < sampled.length; i++) {
      // clamp tiny Catmull-Rom undershoot so the foot sits exactly on y = 0
      out.push(new T.Vector2(Math.max(0, sampled[i].x), Math.max(0, sampled[i].y)));
    }
    // exact spherical head: centre y=1.28, R=0.34 (top at 1.62)
    var cy = 1.28, R = 0.34;
    var t0 = Math.acos((cy - 1.000) / R);   // start where y = 1.00
    var HEAD = 22;
    for (var j = 1; j <= HEAD; j++) {
      var t = t0 + (j / HEAD) * (Math.PI - t0);
      out.push(new T.Vector2(Math.max(0, R * Math.sin(t)), cy - R * Math.cos(t)));
    }
    return out;
  }

  function getPawnGeo(store, T) {
    if (store.pawnGeo) return store.pawnGeo;
    var profile = buildPawnProfile(T);
    var geo = new T.LatheGeometry(profile, PAWN_RADIAL);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    geo.name = 'pawn-lathe';
    store.pawnGeo = geo;
    return geo;
  }

  function getCollarGeo(store, T) {
    if (store.collarGeo) return store.collarGeo;
    var geo = new T.TorusGeometry(0.238, 0.022, 20, 96);
    geo.rotateX(Math.PI / 2); // lie flat around the y axis
    geo.name = 'pawn-collar';
    store.collarGeo = geo;
    return geo;
  }

  function getPinGeo(store, T) {
    if (store.pinGeo) return store.pinGeo;
    var geo = new T.SphereGeometry(0.023, 20, 14);
    geo.name = 'pawn-pin';
    store.pinGeo = geo;
    return geo;
  }

  /* ---------------------------------------------------------------------- *
   *  Public factory: createBlock
   * ---------------------------------------------------------------------- */
  function createBlock(THREEArg, opts) {
    var T = THREEArg || global.THREE;
    if (!T) throw new Error('JumpModels.createBlock: THREE is required');
    var o = opts || {};
    var shape = o.shape === 'cylinder' ? 'cylinder' : 'box';
    var r = (typeof o.r === 'number' && isFinite(o.r)) ? o.r : 44;
    var s = clamp(r * RADIUS_FACTOR, 0.55, 1.45);
    var special = (o.special === 'music' || o.special === 'sun') ? o.special
      : ((o.theme === 'music' || o.theme === 'sun') ? o.theme : null);
    var key = special || (PALETTE[o.theme] ? o.theme : 'coral');
    // Variable pedestal height: top surface stays at local y = 0, body extends
    // down to -H; the scene places the group at y = topY so the body rests on
    // the paper floor. Inlays remain on the top face.
    var H = (typeof o.height === 'number' && isFinite(o.height)) ? clamp(o.height, 0.6, 2.4) : BLOCK_HEIGHT;
    var store = getStore(T);

    var group = new T.Group();
    group.name = 'block-' + shape + '-' + key;

    var body = new T.Mesh(getBlockGeo(store, T, shape, s, H), getBodyMat(store, T, key));
    body.name = 'block-body';
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    var inlay = buildInlay(store, T, key, shape, s);
    group.add(inlay);

    group.userData = {
      type: 'block',
      shape: shape,
      r: r,
      s: s,
      theme: key,
      special: special,
      height: H,
      top: 0,
      bottom: -H,
    };
    return group;
  }

  /* ---------------------------------------------------------------------- *
   *  Public factory: createPawn
   * ---------------------------------------------------------------------- */
  function createPawn(THREEArg) {
    var T = THREEArg || global.THREE;
    if (!T) throw new Error('JumpModels.createPawn: THREE is required');
    var store = getStore(T);
    var group = new T.Group();
    group.name = 'pawn';

    var body = new T.Mesh(getPawnGeo(store, T), getPawnMat(store, T));
    body.name = 'pawn-body';
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    // brushed-brass collar ring seated on the shoulder shelf
    var collar = new T.Mesh(getCollarGeo(store, T), getBrassMat(store, T));
    collar.name = 'pawn-collar';
    collar.position.y = 0.900;
    collar.castShadow = true;
    collar.receiveShadow = true;
    group.add(collar);

    group.userData = {
      type: 'pawn',
      height: PAWN_HEIGHT,
      baseRadius: 0.455,
      headRadius: 0.34,
      headCenterY: 1.28,
      collarY: 0.900,
    };
    return group;
  }

  /* ---------------------------------------------------------------------- *
   *  dispose / helpers
   * ---------------------------------------------------------------------- */
  function dispose() {
    for (var i = 0; i < ALL_STORES.length; i++) {
      var store = ALL_STORES[i];
      store.geos.forEach(function (g) { g.dispose(); });
      store.mats.forEach(function (m) { m.dispose(); });
      if (store.tex) {
        Object.keys(store.tex).forEach(function (k) {
          if (store.tex[k] && store.tex[k].dispose) store.tex[k].dispose();
        });
      }
      store.geos.clear();
      store.mats.clear();
      store.templates.clear();
      store.pawnGeo = store.collarGeo = store.pinGeo = null;
      if (STORES && store.THREE) STORES.delete(store.THREE);
    }
    ALL_STORES.length = 0;
  }

  function blockHalfSize(r) {
    return clamp((typeof r === 'number' && isFinite(r) ? r : 44) * RADIUS_FACTOR, 0.55, 1.45);
  }

  /* ---------------------------------------------------------------------- *
   *  Export
   * ---------------------------------------------------------------------- */
  global.JumpModels = {
    BLOCK_HEIGHT: BLOCK_HEIGHT,
    PAWN_HEIGHT: PAWN_HEIGHT,
    BLOCK_BEVEL: BLOCK_BEVEL,
    MOTIF_ROTATION: MOTIF_ROTATION,
    palette: PALETTE,
    createBlock: createBlock,
    createPawn: createPawn,
    blockHalfSize: blockHalfSize,
    dispose: dispose,
  };
})(typeof window !== 'undefined' ? window : this);
