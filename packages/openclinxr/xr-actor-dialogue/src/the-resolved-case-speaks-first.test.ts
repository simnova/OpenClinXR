import { createEdChestPainLocalLearnerRuntimeAssetBundle } from "@openclinxr/asset-registry/runtime-bundles";
import { describe, expect, it } from "vitest";
import { initialDialogueTextForSelectedScenario } from "./initial-dialogue.js";

/**
 * U7: the dialogue store's opening-line reader passes the app-held
 * resolved case through, so the ED bundle's chest-pain line cannot be
 * spoken for an authored case. Without a resolved case the bank/bundle
 * behaviour is unchanged.
 */
const bundle = createEdChestPainLocalLearnerRuntimeAssetBundle();
const deps = (resolvedScenario?: () => unknown) => ({
  encounterBundle: () => bundle,
  selectedScenarioId: () => "authored_breathlessness_v1",
  isSelectedScenarioRuntimeBundleMismatch: () => true,
  ...(resolvedScenario ? { resolvedScenario: resolvedScenario as never } : {}),
});

describe("the resolved case speaks first through the dialogue store (U7)", () => {
  it("uses the resolved patient's name and opening, not the bundle line", () => {
    const text = initialDialogueTextForSelectedScenario(deps(() => ({
      actors: [
        {
          actorId: "patient_james_okafor_v1",
          role: "patient",
          displayName: "James Okafor",
          openingUtterance: "Doctor, I have been wheezing all night",
        },
      ],
    })));
    expect(text).toBe("James Okafor: Doctor, I have been wheezing all night");
  });

  it("while the case is still arriving (slow API), no wrong line is spoken; the late case then speaks", () => {
    let resolved: unknown;
    const slowDeps = deps(() => resolved);
    // Bundle mismatch is the effective fact the app passes while an
    // explicit non-bank case is in flight (xr-scene context helper).
    expect(initialDialogueTextForSelectedScenario(slowDeps)).toBe("Patient: [missing patient opening utterance]");
    resolved = {
      actors: [
        {
          actorId: "patient_james_okafor_v1",
          role: "patient",
          displayName: "James Okafor",
          openingUtterance: "Doctor, I have been wheezing all night",
        },
      ],
    };
    expect(initialDialogueTextForSelectedScenario(slowDeps)).toBe(
      "James Okafor: Doctor, I have been wheezing all night",
    );
  });

  it("with no resolved case held, behaviour is the pre-U7 bank/bundle resolution", () => {
    const text = initialDialogueTextForSelectedScenario({
      ...deps(),
      selectedScenarioId: () => "ed_chest_pain_priority_v1",
      isSelectedScenarioRuntimeBundleMismatch: () => false,
    });
    expect(text).toBe("Robert Hayes: It feels heavy, like someone is sitting on my chest.");
  });
});
