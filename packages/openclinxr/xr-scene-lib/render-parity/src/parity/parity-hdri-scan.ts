/**
 * A26 S1: parity shim. The shared HDRI directional sampler now lives in the
 * runtime-owned strand-hair/hdri-scan.ts; re-exported here so existing
 * parity imports are unchanged.
 */
export type { EnvDirectionSamples, EnvSampleOptions, HdriBrightest } from "@xr-scene-lib/hair-light";
export {
  brightestDirection,
  brightestFromLuminance,
  buildEnvDirectionSamples,
  halton,
  hdrLuminanceHalfRgba,
  hdrRgbHalfRgba,
  keyLightFromLuminance,
} from "@xr-scene-lib/hair-light";
