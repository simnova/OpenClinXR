// A35 S3 native-clinic crown attribution fixture (CPU, diagnostic only).
// Replicates production collectSceneBoundary (strand-hair.ts) from the frozen
// A34 clinic lights.json and validates it against the production boundary
// axes recorded in bench.json. Then, on the nurse runtime frame density,
// exchanges ONE secondary-field component at a time in solver-input space:
//  V0 production (10mm same-origin coarsening, frame binning, trilinear sample)
//  V1 orientation (boundary binned in WORLD axes, used as frame axes)
//  V2 phase (coarse grid origin shifted +half cell on all axes)
//  V3 spacing 5mm (no coarsening) and 20mm
//  V4 sampling (nearest-cell; and trilinear at +half-cell offset position)
//  V5 collector centre (point-light centre at crown point instead of bounds centre)
// Crown points = canonical nurse points projecting into the clinic crown box
// (x540:700, y327:423 at 1280x1000) via the bench.json camera matrices.
// For each variant: indirect luminance row profile over the crown box with
// P95 signed row diffs + bin-8 amplitude (same estimators as a34-measure).
// Coupling note: in production code orientation/phase/spacing/binnning all
// enter through coarsenKappaField + collectSceneBoundary + the shader uvw;
// they cannot be exchanged independently without touching LOCKed paths, so
// they are exchanged here in solver-input space (documented coupling).
// Usage: tsx a35-crown-attribution.mts <store> <r27> <r34clinicDir> <outJson> <root>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const CLINIC34 = process.argv[4] ?? path.join(STORE, "r34/clinic-nurse-a34final");
const OUT = process.argv[5] ?? path.join(STORE, "r35/crown-attribution.json");
const ROOT = process.argv[6] ?? process.cwd();
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const canMod: any = await import(dist("parity/parity-canonical.js"));
const frameMod: any = await import(dist("strand-hair/hair-transport-frame.js"));
const msMod: any = await import(dist("strand-hair/hair-multiple-scattering.js"));
const strandMod: any = await import(dist("strand-hair/strand-hair.js"));
const { parseStrandHair, childPointDrawn, bakeHairOcclusion, projectPointOutOfCapsules } = fileMod;
const { parseCanonicalHair } = canMod;
const { transportFrameFromMatrix4, transformWorldPointToFrame, applyMat3RowMajor, transposeMat3RowMajor } = frameMod;
const { coarsenKappaField, solveMultipleScattering, sampleTransportMeanAt, TRANSPORT_CELL_M } = msMod;
const { hemisphereRadianceForDirection } = strandMod;

type V3 = [number, number, number];
const norm3 = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

const bench = JSON.parse(readFileSync(path.join(CLINIC34, "bench.json"), "utf8"))[0];
const diag = bench.diagnostics;
const prodBoundary: number[][] = diag.transportBoundaryAxes;
const albedo: [number, number, number] = diag.transportAlbedo;
const lightsJson = JSON.parse(readFileSync(path.join(CLINIC34, "lights.json"), "utf8"));
const lights: any[] = lightsJson.lights;

const groomPath = path.join(STORE, "r20/new-N/hair.cxrhair");
const data = parseStrandHair(readFileSync(groomPath).buffer);
const frozenDir = path.join(DIR27, "clinic-nurse-advanced");
const bin = readFileSync(path.join(frozenDir, "guides-clinic.bin"));
const frozen = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
const clinic = JSON.parse(readFileSync(path.join(frozenDir, "guides-clinic.json"), "utf8"));
const packed: number[] = clinic.capsulesInfo.packed;
const projection = clinic.capsulesInfo.bodyProjection === 1;
const groomM: number[] = clinic.capsulesInfo.groomMatrixWorld;
const frame = transportFrameFromMatrix4(groomM);
const occ = bakeHairOcclusion(data, frozen, projection ? { capsulesPacked: packed, enabled: true } : undefined, { groomMatrixWorld: groomM });
const fineGrid = { min: [...occ.densityMin] as V3, cell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz };
const kappaFine: Float32Array = occ.densityRaw;

