# 0068 — local text-to-motion model as a Mac runtime service

- Status: **accepted**
- Date: 2026-12-26
- Deciders: operator approval 2026-12-26 (local text-to-motion model as a Mac runtime service)
- Known-good inputs: `tools/openclinxr/motion-service` (loopback HTTP service, `server.py` / `engine.py`), motion-service movement list `movements.json`, PHY7/PHY8 measured clip results, licence ledger rows 55–58 in `docs/openclinxr/third-party-asset-licence-ledger.md`

## Context

Exam requests in a learner's free sentence ("can you raise your right arm?")
need a movement for the addressed person. The calculated/keyed tracks are
produced by a local text-to-motion model (Kimodo-SOMA-RP-v1.2 with a
Qwen3 text-encoder adapter) running as a separate service on the Mac.
Before this decision, models were build-time tooling only and no model sat
in the production path; this decision is the recorded exception for that
one local service.

## Decision

Approve the local text-to-motion model as a Mac runtime service, reached
from the API only through the motion port in `@openclinxr/rest`. The
exception is bounded:

- **Loopback only.** The service binds loopback and refuses non-loopback
  hosts at startup; the API accepts `OPENCLINXR_MOTION_SERVICE_URL` values
  on loopback addresses only. No cloud or paid service is involved.
- **Off by default.** With the environment variable absent, no motion is
  requested and actor replies are exactly as before.
- **Checked answers only.** A live clip reaches a learner only when the
  service reports it passed its own checks (`checks.passed`) and the API
  re-validates shape and size (1 MB max, bounded bones/frames, finite
  values). The spoken reply never waits for the movement: the response
  carries the movement id and a pending reference, and the client fetches
  and checks the clip afterwards.
- **Saved clips as fallback.** When the live answer is late, fails its
  checks, or the service is unreachable, a previously saved clip for that
  person may be served instead; otherwise no movement is sent and the
  reason is recorded. Fallback is never silent substitution in the other
  direction: state is reported as `live`, `fallback`, or `none`.
- **No clinical judgement.** Detection is a deterministic phrase table.
  Nothing here scores, diagnoses, or decides fitness to move; a case that
  forbids a movement needs an authored field that does not exist yet and
  must not be invented by the detector.
- **Licences (ledger rows 55–58).** `nvidia/Kimodo-SOMA-RP-v1.2` (NVIDIA
  Open Model License; outputs covered by its Section 2.4 statement),
  `ubaada/kimodo-qwen3-0.6b-adapter` (Apache-2.0 as declared), `Qwen/Qwen3-Embedding-0.6B`
  (Apache-2.0 as declared), and `ch1ppyone/kimodo-mlx` v0.3.0 code (MIT AND
  Apache-2.0). Weights stay outside the repo and are not redistributed;
  only generated tracks leave the machine.

## Verification (2026-12-26)

- Detection table test (74 sentences, half non-requests) in
  `packages/openclinxr/rest/src/exam-request-detection.test.ts`.
- Motion port tests (loopback refusal, deadline/abort limits, clip
  validation, live→fallback→none order) in
  `packages/openclinxr/rest/src/motion-service-port.test.ts`.
- Idle movement is made ahead of time, never by the running service:
  `make_idles.py` writes `xr-humanoid-animation/src/idle-life-clips.json`, which the app plays.
- Route tests (spoken reply returns pending before the motion job
  settles; normal question never calls the service; off/non-loopback
  recorded) in `packages/openclinxr/rest/src/actor-movement-routes.test.ts`.
- Client receipt tests in `@openclinxr/xr-station`
  (`actor-movement.test.ts`, `direct-actor-turn.test.ts`).
- Browser proof with the real motion service against a built authored
  case is recorded in the PHY10 result in the asset store (not committed).

## Consequences

- The API gains one loopback service dependency that is off unless
  configured. A stopped or slow service changes only the movement field,
  never the spoken reply.
- Applying a received clip to the body in play is a separate later card;
  until then the client receives and checks the movement and reports its
  state, applying nothing.
- The resting-pose seam (`RestingPosePort`) is the contract the recipe
  pose step must satisfy for live generation; without a pose for a person,
  only a saved clip can answer.
- Known limit: `point-at-monitor` needs a caller target point in the
  person's GLB frame. The API has no reliable room-to-GLB conversion today,
  so that movement currently records `target_point_unavailable` unless a
  saved clip exists.
- Known limit: there is no authored case field forbidding a movement
  (pain, paralysis). Adding one is future case-schema work; the detector
  does not invent it.
