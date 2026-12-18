/**
 * A24 S1/G1 regression: one shared fibre-material resolver.
 * - Both real subjects reproduce the independently recomputed sigmaA
 *   (Astra grade table) within 1e-6.
 * - All eight shipped attachment entries resolve through the same function.
 * - Neutral / dark / saturated synthetic cases are finite and ordered.
 * - A changed attachment invalidates the old material record.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  fibreExtinctionPerCrossing,
  resolveFibreMaterial,
  sha256Hex,
  sigmaAFromLinearReflectance,
  srgbChannelToLinear,
  validateFibreMaterialRecord,
} from "./parity-fibre-material.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

describe("A24 fibre material resolution (G1)", () => {
  it("sha256 implementation matches known vectors", () => {
    expect(sha256Hex(new TextEncoder().encode(""))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("nurse #927a5e reproduces the recomputed linear reflectance and sigmaA within 1e-6", () => {
    const rec = resolveFibreMaterial({
      sourceAttachmentPath: "/generated-humanoids/strand-hair.json",
      sourceAttachmentSha256: HASH_A,
      glbKey: "mpfb-clinical-nurse-adult.glb",
      colorHex: "#927a5e",
    });
    const wantLinear = [0.287441, 0.194618, 0.111932];
    const wantSigma = [0.044828, 0.077259, 0.138304];
    rec.linearReflectance.forEach((v, i) => { expect(Math.abs(v - (wantLinear[i] as number))).toBeLessThan(1e-6); });
    rec.absorptionSigmaA.forEach((v, i) => { expect(Math.abs(v - (wantSigma[i] as number))).toBeLessThan(1e-6); });
    expect(rec.roughnessLongitudinal).toBe(0.3);
    expect(rec.roughnessAzimuthal).toBe(0.3);
    expect(rec.ior).toBe(1.55);
    expect(rec.cuticleTiltDeg).toBe(2);
    expect(rec.coat).toBe(0);
    expect(rec.longitudinalVariance).toBeGreaterThan(0);
    expect(rec.azimuthalScale).toBeGreaterThan(0);
    expect(() => validateFibreMaterialRecord(rec)).not.toThrow();
  });

  it("robert #8a7f74 reproduces the recomputed linear reflectance and sigmaA within 1e-6", () => {
    const rec = resolveFibreMaterial({
      sourceAttachmentPath: "/generated-humanoids/strand-hair.json",
      sourceAttachmentSha256: HASH_B,
      glbKey: "mpfb-gown-ed-robert-hayes.glb",
      colorHex: "#8a7f74",
    });
    const wantLinear = [0.254152, 0.212231, 0.174647];
    const wantSigma = [0.054117, 0.069297, 0.087819];
    rec.linearReflectance.forEach((v, i) => { expect(Math.abs(v - (wantLinear[i] as number))).toBeLessThan(1e-6); });
    rec.absorptionSigmaA.forEach((v, i) => { expect(Math.abs(v - (wantSigma[i] as number))).toBeLessThan(1e-6); });
  });

  it("all eight shipped attachment entries resolve through the same function", () => {
    const url = new URL("../../../../../apps/ui-xr/public/generated-humanoids/strand-hair.json", import.meta.url);
    const bytes = readFileSync(url);
    const index = JSON.parse(bytes.toString("utf8")) as Record<string, { color?: string }>;
    const keys = Object.keys(index).filter((k) => k.endsWith(".glb"));
    expect(keys).toHaveLength(8);
    const hash = sha256Hex(new Uint8Array(bytes));
    for (const glbKey of keys) {
      const color = index[glbKey]?.color as string;
      const rec = resolveFibreMaterial({
        sourceAttachmentPath: "/generated-humanoids/strand-hair.json",
        sourceAttachmentSha256: hash,
        glbKey,
        colorHex: color,
      });
      expect(rec.absorptionSigmaA.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);
      expect(() => validateFibreMaterialRecord(rec)).not.toThrow();
    }
  });

  it("neutral, dark and saturated synthetic cases are finite, ordered, epsilon-guarded", () => {
    const mk = (hex: string) =>
      resolveFibreMaterial({ sourceAttachmentPath: "x", sourceAttachmentSha256: HASH_A, glbKey: "synthetic.glb", colorHex: hex });
    const dark = mk("#1a120b");
    const neutral = mk("#808080");
    const saturated = mk("#ff0040");
    const sum = (r: typeof dark) => r.absorptionSigmaA.reduce((a, b) => a + b, 0);
    expect(sum(dark)).toBeGreaterThan(sum(neutral));
    expect(sum(neutral)).toBeGreaterThan(0);
    // Saturated: G/B channels at/near zero reflectance hit the epsilon guard
    // but stay finite (no inf/NaN) and absorb strongly.
    for (const v of saturated.absorptionSigmaA) expect(Number.isFinite(v)).toBe(true);
    expect(saturated.absorptionSigmaA[1] as number).toBeGreaterThan(sum(neutral));
    // Direct conversion API agrees with the resolver.
    const lin = [srgbChannelToLinear(146), srgbChannelToLinear(122), srgbChannelToLinear(94)] as [number, number, number];
    const sig = sigmaAFromLinearReflectance(lin);
    const nurse = mk("#927a5e");
    sig.forEach((v, i) => { expect(Math.abs(v - (nurse.absorptionSigmaA[i] as number))).toBeLessThan(1e-12); });
  });

  it("a deliberately changed attachment invalidates the old material record", () => {
    const rec = resolveFibreMaterial({
      sourceAttachmentPath: "/generated-humanoids/strand-hair.json",
      sourceAttachmentSha256: HASH_A,
      glbKey: "mpfb-clinical-nurse-adult.glb",
      colorHex: "#927a5e",
    });
    // Attachment edited after the record was made: same record, new colour.
    expect(() => validateFibreMaterialRecord({ ...rec, authoredSrgbHex: "#2b1d14" })).toThrow(/refusing/);
    // Tampered sigma with the old hash kept.
    const tampered = { ...rec, absorptionSigmaA: [0.5, 0.5, 0.5] as [number, number, number] };
    expect(() => validateFibreMaterialRecord(tampered)).toThrow(/refusing/);
    // Attachment file hash changed (different candidate file, same colour).
    expect(() => validateFibreMaterialRecord({ ...rec, sourceAttachmentSha256: HASH_B })).toThrow(/refusing/);
  });

  it("extinction per crossing increases with absorption (r4 dual-scattering derivation)", () => {
    const nurse = resolveFibreMaterial({
      sourceAttachmentPath: "x", sourceAttachmentSha256: HASH_A,
      glbKey: "n.glb", colorHex: "#927a5e",
    });
    const k = fibreExtinctionPerCrossing(nurse.absorptionSigmaA, nurse.ior);
    // r4 DERIVATION §2: K_c = (0.183, 0.248, 0.371) for the nurse.
    expect(Math.abs((k[0] as number) - 0.183)).toBeLessThan(0.01);
    expect(Math.abs((k[1] as number) - 0.248)).toBeLessThan(0.01);
    expect(Math.abs((k[2] as number) - 0.371)).toBeLessThan(0.01);
    const dark = resolveFibreMaterial({
      sourceAttachmentPath: "x", sourceAttachmentSha256: HASH_A,
      glbKey: "d.glb", colorHex: "#1a120b",
    });
    const kd = fibreExtinctionPerCrossing(dark.absorptionSigmaA, dark.ior);
    for (let i = 0; i < 3; i++) expect(kd[i] as number).toBeGreaterThan(k[i] as number);
  });
});
