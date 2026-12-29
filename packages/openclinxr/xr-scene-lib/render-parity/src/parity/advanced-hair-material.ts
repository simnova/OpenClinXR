/** Advanced-hair material + draw-size + HDRI key light (split from parity-advanced-hair.ts). */

import type { DensityGridSpec } from "@openclinxr/xr-strand-hair";
import { SHARED_OD_GLSL } from "@openclinxr/xr-strand-hair";
import type { TransportMode } from "@xr-scene-lib/hair-build";
import { MULTIPLE_SCATTERING_GLSL } from "@xr-scene-lib/hair-build";
import type { FibreMaterialRecord } from "@xr-scene-lib/hair-light";
import { brightestFromLuminance, FIBRE_GLSL_COMMON, hdrLuminanceHalfRgba, keyLightFromLuminance } from "@xr-scene-lib/hair-light";
import { DoubleSide, GLSL3, ShaderMaterial } from "three";

const VERTEX = /* glsl */ `
uniform vec2 uDrawSize;
in vec3 aTangent;
in float aRadius;
in float aT;
in float aH;
in float aOd0;
in float aOd1;
in float aOd2;
in float aOd3;
out vec3 vWorldPos;
out vec3 vTangentW;
out vec3 vViewDirW;
out float vT;
out float vH;
out float vOd0;
out float vOd1;
out float vOd2;
out float vOd3;
void main() {
  vec3 p = position;
  vec3 tw = normalize(aTangent);
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  vec4 clipC = projectionMatrix * mvPosition;
  vec4 clipA = projectionMatrix * (modelViewMatrix * vec4(p - tw * 0.002, 1.0));
  vec4 clipB = projectionMatrix * (modelViewMatrix * vec4(p + tw * 0.002, 1.0));
  vec2 sA = clipA.xy / max(clipA.w, 1e-4) * uDrawSize;
  vec2 sB = clipB.xy / max(clipB.w, 1e-4) * uDrawSize;
  vec2 dir = sB - sA;
  float dl = length(dir);
  dir = dl > 1e-6 ? dir / dl : vec2(0.0, 1.0);
  vec2 perp = vec2(-dir.y, dir.x);
  float focalPx = projectionMatrix[1][1] * 0.5 * uDrawSize.y;
  float denom = max(-mvPosition.z, 1e-4);
  float pxWidth = (2.0 * aRadius) * focalPx / denom;
  // pxWidth sizes the ribbon GEOMETRY only; occupancy is opaque + depth-tested.
  clipC.xy += perp * (aH * (pxWidth / uDrawSize)) * clipC.w;
  vWorldPos = p;
  vTangentW = tw;
  vViewDirW = normalize(cameraPosition - p);
  vT = aT;
  vH = aH;
  vOd0 = aOd0;
  vOd1 = aOd1;
  vOd2 = aOd2;
  vOd3 = aOd3;
  gl_Position = clipC;
}
`;

