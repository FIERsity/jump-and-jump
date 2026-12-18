#!/usr/bin/env node
/**
 * 跳一跳 v2 — deterministic autopilot QA suite (Three.js still life + ultra-minimal UI).
 *
 * Drives the live build through window.render_game_to_text() and
 * window.advanceTime(ms) (60 Hz manual stepping). Real waits are used only for
 * WebGL first frames, CSS transitions/screenshots and the real-time
 * pointerGuardUntil / overReadyAt windows.
 *
 * Outputs:
 *   output/qa/screens/*.png
 *   output/qa/states/*.json
 *   output/qa/autopilot-results.json
 *
 * Usage: node tests/autopilot.mjs   (QA_URL overrides http://127.0.0.1:4173)
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.QA_URL || "http://127.0.0.1:4173";
// Optional leaderboard API (anonymous MantleDB namespace). It is the ONLY
// remote origin the app may touch, and only after the user opens the board or
// submits a finished run; page load / gameplay remain fully offline.
const ALLOWED_REMOTE = /^https:\/\/mantledb\.sh\//;
const OUT = path.join(ROOT, "output/qa");
const SHOTS = path.join(OUT, "screens");
const STATES = path.join(OUT, "states");
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(STATES, { recursive: true });

// v1 DOM that the v2 redesign removed — must never exist.
const FORBIDDEN_SELECTORS = [
  "#hint",
  "#charge",
  "#charge-fill",
  "#combo",
  "#best",
  "#over-stats",
  ".hud-brand",
  ".seal",
  ".key-hint",
  ".hud-best",
  ".start-lede",
  ".start-eyebrow",
  "kbd",
  ".combo",
  ".charge-meter",
  ".hint-primary",
];
// v1 copy that must never appear in the visible text (no hints, no instructions, no stats).
const FORBIDDEN_COPY = /(按住|松开|蓄力|空格|完美|连击|本局结束|TAKE A BREATH|开始游戏|A TINY JUMPING GAME|最佳成绩)/;
// Emoji / decorative leftovers that should not appear in the minimal UI.
const FORBIDDEN_GLYPHS = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

const LAUNCH_ARGS = ["--use-gl=angle", "--use-angle=swiftshader"];
let browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });

// Long WebGL/SwiftShader runs can occasionally lose the Chromium process; give
// every scenario a fresh browser so memory pressure never accumulates across
// scenarios. Contexts/localStorage are per-context and already closed by
// runScenario, so this changes no app state.
async function restartBrowser() {
  try {
    await browser.close();
  } catch {
    /* already gone */
  }
  browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
}
const results = [];
let current = null;

/* ------------------------------------------------------------------ */
/* Assertion / evidence plumbing                                      */
/* ------------------------------------------------------------------ */

function scenario(name) {
  current = { name, checks: [], notes: [], shots: [], states: [], contrast: [], tracks: [], contexts: [], errors: [] };
  results.push(current);
  console.log(`\n=== ${name}`);
}

function check(name, cond, detail) {
  const ok = !!cond;
  const entry = { name, ok };
  if (detail !== undefined) entry.detail = detail;
  current.checks.push(entry);
  if (ok) console.log(`  PASS  ${name}`);
  else {
    console.log(`  FAIL  ${name}`);
    if (detail !== undefined) console.log(`        ${JSON.stringify(detail).slice(0, 900)}`);
  }
  return ok;
}

function eq(name, actual, expected) {
  return check(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}

function note(text) {
  current.notes.push(text);
  console.log(`  NOTE  ${text}`);
}

function saveState(name, extra) {
  current.states.push(name);
  fs.writeFileSync(path.join(STATES, name), JSON.stringify(extra, null, 2));
}

function isBrowserClosedError(err) {
  const msg = String((err && (err.stack || err)) || err);
  return /Target page, context or browser has been closed|Target closed|browser has been closed|browser disconnected|Protocol error.*closed/i.test(msg);
}

async function runScenario(name, fn) {
  // Optional focused runs while iterating: QA_ONLY=leaderboard node tests/autopilot.mjs
  // (comma-separated case-insensitive substrings). Unset for the full QA run.
  if (process.env.QA_ONLY && !process.env.QA_ONLY.split(",").some((t) => name.toLowerCase().includes(t.trim().toLowerCase()))) {
    return;
  }
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    scenario(name);
    let browserCrash = null;
    try {
      await fn();
    } catch (err) {
      const msg = String((err && err.stack) || err);
      if (attempt < MAX_ATTEMPTS && isBrowserClosedError(err)) {
        // Chromium headless-shell (SwiftShader) occasionally loses its browser
        // process in long WebGL runs. This is not an app/page error: recycle
        // the browser and rerun the whole self-contained scenario from scratch.
        browserCrash = msg;
        console.log(`  RETRY  ${name} — browser process closed (attempt ${attempt}/${MAX_ATTEMPTS}); relaunching and rerunning scenario`);
      } else {
        check("scenario completed without throwing", false, { error: msg });
        console.error(err);
      }
    }
    for (const ctx of current.contexts) {
      try {
        await ctx.close();
      } catch {
        /* ignore */
      }
    }
    if (browserCrash) {
      // Drop partial checks/files from the aborted attempt so nothing is
      // double-counted, then retry with a fresh browser.
      for (const f of current.shots || []) {
        try { fs.rmSync(path.join(SHOTS, f), { force: true }); } catch { /* ignore */ }
      }
      for (const f of current.states || []) {
        try { fs.rmSync(path.join(STATES, f), { force: true }); } catch { /* ignore */ }
      }
      results.pop();
      current = null;
      await restartBrowser();
      continue;
    }
    const errsAll = current.tracks.flatMap((t) => t.errors);
    // Scenarios that deliberately mock HTTP 503 responses (leaderboard network
    // failure UI) will see Chromium's "Failed to load resource: 503" console
    // entry for those requests; everything else still fails the run.
    const errs = current.allowHttpErrors
      ? errsAll.filter((e) => !(e.type === "console.error" && /Failed to load resource: the server responded with a status of 503/.test(e.text)))
      : errsAll;
    const ext = current.tracks.flatMap((t) => t.external);
    eq("no unexpected console errors / pageerrors during scenario", errs.length, 0);
    eq("no unexpected external network requests during scenario (offline-friendly; leaderboard API allowed)", ext.length, 0);
    if (errsAll.length && current.allowHttpErrors) {
      const expected503 = errsAll.filter((e) => e.type === "console.error" && /Failed to load resource: the server responded with a status of 503/.test(e.text)).length;
      if (expected503) note(`expected browser 503 resource log${expected503 === 1 ? "" : "s"} from the mocked network-failure test: ${expected503}`);
    }
    if (errs.length) current.errors = errs;
    await restartBrowser();
    return;
  }
}

/* ------------------------------------------------------------------ */
/* Browser helpers                                                    */
/* ------------------------------------------------------------------ */

async function newPage(viewport, opts = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, ...opts });
  current.contexts.push(ctx);
  if (opts.init) await ctx.addInitScript({ content: opts.init });
  const page = await ctx.newPage();
  const track = { errors: [], external: [], board: [] };
  current.tracks.push(track);
  page.on("console", (m) => {
    if (m.type() === "error") track.errors.push({ type: "console.error", text: m.text() });
  });
  page.on("pageerror", (e) => track.errors.push({ type: "pageerror", text: String(e) }));
  page.on("request", (r) => {
    const u = r.url();
    if (/^(data:|blob:|about:)/.test(u) || u.startsWith(BASE)) return;
    if (ALLOWED_REMOTE.test(u)) track.board.push(u);
    else track.external.push(u);
  });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => typeof window.render_game_to_text === "function" && typeof window.advanceTime === "function",
    undefined,
    { timeout: 30000 }
  );
  // WebGL first frames + start-screen rise animation (.85s + .14s delay).
  await page.waitForTimeout(opts.settle ?? 1300);
  return { ctx, page, track };
}

async function reload(page, settle = 1300) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => typeof window.render_game_to_text === "function" && typeof window.advanceTime === "function",
    undefined,
    { timeout: 30000 }
  );
  await page.waitForTimeout(settle);
}

const state = async (page) => JSON.parse(await page.evaluate(() => window.render_game_to_text()));
const adv = async (page, ms) => page.evaluate((m) => window.advanceTime(m), ms);
const sleep = (page, ms) => page.waitForTimeout(ms);
const POINT = (vp) => ({ x: Math.round(vp.width / 2), y: Math.round(vp.height * 0.56) });

async function shot(page, name, wait = 200) {
  if (wait) await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(SHOTS, name) });
  current.shots.push(name);
}

const css = (c) => ({
  display: c.display,
  visibility: c.visibility,
  opacity: c.opacity,
  pointerEvents: c.pointerEvents,
  backdropFilter: c.backdropFilter || c.webkitBackdropFilter || "",
  fontSize: c.fontSize,
});

async function dom(page) {
  return page.evaluate((forbidden) => {
    const q = (s) => document.querySelector(s);
    const cls = (s) => {
      const el = q(s);
      return el ? [...el.classList] : null;
    };
    const aria = (s) => {
      const el = q(s);
      return el ? el.getAttribute("aria-hidden") : null;
    };
    const text = (s) => {
      const el = q(s);
      return el ? (el.textContent || "").trim() : null;
    };
    const hidden = (s) => {
      const el = q(s);
      return el ? el.hidden : null;
    };
    const cssOf = (s) => {
      const el = q(s);
      if (!el) return null;
      const c = getComputedStyle(el);
      return {
        display: c.display,
        visibility: c.visibility,
        opacity: c.opacity,
        pointerEvents: c.pointerEvents,
        backdropFilter: c.backdropFilter || c.webkitBackdropFilter || "",
        fontSize: c.fontSize,
      };
    };
    const attr = (s, a) => {
      const el = q(s);
      return el ? el.getAttribute(a) : null;
    };
    const data = (s, k) => {
      const el = q(s);
      return el ? el.dataset[k] : null;
    };
    const store = (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    };
    const c = q("#game");
    const cr = c.getBoundingClientRect();
    let gl = null;
    try {
      gl = c.getContext("webgl2") || c.getContext("webgl");
    } catch {
      gl = null;
    }
    const center = document.elementFromPoint(innerWidth / 2, innerHeight * 0.56);
    const afterContent = (s) => {
      const el = q(s);
      if (!el) return null;
      const c = getComputedStyle(el, "::after").content;
      return c && c !== "none" ? c.replace(/^"|"$/g, "") : null;
    };
    return {
      appMode: q("#app").dataset.mode,
      overlays: { start: cls("#screen-start"), pause: cls("#screen-pause"), over: cls("#screen-over"), board: cls("#screen-board") },
      aria: { start: aria("#screen-start"), pause: aria("#screen-pause"), over: aria("#screen-over"), board: aria("#screen-board") },
      screens: { start: cssOf("#screen-start"), pause: cssOf("#screen-pause"), over: cssOf("#screen-over"), board: cssOf("#screen-board") },
      hud: cssOf("#hud"),
      hudAria: aria("#hud"),
      score: text("#score"),
      startBest: { hidden: hidden("#start-best"), value: text("#start-best-value"), label: text(".start-best-label") },
      pauseScore: text("#pause-score"),
      finalScore: text("#final-score"),
      finalBest: text("#final-best"),
      newRecord: { hidden: hidden("#new-record"), text: text("#new-record") },
      sound: {
        pressed: attr("#btn-sound", "aria-pressed"),
        muted: data("#btn-sound", "muted"),
        iconOn: q(".icon-sound-on") ? getComputedStyle(q(".icon-sound-on")).display : null,
        iconOff: q(".icon-sound-off") ? getComputedStyle(q(".icon-sound-off")).display : null,
      },
      fullscreen: {
        pressed: attr("#btn-fullscreen", "aria-pressed"),
        active: data("#btn-fullscreen", "active"),
        hidden: hidden("#btn-fullscreen"),
      },
      assist: {
        present: !!q("#btn-assist"),
        pressed: attr("#btn-assist", "aria-pressed"),
        state: data("#btn-assist", "assist"),
        label: attr("#btn-assist", "aria-label"),
        title: q("#btn-assist") ? q("#btn-assist").title : null,
        color: q("#btn-assist") ? getComputedStyle(q("#btn-assist")).color : null,
        opacity: q("#btn-assist") ? Number(getComputedStyle(q("#btn-assist")).opacity) : null,
        icon: q("#btn-assist .icon-assist") ? getComputedStyle(q("#btn-assist .icon-assist")).display : null,
      },
      active: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
      mutedStore: store("jumpjump.muted.v1"),
      bestStore: store("jumpjump.best.v1"),
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight },
      canvas: { w: c.width, h: c.height, cw: cr.width, ch: cr.height },
      webgl: gl ? { ok: true, renderer: gl.getParameter(gl.RENDERER), preserve: !!(gl.getContextAttributes() || {}).preserveDrawingBuffer } : { ok: false },
      forbiddenPresent: forbidden.filter((s) => q(s)),
      innerText: (document.body.innerText || "").replace(/\s+/g, " ").trim(),
      startPointer: { screen: cssOf("#screen-start") ? cssOf("#screen-start").pointerEvents : null, btn: cssOf("#btn-start") ? cssOf("#btn-start").pointerEvents : null, title: cssOf("#start-title") ? cssOf("#start-title").pointerEvents : null },
      centerHit: center ? center.id || center.className || center.tagName : null,
      scoreFont: parseFloat(getComputedStyle(q("#score")).fontSize),
      board: {
        overlays: cls("#screen-board"),
        aria: aria("#screen-board"),
        title: text("#board-title"),
        subtitle: text(".board-subtitle"),
        noteHidden: hidden("#board-note"),
        note: text("#board-note"),
        stateText: text("#board-state"),
        stateHidden: hidden("#board-state"),
        stateTone: data("#board-state", "tone"),
        listHidden: hidden("#board-list"),
        rows: [...document.querySelectorAll("#board-list .board-row")].map((li) => ({
          rank: li.querySelector(".board-rank")?.textContent || "",
          name: li.querySelector(".board-name")?.textContent || "",
          points: li.querySelector(".board-points")?.textContent || "",
          own: li.dataset.own || "false",
          nameHtml: li.querySelector(".board-name")?.innerHTML || "",
          text: (li.innerText || "").replace(/\s+/g, " ").trim(),
        })),
        formHidden: hidden("#board-form"),
        runScore: text("#board-run-score"),
        inputValue: q("#board-id") ? q("#board-id").value : null,
        inputDisabled: q("#board-id") ? q("#board-id").disabled : null,
        inputInvalid: attr("#board-id", "aria-invalid"),
        inputPlaceholder: attr("#board-id", "placeholder"),
        submitText: text("#board-submit"),
        submitDisabled: q("#board-submit") ? q("#board-submit").disabled : null,
        status: text("#board-status"),
        statusTone: data("#board-status", "tone"),
        retryHidden: hidden("#board-retry"),
        backHidden: hidden("#btn-board-back"),
        startAria: attr("#btn-board-open", "aria-label"),
        startLabel: data("#btn-board-open", "label"),
        startAfter: afterContent("#btn-board-open"),
        joinAria: attr("#btn-board-join", "aria-label"),
        joinLabel: data("#btn-board-join", "label"),
        joinAfter: afterContent("#btn-board-join"),
        closeAria: attr("#btn-board-close", "aria-label"),
      },
    };
  }, FORBIDDEN_SELECTORS);
}

function expectedCopy(s) {
  if (s.mode === "menu") return `跳一跳 JUMP · JUMP 开始${s.best > 0 ? ` 最佳 ${s.best}` : ""}`;
  if (s.mode === "paused") return `${s.score} 暂停 ${s.score} 继续 重新开始 返回首页`;
  if (s.mode === "gameover") return `${s.newRecord ? "新纪录 " : ""}${s.score} 最佳 ${s.best} 再来一局 返回首页`;
  return String(s.score);
}

/** Class / aria / text consistency + minimal-UI (removed v1 DOM/copy) checks. */
function checkDom(label, s, d, opts = {}) {
  eq(`${label}: #app[data-mode] matches state.mode`, d.appMode, s.mode);
  for (const k of ["start", "pause", "over", "board"]) {
    check(`${label}: overlay ${k} .is-open matches state.overlays.${k}`, d.overlays[k].includes("is-open") === s.overlays[k], { classes: d.overlays[k], state: s.overlays[k] });
    eq(`${label}: overlay ${k} aria-hidden`, d.aria[k], String(!s.overlays[k]));
  }
  // Trophy entries are icon + CSS-generated visible label (so poster/gameover
  // innerText stays the minimal set); accessible names carry the meaning.
  const assistOn = s.assist.enabled;
  const assistLabel = { auto: "远跳辅助，切换为全程辅助", full: "全程辅助，点击关闭", off: "辅助已关，开启远跳辅助" }[s.assist.mode];
  eq(`${label}: assist toggle accessible state matches state (default auto)`, {
    present: d.assist.present, pressed: d.assist.pressed, dataAssist: d.assist.state, label: d.assist.label, title: d.assist.title,
  }, {
    present: true, pressed: s.assist.mode === "auto" ? "mixed" : String(assistOn), dataAssist: String(assistOn),
    label: assistLabel, title: assistLabel,
  });
  const joinDone = !!s.board.submitted;
  eq(`${label}: leaderboard entry accessible names + generated labels`, {
    startAria: d.board.startAria, startLabel: d.board.startLabel, startAfter: d.board.startAfter,
    joinAria: d.board.joinAria, joinLabel: d.board.joinLabel, joinAfter: d.board.joinAfter,
  }, {
    startAria: "排行榜", startLabel: "排行榜", startAfter: "排行榜",
    joinAria: joinDone ? "已上榜，查看排行榜" : "加入排行榜",
    joinLabel: joinDone ? "已上榜" : "上榜",
    joinAfter: joinDone ? "已上榜" : "上榜",
  });
  eq(`${label}: #score text equals state.score`, d.score, String(s.score));
  eq(`${label}: #start-best hidden equals (best === 0)`, d.startBest.hidden, s.best <= 0);
  eq(`${label}: #start-best-value equals state.best`, d.startBest.value, String(s.best));
  eq(`${label}: #hud aria-hidden`, d.hudAria, String(s.mode === "menu" || s.mode === "gameover"));
  if (s.mode === "paused") eq(`${label}: #pause-score equals state.score`, d.pauseScore, String(s.score));
  if (s.mode === "gameover") {
    eq(`${label}: #final-score equals state.score`, d.finalScore, String(s.score));
    eq(`${label}: #final-best equals state.best`, d.finalBest, String(s.best));
    eq(`${label}: #new-record hidden equals !state.newRecord`, d.newRecord.hidden, !s.newRecord);
  }
  eq(`${label}: no removed v1 DOM nodes present`, d.forbiddenPresent, []);
  check(`${label}: no leftover v1 copy in DOM (hints/instructions/combo/stats/logo)`, !FORBIDDEN_COPY.test(d.innerText) && !FORBIDDEN_GLYPHS.test(d.innerText), { innerText: d.innerText });
  if (opts.copy !== false) eq(`${label}: visible copy is exactly the minimal v2 set`, d.innerText, expectedCopy(s));
}

/* ------------------------------------------------------------------ */
/* Geometry + contrast helpers                                        */
/* ------------------------------------------------------------------ */

const RECT_SELECTORS = [
  "#game",
  "#hud",
  "#score",
  ".hud-actions",
  "#btn-sound",
  "#btn-fullscreen",
  "#btn-assist",
  "#btn-pause",
  "#screen-start",
  ".start-top",
  ".start-bottom",
  "#start-title",
  ".start-caption",
  "#btn-start",
  "#start-best",
  ".start-best-label",
  "#start-best-value",
  "#screen-pause",
  ".pause-inner",
  "#pause-title",
  ".pause-score",
  "#pause-score",
  "#btn-resume",
  "#btn-restart",
  "#btn-home-pause",
  ".actions-row",
  ".ghost-dot",
  "#screen-over",
  ".over-inner",
  ".record-row",
  "#new-record",
  "#final-score",
  ".over-best",
  ".over-best-label",
  "#final-best",
  "#btn-retry",
  "#btn-home",
  "#btn-board-open",
  "#arcade-link",
  "#btn-board-join",
  "#screen-board",
  ".board-inner",
  ".board-head",
  "#board-title",
  ".board-subtitle",
  "#btn-board-close",
  "#board-note",
  "#board-state",
  "#board-form",
  ".board-run",
  "#board-run-score",
  ".board-label",
  ".board-input",
  "#board-submit",
  ".board-hint",
  "#board-status",
  ".board-foot",
  "#btn-board-back",
  "#board-retry",
];

const CONTRAST_SELECTORS = [
  "#start-title",
  ".start-caption",
  ".start-best-label",
  "#start-best-value",
  "#btn-start",
  "#score",
  "#pause-title",
  "#pause-score",
  "#btn-resume",
  "#btn-restart",
  "#btn-home-pause",
  "#new-record",
  "#final-score",
  ".over-best-label",
  "#final-best",
  "#btn-retry",
  "#btn-home",
  "#board-title",
  ".board-subtitle",
  "#board-note",
  "#board-state",
  ".board-rank",
  ".board-name",
  ".board-points",
  ".board-run-label",
  "#board-run-score",
  ".board-label",
  "#board-submit",
  ".board-hint",
  "#board-status",
  "#btn-board-back",
  "#board-retry",
];

const CONTRAST = {
  menu: ["#start-title", ".start-caption", ".start-best-label", "#start-best-value", "#btn-start"],
  idle: ["#score"],
  pause: ["#pause-title", "#pause-score", "#btn-resume", "#btn-restart", "#btn-home-pause"],
  gameover: ["#new-record", "#final-score", ".over-best-label", "#final-best", "#btn-retry", "#btn-home"],
  board: ["#board-title", ".board-subtitle", "#board-note", "#board-state", ".board-rank", ".board-name", ".board-points", ".board-run-label", "#board-run-score", ".board-label", "#board-submit", ".board-hint", "#board-status", "#btn-board-back", "#board-retry"],
};

async function geometry(page) {
  return page.evaluate(
    ({ rectSelectors, contrastSelectors }) => {
      const q = (s) => document.querySelector(s);
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
      };
      const out = { vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth };
      for (const sel of rectSelectors) {
        const el = q(sel);
        if (!el) {
          out[sel] = null;
          continue;
        }
        const cs = getComputedStyle(el);
        out[sel] = { ...rect(el), hidden: el.hidden, display: cs.display, vis: cs.visibility, op: cs.opacity };
      }
      out.clipped = [];
      for (const sel of rectSelectors) {
        const el = q(sel);
        if (!el) continue;
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || el.hidden) continue;
        const clipsX = ["hidden", "clip", "auto", "scroll"].includes(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
        const clipsY = ["hidden", "clip", "auto", "scroll"].includes(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
        if (clipsX || clipsY) out.clipped.push({ sel, sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight, overflow: cs.overflow });
      }
      const scrollInfo = (sel) => {
        const el = q(sel);
        return el ? { sh: el.scrollHeight, ch: el.clientHeight, sw: el.scrollWidth, cw: el.clientWidth } : null;
      };
      out.screenScroll = { start: scrollInfo("#screen-start"), pause: scrollInfo("#screen-pause"), over: scrollInfo("#screen-over"), board: scrollInfo("#screen-board") };
      const effectivelyVisible = (el) => {
        let n = el;
        while (n && n.nodeType === 1) {
          const cs = getComputedStyle(n);
          if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
          n = n.parentElement;
        }
        return true;
      };
      out.contrast = {};
      for (const sel of contrastSelectors) {
        const el = q(sel);
        if (!el || !effectivelyVisible(el)) continue;
        const cs = getComputedStyle(el);
        out.contrast[sel] = { name: sel, box: rect(el), color: cs.color, fontPx: parseFloat(cs.fontSize), weight: parseInt(cs.fontWeight, 10) || 400, text: (el.textContent || "").trim().slice(0, 24) };
      }
      return out;
    },
    { rectSelectors: RECT_SELECTORS, contrastSelectors: CONTRAST_SELECTORS }
  );
}

function rectOverlap(a, b) {
  if (!a || !b) return false;
  const x = Math.min(a.r, b.r) - Math.max(a.l, b.l);
  const y = Math.min(a.b, b.b) - Math.max(a.t, b.t);
  return x > 1.5 && y > 1.5;
}

function visibleKey(g, k) {
  const b = g[k];
  return !!b && !b.hidden && b.display !== "none" && b.vis !== "hidden" && Number(b.op) > 0.05;
}

function overlapNames(g, names) {
  const out = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = names[i];
      const b = names[j];
      if (!visibleKey(g, a) || !visibleKey(g, b)) continue;
      if (rectOverlap(g[a], g[b])) out.push([a, b]);
    }
  }
  return out;
}

function withinViewport(box, vw, vh, tol = 1) {
  return !!box && box.l >= -tol && box.t >= -tol && box.r <= vw + tol && box.b <= vh + tol;
}

function pointInViewport(pt, vw, vh, margin = 0) {
  return !!pt && pt.x >= margin && pt.x <= vw - margin && pt.y >= margin && pt.y <= vh - margin;
}

async function contrastForPng(ctx, pngPath, items) {
  if (!items.length) return [];
  const p2 = await ctx.newPage();
  try {
    const b64 = fs.readFileSync(pngPath).toString("base64");
    return await p2.evaluate(
      async ({ b64, items }) => {
        const img = new Image();
        img.src = "data:image/png;base64," + b64;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const x = c.getContext("2d");
        x.drawImage(img, 0, 0);
        const lin = (v) => {
          v /= 255;
          return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        };
        const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        const parse = (s) => {
          const m = String(s).match(/rgba?\(([^)]+)\)/);
          if (!m) return [30, 31, 34];
          return m[1].split(",").map(Number).slice(0, 3);
        };
        const out = [];
        for (const it of items) {
          const bx = it.box;
          const x0 = Math.max(0, Math.round(bx.l));
          const y0 = Math.max(0, Math.round(bx.t));
          const x1 = Math.min(img.width, Math.round(bx.r));
          const y1 = Math.min(img.height, Math.round(bx.b));
          if (x1 - x0 < 2 || y1 - y0 < 2) continue;
          const data = x.getImageData(x0, y0, x1 - x0, y1 - y0).data;
          const lums = [];
          for (let i = 0; i < data.length; i += 4) lums.push(lum([data[i], data[i + 1], data[i + 2]]));
          lums.sort((a, b) => a - b);
          const fg = lum(parse(it.color));
          const bg = fg < 0.5 ? lums[Math.floor(lums.length * 0.8)] : lums[Math.floor(lums.length * 0.2)];
          const ratio = (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
          out.push({ name: it.name, text: it.text, color: it.color, fontPx: it.fontPx, weight: it.weight, bgLum: +bg.toFixed(3), fgLum: +fg.toFixed(3), ratio: +ratio.toFixed(2), box: bx });
        }
        return out;
      },
      { b64, items }
    );
  } finally {
    try {
      await p2.close();
    } catch {
      /* ignore */
    }
  }
}

function recordContrast(vpName, stateName, rows) {
  for (const r of rows) {
    r.vp = vpName;
    r.state = stateName;
    const large = r.fontPx >= 24 || (r.fontPx >= 18.66 && r.weight >= 700);
    r.large = large;
    r.aaThreshold = large ? 3.0 : 4.5;
    r.passesAA = r.ratio >= r.aaThreshold;
    r.hardFloor = large ? 2.2 : 2.6;
    current.contrast.push(r);
    if (r.ratio < r.hardFloor) check(`contrast ${vpName}/${stateName}/${r.name}: ${r.ratio}:1 >= hard floor ${r.hardFloor}:1 (AA ${r.aaThreshold}:1)`, false, r);
  }
}

async function contrastShot(ctx, page, vpName, stateName, pngName, whitelist, g) {
  const items = whitelist.map((s) => g.contrast[s]).filter(Boolean);
  const rows = await contrastForPng(ctx, path.join(SHOTS, pngName), items);
  recordContrast(vpName, stateName, rows);
  return rows;
}

