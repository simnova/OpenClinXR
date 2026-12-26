# DR1 — cloth that really drapes: one drape step, first used on the hospital gown

Branch `claude/factory-person`, worktree cleanup-a, from `7f0138871`.
Commits (all end `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`, nothing pushed):
`f706b31d3` drape step + gown pattern, `d8cc93a8a` stamp hashing + smoothing/plant,
`2e7389807` hem rim subdivisions + shin-excluded transfer, `631ebe011` tie band +
boundary smoothing + plant 16 mm, `0a10b2970` settle-check order + drop tie band,
`6bf4317c0` cloth quality 8, `23659426c` zero excluded-joint weights.

SHEETS: `/Volumes/files/openclinxr-assets/store/cleanup-2026-12-19/dr1/woman-play.png`,
`man-play.png` (side | from the foot | hem close-up | waist | face with hair),
`idle-woman-1..6.png`, `idle-man-1..6.png` (30 s from the foot), `checklist.png`,
`others.png` (learning probes). Work dir: `.../dr1-work/`. Recipe runs:
`.../dr1/runs/dr1_woman41_v1`, `dr1_man67_v1`.

## What was built

- `tools/openclinxr/asset-pipeline/makeclothes/drape_garment.py` — the generic
  drape step, knowing nothing about gowns. Inputs: dressed GLB, garment mesh
  name, pose (`lying|standing`), support GLB + mattress mesh token, named
  fabric, optional explicit pins. Output: same GLB with that garment draped
  and stored back in bind space.
- `hospital_gown.py` — still builds the gown PATTERN (why it stays: the
  pattern construction is gown-specific — which two library garments, where
  the hem cut sits, how the loops stitch; the drape itself is generic), then
  calls the drape step with garment mesh, lying pose, `cotton_gown` fabric,
  hospital-bed support and explicit pins (neckline loop + 50 mm neck band +
  sleeve shoulder rings). Recipe node `gown_fit` binds fabric/support/
  drape-tool/pose-source so recipe stamps hash them.
- Fabrics in one table (`cotton_gown`, `scrub_cotton`, `knit`, `denim_heavy`),
  every value carrying its source or "our assumption" (pinned by
  `drape_garment_test.py`).

Method vs the brief's suggestion, deviations stated: step 2 suggested a
parametric roomy tube. Shipped pattern instead starts from the two library
garments (Scrub_Shirt outer shell + knee-cut crudegown skirt, stitched —
the K6 licence credits therefore still describe real geometry), inflated
roomy (torso 22 mm tapering to 12 mm at the neckline, sleeves 20 mm, skirt
14 mm) with the skirt subdivided twice (rest edge median 15.9 mm measured
in the drape report, `restEdgeMedianMm`). Reason: real sleeve/neckline
topology and licence continuity; the drape solver, not the start shape,
determines the final form. Steps 1, 3, 4, 5, 6 as suggested, with the
operator's loosened limits (12-25) applied — each number carries its
one-line reason in the code.

Pose is read, never retyped: `parse_product_lying_pose` extracts
`SUPINE_ROOT_EULER` + `SUPINE_BONE_EULERS` from
`packages/openclinxr/xr-pose/src/supine-pose.ts` at run time (sha256
`2a9121d754ff560d4a96eda809cda30413251a7d8987aa22dacf6f922f8d57fc` in the
report) and reproduces the MPFB2-rail behaviour (root basis only, joint
eulers skipped — `applySupinePose`'s `isMpfb2Rig` default). Lying on a
non-MPFB2 rig refuses plainly. Colliders: posed body (decimated to
29,999 tris for the solver; full body for every check) + mattress plane
measured from the support GLB's mattress mesh (hospital bed: deck top
0.6455 m in its file, footprint centred on the body).

## Measured numbers (recipe runs, woman 41 / man 67, lying on the real trolley)

Commands: driver logs under `dr1/runs/<case>/runs/<run>/...__gown_fit.log`
(`DRAPE_OK` JSON); bind reports under `.../cast_bind_check/report.json`.

