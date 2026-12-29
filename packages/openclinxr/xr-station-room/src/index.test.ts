import { describe, expect, it } from "vitest";
import * as index from "@openclinxr/xr-station-room";
import type { StationActorSlotKind } from "@openclinxr/xr-station-room";

describe("xr-station-room package", () => {
  it("exports buildStationRoomShell", () => {
    expect(typeof index.buildStationRoomShell).toBe("function");
  });

  it("exports types", () => {
    // Types are type-only exports, so they don't exist at runtime. The
    // compile-time import above is the proof: this test typechecks only
    // while @openclinxr/xr-station-room publishes StationActorSlotKind.
    const kinds: StationActorSlotKind[] = [];
    expect(kinds).toBeDefined();
  });
});
