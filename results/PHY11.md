# PHY11 — the person in the room does the movement the learner asked for

## What was built

1. **Client hand-over** (`packages/openclinxr/xr-station`): `sendDirectActorUtterance` now
   invokes a new optional `onMovementClip` dep exactly once per validated clip, handing over
   `{actorId, movementId, clip}` (`validateActorMovementResponse(...).clip`, flat xyz rotvecs
   at 30 fps). The movement summary gains `actorId` and `playback`
   (`playing|finished|replaced|refused`). `createDirectActorUtteranceSubmit` forwards the clip
   to an injected `playMovementClip` dep with a per-turn generation
   (`<stationRunId>#<scenarioId>#<turn>`, published via `setMovementGeneration`); a clip
   arriving after the run/scenario changed or after a newer turn is refused as
   `case_changed` and never reaches the player. The learner still sees no technical text.
2. **Movement player** (`packages/openclinxr/xr-humanoid-animation/src/actor-movement-player.ts`,
   new): at most one movement per actor. `stepActorMovementPlayer` runs in
   `animation-loop.ts` after every other body writer (mixer, resting pose, idle/role,
   seated/supine pose, locomotion drive, gaze/viseme, breathing, speech cue) and before
   skinning. Target per bone = the pose the loop produced that frame composed with the clip
   delta (`base * R(rotvec(t))`); for resting-pose actors the base is the saved resting local
   re-applied that frame, for standing actors it is that frame's mixer/idle/local pose —
   only clip bones are written, and a bone no writer touched reuses the previously captured
   base instead of compounding the delta. Time is the loop clock (`deltaSeconds` accumulated).
   Start/replacement/end are quaternion crossfades from the pose displayed at that moment
   (snapshotted at enqueue), adaptive duration (`maxAngleDeg/200`, min 0.3 s) plus a 5°/frame
   slew limiter, so no step exceeds 6° at 60 fps. While active the bones are claimed at
   weight 1 via `declareOwnedChains` (newly exported from `@openclinxr/xr-pose` together with
   `releaseOwnedChains`); released on finish. Orphan bones from a replaced clip fade back to
   the frame base. Walking refuses a not-yet-started movement (`walking`) and fades out a
   playing one. Wrong actor (`wrong_actor`), stale generation (`case_changed`), unknown bone
   (`unknown_bone:<name>`) and malformed clips (`invalid_clip`) write nothing and emit a
   `refused` evidence event; the default listener merges events into
   `window.__openClinXrActorMovement`, extended with `playing|finished|replaced|refused`.
   Verified against the real clinical-idle code: weight 1 skips claimed bones entirely,
   weight 0.5 slerps halfway to the idle target (new tests).
3. **Standing**: applied on the frame pose for clip bones only (unit test). Walking standing
   actors refuse with reason recorded (unit test).
4. **Point at the monitor** (`packages/openclinxr/rest/src/motion-service-port.ts` +
   one-line route wiring): `resolveActorMovement` accepts a `monitorTargetForPerson`
   resolver; the default reads the approved built bundle's served layout, finds the actor
   and the `bedside_monitor_equipment` entry, and decomposes the runtime actor→monitor
   vector into the person's GLB frame (seated/standing basis side/torso/facing; supine basis
   with head toward −X_glb, chest +Y_glb), passed to the service as `target_direction`.
   No monitor in the bundle → `monitor_unavailable`, service not called; no resolver at all
   keeps the previous `target_point_unavailable`.
5. **Fallback command** (`tools/openclinxr/motion-service/make_fallbacks.py`, new): one
   command — `python make_fallbacks.py <bundle-v1.json> <output-dir> [--movements a,b]
   [--seed N] [--steps N] [--stub]` — generates every offered movement per actor from their
   saved resting poses through the current engine and writes
   `<actor>__<posture>__<movement>.json` only when checks pass; failed clips are refused
   (nothing written, reason printed, exit 1 if anything was refused/skipped).
   point-at-monitor computes its direction from the bundle layout plan. `--stub` runs without
   models (tests). No clips committed.
