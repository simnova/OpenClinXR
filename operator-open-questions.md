# Operator Open Questions

This file tracks non-blocking operator questions that need a better answer after more evidence. Blockers that require operator action stay in `operator-steering-needed-questions.md`.

## 2026-08-10 MPFB2 is GPL-3 and D11 makes it first-class — licence posture unresolved (non-blocking)

**Recommended default if silent: keep using MPFB2 at authoring time only, and treat its output
assets as ours, while NOT shipping or linking any MPFB2 code.** That is what the pipeline does
today and nothing has to change for it to continue.

**The tension, stated plainly.** Project constraints say no AGPL/copyleft dependencies. The
Strategy section has recorded MPFB2 as GPL-3 and "deferred by operator decision" since #131.
Operator directive D11 (2026-08-08) then made MPFB **first-class alongside Anny, split by job**,
and two slices have since landed on it: #263 cast an MPFB2 humanoid into a station, #222 gave it
the Anny rail's scalp-hair region. So the rail is in use while the licence note still says
deferred.

**Why I think the default is defensible but will not decide it.** MPFB2 runs as a Blender addon
during asset generation; no MPFB2 code is imported by `apps/**` or `packages/**` and none is
shipped to a learner. The generated GLBs derive from MakeHuman-lineage basemesh and CC-BY
wardrobe assets, whose own licences are tracked separately in the provenance chain
(`licenseToken`, `licenseSource`). Whether GPL-3 reaches through a Blender addon to the geometry
it emits is a legal judgement, not a technical one, and it is not mine to make.

**What would change if the answer is "no":** the hm08 body rail, the MakeClothes wardrobe path,
#272, #275 and #276 all rest on it. That is most of the current clothing and body-generation
direction, so an answer either way is worth having before more slices land on the rail.

**Nothing is blocked today.** Recording it so the decision is explicit rather than accumulated.

## 2026-08-03 BVH→Anny locomotion retarget hardening (non-blocking)

Context: `tools/openclinxr/asset-pipeline/anny/apply_bvh_to_anny_full.py` hardened with fail-loud diagnostics + gates (`asset:bvh-retarget:smoke` / `:lab-smoke`). Three open product questions:

| # | Question | Recommended default |
|---|----------|---------------------|
| 1 | **Seated exam body vs walking motion.** The base mesh is `seated-adult-bod`; locomotion (walk/run) is retarget-validation, not an obvious clinical need. Where (if anywhere) does a *walking* patient belong in the Step 2 CS station flow? | Do **not** auto-wire a walking patient into a seated station. Ship the capability + clean asset; product owner decides placement. Locomotion stays lab/validation until a station needs it. |
| 2 | **License for the shippable clip.** MB-Lab walk/run is the highest-quality result but **AGPL** (local-validation only). CMU (`cmu_07_01_walk`) is license-clean (free-all-uses) and now passes all safety gates (explode ~1.0, torso pitch ~10°, 0 unweighted). | For any product-facing locomotion, use **CMU** (license-clean). Keep MB-Lab as the local quality reference only. |
| 3 | **CMU arm over-swing (cosmetic).** CMU torso is at parity with MB-Lab (measured back-pitch 13.7° max vs 10.2°), but CMU upper-arm delta reaches ~96° (arms swing up higher than natural). Not gated (cosmetic); MB-Lab arms are more natural. | Acceptable for validation now. Before product ship, tune CMU arm mapping (upperarm delta clamp / rest-axis) to MB-Lab-like swing. Tracked follow-on. |

- Guards: `pnpm asset:bvh-retarget:smoke` (bake + diagnostics + `--assert-deterministic` + `--product` license gate) and `pnpm asset:bvh-retarget:lab-smoke` (three.js explode/motion/torso-pitch). Both green 2026-08-03.

## 2026-08-02 arena-physics realbind epic (ACTIVE — BOD pivot)

**Supersedes** prior “post-epic defer WASM/UI-XR” defaults. BOD 2026-08-02 incorporated Desktop `Xxxyyy-arena.md.md` → epic `arena-physics-clinical-touch-realbind-v1` + brief `docs/openclinxr/arena-physics-clinical-touch-realbind-2026-08-02.md`. Residual product lane was empty; explicit queue pivot (not silent preemption).

