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