const FRAGMENT = /* glsl */ `
layout(location = 0) out highp vec4 pc_fragColor;
uniform vec3 uSigmaA;
uniform sampler2D uEnvDirTex;
uniform sampler2D uEnvWeightTex;
uniform int uEnvCount;
uniform vec3 uClusterDirs[4];
uniform vec3 uExtinctionK;
uniform float uIor;
uniform float uTiltRad;
uniform float uV0;
uniform float uAzimuthalScale;
uniform float uNpTrimScale;
uniform float uSelfShadowOn;
uniform float uGeometricVis;
uniform float uTransmissionOn;
uniform sampler3D uIndirectTex;
uniform vec3 uIndirectMin;
uniform vec3 uIndirectSize;
uniform float uTransportMode;
uniform float uIndirectOn;
uniform float uOdViewDebug;
uniform float uOdRawDebug;
uniform sampler3D uDensityTex;
uniform vec3 uDensityMin;
uniform vec3 uDensitySize;
uniform float uDensityCell;
uniform float uOdStepFraction;
// A34: physical transport frame (world -> frame rotation R^T + origin) and
// the cluster directions expressed in that frame for OD integration.
// uClusterDirs itself stays world-space for the (orthonormal) selection dot.
uniform mat3 uFrameRotT;
uniform vec3 uFrameOrigin;
uniform vec3 uClusterDirsFrame[4];
uniform float uFlatHair;
uniform sampler2D uEnvTex;
uniform float uEnvTotalLum;
uniform int uLobeCount;
uniform int uRngSeed;
uniform float uCdfMinusPi;
in vec3 vWorldPos;
in vec3 vTangentW;
in vec3 vViewDirW;
in float vT;
in float vH;
in float vOd0;
in float vOd1;
in float vOd2;
in float vOd3;
${FIBRE_GLSL_COMMON}
${MULTIPLE_SCATTERING_GLSL}
// A33 B2: shared optical-depth evaluator — per-fragment trilinear density,
// quarter-cell midpoint steps, slab-bounded exit (same GLSL as the runtime
// consumer; replaces B0 per-vertex nearest-cell CPU OD interpolation).
${SHARED_OD_GLSL}
float gHOd0 = 0.0;
float gHOd1 = 0.0;
float gHOd2 = 0.0;
float gHOd3 = 0.0;
float clusterOd(vec3 wi) {
  float best = -2.0;
  float od = gHOd0;
  float d0 = dot(wi, uClusterDirs[0]); if (d0 > best) { best = d0; od = gHOd0; }
  float d1 = dot(wi, uClusterDirs[1]); if (d1 > best) { best = d1; od = gHOd1; }
  float d2 = dot(wi, uClusterDirs[2]); if (d2 > best) { best = d2; od = gHOd2; }
  float d3 = dot(wi, uClusterDirs[3]); if (d3 > best) { best = d3; od = gHOd3; }
  return od;
}
void main() {
  if (uFlatHair > 0.5) {
    pc_fragColor = vec4(vec3(1.0, 1.0, 1.0), 1.0);
    return;
  }
  vec3 T = normalize(vTangentW);
  vec3 V = normalize(vViewDirW);
  // A34: shading position in the shared physical transport frame.
  vec3 framePos = uFrameRotT * (vWorldPos - uFrameOrigin);
  if (uOdViewDebug > 0.5) {
    float odV = sharedOdIntegrate(uDensityTex, framePos, normalize(uFrameRotT * V), uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
    pc_fragColor = vec4(vec3(1.0 - exp(-odV * 0.35)), 1.0);
    return;
  }
  // Ribbon-facing normal from the view perp component (psi_o = 0 frame).
  // Degenerate only when V is parallel to T: fall back to any tangent perp.
  vec3 Nf = V - T * dot(V, T);
  float nfl = length(Nf);
  if (nfl > 1e-4) {
    Nf /= nfl;
  } else {
    vec3 helper = abs(T.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    Nf = normalize(helper - T * dot(helper, T));
  }
  vec3 Bf = normalize(cross(T, Nf));
  float sinO = clamp(dot(V, T), -1.0, 1.0);
  float cosO = sqrt(max(0.0, 1.0 - sinO * sinO));
  float psiO = atan(dot(V, Bf), dot(V, Nf));
  float h = clamp(vH, -1.0, 1.0);
  vec3 ap0, ap1, ap2, ap3;
  float gammaO, gammaT;
  fibreAttenuation(sinO, cosO, h, ap0, ap1, ap2, ap3, gammaO, gammaT);
  float tSin0, tCos0, tSin1, tCos1, tSin2, tCos2;
  fibreTilted(sinO, cosO, tSin0, tCos0, tSin1, tCos1, tSin2, tCos2);
  float v0 = uV0;
  vec3 lumw3 = vec3(0.2126, 0.7152, 0.0722);
  vec4 apE = vec4(ap0.x, dot(ap1, lumw3), dot(ap2, lumw3), dot(ap3, lumw3));
  vec4 lobeW = uTransmissionOn > 0.5
    ? apE / max(apE.x + apE.y + apE.z + apE.w, 1e-12)
    : vec4(1.0, 0.0, 0.0, 0.0);
  // A33 B2: per-fragment cluster ODs through the shared evaluator (the
  // runtime consumer computes the identical quantities per fragment).
  if (uSelfShadowOn > 0.5) {
    gHOd0 = sharedOdIntegrate(uDensityTex, framePos, uClusterDirsFrame[0], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
    gHOd1 = sharedOdIntegrate(uDensityTex, framePos, uClusterDirsFrame[1], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
    gHOd2 = sharedOdIntegrate(uDensityTex, framePos, uClusterDirsFrame[2], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
    gHOd3 = sharedOdIntegrate(uDensityTex, framePos, uClusterDirsFrame[3], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
  }
  if (uOdRawDebug > 1.5) {
    // Dir-3-only probe in R (alpha is overwritten by the SSAA resolve).
    pc_fragColor = vec4(gHOd3, gHOd3, gHOd3, 1.0);
    return;
  }
  if (uOdRawDebug > 0.5) {
    // Raw OD toward cluster dirs 0..3 in RGBA, before attenuation/saturation.
    pc_fragColor = vec4(gHOd0, gHOd1, gHOd2, gHOd3);
    return;
  }
  vec3 Lo = vec3(0.0);
  for (int s = 0; s < 4096; s++) {
    if (s >= uEnvCount) break;
    vec3 wi = texelFetch(uEnvDirTex, ivec2(s, 0), 0).xyz;
    vec3 wgt = texelFetch(uEnvWeightTex, ivec2(s, 0), 0).rgb;
    float sinI = clamp(dot(wi, T), -1.0, 1.0);
    float cosI = sqrt(max(0.0, 1.0 - sinI * sinI));
    float psiI = cosI > 1e-4 ? atan(dot(wi, Bf), dot(wi, Nf)) : 0.0;
    float psiDiff = wrapPi(psiI - psiO);
    float pLobe = 0.0;
    vec3 K = fibreK(ap0, ap1, ap2, ap3, tSin0, tCos0, tSin1, tCos1, tSin2, tCos2,
                    sinO, cosO, gammaO, gammaT, lobeW, sinI, cosI, psiDiff, pLobe);
    vec3 vis = transportVisibility(clusterOd(wi), uExtinctionK);
    float we = 1.0;
    if (uLobeCount > 0) {
      float pEnv = dot(texture2D(uEnvTex, envUv(wi)).rgb, lumw3) / max(uEnvTotalLum, 1e-12);
      float num = float(uEnvCount) * pEnv;
      we = num / max(num + float(uLobeCount) * pLobe, 1e-20);
    }
    Lo += we * wgt * K * vis;
  }
  // A25 S2 lobe-proposal samples (Chiang et al. sampling: lobe choice by
  // Ap-energy luminance weights, longitudinal inverse-CDF for
  // sin(theta_i) at the lobe's tilted theta_o', trimmed-logistic azimuth
  // about delta_phi; residual uniform). Per-fragment integer-hash RNG makes
  // the sequence deterministic at fixed seed/resolution and decorrelated
  // across fragments. Balance-heuristic MIS against the env proposal.
  if (uLobeCount > 0) {
    uint baseSeed = uint(gl_FragCoord.x) * 374761393u + uint(gl_FragCoord.y) * 668265263u
      + uint(uRngSeed) * 1442695041u + 1u;
    float tSins[4]; float tCoss[4]; float vrs[4]; float centres[4];
    tSins[0] = tSin0; tCoss[0] = tCos0; vrs[0] = v0; centres[0] = -2.0 * gammaO;
    tSins[1] = tSin1; tCoss[1] = tCos1; vrs[1] = 0.25 * v0;
    centres[1] = 2.0 * gammaT - 2.0 * gammaO + 3.14159265359;
    tSins[2] = tSin2; tCoss[2] = tCos2; vrs[2] = 4.0 * v0;
    centres[2] = 4.0 * gammaT - 2.0 * gammaO + 6.28318530718;
    tSins[3] = sinO; tCoss[3] = cosO; vrs[3] = 4.0 * v0; centres[3] = 0.0;
    float lw[4];
    lw[0] = lobeW.x; lw[1] = lobeW.y; lw[2] = lobeW.z; lw[3] = lobeW.w;
    float azS = max(uAzimuthalScale, 1e-4);
    for (int j = 0; j < 512; j++) {
      if (j >= uLobeCount) break;
      uint js = baseSeed + uint(j) * 2654435761u;
      float uPick = randf(js ^ 0x9e3779b9u);
      float u1 = randf(js ^ 0x85ebca6bu);
      float u2 = randf(js ^ 0xc2b2ae35u);
      float u3 = randf(js ^ 0x27d4eb2fu);
      int p = 3;
      float cum = 0.0;
      for (int q = 0; q < 4; q++) {
        cum += lw[q];
        if (uPick < cum) { p = q; break; }
      }
      float vp = max(vrs[p], 1e-4);
      float fac = clamp(1.0 + vp * log(max(u1 + (1.0 - u1) * exp(-2.0 / vp), 1e-12)), -1.0, 1.0);
      float sinIp = clamp(-fac * tSins[p]
        + sqrt(max(0.0, 1.0 - fac * fac)) * cos(6.28318530718 * u2) * tCoss[p], -1.0, 1.0);
      float cosIp = sqrt(max(0.0, 1.0 - sinIp * sinIp));
      float psiDiffS;
      if (p < 3) {
        float denom = u3 * (1.0 - 2.0 * uCdfMinusPi) + uCdfMinusPi;
        float samp = clamp(-azS * log(1.0 / max(denom, 1e-9) - 1.0), -3.14159265359, 3.14159265359);
        psiDiffS = centres[p] + samp;
      } else {
        psiDiffS = 6.28318530718 * u3;
      }
      float psiIW = psiO + psiDiffS;
      vec3 omega = T * sinIp + Nf * (cosIp * cos(psiIW)) + Bf * (cosIp * sin(psiIW));
      float pLobeS = 0.0;
      vec3 K = fibreK(ap0, ap1, ap2, ap3, tSin0, tCos0, tSin1, tCos1, tSin2, tCos2,
                      sinO, cosO, gammaO, gammaT, lobeW, sinIp, cosIp, wrapPi(psiDiffS), pLobeS);
      vec3 Lenv = texture2D(uEnvTex, envUv(normalize(omega))).rgb;
      float pEnv = dot(Lenv, lumw3) / max(uEnvTotalLum, 1e-12);
      float numL = float(uLobeCount) * pLobeS;
      float wl = numL / max(numL + float(uEnvCount) * pEnv, 1e-20);
      vec3 vis = transportVisibility(clusterOd(omega), uExtinctionK);
      Lo += wl * (Lenv / max(pLobeS, 1e-12)) * K * vis / float(uLobeCount);
    }
  }
  // A31: secondary inter-fibre transport. J_ind(x) is the DO mean secondary
  // radiance; isotropic incident radiance integrates the Chiang kernel to
  // sum(Ap), exactly the fibre-scattering normalisation. Modes 2/3 only.
  vec3 LoSec = vec3(0.0);
  if (transportHasSecondary() > 0.5 && uIndirectOn > 0.5) {
    vec3 sumApSec = uTransmissionOn > 0.5 ? (ap0 + ap1 + ap2 + ap3) : ap0;
    LoSec = secondaryOutgoing(sampleIndirectRadiance(framePos), sumApSec);
  }
  pc_fragColor = vec4(Lo + LoSec, 1.0);
}
`;

