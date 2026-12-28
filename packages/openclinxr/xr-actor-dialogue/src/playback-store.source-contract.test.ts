import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * IS-91 Clause D: source-contract assertions for xr-actor-dialogue playback/store,
 * moved out of apps/ui-xr/src/static-assets.test.ts (cross-package read).
 */
const playback = readFileSync(new URL("./playback.ts", import.meta.url), "utf8");
const store = readFileSync(new URL("./store.ts", import.meta.url), "utf8");
const types = readFileSync(new URL("./types.ts", import.meta.url), "utf8");
const combined = `${playback}\n${store}\n${types}`;

describe("xr-actor-dialogue playback/store source contract", () => {
  it("keeps peds actor-player runtime playback contracts", () => {
    expect(combined).toContain("pedsActorPlayerTurnForTraceTag");
    expect(combined).toContain("pedsActorPlayerRuntimeSequenceForTrace");
    expect(combined).toContain("bundle_dialogue_sequence");
    expect(combined).toContain("latestSequenceActorIds");
    expect(combined).toContain("applyPedsActorPlayerSequenceListenerCues");
    expect(combined).toContain("pedsActorPlayerTurnFromRuntimeBundleTrace");
    expect(combined).toContain("pedsActorPlayerBundleDialogueTurns");
    expect(combined).toContain("bundle_dialogue_turn");
    expect(combined).toContain("actor_player_sample_fallback");
    expect(combined).toContain("normalizePedsActorPlayerEmotion");
    expect(combined).toContain("triggerDialogueTurn");
    expect(combined).toContain('latestTriggerSource: "trace_action"');
    expect(combined).toContain('latestTriggerSource: "scheduled_preview"');
    expect(combined).toContain('oxygen_request: "turn_3_oxygen_request"');
    expect(combined).toContain('parent_communication: "turn_6_parent_communication"');
    expect(combined).toContain('oxygen_request: ["oxygen_request", "work_of_breathing_assessment"]');
    expect(combined).toContain('parent_communication: ["parent_communication", "empathy_statement"]');
    expect(combined).toContain('roleAnimationClipName: "openclinxr_role_patient_asthma_breathing_effort"');
    expect(combined).toContain('roleAnimationClipName: "openclinxr_role_parent_anxious_fidget_guard"');
    expect(combined).toContain('roleAnimationClipName: "openclinxr_role_nurse_clinical_check_reassure"');
    expect(combined).toContain("scenePlacementEvidenceAllowed: false");
    expect(combined).toContain("learnerLaunchAllowed: false");
    expect(combined).toContain("questEvidenceRefreshAllowed: false");
    expect(combined).toContain("productionAssetReadinessClaimed: false");
    expect(combined).toContain("clinicalValidityClaimed: false");
    expect(combined).toContain("scoringValidityClaimed: false");
  });
});
