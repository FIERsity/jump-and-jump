/*!
 * 跳一跳 — JumpAudio
 * ------------------------------------------------------------------
 * Pure WebAudio synthesis. No samples, no network, no dependencies.
 *
 * Sound world: warm paper, lacquered wooden toy, a small music box,
 * soft mallet, a breath of air. Everything is sine / triangle / softly
 * filtered noise with gentle, click-free envelopes. No square waves,
 * no chiptune, no harsh transients.
 *
 * Public API (window.JumpAudio, see docs/build-contract.md §5):
 *   new JumpAudio(options?)   options: { muted?, volume?, context? }
 *   unlock()                  create / resume AudioContext (user gesture only)
 *   setMuted(muted) / get muted
 *   startCharge() / updateCharge(power) / stopCharge()
 *   playJump(power) / playLand({ power, perfect })
 *   playPerfect(combo) / playSpecial('music' | 'sun')
 *   playFail() / playRecord() / playUi('start' | 'click' | 'toggle')
 *
 * Every public method is a silent, exception-free no-op when WebAudio is
 * unavailable, before the first unlock(), or while muted. The module never
 * logs to the console and never creates timers: all timing is scheduled on
 * the AudioContext clock, and nodes disconnect themselves on `ended`.
 *
 * Design + mix notes: docs/audio-notes.md
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Constants — the first place to tweak the mix.
   * ------------------------------------------------------------------ */

  // Persistent master gain (contract: 0.5–0.7). A safety limiter follows it.
  const MASTER_VOLUME = 0.62;

  // Hard cap on concurrently scheduled oscillator / noise sources. Under
  // pathological spam, new voices are simply skipped instead of piling up.
  const MAX_SOURCES = 96;

  // Shared pink-ish noise buffer for air / paper / shimmer textures.
  const NOISE_SECONDS = 1.2;
  const NOISE_RMS = 0.3;

  // Envelope floor for exponential ramps (-80 dB) and extra stop margin.
  const EPS = 0.0001;
  const TAIL = 0.03;
  const DEFAULT_POWER = 0.6;

  // Safety soft-limiter (WaveShaper) placed after the master gain. A
  // WaveShaper maps input [-1, 1] across the curve; inputs beyond ±1 clamp to
  // the curve ends. The curve is exactly linear (y = x) below LIMIT_KNEE
  // (0.8), then bends smoothly toward LIMIT_CEILING (0.98), which puts the
  // hard output ceiling at ≈0.945. Normal layered voices sit well below 0.8
  // and pass through untouched; only pathological stacking is rounded off.
  // Unlike a DynamicsCompressor this adds no auto-makeup gain, so the mix
  // stays exact: output ≈ master(0.62) × voice gain.
  const LIMIT_KNEE = 0.8;
  const LIMIT_CEILING = 0.98;
  const LIMIT_POINTS = 4097;

  // Charge tone: quiet rising tone. Gain stays inside 0.042–0.056 (contract
  // asks for ≤ ~0.04–0.06). Pitch rises 1.32 octaves from G3 (~196 Hz).
  const CHARGE = {
    gainLow: 0.045,
    gainHigh: 0.060,
    freqLow: 196.0,
    octaves: 1.32,
    filterLow: 650,
    filterHigh: 2150,
    body: 0.82,   // sine weight
    color: 0.28,  // slightly detuned triangle weight (warmer fifth/harmonics)
    detune: 7,    // +7 cents on the triangle → slow, warm beating
    attack: 0.12,
    release: 0.06
  };

  // MIDI note numbers used by the melodic voices.
  const N = {
    E3: 52, G3: 55, A3: 57, B3: 59,
    C4: 60, D4: 62, E4: 64, G4: 67, A4: 69,
    C5: 72, D5: 74, E5: 76, G5: 79, A5: 81,
    C6: 84, D6: 86, E6: 88, G6: 91, A6: 93,
    C7: 96, D7: 98, E7: 100
  };

  // Bell partial recipes: [frequency ratio, amplitude ratio, decay ratio].
  const CHIME_PARTS = [[1, 1, 1], [2.004, 0.22, 0.55], [3.02, 0.06, 0.32]];
  const MUSICBOX_PARTS = [[1, 1, 1], [2.008, 0.30, 0.50], [3.03, 0.11, 0.28], [5.43, 0.05, 0.11]];
  const SPARKLE_PARTS = [[1, 1, 1], [2.004, 0.18, 0.40]];

  // Original 8-note music-box motif (C-major pentatonic): E5 G5 A5 C6 | A5 G5 E5 C5.
  // Offsets in seconds from the start of the motif; total audible span ≈ 1.75 s.
  const MUSIC_MOTIF = [
    [0.00, N.E5, 0.122, 0.62],
    [0.15, N.G5, 0.113, 0.58],
    [0.30, N.A5, 0.125, 0.60],
    [0.46, N.C6, 0.116, 0.62],
    [0.64, N.A5, 0.102, 0.55],
    [0.79, N.G5, 0.099, 0.55],
    [0.94, N.E5, 0.099, 0.55],
    [1.10, N.C5, 0.128, 0.64]
  ];
  // Quiet low-octave support under the motif (not part of the 8 melody notes).
  const MUSIC_BASS = [
    [0.00, N.C4, 0.046, 0.72],
    [0.46, N.G4, 0.038, 0.60],
    [1.10, N.C4, 0.052, 0.72]
  ];
  // Sun-block sparkle flourish: rising pentatonic tinsel, second twinkle wave.
  const SUN_SPARKLE = [
    [0.035, N.C6, 0.036, 0.36],
    [0.080, N.D6, 0.034, 0.34],
    [0.125, N.E6, 0.038, 0.38],
    [0.170, N.G6, 0.036, 0.36],
    [0.215, N.A6, 0.038, 0.38],
    [0.260, N.C7, 0.036, 0.42],
    [0.305, N.D7, 0.031, 0.40],
    [0.350, N.E7, 0.034, 0.46],
    [0.420, N.A6, 0.029, 0.42],
    [0.465, N.C7, 0.031, 0.46],
    [0.510, N.E7, 0.029, 0.50],
    [0.580, N.D7, 0.022, 0.50],
    [0.650, N.E7, 0.019, 0.55]
  ];

  /* ------------------------------------------------------------------ *
   * Small utilities
   * ------------------------------------------------------------------ */

  function mtof(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function clamp(value, lo, hi) {
    return value < lo ? lo : value > hi ? hi : value;
  }

  function clamp01(value) {
    return value < 0 ? 0 : value > 1 ? 1 : value;
  }

  function finite(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  function powerOf(value, fallback) {
    return clamp01(finite(value, fallback === undefined ? DEFAULT_POWER : fallback));
  }

  // Small deterministic PRNG (mulberry32) — keeps the noise bed and offsets
  // identical across runs, so offline level checks are reproducible.
  function makeRng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeSoftClipCurve() {
    const curve = new Float32Array(LIMIT_POINTS);
    const head = LIMIT_CEILING - LIMIT_KNEE;
    for (let i = 0; i < LIMIT_POINTS; i++) {
      const x = -1 + (i / (LIMIT_POINTS - 1)) * 2;
      const ax = Math.abs(x);
      if (ax <= LIMIT_KNEE) curve[i] = x;
      else curve[i] = (x < 0 ? -1 : 1) * (LIMIT_KNEE + head * Math.tanh((ax - LIMIT_KNEE) / head));
    }
    return curve;
  }

  /* ------------------------------------------------------------------ *
   * JumpAudio
   * ------------------------------------------------------------------ */

  class JumpAudio {
    /**
     * No side effects: no AudioContext, no nodes, no listeners. Mute state and
     * level are remembered and applied whenever the context is built.
     *
     * @param {object} [options]
     * @param {boolean} [options.muted=false]
     * @param {number}  [options.volume=0.62]  master gain (0..1), default 0.62
     * @param {BaseAudioContext} [options.context] optional injected context
     *        (e.g. an OfflineAudioContext for level tests / embeds). When
     *        omitted, the native AudioContext is created lazily in unlock().
     */
    constructor(options = {}) {
      const opts = options && typeof options === 'object' ? options : {};
      this._volume = clamp(finite(opts.volume, MASTER_VOLUME), 0, 1);
      this._muted = !!opts.muted;
      this._injected = opts.context && typeof opts.context.createGain === 'function' ? opts.context : null;

      this._ctx = null;
      this._master = null;
      this._limiter = null;
      this._noise = null;
      this._rng = makeRng(0x9e3779b9);
      this._isOffline = false;
      this._unlocked = false;
      this._unavailable = false;

      this._charge = null;
      this._charging = false;
      this._melody = null;
      this._activeSources = 0;
    }

    /* ---------------------------- lifecycle --------------------------- */

    /**
     * Create (first call) or resume the AudioContext. Must be called from a
     * user gesture; safe to call any number of times, from any state.
     */
    unlock() {
      try {
        if (this._unavailable) return;
        if (this._ctx && this._ctx.state === 'closed') this._detach();

        if (!this._ctx) {
          let ctx = null;

          if (this._injected) {
            const injected = this._injected;
            this._injected = null;
            if (injected && injected.state !== 'closed') ctx = injected;
          }

          if (!ctx) {
            const AC = typeof global !== 'undefined' ? (global.AudioContext || global.webkitAudioContext) : null;
            if (typeof AC !== 'function') {
              this._unavailable = true;
              return;
            }
            try {
              ctx = new AC({ latencyHint: 'interactive' });
            } catch (e) {
              try { ctx = new AC(); } catch (e2) { ctx = null; }
            }
          }

          if (!ctx) {
            this._unavailable = true;
            return;
          }
          this._buildGraph(ctx);
        }

        this._unlocked = true;
        this._resume();
      } catch (e) {
        // Never throw from audio; stay silent.
        this._unavailable = true;
      }
    }

    setMuted(muted) {
      try {
        const next = !!muted;
        if (next === this._muted) return;
        this._muted = next;
        if (next) {
          // Silence the charge voice cleanly before the master fades to zero.
          if (this._charging || this._charge) this._stopChargeInternal(0.04);
        } else {
          this._resume();
        }
        this._applyMaster(next ? 0 : this._volume, 0.035);
      } catch (e) {}
    }

    get muted() {
      return this._muted;
    }

    /* ----------------------------- charge ----------------------------- */

    startCharge() {
      try {
        if (!this._ready()) return;
        if (this._charging || this._charge) this._stopChargeInternal(0.025);

        const ctx = this._ctx;
        const t0 = ctx.currentTime + 0.003;

        const oscBody = ctx.createOscillator();
        oscBody.type = 'sine';
        oscBody.frequency.setValueAtTime(CHARGE.freqLow, t0);

        const oscColor = ctx.createOscillator();
        oscColor.type = 'triangle';
        oscColor.frequency.setValueAtTime(CHARGE.freqLow, t0);
        oscColor.detune.setValueAtTime(CHARGE.detune, t0);

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(CHARGE.filterLow, t0);
        filter.Q.setValueAtTime(0.5, t0);

        const bodyGain = ctx.createGain();
        bodyGain.gain.value = CHARGE.body;
        const colorGain = ctx.createGain();
        colorGain.gain.value = CHARGE.color;

        // Start from an explicit 0 so an early cancelAndHoldAtTime() can never
        // expose the default gain of 1.0 (see _tone/_noiseHit for the same care).
        const gain = ctx.createGain();
        gain.gain.value = 0;
        gain.gain.setValueAtTime(0, t0);
        gain.gain.linearRampToValueAtTime(CHARGE.gainLow, t0 + CHARGE.attack);

        oscBody.connect(bodyGain);
        bodyGain.connect(filter);
        oscColor.connect(colorGain);
        colorGain.connect(filter);
        filter.connect(gain);
        gain.connect(this._master);

        oscBody.start(t0);
        oscColor.start(t0);

        this._charge = {
          t0: t0,
          oscBody: oscBody,
          oscColor: oscColor,
          filter: filter,
          bodyGain: bodyGain,
          colorGain: colorGain,
          gain: gain
        };
        this._charging = true;
      } catch (e) {
        this._charging = false;
        this._charge = null;
      }
    }

    /**
     * Adjust the charge tone. power is clamped to 0..1; pitch rises smoothly
     * (exponential, ~1.32 octaves) and brightness/level open up a little.
     */
    updateCharge(power) {
      try {
        const p = powerOf(power, 0);
        if (!this._charging || !this._charge || !this._ctx) return;
        const ch = this._charge;
        const now = this._ctx.currentTime;
        // Schedule a hair after startCharge's initial values so an update in
        // the very same tick (or offline at t=0) still takes effect.
        const at = Math.max(now, ch.t0) + 0.004;
        const freq = CHARGE.freqLow * Math.pow(2, CHARGE.octaves * p);
        const toneGain = CHARGE.gainLow + (CHARGE.gainHigh - CHARGE.gainLow) * p;

        ch.oscBody.frequency.setTargetAtTime(freq, at, 0.025);
        ch.oscColor.frequency.setTargetAtTime(freq, at, 0.025);
        ch.filter.frequency.setTargetAtTime(CHARGE.filterLow + (CHARGE.filterHigh - CHARGE.filterLow) * p, at, 0.04);
        ch.gain.gain.setTargetAtTime(toneGain, at, 0.05);
      } catch (e) {}
    }

    /** Fast (~60 ms) fade-out of the charge tone; safe if not charging. */
    stopCharge() {
      try {
        if (!this._charging && !this._charge) return;
        this._stopChargeInternal(CHARGE.release);
      } catch (e) {}
    }

    _stopChargeInternal(fade) {
      const ch = this._charge;
      this._charge = null;
      this._charging = false;
      if (!ch || !this._ctx) return;

      const ctx = this._ctx;
      const now = ctx.currentTime;
      const end = now + Math.max(0.02, finite(fade, CHARGE.release));
      const stopAt = end + 0.03;

      const cleanup = () => {
        try { ch.oscBody.onended = null; } catch (e) {}
        try { ch.oscColor.onended = null; } catch (e) {}
        [ch.oscBody, ch.oscColor, ch.filter, ch.bodyGain, ch.colorGain, ch.gain].forEach((node) => {
          try { node.disconnect(); } catch (e) {}
        });
      };

      try {
        const param = ch.gain.gain;
        if (typeof param.cancelAndHoldAtTime === 'function') {
          param.cancelAndHoldAtTime(now);
        } else {
          param.cancelScheduledValues(now);
          param.setValueAtTime(Math.max(param.value, 0.0001), now);
        }
        param.linearRampToValueAtTime(0.0001, end);
        param.linearRampToValueAtTime(0, end + 0.012);
      } catch (e) {}

      try { ch.oscBody.onended = cleanup; } catch (e) {}
      try { ch.oscBody.stop(stopAt); } catch (e) {}
      try { ch.oscColor.stop(stopAt); } catch (e) {}
    }

    /* --------------------------- one-shots ---------------------------- */

    /** Airy takeoff: soft noise whoosh + a warm downward "pop". */
    playJump(power) {
      try {
        if (!this._ready()) return;
        const p = powerOf(power, 0.6);
        const t0 = this._ctx.currentTime + 0.004;

        // Paper-air whoosh: band-passed noise sweeping upward.
        this._noiseHit({
          t0: t0,
          attack: 0.014,
          decay: 0.17 + p * 0.07,
          gain: 0.34 + p * 0.14,
          filterType: 'bandpass',
          freq: 760 + p * 480,
          freqEnd: 1900 + p * 1400,
          q: 0.9,
          sweep: 0.14 + p * 0.05
        });

        // Warm pop: soft sine dropping from ~330–500 Hz into ~150–190 Hz.
        this._tone({
          type: 'sine',
          freq: 320 + p * 160,
          freqEnd: 150 + p * 40,
          glideTime: 0.11,
          t0: t0,
          attack: 0.005,
          decay: 0.13 + p * 0.03,
          gain: 0.080 + p * 0.036,
          filter: { type: 'lowpass', freq: 1500, Q: 0.5 }
        });

        // Tiny paper flick at the very top.
        this._noiseHit({
          t0: t0 + 0.002,
          attack: 0.004,
          decay: 0.045,
          gain: 0.078,
          filterType: 'highpass',
          freq: 2400,
          q: 0.7
        });
      } catch (e) {}
    }

    /**
     * Soft tactile landing: low wooden thud + paper contact + a little "tock".
     * `perfect` adds a barely-there gold ting (playPerfect does the melody).
     */
    playLand(options) {
      try {
        if (!this._ready()) return;
        const opts = options && typeof options === 'object' ? options : {};
        const p = powerOf(opts.power, 0.6);
        const perfect = !!opts.perfect;
        const t0 = this._ctx.currentTime + 0.003;
        const strength = 0.78 + 0.32 * p;

        // Low thud: sine dropping 168–186 Hz → 76–84 Hz, low-passed.
        this._tone({
          type: 'sine',
          freq: 186 - p * 18,
          freqEnd: 76 + p * 8,
          glideTime: 0.09,
          t0: t0,
          attack: 0.004,
          decay: 0.20 + p * 0.05,
          gain: 0.24 * strength,
          filter: { type: 'lowpass', freq: 430, Q: 0.4 }
        });

        // Paper / wood contact: quiet low-passed noise tap.
        this._noiseHit({
          t0: t0,
          attack: 0.003,
          decay: 0.055,
          gain: 0.115 * strength,
          filterType: 'lowpass',
          freq: 560 + p * 180,
          q: 0.7,
          sweep: 0.04
        });

        // Mid "tock" for tactile body on small speakers.
        this._tone({
          type: 'sine',
          freq: 230 + p * 30,
          freqEnd: 168,
          glideTime: 0.05,
          t0: t0,
          attack: 0.003,
          decay: 0.075,
          gain: 0.062,
          filter: { type: 'lowpass', freq: 1000, Q: 0.5 }
        });

        if (perfect) {
          // Small gold ting on top of a perfect landing.
          this._tone({ type: 'sine', freq: mtof(N.E6), t0: t0 + 0.012, attack: 0.004, decay: 0.24, gain: 0.026 });
          this._tone({ type: 'sine', freq: mtof(N.G6), t0: t0 + 0.012, attack: 0.004, decay: 0.18, gain: 0.014 });
        }
      } catch (e) {}
    }

    /**
     * Warm chime arpeggio for a perfect landing. More combo → more notes and
     * a slightly higher register (3 → 4 → 5 notes, capped at 5).
     */
    playPerfect(combo) {
      try {
        if (!this._ready()) return;
        const c = Math.max(1, Math.floor(finite(Number(combo), 1)));
        const t0 = this._ctx.currentTime + 0.006;
        const list = this._beginMelody();

        let seq;
        if (c <= 1) seq = [N.C5, N.E5, N.G5];                    // 3 notes
        else if (c === 2) seq = [N.C5, N.E5, N.G5, N.C6];        // 4 notes
        else if (c === 3) seq = [N.C5, N.E5, N.G5, N.A5, N.C6];  // 5 notes
        else seq = [N.E5, N.G5, N.A5, N.C6, N.E6];               // 5 notes, lifted

        const step = 0.082;
        const last = seq.length - 1;
        for (let i = 0; i < seq.length; i++) {
          const gain = i === last ? 0.108 : 0.098;
          const decay = i === last ? 0.85 : 0.68;
          this._bell(list, t0 + i * step, mtof(seq[i]), gain, decay, {
            attack: 0.006,
            parts: CHIME_PARTS
          });
        }

        // Warm low root an octave below the first note.
        this._addTone(list, {
          type: 'sine',
          freq: mtof(seq[0] - 12),
          t0: t0,
          attack: 0.014,
          decay: 0.50,
          gain: 0.038,
          filter: { type: 'lowpass', freq: 620, Q: 0.4 }
        });
      } catch (e) {}
    }

    /**
     * Special-block reward.
     *  'music' — original 8-note music-box motif (pentatonic, E5·G5·A5·C6·A5·G5·E5·C5, ≈1.75 s).
     *  'sun'   — bright, airy sparkle flourish over a warm G–C–E chime.
     */
    playSpecial(kind) {
      try {
        if (!this._ready()) return;
        if (kind !== 'music' && kind !== 'sun') return;
        const t0 = this._ctx.currentTime + 0.008;
        const list = this._beginMelody();
        if (kind === 'music') this._musicMotif(list, t0);
        else this._sunShimmer(list, t0);
      } catch (e) {}
    }

    /** Gentle descending "oops": soft drooping mallet notes + a breath of air. */
    playFail() {
      try {
        if (!this._ready()) return;
        const t0 = this._ctx.currentTime + 0.005;

        // First droop: E4 → D4-ish, soft and rounded.
        this._tone({
          type: 'sine',
          freq: 329.63,
          freqEnd: 293.66,
          glideTime: 0.26,
          t0: t0,
          attack: 0.02,
          decay: 0.28,
          gain: 0.102,
          filter: { type: 'lowpass', freq: 1300, Q: 0.5 }
        });
        this._tone({
          type: 'triangle',
          freq: 164.81,
          freqEnd: 146.83,
          glideTime: 0.26,
          t0: t0,
          attack: 0.028,
          decay: 0.24,
          gain: 0.037,
          filter: { type: 'lowpass', freq: 560, Q: 0.5 }
        });

        // Second droop: C4 sliding down toward G#3/A3 — the "aww".
        this._tone({
          type: 'sine',
          freq: 261.63,
          freqEnd: 207.65,
          glideTime: 0.34,
          t0: t0 + 0.17,
          attack: 0.022,
          decay: 0.46,
          gain: 0.102,
          filter: { type: 'lowpass', freq: 1100, Q: 0.5 }
        });
        this._tone({
          type: 'triangle',
          freq: 130.81,
          freqEnd: 103.83,
          glideTime: 0.34,
          t0: t0 + 0.17,
          attack: 0.03,
          decay: 0.40,
          gain: 0.037,
          filter: { type: 'lowpass', freq: 500, Q: 0.5 }
        });

        // Soft exhale.
        this._noiseHit({
          t0: t0 + 0.04,
          attack: 0.09,
          decay: 0.42,
          gain: 0.125,
          filterType: 'bandpass',
          freq: 620,
          freqEnd: 260,
          q: 0.8,
          sweep: 0.4
        });
      } catch (e) {}
    }

    /** Small 3-note ascending flourish (G5–C6–E6) for a new personal best. */
    playRecord() {
      try {
        if (!this._ready()) return;
        const t0 = this._ctx.currentTime + 0.008;
        const list = this._beginMelody();
        const seq = [
          [0.00, N.G5, 0.098, 0.72],
          [0.12, N.C6, 0.105, 0.78],
          [0.25, N.E6, 0.115, 0.95]
        ];
        for (let i = 0; i < seq.length; i++) {
          this._bell(list, t0 + seq[i][0], mtof(seq[i][1]), seq[i][2], seq[i][3], {
            attack: 0.006,
            parts: CHIME_PARTS
          });
        }
        // Warm low G4 + a whisper of shimmer on the last note.
        this._addTone(list, {
          type: 'sine',
          freq: mtof(N.G4),
          t0: t0,
          attack: 0.014,
          decay: 0.70,
          gain: 0.043,
          filter: { type: 'lowpass', freq: 600, Q: 0.4 }
        });
        this._addNoise(list, {
          t0: t0 + 0.27,
          attack: 0.03,
          decay: 0.40,
          gain: 0.125,
          filterType: 'bandpass',
          freq: 4200,
          freqEnd: 6500,
          q: 0.7,
          sweep: 0.35
        });
      } catch (e) {}
    }

    /** Quiet tactile ticks for buttons: 'start' | 'click' | 'toggle'. */
    playUi(kind) {
      try {
        if (!this._ready()) return;
        const k = kind === 'start' ? 'start' : kind === 'toggle' ? 'toggle' : 'click';
        const t0 = this._ctx.currentTime + 0.003;

        if (k === 'start') {
          // Soft wooden tap + a small warm fifth to open the game.
          this._tone({
            type: 'sine',
            freq: 494,
            freqEnd: 392,
            glideTime: 0.06,
            t0: t0,
            attack: 0.004,
            decay: 0.13,
            gain: 0.052,
            filter: { type: 'lowpass', freq: 1900, Q: 0.5 }
          });
          this._tone({
            type: 'sine',
            freq: mtof(N.E5),
            t0: t0 + 0.015,
            attack: 0.006,
            decay: 0.18,
            gain: 0.024
          });
          this._noiseHit({
            t0: t0,
            attack: 0.002,
            decay: 0.022,
            gain: 0.045,
            filterType: 'bandpass',
            freq: 2400,
            q: 0.8
          });
        } else if (k === 'toggle') {
          // Two tiny rising ticks — on/off.
          this._tone({
            type: 'sine',
            freq: mtof(N.A5),
            t0: t0,
            attack: 0.003,
            decay: 0.05,
            gain: 0.036,
            filter: { type: 'lowpass', freq: 3200, Q: 0.5 }
          });
          this._tone({
            type: 'sine',
            freq: mtof(N.D6),
            t0: t0 + 0.065,
            attack: 0.003,
            decay: 0.06,
            gain: 0.034,
            filter: { type: 'lowpass', freq: 3600, Q: 0.5 }
          });
          this._noiseHit({
            t0: t0,
            attack: 0.002,
            decay: 0.014,
            gain: 0.022,
            filterType: 'bandpass',
            freq: 3200,
            q: 0.8
          });
        } else {
          // Single soft tick.
          this._tone({
            type: 'sine',
            freq: 720,
            freqEnd: 620,
            glideTime: 0.035,
            t0: t0,
            attack: 0.003,
            decay: 0.045,
            gain: 0.042,
            filter: { type: 'lowpass', freq: 2400, Q: 0.5 }
          });
          this._noiseHit({
            t0: t0,
            attack: 0.002,
            decay: 0.014,
            gain: 0.022,
            filterType: 'bandpass',
            freq: 2800,
            q: 0.8
          });
        }
      } catch (e) {}
    }

    /* ----------------------- melodic building blocks ------------------- */

    _musicMotif(list, t0) {
      for (let i = 0; i < MUSIC_MOTIF.length; i++) {
        const n = MUSIC_MOTIF[i];
        this._bell(list, t0 + n[0], mtof(n[1]), n[2], n[3], {
          attack: 0.004,
          parts: MUSICBOX_PARTS
        });
      }
      for (let i = 0; i < MUSIC_BASS.length; i++) {
        const b = MUSIC_BASS[i];
        this._addTone(list, {
          type: 'sine',
          freq: mtof(b[1]),
          t0: t0 + b[0],
          attack: 0.01,
          decay: b[3],
          gain: b[2],
          filter: { type: 'lowpass', freq: 560, Q: 0.4 }
        });
      }
    }

    _sunShimmer(list, t0) {
      // Warm G5–C6–E6 chime bed.
      const cluster = [
        [N.G5, 0.055, 0.90],
        [N.C6, 0.058, 0.95],
        [N.E6, 0.050, 0.85]
      ];
      for (let i = 0; i < cluster.length; i++) {
        this._bell(list, t0, mtof(cluster[i][0]), cluster[i][1], cluster[i][2], {
          attack: 0.008,
          parts: CHIME_PARTS
        });
      }
      this._addTone(list, {
        type: 'sine',
        freq: mtof(N.C5),
        t0: t0,
        attack: 0.014,
        decay: 0.65,
        gain: 0.036,
        filter: { type: 'lowpass', freq: 620, Q: 0.4 }
      });

      // Rising sparkle tinsel.
      for (let i = 0; i < SUN_SPARKLE.length; i++) {
        const s = SUN_SPARKLE[i];
        this._bell(list, t0 + s[0], mtof(s[1]), s[2], s[3], {
          attack: 0.003,
          parts: SPARKLE_PARTS
        });
      }

      // Airy shimmer layers.
      this._addNoise(list, {
        t0: t0 + 0.02,
        attack: 0.11,
        decay: 0.85,
        gain: 0.17,
        filterType: 'bandpass',
        freq: 5200,
        freqEnd: 7600,
        q: 0.7,
        sweep: 0.8
      });
      this._addNoise(list, {
        t0: t0 + 0.34,
        attack: 0.08,
        decay: 0.55,
        gain: 0.10,
        filterType: 'bandpass',
        freq: 6800,
        q: 0.8
      });
    }

    /* ------------------------- node-level helpers ---------------------- */

    /** True when a sound may be scheduled; nudges a suspended context along. */
    _ready() {
      const ctx = this._ctx;
      if (!ctx || !this._unlocked || this._muted) return false;
      if (ctx.state === 'closed') return false;
      if (!this._isOffline && ctx.state !== 'running') this._resume();
      return true;
    }

    _resume() {
      const ctx = this._ctx;
      if (!ctx || this._isOffline) return;
      if (ctx.state === 'running' || ctx.state === 'closed') return;
      try {
        const p = ctx.resume();
        if (p && typeof p.then === 'function') p.then(undefined, function () {});
      } catch (e) {}
    }

    _applyMaster(target, ramp) {
      const ctx = this._ctx;
      if (!ctx || !this._master) return;
      const now = ctx.currentTime;
      const value = clamp(finite(target, 0), 0, 1);
      try {
        const param = this._master.gain;
        if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now);
        else {
          param.cancelScheduledValues(now);
          param.setValueAtTime(param.value, now);
        }
        param.linearRampToValueAtTime(value, now + Math.max(0.005, finite(ramp, 0.035)));
      } catch (e) {}
    }

    _buildGraph(ctx) {
      this._isOffline = typeof ctx.startRendering === 'function';
      this._ctx = ctx;
      this._rng = makeRng(0x9e3779b9);
      this._activeSources = 0;
      this._charging = false;
      this._charge = null;
      this._melody = null;

      const master = ctx.createGain();
      master.gain.value = this._muted ? 0 : this._volume;

      // Safety soft-limiter after the master gain: exactly linear below
      // LIMIT_KNEE (0.8), soft ceiling ≈0.945. Adds no makeup gain, so normal
      // output is exactly master × voice gain.
      let limiter = null;
      if (typeof ctx.createWaveShaper === 'function') {
        try {
          limiter = ctx.createWaveShaper();
          limiter.curve = makeSoftClipCurve();
          limiter.oversample = 'none';
          master.connect(limiter);
          limiter.connect(ctx.destination);
        } catch (e) {
          limiter = null;
        }
      }
      if (!limiter) master.connect(ctx.destination);

      this._master = master;
      this._limiter = limiter;

      // Shared pink-ish noise bed, normalized to NOISE_RMS so the gains in the
      // recipes translate directly into predictable levels.
      try {
        const rate = Math.max(8000, finite(ctx.sampleRate, 44100));
        const len = Math.max(256, Math.floor(rate * NOISE_SECONDS));
        const buffer = ctx.createBuffer(1, len, rate);
        const data = buffer.getChannelData(0);
        const nrng = makeRng(0x51ed270b);
        let b0 = 0, b1 = 0, b2 = 0, sumSq = 0;
        for (let i = 0; i < len; i++) {
          const w = nrng() * 2 - 1;
          b0 = 0.99765 * b0 + w * 0.0990460;
          b1 = 0.96300 * b1 + w * 0.2965164;
          b2 = 0.57000 * b2 + w * 1.0526913;
          const v = (b0 + b1 + b2 + w * 0.1848) * 0.25;
          data[i] = v;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / len) || 1;
        const scale = NOISE_RMS / rms;
        for (let i = 0; i < len; i++) data[i] *= scale;
        this._noise = buffer;
      } catch (e) {
        this._noise = null;
      }
    }

    _detach() {
      try { if (this._master) this._master.disconnect(); } catch (e) {}
      try { if (this._limiter) this._limiter.disconnect(); } catch (e) {}
      this._ctx = null;
      this._master = null;
      this._limiter = null;
      this._noise = null;
      this._isOffline = false;
      this._charge = null;
      this._charging = false;
      this._melody = null;
      this._activeSources = 0;
    }

    /** Reserve source budget; protects against unbounded node growth. */
    _reserve(count) {
      if (this._activeSources + count > MAX_SOURCES) return false;
      this._activeSources += count;
      return true;
    }

    /** Disconnect a source's little node chain and release its budget slot. */
    _attachCleanup(source, nodes) {
      let done = false;
      source.onended = () => {
        if (done) return;
        done = true;
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if (node) {
            try { node.disconnect(); } catch (e) {}
          }
        }
        try { source.disconnect(); } catch (e) {}
        this._activeSources = Math.max(0, this._activeSources - 1);
      };
    }

    /**
     * One enveloped oscillator voice (sine/triangle only — no square/saw).
     * Optional exponential pitch glide and optional biquad filter.
     * Envelope: 0 → linear attack → exponential decay to -80 dB → stop.
     */
    _tone(options) {
      const ctx = this._ctx;
      if (!ctx || !options) return null;

      const t0 = finite(options.t0, ctx.currentTime);
      const attack = Math.max(0.002, finite(options.attack, 0.006));
      const decay = Math.max(0.01, finite(options.decay, 0.3));
      const gain = Math.max(0, finite(options.gain, 0.05));
      const freq = clamp(finite(options.freq, 440), 20, 12000);
      const end = t0 + attack + decay;

      if (!this._reserve(1)) return null;

      try {
        const osc = ctx.createOscillator();
        osc.type = options.type === 'triangle' ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(freq, t0);
        if (options.freqEnd != null) {
          const target = clamp(finite(options.freqEnd, freq), 20, 12000);
          const glide = Math.max(0.005, finite(options.glideTime, attack + decay));
          osc.frequency.exponentialRampToValueAtTime(target, t0 + glide);
        }
        if (options.detune) osc.detune.setValueAtTime(finite(options.detune, 0), t0);

        let input = osc;
        let filter = null;
        if (options.filter) {
          filter = ctx.createBiquadFilter();
          filter.type = options.filter.type || 'lowpass';
          const f0 = clamp(finite(options.filter.freq, 2000), 40, 16000);
          filter.frequency.setValueAtTime(f0, t0);
          if (options.filter.freqEnd != null) {
            const f1 = clamp(finite(options.filter.freqEnd, f0), 40, 16000);
            filter.frequency.exponentialRampToValueAtTime(f1, t0 + Math.max(0.005, finite(options.filter.time, decay)));
          }
          filter.Q.setValueAtTime(clamp(finite(options.filter.Q, 0.7), 0.1, 20), t0);
          osc.connect(filter);
          input = filter;
        }

        // Explicit 0 first: a cancelAndHoldAtTime() scheduled before t0 then
        // safely holds silence instead of the AudioParam default of 1.0.
        const env = ctx.createGain();
        env.gain.value = 0;
        env.gain.setValueAtTime(0, t0);
        env.gain.linearRampToValueAtTime(gain, t0 + attack);
        env.gain.exponentialRampToValueAtTime(EPS, end);

        input.connect(env);
        env.connect(this._master);

        osc.start(t0);
        osc.stop(end + TAIL);
        this._attachCleanup(osc, [osc, filter, env]);

        return { src: osc, gain: env, filter: filter, end: end };
      } catch (e) {
        this._activeSources = Math.max(0, this._activeSources - 1);
        return null;
      }
    }

    /**
     * One shot of filtered noise from the shared pink-ish bed.
     * Optional exponential filter sweep. Same click-free envelope as _tone.
     */
    _noiseHit(options) {
      const ctx = this._ctx;
      if (!ctx || !this._noise || !options) return null;

      const t0 = finite(options.t0, ctx.currentTime);
      const attack = Math.max(0.002, finite(options.attack, 0.01));
      const decay = Math.max(0.01, finite(options.decay, 0.15));
      const gain = Math.max(0, finite(options.gain, 0.1));
      const end = t0 + attack + decay;

      if (!this._reserve(1)) return null;

      try {
        const src = ctx.createBufferSource();
        src.buffer = this._noise;
        src.loop = true;
        src.playbackRate.value = clamp(finite(options.rate, 1), 0.25, 4);

        const filter = ctx.createBiquadFilter();
        filter.type = options.filterType || 'bandpass';
        const f0 = clamp(finite(options.freq, 1200), 30, 16000);
        filter.frequency.setValueAtTime(f0, t0);
        if (options.freqEnd != null) {
          const f1 = clamp(finite(options.freqEnd, f0), 30, 16000);
          filter.frequency.exponentialRampToValueAtTime(f1, t0 + Math.max(0.005, finite(options.sweep, decay * 0.7)));
        }
        filter.Q.setValueAtTime(clamp(finite(options.q, 0.9), 0.1, 20), t0);

        const env = ctx.createGain();
        env.gain.value = 0;
        env.gain.setValueAtTime(0, t0);
        env.gain.linearRampToValueAtTime(gain, t0 + attack);
        env.gain.exponentialRampToValueAtTime(EPS, end);

        src.connect(filter);
        filter.connect(env);
        env.connect(this._master);

        const maxOffset = Math.max(0, this._noise.duration - 0.05);
        const offset = clamp(this._rng() * maxOffset, 0, maxOffset);
        src.start(t0, offset);
        src.stop(end + TAIL);
        this._attachCleanup(src, [src, filter, env]);

        return { src: src, gain: env, filter: filter, end: end };
      } catch (e) {
        this._activeSources = Math.max(0, this._activeSources - 1);
        return null;
      }
    }

    _addTone(list, options) {
      const handle = this._tone(options);
      if (handle && list) list.push(handle);
      return handle;
    }

    _addNoise(list, options) {
      const handle = this._noiseHit(options);
      if (handle && list) list.push(handle);
      return handle;
    }

    /** A soft bell made of a sine fundamental plus quiet upper partials. */
    _bell(list, t0, freq, gain, decay, opts = {}) {
      const parts = opts.parts || CHIME_PARTS;
      const attack = finite(opts.attack, 0.006);
      for (let i = 0; i < parts.length; i++) {
        const ratio = parts[i][0];
        const amp = parts[i][1];
        const dscale = parts[i][2];
        const partialGain = i === 0 ? gain : gain * amp;
        this._addTone(list, {
          type: 'sine',
          freq: freq * ratio,
          t0: t0,
          attack: i === 0 ? attack : Math.max(0.002, attack * 0.7),
          decay: decay * dscale,
          gain: partialGain
        });
      }
    }

    /* --------------------------- melody groups ------------------------- */

    /**
     * Only one melodic voice rings at a time: a new perfect chime, special
     * motif or record flourish fades the previous one out over ~50 ms, so
     * repeated calls cross-fade cleanly instead of stacking into mud.
     */
    _beginMelody() {
      this._fadeMelody(0.05);
      const list = [];
      this._melody = list;
      return list;
    }

    _fadeMelody(fade) {
      const list = this._melody;
      this._melody = null;
      if (!list || !list.length || !this._ctx) return;
      const now = this._ctx.currentTime;
      const end = now + Math.max(0.02, finite(fade, 0.05));
      for (let i = 0; i < list.length; i++) {
        const h = list[i];
        if (!h) continue;
        try {
          const param = h.gain.gain;
          if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now);
          else {
            param.cancelScheduledValues(now);
            param.setValueAtTime(Math.max(param.value, 0.0001), now);
          }
          param.linearRampToValueAtTime(0, end);
          h.src.stop(end + 0.03);
        } catch (e) {}
      }
    }
  }

  global.JumpAudio = JumpAudio;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
