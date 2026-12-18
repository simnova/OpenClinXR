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
  resolveFibreMaterialFromPigment,
  selectSeededPigment,
  sha256Hex,
  sigmaAFromLinearReflectance,
  sigmaAFromMelanin,
  srgbChannelToLinear,
  validateFibreMaterialRecord,
  validateHairPigment,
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

describe("A26 case-melanin records (S3/G2)", () => {
  const robertPigment = {
    model: "principled-melanin-v1" as const,
    melanin: 0.65,
    melanin_redness: 0.35,
    selection_seed: "a26-test-robert-2026-12-18",
    selection_note: "test choice: explicit candidate index via sha256(seed) uint64be mod 4 (demonstration only, not shipped identity)",
  };

  it("TS sigmaA matches the independent Python Blender-equation values within 1e-6 (endpoints + mixed)", () => {
    const cases: Array<[number, number, number[]]> = [
      [0.0, 0.0, [0, 0, 0]],
      [1.0, 0.0, [4.660432228219948, 7.745896252831969, 15.224692634876629]],
      [1.0, 1.0, [3.1591467475878305, 6.751179492658541, 17.720694875682174]],
      [0.65, 0.35, [0.4713176427936815, 0.8432171303973381, 1.8349316003050142]],
      [0.85, 0.15, [0.9135581287217961, 1.5647445635338748, 3.2130572624019726]],
    ];
    for (const [melanin, redness, want] of cases) {
      const got = sigmaAFromMelanin(melanin, redness);
      got.forEach((v, i) => expect(Math.abs(v - (want[i] as number))).toBeLessThan(1e-6));
    }
  });

  it("melanin record hash matches fibre_material.py and validates; same groom + different actor pigments differ", () => {
    const robert = resolveFibreMaterialFromPigment({
      actorId: "patient_robert_hayes_v1",
      glbKey: "mpfb-gown-ed-robert-hayes.glb",
      pigment: robertPigment,
    });
    expect(robert.materialHash).toBe("fe87e8cb591a25d85da95216fa7f7babed5ec8e47f840db0551e6dfdbecbf33e");
    expect(() => validateFibreMaterialRecord(robert)).not.toThrow();
    const nurseSameGroom = resolveFibreMaterialFromPigment({
      actorId: "nurse_maria_alvarez_v1",
      glbKey: "mpfb-gown-ed-robert-hayes.glb",
      pigment: { model: "principled-melanin-v1", melanin: 0.35, melanin_redness: 0.6 },
    });
    expect(nurseSameGroom.materialHash).not.toBe(robert.materialHash);
    expect(nurseSameGroom.absorptionSigmaA[0]).toBeLessThan(robert.absorptionSigmaA[0] as number);
    // Repeat resolution is identical (no runtime randomness).
    const again = resolveFibreMaterialFromPigment({
      actorId: "patient_robert_hayes_v1", glbKey: "mpfb-gown-ed-robert-hayes.glb", pigment: robertPigment,
    });
    expect(again.materialHash).toBe(robert.materialHash);
    // Tampered sigma is refused.
    expect(() => validateFibreMaterialRecord({ ...robert, absorptionSigmaA: [0.1, 0.1, 0.1] })).toThrow(/refusing/);
  });

  it("invalid pigment parameters and seeded choices without provenance are rejected", () => {
    expect(() => validateHairPigment({ model: "principled-melanin-v1", melanin: 1.5, melanin_redness: 0.5 })).toThrow(/refusing/);
    expect(() => validateHairPigment({ model: "principled-melanin-v1", melanin: Number.NaN, melanin_redness: 0.5 })).toThrow(/refusing/);
    expect(() => validateHairPigment({ model: "other", melanin: 0.5, melanin_redness: 0.5 })).toThrow(/refusing/);
    expect(() => validateHairPigment({ model: "principled-melanin-v1", melanin: 0.5, melanin_redness: 0.5, selection_seed: "s" })).toThrow(/provenance/);
    expect(() => validateHairPigment({ model: "principled-melanin-v1", melanin: 0.5, melanin_redness: 0.5, extra: 1 })).toThrow(/unknown field/);
  });

  it("D13 seeded selection is deterministic, provenance-stamped and reproducible", () => {
    const candidates = [
      { melanin: 0.2, melanin_redness: 0.8 },
      { melanin: 0.65, melanin_redness: 0.35 },
      { melanin: 0.9, melanin_redness: 0.1 },
    ];
    const a = selectSeededPigment({ seed: "a26-fixture-v1", note: "test fixture candidate pick", candidates });
    const b = selectSeededPigment({ seed: "a26-fixture-v1", note: "test fixture candidate pick", candidates });
    expect(a).toEqual(b);
    expect(a.selection_seed).toBe("a26-fixture-v1");
    expect(() => validateHairPigment(a)).not.toThrow();
    expect(() => selectSeededPigment({ seed: "", note: "x", candidates })).toThrow(/provenance/);
    expect(() => selectSeededPigment({ seed: "s", note: "n", candidates: [] })).toThrow(/candidate/);
  });
});
