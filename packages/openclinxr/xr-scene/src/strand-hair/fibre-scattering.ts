/**
 * A24 S3: Chiang et al. 2016 single-fibre scattering kernel (Marschner
 * R/TT/TRT + residual), implemented independently from the published model
 * equations (PBRT v4 §9.9, "Scattering from Hair"; verified against the
 * installed Blender 5.2.2 Cycles Chiang closure, read for verification
 * only — no code copied). A26 S1: runtime-owned shared kernel; this pure-TS
 * mirror is the exact mathematics the shared GLSL (strand-hair/fibre-glsl.ts,
 * consumed by both parity-advanced-hair.ts and strand-hair.ts) implements;
 * unit tests exercise this
 * mirror (finiteness, energy conservation under uniform radiance,
 * absorption response, lobe placement) and the shader source is pinned by
 * source-level regression tests.
 *
 * Frame: x = fibre tangent T. A direction w has longitudinal inclination
 * sin(theta) = w.T (theta in [-pi/2, pi/2], the signed angle from the
 * normal plane), cos(theta) = sqrt(1-sin^2) (magnitude of the perp
 * projection). Azimuth psi is measured in the normal plane from the
 * ribbon-facing direction Nf = normalize(V - T (V.T)) (the outgoing perp
 * direction, so psi_o = 0 whenever V is not parallel to T) toward
 * Bf = normalize(T x Nf). h in [-1,1] is the across-width coordinate of
 * the fragment (sin(gamma_o)).
 *
 * A25 S3 coordinate mapping to the installed Blender 5.2.2 Chiang closure
 * (read for verification; equations re-derived, no code copied). Blender's
 * local frame is X = T (dPdu, root->tip, same sense as here), Yb =
 * normalize(T x V) = Bf, Zb = normalize(X x Yb) = -Nf. A fragment at
 * ribbon coordinate h is displaced along the screen-space perp direction,
 * whose 3D direction is -Bf (perp in NDC = cross(V,T) direction), so its
 * cylinder normal is cos(gamma_o) Nf - sin(gamma_o) Bf. Substituting into
 * Blender's round-curve h = dot(cross(Ng,X),Zb) gives h_Blender = h here
 * (gamma_o, gamma_t therefore carry over unchanged), while Blender's
 * azimuth phi_b(w) = atan2(w.Zb, w.Yb) = psi(w) - pi/2, so azimuthal
 * differences coincide: a lobe peaking at phi_i-phi_o = delta_phi in
 * Blender peaks at psi_i-psi_o = delta_phi here (physical check, R lobe:
 * mirroring Vperp about the cylinder normal at angle -gamma_o in the
 * (Nf,Bf) plane puts the specular azimuth at -2 gamma_o). Blender negates
 * the supplied cuticle angle at closure setup (alpha_b = -alpha_supplied)
 * and its hair_alpha_angles then shift sin(theta_o) by +2a (R), -a (TT)
 * and -4a (TRT) for a positive supplied tilt a; the rotations below are
 * that effective convention, including the fourth-angle TRT shift.
 *
 * Kernel K(wi, wo) = sum_p Ap_p * Mp_p(theta_i, theta_o'_p) * Np_p(dpsi),
 * p = 0..3 (R, TT, TRT, residual sum). Integrated against solid angle
 * (d_omega = cos(theta_i) dtheta_i dpsi), Mp is normalised over theta_i
 * and Np over psi, so a uniform incident radiance L gives outgoing
 * L * sum(Ap) exactly (white fibre: sum(Ap) = 1). Ap uses dielectric
 * Fresnel at cos(theta_o)cos(gamma_o) and Beer-Lambert segment
 * transmittance T_r = exp(-sigmaA * 2 cos(gamma_t)/cos(theta_t)) with the
 * Snell-refracted gamma_t/theta_t (Cycles convention, dimensionless path
 * in fibre diameters). Cuticle tilt shifts theta_o per lobe with the
 * Blender-effective (negated-alpha) convention (R: +2a, TT: -a,
 * TRT: -4a in the sin/cos rotations below; residual unshifted).
 * Azimuthal centres use the specular deflection Phi_p = 2p*gamma_t -
 * 2*gamma_o + p*pi directly: psi_i-psi_o peaks at Phi_p (see mapping
 * above; psi_o cancels).
 *
 * Approximations (documented, per brief): p >= 4 folded into the residual
 * term with uniform azimuthal distribution; the residual longitudinal
 * variance equals the TRT variance. No diffuse term (Chiang has none).
 */
import type { FibreMaterialRecord } from "./fibre-material.js";

export type FibreKernelInput = {
  sigmaA: readonly [number, number, number];
  ior: number;
  tiltRad: number;
  longitudinalVariance: number;
  azimuthalScale: number;
  /** sin(theta_o) = V.T, in [-1, 1]. */
  sinThetaO: number;
  /** Across-width coordinate h = sin(gamma_o), in [-1, 1]. */
  h: number;
  /** Incident direction (toward source) in the frame above. */
  sinThetaI: number;
  psiI: number;
  /** Outgoing azimuth in this frame (0 in the ribbon-facing frame). */
  psiO?: number | undefined;
  transmissionOn?: boolean | undefined;
};

