// A36 S3: clinic source accounting on the production transport solver.
// Replicates collectSceneBoundary per-light (frame binning, groom bounds
// centre for point attenuation) from the A36 live effective-light export,
// verifies the summed boundary against the production bench boundary, then
// solves the shared DO transport (a) combined, (b) per single light, on the
// C0 10 mm grid and the C1 5 mm grid, plus (c) the eight 10 mm phase-shifted
// grids (combined light) for the phase-averaging decision rule. Fields are
// written as raw float32 binaries for the python rendered-fragment sampler.
//
// Usage: tsx a36-source-accounting.mts <store> <r27Dir> <clinicDir> <outJson> <repoRoot>
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const CLINIC = process.argv[4] ?? path.join(STORE, "r36/clinic-nurse-a36");
const OUT = process.argv[5] ?? path.join(path.dirname(CLINIC), "source-accounting-a36.json");
const ROOT = process.argv[6] ?? process.cwd();
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const frameMod: any = await import(dist("strand-hair/hair-transport-frame.js"));
const msMod: any = await import(dist("strand-hair/hair-multiple-scattering.js"));
const strandMod: any = await import(dist("strand-hair/strand-hair.js"));
const { parseStrandHair, bakeHairOcclusion } = fileMod;
const { transportFrameFromMatrix4, applyMat3RowMajor, transposeMat3RowMajor } = frameMod;
const { regridKappaField, solveMultipleScattering } = msMod;
const { hemisphereRadianceForDirection } = strandMod;

type V3 = [number, number, number];
const norm3 = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

let prodDiag: any;
const benchA36Path = path.join(CLINIC, "bench-a36.json");
if (existsSync(benchA36Path)) {
  prodDiag = JSON.parse(readFileSync(benchA36Path, "utf8")).variants.c0.diagnostics;
} else {
  // Fallback while the A36 capture is still running: the A35 production
  // clinic bench carries the identical collector boundary + albedo
  // (same frozen scene/lights/material).
  const a35bench = JSON.parse(readFileSync(path.join(STORE, "r35/clinic-nurse-a35final/bench.json"), "utf8"));
  prodDiag = a35bench[0].diagnostics;
}
const prodBoundary: number[][] = prodDiag.transportBoundaryAxes;
const albedo: [number, number, number] = prodDiag.transportAlbedo;
const lightsExport = JSON.parse(readFileSync(path.join(CLINIC, "lights-effective.json"), "utf8"));
const lights: any[] = lightsExport.effective;
if (!lights.length) throw new Error("no effective lights in export — refusing");

const groomPath = path.join(STORE, "r20/new-N/hair.cxrhair");
const data = parseStrandHair(readFileSync(groomPath).buffer);
const frozenDir = path.join(DIR27, "clinic-nurse-advanced");
const bin = readFileSync(path.join(frozenDir, "guides-clinic.bin"));
const frozen = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
const clinic = JSON.parse(readFileSync(path.join(frozenDir, "guides-clinic.json"), "utf8"));
const groomM: number[] = clinic.capsulesInfo.groomMatrixWorld;
const frame = transportFrameFromMatrix4(groomM);
const occ = bakeHairOcclusion(data, frozen,
  clinic.capsulesInfo.bodyProjection === 1 ? { capsulesPacked: clinic.capsulesInfo.packed, enabled: true } : undefined,
  { groomMatrixWorld: groomM });
const fineGrid = { min: [...occ.densityMin] as V3, cell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz };
const kappaFine: Float32Array = occ.densityRaw;

const bMin = data.boundsMin as number[], bMax = data.boundsMax as number[];
const boundCenterLocal: V3 = [(bMin[0]! + bMax[0]!) / 2, (bMin[1]! + bMax[1]!) / 2, (bMin[2]! + bMax[2]!) / 2];
const applyM4 = (e: number[], p: V3): V3 => [
  e[0]! * p[0] + e[4]! * p[1] + e[8]! * p[2] + e[12]!,
  e[1]! * p[0] + e[5]! * p[1] + e[9]! * p[2] + e[13]!,
  e[2]! * p[0] + e[6]! * p[1] + e[10]! * p[2] + e[14]!,
];
const centreW: V3 = applyM4(groomM, boundCenterLocal);

