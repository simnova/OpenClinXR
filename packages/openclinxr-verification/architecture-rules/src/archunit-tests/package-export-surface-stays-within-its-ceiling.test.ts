import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../checks/entrypoint-imports-resolve.js";
import {
  exportSurfaceViolations,
  packageExportSurface,
} from "../checks/package-export-surface.js";

/**
 * No workspace package may publish more exported names than its ceiling, and every
 * workspace package must have a ceiling. See `package-export-surface.ts` for what is
 * counted and why.
 *
 * MEASURED 2026-12-17/18 (surface S3). Before the unused-export removal the same checker
 * count was 2,000 across these 76 packages (1,988 across the 68 `packages/` roots the
 * surface script enumerated, plus 12 in the two apps with an `exports` map); about 420
 * distinct package names had no importer outside their own package. 321 counted names
 * were removed (315 distinct; 13 root definitions in `@openclinxr/asset-registry`,
 * `@openclinxr/ui-route-admin` and `@openclinxr/xr-sync-client` stayed published because
 * their own tests import them from the defining entry file), leaving 1,679. The ceilings
 * below are those measured counts: raising one is the deliberate act this test exists to
 * force, and lowering one when a removal lands keeps the ratchet tight.
 * `@openclinxr/xr-scene` keeps today's count (44) untouched: that package belongs to
 * another lane (FORBID in the S3 brief), so no name was removed from it here.
 * Surface S4 (2026-12-18) then split rest's scenario-promotion harness (12 names, 756 src
 * lines) into the new `@openclinxr/rest-promotion-harness` side-car: rest 99 → 87, harness
 * ceiling 12. Surface S6 (2026-12-18) split xr-humanoid-animation's evidence writers
 * (3 names) into `@openclinxr/xr-humanoid-animation-evidence` (ceiling 4) and lowered
 * xr-humanoid-animation 40 → 38 (the `HumanoidAnimationObserver` port type replaces them).
 *
 * PROBED 2026-12-18. Appended `export const s3ProbeDummyExport = 1;` to
 * `packages/openclinxr/telemetry/src/index.ts`: this test failed with
 * `@openclinxr/telemetry: 12 exported name(s) exceeds its ceiling of 11`. Reverted
 * (file restored byte-for-byte): green again, 3/3.
 *
 * NOT TESTED: whether a published name has a consumer (the ceiling only refuses growth;
 * S3's removal pass is what tied the counts to actual external use), names reached only
 * through inference, and runtime string references to export names.
 */

