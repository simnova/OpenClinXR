/**
 * A23/A24 regression: opaque physical occupancy (no double-applied
 * coverage), plus the A24 fibre-frame/shading structure: no degenerate
 * cross(T,V) normal, no acos(T,H) longitudinal peak, no albedo-power
 * transmission tint, no separate key light (sources counted once via the
 * deterministic env-sample integration), per-incident-direction cluster
 * visibility with shared-sigma extinction.
 */
import { describe, expect, it } from "vitest";
import {
  ADVANCED_HAIR_FRAGMENT_SRC,
  ADVANCED_HAIR_VERTEX_SRC,
  createAdvancedHairMaterial,
  resolveDrawSizePx,
} from "./parity-advanced-hair.js";

describe("A24 advanced hair visibility + fibre response", () => {
  it("material is opaque with depth testing/writes (no unsorted transparency)", () => {
    const m = createAdvancedHairMaterial();
    expect(m.transparent).toBe(false);
    expect(m.depthWrite).toBe(true);
    expect(m.depthTest).toBe(true);
    m.dispose();
  });

  it("fragment writes opaque occupancy; flat hair is white, never yellow-alpha", () => {
    expect(ADVANCED_HAIR_FRAGMENT_SRC).toContain("vec4(Lo, 1.0)");
    expect(ADVANCED_HAIR_FRAGMENT_SRC).toContain("vec4(vec3(1.0, 1.0, 1.0), 1.0)");
    expect(ADVANCED_HAIR_FRAGMENT_SRC).not.toContain("vCoverage");
    expect(ADVANCED_HAIR_FRAGMENT_SRC).not.toContain("vec3(1.0, 1.0, 0.0)");
    expect(ADVANCED_HAIR_VERTEX_SRC).not.toContain("vCoverage");
  });

  it("draw size prefers the active render target over the canvas buffer", () => {
    expect(resolveDrawSizePx({ width: 5120, height: 4000 }, { width: 1280, height: 1000 })).toEqual([5120, 4000]);
    expect(resolveDrawSizePx(null, { width: 1280, height: 1000 })).toEqual([1280, 1000]);
  });

  it("A23 defects are gone: degenerate frame, acos lobe, albedo^0.6 tint, key double-count", () => {
    const f = ADVANCED_HAIR_FRAGMENT_SRC;
    // cross(T,V) normal (perpendicular to view -> reflect(-V,N) = -V) removed.
    expect(f).not.toContain("cross(T, V)");
    // acos(dot(T,H)) longitudinal convention removed.
    expect(f).not.toContain("acos(clamp(dot(T, H)");
    // Arbitrary transmission power + independent fibre tint removed.
    expect(f).not.toContain("pow(max(albedo");
    expect(f).not.toContain("vTint");
    expect(f).not.toContain("uAlbedo");
    // Separate key-light contribution (double-counted the HDRI bright
    // region together with env taps) removed.
    expect(f).not.toContain("uKeyIntensity");
    expect(f).not.toContain("uLightDirW");
    expect(f).not.toContain("keySpec");
    // No empirical diffuse/key boosts or root darkening floors.
    expect(f).not.toContain("rootAO");
    expect(f).not.toContain("0.35");
  });

  it("A24 response is present: shared sigma, env integration, cluster visibility", () => {
    const f = ADVANCED_HAIR_FRAGMENT_SRC;
    expect(f).toContain("uSigmaA");
    expect(f).toContain("texelFetch(uEnvDirTex");
    expect(f).toContain("texelFetch(uEnvWeightTex");
    expect(f).toContain("exp(-uSigmaA * pathLen)");
    expect(f).toContain("exp(-uExtinctionK * clusterOd(wi))");
    expect(f).toContain("longitudinalMp");
    expect(f).toContain("azimuthalNp");
    expect(f).toContain("fresnelDielectric");
    // Frame is ribbon-facing (view perp component), psi_o = 0 by construction.
    expect(f).toContain("V - T * dot(V, T)");
    // Transmission ablation gates TT/TRT/residual only.
    expect(f).toContain("uTransmissionOn");
  });
});
