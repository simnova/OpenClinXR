/**
 * F1: `factoryRecipe` is authoring record on the case document. It must
 * never reach a learner view, whatever role asks: the learner view is built
 * by dropping the faculty-only roots from the authored case.
 */
import { describe, expect, it } from "vitest";
import { edChestPainScenario } from "./ed-chest-pain.js";
import { createLearnerScenarioView } from "./scenario-bank-maturity.js";

const SENTINEL = "F1-SENTINEL-RECIPE-PICK-9f3";

describe("factoryRecipe stays out of learner views (F1)", () => {
  it("createLearnerScenarioView carries no factoryRecipe key and no sentinel pick value", () => {
    const scenario = {
      ...edChestPainScenario,
      factoryRecipe: {
        version: 1,
        picks: [
          {
            targetId: "room",
            stepId: "room_chain",
            param: "seed",
            value: SENTINEL,
            source: "person" as const,
            kept: true,
          },
        ],
      },
    };
    const learner = createLearnerScenarioView(scenario) as Record<string, unknown>;
    expect("factoryRecipe" in learner).toBe(false);
    expect(JSON.stringify(learner)).not.toContain(SENTINEL);
    // The authored case itself keeps the picks.
    expect(JSON.stringify(scenario)).toContain(SENTINEL);
  });
});
