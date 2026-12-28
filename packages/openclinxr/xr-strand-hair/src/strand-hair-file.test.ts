/** Parser round trip, rejection cases, and bakeHairOcclusion conservation. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StrandHairData } from "@openclinxr/xr-strand-hair";
import {
  bakeHairOcclusion,
  HAIR_BODY_PROJECTION_FREE_WIDTH,
  hasTiedFlatSection,
  parseStrandHair,
} from "@openclinxr/xr-strand-hair";

// Test-local expectations for geometry the published entry no longer exposes
// directly (child-point reconstruction and body-capsule projection stay
// unpublished: no outside production consumer). The local helpers compute
// expected values independently; the assertions compare them against the
// published bakeHairOcclusion output, so a change in the production
// reconstruction/projection still fails these tests.
function guideAtLocal(
  data: StrandHairData, guide: number, s: number, guidesOverride?: Float32Array,
): [number, number, number] {
  const p = data.pointsPerGuide;
  const x = Math.min(Math.max(s, 0), 1) * (p - 1);
  const i = Math.min(Math.floor(x), p - 2);
  const f = x - i;
  const base = (guide * p + i) * 4;
  const g = guidesOverride ?? data.guides;
  return [
    (g[base] as number) * (1 - f) + (g[base + 4] as number) * f,
    (g[base + 1] as number) * (1 - f) + (g[base + 5] as number) * f,
    (g[base + 2] as number) * (1 - f) + (g[base + 6] as number) * f,
  ];
}

/** Child point at an explicit length scale. Frizz must be 0 in caller data
 * (the frizz hash is part of the unpublished reconstruction). */
function childPointLocal(
  data: StrandHairData, child: number, t: number, lengthScale: number,
): [number, number, number] {
  const s = t * lengthScale;
  const gp0 = guideAtLocal(data, data.childG0[child] as number, s);
  const gp1 = guideAtLocal(data, data.childG1[child] as number, s);
  const gp2 = guideAtLocal(data, data.childG2[child] as number, s);
  const w0 = data.childW0[child] as number;
  const w1 = data.childW1[child] as number;
  const w2 = 1 - w0 - w1;
  const p: [number, number, number] = [
    w0 * gp0[0] + w1 * gp1[0] + w2 * gp2[0],
    w0 * gp0[1] + w1 * gp1[1] + w2 * gp2[1],
    w0 * gp0[2] + w1 * gp1[2] + w2 * gp2[2],
  ];
  const clumpT = data.clump * t;
  p[0] += (gp0[0] - p[0]) * clumpT;
  p[1] += (gp0[1] - p[1]) * clumpT;
  p[2] += (gp0[2] - p[2]) * clumpT;
  return p;
}

/** Capsule push-out with the smoothstep free-weight ramp, computed locally. */
function projectCapsulesLocal(
  pIn: readonly [number, number, number], capsulesPacked: ArrayLike<number>, free: number,
): [number, number, number] {
  const orig: [number, number, number] = [pIn[0], pIn[1], pIn[2]];
  let [x, y, z] = pIn;
  const count = Math.min(6, Math.floor(capsulesPacked.length / 7));
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < count; i++) {
      const o = i * 7;
      const ax = capsulesPacked[o] as number, ay = capsulesPacked[o + 1] as number, az = capsulesPacked[o + 2] as number;
      const bx = capsulesPacked[o + 3] as number, by = capsulesPacked[o + 4] as number, bz = capsulesPacked[o + 5] as number;
      const radius = capsulesPacked[o + 6] as number;
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const ab2 = abx * abx + aby * aby + abz * abz;
      const u = ab2 > 1e-12
        ? Math.min(Math.max(((x - ax) * abx + (y - ay) * aby + (z - az) * abz) / ab2, 0), 1) : 0;
      const qx = ax + abx * u, qy = ay + aby * u, qz = az + abz * u;
      let dx = x - qx, dy = y - qy, dz = z - qz;
      let dl = Math.hypot(dx, dy, dz);
      if (dl < radius) {
        if (dl < 1e-8) {
          if (Math.abs(abx) < Math.abs(aby)) { dx = 0; dy = -abz; dz = aby; }
          else { dx = -abz; dy = 0; dz = abx; }
          dl = Math.max(Math.hypot(dx, dy, dz), 1);
        }
        x = qx + dx * (radius / dl);
        y = qy + dy * (radius / dl);
        z = qz + dz * (radius / dl);
      }
    }
  }
  const t = Math.min(Math.max(free / HAIR_BODY_PROJECTION_FREE_WIDTH, 0), 1);
  const w = t * t * (3 - 2 * t);
  if (w <= 0) return orig;
  if (w < 1) return [orig[0] + (x - orig[0]) * w, orig[1] + (y - orig[1]) * w, orig[2] + (z - orig[2]) * w];
  return [x, y, z];
}

const G = 3;
const P = 4;

function guideW(i: number): number {
  return i / (P - 1);
}

