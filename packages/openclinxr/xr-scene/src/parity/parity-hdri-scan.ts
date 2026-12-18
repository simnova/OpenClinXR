/**
 * A26 S1: parity shim. The shared HDRI directional sampler now lives in the
 * runtime-owned strand-hair/hdri-scan.ts; re-exported here so existing
 * parity imports are unchanged.
 */
export * from "../strand-hair/hdri-scan.js";
