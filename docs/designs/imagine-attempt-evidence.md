# Grok Imagine skin attempt (2026-08 to 2026-11): measured failures

Source: read-only analysis of main a900aaf9a on 2026-11-19, from tracked
manifests, reports, provenance JSON and commit messages. The Imagine output
bytes live in a removed scratch worktree and the unmounted asset store, so no
image in this record was pixel-graded.

## Pipeline

1.  MPFB body baked and rendered; Imagine `image_edit` on the render gives
    goal portraits (Aisha goal_front sha 534c0468, 1024²).
2.  UV islands (face core 710x430, scalp, eye, brow band) cut from the atlas,
    edited by Imagine with a flat-light texture prompt (face core returned
    1312x784).
3.  ECC-affine plus Farneback lock back onto UV texels; gate median shift
    <= 4 texels at 4096.
4.  `face_replay_compose.py` (low band from the tone-transferred base, high
    band from the island) and `face_replay_colour.py` (global Lab affine to
    the goal render).
5.  The face_realism station replays steps 4 onward from sha pins and refuses
    any model stage.

Families variant (`tools/openclinxr/asset-pipeline/skin/families/manifest.json`):
three CC0 skins01 atlases, 6 crops each, Imagine-edited, high band only.

## Measured failures

| # | failure | numbers | source |
|---|---|---|---|
| 1 | lighting baked into the rewrite | Aisha Imagine atlas r_S -0.296, mirror \|L bias\| 1.071; CC0 baseline -0.023, 0.433 | commit b11af9213, `skin/families/leak-baselines.json` |
| 2 | invented features | body2 crown: mouth-like image and seam; crown_step 27.0 against bound 8.0; face-tile L shift -23.8; brow candidate b added a second brow pair | `tools/openclinxr/evidence/second-subject/second-subject-r3-report.json` |
| 3 | UV drift | lock passes of 6 crops: young 3, middle 4, old 4 | `skin/families/manifest.json` |
| 4 | no case link | 0 fixtures set `skin_asset_id` or `reference_portrait` | `git grep` over `packages/openclinxr/scenario-fixtures` |
| 5 | partial goal fit | second-subject r2 render_vs_goal 1 of 4 regions; regional chroma 3 of 4 held-out patches | commit e7b2a8ded |
| 6 | tone anchors unsound | goal tones `unassessed`; KM model misses middle forehead dE 5.67 and old forehead 7.00 against half-gap 5.44 | commit a69c3e624 |
| 7 | reproducibility | goal_front/goal_yaw input render shas not retained; Aisha driver model unrecorded | `tools/openclinxr/asset-pipeline/reference-set/manifest.json` |

Imagine limits at the time: one reference image (about 768 px) and one output
per call.

## What shipped

| actor GLB | skin source |
|---|---|
| `mpfb-ob-patient-aisha` | per-case Imagine chain (colour-solve replay sha 948b9a3e, fixed to 93c00837) |
| `mpfb-clinical-physician-adult` | Vitruvian remap over the Imagine-rewritten old family |
| all other humanoids | MPFB enhanced_skin bake, Vitruvian or CC0 |
