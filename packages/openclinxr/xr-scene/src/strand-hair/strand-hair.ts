/** three.js strand-hair renderer: instanced camera-facing ribbons over a simulated guide texture. */

import {
  BufferAttribute,
  BufferGeometry,
  type Camera,
  ClampToEdgeWrapping,
  Color,
  type ColorRepresentation,
  CubeReflectionMapping,
  CubeUVReflectionMapping,
  Data3DTexture,
  DataTexture,
  DataUtils,
  DoubleSide,
  EquirectangularReflectionMapping,
  FloatType,
  GLSL3,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type IUniform,
  LinearFilter,
  type Material,
  Matrix3,
  Matrix4,
  Mesh,
  MeshDepthMaterial,
  MeshDistanceMaterial,
  MeshStandardMaterial,
  HalfFloatType,
  NearestFilter,
  type Object3D,
  Quaternion,
  RGBADepthPacking,
  RGBAFormat,
  type Scene,
  ShaderMaterial,
  Sphere,
  type Texture,
  UniformsLib,
  UniformsUtils,
  Vector2,
  Vector3,
  Vector4,
  type WebGLRenderer,
} from "three";
import { distanceForProjectedPx, selectLodTier } from "../lod/select-lod-tier.js";
import {
  fibreExtinctionPerCrossing,
  validateFibreMaterialRecord,
  type FibreMaterialRecord,
  type HairPigmentRecord,
} from "./fibre-material.js";
import { FIBRE_GLSL_COMMON } from "./fibre-glsl.js";
import {
  DEFAULT_TRANSPORT_ORDERS,
  MULTIPLE_SCATTERING_GLSL,
  TRANSPORT_CELL_M,
  binDirectionalSamplesToAxes,
  parseTransportMode,
  parseTransportReconstructionMode,
  solveSharedTransportField,
  transportFieldCacheKey,
  transportModeId,
  type SharedTransportField,
  type TransportEnergy,
  type TransportMode,
  type TransportPhaseAccount,
  type TransportReconstructionMode,
} from "./hair-multiple-scattering.js";
import {
  directExtinctionCacheKey,
  parseDirectExtinctionMode,
  SHARED_OD_GLSL,
  SHARED_OD_STEP_FRACTION,
  type DirectExtinctionMode,
} from "./hair-optical-depth.js";
import {
  transposeMat3RowMajor,
  transportFrameFromMatrix4,
  type TransportFrame,
} from "./hair-transport-frame.js";
import type { StrandHairCapsuleProvider } from "./strand-hair-colliders.js";
import type { StrandHairData } from "./strand-hair-file.js";
import { bakeHairOcclusion } from "./strand-hair-file.js";
import { deriveStrandHairLodProjection } from "./strand-hair-lod.js";
import { createStrandHairMotion } from "./strand-hair-motion.js";
import {
  acquireResolvedHairPass,
  releaseResolvedHairPass,
  resolvedHairPassInfo,
  type ResolvedHairFrameInfo,
} from "./resolved-hair-pass.js";
import { StrandHairSim } from "./strand-hair-sim.js";
import type { StrandHairSkinBinding } from "./strand-hair-skin-binding.js";
import { strandHairSimLod, strandHairSimTopology } from "./strand-hair-sim-lod.js";

export type StrandHairShading = "legacy" | "advanced";

/** Raw-equirect HDRI directional data for the matched advanced experiment (never PMREM CubeUV). */
export type AdvancedEnvData = {
  dirTex: Texture;
  weightTex: Texture;
  envTex: Texture;
  envCount: number;
  lobeCount: number;
  totalLuminanceIntegral: number;
  seed: number;
  /** A28: dominant cluster directions (world) from the same deterministic greedy scan the harness uses. */
  clusterDirs?: [number, number, number][] | undefined;
  /** A31: CPU env samples (world dirs + sphere-integral RGB weights) for the shared DO boundary binning. */
  sampleDirs?: Float32Array | undefined;
  sampleWeightsRgb?: Float32Array | undefined;
};

/** Inspectable evidence for capture scripts (A26 S2): requested vs active shader, material, lights, counts. */
export type StrandHairDiagnostics = {
  requestedShading: StrandHairShading;
  activeShading: StrandHairShading;
  actorId: string | null;
  childCount: number;
  drawnChildCount: number;
  materialHash: string | null;
  pigment: HairPigmentRecord | null;
  lightingSource: "legacy-lights" | "scene-lights" | "hdri-env";
  envSamples: number;
  lobeSamples: number;
  selfShadow: boolean;
  transmission: boolean;
  guideRevision: number;
  lodForcedFullDetail: boolean;
  opticalDepthGrid: { odMean: number; odMax: number };
  /** A27: physicalWidthOnly=true draws the true projected diameter (matched SSAA); false uses stochastic subpixel occupancy at native size. */
  physicalWidthOnly: boolean;
  /** A27: number of deformed-guide density rebakes after the initial rest bake. */
  densityRevision: number;
  /** A27: guideRevision the current advanced density grid was baked from. */
  densityGuideRevision: number;
  /** A29: sha1 of the guide buffer currently drawn (the texture the shader samples). */
  guideSha1: string;
  /** A29: sha1 of the guide buffer the current density grid was baked from (null until first rebake). */
  densityGuideSha1: string | null;
  /** A29: a frozen snapshot installed via installFrozenGuides is holding the guides. */
  frozenGuides: boolean;
  /** A29: sha1 of the installed frozen snapshot (null when not frozen). */
  frozenGuideSha1: string | null;
  /** A29: sum(densityRaw) * cell^3 — total deposited length*diameter of the current raw grid. */
  densityIntegratedWeight: number;
  /** A29/A30: raw raymarch grid geometry (bounds for provenance). */
  densityGrid: { nx: number; ny: number; nz: number; cellM: number; min: [number, number, number] };
  /** A30: conservative raw-grid accounting (m^2): intended integral, escaped weight, drawn children deposited. */
  densityRawWeight: number;
  densityEscapedWeight: number;
  densityChildrenDeposited: number;
  /** A28: resolved subpixel sampling pass active for this hair. */
  resolvedSampling: boolean;
  resolvedScale: number;
  /** A28: cluster-direction OD active in env mode. */
  clusterVisibility: boolean;
  /** A31: shared transport mode (null in legacy). */
  transportMode: TransportMode | null;
  transportOrders: number;
  transportAlbedo: [number, number, number] | null;
  transportEnergy: TransportEnergy | null;
  transportCacheKey: string | null;
  /** A36: transport revision — incremented on EVERY indirect-field apply; capture consumers poll it to prove the requested variant is bound. */
  transportRevision: number;
  /** A36: configured DO cell (m) + origin shift (m, relative to the fine grid). */
  transportCellM: number;
  transportOriginShiftM: [number, number, number];
  /** A36 capture-only constant indirect RGB when a constant-field control is bound (null in production solves). */
  transportConstantIndirectRgb: [number, number, number] | null;
  /** A37: bound secondary-reconstruction mode (single10 default = production). */
  transportReconstructionMode: TransportReconstructionMode;
  /** A37: phase8 anchor shift (m); for single modes this mirrors the origin shift. */
  transportPhaseAnchorShiftM: [number, number, number];
  /** A37: per-phase accounts of the bound field (1 entry single, 8 phase8). */
  transportPhases: TransportPhaseAccount[] | null;
  /** A34: output DO grid geometry in physical transport-frame metres. */
  indirectGrid: { nx: number; ny: number; nz: number; cellM: number; min: [number, number, number] } | null;
  indirectMeanY: number;
  indirectElapsedMs: number;
  /** A34 S1/S2: shared physical transport frame identity + geometry. */
  transportFrame: {
    signature: string;
    singularValues: [number, number, number];
    det: number;
    originWorld: [number, number, number];
    rotation: number[];
    localToFrame: number[];
  } | null;
  /** A34 S3: frame-axis boundary radiances the DO solve actually used. */
  transportBoundaryAxes: [number, number, number][] | null;
  /** A28: last resolved-pass frame evidence (null until the pass draws). */
  resolvedFrame: ResolvedHairFrameInfo | null;
  /** A33 B2: shared optical-depth evaluator step fraction (of the 5mm cell). */
  sharedOdStepFraction: number;
  /**
   * A38: requested vs effective direct-extinction mode. Effective is
   * "projected4" only in the registered 4-cluster env path; every other
   * path (native clinic lights, axis-mix, no cluster dirs) stays scalar.
   */
  directExtinctionRequestedMode: DirectExtinctionMode;
  directExtinctionMode: DirectExtinctionMode;
  directExtinctionCacheKey: string | null;
  directProjectedIntegralsM2: number[] | null;
  directProjectedEscapedM2: number[] | null;
  directClusterDirsWorld: [number, number, number][] | null;
  directClusterDirsFrame: [number, number, number][] | null;
  directBakeElapsedMs: number;
};

export type StrandHairOptions = {
  color: ColorRepresentation;
  specular?: number;
  /** A26: "advanced" selects the shared Chiang branch inside createStrandHair; absent = legacy. */
  shading?: StrandHairShading;
  /** A26: validated shared fibre record for advanced mode (legacy reflectance or case melanin). */
  fibreMaterial?: FibreMaterialRecord | undefined;
  /** A26 matched experiment: same linear studio HDRI the parity harness samples. */
  advancedEnv?: AdvancedEnvData | undefined;
  /** A26 ablation controls (diagnostics record the active values). */
  selfShadow?: boolean | undefined;
  transmission?: boolean | undefined;
  /**
   * A27: draw ribbons at the true physical projected diameter with no
   * subpixel discard (matched SSAA comparison, like the parity harness).
   * Defaults to true when advancedEnv is present (matched mode) and false
   * for native rendering (stochastic occupancy preserves area coverage).
   */
  physicalWidthOnly?: boolean | undefined;
  /**
   * A28: physically resolved subpixel sampling in the encounter. Installs
   * the scale-x linear render + Gaussian resolve pass (resolved-hair-pass)
   * and forces true physical ribbon width (no boost/occupancy). Advanced
   * opt-in only; legacy shading ignores it.
   */
  resolvedSampling?: boolean | undefined;
  /** A28: linear supersample scale for resolvedSampling (2, 3 or 4; default 4). */
  resolvedScale?: number | undefined;
  /** A28: matched env-mode cluster-direction OD (requires advancedEnv.clusterDirs); default off (A27 axis-mix). */
  clusterVisibility?: boolean | undefined;
  /**
   * A31: shared multiple-scattering transport mode for advanced shading.
   * Default "combined" (geometric direct + DO secondary); "forward" keeps
   * the A30 exp(-K*OD) control. Legacy shading ignores it.
   */
  transportMode?: TransportMode | undefined;
  /** A31: DO orders (default shared 8). */
  transportOrders?: number | undefined;
  /** A36: DO grid cell in metres sourced from the 5 mm fine field by
   * conservative regridding (default TRANSPORT_CELL_M = 10 mm). Ever
   * other value must go through transportFieldCacheKey (stale guard). */
  transportCellM?: number | undefined;
  /** A36: DO grid origin shift in metres relative to the fine-grid origin
   * (grid-phase experiments use −5 mm on one or more axes; production
   * default [0,0,0]). */
  transportOriginShiftM?: readonly [number, number, number] | undefined;
  /** A37: named secondary reconstruction (default single10 production;
   * single5 is the rejected A36 control; phase8 the packed candidate). */
  transportReconstructionMode?: TransportReconstructionMode | undefined;
  /** A37: phase8 anchor shift (m, components 0/-5/-10 mm); default [0,0,0]. */
  transportPhaseAnchorShiftM?: readonly [number, number, number] | undefined;
  /**
   * A38: direct-extinction mode. "projected4" (opt-in diagnostic) is
   * honoured ONLY in the registered 4-cluster env path
   * (clusterVisibility + advancedEnv.clusterDirs with exactly 4 dirs);
   * all native/arbitrary-direction paths keep the scalar field/geometry.
   * Default "scalar" (production unchanged).
   */
  directExtinctionMode?: DirectExtinctionMode | undefined;
  actorId?: string | undefined;
  physics?: boolean;
  /** Deterministic capture: simulate on every update regardless of LOD cadence. */
  deterministicCapture?: boolean;
  /** Head skin triangles (head-local xyz, 9 per triangle); tinted under the hairline. */
  headTriangles?: Float32Array;
  /** Rig-derived body capsules, updated in groom-local space each frame. */
  bodyCapsules?: StrandHairCapsuleProvider;
  /**
   * Factory for the sparse skin binding (A12), invoked with the groom group
   * only for scalp-bound short hair. Null keeps the static rest texture.
   */
  createSkinBinding?: (groomObject: Object3D) => StrandHairSkinBinding | null;
};

/**
 * A29 atomic frozen-snapshot install: guide bytes (Float32, groom-local,
 * same layout as the guide texture), optional recorded body capsules
 * (packed 7 per capsule: Ax,Ay,Az,Bx,By,Bz,radius), optional groom matrix
 * (three column-major elements, world space) and capsule-projection flag.
 * Validation (length, finiteness, expectedSha1) happens before any state
 * changes; on success the guides, capsules and transform are installed
 * together, the advanced visibility textures are rebuilt immediately from
 * exactly those guides, and simulation/skin-binding stop replacing parts
 * of the snapshot until clearFrozenGuides().
 */
export type FrozenGuideInstall = {
  guides: Float32Array;
  expectedSha1?: string | undefined;
  capsulesPacked?: ArrayLike<number> | undefined;
  groomMatrixWorld?: ArrayLike<number> | undefined;
  bodyProjection?: number | boolean | undefined;
};

export type FrozenGuideInstallResult = {
  sha1: string;
  densityGuideSha1: string | null;
  guideRevision: number;
  densityRevision: number;
};

/** A36: controlled secondary-field variant for rendered experiments.
 * `null` (or an empty spec) restores the configured production field.
 * A constant field is a capture-only control: the texture is filled
 * with `constantIndirectRgb` (or, with `constantFromField`, the mean of
 * the just-solved real field over nonzero-density cells). */
export type TransportVariantSpec = {
  cellM?: number | undefined;
  originShiftM?: readonly [number, number, number] | undefined;
  /** A37: named reconstruction mode; absent derives from cellM/configured. */
  reconstructionMode?: TransportReconstructionMode | undefined;
  /** A37: phase8 anchor shift (phase8 only). */
  phaseAnchorShiftM?: readonly [number, number, number] | undefined;
  boundaryRadianceAxes?: ReadonlyArray<readonly [number, number, number]> | undefined;
  constantIndirectRgb?: readonly [number, number, number] | undefined;
  constantFromField?: boolean | undefined;
};

export type TransportVariantResult = {
  revision: number;
  cacheKey: string;
  cellM: number;
  originShiftM: [number, number, number];
  reconstructionMode: TransportReconstructionMode;
  phaseAnchorShiftM: [number, number, number];
  phases: TransportPhaseAccount[];
  constantIndirectRgb: [number, number, number] | null;
  grid: { nx: number; ny: number; nz: number; cellM: number; min: [number, number, number] };
  energy: TransportEnergy | null;
  elapsedMs: number;
};

export type StrandHair = {
  object: Object3D;
  update: (camera: Camera, renderer: WebGLRenderer, dt: number, time: number) => void;
  setLod: (lod: number | "auto") => void;
  dispose: () => void;
  diagnostics: () => StrandHairDiagnostics;
  /** A36: re-solve and bind a controlled secondary-field variant on the
   * CURRENT density/boundary (or the supplied boundary), synchronously.
   * Every bound slot material is repointed before returning; the returned
   * revision matches diagnostics().transportRevision. Optional on the
   * interface so pre-A36 test doubles keep compiling; production
   * createStrandHair always provides it (capture consumers fail closed
   * when absent). */
  setTransportVariant?: ((variant: TransportVariantSpec | null) => TransportVariantResult) | undefined;
  /** A29: atomically install a frozen groom snapshot + rebuild visibility from it. */
  installFrozenGuides: (input: FrozenGuideInstall) => FrozenGuideInstallResult;
  /** A29: release a frozen snapshot so simulation/skin-binding resume owning the guides. */
  clearFrozenGuides: () => void;
};

/** Set a THREE Matrix3 from row-major 3x3 entries (Matrix3.set arg order). */
function setMatrix3FromRowMajor(target: Matrix3, m: readonly number[]): void {
  target.set(
    m[0] as number, m[1] as number, m[2] as number,
    m[3] as number, m[4] as number, m[5] as number,
    m[6] as number, m[7] as number, m[8] as number,
  );
}

function glslFloat(v: number): string {
  const s = String(v);
  return s.includes(".") || s.includes("e") ? s : `${s}.0`;
}

/** World-space width of the soft analytic skull-shadow edge. */
export const SKULL_SHADOW_PENUMBRA_M = 0.0035;
/** Compensates the normalised-ellipsoid ambient approximation against the shipped bob response. */
export const SKULL_AMBIENT_COMPENSATION = 1.3;
/** Transmittance cap: one visual surface layer cannot exceed this escape probability; sparse tips do not saturate to 1. */
export const HAIR_TRANSMITTANCE_CAP = 0.38;
/** Root darkening floor: proximal strands are shadowed by scalp mass (see occlusion term), rootAO only adds the contact gradient. */
export const ROOT_AO_FLOOR = 0.7;
/** Ambient/multi-scatter floor next to the body (neck/shoulder capsules); full value 5 cm clear of the body. */
export const BODY_OCCLUSION_FLOOR = 0.5;
export const BODY_OCCLUSION_RANGE_M = 0.04;
/** Maximum rest-guide polyline arc for a scalp-bound short groom (A11); see isScalpBoundShortHair. */
export const SCALP_BOUND_MAX_GUIDE_ARC_M = 0.05;

/** Longest rest-guide polyline arc in metres, from guide XYZ only. */
export function maxRestGuideArcM(data: StrandHairData): number {
  const pointsPerGuide = data.pointsPerGuide;
  const guides = data.guides;
  let maximum = 0;
  for (let g = 0; g < data.guideCount; g++) {
    const base = g * pointsPerGuide * 4;
    let arc = 0;
    for (let i = 1; i < pointsPerGuide; i++) {
      const a = base + i * 4;
      const dx = (guides[a] as number) - (guides[a - 4] as number);
      const dy = (guides[a + 1] as number) - (guides[a - 3] as number);
      const dz = (guides[a + 2] as number) - (guides[a - 2] as number);
      arc += Math.hypot(dx, dy, dz);
    }
    if (arc > maximum) maximum = arc;
  }
  return maximum;
}

/**
 * Scalp-bound short hair: every authored LOD is static and every rest guide
 * is at most 50 mm of arc, so the groom lies on the scalp it was fitted to
 * and body-capsule projection would only displace its roots. Immutable
 * groom data only — runtime physics options never exempt a groom, and a
 * dynamic groom does not become scalp-bound on its static far LOD.
 */
export function isScalpBoundShortHair(data: StrandHairData): boolean {
  if (data.lods.length === 0 || !data.lods.every((lod) => !lod.physics)) return false;
  // 1e-9 m absorbs float32 storage of a guide whose true arc is exactly 50 mm.
  return maxRestGuideArcM(data) <= SCALP_BOUND_MAX_GUIDE_ARC_M + 1e-9;
}

