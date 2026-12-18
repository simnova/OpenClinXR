/** A34 S1: shared orthonormal physical transport frame (polar decomposition). */
import { describe, expect, it } from "vitest";
import {
  applyMat3RowMajor,
  detMat3RowMajor,
  multiplyMat3RowMajor,
  transformLocalPointToFrame,
  transformWorldPointToFrame,
  transposeMat3RowMajor,
  transportFrameFromMat3,
  transportFrameFromMatrix4,
  type TransportFrame,
} from "./hair-transport-frame.js";

function mulberry(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomMat3(rand: () => number, diag: [number, number, number]): number[] {
  // M = Rz * Ry * diag * shear-ish upper triangular mix (nonuniform + shear).
  const rz = (a: number): number[] => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
  const ry = (a: number): number[] => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
  const shear = [1, (rand() - 0.5) * 0.6, (rand() - 0.5) * 0.4, 0, 1, (rand() - 0.5) * 0.5, 0, 0, 1];
  const d = [diag[0], 0, 0, 0, diag[1], 0, 0, 0, diag[2]];
  return multiplyMat3RowMajor(rz(rand() * 6.28), multiplyMat3RowMajor(ry(rand() * 6.28), multiplyMat3RowMajor(d, shear)));
}

function checkFrame(m: number[], origin: [number, number, number]): TransportFrame {
  const f = transportFrameFromMat3(m, origin);
  // R orthonormal, proper.
  const rtr = multiplyMat3RowMajor(transposeMat3RowMajor(f.rotation), f.rotation);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    expect(Math.abs((rtr[r * 3 + c] as number) - (r === c ? 1 : 0))).toBeLessThan(1e-9);
  }
  expect(detMat3RowMajor(f.rotation)).toBeCloseTo(1, 9);
  // Reconstruction M = R * L2F.
  const rec = multiplyMat3RowMajor(f.rotation, f.localToFrame);
  for (let i = 0; i < 9; i++) expect(rec[i] as number).toBeCloseTo(m[i] as number, 9);
  // L2F symmetric when det > 0 (polar stretch).
  if (f.det > 0) {
    const l = f.localToFrame;
    expect(l[1]).toBeCloseTo(l[3] as number, 9);
    expect(l[2]).toBeCloseTo(l[6] as number, 9);
    expect(l[5]).toBeCloseTo(l[7] as number, 9);
  }
  // Distance preservation + world/local frame agreement on random points.
  const rand = mulberry(1234);
  for (let k = 0; k < 20; k++) {
    const a: [number, number, number] = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
    const b: [number, number, number] = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
    const fa = transformLocalPointToFrame(f, a);
    const fb = transformLocalPointToFrame(f, b);
    const wa = applyMat3RowMajor(m, a);
    const wb = applyMat3RowMajor(m, b);
    const worldA: [number, number, number] = [wa[0] + origin[0], wa[1] + origin[1], wa[2] + origin[2]];
    const worldB: [number, number, number] = [wb[0] + origin[0], wb[1] + origin[1], wb[2] + origin[2]];
    const dFrame = Math.hypot(fa[0] - fb[0], fa[1] - fb[1], fa[2] - fb[2]);
    const dWorld = Math.hypot(worldA[0] - worldB[0], worldA[1] - worldB[1], worldA[2] - worldB[2]);
    expect(Math.abs(dFrame - dWorld)).toBeLessThan(1e-9);
    const fw = transformWorldPointToFrame(f, worldA);
    for (let ax = 0; ax < 3; ax++) expect(fw[ax]).toBeCloseTo(fa[ax] as number, 9);
  }
  return f;
}

