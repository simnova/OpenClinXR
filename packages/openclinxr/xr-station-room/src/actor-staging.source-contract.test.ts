import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * IS-91 Clause D: source-contract assertions for xr-station-room actor staging,
 * moved out of apps/ui-xr/src/static-assets.test.ts (cross-package read).
 */
const actorStaging = readFileSync(new URL("./actor-staging.ts", import.meta.url), "utf8");

describe("xr-station-room actor staging source contract", () => {
  it("keeps patient placement out of actor-staging (owned by runtime-actor-placement)", () => {
    expect(actorStaging).not.toContain("position: { x: -0.72, y: 1.06, z: -0.12 }");
  });

  it("names station scene objects for actor staging", () => {
    expect(actorStaging).toContain("patient.name = iwsdkStationSceneObjects.patientRobertHayes");
  });
});