6. **Collision-correction defect found by this proof** (`collision.py`): `correct_tracks`
   used an absolute 0.5 mm clearance bar. This patient's settled resting hands sit 4.1 mm
   into the pad, so no trial could ever "clear", the repair pass ratcheted every frame back
   to its predecessor, and every lying clip (even turn-head) came out all-zero yet passed
   checks. Correction is now baseline-relative (clearance bar = max(0.5 mm, rest depth),
   matching `check_tracks`' existing judgement). Regression test added.

`main.ts` stayed a thin caller: two folded lines (imports on an existing import line;
`playMovementClip`/`setMovementGeneration` deps on the existing `onMovement` line), line
count unchanged. Edits in the four CH1-sensitive files are small (routes +2 lines,
exam-request-detection untouched, direct-actor-turn +37/−5, direct-utterance-wiring +23/−1
including tests). Export ceilings raised deliberately (+2 xr-pose, +2 xr-humanoid-animation)
with justification comments in the ceiling test.

## Files

- `packages/openclinxr/xr-humanoid-animation/src/actor-movement-player.ts` (new)
- `packages/openclinxr/xr-humanoid-animation/src/animation-loop.ts`, `.../src/index.ts`
- `packages/openclinxr/xr-humanoid-animation/src/the-actor-movement-plays-in-the-loop.test.ts` (new)
- `packages/openclinxr/xr-humanoid-animation/src/the-head-movement-plays-and-finishes.test.ts` (new)
- `packages/openclinxr/xr-pose/src/index.ts` (export declare/releaseOwnedChains)
- `packages/openclinxr/xr-station/src/actor-movement.ts`, `direct-actor-turn.ts`,
  `direct-utterance-wiring.ts` (+ tests in the latter two)
- `packages/openclinxr/rest/src/motion-service-port.ts` (+ test), `routes/encounter-session-routes.ts`
- `packages/openclinxr-verification/architecture-rules/.../package-export-surface-stays-within-its-ceiling.test.ts` (ceilings)
- `tools/openclinxr/motion-service/make_fallbacks.py` (new), `test_make_fallbacks.py` (new), `collision.py`
- `apps/ui-xr/src/main.ts` (2 folded lines, net 0)

## Tests (each new test fails on the pre-PHY11 code: the symbols/hand-over do not exist there)

Commands (all through heavy-slot):

- `pnpm --filter @openclinxr/xr-humanoid-animation exec vitest run src/the-actor-movement-plays-in-the-loop.test.ts src/the-head-movement-plays-and-finishes.test.ts`
  → 10 passed. Covers: lying + seated + standing through the real loop; other bones equal a
  no-movement control within 1e-6; no step > 6°/frame at 60 fps at start, replacement and
  end; replacement emits `replaced` and starts from the displayed pose; walking refuses;
  wrong actor / stale generation / unknown bone write nothing; clinical idle weight 1 skips
  and weight 0.5 slerps halfway (real idle code); head-bone clip finishes.
- `pnpm --filter @openclinxr/xr-humanoid-animation test` → 48 files, 239 tests passed.
- `pnpm --filter @openclinxr/xr-station test` → 89 passed (incl. hand-over + case_changed tests).
- `pnpm --filter @openclinxr/rest test` → 351 passed (incl. monitor-target tests).
- `pnpm --filter @openclinxr/xr-pose test` → 88 passed + 1 expected fail (pre-existing).
- Typechecks: xr-humanoid-animation, xr-pose, xr-station, rest — clean.
- Architecture ceiling test → 5 passed; ui-xr main.ts line fence → 9 passed.
- Python: `test_make_fallbacks.py` 7 passed (incl. rest-penetration regression),
  `test_motion_phy8.py` 19 passed, `test_motion_service.py` 30 passed.
- Biome lint on new/changed TS files: clean.

Note: the first full rest run failed 9 route tests in this worktree because several
packages' `dist/` were stale (pre-existing in this worktree, reproduced with my changes
stashed); after `pnpm --filter @openclinxr/rest build` the suite passes 351/351.

## Proof in the real app

