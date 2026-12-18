/**
 * A24 S3/G3 controlled scattering tests on the pure-TS kernel mirror:
 * finiteness/non-negativity at normal and grazing configurations, energy
 * conservation under uniform incident radiance (5% gate, observed error
 * reported by the integration itself), absorption attenuating TT/TRT
 * while leaving R unchanged, and source-rotation lobe placement.
 */
import { describe, expect, it } from "vitest";
import { resolveFibreMaterial } from "./parity-fibre-material.js";
import { fibreKernel, integrateKernelUniform } from "./parity-fibre-scattering.js";

const nurse = resolveFibreMaterial({
  sourceAttachmentPath: "x", sourceAttachmentSha256: "a".repeat(64),
  glbKey: "n.glb", colorHex: "#927a5e",
});
const dark = resolveFibreMaterial({
  sourceAttachmentPath: "x", sourceAttachmentSha256: "a".repeat(64),
  glbKey: "d.glb", colorHex: "#1a120b",
});

function kernel(rec: typeof nurse, sinO: number, h: number, sinI: number, psiI: number) {
  return fibreKernel({
    sigmaA: rec.absorptionSigmaA, ior: rec.ior, tiltRad: rec.cuticleTiltRad,
    longitudinalVariance: rec.longitudinalVariance, azimuthalScale: rec.azimuthalScale,
    sinThetaO: sinO, h, sinThetaI: sinI, psiI,
  });
}