/** HDRI bright-region solid angle + key intensity (diagnostic readback only; shading uses env samples). */
export function keyLightFromHdr(data: Uint16Array, width: number, height: number): { intensity: number; solidAngleSr: number; brightestLum: number; brightestCol: number; brightestRowTop: number; brightestDir: [number, number, number] } {
  const lums = hdrLuminanceHalfRgba(data, width, height);
  const bright = brightestFromLuminance(lums, width, height);
  const key = keyLightFromLuminance(lums, width, height);
  return { ...key, brightestCol: bright.col, brightestRowTop: bright.rowTop, brightestDir: bright.dir };
}

export function resolveDrawSizePx(
  renderTargetSize: { width: number; height: number } | null,
  drawingBufferSize: { width: number; height: number },
): [number, number] {
  const s = renderTargetSize ?? drawingBufferSize;
  return [Math.max(1, Math.round(s.width)), Math.max(1, Math.round(s.height))];
}

export function createAdvancedHairMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    glslVersion: GLSL3,
    transparent: false,
    depthWrite: true,
    depthTest: true,
    side: DoubleSide,
  });
}


export type AdvancedHairSpec = {
  /** URL of the canonical CXRC binary (served beside the app, temp file). */
  canonicalUrl: string;
  /** Self-shadow ablation control (default true). */
  selfShadow?: boolean;
  /** Transmission (TT+TRT+residual) ablation control (default true). */
  transmission?: boolean;
  /**
   * A30 S2 diagnostic: purely geometric direct survival exp(-OD) instead of
   * the colour-dependent forward approximation exp(-K*OD). Recorded in the
   * readback; never the default grading path.
   */
  geometricVisibility?: boolean;
  /**
   * A31: shared multiple-scattering transport mode. "forward" (A30
   * exp(-K*OD) control, default when neither field is set), "geometric"
   * (exp(-OD) direct only), "secondary-only", "combined" (geometric direct
   * + DO secondary). `geometricVisibility: true` maps to "geometric".
   */
  transportMode?: TransportMode;
  /** A31: DO source-iteration order count (default shared 8). */
  transportOrders?: number;
  /** A31 S1 diagnostic: output 1-exp(-clusterOD(view)*0.35) greyscale (GPU OD probe). */
  odViewDebug?: boolean;
  /** Flat white hair-ID over a black body (hair-only coverage mask). */
  flatHair?: boolean;
  /**
   * A24: explicit validated fibre-material record (synthetic-bundle
   * captures only). The grading path NEVER passes this or a colour: the
   * material is resolved from the served strand-hair.json attachment.
   */
  fibreMaterial?: FibreMaterialRecord;
  /** Deterministic HDRI directional sample count (A25: stratified sampler, max 4096; final policy set by the N/2N convergence ladder). */
  envSampleCount?: number;
  /** Stratified HDRI sampler scramble seed (default 0; fixed seed = repeatable). */
  envScrambleSeed?: number;
  /** A25 S2: per-fragment Chiang lobe samples combined with the env
   *  samples by multiple importance sampling (balance heuristic). 0 = env-only. */
  lobeSampleCount?: number;
  /** A25 bundle-fixture control: hide the subject body entirely (matched bundle has no head/body). */
  hideBody?: boolean;
  /** A27 hair-only control: force a pure black scene background (identical backdrop for app/harness/Cycles). */
  blackBackground?: boolean;
  /** A25 bundle-fixture control: matte neutral (linear 0.18) backing plane at `center` (three coords), facing +Z, `size` metres square. Skipped in flat-mask mode. */
  backingPlane?: { center: [number, number, number]; size: number } | undefined;
  /** Equirect HDRI URL; defaults to rigOverride.hdri.url. */
  hdriUrl?: string;
  /** A23 synthetic-fixture control: build ribbons in reverse child order (draw-order stability probe). */
  reverseOrder?: boolean;
  /**
   * A34 S1: frozen groom matrix (column-major 16, three layout) the
   * canonical world curves were posed under. The shared physical transport
   * frame (polar rotation R, origin = matrix translation) is derived from
   * it and canonical points are mapped into that frame for density/OD/
   * secondary transport — the same frame the runtime derives from its live
   * groom matrix. Absent = identity world frame (synthetic bundles).
   */
  transportGroomMatrix?: number[] | undefined;
};

