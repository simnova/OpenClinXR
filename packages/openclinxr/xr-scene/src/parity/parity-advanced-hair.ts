/**
 * A24 S3: opt-in capture-only advanced three.js hair mode over the frozen
 * canonical children (parity-canonical.ts). The shipped strand mesh is
 * hidden; this module draws camera-facing ribbons at PHYSICAL fibre width
 * (no minimum-width clamp, no coverage alpha) with the shared A24 fibre
 * material (parity-fibre-material.ts) and a Chiang et al. 2016
 * single-fibre response (parity-fibre-scattering.ts, mirrored in GLSL
 * below): R/TT/TRT/residual lobes in a non-degenerate fibre frame
 * (tangent + ribbon-facing normal from the view perp component, never
 * cross(T,V) as a surface normal), Beer-Lambert transmission from the
 * shared sigmaA, dielectric Fresnel, cuticle-tilt shifts.
 *
 * Illumination is a deterministic importance-sampled directional
 * representation of the studio HDRI (parity-hdri-scan.ts
 * buildEnvDirectionSamples): every source counted once, no separate key
 * light. Strand self-shadowing is per-incident-direction: the existing
 * deep-opacity density field is ray-marched toward 4 dominant cluster
 * directions, and an env sample inherits the OD of its nearest cluster;
 * direct transmittance over the expected fibre-crossing count uses the
 * dual-scattering forward attenuation exp(-K_c * OD) with K_c derived
 * from the shared sigmaA (parity-fibre-material.ts
 * fibreExtinctionPerCrossing), not opaque exp(-OD).
 *
 * Documented approximations: lobes p>=4 folded into the residual term;
 * hard cluster assignment for visibility (4 clusters); visibility is
 * hair-only (no hair-to-body receiver shadows — body depth occlusion of
 * strands behind the body is retained via opaque depth testing, and the
 * canonical bodyOcc factor is recorded in the canonical/readback but not
 * applied as a shading multiplier, as Cycles has no such factor);
 * multiple scattering between fibres omitted (the K*OD term attenuates
 * the direct beam only). This path runs only from a parity spec carrying
 * `advancedHair`; production strand-hair.ts is untouched.
 */

import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DoubleSide,
  FloatType,
  GLSL3,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NearestFilter,
  PlaneGeometry,
  RGBAFormat,
  RepeatWrapping,
  ShaderMaterial,
  type Object3D,
  type Scene,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import {
  computeOpticalDepth,
  parseCanonicalHair,
} from "./parity-canonical.js";
import {
  resolveFibreMaterial,
  sha256Hex,
  validateFibreMaterialRecord,
  fibreExtinctionPerCrossing,
  type FibreMaterialRecord,
} from "./parity-fibre-material.js";
import {
  brightestFromLuminance,
  buildEnvDirectionSamples,
  hdrLuminanceHalfRgba,
  hdrRgbHalfRgba,
  keyLightFromLuminance,
} from "./parity-hdri-scan.js";

