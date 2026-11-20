Status: resolved (2026-11-20). Operator: "auto accept" for the 17 PROPOSE FIX items, all applied; Issue 1 ruled "allow minimal clothed underwear as exception" and "Delete naked only" (`--wear none` removed from code, `PURPOSE` line kept); Issue 7 contest stands; Issues 20-22 declined. Rounds doc created as `docs/designs/minimax-h3-skin-station.round-evidence.md` (renamed from `.rounds.md` so the registry classifies it as evidence). Tests: Python 16 OK, vitest 10 pass, tsc clean; `pnpm docs:drift-check` pass.

# Goldfish Annotated Review Report

**Target:** `docs/designs/minimax-h3-skin-station.md` (full file, 1..894)
**Findings in:** `zoom_out_report.md` (S5-1..S5-12), `comprehension_report.md` (S6-1..S6-15)

Counts: 27 findings in 22 report items (S6-4, S6-7 merged into Issue 5; S6-8, S6-9, S6-11, S6-15 into Issue 16). Items: PROPOSE FIX 17, CONTEST 1, ESCALATE 1, DECLINE 3.

Orchestrator checks run for this report:
- run3 call records (`calls/A-face.json`) hold keys `attempt, callId, errorBody, httpStatus, images, request, requestSha, route, status, unit, usage`. No response text, so `revised_prompt` is not stored. Whether OpenRouter returns it is UNKNOWN (no call made).
- `packages/openclinxr/stations/minimax-skin/src/` has no `index.ts`; line 447 is wrong, line 840 is right.

## Escalated (needs the operator's knowledge)