function smoothstep01(x: number): number {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Synchronous FIPS 180-1 SHA-1 (hex). Guide buffers are ~200 KB, so this is
 * cheap enough to run inline at frozen-install and density-rebake time,
 * which keeps the atomic validation/provenance path synchronous. Test
 * vectors pin it against known digests.
 */
export function sha1HexSync(bytes: Uint8Array): string {
  const bitLenHi = Math.floor(bytes.byteLength / 0x20000000) >>> 0;
  const bitLenLo = (bytes.byteLength * 8) >>> 0;
  const withOne = bytes.byteLength + 1;
  const paddedLen = withOne + ((56 - (withOne % 64) + 64) % 64) + 8;
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes);
  msg[bytes.byteLength] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(paddedLen - 8, bitLenHi, false);
  dv.setUint32(paddedLen - 4, bitLenLo, false);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  const rotl = (x: number, n: number): number => ((x << n) | (x >>> (32 - n))) >>> 0;
  for (let chunk = 0; chunk < paddedLen; chunk += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(chunk + i * 4, false);
    for (let i = 16; i < 80; i++) w[i] = rotl((w[i - 3] as number) ^ (w[i - 8] as number) ^ (w[i - 14] as number) ^ (w[i - 16] as number), 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f: number, k: number;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const tmp = (rotl(a, 5) + f + e + k + (w[i] as number)) >>> 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map((h) => h.toString(16).padStart(8, "0")).join("");
}

/**
 * A29 CPU mirror of the advanced shader's directional body-capsule
 * visibility: soft ray/capsule-segment clearance over the fitted body
 * capsules (packed 7 per capsule: Ax,Ay,Az,Bx,By,Bz,radius),
 * in groom-local space. A capsule whose closest ray approach is at the
 * origin (the strand resting on the capsule surface it was projected out
 * of) does not occlude — only entry deeper than originEps counts.
 */
export function analyticCapsuleVisibility(
  point: readonly [number, number, number],
  direction: readonly [number, number, number],
  capsulesPacked: ArrayLike<number>,
  maxDist = 3,
  penumbra = SKULL_SHADOW_PENUMBRA_M,
  originEps = 0.004,
): number {
  const dl = Math.hypot(...direction) || 1;
  const u: [number, number, number] = [direction[0] / dl, direction[1] / dl, direction[2] / dl];
  const ro: [number, number, number] = [point[0] as number, point[1] as number, point[2] as number];
  const count = Math.min(6, Math.floor(capsulesPacked.length / 7));
  let vis = 1;
  for (let i = 0; i < count; i++) {
    const o = i * 7;
    const a: [number, number, number] = [capsulesPacked[o] as number, capsulesPacked[o + 1] as number, capsulesPacked[o + 2] as number];
    const b: [number, number, number] = [capsulesPacked[o + 3] as number, capsulesPacked[o + 4] as number, capsulesPacked[o + 5] as number];
    const r = capsulesPacked[o + 6] as number;
    const v: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w0: [number, number, number] = [ro[0] - a[0], ro[1] - a[1], ro[2] - a[2]];
    const uu: [number, number, number] = [u[0] * maxDist, u[1] * maxDist, u[2] * maxDist];
    const A = uu[0] * uu[0] + uu[1] * uu[1] + uu[2] * uu[2];
    const B = uu[0] * v[0] + uu[1] * v[1] + uu[2] * v[2];
    const C = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    const D = uu[0] * w0[0] + uu[1] * w0[1] + uu[2] * w0[2];
    const E = v[0] * w0[0] + v[1] * w0[1] + v[2] * w0[2];
    const denom = A * C - B * B;
    let sRay: number, tSeg: number;
    if (denom > 1e-12 * Math.max(1, A * C)) {
      sRay = Math.min(Math.max((B * E - C * D) / denom, 0), 1);
      tSeg = C > 1e-18 ? (B * sRay + E) / C : 0;
      if (tSeg < 0) { tSeg = 0; sRay = A > 1e-18 ? Math.min(Math.max(-D / A, 0), 1) : 0; }
      else if (tSeg > 1) { tSeg = 1; sRay = A > 1e-18 ? Math.min(Math.max((B - D) / A, 0), 1) : 0; }
    } else {
      tSeg = C > 1e-18 ? Math.min(Math.max(E / C, 0), 1) : 0;
      const sp: [number, number, number] = [a[0] + v[0] * tSeg, a[1] + v[1] * tSeg, a[2] + v[2] * tSeg];
      sRay = Math.min(Math.max(((sp[0] - ro[0]) * u[0] + (sp[1] - ro[1]) * u[1] + (sp[2] - ro[2]) * u[2]) / maxDist, 0), 1);
      const rp: [number, number, number] = [ro[0] + uu[0] * sRay, ro[1] + uu[1] * sRay, ro[2] + uu[2] * sRay];
      tSeg = C > 1e-18 ? Math.min(Math.max(((rp[0] - a[0]) * v[0] + (rp[1] - a[1]) * v[1] + (rp[2] - a[2]) * v[2]) / C, 0), 1) : 0;
    }
    const pr: [number, number, number] = [ro[0] + uu[0] * sRay, ro[1] + uu[1] * sRay, ro[2] + uu[2] * sRay];
    const ps: [number, number, number] = [a[0] + v[0] * tSeg, a[1] + v[1] * tSeg, a[2] + v[2] * tSeg];
    const dist = Math.hypot(pr[0] - ps[0], pr[1] - ps[1], pr[2] - ps[2]);
    if (sRay * maxDist <= originEps) continue;
    vis = Math.min(vis, smoothstep01((dist - r + penumbra) / (2 * penumbra)));
  }
  return vis;
}

/** CPU mirror of the shader's directional ray/ellipsoid visibility, used by focused tests. */
export function analyticSkullVisibility(
  point: [number, number, number],
  lightDirection: [number, number, number],
  centre: [number, number, number],
  radii: [number, number, number],
  penumbra = SKULL_SHADOW_PENUMBRA_M,
): number {
  const q = point.map((v, i) => (v - (centre[i] as number)) / (radii[i] as number));
  const d = lightDirection.map((v, i) => v / (radii[i] as number));
  const a = (d[0] as number) ** 2 + (d[1] as number) ** 2 + (d[2] as number) ** 2;
  const b = (q[0] as number) * (d[0] as number)
    + (q[1] as number) * (d[1] as number)
    + (q[2] as number) * (d[2] as number);
  if (!(a > 0) || b >= 0) return 1;
  const t = -b / a;
  const closest = q.map((v, i) => v + t * (d[i] as number));
  const unitDistance = Math.hypot(...closest);
  const minRadius = Math.min(...radii);
  const clearance = (unitDistance - 1) * minRadius;
  return smoothstep01((clearance + penumbra) / (2 * penumbra));
}

/**
 * A27 CPU mirror of the advanced shader's directionally integrated ambient
 * field (advHemiRadiance + per-lobe-centre visibility in
 * advancedRenderFragment). Radiance convention: three's hemisphere
 * irradiance E equals pi*L0 for a uniform field, so L(wi) = E(wi)/pi with
 * E(wi) = intensity * mix(ground, sky, wi.y*0.5+0.5) (wi world Y; the shader
 * evaluates the same mix in view space, where the hemisphere up vector sits).
 */
export function hemisphereRadianceForDirection(args: {
  sky: readonly [number, number, number];
  ground: readonly [number, number, number];
  intensity: number;
  wiWorld: readonly [number, number, number];
}): [number, number, number] {
  const l = Math.hypot(...args.wiWorld) || 1;
  const wy = (args.wiWorld[1] as number) / l;
  const f = wy * 0.5 + 0.5;
  return [0, 1, 2].map((c) => {
    const e = (args.ground[c] as number) * (1 - f) + (args.sky[c] as number) * f;
    return (e * args.intensity) / Math.PI;
  }) as [number, number, number];
}

/** Lobe-centre incident direction for Chiang lobe p (shader mirror). */
export function lobeCentreDirection(args: {
  tangent: readonly [number, number, number];
  normal: readonly [number, number, number];
  binormal: readonly [number, number, number];
  sinI: number;
  psiDiff: number;
  psiO?: number | undefined;
}): [number, number, number] {
  const sinI = Math.min(Math.max(args.sinI, -1), 1);
  const cosI = Math.sqrt(Math.max(0, 1 - sinI * sinI));
  const psiW = (args.psiO ?? 0) + args.psiDiff;
  const v: [number, number, number] = [0, 1, 2].map((c) =>
    (args.tangent[c] as number) * sinI
    + (args.normal[c] as number) * cosI * Math.cos(psiW)
    + (args.binormal[c] as number) * cosI * Math.sin(psiW)) as [number, number, number];
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l) as [number, number, number];
}

/**
 * A27 ambient term (dual-scattering): (sum_p Ap_p) * <L * Vis> averaged over
 * the given axis directions, each with its own radiance and visibility. With
 * a uniform field (Vis=1, L constant) this returns (sum Ap) * L exactly —
 * the kernel normalisation — while a single blocked direction removes only
 * its own 1/N share of the average.
 */
export function directionalAmbientTerm(args: {
  attenuations: ReadonlyArray<readonly [number, number, number]>;
  axisDirs: ReadonlyArray<readonly [number, number, number]>;
  radianceAt: (wi: readonly [number, number, number]) => readonly [number, number, number];
  visibilityAt: (wi: readonly [number, number, number]) => readonly [number, number, number];
}): [number, number, number] {
  const sumAp: [number, number, number] = [0, 0, 0];
  for (const ap of args.attenuations) for (let c = 0; c < 3; c++) sumAp[c] = (sumAp[c] as number) + (ap[c] as number);
  const avgLV: [number, number, number] = [0, 0, 0];
  for (const wi of args.axisDirs) {
    const rad = args.radianceAt(wi);
    const vis = args.visibilityAt(wi);
    for (let c = 0; c < 3; c++) avgLV[c] = (avgLV[c] as number) + (rad[c] as number) * (vis[c] as number);
  }
  const n = Math.max(1, args.axisDirs.length);
  return avgLV.map((v, c) => (sumAp[c] as number) * (v / n)) as [number, number, number];
}

// Child reconstruction shared by the render and depth vertex shaders; the guide
// texture is head-local, so the object must be parented under the head bone and
// the vertex shader transforms with modelMatrix/modelViewMatrix.
const strandGLSL = /* glsl */ `
uniform sampler2D uGuideTex;
uniform int uPoints;
uniform float uSource;
uniform float uSegments;
uniform float uClump;
uniform float uFrizz;
uniform int uBodyCapsuleCount;
uniform vec4 uBodyCapsuleA[6];
uniform vec3 uBodyCapsuleB[6];
uniform float uBodyProjection;

in vec3 aGuide;
in vec2 aWeight;
in uint aSeed;
in float aLen;
in float aWidthScale;
in vec3 aRoot;

uint hairPcg(uint v) {
  v = v * 747796405u + 2891336453u;
  uint word = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u;
  return (word >> 22u) ^ word;
}

float hairRand(uint seed, uint k) {
  return float(hairPcg(seed ^ (k * 0x9E3779B9u))) * (1.0 / 4294967296.0);
}

vec3 hairGuideAt(float g, float s) {
  float x = clamp(s, 0.0, 1.0) * float(uPoints - 1);
  float fi = floor(x);
  uint i0 = uint(min(fi, float(uPoints - 2)));
  float f = x - fi;
  vec3 a = texelFetch(uGuideTex, ivec2(int(i0), int(g + 0.5)), 0).xyz;
  vec3 b = texelFetch(uGuideTex, ivec2(int(i0) + 1, int(g + 0.5)), 0).xyz;
  return mix(a, b, f);
}

vec3 hairProjectBody(vec3 p) {
  if (uBodyProjection < 0.5) return p;
  for (int pass = 0; pass < 2; pass++) {
    for (int i = 0; i < 6; i++) {
      if (i >= uBodyCapsuleCount) break;
      vec3 a = uBodyCapsuleA[i].xyz;
      vec3 b = uBodyCapsuleB[i];
      float radius = uBodyCapsuleA[i].w;
      vec3 ab = b - a;
      float ab2 = dot(ab, ab);
      float u = ab2 > 1e-12 ? clamp(dot(p - a, ab) / ab2, 0.0, 1.0) : 0.0;
      vec3 q = a + ab * u;
      vec3 d = p - q;
      float dl = length(d);
      if (dl < radius) {
        if (dl < 1e-8) {
          d = abs(ab.x) < abs(ab.y) ? vec3(0.0, -ab.z, ab.y) : vec3(-ab.z, 0.0, ab.x);
          dl = max(length(d), 1.0);
        }
        p = q + d * (radius / dl);
      }
    }
  }
  return p;
}

vec3 hairStrandPoint(float t) {
  if (uSource > 0.5) {
    return hairProjectBody(hairGuideAt(aGuide.x, t));
  }
  float w0 = aWeight.x;
  float w1 = aWeight.y;
  float w2 = 1.0 - w0 - w1;
  float s = t * aLen;
  vec3 p0 = hairGuideAt(aGuide.x, s);
  vec3 p1 = hairGuideAt(aGuide.y, s);
  vec3 p2 = hairGuideAt(aGuide.z, s);
  vec3 p = w0 * p0 + w1 * p1 + w2 * p2;
  p += (p0 - p) * (uClump * t);
  if (uFrizz > 0.0) {
    uint sd = aSeed;
    vec3 av = vec3(hairRand(sd, 2u), hairRand(sd, 3u), hairRand(sd, 4u)) * 2.0 - 1.0;
    vec3 bv = vec3(hairRand(sd, 5u), hairRand(sd, 6u), hairRand(sd, 7u)) * 2.0 - 1.0;
    float freq = 2.0 + 3.0 * hairRand(sd, 8u);
    float sa = sin(6.28318530718 * (freq * t + hairRand(sd, 0u)));
    float cb = cos(6.28318530718 * (freq * t + hairRand(sd, 1u)));
    p += uFrizz * t * (sa * av + cb * bv);
  }
  return hairProjectBody(p);
}
`;

// Screen-space ribbon offset shared by the render and depth passes. Every
// strand is kept; ribbons draw at least one pixel wide and coverage carries
// the boosted true projected width, so the per-strand stable threshold in
// the fragment passes decides visibility (see hairRibbonClip).
const ribbonGLSL = /* glsl */ `
uniform vec2 uDrawSize;
uniform float uWidthRoot;
uniform float uWidthTip;

vec4 hairRibbonClip(vec3 p, vec3 pA, vec3 pB, float t, out float coverage) {
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  vec4 clipC = projectionMatrix * mvPosition;
  vec4 clipA = projectionMatrix * (modelViewMatrix * vec4(pA, 1.0));
  vec4 clipB = projectionMatrix * (modelViewMatrix * vec4(pB, 1.0));
  vec2 sA = clipA.xy / max(clipA.w, 1e-4) * uDrawSize;
  vec2 sB = clipB.xy / max(clipB.w, 1e-4) * uDrawSize;
  vec2 dir = sB - sA;
  float dl = length(dir);
  dir = dl > 1e-6 ? dir / dl : vec2(0.0, 1.0);
  vec2 perp = vec2(-dir.y, dir.x);
  float focalPx = projectionMatrix[1][1] * 0.5 * uDrawSize.y;
  float worldW = uWidthRoot * aWidthScale * mix(1.0, uWidthTip, t);
  // Orthographic projections (shadow cameras) have projectionMatrix[3][3] == 1,
  // so pixels per metre stay constant with no perspective distance division.
  float denom = projectionMatrix[3][3] == 1.0 ? 1.0 : max(-mvPosition.z, 1e-4);
  float px = worldW * focalPx / denom;
  // Keep every strand: no stochastic whole-strand culling in the vertex
  // pass. Ribbons draw at least one pixel wide so fragments exist for
  // subpixel strands, and coverage is the true projected width boosted 3x
  // (capped at 1): with opaque nearest-strand compositing a pixel is covered
  // when ANY strand crossing it passes its stable per-strand threshold, so
  // the per-strand pass probability must exceed the single-strand area
  // fraction or the outer layer leaks occlusion-darkened inner strands at
  // most pixels. The boost saturates coverage at 1 where strands project
  // a third of a pixel or more, so near strands draw at full width.
  float drawPx = max(px, 1.0);
  coverage = min(px * 3.0 / drawPx, 1.0);
  clipC.xy += perp * (position.x * (drawPx / uDrawSize)) * clipC.w;
  // Roots lie on the skin: pull depth 4 mm toward the eye so the scalp never covers them.
  vec4 nearer = projectionMatrix * vec4(mvPosition.xy, mvPosition.z + 0.004, 1.0);
  clipC.z = nearer.z / nearer.w * clipC.w;
  return clipC;
}
`;

// All shading happens in view space, where three keeps its light uniforms:
// directionalLights direction, point/spot positions and hemisphere direction
// are view-space, so N, T and V are view-space too. Only the occlusion lookup
// maps L back to head-local with the per-camera uViewToHead matrix.
const renderVertex = /* glsl */ `${strandGLSL}${ribbonGLSL}
uniform vec3 uSkullC;
uniform vec3 uSkullR;
uniform sampler3D uOccPlus;
uniform sampler3D uOccMinus;
uniform vec3 uOccMin;
uniform vec3 uOccSize;

out vec3 vViewPos;
out vec3 vTangentV;
out vec3 vNormalV;
out vec3 vSkullQ;
out vec3 vHeadPos;
out vec3 vOccP;
out vec3 vOccM;
out float vT;
out float vCoverage;
out float vTint;
out float vCoverageThreshold;

#include <fog_pars_vertex>

void main() {
  float t = position.y / uSegments;
  vec3 p = hairStrandPoint(t);
  vec3 pA = hairStrandPoint(max(position.y - 1.0, 0.0) / uSegments);
  vec3 pB = hairStrandPoint(min(position.y + 1.0, uSegments) / uSegments);
  vec3 T = pB - pA;
  float tl = length(T);
  T = tl > 1e-8 ? T / tl : vec3(0.0, -1.0, 0.0);
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  vViewPos = mvPosition.xyz;
  vTangentV = normalize(mat3(modelViewMatrix) * T);
  vec3 radial = p - uSkullC + vec3(0.0, 1e-7, 0.0);
  vNormalV = normalize(mat3(modelViewMatrix) * normalize(radial));
  vSkullQ = radial / uSkullR;
  vHeadPos = p;
  vec3 uvw = clamp((p - uOccMin) / uOccSize, 0.0, 1.0);
  vOccP = texture(uOccPlus, uvw).rgb;
  vOccM = texture(uOccMinus, uvw).rgb;
  vT = t;
  vTint = hairRand(uint(gl_InstanceID) * 2654435761u + 17u, 9u);
  // The child seed keeps the stochastic decision aligned across prefix LODs;
  // instance identity also covers source-guide grooms whose seed attribute is zero.
  uint coverageSeed = aSeed ^ (uint(gl_InstanceID) * 747796405u) ^ 0xA511E9B3u;
  vCoverageThreshold = hairRand(coverageSeed, 19u);
  float coverage;
  vec4 clipC = hairRibbonClip(p, pA, pB, t, coverage);
  vCoverage = coverage;
  gl_Position = clipC;
  #include <fog_vertex>
}
`;

const renderFragment = /* glsl */ `
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor

uniform vec3 uAlbedo;
uniform float uSpecular;
uniform mat3 uViewToHead;
uniform sampler2D uEnvMap;
uniform samplerCube uEnvCube;
uniform int uEnvMode;
uniform float uEnvIntensity;
uniform vec3 uSkullR;
uniform int uBodyCapsuleCount;
uniform vec4 uBodyCapsuleA[6];
uniform vec3 uBodyCapsuleB[6];

in vec3 vViewPos;
in vec3 vTangentV;
in vec3 vNormalV;
in vec3 vSkullQ;
in vec3 vHeadPos;
in vec3 vOccP;
in vec3 vOccM;
in float vT;
in float vCoverage;
in float vTint;
in float vCoverageThreshold;

#include <common>
#include <lights_pars_begin>
#include <cube_uv_reflection_fragment>
#include <fog_pars_fragment>

// Six-axis baked transmittance: pick each axis by the sign Lh points along,
// weighted by Lh^2 so the weights sum to one for a unit direction.
float hairTransmit(vec3 Lh, vec3 occP, vec3 occM) {
  vec3 pick = mix(occM, occP, step(vec3(0.0), Lh));
  vec3 w = Lh * Lh;
  return dot(w, pick);
}

// Soft ray/ellipsoid visibility. In ellipsoid-normalised space a ray hits when
// its closest approach lies inside the unit sphere; clearance is converted back
// to metres with the conservative shortest radius before applying the penumbra.
float hairSkullVisibility(vec3 q, vec3 Lh) {
  vec3 d = Lh / uSkullR;
  float a = dot(d, d);
  float b = dot(q, d);
  if (a <= 1e-12 || b >= 0.0) return 1.0;
  vec3 closest = q + d * (-b / a);
  float clearance = (length(closest) - 1.0) * min(uSkullR.x, min(uSkullR.y, uSkullR.z));
  return smoothstep(-${glslFloat(SKULL_SHADOW_PENUMBRA_M)}, ${glslFloat(SKULL_SHADOW_PENUMBRA_M)}, clearance);
}

// Cosine-weighted full-sky visibility of the normalised ellipsoid. The skull
// blocks half the weighted sky at its surface and smoothly vanishes with distance.
float hairSkullSky(vec3 q) {
  float distance2 = max(dot(q, q), 1.0);
  float sky = ${glslFloat(SKULL_AMBIENT_COMPENSATION)} * (1.0 - 0.5 / distance2);
  // Hair hanging below the skull centre is lit by body and ground bounce, so its
  // ambient compensation stays at the on-skull value instead of rising toward unoccluded sky.
  return q.y < 0.0 ? min(sky, ${glslFloat(SKULL_AMBIENT_COMPENSATION)} * 0.5) : sky;
}

// Escape transmittance accepted from the baked grid falls with normalised distance
// from the skull: at the surface one visual layer still transmits, but at sparse
// hanging tips the grid saturates toward 1 while clump neighbours still occlude.
float hairTransmittanceCap() {
  float d2 = max(dot(vSkullQ, vSkullQ), 1.0);
  return ${glslFloat(HAIR_TRANSMITTANCE_CAP)} / pow(d2, 0.75);
}

// Ambient and volume scatter next to the neck and shoulders is blocked by the body;
// capsules are the same head-local segments the vertex pass projects strands out of.
float hairBodyOcclusion(vec3 p) {
  float nearest = 1e9;
  for (int i = 0; i < 6; i++) {
    if (i >= uBodyCapsuleCount) break;
    vec3 a = uBodyCapsuleA[i].xyz;
    vec3 ab = uBodyCapsuleB[i] - a;
    float ab2 = dot(ab, ab);
    float u = ab2 > 1e-12 ? clamp(dot(p - a, ab) / ab2, 0.0, 1.0) : 0.0;
    nearest = min(nearest, length(p - (a + ab * u)) - uBodyCapsuleA[i].w);
  }
  if (nearest > 1e8) return 1.0;
  float body = mix(${glslFloat(BODY_OCCLUSION_FLOOR)}, 1.0, smoothstep(0.0, ${glslFloat(BODY_OCCLUSION_RANGE_M)}, nearest));
  // Only lengths hanging well below the skull centre rest against the body; short
  // hair near the neck keeps its full ambient.
  float hanging = 1.0 - smoothstep(-1.4, 0.3, vSkullQ.y);
  return mix(1.0, body, hanging);
}

float hairKk(vec3 T, vec3 H, float exponent) {
  float th = dot(T, H);
  float sinTH = sqrt(max(1.0 - th * th, 0.0));
  return smoothstep(-1.0, 0.0, th) * pow(sinTH, exponent);
}

vec3 hairEnv(vec3 dir) {
  if (uEnvMode == 1) {
    return texture(uEnvCube, dir).rgb;
  }
  if (uEnvMode == 2) {
    vec2 euv = vec2(atan(dir.z, dir.x) * 0.15915494309 + 0.5, asin(clamp(dir.y, -1.0, 1.0)) * 0.31830988618 + 0.5);
    return texture(uEnvMap, euv).rgb;
  }
  return textureCubeUV(uEnvMap, dir, 1.0).rgb;
}

void addHairLight(
  vec3 lightColor, vec3 L, vec3 T1, vec3 T2, vec3 N, vec3 V, float tint,
  vec3 occP, vec3 occM,
  inout vec3 diffIrrad, inout vec3 spec1, inout vec3 spec2, inout vec3 multi) {
  vec3 H = normalize(L + V);
  float diff = mix(0.25, 1.0, saturate(dot(N, L)));
  vec3 Lh = normalize(uViewToHead * L);
  float self = min(hairTransmit(Lh, occP, occM) * hairSkullVisibility(vSkullQ, Lh), hairTransmittanceCap());
  diffIrrad += lightColor * (self * diff);
  spec1 += lightColor * (self * hairKk(T1, H, 120.0));
  spec2 += lightColor * (self * hairKk(T2, H, 24.0) * (0.6 + 0.4 * tint));
  multi += lightColor * (0.35 + 0.65 * sqrt(self));
}

void main() {
  // A2C maps equal alpha values to the same fixed sample mask, so overlapping
  // translucent ribbons never build density. Turn fractional area into an
  // independent, stable per-strand keep/drop decision and let geometric MSAA
  // antialias the opaque kept ribbon edges.
  if (vCoverageThreshold >= vCoverage) discard;
  vec3 T = normalize(vTangentV);
  vec3 N = normalize(vNormalV) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 V = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(-vViewPos);
  vec3 albedo = uAlbedo * (0.88 + 0.24 * vTint);
  float rootAO = mix(${glslFloat(ROOT_AO_FLOOR)}, 1.0, smoothstep(0.0, 0.35, vT));
  vec3 T1 = normalize(T + N * (0.10 + 0.06 * vTint));
  vec3 T2 = normalize(T - N * 0.12);
  vec3 diffIrrad = vec3(0.0);
  vec3 spec1 = vec3(0.0);
  vec3 spec2 = vec3(0.0);
  vec3 multi = vec3(0.0);
#if NUM_DIR_LIGHTS > 0
  for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
    IncidentLight irr;
    getDirectionalLightInfo(directionalLights[i], irr);
    addHairLight(irr.color, irr.direction, T1, T2, N, V, vTint, vOccP, vOccM,
      diffIrrad, spec1, spec2, multi);
  }
#endif
#if NUM_POINT_LIGHTS > 0
  for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
    IncidentLight irr;
    getPointLightInfo(pointLights[i], vViewPos, irr);
    if (irr.visible) {
      addHairLight(irr.color, irr.direction, T1, T2, N, V, vTint, vOccP, vOccM,
        diffIrrad, spec1, spec2, multi);
    }
  }
#endif
#if NUM_SPOT_LIGHTS > 0
  for (int i = 0; i < NUM_SPOT_LIGHTS; i++) {
    IncidentLight irr;
    getSpotLightInfo(spotLights[i], vViewPos, irr);
    if (irr.visible) {
      addHairLight(irr.color, irr.direction, T1, T2, N, V, vTint, vOccP, vOccM,
        diffIrrad, spec1, spec2, multi);
    }
  }
#endif
  vec3 indirectIrrad = vec3(0.0);
#if NUM_HEMI_LIGHTS > 0
  for (int i = 0; i < NUM_HEMI_LIGHTS; i++) {
    indirectIrrad += getHemisphereLightIrradiance(hemisphereLights[i], N);
  }
#endif
  indirectIrrad += getAmbientLightIrradiance(ambientLightColor);
  if (uEnvMode > 0) {
    vec3 worldN = inverseTransformDirection(N, viewMatrix);
    indirectIrrad += hairEnv(worldN) * uEnvIntensity * PI;
  }
  float occMean = (vOccP.x + vOccP.y + vOccP.z + vOccM.x + vOccM.y + vOccM.z) / 6.0;
  indirectIrrad *= min(occMean, hairTransmittanceCap()) * hairSkullSky(vSkullQ);
  // Every lobe carries the diffuse 1/PI: white hair then matches a white
  // Lambert surface plus the specular lobes. Three pre-multiplies environment
  // irradiance by PI, hence the PI above before our shared division.
  vec3 directCol = albedo * diffIrrad * RECIPROCAL_PI
    + uSpecular * (spec1 * 0.10 + spec2 * 1.2 * albedo) * RECIPROCAL_PI;
  vec3 rgb = (directCol + albedo * (multi * 0.30 + indirectIrrad) * hairBodyOcclusion(vHeadPos) * RECIPROCAL_PI) * rootAO;
  gl_FragColor = vec4(rgb, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

const advancedRenderVertex = /* glsl */ `${strandGLSL}
uniform vec2 uDrawSize;
uniform float uWidthRoot;
uniform float uWidthTip;
uniform float uPhysicalWidthOnly;
uniform vec3 uSkullC;
uniform vec3 uSkullR;
uniform sampler3D uOccPlusExcl;
uniform sampler3D uOccMinusExcl;
uniform vec3 uOccMin;
uniform vec3 uOccSize;
out vec3 vWorldPos;
out vec3 vTangentW;
out vec3 vViewDirW;
out vec3 vViewPos;
out vec3 vHeadPos;
out vec3 vSkullQ;
out vec3 vOccP;
out vec3 vOccM;
out float vH;
out float vCoverage;
out float vCoverageThreshold;
out float vPxWidth;
#include <fog_pars_vertex>
void main() {
  float t = position.y / uSegments;
  vec3 p = hairStrandPoint(t);
  vec3 pA = hairStrandPoint(max(position.y - 1.0, 0.0) / uSegments);
  vec3 pB = hairStrandPoint(min(position.y + 1.0, uSegments) / uSegments);
  vec3 T = pB - pA;
  float tl = length(T);
  T = tl > 1e-8 ? T / tl : vec3(0.0, -1.0, 0.0);
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  vViewPos = mvPosition.xyz;
  vec4 worldPos = modelMatrix * vec4(p, 1.0);
  vWorldPos = worldPos.xyz;
  vTangentW = normalize(mat3(modelMatrix) * T);
  vViewDirW = normalize(cameraPosition - worldPos.xyz);
  vec3 radial = p - uSkullC + vec3(0.0, 1e-7, 0.0);
  vSkullQ = radial / uSkullR;
  vHeadPos = p;
  vec3 uvw = clamp((p - uOccMin) / uOccSize, 0.0, 1.0);
  // A27: own-cell-excluded transmittance (the visible fibre does not
  // extinguish its own reflection); density is rebaked from deformed guides.
  vOccP = texture(uOccPlusExcl, uvw).rgb;
  vOccM = texture(uOccMinusExcl, uvw).rgb;
  vH = position.x;
  uint coverageSeed = aSeed ^ (uint(gl_InstanceID) * 747796405u) ^ 0xA511E9B3u;
  vCoverageThreshold = hairRand(coverageSeed, 19u);
  vec4 clipC = projectionMatrix * mvPosition;
  vec4 clipA = projectionMatrix * (modelViewMatrix * vec4(pA, 1.0));
  vec4 clipB = projectionMatrix * (modelViewMatrix * vec4(pB, 1.0));
  vec2 sA = clipA.xy / max(clipA.w, 1e-4) * uDrawSize;
  vec2 sB = clipB.xy / max(clipB.w, 1e-4) * uDrawSize;
  vec2 dir = sB - sA;
  float dl = length(dir);
  dir = dl > 1e-6 ? dir / dl : vec2(0.0, 1.0);
  vec2 perp = vec2(-dir.y, dir.x);
  float focalPx = projectionMatrix[1][1] * 0.5 * uDrawSize.y;
  float worldW = uWidthRoot * aWidthScale * mix(1.0, uWidthTip, t);
  float denom = projectionMatrix[3][3] == 1.0 ? 1.0 : max(-mvPosition.z, 1e-4);
  float px = worldW * focalPx / denom;
  vPxWidth = px;
  // A27: matched mode draws the TRUE physical diameter (no 1px clamp, no
  // discard — supersampling reconstructs coverage, exactly like the parity
  // harness). Native mode draws a 1px ribbon only to generate fragments and
  // discards stochastically, so the enlarged ribbon does not claim opaque
  // coverage it does not have. The native pass probability is the true
  // projected width boosted 3x, the shipped legacy occupancy model
  // (ribbonGLSL): with opaque nearest-strand compositing a pixel is covered
  // when ANY strand crossing it passes its stable threshold, so the
  // per-strand probability must exceed the single-strand area fraction or
  // the outer layer leaks at most pixels (measured A27: unboosted coverage
  // renders hanging lengths as a sparse veil at 1280px). No camera-facing
  // depth shift in either mode.
  float drawPx = uPhysicalWidthOnly > 0.5 ? px : max(px, 1.0);
  vCoverage = uPhysicalWidthOnly > 0.5 ? 1.0 : clamp(3.0 * px / max(drawPx, 1e-6), 0.0, 1.0);
  clipC.xy += perp * (position.x * (drawPx / uDrawSize)) * clipC.w;
  gl_Position = clipC;
  #include <fog_vertex>
}
`;

const advancedRenderFragment = /* glsl */ `
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
uniform vec3 uSigmaA;
uniform float uIor;
uniform float uTiltRad;
uniform float uV0;
uniform float uAzimuthalScale;
uniform float uNpTrimScale;
uniform float uTransmissionOn;
uniform float uSelfShadowOn;
uniform float uSkullOn;
// A30: body-capsule visibility gated independently of the skull ellipsoid
// (direct-only skull/body ablation controls; legacy noskull also zeroes this).
uniform float uBodyVisOn;
uniform vec3 uExtinctionK;
uniform mat3 uWorldToHead;
uniform vec3 uSkullR;
uniform int uEnvModeAdv;
uniform sampler2D uEnvDirTex;
uniform sampler2D uEnvWeightTex;
uniform int uEnvCount;
uniform sampler2D uEnvTex;
uniform float uEnvTotalLum;
uniform int uLobeCount;
uniform int uRngSeed;
uniform float uCdfMinusPi;
uniform float uDebugModeAdv;
// A30: world position of the diagnostic incident light (debug modes 12-15).
uniform vec3 uDebugLightPosW;
in vec3 vWorldPos;
in vec3 vTangentW;
in vec3 vViewDirW;
in vec3 vViewPos;
in vec3 vHeadPos;
in vec3 vSkullQ;
in vec3 vOccP;
in vec3 vOccM;
in float vH;
in float vCoverage;
in float vCoverageThreshold;
in float vPxWidth;
#include <common>
#include <lights_pars_begin>
#include <fog_pars_fragment>
${FIBRE_GLSL_COMMON}
float advTransmit(vec3 Lh, vec3 occP, vec3 occM) {
  vec3 pick = mix(occM, occP, step(vec3(0.0), Lh));
  vec3 w = Lh * Lh;
  return dot(w, pick);
}
uniform sampler3D uDensityRaw;
// A31: shared DO indirect field + transport mode (see hair-multiple-scattering.ts).
uniform sampler3D uIndirectTex;
uniform vec3 uIndirectMin;
uniform vec3 uIndirectSize;
uniform float uTransportMode;
uniform float uIndirectOn;
// A31 S1: groom-local -> world 3x3 (legacy diagnostics; A34 transport
// integration uses the physical frame uniforms below).
uniform mat3 uHeadToWorld;
// A34 S1: shared orthonormal physical transport frame (hair-transport-frame.ts).
// uLocalToFrame maps groom-local positions/directions to frame metres
// (distances preserved); uWorldToFrame is R^T (world dir -> frame dir).
uniform mat3 uLocalToFrame;
uniform mat3 uWorldToFrame;
uniform vec3 uOccMin;
uniform vec3 uOccSize;
uniform float uOccCell;
uniform float uDensityCell;
uniform vec3 uDensitySize;
// A30: raw grid has its own padded bbox origin (coarse uOccMin no longer applies).
uniform vec3 uDensityMin;
// A31: shared transport evaluator AFTER its uniform declarations above
// (GLSL requires declaration before use — the harness declares them first).
${MULTIPLE_SCATTERING_GLSL}
// A27/A33: native mode raymarches the raw density along Lh through the
// shared evaluator below (B0 was nearest-cell, 1-step origin, saturating
// early-out; B2 is trilinear/quarter-cell midpoint/slab exit — see
// hair-optical-depth.ts). HDRI matched mode without cluster visibility
// keeps the six-axis transmittance mix (per-sample raymarching there
// would be 1024x the cost at 5120x4000; the harness cluster OD is the
// matched reference for that path).
uniform float uClusterOdOn;
uniform float uOdStepFraction;
uniform vec3 uClusterDirs[4];
uniform sampler3D uDensityProjectedRaw;
uniform float uProjected4On;
// A33 B2: shared optical-depth evaluator (hair-optical-depth.ts mirror):
// trilinear density (LinearFilter texture), quarter-cell midpoint steps,
// slab-bounded exit with partial final interval, no saturation truncation.
${SHARED_OD_GLSL}
// A28 matched cluster visibility: per-fragment OD toward the 4 harness
// cluster directions, raymarched once per fragment over the same raw
// density grid the native path uses; each env sample inherits the OD of
// its nearest cluster (the harness hard-assignment rule). Globals are set
// at the top of main() before the env loop; uClusterOdOn=0 keeps A27.
vec3 gCDir0 = vec3(0.0, 1.0, 0.0);
vec3 gCDir1 = vec3(0.0, 1.0, 0.0);
vec3 gCDir2 = vec3(0.0, 1.0, 0.0);
vec3 gCDir3 = vec3(0.0, 1.0, 0.0);
float gCOd0 = 0.0;
float gCOd1 = 0.0;
float gCOd2 = 0.0;
float gCOd3 = 0.0;
// A35 S1 coordinate ownership: two entry points, never mixed.
// Frame entry: dirF is ALREADY a physical-frame direction (cluster dirs after
// uWorldToFrame); the only conversion is the origin (groom-local vHeadPos ->
// frame, exactly once). Local entry: Lh is a genuine groom-local direction;
// sharedOdIntegrateLocal transforms origin+direction exactly once. Feeding a
// frame dir to the local entry double-applies the stretch (A34 defect:
// nurse direction error .63-1.10deg, OD P95 error .79-1.88).
float advRaymarchOdFrame(vec3 dirF) {
  vec3 posF = uLocalToFrame * vHeadPos;
  return sharedOdIntegrateFrame(uDensityRaw, posF, dirF, uDensityMin, uDensitySize, max(uDensityCell, 1e-4), uOdStepFraction, 1.0);
}
float advRaymarchOdFrameProjected(vec3 dirF, int channel) {
  vec3 posF = uLocalToFrame * vHeadPos;
  return sharedOdIntegrateProjectedFrame(uDensityProjectedRaw, posF, dirF, uDensityMin, uDensitySize, max(uDensityCell, 1e-4), uOdStepFraction, 1.0, channel);
}
float advRaymarchOdLocal(vec3 Lh) {
  return sharedOdIntegrateLocal(uDensityRaw, vHeadPos, Lh, uLocalToFrame, uDensityMin, uDensitySize, max(uDensityCell, 1e-4), uOdStepFraction, 1.0);
}
float advRaymarchOd(vec3 Lh) {
  // Retained name; groom-local ownership (native clinic rays, debug 5/13).
  return advRaymarchOdLocal(Lh);
}
float advOd(vec3 Lh) {
  if (uEnvModeAdv > 0) {
    if (uClusterOdOn > 0.5) {
      // A34: cluster assignment in the orthonormal frame metric (equal to
      // the world metric by rotation invariance; identical assignments to
      // the harness). gCDir* hold frame-space cluster dirs.
      vec3 Lf = normalize(uLocalToFrame * Lh);
      float best = -2.0;
      float od = gCOd0;
      float d0 = dot(Lf, gCDir0); if (d0 > best) { best = d0; od = gCOd0; }
      float d1 = dot(Lf, gCDir1); if (d1 > best) { best = d1; od = gCOd1; }
      float d2 = dot(Lf, gCDir2); if (d2 > best) { best = d2; od = gCOd2; }
      float d3 = dot(Lf, gCDir3); if (d3 > best) { best = d3; od = gCOd3; }
      return od;
    }
    return -log(max(advTransmit(Lh, vOccP, vOccM), 1e-6));
  }
  return advRaymarchOd(Lh);
}
float advSkullVisibility(vec3 q, vec3 Lh) {
  vec3 d = Lh / uSkullR;
  float a = dot(d, d);
  float b = dot(q, d);
  if (a <= 1e-12 || b >= 0.0) return 1.0;
  vec3 closest = q + d * (-b / a);
  float clearance = (length(closest) - 1.0) * min(uSkullR.x, min(uSkullR.y, uSkullR.z));
  return smoothstep(-${glslFloat(SKULL_SHADOW_PENUMBRA_M)}, ${glslFloat(SKULL_SHADOW_PENUMBRA_M)}, clearance);
}
uniform int uBodyCapsuleCount;
uniform vec4 uBodyCapsuleA[6];
uniform vec3 uBodyCapsuleB[6];
// A29: directional body-capsule visibility (groom-local, same fitted
// capsules the vertex pass projects strands out of). Closest approach
// between the incident ray (t in [0, maxDist]) and each capsule segment
// gives a clearance over the capsule radius, softened by the skull
// penumbra; a closest approach at the origin (strand resting on the
// capsule surface) does not occlude. Point/spot callers pass the finite
// distance to the light so geometry beyond the light cannot occlude.
float advBodyVisibility(vec3 Lh, float maxDist) {
  float vis = 1.0;
  vec3 ro = vHeadPos;
  vec3 uu = Lh * maxDist;
  for (int i = 0; i < 6; i++) {
    if (i >= uBodyCapsuleCount) break;
    vec3 a = uBodyCapsuleA[i].xyz;
    vec3 v = uBodyCapsuleB[i] - a;
    float r = uBodyCapsuleA[i].w;
    vec3 w0 = ro - a;
    float A = dot(uu, uu);
    float B = dot(uu, v);
    float C = dot(v, v);
    float D = dot(uu, w0);
    float E = dot(v, w0);
    float denom = A * C - B * B;
    float sRay = 0.0;
    float tSeg = 0.0;
    if (denom > 1e-12 * max(1.0, A * C)) {
      sRay = clamp((B * E - C * D) / denom, 0.0, 1.0);
      tSeg = C > 1e-18 ? (B * sRay + E) / C : 0.0;
      if (tSeg < 0.0) { tSeg = 0.0; sRay = A > 1e-18 ? clamp(-D / A, 0.0, 1.0) : 0.0; }
      else if (tSeg > 1.0) { tSeg = 1.0; sRay = A > 1e-18 ? clamp((B - D) / A, 0.0, 1.0) : 0.0; }
    } else {
      tSeg = C > 1e-18 ? clamp(E / C, 0.0, 1.0) : 0.0;
      vec3 sp = a + v * tSeg;
      sRay = clamp(dot(sp - ro, Lh) / maxDist, 0.0, 1.0);
      vec3 rp = ro + uu * sRay;
      tSeg = C > 1e-18 ? clamp(dot(rp - a, v) / C, 0.0, 1.0) : 0.0;
    }
    vec3 pr = ro + uu * sRay;
    vec3 ps = a + v * tSeg;
    if (sRay * maxDist <= 0.004) continue;
    float clearance = length(pr - ps) - r;
    vis = min(vis, smoothstep(-${glslFloat(SKULL_SHADOW_PENUMBRA_M)}, ${glslFloat(SKULL_SHADOW_PENUMBRA_M)}, clearance));
  }
  return vis;
}
vec3 advVisibility(vec3 wiW, float maxDist) {
  vec3 Lh = normalize(uWorldToHead * wiW);
  // A31: shared transport evaluator — forward (A30 control) / geometric /
  // secondary-only (zero direct) / combined (geometric). Skull and body
  // terms below still gate the direct term only, as before.
  vec3 vis = transportVisibility(advOd(Lh), uExtinctionK);
  if (uSkullOn > 0.5) vis *= advSkullVisibility(vSkullQ, Lh);
  if (uBodyVisOn > 0.5) vis *= advBodyVisibility(Lh, maxDist);
  return vis;
}
// A27: hemisphere/ambient radiance FIELD in a world direction, in the same
// units as a uniform radiance L0 (three's hemisphere irradiance E = pi*L0 for
// a uniform field, hence the RECIPROCAL_PI). Evaluated per incident direction
// — never as a single irradiance at the fibre normal.
vec3 advHemiRadiance(vec3 wiW) {
  vec3 wiV = transformDirection(normalize(wiW), viewMatrix);
  vec3 e = vec3(0.0);
#if NUM_HEMI_LIGHTS > 0
  for (int i = 0; i < NUM_HEMI_LIGHTS; i++) {
    e += getHemisphereLightIrradiance(hemisphereLights[i], wiV);
  }
#endif
  e += getAmbientLightIrradiance(ambientLightColor);
  return e * RECIPROCAL_PI;
}
// Reflection-lobe kernel value at wi (for the reflection-only diagnostic and
// transmission-only isolation; the full path always uses fibreK).
vec3 advKernelR(vec3 wi, vec3 T, vec3 Nf, vec3 Bf, vec3 ap0,
                float gammaO, float psiO, float tSin0, float tCos0) {
  float sinI = clamp(dot(wi, T), -1.0, 1.0);
  float cosI = sqrt(max(0.0, 1.0 - sinI * sinI));
  float psiI = cosI > 1e-4 ? atan(dot(wi, Bf), dot(wi, Nf)) : 0.0;
  float t0 = longitudinalMp(sinI, cosI, tSin0, tCos0, uV0)
    * azimuthalNp(wrapPi(wrapPi(psiI - psiO) - (-2.0 * gammaO)));
  return ap0 * t0;
}
vec3 advKernel(vec3 wi, vec3 T, vec3 Nf, vec3 Bf,
               float sinO, float cosO, float gammaO, float gammaT,
               vec3 ap0, vec3 ap1, vec3 ap2, vec3 ap3,
               float tSin0, float tCos0, float tSin1, float tCos1, float tSin2, float tCos2,
               float psiO, vec4 lobeW, out float lobePdf) {
  float sinI = clamp(dot(wi, T), -1.0, 1.0);
  float cosI = sqrt(max(0.0, 1.0 - sinI * sinI));
  float psiI = cosI > 1e-4 ? atan(dot(wi, Bf), dot(wi, Nf)) : 0.0;
  float psiDiff = wrapPi(psiI - psiO);
  return fibreK(ap0, ap1, ap2, ap3, tSin0, tCos0, tSin1, tCos1, tSin2, tCos2,
                sinO, cosO, gammaO, gammaT, lobeW, sinI, cosI, psiDiff, lobePdf);
}
void main() {
  vec3 T = normalize(vTangentW);
  vec3 V = normalize(vViewDirW);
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
  vec3 lumw3 = vec3(0.2126, 0.7152, 0.0722);
  vec4 apE = vec4(ap0.x, dot(ap1, lumw3), dot(ap2, lumw3), dot(ap3, lumw3));
  vec4 lobeW = uTransmissionOn > 0.5
    ? apE / max(apE.x + apE.y + apE.z + apE.w, 1e-12)
    : vec4(1.0, 0.0, 0.0, 0.0);
  // A27 native subpixel occupancy: the 1px ribbon only generates fragments;
  // a strand segment survives with probability = its true projected width.
  // In physical-width (matched SSAA) mode vCoverage is 1 and this never fires.
  if (vCoverageThreshold >= vCoverage) discard;
  vec3 Lo = vec3(0.0);
  vec3 LoDirectR = vec3(0.0);
  vec3 LoAmb = vec3(0.0);
  vec3 LoAmbR = vec3(0.0);
  if (uEnvModeAdv == 1 && uClusterOdOn > 0.5) {
    // A34: cluster dirs in the physical frame (R^T * world dir).
    gCDir0 = normalize(uWorldToFrame * uClusterDirs[0]);
    gCDir1 = normalize(uWorldToFrame * uClusterDirs[1]);
    gCDir2 = normalize(uWorldToFrame * uClusterDirs[2]);
    gCDir3 = normalize(uWorldToFrame * uClusterDirs[3]);
    // A35: gCDir* are frame-space; use the frame entry (no second conversion).
    // A38 projected4 (cluster env path only): channel i = cluster i field.
    if (uProjected4On > 0.5) {
      gCOd0 = advRaymarchOdFrameProjected(gCDir0, 0);
      gCOd1 = advRaymarchOdFrameProjected(gCDir1, 1);
      gCOd2 = advRaymarchOdFrameProjected(gCDir2, 2);
      gCOd3 = advRaymarchOdFrameProjected(gCDir3, 3);
    } else {
      gCOd0 = advRaymarchOdFrame(gCDir0);
      gCOd1 = advRaymarchOdFrame(gCDir1);
      gCOd2 = advRaymarchOdFrame(gCDir2);
      gCOd3 = advRaymarchOdFrame(gCDir3);
    }
  }
  if (uEnvModeAdv == 1) {
    for (int s = 0; s < 4096; s++) {
      if (s >= uEnvCount) break;
      vec3 wi = texelFetch(uEnvDirTex, ivec2(s, 0), 0).xyz;
      vec3 wgt = texelFetch(uEnvWeightTex, ivec2(s, 0), 0).rgb;
      float pLobe = 0.0;
      vec3 K = advKernel(wi, T, Nf, Bf, sinO, cosO, gammaO, gammaT, ap0, ap1, ap2, ap3,
                         tSin0, tCos0, tSin1, tCos1, tSin2, tCos2, psiO, lobeW, pLobe);
      vec3 vis = advVisibility(wi, 3.0);
      float we = 1.0;
      if (uLobeCount > 0) {
        float pEnv = dot(texture2D(uEnvTex, envUv(wi)).rgb, lumw3) / max(uEnvTotalLum, 1e-12);
        float num = float(uEnvCount) * pEnv;
        we = num / max(num + float(uLobeCount) * pLobe, 1e-20);
      }
      Lo += we * wgt * K * vis;
    }
    if (uLobeCount > 0) {
      uint baseSeed = uint(gl_FragCoord.x) * 374761393u + uint(gl_FragCoord.y) * 668265263u
        + uint(uRngSeed) * 1442695041u + 1u;
      float tSins[4]; float tCoss[4]; float vrs[4]; float centres[4];
      tSins[0] = tSin0; tCoss[0] = tCos0; vrs[0] = uV0; centres[0] = -2.0 * gammaO;
      tSins[1] = tSin1; tCoss[1] = tCos1; vrs[1] = 0.25 * uV0;
      centres[1] = 2.0 * gammaT - 2.0 * gammaO + 3.14159265359;
      tSins[2] = tSin2; tCoss[2] = tCos2; vrs[2] = 4.0 * uV0;
      centres[2] = 4.0 * gammaT - 2.0 * gammaO + 6.28318530718;
      tSins[3] = sinO; tCoss[3] = cosO; vrs[3] = 4.0 * uV0; centres[3] = 0.0;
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
        vec3 vis = advVisibility(normalize(omega), 3.0);
        Lo += wl * (Lenv / max(pLobeS, 1e-12)) * K * vis / float(uLobeCount);
      }
    }
  } else {
#if NUM_DIR_LIGHTS > 0
    for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
      IncidentLight irr;
      getDirectionalLightInfo(directionalLights[i], irr);
      vec3 wiW = normalize(inverseTransformDirection(irr.direction, viewMatrix));
      float pLobe = 0.0;
      vec3 K = advKernel(wiW, T, Nf, Bf, sinO, cosO, gammaO, gammaT, ap0, ap1, ap2, ap3,
                         tSin0, tCos0, tSin1, tCos1, tSin2, tCos2, psiO, lobeW, pLobe);
      vec3 visD = advVisibility(wiW, 3.0);
      Lo += irr.color * K * visD;
      LoDirectR += irr.color * advKernelR(wiW, T, Nf, Bf, ap0, gammaO, psiO, tSin0, tCos0) * visD;
    }
#endif
#if NUM_POINT_LIGHTS > 0
    for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
      IncidentLight irr;
      getPointLightInfo(pointLights[i], vViewPos, irr);
      if (irr.visible) {
        vec3 wiW = normalize(inverseTransformDirection(irr.direction, viewMatrix));
        float pLobe = 0.0;
        vec3 K = advKernel(wiW, T, Nf, Bf, sinO, cosO, gammaO, gammaT, ap0, ap1, ap2, ap3,
                           tSin0, tCos0, tSin1, tCos1, tSin2, tCos2, psiO, lobeW, pLobe);
        vec3 visP = advVisibility(wiW, length(pointLights[i].position - vViewPos));
        Lo += irr.color * K * visP;
        LoDirectR += irr.color * advKernelR(wiW, T, Nf, Bf, ap0, gammaO, psiO, tSin0, tCos0) * visP;
      }
    }