export type FibreKernelResult = {
  total: [number, number, number];
  /** [R, TT, TRT, residual] per channel. */
  lobes: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]];
  attenuation: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]];
  fresnel: number;
  segmentTransmittance: [number, number, number];
};

export function clamp11(x: number): number {
  return Math.min(1, Math.max(-1, x));
}

export function wrapAnglePi(a: number): number {
  let x = a % (2 * Math.PI);
  if (x > Math.PI) x -= 2 * Math.PI;
  if (x < -Math.PI) x += 2 * Math.PI;
  return x;
}

/** Exact dielectric Fresnel reflectance (unpolarised), air -> eta. */
export function dielectricFresnel(cosI: number, eta: number): number {
  const c = Math.min(1, Math.max(0, cosI));
  const sin2t = (1 - c * c) / (eta * eta);
  if (sin2t >= 1) return 1;
  const cosT = Math.sqrt(1 - sin2t);
  const rs = ((c - eta * cosT) / (c + eta * cosT)) ** 2;
  const rp = ((eta * c - cosT) / (eta * c + cosT)) ** 2;
  return 0.5 * (rs + rp);
}

/** Modified Bessel I0 via its power series (own implementation). */
export function besselI0(x: number): number {
  const x2 = (x * x) / 4;
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 60; k++) {
    term *= x2 / (k * k);
    sum += term;
    if (term < sum * 1e-16) break;
  }
  return sum;
}

/** log I0(x) for x >= 0: series if x <= 12, asymptotic expansion above. */
export function logBesselI0(x: number): number {
  const ax = Math.abs(x);
  if (ax <= 12) return Math.log(besselI0(ax));
  // I0(x) ~ e^x/sqrt(2 pi x) * (1 + 1/(8x) + 9/(128 x^2) + ...)
  return ax - 0.5 * Math.log(2 * Math.PI * ax) + Math.log(1 + 1 / (8 * ax) + 9 / (128 * ax * ax));
}

/**
 * Longitudinal scattering Mp (d'Eon et al. form used by Chiang/PBRT):
 * Mp = exp(-sin_i sin_o / v) * I0(cos_i cos_o / v) / (2 v sinh(1/v)),
 * evaluated in log form for v <= 0.1 for numerical stability.
 */
export function longitudinalMp(
  sinI: number, cosI: number, sinO: number, cosO: number, v: number,
): number {
  const vv = Math.max(v, 1e-4);
  const a = (cosI * cosO) / vv;
  const b = (sinI * sinO) / vv;
  if (vv <= 0.1) {
    // exp(logI0(a) - b - 1/v + ln(2) + ln(1/(2v))) — the log(2) cancels the
    // 2 in ln(2v), leaving -ln(v); written expanded for parity with GLSL.
    return Math.exp(logBesselI0(a) - b - 1 / vv + Math.LN2 - Math.log(2 * vv));
  }
  return (Math.exp(-b) * besselI0(a)) / (Math.sinh(1 / vv) * 2 * vv);
}

/** Trimmed logistic azimuthal distribution Np over dpsi in [-pi, pi]. */
export function azimuthalNp(dphi: number, s: number): number {
  const ss = Math.max(s, 1e-4);
  const e = Math.exp(-Math.abs(dphi) / ss);
  const logistic = e / (ss * (1 + e) * (1 + e));
  const cdfMinusPi = 1 / (1 + Math.exp(Math.PI / ss));
  return logistic / Math.max(1 - 2 * cdfMinusPi, 1e-12);
}