function buildFile(over: {
  dynamics?: number[];
  maxDist?: number[];
  patch?: (view: DataView) => void;
  trailing?: number[];
  skull?: boolean;
  shellK?: number;
  guideAt?: (g: number, i: number) => [number, number, number, number];
  childWidthPad?: [number, number];
} = {}): ArrayBuffer {
  const dynamics = over.dynamics ?? [4, 1];
  const maxDist = over.maxDist ?? [1, Infinity];
  const guideAt = over.guideAt ?? ((g, i) => [0.05 * g + 0.001 * i, 0.1 - 0.02 * i, 0.01 * (g - i), guideW(i)]);
  const childCount = 2;
  const lodCount = 2;
  const skullBytes = over.skull === false ? 0 : 96;
  const shellBytes = over.shellK === undefined ? 0 : 12 + 4 * 4 * 8;
  const size = 64 + G * P * 16 + childCount * 24 + lodCount * 24 + skullBytes + shellBytes +
    (over.trailing?.length ?? 0);
  const buffer = new ArrayBuffer(size);
  const view = new DataView(buffer);
  const text = new TextEncoder().encode("CXRH");
  for (let i = 0; i < 4; i++) view.setUint8(i, text[i] as number);
  view.setUint32(4, 1, true);
  view.setUint32(8, G, true);
  view.setUint32(12, P, true);
  view.setUint32(16, childCount, true);
  view.setUint32(20, lodCount, true);
  view.setFloat32(24, 0.0002, true);
  view.setFloat32(28, 0.3, true);
  view.setFloat32(32, 0.35, true);
  view.setFloat32(36, 0.004, true);
  const kids: Array<[number, number, number, number, number, number, number]> = [
    [0, 1, 2, 0.4, 0.3, 7, 1],
    [2, 0, 1, 0.5, 0.2, 9, 0.9],
  ];
  let offset = 64;
  for (let g = 0; g < G; g++) {
    for (let i = 0; i < P; i++) {
      const p = guideAt(g, i);
      view.setFloat32(offset, p[0], true);
      view.setFloat32(offset + 4, p[1], true);
      view.setFloat32(offset + 8, p[2], true);
      view.setFloat32(offset + 12, p[3], true);
      offset += 16;
    }
  }
  kids.forEach((k, c) => {
    const b = offset + c * 24;
    view.setUint16(b, k[0], true);
    view.setUint16(b + 2, k[1], true);
    view.setUint16(b + 4, k[2], true);
    view.setUint16(b + 6, over.childWidthPad?.[c] ?? 0, true);
    view.setFloat32(b + 8, k[3], true);
    view.setFloat32(b + 12, k[4], true);
    view.setUint32(b + 16, k[5], true);
    view.setFloat32(b + 20, k[6], true);
  });
  offset += childCount * 24;
  const lods = [
    { source: 0, strands: 2, segments: 3, width: 1 },
    { source: 1, strands: G, segments: 3, width: 4 },
  ];
  lods.forEach((l, li) => {
    const b = offset + li * 24;
    view.setUint32(b, l.source, true);
    view.setUint32(b + 4, l.strands, true);
    view.setUint32(b + 8, l.segments, true);
    view.setFloat32(b + 12, l.width, true);
    view.setFloat32(b + 16, maxDist[li] as number, true);
    view.setFloat32(b + 20, dynamics[li] as number, true);
  });
  offset += lodCount * 24;
  if (over.skull !== false) {
    const tag = new TextEncoder().encode("SKUL");
    for (let i = 0; i < 4; i++) view.setUint8(offset + i, tag[i] as number);
    view.setFloat32(offset + 4, 0, true);
    view.setFloat32(offset + 8, -0.02, true);
    view.setFloat32(offset + 12, 0, true);
    view.setFloat32(offset + 16, 0.09, true);
    view.setFloat32(offset + 20, 0.11, true);
    view.setFloat32(offset + 24, 0.09, true);
    view.setFloat32(offset + 92, 0.5, true);
    offset += 96;
  }
  if (over.shellK !== undefined) {
    const tag = new TextEncoder().encode("SHEL");
    for (let i = 0; i < 4; i++) view.setUint8(offset + i, tag[i] as number);
    view.setUint32(offset + 4, 4, true);
    view.setUint32(offset + 8, 8, true);
    for (let i = 0; i < 32; i++) view.setFloat32(offset + 12 + i * 4, over.shellK, true);
    offset += 12 + 128;
  }
  (over.trailing ?? []).forEach((b, i) => { view.setUint8(offset + i, b); });
  over.patch?.(view);
  return buffer;
}

