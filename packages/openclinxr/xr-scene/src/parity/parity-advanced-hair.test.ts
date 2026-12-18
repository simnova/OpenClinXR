/**
 * A23 S2/S5 regression: physical coverage must not be applied twice.
 * The advanced material is opaque + depth-tested + depth-writing, writes
 * alpha 1, and flat coverage is white — projected width sizes ribbon
 * geometry only. Draw size comes from the active render target.
 */
import { describe, expect, it } from "vitest";
import {
  ADVANCED_HAIR_FRAGMENT_SRC,
  ADVANCED_HAIR_VERTEX_SRC,
  createAdvancedHairMaterial,
  resolveDrawSizePx,
} from "./parity-advanced-hair.js";

describe("A23 advanced hair visibility", () => {
  it("material is opaque with depth testing/writes (no unsorted transparency)", () => {
    const m = createAdvancedHairMaterial();
    expect(m.transparent).toBe(false);
    expect(m.depthWrite).toBe(true);
    expect(m.depthTest).toBe(true);
    m.dispose();
  });

  it("fragment writes opaque occupancy; flat hair is white, never yellow-alpha", () => {
    expect(ADVANCED_HAIR_FRAGMENT_SRC).toContain("vec4(rgb, 1.0)");
    expect(ADVANCED_HAIR_FRAGMENT_SRC).toContain("vec4(vec3(1.0, 1.0, 1.0), 1.0)");
    expect(ADVANCED_HAIR_FRAGMENT_SRC).not.toContain("vCoverage");
    expect(ADVANCED_HAIR_FRAGMENT_SRC).not.toContain("vec3(1.0, 1.0, 0.0)");
    expect(ADVANCED_HAIR_VERTEX_SRC).not.toContain("vCoverage");
  });

  it("draw size prefers the active render target over the canvas buffer", () => {
    expect(resolveDrawSizePx({ width: 5120, height: 4000 }, { width: 1280, height: 1000 })).toEqual([5120, 4000]);
    expect(resolveDrawSizePx(null, { width: 1280, height: 1000 })).toEqual([1280, 1000]);
  });
});
