# 跳一跳 · Design Notes

A quiet, minimal 3D remake of the classic one-button jumping game. This document records the visual direction, the 3D pipeline, the landing/difficulty model, the sound design and how the project is verified.

---

## 1. Design principles

1. **One glance, one number, one button.** In play there is no instruction copy, no logo, no meter, no combo chip, no best-score label. Only a large bare score, three faint icon controls, and the toy-like world. The start screen is a poster: title, still life, one quiet CTA.
2. **A real object, not a vector illustration.** The world is a Three.js still life — matte ceramic blocks and a lathe-turned lacquer pawn on a warm paper cyclorama, lit like product photography. Nothing is a flat two-tone gradient or a white-rimmed "plastic" vector.
3. **Physics you can feel.** The piece keeps its true landing point; it is not magnetised to the block centre. A jump can end short-on, centre, or far-on, and where it lands changes the next jump. Touching the rim of the top face still counts — only a centre genuinely beyond the edge falls. Distances are grouped into clearly separated short / medium / long bands; late runs add very small blocks; block tops sit at visibly different heights.
4. **Falls are physical and follow the jump axis.** There are two jump directions (target up-right ↖/↗) and two ways to miss, so there are **four topple quadrants**: an overjump topples forward along the jump direction, a short miss topples backward along the reverse direction. The piece settles lying on the studio floor or, when the gap is too tight, leans on / lands back on the previous block top — never intersecting a block or the floor. The camera fits the whole falling body.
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
- `target.topY`, `current.topY`, `player.footY` and `rules.heightRanges` are exposed to tests. The 28-perfect chain run measured top heights across **0.82–1.81** (low, standard and tall all occur). Block heights do not change the top-view landing geometry or hold windows.

### 2.6 Falling: four topple quadrants, floor / block contact, no clipping

