/**
 * A26 S1: parity shim. The shared fibre-material implementation now lives in
 * the runtime-owned strand-hair/fibre-material.ts and is consumed by both
 * the production advanced branch and this parity harness. Re-exported here
 * so existing parity imports and hashes are unchanged.
 */
export * from "../strand-hair/fibre-material.js";
