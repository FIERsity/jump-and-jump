# 跳一跳 · Design Notes

A quiet, minimal 3D remake of the classic one-button jumping game. This document records the visual direction, the 3D pipeline, the landing/difficulty model, the sound design and how the project is verified.

---

## 1. Design principles

1. **One glance, one number, one button.** In play there is no instruction copy, no logo, no meter, no combo chip, no best-score label. Only a large bare score, three faint icon controls, and the toy-like world. The start screen is a poster: title, still life, one quiet CTA.
2. **A real object, not a vector illustration.** The world is a Three.js still life — matte ceramic blocks and a lathe-turned lacquer pawn on a warm paper cyclorama, lit like product photography. Nothing is a flat two-tone gradient or a white-rimmed "plastic" vector.
3. **Physics you can feel.** The piece keeps its true landing point; it is not magnetised to the block centre. A jump can end short-on, centre, or far-on, and where it lands changes the next jump. Distances are grouped into clearly separated short / medium / long bands; late runs add very small blocks.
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
| 1 | 太近 (too short) | off the near edge → falls, game over |
| 2 | 较近但落到 (near-on) | lands on the near part of the top; +1, no combo; pawn stays off-centre |
| 3 | 正好中间 (perfect) | lands within the centre radius; perfect combo bonus; pawn stays where it actually landed |
| 4 | 较远但落到 (far-on) | lands on the far part of the top; +1, no combo; pawn stays off-centre |
| 5 | 过头 (too long) | off the far edge → falls, game over |

Geometry (top face is a 2:1 isometric projection):

- **Box**: `|dx|/r + |dy|/(0.5r) ≤ 0.90` is on-block.
- **Cylinder**: `sqrt((dx/r)² + (dy/(0.5r))²) ≤ 0.88` is on-block.
- **Perfect**: Euclidean offset from the block centre `≤ 0.22 · r`.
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

### 2.5 Scoring & specials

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
- Camera: long-lens perspective, **24° FOV**, **45° azimuth**, **38.5° elevation**, looking at the current/target pair. The camera fits a padding box around both blocks and the pawn (true position) each frame and eases to it (`1 − e^(−6.2·dt)`), so near/far gaps and off-centre landings stay framed. Menu framing excludes jump headroom and uses slightly more padding so the still life sits in the poster's clear band between title and CTA.

### 3.2 Studio lighting & floor

- **Environment**: `PMREMGenerator.fromScene(RoomEnvironment)` for soft studio reflections; `environmentIntensity ≈ 0.30`.
- **Lights**: warm key directional (`#FFF1DC`, intensity ≈ 2.0) from upper-left/front with a 2048² PCFSoft shadow map; cool fill (`#D9E5EC`, ≈ 0.4); warm rim (`#FFE2C4`, ≈ 0.7); hemisphere fill ≈ 0.2. Lights and the shadow frustum follow the current/target pair so shadows stay sharp in long runs.
- **Floor**: 400×400 matte paper plane tiled every 20 units, following camera focus snapped to 20-unit steps (long runs never see an edge; grain stays anchored to world space). Procedural 512² paper texture: warm base, soft mottling, fine grain and fibres; roughness ≈ 0.95.
- **Contact shadows**: radial-gradient blob planes under blocks and under the pawn (on the block top) complement real cast shadows. Additive warm pool follows the action.
- **Overlay**: a 2D canvas above WebGL draws paper grain, a soft vignette, float labels, twinkles, notes and gold flecks; UI sits above both.

### 3.3 Blocks (`js/models.js`)

- **Box**: `RoundedBoxGeometry`, bevel 0.12, 8 bevel segments; footprint half-size `s = r × 0.022`; **height 1.15**; top at local `y = 0`, body to `y = −1.15`. Blocks sit on the floor at `y = 1.15`.
- **Cylinder**: lathe profile with rounded top rim and subtle belly, 72 radial segments; same height.
- **Material**: `MeshPhysicalMaterial` satin ceramic — roughness 0.60–0.70, clearcoat 0.20–0.34, clearcoat roughness 0.38–0.48, sheen, `envMapIntensity 0.88–1.02`, procedural clay bump and mottled roughness maps. Deliberately matte; no white rim strokes.
- **Palette** (identity → hex):
  - coral `#C2694F` · mustard `#CFA64D` · sage `#889E82` · sky `#6E90AD` · lilac `#987D9C` · teal `#4E807C` · rose `#C5858A` · cream `#E2D3B5`
  - music `#2A3342` + brass `#C8A15E` · sun `#D8A13E` + bone `#EADDBD`
