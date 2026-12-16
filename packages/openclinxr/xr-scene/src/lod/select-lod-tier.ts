/** Distance-based LOD selection shared by strand hair and humanoid bodies. Pure; no three import. */

export type SelectLodTierOptions = {
  /**
   * XR presentation. Rendering runs on a server GPU and streams to the headset (OpenCloudXR),
   * so presenting selects by distance exactly as desktop does unless presentingMinTier is set.
   */
  presenting?: boolean;
  /** Minimum tier while presenting. Defaults to 0: presenting never coarsens on its own. */
  presentingMinTier?: number;
  /** Outward (coarsening) hysteresis multiplier. Defaults to 1.1. */
  out?: number;
  /** Inward (refining) hysteresis multiplier. Defaults to 0.9. */
  in?: number;
};

/**
 * Pick tier 0 while nearest, then progressively coarser tiers. `thresholdsM[i]` is the
 * maximum centre-to-camera distance of tier i and must ascend; the final tier is unbounded.
 * Starting at `current`, step out while past `thresholdsM[t] * out` and step back in while
 * below `thresholdsM[t - 1] * in`. A negative `current` is a first pick with no hysteresis.
 * Empty thresholds always return 0.
 */
export function selectLodTier(
  distanceM: number,
  thresholdsM: readonly number[],
  current: number,
  opts?: SelectLodTierOptions,
): number {
  if (thresholdsM.length === 0) return 0;
  const out = opts?.out ?? 1.1;
  const inward = opts?.in ?? 0.9;
  const floor = opts?.presenting ? (opts.presentingMinTier ?? 0) : 0;
  const last = thresholdsM.length;
  const applyFloor = (candidate: number): number => Math.min(Math.max(candidate, floor), last);
  if (!(current >= 0)) {
    let tier = last;
    for (let i = 0; i < thresholdsM.length; i++) {
      if (distanceM <= (thresholdsM[i] as number)) {
        tier = i;
        break;
      }
    }
    return applyFloor(tier);
  }
  let tier = Math.min(Math.max(Math.trunc(current), 0), last);
  while (tier < last && distanceM > (thresholdsM[tier] as number) * out) tier++;
  while (tier > 0 && distanceM < (thresholdsM[tier - 1] as number) * inward) tier--;
  return applyFloor(tier);
}

/**
 * Solve `2 * atan(radiusM / d) / fovYRad * viewportPx = px` for the centre-to-camera
 * distance d at which a bound of `radiusM` projects to `px` vertical pixels.
 */
export function distanceForProjectedPx(
  radiusM: number,
  px: number,
  fovYRad: number,
  viewportPx: number,
): number {
  if (!(fovYRad > 0 && fovYRad < Math.PI)) {
    throw new Error("select-lod-tier: vertical fov must be in (0, pi)");
  }
  if (!(viewportPx > 0)) throw new Error("select-lod-tier: viewport height must be positive");
  if (!(radiusM > 0)) return 0;
  if (!(px > 0)) return Infinity;
  const halfAngle = (px * fovYRad) / (2 * viewportPx);
  if (!(halfAngle < Math.PI / 2)) return 0;
  return radiusM / Math.tan(halfAngle);
}