describe("parseStrandHair", () => {
  it("round trips a tiny file", () => {
    const data = parseStrandHair(buildFile());
    expect(data.guideCount).toBe(G);
    expect(data.pointsPerGuide).toBe(P);
    expect(data.childCount).toBe(2);
    expect(data.guides.length).toBe(G * P * 4);
    expect(data.guides).toBeInstanceOf(Float32Array);
    expect(Array.from(data.childG0)).toEqual([0, 2]);
    expect(data.childW0[0]).toBeCloseTo(0.4, 6);
    expect(data.childLengthScale[1]).toBeCloseTo(0.9, 6);
    expect(Array.from(data.childWidthScale)).toEqual([1, 1]);
    expect(data.lods.length).toBe(2);
    expect(data.lods[0]).toMatchObject({ source: 0, strands: 2, segments: 3, physics: true, gravity: true });
    expect(data.lods[1]).toMatchObject({ source: 1, strands: G, physics: false, gravity: false });
    expect(data.lods[1]?.maxDistance).toBe(Infinity);
    expect(data.skull?.centre[0]).toBeCloseTo(0, 7);
    expect(data.skull?.centre[1]).toBeCloseTo(-0.02, 7);
    expect(data.skull?.centre[2]).toBeCloseTo(0, 7);
    expect(data.skull?.shell).toBeNull();
  });

  it("round trips dynamics flags and a shell chunk", () => {
    const data = parseStrandHair(buildFile({ dynamics: [0, 2], shellK: 1.05 }));
    expect(data.lods[0]).toMatchObject({ physics: true, gravity: true });
    expect(data.lods[1]).toMatchObject({ physics: true, gravity: false });
    expect(data.skull?.shell?.nEl).toBe(4);
    expect(data.skull?.shell?.nAz).toBe(8);
    expect(data.skull?.shell?.k[0]).toBeCloseTo(1.05, 6);
  });

  it("decodes per-child width pads, with 0 meaning 1.0", () => {
    const data = parseStrandHair(buildFile({ childWidthPad: [32768, 13107] }));
    expect(data.childWidthScale[0]).toBeCloseTo(1, 6);
    expect(data.childWidthScale[1]).toBeCloseTo(13107 / 32768, 6);
    const maxed = parseStrandHair(buildFile({ childWidthPad: [65535, 1] }));
    expect(maxed.childWidthScale[0]).toBeCloseTo(65535 / 32768, 6);
    expect(maxed.childWidthScale[1]).toBeCloseTo(1 / 32768, 6);
  });

  it("loads files without a skull chunk", () => {
    const data = parseStrandHair(buildFile({ skull: false }));
    expect(data.skull).toBeNull();
  });

  const rejections: Array<[string, (view: DataView) => void]> = [
    ["bad magic", (v) => v.setUint8(0, 0x58)],
    ["bad version", (v) => v.setUint32(4, 2, true)],
    ["zero guides", (v) => v.setUint32(8, 0, true)],
    ["too many guides", (v) => v.setUint32(8, 65536, true)],
    ["one point per guide", (v) => v.setUint32(12, 1, true)],
    ["child guide out of range", (v) => v.setUint16(64 + G * P * 16, 99, true)],
    ["child weights over one", (v) => v.setFloat32(64 + G * P * 16 + 8, 0.9, true)],
    ["non-finite guide position", (v) => v.setFloat32(64, NaN, true)],
    ["non-finite header", (v) => v.setFloat32(24, Infinity, true)],
    ["root w must be 0", (v) => v.setFloat32(64 + 12, 0.1, true)],
    ["w must not decrease", (v) => v.setFloat32(64 + 32 + 12, 0.1, true)],
    ["w above 1", (v) => v.setFloat32(64 + 12, 2, true)],
    ["dynamics 3 invalid", (v) => v.setFloat32(64 + G * P * 16 + 2 * 24 + 20, 3, true)],
    ["unknown source", (v) => v.setUint32(64 + G * P * 16 + 2 * 24, 2, true)],
    ["zero child strands", (v) => v.setUint32(64 + G * P * 16 + 2 * 24 + 4, 0, true)],
    ["guide strand mismatch", (v) => v.setUint32(64 + G * P * 16 + 2 * 24 + 24 + 4, 2, true)],
    ["zero segments", (v) => v.setUint32(64 + G * P * 16 + 2 * 24 + 8, 0, true)],
    ["zero width", (v) => v.setFloat32(64 + G * P * 16 + 2 * 24 + 12, 0, true)],
    ["descending distances", (v) => v.setFloat32(64 + G * P * 16 + 2 * 24 + 24 + 16, 0.5, true)],
    ["finite last distance", (v) => v.setFloat32(64 + G * P * 16 + 2 * 24 + 24 + 16, 5, true)],
    ["skull radius out of range", (v) => v.setFloat32(64 + G * P * 16 + 2 * 24 + 48 + 16, 0, true)],
    ["shell k out of range", (v) => v.setFloat32(64 + G * P * 16 + 2 * 24 + 48 + 96 + 12, 5, true)],
  ];
  for (const [name, patch] of rejections) {
    it(`rejects ${name}`, () => {
      const shell = name === "shell k out of range" ? { shellK: 1 } : {};
      expect(() => parseStrandHair(buildFile({ ...shell, patch }))).toThrow();
    });
  }

  it("rejects truncation and trailing bytes", () => {
    expect(() => parseStrandHair(buildFile().slice(0, 100))).toThrow();
    expect(() => parseStrandHair(buildFile({ trailing: [0] }))).toThrow();
  });
});

