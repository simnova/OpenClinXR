/**
 * A26 S1: parity shim. The shared HDRI directional sampler now lives in the
 * runtime-owned strand-hair/hdri-scan.ts; re-exported here so existing
 * parity imports are unchanged.
 */
export type { EnvDirectionSamples, EnvSampleOptions, HdriBrightest } from "../strand-hair/hdri-scan.js";
export {
  brightestFromLuminance,
  buildEnvDirectionSamples,
  halton,
  hdrLuminanceHalfRgba,
  hdrRgbHalfRgba,
  keyLightFromLuminance,
} from "../strand-hair/hdri-scan.js";
