# Model Vetting Studio

This Capability Arena app renders the current isolated model-vetting report as a local-only capture surface before scene placement. It is governed by [MADR 0021](../../../docs/madr/0021-local-first-no-cloud-implementation-spikes.md), [MADR 0027](../../../docs/madr/0027-quest3-usb-webxr-smoke-gate.md), and [MADR 0028](../../../docs/madr/0028-iwsdk-sidecar-spike.md).

Decision posture: local review metadata only. This studio can show which fixed-camera screenshots and video captures are missing for Anny-compatible candidates, but it is not evidence for real-Anny output, B+ realism, scene readiness, Quest readiness, production readiness, learner readiness, clinical validity, or scoring validity.

## Humanoid LOD evidence

After the humanoid LOD station writes its verification report, start Model Vetting Studio from the same worktree with built workspace dependencies.

```sh
PORT=5184 pnpm --filter @openclinxr/model-vetting-studio dev:portless
```

Open [Model Vetting Studio](http://127.0.0.1:5184/) and select **Humanoid LOD evidence**. The [direct route](http://127.0.0.1:5184/?humanoidLod=1) also opens the comparison. Select an actor, distance, camera, key light, and pose to compare against full detail. The contact sheet and measurements are linked separately.

The dev server reads the generated viewer, measurements, and PNGs from `.openclinxr/evidence/humanoid-lod/verification` on loopback. New checkouts show a missing-report message until verification runs. The evidence route and its Studio entry are development-only.
