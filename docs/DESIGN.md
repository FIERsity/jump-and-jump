# 跳一跳 · Design Notes

A quiet, minimal 3D remake of the classic one-button jumping game. This document records the visual direction, the 3D pipeline, the landing/difficulty model, the sound design and how the project is verified.

---

## 1. Design principles

1. **One glance, one number, one button.** In play there is no instruction copy, no logo, no meter, no combo chip, no best-score label. Only a large bare score, three faint icon controls, and the toy-like world. The start screen is a poster: title, still life, one quiet CTA.
2. **A real object, not a vector illustration.** The world is a Three.js still life — matte ceramic blocks and a lathe-turned lacquer pawn on a warm paper cyclorama, lit like product photography. Nothing is a flat two-tone gradient or a white-rimmed "plastic" vector.
3. **Physics you can feel.** The piece keeps its true landing point; it is not magnetised to the block centre. A jump can end short-on, centre, or far-on, and where it lands changes the next jump. Touching the rim of the top face still counts — only a centre genuinely beyond the edge falls. Distances are grouped into clearly separated short / medium / long bands; late runs add very small blocks; block tops sit at visibly different heights.
4. **Falls are physical.** A miss is not a straight clip through the floor: an overjump topples forward in the overshoot direction, a short miss slips sideways into open paper, and the piece settles lying on the studio floor with a dust ring — never intersecting a block or the floor. The camera fits the whole falling body.
4. **Hand-feel over tutorials.** Charge feedback is the pawn's squash, the rising tone, and (in 3D) the weight of the piece. No visible charge bar; the same restraint as the original.

---

## 2. The jump model

### 2.1 Charge → distance

Hold **0 → 1050 ms**; power `p = hold / 1050`. Jump distance along the aim line:

```
jumpDistance = 38 + 250 · p     (game px, so 38 → 288)
```

Every jump is aimed from the pawn's **actual standing point** toward the next block's centre. This matters because the pawn no longer stands at the centre of its block.

### 2.2 Five landing positions on every block

For each jump, the target block presents five positions along the jump line:

| # | Position | Result |
|---|---|---|
| 1 | 太近 (too short) | the centre ends before the top face → falls (short miss), game over |
| 2 | 较近但落到 (near-on) | near part of the top / rim; +1, no combo; pawn stays off-centre |
| 3 | 正好中间 (perfect) | lands within the centre radius; perfect combo bonus; pawn stays where it actually landed |
| 4 | 较远但落到 (far-on) | far part of the top / rim; +1, no combo; pawn stays off-centre |
| 5 | 过头 (too long) | the centre ends beyond the top face → falls (overshoot), game over |

Geometry (top face is a 2:1 isometric projection):

- **Box**: `|dx|/r + |dy|/(0.5r) ≤ 1.00` is on-block.
- **Cylinder**: `sqrt((dx/r)² + (dy/(0.5r))²) ≤ 0.98` is on-block.
- **Perfect**: Euclidean offset from the block centre `≤ 0.22 · r`.
- **Edge-friendly tolerance**: the rim itself still counts — landing with the pawn's centre on the edge of the top face is a valid non-perfect landing. Only a centre beyond the top face ("太边缘") falls. Automated boundary runs hold **5 ms inside / 5 ms outside** the on-block boundary: just inside lands (+1, footprint metric ≈ 0.95); just outside falls (metric > 1.0). Initial target (r = 47 box, centre distance 133 px): on-block hold window is `min 300.3 → max 497.7 ms` (was 310.2–487.8 with the former 0.90 factor).
- **No snap**: after a successful landing, `player.position = actual landing point`. The next jump starts there. Near-on and far-on landings are visibly off-centre; a perfect landing keeps the pawn at the exact landing point (also off-centre if you release a few ms away from ideal).
- The centre debossed ring on each block is the visual anchor for "正好中间". The hold-time window for each zone is exposed to tests as `target.holdMs { min, ideal, perfectMin, perfectMax, max }` and derives from the pawn's true position, not the block centre.

