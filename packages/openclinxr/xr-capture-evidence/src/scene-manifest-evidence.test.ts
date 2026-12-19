import { describe, expect, it } from "vitest";
import { buildRuntimeSceneManifestEvidence } from "./scene-manifest-evidence.js";

/**
 * U7b — manifest evidence for an authored case must not carry the placeholder
 * bundle's title, chief concern or dialogue tags into the debrief JSON.
 */
const bundle = {
  bundleId: "bundle_v1",
  stationId: "station_v1",
  scenarioId: "u7b_breathlessness_case_v1",
  environment: { assetId: "env_v1" },
  actors: [{ actorId: "patient_robert_hayes_v1", role: "patient", embodiment: "humanoid" }],
  equipment: [],
  sceneManifest: {
    manifestId: "manifest_v1",
    schemaVersion: "openclinxr.runtime-scene-manifest.v1",
    stationContext: {
      title: "ED Chest Pain With Nurse Interruption And Family Pressure",
      chiefConcern: "It feels heavy, like someone is sitting on my chest.",
    },
    dialogueTurns: [{ traceTag: "history_opqrst", actorId: "patient_robert_hayes_v1" }],
    roomProps: [],
    actorPlacements: {},
    equipmentPlacements: {},
  },
} as never;

describe("runtime scene manifest evidence (U7b)", () => {
  it("without an authored override it describes the bundle exactly as before", () => {
    const evidence = buildRuntimeSceneManifestEvidence({
      bundle,
      selectedScenarioId: "u7b_breathlessness_case_v1",
      selectedScenarioMatchesBundle: false,
      actorEmbodimentFor: () => undefined,
    });
    expect(evidence.stationContextTitle).toBe("ED Chest Pain With Nurse Interruption And Family Pressure");
    expect(evidence.stationContextChiefConcern).toBe("It feels heavy, like someone is sitting on my chest.");
    expect(evidence.dialogueTraceTags).toEqual(["history_opqrst"]);
  });

  it("with an authored override the evidence carries the case's own lines, never the bundle's", () => {
    const evidence = buildRuntimeSceneManifestEvidence({
      bundle,
      selectedScenarioId: "u7b_breathlessness_case_v1",
      selectedScenarioMatchesBundle: false,
      actorEmbodimentFor: () => undefined,
      authoredStationContext: {
        title: "67-year-old man with acute breathlessness",
        chiefConcern: "Doctor, I have been wheezing all night",
        dialogueTraceTags: ["encounter_opening"],
      },
    });
    expect(evidence.stationContextTitle).toBe("67-year-old man with acute breathlessness");
    expect(evidence.stationContextChiefConcern).toBe("Doctor, I have been wheezing all night");
    expect(evidence.dialogueTraceTags).toEqual(["encounter_opening"]);
    expect(JSON.stringify(evidence)).not.toContain("sitting on my chest");
  });
});
