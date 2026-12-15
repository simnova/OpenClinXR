// score-math.test.ts — HS-1 pure scoring functions on synthetic images.
import { describe, expect, it } from "vitest";

import {
  barePatch,
  bareRatio,
  crownRoi,
  erodeMask,
  hairMask,
  isMagentaShift,
  largestComponentArea,
  lumaPlane,
  median9,
  openingDiscDiameter,
  openMaskDisc,
  packMask,
  partLineWidthPx,
  type RgbImage,
  scalpMask,
  streakShare,
  streakShares,
  unpackMask,
} from "./score-math.js";

const rgb = (w: number, h: number, fn: (x: number, y: number) => [number, number, number]): RgbImage => {
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      data[(y * w + x) * 3] = r;
      data[(y * w + x) * 3 + 1] = g;
      data[(y * w + x) * 3 + 2] = b;
    }
  }
  return { w, h, data };
};

describe("isMagentaShift", () => {
  it("fires on a dark scalp pixel swapped to magenta", () => {
    expect(isMagentaShift(70, 50, 35, 230, 100, 230)).toBe(true);
  });
  it("ignores unchanged skin and grey wall pixels", () => {
    expect(isMagentaShift(200, 170, 150, 200, 170, 150)).toBe(false);
    expect(isMagentaShift(128, 128, 128, 130, 128, 129)).toBe(false);
  });
  it("ignores a brightening that is white, not magenta (specular flicker)", () => {
    expect(isMagentaShift(100, 90, 80, 220, 210, 200)).toBe(false);
  });
});

describe("scalpMask + bareRatio", () => {
  it("marks the scalp set and ratios the visible share", () => {
    const w = 8;
    const h = 4;
    const dark: [number, number, number] = [70, 50, 35];
    const mag: [number, number, number] = [230, 100, 230];
    const normal = rgb(w, h, (x) => (x < 6 ? dark : [10, 10, 10]));
    const magImg = rgb(w, h, (x) => (x < 6 ? mag : [10, 10, 10]));
    const s = scalpMask(normal, magImg);
    expect([...s].filter((v) => v === 1).length).toBe(6 * h);
    // Half of the scalp still visible in the full scene.
    const vis = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < 3; x++) vis[y * w + x] = 1;
    const r = bareRatio(s, vis);
    expect(r.scalpPixels).toBe(6 * h);
    expect(r.visiblePixels).toBe(3 * h);
    expect(r.bare).toBeCloseTo(0.5, 9);
  });
  it("is empty when nothing changes, and bare is 0 on an empty scalp", () => {
    const img = rgb(4, 4, () => [10, 10, 10]);
    const s = scalpMask(img, img);
    expect(s.every((v) => v === 0)).toBe(true);
    expect(bareRatio(s, s).bare).toBe(0);
  });
  it("rejects size mismatches", () => {
    const a = rgb(4, 4, () => [0, 0, 0]);
    const b = rgb(5, 4, () => [0, 0, 0]);
    expect(() => scalpMask(a, b)).toThrow();
    expect(() => bareRatio(new Uint8Array(4), new Uint8Array(5))).toThrow();
  });
});

describe("hairMask", () => {
  it("keeps lit hair on black, drops the background", () => {
    const img = rgb(6, 2, (x) => (x < 4 ? [90, 60, 40] : [0, 0, 0]));
    expect([...hairMask(img)]).toEqual([1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0]);
  });
});

describe("crownRoi", () => {
  it("takes the top 45% of the hair box", () => {
    const w = 10;
    const h = 20;
    const mask = new Uint8Array(w * h).fill(1);
    const roi = crownRoi(mask, w, h);
    const rows = new Set<number>();
    for (let i = 0; i < roi.length; i++) if (roi[i] === 1) rows.add(Math.floor(i / w));
    expect(Math.min(...rows)).toBe(0);
    expect(Math.max(...rows)).toBe(Math.floor(0.45 * 19));
    // Full-width box: percentile clamp keeps nearly all columns.
    expect([...roi].filter((v) => v === 1).length).toBeGreaterThan(w * 8);
  });
  it("is empty on an empty mask", () => {
    expect(crownRoi(new Uint8Array(12), 4, 3).every((v) => v === 0)).toBe(true);
  });
});