#endif
#if NUM_SPOT_LIGHTS > 0
    for (int i = 0; i < NUM_SPOT_LIGHTS; i++) {
      IncidentLight irr;
      getSpotLightInfo(spotLights[i], vViewPos, irr);
      if (irr.visible) {
        vec3 wiW = normalize(inverseTransformDirection(irr.direction, viewMatrix));
        float pLobe = 0.0;
        vec3 K = advKernel(wiW, T, Nf, Bf, sinO, cosO, gammaO, gammaT, ap0, ap1, ap2, ap3,
                           tSin0, tCos0, tSin1, tCos1, tSin2, tCos2, psiO, lobeW, pLobe);
        vec3 visS = advVisibility(wiW, length(spotLights[i].position - vViewPos));
        Lo += irr.color * K * visS;
        LoDirectR += irr.color * advKernelR(wiW, T, Nf, Bf, ap0, gammaO, psiO, tSin0, tCos0) * visS;
      }
    }
#endif
    // A27: directionally integrated hemisphere/ambient field (dual-scattering
    // ambient): LoAmb = (sum_p Ap_p) * <L * Vis>_sphere, where the average is
    // over six axis directions (world ±X/±Y/±Z), each evaluated with its own
    // radiance and its own hair+skull visibility along that direction. No
    // single direction can extinguish the whole field, and the artistic
    // skull-sky compensation is gone. This is the Marschner/Zinke ambient
    // approximation: for diffuse environment light the kernel's own angular
    // integral is sum(Ap) (fibre-scattering.ts normalisation), and the
    // directionally averaged transmittance stands in for the multiple
    // scattering that fills single-scatter shadow boundaries (a per-lobe
    // centre evaluation leaves a hard TT shadow edge at the skull exit —
    // measured A27 on the nurse profile, both components). Uniform-field
    // check: L constant, Vis=1 gives (sum Ap) * L exactly.
    vec3 sumApAmb = uTransmissionOn > 0.5 ? (ap0 + ap1 + ap2 + ap3) : ap0;
    vec3 sumLV = vec3(0.0);
    vec3 axes[6];
    axes[0] = vec3(1.0, 0.0, 0.0); axes[1] = vec3(-1.0, 0.0, 0.0);
    axes[2] = vec3(0.0, 1.0, 0.0); axes[3] = vec3(0.0, -1.0, 0.0);
    axes[4] = vec3(0.0, 0.0, 1.0); axes[5] = vec3(0.0, 0.0, -1.0);
    for (int a = 0; a < 6; a++) {
      sumLV += advHemiRadiance(axes[a]) * advVisibility(axes[a], 3.0);
    }
    vec3 avgLV = sumLV / 6.0;
    LoAmb = sumApAmb * avgLV;
    LoAmbR = ap0 * avgLV;
  }
  // A27 diagnostic component selection (capture-only; 0 = full):
  // 1 direct only, 2 ambient only, 3 reflection only, 4 transmission only,
  // 5 optical-depth map (along view), 6 skull-visibility map (along view),
  // 7 directionally averaged ambient visibility, 8 body-capsule visibility
  // (along view), 9 skull x body visibility (along view). In HDRI mode Lo already is
  // the full directional integral, so 1/2/3 fall back to it (native-only).
  vec3 LoDirect = Lo;
  // A31: secondary transport outgoing term (modes 2/3). J_ind is sampled in
  // the A34 physical transport frame; isotropic incident radiance
  // integrates the Chiang kernel to sum(Ap). Excluded from the A27
  // component-isolation debug modes below (they report direct/ambient).
  vec3 LoSecAdv = vec3(0.0);
  // A36 rendered diagnostics (dbg 20-26 below): sampled indirect radiance
  // BEFORE the sumAp multiplier, the fibre response itself, the physical
  // frame sampling position + texture uvw, and fragment view depth. These
  // are computed from the exact production sampling path; in modes without
  // secondary transport they still report what the bound texture would give.
  vec3 indFramePos = uLocalToFrame * vHeadPos;
  vec3 indRadAdv = uIndirectOn > 0.5 ? sampleIndirectRadiance(uLocalToFrame * vHeadPos) : vec3(0.0);
  vec3 sumApAdv = uTransmissionOn > 0.5 ? (ap0 + ap1 + ap2 + ap3) : ap0;
  if (transportHasSecondary() > 0.5 && uIndirectOn > 0.5) {
    LoSecAdv = secondaryOutgoing(indRadAdv, sumApAdv);
  }
  vec3 LoFull = (uEnvModeAdv == 1 ? Lo : Lo + LoAmb) + LoSecAdv;
  vec3 LoFinal = LoFull;
  int dbg = int(uDebugModeAdv + 0.5);
  if (dbg == 1) {
    LoFinal = LoDirect;
  } else if (dbg == 2) {
    LoFinal = uEnvModeAdv == 1 ? Lo : LoAmb;
  } else if (dbg == 3) {
    LoFinal = uEnvModeAdv == 1 ? Lo : LoDirectR + LoAmbR;
  } else if (dbg == 4) {
    LoFinal = uEnvModeAdv == 1 ? Lo : (LoDirect - LoDirectR) + (LoAmb - LoAmbR);
  } else if (dbg == 5) {
    float odView = advOd(normalize(uWorldToHead * V));
    float g5 = 1.0 - exp(-odView * 0.35);
    LoFinal = vec3(g5);
  } else if (dbg == 6) {
    float sv = advSkullVisibility(vSkullQ, normalize(uWorldToHead * V));
    LoFinal = vec3(sv);
  } else if (dbg == 11) {
    // A27 flat coverage mask (lab app-branch capture): opaque white hair.
    LoFinal = vec3(1.0);
  } else if (dbg == 7) {
    vec3 axes7[6];
    axes7[0] = vec3(1.0, 0.0, 0.0); axes7[1] = vec3(-1.0, 0.0, 0.0);
    axes7[2] = vec3(0.0, 1.0, 0.0); axes7[3] = vec3(0.0, -1.0, 0.0);
    axes7[4] = vec3(0.0, 0.0, 1.0); axes7[5] = vec3(0.0, 0.0, -1.0);
    vec3 sum7 = vec3(0.0);
    for (int a7 = 0; a7 < 6; a7++) sum7 += advVisibility(axes7[a7], 3.0);
    LoFinal = sum7 / 6.0;
  } else if (dbg == 8) {
    // A29: body-capsule visibility along the view direction (head-local).
    float bv = advBodyVisibility(normalize(uWorldToHead * V), 3.0);
    LoFinal = vec3(bv);
  } else if (dbg == 9) {
    // A29: combined skull ellipsoid x body capsule visibility along view.
    vec3 Lh9 = normalize(uWorldToHead * V);
    LoFinal = vec3(advSkullVisibility(vSkullQ, Lh9) * advBodyVisibility(Lh9, 3.0));
  } else if (dbg == 20) {
    // A36: sampled indirect radiance before multiplication by sumAp.
    LoFinal = indRadAdv;
  } else if (dbg == 21) {
    // A36: fibre response sum(Ap) at this fragment (the secondary multiplier).
    LoFinal = sumApAdv;
  } else if (dbg == 22) {
    // A36: secondary outgoing term only (identical to mode-2 beauty).
    LoFinal = LoSecAdv;
  } else if (dbg == 23) {
    // A36: physical transport-frame sampling position (metres, signed).
    LoFinal = indFramePos;
  } else if (dbg == 24) {
    // A36: indirect texture coordinates for this fragment's sampling point.
    LoFinal = (indFramePos - uIndirectMin) / uIndirectSize;
  } else if (dbg == 25) {
    // A36: pre-discard projected coverage of this fragment's strand segment.
    LoFinal = vec3(vCoverage);
  } else if (dbg == 26) {
    // A36: fragment view-space depth (positive metres in front of camera).
    LoFinal = vec3(-vViewPos.z);
  } else if (dbg >= 12 && dbg <= 15) {
    // A30: INCIDENT-light visibility toward uDebugLightPosW (finite point
    // extent: direction and distance per fragment from vWorldPos).
    // 12 combined skull x body, 13 self-shadow transmittance, 14 skull, 15 body.
    vec3 toLightW = uDebugLightPosW - vWorldPos;
    float distL = max(length(toLightW), 1e-4);
    vec3 wiW12 = toLightW / distL;
    vec3 Lh12 = normalize(uWorldToHead * wiW12);
    if (dbg == 12) {
      LoFinal = vec3(advSkullVisibility(vSkullQ, Lh12) * advBodyVisibility(Lh12, distL));
    } else if (dbg == 13) {
      LoFinal = exp(-uExtinctionK * advOd(Lh12));
    } else if (dbg == 14) {
      LoFinal = vec3(advSkullVisibility(vSkullQ, Lh12));
    } else {
      LoFinal = vec3(advBodyVisibility(Lh12, distL));
    }
  }
  // A33 B2 raw cluster-OD probe (dbg 16): RGBA = raw OD toward cluster
  // dirs 0..3, BEFORE exponential attenuation/saturation (linear RT only;
  // requires env+cluster mode so gCOd* are computed this fragment).
  // dbg 17: dir-3 only in RGB (alpha is overwritten by the SSAA resolve).
  if (dbg == 18) {
    // A33 diagnostic: world cluster dir3 in RGB (linear halfbin keeps signs)
    gl_FragColor = vec4(uClusterDirs[3], 1.0);
  } else if (dbg == 19) {
    gl_FragColor = vec4(gCDir3, 1.0);
  } else if (dbg == 17) {
    gl_FragColor = vec4(gCOd3, gCOd3, gCOd3, 1.0);
  } else if (dbg == 16) {
    gl_FragColor = vec4(gCOd0, gCOd1, gCOd2, gCOd3);
  } else {
    gl_FragColor = vec4(LoFinal, 1.0);
  }
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