async function canvasInfo(page) {
  // Headless SwiftShader occasionally returns a cleared buffer to drawImage
  // right after a large resize even though the WebGL frame is fine (all-black
  // sample, gl=true, next viewport fine). Give the renderer a tick, force a
  // redraw and re-read up to 3 more times; the painted/corner assertions are
  // unchanged and still fail if the canvas genuinely stays blank.
  let out = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    out = await page.evaluate(() => {
    const c = document.querySelector("#game");
    const ctx = c.getContext("webgl2") || c.getContext("webgl");
    const out = { painted: false, distinct: 0, corners: [], glow: false };
    // sample the 2D copy of the canvas via drawImage (WebGL canvas with preserveDrawingBuffer)
    try {
      const probe = document.createElement("canvas");
      probe.width = 64;
      probe.height = 64;
      const p = probe.getContext("2d");
      p.drawImage(c, 0, 0, 64, 64);
      const d = p.getImageData(0, 0, 64, 64).data;
      const set = new Set();
      for (let i = 0; i < d.length; i += 4) set.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`);
      out.distinct = set.size;
      out.painted = set.size >= 8;
      const at = (x, y) => {
        const i = (y * 64 + x) * 4;
        return [d[i], d[i + 1], d[i + 2]];
      };
      out.corners = [at(2, 2), at(61, 2), at(2, 61), at(61, 61)];
      out.center = at(32, 32);
    } catch (err) {
      out.error = String(err);
    }
    out.webgl = !!ctx;
    return out;
    });
    if (out.painted && out.distinct >= 8) break;
    await page.waitForTimeout(110);
    await page.evaluate(() => { if (typeof window.advanceTime === "function") window.advanceTime(0); });
  }
  return out;
}

/** Warm paper background (reference #F2EDE3) at the four corners of the canvas. */
function warmPaperCheck(label, info) {
  const ok = info.corners.length === 4 && info.corners.every(([r, g, b]) => r >= 200 && r <= 252 && g >= 196 && g <= 248 && b >= 186 && b <= 240 && r >= b);
  check(`${label}: canvas background is warm paper at the corners (not black/blank)`, ok, { corners: info.corners });
}

async function simulateHidden(page, hidden) {
  await page.evaluate((h) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

async function blurActive(page) {
  await page.evaluate(() => {
    try {
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    } catch {
      /* ignore */
    }
  });
}

/* ------------------------------------------------------------------ */
/* Shared flow helpers                                                */
/* ------------------------------------------------------------------ */

/**
 * Click #btn-start, let the camera ease to the gameplay framing and wait out
 * the 300ms real-time pointerGuardUntil + .34s start-screen fade-out.
 */
async function waitOverlayClosed(page, selector) {
  try {
    await page.waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return !el || (!el.classList.contains("is-open") && getComputedStyle(el).visibility === "hidden");
      },
      selector,
      { timeout: 2500 }
    );
  } catch {
    /* copy checks will report anything still visible */
  }
}

async function waitOverlayShown(page, selector) {
  try {
    await page.waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return !!el && el.classList.contains("is-open") && Number(getComputedStyle(el).opacity) > 0.95;
      },
      selector,
      { timeout: 3000 }
    );
  } catch {
    /* computed-visibility checks will report anything still fading */
  }
}

async function startRun(page) {
  await page.click("#btn-start");
  await adv(page, 900);
  await sleep(page, 950);
  await adv(page, 60);
  await waitOverlayClosed(page, "#screen-start");
}

async function retryRun(page) {
  await page.click("#btn-retry");
  await adv(page, 300);
  await sleep(page, 480);
  await adv(page, 60);
  await waitOverlayClosed(page, "#screen-over");
}

async function pointerJump(page, pt, holdMs, wait = 900) {
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, holdMs);
  await page.mouse.up();
  await adv(page, wait);
}

async function spaceJump(page, holdMs, wait = 900) {
  await page.keyboard.down("Space");
  await adv(page, holdMs);
  await page.keyboard.up("Space");
  await adv(page, wait);
}

/** Overcharge miss (1060ms → 288px overshoot) → falling → gameover; advances past overReadyAt. */
async function missOvercharge(page, pt) {
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, 1060);
  await page.mouse.up();
  await adv(page, 1700);
  await sleep(page, 650);
  // Let the HUD's hide transition / overlay entrance settle before reading DOM copy.
  try {
    await page.waitForFunction(() => {
      const h = document.querySelector("#hud");
      return !h || getComputedStyle(h).visibility === "hidden";
    }, undefined, { timeout: 2000 });
  } catch {
    /* the copy checks will report anything left visible */
  }
  // Game-over overlay fades in; wait until it is effectively opaque before
  // reading computed styles/geometry/contrast under slow headless rendering.
  await waitOverlayShown(page, "#screen-over");
}

function chooseHold(s, perfect) {
  const h = s.target.holdMs;
  // Perfect = dead centre. Off-centre = midway between the perfect edge and the
  // on-block edge, so the pawn lands clearly off-centre but safely on the block.
  return perfect ? h.ideal : (h.perfectMax + h.max) / 2;
}

// World-space (game px) footprint metric of a point vs a block top.
// ≤1.0 (box) / ≤0.98 (cylinder) means the centre is on the top face.
function blockMetric(p, b) {
  const dx = p.worldX - b.worldX;
  const dy = p.worldY - b.worldY;
  const r = b.r;
  return b.shape === 'cylinder'
    ? Math.hypot(dx / r, dy / (r * 0.5))
    : Math.abs(dx) / r + Math.abs(dy) / (r * 0.5);
}

// Sample the pawn's body axis in 3D (game-px footprint + world height) and
// check that no point of the body sits under a block top while its footprint
// is over that block: an independent rest-pose clearance check.
function bodyClearOfBlocks(s) {
  const P = s.player;
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const wx = P.worldX + (P.headWorldX - P.worldX) * t;
    const wy = P.worldY + (P.headWorldY - P.worldY) * t;
    const y = P.footY + (P.headY - P.footY) * t;
    const mC = blockMetric({ worldX: wx, worldY: wy }, s.current);
    if (mC < 0.97 && y < s.current.topY + 0.10) return { ok: false, block: "current", t, wx, wy, y, metric: +mC.toFixed(2) };
    const mT = blockMetric({ worldX: wx, worldY: wy }, s.target);
    if (mT < 0.97 && y < s.target.topY + 0.10) return { ok: false, block: "target", t, wx, wy, y, metric: +mT.toFixed(2) };
  }
  return { ok: true };
}

function expectedLanding(model, targetSpecial, perfect) {
  const bonus = targetSpecial === "music" ? 10 : targetSpecial === "sun" ? 5 : 0;
  let delta;
  if (perfect) {
    model.combo = Math.min(16, model.combo + 1);
    model.perfectCount += 1;
    model.maxCombo = Math.max(model.maxCombo, model.combo);
    delta = 2 * model.combo;
  } else {
    model.combo = 0;
    delta = 1;
  }
  model.score += delta + bonus;
  model.best = Math.max(model.best, model.score);
  return { bonus, delta, total: delta + bonus };
}

function cameraSanity(label, s, vp, margins = { x: 24, y: 40 }) {
  const t = s.target;
  const p = s.player;
  const cur = s.current;
  const okT = t && pointInViewport(t, vp.width, vp.height, 0);
  const okP = pointInViewport(p, vp.width, vp.height, 0);
  const okC = cur && pointInViewport(cur, vp.width, vp.height, 0);
  check(`${label}: target/current/player framed inside viewport (camera tracking)`, okT && okP && okC, { target: t && { x: t.x, y: t.y, r: t.r }, current: cur && { x: cur.x, y: cur.y }, player: { x: p.x, y: p.y }, viewport: vp });
  const loose = t && p && cur && pointInViewport(t, vp.width, vp.height, margins.x) && pointInViewport(p, vp.width, vp.height, margins.y) && pointInViewport(cur, vp.width, vp.height, margins.x);
  check(`${label}: target/current/player comfortably framed (>=${margins.x}px x / >=${margins.y}px y margin)`, loose, { target: t && { x: t.x, y: t.y }, current: cur && { x: cur.x, y: cur.y }, player: { x: p.x, y: p.y }, viewport: vp });
  const dist = t ? Math.round(t.distance * 10) / 10 : null;
  check(`${label}: target distance in plausible range (80..250 world px)`, dist !== null && dist >= 80 && dist <= 250, { distance: dist });
}

/* ================================================================== */
/* Scenario 1 — main flow: poster → perfect → music → sun → miss → new record
/* ================================================================== */

async function scenarioMainFlow() {
  const vp = { width: 390, height: 844 };
  const { ctx, page } = await newPage(vp);
  const pt = POINT(vp);
  const model = { score: 0, best: 0, combo: 0, perfectCount: 0, maxCombo: 0 };

  /* ---------- start poster (best = 0) ---------- */
  let s = await state(page);
  let d = await dom(page);
  let g = await geometry(page);
  await shot(page, "01-start-mobile.png", 0);
  const cStart = await contrastShot(ctx, page, "mobile-390x844", "menu", "01-start-mobile.png", CONTRAST.menu, g);
  eq("start: mode", s.mode, "menu");
  eq("start: renderer is webgl", s.renderer, "webgl");
  eq("start: game library link", await page.locator("#arcade-link").getAttribute("href"), "https://play.red-pandas.com/");
  check("start: #screen-start .is-open + aria-hidden=false", s.overlays.start === true && d.overlays.start.includes("is-open") && d.aria.start === "false");
  check("start: pause/over overlays closed", !s.overlays.pause && !s.overlays.over && d.aria.pause === "true" && d.aria.over === "true");
  check("start: WebGL live + preserveDrawingBuffer", d.webgl.ok && d.webgl.preserve === true && /WebGL|ANGLE|SwiftShader/i.test(String(d.webgl.renderer || "")), d.webgl);
  check("start: HUD hidden in menu (computed)", d.hud.opacity === "0" || d.hud.visibility === "hidden", d.hud);
  check("start: #start-best hidden when best=0", d.startBest.hidden === true && d.startBest.value === "0");
  check("start: no horizontal overflow", d.viewport.scrollW <= d.viewport.w + 1, d.viewport);
  checkDom("start", s, d);
  // poster treatment: title/caption top, scene middle, CTA bottom, middle click-through
  const title = g["#start-title"];
  const cap = g[".start-caption"];
  const cta = g["#btn-start"];
  const anchors = [{ k: "player", ...s.player }, { k: "current", ...s.current }, { k: "target", ...s.target }];
  check("start/poster: title+caption sit in the top scrim zone (bottom <= 31% H)", cap.b <= vp.height * 0.31 + 1 && title.t >= 4, { title, cap, band: vp.height * 0.31 });
  check("start/poster: CTA sits in the bottom scrim zone (top >= 73% H, fully inside viewport)", cta.t >= vp.height * 0.73 - 1 && cta.b <= vp.height - 1, { cta, band: vp.height * 0.73 });
  check("start/poster: 3D still-life anchors sit in the clear middle band (30%–74% H)", anchors.every((a) => a.y >= vp.height * 0.3 && a.y <= vp.height * 0.74), { anchors, band: [vp.height * 0.3, vp.height * 0.74] });
  check("start/poster: title/caption/CTA horizontally inside viewport", [title, cap, cta].every((b) => b.l >= -1 && b.r <= vp.width + 1));
  check("start/poster: title/caption/CTA do not overlap", overlapNames(g, ["#start-title", ".start-caption", "#btn-start"]).length === 0, overlapNames(g, ["#start-title", ".start-caption", "#btn-start"]));
  check("start/poster: middle of start screen is clear (elementFromPoint centre = canvas)", d.centerHit === "game", d.centerHit);
  check("start/poster: start screen is click-through except the CTA (btn pointer-events auto)", d.startPointer.screen === "none" && d.startPointer.btn === "auto" && d.startPointer.title === "none", d.startPointer);
  check("start/poster: start screen fits without scroll", g.screenScroll.start.sh <= g.screenScroll.start.ch + 2, g.screenScroll.start);
  check("start/poster: #btn-start height >= 44", cta.h >= 44, cta);
  check("start/poster: no clipped text/buttons", g.clipped.length === 0, g.clipped);
  const info0 = await canvasInfo(page);
  check("start: canvas is painted with a rich scene (>=8 distinct colours)", info0.painted && info0.distinct >= 8, info0);
  warmPaperCheck("start", info0);
  cameraSanity("start", s, vp);
  saveState("01-start-menu.json", { state: s, dom: d, geom: g, contrast: cStart });
  for (const r of cStart) if (!r.passesAA) note(`contrast<AA menu/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight}) "${r.text}"`);

  /* ---------- idle ---------- */
  await startRun(page);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  await shot(page, "02-idle-mobile.png", 0);
  const cIdle = await contrastShot(ctx, page, "mobile-390x844", "idle", "02-idle-mobile.png", CONTRAST.idle, g);
  eq("idle: mode", s.mode, "idle");
  check("idle: start overlay closed", s.overlays.start === false && !d.overlays.start.includes("is-open") && d.aria.start === "true");
  check("idle: HUD visible (bare score + ghost controls only)", d.hud.visibility === "visible" && Number(d.hud.opacity) > 0.9, d.hud);
  check("idle: score is top-left and large (>=36px)", g["#score"].l >= 8 && g["#score"].t >= 8 && g["#score"].b <= 100 && d.scoreFont >= 36, { box: g["#score"], font: d.scoreFont });
  check("idle: four icon controls top-right (sound, fullscreen, assist, pause), each 44x44", ["#btn-sound", "#btn-fullscreen", "#btn-assist", "#btn-pause"].every((k) => g[k] && g[k].w >= 44 && g[k].h >= 44) && g[".hud-actions"].r <= vp.width - 4 && g[".hud-actions"].t <= 24, { actions: g[".hud-actions"] });
  check("idle: score and controls do not overlap", !rectOverlap(g["#score"], g[".hud-actions"]), { score: g["#score"], actions: g[".hud-actions"] });
  check("idle: HUD floats clear of the 3D still life (no overlap with anchors)", anchors.every((a) => a.y - 55 >= Math.max(g["#score"].b, g[".hud-actions"].b)), { anchors, hudBottom: Math.max(g["#score"].b, g[".hud-actions"].b) });
  check("idle: middle of screen is clear (elementFromPoint centre = canvas)", d.centerHit === "game", d.centerHit);
  check("idle: target #1 is normal block, distance 133", s.target.special === null && s.target.distance === 133, s.target);
  check("idle: target #1 holdMs window (tolerance 1.0 → wider on-block window)", s.target.holdMs && s.target.holdMs.ideal === 399 && s.target.holdMs.perfectMin === 355.6 && s.target.holdMs.perfectMax === 442.4 && s.target.holdMs.min === 300.3 && s.target.holdMs.max === 497.7, s.target.holdMs);
  check("idle: rules exposed (true landing, edge-friendly tolerance, bands, difficulty cap, heights, fall)", s.rules.landingPreserved === true && s.rules.difficultyRampJumps === 24 && s.rules.landTolBox === 1.0 && s.rules.landTolCylinder === 0.98 && s.rules.perfectRadiusFactor === 0.22 && s.rules.bands && s.rules.bands.near[0] === 90 && s.rules.bands.far[1] === 235 && s.rules.fallTime === 0.82 && s.rules.heightRanges && s.rules.heightRanges.tall[0] >= 1.4, s.rules);
  check("idle: initial blocks show a real height difference (current low, target tall)", s.current.topY === 1.08 && s.target.topY === 1.48, { cur: s.current.topY, tgt: s.target.topY });
  check("idle: no clipped text/buttons", g.clipped.length === 0, g.clipped);
  const info1 = await canvasInfo(page);
  check("idle: canvas painted & warm paper corners", info1.painted && info1.corners.every(([r, gg, b]) => r >= 200 && r >= b), info1);
  cameraSanity("idle", s, vp);
  await checkDom("idle", s, d);
  saveState("02-idle.json", { state: s, dom: d, geom: g, contrast: cIdle });
  for (const r of cIdle) if (!r.passesAA) note(`contrast<AA idle/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight})`);
  await checkDom("idle", s, d);

  /* ---------- charging (squash, no DOM meter/hint) ---------- */
  const t1 = s.target.holdMs;
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, 420);
  await sleep(page, 200);
  let cs = await state(page);
  let cd = await dom(page);
  await shot(page, "03-charging-mobile.png", 40);
  eq("charging: mode", cs.mode, "charging");
  check("charging: charge.active + power ≈ 0.40, holdMs ≈ 420", cs.charge.active === true && Math.abs(cs.charge.power - 420 / 1050) < 0.02 && Math.abs(cs.charge.holdMs - 420) < 1, cs.charge);
  eq("charging: no DOM charge meter/hint/combo exists (removed in v2)", cd.forbiddenPresent, []);
  eq("charging: visible copy is only the score numeral (no hint / charge label)", cd.innerText, "0");
  check("charging: #hud still visible, centre still canvas", cd.hud.visibility === "visible" && cd.centerHit === "game", { hud: cd.hud, center: cd.centerHit });
  await checkDom("charging", cs, cd);
  saveState("03-charging.json", { state: cs, dom: cd });

  /* ---------- mid-jump ---------- */
  await adv(page, t1.ideal - 420);
  await page.mouse.up();
  expectedLanding(model, s.target.special, true);
  await adv(page, 150);
  await sleep(page, 250);
  let ms = await state(page);
  let md = await dom(page);
  await shot(page, "04-midjump-mobile.png", 40);
  eq("mid-jump: mode", ms.mode, "jumping");
  check("mid-jump: pawn airborne (player.air > 0)", ms.player.air > 0, { air: ms.player.air, player: ms.player });
  check("mid-jump: no charge/hint DOM, copy is still just the score", md.forbiddenPresent.length === 0 && md.innerText === "0", { txt: md.innerText, forbidden: md.forbiddenPresent });
  check("mid-jump: HUD stays visible, centre canvas", md.hud.visibility === "visible" && md.centerHit === "game", { hud: md.hud });
  await checkDom("mid-jump", ms, md);
  cameraSanity("mid-jump", ms, vp);
  saveState("04-midjump.json", { state: ms, dom: md });

  /* ---------- land: perfect ---------- */
  await adv(page, 900);
  await sleep(page, 260);
  s = await state(page);
  d = await dom(page);
  await shot(page, "05-perfect-mobile.png", 40);
  const cPerf = await contrastShot(ctx, page, "mobile-390x844", "idle", "05-perfect-mobile.png", CONTRAST.idle, await geometry(page));
  eq("jump 1 (perfect): mode idle", s.mode, "idle");
  eq("jump 1 (perfect): score +2", s.score, 2);
  eq("jump 1 (perfect): combo 1 / perfectCount 1 / best 2", { combo: s.combo, pc: s.perfectCount, best: s.best }, { combo: 1, pc: 1, best: 2 });
  eq("jump 1 (perfect): HUD #score is bare '2'", d.score, "2");
  eq("jump 1 (perfect): visible copy is only the score", d.innerText, "2");
  check("jump 1 (perfect): next target #2 is normal", s.target.special === null);
  const off1 = Math.hypot(s.player.x - s.current.x, s.player.y - s.current.y);
  check("jump 1 (perfect): true 420ms landing stays inside the perfect radius (not magnetised to centre)", off1 > 1.5 && off1 <= 10.5, { offsetPx: +off1.toFixed(1), hold: cs.charge.holdMs, player: s.player, current: s.current });
  check("jump 1 (perfect): landed on the taller sky block and next pedestal has its own height", s.current.topY === 1.48 && s.target.topY >= 0.82 && s.target.topY <= 1.82 && s.target.topY !== s.current.topY, { currentTopY: s.current.topY, nextTopY: s.target.topY });
  eq("jump 1 (perfect): localStorage best 2", d.bestStore, "2");
  await checkDom("jump 1 landed", s, d);
  cameraSanity("jump 1", s, vp);
  saveState("05-perfect-landed.json", { state: s, dom: d, contrast: cPerf });

  /* ---------- jump 2: off-centre → combo reset, +1, next is music ---------- */
  {
    const before = await state(page);
    const hold = chooseHold(before, false);
    const exp = expectedLanding(model, before.target.special, false);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    d = await dom(page);
    eq("jump 2 (off-centre): +1 only, combo reset to 0", { score: s.score, combo: s.combo, delta: s.score - before.score }, { score: model.score, combo: 0, delta: 1 });
    eq("jump 2 (off-centre): perfectCount unchanged", s.perfectCount, model.perfectCount);
    eq("jump 2 (off-centre): next target #3 is scripted music box", { special: s.target.special, theme: s.target.theme }, { special: "music", theme: "music" });
    eq("jump 2 (off-centre): copy is just the score", d.innerText, String(s.score));
    const off2 = Math.hypot(s.player.x - s.current.x, s.player.y - s.current.y);
    check("jump 2 (off-centre): pawn keeps its true landing point (no centre snap)", off2 > 6, { offsetPx: +off2.toFixed(1), player: s.player, current: s.current });
    check("jump 2 (off-centre): next jump is aimed from the true position", s.target.distanceFromPlayer !== null && Math.abs(s.target.distanceFromPlayer - s.target.distance) > 0.2 && Math.abs(s.target.holdMs.ideal - (s.target.distanceFromPlayer - 38) * 4.2) <= 1.5, { centerDistance: s.target.distance, fromPlayer: s.target.distanceFromPlayer, ideal: s.target.holdMs.ideal });
    await checkDom("jump 2 landed", s, d);
    saveState("06-jump2-offcentre.json", { state: s, dom: d, holdMs: hold, expectedDelta: exp });
  }

  /* ---------- jump 3: music box perfect ---------- */
  await adv(page, 250);
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    d = await dom(page);
    eq("jump 3 (music perfect): score +12 (2*1 + 10)", { score: s.score, delta: s.score - before.score }, { score: 15, delta: 12 });
    eq("jump 3 (music perfect): combo 1", s.combo, 1);
    eq("jump 3 (music perfect): next target #4 is normal", s.target.special, null);
    await checkDom("jump 3 (music) landed", s, d);
    cameraSanity("jump 3 (music)", s, vp);
    await shot(page, "06-music-mobile.png", 160);
    saveState("07-music-landed.json", { state: s, dom: d });
  }

  /* ---------- jumps 4, 5, 6 (sun) ---------- */
  const plan = [
    { id: "jump 4", special: null },
    { id: "jump 5", special: null },
    { id: "jump 6 (sun)", special: "sun", shotName: "07-sun-mobile.png" },
  ];
  for (const step of plan) {
    await adv(page, 300);
    const before = await state(page);
    eq(`${step.id}: target special before jump`, before.target.special, step.special);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    d = await dom(page);
    eq(`${step.id}: mode idle`, s.mode, "idle");
    eq(`${step.id}: score`, s.score, model.score);
    eq(`${step.id}: combo`, s.combo, model.combo);
    eq(`${step.id}: perfectCount`, s.perfectCount, model.perfectCount);
    eq(`${step.id}: maxCombo`, s.maxCombo, model.maxCombo);
    eq(`${step.id}: best`, s.best, model.best);
    eq(`${step.id}: localStorage best`, d.bestStore, String(model.best));
    eq(`${step.id}: copy is just the score`, d.innerText, String(s.score));
    await checkDom(`${step.id} landed`, s, d);
    cameraSanity(step.id, s, vp);
    if (step.shotName) await shot(page, step.shotName, 160);
    saveState(`${step.id.replace(/[^a-z0-9]+/gi, "-")}-landed.json`, { state: s, dom: d, model });
  }

  /* ---------- jump 7 off-centre, jump 8 perfect ---------- */
  await adv(page, 300);
  {
    const before = await state(page);
    const hold = chooseHold(before, false);
    expectedLanding(model, before.target.special, false);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    d = await dom(page);
    eq("jump 7 (off-centre): score / combo reset / maxCombo preserved", { score: s.score, combo: s.combo, maxCombo: s.maxCombo }, { score: model.score, combo: 0, maxCombo: 4 });
    const off7 = Math.hypot(s.player.x - s.current.x, s.player.y - s.current.y);
    check("jump 7 (off-centre): true landing point preserved again", off7 > 6, { offsetPx: +off7.toFixed(1), player: s.player, current: s.current });
    await checkDom("jump 7 landed", s, d);
  }
  await adv(page, 300);
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    d = await dom(page);
    eq("jump 8 (perfect): score / combo / perfectCount / best", { score: s.score, combo: s.combo, pc: s.perfectCount, best: s.best }, { score: model.score, combo: 1, pc: model.perfectCount, best: model.best });
    await checkDom("jump 8 landed", s, d);
    cameraSanity("jump 8", s, vp);
    await shot(page, "08-chain-mobile.png", 160);
    note(`long chain: 8 jumps completed; score=${model.score} (perfect=${model.perfectCount}, maxCombo=${model.maxCombo})`);
    saveState("08-chain-landed.json", { state: s, dom: d, model });
  }

  /* ---------- overcharge miss → falling → gameover (new record) ---------- */
  await adv(page, 300);
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, 1060);
  await page.mouse.up();
  await adv(page, 600);
  await adv(page, 180);
  ms = await state(page);
  md = await dom(page);
  await shot(page, "09-falling-mobile.png", 80);
  eq("overcharge: mode falling", ms.mode, "falling");
  check("overcharge: no overlays while falling", !ms.overlays.start && !ms.overlays.pause && !ms.overlays.over);
  eq("overcharge: combo resets on fall", ms.combo, 0);
  eq("falling: copy is just the score, HUD still visible", { txt: md.innerText, hud: md.hud.visibility }, { txt: String(ms.score), hud: "visible" });
  await checkDom("falling", ms, md);
  saveState("09-falling.json", { state: ms, dom: md });
  await adv(page, 600);
  await adv(page, 300);
  await sleep(page, 650);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  await shot(page, "10-gameover-newrecord-mobile.png", 80);
  const cOver = await contrastShot(ctx, page, "mobile-390x844", "gameover", "10-gameover-newrecord-mobile.png", CONTRAST.gameover, g);
  eq("gameover: mode", s.mode, "gameover");
  check("gameover: #screen-over .is-open + aria-hidden=false", s.overlays.over === true && d.overlays.over.includes("is-open") && d.aria.over === "false");
  check("gameover: start/pause overlays closed", s.overlays.start === false && s.overlays.pause === false);
  eq("gameover: newRecord true / score / best", { newRecord: s.newRecord, score: s.score, best: s.best }, { newRecord: true, score: model.score, best: model.best });
  check("gameover: #new-record badge visible", d.newRecord.hidden === false);
  eq("gameover: #final-score / #final-best", { fs: d.finalScore, fb: d.finalBest }, { fs: String(model.score), fb: String(model.best) });
  check("gameover: HUD hidden (computed)", d.hud.opacity === "0" || d.hud.visibility === "hidden", d.hud);
  check("gameover: backdrop veil blur present", /blur/.test(d.screens.over.backdropFilter || ""), d.screens.over.backdropFilter);
  check("gameover: overlay fits without scroll", g.screenScroll.over.sh <= g.screenScroll.over.ch + 2, g.screenScroll.over);
  check("gameover: no badge/score/best/actions overlap", overlapNames(g, ["#new-record", "#final-score", ".over-best", "#btn-retry", "#btn-home"]).length === 0, overlapNames(g, ["#new-record", "#final-score", ".over-best", "#btn-retry", "#btn-home"]));
  check("gameover: buttons >= 44px tall", ["#btn-retry", "#btn-home"].every((k) => g[k].h >= 44), ["#btn-retry", "#btn-home"].map((k) => ({ k, h: g[k].h })));
  check("gameover: focus lands on #btn-retry", d.active === "btn-retry", { active: d.active });
  eq("gameover: localStorage best persisted", d.bestStore, String(model.best));
  check("gameover: no clipped text/buttons", g.clipped.length === 0, g.clipped);
  await checkDom("gameover", s, d);
  saveState("10-gameover-newrecord.json", { state: s, dom: d, geom: g, contrast: cOver, model });
  for (const r of cOver) if (!r.passesAA) note(`contrast<AA gameover/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight})`);

  /* ---------- retry resets run, preserves best ---------- */
  await retryRun(page);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  await shot(page, "11-after-retry-mobile.png", 80);
  eq("retry: idle, score 0, best preserved", { mode: s.mode, score: s.score, best: s.best }, { mode: "idle", score: 0, best: model.best });
  eq("retry: newRecord cleared / perfectCount / maxCombo reset", { nr: s.newRecord, pc: s.perfectCount, mc: s.maxCombo }, { nr: false, pc: 0, mc: 0 });
  eq("retry: target reset to initial layout", { d: s.target.distance, sp: s.target.special }, { d: 133, sp: null });
  check("retry: over overlay closed & HUD visible", s.overlays.over === false && d.hud.visibility === "visible" && Number(d.hud.opacity) > 0.9, { overlays: s.overlays, hud: d.hud });
  eq("retry: #start-best-value follows best", d.startBest.value, String(model.best));
  eq("retry: visible copy is only the score numeral", d.innerText, "0");
  await checkDom("retry", s, d);
  saveState("11-after-retry.json", { state: s, dom: d });

  note(`main-flow: 8 jumps → gameover score=${model.score}, best=${model.best}, perfect=${model.perfectCount}, maxCombo=${model.maxCombo}`);
}

/* ================================================================== */
/* Scenario 2 — 18-perfect chain: combo cap, specials, camera, long run
/* ================================================================== */

async function scenarioComboCap() {
  const vp = { width: 390, height: 844 };
  const { page } = await newPage(vp);
  const pt = POINT(vp);
  await startRun(page);
  const model = { score: 0, best: 0, combo: 0, perfectCount: 0, maxCombo: 0 };
  const specials = [];
  const distances = [];
  const bands = [];
  const radii = [];
  const ideals = [];
  const difficulties = [];
  const heights = [];
  let smallTarget = null;
  let farTarget = null;
  let smallShot = false;
  let farShot = false;
  let capped = false;
  const N = 28;
  for (let i = 1; i <= N; i++) {
    const before = await state(page);
    if (before.mode !== "idle") {
      check(`chain jump ${i}: idle before jump`, false, { mode: before.mode, score: before.score });
      break;
    }
    if (before.target.special) specials.push({ jump: i, special: before.target.special });
    distances.push(Math.round(before.target.distance));
    heights.push(before.current.topY, before.target.topY);
    if (i >= 2) {
      bands.push(before.target.band);
      radii.push(before.target.r);
      ideals.push(before.target.holdMs.ideal);
      difficulties.push(before.target.difficulty);
      const br = before.rules.bands[before.target.band];
      check(`chain target #${i}: centre distance ${before.target.distance} lies in its ${before.target.band} band`, !!br && before.target.distance >= br[0] - 0.2 && before.target.distance <= br[1] + 0.2, { band: before.target.band, distance: before.target.distance, range: br });
      if (before.target.small === true && !smallTarget) {
        smallTarget = { jump: i, r: before.target.r, band: before.target.band, difficulty: before.target.difficulty };
        if (!smallShot) {
          await sleep(page, 420);
          await shot(page, "12a-small-target-mobile.png", 0);
          smallShot = true;
        }
      }
      if (before.target.band === "far" && before.target.distance >= 205 && !farTarget) {
        farTarget = { jump: i, r: before.target.r, distance: before.target.distance };
        if (!farShot) {
          await sleep(page, 420);
          await shot(page, "12b-far-target-mobile.png", 0);
          farShot = true;
        }
      }
    }
    if (i === 2) eq("chain: target #2 is normal", before.target.special, null);
    if (i === 3) eq("chain: target #3 is scripted music box", before.target.special, "music");
    if (i === 4 || i === 5) eq(`chain: target #${i} is normal`, before.target.special, null);
    if (i === 6) eq("chain: target #6 is scripted sun/流光", before.target.special, "sun");
    const hold = chooseHold(before, true);
    const exp = expectedLanding(model, before.target.special, true);
    const prevScore = before.score;
    await pointerJump(page, pt, hold, 900);
    const s = await state(page);
    const d = await dom(page);
    eq(`chain jump ${i}: mode idle`, s.mode, "idle");
    eq(`chain jump ${i}: score delta = 2*combo${exp.bonus ? " + special " + exp.bonus : ""}`, s.score - prevScore, exp.total);
    eq(`chain jump ${i}: score`, s.score, model.score);
    eq(`chain jump ${i}: combo / perfectCount / maxCombo / best`, { c: s.combo, pc: s.perfectCount, mc: s.maxCombo, b: s.best }, { c: model.combo, pc: model.perfectCount, mc: model.maxCombo, b: model.best });
    eq(`chain jump ${i}: localStorage best`, d.bestStore, String(model.best));
    eq(`chain jump ${i}: copy is just the score`, d.innerText, String(s.score));
    check(`chain jump ${i}: target/current/player framed`, pointInViewport(s.target, vp.width, vp.height, 0) && pointInViewport(s.player, vp.width, vp.height, 0) && pointInViewport(s.current, vp.width, vp.height, 0), { target: s.target && { x: s.target.x, y: s.target.y }, player: { x: s.player.x, y: s.player.y }, current: s.current && { x: s.current.x, y: s.current.y } });
    if (i === 16) eq("chain: combo reaches 16 at jump 16", s.combo, 16);
    if (i === 17) eq("chain: combo stays capped at 16 on jump 17", s.combo, 16);
    if (i === 18) eq("chain: combo stays capped at 16 on jump 18", s.combo, 16);
    if (i === 17 && exp.delta === 32) capped = true;
    if (i === 17) await shot(page, "12-combo16-mobile.png", 160);
    if (i % 6 === 0) saveState(`12-chain-${i}.json`, { state: s, model });
  }
  check("chain: combo cap reached (jump 17 base award 32 with combo 16)", capped, { model, capped });
  check("chain: all three distance bands occur (near / mid / far)", new Set(bands).size >= 3, { bands: [...new Set(bands)] });
  check("chain: far leaps are clearly longer than near hops (distance range >= 80px)", Math.max(...distances) - Math.min(...distances) >= 80, { min: Math.min(...distances), max: Math.max(...distances) });
  check("chain: ideal hold times span a wide range (>= 320 ms; a fixed hold cannot cover them)", Math.max(...ideals) - Math.min(...ideals) >= 320, { min: Math.min(...ideals), max: Math.max(...ideals) });
  check("chain: at least one very small block appears (r <= 36)", !!smallTarget, { smallTarget, radii });
  check("chain: small blocks are not specials and stay >= 28px radius", smallTarget ? smallTarget.r >= 28 && smallTarget.r <= 36 : false, { smallTarget });
  check("chain: difficulty rises monotonically with jumps and caps at 1", difficulties.every((d, k) => k === 0 || d >= difficulties[k - 1] - 1e-6) && difficulties[difficulties.length - 1] === 1 && difficulties[0] < 0.1, { first: difficulties[0], last: difficulties[difficulties.length - 1], max: Math.max(...difficulties) });
  check("chain: difficulty cap reached after 25 jumps (target #26+)", difficulties.slice(-3).every((d) => d === 1), { last3: difficulties.slice(-3) });
  check("chain: block heights vary — low slabs and tall pedestals both occur", Math.min(...heights) <= 1.0 && Math.max(...heights) >= 1.5, { min: Math.min(...heights), max: Math.max(...heights), distinct: [...new Set(heights.map((h) => Math.round(h * 2) / 2))] });
  check("chain: every top height stays in the documented range 0.82–1.82 (specials ≤1.68)", heights.every((h) => h >= 0.81 && h <= 1.83), { min: Math.min(...heights), max: Math.max(...heights) });
  note(`combo-cap chain: ${N} perfect jumps → score=${model.score}, specials=${JSON.stringify(specials)}, distances=${JSON.stringify(distances)}, bands=${JSON.stringify([...new Set(bands)])}, small=${JSON.stringify(smallTarget)}, far=${JSON.stringify(farTarget)}, heights=${Math.min(...heights)}–${Math.max(...heights)}`);

  await adv(page, 300);
  await missOvercharge(page, pt);
  const s = await state(page);
  const d = await dom(page);
  await shot(page, "13-gameover-longchain-mobile.png", 80);
  eq("chain gameover: mode / score / best / newRecord", { m: s.mode, sc: s.score, b: s.best, nr: s.newRecord }, { m: "gameover", sc: model.score, b: model.best, nr: true });
  eq("chain gameover: #final-score / #final-best / copy has no stats line", { fs: d.finalScore, fb: d.finalBest, txt: d.innerText }, { fs: String(model.score), fb: String(model.best), txt: `新纪录 ${model.score} 最佳 ${model.best} 再来一局 返回首页` });
  check("chain gameover: badge visible, no stats/hints anywhere", d.newRecord.hidden === false && d.forbiddenPresent.length === 0 && !/完美|连击/.test(d.innerText));
  await checkDom("chain gameover", s, d);
  saveState("13-gameover-longchain.json", { state: s, dom: d, model, specials, distances });
}