export type AdvancedHairSpec = {
  /** URL of the canonical CXRC binary (served beside the app, temp file). */
  canonicalUrl: string;
  /** Self-shadow ablation control (default true). */
  selfShadow?: boolean;
  /** Transmission (TT+TRT+residual) ablation control (default true). */
  transmission?: boolean;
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
  /** A25 bundle-fixture control: matte neutral (linear 0.18) backing plane at `center` (three coords), facing +Z, `size` metres square. Skipped in flat-mask mode. */
  backingPlane?: { center: [number, number, number]; size: number } | undefined;
  /** Equirect HDRI URL; defaults to rigOverride.hdri.url. */
  hdriUrl?: string;
  /** A23 synthetic-fixture control: build ribbons in reverse child order (draw-order stability probe). */
  reverseOrder?: boolean;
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
  flatHair: boolean;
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
uniform float uTransmissionOn;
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
float wrapPi(float a) {
  float x = mod(a + 3.14159265359, 6.28318530718);
  return (x < 0.0 ? x + 6.28318530718 : x) - 3.14159265359;
}
float logI0(float x) {
  float ax = abs(x);
  if (ax > 12.0) {
    return ax - 0.5 * log(6.28318530718 * ax) + log(1.0 + 1.0 / (8.0 * ax) + 9.0 / (128.0 * ax * ax));
  }
  float x2 = ax * ax * 0.25;
  float sum = 1.0;
  float term = 1.0;
  for (int k = 1; k < 24; k++) {
    term *= x2 / float(k * k);
    sum += term;
    if (term < sum * 1e-7) break;
  }
  return log(sum);
}
float longitudinalMp(float sinI, float cosI, float sinO, float cosO, float vIn) {
  float v = max(vIn, 1e-4);
  float a = cosI * cosO / v;
  float b = sinI * sinO / v;
  if (v <= 0.1) {
    return exp(logI0(a) - b - 1.0 / v + 0.6931471805599453 - log(2.0 * v));
  }
  return exp(-b + logI0(a)) / (sinh(1.0 / v) * 2.0 * v);
}
float azimuthalNp(float dphi) {
  float s = max(uAzimuthalScale, 1e-4);
  float e = exp(-abs(dphi) / s);
  return (e / (s * (1.0 + e) * (1.0 + e))) * uNpTrimScale;
}
float fresnelDielectric(float cosI) {
  float c = clamp(cosI, 0.0, 1.0);
  float sin2t = (1.0 - c * c) / (uIor * uIor);
  if (sin2t >= 1.0) return 1.0;
  float cosT = sqrt(1.0 - sin2t);
  float rsn = (c - uIor * cosT) / (c + uIor * cosT);
  float rs = rsn * rsn;
  float rpn = (uIor * c - cosT) / (uIor * c + cosT);
  float rp = rpn * rpn;
  return 0.5 * (rs + rp);
}
// A25 S2 MIS helpers. fibreK evaluates the RGB kernel and the scalar
// lobe-mixture pdf (per steradian) at one incident direction.
vec3 fibreK(vec3 ap0, vec3 ap1, vec3 ap2, vec3 ap3,
            float tSin0, float tCos0, float tSin1, float tCos1, float tSin2, float tCos2,
            float sinO, float cosO, float gammaO, float gammaT, vec4 lobeW,
            float sinI, float cosI, float psiDiff, out float lobePdf) {
  float v0 = uV0;
  float t0 = longitudinalMp(sinI, cosI, tSin0, tCos0, v0)
    * azimuthalNp(wrapPi(psiDiff - (-2.0 * gammaO)));
  vec3 K = ap0 * t0;
  lobePdf = lobeW.x * t0;
  if (uTransmissionOn > 0.5) {
    float t1 = longitudinalMp(sinI, cosI, tSin1, tCos1, 0.25 * v0)
      * azimuthalNp(wrapPi(psiDiff - (2.0 * gammaT - 2.0 * gammaO + 3.14159265359)));
    float t2 = longitudinalMp(sinI, cosI, tSin2, tCos2, 4.0 * v0)
      * azimuthalNp(wrapPi(psiDiff - (4.0 * gammaT - 2.0 * gammaO + 6.28318530718)));
    float t3 = longitudinalMp(sinI, cosI, sinO, cosO, 4.0 * v0) * 0.15915494309;
    K += ap1 * t1 + ap2 * t2 + ap3 * t3;
    lobePdf += lobeW.y * t1 + lobeW.z * t2 + lobeW.w * t3;
  }
  return K;
}
vec2 envUv(vec3 d) {
  float u = atan(d.z, d.x) * 0.15915494309 + 0.5;
  float v = 0.5 - asin(clamp(d.y, -1.0, 1.0)) * 0.31830988618;
  return vec2(u, v);
}
uint hash32(uint x) {
  x ^= x >> 16; x *= 2246822519u; x ^= x >> 13; x *= 3266489917u; x ^= x >> 16;
  return x;
}
float randf(uint seed) {
  return float(hash32(seed)) * (1.0 / 4294967296.0);
}
float clusterOd(vec3 wi) {
  float best = -2.0;
  float od = vOd0;
  float d0 = dot(wi, uClusterDirs[0]); if (d0 > best) { best = d0; od = vOd0; }
  float d1 = dot(wi, uClusterDirs[1]); if (d1 > best) { best = d1; od = vOd1; }
  float d2 = dot(wi, uClusterDirs[2]); if (d2 > best) { best = d2; od = vOd2; }
  float d3 = dot(wi, uClusterDirs[3]); if (d3 > best) { best = d3; od = vOd3; }
  return od;
}
void main() {
  if (uFlatHair > 0.5) {
    pc_fragColor = vec4(vec3(1.0, 1.0, 1.0), 1.0);
    return;
  }
  vec3 T = normalize(vTangentW);
  vec3 V = normalize(vViewDirW);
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
  float gammaO = asin(h);
  float cosGammaO = sqrt(max(0.0, 1.0 - h * h));
  float sinThetaT = sinO / uIor;
  float cosThetaT = sqrt(max(0.0, 1.0 - sinThetaT * sinThetaT));
  float etap = cosO > 1e-6 ? sqrt(max(uIor * uIor - sinO * sinO, 1e-12)) / cosO : uIor;
  float sinGammaT = clamp(h / etap, -1.0, 1.0);
  float cosGammaT = sqrt(max(0.0, 1.0 - sinGammaT * sinGammaT));
  float gammaT = asin(sinGammaT);
  float pathLen = 2.0 * cosGammaT / max(cosThetaT, 1e-6);
  vec3 segT = exp(-uSigmaA * pathLen);
  float f = fresnelDielectric(cosO * cosGammaO);
  vec3 ap0 = vec3(f);
  vec3 ap1 = (1.0 - f) * (1.0 - f) * segT;
  vec3 ap2 = ap1 * segT * f;
  vec3 ap3 = ap2 * segT * f / max(vec3(1.0) - segT * f, vec3(1e-9));
  // Blender-effective (negated-alpha) tilt: R +2a, TT -a, TRT -4a.
  float a = uTiltRad;
  float s1 = sin(a), c1 = cos(a);
  float s2 = 2.0 * s1 * c1, c2 = c1 * c1 - s1 * s1;
  float s4 = 2.0 * s2 * c2, c4 = c2 * c2 - s2 * s2;
  float tSin0 = sinO * c2 + cosO * s2;
  float tCos0 = abs(cosO * c2 - sinO * s2);
  float tSin1 = sinO * c1 - cosO * s1;
  float tCos1 = abs(cosO * c1 + sinO * s1);
  float tSin2 = sinO * c4 - cosO * s4;
  float tCos2 = abs(cosO * c4 + sinO * s4);
  float v0 = uV0;
  vec3 lumw3 = vec3(0.2126, 0.7152, 0.0722);
  vec4 apE = vec4(f, dot(ap1, lumw3), dot(ap2, lumw3), dot(ap3, lumw3));
  vec4 lobeW = uTransmissionOn > 0.5
    ? apE / max(apE.x + apE.y + apE.z + apE.w, 1e-12)
    : vec4(1.0, 0.0, 0.0, 0.0);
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
    vec3 vis = uSelfShadowOn > 0.5 ? exp(-uExtinctionK * clusterOd(wi)) : vec3(1.0);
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
      vec3 vis = uSelfShadowOn > 0.5 ? exp(-uExtinctionK * clusterOd(omega)) : vec3(1.0);
      Lo += wl * (Lenv / max(pLobeS, 1e-12)) * K * vis / float(uLobeCount);
    }
  }
  pc_fragColor = vec4(Lo, 1.0);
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

