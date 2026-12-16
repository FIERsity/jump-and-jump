/*!
 * 跳一跳 — v2 WebGL still-life renderer.
 *
 * A quiet paper studio: warm cyclorama floor, soft daylight shadows,
 * matte-ceramic blocks, a lacquered pawn. Built on the prebundled global
 * THREE (vendor/three.bundle.js) and the sculpted assets in js/models.js.
 *
 * Public API (window.JumpScene):
 *   new JumpScene(canvas)
 *   resize(width, height, dpr)
 *   update(frame, dt)   // camera, effects, transient animation (game clock)
 *   render(frame)       // WebGL + 2D overlay (floats, sparkles, grain, vignette)
 *   project(gx, gy, y)  // game world → CSS px (y = world height in 3D units)
 *   triggerLanding({ x, y, r, perfect, special, gain, tag, topY })
 *   triggerHop({ x, y, r, topY })
 *   triggerFail({ x, y })
 *   triggerFallImpact({ x, y, topY })
 *   snap()              // snap camera on next update
 *   clearTransient()
 *   fallbackMessage()   // minimal message if WebGL is unavailable
 *
 * `frame` shape:
 *   { clock, mode, platforms:[{x,y,r,shape,theme,special,bornAt}],
 *     currentIndex, targetIndex,
 *     player:{ x, y, air, tilt, rot, sx, sy } }
 * Game world (x, y) is the 2D logic plane from js/game.js; it is mapped to
 * a 45° isometric floor so +dir jumps read up-right / up-left.
 */
