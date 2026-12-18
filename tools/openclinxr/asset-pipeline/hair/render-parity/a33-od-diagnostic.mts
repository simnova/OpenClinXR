// A33 S2 optical-depth diagnostic: shared evaluator (trilinear, half-cell
// midpoint, slab exit) vs independent fine-step integration of the SAME
// density fields (h/16, h/32 successive refinement), per actor/direction,
// for the canonical harness field and the runtime local bake built from
// actual transformed live (frozen clinic) geometry. Also reports the B0
// (nearest+forward, step=cell) and B2a (trilinear+forward) controls and
// grid-diagonal/step bounds for the 512-step GLSL loop.
// Usage: tsx a33-od-diagnostic.mts <storeRoot> <r27Dir> <outJson> <repoRoot>
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const OUT = process.argv[4] ?? path.join(STORE, "r33/od-diagnostic.json");
const ROOT = process.argv[5] ?? process.cwd();
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const odMod: any = await import(dist("strand-hair/hair-optical-depth.js"));
const canMod: any = await import(dist("parity/parity-canonical.js"));
const { parseStrandHair, childPointDrawn, bakeHairOcclusion, projectPointOutOfCapsules } = fileMod;
const { buildConservativeDensity, integrateOpticalDepth, SHARED_OD_STEP_FRACTION, SHARED_OD_GLSL_MAX_STEPS } = odMod;
const { parseCanonicalHair } = canMod;

type V3 = [number, number, number];
function stats(errs: number[], signed: number[]): Record<string, number> {
  const s = [...errs].sort((a, b) => a - b);
  const q = (f: number): number => (s.length ? (s[Math.min(s.length - 1, Math.max(0, Math.ceil(f * s.length) - 1))] as number) : 0);
  return {
    n: s.length, medianAbsErr: q(0.5), p95AbsErr: q(0.95), maxAbsErr: s.length ? (s[s.length - 1] as number) : 0,
    meanAbsErr: s.reduce((a, b) => a + b, 0) / Math.max(1, s.length),
    medianSigned: [...signed].sort((a, b) => a - b)[Math.floor(signed.length / 2)] ?? 0,
    meanSigned: signed.reduce((a, b) => a + b, 0) / Math.max(1, signed.length),
  };
}
const ACTORS = [
  { slug: "nurse", groom: path.join(STORE, "r20/new-N/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-nurse-advanced"), canon: path.join(DIR27, "canonical-clinic-nurse-a27.bin"), evcap: path.join(DIR27, "cap-advanced-env1024-nurse-a27-clinic-profile_p") },
  { slug: "robert", groom: path.join(STORE, "r21/new-R/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-robert-advanced"), canon: path.join(DIR27, "canonical-clinic-robert-a27.bin"), evcap: path.join(DIR27, "cap-advanced-env1024-robert-a27-clinic-rear34") },
] as const;

