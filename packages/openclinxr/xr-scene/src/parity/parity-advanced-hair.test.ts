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
    expect(ADVANCED_HAIR_FRAGMENT_SRC).toContain("vec4(Lo + LoSec, 1.0)");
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
    // The only 0.35 in the shader is the A31 OD-probe encoding constant
    // (matching the runtime debug-5 map), not a shading term. A33: the
    // probe ray itself goes through the shared evaluator toward V.
    expect(f).toContain("1.0 - exp(-odV * 0.35)");
    expect(f).toContain("sharedOdIntegrateFrame(uDensityTex, framePos, normalize(uFrameRotT * V)");
    // A35 S1: harness cluster dirs are frame-space; frame entry only.
    expect(f).toContain("sharedOdIntegrateFrame(uDensityTex, framePos, uClusterDirsFrame[0]");
  });

  it("A24 response is present: shared sigma, env integration, cluster visibility", () => {
    const f = ADVANCED_HAIR_FRAGMENT_SRC;
    expect(f).toContain("uSigmaA");
    expect(f).toContain("texelFetch(uEnvDirTex");
    expect(f).toContain("texelFetch(uEnvWeightTex");
    expect(f).toContain("exp(-uSigmaA * pathLen)");
    // A31: visibility goes through the shared transport evaluator (forward
    // exp(-K*OD) is mode 0 inside it; geometric/secondary/combined are 1/2/3).
    expect(f).toContain("transportVisibility(clusterOd(wi), uExtinctionK)");
    expect(f).toContain("exp(-extinctionK * od)");
    expect(f).toContain("sampleIndirectRadiance(framePos)");
    expect(f).toContain("uFrameRotT * (vWorldPos - uFrameOrigin)");
    expect(f).toContain("secondaryOutgoing");
    expect(f).toContain("longitudinalMp");
    expect(f).toContain("azimuthalNp");
    expect(f).toContain("fresnelDielectric");
    // Frame is ribbon-facing (view perp component), psi_o = 0 by construction.
    expect(f).toContain("V - T * dot(V, T)");
    // Transmission ablation gates TT/TRT/residual only.
    expect(f).toContain("uTransmissionOn");
  });

  it("A25 conventions: negated-alpha tilt (R +2a, TT -a, TRT -4a), Blender azimuthal centres, no pow() Fresnel", () => {
    const f = ADVANCED_HAIR_FRAGMENT_SRC;
    expect(f).toContain("sinO * c2 + cosO * s2");
    expect(f).toContain("sinO * c1 - cosO * s1");
    expect(f).toContain("sinO * c4 - cosO * s4");
    expect(f).toContain("psiDiff - (-2.0 * gammaO)");
    expect(f).toContain("4.0 * gammaT - 2.0 * gammaO");
    // Undefined negative-base pow(x, 2.0) in dielectric Fresnel eliminated.
    expect(f).not.toContain("pow(");
    expect(f).toContain("rsn * rsn");
    // HDRI loop supports progressive counts beyond the old 256 cap.
    expect(f).toContain("s < 4096");
    expect(f).not.toContain("s < 256");
  });

  it("A25 MIS: lobe proposal with balance-heuristic weights against the env proposal", () => {
    const f = ADVANCED_HAIR_FRAGMENT_SRC;
    expect(f).toContain("uEnvTex");
    expect(f).toContain("uLobeCount");
    expect(f).toContain("fibreK");
    expect(f).toContain("lobePdf");
    // Balance-heuristic weights for both techniques, correctly normalised.
    expect(f).toContain("float(uEnvCount) * pEnv");
    // Lobe estimator carries the 1/n_l factor; env estimator carries it in wgt.
    expect(f).toContain("/ float(uLobeCount)");
    // Deterministic per-fragment RNG (integer hash of fragment coords).
    expect(f).toContain("gl_FragCoord");
    expect(f).toContain("hash32");
  });
});
