# CH2 — children's bodies and clothes from any case

Built: child bodies (ages 6–17, either sex) and fitted child clothes through the existing Anny → MPFB route; the one marked-garment list with tested ranges; recipe offers a child only marked garments covering the age; skin stays unavailable for children in the recipe view and no playable bundle is written for a child; one render guard every CH2 child render goes through.

## Bodies (proof cases, invented names)

Ordinary builds except Mara (slim, girl 6) and Leo (heavy, boy 10). Height and weight are stated on each invented case; BMI is arithmetic from those two numbers (no growth table used). Eye globe size comes from the Rauscher 2021 table already in the repo (`pediatric_axial_length.py`, doi 10.1111/opo.12814).

| body | age | case height | case weight (BMI) | Anny source height | MPFB measured height | Δ |
|---|---|---|---|---|---|---|
| Mara (F, slender) | 6 | 115 cm | 19 kg (14.4) | 115.0 cm | 114.8 cm | −0.2 cm |
| Tomas (M) | 6 | 116 cm | 21 kg (15.6) | 115.9 cm | 115.8 cm | −0.2 cm |
| Ines (F) | 10 | 138 cm | 32 kg (16.8) | 138.0 cm | 137.8 cm | −0.2 cm |
| Leo (M, heavy) | 10 | 140 cm | 48 kg (24.5) | 139.9 cm | 139.7 cm | −0.3 cm |
| Sofia (F) | 15 | 163 cm | 52 kg (19.6) | 163.1 cm | 162.8 cm | −0.2 cm |
| Adam (M) | 15 | 172 cm | 60 kg (20.3) | 172.0 cm | 171.8 cm | −0.2 cm |

Skeleton segment lengths measured from the baked GLBs (inverse-bind joints, metres): pelvis height 0.611/0.593/0.753/0.730/0.878/0.921, knee height 0.299/0.316/0.366/0.391/0.442/0.488, thigh 0.290/0.277/0.359/0.344/0.417/0.435, shin 0.253/0.273/0.311/0.340/0.376/0.422, upper arm 0.173/0.164/0.210/0.199/0.247/0.252, forearm 0.167/0.166/0.197/0.198/0.223/0.253, shoulder width 0.134/0.164/0.156/0.200/0.182/0.227, hip joint width 0.130/0.140/0.157/0.170/0.187/0.209 (same body order as the table). Weight itself is not measurable from a mesh; the case weight reaches the body through the authored BMI macro (verified in the bake derivation), and girths are reported via the joint widths above, not a tape claim.

## Clothes (each fitted new to each child body: materializer fit or garment swap from the baked body, then garment refit; never an adult garment scaled down)

Bind checks are `cast_bind_check` a–e plus refit `% inside` (bind pose, check pose) and median facet edge from the GLB. All rows below passed a (rig/binding) and b–e for every garment on every body listed, standing (bind) and in the refit check pose.

