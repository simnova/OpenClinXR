# DR2 — finish the draped hospital gown: legs back, hem lengthened, scraps cleared

Branch `claude/factory-person`, worktree cleanup-a, from `67d90f01b` (DR1 HEAD).
Commits (all end `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`, nothing pushed):
`cadbfc9bd` A skin hiding, `4d7c695b9` B mid-shin hem, `f8873af69` C+D tuck/dedup,
plus the K6 test-timeout commit and this results commit on top.

SHEETS: `/Volumes/files/openclinxr-assets/store/cleanup-2026-12-19/dr2/woman-play.png`,
`man-play.png` (side | from the foot | hem close-up | waist | face with hair, 4200x2000 tiles),
`idle-woman-1..6.png`, `idle-man-1..6.png` (30 s from the foot), `woman/man-admin-approved.png`.
Work dir: `.../dr2-work/`. Recipe runs: `.../dr2/runs/dr2_woman41_v1`, `dr2_man67_v1`
(both drivers' runs finished status=ok; logs in the driver output, stamps under each run dir).

Continues DR1 (`results/DR1.md`): owner re-graded `dr1/woman-play-foot.png` and
`man-play-hem.png` FAIL. All four owner findings were checked first (below).

## Finding checks (measured before fixing)

1. **Skin, not cloth, at the knees — confirmed.** Shown-triangle counts per 10 cm bind-Y
   band (body prims split by `_hidden_` material; script run on the DR1 run GLBs):
   man67 y0.5-0.6 m: 1292 shown in `gown_fit` GLB -> 208 in `garment_refit` GLB (brief's
   numbers reproduced exactly); woman41 same band 1380 -> 204. Cause is the K3 gown
   coverage hide in `garment_refit.py` (~line 1440 pre-DR2): `hide_covered_skin` in bind
   pose over torso+thigh+shin against the bind-space gown tube.
2. **Duplicate copies in `hospital_gown.py` — confirmed, live copy measured.**
   `grep -n "^def "` showed two copies each of `inflate_pattern_skirt` (761/1043),
   `delete_meshes`, `gown_material_index`, `_write_primitive`, `garment_slots`, `run`.
   Diff of the two blocks: identical except the first `run()` is truncated (it ends in
   `inflate_pattern_top`'s tail: `return pos + (1-arm_w)*...` at old line 1040) and the
   second (live) `run()` additionally pins the back waist tie band and the sleeve
   shoulder discs. `inspect.getsource(hospital_gown.run)` contains `tie_band` — the
   0a10b2970 "drop tie-band pins" never landed in live code; DR1's final recipe
   measurements were made with the tie band pinned (681 pinned verts woman final run,
   GLB extras `pinnedVerts`).
3. **Short hem tunnel — confirmed** in `dr1/man-play-hem.png` (hem just below knee,
   front panel a short bridge).
4. **Blue scraps = back-panel cloth at the mattress — confirmed** in both DR1 foot
   panels (woman: two pieces; man: star-shaped piece between the legs).

## A — draped garments never hide leg/arm skin (`garment_refit.py` cadbfc9bd)

- Marker: `is_draped_mesh(mesh)` = mesh `extras["drape"]` is a dict — the data
  `drape_garment.py` writes (`drape_garment.py` ex["drape"] on output). No name match
  anywhere for draped identification (the three `hospital_gown` name checks in
  `garment_refit.py` — weight retention, bind-only lift, coverage — now use the marker).
- Draped hide (`hide_draped_covered_skin`): **torso only** (`gown_hide_allowed(..., draped=True)`);
  thigh/shin/arm skin is never hidden by a draped garment. Torso is hidden only where the
  cloth covers it **in the pose recorded in the marker** (pose matrices recomputed via
  `drape_garment.compute_pose(..., pose_name, ...)` for that mesh's pose — `lying` for the
  gown) **and** the cloth hit lands more than `DRAPED_TORSO_MARGIN_M = 0.030` (30 mm) from
  the nearest cloth boundary vertex (hem/neck/cuff rim, welded-edge boundary).
- Fitted garments: unchanged bind-pose `hide_covered_skin` over torso+thigh+shin
  (`gown_hide_allowed(..., draped=False)`), pinned by test.
- Failing-first test `garment_refit_draped_test.py` (new): before the fix, 3 errors
  (`AttributeError: is_draped_mesh/gown_hide_allowed/hide_draped_covered_skin`), fitted
  pin already passing. After: 4 tests OK (`mise exec -- python3 .../garment_refit_draped_test.py`).
  `garment_refit_tuck_test.py` still 14 OK (shoe/fitted paths unchanged).
- Shown triangles per 10 cm, DR1 cloth re-refitted with A only
  (`garment_refit.py --glb <DR1 case_skin GLB> --out dr2-work/*-refitA.glb`, counts by the
  same `_hidden_`-material script; "before" = DR1 `garment_refit` GLB):

  | band (bind Y) | woman41 before -> A | man67 before -> A |
  |---|---|---|
  | 0.4-0.5 m | 835 -> 1582 (all) | 1083 -> 1092 (all) |
  | 0.5-0.6 m | 204 -> 1269 | 208 -> 1323 |
  | 0.6-0.7 m | 198 -> 577 | 94 -> 608 |
  | 0.7-0.8 m | 465 -> 941 | 177 -> 456 |
  | 0.8-0.9 m | 70 -> 147 | 566 -> 1006 |

  A-refit skin reports (same commands): woman `draped_torso_hidden 1611, gown_hidden 0`;
  man `draped_torso_hidden 1849, gown_hidden 0`. Residual hiding in thigh bands is
  `skin_to_draw`'s neutral-pose decision (skin under the tube in bind/check poses),
  not the coverage hide; the legs render whole (below).
- Picture after A (Blender posed renders `dr2-work/womanA-foot.png`, `manA-foot.png`):
  legs whole to the feet both people, no jagged knee truncation. Hem fringe and
  between-leg cloth remained — those are B/C.

## B — hem to mid-shin (`hospital_gown.py` 4d7c695b9)

- Front hem at **mid-shin: halfway between this body's knee (lowerleg01) and foot
  (ankle) joints** (`gown_hem_bottom_y`). Final GLB extras (python read of recipe
  `gown_fit` GLBs): woman41 `hemBottomY 0.2718` (knee 0.4681, i.e. 196 mm below the
  knee), man67 `hemBottomY 0.3027` (knee ~0.534, 231 mm below).
- Lengthening uses the crudegown skirt's own rows below the knee, not stretched rows:
  measured fitted skirt (`fitted_library_mesh` script on DR1 bake GLBs) min Y 0.128 m
  (woman, knee 0.468) / 0.101 m (man, knee 0.534) — the library gown already extends
  past mid-shin; the clip plane moved and the usual two midpoint subdivisions give
  even rows. Test: `HemBottomTest` in `hospital_gown_test.py` (21 tests OK total).
- Symmetric-mid-shin trial drapes (DR1 bake GLBs, `hospital_gown.py` via heavy-slot):
  woman sim 307.31 s / total 423.17 s, stretch p99 1.1941, visible crossings 0;
  man sim 297.22 s / total 434.64 s, stretch p99 1.1984, visible crossings 0
  (DRAPE_OK reports in `dr2-work/*-gownB.glb` extras).
- Picture after B (`dr2-work/womanB-foot.png`, `manB-foot.png`): front panel rests on
  both legs past the knees to mid-shin, valley tunnel closed; back panel pooled as a
  crumpled mass on the mattress between the legs — that is C.

## C — back panel tucked under the legs (pattern input fix; solver plant trials measured)

Product plant, measured for the trial: `supine-articulated-contact.ts` loss target is a
contactGap of 0.005 m (8th-percentile posterior patch); DR1 stance probe
(`dr1-work/stance.log`): deckTopY 0.55 m, root bone y 0.579 m, and the sim root pose puts
the root bone 29 mm above the lowest skin (python `compute_pose` on the DR1 GLBs:
woman root -0.061 vs body min -0.090) — i.e. the product plants the deepest back skin
~0 mm / patch ~5 mm above deck, not DR1's sim 16 mm from the lowest vertex.

Sim trials at the product plant (woman41 bake GLB through `hospital_gown.py`, intermediate
code states, all refused — work dirs `dr2-work/womanC-work/`):

| trial | result |
|---|---|
| plant 5 mm, real mattress mesh collider, collision 5 mm | refused: cloth through mattress surface by 33.3 mm |
| plant 5 mm, mesh + datum plane, collision 5 mm | refused: through by 35.1 mm |
| plant 5 mm, mesh + plane, collision 2 mm | refused: through by 35.4 mm; frame-40 result already 740 verts below the datum plane (result.npz count) |
| plant 5 mm, collision quality 5 | Blender subprocess timeout after 1500 s (drape_garment subprocess limit) |

The rigid root-basis sim pose cannot hold the product's articulated plant: at a 5 mm
channel the back panel is squeezed through both colliders (worst verts under
pelvis/thighs, signed distance to the mattress mesh -35 mm, final cloth min Y 51 mm
below the datum plane). Per the brief ("if a runtime change is the only way, stop and
write why"), no runtime change was made (the per-vertex garment-support lift in
`ward-garment-support.ts` is unchanged) and the drape solver config stays DR1's
(16 mm plane plant, 5 mm collision, quality 1 — `drape_garment.py` is byte-unchanged
from DR1 in DR2). The fix that meets C's outcome clause ("stay tucked under the legs")
is a pattern input fix in `hospital_gown.py`:

- **Asymmetric hem** (`clip_skirt_hem`, one linear (y,z) plane): front at mid-shin (B),
  back at hip level — `hemBackY` = mean upperleg01 (hip joint) Y − 0.10 m: woman41
  0.7752 m, man67 0.8458 m (final GLB extras). The underside panel ends under the
  pelvis; no underside cloth reaches the mattress valley between the legs.
- Intermediate tuck (back hem 30 mm below knee) tried first on woman41: drape OK
  (sim 302.05 s, stretch p99 1.1831, `dr2-work/womanC2-foot.png`) but a crumpled bunch
  still showed under the thighs from the foot — rejected, back hem raised to hip.
- Hip tuck woman trial: drape OK (sim 302.57 s, stretch p99 1.2155, min above mattress
  +6.46 mm, visible crossings 0; `dr2-work/womanC3-foot.png` — valley clean, small
  tucked cloth edge deep under the pelvis only).
- Tests: `SkirtHemClipTest` (hem plane values + clip keeps verts on/above the
  directional plane, front reaches 0.25 / back stops at 0.45 on the synthetic tube).

## D — duplicate copies removed, code and comments agree (`f8873af69`)

- Deleted the first (dead) copies of `inflate_pattern_skirt`, `delete_meshes`,
  `gown_material_index`, `_write_primitive`, `garment_slots`, `run` (285 lines,
  old lines 768-1052). One copy of each remains (`grep -c "^def run"` = 1,
  `grep -c "^def inflate_pattern_skirt"` = 1; file now 1268 lines).
- Live behaviour unchanged by the deletion: sha256 of `inspect.getsource` for all six
  functions identical before/after (run `373fb2284e29...` both sides, measured by
  the hash script in the session log). The kept copy's tie-band comment now states
  the pin is live and why (DR1 final measurements were made with it; 681/560 pinned
  verts in the final woman/man runs, GLB extras).

## Final recipe runs (both patients rebuilt from the page)

Driver (DR1's, store-side `dr2-work/driver.mts`): gown picked through the recipe page
param route, bake + room entries run `compileRecipeGraph` bank. Both runs finished
status=ok with every node ok (bake, gown_fit, case_skin, garment_refit, teeth_swap,
eye_texture, strand_hair, cast_bind_check, humanoid_lod, room_chain). Note: the first
woman run stopped at case_skin with `OPENCLINXR_BLENDER_53 is unset` (driver log);
re-run with the env set finished ok reusing bake/gown_fit stamps.

Final drape measures (GLB extras `drape.checks`, python read of the recipe GLBs;
plant gap is the reverted DR1 16 mm plane config, see C):

| measure | woman41 | man67 |
|---|---|---|
| sim / total seconds | 309.88 / 421.31 | 278.21 / 394.88 |
| frames run | 320 | 320 |
| settled p99 last 40f | 0.0 mm | 0.0 mm |
| stretch p99 / max | 1.2155 / 3.3998 | 1.2137 / 4.2642 |
| min above mattress | +6.46 mm | +3.49 mm |
| crossings final visible | 0 | 0 |
| hem front / back (bind Y) | 0.2718 / 0.7752 m | 0.3027 / 0.8458 m |
| shown tris y0.5-0.6 (refit GLB) | 1164 (DR1 refit 204; gown_fit 1380) | 1286 (DR1 refit 208; gown_fit 1292) |

Cast bind check node ok both cases (driver node list above).

## Browser proof (approved and played, own ports 3361/5361/5362, stopped by pid)

`dr2-work/play-proof.cjs`: both cases created in the API memory store, approved through
the admin review page (all four gates each), played on the trolley; `HAIR_ATTACHED true`
both, built bundles loaded both (log tail in session). Panels looked at natively:

- **Foot views vs the pass bar ("one continuous hem, whole legs, no holes, no loose
  pieces, no skin through cloth, no view up the thighs"):**
  - one continuous hem: YES both — front panel rests on both legs past the knees,
    hem edge continuous across both legs in foot and hem-close-up panels.
  - whole legs: YES both — full thighs/shins to the shoes, no jagged truncation
    (compare DR1 `woman-play-foot.png`: legs cut at the knee, shoes floating).
  - no holes: none seen in hem close-ups; sim visible-zone crossings 0 both.
  - no loose pieces: mattress between the legs is clean red in both foot panels —
    no blue scraps (DR1 man had a star scrap, woman two pieces). Only a small tucked
    cloth edge deep under the pelvis, occluded by the thighs.
  - no skin through cloth: none seen; sim min distance to body final > 0 both runs
    (crossings visible 0).
  - no view up the thighs: front panel bridges the valley past both knees; from the
    foot you see leg skin below the hem edge (real legs, per A) and mattress beyond
    the legs, not a tunnel up the valley to the groin.
  - idle stills (30 s, 6 per person from the foot; viewed 1 and 6 for each): unchanged,
    no new skin-through-cloth.
- **Remaining defects, plainly:**
  - Hem front edge fringe: small teeth/waviness still present along the front hem edge
    in both hem close-ups (woman left thigh edge, man right front edge). Much smaller
    than DR1's spikes; not claimed clean.
  - Waist seam: a dashed stitch line is visible down the torso in both waist panels
    (DR1's waist close-ups showed no seam line; this is now visible).
  - Side view: because of the asymmetric hem, the skirt side edge ends above the knee
    (legs exposed from mid-thigh at the side) — the gown reads shorter at the side
    than from the front. Front panel still reaches mid-shin.
  - Woman foot view: legs spread wide in the product plant, one shoe sole large in
    the foreground (pose, not gown).

## Tests / gates

- `garment_refit_draped_test.py` (new, A): 4 OK. Failing-first recorded above.
- `hospital_gown_test.py`: 21 OK (incl. HemBottomTest, SkirtHemClipTest).
  `drape_garment_test.py`: 13 OK (file unchanged from DR1). `garment_refit_tuck_test.py`: 14 OK.
- recipe-graph (`vitest run --root . tools/openclinxr/recipe-graph/` via heavy-slot):
  first run 157 passed / 1 failed — `K6: the compiled gown_fit command runs
  hospital_gown.py on a fixture GLB` died `spawnSync mise ETIMEDOUT` at its 240 s exec
  cap (final drapes measure 278-310 s sim). Caps raised only (exec 240s->600s, test
  300s->700s, assertions unchanged, commit on top of f8873af69); targeted rerun
  1 passed (247.45 s), full rerun 158 passed RC0 (`dr2-work/recipe-graph.log`).
  The K6 no-gown identity test in that suite pins shipped/no-gown builds'
  steps/order/commands unchanged ("Shipped cases and builds without a gown:
  byte-identical" at the graph level DR1 used); no product TS changed in DR2.
- Licence (`vitest run .../the-selected-scene-assets-have-cleared-byte-lineage.test.ts`):
  15 passed — row-54 crudegown credit still describes real geometry (asymmetric clip
  still cuts the same library skirt).
- Architecture (targeted archunit run via heavy-slot): 87 passed RC0.
- `pnpm spine` (via heavy-slot, log `dr2-work/spine.log`): RC=0, all 13 checks PASS
  (build, typecheck 0.5s via spine, unit 174.4s, admin-ui 99.6s, python 40 files
  0 known red, exam-review, actor, replay, licences, factory-table, site, references,
  assets). `pnpm spine --only typecheck`: PASS RC0.

NOT TESTED: product-plant (5 mm) drape success — refused/timed out as tabled in C, so
the shipped sim keeps DR1's 16 mm plane plant and the runtime garment-support lift is
unchanged (no runtime change made, per brief); seated/walking/standing drape (lying
only, refused for non-lying at compile); non-MPFB2 lying (refused in the tool);
dress/scrub drape (DR1 probes, unchanged); Quest/headset (desktop browser only);
clinical validity of the asymmetric hem (pattern choice for the lying foot view —
side silhouette noted above).

DR2_DONE