| Id | Decision | Frozen (epic OD) |
|----|----------|------------------|
| OD-1 | Required real engine | **Rapier** (`@dimforge/rapier3d` deterministic) |
| OD-2 | `bodyMechanics` home | Extend canonical phenotype type at real def site, additive+optional |
| OD-3 | Cross-platform C5 | **`determinismScope: "local"`** accepted |
| OD-4 | Immersive/headset physics | R7 operator-gated; desktop/`foreground_ready` suffices for DoD |
| OD-5 | Per-slice thrash | **90 min** agentic → escalate, never abandon objective |

Still non-blocking (unchanged from v1):

| # | Question | Recommended default |
|---|----------|---------------------|
| 3 | IWSDK MCP config location? | Arena-scoped optional; InputLog remains replay SSOT (MADR 0029). |
| 4 | Fixed step 60 Hz vs 72 Hz? | **60 Hz** |
| 5 | Capture tool `capture=` for physics visuals? | Extend enum only if R3/R4 needs it; keep existing modes byte-identical. |
| 8 | Website / skeptic marketing of physics? | **No** until dual visible evidence + skeptic sign-off on realbind close. |

- Current answer (2026-08-02 autonomous close path): R1–R5 delivered (real Rapier + factory + UI-XR bind + measured metrics + arena cagematch). R6 successor MADR records PROVEN under local determinism; **all production/Quest/clinical/scoring gates remain false** until a human flips the named gate.
- **R7 (OD-4) pre-declared deferral:** immersive/headset physics re-run is **not required for epic DoD**. Desktop/`foreground_ready` evidence suffices. Re-open R7 only with operator headset + explicit queue pivot. Recorded 2026-08-02 fully-autonomous close.
- Recommended default: after R6+R7 deferral, epic complete; product Next may return to non-physics backlog without garment thrash.

## 2026-06-07 garment-hint-v1 aborted per anti-toil gate

Garment-source-geometry-hint-v1 path is **aborted** after skeptic review (subagent 019ea136). Third consecutive zero-visible-delta model-adjacent slice triggered the anti-toil gate. Verdict: 48-face rigid cylindrical tube, sub-pixel at 3.4m viewer distance, no vertex weights (rigid parent), Q1 violation (no sleeve geometry despite `short_sleeve_exam_tshirt` phenotype). **Recommended next: embed-real-garment-region-from-phenotype** — expand `apply_role_clothing_material_regions` to read `phenotype.garmentLayers` and produce weighted torso+shoulder+upper-arm sleeve geometry. The hint-only comparator paths in `main.ts` and tests should be cleaned up as part of this pivot.

- Current answer: Abort hint path. Pivot to real garment region from case phenotype.
- Recommended default: Worker 10/11 `embed-real-garment-region-from-phenotype` via asset-pipeline-lead (general-purpose), then xr-systems-architect cleans up UI-XR bind, then skeptic reviews visible delta.

## 2026-06-06 StableGen/ComfyUI skin cagematch boundary (unchanged)

## 2026-06-04 Local exam Mongo-memory boot profile boundary (unchanged)

## Quest foreground performance capture blocked (unchanged)

## 2026-06-05 Anny local package/source manifest (unchanged)

## 2026-08-21 — Mesh2Motion + Animato evaluation (operator brief; recorded, NOT approved scope)

Operator supplied a full evaluation package: Mesh2Motion as a **static CC0 clip library**, Animato
(`github.com/otdnnc/Animato`, MIT) as **on-demand clinical motion generation** — an LLM writes one
short `bpy` script per animation, headless Blender bakes it into an already-rigged actor. Framed as
complementary, not competing.

**RECORDED AS-IS. Three collisions with measurements already on disk — resolve before any slice.**

1. **The brief's "primary topology: Anny (~163-bone)" is STALE.** Measured 2026-08-21 via
   `resolveScenarioActorCast` over `listShippedCastScenarioIds`: **39 of 39 cast slots resolve to
   `mpfb-`**, zero Anny slots reach a learner; Anny retirement is #478. So every retarget target in
   the brief is **137 joints, not ~163**, and §4.1 step 2 must be re-read accordingly.

