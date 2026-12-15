# 跳一跳 — Reference Brief

_For the refined, minimal web remake. Tencent never published an official rule sheet; this brief triangulates from 2017–18 guides, Baidu Baike, developer interviews and three modern web remakes. Contradictions are flagged. Sources at the end._

## 1. Verified core rules & scoring

**Loop.** Hold anywhere → pawn squashes, charge tone rises → release → jump; longer hold = farther jump. Land on the next block → continue; miss → fall → run over. Distances are random and blocks alternate left/right. The original home had just four elements — name, slogan, 开始游戏, leaderboard — on a plain background ([Tencent Cloud](https://cloud.tencent.com/developer/article/1016148)).

| Event | Score |
|---|---|
| Land on next block, not centred | **+1**, combo resets |
| Perfect centre, 1st in a row | **+2** (replaces +1) |
| Consecutive perfect | **+4, +6, +8 …** (+2 per step) |
| 16th+ consecutive perfect | **+32 each — cap** |
| Special block (original) | additive: 井盖 **+5**, 魔方 **+10**, 徐记士多/便利店 **+15**, 音乐盒/唱片 **+30** |

- +2/+4/…/+32 is cross-corroborated by [Baidu Baike](https://bkso.baidu.com/item/%E8%B7%B3%E4%B8%80%E8%B7%B3/22302702), [Baidu Jingyan](https://jingyan.baidu.com/article/fdffd1f8881e98f3e98ca100.html) and [小游戏情报站](https://wanxiaoyouxi.cn/game/tiao-yi-tiao/). A later 游侠 page claims a +20 cap — treat as variant/error.
- **Specials are dwell-triggered in the original**: stay ~2–3 s while the block animates and plays sound (flush, cube solving, shop opening, music); jumping off early skips the bonus ([Tencent Cloud](https://cloud.tencent.com/developer/article/1185804), [新榜](https://www.newrank.cn/article/detail/5765)). The music box played _We Wish You A Merry Christmas_ ([爱范儿](https://www.ifanr.com/963666)) — **do not reuse that melody**; compose an original motif.
- **Fail**: landing off the target face — short, long, or too close to the edge — makes the pawn fall. “跳到边缘有可能会掉下去” ([Baidu Jingyan](https://jingyan.baidu.com/article/5225f26bb5b90de6fa0908b8.html)). A 0-score run is possible and not a bug.
- **Difficulty ramps**: narrower landing spots and longer gaps over time ([GDUFS](https://psyheart.gdufs.edu.cn/info/1032/2935.htm)); modern clones shrink width and grow gap over ~30 jumps, then hold ([Hi8](https://hi8.com/g/jump)). Our contract defines no ramp — see §5.
- **Short tap / same block** is undocumented. Contemporary remakes treat landing back on the current block as safe (no score, continue) and a too-short tap as an in-place hop; combo behavior varies ([Hi8](https://hi8.com/g/jump), [Cyracle](https://www.cyracle.com/zh/games/jump-jump/)). Define it so a twitchy first tap never kills a run.
- **Timing**: no official numbers. Clones use ~0.9 s (Hi8) and ~1.15 s (Cyracle) to full, then clamp; our 0→1050 ms linear map sits inside that range. Jump arcs are fixed-duration presentation; the landing is decided at release.
- **Clone choices to avoid**: Cyracle’s 3/4/5 scoring and edge-wobble survival, Hi8’s permanent green zone and 30-level/skin/revive/leaderboard layers. They dilute the 2/4/6…32 rhythm and the minimalist promise.

## 2. Visual / UI observations

- **Original look**: cool “高级灰” Morandi backdrop that shifts by stage; simple pure-colour/gradient blocks — two cube families plus cylinders — with light top faces and soft ambient shadows; a near-black pawn with round head and tapered “i”/chess-pawn body; a small white centre dot; illustrated specials ([搜狐](https://www.sohu.com/a/215044625_100082565), [好现场](https://www.haoxianchang.com/news/10306.html), [Tencent Cloud](https://cloud.tencent.com/developer/article/1016148), [腾讯云外挂分析](https://cloud.tencent.com/developer/article/1024310)). Our warm ivory/Serif direction is a deliberate upgrade; keep the restraint.
- **Feel**: press = squash + rising tone; release = arc/flip; land = squash/thud; camera follows; perfect = score jump + chime; special = block animation + sound; fail = tumble into the void. Almost no particles or confetti — restraint is the brand ([GDUFS](https://psyheart.gdufs.edu.cn/info/1032/2935.htm)).
- **Audio**: the charge tone is the key rhythm cue, plus landing thud, perfect chime and special motifs; skip looping BGM. Keep the charge tone ≤ ~0.04–0.06 gain and stop it cleanly.
- **Type & HUD**: the original UI is near-empty. Our centre score + brand + three icon buttons is more chrome — keep buttons hairline and quiet, reserve top (~72–88 px) and bottom (~110 px) camera safe zones so blocks never sit under HUD/hint/charge. Score is the only loud number; tabular numerals.
- **Contrast on our palette** (computed against paper `#F7F3EA`, WCAG): ink `#20232B` ≈ 14.2:1; muted `#817C74` ≈ 3.7:1; seal `#D65A4A` ≈ 3.5:1; coral `#E87562` ≈ 2.7:1; UI gold `#B78A3E` ≈ 2.8:1. Small gold/coral/muted text fails 4.5:1. Use ink for text; deepen gold to ~`#8C672A` (4.6:1) and muted to ~`#6B6660` (5.1:1); if a button is coral-filled, label it in ink (≈5.3:1) or use ink fill + paper text (≈14:1).
- **Cream blocks** `#F0E2C6` are close to ivory; give every block a visible side face, soft warm shadow and hairline top edge so it never vanishes.

## 3. Ten concrete do / don’t recommendations

1. **Hold → distance.** DO map hold time linearly to **centre-to-centre** world distance under a fixed affine isometric projection. DON’T map to the edge gap (players judge centre to centre — Hi8 calls this the classic mistake) or use perspective that changes scale across the screen.
2. **Reachable window.** DO make targets need roughly 0.18–0.92 power: first jump ~0.22–0.28, farthest ≤0.95, full charge clamps at 1.0 with a clear full cue. DON’T require <0.15 (release-latency noise dominates) or >1.0.
3. **Charge readout at the pawn.** DO make squash + slight block dip + widening shadow + rising tone the primary gauge, meter secondary, so eyes stay on the target. DON’T move camera/target during charge; DON’T add a landing preview ring or permanent green zone — the original has only a centre dot, and previews remove the “estimate the distance” pleasure.
4. **Centre marker & perfect.** DO draw a subtle ivory centre dot/ring on the target top face (the original has a white centre dot) and a gold ripple clipped to the block on perfect. DON’T turn it into a bullseye or add guide lines.
5. **Short tap & same block.** DO treat hold < ~90–100 ms as a tiny hop in place, and landing back on the current block as safe (no score, continue, combo unchanged). DON’T let a sub-100 ms tap fall or score; the first jump must always be easy.
6. **Scoring clarity.** DO make perfect replace +1 (2, 4, 6 … 32 cap), special bonus additive, non-perfect reset combo; show “+N” at landing and the pill as “完美” at ×1, “完美 ×N” from ×2. DON’T double-count +1 and +2, show “×1”, or leave the pill after a non-perfect.
7. **Camera & framing.** DO settle current in the lower-left third and next near `(0.62w, 0.38h)`, ease-settle 250–350 ms after landing, and adapt scale so blocks stay ~56–110 CSS px on phones and don’t balloon at 1440 px. DON’T crop the next block or park it under HUD/hint.
8. **Jump & landing timing.** DO squash 60–90 ms pre-launch, airtime 420–480 ms, landing squash + micro block-wobble + 3–5 dust specks, perfect ripple, fall 450–600 ms, then the card with a 250–350 ms input debounce. DON’T make the arc floaty (>0.6 s), flash full-screen, or add confetti.
9. **Craft & restraint.** DO use one light direction (top-left), two-layer warm shadows (contact + ambient, tinted not black), a lacquered pawn with rim light, paper grain cached once as a static offscreen tile, 12–20 slow dust motes, and reduced-motion disabling drift/flip. DON’T use neon, glassmorphism, black drop shadows, emoji, mascots, per-block `shadowBlur` every frame, or DPR above 2 on large screens.
10. **HUD & type.** DO let score dominate, use tabular numerals, letterspaced micro-labels, and one accent per moment (gold = perfect, coral = record, seal = brand). DON’T put gold/coral small text on ivory, stack toast + pill + banner in one corner, or write the start screen like documentation.

## 4. Pitfalls — hold-to-distance & mobile/keyboard

- **Time perception is noisy**; long holds are less accurate than short ones ([GDUFS](https://psyheart.gdufs.edu.cn/info/1032/2935.htm)). Keep gaps in the 0.18–0.92 window and teach the first jump instead of front-loading a tight target.
- **Release latency** is ~50–120 ms. A perfect diameter of ~32% of block width (radius = 0.16 × width, Hi8’s rule) is a fair start; landing radius = 0.5 × width. Beyond the target face → fall. Edge “wobble and survive” is a clone invention; prefer a clean fall.
- **Input hygiene**: pointer capture on the stage; ignore non-primary pointers/buttons; cancel the charge **without jumping** on `pointercancel`, `blur`, `visibilitychange`, `pagehide`; use `touch-action:none`, `overscroll-behavior:none`, `-webkit-touch-callout:none`, `-webkit-tap-highlight-color:transparent`; prevent context menu and selection.
- **Keyboard**: ignore `e.repeat`; `preventDefault()` Space to stop scroll; after starting with Space/Enter, don’t treat that same held key as a charge; blur the focused button on start/retry so Space can’t re-click it; ignore gameplay input while start/pause/over are open; retry only after key-up + the card delay.
- **Touch UI**: HUD buttons must never start a charge (stop propagation / check target); visual circle 38–42 px but hit area ≥44 px; apply `env(safe-area-inset-*)` to HUD, hint and charge too; keep the bottom hint/charge above the home indicator.
- **iOS/Safari**: no Fullscreen API on iPhone — degrade gracefully; unlock `AudioContext` on the first gesture before the charge tone; don’t rely on `navigator.vibrate`; use `100dvh`; debounce and reframe on address-bar resize and orientation change.
- **Landscape / small**: at 844×390 HUD + hint can eat the stage; keep safe zones and let start/pause/over cards scroll internally. At 320 px the centre score must not collide with brand/buttons.
- **Pause, tabs & determinism**: auto-pause on hidden, cancel charge and stop the tone; clamp `dt` on resume and on the first `advanceTime` step; don’t double-advance between rAF and manual stepping. Measure hold durations on the game clock. QA should cover 80 ms tap, first-jump ideal, perfect chain, overcharge, edge land, same-block land, over-card debounce, pause/resume.

## 5. Rules we should adopt — contract deltas

Everything else in `docs/build-contract.md` §6 is sound. Requested changes (flagged to lead; contract not edited):

| # | Contract now | Adopt | Why |
|---|---|---|---|
| 1 | `perfect + 2×combo` uncapped | `2 × min(combo, 16)` → **32 cap** | Verified original; keeps 32 meaningful |
| 2 | Perfect vs base ambiguous | Perfect **replaces** +1; special **additive**; non-perfect resets; perfect on a special gives both | Matches original “额外 +5/10/15/30” |
| 3 | Missing | Tap < ~90–100 ms = hop in place, no score; landing on current block = safe, continue, combo unchanged; only missing the target = fall | First-tap safety; matches best-loved clone behavior |
| 4 | Missing | World units: perfect if offset from target centre ≤ `0.16 × blockWidth`; land if ≤ `0.5 × blockWidth`; distance = centre-to-centre | No magical pixel constants; survives resize |
| 5 | Missing | Ramp block width ~1.0→0.68 and gap window ~0.24→0.90 power over the first ~25–30 jumps, then hold; never generate <0.18 or >0.95 power | Original ramps; learnable start, tense late run |
| 6 | Specials: music +10, sun +5, on landing | Keep **immediate additive** bonus for v1 (deterministic, no waiting); optional auto-award after 400–500 ms if still on block. Sun ≈ remake’s 井盖 (+5); music +10 is a deliberate rebalance of +30 | Avoids 2–3 s dwell breaking web rhythm; simple QA |
| 7 | Pill `完美 ×2` | “完美” at combo 1, “完美 ×N” at ≥2; hide at 0 and immediately on non-perfect; toggle `aria-hidden` with `.is-visible` | No redundant ×1 or stale combo |
| 8 | `holdMs:{min,ideal,perfectMin,perfectMax,max}` | Derive all from the centre-to-centre mapping; clamp at 1050 ms; expose actual power/hold in `render_game_to_text` | Makes QA assertions and the usable window explicit |
| 9 | Not specified | Cancel charge on blur/`pointercancel`/hidden; auto-pause on hidden; over-card debounce 250–350 ms; clamp `dt` after pause/first manual step | Prevents lost-focus overcharge and accidental retry |
| 10 | Not specified | Camera safe zones; HUD/hint/charge respect safe-area; cream blocks get a darker side face; small gold/coral text becomes ink or deeper tones | Prevents clipping, notch overlap, unreadable micro-labels |

**Do not change:** warm ivory palette, Songti/Avenir editorial type, red seal, lacquered ink pawn, pastel block families, isometric stage, 1050 ms hold mapping, +2→+32 progression (except the cap), the control set, and the absence of BGM/leaderboards/skins. Those are what make this “精致又极简” rather than another clone.

## Sources

- [Baidu Baike — 跳一跳](https://bkso.baidu.com/item/%E8%B7%B3%E4%B8%80%E8%B7%B3/22302702); [Baidu Jingyan 2018](https://jingyan.baidu.com/article/5225f26bb5b90de6fa0908b8.html); [Baidu Jingyan 2019](https://jingyan.baidu.com/article/fdffd1f8881e98f3e98ca100.html) — scoring, specials, edge falls.
- [新榜 (2017-12-29)](https://www.newrank.cn/article/detail/5765); [Tencent Cloud — 高分秘籍](https://cloud.tencent.com/developer/article/1185804) — 5/10/15/30, ~3 s dwell.
- [Tencent Cloud — 为什么上瘾](https://cloud.tencent.com/developer/article/1016148) — four-element home, stage-shifting background.
- [爱范儿 — 彩蛋专访](https://www.ifanr.com/963666) — music box song, 徐记士多, pink decoy block.
- [搜狐 — 游戏设计秘密](https://www.sohu.com/a/214846666_296858); [搜狐 — 为什么火](https://www.sohu.com/a/215044625_100082565); [好现场](https://www.haoxianchang.com/news/10306.html) — Morandi grey, cubes + cylinders, pawn silhouette.
- [GDUFS — 跳一跳中的心理学](https://psyheart.gdufs.edu.cn/info/1032/2935.htm) — time perception, reaction latency, difficulty ramp.
- Modern remakes: [Hi8](https://hi8.com/g/jump); [Cyracle](https://www.cyracle.com/zh/games/jump-jump/); [易白工具](https://ebtool.com/zh-CN/jump-game/).
- [九游 (2017-12-30)](https://www.9game.cn/news/2075964.html); [腾讯云 — 外挂分析](https://cloud.tencent.com/developer/article/1024310) — white centre dot.