### [Issue 1] [`egm-zoom-out`] - Severity: Major (S5-5)
*   **Affected Scope:** [Lines 73-92](../../../docs/designs/minimax-h3-skin-station.md#L73-L92) (Non-Goals) vs [Lines 460-573](../../../docs/designs/minimax-h3-skin-station.md#L460-L573) (Route D)
*   **Discrepancy Description:** Non-Goals say torso, legs, genital and nipple regions are never sent and exclude unclothed full-body renders. Route D sent underwear T-pose turnarounds (run4) and attempted an unclothed one (run5, refused). Route D code (`--turnaround --wear underwear|none`, `--route D`, `turnaroundWear`) remains after 0 of 12.
*   **Rationale:** One scope boundary stated and crossed; dead speculative surface next to the no-bypass rule.
*   ***AI Suggestion:*** ESCALATE
*   ***Justification:*** The finding is accurate. The choice between retiring the code and amending the Non-Goals is an operator decision about scope; the document records the steering but not a ruling on the Non-Goal conflict. A separate hold from the minimax-skin-station session also covers `wear="none"` and the `PURPOSE` prompt line.
*   ***Proposed Edit (option a, retire):***
    *   Location: Route D section, Target Files, `render_skin.py`, `generate.py`, `prompts.py`, `plan.ts`
    *   Change: delete `--wear none` and `turnaround_prompt(wear="none")`; mark Route D "closed, 0 of 12 (run4); code retained for replay of run4 only" or delete Route D code and its 2 tests; remove `PURPOSE` from `analogy_prompt`/`turnaround_prompt`.
*   ***Proposed Edit (option b, amend):***
    *   Location: Non-Goals
    *   Change: add "Exception (operator, 2026-11-20): Route D sends a clothed (underwear) full-body T-pose render; unclothed renders stay excluded." and still delete `--wear none`.

## Prioritized Findings & AI Suggestions

### [Issue 2] [`egm-zoom-out`, `egm-inventive-catalyst`] - Severity: Blocker (S5-1)
*   **Affected Scope:** [Lines 55-59](../../../docs/designs/minimax-h3-skin-station.md#L55-L59) (G2), [Lines 723-728](../../../docs/designs/minimax-h3-skin-station.md#L723-L728) (Alternative 4), Round 3 stop rule
*   **Discrepancy Description:** G2 passes for the tone-shifted CC0 control by construction; no goal measures what H3 adds; Alternative 4 rejected on G2.
*   **Rationale:** The station cannot show its paid dependency adds value.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid. Step 6 sets every column's low band to the tone target, so face-mean distance equals the token distance (11.6) for the control.
*   ***Proposed Edit:***
    *   Location: Goals, G2
    *   Change: replace G2 with:
        "G2a. Tone follows the phenotype, deterministic: for the two E2E actors, face-region mean Lab distance between albedos >= 0.5 x token distance (11.6). Asserted on the CC0 control column; no model involved.
        G2b. H3 adds detail the control lacks: a unit's pick must have free-zone pore-band detail gain > max(round trip, alt-CC0) for that unit (Round 3 gates) and pass the native-resolution grade against the control. A unit without such a pick keeps CC0 and the station reports `g2b: control_only` for it."
    *   Location: Alternative 4
    *   Change: replace "Reason for Rejection: fails G2" with "Status: meets G2a (tone shift is deterministic). Unknown on G2b: MPFB LAYERED adds procedural bump and colour variation as shader nodes, unbaked. Re-judged after Round 3: if Round 3 yields no G2b pick, Alternative 4 or Alternative 8 becomes the detail source."
    *   Location: Round 3 stop rule
    *   Change: phrase both stop conditions as "no G2b pick".

### [Issue 3] [`egm-zoom-out`, `egm-inventive-catalyst`] - Severity: Major (S5-2)
*   **Affected Scope:** [Lines 575-696](../../../docs/designs/minimax-h3-skin-station.md#L575-L696) (Round 3), [Lines 698-735](../../../docs/designs/minimax-h3-skin-station.md#L698-L735) (Alternatives)
*   **Discrepancy Description:** All routes ask a general model to keep an unwrapped UV layout; research says it lacks the prior; Round 3 varies only rotation, guide and wording; Alternatives omit render-space editing, delighting, and a swatch route.
*   **Rationale:** 2 of 52 candidates passed; the research mainline is not considered.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid. `research/uvmap-id.md`, `render-space-texturing-texture-syncmvd.md`, `omgtex.md` support it.
*   ***Proposed Edit:***
    *   Location: Alternatives, new entries
    *   Change: add
        "Alternative 6: render-space edit and back-projection (TEXTure, SyncMVD). Pros: the published mainline; the model sees a body, its prior. Cons: bakes lighting (Paint3D, FlashTex needed trained delighting or a renderer); multi-view seams; needs a projection step on hm08. Status: not chosen for Round 3; first fallback if Alternative 8 fails.
        Alternative 7: delighting post-step (RGB-X, Marigold-IID). Cons: trained on indoor scenes, skin unmeasured, Marigold-IID weights RAIL++-M; does not remove invented features. Status: rejected.
        Alternative 8: swatch route. H3 makes anatomy-free close-up skin swatches (cheek, forearm, dorsal hand) from the phenotype, flat light, no features in frame. The station places detail: exemplar-guided synthesis of the atlas detail band from the swatch, conditioned on the base's blurred band (Image Analogies scheme, research/usc-microgeometry.md). Layout and feature invention leave the model's job by construction. Cons: a synthesis component to own (determinism under replay, 4096² runtime), seams and repetition, loss of region anatomy unless zone-guided. Status: offline $0 check before Round 3 (below)."
    *   Location: Round 3, pre-spend checks
    *   Change: add "Alternative 8 offline check ($0): run the synthesis with the run3 passing forearm pick a4751c17 as a stand-in swatch onto forearm_hand_L-1 and the face; report detail gain, invention and a native grade. Result recorded before Round 3 spends."
    *   Location: Round 3 stop rule
    *   Change: add a station-level line: "If Round 3 yields no face G2b pick, all H3 UV-crop face edits stop; the face detail source becomes Alternative 8 if its offline check passed, else Alternative 4."

### [Issue 4] [`egm-inventive-catalyst`] - Severity: Major (S5-3)
*   **Affected Scope:** [Lines 96-99](../../../docs/designs/minimax-h3-skin-station.md#L96-L99) (Q1), Records and interfaces (CallRecord), Round 3 change 4
*   **Discrepancy Description:** Edits are always prompt-enhanced; the rewrite (`data[].revised_prompt`) is not stored, so a failed wording arm cannot tell "ignored" from "rewritten away".
*   **Rationale:** Round 3's main lever is wording.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid. Confirmed run3 call records hold no response text. OpenRouter pass-through of `revised_prompt` is UNKNOWN.
*   ***Proposed Edit:***
    *   Location: Records and interfaces, CallRecord
    *   Change: add field `revisedPrompts: (string | null)[]`, one per returned image, copied from the response when present, `null` otherwise.
    *   Location: Round 3 gates
    *   Change: add "Reported per arm, not gated: whether the material and exclusion clauses survive in `revisedPrompts`. Stop rules apply only to arms whose clauses survived or whose `revisedPrompts` are all null (recorded as `rewrite: unknown`)."

### [Issue 5] [`egm-zoom-out`, `egm-comprehension`] - Severity: Major (S5-4, S6-4, S6-7)
*   **Affected Scope:** Header lines 4-7, Steps 3-6 (222-348), Route D (460-573), Round 3 (575-696), P3 (786-810)
*   **Discrepancy Description:** Run logs, debugging history and cost tables mixed into the design; version label contradicts itself; round-1 results needed by FeatureRange appear only in DetailedRange; no run-to-round map.
*   **Rationale:** A reader cannot separate current design from history.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid; comprehension reviewer reproduced it with no context.
*   ***Proposed Edit:***
    *   Location: new file `docs/designs/minimax-h3-skin-station.rounds.md` (registered with `pnpm docs:authority --append`)
    *   Change: move there, verbatim: P3 round-1 results, Route D results and cost tables (keep Route D's design inputs only if Issue 1 keeps Route D), Round 3 evidence table and arm rationale, normal-scale history (v4 tan 15 deg), debugging notes (broadcast bug, float64 OOM, mise vulture). Start it with a run map: scratch-run1 (smoke), run1 (probe), run2 (round 1 A/B), run3 (round 1 recomposed with the normal fix), run4 (route D), run5 (route D unclothed, refused), run6 (Round 3, planned).
    *   Location: design
    *   Change: keep only decisions with a one-line pointer to the rounds doc ("face crop rotated before sending; evidence: rounds doc, Round 3"). Add a "Current state" paragraph after Overview: default route A; round 1 picks forearm_hand_L-1 only; Round 3 proposed. Header: "v5 (EGM round 2), 2026-11-20". Remove the "v4 used" wording in step 6 in favour of "the earlier per-texel normal (rounds doc)".

### [Issue 6] [`egm-zoom-out`] - Severity: Major (S5-6)
*   **Affected Scope:** [Lines 109-110](../../../docs/designs/minimax-h3-skin-station.md#L109-L110) (Q4), Risks
*   **Discrepancy Description:** H3 output licence unknown; marked as blocking only the embed slice, the station's only consumer.
*   **Rationale:** Free to read, could cancel the effort.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid. `research/minimax-h3-weights-and-blog.md` records a custom community licence with output terms unread.
*   ***Proposed Edit:***
    *   Location: Q4
    *   Change: "Q4 blocks Round 3 spend: read the H3 licence (LICENSE in the weights repo), MiniMax API terms and OpenRouter terms for output ownership, commercial use and retention of uploaded references; record the answer here before any further call."

### [Issue 7] [`egm-zoom-out`] - Severity: Major (S5-7)
*   **Affected Scope:** Step 5 (269-328), Round 3 gates (642-660)
*   **Discrepancy Description:** Gate machinery outruns evidence; suggests one degradation-consistency check or `lowband_ncc` instead, and dropping non-separating gates.
*   **Rationale:** Registration separates on 1 of 5 units; passers are hand-graded anyway.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** A low-pass comparison cannot see the failure the gates exist for. G3 (lines 60-64) states every gate is measured on the band that reaches the albedo (sigma < 12 texels); invented lips, eyes and creases live in that band and are removed by the low-pass that a degradation check or `lowband_ncc` applies. The Route D grade (lines 556-565) records invented faces in neighbouring islands that a low-band check would pass. Non-separating gates are already not applied (`gates.applied`, step 5) and stay in `gates.json` only as recorded columns; dropping them removes evidence and no decision. Detail gain is the counterweight against an unedited return, which passes all three gates today (round trip registration 0.002, invention 0). The grade covers the passers; the gates decide which of 16-20 candidates reach it.
*   ***Proposed Edit:*** none.

### [Issue 8] [`egm-zoom-out`] - Severity: Major (S5-8)
*   **Affected Scope:** Step 6 composite (329-343), Round 3 change 6 (621-624), Step 5 non-reuse note (295-299)
*   **Discrepancy Description:** `face-replay/face_replay_compose.py` already has a band split (`robust_lowband`, `join_refresh`), Lab helpers and hard-zeroed lip/eye keep-outs.
*   **Rationale:** Round 3 change 6 reinvents the keep-out.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid for the keep-out; the file defines keep-out interiors hard-zeroed past W>0.001 (lines 667-672). The band split differs in purpose (face-replay transfers a registered island; this station replaces the detail band of the base), which the design should state.
*   ***Proposed Edit:***
    *   Location: Round 3 change 6
    *   Change: "Implemented with face-replay's keep-out weight construction (`face_replay_compose.py`, shared keep-out interiors hard-zeroed), imported, not copied; if its signature needs face-replay roles, extract it to a shared module in the same change."
    *   Location: Step 5 non-reuse note
    *   Change: add "face-replay's `robust_lowband`/`join_refresh` transfer a registered donor island's high band; this station keeps the base's layout and swaps only its detail band, so the band split is not shared. Its keep-out construction is (Round 3 change 6)."

### [Issue 9] [`egm-comprehension`] - Severity: Major (S6-1)
*   **Affected Scope:** [Lines 20-25](../../../docs/designs/minimax-h3-skin-station.md#L20-L25)
*   **Discrepancy Description:** D9, D12, GUARD_BLUEPRINT undefined and unlinked.
*   **Rationale:** Key safety claims rest on them.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:***
    *   Location: Overview
    *   Change: "(D9: operator directive 'dark factory: no LLM in the production path except narrow runtime dialogue', `agents/rules/GUARD_SAFETY.md`)"; "(D12: 'capture graded wins and publish them; never publish an ungraded image', same file)"; "GUARD_BLUEPRINT (`agents/rules/GUARD_BLUEPRINT.md`: no cloud or paid dependencies unless explicitly approved; the operator approved this one for authoring time)".

### [Issue 10] [`egm-comprehension`] - Severity: Major (S6-2)
*   **Affected Scope:** lines 23, 70, 112, 311, 462, 500, 787
*   **Discrepancy Description:** operator, author, orchestrator undefined; where a grade is recorded is not stated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:***
    *   Location: new "Terms" subsection after Overview
    *   Change: "Operator: the human project owner; approves spend and scope. Author: the agent session that wrote this design. Orchestrator: the agent session running the station; it grades renders and candidates at native resolution and records the grade in `<run>/grade/` and, for a turnaround pick, `turnaround/turnaround-pick.json` (`pickedBy`)."

### [Issue 11] [`egm-comprehension`] - Severity: Major (S6-3)
*   **Affected Scope:** lines 108, 112, 379, 452, 687
*   **Discrepancy Description:** "cagematch" undefined; current default route not stated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:***
    *   Location: Terms subsection
    *   Change: "Cagematch: routes run on the same actor, regions and n; gates.json tables and the contact sheet compared side by side; the orchestrator's grade picks the winner." Plus the "Current state" paragraph from Issue 5 naming route A (crop + guide, 2048-px references) as today's default.

### [Issue 12] [`egm-comprehension`] - Severity: Major (S6-5)
*   **Affected Scope:** lines 122, 425-436, 452-458, 532-537, 830-832
*   **Discrepancy Description:** Implemented Route D flags and plan fields missing from the CLI contract, Script argv, Records and Target Files.
*   ***AI Suggestion:*** PROPOSE FIX (depends on Issue 1)
*   ***Proposed Edit:***
    *   Location: CUJ 1, Script argv, `planMinimaxSkin` signature, Target Files
    *   Change: if Route D is kept, list `--route A|B|both|D`, `--units`, `--wear underwear`, `--until`, `generate.py --route D --step turnaround|edits`, `--pick-turnaround`, `render_skin.py --turnaround`, plan fields `units`, `turnaroundWear`. If retired, remove the "Implemented 2026-11-20" Route D paragraph and keep `units` only.

### [Issue 13] [`egm-comprehension`] - Severity: Major (S6-6)
*   **Affected Scope:** [Line 447](../../../docs/designs/minimax-h3-skin-station.md#L447) vs line 840
*   **Discrepancy Description:** tests import `./index.js` vs `./plan.js`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** `src/` has no `index.ts`; line 840 is right.
*   ***Proposed Edit:*** Line 447: replace "importing from `./index.js`" with "importing from `./plan.js` (no `src/index.ts`)".

### [Issue 14] [`egm-inventive-catalyst`] - Severity: Nit (S5-10)
*   **Discrepancy Description:** Two pricing owners (TS 5000 tokens/ref, Python guard 8000).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Records and interfaces: add `pricing.json` beside `descriptors.json` (`usdPerOutputToken`, `usdPerInputToken`, `tokensPerReference1024`, `tokensPerReference2048`, `measured` date), read by `plan.ts` and `openrouter_images.py`; the guard logs recorded `usage.cost` against the estimate after each call.

### [Issue 15] [`egm-zoom-out`] - Severity: Nit (S5-11)
*   **Discrepancy Description:** Q3, Alternative 1 and P4 plan harder H3 work.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Q3: "Closed unless Round 3 yields a G2b pick." Alternative 1: drop "kept as the Q3 round-2 candidate". P4: prefix "Conditional on a Round 3 G2b pick."

### [Issue 16] [`egm-comprehension`] - Severity: Nit (S6-8, S6-9, S6-11, S6-15)
*   **Discrepancy Description:** materializer, case / case actor / phenotype, embed slice, skin families, reference set, faces-core island, C2, CC0 packs, MPFB skin modes, EGM undefined.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Terms subsection: one line each. Case: a scripted clinical encounter (virtual standardized patient) in the OpenClinXR exam skeleton; case actor: a person in it; phenotype: the actor's appearance record in the case fixture. Materializer: the build step that turns a case fixture into the actor's MPFB body (`SKIN_TONE_RGB`). Embed slice: the later change that ships skins in GLBs. CC0 packs: MakeHuman system assets skins01, shirts01, pants01 (CC0). MAKESKIN / ENHANCED_SSS / LAYERED: MPFB skin material modes. EGM: Elephant-Goldfish Model design review. Drop "C2"; replace "faces-core island" and "the reference set" with their file paths. Replace "case token" with "tone token" (line 19).

### [Issue 17] [`egm-comprehension`] - Severity: Nit (S6-10)
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** G2a: name the actors: `parent_tara_johnson_v1` (`warm_light`) and `patient_robert_hayes_v1` (`warm_medium`); define "Tara" once; replace "Maya" with its actor id (to be looked up in the fixture during the edit).

### [Issue 18] [`egm-comprehension`] - Severity: Nit (S6-13)
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Step 3: "`texelsPerOutputPx` = atlas texels per crop pixel; below 1 means the crop is upsampled (face 0.637 = 1.6x, forearm 0.257 = 3.9x)."

### [Issue 19] [`egm-comprehension`] - Severity: Nit (S6-14)
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Proposed Edit:*** Q2: "Other aspects: decoded sizes are stored per candidate in `candidates/<sha>.json` (`size`)."

### [Issue 20] [`egm-inventive-catalyst`] - Severity: Nit (S5-9)
*   ***AI Suggestion:*** DECLINE
*   ***Justification:*** Pigment-to-relief coupling is real, but the derived normal was fixed and graded at native crops in run3 (crinkle and edge step gone). Recorded for the embed slice.

### [Issue 21] [`egm-zoom-out`] - Severity: Nit (S5-12)
*   ***AI Suggestion:*** DECLINE
*   ***Justification:*** Station-shape placement is a one-line clarity gain with no decision behind it; recorded.

### [Issue 22] [`egm-comprehension`] - Severity: Nit (S6-12)
*   ***AI Suggestion:*** DECLINE
*   ***Justification:*** Ratchet metrics are repo-wide architecture rules documented in their own test files; recorded.
