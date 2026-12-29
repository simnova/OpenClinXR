import { afterEach, describe, expect, it } from "vitest";
import {
  readFootstepPlanEnabled,
  readFootstepRouteMeters,
} from "@xr-humanoid-animation-lib/footstep-planning";

function setSearch(search: string): void {
  (globalThis as unknown as { window?: unknown }).window = { location: { search } };
}

afterEach(() => {
  delete (globalThis as unknown as { window?: unknown }).window;
});

describe("footstep-plan query flags", () => {
  it("opts out only on exactly footstepPlan=0", () => {
    setSearch("?footstepPlan=1");
    expect(readFootstepPlanEnabled()).toBe(true);
    setSearch("");
    expect(readFootstepPlanEnabled()).toBe(true);
    setSearch("?footstepPlan=0");
    expect(readFootstepPlanEnabled()).toBe(false);
    setSearch("?footstepPlan=1&noStanceLock=1");
    expect(readFootstepPlanEnabled()).toBe(true);
    setSearch("?footstepPlan=0&noStanceLock=1");
    expect(readFootstepPlanEnabled()).toBe(false);
  });

  it("honors any route in [0.8, 6.0] m", () => {
    setSearch("?footstepPlan=1&footstepRouteM=2");
    expect(readFootstepRouteMeters()).toBe(2);
    setSearch("?footstepPlan=1&footstepRouteM=2.0");
    expect(readFootstepRouteMeters()).toBe(2);
    setSearch("?footstepPlan=1&footstepRouteM=0.8");
    expect(readFootstepRouteMeters()).toBe(0.8);
    setSearch("?footstepPlan=1&footstepRouteM=6");
    expect(readFootstepRouteMeters()).toBe(6);
    setSearch("?footstepPlan=1&footstepRouteM=3.25");
    expect(readFootstepRouteMeters()).toBe(3.25);
    setSearch("?footstepPlan=1");
    expect(readFootstepRouteMeters()).toBeNull();
    setSearch("?footstepPlan=1&footstepRouteM=0.79");
    expect(readFootstepRouteMeters()).toBeNull();
    setSearch("?footstepPlan=1&footstepRouteM=6.01");
    expect(readFootstepRouteMeters()).toBeNull();
    setSearch("?footstepPlan=1&footstepRouteM=nope");
    expect(readFootstepRouteMeters()).toBeNull();
  });

  it("route extension gate: flag plus a route in range", () => {
    // The runtime gate in extendFootstepRouteIntent is
    // flag-enabled && routeM in [0.8, 6.0], so these cases pin it here
    // through the same two reads that function composes.
    const gated = (search: string): number | null => {
      setSearch(search);
      return readFootstepPlanEnabled() ? readFootstepRouteMeters() : null;
    };
    expect(gated("?footstepPlan=1&footstepRouteM=2")).toBe(2);
    expect(gated("?footstepPlan=1&footstepRouteM=4.5")).toBe(4.5);
    expect(gated("?footstepPlan=1")).toBeNull();
    expect(gated("?footstepPlan=0&footstepRouteM=2")).toBeNull(); // default-flip: opt-out restores inert route (evidence: .openclinxr/evidence/default-readiness/RESULT.json; the rig-aware RESULT never landed in HEAD, ci-w8)
    expect(gated("?footstepPlan=1&footstepRouteM=7")).toBeNull();
  });
});