| measure | woman 41 | man 67 | limit |
|---|---|---|---|
| drape sim time | 274.4 s | 261.6 s | < 600 s (operator) |
| drape total time | 381.9 s | 368.7 s | reported |
| frames run (adaptive stop) | 320 | 320 | max 600 |
| settled p99, last 40 frames | 0.0 mm | 0.0 mm | < 2 mm at p99 |
| stretch p99 (edges ≥5 mm rest) | 1.20x | 1.22x | ≤ 1.25x |
| stretch max (warning only) | 2.27x, excess 10.5 mm | 4.06x, excess 20.0 mm | reported |
| crossings final | 0 visible / 0 under-body | 0 / 0 | visible-zone only |
| min above mattress | +8.1 mm | +2.7 mm | ≥ −10 mm |
| min distance to body (final) | 2.77 mm | 0.37 mm | reported |
| breathing probe (3 mm chest push) crossings | 0 | 0 | reported |
| pose round trip median/p95/max | 0.0 / 0.0 / 0.0 mm | 0.0 / 0.0 / 0.0 mm | ≤ 5 mm max |
| bind a–e (recipe cast_bind_check) | a–e ok | a–e ok | shoulder reported only |
| (c) shoulder change med/p95 | 4.0 / 12.9 mm | 6.9 / 17.4 mm | report-only (draped) |

Determinism (final config, direct F41 runs `det-a`/`det-b` logs):
same verdict both runs, garment positions bit-identical —
7312/7312 verts identical, within-5 mm 100.000%, max diff 0.000 mm
(threads pinned to 1 inside the tool; sim 262.2 s / 265.6 s). Command: two
`hospital_gown.py` runs on the K1 F41 input, positions compared with
`glb_index_io.decode` (script in dr1-work log output).

Refusals refuse plainly and show on the Clothes row: a drape refusal
exits 2 with `DRAPE_REFUSED: <sentence>`, the `gown_fit` node fails, and
the recipe page shows the node's plain reason on the Clothes row
(`recipe-checklist.test.tsx` pins a failed gown_fit reading there).
Missing tools refuse at the START (`preflight`: Blender 5.3 binary via
`OPENCLINXR_BLENDER_53` or the pinned `~/Applications/Blender-5.3.app`,
version-checked 5.3.x, pose source, support GLB, library .mhclo files) —
verified on the K6 failure mode: unset env with no default binary path
refuses before any bake (unit test `PreflightTest`).

## Browser proof (approved and played, own ports 3357/5357/5358, stopped by pid)

Looked at natively, plainly:

- Side views (both): PASS in substance. Gown drapes over the body with
  folds, follows the waist/hip line, sleeves sit on the arms, hem line
  continuous to mid-thigh. No visible seam line at the waist stitch in
  the waist close-ups (both). Faces with strand hair attached
  (`HAIR_ATTACHED true` both, face panels show hair).
