/*!
 * 跳一跳 — minimal 3D platforms and a porcelain pawn.
 *
 * Public API (window.JumpScene):
 *   new JumpScene(canvas)
 *   resize(width, height, dpr)
 *   update(frame, dt)   // camera, effects, transient animation (game clock)
 *   render(frame)       // WebGL + 2D overlay (floats, sparkles, assist)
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
      this.entries = new Map();
      this.rings = [];
      this.flashes = [];
      this.floats = [];
      this.particles = [];
      this.shake = { t: 0, dur: 0, amp: 0 };
      this.overlayDirty = false;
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
      this.scene = new T.Scene();
      // A viewport-independent gradient, allocated once. No full-size
      // backdrop texture to rebuild when the device changes orientation.
      const paper = document.createElement('canvas');
      paper.width = 2;
      paper.height = 256;
      const ctx = paper.getContext('2d');
      const wash = ctx.createLinearGradient(0, 0, 0, paper.height);
      wash.addColorStop(0, '#f6f0e7');
      wash.addColorStop(.52, '#faece0');
      wash.addColorStop(1, '#efdcd7');
      ctx.fillStyle = wash;
      ctx.fillRect(0, 0, paper.width, paper.height);
      this.scene.background = new T.CanvasTexture(paper);
      this.scene.background.colorSpace = T.SRGBColorSpace;
      this.camera = new T.PerspectiveCamera(FOV, 1, 0.5, 220);
      this.camera.position.copy(CAM_DIR).multiplyScalar(14);

      // The pawn is lit dynamically. Blocks use precomputed face colours.
      this.scene.add(new T.HemisphereLight(0xfff4ee, 0xb79ac9, 2.35));
      const sun = new T.DirectionalLight(0xfff5dc, 2.4);
      sun.position.set(-3, 5, 4);
      this.scene.add(sun);
      this.blobTex = makeBlobTexture();
      this.glowTex = makeGlowTexture();

      // ---- Models --------------------------------------------------------
      this.models = window.JumpModels;
      this.pawn = this.models.createPawn(T);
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

      // ---- 2D overlay (assist, floats, notes, sparkles) ---------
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

    }

    failMessage() {
      return this.failMessage || '';
    }

    resize(W, H, dpr) {
      if (W === this.W && H === this.H && dpr === this.requestedDpr) return;
      this.requestedDpr = dpr;
      this.W = Math.max(1, W);
      this.H = Math.max(1, H);
      this.dpr = Math.min(clamp(dpr || 1, 1, 2), Math.sqrt(3200000 / (this.W * this.H)));
      if (this.failed || !this.renderer) return;
      this.renderer.setPixelRatio(this.dpr);
      this.renderer.setSize(this.W, this.H, false);
      this.camera.aspect = this.W / this.H;
      this.camera.updateProjectionMatrix();

      this.overlay.width = Math.round(this.W * this.dpr);
      this.overlay.height = Math.round(this.H * this.dpr);
      this.octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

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
      const padH = menu ? 1.80 : falling ? 1.36 : 1.22 - 0.19 * farness;
      const distW = (halfW * padW) / (tan * aspect);
      const distH = (halfH * padH) / tan;
      let dist = Math.max(distW, distH) + (menu || falling ? 2.6 : 2.6 - 1.0 * farness);
      dist = clamp(dist, 7.5, 105);

      // Desired vertical centre of the still life (CSS px fraction).
      const centerY = menu ? 0.50 : 0.545;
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
          this.scene.remove(entry.group);
          entry.group.userData.shadow.geometry.dispose();
          entry.group.traverse(o => { if (o.isMesh) o.material.dispose(); });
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
        const haze = { value: 0 };
        g.traverse(o => {
          if (!o.isMesh) return;
          // Keep depth writes opaque. Blend old blocks towards the paper colour
          // after lighting, with one shared uniform per terrace.
          o.material.onBeforeCompile = shader => {
            shader.uniforms.haze = haze;
            shader.fragmentShader = 'uniform float haze;\n' + shader.fragmentShader.replace(
              '#include <colorspace_fragment>',
              '#include <colorspace_fragment>\n gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(.97,.91,.87), haze);'
            );
          };
        });
        this.scene.add(g);
        this.entries.set(p, { group: g, haze, fade: 0, baseY: topY });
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
        const target = age > 0 ? 1 : 0;
        entry.fade += (target - entry.fade) * k;
        entry.haze.value = entry.fade;
        entry.group.visible = entry.fade < .98;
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


    // Project a horizontal world-space circle, including foreshortening and
    // off-axis perspective. The marker shares the actual target plane.
    landingRing(end) {
      const centre = mapGame(end.x, end.y);
      const ring = [];
      for (let i = 0; i < 40; i++) {
        const angle = TAU * i / 40;
        const v = this._tmpV2.set(centre.x + 0.31 * Math.cos(angle), end.footY,
          centre.z + 0.31 * Math.sin(angle)).project(this.camera);
        ring.push({ x: (v.x + 1) * this.W / 2, y: (1 - v.y) * this.H / 2 });
      }
      return ring;
    }

    _drawAssist(ctx, assist) {
      const pts = assist.points.map(p => this.project(p.x, p.y, p.footY));
      const end = pts[pts.length - 1];
      const ring = this.landingRing(assist.end);
      const on = assist.onTarget;
      const color = on ? '#116360' : '#a03953';
      const s = clamp(viewScale(this.W, this.H), 0.86, 1.35);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Round, tapered beads. Leave the pawn and the landing glyph clear.
      for (let i = 3; i < pts.length - 1; i++) {
        const { x, y } = pts[i];
        if (Math.hypot(end.x - x, end.y - y) < 12 * s) continue;
        ctx.globalAlpha = Math.min(1, (i - 2) / 4);
        ctx.beginPath();
        ctx.arc(x, y, (1.25 + i * .055) * s, 0, TAU);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#fff8de';
        ctx.lineWidth = 0.9 * s;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.beginPath();
      for (const p of ring) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      ctx.fillStyle = on ? 'rgba(158,255,219,.33)' : 'rgba(255,171,150,.18)';
      ctx.fill();
      if (!on) ctx.setLineDash([4 * s, 4 * s]);
      const outline = () => {
        ctx.strokeStyle = '#fff9e2';
        ctx.lineWidth = 3.6 * s;
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.75 * s;
        ctx.stroke();
      };
      outline();
      ctx.setLineDash([]);
      ctx.translate(end.x, end.y);
      ctx.beginPath();
      if (on) {
        ctx.moveTo(0, -3.8 * s);
        ctx.lineTo(3 * s, 0);
        ctx.lineTo(0, 3.8 * s);
        ctx.lineTo(-3 * s, 0);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#fff9e2';
        ctx.lineWidth = s;
        ctx.stroke();
      } else {
        for (const k of [-1, 1]) {
          ctx.moveTo(-3 * s, k * 3 * s);
          ctx.lineTo(3 * s, -k * 3 * s);
        }
        outline();
      }
      ctx.restore();
    }

    _drawOverlay(frame) {
      const ctx = this.octx;
      const { W, H } = this;
      if (!ctx) return;
      const active = !!(frame.assist || this.particles.length || this.floats.length);
      if (!active && !this.overlayDirty) return;
      this.overlayDirty = active;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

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
            '#5f3c50',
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

      // Platform entrance and target markers.
      for (const [p, entry] of this.entries) {
        const ap = p.bornAt < 0 ? 1 : easeOutCubic(clamp((frame.clock - p.bornAt) / 0.5, 0, 1));
        const sc = 0.84 + 0.16 * ap;
        if (!entry.group.visible) continue;
        const { marker, shadow } = entry.group.userData;
        shadow.material.opacity = .29 * ap * (1 - entry.fade);
        shadow.position.y = -(entry.baseY + (1 - ap) * .3) / sc;
        if (marker) marker.visible = !frame.assist?.onTarget || p !== frame.platforms[frame.targetIndex];
        entry.group.scale.setScalar(sc);
        entry.group.position.y = entry.baseY + (1 - ap) * 0.3;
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
      const onFloor = pl.fallRest === 'flat';
      const blobA = grounded ? 0.62 * (1 - airNorm) : onFloor ? .32 * Math.max(0, 1 - footY / 1.5) : 0;
      this.pawnBlob.position.set(pm.x + .13, onFloor ? .01 : curTop + .012, pm.z);
      this.pawnBlob.material.opacity = blobA;
      const bs = onFloor ? 2.35 : 1.65 * (1 - airNorm * 0.4);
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
