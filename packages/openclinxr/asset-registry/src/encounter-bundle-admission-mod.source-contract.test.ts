import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("encounter-bundle-admission-mod source contract", () => {
  it("publishes frozen scene admission without re-opening wall-anchor restore paths", () => {
    const admissionSource = readFileSync(new URL("./encounter-bundle-admission-mod.ts", import.meta.url), "utf8");
    expect(admissionSource).not.toMatch(/prepareObservedSceneForAdmission/u);
    expect(admissionSource).not.toMatch(/restoreWallAnchorsMovedByGeneratedRoom/u);
    expect(admissionSource).toMatch(/publishFrozenScenePlanAdmission\(/u);
  });
});