(() => {
  'use strict';

  const T = window.THREE;
  if (!T) {
    window.JumpScene = class {
      constructor() {
        this.failed = true;
      }
      resize() {}
      update() {}
      render() {}
      snap() {}
      clearTransient() {}
      project() {
        return { x: 0, y: 0 };
      }
      triggerLanding() {}
      triggerHop() {}
      triggerFail() {}
    };
    return;
  }

  /* ------------------------------------------------------------------ */
  /*  Constants                                                          */
  /* ------------------------------------------------------------------ */

  const BLOCK_TOP = 1.15;
  const KM = 0.033; // game px → floor units
  const AIR_SCALE = 0.026; // game px of jump height → world units
  const FOV = 24;
  const PAWN_SCALE = 1.14;
  const PAPER = 0xf2ede3;
  const INK = 0x1e1f22;
  const FONT_SERIF =
    '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", "SimSun", serif';
  const FONT_SANS =
    '"Avenir Next", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';

  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  const easeOutQuad = (t) => 1 - (1 - clamp(t, 0, 1)) * (1 - clamp(t, 0, 1));

  const reduceMotion = (() => {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  })();

  // Camera sits up-right-front of the diorama in a 3/4 product-photo angle.
  // 38.5° elevation, 45° azimuth. Direction points from focus toward camera.
  const CAM_DIR = new T.Vector3(
    Math.cos((38.5 * Math.PI) / 180) * Math.SQRT1_2,
    Math.sin((38.5 * Math.PI) / 180),
    Math.cos((38.5 * Math.PI) / 180) * Math.SQRT1_2
  ).normalize();
  const CAM_FORWARD = CAM_DIR.clone().negate();
  const CAM_RIGHT = new T.Vector3().crossVectors(CAM_FORWARD, new T.Vector3(0, 1, 0)).normalize();
  const CAM_UP = new T.Vector3().crossVectors(CAM_RIGHT, CAM_FORWARD).normalize();

  const THEME_FALLBACK = {
    coral: '#D57C63',
    mustard: '#E4BF68',
    sage: '#9DB29B',
    sky: '#8AA7BF',
    lilac: '#A98FA8',
    teal: '#7FA9A3',
    rose: '#D9A0A3',
    cream: '#E8DDC7',
    music: '#2F3A4C',
    sun: '#E0AE54',
  };

  function topOf(p) {
    return p && typeof p.topY === 'number' ? p.topY : BLOCK_TOP;
  }

  function mapGame(gx, gy) {
    // Linear map so that the game's ±(0.8, -0.6) diagonal lands on the
    // 3D −Z (up-right) / −X (up-left) isometric axes.
    return {
      x: (0.625 * gx + 0.8333 * gy) * KM,
      z: (-0.625 * gx + 0.8333 * gy) * KM,
    };
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ------------------------------------------------------------------ */
  /*  Fallback assets (only used if js/models.js failed to load)         */
  /* ------------------------------------------------------------------ */

  function makeFallbackModels() {
    const geoCache = new Map();
    const matCache = new Map();

    function mat(theme) {
      if (!matCache.has(theme)) {
        const color = new T.Color(THEME_FALLBACK[theme] || '#D57C63');
        matCache.set(
          theme,
          new T.MeshPhysicalMaterial({
            color,
            roughness: 0.62,
            metalness: 0,
            clearcoat: 0.12,
            clearcoatRoughness: 0.65,
            envMapIntensity: 0.6,
          })
        );
      }
      return matCache.get(theme);
    }

    function boxGeo(s) {
      const key = `box-${s.toFixed(2)}`;
      if (!geoCache.has(key)) {
        geoCache.set(key, new T.RoundedBoxGeometry(s * 2, BLOCK_TOP, s * 2, 5, 0.12));
      }
      return geoCache.get(key);
    }

    function cylGeo(s) {
      const key = `cyl-${s.toFixed(2)}`;
      if (!geoCache.has(key)) {
        geoCache.set(key, new T.CylinderGeometry(s, s, BLOCK_TOP, 48, 1, false));
      }
      return geoCache.get(key);
    }

    return {
      BLOCK_HEIGHT: BLOCK_TOP,
      PAWN_HEIGHT: 1.62,
      createBlock(_T, { shape, r, theme }) {
        const s = r * 0.022;
        const g = new T.Group();
        const m = new T.Mesh(shape === 'cylinder' ? cylGeo(s) : boxGeo(s), mat(theme));
        m.position.y = -BLOCK_TOP / 2;
        m.castShadow = true;
        m.receiveShadow = true;
        g.add(m);
        return g;
      },
      createPawn() {
        const g = new T.Group();
        const pts = [
          new T.Vector2(0.001, 0),
          new T.Vector2(0.44, 0),
          new T.Vector2(0.45, 0.06),
          new T.Vector2(0.38, 0.15),
          new T.Vector2(0.3, 0.35),
          new T.Vector2(0.24, 0.7),
          new T.Vector2(0.2, 0.95),
          new T.Vector2(0.22, 1.02),
          new T.Vector2(0.15, 1.08),
          new T.Vector2(0.13, 1.14),
          new T.Vector2(0.2, 1.24),
          new T.Vector2(0.3, 1.32),
          new T.Vector2(0.34, 1.42),
          new T.Vector2(0.34, 1.54),
          new T.Vector2(0.24, 1.66),
          new T.Vector2(0.001, 1.7),
        ];
        const m = new T.Mesh(
          new T.LatheGeometry(pts, 56),
          new T.MeshPhysicalMaterial({
            color: 0x1c1c20,
            roughness: 0.26,
            metalness: 0.1,
            clearcoat: 0.9,
            clearcoatRoughness: 0.16,
            envMapIntensity: 1.1,
          })
        );
        m.castShadow = true;
        m.receiveShadow = true;
        g.add(m);
        return g;
      },
    };
  }

  /* ------------------------------------------------------------------ */
  /*  Textures                                                            */
  /* ------------------------------------------------------------------ */

  function makePaperTexture(maxAniso) {
    const size = 512;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.fillStyle = '#f2ede2';
    g.fillRect(0, 0, size, size);

    // Soft warm/cool mottling — subtle, like uncoated paper.
    const rng = mulberry32(9182);
    for (let i = 0; i < 42; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = 40 + rng() * 110;
      const warm = rng() > 0.45;
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, warm ? 'rgba(255,248,232,0.2)' : 'rgba(214,201,176,0.14)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }

    // Fine paper fibers / grain.
    for (let i = 0; i < 9000; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const a = 0.015 + rng() * 0.045;
      g.fillStyle = rng() > 0.5 ? `rgba(120,104,78,${a})` : `rgba(255,252,245,${a * 1.6})`;
      const w = 0.6 + rng() * 1.4;
      g.fillRect(x, y, w, w);
    }
    for (let i = 0; i < 60; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const len = 8 + rng() * 26;
      const a = rng() * Math.PI;
      g.strokeStyle = `rgba(255,252,244,${0.05 + rng() * 0.08})`;
      g.lineWidth = 0.6 + rng() * 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      g.stroke();
    }

    const tex = new T.CanvasTexture(c);
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.repeat.set(20, 20);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = maxAniso || 4;
    return tex;
  }

  function makeBlobTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(30,24,17,0.62)');
    grad.addColorStop(0.32, 'rgba(30,24,17,0.42)');
    grad.addColorStop(0.62, 'rgba(30,24,17,0.16)');
    grad.addColorStop(1, 'rgba(30,24,17,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.NoColorSpace;
    return tex;
  }

  function makeGlowTexture() {
    const size = 128;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,244,214,0.9)');
    grad.addColorStop(0.35, 'rgba(255,232,186,0.42)');
    grad.addColorStop(1, 'rgba(255,232,186,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    return new T.CanvasTexture(c);
  }

  function makeGrainCanvas() {
    const size = 160;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const img = g.createImageData(size, size);
    const rng = mulberry32(4242);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = rng();
      const dark = v < 0.5;
      img.data[i] = dark ? 52 : 255;
      img.data[i + 1] = dark ? 43 : 250;
      img.data[i + 2] = dark ? 30 : 240;
      img.data[i + 3] = Math.floor(Math.abs(v - 0.5) * 2 * 78 * rng());
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  /* ------------------------------------------------------------------ */
  /*  Scene                                                               */
  /* ------------------------------------------------------------------ */

  class JumpScene {
    constructor(canvas) {
      this.canvas = canvas;
      this.W = 1;
      this.H = 1;
      this.dpr = 1;
      this.failed = false;
      this.clock = 0;
      this.mode = 'menu';
      this.snapNext = true;
      this.cam = { focus: new T.Vector3(), dist: 12, ready: false };
      this.entries = new Map(); // platform object → { group, blob, shadowScale }
      this.rings = [];
      this.flashes = [];
      this.floats = [];
      this.particles = [];
      this.shake = { t: 0, dur: 0, amp: 0 };
      this.grainPattern = null;
      this.lastFrame = null;

      let renderer;
      try {
        renderer = new T.WebGLRenderer({
          canvas,
          antialias: true,
          alpha: false,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance',
        });
      } catch (err) {
        this.failed = true;
        this.failMessage = '当前浏览器无法启用 3D 画面';
        return;
      }
      this.renderer = renderer;
      renderer.setClearColor(PAPER, 1);
      renderer.outputColorSpace = T.SRGBColorSpace;
      renderer.toneMapping = T.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.95;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = T.PCFSoftShadowMap;
      this.maxAniso = renderer.capabilities.getMaxAnisotropy();

      this.scene = new T.Scene();
      this.scene.background = new T.Color(PAPER);
      // No fog: the fitted camera sits far back for portrait framing, and the
      // paper floor already fades softly into the matching background.
      this.scene.fog = null;

      this.camera = new T.PerspectiveCamera(FOV, 1, 0.5, 220);
      this.camera.position.copy(CAM_DIR).multiplyScalar(14);

      // ---- Environment: soft studio reflections -------------------------
      try {
        const pmrem = new T.PMREMGenerator(renderer);
        const envScene = new T.RoomEnvironment();
        const rt = pmrem.fromScene(envScene, 0.045);
        this.envRT = rt;
        this.scene.environment = rt.texture;
        this.scene.environmentIntensity = 0.30;
        if (envScene.dispose) envScene.dispose();
        pmrem.dispose();
      } catch (err) {
        /* environment is a bonus; lights still carry the scene */
      }

      // ---- Lights -------------------------------------------------------
      this.hemi = new T.HemisphereLight(0xfff8ec, 0xb7ab97, 0.2);
      this.scene.add(this.hemi);

      this.keyLight = new T.DirectionalLight(0xfff1dc, 2.0);
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(2048, 2048);
      this.keyLight.shadow.camera.left = -6.5;
      this.keyLight.shadow.camera.right = 6.5;
      this.keyLight.shadow.camera.top = 6.5;
      this.keyLight.shadow.camera.bottom = -6.5;
      this.keyLight.shadow.camera.near = 0.5;
      this.keyLight.shadow.camera.far = 32;
      this.keyLight.shadow.bias = -0.00035;
      this.keyLight.shadow.normalBias = 0.022;
      this.keyLight.shadow.radius = 5;
      this.keyLight.shadow.blurSamples = 12;
      this.keyOffset = new T.Vector3(-4.6, 9.4, 4.4);
      this.scene.add(this.keyLight, this.keyLight.target);

      this.fillLight = new T.DirectionalLight(0xd9e5ec, 0.4);
      this.fillOffset = new T.Vector3(5.6, 3.2, 2.2);
      this.scene.add(this.fillLight, this.fillLight.target);

      this.rimLight = new T.DirectionalLight(0xffe2c4, 0.7);
      this.rimOffset = new T.Vector3(-2.6, 3.6, -5.4);
      this.scene.add(this.rimLight, this.rimLight.target);

      // ---- Textures / shared materials ----------------------------------
      this.blobTex = makeBlobTexture();
      this.glowTex = makeGlowTexture();
      this.grainCanvas = makeGrainCanvas();
      this.paperColor = new T.Color(PAPER);

      // ---- Paper floor ---------------------------------------------------
      const paperTex = makePaperTexture(this.maxAniso);
      const floorMat = new T.MeshStandardMaterial({
        color: 0xffffff,
        map: paperTex,
        roughness: 0.95,
        metalness: 0,
        envMapIntensity: 0.25,
      });
      this.floor = new T.Mesh(new T.PlaneGeometry(400, 400), floorMat);
      this.floor.rotation.x = -Math.PI / 2;
      this.floor.position.y = 0;
      this.floor.receiveShadow = true;
      this.scene.add(this.floor);

      // A very soft light pool under the action: keeps the centre warm and
      // lets the paper fall away toward the edges.
      const poolTex = makeGlowTexture();
      const poolMat = new T.MeshBasicMaterial({
        map: poolTex,
        color: 0xfff4de,
        transparent: true,
        opacity: 0.04,
        depthWrite: false,
        blending: T.AdditiveBlending,
        toneMapped: false,
      });
      this.pool = new T.Mesh(new T.PlaneGeometry(16, 16), poolMat);
      this.pool.rotation.x = -Math.PI / 2;
      this.pool.position.y = 0.01;
      this.pool.renderOrder = 0;
      this.scene.add(this.pool);

      // ---- Models --------------------------------------------------------
      this.models = window.JumpModels || makeFallbackModels();
      this.pawn = this.models.createPawn(T);
      this.pawn.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      this.scene.add(this.pawn);

      // Grounding blob under the pawn (on top of the current block).
      this.pawnBlob = new T.Mesh(
        new T.PlaneGeometry(1, 1),
        new T.MeshBasicMaterial({
          map: this.blobTex,
          color: 0x241c14,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
          toneMapped: false,
        })
      );
      this.pawnBlob.rotation.x = -Math.PI / 2;
      this.pawnBlob.renderOrder = 4;
      this.scene.add(this.pawnBlob);

      // ---- 2D overlay (grain, vignette, floats, notes, sparkles) ---------
      this.overlay = document.createElement('canvas');
      this.overlay.setAttribute('aria-hidden', 'true');
      Object.assign(this.overlay.style, {
        position: 'fixed',
        inset: '0',
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: '2',
      });
      const host = document.getElementById('app') || document.body;
      host.appendChild(this.overlay);
      this.octx = this.overlay.getContext('2d');

      this._tmpV = new T.Vector3();
      this._tmpV2 = new T.Vector3();

      this.resize(window.innerWidth || 390, window.innerHeight || 844, window.devicePixelRatio || 1);
    }

    failMessage() {
      return this.failMessage || '';
    }

    resize(W, H, dpr) {
      this.W = Math.max(1, W);
      this.H = Math.max(1, H);
      this.dpr = clamp(dpr || 1, 1, 2.5);
      if (this.failed || !this.renderer) return;
      this.renderer.setPixelRatio(this.dpr);
      this.renderer.setSize(this.W, this.H, false);
      this.camera.aspect = this.W / this.H;
      this.camera.updateProjectionMatrix();

      this.overlay.width = Math.round(this.W * this.dpr);
      this.overlay.height = Math.round(this.H * this.dpr);
      this.octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

      this.grainPattern = this.octx.createPattern(this.grainCanvas, 'repeat');
      this.snapNext = true;
    }

    snap() {
      this.snapNext = true;
    }

    clearTransient() {
      for (const r of this.rings) this._disposeRing(r);
      this.rings = [];
      for (const f of this.flashes) this._disposeFlash(f);
      this.flashes = [];
      this.floats = [];
      this.particles = [];
      this.shake = { t: 0, dur: 0, amp: 0 };
    }

    /* ---------------- Camera ------------------------------------------- */

    _makePoints(frame) {
      const cur = frame.platforms[frame.currentIndex];
      const tgt = frame.platforms[frame.targetIndex];
      const pts = [];
      const addBlock = (p) => {
        if (!p) return;
        const c = mapGame(p.x, p.y);
        const s = p.r * 0.022;
        const top = topOf(p);
        for (const dx of [-s, s]) {
          for (const dz of [-s, s]) {
            pts.push(new T.Vector3(c.x + dx, top + 0.08, c.z + dz));
            pts.push(new T.Vector3(c.x + dx, 0, c.z + dz));
          }
        }
      };
      addBlock(cur);
      addBlock(tgt);
      const menu = frame.mode === 'menu';
      const pawnH = (this.models.PAWN_HEIGHT || 1.62) * PAWN_SCALE;
      const pl = frame.player || (cur ? { x: cur.x, y: cur.y } : { x: 0, y: 0 });
      const pc = mapGame(pl.x, pl.y);
      const footY = typeof pl.footY === 'number' ? pl.footY : (cur ? topOf(cur) : BLOCK_TOP);
      if (cur) {
        // Pawn head at its TRUE standing point (which may be off-centre and on
        // a higher/lower pedestal). In play, leave headroom for the jump; in
        // the menu still life the scene stays clear of the title and CTA.
        pts.push(new T.Vector3(pc.x, footY + pawnH + 0.14, pc.z));
        if (!menu) pts.push(new T.Vector3(pc.x, footY + pawnH + 0.7, pc.z));
        // While falling the whole lying body must stay framed: add the real
        // tilted head position plus a little body-radius margin around both
        // ends (otherwise the fallen pawn can be cut off by the screen edge).
        if (!menu && typeof pl.fallTilt === 'number' && typeof pl.fallTipX === 'number') {
          const tx = pl.fallTipX;
          const ty = pl.fallTipY;
          let dx3 = 0.625 * tx + 0.8333 * ty;
          let dz3 = -0.625 * tx + 0.8333 * ty;
          const dl = Math.hypot(dx3, dz3) || 1;
          dx3 /= dl;
          dz3 /= dl;
          const sinT = Math.sin(pl.fallTilt);
          const cosT = Math.cos(pl.fallTilt);
          const foot = new T.Vector3(pc.x, footY, pc.z);
          const head = new T.Vector3(
            pc.x + dx3 * pawnH * sinT,
            footY + pawnH * cosT,
            pc.z + dz3 * pawnH * sinT
          );
          const addDisc = (v, rad) => {
            pts.push(v.clone());
            pts.push(v.clone().addScaledVector(CAM_RIGHT, rad));
            pts.push(v.clone().addScaledVector(CAM_RIGHT, -rad));
            pts.push(v.clone().addScaledVector(CAM_UP, rad * 0.75));
            pts.push(v.clone().addScaledVector(CAM_UP, -rad * 0.75));
          };
          addDisc(foot, 0.62);
          addDisc(head, 0.62);
        }
      }
      if (!menu && tgt && cur) {
        // Keep the arc inside the frame near the midpoint of the jump.
        const b = mapGame(tgt.x, tgt.y);
        pts.push(
          new T.Vector3(
            (pc.x + b.x) / 2,
            Math.max(footY, topOf(tgt)) + pawnH + 0.82,
            (pc.z + b.z) / 2
          )
        );
      }
      // v7: when the optional assist is drawing the predicted parabola, keep
      // the entire predicted path and its landing reticle inside the frame so
      // even a big overcharge cannot push the reticle/arc off-screen. This
      // only affects framing while charging with the option ON; the idle /
      // regular-play framing and fall/gameover framing are unchanged.
      if (!menu && frame.assist && Array.isArray(frame.assist.points) && frame.assist.points.length) {
        for (const ap of frame.assist.points) {
          const c = mapGame(ap.x, ap.y);
          pts.push(new T.Vector3(c.x, ap.footY + 0.12, c.z));
        }
        if (frame.assist.end) {
          const ec = mapGame(frame.assist.end.x, frame.assist.end.y);
          pts.push(new T.Vector3(ec.x, frame.assist.end.footY + 0.12, ec.z));
        }
      }
      return pts;
    }

    _desiredCamera(frame) {
      const pts = this._makePoints(frame);
      if (!pts.length) {
        return { focus: new T.Vector3(0, 0.7, 0), dist: 13 };
      }
      let uMin = Infinity;
      let uMax = -Infinity;
      let vMin = Infinity;
      let vMax = -Infinity;
      let dSum = 0;
      for (const p of pts) {
        const u = p.dot(CAM_RIGHT);
        const v = p.dot(CAM_UP);
        const d = p.dot(CAM_DIR);
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
        dSum += d;
      }
      const dAvg = dSum / pts.length;
      const cu = (uMin + uMax) / 2;
      const cv = (vMin + vMax) / 2;
      const halfW = Math.max(0.35, (uMax - uMin) / 2);
      const halfH = Math.max(0.35, (vMax - vMin) / 2);

      const menu = frame.mode === 'menu';
      const falling = frame.mode === 'falling' || frame.mode === 'gameover';
      const aspect = this.W / this.H;
      const tan = Math.tan((FOV * Math.PI) / 360);
      // v7 distance legibility: on-screen gaps used to grow only ~1.3–1.5×
      // from near to far while the required hold grew ~2.8×, because the fit
      // always used generous padding and a constant back-off. During play
      // (never falling/gameover!) use tighter framing for longer gaps, so
      // far targets sit visibly farther apart relative to near ones. The
      // falling/gameover and poster framings keep their existing margins.
      let farness = 0;
      if (!menu && !falling && frame.platforms) {
        const curB = frame.platforms[frame.currentIndex];
        const tgtB = frame.platforms[frame.targetIndex];
        if (curB && tgtB) {
          const gapPx = Math.hypot(tgtB.x - curB.x, tgtB.y - curB.y);
          // Full tightening for every far-band target (192–235 world px);
          // continuous easing for mid/initial; near keeps the original look.
          if (tgtB.band === 'far') farness = 1;
          else if (tgtB.band === 'near') farness = 0;
          else farness = clamp((gapPx - 128) / 80, 0, 0.5);
        }
      }
      const padW = menu ? 1.34 : falling ? 1.42 : 1.2 - 0.15 * farness;
      const padH = menu ? 1.52 : falling ? 1.36 : 1.22 - 0.19 * farness;
      const distW = (halfW * padW) / (tan * aspect);
      const distH = (halfH * padH) / tan;
      let dist = Math.max(distW, distH) + (menu || falling ? 2.6 : 2.6 - 1.0 * farness);
      dist = clamp(dist, 7.5, 105);

      // Desired vertical centre of the still life (CSS px fraction).
      const centerY = menu ? 0.525 : 0.545;
      const visH = 2 * dist * tan;
      const upShift = (centerY - 0.5) * visH;

      const focus = new T.Vector3()
        .addScaledVector(CAM_RIGHT, cu)
        .addScaledVector(CAM_UP, cv + upShift)
        .addScaledVector(CAM_DIR, dAvg);

      return { focus, dist };
    }

    _updateCamera(frame, dt) {
      const desired = this._desiredCamera(frame);
      if (this.snapNext || !this.cam.ready) {
        this.cam.focus.copy(desired.focus);
        this.cam.dist = desired.dist;
        this.cam.ready = true;
        this.snapNext = false;
      } else {
        // Follow a falling pawn a little faster so it stays comfortably in
        // frame while it topples away from the blocks.
        const follow = frame.mode === 'falling' || frame.mode === 'gameover' ? 11 : 6.2;
        const k = 1 - Math.exp(-follow * dt);
        this.cam.focus.lerp(desired.focus, k);
        this.cam.dist += (desired.dist - this.cam.dist) * k;
      }

      // Shake (camera-space, tiny).
      let sx = 0;
      let sy = 0;
      if (this.shake.t > 0 && this.shake.dur > 0) {
        const p = 1 - this.shake.t / this.shake.dur;
        const amp = this.shake.amp * Math.pow(1 - clamp(p, 0, 1), 2);
        sx = Math.sin(this.clock * 83 + 1.1) * amp;
        sy = Math.cos(this.clock * 67 + 0.3) * amp;
        this.shake.t = Math.max(0, this.shake.t - dt);
      }

      this.camera.position
        .copy(this.cam.focus)
        .addScaledVector(CAM_DIR, this.cam.dist)
        .addScaledVector(CAM_RIGHT, sx)
        .addScaledVector(CAM_UP, sy);
      this.camera.lookAt(
        this._tmpV
          .copy(this.cam.focus)
          .addScaledVector(CAM_RIGHT, sx)
          .addScaledVector(CAM_UP, sy)
      );
      this.camera.updateMatrixWorld();

      // Lights follow the action so shadow maps stay crisp and centred.
      const f = this.cam.focus;
      this.keyLight.position.copy(f).add(this.keyOffset);
      this.keyLight.target.position.copy(f);
      this.keyLight.target.updateMatrixWorld();
      this.fillLight.position.copy(f).add(this.fillOffset);
      this.fillLight.target.position.copy(f);
      this.fillLight.target.updateMatrixWorld();
      this.rimLight.position.copy(f).add(this.rimOffset);
      this.rimLight.target.position.copy(f);
      this.rimLight.target.updateMatrixWorld();
      this.pool.position.set(f.x, 0.008, f.z);
      // The paper floor is a 400×400 plane tiled every 20 units; follow the
      // action in 20-unit steps so long runs never see the edge of the set
      // and the grain stays anchored to world space.
      this.floor.position.x = Math.round(f.x / 20) * 20;
      this.floor.position.z = Math.round(f.z / 20) * 20;

      // Keep the shadow frustum around the current + target pair.
      const cur = frame.platforms[frame.currentIndex];
      const tgt = frame.platforms[frame.targetIndex];
      if (cur && tgt) {
        const a = mapGame(cur.x, cur.y);
        const b = mapGame(tgt.x, tgt.y);
        const mx = (a.x + b.x) / 2;
        const mz = (a.z + b.z) / 2;
        const half = clamp(Math.hypot(a.x - b.x, a.z - b.z) * 0.75 + 2.6, 4.2, 12);
        const sc = this.keyLight.shadow.camera;
        sc.left = -half;
        sc.right = half;
        sc.top = half;
        sc.bottom = -half;
        sc.updateProjectionMatrix();
      }
    }

    _lightFor(frame, dt) {
      // key / fill / rim follow focus (done in _updateCamera)
      void frame;
      void dt;
    }

    /* ---------------- Projection --------------------------------------- */

    project(gx, gy, y = BLOCK_TOP) {
      if (this.failed || !this.camera) return { x: 0, y: 0 };
      const m = mapGame(gx, gy);
      const v = this._tmpV2.set(m.x, y, m.z).project(this.camera);
      return {
        x: (v.x * 0.5 + 0.5) * this.W,
        y: (-v.y * 0.5 + 0.5) * this.H,
      };
    }

    /* ---------------- Platform sync ------------------------------------ */

    _syncPlatforms(frame) {
      const live = new Set(frame.platforms);
      for (const [p, entry] of this.entries) {
        if (!live.has(p)) {
          this.scene.remove(entry.group, entry.blob);
          this.entries.delete(p);
        }
      }
      for (const p of frame.platforms) {
        if (this.entries.has(p)) continue;
        const pos = mapGame(p.x, p.y);
        const topY = topOf(p);
        const g = this.models.createBlock(T, {
          shape: p.shape,
          r: p.r,
          theme: p.theme,
          special: p.special || null,
          height: topY,
        });
        g.position.set(pos.x, topY, pos.z);
        const mats = [];
        g.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
            if (o.material && !Array.isArray(o.material)) {
              o.material = o.material.clone();
              mats.push({ mat: o.material, base: o.material.color.clone() });
            }
          }
        });
        const s = p.r * 0.022;
        const blob = new T.Mesh(
          new T.PlaneGeometry(1, 1),
          new T.MeshBasicMaterial({
            map: this.blobTex,
            color: 0x241c14,
            transparent: true,
            opacity: 0.34,
            depthWrite: false,
            toneMapped: false,
          })
        );
        blob.rotation.x = -Math.PI / 2;
        blob.position.set(pos.x, 0.006, pos.z);
        blob.scale.set(s * 3.7, s * 3.7, 1);
        blob.renderOrder = 1;
        const blobScale = s * 3.7;
        blob.scale.set(blobScale, blobScale, 1);
        this.scene.add(g, blob);
        this.entries.set(p, { group: g, blob, blobScale, mats, fade: 0, baseY: topY });
      }
    }

    /* ---------------- Transient triggers -------------------------------- */

    _spawnRing({ x, y, color, alpha, r0, r1, life, delay = 0, width = 1, y3 = BLOCK_TOP + 0.014 }) {
      const prefix = String(color).replace('#', '');
      const c = new T.Color(`#${prefix}`);
      const geo = new T.RingGeometry(1 - 0.055 * width, 1, 72, 1);
      const mat = new T.MeshBasicMaterial({
        color: c,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: T.DoubleSide,
        toneMapped: false,
      });
      const mesh = new T.Mesh(geo, mat);
      const pos = mapGame(x, y);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(pos.x, y3, pos.z);
      mesh.renderOrder = 5;
      mesh.visible = false;
      this.scene.add(mesh);
      this.rings.push({ mesh, geo, mat, t: 0, delay, life, r0, r1, alpha });
    }

    _disposeRing(r) {
      if (!r) return;
      this.scene.remove(r.mesh);
      r.geo.dispose();
      r.mat.dispose();
    }

    _spawnFlash({ x, y, color, alpha, r0, r1, life, y3 = BLOCK_TOP + 0.011 }) {
      const c = new T.Color(color);
      const mat = new T.MeshBasicMaterial({
        map: this.glowTex,
        color: c,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: T.AdditiveBlending,
        toneMapped: false,
      });
      const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), mat);
      const pos = mapGame(x, y);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(pos.x, y3, pos.z);
      mesh.renderOrder = 4;
      mesh.visible = false;
      this.scene.add(mesh);
      this.flashes.push({ mesh, mat, geo: mesh.geometry, t: 0, life, r0, r1, alpha });
    }

    _disposeFlash(f) {
      if (!f) return;
      this.scene.remove(f.mesh);
      f.geo.dispose();
      f.mat.dispose();
    }

    triggerHop({ x, y, r, topY }) {
      if (this.failed) return;
      const top = typeof topY === 'number' ? topY : BLOCK_TOP;
      const s = r * 0.022;
      this._spawnRing({
        x,
        y,
        color: '#2a2b2f',
        alpha: 0.2,
        r0: s * 0.28,
        r1: s * 0.94,
        life: 0.46,
        width: 0.9,
        y3: top + 0.014,
      });
      this._spawnParticles(
        this._landingScreen(x, y, top),
        4,
        { spread: 26, up: [16, 42], colors: ['#D9C7A6', '#B9A98C'], shapes: ['dot'], size: [1.6, 2.8], life: [0.35, 0.55] }
      );
    }

    _landingScreen(x, y, top = BLOCK_TOP) {
      return this.project(x, y, top);
    }

    triggerLanding({ x, y, r, perfect, special, gain, tag, topY }) {
      if (this.failed) return;
      const top = typeof topY === 'number' ? topY : BLOCK_TOP;
      const s = r * 0.022;
      this._spawnRing({
        x,
        y,
        color: perfect ? '#C9A15F' : '#2a2b2f',
        alpha: perfect ? 0.58 : 0.24,
        r0: s * 0.22,
        r1: s * 1.0,
        life: perfect ? 0.66 : 0.52,
        width: perfect ? 1.35 : 1.0,
        y3: top + 0.014,
      });
      if (perfect) {
        this._spawnRing({
          x,
          y,
          color: '#E3C481',
          alpha: 0.44,
          r0: s * 0.14,
          r1: s * 0.82,
          life: 0.7,
          delay: 0.08,
          width: 0.95,
          y3: top + 0.015,
        });
        this._spawnFlash({
          x,
          y,
          color: '#f4d79b',
          alpha: 0.42,
          r0: s * 2.6,
          r1: s * 5.6,
          life: 0.5,
          y3: top + 0.012,
        });
      } else if (special) {
        this._spawnRing({
          x,
          y,
          color: '#E3C481',
          alpha: 0.3,
          r0: s * 0.18,
          r1: s * 0.9,
          life: 0.62,
          delay: 0.07,
          width: 0.9,
          y3: top + 0.014,
        });
      }

      const sp = this._landingScreen(x, y, top);
      if (perfect) {
        this._spawnParticles(sp, reduceMotion ? 4 : 9, {
          spread: 44,
          up: [46, 118],
          gravity: 165,
          colors: ['#E8CFA0', '#F6EBCF', '#C9A15F', '#D8B776'],
          shapes: ['diamond', 'star', 'diamond', 'dot'],
          size: [2.2, 4.6],
          life: [0.55, 0.95],
        });
      } else {
        this._spawnParticles(sp, 3, {
          spread: 28,
          up: [12, 44],
          gravity: 120,
          colors: ['#D9C7A6', '#B9A98C'],
          shapes: ['dot'],
          size: [1.4, 2.6],
          life: [0.32, 0.5],
        });
      }

      if (special === 'music') {
        this._spawnParticles(sp, reduceMotion ? 3 : 5, {
          spread: 86,
          up: [24, 46],
          gravity: -6,
          drag: 1,
          colors: ['#E6C988', '#F6E5BA', '#D8B16A'],
          shapes: ['note'],
          size: [8, 11],
          life: [0.95, 1.35],
        });
      } else if (special === 'sun') {
        this._spawnParticles(sp, reduceMotion ? 4 : 8, {
          spread: 52,
          up: [30, 78],
          gravity: 100,
          colors: ['#F5DEAC', '#E8C583', '#FFF4D6', '#D9AE62'],
          shapes: ['star', 'diamond'],
          size: [2.2, 4.2],
          life: [0.6, 1.0],
        });
      }

      if (tag || gain) {
        this.floats.push({
          x,
          y,
          topY: top,
          t: 0,
          life: tag ? 1.35 : 1.05,
          tag: tag || '',
          gain: gain ? `+${gain}` : '',
        });
      }
    }

    triggerFail({ x, y }) {
      void x;
      void y;
      if (this.failed) return;
      this.shake = { t: 0.32, dur: 0.32, amp: 0.05 };
    }

    // Soft dust + paper ring when the fallen pawn settles on the floor, or on
    // the top of the previous block when a short fall lands back on it.
    triggerFallImpact({ x, y, topY = 0 }) {
      if (this.failed) return;
      const base = typeof topY === 'number' ? topY : 0;
      this._spawnRing({
        x,
        y,
        color: '#3a332a',
        alpha: 0.2,
        r0: 0.3,
        r1: 1.55,
        life: 0.5,
        width: 0.8,
        y3: base + 0.016,
      });
      this._spawnParticles(this.project(x, y, base + 0.07), 5, {
        spread: 40,
        up: [8, 26],
        gravity: 45,
        colors: ['#D8CBB4', '#C6B79D', '#E7DCC7'],
        shapes: ['dot'],
        size: [1.6, 3.2],
        life: [0.35, 0.6],
      });
      this.shake = { t: 0.16, dur: 0.16, amp: 0.02 };
    }

    _spawnParticles(screenPos, count, opts) {
      const rng = Math.random;
      for (let i = 0; i < count; i++) {
        const shape = opts.shapes[i % opts.shapes.length];
        const spread = opts.spread || 30;
        const startX = screenPos.x + (rng() - 0.5) * spread * 0.4;
        const startY = screenPos.y + (rng() - 0.5) * 10;
        const up = opts.up || [30, 80];
        const vy = -(up[0] + rng() * (up[1] - up[0]));
        const vx = (rng() - 0.5) * 2 * (shape === 'note' ? 12 : 46);
        const size = (opts.size?.[0] || 2) + rng() * ((opts.size?.[1] || 4) - (opts.size?.[0] || 2));
        this.particles.push({
          x: startX,
          y: startY,
          vx,
          vy,
          gravity: opts.gravity ?? 140,
          drag: opts.drag ?? 0.985,
          rot: shape === 'note' ? (rng() - 0.5) * 0.5 : rng() * TAU,
          vr: shape === 'note' ? (rng() - 0.5) * 0.7 : (rng() - 0.5) * 5,
          size,
          color: opts.colors[i % opts.colors.length],
          shape,
          t: 0,
          life: (opts.life?.[0] || 0.5) + rng() * ((opts.life?.[1] || 0.9) - (opts.life?.[0] || 0.5)),
        });
      }
    }

    /* ---------------- Trail fade ---------------------------------------- */

    _updateFades(frame, dt) {
      const k = dt > 0 ? 1 - Math.exp(-4.6 * dt) : 1;
      for (let i = 0; i < frame.platforms.length; i++) {
        const p = frame.platforms[i];
        const entry = this.entries.get(p);
        if (!entry) continue;
        const age = frame.currentIndex - i;
        const target = age > 0 ? Math.min(0.68, 0.2 + 0.16 * (age - 1)) : 0;
        entry.fade += (target - entry.fade) * k;
        const f = entry.fade;
        if (entry.mats.length) {
          for (const m of entry.mats) {
            m.mat.color.copy(m.base).lerp(this.paperColor, f);
          }
        }
        if (entry.blob) {
          entry.blob.material.opacity = Math.min(entry.blob.material.opacity, 0.34 * (1 - f * 0.55));
        }
      }
    }

    /* ---------------- Update ------------------------------------------- */

    update(frame, dt) {
      if (this.failed || !this.renderer) return;
      this.clock = frame.clock;
      this.mode = frame.mode;
      this.lastFrame = frame;

      this._updateCamera(frame, dt);
      this._updateFades(frame, dt);

      // Ripples.
      for (let i = this.rings.length - 1; i >= 0; i--) {
        const r = this.rings[i];
        r.t += dt;
        const local = r.t - r.delay;
        if (local < 0) {
          r.mesh.visible = false;
          continue;
        }
        const p = clamp(local / r.life, 0, 1);
        if (p >= 1) {
          this._disposeRing(r);
          this.rings.splice(i, 1);
          continue;
        }
        const e = easeOutCubic(p);
        const rad = lerp(r.r0, r.r1, e);
        r.mesh.visible = true;
        r.mesh.scale.set(rad, rad, 1);
        r.mat.opacity = r.alpha * Math.pow(1 - p, 1.6);
      }

      // Glow flashes.
      for (let i = this.flashes.length - 1; i >= 0; i--) {
        const f = this.flashes[i];
        f.t += dt;
        const p = clamp(f.t / f.life, 0, 1);
        if (p >= 1) {
          this._disposeFlash(f);
          this.flashes.splice(i, 1);
          continue;
        }
        const rad = lerp(f.r0, f.r1, easeOutCubic(p));
        f.mesh.visible = true;
        f.mesh.scale.set(rad, rad, 1);
        f.mat.opacity = f.alpha * Math.pow(1 - p, 2);
      }

      // Float labels.
      for (let i = this.floats.length - 1; i >= 0; i--) {
        const fl = this.floats[i];
        fl.t += dt;
        if (fl.t >= fl.life) this.floats.splice(i, 1);
      }

      // 2D particles.
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.t += dt;
        if (p.t >= p.life) {
          this.particles.splice(i, 1);
          continue;
        }
        const dragK = Math.pow(p.drag ?? 0.985, dt * 60);
        p.vx *= dragK;
        p.vy = p.vy * dragK + p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
      }
    }

    /* ---------------- Overlay drawing ----------------------------------- */

    _text(ctx, text, x, y, font, color, alpha, align = 'center') {
      if (!text) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.font = font;
      ctx.shadowColor = 'rgba(244,239,230,0.95)';
      ctx.shadowBlur = 9;
      ctx.shadowOffsetY = 1;
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      ctx.restore();
    }


    /* ---------------- Optional trajectory assist -------------------------
     * A quiet dotted parabola in the studio's old-gold / graphite palette.
     * It is fed exact predicted points by game.js (same maths as the jump):
     * paper-coloured halo + ink-gold dots stay legible over cream, sky, coral
     * and dark music blocks; the landing reticle is solid old-gold when the
     * release lands on the target block, dashed coral when it would miss.
     * Drawn in the 2D overlay, below float text and particles; no animation,
     * no neon, no text, nothing when the option is off or not charging.
     * ------------------------------------------------------------------- */
    _drawAssist(ctx, assist) {
      const pts = [];
      for (const p of assist.points) {
        const sp = this.project(p.x, p.y, p.footY);
        pts.push(sp);
      }
      if (pts.length < 2) return;
      const s = clamp(viewScale(this.W, this.H), 0.85, 1.25);
      const on = !!assist.onTarget;
      const core = on ? '#7E5E2E' : '#B05B4B';
      const halo = 'rgba(247, 243, 235, .92)';
      const n = pts.length;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Dotted arc: slightly larger/stronger near the pawn, tapering toward
      // the landing point. Halo first so every dot reads on any block colour.
      // Skip the first two samples: at p=0/0.06 the dots would sit on the
      // porcelain pawn itself (reading like painted dots). The arc starts
      // just off the piece and still ends exactly at the predicted foot.
      for (let i = 2; i < n; i++) {
        const p = i / (n - 1);
        const pt = pts[i];
        const r = (2.15 - 0.95 * p) * s;
        const a = 0.94 - 0.22 * p;

        ctx.globalAlpha = 0.9;
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r + 1.5 * s, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = a;
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Landing reticle at the exact predicted foot point on the block top.
      const end = this.project(assist.end.x, assist.end.y, assist.end.footY);
      const ringR = 8.6 * s;
      const drawRing = (alpha) => {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = halo;
        ctx.lineWidth = 4.2 * s;
        ctx.beginPath();
        ctx.arc(end.x, end.y, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = core;
        ctx.lineWidth = 1.55 * s;
        if (!on) ctx.setLineDash([3.2 * s, 2.7 * s]);
        ctx.beginPath();
        ctx.arc(end.x, end.y, ringR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      };
      drawRing(0.96);

      // Small centre mark: dot when landing, a quiet cross when missing.
      ctx.save();
      ctx.globalAlpha = 0.9;
      if (on) {
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(end.x, end.y, 3.3 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(end.x, end.y, 1.8 * s, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = halo;
        ctx.lineWidth = 3.4 * s;
        ctx.beginPath();
        ctx.moveTo(end.x - 3.4 * s, end.y - 3.4 * s);
        ctx.lineTo(end.x + 3.4 * s, end.y + 3.4 * s);
        ctx.moveTo(end.x + 3.4 * s, end.y - 3.4 * s);
        ctx.lineTo(end.x - 3.4 * s, end.y + 3.4 * s);
        ctx.stroke();
        ctx.strokeStyle = core;
        ctx.lineWidth = 1.35 * s;
        ctx.beginPath();
        ctx.moveTo(end.x - 3.4 * s, end.y - 3.4 * s);
        ctx.lineTo(end.x + 3.4 * s, end.y + 3.4 * s);
        ctx.moveTo(end.x + 3.4 * s, end.y - 3.4 * s);
        ctx.lineTo(end.x - 3.4 * s, end.y + 3.4 * s);
        ctx.stroke();
      }
      ctx.restore();
      ctx.restore();
    }

    _drawOverlay(frame) {
      const ctx = this.octx;
      const { W, H } = this;
      if (!ctx) return;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      // Paper grain over the render.
      if (this.grainPattern) {
        ctx.save();
        ctx.globalAlpha = 0.045;
        ctx.fillStyle = this.grainPattern;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }

      // Soft photographic vignette.
      const vg = ctx.createRadialGradient(W / 2, H * 0.52, Math.min(W, H) * 0.34, W / 2, H * 0.52, Math.max(W, H) * 0.82);
      vg.addColorStop(0, 'rgba(68,52,30,0)');
      vg.addColorStop(0.72, 'rgba(68,52,30,0.03)');
      vg.addColorStop(1, 'rgba(68,52,30,0.11)');
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, W, H);

      // Twinkles around a special target block.
      const tgt = frame.platforms[frame.targetIndex];
      if (tgt && tgt.special && frame.mode !== 'menu' && frame.mode !== 'gameover' && frame.mode !== 'falling') {
        const p = this.project(tgt.x, tgt.y, topOf(tgt) + 0.58);
        const s = clamp(viewScale(this.W, this.H), 0.85, 1.25);
        const bob = Math.sin(frame.clock * 1.8) * 3;
        const c1 = tgt.special === 'music' ? '#E8CD92' : '#FFF4D8';
        this._star4(ctx, p.x - 44 * s, p.y - 16 + bob, 6.5 * s, c1, 0.85);
        this._star4(ctx, p.x + 50 * s, p.y - 30 - bob * 0.7, 4.2 * s, c1, 0.62);
      }

      // Optional trajectory assist: only while charging with the option on
      // (frame.assist is null otherwise). Under particles/floats and HUD.
      if (frame.assist && frame.assist.points && frame.assist.points.length > 1) {
        this._drawAssist(ctx, frame.assist);
      }

      // 2D particles first: notes, sparkles, diamonds.
      for (const pt of this.particles) {
        const prog = clamp(pt.t / pt.life, 0, 1);
        const alpha = Math.min(1, pt.t * 12) * (1 - Math.pow(prog, 2.2));
        if (alpha <= 0.01) continue;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rot);
        const s = pt.size;
        if (pt.shape === 'note') {
          drawNote(ctx, s * 0.95, pt.color);
        } else if (pt.shape === 'star') {
          this._star4(ctx, 0, 0, s, pt.color, 1);
        } else if (pt.shape === 'diamond') {
          ctx.fillStyle = pt.color;
          ctx.beginPath();
          ctx.moveTo(0, -s);
          ctx.lineTo(s * 0.68, 0);
          ctx.lineTo(0, s);
          ctx.lineTo(-s * 0.68, 0);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillStyle = pt.color;
          ctx.beginPath();
          ctx.arc(0, 0, s, 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }

      // Float labels on top: muted gold serif tag over a clean ink numeral.
      for (const f of this.floats) {
        const anchor = this.project(
          f.x,
          f.y,
          (typeof f.topY === 'number' ? f.topY : BLOCK_TOP) + (this.models.PAWN_HEIGHT || 1.62) * PAWN_SCALE + 0.68
        );
        const p = clamp(f.t / f.life, 0, 1);
        const rise = easeOutCubic(p) * 22;
        const alpha = Math.min(1, f.t / 0.14) * (1 - clamp((p - 0.62) / 0.38, 0, 1));
        if (alpha <= 0.01) continue;
        const vs = clamp(viewScale(this.W, this.H), 0.88, 1.18);
        const baseY = anchor.y - 4 - rise;
        if (f.tag) {
          this._text(
            ctx,
            f.tag,
            anchor.x,
            baseY - 15 * vs,
            `600 ${Math.round(14.5 * vs)}px ${FONT_SERIF}`,
            '#84622B',
            alpha
          );
          this._text(
            ctx,
            f.gain,
            anchor.x,
            baseY + 12 * vs,
            `600 ${Math.round(23 * vs)}px ${FONT_SANS}`,
            '#22252D',
            alpha
          );
        } else {
          this._text(
            ctx,
            f.gain,
            anchor.x,
            baseY + 2 * vs,
            `600 ${Math.round(20 * vs)}px ${FONT_SANS}`,
            '#22252D',
            alpha
          );
        }
      }
    }

    _star4(ctx, cx, cy, outer, color, alpha) {
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 4;
        const rad = i % 2 === 0 ? outer : outer * 0.34;
        const x = cx + Math.cos(a) * rad;
        const y = cy + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    /* ---------------- Render --------------------------------------------- */

    render(frame) {
      if (this.failed || !this.renderer) return;
      this.lastFrame = frame;
      this.clock = frame.clock;
      this.mode = frame.mode;

      this._syncPlatforms(frame);

      // Platform entrance + special breathing.
      for (const [p, entry] of this.entries) {
        const ap = p.bornAt < 0 ? 1 : easeOutCubic(clamp((frame.clock - p.bornAt) / 0.5, 0, 1));
        const sc = 0.84 + 0.16 * ap;
        entry.group.scale.setScalar(sc);
        entry.group.position.y = entry.baseY + (1 - ap) * 0.3;
        entry.blob.material.opacity = 0.34 * ap * (1 - entry.fade * 0.55);
        entry.blob.scale.set(entry.blobScale * (0.8 + 0.2 * ap), entry.blobScale * (0.8 + 0.2 * ap), 1);
      }

      // Pawn transform.
      const pl = frame.player;
      const pm = mapGame(pl.x, pl.y);
      const curTop = frame.platforms[frame.currentIndex] ? topOf(frame.platforms[frame.currentIndex]) : BLOCK_TOP;
      const footY = typeof pl.footY === 'number' ? pl.footY : curTop + (pl.air || 0) * AIR_SCALE;
      this.pawn.position.set(pm.x, footY, pm.z);
      const sy = clamp(pl.sy || 1, 0.55, 1.35);
      const sx = clamp(pl.sx || 1, 0.7, 1.4);
      this.pawn.scale.set(sx * PAWN_SCALE, sy * PAWN_SCALE, sx * PAWN_SCALE);

      // Normal play: lean/roll in screen space around the camera forward axis.
      // Fall: tip around a horizontal ground-plane axis toward the fall direction
      // (overjumps topple forward in the overshoot direction; short misses slip
      // sideways away from the target), so the pawn never cuts through a block.
      const qYaw = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -0.35);
      if (typeof pl.fallTilt === 'number' && typeof pl.fallTipX === 'number') {
        const tx = pl.fallTipX;
        const ty = pl.fallTipY;
        let dx3 = 0.625 * tx + 0.8333 * ty;
        let dz3 = -0.625 * tx + 0.8333 * ty;
        const dl = Math.hypot(dx3, dz3) || 1;
        dx3 /= dl;
        dz3 /= dl;
        const tipAxis = new T.Vector3(0, 1, 0).cross(new T.Vector3(dx3, 0, dz3)).normalize();
        const qTip = new T.Quaternion().setFromAxisAngle(tipAxis, pl.fallTilt);
        this.pawn.quaternion.copy(qTip).multiply(qYaw);
      } else {
        const lean = -(pl.tilt || 0) - (pl.rot || 0);
        const qLean = new T.Quaternion().setFromAxisAngle(CAM_FORWARD, lean);
        this.pawn.quaternion.copy(qLean).multiply(qYaw);
      }

      // Pawn contact shadow blob on the current block top while grounded.
      const lift = Math.max(0, footY - curTop);
      const airNorm = clamp(lift / 1.4, 0, 1);
      const grounded = frame.mode !== 'falling' && frame.mode !== 'gameover';
      const blobA = grounded ? 0.34 * (1 - airNorm * 0.85) : 0;
      this.pawnBlob.position.set(pm.x, curTop + 0.006, pm.z);
      this.pawnBlob.material.opacity = blobA;
      const bs = 2.05 * (1 - airNorm * 0.4);
      this.pawnBlob.scale.set(bs, bs, 1);
      this.pawnBlob.visible = blobA > 0.01;

      this.renderer.render(this.scene, this.camera);
      this._drawOverlay(frame);
    }
  }

  function viewScale(W, H) {
    return Math.max(0.78, Math.min(W / 430, (H * 1.05) / 700, 1.38));
  }

  function drawNote(ctx, size, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const h = size * 1.7;
    ctx.save();
    ctx.translate(-0.16 * h, 0.3 * h);
    ctx.rotate(-0.38);
    ctx.beginPath();
    ctx.ellipse(0, 0, 0.22 * h, 0.15 * h, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
    ctx.lineWidth = Math.max(1.6, 0.09 * h);
    ctx.beginPath();
    ctx.moveTo(0.06 * h, 0.28 * h);
    ctx.lineTo(0.06 * h, -0.42 * h);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0.06 * h, -0.42 * h);
    ctx.bezierCurveTo(0.22 * h, -0.4 * h, 0.36 * h, -0.28 * h, 0.34 * h, -0.1 * h);
    ctx.bezierCurveTo(0.3 * h, -0.22 * h, 0.2 * h, -0.26 * h, 0.06 * h, -0.24 * h);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  window.JumpScene = JumpScene;
  window.JumpSceneConstants = { BLOCK_TOP, KM, AIR_SCALE, FOV, PAPER };
})();