// Production boundCenter (local bounds midpoint) -> world via groom matrix.
const bMin = data.boundsMin as number[], bMax = data.boundsMax as number[];
const boundCenterLocal: V3 = [(bMin[0]! + bMax[0]!) / 2, (bMin[1]! + bMax[1]!) / 2, (bMin[2]! + bMax[2]!) / 2];
const applyM4 = (e: number[], p: V3): V3 => [
  e[0]! * p[0] + e[4]! * p[1] + e[8]! * p[2] + e[12]!,
  e[1]! * p[0] + e[5]! * p[1] + e[9]! * p[2] + e[13]!,
  e[2]! * p[0] + e[6]! * p[1] + e[10]! * p[2] + e[14]!,
];
const centreW: V3 = applyM4(groomM, boundCenterLocal);
const crownWorldApprox: V3 = applyM4(groomM, [boundCenterLocal[0]!, boundCenterLocal[1]! + 0.08, boundCenterLocal[2]!]);

const AXES: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
// lights.json (live-clinic dump) does not record groundColor; the frozen
// station rig is station-interior-lighting.ts (sky 0xf4f0e8, intensity 2.5).
const stationSrc = readFileSync(path.join(ROOT, "packages/openclinxr/xr-station/src/station-interior-lighting.ts"), "utf8");
const hemiMatch = stationSrc.match(/new HemisphereLight\(0xf4f0e8,\s*0x([0-9a-fA-F]{6}),\s*2\.5\)/);
if (!hemiMatch) throw new Error("station hemisphere record not found — refusing (cannot replicate collector)");
const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const groundHex = hemiMatch[1]!;
const hemiGroundLinear: V3 = [0, 2, 4].map((i) => srgbToLinear(parseInt(groundHex.slice(i, i + 2), 16) / 255)) as V3;
console.log("hemisphere ground hex", groundHex, "linear", hemiGroundLinear);
// Collector replication (collectSceneBoundary semantics, lights.json records).
function collectBoundary(orientation: "frame" | "world", centre: V3): { boundary: [number, number, number][]; perLight: Record<string, unknown>[] } {
  const boundary: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const omegaBin = (4 * Math.PI) / 6;
  const toFrame = (w: V3): V3 => orientation === "frame" ? applyMat3RowMajor(transposeMat3RowMajor(frame.rotation), w) : w;
  const perLight: Record<string, unknown>[] = [];
  const addImpulse = (wiW: V3, eRgb: V3, rec: Record<string, unknown>): void => {
    const f = norm3(toFrame(wiW) as V3);
    let bin = 0, best = -Infinity;
    for (let b = 0; b < 6; b++) { const d = f[0] * AXES[b]![0] + f[1] * AXES[b]![1] + f[2] * AXES[b]![2]; if (d > best) { best = d; bin = b; } }
    for (let c = 0; c < 3; c++) boundary[bin]![c] = boundary[bin]![c]! + eRgb[c]! / omegaBin;
    perLight.push({ ...rec, bin, wiWorld: wiW.map((x) => +x.toFixed(4)), wiFrame: f.map((x) => +x.toFixed(4)), eRgb: eRgb.map((x) => +x.toFixed(5)) });
  };
  for (const l of lights) {
    const intensity: number = l.intensity ?? 1;
    const color: V3 = l.color ?? [1, 1, 1];
    if (l.type === "AmbientLight") {
      for (const b of boundary) for (let c = 0; c < 3; c++) b[c] = b[c]! + (color[c]! * intensity) / Math.PI;
      perLight.push({ type: l.type, name: l.name, note: "uniform all axes" });
    } else if (l.type === "HemisphereLight") {
      // lights.json dump omits groundColor; recover from station source (sky 0xf4f0e8).
      const ground: V3 = l.groundColor ?? hemiGroundLinear;
      let totalY = 0;
      for (let b = 0; b < 6; b++) {
        const axW = applyMat3RowMajor(frame.rotation, AXES[b]!);
        const rad = hemisphereRadianceForDirection({ sky: color, ground, intensity, wiWorld: norm3(axW as V3) });
        for (let c = 0; c < 3; c++) boundary[b]![c] = boundary[b]![c]! + rad[c]!;
        totalY += rad[1]!;
      }
      perLight.push({ type: l.type, name: l.name, perAxisLuminanceSum: +totalY.toFixed(4), note: "per-axis radiance added directly (no omegaBin division)" });
    } else if (l.type === "DirectionalLight" || l.type === "PointLight" || l.type === "SpotLight") {
      const pos: V3 = l.worldPosition;
      let wiW: V3, eScale = intensity;
      if (l.type === "DirectionalLight") {
        const tgt: V3 = l.targetPosition ?? [0, 0, 0];
        wiW = norm3([pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2]]);
      } else {
        wiW = [pos[0] - centre[0], pos[1] - centre[1], pos[2] - centre[2]];
        const dist = Math.max(Math.hypot(wiW[0], wiW[1], wiW[2]), 1e-3);
        wiW = norm3(wiW as V3);
        const decay = l.decay ?? 2;
        let att = 1 / dist ** decay;
        const cutoff = l.distance ?? 0;
        if (cutoff > 0) att *= Math.min(Math.max(1 - (dist / cutoff) ** 4, 0), 1) ** 2;
        eScale = intensity * att;
        perLight.push({ type: l.type, name: l.name, centreUsed: centre.map((x) => +x.toFixed(3)), distToCentre: +dist.toFixed(4), attenuation: +att.toFixed(5), eScale: +eScale.toFixed(5) });
      }
      addImpulse(wiW, [color[0] * eScale, color[1] * eScale, color[2] * eScale], { type: l.type, name: l.name, intensity });
    }
  }
  return { boundary, perLight };
}

