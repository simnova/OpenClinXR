import { describe, expect, it } from "vitest";
import { distanceForProjectedPx, selectLodTier } from "@openclinxr/xr-scene/lod";

describe("selectLodTier", () => {
  it("maps ascending distance thresholds to tiers, final tier unbounded", () => {
    expect(selectLodTier(1, [2, 5], -1)).toBe(0);
    expect(selectLodTier(2, [2, 5], -1)).toBe(0);
    expect(selectLodTier(2.5, [2, 5], -1)).toBe(1);
    expect(selectLodTier(5, [2, 5], -1)).toBe(1);
    expect(selectLodTier(500, [2, 5], -1)).toBe(2);
  });

  it("holds a tier inside the hysteresis band in both directions", () => {
    expect(selectLodTier(2.05, [2, 5], 0)).toBe(0);
    expect(selectLodTier(2.3, [2, 5], 0)).toBe(1);
    expect(selectLodTier(1.9, [2, 5], 1)).toBe(1);
    expect(selectLodTier(1.7, [2, 5], 1)).toBe(0);
    expect(selectLodTier(5.4, [2, 5], 1)).toBe(1);
    expect(selectLodTier(5.6, [2, 5], 1)).toBe(2);
    expect(selectLodTier(4.6, [2, 5], 2)).toBe(2);
    expect(selectLodTier(4.4, [2, 5], 2)).toBe(1);
  });

  it("walks several tiers from a stale current tier", () => {
    expect(selectLodTier(50, [2, 5], 0)).toBe(2);
    expect(selectLodTier(0.5, [2, 5], 2)).toBe(0);
  });

  it("picks without hysteresis on a negative current tier", () => {
    expect(selectLodTier(2.15, [2, 5], -1)).toBe(1);
    expect(selectLodTier(2.15, [2, 5], 0)).toBe(0);
  });

  it("selects by distance while presenting exactly as on desktop", () => {
    for (const d of [0.5, 1, 2.1, 2.3, 4, 5.6, 9]) {
      for (const current of [-1, 0, 1, 2]) {
        expect(selectLodTier(d, [2, 5], current, { presenting: true }))
          .toBe(selectLodTier(d, [2, 5], current));
      }
    }
    expect(selectLodTier(1, [2, 5], -1, { presenting: true })).toBe(0);
    expect(selectLodTier(1, [2, 5], 0, { presenting: true })).toBe(0);
  });

  it("floors the tier only when presentingMinTier is set", () => {
    expect(selectLodTier(1, [2, 5], -1, { presenting: true, presentingMinTier: 0 })).toBe(0);
    expect(selectLodTier(1, [2, 5], -1, { presentingMinTier: 2 })).toBe(0);
    expect(selectLodTier(1, [2, 5], -1, { presenting: true, presentingMinTier: 2 })).toBe(2);
    expect(selectLodTier(1, [2, 5], -1)).toBe(0);
  });

  it("returns tier 0 for empty thresholds", () => {
    expect(selectLodTier(10, [], -1)).toBe(0);
    expect(selectLodTier(10, [], 2, { presenting: true })).toBe(0);
  });
});

describe("distanceForProjectedPx", () => {
  it("round-trips against the projection equation", () => {
    const radius = 0.25;
    const fov = (50 * Math.PI) / 180;
    for (const [px, viewport] of [[130.85, 1000], [63.32, 1000], [225.68, 2000]] as Array<[number, number]>) {
      const distance = distanceForProjectedPx(radius, px, fov, viewport);
      expect((2 * Math.atan(radius / distance)) / fov * viewport).toBeCloseTo(px, 8);
    }
  });

  it("moves the switch outward for taller viewports", () => {
    const radius = 0.2;
    const fov = (50 * Math.PI) / 180;
    const near = distanceForProjectedPx(radius, 100, fov, 1000);
    const far = distanceForProjectedPx(radius, 100, fov, 2000);
    expect(far).toBeGreaterThan(near);
    expect(far / near).toBeCloseTo(2, 2);
  });

  it("rejects a non-positive fov or viewport", () => {
    expect(() => distanceForProjectedPx(0.2, 100, 0, 1000)).toThrow();
    expect(() => distanceForProjectedPx(0.2, 100, Math.PI, 1000)).toThrow();
    expect(() => distanceForProjectedPx(0.2, 100, 1, 0)).toThrow();
  });
});