const AXES: V3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const OMEGA_BIN = (4 * Math.PI) / 6;
const smoothstep01 = (x: number): number => { const t = Math.min(Math.max(x, 0), 1); return t * t * (3 - 2 * t); };

// Per-light boundary contributions (production collectSceneBoundary semantics).
function perLightBoundary(): { id: string; boundary: [number, number, number][]; rec: Record<string, unknown> }[] {
  const toFrame = (w: V3): V3 => applyMat3RowMajor(transposeMat3RowMajor(frame.rotation), w) as V3;
  const out: { id: string; boundary: [number, number, number][]; rec: Record<string, unknown> }[] = [];
  lights.forEach((l, idx) => {
    const boundary: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const id = `L${idx}:${l.type}:${l.name || l.path || "unnamed"}`;
    const rec: Record<string, unknown> = {
      index: idx, id, type: l.type, name: l.name || "", path: l.path, intensity: l.intensity,
      color: l.color ?? null, hex: l.hex ?? null, worldPosition: l.worldPosition ?? null,
      targetWorldPosition: l.targetWorldPosition ?? null, ancestorVisible: l.ancestorVisible,
      layersTestCamera: l.layersTestCamera, distance: l.distance ?? null, decay: l.decay ?? null,
      groundColor: l.groundColor ?? null, groundHex: l.groundHex ?? null,
    };
    const intensity: number = l.intensity ?? 1;
    const color: V3 = l.color ?? [1, 1, 1];
    if (l.type === "AmbientLight") {
      for (const b of boundary) for (let c = 0; c < 3; c++) b[c] = b[c]! + (color[c]! * intensity) / Math.PI;
      rec.kind = "ambient-uniform-all-axes";
    } else if (l.type === "HemisphereLight") {
      const ground: V3 = l.groundColor ?? [0, 0, 0];
      for (let b = 0; b < 6; b++) {
        const axW = applyMat3RowMajor(frame.rotation, AXES[b]!) as V3;
        const rad = hemisphereRadianceForDirection({ sky: color, ground, intensity, wiWorld: norm3(axW) });
        for (let c = 0; c < 3; c++) boundary[b]![c] = boundary[b]![c]! + rad[c]!;
      }
      rec.kind = "hemisphere-per-axis";
      rec.sky = color; rec.ground = ground;
    } else if (l.type === "DirectionalLight" || l.type === "PointLight" || l.type === "SpotLight") {
      const pos: V3 = l.worldPosition;
      let wiW: V3, eScale = intensity;
      if (l.type === "DirectionalLight") {
        const tgt: V3 = l.targetWorldPosition ?? [0, 0, 0];
        wiW = norm3([pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2]]);
        rec.kind = "directional-impulse";
      } else {
        const rel: V3 = [pos[0] - centreW[0], pos[1] - centreW[1], pos[2] - centreW[2]];
        const dist = Math.max(Math.hypot(rel[0], rel[1], rel[2]), 1e-3);
        wiW = norm3(rel);
        const decay = l.decay ?? 2;
        let att = 1 / dist ** decay;
        const cutoff = l.distance ?? 0;
        if (cutoff > 0) att *= Math.min(Math.max(1 - (dist / cutoff) ** 4, 0), 1) ** 2;
        if (l.type === "SpotLight" && l.targetWorldPosition) {
          const tgt: V3 = l.targetWorldPosition;
          const spotDir = norm3([tgt[0] - pos[0], tgt[1] - pos[1], tgt[2] - pos[2]]);
          const toCentre = norm3([centreW[0] - pos[0], centreW[1] - pos[1], centreW[2] - pos[2]]);
          const cosA = spotDir[0] * toCentre[0] + spotDir[1] * toCentre[1] + spotDir[2] * toCentre[2];
          const angle = l.angle ?? Math.PI / 3, penumbra = l.penumbra ?? 0;
          const cosOuter = Math.cos(angle), cosInner = Math.cos(angle * (1 - penumbra));
          att *= smoothstep01((cosA - cosOuter) / Math.max(cosInner - cosOuter, 1e-9));
        }
        eScale = intensity * att;
        rec.kind = l.type === "SpotLight" ? "spot-impulse" : "point-impulse";
        rec.distToBoundsCentre = dist; rec.attenuation = att; rec.eScale = eScale;
      }
      const f = norm3(toFrame(wiW));
      let bin = 0, best = -Infinity;
      for (let b = 0; b < 6; b++) {
        const d = f[0] * AXES[b]![0] + f[1] * AXES[b]![1] + f[2] * AXES[b]![2];
        if (d > best) { best = d; bin = b; }
      }
      for (let c = 0; c < 3; c++) boundary[bin]![c] = boundary[bin]![c]! + (color[c]! * eScale) / OMEGA_BIN;
      rec.bin = bin; rec.wiWorld = wiW.map((x) => +x.toFixed(6)); rec.wiFrame = f.map((x) => +x.toFixed(6));
      rec.eRgb = [color[0] * eScale, color[1] * eScale, color[2] * eScale];
    } else {
      rec.kind = "unhandled-type-zero-boundary";
    }
    out.push({ id, boundary, rec });
  });
  return out;
}