const collFrame = collectBoundary("frame", centreW);
let bndMaxDiff = 0;
for (let b = 0; b < 6; b++) for (let c = 0; c < 3; c++) bndMaxDiff = Math.max(bndMaxDiff, Math.abs(collFrame.boundary[b]![c]! - prodBoundary[b]![c]!));
console.log("collector replication max abs diff vs production bench boundary:", bndMaxDiff);
const collWorld = collectBoundary("world", centreW);
const collCrownCentre = collectBoundary("frame", crownWorldApprox);

// Crown points via bench camera (column-major cam_matrixWorld + projection).
const camM: number[] = bench.cam_matrixWorld;
const projM: number[] = bench.cam_projection;
const hair = parseCanonicalHair(readFileSync(path.join(DIR27, "canonical-clinic-nurse-a27.bin")).buffer);
const nPts = hair.childCount * hair.pointsPerChild;
const crownPtsFrame: V3[] = [];
const crownPtsWorld: V3[] = [];
const crownRow: number[] = [];
const inv = (e: number[]): ((p: V3) => V3) => (p: V3): V3 => {
  // world -> view via inverse of camM (rigid): R^T (p - t), R = columns of camM.
  const rel: V3 = [p[0] - e[12]!, p[1] - e[13]!, p[2] - e[14]!];
  return [
    e[0]! * rel[0] + e[1]! * rel[1] + e[2]! * rel[2],
    e[4]! * rel[0] + e[5]! * rel[1] + e[6]! * rel[2],
    e[8]! * rel[0] + e[9]! * rel[1] + e[10]! * rel[2],
  ];
};
const toView = inv(camM);
for (let i = 0; i < nPts; i++) {
  const b = i * 5;
  const pw: V3 = [hair.records[b]!, hair.records[b + 1]!, hair.records[b + 2]!];
  const v = toView(pw);
  if (!(v[2] < 0)) continue;
  const cx = projM[0]! * v[0], cy = projM[5]! * v[1], cw = projM[11]! * v[2] + projM[15]!;
  // three clip: x_c = m[0] x_v (row), w_c = -z_v for perspective with m[11]=-1,m[15]=0 layout varies;
  // use bench landmarks calibration instead: direct NDC from projM columns:
  const clipX = projM[0]! * v[0] + projM[4]! * v[1] + projM[8]! * v[2] + projM[12]!;
  const clipY = projM[1]! * v[0] + projM[5]! * v[1] + projM[9]! * v[2] + projM[13]!;
  const clipW = projM[3]! * v[0] + projM[7]! * v[1] + projM[11]! * v[2] + projM[15]!;
  void cx; void cy; void cw;
  if (!(clipW > 0)) continue;
  const px = (clipX / clipW * 0.5 + 0.5) * 1280;
  const py = (0.5 - clipY / clipW * 0.5) * 1000;
  if (px >= 540 && px < 700 && py >= 327 && py < 423) {
    crownPtsFrame.push(transformWorldPointToFrame(frame, pw) as V3);
    crownPtsWorld.push(pw);
    crownRow.push(Math.floor(py));
  }
}
console.log("crown canonical points in box:", crownPtsFrame.length);
if (crownPtsFrame.length < 100) throw new Error("too few crown points — camera projection mismatch, refusing");

