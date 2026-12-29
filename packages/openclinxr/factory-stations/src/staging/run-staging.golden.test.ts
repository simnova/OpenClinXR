import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stationRunners } from "@openclinxr/factory-stations";

/**
 * OBSERVABLE: the unsolved staging result before MADR 0060's pilot.
 *
 * stationRunners.staging.run on the catalog staging payload with no options returns
 * `placement: null`. The pilot replaces the entry with a solved placement;
 * this golden freezes today's behaviour so that change is a visible diff,
 * not a silent drift. run.ts is untouched: the freeze is data, not code.
 */

const STAGING_PAYLOAD = {
  actorId: "actor_a",
  supportSurface: "stretcher",
  plantOffsetMeters: { x: 0.1, y: 0, z: 0 },
};

describe("staging registry run unsolved golden", () => {
  it("deep-equals the committed unsolved golden (placement: null)", () => {
    const golden = JSON.parse(
      readFileSync(join(import.meta.dirname, "run-staging.golden.json"), "utf8"),
    ) as unknown;
    expect(stationRunners.staging.run(STAGING_PAYLOAD)).toEqual(golden);
  });
});

describe("staging registry run bed support surface (issue-288 stepdown repair)", () => {
  it("accepts the case-authored 'bed' surface (stepdown_sepsis_nurse_escalation_v1 patient)", () => {
    expect(stationRunners.staging.run({ ...STAGING_PAYLOAD, supportSurface: "bed" })).toMatchObject({
      status: "adapted",
      supportSurface: "bed",
    });
  });

  it("still refuses a POSTURE value for supportSurface", () => {
    expect(() => stationRunners.staging.run({ ...STAGING_PAYLOAD, supportSurface: "supine" })).toThrow(/supportSurface|unknown/i);
  });
});

// NOT TESTED: the solved golden (arrives with the staging-solver branch).