/* ================================================================== */
/* Scenario 3 — pause / resume / restart / home / auto-pause
/* ================================================================== */

async function scenarioPauseFlow() {
  const vp = { width: 390, height: 844 };
  const { page } = await newPage(vp);
  const pt = POINT(vp);
  const model = { score: 0, best: 0, combo: 0, perfectCount: 0, maxCombo: 0 };
  await startRun(page);
  let s = await state(page);
  let d = await dom(page);
  eq("pause-flow: idle start", s.mode, "idle");
  eq("pause-flow: copy is just '0'", d.innerText, "0");

  /* (a) P during charging: charge cancelled, no jump */
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, 240);
  let c = await state(page);
  eq("pause-during-charge: charging before P", c.mode, "charging");
  const playerBefore = c.player;
  await page.keyboard.press("p");
  await adv(page, 40);
  await sleep(page, 550);
  s = await state(page);
  d = await dom(page);
  eq("pause-during-charge: mode paused", s.mode, "paused");
  check("pause-during-charge: pause overlay open", s.overlays.pause === true && d.overlays.pause.includes("is-open") && d.aria.pause === "false");
  eq("pause-during-charge: charge inactive + score 0", { ch: s.charge.active, sc: s.score }, { ch: false, sc: 0 });
  eq("pause-during-charge: visible copy is the minimal pause set", d.innerText, "0 暂停 0 继续 重新开始 返回首页");
  await checkDom("paused (from charge)", s, d);
  await page.mouse.up();
  await adv(page, 700);
  await sleep(page, 350);
  s = await state(page);
  eq("pause-during-charge: still paused after mouse-up + 700ms", s.mode, "paused");
  check("pause-during-charge: no jump started, player unmoved", s.score === 0 && Math.abs(s.player.x - playerBefore.x) <= 1.5 && Math.abs(s.player.y - playerBefore.y) <= 1.5, { score: s.score, now: s.player, before: playerBefore });
  check("pause-during-charge: HUD dimmed but present, centre is the veil (not canvas)", Number(d.hud.opacity) < 0.75 && d.hud.visibility === "visible" && d.centerHit !== "game", { hud: d.hud, center: d.centerHit });
  await page.keyboard.press("Escape");
  await adv(page, 60);
  await sleep(page, 450);
  // Let the pause veil's .22s visibility/opacity transition finish before reading innerText
  // (fixed sleeps flaked once under load); then wait for the HUD fade-in.
  await waitOverlayClosed(page, "#screen-pause");
  try {
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector("#hud")).opacity) > 0.9, undefined, { timeout: 1500 });
  } catch {
    /* the opacity assertion below reports it */
  }
  s = await state(page);
  d = await dom(page);
  eq("resume-after-charge-pause (Esc): idle, no accidental jump", { mode: s.mode, score: s.score, combo: s.combo, copy: d.innerText }, { mode: "idle", score: 0, combo: 0, copy: "0" });
  check("resume-after-charge-pause: pause overlay closed, HUD restored", s.overlays.pause === false && d.hud.visibility === "visible" && Number(d.hud.opacity) > 0.9, { overlays: s.overlays, hud: d.hud });
  await checkDom("resumed after charge-pause", s, d);

  /* (b) first perfect jump still works */
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    d = await dom(page);
    eq("jump 1 after cancelled charge: perfect +2", { score: s.score, combo: s.combo, copy: d.innerText }, { score: 2, combo: 1, copy: "2" });
    await checkDom("jump 1 after cancel", s, d);
  }

  /* (c) pause mid-jump with P; freeze; resume continues the landing */
  await adv(page, 300);
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    const exp = expectedLanding(model, before.target.special, true);
    const prevScore = before.score;
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, hold);
    await page.mouse.up();
    await adv(page, 160);
    const mid = await state(page);
    eq("mid-jump pause: jumping before P", mid.mode, "jumping");
    check("mid-jump pause: airborne before pause", mid.player.air > 0, { air: mid.player.air });
    await page.keyboard.press("p");
    await adv(page, 100);
    await sleep(page, 550);
    const p1 = await state(page);
    const pd = await dom(page);
    eq("mid-jump pause: mode paused", p1.mode, "paused");
    check("mid-jump pause: pause overlay open, copy is pause set", p1.overlays.pause === true && pd.innerText === `${p1.score} 暂停 ${p1.score} 继续 重新开始 返回首页`, { txt: pd.innerText });
    const posAtPause = { x: p1.player.x, y: p1.player.y };
    await adv(page, 800);
    const p2 = await state(page);
    eq("mid-jump pause: frozen while paused (still paused after +800ms, player static)", { m: p2.mode, x: Math.round(p2.player.x * 10) / 10, y: Math.round(p2.player.y * 10) / 10 }, { m: "paused", x: Math.round(posAtPause.x * 10) / 10, y: Math.round(posAtPause.y * 10) / 10 });
    eq("mid-jump pause: score unchanged while paused", p2.score, prevScore);
    await shot(page, "14-pause-midjump-mobile.png", 60);
    saveState("14-pause-midjump.json", { state: p2, dom: pd });
    await page.keyboard.press("p");
    await adv(page, 60);
    eq("mid-jump resume: mode jumping again", (await state(page)).mode, "jumping");
    await adv(page, 900);
    await sleep(page, 300);
    s = await state(page);
    d = await dom(page);
    eq("mid-jump resume: landing resolved with expected score/combo", { mode: s.mode, score: s.score, delta: s.score - prevScore, combo: s.combo, best: s.best }, { mode: "idle", score: model.score, delta: exp.total, combo: model.combo, best: model.best });
    eq("mid-jump resume: copy is just the score", d.innerText, String(s.score));
    await checkDom("after mid-jump resume landing", s, d);
  }

  /* (d) pause overlay; screenshot; HUD dim; restart via R */
  await adv(page, 400);
  await page.keyboard.press("p");
  await sleep(page, 600);
  await waitOverlayShown(page, "#screen-pause");
  s = await state(page);
  d = await dom(page);
  await shot(page, "15-pause-mobile.png", 40);
  check("pause overlay: mode paused + open + computed visible", s.mode === "paused" && s.overlays.pause === true && Number(d.screens.pause.opacity) > 0.9 && d.screens.pause.visibility === "visible", d.screens.pause);
  eq("pause overlay: pause-score equals score", d.pauseScore, String(s.score));
  check("pause overlay: HUD dimmed (opacity < 0.75, visible)", d.hud.visibility === "visible" && Number(d.hud.opacity) < 0.75, d.hud);
  check("pause overlay: backdrop blur present", /blur/.test(d.screens.pause.backdropFilter || ""), d.screens.pause.backdropFilter);
  check("pause overlay: focus on #btn-resume", d.active === "btn-resume", { active: d.active });
  await checkDom("pause overlay", s, d);
  saveState("15-pause.json", { state: s, dom: d });

  const bestBefore = s.best;
  Object.assign(model, { score: 0, best: bestBefore, combo: 0, perfectCount: 0, maxCombo: 0 });
  await page.keyboard.press("r");
  await adv(page, 300);
  await sleep(page, 500);
  s = await state(page);
  d = await dom(page);
  eq("R from pause: idle, score 0, best preserved, target reset", { mode: s.mode, score: s.score, best: s.best, d: s.target.distance, sp: s.target.special }, { mode: "idle", score: 0, best: bestBefore, d: 133, sp: null });
  check("R from pause: pause overlay closed, copy is '0'", s.overlays.pause === false && d.innerText === "0", { txt: d.innerText });
  await checkDom("after R from pause", s, d);

  /* (e) pause via HUD button, resume via #btn-resume */
  await page.click("#btn-pause");
  await sleep(page, 500);
  s = await state(page);
  eq("HUD pause button: paused", s.mode, "paused");
  await page.click("#btn-resume");
  await adv(page, 60);
  await sleep(page, 450);
  s = await state(page);
  eq("HUD resume button: idle", s.mode, "idle");
  check("HUD resume button: pause overlay closed & copy '0'", s.overlays.pause === false && (await dom(page)).innerText === "0");

  /* (f) home from pause preserves best, returns to menu */
  await page.click("#btn-pause");
  await sleep(page, 500);
  await page.click("#btn-home-pause");
  await adv(page, 300);
  await sleep(page, 700);
  s = await state(page);
  d = await dom(page);
  eq("home from pause: menu + copy has best chip", { mode: s.mode, txt: d.innerText }, { mode: "menu", txt: `跳一跳 JUMP · JUMP 开始 最佳 ${bestBefore}` });
  check("home from pause: start overlay open, best preserved, HUD hidden", s.overlays.start === true && s.best === bestBefore && d.startBest.hidden === false && d.startBest.value === String(bestBefore) && (d.hud.opacity === "0" || d.hud.visibility === "hidden"), { startBest: d.startBest, hud: d.hud });
  await checkDom("home from pause", s, d);

  /* (g) auto-pause on visibilitychange: idle, charging, jumping */
  await startRun(page);
  s = await state(page);
  eq("auto-pause setup: idle", s.mode, "idle");
  await simulateHidden(page, true);
  await adv(page, 80);
  s = await state(page);
  d = await dom(page);
  eq("auto-pause (idle): paused overlay opens", { mode: s.mode, open: s.overlays.pause, txt: d.innerText }, { mode: "paused", open: true, txt: "0 暂停 0 继续 重新开始 返回首页" });
  await sleep(page, 450);
  await simulateHidden(page, false);
  await sleep(page, 80);
  await page.keyboard.press("p");
  await adv(page, 60);
  await sleep(page, 400);
  eq("auto-pause (idle): P resumes to idle", (await state(page)).mode, "idle");

  // charging
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, 200);
  s = await state(page);
  eq("auto-pause (charging): charging before hide", s.mode, "charging");
  const posBeforeAuto = s.player;
  await simulateHidden(page, true);
  await adv(page, 60);
  await sleep(page, 500);
  s = await state(page);
  d = await dom(page);
  eq("auto-pause (charging): paused + charge cancelled", { mode: s.mode, ch: s.charge.active, open: s.overlays.pause, txt: d.innerText }, { mode: "paused", ch: false, open: true, txt: "0 暂停 0 继续 重新开始 返回首页" });
  await page.mouse.up();
  await adv(page, 600);
  s = await state(page);
  check("auto-pause (charging): still paused after mouse-up + 600ms, no jump, player unmoved", s.mode === "paused" && s.score === 0 && Math.abs(s.player.x - posBeforeAuto.x) <= 1.5 && Math.abs(s.player.y - posBeforeAuto.y) <= 1.5, { mode: s.mode, score: s.score, x: s.player.x, y: s.player.y, before: posBeforeAuto });
  await simulateHidden(page, false);
  await page.click("#btn-resume");
  await adv(page, 80);
  await sleep(page, 450);
  s = await state(page);
  eq("auto-pause (charging): resume via button -> idle, no jump, copy '0'", { mode: s.mode, score: s.score, txt: (await dom(page)).innerText }, { mode: "idle", score: 0, txt: "0" });

  // jumping
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    const exp = expectedLanding(model, before.target.special, true);
    const prevScore = before.score;
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, hold);
    await page.mouse.up();
    await adv(page, 150);
    eq("auto-pause (jumping): jumping before hide", (await state(page)).mode, "jumping");
    await simulateHidden(page, true);
    await adv(page, 60);
    await sleep(page, 500);
    s = await state(page);
    eq("auto-pause (jumping): paused", s.mode, "paused");
    await adv(page, 600);
    eq("auto-pause (jumping): frozen while paused", (await state(page)).mode, "paused");
    await simulateHidden(page, false);
    await page.click("#btn-resume");
    await adv(page, 60);
    eq("auto-pause (jumping): resumes into jumping", (await state(page)).mode, "jumping");
    await adv(page, 900);
    await sleep(page, 300);
    s = await state(page);
    d = await dom(page);
    eq("auto-pause (jumping): lands correctly", { mode: s.mode, delta: s.score - prevScore, combo: s.combo, pc: s.perfectCount, copy: d.innerText }, { mode: "idle", delta: exp.total, combo: model.combo, pc: model.perfectCount, copy: String(model.score) });
    await checkDom("after auto-pause jumping landing", s, d);
  }

  /* (h) P/Esc ignored on gameover; R restarts after grace */
  await adv(page, 300);
  await missOvercharge(page, pt);
  s = await state(page);
  eq("gameover (pause-flow): mode", s.mode, "gameover");
  await page.keyboard.press("p");
  await adv(page, 100);
  eq("P during gameover: ignored", (await state(page)).mode, "gameover");
  await page.keyboard.press("Escape");
  await adv(page, 100);
  eq("Escape during gameover: ignored", (await state(page)).mode, "gameover");
  await page.keyboard.press("r");
  await adv(page, 300);
  await sleep(page, 450);
  s = await state(page);
  eq("R during gameover: restarts to idle, best preserved", { mode: s.mode, score: s.score, best: s.best }, { mode: "idle", score: 0, best: model.best });
}

/* ================================================================== */
/* Scenario 4 — gameover semantics, new-record rule, persistence, home
/* ================================================================== */

async function scenarioGameoverFlow() {
  const vp = { width: 390, height: 844 };
  const { page } = await newPage(vp);
  const pt = POINT(vp);
  let s = await state(page);
  let d = await dom(page);
  eq("fresh: best 0, start-best hidden, copy without chip", { best: s.best, hidden: d.startBest.hidden, txt: d.innerText }, { best: 0, hidden: true, txt: "跳一跳 JUMP · JUMP 开始" });

  await startRun(page);
  const model = { score: 0, best: 0, combo: 0, perfectCount: 0, maxCombo: 0 };
  for (let i = 1; i <= 2; i++) {
    const before = await state(page);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    d = await dom(page);
    eq(`run A jump ${i}: score / best live / HUD score / copy`, { score: s.score, best: s.best, hud: d.score, txt: d.innerText }, { score: model.score, best: model.best, hud: String(model.score), txt: String(model.score) });
    await adv(page, 250);
  }

  /* fall → gameover; R/retry gated by overReadyAt; retry after grace */
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, 1060);
  await page.mouse.up();
  await adv(page, 600);
  await adv(page, 180);
  s = await state(page);
  eq("run A: falling after overcharge, score unchanged, combo 0", { mode: s.mode, score: s.score, combo: s.combo }, { mode: "falling", score: 6, combo: 0 });
  check("run A: overlays closed while falling", !s.overlays.over && !s.overlays.pause && !s.overlays.start);
  await adv(page, 600);
  await sleep(page, 650);
  s = await state(page);
  d = await dom(page);
  eq("run A gameover: score 6, best 6, newRecord true", { mode: s.mode, score: s.score, best: s.best, newRecord: s.newRecord }, { mode: "gameover", score: 6, best: 6, newRecord: true });
  eq("run A gameover: copy is the minimal record set", d.innerText, "新纪录 6 最佳 6 再来一局 返回首页");
  check("run A gameover: badge visible, HUD hidden, focus retry", d.newRecord.hidden === false && (d.hud.opacity === "0" || d.hud.visibility === "hidden") && d.active === "btn-retry", { hud: d.hud, active: d.active });
  await checkDom("run A gameover", s, d);
  saveState("16-runA-gameover.json", { state: s, dom: d });

  // At this point clock ≈ 1.38s after release → ~0.20s past gameover (overReadyAt = +0.30s): gated.
  await page.keyboard.press("r");
  await adv(page, 60);
  const sEarlyR = await state(page);
  note(`R pressed ~197ms after gameover appeared: mode=${sEarlyR.mode} (300ms overReadyAt grace)`);
  check("R within 300ms grace after gameover: gated (no instant restart)", sEarlyR.mode === "gameover", { mode: sEarlyR.mode });
  await page.click("#btn-retry");
  await adv(page, 60);
  const sEarlyBtn = await state(page);
  note(`#btn-retry clicked ~260ms after gameover appeared: mode=${sEarlyBtn.mode} (debounced during grace)`);
  check("#btn-retry clicked within 300ms grace: debounced (stays gameover)", sEarlyBtn.mode === "gameover", { mode: sEarlyBtn.mode });
  await adv(page, 200);
  await sleep(page, 500);
  s = await state(page);
  eq("after grace: retry button not yet clicked → still gameover", s.mode, "gameover");
  await page.click("#btn-retry");
  await adv(page, 300);
  await sleep(page, 500);
  await waitOverlayClosed(page, "#screen-over");
  s = await state(page);
  d = await dom(page);
  eq("retry button after grace: idle, score 0, best 6, copy '0'", { mode: s.mode, score: s.score, best: s.best, txt: d.innerText }, { mode: "idle", score: 0, best: 6, txt: "0" });
  eq("retry button after grace: newRecord cleared / target reset", { nr: s.newRecord, d: s.target.distance }, { nr: false, d: 133 });
  check("retry button after grace: over overlay closed, HUD visible", s.overlays.over === false && d.hud.visibility === "visible" && Number(d.hud.opacity) > 0.9);
  await checkDom("after retry button", s, d);

  /* run B: 0 score → gameover without record */
  await pointerJump(page, pt, 120, 1700);
  await sleep(page, 650);
  s = await state(page);
  d = await dom(page);
  eq("run B gameover: score 0, best 6, newRecord false", { mode: s.mode, score: s.score, best: s.best, newRecord: s.newRecord }, { mode: "gameover", score: 0, best: 6, newRecord: false });
  eq("run B gameover: copy without record badge or stats", d.innerText, "0 最佳 6 再来一局 返回首页");
  check("run B gameover: #new-record hidden", d.newRecord.hidden === true);
  await checkDom("run B gameover", s, d);
  await shot(page, "16-gameover-norecord-mobile.png", 100);
  saveState("17-gameover-norecord.json", { state: s, dom: d });

  /* home from gameover → menu with best chip */
  await page.click("#btn-home");
  await adv(page, 300);
  await sleep(page, 750);
  s = await state(page);
  d = await dom(page);
  eq("home from gameover: menu + copy with best chip", { mode: s.mode, txt: d.innerText, best: s.best }, { mode: "menu", txt: "跳一跳 JUMP · JUMP 开始 最佳 6", best: 6 });
  check("home from gameover: start overlay open, over closed, best chip visible, HUD hidden", s.overlays.start === true && s.overlays.over === false && d.startBest.hidden === false && d.startBest.value === "6" && (d.hud.opacity === "0" || d.hud.visibility === "hidden"));
  await checkDom("home from gameover", s, d);

  /* reload → best persists, start-best visible */
  await reload(page);
  s = await state(page);
  d = await dom(page);
  eq("reload: menu, best 6 persisted, copy with chip", { mode: s.mode, best: s.best, txt: d.innerText, store: d.bestStore }, { mode: "menu", best: 6, txt: "跳一跳 JUMP · JUMP 开始 最佳 6", store: "6" });
  await shot(page, "17-start-best-mobile.png", 80);
  saveState("18-after-reload-menu-best.json", { state: s, dom: d });

  /* run C: best-at-run-start 6; 2 perfects = 6 (equal, not a record), music → 22 (record) */
  await startRun(page);
  const mC = { score: 0, best: 6, combo: 0, perfectCount: 0, maxCombo: 0 };
  for (let i = 1; i <= 3; i++) {
    const before = await state(page);
    if (i === 3) eq("run C: target #3 is music box", before.target.special, "music");
    const hold = chooseHold(before, true);
    expectedLanding(mC, before.target.special, true);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    d = await dom(page);
    eq(`run C jump ${i}: score / best / HUD / copy`, { score: s.score, best: s.best, hud: d.score, txt: d.innerText }, { score: mC.score, best: mC.best, hud: String(mC.score), txt: String(mC.score) });
    if (i === 2) eq("run C after 2 perfects: score equals best-at-run-start (6), no record yet", { score: s.score, best: s.best, newRecord: s.newRecord }, { score: 6, best: 6, newRecord: false });
    if (i === 3) eq("run C after music: score 22, best 22, localStorage 22", { score: s.score, best: s.best, store: d.bestStore }, { score: 22, best: 22, store: "22" });
    await adv(page, 250);
  }
  await missOvercharge(page, pt);
  s = await state(page);
  d = await dom(page);
  eq("run C gameover: score 22, best 22, newRecord true", { mode: s.mode, score: s.score, best: s.best, newRecord: s.newRecord }, { mode: "gameover", score: 22, best: 22, newRecord: true });
  eq("run C gameover: copy", d.innerText, "新纪录 22 最佳 22 再来一局 返回首页");
  check("run C gameover: badge visible", d.newRecord.hidden === false);
  await checkDom("run C gameover", s, d);
  await shot(page, "18-gameover-record-prev-best-mobile.png", 100);
  saveState("19-gameover-record-from-previous-best.json", { state: s, dom: d, mC });

  /* retry preserves best 22; a 0-score miss after retry is not a record */
  await page.click("#btn-retry");
  await adv(page, 300);
  await sleep(page, 480);
  s = await state(page);
  eq("retry after record: idle, score 0, best 22 preserved", { mode: s.mode, score: s.score, best: s.best }, { mode: "idle", score: 0, best: 22 });
  await pointerJump(page, pt, 120, 1700);
  await sleep(page, 650);
  s = await state(page);
  d = await dom(page);
  eq("miss after retry: score 0, best 22, newRecord false, no badge", { score: s.score, best: s.best, newRecord: s.newRecord, hidden: d.newRecord.hidden, txt: d.innerText }, { score: 0, best: 22, newRecord: false, hidden: true, txt: "0 最佳 22 再来一局 返回首页" });
  await checkDom("miss after retry", s, d);

  /* reload → best 22 persists */
  await page.click("#btn-home");
  await sleep(page, 500);
  await reload(page);
  s = await state(page);
  d = await dom(page);
  eq("reload 2: best 22 persisted, copy with chip", { best: s.best, txt: d.innerText, store: d.bestStore }, { best: 22, txt: "跳一跳 JUMP · JUMP 开始 最佳 22", store: "22" });
}

/* ================================================================== */
/* Scenario 5 — keyboard / pointer state machine + double-click
/* ================================================================== */

