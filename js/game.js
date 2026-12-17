/*!
 * 跳一跳 — v2
 * Minimal game logic: charge → jump → land. The world is rendered by
 * js/scene3d.js (WebGL still life) from the sculpted assets in js/models.js.
 *
 * Test hooks:
 *   window.render_game_to_text() -> JSON string (CSS px, origin top-left)
 *   window.advanceTime(ms)       -> deterministic 60 Hz stepping + render
 */
(() => {
  'use strict';

  /* ============================================================
   *  Helpers
   * ============================================================ */

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const r1 = (v) => Math.round(v * 10) / 10;
  const r2 = (v) => Math.round(v * 100) / 100;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const $ = (id) => document.getElementById(id);

  const reduceMotion = (() => {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  })();

  /* ============================================================
   *  Constants
   * ============================================================ */

  // Game world: the next block lies at ±(0.8, -0.6) * distance.
  const MAX_HOLD_MS = 1050;
  const JUMP_MIN = 38;
  const JUMP_RANGE = 250;
  const SHORT_TAP_MS = 110;
  const AUTO_DISTANCE = 180; // between the medium and far bands
  const AUTO_HOLD_MS = 340;
  const SHORT_HOP_ARC = 32;
  // Landing geometry: the piece keeps its true landing point. A block gives
  // five zones along the jump line — short miss / near-on / centre / far-on /
  // long miss — with the centre marked by a tight 完美 radius.
  // Generous on-block tolerance: touching the rim still counts, only a centre
  // genuinely beyond the top face falls. Tighter than before (0.90 / 0.88) so
  // near-edge landings stay on, while "way past the edge" still misses.
  const LAND_TOL_BOX = 1.0;
  const LAND_TOL_CYL = 0.98;
  const PERFECT_RADIUS_FACTOR = 0.22;
  const COMBO_CAP = 16;
  // Difficulty rises with each successfully jumped block and caps at 24.
  const DIFFICULTY_RAMP_JUMPS = 24;
  // Centre-to-centre distance bands (game px). Disjoint bands make a single
  // memorised hold time fail across jumps: near ≈ 0.23–0.31 s, mid ≈ 0.41–0.54 s,
  // far ≈ 0.65–0.83 s of charge (before the off-centre start offset).
  const BAND_RANGES = {
    near: [90, 112],
    mid: [136, 166],
    far: [192, 235],
  };
  const MAX_CENTER_DISTANCE = 240;
  const MIN_GAP = 12;

  // Pedestal heights (3D world units; blocks stand on the floor at y = 0).
  // Block tops vary visibly: low / standard / tall, with anti-repeat so runs
  // do not get stuck on one height. Tall blocks are real pedestals the pawn
  // has to jump up onto; low ones are short slabs.
  const HEIGHT_RANGES = {
    low: [0.82, 0.98],
    standard: [1.06, 1.24],
    tall: [1.44, 1.82],
  };
  const SPECIAL_HEIGHTS = {
    music: [1.20, 1.42],
    sun: [1.44, 1.68],
  };
  const INITIAL_CURRENT_TOP = 1.08;
  const INITIAL_TARGET_TOP = 1.48;

  const JUMP_BASE_TIME = 0.42;
  const JUMP_TIME_RANGE = 0.1;
  // Fall is a real topple, not a straight drop: overjumps tip forward in the
  // overshoot direction; short misses slip sideways away from the target into
  // open paper. The pawn settles lying on the floor, never through it.
  const FALL_TIME = 0.82;
  const FALL_LIFT_R = 0.58;       // resting centre-line height when lying (3D units)
  const FALL_IMPACT_AT = 0.8;     // fraction of FALL_TIME when dust/first contact fire
  const OVER_INPUT_DELAY = 0.3;

  // Fall geometry (3D world units). The pawn is a lathe body ~1.85 units tall
  // with a 0.52 base radius; collision uses a stack of tilted discs sampled
  // along the body so short backward falls can lean on the previous block
  // without ever cutting into it.
  const KM = (window.JumpSceneConstants && window.JumpSceneConstants.KM) || 0.033;
  const FALL_PAWN_LEN = (((window.JumpModels && window.JumpModels.PAWN_HEIGHT) || 1.62) * 1.14);
  const FALL_PAWN_R = 0.52;
  const FALL_PROFILE = [
    [0.00, 0.50], [0.15, 0.52], [0.30, 0.44], [0.45, 0.36], [0.60, 0.29],
    [0.75, 0.24], [0.90, 0.22], [1.05, 0.22], [1.19, 0.28], [1.35, 0.36],
    [1.46, 0.39], [1.60, 0.34], [1.75, 0.22], [1.84, 0.08],
  ];

  const STORAGE = {
    best: 'jumpjump.best.v1',
    muted: 'jumpjump.muted.v1',
    playerId: 'jumpjump.playerId.v1',
    assist: 'jumpjump.assist.v1',
  };

  // Optional public leaderboard. Stored as one JSON row on MantleDB's free
  // anonymous namespace (unclaimed, CORS-open, no account). The page load and
  // all gameplay stay offline: network is only touched when the user opens
  // the board or chooses to submit a finished run.
  const BOARD_API = 'https://mantledb.sh/v2/jump-jump-fiersity/leaderboard';
  const BOARD_TOP_SHOWN = 30;
  const BOARD_MAX_ENTRIES = 300;
  const BOARD_ID_MAX = 16;
  const BOARD_TIMEOUT_MS = 7000;
  const BOARD_FETCH_TIMEOUT_MS = 6500;

  const SPECIALS = {
    music: { name: '音乐盒', bonus: 10 },
    sun: { name: '流光', bonus: 5 },
  };

  const REGULAR_THEMES = ['coral', 'mustard', 'sage', 'sky', 'lilac', 'teal', 'rose', 'cream'];

  const SCENE_K = window.JumpSceneConstants || { BLOCK_TOP: 1.15, AIR_SCALE: 0.026 };
  const BLOCK_TOP = SCENE_K.BLOCK_TOP;
  const AIR_SCALE = SCENE_K.AIR_SCALE;

  /* ============================================================
   *  DOM
   * ============================================================ */

  const dom = {
    app: $('app'),
    canvas: $('game'),
    hud: $('hud'),
    score: $('score'),
    btnSound: $('btn-sound'),
    btnFullscreen: $('btn-fullscreen'),
    btnAssist: $('btn-assist'),
    btnPause: $('btn-pause'),
    screenStart: $('screen-start'),
    btnStart: $('btn-start'),
    startBest: $('start-best'),
    startBestValue: $('start-best-value'),
    screenPause: $('screen-pause'),
    btnResume: $('btn-resume'),
    btnRestart: $('btn-restart'),
    btnHomePause: $('btn-home-pause'),
    pauseScore: $('pause-score'),
    screenOver: $('screen-over'),
    finalScore: $('final-score'),
    finalBest: $('final-best'),
    newRecord: $('new-record'),
    btnRetry: $('btn-retry'),
    btnHome: $('btn-home'),
    btnBoardOpen: $('btn-board-open'),
    btnBoardJoin: $('btn-board-join'),
    screenBoard: $('screen-board'),
    btnBoardClose: $('btn-board-close'),
    btnBoardBack: $('btn-board-back'),
    boardState: $('board-state'),
    boardNote: $('board-note'),
    boardList: $('board-list'),
    boardForm: $('board-form'),
    boardRunScore: $('board-run-score'),
    boardId: $('board-id'),
    boardSubmit: $('board-submit'),
    boardStatus: $('board-status'),
    boardRetry: $('board-retry'),
  };

  /* ============================================================
   *  State
   * ============================================================ */

  const state = {
    mode: 'menu',
    pausedFrom: null,
    clock: 0,
    manual: false,
    score: 0,
    best: readBest(),
    bestAtRunStart: 0,
    muted: readMuted(),
    assist: readAssist(),
    combo: 0,
    perfectCount: 0,
    maxCombo: 0,
    jumpCount: 0,
    newRecord: false,
    overReadyAt: 0,
    lastDir: 1,
    recentThemes: [],
    lastBands: [],
    lastHeights: [],
    // Real-time guard so a double-click on Start/Retry cannot pass through to the canvas.
    pointerGuardUntil: 0,
  };

  let platforms = [];
  let currentIndex = 0;
  let targetIndex = 1;
  let player = { x: 0, y: 0 };
  let landT = 9;

  const charge = { active: false, startClock: 0, startedAt: 0, holdMs: 0, power: 0, source: null, pointerId: null };
  let jump = null;
  let fall = null;

  // Leaderboard UI/network state (not part of the run score state).
  const board = {
    open: false,
    source: null,      // 'menu' | 'gameover'
    entries: [],       // normalized, sorted top entries on screen
    loading: false,
    error: null,       // list load error ('connect') or null
    submitting: false,
    submitted: null,   // { id, score, runScore, rank } for the current run
    statusText: '',
    statusTone: 'muted',
    loadSeq: 0,
    idInvalid: false,
  };

  let activePointerId = null;
  let inputSource = null;
  let spaceHeld = false;
  let suppressSpaceUntilUp = false;

  let audio = null;
  let scene = null;
  let sceneFailed = false;
  let lastFrameTs = 0;

  /* ============================================================
   *  Storage
   * ============================================================ */

  function readStore(key, fallback) {
    try {
      const v = window.localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try {
      window.localStorage.setItem(key, String(value));
    } catch {
      /* private mode / file:// can refuse storage */
    }
  }

  function readBest() {
    const n = parseInt(readStore(STORAGE.best, '0'), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function readMuted() {
    return readStore(STORAGE.muted, '0') === '1';
  }

  // Honour previous explicit choices. Only new players start in automatic mode.
  function readAssist() {
    const saved = readStore(STORAGE.assist, 'auto');
    return saved === '1' ? 'full' : saved === '0' ? 'off' : 'auto';
  }

  /* ============================================================
   *  Audio (safe wrappers)
   * ============================================================ */

  function setupAudio() {
    if (audio) return;
    try {
      if (typeof window.JumpAudio === 'function') {
        audio = new window.JumpAudio();
        if (audio && typeof audio.setMuted === 'function') audio.setMuted(state.muted);
      }
    } catch {
      audio = null;
    }
  }

  function unlockAudio() {
    setupAudio();
    if (!audio) return;
    try {
      const maybePromise = audio.unlock && audio.unlock();
      if (maybePromise && typeof maybePromise.catch === 'function') maybePromise.catch(() => {});
    } catch {
      /* ignore */
    }
  }

  function sfx(name, ...args) {
    if (!audio) return;
    try {
      const fn = audio[name];
      if (typeof fn === 'function') fn.apply(audio, args);
    } catch {
      /* ignore */
    }
  }

  function syncSoundUi() {
    if (!dom.btnSound) return;
    dom.btnSound.dataset.muted = String(state.muted);
    dom.btnSound.setAttribute('aria-pressed', String(state.muted));
    dom.btnSound.setAttribute('aria-label', state.muted ? '开启声音' : '关闭声音');
  }

  const assistNames = { auto: '远跳辅助', full: '全程辅助', off: '辅助已关' };
  const nextAssist = { auto: 'full', full: 'off', off: 'auto' };
  let feedbackTimer;
  function syncAssistUi() {
    const btn = dom.btnAssist;
    const mode = state.assist;
    btn.dataset.mode = mode;
    btn.dataset.assist = String(mode !== 'off');
    btn.setAttribute('aria-pressed', mode === 'auto' ? 'mixed' : String(mode === 'full'));
    btn.title = { auto: '远跳辅助，切换为全程辅助', full: '全程辅助，点击关闭', off: '辅助已关，开启远跳辅助' }[mode];
    btn.setAttribute('aria-label', btn.title);
  }

  function toggleAssist() {
    state.assist = nextAssist[state.assist];
    writeStore(STORAGE.assist, { full: '1', off: '0', auto: 'auto' }[state.assist]);
    syncAssistUi();
    dom.btnAssist.dataset.feedback = assistNames[state.assist];
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => delete dom.btnAssist.dataset.feedback, 1150);
    sfx('playUi', state.assist === 'off' ? 'click' : 'toggle');
  }

  function toggleMute() {
    state.muted = !state.muted;
    writeStore(STORAGE.muted, state.muted ? '1' : '0');
    if (audio && typeof audio.setMuted === 'function') {
      try {
        audio.setMuted(state.muted);
      } catch {
        /* ignore */
      }
    }
    syncSoundUi();
    if (!state.muted) {
      unlockAudio();
      sfx('playUi', 'toggle');
    }
  }

  /* ============================================================
   *  UI state
   * ============================================================ */

  function setScreen(el, open) {
    if (!el) return;
    el.classList.toggle('is-open', open);
    el.setAttribute('aria-hidden', open ? 'false' : 'true');
    try {
      el.inert = !open;
    } catch {
      /* older browsers */
    }
  }

  function blurActive() {
    try {
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
    } catch {
      /* ignore */
    }
  }

  function focusEl(el) {
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
    } catch {
      try {
        el.focus();
      } catch {
        /* ignore */
      }
    }
  }

  function updateStartBest() {
    if (!dom.startBest) return;
    dom.startBest.hidden = state.best <= 0;
    if (dom.startBestValue) dom.startBestValue.textContent = String(state.best);
  }

  function updateHud(pop = false) {
    if (dom.score) {
      const text = String(state.score);
      if (dom.score.textContent !== text) {
        dom.score.textContent = text;
        if (pop && !reduceMotion) {
          try {
            dom.score.animate(
              [
                { transform: 'translateY(0)' },
                { transform: 'translateY(-3px)' },
                { transform: 'translateY(0)' },
              ],
              { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' }
            );
          } catch {
            /* ignore */
          }
        }
      }
    }
    updateStartBest();
  }

  function setMode(mode) {
    state.mode = mode;
    if (dom.app) dom.app.dataset.mode = mode;
    if (dom.hud) {
      dom.hud.setAttribute('aria-hidden', mode === 'menu' || mode === 'gameover' ? 'true' : 'false');
    }
  }


  /* ============================================================
   *  Leaderboard (optional; network only on open / submit)
   * ============================================================ */

  function sortBoardEntries(entries) {
    return entries.slice().sort((a, b) => b.score - a.score || a.ts - b.ts || a.id.localeCompare(b.id));
  }

  // Accept only well-formed {id, score, ts}; coerce display IDs, dedupe by id
  // keeping the best score, sort, keep the stored top list. All IDs are later
  // rendered with textContent only (never innerHTML).
  function normalizeBoardEntries(raw) {
    if (!Array.isArray(raw)) return [];
    const map = new Map();
    for (const e of raw) {
      if (!e || typeof e !== 'object') continue;
      let id = String(e.id == null ? '' : e.id).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
      if (!id) continue;
      id = [...id].slice(0, 24).join('');
      const scoreN = Math.floor(Number(e.score));
      if (!Number.isFinite(scoreN) || scoreN < 0 || scoreN > 999999) continue;
      const tsN = Number.isFinite(Number(e.ts)) ? Number(e.ts) : 0;
      const prev = map.get(id);
      if (!prev || scoreN > prev.score || (scoreN === prev.score && tsN < prev.ts)) {
        map.set(id, { id, score: scoreN, ts: tsN });
      }
    }
    return sortBoardEntries([...map.values()]).slice(0, BOARD_MAX_ENTRIES);
  }

  function cleanBoardId(raw) {
    const normalized = String(raw == null ? '' : raw).normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/\s+/g, ' ');
    if (!normalized) return { ok: false, error: '请先填写 ID' };
    if ([...normalized].length > BOARD_ID_MAX) return { ok: false, error: `ID 最多 ${BOARD_ID_MAX} 个字符` };
    if (!/^[\p{L}\p{N}\p{M}_\- .·]+$/u.test(normalized) || !/[\p{L}\p{N}]/u.test(normalized)) {
      return { ok: false, error: 'ID 只能包含文字、数字、空格和 _ - . ·' };
    }
    return { ok: true, value: normalized };
  }

  async function fetchBoardEntries() {
    const ctl = new AbortController();
    const tid = setTimeout(() => ctl.abort(), BOARD_FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(`${BOARD_API}?t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(tid);
    }
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`board get ${res.status}`);
    let data;
    try {
      data = await res.json();
    } catch {
      return [];
    }
    return normalizeBoardEntries(data && data.entries);
  }

  async function postBoardEntries(entries) {
    const ctl = new AbortController();
    const tid = setTimeout(() => ctl.abort(), BOARD_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(BOARD_API, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ v: 1, entries, updatedAt: Date.now() }),
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(tid);
    }
    if (!res.ok) throw new Error(`board post ${res.status}`);
  }

  // Optimistic read-merge-write with read-back verification. The shareable
  // board is one JSON row (the anonymous store has no atomic list append), so
  // a concurrent submit can overwrite a previous read; if our own ID is
  // missing after write, re-read, merge and retry (4 attempts). Same ID keeps
  // the higher score.
  async function submitScoreToBoard(id, score) {
    let lastErr = null;
    let networkFailures = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const entries = await fetchBoardEntries();
        const map = new Map(entries.map((e) => [e.id, e]));
        const prev = map.get(id);
        const targetScore = prev ? Math.max(prev.score, score) : score;
        const entry = { id, score: targetScore, ts: prev ? prev.ts : Date.now() };
        map.set(id, entry);
        let merged = sortBoardEntries([...map.values()]);
        if (merged.length > BOARD_MAX_ENTRIES) {
          merged = merged.slice(0, BOARD_MAX_ENTRIES);
          if (!merged.some((e) => e.id === id)) {
            merged[BOARD_MAX_ENTRIES - 1] = entry;
            merged = sortBoardEntries(merged);
          }
        }
        await postBoardEntries(merged);
        const after = await fetchBoardEntries();
        const mine = after.find((e) => e.id === id);
        if (mine && mine.score >= targetScore) {
          return { entries: after, entry: mine, rank: after.findIndex((e) => e.id === id) + 1 };
        }
      } catch (err) {
        lastErr = err;
        networkFailures += 1;
        if (networkFailures >= 2) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 130 + attempt * 140 + Math.floor(Math.random() * 60)));
    }
    throw lastErr || new Error('board busy');
  }

  function readPlayerId() {
    return String(readStore(STORAGE.playerId, '') || '').trim().slice(0, BOARD_ID_MAX * 2);
  }

  function syncBoardJoinButton() {
    if (!dom.btnBoardJoin) return;
    const done = !!board.submitted;
    const label = done ? '已上榜' : '上榜';
    const aria = done ? '已上榜，查看排行榜' : '加入排行榜';
    if (dom.btnBoardJoin.dataset.label !== label) dom.btnBoardJoin.dataset.label = label;
    dom.btnBoardJoin.setAttribute('aria-label', aria);
    dom.btnBoardJoin.title = aria;
  }

  function boardSuccessText() {
    const sub = board.submitted;
    if (!sub) return '';
    const idx = board.entries.findIndex((e) => e.id === sub.id);
    if (idx >= 0) {
      sub.rank = idx + 1;
      sub.score = board.entries[idx].score;
    }
    const bestKept = sub.score > sub.runScore ? `（保留该 ID 最佳 ${sub.score} 分）` : '';
    return `已上榜 · 第 ${sub.rank} 名${bestKept}`;
  }

  function makeBoardRow(entry, rank, own) {
    const li = document.createElement('li');
    li.className = 'board-row';
    li.dataset.own = own ? 'true' : 'false';
    const rk = document.createElement('span');
    rk.className = 'board-rank';
    rk.textContent = String(rank).padStart(2, '0');
    const nm = document.createElement('span');
    nm.className = 'board-name';
    nm.textContent = entry.id;
    nm.title = entry.id;
    const pt = document.createElement('span');
    pt.className = 'board-points';
    pt.textContent = String(entry.score);
    li.append(rk, nm, pt);
    return li;
  }

  function renderBoardList() {
    if (!dom.boardList) return;
    dom.boardList.textContent = '';
    const ownId = board.submitted ? board.submitted.id : null;
    const entries = board.entries;
    const shown = entries.slice(0, BOARD_TOP_SHOWN);
    for (let i = 0; i < shown.length; i++) {
      dom.boardList.appendChild(makeBoardRow(shown[i], i + 1, shown[i].id === ownId));
    }
    const ownIdx = ownId ? entries.findIndex((e) => e.id === ownId) : -1;
    if (ownIdx >= BOARD_TOP_SHOWN) {
      const sep = document.createElement('li');
      sep.className = 'board-sep';
      sep.textContent = '…';
      dom.boardList.appendChild(sep);
      dom.boardList.appendChild(makeBoardRow(entries[ownIdx], ownIdx + 1, true));
    }
  }

  function syncBoardUi() {
    const open = board.open;
    const formOn = open && board.source === 'gameover';
    if (dom.boardNote) dom.boardNote.hidden = !(open && board.source === 'menu');
    if (dom.boardForm) dom.boardForm.hidden = !formOn;
    if (formOn) {
      const submitted = !!board.submitted;
      if (dom.boardRunScore) dom.boardRunScore.textContent = String(state.score);
      if (dom.boardId) {
        dom.boardId.disabled = submitted || board.submitting;
        dom.boardId.setAttribute('aria-invalid', board.idInvalid ? 'true' : 'false');
      }
      if (dom.boardSubmit) {
        dom.boardSubmit.disabled = submitted || board.submitting;
        dom.boardSubmit.textContent = submitted ? '已上榜' : board.submitting ? '上榜中…' : '上榜';
      }
      if (dom.boardStatus) {
        dom.boardStatus.textContent = board.statusText || '';
        dom.boardStatus.dataset.tone = board.statusTone || 'muted';
      }
    }
    let stateText = '';
    let stateTone = 'muted';
    if (open) {
      if (board.loading) stateText = '正在读取排行榜…';
      else if (board.error) { stateText = '排行榜暂时连不上，请稍后再试。'; stateTone = 'error'; }
      else if (!board.entries.length) stateText = '还没有人上榜。';
    }
    if (dom.boardState) {
      dom.boardState.textContent = stateText;
      dom.boardState.hidden = !stateText;
      dom.boardState.dataset.tone = stateTone;
    }
    const listOn = open && !board.loading && !board.error && board.entries.length > 0;
    if (dom.boardList) {
      dom.boardList.hidden = !listOn;
      if (listOn) renderBoardList();
      else dom.boardList.textContent = '';
    }
    if (dom.boardRetry) dom.boardRetry.hidden = !(open && !!board.error && !board.loading);
    syncBoardJoinButton();
  }

  async function loadBoardView() {
    if (!board.open || board.submitting) return;
    const seq = ++board.loadSeq;
    board.loading = true;
    board.error = null;
    syncBoardUi();
    try {
      const entries = await fetchBoardEntries();
      if (seq !== board.loadSeq || !board.open) return;
      board.entries = entries;
      board.loading = false;
      board.error = null;
      if (board.submitted && board.statusTone === 'ok') board.statusText = boardSuccessText();
    } catch {
      if (seq !== board.loadSeq || !board.open) return;
      board.entries = [];
      board.loading = false;
      board.error = 'connect';
    }
    syncBoardUi();
  }

  function openBoard(source) {
    if (board.open) return;
    if (state.mode !== 'menu' && state.mode !== 'gameover') return;
    board.open = true;
    board.source = state.mode;
    board.entries = [];
    board.loading = true;
    board.error = null;
    board.submitting = false;
    board.idInvalid = false;
    if (board.source === 'gameover') {
      if (board.submitted) {
        board.statusText = boardSuccessText();
        board.statusTone = 'ok';
      } else {
        board.statusText = '';
        board.statusTone = 'muted';
      }
      if (dom.boardId) dom.boardId.value = board.submitted ? board.submitted.id : readPlayerId();
    } else {
      board.statusText = '';
      board.statusTone = 'muted';
      if (dom.boardId) dom.boardId.value = '';
    }
    if (dom.app) dom.app.dataset.boardOpen = 'true';
    setScreen(dom.screenBoard, true);
    if (dom.screenStart) dom.screenStart.inert = true;
    if (dom.screenOver) dom.screenOver.inert = true;
    syncBoardUi();
    if (board.source === 'gameover' && !board.submitted) focusEl(dom.boardId);
    else focusEl(dom.btnBoardClose);
    sfx('playUi', 'click');
    void loadBoardView();
  }

  function closeBoard() {
    if (!board.open) return;
    const source = board.source;
    board.open = false;
    board.loadSeq += 1;
    board.loading = false;
    board.submitting = false;
    board.entries = [];
    board.error = null;
    if (dom.app) dom.app.dataset.boardOpen = 'false';
    setScreen(dom.screenBoard, false);
    if (dom.screenStart) dom.screenStart.inert = !dom.screenStart.classList.contains('is-open');
    if (dom.screenOver) dom.screenOver.inert = !dom.screenOver.classList.contains('is-open');
    if (dom.screenPause) dom.screenPause.inert = !dom.screenPause.classList.contains('is-open');
    board.source = null;
    syncBoardUi();
    focusEl(source === 'gameover' ? dom.btnBoardJoin : dom.btnBoardOpen);
  }

  function onBoardIdInput() {
    if (!dom.boardId) return;
    if (board.idInvalid) board.idInvalid = false;
    if (board.statusTone === 'error' && !board.submitting) {
      board.statusText = '';
      board.statusTone = 'muted';
    }
    if (dom.boardId.getAttribute('aria-invalid') === 'true') dom.boardId.setAttribute('aria-invalid', 'false');
    if (dom.boardStatus) {
      dom.boardStatus.textContent = board.statusText;
      dom.boardStatus.dataset.tone = board.statusTone;
    }
  }

  async function onBoardSubmit(e) {
    if (e) e.preventDefault();
    if (!board.open || board.source !== 'gameover' || state.mode !== 'gameover') return;
    if (board.submitting || board.submitted) return;
    if (!dom.boardId) return;
    const checked = cleanBoardId(dom.boardId.value);
    if (!checked.ok) {
      board.idInvalid = true;
      board.statusText = checked.error;
      board.statusTone = 'error';
      syncBoardUi();
      focusEl(dom.boardId);
      return;
    }
    dom.boardId.value = checked.value;
    board.idInvalid = false;
    board.loadSeq += 1; // cancel an in-flight list load; submit re-reads itself
    board.loading = false;
    board.error = null;
    board.submitting = true;
    board.statusText = '正在上榜…';
    board.statusTone = 'muted';
    syncBoardUi();
    const runScore = state.score;
    try {
      const res = await submitScoreToBoard(checked.value, runScore);
      board.entries = res.entries;
      board.error = null;
      board.loading = false;
      board.submitted = { id: checked.value, score: res.entry.score, runScore, rank: res.rank };
      writeStore(STORAGE.playerId, checked.value);
      board.statusTone = 'ok';
      board.statusText = boardSuccessText();
      if (board.open) syncBoardUi();
      syncBoardJoinButton();
      if (board.open) focusEl(dom.btnBoardClose);
    } catch {
      board.statusText = '上榜失败，请检查网络后再试';
      board.statusTone = 'error';
      board.submitting = false;
      if (board.open) {
        syncBoardUi();
        if (!board.entries.length) void loadBoardView();
      }
    } finally {
      board.submitting = false;
      if (board.open) syncBoardUi();
    }
  }

  function resetBoardForRun() {
    board.submitted = null;
    board.submitting = false;
    board.loading = false;
    board.error = null;
    board.entries = [];
    board.idInvalid = false;
    board.statusText = '';
    board.statusTone = 'muted';
    board.loadSeq += 1;
    syncBoardJoinButton();
  }

  /* ============================================================
   *  Haptics
   * ============================================================ */

  function haptic(pattern) {
    if (state.muted) return;
    try {
      if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
    } catch {
      /* ignore */
    }
  }

  /* ============================================================
   *  Platform generation
   * ============================================================ */

  function pickTheme(cur) {
    const exclude = new Set(state.recentThemes.slice(-3));
    if (cur && cur.theme) exclude.add(cur.theme);
    let pool = REGULAR_THEMES.filter((k) => !exclude.has(k));
    if (!pool.length) pool = REGULAR_THEMES.filter((k) => k !== (cur && cur.theme));
    return pool[Math.floor(Math.random() * pool.length)] || 'sage';
  }

  function pickBand(t) {
    // Early: mostly near/mid; late: far leaps become the most common.
    const weights = {
      near: 0.30 - 0.12 * t,
      mid: 0.44 - 0.08 * t,
      far: 0.26 + 0.20 * t,
    };
    const last = state.lastBands;
    const banned = last.length >= 2 && last[last.length - 1] === last[last.length - 2] ? last[last.length - 1] : null;
    let keys = Object.keys(weights).filter((k) => k !== banned);
    if (!keys.length) keys = Object.keys(weights);
    let total = 0;
    for (const k of keys) total += weights[k];
    let roll = Math.random() * total;
    for (const k of keys) {
      roll -= weights[k];
      if (roll <= 0) return k;
    }
    return keys[keys.length - 1];
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function pickHeight(t) {
    // Slightly more tall pedestals late in the run; heights stay well within
    // the jump clearance / camera fit envelope.
    const weights = {
      low: 0.22 - 0.04 * t,
      standard: 0.46,
      tall: 0.32 + 0.04 * t,
    };
    const last = state.lastHeights;
    const banned = last.length >= 2 && last[last.length - 1] === last[last.length - 2] ? last[last.length - 1] : null;
    let keys = Object.keys(weights).filter((k) => k !== banned);
    if (!keys.length) keys = Object.keys(weights);
    let total = 0;
    for (const k of keys) total += weights[k];
    let roll = Math.random() * total;
    let cat = keys[keys.length - 1];
    for (const k of keys) {
      roll -= weights[k];
      if (roll <= 0) { cat = k; break; }
    }
    const [lo, hi] = HEIGHT_RANGES[cat];
    return { topY: round2(rand(lo, hi)), heightCat: cat };
  }

  function generateNext(cur, opts = {}) {
    const initial = !!opts.initial;
    // Difficulty is driven by successfully jumped blocks (not by score), and
    // saturates after DIFFICULTY_RAMP_JUMPS so late runs stay hard but fair.
    const t = clamp((state.jumpCount - 1) / DIFFICULTY_RAMP_JUMPS, 0, 1);

    let special = null;
    if (!initial) {
      if (state.jumpCount === 2) special = 'music';
      else if (state.jumpCount === 5) special = 'sun';
      else if (state.jumpCount >= 6) {
        const roll = Math.random();
        if (roll < 0.075) special = 'music';
        else if (roll < 0.15) special = 'sun';
      }
    }

    const dir = initial ? 1 : Math.random() < 0.7 ? -state.lastDir : state.lastDir;

    let r;
    let shape;
    let theme;
    let band = 'initial';

    if (initial) {
      r = 47;
      shape = 'box';
      theme = 'sky';
    } else if (special) {
      // Specials stay comfortably sized; scripted ones demonstrate a mid and
      // a far leap.
      r = clamp(lerp(48, 42, t) + rand(-1.5, 2), 39, 51);
      shape = Math.random() < 0.68 ? 'box' : 'cylinder';
      band = special === 'music' ? 'mid' : 'far';
      theme = special;
    } else {
      // As difficulty rises, both the normal range and the chance of a very
      // small block grow. Small blocks are the main late-game precision test.
      const smallChance = lerp(0.12, 0.48, t);
      if (Math.random() < smallChance) {
        r = clamp(lerp(35, 28, t) + rand(-1, 1), 28, 36);
      } else {
        r = clamp(lerp(49, 40, t) + rand(-3, 3), 37, 52);
      }
      shape = Math.random() < 0.34 ? 'cylinder' : 'box';
      band = pickBand(t);
      theme = pickTheme(cur);
    }

    let topY;
    let heightCat;
    if (initial) {
      topY = INITIAL_TARGET_TOP;
      heightCat = 'tall';
    } else if (special) {
      const [hlo, hhi] = SPECIAL_HEIGHTS[special];
      topY = round2(rand(hlo, hhi));
      heightCat = 'special';
    } else {
      const picked = pickHeight(t);
      topY = picked.topY;
      heightCat = picked.heightCat;
    }

    let distance;
    if (initial) {
      distance = 133;
    } else {
      const [lo, hi] = BAND_RANGES[band];
      const bandDistance = rand(lo, hi);
      // Never let two blocks touch; for big blocks a "near" leap becomes a
      // tight edge-gap hop instead.
      const minDistance = cur.r + r + MIN_GAP;
      distance = Math.min(MAX_CENTER_DISTANCE, Math.max(bandDistance, minDistance));
    }

    const next = {
      x: cur.x + dir * 0.8 * distance,
      y: cur.y - 0.6 * distance,
      dir,
      r,
      shape,
      theme,
      special,
      band,
      distance,
      gap: distance - cur.r - r,
      difficulty: initial ? 0 : t,
      small: !initial && !special && r <= 36,
      topY,
      heightCat,
      bornAt: initial ? -10 : state.clock,
    };

    state.lastDir = dir;
    state.recentThemes.push(theme);
    if (state.recentThemes.length > 5) state.recentThemes.shift();
    if (!initial) {
      state.lastBands.push(band);
      if (state.lastBands.length > 3) state.lastBands.shift();
      state.lastHeights.push(heightCat);
      if (state.lastHeights.length > 3) state.lastHeights.shift();
    }
    return next;
  }

  function buildInitialScene() {
    const start = {
      x: 0,
      y: 0,
      r: 52,
      shape: 'box',
      theme: 'coral',
      special: null,
      gap: 0,
      distance: 0,
      dir: 0,
      topY: INITIAL_CURRENT_TOP,
      heightCat: 'standard',
      bornAt: -10,
    };
    state.lastDir = 1;
    state.recentThemes = ['coral'];
    state.lastBands = [];
    state.lastHeights = [];
    const next = generateNext(start, { initial: true });
    state.lastHeights = [next.heightCat || 'tall'];
    platforms = [start, next];
    currentIndex = 0;
    targetIndex = 1;
    player.x = start.x;
    player.y = start.y;
  }

  function computeHolds(start, target) {
    // Every jump is aimed from the pawn's TRUE standing point — which may be
    // off-centre on the block — toward the next block's centre.
    const dx = target.x - start.x;
    const dy = target.y - start.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const r = target.r;
    let tol;
    if (target.shape === 'cylinder') {
      const metricPerPx = Math.hypot(ux / r, uy / (r * 0.5));
      tol = LAND_TOL_CYL / metricPerPx;
    } else {
      const metricPerPx = Math.abs(ux) / r + Math.abs(uy) / (r * 0.5);
      tol = LAND_TOL_BOX / metricPerPx;
    }
    const perfectTol = PERFECT_RADIUS_FACTOR * r;
    const msPerPx = MAX_HOLD_MS / JUMP_RANGE;
    const toMs = (d) => clamp((d - JUMP_MIN) * msPerPx, 0, MAX_HOLD_MS);
    return {
      min: toMs(dist - tol),
      ideal: toMs(dist),
      perfectMin: toMs(dist - perfectTol),
      perfectMax: toMs(dist + perfectTol),
      max: toMs(dist + tol),
      distanceFromPlayer: dist,
    };
  }

  /* ============================================================
   *  Run lifecycle
   * ============================================================ */

  function resetRun({ snap = true } = {}) {
    platforms = [];
    currentIndex = 0;
    targetIndex = 1;
    jump = null;
    fall = null;
    landT = 9;
    state.score = 0;
    state.combo = 0;
    state.perfectCount = 0;
    state.maxCombo = 0;
    state.jumpCount = 0;
    state.newRecord = false;
    state.overReadyAt = 0;
    state.bestAtRunStart = state.best;
    state.pausedFrom = null;
    state.lastDir = 1;
    state.recentThemes = [];
    state.lastBands = [];
    state.lastHeights = [];
    activePointerId = null;
    inputSource = null;
    spaceHeld = false;
    suppressSpaceUntilUp = false;
    charge.active = false;
    charge.startClock = 0;
    charge.holdMs = 0;
    charge.power = 0;
    charge.source = null;
    charge.pointerId = null;
    resetBoardForRun();
    buildInitialScene();
    if (scene && !sceneFailed) {
      scene.clearTransient();
      if (snap) scene.snap();
    }
    updateHud();
  }

  function startRun() {
    if (board.open) return;
    const fromMenu = state.mode === 'menu';
    unlockAudio();
    resetRun({ snap: !fromMenu });
    state.pointerGuardUntil = performance.now() + 300;
    blurActive();
    setScreen(dom.screenStart, false);
    setScreen(dom.screenPause, false);
    setScreen(dom.screenOver, false);
    setMode('idle');
    updateHud();
    sfx('playUi', 'start');
  }

  function goHome() {
    if (board.open) return;
    if (state.mode !== 'gameover' && state.mode !== 'paused') return;
    unlockAudio();
    resetRun({ snap: true });
    setScreen(dom.screenPause, false);
    setScreen(dom.screenOver, false);
    setScreen(dom.screenStart, true);
    setMode('menu');
    updateHud();
    sfx('playUi', 'click');
    focusEl(dom.btnStart);
  }

  function pauseGame(auto = false) {
    if (!['idle', 'charging', 'jumping'].includes(state.mode)) return;
    const from = state.mode === 'jumping' ? 'jumping' : 'idle';
    if (state.mode === 'charging' || charge.active) cancelCharge();
    state.pausedFrom = from;
    if (dom.pauseScore) dom.pauseScore.textContent = String(state.score);
    setScreen(dom.screenPause, true);
    setMode('paused');
    if (!auto) sfx('playUi', 'click');
    if (!auto) focusEl(dom.btnResume);
  }

  function resumeGame() {
    if (state.mode !== 'paused') return;
    const from = state.pausedFrom === 'jumping' && jump ? 'jumping' : 'idle';
    state.pausedFrom = null;
    setScreen(dom.screenPause, false);
    blurActive();
    sfx('playUi', 'click');
    setMode(from);
  }

  function togglePause() {
    if (state.mode === 'paused') {
      resumeGame();
    } else if (['idle', 'charging', 'jumping'].includes(state.mode)) {
      unlockAudio();
      pauseGame(false);
    }
  }

  function finishRun() {
    if (state.mode !== 'falling') return;
    state.newRecord = state.score > state.bestAtRunStart && state.score > 0;
    if (dom.finalScore) dom.finalScore.textContent = String(state.score);
    if (dom.finalBest) dom.finalBest.textContent = String(state.best);
    if (dom.newRecord) dom.newRecord.hidden = !state.newRecord;
    state.overReadyAt = state.clock + OVER_INPUT_DELAY;
    board.submitted = null;
    board.submitting = false;
    board.loading = false;
    board.error = null;
    board.idInvalid = false;
    board.statusText = '';
    board.statusTone = 'muted';
    board.loadSeq += 1;
    syncBoardJoinButton();
    setMode('gameover');
    setScreen(dom.screenOver, true);
    focusEl(dom.btnRetry);
    if (state.newRecord) sfx('playRecord');
  }

  /* ============================================================
   *  Input
   * ============================================================ */

  function inputTime(event) {
    const now = performance.now();
    return event.timeStamp > 0 && event.timeStamp <= now ? event.timeStamp : now;
  }

  function beginCharge(source, pointerId, event) {
    if (state.mode !== 'idle') return;
    unlockAudio();
    charge.active = true;
    charge.startClock = state.clock;
    delete dom.btnAssist.dataset.feedback;
    charge.startedAt = inputTime(event);
    charge.holdMs = 0;
    charge.power = 0;
    charge.source = source;
    charge.pointerId = pointerId ?? null;
    inputSource = source;
    activePointerId = pointerId ?? null;
    sfx('startCharge');
    setMode('charging');
  }

  // Simulation steps are capped on slow frames. Input duration must not be.
  function elapsedChargeMs(event) {
    return state.manual ? Math.max(0, (state.clock - charge.startClock) * 1000)
      : Math.max(0, (event ? inputTime(event) : performance.now()) - charge.startedAt);
  }

  function updateChargeState() {
    charge.holdMs = elapsedChargeMs();
    charge.power = clamp(charge.holdMs / MAX_HOLD_MS, 0, 1);
    sfx('updateCharge', charge.power);
  }

  function releaseCharge(event) {
    if (state.mode !== 'charging') {
      activePointerId = null;
      inputSource = null;
      return;
    }
    const holdMs = elapsedChargeMs(event);
    const power = clamp(holdMs / MAX_HOLD_MS, 0, 1);
    charge.holdMs = holdMs;
    charge.power = power;
    charge.active = false;
    charge.source = null;
    charge.pointerId = null;
    activePointerId = null;
    inputSource = null;
    spaceHeld = false;
    sfx('stopCharge');
    startJump({ power, holdMs, shortHop: holdMs < SHORT_TAP_MS });
  }

  function cancelCharge() {
    if (charge.active || state.mode === 'charging') {
      sfx('stopCharge');
    }
    charge.active = false;
    charge.holdMs = 0;
    charge.power = 0;
    charge.source = null;
    charge.pointerId = null;
    activePointerId = null;
    inputSource = null;
    spaceHeld = false;
    if (state.mode === 'charging') setMode('idle');
  }

  /* ============================================================
   *  Jump / landing
   * ============================================================ */

  // Single source of truth for "does this exact landing point sit on the
  // target block?" — used by resolveJump and by the optional assist preview
  // (so the landing ring is right for boxes, cylinders, small blocks and edges).
  function isOnTargetPoint(x, y, target) {
    if (!target) return false;
    const dx = x - target.x;
    const dy = y - target.y;
    if (target.shape === 'cylinder') {
      const metric = Math.sqrt((dx / target.r) ** 2 + (dy / (target.r * 0.5)) ** 2);
      return metric <= LAND_TOL_CYL;
    }
    return Math.abs(dx) / target.r + Math.abs(dy) / (target.r * 0.5) <= LAND_TOL_BOX;
  }

  // Predict the current charge's flight: same aim, distance, arc and height
  // interpolation as startJump()/getPlayerPose(). Purely local; no RNG, no
  // network, no state changes — safe to call every frame and from test payloads.
  function computeJumpPreview(power, holdMs, sample = true) {
    const cur = platforms[currentIndex];
    const target = platforms[targetIndex];
    if (!cur || !target) return null;
    const shortHop = holdMs < SHORT_TAP_MS;
    const startTopY = cur.topY ?? BLOCK_TOP;
    const endTopY = target.topY ?? BLOCK_TOP;
    if (shortHop) {
      return { shortHop: true, power, holdMs, startX: player.x, startY: player.y, endX: player.x, endY: player.y, startTopY, endTopY, jumpDist: 0, arc: 0, onTarget: true, points: [] };
    }
    const aimX = target.x - player.x;
    const aimY = target.y - player.y;
    const aimDist = Math.hypot(aimX, aimY) || 1;
    const dirX = aimX / aimDist;
    const dirY = aimY / aimDist;
    const jumpDist = JUMP_MIN + power * JUMP_RANGE;
    const endX = player.x + dirX * jumpDist;
    const endY = player.y + dirY * jumpDist;
    const arc = 52 + 66 * power + Math.max(0, endTopY - startTopY) / AIR_SCALE * 0.10;
    const points = [];
    const STEPS = 16;
    for (let i = 0; sample && i <= STEPS; i++) {
      const p = i / STEPS;
      points.push({
        x: player.x + (endX - player.x) * p,
        y: player.y + (endY - player.y) * p,
        footY: lerp(startTopY, endTopY, p) + arc * AIR_SCALE * 4 * p * (1 - p),
        p,
      });
    }
    return {
      shortHop: false,
      power,
      holdMs,
      dirX,
      dirY,
      jumpDist,
      startX: player.x,
      startY: player.y,
      startTopY,
      endTopY,
      endX,
      endY,
      arc,
      onTarget: isOnTargetPoint(endX, endY, target),
      points,
    };
  }

  function getAssistState() {
    if (state.assist === 'off') return { enabled: false, visible: false, preview: null };
    if (state.mode !== 'charging') return { enabled: true, visible: false, preview: null };
    // The far band alone can be misleading after an off-centre landing.
    // Use actual foot-to-centre distance, leaving >= 256 ms to react.
    const target = platforms[targetIndex];
    if (state.assist === 'auto' && (charge.holdMs < AUTO_HOLD_MS ||
        !target || Math.hypot(target.x - player.x, target.y - player.y) < AUTO_DISTANCE)) {
      return { enabled: true, visible: false, preview: null };
    }
    const preview = computeJumpPreview(charge.power, charge.holdMs);
    return { enabled: true, visible: !!(preview && !preview.shortHop), preview };
  }

  function getAssistFrame() {
    const a = getAssistState();
    if (!a.visible || !a.preview) return null;
    const p = a.preview;
    return {
      points: p.points,
      end: { x: p.endX, y: p.endY, footY: p.endTopY },
      onTarget: p.onTarget,
      power: p.power,
      clock: state.clock,
    };
  }

  function startJump({ power, holdMs, shortHop }) {
    const cur = platforms[currentIndex];
    const target = platforms[targetIndex];
    if (!cur || !target) {
      setMode('idle');
      return;
    }

    if (shortHop) {
      jump = {
        shortHop: true,
        startX: player.x,
        startY: player.y,
        endX: player.x,
        endY: player.y,
        dir: target.dir,
        power,
        holdMs,
        t: 0,
        duration: 0.3,
        arc: SHORT_HOP_ARC,
        targetIndex,
        target,
        startTopY: cur.topY ?? BLOCK_TOP,
        endTopY: cur.topY ?? BLOCK_TOP,
      };
      setMode('jumping');
      sfx('playJump', power);
      return;
    }

    // Share the predicted endpoint and arc exactly. Flight needs no samples.
    const { dirX, dirY, endX, endY, jumpDist, startTopY, endTopY, arc } =
      computeJumpPreview(power, holdMs, false);
    const duration = JUMP_BASE_TIME + JUMP_TIME_RANGE * power;

    jump = {
      shortHop: false,
      startX: player.x,
      startY: player.y,
      endX,
      endY,
      aimX: dirX,
      aimY: dirY,
      jumpDist,
      dir: target.dir,
      power,
      holdMs,
      t: 0,
      duration,
      arc,
      targetIndex,
      target,
      startTopY,
      endTopY,
    };
    setMode('jumping');
    sfx('playJump', power);
  }

  // Top-face support extent along a ground direction, in game px.
  function footprintExtentPx(block, ux, uy) {
    if (!block || !(block.r > 0)) return 0;
    if (block.shape === 'cylinder') {
      return 1 / Math.max(1e-6, Math.hypot(ux / block.r, uy / (block.r * 0.5)));
    }
    return 1 / Math.max(1e-6, Math.abs(ux) / block.r + Math.abs(uy) / (block.r * 0.5));
  }

  // Does the tilted pawn (a stack of discs along its lathe profile) cut into
  // an axis-aligned block rectangle in the (s, height) plane? s is the jump
  // axis, positive toward the target; the pawn leans backward: axis direction
  // in (s, y) is (-sinθ, +cosθ). Returns true on any overlap.
  function fallDiscHitsRect(sFoot, yFoot, theta, rect) {
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let i = 0; i < FALL_PROFILE.length; i++) {
      const h = FALL_PROFILE[i][0];
      const rad = FALL_PROFILE[i][1];
      const ax = sFoot - h * sinT;
      const ay = yFoot + h * cosT;
      for (let k = -2; k <= 2; k++) {
        const t = k / 2;
        const px = ax + t * rad * cosT;
        const py = ay + t * rad * sinT;
        if (px > rect.s0 + 0.002 && px < rect.s1 - 0.002 && py > 0.004 && py < rect.y1 - 0.002) {
          return true;
        }
      }
    }
    return false;
  }

  // Short miss: topple BACKWARD along -aim (toward the previous block).
  // The true landing point q may be too close to either block for the body to
  // lie freely. Search the foot position (drift is backward only, clamped to
  // clear the current block) and the maximum rest tilt whose whole fall path
  // is collision-free against both blocks in the side-view disc model.
  //   - gap / geometry allows 90° → flat backward fall on the paper;
  //   - otherwise → lean back against the current block ("lean"), head above
  //     its top or against its far face, never inside.
  function solveShortFall(cur, target, aimX, aimY, qS3, startTopY) {
    const eCur = footprintExtentPx(cur, aimX, aimY) * KM;
    const eTgt = footprintExtentPx(target, aimX, aimY) * KM;
    const sT = ((target.x - cur.x) * aimX + (target.y - cur.y) * aimY) * KM;
    const curRect = { s0: -eCur, s1: eCur, y1: cur.topY ?? BLOCK_TOP };
    const tgtRect = { s0: sT - eTgt, s1: sT + eTgt, y1: target.topY ?? BLOCK_TOP };
    // Start point: never let the upright body be embedded in the current
    // block's far face if the landing point was extremely short.
    const fMin = eCur + FALL_PAWN_R + 0.02;
    const qStart = Math.max(qS3, fMin);
    const EASES = 8;
    let best = null;
    for (let i = 0; i <= 14; i++) {
      const f = qStart - (qStart - fMin) * (i / 14);
      let foundDeg = -1;
      for (let deg = 90; deg >= 8; deg -= 0.5) {
        let ok = true;
        for (let k = 0; k <= EASES; k++) {
          const p = k / EASES;
          const e = 1 - Math.pow(1 - p, 3);
          const sAt = qStart + (f - qStart) * e;
          const th = (deg * Math.PI) / 180 * Math.pow(p, 1.35);
          const yAt = FALL_LIFT_R * Math.sin(th) + startTopY * Math.pow(1 - p, 1.5);
          if (fallDiscHitsRect(sAt, yAt, th, curRect) || fallDiscHitsRect(sAt, yAt, th, tgtRect)) {
            ok = false;
            break;
          }
        }
        if (ok) { foundDeg = deg; break; }
      }
      if (foundDeg >= 0) {
        const cand = { f, deg: foundDeg };
        if (
          !best ||
          cand.deg > best.deg + 0.25 ||
          (Math.abs(cand.deg - best.deg) <= 0.25 && Math.abs(cand.f - qS3) < Math.abs(best.f - qS3) - 0.01)
        ) {
          best = cand;
        }
      }
    }
    if (!best) best = { f: fMin, deg: 8 }; // extremely tight wedge: stay nearly upright, clear current face
    const floorTilt = (best.deg * Math.PI) / 180;
    const floorKind = best.deg >= 89.5 ? 'flat' : 'lean';

    // When a floor fall would be stopped early (or wedged) by the previous
    // block, let the backward momentum carry the pawn ONTO the previous
    // block's top: it falls back, catches the far edge and ends lying across
    // the block top, still pointing along -aim. This is the natural "fell
    // back onto the step behind me" resolution, and is guaranteed clear of
    // both blocks by the same disc-stack path check.
    if (floorTilt < 1.0) {
      const topS = Math.max(-eCur + 0.08, eCur - 0.04);
      const topFootY = (cur.topY ?? BLOCK_TOP) + FALL_LIFT_R;
      const inOut = (p) => 0.5 - 0.5 * Math.cos(Math.PI * p);
      const arcs = [0.14, 0.24, 0.36, 0.48];
      for (let ai = 0; ai < arcs.length; ai++) {
        const arc = arcs[ai];
        let clear = true;
        for (let k = 0; k <= 16; k++) {
          const p = k / 16;
          const e = inOut(p);
          const sAt = qStart + (topS - qStart) * e;
          const th = (Math.PI / 2) * e;
          const yAt = startTopY + (topFootY - startTopY) * e + arc * Math.sin(Math.PI * p);
          if (fallDiscHitsRect(sAt, yAt, th, curRect) || fallDiscHitsRect(sAt, yAt, th, tgtRect)) {
            clear = false;
            break;
          }
        }
        if (clear) {
          return {
            qStart,
            restS: topS,
            restTilt: Math.PI / 2,
            restKind: 'top',
            topArc: arc,
            restFootY: topFootY,
            floorTilt,
          };
        }
      }
    }
    return {
      qStart,
      restS: best.f,
      restTilt: floorTilt,
      restKind: floorKind,
      topArc: 0,
      restFootY: null,
      floorTilt,
    };
  }

  function startFall(j) {
    state.combo = 0;
    const cur = platforms[currentIndex];
    const target = j.target;
    const aimX = j.aimX ?? 0;
    const aimY = j.aimY ?? 0;
    const signed = (j.endX - target.x) * aimX + (j.endY - target.y) * aimY;
    const overshoot = signed > 0;
    const startTopY = target.topY ?? BLOCK_TOP;

    if (overshoot) {
      // Overshoot (both forward directions): topple FORWARD along +aim,
      // continuing beyond the target in the direction of the jump.
      const drift = rand(26, 34);
      const x0 = j.endX;
      const y0 = j.endY;
      fall = {
        kind: 'over',
        restKind: 'flat',
        restTilt: Math.PI / 2,
        x0,
        y0,
        restX: x0 + aimX * drift,
        restY: y0 + aimY * drift,
        x: x0,
        y: y0,
        t: 0,
        tipX: aimX,
        tipY: aimY,
        drift,
        startS: 0,
        restS: 0,
        startTopY,
        curTop: cur ? (cur.topY ?? BLOCK_TOP) : BLOCK_TOP,
        dir: j.dir,
        targetR: target.r,
        impact: false,
      };
    } else {
      // Short of the target (both forward directions): topple BACKWARD along
      // -aim (toward the way we came), with collision-safe drift / lean.
      const qS3 = cur ? ((j.endX - cur.x) * aimX + (j.endY - cur.y) * aimY) * KM : 0;
      const solved = solveShortFall(cur, target, aimX, aimY, qS3, startTopY);
      const c = cur || { x: 0, y: 0 };
      const x0 = c.x + aimX * (solved.qStart / KM);
      const y0 = c.y + aimY * (solved.qStart / KM);
      const restX = c.x + aimX * (solved.restS / KM);
      const restY = c.y + aimY * (solved.restS / KM);
      fall = {
        kind: 'short',
        restKind: solved.restKind,
        restTilt: solved.restTilt,
        topArc: solved.topArc || 0,
        restFootY: solved.restFootY,
        x0,
        y0,
        restX,
        restY,
        x: x0,
        y: y0,
        t: 0,
        tipX: -aimX,
        tipY: -aimY,
        drift: solved.qStart - solved.restS,
        startS: solved.qStart,
        restS: solved.restS,
        startTopY,
        curTop: cur ? (cur.topY ?? BLOCK_TOP) : BLOCK_TOP,
        dir: j.dir,
        targetR: target.r,
        impact: false,
      };
    }
    jump = null;
    setMode('falling');
    if (scene && !sceneFailed) scene.triggerFail({ x: j.endX, y: j.endY });
    sfx('playFail');
    haptic(16);
  }

  function resolveJump() {
    const j = jump;
    if (!j) return;
    jump = null;
    const cur = platforms[currentIndex];
    const target = j.target;

    if (j.shortHop && cur) {
      // A tap is a safe in-place hop: stay exactly where the pawn already is.
      player.x = j.startX;
      player.y = j.startY;
      landT = 0;
      setMode('idle');
      if (scene && !sceneFailed) scene.triggerHop({ x: player.x, y: player.y, r: cur.r, topY: cur.topY });
      sfx('playLand', { power: j.power, perfect: false });
      return;
    }

    const dx = j.endX - target.x;
    const dy = j.endY - target.y;
    const dist = Math.hypot(dx, dy);

    const onTarget = isOnTargetPoint(j.endX, j.endY, target);

    if (!onTarget) {
      startFall(j);
      return;
    }

    const perfect = dist <= PERFECT_RADIUS_FACTOR * target.r;
    // Preserve the true landing point — never magnetise to the block centre.
    // Near-on and far-on landings stay visibly off-centre, and the next jump
    // starts from here, so the pawn's position becomes part of the challenge.
    player.x = j.endX;
    player.y = j.endY;
    landT = 0;

    // Advance the world.
    currentIndex = targetIndex;
    while (currentIndex > 4) {
      platforms.shift();
      currentIndex -= 1;
    }
    state.jumpCount += 1;

    // Score: perfect replaces the base +1; specials add on top.
    let tag = null;
    let total = 0;
    if (perfect) {
      state.combo = Math.min(COMBO_CAP, state.combo + 1);
      state.perfectCount += 1;
      state.maxCombo = Math.max(state.maxCombo, state.combo);
      total += 2 * state.combo;
      tag = state.combo > 1 ? `完美 ×${state.combo}` : '完美';
    } else {
      state.combo = 0;
      total += 1;
    }

    if (target.special) {
      const info = SPECIALS[target.special];
      total += info.bonus;
      tag = tag ? `${tag} · ${info.name}` : info.name;
    }

    state.score += total;
    if (state.score > state.best) {
      state.best = state.score;
      writeStore(STORAGE.best, state.best);
    }

    // New target for the next jump.
    const newNext = generateNext(platforms[currentIndex]);
    platforms.push(newNext);
    targetIndex = platforms.length - 1;

    updateHud(true);
    setMode('idle');

    // Effects + sound.
    if (scene && !sceneFailed) {
      scene.triggerLanding({
        x: player.x,
        y: player.y,
        r: target.r,
        perfect,
        special: target.special,
        gain: total,
        tag,
        topY: target.topY,
      });
    }
    sfx('playLand', { power: j.power, perfect });
    if (perfect) sfx('playPerfect', state.combo);
    if (target.special) sfx('playSpecial', target.special);
    haptic(perfect ? [7, 22, 9] : 7);
  }

  /* ============================================================
   *  Update / frame
   * ============================================================ */

  function update(dt) {
    if (!(dt > 0)) return;
    if (state.mode === 'paused') return;

    state.clock += dt;
    landT = Math.min(1, landT + dt);

    if (state.mode === 'charging') {
      updateChargeState();
    } else if (state.mode === 'jumping' && jump) {
      jump.t += dt;
      if (jump.t >= jump.duration) resolveJump();
    } else if (state.mode === 'falling' && fall) {
      fall.t += dt;
      if (!fall.impact && fall.t >= FALL_TIME * FALL_IMPACT_AT) {
        fall.impact = true;
        // Dust, paper ring and a tiny settle-shake where the body meets paper
        // (or the top of the previous block for a short fall that lands on it).
        const impactTop = fall.restKind === 'top' ? (fall.curTop ?? 0) : 0;
        if (scene && !sceneFailed) scene.triggerFallImpact({ x: fall.restX, y: fall.restY, topY: impactTop });
        if (fall.kind === 'over' || fall.restKind === 'top') haptic(10);
      }
      if (fall.t >= FALL_TIME) finishRun();
    }

    if (scene && !sceneFailed) {
      const snapshot = getSceneFrame();
      scene.update(snapshot, dt);
      return snapshot;
    }
  }

  function getPlayerPose() {
    const mode = state.mode === 'paused' ? state.pausedFrom || 'idle' : state.mode;
    const curP = platforms[currentIndex];
    let curTop = curP ? (curP.topY ?? BLOCK_TOP) : BLOCK_TOP;
    let x = player.x;
    let y = player.y;
    let footY = curTop;
    let air = 0;
    let tilt = 0;
    let rot = 0;
    let sx = 1;
    let sy = 1;
    let fallTilt;
    let fallTipX;
    let fallTipY;
    let fallKind = null;
    let fallRest = null;

    if (fall && (mode === 'falling' || mode === 'gameover')) {
      // A real topple, parameterised on the game clock (frame-exact in QA).
      // theta: upright → 90°, slow at first then accelerating.
      // footY: start at the intended top plane, then drop and settle so the
      // lying body's lowest point stays at/above the floor (no floor clipping).
      // tip direction: forward for overshoots, sideways away from target for
      // short misses (never through a block or into a too-narrow gap).
      const p = clamp(fall.t / FALL_TIME, 0, 1);
      if (fall.restKind === 'top') {
        // Short fall carried back onto the previous block's top: a smooth
        // backward arc (up over the far edge, then lying across the top).
        const e = 0.5 - 0.5 * Math.cos(Math.PI * p);
        x = fall.x0 + (fall.restX - fall.x0) * e;
        y = fall.y0 + (fall.restY - fall.y0) * e;
        const theta = (Math.PI / 2) * e;
        footY = fall.startTopY + (fall.restFootY - fall.startTopY) * e + fall.topArc * Math.sin(Math.PI * p);
        fallTilt = theta;
        fallTipX = fall.tipX;
        fallTipY = fall.tipY;
        fallKind = fall.kind;
        fallRest = 'top';
        air = (footY - curTop) / AIR_SCALE;
      } else {
        const driftE = 1 - Math.pow(1 - p, 3);
        x = fall.x0 + (fall.restX - fall.x0) * driftE;
        y = fall.y0 + (fall.restY - fall.y0) * driftE;
        const theta = fall.restTilt * Math.pow(p, 1.35);
        const lift = FALL_LIFT_R * Math.sin(theta) + fall.startTopY * Math.pow(1 - p, 1.5);
        footY = lift;
        fallTilt = theta;
        fallTipX = fall.tipX;
        fallTipY = fall.tipY;
        fallKind = fall.kind;
        fallRest = fall.restKind;
        air = (footY - curTop) / AIR_SCALE;
      }
    } else if (mode === 'jumping' && jump) {
      const p = clamp(jump.t / jump.duration, 0, 1);
      x = lerp(jump.startX, jump.endX, p);
      y = lerp(jump.startY, jump.endY, p);
      const sTop = jump.startTopY ?? curTop;
      const eTop = jump.endTopY ?? sTop;
      footY = lerp(sTop, eTop, p) + jump.arc * AIR_SCALE * 4 * p * (1 - p);
      air = (footY - curTop) / AIR_SCALE;
      tilt = jump.shortHop ? 0 : jump.dir * 0.13 * Math.sin(Math.PI * Math.min(1, p * 1.1));
      if (!jump.shortHop) {
        if (p < 0.16) {
          const kk = p / 0.16;
          sx = lerp(0.92, 1, kk);
          sy = lerp(1.1, 1, kk);
        }
      } else if (p < 0.2) {
        const kk = p / 0.2;
        sx = lerp(0.95, 1, kk);
        sy = lerp(1.07, 1, kk);
      }
    } else if (mode === 'charging') {
      const p = charge.power;
      sx = 1 + 0.24 * p;
      sy = 1 - 0.34 * p;
      x += Math.sin(state.clock * 58) * 0.6 * p;
    } else {
      // idle / menu
      if (landT < 0.36 && landT >= 0) {
        const kk = landT;
        sy = 1 - 0.23 * Math.exp(-kk * 10) * Math.cos(kk * 26);
        sx = 1 + (1 - sy) * 0.82;
      } else {
        sy = 1 + 0.007 * Math.sin(state.clock * 1.7);
      }
    }

    return {
      x,
      y,
      air,
      footY,
      tilt,
      rot,
      sx,
      sy,
      fallTilt,
      fallTipX,
      fallTipY,
      fallKind,
      fallRest,
    };
  }

  function getSceneFrame() {
    const effMode = state.mode === 'paused' ? state.pausedFrom || 'idle' : state.mode;
    return {
      clock: state.clock,
      mode: effMode,
      platforms,
      currentIndex,
      targetIndex,
      player: getPlayerPose(),
      chargePower: charge.power,
      assist: getAssistFrame(),
    };
  }

  function render(snapshot) {
    if (!scene || sceneFailed) return;
    scene.render(snapshot || getSceneFrame());
  }

  function advanceTime(ms) {
    state.manual = true;
    let remaining = clamp(Number(ms) || 0, 0, 30000);
    const step = 1000 / 60;
    while (remaining > 1e-6) {
      const take = Math.min(step, remaining);
      update(take / 1000);
      remaining -= take;
    }
    render();
  }

  /* ============================================================
   *  Input events
   * ============================================================ */

  function isUiTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return !!target.closest('button, a, input, textarea, select, [role="button"], .screen');
  }

  function isControlTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return !!target.closest('button, a, input, textarea, select, [role="button"]');
  }

  function isEditableTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return !!target.closest('input, textarea, select, [contenteditable="true"]');
  }

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (isUiTarget(e.target)) return;
    if (performance.now() < state.pointerGuardUntil) return;
    if (state.mode !== 'idle' || inputSource !== null) return;
    unlockAudio();
    if (e.cancelable) e.preventDefault();
    activePointerId = e.pointerId;
    inputSource = 'pointer';
    beginCharge('pointer', e.pointerId, e);
  }

  function onPointerUp(e) {
    if (inputSource !== 'pointer' || e.pointerId !== activePointerId) return;
    if (state.mode === 'charging') {
      if (e.cancelable) e.preventDefault();
      releaseCharge(e);
    } else {
      activePointerId = null;
      inputSource = null;
      charge.active = false;
    }
  }

  function onPointerCancel(e) {
    if (inputSource !== 'pointer' || e.pointerId !== activePointerId) return;
    if (state.mode === 'charging') cancelCharge();
    activePointerId = null;
    inputSource = null;
  }

  function onKeyDown(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key;
    const isSpace = key === ' ' || key === 'Spacebar' || e.code === 'Space';
    const control = isControlTarget(e.target);

    // Leaderboard overlay owns the keyboard while open: Esc closes, typing /
    // Enter in the ID form stays native, game shortcuts (Space/R/P/M/F) are off.
    if (board.open) {
      if (key === 'Escape') {
        e.preventDefault();
        closeBoard();
      }
      return;
    }
    if (isEditableTarget(e.target)) return;

    if (isSpace) {
      if (e.repeat) {
        if (!control) e.preventDefault();
        return;
      }
      if (control) return; // let the button activate natively
      if (suppressSpaceUntilUp) {
        e.preventDefault();
        return;
      }
      if (state.mode === 'menu') {
        e.preventDefault();
        startRun();
        suppressSpaceUntilUp = true;
        return;
      }
      if (state.mode === 'gameover') {
        e.preventDefault();
        if (state.clock >= state.overReadyAt) startRun();
        suppressSpaceUntilUp = true;
        return;
      }
      if (state.mode === 'idle' && inputSource === null) {
        e.preventDefault();
        unlockAudio();
        spaceHeld = true;
        beginCharge('keyboard', null, e);
        return;
      }
      e.preventDefault();
      return;
    }

    if (key === 'Enter') {
      if (e.repeat || control) return;
      if (state.mode === 'menu') {
        e.preventDefault();
        startRun();
      } else if (state.mode === 'gameover') {
        e.preventDefault();
        if (state.clock >= state.overReadyAt) startRun();
      } else if (state.mode === 'paused') {
        e.preventDefault();
        resumeGame();
      }
      return;
    }

    if (key === 'r' || key === 'R') {
      if (e.repeat) return;
      if (state.mode === 'gameover') {
        if (state.clock >= state.overReadyAt) {
          e.preventDefault();
          startRun();
        }
      } else if (state.mode === 'paused') {
        e.preventDefault();
        startRun();
      }
      return;
    }

    if (key === 'p' || key === 'P') {
      if (e.repeat) return;
      togglePause();
      return;
    }

    if (key === 'm' || key === 'M') {
      if (e.repeat) return;
      unlockAudio();
      toggleMute();
      return;
    }

    if (key === 'f' || key === 'F') {
      if (e.repeat) return;
      e.preventDefault();
      toggleFullscreen();
      return;
    }

    if (key === 'Escape') {
      if (state.mode === 'paused') {
        e.preventDefault();
        resumeGame();
      }
      return;
    }
  }

  function onKeyUp(e) {
    if (board.open) return;
    const isSpace = e.key === ' ' || e.key === 'Spacebar' || e.code === 'Space';
    if (!isSpace) return;
    if (suppressSpaceUntilUp) {
      suppressSpaceUntilUp = false;
      spaceHeld = false;
      return;
    }
    if (inputSource === 'keyboard' && state.mode === 'charging') {
      if (e.cancelable) e.preventDefault();
      releaseCharge(e);
    }
    spaceHeld = false;
  }

  function onWindowBlur() {
    const wasKeyboard = charge.source === 'keyboard' || inputSource === 'keyboard';
    if (state.mode === 'charging' || charge.active) {
      cancelCharge();
      if (wasKeyboard) suppressSpaceUntilUp = true;
    }
    spaceHeld = false;
  }

  function onVisibilityChange() {
    if (!document.hidden) {
      if (state.mode !== 'charging') {
        suppressSpaceUntilUp = false;
        spaceHeld = false;
      }
      return;
    }
    const wasKeyboard = inputSource === 'keyboard';
    if (['idle', 'charging', 'jumping'].includes(state.mode)) {
      pauseGame(true);
    }
    spaceHeld = false;
    if (wasKeyboard) suppressSpaceUntilUp = true;
  }

  /* ============================================================
   *  Fullscreen
   * ============================================================ */

  function supportsFullscreen() {
    const el = document.documentElement;
    return !!(el.requestFullscreen || el.webkitRequestFullscreen);
  }

  function syncFullscreenUi() {
    if (!dom.btnFullscreen) return;
    if (!supportsFullscreen()) {
      dom.btnFullscreen.hidden = true;
      return;
    }
    const active = !!(document.fullscreenElement || document.webkitFullscreenElement);
    dom.btnFullscreen.dataset.active = String(active);
    dom.btnFullscreen.setAttribute('aria-pressed', String(active));
    dom.btnFullscreen.setAttribute('aria-label', active ? '退出全屏' : '全屏');
  }

  async function toggleFullscreen() {
    try {
      const el = document.documentElement;
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      }
    } catch {
      /* denied or unsupported — stay silent */
    }
    syncFullscreenUi();
  }

  function onFullscreenChange() {
    syncFullscreenUi();
    resize();
  }

  /* ============================================================
   *  Resize / events
   * ============================================================ */

  function resize() {
    if (scene && !sceneFailed) {
      scene.resize(
        window.innerWidth || document.documentElement.clientWidth || 390,
        window.innerHeight || document.documentElement.clientHeight || 844,
        window.devicePixelRatio || 1
      );
    }
  }

  function wireButton(el, fn) {
    if (!el) return;
    el.addEventListener('click', (e) => {
      try {
        el.blur();
      } catch {
        /* ignore */
      }
      fn(e);
    });
  }

  function bindEvents() {
    window.addEventListener('pointerdown', onPointerDown, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    // Selection / drag / long-press-callout guards. Mobile long press is the
    // charge input, so the browser must never start a text/canvas selection or
    // show a context/callout sheet; the leaderboard ID input remains editable.
    document.addEventListener('selectstart', (e) => {
      if (!isEditableTarget(e.target)) e.preventDefault();
    });
    document.addEventListener('dragstart', (e) => {
      if (!isEditableTarget(e.target)) e.preventDefault();
    });
    document.addEventListener('contextmenu', (e) => {
      if (!isEditableTarget(e.target)) e.preventDefault();
    });
    if (dom.canvas) {
      // Non-passive touch guards on the game surface: pointerdown.preventDefault
      // alone does not suppress the native long-press gesture on mobile.
      for (const type of ['touchstart', 'touchmove']) {
        dom.canvas.addEventListener(type, (e) => {
          if (e.cancelable) e.preventDefault();
        }, { passive: false });
      }
    }

    wireButton(dom.btnStart, () => startRun());
    wireButton(dom.btnRetry, () => {
      if (state.mode === 'gameover' && state.clock < state.overReadyAt) return;
      startRun();
    });
    wireButton(dom.btnResume, () => resumeGame());
    wireButton(dom.btnRestart, () => startRun());
    wireButton(dom.btnHome, () => goHome());
    wireButton(dom.btnHomePause, () => goHome());
    wireButton(dom.btnSound, () => {
      unlockAudio();
      toggleMute();
    });
    wireButton(dom.btnPause, () => {
      unlockAudio();
      togglePause();
    });
    wireButton(dom.btnFullscreen, () => {
      unlockAudio();
      sfx('playUi', 'click');
      toggleFullscreen();
    });
    wireButton(dom.btnAssist, () => {
      unlockAudio();
      toggleAssist();
    });
    wireButton(dom.btnBoardOpen, () => openBoard('menu'));
    wireButton(dom.btnBoardJoin, () => openBoard('gameover'));
    wireButton(dom.btnBoardClose, () => closeBoard());
    wireButton(dom.btnBoardBack, () => closeBoard());
    wireButton(dom.boardRetry, () => {
      if (!board.loading && !board.submitting) void loadBoardView();
    });
    if (dom.boardForm) dom.boardForm.addEventListener('submit', onBoardSubmit);
    if (dom.boardId) dom.boardId.addEventListener('input', onBoardIdInput);
    if (dom.screenBoard) {
      dom.screenBoard.addEventListener('click', (e) => {
        if (e.target === dom.screenBoard) closeBoard();
      });
    }
  }

  /* ============================================================
   *  Test hooks
   * ============================================================ */

  function screenOf(gx, gy, y) {
    if (scene && !sceneFailed) return scene.project(gx, gy, y);
    return { x: 0, y: 0 };
  }

  function renderGameToText() {
    const cur = platforms[currentIndex];
    const target = platforms[targetIndex];
    const pose = getPlayerPose();
    const cur3 = cur ? screenOf(cur.x, cur.y, cur.topY ?? BLOCK_TOP) : null;
    const tgt3 = target ? screenOf(target.x, target.y, target.topY ?? BLOCK_TOP) : null;
    const foot = screenOf(pose.x, pose.y, pose.footY);
    const holds = target ? computeHolds(player, target) : null;
    // Fall/pose body axis: true head position (world game px + 3D height) and
    // the topple direction, so tests can verify all four fall directions and
    // collision clearance independently of the animation internals.
    const poseTilt = typeof pose.fallTilt === 'number' ? pose.fallTilt : 0;
    const poseTipX = typeof pose.fallTipX === 'number' ? pose.fallTipX : 0;
    const poseTipY = typeof pose.fallTipY === 'number' ? pose.fallTipY : 0;
    const headSpanGame = (FALL_PAWN_LEN * Math.sin(poseTilt)) / KM;
    const headWorldX = pose.x + poseTipX * headSpanGame;
    const headWorldY = pose.y + poseTipY * headSpanGame;
    const headY = pose.footY + FALL_PAWN_LEN * Math.cos(poseTilt);

    const payload = {
      coordinateSystem: 'CSS pixels; origin top-left; +x right; +y down',
      mode: state.mode,
      score: state.score,
      best: state.best,
      combo: state.combo,
      perfectCount: state.perfectCount,
      maxCombo: state.maxCombo,
      muted: state.muted,
      newRecord: state.newRecord,
      renderer: 'webgl',
      player: {
        x: r1(foot.x),
        y: r1(foot.y),
        air: r1(pose.air),
        footY: r2(pose.footY),
        worldX: r1(pose.x),
        worldY: r1(pose.y),
        headWorldX: r1(headWorldX),
        headWorldY: r1(headWorldY),
        headY: r2(headY),
        fallKind: pose.fallKind || null,
        fallRest: pose.fallRest || null,
        fallTilt: typeof pose.fallTilt === 'number' ? r2(pose.fallTilt) : null,
        fallTipX: r3(poseTipX),
        fallTipY: r3(poseTipY),
      },
      current: cur
        ? {
            x: r1(cur3.x),
            y: r1(cur3.y),
            r: r1(cur.r),
            shape: cur.shape,
            theme: cur.theme,
            special: cur.special,
            topY: r2(cur.topY ?? BLOCK_TOP),
            worldX: r1(cur.x),
            worldY: r1(cur.y),
          }
        : null,
      target: target
        ? {
            x: r1(tgt3.x),
            y: r1(tgt3.y),
            r: r1(target.r),
            shape: target.shape,
            theme: target.theme,
            special: target.special,
            band: target.band || null,
            small: !!target.small,
            difficulty: r3(target.difficulty || 0),
            distance: r1(target.distance),
            distanceFromPlayer: holds ? r1(holds.distanceFromPlayer) : null,
            gap: r1(target.gap || 0),
            topY: r2(target.topY ?? BLOCK_TOP),
            worldX: r1(target.x),
            worldY: r1(target.y),
            holdMs: holds
              ? {
                  min: r1(holds.min),
                  ideal: r1(holds.ideal),
                  perfectMin: r1(holds.perfectMin),
                  perfectMax: r1(holds.perfectMax),
                  max: r1(holds.max),
                }
              : null,
          }
        : null,
      charge: {
        active: state.mode === 'charging',
        power: r3(charge.power),
        holdMs: r1(charge.holdMs),
      },
      overlays: {
        start: !!(dom.screenStart && dom.screenStart.classList.contains('is-open')),
        pause: !!(dom.screenPause && dom.screenPause.classList.contains('is-open')),
        over: !!(dom.screenOver && dom.screenOver.classList.contains('is-open')),
        board: board.open,
      },
      board: {
        open: board.open,
        source: board.source,
        loading: board.loading,
        error: board.error || null,
        submitting: board.submitting,
        submitted: board.submitted ? { id: board.submitted.id, score: board.submitted.score, runScore: board.submitted.runScore, rank: board.submitted.rank } : null,
        entries: board.entries.map((e) => ({ id: e.id, score: e.score })),
        total: board.entries.length,
        formVisible: !!(board.open && board.source === 'gameover'),
        inputValue: dom.boardId ? dom.boardId.value : '',
        inputDisabled: dom.boardId ? dom.boardId.disabled : null,
        status: board.statusText,
        statusTone: board.statusTone,
        stateText: dom.boardState ? (dom.boardState.hidden ? '' : dom.boardState.textContent || '') : '',
        joinLabel: dom.btnBoardJoin ? dom.btnBoardJoin.dataset.label || null : null,
        joinAria: dom.btnBoardJoin ? dom.btnBoardJoin.getAttribute('aria-label') : null,
      },
      fullscreen: !!(document.fullscreenElement || document.webkitFullscreenElement),
      assist: (() => {
        const a = getAssistState();
        const p = a.preview;
        return {
          mode: state.assist,
          enabled: a.enabled,
          visible: a.visible,
          shortHop: p ? p.shortHop : null,
          power: p ? r3(p.power) : r3(charge.power),
          holdMs: r1(charge.holdMs),
          onTarget: p ? p.onTarget : null,
          distance: p ? r1(p.jumpDist) : null,
          arc: p ? r2(p.arc) : null,
          endWorld: p ? { x: r1(p.endX), y: r1(p.endY) } : null,
          end: p ? (() => { const e = screenOf(p.endX, p.endY, p.endTopY); return { x: r1(e.x), y: r1(e.y) }; })() : null,
          pointCount: p ? p.points.length : 0,
          points: p && p.points.length ? p.points.map((q) => { const sp = screenOf(q.x, q.y, q.footY); return { x: r1(sp.x), y: r1(sp.y), footY: r2(q.footY) }; }) : [],
        };
      })(),
      rules: {
        shortTapMs: SHORT_TAP_MS,
        perfectReplacesBase: true,
        comboCap: COMBO_CAP,
        comboBonusPerStep: 2,
        musicBonus: SPECIALS.music.bonus,
        sunBonus: SPECIALS.sun.bonus,
        maxHoldMs: MAX_HOLD_MS,
        jumpMin: JUMP_MIN,
        jumpRange: JUMP_RANGE,
        landTolBox: LAND_TOL_BOX,
        landTolCylinder: LAND_TOL_CYL,
        perfectRadiusFactor: PERFECT_RADIUS_FACTOR,
        difficultyRampJumps: DIFFICULTY_RAMP_JUMPS,
        bands: BAND_RANGES,
        maxCenterDistance: MAX_CENTER_DISTANCE,
        minGap: MIN_GAP,
        landingPreserved: true,
        fallTime: FALL_TIME,
        fallLiftRadius: FALL_LIFT_R,
        fallPawnLength: r3(FALL_PAWN_LEN),
        fallPawnRadius: FALL_PAWN_R,
        heightRanges: HEIGHT_RANGES,
        initialCurrentTop: INITIAL_CURRENT_TOP,
        initialTargetTop: INITIAL_TARGET_TOP,
      },
    };
    return JSON.stringify(payload);
  }

  /* ============================================================
   *  Boot
   * ============================================================ */

  function showFallback() {
    sceneFailed = true;
    const box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.textContent = '请开启 WebGL 后重新打开页面';
    Object.assign(box.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '99',
      display: 'grid',
      placeItems: 'center',
      background: '#F2EDE3',
      color: '#1E1F22',
      fontFamily: '"Songti SC", "STSong", serif',
      fontSize: '20px',
      letterSpacing: '.12em',
    });
    (dom.app || document.body).appendChild(box);
    if (dom.screenStart) setScreen(dom.screenStart, false);
    if (dom.hud) dom.hud.style.display = 'none';
  }

  function frame(now) {
    window.requestAnimationFrame(frame);
    if (state.manual) {
      lastFrameTs = now;
      return;
    }
    if (!lastFrameTs) lastFrameTs = now;
    let dt = (now - lastFrameTs) / 1000;
    lastFrameTs = now;
    if (!Number.isFinite(dt) || dt < 0) dt = 0;
    dt = Math.min(dt, 0.05);
    if (state.mode === 'paused' && !scene.snapNext && !scene.lastFrame?.assist) return;
    render(dt > 0 ? update(dt) : null);
  }

  function init() {
    setupAudio();
    syncSoundUi();
    syncAssistUi();
    syncFullscreenUi();
    buildInitialScene();
    scene = new window.JumpScene(dom.canvas);
    if (scene.failed) {
      showFallback();
      return;
    }
    resize();
    resetRun({ snap: true });
    setMode('menu');
    setScreen(dom.screenStart, true);
    setScreen(dom.screenPause, false);
    setScreen(dom.screenOver, false);
    setScreen(dom.screenBoard, false);
    syncBoardJoinButton();
    updateHud();
    bindEvents();

    window.advanceTime = advanceTime;
    window.render_game_to_text = renderGameToText;
    window.__jumpScene = scene;

    // Paint the menu still life immediately, before the first rAF tick.
    render(update(0.0001));

    lastFrameTs = performance.now();
    window.requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
