import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * IS-91 Clause D: source-contract assertions for xr-trace-readiness peds actor playback,
 * moved out of apps/ui-xr/src/static-assets.test.ts (cross-package read).
 */
const peds = readFileSync(new URL("./peds-actor-playback.ts", import.meta.url), "utf8");

describe("xr-trace-readiness peds actor playback source contract", () => {
  it("keeps runtime sequence/turn evidence strings", () => {
    expect(peds).toContain("latestSequenceActorIds");
    expect(peds).toContain('roleAnimationClipName: "openclinxr_role_patient_asthma_breathing_effort"');
    expect(peds).toContain('roleAnimationClipName: "openclinxr_role_parent_anxious_fidget_guard"');
    expect(peds).toContain('roleAnimationClipName: "openclinxr_role_nurse_clinical_check_reassure"');
    expect(peds).toContain("pedsActorPlayerRuntimeTurns");
    expect(peds).toContain("scenePlacementEvidenceAllowed: false");
    expect(peds).toContain("learnerLaunchAllowed: false");
    expect(peds).toContain("questEvidenceRefreshAllowed: false");
    expect(peds).toContain("productionAssetReadinessClaimed: false");
    expect(peds).toContain("clinicalValidityClaimed: false");
    expect(peds).toContain("scoringValidityClaimed: false");
  });
});