const result: Record<string, unknown> = {
  method: "shared=trilinear+midpoint stepFraction=0.5; fine=h/16,h/32 trilinear midpoint of same field; B0=nearest+forward step=1; B2a=trilinear+forward step=1; runtime mirror integrates the runtime local bake (actual frozen live geometry under groomMatrixWorld) with worldStepScale=|M*Lh|",
  sharedStepFraction: SHARED_OD_STEP_FRACTION, glslMaxSteps: SHARED_OD_GLSL_MAX_STEPS,
};
for (const actor of ACTORS) {
  const data = parseStrandHair(readFileSync(actor.groom).buffer);
  const bin = readFileSync(path.join(actor.frozenDir, "guides-clinic.bin"));
  const frozen = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
  const clinic = JSON.parse(readFileSync(path.join(actor.frozenDir, "guides-clinic.json"), "utf8"));
  const packed: number[] = clinic.capsulesInfo.packed;
  const projection = clinic.capsulesInfo.bodyProjection === 1;
  const groomM: number[] = clinic.capsulesInfo.groomMatrixWorld;
  const applyM = (m: number[], p: V3): V3 => [
    m[0]! * p[0]! + m[4]! * p[1]! + m[8]! * p[2]! + (m[12] as number),
    m[1]! * p[0]! + m[5]! * p[1]! + m[9]! * p[2]! + (m[13] as number),
    m[2]! * p[0]! + m[6]! * p[1]! + m[10]! * p[2]! + (m[14] as number),
  ];
  const m3 = [groomM[0]!, groomM[1]!, groomM[2]!, groomM[4]!, groomM[5]!, groomM[6]!, groomM[8]!, groomM[9]!, groomM[10]!];
  const det3 = m3[0]! * (m3[4]! * m3[8]! - m3[5]! * m3[7]!) - m3[3]! * (m3[1]! * m3[8]! - m3[2]! * m3[7]!) + m3[6]! * (m3[1]! * m3[5]! - m3[2]! * m3[4]!);
  const _invUnused = [
    (m3[4]! * m3[8]! - m3[5]! * m3[7]!) / det3, (m3[2]! * m3[7]! - m3[1]! * m3[8]!) / det3,
    (m3[5]! * m3[6]! - m3[3]! * m3[8]!) / det3, (m3[0]! * m3[8]! - m3[2]! * m3[8]!) / det3,
    (m3[3]! * m3[7]! - m3[4]! * m3[8]!) / det3, (m3[0]! * m3[4]! - m3[6]! * m3[2]!) / det3,
  ];
  // Exact adjugate inverse of the groom 3x3 (row-major packing).
  void _invUnused;
  const inv = [
    (m3[4]! * m3[8]! - m3[7]! * m3[5]!) / det3, (m3[6]! * m3[5]! - m3[3]! * m3[8]!) / det3, (m3[3]! * m3[7]! - m3[4]! * m3[6]!) / det3,
    (m3[7]! * m3[2]! - m3[1]! * m3[8]!) / det3, (m3[0]! * m3[8]! - m3[6]! * m3[2]!) / det3, (m3[6]! * m3[1]! - m3[0]! * m3[7]!) / det3,
    (m3[1]! * m3[5]! - m3[4]! * m3[2]!) / det3, (m3[3]! * m3[2]! - m3[0]! * m3[5]!) / det3, (m3[0]! * m3[4]! - m3[3]! * m3[1]!) / det3,
  ];
  const applyInv3 = (p: V3): V3 => [inv[0]! * p[0]! + inv[1]! * p[1]! + inv[2]! * p[2]!, inv[3]! * p[0]! + inv[4]! * p[1]! + inv[5]! * p[2]!, inv[6]! * p[0]! + inv[7]! * p[1]! + inv[8]! * p[2]!];
  const applyM3 = (p: V3): V3 => [m3[0]! * p[0]! + m3[3]! * p[1]! + m3[6]! * p[2]!, m3[1]! * p[0]! + m3[4]! * p[1]! + m3[7]! * p[2]!, m3[2]! * p[0]! + m3[5]! * p[1]! + m3[8]! * p[2]!];

  const hair = parseCanonicalHair(readFileSync(actor.canon).buffer);
  const nPts = hair.childCount * hair.pointsPerChild;
  const cPoints = new Float32Array(nPts * 3);
  const cDiams = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const b = i * 5;
    cPoints[i * 3] = hair.records[b]; cPoints[i * 3 + 1] = hair.records[b + 1]; cPoints[i * 3 + 2] = hair.records[b + 2];
    cDiams[i] = 2 * (hair.records[b + 3] as number);
  }
  let intended = 0;
  for (let c = 0; c < hair.childCount; c++) for (let j = 0; j < hair.pointsPerChild - 1; j++) {
    const a = (c * hair.pointsPerChild + j) * 3;
    intended += Math.hypot((cPoints[a + 3] as number) - (cPoints[a] as number), (cPoints[a + 4] as number) - (cPoints[a + 1] as number), (cPoints[a + 5] as number) - (cPoints[a + 2] as number))
      * (((cDiams[c * hair.pointsPerChild + j] as number) + (cDiams[c * hair.pointsPerChild + j + 1] as number)) / 2);
  }
  const canonField = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: cPoints, diameters: cDiams, cellM: 0.005 });
  const cgrid = canonField.grid;
  const cKappa = new Float32Array(canonField.values.length);
  const cVol = cgrid.cell ** 3;
  for (let i = 0; i < cKappa.length; i++) cKappa[i] = (canonField.values[i] as number) / cVol;

  const occ = bakeHairOcclusion(data, frozen, projection ? { capsulesPacked: packed, enabled: true } : undefined, { groomMatrixWorld: groomM });
  const rgrid = { min: occ.densityMin, cell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz };
  let sumK = 0; for (let i = 0; i < occ.densityRaw.length; i++) sumK += occ.densityRaw[i] as number;
  const runtimeWorldDeposited = sumK * occ.densityCell ** 3 * occ.densityWorldDet;

  const lod0 = data.lods[0];
  const segs = lod0!.segments;
  if (segs + 1 !== hair.pointsPerChild) throw new Error(`${actor.slug}: canonical points ${hair.pointsPerChild} != lod0 nodes ${segs + 1} — correspondence assumption fails`);
  const localPts = new Float32Array(nPts * 3);
  let geomMax = 0;
  for (let c = 0; c < hair.childCount; c++) for (let k = 0; k <= segs; k++) {
    let p = childPointDrawn(data, c, k / segs, frozen);
    if (projection) p = projectPointOutOfCapsules(p, packed);
    const o = (c * (segs + 1) + k) * 3;
    localPts[o] = p[0]; localPts[o + 1] = p[1]; localPts[o + 2] = p[2];
    const w = applyM(groomM, p);
    for (let a = 0; a < 3; a++) geomMax = Math.max(geomMax, Math.abs(w[a]! - (cPoints[o + a] as number)));
  }

  const evFiles = readdirSync(actor.evcap).filter((f: string) => f.endsWith("evidence.json"));
  const ev = JSON.parse(readFileSync(path.join(actor.evcap, evFiles[0] as string), "utf8"));
  const dirs: V3[] = ev.parity.advancedHair.visibilityClusters.dirs;

  // Sampled corresponding positions: every 13th child x every 4th point.
  const sampleIdx: number[] = [];
  for (let c = 0; c < hair.childCount; c += 13) for (let j = 0; j < hair.pointsPerChild; j += 4) sampleIdx.push(c * hair.pointsPerChild + j);
  const originW = (i: number): V3 => [cPoints[i * 3] as number, cPoints[i * 3 + 1] as number, cPoints[i * 3 + 2] as number];
  const originL = (i: number): V3 => [localPts[i * 3] as number, localPts[i * 3 + 1] as number, localPts[i * 3 + 2] as number];

  const diagC = Math.hypot(cgrid.nx * cgrid.cell, cgrid.ny * cgrid.cell, cgrid.nz * cgrid.cell);
  const diagR = Math.hypot(rgrid.nx * rgrid.cell, rgrid.ny * rgrid.cell, rgrid.nz * rgrid.cell);
  const perDir: Record<string, unknown> = {};
  let worst: Record<string, unknown> = {};
  for (let di = 0; di < dirs.length; di++) {
    const dir = dirs[di] as V3;
    const dl = Math.hypot(dir[0]!, dir[1]!, dir[2]!); const uW: V3 = [dir[0]! / dl, dir[1]! / dl, dir[2]! / dl];
    let lh = applyInv3(uW); const ll = Math.hypot(lh[0]!, lh[1]!, lh[2]!); lh = [lh[0]! / ll, lh[1]! / ll, lh[2]! / ll];
    const mw = applyM3(lh); const worldScale = Math.hypot(mw[0]!, mw[1]!, mw[2]!);
    const variants: Record<string, { od: number; truncated: boolean; steps: number }[]> = { fine32: [], fine16: [], shared: [], b0: [], b2a: [], rtShared: [], rtFine32: [], rtSharedT: [], rtSharedM: [] };
    const push = (name: string, r: any) => variants[name]!.push({ od: r.od, truncated: r.truncated, steps: r.steps });
    for (const i of sampleIdx) {
      const ow = originW(i); const ol = originL(i);
      push("fine32", integrateOpticalDepth({ kappa: cKappa, grid: cgrid, origin: ow, dir: uW, stepFraction: 1 / 32 }));
      push("fine16", integrateOpticalDepth({ kappa: cKappa, grid: cgrid, origin: ow, dir: uW, stepFraction: 1 / 16 }));
      push("shared", integrateOpticalDepth({ kappa: cKappa, grid: cgrid, origin: ow, dir: uW }));
      push("b0", integrateOpticalDepth({ kappa: cKappa, grid: cgrid, origin: ow, dir: uW, stepFraction: 1, interpolation: "nearest", integration: "forward", maxSteps: 160 }));
      push("b2a", integrateOpticalDepth({ kappa: cKappa, grid: cgrid, origin: ow, dir: uW, stepFraction: 1, interpolation: "trilinear", integration: "forward", maxSteps: 160 }));
      push("rtShared", integrateOpticalDepth({ kappa: occ.densityRaw, grid: rgrid, origin: ol, dir: lh, worldStepScale: worldScale }));
      push("rtFine32", integrateOpticalDepth({ kappa: occ.densityRaw, grid: rgrid, origin: ol, dir: lh, worldStepScale: worldScale, stepFraction: 1 / 32 }));
      { const lt: V3 = [inv[0]! * uW[0]! + inv[1]! * uW[1]! + inv[2]! * uW[2]!, inv[3]! * uW[0]! + inv[4]! * uW[1]! + inv[5]! * uW[2]!, inv[6]! * uW[0]! + inv[7]! * uW[1]! + inv[8]! * uW[2]!];
        const ltl = Math.hypot(lt[0]!, lt[1]!, lt[2]!); lt[0]! /= ltl; lt[1]! /= ltl; lt[2]! /= ltl;
        const mwt = applyM3(lt); push("rtSharedT", integrateOpticalDepth({ kappa: occ.densityRaw, grid: rgrid, origin: ol, dir: lt, worldStepScale: Math.hypot(mwt[0]!, mwt[1]!, mwt[2]!) }));
        const lm = applyM3(uW); const lml = Math.hypot(lm[0]!, lm[1]!, lm[2]!); lm[0]! /= lml; lm[1]! /= lml; lm[2]! /= lml;
        const mwm = applyM3(lm); push("rtSharedM", integrateOpticalDepth({ kappa: occ.densityRaw, grid: rgrid, origin: ol, dir: lm, worldStepScale: Math.hypot(mwm[0]!, mwm[1]!, mwm[2]!) })); }
    }
    const errVs = (name: string, ref: string) => {
      const e: number[] = [], s: number[] = [];
      for (let k = 0; k < sampleIdx.length; k++) { const d = (variants[name]![k]!.od) - (variants[ref]![k]!.od); e.push(Math.abs(d)); s.push(d); }
      return stats(e, s);
    };
    const trunc = (name: string) => variants[name]!.filter((v) => v.truncated).length;
    const maxSteps = (name: string) => Math.max(...variants[name]!.map((v) => v.steps));
    perDir[`cluster${di}`] = {
      dir: uW, n: sampleIdx.length,
      convergenceFine16VsFine32: errVs("fine16", "fine32"),
      harnessSharedVsCanonicalFine32: errVs("shared", "fine32"),
      b0VsCanonicalFine32: errVs("b0", "fine32"),
      b2aVsCanonicalFine32: errVs("b2a", "fine32"),
      runtimeSharedVsRuntimeFine32: errVs("rtShared", "rtFine32"),
      consumerToConsumerRuntimeSharedVsHarnessShared: errVs("rtShared", "shared"),
      consumerToConsumerTransposedInvVsHarnessShared: errVs("rtSharedT", "shared"),
      consumerToConsumerForwardMVsHarnessShared: errVs("rtSharedM", "shared"),
      odQuantiles: Object.fromEntries(Object.keys(variants).map((nm) => [nm, (() => { const a = variants[nm]!.map((v) => v.od).sort((x, y) => x - y); return { p50: a[Math.floor(a.length / 2)], p95: a[Math.floor(a.length * 0.95)] }; })()])),
      truncated: { shared: trunc("shared"), b0: trunc("b0"), rtShared: trunc("rtShared") },
      maxStepsRequired: { shared: maxSteps("shared"), rtShared: maxSteps("rtShared"), b0: maxSteps("b0") },
    };
    // worst-ray example for the shared harness variant
    let wk = -1, wv = -1;
    for (let k = 0; k < sampleIdx.length; k++) { const d = Math.abs(variants.shared[k]!.od - variants.fine32[k]!.od); if (d > wv) { wv = d; wk = k; } }
    worst[`cluster${di}`] = { pointIndex: sampleIdx[wk], originWorld: originW(sampleIdx[wk]!), sharedOd: variants.shared[wk]!.od, fine32Od: variants.fine32[wk]!.od, rtSharedOd: variants.rtShared[wk]!.od, absErr: wv };
    console.log(actor.slug, "cluster", di, "sharedMed", (perDir[`cluster${di}`] as any).harnessSharedVsCanonicalFine32.medianAbsErr.toFixed(4),
      "sharedP95", (perDir[`cluster${di}`] as any).harnessSharedVsCanonicalFine32.p95AbsErr.toFixed(4),
      "rtMed", (perDir[`cluster${di}`] as any).runtimeSharedVsRuntimeFine32.medianAbsErr.toFixed(4),
      "rtP95", (perDir[`cluster${di}`] as any).runtimeSharedVsRuntimeFine32.p95AbsErr.toFixed(4),
      "c2cMed", (perDir[`cluster${di}`] as any).consumerToConsumerRuntimeSharedVsHarnessShared.medianAbsErr.toFixed(4),
      "c2cP95", (perDir[`cluster${di}`] as any).consumerToConsumerRuntimeSharedVsHarnessShared.p95AbsErr.toFixed(4),
      "b0Med", (perDir[`cluster${di}`] as any).b0VsCanonicalFine32.medianAbsErr.toFixed(4));
  }
  result[actor.slug] = {
    canonical: { intendedIntegralM2: intended, depositedWeight: canonField.stats.depositedWeight, escapedWeight: canonField.stats.escapedWeight, grid: cgrid, diagonalStepsAtSharedStep: Math.ceil(diagC / (cgrid.cell * SHARED_OD_STEP_FRACTION)) },
    runtimeLocalBake: {
      grid: rgrid, densityWorldDet: occ.densityWorldDet, densityRawStats: occ.densityRawStats,
      worldDepositedFromGrid: runtimeWorldDeposited,
      integralRelDiffVsCanonicalIntended: Math.abs(runtimeWorldDeposited - intended) / intended,
      integralRelDiffVsCanonicalDeposited: Math.abs(runtimeWorldDeposited - canonField.stats.depositedWeight) / canonField.stats.depositedWeight,
      geometryMaxAbsDiffM: geomMax, diagonalStepsAtSharedStep: Math.ceil(diagR / (rgrid.cell * SHARED_OD_STEP_FRACTION)),
    },
    sampledPositionsPerDir: sampleIdx.length,
    perDir, worstRays: worst,
    glslLoopBoundOk: Math.ceil(Math.max(diagC, diagR) / (0.005 * SHARED_OD_STEP_FRACTION)) <= SHARED_OD_GLSL_MAX_STEPS,
  };
  console.log(actor.slug, "intended", intended.toFixed(6), "canonDep", canonField.stats.depositedWeight.toFixed(6), "runtimeDep", runtimeWorldDeposited.toFixed(6), "relDiff%", (Math.abs(runtimeWorldDeposited - intended) / intended * 100).toFixed(4), "geomMaxMm", (geomMax * 1000).toFixed(3), "diagStepsC", Math.ceil(diagC / (cgrid.cell * SHARED_OD_STEP_FRACTION)), "diagStepsR", Math.ceil(diagR / (rgrid.cell * SHARED_OD_STEP_FRACTION)));
}
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
