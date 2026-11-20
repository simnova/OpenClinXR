Status: resolved (2026-11-20). Operator chose "Interactive breakdown". Accepted: Issue 1 option b (face arms n=8) plus shared edits; Issues 2-5 (Issue 5 without the `--route D|B` refusal); Issues 6, 7, 8 (code line only), 15, 16, 17. Added by operator during Issue 2: whole-atlas arm E6a (2K, genital region grey, torso and nipple islands sent), swatch arm S, every detail source runs side by side. Deferred to backfill (operator: "keep cruft to a minimum"): Issues 9-14, 18-21 and the Risks rows of Issue 8. Stages 8 and 9 skipped by operator.

# Goldfish Annotated Review Report (Stage 7, Critic Review)

**Target:** `docs/designs/minimax-h3-skin-station.md` (FeatureRange 1..812)
**Findings in:** `critic_report.md` (egm-structural ST2-1..15, egm-style SY2-M1..M8 and N1..N14, egm-design DC2-M1..M9 and N1..N8)
**Stage 5/6 resolution:** `goldfish_review_report.stage5-6.md`

Counts: 39 findings (24 Major, 15 Nit rows; the style and design Nit rows each bundle several) in 21 report items. Items: PROPOSE FIX 18, ESCALATE 1, DECLINE 2. No CONTEST.

Orchestrator checks run for this report:
- `gates.py` `register()` lines 136-140: when the ECC matrix fails the sanity bound, the function returns the unwarped candidate for the gates but records the failed matrix as `warp`; `composite.py` line 44 applies the recorded matrix. In run3, route A's kept pick `a4751c17` (`forearm_hand_L-1`, registration 64) has a recorded warp with singular values 1.579 and 0.404 and shift (1592, -882) px. The shipped-to-grade forearm composite was built through that warp. Route B's pick `56d0953d` recorded identity (ECC raised).
- run2/run4 call records keep no response body (Stage 5/6 check), so `revised_prompt` pass-through cannot be checked offline.
- `SKIN_TONE_RGB` (`materialize_mpfb_humanoid_candidate.py` line 6972) sets the `SkinColor` input of MPFB's `MpfbSkinMasterColor` node group; it is a shader colour, not a measured albedo.
- research/INDEX.md: no source supports "licence excludes US use"; the weights are about 138 GB (33.1B DiT plus encoder).

## Escalated (needs the operator's knowledge)