const perLight = perLightBoundary();
const summed: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
for (const p of perLight) for (let b = 0; b < 6; b++) for (let c = 0; c < 3; c++) summed[b]![c] = summed[b]![c]! + p.boundary[b]![c]!;
let bndMaxDiff = 0;
for (let b = 0; b < 6; b++) for (let c = 0; c < 3; c++) bndMaxDiff = Math.max(bndMaxDiff, Math.abs(summed[b]![c]! - prodBoundary[b]![c]!));
console.log("boundary replication max abs diff vs production:", bndMaxDiff);
if (bndMaxDiff > 1e-6) throw new Error(`collector replication diverged (${bndMaxDiff}) — refusing source accounting`);

// Independent injected-power prediction: sum over DO dirs of
// OMEGA_BIN * faceArea * faces(dir) * boundary[dir].
function predictedInjected(boundary: [number, number, number][], grid: { nx: number; ny: number; nz: number; cell: number }): [number, number, number] {
  const faces = [grid.ny * grid.nz, grid.ny * grid.nz, grid.nx * grid.nz, grid.nx * grid.nz, grid.nx * grid.ny, grid.nx * grid.ny];
  const binFlux = OMEGA_BIN * grid.cell * grid.cell;
  const out: [number, number, number] = [0, 0, 0];
  for (let d = 0; d < 6; d++) for (let c = 0; c < 3; c++) out[c] = out[c]! + binFlux * (faces[d] as number) * boundary[d]![c]!;
  return out;
}

const fieldDir = path.join(path.dirname(CLINIC), "source-fields");
mkdirSync(fieldDir, { recursive: true });
function writeField(gridLabel: string, name: string, values: Float32Array): string {
  const rel = path.join("source-fields", `${gridLabel}__${name}.indirect.f32`);
  writeFileSync(path.join(path.dirname(CLINIC), rel), Buffer.from(values.buffer, values.byteOffset, values.byteLength));
  return rel;
}
function energySummary(e: any) {
  const imb = [0, 1, 2].map((c) => Math.abs(e.residual[c]) / Math.max(Math.abs(e.injected[c]), 1e-30));
  return { injected: e.injected, absorbed: e.absorbed, escaped: e.escaped, remaining: e.remaining, residual: e.residual, imbalanceRel: imb, imbalanceMaxRel: Math.max(...imb) };
}

const grids: Record<string, { kappa: Float32Array; grid: any }> = {
  c0: regridKappaField(kappaFine, fineGrid as any, 0.01, [0, 0, 0]),
  c1: regridKappaField(kappaFine, fineGrid as any, 0.005, [0, 0, 0]),
};
const shiftCombos: { label: string; shift: V3 }[] = [];
for (let m = 0; m < 8; m++) {
  const shift: V3 = [(m & 1) ? -0.005 : 0, (m & 2) ? -0.005 : 0, (m & 4) ? -0.005 : 0];
  shiftCombos.push({ label: `s${m}`, shift });
}
for (const sc of shiftCombos) {
  if (sc.label === "s0") continue; // == c0
  grids[sc.label] = regridKappaField(kappaFine, fineGrid as any, 0.01, sc.shift);
}

