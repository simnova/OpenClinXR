/**
 * A24 S1: ONE authoritative fibre material record, resolved from the exact
 * candidate attachment colour the shipped attachment path consumes
 * (`strand-hair.json[glb].color`, see strand-hair/attach-strand-hair.ts),
 * and consumed by BOTH the advanced three.js parity shader and the Cycles
 * Principled Hair (Chiang) reference. The Python mirror
 * (tools/.../render-parity/fibre_material.py) implements the identical
 * conversion and canonical hash string; the E-local validation compares the
 * hashes recorded by both consumers for each real subject.
 *
 * Mapping (Chiang et al. 2016 reflectance fit, as in the installed Blender
 * 5.2.2 kernel `bsdf_util.h` bsdf_principled_hair_sigma_from_reflectance and
 * PBRT v4 `SigmaAFromReflectance`):
 *   linearRGB = piecewise-sRGB-decode(authored sRGB)   (exactly once)
 *   D(betaN)  = 5.969 - 0.215 b + 2.532 b^2 - 10.73 b^3 + 5.574 b^4 + 0.245 b^5
 *   sigmaA    = (ln(max(linearRGB, EPSILON)) / D(betaN))^2   per channel
 * EPSILON = 1e-6 is the documented zero-reflectance guard: the Blender
 * kernel uses log(max(color, 0)), which is -inf for a black channel; the
 * guard caps sigmaA at (ln 1e-6 / D)^2 (~5.5 at betaN=0.3) instead of
 * propagating inf/NaN into the shader. It does not affect either real
 * subject (linear reflectance >> 1e-6).
 *
 * Shared parameters: longitudinal roughness betaU = 0.3, azimuthal (radial)
 * roughness betaN = 0.3, IOR 1.55, cuticle tilt 2 degrees, coat 0. The
 * DERIVED shader quantities are distinguished in the record:
 * longitudinalVariance v = (0.726 b + 0.812 b^2 + 3.7 b^20)^2 (Chiang
 * beta_m -> v mapping, PBRT v4 §9.9.3) and azimuthalScale
 * s = sqrt(pi/8) * (0.265 b + 1.194 b^2 + 5.372 b^22) (beta_n -> s).
 */

export const FIBRE_MATERIAL_VERSION = 1;
export const FIBRE_REFLECTANCE_EPSILON = 1e-6;
export const FIBRE_BETA_LONGITUDINAL = 0.3;
export const FIBRE_BETA_AZIMUTHAL = 0.3;
export const FIBRE_IOR = 1.55;
export const FIBRE_CUTICLE_TILT_DEG = 2;

export type FibreMaterialRecord = {
  mappingVersion: number;
  materialHash: string;
  sourceAttachmentPath: string;
  sourceAttachmentSha256: string;
  glbKey: string;
  authoredSrgbHex: string;
  authoredSrgb: [number, number, number];
  linearReflectance: [number, number, number];
  absorptionSigmaA: [number, number, number];
  roughnessLongitudinal: number;
  roughnessAzimuthal: number;
  longitudinalVariance: number;
  azimuthalScale: number;
  ior: number;
  cuticleTiltDeg: number;
  cuticleTiltRad: number;
  coat: number;
  reflectanceEpsilon: number;
};

/** Piecewise sRGB decode of one 0..255 channel (exactly once). */
export function srgbChannelToLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function parseAuthoredSrgbHex(hex: string): [number, number, number] {
  const m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex.trim());
  if (!m) throw new Error(`fibre material: authored colour "${hex}" is not #rrggbb — refusing`);
  return [parseInt(m[1] as string, 16), parseInt(m[2] as string, 16), parseInt(m[3] as string, 16)];
}

/** Chiang reflectance-fit denominator D(betaN). */
export function reflectanceDenominator(betaN: number): number {
  const b = betaN;
  return 5.969 - 0.215 * b + 2.532 * b * b - 10.73 * b ** 3 + 5.574 * b ** 4 + 0.245 * b ** 5;
}

export function sigmaAFromLinearReflectance(
  linear: readonly [number, number, number],
  betaN: number = FIBRE_BETA_AZIMUTHAL,
): [number, number, number] {
  const d = reflectanceDenominator(betaN);
  return linear.map((c) => {
    const v = Math.log(Math.max(c, FIBRE_REFLECTANCE_EPSILON)) / d;
    return v * v;
  }) as [number, number, number];
}

/** Chiang beta_m -> longitudinal variance v (PBRT v4 §9.9.3 mapping). */
export function longitudinalVarianceFromBeta(betaU: number): number {
  const x = 0.726 * betaU + 0.812 * betaU * betaU + 3.7 * betaU ** 20;
  return x * x;
}

