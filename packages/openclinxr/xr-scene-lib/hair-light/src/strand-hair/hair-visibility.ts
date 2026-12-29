/** Hair visibility/occlusion constants and hemisphere radiance (split from strand-hair.ts). */

/** World-space width of the soft analytic skull-shadow edge. */
export const SKULL_SHADOW_PENUMBRA_M = 0.0035;
/** Compensates the normalised-ellipsoid ambient approximation against the shipped bob response. */
export const SKULL_AMBIENT_COMPENSATION = 1.3;
/** Transmittance cap: one visual surface layer cannot exceed this escape probability; sparse tips do not saturate to 1. */
export const HAIR_TRANSMITTANCE_CAP = 0.38;
/** Proximal (near-scalp) transmittance cap (H7, tied-flat grooms only from H8): see hairTransmittanceCap in the fragment shader. */
export const PROXIMAL_TRANSMITTANCE_CAP = 0.02;
/** Root darkening floor: proximal strands are shadowed by scalp mass (see occlusion term), rootAO only adds the contact gradient. */
export const ROOT_AO_FLOOR = 0.7;
/** Ambient/multi-scatter floor next to the body (neck/shoulder capsules); full value 5 cm clear of the body. */
export const BODY_OCCLUSION_FLOOR = 0.5;
export const BODY_OCCLUSION_RANGE_M = 0.04;
/** Maximum rest-guide polyline arc for a scalp-bound short groom (A11); see isScalpBoundShortHair. */
export const SCALP_BOUND_MAX_GUIDE_ARC_M = 0.05;

/**
 * A27 CPU mirror of the advanced shader's directionally integrated ambient
 * field (advHemiRadiance + per-lobe-centre visibility in
 * advancedRenderFragment). Radiance convention: three's hemisphere
 * irradiance E equals pi*L0 for a uniform field, so L(wi) = E(wi)/pi with
 * E(wi) = intensity * mix(ground, sky, wi.y*0.5+0.5) (wi world Y; the shader
 * evaluates the same mix in view space, where the hemisphere up vector sits).
 */
export function hemisphereRadianceForDirection(args: {
  sky: readonly [number, number, number];
  ground: readonly [number, number, number];
  intensity: number;
  wiWorld: readonly [number, number, number];
}): [number, number, number] {
  const l = Math.hypot(...args.wiWorld) || 1;
  const wy = (args.wiWorld[1] as number) / l;
  const f = wy * 0.5 + 0.5;
  return [0, 1, 2].map((c) => {
    const e = (args.ground[c] as number) * (1 - f) + (args.sky[c] as number) * f;
    return (e * args.intensity) / Math.PI;
  }) as [number, number, number];
}
