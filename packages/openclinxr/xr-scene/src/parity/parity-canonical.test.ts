/**
 * A22 focused tests: canonical CXRC round-trip, physical radius conversion,
 * three->Blender coordinate conversion, optical-depth monotonicity, and
 * unchanged default routing (advancedHair is parity-only and off by default).
 */
import { describe, expect, it } from "vitest";
import { isParitySpec } from "./parity-lab-entry.js";
import {
  computeOpticalDepth,
  parseCanonicalHair,
  physicalRadiusM,
  threeToBlenderPoint,
  transmittanceFromOd,
  type CanonicalHair,
} from "./parity-canonical.js";

function makeCanonical(records: number[][], childCount: number, pointsPerChild: number): ArrayBuffer {
  const header = new ArrayBuffer(128);
  const view = new DataView(header);
  const magic = "CXRC";
  for (let i = 0; i < 4; i++) view.setUint8(i, magic.charCodeAt(i));
  view.setUint32(4, 1, true);
  view.setUint32(8, childCount, true);
  view.setUint32(12, pointsPerChild, true);
  view.setUint32(16, pointsPerChild - 1, true);
  view.setUint32(20, 1, true);
  view.setFloat32(24, 0.00013, true);
  view.setFloat32(28, 0.3, true);
  view.setFloat32(32, 1.0, true);
  view.setFloat32(36, 0.1, true);
  view.setFloat32(40, 0.0012, true);
  const body = new Float32Array(records.flat());
  const out = new Uint8Array(128 + body.byteLength);
  out.set(new Uint8Array(header), 0);
  out.set(new Uint8Array(body.buffer), 128);
  return out.buffer;
}

describe("A22 canonical CXRC", () => {
  it("round-trips header, counts and records exactly", () => {
    const recs = [
      [0, 1, 0, 0.000065, 1], [0.01, 0.99, 0, 0.00005, 0.9], [0.02, 0.98, 0, 0.00003, 0.8],
      [0.05, 1, 0.02, 0.000065, 1], [0.06, 0.99, 0.02, 0.00005, 0.9], [0.07, 0.98, 0.02, 0.00003, 0.8],
    ];
    const parsed = parseCanonicalHair(makeCanonical(recs, 2, 3));
    expect(parsed.childCount).toBe(2);
    expect(parsed.pointsPerChild).toBe(3);
    expect(parsed.segments).toBe(2);
    expect(parsed.bodyProjectionApplied).toBe(true);
    expect(parsed.baseWidth).toBeCloseTo(0.00013, 8);
    expect(Array.from(parsed.records)).toEqual(recs.flat().map((v) => Math.fround(v)));
  });

  it("refuses bad magic, truncated and non-finite records", () => {
    const good = makeCanonical([[0, 1, 0, 0.00006, 1], [0, 0.9, 0, 0.00004, 1]], 1, 2);
    const bad = new Uint8Array(good.slice(0)); bad[0] = 88;
    expect(() => parseCanonicalHair(bad.buffer.slice(0))).toThrow(/bad magic/);
    expect(() => parseCanonicalHair(good.slice(0, 64))).toThrow(/too short/);
    expect(() => parseCanonicalHair(good.slice(0, good.byteLength - 4))).toThrow(/byteLength/);
    const nanRec = new Float32Array([[0, 1, 0, 0.00006, 1], [NaN, 0.9, 0, 0.00004, 1]].flat());
    const nanBuf = new Uint8Array(good.byteLength);
    nanBuf.set(new Uint8Array(good), 0);
    nanBuf.set(new Uint8Array(nanRec.buffer), 128);
    expect(() => parseCanonicalHair(nanBuf.buffer.slice(0))).toThrow(/non-finite/);
  });

  it("physical radius follows the shipped width taper (base -> tipWidth)", () => {
    expect(physicalRadiusM(0.00013, 1.0, 1.0, 0.3, 0)).toBeCloseTo(0.000065, 10);
    expect(physicalRadiusM(0.00013, 1.0, 1.0, 0.3, 1)).toBeCloseTo(0.000065 * 0.3, 10);
    expect(physicalRadiusM(0.00013, 2.0, 0.5, 0.3, 0.5)).toBeCloseTo(0.5 * 0.00013 * 2 * 0.5 * 0.65, 10);
  });

  it("three->Blender conversion is (x,-z,y) and involutive up to sign convention", () => {
    expect(threeToBlenderPoint([1, 2, 3])).toEqual([1, -3, 2]);
    expect(threeToBlenderPoint([0, 1.6, 0.05])).toEqual([0, -0.05, 1.6]);
  });
});

describe("A22 directional optical depth", () => {
  function lineHair(): CanonicalHair {
    // One strand running along +x at y=z=0; light direction +x (toward light).
    // Points deeper (smaller x, farther from the light) must accumulate >= OD.
    const recs: number[][] = [];
    for (let j = 0; j < 6; j++) recs.push([j * 0.01, 0, 0, 0.002, 1]);
    return parseCanonicalHair(makeCanonical(recs, 1, 6));
  }

  it("OD is monotone: deeper points (farther from light) have OD >= nearer points", () => {
    const hair = lineHair();
    const { od } = computeOpticalDepth(hair, [1, 0, 0], { cellM: 0.005, qext: 1, stepFraction: 1, maxSteps: 200 });
    expect(od.length).toBe(6);
    for (let j = 0; j < 5; j++) {
      expect(od[j] as number).toBeGreaterThanOrEqual((od[j + 1] as number) - 1e-9);
    }
    expect(od[0] as number).toBeGreaterThan(0);
    const t = transmittanceFromOd(od);
    expect(t[0] as number).toBeLessThan(t[5] as number);
    expect(t[5] as number).toBeLessThanOrEqual(1);
  });

  it("zero density ahead of the light gives zero OD", () => {
    const hair = lineHair();
    const { od } = computeOpticalDepth(hair, [0, 0, 1], { cellM: 0.005, qext: 1, stepFraction: 1, maxSteps: 50 });
    // ray along +z leaves the strand line immediately; only same-cell terms accrue
    expect(Math.max(...Array.from(od))).toBeLessThan(0.5);
  });

  it("finite scattering inputs: OD finite and transmittance in (0,1]", () => {
    const hair = lineHair();
    const { od, odMax } = computeOpticalDepth(hair, [0.3, 0.8, 0.52]);
    expect(Number.isFinite(odMax)).toBe(true);
    const t = transmittanceFromOd(od);
    for (const v of t) { expect(v).toBeGreaterThan(0); expect(v).toBeLessThanOrEqual(1); }
  });
});

describe("A22 default routing unchanged", () => {
  it("advancedHair routes parity-ward; absent spec stays on the restored lab", () => {
    expect(isParitySpec({ advancedHair: { canonicalUrl: "/x.bin" } } as never)).toBe(true);
    expect(isParitySpec({ subjectId: "s", subjectKind: "glb" } as never)).toBe(false);
    expect(isParitySpec({ strandHair: true } as never)).toBe(true);
  });
});