/** Measured 2026-12-18 after surface S3 (see header). SHRINK ONLY. */
const CEILINGS: Readonly<Record<string, number>> = {
  "@cellix/config-typescript": 0,
  "@cellix/config-vitest": 9,
  "@cellix/provider-contracts": 11,
  "@cellix/server-mongodb-memory-mock": 3,
  "@cellix/trace-ledger": 1,
  "@openclinxr/agent-loop": 29,
  "@openclinxr/api": 7,
  "@openclinxr/api-python-backend": 0,
  "@openclinxr/architecture-rules": 0,
  "@openclinxr/asset-registry": 160,
  "@openclinxr/auth": 9,
  "@openclinxr/capability-gateway": 40,
  "@openclinxr/compute-services-spec": 3,
  "@openclinxr/compute-slots": 3,
  "@openclinxr/config-rolldown": 2,
  "@openclinxr/conversation-policy": 27,
  "@openclinxr/data-mongodb": 4,
  "@openclinxr/data-sources-mongoose-models": 3,
  "@openclinxr/domain": 26,
  "@openclinxr/exam-assembly": 34,
  "@openclinxr/factory-station-core": 43,
  "@openclinxr/factory-stations": 45,
  "@openclinxr/graphql": 38,
  "@openclinxr/iwsdk-spike": 50,
  "@openclinxr/mock-realtime-voice-server": 5,
  "@openclinxr/model-gateway": 11,
  "@openclinxr/model-vetting": 32,
  "@openclinxr/model-vetting-studio": 0,
  "@openclinxr/motion-compiler": 9,
  "@openclinxr/multi-actor-state-spike": 10,
  "@openclinxr/physics-touch-artifacts": 1,
  "@openclinxr/physics-touch-contract": 14,
  "@openclinxr/png-measure": 3,
  "@openclinxr/rest": 87,
  "@openclinxr/rest-promotion-harness": 12,
  "@openclinxr/review-workflow": 38,
  "@openclinxr/scenario-fixtures": 38,
  "@openclinxr/scenario-runtime": 22,
  "@openclinxr/service-local-compute": 1,
  "@openclinxr/session-state": 34,
  "@openclinxr/shared-schemas": 41,
  "@openclinxr/station-face-realism": 3,
  "@openclinxr/station-humanoid-lod": 4,
  "@openclinxr/station-mouth-executor": 4,
  "@openclinxr/station-mouth-objective": 10,
  "@openclinxr/station-mouth-registry": 4,
  "@openclinxr/station-mouth-solver-closedform": 1,
  "@openclinxr/station-mouth-verifier": 9,
  "@openclinxr/station-render-parity": 2,
  "@openclinxr/telemetry": 11,
  "@openclinxr/test-harness": 0,
  "@openclinxr/ui-admin": 0,
  "@openclinxr/ui-route-admin": 32,
  "@openclinxr/ui-route-shared": 12,
  "@openclinxr/ui-shared": 45,
  "@openclinxr/ui-xr": 0,
  "@openclinxr/ui-xr-iwsdk-spike": 0,
  "@openclinxr/voice-gateway": 15,
  "@openclinxr/xr-actor-dialogue": 5,
  "@openclinxr/xr-asset-loading": 26,
  "@openclinxr/xr-capacity": 14,
  "@openclinxr/xr-capture-evidence": 29,
  "@openclinxr/xr-dialogue": 110,
  "@openclinxr/xr-exam-flow": 16,
  "@openclinxr/xr-humanoid-animation": 38,
  "@openclinxr/xr-humanoid-animation-evidence": 4,
  "@openclinxr/xr-locomotion": 25,
  "@openclinxr/xr-pose": 31,
  "@openclinxr/xr-runtime-state": 118,
  "@openclinxr/xr-runtime-wiring": 12,
  "@openclinxr/xr-scene": 44,
  "@openclinxr/xr-scene-cues": 38,
  "@openclinxr/xr-station": 47,
  "@openclinxr/xr-station-room": 14,
  "@openclinxr/xr-sync-client": 23,
  "@openclinxr/xr-sync-server": 3,
  "@openclinxr/xr-trace-readiness": 27,
  "physics-clinical-touch": 0,
};

describe("package export surface stays within its ceiling", () => {
  it("every workspace package is at or under its ceiling, and present in the map", () => {
    const violations = exportSurfaceViolations(packageExportSurface(REPO_ROOT), CEILINGS);
    expect(
      violations,
      `A package published more exported names than its ceiling, or is missing from the map.\n` +
        `Remove the unused export (switch own-package tests to the origin module), or raise the\n` +
        `ceiling deliberately in this test with a consumer outside the package.\n  ${violations.join("\n  ")}`,
    ).toEqual([]);
  });

  it("reports a planted fixture that exceeds a ceiling", () => {
    const violations = exportSurfaceViolations(new Map([["@openclinxr/telemetry", 12]]), {
      "@openclinxr/telemetry": 11,
    });
    expect(violations).toEqual([
      "@openclinxr/telemetry: 12 exported name(s) exceeds its ceiling of 11",
    ]);
  });

  it("reports a package missing from the ceiling map", () => {
    const violations = exportSurfaceViolations(new Map([["@openclinxr/new-package", 3]]), {});
    expect(violations).toEqual([
      "@openclinxr/new-package: 3 exported name(s) but no ceiling in the map — add one deliberately",
    ]);
  });
});
