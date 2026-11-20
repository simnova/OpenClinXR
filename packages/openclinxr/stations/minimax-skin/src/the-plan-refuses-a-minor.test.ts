import { describe, expect, it } from "vitest";
import { planMinimaxSkin } from "./plan.js";

describe("the plan refuses a minor", () => {
  it("refuses Maya Johnson (age 8) and plans her parent", () => {
    const maya = planMinimaxSkin({ caseId: "peds_asthma_parent_anxiety_v1", actorId: "patient_maya_johnson_v1", route: "both" });
    expect(maya.status).toBe("issues");
    if (maya.status === "issues") expect(maya.issues.join("\n")).toMatch(/age 8 < 18/);

    const tara = planMinimaxSkin({ caseId: "peds_asthma_parent_anxiety_v1", actorId: "parent_tara_johnson_v1", route: "both" });
    expect(tara.status).toBe("plan");
    if (tara.status === "plan") {
      expect(tara.plan.sex).toBe("female");
      expect(tara.plan.toneToken).toBe("warm_light");
      // skimage.color.rgb2lab([0.78, 0.62, 0.52]) = 68.24163, 11.51264, 19.08927
      const [l, a, b] = tara.plan.toneLab;
      expect(l).toBeCloseTo(68.2416, 3);
      expect(a).toBeCloseTo(11.5126, 3);
      expect(b).toBeCloseTo(19.0893, 3);
    }
  });
});
