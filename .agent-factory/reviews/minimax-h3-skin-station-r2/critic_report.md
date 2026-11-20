# EGM round 2, Stage 7: Critic Review (round 1)

Target: `docs/designs/minimax-h3-skin-station.md` FeatureRange 1..812 (v5, after Stage 5/6 resolution).
Status: all three reviewers completed (egm-design arrived after the handoff was written). Not yet resolved.

## egm-structural: no Blocker, 7 Major, 7 Nit

| id | sev | lines | finding | fix |
|---|---|---|---|---|
| ST2-1 | Major | 702-775 | Alternatives 4, 6, 8 use "Status" instead of "Reason for Rejection"; no reason why paid Round 3 runs before $0 Alternative 8; Alt 6 has no trade-off | same three fields on every alternative plus Fallback/Status; state the ordering |
| ST2-2 | Major | 507-586 | Closed Route D (72 lines, steering quote, implemented log) and effectively dropped Route B still in Technical Plan; heading "cagematch A vs B" presents it as live | move D and B to Alternatives with measured reasons; keep only what replay needs |
| ST2-3 | Major | 424-505 | Records missing `grade/`, `turnaround/turnaround-pick.json`, `uv-parity.json`, `replay/`, Route D outputs; `gates.json` lacks `detailGain`, `rewrite`; argv has no Round 3 arm/rotate/deface/drop-guide flags; CUJ 1 omits `control/` | update run tree, schema, argv |
| ST2-4 | Major | 105-109, 638-661 | G3 says three gates; Round 3 adds detail gain and grade; G2b defined by pointing into the unrun Round 3 section; "Control for both" unnumbered | align G3; define G2b measure in Goals or step 5; number or fold the control bullet into G4 |
| ST2-5 | Major | 7, 60-62, 388, 515, 588, 686-692 | "round" means EGM round, generation round, route D round; "refined in round 2" refers to no existing round | Terms entry mapping round labels to runs, or rename |
| ST2-6 | Major | 777-788 | Risks omit retention of uploaded references, prompt-enhancer rewrite, 4096² memory/runtime, no seed (live calls not reproducible); toolchain row forward-references P2 | add rows; define P2 inline |
| ST2-7 | Major | 805-811, 742-775, 327 | TEXTure, SyncMVD, Paint3D, FlashTex, RGB-X, Marigold-IID, USC microgeometry, MiniMax image guide not linked; access dates missing on 808-811; bare URLs | add sources with access dates (research/INDEX.md), one link style |
| ST2-8 | Major | 4-6 | Status links review.md as resolutions record; it has no round-2 section; round-1 rows CD-M1, CD-M14 (index.ts), DC14 (4K), IR1 (clothed top) now contradicted | add round-2 resolutions to review.md, mark superseded rows |
| ST2-9 | Nit | 143-166 | Only Q4 open; Q1-Q3 and Pricing belong under Resolved/Measurements | |
| ST2-10 | Nit | 194-200 | CUJ 3 lacks When | |
| ST2-11 | Nit | 507-513 | Routes A/B defined after first use | move to Terms |
| ST2-12 | Nit | 63, 327, 584-585 | "round-evidence doc" vs "rounds doc"; section pointers unlinked; "(memory: round-evidence doc)" unclear | |
| ST2-13 | Nit | 300, 304, 327, 379, 385, 502 | long lines; broken wraps | |
| ST2-14 | Nit | 492-496 vs 671-682 | pricing.json single owner vs guard 8000 / estimate 5000 | name the key each reads |
| ST2-15 | Nit | 27-31, 166 | approvals attributed with no linkable record | |

## egm-style: no Blocker, 8 Major, 14 Nit

