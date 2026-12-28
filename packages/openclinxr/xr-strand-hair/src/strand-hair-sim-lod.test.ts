import { describe, expect, it } from "vitest";
import {
  STRAND_HAIR_SIM_TOPOLOGY,
  strandHairSimLod,
  strandHairSimTopology,
} from "@openclinxr/xr-strand-hair";

describe("strand hair simulation LOD", () => {
  it("keeps L0 and L1 simulated but freezes room tiers", () => {
    expect(strandHairSimLod(0)).toEqual({ substepHz: 90, cadence: 1 });
    expect(strandHairSimLod(1)).toEqual({ substepHz: 180, cadence: 5 });
    expect(strandHairSimLod(1, { guideCount: 5961, pointsPerGuide: 48 }))
      .toEqual({ substepHz: 180, cadence: 7 });
    expect(strandHairSimLod(2)).toBeNull();
    expect(strandHairSimLod(3)).toBeNull();
  });

  it("uses one shared bounded topology across simulated tiers", () => {
    expect(STRAND_HAIR_SIM_TOPOLOGY).toEqual({ maxSimGuides: 256, maxSimPoints: 20 });
    expect(strandHairSimTopology({ guideCount: 584 })).toEqual({ maxSimGuides: 256, maxSimPoints: 20 });
    expect(strandHairSimTopology({ guideCount: 5961 })).toEqual({ maxSimGuides: 256, maxSimPoints: 20 });
  });
});