### [Issue 1] [`egm-design`] - Severity: Major (DC2-M6)
*   **Affected Scope:** [Lines 622-692](../../../docs/designs/minimax-h3-skin-station.md#L622-L692) (Round 3 arms, stop rule)
*   **Discrepancy Description:** n=4 per arm with no seed. At the round-1 pass rate (2 of 52) the expected passes per arm are about 0.2, so arm comparisons (E0 vs E1 rotation, E1 vs E3 guide, E1 vs E2 features) are noise; at a true 5 % face rate, P(0 of 16) is about 0.44, so the face stop rule can fire on a workable route; one lucky pass sets route A's defaults; arms whose clauses the enhancer dropped are exempt from the stop rule though enhancement is always on.
*   **Rationale:** The round's stated comparisons cannot be read from its sample size.
*   ***AI Suggestion:*** ESCALATE (spend choice), with a PROPOSE FIX part that applies under either option.
*   ***Justification:*** The arithmetic is right. Raising n is a spend decision under the operator's "One more H3 round" approval and the $3 cap.
*   ***Proposed Edit (applies to both options):***
    *   Location: Round 3, line 634-636
    *   Change: replace with "The round is a screen: it asks whether any arm yields a G2b pick. With n=4 and no seed it cannot rank arms or isolate rotation, guide or defacing; differences between arms are reported, not concluded."
    *   Location: Round 3, Reported per arm (658-661)
    *   Change: replace the exemption with "Arms whose material or exclusion clauses are missing from `revisedPrompts` count toward the stop rule like any other arm; the clause survival is reported beside them."
    *   Location: Stop rule, third bullet
    *   Change: "At least 2 G2b picks in one arm: that arm's settings become route A's defaults. One G2b pick in the round: the pick is kept for its unit and the next round repeats that arm at n=8 before any default changes."
*   ***Option a (keep spend):*** n=4, est $0.63, max-usd 1.00.
*   ***Option b (face arms at n=8):*** E0..E3 at n=8, E4/E5 at n=4; 40 output images, est $1.06, max-usd 1.60. P(0 of 32 face) at a true 5 % rate falls to about 0.19.

## Prioritized Findings & AI Suggestions

### [Issue 2] [`egm-design`] - Severity: Major (DC2-M3)
*   **Affected Scope:** [Lines 328-336](../../../docs/designs/minimax-h3-skin-station.md#L328-L336) (Registration), [Lines 375-376](../../../docs/designs/minimax-h3-skin-station.md#L375-L376) (Composite)
*   **Discrepancy Description:** ECC failed 37 of 40 round-1 candidates, yet every pick is warped "by its recorded ECC matrix"; the warp on failure is undefined; the only kept unit is in that class; the cause of 37/40 is unexplained.
*   **Rationale:** The composite's geometry for a failed registration is undefined.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid, and worse than stated: the code records the out-of-bound matrix and the composite applies it (orchestrator check above). The kept forearm pick was composited through a 1.58 x 0.40 shear.
*   ***Proposed Edit:***
    *   Location: step 5, Registration, after "else value 64"
    *   Change: add "; the recorded warp is then the identity, the same frame the other gates measured".
    *   Location: step 6, first sentence
    *   Change: "Warp the pick by its recorded warp (identity where ECC failed its bound) into the crop frame and back to atlas UV."
    *   Location: Round 3, changes list, new item 7
    *   Change: "7. `gates.register` records the identity warp when ECC fails its sanity bound (today it records the failed matrix, and run3's forearm pick `a4751c17` was composited through singular values 1.58 and 0.40). run3 is recomposed as run3b; run3's replay stays byte-identical because replay reuses run3's recorded `gates.json`."
    *   Location: Round 3, pre-spend checks
    *   Change: add "ECC diagnosis on the 40 run2 candidates: the failure rate with the crop aspect clamp removed, with ECC on the 4..64 band instead of the 32-texel blur, and on the base crop resampled by the round trip; the result is recorded before spend."

### [Issue 3] [`egm-design`] - Severity: Major (DC2-M4, DC2-M5)
*   **Affected Scope:** [Lines 98-102](../../../docs/designs/minimax-h3-skin-station.md#L98-L102) (G2b), [Lines 645-657](../../../docs/designs/minimax-h3-skin-station.md#L645-L657) (Detail gain)
*   **Discrepancy Description:** Detail gain passes all 52 H3 candidates (2.5..8.0 against bounds 0.96..1.51); it rejects only an unedited return; the base is a 2x Lanczos upsample, so any noise raises it; the two passing picks had the lowest gains; G2b is decided by an unwritten grade. The 1..4-texel band is 0.22-0.88 mm on the face and 0.54-2.2 mm on the forearm, coarser than pores there.
*   **Rationale:** The goal the paid dependency must meet has no measured decision.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid. Gain is a floor against an unedited return; the design already says so, but G2b leans on it as if it measured value.
*   ***Proposed Edit:***
    *   Location: G2b
    *   Change: "G2b. Detail the control lacks, from any source (H3 pick, Alternative 8 synthesis, Alternative 4 bake): the unit's detail passes the three gates, has detail gain above max(round trip, alt-CC0) (a floor that rejects an unedited return, not a measure of value), and passes the written grade (Round 3, Grade rubric) against the control at native resolution. A unit without such detail keeps CC0 and the run report marks it `g2b: control_only`. The detail band (1..4 texels at 4096) is 0.22-0.88 mm on the face, 0.37-1.5 mm on the hand and 0.54-2.2 mm on the forearm; forearm texel density cannot hold pores, so forearm G2b is fine wrinkle and colour mottling."
    *   Location: Round 3, Gates, new bullet after Detail gain
    *   Change: "Excess-detail column, reported not gated: the base crop plus Gaussian noise matched to each candidate's band std. Its gain shows what the floor cannot tell apart; the grade carries that decision."
    *   Location: Round 3, Gates, Pixel grade bullet
    *   Change: replace with "Grade rubric, at native crop resolution, written before the round's images are opened: reject for any of (a) a feature outside its zone (eye, lip, nostril, ear, nail, guide stroke); (b) visible shading (one side darker, 3D relief); (c) layout drift visible against the base crop at 50 % opacity; (d) detail that reads as noise or print grain rather than skin (no pore or wrinkle direction). Pass needs none of (a)-(d) and detail the control crop lacks at the same zoom. The grade records the letter for each reject."

### [Issue 4] [`egm-design`] - Severity: Major (DC2-M7, DC2-M8; DC2-N alt-6 fallback nit; ST2-1)
*   **Affected Scope:** [Lines 684-692](../../../docs/designs/minimax-h3-skin-station.md#L684-L692) (Stop rule), [Lines 702-775](../../../docs/designs/minimax-h3-skin-station.md#L702-L775) (Alternatives)
*   **Discrepancy Description:** Alternative 4 is the last fallback but never checked offline; the LAYERED bake to a GLB is unverified; G2b was defined via an H3 pick, so Alternative 4 could not meet it. Alternative 6 is missing from the fallback order. No alternative covers a different hosted model with masked edits and a seed. Alternatives 4, 6 and 8 use "Status" without a reason; no sentence says why paid Round 3 runs while the $0 Alternative 8 exists.
*   **Rationale:** The fallback chain ends in an untested option; the alternative set has a gap.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid. Issue 3 makes G2b source-agnostic, which this item depends on.
*   ***Proposed Edit:***
    *   Location: Round 3, pre-spend checks
    *   Change: add "Alternative 4 check ($0): bake MPFB LAYERED skin's procedural bump and colour to 4096² on Tara, composite through step 6, report detail gain, invention and the rubric grade."
    *   Location: Stop rule, both "fallback" sentences
    *   Change: "the detail source becomes the first of Alternative 8, Alternative 4, Alternative 6 whose $0 check passed G2b; Alternative 6 has no offline check yet and is designed only if both fail."
    *   Location: Alternatives 4, 6, 8
    *   Change: keep Pros/Cons; replace "Status" with "Reason not chosen" plus "Fallback position": Alt 4 "Reason not chosen: no evidence it meets G2b until its bake check; Fallback position: second." Alt 6 "Reason not chosen: a projection step on hm08 and a delighting answer to build before any measurement; Fallback position: third." Alt 8 "Reason not chosen: its synthesis is unbuilt; Round 3 runs first because the operator chose one more H3 round (2026-11-20), and the $0 check runs before Round 3 spends; Fallback position: first."
    *   Location: Alternatives, new entry
    *   Change: "### Alternative 9: Another hosted model with masked edits and a seed. Pros: a mask confines edits to the island and a seed makes a live call repeatable. Cons: a new provider approval, licence read and moderation profile; masks fix where pixels change, not whether a UV atlas is in the model's prior (research/uvmap-id.md). Reason not chosen: operator direction 2026-11-19 names H3; not evaluated."

### [Issue 5] [`egm-structural`, `egm-style`] - Severity: Major (ST2-2, SY2-M7, DC2-N6; ST2-11)
*   **Affected Scope:** [Lines 507-586](../../../docs/designs/minimax-h3-skin-station.md#L507-L586) (Route, Route D)
*   **Discrepancy Description:** Closed Route D (72 lines: steering quote, inputs, steps, implementation log) and the unused Route B sit in the Technical Plan; the heading "cagematch A vs B" presents both as live; Route D can still be called live; Routes A/B are defined after first use.
*   **Rationale:** A reader cannot tell the current plan from history.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid. Round 3 uses route A only.
*   ***Proposed Edit:***
    *   Location: Terms
    *   Change: add "Routes: A, crop edit with crop and guide references; B, A plus an H3 portrait reference; C, whole-atlas edit (Alternative 2); D, analogy with turnaround references (closed). Round 1 ran A and B (run2); Round 3 runs A only."
    *   Location: line 507-513
    *   Change: heading "### Routes in code"; body "Routes A and B run on the same actor, regions and `n`; `gates.json` holds one table per route and the contact sheet shows the routes and control side by side. Route B is kept for replay of run2 and not run in Round 3."
    *   Location: lines 515-586
    *   Change: move to round-evidence doc, section "Route D (run4, run5)"; leave "### Route D (closed)" with: "Analogy route, 0 of 12 (run4); the unclothed variant was refused (run5) and removed. Code stays for replay of run4. `run-case.ts --route D` refuses without `--replay` (Round 3 change 8). Details: round-evidence doc, Route D."
    *   Location: Round 3 changes, new item 8
    *   Change: "8. `run-case.ts` refuses `--route D` and `--route B` without `--replay`."

### [Issue 6] [`egm-structural`, `egm-design`] - Severity: Major (ST2-4, SY2-M8, DC2-M1, DC2-N2, DC2-N5)
*   **Affected Scope:** [Lines 92-109](../../../docs/designs/minimax-h3-skin-station.md#L92-L109) (G2a, Control for both, G3)
*   **Discrepancy Description:** G3 says three gates all on the albedo band; registration reads 4..64 after a 32-texel ECC blur and leak reads 12..64, which the composite discards; shading at sigma < 12 (crease, nostril, lid, nose relief) is unchecked; Round 3 adds detail gain and grade. "Control for both" uses "control" for a determinism check and is unnumbered. G2a is true by construction.
*   **Rationale:** The goals misstate what the gates measure.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:***
    *   Location: G2a, last sentence
    *   Change: "It holds by construction (step 6 shifts every column's low band to the token) and is a regression check on the tone shift, asserted on the control column."
    *   Location: "Control for both" bullet
    *   Change: delete (G4 states it).
    *   Location: G3
    *   Change: "G3. Per candidate: registration (Farneback on the 4..64-texel band after an ECC fit at 32 texels), lighting leak (12..64-texel band, which the composite discards; it rejects candidates whose shading is likely present at finer scale too), invention (1.5..12-texel band in the free zone), plus Round 3's detail-gain floor and the written grade. Shading confined to sigma < 12 (creases, nostrils, lids) has no gate; the grade's rule (b) covers it. Bounds and provenance: step 5. A unit with no passing candidate keeps CC0 and is reported."
    *   Location: Risks, lighting row
    *   Change: mitigation "leak gate on 12..64; composite drops that band; shading below 12 texels caught only by the grade".

### [Issue 7] [`egm-design`] - Severity: Major (DC2-M2)
*   **Affected Scope:** [Lines 337-341](../../../docs/designs/minimax-h3-skin-station.md#L337-L341) (Leak)
*   **Discrepancy Description:** The shading proxy uses the grade rig's key light and n.y; H3 returns front-lit faces (round 1 grade), which the proxy's n.z term does not cover.
*   **Rationale:** The leak gate is tuned to one light the model does not use.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid; round 1 recorded front-lit faces. Adding the view-facing term is the minimum change; a free-light SH fit is a larger gate rewrite.
*   ***Proposed Edit:***
    *   Location: Leak bullet
    *   Change: "the rasterised shading proxies max(0, n·key) for the grade rig's key light, n.y, and n.z (front light); value = max of the three."
    *   Location: Round 3 changes, new item 9
    *   Change: "9. Leak adds the n.z proxy; the known-bad leak column is rebuilt with it before bounds are copied."
    *   Location: Round 3 Gates, "bounds copied from run3"
    *   Change: append "(leak bound recomputed for change 9)".

### [Issue 8] [`egm-structural`, `egm-design`] - Severity: Major (ST2-6, DC2-M9)
*   **Affected Scope:** [Lines 777-788](../../../docs/designs/minimax-h3-skin-station.md#L777-L788) (Risks)
*   **Discrepancy Description:** Risks omit the prompt-enhancer rewrite, no seed (live calls not reproducible), retention of uploaded references (`data_collection: "deny"` and `zdr` not sent), 4096² memory, and cross-platform replay byte identity (arm64 vs x86). The toolchain row forward-references P2.
*   **Rationale:** Known exposures with no row.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid; each is sourced in research/openrouter-h3.md or measured (exit 137 in the round-evidence doc).
*   ***Proposed Edit:***
    *   Location: Risks table, new rows
    *   Change:
        "| prompt rewrite | the enhancer drops the material or exclusion clauses | `revisedPrompts` stored; clause survival reported per arm | call records |
        | no seed | a live call cannot be repeated | candidates frozen by sha256; replay never calls | `candidates/` |
        | reference retention | crops kept or used for training by a provider | send `provider: {data_collection: "deny"}` (Round 3 change 10); ZDR for MiniMax unknown, Q4 | call records |
        | memory | 4096² float64 stages killed (exit 137, run4) | single-channel masks, broadcast explicitly | round-evidence doc |
        | replay across machines | byte identity differs on another CPU or library build | G4 holds on the recording machine with the pinned wheels; CI replay compares only there | `replay-report.json` |"
    *   Location: toolchain row
    *   Change: "phase P2 (offline Blender)" in place of "P2".
    *   Location: Round 3 changes, new item 10
    *   Change: "10. Every request sends `provider: {data_collection: "deny"}`."

### [Issue 9] [`egm-structural`, `egm-style`] - Severity: Major (ST2-5, SY2-M2; ST2-12, SY2 "rounds doc" nit)
*   **Affected Scope:** Lines 4-9, 56, 60-63, 327, 388, 515, 584-585, 588, 686
*   **Discrepancy Description:** "round" names EGM rounds, generation rounds and "round D1" (a step); "refined in round 2" refers to no round; the evidence doc is called "rounds doc" and "round-evidence doc"; "(memory: round-evidence doc)" is unclear.
*   **Rationale:** One word, three referents.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:***
    *   Location: Terms
    *   Change: add "Round N: a paid generation round, keyed to runs in the round-evidence doc's run map (round 1 = run2/run3, Round 3 = run6). EGM review passes are called review rounds."
    *   Location: line 4 and 7
    *   Change: "EGM review round 2" in both.
    *   Location: line 327
    *   Change: delete "(memory: round-evidence doc)".
    *   Location: line 388
    *   Change: "refined in round 2" → "unchanged since run3".
    *   Location: line 584
    *   Change: "rounds doc" → "round-evidence doc" (moved with Issue 5).

### [Issue 10] [`egm-structural`] - Severity: Major (ST2-3; SY2 "CUJ 1 omits control/" nit)
*   **Affected Scope:** [Lines 171-184](../../../docs/designs/minimax-h3-skin-station.md#L171-L184) (CUJ 1), [Lines 424-505](../../../docs/designs/minimax-h3-skin-station.md#L424-L505) (Records)
*   **Discrepancy Description:** The run tree lacks `grade/`, `turnaround/`, `replay/`; `uv-parity.json` lives at the store root; `gates.json` has no `detailGain` or `rewrite`; argv lacks Round 3 flags; CUJ 1 omits `control/`.
*   **Rationale:** Records and interfaces lag the design.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:***
    *   Location: run tree
    *   Change: add lines "grade/ orchestrator grade per candidate {sha, letter|pass, note}", "replay/ CUJ 2 output and replay-report.json", "turnaround/ route D only (run4)"; note "`<store>/uv-parity.json` is per store, not per run".
    *   Location: `gates.json` schema candidates entry
    *   Change: add `detailGain` and, per route, `arms: {<arm>: {rewrite: "kept"|"dropped"|"unknown"}}`.
    *   Location: argv
    *   Change: add "`generate.py --run <run> --route A --arm E0..E5` (Round 3: `rotateFace`, `dropGuide`, `deface`, `refPx` read from `plan.json` arms)".
    *   Location: CUJ 1 Then
    *   Change: "`route-A/`, `route-B/` and `control/`".

### [Issue 11] [`egm-structural`] - Severity: Major (ST2-7)
*   **Affected Scope:** [Lines 805-811](../../../docs/designs/minimax-h3-skin-station.md#L805-L811) (Additional Resources)
*   **Discrepancy Description:** TEXTure, SyncMVD, Paint3D, FlashTex, RGB-X, Marigold-IID, USC microgeometry and the MiniMax guide are cited without links; access dates missing; bare URLs.
*   **Rationale:** Claims in Alternatives 6-8 cannot be traced.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid; URLs are in research/*.md.
*   ***Proposed Edit:***
    *   Location: Additional Resources
    *   Change: one link style `[name](url) (accessed date)`; add the eight sources from `.agent-factory/reviews/minimax-h3-skin-station-r2/research/` (accessed 2026-11-20) and a pointer to its INDEX.md.

### [Issue 12] [`egm-structural`] - Severity: Major (ST2-8; style context note)
*   **Affected Scope:** Lines 4-6 (Status) and `minimax-h3-skin-station.review.md`
*   **Discrepancy Description:** Status names review.md as the resolutions record; it has no review-round-2 section; CD-M1 and CD-M14 (`src/index.ts`), DC14 (4K worst case) and IR1 (clothed top on every render) are contradicted by v5.
*   **Rationale:** The resolutions record disagrees with the design.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid; checked in review.md lines 28, 57, 82, 95.
*   ***Proposed Edit:***
    *   Location: review.md, end
    *   Change: add "## Review round 2 (2026-11-20)" pointing to the r2 folder's two goldfish reports, and mark CD-M1, CD-M14 "superseded: no `src/index.ts`; tests import `./plan.js`", DC14 "superseded: Round 3 estimates at 1K", IR1 "superseded: Route D underwear exception, Non-Goals".
    *   Location: Status
    *   Change: "resolutions in review.md (review rounds 1 and 2)".

### [Issue 13] [`egm-style`] - Severity: Major (SY2-M1)
*   **Affected Scope:** [Lines 79-83](../../../docs/designs/minimax-h3-skin-station.md#L79-L83) (The Problem), Risks invented-features row
*   **Discrepancy Description:** The Problem presents the guide and N candidates as fixes; round 1 shows they failed (ECC 37/40, guide painted into 4 of 8 faces).
*   **Rationale:** A tested hypothesis reads as a solution.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:***
    *   Location: lines 80-83
    *   Change: "Round 1 tested two hypotheses: a layout guide with each crop would hold UV layout (failure 3), and picking from N candidates would avoid lighting and invention (failures 1 and 2). It kept 1 of 5 units per route; the guide was painted into 4 of 8 face candidates (round-evidence doc, Round 1)."
    *   Location: Risks, invented features
    *   Change: mitigation "invention gate; grade rule (a)" (drop "guide outlines").

### [Issue 14] [`egm-style`] - Severity: Major (SY2-M3)
*   **Affected Scope:** Lines 3, 40-41, 166, 507
*   **Discrepancy Description:** "Author" is the human on line 3 and the agent in Terms; the route decision is attributed to the agent; line 166 is stale.
*   **Rationale:** Decision ownership is ambiguous.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid.
*   ***Proposed Edit:***
    *   Location: Terms
    *   Change: "Design agent: the agent session that wrote this design." (replaces "Author: ...").
    *   Location: line 166-167
    *   Change: "Decided: routes A and B ran side by side in round 1 (design agent, 2026-11-19); Round 3 runs A only (Issue 5). Route C is Alternative 2."

### [Issue 15] [`egm-style`, `egm-design`] - Severity: Major (SY2-M4, DC2-N7)
*   **Affected Scope:** [Line 136](../../../docs/designs/minimax-h3-skin-station.md#L136) (Non-Goals)
*   **Discrepancy Description:** "licence excludes US use" has no source and contradicts Q4 UNKNOWN.
*   **Rationale:** Unsupported claim.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid; research records the weights at about 138 GB and the licence unread.
*   ***Proposed Edit:***
    *   Location: line 136
    *   Change: "Local MiniMax weights: about 138 GB (33.1B DiT plus encoder) need datacentre GPUs, not this machine; licence terms are Q4."

### [Issue 16] [`egm-style`] - Severity: Major (SY2-M5)
*   **Affected Scope:** [Lines 345-349](../../../docs/designs/minimax-h3-skin-station.md#L345-L349) (Invention)
*   **Discrepancy Description:** The gate is said to pass pores and catch features; it also counts hand veins and creases.
*   **Rationale:** Overclaim.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid; round 1 hands read 74..274 against 38..48 from anatomy.
*   ***Proposed Edit:***
    *   Location: "Pores fall under the area floor; a painted lip outline, brow or eye does not."
    *   Change: "Pores fall under the area floor; the synthetic lip outline (known-bad) does not. Hand veins and knuckle creases also exceed it (round 1: 74..274 against bounds 38..48), so on hands the gate counts anatomy the CC0 base lacks."

### [Issue 17] [`egm-style`, `egm-design`] - Severity: Major (SY2-M6, DC2-N8)
*   **Affected Scope:** [Lines 455-459](../../../docs/designs/minimax-h3-skin-station.md#L455-L459)
*   **Discrepancy Description:** "UNKNOWN until the next call" omits that run2/run4 records keep no response body, so no $0 check exists.
*   **Rationale:** Missing fact.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid; checked.
*   ***Proposed Edit:***
    *   Location: "whether OpenRouter passes it through is UNKNOWN until the next call."
    *   Change: "run2 and run4 records keep no response body, so whether OpenRouter passes it through is settled only by Round 3's first call."

### [Issue 18] [`egm-structural`, `egm-design`] - Severity: Nit (ST2-14, DC2-N3)
*   **Affected Scope:** Lines 152-156, 492-496, 671-682
*   **Discrepancy Description:** pricing.json is the single owner, yet the guard uses 8000 tokens per reference and the estimate 5000; $1.83/M billed vs listed price; one crossing call.
*   **Rationale:** Two numbers, one owner.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Cheap and removes a contradiction.
*   ***Proposed Edit:***
    *   Location: Round 3, lines 680-682
    *   Change: "The plan estimate reads `tokensPerReference1024` (5000); the spend guard reads `tokensPerReference2048` (8000) as its worst case, $0.78 for the round, so it does not block a planned call. A call that crosses `maxUsd` mid-response is recorded and the next is not sent."

### [Issue 19] [`egm-style`, `egm-design`, `egm-structural`] - Severity: Nit (SY2-N items, DC2-N1, ST2-9, ST2-10, ST2-13)
*   **Affected Scope:** various
*   **Discrepancy Description:** "this session" (27); "pore-band" undefined; "half the time" = 2 of 4 (599); `SKIN_TONE_RGB` is a shader colour, not a target albedo; Q1-Q3 and Pricing are answered but sit under Open Questions; CUJ 3 has no When; broken wraps at 300-305, 327, 385.
*   **Rationale:** Small accuracy and layout defects.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Each is a one-line change.
*   ***Proposed Edit:***
    *   "this session, 2026-11-19" → "2026-11-19".
    *   G2b "pore-band" → "detail-band (1..4 texels)".
    *   Round 3 change 2: "as the model returned in 2 of 4 round-1 face candidates unasked".
    *   Step 1: "that token's RGB (the materializer's `SKIN_TONE_RGB`, the `SkinColor` input of MPFB's `MpfbSkinMasterColor` node, used here as the target albedo by assumption)".
    *   Open Questions: split into "Answered" (Q1, Q2, Pricing, Q3) and "Open" (Q4).
    *   CUJ 3: add "When: any live `generate` call".
    *   Re-wrap lines 300-305, 327, 385 to 80 columns.

### [Issue 20] [`egm-structural`] - Severity: Nit (ST2-15)
*   **Affected Scope:** Lines 27-31, 166
*   **Discrepancy Description:** Approvals attributed with no linkable record.
*   **Rationale:** Traceability.
*   ***AI Suggestion:*** DECLINE
*   ***Justification:*** Operator directions were given in chat; the design quotes them with dates. No linkable record exists to add.
*   ***Proposed Edit:*** none.

### [Issue 21] [`egm-style`, `egm-design`] - Severity: Nit (remaining SY2-N and DC2-N rows)
*   **Affected Scope:** various
*   **Discrepancy Description:** "cagematch" slang; change log in Status; defensive parentheticals 370, 385; v3 history at 350-357; "published mainline" label; "its prior supports" unsupported; `texelsPerOutputPx` names output but is per crop pixel; NFR historical estimate; key-stage wording 243 vs 787; Overview vs Current state.
*   **Rationale:** Wording.
*   ***AI Suggestion:*** DECLINE
*   ***Justification:*** "Cagematch" is defined in Terms and is repo vocabulary; renaming `texelsPerOutputPx` changes recorded run files; the rest are wording preferences with no reader impact.
*   ***Proposed Edit:*** none.
