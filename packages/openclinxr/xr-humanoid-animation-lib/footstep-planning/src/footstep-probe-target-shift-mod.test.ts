import { afterEach, describe, expect, it } from "vitest";
import { readFootstepTargetShiftM } from "@xr-humanoid-animation-lib/footstep-planning";

function setSearch(search: string): void {
  (globalThis as unknown as { window?: unknown }).window = { location: { search } };
}

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe("the footstep probe target-shift flag", () => {
  it("reads 0 by default and parses signed metres", () => {
    setSearch("?footstepPlan=1");
    expect(readFootstepTargetShiftM()).toBe(0);
    setSearch("?footstepPlan=1&footstepProbeTargetShiftM=0.1");
    expect(readFootstepTargetShiftM()).toBeCloseTo(0.1, 12);
    setSearch("?footstepPlan=1&footstepProbeTargetShiftM=-0.1");
    expect(readFootstepTargetShiftM()).toBeCloseTo(-0.1, 12);
    setSearch("?footstepPlan=1&footstepProbeTargetShiftM=nope");
    expect(readFootstepTargetShiftM()).toBe(0);
  });
});
