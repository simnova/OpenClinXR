# MiniMax H3 case skin station (`minimax_skin`)

*   **Author:** Patrick Gidich
*   **Status:** In Review (v6, EGM review round 2; round-1 resolutions in
    [minimax-h3-skin-station.review.md](./minimax-h3-skin-station.review.md);
    run results in [minimax-h3-skin-station.round-evidence.md](./minimax-h3-skin-station.round-evidence.md))
*   **Date:** 2026-11-19; v6 2026-11-20 (EGM review round 2, Stage 7: Round 3
    runs every detail source).

--------------------------------------------------------------------------------

## Overview

An authoring-time factory station that turns one adult case actor's phenotype
into a MakeHuman skin on the hm08 UV layout: `<actor>.mhmat` plus `albedo.png`,
`normal.png` and `roughness.png`, loadable by MPFB. MiniMax H3 Image, reached
through OpenRouter, supplies fine skin detail for three body regions sent as
five crop units (face; forearm and hand, each side). The CC0
MakeHuman base skin supplies tone (shifted to the actor's tone token) and every region
not generated. Every model output is frozen by sha256; replay makes zero model
calls. The runtime never calls a model (operator directive D9 in
`agents/rules/GUARD_SAFETY.md`: no LLM in the production path except narrow
runtime dialogue). The station ends in graded renders against the CC0 control
(directive D12, same file: never publish an ungraded image).

Operator direction for the paid hosted dependency: this session, 2026-11-19
("take an approach using MiniMax H3 Image (on openrouter ...) you'll create a
new station"). `agents/rules/GUARD_BLUEPRINT.md` forbids cloud or paid
dependencies unless explicitly approved; this approval covers authoring-time
use only, and no shipped GLB changes in this design.

### Terms

*   Case: a scripted clinical encounter (virtual standardized patient) in the
    OpenClinXR exam skeleton. Case actor: a person in it. Case fixture: the
    case's generated data. Phenotype: the actor's appearance record in
    `actor-phenotype.v1.json` (age, `skin_tone` tone token,
    `gender_presentation`, ...).
*   Operator: the human project owner; approves spend and scope. Author: the
    agent session that wrote this design. Orchestrator: the agent session
    running the station; it grades candidates and renders at native
    resolution and records the grade in `<run>/grade/` (turnaround picks in
    `turnaround/turnaround-pick.json`, `pickedBy`).
*   Cagematch: routes run on the same actor, regions and `n`; their
    `gates.json` tables and contact-sheet columns are compared side by side
    and the orchestrator's grade picks the winner.
*   Materializer: the build step that turns a case fixture into the actor's
    MPFB body; it owns `SKIN_TONE_RGB`.
*   Embed slice: the later change that registers the station, writes
    `skin_asset_id` into fixtures and ships skins in GLBs.
*   CC0 packs: MakeHuman system assets `skins01`, `shirts01`, `pants01`.
    MAKESKIN, ENHANCED_SSS, LAYERED: MPFB skin material modes.
*   EGM: the Elephant-Goldfish design review process this document goes
    through.
*   Tara: `parent_tara_johnson_v1` (`warm_light`), the round-1 actor.
*   Routes: A, crop edit (crop, guide); B, A plus an H3 portrait reference;
    C, whole-atlas edit; D, analogy with turnaround references (closed).
    Round N is a paid generation round (round-evidence doc, run map).

### Current state (2026-11-20)

Round 1 (routes A and B) kept one unit per route (`forearm_hand_L-1`);
every other unit is CC0. Route D passed 0 of 12 and is closed. Round 3
(run6, $1.41): 1 G2b pick in 57 scored results (40 H3 crop edits, 12 Alt 8 syntheses, 5 Alt 4 units), E4
`bd20df1a` on `forearm_hand_L-1`. H3 UV-crop face edits stop (0 of 32).
E6a was refused by moderation. Alternative 8 as built fails on tiling
and feature loss; Alternative 4 fails on procedural noise. Next round, if
any: E4 at n=8. The E4 repeat (n=8, $0.21) gave a second
G2b pick, `1dc0860d`, which replaces `bd20df1a` on `forearm_hand_L-1`;
E4's settings become route A's defaults. Run history: round-evidence doc.

Later 2026-11-20 (run6, $0.77 more, total $2.39 by billed cost): the H3 target T-pose sets tone
(one global Lab shift, then per-region a*/b*); H3 edits of flat-lit renders of the
case body, projected back through each camera, replace UV-crop edits for detail
(hand, palm, face front and three-quarter, neck, upper arm, legs; 8 of 9 calls kept
one pick; face picks reproduced by two image gates, 2 of 2 on a held-out call). Final skin `run6/redit/skins/t3`, rebuilt from `chain-t3.json` by
`redit_chain.py` with no provider call. Fine face detail is held at x0.2 by choice
(full gain reads as pits under light); an 8192 atlas adds 12 % at full gain.

## The Problem

The 2026-10 Grok Imagine attempt produced one shipped per-case skin (OB Aisha)
and three shared skin families. Its measured failures are copied, with sources,
into [imagine-attempt-evidence.md](./imagine-attempt-evidence.md):

1.  Lighting baked into the rewritten atlas (leak r_S -0.296 against -0.023 for
    its CC0 source; commit b11af9213).
2.  Invented features (a mouth-like image painted into a scalp island; crown
    step 27.0 against bound 8.0; `second-subject-r3-report.json`).
3.  UV drift: 3 or 4 of 6 crops per family passed registration
    (`skin/families/manifest.json`).
4.  No case link: no case sets `skin_asset_id` or `reference_portrait`.

Imagine took one reference at about 768 px and returned one image per call.
H3 takes up to 16 references, returns up to 10 images per call (`n`), and
renders 1K/2K/4K (OpenRouter model page, accessed 2026-11-19). A layout guide
can travel with each crop (failure 3), and the station picks from N candidates
(failures 1 and 2) instead of accepting the only one.

## Goals

*   G1. For an adult actor id, produce `<actor>.mhmat`, `albedo.png` (4096²,
    sRGB), `normal.png` (4096², tangent space, OpenGL +Y), `roughness.png`
    (4096², linear) that MPFB 2.0.18 loads with
    `HumanService.set_character_skin(mhmat, basemesh, skin_type="MAKESKIN")`
    without error, every image texture node bound to a loaded image.
*   G2a. Tone follows the phenotype, deterministic: for the two E2E actors
    `parent_tara_johnson_v1` (`warm_light`) and `patient_robert_hayes_v1`
    (`warm_medium`), the face-region mean Lab distance between their albedos
    is at least 0.5x the Lab distance between the two tokens (11.6, see
    Technical Plan step 1). Asserted on the CC0 control column; no model is
    involved; it holds by construction (step 6 shifts every column's low
    band to the token) and is a regression check on the tone shift.
*   G2b. Detail the control lacks, from any source (H3 edit, swatch
    synthesis, LAYERED bake): the unit's detail passes the gates, the
    detail-gain floor and the written grade (Round 3) against the control
    at native resolution. Otherwise the unit keeps CC0, reported
    `g2b: control_only`. The 1..4-texel band is 0.22-0.88 mm on the face,
    0.37-1.5 mm on the hand, 0.54-2.2 mm on the forearm; the forearm cannot
    hold pores, so its G2b is fine wrinkle and colour mottling.
*   G3. Per candidate: registration (Farneback on the 4..64-texel band after
    an ECC fit at 32 texels), lighting leak (12..64 texels, the band the
    composite discards), invention (1.5..12 texels), plus Round 3's gain
    floor and grade. Shading below 12 texels has no gate; grade rule (b)
    covers it. Bounds: step 5. A unit with no passing candidate keeps CC0.
*   G4. Replay: from a recorded run, the composite, normal, roughness and
    `.mhmat` rebuild byte-identical with zero network calls. Replay skips the
    gates and reuses the recorded picks and warps.
*   G5. Graded renders: head-and-shoulders front, three-quarter, face
    close-up and both forearms, for each route (A, B) and the CC0 control, plus
    one contact sheet; graded by the orchestrator at native resolution before
    anything is published.

## Non-Goals

*   Minors. `plan` refuses `phenotype.age < 18`. No child crop or child portrait
    is sent to a hosted provider in this design; child skins need a separate
    operator decision.
*   Torso, legs, genital and nipple regions as skin to edit. They keep the
    CC0 base (under garments in every case) and are never sent as edit crops.
*   Unclothed full-body renders. Renders frame head-and-shoulders and forearms.
    Exception (operator, 2026-11-20): Route D's turnaround renders and its
    text-to-image request show a full body in minimal underwear (grey briefs,
    and a chest band for a female phenotype). The unclothed variant
    (`--wear none`) was refused by MiniMax (run5) and removed from the code.
    Exception (operator, 2026-11-20): Round 3 arm E6a sends the whole
    tone-shifted CC0 atlas, torso and nipple islands included, with the
    genital region grey.
*   Bypassing a provider safety refusal. A refusal is recorded verbatim, the
    region keeps CC0 pixels, and no reworded retry is sent.
*   Embedding into shipped GLBs, writing `skin_asset_id` into fixtures, and
    registering `minimax_skin` as a `ProductionStationId`. All three belong to
    the embed slice that follows an operator grade; this station's run report
    carries the ids that slice will write.
*   Local MiniMax weights: about 138 GB (33.1B DiT plus encoder), datacentre
    GPUs, and the licence excludes the United States (Q4).
*   Scalp. Hair covers it and it is where Imagine invented features.
*   Neck. Its faces are classified (78 faces on 4 UV slivers in hm08) but no
    sliver is large enough to crop; it keeps the CC0 base.
*   Stature. The base body keeps MPFB's default height macro; the hm08 UV layout
    does not change with height, and the height solve lives in the materializer.

## Open Questions

*   **Q1** (answered 2026-11-20): OpenRouter forwards
    `provider.options.minimax.disable_prompt_enhanced`; MiniMax rejects it on
    edits with HTTP 400 "disable_prompt_enhanced is not supported for image
    edits, prompts are always enhanced (2013)". The station does not send it.
*   **Q2** (partly answered 2026-11-20): `resolution: "1K"`, `aspect_ratio:
    "2:3"` decodes to 832 x 1248. Other aspects: each candidate's decoded size
    is stored in `candidates/<sha>.json` (`size`).
*   **Pricing** (measured 2026-11-20, probe plus round 1): completion tokens
    = output pixels / 256 at $3.80/M (832 x 1248 billed 4056); prompt tokens
    at $1.83/M are billed once per output image, about 8000 per 2048-px
    reference and 2500 for the route B portrait. `usage.cost` is present in
    the response.
*   **Q3** (closed unless Round 3 yields a G2b pick): Can H3 make a usable
    normal map from an albedo reference?
*   **Q4** (read and ruled 2026-11-20): the MiniMax-H3-Image Community License (2026-11-10,
    github.com/MiniMax-AI/MiniMax-H3-Image/blob/main/LICENSE) grants rights
    only in an Applicable Territory that excludes the EU, UK, Republic of
    Korea and United States (I.3, I.5, II); V.4 forbids using or displaying
    Outputs outside it; I.8 and I.12 extend the licence to Outputs made
    through a Hosted Service (APIs). VI.4: MiniMax claims no rights over
    Outputs. V.3: Outputs may not improve another AI model. Exhibit A 14
    bars high-risk automated decisions in healthcare. The MiniMax Open
    Platform Terms (Nanonoble Pte Ltd, effective 2026-03-30) offer a United
    States service region, give the customer ownership of generated
    content, let MiniMax use inputs and outputs to improve its services, and
    bar HIPAA data in the US region; they do not mention the community
    licence. OpenRouter Terms 6.1 defer output ownership to the model's
    terms. Which document governs H3 outputs bought through OpenRouter from
    a US location is UNKNOWN; it is a legal question for the operator.
    Operator ruling 2026-11-20: "Accept API terms, go" (the MiniMax Open
    Platform Terms govern this station's API use).

Decided: routes A and B side by side in round 1 (2026-11-19); Round 3 runs
A, a whole-atlas test (route C) and swatches.

## Critical User Journeys (CUJs)

### CUJ 1: Generate a skin for one actor

*   **Given**: `OPENROUTER_API_KEY` in the environment, Blender 5.3.0 at
    `OPENCLINXR_BLENDER_53`, MPFB 2.0.18 in that Blender, CC0 `skins01` staged
    in `.openclinxr-local/provider-cache/skins/sources/makehuman-skins01/`.
*   **When**: `pnpm --filter @openclinxr/station-minimax-skin exec tsx src/run-case.ts peds_asthma_parent_anxiety_v1 parent_tara_johnson_v1 --route both`
    (`--route A|B|both|D`; `--units <id,...>` limits the units sent; route D
    also takes `--wear underwear` and `--until <stage>`)
*   **Then**: `<store>/minimax-skin-cases/peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run<N>/`
    holds `calls/`, `candidates/`, `gates.json`, `route-A/` and `route-B/`
    (each with the four maps and `.mhmat`), `renders/` (5 framings x {A, B,
    control}) and `contact-sheet.png`; the tracked
    `packages/openclinxr/stations/minimax-skin/src/run-report.json` names each
    file's sha256.

### CUJ 2: Replay without the key

*   **Given**: a recorded run and no `OPENROUTER_API_KEY`.
*   **When**: `run-case.ts ... --replay run<N>`
*   **Then**: maps and `.mhmat` rebuild byte-identical; zero network calls (the
    client's live transport raises when `MINIMAX_SKIN_REPLAY=1`); a missing or
    mismatched stored candidate refuses with region, route and sha.

### CUJ 3: Provider refusal

*   **Given**: a call returns HTTP 4xx with a moderation or policy message, or
    returns fewer images than `n`.
*   **Then**: `calls/<id>.json` carries `status: "refused"` or
    `status: "partial"` and the verbatim error body; that region keeps CC0
    pixels if no candidate survives; no reworded retry.

## Technical Plan (Architecture)

```text
case fixture phenotype ─► plan (adult only, tone token, prompts, cost cap)
                                  │
Blender 5.3 + MPFB 2.0.18 ─► base_body: human from macros, default rig
                              ─► mesh.npz (verts, faces, uv, normals, weights)
                                  │
              regions: masks from weights, CC0 base pick + tone shift ─► base
              atlas 4096, crops per UV island, guides, alternate CC0 crop
                                  │
          Route B only: H3 text-to-image portrait (phenotype, flat light)
                                  │
             H3 edit per unit: refs [crop, guide, (portrait)], n=4, 1K, png
                                  │
         gates on detail band: registration, leak, invention ─► pick
                                  │
     composite: low band = base shifted to tone token; detail = picked candidate
                                  │
          albedo ─► derived normal, roughness ─► .mhmat ─► MPFB MAKESKIN renders
```

### Station shape

The station is a standalone workspace package with a CLI, not a
`ProductionStationId`. Registering one means a schema in
`factory-station-core/src/catalog-mod.ts`, a runner in
`factory-stations/src/station-runners.ts` and an entry in
`the-station-runners-are-reachable-by-station-id.test.ts`; no consumer reads
this station's output until the embed slice, which registers it then.

*   TypeScript (`packages/openclinxr/stations/minimax-skin/`) owns plan, run
    allocation, stage order, and every process launch.
*   Python (`tools/openclinxr/asset-pipeline/skin/minimax-h3/`) owns pixels,
    the OpenRouter client, and the Blender scripts.
*   Blender runs only through `createLocalComputeServices`
    (`@openclinxr/service-local-compute/local`), which holds a `blender` compute
    slot. A direct `spawn` of Blender from TypeScript would raise the
    `DIRECT_COMPUTE_LAUNCH_CEILING` (136) count, which may only fall.
*   Non-Blender Python stages run as `mise exec -C <repo> -- python3 <script>`
    with `MISE_EXEC_AUTO_INSTALL=false`.
*   Every child process gets `OPENROUTER_API_KEY` removed from its
    environment except the `generate` and `portrait` stages.

### Steps

1.  **Plan (TS, pure).** Read
    `packages/openclinxr/scenario-fixtures/generated/actor-phenotype.v1.json`
    by path from the repo root (`entries[caseId][actorId].phenotype`; no import
    of another package's `src`). Refuse: unknown case or actor; missing `age`
    or `age < 18`; `skin_tone` not a key of `tone_tokens` in
    `tools/openclinxr/asset-pipeline/reference-set/reference_constants.json`.
    Tone target = that token's RGB (the materializer's `SKIN_TONE_RGB`, encoded
    sRGB) converted to CIELAB D65: `warm_light` 68.24/11.51/19.09,
    `warm_medium` 56.71/12.27/19.96 (distance 11.6).
    `tone_anchors_Lab` in `skin/families/tone-report.json` is not used: it
    covers 3 of 6 tokens and was measured from lit Imagine portraits, which the
    reference set marks `unassessed`.
    Sex from `gender_presentation`, female checked before male (`adult_female*`
    → female, `adult_male*` → male, else refuse). Output: regions, prompt texts
    (built by `prompts.py` and read back, single owner), and a cost estimate.
    Refuse when the estimate exceeds `--max-usd` (default 3.00).
2.  **Base body (Blender 5.3).** The script asserts Blender 5.3.0 and MPFB
    2.0.18. Macros come from
    `packages/openclinxr/factory-stations/src/body_param/phenotype_macros.py`
    `derive_macro_dict_from_authored_phenotype(phenotype)` (added to
    `sys.path`; one translator for the repo); height stays at its default.
    `HumanService.create_human()`, macros applied,
    `add_builtin_rig(basemesh, "default")`. Export `mesh.npz`: vertices,
    faces, UVs, vertex normals, per-vertex weights for bones `head`, `neck01`,
    `neck02`, `lowerarm01.L/R`, `lowerarm02.L/R`, `wrist.L/R`, all finger
    bones, the `orbicularis03/04` and `oris*` face bones, and the `body` helper
    group. Measured on Tara: 19158 vertices, 18486 polygons, 7 s. `base_body.py`
    does not pick the base skin: the pick needs the face mask, which regions
    builds.
3.  **Regions and base pick.** Per-face max bone weight assigns faces to: `face`
    (head bone, vertex normal z > 0.2 in rest pose, below the eyebrow line +
    30 mm), `neck` (neck bones; classified, not sent), `forearm_hand_L`,
    `forearm_hand_R`. Each sent region is split into UV islands, and each
    island of at least the minimum size is one crop unit: `face` keeps only its
    largest island (eyeballs and mouth interior are separate islands);
    `forearm_hand_<side>-0` is the hand and `-1` the forearm. Tara: 5 units.
    Feature zones for the guide and the invention gate: eyelids = faces
    weighted to `orbicularis03/04` (`eye.L/R` weight the eyeball helpers, not
    the lids); lips = faces weighted to `oris*`. The hm08 body mesh is closed,
    so there are no eye-hole or mouth-hole boundary loops to trace.
    Base pick: `base-skins.json` lists each staged CC0 `skins01` skin with
    tags, sex and measured face-region mean Lab (D65, sRGB decode; 23 rows, 8
    excluded by `/makeup|genital|sexy/`). Ranking = same sex tag if any exists,
    then nearest Lab to the tone target, ties by id. Rank 1 is the base; rank 2
    is the gates' known-good alternate (step 5). Each is resampled to 4096²
    and shifted in Lab so its face-region mean equals the tone target. No
    `skins01` skin is tagged male, so male actors fall back to nearest Lab over
    all skins (`sexMatched: false` in `base-pick.json`).
    Faces are rasterised into 4096 UV masks (feather 16 texels). Crop = unit
    bbox padded 32 texels, aspect clamped to 1:3..3:1 by padding, resampled
    (Lanczos) so the long side is 2048. The output is requested at 1K, about
    one output pixel per atlas texel on the face and hands; 2K would add
    upsampled pixels the 4096 atlas cannot hold. The guide image (same size): unit mask
    in mid grey, eyelid and lip zone outlines in pure red, island boundary in
    pure blue, black elsewhere. `texelsPerOutputPx` = atlas texels per crop
    pixel, recorded per unit; below 1 means the crop is upsampled (Tara: face
    0.637 = 1.6x, hands 0.417 = 2.4x, forearms 0.257 = 3.9x). The face island lies rotated in hm08 UV (top of the head points
    left); the prompts say so.
4.  **Generation (Python client, stdlib only).**
    `POST https://openrouter.ai/api/v1/images`, body:
    `{"model": "minimax/minimax-h3-image", "prompt": ..., "n": 4,
    "resolution": "1K", "aspect_ratio": <nearest listed ratio to the crop>,
    "output_format": "png", "input_references": [{"type": "image_url",
    "image_url": {"url": "data:image/png;base64,..."}}]}`. Response
    `data[i].b64_json` decoded, stored as `candidates/<sha256>.png` with a
    sibling `candidates/<sha256>.json` (call id, region, route, index, decoded
    size). The reference-set `reference_set.py` record kinds describe portraits
    and goal renders, not candidates, so the station keeps its own record. The
    call record stores the request without the Authorization header, the
    prompt, the reference shas, `usage`, HTTP status, and error body. Retry:
    none on 4xx; one retry after 5 s on 429 or 502, recorded as a second call.
    Route B adds one text-to-image call (`n: 2`, `aspect_ratio: "3:4"`) for a
    head-and-shoulders portrait, clothed, front, flat light, and passes the
    first candidate passing a flat-light check (face-region luminance spread
    left vs right half < 8 L*) as Picture 3. Prompt template (task, layout,
    material, exclusions), with `<Picture N>` naming: see `prompts.py`.
5.  **Gates.** Every scale is in 4096-atlas texels, converted to crop pixels
    with the unit's `texelsPerOutputPx`. Masks are eroded 24 texels from the
    island edge. Lab conversions use float32 reimplementations of skimage's
    D65 formulas (`skinlib.to_lab/to_rgb`, max difference 5e-5) (memory: round-evidence doc).
    *   Registration: work at a fixed 2 atlas texels per pixel (a fixed pixel
        size made the forearm crops 4x upsampled and Farneback read an 8-texel
        warp as 0.03 texels). ECC (MOTION_AFFINE, 200 iterations, eps 1e-5) on
        the gradient magnitude of L* blurred at 32 texels, so it fits global
        layout only. Sanity bound: affine singular values within 1 ± 0.10 and
        shift ≤ 64 texels, else value 64 and the recorded warp is the
        identity (Round 3 change 7). Then Farneback flow between the
        contrast-stretched 4..64 texel bands of base and warped candidate;
        value = median flow magnitude over the textured half (gradient above
        the median) of the eroded mask, in texels.
    *   Leak: |Pearson r| between L* of the band sigma 12..64 of the
        candidate and the rasterised shading proxy (max(0, n·key) for the
        grade rig's key light direction, n.y, and n.z for front light);
        value = max of the three. The composite discards that band, so this gate rejects
        candidates whose shading would also be present at finer scale.
        `skin/families/leak_check.py` is not reused: it launches
        `/Applications/Blender.app` (5.2) and measures the faces-core island
        only.
    *   Invention: in the free zone (eroded mask minus the eyelid and lip zones
        dilated 24 texels), threshold |L* band 1.5..12 texels| at the base
        crop's own 99.5th percentile; value = area of connected components of
        at least 150 texels² per 1000 free-zone px, minus the base crop's. Pores
        fall under the area floor; the synthetic lip outline does not. Hand
        veins and knuckle creases also exceed it (round 1: 74..274 against
        38..48), so on hands it counts anatomy the base lacks.
        Canny edge density (v3) was dropped: it measured texture, and a pasted
        mouth over textured skin lowered it. The crown-step measure in
        `face_replay_compose.py` scores a seam between composite and base, not
        marks inside a crop, so it is not reused. Its `robust_lowband` and
        `join_refresh` transfer a registered donor island's high band; this
        station keeps the base's layout and swaps only its detail band, so the
        band split is not shared. Its keep-out construction is (Round 3
        change 6).
    *   Bounds, per unit: known-good column = the rank-2 CC0 skin's crop of the
        same unit (same layout, another person's pores); the base crop's
        resample round trip is recorded beside it as `roundTrip`, since every
        gate reads about 0 on it and no generated candidate could reach that
        floor. Known-bad column = the base crop under a sinusoidal warp of
        amplitude 8 and period 128 texels (registration; a pure shift is
        absorbed by ECC), multiplied by the shading proxy at 30 % (leak), and
        with a pasted lip outline at the deepest point of the free zone
        (invention). Bound = known-good + 0.5 x (known-bad - known-good). A
        gate whose known-bad does not exceed its known-good on a unit is
        written with `separated: false` and not applied to that unit; the pixel
        grade covers it. Round 1 also requires the orchestrator's pixel grade;
        a bound that disagrees with the grade is reported, not silently moved.
    *   Measured columns per unit (scratch-run1): round-evidence doc, "Gate columns".
        Registration separates on the face only.
    *   Pick: among passing candidates, smallest sum of normalised applied
        gate values; ties by candidate sha.
6.  **Composite and maps.** Warp the pick by its recorded warp into the
    crop frame and back to atlas UV. Low band: base atlas shifted in Lab so the
    face-region mean equals the tone target. Detail band from the pick,
    feathered by the region mask. Normal: height = detail-band L* / 100, smoothed at
    sigma 1 texel (the base is a 2x Lanczos upsample), differentiated per
    unit of mesh surface: each texel's gradient is divided by that texel's
    surface length, rasterised per polygon from `base/mesh.npz` (face 0.22
    mm, hand 0.37 mm, forearm 0.54 mm). One scale for every column, fixed by
    the CC0 base: p99 surface slope over the body eroded 6 texels = tan 6
    deg. The tilt ramps to zero over the last 6 texels inside each island
    edge. Tangent space +Y. The earlier per-texel slope is in the round-evidence doc.
    Roughness: 0.55 + 0.6 x local std of detail L* (7x7), lips mask 0.45,
    clipped 0.35..0.80 (MPFB default 0.7 and mhmat example 0.5 bracket it;
    refined in round 2). PNG via Pillow 12.3.0, `compress_level=6`,
    `optimize=False`; numpy 2.5.1; opencv-python-headless 5.0.0.93 (same pins
    as CI nightly).
7.  **MakeSkin packaging.** Literal `.mhmat` per route:

    ```text
    name minimax_skin_<actor>_<route>
    tag minimax_h3
    diffuseTexture albedo.png
    normalmapTexture normal.png
    roughnessmapTexture roughness.png
    roughness 0.55
    normalmapIntensity 0.8
    sssEnabled True
    sssRScale 5.0
    sssGScale 2.5
    sssBScale 1.0
    license CC0 base + MiniMax H3 output (terms UNKNOWN, see Q4)
    ```

    The control column uses the same writer with the CC0 base atlas shifted to
    the tone target, its derived normal and roughness, and
    `license CC0`.
8.  **Renders (Blender 5.3 Cycles, 128 samples, 1600x1600).** Rig: key sun
    azimuth 35°, elevation 30°, strength 3; fill 0.6 opposite; world 0.3 grey;
    AgX default view. Cameras (85 mm): front head-and-shoulders,
    three-quarter (yaw 35°), face close-up, forearm L, forearm R. The body
    wears MPFB procedural eyes, a plain grey T-shirt (CC0 `shirts01`
    `toigo_basic_tucked_t-shirt`) and dark cargo pants (CC0 `pants01`), each
    lifted 4 mm by a DISPLACE modifier: without it the body showed through at
    the shoulders and chest, and neither garment has a delete group. A vertex
    mask from the mhclo references was tried and opened a hole visible inside
    the collar. Columns: route A MAKESKIN, route B MAKESKIN, CC0
    control MAKESKIN; plus one ENHANCED_SSS render of the winner (cagematch
    row). Contact sheet: 3 columns x 5 rows, labels below each tile.

### Records and interfaces

Run directory, `<store>/minimax-skin-cases/<caseId>/<actorId>/run<N>/`:

```text
plan.json            planMinimaxSkin output, verbatim
base/                mesh.npz, base-body.json, base-atlas.png (4096², CC0 pick
                     shifted to tone), base-pick.json {id, png, sha256, faceLab,
                     dE, sexMatched, labShift, atlasSha}
regions/regions.json {regions: [{id, region, texels, bbox:[x0,y0,x1,y1],
                     cropSize:[w,h], aspect, texelsPerOutputPx, maskSha, cropSha,
                     guideSha}], basePick, knownGoodAlt, classifiedFaces,
                     zones, notSent:["neck"]}
regions/<unit>-{mask,crop,guide,alt}.png, zones.png, lips.png
portrait/            route B only: candidates and portrait-pick.json
calls/<callId>.json  CallRecord
candidates/<sha>.png + <sha>.json {callId, region, route, index, size:[w,h]}
gates.json           {bounds: {<unit>: {<gate>: {knownGood, knownGoodSource,
                     roundTrip, knownBad, bound, separated}}},
                     routes: {A|B: {<unit>: {candidates: [{sha, registration,
                     leak, invention, pass, warp:[[a,b,c],[d,e,f]]}],
                     pick: sha|null}}}}
route-A/, route-B/, control/   albedo.png normal.png roughness.png <name>.mhmat
renders/<column>-<framing>.png, contact-sheet.png
run-report.json      {caseId, actorId, run, stages:[{name, ok, seconds,
                     stderrTail}], files:{<relpath>: sha256}, refusedRegions}
```

`CallRecord`: `{callId, route, region|"portrait", request (body without
headers, references replaced by their sha256), status: "ok"|"partial"|
"refused"|"error", httpStatus, errorBody (verbatim), usage, images:
[sha256], revisedPrompts: (string|null)[], attempt}`. `revisedPrompts` holds
MiniMax's rewritten prompt per returned image (`data[].revised_prompt`, the
text the generator saw after prompt enhancement), `null` where the response
omits it; run2 and run4 records keep no response body, so whether
OpenRouter passes it through is settled by Round 3's first call. Status mapping: HTTP 200 with `len(data) == n` is
`ok`, fewer is `partial`; HTTP 400/403/422 whose body names moderation or
policy, or MiniMax code 1026/1027, is `refused`; any other non-2xx is
`error`. 429 and 502 get one retry after 5 s as `attempt: 2`.

Replay (`--replay run<N>`) writes to `run<N>/replay/` and compares each
rebuilt file's sha256 with `run-report.json` `files`; any mismatch fails
the replay with the path.

The tracked `packages/openclinxr/stations/minimax-skin/src/run-report.json`
is a copy of the latest graded run's report.

Script argv (all paths absolute; every script writes one JSON line to
stdout):

*   `base_body.py -- --phenotype <json> --out <run>/base` (Blender)
*   `regions.py --run <run>` (reads `plan.json` for `sex`, `toneLab`,
    `skinsDir`)
*   `generate.py --run <run> --route D --step turnaround|edits`,
    `--pick-turnaround <sha>` (route D; refuses a plan whose `turnaroundWear`
    is not `underwear`)
*   `generate.py --run <run> --route A|B` (route B makes its own portrait
    call first; reads `phenotype`, `sex`, `n`, `resolution`, `maxUsd` from
    `plan.json` and sums recorded `usage.cost` before every call, sending
    none once the sum reaches `maxUsd`)
*   `gates.py --run <run> --columns | --route A|B`
*   `composite.py --run <run> --route A|B|control`
*   `write_mhmat.py --dir <dir> --name <name> --license <text>`
*   `render_skin.py -- --phenotype <json> --out <dir> --skin <label>=<dir> [--skin ...] [--samples 128] [--res 1600] [--sss-label <label>] [--turnaround [--wear underwear]]` (Blender)

Prompt text is built by `prompts.py` at call time and stored in each call
record; `plan.json` does not carry it.

Pricing has one owner: `pricing.json` beside `descriptors.json`
(`usdPerOutputToken`, `usdPerInputToken`, `tokensPerReference1024`,
`tokensPerReference2048`, `tokensPerPortraitReference`, `measured`), read by
`plan.ts` and `openrouter_images.py`. After each call the guard logs recorded
`usage.cost` against the estimate.

Phenotype fields: `age`, `skin_tone`, `gender_presentation` are required
(refuse when absent). `flush`, `age_wrinkle` default to 0 in prompts;
macros follow `phenotype_macros.py` defaults.

Tests live in the package (`src/*.test.ts`, importing from `./plan.js` and `./run-case.js`; there is no `src/index.ts`)
and in `tools/openclinxr/asset-pipeline/skin/minimax-h3/tests/`. A
`-evidence` sidecar is created only if `pnpm architecture` rejects
in-package tests.

### Routes in code

Routes A and B run on the same actor, regions and `n`; `gates.json` holds one
table per route and the contact sheet shows routes and control side by side.
Route B is kept for replay of run2 and is not run in Round 3.

### Route D (closed)

Analogy route: 0 of 12 passed (run4); the unclothed variant was refused (run5)
and removed. Code stays for replay of run4. Design and results:
round-evidence doc, "Route D".

### Round 3 (operator choice 2026-11-20: "One more H3 round")

Run 2026-11-20 (run6, $1.41); result in the round-evidence doc, "Round 3 result".
Evidence: round-evidence doc, "Round 3 evidence". Every detail source runs
side by side; each unit takes the G2b-passing result with the best grade
(below), ties to the source with fewer model calls.

Changes from route A:

1.  References at 1024 px on the long side (5000 prompt tokens each,
    measured in run4), no turnaround references.
2.  Face crop rotated 90 degrees clockwise before sending (head up, as the
    model returned in 2 of 4 round-1 face candidates unasked); candidates
    rotated back before gates.
3.  Guide dropped in the crop-only arms; E3 keeps it.
4.  Material line: "flat unlit albedo colour map as read by a 3D renderer:
    no lighting, no shading, no depth, no 3D relief"; "photographic" removed.
5.  E2 sends a defaced crop: eyelid and lip zones (dilated 24 texels)
    refilled by `cv2.inpaint` (Telea, radius 8 texels). Brows and nostrils
    remain.
6.  Composite, face picks: candidate detail is not applied inside the dilated
    eyelid and lip zones (feathered 6 texels), using face-replay's keep-out
    weights (`face_replay_compose.py`), imported.
7.  `gates.register` records the identity warp when ECC fails its bound
    (today it records the failed matrix; run3's pick `a4751c17` was
    composited through singular values 1.58 and 0.40). run3 is recomposed
    as run3b.
8.  Leak adds the n.z proxy (step 5); the leak bound is recomputed.
9.  Every request sends `provider: {data_collection: "deny"}`.

Arms (actor Tara, run6 = run3 base, regions, control and bounds copied):

| arm | source | unit(s) | n | refs |
|---|---|---|---|---|
| E0 | H3 crop edit | face, not rotated | 8 | crop |
| E1 | H3 crop edit | face, rotated | 8 | crop |
| E2 | H3 crop edit | face, rotated, defaced | 8 | crop |
| E3 | H3 crop edit | face, rotated | 8 | crop, guide |
| E4 | H3 crop edit | `forearm_hand_L-1` | 4 | crop |
| E5 | H3 crop edit | `forearm_hand_L-0` | 4 | crop |
| E6a | H3 whole-atlas edit (route C), 2K | all five units | 4 | atlas at 2048, genital region grey |
| S | H3 text-to-image swatches | cheek, forearm, dorsal hand | 4 each | none |
| Alt 8 | synthesis from S swatches | all five units | - | $0 |
| Alt 4 | MPFB LAYERED bake | all five units | - | $0 |

The round is a screen: it asks whether any source yields a G2b pick. With
n=4..8 and no seed it cannot rank arms or isolate rotation, guide or
defacing; differences between arms are reported, not concluded. E6a asks
whether H3 keeps the island layout across a whole atlas; a 4K follow-up
(E6b, n=2, est $0.62) runs only if it does. The genital mask's source in
hm08 is UNKNOWN until checked; the greyed atlas is graded before sending.

Gates (bounds from in-tree columns):

*   Registration, leak, invention: bounds copied from run3 (leak recomputed
    for change 8). Applied where separated: face all three; forearm and
    hand leak and invention.
*   Detail gain, a floor against an unedited return:
    `std(band(L_cand)) / std(band(L_base))` over the free zone,
    `band = gauss(1 texel) - gauss(4 texels)`; pass `gain > max(roundTrip,
    altCC0)` per unit (face 0.999, hand 1.51, forearm 0.959). It passed all
    52 round-1 and run4 H3 candidates (2.5..8.0), so it does not measure
    value. Reported beside it: the base crop plus Gaussian noise matched to
    each candidate's band std.
*   Grade rubric, at native crop resolution, written before any image is
    opened. Reject for (a) a feature outside its zone (eye, lip, nostril,
    ear, nail, guide stroke); (b) visible shading (one side darker, 3D
    relief); (c) layout drift visible against the base at 50 % opacity;
    (d) detail that reads as noise or print grain. Pass: none of (a)-(d)
    and detail the control lacks at the same zoom. Each reject records its
    letter.
*   Reported per arm: whether the material and exclusion clauses survive in
    `revisedPrompts`. Arms that lost them count toward the stop rule.

Pre-spend checks ($0): Q4 answered; the unedited crop fails detail gain on
all three units; a defaced crop composited with change 6 leaves the base
byte-identical inside the zones; replay of run3 still passes; ECC failure
rate on run2's 40 unit candidates with the aspect clamp removed, on the
4..64 band, and on the round-trip base; Alternative 8 synthesis with
`a4751c17` as a stand-in swatch onto `forearm_hand_L-1` and the face;
Alternative 4 LAYERED bake to 4096² on Tara through step 6. Each reports
gates, gain and grade.

Cost (completion 4096 tokens per 1K image, 16384 per 2K image, at $3.80/M;
prompt 5000 tokens per 1024-px reference, 8000 per 2048-px, at $1.83/M):

| item | output images | USD |
|---|---|---|
| E0, E1, E2 (1 ref) | 24 | 0.59 |
| E3 (2 refs) | 8 | 0.27 |
| E4, E5 (1 ref) | 8 | 0.20 |
| E6a (2K, 1 ref at 2048) | 4 | 0.31 |
| S (no refs) | 12 | 0.19 |
| total | 56 | 1.56 |

`--max-usd 2.40`. The spend guard prices every reference at 8000 tokens
(worst case $1.82), so it does not block a planned call.

Stop rule:

*   No face G2b pick among E0..E3 (32 candidates): H3 UV-crop face edits
    stop.
*   No G2b pick among E4, E5 (8 candidates): H3 UV-crop edits stop for
    every unit.
*   At least 2 G2b picks in one arm: that arm's settings become route A's
    defaults. One G2b pick in the round: it is kept for its unit, and the
    next round repeats that arm at n=8 before any default changes.

Moderation: references are adult skin crops, the adult atlas with the
genital region grey, or none (swatches). A refused call is recorded and not
reworded (CUJ 3).

## Alternatives Considered

### Alternative 1: H3 generates albedo, normal and roughness (pasted spec)

*   **Pros**: one provider for all maps.
*   **Cons**: three independent generations disagree on pore position; nothing
    keeps normal vectors unit length or consistent with the albedo.
*   **Reason for Rejection**: no registration between maps.

### Alternative 2: Whole-atlas edit (Route C)

*   **Pros**: one call per actor.
*   **Cons**: the Imagine record shows whole-atlas edits leak lighting and
    invent scalp features; a 4096² atlas is 16.78 MP, which is the 4K tier's
    square output itself, so there is no detail gain over the source.
*   **Status**: tested in Round 3 as E6a (2K layout test, genital region grey,
    operator 2026-11-20); a 4K follow-up only if layout holds. The
    resolution con stands.

### Alternative 3: Keep Grok Imagine

*   **Pros**: prompts and lock code exist.
*   **Cons**: one reference at about 768 px, one image per call.
*   **Reason for Rejection**: those limits produced failures 2 and 3.

### Alternative 4: Procedural MPFB LAYERED skin only

*   **Pros**: no provider, no cost, no moderation exposure.
*   **Cons**: procedural bump and colour variation live as shader nodes and
    need a bake to reach the GLB; unknown whether they meet G2b.
*   **Reason not chosen as sole source**: no evidence it meets G2b. Run in
    Round 3: yes, $0 bake check. The CC0 MAKESKIN base is the control
    column.

### Alternative 5: Register as a `ProductionStationId` now

*   **Pros**: admin cards and `stationRunners` reach it by id.
*   **Cons**: three shared files and their tests change for a station no
    consumer reads yet.
*   **Reason for Rejection**: deferred to the embed slice (Non-Goals).

### Alternative 6: Render-space edit and back-projection

*   **Pros**: the published mainline (TEXTure, SyncMVD): the model edits
    rendered views of the body, where its prior holds, and the result is
    projected back to UV.
*   **Cons**: rendered views carry lighting, and published methods needed a
    trained delighting model (Paint3D) or a renderer in the loop (FlashTex);
    multi-view seams; a projection step on hm08 to build.
*   **Reason not chosen**: the projection step on hm08 and a delighting
    answer must be built before any measurement. Run in Round 3: no.

### Alternative 7: Delighting post-step (RGB-X, Marigold-IID)

*   **Pros**: removes baked shading after generation.
*   **Cons**: trained on indoor scenes, skin unmeasured, Marigold-IID weights
    under RAIL++-M; does not remove invented features.
*   **Reason for Rejection**: does not address the failure that rejects most
    candidates (invention).

### Alternative 8: Swatch route

*   **Pros**: H3 makes anatomy-free close-up skin swatches (cheek, forearm,
    dorsal hand) from the phenotype, flat light, no features in frame, which
    its prior supports. The station places the detail: exemplar-guided
    synthesis of the atlas detail band from the swatch, conditioned on the
    base's blurred band (Image Analogies scheme, as in the USC microgeometry
    work). Layout and feature invention leave the model's job by
    construction; registration stops being a model-output property.
*   **Cons**: a synthesis component to own (determinism under replay, runtime
    on a 4096² atlas); seams and repetition at island edges; region anatomy
    (dorsal veins, knuckle creases, nasolabial line) lost unless synthesis is
    zone-guided; swatches can still carry lighting, so the leak gate moves to
    the swatch.
*   **Reason not chosen as sole source**: the synthesis is unbuilt. Run in
    Round 3: yes, $0 synthesis check plus swatch arm S.

### Alternative 9: Another hosted model with masked edits and a seed

*   **Pros**: a mask confines edits to the island; a seed makes calls
    repeatable.
*   **Cons**: a new provider approval and licence read; a mask fixes where
    pixels change, not the missing UV prior.
*   **Reason not chosen**: operator direction 2026-11-19 names H3; not
    evaluated.

## Risks & Mitigations

| risk | failure mode | mitigation | where measured |
|---|---|---|---|
| refusal or empty result | region keeps CC0; G2b fails for that unit | recorded per call; report lists refused regions | `calls/*.json`, run report |
| lighting in detail band | shadows in albedo | leak gate on 12..64 band; composite drops it | `gates.json` |
| invented features | marks in wrong place | invention gate, guide outlines | `gates.json`, grade |
| provider change | model id withdrawn or repriced | model id and `usage.cost` recorded per call; cost cap | call records |
| output licence | outputs cannot ship | Q4 answered before Round 3 spend; no shipped bytes in this design | Q4 |
| toolchain mismatch | 5.3/2.0.18 UV differs from shipped 5.2/2.0.15 | P2 compares basemesh UV arrays across both installs | `uv-parity.json` |
| secrets | key in logs or child env | key read from env only; records strip headers; key removed from non-generate child envs | `test_client_never_records_key.py` |
| cost overrun | spend | plan estimate (below) refused above `maxUsd`; `generate.py` sums recorded `usage.cost` and stops sending at the cap | plan output, call records |

## Non-Functional Requirements

*   Round-1 estimate, both routes, 5 units, n=4 at 1K, a 1024² square per
    output (4096 tokens): output 42 images x 4096 x $3.80/M = $0.65; input,
    per output image, 16000 tokens (A) or 18500 (B) x 40 images x $1.83/M =
    $1.26; total $1.92. Round 1 measured $1.85 over 11 calls. At 2K the
    output term is 4x and round 1 would exceed the $3 cap.
*   Blender path `OPENCLINXR_BLENDER_53` (default
    `/Applications/Blender-5.3.app/Contents/MacOS/Blender`), separate from
    `OPENCLINXR_BLENDER` so the shipped 5.2 toolchain is untouched.
*   Store root `MINIMAX_SKIN_STORE` (absolute), default
    `<repo>/.openclinxr-local/minimax-skin-store` (gitignored); the shared
    `/Volumes/files/openclinxr-assets/store` is not created by this station
    (tests that skip on its absence would start running).

## Additional Resources

*   OpenRouter model page and API: https://openrouter.ai/minimax/minimax-h3-image (accessed 2026-11-19)
*   MiniMax-H3-Image README: https://github.com/MiniMax-AI/MiniMax-H3-Image
*   MiniMax native API (edits, error codes 1026/1027): https://platform.minimax.io/docs/api-reference/image-generation-h3-edits
*   MPFB mhmat format: https://github.com/makehumancommunity/mpfb2/blob/master/docs/fileformats/mhmat.md
*   MPFB skin script: https://github.com/makehumancommunity/mpfb2/blob/master/script_samples/05_setting_skin.py

## Detailed Implementation Plan

### Phases

*   **P1 (offline, no key).** Package skeleton, plan, run-case, tests (the
    Python client, prompts and fixture transport landed with P2). Verify:
    `pnpm --filter @openclinxr/station-minimax-skin build && pnpm --filter @openclinxr/station-minimax-skin typecheck && pnpm --filter @openclinxr/station-minimax-skin test`
    and the Python suite below.
*   **P2 (offline, Blender).** `base_body.py`, `regions.py`, gates with known-good
    and known-bad columns, composite, mhmat, renders on the CC0 base alone (the
    control column), UV parity check. Verify:
    `MISE_EXEC_AUTO_INSTALL=false mise exec -- python3 -m unittest discover -s tools/openclinxr/asset-pipeline/skin/minimax-h3/tests -t tools/openclinxr/asset-pipeline/skin/minimax-h3/tests`
    plus one `run-case.ts --control-only` run graded at native resolution.
*   **P3 (live, key).** Route A and B round 1 on `parent_tara_johnson_v1`;
    Q1, Q2 recorded; orchestrator grade.
    Results: round-evidence doc, "Round 1".
*   **P4 (live, conditional on a Round 3 G2b pick).** Second actor `patient_robert_hayes_v1`
    (`ed_chest_pain_priority_v1`); G2a and G2b measured; refinement rounds.

### Target Files

#### `packages/openclinxr/stations/minimax-skin/` (Create)

*   `package.json`: name `@openclinxr/station-minimax-skin`, no `exports`
    (the package publishes nothing; `public-api.json` is `{"entrypoints": {}}`):
    an exported `.` with no consumer raised the unconsumed-names ceiling in
    `consumer-contracts-match-imports.test.ts`. The new root moves the surface
    meter's root count 91 -> 92. Scripts and devDependencies as
    `stations/face-realism/package.json`; dependency
    `@openclinxr/factory-station-core` (`repoRoot`) and
    `@openclinxr/service-local-compute` (Blender launches).
*   `tsconfig.json`, `tsconfig.vitest.json`, `vitest.config.ts`, `turbo.json`:
    copied shape from face-realism. `arch-index.json`, `consumes.json`,
    `public-api.json` are generated by `pnpm arch:index` and
    `pnpm arch:consumer-contracts`, not written by hand.
*   `src/plan.ts`: `planMinimaxSkin(input: {caseId: string; actorId: string;
    route: "A" | "B" | "D" | "both"; maxUsd?: number; units?: string[];
    turnaroundWear?: "underwear"}): {status: "plan"; plan:
    MinimaxSkinPlan} | {status: "issues"; issues: string[]}`.
*   `src/run-case.ts`: CLI; resolves store root; allocates `run<N>` (never
    overwrites a non-empty dir); runs stages in order `base_body`, `regions`,
    [`portrait`], `generate`, `gates`, `composite`, `mhmat`, `render`, each a
    subprocess with a 30 min timeout; `--control-only` runs `base_body`,
    `regions`, `composite` (control), `mhmat`, `render`; a failed stage stops
    the run and writes `run-report.json` with the failing stage and stderr
    tail.
*   No `src/index.ts`; tests import `./plan.js`.
*   `run-case.ts` also takes `--run <dir> --from <stage>` to continue a run
    from a named stage without re-spending earlier calls, and a
    `contact_sheet` stage (`contact_sheet.py`).
*   `run-case.ts <caseId> <actorId> --replay <runDir>` (CUJ 2): links
    `plan.json`, `base`, `regions`, `gates.json`, `candidates` into
    `<runDir>/replay/`, runs `composite.py` for every column that has an
    `.mhmat` in `run-report.json`, with `MINIMAX_SKIN_REPLAY=1` and no key in
    any child, and writes `replay/replay-report.json` (`compared`,
    `mismatches`, call-record counts before and after). Measured results: round-evidence doc, "Replay".
    `replay-rebuilds-only-recorded-columns.test.ts` covers the column and
    flag rules.
*   `src/*.test.ts`: `the-plan-refuses-a-minor.test.ts` (`patient_maya_johnson_v1`, age 8 →
    issues), `the-plan-refuses-an-unknown-tone.test.ts`,
    `the-cost-cap-refuses.test.ts`, `route-d-plans-the-analogy-round.test.ts`
    (includes `--wear none` refused),
    `replay-rebuilds-only-recorded-columns.test.ts`.

#### `tools/openclinxr/asset-pipeline/skin/minimax-h3/` (Create)

Layer folders; run a module as `python3 -m <layer>.<module>` from
`minimax-h3/` (run-case.ts sets PYTHONPATH to the station root). Blender
scripts run through `python3 lib/blender_run.py`. `tests/test_architecture.py`
enforces the folder rules A1-A7 (A6 layer direction, A7 no top-level modules).
`ruff.toml` holds the station lint rules (ruff 0.17.6, pinned in `mise.toml`); the
station package's turbo `lint` task runs it with the station `.py` files as inputs.
`pyproject.toml` (PEP 621) declares Python >= 3.13 and the third-party dependencies
(numpy, Pillow, opencv-python-headless, scipy, scikit-image) with lower bounds from the
mise Python; `deptry .` checks declared against imported.

*   `lib/`: `skinlib.py` (shared helpers), `paths.py` (station and repo root by
    search), `blender_run.py`.
*   `provider/`: `openrouter_images.py` (`generate(request: dict, transport) -> CallRecord`;
    transport is `urllib` live or a fixture replayer; `MINIMAX_SKIN_REPLAY=1`
    makes the live transport raise), `prompts.py` (phenotype -> prompt text),
    `generate.py`, `render_edit.py`.
*   `pipeline/`: `regions.py`, `gates.py`, `composite.py`, `write_mhmat.py`,
    `contact_sheet.py`, `target_fit.py`, `micro_height.py`, `vermilion_prior.py`,
    `uv_parity.py`.
*   `uv_parity.py --a <mpfb-ext> --b <mpfb-ext> --out <json>`: parses both
    installs' `data/3dobjs/base.obj` `vt` arrays and face UV loops. Written
    to `<store>/uv-parity.json` 2026-11-20: Blender 5.2 / MPFB 2.0.15 and 5.3
    / 2.0.18 equal element for element (21334 UVs, 18486 face loops, max
    delta 0.0, file sha256 8e761e66... equal).
*   `ops/`: the 16 texture ops (`canthus`, `crease_clean`, `eyelid_clean`,
    `face_sheen`, `full_skin_maps`, `hand_project`, `highlight_clean`,
    `island_lowpass`, `lip_detail`, `mirror_lr`, `normal_base`, `normal_delta`,
    `normal_lowband`, `pore_map`, `seam_fade`, `side_lowband`, `tzone`).
*   `blender/` (Blender only): `render_skin.py` (entry) over `assets.py`,
    `scene.py`, `cameras.py`, `body.py`, `shaders.py`, `eyes.py`, `fur.py`,
    `wardrobe.py`; `base_body.py`; `vitruvian_xfer.py` (run by hand).
*   `optimise/`: `evolve.py`, `recipe.py`, `redit_chain.py`, `replay.py`.
*   `data/`: `base-skins.json`, `descriptors.json`, `replays.json`,
    `vermilion-prior.{json,png}`.
*   `tests/test_client_never_records_key.py`,
    `tests/test_refusal_keeps_cc0_region.py`, `tests/test_gates_columns.py`
    (known-good passes, each known-bad fails its own gate),
    `tests/test_replay_zero_calls.py`, `tests/test_mhmat_literal.py`,
    `tests/test_uv_parity.py`, `tests/test_architecture.py`.

#### Repo registration (Modify)

*   `pnpm-lock.yaml` (new workspace package).
*   `tools/agent-factory/build-doc-authority-registry.ts`: this design as a
    current reference; the review, rounds and evidence docs classify as
    `evidence` by name. `docs/openclinxr/doc-authority-registry-2026-05-27.{md,json}`
    regenerated with `pnpm docs:authority`.

### Verification Plan

*   Build/typecheck/test per P1; unittest suite per P2 (mise Python).
*   `pnpm architecture`, `pnpm docs:drift-check`.
*   E2E P3/P4: CUJ 1 for both actors; contact sheet graded at native resolution.

--------------------------------------------------------------------------------

*Drafted with EGM*