A miss starts a deterministic **fall** state (0.82 s). The topple direction is defined in the ground plane along the jump axis `aim` (unit vector from the pawn's launch point toward the target centre), for both zigzag directions:

| Jump direction | Overshoot (centre beyond target) | Short (centre before target) |
|---|---|---|
| Right-forward ↗ | **forward** along `+aim` → topples right/forward beyond the target | **backward** along `−aim` → topples left/back toward the previous block |
| Left-forward ↖ | **forward** along `+aim` → topples left/forward beyond the target | **backward** along `−aim` → topples right/back toward the previous block |

This is a true four-quadrant rule: `tip = +aim` for over, `tip = −aim` for short, and the same tip is mapped to the 3D world axis with `scene` (rotation about `up × tip3D`). The previous build used a lateral (perpendicular) slip for short misses, which made both short quadrants fall sideways instead of backward — fixed in the current build.

- **Overjump / overshoot** (`fallKind: 'over'`, both directions): pawn lands past the far rim at the target top plane, tips **forward along +aim**, drifts 26–34 game px further in the overshoot direction, and rests flat on the paper beyond the target (`restKind: 'flat'`, tilt 90°, footY 0.58). A slight overshoot (hold `max + 18 ms`) also goes over the far rim in +aim.
- **Short miss** (`fallKind: 'short'`, both directions): pawn tips **backward along −aim** toward the previous block. Because two blocks on the floor can leave a gap narrower than the pawn, the short fall has three collision-resolved rest outcomes:
  - `restKind: 'flat'` — there is room behind the landing point: the pawn drifts backward and lies flat on the paper between the blocks (tilt 90°, footY 0.58);
  - `restKind: 'lean'` — the gap is moderate: the pawn hits/yields against the previous block's far edge and rests leaning back, head above the previous block's top or just outside it (tilt < 90°);
  - `restKind: 'top'` — the gap is too tight to fall cleanly: backward momentum carries the pawn up/back onto the previous block's top, ending lying flat **on the block top** (tilt 90°, footY = `curTop + 0.58`, impact ring/dust on the block top). This is the natural "fell back onto the step behind me" outcome and avoids any block interpenetration.
- **Collision solver** (`solveShortFall` in `game.js`): works in the side-view (s, height) plane along `aim`, with the current block rectangle `s ∈ [−E_cur, E_cur], y ≤ curTop` and target rectangle. The pawn is approximated by a stack of tilted discs sampled along its lathe profile (base radius 0.52, waist ≈0.22, head ≈0.39; length 1.847 world units). For the short fall it searches the foot position (backward drift only; clamped to clear the current block's far face) and the greatest rest tilt whose **entire fall path** is collision-free against both blocks and the floor:
  - it first searches the floor-rest path (drift backward from the landing point; rest tilt up to 90°);
  - if the floor rest would be below 57° (blocked/wedged), it tries a backward arc **onto the previous block top** for several arc heights and accepts the first collision-free path (`restKind: 'top'`);
  - `fallDiscHitsRect` uses the same profile and is evaluated on 9–17 samples along the fall, so intermediate frames are checked too, not just the endpoint.
- **No floor penetration:** for floor/lean rests, `footY = 0.58·sinθ + startTopY·(1−p)^1.5` (falling curve) and the lowest disc point stays ≥0 (0.58 lift > 0.52 max radius). For top rests, `footY = lerp(targetTop, curTop + 0.58, easeInOut(p)) + arc·sin(πp)`; the pawn arcs up and over the previous block edge, with the body kept above the block top during the crossing (validated by the same path check).
- **Environment feedback:** at 80% of the fall `scene.triggerFallImpact` spawns a soft ink ring + 5 dust particles + a tiny settle shake (`amp 0.02`) + light haptic. The ring/dust sit on the **paper floor** for flat/lean/over rests, or on the **previous block's top** for `top` rests (`topY` passed through). Real cast shadow follows the body.
- **Camera:** `_makePoints` includes the pawn's true tilted head position (`foot + tip·L·sinθ`) plus a 0.62-unit body margin around foot and head during the fall; falling padding 1.42 W / 1.36 H, max camera distance 105, follow speed 11 vs 6.2 in play. The full topple stays comfortably in frame, including the backward fall onto a tall previous block.
- **QA evidence (final four-direction run):** `over-right`, `over-left` tip = +aim (dot 1.000, cross 0), rest flat beyond target, >1.5 footprint metrics away; `short-right` (160 ms, tight) tip = −aim, lean (tilt ~1.06, foot outside both blocks, head/body above previous top); `short-right room` (200 ms) tip = −aim, flat backward between blocks; `short-left` (edge short, tight) tip = −aim, lands back on the previous block top (`restKind: 'top'`, footY = prevTop+0.58, tilt ~90°); edge-near-off in landing-zones also ends `top`; all rest poses pass the independent body-axis clearance sampler, stay framed and end in gameover; no console errors. (See QA report for the exact final counts.)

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

- Landing rings are real flat ring meshes lying on the block top (at that block's `topY`; gold for perfect/special, ink for normal), plus an additive glow plane; they remain at the true landing point. A miss adds a soft ink ring + dust puff at the fallen pawn's rest point — on the paper floor, or on the previous block's top for a short fall that lands back on it (`topY`).
- Float labels anchor to the target block's `topY`; special twinkles sit just above each target's own top.
- 2D overlay particles: gold paper flecks and star sparkles for perfect, an original music note ribbon for the music box, warm tinsel for 流光. Floats are drawn above particles: muted-gold Songti tag (`完美 ×N`, `音乐盒`, `完美 ×N · 流光`) over an ink tabular numeral (`+16`), with a paper halo — no pills or cards.
- Target special blocks have two gentle gold twinkles; the pointer is never decorated.

---

## 4. Interface

- **Typography**: Songti SC for the title and overlay words; Avenir Next / PingFang SC for UI and tabular numerals; fallbacks for Windows/Noto. No web fonts or external assets.
- **Tokens**: paper `#F2EDE3`, ink `#1E1F22`, muted `#5F5A53`, hairline `rgba(30,31,34,.14)`, gold `#A47F45`, gold-deep `#7E5E2E`.
- **Start (poster)**: `跳一跳` top-centre (`clamp(72px, 20vw, 150px)`), small `JUMP · JUMP`, 3D still life in an empty middle band, one ink pill `开始 →`, optional tiny `最佳 N`. Only top/bottom scrims; the middle is fully transparent and click-through. Landscape phones switch to a left-title / centre-scene / right-CTA editorial layout.
- **HUD**: bare score top-left (`clamp(44px, 9.5vw, 58px)`, tabular); four 44px ghost icon buttons top-right at 58% ink — sound, fullscreen, optional trajectory assist (new, default off; `#btn-assist`), pause. The assist button turns gold-deep at full opacity when on (`aria-pressed=true`, no text node so the minimal copy is unchanged). Hairline circle only on hover/focus. Hidden in menu/gameover, dimmed (score ghost) under pause; full 4-icon row fits 320px, 844×390, 390×844 and 1440×900.
- **Pause**: milk-glass veil (`blur(38px) saturate(.82)`), `暂停`, current score, ink `继续` pill, ghost `重新开始 · 返回首页`. No card, no hints.
- **Game over**: same veil; reserved row for gold-deep `✦ 新纪录`, huge tabular score, tiny `最佳 N`, ink `再来一局` pill, ghost `返回首页`. No stats, no eyebrows, no key hints.
- **Accessibility**: AA contrast for all small text (muted hardened to `#5F5A53`), 44px targets, focus-visible rings (gold hairline on the ink pill), safe-area padding, `prefers-reduced-motion`, semantic buttons/labels; no text is conveyed only by color (assist on/off also uses `aria-pressed` + icon colour; on-target vs miss reticle differs by shape: solid ring+dot vs dashed ring+cross, not colour alone).
- **Keyboard**: `Space` charge/release, `Space`/`Enter` start, `P` pause, `Esc` resume, `R` restart (pause/gameover), `M` mute, `F` fullscreen. `Tab` + `Space`/`Enter` toggles the 4th HUD button (assist); there is intentionally no dedicated assist shortcut and no on-screen hint. Shortcuts are intentionally not printed on screen.

### 4.1 Touch surface: long-press selection lock (v7)

**Problem found.** `user-select:none` was only on `button`. `#app`, `#game`, `#score`, `.hud`, `.screen` computed `user-select:auto`; `-webkit-touch-callout` was unset; `contextmenu` was only prevented for `e.target === canvas`; `pointerdown.preventDefault()` alone does not reliably suppress native mobile long-press selection. On phones, holding the canvas to charge for >~0.5s could start native text/canvas selection (blue range/handles) or a touch callout; the selection gesture fires `pointercancel`, losing the charge. `touch-action:none` only prevents scroll/zoom, not selection.

**Fix (CSS + JS).**
- CSS: `html, body, #app, #app * { -webkit-user-select:none; user-select:none; -webkit-touch-callout:none; }`; `#game` also `-webkit-user-drag:none`; canvas HTML `draggable="false"`. Deliberate exception: `#app input, #app textarea, #app [contenteditable="true"] { -webkit-user-select:text; user-select:text; -webkit-touch-callout:default; }` so the leaderboard ID field keeps selection/paste. `.board-list` keeps `touch-action:pan-y` for scrolling. `::selection` is paper-gold.
- JS (`bindEvents`): document-level `selectstart` / `dragstart` / `contextmenu` call `preventDefault()` unless `isEditableTarget(e.target)` (input/textarea/select/contenteditable). The old canvas-only contextmenu handler is replaced by this general guard. On `dom.canvas`, non-passive `touchstart` & `touchmove` call `preventDefault()` (pointer events still fire; charging works). Button/input touch events are not blocked.
- **Verification**: computed style (app/body/canvas/score = none, ID input = text), canvas `draggable=false`, board list `touch-action:pan-y`; synthetic `selectstart/contextmenu/dragstart` prevented on canvas/title and allowed on `#board-id`; synthetic `touchstart/touchmove` on canvas default-prevented, untouched on button/input; CDP real touch in a `hasTouch/isMobile` Chromium context held 700ms+ and moved while charging — `mode=charging`, no selection text/ranges, no focus stolen, no `pointercancel`, release lands normally. Headless cannot show the native blue selection menu; real iPhone/Android check remains recommended.

### 4.2 Optional trajectory assist (default off) (v7)

**Why.** Without a preview the only feedback for charge power is release; the camera compression (4.3) made far estimates especially hard. A parabola is the honest visual of the actual jump, so it is offered as an opt-in aid rather than changing difficulty.

**Toggle/UI.** `#btn-assist` fourth HUD icon (dotted arc + landing ring SVG, 44×44, no text node); `aria-pressed`, `aria-label` = `开启辅助抛物线` / `关闭辅助抛物线`, `title` = `辅助抛物线：关/开`, `data-assist`. Default false (`readAssist()`: `localStorage.jumpjump.assist.v1`, `'1'` on). `toggleAssist()` flips/persists and plays the existing quiet UI tick. No keyboard shortcut; `Tab` + native button activation works. HUD hidden in menu/gameover and actions hidden under pause, so it is visible from the first run onward; setting persists. `checkDom` verifies label/pressed/data on every state; minimal copy and `expectedCopy` are unchanged.

**State & payload.** `getAssistState()`: `{enabled, visible, preview}`. `visible` iff `enabled && state.mode === 'charging' && holdMs >= SHORT_TAP_MS && preview`. Hidden for short hop, release/jumping, falling, gameover, paused, menu, board. `computeJumpPreview(power, holdMs)` (pure, no state change) uses the same start (`player.x/y`), aim (`target − player`, normalized), distance (`JUMP_MIN + power*JUMP_RANGE`), arc (`52 + 66*power + max(0,endTop−startTop)/AIR_SCALE*0.10`) and height interpolation (`lerp(startTop,endTop,p) + arc*AIR_SCALE*4p(1−p)`) as `startJump`/`getPlayerPose`, sampled 17 times p=0..1. `onTarget` uses the extracted `isOnTargetPoint(x,y,target)`, now shared with `resolveJump` (box metric ≤1.0, cylinder ≤0.98). Payload `assist` exposes `enabled, visible, shortHop, power, holdMs, onTarget, distance, arc, endWorld, end (screen), pointCount, points[{x,y,footY}]` for deterministic assertions.

**Drawing (`scene3d.js::_drawAssist`, inside `_drawOverlay` before particles/floats).**
- Only called when `frame.assist` (non-null while visible). 17 projected points; skip the first two (would sit on the porcelain pawn like painted dots). Dots: radius `(2.15 − 0.95p) × viewScale` (viewScale 0.85–1.25), warm-paper halo (`rgba(247,243,235,.92)`, +1.5px radius) under old-gold/ink core; core colour `#7E5E2E` on-target / `#B05B4B` on predicted miss; alpha 0.94→0.72; round caps. No neon/glow/pulse/text/sfx; `prefers-reduced-motion` unaffected (static functional indicator).
- Reticle at the exact predicted foot point: 8.6px ring (`viewScale`). On-target: solid ring, centre dot. Miss: dashed ring, small × cross. Both have a thick paper halo for legibility on cream/sky/coral and the dark music box. Drawn under float text/particles and under DOM HUD; not at all when off.
- Frames: arc/reticle lie in the 2D overlay canvas, so no text/DOM/copy changes; screenshots at 2× check on-target (blue/white/cream), dark music box (gold ring reads via halo), miss (coral dashed ×), 4 viewports; all arc points & reticle inside viewport.
- **Math parity test**: at the initial target, charge to ~399ms where `onTarget=true`, capture preview `endWorld`, release; actual `player.worldX/Y` equals predicted within ≤0.25 world px, score +2 perfect; midpoint above chord confirms curve; `onTarget` true at target, false at overcharge; `pointCount=17`.
- **Camera coupling**: while `frame.assist` exists, all arc sample points + end are added to `_makePoints`, so an overcharge cannot push the reticle/arc off-screen. This only affects charging when the option is ON; regular idle/jump/fall/gameover/menu framing is untouched.

### 4.3 Camera distance calibration — camera only, no timing/jump changes (v7)

**Measured cause (v6 baseline, 390×844, camera-distance scenario).** Hold time maps linearly to **world** distance: `ideal=(distance−38)×(1050/250)= (d−38)×4.2ms` ⇒ near 90–112→218–311ms, mid 136–166→412–538ms, far 192–235→647–827ms. But `_desiredCamera` fits both blocks' full base/top footprints, the pawn head (+0.7 extra), and a worst-case arc-midpoint headroom (`+pawnH+0.82`), then uses `padW 1.20`, `padH 1.22`, `+2.6` back-off. Far targets (and tall pedestals) push the camera back; 3D 38.5° elevation & 45° azimuth compress the depth gap. Result from the fixed scenario: near/mid/far **screen centre gaps ≈169 / 201 / 240px**, ideal holds ≈285 / 477 / 744ms → far/near screen **1.42×** vs hold **2.6×**; hold per screen px far/near **1.83×**; far cam distance avg **49.62**; far screen/world **1.117**. (An earlier 24-jump quick probe saw near 160 / mid 201 / far 237–245px and 258/489/739ms — same pattern.)

**Change (only `_desiredCamera` in `scene3d.js`).**
- Compute `farness` for play modes only (`!menu && !falling && !gameover`): `target.band === 'far' → 1`, `'near' → 0`, otherwise `clamp((gapPx − 128)/80, 0, 0.5)` (initial 133 → ~0.06; mid 136–166 → 0.1–0.48); no target blocks → 0.
- Play padding: `padW = 1.20 − 0.15·farness` (far **1.05**), `padH = 1.22 − 0.19·farness` (far **1.03**); back-off `2.6 − 1.0·farness` (far **1.6**). Menu (`1.34/1.52`), falling/gameover (`1.42/1.36`, +2.6) stay exactly as before, preserving loose fall framing; near band gets 1.20/1.22/+2.6 as before. The existing focus centring (`centerY .545`) and smoothing `k=6.2` (11 for falling/gameover) remain.
- Assist-aware fit (4.2): when `frame.assist.points` exists, append arc samples + end at `footY+0.12` to `_makePoints`; enables camera to follow the predicted overcharge arc so the reticle stays visible; only when charging with assist ON.
- **Not changed:** `MAX_HOLD_MS 1050`, `JUMP_MIN 38`, `JUMP_RANGE 250`, band ranges, `MAX_CENTER_DISTANCE 240`, landing tolerances, perfect radius, score/combo/specials, fall constants/logic, jump durations/arc, physics. No offline/online behavior touched.

**Measured after (same scenario, v7; full QA numbers in report).** Representative multi-run: near/mid/far average screen gaps ≈166.7 / 215.3 / 273.5px; far/near screen ratio ≈1.64× (baseline 1.42×); far screen/world ≈1.299 (baseline 1.117); far camera avg ≈41.87 (baseline 49.62); hold-per-screen ratio ≈1.59× (baseline 1.83×); every far sample ≥248.7px and avg ≥255px; every sampled current/target/player stays framed (centres ≥30px margin, block footprint r×1.05 inside 390×844). The four-viewport layout, 28-jump chain, landing, fall and resize suites all pass. `camera-distance` asserts far min ≥242, far avg ≥255, far screen/world ≥1.20, far cam avg ≤45.5 & max ≤48.5, near cam avg ≥30, near<mid<far, and framing. The band mix is random-ish, so it keeps doing perfect jumps until there are ≥3 samples per band and n≥20 (up to 42 jumps).

**Honest limitation.** The world-only camera cannot make screen gap grow as fast as hold time (far/near hold ≈2.6×, screen ≈1.5–1.7×): keeping both blocks on a 390px screen limits how far apart far targets can sit. The rest of the gap is bridged by the optional parabola; per user decision the hold curve was **not** changed.

---

## 5. Leaderboard (optional, after game over)

**Goal.** Every finished run can optionally be placed on a public board under a player-supplied display ID; viewing the board is available from the poster and from gameover. Joining is never required and never interrupts `再来一局` / `返回首页`.

### 5.1 Entry points & minimal-copy contract

- Two trophy/leaderboard-bar icon buttons (`board-entry`): `#btn-board-open` at the **bottom-left of the start poster** (`data-label="排行榜"`, aria-label/title `排行榜`), and `#btn-board-join` at the **top-right of gameover** (`data-label="上榜"`, aria-label/title `加入排行榜`; after a successful submit `已上榜`, aria-label `已上榜，查看排行榜`).
- The visible tiny label is **CSS generated content** (`::after { content: attr(data-label) }`), so the actual DOM text (and `document.body.innerText`) of the poster and gameover is unchanged: `跳一跳 JUMP · JUMP 开始 [最佳 N]` and `[新纪录 ]N 最佳 M 再来一局 返回首页`. Accessible names are real `aria-label`/`title` attributes. This keeps the minimal copy QA contract exact while still being visible & readable.
- Buttons are 50×50 px on phone (44×44 in compact landscape), `pointer-events:auto` inside the click-through poster, and never overlap the title, CTA, best chip, gameover score or actions.

### 5.2 Board overlay

- `#screen-board` is a `.screen--veil` milk-glass dialog (`role="dialog" aria-modal="true"`, `aria-labelledby="board-title"`), z-index 70 above poster (20) and gameover/pause (40). Opening sets the underlying start/over screens `inert`; closing restores focus to the trophy trigger and the screens' inert state. `Esc`, the top-right ×, the bottom `返回` button and clicking the veil backdrop all close it.
- Structure: Songti title `排行榜` + small caption `分数越高 · 排名越前`; close icon; note for menu-origin (`每局结束后，可在结算页填写 ID 上榜`); state area; scrollable `<ol>` list; optional form (only from gameover); footer `返回` / (on list error) `重试`.
- Rows: `rank` (01, 02 …; top 3 old-gold), display ID (`textContent` only, ellipsis + `title`), score (tabular numerals). Rows are 44px min height on phone, 36px compact in landscape. Own row gets `.board-row[data-own="true"]` (soft gold tint + gold-deep name).
- Display: top **30** rows; if the submitted ID is outside the top 30, append `…` and the own row at its true rank. Stored maximum is **300** entries.
- States: loading `正在读取排行榜…`; empty `还没有人上榜。`; list error `排行榜暂时连不上，请稍后再试。` + `重试`; list loaded; form submitting `正在上榜…`; success `已上榜 · 第 N 名` (+ `（保留该 ID 最佳 M 分）` when same ID already had a higher score); submit error `上榜失败，请检查网络后再试` (button/input re-enabled; ID and list kept).
- Layout: base max-width 520px centered; mobile 390×844 fits without overlay scroll; 320×568 fits; 1440×900 centered; 844×390 compact (caption/label/hint hidden; input/button/close/back ≥44px; list scrolls within ~26vh; total ~286px). List owns its own scroll; the screen never needs to scroll in the verified viewports. All board selectors (except the scrollable list) are covered by the geometry/clipping checks in the layout scenario; board text is measured for AA contrast.

### 5.3 Submitting an ID after game over

- Form only appears when the board is opened **from gameover** (`board.source === "gameover"`): `本局得分 N` + `<label for="board-id">你的 ID</label>` + text input (maxlength 16, placeholder `1–16 个字符`, autocomplete off) + `上榜` submit button + hint `只发送 ID 与本局分数 · 可不填，直接返回` + live status (`role=status`, `aria-live=polite`). Opened from menu, the form is hidden and the note is shown instead.
- On open from gameover: if this run has not submitted, the input is prefilled with the last successfully submitted ID (localStorage `jumpjump.playerId.v1`) and focused; if already submitted, the form is locked (`已上榜`, input & button disabled) with the saved rank/status.
- ID validation (`cleanBoardId`): NFKC normalize; strip control chars; trim; collapse internal whitespace; 1–16 code points; allowed `/^[\p{L}\p{N}\p{M}_\- .·]+$/u` and at least one letter/number → otherwise specific inline error; input gets `aria-invalid=true` and is refocused; no request is made. Stored server IDs are normalized on read and rendered only via `textContent` (hostile IDs like `<i>坏</i>` appear literally; labels use `title`, no `innerHTML`).
- Submit (`onBoardSubmit`): disables input/button, sets `正在上榜…`; captures `runScore = state.score`; calls `submitScoreToBoard`; on success sets `board.submitted = {id, score (best for this ID), runScore, rank}`, stores last ID, updates list/highlight and gameover trophy label; on failure sets inline error, re-enables controls and keeps the ID; `Enter` in the input submits the form natively (global game shortcuts are suppressed while the board is open); typing `r`, `p`, `m`, `f`, space in the input does not retrigger retry/pause/mute/fullscreen/charge.
- `resetRun` clears `board.submitted` + status so every new run can choose to join again; a new gameover resets the trophy label to `上榜`.
- `board` state is exposed in `window.render_game_to_text()` (`open, source, loading, error, submitting, submitted, entries, total, formVisible, inputValue, inputDisabled, status, statusTone, stateText, joinLabel, joinAria`) plus `overlays.board`, for deterministic tests; DOM is asserted too.

### 5.4 Backend, merge & concurrency

- **Store:** MantleDB (anonymous hosted JSON KV): `https://mantledb.sh/v2/jump-jump-fiersity/leaderboard` — unclaimed public namespace, HTTPS, `Access-Control-Allow-Origin: *`, no account/API key. `leaderboard` is one JSON entry: `{ v: 1, entries: [{ id, score, ts }], updatedAt }`. Limits: 64 KB/entry (board stays ~≤20 KB for 300 entries), 100 entries/namespace other paths unused, 10k requests/24h, kept indefinitely for unclaimed namespaces.
- **Why this shape:** the free anonymous store has no atomic list-append/sorted-set operation, so the board is a single JSON document owned by this namespace. A per-ID entry scheme was rejected (100-entry cap, 100+ GETs per view); a separate backend account/server was unavailable in this environment; MantleDB was chosen because it is HTTPS/CORS, no-account, and kept indefinitely. It is a **public casual board**: anyone with the endpoint can read/overwrite it; scores are client-submitted and unauthenticated. No anti-cheat is claimed.
- **Write protocol** (`submitScoreToBoard`): for up to 4 attempts:
  1. GET board (cache-busted, `cache:'no-store'`, 6.5s abort).
  2. If same ID exists, target score = `max(existing, new)` and keep the existing `ts`; else `{id, score, ts: now}`.
  3. Sort by score desc, ts asc, id; keep top 300; if our ID would be trimmed, place it at slot 300 then re-sort.
  4. POST the merged document (7s abort).
  5. Read back the board. Success only if our ID is present with score ≥ target; return `{entries, entry, rank}`.
  6. If our write was lost (concurrent writer), sleep 130–400ms jittered and retry from step 1 (so our write merges with whatever won). Network failures break after 2 attempts (one quick retry) rather than 4 long waits.
- The QA race test sets the mock server to silently ignore the first POST: the client's read-back misses its ID, re-reads+merges, POSTs again, and both old and new entries survive (`新玩家` rank 4; `小跳_01` kept). Same-ID lower-score test confirms best 6 is retained and the status explains it.
- **Network isolation:** no fetch on load, menu, gameplay, pause, gameover or retry. Only `openBoard` (GET list) and submit (GET/POST/GET) touch the network. Existing gameplay QA scenarios still show 0 external requests; only the MantleDB origin is allow-listed in the tracker. Data sent: entered ID, run score, timestamps. No scripts/fonts/pixels from third parties.

### 5.5 Failure handling & limits

- List GET error → error text + `重试`; retry re-fetches; empty state resumes normally. Submit network error → inline error, controls re-enabled; user can retry; the current ID/score stay in the form. 503 responses in QA are mocked and browser "Failed to load resource: 503" console logs are filtered precisely for that scenario (2 expected logs); no page errors.
- No delete/rename/withdraw; the UI never allows lowering an ID's best score. Empty leaderboard initially; the real board was tested end-to-end (write → read-back → reload → persisted → cleanup) outside the mock.
- Not covered: moderation, profanity filtering, account identity, server-side score validation, multi-region availability, MantleDB terms/limits changes.

## 6. Sound (unchanged from the original build)

Pure WebAudio synthesis, no samples or network: lazy `AudioContext` created on the first gesture; master gain ≈ 0.62 with a transparent soft limiter; every envelope click-free.

- Charge: two slightly detuned oscillators through a lowpass, pitch rising 196 → 489 Hz with power; fast fade on release.
- Jump: pink-noise band-pass "paper breeze" + warm sine pop; land: low sine thud + soft tock + filtered noise tap.
- Perfect: C-pentatonic bell arpeggio, 3 → 5 notes as combo grows.
- Music box: original 8-note motif (E5 G5 A5 C6 A5 G5 E5 C5) with quiet bass; 流光: warm G5–C6–E6 chime + rising pentatonic tinsel + airy shimmer.
- Fail: two soft drooping mallets + exhale; record: three-note G5–C6–E6 flourish; UI: quiet ticks.

Sound is verified numerically (offline renders, peak/RMS, no clipping, mute zeroes output, safe no-ops) — not yet by a human listening pass.

---

## 7. Verification

- **Deterministic autopilot** (`tests/autopilot.mjs`, Playwright + local Chromium): **17 scenarios** — main flow, 28-jump perfect chain (bands, small blocks, difficulty cap, height variation), pause/auto-pause, game-over rules/persistence, keyboard & pointer state machine, HUD/mute/fullscreen/audio, touch DPR2, resize, **five landing zones + edge tolerance (just inside rim counts / just outside falls)**, **fall-interaction (four topple quadrants, lean/top/flat short rests, floor contact, block-clearance metrics, camera framing)**, **touch-assist (long-press selection guards, 700ms CDP touch charge, assist default off/toggle/persist/arc/parity/music-block/miss reticle)**, **camera-distance (far/near screen gaps, hold-per-px ratio, camera distance, framing; v6 baseline comparison)**, **assist-layouts (4 viewports, four-icon HUD, arc/reticle inside viewport, copy exact)**, **leaderboard (mock API: menu/gameover trophy entry, read-only menu grid, loading/empty/error, ID validation, submit, rank, own highlight, keep-best, lost-update retry, keyboard isolation)**, **leaderboard-network (503 list error+retry, failed submit+retry)**, **leaderboard-layouts (4 viewports: board menu + submit form fit, 44px targets, overlap, contrast)**, and four responsive layouts. It checks state, DOM, geometry, contrast, WebGL canvas output, and captures full-page screenshots.
- **Test hooks**:
  - `window.render_game_to_text()` — JSON string with mode, score/best/combo/stats, 3D-projected screen coordinates for pawn/current/target, target band/distance/distanceFromPlayer/small/difficulty/topY, current topY, pawn `footY/worldX/worldY/headWorldX/headWorldY/headY/fallKind/fallRest/fallTilt/fallTipX/fallTipY`, hold windows (`min`, `ideal`, `perfectMin`, `perfectMax`, `max`), charge, overlays (start/pause/over/**board**), **board** (`open/source/loading/error/submitting/submitted/entries/total/formVisible/inputValue/inputDisabled/status/statusTone/stateText/joinLabel/joinAria`), **assist** (`enabled/visible/shortHop/power/holdMs/onTarget/distance/arc/endWorld/end/pointCount/points`), rules. `fallTipX/Y` is the ground tip direction (`+aim` over / `−aim` short), `fallRest` ∈ `flat|lean|top`, and head world coords let tests verify direction and body clearance independently.
  - `window.advanceTime(ms)` — deterministic 60 Hz stepping; rAF only paints in manual mode. Charge durations, jump arcs, camera ease and effects advance on the game clock, so a hold is frame-exact.
- **Input guards**: 300 ms real-time pointer guard after start/retry (a double-click cannot leak a charge); 300 ms game-time grace before retry/Space/R after game-over.
- Run `npm test` from the repository root with the server on `http://127.0.0.1:4173`; screenshots and state dumps are written to `output/qa/`. See README for the latest verified counts.
- **Current verified totals:** see README (autopilot **2810/2810**, 17 scenarios; 104 screenshots, 60 state JSONs, 158 contrast samples / 0 AA; plus 4/4 skill-client bursts in the local QA run). The public repo's `npm test` runs the deterministic autopilot only.
- **Not covered**: Safari/iOS/Firefox, real mobile GPUs, human audio review, low-end performance benchmarks.

---

## 8. References & credits

- Original game concept and feel: WeChat 小游戏「跳一跳」 (2017). No original assets, code or audio are used.
- Art direction references collected during design (not redistributed): original 跳一跳 screenshots; clay/ceramic still-life renders; porcelain/chess-piece product photography; minimal editorial UI. Key observations: warm seamless paper studio, long soft daylight shadows, muted mineral pigments, rounded bevels, a glazed white porcelain pawn with a single brass accent, and a poster-like title/CTA layout. Original-game mechanism sources are listed in [`reference-brief.md`](reference-brief.md).
- Third-party runtime code: [Three.js](https://threejs.org/) r187 (MIT), bundled locally; license notice preserved in `vendor/THREE-LICENSE.txt`.
- All models, materials, UI, copy, game code, sound synthesis and music motifs in this repository are original work.