// Coarsening with origin phase shift (centre-assignment averaging, mirrors coarsenKappaField).
function coarsenOffset(kappa: Float32Array, grid: any, targetCell: number, offset: V3): { kappa: Float32Array; grid: any } {
  const min: V3 = [grid.min[0] + offset[0], grid.min[1] + offset[1], grid.min[2] + offset[2]];
  const size: V3 = [grid.nx * grid.cell, grid.ny * grid.cell, grid.nz * grid.cell];
  const nx = Math.max(1, Math.ceil((size[0] - offset[0]) / targetCell));
  const ny = Math.max(1, Math.ceil((size[1] - offset[1]) / targetCell));
  const nz = Math.max(1, Math.ceil((size[2] - offset[2]) / targetCell));
  const out = new Float32Array(nx * ny * nz);
  const vf = grid.cell ** 3, vc = targetCell ** 3;
  for (let z = 0; z < grid.nz; z++) for (let y = 0; y < grid.ny; y++) for (let x = 0; x < grid.nx; x++) {
    const idx = (z * grid.ny + y) * grid.nx + x;
    const k = kappa[idx]!;
    if (!(k > 0)) continue;
    const cx = grid.min[0] + (x + 0.5) * grid.cell, cy = grid.min[1] + (y + 0.5) * grid.cell, cz = grid.min[2] + (z + 0.5) * grid.cell;
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((cx - min[0]) / targetCell)));
    const iy = Math.min(ny - 1, Math.max(0, Math.floor((cy - min[1]) / targetCell)));
    const iz = Math.min(nz - 1, Math.max(0, Math.floor((cz - min[2]) / targetCell)));
    const oi = (iz * ny + iy) * nx + ix;
    out[oi] = out[oi]! + (k * vf) / vc;
  }
  return { kappa: out, grid: { min, cell: targetCell, nx, ny, nz } };
}

const nearestSample = (field: any, values: Float32Array, pos: V3): V3 => {
  const g = field.grid;
  const ix = Math.floor((pos[0] - g.min[0]) / g.cell), iy = Math.floor((pos[1] - g.min[1]) / g.cell), iz = Math.floor((pos[2] - g.min[2]) / g.cell);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= g.nx || iy >= g.ny || iz >= g.nz) return [0, 0, 0];
  const idx = ((iz * g.ny + iy) * g.nx + ix) * 3;
  return [values[idx]!, values[idx + 1]!, values[idx + 2]!];
};

