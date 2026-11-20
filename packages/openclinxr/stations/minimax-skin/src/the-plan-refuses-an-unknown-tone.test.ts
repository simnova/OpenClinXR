import { describe, expect, it } from "vitest";
import { planMinimaxSkin, type PlanSources } from "./plan.js";

const sources = (skinTone: string): PlanSources => ({
  phenotypes: { entries: { c: { a: { phenotype: { age: 40, skin_tone: skinTone, gender_presentation: "adult_male_patient" } } } } },
  toneTokens: { warm_medium: [0.66, 0.5, 0.4] },
});

describe("the plan refuses an unknown tone", () => {
  it("refuses a skin_tone that is not a tone token and accepts one that is", () => {
    const bad = planMinimaxSkin({ caseId: "c", actorId: "a", route: "A" }, sources("olive_cool"));
    expect(bad.status).toBe("issues");
    if (bad.status === "issues") expect(bad.issues.join("\n")).toMatch(/olive_cool is not a tone token/);

    const good = planMinimaxSkin({ caseId: "c", actorId: "a", route: "A" }, sources("warm_medium"));
    expect(good.status).toBe("plan");
    if (good.status === "plan") expect(good.plan.sex).toBe("male");
  });
});
