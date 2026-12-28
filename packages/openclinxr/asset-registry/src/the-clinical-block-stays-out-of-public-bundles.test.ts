import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import {
  createEdChestPainLocalLearnerRuntimeAssetBundle,
  toLearnerRuntimeAssetBundle,
} from "@openclinxr/asset-registry/runtime-bundles";

const MARKERS = [
  "CANARY-U6-HISTORY-11",
  "CANARY-U6-MEDS-22",
  "CANARY-U6-ALLERGIES-33",
  "CANARY-U6-EXAM-44",
  "CANARY-U6-TESTS-55",
];

describe("the clinical block stays out of public runtime bundles (U6 secrecy)", () => {
  it("a learner bundle built from a case carrying the block contains none of it", () => {
    const scenario = {
      ...edChestPainScenario,
      clinical: {
        history: [MARKERS[0]],
        medications: [MARKERS[1]],
        allergies: [MARKERS[2]],
        initialVitals: { systolicMmHg: 241, heartRateBpm: 247, temperatureC: 41.7 },
        examination: [MARKERS[3]],
        investigations: [MARKERS[4]],
      },
    };

    const learner = createEdChestPainLocalLearnerRuntimeAssetBundle({
      scenarioId: scenario.scenarioId,
      scenario: scenario as never,
    });
    const serialized = JSON.stringify(learner);
    for (const marker of MARKERS) {
      expect(serialized).not.toContain(marker);
    }
    expect(serialized).not.toContain("247");
    expect(serialized).not.toContain("41.7");
    expect(serialized).not.toContain('"clinical"');

    const again = toLearnerRuntimeAssetBundle(
      createEdChestPainLocalLearnerRuntimeAssetBundle({
        scenarioId: scenario.scenarioId,
        scenario: scenario as never,
      }) as never,
    );
    expect(JSON.stringify(again)).not.toContain("CANARY-U6");
  });
});