const result: any = {
  method: "production collectSceneBoundary replicated per effective light; shared solveMultipleScattering per source and combined on C0/C1/eight phase grids; fields exported float32 (python half-rounds to the GPU texture encoding before sampling)",
  albedo,
  collector: {
    maxAbsDiffVsProductionBenchBoundary: bndMaxDiff,
    productionBoundary: prodBoundary, replicatedSum: summed,
    centreW, boundCenterLocal, frameSignature: frame.signature,
    naiveLightCount: lightsExport.naive.length, effectiveLightCount: lights.length,
    lights: perLight.map((p) => ({ ...p.rec, boundary: p.boundary })),
  },
  grids: {}, solves: {},
};
let intFine = 0;
for (const v of kappaFine) intFine += v;
intFine *= fineGrid.cell ** 3;
result.fineIntegratedKappaVolume = intFine;

for (const [label, coarse] of Object.entries(grids)) {
  let intK = 0;
  for (const v of coarse.kappa) intK += v;
  intK *= coarse.grid.cell ** 3;
  const predCombined = predictedInjected(summed as [number, number, number][], coarse.grid);
  const combined = solveMultipleScattering({
    densityKappa: coarse.kappa, grid: coarse.grid, boundaryRadianceAxes: summed as [number, number, number][],
    albedo, orders: 12,
  });
  const entry: any = {
    grid: coarse.grid,
    integratedKappaVolume: intK,
    integratedRelDiffVsFine: intFine > 0 ? Math.abs(intK - intFine) / intFine : 0,
    combined: {
      energy: energySummary(combined.energy),
      predictedInjected, indirectMeanY: combined.stats.indirectMeanY, elapsedMs: combined.stats.elapsedMs,
      fieldFile: writeField(label, "combined", combined.indirectMean),
      injectedRelDiffVsPredicted: [0, 1, 2].map((c) => Math.abs(combined.energy.injected[c] - predCombined[c]) / Math.max(Math.abs(predCombined[c]), 1e-30)),
    },
    perLight: [],
  };
  // Per-light solves only for the two production candidate grids.
  if (label === "c0" || label === "c1") {
    const injSum: [number, number, number] = [0, 0, 0];
    for (const p of perLight) {
      const f = solveMultipleScattering({
        densityKappa: coarse.kappa, grid: coarse.grid, boundaryRadianceAxes: p.boundary,
        albedo, orders: 12,
      });
      const pred = predictedInjected(p.boundary, coarse.grid);
      for (let c = 0; c < 3; c++) injSum[c] = injSum[c]! + f.energy.injected[c];
      entry.perLight.push({
        id: p.id, index: p.rec.index, kind: p.rec.kind,
        energy: energySummary(f.energy), predictedInjected: pred,
        injectedRelDiffVsPredicted: [0, 1, 2].map((c) => Math.abs(f.energy.injected[c] - pred[c]) / Math.max(Math.abs(pred[c]), 1e-30)),
        indirectMeanY: f.stats.indirectMeanY,
        fieldFile: writeField(label, `L${p.rec.index}`, f.indirectMean),
      });
    }
    entry.perLightInjectedSum = injSum;
    entry.perLightInjectedSumRelDiffVsCombined = [0, 1, 2].map((c) => Math.abs(injSum[c] - combined.energy.injected[c]) / Math.max(Math.abs(combined.energy.injected[c]), 1e-30));
  }
  result.grids[label] = entry;
  console.log(label, coarse.grid, "combinedImbalanceMax", entry.combined.energy.imbalanceMaxRel.toExponential(2),
    "injRelPredMax", Math.max(...entry.combined.injectedRelDiffVsPredicted).toExponential(2),
    "kappaRelVsFine", entry.integratedRelDiffVsFine.toExponential(2));
}
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
