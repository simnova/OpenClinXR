# EGM round 2, Stage 5: Initial Zoom Out

Target: `docs/designs/minimax-h3-skin-station.md` (lines 1..894, full file).
Reviewers: egm-zoom-out (verdict: does not pass, fails Section 1 root-problem focus and Section 3 altitude), egm-inventive-catalyst (context sufficiency passes; 3 Major, 2 Nit false compromises).
Goldfish context: `minimax-h3-skin-station.review.md`, `imagine-attempt-evidence.md`, `research/` (17 source files, saved 2026-11-20).

Elephant spot checks (orchestrator, against the tree):
- G2 (lines 55-59) measures face-region mean Lab distance; step 6 shifts every column's low band to the tone target; Alternative 4 (line 727) is rejected as "fails G2". The G2-by-construction claim holds as written.
- 37 of 40 run3 candidates hit the registration sanity cap of 64 (run3 `gates.json`). Confirmed.
- `face-replay/face_replay_compose.py` defines `lowband_ncc` (line 177), `robust_lowband` (232), `join_refresh` (595) and hard-zeroed keep-out interiors (667-672). Confirmed.

Deduplicated: ZO-1 and IC-1 are the same finding (G2 does not measure H3). ZO-2 and IC-2/IC-3 overlap on "Round 3 tunes prompts inside a framing the research says fails".

## Findings

| id | severity | source | finding | proposed resolution |
|---|---|---|---|---|
| S5-1 | Blocker | ZO-1, IC-1 | G2 passes for the tone-shifted CC0 control by construction (control face-mean distance = token distance 11.6 > bar 5.8). No goal measures what H3 adds; Alternative 4 was rejected on G2, which it would pass. | Split G2: G2a tone (deterministic low-band shift, asserted on the control), G2b detail (H3's job: detail gain vs control, alt-CC0 and procedural columns, plus grade). Re-judge Alternative 4 against G2b. Round 3 stop rule cites G2b. |
| S5-2 | Major | ZO-2, IC-2 | Every route asks a general photographic model to preserve an unwrapped UV layout. Research: no UV prior (uvmap-id), published methods generate in rendered views and back-project (TEXTure/SyncMVD), UV-trained models still move features (omgtex). Yield 2 of 52. Round 3 varies only rotation, guide, wording. | Add Alternatives with a verdict each: (a) render-space edit + back-projection, (b) delighting post-step, (c) IC-2 "swatch" route: H3 makes anatomy-free phenotype skin swatches, the station places detail by exemplar-guided synthesis (Image Analogies, usc-microgeometry); test (c) offline at $0 with an existing passing forearm pick as stand-in swatch before fixing the stop rule. State the stop rule at station level. Keep Round 3 changes 2 (rotate) and 6 (zone keep-out). |
| S5-3 | Major | IC-3 | Prompt enhancement is always on for edits; the model sees the rewrite, returned in `data[].revised_prompt`, which `CallRecord` does not store. A failed wording arm cannot distinguish "ignored" from "rewritten away". | Record `revised_prompt` per image; report per arm whether material/exclusion clauses survive; stop rule conditional on survival. Verify OpenRouter passes the field. |
| S5-4 | Major | ZO-3 | Design reads as a lab notebook: run logs, debugging history, cost tables, sha prefixes, per-run std figures. Version label inconsistent (header v4 vs body Round 3). | Move Route D results, P3 round outcomes and the Round 3 proposal into a rounds/evidence doc; keep only the decisions they forced. Settle the version label. |
| S5-5 | Major | ZO-4 | Route D contradicts Non-Goals (lines 75-82: torso/legs never sent, no unclothed full-body renders): run4 sent underwear turnarounds, run5 attempted unclothed. Route D code (`--turnaround --wear underwear|none`, `--route D`, `turnaroundWear`) stays as live surface after scoring 0 of 12. | Retire Route D code (at least `--wear none`), or amend Non-Goals with the recorded operator decision. Not both. Hold in force (minimax-skin-station session, 2026-11-20): no H3 call with `wear="none"`, and the `PURPOSE` prompt line, until the operator rules. |
| S5-6 | Major | ZO-5 | H3 output licence (Q4) is UNKNOWN and marked as blocking only the embed slice, which is the station's only consumer. Model is under a custom community licence; output terms unread. | Read the licence before Round 3 spend. |
| S5-7 | Major | ZO-6 | Gate machinery outruns evidence: registration separates on 1 of 5 units, every passer is hand-graded anyway, Round 3 adds a fourth gate. | Consider one degradation-consistency check (low-pass candidate, compare to base; hallucination-score) or reuse `lowband_ncc`; drop gates that do not separate on a unit. |
| S5-8 | Major | ZO-7 | `face_replay_compose.py` already does low/high band split from a tone-transferred base and hard-zeroed lip/eye keep-outs; Round 3 change 6 reinvents the keep-out; `skinlib.py`/`composite.py` reimplement band split. | Extract shared band-split/keep-out logic, or state why face-replay's version does not fit. |
| S5-9 | Nit | IC-4 | Normal height = detail-band L*: pigment (freckles, flush, residual shading) becomes relief. | Take relief from the CC0 base detail band or MPFB procedural bump; model detail for colour only, or fixed blend. |
| S5-10 | Nit | IC-5 | Two pricing owners: TS estimator 5000 tokens/ref, Python guard 8000. | One tracked pricing table read by both; guard compares recorded `usage.cost` after each call. |
| S5-11 | Nit | ZO-8 | Q3 (H3 normal map), Alternative 1 and P4 plan harder H3 work while albedo detail passes about 4%. | Close Q3 and Alternative 1 unless Round 3 passes; make P4 conditional. |
| S5-12 | Nit | ZO-9 | TS package has no exports; adds a surface-meter root. | One line on why orchestration is not a run mode of an existing station (e.g. face-realism). |

Not flagged by the inventive catalyst (already balanced): sha-frozen zero-call replay, CC0 fallback, deferred `ProductionStationId`, adult-only refusal and no reworded retry, Round 3 face rotation, registration not applied on featureless forearms.

## Traceability

| raw | consolidated |
|---|---|
| ZO-1 | S5-1 |
| ZO-2 | S5-2 |
| ZO-3 | S5-4 |
| ZO-4 | S5-5 |
| ZO-5 | S5-6 |
| ZO-6 | S5-7 |
| ZO-7 | S5-8 |
| ZO-8 | S5-11 |
| ZO-9 | S5-12 |
| IC-1 | S5-1 |
| IC-2 | S5-2 |
| IC-3 | S5-3 |
| IC-4 | S5-9 |
| IC-5 | S5-10 |
