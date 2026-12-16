import type { StrandHairData } from "./strand-hair-file.js";

/** CPU simulation work assigned to each visual LOD slot. */
export type StrandHairSimLod = {
  /** Fixed solver frequency; display cadence is handled by the caller. */
  substepHz: number;
  /** Publish one simulation request per this many display frames. */
  cadence: number;
};

/**
 * Measured on the shipped 580-guide bobs and the 5961x48 pony groom. Keeping
 * at most 256 spatially distributed guides and 20 control points makes solver
 * cost depend on visible motion complexity instead of source tessellation.
 * Both simulated tiers share that topology, so L0/L1 switches preserve state.
 */
export const STRAND_HAIR_SIM_TOPOLOGY = {
  maxSimGuides: 256,
  maxSimPoints: 20,
} as const;

/** Keep ordinary grooms exact; apply the guide cap only once source density exceeds useful motion detail. */
export function strandHairSimTopology(data: Pick<StrandHairData, "guideCount">): {
  maxSimGuides: number;
  maxSimPoints: number;
} {
  return {
    maxSimGuides: Math.min(data.guideCount, STRAND_HAIR_SIM_TOPOLOGY.maxSimGuides),
    maxSimPoints: STRAND_HAIR_SIM_TOPOLOGY.maxSimPoints,
  };
}

/**
 * L0 follows every display frame at 90 Hz. Off-headset L1 preserves the
 * gravity-preload's 180 Hz integration and publishes every fifth display
 * frame (seventh when full groom publication exceeds 100k points). The cadence
 * amortizes the measured full-resolution reconstruction/upload floor;
 * accumulated dt and rigid carry keep motion in real time. Inside a presenting
 * XR session L1 is the near tier and publishes every 2nd frame (45 Hz at
 * 90 Hz display). L2+ are frozen and therefore perform neither CPU simulation
 * nor guide-texture upload.
 */
export function strandHairSimLod(
  lodIndex: number,
  data?: Pick<StrandHairData, "guideCount" | "pointsPerGuide">,
  presenting = false,
): StrandHairSimLod | null {
  if (lodIndex <= 0) return { substepHz: 90, cadence: 1 };
  // Above 100k published guide-points, reconstruction/upload—not solving—is the floor.
  if (lodIndex === 1) {
    if (presenting) return { substepHz: 180, cadence: 2 };
    return {
      substepHz: 180,
      cadence: data && data.guideCount * data.pointsPerGuide > 100_000 ? 7 : 5,
    };
  }
  return null;
}