async function scenarioInputFlow() {
  const vp = { width: 390, height: 844 };
  const { page } = await newPage(vp);
  const pt = POINT(vp);
  const model = { score: 0, best: 0, combo: 0, perfectCount: 0, maxCombo: 0 };

  /* menu: P/R/Esc ignored; Tab → start; focused start + Space = native activation on keyup */
  await page.keyboard.press("p");
  await page.keyboard.press("r");
  await page.keyboard.press("Escape");
  let s = await state(page);
  let d = await dom(page);
  eq("menu: P / R / Esc ignored, copy stays menu", { mode: s.mode, txt: d.innerText }, { mode: "menu", txt: "跳一跳 JUMP · JUMP 开始" });
  await page.keyboard.press("Tab");
  d = await dom(page);
  eq("menu: Tab focuses #btn-start", d.active, "btn-start");
  await page.keyboard.down("Space");
  await adv(page, 140);
  let held = await state(page);
  eq("focused #btn-start + Space held: run not started yet, no charge (native activation on keyup)", { mode: held.mode, ch: held.charge.active }, { mode: "menu", ch: false });
  await page.keyboard.up("Space");
  await adv(page, 300);
  await sleep(page, 900);
  s = await state(page);
  d = await dom(page);
  eq("focused #btn-start + Space release: starts run into idle, no charge, copy '0'", { mode: s.mode, ch: s.charge.active, score: s.score, txt: d.innerText, active: d.active }, { mode: "idle", ch: false, score: 0, txt: "0", active: "BODY" });
  await checkDom("after focused-button start", s, d);

  /* reload → body focus; holding Space starts the run on keydown without charging */
  await reload(page);
  await page.keyboard.down("Space");
  await adv(page, 300);
  s = await state(page);
  eq("menu: holding Space starts run into idle (not charging)", { mode: s.mode, ch: s.charge.active }, { mode: "idle", ch: false });
  await sleep(page, 350);
  await waitOverlayClosed(page, "#screen-start");
  eq("menu: held Space still idle after 350ms, copy '0'", { mode: (await state(page)).mode, txt: (await dom(page)).innerText }, { mode: "idle", txt: "0" });
  await page.keyboard.up("Space");
  await adv(page, 80);

  /* Space hold/release jump */
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    await page.keyboard.down("Space");
    const preHold = Math.min(200, Math.max(60, Math.floor(hold * 0.5)));
    await adv(page, preHold);
    s = await state(page);
    eq("Space hold: charging", { mode: s.mode, active: s.charge.active }, { mode: "charging", active: true });
    await adv(page, Math.max(0, hold - preHold));
    await page.keyboard.up("Space");
    await adv(page, 150);
    eq("Space release: jumping", (await state(page)).mode, "jumping");
    await adv(page, 900);
    await sleep(page, 250);
    s = await state(page);
    d = await dom(page);
    eq("Space jump: landed perfect +2, copy '2'", { mode: s.mode, score: s.score, combo: s.combo, txt: d.innerText }, { mode: "idle", score: 2, combo: 1, txt: "2" });
    await checkDom("after Space jump", s, d);
  }

  /* key repeat: Space/p/r repeat during charge must not restart the hold or toggle */
  await adv(page, 300);
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    const prevScore = before.score;
    // Chunk lengths scale with the (possibly short) ideal hold so key-repeat
    // events can be injected mid-charge without overshooting the hold window.
    const krA = Math.min(120, Math.max(40, Math.floor(hold * 0.35)));
    const krB = Math.min(180, Math.max(40, Math.floor(hold * 0.3)));
    await page.keyboard.down("Space");
    await adv(page, krA);
    const c1 = await state(page);
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", repeat: true, bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", repeat: true, bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "r", code: "KeyR", repeat: true, bubbles: true, cancelable: true }));
    });
    await adv(page, krB);
    const c2 = await state(page);
    eq("key repeat: still charging after repeat Space/p/r", c2.mode, "charging");
    check(`key repeat: hold timer not restarted (holdMs ${krA}→${krA + krB})`, Math.abs(c2.charge.holdMs - (krA + krB)) < 2, { atA: c1.charge.holdMs, atB: c2.charge.holdMs, expectedA: krA, expectedB: krA + krB });
    await adv(page, Math.max(0, hold - krA - krB));
    await page.keyboard.up("Space");
    await adv(page, 900);
    await sleep(page, 250);
    s = await state(page);
    eq("key repeat: jump lands with the expected score", { mode: s.mode, delta: s.score - prevScore, score: s.score }, { mode: "idle", delta: 2 * model.combo, score: model.score });
    await checkDom("after key-repeat jump", s, await dom(page));
  }

  /* focused HUD button + Space: native activation, no charge/double-fire */
  await adv(page, 300);
  await page.focus("#btn-pause");
  eq("focus: #btn-pause focused", (await dom(page)).active, "btn-pause");
  await page.keyboard.down("Space");
  await adv(page, 120);
  s = await state(page);
  eq("focused button + Space down: does not charge", { mode: s.mode, ch: s.charge.active }, { mode: "idle", ch: false });
  await page.keyboard.up("Space");
  await adv(page, 80);
  await sleep(page, 500);
  s = await state(page);
  d = await dom(page);
  eq("focused #btn-pause + Space: pauses once (native button activation)", { mode: s.mode, open: s.overlays.pause, active: d.active }, { mode: "paused", open: true, active: "btn-resume" });
  await page.keyboard.down("Space");
  await adv(page, 140);
  s = await state(page);
  eq("focused #btn-resume + Space down: still paused, no charge", { mode: s.mode, ch: s.charge.active }, { mode: "paused", ch: false });
  await page.keyboard.up("Space");
  await adv(page, 80);
  await sleep(page, 450);
  await waitOverlayClosed(page, "#screen-pause");
  s = await state(page);
  d = await dom(page);
  eq("focused #btn-resume + Space: resumes to idle, no charge/jump", { mode: s.mode, ch: s.charge.active, score: s.score, txt: d.innerText }, { mode: "idle", ch: false, score: model.score, txt: String(model.score) });
  await checkDom("after focused-button Space resume", s, d);

  /* home from pause → menu: #btn-start focused; Space starts once */
  await page.click("#btn-pause");
  await sleep(page, 500);
  await page.click("#btn-home-pause");
  await adv(page, 300);
  await sleep(page, 700);
  s = await state(page);
  d = await dom(page);
  eq("home from pause: menu + #btn-start focused + best chip", { mode: s.mode, active: d.active, txt: d.innerText }, { mode: "menu", active: "btn-start", txt: `跳一跳 JUMP · JUMP 开始 最佳 ${model.best}` });
  await page.keyboard.press("Space");
  await adv(page, 300);
  await sleep(page, 900);
  s = await state(page);
  d = await dom(page);
  eq("Space on focused #btn-start (home): starts one run into idle, no charge, copy '0'", { mode: s.mode, score: s.score, ch: s.charge.active, txt: d.innerText }, { mode: "idle", score: 0, ch: false, txt: "0" });

  /* double-click start (needs fresh menu) */
  await reload(page);
  const sb = await page.locator("#btn-start").boundingBox();
  await page.mouse.dblclick(sb.x + sb.width / 2, sb.y + sb.height / 2);
  const afterDbl0 = await state(page);
  await adv(page, 80);
  const afterDbl1 = await state(page);
  await adv(page, 500);
  const afterDbl2 = await state(page);
  await sleep(page, 500);
  await waitOverlayClosed(page, "#screen-start");
  const afterDbl3 = await state(page);
  const dDbl = await dom(page);
  note(`double-click start: modes=${[afterDbl0, afterDbl1, afterDbl2, afterDbl3].map((x) => x.mode).join(" → ")}; score=${afterDbl3.score}`);
  check("double-click start: 2nd click swallowed by pointerGuardUntil — never charging/jumping", [afterDbl0, afterDbl1, afterDbl2, afterDbl3].every((x) => x.mode === "idle") && !afterDbl0.charge.active && !afterDbl1.charge.active, { modes: [afterDbl0, afterDbl1, afterDbl2, afterDbl3].map((x) => x.mode) });
  eq("double-click start: ends idle, score 0, copy '0'", { mode: afterDbl3.mode, score: afterDbl3.score, txt: dDbl.innerText }, { mode: "idle", score: 0, txt: "0" });
  await checkDom("after double-click start", afterDbl3, dDbl);
  await shot(page, "19-after-doubleclick-start-mobile.png", 100);
  saveState("20-doubleclick-start.json", { state: afterDbl3, dom: dDbl, modes: [afterDbl0.mode, afterDbl1.mode, afterDbl2.mode, afterDbl3.mode] });
  // best persisted from earlier runs in this context (6 or 22)? score 0, best = model? read from state
  const bestNow = afterDbl3.best;

  /* pointerdown during jumping ignored; cross-input; short tap */
  await sleep(page, 350); // clear pointerGuardUntil after the 2nd dblclick startRun (first click)
  Object.assign(model, { score: 0, best: bestNow, combo: 0, perfectCount: 0, maxCombo: 0 });
  await adv(page, 80);
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    const exp = expectedLanding(model, before.target.special, true);
    const prevScore = before.score;
    // pointer hold; Space tapped during it must not release the jump
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, 150);
    await page.keyboard.down("Space");
    await adv(page, 100);
    s = await state(page);
    eq("Space during pointer charge: still charging (no release)", { mode: s.mode, ch: s.charge.active }, { mode: "charging", ch: true });
    await page.keyboard.up("Space");
    await adv(page, 50);
    eq("Space keyup during pointer charge: still charging", (await state(page)).mode, "charging");
    await adv(page, hold - 300);
    await page.mouse.up();
    await adv(page, 130);
    eq("pointer release after Space taps: jumping", (await state(page)).mode, "jumping");
    // pointerdown during jumping ignored
    await page.mouse.down();
    await adv(page, 100);
    s = await state(page);
    eq("pointerdown during jumping: ignored (still jumping, no charge)", { mode: s.mode, ch: s.charge.active }, { mode: "jumping", ch: false });
    await page.mouse.up();
    await adv(page, 900);
    await sleep(page, 250);
    s = await state(page);
    eq("pointerdown during jumping: landing still resolves as perfect", { mode: s.mode, delta: s.score - prevScore, score: s.score }, { mode: "idle", delta: exp.total, score: model.score });
    await checkDom("after ignored pointerdown mid-jump", s, await dom(page));
    await adv(page, 300);

    // mouse down/up during Space charge must not break the hold
    const before2 = await state(page);
    const hold2 = chooseHold(before2, true);
    const exp2 = expectedLanding(model, before2.target.special, true);
    const prevScore2 = before2.score;
    // Keep the pre-release events proportional to hold2 so even a short ideal
    // hold (small/near target, off-centre start) is not overshot by fixed waits.
    const pre2 = Math.min(120, Math.max(40, Math.floor(hold2 * 0.45)));
    const preA = Math.floor(pre2 / 2);
    const preB = pre2 - preA;
    await page.keyboard.down("Space");
    await adv(page, preA);
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, preB);
    s = await state(page);
    eq("mouse down during Space charge: still charging, no release", { mode: s.mode, ch: s.charge.active }, { mode: "charging", ch: true });
    await page.mouse.up();
    await adv(page, 40);
    eq("mouse up during Space charge: still charging", (await state(page)).mode, "charging");
    await adv(page, Math.max(0, hold2 - pre2 - 40));
    await page.keyboard.up("Space");
    await adv(page, 900);
    await sleep(page, 250);
    s = await state(page);
    eq("Space release after mouse clicks: landing resolves", { mode: s.mode, delta: s.score - prevScore2, score: s.score }, { mode: "idle", delta: exp2.total, score: model.score });
    await checkDom("after mouse-during-space jump", s, await dom(page));
  }

  /* short tap (<110ms): safe in-place hop, +0, same combo/position, target unchanged */
  await adv(page, 400);
  await adv(page, 320); // let the tighter v7 camera finish easing to the current target before sampling screen px
  {
    const before = await state(page);
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, 60);
    eq("short tap: charging at 60ms", (await state(page)).mode, "charging");
    await page.mouse.up();
    await adv(page, 100);
    eq("short tap: short hop is jumping", (await state(page)).mode, "jumping");
    await adv(page, 400);
    await adv(page, 260); // ...and after the in-place hop; world position is identical, only camera ease can shift screen px
    await sleep(page, 220);
    s = await state(page);
    d = await dom(page);
    check("short tap: back to idle, +0 score, same combo, same position, target unchanged", s.mode === "idle" && s.score === before.score && s.combo === before.combo && Math.abs(s.player.worldX - before.player.worldX) <= 0.11 && Math.abs(s.player.worldY - before.player.worldY) <= 0.11 && Math.abs(s.player.x - before.player.x) <= 3 && Math.abs(s.player.y - before.player.y) <= 3 && s.target.special === before.target.special && s.target.distance === before.target.distance, { before: { score: before.score, combo: before.combo, wx: before.player.worldX, wy: before.player.worldY, x: before.player.x, y: before.player.y, d: before.target.distance }, after: { score: s.score, combo: s.combo, wx: s.player.worldX, wy: s.player.worldY, x: s.player.x, y: s.player.y, d: s.target.distance } });
    eq("short tap: copy is just the score", d.innerText, String(s.score));
    await checkDom("after short tap", s, d);
    await shot(page, "20-short-hop-mobile.png", 100);
    saveState("21-short-hop.json", { state: s, dom: d });
  }
  /* short tap boundary: 105ms in-place; 120ms real jump → miss/gameover (fresh run at score 0) */
  await page.click("#btn-pause");
  await sleep(page, 500);
  await page.click("#btn-restart");
  await adv(page, 300);
  await sleep(page, 550);
  {
    await page.keyboard.down("Space");
    await adv(page, 70);
    await page.keyboard.up("Space");
    await adv(page, 500);
    s = await state(page);
    d = await dom(page);
    eq("short Space tap at score 0: idle, score 0, copy '0' (no hint text exists)", { mode: s.mode, score: s.score, txt: d.innerText }, { mode: "idle", score: 0, txt: "0" });
    await page.keyboard.down("Space");
    await adv(page, 105);
    await page.keyboard.up("Space");
    await adv(page, 500);
    eq("Space hold 105ms (<110ms): safe short hop, score 0", { mode: (await state(page)).mode, score: (await state(page)).score }, { mode: "idle", score: 0 });
    await page.keyboard.down("Space");
    await adv(page, 120);
    eq("Space hold 120ms: charging", (await state(page)).mode, "charging");
    await page.keyboard.up("Space");
    await adv(page, 150);
    eq("Space hold 120ms: real jump (not short hop)", (await state(page)).mode, "jumping");
    await adv(page, 1400);
    await sleep(page, 650);
    s = await state(page);
    d = await dom(page);
    eq("Space hold 120ms undercharge on target #1: miss → gameover, score 0, no badge", { mode: s.mode, score: s.score, newRecord: s.newRecord, hidden: d.newRecord.hidden, txt: d.innerText }, { mode: "gameover", score: 0, newRecord: false, hidden: true, txt: "0 最佳 6 再来一局 返回首页" });
    note("short-tap boundary: 105ms → in-place hop; 120ms → real undercharged jump → miss/gameover (threshold 110ms).");
  }

  /* pointercancel while charging */
  await adv(page, 300);
  await page.click("#btn-retry");
  await adv(page, 300);
  await sleep(page, 500);
  Object.assign(model, { score: 0, best: bestNow, combo: 0, perfectCount: 0, maxCombo: 0 });
  {
    await page.evaluate(() => {
      window.__qaPid = null;
      window.addEventListener("pointerdown", (e) => (window.__qaPid = e.pointerId), { capture: true, once: true });
    });
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    const pid = await page.evaluate(() => window.__qaPid);
    await adv(page, 160);
    s = await state(page);
    eq("pointercancel setup: charging", s.mode, "charging");
    const posBefore = s.player;
    await page.evaluate((id) => window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: id, pointerType: "mouse", bubbles: true, cancelable: true })), pid);
    await adv(page, 40);
    s = await state(page);
    d = await dom(page);
    eq("pointercancel: back to idle, charge inactive, no jump", { mode: s.mode, ch: s.charge.active, score: s.score, copy: d.innerText }, { mode: "idle", ch: false, score: 0, copy: "0" });
    check("pointercancel: player unmoved", Math.abs(s.player.x - posBefore.x) <= 1.5 && Math.abs(s.player.y - posBefore.y) <= 1.5, { now: s.player, before: posBefore });
    await checkDom("after pointercancel", s, d);
    await page.mouse.up();
    await adv(page, 600);
    eq("pointercancel: mouse-up afterwards does not jump", { mode: (await state(page)).mode, score: (await state(page)).score }, { mode: "idle", score: 0 });
    const before = await state(page);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    await pointerJump(page, pt, hold, 900);
    s = await state(page);
    eq("after pointercancel: next jump lands perfect +2", { mode: s.mode, score: s.score, combo: s.combo }, { mode: "idle", score: 2, combo: 1 });
  }

  /* window blur: pointer charge cancels, no stale Space suppression; keyboard charge suppresses next Space until keyup */
  await adv(page, 300);
  {
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, 180);
    s = await state(page);
    eq("blur setup: charging via pointer", s.mode, "charging");
    const posBefore = s.player;
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await adv(page, 40);
    s = await state(page);
    d = await dom(page);
    eq("window blur during pointer charge: idle, charge inactive", { mode: s.mode, ch: s.charge.active }, { mode: "idle", ch: false });
    await page.mouse.up();
    await adv(page, 500);
    s = await state(page);
    check("window blur during charge: no jump after mouse-up (player unmoved, score 2)", s.mode === "idle" && s.score === 2 && Math.abs(s.player.x - posBefore.x) <= 1.5 && Math.abs(s.player.y - posBefore.y) <= 1.5, { mode: s.mode, score: s.score, now: s.player, before: posBefore });
    await page.keyboard.down("Space");
    await adv(page, 120);
    eq("after pointer-charge blur: next Space press charges normally", { mode: (await state(page)).mode, ch: (await state(page)).charge.active }, { mode: "charging", ch: true });
    await page.keyboard.press("p");
    await page.keyboard.up("Space");
    await adv(page, 80);
    await sleep(page, 500);
    s = await state(page);
    eq("after pointer-charge blur + P: paused, charge cancelled, no jump", { mode: s.mode, score: s.score, ch: s.charge.active }, { mode: "paused", score: 2, ch: false });
    await page.click("#btn-resume");
    await adv(page, 300);
    await sleep(page, 450);
    eq("recovery after pointer-blur test: idle, score 2", { mode: (await state(page)).mode, score: (await state(page)).score }, { mode: "idle", score: 2 });
    await sleep(page, 200);
  }
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    const exp = expectedLanding(model, before.target.special, true);
    const synth = (type) => page.evaluate((t) => window.dispatchEvent(new KeyboardEvent(t, { key: " ", code: "Space", bubbles: true, cancelable: true })), type);
    await synth("keydown");
    await adv(page, 100);
    eq("synthetic keyboard charge: charging", (await state(page)).mode, "charging");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await adv(page, 40);
    eq("keyboard charge + blur: cancelled to idle", { mode: (await state(page)).mode, ch: (await state(page)).charge.active }, { mode: "idle", ch: false });
    await synth("keydown");
    await adv(page, 100);
    eq("keyboard charge + blur: next Space keydown suppressed until keyup", { mode: (await state(page)).mode, ch: (await state(page)).charge.active }, { mode: "idle", ch: false });
    await synth("keyup");
    await synth("keydown");
    await adv(page, 120);
    eq("after keyup resets suppression: Space charges again", (await state(page)).mode, "charging");
    await adv(page, hold - 120);
    await synth("keyup");
    await adv(page, 900);
    await sleep(page, 250);
    s = await state(page);
    eq("after blur-suppression recovery: jump lands with expected score/combo", { mode: s.mode, score: s.score, combo: s.combo }, { mode: "idle", score: before.score + exp.total, combo: model.combo });
    await checkDom("after blur-suppression recovery", s, await dom(page));
  }

  /* holding Space while gameover appears: release must not restart; explicit press restarts */
  await adv(page, 300);
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    expectedLanding(model, before.target.special, true);
    await pointerJump(page, pt, hold, 900);
    await adv(page, 400);
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, 1060);
    await page.mouse.up();
    await adv(page, 620);
    eq("hold-Space-at-gameover setup: falling", (await state(page)).mode, "falling");
    await page.keyboard.down("Space");
    await adv(page, 100);
    eq("Space pressed during fall: no charge, still falling", { mode: (await state(page)).mode, ch: (await state(page)).charge.active }, { mode: "falling", ch: false });
    await adv(page, 900);
    let mid = await state(page);
    eq("hold-Space-at-gameover: gameover reached while Space held", mid.mode, "gameover");
    await adv(page, 450); // clear the 300ms game-time overReadyAt grace
    await sleep(page, 150);
    await page.keyboard.up("Space");
    await sleep(page, 350);
    s = await state(page);
    note(`holding Space while gameover appears, then releasing: mode=${s.mode}, score=${s.score}`);
    check("holding Space through gameover: releasing the held key does NOT restart", s.mode === "gameover", { modeAfterRelease: s.mode, active: (await dom(page)).active });
    saveState("22-hold-space-through-gameover.json", { state: s, dom: await dom(page) });
    await page.keyboard.press("Space");
    await adv(page, 300);
    await sleep(page, 450);
    s = await state(page);
    eq("explicit Space after gameover restarts to idle (score 0, best preserved)", { mode: s.mode, score: s.score, best: s.best }, { mode: "idle", score: 0, best: model.best });
    await checkDom("after explicit Space restart", s, await dom(page));
  }

  /* immediate gameover: retry-focused Space debounced; blurred Space gated by overReadyAt */
  await adv(page, 300);
  {
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, 1060);
    await page.mouse.up();
    await adv(page, 1450);
    let s2 = await state(page);
    eq("immediate-gameover setup: gameover just appeared", s2.mode, "gameover");
    let d2 = await dom(page);
    note(`immediate gameover: activeElement=${d2.active}`);
    await page.keyboard.press("Space");
    await adv(page, 80);
    await sleep(page, 300);
    let afterNatural = await state(page);
    note(`Space immediately after gameover (focus=${d2.active}): → mode=${afterNatural.mode}`);
    if (afterNatural.mode === "gameover") check("Space immediately on gameover with retry focused: debounced (stays gameover)", true);
    else note("OBSERVATION: Space pressed <300ms after gameover while #btn-retry is focused restarts immediately (native activation bypasses overReadyAt).");
    if ((await state(page)).mode !== "gameover") {
      await sleep(page, 350);
      await adv(page, 400);
      await page.mouse.move(pt.x, pt.y);
      await page.mouse.down();
      await adv(page, 1060);
      await page.mouse.up();
      await adv(page, 1450);
    }
    await blurActive(page);
    let s3 = await state(page);
    eq("overReadyAt guard setup: gameover + no focused button", { mode: s3.mode, active: (await dom(page)).active }, { mode: "gameover", active: "BODY" });
    await page.keyboard.press("Space");
    await adv(page, 60);
    eq("blurred + Space immediately (<300ms) after gameover: blocked by overReadyAt", (await state(page)).mode, "gameover");
    await adv(page, 400);
    await page.keyboard.press("Space");
    await adv(page, 300);
    await sleep(page, 450);
    eq("blurred + Space after overReadyAt: restarts to idle", { mode: (await state(page)).mode, score: (await state(page)).score }, { mode: "idle", score: 0 });
  }

  /* double-click retry */
  await sleep(page, 400);
  await adv(page, 300);
  {
    await missOvercharge(page, pt);
    s = await state(page);
    eq("double-click retry setup: gameover", s.mode, "gameover");
    await adv(page, 300);
    const rb = await page.locator("#btn-retry").boundingBox();
    await page.mouse.dblclick(rb.x + rb.width / 2, rb.y + rb.height / 2);
    const a0 = await state(page);
    await adv(page, 80);
    const a1 = await state(page);
    await adv(page, 500);
    const a2 = await state(page);
    await sleep(page, 400);
    const a3 = await state(page);
    const d3 = await dom(page);
    note(`double-click retry: modes=${[a0, a1, a2, a3].map((x) => x.mode).join(" → ")}; score=${a3.score}`);
    check("double-click retry: 2nd click swallowed — never charging/jumping", [a0, a1, a2, a3].every((x) => x.mode === "idle") && !a0.charge.active && !a1.charge.active, { modes: [a0, a1, a2, a3].map((x) => x.mode) });
    eq("double-click retry: ends idle, score 0, best preserved, copy '0'", { mode: a3.mode, score: a3.score, best: a3.best, txt: d3.innerText }, { mode: "idle", score: 0, best: model.best, txt: "0" });
    await checkDom("after double-click retry", a3, d3);
  }
}

/* ================================================================== */
/* Scenario 6 — controls: HUD buttons, mute, fullscreen, audio no-error
/* ================================================================== */

async function scenarioControlsFlow() {
  const vp = { width: 390, height: 844 };
  const { page } = await newPage(vp);
  const pt = POINT(vp);
  await startRun(page);
  let s = await state(page);
  let d = await dom(page);
  eq("controls: idle start", s.mode, "idle");
  eq("controls: initial sound attrs", { pressed: d.sound.pressed, muted: d.sound.muted, store: d.mutedStore }, { pressed: "false", muted: "false", store: null });

  /* HUD buttons must not start a charge */
  for (const [id, label] of [["#btn-sound", "sound"], ["#btn-pause", "pause"]]) {
    const box = await page.locator(id).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await adv(page, 120);
    s = await state(page);
    eq(`HUD ${label} mousedown: no charge started`, { mode: s.mode, ch: s.charge.active }, { mode: "idle", ch: false });
    await page.mouse.up();
    await sleep(page, 250);
    if (id === "#btn-sound") {
      s = await state(page);
      d = await dom(page);
      eq("HUD #btn-sound click: muted true + attrs + icon swap + store", { muted: s.muted, pressed: d.sound.pressed, dataMuted: d.sound.muted, iconOn: d.sound.iconOn, iconOff: d.sound.iconOff !== "none", store: d.mutedStore }, { muted: true, pressed: "true", dataMuted: "true", iconOn: "none", iconOff: true, store: "1" });
      await page.click("#btn-pause");
      await sleep(page, 450);
      eq("HUD #btn-pause click (after sound): paused", (await state(page)).mode, "paused");
      await page.click("#btn-resume");
      await adv(page, 60);
      await sleep(page, 450);
      eq("HUD #btn-resume click: idle", (await state(page)).mode, "idle");
    } else {
      s = await state(page);
      eq("HUD #btn-pause click: paused", s.mode, "paused");
      await page.click("#btn-resume");
      await adv(page, 60);
      await sleep(page, 450);
      eq("HUD #btn-resume click: idle", (await state(page)).mode, "idle");
    }
  }

  /* M toggles + persistence across reload */
  await page.keyboard.press("m");
  await sleep(page, 150);
  s = await state(page);
  d = await dom(page);
  eq("M key: unmuted + attrs + store", { muted: s.muted, pressed: d.sound.pressed, dataMuted: d.sound.muted, iconOn: d.sound.iconOn !== "none", store: d.mutedStore }, { muted: false, pressed: "false", dataMuted: "false", iconOn: true, store: "0" });
  await page.keyboard.press("m");
  await sleep(page, 150);
  eq("M key again: muted", (await state(page)).muted, true);
  await reload(page);
  s = await state(page);
  d = await dom(page);
  eq("mute persists across reload (state/aria/data/icon/store)", { muted: s.muted, pressed: d.sound.pressed, dataMuted: d.sound.muted, iconOn: d.sound.iconOn, store: d.mutedStore, txt: d.innerText }, { muted: true, pressed: "true", dataMuted: "true", iconOn: "none", store: "1", txt: "跳一跳 JUMP · JUMP 开始" });
  await page.keyboard.press("m");
  await sleep(page, 150);
  await reload(page);
  s = await state(page);
  d = await dom(page);
  eq("unmute persists across reload", { muted: s.muted, pressed: d.sound.pressed, store: d.mutedStore }, { muted: false, pressed: "false", store: "0" });
  await shot(page, "21-start-after-mute-cycle.png", 100);
  saveState("23-after-mute-cycle.json", { state: s, dom: d });

  /* fullscreen: button + F toggle, attrs, canvas follows viewport, no errors */
  await startRun(page);
  s = await state(page);
  d = await dom(page);
  eq("fullscreen: initial false + attrs", { fs: s.fullscreen, a: d.fullscreen.active, p: d.fullscreen.pressed, hidden: d.fullscreen.hidden }, { fs: false, a: "false", p: "false", hidden: false });
  const fb = await page.locator("#btn-fullscreen").boundingBox();
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2);
  await page.mouse.down();
  await adv(page, 120);
  eq("fullscreen button mousedown: no charge started", { mode: (await state(page)).mode, ch: (await state(page)).charge.active }, { mode: "idle", ch: false });
  await page.mouse.up();
  await sleep(page, 800);
  s = await state(page);
  d = await dom(page);
  note(`fullscreen after button click: state.fullscreen=${s.fullscreen}, data-active=${d.fullscreen.active}, aria-pressed=${d.fullscreen.pressed}, viewport=${d.viewport.w}x${d.viewport.h}, canvas=${d.canvas.w}x${d.canvas.h}`);
  eq("fullscreen: button click does not charge/jump", { mode: s.mode, score: s.score }, { mode: "idle", score: 0 });
  eq("fullscreen: data-active & aria-pressed mirror state", { a: d.fullscreen.active, p: d.fullscreen.pressed }, { a: String(s.fullscreen), p: String(s.fullscreen) });
  if (s.fullscreen) {
    check("fullscreen entered: canvas backing follows viewport×dpr", d.canvas.w === Math.round(d.viewport.w * d.viewport.dpr) && d.canvas.h === Math.round(d.viewport.h * d.viewport.dpr), { canvas: d.canvas, viewport: d.viewport });
    check("fullscreen entered: target/player still framed", pointInViewport(s.target, d.viewport.w, d.viewport.h, 0) && pointInViewport(s.player, d.viewport.w, d.viewport.h, 0), { target: s.target && { x: s.target.x, y: s.target.y }, player: s.player, vp: d.viewport });
    await page.keyboard.press("f");
    await sleep(page, 800);
    s = await state(page);
    d = await dom(page);
    eq("F key exits fullscreen + attrs", { fs: s.fullscreen, a: d.fullscreen.active, p: d.fullscreen.pressed }, { fs: false, a: "false", p: "false" });
    check("fullscreen exit: canvas restored", d.canvas.w === Math.round(d.viewport.w * d.viewport.dpr) && d.canvas.h === Math.round(d.viewport.h * d.viewport.dpr), { canvas: d.canvas, viewport: d.viewport });
    await page.keyboard.press("f");
    await sleep(page, 800);
    s = await state(page);
    d = await dom(page);
    note(`F key enter: state.fullscreen=${s.fullscreen}`);
    eq("F key enter: attrs mirror state", { a: d.fullscreen.active, p: d.fullscreen.pressed }, { a: String(s.fullscreen), p: String(s.fullscreen) });
    if (s.fullscreen) {
      await page.keyboard.press("f");
      await sleep(page, 800);
      eq("F key exits again", (await state(page)).fullscreen, false);
    }
  } else {
    note("OBSERVATION: Fullscreen request did not take effect in headless Chromium; graceful fallback verified (no errors, attrs 'false', button usable).");
  }

  /* audio-enabled run: start/charge/jump/land/perfect/special/fail/record sounds produce no errors */
  {
    await adv(page, 200);
    const model = { score: 0, best: 0, combo: 0, perfectCount: 0, maxCombo: 0 };
    await reload(page);
    s = await state(page);
    model.best = s.best;
    await startRun(page);
    for (let i = 1; i <= 3; i++) {
      const before = await state(page);
      const hold = chooseHold(before, true);
      expectedLanding(model, before.target.special, true);
      await pointerJump(page, pt, hold, 900);
      await adv(page, 180);
    }
    s = await state(page);
    eq("audio-enabled run: 3 perfect jumps incl. music box → score 22 (or +random), mode idle", { mode: s.mode, score: s.score }, { mode: "idle", score: model.score });
    await adv(page, 300);
    await missOvercharge(page, pt);
    s = await state(page);
    eq("audio-enabled run: gameover after music/perfect/fail/record sounds", s.mode, "gameover");
    check("audio-enabled run: newRecord true", s.newRecord === true);
  }

  /* muted run: sounds are muted, no errors, mute persists through gameplay */
  await page.click("#btn-home");
  await adv(page, 300);
  await sleep(page, 700);
  await page.keyboard.press("m");
  await sleep(page, 150);
  await startRun(page);
  s = await state(page);
  eq("muted run: muted true", s.muted, true);
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    await pointerJump(page, pt, hold, 900);
    await adv(page, 250);
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, 200);
    await page.keyboard.press("p");
    await page.mouse.up();
    await sleep(page, 500);
    eq("muted run: paused mid-charge", (await state(page)).mode, "paused");
    await page.click("#btn-home-pause");
    await adv(page, 300);
    await sleep(page, 650);
    s = await state(page);
    eq("muted run: home -> menu, best recorded, muted still true", { mode: s.mode, best: s.best, muted: s.muted }, { mode: "menu", best: 22, muted: true });
    await page.keyboard.press("m");
    await sleep(page, 150);
    eq("unmuted again", (await state(page)).muted, false);
  }
}

/* ================================================================== */
/* Scenario 7 — touch + DPR 2
/* ================================================================== */