type LodSlot = {
  mesh: Mesh;
  material: ShaderMaterial;
  uniforms: Record<string, IUniform>;
  segments: number;
  physics: boolean;
  gravity: boolean;
};

/** Root of one child strand, head-local. */
function childRoot(data: StrandHairData, child: number): [number, number, number] {
  const w0 = data.childW0[child] as number;
  const w1 = data.childW1[child] as number;
  const at = (guide: number, axis: number): number => data.guides[guide * data.pointsPerGuide * 4 + axis] as number;
  return [0, 1, 2].map((axis) => w0 * at(data.childG0[child] as number, axis) + w1 * at(data.childG1[child] as number, axis)
    + (1 - w0 - w1) * at(data.childG2[child] as number, axis)) as [number, number, number];
}

/** A groom that reaches below the ears (sideburns, nape) has no single hairline: every bin holds this or less. */
const NO_HAIRLINE = -1.5;

/** How densely strands grow around each point, from 0 (bare) to 1, measured within 4 mm. */
export function rootCoverage(data: StrandHairData, points: ArrayLike<number>): Float32Array {
  const reach = 0.004;
  const cells = new Map<string, number[]>();
  const step = Math.max(1, Math.floor(data.childCount / 20000));
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const cell = (v: number): number => Math.floor(v / reach);
  for (let c = 0; c < data.childCount; c += step) {
    const root = childRoot(data, c);
    const k = key(cell(root[0]), cell(root[1]), cell(root[2]));
    const list = cells.get(k);
    if (list) list.push(...root);
    else cells.set(k, [...root]);
  }
  const counts = new Float32Array(points.length / 3);
  for (let p = 0; p < counts.length; p++) {
    const [x, y, z] = [points[p * 3] as number, points[p * 3 + 1] as number, points[p * 3 + 2] as number];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = cells.get(key(cell(x) + dx, cell(y) + dy, cell(z) + dz)) ?? [];
      for (let i = 0; i < list.length; i += 3) {
        const d = Math.hypot((list[i] as number) - x, (list[i + 1] as number) - y, (list[i + 2] as number) - z);
        if (d < reach) counts[p] = (counts[p] as number) + 1;
      }
    }
  }
  const grown = [...counts].filter((n) => n > 0).sort((a, b) => a - b);
  const full = grown[Math.floor(grown.length / 2)] ?? 1;
  return counts.map((n) => Math.min(n / full, 1));
}

/** Split every triangle in four, so a value per vertex follows an edge finer than the head mesh. */
function quarter(triangles: number[]): number[] {
  const out: number[] = [];
  for (let t = 0; t < triangles.length; t += 9) {
    const v = [0, 3, 6].map((o) => triangles.slice(t + o, t + o + 3)) as [number[], number[], number[]];
    const mid = (a: number[], b: number[]): number[] => a.map((n, i) => (n + (b[i] as number)) / 2);
    const [ab, bc, ca] = [mid(v[0], v[1]), mid(v[1], v[2]), mid(v[2], v[0])];
    out.push(...v[0], ...ab, ...ca, ...ab, ...v[1], ...bc, ...ca, ...bc, ...v[2], ...ab, ...bc, ...ca);
  }
  return out;
}

/**
 * The head's own skin triangles again, in the root-darkened hair colour above the
 * hairline, so gaps between strands read as depth and not as bald skin.
 */
function buildScalp(data: StrandHairData, albedo: Color, triangles: Float32Array): Mesh | null {
  const skull = data.skull;
  if (!skull || skull.tint <= 0) return null;
  const [cx, cy, cz] = skull.centre;
  const [rx, ry, rz] = skull.radii;
  const unitY = (i: number): number => {
    const y = ((triangles[i + 1] as number) - cy) / ry;
    return y / (Math.hypot(((triangles[i] as number) - cx) / rx, y, ((triangles[i + 2] as number) - cz) / rz) || 1);
  };
  const lowest = Math.min(...skull.hairline) - 0.05;
  const kept: number[] = [];
  for (let t = 0; t + 8 < triangles.length; t += 9) {
    if (Math.max(unitY(t), unitY(t + 3), unitY(t + 6)) < lowest) continue;
    for (let i = 0; i < 9; i++) kept.push(triangles[t + i] as number);
  }
  if (kept.length === 0) return null;
  const fromRoots = Math.max(...skull.hairline) < NO_HAIRLINE;
  const shown = fromRoots ? quarter(kept) : kept;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(shown), 3));
  if (fromRoots) geometry.setAttribute("rootCoverage", new BufferAttribute(rootCoverage(data, shown), 1));
  geometry.computeBoundingSphere();
  // A29: explicit fractional-alpha compositing, NOT alpha-to-coverage. The
  // A28 resolved pass renders into a non-MSAA target, where A2C has no
  // sample mask to modulate and zero-coverage scalp fragments drew opaque
  // over the face. Transparent blending at the internal (supersampled)
  // resolution carries the fractional coverage instead; the fragment chunk
  // below discards zero-alpha fragments so they contribute neither colour
  // nor depth, and depthWrite stays off so the scalp never occludes strands
  // drawn after it in the transparent queue.
  const material = new MeshStandardMaterial({
    color: albedo.clone().multiplyScalar(0.3), roughness: 0.9, metalness: 0,
    transparent: true, alphaToCoverage: false, depthWrite: false,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uSkullCentre"] = { value: new Vector3(cx, cy, cz) };
    shader.uniforms["uSkullRadii"] = { value: new Vector3(rx, ry, rz) };
    shader.uniforms["uHairline"] = { value: skull.hairline };
    const head = "uniform vec3 uSkullCentre;\nuniform vec3 uSkullRadii;\nvarying vec3 vSkullDir;\n";
    shader.vertexShader = head + shader.vertexShader
      .replace("#include <beginnormal_vertex>", "vec3 objectNormal = normalize((position - uSkullCentre) / (uSkullRadii * uSkullRadii));")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvSkullDir = (position - uSkullCentre) / uSkullRadii;")
      .replace("#include <project_vertex>", `#include <project_vertex>
vec4 nearer = projectionMatrix * vec4(mvPosition.xy, mvPosition.z + 0.002, 1.0);
gl_Position.z = nearer.z / nearer.w * gl_Position.w;`);
    shader.fragmentShader = `${head}uniform float uHairline[16];\n${shader.fragmentShader
      .replace("#include <alphamap_fragment>", `
vec3 skullDir = normalize(vSkullDir);
float hairBin = (atan(skullDir.x, skullDir.z) + 3.14159265) / 6.2831853 * 16.0 - 0.5;
int hairBin0 = int(floor(hairBin));
float hairline = mix(uHairline[(hairBin0 + 16) % 16], uHairline[(hairBin0 + 17) % 16], fract(hairBin));
diffuseColor.a = smoothstep(hairline, hairline + 0.12, skullDir.y);
if (diffuseColor.a <= 0.0) discard;`)}`;
    if (!fromRoots) return;
    shader.vertexShader = `attribute float rootCoverage;\nvarying float vRootCoverage;\n${shader.vertexShader
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRootCoverage = rootCoverage;")}`;
    shader.fragmentShader = `varying float vRootCoverage;\n${shader.fragmentShader
      .replace("smoothstep(hairline, hairline + 0.12, skullDir.y)", "0.75 * smoothstep(0.1, 0.9, vRootCoverage)")}`;
  };
  material.customProgramCacheKey = () => `strand-hair-scalp${fromRoots ? "-roots" : ""}`;
  const mesh = new Mesh(geometry, material);
  mesh.name = "strand_hair_scalp";
  mesh.receiveShadow = true;
  return mesh;
}

