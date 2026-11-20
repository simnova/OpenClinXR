import { describe, expect, it } from "vitest";
import { estimateCost, planMinimaxSkin } from "./plan.js";

const tara = { caseId: "peds_asthma_parent_anxiety_v1", actorId: "parent_tara_johnson_v1" } as const;

describe("the cost cap refuses", () => {
  it("estimates both routes at 42 images and 25 references, $1.92 (round 1 measured $1.85)", () => {
    const c = estimateCost(["A", "B"]);
    expect(c.outputImages).toBe(42);
    expect(c.referenceImages).toBe(25);
    expect(c.totalUsd).toBeCloseTo(1.9164, 3);
  });

  it("refuses a cap below the estimate and plans at the cap above it", () => {
    const under = planMinimaxSkin({ ...tara, route: "both", maxUsd: 1.5 });
    expect(under.status).toBe("issues");
    if (under.status === "issues") expect(under.issues.join("\n")).toMatch(/exceeds --max-usd 1.50/);
    expect(planMinimaxSkin({ ...tara, route: "both", maxUsd: 1.92 }).status).toBe("plan");
    expect(planMinimaxSkin({ ...tara, route: "A", maxUsd: 0.9 }).status).toBe("plan");
  });
});
