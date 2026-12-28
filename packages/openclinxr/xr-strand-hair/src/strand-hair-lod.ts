import type { StrandHairData } from "./strand-hair-file.js";

export const MAX_SEGMENT_PIXELS_AT_SWITCH = 2.5;
export const MAX_ROOT_WIDTH_PIXELS_AT_SWITCH = 1;
export const MAX_STRANDS_PER_PIXEL_AT_SWITCH = 1;
/** Legacy conservative cap, retained until real-app matte tables justify a nearer switch. */
export const MEASURED_EQUIVALENT_DIAMETER_PX = [20, 18] as const;

export type StrandHairLodProjection = {
  boundingRadius: number;
  averageGuideLength: number;
  switchDiameterPx: number[];
  constraints: Array<{
    segmentDiameterPx: number;
    widthDiameterPx: number;
    densityDiameterPx: number;
  }>;
};

function guideLength(data: StrandHairData, guide: number): number {
  let length = 0;
  const stride = data.pointsPerGuide * 4;
  for (let point = 1; point < data.pointsPerGuide; point++) {
    const a = guide * stride + (point - 1) * 4;
    const b = a + 4;
    length += Math.hypot(
      (data.guides[b] as number) - (data.guides[a] as number),
      (data.guides[b + 1] as number) - (data.guides[a + 1] as number),
      (data.guides[b + 2] as number) - (data.guides[a + 2] as number),
    );
  }
  return length;
}

/** Derive switch sizes entirely from the groom rather than its legacy metre cutoffs. */
export function deriveStrandHairLodProjection(data: StrandHairData): StrandHairLodProjection {
  const centre = [0, 1, 2].map((axis) => (
    ((data.boundsMin[axis] as number) + (data.boundsMax[axis] as number)) / 2
  ));
  let boundingRadius = 0.1 + data.frizz;
  for (let guide = 0; guide < data.guideCount; guide++) {
    for (let point = 0; point < data.pointsPerGuide; point++) {
      const base = (guide * data.pointsPerGuide + point) * 4;
      boundingRadius = Math.max(boundingRadius, Math.hypot(
        (data.guides[base] as number) - (centre[0] as number),
        (data.guides[base + 1] as number) - (centre[1] as number),
        (data.guides[base + 2] as number) - (centre[2] as number),
      ));
    }
  }
  for (const x of [data.boundsMin[0], data.boundsMax[0]]) {
    for (const y of [data.boundsMin[1], data.boundsMax[1]]) {
      for (const z of [data.boundsMin[2], data.boundsMax[2]]) {
        boundingRadius = Math.max(boundingRadius, Math.hypot(
          x - (centre[0] as number), y - (centre[1] as number), z - (centre[2] as number)));
      }
    }
  }
  let lengthSum = 0;
  for (let guide = 0; guide < data.guideCount; guide++) lengthSum += guideLength(data, guide);
  const averageGuideLength = lengthSum / data.guideCount;
  const diameter = 2 * boundingRadius;
  const constraints: StrandHairLodProjection["constraints"] = [];
  const switchDiameterPx: number[] = [];
  for (let tier = 0; tier < data.lods.length - 1; tier++) {
    const lod = data.lods[tier] as StrandHairData["lods"][number];
    const averageSegmentLength = averageGuideLength / lod.segments;
    // At this projected groom/head diameter the outgoing tier's average segment is 2.5 px.
    // Below it, halving segment count changes sub-pixel curvature rather than the silhouette.
    const segmentDiameterPx = MAX_SEGMENT_PIXELS_AT_SWITCH * diameter / Math.max(averageSegmentLength, 1e-9);
    // Ribbons are already stochastic below one pixel. A wider next-tier ribbon is invisible only
    // after the outgoing physical root width is also sub-pixel.
    const widthDiameterPx = MAX_ROOT_WIDTH_PIXELS_AT_SWITCH * diameter /
      Math.max(data.baseWidth * lod.widthScale, 1e-9);
    // A prefix strand subset is spatially safe once the outgoing tier averages >=1 root per pixel.
    // Groom generation uses seeded, spatially distributed children; it does not sort by scalp patch.
    const densityDiameterPx = 2 * Math.sqrt(lod.strands / (Math.PI * MAX_STRANDS_PER_PIXEL_AT_SWITCH));
    const measuredDiameterPx = MEASURED_EQUIVALENT_DIAMETER_PX[Math.min(
      tier,
      MEASURED_EQUIVALENT_DIAMETER_PX.length - 1,
    )] as number;
    const raw = Math.min(segmentDiameterPx, widthDiameterPx, densityDiameterPx, measuredDiameterPx);
    const previous = switchDiameterPx[tier - 1];
    const threshold = previous === undefined ? raw : Math.min(raw, previous * 0.9);
    constraints.push({ segmentDiameterPx, widthDiameterPx, densityDiameterPx });
    switchDiameterPx.push(threshold);
  }
  return { boundingRadius, averageGuideLength, switchDiameterPx, constraints };
}

