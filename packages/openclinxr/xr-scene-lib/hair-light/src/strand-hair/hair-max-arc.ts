/** Rest-guide arc measurement (split from strand-hair.ts). */

import type { StrandHairData } from "@openclinxr/xr-strand-hair";
import { SCALP_BOUND_MAX_GUIDE_ARC_M } from "./hair-visibility.js";

/** Longest rest-guide polyline arc in metres, from guide XYZ only. */
function maxRestGuideArcM(data: StrandHairData): number {
  const pointsPerGuide = data.pointsPerGuide;
  const guides = data.guides;
  let maximum = 0;
  for (let g = 0; g < data.guideCount; g++) {
    const base = g * pointsPerGuide * 4;
    let arc = 0;
    for (let i = 1; i < pointsPerGuide; i++) {
      const a = base + i * 4;
      const dx = (guides[a] as number) - (guides[a - 4] as number);
      const dy = (guides[a + 1] as number) - (guides[a - 3] as number);
      const dz = (guides[a + 2] as number) - (guides[a - 2] as number);
      arc += Math.hypot(dx, dy, dz);
    }
    if (arc > maximum) maximum = arc;
  }
  return maximum;
}

/**
 * Scalp-bound short hair: every authored LOD is static and every rest guide
 * is at most 50 mm of arc, so the groom lies on the scalp it was fitted to
 * and body-capsule projection would only displace its roots. Immutable
 * groom data only — runtime physics options never exempt a groom, and a
 * dynamic groom does not become scalp-bound on its static far LOD.
 */
export function isScalpBoundShortHair(data: StrandHairData): boolean {
  if (data.lods.length === 0 || !data.lods.every((lod) => !lod.physics)) return false;
  // 1e-9 m absorbs float32 storage of a guide whose true arc is exactly 50 mm.
  return maxRestGuideArcM(data) <= SCALP_BOUND_MAX_GUIDE_ARC_M + 1e-9;
}