- Foot views vs the pass bar ("one continuous hem, no holes, no loose
  pieces, no skin through cloth, no view up the thighs"):
  - one continuous hem: YES (no holes in either hem close-up).
  - skin through cloth: none seen (sim visible-zone crossings 0 both;
    no skin patches through the front panel in the captures).
  - hem-front fringe teeth: PRESENT, both patients — jagged spikes
    ~5–15 mm along the front hem edge, worst on the man's right thigh.
    Not claimed as a pass.
  - loose pieces: PRESENT — back-panel cloth pieces lying flat on the
    mattress between the legs read as loose fragments (woman: two small
    pieces; man: one larger star-shaped piece). Not claimed as a pass.
  - view up the thighs: PARTIAL FAIL — the front panel bridges the
    pelvis, but a valley skin patch (inner thigh/groin) is visible on
    the man between the thighs under the panel edge; on the woman the
    valley shows mattress and the cloth pieces rather than skin.
  - idle stills (30 s, 6 from the foot, both): the same defects persist
    unchanged; no new skin-through-cloth appears over the idle
    (breathing/small arm movement do not push skin through — the arms
    rest on the mattress in the side views with sleeves intact).
- Checklist sheet: Clothes row reads "Hospital gown — You set this",
  shoes "Cloth shoes — Kept". The stills on that page rendered grey
  ("still imgs not ready in time" in the capture log) — the row itself
  is the evidence; the stills are not.

Root causes measured for the remaining foot defects (so the next round
doesn't re-derive them): hem rim zigzag in the sim geometry was
median 2.7 mm/max 10.7 mm at one subdivision (0.57/1.8 mm now after two
subdivisions + boundary smoothing) and the browser amplifies it;
valley exposure is the front panel's arc sagging into the inter-leg
valley (valley body verts median 55–64 mm from cloth across v14/v19/v20
measurements); between-leg pieces are back-panel cloth pooled on the
mattress in the sim channel, flattened by the product garment-support
lift (sim plant 16 mm vs product plant ~5 mm measured in the stance
probe: deckTopY 0.55 m, back skin ~0.56–0.58 m).

## Learning for all clothing (same step, unchanged; measure, do not ship)

`others.png` (before renders; after = the refusal, since no output GLB
is written on refusal). Commands: `drape_garment.py` runs in dr1-work
(`probe-dress.log`, `probe-scrub-f41.log`, `probe-scrub-m67.log`).

| probe | result | what broke | what the step would need |
|---|---|---|---|
| long dress, F41 lying (cotton_gown) | REFUSED stretch p99 2.22x (max 4.02x, excess 63.8 mm) | the fitted cone's excess length, settled lying, stretches instead of pooling within limits | pattern ease/inflation like the gown's, or graded stiffness for long skirts |
| scrub top, F41 lying (scrub_cotton) | REFUSED start crossings: 14 visible-zone (73 shoulder/armpit) | fitted library top is a closed solid; its inner lining starts inside the body, so no start clearance exists | outer-shell extraction (hospital_gown's `outer_shell_tris`) or an inflation start step before draping |
| scrub top, M67 standing (scrub_cotton) | REFUSED start crossings: 18 visible-zone (66 shoulder/armpit) | same closed-solid start | same as above |

No recipe or garment-table changes from the probes (the dress/scrub rows
are untouched); the gown's pattern inflation + outer-shell steps are
exactly the two things the probes show a generic fitted garment needs.

## K6 section 4 finish (re-checked, all hold)

- Licence row-54: `docs/openclinxr/asset-licence-records/row-54-...76284e50.json`
  present (crudegown.mhclo, Joel Palmius, CC0, uuid 76284e50); the gown
  still credits both garments (Scrub_Shirt CC-BY WojackOWL row-16 +
  crudegown CC0 row-54) — the pattern geometry is still those two
  library garments, inflated then draped. Test:
  `vitest run tools/openclinxr/evidence/licence/the-selected-scene-assets-have-cleared-byte-lineage.test.ts`
  → 15 passed.
- No-gown identity: `compile.test.ts` "K6: a no-gown build compiles to
  the same steps, order and commands whether or not the gown was ever
  an option" → passed (targeted run). Graphs unchanged where no gown
  is picked (the drape binds live only on `gown_fit`).
- Real-command test: `compile.test.ts` "K6: the compiled gown_fit
  command runs hospital_gown.py on a fixture GLB" → passed (230.8 s
  targeted run; executes the verbatim compiled command incl. drape).
- Shoe evidence (K6 §4c, rerun): `mise exec -- python3 k6-work/shoe_compare.py`
  → before (84b8c4a48 refit): cast_bind shoe (d) FALSE on F24/F41/M67;
  after (current): a–e all true on all three; bind-pos move max 0.0 mm
  all three; walk-frame max move F24 8.76 mm, F41 8.26 mm, M67 5.25 mm.
  Close-up from K6 still in `k6-work/shoe-compare/f41-shoe-closeup.png`
  (garment_refit shoe code unchanged by DR1).

## Gates

- `drape_garment_test` (13) + `hospital_gown_test` + cast_bind spikes:
  `mise exec -- python3 -m unittest drape_garment_test hospital_gown_test cast_bind_check_spikes_test`
  → OK (run per-file in makeclothes dir).
- Touched tests via pre-commit hooks on every DR1 commit: green
  (compile.test.ts 30 tests incl. real-command, recipe-checklist 29,
  licence 15, architecture rules).
- `pnpm spine` (via heavy-slot): PASS (rc=0; replay/licences/
  factory-table/site/references/assets all PASS in the log tail).
- `garment-table.test.ts` after the row update: 8 passed.

NOT TESTED: seated/walking/standing drape (lying only by design; the
gown is refused for non-lying patients at compile time); non-MPFB2 rigs
lying (refused plainly in the tool); dress/scrub drape success (probes
refused above — no shipped change); Quest/headset (browser desktop
only); clinical validity of the drape pose (sim pose is the product's
root-basis lying pose, not the per-case articulated plant solve — the
stance probe measured browser knees 271 mm apart vs bind 274 mm, and
the remaining foot-view defects above are partly that gap); drape
determinism across different thread counts (threads are pinned to 1
inside the tool, so the check is repeat-identical positions, measured).

DR1_DONE