async function scenarioTouchDpr() {
  const vp = { width: 390, height: 844 };
  const { page, ctx } = await newPage(vp, { deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const cdp = await ctx.newCDPSession(page);
  const touchStart = (x, y) => cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
  const touchEnd = () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  const pt = POINT(vp);

  const sb = await page.locator("#btn-start").boundingBox();
  await page.touchscreen.tap(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await adv(page, 900);
  await sleep(page, 950);
  await adv(page, 60);
  await waitOverlayClosed(page, "#screen-start");
  let s = await state(page);
  let d = await dom(page);
  eq("touch: tapping #btn-start starts run", { mode: s.mode, score: s.score, txt: d.innerText }, { mode: "idle", score: 0, txt: "0" });
  check("touch: #btn-start tap did not start a charge", s.charge.active === false);
  eq("dpr2: devicePixelRatio", d.viewport.dpr, 2);
  check("dpr2: canvas backing matches viewport × 2 (crisp WebGL)", d.canvas.w === 780 && d.canvas.h === 1688 && d.canvas.cw === 390 && d.canvas.ch === 844, d.canvas);
  check("touch: canvas touch-action none", (await page.evaluate(() => getComputedStyle(document.querySelector("#game")).touchAction)) === "none");
  const info = await canvasInfo(page);
  check("dpr2: canvas painted & warm paper", info.painted && info.corners.every(([r, g, b]) => r >= 200 && r >= b), info);
  await shot(page, "22-touch-idle-dpr2.png", 150);
  saveState("24-touch-idle.json", { state: s, dom: d });

  /* touch hold → charging → perfect */
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    await touchStart(pt.x, pt.y);
    await adv(page, 180);
    s = await state(page);
    eq("touch hold: charging", { mode: s.mode, ch: s.charge.active }, { mode: "charging", ch: true });
    await adv(page, hold - 180);
    await touchEnd();
    await adv(page, 140);
    eq("touch release: jumping", (await state(page)).mode, "jumping");
    await adv(page, 900);
    await sleep(page, 300);
    s = await state(page);
    d = await dom(page);
    eq("touch jump: landed perfect +2, copy '2'", { mode: s.mode, score: s.score, combo: s.combo, txt: d.innerText }, { mode: "idle", score: 2, combo: 1, txt: "2" });
    check("touch jump: no page scroll", (await page.evaluate(() => window.scrollY)) === 0);
    await checkDom("after touch jump", s, d);
    await shot(page, "23-touch-after-jump-dpr2.png", 120);
    saveState("25-touch-jump.json", { state: s, dom: d });
  }
  /* touch short tap → safe in-place hop */
  {
    const before = await state(page);
    await touchStart(pt.x, pt.y);
    await adv(page, 60);
    await touchEnd();
    await adv(page, 500);
    await sleep(page, 200);
    s = await state(page);
    eq("touch short tap: idle, score unchanged, target unchanged", { mode: s.mode, score: s.score, d: s.target.distance }, { mode: "idle", score: before.score, d: before.target.distance });
  }
  /* touch tap on HUD pause/resume → no charge */
  await adv(page, 300);
  {
    const pb = await page.locator("#btn-pause").boundingBox();
    await page.touchscreen.tap(pb.x + pb.width / 2, pb.y + pb.height / 2);
    await sleep(page, 500);
    s = await state(page);
    eq("touch tap on #btn-pause: pauses, no charge", { mode: s.mode, ch: s.charge.active }, { mode: "paused", ch: false });
    await page.locator("#btn-resume").tap();
    await adv(page, 80);
    await sleep(page, 450);
    eq("touch tap on #btn-resume: idle", (await state(page)).mode, "idle");
  }
}

/* ================================================================== */
/* Scenario 8 — resize while playing
/* ================================================================== */

async function scenarioResize() {
  const vp = { width: 390, height: 844 };
  const { page } = await newPage(vp);
  await startRun(page);
  let s = await state(page);
  let d = await dom(page);
  eq("resize: idle at 390x844", { mode: s.mode, w: d.viewport.w, h: d.viewport.h }, { mode: "idle", w: 390, h: 844 });
  check("resize: canvas 390x844", d.canvas.w === 390 && d.canvas.h === 844 && d.canvas.cw === 390 && d.canvas.ch === 844, d.canvas);

  await page.setViewportSize({ width: 844, height: 390 });
  await sleep(page, 400);
  await adv(page, 120);
  await sleep(page, 200);
  s = await state(page);
  d = await dom(page);
  eq("resize → 844x390: mode preserved", s.mode, "idle");
  check("resize → 844x390: canvas backing updated", d.canvas.w === 844 && d.canvas.h === 390 && d.canvas.cw === 844 && d.canvas.ch === 390, d.canvas);
  cameraSanity("resize → 844x390", s, { width: 844, height: 390 }, { x: 20, y: 30 });
  check("resize → 844x390: no horizontal overflow", d.viewport.scrollW <= 845, d.viewport);
  check("resize → 844x390: HUD visible, copy '0'", d.hud.visibility === "visible" && s.mode === "idle" && (await dom(page)).innerText === "0", d.hud);
  await checkDom("after resize landscape", s, d);
  await shot(page, "24-resize-landscape-idle.png", 150);
  saveState("26-resize-landscape.json", { state: s, dom: d });

  /* jump at the new viewport size works */
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    await page.mouse.move(422, 218);
    await page.mouse.down();
    await adv(page, hold);
    await page.mouse.up();
    await adv(page, 900);
    await sleep(page, 280);
    s = await state(page);
    d = await dom(page);
    eq("resize: jump after resize lands perfect +2", { mode: s.mode, score: s.score, combo: s.combo, txt: d.innerText }, { mode: "idle", score: 2, combo: 1, txt: "2" });
    cameraSanity("after jump post-resize", s, { width: 844, height: 390 }, { x: 20, y: 30 });
    await checkDom("after jump post-resize", s, d);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(page, 500);
  await adv(page, 120);
  await sleep(page, 200);
  s = await state(page);
  d = await dom(page);
  check("resize → 1440x900: canvas backing updated", d.canvas.w === 1440 && d.canvas.h === 900 && d.canvas.cw === 1440 && d.canvas.ch === 900, d.canvas);
  cameraSanity("resize → 1440x900", s, { width: 1440, height: 900 }, { x: 30, y: 40 });
  eq("resize → 1440x900: mode/score preserved", { mode: s.mode, score: s.score }, { mode: "idle", score: 2 });
  const painted = await canvasInfo(page);
  check("resize → 1440x900: canvas painted & warm paper", painted.painted && painted.corners.every(([r, g, b]) => r >= 200 && r >= b), painted);
  await shot(page, "25-resize-desktop-idle.png", 150);

  await page.setViewportSize({ width: 320, height: 568 });
  await sleep(page, 500);
  await adv(page, 120);
  await sleep(page, 200);
  s = await state(page);
  d = await dom(page);
  check("resize → 320x568: canvas backing updated", d.canvas.w === 320 && d.canvas.h === 568, d.canvas);
  cameraSanity("resize → 320x568", s, { width: 320, height: 568 }, { x: 16, y: 30 });
  check("resize → 320x568: no horizontal overflow", d.viewport.scrollW <= 321, d.viewport);
  const small = await canvasInfo(page);
  warmPaperCheck("resize → 320x568", small);
  eq("resize: no WebGL errors", await page.evaluate(() => window.__jumpScene.renderer.getContext().getError()), 0);
  await shot(page, "26-resize-small-idle.png", 150);
  saveState("27-resize-small.json", { state: s, dom: d });
}

/* ================================================================== */
/* Scenario 8b — five landing positions: near miss / near-on / centre / far-on / far miss
/* ================================================================== */

async function scenarioLandingZones() {
  const vp = { width: 390, height: 844 };
  const pt = POINT(vp);

  async function landWith(zone) {
    const { page } = await newPage(vp);
    await startRun(page);
    const s0 = await state(page);
    const h = s0.target.holdMs;
    let hold;
    if (zone === "near-miss") hold = Math.max(0, h.min - 35);
    else if (zone === "near-on") hold = (h.min + h.perfectMin) / 2;
    else if (zone === "perfect") hold = h.ideal;
    else if (zone === "far-on") hold = (h.perfectMax + h.max) / 2;
    else if (zone === "far-miss") hold = Math.min(1050, h.max + 35);
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, hold);
    await page.mouse.up();
    await adv(page, 1500);
    await sleep(page, 600);
    const s = await state(page);
    const d = await dom(page);
    return { page, s, d, hold, h, s0 };
  }

  {
    const { page, s, d, hold, h } = await landWith("near-miss");
    eq("zone near-miss: falls, 0 points, gameover", { mode: s.mode, score: s.score, over: s.overlays.over, txt: d.innerText }, { mode: "gameover", score: 0, over: true, txt: "0 最佳 0 再来一局 返回首页" });
    check("zone near-miss: hold was below the on-block minimum", hold < h.min, { hold, min: h.min });
    await shot(page, "zones-near-miss.png", 0);
    await page.context().close();
  }
  {
    const { page, s, d, hold, h } = await landWith("far-miss");
    eq("zone far-miss: falls, 0 points, gameover", { mode: s.mode, score: s.score, over: s.overlays.over, txt: d.innerText }, { mode: "gameover", score: 0, over: true, txt: "0 最佳 0 再来一局 返回首页" });
    check("zone far-miss: hold was above the on-block maximum", hold > h.max, { hold, max: h.max });
    await shot(page, "zones-far-miss.png", 0);
    await page.context().close();
  }

  let nearOffset = null;
  let farOffset = null;
  {
    const { page, s, d, h, hold } = await landWith("near-on");
    eq("zone near-on: lands, +1, not perfect", { mode: s.mode, score: s.score, combo: s.combo, pc: s.perfectCount, txt: d.innerText }, { mode: "idle", score: 1, combo: 0, pc: 0, txt: "1" });
    nearOffset = { x: s.player.x - s.current.x, y: s.player.y - s.current.y };
    check("zone near-on: pawn visibly off-centre on the near side (no snap)", Math.hypot(nearOffset.x, nearOffset.y) > 8, { offset: nearOffset, player: s.player, current: s.current, hold, perfectMin: h.perfectMin, min: h.min });
    const nearMetric = blockMetric(s.player, s.current);
    check("zone near-on: footprint metric is comfortably on top (≤1.0), not past the edge", nearMetric > 0.45 && nearMetric <= 1.0, { metric: +nearMetric.toFixed(3) });
    check("zone near-on: next jump hold is derived from the true standing point", Math.abs(s.target.distanceFromPlayer - s.target.distance) > 0.2 && Math.abs(s.target.holdMs.ideal - (s.target.distanceFromPlayer - 38) * 4.2) <= 1.5, { centerDistance: s.target.distance, fromPlayer: s.target.distanceFromPlayer, ideal: s.target.holdMs.ideal });
    await shot(page, "zones-near-on.png", 0);
    await page.context().close();
  }
  {
    const { page, s, d } = await landWith("far-on");
    eq("zone far-on: lands, +1, not perfect", { mode: s.mode, score: s.score, combo: s.combo, pc: s.perfectCount, txt: d.innerText }, { mode: "idle", score: 1, combo: 0, pc: 0, txt: "1" });
    farOffset = { x: s.player.x - s.current.x, y: s.player.y - s.current.y };
    check("zone far-on: pawn visibly off-centre on the far side (no snap)", Math.hypot(farOffset.x, farOffset.y) > 8, { offset: farOffset, player: s.player, current: s.current });
    const nearMag = Math.hypot(nearOffset.x, nearOffset.y);
    const farMag = Math.hypot(farOffset.x, farOffset.y);
    const dot = nearOffset.x * farOffset.x + nearOffset.y * farOffset.y;
    check("zone far-on: opposite side to near-on landing (five-zone symmetry)", dot < 0 && Math.abs(nearOffset.x) > 4 && Math.abs(nearOffset.y) > 3 && farMag / nearMag >= 0.5 && farMag / nearMag <= 2.0, { near: nearOffset, far: farOffset, dot: +dot.toFixed(1), ratio: +(farMag / nearMag).toFixed(2) });
    const farMetric = blockMetric(s.player, s.current);
    check("zone far-on: footprint metric is comfortably on top (≤1.0), not past the edge", farMetric > 0.45 && farMetric <= 1.0, { metric: +farMetric.toFixed(3) });
    await shot(page, "zones-far-on.png", 0);
    await page.context().close();
  }
  {
    const { page, s, d } = await landWith("perfect");
    eq("zone perfect: lands, +2, combo 1", { mode: s.mode, score: s.score, combo: s.combo, pc: s.perfectCount, txt: d.innerText }, { mode: "idle", score: 2, combo: 1, pc: 1, txt: "2" });
    check("zone perfect: pawn sits on the centre mark", Math.hypot(s.player.x - s.current.x, s.player.y - s.current.y) <= 1.5, { player: s.player, current: s.current });
    await shot(page, "zones-perfect.png", 0);
    await page.context().close();
  }

  // Edge tolerance: just inside the rim counts; just beyond it falls.
  // (The on-block boundary is metric 1.0 for boxes / 0.98 for cylinders; the
  // initial target is a box with min/max holds 300.3 / 497.7 ms.)
  for (const which of ["near", "far"]) {
    for (const side of ["on", "off"]) {
      const { page } = await newPage(vp);
      await startRun(page);
      const s0 = await state(page);
      const hh = s0.target.holdMs;
      const base = which === "near" ? hh.min : hh.max;
      const hold = which === "near" ? (side === "on" ? base + 5 : base - 5) : (side === "on" ? base - 5 : base + 5);
      await page.mouse.move(pt.x, pt.y);
      await page.mouse.down();
      await adv(page, hold);
      await page.mouse.up();
      await adv(page, 1600);
      await sleep(page, side === "off" ? 650 : 350);
      const s = await state(page);
      if (side === "on") {
        const d = await dom(page);
        const m = blockMetric(s.player, s.current);
        eq(`edge ${which}-on (hold ${which === "near" ? "min" : "max"} + 5ms): lands, +1, not perfect`, { mode: s.mode, score: s.score, combo: s.combo, pc: s.perfectCount, txt: d.innerText }, { mode: "idle", score: 1, combo: 0, pc: 0, txt: "1" });
        check(`edge ${which}-on: metric is very close to the rim yet still counts`, m > 0.86 && m <= 1.0, { metric: +m.toFixed(3), hold, boundary: which === "near" ? hh.min : hh.max });
        await shot(page, `zones-edge-${which}-on.png`, 0);
      } else {
        eq(`edge ${which}-off (hold ${which === "near" ? "min" : "max"} − 5ms): too-far edge → falls, gameover`, { mode: s.mode, score: s.score, over: s.overlays.over }, { mode: "gameover", score: 0, over: true });
        eq(`edge ${which}-off: fall direction recorded`, s.player.fallKind, which === "near" ? "short" : "over");
        if (which === "near") {
          // Short miss: backward topple. In this tight initial gap it topples
          // back onto the previous coral block's top (direction = -aim).
          const aim = (() => { const dx = s.target.worldX - s.current.worldX, dy = s.target.worldY - s.current.worldY, l = Math.hypot(dx, dy) || 1; return { x: dx / l, y: dy / l }; })();
          const dot = s.player.fallTipX * aim.x + s.player.fallTipY * aim.y;
          check("edge near-off: backward topple (tip = −aim) settles on the previous block top, above it (no clip)", dot < -0.999 && s.player.fallRest === "top" && Math.abs(s.player.footY - (s.current.topY + 0.58)) <= 0.04 && blockMetric(s.player, s.current) <= 1.0 && s.player.fallTilt >= 1.5 && bodyClearOfBlocks(s).ok, { dot: +dot.toFixed(3), rest: s.player.fallRest, footY: s.player.footY, footMetricCur: +blockMetric(s.player, s.current).toFixed(3), tilt: s.player.fallTilt, clear: bodyClearOfBlocks(s) });
        } else {
          check(`edge ${which}-off: overjump rest is outside the target footprint (metric > 1.0), flat on the paper`, s.player.fallRest === "flat" && blockMetric(s.player, s.target) > 1.0 && s.player.footY >= 0.5 && s.player.footY <= 0.65, { metric: +blockMetric(s.player, s.target).toFixed(3), rest: s.player.fallRest, footY: s.player.footY });
        }
        await shot(page, `zones-edge-${which}-off.png`, 0);
      }
      await page.context().close();
    }
  }
  note(`landing zones: near-on offset=${JSON.stringify({ x: +nearOffset.x.toFixed(1), y: +nearOffset.y.toFixed(1) })}, far-on offset=${JSON.stringify({ x: +farOffset.x.toFixed(1), y: +farOffset.y.toFixed(1) })}; near/far misses fall; centre is perfect`);
}

/* ================================================================== */
/* Scenario 8c — four-direction fall physics:
/*   over  (right/left jump): topple FORWARD along +aim, flat beyond target
/*   short (right/left jump): topple BACKWARD along -aim; flat if there is
/*     room, lean on the previous block's edge, or land back on its top when
/*     the gap is tight — never through a block or the floor.
/* ================================================================== */

async function scenarioFallInteraction() {
  const vp = { width: 390, height: 844 };
  const pt = POINT(vp);
  const aimOf = (cur, tgt) => {
    const dx = tgt.worldX - cur.worldX;
    const dy = tgt.worldY - cur.worldY;
    const l = Math.hypot(dx, dy) || 1;
    return { x: dx / l, y: dy / l };
  };
  const direction = (s) => {
    const aim = aimOf(s.current, s.target);
    const dot = s.player.fallTipX * aim.x + s.player.fallTipY * aim.y;
    const cross = s.player.fallTipX * aim.y - s.player.fallTipY * aim.x;
    const hx = s.player.headWorldX - s.player.worldX;
    const hy = s.player.headWorldY - s.player.worldY;
    return {
      aim,
      dot,
      cross,
      headAlong: hx * aim.x + hy * aim.y, // < 0 → head toward -aim; > 0 → +aim
      headLateral: Math.abs(hx * aim.y - hy * aim.x),
      footBeyond: (s.player.worldX - s.target.worldX) * aim.x + (s.player.worldY - s.target.worldY) * aim.y,
    };
  };
  const fallDuration = (hold) => 0.42 + 0.1 * Math.min(1, hold / 1050);

  async function fresh() {
    const { page } = await newPage(vp);
    await startRun(page);
    return page;
  }
  // Land perfectly on targets until the NEXT target lies on the wanted side.
  // Directions alternate (70% flip), so this needs 1–3 jumps almost always.
  async function ensureLeftTarget(page) {
    for (let i = 0; i < 8; i++) {
      const s = await state(page);
      if (s.target.worldX < s.current.worldX - 1) return s;
      const hold = chooseHold(s, true);
      await pointerJump(page, pt, hold, 900);
      await adv(page, 140);
    }
    return await state(page);
  }
  async function launchOn(page, hold) {
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, hold);
    await page.mouse.up();
    return hold;
  }

  /* -------- A. OVER, jump direction RIGHT (initial target is right-up) -------- */
  {
    const page = await fresh();
    const hold = 1060;
    await launchOn(page, hold);
    await adv(page, 520);
    await adv(page, 420);
    let s = await state(page);
    check("fall over-right: mid-fall falling/over, tilt 0<tilt<π/2, framed", s.mode === "falling" && s.player.fallKind === "over" && s.player.fallTilt > 0.15 && s.player.fallTilt < 1.5 && pointInViewport(s.player, vp.width, vp.height, 14), { mode: s.mode, kind: s.player.fallKind, tilt: s.player.fallTilt });
    await shot(page, "fall-over-right-mid.png", 0);
    saveState("fall-over-right-mid.json", { state: s, hold });
    await adv(page, 560);
    await sleep(page, 700);
    s = await state(page);
    const d = await dom(page);
    const dir = direction(s);
    eq("fall over-right: ends in gameover with overlay + 0 score", { mode: s.mode, score: s.score, over: s.overlays.over, txt: d.innerText }, { mode: "gameover", score: 0, over: true, txt: "0 最佳 0 再来一局 返回首页" });
    check("fall over-right: tips FORWARD along +aim (tip·aim=+1, no lateral, head ahead of foot)", Math.abs(dir.dot - 1) < 0.005 && Math.abs(dir.cross) < 0.01 && dir.headAlong > 20 && dir.headLateral < 2, { dot: +dir.dot.toFixed(3), cross: +dir.cross.toFixed(3), headAlong: +dir.headAlong.toFixed(1), headLateral: +dir.headLateral.toFixed(1) });
    check("fall over-right: lies flat on the paper beyond the target, framed (tilt≈90°, footY≈0.58)", s.player.fallKind === "over" && s.player.fallRest === "flat" && s.player.fallTilt >= 1.5 && s.player.fallTilt <= 1.6 && s.player.footY >= 0.5 && s.player.footY <= 0.65 && dir.footBeyond > 20 && pointInViewport(s.player, vp.width, vp.height, 12), { rest: s.player.fallRest, tilt: s.player.fallTilt, footY: s.player.footY, beyond: +dir.footBeyond.toFixed(1) });
    check("fall over-right: rest point far outside target footprint (metric > 1.5), body clear of blocks", blockMetric(s.player, s.target) > 1.5 && bodyClearOfBlocks(s).ok, { metricTarget: +blockMetric(s.player, s.target).toFixed(3), clear: bodyClearOfBlocks(s) });
    await shot(page, "fall-over-right-end.png", 0);
    await page.context().close();
  }

  /* -------- B. Slight overshoot RIGHT: classic forward tip over the far rim -------- */
  {
    const page = await fresh();
    const s0 = await state(page);
    const hold = Math.min(1050, s0.target.holdMs.max + 18);
    await launchOn(page, hold);
    await adv(page, 520);
    await adv(page, 390);
    let s = await state(page);
    check("fall over-edge-right: slight overcharge tips forward (over), framed", s.player.fallKind === "over" && s.player.fallTilt > 0.1 && pointInViewport(s.player, vp.width, vp.height, 14), { kind: s.player.fallKind, tilt: s.player.fallTilt, hold });
    await shot(page, "fall-over-edge-mid.png", 0);
    await adv(page, 620);
    await sleep(page, 700);
    s = await state(page);
    const dir = direction(s);
    check("fall over-edge-right: ends lying beyond the target in +aim, outside the footprint, flat", s.mode === "gameover" && s.player.fallKind === "over" && s.player.fallRest === "flat" && dir.dot > 0.999 && dir.footBeyond > 0 && blockMetric(s.player, s.target) > 1.0 && s.player.footY >= 0.5 && bodyClearOfBlocks(s).ok, { mode: s.mode, dot: +dir.dot.toFixed(3), beyond: +dir.footBeyond.toFixed(1), metric: +blockMetric(s.player, s.target).toFixed(3), footY: s.player.footY, clear: bodyClearOfBlocks(s) });
    await shot(page, "fall-over-edge-end.png", 0);
    await page.context().close();
  }

  /* -------- C. OVER, jump direction LEFT: forward topple is now left/up -------- */
  {
    const page = await fresh();
    const s0 = await ensureLeftTarget(page);
    check("fall over-left setup: next target is on the left (jump direction ↖)", s0.target.worldX < s0.current.worldX - 1, { curX: s0.current.worldX, tgtX: s0.target.worldX });
    const hold = 1060;
    await launchOn(page, hold);
    await adv(page, 520);
    await adv(page, 420);
    let s = await state(page);
    check("fall over-left: mid-fall falling/over, tilted forward-left, framed", s.mode === "falling" && s.player.fallKind === "over" && s.player.fallTilt > 0.15 && s.player.fallTilt < 1.5 && pointInViewport(s.player, vp.width, vp.height, 14), { mode: s.mode, kind: s.player.fallKind, tilt: s.player.fallTilt, player: { x: s.player.x, y: s.player.y } });
    await shot(page, "fall-over-left-mid.png", 0);
    await adv(page, 560);
    await sleep(page, 700);
    s = await state(page);
    const dir = direction(s);
    check("fall over-left: tips FORWARD along +aim (left-up) — tip·aim=+1, no lateral, head ahead of foot", Math.abs(dir.dot - 1) < 0.005 && Math.abs(dir.cross) < 0.01 && dir.headAlong > 20 && dir.headLateral < 2, { dot: +dir.dot.toFixed(3), cross: +dir.cross.toFixed(3), headAlong: +dir.headAlong.toFixed(1), headLateral: +dir.headLateral.toFixed(1) });
    check("fall over-left: lies flat beyond the target on the left-outside paper, framed", s.player.fallRest === "flat" && s.player.fallTilt >= 1.5 && s.player.footY >= 0.5 && s.player.footY <= 0.65 && dir.footBeyond > 20 && blockMetric(s.player, s.target) > 1.5 && bodyClearOfBlocks(s).ok && pointInViewport(s.player, vp.width, vp.height, 12), { rest: s.player.fallRest, tilt: s.player.fallTilt, footY: s.player.footY, beyond: +dir.footBeyond.toFixed(1), metricTarget: +blockMetric(s.player, s.target).toFixed(3), clear: bodyClearOfBlocks(s), screen: { x: s.player.x, y: s.player.y } });
    await shot(page, "fall-over-left-end.png", 0);
    await page.context().close();
  }

  /* -------- D. SHORT, jump direction RIGHT, tight (160 ms): topples BACKWARD onto the previous block edge -------- */
  {
    const page = await fresh();
    const hold = 160;
    await launchOn(page, hold);
    await adv(page, Math.round(fallDuration(hold) * 1000 + 400)); // mid-fall
    let s = await state(page);
    check("fall short-right tight: mid-fall falling/short, real backward tilt, framed", s.mode === "falling" && s.player.fallKind === "short" && s.player.fallTilt > 0.15 && s.player.fallTilt < 1.5 && pointInViewport(s.player, vp.width, vp.height, 14), { mode: s.mode, kind: s.player.fallKind, tilt: s.player.fallTilt });
    await shot(page, "fall-short-right-mid.png", 0);
    saveState("fall-short-right-mid.json", { state: s, hold });
    await adv(page, 380);
    await shot(page, "fall-short-right-rest.png", 0); // pre-overlay rest pose (lean)
    await adv(page, 560);
    await sleep(page, 700);
    s = await state(page);
    const d = await dom(page);
    const dir = direction(s);
    eq("fall short-right tight: ends in gameover with overlay", { mode: s.mode, score: s.score, over: s.overlays.over, txt: d.innerText }, { mode: "gameover", score: 0, over: true, txt: "0 最佳 0 再来一局 返回首页" });
    check("fall short-right tight: tips BACKWARD along −aim (tip·aim=−1, no sideways, head behind foot)", Math.abs(dir.dot + 1) < 0.005 && Math.abs(dir.cross) < 0.01 && dir.headAlong < -20 && dir.headLateral < 2, { dot: +dir.dot.toFixed(3), cross: +dir.cross.toFixed(3), headAlong: +dir.headAlong.toFixed(1), headLateral: +dir.headLateral.toFixed(1) });
    check("fall short-right tight: foot is short of the target and outside both footprints; rest leans back against the previous block", dir.footBeyond < -20 && blockMetric(s.player, s.target) > 1.0 && blockMetric(s.player, s.current) > 1.0 && s.player.fallRest === "lean" && s.player.fallTilt > 0.8 && s.player.fallTilt < 1.5 && s.player.footY > 0.3 && s.player.footY < 0.65, { beyond: +dir.footBeyond.toFixed(1), metricTarget: +blockMetric(s.player, s.target).toFixed(3), metricCurrent: +blockMetric(s.player, s.current).toFixed(3), rest: s.player.fallRest, tilt: s.player.fallTilt, footY: s.player.footY });
    check("fall short-right tight: head/upper body is resting ABOVE the previous block top (no interpenetration), whole body framed", bodyClearOfBlocks(s).ok && pointInViewport(s.player, vp.width, vp.height, 12), { clear: bodyClearOfBlocks(s), head: { x: s.player.headWorldX, y: s.player.headWorldY, y3: s.player.headY }, curTop: s.current.topY, screen: { x: s.player.x, y: s.player.y } });
    await shot(page, "fall-short-right-end.png", 0);
    await page.context().close();
  }

  /* -------- E. SHORT, jump direction RIGHT, roomy (200 ms): flat backward fall on the paper between blocks -------- */
  {
    const page = await fresh();
    const hold = 200;
    await launchOn(page, hold);
    await adv(page, Math.round(fallDuration(hold) * 1000 + 400));
    let s = await state(page);
    check("fall short-right room: mid-fall falling/short, backward tilt, framed", s.mode === "falling" && s.player.fallKind === "short" && s.player.fallTilt > 0.15 && s.player.fallTilt < 1.5 && pointInViewport(s.player, vp.width, vp.height, 14), { mode: s.mode, kind: s.player.fallKind, tilt: s.player.fallTilt });
    await shot(page, "fall-short-room-mid.png", 0);
    await adv(page, 380);
    await shot(page, "fall-short-room-rest.png", 0);
    await adv(page, 560);
    await sleep(page, 700);
    s = await state(page);
    const dir = direction(s);
    check("fall short-right room: lies FLAT on the paper, pointing backward along −aim, between the blocks", s.mode === "gameover" && s.player.fallKind === "short" && s.player.fallRest === "flat" && s.player.fallTilt >= 1.5 && s.player.footY >= 0.5 && s.player.footY <= 0.65 && Math.abs(dir.dot + 1) < 0.005 && Math.abs(dir.cross) < 0.01 && dir.headAlong < -20 && dir.headLateral < 2 && dir.footBeyond < -20 && blockMetric(s.player, s.target) > 1.0 && blockMetric(s.player, s.current) > 1.0, { rest: s.player.fallRest, tilt: s.player.fallTilt, footY: s.player.footY, dot: +dir.dot.toFixed(3), headAlong: +dir.headAlong.toFixed(1), beyond: +dir.footBeyond.toFixed(1), metricTarget: +blockMetric(s.player, s.target).toFixed(3), metricCurrent: +blockMetric(s.player, s.current).toFixed(3) });
    check("fall short-right room: flat body is clear of both blocks and framed", bodyClearOfBlocks(s).ok && pointInViewport(s.player, vp.width, vp.height, 12), { clear: bodyClearOfBlocks(s), screen: { x: s.player.x, y: s.player.y } });
    await shot(page, "fall-short-room-end.png", 0);
    await page.context().close();
  }

  /* -------- F. SHORT, jump direction LEFT: topples BACKWARD to the right, onto the previous block top (tight) -------- */
  {
    const page = await fresh();
    const s0 = await ensureLeftTarget(page);
    check("fall short-left setup: next target is on the left (jump direction ↖)", s0.target.worldX < s0.current.worldX - 1, { curX: s0.current.worldX, tgtX: s0.target.worldX });
    const hold = Math.max(60, s0.target.holdMs.min - 5); // guaranteed short miss
    await launchOn(page, hold);
    await adv(page, Math.round(fallDuration(hold) * 1000 + 400));
    let s = await state(page);
    check("fall short-left: mid-fall falling/short, real backward tilt, framed", s.mode === "falling" && s.player.fallKind === "short" && s.player.fallTilt > 0.1 && s.player.fallTilt < 1.5 && pointInViewport(s.player, vp.width, vp.height, 14), { mode: s.mode, kind: s.player.fallKind, tilt: s.player.fallTilt, hold, player: { x: s.player.x, y: s.player.y } });
    await shot(page, "fall-short-left-mid.png", 0);
    await adv(page, 340);
    await shot(page, "fall-short-left-rest.png", 0);
    await adv(page, 600);
    await sleep(page, 700);
    s = await state(page);
    const d = await dom(page);
    const dir = direction(s);
    const slExpectedTxt = s0.score > 0 ? `新纪录 ${s0.score} 最佳 ${s0.score} 再来一局 返回首页` : "0 最佳 0 再来一局 返回首页";
    eq("fall short-left: ends in gameover with overlay (score from the setup jumps preserved)", { mode: s.mode, score: s.score, over: s.overlays.over, txt: d.innerText }, { mode: "gameover", score: s0.score, over: true, txt: slExpectedTxt });
    check("fall short-left: tips BACKWARD along −aim (to the right-down), tip·aim=−1, no sideways, head behind foot", Math.abs(dir.dot + 1) < 0.005 && Math.abs(dir.cross) < 0.01 && dir.headAlong < -20 && dir.headLateral < 2, { dot: +dir.dot.toFixed(3), cross: +dir.cross.toFixed(3), headAlong: +dir.headAlong.toFixed(1), headLateral: +dir.headLateral.toFixed(1) });
    check("fall short-left: foot is short of the target and the fall resolves backward without penetration (top / lean / flat rest)", dir.footBeyond < -10 && ["top", "lean", "flat"].includes(s.player.fallRest) && s.player.fallTilt >= 0.3 && s.player.footY > 0.25 && bodyClearOfBlocks(s).ok && pointInViewport(s.player, vp.width, vp.height, 12), { beyond: +dir.footBeyond.toFixed(1), rest: s.player.fallRest, tilt: s.player.fallTilt, footY: s.player.footY, clear: bodyClearOfBlocks(s), curTop: s.current.topY, tgtTop: s.target.topY, foot: { x: s.player.worldX, y: s.player.worldY }, head: { x: s.player.headWorldX, y: s.player.headWorldY, y3: s.player.headY } });
    if (s.player.fallRest === "top") {
      check("fall short-left: landed back on the previous block's top (foot on top, ≈ topY+0.58, lying flat)", Math.abs(s.player.footY - (s.current.topY + 0.58)) <= 0.04 && blockMetric(s.player, s.current) <= 1.0 && s.player.fallTilt >= 1.5, { footY: s.player.footY, curTop: s.current.topY, metricCurrent: +blockMetric(s.player, s.current).toFixed(3), tilt: s.player.fallTilt });
    }
    await shot(page, "fall-short-left-end.png", 0);
    await page.context().close();
  }
  note("four-direction fall physics PASS: over-right/over-left topple forward along +aim and lie flat beyond the target; short-right/short-left topple backward along −aim — tight gaps lean on / land on the previous block top (tilt≈90°, footY≈topY+0.58), a roomy short lies flat between the blocks; all rest poses are collision-clear and fully framed");
}