/** Share of full-length strands at a child's root. The rest of the last 1.5 cm above the face is short, fine growth. */
export function hairlineDensity(data: StrandHairData, child: number): number {
  const skull = data.skull;
  if (!skull) return 1;
  const root = childRoot(data, child);
  const unit = root.map((v, axis) => (v - (skull.centre[axis] as number)) / (skull.radii[axis] as number)) as [number, number, number];
  const [x, y, z] = unit;
  if (z <= 0) return 1;
  const bin = ((Math.atan2(x, z) + Math.PI) / (2 * Math.PI)) * 16 - 0.5;
  const low = Math.floor(bin);
  const line = (skull.hairline[(low + 16) % 16] as number) * (1 - bin + low) + (skull.hairline[(low + 17) % 16] as number) * (bin - low);
  const above = (y / (Math.hypot(x, y, z) || 1) - line - 0.02) / 0.16;
  return Math.min(Math.max(above, 0.1), 1);
}

/** Texel type of the baked occlusion grid textures. */
export const HAIR_OCCLUSION_TEXEL_TYPE = HalfFloatType;

/**
 * Encode baked transmittance (RGBA, 0..1) for the occlusion grid textures.
 * Half floats: 8-bit linear quantisation sent every transmittance below
 * 1/510 to exactly 0, so deep strands lost the direct, multi and indirect
 * lift over the multi-scatter baseline and read as dark 2.5 m speckles.
 * Half precision keeps a continuous non-zero value (subnormal step 6e-8)
 * and stays linear-filterable in WebGL2.
 */
export function encodeHairOcclusionGrid(transmittance: Float32Array): Uint16Array {
  const out = new Uint16Array(transmittance.length);
  for (let i = 0; i < transmittance.length; i++) out[i] = DataUtils.toHalfFloat(transmittance[i] as number);
  return out;
}

