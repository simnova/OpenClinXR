# Review resolutions: minimax-h3-skin-station.md

Round 1 (2026-11-19) ran four Goldfish reviewers against v1: design critic (DC),
structural (ST) on lines 1-250; implementation readiness (IR) and codebase
details (CD) on lines 251-end. v2 applied DC, ST and IR; v3 applied CD and the
IR interface items. Round 2 runs `/egm:egm-review` on v3.

`fixed` = the current design text resolves it. `declined` = kept as is, with
the reason.

## Design critic (DC)

| id | finding | resolution |
|---|---|---|
| DC1 | `derive.py` has no forehead, chest, forearm or hand masks; GLB not exported | fixed: regions from MPFB default-rig bone weights on the 5.3 body (step 3); `derive.py` not used |
| DC2 | leak gate scores a band the composite discards; 5.2 Blender | fixed: leak measured on the 12..64 band of the candidate against a rasterised shading proxy (step 5); `leak_check.py` not used |
| DC3 | tone ranking selects on a property the composite discards | fixed: tone set by the low-band shift alone; pick by gate values |
| DC4 | G2 byte-difference is vacuous | fixed: G2 is a Lab distance bar against the token distance, with a replay control |
| DC5 | no write-back of `skin_asset_id` / `reference_portrait` | fixed: assigned to the embed slice (Non-Goals); run report carries the ids |
| DC6 | Route C not in Alternatives; 16 MP arithmetic | fixed: Alternative 2 with the 4K-square arithmetic |
| DC7 | child actors unaddressed | fixed: `age < 18` refuses (Non-Goals, step 1, test) |
| DC8 | paid dependency without cited approval | fixed: Overview cites operator direction, authoring-time only; licence is Q4 |
| DC9 | replay determinism asserted, not designed | fixed: G4 skips gates, stores picks and warps, pins encoders |
| DC10 | evidence path elided | fixed: [imagine-attempt-evidence.md](./imagine-attempt-evidence.md) |
| DC11 | MAKESKIN vs ENHANCED_SSS | fixed: MAKESKIN for G1 and columns; one ENHANCED_SSS render of the winner |
| DC12 | thresholds asserted | fixed: known-good/known-bad columns, bound at the midpoint (step 5) |
| DC13 | refusal codes and pricing unsourced; partial refusal undefined | fixed: Additional Resources with access date; status mapping in Records |
| DC14 | cost estimate omits route B and 4K worst case | fixed: NFR estimate covers both routes; plan uses 4K worst case |
| DC15 | tone vocabulary and gender mapping | fixed: step 1 |
| DC16 | 5.3/2.0.18 UV vs shipped 5.2/2.0.15 | fixed: `uv-parity.json` in P2 |
| DC17 | texel density per region | fixed: recorded per region (step 3, `regions.json`) |

## Structural (ST)

| id | finding | resolution |
|---|---|---|
| ST1 | Risks & Mitigations missing | fixed: table added |
| ST2 | Route and Alternative letters collide | fixed: routes A/B, alternatives numbered |
| ST3 | Route C rationale garbled | fixed: Alternative 2 |
| ST4 | rejection attributed to author | fixed: technical reason given |
| ST5 | alternatives formats differ | fixed: Pros/Cons/Reason for each |
| ST6 | case id `pediatric_asthma_parent_anxiety_v1` wrong | fixed: `peds_asthma_parent_anxiety_v1` |
| ST7 | evidence path | fixed: see DC10 |
| ST8 | gate count inconsistent | fixed: three gates, one name each |
| ST9 | Additional Resources heading level | fixed: H2 |
| ST10 | horizontal rules | fixed: header and footer only |
| ST11 | resources unlinked | fixed: URLs with access date |
| ST12 | decided question under Open Questions | fixed: "Decided" line under the list |
| ST13 | render count differs | fixed: CUJ 1 lists 5 framings x 3 columns |
| ST14 | diagram omits portrait | fixed: portrait node added |
| ST15 | `OPENCLINXR_BLENDER_53` unexplained | fixed: NFR states the 5.2 toolchain stays on `OPENCLINXR_BLENDER` |

## Implementation readiness (IR)

