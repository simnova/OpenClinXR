/** Baked occlusion grid encoding (split from strand-hair.ts). */

import { DataUtils, HalfFloatType } from "three";

/** Texel type of the baked occlusion grid textures. */
export const HAIR_OCCLUSION_TEXEL_TYPE = HalfFloatType;

/**
 * Encode baked transmittance (RGBA, 0..1) for the occlusion grid textures.
 * Half floats: 8-bit linear quantisation sent every transmittance below
 * 1/510 to exactly 0, so deep strands lost the direct, multi and indirect
 * lift over the multi-scatter baseline and read as dark 2.5 m speckles.
 * Half precision keeps a continuous non-zero value (subnormal step 6e-8)
 * and stays linear-filterable in WebGL2.
 */
export function encodeHairOcclusionGrid(transmittance: Float32Array): Uint16Array {
  const out = new Uint16Array(transmittance.length);
  for (let i = 0; i < transmittance.length; i++) out[i] = DataUtils.toHalfFloat(transmittance[i] as number);
  return out;
}