describe("median9 + streakShare", () => {
  it("median ignores an isolated spike", () => {
    const w = 11;
    const h = 11;
    const src = new Float64Array(w * h).fill(50);
    src[5 * w + 5] = 200;
    const med = median9(src, w, h);
    expect(med[5 * w + 5]).toBe(50);
  });
  it("counts bright thin strands over a dark layer", () => {
    const w = 30;
    const h = 30;
    // Dark layer with one bright vertical strand through the middle.
    const img = rgb(w, h, (x) => (x === 15 ? [220, 200, 180] : [80, 55, 40]));
    const roi = new Uint8Array(w * h).fill(1);
    const { streak, roiPixels } = streakShare(img, roi);
    expect(roiPixels).toBe(w * h);
    // Only the strand column (minus median-window edge bleed) pops >18 over local median.
    expect(streak).toBeGreaterThan(0.02);
    expect(streak).toBeLessThan(0.2);
  });
  it("is ~0 on flat hair", () => {
    const img = rgb(30, 30, () => [80, 55, 40]);
    expect(streakShare(img, new Uint8Array(30 * 30).fill(1)).streak).toBe(0);
  });
  it("relative threshold detects a dark-hair streak below the absolute +18 floor", () => {
    const w = 30;
    const h = 30;
    const img = rgb(w, h, (x) => (x === 15 ? [73, 55, 44] : [55, 42, 34]));
    const scores = streakShares(img, new Uint8Array(w * h).fill(1));
    expect(scores.streak).toBe(0);
    expect(scores.streakRel).toBeGreaterThan(0.02);
  });
  it("luma matches ITU-R 601", () => {
    expect(lumaPlane({ w: 1, h: 1, data: new Uint8Array([255, 255, 255]) })[0]).toBeCloseTo(255, 9);
  });
});

describe("localized bare patch", () => {
  it("opens away a 3 px line while retaining a 12 px compact blob", () => {
    const w = 40;
    const h = 30;
    const mask = new Uint8Array(w * h);
    for (let y = 2; y < 28; y++) for (let x = 3; x < 6; x++) mask[y * w + x] = 1;
    for (let y = 8; y < 20; y++) for (let x = 20; x < 32; x++) mask[y * w + x] = 1;
    const opened = openMaskDisc(mask, w, h, 5);
    expect(opened.some((value, i) => value === 1 && i % w < 10)).toBe(false);
    expect(largestComponentArea(opened, w, h)).toBeGreaterThan(100);
  });
  it("reports the largest opened component relative to scalp pixels", () => {
    const w = 30;
    const h = 20;
    const scalp = new Uint8Array(w * h).fill(1);
    const visible = new Uint8Array(w * h);
    for (let y = 4; y < 16; y++) for (let x = 8; x < 20; x++) visible[y * w + x] = 1;
    const result = barePatch(scalp, visible, w, h, 5);
    expect(result.barePatchPx).toBeGreaterThan(100);
    expect(result.barePatchShare).toBeCloseTo(result.barePatchPx / (w * h), 9);
  });
  it("measures a 3 px line as 3 px and derives a 5 px opening disc", () => {
    const w = 20;
    const h = 24;
    const line = new Uint8Array(w * h);
    for (let y = 2; y < 22; y++) for (let x = 8; x < 11; x++) line[y * w + x] = 1;
    const width = partLineWidthPx(line, w, h);
    expect(width).not.toBeNull();
    expect(width!).toBeGreaterThanOrEqual(2);
    expect(width!).toBeLessThanOrEqual(4);
    expect(openingDiscDiameter(width!)).toBe(5);
  });
});

describe("packMask round-trip", () => {
  it("restores every bit", () => {
    const mask = new Uint8Array(100);
    for (let i = 0; i < mask.length; i += 3) mask[i] = 1;
    expect([...unpackMask(packMask(mask), mask.length)]).toEqual([...mask]);
  });
});

describe("erodeMask", () => {
  it("keeps interior pixels and drops a 4px border", () => {
    const w = 20;
    const h = 20;
    const e = erodeMask(new Uint8Array(w * h).fill(1), w, h, 4);
    expect(e[4 * w + 4]).toBe(1);
    expect(e[3 * w + 10]).toBe(0);
    expect(e[10 * w + 15]).toBe(1);
    expect(e[16 * w + 15]).toBe(0);
    expect(e[(h - 5) * w + 10]).toBe(1);
    expect(e[(h - 4) * w + 10]).toBe(0);
  });
  it("removes isolated pixels entirely", () => {
    const single = new Uint8Array(100);
    single[55] = 1;
    expect(erodeMask(single, 10, 10, 4).every((v) => v === 0)).toBe(true);
  });
});
