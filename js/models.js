// The top of every platform is local y=0. The palette describes three
// planes of light, independent of camera position and display brightness.
(() => {
  'use strict';
  const T = window.THREE;
  if (!T) return;
  const colors = {
    coral:   ['#ffb499', '#ef896f', '#c35e61'],
    sky:     ['#a7e0d7', '#71bcbc', '#477f92'],
    mustard: ['#f6d899', '#e6b569', '#c88052'],
    sage:    ['#c9dec0', '#95b99b', '#5c8b83'],
    lilac:   ['#e0cbe0', '#bf9fc3', '#896f9f'],
    teal:    ['#91d9ca', '#52ada7', '#37748a'],
    rose:    ['#fac2c2', '#de8898', '#ad576f'],
    cream:   ['#fae1ba', '#edb88c', '#bf847a'],
    music:   ['#435878', '#334362', '#222e49'],
    sun:     ['#ffd677', '#f5ac53', '#d4764f'],
  };
  const geometries = new Map();
  function geometry(key, create) {
    if (!geometries.has(key)) geometries.set(key, create());
    return geometries.get(key);
  }

  function platformGeometry(round, key) {
    return geometry(key + (round ? '-round' : '-box'), () => {
      const geo = round ? new T.CylinderGeometry(1, 1, 1, 64)
        : new T.RoundedBoxGeometry(2, 1, 2, 2, .042);
      const { normal } = geo.attributes;
      const [top, light, shade] = colors[key].map(hex => new T.Color(hex));
      const tint = [];
      for (let i = 0; i < normal.count; i++) {
        const side = Math.max(0, normal.getX(i));
        const face = light.clone().lerp(shade, side).lerp(top, Math.max(0, normal.getY(i)));
        tint.push(face.r, face.g, face.b);
      }
      geo.setAttribute('color', new T.Float32BufferAttribute(tint, 3));
      return geo;
    });
  }

  // The shadow is the union of the footprint and its projection along
  // the light direction. Its one-off geometry belongs to this platform.
  function castShadow(round, radius, height) {
    const dx = height * 1.04;
    const dz = height * .04;
    const r = radius;
    const path = new T.Shape();
    if (round) {
      const a = Math.atan2(dz, dx) - Math.PI / 2;
      path.absarc(dx, dz, r, a, a + Math.PI);
      path.absarc(0, 0, r, a + Math.PI, a + Math.PI * 2);
    } else {
      path.moveTo(-r, -r);
      path.lineTo(r, -r);
      path.lineTo(r + dx, -r + dz);
      path.lineTo(r + dx, r + dz);
      path.lineTo(-r + dx, r + dz);
      path.lineTo(-r, r);
    }
    const geo = new T.ShapeGeometry(path).rotateX(Math.PI / 2);
    const pos = geo.attributes.position;
    const tint = [];
    for (let i = 0; i < pos.count; i++) {
      const t = (pos.getX(i) + r) / (2 * r + dx);
      tint.push(1, 1, 1, .9 - .62 * t);
    }
    geo.setAttribute('color', new T.Float32BufferAttribute(tint, 4));
    return geo;
  }

  function add(parent, geo, color, y, params = {}) {
    const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ color, ...params }));
    mesh.position.y = y;
    parent.add(mesh);
    return mesh;
  }

  function createBlock(three, { r, shape, theme, special, height }) {
    const key = special || theme;
    const round = shape === 'cylinder';
    const s = blockHalfSize(r);
    const group = new T.Group();
    const body = add(group, platformGeometry(round, key), 0xffffff, -height / 2, { vertexColors: true });
    body.scale.set(s, height, s);
    const shadow = add(group, castShadow(round, s, height), 0x795576, -height, {
      vertexColors: true, transparent: true, opacity: .29, depthWrite: false, side: T.BackSide,
    });
    group.userData.shadow = shadow;

    const inlay = new T.Group();
    inlay.scale.setScalar(Math.min(1, s));
    group.add(inlay);
    if (special === 'music') {
      add(inlay, geometry('note', () => buildMusicNoteGeo(T)), 0xffdda3, .006);
      inlay.rotation.y = Math.PI / 4;
    } else if (special === 'sun') {
      add(inlay, geometry('rays', () => buildSunRaysGeo(T)), 0xfff7cb, .006);
      add(inlay, geometry('sun', () => new T.CircleGeometry(.095, 24).rotateX(-Math.PI / 2)), 0xfff7cb, .006);
    } else {
      group.userData.marker = inlay;
      const dot = geometry('dot', () => new T.CircleGeometry(.065, 24).rotateX(-Math.PI / 2));
      add(inlay, dot, colors[key][2], .006);
    }
    return group;
  }

  function layFlat(geo) { return geo.rotateX(-Math.PI/2); }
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
    var SAMPLES = 32;
    var sampled = curve.getPoints(SAMPLES);
    var out = [];
    for (var i = 0; i < sampled.length; i++) {
      // clamp tiny Catmull-Rom undershoot so the foot sits exactly on y = 0
      out.push(new T.Vector2(Math.max(0, sampled[i].x), Math.max(0, sampled[i].y)));
    }
    // exact spherical head: centre y=1.28, R=0.34 (top at 1.62)
    var cy = 1.28, R = 0.34;
    var t0 = Math.acos((cy - 1.000) / R);   // start where y = 1.00
    var HEAD = 16;
    for (var j = 1; j <= HEAD; j++) {
      var t = t0 + (j / HEAD) * (Math.PI - t0);
      out.push(new T.Vector2(Math.max(0, R * Math.sin(t)), cy - R * Math.cos(t)));
    }
    return out;
  }

  function createPawn() {
    const pawn = new T.Group();
    const body = new T.Mesh(
      geometry('pawn', () => new T.LatheGeometry(buildPawnProfile(T), 40)),
      new T.MeshLambertMaterial({ color: 0xfffcf1 })
    );
    pawn.add(body);
    const collar = geometry('collar', () => new T.TorusGeometry(.235, .029, 8, 40).rotateX(Math.PI / 2));
    const band = new T.Mesh(collar, new T.MeshLambertMaterial({ color: 0xe8ae58 }));
    band.position.y = .908;
    pawn.add(band);
    return pawn;
  }

  function blockHalfSize(r) { return Math.min(1.45,Math.max(.55,r*.022)); }
  function dispose() {
    for (const item of geometries.values()) item.dispose();
    geometries.clear();
  }

  window.JumpModels = { createBlock, createPawn, blockHalfSize, PAWN_HEIGHT:1.62, dispose };
})();