describe("body projection free-weight ramp (H7)", () => {
  const packed = [0, -0.2, 0, 0, 0.2, 0, 0.09];

  // Guide-source groom whose every point carries the same free parameter, so
  // the published bake's raw projection sees exactly that ramp weight. The
  // ramp function itself stays unpublished; it is observed here through
  // bakeHairOcclusion's deposited weight at pinned, quarter, half, full-width
  // and beyond-width frees.
  function groomWithFree(free: number): StrandHairData {
    const guidesCount = 2;
    const pointsPerGuide = 6;
    const guides = new Float32Array(guidesCount * pointsPerGuide * 4);
    for (let g = 0; g < guidesCount; g++) {
      for (let i = 0; i < pointsPerGuide; i++) {
        const b = (g * pointsPerGuide + i) * 4;
        // Points cross the capsule axis (x from negative to positive), so the
        // projection displacement varies along the guide and segment lengths
        // in the deposit actually change with the ramp weight.
        guides[b] = -0.06 + 0.024 * i + (g === 0 ? 0 : 0.005);
        guides[b + 1] = -0.1 + 0.04 * i;
        guides[b + 2] = g === 0 ? 0 : 0.02;
        guides[b + 3] = free;
      }
    }
    return {
      guideCount: guidesCount,
      pointsPerGuide,
      childCount: 0,
      baseWidth: 0.0002,
      tipWidth: 0.3,
      clump: 0,
      frizz: 0,
      boundsMin: [-0.1, -0.12, -0.05],
      boundsMax: [0.1, 0.12, 0.05],
      guides,
      childG0: new Uint16Array(0),
      childG1: new Uint16Array(0),
      childG2: new Uint16Array(0),
      childW0: new Float32Array(0),
      childW1: new Float32Array(0),
      childSeed: new Uint32Array(0),
      childLengthScale: new Float32Array(0),
      childWidthScale: new Float32Array(0),
      lods: [{ source: 1, strands: guidesCount, segments: 5, widthScale: 1, maxDistance: Infinity, physics: false, gravity: false }],
      skull: null,
    };
  }

  function intendedWeight(data: StrandHairData, free: number): number {
    let intended = 0;
    const diamAt = (t: number): number => data.baseWidth * (1 + (data.tipWidth - 1) * t);
    for (let g = 0; g < data.guideCount; g++) {
      for (let k = 0; k < 5; k++) {
        const pa = projectCapsulesLocal(guideAtLocal(data, g, k / 5), packed, free);
        const pb = projectCapsulesLocal(guideAtLocal(data, g, (k + 1) / 5), packed, free);
        const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
        intended += len * ((diamAt(k / 5) + diamAt((k + 1) / 5)) / 2);
      }
    }
    return intended;
  }

  it("ramps with free: 0 at pinned, 1 at and beyond the width, smooth between", () => {
    for (const free of [0, HAIR_BODY_PROJECTION_FREE_WIDTH / 4, HAIR_BODY_PROJECTION_FREE_WIDTH / 2, HAIR_BODY_PROJECTION_FREE_WIDTH, 1]) {
      const data = groomWithFree(free);
      const occ = bakeHairOcclusion(data, undefined, { capsulesPacked: packed, enabled: true });
      const intended = intendedWeight(data, free);
      expect(Math.abs(occ.densityRawStats.depositedWeight - intended) / intended).toBeLessThanOrEqual(0.001);
    }
  });

  it("moves no pinned point: a pinned bake deposits exactly the unprojected weight", () => {
    const data = groomWithFree(0);
    const pinned = bakeHairOcclusion(data, undefined, { capsulesPacked: packed, enabled: true });
    const plain = bakeHairOcclusion(data);
    expect(pinned.densityRawStats.depositedWeight).toBe(plain.densityRawStats.depositedWeight);
    expect(pinned.densityRaw).toEqual(plain.densityRaw);
  });

  it("fully moves free points: a free bake deposits the fully projected weight, not the plain weight", () => {
    const data = groomWithFree(1);
    const occ = bakeHairOcclusion(data, undefined, { capsulesPacked: packed, enabled: true });
    const plain = bakeHairOcclusion(data);
    expect(occ.densityRawStats.depositedWeight).not.toBe(plain.densityRawStats.depositedWeight);
    const intended = intendedWeight(data, 1);
    expect(Math.abs(occ.densityRawStats.depositedWeight - intended) / intended).toBeLessThanOrEqual(0.001);
  });
});