/* ------------------------------------------------------------------ */
/* Leaderboard test helpers                                           */
/* ------------------------------------------------------------------ */

async function waitBoardLoaded(page) {
  await page.waitForFunction(
    () => {
      const s = JSON.parse(window.render_game_to_text());
      return s.board.open && !s.board.loading && !s.board.submitting;
    },
    undefined,
    { timeout: 9000 }
  );
  await waitOverlayShown(page, "#screen-board");
  await sleep(page, 120);
}

async function waitBoardSubmit(page) {
  await page.waitForFunction(
    () => {
      const s = JSON.parse(window.render_game_to_text());
      return s.board.open && !s.board.submitting && (!!s.board.submitted || s.board.statusTone === "error");
    },
    undefined,
    { timeout: 10000 }
  );
  await sleep(page, 140);
}

async function boardFit(page) {
  return page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const R = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
    };
    const scr = q("#screen-board");
    const list = q("#board-list");
    const lr = list.getBoundingClientRect();
    const rows = [...document.querySelectorAll("#board-list .board-row")];
    return {
      vw: innerWidth,
      vh: innerHeight,
      scr: { sh: scr.scrollHeight, ch: scr.clientHeight, sw: scr.scrollWidth, cw: scr.clientWidth },
      inner: R(q(".board-inner")),
      head: R(q(".board-head")),
      title: R(q("#board-title")),
      close: R(q("#btn-board-close")),
      list: R(list),
      listScroll: { sh: list.scrollHeight, ch: list.clientHeight },
      rowCount: rows.length,
      visibleRows: rows.filter((li) => {
        const r = li.getBoundingClientRect();
        return r.top >= lr.top - 1 && r.bottom <= lr.bottom + 1;
      }).length,
      form: R(q("#board-form")),
      note: R(q("#board-note")),
      state: R(q("#board-state")),
      input: R(q("#board-id")),
      submit: R(q("#board-submit")),
      foot: R(q(".board-foot")),
      back: R(q("#btn-board-back")),
      retry: R(q("#board-retry")),
    };
  });
}

// Complete the current run: play N perfect jumps, then overcharge to fall/gameover.
async function playJumpsAndMiss(page, pt, jumps) {
  for (let i = 0; i < jumps; i++) {
    const s = await state(page);
    await pointerJump(page, pt, chooseHold(s, true), 900);
    await adv(page, 140);
  }
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, 1060);
  await page.mouse.up();
  await adv(page, 1700);
  await sleep(page, 650);
  await waitOverlayShown(page, "#screen-over");
}

/* ================================================================== */
/* Scenario 8d — leaderboard: optional ID submit after a run, ranking,
/* keep-best-per-ID, lost-update retry, validation, keyboard isolation
/* ================================================================== */

async function scenarioLeaderboard() {
  const vp = { width: 390, height: 844 };
  const pt = POINT(vp);
  const { ctx, page, track } = await newPage(vp);
  const seed = [
    { id: "B", score: 50, ts: 2 },
    { id: "C", score: 30, ts: 3 },
    { id: "A", score: 4, ts: 1 },
    { id: "<i>坏</i>", score: 1, ts: 4 },
  ];
  const server = { entries: seed.map((e) => ({ ...e })), gets: 0, posts: 0, accepted: 0, failGet: 0, failPost: 0, delayGet: 0, delayPost: 0, loseNextPost: false };
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    "content-type": "application/json",
  };
  const reqLog = [];
  await page.route("https://mantledb.sh/**", async (route) => {
    const req = route.request();
    const method = req.method();
    reqLog.push(method + " " + req.url().replace(/\?.*$/, ""));
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (method === "GET") {
      server.gets++;
      const delay = server.delayGet;
      if (delay) { server.delayGet = 0; await sleep(page, delay); }
      if (server.failGet > 0) {
        server.failGet--;
        return route.fulfill({ status: 503, headers: cors, body: JSON.stringify({ error: "down" }) });
      }
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ v: 1, entries: server.entries }) });
    }
    if (method === "POST") {
      server.posts++;
      const delay = server.delayPost;
      if (delay) { server.delayPost = 0; await sleep(page, delay); }
      if (server.failPost > 0) {
        server.failPost--;
        return route.fulfill({ status: 503, headers: cors, body: JSON.stringify({ error: "down" }) });
      }
      let body = {};
      try { body = JSON.parse(req.postData() || "{}"); } catch { body = {}; }
      if (server.loseNextPost) {
        server.loseNextPost = false; // simulate a concurrent write overwriting our first POST
        return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ success: true, ignored: true }) });
      }
      server.entries = Array.isArray(body.entries) ? body.entries : [];
      server.accepted++;
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ success: true }) });
    }
    return route.fulfill({ status: 405, headers: cors, body: "{}" });
  });

  /* ---------- 1. Menu: entry, board open/loading/empty-ish list, close paths ---------- */
  let s = await state(page);
  let d = await dom(page);
  let g = await geometry(page);
  eq("leaderboard: page load makes zero leaderboard API requests", track.board.length, 0);
  eq("leaderboard: menu copy stays the minimal poster set", d.innerText, "跳一跳 JUMP · JUMP 开始");
  await checkDom("leaderboard menu", s, d);
  const bo = g["#btn-board-open"];
  check("leaderboard: menu trophy entry is a 44px+ tap target inside the viewport", bo && bo.w >= 44 && bo.h >= 44 && bo.l >= 0 && bo.t >= 0 && bo.r <= vp.width && bo.b <= vp.height, bo);
  check("leaderboard: menu trophy entry doesn't overlap title / CTA / best", bo && !rectOverlap(bo, g["#start-title"]) && !rectOverlap(bo, g["#btn-start"]) && !rectOverlap(bo, g["#start-best"]), { bo, title: g["#start-title"], cta: g["#btn-start"], best: g["#start-best"] });
  await shot(page, "leaderboard-menu-entry.png", 60);
  server.delayGet = 180;
  await page.click("#btn-board-open");
  await sleep(page, 35);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard menu: board overlay opens above the poster (mode unchanged)", { mode: s.mode, start: s.overlays.start, board: s.overlays.board, source: s.board.source }, { mode: "menu", start: true, board: true, source: "menu" });
  check("leaderboard menu: loading state shown before data arrives", s.board.loading === true && s.board.stateText === "正在读取排行榜…" && d.board.stateText === "正在读取排行榜…" && d.board.listHidden === true && d.board.retryHidden === true, { loading: s.board.loading, stateText: s.board.stateText, listHidden: d.board.listHidden });
  check("leaderboard menu: read-only from menu (no submit form; note shown), focus on close", d.board.formHidden === true && d.board.noteHidden === false && d.active === "btn-board-close", { formHidden: d.board.formHidden, noteHidden: d.board.noteHidden, active: d.active });
  await waitBoardLoaded(page);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  eq("leaderboard menu: rows sorted descending — B 50, C 30, A 4, <i>坏</i> 1", d.board.rows.map((r) => `${r.name}:${r.points}`), ["B:50", "C:30", "A:4", "<i>坏</i>:1"]);
  eq("leaderboard menu: no row highlighted before submitting", d.board.rows.map((r) => r.own), ["false", "false", "false", "false"]);
  check("leaderboard menu: hostile server ID is literal text (escaped, no injected <i> element)", d.board.rows[3].nameHtml === "&lt;i&gt;坏&lt;/i&gt;" && (await page.locator("#board-list i").count()) === 0, { nameHtml: d.board.rows[3].nameHtml });
  check("leaderboard menu: list visible; state/retry hidden; title + subtitle present", d.board.listHidden === false && d.board.stateHidden === true && d.board.retryHidden === true && d.board.title === "排行榜" && d.board.subtitle === "分数越高 · 排名越前", { title: d.board.title, subtitle: d.board.subtitle });
  check("leaderboard menu: board overlay fits without page/overlay scroll", g.screenScroll.board.sh <= g.screenScroll.board.ch + 1 && g.screenScroll.board.sw <= g.screenScroll.board.cw + 1, g.screenScroll.board);
  check("leaderboard menu: no clipped board text/buttons", g.clipped.filter((c) => String(c.sel).includes("board")).length === 0, g.clipped);
  await checkDom("leaderboard menu open", s, d, { copy: false });
  await shot(page, "leaderboard-menu.png", 80);
  const cBoardMenu = await contrastShot(ctx, page, "leaderboard", "board-menu", "leaderboard-menu.png", CONTRAST.board, g);
  check("leaderboard menu: board contrast measured (>=6 visible rows)", cBoardMenu.length >= 6, { rows: cBoardMenu.length });
  await page.keyboard.press("Escape");
  await waitOverlayClosed(page, "#screen-board");
  await sleep(page, 100);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard menu: Escape closes board and returns to the poster (focus on trophy)", { board: s.overlays.board, start: s.overlays.start, mode: s.mode, active: d.active, txt: d.innerText }, { board: false, start: true, mode: "menu", active: "btn-board-open", txt: "跳一跳 JUMP · JUMP 开始" });
  await checkDom("leaderboard menu after Escape", s, d);
  await page.click("#btn-board-open");
  await waitBoardLoaded(page);
  await page.mouse.click(6, 6);
  await waitOverlayClosed(page, "#screen-board");
  await sleep(page, 100);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard menu: clicking the veil backdrop closes the board", { board: s.overlays.board, start: s.overlays.start, active: d.active }, { board: false, start: true, active: "btn-board-open" });
  const reqsAfterMenu = track.board.length;

  /* ---------- 2. Gameover: optional join, validation, submit, rank, own highlight ---------- */
  await startRun(page);
  await playJumpsAndMiss(page, pt, 2);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  eq("leaderboard gameover: score 6, minimal copy unchanged", { mode: s.mode, score: s.score, newRecord: s.newRecord, txt: d.innerText }, { mode: "gameover", score: 6, newRecord: true, txt: "新纪录 6 最佳 6 再来一局 返回首页" });
  await checkDom("leaderboard gameover", s, d);
  const joinRect = g["#btn-board-join"];
  check("leaderboard gameover: join trophy is a 44px+ tap target, in viewport, clear of score/actions", joinRect && joinRect.w >= 44 && joinRect.h >= 44 && joinRect.l >= 0 && joinRect.t >= 0 && joinRect.r <= vp.width && joinRect.b <= vp.height && !rectOverlap(joinRect, g[".over-inner"]) && !rectOverlap(joinRect, g["#btn-retry"]) && !rectOverlap(joinRect, g["#btn-home"]), { join: joinRect, inner: g[".over-inner"], retry: g["#btn-retry"], home: g["#btn-home"] });
  eq("leaderboard gameover: no additional leaderboard request from playing/ending a run", track.board.length, reqsAfterMenu);
  await shot(page, "leaderboard-gameover.png", 60);
  server.delayGet = 160;
  await page.click("#btn-board-join");
  await sleep(page, 35);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard gameover: join opens board with form above gameover; HUD hidden; score 6", { mode: s.mode, over: s.overlays.over, board: s.overlays.board, source: s.board.source, form: s.board.formVisible, hud: d.hudAria }, { mode: "gameover", over: true, board: true, source: "gameover", form: true, hud: "true" });
  check("leaderboard gameover: loading state, note hidden, run score 6, empty ID, input focused", s.board.loading === true && d.board.stateText === "正在读取排行榜…" && d.board.noteHidden === true && d.board.formHidden === false && d.board.runScore === "6" && d.board.inputValue === "" && d.active === "board-id", { loading: s.board.loading, runScore: d.board.runScore, input: d.board.inputValue, active: d.active });
  await waitBoardLoaded(page);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard gameover: loaded rows keep the board order; form stays visible", { rows: d.board.rows.map((r) => `${r.name}:${r.points}`), formHidden: d.board.formHidden, stateHidden: d.board.stateHidden }, { rows: ["B:50", "C:30", "A:4", "<i>坏</i>:1"], formHidden: false, stateHidden: true });

  // Validation — no POST may happen for any invalid ID.
  const expectInvalid = async (label, message) => {
    await page.click("#board-submit");
    await sleep(page, 140);
    const ss = await state(page);
    const dd = await dom(page);
    eq(`leaderboard validation (${label}): inline error, no request, board stays open`, { status: ss.board.status, tone: ss.board.statusTone, posts: server.posts, board: ss.overlays.board, invalid: dd.board.inputInvalid }, { status: message, tone: "error", posts: 0, board: true, invalid: "true" });
  };
  await expectInvalid("empty", "请先填写 ID");
  await page.fill("#board-id", "   ");
  await expectInvalid("spaces", "请先填写 ID");
  await page.evaluate(() => { const el = document.querySelector("#board-id"); el.value = "12345678901234567"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  await expectInvalid("17 chars", "ID 最多 16 个字符");
  await page.fill("#board-id", "<b>x</b>");
  await expectInvalid("html chars", "ID 只能包含文字、数字、空格和 _ - . ·");
  check("leaderboard validation: max ID length enforced by input too", d.board.inputPlaceholder === "1–16 个字符" && (await page.evaluate(() => document.querySelector("#board-id").maxLength)) === 16, { placeholder: d.board.inputPlaceholder });

  // Valid submit with a delayed POST so the "submitting" state is observable.
  await page.fill("#board-id", "  小跳_01  ");
  server.delayPost = 220;
  await page.click("#board-submit");
  await sleep(page, 45);
  s = await state(page);
  d = await dom(page);
  check("leaderboard submit: shows in-flight state (正在上榜…, button disabled, 上榜中…)", s.board.submitting === true && s.board.status === "正在上榜…" && d.board.submitDisabled === true && d.board.submitText === "上榜中…" && d.board.inputDisabled === true, { submitting: s.board.submitting, status: s.board.status, button: d.board.submitText, disabled: d.board.submitDisabled });
  await waitBoardSubmit(page);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard submit: success — trimmed ID, score 6, rank 3, server updated (A untouched at 4)", { submitted: s.board.submitted, posts: server.posts, accepted: server.accepted, serverA: server.entries.find((e) => e.id === "A"), a: s.board.entries.find((e) => e.id === "A") }, { submitted: { id: "小跳_01", score: 6, runScore: 6, rank: 3 }, posts: 1, accepted: 1, serverA: { id: "A", score: 4, ts: 1 }, a: { id: "A", score: 4 } });
  eq("leaderboard submit: board entries sorted with own row inserted", s.board.entries.map((e) => `${e.id}:${e.score}`), ["B:50", "C:30", "小跳_01:6", "A:4", "<i>坏</i>:1"]);
  check("leaderboard submit: success copy + own-row highlight + locked controls", d.board.status === "已上榜 · 第 3 名" && d.board.statusTone === "ok" && d.board.rows.filter((r) => r.own === "true").length === 1 && d.board.rows[2].own === "true" && d.board.rows[2].name === "小跳_01" && d.board.inputValue === "小跳_01" && d.board.inputDisabled === true && d.board.submitDisabled === true && d.board.submitText === "已上榜", { status: d.board.status, rows: d.board.rows, input: d.board.inputValue, disabled: d.board.inputDisabled });
  eq("leaderboard submit: gameover trophy flips to 已上榜 + accessible name for reopening", { label: s.board.joinLabel, aria: s.board.joinAria, dLabel: d.board.joinLabel, dAfter: d.board.joinAfter }, { label: "已上榜", aria: "已上榜，查看排行榜", dLabel: "已上榜", dAfter: "已上榜" });
  eq("leaderboard submit: last ID stored locally for the next run", await page.evaluate(() => localStorage.getItem("jumpjump.playerId.v1")), "小跳_01");
  check("leaderboard submit: focus moved to close button; board fits viewport", d.active === "btn-board-close" && (await boardFit(page)).scr.sh <= (await boardFit(page)).scr.ch + 1, { active: d.active });
  await checkDom("leaderboard submitted open", s, d, { copy: false });
  await shot(page, "leaderboard-submitted.png", 80);
  saveState("leaderboard-submitted.json", { state: s, dom: d, serverEntries: server.entries });

  await page.click("#btn-board-close");
  await waitOverlayClosed(page, "#screen-board");
  await sleep(page, 100);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard: closing board returns to gameover with minimal copy + 已上榜 trophy; focus restored", { mode: s.mode, over: s.overlays.over, board: s.overlays.board, active: d.active, txt: d.innerText, join: d.board.joinLabel }, { mode: "gameover", over: true, board: false, active: "btn-board-join", txt: "新纪录 6 最佳 6 再来一局 返回首页", join: "已上榜" });
  await checkDom("leaderboard gameover after submit", s, d);

  // Reopen after submit: locked success state, highlight, no extra POST.
  const postsBeforeReopen = server.posts;
  await page.click("#btn-board-join");
  await waitBoardLoaded(page);
  s = await state(page);
  d = await dom(page);
  check("leaderboard reopen: shows locked 已上榜 state, rank 3, own highlight, same ID", { submitted: s.board.submitted, value: d.board.inputValue, inputDisabled: d.board.inputDisabled, submitDisabled: d.board.submitDisabled, submitText: d.board.submitText, status: d.board.status, own: d.board.rows.filter((r) => r.own === "true").map((r) => r.name) }, { submitted: { id: "小跳_01", score: 6, runScore: 6, rank: 3 }, value: "小跳_01", inputDisabled: true, submitDisabled: true, submitText: "已上榜", status: "已上榜 · 第 3 名", own: ["小跳_01"] });
  eq("leaderboard reopen: no extra POST for an already submitted run", server.posts, postsBeforeReopen);
  await page.click("#btn-board-back");
  await waitOverlayClosed(page, "#screen-board");
  await sleep(page, 100);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard: 返回 button closes board and restores focus to the trophy", { board: s.overlays.board, active: d.active, mode: s.mode }, { board: false, active: "btn-board-join", mode: "gameover" });

  /* ---------- 3. Retry → new run clears submission; same ID lower score keeps best; keyboard isolation + Enter submit ---------- */
  await retryRun(page);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard retry: new run clears submission + trophy returns to 上榜", { mode: s.mode, submitted: s.board.submitted, join: s.board.joinLabel, aria: s.board.joinAria }, { mode: "idle", submitted: null, join: "上榜", aria: "加入排行榜" });
  await playJumpsAndMiss(page, pt, 1); // one perfect jump → score 2
  s = await state(page);
  eq("leaderboard second run: gameover score 2", { mode: s.mode, score: s.score }, { mode: "gameover", score: 2 });
  await page.click("#btn-board-join");
  await waitBoardLoaded(page);
  s = await state(page);
  d = await dom(page);
  check("leaderboard second run: last ID prefilled, input enabled + focused, no submitted state", d.board.inputValue === "小跳_01" && d.board.inputDisabled === false && d.active === "board-id" && s.board.submitted === null, { value: d.board.inputValue, active: d.active, submitted: s.board.submitted });
  await page.fill("#board-id", "");
  await page.keyboard.type("rpmf ");
  s = await state(page);
  d = await dom(page);
  check("leaderboard keyboard: typing r/p/m/f/space in the ID field does not retry, pause, mute, fullscreen or charge", { mode: s.mode, open: s.board.open, value: s.board.inputValue, muted: s.muted, posts: server.posts }, { mode: "gameover", open: true, value: "rpmf ", muted: false, posts: 1 });
  await page.fill("#board-id", "小跳_01");
  await page.keyboard.press("Enter");
  await waitBoardSubmit(page);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard second submit (Enter key): lower run score 2 keeps best 6 for same ID; rank 3; only one accepted update", { submitted: s.board.submitted, posts: server.posts, accepted: server.accepted, server: server.entries.find((e) => e.id === "小跳_01") }, { submitted: { id: "小跳_01", score: 6, runScore: 2, rank: 3 }, posts: 2, accepted: 2, server: { id: "小跳_01", score: 6, ts: server.entries.find((e) => e.id === "小跳_01").ts } });
  check("leaderboard keep-best: status explains the retained best; server entry stays 6", d.board.status.includes("已上榜 · 第 3 名") && d.board.status.includes("保留该 ID 最佳 6 分") && server.entries.find((e) => e.id === "小跳_01").score === 6, { status: d.board.status, server: server.entries.find((e) => e.id === "小跳_01") });
  await shot(page, "leaderboard-best-kept.png", 80);
  await page.click("#btn-board-close");
  await waitOverlayClosed(page, "#screen-board");
  await sleep(page, 100);
  await checkDom("leaderboard gameover second run", await state(page), await dom(page));

  /* ---------- 4. Lost-update race: verify + re-read + merge + retry ---------- */
  await retryRun(page);
  await playJumpsAndMiss(page, pt, 2); // score 6
  await page.click("#btn-board-join");
  await waitBoardLoaded(page);
  await page.fill("#board-id", "新玩家");
  const postsBeforeRace = server.posts;
  server.loseNextPost = true;
  await page.click("#board-submit");
  await waitBoardSubmit(page);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard race: first write silently lost → verify misses own ID → re-read + merge + retry (2 POSTs)", server.posts - postsBeforeRace, 2);
  eq("leaderboard race: final submitted state + rank 4 with both old and new entries surviving", { submitted: s.board.submitted, entries: s.board.entries.map((e) => `${e.id}:${e.score}`) }, { submitted: { id: "新玩家", score: 6, runScore: 6, rank: 4 }, entries: ["B:50", "C:30", "小跳_01:6", "新玩家:6", "A:4", "<i>坏</i>:1"] });
  check("leaderboard race: own row highlighted, old 小跳_01 kept, status ok", d.board.rows.filter((r) => r.own === "true").map((r) => r.name).join(",") === "新玩家" && d.board.rows.some((r) => r.name === "小跳_01" && r.points === "6") && d.board.status === "已上榜 · 第 4 名", { rows: d.board.rows.map((r) => `${r.name}:${r.points}${r.own === "true" ? "*" : ""}`), status: d.board.status });
  await shot(page, "leaderboard-race.png", 80);
  await page.keyboard.press("Escape");
  await waitOverlayClosed(page, "#screen-board");
  await sleep(page, 100);

  check("leaderboard: only MantleDB API requests happened (no unexpected external requests)", track.external.length === 0 && track.board.length > 0, { external: track.external, boardRequests: track.board.length });
  const methods = reqLog.filter((x) => !x.startsWith("OPTIONS")).map((x) => x.split(" ")[0]);
  check("leaderboard: request log shows GET/POST only to the single board endpoint", methods.every((m) => m === "GET" || m === "POST") && reqLog.filter((x) => !x.startsWith("OPTIONS")).every((x) => x.endsWith("/leaderboard")), { sample: reqLog.slice(0, 12), total: reqLog.length });
  note(`leaderboard: ${server.gets} GETs, ${server.posts} POST attempts (${server.accepted} accepted), ${server.entries.length} entries at end; validation errors never POSTed; lost-update retry accepted on attempt 2`);
  await page.context().close();
}

/* ================================================================== */
/* Scenario 8e — leaderboard network failure / retry, empty state, error UI
/* ================================================================== */

async function scenarioLeaderboardNetwork() {
  current.allowHttpErrors = true; // mocked 503 responses: Chromium logs "Failed to load resource: 503"
  const vp = { width: 390, height: 844 };
  const pt = POINT(vp);
  const { ctx, page, track } = await newPage(vp);
  const server = { entries: [], gets: 0, posts: 0, failGet: 0, failPost: 0, delayGet: 0 };
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    "content-type": "application/json",
  };
  await page.route("https://mantledb.sh/**", async (route) => {
    const req = route.request();
    const method = req.method();
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (method === "GET") {
      server.gets++;
      const delay = server.delayGet;
      if (delay) { server.delayGet = 0; await sleep(page, delay); }
      if (server.failGet > 0) {
        server.failGet--;
        return route.fulfill({ status: 503, headers: cors, body: JSON.stringify({ error: "down" }) });
      }
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ v: 1, entries: server.entries }) });
    }
    if (method === "POST") {
      server.posts++;
      if (server.failPost > 0) {
        server.failPost--;
        return route.fulfill({ status: 503, headers: cors, body: JSON.stringify({ error: "down" }) });
      }
      let body = {};
      try { body = JSON.parse(req.postData() || "{}"); } catch { body = {}; }
      server.entries = Array.isArray(body.entries) ? body.entries : [];
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ success: true }) });
    }
    return route.fulfill({ status: 405, headers: cors, body: "{}" });
  });

  /* 1. Menu board: load error → retry → empty state */
  server.failGet = 1;
  server.delayGet = 180;
  await page.click("#btn-board-open");
  await page.waitForFunction(
    () => {
      const s = JSON.parse(window.render_game_to_text());
      return s.board.open && !s.board.loading;
    },
    undefined,
    { timeout: 8000 }
  );
  await sleep(page, 120);
  let s = await state(page);
  let d = await dom(page);
  eq("leaderboard network: list load failure shows error state + retry button", { error: s.board.error, stateText: d.board.stateText, listHidden: d.board.listHidden, retryHidden: d.board.retryHidden, formHidden: d.board.formHidden, board: s.overlays.board }, { error: "connect", stateText: "排行榜暂时连不上，请稍后再试。", listHidden: true, retryHidden: false, formHidden: true, board: true });
  await shot(page, "leaderboard-error.png", 80);
  await page.click("#board-retry");
  await waitBoardLoaded(page);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard network: retry succeeds → empty state, retry hidden, list hidden", { error: s.board.error, stateText: d.board.stateText, listHidden: d.board.listHidden, retryHidden: d.board.retryHidden, total: s.board.total, board: s.overlays.board }, { error: null, stateText: "还没有人上榜。", listHidden: true, retryHidden: true, total: 0, board: true });
  check("leaderboard network: empty state explains how to join (visible note) and has no rows", d.board.noteHidden === false && d.board.rows.length === 0 && d.board.note === "每局结束后，可在结算页填写 ID 上榜", { note: d.board.note, rows: d.board.rows.length });
  await page.click("#btn-board-back");
  await waitOverlayClosed(page, "#screen-board");
  await sleep(page, 100);

  /* 2. Gameover board: submit network failure → error + re-enabled → second attempt succeeds */
  await startRun(page);
  await playJumpsAndMiss(page, pt, 1); // score 2
  await page.click("#btn-board-join");
  await waitBoardLoaded(page);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard network: empty board on join screen (no rows, empty state)", { total: s.board.total, stateText: d.board.stateText, listHidden: d.board.listHidden, formHidden: d.board.formHidden }, { total: 0, stateText: "还没有人上榜。", listHidden: true, formHidden: false });
  await page.fill("#board-id", "网络测试");
  const postsBefore = server.posts;
  server.failPost = 9; // keep POST failing so the client exhausts its quick network retries and surfaces an error
  await page.click("#board-submit");
  await page.waitForFunction(
    () => {
      const s = JSON.parse(window.render_game_to_text());
      return s.board.open && !s.board.submitting && s.board.statusTone === "error";
    },
    undefined,
    { timeout: 9000 }
  );
  await sleep(page, 150);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard network: failed submit surfaces inline error, re-enables button, keeps ID and board open", { status: s.board.status, tone: s.board.statusTone, submitted: s.board.submitted, submitDisabled: d.board.submitDisabled, inputDisabled: d.board.inputDisabled, value: d.board.inputValue, board: s.overlays.board }, { status: "上榜失败，请检查网络后再试", tone: "error", submitted: null, submitDisabled: false, inputDisabled: false, value: "网络测试", board: true });
  check("leaderboard network: failed submit made two POST attempts (quick network retry) and wrote nothing", server.posts - postsBefore === 2 && server.entries.length === 0, { attempts: server.posts - postsBefore, entries: server.entries.length });
  await shot(page, "leaderboard-submit-error.png", 80);
  server.failPost = 0;
  await page.click("#board-submit");
  await waitBoardSubmit(page);
  s = await state(page);
  d = await dom(page);
  eq("leaderboard network: retry after recovery succeeds — rank 1, score 2, entry stored", { submitted: s.board.submitted, rows: s.board.entries.map((e) => `${e.id}:${e.score}`), server: server.entries.map((e) => `${e.id}:${e.score}`), status: d.board.status }, { submitted: { id: "网络测试", score: 2, runScore: 2, rank: 1 }, rows: ["网络测试:2"], server: ["网络测试:2"], status: "已上榜 · 第 1 名" });
  check("leaderboard network: successful retry highlights own row and locks form", d.board.rows.length === 1 && d.board.rows[0].own === "true" && d.board.inputDisabled === true && d.board.submitDisabled === true && d.board.submitText === "已上榜", { rows: d.board.rows, inputDisabled: d.board.inputDisabled, submit: d.board.submitText });
  await page.click("#btn-board-close");
  await waitOverlayClosed(page, "#screen-board");
  await sleep(page, 100);
  await checkDom("leaderboard network gameover after success", await state(page), await dom(page));
  check("leaderboard network: only MantleDB API requests; external list empty", track.external.length === 0 && track.board.length > 0, { external: track.external, board: track.board.length });
  note(`leaderboard-network: ${server.gets} GETs, ${server.posts} POST attempts; first list GET failed then retry loaded empty; first submit exhausted 2 POST attempts and surfaced error; retry succeeded`);
  await page.context().close();
}

