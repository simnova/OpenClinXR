import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * P3 one-contract (solver side): the skin-cache solver reaches the shared-row
 * helper through the single shared-rows module, never a copy. The rows side
 * of the same contract is asserted in @xr-pose-lib/shared-rows' own test.
 */
describe("supine-support shared-rows contract", () => {
  it("the solver uses the shared rows module", () => {
    const solver = readFileSync(new URL("./supine-support-skin-cache.ts", import.meta.url), "utf8");
    expect(solver, "solver uses the shared rows module").toContain("@xr-pose-lib/shared-rows");
    expect(solver, "solver calls sharedPositionEntryFor").toContain("sharedPositionEntryFor");
  });
});
