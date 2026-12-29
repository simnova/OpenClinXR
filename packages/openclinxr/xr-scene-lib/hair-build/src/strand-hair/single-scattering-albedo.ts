/** RGB single-scattering albedo from a fibre material record (split from hair-multiple-scattering.ts). */

import type { FibreMaterialRecord } from "@xr-scene-lib/hair-light";
import { fibreKernel } from "@xr-scene-lib/hair-light";

export function fail(message: string): never {
  throw new Error(`multiple scattering: ${message}`);
}

export function assertRgb(v: readonly number[], label: string, nonNegative: boolean): void {
  if (v.length !== 3) fail(`${label} needs 3 channels`);
  for (let c = 0; c < 3; c++) {
    const x = v[c] as number;
    if (!Number.isFinite(x)) fail(`${label}[${c}] is not finite (${String(x)})`);
    if (nonNegative && x < 0) fail(`${label}[${c}] is negative (${String(x)})`);
  }
}

export type MaterialForAlbedo = Pick<FibreMaterialRecord, "absorptionSigmaA" | "ior" | "cuticleTiltRad" | "longitudinalVariance" | "azimuthalScale">;

/**
 * RGB single-scattering albedo: Chiang lobe attenuations Ap summed and
 * averaged over h and sin(theta_o) (deterministic midpoint quadrature).
 * With transmission off only the reflection lobe contributes (the
 * `transmission` ablation control of both consumers).
 */
export function singleScatteringAlbedo(material: MaterialForAlbedo, opts?: { transmissionOn?: boolean | undefined }): [number, number, number] {
  assertRgb(material.absorptionSigmaA, "sigmaA", true);
  if (!Number.isFinite(material.ior) || !(material.ior > 1)) fail(`ior ${String(material.ior)} must be > 1`);
  const transmissionOn = opts?.transmissionOn !== false;
  const nH = 8, nS = 8;
  const acc: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < nS; i++) {
    const sinO = -1 + (2 * (i + 0.5)) / nS;
    for (let j = 0; j < nH; j++) {
      const h = -1 + (2 * (j + 0.5)) / nH;
      const k = fibreKernel({
        sigmaA: material.absorptionSigmaA, ior: material.ior, tiltRad: material.cuticleTiltRad,
        longitudinalVariance: material.longitudinalVariance, azimuthalScale: material.azimuthalScale,
        sinThetaO: sinO, h, sinThetaI: 0, psiI: 0, transmissionOn,
      });
      const lobes = transmissionOn ? k.attenuation : [k.attenuation[0]];
      for (const ap of lobes) for (let c = 0; c < 3; c++) acc[c] = (acc[c] as number) + (ap[c] as number);
    }
  }
  const n = nS * nH;
  const out = acc.map((v) => Math.min(1, Math.max(0, v / n))) as [number, number, number];
  for (let c = 0; c < 3; c++) if (!Number.isFinite(out[c] as number)) fail("albedo is not finite");
  return out;
}