2. **Mesh2Motion is already adjudicated, and the trap is named.** #545 `reject_measured` it as a
   RIGGER (browser Vite app, no CLI bin; its `mesh2motion.json` map hits 0/53 on MPFB2 native names).
   The CLIP LIBRARY is the salvage and its licence is **CC0 VERIFIED** (local clone carries
   `LICENSE-MIT.MD` + `LICENSE-CC0.MD`; 87 + 75 human clips). Its skeleton is **66-joint
   Mixamo-adjacent** (`spine_01..03`, `thigh_l`), so the work is a **NEW 66→137 SOURCE map**, NOT keys
   added to `mpfb2-default-no-toes.json` — which never sees those names. That mistake is the
   superagent's explicitly predicted next error, recorded 2026-08-21 in PROJECT_STATUS.
   Lying-adjacent clips `Sleeping`, `LayToIdle`, `Rest Pose` are VERIFIED present; whether `Sleeping`
   is back-flat or side-sleep is **NOT GRADED**.

3. **Animato collides with D1 and D9 and the collision is unresolved.** D1: "wire proven tools, never
   hand-author... not a handful of LLMs toiling in non-deterministic ways building things in the
   factory." D9: "dark software factory with minimal LLM involvement... LLMs can only be used in the
   final product for narrow purposes (e.g. dynamic dialogue generation)." Animato's core mechanism is
   an LLM authoring bespoke `bpy` per animation.
   The defensible reading: it is BUILD-TIME, the runtime artifact is a baked deterministic GLB, and an
   exam still runs with no LLM in the path — which is what D9 actually protects. The hostile reading:
   non-deterministic per-animation authoring is precisely D1's anti-pattern, and the same clip is not
   reproducible from the same input.
   **A resolution that would satisfy both, if approved:** treat the generated `bpy` script as the
   deliverable rather than the animation — generate once, review, COMMIT THE SCRIPT, and re-run it
   deterministically thereafter. The LLM then authors a tool once instead of toiling per asset, the
   manifest records generator + prompt + script hash, and re-baking is reproducible.

**Not started. No slice opened. Requires operator or superagent approval on point 3 before any work.**

### RULING 2026-08-21 (superagent) — Animato REFUSED; Mesh2Motion is ONE clip, not a library

**Animato: refused as a factory station.** The committed-script resolution I proposed was attacked and
does not survive: freezing script N does not change the station, because clip N+1 is another inference.
Recorded in `docs/openclinxr/third-party-asset-licence-ledger.md`. Not gated behind anything — refused.

**Mesh2Motion: the sequence is ONE clip, and the inventory is the trap.** Mapping 87+75 clips before
anything reaches the mixer is the same inventory-ahead-of-consumer error that closed F3. The honest
next motion slice, after the F1/F2 lane clears:

1. **I grade `Sleeping` myself** — back-flat vs side-sleep is currently NOT GRADED, and it decides
   whether the clip is the pose the mixer should play at all.
2. If it is: plant **one** clip + a **66→137 SOURCE map** + `motion_bind` + a mixer name, proven by
   `bonesDriven` on the 137-bone rig — not by key count, and not by clip count.

No Mixamo target swap. No NC datasets. No LLM-authored `bpy`.

**Predicted error, recorded so it binds:** writing a complete 66→137 table for the whole library before
`openclinxr_retarget_*` appears in the mixer, or running Animato "just to see" and treating a baked GLB
as a factory win.

<!-- CI-CLOSURE-20261023-FINAL -->
**2026-10-25 | Citation recovery verified at e8b2ceeda7 | No push or approval pending.**
Six genuinely missing original stop GLBs recovered from existing unreachable Git blobs, bound to full SHA256 in unchanged graft reports. Original83 missing inventory becomes77; original stop motion FAIL remains unchanged. Five complete historical camera metadata objects reconstructed from13 agreeing embedded report objects, explicitly not original serialized bytes or fresh captures.26 other authenticated artifacts and one mocked-cache test repair committed with actual Muse contributors and normal hooks.
Fresh HEAD citation guard RED193 (prior snapshot232), zero added regressions/stale baseline entries. Latest affected5tests/types/architecture/docs/policy/licenses and normal hooks pass. Whole CI remains red; no rerun aggregate inferred from old full-root473. Asset placement/visual acceptance, rejected gait and OB lineage remain within existing ownership.
Archive1455 hashes verified;23 genuine controls and other-owner work preserved.893/893 stored-tree-named GLB objects checked with no further full-hash originals; remaining77 need additional original sources or separately scoped, honestly labeled reconstructions. Resume /Users/patrick/.codex/benchmarks/ci-closure-20261020-2vs59s7u/rest-20261021/ph604-citation-recovery-checkpoint/current.json. No source freeze, no push, no baseline/gate waiver.