Because the pawn can start off-centre, the next jump's required hold shifts by up to ~±80 ms — the game is not a sequence of identical centre-to-centre hops.

### 2.3 Distance bands (why a fixed hold no longer works)

Target blocks are placed at a chosen **centre-to-centre distance** from the current block centre, in three disjoint bands (game px; ideal hold before off-centre offset):

| Band | Centre distance | Approx. ideal hold | Role |
|---|---|---|---|
| near | 90–112 | ~0.23–0.31 s | short hop; gap may become tight for large blocks |
| mid | 136–166 | ~0.41–0.54 s | standard leap |
| far | 192–235 | ~0.65–0.83 s | long leap; camera zooms out |

- Distances are chosen by band first; `D = max(bandDistance, r_cur + r_next + 12)` so blocks never touch, and `D` is capped at 240.
- The **same held duration cannot reliably clear more than one band**; with the off-centre start offset and tightened precision, repeated identical holds fail quickly.
- Band weights shift with difficulty: early runs favour near/mid (`30% / 44% / 26%`), late runs favour far leaps (`18% / 36% / 46%`).
- A band is never repeated three times in a row, so the rhythm keeps changing.
- Scripted specials demonstrate one mid leap (music box, 3rd target) and one far leap (流光, 6th target).

### 2.4 Very small blocks + capped difficulty ramp

Difficulty is driven by **successfully jumped blocks** (`jumpCount`), not score:

```
t = clamp((jumpCount - 1) / 24, 0, 1)     // 0 at the 2nd target, 1 from the 26th target onward, capped
```

| | Early (`t = 0`) | Late (`t = 1`, capped) |
|---|---|---|
| Normal block radius | 46–52 | 37–43 |
| Very small block radius | 34–36, 12% chance | 28–29, 48% chance |
| Special block radius | ~46–50 | ~39–47 |
| Far-leap weight | 26% | 46% |
| Near / mid / far | near 30 / mid 44 / far 26 | near 18 / mid 36 / far 46 |

Small blocks are always regular blocks (never specials) and never smaller than 28 px radius. Their valid landing area is narrow — at `r = 28` a box gives roughly a ±50 ms on-block window and a ±25 ms perfect window, while the distance bands still require clearly different holds. Difficulty saturates after 24 successful jumps, so late play remains hard but learnable rather than continuing to shrink forever.

### 2.5 Block heights (pedestals)

Block tops now sit at visibly different heights above the paper floor. Each block's body extends down from its top face to floor `y = 0`, so a tall block is a real pedestal and a low one a short slab:

| Height class | Top `topY` (3D units) | Look |
|---|---|---|
| low | 0.82–0.98 | short slab |
| standard | 1.06–1.24 | original pedestal |
| tall | 1.44–1.82 | high pedestal |
| music box (special) | 1.20–1.42 | mid |
| 流光 (special) | 1.44–1.68 | tall |

- Weights: low 22% → 18% late, standard 46%, tall 32% → 36% late; no height class three times in a row (anti-repeat in `state.lastHeights`).
- The first pair deliberately shows the difference: current coral block top **1.08**, target sky block top **1.48**.
- The jump pose interpolates foot height from the current `topY` to the target `topY` plus the usual arc (with a little extra clearance for uphill jumps), so the pawn visibly rises onto or drops onto a pedestal. Landing rings, float labels, special twinkles, contact blobs and the follow camera all use the relevant block's `topY`.
- `target.topY`, `current.topY`, `player.footY` and `rules.heightRanges` are exposed to tests. The 28-perfect chain run measured top heights across **0.82–1.76** (low, standard and tall all occur). Block heights do not change the top-view landing geometry or hold windows.

### 2.6 Falling: toppling, floor contact, no clipping

A miss starts a deterministic **fall** state (0.82 s) instead of dropping straight through the world. There are two collision-safe choreographies:

