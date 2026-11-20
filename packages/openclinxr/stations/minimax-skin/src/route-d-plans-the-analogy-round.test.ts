import { describe, expect, it } from "vitest";
import { estimateCost, planMinimaxSkin } from "./plan.js";
import { parseArgs } from "./run-case.js";

const tara = { caseId: "peds_asthma_parent_anxiety_v1", actorId: "parent_tara_johnson_v1" } as const;

describe("route D plans the analogy round", () => {
  it("estimates 3 units at n=4 plus 2 turnarounds at $0.66 (run4 billed $0.665)", () => {
    const c = estimateCost(["D"], 3);
    expect(c.outputImages).toBe(14);
    expect(c.referenceImages).toBe(12);
    expect(c.totalUsd).toBeCloseTo(0.6571, 3);
  });

  it("plans the 3-unit round under a $1 cap and refuses an unknown unit id", () => {
    const ok = planMinimaxSkin({ ...tara, route: "D", maxUsd: 1, units: ["face", "forearm_hand_L-0", "forearm_hand_L-1"] });
    expect(ok.status).toBe("plan");
    if (ok.status === "plan") expect(ok.plan.units).toEqual(["face", "forearm_hand_L-0", "forearm_hand_L-1"]);
    const bad = planMinimaxSkin({ ...tara, route: "D", maxUsd: 1, units: ["scalp"] });
    expect(bad.status).toBe("issues");
  });

  it("parses --route D, --units and --until", () => {
    const a = parseArgs([tara.caseId, tara.actorId, "--route", "D", "--units", "face,forearm_hand_L-1", "--until", "turnaround"]);
    expect(a.route).toBe("D");
    expect(a.units).toEqual(["face", "forearm_hand_L-1"]);
    expect(a.until).toBe("turnaround");
  });

  it("refuses --wear none: turnarounds are minimal underwear only", () => {
    expect(() => parseArgs([tara.caseId, tara.actorId, "--route", "D", "--wear", "none"])).toThrow(/only underwear/);
  });
});