function profileStats(field: any, sampler: (pos: V3) => V3, pts: V3[] = crownPtsFrame): Record<string, unknown> {
  const rowSum = new Float64Array(96), rowN = new Float64Array(96);
  let meanY = 0;
  for (let i = 0; i < pts.length; i++) {
    const rgb = sampler(pts[i]!);
    const y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    const r = Math.min(95, Math.max(0, crownRow[i]! - 327));
    rowSum[r] += y; rowN[r] += 1; meanY += y;
  }
  meanY /= Math.max(1, pts.length);
  const rows: number[] = [];
  for (let r = 0; r < 96; r++) rows.push(rowN[r] > 0 ? rowSum[r]! / rowN[r]! : meanY);
  const d: number[] = [];
  for (let r = 0; r < 95; r++) d.push(rows[r + 1]! - rows[r]!);
  const absSorted = [...d].map(Math.abs).sort((x, y) => x - y);
  const p95 = absSorted[Math.min(94, Math.ceil(0.95 * 95) - 1)]!;
  // DFT bin 8 amplitude + worst 6..20px period (bins 5..16)
  let worst = { bin: 0, amp: 0 };
  let bin8 = 0;
  for (let k = 5; k <= 16; k++) {
    let re = 0, im = 0;
    for (let n = 0; n < 95; n++) { const ph = (-2 * Math.PI * k * n) / 95; re += d[n]! * Math.cos(ph); im += d[n]! * Math.sin(ph); }
    const amp = (2 * Math.hypot(re, im)) / 95;
    if (k === 8) bin8 = amp;
    if (amp > worst.amp) worst = { bin: k, amp };
  }
  return {
    nPoints: pts.length, meanIndirectY: meanY,
    rowDiffP95: p95, rowDiffP95RelMean: p95 / Math.max(meanY, 1e-12),
    bin8Amplitude: bin8, bin8RelMean: bin8 / Math.max(meanY, 1e-12),
    worstPeriod: { bin: worst.bin, periodPx: 95 / worst.bin, amplitude: worst.amp },
    rowProfile96: rows.map((x) => +x.toFixed(6)),
  };
}

function solveVariant(label: string, coarse: { kappa: Float32Array; grid: any }, boundary: [number, number, number][], samplerKind: string): Record<string, unknown> {
  const field = solveMultipleScattering({
    densityKappa: coarse.kappa, grid: coarse.grid, boundaryRadianceAxes: boundary,
    albedo, orders: 12,
  });
  const sampler = samplerKind === "nearest"
    ? (pos: V3): V3 => nearestSample(field, field.indirectMean, pos)
    : samplerKind === "offsetY"
      ? (pos: V3): V3 => sampleTransportMeanAt(field, field.indirectMean, [pos[0], pos[1] + coarse.grid.cell / 2, pos[2]])
      : (pos: V3): V3 => sampleTransportMeanAt(field, field.indirectMean, pos);
  const stats = profileStats(field, sampler);
  return {
    label, grid: coarse.grid, sampler: samplerKind, ...stats,
    energy: field.energy, indirectMeanY: field.stats.indirectMeanY,
  };
}