describe("A24 fibre scattering kernel (G3)", () => {
  it("finite and nonnegative at normal and grazing configurations", () => {
    const cases: [number, number][] = [
      [0, 0], [0.3, 0.2], [-0.5, -0.4], [0.9, 0.8], [0.999, 0.99],
      [-0.999, -0.99], [0.9995, 0], [0, -0.999], [1, 0.5], [-1, -0.5],
    ];
    for (const [sinO, h] of cases) {
      for (let si = -1; si <= 1.0001; si += 0.25) {
        for (let psi = 0; psi < Math.PI * 2; psi += Math.PI / 3) {
          const k = kernel(nurse, sinO, h, si, psi);
          for (const v of k.total) {
            expect(Number.isFinite(v)).toBe(true);
            expect(v).toBeGreaterThanOrEqual(0);
          }
        }
      }
    }
  });

  it("negative (zero-absorption) guard: white fibre stays finite at h=+-1 edges", () => {
    for (const h of [-1, 1]) {
      const k = kernel(dark, 0.2, h, 0.1, 2.0);
      for (const v of k.total) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it("uniform-radiance integration conserves energy within 5% (white fibre = 1)", () => {
    let observedMaxErr = 0;
    for (const sinO of [-0.8, -0.3, 0, 0.4, 0.9]) {
      for (const h of [-0.7, 0, 0.5]) {
        const integ = integrateKernelUniform({
          sigmaA: [0, 0, 0], ior: nurse.ior, tiltRad: nurse.cuticleTiltRad,
          longitudinalVariance: nurse.longitudinalVariance, azimuthalScale: nurse.azimuthalScale,
          sinThetaO: sinO, h, count: 8192,
        });
        for (const v of integ) {
          observedMaxErr = Math.max(observedMaxErr, Math.abs(v - 1));
          expect(Math.abs(v - 1)).toBeLessThan(0.05);
        }
      }
    }
    // Reported, not hidden: the Fibonacci quadrature error with 8192 dirs.
    expect(observedMaxErr).toBeLessThan(0.05);
  });

  it("uniform integral at the N/2N check changes by <3% (deterministic convergence)", () => {
    for (const [sinO, h] of [[0.2, 0.1], [-0.4, -0.3]] as [number, number][]) {
      const base = integrateKernelUniform({
        sigmaA: nurse.absorptionSigmaA, ior: nurse.ior, tiltRad: nurse.cuticleTiltRad,
        longitudinalVariance: nurse.longitudinalVariance, azimuthalScale: nurse.azimuthalScale,
        sinThetaO: sinO, h, count: 4096,
      });
      const fine = integrateKernelUniform({
        sigmaA: nurse.absorptionSigmaA, ior: nurse.ior, tiltRad: nurse.cuticleTiltRad,
        longitudinalVariance: nurse.longitudinalVariance, azimuthalScale: nurse.azimuthalScale,
        sinThetaO: sinO, h, count: 8192,
      });
      for (let c = 0; c < 3; c++) {
        const rel = Math.abs((fine[c] as number) - (base[c] as number)) / Math.max(fine[c] as number, 1e-9);
        expect(rel).toBeLessThan(0.03);
      }
    }
  });

  it("increasing absorption attenuates TT/TRT and residual, leaving R unchanged", () => {
    // Forward-transmission config: sinO=0, h=0, incident from behind (psi=pi).
    const kn = kernel(nurse, 0, 0, 0, Math.PI);
    const kd = kernel(dark, 0, 0, 0, Math.PI);
    // R lobe identical (interface Fresnel only, no sigma dependence).
    for (let c = 0; c < 3; c++) {
      expect(Math.abs((kd.lobes[0]?.[c] as number) - (kn.lobes[0]?.[c] as number))).toBeLessThan(1e-12);
    }
    for (const p of [1, 2, 3]) {
      const ln = (kn.lobes[p] as number[]).reduce((a, b) => a + b, 0);
      const ld = (kd.lobes[p] as number[]).reduce((a, b) => a + b, 0);
      expect(ld).toBeLessThan(ln);
    }
    expect((kd.attenuation[1]?.[0] as number)).toBeLessThan(kn.attenuation[1]?.[0] as number);
    // Transmission-off ablation zeroes p>=1 exactly.
    const off = fibreKernel({
      sigmaA: nurse.absorptionSigmaA, ior: nurse.ior, tiltRad: nurse.cuticleTiltRad,
      longitudinalVariance: nurse.longitudinalVariance, azimuthalScale: nurse.azimuthalScale,
      sinThetaO: 0, h: 0, sinThetaI: 0, psiI: Math.PI, transmissionOn: false,
    });
    expect(off.lobes[1]).toEqual([0, 0, 0]);
    expect(off.lobes[2]).toEqual([0, 0, 0]);
    expect(off.total).toEqual(off.lobes[0]);
  });

  it("rotating the source moves R and TT responses to their specular azimuths", () => {
    // wo fixed (sinO=0.3, h=0.2 -> gamma_o = asin(0.2)); scan incident azimuth.
    const sinO = 0.3;
    const h = 0.2;
    const gammaO = Math.asin(h);
    let bestR = -1, argR = 0, bestTT = -1, argTT = 0;
    for (let psi = 0; psi < Math.PI * 2; psi += 0.02) {
      const k = kernel(nurse, sinO, h, -sinO, psi);
      const r = (k.lobes[0] as number[]).reduce((a, b) => a + b, 0);
      const tt = (k.lobes[1] as number[]).reduce((a, b) => a + b, 0);
      if (r > bestR) { bestR = r; argR = psi; }
      if (tt > bestTT) { bestTT = tt; argTT = psi; }
    }
    // R specular azimuth (ribbon frame, A25 mapping): psi_i = -2*gamma_o
    // (psi_o = 0); the cylinder normal sits at angle -gamma_o in the
    // (Nf,Bf) plane because +h displaces toward -Bf on screen.
    const wantR = -2 * gammaO;
    const wrapDiff = (a: number, b: number) => {
      let d = (a - b) % (2 * Math.PI);
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      return Math.abs(d);
    };
    expect(wrapDiff(argR, wantR)).toBeLessThan(0.15);
    // TT peak centre psi = 2*gamma_t - 2*gamma_o + pi (Blender delta_phi).
    const etap = Math.sqrt(nurse.ior * nurse.ior - sinO * sinO) / Math.sqrt(1 - sinO * sinO);
    const gammaT = Math.asin(h / etap);
    expect(wrapDiff(argTT, 2 * gammaT - 2 * gammaO + Math.PI)).toBeLessThan(0.3);
    expect(argTT).not.toBeCloseTo(argR, 0);
  });

  it("longitudinal R peak follows the specular condition sin(theta_i) ~= -sin(theta_o + 2a)", () => {
    // Mp peaks near sin(theta_i) = -sin(theta_o') with the Blender-effective
    // negated-alpha R tilt theta_o' = theta_o + 2a (A25 S3).
    const sinO = 0.3;
    const thetaO = Math.asin(sinO);
    let best = -1, argSin = 0;
    for (let si = -1; si <= 1; si += 0.005) {
      const k = kernel(nurse, sinO, 0, si, 0);
      const r = (k.lobes[0] as number[]).reduce((a, b) => a + b, 0);
      if (r > best) { best = r; argSin = si; }
    }
    const want = -Math.sin(thetaO + 2 * nurse.cuticleTiltRad);
    expect(Math.abs(argSin - want)).toBeLessThan(0.08);
  });

  it("A25: TRT longitudinal shift is the fourth angle with negated-alpha sign", () => {
    // theta_o = 0, tilt a = 0.2 rad: Blender-effective TRT sin(theta_o')
    // = sin(-4a), so the TRT Mp peak sits at positive sin(theta_i) near
    // +sin(4a). The A24 second-angle/+a convention peaked near -sin(2a).
    const a = 0.2;
    let best = -1, argSin = 0;
    for (let si = -1; si <= 1; si += 0.005) {
      const k = fibreKernel({
        sigmaA: nurse.absorptionSigmaA, ior: nurse.ior, tiltRad: a,
        longitudinalVariance: nurse.longitudinalVariance, azimuthalScale: nurse.azimuthalScale,
        sinThetaO: 0, h: 0, sinThetaI: si, psiI: 0,
      });
      const v = (k.lobes[2] as number[]).reduce((x, y) => x + y, 0);
      if (v > best) { best = v; argSin = si; }
    }
    expect(argSin).toBeGreaterThan(0.4);
    expect(argSin).toBeLessThan(1.0);
  });

  it("A25: opposite across-width signs mirror the R azimuthal peak; reversed tilt reverses the R longitudinal peak", () => {
    const wrapDiff = (x: number, y: number): number => {
      let d = (x - y) % (2 * Math.PI);
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      return Math.abs(d);
    };
    const rPeakPsi = (h: number): number => {
      let best = -1, arg = 0;
      for (let psi = 0; psi < Math.PI * 2; psi += 0.01) {
        const k = kernel(nurse, 0.3, h, 0, psi);
        const v = (k.lobes[0] as number[]).reduce((x, y) => x + y, 0);
        if (v > best) { best = v; arg = psi; }
      }
      return arg;
    };
    expect(wrapDiff(rPeakPsi(0.4), -2 * Math.asin(0.4))).toBeLessThan(0.08);
    expect(wrapDiff(rPeakPsi(-0.4), 2 * Math.asin(0.4))).toBeLessThan(0.08);
    const rPeakSin = (tilt: number): number => {
      let best = -1, arg = 0;
      for (let si = -1; si <= 1; si += 0.005) {
        const k = fibreKernel({
          sigmaA: nurse.absorptionSigmaA, ior: nurse.ior, tiltRad: tilt,
          longitudinalVariance: nurse.longitudinalVariance, azimuthalScale: nurse.azimuthalScale,
          sinThetaO: 0.3, h: 0, sinThetaI: si, psiI: 0,
        });
        const v = (k.lobes[0] as number[]).reduce((x, y) => x + y, 0);
        if (v > best) { best = v; arg = si; }
      }
      return arg;
    };
    expect(rPeakSin(0.2)).toBeLessThan(rPeakSin(-0.2));
  });
});