export type AdvancedHairReadback = {
  canonicalUrl: string;
  childCount: number;
  pointsPerChild: number;
  segments: number;
  bodyProjectionApplied: boolean;
  radiusMinM: number;
  radiusMaxM: number;
  selfShadow: boolean;
  transmission: boolean;
  /** A30 S2: exp(-OD) geometric survival diagnostic active (not grading). */
  geometricVisibility: boolean;
  /** A31: resolved shared transport mode + DO field accounting. */
  transportMode: TransportMode;
  transport: {
    albedo: [number, number, number];
    orders: number;
    grid: DensityGridSpec;
    densityIntegralM2: number;
    integratedKappaVolume: number;
    indirectMeanY: number;
    indirectMeanMax: number;
    energy: {
      injected: [number, number, number]; absorbed: [number, number, number];
      escaped: [number, number, number]; remaining: [number, number, number]; residual: [number, number, number];
    };
    orderStats: { order: number; meanRadiance: [number, number, number]; maxRadiance: [number, number, number] }[];
    boundaryRadianceAxes: [number, number, number][];
    elapsedMs: number;
  };
  flatHair: boolean;
  blackBackground: boolean;
  fibreMaterial: FibreMaterialRecord;
  materialHash: string;
  envSamples: { count: number; totalLuminanceIntegral: number; seed: number };
  visibilityClusters: {
    count: number;
    dirs: [number, number, number][];
    extinctionPerCrossing: [number, number, number];
    odPerCluster: { odMin: number; odMax: number; odMean: number }[];
    mode: string;
  };
  /** A34 S1: shared physical transport frame the density/transport were built in. */
  transportFrame: {
    signature: string;
    singularValues: [number, number, number];
    det: number;
    originWorld: [number, number, number];
    rotation: number[];
    localToFrame: number[];
    source: string;
  };
  /** A33 B2 shared evaluator identity + sampled truncation accounting. */
  sharedOd: {
    stepFraction: number; interpolation: string; integration: string;
    grid: DensityGridSpec; densityIntegralM2: number; densityEscapedWeight: number;
    sampledTruncatedCount: number; sampledMaxStepsRequired: number;
    sampledChildStride: number;
  };
  ior: number;
  roughnessLongitudinal: number;
  roughnessAzimuthal: number;
  opticalDepth: {
    cellM: number; qext: number; odMin: number; odMax: number; odMean: number;
  };
  directionalSamples: { envSamples: number; clusters: number; lobeSamples: number };
  keyIntensity: number;
  keySolidAngleSr: number;
  vertexCount: number;
  indexCount: number;
  displayTransform: string;
  drawSizePx: [number, number];
  occupancy: "opaque-depth-tested";
  keyBrightestCol: number;
  keyBrightestRowTop: number;
  keyBrightestDir: [number, number, number];
};
