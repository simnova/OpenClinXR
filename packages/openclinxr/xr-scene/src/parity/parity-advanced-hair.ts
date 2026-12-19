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
 * the direct beam only). A26 S1: the fibre material, Chiang kernel/GLSL,
 * HDRI sampler and optical-depth extinction below are the shared
 * runtime-owned modules under strand-hair/ (this file keeps only the
 * parity-specific canonical geometry, scene setup and captures). The
 * production advanced branch in strand-hair.ts consumes the same shared
 * implementation; this harness path still runs only from a parity spec
 * carrying `advancedHair`.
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
  Matrix3,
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
  parseCanonicalHair,
} from "./parity-canonical.js";
import {
  resolveFibreMaterial,
  sha256Hex,
  validateFibreMaterialRecord,
  fibreExtinctionPerCrossing,
  type FibreMaterialRecord,
} from "../strand-hair/fibre-material.js";
import { FIBRE_GLSL_COMMON } from "../strand-hair/fibre-glsl.js";
import {
  brightestFromLuminance,
  buildEnvDirectionSamples,
  hdrLuminanceHalfRgba,
  hdrRgbHalfRgba,
  keyLightFromLuminance,
} from "../strand-hair/hdri-scan.js";
import {
  DEFAULT_TRANSPORT_ORDERS,
  MULTIPLE_SCATTERING_GLSL,
  TRANSPORT_CELL_M,
  binDirectionalSamplesToAxes,
  parseTransportMode,
  parseTransportReconstructionMode,
  solveSharedTransportField,
  transportModeId,
  type TransportMode,
  type TransportPhaseAccount,
  type TransportReconstructionMode,
} from "../strand-hair/hair-multiple-scattering.js";
import {
  buildConservativeDensity,
  directExtinctionCacheKey,
  integrateOpticalDepth,
  parseDirectExtinctionMode,
  SHARED_OD_GLSL,
  SHARED_OD_STEP_FRACTION,
  type DensityGridSpec,
  type DirectExtinctionMode,
} from "../strand-hair/hair-optical-depth.js";
import {
  identityTransportFrame,
  transformWorldDirToFrame,
  transformWorldPointToFrame,
  transposeMat3RowMajor,
  transportFrameFromMatrix4,
  type TransportFrame,
} from "../strand-hair/hair-transport-frame.js";
import { Data3DTexture, DataUtils, HalfFloatType } from "three";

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
  /** A36: DO grid cell (m) by conservative regridding of the 5 mm field
   * (default shared TRANSPORT_CELL_M); recorded in the readback. */
  transportCellM?: number;
  /** A36: DO grid origin shift (m) relative to the fine density origin. */
  transportOriginShiftM?: readonly [number, number, number];
  /** A37: named reconstruction mode (default single10 production). */
  transportReconstructionMode?: TransportReconstructionMode;
  /** A37: phase8 anchor shift (m); originShiftM also accepted as anchor alias when this is absent. */
  transportPhaseAnchorShiftM?: readonly [number, number, number];
  /**
   * A38: direct-extinction mode for the 4-cluster OD raymarch.
   * "scalar" (default, A35 production) or "projected4" (opt-in
   * orientation-aware |v x w| fields; scalar secondary density unchanged).
   */
  directExtinctionMode?: DirectExtinctionMode;
  /** A31 S1 diagnostic: output 1-exp(-clusterOD(view)*0.35) greyscale (GPU OD probe). */
  odViewDebug?: boolean;
  /**
   * A39 diagnostic fragment capture (harness only, default 0=off):
   * 1 identity(child+1,seg,h,radius) 2 pos(world,depthZ) 3 tangent(tan,tLong)
   * 4 full OD4 5 near OD4 [0,cell) 6 far OD4 [cell,exit)
   * 7 unattenuated U of cluster a39Channel 8 secondary-only 9 direct-only.
   */
  a39Mode?: number;
  a39Channel?: number;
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
    reconstructionMode: TransportReconstructionMode;
    originShiftM: [number, number, number];
    phases: TransportPhaseAccount[];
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
  /** A38: direct-extinction mode + projected-field accounting (scalar = unchanged A35 path). */
  directExtinction: {
    requestedMode: DirectExtinctionMode;
    effectiveMode: DirectExtinctionMode;
    cacheKey: string;
    dirsWorld: [number, number, number][];
    dirsFrame: [number, number, number][];
    projectedIntegralsM2: number[] | null;
    projectedEscapedM2: number[] | null;
    scalarIntegralM2: number;
    bakeElapsedMs: number;
    textureBytes: number;
  };
  /** A39 diagnostic fragment-capture mode actually bound (0 = production path). */
  a39?: { mode: number; channel: number; splitM: number; gridCellM: number };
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
in float aChild;
in float aSeg;
out vec3 vWorldPos;
out vec3 vTangentW;
out vec3 vViewDirW;
out float vT;
out float vH;
out float vOd0;
out float vOd1;
out float vOd2;
out float vOd3;
out float vChild;
out float vSeg;
out float vRadius;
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
  vChild = aChild;
  vSeg = aSeg;
  vRadius = aRadius;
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
uniform sampler3D uDensityProjectedTex;
uniform float uProjected4On;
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
uniform float uA39Mode;
uniform float uA39Channel;
uniform float uA39SplitM;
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
in float vChild;
in float vSeg;
in float vRadius;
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
float gHNear0 = 0.0;
float gHNear1 = 0.0;
float gHNear2 = 0.0;
float gHNear3 = 0.0;
float gHFar0 = 0.0;
float gHFar1 = 0.0;
float gHFar2 = 0.0;
float gHFar3 = 0.0;
vec3 gHU0 = vec3(0.0);
vec3 gHU1 = vec3(0.0);
vec3 gHU2 = vec3(0.0);
vec3 gHU3 = vec3(0.0);
int clusterIndex(vec3 wi) {
  float best = -2.0;
  int idx = 0;
  float d0 = dot(wi, uClusterDirs[0]); if (d0 > best) { best = d0; idx = 0; }
  float d1 = dot(wi, uClusterDirs[1]); if (d1 > best) { best = d1; idx = 1; }
  float d2 = dot(wi, uClusterDirs[2]); if (d2 > best) { best = d2; idx = 2; }
  float d3 = dot(wi, uClusterDirs[3]); if (d3 > best) { best = d3; idx = 3; }
  return idx;
}
void addU(int idx, vec3 contrib) {
  if (idx == 0) gHU0 += contrib;
  else if (idx == 1) gHU1 += contrib;
  else if (idx == 2) gHU2 += contrib;
  else gHU3 += contrib;
}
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
  // A39 early diagnostic modes (identity/position/tangent are pure varyings).
  if (uA39Mode > 0.5 && uA39Mode < 1.5) {
    pc_fragColor = vec4(vChild + 1.0, vSeg, vH, vRadius);
    return;
  }
  if (uA39Mode > 1.5 && uA39Mode < 2.5) {
    pc_fragColor = vec4(vWorldPos, gl_FragCoord.z);
    return;
  }
  if (uA39Mode > 2.5 && uA39Mode < 3.5) {
    pc_fragColor = vec4(T, vT);
    return;
  }
  if (uOdViewDebug > 0.5) {
    float odV = sharedOdIntegrateFrame(uDensityTex, framePos, normalize(uFrameRotT * V), uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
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
    // A35: cluster dirs are already frame-space (uClusterDirsFrame); frame entry only.
    // A38 projected4: channel i of uDensityProjectedTex is cluster i's
    // orientation-aware field (same frame/grid/dirs, built by the shared
    // builder); the scalar texture above remains the odViewDebug path.
    if (uProjected4On > 0.5) {
      gHOd0 = sharedOdIntegrateProjectedFrame(uDensityProjectedTex, framePos, uClusterDirsFrame[0], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0, 0);
      gHOd1 = sharedOdIntegrateProjectedFrame(uDensityProjectedTex, framePos, uClusterDirsFrame[1], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0, 1);
      gHOd2 = sharedOdIntegrateProjectedFrame(uDensityProjectedTex, framePos, uClusterDirsFrame[2], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0, 2);
      gHOd3 = sharedOdIntegrateProjectedFrame(uDensityProjectedTex, framePos, uClusterDirsFrame[3], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0, 3);
    } else {
      gHOd0 = sharedOdIntegrateFrame(uDensityTex, framePos, uClusterDirsFrame[0], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
      gHOd1 = sharedOdIntegrateFrame(uDensityTex, framePos, uClusterDirsFrame[1], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
      gHOd2 = sharedOdIntegrateFrame(uDensityTex, framePos, uClusterDirsFrame[2], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
      gHOd3 = sharedOdIntegrateFrame(uDensityTex, framePos, uClusterDirsFrame[3], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0);
    }
  }
  // A39 split OD at one density cell (scalar field only; projected4 off in A39 runs).
  if (uA39Mode > 4.5 && uA39Mode < 6.5) {
    float tS = (uA39Mode < 5.5) ? 0.0 : uA39SplitM;
    float tE = (uA39Mode < 5.5) ? uA39SplitM : 1e9;
    gHNear0 = sharedOdIntegrateRangeFrame(uDensityTex, framePos, uClusterDirsFrame[0], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0, tS, tE);
    gHNear1 = sharedOdIntegrateRangeFrame(uDensityTex, framePos, uClusterDirsFrame[1], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0, tS, tE);
    gHNear2 = sharedOdIntegrateRangeFrame(uDensityTex, framePos, uClusterDirsFrame[2], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0, tS, tE);
    gHNear3 = sharedOdIntegrateRangeFrame(uDensityTex, framePos, uClusterDirsFrame[3], uDensityMin, uDensitySize, uDensityCell, uOdStepFraction, 1.0, tS, tE);
  }
  if (uA39Mode > 3.5 && uA39Mode < 4.5) {
    pc_fragColor = vec4(gHOd0, gHOd1, gHOd2, gHOd3);
    return;
  }
  if (uA39Mode > 4.5 && uA39Mode < 5.5) {
    pc_fragColor = vec4(gHNear0, gHNear1, gHNear2, gHNear3);
    return;
  }
  if (uA39Mode > 5.5 && uA39Mode < 6.5) {
    // far range stored in the Near globals by the shared block above
    pc_fragColor = vec4(gHNear0, gHNear1, gHNear2, gHNear3);
    return;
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
    if (uA39Mode > 7.5 && uA39Mode < 8.5) break;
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
    vec3 contribEnv = we * wgt * K;
    if (uA39Mode > 6.5 && uA39Mode < 7.5) addU(clusterIndex(wi), contribEnv);
    Lo += contribEnv * vis;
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
      if (uA39Mode > 7.5 && uA39Mode < 8.5) break;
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
      vec3 contribLobe = wl * (Lenv / max(pLobeS, 1e-12)) * K / float(uLobeCount);
      if (uA39Mode > 6.5 && uA39Mode < 7.5) addU(clusterIndex(omega), contribLobe);
      Lo += contribLobe * vis;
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
  // A39 mode 8: secondary term evaluated directly (geometric capture mode
  // gates transportHasSecondary off above, so LoSec would otherwise read 0).
  if (uA39Mode > 7.5 && uA39Mode < 8.5) {
    vec3 sumApSec8 = uTransmissionOn > 0.5 ? (ap0 + ap1 + ap2 + ap3) : ap0;
    pc_fragColor = vec4(secondaryOutgoing(sampleIndirectRadiance(framePos), sumApSec8), 1.0);
    return;
  }
  if (uA39Mode > 6.5 && uA39Mode < 7.5) {
    int ch = int(uA39Channel + 0.5);
    vec3 uOut = ch == 0 ? gHU0 : ch == 1 ? gHU1 : ch == 2 ? gHU2 : gHU3;
    pc_fragColor = vec4(uOut, 1.0);
    return;
  }
  if (uA39Mode > 8.5 && uA39Mode < 9.5) {
    pc_fragColor = vec4(Lo, 1.0);
    return;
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

export const ADVANCED_HAIR_VERTEX_SRC = VERTEX;
export const ADVANCED_HAIR_FRAGMENT_SRC = FRAGMENT;

/** Set a THREE Matrix3 from row-major 3x3 entries. */
function setMatrix3FromRowMajor(target: { set: (...a: number[]) => unknown }, m: readonly number[]): void {
  target.set(
    m[0] as number, m[1] as number, m[2] as number,
    m[3] as number, m[4] as number, m[5] as number,
    m[6] as number, m[7] as number, m[8] as number,
  );
}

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
  const a39Mode = spec.a39Mode ?? 0;
  if (!Number.isInteger(a39Mode) || a39Mode < 0 || a39Mode > 9) {
    throw new Error(`advancedHair: a39Mode ${a39Mode} out of range 0..9 — refusing`);
  }
  const a39Channel = spec.a39Channel ?? 0;
  if (!Number.isInteger(a39Channel) || a39Channel < 0 || a39Channel > 3) {
    throw new Error(`advancedHair: a39Channel ${a39Channel} out of range 0..3 — refusing`);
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

  // A31 S1/S2: shared transport field on the conservative density built from
  // the SAME canonical points/diameters the cluster OD uses (5 mm cell,
  // pad 1, midpoint deposition), coarsened to the configured DO grid (10 mm default; A36 5 mm candidate rejected on Robert-whorl preservation). Boundary
  // radiance is the 1024-sample HDRI integral binned onto the six DO axes
  // with the shared binning rule. Built for every mode (forward/geometric
  // controls record it; only secondary/combined sample it in the shader).
  const transportMode: TransportMode = spec.transportMode !== undefined
    ? parseTransportMode(spec.transportMode)
    : spec.geometricVisibility === true ? "geometric" : "forward";
  const transportOrders = spec.transportOrders ?? DEFAULT_TRANSPORT_ORDERS;
  // A34 S1: shared physical transport frame from the frozen groom matrix
  // (validated polar decomposition). Canonical WORLD points are mapped into
  // the frame with R^T(p - origin) — an independent transform of the
  // canonical curves; no canonical field is ever handed to runtime.
  if (spec.transportGroomMatrix !== undefined) {
    const gm = spec.transportGroomMatrix;
    if (!Array.isArray(gm) || gm.length !== 16 || gm.some((entry) => !Number.isFinite(entry))) {
      throw new Error("advancedHair: transportGroomMatrix must be 16 finite numbers — refusing");
    }
  }
  const transportFrame: TransportFrame = spec.transportGroomMatrix !== undefined
    ? transportFrameFromMatrix4(spec.transportGroomMatrix)
    : identityTransportFrame();
  const clusterDirsFrame: [number, number, number][] = clusterDirs.map((d) => {
    const f = transformWorldDirToFrame(transportFrame, d);
    const l = Math.hypot(f[0], f[1], f[2]) || 1;
    return [f[0] / l, f[1] / l, f[2] / l] as [number, number, number];
  });
  const canNpts = hair.childCount * hair.pointsPerChild;
  const canPoints = new Float32Array(canNpts * 3);
  const canPointsFrame = new Float32Array(canNpts * 3);
  const canDiameters = new Float32Array(canNpts);
  for (let i = 0; i < canNpts; i++) {
    const b = i * 5;
    const pw: [number, number, number] = [
      hair.records[b] as number, hair.records[b + 1] as number, hair.records[b + 2] as number,
    ];
    canPoints[i * 3] = pw[0]; canPoints[i * 3 + 1] = pw[1]; canPoints[i * 3 + 2] = pw[2];
    const pf = transformWorldPointToFrame(transportFrame, pw);
    canPointsFrame[i * 3] = pf[0]; canPointsFrame[i * 3 + 1] = pf[1]; canPointsFrame[i * 3 + 2] = pf[2];
    canDiameters[i] = 2 * (hair.records[b + 3] as number);
  }
  // A38: opt-in projected4 direct extinction (default scalar, production).
  const requestedDirectMode: DirectExtinctionMode = spec.directExtinctionMode !== undefined
    ? parseDirectExtinctionMode(spec.directExtinctionMode) : "scalar";
  if (requestedDirectMode === "projected4" && clusterDirsFrame.length !== 4) {
    throw new Error(`advancedHair: projected4 needs exactly 4 cluster dirs (got ${clusterDirsFrame.length}) — refusing`);
  }
  const directBakeT0 = performance.now();
  const densityField = buildConservativeDensity({
    childCount: hair.childCount, pointsPerChild: hair.pointsPerChild,
    points: canPointsFrame, diameters: canDiameters, cellM: 0.005,
    ...(requestedDirectMode === "projected4" ? { projectedDirs: clusterDirsFrame } : {}),
  });
  const directBakeElapsedMs = performance.now() - directBakeT0;
  const kappaFineCellVol = densityField.grid.cell ** 3;
  const kappaFine = new Float32Array(densityField.values.length);
  for (let i = 0; i < densityField.values.length; i++) kappaFine[i] = (densityField.values[i] as number) / kappaFineCellVol;
  const kappaProjectedFine: Float32Array[] | null = densityField.projectedValues !== undefined
    ? densityField.projectedValues.map((pv) => {
      const k = new Float32Array(pv.length);
      for (let i = 0; i < pv.length; i++) k[i] = (pv[i] as number) / kappaFineCellVol;
      return k;
    }) : null;
  if (requestedDirectMode === "projected4" && (kappaProjectedFine === null || kappaProjectedFine.length !== 4)) {
    throw new Error("advancedHair: projected4 requested but the density build produced no 4-channel projected fields — refusing");
  }
  const directExtinctionEffective: DirectExtinctionMode = requestedDirectMode;
  const directCacheKey = directExtinctionCacheKey({
    mode: directExtinctionEffective,
    dirsFrame: directExtinctionEffective === "projected4" ? clusterDirsFrame : undefined,
    frameSignature: transportFrame.signature,
    guideSha1: undefined, densityRevision: 0,
  });
  // A37: shared reconstruction (single10 default production; phase8
  // packs eight 10 mm phase solves — identical solver both consumers).
  const transportReconstructionMode: TransportReconstructionMode = spec.transportReconstructionMode !== undefined
    ? parseTransportReconstructionMode(spec.transportReconstructionMode)
    : (spec.transportCellM !== undefined && Math.abs(spec.transportCellM - 0.005) < 1e-12 ? "single5" : "single10");
  if (transportReconstructionMode === "phase8" && spec.transportPhaseAnchorShiftM !== undefined && spec.transportOriginShiftM !== undefined) {
    throw new Error("advancedHair: phase8 anchor supplied twice (transportOriginShiftM + transportPhaseAnchorShiftM) — refusing");
  }
  const transportOriginShiftM: readonly [number, number, number] = transportReconstructionMode === "phase8"
    ? (spec.transportPhaseAnchorShiftM ?? spec.transportOriginShiftM ?? [0, 0, 0])
    : (spec.transportOriginShiftM ?? [0, 0, 0]);
  // A34 S3: HDRI samples binned in the same physical frame as runtime
  // (frame dirs = R^T * world dirs; identical sample-to-axis assignment).
  const envDirsFrame = new Float32Array(envSamples.dirs.length);
  for (let sIdx = 0; sIdx < envSamples.count; sIdx++) {
    const f = transformWorldDirToFrame(transportFrame, [
      envSamples.dirs[sIdx * 3] as number, envSamples.dirs[sIdx * 3 + 1] as number, envSamples.dirs[sIdx * 3 + 2] as number,
    ]);
    const l = Math.hypot(f[0], f[1], f[2]);
    const inv = l > 1e-12 ? 1 / l : 0;
    envDirsFrame[sIdx * 3] = f[0] * inv; envDirsFrame[sIdx * 3 + 1] = f[1] * inv; envDirsFrame[sIdx * 3 + 2] = f[2] * inv;
  }
  const boundaryAxes = binDirectionalSamplesToAxes(envDirsFrame, envSamples.weightsRgb, envSamples.count);
  const transportField = solveSharedTransportField({
    densityKappa: kappaFine, grid: densityField.grid,
    boundaryRadianceAxes: boundaryAxes, material: fibreMaterial,
    transmissionOn: spec.transmission !== false, orders: transportOrders,
    reconstructionMode: transportReconstructionMode,
    cellM: transportReconstructionMode === "phase8" ? undefined : (spec.transportCellM ?? TRANSPORT_CELL_M),
    originShiftM: transportOriginShiftM,
  });
  const makeIndirectTexture = (): Data3DTexture => {
    const g = transportField.grid;
    const cells = g.nx * g.ny * g.nz;
    const packed = new Uint16Array(cells * 4);
    for (let i = 0; i < cells; i++) {
      packed[i * 4] = DataUtils.toHalfFloat(transportField.indirectMean[i * 3] as number);
      packed[i * 4 + 1] = DataUtils.toHalfFloat(transportField.indirectMean[i * 3 + 1] as number);
      packed[i * 4 + 2] = DataUtils.toHalfFloat(transportField.indirectMean[i * 3 + 2] as number);
      packed[i * 4 + 3] = DataUtils.toHalfFloat(1);
    }
    const tex = new Data3DTexture(packed, g.nx, g.ny, g.nz);
    tex.format = RGBAFormat;
    tex.type = HalfFloatType;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.wrapR = ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  };

  // A33 B2: shading OD is per-fragment through the shared evaluator over
  // the 5 mm density texture (below). Per-vertex aOd attributes are kept
  // (zero-filled, unused by the fragment) for geometry-layout compatibility.
  // Readback cluster stats come from the SAME shared CPU evaluator sampled
  // at every 20th child (labelled sampled; shading does not use them).
  const odStats: { odMin: number; odMax: number; odMean: number }[] = [];
  const odSettings: { effectiveCellM: number; qext: number } = { effectiveCellM: densityField.grid.cell, qext: 1 };
  const odTruncatedSampled = { count: 0, maxStepsRequired: 0 };
  if (selfShadowOn) {
    for (let clusterIdx = 0; clusterIdx < clusterDirsFrame.length; clusterIdx++) {
      const dir = clusterDirsFrame[clusterIdx] as [number, number, number];
      const kappaForDir = directExtinctionEffective === "projected4" && kappaProjectedFine !== null
        ? kappaProjectedFine[clusterIdx] as Float32Array : kappaFine;
      let mn = Infinity, mx = -Infinity, sum = 0, n = 0;
      for (let c = 0; c < hair.childCount; c += 20) {
        for (let j = 0; j < hair.pointsPerChild; j++) {
          const idx = c * hair.pointsPerChild + j;
          const r = integrateOpticalDepth({
            kappa: kappaForDir, grid: densityField.grid,
            origin: [canPointsFrame[idx * 3] as number, canPointsFrame[idx * 3 + 1] as number, canPointsFrame[idx * 3 + 2] as number],
            dir, stepFraction: SHARED_OD_STEP_FRACTION,
          });
          if (r.truncated) odTruncatedSampled.count++;
          if (r.steps > odTruncatedSampled.maxStepsRequired) odTruncatedSampled.maxStepsRequired = r.steps;
          mn = Math.min(mn, r.od); mx = Math.max(mx, r.od); sum += r.od; n++;
        }
      }
      odStats.push({ odMin: n ? mn : 0, odMax: n ? mx : 0, odMean: n ? sum / n : 0 });
    }
  } else {
    for (let i = 0; i < 4; i++) odStats.push({ odMin: 0, odMax: 0, odMean: 0 });
  }
  const makeDensityTexture = (): Data3DTexture => {
    const g = densityField.grid;
    const cells = g.nx * g.ny * g.nz;
    const packed = new Uint16Array(cells * 4);
    for (let i = 0; i < cells; i++) {
      packed[i * 4] = DataUtils.toHalfFloat(kappaFine[i] as number);
      packed[i * 4 + 3] = DataUtils.toHalfFloat(1);
    }
    const tex = new Data3DTexture(packed, g.nx, g.ny, g.nz);
    tex.format = RGBAFormat;
    tex.type = HalfFloatType;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.wrapR = ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  };
  const makeDensityProjectedTexture = (): Data3DTexture | null => {
    if (kappaProjectedFine === null) return null;
    const g = densityField.grid;
    const cells = g.nx * g.ny * g.nz;
    const packed = new Uint16Array(cells * 4);
    for (let i = 0; i < cells; i++) {
      packed[i * 4] = DataUtils.toHalfFloat(kappaProjectedFine[0]![i] as number);
      packed[i * 4 + 1] = DataUtils.toHalfFloat(kappaProjectedFine[1]![i] as number);
      packed[i * 4 + 2] = DataUtils.toHalfFloat(kappaProjectedFine[2]![i] as number);
      packed[i * 4 + 3] = DataUtils.toHalfFloat(kappaProjectedFine[3]![i] as number);
    }
    const tex = new Data3DTexture(packed, g.nx, g.ny, g.nz);
    tex.format = RGBAFormat;
    tex.type = HalfFloatType;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.wrapR = ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  };
  const densityProjectedTex = makeDensityProjectedTexture();
  const { childCount, pointsPerChild } = hair;
  const vertCount = childCount * (pointsPerChild - 1) * 4;
  const positions = new Float32Array(vertCount * 3);
  const tangents = new Float32Array(vertCount * 3);
  const radiusAttr = new Float32Array(vertCount);
  const tAttr = new Float32Array(vertCount);
  const hAttr = new Float32Array(vertCount);
  const odAttrs = [new Float32Array(vertCount), new Float32Array(vertCount), new Float32Array(vertCount), new Float32Array(vertCount)];
  const childAttr = new Float32Array(vertCount);
  const segAttr = new Float32Array(vertCount);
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
          childAttr[v] = c;
          segAttr[v] = j;
          for (let ci = 0; ci < 4; ci++) (odAttrs[ci] as Float32Array)[v] = 0;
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
  geometry.setAttribute("aChild", new BufferAttribute(childAttr, 1));
  geometry.setAttribute("aSeg", new BufferAttribute(segAttr, 1));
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
  material.uniforms["uGeometricVis"] = { value: transportMode === "geometric" ? 1 : 0 };
  material.uniforms["uIndirectTex"] = { value: makeIndirectTexture() };
  material.uniforms["uIndirectMin"] = { value: new Vector3(...transportField.grid.min) };
  material.uniforms["uIndirectSize"] = {
    value: new Vector3(
      transportField.grid.nx * transportField.grid.cell,
      transportField.grid.ny * transportField.grid.cell,
      transportField.grid.nz * transportField.grid.cell,
    ),
  };
  material.uniforms["uTransportMode"] = { value: transportModeId(transportMode) };
  material.uniforms["uIndirectOn"] = { value: 1 };
  material.uniforms["uOdViewDebug"] = { value: spec.odViewDebug === true ? 1 : 0 };
  material.uniforms["uOdRawDebug"] = { value: 0 };
  material.uniforms["uDensityTex"] = { value: makeDensityTexture() };
  material.uniforms["uDensityProjectedTex"] = { value: densityProjectedTex };
  material.uniforms["uProjected4On"] = { value: directExtinctionEffective === "projected4" ? 1 : 0 };
  material.uniforms["uDensityMin"] = { value: new Vector3(...densityField.grid.min) };
  material.uniforms["uDensitySize"] = {
    value: new Vector3(
      densityField.grid.nx * densityField.grid.cell,
      densityField.grid.ny * densityField.grid.cell,
      densityField.grid.nz * densityField.grid.cell,
    ),
  };
  material.uniforms["uDensityCell"] = { value: densityField.grid.cell };
  material.uniforms["uOdStepFraction"] = { value: SHARED_OD_STEP_FRACTION };
  {
    const rotT = new Matrix3();
    setMatrix3FromRowMajor(rotT, transposeMat3RowMajor(transportFrame.rotation));
    material.uniforms["uFrameRotT"] = { value: rotT };
  }
  material.uniforms["uFrameOrigin"] = { value: new Vector3(...transportFrame.originWorld) };
  material.uniforms["uClusterDirsFrame"] = { value: clusterDirsFrame.map((d) => new Vector3(...d)) };
  material.uniforms["uTransmissionOn"] = { value: spec.transmission === false ? 0 : 1 };
  material.uniforms["uFlatHair"] = { value: spec.flatHair === true ? 1 : 0 };
  material.uniforms["uA39Mode"] = { value: spec.a39Mode ?? 0 };
  material.uniforms["uA39Channel"] = { value: spec.a39Channel ?? 0 };
  material.uniforms["uA39SplitM"] = { value: densityField.grid.cell };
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
  if (spec.blackBackground === true && spec.flatHair !== true) {
    scene.background = new Color(0x000000);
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
    geometricVisibility: transportMode === "geometric",
    transportMode,
    transport: {
      albedo: transportField.albedo,
      orders: transportField.orders,
      grid: transportField.grid,
      densityIntegralM2: densityField.stats.depositedWeight,
      integratedKappaVolume: transportField.stats.integratedKappaVolume,
      indirectMeanY: transportField.stats.indirectMeanY,
      indirectMeanMax: transportField.stats.indirectMeanMax,
      energy: transportField.energy,
      orderStats: transportField.orderStats.map((s) => ({ order: s.order, meanRadiance: s.meanRadiance, maxRadiance: s.maxRadiance })),
      boundaryRadianceAxes: boundaryAxes,
      elapsedMs: transportField.stats.elapsedMs,
      reconstructionMode: transportField.mode,
      originShiftM: [...transportField.originShiftM] as [number, number, number],
      phases: transportField.phases,
    },
    flatHair: spec.flatHair === true,
    blackBackground: spec.blackBackground === true,
    fibreMaterial,
    materialHash: fibreMaterial.materialHash,
    envSamples: { count: envSamples.count, totalLuminanceIntegral: envSamples.totalLuminanceIntegral, seed: envSamples.seed },
    visibilityClusters: {
      count: clusterDirs.length,
      dirs: clusterDirs,
      extinctionPerCrossing: extinctionK,
      odPerCluster: odStats,
      mode: selfShadowOn
        ? "A34 per-fragment shared-evaluator OD toward 4 dominant dirs in the physical transport frame (trilinear 5mm frame density, quarter-cell midpoint, slab exit), transmittance via shared transport visibility; hard nearest-cluster assignment per env sample in the orthonormal (world=frame) metric; odPerCluster stats are the same CPU evaluator in frame coordinates sampled every 20th child"
        : "off (ablation or flat mask)",
    },
    transportFrame: {
      signature: transportFrame.signature,
      singularValues: [...transportFrame.singularValues] as [number, number, number],
      det: transportFrame.det,
      originWorld: [...transportFrame.originWorld] as [number, number, number],
      rotation: [...transportFrame.rotation],
      localToFrame: [...transportFrame.localToFrame],
      source: spec.transportGroomMatrix !== undefined ? "spec.transportGroomMatrix (frozen groom matrix)" : "identity-world (no groom matrix supplied)",
    },
    directExtinction: {
      requestedMode: requestedDirectMode,
      effectiveMode: directExtinctionEffective,
      cacheKey: directCacheKey,
      dirsWorld: clusterDirs.map((d) => [...d] as [number, number, number]),
      dirsFrame: clusterDirsFrame.map((d) => [...d] as [number, number, number]),
      projectedIntegralsM2: densityField.projectedStats !== undefined
        ? densityField.projectedStats.map((s) => s.depositedWeight) : null,
      projectedEscapedM2: densityField.projectedStats !== undefined
        ? densityField.projectedStats.map((s) => s.escapedWeight) : null,
      scalarIntegralM2: densityField.stats.depositedWeight,
      bakeElapsedMs: directBakeElapsedMs,
      textureBytes: densityProjectedTex !== null
        ? densityField.grid.nx * densityField.grid.ny * densityField.grid.nz * 8 : 0,
    },
    a39: { mode: spec.a39Mode ?? 0, channel: spec.a39Channel ?? 0, splitM: densityField.grid.cell, gridCellM: densityField.grid.cell },
    sharedOd: {
      stepFraction: SHARED_OD_STEP_FRACTION, interpolation: "trilinear", integration: "midpoint",
      grid: densityField.grid, densityIntegralM2: densityField.stats.depositedWeight,
      densityEscapedWeight: densityField.stats.escapedWeight,
      sampledTruncatedCount: odTruncatedSampled.count,
      sampledMaxStepsRequired: odTruncatedSampled.maxStepsRequired,
      sampledChildStride: 20,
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