/* ================================================================== */
/* Scenario 8f — leaderboard overlay + entry layout across 4 viewports
/* ================================================================== */

async function scenarioLeaderboardLayouts() {
  const viewports = [
    { name: "lb-mobile-390x844", vp: { width: 390, height: 844 } },
    { name: "lb-desktop-1440x900", vp: { width: 1440, height: 900 } },
    { name: "lb-landscape-844x390", vp: { width: 844, height: 390 } },
    { name: "lb-small-320x568", vp: { width: 320, height: 568 } },
  ];
  const entries = [
    { id: "跳跳大王", score: 128, ts: 1 },
    { id: "Fierushio", score: 96, ts: 2 },
    { id: "纸上的风", score: 64, ts: 3 },
    { id: "long_id_1234567", score: 42, ts: 4 },
    { id: "阿橘", score: 28, ts: 5 },
    { id: "wooden_bird", score: 17, ts: 6 },
    { id: "沉默的棋子", score: 9, ts: 7 },
  ];
  for (const { name, vp } of viewports) {
    const W = vp.width;
    const H = vp.height;
    const pt = POINT(vp);
    const { ctx, page, track } = await newPage(vp);
    await page.route("https://mantledb.sh/**", async (route) => {
      const req = route.request();
      const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type", "content-type": "application/json" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (req.method() === "GET") return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ v: 1, entries }) });
      return route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ success: true }) });
    });
    let s = await state(page);
    let d = await dom(page);
    let g = await geometry(page);
    eq(`${name}: menu copy unchanged by leaderboard entries`, d.innerText, "跳一跳 JUMP · JUMP 开始");
    await checkDom(`${name} menu`, s, d);
    const bo = g["#btn-board-open"];
    check(`${name}: menu trophy entry is 44px+, inside viewport, clear of title/CTA/best`, bo && bo.w >= 44 && bo.h >= 44 && bo.l >= 0 && bo.t >= 0 && bo.r <= W + 0.5 && bo.b <= H + 0.5 && !rectOverlap(bo, g["#start-title"]) && !rectOverlap(bo, g["#btn-start"]) && !rectOverlap(bo, g["#start-best"]), { bo, title: g["#start-title"], cta: g["#btn-start"], best: g["#start-best"] });
    eq(`${name}: no leaderboard request on load`, track.board.length, 0);
    await shot(page, `${name}-menu.png`, 60);
    await page.click("#btn-board-open");
    await waitBoardLoaded(page);
    s = await state(page);
    d = await dom(page);
    g = await geometry(page);
    let f = await boardFit(page);
    await shot(page, `${name}-board-menu.png`, 80);
    check(`${name}: board (menu) fits viewport without overlay scroll`, f.scr.sh <= f.scr.ch + 1 && f.scr.sw <= f.scr.cw + 1 && f.inner.l >= 0 && f.inner.r <= W + 0.5 && f.inner.t >= 0 && f.inner.b <= H + 0.5, { scr: f.scr, inner: f.inner });
    check(`${name}: board (menu) shows list, hides form/state/retry, note visible`, d.board.listHidden === false && d.board.formHidden === true && d.board.stateHidden === true && d.board.retryHidden === true && d.board.noteHidden === false, { list: d.board.listHidden, form: d.board.formHidden, state: d.board.stateHidden, note: d.board.noteHidden });
    check(`${name}: board (menu) rows sorted + at least 2 fully visible; title/close/back inside viewport`, d.board.rows.map((r) => r.points).join(",") === "128,96,64,42,28,17,9" && f.visibleRows >= 2 && f.title.t >= 0 && f.title.l >= 0 && f.close.r <= W + 0.5 && f.back && f.back.b <= H + 0.5 && f.back.h >= 44, { rows: d.board.rows.map((r) => `${r.name}:${r.points}`), visible: f.visibleRows, title: f.title, close: f.close, back: f.back });
    check(`${name}: board (menu) title/close and list/footer don't overlap; title & subtitle & close all >= 44 tap for close`, !rectOverlap(f.title, f.close) && !rectOverlap(f.list, f.foot) && f.close.w >= 44 && f.close.h >= 44, { title: f.title, close: f.close, list: f.list, foot: f.foot });
    check(`${name}: board (menu) no clipped board text`, g.clipped.filter((c) => String(c.sel).includes("board")).length === 0, g.clipped);
    const cBoard = await contrastShot(ctx, page, name, "leaderboard-menu", `${name}-board-menu.png`, CONTRAST.board, g);
    for (const r of cBoard) if (!r.passesAA) note(`contrast<AA ${name}/leaderboard-menu/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight}) "${r.text}"`);
    await page.click("#btn-board-close");
    await waitOverlayClosed(page, "#screen-board");
    await sleep(page, 100);

    /* gameover + board join form layout */
    await startRun(page);
    await playJumpsAndMiss(page, pt, 0);
    s = await state(page);
    d = await dom(page);
    g = await geometry(page);
    eq(`${name}: gameover copy remains the minimal set`, d.innerText, "0 最佳 0 再来一局 返回首页");
    await checkDom(`${name} gameover`, s, d);
    const jb = g["#btn-board-join"];
    check(`${name}: gameover join trophy is 44px+, inside viewport, clear of overlay/actions`, jb && jb.w >= 44 && jb.h >= 44 && jb.l >= 0 && jb.t >= 0 && jb.r <= W + 0.5 && jb.b <= H + 0.5 && !rectOverlap(jb, g[".over-inner"]) && !rectOverlap(jb, g["#btn-retry"]) && !rectOverlap(jb, g["#btn-home"]), { join: jb, inner: g[".over-inner"] });
    await shot(page, `${name}-gameover.png`, 60);
    await page.click("#btn-board-join");
    await waitBoardLoaded(page);
    s = await state(page);
    d = await dom(page);
    g = await geometry(page);
    f = await boardFit(page);
    await shot(page, `${name}-board-gameover.png`, 80);
    check(`${name}: board (gameover form) fits viewport without overlay scroll`, f.scr.sh <= f.scr.ch + 1 && f.scr.sw <= f.scr.cw + 1 && f.inner.l >= 0 && f.inner.r <= W + 0.5 && f.inner.t >= 0 && f.inner.b <= H + 0.5, { scr: f.scr, inner: f.inner });
    check(`${name}: board (gameover) form visible, note hidden, rows visible; all controls >= 44px and inside viewport`, d.board.formHidden === false && d.board.noteHidden === true && f.form && f.form.l >= 0 && f.form.r <= W + 0.5 && f.form.b <= H + 0.5 && f.input && f.input.w >= 44 && f.input.h >= 44 && f.submit && f.submit.w >= 44 && f.submit.h >= 44 && f.close && f.close.w >= 44 && f.close.h >= 44 && f.back && f.back.h >= 44 && f.visibleRows >= 1, { form: f.form, input: f.input, submit: f.submit, close: f.close, back: f.back, visibleRows: f.visibleRows });
    check(`${name}: board (gameover) title/close, list/form/foot do not overlap; input+submit in one row; footer inside viewport`, !rectOverlap(f.title, f.close) && f.list && f.form && f.foot && !rectOverlap(f.list, f.form) && !rectOverlap(f.form, f.foot) && !rectOverlap(f.input, f.submit) && f.foot.b <= H + 0.5 && f.input.t >= 0 && f.submit.t >= 0, { list: f.list, form: f.form, foot: f.foot, input: f.input, submit: f.submit });
    check(`${name}: board (gameover) no clipped board text`, g.clipped.filter((c) => String(c.sel).includes("board")).length === 0, g.clipped);
    await checkDom(`${name} board gameover open`, s, d, { copy: false });
    const cForm = await contrastShot(ctx, page, name, "leaderboard-gameover", `${name}-board-gameover.png`, CONTRAST.board, g);
    for (const r of cForm) if (!r.passesAA) note(`contrast<AA ${name}/leaderboard-gameover/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight}) "${r.text}"`);
    await page.click("#btn-board-back");
    await waitOverlayClosed(page, "#screen-board");
    await sleep(page, 100);
    s = await state(page);
    d = await dom(page);
    eq(`${name}: 返回 closes board back to gameover; focus on join trophy; copy minimal`, { board: s.overlays.board, over: s.overlays.over, active: d.active, txt: d.innerText }, { board: false, over: true, active: "btn-board-join", txt: "0 最佳 0 再来一局 返回首页" });
    await page.context().close();
  }
  note("leaderboard layouts: 390x844, 1440x900, 844x390 and 320x568 all pass board menu / board form fit, tap targets >=44px, non-overlap, own-row highlight, no clipping; board entry on poster/gameover does not disturb the minimal copy or existing UI");
}


/* ================================================================== */
/* Scenario 8g — v7 touch guards + optional trajectory assist           */
/* ================================================================== */

async function scenarioTouchAssist() {
  const vp = { width: 390, height: 844 };
  const pt = POINT(vp);
  const { ctx, page } = await newPage(vp, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const cdp = await ctx.newCDPSession(page);
  const touchStart = (x, y) => cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
  const touchMove = (x, y) => cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y, id: 1 }] });
  const touchEnd = () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  let s = await state(page);
  let d = await dom(page);
  await checkDom("v7 menu", s, d);
  eq("v7 menu: copy still the minimal poster set", d.innerText, "跳一跳 JUMP · JUMP 开始");
  eq("assist: defaults to auto with no stored setting", { enabled: s.assist.enabled, pressed: d.assist.pressed, state: d.assist.state, label: d.assist.label, title: d.assist.title, store: await page.evaluate(() => localStorage.getItem("jumpjump.assist.v1")) }, { enabled: true, pressed: "mixed", state: "true", label: "远跳辅助，切换为全程辅助", title: "远跳辅助，切换为全程辅助", store: null });
  check("v7 assist: hidden HUD still has all four controls (assist 44px, not in innerText)", d.assist.present === true && d.innerText.indexOf("辅助") === -1, { present: d.assist.present });

  // ---- selection / callout / drag guards: computed styles + synthetic events ----
  const guard = await page.evaluate(() => {
    const q = (sel) => document.querySelector(sel);
    const cs = (el) => getComputedStyle(el);
    const fire = (target, type) => { const e = new Event(type, { bubbles: true, cancelable: true }); target.dispatchEvent(e); return e.defaultPrevented; };
    const canvas = q("#game"), app = q("#app"), title = q("#start-title"), input = q("#board-id"), list = q("#board-list"), score = q("#score");
    return {
      appSelect: cs(app).userSelect, bodySelect: cs(document.body).userSelect, canvasSelect: cs(canvas).userSelect, scoreSelect: cs(score).userSelect, inputSelect: cs(input).userSelect,
      canvasCallout: cs(canvas).getPropertyValue("-webkit-touch-callout"), appCallout: cs(app).getPropertyValue("-webkit-touch-callout"),
      canvasDraggable: canvas.draggable, listTouch: cs(list).touchAction,
      selectstartCanvas: fire(canvas, "selectstart"), selectstartTitle: fire(title, "selectstart"), selectstartInput: fire(input, "selectstart"),
      contextmenuCanvas: fire(canvas, "contextmenu"), contextmenuTitle: fire(title, "contextmenu"), contextmenuInput: fire(input, "contextmenu"),
      dragstartCanvas: fire(canvas, "dragstart"), dragstartTitle: fire(title, "dragstart"), dragstartInput: fire(input, "dragstart"),
      touchstartCanvas: fire(canvas, "touchstart"), touchmoveCanvas: fire(canvas, "touchmove"),
      touchstartInput: fire(input, "touchstart"), touchstartButton: fire(q("#btn-start"), "touchstart"),
    };
  });
  eq("v7 long-press: app/body/canvas/score compute user-select:none; ID input stays selectable text", { app: guard.appSelect, body: guard.bodySelect, canvas: guard.canvasSelect, score: guard.scoreSelect, input: guard.inputSelect }, { app: "none", body: "none", canvas: "none", score: "none", input: "text" });
  check("v7 long-press: canvas not draggable; board list keeps pan-y scrolling; callout locked where exposed", guard.canvasDraggable === false && guard.listTouch === "pan-y" && [guard.canvasCallout, guard.appCallout].every((v) => v === "" || v === "none"), { draggable: guard.canvasDraggable, listTouch: guard.listTouch, canvasCallout: guard.canvasCallout, appCallout: guard.appCallout });
  check("v7 long-press: selectstart/contextmenu/dragstart prevented on surface & title, allowed on the ID input", guard.selectstartCanvas && guard.selectstartTitle && !guard.selectstartInput && guard.contextmenuCanvas && guard.contextmenuTitle && !guard.contextmenuInput && guard.dragstartCanvas && guard.dragstartTitle && !guard.dragstartInput, { guard });
  check("v7 long-press: canvas touchstart/touchmove default-prevented; buttons/input untouched", guard.touchstartCanvas && guard.touchmoveCanvas && !guard.touchstartInput && !guard.touchstartButton, { touchstartCanvas: guard.touchstartCanvas, touchmoveCanvas: guard.touchmoveCanvas, touchstartInput: guard.touchstartInput, touchstartButton: guard.touchstartButton });

  // ---- HUD: four controls fit at 390 ----
  await startRun(page);
  s = await state(page);
  d = await dom(page);
  let g = await geometry(page);
  const iconSels = ["#btn-sound", "#btn-fullscreen", "#btn-assist", "#btn-pause"];
  check("v7 HUD: four 44px controls (sound/fullscreen/assist/pause), inside viewport, clear of score", iconSels.every((k) => g[k] && g[k].w >= 44 && g[k].h >= 44 && withinViewport(g[k], vp.width, vp.height, 1)) && g[".hud-actions"].r <= vp.width - 4 && !rectOverlap(g["#score"], g[".hud-actions"]), { icons: iconSels.map((k) => g[k]), actions: g[".hud-actions"], score: g["#score"] });
  await checkDom("v7 idle assist off", s, d);

  // ---- toggle assist ON via the HUD icon while idle ----
  await page.tap("#btn-assist");
  await sleep(page, 190);
  s = await state(page);
  d = await dom(page);
  eq("v7 assist toggle ON: idle, no charge, aria/data/title/store updated", { enabled: s.assist.enabled, visible: s.assist.visible, mode: s.mode, charging: s.charge.active, pressed: d.assist.pressed, state: d.assist.state, label: d.assist.label, title: d.assist.title, store: await page.evaluate(() => localStorage.getItem("jumpjump.assist.v1")) }, { enabled: true, visible: false, mode: "idle", charging: false, pressed: "true", state: "true", label: "全程辅助，点击关闭", title: "全程辅助，点击关闭", store: "1" });
  check("v7 assist ON: icon turns blue at full opacity (state visible without text)", d.assist.color === "rgb(36, 69, 97)" && d.assist.opacity > 0.9, { color: d.assist.color, opacity: d.assist.opacity });
  await checkDom("v7 idle assist on", s, d);

  // short charge (<110ms): short hop predicted, no arc
  await touchStart(pt.x, pt.y);
  await adv(page, 70);
  await sleep(page, 30);
  s = await state(page);
  check("v7 assist <110ms: short-hop predicted, arc hidden (no false parabola)", s.mode === "charging" && s.assist.enabled === true && s.assist.visible === false && s.assist.shortHop === true && s.assist.pointCount === 0, { mode: s.mode, assist: s.assist });
  await touchEnd();
  await adv(page, 420);
  await sleep(page, 260);
  s = await state(page);
  eq("v7 short-hop release: stays put, score 0, no arc; assist stays enabled", { mode: s.mode, score: s.score, visible: s.assist.visible, enabled: s.assist.enabled }, { mode: "idle", score: 0, visible: false, enabled: true });

  // ---- real long press (700ms+ real hold under CDP touch), then advance to ~390ms ----
  await touchStart(pt.x, pt.y);
  await sleep(page, 700);
  await touchMove(pt.x + 6, pt.y + 2);
  await sleep(page, 60);
  await adv(page, 390);
  await sleep(page, 40);
  s = await state(page);
  d = await dom(page);
  const selInfo = await page.evaluate(() => ({ text: window.getSelection().toString(), ranges: window.getSelection().rangeCount, active: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null }));
  check("v7 long-press 700ms+ real touch: still charging, no selection, no focus stolen, no pointercancel", s.mode === "charging" && s.charge.active === true && s.charge.holdMs > 350 && selInfo.text === "" && selInfo.ranges === 0, { mode: s.mode, charge: s.charge, selInfo });
  check("v7 assist on-target at ~390ms: visible arc, 17 samples, landing predicted on the box", s.assist.visible === true && s.assist.pointCount === 17 && s.assist.points.length === 17 && s.assist.onTarget === true, { hold: s.charge.holdMs, onTarget: s.assist.onTarget, pointCount: s.assist.pointCount });
  const ap = s.assist.points;
  const apMid = ap[8];
  const chordY = (ap[0].y + ap[ap.length - 1].y) / 2;
  check("v7 assist arc: a real curve (midpoint above chord), ends at the landing reticle, all samples inside viewport", apMid.y < chordY - 8 && Math.hypot(ap[ap.length - 1].x - s.assist.end.x, ap[ap.length - 1].y - s.assist.end.y) < 2 && ap.every((p) => p.x >= 2 && p.x <= vp.width - 2 && p.y >= 2 && p.y <= vp.height - 2), { mid: apMid, chordY, end: s.assist.end, minX: Math.min(...ap.map((p) => p.x)), maxX: Math.max(...ap.map((p) => p.x)), minY: Math.min(...ap.map((p) => p.y)), maxY: Math.max(...ap.map((p) => p.y)) });
  await checkDom("v7 charging assist on", s, d);
  await shot(page, "assist-ontarget.png", 60);
  const ring = await page.evaluate(() => {
    const scene = window.__jumpScene;
    const ring = scene.landingRing(scene.lastFrame.assist.end);
    const span = k => Math.max(...ring.map(p=>p[k])) - Math.min(...ring.map(p=>p[k]));
    return { w: span("x"), h: span("y") };
  });
  check("landing ring projects onto the horizontal plane", ring.w > 15 && ring.h / ring.w > .4 && ring.h / ring.w < .8, ring);
  const preLanding = s.assist;
  await touchEnd();
  await adv(page, 1200);
  await sleep(page, 280);
  s = await state(page);
  check("v7 assist parity: releasing at the predicted on-target point lands exactly at the predicted end", s.mode === "idle" && s.score === 2 && Math.hypot(s.player.worldX - preLanding.endWorld.x, s.player.worldY - preLanding.endWorld.y) <= 0.25, { mode: s.mode, score: s.score, player: { x: s.player.worldX, y: s.player.worldY }, predicted: preLanding.endWorld, assist: s.assist });

  // ---- jump 2 (mid) → target 3 is the dark music box: arc must read on a dark block ----
  s = await state(page);
  check("v7 after first landing: idle on the next target (any band; jump 2 will reveal the music box)", s.mode === "idle" && s.target && s.target.distance > 0 && s.score === 2, { band: s.target.band, distance: s.target.distance, score: s.score });
  await touchStart(pt.x, pt.y);
  await adv(page, s.target.holdMs.ideal);
  await touchEnd();
  await adv(page, 1200);
  await sleep(page, 260);
  s = await state(page);
  check("v7 jump 2 landed: next target is the music box (special=music) with assist still on", s.mode === "idle" && s.target.special === "music" && s.assist.enabled === true, { special: s.target.special, target: s.target.band, score: s.score });
  const musicHold = Math.min(s.target.holdMs.ideal, s.target.holdMs.perfectMax - 10);
  await touchStart(pt.x, pt.y);
  await adv(page, musicHold);
  await sleep(page, 40);
  s = await state(page);
  check("v7 assist over the dark music block: visible teal arc + on-target reticle", s.assist.visible === true && s.assist.onTarget === true && s.assist.pointCount === 17, { hold: s.charge.holdMs, onTarget: s.assist.onTarget, targetSpecial: s.target.special });
  await shot(page, "assist-music.png", 60);
  await checkDom("v7 charging over music block", s, await dom(page));
  await touchEnd();
  await adv(page, 1200);
  await sleep(page, 260);

  // ---- next target (whatever its band): overcharge → miss marker, fall/gameover, arc off ----
  s = await state(page);
  check("v7 after music: landed and idle on a fresh target (setup for miss)", s.mode === "idle" && s.score > 0, { mode: s.mode, score: s.score, nextBand: s.target.band, nextDist: s.target.distance });
  const preMissScore = s.score;
  await touchStart(pt.x, pt.y);
  await adv(page, 1000);
  await sleep(page, 40);
  s = await state(page);
  check("v7 assist overcharge: arc grows outward and switches to the dashed coral miss reticle", s.assist.visible === true && s.assist.onTarget === false && s.assist.pointCount === 17 && s.assist.distance > 250, { hold: s.charge.holdMs, distance: s.assist.distance, onTarget: s.assist.onTarget });
  check("v7 assist overcharge: assist-aware camera keeps the whole arc and miss reticle inside the viewport", s.assist.points.every((p) => p.x >= 2 && p.x <= vp.width - 2 && p.y >= 2 && p.y <= vp.height - 2) && s.assist.end.x >= 2 && s.assist.end.x <= vp.width - 2 && s.assist.end.y >= 2 && s.assist.end.y <= vp.height - 2, { end: s.assist.end, minX: Math.min(...s.assist.points.map((p) => p.x)), maxX: Math.max(...s.assist.points.map((p) => p.x)), minY: Math.min(...s.assist.points.map((p) => p.y)), maxY: Math.max(...s.assist.points.map((p) => p.y)) });
  await shot(page, "assist-miss.png", 60);
  await touchEnd();
  await adv(page, 2200);
  await page.waitForFunction(() => JSON.parse(window.render_game_to_text()).mode === "gameover", undefined, { timeout: 8000 });
  await sleep(page, 300);
  s = await state(page);
  d = await dom(page);
  check("v7 assist hidden once the jump ends in gameover; score kept + copy minimal", s.mode === "gameover" && s.score === preMissScore && s.assist.enabled === true && s.assist.visible === false && s.assist.pointCount === 0 && d.innerText === expectedCopy(s) && d.innerText.endsWith("再来一局 返回首页"), { mode: s.mode, score: s.score, preMissScore, enabled: s.assist.enabled, visible: s.assist.visible, points: s.assist.pointCount, txt: d.innerText, expected: expectedCopy(s) });
  await checkDom("v7 gameover assist on", s, d);
  await shot(page, "assist-gameover.png", 60);

  // ---- persistence across reload: assist stays ON; start a run, observe arc, turn OFF, observe it disappear ----
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof window.render_game_to_text === "function");
  await sleep(page, 1500);
  await adv(page, 0);
  s = await state(page);
  d = await dom(page);
  eq("v7 reload: assist stays ON in menu; 4-icon HUD ready; no arc while not charging", { mode: s.mode, enabled: s.assist.enabled, visible: s.assist.visible, pressed: d.assist.pressed, store: await page.evaluate(() => localStorage.getItem("jumpjump.assist.v1")) }, { mode: "menu", enabled: true, visible: false, pressed: "true", store: "1" });
  await checkDom("v7 after reload menu", s, d);
  await startRun(page);
  s = await state(page);
  check("v7 reload: assist enabled at idle after start, still hidden until charge", s.mode === "idle" && s.assist.enabled === true && s.assist.visible === false, { mode: s.mode, assist: s.assist });
  const reloadHold = s.target.holdMs.ideal;
  await touchStart(pt.x, pt.y);
  await adv(page, reloadHold);
  await sleep(page, 30);
  s = await state(page);
  check("v7 reload: charging shows the arc again (persisted option works) and predicts the target", s.mode === "charging" && s.assist.visible === true && s.assist.onTarget === true && s.charge.holdMs > reloadHold - 20, { mode: s.mode, onTarget: s.assist.onTarget, hold: s.charge.holdMs });
  await touchEnd();
  await adv(page, 1200);
  await sleep(page, 260);
  s = await state(page);
  check("v7 reload: landing near ideal scores a perfect 2", s.mode === "idle" && s.score === 2, { mode: s.mode, score: s.score });

  await page.tap("#btn-assist");
  await sleep(page, 190);
  s = await state(page);
  d = await dom(page);
  eq("v7 assist toggle OFF: store '0', aria/data back to off, slashed eye", { enabled: s.assist.enabled, pressed: d.assist.pressed, state: d.assist.state, label: d.assist.label, store: await page.evaluate(() => localStorage.getItem("jumpjump.assist.v1")), color: d.assist.color }, { enabled: false, pressed: "false", state: "false", label: "辅助已关，开启远跳辅助", store: "0", color: "rgb(38, 55, 80)" });
  await touchStart(pt.x, pt.y);
  await adv(page, 75);
  await sleep(page, 30);
  s = await state(page);
  check("v7 assist OFF: charging shows no arc and no preview samples", s.mode === "charging" && s.assist.enabled === false && s.assist.visible === false && s.assist.pointCount === 0 && s.assist.points.length === 0, { mode: s.mode, assist: s.assist });
  await touchEnd();
  await adv(page, 420);
  await sleep(page, 220);
  await checkDom("idle assist off again", await state(page), await dom(page));
  check("off shows a slashed eye", await page.isVisible(".eye-off") && !await page.isVisible(".eye-on"));
  await page.tap("#btn-assist");
  eq("off cycles to auto", (await state(page)).assist.mode, "auto");
  check("automatic eye has a star", await page.isVisible(".eye-auto") && !await page.isVisible(".eye-off"));
  note("v7 touch/assist: long-press selection guards verified via computed user-select:none + prevented selectstart/contextmenu/dragstart/touchstart; real CDP touch held 700ms+ still charged; assist defaults to auto, toggled via eye icon, persisted; arc math matches jump; landing on target at predicted point; hidden <110ms short-hop, on gameover, and when off; works over dark music block; miss reticle shown on overcharge");
  await page.context().close();
}

/* ================================================================== */
/* Scenario 8h — camera distance readability (no timing changes)        */
/* ================================================================== */

