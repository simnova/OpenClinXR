/**
 * A24 S3: opt-in capture-only advanced three.js hair mode over the frozen
 * canonical children (parity-canonical.ts). The shipped strand mesh is
 * hidden; this module draws camera-facing ribbons at PHYSICAL fibre width
 * (no minimum-width clamp, no coverage alpha) with the shared A24 fibre
 * material (fibre-material.ts in hair-light) and a Chiang et al. 2016
 * single-fibre response (fibre-scattering.ts in hair-light, mirrored in GLSL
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
 * from the shared sigmaA (fibre-material.ts in hair-light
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

import { binDirectionalSamplesToAxes, coarsenKappaField, DEFAULT_TRANSPORT_ORDERS, MULTIPLE_SCATTERING_GLSL, parseTransportMode, singleScatteringAlbedo, solveMultipleScattering, TRANSPORT_CELL_M, type TransportMode, transportModeId } from "@xr-scene-lib/hair-build";
import {
  brightestFromLuminance,
  buildEnvDirectionSamples,
  FIBRE_GLSL_COMMON,
  type FibreMaterialRecord,
  fibreExtinctionPerCrossing,
  hdrLuminanceHalfRgba,
  hdrRgbHalfRgba,
  keyLightFromLuminance,
  resolveFibreMaterial,
  sha256Hex,
  validateFibreMaterialRecord,
} from "@xr-scene-lib/hair-light";
import type { AdvancedHairReadback, AdvancedHairSpec } from "@xr-scene-lib/render-parity";
import {createAdvancedHairMaterial, keyLightFromHdr, 
  parseCanonicalHair,resolveDrawSizePx 
} from "@xr-scene-lib/render-parity";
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
  type Object3D,
  PlaneGeometry,
  RepeatWrapping,
  RGBAFormat,
  type Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  type WebGLRenderer,
} from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";

export type { AdvancedHairReadback, AdvancedHairSpec };

import {
  buildConservativeDensity,
  type DensityGridSpec,
  identityTransportFrame,
  integrateOpticalDepth,
  SHARED_OD_GLSL,
  SHARED_OD_STEP_FRACTION,
  type TransportFrame,
  transformWorldDirToFrame,
  transformWorldPointToFrame,
  transportFrameFromMatrix4,
  transposeMat3RowMajor,
} from "@openclinxr/xr-strand-hair";
import { Data3DTexture, DataUtils, HalfFloatType } from "three";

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
  // pad 1, midpoint deposition), coarsened to the 10 mm DO grid. Boundary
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
  const densityField = buildConservativeDensity({
    childCount: hair.childCount, pointsPerChild: hair.pointsPerChild,
    points: canPointsFrame, diameters: canDiameters, cellM: 0.005,
  });
  const kappaFineCellVol = densityField.grid.cell ** 3;
  const kappaFine = new Float32Array(densityField.values.length);
  for (let i = 0; i < kappaFine.length; i++) kappaFine[i] = (densityField.values[i] as number) / kappaFineCellVol;
  const coarseKappa = coarsenKappaField(kappaFine, densityField.grid, TRANSPORT_CELL_M);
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
  const transportField = solveMultipleScattering({
    densityKappa: coarseKappa.kappa, grid: coarseKappa.grid,
    boundaryRadianceAxes: boundaryAxes,
    albedo: singleScatteringAlbedo(fibreMaterial, { transmissionOn: spec.transmission !== false }),
    orders: transportOrders,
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
    for (const dir of clusterDirsFrame) {
      let mn = Infinity, mx = -Infinity, sum = 0, n = 0;
      for (let c = 0; c < hair.childCount; c += 20) {
        for (let j = 0; j < hair.pointsPerChild; j++) {
          const idx = c * hair.pointsPerChild + j;
          const r = integrateOpticalDepth({
            kappa: kappaFine, grid: densityField.grid,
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