export function fibreKernel(input: FibreKernelInput): FibreKernelResult {
  const eta = input.ior;
  const sinO = clamp11(input.sinThetaO);
  const cosO = Math.sqrt(Math.max(0, 1 - sinO * sinO));
  const sinI = clamp11(input.sinThetaI);
  const cosI = Math.sqrt(Math.max(0, 1 - sinI * sinI));
  const h = clamp11(input.h);
  const psiO = input.psiO ?? 0;
  const gammaO = Math.asin(h);
  const cosGammaO = Math.sqrt(Math.max(0, 1 - h * h));
  // Refracted angles (Snell, longitudinal + azimuthal with modified eta').
  const sinThetaT = sinO / eta;
  const cosThetaT = Math.sqrt(Math.max(0, 1 - sinThetaT * sinThetaT));
  const etap = cosO > 1e-6 ? Math.sqrt(Math.max(eta * eta - sinO * sinO, 1e-12)) / cosO : eta;
  const sinGammaT = clamp11(h / etap);
  const cosGammaT = Math.sqrt(Math.max(0, 1 - sinGammaT * sinGammaT));
  const gammaT = Math.asin(sinGammaT);
  const pathLen = (2 * cosGammaT) / Math.max(cosThetaT, 1e-6);
  const segT = input.sigmaA.map((s) => Math.exp(-s * pathLen)) as [number, number, number];
  const f = dielectricFresnel(cosO * cosGammaO, eta);
  const ap0: [number, number, number] = [f, f, f];
  const ap1 = segT.map((t) => (1 - f) * (1 - f) * t) as [number, number, number];
  const ap2 = ap1.map((av, i) => av * (segT[i] as number) * f) as [number, number, number];
  const ap3 = ap2.map((av, i) => {
    const tf = (segT[i] as number) * f;
    return (av * tf) / Math.max(1 - tf, 1e-9);
  }) as [number, number, number];
  const attenuation: FibreKernelResult["attenuation"] = [ap0, ap1, ap2, ap3];
  // Cuticle-tilt rotations of theta_o per lobe (Blender-effective
  // negated-alpha convention): R sin(theta+2a), TT sin(theta-a),
  // TRT sin(theta-4a), residual unshifted.
  const tilt = input.tiltRad;
  const s1 = Math.sin(tilt), c1 = Math.cos(tilt);
  const s2 = 2 * s1 * c1, c2 = c1 * c1 - s1 * s1;
  const s4 = 2 * s2 * c2, c4 = c2 * c2 - s2 * s2;
  const tilted: [number, number][] = [
    [sinO * c2 + cosO * s2, Math.abs(cosO * c2 - sinO * s2)],
    [sinO * c1 - cosO * s1, Math.abs(cosO * c1 + sinO * s1)],
    [sinO * c4 - cosO * s4, Math.abs(cosO * c4 + sinO * s4)],
    [sinO, cosO],
  ];
  const v0 = input.longitudinalVariance;
  const variances = [v0, 0.25 * v0, 4 * v0, 4 * v0];
  const psiDiff = wrapAnglePi(input.psiI - psiO);
  const lobes: FibreKernelResult["lobes"] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const transmissionOn = input.transmissionOn !== false;
  for (let p = 0; p < 4; p++) {
    const [so, co] = tilted[p] as [number, number];
    const mp = longitudinalMp(sinI, cosI, so, co, variances[p] as number);
    let np: number;
    if (p < 3) {
      // Blender delta_phi peaks at phi_i-phi_o = Phi_p; azimuthal
      // differences are frame-invariant under the mapping above.
      const phiP = 2 * p * gammaT - 2 * gammaO + p * Math.PI;
      const centrePsiDiff = phiP;
      np = azimuthalNp(wrapAnglePi(psiDiff - centrePsiDiff), input.azimuthalScale);
    } else {
      np = 1 / (2 * Math.PI);
    }
    const scale = p === 0 || transmissionOn ? mp * np : 0;
    const lobe = lobes[p] as [number, number, number];
    for (let c = 0; c < 3; c++) {
      lobe[c] = (attenuation[p]?.[c] as number) * scale;
    }
  }
  const total: [number, number, number] = [0, 0, 0];
  for (const lobe of lobes) for (let c = 0; c < 3; c++) total[c] = (total[c] as number) + (lobe[c] as number);
  return { total, lobes, attenuation, fresnel: f, segmentTransmittance: segT };
}

/** Convenience: kernel from a resolved material record. */
export function fibreKernelForMaterial(
  rec: FibreMaterialRecord,
  sinThetaO: number, h: number, sinThetaI: number, psiI: number,
  opts?: { psiO?: number; transmissionOn?: boolean },
): FibreKernelResult {
  return fibreKernel({
    sigmaA: rec.absorptionSigmaA, ior: rec.ior, tiltRad: rec.cuticleTiltRad,
    longitudinalVariance: rec.longitudinalVariance, azimuthalScale: rec.azimuthalScale,
    sinThetaO, h, sinThetaI, psiI, psiO: opts?.psiO, transmissionOn: opts?.transmissionOn,
  });
}

/**
 * Numeric integral of K over the full incident sphere (Fibonacci, equal
 * area) for uniform incident radiance 1. Energy-conservation test hook:
 * for sigmaA = 0 the integral must equal sum(Ap) = 1 per channel.
 */
export function integrateKernelUniform(args: {
  sigmaA: readonly [number, number, number];
  ior: number; tiltRad: number; longitudinalVariance: number; azimuthalScale: number;
  sinThetaO: number; h: number; count: number; transmissionOn?: boolean;
}): [number, number, number] {
  const n = args.count;
  const acc: [number, number, number] = [0, 0, 0];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const sinI = 1 - ((i + 0.5) / n) * 2;
    const psiI = golden * i;
    const k = fibreKernel({
      sigmaA: args.sigmaA, ior: args.ior, tiltRad: args.tiltRad,
      longitudinalVariance: args.longitudinalVariance, azimuthalScale: args.azimuthalScale,
      sinThetaO: args.sinThetaO, h: args.h, sinThetaI: sinI, psiI,
      transmissionOn: args.transmissionOn,
    });
    for (let c = 0; c < 3; c++) acc[c] = (acc[c] as number) + (k.total[c] as number);
  }
  const solidAngle = (4 * Math.PI) / n;
  return acc.map((v) => v * solidAngle) as [number, number, number];
}