/** Build a three.js strand-hair object parented under the head bone. */
export function createStrandHair(data: StrandHairData, options: StrandHairOptions): StrandHair {
  const group = new Group();
  const physicsAllowed = options.physics !== false;
  const sim = new StrandHairSim(data, {
    // This main-thread instance supplies immutable rest/bounds only. The worker owns dynamics.
    gravity: false,
    wind: 0,
    ...strandHairSimTopology(data),
  });

  const guideData = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
  guideData.set(sim.restHeadLocal);
  const guideTex = new DataTexture(
    guideData, data.pointsPerGuide, data.guideCount, RGBAFormat, FloatType);
  guideTex.minFilter = NearestFilter;
  guideTex.magFilter = NearestFilter;
  guideTex.wrapS = ClampToEdgeWrapping;
  guideTex.wrapT = ClampToEdgeWrapping;
  guideTex.needsUpdate = true;

  const albedo = new Color(options.color);
  const skullC: [number, number, number] = data.skull
    ? [data.skull.centre[0], data.skull.centre[1], data.skull.centre[2]]
    : [sim.headCentre[0], sim.headCentre[1], sim.headCentre[2]];
  const skullR: [number, number, number] = data.skull
    ? [data.skull.radii[0], data.skull.radii[1], data.skull.radii[2]]
    : [sim.headRadii[0], sim.headRadii[1], sim.headRadii[2]];

  // A29: raw-grid deposits follow body projection when a capsule provider
  // is already available (attach installs its provider after creation, so
  // the first post-attach rebake is the one that deposits projected raw
  // density for rig-attached actors; direct callers with a provider get it
  // from the first bake).
  // A38: direct-extinction eligibility is decided from the OPTIONS alone
  // (before the first bake): projected4 is honoured only in the registered
  // 4-cluster env path; a cluster-labelled request without exactly 4 dirs
  // fails closed instead of silently rendering scalar under a projected label.
  const requestedDirectMode: DirectExtinctionMode = options.directExtinctionMode !== undefined
    ? parseDirectExtinctionMode(options.directExtinctionMode) : "scalar";
  const clusterDirsWorldOpt = options.advancedEnv?.clusterDirs;
  const directEligibleClusterPath = options.shading === "advanced"
    && options.clusterVisibility === true
    && clusterDirsWorldOpt !== undefined && clusterDirsWorldOpt.length === 4;
  if (requestedDirectMode === "projected4" && options.shading === "advanced" && options.clusterVisibility === true
      && !directEligibleClusterPath) {
    throw new Error(`strand-hair: projected4 needs exactly 4 advancedEnv cluster dirs (got ${clusterDirsWorldOpt?.length ?? 0}) — refusing a mislabelled scalar capture`);
  }
  const effectiveDirectMode: DirectExtinctionMode = requestedDirectMode === "projected4" && directEligibleClusterPath
    ? "projected4" : "scalar";
  const projectedDirsWorldForBake = effectiveDirectMode === "projected4" ? clusterDirsWorldOpt : undefined;
  let directBakeElapsedMs = 0;
  const initialCapsules = options.bodyCapsules?.();
  const occBakeT0 = performance.now();
  const occ = bakeHairOcclusion(data, undefined,
    initialCapsules && initialCapsules.length >= 7
      ? { capsulesPacked: initialCapsules, enabled: !isScalpBoundShortHair(data) }
      : undefined,
    projectedDirsWorldForBake !== undefined ? { projectedClusterDirsWorld: projectedDirsWorldForBake } : undefined);
  if (effectiveDirectMode === "projected4") directBakeElapsedMs = performance.now() - occBakeT0;
  const occPlus = new Data3DTexture(encodeHairOcclusionGrid(occ.plus), occ.nx, occ.ny, occ.nz);
  const occMinus = new Data3DTexture(encodeHairOcclusionGrid(occ.minus), occ.nx, occ.ny, occ.nz);
  for (const tex of [occPlus, occMinus]) {
    tex.format = RGBAFormat;
    tex.type = HAIR_OCCLUSION_TEXEL_TYPE;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.wrapR = ClampToEdgeWrapping;
    tex.needsUpdate = true;
  }

  // A26: advanced branch resolution. A validated shared fibre record is
  // required — there is no silent fallback to attachment colour shading.
  const requestedShading: StrandHairShading = options.shading ?? "legacy";
  const advancedMode = requestedShading === "advanced";
  const fibreMaterial: FibreMaterialRecord | null = advancedMode
    ? validateFibreMaterialRecord(
      options.fibreMaterial ?? (() => { throw new Error("strand-hair: advanced shading requires a validated fibreMaterial record — refusing"); })(),
    )
    : null;
  const advEnv = advancedMode ? options.advancedEnv ?? null : null;
  // A31: resolved shared transport mode (advanced only; default combined).
  const transportMode: TransportMode | null = advancedMode
    ? parseTransportMode(options.transportMode ?? "combined")
    : null;
  const transportOrders = options.transportOrders ?? DEFAULT_TRANSPORT_ORDERS;
  if (!Number.isInteger(transportOrders) || transportOrders < 0 || transportOrders > 64) {
    throw new Error(`strand-hair: transportOrders ${String(transportOrders)} refused (need integer 0..64)`);
  }
  // A36: configured DO grid (cell + origin shift). Defaults preserve A35
  // production exactly (10 mm, fine origin); validated here so a bad
  // configuration fails at creation, and included in every cache key.
  const configuredTransportCellM = options.transportCellM ?? TRANSPORT_CELL_M;
  if (!Number.isFinite(configuredTransportCellM) || !(configuredTransportCellM > 0)) {
    throw new Error(`strand-hair: transportCellM ${String(options.transportCellM)} refused (need finite > 0)`);
  }
  const configuredTransportShiftM: [number, number, number] = [
    options.transportOriginShiftM?.[0] ?? 0,
    options.transportOriginShiftM?.[1] ?? 0,
    options.transportOriginShiftM?.[2] ?? 0,
  ];
  for (let a = 0; a < 3; a++) {
    if (!Number.isFinite(configuredTransportShiftM[a] as number)) {
      throw new Error(`strand-hair: transportOriginShiftM[${a}] ${String(configuredTransportShiftM[a])} refused (need finite)`);
    }
  }
  // A37: named reconstruction mode. Default single10 (production); an
  // explicit cellM=5mm without a mode derives single5 (A36 behaviour),
  // any other explicit cell without a mode is a single10-family grid.
  const configuredTransportMode: TransportReconstructionMode = options.transportReconstructionMode !== undefined
    ? parseTransportReconstructionMode(options.transportReconstructionMode)
    : (options.transportCellM !== undefined && Math.abs(options.transportCellM - 0.005) < 1e-12 ? "single5" : "single10");
  if (configuredTransportMode === "single10" && options.transportCellM !== undefined && Math.abs(options.transportCellM - TRANSPORT_CELL_M) > 1e-12) {
    throw new Error(`strand-hair: transportReconstructionMode single10 refuses transportCellM ${options.transportCellM} — refusing a misnamed grid`);
  }
  if (configuredTransportMode === "single5" && options.transportCellM !== undefined && Math.abs(options.transportCellM - 0.005) > 1e-12) {
    throw new Error(`strand-hair: transportReconstructionMode single5 refuses transportCellM ${options.transportCellM} — refusing a misnamed grid`);
  }
  if (configuredTransportMode === "phase8" && options.transportCellM !== undefined && Math.abs(options.transportCellM - TRANSPORT_CELL_M) > 1e-12) {
    throw new Error(`strand-hair: transportReconstructionMode phase8 refuses transportCellM ${options.transportCellM} (phases are 10 mm)`);
  }
  const configuredPhaseAnchorM: [number, number, number] = [
    options.transportPhaseAnchorShiftM?.[0] ?? 0,
    options.transportPhaseAnchorShiftM?.[1] ?? 0,
    options.transportPhaseAnchorShiftM?.[2] ?? 0,
  ];
  for (let a = 0; a < 3; a++) {
    if (!Number.isFinite(configuredPhaseAnchorM[a] as number)) {
      throw new Error(`strand-hair: transportPhaseAnchorShiftM[${a}] refused (need finite)`);
    }
  }
  if (configuredTransportMode !== "phase8" && options.transportPhaseAnchorShiftM !== undefined) {
    throw new Error("strand-hair: transportPhaseAnchorShiftM is only valid with phase8 — refusing an ambiguous anchor");
  }
  // A27: matched-HDRI mode defaults to true physical ribbon width (the
  // supersampled reconstruction carries coverage); native mode defaults to
  // stochastic subpixel occupancy. Explicit option always wins.
  // A28: resolved sampling renders the whole scene at scale-x, so ribbons
  // must draw at their true physical diameter (reconstruction carries
  // coverage) — this overrides the A27 native occupancy default.
  const resolvedSampling = advancedMode && options.resolvedSampling === true;
  const resolvedScale = options.resolvedScale ?? 4;
  if (resolvedSampling && resolvedScale !== 2 && resolvedScale !== 3 && resolvedScale !== 4) {
    throw new Error(`strand-hair: resolvedScale=${String(resolvedScale)} refused (need 2, 3 or 4) — refusing`);
  }
  const physicalWidthOnly = advancedMode
    ? (resolvedSampling ? true : (options.physicalWidthOnly ?? (advEnv !== null)))
    : false;
  // A27: own-cell-excluded occlusion textures for the advanced path only.
  let occPlusExcl: Data3DTexture | null = null;
  let occMinusExcl: Data3DTexture | null = null;
  let occDensityRaw: Data3DTexture | null = null;
  let occDensityProjectedRaw: Data3DTexture | null = null;
  const encodeDensityRaw = (density: Float32Array): Uint16Array => {
    const rgba = new Float32Array(density.length * 4);
    for (let i = 0; i < density.length; i++) { rgba[i * 4] = density[i] as number; rgba[i * 4 + 3] = 1; }
    return encodeHairOcclusionGrid(rgba);
  };
  // A38: RGBA packing channel i = cluster i projected kappa (A is data here).
  const encodeDensityProjectedRaw = (fields: Float32Array[]): Uint16Array => {
    if (fields.length !== 4) throw new Error(`strand-hair: projected4 encode needs 4 fields (got ${fields.length}) — refusing`);
    const n = (fields[0] as Float32Array).length;
    const rgba = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      rgba[i * 4] = fields[0]![i] as number;
      rgba[i * 4 + 1] = fields[1]![i] as number;
      rgba[i * 4 + 2] = fields[2]![i] as number;
      rgba[i * 4 + 3] = fields[3]![i] as number;
    }
    return encodeHairOcclusionGrid(rgba);
  };
  if (advancedMode) {
    const makeOccTex = (texData: Uint16Array, tw = occ.nx, th = occ.ny, dpt = occ.nz, filter: typeof LinearFilter | typeof NearestFilter = LinearFilter): Data3DTexture => {
      const tex = new Data3DTexture(texData, tw, th, dpt);
      tex.format = RGBAFormat;
      tex.type = HAIR_OCCLUSION_TEXEL_TYPE;
      tex.minFilter = filter;
      tex.magFilter = filter;
      tex.wrapS = ClampToEdgeWrapping;
      tex.wrapT = ClampToEdgeWrapping;
      tex.wrapR = ClampToEdgeWrapping;
      tex.needsUpdate = true;
      return tex;
    };
    occPlusExcl = makeOccTex(encodeHairOcclusionGrid(occ.plusExcl));
    occMinusExcl = makeOccTex(encodeHairOcclusionGrid(occ.minusExcl));
    // A33 B2: raw raymarch density on the shared 5 mm grid with LINEAR
    // (trilinear) filtering — the shared evaluator samples the trilinear
    // field in both consumers. Replaces the B0 nearest-cell convention.
    occDensityRaw = makeOccTex(encodeDensityRaw(occ.densityRaw), occ.densityNx, occ.densityNy, occ.densityNz, LinearFilter);
    if (effectiveDirectMode === "projected4") {
      if (occ.densityProjectedRaw === undefined || occ.densityProjectedRaw.length !== 4) {
        throw new Error("strand-hair: projected4 requested but the initial bake produced no 4-field projected density — refusing");
      }
      occDensityProjectedRaw = makeOccTex(encodeDensityProjectedRaw(occ.densityProjectedRaw), occ.densityNx, occ.densityNy, occ.densityNz, LinearFilter);
    }
  }
  let odGridMean = 0;
  let odGridMax = 0;
  {
    let sum = 0;
    let count = 0;
    for (const arr of [occ.plus, occ.minus]) {
      for (let i = 0; i < arr.length; i += 4) {
        for (let c = 0; c < 3; c++) {
          const od = -Math.log(Math.max(arr[i + c] as number, 1e-6));
          sum += od;
          count++;
          if (od > odGridMax) odGridMax = od;
        }
      }
    }
    odGridMean = count > 0 ? sum / count : 0;
  }
  const diag: StrandHairDiagnostics = {
    requestedShading,
    activeShading: advancedMode ? "advanced" : "legacy",
    actorId: options.actorId ?? null,
    childCount: data.childCount,
    drawnChildCount: 0,
    materialHash: fibreMaterial?.materialHash ?? null,
    pigment: fibreMaterial?.pigment ? { ...fibreMaterial.pigment } : null,
    lightingSource: !advancedMode ? "legacy-lights" : advEnv ? "hdri-env" : "scene-lights",
    envSamples: advEnv ? advEnv.envCount : 0,
    lobeSamples: advEnv ? advEnv.lobeCount : 0,
    selfShadow: options.selfShadow !== false,
    transmission: options.transmission !== false,
    guideRevision: 0,
    lodForcedFullDetail: advancedMode,
    opticalDepthGrid: { odMean: odGridMean, odMax: odGridMax },
    physicalWidthOnly,
    densityRevision: 0,
    densityGuideRevision: 0,
    guideSha1: sha1HexSync(new Uint8Array(guideData.buffer, guideData.byteOffset, guideData.byteLength)),
    densityGuideSha1: sha1HexSync(new Uint8Array(data.guides.buffer, data.guides.byteOffset, data.guides.byteLength)),
    frozenGuides: false,
    frozenGuideSha1: null,
    densityIntegratedWeight: (() => { let s = 0; for (let i = 0; i < occ.densityRaw.length; i++) s += occ.densityRaw[i] as number; return s * occ.densityCell ** 3; })(),
    densityGrid: { nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz, cellM: occ.densityCell, min: [...occ.densityMin] as [number, number, number] },
    densityRawWeight: occ.densityRawStats.rawWeight,
    densityEscapedWeight: occ.densityRawStats.escapedWeight,
    densityChildrenDeposited: occ.densityRawStats.childrenDeposited,
    resolvedSampling,
    resolvedScale,
    clusterVisibility: advancedMode && options.clusterVisibility === true && advEnv?.clusterDirs !== undefined && advEnv.clusterDirs.length > 0,
    resolvedFrame: null,
    transportMode,
    transportOrders,
    transportRevision: 0,
    transportCellM: configuredTransportCellM,
    transportOriginShiftM: [...configuredTransportShiftM] as [number, number, number],
    transportConstantIndirectRgb: null,
    transportReconstructionMode: configuredTransportMode,
    transportPhaseAnchorShiftM: [...configuredPhaseAnchorM] as [number, number, number],
    transportPhases: null,
    transportAlbedo: null,
    transportEnergy: null,
    transportCacheKey: null,
    indirectGrid: null,
    indirectMeanY: 0,
    indirectElapsedMs: 0,
    transportFrame: null,
    transportBoundaryAxes: null,
    sharedOdStepFraction: SHARED_OD_STEP_FRACTION,
    directExtinctionRequestedMode: requestedDirectMode,
    directExtinctionMode: effectiveDirectMode,
    directExtinctionCacheKey: null,
    directProjectedIntegralsM2: occ.densityProjectedStats !== undefined ? occ.densityProjectedStats.map((s) => s.depositedWeight) : null,
    directProjectedEscapedM2: occ.densityProjectedStats !== undefined ? occ.densityProjectedStats.map((s) => s.escapedWeight) : null,
    directClusterDirsWorld: occ.densityProjectedDirsWorld !== undefined ? occ.densityProjectedDirsWorld.map((d) => [...d] as [number, number, number]) : null,
    directClusterDirsFrame: occ.densityProjectedDirsFrame !== undefined ? occ.densityProjectedDirsFrame.map((d) => [...d] as [number, number, number]) : null,
    directBakeElapsedMs,
  };
  group.userData["strandHairDiagnostics"] = diag;

  const scalpBoundShortHair = isScalpBoundShortHair(data);
  const skinBinding: StrandHairSkinBinding | undefined =
    scalpBoundShortHair ? options.createSkinBinding?.(group) ?? undefined : undefined;
  if (skinBinding) group.userData["skinBindingStats"] = skinBinding.stats;
  const shared: Record<string, IUniform> = {
    uBodyProjection: { value: scalpBoundShortHair ? 0 : 1 },
    uGuideTex: { value: guideTex },
    uDrawSize: { value: new Vector2(2, 2) },
    uViewToHead: { value: new Matrix3() },
    uWorldToHead: { value: new Matrix3() },
    uHeadToWorld: { value: new Matrix3() },
    uLocalToFrame: { value: new Matrix3() },
    uWorldToFrame: { value: new Matrix3() },
    uIndirectTex: { value: null },
    uIndirectMin: { value: new Vector3() },
    uIndirectSize: { value: new Vector3(1, 1, 1) },
    uTransportMode: { value: transportMode ? transportModeId(transportMode) : 0 },
    uIndirectOn: { value: 0 },
    uSkullC: { value: new Vector3(...skullC) },
    uSkullR: { value: new Vector3(...skullR) },
    uOccPlus: { value: occPlus },
    uOccMinus: { value: occMinus },
    uOccPlusExcl: { value: occPlusExcl },
    uOccMinusExcl: { value: occMinusExcl },
    uDensityRaw: { value: occDensityRaw },
    uDensityProjectedRaw: { value: occDensityProjectedRaw },
    uProjected4On: { value: effectiveDirectMode === "projected4" ? 1 : 0 },
    uOdStepFraction: { value: SHARED_OD_STEP_FRACTION },
    uOccCell: { value: occ.cell },
    uDensityCell: { value: occ.densityCell },
    uDensitySize: { value: new Vector3(occ.densityNx * occ.densityCell, occ.densityNy * occ.densityCell, occ.densityNz * occ.densityCell) },
    uDensityMin: { value: new Vector3(...occ.densityMin) },
    uOccMin: { value: new Vector3(...occ.min) },
    uOccSize: {
      value: new Vector3(occ.nx * occ.cell, occ.ny * occ.cell, occ.nz * occ.cell),
    },
    uEnvMap: { value: null },
    uEnvCube: { value: null },
    uEnvMode: { value: 0 },
    uEnvIntensity: { value: 1 },
    uBodyCapsuleCount: { value: 0 },
    uBodyCapsuleA: { value: Array.from({ length: 6 }, () => new Vector4()) },
    uBodyCapsuleB: { value: Array.from({ length: 6 }, () => new Vector3()) },
  };

  const boundCenter = new Vector3(
    (data.boundsMin[0] + data.boundsMax[0]) / 2,
    (data.boundsMin[1] + data.boundsMax[1]) / 2,
    (data.boundsMin[2] + data.boundsMax[2]) / 2);
  const lodProjection = deriveStrandHairLodProjection(data);
  const boundRadius = lodProjection.boundingRadius;

  // A31: shared multiple-scattering field (advanced only). The DO solve runs
  // on the density grid baked by bakeHairOcclusion (5 mm shared convention,
  // world-metre deposits when a groom transform is supplied), coarsened to
  // the configured transport grid (10 mm default). Boundary radiance: HDRI env samples binned
  // onto DO axes in env mode; otherwise the scene lights traversed at bake
  // time (ambient/hemisphere per axis; directional/point/spot impulses
  // binned by direction from the groom centre, E/Omega_bin). The field is
  // cached by guide+material+lighting+transform key and rebuilt on rebake.
  let occIndirectTex: Data3DTexture | null = null;
  let transportCacheKeyCurrent: string | null = null;
  let transportLightingSignature = "";
  let transportTransformSignature = "";
  let indirectMinLocal: [number, number, number] = [0, 0, 0];
  let indirectSizeLocal: [number, number, number] = [1, 1, 1];
  const TRANSPORT_AXES_LOCAL: ReadonlyArray<readonly [number, number, number]> = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];
  // A34: frame-relative signatures. currentFrameSignature() is invariant
  // under rigid world motion of the groom (it encodes L2F only); the
  // boundary signature encodes the frame-binned boundary radiance itself,
  // i.e. illumination RELATIVE to the groom — rigid groom+light motion
  // preserves both, rotating illumination relative to the groom changes
  // the boundary signature and invalidates the cached field.
  const frameFromGroup = (): TransportFrame => transportFrameFromMatrix4(group.matrixWorld.elements);
  const currentFrameSignature = (): string => {
    group.updateWorldMatrix(true, false);
    return frameFromGroup().signature;
  };
  const boundarySignature = (boundary: readonly (readonly number[])[]): string =>
    `bnd:${boundary.map((ax) => ax.map((v) => v.toFixed(5)).join(",")).join(";")}`;
  const collectEnvBoundary = (): { boundary: [number, number, number][]; signature: string } => {
    const dirsW = advEnv?.sampleDirs as Float32Array;
    const weights = advEnv?.sampleWeightsRgb as Float32Array;
    group.updateWorldMatrix(true, false);
    const frame = frameFromGroup();
    const worldToFrame = new Matrix3();
    setMatrix3FromRowMajor(worldToFrame, transposeMat3RowMajor(frame.rotation));
    const frameDirs = new Float32Array(dirsW.length);
    const tmp = new Vector3();
    for (let s = 0; s < (advEnv?.envCount ?? 0); s++) {
      tmp.set(dirsW[s * 3] as number, dirsW[s * 3 + 1] as number, dirsW[s * 3 + 2] as number).applyMatrix3(worldToFrame);
      const l = tmp.length();
      if (l > 1e-9) tmp.divideScalar(l); else tmp.set(dirsW[s * 3] as number, dirsW[s * 3 + 1] as number, dirsW[s * 3 + 2] as number);
      frameDirs[s * 3] = tmp.x; frameDirs[s * 3 + 1] = tmp.y; frameDirs[s * 3 + 2] = tmp.z;
    }
    const boundary = binDirectionalSamplesToAxes(frameDirs, weights, advEnv?.envCount ?? 0);
    return {
      boundary,
      signature: `${boundarySignature(boundary)}:hdri:${advEnv?.envCount ?? 0}:${advEnv?.seed ?? 0}:${(advEnv?.totalLuminanceIntegral ?? 0).toFixed(6)}`,
    };
  };
  type LightLike = {
    isLight?: boolean; isAmbientLight?: boolean; isHemisphereLight?: boolean;
    isDirectionalLight?: boolean; isPointLight?: boolean; isSpotLight?: boolean;
    color?: Color; groundColor?: Color; intensity?: number;
    target?: Object3D; decay?: number; distance?: number; angle?: number; penumbra?: number;
  };
  const collectSceneBoundary = (): { boundary: [number, number, number][]; signature: string } => {
    const boundary: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    let sceneNode: Object3D | null = group;
    while (sceneNode && !(sceneNode as Scene).isScene) sceneNode = sceneNode.parent;
    if (!sceneNode) return { boundary, signature: "no-scene" };
    group.updateWorldMatrix(true, false);
    // A34: impulses are binned in the physical transport frame (R^T * world).
    const frame = frameFromGroup();
    const worldToFrame = new Matrix3();
    setMatrix3FromRowMajor(worldToFrame, transposeMat3RowMajor(frame.rotation));
    const frameToWorld = new Matrix3();
    setMatrix3FromRowMajor(frameToWorld, frame.rotation);
    const centreW = boundCenter.clone().applyMatrix4(group.matrixWorld);
    const omegaBin = (4 * Math.PI) / 6;
    const sig: string[] = [];
    const tmpA = new Vector3(), tmpB = new Vector3(), tmpC = new Vector3();
    const addImpulse = (wiWorld: Vector3, eRgb: readonly [number, number, number]): void => {
      tmpC.copy(wiWorld).applyMatrix3(worldToFrame);
      const l = tmpC.length();
      if (!(l > 1e-9)) return;
      tmpC.divideScalar(l);
      let bin = 0, best = -Infinity;
      for (let b = 0; b < 6; b++) {
        const a = TRANSPORT_AXES_LOCAL[b] as readonly [number, number, number];
        const d = tmpC.x * a[0] + tmpC.y * a[1] + tmpC.z * a[2];
        if (d > best) { best = d; bin = b; }
      }
      for (let c = 0; c < 3; c++) (boundary[bin] as number[])[c] = ((boundary[bin] as number[])[c] as number) + (eRgb[c] as number) / omegaBin;
    };
    const rgbOf = (col: Color, scale: number): [number, number, number] => [col.r * scale, col.g * scale, col.b * scale];
    sceneNode.traverse((o) => {
      const l = o as unknown as LightLike;
      if (l.isLight !== true || !l.color) return;
      const intensity = l.intensity ?? 1;
      if (l.isAmbientLight === true) {
        // Uniform field: radiance L = E/pi on every axis.
        for (const b of boundary) {
          const add = rgbOf(l.color, intensity / Math.PI);
          b[0] = (b[0] as number) + add[0]; b[1] = (b[1] as number) + add[1]; b[2] = (b[2] as number) + add[2];
        }
        sig.push(`ambient:${l.color.r.toFixed(4)},${l.color.g.toFixed(4)},${l.color.b.toFixed(4)}:${intensity.toFixed(4)}`);
      } else if (l.isHemisphereLight === true && l.groundColor) {
        const sky: [number, number, number] = [l.color.r, l.color.g, l.color.b];
        const ground: [number, number, number] = [l.groundColor.r, l.groundColor.g, l.groundColor.b];
        for (let b = 0; b < 6; b++) {
          const a = TRANSPORT_AXES_LOCAL[b] as readonly [number, number, number];
          tmpA.set(a[0], a[1], a[2]).applyMatrix3(frameToWorld).normalize();
          const rad = hemisphereRadianceForDirection({ sky, ground, intensity, wiWorld: [tmpA.x, tmpA.y, tmpA.z] });
          const bb = boundary[b] as [number, number, number];
          bb[0] = (bb[0] as number) + (rad[0] as number);
          bb[1] = (bb[1] as number) + (rad[1] as number);
          bb[2] = (bb[2] as number) + (rad[2] as number);
        }
        sig.push(`hemi:${sky.map((v) => v.toFixed(4)).join(",")}:${ground.map((v) => v.toFixed(4)).join(",")}:${intensity.toFixed(4)}`);
      } else if (l.isDirectionalLight === true || l.isPointLight === true || l.isSpotLight === true) {
        const pos = o.getWorldPosition(tmpA);
        let wiWorld: Vector3;
        let eScale = intensity;
        if (l.isDirectionalLight === true) {
          const tgt = l.target ? l.target.getWorldPosition(tmpB) : tmpB.set(0, 0, 0);
          wiWorld = tmpC.copy(pos).sub(tgt);
          if (wiWorld.lengthSq() < 1e-12) return;
          wiWorld.normalize();
        } else {
          wiWorld = tmpC.copy(pos).sub(centreW);
          const dist = Math.max(wiWorld.length(), 1e-3);
          wiWorld.normalize();
          const decay = l.decay ?? 2;
          let att = 1 / dist ** decay;
          const cutoff = l.distance ?? 0;
          if (cutoff > 0) att *= Math.min(Math.max(1 - (dist / cutoff) ** 4, 0), 1) ** 2;
          if (l.isSpotLight === true && l.target) {
            const tgt = l.target.getWorldPosition(tmpB);
            const spotDir = new Vector3().copy(tgt).sub(pos).normalize();
            const toCentre = new Vector3().copy(centreW).sub(pos).normalize();
            const cosA = spotDir.dot(toCentre);
            const angle = l.angle ?? Math.PI / 3;
            const penumbra = l.penumbra ?? 0;
            const cosOuter = Math.cos(angle), cosInner = Math.cos(angle * (1 - penumbra));
            att *= smoothstep01((cosA - cosOuter) / Math.max(cosInner - cosOuter, 1e-9));
          }
          eScale = intensity * att;
        }
        const wiSig = `${wiWorld.x.toFixed(3)},${wiWorld.y.toFixed(3)},${wiWorld.z.toFixed(3)}`;
        addImpulse(wiWorld.clone(), rgbOf(l.color, eScale));
        sig.push(`${l.isDirectionalLight ? "dir" : l.isSpotLight ? "spot" : "point"}:${l.color.r.toFixed(4)},${l.color.g.toFixed(4)},${l.color.b.toFixed(4)}:${eScale.toFixed(5)}:${wiSig}`);
      }
    });
    void sig;
    return { boundary, signature: boundarySignature(boundary) };
  };
  const collectBoundary = (): { boundary: [number, number, number][]; signature: string } =>
    advEnv?.sampleDirs && advEnv?.sampleWeightsRgb ? collectEnvBoundary() : collectSceneBoundary();
  const makeIndirectTexture = (values: Float32Array, nx: number, ny: number, nz: number): Data3DTexture => {
    const packed = new Float32Array(nx * ny * nz * 4);
    for (let i = 0; i < nx * ny * nz; i++) {
      packed[i * 4] = values[i * 3] as number;
      packed[i * 4 + 1] = values[i * 3 + 1] as number;
      packed[i * 4 + 2] = values[i * 3 + 2] as number;
      packed[i * 4 + 3] = 1;
    }
    const tex = new Data3DTexture(encodeHairOcclusionGrid(packed), nx, ny, nz);
    tex.format = RGBAFormat;
    tex.type = HAIR_OCCLUSION_TEXEL_TYPE;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.wrapS = ClampToEdgeWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.wrapR = ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  };
  type OccLike = ReturnType<typeof bakeHairOcclusion>;
  // A36: last density bake + boundary the production field was solved
  // from; setTransportVariant re-solves variants from exactly these
  // inputs (same density, same collector) in the same loaded scene.
  let lastTransportOcc: OccLike | null = null;
  let lastTransportBoundary: [number, number, number][] | null = null;
  let pinnedTransportVariant: TransportVariantSpec | null = null;
  let reapplyPinnedVariant: (() => void) | null = null;
  const solveTransportForOcc = (
    occLike: OccLike, boundary: [number, number, number][],
    mode: TransportReconstructionMode = configuredTransportMode,
    cellM: number = configuredTransportCellM,
    originShiftM: readonly [number, number, number] = mode === "phase8" ? configuredPhaseAnchorM : configuredTransportShiftM,
  ): {
    shared: SharedTransportField;
    indirectMeanOverride?: Float32Array | undefined;
    frame: TransportFrame;
    boundaryAxes: [number, number, number][];
  } => {
    // A34: the raw grid already lives in the physical transport frame
    // (5 mm frame cells); the shared solver regrids it conservatively
    // (single modes) or packs the eight phase solves (phase8, A37).
    const gridFrame = { min: [...occLike.densityMin] as [number, number, number], cell: occLike.densityCell, nx: occLike.densityNx, ny: occLike.densityNy, nz: occLike.densityNz };
    lastTransportOcc = occLike;
    lastTransportBoundary = boundary.map((ax) => [...ax] as [number, number, number]);
    const sharedField = solveSharedTransportField({
      densityKappa: occLike.densityRaw, grid: gridFrame, boundaryRadianceAxes: boundary,
      material: fibreMaterial as FibreMaterialRecord, transmissionOn: options.transmission !== false,
      orders: transportOrders, reconstructionMode: mode,
      cellM: mode === "phase8" ? undefined : cellM, originShiftM,
    });
    return { shared: sharedField, frame: occLike.transportFrame, boundaryAxes: boundary };
  };
  const applyTransportField = (
    result: ReturnType<typeof solveTransportForOcc>, key: string, lightingSignature: string, transformSignature: string,
    constantIndirectRgb: [number, number, number] | null = null,
  ): boolean => {
    const { shared: field } = result;
    const indirectMean = result.indirectMeanOverride ?? field.indirectMean;
    const coarseGrid = field.grid;
    const img = occIndirectTex?.image as { width: number; height: number; depth?: number; data: Uint16Array } | undefined;
    const dimsChanged = !occIndirectTex || !img || img.width !== coarseGrid.nx || img.height !== coarseGrid.ny || (img.depth ?? 0) !== coarseGrid.nz;
    if (dimsChanged) {
      const old = occIndirectTex;
      occIndirectTex = makeIndirectTexture(indirectMean, coarseGrid.nx, coarseGrid.ny, coarseGrid.nz);
      if (old) old.dispose();
    } else {
      const packed = new Float32Array(coarseGrid.nx * coarseGrid.ny * coarseGrid.nz * 4);
      for (let i = 0; i < coarseGrid.nx * coarseGrid.ny * coarseGrid.nz; i++) {
        packed[i * 4] = indirectMean[i * 3] as number;
        packed[i * 4 + 1] = indirectMean[i * 3 + 1] as number;
        packed[i * 4 + 2] = indirectMean[i * 3 + 2] as number;
        packed[i * 4 + 3] = 1;
      }
      (occIndirectTex as Data3DTexture).image.data = encodeHairOcclusionGrid(packed);
      (occIndirectTex as Data3DTexture).needsUpdate = true;
    }
    indirectMinLocal = [...coarseGrid.min] as [number, number, number];
    indirectSizeLocal = [coarseGrid.nx * coarseGrid.cell, coarseGrid.ny * coarseGrid.cell, coarseGrid.nz * coarseGrid.cell];
    transportCacheKeyCurrent = key;
    transportLightingSignature = lightingSignature;
    transportTransformSignature = transformSignature;
    diag.transportAlbedo = field.albedo;
    diag.transportEnergy = field.energy;
    diag.transportReconstructionMode = field.mode;
    if (field.mode !== "phase8") diag.transportOriginShiftM = [...field.originShiftM] as [number, number, number];
    diag.transportPhaseAnchorShiftM = [...field.originShiftM] as [number, number, number];
    diag.transportPhases = field.phases;
    diag.transportCacheKey = key;
    diag.transportBoundaryAxes = result.boundaryAxes.map((ax) => [...ax] as [number, number, number]);
    diag.transportFrame = {
      signature: result.frame.signature,
      singularValues: [...result.frame.singularValues] as [number, number, number],
      det: result.frame.det,
      originWorld: [...result.frame.originWorld] as [number, number, number],
      rotation: [...result.frame.rotation],
      localToFrame: [...result.frame.localToFrame],
    };
    diag.indirectGrid = { nx: coarseGrid.nx, ny: coarseGrid.ny, nz: coarseGrid.nz, cellM: coarseGrid.cell, min: [...coarseGrid.min] as [number, number, number] };
    diag.transportCellM = coarseGrid.cell;
    diag.transportConstantIndirectRgb = constantIndirectRgb ? [...constantIndirectRgb] as [number, number, number] : null;
    diag.transportRevision = (diag.transportRevision ?? 0) + 1;
    if (result.indirectMeanOverride) {
      let my = 0;
      const n = coarseGrid.nx * coarseGrid.ny * coarseGrid.nz;
      for (let i = 0; i < n; i++) my += 0.2126 * (indirectMean[i * 3] as number) + 0.7152 * (indirectMean[i * 3 + 1] as number) + 0.0722 * (indirectMean[i * 3 + 2] as number);
      diag.indirectMeanY = n > 0 ? my / n : 0;
    } else {
      diag.indirectMeanY = field.stats.indirectMeanY;
    }
    diag.indirectElapsedMs = field.stats.elapsedMs;
    (shared["uIndirectTex"] as IUniform).value = occIndirectTex;
    (shared["uIndirectMin"] as IUniform<Vector3>).value.set(...indirectMinLocal);
    (shared["uIndirectSize"] as IUniform<Vector3>).value.set(...indirectSizeLocal);
    (shared["uIndirectOn"] as IUniform<number>).value = 1;
    return dimsChanged;
  };
  // A38: direct-extinction cache identity (mode/order/frame/guide/revision).
  const directKeyFor = (
    dirsFrame: ReadonlyArray<readonly [number, number, number]> | undefined,
    frameSig: string, guideSha: string, rev: number,
  ): string | undefined => {
    if (effectiveDirectMode !== "projected4") return undefined;
    return directExtinctionCacheKey({
      mode: "projected4", dirsFrame: dirsFrame as [number, number, number][] | undefined,
      frameSignature: frameSig, guideSha1: guideSha, densityRevision: rev,
    });
  };
  diag.directExtinctionCacheKey = directKeyFor(occ.densityProjectedDirsFrame, occ.transportFrame.signature, diag.guideSha1, 0) ?? null;
  if (advancedMode && fibreMaterial && transportMode) {
    group.updateWorldMatrix(true, false);
    const { boundary, signature } = collectBoundary();
    const result = solveTransportForOcc(occ, boundary);
    const tSig = result.frame.signature;
    const key = transportFieldCacheKey({
      guideSha1: diag.guideSha1, materialHash: fibreMaterial.materialHash,
      lightingSignature: signature, transformSignature: tSig, frameSignature: tSig,
      orders: transportOrders, transmissionOn: options.transmission !== false,
      cellM: configuredTransportCellM, originShiftM: configuredTransportMode === "phase8" ? configuredPhaseAnchorM : configuredTransportShiftM,
      reconstructionMode: configuredTransportMode, phaseAnchorShiftM: configuredPhaseAnchorM,
      directExtinctionKey: directKeyFor(occ.densityProjectedDirsFrame, tSig, diag.guideSha1, 0),
    });
    diag.transportOriginShiftM = [...configuredTransportShiftM] as [number, number, number];
    applyTransportField(result, key, signature, tSig);
  }

  const slots: LodSlot[] = data.lods.map((lod) => {
    const strands = lod.strands;
    const np = lod.segments + 1;
    // One shared ribbon template; per-strand identity rides instanced attributes.
    const geometry = new InstancedBufferGeometry();
    const positions = new Float32Array(np * 2 * 3);
    for (let k = 0; k < np; k++) {
      positions[k * 6] = -1;
      positions[k * 6 + 1] = k;
      positions[k * 6 + 2] = 0;
      positions[k * 6 + 3] = 1;
      positions[k * 6 + 4] = k;
      positions[k * 6 + 5] = 0;
    }
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    const guideAttr = new Float32Array(strands * 3);
    const weightAttr = new Float32Array(strands * 2);
    const seedAttr = new Uint32Array(strands);
    const lenAttr = new Float32Array(strands);
    const widthAttr = new Float32Array(strands).fill(1);
    const rootAttr = new Float32Array(strands * 3);
    if (lod.source === 1) {
      for (let s = 0; s < strands; s++) {
        guideAttr[s * 3] = s;
        lenAttr[s] = 1;
        const root = s * data.pointsPerGuide * 4;
        rootAttr[s * 3] = data.guides[root] as number;
        rootAttr[s * 3 + 1] = data.guides[root + 1] as number;
        rootAttr[s * 3 + 2] = data.guides[root + 2] as number;
      }
    } else {
      for (let s = 0; s < strands; s++) {
        guideAttr[s * 3] = data.childG0[s] as number;
        guideAttr[s * 3 + 1] = data.childG1[s] as number;
        guideAttr[s * 3 + 2] = data.childG2[s] as number;
        weightAttr[s * 2] = data.childW0[s] as number;
        weightAttr[s * 2 + 1] = data.childW1[s] as number;
        seedAttr[s] = data.childSeed[s] as number;
        lenAttr[s] = (seedAttr[s] as number) / 2 ** 32 < hairlineDensity(data, s) ? data.childLengthScale[s] as number : 0.06;
        widthAttr[s] = data.childWidthScale?.[s] ?? 1;
        const root = childRoot(data, s);
        rootAttr[s * 3] = root[0];
        rootAttr[s * 3 + 1] = root[1];
        rootAttr[s * 3 + 2] = root[2];
      }
    }
    geometry.setAttribute("aGuide", new InstancedBufferAttribute(guideAttr, 3));
    geometry.setAttribute("aWeight", new InstancedBufferAttribute(weightAttr, 2));
    geometry.setAttribute("aSeed", new InstancedBufferAttribute(seedAttr, 1));
    geometry.setAttribute("aLen", new InstancedBufferAttribute(lenAttr, 1));
    geometry.setAttribute("aWidthScale", new InstancedBufferAttribute(widthAttr, 1));
    geometry.setAttribute("aRoot", new InstancedBufferAttribute(rootAttr, 3));
    const index = new Uint16Array(lod.segments * 6);
    let n = 0;
    for (let q = 0; q < lod.segments; q++) {
      const v0 = q * 2;
      const v1 = v0 + 1;
      const v2 = v0 + 2;
      const v3 = v0 + 3;
      index[n++] = v0;
      index[n++] = v1;
      index[n++] = v2;
      index[n++] = v2;
      index[n++] = v1;
      index[n++] = v3;
    }
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.instanceCount = strands;
    geometry.boundingSphere = new Sphere(boundCenter.clone(), boundRadius);

    const advUniforms: Record<string, IUniform> = {};
    if (advancedMode && fibreMaterial) {
      const cdfMinusPi = 1 / (1 + Math.exp(Math.PI / Math.max(fibreMaterial.azimuthalScale, 1e-4)));
      Object.assign(advUniforms, {
        uSigmaA: { value: new Vector3(...fibreMaterial.absorptionSigmaA) },
        uIor: { value: fibreMaterial.ior },
        uTiltRad: { value: fibreMaterial.cuticleTiltRad },
        uV0: { value: fibreMaterial.longitudinalVariance },
        uAzimuthalScale: { value: fibreMaterial.azimuthalScale },
        uNpTrimScale: { value: 1 / Math.max(1 - 2 * cdfMinusPi, 1e-12) },
        uTransmissionOn: { value: options.transmission === false ? 0 : 1 },
        uSelfShadowOn: { value: options.selfShadow === false ? 0 : 1 },
        // Matched-HDRI mode mirrors the harness visibility model (no skull
        // term); native clinic mode keeps the analytic skull soft shadow.
        uSkullOn: { value: advEnv ? 0 : 1 },
        uBodyVisOn: { value: advEnv ? 0 : 1 },
        uDebugLightPosW: { value: new Vector3(0, 3, 0) },
        uExtinctionK: { value: new Vector3(...fibreExtinctionPerCrossing(fibreMaterial.absorptionSigmaA, fibreMaterial.ior)) },
        uEnvModeAdv: { value: advEnv ? 1 : 0 },
        uEnvDirTex: { value: advEnv?.dirTex ?? null },
        uEnvWeightTex: { value: advEnv?.weightTex ?? null },
        uEnvCount: { value: advEnv?.envCount ?? 0 },
        uEnvTex: { value: advEnv?.envTex ?? null },
        uEnvTotalLum: { value: advEnv?.totalLuminanceIntegral ?? 1 },
        uLobeCount: { value: advEnv?.lobeCount ?? 0 },
        uRngSeed: { value: advEnv?.seed ?? 0 },
        uCdfMinusPi: { value: cdfMinusPi },
        uPhysicalWidthOnly: { value: physicalWidthOnly ? 1 : 0 },
        uLocalToFrame: { value: new Matrix3() },
        uWorldToFrame: { value: new Matrix3() },
        uOdStepFraction: { value: SHARED_OD_STEP_FRACTION },
        uClusterOdOn: { value: diag.clusterVisibility ? 1 : 0 },
        uClusterDirs: {
          value: [0, 1, 2, 3].map((i) => {
            const d = advEnv?.clusterDirs?.[Math.min(i, (advEnv.clusterDirs.length || 1) - 1)];
            return d ? new Vector3(...d).normalize() : new Vector3(0, 1, 0);
          }),
        },
        uDebugModeAdv: { value: 0 },
        uOccPlusExcl: { value: occPlusExcl },
        uOccMinusExcl: { value: occMinusExcl },
        uDensityRaw: { value: occDensityRaw },
        uDensityProjectedRaw: { value: occDensityProjectedRaw },
        uProjected4On: { value: effectiveDirectMode === "projected4" ? 1 : 0 },
        uIndirectTex: { value: occIndirectTex },
        uIndirectMin: { value: new Vector3(...indirectMinLocal) },
        uIndirectSize: { value: new Vector3(...indirectSizeLocal) },
        uTransportMode: { value: transportMode ? transportModeId(transportMode) : 0 },
        uIndirectOn: { value: occIndirectTex ? 1 : 0 },
        uOccCell: { value: occ.cell },
        uDensityCell: { value: occ.densityCell },
        uDensitySize: { value: new Vector3(occ.densityNx * occ.densityCell, occ.densityNy * occ.densityCell, occ.densityNz * occ.densityCell) },
        uDensityMin: { value: new Vector3(...occ.densityMin) },
      });
    }
    const uniforms: Record<string, IUniform> = Object.assign(
      UniformsUtils.merge([UniformsLib.lights, UniformsLib.fog]),
      shared,
      {
        uPoints: { value: data.pointsPerGuide },
        uSource: { value: lod.source },
        uSegments: { value: lod.segments },
        uClump: { value: data.clump },
        uFrizz: { value: data.frizz },
        uWidthRoot: { value: data.baseWidth * lod.widthScale },
        uWidthTip: { value: data.tipWidth },
        uAlbedo: { value: albedo },
        uSpecular: { value: options.specular ?? 1 },
      },
      advUniforms,
    );
    const material = new ShaderMaterial({
      uniforms,
      vertexShader: advancedMode ? advancedRenderVertex : renderVertex,
      fragmentShader: advancedMode ? advancedRenderFragment : renderFragment,
      glslVersion: GLSL3,
      lights: true,
      fog: true,
      alphaToCoverage: true,
      side: DoubleSide,
      defines: {
        ENVMAP_TYPE_CUBE_UV: "",
        CUBEUV_TEXEL_WIDTH: glslFloat(1 / 336),
        CUBEUV_TEXEL_HEIGHT: glslFloat(1 / 256),
        CUBEUV_MAX_MIP: "6.0",
      },
    });
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.frustumCulled = true;
    // Per-frame camera state: pixel-correct widths under WebXR stereo, and the
    // view-to-head rotation for this eye so head-local light terms stay exact.
    mesh.onBeforeRender = (renderer, _scene, camera) => {
      const vp = renderer.getCurrentViewport(sharedViewport);
      const size = uniforms["uDrawSize"]?.value as Vector2;
      size.set(Math.max(vp.z, 1), Math.max(vp.w, 1));
      if (camera) {
        viewToHead.copy(group.matrixWorld).invert().multiply(camera.matrixWorld);
        (uniforms["uViewToHead"]?.value as Matrix3).setFromMatrix4(viewToHead);
        if (advancedMode) {
          // World->groom rotation for directional OD/skull lookup as the head moves.
          (uniforms["uWorldToHead"]?.value as Matrix3).setFromMatrix4(worldToHead.copy(group.matrixWorld).invert());
          (uniforms["uHeadToWorld"]?.value as Matrix3)?.setFromMatrix4(group.matrixWorld);
          // A34: physical transport frame from the CURRENT groom matrix.
          // Under rigid head motion L2F is invariant (the baked frame grid
          // stays registered); scale/deformation changes L2F and is paired
          // with a density rebake on the 30-update beat.
          {
            const frameNow = transportFrameFromMatrix4(group.matrixWorld.elements);
            if (uniforms["uLocalToFrame"]?.value) setMatrix3FromRowMajor(uniforms["uLocalToFrame"].value as Matrix3, frameNow.localToFrame);
            if (uniforms["uWorldToFrame"]?.value) setMatrix3FromRowMajor(uniforms["uWorldToFrame"].value as Matrix3, transposeMat3RowMajor(frameNow.rotation));
          }
        }
      }
    };
    // During the shadow pass the draw size is the bound shadow map, so ribbons
    // stay at least one shadow texel wide; the main pass restores it above.
    mesh.onBeforeShadow = (renderer) => {
      const target = renderer.getRenderTarget();
      const size = uniforms["uDrawSize"]?.value as Vector2;
      if (target) size.set(Math.max(target.width, 1), Math.max(target.height, 1));
    };
    const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
    injectStrandDepth(depth, uniforms);
    mesh.customDepthMaterial = depth;
    const distance = new MeshDistanceMaterial();
    injectStrandDepth(distance, uniforms);
    mesh.customDistanceMaterial = distance;
    mesh.visible = false;
    group.add(mesh);
    return { mesh, material, uniforms, segments: lod.segments, physics: lod.physics, gravity: lod.gravity };
  });

  let scalp: Mesh | null = null;
  if (options.headTriangles) {
    scalp = buildScalp(data, albedo, options.headTriangles);
    if (scalp) group.add(scalp);
  }

  let active = -1;
  let manual: number | null = null;
  let simulationStarted = false;
  let textureIsRest = true;
  // A29 frozen snapshot state (see installFrozenGuides).
  let frozenGuidesActive = false;
  let frozenCapsules: Float32Array | null = null;
  let resolvedPassAcquired = false;
  let resolvedPassScene: Scene | null = null;
  let cachedGuideSha1 = diag.guideSha1;
  let cachedGuideSha1Revision = 0;
  const currentGuideSha1 = (): string => {
    if (cachedGuideSha1Revision !== diag.guideRevision) {
      cachedGuideSha1 = sha1HexSync(new Uint8Array(guideData.buffer, guideData.byteOffset, guideData.byteLength));
      cachedGuideSha1Revision = diag.guideRevision;
    }
    diag.guideSha1 = cachedGuideSha1;
    return cachedGuideSha1;
  };
  const motion = createStrandHairMotion(data, (positions) => {
    // A distance change may have switched motion off while this step was under way.
    if (disposed || frozenGuidesActive || (active >= 0 && !(slots[active] as LodSlot).physics)) return;
    guideData.set(positions);
    guideTex.needsUpdate = true;
    diag.guideRevision++;
    textureIsRest = false;
  });
  let disposed = false;
  const boundW = new Vector3();
  const camW = new Vector3();
  const viewToHead = new Matrix4();
  const worldToHead = new Matrix4();
  const tmpQ = new Quaternion();
  const tmpS = new Vector3();
  let simulationAccumulator = 0;
  let simulationFrame = 0;
  let simulationTier = -1;
  let updateCount = 0;

  // A27: rebake the advanced density grid from the CURRENT deformed guide
  // texture (throttled to every 30th update) so visibility follows settled /
  // flexed hair instead of sampling a stale rest volume at displaced points.
  // The inclusive legacy grids are untouched.
  function rebakeDensityFromGuides(): void {
    if (disposed) return;
    if (advancedMode && (!occPlusExcl || !occMinusExcl || !occDensityRaw)) return;
    // A29: deposit the raw grid at body-projected midpoints (frozen capsules
    // when frozen, else the live provider), matching the shader sample
    // positions and the harness canonical geometry.
    const rebakeCapsules = frozenGuidesActive && frozenCapsules ? frozenCapsules : options.bodyCapsules?.();
    // A31 S1: deposit world-metre lengths under the CURRENT groom transform
    // (frozen installs set group.matrix from the recorded groom matrix
    // before calling this; live poses read the updated matrixWorld).
    if (advancedMode) group.updateWorldMatrix(true, false);
    const rebakeT0 = performance.now();
    const fresh = bakeHairOcclusion(data, guideData,
      rebakeCapsules && rebakeCapsules.length >= 7
        ? { capsulesPacked: rebakeCapsules, enabled: (shared["uBodyProjection"] as IUniform<number>).value >= 0.5 }
        : undefined,
      advancedMode ? {
          groomMatrixWorld: group.matrixWorld.elements,
          ...(projectedDirsWorldForBake !== undefined ? { projectedClusterDirsWorld: projectedDirsWorldForBake } : {}),
        } : undefined);
    if (effectiveDirectMode === "projected4") {
      directBakeElapsedMs = performance.now() - rebakeT0;
      diag.directBakeElapsedMs = directBakeElapsedMs;
      if (fresh.densityProjectedRaw === undefined || fresh.densityProjectedRaw.length !== 4) {
        throw new Error("strand-hair: projected4 rebake produced no 4-field projected density — refusing stale scalar texture");
      }
    }
    if (advancedMode && occPlusExcl && occMinusExcl && occDensityRaw) {
      occPlusExcl.image.data = encodeHairOcclusionGrid(fresh.plusExcl);
      occPlusExcl.needsUpdate = true;
      occMinusExcl.image.data = encodeHairOcclusionGrid(fresh.minusExcl);
      occMinusExcl.needsUpdate = true;
      // A30: the raw grid bounds are the padded bbox of the CURRENT projected
      // drawn points, so its dimensions can differ from the creation bake
      // (rest vs deformed/frozen). Replacing only image.data under the old
      // texture dimensions scrambles the 3D upload — recreate the texture
      // and repoint every slot uniform (shared + per-slot adv uniforms).
      const img = occDensityRaw.image as { width: number; height: number; depth?: number; data: Uint16Array };
      if (img.width !== fresh.densityNx || img.height !== fresh.densityNy || (img.depth ?? 0) !== fresh.densityNz) {
        const oldTex = occDensityRaw;
        const tex = new Data3DTexture(encodeDensityRaw(fresh.densityRaw), fresh.densityNx, fresh.densityNy, fresh.densityNz);
        tex.format = RGBAFormat;
        tex.type = HAIR_OCCLUSION_TEXEL_TYPE;
        tex.minFilter = LinearFilter;
        tex.magFilter = LinearFilter;
        tex.wrapS = ClampToEdgeWrapping;
        tex.wrapT = ClampToEdgeWrapping;
        tex.wrapR = ClampToEdgeWrapping;
        tex.needsUpdate = true;
        occDensityRaw = tex;
        oldTex.dispose();
        (shared["uDensityRaw"] as IUniform).value = tex;
        for (const slot of slots) {
          const u = (slot.material as ShaderMaterial).uniforms;
          if (u["uDensityRaw"]) u["uDensityRaw"].value = tex;
          if (u["uDensitySize"]) (u["uDensitySize"].value as Vector3).set(fresh.densityNx * fresh.densityCell, fresh.densityNy * fresh.densityCell, fresh.densityNz * fresh.densityCell);
          if (u["uDensityMin"]) (u["uDensityMin"].value as Vector3).set(...fresh.densityMin);
        }
      } else {
        occDensityRaw.image.data = encodeDensityRaw(fresh.densityRaw);
        occDensityRaw.needsUpdate = true;
      }
      // A38: projected texture follows the same dims/repoint rules as scalar.
      if (effectiveDirectMode === "projected4") {
        const encodedProj = encodeDensityProjectedRaw(fresh.densityProjectedRaw as Float32Array[]);
        const pimg = occDensityProjectedRaw?.image as { width: number; height: number; depth?: number; data: Uint16Array } | undefined;
        if (!occDensityProjectedRaw || !pimg || pimg.width !== fresh.densityNx || pimg.height !== fresh.densityNy || (pimg.depth ?? 0) !== fresh.densityNz) {
          const oldPTex = occDensityProjectedRaw;
          const ptex = new Data3DTexture(encodedProj, fresh.densityNx, fresh.densityNy, fresh.densityNz);
          ptex.format = RGBAFormat;
          ptex.type = HAIR_OCCLUSION_TEXEL_TYPE;
          ptex.minFilter = LinearFilter;
          ptex.magFilter = LinearFilter;
          ptex.wrapS = ClampToEdgeWrapping;
          ptex.wrapT = ClampToEdgeWrapping;
          ptex.wrapR = ClampToEdgeWrapping;
          ptex.needsUpdate = true;
          occDensityProjectedRaw = ptex;
          if (oldPTex) oldPTex.dispose();
          (shared["uDensityProjectedRaw"] as IUniform).value = ptex;
          for (const slot of slots) {
            const u = (slot.material as ShaderMaterial).uniforms;
            if (u["uDensityProjectedRaw"]) u["uDensityProjectedRaw"].value = ptex;
            if (u["uProjected4On"]) u["uProjected4On"].value = 1;
          }
        } else {
          occDensityProjectedRaw.image.data = encodedProj;
          occDensityProjectedRaw.needsUpdate = true;
        }
      }
      (shared["uDensitySize"] as IUniform<Vector3>).value.set(fresh.densityNx * fresh.densityCell, fresh.densityNy * fresh.densityCell, fresh.densityNz * fresh.densityCell);
      (shared["uDensityMin"] as IUniform<Vector3>).value.set(...fresh.densityMin);
    } else {
      // A29: frozen install on a legacy hair rebuilds its (inclusive) grids
      // from the same bytes so no stale optical data survives the install.
      occPlus.image.data = encodeHairOcclusionGrid(fresh.plus);
      occPlus.needsUpdate = true;
      occMinus.image.data = encodeHairOcclusionGrid(fresh.minus);
      occMinus.needsUpdate = true;
    }
    diag.densityRevision = (diag.densityRevision ?? 0) + 1;
    diag.densityGuideRevision = diag.guideRevision;
    // A29 provenance: hash of the exact guide buffer this bake consumed.
    diag.densityGuideSha1 = currentGuideSha1();
    let wsum = 0;
    for (let i = 0; i < fresh.densityRaw.length; i++) wsum += fresh.densityRaw[i] as number;
    diag.densityIntegratedWeight = wsum * fresh.densityCell ** 3;
    diag.densityRawWeight = fresh.densityRawStats.rawWeight;
    diag.densityEscapedWeight = fresh.densityRawStats.escapedWeight;
    diag.densityChildrenDeposited = fresh.densityRawStats.childrenDeposited;
    diag.densityGrid = { nx: fresh.densityNx, ny: fresh.densityNy, nz: fresh.densityNz, cellM: fresh.densityCell, min: [...fresh.densityMin] as [number, number, number] };
    if (effectiveDirectMode === "projected4") {
      diag.directProjectedIntegralsM2 = fresh.densityProjectedStats?.map((s) => s.depositedWeight) ?? null;
      diag.directProjectedEscapedM2 = fresh.densityProjectedStats?.map((s) => s.escapedWeight) ?? null;
      diag.directClusterDirsWorld = fresh.densityProjectedDirsWorld !== undefined ? fresh.densityProjectedDirsWorld.map((d) => [...d] as [number, number, number]) : null;
      diag.directClusterDirsFrame = fresh.densityProjectedDirsFrame !== undefined ? fresh.densityProjectedDirsFrame.map((d) => [...d] as [number, number, number]) : null;
      diag.directExtinctionCacheKey = directKeyFor(fresh.densityProjectedDirsFrame, fresh.transportFrame.signature, diag.densityGuideSha1 ?? "", diag.densityRevision ?? 0) ?? null;
    }
    // A31: rebuild the DO indirect field iff guide/material/lighting/
    // transform changed (cache key); texture recreation repoints slots.
    if (advancedMode && fibreMaterial && transportMode) {
      group.updateWorldMatrix(true, false);
      const { boundary, signature } = collectBoundary();
      const tSig = fresh.transportFrame.signature;
      const key = transportFieldCacheKey({
        guideSha1: currentGuideSha1(), materialHash: fibreMaterial.materialHash,
        lightingSignature: signature, transformSignature: tSig, frameSignature: tSig,
        orders: transportOrders, transmissionOn: options.transmission !== false,
        cellM: configuredTransportCellM, originShiftM: configuredTransportMode === "phase8" ? configuredPhaseAnchorM : configuredTransportShiftM,
        reconstructionMode: configuredTransportMode, phaseAnchorShiftM: configuredPhaseAnchorM,
        directExtinctionKey: directKeyFor(fresh.densityProjectedDirsFrame, tSig, currentGuideSha1(), diag.densityRevision ?? 0),
      });
      if (pinnedTransportVariant && reapplyPinnedVariant) {
        // A36: a pinned capture variant survives rebakes (re-solved from
        // the fresh density by the variant path; revision increments).
        lastTransportOcc = fresh;
        reapplyPinnedVariant();
      } else if (key !== transportCacheKeyCurrent || !occIndirectTex) {
        const result = solveTransportForOcc(fresh, boundary);
        applyTransportField(result, key, signature, tSig);
        for (const slot of slots) {
          const u = (slot.material as ShaderMaterial).uniforms;
          if (u["uIndirectTex"]) u["uIndirectTex"].value = occIndirectTex;
          if (u["uIndirectMin"]) (u["uIndirectMin"].value as Vector3).set(...indirectMinLocal);
          if (u["uIndirectSize"]) (u["uIndirectSize"].value as Vector3).set(...indirectSizeLocal);
          if (u["uIndirectOn"]) u["uIndirectOn"].value = 1;
        }
      }
    }
  }

  function activate(index: number): void {
    active = index;
    for (let i = 0; i < slots.length; i++) {
      (slots[i] as LodSlot).mesh.visible = i === index;
    }
    const slot = slots[index] as LodSlot | undefined;
    diag.drawnChildCount = slot ? (slot.mesh.geometry as InstancedBufferGeometry).instanceCount : 0;
  }

  function bindEnvironment(material: ShaderMaterial, uniforms: Record<string, IUniform>): void {
    let node: Object3D | null = group;
    while (node && !(node as Scene).isScene) node = node.parent;
    const scene = node as Scene | null;
    const env = scene?.environment ?? null;
    const mode = uniforms["uEnvMode"] as IUniform<number>;
    const map = uniforms["uEnvMap"] as IUniform<Texture | null>;
    const cube = uniforms["uEnvCube"] as IUniform<Texture | null>;
    const intensity = uniforms["uEnvIntensity"] as IUniform<number>;
    if (!env?.isTexture) {
      if (mode.value !== 0) {
        mode.value = 0;
        map.value = null;
        cube.value = null;
      }
      return;
    }
    const next = env.mapping === CubeReflectionMapping ? 1
      : env.mapping === EquirectangularReflectionMapping ? 2
      : env.mapping === CubeUVReflectionMapping ? 3 : 0;
    // PMREM CubeUV atlases need three's envmap chunk defines; equirect and cube
    // textures are sampled directly. Anything else contributes nothing.
    if (next === 1) {
      mode.value = 1;
      cube.value = env;
      map.value = null;
    } else if (next === 2) {
      mode.value = 2;
      map.value = env;
      cube.value = null;
    } else if (next === 3) {
      mode.value = 3;
      map.value = env;
      cube.value = null;
      const image = env.image as { height?: number } | null | undefined;
      const height = image?.height ?? 256;
      const defines = material.defines as Record<string, string>;
      const maxMip = glslFloat(Math.log2(height) - 2);
      const texelH = glslFloat(1 / height);
      const texelW = glslFloat(1 / (3 * Math.max(2 ** (Math.log2(height) - 2), 112)));
      if (defines["CUBEUV_MAX_MIP"] !== maxMip || defines["CUBEUV_TEXEL_HEIGHT"] !== texelH ||
        defines["CUBEUV_TEXEL_WIDTH"] !== texelW) {
        defines["CUBEUV_MAX_MIP"] = maxMip;
        defines["CUBEUV_TEXEL_HEIGHT"] = texelH;
        defines["CUBEUV_TEXEL_WIDTH"] = texelW;
        material.needsUpdate = true;
      }
    } else if (mode.value !== 0) {
      mode.value = 0;
      map.value = null;
      cube.value = null;
    }
    intensity.value = scene?.environmentIntensity ?? 1;
  }

  // A36: controlled secondary-field variants on the CURRENT density.
  // Synchronous: solve -> apply -> repoint every slot uniform, then
  // return the revision capture consumers poll for (stale variants fail
  // closed in the capture scripts). `null`/empty restores production.
  const applyTransportVariant = (variant: TransportVariantSpec | null): TransportVariantResult => {
    if (disposed) throw new Error("strand-hair: setTransportVariant on a disposed hair — refusing");
    if (!advancedMode || !fibreMaterial || !transportMode) {
      throw new Error("strand-hair: setTransportVariant needs advanced mode with a fibre material — refusing");
    }
    if (!lastTransportOcc) throw new Error("strand-hair: setTransportVariant before any density bake — refusing");
    const spec: TransportVariantSpec = variant ?? {};
    // A37 mode resolution: explicit mode wins; else cellM derives
    // single5/single10 (A36 calls); else the configured mode.
    const mode: TransportReconstructionMode = spec.reconstructionMode !== undefined
      ? parseTransportReconstructionMode(spec.reconstructionMode)
      : (spec.cellM !== undefined
        ? (Math.abs(spec.cellM - 0.005) < 1e-12 ? "single5" : "single10")
        : configuredTransportMode);
    if (mode === "phase8" && spec.cellM !== undefined && Math.abs(spec.cellM - TRANSPORT_CELL_M) > 1e-12) {
      throw new Error(`strand-hair: transport variant mode phase8 refuses cellM ${spec.cellM} (phases are 10 mm)`);
    }
    const cellM = mode === "phase8" ? TRANSPORT_CELL_M
      : (spec.cellM ?? (mode === "single5" ? 0.005 : mode === "single10" ? TRANSPORT_CELL_M : configuredTransportCellM));
    if (!Number.isFinite(cellM) || !(cellM > 0)) {
      throw new Error(`strand-hair: transport variant cellM ${String(spec.cellM)} refused (need finite > 0)`);
    }
    if (mode === "single10" && Math.abs(cellM - TRANSPORT_CELL_M) > 1e-12) {
      throw new Error(`strand-hair: transport variant mode single10 refuses cellM ${cellM} — refusing a misnamed grid`);
    }
    if (mode === "single5" && Math.abs(cellM - 0.005) > 1e-12) {
      throw new Error(`strand-hair: transport variant mode single5 refuses cellM ${cellM} — refusing a misnamed grid`);
    }
    if (spec.phaseAnchorShiftM !== undefined && mode !== "phase8") {
      throw new Error("strand-hair: transport variant phaseAnchorShiftM is only valid with phase8 — refusing an ambiguous anchor");
    }
    const anchorRaw = mode === "phase8"
      ? (spec.phaseAnchorShiftM ?? spec.originShiftM ?? configuredPhaseAnchorM)
      : configuredPhaseAnchorM;
    const anchor: [number, number, number] = [anchorRaw[0] ?? 0, anchorRaw[1] ?? 0, anchorRaw[2] ?? 0];
    const shift: [number, number, number] = mode === "phase8"
      ? [...anchor] as [number, number, number]
      : [
        spec.originShiftM?.[0] ?? configuredTransportShiftM[0],
        spec.originShiftM?.[1] ?? configuredTransportShiftM[1],
        spec.originShiftM?.[2] ?? configuredTransportShiftM[2],
      ];
    for (let a = 0; a < 3; a++) {
      if (!Number.isFinite(shift[a] as number)) {
        throw new Error(`strand-hair: transport variant originShiftM[${a}] refused (need finite)`);
      }
    }
    let boundary: [number, number, number][];
    if (spec.boundaryRadianceAxes !== undefined) {
      if (spec.boundaryRadianceAxes.length !== 6) {
        throw new Error(`strand-hair: transport variant boundary needs exactly 6 axes, got ${spec.boundaryRadianceAxes.length} — refusing`);
      }
      boundary = spec.boundaryRadianceAxes.map((ax, d) => {
        if (ax.length !== 3) throw new Error(`strand-hair: transport variant boundary[${d}] needs 3 channels — refusing`);
        for (let c = 0; c < 3; c++) {
          const v = ax[c] as number;
          if (!Number.isFinite(v) || v < 0) throw new Error(`strand-hair: transport variant boundary[${d}][${c}] invalid — refusing`);
        }
        return [ax[0] as number, ax[1] as number, ax[2] as number] as [number, number, number];
      });
    } else {
      if (!lastTransportBoundary) throw new Error("strand-hair: setTransportVariant with no prior boundary — refusing");
      boundary = lastTransportBoundary.map((ax) => [...ax] as [number, number, number]);
    }
    let constantRgb: [number, number, number] | null = null;
    if (spec.constantIndirectRgb !== undefined) {
      if (spec.constantIndirectRgb.length !== 3) throw new Error("strand-hair: constantIndirectRgb needs 3 channels — refusing");
      for (let c = 0; c < 3; c++) {
        const v = spec.constantIndirectRgb[c] as number;
        if (!Number.isFinite(v) || v < 0) throw new Error(`strand-hair: constantIndirectRgb[${c}] refused (need finite >= 0)`);
      }
      constantRgb = [spec.constantIndirectRgb[0] as number, spec.constantIndirectRgb[1] as number, spec.constantIndirectRgb[2] as number];
    }
    const result = solveTransportForOcc(lastTransportOcc, boundary, mode, cellM, shift);
    if (spec.constantFromField === true && constantRgb === null) {
      // Capture-only constant control: mean over nonzero-density cells
      // of the just-solved field(s), computed by the shared solver.
      const cm = result.shared.constantIndirectRgbFromField;
      if (!cm) throw new Error("strand-hair: constantFromField over an empty density field — refusing");
      constantRgb = [...cm] as [number, number, number];
    }
    let override: Float32Array | undefined;
    if (constantRgb !== null) {
      override = new Float32Array(result.shared.indirectMean.length);
      for (let i = 0; i < override.length; i += 3) {
        override[i] = constantRgb[0]; override[i + 1] = constantRgb[1]; override[i + 2] = constantRgb[2];
      }
    }
    group.updateWorldMatrix(true, false);
    const tSig = result.frame.signature;
    const lightingSignature = boundarySignature(boundary);
    const key = transportFieldCacheKey({
      guideSha1: currentGuideSha1(), materialHash: fibreMaterial.materialHash,
      lightingSignature, transformSignature: tSig, frameSignature: tSig,
      orders: transportOrders, transmissionOn: options.transmission !== false,
      cellM, originShiftM: shift, reconstructionMode: mode, phaseAnchorShiftM: anchor,
      constantIndirectRgb: constantRgb ?? undefined,
      directExtinctionKey: directKeyFor(lastTransportOcc.densityProjectedDirsFrame, tSig, currentGuideSha1(), diag.densityRevision ?? 0),
    });
    applyTransportField(override ? { ...result, indirectMeanOverride: override } : result, key, lightingSignature, tSig, constantRgb);
    for (const slot of slots) {
      const u = (slot.material as ShaderMaterial).uniforms;
      if (u["uIndirectTex"]) u["uIndirectTex"].value = occIndirectTex;
      if (u["uIndirectMin"]) (u["uIndirectMin"].value as Vector3).set(...indirectMinLocal);
      if (u["uIndirectSize"]) (u["uIndirectSize"].value as Vector3).set(...indirectSizeLocal);
      if (u["uIndirectOn"]) u["uIndirectOn"].value = 1;
    }
    const isProduction = variant === null
      && mode === configuredTransportMode
      && cellM === configuredTransportCellM
      && shift.every((v, a) => v === (mode === "phase8" ? configuredPhaseAnchorM[a] : configuredTransportShiftM[a]))
      && constantRgb === null
      && spec.boundaryRadianceAxes === undefined;
    pinnedTransportVariant = isProduction ? null : {
      ...spec, reconstructionMode: mode, cellM, originShiftM: shift,
      phaseAnchorShiftM: mode === "phase8" ? [...anchor] as [number, number, number] : undefined,
      boundaryRadianceAxes: boundary,
    };
    return {
      revision: diag.transportRevision,
      cacheKey: key,
      cellM: result.shared.grid.cell,
      originShiftM: [...shift] as [number, number, number],
      reconstructionMode: mode,
      phaseAnchorShiftM: [...anchor] as [number, number, number],
      phases: result.shared.phases,
      constantIndirectRgb: constantRgb,
      grid: {
        nx: result.shared.grid.nx, ny: result.shared.grid.ny, nz: result.shared.grid.nz,
        cellM: result.shared.grid.cell, min: [...result.shared.grid.min] as [number, number, number],
      },
      energy: result.shared.energy,
      elapsedMs: result.shared.stats.elapsedMs,
    };
  };
  reapplyPinnedVariant = () => {
    if (pinnedTransportVariant) applyTransportVariant(pinnedTransportVariant);
  };

  const api: StrandHair = {
    object: group,
    update(camera, renderer, dt, time) {
      group.updateWorldMatrix(true, false);
      camW.setFromMatrixPosition(camera.matrixWorld);
      group.matrixWorld.decompose(boundW, tmpQ, tmpS);
      const worldScale = (tmpS.x + tmpS.y + tmpS.z) / 3 || 1;
      let want = manual ?? active;
      if (manual === null) {
        boundW.copy(boundCenter).applyMatrix4(group.matrixWorld);
        const distance = camW.distanceTo(boundW);
        const projectionY = camera.projectionMatrix.elements[5] as number;
        const verticalFovRadians = projectionY > 0 ? 2 * Math.atan(1 / projectionY) : Math.PI / 3;
        renderer.getDrawingBufferSize(selectorDrawSize);
        const viewportHeightPx = Math.max(selectorDrawSize.y, 1);
        const thresholdsM = lodProjection.switchDiameterPx.map((switchDiameterPx) =>
          distanceForProjectedPx(
            boundRadius * worldScale,
            switchDiameterPx,
            verticalFovRadians,
            viewportHeightPx,
          ));
        want = selectLodTier(distance, thresholdsM, active);
      }
      if (advancedMode) want = 0;
      if (want < 0) want = 0;
      if (want >= slots.length) want = slots.length - 1;
      const slot = slots[want] as LodSlot;
      if (want !== active) {
        activate(want);
      }
      const simLod = strandHairSimLod(want, data);
      const nowActive = physicsAllowed && slot.physics && simLod !== null;
      const capsules = frozenGuidesActive && frozenCapsules ? frozenCapsules : options.bodyCapsules?.();
      const capsuleCount = Math.min(Math.floor((capsules?.length ?? 0) / 7), 6);
      (shared["uBodyCapsuleCount"] as IUniform<number>).value = capsuleCount;
      const capsuleA = (shared["uBodyCapsuleA"] as IUniform<Vector4[]>).value;
      const capsuleB = (shared["uBodyCapsuleB"] as IUniform<Vector3[]>).value;
      for (let i = 0; i < capsuleCount; i++) {
        const offset = i * 7;
        (capsuleA[i] as Vector4).set(
          capsules?.[offset] as number, capsules?.[offset + 1] as number,
          capsules?.[offset + 2] as number, capsules?.[offset + 6] as number,
        );
        (capsuleB[i] as Vector3).set(
          capsules?.[offset + 3] as number, capsules?.[offset + 4] as number, capsules?.[offset + 5] as number,
        );
      }
      if (frozenGuidesActive) {
        // A29: an installed frozen snapshot owns the guides/capsules/density.
        // Simulation, skin-binding and rest-restore must not replace any part
        // of it (the A28 texture-only injection left stale density behind).
        simulationAccumulator = 0;
        simulationFrame = 0;
        simulationTier = -1;
        simulationStarted = false;
        textureIsRest = false;
      } else if (nowActive) {
        const tierChanged = simulationTier !== want;
        const priorTier = simulationTier;
        if (tierChanged) {
          simulationFrame = 0;
          simulationTier = want;
        }
        simulationAccumulator += dt;
        const cadence = simLod.cadence;
        // Deterministic capture steps every update: the cadence counter counts
        // update calls, so render-call grouping must not decide sim grouping.
        if (tierChanged || cadence === 1 || options.deterministicCapture || ++simulationFrame >= cadence) {
          const stepLod = tierChanged && priorTier >= 0
            ? strandHairSimLod(priorTier, data) ?? simLod : simLod;
          // Re-entering simulation restarts from the gravity-held rest shape the texture already shows.
          motion.step(
            group.matrixWorld,
            simulationAccumulator,
            time,
            slot.gravity,
            !simulationStarted,
            stepLod.substepHz,
            capsules,
          );
          simulationAccumulator = 0;
          simulationFrame = 0;
          simulationStarted = true;
        }
      } else {
        simulationAccumulator = 0;
        simulationFrame = 0;
        simulationTier = -1;
        simulationStarted = false;
        if (skinBinding) {
          // Always recomputed from the immutable rest guides: no accumulation.
          if (skinBinding.apply(guideData, sim.restHeadLocal)) {
            guideTex.needsUpdate = true;
            diag.guideRevision++;
          }
          textureIsRest = false;
        } else if (!textureIsRest) {
          guideData.set(sim.restHeadLocal);
          guideTex.needsUpdate = true;
          diag.guideRevision++;
          textureIsRest = true;
        }
      }
      updateCount++;
      // A29: a frozen snapshot rebakes immediately (never waits for the
      // 30-update throttle); live simulation keeps the A27 throttle.
      if (advancedMode && diag.guideRevision !== diag.densityGuideRevision && (frozenGuidesActive || updateCount % 30 === 0)) {
        rebakeDensityFromGuides();
      }
      // A31: lighting/transform-only changes (no guide revision) must also
      // invalidate the indirect field — checked on the same 30-update beat.
      if (advancedMode && transportMode && occIndirectTex && updateCount % 30 === 0) {
        group.updateWorldMatrix(true, false);
        const { signature } = collectBoundary();
        if (signature !== transportLightingSignature || currentFrameSignature() !== transportTransformSignature) {
          rebakeDensityFromGuides();
        }
      }
      // Advanced native ignores scene.environment (the clinic hemisphere/key
      // adapter already represents the room; PMREM CubeUV must not be read as
      // raw equirect). Matched-HDRI mode uses its own raw-equirect samples.
      if (!advancedMode) bindEnvironment(slot.material, slot.uniforms);
      // A28/A29: acquire the shared resolved pass once per scene (refcounted;
      // released in dispose). Patching renderer.render mid-frame is safe:
      // it takes effect next frame.
      if (resolvedSampling && !disposed) {
        let root: Object3D = group;
        while (root.parent) root = root.parent;
        if ((root as Scene).isScene) {
          const sceneRoot = root as Scene;
          if (!resolvedPassAcquired || resolvedPassScene !== sceneRoot) {
            if (resolvedPassAcquired && resolvedPassScene) releaseResolvedHairPass(resolvedPassScene);
            acquireResolvedHairPass(sceneRoot, renderer, resolvedScale);
            resolvedPassAcquired = true;
            resolvedPassScene = sceneRoot;
          }
          diag.resolvedFrame = resolvedHairPassInfo(sceneRoot);
        }
      }
    },
    setLod(lod) {
      if (lod === "auto") {
        manual = advancedMode ? 0 : null;
        if (advancedMode) activate(0);
        return;
      }
      if (!Number.isInteger(lod) || lod < 0 || lod >= slots.length) {
        throw new Error(`strand-hair: lod ${lod} out of range`);
      }
      // A26: advanced mode forces full-detail strands throughout the assessment.
      manual = advancedMode ? 0 : lod;
      activate(advancedMode ? 0 : lod);
    },
    installFrozenGuides(input: FrozenGuideInstall): FrozenGuideInstallResult {
      if (disposed) throw new Error("strand-hair: installFrozenGuides on a disposed hair — refusing");
      const guides = input.guides;
      if (!(guides instanceof Float32Array) || guides.length !== guideData.length) {
        throw new Error(`strand-hair: frozen guides length ${guides?.length} != guide texture ${guideData.length} — refusing`);
      }
      for (let i = 0; i < guides.length; i++) {
        if (!Number.isFinite(guides[i] as number)) {
          throw new Error(`strand-hair: frozen guides[${i}] is non-finite — refusing`);
        }
      }
      let capsulesCopy: Float32Array | null = null;
      if (input.capsulesPacked !== undefined) {
        const packed = input.capsulesPacked;
        if (packed.length % 7 !== 0 || packed.length > 42) {
          throw new Error(`strand-hair: frozen capsulesPacked length ${packed.length} is not 7-per-capsule (max 6) — refusing`);
        }
        for (let i = 0; i < packed.length; i++) {
          if (!Number.isFinite(packed[i] as number)) throw new Error(`strand-hair: frozen capsulesPacked[${i}] is non-finite — refusing`);
        }
        capsulesCopy = Float32Array.from(packed as ArrayLike<number>);
      }
      let groomWorld: Matrix4 | null = null;
      if (input.groomMatrixWorld !== undefined) {
        const m = input.groomMatrixWorld;
        if (m.length !== 16) throw new Error(`strand-hair: frozen groomMatrixWorld needs 16 numbers, got ${m.length} — refusing`);
        for (let i = 0; i < 16; i++) {
          if (!Number.isFinite(m[i] as number)) throw new Error(`strand-hair: frozen groomMatrixWorld[${i}] is non-finite — refusing`);
        }
        groomWorld = new Matrix4().fromArray(m as ArrayLike<number>);
      }
      let projectionValue: number | null = null;
      if (input.bodyProjection !== undefined) {
        const p = input.bodyProjection === true ? 1 : input.bodyProjection === false ? 0 : (input.bodyProjection as number);
        if (p !== 0 && p !== 1) throw new Error(`strand-hair: frozen bodyProjection ${String(input.bodyProjection)} refused (need 0 or 1)`);
        projectionValue = p;
      }
      const sha1 = sha1HexSync(new Uint8Array(guides.buffer, guides.byteOffset, guides.byteLength));
      if (input.expectedSha1 !== undefined && sha1 !== input.expectedSha1) {
        throw new Error(`strand-hair: frozen guides sha1 ${sha1} != expected ${input.expectedSha1} — refusing`);
      }
      // All validation passed before any mutation: install atomically.
      if (groomWorld) {
        group.updateWorldMatrix(true, false);
        if (group.parent) {
          const parentWorld = new Matrix4().copy(group.parent.matrixWorld);
          group.matrix.copy(parentWorld.invert().multiply(groomWorld));
        } else {
          group.matrix.copy(groomWorld);
        }
        group.matrixAutoUpdate = false;
        group.updateMatrixWorld(true);
      }
      if (projectionValue !== null) {
        (shared["uBodyProjection"] as IUniform<number>).value = projectionValue;
      }
      guideData.set(guides);
      guideTex.needsUpdate = true;
      diag.guideRevision++;
      textureIsRest = false;
      frozenGuidesActive = true;
      if (capsulesCopy) frozenCapsules = capsulesCopy;
      diag.frozenGuides = true;
      diag.frozenGuideSha1 = sha1;
      cachedGuideSha1 = sha1;
      cachedGuideSha1Revision = diag.guideRevision;
      diag.guideSha1 = sha1;
      // Rebuild the advanced visibility textures NOW from these exact bytes
      // (the A28 clinic replay injected the texture and left density stale).
      rebakeDensityFromGuides();
      return {
        sha1,
        densityGuideSha1: diag.densityGuideSha1,
        guideRevision: diag.guideRevision,
        densityRevision: diag.densityRevision,
      };
    },
    clearFrozenGuides() {
      frozenGuidesActive = false;
      frozenCapsules = null;
      diag.frozenGuides = false;
      diag.frozenGuideSha1 = null;
      textureIsRest = false;
    },
    setTransportVariant(variant: TransportVariantSpec | null): TransportVariantResult {
      return applyTransportVariant(variant);
    },
    diagnostics() {
      currentGuideSha1();
      return { ...diag, pigment: diag.pigment ? { ...diag.pigment } : null, opticalDepthGrid: { ...diag.opticalDepthGrid }, densityGrid: { ...diag.densityGrid, min: [...diag.densityGrid.min] as [number, number, number] } };
    },
    dispose() {
      disposed = true;
      // A29: release this actor's claim on the shared resolved pass; the
      // final holder restores ordinary rendering (see resolved-hair-pass).
      if (resolvedPassAcquired && resolvedPassScene) {
        releaseResolvedHairPass(resolvedPassScene);
        resolvedPassAcquired = false;
        resolvedPassScene = null;
      }
      motion.dispose();
      for (const slot of slots) {
        slot.mesh.customDepthMaterial?.dispose();
        slot.mesh.customDistanceMaterial?.dispose();
        slot.mesh.geometry.dispose();
        slot.material.dispose();
      }
      scalp?.geometry.dispose();
      if (scalp) (scalp.material as Material).dispose();
      guideTex.dispose();
      occPlus.dispose();
      occMinus.dispose();
      occPlusExcl?.dispose();
      occMinusExcl?.dispose();
      occDensityRaw?.dispose();
      occDensityProjectedRaw?.dispose();
      occIndirectTex?.dispose();
      group.clear();
    },
  };
  // A29: capture/replay consumers reach the live handle (installFrozenGuides)
  // through the strand group, next to the diagnostics record set at creation.
  (group.userData as Record<string, unknown>)["strandHairApi"] = api;
  activate(0);
  return api;
}