const coarse10 = coarsenKappaField(kappaFine, fineGrid as any, TRANSPORT_CELL_M);
const variants: Record<string, unknown> = {};
variants.V0_production = solveVariant("V0 production (10mm, frame binning, trilinear)", coarse10, collFrame.boundary, "trilinear");
variants.V1_orientationWorldBinning = solveVariant("V1 boundary binned in world axes used as frame", coarse10, collWorld.boundary, "trilinear");
const shifted = coarsenOffset(kappaFine, fineGrid, TRANSPORT_CELL_M, [0.005, 0.005, 0.005]);
variants.V2_phaseHalfCell = solveVariant("V2 coarse origin +5mm phase shift", shifted, collFrame.boundary, "trilinear");
const coarse5 = coarsenKappaField(kappaFine, fineGrid as any, 0.005);
variants.V3a_spacing5mm = solveVariant("V3a 5mm (no coarsening)", coarse5, collFrame.boundary, "trilinear");
const coarse20 = coarsenKappaField(kappaFine, fineGrid as any, 0.02);
variants.V3b_spacing20mm = solveVariant("V3b 20mm coarsening", coarse20, collFrame.boundary, "trilinear");
variants.V4a_samplingNearest = solveVariant("V4a nearest-cell sampling", coarse10, collFrame.boundary, "nearest");
variants.V4b_samplingOffsetHalfCellY = solveVariant("V4b trilinear at +half-cell Y offset", coarse10, collFrame.boundary, "offsetY");
variants.V5_collectorCentreAtCrown = solveVariant("V5 collector point centre at crown (not bounds centre)", coarse10, collCrownCentre.boundary, "trilinear");

// V1b coupled orientation control (A33-style): world-axis density grid +
// world-binned boundary, sampled at canonical world crown points. Orientation,
// grid axes and binning cannot be exchanged independently in production code.
{
  const odMod2: any = await import(dist("strand-hair/hair-optical-depth.js"));
  const { buildConservativeDensity } = odMod2;
  const canPts = new Float32Array(nPts * 3);
  const canDiam = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const b = i * 5;
    canPts[i * 3] = hair.records[b]!; canPts[i * 3 + 1] = hair.records[b + 1]!; canPts[i * 3 + 2] = hair.records[b + 2]!;
    canDiam[i] = 2 * (hair.records[b + 3] as number);
  }
  const worldFine = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: canPts, diameters: canDiam, cellM: 0.005 });
  const vol = worldFine.grid.cell ** 3;
  const kappaW = new Float32Array(worldFine.values.length);
  for (let i = 0; i < kappaW.length; i++) kappaW[i] = worldFine.values[i]! / vol;
  const coarseW = coarsenKappaField(kappaW, worldFine.grid, TRANSPORT_CELL_M);
  const fieldW = solveMultipleScattering({
    densityKappa: coarseW.kappa, grid: coarseW.grid, boundaryRadianceAxes: collWorld.boundary,
    albedo, orders: 12,
  });
  const statsW = profileStats(fieldW, (pos: V3): V3 => sampleTransportMeanAt(fieldW, fieldW.indirectMean, pos), crownPtsWorld);
  variants.V1b_worldGridCoupled = {
    label: "V1b coupled world-axis grid + world binning (A33-style control)",
    grid: coarseW.grid, sampler: "trilinear(world points)", ...statsW,
    energy: fieldW.energy, indirectMeanY: fieldW.stats.indirectMeanY,
  };
}

const result = {
  method: "CPU diagnostic exchanges in solver-input space (see header coupling note); production code unchanged",
  collectorReplication: {
    maxAbsDiffVsProductionBenchBoundary: bndMaxDiff,
    productionBoundary: prodBoundary,
    replicatedBoundary: collFrame.boundary,
    centreW, boundCenterLocal,
    perLight: collFrame.perLight,
    lightCountNaiveTraverse: lights.length,
    note: "lights.json is the naive scene.traverse dump (same traversal collectSceneBoundary uses); effective-light audit (ancestor visibility + camera layers) is in the A35 clinic A32 export, read by a35-measure lightAudit; frozen A32 scenes had 9 effective lights.",
  },
  crownPoints: crownPtsFrame.length,
  variants,
};
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
for (const [k, v] of Object.entries(variants)) {
  const s = v as any;
  console.log(k, "meanY", s.meanIndirectY.toFixed(4), "P95rel", s.rowDiffP95RelMean.toFixed(4),
    "bin8rel", s.bin8RelMean.toFixed(4), "worstPeriodPx", s.worstPeriod.periodPx.toFixed(1));
}
console.log("WROTE", OUT);
