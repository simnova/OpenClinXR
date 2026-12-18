/**
 * A26 S1: parity shim. The shared Chiang kernel now lives in the
 * runtime-owned strand-hair/fibre-scattering.ts; re-exported here so
 * existing parity imports are unchanged.
 */
export * from "../strand-hair/fibre-scattering.js";
