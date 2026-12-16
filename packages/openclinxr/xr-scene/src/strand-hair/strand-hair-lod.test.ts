import { describe, expect, it } from "vitest";
import type { StrandHairData } from "./strand-hair-file.js";
import {
  deriveStrandHairLodProjection,
  MEASURED_EQUIVALENT_DIAMETER_PX,
} from "./strand-hair-lod.js";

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
      expect(threshold).toBeLessThanOrEqual(MEASURED_EQUIVALENT_DIAMETER_PX[index] as number);
    });
    expect(projection.switchDiameterPx[1] as number).toBeLessThan(projection.switchDiameterPx[0] as number);
  });
});