| id | finding | resolution |
|---|---|---|
| IR1 | child crops and unclothed renders | fixed: see DC7; renders frame head-and-shoulders and forearms with a top |
| IR2 | missing masks, proxies, guide colours | fixed: step 3 (bone weights, guide RGB) |
| IR3 | no interfaces | fixed: Records and interfaces section (run tree, CallRecord, gates.json, run-report.json, argv) |
| IR4 | files omitted | fixed: Target Files and Repo registration |
| IR5 | gate numbers and ECC parameters | fixed: step 5 |
| IR6 | tone anchor source | fixed: `reference_constants.json` tokens to Lab; see CD-M5 |
| IR7 | case id; phenotype import | fixed: see ST6, CD-M4 |
| IR8 | no phases | fixed: P1-P4 with commands |
| IR9 | route flag, portrait prompt, record, layout | fixed: `--route`, step 4, `portrait/` |
| IR10 | request body, cost function, backoff | fixed: step 4, NFR, 5 s once |
| IR11 | render rig undefined | fixed: step 8 parameters |
| IR12 | `.mhmat` literal | fixed: step 7 |
| IR13 | tests titles only; pytest | fixed: unittest `tests/test_*.py` via mise; see CD-M13 |
| IR14 | store root, stage order, timeouts, Blender invocation | fixed: NFR store root, `run-case.ts` entry, Station shape |
| IR15 | pnpm build typecheck | fixed: `&&` chain |
| IR16 | prompt owner | fixed: `prompts.py` owns, plan reads back |
| IR17 | base-skins measurement | fixed: step 2 |
| IR18 | encoder pins | fixed: step 6 |

## Codebase details (CD)

| id | finding | resolution |
|---|---|---|
| CD-B1 | case id | fixed: see ST6 |
| CD-B2 | `derive.py` masks | fixed: see DC1 |
| CD-M1 | contract files are generated | fixed: `pnpm arch:index` and `pnpm arch:consumer-contracts`; `src/index.ts` listed; no `./runner` subpath (no ProductionStationId) |
| CD-M2 | station registration undecided | fixed: standalone CLI package; registration in the embed slice (Station shape, Alternative 5) |
| CD-M3 | doc registry and lockfile | fixed: Repo registration; design added to `currentReferences` in `build-doc-authority-registry.ts` |
| CD-M4 | phenotype import path; missing fields | fixed: read `generated/actor-phenotype.v1.json` by path; required fields refuse when absent |
| CD-M5 | tone anchors exist for 3 tokens only | declined in part: the design uses `reference_constants.json` `tone_tokens` (all 6, the materializer's own tint table) converted to Lab. `tone-report.json` anchors were measured from lit Imagine portraits, which the reference set marks `unassessed` |
| CD-M6 | leak gate duplicates `leak_check.py` | declined: `leak_check.py` measures faces-core only and launches Blender 5.2; the station's gate covers all four regions on the band that reaches the albedo (step 5) |
| CD-M7 | Blender versions mix | fixed: `derive.py` and `leak_check.py` are not called; every Blender launch uses `OPENCLINXR_BLENDER_53` and asserts 5.3.0 |
| CD-M8 | `derive.py` refuses most meshes | fixed: `derive.py` not used |
| CD-M9 | existing macro mapper | fixed: `phenotype_macros.py` (step 2) |
| CD-M10 | launch path, key in child env, store root, tracked report, replay output | fixed: Station shape (compute facade, key removal), NFR store root, Records (tracked report path, replay to `run<N>/replay/`) |
| CD-M11 | client types and status table | fixed: Records (`CallRecord`, status mapping) |
| CD-M12 | `reference_set.py` KINDS do not fit | fixed: station keeps `candidates/<sha>.json` |
| CD-M13 | pytest not installed; discovery | fixed: unittest via `MISE_EXEC_AUTO_INSTALL=false mise exec -- python3 -m unittest discover` |
| CD-M14 | test sources; in-package vs sidecar | fixed: known-good/bad built from the base crop (step 5); tests in package import `./index.js`, sidecar only if `pnpm architecture` rejects |
| CD-M15 | no phases | fixed: see IR8 |
| CD-N1 | build typecheck | fixed: see IR15 |
| CD-N2 | crown-step instrument not cited | fixed: step 5 states why Canny replaces it |
| CD-N3 | one `skin_type` | fixed: see DC11 |
| CD-N4 | rig has no Blender definition | fixed: step 8 parameters are the rig |
| CD-N5 | skins01 not staged | fixed: staged at `.openclinxr-local/provider-cache/skins/sources/makehuman-skins01/extracted` (26 skins) |
| CD-N6 | run dir keyed by actor only | fixed: `<caseId>/<actorId>/run<N>` |
| CD-N7 | Create/Modify marks | fixed |