const sharedViewport = new Vector4();
const selectorDrawSize = new Vector2();

// The depth/distance materials share the strand reconstruction so hair casts
// real shadows with at least one shadow texel of width.
function injectStrandDepth(
  material: MeshDepthMaterial | MeshDistanceMaterial,
  uniforms: Record<string, IUniform>,
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `${strandGLSL}\n${ribbonGLSL}\nvarying float vStrandCoverage;\nvarying float vStrandCoverageThreshold;\n${shader.vertexShader
      .replace("#include <begin_vertex>", "vec3 transformed = hairStrandPoint(position.y / uSegments);")
      .replace("#include <project_vertex>", /* glsl */ `
vec3 strandP = transformed;
vec3 strandPA = hairStrandPoint(max(position.y - 1.0, 0.0) / uSegments);
vec3 strandPB = hairStrandPoint(min(position.y + 1.0, uSegments) / uSegments);
float strandCoverage;
vec4 strandClip = hairRibbonClip(strandP, strandPA, strandPB, position.y / uSegments, strandCoverage);
uint strandCoverageSeed = aSeed ^ (uint(gl_InstanceID) * 747796405u) ^ 0xA511E9B3u;
vStrandCoverage = strandCoverage;
vStrandCoverageThreshold = hairRand(strandCoverageSeed, 19u);
vec4 mvPosition = modelViewMatrix * vec4(strandP, 1.0);
gl_Position = strandClip;
`)}`;
    shader.fragmentShader = `varying float vStrandCoverage;\nvarying float vStrandCoverageThreshold;\n${shader.fragmentShader
      .replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
if (vStrandCoverageThreshold >= vStrandCoverage) discard;`)}`;
  };
  material.customProgramCacheKey = () => "strand-hair-depth";
}