describe("hasTiedFlatSection (H8)", () => {
  // Minimal groom: equally spaced points along -y, per-guide free profiles.
  const dataWithProfiles = (profiles: number[][]): StrandHairData => {
    const p = profiles[0]?.length ?? 0;
    const guides = new Float32Array(profiles.length * p * 4);
    profiles.forEach((profile, g) => {
      for (let i = 0; i < p; i++) {
        const b = (g * p + i) * 4;
        guides[b] = 0.01 * g;
        guides[b + 1] = -0.01 * i;
        guides[b + 2] = 0.1;
        guides[b + 3] = profile[i] as number;
      }
    });
    return {
      guideCount: profiles.length,
      pointsPerGuide: p,
      childCount: 0,
      baseWidth: 0.0002,
      tipWidth: 0.3,
      clump: 0.35,
      frizz: 0,
      boundsMin: [-0.1, -0.2, -0.1],
      boundsMax: [0.1, 0.1, 0.2],
      guides,
      childG0: new Uint16Array(0),
      childG1: new Uint16Array(0),
      childG2: new Uint16Array(0),
      childW0: new Float32Array(0),
      childW1: new Float32Array(0),
      childSeed: new Uint32Array(0),
      childLengthScale: new Float32Array(0),
      childWidthScale: new Float32Array(0),
      lods: [],
      skull: null,
    };
  };
  const loose = (p: number): number[] => Array.from({ length: p }, (_, i) => i / (p - 1));
  const tied = (p: number, pinnedPoints: number): number[] =>
    Array.from({ length: p }, (_, i) => (i < pinnedPoints ? 0 : (i - pinnedPoints + 1) / (p - pinnedPoints)));

  it("is false for loose guides whose only zero w is the root point", () => {
    expect(hasTiedFlatSection(dataWithProfiles([loose(10), loose(10), loose(10)]))).toBe(false);
    expect(hasTiedFlatSection(dataWithProfiles([loose(28)]))).toBe(false);
  });

  it("is true when a majority of guides pin a quarter or more of their arc", () => {
    expect(hasTiedFlatSection(dataWithProfiles([tied(10, 5), tied(10, 5), tied(10, 5)]))).toBe(true);
    expect(hasTiedFlatSection(dataWithProfiles([tied(28, 14)]))).toBe(true);
  });

  it("is false when only a minority of guides are pinned flat", () => {
    expect(hasTiedFlatSection(dataWithProfiles([tied(10, 5), loose(10), loose(10), loose(10)]))).toBe(false);
    expect(hasTiedFlatSection(dataWithProfiles([tied(10, 5), tied(10, 5), loose(10), loose(10)]))).toBe(false);
  });

  it("is false for a short pinned prefix below a quarter of the arc", () => {
    // 10 points / 9 segments: two pinned segments are 2/9 of the arc, three are 3/9.
    expect(hasTiedFlatSection(dataWithProfiles([tied(10, 3)]))).toBe(false);
    expect(hasTiedFlatSection(dataWithProfiles([tied(10, 4)]))).toBe(true);
  });

  it("is false for every shipped head file", () => {
    const stems = [
      "mpfb-clinical-nurse-adult",
      "mpfb-clinical-physician-adult",
      "mpfb-gown-ed-robert-hayes",
      "mpfb-peds-nurse-kevin",
      "mpfb-ob-patient-aisha",
      "mpfb-peds-parent-aisha",
      "mpfb-street-adult-male",
      "mpfb-gown-adult-patient",
    ];
    for (const stem of stems) {
      const url = new URL(`../../../../apps/ui-xr/public/generated-humanoids/${stem}.cxrhair`, import.meta.url);
      const bytes = readFileSync(url);
      const data = parseStrandHair(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      expect(hasTiedFlatSection(data), stem).toBe(false);
    }
  });
});

describe("bakeHairOcclusion", () => {
  // Sparse radial groom: the skull chunk must not change the hair-only volume.
  function ballData(): StrandHairData {
    const ballGuides = 32;
    const ballPoints = 6;
    const guides = new Float32Array(ballGuides * ballPoints * 4);
    for (let g = 0; g < ballGuides; g++) {
      const k = (g + 0.5) / ballGuides;
      const z = 1 - 2 * k;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const phi = g * 2.399963;
      const dx = r * Math.cos(phi);
      const dy = z;
      const dz = r * Math.sin(phi);
      for (let i = 0; i < ballPoints; i++) {
        const rad = 0.04 + (0.10 - 0.04) * (i / (ballPoints - 1));
        const b = (g * ballPoints + i) * 4;
        guides[b] = dx * rad;
        guides[b + 1] = dy * rad;
        guides[b + 2] = dz * rad;
        guides[b + 3] = i / (ballPoints - 1);
      }
    }
    return {
      guideCount: ballGuides,
      pointsPerGuide: ballPoints,
      childCount: 0,
      baseWidth: 0.0002,
      tipWidth: 0.3,
      clump: 0.35,
      frizz: 0,
      boundsMin: [-0.13, -0.13, -0.13],
      boundsMax: [0.13, 0.13, 0.13],
      guides,
      childG0: new Uint16Array(0),
      childG1: new Uint16Array(0),
      childG2: new Uint16Array(0),
      childW0: new Float32Array(0),
      childW1: new Float32Array(0),
      childSeed: new Uint32Array(0),
      childLengthScale: new Float32Array(0),
      childWidthScale: new Float32Array(0),
      lods: [{ source: 1, strands: ballGuides, segments: 5, widthScale: 1, maxDistance: Infinity, physics: false, gravity: false }],
      skull: {
        centre: [0, 0, 0],
        radii: [0.05, 0.06, 0.05],
        hairline: new Float32Array(16),
        tint: 0.5,
        shell: null,
      },
    };
  }

  it("bakes clear outsides and excludes skull density", () => {
    const data = ballData();
    const occ = bakeHairOcclusion(data);
    expect(occ.nx).toBeLessThanOrEqual(48);
    expect(occ.ny).toBeLessThanOrEqual(48);
    expect(occ.nz).toBeLessThanOrEqual(48);
    const count = occ.nx * occ.ny * occ.nz;
    expect(occ.plus.length).toBe(count * 4);
    expect(occ.minus.length).toBe(count * 4);
    const at = (x: number, y: number, z: number): number => (z * occ.ny + y) * occ.nx + x;
    for (let y = 0; y < occ.ny; y++) {
      for (let z = 0; z < occ.nz; z++) {
        expect(occ.plus[at(occ.nx - 1, y, z) * 4] as number).toBeGreaterThan(0.8);
        expect(occ.minus[at(0, y, z) * 4] as number).toBeGreaterThan(0.8);
      }
    }
    const withoutSkull = bakeHairOcclusion({ ...data, skull: null });
    expect(occ.plus).toEqual(withoutSkull.plus);
    expect(occ.minus).toEqual(withoutSkull.minus);
  });

  it("weights deposits by per-child width scale", () => {
    const base = ballData();
    const kids = 32;
    const withWidth = (w: number): StrandHairData => ({
      ...base,
      childCount: kids,
      childG0: new Uint16Array(kids),
      childG1: new Uint16Array(kids),
      childG2: new Uint16Array(kids),
      childW0: new Float32Array(kids).fill(1),
      childW1: new Float32Array(kids).fill(0),
      childSeed: new Uint32Array(kids),
      childLengthScale: new Float32Array(kids).fill(1),
      childWidthScale: new Float32Array(kids).fill(w),
      lods: [{ source: 0, strands: kids, segments: 5, widthScale: 1, maxDistance: Infinity, physics: false, gravity: false }],
    });
    const sum = (o: ReturnType<typeof bakeHairOcclusion>): number =>
      [...o.plus].reduce((a, b) => a + b, 0) + [...o.minus].reduce((a, b) => a + b, 0);
    const fine = bakeHairOcclusion(withWidth(0.25));
    const wide = bakeHairOcclusion(withWidth(1));
    expect(sum(fine)).toBeGreaterThan(sum(wide));
    expect(bakeHairOcclusion(withWidth(1)).plus).toEqual(wide.plus);
  });

  it("A27: own-cell-excluded grids are >= inclusive everywhere and differ inside the groom", () => {
    const occ = bakeHairOcclusion(ballData());
    expect(occ.plusExcl.length).toBe(occ.plus.length);
    expect(occ.minusExcl.length).toBe(occ.minus.length);
    let differ = 0;
    for (let i = 0; i < occ.plus.length; i++) {
      expect(occ.plusExcl[i] as number).toBeGreaterThanOrEqual(occ.plus[i] as number);
      expect(occ.minusExcl[i] as number).toBeGreaterThanOrEqual(occ.minus[i] as number);
      if ((occ.plusExcl[i] as number) !== (occ.plus[i] as number)) differ++;
    }
    expect(differ).toBeGreaterThan(0);
    expect(occ.densityRaw.length).toBe(occ.densityNx * occ.densityNy * occ.densityNz);
    // A30: raw grid bounds are the padded projected-point bbox, no longer nx*3.
    expect(occ.densityNx).toBeGreaterThan(0);
    expect(occ.densityMin).toHaveLength(3);
    // A31 S1: shared 5 mm raw-cell convention (was coarse cell/3 in A30).
    expect(occ.densityCell).toBeCloseTo(0.005, 12);
    expect(occ.densityRaw.some((v) => v > 0)).toBe(true);
    // Raw density is unblurred: at least one cell outside the groom stays 0.
    expect(occ.densityRaw[0]).toBe(0);
  });

  it("A30: raw grid deposits every drawn guide strand conservatively (guide source)", () => {
    const data = ballData();
    const occ = bakeHairOcclusion(data);
    const segs = 5;
    const diamAt = (t: number): number => data.baseWidth * 1 * (1 + (data.tipWidth - 1) * t);
    let intended = 0;
    for (let g = 0; g < data.guideCount; g++) {
      for (let k = 0; k < segs; k++) {
        const pa = [0, 1, 2].map((a) => data.guides[(g * data.pointsPerGuide + k) * 4 + a] as number);
        const pb = [0, 1, 2].map((a) => data.guides[(g * data.pointsPerGuide + k + 1) * 4 + a] as number);
        const len = Math.hypot(pb[0]! - pa[0]!, pb[1]! - pa[1]!, pb[2]! - pa[2]!);
        intended += len * ((diamAt(k / segs) + diamAt((k + 1) / segs)) / 2);
      }
    }
    expect(occ.densityRawStats.childrenDeposited).toBe(data.guideCount);
    expect(occ.densityRawStats.escapedWeight).toBe(0);
    expect(Math.abs(occ.densityRawStats.depositedWeight - intended) / intended).toBeLessThanOrEqual(0.001);
    // Deposited grid weight agrees with accounting.
    let sum = 0;
    for (const v of occ.densityRaw) sum += v;
    expect(Math.abs(sum * occ.densityCell ** 3 - occ.densityRawStats.depositedWeight)).toBeLessThan(1e-9);
  });

  it("A34 S1: groom-transform bake deposits in the physical transport frame", () => {
    const data = ballData();
    const local = bakeHairOcclusion(data);
    // Uniform scale 0.8 + translation: frame points are 0.8x local, det 0.512.
    const m = new Float32Array([0.8, 0, 0, 0, 0, 0.8, 0, 0, 0, 0, 0.8, 0, 0.3, -0.2, 0.1, 1]);
    const world = bakeHairOcclusion(data, undefined, undefined, { groomMatrixWorld: m });
    expect(world.densityWorldDet).toBeCloseTo(0.512, 6);
    expect(world.transportFrame.det).toBeCloseTo(0.512, 6);
    expect(world.transportFrame.singularValues[0]).toBeCloseTo(0.8, 6);
    // Accounting weight is the physical (frame-metre) integral (0.8x local).
    expect(world.densityRawStats.depositedWeight).toBeCloseTo(local.densityRawStats.depositedWeight * 0.8, 9);
    // Stored grid is already physical: sum(kappa)*cell^3 == deposited weight
    // (no determinant factor — the frame carries the scale).
    let sum = 0;
    for (const v of world.densityRaw) sum += v;
    expect(Math.abs(sum * world.densityCell ** 3 - world.densityRawStats.depositedWeight))
      .toBeLessThan(1e-9);
    // Frame grid origin follows the scaled points: 0.8*bboxMin - pad.
    for (let ax = 0; ax < 3; ax++) {
      expect(world.densityMin[ax]).toBeCloseTo(((local.densityMin[ax] as number) + 0.005) * 0.8 - 0.005, 6);
    }
    expect(world.densityRawStats.escapedWeight).toBe(0);
  });

  it("A30: raw grid deposits every drawn child at LOD0 nodes (child source)", () => {
    const base = ballData();
    const kids = 7;
    const data: StrandHairData = {
      ...base,
      childCount: kids,
      childG0: new Uint16Array(kids).map((_, i) => i % base.guideCount),
      childG1: new Uint16Array(kids).map((_, i) => (i + 1) % base.guideCount),
      childG2: new Uint16Array(kids).map((_, i) => (i + 2) % base.guideCount),
      childW0: new Float32Array(kids).fill(0.5),
      childW1: new Float32Array(kids).fill(0.3),
      childSeed: new Uint32Array(kids).map((_, i) => 1234 + i),
      childLengthScale: new Float32Array(kids).fill(1),
      childWidthScale: new Float32Array(kids).fill(0.8),
      lods: [{ source: 0, strands: kids, segments: 4, widthScale: 2, maxDistance: Infinity, physics: false, gravity: false }],
    };
    const occ = bakeHairOcclusion(data);
    let intended = 0;
    // Drawn length here is the full lengthScale (1): seeds 1234+i give
    // seed/2^32 < 3e-7, below the hairline-density clamp floor of 0.1.
    for (let c = 0; c < kids; c++) {
      for (let k = 0; k < 4; k++) {
        const pa = childPointLocal(data, c, k / 4, 1);
        const pb = childPointLocal(data, c, (k + 1) / 4, 1);
        const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
        const dA = data.baseWidth * 2 * 0.8 * (1 + (data.tipWidth - 1) * (k / 4));
        const dB = data.baseWidth * 2 * 0.8 * (1 + (data.tipWidth - 1) * ((k + 1) / 4));
        intended += len * ((dA + dB) / 2);
      }
    }
    expect(occ.densityRawStats.childrenDeposited).toBe(kids);
    expect(occ.densityRawStats.escapedWeight).toBe(0);
    expect(Math.abs(occ.densityRawStats.depositedWeight - intended) / intended).toBeLessThanOrEqual(0.001);
  });

  it("A30: guides moved outside asset bounds deposit without clamping (escaped=0)", () => {
    const data = ballData();
    const moved = new Float32Array(data.guides);
    for (let i = 0; i < moved.length; i++) moved[i] = (moved[i] as number) + (i % 4 === 3 ? 0 : 0.5);
    const occ = bakeHairOcclusion(data, moved);
    expect(occ.densityRawStats.escapedWeight).toBe(0);
    expect(occ.densityRawStats.depositedWeight).toBeGreaterThan(0);
    // Grid origin follows the moved points, not the asset boundsMin.
    expect(occ.densityMin[0]).toBeGreaterThan(0.3);
  });

  it("A30: raw lengths come from projected endpoints", () => {
    const data = ballData();
    // Capsule around the centre pushes interior points out to radius 0.09.
    const packed = [0, -0.2, 0, 0, 0.2, 0, 0.09];
    const occ = bakeHairOcclusion(data, undefined, { capsulesPacked: packed, enabled: true });
    let intended = 0;
    for (let g = 0; g < data.guideCount; g++) {
      for (let k = 0; k < 5; k++) {
        const pa0 = [0, 1, 2].map((a) => data.guides[(g * data.pointsPerGuide + k) * 4 + a] as number) as [number, number, number];
        const pb0 = [0, 1, 2].map((a) => data.guides[(g * data.pointsPerGuide + k + 1) * 4 + a] as number) as [number, number, number];
        // Guide-source LOD: free parameter at segment ends is k/5 and (k+1)/5
        // (H7 weighted projection; the root end at k=0 is pinned, unmoved).
        const pa = projectCapsulesLocal(pa0, packed, k / 5);
        const pb = projectCapsulesLocal(pb0, packed, (k + 1) / 5);
        const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
        const dA = data.baseWidth * (1 + (data.tipWidth - 1) * (k / 5));
        const dB = data.baseWidth * (1 + (data.tipWidth - 1) * ((k + 1) / 5));
        intended += len * ((dA + dB) / 2);
      }
    }
    expect(Math.abs(occ.densityRawStats.depositedWeight - intended) / intended).toBeLessThanOrEqual(0.001);
    expect(occ.densityRawStats.escapedWeight).toBe(0);
  });

  it("A30: drawn length override shortens baby hairs (drawn bake weight vs full-length bake weight)", () => {
    const guides = new Float32Array(2 * 4 * 4);
    // Guide 0: straight line along +y from (0,0,0.1); guide 1 unused (w0=1).
    for (let i = 0; i < 4; i++) {
      guides[i * 4] = 0;
      guides[i * 4 + 1] = 0.1 * i;
      guides[i * 4 + 2] = 0.1;
      guides[i * 4 + 3] = i / 3;
      guides[16 + i * 4 + 2] = 0.1;
    }
    const data: StrandHairData = {
      guideCount: 2, pointsPerGuide: 4, childCount: 1,
      baseWidth: 0.0002, tipWidth: 0.3, clump: 0, frizz: 0,
      boundsMin: [-0.1, -0.1, -0.1], boundsMax: [0.1, 0.4, 0.2],
      guides,
      childG0: new Uint16Array([0]), childG1: new Uint16Array([0]), childG2: new Uint16Array([0]),
      childW0: new Float32Array([1]), childW1: new Float32Array([0]),
      childSeed: new Uint32Array([0xffffffff]), childLengthScale: new Float32Array([1]),
      childWidthScale: new Float32Array([1]),
      lods: [{ source: 0, strands: 1, segments: 4, widthScale: 1, maxDistance: Infinity, physics: false, gravity: false }],
      skull: {
        centre: [0, 0, 0], radii: [0.1, 0.1, 0.1], hairline: new Float32Array(16).fill(0.9),
        tint: 0.5, shell: null,
      },
    };
    // Root (0,0,1) in unit space: z>0 (front), y/norm=0 << hairline 0.9 -> density 0.1.
    // seed/2^32 ~ 1.0 is not < 0.1, so the drawn length is the 0.06 override.
    // Seen through the published bake: the raw deposit weighs the shortened
    // drawn strand (length scale 0.06), while the same groom with seed 0
    // (below the density floor, so full lengthScale 1) deposits far more.
    const shortOcc = bakeHairOcclusion(data);
    let intendedShort = 0;
    for (let k = 0; k < 4; k++) {
      const pa = childPointLocal(data, 0, k / 4, 0.06);
      const pb = childPointLocal(data, 0, (k + 1) / 4, 0.06);
      const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
      const dA = data.baseWidth * (1 + (data.tipWidth - 1) * (k / 4));
      const dB = data.baseWidth * (1 + (data.tipWidth - 1) * ((k + 1) / 4));
      intendedShort += len * ((dA + dB) / 2);
    }
    expect(shortOcc.densityRawStats.childrenDeposited).toBe(1);
    expect(shortOcc.densityRawStats.escapedWeight).toBe(0);
    expect(Math.abs(shortOcc.densityRawStats.depositedWeight - intendedShort) / intendedShort).toBeLessThanOrEqual(0.001);
    const fullOcc = bakeHairOcclusion({ ...data, childSeed: new Uint32Array([0]) });
    expect(fullOcc.densityRawStats.depositedWeight).toBeGreaterThan(shortOcc.densityRawStats.depositedWeight * 5);
  });

  it("A27: bake from deformed guide override moves density and rejects length mismatch", () => {
    const data = ballData();
    const moved = new Float32Array(data.guides);
    for (let i = 0; i < moved.length; i += 4) moved[i] = (moved[i] as number) + 0.05;
    const occ = bakeHairOcclusion(data, moved);
    const occRest = bakeHairOcclusion(data);
    expect(occ.plus).not.toEqual(occRest.plus);
    expect(() => bakeHairOcclusion(data, new Float32Array(4))).toThrow(/guides override/);
  });
});

// Dropped in the SP2 extraction: the direct childPoint golden-point cases
// (tiny.cxrhair child 0 at t=0/0.37/1 and the out-of-range rejection) tested
// an unpublished helper whose points are not observable through the
// published entry -- bakeHairOcclusion only exposes their aggregate deposited
// weight, which the child-source bake cases above still assert.