describe("transportFrameFromMat3", () => {
  it("identity", () => {
    const f = checkFrame([1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0]);
    expect(f.singularValues).toEqual([1, 1, 1]);
    expect(f.det).toBe(1);
  });

  it("uniform scale + rotation (robert-like)", () => {
    const a = 0.9, b = 0.4;
    const rot: number[] = [
      Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1,
    ];
    const rot2: number[] = [
      Math.cos(b), 0, Math.sin(b), 0, 1, 0, -Math.sin(b), 0, Math.cos(b),
    ];
    const m = multiplyMat3RowMajor(rot, rot2).map((v) => v * 0.82);
    const f = checkFrame(m, [1, 2, 3]);
    for (const s of f.singularValues) expect(s).toBeCloseTo(0.82, 9);
  });

  it("nonuniform scale + shear (nurse-like)", () => {
    const rand = mulberry(99);
    const f = checkFrame(randomMat3(rand, [0.93421, 0.89440, 0.89440]), [-0.92, 1.56, -1.38]);
    expect(f.singularValues[0]).toBeGreaterThan(f.singularValues[2] as number);
  });

  it("frozen nurse groom matrix: known singular values", () => {
    // Column-major elements from r27 clinic-nurse-advanced/guides-clinic.json.
    const elements = [
      0.4475255718142124, -0.05123107849657077, -0.7728577930117064, 0,
      -0.10548234515086771, 0.9196050106422053, -0.11648329860337019, 0,
      0.7671668426954993, 0.1563669755595839, 0.43482958671402444, 0,
      -0.917960068609677, 1.5621687117281542, -1.3848560070733307, 1,
    ];
    const f = transportFrameFromMatrix4(elements);
    expect(f.singularValues[0]).toBeCloseTo(0.93421, 4);
    expect(f.singularValues[1]).toBeCloseTo(0.89440, 4);
    expect(f.singularValues[2]).toBeCloseTo(0.89440, 4);
    expect(f.det).toBeCloseTo(0.7473236, 6);
    expect(detMat3RowMajor(f.rotation)).toBeCloseTo(1, 9);
    // Frame points from local (via L2F) match world points via R^T(p - t).
    const pLocal: [number, number, number] = [0.03, -0.05, 0.11];
    const pf = transformLocalPointToFrame(f, pLocal);
    const e = elements;
    const pw: [number, number, number] = [
      (e[0] as number) * pLocal[0] + (e[4] as number) * pLocal[1] + (e[8] as number) * pLocal[2] + (e[12] as number),
      (e[1] as number) * pLocal[0] + (e[5] as number) * pLocal[1] + (e[9] as number) * pLocal[2] + (e[13] as number),
      (e[2] as number) * pLocal[0] + (e[6] as number) * pLocal[1] + (e[10] as number) * pLocal[2] + (e[14] as number),
    ];
    const fw = transformWorldPointToFrame(f, pw);
    for (let ax = 0; ax < 3; ax++) expect(fw[ax]).toBeCloseTo(pf[ax] as number, 9);
  });

  it("mirrored matrix still yields a proper rotation with distance preservation", () => {
    const rand = mulberry(42);
    const m = randomMat3(rand, [-0.9, 0.7, 0.8]);
    const f = transportFrameFromMat3(m, [0, 0, 0]);
    expect(f.det).toBeLessThan(0);
    expect(detMat3RowMajor(f.rotation)).toBeCloseTo(1, 9);
    const rec = multiplyMat3RowMajor(f.rotation, f.localToFrame);
    for (let i = 0; i < 9; i++) expect(rec[i] as number).toBeCloseTo(m[i] as number, 9);
  });

  it("rigid world motion leaves the frame signature and local->frame map unchanged", () => {
    const rand = mulberry(5);
    const m = randomMat3(rand, [0.93421, 0.89440, 0.89440]);
    const f1 = transportFrameFromMat3(m, [0, 0, 0]);
    const rot = multiplyMat3RowMajor(
      [Math.cos(0.7), -Math.sin(0.7), 0, Math.sin(0.7), Math.cos(0.7), 0, 0, 0, 1],
      [1, 0, 0, 0, Math.cos(0.3), -Math.sin(0.3), 0, Math.sin(0.3), Math.cos(0.3)],
    );
    const m2 = multiplyMat3RowMajor(rot, m);
    const f2 = transportFrameFromMat3(m2, [5, -3, 2]);
    expect(f2.signature).toBe(f1.signature);
    for (let i = 0; i < 9; i++) expect(f2.localToFrame[i]).toBeCloseTo(f1.localToFrame[i] as number, 9);
  });

  it("refuses degenerate, singular and non-finite matrices", () => {
    expect(() => transportFrameFromMat3([0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0])).toThrow(/singular|degenerate|eigen/);
    expect(() => transportFrameFromMat3([1, 0, 0, 0, 1, 0, 0, 0, Number.NaN], [0, 0, 0])).toThrow(/not finite/);
    expect(() => transportFrameFromMat3([1, 0, 0, 0, 0, 0, 0, 0, 1], [0, 0, 0])).toThrow(/singular|degenerate/);
    expect(() => transportFrameFromMatrix4([1, 0, 0])).toThrow(/!= 16/);
  });
});