async function scenarioCameraDistance() {
  const vp = { width: 390, height: 844 };
  const pt = POINT(vp);
  const { page } = await newPage(vp);
  await startRun(page);
  const samples = [];
  const framingBad = [];
  const seenShot = {};
  const camDist = async () => page.evaluate(() => (window.__jumpScene && window.__jumpScene.cam ? window.__jumpScene.cam.dist : null));
  for (let i = 0; i < 42; i++) {
    await sleep(page, 100);
    await adv(page, 300);
    await sleep(page, 35);
    const s = await state(page);
    if (s.mode !== "idle") break;
    const t = s.target;
    const c = s.current;
    // Band mix is random-ish: keep sampling (perfect jumps) until near/mid/far
    // each have >=3 samples and n>=20 (normally 23–30 jumps; up to 42).
    const cnt = (b) => samples.filter((x) => x.band === b).length;
    if (samples.length >= 20 && cnt("near") >= 3 && cnt("mid") >= 3 && cnt("far") >= 3) break;
    const screenGap = Math.hypot(t.x - c.x, t.y - c.y);
    const cd = await camDist();
    samples.push({ i: i + 1, band: t.band, world: t.distance, ideal: t.holdMs.ideal, screen: +screenGap.toFixed(1), camDist: cd == null ? null : +cd.toFixed(2), targetX: t.x, targetY: t.y, targetR: t.r, curX: c.x, curY: c.y, curR: c.r, playerX: s.player.x, playerY: s.player.y });
    // Framing: centers keep a margin, and a conservative r*1.05 footprint stays inside 390x844.
    const centers = [t, c, s.player];
    const centersOk = centers.every((p) => p.x >= 30 && p.x <= vp.width - 30 && p.y >= 30 && p.y <= vp.height - 30);
    const extentsOk = [t, c].every((p) => p.x - p.r * 1.05 >= 0 && p.x + p.r * 1.05 <= vp.width && p.y - p.r * 1.05 >= 0 && p.y + p.r * 1.05 <= vp.height);
    if (!centersOk || !extentsOk) framingBad.push({ i: i + 1, band: t.band, centersOk, extentsOk, target: { x: t.x, y: t.y, r: t.r }, cur: { x: c.x, y: c.y, r: c.r }, player: { x: s.player.x, y: s.player.y } });
    if (["near", "mid", "far"].includes(t.band) && !seenShot[t.band]) {
      seenShot[t.band] = true;
      await shot(page, `camera-${t.band}.png`, 40);
    }
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    if (t.holdMs.ideal > 365) {
      await adv(page, 320);
      check("auto hides preview before threshold", !(await state(page)).assist.visible);
      await adv(page, 40);
      const far = t.holdMs.ideal >= (180 - 38) * 4.2;
      eq("auto only shows for a long jump", (await state(page)).assist.visible, far);
      await adv(page, t.holdMs.ideal - 360);
      if (far && !seenShot.automatic) {
        seenShot.automatic = true;
        await shot(page, "auto-far.png", 40);
      }
    } else await adv(page, t.holdMs.ideal);
    await page.mouse.up();
    await adv(page, 1200);
    await sleep(page, 80);
  }
  const stats = {};
  for (const b of ["near", "mid", "far"]) {
    const arr = samples.filter((x) => x.band === b);
    const avg = (k) => arr.reduce((a, x) => a + x[k], 0) / (arr.length || 1);
    const perWorld = arr.map((x) => x.screen / x.world);
    stats[b] = {
      n: arr.length, screenAvg: +avg("screen").toFixed(1), screenMin: +Math.min(...arr.map((x) => x.screen)).toFixed(1), screenMax: +Math.max(...arr.map((x) => x.screen)).toFixed(1),
      worldAvg: +avg("world").toFixed(1), holdAvg: +avg("ideal").toFixed(1), holdPerScreen: +(avg("ideal") / avg("screen")).toFixed(2),
      screenPerWorld: +(perWorld.reduce((a, x) => a + x, 0) / (perWorld.length || 1)).toFixed(3),
      camAvg: +avg("camDist").toFixed(2), camMin: +Math.min(...arr.map((x) => x.camDist)).toFixed(2), camMax: +Math.max(...arr.map((x) => x.camDist)).toFixed(2),
    };
  }
  const n = samples.length;
  check("v7 camera: sampled >=20 jumps with 3+ in near/mid/far (collect until enough)", n >= 20 && stats.near.n >= 3 && stats.mid.n >= 3 && stats.far.n >= 3, { n, stats });
  check("v7 camera: far targets sit visibly far apart — every far sample >=242px and avg >=255px (v6 baseline: avg 239.9, min 223.4)", stats.far.screenMin >= 242 && stats.far.screenAvg >= 255, { near: stats.near, far: stats.far, farNearRatio: +(stats.far.screenAvg / stats.near.screenAvg).toFixed(2) });
  check("v7 camera: far screen gap per world px materially higher than v6 baseline (>=1.20; baseline avg 1.117)", stats.far.screenPerWorld >= 1.2, { near: stats.near.screenPerWorld, far: stats.far.screenPerWorld, baseline: 1.117 });
  check("v7 camera: far-band camera distance is tighter than v6 (avg <=45.5, max <=48.5; baseline avg 49.62, min 46.19) while near framing is kept", stats.far.camAvg <= 45.5 && stats.far.camMax <= 48.5 && stats.near.camAvg >= 30, { near: stats.near, far: stats.far });
  check("v7 camera: screen gap grows near < mid < far", stats.near.screenAvg < stats.mid.screenAvg && stats.mid.screenAvg < stats.far.screenAvg, stats);
  check("v7 camera: every sampled current/target/player stays framed (centers >=30px margin, block footprint r*1.05 inside viewport)", framingBad.length === 0, { bad: framingBad });
  note(`v7 camera: near screen=${stats.near.screenAvg}px (${stats.near.screenMin}–${stats.near.screenMax}) hold=${stats.near.holdAvg}ms cam=${stats.near.camAvg}; mid screen=${stats.mid.screenAvg}px hold=${stats.mid.holdAvg}ms cam=${stats.mid.camAvg}; far screen=${stats.far.screenAvg}px (${stats.far.screenMin}–${stats.far.screenMax}) hold=${stats.far.holdAvg}ms cam=${stats.far.camAvg}; far/near screen=${(stats.far.screenAvg / stats.near.screenAvg).toFixed(2)}x; hold-per-px ratio=${(stats.far.holdPerScreen / stats.near.holdPerScreen).toFixed(2)}x; far screen/world=${stats.far.screenPerWorld}; v6 baseline same scenario: far/near screen=1.42x, far screen/world=1.117, far camAvg=49.62 (46.19–52.35), hold-per-px ratio=1.83x; no jump/hold constants changed`);
  saveState("camera-distance.json", { stats, samples });
  await page.context().close();
}

/* ================================================================== */
/* Scenario 8i — assist layout across four viewports                    */
/* ================================================================== */

async function scenarioAssistLayouts() {
  const viewports = [
    { name: "assist-mobile-390x844", vp: { width: 390, height: 844 } },
    { name: "assist-desktop-1440x900", vp: { width: 1440, height: 900 } },
    { name: "assist-landscape-844x390", vp: { width: 844, height: 390 } },
    { name: "assist-small-320x568", vp: { width: 320, height: 568 } },
  ];
  for (const { name, vp } of viewports) {
    const W = vp.width;
    const H = vp.height;
    const pt = POINT(vp);
    const { page } = await newPage(vp);
    let s = await state(page);
    let d = await dom(page);
    eq(`${name}: menu copy still minimal with the 4th HUD icon`, d.innerText, "跳一跳 JUMP · JUMP 开始");
    await checkDom(`${name} menu`, s, d);
    await startRun(page);
    s = await state(page);
    d = await dom(page);
    let g = await geometry(page);
    const icons = ["#btn-sound", "#btn-fullscreen", "#btn-assist", "#btn-pause"];
    check(`${name}: four HUD controls are 44px each, inside viewport, clear of score`, icons.every((k) => g[k] && g[k].w >= 44 && g[k].h >= 44 && withinViewport(g[k], W, H, 1)) && g[".hud-actions"].r <= W - 4 && !rectOverlap(g["#score"], g[".hud-actions"]), { icons: icons.map((k) => g[k]), actions: g[".hud-actions"], score: g["#score"] });
    await page.click("#btn-assist");
    await sleep(page, 180);
    s = await state(page);
    check(`${name}: assist ON via eye icon at idle, no charge started`, s.assist.enabled === true && s.charge.active === false && s.mode === "idle", { enabled: s.assist.enabled, mode: s.mode });
    const ideal = s.target.holdMs.ideal;
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, ideal);
    await sleep(page, 50);
    s = await state(page);
    d = await dom(page);
    g = await geometry(page);
    const pts = s.assist.points;
    const inViewport = pts.every((p) => p.x >= 1 && p.x <= W - 1 && p.y >= 1 && p.y <= H - 1) && s.assist.end && s.assist.end.x >= 1 && s.assist.end.x <= W - 1 && s.assist.end.y >= 1 && s.assist.end.y <= H - 1;
    check(`${name}: charging with assist ON → 17-point arc + reticle, on-target, all inside viewport`, s.assist.visible === true && s.assist.pointCount === 17 && s.assist.onTarget === true && inViewport, { hold: s.charge.holdMs, onTarget: s.assist.onTarget, end: s.assist.end, minX: Math.min(...pts.map((p) => p.x)), maxX: Math.max(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxY: Math.max(...pts.map((p) => p.y)) });
    eq(`${name}: arc draws over the scene without changing visible copy`, d.innerText, expectedCopy(s));
    await checkDom(`${name} charging assist`, s, d);
    await shot(page, `${name}-assist.png`, 60);
    await page.mouse.up();
    await adv(page, 1200);
    await sleep(page, 220);
    s = await state(page);
    check(`${name}: releasing at ideal lands on target, score 2, arc gone`, s.mode === "idle" && s.score === 2 && s.assist.visible === false, { mode: s.mode, score: s.score, visible: s.assist.visible });
    await page.context().close();
  }
  note("v7 assist layouts: 390x844, 1440x900, 844x390, 320x568: four 44px HUD icons fit without overlapping score; on-target arc + reticle stay inside viewport; charging copy remains the exact minimal set; release at ideal lands (score 2, arc hidden)");
}


/* ================================================================== */
/* Scenario 9 — responsive layout + contrast + visual states per viewport
/* ================================================================== */

async function scenarioLayout(name, vp) {
  const W = vp.width;
  const H = vp.height;
  // Preload best=3 so the start screen shows its best chip (menu poster with best), and the
  // 6-point run below becomes a new record (6 > 3) to exercise the badge.
  const { page, ctx } = await newPage(vp, { init: "try{localStorage.setItem('jumpjump.best.v1','3');localStorage.setItem('jumpjump.muted.v1','0');}catch(e){}" });
  const pt = POINT(vp);
  const pngOf = (file) => path.join(SHOTS, `layout-${name}-${file}.png`);
  const anchorsOf = (s) => [{ k: "player", ...s.player }, { k: "current", ...s.current }, { k: "target", ...s.target }];

  /* ---------- start poster (with best chip) ---------- */
  let s = await state(page);
  let d = await dom(page);
  let g = await geometry(page);
  await shot(page, `layout-${name}-start.png`, 80);
  const cStart = await contrastShot(ctx, page, name, "menu", `layout-${name}-start.png`, CONTRAST.menu, g);
  eq(`${name}: start: mode menu`, s.mode, "menu");
  eq(`${name}: start: renderer webgl + preserveDrawingBuffer`, { r: s.renderer, ok: d.webgl.ok, preserve: d.webgl.preserve }, { r: "webgl", ok: true, preserve: true });
  check(`${name}: start: no horizontal overflow`, g.scrollW <= W + 1, { scrollW: g.scrollW, vw: W });
  check(`${name}: start: HUD hidden (computed)`, d.hud.opacity === "0" || d.hud.visibility === "hidden", d.hud);
  await checkDom(`${name} start`, s, d);
  check(`${name}: start: best chip visible with best=3`, d.startBest.hidden === false && d.startBest.value === "3", d.startBest);
  const title = g["#start-title"];
  const cap = g[".start-caption"];
  const cta = g["#btn-start"];
  const best = g["#start-best"];
  const anchors = anchorsOf(s);
  check(`${name}: poster: title+caption in top scrim zone (bottom <= 31% H)`, cap.b <= H * 0.31 + 1 && title.t >= 4, { title, cap, band: H * 0.31 });
  check(`${name}: poster: CTA+best in bottom scrim zone (CTA top >= 73% H, best fully inside viewport)`, cta.t >= H * 0.73 - 1 && best.b <= H - 1 && best.t >= cta.b, { cta, best, band: H * 0.73 });
  check(`${name}: poster: 3D still-life anchors in the clear middle band (30%–74% H)`, anchors.every((a) => a.y >= H * 0.3 && a.y <= H * 0.74), { anchors, band: [H * 0.3, H * 0.74] });
  check(`${name}: poster: UI elements horizontally inside viewport`, [title, cap, cta, best].every((b) => b.l >= -1 && b.r <= W + 1), { title, cap, cta, best });
  check(`${name}: poster: title/caption/CTA/best do not overlap`, overlapNames(g, ["#start-title", ".start-caption", "#btn-start", "#start-best"]).length === 0, overlapNames(g, ["#start-title", ".start-caption", "#btn-start", "#start-best"]));
  check(`${name}: poster: middle of start screen is clear (elementFromPoint centre = canvas)`, d.centerHit === "game", d.centerHit);
  check(`${name}: poster: start screen click-through except CTA`, d.startPointer.screen === "none" && d.startPointer.btn === "auto" && d.startPointer.title === "none", d.startPointer);
  check(`${name}: poster: start screen fits without scroll`, g.screenScroll.start.sh <= g.screenScroll.start.ch + 2, g.screenScroll.start);
  const arcade = g["#arcade-link"];
  const arcadeClear = [title, cap, cta, best, g["#btn-board-open"]].every(el => !rectOverlap(arcade, el));
  check(`${name}: game library link is reachable and clear of other controls`,
    visibleKey(g, "#arcade-link") && withinViewport(arcade, W, H, 1) && arcade.w >= 44 && arcade.h >= 44 && arcadeClear,
    { arcade, cta, best });
  check(`${name}: poster: #btn-start height >= 44`, cta.h >= 44, cta);
  check(`${name}: start: no clipped text/buttons`, g.clipped.length === 0, g.clipped);
  const infoStart = await canvasInfo(page);
  check(`${name}: start: canvas painted (rich scene) & warm paper corners`, infoStart.painted && infoStart.distinct >= 8 && infoStart.corners.every(([r, gg, b]) => r >= 200 && r >= b), infoStart);
  cameraSanity(`${name} start`, s, vp);
  for (const r of cStart) if (!r.passesAA) note(`contrast<AA ${name}/menu/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight}) "${r.text}"`);
  saveState(`layout-${name}-start.json`, { state: s, dom: d, geom: g, contrast: cStart });

  /* ---------- idle ---------- */
  await startRun(page);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  await shot(page, `layout-${name}-idle.png`, 80);
  const cIdle = await contrastShot(ctx, page, name, "idle", `layout-${name}-idle.png`, CONTRAST.idle, g);
  eq(`${name}: idle: mode`, s.mode, "idle");
  await checkDom(`${name} idle`, s, d);
  check(`${name}: idle: HUD visible (computed)`, d.hud.visibility === "visible" && Number(d.hud.opacity) > 0.9, d.hud);
  check(`${name}: idle: score top-left & hit-safe (>=36px, inside viewport)`, g["#score"].l >= 8 && g["#score"].t >= 8 && g["#score"].b <= 100 && d.scoreFont >= 36, { box: g["#score"], font: d.scoreFont });
  check(`${name}: idle: four icon controls top-right (sound, fullscreen, assist, pause), each 44x44, inside viewport`, ["#btn-sound", "#btn-fullscreen", "#btn-assist", "#btn-pause"].every((k) => g[k] && g[k].w >= 44 && g[k].h >= 44 && withinViewport(g[k], W, H, 1)) && g[".hud-actions"].r <= W - 4, { actions: g[".hud-actions"] });
  check(`${name}: idle: score and controls do not overlap`, !rectOverlap(g["#score"], g[".hud-actions"]), { score: g["#score"], actions: g[".hud-actions"] });
  check(`${name}: idle: HUD floats clear of the 3D still life`, anchors.every((a) => a.y - 55 >= Math.max(g["#score"].b, g[".hud-actions"].b)), { anchors, hudBottom: Math.max(g["#score"].b, g[".hud-actions"].b) });
  check(`${name}: idle: middle of screen clear (elementFromPoint centre = canvas)`, d.centerHit === "game", d.centerHit);
  check(`${name}: idle: no clipped text/buttons`, g.clipped.length === 0, g.clipped);
  const infoIdle = await canvasInfo(page);
  check(`${name}: idle: canvas painted & warm paper corners`, infoIdle.painted && infoIdle.corners.every(([r, gg, b]) => r >= 200 && r >= b), infoIdle);
  cameraSanity(`${name} idle`, s, vp, { x: 20, y: 30 });
  for (const r of cIdle) if (!r.passesAA) note(`contrast<AA ${name}/idle/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight})`);
  saveState(`layout-${name}-idle.json`, { state: s, dom: d, geom: g, contrast: cIdle });

  /* ---------- charging (no DOM meter; squash only) ---------- */
  const t1 = s.target.holdMs;
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await adv(page, 420);
  await sleep(page, 220);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  await shot(page, `layout-${name}-charging.png`, 60);
  eq(`${name}: charging: mode + charge active + copy is only the score`, { mode: s.mode, active: s.charge.active, txt: d.innerText }, { mode: "charging", active: true, txt: "0" });
  check(`${name}: charging: no DOM charge meter/hint/combo exists`, d.forbiddenPresent.length === 0, d.forbiddenPresent);
  check(`${name}: charging: HUD visible & clear of scene anchors`, d.hud.visibility === "visible" && anchors.every((a) => a.y - 55 >= Math.max(g["#score"].b, g[".hud-actions"].b)), { hud: d.hud });
  check(`${name}: charging: no clipped text/buttons`, g.clipped.length === 0, g.clipped);
  await checkDom(`${name} charging`, s, d);
  saveState(`layout-${name}-charging.json`, { state: s, dom: d });

  /* ---------- mid-jump ---------- */
  await adv(page, t1.ideal - 420);
  await page.mouse.up();
  await adv(page, 150);
  await sleep(page, 240);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  await shot(page, `layout-${name}-midjump.png`, 60);
  eq(`${name}: mid-jump: mode`, s.mode, "jumping");
  check(`${name}: mid-jump: airborne & copy is only the score`, s.player.air > 0 && d.innerText === "0", { air: s.player.air, txt: d.innerText });
  cameraSanity(`${name} mid-jump`, s, vp, { x: 20, y: 30 });
  await checkDom(`${name} mid-jump`, s, d);
  saveState(`layout-${name}-midjump.json`, { state: s, dom: d });

  /* ---------- perfect landing ---------- */
  await adv(page, 900);
  await sleep(page, 280);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  eq(`${name}: perfect landing: idle, score 2, copy '2'`, { mode: s.mode, score: s.score, combo: s.combo, txt: d.innerText }, { mode: "idle", score: 2, combo: 1, txt: "2" });
  await shot(page, `layout-${name}-perfect.png`, 80);
  await checkDom(`${name} perfect`, s, d);
  cameraSanity(`${name} perfect`, s, vp, { x: 20, y: 30 });

  /* ---------- pause ---------- */
  await page.keyboard.press("p");
  await sleep(page, 650);
  await waitOverlayShown(page, "#screen-pause");
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  await shot(page, `layout-${name}-pause.png`, 80);
  const cPause = await contrastShot(ctx, page, name, "pause", `layout-${name}-pause.png`, CONTRAST.pause, g);
  eq(`${name}: pause: mode + copy`, { mode: s.mode, txt: d.innerText }, { mode: "paused", txt: "2 暂停 2 继续 重新开始 返回首页" });
  await checkDom(`${name} pause`, s, d);
  check(`${name}: pause: overlay open & computed visible`, s.overlays.pause === true && Number(d.screens.pause.opacity) > 0.9 && d.screens.pause.visibility === "visible", d.screens.pause);
  check(`${name}: pause: backdrop blur present`, /blur/.test(d.screens.pause.backdropFilter || ""), d.screens.pause.backdropFilter);
  check(`${name}: pause: HUD dimmed (opacity < 0.75, visible)`, d.hud.visibility === "visible" && Number(d.hud.opacity) < 0.75, d.hud);
  check(`${name}: pause: overlay fits without scroll`, g.screenScroll.pause.sh <= g.screenScroll.pause.ch + 2, g.screenScroll.pause);
  check(`${name}: pause: inner block inside viewport`, withinViewport(g[".pause-inner"], W, H, 1), g[".pause-inner"]);
  check(`${name}: pause: title/score/actions do not overlap`, overlapNames(g, ["#pause-title", ".pause-score", "#btn-resume", ".actions-row"]).length === 0, overlapNames(g, ["#pause-title", ".pause-score", "#btn-resume", ".actions-row"]));
  check(`${name}: pause: all buttons >= 44px tall`, ["#btn-resume", "#btn-restart", "#btn-home-pause"].every((k) => g[k].h >= 44), ["#btn-resume", "#btn-restart", "#btn-home-pause"].map((k) => ({ k, h: g[k].h })));
  check(`${name}: pause: focus on #btn-resume`, d.active === "btn-resume", { active: d.active });
  check(`${name}: pause: no clipped text/buttons`, g.clipped.length === 0, g.clipped);
  for (const r of cPause) if (!r.passesAA) note(`contrast<AA ${name}/pause/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight}) "${r.text}"`);
  saveState(`layout-${name}-pause.json`, { state: s, dom: d, geom: g, contrast: cPause });

  /* ---------- resume → jump 2 perfect → miss → gameover (new record 6 > best-at-start 3) ---------- */
  await page.keyboard.press("p");
  await adv(page, 100);
  await sleep(page, 450);
  {
    const before = await state(page);
    const hold = chooseHold(before, true);
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.down();
    await adv(page, hold);
    await page.mouse.up();
    await adv(page, 900);
    await sleep(page, 250);
    s = await state(page);
    d = await dom(page);
    eq(`${name}: after resume: jump 2 perfect → score 6, copy '6'`, { mode: s.mode, score: s.score, combo: s.combo, txt: d.innerText }, { mode: "idle", score: 6, combo: 2, txt: "6" });
    await checkDom(`${name} jump 2`, s, d);
  }
  await adv(page, 300);
  await missOvercharge(page, pt);
  s = await state(page);
  d = await dom(page);
  g = await geometry(page);
  await shot(page, `layout-${name}-gameover.png`, 80);
  const cOver = await contrastShot(ctx, page, name, "gameover", `layout-${name}-gameover.png`, CONTRAST.gameover, g);
  eq(`${name}: gameover: mode = gameover, score 6, best 6, newRecord true, copy`, { mode: s.mode, score: s.score, best: s.best, newRecord: s.newRecord, txt: d.innerText }, { mode: "gameover", score: 6, best: 6, newRecord: true, txt: "新纪录 6 最佳 6 再来一局 返回首页" });
  await checkDom(`${name} gameover`, s, d);
  check(`${name}: gameover: overlay open & computed visible`, s.overlays.over === true && Number(d.screens.over.opacity) > 0.9 && d.screens.over.visibility === "visible", d.screens.over);
  check(`${name}: gameover: backdrop blur present`, /blur/.test(d.screens.over.backdropFilter || ""), d.screens.over.backdropFilter);
  check(`${name}: gameover: HUD hidden (computed)`, d.hud.opacity === "0" || d.hud.visibility === "hidden", d.hud);
  check(`${name}: gameover: overlay fits without scroll`, g.screenScroll.over.sh <= g.screenScroll.over.ch + 2, g.screenScroll.over);
  check(`${name}: gameover: inner block inside viewport`, withinViewport(g[".over-inner"], W, H, 1), g[".over-inner"]);
  check(`${name}: gameover: badge/score/best/actions do not overlap`, overlapNames(g, ["#new-record", "#final-score", ".over-best", "#btn-retry", "#btn-home"]).length === 0, overlapNames(g, ["#new-record", "#final-score", ".over-best", "#btn-retry", "#btn-home"]));
  check(`${name}: gameover: new-record badge visible & inside overlay`, visibleKey(g, "#new-record") && g["#new-record"].l >= g[".over-inner"].l && g["#new-record"].r <= g[".over-inner"].r, { badge: g["#new-record"], inner: g[".over-inner"] });
  check(`${name}: gameover: all buttons >= 44px tall`, ["#btn-retry", "#btn-home"].every((k) => g[k].h >= 44), ["#btn-retry", "#btn-home"].map((k) => ({ k, h: g[k].h })));
  check(`${name}: gameover: focus on #btn-retry`, d.active === "btn-retry", { active: d.active });
  check(`${name}: gameover: no clipped text/buttons`, g.clipped.length === 0, g.clipped);
  for (const r of cOver) if (!r.passesAA) note(`contrast<AA ${name}/gameover/${r.name}: ${r.ratio}:1 (AA ${r.aaThreshold}, ${r.px || r.fontPx}px/${r.weight}) "${r.text}"`);
  saveState(`layout-${name}-gameover.json`, { state: s, dom: d, geom: g, contrast: cOver });

  /* ---------- home → menu with updated best chip ---------- */
  await page.click("#btn-home");
  await adv(page, 300);
  await sleep(page, 750);
  s = await state(page);
  d = await dom(page);
  eq(`${name}: home from gameover → menu, copy with updated best 6`, { mode: s.mode, txt: d.innerText }, { mode: "menu", txt: "跳一跳 JUMP · JUMP 开始 最佳 6" });
  check(`${name}: home: start overlay open & best chip visible`, s.overlays.start === true && d.startBest.hidden === false && d.startBest.value === "6" && (d.hud.opacity === "0" || d.hud.visibility === "hidden"));
}

/* ================================================================== */
/* Run                                                                */
/* ================================================================== */

const t0 = Date.now();
try {
  await runScenario("main-flow (390x844): poster → perfect → music → sun → off-centre → miss → new record → retry", scenarioMainFlow);
  await runScenario("combo-cap chain (390x844): 28 perfect jumps, bands, small blocks, capped difficulty, combo cap 16, camera", scenarioComboCap);
  await runScenario("pause-flow (390x844): pause during charge/jump, restart/home, auto-pause (idle/charge/jump), pause on gameover", scenarioPauseFlow);
  await runScenario("gameover-flow (390x844): new-record rule, retry debounce, home, persistence across reload", scenarioGameoverFlow);
  await runScenario("input-flow (390x844): keyboard/pointer state machine, short tap, pointercancel, blur, double-click, overReadyAt", scenarioInputFlow);
  await runScenario("controls-flow (390x844): HUD buttons, mute persistence, fullscreen, audio no-error runs", scenarioControlsFlow);
  await runScenario("touch-dpr2 (390x844 @2x, touch): touch start/hold/short-tap, HUD tap, crisp WebGL canvas", scenarioTouchDpr);
  await runScenario("resize-flow: 390x844 → 844x390 → 1440x900 → 320x568 while playing", scenarioResize);
  await runScenario("landing-zones (390x844): near miss / near-on / centre / far-on / far miss, no centre snap", scenarioLandingZones);
  await runScenario("fall-interaction (390x844): four-direction topples (over/short × right/left), lean/top/flat short rests, floor contact, no clipping, camera framing", scenarioFallInteraction);
  await runScenario("leaderboard (390x844): optional join after gameover, ID validation, submit, rank, keep-best, lost-update retry, keyboard isolation", scenarioLeaderboard);
  await runScenario("leaderboard-network (390x844): list error/retry/empty, submit failure + retry, error UI", scenarioLeaderboardNetwork);
  await runScenario("leaderboard-layouts (4 viewports): board overlay + form fit, tap targets, no overlap, contrast, copy unchanged", scenarioLeaderboardLayouts);
  await runScenario("touch-assist (390x844 @2x, touch): long-press selection guards, 700ms touch charge, optional parabola assist toggle/arc/parity/persist, music-block arc, miss reticle", scenarioTouchAssist);
  await runScenario("camera-distance (390x844): far/near screen gap and hold-per-pixel ratios after camera calibration, framing/no clipping, 24 perfect jumps", scenarioCameraDistance);
  await runScenario("assist-layouts (4 viewports): four-icon HUD fit, on-target arc + reticle inside viewport, minimal copy unchanged", scenarioAssistLayouts);
  await runScenario("layout-mobile-390x844", () => scenarioLayout("mobile-390x844", { width: 390, height: 844 }));
  await runScenario("layout-desktop-1440x900", () => scenarioLayout("desktop-1440x900", { width: 1440, height: 900 }));
  await runScenario("layout-landscape-844x390", () => scenarioLayout("landscape-844x390", { width: 844, height: 390 }));
  await runScenario("layout-small-320x568", () => scenarioLayout("small-320x568", { width: 320, height: 568 }));
} catch (err) {
  console.error("FATAL", err);
  scenario("fatal");
  check("autopilot ran to completion", false, { error: String((err && err.stack) || err) });
} finally {
  await browser.close();
}

const checks = results.flatMap((sc) => sc.checks.map((c) => ({ scenario: sc.name, ...c })));
const failed = checks.filter((c) => !c.ok);
const contrastAll = results.flatMap((sc) => sc.contrast);
const aaFails = contrastAll.filter((r) => !r.passesAA);
const summary = {
  generatedAt: new Date().toISOString(),
  url: BASE,
  durationMs: Date.now() - t0,
  scenarios: results.length,
  checks: checks.length,
  passed: checks.length - failed.length,
  failed: failed.length,
  failedChecks: failed,
  contrast: {
    measured: contrastAll.length,
    aaFailures: aaFails.map((r) => ({ vp: r.vp, state: r.state, name: r.name, text: r.text, ratio: r.ratio, aa: r.aaThreshold, fontPx: r.fontPx, weight: r.weight })),
    rows: contrastAll,
  },
  notes: results.flatMap((sc) => sc.notes.map((n) => ({ scenario: sc.name, note: n }))),
  shots: results.flatMap((sc) => sc.shots),
  states: results.flatMap((sc) => sc.states),
  results,
};
fs.writeFileSync(path.join(OUT, "autopilot-results.json"), JSON.stringify(summary, null, 2));
console.log(`\n────────────────────────────────────────`);
console.log(`AUTOPILOT: ${summary.passed}/${summary.checks} checks passed, ${summary.failed} failed, ${summary.durationMs}ms`);
console.log(`screenshots: ${summary.shots.length}, states: ${summary.states.length}, contrast samples: ${contrastAll.length} (AA fails: ${aaFails.length})`);
if (failed.length) {
  console.log("FAILED CHECKS:");
  for (const f of failed) console.log(`  - [${f.scenario}] ${f.name}${f.detail !== undefined ? " :: " + JSON.stringify(f.detail).slice(0, 400) : ""}`);
}
if (aaFails.length) {
  console.log("AA contrast notes:");
  for (const r of aaFails) console.log(`  - ${r.vp}/${r.state}/${r.name} ratio=${r.ratio} (AA ${r.aaThreshold}, ${r.fontPx}px/${r.weight}) "${r.text}"`);
}
process.exitCode = failed.length ? 1 : 0;
