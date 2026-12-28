import { describe, expect, it } from "vitest";
import { deriveStrandHairLodProjection, type StrandHairData } from "@openclinxr/xr-strand-hair";

function groom(): StrandHairData {
  return {
    guideCount: 2,
    pointsPerGuide: 3,
    childCount: 100,
    baseWidth: 0.0002,
    tipWidth: 0.3,
    clump: 0,
    frizz: 0,
    boundsMin: [-0.1, -0.1, -0.1],
    boundsMax: [0.1, 0.1, 0.1],
    guides: new Float32Array([
      0, 0, 0, 0, 0, 0.05, 0, 0.5, 0, 0.1, 0, 1,
      0.05, 0, 0, 0, 0.05, 0.05, 0, 0.5, 0.05, 0.1, 0, 1,
    ]),
    childG0: new Uint16Array(100), childG1: new Uint16Array(100), childG2: new Uint16Array(100),
    childW0: new Float32Array(100), childW1: new Float32Array(100),
    childSeed: new Uint32Array(100), childLengthScale: new Float32Array(100),
    childWidthScale: new Float32Array(100).fill(1),
    lods: [
      { source: 0, strands: 100, segments: 10, widthScale: 1, maxDistance: 1, physics: true, gravity: true },
      { source: 0, strands: 25, segments: 5, widthScale: 4, maxDistance: 2, physics: true, gravity: false },
      { source: 0, strands: 6, segments: 2, widthScale: 16, maxDistance: Infinity, physics: false, gravity: false },
    ],
    skull: null,
  };
}

describe("strand-hair projected thresholds", () => {
  it("uses the strictest groom-derived segment, width, and density limit", () => {
    const projection = deriveStrandHairLodProjection(groom());
    expect(projection.switchDiameterPx).toHaveLength(2);
    projection.switchDiameterPx.forEach((threshold, index) => {
      const constraints = projection.constraints[index];
      expect(threshold).toBeLessThanOrEqual(constraints?.segmentDiameterPx as number);
      expect(threshold).toBeLessThanOrEqual(constraints?.widthDiameterPx as number);
      expect(threshold).toBeLessThanOrEqual(constraints?.densityDiameterPx as number);
    });
    expect(projection.switchDiameterPx[1] as number).toBeLessThan(projection.switchDiameterPx[0] as number);
  });

  it("caps switches at the measured equivalent diameters when groom constraints are looser", () => {
    // The measured caps stay unpublished (no outside production consumer);
    // through the public projection they are the binding constraint when the
    // segment, width and density limits all sit above them.
    const loose: StrandHairData = {
      ...groom(),
      baseWidth: 0.0002,
      boundsMin: [-1, -1, -1],
      boundsMax: [1, 1, 1],
      lods: [
        { source: 0, strands: 10000, segments: 10, widthScale: 1, maxDistance: 1, physics: true, gravity: true },
        { source: 0, strands: 9000, segments: 5, widthScale: 1, maxDistance: 2, physics: true, gravity: false },
        { source: 0, strands: 6, segments: 2, widthScale: 16, maxDistance: Infinity, physics: false, gravity: false },
      ],
    };
    const projection = deriveStrandHairLodProjection(loose);
    for (const constraints of projection.constraints) {
      expect(constraints.segmentDiameterPx).toBeGreaterThan(20);
      expect(constraints.widthDiameterPx).toBeGreaterThan(20);
      expect(constraints.densityDiameterPx).toBeGreaterThan(20);
    }
    expect(projection.switchDiameterPx).toEqual([20, 18]);
  });
});