**2026-10-25 routing approval:** Patrick explicitly allows selecting eligible CI cleanup cards for Muse before unrelated hair work during this run, while priorities and maxInFlight5/maxIntegrating3 stay unchanged. Approval does not waive readiness, dependencies, scope, leases or verification. Saved ph308 two-file security card tsk_89dcedff5416fd55 remains historical/blocked; broader successor tsk_6f2f06eefb0e7fe3 is DONE/Landed at f463489e9618b17d249dd00ba002e1176d2781f5, verified ancestor of current Main. Do not reapply the obsolete proposal. Scoped board snapshot605 has38 ready hair/teeth research cards and zero eligible CI cleanup cards; no unrelated card claimed, reprioritized or dispatched. Existing193 citation regressions/77 missing originals remain; this approval alone creates no new recovery or green-CI claim. Proof: /Users/patrick/.codex/benchmarks/ci-closure-20261020-2vs59s7u/rest-20261021/ph605-ci-card-selection/proof.json.
<!-- CI-CLOSURE-20261023-FINAL:END -->

**2026-11-22 | minimax-skin-station 18a | Download the Vitruvian Project CC0 pack? ANSWERED 2026-11-22: yes; fetched.**
Item 18a stages Vitruvian skins into the base-skin library; the pack is not on this machine. Source: github.com/WithinAmnesia/Vitruvian-Project at c036e537 (CC0-1.0; the repo's vitruvian_dark gate already cites it), Face/Body BaseColor EXRs plus the mesh for a UV transfer to hm08, several hundred MB. Target: .openclinxr-local/provider-cache/skin-base/vitruvian/ with PROVENANCE.json. Lane continues on crease_clean meanwhile.

**2026-11-22 | minimax-skin-station 18a | Vitruvian mesh download? ANSWERED 2026-11-22: yes; fetched.**
The approved GitHub download holds textures only (4K BaseColor staged, 292 MB, CC0). Its UVs do not match the CC0 Antonia mesh (`provider-cache/skin-base/vitruvian/probe/face-uv.png`). Moving the maps onto hm08 needs the Vitruvian mesh, published only on the author's Google Drive folder and itch.io (links in the repo README). Approve fetching the mesh (.blend/.fbx) from one of those?

**2026-11-22 | minimax-skin-station 17q | Age-line source for older phenotypes: buy a scan, or allow a non-commercial one for tests?**
Robert (52) shows no crow's feet or forehead lines. The Vitruvian scan has none to amplify, and lines differenced from the MakeHuman CC0 aged skins read as cracks or smudges at every graded setting (evidence 'Age lines for older phenotypes (item 17p, not adopted)'). A search found no CC0/CC-BY older-subject head scan with a normal map. Options: (a) buy an older-male retopologised scan with normal map (3D Scan Store / Deep3DStudio "european male 70s head scan 008", royalty-free, paid); (b) use the free Ten24 / 3D Scan Store head for internal tests only (licence: personal/non-commercial, internal tests allowed), never shipped; (c) leave older phenotypes without age lines. Lane continues on other items meanwhile.

**2026-11-22 | minimax-skin-station 18b-18e | Commit the uncommitted skin-station work in this worktree? ANSWERED 2026-11-22: yes; committed on claude/minimax-skin-station.**
Everything since c7a68f2fd (t9h) is uncommitted in `.claude/worktrees/minimax-skin-station` (branch claude/minimax-skin-station): chain ops, replay.py (27/27 replays ok, 557 s), and today's base-pick rule, Vitruvian lip-corner refill, `vermilion_prior.py`, `lip_detail --vermilion`, `render_skin --ear-sss-mfp` (evidence 'Vitruvian base for the spouse (items 18b-18e)'). Since 2026-11-22 also item 17u: `side_lowband.py`, Robert `chain-a8` (vh-a8), Tara `chain-t22q` (t22q); replays 29/29 ok (470.8 s), evidence 'Pale side-of-head strip (item 17u)'. Architecture tests 6 OK, docs:drift-check passes. Commit in this worktree as one or several commits?