- **Overjump / overshoot** (centre ends beyond the target top): the pawn lands past the far rim at the target top plane and **topples forward in the overshoot direction** (tip direction = jump aim direction). It continues drifting forward (26–34 game px), rotates upright → 90° (`θ = (π/2) · p^1.35`), and falls to the floor on the far side. A slight overshoot therefore reads as the classic "just past the far edge, tip over forward"; a full overcharge falls flat well beyond the target.
- **Short miss** (centre ends before the target): the pawn **slips sideways off the near side, away from the target** (tip direction = lateral to the aim line, toward the outer side of the zigzag), drifts 34–44 game px into open paper and settles on its side. It never drops through the narrow gap between two blocks (the gap can be smaller than the pawn's base) and never clips the target or current block.
- **Floor contact without penetration**: foot height is `FALL_LIFT_R·sinθ + startTopY·(1−p)^1.5` with `FALL_LIFT_R = 0.58` (3D units). Since the lying body's cross-section radius (~0.52) is bounded by the lift term, the lowest point stays at/above the floor (`≥ 0.06` above at rest). At `p = 1`: tilt = 90°, foot height = 0.58, the piece lies on the paper.
- **Block clearance**: an overshoot lands outside the target top (metric > 1) and drifts further away along the overshoot direction; a short miss lands outside both blocks and drifts laterally at an axial position outside both footprints. As the pawn tips, the base points facing the block rotate upward, so the body never sweeps into a block.
- **Environment feedback**: at 80% of the fall (`FALL_IMPACT_AT`) the game fires `scene.triggerFallImpact`: a soft ink ring on the paper floor at the rest point, a puff of paper dust (5 particles), a small dust-coloured settle shake and a light haptic; the real cast shadow follows the lying body.
- **Camera**: the fit includes the pawn's real tilted head position plus a 0.62-unit margin around both foot and head while falling; falling/gameover pad factors (1.42 W / 1.36 H), max camera distance 105, and a faster follow (`1 − e^(−11·dt)`) keep the whole toppling body in frame. The fall ends in the gameover overlay after 0.82 s (plus the usual 300 ms overReadyAt grace).
- **QA evidence** (`fall-interaction` + boundary runs): full overcharge rests **>1.5 footprint metrics beyond the target**, beyond it by >20 px in the overshoot axis; a slight overshoot (+18 ms past max hold) also ends beyond the far rim with kind `over`; a short miss rests outside both blocks with lateral offset > 15 px; all rest poses have tilt ≈ 1.57 rad, foot height 0.58, and stay fully framed mid-fall and at rest.

### 2.7 Scoring & specials

- On-block non-perfect: **+1**, combo resets.
- Perfect: base is replaced by `2 × combo` (combo 1 → +2, 2 → +4, …), capped at combo 16 → **+32**; non-perfect resets combo.
- **音乐盒** (ink indigo + brass note): **+10**, original eight-note music-box motif; scripted on target #3, ~7.5% afterwards.
- **流光** (honey amber + bone star): **+5**, shimmer flourish; scripted on target #6, ~7.5% afterwards.
- Specials are additive with perfect; falling resets combo and ends the run.
- Short tap (`< 110 ms`) is a safe in-place hop: no score, no combo loss, no fail; the pawn stays exactly where it was.
- Best score and mute persist in `localStorage` (`jumpjump.best.v1`, `jumpjump.muted.v1`). New record = final score exceeds the best at the start of the run.

---

## 3. 3D pipeline

### 3.1 Engine & camera

- **Three.js r187**, bundled locally into `vendor/three.bundle.js` (IIFE global `THREE`, includes `RoundedBoxGeometry`, `RoomEnvironment` and post-processing add-ons). No CDN at runtime; WebGL2 required.
- Renderer: antialiased WebGL, ACES Filmic tone mapping, sRGB output, `preserveDrawingBuffer: true` (so test tooling can read the canvas), DPR capped at 2.5.
- Camera: long-lens perspective, **24° FOV**, **45° azimuth**, **38.5° elevation**, looking at the current/target pair. The camera fits a padding box around both blocks (at their own `topY`), the pawn at its true position and pedestal height, and — while falling — the pawn's real tilted head plus body-radius margin. Follow is `1 − e^(−6.2·dt)` in normal play and `1 − e^(−11·dt)` during a fall; falling padding is 1.42 W / 1.36 H (play 1.2 / 1.22, menu 1.34 / 1.52), max distance 105. Near/far gaps, tall/low pedestals, off-centre landings and the whole toppling body stay framed. Menu framing excludes jump headroom so the still life sits in the poster's clear band between title and CTA.

### 3.2 Studio lighting & floor

- **Environment**: `PMREMGenerator.fromScene(RoomEnvironment)` for soft studio reflections; `environmentIntensity ≈ 0.30`.
- **Lights**: warm key directional (`#FFF1DC`, intensity ≈ 2.0) from upper-left/front with a 2048² PCFSoft shadow map; cool fill (`#D9E5EC`, ≈ 0.4); warm rim (`#FFE2C4`, ≈ 0.7); hemisphere fill ≈ 0.2. Lights and the shadow frustum follow the current/target pair so shadows stay sharp in long runs.
- **Floor**: 400×400 matte paper plane tiled every 20 units, following camera focus snapped to 20-unit steps (long runs never see an edge; grain stays anchored to world space). Procedural 512² paper texture: warm base, soft mottling, fine grain and fibres; roughness ≈ 0.95.
- **Contact shadows**: radial-gradient blob planes under blocks and under the pawn (on the block top) complement real cast shadows. Additive warm pool follows the action.
- **Overlay**: a 2D canvas above WebGL draws paper grain, a soft vignette, float labels, twinkles, notes and gold flecks; UI sits above both.

### 3.3 Blocks (`js/models.js`)

- **Box**: `RoundedBoxGeometry`, bevel 0.12, 8 bevel segments; footprint half-size `s = r × 0.022`; height `H = topY` per block (0.82–1.82; default 1.15); top at local `y = 0`, body to `y = −H`. The scene places the block group at `y = topY`, so every block stands on the floor.
- **Cylinder**: lathe profile with rounded top rim and subtle belly, 72 radial segments; same variable height (rim radius clamped by height too); body to `−H`.
- Geometry is cached per `shape : halfSize : height`; inlays stay at the top face (local `y ≈ 0`), unaffected by body height.
- **Material**: `MeshPhysicalMaterial` satin ceramic — roughness 0.60–0.70, clearcoat 0.20–0.34, clearcoat roughness 0.38–0.48, sheen, `envMapIntensity 0.88–1.02`, procedural clay bump and mottled roughness maps. Deliberately matte; no white rim strokes.
- **Palette** (identity → hex):
  - coral `#C2694F` · mustard `#CFA64D` · sage `#889E82` · sky `#6E90AD` · lilac `#987D9C` · teal `#4E807C` · rose `#C5858A` · cream `#E2D3B5`
  - music `#2A3342` + brass `#C8A15E` · sun `#D8A13E` + bone `#EADDBD`
- **Inlays**: regular blocks carry a debossed-looking registration ring + centre dot. Music boxes have a dark medallion, two brass rings and a raised beveled eighth note; sun blocks have a brass ring, eight bone rays and a satin-gold stud. All are geometry, not decals.
- **Trail**: up to four old blocks remain behind the current block; per-block cloned materials are blended toward the paper colour (`0.20 → 0.68`) so the live pair stays the focus and long runs read as a path fading into the set.
- **Entrance**: new target blocks scale/rise in over 0.5 s while the camera glides.

### 3.4 Pawn (`js/models.js`)

- Lathe-turned body (72 radial segments, ~16.7k tris): flat-ish weighted foot radius 0.455, fine turned base steps, concave waist, shoulder, collar, exact spherical head radius 0.34 at y 1.28; total height **1.62** (scaled 1.14× in scene for presence).
- **Material — glazed white porcelain** (replaced the earlier black lacquer): warm ivory-white base `#F1EDE4`, roughness 0.34, clearcoat 1.0, clearcoat roughness 0.085, envMapIntensity 1.12, ior 1.52, sheen 0.55 with warm-white sheen colour, subtle porcelain bump/roughness maps. The deep clearcoat gives the head and shoulder a soft rolled highlight and the environment adds cool/warm bounce; it reads as glazed porcelain, not flat white plastic.
- **Brass collar**: brushed-brass torus at the shoulder (metalness 0.88, roughness 0.30, env 1.45) — the only metal accent. The old coral chest pin ("orange dot") has been **removed**; there is no coloured dot on the pawn.
- **Animation**: charge squash (`sx = 1 + 0.24p`, `sy = 1 − 0.34p`), takeoff stretch, flight lean around the camera-forward axis, landing spring, variable-pedestal arc, and a real topple on miss: the pawn pivots around a world horizontal axis toward the fall tip direction (forward for overjumps, sideways for short misses), with the tilted head followed by the camera, real shadow and floor dust. Shadows: real cast shadow on the block/floor + soft contact blob on the current block top that fades with height.

### 3.5 Effects & typography

- Landing rings are real flat ring meshes lying on the block top (at that block's `topY`; gold for perfect/special, ink for normal), plus an additive glow plane; they remain at the true landing point. A miss adds a soft ink ring + dust puff on the paper floor at the fallen pawn's rest point.
- Float labels anchor to the target block's `topY`; special twinkles sit just above each target's own top.
- 2D overlay particles: gold paper flecks and star sparkles for perfect, an original music note ribbon for the music box, warm tinsel for 流光. Floats are drawn above particles: muted-gold Songti tag (`完美 ×N`, `音乐盒`, `完美 ×N · 流光`) over an ink tabular numeral (`+16`), with a paper halo — no pills or cards.
- Target special blocks have two gentle gold twinkles; the pointer is never decorated.

---

## 4. Interface

- **Typography**: Songti SC for the title and overlay words; Avenir Next / PingFang SC for UI and tabular numerals; fallbacks for Windows/Noto. No web fonts or external assets.
- **Tokens**: paper `#F2EDE3`, ink `#1E1F22`, muted `#5F5A53`, hairline `rgba(30,31,34,.14)`, gold `#A47F45`, gold-deep `#7E5E2E`.
- **Start (poster)**: `跳一跳` top-centre (`clamp(72px, 20vw, 150px)`), small `JUMP · JUMP`, 3D still life in an empty middle band, one ink pill `开始 →`, optional tiny `最佳 N`. Only top/bottom scrims; the middle is fully transparent and click-through. Landscape phones switch to a left-title / centre-scene / right-CTA editorial layout.
- **HUD**: bare score top-left (`clamp(44px, 9.5vw, 58px)`, tabular); three 44px ghost icon buttons (sound, fullscreen, pause) top-right at 58% ink; hairline circle only on hover/focus. Hidden in menu/gameover, dimmed (score ghost) under pause.
- **Pause**: milk-glass veil (`blur(38px) saturate(.82)`), `暂停`, current score, ink `继续` pill, ghost `重新开始 · 返回首页`. No card, no hints.
- **Game over**: same veil; reserved row for gold-deep `✦ 新纪录`, huge tabular score, tiny `最佳 N`, ink `再来一局` pill, ghost `返回首页`. No stats, no eyebrows, no key hints.
- **Accessibility**: AA contrast for all small text (muted hardened to `#5F5A53`), 44px targets, focus-visible rings (gold hairline on the ink pill), safe-area padding, `prefers-reduced-motion`, semantic buttons/labels; no text is conveyed only by color.
- **Keyboard**: `Space` charge/release, `Space`/`Enter` start, `P` pause, `Esc` resume, `R` restart (pause/gameover), `M` mute, `F` fullscreen. Shortcuts are intentionally not printed on screen.

---

## 5. Sound (unchanged from the original build)

Pure WebAudio synthesis, no samples or network: lazy `AudioContext` created on the first gesture; master gain ≈ 0.62 with a transparent soft limiter; every envelope click-free.

- Charge: two slightly detuned oscillators through a lowpass, pitch rising 196 → 489 Hz with power; fast fade on release.
- Jump: pink-noise band-pass "paper breeze" + warm sine pop; land: low sine thud + soft tock + filtered noise tap.
- Perfect: C-pentatonic bell arpeggio, 3 → 5 notes as combo grows.
- Music box: original 8-note motif (E5 G5 A5 C6 A5 G5 E5 C5) with quiet bass; 流光: warm G5–C6–E6 chime + rising pentatonic tinsel + airy shimmer.
- Fail: two soft drooping mallets + exhale; record: three-note G5–C6–E6 flourish; UI: quiet ticks.

Sound is verified numerically (offline renders, peak/RMS, no clipping, mute zeroes output, safe no-ops) — not yet by a human listening pass.

---

## 6. Verification

- **Deterministic autopilot** (`tests/autopilot.mjs`, Playwright + local Chromium): **14 scenarios** — main flow, 28-jump perfect chain (bands, small blocks, difficulty cap, height variation), pause/auto-pause, game-over rules/persistence, keyboard & pointer state machine, HUD/mute/fullscreen/audio, touch DPR2, resize, **five landing zones + edge tolerance (just inside rim counts / just outside falls)**, **fall-interaction (forward toppling overshoot, sideways short miss, floor contact, block-clearance metrics, camera framing)**, and four responsive layouts. It checks state, DOM, geometry, contrast, WebGL canvas output, and captures full-page screenshots.
- **Test hooks**:
  - `window.render_game_to_text()` — JSON string with mode, score/best/combo/stats, 3D-projected screen coordinates for pawn/current/target, target band/distance/distanceFromPlayer/small/difficulty/topY, current topY, pawn footY/worldX/worldY/fallKind/fallTilt, hold windows (`min`, `ideal`, `perfectMin`, `perfectMax`, `max`), charge, overlays, rules (landing tolerances, bands, difficulty cap, fallTime, fallLiftRadius, heightRanges, initial heights).
  - `window.advanceTime(ms)` — deterministic 60 Hz stepping; rAF only paints in manual mode. Charge durations, jump arcs, camera ease and effects advance on the game clock, so a hold is frame-exact.
- **Input guards**: 300 ms real-time pointer guard after start/retry (a double-click cannot leak a charge); 300 ms game-time grace before retry/Space/R after game-over.
- Run `npm test` from the repository root with the server on `http://127.0.0.1:4173`; screenshots and state dumps are written to `output/qa/`. See README for the latest verified counts.
- **Current verified totals:** see README (autopilot **2069/2069**, 14 scenarios after the current iteration's fixes; 71 screenshots, 61 state JSONs, 79 contrast samples / 0 AA; plus 4/4 skill-client bursts in the local QA run). The public repo's `npm test` runs the deterministic autopilot only.
- **Not covered**: Safari/iOS/Firefox, real mobile GPUs, human audio review, low-end performance benchmarks.

---

## 7. References & credits

- Original game concept and feel: WeChat 小游戏「跳一跳」 (2017). No original assets, code or audio are used.
- Art direction references collected during design (not redistributed): original 跳一跳 screenshots; clay/ceramic still-life renders; porcelain/chess-piece product photography; minimal editorial UI. Key observations: warm seamless paper studio, long soft daylight shadows, muted mineral pigments, rounded bevels, a glazed white porcelain pawn with a single brass accent, and a poster-like title/CTA layout. Original-game mechanism sources are listed in [`reference-brief.md`](reference-brief.md).
- Third-party runtime code: [Three.js](https://threejs.org/) r187 (MIT), bundled locally; license notice preserved in `vendor/THREE-LICENSE.txt`.
- All models, materials, UI, copy, game code, sound synthesis and music motifs in this repository are original work.