Setup (store-side, in `phy11-work/`): API on 3441 with
`OPENCLINXR_RECIPE_RUNS_DIR=phy9-work/runs`, `OPENCLINXR_MOTION_SERVICE_URL=http://127.0.0.1:18817`,
`OPENCLINXR_MOTION_FALLBACK_DIR=phy11-work/fallbacks`; ui-xr vite on 5531; real motion service
on 18817 (local models, nothing downloaded). Case: the PHY9 phase-1 approved bundle
(identity `9b84e3…`, patient supine on bed, relative seated, bedside monitor in layout),
re-saved and re-approved in the fresh memory API (scenario identity reproduced `5abd3d5e`).
The working bundle/pose files swapped in for approval were restored afterwards.
Fallback set pre-generated with the current service (`make_fallbacks.py`, real models):
11 of 12 written; patient wave needed seed 7 (seed 42 failed step_change), patient
raise-right seed 42 passed checks but is a heavily corrected small clip (see below).
Browser: headed Chromium (headless SwiftShader here runs ~3 fps and timer throttling
stretches the client's 500 ms poll to ~60 s, so every clip went "late"; headed runs ~50 fps).
Pictures are gated on `viseme_sil` (speech epoch absent or viseme `sil`) and taken from
side cameras derived from the layout supports.

Measured in play (recorder sampling bone world positions + support-surface clearance at
10 Hz in-page) against the captured clip's own FK travel (service `rig.py`, offline):

| ask | served | clip peak travel | in-play travel | lowest hand clearance | playback |
|---|---|---|---|---|---|
| patient raise right arm | fallback | 0.0798 m (frame 13) | 0.0704 m | 0.0345 m above bed | finished |
| patient raise left arm | live | 0.7692 m (49) | 0.7667 m | 0.0627 m | finished |
| patient wave | fallback | 0.6894 m (31) | 0.6859 m | 0.0550 m | finished |
| patient turn head | live | 0.0119 m head pos. (27) | 0.0225 m | 0.0835 m | finished |
| patient deep breath | fallback | 0.1121 m (47) | 0.1049 m | 0.0858 m | finished |
| patient point at monitor | live | 0.9269 m (26) | 0.9246 m | 0.0669 m | finished |
| relative raise right arm | live | 0.4685 m (33) | 0.4688 m | 0.6462 m | finished |

Turn-head is rotation: head-bone position travel is inherently ~1 cm for a ±45° yaw about
the neck axis (clip FK agrees: 0.0119 m); in-play 0.0225 m includes breathing/gaze base
motion. Deep-breath head travel matches its clip (0.1121 vs 0.1049 m).

What I saw in the pictures (no quality verdict): patient-raise-left-peak shows the lying
patient with the left arm raised vertical beside the head, hand open. patient-wave-peak
shows the right arm raised high beside the head. patient-point-monitor-peak shows the right
arm extended up-forward with the index extended, head turned toward the arm; the monitor
itself is out of frame (side camera at the head end, monitor beyond the foot end).
relative-raise-right-peak shows the seated relative with the right arm extended forward at
shoulder height. Before/after frames show arms at rest at the sides. One dialogue line
during point-at-monitor said the patient could not point while the body did point — the
spoken reply is generated in parallel and does not know the movement outcome; noted, not
changed here (no technical text reaches the learner).

Routing questions (clicked the text box with each person in view):
- Relative in view, "Phy9 Relative, how are you feeling today?" → answered by the relative
  (speech epoch actorId = relative_lay2_0; dialogue: "I'm feeling a bit anxious…").
- Patient in view, same question → answered by the patient (epoch actorId =
  patient_g1_proof_v1; dialogue: "I'm feeling okay today, thanks…").

Evidence files: `/Volumes/files/openclinxr-assets/store/cleanup-2026-12-19/phy11/`
(measure.json, clip-travel.json, 23 PNGs), scripts/logs in `phy11-work/`.

## What failed during the proof (and what was done)

- Headless Chromium: clips went "late" (6 s client budget) because timer throttling stretched
  the 500 ms poll sleep; initial runs also hit stale `dist/` builds in this worktree.
  Resolved by headed Chromium + a full `packages:build:affected`; no product change.
- Lying-patient clips came back all-zero from the service (collision correction flattened
  them against the resting 4.1 mm pad penetration — see defect above). Fixed in
  `collision.py`, regenerated fallbacks, restarted the service.
- Turn-head/deep-breath playback stuck in "playing" in the app: the fade-out reach
  tolerance (1e-6°) was below slerp's near-parallel float error when the out-snapshot
  already equalled the base. Fixed (write base directly at u=1, tolerance 1e-3°) and bone
  object references deduped (25 refs to one bone). Final run finishes all movements.
- Patient raise-right: seeds 7 and 123 fail step/step_change checks in the service; the
  passing seed-42 clip is heavily corrected (0.08 m FK travel vs 0.77 m for the left arm).
  The player faithfully plays what is served (in-play 0.0704 m ≈ clip 0.0798 m); the small
  right-arm clip is a service generation result, not a playback loss — left as measured.
- Point-at-monitor initially refused `target_not_reached`/`wrist_limit` under the old
  correction; after the baseline fix the live clip aims with the service's own residual
  check passing (fallback file residual 1.96°, reachable) and the live ask played 0.9246 m.

## What is not tested

- Standing-person playback in the real app (no standing actor in this bundle; covered by
  unit tests through the real loop, incl. walking refusal).
- Replacement and wrong-person/late/unknown-bone refusals in the real app (unit-tested;
  the app proof only exercised the happy paths plus routing).
- Live point-at-monitor aim angle in degrees in the app (service-side check passed the
  clip; the exact residual is in the fallback file only, 1.96°).
- Quest/headset rendering, and any clinical-validity claim.
- `make_fallbacks.py` against a bundle whose actors have no layout plan with a monitor
  (point-at-monitor restricts to `monitor_unavailable` skip — covered by unit test).

PHY11_DONE