/** Chiang beta_n -> azimuthal logistic scale s (PBRT v4 §9.9.3 mapping). */
export function azimuthalScaleFromBeta(betaN: number): number {
  return Math.sqrt(Math.PI / 8) * (0.265 * betaN + 1.194 * betaN * betaN + 5.372 * betaN ** 22);
}

function f12(x: number): string {
  return x.toFixed(12);
}

/** Canonical string hashed for the material record (must match fibre_material.py byte-for-byte). */
export function fibreMaterialCanonicalString(rec: Omit<FibreMaterialRecord, "materialHash">): string {
  return [
    "openclinxr-fibre-material/v1",
    `glb=${rec.glbKey}`,
    `attachmentSha256=${rec.sourceAttachmentSha256}`,
    `color=${rec.authoredSrgbHex.toLowerCase()}`,
    `linear=${rec.linearReflectance.map(f12).join(",")}`,
    `sigmaA=${rec.absorptionSigmaA.map(f12).join(",")}`,
    `betaU=${f12(rec.roughnessLongitudinal)}`,
    `betaN=${f12(rec.roughnessAzimuthal)}`,
    `v=${f12(rec.longitudinalVariance)}`,
    `s=${f12(rec.azimuthalScale)}`,
    `ior=${f12(rec.ior)}`,
    `tiltDeg=${f12(rec.cuticleTiltDeg)}`,
    `coat=${f12(rec.coat)}`,
    `eps=${f12(rec.reflectanceEpsilon)}`,
  ].join("|");
}

export function fibreMaterialHash(rec: Omit<FibreMaterialRecord, "materialHash">): string {
  return sha256Hex(new TextEncoder().encode(fibreMaterialCanonicalString(rec)));
}

export function resolveFibreMaterial(args: {
  sourceAttachmentPath: string;
  sourceAttachmentSha256: string;
  glbKey: string;
  colorHex: string;
}): FibreMaterialRecord {
  if (!/^[0-9a-fA-F]{64}$/.test(args.sourceAttachmentSha256)) {
    throw new Error(`fibre material: source attachment hash "${args.sourceAttachmentSha256}" is not sha256 hex — refusing`);
  }
  if (!args.glbKey) throw new Error("fibre material: empty GLB key — refusing");
  const authored = parseAuthoredSrgbHex(args.colorHex);
  const linear = authored.map(srgbChannelToLinear) as [number, number, number];
  const base: Omit<FibreMaterialRecord, "materialHash"> = {
    mappingVersion: FIBRE_MATERIAL_VERSION,
    sourceAttachmentPath: args.sourceAttachmentPath,
    sourceAttachmentSha256: args.sourceAttachmentSha256.toLowerCase(),
    glbKey: args.glbKey,
    authoredSrgbHex: args.colorHex.trim().toLowerCase(),
    authoredSrgb: authored,
    linearReflectance: linear,
    absorptionSigmaA: sigmaAFromLinearReflectance(linear, FIBRE_BETA_AZIMUTHAL),
    roughnessLongitudinal: FIBRE_BETA_LONGITUDINAL,
    roughnessAzimuthal: FIBRE_BETA_AZIMUTHAL,
    longitudinalVariance: longitudinalVarianceFromBeta(FIBRE_BETA_LONGITUDINAL),
    azimuthalScale: azimuthalScaleFromBeta(FIBRE_BETA_AZIMUTHAL),
    ior: FIBRE_IOR,
    cuticleTiltDeg: FIBRE_CUTICLE_TILT_DEG,
    cuticleTiltRad: (FIBRE_CUTICLE_TILT_DEG * Math.PI) / 180,
    coat: 0,
    reflectanceEpsilon: FIBRE_REFLECTANCE_EPSILON,
  };
  return { ...base, materialHash: fibreMaterialHash(base) };
}

/**
 * Validate a record reaching a consumer: recompute sigmaA from the authored
 * colour, the derived quantities, and the canonical hash. Any tampered or
 * stale field (e.g. an attachment colour edited after the record was made)
 * throws instead of silently shading with the old pigment.
 */
