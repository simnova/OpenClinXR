# MiniMax H3 skin station: round results

Evidence for [minimax-h3-skin-station.md](./minimax-h3-skin-station.md). The
design keeps the decisions; this file keeps the runs that forced them. All
runs are on `parent_tara_johnson_v1` (`peds_asthma_parent_anxiety_v1`), under
`<store>/minimax-skin-cases/peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/`
except scratch-run1.

## Run map

| run | round | spend | what it is |
|---|---|---|---|
| scratch-run1 | smoke (P2) | $0 | control only; gate columns measured |
| run1 | probe (P3) | $0.04 | Q1/Q2 probe calls |
| run2 | round 1, routes A and B | $1.85 | 40 unit candidates + 2 portraits |
| run3 | round 1, recomposed | $0 | run2's recorded inputs with the surface-slope normal |
| run4 | route D | $0.665 | analogy round, 3 units |
| run5 | route D, unclothed turnaround | $0 | refused by MiniMax moderation; option removed 2026-11-20 |
| run6 | Round 3 | $1.62 | E0..E5, E6a (refused), S, E4 repeat at n=8; Alt 8 and Alt 4 at $0 |

## Gate columns (scratch-run1, 2026-11-20)

Known-good / known-bad per unit:

| unit | registration | leak | invention |
|---|---|---|---|
| face | 4.20 / 6.27 | 0.329 / 0.691 | 1.45 / 30.98 |
| hand L | 9.48 / 6.37 (not applied) | 0.278 / 0.929 | 33.09 / 62.27 |
| forearm L | 64 (ECC bound) / 6.86 (not applied) | 0.329 / 0.991 | 5.72 / 102.99 |
| hand R | 7.13 / 6.37 (not applied) | 0.396 / 0.913 | 21.91 / 55.04 |
| forearm R | 15.36 / 7.29 (not applied) | 0.115 / 0.993 | 6.05 / 103.02 |

Registration separates on the face only: on hands and forearms a
different person's texture moves the flow as much as an 8-texel warp,
and the featureless forearm defeats ECC. Band and ECC-sigma sweeps
(4..64, 8..64, 16..96 texels; sigma 32, 64) did not change this.

## Round 1 (run2, run3)

Round 1 result (2026-11-20, run2, 40 unit candidates + 2 portraits,
$1.85): the gates picked 1 of 5 units per route (forearm L, island 1);
every other unit kept CC0 pixels. Pixel grade, native crops: face
candidates are photographs of a front-lit face (3D-shaded nose, open
eyes, ears), 4 of 8 with the guide outlines painted in; rejecting all 8
agrees with the grade. Hand candidates keep finger and nail layout and add
dorsal veins and knuckle creases, shaded as a 3D hand; invention reads
74..274 against bounds 38..48 because the CC0 base has no such
structure. ECC hit its sanity bound on 37 of 40 candidates. The forearm
renders as heavy crinkled relief with a hard step at the island edge in
every column including the control: the derived normal (step 6) is too
strong. Round 2 inputs: the normal scale; a flat-albedo instruction that
H3 honours (it ignored "evenly lit" for the face); whether invention on
hands should count anatomical structure the base lacks.
Normal fix (2026-11-20, offline, $0): run3 = run2's recorded inputs
(plan, base, regions, gates, candidates, calls, portrait) with composites
rebuilt by the surface-slope derivation (step 6) and the control rendered
at 128 spp / 1600 px. Route albedos are byte-identical to run2. Luminance
high-pass std (sigma 4 px) in a 220 x 400 px forearm box of
`control-forearm_L.png`: run2 8.22, run3 2.15; hand-back box 3.27 and
3.03. Native-crop grade: forearm crinkle and island-edge step gone; face
keeps the nasolabial line and fine creases without the cheek crumple. A
3/6/10 deg sweep at 64 spp / 800 px removed the crinkle at all three.

Earlier normal derivation (v4): per-texel slope at p99 = tan 15 deg; the forearm island (2.4x the face's texel length) rendered as crinkled relief with a step at the island edge in every column, the control included.

## Replay (run3)

Measured on run3: 3 columns, 12 files byte-identical, call records 11 before and 11 after, 16 s. Counterweights: run2 (old normal code) fails on exactly `control/normal.png`, `route-A/normal.png`, `route-B/normal.png`; a one-byte change to a picked candidate refuses with route, unit and sha.

## Route D (run4, run5)

Design as run (moved from the design doc, 2026-11-20):


Operator steering, verbatim intent: "See this set of skin files, they
generate this human (showing full human in T-pose, front/back) then say - I
want you to use that as a guideline to generate this other human (show
front/back of target human in T-Pose) - you can prime the effort using image
generation to create target human in T-pose". The handoff labelled it C2;
it is Route D here because Route C names the whole-atlas alternative.

Round 1 sent no texture-to-render example: A sent crop + guide, B added a
head-and-shoulders portrait. Route D gives H3 a solved pair (texture and the
body it produces) and the target body, and asks for the target texture.

Inputs, per unit edit call (4 references):

1.  Exemplar crop: the unit's crop of the tone-shifted CC0 base atlas
    (`regions/<unit>-crop.png`, the same pixels the control renders), 1024 px
    on the long side.
2.  Guide: `regions/<unit>-guide.png`, 1024 px.
3.  Exemplar turnaround: one 2:1 image, T-pose front left and back right, of
    the case body wearing the control skin, rendered by `render_skin.py`.
4.  Target turnaround: one 2:1 image of the case actor in the same T-pose,
    framing and clothing, made by H3 text-to-image (step D1).

Prompt shape: "Image 3 is a person rendered from texture image 1 (a UV
layout; image 2 outlines its islands). Image 4 is a different person in the
same pose. Produce the texture for image 4's person in image 1's layout:
same islands, same orientation, flat unlit albedo, no shading." Exclusions
as route A.

Steps:

*   D0, exemplar render (Blender, offline). `render_skin.py --turnaround`:
    pose `upperarm01.L/R` to horizontal (MPFB's default rig rests the arms
    lowered), palms down, orthographic camera front and back at chest
    height, flat world light 1.0 and no sun, shirt and pants on, both views
    composited side by side at 2048 x 1024. One image per actor; no spend.
*   D1, target turnaround (live). One text-to-image call, n=2, aspect 2:1,
    from the phenotype (age, sex, tone token text, hair, clothing colour),
    the same pose, framing, clothing and flat light. Pick: the existing
    portrait rule (face-region dL < 8) applied to the front half; the
    orchestrator grades the pick before D2 spends. No pick stops the route.
*   D2, unit edits (live). One call per unit, n=4, 1K, 4 references above.
*   Gates and composite unchanged (registration, leak, invention on the
    detail band; CC0 fallback per unit). Added measure, reported not gated
    in the first round: face-region mean Lab of the composited albedo
    against the target turnaround's face, as a G2a input.

Moderation and policy: turnarounds show minimal underwear (Non-Goals
exception); the plan's adult-only refusal applies; a refused call is recorded
and not reworded (CUJ 3).

Cost and the first-round sizing: below.

Implemented 2026-11-20: `render_skin.py --turnaround [--wear underwear]`,
`prompts.turnaround_prompt` / `analogy_prompt` (both state the medical
simulation purpose), `generate.py --route D --step turnaround|edits` and
`--pick-turnaround <sha>`, plan fields `units` and `turnaroundWear`,
`run-case.ts --route D --units --wear underwear --until` (route D stops
after `generate_D_turnaround` for the grade; `--wear none` is refused).
Tests: `test_route_d_waits_for_a_graded_turnaround.py`,
`route-d-plans-the-analogy-round.test.ts`.

Operator changes during the round: the exemplar wears minimal clothing
(procedural grey briefs and, for a female phenotype, a chest band, mixed
into the skin shader by object-space height; no garment download), and the
prompts state the medical-simulation purpose (the `PURPOSE` line, kept by
operator decision 2026-11-20).

Result (run4, 0 of 12 pass) and the refused unclothed variant (run5): below.
Route D is closed for skin edits; its code stays for replay of
run4.


Cost (pricing as measured in Open Questions; reference tokens scaled by
pixel area from the measured 8000 per 2048² reference, about 1900 per MP,
rounded up to 2500 per 1024-px reference and 2500 per 2048 x 1024
turnaround):

| item | images | tokens per output image | USD |
|---|---|---|---|
| D1 turnaround output | 2 | 4096 out | 0.03 |
| D2 output, 5 units x n=4 | 20 | 4096 out | 0.31 |
| D2 input, 4 refs per output image | 20 | 10000 in | 0.37 |
| total, 5 units | | | 0.71 |

Keeping crop and guide at 2048 px (as A and B) raises D2 input to 21000
tokens per output image, $0.77, total $1.11. First round proposed: 3 units
(face, `forearm_hand_L-0` hand, `forearm_hand_L-1` forearm, the unit both
routes passed), 1024-px references: D1 $0.03 + D2 12 images ($0.19 output,
$0.22 input) = $0.44, `--max-usd 1.00`. Open before spend: whether H3 holds
the UV island layout when the reference it must match is a body render
(round 1 face candidates reverted to photographs with crop + guide alone).

Round D1 result (run4, Tara, 3 units, $0.665 billed):

*   D1 clothed (shirt and trousers), superseded before D2: 2 usable
    turnarounds, $0.048.
*   D1 underwear: 2 usable turnarounds, $0.043. Pick 1f12bd8c (segmented
    skin mean Lab 59.8/16.1/21.7, dE 10.0 to `warm_light`; the other 15.9).
*   D2: 12 candidates, 0 pass. Every candidate hit the registration sanity
    bound (64). Invention 89.6..166.7 on the face (bound 16.2),
    120.4..343.5 on the hand (47.7), 73.5..314.8 on the forearm (54.3).
    Round 1's A and B passed 1 forearm candidate each (invention 26.8, 4.1).
*   Grade (sheets at 400 px height, comparative only): every candidate
    paints black outside the island outline, which A and B never did. Face
    candidates are 3D-shaded photographic faces cut to the guide shape, 3 of
    4 with the guide lines drawn in. Hand candidates are photographic hands
    with a face, neck or lips invented in neighbouring islands. Two forearm
    candidates (a8fd8b, ae522b) read as flat skin in the island shape and
    fail invention at 70..109.
*   Diagnostic: refilling the outside-island pixels from the crop changes
    invention by under 9 (best forearm 73.5 -> 70.0), so the content fails,
    not the black fill.
*   Cost: edit calls billed 70913..80304 prompt tokens for 4 images, about
    5000 per reference; the estimator now uses 5000 (3-unit round $0.66).

Unclothed variant (operator request, "for medical use"): run5, D1 with
`turnaroundWear: none`. MiniMax refused: HTTP 400 "MiniMax blocked this
request through content moderation", $0. Not reworded or retried (CUJ 3).
The unclothed exemplar render exists only locally in run5 and was never
sent.

## Round 3 result (run6, 2026-11-20)

Spend $1.4094 of the $2.40 cap. E0..E5 and S returned HTTP 200 (52
images). E6a was refused by MiniMax moderation (HTTP 400), recorded, not
reworded or retried, so E6b does not run. No call returned
`revisedPrompts`, so clause survival per arm is unknown and no arm is
counted toward the stop rule on that ground.

Gates (`run6/gates.json`, `alt8/alt8.json`, `alt4/alt4.json`) and grade
(rubric (a)-(d), 1:1 native windows plus a 50 % overlay on the base):

| source | unit | gates pass | grade pass | grade rejects |
|---|---|---|---|---|
| E0 face, not rotated | face | 0/8 | 0/8 | (b) 3D head shading, jaw contour; (c) |
| E1 face, rotated | face | 0/8 | 0/8 | (a) open eyes about 2x the base eye, past the zones |
| E2 face, defaced | face | 0/8 | 0/8 | (a) invented closed eyelids past the zones; 2 left a blurred blank |
| E3 face, guide | face | 0/8 | 0/8 | (a) guide strokes and black fill in all 8 |
| E4 | forearm_hand_L-1 | 4/4 | 1/4 (`bd20df1a`) | (b) shaded cobblestone relief: `5b473804`, `8404c559`, `b1dfb820` |
| E5 | forearm_hand_L-0 | 0/4 | 0/4 | (c) redrawn photographic hands, palm and back swapped |
| Alt 8, cheek swatches | face | 1/4 | 0/4 | (c) brows, nostrils, ear and eye-corner detail erased (synthesis has no zone keep-out) |
| Alt 8, forearm swatches | forearm_hand_L-1 | 4/4 | 0/4 | (d) the 96-texel patches repeat as a visible dot lattice |
| Alt 8, hand swatches | forearm_hand_L-0 | 3/4 | 0/4 | (a)/(b) tendons and veins tiled as ridges (`0ce70a67`, `d51bab78`); (d) repeated streaks (`1134d46b`), dot lattice (`e066ddbc`) |
| Alt 4 LAYERED bake | face, L-0, R-0 | 3/5 | 0/5 | (d) grey-violet procedural mottle with thin vein lines on every unit |
| Alt 4 LAYERED bake | L-1, R-1 | 0/2 (leak 0.71, 0.75 vs 0.66, 0.55) | - | - |

*   Face registration reads 64 (ECC failed, identity recorded) on 27 of 32
    face candidates; the other 5 read 10.8..21.8 against a bound of 5.24.
    Face invention 15.2..204.8 (bound 16.2); one candidate (E2 `5032d440`)
    is under the bound.
*   Detail gain passed every H3 candidate (2.2..7.8), every Alt 8 run
    (1.8..6.5) and every Alt 4 unit (1.6..2.5). It does not separate.
*   Swatches (S): forearm swatches read flat. Cheek swatches carry a fold
    (`46fe1ebf`), a brown shading gradient (`90061651`) or glossy relief
    (`e9add6fe`). Hand swatches `0ce70a67` and `d51bab78` show shaded
    tendons, veins and knuckles; `e066ddbc` reads as a cheek.
*   E4 `bd20df1a` against round 1's kept forearm `a4751c17` at 1:1: softer,
    lower-contrast pores; `a4751c17` has finer line texture and a light
    patch edge. `a4751c17` was not graded under this rubric.

Stop rule:

*   Face: no G2b pick among E0..E3 (32 candidates). H3 UV-crop face edits
    stop.
*   E4, E5: one G2b pick (`bd20df1a`). H3 UV-crop edits continue for the
    forearm; the pick is kept for `forearm_hand_L-1`, and the next round
    repeats E4 at n=8 before any default changes.
*   Alt 8 as built (seeded Hann patch splat) fails on repetition and
    feature loss; Alt 4 fails on procedural noise.

Per-unit G2b source: `forearm_hand_L-1` takes E4 `bd20df1a`
(`run6/route-E4`, composited; replaced by E4r `1dc0860d`, below); every other unit stays CC0.

Render (`run6/renders`, 128 spp, 1600 px; control, E4, run3 route A):

*   `render_skin.py` bound the first `--skin`'s maps to every later skin
    (Blender reuses an image block named `albedo.png`). run2's A and B and
    run4's D renders are pixel-identical to their control renders (0 pixels
    differ by more than 4 levels in `forearm_L` and `front`), so no route
    render before run6 showed a route skin. Fixed: the three map images are
    dropped before each skin and the render refuses a map bound from
    outside the skin's directory. Round 1's "crinkled relief in every
    column including the control" was the control in every column.
*   After the fix, `forearm_L` differs from control in 19399 pixels (E4)
    and 33765 (route A); `forearm_R`, `three_quarter` and `face` differ in 0.
*   MY GRADE (1:1 windows of `forearm_L`): E4 adds fine, even pore texture
    the control lacks, no shading or edge step, one small red spot above
    the wrist. Route A (`a4751c17`) adds coarser grain with dark speckle,
    darker toward the elbow.

### E4 repeat at n=8 (run6, arm `E4r`, 2026-11-20)

Run on the operator's go after the one-pick stop-rule branch. Same settings
as E4 (crop only, no guide, Round 3 material line, 1024-px reference). One
call, HTTP 200, 8 images, $0.2094; run6 total $1.6188. No
`revisedPrompts` returned.

| sha | registration | leak (0.660) | invention (54.3) | gain (1.0) | gates | grade |
|---|---|---|---|---|---|---|
| `1dc0860d` | 64 | 0.114 | 4.4 | 3.38 | pass | pass |
| `26f09740` | 64 | 0.458 | 43.3 | 5.66 | pass | (b) shaded star-pore relief |
| `429c71ac` | 64 | 0.294 | 56.9 | 6.15 | fail | (b) creases in relief |
| `670e6f3e` | 64 | 0.366 | 91.7 | 4.10 | fail | (a)/(b) shaded elbow and tendon drawn in |
| `ba95b925` | 64 | 0.667 | 1.5 | 3.83 | fail | (b) shaded pits |
| `f0d7c3d4` | 64 | 0.342 | 16.2 | 4.81 | pass | (b) cobblestone relief, lit tops |
| `f602ab28` | 64 | 0.372 | 33.1 | 4.53 | pass | (b) cobblestone relief |
| `fb58baec` | 64 | 0.593 | 8.9 | 4.16 | pass | (b) crease network with lit ridges |

Registration is not applied on this unit (not separated).

*   Arm E4 over both calls: gates 9 of 12, grade 2 of 12 (`bd20df1a`,
    `1dc0860d`). Stop rule: at least 2 G2b picks in one arm, so E4's
    settings become route A's defaults.
*   Shaded relief (b) rejected 9 of the 10 E4 and E4r images that failed
    the grade. The gates passed 7 of those 9.
*   `forearm_hand_L-1` takes `1dc0860d` (`run6/route-E4r`). It has the lowest
    leak and invention of the two grade passes. Render (`run6/renders-r`,
    128 spp, 1600 px): `forearm_L` differs from control in 15368 pixels.
    MY GRADE at 1:1: finer, denser pore texture than E4 `bd20df1a`, no
    shading step, no red spot.

## Target-image tone fit (run6, 2026-11-20, $0)

Operator direction: score skins against a generated target image of the
actor instead of raising realism on the default skin. Target: run4's H3
T-pose turnaround `1f12bd8c` (front half; picked in route D at dE 10.0
from `warm_light`). Tool: `target_fit.py` (region masks by T-pose
geometry: face, upper arm, forearm, hand, torso, thigh; median CIELAB per
region; dE per region against the target).

*   The AgX view transform in `render_skin.py` passes albedo a*/b* changes
    at 0.25..0.28 of their size, so no albedo shift reaches the target
    under AgX. `render_skin.py --view Standard` added; under Standard the
    measured gain is 0.93 (L*), 0.93 (a*), 0.86 (b*).
*   `regions/body-mask.png` covers only the five units; the fit shifts the
    whole atlas.
*   Under Standard, E4r (`route-E4r`) is 15.2 mean dE from the target. The
    fitted skin (one global albedo shift L* -7.0, a* +11.9, b* +8.3;
    `target-fit/fit/`) is 3.3 (2048 px, 128 spp):

| region | E4r dE | fitted dE |
|---|---|---|
| face | 14.9 | 1.7 |
| upper arm | 14.5 | 1.1 |
| forearm | 12.9 | 3.7 |
| hand | 16.0 | 4.8 |
| torso | 15.7 | 2.3 |
| thigh | 17.3 | 6.6 |

*   The thigh residual is mostly L* (target 54.3, fit 60.6): the target's
    studio key light shades the legs; the turnaround rig is uniform white.
*   The fit moves the skin away from the case token: the target was picked
    at dE 10.0 from `warm_light`, so matching the target departs from the
    token by about that much.
*   MY GRADE (`target-fit/compare-front.png`): the fitted skin reads warmer
    and closer to the target's tone than E4r; it reads flat beside the
    target, which has key-light shading, muscle relief and hair.

## Lit T-pose rig and per-region tone (run6, 2026-11-20, $0)

Operator 2026-11-20: the H3 target sets the tone; add lighting to the T-pose evaluation to show
reflectivity. `render_skin.py --turnaround --light white|lit|both`: lit = world 0.15 grey plus
key (az -40, el 30, 2.5), fill (az +60, el 10, 0.5), rim (az 160, el 20, 4.0) suns, azimuths
relative to each camera. Renders: `run6/lit/` (control, E4r, fit; front and back, white and
lit; 2048 px, 128 spp, Standard view). The white pass reproduces `target-fit/full/` to 3/255.
Clipped pixels (>= 254) in the lit front: 0.27 % of foreground.

*   MY GRADE (1:1 crops `lit/crop1x-*.png`): the rim light puts a specular edge on the neck,
    shoulders and knuckles of all three skins; the torso and arms read matte (mhmat roughness
    0.55). E4r and fit show pore and fine-hair texture on the forearm under the key light;
    control is smooth.
*   Per-region L* is lighting-bound: forearm minus thigh L* residual is -9.8 under white and
    -8.5 under lit, and the two rigs move each region's L* by 5.5 to 10.2. Per-region shifts
    therefore fit a*, b* only.
*   `target_fit.py regional`: per-region a*/b* offsets from the fit's white-pass residuals,
    smoothed over mesh edges (60 iterations) and rastered to the atlas (`target-fit/regional/`,
    `regional.json`, field preview `regional-field.png`).

| region | fit dE white | regional dE white | regional dLab white |
|---|---|---|---|
| face | 1.67 | 0.88 | 0.79, -0.38, -0.01 |
| upper arm | 1.08 | 0.29 | -0.29, -0.03, -0.03 |
| forearm | 3.68 | 3.35 | -3.34, 0.23, -0.01 |
| hand | 4.76 | 3.68 | -3.67, 0.09, -0.23 |
| torso | 2.25 | 0.97 | 0.94, 0.22, -0.07 |
| thigh | 6.60 | 6.45 | 6.44, -0.10, 0.25 |
| mean | 3.34 | 2.60 | |

*   Under the lit rig the mean is 8.26 (fit) and 8.09 (regional); L* accounts for most of it.
*   MY GRADE (1:1 `regional-r/crop1x-neck.png`, `crop1x-wrist.png`): no visible step at the
    neck or wrist region borders.

## Close-up detail target (run6, 2026-11-20, $0.0217)

Operator approved one H3 call. `prompts.closeup_prompt`: left forearm and back of the hand,
palm down, flat light, text-to-image, n=1, 1K, 1:1 (`calls/C-forearm.json` under
`run6/closeup/`, image `99b824eb`; no revised prompt). Run6 spend $1.6405 of $2.40.
`render_skin.py --closeup` adds a top-down orthographic view of the posed left hand with
wrist-to-fingertip at 0.59 of the frame, matching the target (`closeup/r/`, 1024 px, 128 spp,
white world, Standard). Patches: forearm and hand dorsum, body mask eroded 15 px; fine =
L* std of (image - Gaussian sigma 2), mid = L* std of (sigma 2 - sigma 8). `closeup/detail.json`.

| patch | target fine / mid | control | E4r | fit dE | regional dE |
|---|---|---|---|---|---|
| forearm | 1.56 / 0.61 | 0.17 / 0.26 | 0.98 / 0.82 | 2.57 | 3.06 |
| hand | 2.43 / 1.83 | 0.21 / 0.37 | 0.21 / 0.37 | 3.99 | 3.70 |

*   The close-up target agrees with the T-pose target on tone: fit is 2.6 to 4.0 dE from it.
*   E4r forearm has 0.63 of the target's fine detail and 1.35 of its mid-band detail. The
    hand is the CC0 base (E4r pick covers the forearm unit only) at 0.09 of the target's
    fine detail.
*   MY GRADE (1:1 `closeup/crop1x-wrist-target-vs-regional.png`): the render has a hard
    straight seam at the wrist where the E4r forearm (coarse even mottling) meets the smooth
    CC0 hand. The target shows fine lines on the forearm and creases, tendons and veins on
    the hand. The render shows no tendons or veins.
*   Regional adds an a* step at the wrist (forearm 15.1, hand 18.2); the close-up target has
    none (17.1, 17.5). The T-pose target's hand a* (18.7) does not carry to the close-up, so
    the regional hand shift is fitted to one image.

## Wrist seam feather (run6, 2026-11-20, $0)

Operator: "Feather seam first". The seam is a UV island boundary: unit `forearm_hand_L-1`
ends at the wrist, and the hand is island `forearm_hand_L-0` (CC0, no pick). `seam_fade.py`
finds the 20 vertices the two islands share and fades the unit's detail band (sigma 12) back to
the base's over 4 cm of rest-pose distance (smoothstep), then re-derives normal and roughness
with `composite.derive_maps`. Input `target-fit/fit`, output `target-fit/fit-seam/`
(`fade.png`); 41,197 texels changed. Renders: `closeup/r-seam/` (white and lit, 1024 px,
128 spp).

Fine detail (L* std of image minus Gaussian sigma 2) along the arm, 20 px columns, white pass:

| column x | 400 | 420 | 440 | 460 | 480 |
|---|---|---|---|---|---|
| fit | 0.97 | 0.89 | 0.65 | 0.18 | 0.18 |
| fit-seam | 0.33 | 0.19 | 0.19 | 0.18 | 0.18 |

*   fit-seam ramps from 0.95 (x 320) to 0.19 (x 420), 100 px or about 4 cm. Median L*, a*, b* change
    by at most 1.2 between adjacent columns from x 240 to 540 in both skins (no tone step).
*   MY GRADE (1:1 `closeup/crop1x-wrist-fit-vs-seam.png` and `_lit.png`): the hard straight
    line at the wrist is gone in white and lit passes; the forearm texture thins into the
    smooth hand. The hand stays smooth (0.18 fine detail against the target's 2.43).

## Hand detail by projection of the close-up (run6, 2026-11-20, $0)

Operator: "Try $0 projection" (after E5, the E4 settings on the hand island, failed 0 of 4 in
Round 3). `render_skin.py --dump-closeup` writes the posed vertex screen positions for the
close-up camera (helper modifiers off, so indices match `mesh.npz`). The photo `99b824eb` is
aligned to the render by ECC (affine, hand silhouettes in x 360..780; IoU 0.92 there; x scale
1.37, y 0.95). `hand_project.py` takes the photo's Lab detail band (sigma 13.1 px = 12 texels at
0.916 texel/px), weights it by both silhouettes in x 440..700 (wrist to knuckles, fingers
excluded) with a 24 px ramp, and a facing ramp (world normal z 0.3..0.6), and warps it per
triangle into island `forearm_hand_L-0` (3,196 triangles, 50,400 texels weighted), replacing the
base detail there. Input `target-fit/fit-seam`, output `target-fit/fit-hand/`. Renders
`closeup/r-hand/`; `closeup/detail.json`.

| hand patch | fine | mid | dE to close-up target |
|---|---|---|---|
| fit-seam | 0.21 | 0.37 | 3.99 |
| fit-hand | 0.88 | 1.32 | 4.01 |
| target | 2.43 | 1.83 | |

*   MY GRADE (1:1 `closeup/crop1x-hand-seam-vs-hand-vs-target.png` and `_lit.png`): tendons,
    veins and fine lines now show on the back of the hand, in the target's places; the lit pass
    shows them in relief. The textured patch has a visible onset at its wrist and knuckle
    edges (soft, no hard line). A short dark crease from the photo sits at the thumb web.
    Fingers and knuckle creases stay smooth. The dark wedges between the fingers in the lit
    pass are in fit-seam too (mesh geometry).
*   The x stretch of 1.37 widens the photo's creases along the hand; fine detail reaches 0.36
    of the target's.

## Render-space edits projected to the texture (run6, 2026-11-20, $0.7625)

Operator 2026-11-20 04:23: four hours unattended, API approved. Method: render the case body
with the current skin under the white world (Standard view, orthographic close-up cameras), send
that render to H3 as <Picture 1> with `prompts.render_edit_prompt` ("retouch ... keep the
framing, outline and every feature"), align each candidate to the render (ECC translation then
affine, then Farneback flow on 6 px blurred grey), and bake the detail the edit added (candidate
band minus render band, Lab, sigma 12 px) into UV per triangle through the camera's vertex dump
(`render_skin.py --dump-dir`: screen xy, normals, ray-cast visibility). Weights: silhouette ramp
24 px, facing ramp (normal . view 0.3..0.6), face views minus brows (box above each eyelid zone)
and scalp (above browCutZ + 30 mm), neck view minus face bones, all minus eyelid/lip zones;
each later view fills only texels earlier views left (`coverage.png`). `render_edit.py`,
`mirror_lr.py` (left arm units to right through the X-symmetric mesh; max mirror distance 0 mm).

| call | view | n | cost | aligned (ECC) | pick | why |
|---|---|---|---|---|---|---|
| RE-hand | back of left hand, `closeup_L` | 4 | $0.1032 | 0.74..0.92 | `7697d726` | knuckle creases, least shading |
| RE-face | face front, prompt v1 | 4 | $0.1054 | 0.48..0.92 | none | all 4 aged the face (deep lines, red cheeks); 3 drew brows |
| RE-face-2 | face front, prompt v2 (young adult skin, no added wrinkles) | 4 | $0.1060 | 0.91..0.97 | `bf636e06` | young, no brows; 1 of 4 aged anyway |
| RE-face34L | three-quarter, actor's left | 3 | $0.0793 | 0.84..0.91 | `ad004a05` | 2 of 3 drew buzz-cut hair (scalp excluded) |
| RE-face34R | three-quarter, actor's right | 3 | $0.0779 | 0.44..0.69 | `2efe98ab` | 1 of 3 drew brows |
| RE-neck | neck front | 3 | $0.0792 | 0.65..0.89 | `2e77776c` | neck lines without facial ageing |
| RE-palm | left palm from below | 2 | $0.0523 | 0.27, 0.64 | `aa0cdc17` | the other failed alignment |

| RE-uarm | left shoulder and upper arm | 2 | $0.0526 | 0.50, 0.63 | `ad6c5541` | the other redrew the garment |
| RE-legs | legs front | 2 | $0.0536 | 0.96, 0.97 | `c1cf0c9d` | less oily shine |

No call was refused; no revised prompts. Run6 spend $2.3355 of $2.40 at the final skin; one more call below (held-out gate check) brings it to $2.3885.

*   Gains: hand band x1.0; face, neck x0.6 with the finest band (under 3 px) x0.2; palm x0.6 /
    x0.5. Full-band face bakes (gain 1) aged the face and showed H3's ~0.5 mm pores as pits
    under the lit rig. Normals take 0.3 of the added detail (0.5 on the palm).
*   Back-of-hand patch, close-up white pass (target fine 2.43, mid 1.83): projection 0.88 /
    1.32, render edit `7697d726` 1.05 / 1.38, with fingers and knuckles covered and no patch
    edge. Texel density: 0.69 texel per image px on the hand, 0.35 on the face.
*   Tone held: final skin (`redit/skins/p1-lr`) T-pose mean dE to the H3 target 3.39 white,
    8.26 lit (fit: 3.34, 8.26).
*   MY GRADE (1:1 crops in `run6/redit/`): face front (`crop1x-face-finegain*.png`, skin m0.2 =
    n0) loses the base's deep forehead and nasolabial lines and gains fine texture; side views
    (`crop1x-face34*-fG-g3.png`) and neck (`crop1x-neck-fG-g3.png`) gain pores and neck lines;
    palm (`crop1x-palm-n3-p1-lit.png`) gains creases with a pale blotch at the ring-finger base.
    Dressed AgX render (`crop1x-dressed-face-fit-p1lr.png`): cheek texture and softer lines
    beside the fit skin. Eyes render blue; the phenotype says brown (renderer eyes, not skin).

*   Upper arm (`u1`, mirrored to the right through `mirror_lr.py --weight`; forearm and hand
    units excluded via coverage): fine texture and an elbow crease; a short dark line at the
    armpit comes from the H3 garment edge. Legs (`l1`, band sigma 6 px at 0.93 mm/px): fine
    detail on the knee patch 1.51 -> 1.52, no measurable change.
*   E4r forearm mottling: the 1.5..12 texel band inside units `forearm_hand_{L,R}-1` scaled x0.7
    (`l2`): forearm mid detail 0.67 -> 0.56 against the target's 0.61, fine 0.76 -> 0.74. MY GRADE
    (`crop1x-uarm-l1-l2-lit.png`): the lit cobblestone look and the elbow step are softer.
*   Final skin `redit/skins/l2`: T-pose mean dE to the target 3.40 white, 8.19 lit (`l1`, same
    albedo outside the forearm units). Overview `redit/final-sheet-control-fit-final.png`
    (downscaled, comparative only; columns control, fit, final; rows T-pose lit, face white,
    face lit, three-quarter lit, neck, hand lit, palm, upper arm lit).

*   Face cheek patches, close-up white pass (fine / mid): before 0.26 / 0.44, H3 candidate
    `bf636e06` aligned 1.68 / 1.17, final 0.35 / 0.58. The fine band is kept at x0.2 by choice:
    at x1 the ~0.5 mm H3 pores read as pits under the lit rig.
*   Atlas size, face bake from `bf636e06` at gain 1 (band and fine), cheek fine / mid: 4096
    atlas 1.06 / 0.94, 8192 atlas (inputs Lanczos-upsampled) 1.19 / 1.01, H3 image 1.68 / 1.17.
    At the chosen gains (x0.6, fine x0.2): 0.35 / 0.58 and 0.37 / 0.60. An 8192 atlas buys about
    12 % fine detail; the gain choice sets the result (`redit/atlas8k/`).
*   Automatic face pick (`render_edit.py score --view face`): pass = ECC > 0.8, ageRatio < 2.4
    (mid-band L* std over forehead and nasolabial boxes placed from the eyelid zones, candidate
    over render), browDarken < 1.0 (L* drop in brow boxes beyond the forehead's). On the 8 front
    candidates only `bf636e06` passes, the manual pick (rejects: ageRatio 2.57..3.51 on RE-face
    and `4a32a4c8`; browDarken 1.6..6.9 on `5ddad10c`, `6fb41ebc`, `f0f859d7`, `2f352f96`,
    `e6265bc5`). The thresholds are fitted on these 8.
*   Held-out check (RE-face-3, n=2, $0.0530, graded before scoring): MY GRADE rejects `45b0e599`
    (aged, brows, iris recoloured) and accepts `69854d4f` (young; faint brows). Gates:
    `45b0e599` fails (ageRatio 2.64, browDarken 5.68, ECC 0.73), `69854d4f` passes (1.89, -0.85,
    0.95). Agreement 2 of 2. Run6 spend $2.3885 of $2.40; no further calls.
*   `redit_chain.py` replays the chain from `redit/chain-l2.json` with no provider call:
    rebuilt albedo equals `hB`, `n0`, `n3`, `p1` exactly and `l1`, `l2` within 1/255 (2.5 min).
*   Tests: `tests/test_render_edit_guards.py` (spend summed over every calls dir; `send` stops at
    the cap before any network; `align` brings a shifted render back to residual 0.49 from 3.86).

*   Reflectivity: `tzone.py` lowers roughness on the forehead band and nose (727 vertices,
    smoothed over the mesh; the field also reaches the upper lip) by 0.08 (`t2`) or 0.15 (`t1`)
    from 0.56..0.69. MY GRADE (lit, 1:1 `crop1x-tzone-l2-t2-t1-face-lit.png`,
    `crop1x-tzone-l2-t1-lit.png`): `t2` adds a soft sheen on the forehead, nose bridge and upper
    lip; `t1` reads oily.
*   The turnaround underwear is a grey band inside the skin shader, so bakes copied the band edge
    into the skin under it (a dark line at the armpit in `u1`). `render_edit.py bake` now drops
    low-chroma render pixels (chroma under 4, dilated 6 px). Rebuilt with the same chain
    (`chain-t3.json`): skin `t3`, 108,841 texels differ from `t2` by more than 2/255; the armpit
    line is fainter (1:1 `crop1x-uarm-t2-t3.png`). T-pose mean dE to the target 3.35 white,
    8.21 lit. `t3` is the final skin.
*   `render_skin.py` sets the MPFB EnhancedEye iris from the phenotype `eye_color` (brown for
    Tara); renders before this used the default blue.
*   Lips: `--keep-lips` lets the face edit reach the lip zone (`chain-t4.json`, skin
    `rebuild-t4/16-tzone`). MY GRADE (1:1 `crop1x-lips-t3-t4.png`): fine vertical lip lines and
    a firmer vermilion border. Not adopted: the mouth lanes own lip appearance. Overview with `t3`:
    `redit/final-sheet-control-fit-final.png`; dressed AgX face `crop1x-dressed-face-control-fit-final-t2.png`.

Final skin chain: `target-fit/fit` (tone) -> `fit-seam` (wrist fade) -> `fit-hand` ->
`fit-lr` (mirror) -> `redit/skins/hB` (hand edit) -> `hB-lr` -> `n0` (face) -> `n1`, `n2`
(three-quarter) -> `n3` (neck) -> `p1` (palm) -> `p1-lr` (mirror) -> `u1` (upper arm) ->
`u1-lr` -> `l1` (legs) -> `l2` (forearm mottling x0.7) -> `t2` (T-zone roughness -0.08); `t3` = the same chain after the garment-pixel exclusion.

## Shoulder flap and lip detail (run6, 2026-11-20, $0)

Operator 2026-11-20: "fix the shoulder sliver in the rest mesh, aslo look to increase lip realism".

*   Shoulder: the flap left after `--deform smooth` is a Cycles shadow-terminator artifact on the
    coarse hm08 basemesh. Evaluated mesh near the hit (face 7796, world 0.075, -0.017, 1.321) and
    its mirror, at rest and in the T-pose: identical dihedral top 28.6 / 31.1 deg, 0 flipped faces,
    closest vertex pair 5.9 mm; geometry is mirror-exact, and only the asymmetric lit rig differs.
    Probes at 1024 px: shadow-terminator geometry offset 0.5 halves the flap, 1.0 leaves a short one,
    shading offset 0.3 changes 2-8 % of every view. MPFB's own render subdivision
    (`ModifierService.create_subsurf_modifier`, render level 1, as its character builder adds it)
    removes it: `render_skin.py --subdiv 1`. 1:1 `redit/crop1x-shoulder-sub0-sub1.png` (left) and
    `crop1x-shoulderR-sub0-sub1.png` (right), 2560 px, 128 samples, lit.
*   Side effect of `--subdiv 1` (skin `t3`, % of pixels with a channel change > 30, all / outside a
    7 px silhouette band): face 0.871 / 0.238, hand `closeup_L` 0.459 / 0.070, legs 0.308 / 0.027.
    The silhouette shrinks ~1 px; inside the face the changes are the lip slit (dark run at 5
    columns 9,7,5,12,15 -> 11,9,8,13,19 px) and terminator wedges on the scalp and chin, which go.
    Above the 0.1 % bar set for this fix. Operator accepted it 2026-11-20; default is now
    `--subdiv 1` (pass `--subdiv 0` to compare with earlier renders).
*   Lips: `lip_detail.py` (seeded, seed 7) on `t3` -> skin `redit/skins/t6`. In `t3` the lip zone
    had a flat normal map and roughness 0.45 over the whole zone, perioral skin included (ring
    outside: 0.569). Fields in UV: vermilion from albedo a* 22..28 in the zone, inner-lip distance
    from the mouth-opening seam, vertical lines as anisotropic noise (sigma 7 across-lip, 0.9
    along-lip texels) with depth varied by a second noise and faded at the border and seam.
    Writes normal slope 0.10, albedo L* +-1.5 per line std, a pale 3-texel roll outside the border
    (L* +3, ridge in the normal), inner lip L* -5 / a* +3, roughness: perioral skin 0.569, vermilion
    0.40 easing to 0.32 at the seam, grooves +0.08. 11,329 vermilion texels.
*   Lip measure, `closeup_face_lit` 2560 px 128 samples, both with `--subdiv 1`, lip pixels located
    by the t3/t6 difference (24,502 px): horizontal high-pass std (vertical-line energy) 1.05 -> 1.45.
    MY GRADE (1:1 `redit/crop1x-lips-t3-t6.png`, top `t3` without subdiv, bottom `t6` with):
    irregular vertical lines on both lips, a defined vermilion border with the philtrum notch, a
    wetter highlight on the inner lower lip; the chin wedge under the lower lip is gone. A first
    pass (`t5`, uniform depth, L* 2.5) read as combed stripes.

*   Shoulder texture (operator: "the texture is off in the sholder - it's smooth"):
    `composite.derive_maps` writes normal tilt and roughness variation only inside
    `regions/body-mask.png`, the union of the H3 regions; that mask covers 1.6 M of the 10.5 M
    skin texels. Torso, shoulders, upper arms and legs had a flat normal (n.x std 0.0000 on the
    shoulder top and chest) and roughness 0.55 everywhere. In the lit neck view 56 % of the
    shoulder-top strip pixels clip (rim sun 4.0, Standard view); at rim 1.0 nothing clips and the
    strip still reads smooth. `full_skin_maps.py` runs the same derivation (same strength, from the
    CC0 base) on every skin face and keeps the source maps inside the old mask across its edge
    ramp: `t6` -> `redit/skins/t7`. Shoulder top n.x std 0.0085 (cheek 0.009, forearm 0.0154).
    The albedo there is unchanged and weaker than the arms (fine L* std 0.39 vs forearm 1.62).
    MY GRADE (1:1 `redit/crop1x-shoulder-t6-t7.png`, `crop1x-uarm-t6-t7.png`, 2560 px, 64
    samples, lit): the shoulder-top strip shows skin relief continuous with the neck patch; the
    upper arm gains faint relief.

*   Lips from the paid face edit (operator: "Use paid face edit", $0): `rebuild-t4/16-tzone` is
    `t3` plus the `bf636e06` face edit reaching the lips (`--keep-lips`; 34,909 albedo texels
    differ, all in the lip bbox). `lip_detail.py --lines <g>` (border roll, inner lip, roughness;
    procedural lines at gain g) then `full_skin_maps.py`: skins `t8-l0` and `t8-l0.5`.
    `closeup_face_lit`, 2560 px, 128 samples, `--subdiv 1`, lip pixels located by the variant
    difference (58,025 px), horizontal high-pass std (vertical-line energy): t7 1.14, t4 1.15,
    t8-l0 0.93, t8-l0.5 1.03. At face framing the edit's lip lines are below the procedural
    ones; it contributes colour (darker upper lip, firmer border). MY GRADE (1:1
    `redit/crop1x-lips-t7-t4-t8l0-t8l05.png`, order t7, t4 / t8-l0, t8-l0.5): `t8-l0.5` has the
    edit's colour with visible, irregular lines; `t8-l0` reads smooth; `t7` lines read drawn on.

*   Shader lip relief (operator: "lips need a lot more work", then "Shader lip detail"):
    the atlas gives the lips ~4 texels/mm, 2.5 render px per texel at the 2560 face close-up,
    so baked lines render soft. `render_skin.py --lip-detail <gain>` adds procedural relief in
    MPFB's own `Human.lips` material: UV noise stretched across the lip (~1 mm line spacing),
    depth-modulated, plus micro relief, masked by `lip-fields.png` R, into a bump after MPFB's
    normal map and a roughness offset (-0.12 x gain x height). Gain 1 and 2 read as dry,
    cracked lips and lose the lower-lip gloss; 0.4 is faint; 0.7 chosen. Skin `t8-l0`
    (face-edit lips, no baked lines) + `--lip-detail 0.7`, `closeup_face_lit` 2560 px 128
    samples, 22,242 lip px: vertical-line std 0.86 -> 3.59 (`t8-l0.5` baked: 1.11). Pixels
    changing by more than 30 over the whole face frame: 0.001 %. MY GRADE (1:1
    `redit/crop1x-lips-t8l05-shader07.png`, top `t8-l0.5`, bottom shader): sharp irregular
    vertical lines through the lower-lip highlight; upper lip lines fainter. The black slit and
    lip shape are unchanged.
*   Side effect of `full_skin_maps.py` seen in the three-quarter view: the bald scalp, flat
    before, now shows a coarse bumpy relief from its stubble albedo (1:1
    `redit/crop1x-scalp-t3-t8.png`, left `t3`, right `t8-l0`).

*   Scalp relief softened (operator: "keep scalp relif but smoot it out somewhat"):
    `full_skin_maps.py --scalp-gain G --scalp-blur B` scales and blurs the derived tilt above
    browCutZ + 30 mm (mask smoothed over the mesh, `tzone.vertex_field`). Skins from
    `t8-l0-lip`: `t9-s0.5-b1.5`, `t9-s0.35-b2.5`. Three-quarter lit, 2560 px, 64 samples,
    `--lip-detail 0.7`, scalp high-pass std (sigma 3 px; albedo stubble included): gain 1 5.60,
    0.5/1.5 5.12, 0.35/2.5 5.03. MY GRADE (1:1 `redit/crop1x-scalp-t8-t9a-t9b.png`): both keep
    the relief; 0.35/2.5 reads softest; the remaining speckle is the stubble albedo.

*   Scalp, a little smoother (operator: "a little more smoothly"): lowering gain alone did not
    change the render (gain 0.25 / blur 3.5, scalp n.x std 0.083 -> 0.030, high-pass std
    5.03 -> 5.01) because the mask (above browCutZ + 30 mm) missed the hair-bearing skin behind
    the ears and the temples, which kept full relief. The mask now adds head-weighted skin behind
    the head's median y and the temples (|x| > 55 mm, above browCutZ - 20 mm); it is applied after
    the merge, so the temple patch from the face34L bake is smoothed too; the roughness deviation
    from 0.55 scales with the gain; `--scalp-albedo-fine` scales the stubble speckle. Skin
    `redit/skins/t9h` (0.25 / 3.5 / albedo fine 0.6), three-quarter lit 2560 px: scalp
    high-pass std 5.03 (t9b) -> 2.05 (`t3`: 2.66). MY GRADE (1:1
    `redit/crop1x-scalp-t9b-t9h.png`): smooth scalp with a fine speckle; the temple patch is gone.
*   Final skin (operator 2026-11-20): `redit/skins/t9h`. `redit_chain.py` ops `lip_detail` and
    `full_skin_maps` rebuild it from `redit/rebuild-t4/16-tzone` with `redit/chain-t9h.json`;
    all 8 files byte-identical to `skins/t9h`. Test
    `test_lip_and_full_maps_deterministic.py` runs each op twice and compares with `t8-l0-lip`
    and `t9h` (skipped without the run6 store). Render: `--deform smooth --lip-detail 0.7`
    (subdiv 1 is the default); final sheet `redit/final-t9h/`, 2560 px, 128 samples, white and lit.
*   Skin transitions (operator: "make sure the transition of skin textures around the body is
    gradual"), skin `t9h`, UV medians of |fine L*| (sigma 2 band) by signed distance to the unit
    mask border, 4-texel bins (0.54 mm/texel on the arm):
    | edge | t9h | t10 |
    |---|---|---|
    | elbow, `forearm_hand_L-1` border, bins 0..8 tx | 0.23 -> 0.74 -> 0.95 | 0.20 -> 0.29 -> 0.31 |
    | elbow, same border, 52..56 tx inside | 1.05 | 0.60 (1.0 at 6 cm) |
    | body-mask border, tilt std step across 0 | x1.33 | unchanged |
    | scalp mask ramp width on the mesh, p10 / median | 19 / 40 mm | unchanged |
    | wrist, `seam_fade` 4 cm (rest-pose distance) | already a ramp | unchanged |
    The elbow was a hard step: H3 detail on `forearm_hand_*-1` starts within 4 texels (2 mm).
    `seam_fade.py --other '*'` fades the unit's H3 detail band to the base over 6 cm of rest-pose
    distance from the unit's whole border and rewrites normal and roughness only where the fade
    acts. Skin `redit/skins/t10` = `redit/chain-t10.json` (t9h chain plus that fade on both
    forearm units). t10 vs t9h maps: face 0 %, hands `-0` 0 %, elsewhere 0 % texels changed;
    forearm units only. A wider body-mask ramp (40 texels) left the x1.33 tilt step at x1.36 and
    rewrote face specular inside the face; dropped. MY GRADE (1:1 `redit/crop1x-elbow-t9h-t10.png`,
    `closeup_uarmL` lit 2560 px, top t9h, bottom t10): t9h has a vertical line where the speckle
    starts; t10 has no line, the texture fades in over ~400 px. Renders `redit/final-t10/` (lit).
*   Face pores and eyelids (operator: "pores of face skin are different that other areas, and area
    around eyelids is complicated"), skin `t10`, std of the L* band 0.15-0.6 mm (pore) and 0.6-3 mm
    (crease), sigmas in mm through each region's median texel size:
    | region | mm/texel | pore L* | crease L* |
    |---|---|---|---|
    | forehead | 0.155 | 1.47 | 1.62 |
    | eyelids (orbicularis03/04) | 0.164 | 0.86 | 1.88 |
    | cheek (risorius03) | 0.214 | 0.37 | 0.55 |
    | chest | 0.321 | 0.30 | 0.54 |
    | upper arm | 0.442 | 0.23 | 0.55 |
    | thigh | 0.477 | 0.14 | 0.29 |
    The body atlas cannot hold pores (0.32-0.54 mm/texel). The eyelid texels carry a painted
    photographic eye (dark slit, iris, catchlight, blue sclera) around both eye holes (enclosed
    unused UV, 359 texels) and lid wrinkles at 3.4x the cheek's crease contrast.
*   `eyelid_clean.py` (defaults reach 35, crease 0.4, zone 100 texels): inpaints 9,427 painted
    texels (darker than ring L* 59.3 - 8 or bluer than ring b* 27.1 - 6), scales the crease band
    by 0.4 within 100 texels of the eye holes, re-derives normal/roughness there only. Skin
    `redit/skins/t11e` = t10 + eyelid_clean.
*   `render_skin.py --pores <gain> --pore-spacing 0.5`: object-space Voronoi F1 pits (radius 0.5 of
    the cell, smootherstep) as a bump after MPFB's normal map on every skin material but lips, so
    pore size is the same in mm everywhere. Gain 0.6: max render change 4 grey levels (face p99),
    not visible. Gain 3 and 8 (radius 0.35 then): dark specks. Gain 1 (radius 0.5): soft pits.
    MY GRADE (1:1 `redit/crop1x-face-t10-t11e-t11p.png` rows eye t10|t11e; `redit/crop1x-pores-g0-s1-s2.png`
    cheek and upper arm, t11e | gain 1 | gain 2, lit 2560 px): t11e removes the painted-eye
    remnants and most under-eye lines; no lash line or lashes (no eyelash asset in the local cache).
    Gain 1 gives cheek and upper arm the same fine pitting; gain 2 reads dotted on the cheek. The
    H3 cheek crease network is unchanged by both.
*   Pore tuning (operator: "Tune more first"). `pore_map.py` writes `pore-map.png` per skin (R pit
    depth / 1.5, G coarse-lattice share; vertex groups and rest-pose position, mesh-smoothed, then
    blurred 10 texels in UV): nose and cheeks 1.3 / 1.0 (736 vertices), rest of face and scalp
    1.0 / 0.5 (2,653), eyelids 0.15 / 0 (594), body 0.8 / 0 (15,435). The shader now runs two
    lattices (0.5 mm and 0.75 mm) and varies each pit's radius 0.6..1.4x by its cell's random
    colour. Skin `redit/skins/t12p` = t11e + pore map. MY GRADE (1:1
    `redit/crop1x-pores-s1-m1-m15.png`, rows cheek, eye, upper arm; columns uniform gain 1 |
    map gain 1 | map gain 1.5): map gain 1 gives larger, uneven cheek pores, clean upper and
    lower lids, finer arm pores; map gain 1.5 reads as dotted clusters on the cheek.
*   Lash line: `eyelid_clean.py --lash-line 12 | 20` (L* drop within 6 texels of the eye hole).
    1:1 `redit/crop1x-lash-0-12-20.png`: 12 not visible, 20 a faint lower-lid line. Most margin
    texels sit behind the eyeball; lashes need eyelash geometry.
*   Eyelashes (operator: "Yes, get eyelashes"): no download needed; the CC0 Mindfront pack
    (ledger row `makehuman-eyelashes01`, header `# license CC0`, `basemesh hm08`) was staged in
    the hair-groom-2 worktree cache and copied to this worktree's `provider-cache/facial/sources/`.
    `render_skin.py --eyelashes 01..05` fits it with MPFB `add_mhclo_asset(asset_type="Eyelashes")`,
    plain material from the phenotype `hair_color` (dark_brown 0.030/0.020/0.014, roughness 0.75),
    shadow casting off. MY GRADE (1:1 `redit/crop1x-lashmesh-none-01-03.png`): style 01 lower
    lashes long and splayed; style 03 finer, kept. With shadows on, the upper lashes stripe the
    sclera (`redit/crop1x-lash-shadow-on-off.png`, left); off, the stripes are gone (right).
*   Facial pore zones (operator: "the pores on nose, cheeks, mouth area, chin, forehead all should
    differ slightly"). `pore_map.py` zones (depth / coarse share / pit radius): nose 1.30/1.00/1.20
    (562 vertices), cheek 1.15/0.80/1.00 (228), chin 1.10/0.60/1.05 (101), forehead 1.00/0.40/0.90
    (201), mouth area 0.70/0.10/0.80 (291), rest of face 0.90/0.30/0.90 (2,812), eyelids
    0.15/0/0.60 (594), body 0.80/0/0.80 (14,381). Facial vertices are those whose summed weight
    on head, jaw, levator, oculi, orbicularis, oris, risorius and special groups exceeds 0.5 (head
    or jaw alone left the mouth zone at 1 vertex). B channel scales the pit radius in the shader.
    Skin `redit/skins/t13` = t11e + this map. MY GRADE (1:1 `redit/crop1x-zones-m1-t13.png`,
    columns forehead, nose, cheek, lips, chin; top t12p map, bottom t13): nose pits largest,
    forehead finest, cheek and chin between; the zones differ slightly with no visible border.
*   Facial reflectivity (operator: "skin reflectivity should not be consistent for all areas of
    the face"). t13 roughness medians per zone: 0.549 (eyelid) to 0.576 (mouth), body 0.569.
    `face_sheen.py` shifts each zone toward a target (shift mesh-smoothed, then blurred 30 texels
    in UV; lip-zone texels kept). Skin `redit/skins/t14c` = t11e + pore map (nose 1.15/1.00/1.05)
    + face_sheen. Measured t14c medians: nose 0.478, forehead 0.502, eyelid 0.514, chin 0.537,
    cheek 0.576, mouth 0.576, rest of face 0.576, body 0.569. The mouth zone stays at 0.576
    because its texels sit inside `regions/lips.png`, which face_sheen keeps.
    `render_skin.py` pore pits now add roughness (PORE_ROUGH 0.08 at a pit centre).
    MY GRADE (1:1 `redit/crop1x-sheen-t13-t14a-t14b.png` forehead, `redit/crop1x-nosecheek-t13-t14b-t14c.png`
    nose side): the first targets (nose 0.38, forehead 0.43, blur 10) read oily, with a patch edge
    on the forehead and sparkling pores; PORE_ROUGH 0.2 turned the shiny nose's pores into matte
    orange spots. t14c: soft forehead and nose sheen, matte cheeks, nose pores visible without spotting.
*   Pore size by zone, sourced (operator: "pores on nose are typically smaller - double check").
    No found study gives mm diameters by facial zone; cheek-only data: 0.03-0.22 mm2 (Flament 2015,
    2,585 women), 0.048-0.277 mm2 rising with age (Lee 2022, 101). Regional: enlarged pores nose =
    forehead > cheek (PubMed 29393550, 434 images); AI pore area nose 8.96, forehead 8.82, malar
    8.00, buccal 7.87 px2 (Kim 2026, PMC13282088, n 30). One AI severity study of 1M Chinese ranks
    cheek > forehead > nose (scale differs). Proximal nasal skin has fewer, smaller sebaceous glands,
    distal (tip, alae) more and larger (Michelson 1996); pore size tracks sebum output (Roh 2006,
    PubMed 17034515). Change: nose split at 2 cm above the most forward nose vertex into bridge
    0.80/0.20/0.85 (282 vertices) and tip-plus-alae 1.15/1.00/1.05 (280); forehead 1.00/0.40/0.90 to
    1.10/0.70/1.00; cheek 1.15/0.80/1.00 to 1.05/0.70/0.95; face_sheen bridge target 0.50.
    Skins `redit/skins/t15b` (pore_map on t11e), `t15c` (face_sheen on t15b); renders
    `redit/sheen-t15c` (closeup_face, closeup_face34R, lit, 2560, 128 spp). 400 px windows,
    high-pass L std t14c -> t15c: bridge 3.25 -> 2.66, tip 3.58 -> 3.50, cheek 2.64 -> 2.44,
    forehead 2.62 -> 2.67, nose 3/4R 4.54 -> 4.26, cheek 3/4R 2.40 -> 2.22.
    MY GRADE (1:1 `redit/crop1x-nose-t14c-t15c.png` rows bridge, tip, cheek;
    `redit/crop1x-forehead-nose34R-cheek34R-t14c-t15c.png`; left t14c, right t15c): bridge pits
    finer and fainter, no edge at the split; the large orange dots on the 3/4R nose side wall are
    smaller; tip and alae unchanged; cheek slightly finer; forehead pits slightly more visible.
*   Inner canthus (operator: "the skin just wraps around the eyelid and the different parts of the
    eye are not differentiated (e.g. caruncle, punctum, plica semilunaris)"). The hm08 lid skin
    wraps into a closed socket; the rendered eye is the hm08 eye helper (72 vertices, 15.1 mm
    sphere). `canthus.py` bakes rest positions per texel, takes the signed distance s to the
    helper's convex hull and an orthographic front depth buffer (skin + eye) to find the visible
    aperture; its medial end sits at u0 -10.25 mm from the eye centre. Painted on the skin:
    caruncle ellipse (centre 1.6 mm medial of u0, 2.0 x 1.5 mm, Lab L-8 a26 b17, roughness 0.22,
    0.35 mm mound with lobules; 135 texels per eye), lid margin (s -0.6..0.9 mm, L-4 a20 b14,
    roughness 0.32; 372), skin plica band (66), puncta 0.17 mm pit on a 0.6 mm papilla at
    u0 + 2.5 mm on each margin (2 pit texels per eye). Gray's: caruncle "small, reddish, conical";
    punctum 0.2-0.3 mm (OCT 0.41 mm, Int J Med Sci 2021); plica a semilunar fold lateral to the
    caruncle. `render_skin.py --canthus` mixes EyeWhiteColor toward pink (0.80, 0.42, 0.40) from
    world |x| 18 mm (0.55) to 22.5 mm (0), laterally 40.8 mm (0.30) to 37 mm, and a plica
    crescent (0.86, 0.60, 0.56) at |x| 18.9 mm, falloff 0.2-1.3 mm. Skins `redit/skins/t16a..t16d`
    (canthus.py on t15c); renders `redit/canthus-t16a..t16d`. MY GRADE (1:1
    `redit/crop1x-canthus-t15c-t16d.png`, 3x nearest viewed; `redit/crop1x-eyes-t15c-t16d.png`):
    both medial corners now show a glossy pink caruncle mound, the sclera reddens toward the
    corner with a plica crescent; t16a read violet (a30 b14), fixed in t16b. Open: a white specular
    streak on the subject-right lower medial margin survives roughness 0.32; the plica reads as two
    parallel lines through the cornea layer; puncta are 2-3 px at 2560 px and not visible.
*   Canthus evolution (run6, 2026-11-21, $0). `evolve.py`: 20-gene genome (canthus.py +
    sclera), fitness = summed violations of hypotheses scored on a 64 spp closeup_face against
    fixed screen-space ROIs from a flat-colour mask render. Run `redit/evolve-canthus-1`
    (8 gens x 6, base t15c) ended at 0.852 with H1 and H2 failing every generation. Test audit:
    *   H1 reference. `regions/lips.png` is the lip zone, vermilion plus perioral skin: the lips
        ROI filled 94% of its box, chroma 25.9 against skin 25.0, a 1-unit chroma band. Now
        vermilion only (`lip-fields.png` R > 0.5): 69,357 px, hue 42.9, chroma 29.2.
    *   H2 glint (caruncle p99 - median L* >= lips'). A controlled pair (rough 0.45, wet_core 0
        vs 0.15, 0.8) moved caruncle p99 L* by 1.1 (L) and 0.7 (R); H2R passed in 0 of 48
        children; corr(R glint, rough_car) -0.10. The test measured light placement. Now
        texel-domain: caruncle median roughness <= vermilion median 0.424; clipping kept.
    *   Counterweight H7. Plain skin passes H1 (skin hue 53.6, within 12 deg of 42.9). The
        unpainted base shows caruncle - skin a* 1.6 (L) / 2.9 (R) from shading alone; H7
        requires the child's value >= base + 3 per side.
    Rescore of all 48 stored renders under H1-H7 (`redit/evolve-canthus-1-rescore/rescore3.jsonl`):
    one passes all, gen07/c0 (car Lab offset 0/34/11.1, 2.64 x 1.01 mm, roughness 0.254,
    wet_core 0.72, relief 0.38); caruncle - skin a* +3.8 (L) / +4.5 (R) over base. The old best
    gen07/c4 fails H1. Built as `redit/skins/t17a`; renders `redit/canthus-t17a` (t15c, t16g,
    t17a; front, 34L, 34R; 128 spp). MY GRADE (1:1 crops, medial corners): t17a removes t16g's
    white pearl glint on the subject-left caruncle and the pale streak on the subject-right lower
    medial margin; caruncle reads pink and redder than skin in all three views. The caruncle
    looks matte (no tear-film highlight under this rig), and the subject-right tip reads slightly
    magenta at the commissure. car_L and car_a sat on their upper bounds; bounds widened to
    6 and 42. t17a is now the canthus.py / render_skin sclera default.
    Reproduction `redit/evolve-canthus-2` (2 gens x 4, mask rebuilt by evolve.main with t17a
    defaults): t17a scores 0; 5 of 7 mutants fail only H5L (sclera banding).
    H8 no magenta tip: per side, p5 hue of painted pixels (caruncle dilated 12 px, off sclera,
    a* > skin + 4) >= 37.9 (vermilion p5 hue 38.9 minus its 0.9 left-half/right-half spread).
    t17a fails (33.9 L / 31.9 R), t16g passes (39.3 / 38.8). H5 rewritten: the old rule failed the
    unpainted base (2 slope sign changes from end bins of 14-52 px); bins under 50 px are dropped
    and the allowance is max(1, base count). `redit/evolve-canthus-3` (6 gens x 6 from t17a),
    rescored under the new H5: no child passes all; best gen02/c2 0.300 fails H1R (caruncle chroma
    30.6 > vermilion 29.2) and H6 by 0.012. The key light makes the right corner brighter
    (caruncle L* 52 vs 33), so paint that gives the shadowed left corner +3 a* over base
    over-saturates the right; H1 and H7 are coupled through the lighting. gen02/c2 built as
    `redit/skins/t17b` (car Lab offset -7.8/31.2/16.6, 2.64 x 0.96 mm), render `redit/canthus-t17b`.
    MY GRADE (1:1 and 2x nearest, medial corners, front and 34L/34R, vs t16g and t17a): t17b's
    caruncle is pink-brown with no magenta; subject-left reads slightly flatter than t17a; a thin pink
    line along the upper rim at the subject-right tip remains in t17a and t17b. t17b is now the
    default.
*   Cheek scratch line (run6, 2026-11-21, $0). The subject-right cheek rendered two long diagonal
    dark lines; the subject-left cheek has none. Probes (`redit/probe-cheek`, 32 spp): flat albedo +
    flat normal removes them (texture, not geometry); flat normal alone keeps them (albedo); flat
    albedo alone shows wrinkle texture with a fainter line. The line is already in the pre-redit
    source render `redit/src/p1lr-closeup_face.png`, so it comes from the base albedo. Mapped
    through `redit/verts/closeup_face.npz`: UV ~(3611,2193) -> (3705,2264), a 2-3 texel pigment
    line from the ala toward the mouth corner with no fold in the geometry. `crease_clean.py`: in
    the nasolabial zone (|x| 12..55 mm, mouth top + 30 mm .. mouth bottom - 10 mm, minus the lip
    zone dilated 10 texels), depth = closing(L*, 9-texel ellipse) - L*, line = depth > 1.5 and
    Hessian anisotropy > 0.5, components with minAreaRect long side >= 25 texels; L* raised to the
    closing, normal Telea-inpainted, feather 1.5. On t17b: 2 components (69.4 and 30.4 texels long,
    354 texels), both on the subject-right side, none on the mirror side. Skin `redit/skins/t18a`,
    render `redit/crease-t18a` (128 spp). MY GRADE (1:1, cheek x 750..1150, y 1500..2000): the long
    line is gone, pores intact; a faint short tail remains at the lower end.
    Lowering the threshold to depth > 1.0 found 11 components, 4 of them on the clean mirror side
    (v 1934..1996), so the single threshold stays at 1.5 and a hysteresis pass grows the kept lines
    into connected texels with depth > 1.0 (`dlo`): 516 texels, still none on the mirror side. Zone
    lower bound moved to mouth bottom - 25 mm. Skin `redit/skins/t18b`, render `redit/crease-t18b`
    (front, 34L, 34R; 128 spp). MY GRADE: t18b matches t18a with the lower tail fainter; 34L nose
    and cheek crop unchanged (no halo). t18b is the current skin (t17b + crease_clean).
*   Limbal ring (2026-11-21, $0). Every brown iris rendered with a navy outline: `render_skin.py`
    set IrisMajorColor and IrisMinorColor but left MPFB's IrisSection4Color (the ring, iris radius
    0.85..1.0) at its default dark blue (0.056, 0.056, 0.117). It is now the minor iris colour at half
    value. Render `redit/limbal-t18b` (front, 34L; 128 spp). MY GRADE (2x nearest, subject-right
    iris): the navy ring is gone, the limbus reads as a dark brown band continuous with the iris; a
    faint lavender tint remains at the top-left corneal edge. A second faint cheek line noted in the
    t17b grade is not distinct in t18b at 3x nearest (render x 740..940, y 1560..1720); dropped.
*   Mouth slit (2026-11-21, $0). The t18b front render showed the lips parted by a uniform black
    slit, 6..12 px tall (~1 mm), RGB 0 across 88.5% of its 4,383 px. The scene had no teeth or
    tongue. `render_skin.py --mouth` fits the CC0 MakeHuman `teeth_base` (3,560 faces) and `tongue01`
    (224 faces) with MPFB `add_mhclo_asset`: RGB-0 share 0.885 -> 0.298, slit median L* 0 -> 1.2,
    still black to the eye (render `redit/mouth-t18b`). A uniform white-light render
    (`redit/mouth-t18b-white`) shows the teeth fill the slit at RGB ~34, occluded by the cavity.
    The MakeHuman rest mouth is parted. `render_skin.py --jaw-close <deg>` rotates the `jaw` bone
    about world X. Sweep at 32 spp (`redit/jaw-sweep/d0..d3`, black px per column at x 1050..1500):

    | jaw | tail dz | black px per column | MY GRADE |
    |---|---|---|---|
    | 0 deg | 0 | 6..12 | black slit |
    | 1 deg | +0.79 mm | 0 centre, 6..8 corners | thin dark line, black corners |
    | 2 deg | +1.60 mm | 0 except 2..4 at the corners | soft contact crease |
    | 3 deg | +2.43 mm | 0 | centre line lost, lower lip rides into the upper |

    2 deg at 128 spp, `redit/mouth-t18b-j2` (front, 34L, 34R). MY GRADE (1:1 front mouth and 34R
    x 1840..2440, y 1760..2160): continuous contact line, darker commissures, no interpenetration in
    profile. `evolve.render` now passes `--mouth --jaw-close 2`.
*   Helix rim line (2026-11-21, $0). Survey of `redit/mouth-t18b-j2` at 1:1: the 34R helix rim
    carries a 1-2 px grey-white line, (169,144,136) against helix skin (153,94,68). Under
    `--light white` (`redit/helix-probe`) the line is absent and the helix albedo is clean, so it
    is specular from the Rim sun (az 160, el 20, 4.0). Human.body and Human.ears both render with
    Subsurface Weight 0 (MAKESKIN), so the thin ear transmits no backlight. Probes at 64 spp
    (`redit/sss-probe`), line mask = 521 px with saturation < 0.3 and max > 140 in the w0 34R ear
    box, ring = 1,157 px around it; front ear box x 420..500 vs head x 600..680, y 1500..1650:

    | probe | line sat | line max / ring max | cheek box mean RGB | front ear R - head R |
    |---|---|---|---|---|
    | none | 0.132 | 185 / 136 | 173.5 135.4 115.8 | -11.3 |
    | `--sss-weight 1` (all skin) | 0.168 | 200 / 161 | 173.3 128.7 107.4 | not rendered |
    | `--ear-sss 0.5` | 0.157 | 194 / 155 | 173.5 135.4 115.8 | +0.8 |
    | `--ear-sss 1` | 0.169 | 200 / 164 | 173.5 135.4 115.8 | +9.0 |

    MY GRADE: all-skin SSS warms the whole face and erases pores and the nasolabial detail;
    rejected. Ear-only 0.5: the ear glows warm-red in the concha and along the helix, the rim
    line still shows but against a brighter helix, no edge at the ear root, ear pores softened.
    Ear-only 1.0 reads orange against the head. `evolve.render` now passes `--ear-sss 0.5`.
    The specular line itself is unchanged (line saturation 0.13..0.17 in every probe).
    Ear roughness (t18b roughness.png, 44,548 texels rasterised from the 600 Human.ears faces):
    median 0.569, p10 0.561, p90 0.596; face-mask minus ears 0.557 / 0.475 / 0.584. The ear is not
    glossier than the face, so no ear roughness zone. The line is the Rim sun's grazing specular
    on the thin helix edge and stays as a staging property of the lit rig.
*   Trapezius worms (2026-11-21, $0). Neck view `redit/head-t18b-v2`: the subject-left
    neck-to-trapezius slope under the Rim sun is a near-neutral band, mean RGB (170.6, 167.6, 166.4)
    vs front neck (156.8, 112.6, 87.1), with worm-like lumps. Under white light (`redit/neck-probe`)
    it is smooth skin (183.2, 159.6, 148.1). Texture ruled out by region (t18b maps, texel density
    from UV vs 3D area): normal 2..8 mm RMS trapezius 0.0061, chest 0.0074, neck front 0.0083;
    albedo chroma 31.9 vs neck front 33.0. Render relief in the band (50,525 px, Gaussian 1.5 - 5
    px, 11.6 px/mm), 32 spp, `redit/neck-pores`:

    | render | band relief | neck-front fine RMS |
    |---|---|---|
    | t18b, pores 0, normal map off | 1.62 | 0.44 |
    | t18b, pores 0 | 4.96 | not measured |
    | t18b, pores 1 | 4.53 | 1.58 |
    | t19a (normal 4..16 texel band x 0.25) | 4.26 | 1.58 |
    | t19b / t19c (normal 0..6 texel band x 0.25) | 2.26 | 1.57 |

    The worms are texel-scale noise in the H3 normal map (0.25..1.3 mm at ~2 texels/mm), visible
    only at grazing light. `normal_lowband.py` scales that band by 0.25 in a zone of body vertices
    z 1.15..1.48 m with every head/face bone weight < 0.05, smoothed over mesh edges. t19b's zone
    (head/jaw < 0.3 only) reached 341,565 face-mask texels; t19c's reaches 0, and the face rows of
    the neck render differ from t18b by 0.01 (chest rows 0.38). MY GRADE (1:1 band crop): lumps
    gone, pore specks and the broad shoulder form kept. The neutral sheen itself is the Rim sun.
    t19c is the current skin (t18b + normal_lowband).
*   Elbow grain ramp (2026-11-21, $0). `redit/limbs-t19c` `closeup_uarmL` (lit, 32 spp): render
    band RMS (Gaussian 1.5 - 8 px, y 1150..1450) per 60 px column from x 1300, upper arm to
    forearm; ~6.4 px/mm:

    | skin / probe | upper arm | elbow columns | forearm end |
    |---|---|---|---|
    | t19c lit | 0.68..0.85 | 0.99 -> 1.51 (x 1900..1960) | 2.42 |
    | t19c white light (`redit/elbow-probe/white`) | 0.40..0.56 | 0.69 -> 1.12 | 2.20 |
    | t19c normal off (`redit/elbow-probe/n0`) | 0.61..0.73 | 0.84 -> 1.31 | 2.27 |
    | t20a lit (fade 12 cm) | 0.63..0.84 | 0.64 -> 0.75 -> 0.86 -> 1.26 | 2.11 |

    The step lives in the albedo (white light and normal-off keep it): the t10 fade
    (`seam_fade --other '*' --cm 6`) ramps a 2.5x grain ratio over 6 cm. t20a = t19c +
    `seam_fade --other '*' --cm 12` on `forearm_hand_L-1` and `forearm_hand_R-1` (153,715 /
    153,714 texels). Counterweight: `closeup_L` (hand and distal forearm) centre band RMS 2.60 ->
    2.59. MY GRADE (1:1 x 1500..2300, y 1000..1600): t19c shows the speckle starting at mid-crop;
    t20a fades it in over the full crop with no line. t20a is the current skin.
*   Body pore density (2026-11-21, $0). `redit/final-t20a` (8 views, lit, 128 spp) surveyed at 1:1.
    The wrist line in `closeup_palmL` is a 1-3 L step wandering x 1076..1117: a wrist crease, left.
    The grazing-lit forearm rim shows pits as clustered crater rings. Body pores used the facial
    0.5 mm lattice (~400 per cm2); the highest measured follicle density is the forehead at 292
    per cm2, the calf the lowest (Otberg 2004, J Invest Dermatol 122:14; full table not reached,
    two copies returned 403). New opt-in: `pore_map.py` writes `pore-body.png` (body weight,
    0 on the face); `render_skin --pore-body-spacing <mm>` blends a sparse lattice there with the
    pit size in mm kept. Skin `redit/skins/t21a` = t20a + pore-body.png (pore-map.png identical).
    Probes `redit/bodypore-probe/bs{0,1.0,2.0}` (64 spp; pits = high-pass minima below -2):

    | window | bs 0 | bs 1.0 | bs 2.0 |
    |---|---|---|---|
    | palmL forearm rim x 0..700, y 1420..1570: pits / tile CV | 1908 / 0.26 | 734 / 0.26 | 510 / 0.33 |
    | closeup_L dorsum x 900..1120: pits / hp RMS | 825 / 1.06 | 147 / 0.60 | 28 / 0.48 |
    | closeup_L H3 island x 1200..1450: pits / hp RMS | 867 / 2.21 | 503 / 2.09 | 426 / 2.07 |
    | legs knee x 1500..2100, y 700..1300: pits | 381 | 339 | 326 |

    MY GRADE (1:1 `redit/bodypore-probe/c-bodypore-forearm.png`, `c-bp-L3.png`; metric `pitstats.py` there): sparser pits remove the crater
    clusters on the forearm rim, but the dorsum goes waxy and the edge of the H3 island (streaky
    albedo) becomes a visible texture step; the dense lattice was the only fine texture off the
    islands. Not adopted; default stays 0. Next: a body microrelief (furrow network) in the pore
    shader so the follicle lattice can thin without losing fine texture.
*   Body microrelief, Voronoi furrows (2026-11-21, $0). Sources: adult volar forearm ~1.0 closed
    polygon per mm2, children 3.1 (Trojahn 2015, Skin Res Technol, DOI 10.1111/srt.12158); primary
    lines 30-100 um deep, secondary 5-40 um (PMC9838641). `render_skin --furrow <mm>` adds two
    4D Voronoi edge lattices (primary cell, secondary at half) to the body branch, MIN with the
    sparse pits; constants FURROW_PRIMARY / FURROW_SECONDARY (half-width mm, depth in 60 um units).
    Probes in `redit/bodypore-probe/` (64 spp, skin t21a); hp RMS dorsum / island (closeup_L):

    | probe | furrow (half-width, depth) | dorsum | island | ratio |
    |---|---|---|---|---|
    | bs0 | off | 1.06 | 2.21 | 0.48 |
    | bs1.0-f1 | 0.04 / 0.8, 0.025 / 0.3 | 1.74 | 2.57 | 0.68 |
    | bs2.0-f1 | same | 1.73 | 2.57 | 0.67 |
    | bs2.0-f1w | 0.08 / 0.6, 0.05 / 0.25 | 1.18 | 2.25 | 0.52 |

    The pit counter counts furrow intersections, so the rim pit numbers do not apply with furrows on.
    closeup_face bs2.0-f1w vs final-t20a (64 vs 128 spp): mean |diff| 0.52, p99 4.
    MY GRADE (1:1 `c-furrow-L3.png`, `c-furrow-L3w.png`, `c-furrow-forearm.png`,
    `c-furrow-forearm-w.png`): narrow furrows read as a dark crackle net on the dorsum and on the
    grazing rim; wide furrows go faint frontally and still tile the grazing rim like leather. Closed
    isotropic cells with uniform walls do not read as skin. Not adopted; --furrow defaults 0.
    Real primary lines are long, near-straight, in two or three dominant directions forming
    rhomboids; the next form is oriented line sets, not Voronoi cells.
*   Replayable recipe, second humanoid (2026-11-21, $0). `redit_chain.py` gains the six procedural
    ops (eyelid_clean, pore_map, face_sheen, canthus, crease_clean, normal_lowband; flags as keys,
    canthus params and sclera inline) and `--check <skin>` (exit 1 on any map difference).
    `redit/chain-t20a.json` (t10 -> t20a, 8 steps) rebuilds `skins/t20a` with 0 differing maps.
    `replay.py` replays every entry in `replays.json` and diffs it; architecture rule A4 fails when
    a texture op has no chain op (planted: dropping normal_lowband fails A4).
    Second humanoid: Robert (`reference_cast/robert_reference/run1`; phenotype from
    `robert_reference.anny_manifest.json`: male, 52, BMI 26, warm_medium; toneLab = reference-set
    warm_medium token). Base library was 0 male of 23 skins; now 58 skins from skins01 + skins02 +
    MakeHuman system assets (CC0 packs already cached), 20 male live. `rank_bases` prefers the age
    band (young < 30, middleage < 60, old) after sex, and drops skins with face mirror asymmetry
    (p99 mirror-vertex dE) above median + 6 MAD of the library: `mindfront_aksel_skin` 52.1 (painted
    bruise, scars; the first pick), next live 12.8, median 6.6. Plans may pin `basePick`; Tara's
    run3/run6 now pin `onlytheghosts_middle_aged_eurasian_female`. Robert's pick:
    `middleage_caucasian_male` (dE 13.3). Recipe = full_skin_maps + lip_detail (t10 params) + the
    t20a chain, from his control skin; texels changed per step: eyelid_clean 89,391 albedo,
    face_sheen 1,897,660 roughness, canthus 3,481 albedo, crease_clean 0 (no pigment line),
    normal_lowband 2,294,192 normal, seam_fade normal/roughness only (no H3 detail).
    Render `robert_reference/run1/renders/recipe-v2` (control | recipe, 64 spp). Under-eye band RMS
    (2 - 8 px): R 1.53 -> 1.07, L 1.94 -> 1.43; forehead 0.96 -> 1.02. MY GRADE (1:1
    `c1x-eyes.png`): painted dark upper-lid line removed, canthi pink, no artefact; lower-lid lines
    softened, which reads younger than 52: eyelid_clean's crease 0.4 was set for a 34-year-old.
    A lid/cheek crease-band ratio does not separate the two faces (Tara t10 1.076, Robert 1.056), and
    `coverage.png` covers 24% of Tara's lid zone, so neither can gate the crease cut. `recipe.py` now
    writes an actor's chain from plan + source: h3 keeps crease 0.4 (output equals the recorded
    t20a chain), cc0 uses crease 1.0 (paint cleanup only). Robert `renders/recipe-v3` under-eye RMS
    R/L: control 1.53/1.94, crease 0.4 1.07/1.43, crease 1.0 1.23/1.62. MY GRADE (1:1
    `c1x-eyes-3.png`): painted upper-lid line still removed, lower-lid lines kept partly; the rest
    of the loss is the inpaint and re-derived normal. replays.json: Tara t20a and Robert `skins/recipe`
    both replay with 0 differing maps (~60 s each).

### Phenotype-driven recipe parameters (Robert run1, 2026-11-21, $0)

recipe.py derives face_sheen and pore_map parameters from plan sex and phenotype age; Tara
(female, 34) maps to the identity, so her chain is unchanged.

| function | source | Robert (male, 52) |
|---|---|---|
| sebum: male 84/49 of female, flat with age; female 1.0 to 45, 0.6 at 65 | Luebberding 2013 (n=300); post-menopause decline (Pochi 1979, reviews); female curve shape inferred | 1.71 |
| face_sheen --offset = -0.04 x log2(sebum) on every zone target | scale inferred | -0.031 |
| pore_map --coarse = 1 + 0.3 x ramp(age 35..45) | Lee 2018 (n=434): enlarged-pore count rises 30s to 40s, no sex difference; magnitude inferred | 1.3 |
| pore_map --radius male 1.05 | Roh 2006 (n=60): size tracks sebum and sex | 1.05 |

First pass scaled depth and radius together by 1.155: forehead high-pass relief 2.87 -> 3.71, MY
GRADE pebbled at 1:1, rejected. Split version (`renders/phenotype-v2`, closeup_face lit, 128 spp):
high-pass relief forehead 2.87 -> 3.46, nose 2.47 -> 2.55, cheek 3.89 -> 3.98; p99 L forehead
157.3 -> 161.3, nose 147.7 -> 150.0; region means unchanged (within 0.3). MY GRADE (1:1
`crop1x-*.png`): nose and cheek slightly sheenier with near-equal pores; forehead coarse pits read as
raised discs under the key light, present in the recipe skin and amplified by coarse x1.3.
`chain-phenotype.json` -> `skins/phenotype` registered in replays.json; all three replays 0 diffs.

### Pore cavity term (2026-11-21, $0)

The raised-disc read on Robert's forehead is not an inverted pit. The mean high-pass profile around
1194 forehead pit minima (`renders/phenotype-v2`) has a dark core on the key-light side and a bright
crescent opposite, which is correct for a bowl. The crescent is 0.56 of the core: the bump has no
self-occlusion, and real pores image as dark openings. New render_skin `--pore-cavity c`: albedo x
(1 + c x h), h = -1 at a pit centre.

| skin, region | c | core | crest | crest/core |
|---|---|---|---|---|
| Robert forehead | 0 / 0.15 / 0.30 | -8.8 / -11.0 / -14.2 | 4.9 / 4.5 / 4.4 | 0.56 / 0.41 / 0.31 |
| Robert nose | 0 / 0.15 / 0.30 | -7.6 / -8.6 / -10.1 | 1.7 / 1.2 / 1.1 | 0.23 / 0.14 / 0.11 |
| Tara t20a forehead | 0 / 0.15 | -6.9 / -8.2 | 2.9 / 2.4 | 0.42 / 0.29 |
| Tara t20a nose | 0 / 0.15 | -7.2 / -8.6 | 2.0 / 1.3 | 0.28 / 0.15 |

Region means drop 0.4 to 1.0. MY GRADE (1:1 crops in `renders/cavity-probe`,
`redit/cavity-probe-t20a`): 0.30 reads as recessed pits on the forehead but speckles the nose
sidewall; 0.15 weakens the bubble read on Robert and gives Tara's nose clearer openings with no
speckle. Adopted 0.15 in evolve.render. render_skin default stays 0, so earlier renders reproduce.

## Round 3 evidence

Evidence this round is planned from (run3 = round 1 A/B with the fixed
normal, run4 = route D; columns from `gates.json`):

| measure | A (run3) | B (run3) | D (run4) |
|---|---|---|---|
| candidates passing applied gates | 1 of 20 | 1 of 20 | 0 of 12 |
| face registration, best / bound | 12.1 / 5.24 | 24.4 / 5.24 | 64 / 5.24 |
| face invention, best / bound | 69 / 16.2 | 153 / 16.2 | 90 / 16.2 |
| forearm_hand_L-1 invention, best | 27 (pass) | 4 (pass) | 74 |
| paints black outside the island | no | no | every candidate |

*   Route D's added references (exemplar and target turnarounds) raised
    invention on every unit it shares with A. Round 3 drops them.
*   Run2 grade sheet, route A face: 2 of 4 candidates came back rotated
    upright (registration 64), 2 of 4 drew the guide's red and blue lines
    into the skin. Route D drew the lines in 3 of 4 face candidates. The
    hm08 face island lies with the top of the head pointing left.
*   The route A material line says "photographic albedo". All three routes
    returned 3D-shaded photographic faces.
*   Detail gain (new measure, below) on the 52 candidates of run3 and run4:
    2.5..8.0. Base round trip 1.0, alt-CC0 0.87..1.60. The two passing
    forearm picks have the two lowest forearm gains (2.55, 3.34). H3 adds
    detail; the failures are where and how much.

## Implementation notes

*   mise tried to install `pipx:vulture` on this machine and failed; stages run
    with `MISE_EXEC_AUTO_INSTALL=false`.
*   skimage's float64 Lab path on a 4096² atlas exhausted memory; replaced by
    float32 reimplementations in `skinlib.py`.
*   An `(H,W,1) - (H,W)` broadcast in the composite built a 4096³ array and
    was killed (exit 137); masks are single-channel and broadcast explicitly.

## Body hair from the MPFB fur templates

Source: MakeHuman "Hair editor" asset pack (CC0 functional pack, Tomas Klecer), `fur.blend`, staged at `.openclinxr-local/provider-cache/haireditor/` (SOURCE.json). 14 region objects of geometry-node curves on the hm08 UV; the template density socket (Set Hair Curve Profile `Socket_0`) runs 0.2-0.3. Blender 5.3 reads modifier inputs as `mod.properties.inputs.<identifier>.value`.

render_skin `--fur auto|region=density,...` and `--fur-length` load the regions, set `curves.surface` to the basemesh (rest position on), colour from phenotype `hair_color`, and cut curve points inside the underwear bands (`fur_cut`, same bands as `underwear()`). recipe.fur(sex, age): male forearms 0.3, hands 0.06, arms 0.2, lower_legs 0.3, thighs 0.2, chest 0.3, belly 0.2, back 0.15 x clamp((age-40)/20); female forearms 0.1. Tara renders are unchanged (evolve.render passes no --fur).

Harness: on Metal, closeup_uarmL with fur hung at 0% CPU in `ShaderCache::load_kernel` (killed at 19 min). Reproduced alone (killed at 300 s). Same view without fur: 24 s. kernel_optimization_level OFF: still hung at 300 s. CPU: 30 s. render_skin now forces CPU whenever --fur.

Robert probe, 32 spp lit (renders/fur-probe, fur-probe2). MY GRADE: legs read as adult male leg hair at quarter scale; briefs clean after fur_cut; upper arm sparse, acceptable. Hand at hands 0.15: dense curly arcs shingle the dorsum at 1:1, fingers covered to the tips. At 0.06 the dorsum is lighter; distal finger hair remains (real terminal hair stops at the proximal phalanx). Not yet run: 128 spp, face/chest views, a female actor.

## Render watchdog

blender_run.py is the only launcher (architecture rule A5; a planted module naming the binary fails it). It kills a render that gains < 1 s CPU in 90 s (`stall`, exit 3), and also reports `budget` 4, `script_error` 5 (traceback, Blender exits 0) and `exit_nonzero` 6. `--ledger` appends one JSONL record per run. evolve.render and target_fit.render call it. Fixtures (stall 15 s): sleep script killed at 15.1 s as stall; 25 s CPU loop ok at 30.1 s; planted raise gives script_error at 5.0 s. Real GPU render, Robert 128 spp, 3 views: ok in 65.4 s with no false kill.

## Body hair, round 2 (finger cut, densities, female style)

Finger cut: `finger_mask` builds an edge mesh along the posed finger*-2 and finger*-3 bones; `fur_cut` deletes points within 12 mm of it (Geometry Proximity, edges). MY GRADE `fur-probe3`: fingers bare past the proximal phalanx; a few loose strands beside the ring finger.
Robert 128 spp (`renders/fur-v1`, 5 views, CPU 263.8 s): face clean, legs and arms read adult male; chest 0.3 / belly 0.2 cover the torso in uniform dark clumps. `fur-v2` at chest 0.15 / belly 0.12: lighter, adopted; distribution is still uniform with no sternal/midline concentration (open).
Tara (`run6/redit/fur-female`): face with vs without fur, both CPU 32 spp: mean |diff| 0.005, p99 0. Forearms 0.1 with the male strand read coarse and dark. recipe.fur_style(sex): female length x0.5, radius 50 um, colour 50% toward 0.45 grey. MY GRADE `fur2`: fine, short, light; adopted.

## Oriented-line microrelief (item 16, first form)

`render_skin --furrow-lines <mm>`: three line sets in object space (LINE_SETS: two at +-30 deg to world X, one circumferential at half depth), noise-wobbled and depth-varied, MIN with the sparse body pits. Tara t21a, bs 1.0, 64 spp, closeup_L windows x 900..1120 / 1200..1450, y 1100..1400 (reproduce bs0 1.06 / 2.21):

| probe | dorsum hp RMS | island hp RMS | ratio |
|---|---|---|---|
| bs1.0-l1.0 | 1.67 | 2.48 | 0.67 |
| bs1.0-l0.7 | 1.67 | 2.52 | 0.66 |

MY GRADE (1:1 dorsum crops): a regular diamond net at both spacings. Fails the bar (ratio >= 0.85, no tile). Second relief form failed after the Voronoi furrows; --furrow-lines defaults 0. The island's high-pass energy is its blotchy H3 albedo, so the bar may be asking the dorsum to copy an albedo defect.

## Trunk hair midline concentration

`fur_midline` (GN, curve domain) keeps each chest/belly curve with probability floor + (1 - floor) exp(-(x/sigma)^2), x = curve mean x; MIDLINE chest (0.07 m, 0.2), belly (0.035 m, 0.1). Template density deletes guide curves upstream (Set Hair Curve Profile: random > Density, curve domain), so the template places few strands at the sternum: chest curves by |x| bin (0-3, 3-6, 6-10, 10-15, >15 cm) 208 / 272 / 522 / 904 / 1214. With the group at chest 0.15: 203 / 200 / 240 / 243 / 294, which renders nearly bare (fur-v3). Recipe raised to chest 0.4 / belly 0.3 with the group thinning the sides. MY GRADE `fur-v4` (64 spp front): sternal band to the navel, upper chest across, flanks thin; adopted.

## Hand island albedo low-pass (item 16b, premise test)

The closeup_L "island" window (x 1200..1450) is the hand dorsum, island `forearm_hand_{L,R}-0` (projected H3 close-up, 542,883 texels). At 1:1 it carries texel-scale reddish streaks and a hard edge at the wrist. Probe skins from t21a, Lab albedo band gauss(0) - gauss(s_hi) texels scaled by keep inside the island mask (3-texel feather), normal/roughness re-derived there. `redit/island-probe/closeup` (closeup_L, lit, 64 spp; `pitstats.py` windows y 1100..1400):

| skin | band, keep | wrist x 900..1120 hp RMS | dorsum x 1200..1450 hp RMS | ratio |
|---|---|---|---|---|
| t21a | none | 1.31 | 2.34 | 0.56 |
| t22p-fine | 0..3 texels, 0.25 | 1.28 | 1.33 | 0.96 |
| t22p-full | sigma-12 detail band swapped for the base's | 1.28 | 1.23 | 1.04 |

t21a reproduces 1.06 / 2.21 from bs0 only roughly (pore cavity 0.15 added since). MY GRADE (`c-island-L.png` 1:1, `c-island-hand.png` half scale): t22p-fine removes the streaks and the wrist edge and keeps the veins, knuckle creases and the thenar mark; t22p-full goes waxy, with the veins and knuckle wrinkles gone. The microrelief bar was measuring the island's albedo noise. New op `island_lowpass.py` (keep 0.25, s_hi 3) appended to `redit/chain-t22a.json` (t20a chain + island_lowpass); `skins/t22a` built by the chain equals t22p-fine bit-exact; replays.json 4 ok; architecture 6 OK. `recipe.chain` adds it for `source == "h3"` only.

### Body-pore sparsity on t22a (item 16c)

`redit/bodypore-t22a` (64 spp, lit). palmL rim window x 0..700, y 1420..1570; closeup_L wrist x 900..1120 / dorsum x 1200..1450, y 1100..1400:

| skin, body spacing | rim pits / CV | wrist hp RMS | dorsum hp RMS | ratio |
|---|---|---|---|---|
| t22a, 0 | 1961 / 0.25 | 1.28 | 1.33 | 0.96 |
| t22a, 1.0 | 744 / 0.26 | 0.62 | 0.81 | 0.77 |
| t22a, 2.0 | 516 / 0.33 | 0.41 | 0.69 | 0.59 |
| island 0..6 texels x 0.5, 1.0 (`s6b`) | | 0.63 | 1.15 | 0.55 |
| island 0..6 texels x 0.25, 1.0 (`s6b`) | | 0.62 | 0.73 | 0.85 |

MY GRADE (`c-rim.png`, `s6b/c-L.png`, `s6b/c-hand.png`): at 1.0 mm the rim crater clusters become scattered single pits. On closeup_L the dense lattice was masking coarser island blotches, which show at 1.0 along with a faint wrist edge. Island 0..6 x 0.25 removes the blotches and the edge but fades the dorsal veins and knuckle creases toward the waxy t22p-full. 0..6 x 0.5 brings the streaks back. Not adopted: island_lowpass stays 0..3 x 0.25 and body spacing stays 0. The residual island streaks run along one direction (wrist-to-knuckle in the render), the veins do not. Next form: an oriented filter that attenuates that direction only.

Fix: `render_skin` reused the first skin's `pore-body.png` for every later skin in a multi-skin run (Blender image reuse by name); the stray-image guard stopped the run. `pore-body.png` joined the per-skin purge list; `s6b` rendered both skins in one run, and s6k0.25 matches its solo render (0.62 / 0.73).

### Oriented island filter (item 16d)

In UV, the forearm_hand_L-0 dorsum has no single streak direction: the 3..12 texel band has structure-tensor coherence 0.20. The 0..12 band image shows fine concentric ripples (period ~5 texels) running across the tendons, which fan out from the wrist. `island_lowpass.py --orient S` computes the local vein direction from the 4..16 band (tensor sigma 10, mean coherence 0.48 L / 0.50 R) and smooths the 0..4 band along it with a Gaussian of S texels.

UV, eroded L dorsum (L* RMS):

| skin | 0..4 band | 4..16 band |
|---|---|---|
| t22a | 0.594 | 1.208 |
| o2 | 0.533 | 1.205 |
| o4 | 0.493 | 1.198 |

`redit/bodypore-t22a/orient` (64 spp, lit, body spacing 1.0; same windows as item 16c):

| skin | wrist hp RMS | dorsum hp RMS | ratio | palmL rim pits / CV |
|---|---|---|---|---|
| t22a | 0.62 | 0.81 | 0.77 | 744 / 0.26 |
| o2 | 0.62 | 0.65 | 0.95 | 740 / 0.26 |
| o4 | 0.62 | 0.61 | 1.02 | 741 / 0.26 |

MY GRADE (`orient/c-hand-half.png`, `orient/c-L-1x.png`): o2 and o4 remove the fine crosswise striations near the wrist. Veins and knuckle creases stay at half scale; o4 is slightly softer. Adopted o2: `redit/chain-t22b.json` = t22a + `island_lowpass --keep 1.0 --orient 2` -> `skins/t22b`, and `evolve.render` now passes `--pore-body-spacing 1.0`. Replays: 5 ok; architecture: 6 OK. A coarser pink mottling (4..16 band) remains on the dorsum in all three skins.

### Final views of t22b (item 16e)

`redit/final-t22b`: 8 close views, lit, 128 spp, evolve flags (adds `--pore-cavity 0.15` and `--pore-body-spacing 1.0` over `final-t20a`). 0 Tracebacks. Per-view mean |diff| vs `final-t20a` (8-bit): face 0.31, 34L 0.32, 34R 0.34, neck 0.64, closeup_L 0.32, palmL 0.26, uarmL 0.18, legs 0.07.

MY GRADE, 1:1:
- Face: pores slightly deeper on cheek and nose; this is the pore-cavity term (item 18c), absent from `final-t20a`. No other change.
- Neck/trapezius (crop x 1800..2400, y 1000..1600): the dense white pit lattice under the Rim sun is gone. The worm-like lumps are now the dominant read.
- Hand dorsum: island mottling softer; the coarse pink 4..16 band and a faint vertical island edge remain.
- 34L, 34R, palm, upper arm, legs at quarter scale: no new defect.

Neck band L* RMS on a common mask (54,972 px):

| render | 0.7..1.5 px | 1.5..8 px | 8..30 px |
|---|---|---|---|
| t20a | 1.49 | 1.12 | 2.98 |
| t22b | 0.50 | 0.85 | 3.05 |

The low band does not change, so the lumps were already present and the pits had been masking them.

### Trapezius lumps: 8-bit terracing of the smoothed normal band (item 16f)

`redit/p16f-*`, closeup_neck, lit, 64 spp, $0. L* band RMS on crop x 1800..2400, y 1000..1600; "skin" = all non-background pixels (151k px), "rim" = skin with chroma < 20 (the near-neutral band under the Rim sun, ~40k px).

| render | skin 1.5..8 px | rim 0.7..1.5 px | rim 1.5..8 px | rim 8..30 px |
|---|---|---|---|---|
| t22b, normal map strength 0 | 0.70 | 0.43 | 0.42 | 1.54 |
| t22b, normal map 0.8 (as shipped) | 0.83 | 0.46 | 0.68 | 1.61 |
| t22b + lowband keep 0, 8-bit | 0.74 | 0.43 | 0.56 | 1.72 |
| same, plus zone-weighted 6..16 texel band x 0.25 or x 0 | 0.74 | 0.43 | 0.56 | 1.72 |
| t22b + lowband keep 0, 16-bit normal.png | 0.70 | 0.43 | 0.45 | 1.58 |
| t22c-k25 (lowband last, keep 0.25, 16-bit) | 0.89 | 0.47 | 0.78 | 1.63 |
| t22c (lowband last, keep 0, gain 4, 16-bit) | 0.71 | 0.43 | 0.49 | 1.61 |

- The lumps are normal-map relief: they vanish at strength 0 and do not show under white light (rim 1.5..8 px 0.23 at both strengths). They sit in the 1.5..8 px band; the 8..30 px figure in item 16e was the rim-to-shadow gradient.
- All 23 visible body vertices in the crop are inside the lowband zone (field 0.7..1.0 at their UVs). Above 6 texels the zone's normal map is empty (6..16 band edits change no texel by more than 1/255).
- The residual after keep 0 is 8-bit rounding: the smoothed map steps in 1/255 increments, which terrace under grazing light. A 16-bit normal.png removes it.
- `normal_lowband.py` gains `--gain`, `--weighted` (zone-only blur) and `--bits16`; `redit_chain.py` passes boolean keys as bare flags. `island_lowpass` rewrites normal.png at 8 bit, so the step moves to the end of the chain: `redit/chain-t22c.json` = t22b's steps with `normal_lowband {keep 0, gain 4, bits16}` last, built as `skins/t22c`. Albedo and roughness are identical to t22b; outside the zone normal.png differs by at most 0.0022 (z recomputed). `recipe.py` emits the same last step for H3 sources.
- Face counterweight, closeup_face 64 spp t22b vs t22c: mean |diff| 0.008, 3 px > 8 (bottom rows, neck). Neck-front pores kept (rim 0.7..1.5 px 0.43 vs 0.46).
- MY GRADE (1:1, `p16f-6`): t22c's trapezius reads as smooth skin with shader pores, like strength 0; t22b and t22c-k25 show the worms. Replays: 6 ok (t22c added). Architecture: 6 OK.

### Hand dorsum pink mottling: chroma band cut (item 16g)

`redit/p16g/*`, closeup_L (and closeup_palmL for candidates), 64 spp, $0. Render windows as item 16c: wrist x 900..1120, dorsum x 1200..1450, y 1100..1400; L*/a* RMS of the 4..16 px band (Gaussian 4 minus 16).

| render | wrist L | dorsum L | wrist a* | dorsum a* |
|---|---|---|---|---|
| t22c lit | 0.26 | 0.44 | 0.21 | 0.36 |
| t22c white, Standard view | 0.28 | 0.56 | 0.24 | 0.38 |
| t22c lit, normal strength 0 | 0.25 | 0.42 | 0.21 | 0.35 |
| c48 lit | 0.26 | 0.45 | 0.21 | 0.32 |

- The mottling is albedo: white light keeps it and normal off removes 0.02.
- UV, eroded L dorsum vs forearm_hand_L-1 (L* / a* / b*, 4..16 texel band): hand 1.21 / 0.68 / 0.71, forearm 0.43 / 0.30 / 0.20. In the UV crop (`p16g/uv-hand-t22c-c48.png`) the a* part is a red reticular network over the extensor tendons; dorsal veins in real skin read blue-green, not red.
- The vertical edge at render x ~1120 is a texture-character change: column means step by 1.3 L* and 0.8 b* over 160 px (`edge.py`, scratchpad).
- `island_lowpass.py --chroma LO HI K` scales the a*/b* band gauss(LO) - gauss(HI) by K inside the -0 masks. c16 = 4 16 0.4, c48 = 4 48 0.4 (UV hand a* 4..16 0.68 -> 0.36, 16..48 0.66 -> 0.41).
- MY GRADE (`p16g/c-t22c-vs-c48.png`, 1:1): c48 removes the red network; tendon and vein streaks stay as L* relief; the island edge is softer but present. Palm counterweight (`p16g/c-palm-t22b-c48-half.png`): no visible change, rim pits 741 / CV 0.26 (t22b 748 / 0.27), skin mean Lab within 0.3.
- Adopted: `redit/chain-t22d.json` = t22c's steps with `island_lowpass {keep 1, chroma [4, 48, 0.4]}` before `normal_lowband` -> `skins/t22d` (466,251 albedo texels changed; identical to probe c48). `redit_chain.py` passes list values as multiple arguments. `recipe.py` H3 tail now emits the orient and chroma island steps; the Tara recipe's step list equals chain-t22d. Replays 7 ok; architecture 6 OK.
- `blender_run.py` classes an argparse failure inside Blender ("Blender: error:") as script_error; it had returned ok with 0 images saved.

## Hand island wrist edge (item 16h)

`seam_fade --unit forearm_hand_{L,R}-0 --other forearm_hand_{L,R}-1 --local` on t22d's step 09, then t22d's `normal_lowband`. 20 seam vertices per side. UV, eroded L hand, L* 4..16 band nearest the seam: t22d 0.77, 3 cm 0.48, 6 cm 0.44 (forearm 0.41, unfaded hand 0.90).

closeup_L lit, 64 spp, rows 1110..1380, L* gauss(2) - gauss(8) RMS by render column:

| x | 1110 | 1140 | 1170 | 1200 | 1260 | 1320 | 1380 | 1470 |
|---|---|---|---|---|---|---|---|---|
| t22d | 0.19 | 0.18 | 0.23 | 0.25 | 0.26 | 0.21 | 0.19 | 0.26 |
| 3 cm | 0.15 | 0.11 | 0.12 | 0.13 | 0.17 | 0.18 | 0.19 | 0.26 |
| 6 cm | 0.15 | 0.12 | 0.12 | 0.14 | 0.13 | 0.13 | 0.15 | 0.20 |

- 3 cm undershoots the forearm just past the seam; 6 cm ramps without a step.
- MY GRADE (`p16h/c-wrist-t22d-c3-c6.png`, `p16h/c-dorsum-t22d-c6.png`, 1:1): 6 cm removes the vertical edge at x ~1140 and the pink blotches beside it; tendon and vein relief from mid-dorsum to the knuckles unchanged. closeup_palmL mean |dLab| vs t22d 0.010; rim pits not recounted.
- `seam_fade.py --local` rewrites normal/roughness only where the fade acts and keeps the source's other files (as `--other '*'` does); `redit_chain.py` passes `"local": true`.
- Adopted: `redit/chain-t22e.json` = t22d's steps with the two wrist fades before `normal_lowband` -> `skins/t22e` (identical to probe c6). `recipe.py` H3 tail emits them.
- Not checked: right hand at render (fade applied, no closeup_R view rendered).

## Final views of t22e, hand dorsum network (item 16i)

`redit/final-t22e` (9 close views incl. closeup_R, 128 spp, 0 Tracebacks). Mean |dBGR| vs final-t20a: face 0.32, 34L 0.33, 34R 0.35, neck 0.69, uarmL 0.19, legs 0.07, L 0.37, palmL 0.28.
Right wrist: column 4..16 L RMS (closeup_R mirrored into closeup_L frame) ramps 0.15 -> 0.33 from x 1160 to 2360 with no step, same shape as the left. MY GRADE (`final-t22e` closeup_R crop 1250..2050 x 1000..1500, 1:1): no edge.

Remaining defect: a pink reticular network over the metacarpals on both hands. Render window knuckle x 1460..1810, y 1150..1450 (closeup_R mirrored), forearm x 400..700, y 1150..1350; 16..48 px band RMS L* / a* / b*. Probes `redit/p16i`, 64 spp:

| probe | step (hand -0 islands) | knuckle L | knuckle R | forearm |
|---|---|---|---|---|
| t22e | - | 0.67 / 0.45 / 0.46 | 0.67 / 0.47 / 0.46 | 0.26 / 0.16 / 0.16 |
| a | chroma 4..48 x0.2 (replaces t22d step) | 0.67 / 0.40 / 0.45 | 0.66 / 0.42 / 0.45 | |
| c | chroma 4..96 x0.2 | 0.67 / 0.40 / 0.45 | 0.66 / 0.41 / 0.45 | |
| g | L 16..96 x0.45 + chroma 4..96 x0.5 | 0.67 / 0.39 / 0.44 | 0.66 / 0.39 / 0.44 | |
| e | L 4..96 x0.45 + chroma 4..96 x0.5 | 0.50 / 0.31 / 0.34 | 0.48 / 0.33 / 0.33 | |
| f | L and chroma 4..96 flat | 0.39 / 0.21 / 0.26 | 0.36 / 0.21 / 0.24 | |

- The network lives in albedo L* at 4..16 texels (UV hand 1.21 vs forearm 0.43); chroma alone moves the render a* by 0.05. f shows the tendon fan comes from the normal map and mesh.
- e cut the palmar flexion creases too (UV palm 4..16 L* 1.19 -> 0.63; MY GRADE half scale palmL: creases gone). The hand is one UV island with two lobes; `island_lowpass.palm_mask` splits hand faces (finger/metacarpal/wrist weight > 0.5, v < 0.5) by k-means on UV centroid and takes as palm the lobe with fewer normals along the metacarpal block's thin axis (R axis mirrored from L). Graded on the t22e UV overlay: palm lobe carries the creases, dorsum lobe the tendon fan and red network; 102,434 texels per side.
- With the palm spared, the 4..96 band bled background texels across the dorsum lobe's UV border, which meets the palm in 3D: a light curve on palmL (+0.95 L* step at x ~1306). Normalised convolution inside the -0 masks: +0.60. Plus a 24-texel inward ramp from the island border: +0.25 (t22e at the same place -0.37). MY GRADE (`p16i/c-palm-t22e-i7-i8-1x-gain1.8.png`, 1:1, x1.8 gain): no line in i8.
- MY GRADE (`p16i/c-dorsum-t22e-i8-1x.png`, closeup_R 1:1): i8 removes most of the pink network over the metacarpals; tendon fan and knuckle relief kept. Knuckle 0.50 / 0.31 / 0.34 (L), 0.49 / 0.33 / 0.34 (R). UV palm 4..16 L* 1.20 (t22e 1.19).
- `island_lowpass.py --lum LO HI K --spare-palm --albedo-only`. Adopted: `redit/chain-t22f.json` = t22e's steps + `island_lowpass {keep 1, chroma [4, 96, 0.5], lum [4, 96, 0.45], spare_palm, albedo_only}` last -> `skins/t22f`; `recipe.py` H3 tail emits it; replays.json lists t22f.

## Perioral normal-map ridges (item 16j)

Survey of `redit/final-t22e` at 1:1: knees (closeup_legs) show darker knee pigmentation with patellar creases, read as anatomy and left. Neck keeps the known rim-sun trapezius highlight. Defect: a fan of crumpled ridges lateral to both mouth corners, strongest on the subject-left cheek in closeup_face and on the subject-right in closeup_face34L.

Probes `redit/p16j` (closeup_face, 64 spp, skin t22f): lit shows the ridges; `--normal-strength 0` removes them; `--light white` keeps faint brown diagonal lines (albedo, weaker). UV: the H3 normal map carries radial oriented ridges from the mouth corner on both cheek islands (`p16j/nrmx6-L+.png`, `nrmx6-R-.png`, x6 contrast); normal_lowband's body zone excludes face bones, so the face map was raw.

`normal_lowband.py --zone perioral`: crease_clean's cheek vertices (`crease_clean.zone_vertices`, now split from `zone`), vertex field 4 iterations x gain 2, gauss 8 texels, lips dilated 10 texels excluded. Normal band RMS inside field > 0.9 (UV boxes 3488,1780 and 3488,2158, 430 x 302):

| skin | L 1.5..8 | L 8..30 | R 1.5..8 | R 8..30 |
|---|---|---|---|---|
| t22f | 0.0120 | 0.0025 | 0.0131 | 0.0025 |
| t22g (band 0..16, keep 0) | 0.0012 | 0.0015 | 0.0013 | 0.0016 |

301,485 texels changed, 134 outside the field. keep 0.4 (probe d) left the ridges visible.
MY GRADE (`p16j/r2`, closeup_face and 34L, 1:1 and half scale): ridges gone on both sides, no field edge, pores (shader) and nasolabial fold shading unchanged. Faint brown diagonal albedo lines remain.
Adopted: `redit/chain-t22g.json` = t22f + `normal_lowband {zone perioral, s_hi 16, keep 0, gain 2, bits16, weighted}` last -> `skins/t22g`; reproduces probe c bit-exact; `recipe.py` H3 tail emits it; replays.json lists t22g.

## Cheek pigment lines (item 16k)

`p16j/white` (t22f, white light) shows brown diagonal albedo lines lateral to both mouth corners. crease_clean defaults (dmin 1.5, lmin 25) find 0 components on t22g; the earlier pass already removed the one line they catch.
Sweep on t22g albedo, lmin 25: dmin 1.0 -> 9 components (4 one cheek, 5 the other), 1476 texels; dmin 0.75 -> 10, 1805 texels. lmin 15 or 10 adds short components in the pore field. Overlay (`p16k/overlay.py`): both settings land on the visible arcs.
Probes `p16k/white` (closeup_face, 64 spp, white light). Render L* of changed pixels minus a 3..9 px ring around them:

| skin | subject-right line | subject-left line | face high-pass std R / L |
|---|---|---|---|
| t22g | -0.67 | -1.51 | 0.683 / 0.715 |
| k100 (dmin 1.0, dlo 0.67) | 0.01 | -0.65 | 0.682 / 0.714 |
| k075 (dmin 0.75, dlo 0.5) | 0.25 | -0.75 | 0.682 / 0.714 |

k075 overshoots on the right line (light halo). MY GRADE 1:1: k100 leaves a trace of both lines; pores unchanged.
crease_clean rewrote normal.png at 8 bits, which would undo the 16-bit normal from t22c. New flag `--albedo-only` copies normal.png unchanged.
Adopted: `redit/chain-t22h.json` = t22g + `crease_clean {dmin 1.0, lmin 25, dlo 0.67, albedo_only}` -> `skins/t22h`; normal.png byte-identical to t22g (16-bit), albedo identical to probe k100; `recipe.py` H3 tail emits it; replays.json lists t22h.
Replays 11/11 ok, architecture 6 OK. `redit/final-t22h` (128 spp, lit, closeup_face/34L/34R) MY GRADE 1:1: the residual line (-0.65) still reads as a faint pink diagonal lateral to the mouth corner in 34R (crop x 1500..2000, y 1750..2250). Forehead highlight (closeup_face x 700..1300, y 500..1000): pores read as pits with bright rims (same symptom as item 18c on Robert). Temple at grazing angle (x 1650..2050, y 700..1200): pores line up in vertical rows of short dashes.

## Temple pore rows at grazing angle (item 16l)

Probes `p16l/{w-p1,w-p0,w-n0,l-p0,l-n0}` (t22h, closeup_face, 64 spp). Windows in render px: graze x 1920..2040 y 700..1200, temple x 1660..1880 y 700..1200, forehead x 1100..1400 y 600..850, cheek x 700..950 y 1520..1760. Metrics on L* DoG (0.8..3 px): RMS, gx²/gy², pit count (5x5 local minima below -0.6); `p16l/measure.py`.

| probe | graze RMS | temple RMS | temple gx²/gy² | forehead gx²/gy² | forehead pits |
|---|---|---|---|---|---|
| lit, pores 1 | 1.288 | 0.796 | 2.51 | 2.05 | 1015 |
| lit, pores 0 | 0.380 | 0.147 | 1.95 | 0.89 | 0 |
| lit, normal map 0 | 1.268 | 0.792 | 2.52 | 2.09 | 1026 |
| white, pores 1 | 0.345 | 0.277 | 1.53 | 0.89 | 498 |

The rows come from the pore shader; the H3 normal map contributes nothing at the temple. The vertical elongation is lighting and foreshortening: the forehead shows it too under the side key (2.05) and not under white light (0.89). The temple sat in the generic `face` pore zone (depth 0.9, coarse 0.3, radius 0.9).
Source: follicle density and sebum output fall centre-to-lateral on the face (cyanoacrylate follicular biopsy, 12 women, forehead/cheek/chin/nose; https://pubmed.ncbi.nlm.nih.gov/7857840). A 1998 Korean study with the same method found the lowest follicle count on the lateral forehead (https://search.bvsalud.org/gim/resource/en/wpr-162757). No temple-specific measurement found; values graded.
New `pore_map.py --temple`: head texels above the lower lid line, |x| >= 5 cm, y < -3 cm (452 vertices), not already in another zone. Opt-in so older chains replay unchanged.

| skin (lit-t, 64 spp) | graze RMS | graze pits | temple RMS | forehead RMS / pits | cheek RMS / pits |
|---|---|---|---|---|---|
| t22h | 1.291 | 1582 | 0.796 | 0.671 / 1024 | 0.566 / 829 |
| temple 0.70/0.10/0.80 | 1.125 | 1548 | 0.766 | 0.671 / 1024 | 0.562 / 836 |
| temple 0.50/0.00/0.70 | 0.969 | 1442 | 0.738 | 0.671 / 1023 | 0.558 / 838 |

MY GRADE (`p16l/zoom3-graze.png`, 3x): 0.50/0.00/0.70 removes most of the pebbling in the grazing band; bright specks on the pit rims remain, and faint vertical albedo streaks (present with pores off) show through. The temple window is mostly lateral forehead, which keeps its zone.
Adopted: temple zone 0.50/0.00/0.70; `redit/chain-t22i.json` = t22h + `pore_map {temple}` -> `skins/t22i`; `recipe.py` emits `pore_map {temple}` for new actors; replays.json lists t22i.
Replays 12/12 ok, architecture 6 OK, docs:drift-check passed.

## Pit-rim specks, lateral forehead, second cheek pass (item 16m)

Probes `p16m/{base,r0,d05,s08,s15,lf45}` (closeup_face, lit, 64 spp); windows as 16l plus fhspeck x 700..1300 y 500..1000. Specks: 5x5 DoG local maxima above +2.5 L*; pits: minima below -0.6; `p16m/specks.py`.

| probe (t22i) | graze specks | fhspeck specks | forehead specks | forehead pits | forehead p99.9 |
|---|---|---|---|---|---|
| base | 431 | 77 | 46 | 1023 | 2.53 |
| `--pore-rough 0` | 409 | 159 | 85 | 1035 | 3.03 |
| `--pore-depth 0.5` | 56 | 0 | 0 | 741 | 1.50 |
| `--pore-spec-occl 0.8` | 383 | 20 | 8 | 1023 | 2.19 |
| `--pore-spec-occl 1.5` | 338 | 28 | 5 | 1022 | 2.07 |

PORE_ROUGH acts at the pit centre (h = -1) and is zero on the wall, so it is not the cause; removing it adds specks. Halving the bump depth removes the specks and 28% of the forehead pits. The specks are specular on the lit pit wall: Blender's bump has no self-shadowing. New `render_skin.py --pore-spec-occl k` scales Specular IOR Level by max(0, 1 + h k) inside a pit; `--pore-rough` and `--pore-depth` are probe knobs at their old defaults.
MY GRADE (`p16m/crop-spec.png`, 1:1): 0.8 shows forehead pits as recesses with no bright rim; 1.5 reads spotty. Adopted 0.8 as the evolve render default. Graze specks fall 11%; the silhouette band stays bright.

Lateral forehead: new `pore_map.py --temple-x 0.045` moves forehead texels beyond |x| 4.5 cm into the temple zone (temple 452 -> 502 vertices). Temple RMS 0.738 -> 0.643, graze 0.969 -> 0.804, forehead window 0.671 / 1023 -> 0.665 / 1030. MY GRADE (`p16m/crop-lf45.png`): no zone edge, fewer glints along the grazing temple.

Subject-left cheek line: `crease_clean` at dmin 1.0 on the cleaned albedo finds 0 lines; dmin 0.75 finds 1 (88 texels), a subject-right line low on the cheek (render x 861..893, y 2274..2309), line-minus-ring L* -0.61 -> -0.05, no halo. Subject-left mask from 16k: -0.66 before and after. MY GRADE (`p16m/crop-subjL.png`, white): diffuse nasolabial fold shading, no discrete line; left as anatomy.
Adopted: `redit/chain-t22j.json` = t22i with `crease_clean {dmin 0.75, lmin 25, dlo 0.67, albedo_only}` and `pore_map {temple, temple_x 0.045}` last -> `skins/t22j` (maps equal to the probe skin); `recipe.py` emits both; replays.json lists t22j.
Replays 13/13 ok (serial 1271 s; `replay.py --jobs 6` 338 s), architecture 6 OK.

## Temple silhouette glints, glabella, render region (item 16n)

Probes `p16n/*` on t22j (closeup_face, 64 spp, `--pore-spec-occl 0.8`). `p16n/specks.py` masks out the background and a 10 px silhouette band; "big" = 5x5 DoG maxima above +2.5 L*. Windows: tglint x 1900..2050 y 0..700, forehead x 1100..1400 y 600..850, fhspeck x 700..1300 y 500..1000.

| probe (t22j, lit) | tglint big | tglint pits | forehead big | forehead pits | fhspeck pits |
|---|---|---|---|---|---|
| base | 236 | 645 | 8 | 1031 | 4132 |
| `--pore-spec-occl 1.5` | 217 | 630 | 5 | 1032 | |
| `--pores 0` | 0 | 48 | 0 | 0 | |
| `--normal-strength 0` | 233 | 652 | 11 | 1025 | |
| `--pore-graze 0.5` | 100 | 503 | 8 | 1031 | 4124 |
| `--pore-graze 0.7` | 16 | 421 | 8 | 1031 | 4031 |

The temple glints come from the pore bump; the H3 normal map and pit specular are not the source. Blender's bump has no masking, so a pit seen at grazing view still shows its lit far wall. New `render_skin.py --pore-graze k` multiplies the bump strength by clamp(N.V / k, 0, 1). MY GRADE (`p16n/crop-tglint-f07.png`, 1:1): thinner speck band along the temple, a few specks remain low in the window. Adopted 0.7 as the evolve default.

Glabella (b): 12x high-pass crops `p16n/crop-glab-hp-{wp0,p0,base}.png` (x 1000..1400, y 550..900) show no vertical streaks under white or lit light; not reproduced in t22j.

Render region: new `render_skin.py --region X0 Y0 X1 Y1` sets the Cycles border, image kept full size. 250x1250 px region: render 2.6 s vs 19 s full frame, probe wall time 5 s vs 25 s; inside the tglint window max difference 2/255 against the full render. `evolve.py` now renders only its score boxes plus 32 px (624x1044 px, 10% of the frame).
Final `p16n/final` (128 spp, closeup_face/34L/34R, render 22.0/23.1/20.6 s) against `final-t22j`: tglint big 230 -> 22, graze big 288 -> 18, forehead 8 / 1032 pits unchanged, fhspeck pits 4149 -> 4048. MY GRADE (`p16n/cmp-34L-small.png`, 1/4 scale only): 34L reads the same; scalp grain near the top silhouette slightly softer.

## Temple silhouette facets: render subdivision 2 (item 16o)

Probes `p16o/*` on t22j (closeup_face, lit, 64 spp, evolve flags). `p16o/outline3.py` traces the right silhouette (x 1850..2100, y 200..750) and, per row, takes the slope after minus the slope before (20-row fits), minus its 61-row running mean; a facet corner is a spike in that excess.

| probe | slope-jump excess max | p95 | std | render s (full frame) |
|---|---|---|---|---|
| `--subdiv 1` region | 0.137 | 0.090 | 0.043 | |
| `--subdiv 2` region | 0.065 | 0.053 | 0.032 | |
| `--subdiv 1` full | 0.135 | 0.093 | 0.043 | 16.2 |
| `--subdiv 2` full | 0.071 | 0.053 | 0.031 | 16.8 |

Full-frame difference subdiv 1 vs 2: mean 0.41/255, p99 5.0; changed pixels lie on the scalp/ear silhouettes and the scalp highlight band, face interior unchanged. MY GRADE (`p16o/cmp-s1-s2.png` 2x, `p16o/cmp-scalp-ear.png` 1:1): subdiv 1 shows three straight segments with corners along the temple, subdiv 2 a continuous curve with a faint corner left near y 420; the helix top loses its notch. Robert fur front (`robert_reference/run1/renders/p16o-fur-s{1,2}`, `--fur auto`): strands attach the same, mean diff 0.22, render 24.7 vs 25.3 s. `render_skin.py --subdiv` default 1 -> 2.

## Mouth-corner ripple fan: vermilion-only lip exclusion (item 16s)

Survey of final-t22j-s2 at 1:1 (`redit/p16r/`) found a crumpled ripple fan below and lateral to both mouth corners. 64 spp `--region` probes on closeup_face 1440..1860 x 1840..2210 (`redit/p16s/probe.sh`, `measure.py`: DoG 1.5..6 px L std; LOW box 1565..1650 x 2020..2140 excludes the commissure, CTL box is cheek):

| render | LOW | CTL |
|---|---|---|
| lit, pores 0 (t22j) | 1.58 | 0.44 |
| lit, pores 0, normal map 0 | 0.82 | 0.44 |
| lit, pores 0, lip-detail 0 | 1.58 (fan 2.14) | 0.44 |
| t22j + perioral pass, lip margin 1 texel | 1.36 | 0.44 |
| normal flattened inside the perioral field | 1.31 | 0.44 |
| t22j + perioral pass, `--vermilion` (t22k) | 0.82 | 0.44 |

Cause: normal_lowband `--zone perioral` excluded `regions/lips.png` dilated 21 texels, and lips.png is 87% perioral skin (vermilion = lip-fields.png R > 0.5 holds 11,272 of its 86,024 texels). The commissure-adjacent skin texels (UV ~3780..3890 x 1860..2000) carry lips = 255, R = 0, so the H3 normal ripple there was never low-banded. Raising s_hi to 32 or 64 changed nothing (1.95, 1.96). New flag `normal_lowband --vermilion` excludes only R > 0.5; lip margin stays 21.

With pores, lit: LOW 1.84 -> 1.34. Mouth window 900..2200 x 1500..2400 mean |diff| 0.233/255, lip centre 0.165. MY GRADE (`p16s/mouth-ab.png` 1:1): fan gone at both corners, vermilion wrinkles and the commissure crease unchanged, upper-lip skin crumple above the subject-left upper lip also smoother. Chain `redit/chain-t22k.json` -> `skins/t22k` (map-identical to the probe skin), replay ok; recipe.py appends the step.

## Inner canthus: detached caruncle blob on the upper fold (item 16t)

Survey of final-t22k: forehead pits are 2.6 chroma above their ring at 3.4 L darker (`redit/p16t/pits.py`, 1599 pits in 1000..1400 x 650..1000), the same with `--pore-cavity 0` (+2.9), so no change there. The open canthus hypothesis "upper-rim pink line at the subject-right tip" was measured with `--region` probes on closeup_face 960..1240 x 1200..1410 (`p16t/probe_canthus.sh`, `cstat.py`: streak box vs skin box, Lab):

| skin | light | streak a* minus skin a* |
|---|---|---|
| t15c (before canthus.py) | white | +1.7 |
| t16a (first canthus) | white | +4.3 |
| t22k | white | +4.2 |
| t22k | lit | +3.7 |
| t22l (`caruncle_smax` 3.6) | white | +2.7 |
| t22l | lit | +2.4 |

`canthus.py --debug` shows the streak is the caruncle zone: per eye the zone splits into components, and one of them (25 and 29 texels) lies at hull distance s 3.95..5.30 mm, u -13.3 mm, about 3 mm medial of the aperture end on the upper-fold skin. The kept components reach s 3.38 at most. The zone allowed s < 6.0. New gene `caruncle_smax` (default 6.0, unchanged for old chains); recipe CANTHUS sets 3.6. MY GRADE (`p16t/canthus-strip.png`, 3x): the pink arc medial of the subject-right canthus is gone; the caruncle itself is unchanged. The subject-left blob existed too but sat in shadow. Chain `redit/chain-t22l.json` -> `skins/t22l`.

Replays after the canthus.py change: 15/15 ok (462 s, `--jobs 6`). final-t22l (128 spp, 97.5 s) differs from final-t22k by 0.001..0.002/255 mean on face, 34L, 34R.

The lower-rim pale sliver under the subject-right caruncle is specular only (`p16t/sliver.py`, peak-row L excess: lit +4.6, white +0.4, normal map 0 +5.1): wet margin / tear-meniscus highlight, left as anatomy.

## Lateral canthal painted shadow (item 16w)

closeup_face34L showed a dark red diagonal lateral to the subject-left lateral canthus. `--region` probes 740..960 x 1220..1390 (`redit/p16w/probe.sh`, `line.py`: line box 845..890 x 1300..1322 vs skin box 1262..1282, Lab):

| skin | light | dL | da |
|---|---|---|---|
| t10 (before eyelid_clean) | white | -12.6 | +5.9 |
| t11e / t15c / t22l | white | -7.6 | +4.9 |
| t22l | lit | -6.2 | +1.1 |
| t22l, normal map 0 / pores 0 | lit | -5.8 / -6.3 | +1.1 |
| second eyelid_clean pass, crease 1.0, band 6 mm, chroma 0.4 | white | -7.7 | +3.7 |
| crease 0.6, band 6 mm, chroma 0.4 | white | -5.0 | +2.9 |
| crease 0.5, band 6 mm, chroma 0.3 (t22m) | white | -4.5 | +2.5 |
| t22m | lit | -3.7 | +0.3 |

The mark is painted albedo; eyelid_clean's first pass only scaled the 0.6..3 mm L* band, leaving the chroma and the wider part. New eyelid_clean flags: `--band-hi` (mm, default 3), `--crease-chroma` (a*/b* band scale, default 1 = off), `--albedo-only` (keep src normal/roughness for a late pass); with `--reach 0` the lid-margin inpaint is skipped so canthus paint is kept. Frontal eye window 750..1800 x 1100..1430: mean |diff| 1.0/255, 5 px over 10/255, caruncle a* 17.8 -> 17.4 (R), 16.2 -> 16.0 (L). MY GRADE (`p16w/strip-c.png` 2x, `p16w/eyes-ab.png` 1:1): the lateral line is lighter and less red, the supratarsal crease and caruncle unchanged. Chain `redit/chain-t22m.json` -> `skins/t22m` (map-identical to the probe skin); recipe appends the step.

## Subject-right cheek line, third crease_clean pass (item 16y)

final-t22m closeup_neck at 0.3x still showed a short diagonal line above-lateral of the subject-right mouth corner. `--region` probes 620..1060 x 1820..2280 (`redit/p16y/probe.sh`, `lines.py`: DoG 1.5..8 px L, 2nd percentile in a line box vs a cheek control box):

| skin | light | upper line | lower line | control | control std |
|---|---|---|---|---|---|
| t22m | white | -5.61 | -2.94 | -2.74 | 1.13 |
| t22m, pores 0 | white | -4.22 | -1.99 | -2.25 | 0.89 |
| + crease_clean dmin 0.75 lmin 12 dlo 0.5 (t22n) | white | -3.06 | -2.92 | -2.67 | 1.09 |
| + crease_clean dmin 0.6 lmin 12 dlo 0.45 | white | -3.09 | -2.91 | -2.64 | 1.08 |
| t22m | lit | -5.87 | -3.33 | -3.03 | 1.28 |
| t22n | lit | -3.54 | -3.33 | -2.92 | 1.23 |

The line is albedo, shorter than the 25-texel lmin of the two earlier passes. The lower (marionette) box is already at control level. Window mean |diff| lit 0.045/255. MY GRADE (`p16y/ab.png` 1:1): the upper line is gone lit and white; pores unchanged. Chain `redit/chain-t22n.json` -> `skins/t22n` (map-identical), replay ok; recipe appends the pass.

## Body microrelief from a CC-BY tile (item 16z)

Source: "Human Materials 1 (CC0)" by britdawgmasterfunk, Sketchfab (downloaded 2026-11-22 on operator approval). The Sketchfab licence field and the archive's license.txt say CC-BY-4.0, while the title and description say CC0; CC-BY is recorded, with credit in `.openclinxr-local/provider-cache/skin-micro/sketchfab-human-materials-1/PROVENANCE.json`. The glTF export holds 4 materials (2k colour, roughness, normal; no displacement). The plain-skin "Material" normal is used.

`micro_height.py` integrates the normal tile to a seamless height (Frankot-Chellappa FFT; seam row difference 0.039 vs 0.046 typical), std 0.125 about 0.5, `--lowcut` removing broad swell. `render_skin --micro <png> --micro-mm <tile mm> --micro-amp <std, pit units>` box-projects it in object space and adds it to the bump height only, masked to the body by pore-body.png (closeup_face mean |diff| 0.008/255).

Upper-arm window (closeup_uarmL 1100..1400, 64 spp, lit; hp = DoG 1..6 px L std):

| probe | hp | mean L |
|---|---|---|
| base (t22n) | 0.99 | 135.5 |
| lc0.08, 40 mm, amp 0.3 (also driving cavity/roughness/spec) | 3.01 | 115.5* |
| lc0.08, 40 mm, amp 0.3, bump only | 2.03 | 129.2 |
| lc0.20, 25 mm, amp 0.5, bump only | 3.36 | 115.5 |
| lc0.08, 100 mm, amp 0.08 | 1.03 | 135.4 |
| lc0.08, 100 mm, amp 0.15 | 1.14 | 135.0 |

*different window (1050..1500). At 25..40 mm per tile the relief wavelengths fall under a render pixel and read as dark camouflage blotches (mean L -6 to -20). At 100 mm, amp 0.15 adds fine crinkled grain with no mean shift; amp 0.25 adds specks along the rim highlight. Full views at amp 0.15: mean |diff| uarmL 0.228, closeup_L 0.250, neck 0.729, face 0.008 /255; no tile repeat visible at 0.35x on the arm. The neck rim highlight (staging) turns crusty at 0.15; 0.10 keeps the grain in shaded skin with less crust. MY GRADE (`p16z/hand-ab.png`, `p16z/neck-amp.png` 1:1): forearm and neck skin read as skin with microrelief instead of smooth plastic with sparse pits. Default chosen: lc0.08, 100 mm, amp 0.10 (evolve.py MICRO_FLAGS; used when the tile exists).

## Body fur standing off the skin (item 17b)

Robert `--fur auto` closeup_uarmL showed a tuft of arcing strands ~14 mm above the upper-arm silhouette. Region isolation (`p17a/t-arms=0.2`, `t-forearms=0.3`): all from `fur_arms`. The fur.blend template guides stand off its own Human surface: root gap p50 6.3 mm, max point height p50 12.1 / p95 25.4 / max 43 mm (`p17a/furlift.py`, 856 curves). MPFB's apply_fur sets the surface and parents only, so the lift reaches the render.

`render_skin.fur_flatten` (GN, after the template stack): per point, height h above the nearest posed face along its normal becomes floor + (1 - k)(h - floor), floor 0.3 mm. `--fur-flatten k`; `recipe.FUR_FLATTEN` 0.75 via `fur_style` for `--fur auto`.

Silhouette halo above the arm (`p17a/halo.py`, uarmL x 700..1900 y 600..1300, 32 spp, ~6 px/mm):

| k | halo px | standoff p95 px | max px |
|---|---|---|---|
| 0 | 3394 | 82 | 154 |
| 0.6 | 2178 | 33 | 63 |
| 0.75 | 1615 | 23 | 40 |
| 0.85 | 1379 | 15 | 24 |

0.75 gives ~4 mm, the standoff of 10-15 mm hairs at 15-20 deg to the skin. MY GRADE `p17a/front-v4-v17b.png` (fur-v4 lit vs v17b white, 0.27x): arm, shoulder and outer-leg fuzz gone; chest and belly hair pattern kept. The tuft keeps its density (template guide clustering) but lies on the skin. Body microrelief under fur: micro vs no micro mean |diff| closeup_L 0.107, uarmL 0.100 /255 (`p17a/{micro,ctl}`).

## Fur guide hot spots (item 17c)

After flattening, the upper-arm tuft stayed dark: `fur_arms` guide roots have p50 3 / p95 11 / max 19 neighbours within 10 mm (`p17a/furclust.py`), the max at template (0.288, -0.022, 1.247), and Duplicate Hair Curves adds 5 children within 10 mm of each. `render_skin.thin_guides` (Python, before the template modifiers): a guide with n neighbours is kept with probability min(1, n_q / n), seeded per region; `--fur-thin-q` (default 75, 100 = off).

Dark-pixel fraction (L < 110), uarmL 64 spp, tuft window x 1220..1420 y 960..1060 vs silhouette control x 1620..1820:

| q | tuft | control | arm guides removed |
|---|---|---|---|
| 100 (off) | 0.1373 | 0.0118 | 0 / 856 |
| 90 | 0.1090 | 0.0120 | 14 |
| 75 | 0.0595 | 0.0112 | 71 |

MY GRADE `p17a/chest-v17b-v17c2.png` (front, 0.5x): chest sternal band and belly line unchanged in pattern; chest lost 39 guides.

## crease_clean as a scored loop (item 17e, not adopted)

Render-free score in the crease_clean zone (`redit/p17e/crease_score.py`): E = summed closing depth over texels a fixed reference detector keeps (k 9, dmin 0.5, amin 0.5, lmin 12, dlo 0.4); pore = std of DoG(1, 3) L* outside the reference mask; fitness = E/E_src + 10 max(0, 0.98 - pore/pore_src). `p17e/crease_loop.py`: (mu+lambda) over k, dmin, amin, lmin, dlo of one albedo-only pass on t22m.

| pass on t22m | e_ratio | pore_ratio | fitness |
|---|---|---|---|
| crease_clean.GENES | 1.000 | 1.000 | 1.000 |
| hand pass 16y (= t22n) | 0.375 | 0.988 | 0.375 |
| loop best, 25 gens x 8, seeded with 16y | 0.039 | 0.982 | 0.039 |

The best candidate sets dmin = dlo = 0.506, just above the scorer's own 0.5: candidate and scorer are one detector, so the score rewards erasing whatever that detector sees. White-light render, closeup_face region 620..1060 x 1820..2280, 64 spp: t22n vs loop skin mean |diff| 0.018 /255, p99 0.67; p16y line windows upper p2 -3.06 / -3.07, lower -2.91 / -2.91, control std 1.09 / 1.08 (`p17e/ab-t22n-loopb.png`). The residual E below the 16y pass does not render. A loop needs a render-coupled fitness (the white-probe DoG windows) to select anything visible.

crease_clean.line_mask now restricts each component's `np.where` to its stats bounding box: one zone pass 141 s -> 2.2 s, same output (scores bit-identical).

## Vitruvian Project skins on the hm08 UV (item 17g)

Sources (operator approved both downloads 2026-11-22): WithinAmnesia/Vitruvian-Project c036e537 4K BaseColor EXRs (light Face/Mouth/Arms/Torso/Legs, African Face/Arms/Torso) and the author's Drive mirror zip, from which `VitruvianProject142.blend` gives object `Vitruvian` (37436 verts, UV `VitruvianUV`). CC0 throughout; sha256 in `.openclinxr-local/provider-cache/skin-base/vitruvian/PROVENANCE.json`. The CC0 Antonia 1.2 OBJ's UV mapping A does not match the maps (`probe/face-uv.png`); `VitruvianUV` does (`probe/face-uv-vit.png`).

`vitruvian_xfer.py` (Blender-side, A2 allowlist): 186 landmarks = heads/tails of the Rigify metarig bones both rigs share (Vitruvian `metarig`, MPFB `rigify.human` on the default human); 3D thin-plate spline (phi = r, residual 0.004 mm max); 4 rounds of nearest-surface snapping with a Laplacian-smoothed offset field; each hm08 texel ray-casts ±30 mm along its normal into the warped Vitruvian skin (eye materials excluded), nearest point on a miss, samples the hit triangle's map at its barycentric VitruvianUV. African legs = light legs x African/light torso mean RGB (no African legs map upstream).

| run | texels | ray hits | texel->hit mm p50 / p95 / p99 |
|---|---|---|---|
| TPS only, 1024 | 668976 | 598120 | 5.51 / 33.77 / 49.92 |
| TPS + snap, eyes excluded, 1024 | 668976 | 639413 | 2.53 / 15.00 / 29.93 |
| TPS + snap, 4096 | 10703232 | 10230846 | 2.53 / 14.99 / 29.92 |

The p95 tail sits on the flanks (`xfer/s1024b/abc.png`), where the albedo is near uniform. MY GRADE Robert renders (`robert_reference/run1/renders/p17g/cmp-closeup_face.png`, 64 spp): eyes, brows, nose, lips and ears of both maps land on the hm08 features; no seam visible at 0.3x. The dark speckle on the African face is the pore shader: `--pores 0` renders the same map smooth (`p17g/nose-pores.png`).

Staged as `vitruvian_light` / `vitruvian_african` (4096 PNG, `packs/vitruvian.json`, sex unknown); `regions.py --measure-skins` adds two rows, the other 58 unchanged. faceLab light (63.69, 16.44, 18.16), faceAsym 5.02; African (22.63, 12.82, 12.91), faceAsym 2.97. Picks unchanged: `rank_bases` keeps a sex-matched pool, so unknown-sex skins do not enter Robert's or Tara's. Unfiltered dE to Robert's tone 8.33 (light) vs 11.63 for the nearest male skin; to Tara's 6.77 vs 4.87 for her pick.

## Vitruvian normal and roughness on the hm08 UV (item 17i)

Source: Vitruvian Project 4K Normal/Roughness (CC0, Drive zip already on disk), Torso Roughness from the 8K set (no 4K file).
`vitruvian_xfer.py --pbr` reuses the 17g hit table (`hits.npz`, cached on first cast) and writes `normal.png` and
`roughness.png` to `xfer/s4096p`. The source tangent frame is projected onto the hm08 tangent plane, so only surface
detail carries over; body-shape differences between the two meshes would otherwise tilt the normal (first version:
encoded z p1 -0.59; projected: 0.90). 3213 texels with a degenerate projected tangent fall back to the hm08 tangent.

| map | p5 | p50 | p95 |
|---|---|---|---|
| roughness, transferred | 0.244 | 0.343 | 0.467 |
| roughness on lip texels, transferred / control | 0.176 / 0.341 | 0.333 / 0.388 | 0.424 / 0.471 |

The control skin (`render-light`) has a flat `normal.png`. Robert, 64 spp, `p17g/{light-ctl,light-pbr,african-pbr}`,
crops `p17g/p17i/*.png` (`ab.py`). Mean |diff| /255: closeup_face34R 0.735, nose window 1.105, mouth window 1.372,
closeup_L 0.209.

MY GRADE at 1:1: lower-eyelid and infraorbital fine lines and nasal-sidewall lines appear; vertical vermilion grooves
appear on both lips, no glassy lips; hand dorsum gains slightly finer texture, nothing visible at 0.25x. Pores are
unchanged (procedural pore shader).

## Vitruvian detail normal under Tara (item 17j)

Tara t22n `normal.png` is near flat after the lowband edits (channel std 0.26/1.2/1.39 per 255; Vitruvian transfer
2.3/11.7/10.3). `normal_base.py` layers the 17i Vitruvian normal under the skin's normal by reoriented normal mapping
(16-bit, `--mix` scales the base). Chain `redit/chain-t22o.json` (from skins/t22n), skin `redit/skins/t22o`, replay
entry added.

Probes `redit/p17j/{ctl,vn}` (64 spp; vn = t22n with the Vitruvian normal replacing its own), crops `p17j/*-1x.png`.
Mean |diff| /255: closeup_face34R 0.326, eye window 0.741, mouth window 0.612. 16s corner-fan DoG std (p16s/measure.py)
ctl fan 1.03 / low 1.01 / control 0.71, vn 1.04 / 1.02 / 0.70.

MY GRADE at 1:1: fine infraorbital lines below the lower lid and fine creases along the upper vermilion border appear;
cheek and mouth corner unchanged; no fan.

## Vitruvian roughness high-pass under Tara (item 17k, not adopted)

Probe op `redit/p17k/roughness_base.py`: skin roughness + (base - coverage-weighted gauss(base, 24 texels)). A plain
blur raised the high-pass at UV island edges (std 0.078 vs interior 0.051; weighted 0.0525, `p17k/edge.py`).
Tara t22o vs t22o + high-pass (std 0.0415), 64 spp `redit/p17j/{t22o,r}`: closeup_face nose window
(1030..1530 x 1000..1700) mean L 144.68 / 144.68, p99 163 / 163, DoG 1.5-8 px std 2.277 / 2.267; closeup_face34R
mean |diff| 0.165 /255. No visible change at 1:1 under the studio rig, so the op was removed from the package.

## normal_base in the recipe; Robert (item 17l)

`recipe.py` now ends every chain (h3 and cc0) with `{"op": "normal_base"}`. Robert's recipe skin normal was also near flat
(channel std 0.26/1.49/1.64 per 255). `reference_cast/robert_reference/run1/chain-vn.json` (current recipe; differs from the
stored chain-phenotype.json by the later temple pores and caruncle_smax steps) builds `skins/recipe-vn`; replay entry
added (19 entries; this chain ok, 54 s). Probe `renders/p17g/{rvn-ctl,rvn}` (64 spp; ctl = the step before normal_base):
closeup_face34R mean |diff| 0.745 /255. MY GRADE at 1:1 (`p17g/p17i/rvn-eye.png`): infraorbital fine lines appear, as on Tara.

final-t22o (Tara, 128 spp, face/34L/34R/neck + micro, 90.5 s, 0 Tracebacks): vs final-t22n-micro mean |diff| face 0.371,
neck 0.540. The coarse scalp texture in 34L is the same in t22n (`redit/p17k/scalp-ab.png`, stubble albedo), not the normal.

## Inner canthus under white-light scoring (item 17n)

The lit rig is L/R asymmetric at the canthi: unpainted caruncle L* 33.1 (L) / 48.2 (R), shading-only caruncle-skin a*
1.8 / 3.11. Under the white rig it is 50.3 / 50.4 and -0.02 / -0.33 (`redit/p17n/lr.py`). `evolve.py --score-light white`
(default) scores colour hypotheses on a white render and H2 clipping and H3 streak on the lit render. Base for the runs:
chain-t22n without canthus plus normal_base (`redit/p17n/chain-nocan.json`).

| run | gens x lam | best | fitness | failing |
|---|---|---|---|---|
| unpainted base (destructive) | - | - | 5.12 | H2, H7 1.0 / 1.0 |
| evolve-canthus-5w | 6 x 6 | gen03/c0 | 0.821 | H1 chroma 0.44 / 0.30, H7L 0.08 |
| evolve-canthus-6w (H1 ceiling = lips p90) | 6 x 6 | gen03/c3 | 0.0 | none |

5w stalled because H1's chroma ceiling was the lips' median chroma (26.2, white), below the unpainted base caruncle
(29.9 L / 28.2 R; lips p10..p90 22.5..39.4, `redit/p17n/chroma.py`), so H1 and H7 (+3 a* over the base) had no joint
solution. The ceiling is now the lips' p90 chroma. Rescored under it, the base is 4.04 (H7 1.0 / 1.0) and 5w gen03/c0 0.077.

Chain position: with canthus at its recipe slot (step 3), the later albedo cleaners cut caruncle-skin a* from 6.04 / 6.38
to 4.22 / 4.67 (H7 fails; t22o measures 4.42 / 4.48). chain-t22p puts canthus last; its build is byte-identical to the
evolved child. 128 spp score 0.011 (H7L 5.81 vs floor 5.84). recipe.py now uses the evolved CANTHUS/SCLERA and places
canthus after normal_base.

MY GRADE, 3x crops of 128 spp lit renders (`redit/p17n/ab-{R,L}-lit-3x.png`, t22o | t22p): subject-right caruncle reads
as a distinct pink patch at the medial corner (t22o: faint smear); subject-left slightly redder and fuller. No magenta,
rim streak or double line. Mean |diff| 0.356 (R) / 0.304 (L) /255.

## Age lines for older phenotypes (item 17p, not adopted)

Source search (D5): no numeric wrinkle depth-by-decade table. Direction only: severity rises with age at all facial
sites, men earlier and more severe, women periorbital first, glabellar not before ~40 (PubMed 24267416); coarse
parameters rise with age, fine ones peak in middle age (J Soc Cosmet Chem Japan 29(4):394). Target: Robert (male, 52),
the only older phenotype in the cast. Probes in `reference_cast/robert_reference/run1/renders/p17p` and `p17g/p17p-*`
(64 spp, closeup_face + closeup_face34R).

| attempt | result (MY GRADE 1:1) |
|---|---|
| normal_base Vitruvian mix 1.5 / 2.0 | infraorbital fine lines stronger; no crow's feet or forehead lines (none in the scan) |
| MakeHuman CC0 aged-minus-young albedo -> groove normal, ridges 1-3 px, gain 0.5 (old) | thin dark cracks along glabella, brows, lower lids |
| same, ridges 3-8 px, height blur 3 px, gain 0.25 | no visible change (tilt p99 0.107) |
| same, gain 0.75 | soft smudges at medial brow, nasal sidewall, tear trough; still no crow's feet or forehead lines |

The MakeHuman skins paint age lines as shading for their own face shape; high-passed and differenced they carry
blotch and pore differences plus brow strokes (masked via the young skin's p1 high-pass), and the remaining lines do
not land as folds on Robert. Op moved to `renders/p17p/age_lines.py`. Open: an age-line source with geometry (a scan
of an older subject with a normal map, CC0/CC-BY) would be needed.

## Baked nose highlight in CC0 albedo (item 17r)

Robert (recipe-vp, 128 spp front, 0.5x) shows a pale square on the nose tip. Albedo crop (`robert run1/renders/p17p/nose-albedo.png`)
holds a painted white bar between and above the nostrils: the MakeHuman CC0 skin bakes specular into the albedo.
New op `highlight_clean.py` (cc0 recipe, after lip_detail): inside the face mask, L* high-pass above its face p99.5 and
chroma high-pass < 0, components >= 100 texels, replaced by the masked low-pass (sigma 12 px), feathered. Robert: 2645
texels in 9 components (nose tip, tragus/canal). White-rig region probe (`p17g/p17r-{white,hc}`, 64 spp, 0 Tracebacks):

| | tip L* | tip C | side L* | side C |
|---|---|---|---|---|
| recipe-vp | 62.4 | 11.2 | 55.3 | 17.2 |
| highlight_clean | 56.1 | 16.6 | 55.3 | 17.2 |

MY GRADE 1.5x (`p17p/hc-nose.png`): pale square gone, pores and freckles continuous, no seam. chain-vh.json -> skins/recipe-vh,
replay entry 22. Robert's earlier chain-vp (canthus last, evolved canthus) graded at 2x: slightly pinker caruncle, no magenta.

## Age lines for Robert from Grok Imagine render-space edits (item 17s, 2026-11-22)

H3 was approved for this item but OpenRouter returned 404: "the Minimax endpoint is BYOK-only" (call `RE-face`, $0). Fallback: Grok Imagine `image_edit` (grok CLI, driver `grok-4.5`; Imagine cost not reported) on flat white-world renders of Robert (`run2/redit/src`, recipe-vh), prompt `prompts.render_edit_prompt` with `age_wrinkle` 0.5 ("visible age-appropriate wrinkles").

| view | edits | pick | ECC | rejected |
|---|---|---|---|---|
| face | 4 | `c19553e4` | 0.966 | none; all 4 drew brows |
| face34L | 2 | `8861ed49` | 0.991 | `ecfd52ee` changed the head shape |
| face34R | 2 | `027cb712` | 0.963 | none |

The run6 face masks removed the lines: the brow box covered the lower forehead and upper lids, the scalp ramp cut above browCutZ + 30 mm. New `render_edit.py` options (defaults unchanged): `--brow-dark T` masks only brow-box pixels the edit darkened by more than T (6 px blur, `--brow-dilate` px), `--scalp-mm`, `--facing lo hi`. Normal: recipe normal plus the derived-normal delta of the new albedo (`run2/redit/p17s/compose.py`), so normal_base relief is kept.

| build | gains (face / 34) | 1:1 grade (lit, 64 spp) |
|---|---|---|
| default masks | 1.0 / - | no lines visible |
| a3 | 2.5 / 2.5 | lines visible; scratch crow's feet, temple streaks (34L), brow-shaped patch |
| a4 | 1.5 / 1.5, brow-dark 4 dilate 31, 34 facing 0.5-0.8 | patch and streaks gone; forehead lines faint |
| a5 | 2.0 / 1.5 | forehead lines, crow's feet, nasolabial visible at 1:1 and 0.3x |

Adopted a5, then a6. a5 at 128 spp showed lumpy relief at the temple and sideburn in the 34L view (Imagine stubble at full normal gain). a6 = a5 with `normal_delta --scalp-gain 0.25 --scalp-blur 3.5` on `tzone.scalp_field`, the recipe's own stubble softening; lumps gone, crow's feet kept. Chains `run2/redit/chain-a5.json`, `chain-a6.json` (replays.json). Cheek render mean Lab moved <= 0.26.

Neck (not adopted): one flat neck render, 2 Imagine edits; `08019a4f` added white specks on the chest, `5581383f` baked (ECC 0.987, gain 1.5, chain-a7). At 128/64 spp no neck lines read and neck pores were slightly smoothed. a6 stays.

## Third actor: ED chest-pain spouse, deep skin (item 17v, 2026-11-22, $0)

`ed_chest_pain/ed_chest_pain_spouse_adult/run1`: female, 48, `deep_warm`, age_wrinkle 0.2 (manifest input_params). toneLab 20.22 / 12.01 / 12.66 = Vitruvian African forehead Lab, the deep_warm anchor in `skin/families/tone-report.json` (the reference set has no deep_warm token). Base pick `middleage_african_female` (dE 11.0). Recipe from `recipe.py --source cc0`, replays.json entry 25.

`lip_detail` blacked the lip bounding box in albedo and normal (`renders/r1/ov.jpg`): no texel reached the vermilion a* ramp 22..28 (lip zone a* p90 14.7, ring skin 12.0; Tara 30.9 / 19.6, Robert 22.6 / 9.3), so the line normalisation divided by the std of an empty set (NaN). Guard: empty vermilion means no lines; Tara and Robert replay unchanged. MY GRADE `renders/r2/mouth-1x.png`: mouth clean; pores read as relief where the control shows dark speckle; the upper-lip border is weaker than control because the zone roughness falls back to the skin value. Open: vermilion detection on deep skin.

Pore contrast on deep skin (item 17h closed, no shader change): two Grok Imagine macro references (`spouse run1/reference/`, AI-generated), halved to the close-up scale (~0.094 mm/px). `pitc.py` cheek crops: reference Weber p5 -0.501 / -0.502 with 432 / 591 pit components; spouse render control -0.207 (1,847), recipe -0.259 (1,197). The reference pits are stronger and fewer/larger, so the pit specular occlusion stays.

## Vitruvian base for the spouse (items 18b-18e, 2026-11-22, $0)

Base pick rule (`regions.rank_bases`): the Vitruvian skins carry `tag female` (Vitruvian is built on the Antonia Polygon 1.2 female base mesh; inferred from the mesh name, not stated upstream), and a skin with no age word stays in the age-band pool. Picks: Tara `middleage_caucasian_female` dE 6.566 and Robert `middleage_caucasian_male` 13.334, both unchanged; spouse `vitruvian_african_mc` 2.597, previously `middleage_african_female` 11.01. The spouse toneLab is itself the Vitruvian African forehead Lab, so part of that dE gain is circular.

Lip-corner patches: hm08 texels at the commissures ray-hit the Vitruvian Mouth material, which samples the light mouth map. `vitruvian_xfer.py` labels hm08 UV islands (389). A Mouth hit in an island that is under 50% Mouth is refilled from its skin neighbours: 10827 texels refilled, 224212 kept (the hm08 mouth interior). Out `xfer/s4096m`, staged as `vitruvian_african_mc` / `vitruvian_light_mc`. The old ids carry `tag superseded` (EXCLUDE_RE). The hidden X-shaped inner-lip islands lose painted gums and teeth, matching the flat fill the MakeHuman skins use there. `--pbr` gets the same refill (`xfer/s4096mp`), which changes 449 normal texels in the lip box. It is not adopted: `normal_base` keeps `s4096p`.

Vermilion on a lip with no colour contrast: Vitruvian African lip a* is 8.7 against a ring of 8.8. `relative_vermilion` then keys on darkness and covers 13418 texels, about 60 texels toward the nose, and gives perioral skin lip roughness: perioral L p99 55.3 against run1's 37.1. `vermilion_prior.py` takes 40 CC0 MakeHuman skins, splits each one's a* in the face-island lip zone with Otsu, and records the fraction of skins covering each texel (`vermilion-prior.png/.json`, 12218 texels >= 0.5). `lip_detail --vermilion prior` (chain key `vermilion`, default `auto`) gives perioral L p99 32.3 on run2. Inside the prior, Vitruvian lips sit at Δa* +1.19 over the ring (African-tagged MakeHuman skins: -2.5..+2.3), so they are redder than perioral skin as the L'Oreal survey has it; no a* lift was added. Spouse run2 (`run2/skins/recipe-vp`, replays 26-27) is a candidate; `run1/skins/recipe` stays pinned until a deep-skin lip reference grades them. Full replay 27/27 ok.

Pores on the Vitruvian base (pitc.py cheek window, reference 432-591 pits, p5 -0.50):

| variant | pits | p5 |
|---|---|---|
| run1 recipe | 1197 | -0.259 |
| run2 recipe-vp | 1246 | -0.290 |
| normal_base mix 0.5 | 1158 | -0.237 |
| normal_base mix 0.0 | 1042 | -0.217 |
| mix 0 + spacing 1.0 depth 1 | 265 | -0.134 |
| mix 0 + spacing 1.0 depth 2 | 426 | -0.210 |

At 1:1 the count-matched variant reads as round, uniform craters. Not adopted.

Ears (Robert 128 spp survey): ear chroma 38.8 against cheek 15.3. `--ear-sss 0.5` uses Blender's default 0.05 m subsurface scale. `--ear-sss-mfp 3.67 1.37 0.68` (Jensen 2001 skin1 mean free path, mm) gives 33.9; no ear SSS gives 17.2. The remaining orange is the rim sun (az 160, strength 4) transmitted through the ear, and the 3/4 view reads pink. Not adopted as the default.

## Pale side-of-head strip (item 17u, 2026-11-22, $0)

A pale vertical line ran from the brow to the cheek just inside the silhouette in every front closeup, on Robert and Tara, from the control skin on. It is the MakeHuman CC0 albedo. By surface normal azimuth (0 front, 90 side), 60 to 100 mm below browCutZ:

| skin | front az 30-54 | side az 60-78 | stubble az 84+ |
|---|---|---|---|
| Robert vh-a6 | 55-58 | 58-62 | 45-50 |
| Tara t22p | 58-62 | 62-66 | 44-53 |

The head side has no UV seam there. The front camera sees the side band foreshortened into a few millimetres.

`side_lowband.py` lowers lowband L* (Gaussian 12 texels) on head skin at azimuth 56-84 and 0-110 mm below browCutZ to the 30 mm-window median of front skin at the same height (eyelids and lips excluded). It only darkens. a*, b*, normal and roughness are kept. Mean change -3.1 L* on Robert (min -10.6), -1.4 on Tara (min -6.8).

Robert front at 128 spp (lit L*, 150-row bands across the temple): the 53-54 plateau before the face becomes 46-48 rising monotonically into the face. 34L mean |diff| 3.0/255. Tara front at 64 spp: the strip is gone at 1:1; 34L unchanged at third scale.

Adopted: Robert run2 `redit/chain-a8.json` -> `skins2/vh-a8`, Tara run6 `redit/chain-t22q.json` -> `redit/skins/t22q`; both rebuild bit-exact.

## Round-12 recipe on the untuned spouse (items 18z27-18z28, 2026-11-23, $0)

`chain-recipe12.json` (20 steps, no hand edits) built the ed_chest_pain spouse run2 skin; `replay.py --chain chain-recipe12` reproduces it (ok, 96 s, no differing maps). Round-13 operator verdict (verdicts13, 2026-11-24T03:15Z): new recipe better on all three views (face, face three-quarter, palm lit from below). The recipe generalises to an actor it was not tuned on.

Spouse eye colour: run1/run2 `plan.json` and `base/phenotype.json` were copied from the Anny manifest phenotype, which has no `eye_color`, so `wardrobe.dress` kept the MPFB default blue iris. The case fixture (`actor-phenotype.v1.json`, `spouse_anna_hayes_v1`) records green; both store files now carry `eye_color: green` (originals `*.pre-eye`). A 1:1 crop of a 32 spp closeup_face shows green irises with a dark-green limbal ring. Open: the same manifest gives age 48 and hair dark_brown where the fixture gives 34 and black.

## Station plans come from the case (items 18z30-18z31, 2026-11-24, $0)

Operator order: case description -> Anny body -> MakeHuman matched to Anny -> this skin station. `pipeline/plan_from_case.py` writes `plan.json` and `base/phenotype.json` from `scenario-fixtures/generated/actor-phenotype.v1.json`, toneLab from `tone_anchors_Lab[skin_tone]`. The spouse's Anny manifest (age 48, hair dark_brown, no eye_color) predates the case picks of 2026-11-04 (age 34, hair black, eye green) and is stale; regenerating it belongs to the Anny stage.

Spouse run3 from `ed_chest_pain_priority_v2/spouse_anna_hayes_v1`: base pick `vitruvian_african_mc` (unchanged), recipe derived pore_coarse 1.0 (run2 at 48: 1.3), sheen_offset 0. Replay ok (93 s). MY GRADE 1:1 against run2 recipe12 with green eyes: forehead pores finer and more numerous (crop x1000-1600 y500-900, p3 high-pass components 1787 vs 1453, std 1.22 vs 1.20); face shape slightly younger; the light under-eye patch is unchanged. run3 is the spouse skin of record.

## Spouse under-eye light patch (item 18z32, 2026-11-24, $0, not adopted)

The light patch under the spouse's subject-left eye (+2.6 L* over the cheek below, closeup_face x1580-1750 y1450-1560) is albedo from the Vitruvian base atlas: a flat albedo removes it (0.3), a flat normal keeps it (2.6), and a green UV locator paint (`run3/redit/patch/r-locate`) lands on it. In UV it is a 930-texel component at (3450, 1939). Against `highlight_clean`'s rule it is weak: sigma-30 L* high-pass +4.4 at the face's 98.2nd percentile, chroma high-pass -1.3 (a baked glint drops about 6). A broad second pass at sigma 30 / q 99 caught only the lower-lid light bands; lowering q to reach the patch catches 11 components on Robert's graded skin. Read as natural tone variation in the base; no op added.

## Fourth actor from the case: ward senior resident (item 18z33, 2026-11-24, $0)

`plan_from_case --case ward_delirium_med_rec_v1 --actor senior_resident_ward_v1` (male, 34, deep_warm, brown eyes). `gender_presentation` values carry a role suffix (`adult_male_physician`, `adult_female_parent`), so the plan's sex uses body_param's word rule (female checked before male). Base pick `middleage_african_male` (the Vitruvian skins are tagged female). Recipe unchanged; derived sheen_offset -0.031, pore_radius 1.05, pore_coarse 1.0. Replay ok (94 s).

MY GRADE 1:1, control vs recipe (`run1/renders/r1`): the recipe removes the dense dark dot field over the nose, cheeks and upper lip and the lumpy relief on the side of the scalp. Open: a pale smear beside the nose near the inner eye (closeup_face x1000-1150 y1400-1570, L* 23.4 vs control 21.7) and a pale sheen band along the upper lip border (upper lip chroma 15.8 vs control 13.0). Verdict round 14.

## Resident nasojugal line (item 18z34, 2026-11-24, $0, not adopted)

Verdict round 14: face, face34L and nose/mouth all 'after' ("your analysis is spot on (recipe is better)").

The pale diagonal line below the resident's inner canthus is key-light specular on an infraorbital crest of the `middleage_african_male` mesh. Metric: line minus ring L* over a ridge mask taken from a `--pores 0` render (`run1/redit/smear/linec.py`).

| variant | line dL* |
|---|---|
| control | 1.33 |
| recipe | 3.11 |
| recipe, white light | 0.21 |
| recipe, pores off | 3.12 |
| recipe, control or step-00 roughness | 1.29 |
| face_sheen nose+bridge shift 0 | 1.53 |
| bridge shift 0 / nose shift 0 / eyelid shift 0 | 2.14 / 2.32 / 2.85 |
| face_sheen blur 10-60, vertex_field iters 0-96 | 2.98-3.19 |
| bridge cut at the per-slice depth valley / by normal (\|x\|>8 mm, \|nx\|<0.5) | 2.99 / 2.71 |

Swapping in the normal.png of every chain step (control, 00, 06, 07, 10, 11, 19) changes the smear box by under 0.1 L*. A zone paint puts the line in the face zone between the eyelid and bridge zones. On this base face_sheen shifts roughness by nose -0.16, bridge -0.11, eyelid -0.07, face and cheek -0.02. The only measured removal drops the T-zone sheen graded in rounds 5-12; no op change.

## Resident upper-lip border band (item 18z35, 2026-11-24, $0, no change)

The pale band on the upper vermilion border is the white-roll ridge catching the key light; control has it too. Boxes in closeup_face (x1150-1440): band y2045-2080, skin above y2000-2030.

| skin | band L* | band - skin above | band L* p95 | band C* | skin above C* |
|---|---|---|---|---|---|
| control | 29.5 | +3.2 | 46.9 | 13.3 | 13.1 |
| recipe | 28.9 | +3.3 | 38.8 | 16.4 | 16.2 |
| recipe, control roughness | 29.8 | +3.1 | 48.3 | 16.1 | 15.6 |

The recipe keeps the band's contrast and removes its glint (p95 -8.1; owned by the lip_detail/eyelid_clean roughness, steps 01-03; face_sheen's mouth shift changes nothing measurable). The chroma rise is face-wide albedo tone, not a band.

## Fifth actor from the case: peds nurse Kevin Lee (item 18z36, 2026-11-24, $0)

`plan_from_case --case peds_asthma_parent_anxiety_v1 --actor nurse_kevin_lee_v1` (male, 29, medium_warm, brown eyes). The fixture spells the tone `medium_warm`; tone-report.json anchors `warm_medium` and its falsifier counts the two words as one tone ("warm_medium(medium_warm)"), so plan_from_case maps the alias (TONE_ALIASES) and records `toneAnchor`. Base pick `young_caucasian_male2` (alternate `young_asian_male`). Recipe unchanged; derived sheen_offset -0.031, pore_radius 1.05, pore_coarse 1.0. Replay ok (94 s).

MY GRADE 1:1, control vs recipe (`run1/renders/r1/c1x-*.png`): the recipe removes the dark dot field on nose, forehead, cheek and perioral skin and the lumpy relief on the side of the scalp. Open: a smaller pale patch remains on the nose tip; the scalp side carries a bright granular band where the lumps were; the upper-lip white roll reads as a pale band, as on the resident (item 18z35).

## Kevin Lee nose-tip patch: highlight_clean hysteresis (item 18z37, 2026-11-24, $0, adopted)

The pale patch on Kevin's nose tip (base `young_caucasian_male2`) is a baked CC0 highlight that highlight_clean only half removed. Its q99.5 core (high-pass L* above 6.48, chroma high-pass below 0) was found and filled, but the core sits in a pale halo (high-pass L* 4-6), so the low-pass fill came from the halo: albedo at the spot L*/C* 55.6/18.2 after the op against 55.7/18.1 before and about 43/25 around.

New `highlight_clean --grow-q Q` (default off; replays unchanged): each kept core takes the connected texels above the face quantile Q with chroma high-pass below 0. No component without a core is added. Spot albedo at Q 98: 44.2/25.1 (97: 44.1/25.2, 95: 43.8/25.2, wider). Recipe cc0 step: `{"op": "highlight_clean", "grow_q": 98}`.

| render, closeup_face lit | tip L*/C* | nose side L*/C* |
|---|---|---|
| control | 51.6/15.2 | 40.6/22.4 |
| recipe (chain-kevin) | 49.6/16.8 | 40.7/22.8 |
| recipe2 (chain-kevin2, grow_q 98) | 42.6/21.7 | 40.7/22.8 |

MY GRADE 1:1 (`run1/renders/r2/tip-3way.png`, `other-areas.png`): the tip patch is gone with a few pale specks left; the other grown cores are ear and lower-lid highlights (-1 to -2 L*), no new defect. On the other cc0 actors Q 98 grows existing cores only: resident nose tip 28.7 -> 25.4 L* (788 texels), Robert 6 areas -1.2 to -2.7 L* (nose tip 54.7 -> 52.0), spouse 2 areas under 1 L*. Their skins of record are unchanged until rebuilt with the recipe.

## Kevin Lee scalp-side grain: scalp_detail for every actor (item 18z38, 2026-11-24, $0, adopted)

The bright granular band on the side of Kevin's head is the Vitruvian scan relief from normal_base (step 11): with the step-10 normal the band is smooth, and swapping in control albedo or roughness leaves it. The recipe gated `scalp_detail` (and `level`) to bald actors (hair_density < 0.2); Kevin's is 0.58, and a groom that sparse shows scalp. Fine-band amplitude, DoG 1-4 px L* std, scalp-side window closeup_face x1940-2060 y760-1150:

| normal_base | band | front window x1820-1920 |
|---|---|---|
| control skin | 2.26 | 0.68 |
| recipe (no scalp_detail) | 1.33 | 0.68 |
| scalp_detail 0.4 | 0.91 | 0.59 |
| scalp_detail 0.4 + level 0.12 | 0.91 | 0.53 |

Recipe: `scalp_detail 0.4` for every actor; `level 0.12` stays bald-only. chain-kevin3 (renders/r3): MY GRADE 1:1, scalp side softer, the cheek in front of the ear slightly softer with pores kept, no new artifact. Replay ok.

## Resident and spouse rebuilt from the current recipe (item 18z39, 2026-11-24, $0, adopted)

After 18z37 (highlight_clean grow_q 98) and 18z38 (scalp_detail for every actor) the resident and spouse run3 skins were rebuilt with `recipe --source cc0` (chain-resident-r2, chain-sp3-r2, chainbuild-r2; replays ok, 94 s each) and compared at closeup_face/face34L lit against their previous recipe renders (regdiff.py: regions with low-pass |dL*| > 0.6 or fine-band change > 0.15).

Resident (hair_density 0.6, so newly scalp_detail): nose tip -2.3 L* (pale tip patch gone), head and upper-face fine band -0.42 (front) / -0.24 (face34L), ear rim -2.1 L*. MY GRADE 1:1: tip improved, grain slightly softer, no new artifact. Spouse run3 (no hair_density in the case, so already bald-path): no region above threshold. Both r2 chains are the skins of record.

## Robert and Tara rebuilt from the current recipe (item 18z40, 2026-11-24, $0, adopted)

Robert run2 (chain-a36, `recipe --from control --source cc0`) gains only grow_q 98 (he already had scalp_detail); Tara run6 (chain-t24, `--from redit/skins/t10 --source h3`) gains only scalp_detail 0.4 (hair_density 0.72). Compared at closeup_face/face34L lit against chain-a35 / chain-t23 (renders/rr40/{old,new}, regdiff.py).

Robert: nose tip -2.1 L* (front) / -1.8 (face34L), brow-ridge highlight -1.6, ear -1.0 to -1.4, fine band unchanged. Tara: head and upper-face fine band -0.37 (front) / -0.17 (face34L), low-pass L* unchanged. MY GRADE 1:1: Robert's nose-tip halo smaller, no new artifact; Tara's grain softer with pores kept, no new artifact. a36 and t24 are the skins of record.

## Robert knee creases by donor transfer (item 18z41, 2026-11-24, $0, not adopted)

Operator round 2: Robert's knees need creases, Tara has some. MY GRADE 1:1 closeup_legs lit (a36, t24): Tara shows curved suprapatellar creases; Robert only diffuse darkening. Tara's creases survive `--normal-strength 0` and show as arcs in her albedo mid band (UV x 970-1069 / 2057-2190, y 2842-2935); Robert's CC0 knee band is hair-scale noise (zone L* 44.8 vs 49.6, 1-8 texel std 0.80 vs 0.76).

New op `ops/knee_crease.py` carries the donor's knee detail on the shared hm08 UV (leg zone 0.285 H +- 0.05 H). Probes on a36, 64 spp region renders `renders/rr41/*`:

| probe | transfer | MY GRADE 1:1 |
|---|---|---|
| k1-k3 | full 1-12 texel band, gain 1 / 2.5 / 4 | Tara's blotchy knee pigment moves over, arcs faint |
| l1-l3 | line mask only (crease_clean.line_mask, lmin 25), gain 1 / 1.5 / 2.5 | arcs faint (l3 delta mean -1.05 L*, p5 -2.9) |
| l4-l5 | same, gain 4 / 6 | arcs read at l5; two short components land as dark smudges mid and lower knee |
| l6 | gain 5, lmin 45 | lower smudge gone, mid smudge stays, arcs weaker |
| l7 | gain 6, lines above 0.285 H only | both smudges stay, fainter |

Not adopted: a donor's painted lines read as marks on another actor. A crease is a skin fold; the next attempt, if the operator asks again, belongs in relief (normal map or the pore shader's furrow lines) on the knee flexion axis. The op stays as exploratory tooling.

## Eyes on the five skins of record (item 18z42, 2026-11-24, $0)

The skin stage ends with full replay 64/64 ok. closeup_face lit, 128 spp, per actor in three looks: procedural (default), `--eye-look vitruvian` (eye plan steps 1-2), `--eye-look vitruvian --eye-catchlight` (step 3). Renders `minimax-skin-store/eyes16/<chain>/{proc,vit,vitc}`. MY GRADE 1:1: vitc best on all five (photo stroma, one window dot per eye); vit reads dry. Defects in vitc: fill-sun second glint at the lateral iris edge (Tara L, Kevin R, spouse both), square dot, the spouse's green photo iris renders teal, sclera bright white on the two deep-skinned actors. Verdict round 16 carries these and the four open eye-plan questions.

## Green photo iris renders teal (item 18z43, 2026-11-24, $0, adopted)

`eyes/vitruvian_eye_resample.py:60` remaps green to OKLCH hue 150; the texture's Lab hue is 155.4 (brown 56.0, hazel 70.6), and on the spouse (run3, case eye_color green) it renders teal. No sourced CIELAB value for green irides was reachable (Edwards et al. 2015 page fails on a certificate error; Wollstein et al. 2017 describes intermediate eyes as blue stroma scatter plus yellow pheomelanin, without numbers), so the target is the procedural green the station already renders. The EXR source is not on this machine, so the fix is a per-colour render-time hue offset (`eyes.VIT_HUE_BY`, flag `--eye-iris-hue` for probes). Rendered iris Lab hue, spouse closeup_face lit 64 spp, eye_metrics, L/R eye:

| look | hue | chroma |
|---|---|---|
| procedural green | 125.7 / 125.6 | 16.5 |
| photo, offset 0.007 (was) | 159.6 / 158.1 | 11.3 |
| photo, -0.07 | 137.7 / 137.2 | 15.5 |
| photo, -0.10 | 131.3 / 130.5 | 14.8 |
| photo, -0.12 | 126.9 / 126.0 | 14.4 |

MY GRADE 1:1 (`eyes16/chain-sp3-r2/p43`): -0.10 reads green; -0.12 drifts olive. Adopted `VIT_HUE_BY = {"green": -0.10}`; other colours keep 0.007.

## Upper-lid shade on the eyeball (item 18z44, 2026-11-24, $0, adopted as opt-in)

Eye plan step 6. `render_skin --eye-lid-shade` multiplies the eye Base Color by `1 - (1 - dark) x s`, with s = 1 at the posed upper-lid margin falling by smoothstep to 0 over `band_mm` below it, the iris at half weight (`eyes.LID`, `--eye-lid-params` JSON override). The margin is a quadratic per eye through the lowest front skin vertex per 1 mm column within -0.5..1.5 mm of the fitted eyeball sphere. Fitted columns: Robert 4 (margin 0.99 mm above eye centre), Tara 15 (3.35 mm). closeup_face lit, 64 spp, `--eye-look vitruvian --eye-catchlight`, eye_metrics map; upper = top third of sclera by z, mid = middle third, glints (L* > 90) excluded. Renders `minimax-skin-store/eyes16/<chain>/p44/{base,lid,lid3}`.

| actor eye | upper-mid dL* base / 2 mm 0.82 / 3 mm 0.65 | upper L* | iris L* | iris hue |
|---|---|---|---|---|
| Robert L | -14.0 / -15.2 / -15.8 | 30.1 / 28.7 / 26.4 | 15.1 / 15.1 / 14.9 | 59.5 / 59.3 / 59.3 |
| Robert R | -26.0 / -27.5 / -30.0 | 31.3 / 29.8 / 27.3 | 16.2 / 16.2 / 16.1 | 59.2 / 59.3 / 59.2 |
| Tara L | -5.8 / -6.7 / -8.5 | 29.3 / 28.3 / 26.5 | 17.4 / 17.4 / 17.2 | 60.0 / 60.0 / 60.0 |
| Tara R | -8.4 / -9.6 / -11.3 | 31.5 / 30.3 / 28.6 | 18.1 / 18.1 / 18.0 | 59.2 / 59.2 / 59.2 |

MY GRADE 1:1: 2 mm / 0.82 is not visible without a diff; 3 mm / 0.65 reads as a soft shadow under the upper lid on the lateral sclera, with no band edge and no ptosis look. The x8 diff follows the lid margin on both actors. Adopted `LID = band 3.0, dark 0.65`; the flag stays opt-in like `--eye-catchlight`. Robert's fit rests on 4 columns, the minimum the code accepts. The eye plan's Step 6 range was dark 0.80-0.90 and band under 3 mm; 0.82 measured invisible, so the adopted values sit outside it, and the 1:1 grade shows no ptosis look. The lash shadow-ray mix stays off because the band does not grade flat.

## dark_brown photo iris (item 18z45, 2026-11-24, $0, adopted)

Eye plan Step 7. `--eye-look` sent dark_brown to the procedural iris (`eyes.VIT_PROCEDURAL`), because the resample made no dark_brown and its EXR sources are not on this machine. `eyes/vitruvian_derive_dark_brown.py` derives `vitruvian-iris-dark_brown.png` from the committed brown texture: OKLab L x 0.72 and chroma x 0.85 inside each iris disc, hue kept, weight fading to 0 across the outer half of the limbus band. The pupil stamp and every pixel outside the discs are byte-identical to brown (asserted), so the centre and limbus-radius gate of the brown texture carries over. Output sha a89b4bae, recorded in `eyes/vitruvian/manifest.json` with the source sha; reruns reproduce it. `eyes.VIT_TEX` maps dark_brown to it, `VIT_PROCEDURAL` is empty, and an unknown colour still exits. `render_skin --eye-color` overrides the phenotype colour for probes (no case authors dark_brown yet).

closeup_face lit, 64 spp, `--eye-catchlight`, eye_metrics; fibre = p90-p10 L* over the iris annulus. Renders `minimax-skin-store/eyes16/<chain>/p45/{br,db,dbp}`.

| actor | look | iris L* L/R | Lab hue | chroma | fibre L* |
|---|---|---|---|---|---|
| Tara | photo brown | 17.4 / 18.1 | 60.0 / 59.3 | 19.5 / 20.5 | 22.0 / 21.3 |
| Tara | photo dark_brown | 7.8 / 8.4 | 50.7 / 50.9 | 11.9 / 12.9 | 12.3 / 11.8 |
| Tara | procedural dark_brown | 11.9 / 11.9 | 56.2 / 56.1 | 10.8 / 11.2 | 16.3 / 16.8 |
| resident | photo brown | 14.2 / 15.6 | 59.1 / 59.4 | 16.2 / 17.7 | 21.3 / 21.2 |
| resident | photo dark_brown | 5.8 / 6.5 | 49.1 / 48.9 | 8.5 / 9.9 | 11.4 / 11.2 |
| resident | procedural dark_brown | 9.8 / 10.5 | 55.3 / 55.8 | 8.7 / 9.5 | 15.3 / 15.9 |

The plan's 15-21 deg hue gate came from rows 3 and 22, which use a different hue measure; on eye_metrics' Lab hue the gate applied is "below brown in L*, fibres visible". MY GRADE 1:1: photo dark_brown reads as a dark brown iris with stroma fibres and crypts visible on both actors, and the pupil edge holds (pupil L* 0.8 against iris 5.8-8.4). eye_metrics' pupil diameter reads 4-9 px larger on dark_brown because iris pixels fall under its L* 15 pupil threshold; the pupil stamp is unchanged.

## Iris depth by corneal refraction (item 18z46, 2026-11-24, $0, adopted as opt-in)

Eye plan Step 8. `render_skin --eye-parallax` (needs `--eye-catchlight`) refracts the view ray at the Step 3 corneal normal (n 1.376) and intersects an iris plane 3.0 mm below the apex (`eyes.PARALLAX`, `--eye-parallax-params`). The hit point becomes a UV through a per-eye least-squares map from tangential world offset to UV, fitted over the 90 iris-disc triangle corners per eye (max residual 0.0018 UV; determinant sign -1 R, +1 L, so the orientation is measured, not assumed). That UV feeds the photo-iris lookup and private copies of MPFB's EyeCoordinateInfo / DistanceFromCenter, so the procedural pupil moves with it. The offset fades to 0 over PositionWithinIris 0.85-1.0 and the UV is clamped to 0.98 of the iris radius.

Tara (t24), closeup_face and the two 55-degree views (`closeup_face34L/R`), lit 64 spp, `--eye-look vitruvian --eye-catchlight`, off vs on (`minimax-skin-store/eyes16/chain-t24/p46/{base,px}`, `parallax-check.json`). `python3 -m optimise.eye_parallax_check` measures the pupil as the largest L* < 8 component and predicts its screen-area centroid by tracing a 1.9 mm pupil (radius measured on the off front render) through the same optics:

| view | eye | measured shift mm | predicted mm | ratio |
|---|---|---|---|---|
| front | L / R | -0.023 / +0.003 | -0.017 / +0.001 | |
| 34L | L / R | +2.598 / -2.630 | +2.737 / -2.760 | 0.949 / 0.953 |
| 34R | L / R | -2.649 / +2.502 | -2.788 / +2.763 | 0.950 / 0.906 |

All four side-view ratios are within 15% (largest gap 9.4%), and the signs flip between eyes and views as the optics require. The plan's 4.205 mm G5 value is a rigid 25-degree globe yaw with no refraction, so it is not this quantity. A centre-point prediction (3.06-3.12 mm) overstated the side-view shift by 15-19%, because the refracted pupil's area centroid lags its centre. Front pupil area 1537 -> 1907 px (L), a 1.11x diameter magnification. Pixels outside the eye box change by at most 4/255. Inside the box, changes stop at the iris edge; the few changed pixels the eye map labels d 1.00-1.06 are the iris rim, because the map is ray-cast on the raw 96-vertex eye mesh.

MY GRADE 1:1: in the 55-degree views, the pupil moves from the nasal side of the iris (painted on the dome) to the centre of the visible iris ellipse, with no sclera inside the iris and the limbus unchanged. In the front view, the pupil and stroma are slightly magnified.

## Lower-lid tear line on the skin (item 18z47, 2026-11-24, $0, not adopted)

Eye plan Step 9, skin half. Two probe-only changes, both reverted: `canthus --params rough_margin_lower` (lower half of the margin zone) and `--eye-catchlight-skin` (the Step 3 softbox also lights the body, glossy only). Tara t24: canthus rerun from `chainbuild-t24/19-normal_base` with the step-20 params reproduces step 20's roughness exactly (max diff 0.0). Lower-margin roughness 0.20 / 0.35 changes 163 / 160 texels; the roughness delta was spliced into the final skin. closeup_face lit 64 spp, vitc. Renders `eyes16/chain-t24/p47/r-{base,link,0.20,0.35}`.

| change | box pixels changed > 10/255 (non-eye) | max |
|---|---|---|
| softbox reaches skin (link vs base) | 11516 | 23 |
| + lower margin 0.20 | 40 | 20 |
| + lower margin 0.35 | 0 | 9 |

MY GRADE 1:1: the linked softbox puts a broad sheen on the nose bridge and under-eye skin, which is a face-wide change and not a tear line. Roughness 0.20 brightens broken segments on the outer lower-lid skin about 10 px below the eye/lid junction, visible only in an x8 difference image. The margin zone (s -0.6..0.9 mm from the rest-pose eye hull) sits on the lid's outer edge in the posed render, so a lid-skin roughness change cannot make the meniscus line at the junction. Still to try: the eyeball side, a band along the lower lid margin on the eye material.

## Tear band on the eyeball (item 18z48, 2026-11-24, $0, not adopted)

Eye plan Step 9, eyeball half. Probe-only `--eye-tear-band`, reverted: coat weight 1.0 and coat roughness 0.01 on a band from the lower-lid margin to 0.3 mm above it (smoothstep feather 0.15 mm), optional upward coat-normal tilt for a concave meniscus. The margin reused eye_lid_shade's fit with the highest skin vertex per 1 mm column below the eye centre. That fit placed the margin 6.6 mm below the eye centre, about 2 mm under the visible junction (eye-map lowest visible eye pixel, 4.8 mm below centre), so the band sat under the lid. Cause: sparse columns whose only in-shell vertex is lid skin below the margin (-13.7 mm at dx -1.2 mm). A one-sided 1 mm trim with refit kept 15 of 25 columns and put the margin at -5.2 mm.

Tara t24, closeup_face lit 64 spp, vitc, region render, against a base render of the same flags (`eyes16/chain-t24/p48/{base,tb,tb2,t10,t25,w8}`, `tear.py`, `junction.py`). Junction dL* = per eye-map column, max L* change over the bottom 6 eye pixels.

| variant | eye px > 10/255 | max | junction dL* p90 L / R | columns dL* > 3 L / R |
|---|---|---|---|---|
| 0.3 mm, untrimmed fit | 0 | 5 | 0.0 / 0.0 | 0.00 / 0.00 |
| 0.3 mm, trimmed fit | 0 | 7 | 0.9 / 0.8 | 0.00 / 0.00 |
| + tilt 1.0 | 15 | 169 | 0.7 / 0.9 | 0.00 / 0.04 |
| + tilt 2.5, coat rough 0.05 | 26 | 94 | 1.6 / 0.8 | 0.04 / 0.04 |
| 0.8 mm, feather 0.3, tilt 1.0 | 86 | 203 | 1.5 / 0.8 | 0.07 / 0.00 |

Skin outside the eye mask (3 px dilated) changed by at most 10/255 in every variant. MY GRADE 1:1 (`ab-L.png`, `ab-R.png`): untilted bands are invisible. Tilted bands show isolated sparkle dots along the lower junction, and 0.8 mm pools into a bright spot below the left iris. No variant gives one continuous line. At this camera the eye spans about 8 px/mm and the lower sclera faces away from the camera, so a 0.3 mm band projects to under 1 px. A lower-lid tear line at closeup_face scale would need meniscus geometry (a thin strip mesh along the margin), outside Step 9's shading scope.

## dark_brown iris in the shipped GLBs (item 18z49, 2026-11-24, $0, adopted)

Eye plan Step 11, first part. `eye_iris_colour` matches pack ids by substring, so a declared `dark_brown` selected `brown.mhmat` and `iris_diffuse_override("brown")`, and the materializer would ship the lighter brown texture. `anny/iris_palette.py` adds `declared_iris_override(declared)`, which maps dark_brown (also "dark brown", "dark-brown") to `vitruvian-iris-dark_brown.png` (item 18z45). `materialize_mpfb_humanoid_candidate.py` tries it before `iris_diffuse_override(_iris_key)` in the same `TEXTURE_OVERRIDES` slot; the pack `.mhmat`, the `eye_iris_colour` return values and the `--eye-texture` precedence are unchanged. Resolver check: dark_brown -> brown.mhmat + dark_brown PNG (file present); brown, green, empty and hazel resolve as before. Six iris contracts (29 tests) pass, including the source pins on `iris_diffuse_override(_iris_key)` and `EYE_TEXTURE_RESOLVED`. No case actor declares dark_brown eyes yet, so no shipped GLB was rebaked. The 133.5 px vs 113.8 px iris-radius mismatch (Step 0: GLB edge 15.3 mm, procedural edge 12.8 mm, anatomy 10.8-11.5 mm) is still open.

## Iris radius in the shipped GLBs (item 18z50, 2026-11-24, $0, adopted on Kevin)

Eye plan Step 11, second part. The committed Vitruvian PNGs put the iris edge at 133.5 px of 1024; the MPFB procedural edge on the same eye UV is 0.39 x 0.285 x 1024 = 113.8 px (Step 0: 15.3 mm vs 12.8 mm iris on the posed eye). The EXR sources are not on this machine, so `eyes/vitruvian_derive_iris_radius.py` derives `vitruvian-iris-<colour>-r114.png` for brown, green, blue, hazel and dark_brown from the committed PNGs: a radial resample about each eye centre, uniform scale 0.8526 out to the end of the limbus band (139.4 px), linear back to identity at 255 px, pixels beyond byte-identical (asserted). Bilinear in linear light. Shas are in `manifest.json` `iris_radius_r114`.

| texture | limbus halfway radius, eye 1 / eye 2 (px) | iris D / sclera S (encoded lum) |
|---|---|---|
| brown (133.5) | 133.28 / 133.17 | 59.6 / 167.1 |
| brown-r114 | 113.63 / 113.54 | 59.9 / 167.5 |
| green-r114 | 113.64 / 113.54 | 71.7 / 167.5 |

The uniform scale also shrinks the stamped pupil (half-level radius 39 -> 34 px). The skin station already drew the iris at this scale (`eyes.vitruvian_iris` sampled the 133.5 px texture with a UV scale of 1.173), so `eyes.VIT_TEX` switches to the -r114 set with `VIT_RADIUS_PX = IRIS_REL x EYEBALL_UV x 1024` (scale 1.0). The station view differs only by the extra bilinear resample of the texture; no station render was made.

`anny/iris_palette.py` points all nine Vitruvian entries at the -r114 files. Kevin (`mpfb-peds-nurse-kevin.glb`, case brown) was re-swapped with `apply_vitruvian_eye_texture.py` (new `--block-key`, sidecar block `vitruvianEyeSwapR114`; the r2 block is kept): image[3] only, eye 4066911e4dfb -> 573275f6a79d, GLB 20,179,696 -> 20,116,344 B. Re-pinned: kevin's eye sha in the peds-cast and case-authored-iris contracts, brown list in eye-colour-is-case-driven, the palette paths in a-brown-iris-renders-brown-not-red, and the sidecar sha in the face-preserving ladder (teethSwapB1 source). ob-patient-aisha and family-partner keep the 133.5 px textures until they are swapped.

`pnpm asset:model-vetting:glb-grade` on HEAD's and the new Kevin GLB (4096 px, self-check agrees on both): 626 pixels differ in the front_lit eye crop, none elsewhere in it. MY GRADE at 1:1 (`redit/p18z50/ab-front.png`; located on a 4x nearest enlargement): before, the iris fills the lid aperture top to bottom; after, the iris sits inside the aperture with sclera visible on both sides, limbus edge clean, no ring. Iris width about 23 px -> 19 px. Tests: 9 iris contract files pass, the trellis face-preserving lineage test passes, station Python suite passes. NOT TESTED: aisha and family-partner GLBs, any Cycles render of the -r114 textures.

## The -r114 iris on the rest of the cast (item 18z51, 2026-11-24, $0, adopted)

Eye plan Step 11, last part. `apply_vitruvian_eye_texture.py --block-key vitruvianEyeSwapR114` on the three remaining Vitruvian carriers; the tool's census asserts only the eye image moved on each.

| GLB | colour | image | eye sha12 | bytes |
|---|---|---|---|---|
| mpfb-ob-patient-aisha | brown | [4] | 4066911e4dfb -> 573275f6a79d | 22,269,564 -> 22,206,396 |
| mpfb-family-partner-adult | green | [4] | 6435efc25382 -> 78bb2088113d | 31,816,816 -> 31,754,392 |
| mpfb-clinical-physician-adult | brown | [3] | 4066911e4dfb -> 573275f6a79d | 12,618,432 -> 12,555,088 |

No shipped GLB carries the r2 Vitruvian bytes now (`redit/p18z51/iris_census.py`). The tool re-encodes the sidecar with `json.dumps`, which rewrote the partner's hand-wrapped byteLineage; `redit/p18z51/splice_sidecar.py` re-applies the change onto HEAD's text and asserts the same JSON, so each sidecar diff is the two output lines plus the new block.

Aisha's top byteLineage level was the teeth swap itself, so with the top pin moved the T3 chain (`validateT3LineageChain`) had no junction for `teethSwapB1.output`. Her sidecar gains a newest level (`redit/p18z51/lineage_level.py`): `sh -c 'cp "$1" "$2" && python3 tools/openclinxr/asset-pipeline/eyes/apply_vitruvian_eye_texture.py --glb "$2" --colour brown --block-key vitruvianEyeSwapR114'` from the 48f258ec8 pre-image, re-run into a scratch file and byte-identical to the shipped GLB before the level was written. `post-export-stage-registry.ts` registers the tool (mutates `eye-image`; preserves geometry, rig, animations, materials, teeth-swap evidence), so the teeth contract peels the level once. The same level on Kevin, partner and physician reproduced their bytes too but broke shape pins in the-shipped-teeth-carry-their-texture (Kevin depth 4, the partner's maps level already peels once, the physician's neck shape), so those three keep a top pin without a level, as Kevin did in 18z50.

Re-pinned consumers: the peds-cast clause (3) (r2 constants removed with their last pin), eye-colour-is-case-driven brown/green lists, unbound-texture Aisha byte counts, texture-dwarf partner ratio 9.618 -> 9.908 (the hair normal is unchanged; the eye image is one of the two middle peers the median averages), applied-visemes Aisha and physician shas, teeth-seat measure json (Kevin, Aisha, partner rows; teeth values unchanged), both trellis ladders through `repin-decimation-rows.py` (Kevin's row was still at its pre-18z50 bytes), the ladder sourceSha256 for Aisha's sidecar, canonical staging and the frozen supine scene plan (physician; the partner row there was stale since MAPS-TOIGO at 1fd58873 and now binds the live bytes), supine control freeze re-observed through `produceSupineControlFreeze` (also Kevin), nurse-footprint "untouched" list, physician walk contact phases re-emitted (sha only; phases identical), mouth and eyes census control rows (Aisha; eyes `irisTextureBytes` 718537 -> 655184), sternal-T classify Kevin subject.

`pnpm asset:model-vetting:glb-grade` before (`redit/p18z51/*-before.glb`) and after, 4096 px, self-check agrees on all six. Changed pixels below the header label: 338-408 per front view, all in the eye boxes. MY GRADE at 1:1 (`redit/p18z51/ab/*-1x.png`, located on the x4 copies): Aisha, partner and physician all go from an iris that fills the aperture to an iris with sclera on both sides, limbus clean, no ring, iris colour unchanged; the three-quarter views agree. An automated width measure (darkest pixel per eye half) latched onto lashes on the dark-skinned actors and is not reported.

Still failing and not from this item: Kevin chain replays in `humanoid-chain/run-chain.test.ts` (the sidecar derivation and stages 22+23 replay to the pre-18z50 bytes ad61615d1108; no chain stage records the 18z50 eye swap). Failing for absent inputs: asset store, provider-cache garments/hair, Blender, mesh2motion library, `@openclinxr/xr-station-room` build. NOT TESTED: any Cycles render of the shipped GLBs.

## Kevin's eye swap as chain stage 24 (item 18z52, 2026-11-24, $0, adopted)

The 18z50 swap moved Kevin's GLB ad61615d1108 -> 622851f737f8 without a chain record, so both Kevin replays in `humanoid-chain/run-chain.test.ts` ended at ad61615d1108. The swap is now in the chain in both places that replay Kevin:

- `manifests/mpfb-peds-nurse-kevin.json` stage 24 `vitruvian_eye_swap_r114_v1`: `apply_vitruvian_eye_texture.py --glb {out} --colour brown --block-key vitruvianEyeSwapR114` (in-place; runChain copies `{in}` to `{out}`). The 22+23 replay clause now runs every shipped stage from 22 on.
- `kevin-collar-s9-chain.py --eye-colour <c>` runs the same tool as its third stage. The sidecar's top byteLineage level keeps its pre-image (8108f27c0, 40492951) and gains `--eye-colour brown` in derivationArgv, so the byteLineage depth is unchanged and the teeth-contract depth pins hold. The registry entry for the driver adds `eye-image` to mutates.
- `apply_vitruvian_eye_texture.py` raised on a GLB outside the repo (an unguarded `relative_to`); that line is removed, and the existing fallback reports the sidecar missing.

Replay from 40492951 through the driver with `--eye-colour brown`: 622851f737f8, byte-identical to the shipped file (`redit/p18z52/replay.py`). run-chain.test.ts 27/28; the failure is family-partner P1, whose stage-24 hair input sits in the absent provider cache. Lineage suites (shipped-humanoids hash, shipped teeth texture, correct-sidecar-byte-lineage, ship-superset, run-chain-materialize, factory-station-core) 134 passed, 1 skipped. The nurse hide-footprint suite fails one clause on the local cv2 licence metadata ('unknown', wants 'Apache'), which does not read Kevin. NOT TESTED: a runChain replay of Kevin from stage 01 (needs the asset store and Blender).

## Step 2 eye roughness baked into the GLB (item 18z53, 2026-11-24, $0, not adopted)

Eye plan Step 11 remainder. Steps 4 (limbus) and 5 (sclera base) were never run in the station, so `eyes.py` holds no adopted values for them and there is no base colour to bake. Step 2 is analytic on the eye UV, so `redit/p18z53/bake_rough.py` computes it in numpy without Blender: a 1024 px glTF metallicRoughness PNG (G = roughness: pupil 1.0 inside 34 px, iris 0.45, smoothstep 0.98-1.02 of the 113.8 px iris radius to sclera 0.30; B = metallic 0), sha 0f4ea5cbcfbb, attached to the eye material of a scratch copy of Kevin's GLB with roughnessFactor 0.5 -> 1.0. A second copy adds `KHR_materials_clearcoat` with Step 2's tear film (0.6, roughness 0.03). The census asserts no existing image moved (9 -> 10 images).

`pnpm asset:model-vetting:glb-grade` on shipped Kevin and both probes, 4096 px, self-check agrees on all three. Pixels changed below the header label, all in the eye box x 1983-2112, y 1066-1079:

| probe | front_lit px changed | mean signed dL (0-255) | max | three_quarter_lit px changed |
|---|---|---|---|---|
| roughness | 444 | -0.77 | 13 | 323 |
| roughness + clearcoat | 630 | -1.79 | 24 | 418 |

MY GRADE at 1:1 (`redit/p18z53/ab-front_lit-1x.png`, `ab-three_quarter_lit-1x.png`; rows: shipped, roughness, coat): the three rows look the same. On the 4x nearest copy the coat row's sclera is slightly greyer. Neither probe produces a catchlight under the grade rig. The shipped GLBs are unchanged. The capture logs `Missing optional extension, "KHR_materials_clearcoat"` once for the coat GLB; the coat row still differs from the roughness row, so at least the grade pass reads it. NOT TESTED: the runtime ES catchlight module on either probe, Aisha and the partner.

## Limbus (item 18z54, 2026-11-24, $0, adopted as opt-in)

Eye plan Step 4. `render_skin --eye-limbus` replaces MPFB's hard iris/sclera switch at d 1.0 (`eyes.eye_limbus`, `eyes.LIMBUS`, `--eye-limbus-params` JSON override). Inside d 1.0 the iris colour hands over to `IrisSection4Color` (iris minor colour at half value) by smoothstep over d 0.96-1.00, and the whole is multiplied by 1 -> `dark` over d 0.92-1.00. Past d 1.0, `IrisSection4Color` x `dark` mixes to `EyeWhiteColor` (canthus tint included) over d 1.00-1.04. d is NormalizedDistance / IrisToEyeWhiteRelation: MPFB's PositionWithinIris clamps at 1.0, and the first build on it painted the whole sclera with the ring colour (sclera L* 58 -> 7). Without the hand-over, the photo iris's own limbus, which ramps to its sclera within ~0.02 of d 1.0, showed as a bright annulus inside the ring (profile 0.98: 19, 1.00: 49-52, 1.02: 25-44).

Tara t24 and Robert a36, closeup_face lit, 64 spp, `--eye-look vitruvian --eye-catchlight`, eye_metrics map; ring minimum over d 0.94-1.02 against the iris median (d 0.40-0.90); monotonic = from the ring minimum to d 1.06 no bin drops more than 0.5 L*. Renders `minimax-skin-store/eyes16/<chain>/p54/{base,k80,k60,k35,default}`, scripts `eyes16/p54_measure.py`, `p54_crop.py`.

| actor eye | ring-min dL* base / 0.80 / 0.60 / 0.35 | monotonic at 0.35 | 10-90 px base / 0.35 | ring hue, C at 0.35 | iris hue p10-p90, C p10-p90 |
|---|---|---|---|---|---|
| Tara L | -1.6 / -1.9 / -2.8 / -5.3 | yes | 2.6 / 2.8 | 50.9, 4.9 | 46.3-64.7, 8.6-28.2 |
| Tara R | -1.5 / -2.0 / -3.5 / -6.7 | yes | 1.9 / 2.3 | 48.4, 6.6 | 45.1-63.3, 9.1-27.4 |
| Robert L | -1.6 / -2.0 / -2.9 / -4.7 | yes | 2.6 / 2.9 | 51.0, 4.3 | 47.1-65.0, 6.9-26.3 |
| Robert R | +0.8 / +0.1 / -1.0 / -3.4 | yes | 2.9 / 2.9 | 51.4, 4.7 | 46.9-63.8, 7.6-25.0 |

The plan's dark range 0.75-0.85 moves the ring by under 2 L*: at iris albedo the tear-film coat reflection sets a floor near L* 15. At 0.35 two of four eyes land in the 4-6 band; Tara R is 6.7 and Robert R 3.4. The arcus flag is false on every render, ring hue sits inside the iris range, and ring chroma is below the iris p10, as it already was in base (3.5-6.4). Iris median L*, hue and chroma move by at most 0.1; Robert's lateral sclera Lab is unchanged (Tara's lateral zone is outside the render region).

MY GRADE 1:1 (`eyes16/<chain>/p54/crop-base-k60-k35.png`, `eye1x-base-k60-k35.png`): base shows a thin grey edge with a light fringe; 0.35 reads as a narrow dark limbal ring on both actors, the fringe gone, no grey halo, no golden or white annulus. Adopted `LIMBUS dark 0.35`, opt-in like the other eye flags; a render with the default params matches the 0.35 render within 1/255. NOT TESTED: white light, the 55-degree views, green/blue/hazel irises, `--eye-parallax` together with `--eye-limbus`.

## Sclera base and subsurface (item 18z55, 2026-11-24, $0, not adopted)

Eye plan Step 5. D5 source: none reachable. Web search is denied in headless runs, the Vitruvian sclera base-colour EXR is absent (provider cache holds only its height, roughness and normal), and the only local sclera number is the resample's grade target sRGB 169/170/165 (L* 69.3, `eyes/vitruvian/manifest.json` sclera_target). The probe used the plan's start point: a reverted `--eye-sclera` flag set the canthus mix base (`EyeWhiteColor` when unlinked) to luminance Y 0.76 with b* +3 (L* 89.9, linear 0.784/0.756/0.716) and Subsurface Weight 0.15 on the sclera only (smoothstep over PositionWithinIris 0.98-1.02, radius 1.0/0.6/0.4 mm).

Tara t24 and Robert a36, closeup_face white and lit, 64 spp, `--eye-look vitruvian --eye-catchlight --eye-limbus`; sclera = eye-map d > 1.15, medial |x| 18-23 mm, central = |x| above its 70th percentile. H4 and H5 recomputed on these eye-map zones: evolve's mask-render ROIs belong to the evolve-canthus camera. Renders `minimax-skin-store/eyes16/<chain>/p55/{base,s76,sss,col}`, scripts `eyes16/p55_measure.py`, `p55_ab.py`.

| actor eye, white | all L* base / s76 | p95 L* base / s76 | all b* base / s76 | central b* base / s76 | H4 medial-central da base / s76 | H5 changes base / s76 |
|---|---|---|---|---|---|---|
| Tara L | 53.5 / 48.4 | 71.7 / 66.6 | 6.8 / 8.2 | 4.0 / 6.1 | +3.78 / +3.77 | 0 / 0 |
| Tara R | 51.4 / 46.5 | 62.5 / 57.6 | 7.1 / 8.3 | 5.0 / 7.1 | +2.92 / +2.72 | 0 / 1 |
| Robert L | 61.5 / 56.0 | 71.2 / 66.5 | 2.5 / 4.2 | 4.1 / 6.0 | -0.86 / -0.88 | 1 / 1 |
| Robert R | 62.1 / 56.7 | 71.7 / 67.3 | 2.5 / 4.2 | 4.3 / 6.0 | -0.75 / -0.83 | 1 / 1 |

The plan's premise does not hold here: with `EyeWhiteColor` 1.0 the sclera renders at p95 L* 62-72 in white light, at or below the Vitruvian target 69.3, so it is not paper-white. The start point lowers it 5 L* on every eye and puts Tara's white-light sclera at b* 8.2-8.3, over the icterus cap of 8. Split on Tara: subsurface alone (`sss`, Y 1.0, b* 0) moves L* and b* by at most 0.5; colour alone (`col`) matches s76 within 0.5. MY GRADE 1:1 (`eyes16/p55_ab-<chain>.png`, base | s76, white over lit): s76 reads duller and greyer, the base already grey-pink under the lid. Not adopted; code reverted; the GLB bake base colour stays MPFB's 1.0 white under the canthus mix. NOT TESTED: a cited spectral sclera albedo, the 55-degree views, sclera-only coat noise.

## Limbal ring in the GLB eye texture (item 18z56, 2026-11-24, $0, adopted as a texture set; shipped in 18z57)

Eye plan Step 11 remainder. `eyes/vitruvian_limbus_r114l.py` applies the 18z54 limbus (dark 0.35, inner 0.92, edge 0.96, outer 1.04) in numpy to the five `vitruvian-iris-<c>-r114.png`, in linear light, d = distance / 113.8 px. Inside d 1.0 the pixel hands over to the iris's own edge colour (sampled at d 0.94 on the same ray) and is darkened toward 0.35; past 1.0 the darkened edge colour mixes to the sclera sampled at d 1.08. Pixels outside d 0.92-1.04 are asserted unchanged, so pupil and sclera bytes are kept. Output `vitruvian-iris-<c>-r114l.png`, about 18,000 px changed each, shas in `manifest.json` `limbus_r114l` (brown af49d3808f70, green 8e0547f175bf, blue 762c7aa9b5db, hazel 86898572fe4a, dark_brown 5f16cf2a94b5).

Brown texture, median L* by d band (eye 0):

| d | 0.86 | 0.92 | 0.94 | 0.96 | 0.98 | 1.00 | 1.02 | 1.04+ |
|---|---|---|---|---|---|---|---|---|
| r114 | 26.5 | 25.4 | 25.3 | 26.1 | 38.9 | 59.6 | 68.2 | 68.6 |
| r114l | 26.5 | 24.9 | 22.0 | 18.4 | 15.8 | 33.0 | 64.3 | 68.6 |

The r114 texture has a grey band at d 0.98-1.02 (L* 39-60) between iris and sclera; r114l replaces it with a ring 10.7 L* below mid-iris, monotonic to the sclera (`redit/p18z56/tex-ab.png`).

Scratch Kevin (`redit/p18z56/probe.py glb`: shipped GLB with the brown r114l spliced into eye image 3; census: only image 3 moved). `pnpm asset:model-vetting:glb-grade` on shipped and scratch, 4096 px, self-check agrees on both. Eye box only:

| view | px changed | mean dL* | min dL* | px darker > 3 L* | px brighter > 1 L* |
|---|---|---|---|---|---|
| front_lit | 185 | -2.33 | -7.92 | 69 | 4 (iris edge, isolated, max +10.1) |
| three_quarter_lit | 177 | -1.66 | -6.73 | n/a | 0 |

MY GRADE (`redit/p18z56/ab-front-eyes-1x.png`, `ab-front_lit-1x.png`, `ab-three_quarter_lit-1x.png`; rows shipped / r114l; checked on the x4 nearest copies): the iris is about 19 px wide, so the ring is about 1 px. At 1:1 the iris border is darker and the iris separates more cleanly from the sclera on both eyes in both views; on x4 the r114l row shows a continuous dark rim. The change is small at 1:1. No grey halo, no arcus. The four brighter pixels sit on the iris edge and form no ring. Adopted as the texture set. The shipped GLBs, `anny/iris_palette.py` and the consumer sha pins still carry -r114; the switch is item 18z57. NOT TESTED: the r114l textures in a Cycles station render, the green/blue/hazel/dark_brown sets in any GLB, the runtime ES catchlight module.

## The -r114l limbal ring in the shipped GLBs (item 18z57, 2026-11-24, $0, adopted)

`anny/iris_palette.py` points every Vitruvian entry (both maps, five colours) at `vitruvian-iris-<c>-r114l.png`. `redit/p18z57/swap.py` runs `apply_vitruvian_eye_texture.py --block-key vitruvianEyeSwapR114L` on the four carriers from HEAD's bytes and splices each sidecar change onto HEAD's text (the two output lines plus the new block after `vitruvianEyeSwapR114`); the tool's census asserts only the eye image moved.

| GLB | colour | image | eye sha12 | GLB sha12 | bytes |
|---|---|---|---|---|---|
| mpfb-peds-nurse-kevin | brown | [3] | 573275f6a79d -> af49d3808f70 | 622851f737f8 -> 8001db53fc76 | 20,116,344 -> 20,119,220 |
| mpfb-ob-patient-aisha | brown | [4] | 573275f6a79d -> af49d3808f70 | e0ff9b13a8dc -> cf35db426d13 | 22,206,396 -> 22,209,272 |
| mpfb-family-partner-adult | green | [4] | 78bb2088113d -> 8e0547f175bf | c2598f040962 -> 77994686444a | 31,754,392 -> 31,758,424 |
| mpfb-clinical-physician-adult | brown | [3] | 573275f6a79d -> af49d3808f70 | d03c76e6ade2 -> 11864b6c4959 | 12,555,088 -> 12,557,960 |

The first swap did not reproduce through Kevin's chain: the replay from 40492951 (`redit/p18z57/replay.py`) and the re-swapped shipped file had identical BIN chunks and bufferViews and differed only in `buffers[0].byteLength` (19588764 vs 19588765). The tool set it to `len(new_bin)`, which counts the BIN chunk's padding, so each swap on an already-swapped GLB carried 1-3 padding bytes into the declared length; HEAD's four GLBs declare 1-3 B past their last bufferView. The tool now sets `byteLength` to the end of the last bufferView, which depends only on the layout. After the fix: Kevin's replay through the S9 driver (`--eye-colour brown`) and run-chain.test.ts stage 22-24 replay both give 8001db53fc76, the shipped bytes; Aisha's byteLineage level (cp + swap from the 48f258ec8 pre-image, `redit/p18z57/level_check.py`) gives cf35db426d13, the shipped bytes. The level and the manifest stage 24 argv are unchanged: both resolve the texture through the palette.

The swap tool shifts later bufferViews by the PNG size delta without padding it to 4, so it can leave accessor bufferViews off 4-byte alignment: Kevin had 20 of 48 misaligned at HEAD, 43 after this swap (`redit/p18z57/cmp.py`). three.js slices each bufferView into its own ArrayBuffer and loads them; a strict glTF validator would flag them. Not fixed in this item.

Re-pinned (`redit/p18z57/repin.py`, `repin_interim.py`, `repin_rows.py`): the peds-cast constants (renamed VITR_BROWN_R114L / VITR_GREEN_R114L), eye-colour-is-case-driven brown/green lists, case-authored-iris Kevin pin, a-brown-iris-renders-brown-not-red palette paths, unbound-texture Aisha bytes (boundBytes +2870), applied-visemes Aisha and physician, teeth-seat measure json, canonical staging and the frozen supine scene plan (physician, partner), supine control freeze record, nurse-footprint untouched list, physician walk contact phases, eyes census (`irisTextureBytes` 655184 -> 658054) and mouth census/compat rows (Aisha), sternal-T classify, the trellis plan rows plus both ladders through `trellis/repin-decimation-rows.py` (Kevin's teethSwapB1 sourceSha256 was still at its pre-18z52 sidecar and now binds the live one), the Kevin manifest stage 24 note. The texture-dwarf partner ratio fell below its 9.908 pin (the green eye image grew 4031 B) and still passes.

Tests after rebuilding factory-station-core and asset-registry dist: 1072 passed across the touched suites. Failing for absent inputs: run-chain family-partner P1 (provider-cache hair), tearline (asset store), the hair .mhmat and hm08-mouth bakes (Blender), the shipped-lower fit (garment .obj sources), the mesh2motion library clip, the nurse hide-footprint cv2 licence metadata, and sclera-shade's faceless-image refusal (does not read a shipped GLB).

`pnpm asset:model-vetting:glb-grade` on the four HEAD GLBs (`redit/p18z57/<actor>-before.glb`, untracked) and the four shipped, 4096 px, self-check agrees on all eight (run `redit/p18z57/grade/2026-11-24T19-47-27Z`, untracked). Changed pixels below the header label, eye boxes only:

| GLB | view | px changed | mean dL* | min dL* | px darker > 3 L* | px brighter > 1 L* |
|---|---|---|---|---|---|---|
| kevin | front_lit | 185 | -2.40 | -10.10 | 70 | 3 (max +4.1) |
| kevin | three_quarter_lit | 179 | -1.63 | -6.73 | 32 | 2 (max +3.8) |
| aisha | front_lit | 247 | -2.19 | -9.01 | 70 | 0 |
| aisha | three_quarter_lit | 204 | -1.87 | -6.51 | 46 | 0 |
| partner | front_lit | 260 | -2.46 | -8.75 | 89 | 0 |
| partner | three_quarter_lit | 247 | -1.85 | -7.70 | 54 | 0 |
| physician | front_lit | 205 | -1.63 | -6.91 | 72 | 11 (max +33.2) |
| physician | three_quarter_lit | 186 | -1.50 | -6.91 | 40 | 6 (max +13.0) |

MY GRADE (`redit/p18z57/ab/<actor>-<view>-1x.png`, rows HEAD / shipped, checked on the x4 nearest copies): on all four actors the iris border is darker and continuous on both eyes, the light band between iris and sclera is gone, iris colour is unchanged, and there is no grey halo or arcus. The change is small at 1:1. The physician's brighter pixels are isolated at the iris edge and do not form a ring on the x4 copy. The skin station's `eyes.VIT_TEX` stays on -r114: its `--eye-limbus` flag draws the same ring at render time, and the -r114l texture under that flag would apply it twice. NOT TESTED: any Cycles render of the shipped GLBs, the runtime ES catchlight module, blue/hazel/dark_brown -r114l in a GLB (no case actor carries them).

## Sclera vessels (item 18z58, 2026-11-24, $0, opt-in flag kept, no case enables it)

Eye plan Step 10. `render_skin --eye-vessels` (`eyes.eye_vessels`, `eyes.VESSELS`, `--eye-vessels-params` JSON override) multiplies `EyeWhiteColor` by mix(1, tint, line x keep x zone) in the material tree. line is a Voronoi distance-to-edge band (world position, `cell_mm` cells, noise-distorted); keep is a smoothstep of a 4-cell noise, so the net breaks into separate segments; zone is a smoothstep over d (UV distance from the iris centre / iris radius). `seed` offsets the coordinates through `random.Random(seed)`; per D13 a case that authors redness records it.

The first build multiplied ahead of the canthus mix. Every vessel rendered as a white line, 10-18 L* brighter than base, and a 0.3 grey tint gave the same result (probe `dbg-grey`). MPFB's `EyewhiteHeight` node turns `EyeWhiteColor` into sclera bump height, so each darkened vessel became a groove that caught the coat highlight. The multiply now sits after the canthus mix, on the colour path only. A new `EyeWhiteHeight` group input feeds `EyewhiteHeight` the vessel-free white. With the fix, outside-eye max |diff| fell from 4 to 1-3.

Renders: Tara t24 and Robert a36, closeup_face white and lit, 64 spp, `--eye-look vitruvian --eye-catchlight --eye-limbus`, against a base render with the same flags. Sclera = eye-map d > 1.15. Directories `minimax-skin-store/eyes16/<chain>/p58/{base,v0..v5,def,dbg-grey}`, script `eyes16/p58_measure.py`.

| variant | tint, width, cell mm, sparse, d zone | Tara white: zone a* rise L/R, max vessel da | vessel px (white, L) |
|---|---|---|---|
| v1 | 0.92/0.72/0.70, 0.05, 2.5, 0.45-0.60, 1.15-1.8 | +0.03/+0.06, +1.8 | 6/1850 |
| v2 | 0.82/0.52/0.50, 0.07, 2.5, 0.45-0.60, 1.15-1.8 | +0.06/+0.09, +5.0 | 63/1850 |
| v3 | 0.82/0.52/0.50, 0.07, 1.5, 0.30-0.45, 1.05-1.4 | +0.65/+0.59, +7.4 | 347/1850 |
| v4 (defaults) | 0.86/0.60/0.58, 0.07, 1.5, 0.30-0.45, 1.05-1.4 | +0.56/+0.49, +5.6 | 302/1850 |

Robert at v4: zone a* rise +0.57/+0.56 in white and +1.06/+0.45 in lit, p99 vessel da +3.7 to +5.4, max +7.1 (lit L). The worst zone rise is 1.06, inside the plan's limit of 2. A render with the new defaults matches v4 apart from 56 (white) and 20 (lit) scattered pixels, max 7/255. Some of those pixels are at x 900, far from the eyes.

MY GRADE (`eyes16/p58_ab-<chain>-<v>.png` rows white over lit, base | variant, 1:1 for Tara, shown at 0.96 for Robert; `p58_x4R-<chain>-<v>.png` nearest x4 of the R eye, lit): v1 and v2 show no visible vessel. At v4, thin red lines read at 1:1 on the medial and lateral sclera in white light, faint in lit, on both actors, with no red cast over the sclera. On the x4 copy the lines form a closed polygon net (Voronoi cell edges), not branching vessels. Cells stretched 3x along x (v5, Robert) only enlarge the polygons. The vessels read at 1:1 without a cast, which meets the item gate. The shape at x4 is not anatomical, so the flag stays opt-in with the v4 values as defaults, and no case or replay turns it on. The next shape to try is a branching source (a tree or flow-line mask from the canthi toward the limbus) in place of Voronoi edges. NOT TESTED: the 55-degree views, the spouse deep_warm sclera, seeds other than 0, `--eye-lid-shade` with `--eye-vessels`.

## Eye swap keeps bufferViews 4-byte aligned (item 18z59, 2026-11-24, $0, adopted)

`apply_vitruvian_eye_texture.py` now rebuilds the BIN chunk with every bufferView, in original byteOffset order, at a 4-byte-aligned offset; the eye view carries the new PNG. It used to shift later views by the raw PNG size delta. A same-texture re-swap is allowed (no image changes). Misalignment history (`redit/p18z59/align.py`, accessor views off 4 bytes): Kevin 0/42 at 8108f27c0, 39/48 after the S9 collar stage (881b3c781), 20 after 18z50, 43 after 18z57; Aisha 0 -> 15 at 18z51; partner 0 -> 47 of 47 and physician 0 -> 51 of 51 at 18z51.

Rebuilt (`redit/p18z59/rebuild.py`): Kevin by the S9 driver `--eye-colour brown` from 8108f27c0 (his sidecar's top byteLineage), Aisha by her top byteLineage level from 48f258ec8, partner and physician by one swap from their pre-18z51 GLBs (c613e86e8, 399ae1f8f). Each re-swap of HEAD's GLB gives the same bytes as the replay. `redit/p18z57/level_check.py` on Aisha matches the shipped file.

| GLB | HEAD sha, bytes | shipped sha, bytes | misaligned accessor views |
|---|---|---|---|
| kevin | 8001db53fc76, 20119220 | 86038c534838, 20119232 | 43/48 -> 0/48 |
| aisha | cf35db426d13, 22209272 | 367841b7f519, 22209268 | 15/35 -> 0/35 |
| partner | 77994686444a, 31758424 | 5714203c7bbf, 31758420 | 47/47 -> 0/47 |
| physician | 11864b6c4959, 12557960 | d275cc6e6d9a, 12557956 | 51/51 -> 0/51 |

Every bufferView's bytes and the glTF JSON apart from byteOffset and buffer byteLength equal HEAD's on all four. `redit/p18z59/ship.py` moved the sidecar outputSha256/outputBytes and every tracked pin of the old GLB and sidecar shas (14 files, this evidence file and p18z5x scratch excluded); the Aisha fileBytes pin in the unbound-texture test and both trellis ladders (`repin-decimation-rows.py`, "per-row live assertions held") followed.

glb-grade, HEAD vs shipped, 4096 px, self-check agrees on all eight (`redit/p18z59/grade/2026-11-24T22-01-41Z`, untracked): Aisha and partner 0 px changed; Kevin 8/3 px and physician 11/6 px (front/three-quarter), all in the eye box. A control of two byte-identical HEAD copies (`redit/p18z59/ctl`) changes Kevin 8/3 px and physician 0/6 px, so these pixels are the renderer's run-to-run noise in the eye box. The physician's 11 brighter pixels (max +33.2) in the 18z57 table are the same noise. Tests after rebuilding factory-station-core and asset-registry dist: the touched suites pass except run-chain family-partner P1 (provider-cache hair) and the nurse hide-footprint cv2 licence metadata; the three evidence station packages fail only tearline (asset store), hm08-mouth (Blender) and sclera-shade faceless refusal, none of which read these GLBs. NOT TESTED: a strict glTF validator run.

## Branching sclera vessels (item 18z60, 2026-11-24, $0, opt-in flag kept, no case enables it)

Eye plan Step 10 retry. `eyes._vessel_mask` replaces 18z58's Voronoi line and keep terms with seeded branching trees, baked to a 2048 px float image on the eye UV. The colour-path multiply after the canthus mix and the vessel-free `EyeWhiteHeight` input are unchanged. Per eye, `trunks` trees start at d_start around the medial and lateral directions. Those directions are the minimum and maximum world |x| on a UV ring at d 1.6. Each tree walks inward with heading noise and a pull toward the iris centre, forks with probability `branch` per step (width x 0.75), and tapers until it reaches its own d_end or the minimum width. Strength scales with width, so the tips fade. `seed` drives one `random.Random` (D13). The image is written by `pixels[:]` slice assignment because A8 bans `foreach_set` in eyes.py.

Same probe set as 18z58, base re-rendered under `eyes16/<chain>/p60/base`, flags in `eyes16/p60.sh`, measure `eyes16/p60_measure.py` (p58_measure on p60, x4 crops in white and lit).

| variant | change from the previous row | Tara white zone a* rise L/R, vessel px | Robert white / lit zone a* rise L/R |
|---|---|---|---|
| v0 | d_start 2.3, step 0.25 mm, 3 trunks, width 0.11, tint 0.86/0.60/0.58, zone 1.05-1.4 | +0.07/+0.01, 2/1850 | not rendered |
| v1 | d_start 1.75, step 0.15 mm, 6 trunks, spread 25 deg, branch 0.2, taper 0.985, width 0.12, d_end 1.03-1.25, zone 1.0-1.2 | +0.79/+0.90, 348/1850 | +0.68/+0.93 / +1.15/+0.83 |
| v2 (defaults) | width 0.15, tint 0.80/0.50/0.48 | +0.98/+0.88, 438/1850 | +1.45/+0.97 / +1.04/+1.14 |

At v0 the trees spent most of their length under the lids: the eye map's visible d reaches only 1.61 (Tara, p99 1.5). Blue-tint debug renders (`p60/dbg`, `dbg2`, `dbg3`, 32 spp) placed the trees. A render with the new defaults (`p60/def`) reproduces v2 within 0.05 a*. Outside-eye max |diff| is 2-4.

MY GRADE (`eyes16/p60_ab-<chain>-v2.png` rows white over lit, base | variant, 1:1 for Tara; `p60_x4R-<chain>-v2-<light>.png` nearest x4 of the R eye): on Tara at 1:1 in white light, thin red lines read on the lateral sclera with no red cast; in lit they are faint. On Robert's x4 copy, the medial vessels run from the canthus toward the limbus as open, forking, tapering lines with no closed cells. This meets the item gate on shape, visibility and zone a* rise (worst +1.45, limit 2). The flag stays opt-in with v2 as defaults, and no case or replay turns it on: redness is a clinical sign that a case authors with its seed. NOT TESTED: seeds other than 0, the 55-degree views, the spouse deep_warm sclera, `--eye-lid-shade` with `--eye-vessels`, any shipped GLB (the mask is render-time only). The x4 crops are nearest-neighbour; round 17 asks for high-resolution renders when grading shipped-GLB changes, and this change ships nothing.

## Iris radius 126 px in the shipped GLBs (item 18z61, 2026-11-24, $0, adopted)

Round 17 verdict on the r114 iris: "need somewhere in-between - dont' want to give the impression of Thyroid eye disease". The radius comes from a measurement on the four shipped GLBs. `redit/p18z61/eye_cam.py --mode measure` imports a GLB in Blender, points an orthographic camera at the eyes from the front, and renders the eye material as a code image (R = UV distance d from the nearer iris centre in texture px, 1 spp, closest-texel lookup). Skin, teeth and garments render black; lash and brow materials are transparent. Per eye it reports the largest visible d in a sector straight above and straight below the pupil (`redit/p18z61/head-measure/measure.json`, 3000 x 1200 px):

| GLB | eye | up +-3 deg | up +-20 deg | down +-3 deg | down +-20 deg |
|---|---|---|---|---|---|
| kevin | L / R | 68.0 / 45.6 | 71.5 / 49.9 | 116.5 / 125.0 | 123.8 / 131.0 |
| aisha | L / R | 106.0 / 99.6 | 115.7 / 108.1 | 86.3 / 97.6 | 93.2 / 105.7 |
| partner | L / R | 100.1 / 84.6 | 104.9 / 91.7 | 106.3 / 113.7 | 113.1 / 120.8 |
| physician | L / R | 67.9 / 83.7 | 70.2 / 83.8 | 109.3 / 124.9 | 118.5 / 129.7 |

A visible d above the iris radius is visible sclera. At r114 (113.8 px) the upper lid already covers the top of the iris on every eye, so no sclera shows above the iris. Sclera shows below the iris on Kevin (both eyes), the partner's R eye (by 0.1 px) and the physician's R eye: inferior scleral show, the lid-retraction sign the verdict names. The handoff asked for no sclera above the iris; the measurement moves that to below. The radius is 126 px, the smallest whole pixel above the largest straight-down visible d (125.0, Kevin R and physician R). 126 px is a 14.2 mm iris on the posed eye, between r114 (12.8 mm) and the original 133.5 px (15.3 mm). The +-20 degree sectors still reach past 126 on Kevin R (131.0) and the physician R (129.7), at the lower lid corners away from the vertical.

`vitruvian_derive_iris_radius.py` gains `resample(src8, r_new)`, and `vitruvian_limbus_r114l.py --radius 126` resamples the 133.5 px originals to 126 px in memory, applies the same limbal ring (dark 0.35, inner 0.92, edge 0.96, outer 1.04 of the new radius), and writes `vitruvian-iris-<c>-r126l.png` (five colours, manifest `limbus_r126l`). Both tools without arguments still write the committed -r114 / -r114l bytes. `anny/iris_palette.py` points every Vitruvian entry at -r126l.

`redit/p18z61/rebuild.py` replays the four GLBs through their chains: Kevin by the S9 driver from 8108f27c0, Aisha by her top byteLineage level, partner and physician by one swap from their pre-18z51 GLBs. `redit/p18z61/ship.py` re-swaps HEAD's GLBs with `--block-key vitruvianEyeSwapR126L`, asserts each equals its chain replay, splices the sidecar block after `vitruvianEyeSwapR114L`, and moves the pins. `redit/p18z61/notes.py` restores the history comments the whole-token re-pin rewrote, prepends the 18z61 trellis notes and regenerates both ladders ("per-row live assertions held").

| GLB | eye image | GLB sha, bytes | misaligned accessor views |
|---|---|---|---|
| kevin | af49d3808f70 -> e32ea411822a | 86038c534838 -> 940a6ad7036b, 20119232 -> 20130156 | 0/48 |
| aisha | af49d3808f70 -> e32ea411822a | 367841b7f519 -> eaa0ee9e7a83, 22209268 -> 22220192 | 0/35 |
| partner | 8e0547f175bf -> 172a94277988 | 5714203c7bbf -> a9bb82d3d50b, 31758420 -> 31768444 | 0/47 |
| physician | af49d3808f70 -> e32ea411822a | d275cc6e6d9a -> 949030e91441, 12557956 -> 12568880 | 0/51 |

Re-pinned: the peds-cast constants (now VITR_BROWN_R126L / VITR_GREEN_R126L), eye-colour-is-case-driven, case-authored-iris Kevin pin, the brown-iris palette paths, unbound-texture Aisha (boundBytes 16060022 -> 16070948), applied-visemes Aisha and physician, teeth-seat measure, canonical staging, frozen supine scene plan, supine control freeze, nurse-footprint list, physician walk contact phases, eyes census (`irisTextureBytes` 658054 -> 668980), mouth census and compat rows, sternal-T classify, the Kevin manifest stage 24 note, the trellis plan rows and both ladders. Tests after rebuilding factory-station-core and asset-registry dist: the eight pin-carrying test files pass 57 of 58, run-chain.test.ts 27 of 28, and the station and evidence suites that read these GLBs 702 passed. The failures are the ones 18z59 recorded for absent inputs: nurse hide-footprint cv2 licence metadata, run-chain family-partner P1 (provider-cache hair), tearline (asset store), sclera-shade faceless refusal, hm08 mouth (Blender), the mesh2motion library. The walk contact phase test fails at the repo root on a package-relative path and passes 2/2 inside its package.

Grade renders: `eye_cam.py --mode beauty`, the GLB's own materials, an area key and a grey world, Cycles 128 spp, 2000 x 800 px eye band, HEAD (`<actor>-before.glb`, untracked) against the shipped GLB (`redit/p18z61/beauty-{before,after}`). Sheets `redit/p18z61/ab-<actor>.png`, 560 x 240 px per eye at 1:1, before | after. Changed px (any channel > 8/255): Kevin 24998, Aisha 28384, partner 30928, physician 27185; mean dL* -5.1 to -6.7, the iris now covering sclera that rendered brighter.

MY GRADE (1:1 sheets): before, a white crescent shows under the iris on both of Kevin's eyes, the partner's R eye and the physician's R eye. After, the iris meets the lower lid on all eight eyes and stays tucked under the upper lid. The ring is dark and continuous, with no grey halo. The iris looks larger in the aperture, and less so than the 133.5 px original. NOT TESTED: the glb-grade full-figure capture, blue/hazel/dark_brown -r126l in a GLB (no case actor carries them), poses other than the GLB rest pose (blink, gaze). The skin station has not followed: `eyes.VIT_TEX` stays on -r114 and `VIT_IRIS_UV` on 113.8 px. The station draws the photo inside MPFB's procedural iris disc (IrisToEyeWhiteRelation 0.39), so following means raising that input to 126 / (0.285 x 1024) = 0.4317 and moving every `IRIS_REL x EYEBALL_UV` reader (metrics, softbox target, vessel zone), then re-grading Tara and Robert.

## The skin station at the 126 px iris (item 18z62, 2026-11-24, $0, adopted)

`eyes.vitruvian_iris` sets the EnhancedEye input IrisToEyeWhiteRelation to `VIT_IRIS_REL` = 126 / (0.285 x 1024) = 0.4317 for `--eye-look iris|vitruvian`; the procedural look keeps MPFB's 0.39. `eyes.iris_uv(eyes)` returns the live relation x EyeballSize, and every former `IRIS_REL x EYEBALL_UV` reader uses it: `eye_registration`, `eye_pixel_map` (eye-map d, so `optimise.eye_metrics` zones scale with it), `_vessel_mask` and the `eye_vessels` zone, `eye_parallax`, and the softbox target in `scene.eye_catchlight`. `eye_limbus` already read the group input. `VIT_TEX` points at `vitruvian-iris-<c>-r126.png`, written by `vitruvian_derive_iris_radius.py --radius 126` (manifest `iris_radius_r126`): the -r126l bytes before the ring, since `--eye-limbus` draws the ring at render time. `VIT_IRIS_UV` = 126/1024, so the photo UV scale stays 1.0.

Probe `eyes16/p62.sh` flags (64 spp, closeup_face, `--eye-look vitruvian --eye-catchlight --eye-limbus --eye-dump`), renders `eyes16/<chain>/p62/r126`, base `eyes16/<chain>/p60/base` (same flags, 113.8 px), sheets `eyes16/p62_ab-<chain>.png` (lit, base over r126, 1:1), stats `eyes16/p62_ab.py`.

| chain | iris diameter proc = vit, mm L/R | visible iris px L/R | visible sclera px (d >= 1.02) L/R | iris L* L/R | changed px in eye box / outside |
|---|---|---|---|---|---|
| Tara t24 | 12.57/12.56 -> 14.09/14.09 | 12240/10429 -> 13661/11101 | 3540/2352 -> 2111/1681 | 17.6/18.4 -> 16.9/18.0 | 15147 / 0 |
| Robert a36 | 12.77/12.76 -> 14.33/14.32 | 10720/10634 -> 11853/11760 | 3862/3947 -> 2744/2828 | 14.9/16.5 -> 14.9/16.5 | 14419 / 0 |

MY GRADE (1:1 lit sheets against `redit/p18z61/ab-<actor>.png`): the iris meets the lower lid on Robert's eyes and stays under the upper lid, as on the shipped GLBs; the dark ring sits at the new edge with no bright annulus inside it; sclera shows both sides. Tara's crop box clips her outer canthi; her iris reads larger with the same ring. Tara with `--eye-parallax --eye-vessels` added (`p62/r126-pv`, sheet `p62/pv_ab.png`) renders without a Traceback; the pupil shifts with the refracted lookup and no sclera shows inside the iris. NOT TESTED: blue/hazel/green -r126 in the station (Tara and Robert are brown), the parallax-check ratio and vessel zone a* at the new relation, the other three chains.

## Eye plan gate 4: the adopted eye look is the render default (item 18z63, 2026-11-24, $0, adopted)

Renders lit 64 spp, `--eye-look vitruvian --eye-catchlight --eye-limbus --eye-dump` (`eyes16/p63.sh` lists the commands), numbers and sheets from `eyes16/p63_ab.py`.

| check | result | gate |
|---|---|---|
| spouse chain-sp3-r2 (green -r126, hue -0.10) iris Lab hue L/R, d 0.40-0.90 | 130.4 / 129.6, chroma 16.3 / 16.2 | ~131, no teal |
| Kevin chain-kevin3 (brown) iris Lab hue L/R | 59.0 / 59.2, L* 14.3 / 16.5 | brown |
| Tara t24 parallax ratio, 34L L/R, 34R L/R (`chain-t24/p63/{off,px}`) | 1.000 / 0.977, 0.953 / 0.897 | within 15% |
| Tara vessels at r126 (`p62/r126` vs `r126-pv`), sclera zone d > 1.15 a* rise L/R | white +1.68 / +1.41, lit +0.76 / +1.00 | <= 2 |

Front view parallax: measured -0.25 / -0.15 mm against a predicted ~0 (ratio not computed below 0.2 mm). The checker's largest dark component grows 1879 -> 4120 px on the front view because the refracted lookup joins dark crypts to the pupil; all L* < 8 px inside the iris grow 4032 -> 4548 (L), a 1.06x diameter, close to 18z46's 1.11x.

MY GRADE 1:1 (`eyes16/p63_ab-chain-sp3-r2.png`, `p63_ab-chain-kevin3.png` against `redit/p18z61/ab-mpfb-family-partner-adult.png`, `ab-mpfb-peds-nurse-kevin.png`): on both actors the iris meets the lower lid, stays under the upper lid, and the dark ring sits at the edge, as on the shipped GLBs. The spouse's green reads yellow-green where the GLB (no hue offset) reads blue-green. The station pupil is larger and darker than the GLB's grey pupil on both. In the 55-degree views (`p63_px-closeup_face34L.png`) the pupil moves to the centre of the visible iris with no sclera inside it.

Decision: `optimise/recipe.py` `EYE_LOOK = ["--eye-look", "vitruvian", "--eye-catchlight", "--eye-limbus"]` (one flag list, no numbers; the numbers stay in `blender/eyes.py`), appended by `optimise.render_views` after the shine flags. Every replays.json run has a phenotype eye_color with a Vitruvian texture (green: spouse runs 1-3; brown: the other five). Kevin rendered with the default alone vs the explicit flags: render.json notes identical, pixel residual mean 1.0/255 spread over the whole region, max 5 (render noise). `--eye-parallax` and `--eye-vessels` stay opt-in. Architecture tests 8 OK. `python3 -m optimise.replay --jobs 6`: 64 of 64 ok, 1276 s.

NOT TESTED: blue/hazel/dark_brown -r126 renders, the resident and Robert run1 chains with the default, evolve.py renders (they build their own flag list and do not take EYE_LOOK).

## The default eye look on the untested chains and colours (item 18z64, 2026-11-24, $0, no change)

Renders closeup_face lit 64 spp, render_views defaults plus `--eye-dump`, region 700 1150 1850 1500 (resident, Robert) and 700 1100 1850 1500 (Tara), placed from gridded 0.25x thumbnails of 16 spp full frames (`eyes16/<chain>/p64/grid.png`). Tara's colours use the `--eye-color` probe override. Numbers and sheets from `eyes16/p64_ab.py`; iris = eye-map d 0.40-0.90. Reference hue = the procedural `IRIS` major colour in Lab (no procedural blue exists).

| render | iris Lab hue L/R | L* L/R | chroma L/R | reference hue |
|---|---|---|---|---|
| resident chain-resident-r2 (brown) | 59.0 / 59.3 | 13.6 / 15.4 | 15.8 / 17.6 | 63.8 |
| Robert run2 chain-a36 (brown) | 59.1 / 59.0 | 14.9 / 16.3 | 16.6 / 18.2 | 63.8 |
| Robert run1 chain-vh (brown) | 59.3 / 59.2 | 14.9 / 16.2 | 16.5 / 18.1 | 63.8 |
| Tara t24, own brown (`p63/off`) | 59.4 / 58.6 | 16.9 / 17.7 | 18.8 / 20.1 | 63.8 |
| Tara t24 `--eye-color blue` | 285.5 / 287.9 | 32.7 / 33.6 | 6.1 / 5.9 | none |
| Tara t24 `--eye-color hazel` | 70.6 / 70.1 | 16.9 / 17.6 | 19.7 / 20.8 | 80.9 (minor 100.0) |
| Tara t24 `--eye-color dark_brown` | 50.1 / 50.1 | 7.5 / 8.2 | 11.4 / 12.6 | 63.9 |

MY GRADE 1:1 (`eyes16/p64_ab-chain-resident-r2.png`, `p64_ab-chain-a36.png`, `p64_ab-chain-vh.png`, `p64_colours.png` rows own/blue/hazel/dark_brown): on all three brown chains the photo iris fills the aperture to both lids with no sclera under it, the dark ring sits at the edge and the catchlight is one small highlight in the upper iris. Blue reads grey-blue with a faint lavender cast, hazel reads olive-gold and is distinct from brown, dark_brown reads dark red-brown. Each colour reads as its name. The offsets from reference are 10 deg (hazel) and 14 deg (dark_brown); green before 18z43 was 28 deg off and read teal.

Decision: no VIT_HUE_BY entry. Hazel renders at the same L* as brown (16.9 vs 16.9); its difference from brown is hue alone.

NOT TESTED: blue on a phenotype that carries it (no replays.json run has blue or hazel eyes), evolve.py renders with EYE_LOOK.

## evolve.py renders with the default eye look (item 18z65, 2026-11-24, $0, adopted)

`optimise/evolve.py` `render()` appends `recipe.EYE_LOOK`, so every evolve render (mask, lit base, children) uses the same eye as render_views. The mask render takes it too: its white-light base render is where the sclera ROI comes from, and that ROI must match the iris size of the scored renders. Its render.json notes now list `vitruvian-iris-brown-r126.png, IrisToEyeWhiteRelation 0.4317`, limbus and catchlight.

Smoke: Tara run6, base skins/t15c, `--gens 1 --lam 2`, seed 20261120, stores `redit/evolve-18z65-before` (HEAD e2977af91) and `-after`.

| | caruncle px L/R | sc_med px L/R | c0 fitness | c0 failed | c0 sclera_da L/R | c0 car_da L/R |
|---|---|---|---|---|---|---|
| before (procedural iris) | 260 / 277 | 640 / 618 | 0.420 | H7L 0.059, H8R 0.361 | 4.55 / 4.56 | 17.08 / 17.89 |
| after (EYE_LOOK) | 259 / 277 | 349 / 331 | 0.405 | H7L 0.091, H8R 0.314 | 3.26 / 3.32 | 15.22 / 16.04 |

The green caruncle mask resolves with the photo iris present (1 px change). The 126 px iris covers about 45% of the old sclera ROI. c1 went 0.388 -> 0.570 (H8R 0.352 -> 0.474); the failed set is H7 and H8 on both runs. Architecture tests 8 OK.

NOT TESTED: a full multi-generation evolve run under EYE_LOOK; whether the canthus genome defaults (t17b) still pass H4 with the smaller sclera ROI past gen 0.

## Canthus evolution under the shipped eye look (item 18z66, 2026-11-24, $0, evolve defaults moved)

`python3 -m optimise.evolve` on Tara run6, base skins/t15c, `--gens 6 --lam 5 --mu 3`, seed 20261120, store `redit/evolve-canthus-7e`. ROIs: caruncle 259/276 px, sc_med 350/331 px L/R.

| gen | best | fitness | failed |
|---|---|---|---|
| 0 | c2 | 0.3555 | H7 H8 |
| 1 | c0 | 0.221 | H7 |
| 2-5 | gen02/c2 | 0.0 | none |

The gen-0 defaults child c0 (t17b) scored 0.4215 (H7L 0.074, H8R 0.347). H4 holds on t17b with the smaller sclera ROI (sclera_da 3.24/3.32). Gens 3-5 produced seven more children at 0.0.

gen02/c2 against t17b: car_L -7.84 -> -16.0 (at the gene's lower bound), car_a 31.21 -> 29.98, car_b 16.59 -> 19.53, car_hw 2.636 -> 2.820, relief 0.383 -> 0.330, med_gain 0.580 -> 0.699, tint 0.477/0.400 -> 0.507/0.414. Measured: painted hue p5 L/R 39.4/37.9 -> 41.3/40.4, car_skin_da 5.92/7.02 -> 6.17/7.04, caruncle hue 42.6/40.2 -> 44.5/42.5 (lips 42.4).

MY GRADE, closeup_face lit, render_views defaults on chain-t24 with `--skin` override, 128 spp, region 968 1148 1592 2192 (`ab/ab-eyes.png` 1:1, `ab/ab-canthusL-x3.png`, `-R-x3.png`): the evolved caruncle is a muted salmon pink and its pink blush onto the medial skin is smaller than t17b's. Neither has a magenta commissure or a lid-rim streak. The mouth box is unchanged (0 px > 6). Holds, so `evolve.GENES` defaults move to gen02/c2 (t17c, skin `redit/evolve-canthus-7e/gen02/c2/skin`). Architecture tests 8 OK.

`recipe.CANTHUS`/`SCLERA` (evolve-canthus-6w gen03/c3), which every actor chain ships, are unchanged.

NOT TESTED: recipe.CANTHUS/SCLERA scored under EYE_LOOK; the gen02/c2 genome on Robert or any other actor.

## The shipped canthus under the eye look (item 18z67, 2026-11-24, $0, recipe moved to t17c)

`evolve.py --genome recipe|<genome.json>` scores one genome on the run's cached ROIs and exits (`recipe_genome()` inverts `express`). On Tara run6, base t15c, store `redit/evolve-canthus-7e/genome-recipe`: recipe.CANTHUS/SCLERA (evolve-canthus-6w gen03/c3) scores 0.0799 and fails H7L (car_skin_da L 5.91, needs base + 3; R 6.77 passes). t17c scored 0.0 on the same ROIs (18z66): car_skin_da 6.17/7.04.

Robert run2: both genomes built on chainbuild-a36/11-normal_base (`redit/p18z67/build.py`), rendered with render_views chain-a36 defaults, closeup_face lit, 128 spp, region 700 1100 1850 1560 (`run2/redit/p18z67/r`, `redit/p18z67/ab.py`). Canthus boxes 160x160 px: R 289 px differ by more than 2 levels (max 4), L 91 px (max 6). MY GRADE 1:1 and x3 (`ab-eyes.png`, `ab-canthus{L,R}-x3.png`): the two read the same; neither has a magenta commissure or a lid-rim streak.

recipe.CANTHUS/SCLERA move to t17c (4 dp). Five actors rebuilt from the recipe; each new chain differs from its predecessor only in the canthus step (`redit/p18z67/chaindiff.py`):

| actor | old | new (skin of record) | replay |
|---|---|---|---|
| Tara run6 | chain-t24 | chain-t25 | ok 126 s |
| Robert run2 | chain-a36 | chain-a37 | ok 144 s |
| Kevin run1 | chain-kevin3 | chain-kevin4 | ok 93 s |
| resident run1 | chain-resident-r2 | chain-resident-r3 | ok 97 s |
| spouse run3 | chain-sp3-r2 | chain-sp3-r3 | ok 95 s |

replays.json 69 entries; the 64 earlier chains embed their own canthus values and were not re-run. Station suite 31 tests OK.

NOT TESTED: H1-H8 scored on any actor but Tara (the ROI boxes are Tara's closeup_face pixels); renders of the rebuilt t25/kevin4/resident-r3/sp3-r3 skins.

## The t17c canthus on Kevin, the resident and the spouse (item 18z68, 2026-11-25, $0, no change)

Old chain (pre-t17c) vs new chain, render_views defaults, closeup_face lit, 128 spp, region 700 1100 1850 1560 (`<run>/redit/p18z68/r`, sheets `ab-eyes.png`, `ab-canthus{L,R}-x3.png` from `redit/p18z68/ab.py`). Canthus boxes 160x160 px; spouse boxes shifted (R 300, L 690, y 140 in band coords) because her eyes sit 50 px higher. Hot = mean Lab of the 40 highest-chroma pixels with hue < 50 or > 330 in the box (`redit/p18z68/hot.py`), new chain:

| actor | px > 2 levels R / L (max) | hot R L, C, h | box skin L, C |
|---|---|---|---|
| Kevin (medium_warm) | 215 (14) / 46 (4) | 41.6, 23.1, 48.6 | 40.4, 17.3 |
| resident | 120 (13) / 58 (13) | 26.1, 19.9, 38.9 | 17.3, 10.0 |
| spouse | 815 (16) / 968 (9) | 11.5, 23.6, 32.3 | 14.4, 10.3 |

Hot values moved by at most 1.5 L / 1.5 C between old and new. The L canthus is in shadow on all three; hot L there is lid skin.

MY GRADE 1:1 and x3: no magenta commissure and no lid-rim streak on any actor. Kevin and the resident: the R caruncle reads muted salmon / brown-pink, slightly less blush than old. Spouse R: the caruncle reads as a small dark red spot (L 11.5 below her skin 14.4, chroma 2.3x skin), in old and new; a pale strip on the medial lower-lid margin under it is in both. Not grey on any darker tone, so no tone-dependent target is added. The spouse's dark-red caruncle is the open defect; car_L sits at its lower bound -16 in t17c; whether it causes the darkness is untested.

NOT TESTED: Tara chain-t25 render; face34 views; H1-H8 on these actors.

## The spouse's dark-red caruncle (item 18z69, 2026-11-25, $0, no change)

canthus.py already sets caruncle L relative to the actor: target L = ring skin L (hull distance 4-8 mm, median) + car_L (-16). a and b are absolute (29.98, 19.53; C 35.8). Albedo ring skin and caruncle core (mask > 0.8) at each actor's canthus step (`redit/p18z69/skinl.py`):

| actor | ring skin L R / L | skin C R | caruncle core L, C R |
|---|---|---|---|
| Tara chain-t25 | 60.6 / 58.5 | 32.2 | 48.6, 34.9 |
| Robert chain-a37 | 54.9 / 54.9 | 21.6 | no texels |
| Kevin chain-kevin4 | 48.7 / 49.3 | 21.0 | no texels |
| resident chain-resident-r3 | 20.5 / 19.5 | 17.9 | no texels |
| spouse chain-sp3-r3 | 18.9 / 19.1 | 15.5 | 13.8, 23.1 |

The spouse's target L is 18.9 - 16 = 2.9. Probe: opt-in param `caruncle_ref_L` (one number) scales the offset by skin L / ref; ref 60 moves Tara's offset by at most 0.4 L and gives the spouse -5.0 (target 13.9). Built on chainbuild-r3/11-normal_base (`redit/p18z69/build.py`), closeup_face lit 128 spp, region 700 1100 1850 1560, old = chainbuild-r3/12-canthus (`<run3>/redit/p18z69/r`):

| spouse R | hot L | hot C | hot h | box skin L, C |
|---|---|---|---|---|
| old | 11.2 | 21.6 | 33.4 | 14.3, 9.5 |
| ref60 | 13.5 | 24.1 | 35.1 | 14.4, 9.5 |

MY GRADE 1:1 and x3: the ref60 caruncle reads as a slightly lighter red-orange patch, still red, not brown-pink. Raising L at fixed absolute a/b raises the rendered chroma. Not adopted; `caruncle_ref_L` stays in canthus.py, default 0 (off).

Kevin and the resident get no caruncle paint: the ref60 build reports 0 caruncle, plica and papilla texels and no puncta on both, with the aperture medial end u0 = -14.82 mm (spouse -10.25). Robert's caruncle core is empty too. What 18z68 graded as the Kevin and resident brown-pink caruncle is unpainted skin plus the sclera tint.

NOT TESTED: a skin-relative chroma target; why the aperture fails on the Robert, Kevin and resident meshes.

## The canthus aperture on the male meshes (item 18z70, 2026-11-25, $0)

canthus.py's FrontView marks a cell as aperture where the eye sphere is in front of the skin depth buffer. Every aperture cell on all five actors is a cell with no skin texel. On the Robert, Kevin and resident meshes (eye radius 15.0 mm) those holes form several components (`redit/p18z70/comps.py`, Kevin R): the eye opening (2048 cells, u -8.88..12.62 mm), a hole above the upper lid (413 cells, w 7.4..14.9), and a strip at the medial disc edge (59 cells, u -14.88..-14.12). `aperture()` took the 20 most medial cells over all of them, so u0 landed on the disc edge (-14.82) and the caruncle ellipse fell outside the skin. Tara and the spouse share one mesh (eye radius 14.4 mm, centre identical) whose holes sit lateral or high, so their u0 was right.

Fix: `aperture()` keeps only the largest component; other cells return u = inf so the tie order of the sort, and Tara's w0, stay unchanged. Chains t25 and sp3-r3 replay byte-identical under the new code. New chains (copies of the shipped params): Robert chain-a38, Kevin chain-kevin5 (chainbuild-recipe5), resident chain-resident-r4 (chainbuild-r4); each replays ok (153, 99, 98 s). Earlier male-mesh chains with a canthus step no longer reproduce at HEAD (chain-kevin4: albedo differs on 1123 texels, max 58).

| actor R / L | u0 mm | w0 mm | caruncle texels | plica | puncta |
|---|---|---|---|---|---|
| Robert a38 | -8.79 / -8.85 | -3.62 / -3.62 | 76 / 88 | 41 / 43 | 2 / 2 |
| Kevin kevin5 | -8.59 / -8.60 | -3.62 / -3.50 | 84 / 83 | 40 / 34 | 2 / 2 |
| resident r4 | -8.70 / -8.71 | -3.62 / -3.50 | 106 / 106 | 44 / 40 | 2 / 2 |

closeup_face lit 128 spp, region 700 1100 1850 1560, old = previous chain (`<run>/redit/p18z70/r`, `redit/p18z68/ab.py`): canthus box px changed > 2 levels R / L Robert 1395 / 1233, Kevin 1503 / 1389, resident 1382 / 1027.

MY GRADE 1:1 and x3: a pink mound now fills the medial corner on all three, clearer on R than L; no magenta, no rim streak. The resident's caruncle reads red on his dark skin, the same absolute-chroma cause as the spouse (18z69).

NOT TESTED: a skin-relative caruncle chroma target; the plica and puncta at x4.

## Skin-relative caruncle chroma (item 18z71, 2026-11-25, $0)

canthus.py param `caruncle_chroma_k` (default 0, off) caps the caruncle target chroma at ring skin chroma (hull distance 4-8 mm, median a/b) x k and keeps the target hue. The first probe was a plain multiplier (C = skin C x k) at k 1.1. Dark actors' core C fell to skin C (ratio 1.00), and Robert/Kevin lost their pink (core C 29 -> 23). One multiplier cannot hold Tara (core/skin 1.05) and Robert/Kevin (1.4) together. The cap leaves the lighter actors at the absolute target.

Caruncle core C / ring skin C, R eye. Measured with `redit/p18z71/skinl.py [k]` on builds from `redit/p18z71/build.py <k>`, each on the actor's pre-canthus step:

| actor | ring skin C | no cap | k 1.75 | k 1.5 |
|---|---|---|---|---|
| Tara t25 | 32.2 | 1.08 | 1.08 | byte-identical albedo |
| Robert a38 | 21.6 | 1.33 | 1.33 | 1.26 |
| Kevin kevin5 | 21.0 | 1.40 | 1.40 | 1.29 |
| resident r4 | 17.9 | 1.52 | 1.40 | 1.26 |
| spouse sp3-r3 | 15.5 | 1.49 | 1.22 | 1.12 |

Renders: closeup_face lit, 128 spp, region 700 1100 1850 1560. Old is the chain's canthus step (for the spouse, the final chain). Sheets from `redit/p18z68/ab.py`; renders in `<run>/redit/p18z71/r` (k 1.75) and `r15` (k 1.5). Canthus box px > 2 levels R / L at k 1.5: spouse 914 / 384 (max 14), resident 241 / 14 (max 8), Kevin 180 / 103 (max 4), Robert 15 / 30 (max 4).

MY GRADE 1:1 and x3: the spouse's bright red spot becomes a dim brown-red mound at both k, still distinct from skin. The resident at k 1.75 is unchanged (31 px) and still pink-red; at k 1.5 brown-pink and distinct. Kevin and Robert at k 1.5 keep the same pink mound. No magenta, no rim streak.

Adopted: recipe.CANTHUS caruncle_chroma_k 1.5. New chains a39, kevin6 (chainbuild-recipe6), resident-r5 (chainbuild-r5) and sp3-r4 (chainbuild-r4) differ from a38, kevin5, resident-r4 and sp3-r3 only in the canthus params. Each replays ok (93-150 s); replays.json has 76 entries. Tara keeps chain-t25. Older chains carry no caruncle_chroma_k and replay unchanged.

NOT TESTED: H1-H8 fitness with the cap; the spouse L canthus (in shadow); face34 views.

## Plica and puncta at x4 (item 18z72, 2026-11-25, $0, no change)

Skins of record (Tara chain-t25, Robert chain-a39, Kevin chain-kevin6, resident chain-resident-r5, spouse chain-sp3-r4), closeup_face lit, 128 spp, region 700 1100 1850 1560, `<run>/redit/p18z72/r/new-closeup_face_lit.png`. Crops from `redit/p18z72/crop.py`: 120 px canthus boxes x4, sheets `redit/p18z72/sheet-{R,L}-x4.png`. Zone locations come from canthus.py `--debug` flat-colour builds on each pre-canthus step, rendered the same way (`dbg-*`). These debug builds use module defaults, not recipe.CANTHUS; puncta and plica placement depend only on u0/w0 and are the same. Rendered zone pixels and Lab against a 9x9 surrounding ring in the shipped render (`redit/p18z72/zonepx.py`; masks = debug hue where the debug and shipped renders differ by > 40 levels):

| actor | plica px R / L | plica dL | papilla px R / L | pit px R / L |
|---|---|---|---|---|
| Tara | 3 / 17 | +3.3 / +7.9 | 15 / 0 | 1 / 0 |
| Robert | 0 / 8 | - / +1.0 | 1 / 0 | 0 / 0 |
| Kevin | 0 / 0 | - | 4 / 0 | 0 / 0 |
| resident | 13 / 11 | +2.0 / +1.4 | 12 / 0 | 0 / 0 |
| spouse | 35 / 28 | 0.0 / +1.4 | 5 / 4 | 1 / 0 |

Both zones lie in the lid-margin band (hull distance s -0.6..0.9 mm). On these meshes that band faces the eye. From the front it shows as a 1-2 px rim at the medial edge of the aperture (debug cyan) and a 1-2 px yellow/magenta dot on the lower margin. The upper punctum is not seen. Papilla and pit texels per eye: 6-14 and 2.

MY GRADE x4: no plica fold on any actor; the medial sclera carries the sclera.json pink tint with no edge. No punctum on any actor: no pale papilla, no dark pit, no black dot on the dark skins. No double line. The pale strip on the spouse's medial lower-lid margin (18z68) is also in her debug render, so it is base skin, not a canthus zone.

Probe (D8, one number): opt-in canthus.py param `punctum_s` (default 0.3, the old fixed value; Tara albedo byte-identical at default). The punctum candidate reach extends to s + 0.5 mm. At 1.2 on Tara (`redit/p18z72/build.py 1.2 [--debug] tara`, renders `s12`, `s12dbg`), the puncta move to s 1.05-1.31 mm. The lower papilla becomes a visible 6x2 px debug streak on the front of the lower margin. In the shipped-style render it does not read at x4: papilla target L skin + 2, C 19.8 against Tara's skin C 32.2, and the pit is 1-2 px. Not adopted.

Open: the pit target L is absolute 28.0, so on the spouse (ring skin L 18.9) and the resident (20.5) the pit paints lighter than skin. It renders 0-1 px, so it does not show today. A visible plica needs the fold on the eye surface (sclera shader), not on margin skin texels.

NOT TESTED: face34 views, where the margin faces the camera more; papilla radius or contrast probes.

## Plica relief on the eye white (item 18z73, 2026-11-25, $0, not adopted, probe reverted)

MPFB EnhancedEye takes sclera bump height from the luminance of EyeWhiteColor (node EyewhiteHeight, ShaderNodeRGBToBW, into one Bump node with Distance 1.0, Strength = IrisBumpStrength). The plica band in blender/eyes.py therefore already lowers the height by its tint. Probe: opt-in sclera param `plica_bump` added a height plateau over the plica band (same smoothstep, |x| plica_from 0.0186 -> plica_to 0.0198 m) through an EyeWhiteHeight group input (the eye_vessels socket). Tara chain-t25 skin copies with the value in sclera.json (`redit/p18z73/skins.py`), closeup_face lit 128 spp, region 700 1100 1850 1560, `<run6>/redit/p18z72/r/b<v>-closeup_face_lit.png`; eye-band diff against the 18z72 render (`redit/p18z73/diff.py`):

| plica_bump | px > 2 | max |
|---|---|---|
| 0 | 14 | 6 |
| -0.05 | 20 | 6 |
| 0.02 | 13 | 6 |
| 0.05 | 14 | 5 |
| 0.15 | 1281 | 52 |
| 0.4 | 1458 | 62 |
| 1.0 | 1521 | 63 |

The response is a step between 0.05 and 0.15. With Distance 1.0 any height step over 1.2 mm saturates the normal, so only the sign of the net slope (bump minus the tint drop) matters. MY GRADE x4 (`redit/p18z72/b<v>-sheet-R-x4.png`): at 0.15-1.0 a straight vertical bright line with a darker strip medial of it, a double line with no crescent (the edge is a constant world |x|); at <= 0.05 no change. Fails the gate on Tara; spouse not rendered; eyes.py reverted.

A plica fold on the sclera needs a curved edge (|x| varying with height) and a bump distance in mm in place of MPFB's 1.0: two numbers plus a group-level Distance change.

NOT TESTED: spouse, face34 views, Bump Distance below 1.0.

## Limbal ring as a darkening mask (item 18z74, 2026-11-25, $0, shipped)

Operator round-18 verdict: "can you blend the ring around the iris, in the green eyes it's very apprent it's grey -but if it blended it would be better - (darkening mask would be ideal)".

Cause: the Vitruvian photo carries its own grey limbus band. OKLab median over theta on the green original resampled to 126 px (`redit/p18z74/profile.py --resample`): C 5.3 at mid-iris (d 0.6-0.8, hue 159.7), 4.9 at d 0.90, 1.0-1.3 at d 0.96-1.00. Brown, blue and hazel drop at the same d (OKLCH remaps of one photo). The -r126l ring samples its colour at RING_D 0.94, inside that band, and multiplies it by 0.35, so the ring is a darkened grey: green -r126l C 1.1-1.2 at d 0.96-1.00, hue 127-134.

`eyes/vitruvian_limbus_r114l.py --mode multiply` (manifest `limbus_r126m`; dark 0.6, feather 0.12, outer 1.04; feather is the one new number): from d 0.88 to 1.0 the texel mixes toward the iris shifted outward by the feather (the texture at d - 0.12 on the same ray, so fibres continue) and is multiplied by mix(1, dark, smoothstep(0.88, 1.0, d)); past 1.0 it mixes to the sclera as before. A first probe with one sample per ray at d 0.88 drew radial streaks over the outer iris at 1:1 and was replaced. `--scratch DIR [--dark K]` writes probes without touching the manifest.

Texture profile, ring = d 0.94-1.00:

| texture | mid-iris L / C / hue | ring min L (vs mid) | ring C | ring hue |
|---|---|---|---|---|
| green -r126l | 42.3 / 5.3 / 159.7 | 30.0 (-12.3) | 1.1-1.2 | 127-134 |
| green -r126m dark 0.8 (per-ray probe) | | 37.4 (-4.9) | 4.4-5.0 | 156-157 |
| green -r126m dark 0.6 | | 34.3 (-8.0) | 4.0-4.8 | 156-159 |
| brown -r126m dark 0.8 (per-ray probe) | 39.3 / 6.3 / 53.8 | 34.7 (-4.6) | 5.3-6.0 | 51 |

dark 0.8 sat inside the 4-6 L target but its render did not read darker than the iris rim; 0.6 matches the -r126l render darkness (below) with the hue kept.

Grade: scratch GLBs (`redit/p18z74/swap.py`: the shipped GLB with the scratch PNG as its eye image, palette lookup redirected), `p18z61/eye_cam.py --mode beauty` at 3000 x 1200 px, Cycles 128 spp, shipped -r126l against the probe, `redit/p18z74/ab.py` (1:1 sheets 720 x 320 per eye, rendered OKLab radial profile), native crops `redit/p18z74/k06-<actor>-e0.png`. Rendered ring, r 118 / 124 px:

| actor, eye | -r126l L, C, hue | -r126m L, C, hue | iris r 82 L, hue |
|---|---|---|---|
| partner e0 | 37.7/36.8, 2.1/1.4, 125/96 | 37.6/37.1, 2.8/2.2, 142/133 | 45.7, 159 |
| partner e1 | 39.3/37.9, 2.0/1.1, 126/100 | 38.6/37.5, 3.0/2.7, 148/145 | 45.6, 161 |
| Kevin e1 (r 112 / 118) | 37.9/35.9, 3.9/2.9, 45/42 | 38.2/36.5, 4.3/4.3, 45/46 | 38.9, 48 |

MY GRADE (1:1): partner -r126l shows a distinct grey band round the green iris; -r126m has no grey band, the fibres run to the edge and the rim darkens to a deeper green that blends into iris and sclera. Kevin's rim reads darker brown, no grey. The rendered partner ring hue sits 12-26 deg off mid-iris (lid shadow and sclera inside the 2 px median); the texture ring is within 2 deg.

Shipped (18z61 pattern): `anny/iris_palette.py` -> -r126m; `redit/p18z74/rebuild.py` replays the four GLBs through their chains; `redit/p18z74/ship.py` re-swaps HEAD's GLBs with `--block-key vitruvianEyeSwapR126M`, asserts each equals its replay, splices the sidecars and moves the pins; `redit/p18z74/notes.py` restores the 18z61 history text and regenerates both ladders ("per-row live assertions held").

| GLB | eye image | GLB sha, bytes | misaligned accessor views |
|---|---|---|---|
| kevin | e32ea411822a -> 440649964da7 | 940a6ad7036b -> 4d67d94c3e15, 20130156 -> 20130804 | 0/48 |
| aisha | e32ea411822a -> 440649964da7 | eaa0ee9e7a83 -> 876fe435360c, 22220192 -> 22220840 | 0/35 |
| partner | 172a94277988 -> 24f980ccf73f | a9bb82d3d50b -> 6faafe8e1b95, 31768444 -> 31768820 | 0/47 |
| physician | e32ea411822a -> 440649964da7 | 949030e91441 -> 4fefde74b016, 12568880 -> 12569528 | 0/51 |

Re-pinned: VITR_BROWN_R126M / VITR_GREEN_R126M, eye-colour-is-case-driven, case-authored-iris, brown-iris palette paths, unbound-texture Aisha (boundBytes 16070948 -> 16071593), applied-visemes, teeth-seat measure, canonical staging, frozen scene plans, supine control freeze, nurse footprint, physician walk contact phases, eyes census (irisTextureBytes 668980 -> 669625), mouth census and compat, sternal-T classify, Kevin manifest stage 24 note, trellis rows and both ladders. Tests after rebuilding factory-station-core and asset-registry dist: the eight pin-carrying files 57 of 58 (nurse footprint cv2 licence metadata); run-chain, supine freeze, humanoid-bake-evidence, realism-head-evidence and trellis 406 passed, 9 failed, all absent-input failures 18z59 recorded (run-chain family-partner P1, tearline, sclera-shade faceless refusal, hm08 mouth).

NOT TESTED: blue, hazel and dark_brown -r126m in a GLB (no case actor carries them); Aisha and the physician rendered (same brown image as Kevin); the skin station's render-time ring (`--eye-limbus`) is unchanged; glb-grade full-figure capture.

## Iris radius below 126 px (item 18z75, 2026-11-25, $0, not shipped, trade-off staged for the operator)

Operator round-18 verdict: iris SMALLER than 14.2 mm (126 px), toward 12.8 mm (114 px). Gate: ship only a radius with no inferior scleral show on any eye.

The `eye_cam.py --mode measure` code image is UV distance only, so the show at any radius comes from one measure per GLB, independent of the iris texture. Re-measured on the four shipped -r126m GLBs (`redit/p18z75/run.py <actor> measure`): every sector value equals the 18z61 table. `redit/p18z75/show.py` reads the measure EXR and counts, per eye and radius R, the visible eye pixels with d > R straight down the pupil column (vertical gap, rendered px at 3000 x 1200) and within +-30 deg of straight down (sector px):

| GLB, eye | straight-down max d | vertical gap px at R 114 / 118 / 120 / 122 / 124 / 126 | +-30 deg sector px at R 114 / 120 / 124 / 126 |
|---|---|---|---|
| kevin L | 116.5 | 3 / 0 / 0 / 0 / 0 / 0 | 925 / 306 / 99 / 54 |
| kevin R | 125.0 | 12 / 7 / 5 / 3 / 1 / 0 | 2025 / 1306 / 808 / 564 |
| aisha L, R | 86.3, 97.6 | 0 at every R | 0 at every R |
| partner L | 106.3 | 0 at every R | 73 / 0 / 0 / 0 |
| partner R | 113.7 | 0 at every R | 672 / 211 / 51 / 13 |
| physician L | 109.3 | 0 at every R | 306 / 94 / 32 / 15 |
| physician R | 124.9 | 11 / 6 / 4 / 2 / 0 / 0 | 1867 / 1131 / 625 / 377 |

No radius below 126 clears the gate: Kevin R's lower lid sits at d 125.0 below the pupil, so 124 leaves a 1 px strip and 120 leaves 5 px (physician R 4 px). The sector counts at 126 are the lower-lid corners away from the vertical, present in the shipped GLBs.

Trade-off renders: `eyes/vitruvian_limbus_r114l.py --radius 120 --mode multiply --scratch redit/p18z75` (-r120m, the 18z74 ring recipe), `redit/p18z75/swap.py <actor> <colour> r120m` (scratch GLB, palette redirected), `redit/p18z75/run.py <actor> beauty r120m` (eye_cam beauty, Cycles 128 spp, 3000 x 1200 px, shipped -r126m vs -r120m), `redit/p18z75/ab.py` sheets `redit/p18z75/ab-<actor>-r120m.png` (1:1, 720 x 320 per eye, 126 | 120) and `redit/p18z75/inferior-R.png` (1:1 strip under Kevin R and physician R). Changed px: Kevin 35206, physician 39615, partner 42957, Aisha 41975.

MY GRADE (1:1): at 120 the iris reads smaller on all eight eyes and the ring recipe holds. On Kevin R and the physician R a thin white strip opens under the iris at the centre of the lower lid; at 126 the iris meets the lid. Aisha and the partner show no strip at 120. Both renders show a pale band of sclera beside the iris at the lateral and medial sides, unchanged by the radius.

Not shipped; the GLBs, palette and pins stay on -r126m. The choice is the operator's: 120 (13.5 mm) with the strip on two eyes, 126 with no strip, or a per-actor radius (Aisha and the partner hold at 120; Kevin and the physician need 126). NOT TESTED: 122 and 124 renders (gap 3 and 1 px by measure); blink and gaze poses.

## Runtime pupil check (item 18z76, 2026-11-25, $0, no GLB change)

Round-18 verdict: check the grey pupil (eye_cam Cycles 49-78/255, texture 2/255) in the runtime before any GLB change.

The shipped eye is one `MeshStandardMaterial` (`mat_makeclothes_library_eyes_*`): roughnessFactor 0.5, metallic 0, default F0 0.04, envMapIntensity 1, sRGB base texture, no cornea mesh, no clearcoat or transmission. `redit/p18z76/run.ts` loads the shipped Kevin and partner GLBs with three 0.184 (the runtime version; stock GLTFLoader, the eye material carries no skin-shade extension) in headless Chromium, frames both eyes at 1600 x 700, and renders each rig; a mask pass classes every eye pixel by its own texel (pupil linear L < 0.0037, sclera > 0.30, iris between) so the rendered means are per texture class. Rigs: `studio-capture` (model-vetting-studio candidate-capture: ambient 1.5 + two directionals, no tone map, no env), `portrait` (isolated-subject studio override at the vitruvian-compare values: ACES, RoomEnvironment PMREM at environmentIntensity 0.3), and ablations of `portrait`.

Pupil mean sRGB (screen L / R), 1263-1343 pupil px per eye:

| rig | Kevin pupil | partner pupil | partner iris G | partner sclera R |
|---|---|---|---|---|
| studio-capture | 11 / 19 | 16 / 22 | 78 / 81 | 150 / 142 |
| portrait (ACES, env 0.3) | 17 / 18 | 33 / 36 | 84 / 85 | 167 / 165 |
| portrait-noenv | 1 / 1 | 2 / 3 | 40 / 42 | 107 / 101 |
| portrait-notone (env 0.3, no ACES) | 34 / 36 | 49 / 52 | 88 / 88 | 154 / 152 |
| portrait-env1 (env 1.0) | 48 / 51 | 81 / 87 | 141 / 141 | 214 / 214 |
| portrait-env1, eye roughness 0.1 | 12 / 10 | 15 / 19 | 134 / 134 | 213 / 213 |

The grey is the environment's specular lobe on the roughness-0.5 eye: with no env the pupil renders at its texture value (1-3), at env 1.0 it reaches 48-87 (the eye_cam range under Blender's world), and roughness 0.1 at the same env takes it back to 10-19 while the iris and sclera move by at most 7. ACES lowers the pupil (34-52 without it), so the tone map is not the cause. In the glb-grade capture path there is no env map and the pupil is near-black.

MY GRADE (1:1 sheets `redit/p18z76/r/<actor>-sheet.png`, rows in table order): studio-capture pupil black. Portrait: pupil dark with a soft grey haze over its upper half that spills onto the upper iris, Kevin less than the partner. Env 1.0: the pupil reads mid-grey on the partner, a milky veil over pupil and upper iris on both. Roughness 0.1: pupil black on both, the veil collapses into one sharp catchlight (the partner's is a large square, the RoomEnvironment light box), iris fibres clearer.

Material input: `pbrMetallicRoughness.roughnessFactor` 0.5 on the eye material, applied to a single surface that stands in for both cornea and iris. Proposed probe (one number): eye roughnessFactor 0.5 -> 0.1 on a scratch Kevin and partner GLB, re-measured with this probe at env 0.3 and 1.0 and with eye_cam beauty at 3000 px; adopt only if the sclera does not read glassy at 1:1. NOT TESTED: the ui-xr station scene (raised_hemisphere_ground plus rig overlay, no env map per the room-generate test), the Aisha and physician GLBs, the skin-shade plugin on the face skin (stock loader here).

## Eye roughness 0.5 -> 0.1 (item 18z77, 2026-11-25, $0, shipped)

`redit/p18z77/patch.py` writes scratch Kevin and partner GLBs with the eye material's roughnessFactor at 0.1 and 0.2 (JSON chunk only; "0.5" and "0.1" are the same length, so GLB byte counts do not move). `redit/p18z76/run.ts` gained optional args `<glb-dir> <tags> <out-dir> [rigs]` and re-measured them; `redit/p18z77/run.py` renders p18z61/eye_cam.py beauty at 3000 px; `redit/p18z77/ab.py` writes 1:1 sheets and the pupil-core luma (disc r 20 px about the eye centre).

Runtime pupil mean sRGB (screen L / R), three 0.184:

| rig | Kevin 0.5 | Kevin 0.1 | Kevin 0.2 | partner 0.5 | partner 0.1 | partner 0.2 |
|---|---|---|---|---|---|---|
| studio-capture (no env) | 11 / 19 | 1 / 2 | 2 / 3 | 16 / 22 | 1 / 1 | 2 / 3 |
| portrait (ACES, env 0.3) | 17 / 18 | 2 / 1 | 2 / 2 | 33 / 36 | 3 / 5 | 9 / 13 |
| portrait-env1 | 48 / 51 | 12 / 10 | 13 / 12 | 81 / 87 | 15 / 19 | 30 / 36 |

Sclera means move by at most 2, iris medians by at most 10 (the veil leaving it). Cycles eye_cam pupil-core luma p50, eye 0 / eye 1: Kevin 48 / 62 -> 21 / 22 at 0.1 (24 / 32 at 0.2); partner 65 / 73 -> 23 / 25 (35 / 50 at 0.2); Aisha 69 / 77 -> 24 / 30; physician 50 / 65 -> 22 / 22. Pixels changed outside a 160 px disc: 1-228 per eye, all catchlight spill on the iris edge or the lid line.

MY GRADE 1:1 (`redit/p18z77/rt/<actor>-sheet.png` runtime rows studio / portrait / env1 x columns 0.5 / 0.1 / 0.2; `redit/p18z77/ab-<actor>.png` Cycles): at 0.1 the pupil is black on all four actors in both renderers; the grey veil collapses into one sharp catchlight (partner and Aisha a hard-edged softbox rectangle on the upper iris, partly over the pupil; Kevin and physician a strip under the upper lid); the sclera looks the same as at 0.5, not glassy; iris fibres read clearer. At 0.2 the partner keeps a soft haze over the pupil (runtime p90 22-36, Cycles p50 35-50), so 0.1 ships.

Shipped: `eyes/apply_vitruvian_eye_texture.py` sets `EYE_ROUGHNESS = 0.1` on the eye material it already rewrites and records `eyeRoughnessFactor` in its sidecar block; all four cast GLBs reach the shipped bytes through this tool, so `redit/p18z77/rebuild.py` (chain replays) and `redit/p18z77/ship.py` (block key `vitruvianEyeRoughness010`, re-swap of HEAD asserted equal to the replay) agree. GLB shas: Kevin 4d67d94c3e15 -> 55cfab1ce3f0, Aisha 876fe435360c -> e6c5d4aeafab, partner 6faafe8e1b95 -> f570806a2c72, physician 4fefde74b016 -> 1ba048bc9d54; bytes unchanged. Pins moved in 14 consumers (GLB and sidecar shas); `trellis/repin-decimation-rows.py` re-pinned OK. Tests: the re-pinned vitest suites pass after an asset-registry dist rebuild except absent store inputs (tearline, hair .mhclo), the cv2 licence string and two tool-usage checks, none touching the eye material. NOT TESTED: the ui-xr station scene in a live app, the MPFB materializer's own eye roughness (the 0.5 is set upstream of this byte stage; a full rebake would re-emit it until the materializer carries the same value).

## Iris edge 126 -> 120 px shipped (item 18z79, 2026-11-25, $0, shipped)

Operator verdict round 19: ship the 13.5 mm iris. `eyes/vitruvian_limbus_r114l.py --radius 120 --mode multiply` writes the five -r120m PNGs and manifest `limbus_r120m`; brown d838dfc65ddb and green e30d239a4418 equal the 18z75 scratch files byte for byte. `iris_palette` paths move -r126m -> -r120m; the 18z74 darkening mask (dark 0.6, feather 0.12) and EYE_ROUGHNESS 0.1 are unchanged.

`redit/p18z79/rebuild.py` replays the four chains (Kevin S9 driver, Aisha byteLineage argv, partner and physician one swap on the pre-18z51 GLB); `redit/p18z79/ship.py` re-swaps HEAD with block key `vitruvianEyeSwapR120M` and asserts each GLB equals its replay; `redit/p18z79/notes.py` restores the 18z74 history text and regenerates the ladders.

| actor | GLB sha | bytes |
|---|---|---|
| Kevin | 55cfab1ce3f0 -> ea2661ddfc57 | 20130804 -> 20125156 |
| Aisha | e6c5d4aeafab -> fb93cee59072 | 22220840 -> 22215192 |
| partner | f570806a2c72 -> 6d2cd4b2dad6 | 31768820 -> 31763432 |
| physician | 1ba048bc9d54 -> a77ae5df4995 | 12569528 -> 12563880 |

Brown eye image 669625 -> 663979 B (Aisha boundBytes 16071593 -> 16065947); misaligned accessor views 0 on all four. Pins moved in the 18z74 consumer set (peds-cast constants now VITR_BROWN_R120M / VITR_GREEN_R120M, brown-iris palette paths, unbound-texture, visemes, canonical staging, nurse footprint, supine freeze, census, ladders, Kevin manifest stage 24 note); asset-registry dist rebuilt.

Skin station: `blender/eyes.py` VIT_IRIS_UV 126/1024 -> 120/1024 (VIT_IRIS_REL 0.4317 -> 0.4112) and VIT_TEX -> the unringed -r120 set (`eyes/vitruvian_derive_iris_radius.py --radius 120`, manifest `iris_radius_r120`).

Tests (humanoid-bake, realism-head, humanoid-chain, garment eye-colour, canonical staging, nurse footprint, supine freeze): 464 passed; failures are the known absent inputs only (run-chain partner P1 provider-cache hair, hm08 mouth bake, sclera faceless-image refusal, tearline store inputs, nurse cv2 licence string). The 18z75 measure stands: a 4-5 px sclera strip under Kevin R and physician R at rest. NOT TESTED: a render of the shipped GLBs (the image was graded at 3000 px in 18z75 at roughness 0.5, the roughness in 18z77 at r126m); skin station renders and chain replays at 120 px; the eight unswapped generated-humanoids GLBs from 18z78.

## Catchlight size in the eye_cam rig (item 18z80, 2026-11-25, $0, grading rig only)

The hard rectangle on the upper iris is the eye_cam beauty key: one AREA light, 12 W, size 0.6 m, 1.0 m from the eye centre at (+0.25, front 0.9, +0.35) m. No GLB changes. `redit/p18z61/eye_cam.py` gains `--key-size` and `--key-z`; `redit/p18z80/run.py <actor> <size>[z<height>]` renders the shipped -r120m GLBs (roughness 0.1, the first render of that combination) at 3000 px, and `redit/p18z80/ab.py` writes the 1:1 sheets `redit/p18z80/ab-<actor>.png`.

MY GRADE 1:1 (key size / height in m):

| actor | 0.6 / 0.35 (old) | 0.3 / 0.35 | 0.15 / 0.35 | 0.3 / 0.2 | 0.3 / 0.1 |
|---|---|---|---|---|---|
| partner | pale square over the upper iris, reaches the pupil edge | compact bright patch, clear of the pupil | small spot | patch touches the pupil (R) | square touching the pupil |
| Aisha | pale square, reaches the pupil | compact patch, clear | small spot | patch touches the pupil (R) | square on the pupil edge |
| physician | dim band under the lid (L), pale square (R) | none (L), thin strip under the lid (R) | as 0.3 | strip (L), patch (R) | patch beside the pupil, both eyes |
| Kevin | sliver under the lid (R) | none | none | none (L), strip (R) | small patch (L), patch (R) |

The upper lid hides the reflection on Kevin and the physician at 0.35 m height; a 0.1-0.2 m key brings it out from under the lid and puts it on the pupil edge of the partner and Aisha. No single height gives every actor a catchlight clear of the pupil. Adopted: eye_cam default key size 0.6 -> 0.3 m, height unchanged. 0.15 m reads as a point and sharpens lower-lash shadows. NOT TESTED: the runtime rigs (their catchlight comes from RoomEnvironment and scene lights, not this key); a per-actor key height.

## Kevin's inner-corner streak (item 18z81, 2026-11-25, $0, no change)

The round-18 streak (operator: "fix both") is the empty canthus wedge on chain-kevin4: 18z69 measured 0 caruncle texels on Kevin (aperture u0 -14.82 mm), so the wedge from the right inner corner up onto the lid kept pale lid skin. `redit/p18z81/crop.py` crops x 960-1200, y 1200-1460 of closeup_face lit (kevin4 = `<run>/redit/p18z70/r/old`, kevin6 = `<run>/redit/p18z72/r/new`), sheets `redit/p18z81/r/k6-{1x,x3}.png`:

| chain | wedge L / a / b / C | lid skin L / a / b / C |
|---|---|---|
| kevin4 | 35.2 / 10.2 / 11.7 / 15.5 | 28.2 / 11.3 / 13.9 / 17.9 |
| kevin6 | 32.7 / 11.8 / 11.7 / 16.6 | 28.2 / 11.3 / 13.9 / 17.9 |

MY GRADE 1:1 and x3 (cubic): kevin4 shows a pale grey diagonal wedge; kevin6 shows a pink caruncle mound with a darker fold edge above it and no grey streak. The 18z70 aperture fix closed it; no change in this item.

Shipped GLB (`redit/p18z80/r/*-k0.3.png`, inner corners 1:1 via `redit/p18z81/glbcrop.py`, sheets `redit/p18z81/r/glb-inner{,-partner}.png`): the GLBs do not carry the minimax chain skin. Their inner corners show faceted triangles with hard shading edges (a dark diagonal along the upper fold on Kevin R, flat planes on Kevin L), and the partner shows the same facets, so it is the shared MPFB canthus geometry, not a Kevin texture defect. NOT TESTED: whether the facets come from flat normals, a missing subdivision, or the eye_cam light; the runtime view of the same corner.

## Vitruvian eyes on the unswapped live cast (item 18z82, 2026-11-25, $0, three shipped)

Of the eight 18z78 GLBs at eye roughness 0.5 with the MPFB pack iris, `xr-scene/humanoid-runtime-asset-url.ts` loads five: clinical-nurse-adult (ED and OB nurse), gown-adult-patient (inpatient-gown pool), gown-ed-robert-hayes (ED patient), peds-patient-child (peds patient), street-adult-male (street-casual pool). gown-inspect and viseme-inspect are inspection assets; the peds parent loads `candidates/mpfb-peds-parent-aisha.motion-bind.glb`, not `mpfb-peds-parent-aisha.glb`. Colour = the pack id of each GLB's MPFB eye image (`redit/p18z82/scan.py`): nurse blue, the other four brown or green.

`redit/p18z82/run.py`: eye_cam beauty 3000 px, HEAD GLB vs a swapped copy (`apply_vitruvian_eye_texture.py --colour <pack id>`), sheets `redit/p18z82/ab-<actor>.png`. MY GRADE 1:1 on all five: the pupil goes from grey to black, the brown iris from red-brown to brown, the blue and green from flat procedural fibres to the photo iris with one catchlight; the sclera matches the four cast GLBs (18z80 partner sheet).

| actor | GLB before -> after | shipped |
|---|---|---|
| clinical-nurse-adult | ce10321833f9 12477104 -> e8d75a68ba4c 12469880 | yes, as stage 3 of its chain |
| gown-adult-patient | 107d7ec95174 10316520 -> ed7ed1003e67 10369932 | yes, new byteLineage level |
| street-adult-male | 5acd5f16fc90 20738460 -> 32d9c6edf7be 20791828 | yes, new byteLineage level |
| gown-ed-robert-hayes | d0c15d7166cd | no |
| peds-patient-child | 82bd15663737 | no |

The nurse's top byteLineage level is `nurse-vneck-chain.py`; it takes `--eye-colour` (stage 3, as Kevin's S9 chain) and its derivationArgv gains `--eye-colour blue`; the registry lists eye-image under its mutations. gown-adult-patient and street-adult-male get a level from `redit/p18z82/lineage_level.py` (p18z51 pattern, pre-image 62e06196b). Robert and the child carry an `apply_hair_material_maps.py` level on top; an eye-swap level above it is a second stacked post-export level, which the teeth T3 peel ("peel at most once") and the garment peel-depth contract ("robert reaches the bake in 2 peels") refuse. `redit/p18z82/unship.py` restored both to HEAD. Pins moved by `redit/p18z82/ship.py`; nurse test pins (eye image sha, JSON shape hash, stage-2 sha) edited by hand.

Tests: 12 files, 149 passed, 1 failed: the nurse footprint measure's cv2 licence reads 'unknown' (environment, no GLB input). NOT TESTED: the runtime view of the three; Robert and the child need either a combined maps+eye level or a contract that peels two registered image-only levels.

## Faceted inner corners on the shipped GLBs (item 18z83, 2026-11-25, $0, no GLB change)

The 18z81 facets are coarse geometry. `redit/p18z83/normals.py` reads the mpfb_skin_ NORMAL accessors within 15 mm of each globe's medial-most vertex, welded by position:

| GLB | body prim verts / tris | welds | edge mm p50 / max | split welds | flat welds | incident-face spread p50 / max deg | welds >= 60 deg |
|---|---|---|---|---|---|---|---|
| Kevin (face_preserving_selective_decimated) | 3651 / 5771 | 16 / 24 | 7.0 / 13.0, 7.1 / 13.7 | 0 | 0 | 49.8 / 150.2, 48.6 / 132.7 | 5 / 8 |
| partner (unoptimized_post_blender_glb) | 4715 / 7461 | 45 / 43 | 4.8 / 10.3, 5.0 / 9.4 | 0 | 0 | 34.2 / 139.5, 37.1 / 117.3 | 14 / 9 |

Normals are smooth (one normal per weld, none equal to its face normal); the faces meeting at the canthus are 5-7 mm triangles at 34-50 deg median dihedral, so interpolated shading changes across each triangle and the planes read as facets. Neither body is the materializer's Catmull-Clark subdivided body.

`redit/p18z61/eye_cam.py` gains `--body-subdiv N` and `--terminator X` (mpfb_skin_ objects only); `redit/p18z83/run.py` and `ab.py` write 1:1 inner-corner sheets `redit/p18z83/ab-<actor>.png`. MY GRADE 1:1:

| variant | Kevin | partner |
|---|---|---|
| base | knife-edge lid wedge past the globe, flat planes | dark triangular flap (R), flat planes (L) |
| shadow terminator offset 0.5 | same as base | not rendered |
| subdiv 1 at render | not rendered | facets gone, corner rounded; lower lid pulls off the globe and shows a stepped sclera edge |
| subdiv 2 at render | facets gone; lid pulls back, lashes float off the margin | as subdiv 1, smoother |

Runtime (`redit/p18z76/run.ts`, three 0.184, studio-capture and portrait rigs, `redit/p18z83/rt`): Kevin shows the same angular wedges at both inner corners and planes on the nose bridge; the partner shows a straight crease from the R inner corner and a polygonal lower-lid line. Pupils 1-4 (unchanged from 18z77).

A render-time subdiv is not a fix: it shrinks the lid margin off the 96-vert globe and away from the lashes. NOT TESTED: a GLB baked through the materializer's subdivided-body path (lids, lashes and globe fitted after the subdiv), and whether Kevin's decimation rung keeps the pre-decimation canthus density.

## Canthus facets come from decimation of the body mesh (item 18z84, 2026-11-25, $0, no GLB change)

No committed generated-humanoids GLB went through the subdivided-body path. `redit/p18z84/scan.py` counts mpfb_skin_ verts/tris per GLB and per committed revision (`--history`); the densest shipped body is the child at 11,075 / 19,802, and the materializer's subdiv default (2026-09-18, 26,756 -> 107,024 body tris) never reached the folder. Body density history:

| actor | last undecimated revision | verts / tris | reducing commit | after |
|---|---|---|---|---|
| Kevin | 435d85314 (2026-09-11) | 10,865 / 19,242 | f6b335392 HB-05 face-preserving rung, ratio 0.3 | 3,651 / 5,771 |
| partner | f8db140dc (2026-08-26) | 11,519 / 20,236 | 0f1d0b9c6 #695 meshopt in the humanoid pipeline | 4,997 / 8,094, now 4,715 / 7,461 |

`iterate-optimize.ts` excludes meshes by name (`FACE_RE = /eye|brow|lash|teeth|tongue/i`); the eyelid and canthus skin is in the body mesh (`mpfb_<actor>_body`), so the face-preserving rung simplified it. The partner's sidecar says `unoptimized_post_blender_glb` and its body was reduced anyway.

`redit/p18z83/normals.py`, 15 mm around each canthus:

| GLB | welds | edge mm p50 / max |
|---|---|---|
| Kevin 435d85314 (undecimated) | 190 / 190 | 2.5 / 5.9 |
| Kevin shipped | 16 / 24 | 7.0 / 13.0 |
| partner f8db140dc (undecimated) | 163 / 163 | 2.5 / 6.7 |
| partner shipped | 45 / 43 | 4.8 / 10.3 |
| physician shipped | | 5.6 / 12.9 |
| OB Aisha shipped | | 5.1 / 10.8 |

MY GRADE 1:1, eye_cam beauty 3000 px (`redit/p18z84/ab-kevin.png`, `ab-partner.png`, shipped row from `redit/p18z83/r`): undecimated Kevin has a smooth inner corner with a small caruncle fold, lower lid on the globe, no wedge; undecimated partner has a smooth corner (that revision carries the August slab lashes and pale skin, so only the corner geometry compares). Runtime, three 0.184 portrait rig (`redit/p18z84/rt/*-predec-portrait.png` against `redit/p18z83/rt`): both undecimated heads show almond lids with no inner-corner wedge; the shipped ones show the wedges and the polygonal lid line. Pupils undecimated Kevin portrait p50 10-11.

The fix is a face-locked decimation, not a subdivided rebake. meshoptimizer 1.0.1 (installed) exposes `simplifyWithAttributes(..., vertex_lock)`. Rebake chain `chain-facelock`, not started: (1) `iterate-optimize.ts --face-preserving` locks body-primitive vertices whose dominant JOINTS_0 joint is the head or a face joint, so the face skin keeps the 2.5 mm MPFB topology and the rest of the body takes the ratio; (2) per decimated cast actor, run it on the last undecimated pre-image (Kevin 435d85314; the partner needs the #695 pipeline step locked the same way and a re-bake, because f8db140dc predates its 2026-09-12 re-bakes) and replay every later byteLineage level in its sidecar on top, each level's chain replay equal to its own output as in 18z79; (3) re-grade with `redit/p18z84/run.py` + `ab.py` and the runtime rig; (4) re-pin consumers. NOT TESTED: which post-decimation levels address body vertices by index (they would need a re-run, not a byte replay), and the tri budget after the lock.

## Face-locked decimation rung (item 18z85, 2026-11-25, $0, not shipped)

`iterate-optimize.ts --face-preserving --face-lock <mesh-regex>`: on matching meshes, a vertex whose dominant JOINTS_0 joint is `head` or a skin joint under it (MPFB: jaw, eye.*, orbicularis*, levator*, oris*, ...; joints 77-136 of Kevin's 137) is passed to meshoptimizer `simplifyWithAttributes` as `vertex_lock`; other primitives keep `simplifyPrimitive`. Run on Kevin's undecimated pre-image `redit/p18z84/glb/kevin-435d85314.glb`, ratio 0.3, `--face-lock '_body$'`; control is the same run without the flag. Output bytes repeat (sha 484c2b4fe16d on two runs).

| rung | total tris | body skin verts | locked verts | canthus welds (15 mm) | edge mm p50 / max |
|---|---|---|---|---|---|
| undecimated 435d85314 | 119,232 | 10,865 | | 190 / 190 | 2.5 / 5.9 |
| control (no lock) | 68,100 | 3,651 | | 16 / 24 | 7.0 / 13.0 |
| face-locked | 70,873 (+4.1%) | 4,606 | 4,269 | 190 / 190 | 2.5 / 5.9 |

The control equals the shipped f6b335392 body on every accessor (`redit/p18z85/prims.py`). In the locked rung the seven hidden-mask primitives are accessor-identical to f6b335392; only primitive 0 (skin) changes.

MY GRADE 1:1, eye_cam beauty 3000 px (`redit/p18z85/ab-kevin.png`, rows undecimated / locked / control): the locked inner corners match the undecimated ones (smooth corner, caruncle fold, lower lid on the globe); the control shows the wedge and the eye white cut by straight edges. Runtime three 0.184 portrait (`redit/p18z85/rt/mpfb-peds-nurse-kevin-{lock,nolock}-portrait.png`): locked has almond lids with no inner-corner wedge and no faceted brow or nose planes; the control has both. A straight vertical sclera edge at each lateral corner shows in both (globe geometry, untouched by the lock).

Kevin's levels after f6b335392 (`redit/p18z85/levels.py` hashes every body accessor per committed revision):

| level | body bytes | depends on body by | over a re-decimated body |
|---|---|---|---|
| 881b3c781 S9 collar/sleeve unhide (stage 22) | rewritten | triangle ids on hidden primitives 1, 4, 7 (`SELECTED`, 126 tris) | ids hold: those primitives are accessor-identical in the locked rung |
| 59980e7f6 lash follow r8 | unchanged | seat triangles and lid morph deltas of the body | re-run; the lid has more triangles |
| 0459e4ae2 teeth swap + viseme coupler, b042f849c teeth decimate, 9f2934536 teeth retreat | unchanged | body viseme targets near the lips (ray hits, 6 mm lead window) | re-run; lip vertices are locked, triangles differ |
| d5496bf5b, 0ed4fcfc7, 1c5027169 skin normal / albedo bakes, S9 stage 23 inpaint | unchanged | UV-space textures baked from the body | re-run or reuse; UVs of locked vertices are unchanged |
| 1225b8f95, 4716d0bfd garment smooth / weld; 3969ae031 palette; 8108f27c0 hair colour; 48f258ec8..83fc5095a eye swaps; 32e58c3ff, 91aa4b5d3, 7d71273e3, c743aab61 extras, walk, breast keys | unchanged | none (garments, materials, eyes, animation channels) | byte replay |

No level stores a body vertex index into primitive 0. NOT TESTED: the chain replay itself (step 2 of chain-facelock), the partner (#695 step), skinned deformation of the locked face under the walk and viseme clips.

Correction (item 18z86): the 70,873-tri rung collapsed the unlocked body. Its ratio target counted the locked head, so meshopt took the unlocked part down to its error limit: body primitive 0 hands (|x| > 0.4 m) 1,676 -> 55 tris, torso/arms 2,462 -> 157, 9 nonmanifold edges in hands and elbows. The 18z85 grade looked at the face only. The rung is replaced in 18z86.

## Face-locked Kevin built through his levels (item 18z86, 2026-11-25, $0, not shipped)

`simplifyPrimitiveLocked` (iterate-optimize.ts) now applies the ratio to triangles with no locked corner and keeps the rest at full count. Rebuilt from `redit/p18z84/glb/kevin-435d85314.glb`, ratio 0.3, `--face-lock '_body$'`: 73,874 tris, body primitive 0 6,583 verts, 4,269 locked, rung in `redit/p18z86/glb`. f6b335392's rung input is 435d85314 (f362ca449d82), and the control rung equals f6b335392 byte for byte (fc5f285c79a1).

Body primitive 0 by band (`redit/p18z86/budget.py`):

| body prim 0 | verts | tris | head > 1.50 m | torso/arms | hips/legs | hands |x| > 0.4 | nonmanifold skin edges |
|---|---|---|---|---|---|---|---|
| shipped ea2661ddfc57 | 3,651 | 5,771 | 1,802 | 2,462 | 898 | 1,676 | 0 |
| 18z85 rung | 4,606 | 8,544 | 8,219 | 157 | 84 | 55 | 9 |
| 18z86 rung | 6,583 | 11,545 | 8,298 | 1,954 | 750 | 1,302 | 0 |
| undecimated 435d85314 | 10,865 | 19,242 | 8,436 | 8,460 | 1,390 | 7,026 | 0 |

Build (`redit/p18z86/{graft,lash,couple,s9}.py`). Every level after f6b335392 leaves body primitive 0 unchanged (`p18z85/levels.py`), so the locked primitive 0 is grafted into a later revision and only the body-reading levels are re-run:

| level | action | control on unmodified bytes |
|---|---|---|
| body-blind levels f6b335392..8108f27c0 | carried by grafting primitive 0 into 8108f27c0 | graft with the control rung equals 8108f27c0 on every accessor and image |
| 59980e7f6 lash follow r8 | `repack_lash_follow.py` on the graft with the 59980e7f6^ lash restored | reproduces the shipped lash accessors exactly |
| teeth coupler (0459e4ae2) | `couple-fitted-teeth-to-lip-viseme.ts` in place | fixed point on 8108f27c0 (0 accessor diffs); on the locked body the teeth targets also come out unchanged |
| teeth swap / rest clearance / tongue / decimate | not re-run; the swap scratch bake (`~/.grok/worktrees/station-teeth/.../swap1/scratch`) no longer exists | |
| d5496bf5b, 0ed4fcfc7 skin normal bakes | not re-run: `rebake_actor_skin_normal.py` builds a fresh undecimated MPFB body and reads the GLB only for its sha and material name | |
| 881b3c781 S9 chain | unchanged argv reproduces HEAD ea2661ddfc57 from 8108f27c0; on the locked graft stage 22 refuses ("prim 1 face 196 outside the rule moved set"): its rule ray-tests against primitive 0 as occluder | S9 output on primitives 1-10, the inpainted skin and the eye image do not read primitive 0, so the final graft is HEAD + locked primitive 0 + re-run lash |

Result `redit/p18z86/work2/kevin-facelock.glb` (65265a0e7fd1, 22,001,964 B, 108,311 tris vs shipped 102,537, +5.6%). Against shipped HEAD it differs in body primitive 0 and the lash POSITION/closure targets only; images (Vitruvian -r120m brown iris, eye roughness 0.1, inpainted skin) are byte-equal.

| gate | shipped | 18z86 build |
|---|---|---|
| canthus edges p50 / max mm (`p18z83/normals.py`, 15 mm) | 7.0 / 13.0, 7.1 / 13.7 | 2.5 / 5.9 both eyes, welds 190 / 190 |
| runtime portrait visible sclera px L / R | 5,840 / 6,927 | 6,789 / 7,388 |
| visible skin open edges / nonmanifold (`seam.py`) | 891 / 0 | 855 / 0 |

MY GRADE 1:1. Eye_cam beauty 3000 px (`redit/p18z86/ab-kevin.png`, shipped over locked): shipped inner corners are flat triangular wedges with a straight upper-lid edge; locked corners are rounded, the lid sits on the globe, and the upper lashes follow the curved margin. Runtime three 0.184 portrait (`rt/mpfb-peds-nurse-kevin-{ship,lock2}-portrait.png`): shipped has angular upper-lid folds and glabella facets; the build has an almond aperture and a smooth fold. Skinned frames in three (`pose/mpfb-peds-nurse-kevin-lock2-*.png`, `p18z86/pose.ts`): walk clip at 0.3 and 0.8 s (head and full body), viseme_aa 1, viseme_O 1, both eye closures 0.6. No face tearing, the teeth sit inside the opened lips, and the lashes follow the closing lids. Hands and forearms match the shipped silhouette. The 18z85 rung's walk frame showed stub hands and a dark triangle under the chin; neither appears here.

NOT TESTED: the app's runtime viseme driver (jaw bone plus morph, here morph only), the room capture, the partner (#695), and re-pinning the sidecar and byte pins (not shipped).

## Face-locked Kevin shipped (item 18z87, 2026-11-25, $0, shipped)

`tools/openclinxr/asset-pipeline/humanoid-chain/facelock-graft-chain.py` replays the 18z86 build from git revisions: rung (iterate-optimize.ts on 435d85314) 3bbf86f4d706, graft into 8108f27c0 0e1a99152cb7, repack_lash_follow.py 37ab40f59e2a, all equal to the 18z86 intermediates. The final graft writes the new accessors into the slots body primitive 0 and the eyelash already occupy, so every accessor index of HEAD holds; teethSwapB1.protectedAccessorHashes addresses accessors by index. `kevin-collar-s9-chain.py --face-lock` runs it as stage 4 (manifest stage 25), so Kevin's lineage depth stays 4 (the T3 tests pin it). The sidecar top level gains `--face-lock`, and its replay from 8108f27c0 is the shipped file (run-chain.test.ts (lin) GREEN).

| | 18z86 build | shipped 18z87 |
|---|---|---|
| sha / bytes | 65265a0e7fd1 / 22,001,964 | 67eb003beac1 / 22,723,964 |
| accessors | 2,025 (pruned) | 2,893 (HEAD's, 868 unreferenced kept) |

The two files have equal accessor data, images and mesh JSON. They differ in three ways: 18z86 re-packed the teeth from the coupler output (HEAD keeps a 42,720 B teeth index view for 27,762 B of indices), 18z86 wrote lash min/max as `0` where Python writes `0.0`, and 18z86 pruned the unreferenced accessors.

Pins moved: sidecar (outputSha256/Bytes, argv, why, 103 protected rows: body primitive 0 100, eyelash 3, re-hashed with swap_teeth._accessor_hash; the other 741 hold), registry (facelock-graft-chain.py; S9 driver mutates body-skin-geometry, eyelash-geometry), ladder rows through repin-decimation-rows.py (Kevin 102,537 -> 108,311 tris, postRungStages face-locked-body +5,774; the nurse and gown-adult-patient byte rows that 18z82 left stale), seat measure json through its producer (Kevin skin tris 5,771 -> 11,545, m1f 17 -> 6), sha/byte substitution in the sternal-T classify and supine freeze records.

Lash re-fit on the locked body: snap max L 4.54 -> 3.56 mm, R 5.56 -> 3.66 mm; card 710 (R, the one over 4.55 mm) now seats, so its F4 allowance retired (shipped-lash-follow-types.ts, test expectedF4). The shipped `lashFollowR8` block is unchanged because the lineage-ancestor test binds its inputSha256 to git history.

Contract edits, each with its measurement:

| test | change | reason |
|---|---|---|
| ship-superset.test.ts | known-good candidate read from 881b3c781 (ad61615d) | the triangle-multiset gate counts the denser body as loss; the S9 pair is its fixture |
| collar no-skin-notch held-out | one-pixel allowance `E-front-low-30@843,184`, stale-checked | HEAD ray passes the neck and hits the back collar at 1.683 m; the locked neck covers it with front-facing skin at 1.658 m (occlusion, not skin through the shirt) |
| orphan-sliver CW2 | Kevin ankle pair 9 -> 8 verts | same pair, 11.71 mm, primitive 0 |
| eyebrow cost, fitted lashes, brows/lashes/teeth | Kevin body 8,049 -> 13,823 | the locked head keeps 8,298 face tris |
| run-chain manifest, face-preserving rung | 17 stages; Kevin postRungStages [mouth-swap, face-locked-body] | stage 25 |

Tests: 90 files naming Kevin, 11 fail, each failing identically with HEAD's versions of every changed file restored (`redit/p18z87/baseline.py`): family-partner P1 missing toigo input, chest anchors (the (0) clause times out at 5 s walking every untracked redit GLB), orphan slivers, garment interpenetration, skin normal map, waistband/cuff population (19 vs 20 GLBs), nurse hide-footprint cv2 licence 'unknown', and the nurse fallback iris (18z82).

NOT TESTED: the sternal-T classify record's Kevin skinPrim tris/throat fields (5,771, throatTris 66) predate the lock; no producer is in tree. The partner.

## Face-lock for the partner: no control for her shipped body (item 18z88, 2026-11-27, $0, stopped)

Her body-level history from 0f1d0b9c6 (`redit/p18z88/levels.py mpfb-family-partner-adult 0f1d0b9c6^`): two later levels rewrite body primitive 0, 13a949607 (pants02 bootcut fit) and 0f460d098 (bootcut standoff). Both are full Blender rebakes through `materialize_mpfb_humanoid_candidate.py`; 0f460d098 then ran `optimize_glb_meshopt.mjs --simplify-ratio 0.4 --simplify-error 0.001 --simplify-only` (91,492 -> 39,974 tris), chest-anchor 0.085 m and the CC-BY notice. No later level changes body bytes.

| rev | primitive 0 verts / tris | total tris |
|---|---|---|
| 0f1d0b9c6^ (undecimated) | 11,519 / 20,236 | 72,331 |
| 0f1d0b9c6 (#695) | 4,997 / 8,094 | 33,623 |
| 13a949607 | 5,790 / 9,433 | 38,657 |
| 0f460d098 = HEAD body | 4,715 / 7,461 | 39,974 (HEAD 42,912) |

The #695 control reproduces: `redit/p18z88/control695.py` runs the same meshopt call on 0f1d0b9c6^ and matches 0f1d0b9c6 on 800 of 800 body accessors (8,391,984 B both). That control does not cover her shipped body. The input to the 0f460d098 decimation was never committed, and the rebake cannot re-run here: this machine's provider cache holds `eyes` and three garment packs, with no pants02 bootcut, `mpfb/extracted`, hair, eyelashes or visemes (`redit/p18z88/findcache.py`).

Every shipped primitive 0 vertex (POSITION + TEXCOORD_0, 4,715 of 4,715) is a row of the 0f1d0b9c6^ undecimated body (`redit/p18z88/subset.py`). The rebake kept the MPFB body geometry and changed only the hide split between primitive 0 and the hidden primitives. A reconstructed undecimated primitive 0 (0f1d0b9c6^ rows, 0f460d098 split) can be proven by the same control: meshopt 0.4 / 0.001 on it must equal the shipped primitive 0 accessor for accessor.

NOT TESTED: NORMAL, JOINTS_0, WEIGHTS_0 and morph-target rows of the shared vertices; how the 0f460d098 split assigns the triangles that decimation removed.

## Eye-only soft key on the sclera (item 18z89)

Operator choice 2026-11-27: fix the hard upper-lid shadow on the sclera on the eye only; the skin keeps the 2-degree Key. `render_skin --eye-key-angle A` (`blender/scene.eye_key`) light-links the Key sun to exclude the eyes and adds two eye-only copies: EyeKey at sun angle A (diffuse and transmission rays) and EyeKeyGloss at the Key's own angle (glossy rays). A first version with one soft copy drew a second, blurred corneal glint above the catchlight. `recipe.EYE_LOOK` now carries `--eye-key-angle 0.2`, so render_views and the evolve canthus renders use it.

Probe: closeup_face lit at 5120 px, region 2400x960 at (1400, 2200), 128 spp, `redit/p18z89/{run,crop,measure}.py`. Sclera x-high-pass is the std of L* minus its x-gaussian (sigma 4 px) in four sclera boxes on Tara t25.

| Tara t25 | L lateral | L medial | R medial | R lateral | mean |
|---|---|---|---|---|---|
| Key as is | 2.76 | 1.74 | 3.55 | 2.14 | 2.55 |
| eye key 0.2 | 1.65 | 1.74 | 1.81 | 2.13 | 1.83 |
| eye key 0.35 | 1.29 | 1.74 | 1.48 | 2.13 | 1.66 |

The mean ratio at 0.2 is 0.72; the operator's gate (1.50 toward 1.04-1.16 on the earlier eye_close camera) is a ratio of 0.69-0.77. Skin outside the eye boxes grown by 40 px: 163 of 2.3 M pixels change by more than 2/255, max 7, between the eyes at the right eye's medial side (light bounced off the brighter sclera). The eye geometry guard (`--eye-ref`) passed on every Tara render.

MY GRADE 1:1 (`redit/p18z89/chain-t25-a0-a0.2-*.png`, `chain-a39-a0-a0.2-*.png`): on Tara and Robert a39 the straight-edged lid shadow across the upper sclera and iris becomes a soft shade that follows the lid; the catchlight and the small key glint are unchanged. Two straight vertical bands on Tara's right lateral sclera remain at every angle (that box reads 2.13-2.14); the Key does not make them.

NOT TESTED: Kevin, the resident and the spouse; the source of the lateral vertical bands (Fill or Rim sun, or eye facets); the three.js runtime lighting.

## Lateral sclera bands are the lateral tint ramp (item 18z90)

The two vertical bands come from the lateral conjunctiva tint in `blender/eyes.canthus_sclera`: a smoothstep on world |x| from `lat_to` 37.0 mm to `lat_from` 40.8 mm, gain 0.30. World |x| is constant along vertical lines in the front camera, so the 3.8 mm ramp reads as two straight edges. `eyes.SCLERA` `lat_to` 0.0370 -> 0.0300 (one number) spreads it over 10.8 mm. It changes the eye white only; sclera.json files carry no lat keys, so every chain picks it up at render time with no rebuild.

Probe: `redit/p18z90/wrap.py` runs render_skin with patches from env `P18Z90` (drop a LIT sun, zero a tint gain, override a SCLERA key, SMOOTHERSTEP on the lateral ramp, Subdivision 2 on the eyes after the geometry guard); `run.py` is the 18z89 closeup_face lit probe through it (eye key 0.2); `band.py` takes the column L* profile over region rows 380-440, x 1995-2065 (lateral of the iris edge), minus a 9-px running mean.

| Tara t25 probe | R_lat x-high-pass | column band std | max band step | lateral L* |
|---|---|---|---|---|
| shipped (18z89 a0.2) | 2.13 | 0.37 | 1.13 at x 2022 | 53.1 |
| no Fill sun | 1.58 | 0.73 | 2.86 at x 2022 | 39.6 |
| no Rim sun | 1.50 | 0.33 | 1.33 at x 2022 | 47.9 |
| eyes Subdivision 2 | 2.26 | 0.44 | 2.04 at x 2059 | 51.0 |
| lateral tint gain 0 | 1.94 | 0.20 | 0.82 | 55.8 |
| SMOOTHERSTEP ramp | not run | 0.27 | 0.86 | 53.3 |
| lat_to 0.030 (new default) | 2.08 | 0.20 | 0.81 | 49.3 |

Dropping Fill or Rim lowers the box x-high-pass only because the sclera gets darker (no Fill changes 1.2 M skin pixels); the column step at x 2022 stays or grows. In the 1:1 strip sheet (`redit/p18z90/band-chain-t25.png`) both bands stay with every sun and with the subdivided eye, and go with the tint at gain 0 or `lat_to` 0.030. SMOOTHERSTEP leaves one. The R_lat box x-high-pass includes the iris edge and does not isolate the bands; the column profile does. A render from the new default equals the `lat_to=0.030` probe pixel for pixel; skin off the eye: 0 pixels change by more than 2/255.

MY GRADE 1:1 (`redit/p18z89/chain-<actor>-abase-alat_to=0.030-<box>.png`, `chain-t25-anolat-alat_to=0.030-*.png`): Tara R lateral sclera, no band, a soft warm shade toward the lateral canthus; the spouse sp3-r4 base shows the same two bands on both lateral scleras, gone at 0.030; Kevin kevin6 and the resident r5 base bands are faint, the new shade is smooth; iris, catchlight, lids unchanged on all four. Architecture tests 8 OK.

NOT TESTED: Robert a39 at the new default; the evolve canthus H4 sclera fitness under the new default; the three.js runtime (shipped GLB eyes do not use this shader).

## Robert a39 and evolve canthus H4 at lat_to 0.030 (item 18z95, 2026-11-27, $0, no change)

Robert a39: `redit/p18z90/run.py chain-a39 base` (55.6 s), crops `redit/p18z89/chain-a39-a0.2-abase-<box>.png` (top lat_to 0.037, bottom 0.030). Region pixels changed by more than 10/255: 523, all on the lateral scleras. Column profile (`redit/p18z95/band.py`, rows 520-580, lateral strips):

| Robert a39 | L_lat col-hp std | L_lat max | R_lat col-hp std | R_lat max |
|---|---|---|---|---|
| lat_to 0.037 | 0.18 | 0.69 | 0.06 | 0.26 |
| lat_to 0.030 | 0.13 | 0.58 | 0.16 | 1.00 at x 2023 |

Robert's 0.037 bands were fainter than Tara's (her column std 0.37). The R_lat rise sits 8 px from the limbus, where the longer ramp now starts.

MY GRADE 1:1: on both eyes the lateral sclera darkens smoothly toward the lateral canthus with no vertical edge; at 0.037 the right eye showed a soft band at the canthus. Matches Tara t25 at 0.030 (`chain-t25-anolat-alat_to=0.030-*.png`). Iris, catchlight, lids unchanged.

Evolve canthus H4: `redit/p18z95/h4.py <mode> <genome>` runs `optimise.evolve --genome` on Tara run6, base t15c, with every Blender call through `p18z90/wrap.py` (render.json notes confirm the patch); fresh mask and base renders per mode, store `redit/evolve-18z95-<mode>`. sclera_da = medial - central sclera a*; H4 needs 1 < sclera_da < car_da.

| genome | lat_to | sclera_da L / R | car_da L / R | H4 | fitness |
|---|---|---|---|---|---|
| recipe (CANTHUS/SCLERA) | 0.030 | 3.75 / 3.72 | 15.84 / 16.30 | pass | 0.0 |
| recipe | 0.037 | 3.75 / 3.71 | 15.84 / 16.27 | pass | 0.0 |
| evolve-canthus-1 best (gen07/c4, t17a) | 0.030 | 3.84 / 3.77 | 14.80 / 14.83 | pass | 4.80 (H2 H3 H7 H8) |
| evolve-canthus-1 best | 0.037 | 3.84 / 3.77 | 14.80 / 14.84 | pass | 4.83 |

H4 margin moves by at most 0.01 a*: the lateral ramp does not reach the medial-corner ROIs. The evolve-canthus-1 genome's H2/H3/H7/H8 failures come from the later hypotheses and the EYE_LOOK camera, as in 18z66. Architecture tests 8 OK (`python3 tests/test_architecture.py`).

NOT TESTED: Kevin, the resident and the spouse in the evolve scorer; the three.js runtime.

## Face-locked partner built from a reconstructed undecimated body (item 18z91, 2026-11-27, $0, not shipped)

Her 0f460d098 undecimated body is rebuilt from the 0f1d0b9c6^ body rows (`redit/p18z91`). Every 0f1d0b9c6^ body triangle maps through TEXCOORD_0 to one MPFB `base.obj` body polygon (13,378 polygons, two triangles each), and every primitive's triangles run in polygon order (`polymap.py`). Rows in every primitive sort numerically by (blender vertex index, NORMAL, TEXCOORD_0) (`recon.py order`). The 0f460d098 hide split labels each polygon by the decimated 0f460d098 primitive whose UV triangles contain its UV centroid, with 11 uncovered or doubly covered polygons keeping their 0f1d0b9c6^ label (`split.py`, `labels-0f460d098.json`): 1,162 polygons move, 853 of them skin -> hidden_lower. The pool must read -0.0 as 0.0: each hidden primitive's first morph row stores -0.0, and without the fix the pool held two records for one vertex.

| check | result |
|---|---|
| 0f1d0b9c6^ rebuilt from the pool -> simplify replica (`simp.mjs`) vs 0f1d0b9c6 | 8/8 prims, all rows, indices equal |
| reconstruction -> `optimize_glb_meshopt.mjs` 0.4 / 0.001 `--simplify-only` vs 0f460d098 (`prove.py`) | 800/800 body accessors; 8/8 prims row for row, indices equal |
| `humanoid-chain/body_recon.py` + `partner-body-recon-0f460d098.json` (`chaincheck.py`) | 800/800; meshopt output byte-equal to `prove.py`'s |
| `--face-lock` regex matching no mesh vs unflagged (`rung.py`) | byte-equal (442b4274d9d0) |
| lash control: shipped prim 0 + 59980e7f6^ lash in 83fc5095a -> `repack_lash_follow.py` (`lashctl.py`) | 8/8 lash slots equal shipped |
| teeth coupler on HEAD and on the build (`p18z86/couple.py`, `meshdiff.py`) | both unchanged; opening 11.21 -> 10.77 mm |

`optimize_glb_meshopt.mjs --face-lock <mesh-regex>` (new) holds vertices whose dominant JOINTS_0 joint is `head` or below it, with the 18z86 rule (ratio on unlocked triangles). `facelock-graft-chain.py` ACTORS gains the partner with a `recon` entry: body_recon.py, then the #695 step with `--face-lock '_body$'`, lash_pre 83fc5095a, lash_src 59980e7f6^.

| partner | prim 0 verts / tris | total tris | canthus edges p50 / max (8 mm) |
|---|---|---|---|
| undecimated reconstruction | 10,722 / 18,656 | - | 3.5 / 5.9 mm |
| shipped (= unlocked rung) | 4,715 / 7,461 | 42,912 | 4.6-5.3 / 7.0-8.8 mm |
| face-locked rung a11f350370a9 | 7,231 / 12,411 (4,269 locked) | - | 3.5 / 5.9 mm |
| build `work/partner-facelock.glb` 534ce8cb00b6, 34,127,720 B | 7,231 / 12,411 | 47,862 (+11.5%) | - |

The build differs from HEAD in the body and eyelash meshes only. MY GRADE 1:1, Cycles eye_cam 3000 px (`r/ab-inner-r.png`, `ab-inner-l.png`, `ab-outer-r.png`, shipped over locked): the shipped hard-edged wedge at both inner corners becomes a smooth tapered corner with the lid on the globe. The upper lashes at the right lateral corner read sparser than shipped. Runtime three.js frames (`rt/partner-facelock-*.png`, `p18z86/pose.ts`) for rest, walk@0.5, viseme_aa, both lids closed and full-body walk: no face tearing, lids close fully, teeth seated, hands and arms intact.

NOT TESTED: the lash density difference at the lateral corner (cause unknown); sparse lash target values in `lashctl.py` (compared by count only); the shipped-pin moves and test set for shipping.

## Face-locked partner over the ED station budget (item 18z92, 2026-11-27, $0, not shipped)

`redit/p18z91/build.py` reproduces 534ce8cb00b6, 34,127,720 B. The ship ran (`redit/p18z92/ship.py`: GLB, byteLineage level with derivationArgv `facelock-graft-chain.py --actor mpfb-family-partner-adult --pre {pre} --out {out}` on the 83fc5095a bytes, 103 teethSwapB1 rows re-hashed with `protect.py`, the other 757 hold, sha substitution in case-frozen-scene-plans.ts, the nurse hide-footprint test and the supine freeze record, ladder row through repin-decimation-rows.py, seat measure through its producer) and was reverted after the 68 partner test files ran (`redit/p18z92/tests.py`).

`the-station-fits-its-budget-and-still-looks-like-people.test.ts` (1) fails: the ED four-actor station is 182,198 triangles against the 180,000 authored at asset-generation-pipeline.md:87. HEAD's station is 177,248, so the partner may add 2,752; the lock adds 4,950.

Body primitive 0 triangles whose three vertices sit under the head joint (`redit/p18z92/jointtris.py`, by dominant joint):

| | prim 0 tris | under head | dominant joint `head` | `jaw` | face sub-joints |
|---|---|---|---|---|---|
| shipped | 7,461 | 2,676 | 1,990 | 220 | 466 |
| face-locked build | 12,411 | 8,160 | 5,480 | 444 | 2,236 |

The `head` joint itself (scalp, skull, back of the head, mostly under hair) carries 3,490 of the 4,950 added triangles. A lock on the head's child joints only would not hold the lids: of the build's 328 body vertices within 3 mm of an eyelash vertex, 136 are dominated by `head`, 187 by orbicularis03/04 and 5 by oculi01. A lock that fits the headroom needs a spatial term: head-joint vertices near the eyes (and the mouth) plus the child joints.

Lash at the right lateral corner (`redit/p18z92/lashdiff.py`): equal index buffers (3,239 tris, 4,178 verts), right upper lash rows move p50 0.13-0.52 mm, max 0.75 mm. No card is lost; the sparser look in `p18z91/r/ab-outer-r.png` comes from the lid surface over the lash roots.

Against HEAD's versions of the eight changed files (`redit/p18z92/baseline.py`), the ship adds 14 failing tests in 12 files: the station budget; partner body 13,357 -> 18,307 (eyebrow cost, fitted lashes, brows/lashes/teeth); partner total < 44,611 (fitted-lower standoff counterweight); the lash-ancestor walk (the-shipped-lashes-follow-the-lid: 6d2cd4b2dad6 resolves to 83fc5095a whose previous state is not the emitted lash); four T3 tests in the-shipped-teeth-carry-their-texture (`L0: unregistered post-export level`; the recorded argv began with `python3`, Kevin's with `mise exec -- python3 -I`); the toigo maps parity digest; the spouse roughness `--check`; skin-detail R4 (the partner defect's vertex joints moved, levator06.L for oris07.L); orphan-sliver R1 merged counts. The other 18 failures are identical on HEAD (absent provider-cache inputs, chest anchors, waistband population, nurse iris and licence).

NOT TESTED: a spatially bounded lock and its triangle count.

## Eye-bounded face lock for the partner (item 18z93, 2026-11-27, $0, not shipped)

`optimize_glb_meshopt.mjs --face-lock-radius <mm>` (new) keeps the `--face-lock` rule and adds one condition: the vertex lies within the radius of an `eye.*` joint's bind position (the translation of the inverse of its inverse bind matrix; the partner's eye.L/eye.R sit at x ±29.2, y 1552.8, z 123.4 mm). Without the flag, the whole-head lock still gives rung a11f350370a9 (equal to 18z91). `facelock-graft-chain.py` ACTORS partner carries `lock_radius_mm` 22.

Sweep on the reconstructed undecimated body (`redit/p18z93/sweep.py`). Total = HEAD partner 42,912 + prim 0 tris - 7,461. The canthus columns are from `p18z83/normals.py` at 8 mm, both eyes.

| lock | rung | locked verts | prim 0 tris | total tris | canthus edge p50 / max |
|---|---|---|---|---|---|
| whole head (18z91) | a11f350370a9 | 4,269 | 12,411 | 47,862 | 3.5 / 5.9 mm |
| 14 mm | f0bb72694f84 | 312 | 7,846 | 43,297 | 4.3-4.4 / 7.0-8.8 mm |
| 18 mm | 5fd7b4d58a63 | 938 | 8,598 | 44,049 | 3.5 / 5.9 mm |
| 22 mm (chosen) | 23f6b55ba6d1 | 1,212 | 8,885 | 44,336 | 3.5 / 5.9 mm |
| 26 mm | 519a059ecd20 | 1,290 | 8,981 | 44,432 | 3.5 / 5.9 mm |
| 30 mm | f804fdd78e87 | 1,362 | 9,065 | 44,516 | 3.5 / 5.9 mm |

22 mm holds the whole-head canthus metric with 4 mm past the smallest passing radius, for the lateral corner. Build `redit/p18z93/build.py`: rung 23f6b55ba6d1, graft 0811804f76b0, lash 29224541a2fa, out `work/partner-facelock.glb` 7590beb93dd2, 33,145,212 B, prim 0 5,442 verts / 8,885 tris, total 44,336 (+1,424 over HEAD). The ED four-actor station becomes 177,248 + 1,424 = 178,672 against 180,000. The partner total stays under the 44,611 fitted-lower standoff counterweight.

MY GRADE 1:1, eye_cam beauty 3000 px (`redit/p18z93/r/abc-{inner,outer}-{r,l}.png`; shipped, whole-head lock and 22 mm, top to bottom): at all four corners the 22 mm build matches the whole-head lock. The shipped hard wedges at both inner corners become smooth tapered corners with the lid on the globe. The lateral upper lashes match the whole-head lock.

NOT TESTED: runtime three.js frames (walk, visemes, blink) of the 22 mm build; the mouth (outside 22 mm, decimated as shipped); the station test on the shipped GLB; architecture tests (the permission mode refused `python3 -m unittest` this run).

## Eye-bounded face-locked partner shipped (item 18z94, 2026-11-27, $0)

`redit/p18z93/build.py` reproduces 7590beb93dd2, 33,145,212 B. `redit/p18z94/ship.py` writes it to `mpfb-family-partner-adult.glb` with a byteLineage level on the 83fc5095a bytes (derivationArgv `mise exec -- python3 -I facelock-graft-chain.py --actor mpfb-family-partner-adult --pre {pre} --out {out}`), re-hashes 103 teethSwapB1 rows (body primitive 0 100, eyelash 3; 757 hold) and moves the sha/bytes pins in case-frozen-scene-plans.ts, the nurse hide-footprint test and the supine freeze record. The HB-03 ladder row moves through repin-decimation-rows.py (bytes 33,145,212, tris 44,336, body 14,781, face 17,883 holds), the teeth-seat measure through its producer (skin tris 7,461 -> 8,885).

Contract edits, each with its measurement:

| test | failure on the shipped GLB | edit |
|---|---|---|
| eyebrow cost, fitted lashes, brows/lashes/teeth | partner body 13,357 recorded, 14,781 live | 14,781 with the item cited |
| the-shipped-lashes-follow-the-lid | lash-ancestor walk: the new level's pre-image 6d2cd4b2dad6 bridges to a parent that is not the emitted input | `shipped-lash-ancestor.ts` steps through older byteLineage levels, only before any sidecar block step and only where the one-hop bridge would not reach the emitted input; Kevin's real, decoy and shallow plants keep their results |
| the-shipped-teeth-carry-their-texture T3 | `L0: unregistered post-export level` | stale `factory-station-core/dist` (built before facelock-graft-chain.py was registered at 18z87); rebuilt. The 18z92 note blaming the bare `python3` argv was wrong: both forms parse to the same stage |
| T3 MAPS-TOIGO P4/P5 | plants assume the maps level is the partner's top level; it is L1 now | plants run on the 83fc5095a partner sidecar and bytes |
| a-material-only-stage-repins-no-geometry-file (a) | post-maps digest is read from the live file | partner post-maps side is 83fc5095a (only eye images changed after maps) |
| the-spouse-skin-has-subject-derived-roughness | `--check` input reconstruction is append-only; the graft rewrote buffer views | report from the recorded stage output blob; new clause: the shipped skin material binds the same map sha and factors |
| skin-detail R4 | triangle 6626 is a different triangle; no build triangle has the defect's three positions, nearest centroid 4.0 mm (`redit/p18z94/r4.py`) | defect read from the 83fc5095a partner |

The ED station test passes (178,672 <= 180,000), and so do the fitted-lower standoff (total < 44,611) and orphan-sliver R1. Partner test set, 68 files, `redit/p18z94/tests.py` (vitest excludes `redit/**`, so `p18z92/mine/` is not picked up): HEAD 17 failing tests in 11 files; shipped, in four chunks (`chunk.py`, the single run stalled twice under machine load), 16 failing tests, every one also failing on HEAD (provider cache, chest anchors, waistband population, nurse iris and licence, ward_delirium pair, garment overlap, baseColorFactor origins, staging shell timeout, coherent-normal no suite).

MY GRADE 1:1, runtime three.js frames (`redit/p18z94/rt/partner-{head,facelock}-*.png`, p18z86/pose.ts): rest, walk@0.5, viseme_aa, both lids closed, full-body walk. No face tearing, lids close fully, teeth seated in the open mouth, hands and arms intact; the inner eye corners read smoother than HEAD at this distance.

NOT TESTED: architecture tests (the permission mode refused `python3 -m unittest` again); a planted RED for the new level step in the lash-ancestor walk; Robert a39 at the 18z90 lat_to; evolve canthus H4 re-score.

## Planted RED for the lash-ancestor level step (item 18z96, 2026-11-27, $0)

`the-lash-walk-steps-through-older-lineage-levels.test.ts` (makeclothes-evidence eye-lash) runs `validateLashAncestorChain` on synthetic sidecars with an injected empty, non-shallow history:

| fixture | expected | level step removed | block-step gate removed | HEAD |
|---|---|---|---|---|
| two levels, emitted input = older level's pre-image, no commit records the newest pre-image | path live -> a -> emitted; an unrecorded emission throws fetch-depth | RED (fetch-depth: no commit records a) | pass | pass |
| teethSwapB1 a -> b, then an older level b -> emitted | throws fetch-depth (no level step after a block step) | pass | RED (did not throw) | pass |

The file sits outside the lash-follow test so it runs without that file's 600 s actor-measurement `beforeAll`. Source restored to HEAD after both removals.

Partner test set against HEAD, 68 files in four chunks (`redit/p18z96/chunk.py`): 17 failing tests in 11 files. Sixteen are the 18z94 shipped set; the seventeenth is chest-anchors (0) VACUITY GUARD timing out at 5,005 ms against vitest's 5,000 ms, which also failed in `redit/p18z94/head.log`. The test scans every GLB under apps, packages and tools, untracked redit GLBs included.

`pnpm docs:drift-check`: 3 findings, all September handoff.md files from other lanes (humanoid-motion-delegation-2026-09-14, humanoid-motion-reassessment-2026-09-13, psr-admission-overlay-2026-09-15); not changed.

NOT TESTED: the bridgeReaches gate (where the one-hop bridge already reaches the emitted input, the level step and the bridge give the same path). Architecture tests 8 OK.

## Vitruvian eyes on Robert and the child as a stacked level (item 18z97, 2026-11-27, $0, both shipped)

`redit/p18z97/ship.py <actor> <colour>`: the 18z82 swap in place (`apply_vitruvian_eye_texture.py --block-key vitruvianEyeSwapR120M`), bytes asserted equal to `redit/p18z82/glb/<actor>-after.glb`, sidecar spliced in HEAD formatting, then `p18z82/lineage_level.py` adds the swap as the newest byteLineage level over the `apply_hair_material_maps.py` level; GLB sha and byte pins moved across tracked consumers.

| actor | GLB before -> after | eye image |
|---|---|---|
| gown-ed-robert-hayes | d0c15d7166cd 30,184,040 -> afe3a701746f 30,237,200 | brown pack 4659691c7295 -> d838dfc65ddb |
| peds-patient-child | 82bd15663737 35,332,712 -> e48e298e5294 35,332,016 | green pack b9864ac4f4fa -> e30d239a4418 |

factory-station-core dist rebuilt first. Refusals on Robert, with the messages:

| test | message | edit |
|---|---|---|
| teeth T3: R4, P2 regression guard | `T3 post-export peel mpfb-gown-ed-robert-hayes.glb: stacked levels, peel at most once` | `validateT3` peels each registered stage at most once: a prior preserving level refuses only when it shares a stage with a level already peeled. P4 (stacked maps) and new P4b (stacked eye swap on Robert) still refuse; with the check disabled both fail (`expected [Function] to throw`) |
| teeth T3: M3 | `robert-hayes chain depth: expected 4 to be 3` | depth 4, genesis index 3, plus/minus plants one level deeper |
| teeth T3: MAPS-TOIGO P1, P2 | top level is the eye swap, not maps | plants forge the maps level at index 1 |
| garment provenance: P2 | maps tool not in the top argv | reads the maps level under the eye level |
| garment provenance: (7) | `3 peels to --python` vs 2 | 3 peels (eye, maps, teeth swap, then the bake) |

Child pins: peds iris (4) and a-case-authored-iris (1) move to the Vitruvian green e30d239a4418, texture name `vitruvian-iris-green-r120m`; the HB-04 ladder row moves through `repin-decimation-rows.py` (bytesAfter 35,332,016); face-replay `chain-manifest.json` child glb_sha256 follows the GLB, and the face_realism station-manifest and run-report chain sha move with it (`redit/p18z97/repin_chain.py`, bde16c765f26 -> f5aff564677d). Peds iris (3) had failed on HEAD since 18z82 (nurse and street male still pinned to pack bytes after their swap); moved to VITR blue 4034a51aa504 and VITR brown d838dfc65ddb.

Test sets (`redit/p18z97/tests.py`, chunked): Robert 46 files, 11 failing tests in 9 files; child 134 files, failing tests in 18 files plus 2 station-shell browser files (180 s `waitForFunction` timeouts). `redit/p18z97/headrun.py` runs those files on HEAD bytes: every failure also fails on HEAD with identical offender lists (the mouth-capture stale list names robert, nurse maria and spouse anna on HEAD too). After the edits the two contract files pass 52 plus P4b, and the iris and pin files pass.

MY GRADE 1:1, `redit/p18z82/ab-mpfb-gown-ed-robert-hayes.png` and `ab-mpfb-peds-patient-child.png` (the shipped bytes equal the `after` GLBs): Robert red-brown procedural iris and grey pupil -> brown photo iris, black pupil; child flat green fibres and grey pupil -> green photo iris with one catchlight, black pupil; lashes and lids unchanged.

Architecture 8 OK; humanoid-bake-evidence tsc clean. NOT TESTED: the two station-shell browser files (seated-posture, loaded-mesh) on either side; the runtime three.js view of Robert and the child.
