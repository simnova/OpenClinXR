/**
 * A26 S1: parity shim. The shared Chiang kernel now lives in the
 * runtime-owned strand-hair/fibre-scattering.ts; re-exported here so
 * existing parity imports are unchanged.
 */
export type { FibreKernelInput, FibreKernelResult } from "../strand-hair/fibre-scattering.js";
export {
  besselI0,
  clamp11,
  dielectricFresnel,
  fibreKernel,
  fibreKernelForMaterial,
  integrateKernelUniform,
  logBesselI0,
  longitudinalMp,
  azimuthalNp,
  wrapAnglePi,
} from "../strand-hair/fibre-scattering.js";