- **Inlays**: regular blocks carry a debossed-looking registration ring + centre dot. Music boxes have a dark medallion, two brass rings and a raised beveled eighth note; sun blocks have a brass ring, eight bone rays and a satin-gold stud. All are geometry, not decals.
- **Trail**: up to four old blocks remain behind the current block; per-block cloned materials are blended toward the paper colour (`0.20 → 0.68`) so the live pair stays the focus and long runs read as a path fading into the set.
- **Entrance**: new target blocks scale/rise in over 0.5 s while the camera glides.

### 3.4 Pawn (`js/models.js`)

- Lathe-turned body (72 radial segments, ~16.7k tris): flat-ish weighted foot radius 0.455, fine turned base steps, concave waist, shoulder, collar, exact spherical head radius 0.34 at y 1.28; total height **1.62** (scaled 1.14× in scene for presence).
- **Material**: dielectric dark lacquer — roughness ≈ 0.30, clearcoat 0.9 → 1.0, clearcoat roughness ≈ 0.16, environment reflections; softened highlights so it reads as black lacquer, not chrome.
- **Brass collar**: brushed torus (metalness, lower roughness), plus a tiny coral pin on the chest.
- **Animation**: charge squash (`sx = 1 + 0.24p`, `sy = 1 − 0.34p`), takeoff stretch, flight lean around the camera-forward axis, landing spring, screen-space fall rotation. Shadows: real cast shadow on the block/floor + soft contact blob that fades with height.

### 3.5 Effects & typography

- Landing rings are real flat ring meshes lying on the block top (gold for perfect/special, ink for normal), plus an additive glow plane; they remain at the true landing point.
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

- **Deterministic autopilot** (`tests/autopilot.mjs`, Playwright + local Chromium): 12 scenarios — main flow, 28-jump perfect chain, pause/auto-pause, game-over rules/persistence, keyboard & pointer state machine, HUD/mute/fullscreen/audio, touch DPR2, resize, **five landing zones**, and four responsive layouts. It checks state, DOM, geometry, contrast, WebGL canvas output, and captures full-page screenshots.
- **Test hooks**:
  - `window.render_game_to_text()` — JSON string with mode, score/best/combo/stats, 3D-projected screen coordinates for pawn/current/target, target band/distance/distanceFromPlayer/small/difficulty, hold windows (`min`, `ideal`, `perfectMin`, `perfectMax`, `max`), charge, overlays, rules.
  - `window.advanceTime(ms)` — deterministic 60 Hz stepping; rAF only paints in manual mode. Charge durations, jump arcs, camera ease and effects advance on the game clock, so a hold is frame-exact.
- **Input guards**: 300 ms real-time pointer guard after start/retry (a double-click cannot leak a charge); 300 ms game-time grace before retry/Space/R after game-over.
- Run `npm test` from the repository root with the server on `http://127.0.0.1:4173`; screenshots and state dumps are written to `output/qa/`. See README for the latest verified counts.
- **Not covered**: Safari/iOS/Firefox, real mobile GPUs, human audio review, low-end performance benchmarks.

---

## 7. References & credits

- Original game concept and feel: WeChat 小游戏「跳一跳」 (2017). No original assets, code or audio are used.
- Art direction references collected during design (not redistributed): original 跳一跳 screenshots; clay/ceramic still-life renders; dark lacquered chess-piece product photography; minimal editorial UI. Key observations: warm seamless paper studio, long soft daylight shadows, muted mineral pigments, rounded bevels, dark glossy pawn with a single metal accent, and a poster-like title/CTA layout. Sources are listed in the design research notes (`docs/reference-brief.md` / local research notes).
- Third-party runtime code: [Three.js](https://threejs.org/) r187 (MIT), bundled locally; license notice preserved in `vendor/THREE-LICENSE.txt`.
- All models, materials, UI, copy, game code, sound synthesis and music motifs in this repository are original work.
