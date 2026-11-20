# EGM round 2, Stage 6: Comprehension Test

Target: `docs/designs/minimax-h3-skin-station.md` (FeatureRange 1..772, DetailedRange 773..894). Reviewer: egm-comprehension, document only, no context files, no standard. Complete result below as returned.

## What this proposes

The design adds a standalone build-time ("authoring-time") tool, `minimax_skin`. It is a TypeScript CLI that drives Python and Blender scripts. For one adult character in a case, it writes a MakeHuman skin on the hm08 UV layout: a `.mhmat` file plus 4096² albedo, normal and roughness maps. A CC0 MakeHuman skin supplies the base. The tool picks it by sex and colour distance, then shifts it in Lab colour to the character's skin-tone token. MiniMax H3 Image, called through OpenRouter, edits five crop units (face, plus hand and forearm on each side) and returns four candidates per unit. Three gates check only the fine detail band: registration, lighting leak and invented features. Each gate's bound is set halfway between a known-good column (a second CC0 skin) and a synthetic known-bad column. The tool composites the passing pick's fine detail over the tone-shifted base, derives normal and roughness maps, and renders route A, route B and the CC0 control for an orchestrator to grade. Replay rebuilds every output byte for byte with no network calls. The document also records results: round 1 (A/B) kept only one forearm candidate per route, route D (a texture-to-render analogy) passed nothing, and round 3 (six crop-edit variants) is proposed but not yet run.

## How the existing system works, per this document

Case fixtures carry a phenotype for each actor (age, `skin_tone` token, `gender_presentation`). A shared macro translator turns that phenotype into MPFB body macros. Shipped assets are built with Blender 5.2 and MPFB 2.0.15, and the document reports that their hm08 UVs are identical to the 5.3 / 2.0.18 install this tool uses. An earlier Grok Imagine attempt produced one per-case skin and three shared families. It baked lighting into the textures, invented features, drifted off the UV layout, and was never linked to any case. Factory stations normally register as a `ProductionStationId` (catalog schema, runner and reachability test). A later "embed slice" will register this station, write `skin_asset_id` into fixtures and embed skins into shipped GLBs. Repository guards limit direct compute launches and cloud or paid dependencies.

## Findings

No Blocker: every section could be paraphrased.

| id | severity | scope | finding |
|---|---|---|---|
| S6-1 | Major | Overview lines 20-21, 25 | D9, D12 and GUARD_BLUEPRINT (and its "cloud/paid exception") are undefined and unlinked; the claims "the runtime never calls a model" and "a paid dependency is allowed" rest on them. |
| S6-2 | Major | lines 23, 70, 112, 311, 462, 500, 787 | "operator", "author" and "orchestrator" are undefined. The orchestrator gates publication (G5) and spend (D1 before D2); a reader cannot tell who it is or where a grade is recorded. |
| S6-3 | Major | lines 108, 112, 379, 452, 687 | "cagematch" is undefined. The current default route after round 1, route D and round 3 is never stated; "becomes route A's defaults" has no stated current defaults. |
| S6-4 | Major | lines 4-7 vs 341 | Header says v4 aligned with P2; step 6 calls v4's normal method replaced; the body runs past P2 (P3, route D, round 3). Current design and history are not separated. |
| S6-5 | Major | lines 122, 452-458 vs 532-537, 830-832 | CLI contract and `planMinimaxSkin` signature offer `A|B|both`; route D flags and plan fields (`--route D`, `--units`, `--wear`, `--until`, `units`, `turnaroundWear`) are stated implemented but absent from Script argv (431-436), Records and Target Files. |
| S6-6 | Major | line 447 vs 840 | Tests import from `./index.js` vs "no `src/index.ts`, tests import `./plan.js`". Contradiction. |
| S6-7 | Major | structure: 788-810 vs 469, 555, 579-601 | Round-1 results and the run2/run3 distinction are first explained in DetailedRange (P3), but FeatureRange (route D, round 3) depends on them. No map from run id to round. |
| S6-8 | Nit | lines 92, 199 | "materializer" undefined. |
| S6-9 | Nit | Overview | Case, case actor, case fixture, phenotype and the clinical-simulation purpose are not introduced; "case token" vs "tone token". |
| S6-10 | Nit | G2 55-59 vs P4 811, 856 | Which E2E actor carries which tone token is not stated; "Tara", "Maya" never mapped to ids; Maya's id never given. |
| S6-11 | Nit | lines 31, 84-86, 204, 289, 466 | Undefined names: embed slice, skin families, the reference set / `unassessed`, faces-core island, "C2", CC0 packs `skins01`/`shirts01`/`pants01` (no source), MAKESKIN / ENHANCED_SSS / LAYERED. |
| S6-12 | Nit | lines 184, 820-822 | Ratchet metrics (`DIRECT_COMPUTE_LAUNCH_CEILING` 136, unconsumed-names ceiling, surface-meter root count) implied but not explained. |
| S6-13 | Nit | lines 243-249 | `texelsPerOutputPx` direction unclear (face 0.637 described as "about one"; forearm "4x upsampled" needs inverting 0.257). |
| S6-14 | Nit | lines 100-101 | Q2 "Other aspects are recorded from round 1": where and what not stated. |
| S6-15 | Nit | lines 4, 577, 894 | "EGM" not expanded. |

Reviewer summary: the main comprehension risk is mixing station design, round-1 history and a forward proposal without marking which is current (S6-3, S6-4, S6-5, S6-7). Four undefined decision or role references carry key safety and approval claims (S6-1, S6-2).

Overlap with Stage 5: S6-4 and S6-7 restate S5-4 (lab-notebook altitude, version label). S6-5 touches S5-5 (Route D surface).