- Tucked T-shirt (`toigo_basic_tucked_t-shirt`): bind ok on all 6 bodies; refit %inside bind 0.0–0.2%, check pose 0.6–1.4%; facet edge 14.8–23.9 mm.
- Sweater (`toigo_fisherman_sweater`): bind ok on all 6; %inside bind 0.0%, check pose 0.5–1.4%; facet 15.3–22.9 mm.
- Straight-leg jeans (`elvs_jeans_straight_leg`): bind ok on all 6 (primary on girls, swap-then-refit on boys); %inside bind 0.0–0.2%, check pose 0.0–1.2%; facet 8.4–11.7 mm.
- Classic jeans (`punkduck_male_classic_jeans`): bind ok on the 3 boy bodies; facet 16.1–23.4 mm.
- Tight jeans (`punkduck_female_tight_jeans`): bind ok on the 3 girl bodies (swap-then-refit); facet 16.0–22.8 mm.
- Cloth shoes (`toigo_mj_cloth_shoes`): bind ok on all bodies/variants; facet 6.5–9.4 mm. The bind-check proxy match for shoes is 0.5 (the adult row's measured value on adults too); no stronger claim is made.
- Scrub pieces: NOT marked. Direct materializer bakes (girl 10, boy 15) refuse the scrub-trousers fit on child bodies (`Cannot refit as we are not inside`), and the swap route's scrub mesh names do not resolve in the bind check (b fails by naming, geometry fitted). Scrub pyjama wear for children stays unproved.
- Shorts: no cached garment is shorts (searched the provider cache); none was downloaded, so no shorts row exists.

Claimed child range for the marked garments: 6–17. Tested directly at 6, 10 and 15 (both sexes); 16–17 interpolates between the tested 15-year-old bodies and the same garment's passing adult row at 18+.

Seated: refit check-pose %inside above is the seated-leg evidence per garment. Resting-pose settle (chair) succeeded for Ines (10), Leo (10, seat-cloth warning 9.4 mm) and Sofia (15); it refused for both 6-year-olds (buttocks and heel/ball floor gaps — feet do not reach the floor from the adult chair) and for Adam (buttocks gap). Lying (bed, supine) succeeded for Ines (head-gap warning 24.2 mm, a known open fault) and Adam (no warnings); `cast_bind_check` a/c fail on the posed preview GLBs by construction (the preview writes pose rotations into the rest nodes), so lying is judged from the settle measurements, not the bind check.

Stills: 18 clothed PNGs (front/side/back per body, plain flat skin colour) under `/Volumes/files/openclinxr-assets/store/cleanup-2026-12-19/ch2/stills/`, each rendered only after `child_render_guard` passed in Blender (guard OK lines name the top, bottoms and shoes relied on). I did not grade the pictures; body judgement above is from the numbers. No undressed or partly dressed child was rendered, viewed or kept: the guard probe on a naked cube scene refused before any render, and the two girl bodies whose tucked-tee hem sits inside the jeans waistband were first refused by the guard until the belly-band rule counted the waistband (measured: tee ymin 0.801 m vs belly band 0.799 m on Ines, jeans ymax 0.842 m).

## Files

- `packages/openclinxr/shared-schemas/src/child-safety.ts` — `CHILD_GARMENT_MARKS` (the one marked list: file, slot, covers, age range, verdict), `childGarmentMarkForToken`, `CHILD_GARMENT_TOKENS` derived from it; R4 age-range check.
- `packages/openclinxr/shared-schemas/src/index.ts` — publish the marks + `actorAgeYears`.
- `tools/openclinxr/recipe-graph/garment-table.ts` — `childGarment`/range/verdict from the marks (empty set removed); `garmentChildOfferable`.
- `tools/openclinxr/recipe-graph/compile.ts` — child garment choices filtered to marked+in-range (gown never to a child); child case-skin node unavailable with refit reading the bake; under-6 bake node unavailable.
- `tools/openclinxr/recipe-graph/draft.ts` — draft offers a child only marked in-range garments.
- `tools/openclinxr/recipe-graph/node-state.ts`, `run-nodes.ts` — `unavailable` node state; run skips unavailable steps with their reason; `writeBundle` refuses an actor carrying an unavailable step.
- `packages/openclinxr/factory-station-core/src/recipe-graph-types.ts` — `RecipeNode.unavailable`, state kind `unavailable`.
- `packages/openclinxr/ui-route-admin/src/recipe-graph-node.tsx`, `recipe-checklist.tsx` — "not available yet" presentation and status sentence.
- `packages/openclinxr/factory-stations/src/body_param/phenotype_macros.py` — `child_body_age_refusal`: under 6 plain refusal (5 refused, 6/17 build, 18 adult).
- `tools/openclinxr/asset-pipeline/anny/generate_mesh.py` — under-6 refusal in `normalized_anny_phenotype`; child cupsize stays small through 17 (adults byte-identical).
- `tools/openclinxr/evidence/blender/materialize_mpfb_humanoid_candidate.py` — supplied-route under-6 refusal; supplied-child eye size from the case age (Rauscher 2021); unauthored adult bust defaults zeroed for supplied children.
- `tools/openclinxr/asset-pipeline/makeclothes/child_render_guard.py` (+ test) — the one render guard.
- Tests: `child-safety.test.ts` (shared + recipe), `garment-table.test.ts` via recipe child-safety, `draft.test.ts`, `compile.test.ts`, `child_age_limits_test.py`, `child_render_guard_test.py`.
- `docs/madr/0069-*.md` CH2 update; export ceiling 52 → 56 in the architecture ceiling test (consumers above).
- Proof (not committed): `/Volumes/files/openclinxr-assets/store/cleanup-2026-12-19/ch2-work/` (phenotypes, Anny manifests, bakes, refits, bind JSONs, resting poses, logs, `summary.json`) and stills under `../ch2/stills/`.

## Tests

- `python3 -m unittest discover -s packages/openclinxr/factory-stations/src/body_param -p child_age_limits_test.py` — 7 passed (age 5 refused; 6, 17 build; 18 adult).
- `python3 -m unittest discover -s tools/openclinxr/asset-pipeline/makeclothes -p child_render_guard_test.py` — 11 passed (dressed passes; naked, top-only, bottoms-only, no-shoes, gown-alone, hidden garments, crop top refused).
- `python3 -m unittest tools.openclinxr.evidence.blender.supplied_route_test` — 29 passed.
- Anny package python tests — passed. Resting-pose python tests — 5 passed.
- `vitest run child-safety.test.ts garment-table.test.ts draft.test.ts resting-pose-compile.test.ts node-state.test.ts` (recipe) + shared-schemas `child-safety.test.ts` — 88 passed, including: dressed child in marked library garments has no CH1.R3/R4 problem; adult-only garment (`mindfront_male_trousers_1`, `elvs_crude_t-shirt_male`) on a child has an R4 problem; marked garment outside its range (age 5) has an R4 problem; scrub on a child has an R4 problem; bundle refused with a skin gap and written without one.
- `vitest run compile.test.ts` (full) — 38 passed, including the CH2 test pinning adult upper/lower/shoe choice lists byte-identical to the pre-CH2 lists, child lists filtered, skin `unavailable` state, refit reading `mpfb_bake`, age 17 in range and age 5 offered nothing with the under-6 bake refusal.
- Typecheck: shared-schemas, factory-station-core, ui-route-admin — all Done.
- Proof renders: guard probe refused a naked cube scene; 6/6 bodies passed the guard in Blender and rendered front/side/back.

## What failed

- Scrub direct bakes refuse on child bodies (above); scrub swap bind b fails by mesh naming. Scrub is therefore unmarked for children.
- Seated resting settle refused for both 6-year-olds and for Adam (support sized for adults; feet/buttocks gaps). Seated garment evidence is the refit check pose instead.
- First stills pass wrote no files: the render script used a Blender 5.3 engine enum that does not exist and exited 0 without `--python-exit-code`. Fixed (enum chain + exit code); all 18 stills then rendered, each behind the guard. The first guard version also refused the two girl bodies on the belly band until the tucked-in waistband was measured and counted.

## Not tested

- Ages 16 and 17 bodies were not baked (range interpolates 15 → adult, stated above); ages under 6 refuse without a body build attempt in Blender (unit-level refusal only).
- No child skin, hair or playable bundle (skin is the next card by design); the recipe stills endpoint (browser capture) does not call the Python guard — it is not a CH2 render path, and CH2 proof renders all went through `assert_blender_scene_clothed`.
- Walking poses were not tested for the child garments (standing bind + refit check pose + seated/lying settle only).
- A pediatrician has not reviewed the CH1 rules or these garments (CH1.R9 still applies to cases).

CH2_DONE