export function validateFibreMaterialRecord(rec: FibreMaterialRecord): FibreMaterialRecord {
  const resolved = resolveFibreMaterial({
    sourceAttachmentPath: rec.sourceAttachmentPath,
    sourceAttachmentSha256: rec.sourceAttachmentSha256,
    glbKey: rec.glbKey,
    colorHex: rec.authoredSrgbHex,
  });
  const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  const vecClose = (a: readonly number[], b: readonly number[]): boolean =>
    a.length === b.length && a.every((v, i) => close(v, b[i] as number));
  const ok =
    rec.mappingVersion === FIBRE_MATERIAL_VERSION &&
    rec.materialHash === resolved.materialHash &&
    vecClose(rec.linearReflectance, resolved.linearReflectance) &&
    vecClose(rec.absorptionSigmaA, resolved.absorptionSigmaA) &&
    close(rec.roughnessLongitudinal, resolved.roughnessLongitudinal) &&
    close(rec.roughnessAzimuthal, resolved.roughnessAzimuthal) &&
    close(rec.longitudinalVariance, resolved.longitudinalVariance) &&
    close(rec.azimuthalScale, resolved.azimuthalScale) &&
    close(rec.ior, resolved.ior) &&
    close(rec.cuticleTiltDeg, resolved.cuticleTiltDeg) &&
    close(rec.coat, resolved.coat);
  if (!ok) {
    throw new Error(
      `fibre material: record for ${rec.glbKey} fails validation (hash ${rec.materialHash} vs recomputed ${resolved.materialHash}) — refusing stale/tampered material`,
    );
  }
  return resolved;
}

/**
 * Forward attenuation per intervening fibre crossing (dual-scattering
 * direct-beam survival, Zinke et al. 2008 summarised in Huang et al. 2024
 * §3.2; hair-harvest r4 DERIVATION §2): at normal incidence with the
 * Frostbite h=0 approximation, a_f = A_TT / (1 - (f0*T_r)^2) per channel
 * with f0 = ((eta-1)/(eta+1))^2 and T_r = exp(-2 sigmaA). Returns the
 * per-channel extinction K = -ln(a_f) such that transmittance over an
 * expected fibre-crossing count n is exp(-K * n).
 */
export function fibreExtinctionPerCrossing(sigmaA: readonly [number, number, number], ior: number): [number, number, number] {
  const f0 = ((ior - 1) / (ior + 1)) ** 2;
  return sigmaA.map((s) => {
    const tr = Math.exp(-2 * s);
    const af = ((1 - f0) ** 2 * tr) / Math.max(1 - (f0 * tr) ** 2, 1e-12);
    return -Math.log(Math.min(Math.max(af, 1e-12), 1));
  }) as [number, number, number];
}

/** Minimal SHA-256 (FIPS 180-4) over bytes; verified against known vectors in tests. */
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

export function sha256Hex(bytes: Uint8Array): string {
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const bitLenHi = Math.floor(bytes.length / 0x20000000);
  const bitLenLo = (bytes.length << 3) >>> 0;
  const paddedLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(paddedLen - 8, bitLenHi);
  dv.setUint32(paddedLen - 4, bitLenLo);
  const w = new Array<number>(64).fill(0);
  for (let block = 0; block < paddedLen; block += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(block + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = (rotr(w[t - 15] as number, 7) ^ rotr(w[t - 15] as number, 18) ^ ((w[t - 15] as number) >>> 3)) >>> 0;
      const s1 = (rotr(w[t - 2] as number, 17) ^ rotr(w[t - 2] as number, 19) ^ ((w[t - 2] as number) >>> 10)) >>> 0;
      w[t] = (((w[t - 16] as number) + s0 + (w[t - 7] as number) + s1) >>> 0);
    }
    let [a, b, c, d, e, f, g, hh] = h as number[];
    for (let t = 0; t < 64; t++) {
      const s1 = (rotr(e as number, 6) ^ rotr(e as number, 11) ^ rotr(e as number, 25)) >>> 0;
      const ch = ((e as number) & (f as number)) ^ (~(e as number) & (g as number));
      const temp1 = (((hh as number) + s1 + ch + (SHA256_K[t] as number) + (w[t] as number)) >>> 0);
      const s0 = (rotr(a as number, 2) ^ rotr(a as number, 13) ^ rotr(a as number, 22)) >>> 0;
      const maj = ((a as number) & (b as number)) ^ ((a as number) & (c as number)) ^ ((b as number) & (c as number));
      const temp2 = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = ((d as number) + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h[0] = ((h[0] as number) + (a as number)) >>> 0;
    h[1] = ((h[1] as number) + (b as number)) >>> 0;
    h[2] = ((h[2] as number) + (c as number)) >>> 0;
    h[3] = ((h[3] as number) + (d as number)) >>> 0;
    h[4] = ((h[4] as number) + (e as number)) >>> 0;
    h[5] = ((h[5] as number) + (f as number)) >>> 0;
    h[6] = ((h[6] as number) + (g as number)) >>> 0;
    h[7] = ((h[7] as number) + (hh as number)) >>> 0;
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}