| id | sev | lines | finding | fix |
|---|---|---|---|---|
| SY2-M1 | Major | 82-83, 724, 783 | Problem section presents guide + N candidates as fixes; round 1 shows they failed (ECC cap 37/40, guide painted in 4/8 faces) | present as hypotheses round 1 tested; drop "guide outlines" from Risks invented-features row |
| SY2-M2 | Major | 4, 7-9, 56, 60-62, 388, 515, 552, 588, 686 | "round" overloaded; "refined in round 2" undefined; "round D1" collides with step D1 | separate names / key generation rounds to run ids (same as ST2-5) |
| SY2-M3 | Major | 3, 41-42, 166, 507 | "Author" is both human (line 3) and agent (Terms); route decision attributed to agent | rename agent role; attribute decisions to operator/orchestrator; line 166 stale |
| SY2-M4 | Major | 136 | "licence excludes US use" unsupported; contradicts Q4 UNKNOWN | cite clause or use the 138 GB / datacentre GPU reason |
| SY2-M5 | Major | 348-349 | invention gate claimed to pass pores and catch features; it also counts hand veins/creases | limit claim to the synthetic lip known-bad; note hand anatomy trips it |
| SY2-M6 | Major | 455-459 vs 658-661 | `revisedPrompts` "UNKNOWN until next call": state that run2/run4 records do not keep response text (orchestrator checked: they don't), so no $0 check exists | state it |
| SY2-M7 | Major | 515-586 | Route D history still in design body | relocate to round-evidence; Non-Goal exception scoped to replaying run4 (same as ST2-2) |
| SY2-M8 | Major | 103-104 | "Control for both" uses "control" for a determinism check | rename or drop (G4 covers it) |
| SY2-N1..N14 | Nit | various | change log in Status; "this session"; "cagematch" slang; "pore-band" undefined and two bands called "detail"; G5 vs Round 3 arms; "the prompts say so" vague; "(memory: ...)" cryptic; v3 history and missing verb at 350-357; defensive parentheticals 370, 385; "rounds doc" / undefined "handoff ... C2"; portrait rule named two ways (321 vs 555); "half the time" = 2 of 4; margins 1.59 and 2.38; "Open for review" outside Open Questions, "published mainline" label, invention count claim at 757, "its prior supports" unsupported, 767 phrasing, P2 forward ref, key-stage wording 243 vs 787, CUJ 1 omits control/, NFR historical estimate, $1.83/M billed vs $1.50/M listed | see style report in session transcript; apply in resolve |

Context-file note: review.md CD-M1 / CD-M14 (index.ts) are stale against the design (same as ST2-8).

## egm-design: no Blocker, 9 Major, 8 Nit

| id | sev | lines | finding | fix |
|---|---|---|---|---|
| DC2-M1 | Major | 105-107 vs 328-344 | G3 says all gates read the albedo band; registration reads 4..64/32-texel blur, leak reads 12..64 (discarded); shading at sigma<12 (crease, nostril, lid, 3D nose) unchecked | correct G3 or add a detail-band leak measure with a sigma<12 shading known-bad |
| DC2-M2 | Major | 337-339 | leak proxy assumes the render rig's key light; H3 front-lights (n.z not covered) | light-direction-free fit (first-order SH of normal, gate on R^2); known-bad with random light |
| DC2-M3 | Major | 330-336, 365-375, 641-644 | ECC failed 37/40 but every pick is warped "by its recorded ECC matrix"; warp on failure undefined; only kept unit is in that class; cause of 37/40 unexplained (aspect stretch vs +-10% singular bound? 3.9x upsample?) | define failure warp (identity, recorded); diagnose 37/40 offline before spend |
| DC2-M4 | Major | 98-102, 645-657 | detail gain passes all 52 H3 candidates (2.5..8.0 vs 0.96..1.51): only rejects an unedited return; base is 2x Lanczos upsample so any noise raises it; passing picks had the lowest gains; G2b decided by an unwritten grade | written grade rubric; upper bound or "excess detail" known-bad (base + matched noise); consider degradation-consistency |
| DC2-M5 | Major | 98-99, 302-304, 381-382, 648 | 1..4-texel band = 0.5-2.2 mm on forearm, coarser than pores; rewards crinkle-scale structure | define G2b band in mm per unit; state what each region's texel density can hold |
| DC2-M6 | Major | 622-636, 658-692 | n=4 per arm, no seed: expected 0.2 passes per arm at round-1 rate; factor comparisons are noise; P(0 of 16 face) ~0.44 at 5%; one lucky pass sets defaults; enhancer-dropped clauses exempt arms from stop rule though enhancement is always on | raise n or call it a single screen; count dropped-clause arms as failures; require k passes before adopting defaults |
| DC2-M7 | Major | 726-733, 663-690 | Alternative 4 is the last fallback, never checked offline; LAYERED bake to GLB unverified ("mostly unsuitable for animation"); G2b defined via H3 pick so Alt 4 cannot meet it | source-agnostic G2b; add Alt 4 bake-and-measure to $0 pre-spend; concrete reason for Alt 4 |
| DC2-M8 | Major | 702-775 | no alternative for a different hosted model with masked edits and seed | add it; reject citing operator direction 2026-11-19 or rank it |
| DC2-M9 | Major | 777-788 | Risks miss enhancer rewrite, no seed, upload retention (`data_collection: "deny"`, `zdr` not sent), cross-platform replay byte-identity (arm64 vs x86) | add rows; state G4 scope (same machine or CI); send `data_collection: "deny"` |
| DC2-N1..N8 | Nit | various | `SKIN_TONE_RGB` may be a tint multiplier not target albedo; G2a true by construction (label as regression check); $1.83 vs $1.50/M, 5000 vs 8000 tokens, crossing call; `texelsPerOutputPx` names output but is per crop pixel; Alt 6 missing from fallback order; Route D still callable live; US-licence claim unsourced, Q4 not enforced at plan time; portrait-stage key wording, Overview vs Current state, revisedPrompts in run4 records | apply in resolve |

Overlaps: DC2-N5 = ST2-4; DC2-N7 = SY2-M4; DC2-M9 ~ ST2-6; DC2-N6 ~ ST2-2/SY2-M7; DC2-N8 = SY2-M6.