export const ADVANCED_HAIR_VERTEX_SRC = VERTEX;
export const ADVANCED_HAIR_FRAGMENT_SRC = FRAGMENT;

function envDataTexture(samples: Float32Array, count: number): DataTexture {
  const packed = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    packed[i * 4] = samples[i * 3] as number;
    packed[i * 4 + 1] = samples[i * 3 + 1] as number;
    packed[i * 4 + 2] = samples[i * 3 + 2] as number;
    packed[i * 4 + 3] = 0;
  }
  const tex = new DataTexture(packed, count, 1, RGBAFormat, FloatType);
  tex.minFilter = NearestFilter;
  tex.magFilter = NearestFilter;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export async function installAdvancedHair(args: {
  scene: Scene;
  root: Object3D;
  strandObject: Object3D | null;
  bodyGlb: string;
  spec: AdvancedHairSpec;
  hdriUrl: string | null;
  brightestDir: [number, number, number];
  renderer: WebGLRenderer;
}): Promise<{ readback: AdvancedHairReadback; object: Object3D }> {
  const { scene, root, strandObject, spec } = args;
  const hdriUrl = spec.hdriUrl ?? args.hdriUrl;
  if (!hdriUrl) throw new Error("advancedHair requires an HDRI url (rigOverride.hdri.url) — refusing");
  // A24: grading-path colour/roughness overrides are refused outright; the
  // shared material record is the only pigment source.
  const specAny = spec as unknown as Record<string, unknown>;
  for (const banned of ["color", "roughnessLongitudinal", "roughnessAzimuthal", "roughness", "ior"]) {
    if (specAny[banned] !== undefined) {
      throw new Error(`advancedHair: spec.${banned} override refused — A24 grading path resolves pigment only from the strand-hair.json attachment (or a validated fibreMaterial record for synthetic bundles)`);
    }
  }
  const envCount = spec.envSampleCount ?? 64;
  if (!Number.isInteger(envCount) || envCount < 1 || envCount > 4096) {
    throw new Error(`advancedHair: envSampleCount ${envCount} out of range 1..4096 — refusing`);
  }
  const lobeCount = spec.lobeSampleCount ?? 0;
  if (!Number.isInteger(lobeCount) || lobeCount < 0 || lobeCount > 512) {
    throw new Error(`advancedHair: lobeSampleCount ${lobeCount} out of range 0..512 — refusing`);
  }

  const canRes = await fetch(spec.canonicalUrl);
  if (!canRes.ok) throw new Error(`advancedHair: ${spec.canonicalUrl} answered ${canRes.status} — refusing`);
  const hair = parseCanonicalHair(await canRes.arrayBuffer());

  // A24 S1: resolve the shared fibre material from the served attachment.
  let fibreMaterial: FibreMaterialRecord;
  if (spec.fibreMaterial) {
    fibreMaterial = validateFibreMaterialRecord(spec.fibreMaterial);
  } else {
    const idxRes = await fetch("/generated-humanoids/strand-hair.json");
    if (!idxRes.ok) throw new Error("advancedHair: strand-hair.json fetch failed — refusing");
    const idxBytes = new Uint8Array(await idxRes.arrayBuffer());
    const index = JSON.parse(new TextDecoder().decode(idxBytes)) as Record<string, { color?: string }>;
    const actorFile = (args.bodyGlb.split("/").pop() ?? "").replace(".motion-bind.glb", ".glb");
    const entry = index[actorFile];
    if (!entry?.color) throw new Error(`advancedHair: no attachment colour for ${actorFile} — refusing`);
    fibreMaterial = resolveFibreMaterial({
      sourceAttachmentPath: "/generated-humanoids/strand-hair.json",
      sourceAttachmentSha256: sha256Hex(idxBytes),
      glbKey: actorFile,
      colorHex: entry.color,
    });
  }

  const hdrTexture = await new HDRLoader().loadAsync(hdriUrl);
  hdrTexture.flipY = false;
  hdrTexture.minFilter = LinearFilter;
  hdrTexture.magFilter = LinearFilter;
  hdrTexture.wrapS = RepeatWrapping;
  hdrTexture.wrapT = ClampToEdgeWrapping;
  hdrTexture.needsUpdate = true;
  const hdrData = (hdrTexture.image as { data?: Uint16Array; width: number; height: number });
  if (!hdrData.data) throw new Error("advancedHair: HDRI decoded without pixel data — refusing");
  const key = keyLightFromHdr(hdrData.data, hdrData.width, hdrData.height);
  const rgb = hdrRgbHalfRgba(hdrData.data, hdrData.width, hdrData.height);
  const envSamples = buildEnvDirectionSamples(rgb, hdrData.width, hdrData.height, envCount, 4, {
    seed: spec.envScrambleSeed ?? 0,
  });
  const clusterDirs: [number, number, number][] = [];
  for (let i = 0; i < 4; i++) {
    const d = envSamples.clusterDirs[Math.min(i, envSamples.clusterDirs.length - 1)] ?? key.brightestDir;
    clusterDirs.push([d[0], d[1], d[2]]);
  }
  const extinctionK = fibreExtinctionPerCrossing(fibreMaterial.absorptionSigmaA, fibreMaterial.ior);
  const selfShadowOn = spec.selfShadow !== false && spec.flatHair !== true;

  // Per-cluster optical depth over the shared density field (skipped when
  // self-shadowing is ablated or in flat mask mode).
  const nPts = hair.childCount * hair.pointsPerChild;
  const odClusters: Float32Array[] = [];
  const odStats: { odMin: number; odMax: number; odMean: number }[] = [];
  let odSettings: { effectiveCellM: number; qext: number } = { effectiveCellM: 0, qext: 1 };
  if (selfShadowOn) {
    for (const dir of clusterDirs) {
      const res = computeOpticalDepth(hair, dir);
      odClusters.push(res.od);
      odStats.push({ odMin: res.odMin, odMax: res.odMax, odMean: res.odMean });
      odSettings = { effectiveCellM: res.settings.effectiveCellM, qext: res.settings.qext };
    }
  } else {
    for (let i = 0; i < 4; i++) {
      odClusters.push(new Float32Array(nPts));
      odStats.push({ odMin: 0, odMax: 0, odMean: 0 });
    }
  }
  const { childCount, pointsPerChild } = hair;
  const vertCount = childCount * (pointsPerChild - 1) * 4;
  const positions = new Float32Array(vertCount * 3);
  const tangents = new Float32Array(vertCount * 3);
  const radiusAttr = new Float32Array(vertCount);
  const tAttr = new Float32Array(vertCount);
  const hAttr = new Float32Array(vertCount);
  const odAttrs = [new Float32Array(vertCount), new Float32Array(vertCount), new Float32Array(vertCount), new Float32Array(vertCount)];
  const indices = new Uint32Array(childCount * (pointsPerChild - 1) * 6);
  const rec = hair.records;
  const pt = (c: number, j: number, out: [number, number, number]): void => {
    const b = (c * pointsPerChild + j) * 5;
    out[0] = rec[b] as number; out[1] = rec[b + 1] as number; out[2] = rec[b + 2] as number;
  };
  let v = 0; let ii = 0;
  const childOrder = Array.from({ length: childCount }, (_, i) => (spec.reverseOrder === true ? childCount - 1 - i : i));
  for (const c of childOrder) {
    for (let j = 0; j < pointsPerChild - 1; j++) {
      const base = v;
      for (let k = 0; k < 2; k++) {
        const jj = j + k;
        pt(c, jj, pa);
        pt(c, Math.max(jj - 1, 0), pb);
        const nb: [number, number, number] = [0, 0, 0]; pt(c, Math.min(jj + 1, pointsPerChild - 1), nb);
        let tx = nb[0] - pb[0], ty = nb[1] - pb[1], tz = nb[2] - pb[2];
        const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
        const rb = (c * pointsPerChild + jj) * 5;
        for (let sIdx = 0; sIdx < 2; sIdx++) {
          positions[v * 3] = pa[0]; positions[v * 3 + 1] = pa[1]; positions[v * 3 + 2] = pa[2];
          tangents[v * 3] = tx; tangents[v * 3 + 1] = ty; tangents[v * 3 + 2] = tz;
          radiusAttr[v] = rec[rb + 3] as number;
          tAttr[v] = pointsPerChild > 1 ? jj / (pointsPerChild - 1) : 0;
          hAttr[v] = sIdx === 0 ? -1 : 1;
          for (let ci = 0; ci < 4; ci++) (odAttrs[ci] as Float32Array)[v] = odClusters[ci]?.[c * pointsPerChild + jj] as number;
          v += 1;
        }
      }
      indices[ii++] = base; indices[ii++] = base + 1; indices[ii++] = base + 2;
      indices[ii++] = base + 1; indices[ii++] = base + 3; indices[ii++] = base + 2;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aTangent", new BufferAttribute(tangents, 3));
  geometry.setAttribute("aRadius", new BufferAttribute(radiusAttr, 1));
  geometry.setAttribute("aT", new BufferAttribute(tAttr, 1));
  geometry.setAttribute("aH", new BufferAttribute(hAttr, 1));
  geometry.setAttribute("aOd0", new BufferAttribute(odAttrs[0] as Float32Array, 1));
  geometry.setAttribute("aOd1", new BufferAttribute(odAttrs[1] as Float32Array, 1));
  geometry.setAttribute("aOd2", new BufferAttribute(odAttrs[2] as Float32Array, 1));
  geometry.setAttribute("aOd3", new BufferAttribute(odAttrs[3] as Float32Array, 1));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();

  const material = createAdvancedHairMaterial();
  material.name = "parity_advanced_hair";
  const cdfMinusPi = 1 / (1 + Math.exp(Math.PI / Math.max(fibreMaterial.azimuthalScale, 1e-4)));
  material.uniforms["uDrawSize"] = { value: new Vector2(2, 2) };
  material.uniforms["uSigmaA"] = { value: new Vector3(...fibreMaterial.absorptionSigmaA) };
  material.uniforms["uEnvDirTex"] = { value: envDataTexture(envSamples.dirs, envSamples.count) };
  material.uniforms["uEnvWeightTex"] = { value: envDataTexture(envSamples.weightsRgb, envSamples.count) };
  material.uniforms["uEnvCount"] = { value: envSamples.count };
  material.uniforms["uClusterDirs"] = { value: clusterDirs.map((d) => new Vector3(...d).normalize()) };
  material.uniforms["uExtinctionK"] = { value: new Vector3(...extinctionK) };
  material.uniforms["uIor"] = { value: fibreMaterial.ior };
  material.uniforms["uTiltRad"] = { value: fibreMaterial.cuticleTiltRad };
  material.uniforms["uV0"] = { value: fibreMaterial.longitudinalVariance };
  material.uniforms["uAzimuthalScale"] = { value: fibreMaterial.azimuthalScale };
  material.uniforms["uNpTrimScale"] = { value: 1 / Math.max(1 - 2 * cdfMinusPi, 1e-12) };
  material.uniforms["uSelfShadowOn"] = { value: selfShadowOn ? 1 : 0 };
  material.uniforms["uTransmissionOn"] = { value: spec.transmission === false ? 0 : 1 };
  material.uniforms["uFlatHair"] = { value: spec.flatHair === true ? 1 : 0 };
  // A25 S2 MIS: full HDRI as a float texture (row 0 = file top) for env
  // radiance/pdf evaluation at lobe-sampled and env-sampled directions.
  material.uniforms["uEnvTotalLum"] = { value: envSamples.totalLuminanceIntegral };
  material.uniforms["uLobeCount"] = { value: lobeCount };
  material.uniforms["uRngSeed"] = { value: spec.envScrambleSeed ?? 0 };
  material.uniforms["uCdfMinusPi"] = { value: cdfMinusPi };
  {
    const ew = hdrData.width, eh = hdrData.height;
    const packedEnv = new Float32Array(ew * eh * 4);
    for (let i = 0; i < ew * eh; i++) {
      packedEnv[i * 4] = rgb[i * 3] as number;
      packedEnv[i * 4 + 1] = rgb[i * 3 + 1] as number;
      packedEnv[i * 4 + 2] = rgb[i * 3 + 2] as number;
      packedEnv[i * 4 + 3] = 1;
    }
    const envTex = new DataTexture(packedEnv, ew, eh, RGBAFormat, FloatType);
    envTex.minFilter = NearestFilter;
    envTex.magFilter = NearestFilter;
    envTex.wrapS = RepeatWrapping;
    envTex.wrapT = ClampToEdgeWrapping;
    envTex.flipY = false;
    envTex.needsUpdate = true;
    material.uniforms["uEnvTex"] = { value: envTex };
  }

  const mesh = new Mesh(geometry, material);
  mesh.name = "parity_advanced_hair_mesh";
  mesh.frustumCulled = false;
  const drawSize = material.uniforms["uDrawSize"]?.value as Vector2;
  const drawSizePx: [number, number] = [2, 2];
  mesh.onBeforeRender = (renderer) => {
    const rt = renderer.getRenderTarget();
    const db = renderer.getDrawingBufferSize(new Vector2());
    const [w, h] = resolveDrawSizePx(
      rt ? { width: rt.width, height: rt.height } : null,
      { width: db.x, height: db.y },
    );
    drawSize.set(w, h);
    drawSizePx[0] = w; drawSizePx[1] = h;
  };
  const group = new Group();
  group.name = "parity_advanced_hair";
  group.add(mesh);
  scene.add(group);

  if (strandObject) {
    strandObject.traverse((o) => { if ((o as Mesh).isMesh) o.visible = false; });
  }
  if (spec.hideBody === true) {
    // A25 matched-bundle fixture: no head/body in frame (root meshes only;
    // the advanced group lives directly on the scene).
    root.traverse((o) => { if ((o as Mesh).isMesh) o.visible = false; });
  }
  if (spec.backingPlane && spec.flatHair !== true) {
    const bp = spec.backingPlane;
    const bpMat = new MeshStandardMaterial({ roughness: 1, metalness: 0 });
    bpMat.color.setRGB(0.18, 0.18, 0.18); // numeric setRGB = working (linear) space
    bpMat.name = "parity_advanced_bundle_backing";
    const bpMesh = new Mesh(new PlaneGeometry(bp.size, bp.size), bpMat);
    bpMesh.name = "parity_advanced_bundle_backing_mesh";
    bpMesh.position.set(bp.center[0], bp.center[1], bp.center[2]);
    scene.add(bpMesh);
  }
  if (spec.flatHair === true) {
    const black = new MeshBasicMaterial({ color: 0x000000, toneMapped: false });
    black.name = "parity_advanced_mask_body";
    scene.background = new Color(0x000000);
    const excluded = (m: { name?: string } | undefined): boolean =>
      !!m?.name && (/eyebrow|eyelash/i.test(m.name) || /fitted_hair_toigo/i.test(m.name));
    const excludedMesh = (o: Object3D): boolean => {
      const meshObj = o as Mesh;
      const mats = Array.isArray(meshObj.material) ? meshObj.material : [meshObj.material];
      return mats.some((m) => excluded(m as { name?: string })) || /eyebrow|eyelash/i.test(o.name);
    };
    root.traverse((o) => {
      if (!(o as Mesh).isMesh) return;
      let anc: Object3D | null = o.parent;
      let inStrand = false;
      while (anc) { if (anc.name === "strand_hair") { inStrand = true; break; } anc = anc.parent; }
      if (inStrand) return;
      if (excludedMesh(o)) { o.visible = false; return; }
      (o as Mesh).material = black;
    });
  }

  let rMin = Infinity, rMax = -Infinity;
  for (let i = 3; i < rec.length; i += 5) { const r = rec[i] as number; rMin = Math.min(rMin, r); rMax = Math.max(rMax, r); }
  const readback: AdvancedHairReadback = {
    canonicalUrl: spec.canonicalUrl,
    childCount, pointsPerChild, segments: hair.segments,
    bodyProjectionApplied: hair.bodyProjectionApplied,
    radiusMinM: rMin, radiusMaxM: rMax,
    selfShadow: selfShadowOn,
    transmission: spec.transmission !== false,
    flatHair: spec.flatHair === true,
    fibreMaterial,
    materialHash: fibreMaterial.materialHash,
    envSamples: { count: envSamples.count, totalLuminanceIntegral: envSamples.totalLuminanceIntegral, seed: envSamples.seed },
    visibilityClusters: {
      count: clusterDirs.length,
      dirs: clusterDirs,
      extinctionPerCrossing: extinctionK,
      odPerCluster: odStats,
      mode: selfShadowOn
        ? "per-cluster OD (density field toward 4 dominant dirs), transmittance exp(-K*OD) with K from shared sigmaA; hard nearest-cluster assignment per env sample"
        : "off (ablation or flat mask)",
    },
    ior: fibreMaterial.ior,
    roughnessLongitudinal: fibreMaterial.roughnessLongitudinal,
    roughnessAzimuthal: fibreMaterial.roughnessAzimuthal,
    opticalDepth: {
      cellM: odSettings.effectiveCellM, qext: odSettings.qext,
      odMin: odStats[0]?.odMin ?? 0, odMax: odStats[0]?.odMax ?? 0, odMean: odStats[0]?.odMean ?? 0,
    },
    directionalSamples: { envSamples: envSamples.count, clusters: clusterDirs.length, lobeSamples: lobeCount },
    keyIntensity: key.intensity, keySolidAngleSr: key.solidAngleSr,
    vertexCount: vertCount, indexCount: indices.length,
    displayTransform: "A25 common OCIO AgX applied offline to both scene-linear exports (Blender OCIO AgX/None/exposure 0 via common_display.py scene-linear path; canvas preview is the parity screen pass)",
    drawSizePx,
    occupancy: "opaque-depth-tested",
    keyBrightestCol: key.brightestCol,
    keyBrightestRowTop: key.brightestRowTop,
    keyBrightestDir: [key.brightestDir[0] as number, key.brightestDir[1] as number, key.brightestDir[2] as number],
  };
  group.userData["advancedHairReadback"] = readback;
  return { readback, object: group };
}

const pa: [number, number, number] = [0, 0, 0];
const pb: [number, number, number] = [0, 0, 0];
