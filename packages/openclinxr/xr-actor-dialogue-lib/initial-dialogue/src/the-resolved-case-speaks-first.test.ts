import { createEdChestPainLocalLearnerRuntimeAssetBundle } from "@openclinxr/asset-registry/runtime-bundles";
import { describe, expect, it } from "vitest";
import { initialDialogueTextForSelectedScenario } from "@xr-actor-dialogue-lib/initial-dialogue";

/**
 * U7: the dialogue store's opening-line reader passes the app-held
 * resolved case through, so the ED bundle's chest-pain line cannot be
 * spoken for an authored case. Without a resolved case the bank/bundle
 * behaviour is unchanged.
 */
// U7b production wiring: the startup bundle stamps the asked id, so the raw
// bundle-match fact is false; the app feeds the dialogue store the effective
// bundleMismatch() fact plus the loading text from the same xr-scene context.
const bundle = createEdChestPainLocalLearnerRuntimeAssetBundle({ scenarioId: "authored_breathlessness_v1" });
const deps = (resolvedScenario?: () => unknown, loadingText?: () => string | undefined) => ({
  encounterBundle: () => bundle,
  selectedScenarioId: () => "authored_breathlessness_v1",
  isSelectedScenarioRuntimeBundleMismatch: () => false,
  explicitCaseLoadingText: loadingText ?? (() => "Loading this case..."),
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

  it("while the case is still arriving (slow API, false bundle stamp), the loading text is spoken; the late case then speaks", () => {
    let resolved: unknown;
    const slowDeps = deps(() => resolved);
    expect(initialDialogueTextForSelectedScenario(slowDeps)).toBe("Loading this case...");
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
      ...deps(undefined, () => ""),
      selectedScenarioId: () => "ed_chest_pain_priority_v1",
      isSelectedScenarioRuntimeBundleMismatch: () => false,
    });
    expect(text).toBe("Robert Hayes: It feels heavy, like someone is sitting on my chest.");
  });
});
