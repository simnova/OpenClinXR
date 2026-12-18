// A34 S2 CPU diagnostic: independent optical-depth reference (own trilinear
// sampler + ray-box + voxel-walk Gauss integration, written from the grid
// convention — NOT importing integrateOpticalDepth for the reference) and
// the production shared evaluator (CPU mirror) on BOTH consumers' physical
// transport-frame fields. Gates per actor/dir: harness vs reference,
// runtime vs reference, harness vs runtime (all median/P95), deposited
// integrals, lost/clamped deposits, truncation. Analytic fixtures
// (constant, linear gradient, single-cell, boundary-crossing) and negative
// controls (rotated axes, displaced origin, wrong scale, mismatched child
// IDs, truncated integration) are reported in the same JSON.
// Usage: tsx a34-od-diagnostic.mts <storeRoot> <r27Dir> <outJson> <repoRoot> [samplesPerDir]
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const OUT = process.argv[4] ?? path.join(STORE, "r34/od-diagnostic-a34.json");
const ROOT = process.argv[5] ?? process.cwd();
const SAMPLES = Number(process.argv[6] ?? 12000);
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const odMod: any = await import(dist("strand-hair/hair-optical-depth.js"));
const canMod: any = await import(dist("parity/parity-canonical.js"));
const frameMod: any = await import(dist("strand-hair/hair-transport-frame.js"));
const { parseStrandHair, childPointDrawn, bakeHairOcclusion, projectPointOutOfCapsules } = fileMod;
const { buildConservativeDensity, integrateOpticalDepth, SHARED_OD_STEP_FRACTION, SHARED_OD_GLSL_MAX_STEPS } = odMod;
const { parseCanonicalHair } = canMod;
const { transportFrameFromMatrix4, transformWorldPointToFrame, transformWorldDirToFrame, transformLocalPointToFrame } = frameMod;

type V3 = [number, number, number];
type Grid = { min: [number, number, number]; cell: number; nx: number; ny: number; nz: number };
function stats(errs: number[], signed: number[]): Record<string, number> {
  const s = [...errs].sort((a, b) => a - b);
  const q = (f: number): number => (s.length ? (s[Math.min(s.length - 1, Math.max(0, Math.ceil(f * s.length) - 1))] as number) : 0);
  const ss = [...signed].sort((a, b) => a - b);
  return {
    n: s.length, medianAbsErr: q(0.5), p95AbsErr: q(0.95), maxAbsErr: s.length ? (s[s.length - 1] as number) : 0,
    meanAbsErr: s.reduce((a, b) => a + b, 0) / Math.max(1, s.length),
    medianSigned: ss[Math.floor(ss.length / 2)] ?? 0,
    meanSigned: signed.reduce((a, b) => a + b, 0) / Math.max(1, signed.length),
  };
}
const errOf = (a: number[], b: number[]): Record<string, number> => {
  const e: number[] = [], s: number[] = [];
  for (let k = 0; k < a.length; k++) { const d = (a[k] as number) - (b[k] as number); e.push(Math.abs(d)); s.push(d); }
  return stats(e, s);
};

// ---- Independent reference: trilinear sampler + ray-box + DDA Gauss walk ----
function ownTrilinear(kappa: Float32Array, g: Grid, p: V3): number {
  const dims = [g.nx, g.ny, g.nz];
  const c = [0, 1, 2].map((ax) => {
    const v = ((p[ax] as number) - (g.min[ax] as number)) / g.cell - 0.5;
    return Math.min(Math.max(v, 0), (dims[ax] as number) - 1);
  });
  const lo = c.map((v) => Math.floor(v));
  const fr = c.map((v, ax) => ((dims[ax] as number) > 1 ? v - (lo[ax] as number) : 0));
  let out = 0;
  for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
    const ix = Math.min((dims[0] as number) - 1, (lo[0] as number) + dx);
    const iy = Math.min((dims[1] as number) - 1, (lo[1] as number) + dy);
    const iz = Math.min((dims[2] as number) - 1, (lo[2] as number) + dz);
    const w = (dx ? (fr[0] as number) : 1 - (fr[0] as number))
      * (dy ? (fr[1] as number) : 1 - (fr[1] as number))
      * (dz ? (fr[2] as number) : 1 - (fr[2] as number));
    if (w > 0) out += w * (kappa[(iz * (dims[1] as number) + iy) * (dims[0] as number) + ix] as number);
  }
  return out;
}
function ownRayExit(g: Grid, o: V3, u: V3): number {
  let t = Infinity;
  for (let ax = 0; ax < 3; ax++) {
    const lo = g.min[ax] as number;
    const hi = lo + ([g.nx, g.ny, g.nz][ax] as number) * g.cell;
    const oo = o[ax] as number;
    if (oo < lo || oo > hi) return 0;
    const d = u[ax] as number;
    if (Math.abs(d) < 1e-12) continue;
    t = Math.min(t, ((d > 0 ? hi : lo) - oo) / d);
  }
  return Number.isFinite(t) ? Math.max(t, 0) : 0;
}
/** Exact integration: the trilinear field is a single cubic polynomial along
 *  the ray between CENTRE planes (p = min + (j+0.5)*cell, including the
 *  clamp folds at the first/last centre planes), so segmenting [0, tExit]
 *  at every centre-plane crossing and applying 2-point Gauss per segment
 *  (exact for cubics) integrates the field exactly. */
function ownReferenceOd(kappa: Float32Array, g: Grid, o: V3, dirRaw: V3): number {
  const L = Math.hypot(dirRaw[0], dirRaw[1], dirRaw[2]);
  if (!(L > 0)) throw new Error("zero dir");
  const u: V3 = [dirRaw[0] / L, dirRaw[1] / L, dirRaw[2] / L];
  const tExit = ownRayExit(g, o, u);
  if (!(tExit > 0)) return 0;
  const dims = [g.nx, g.ny, g.nz];
  const breaks: number[] = [0, tExit];
  for (let ax = 0; ax < 3; ax++) {
    const d = u[ax] as number;
    if (d === 0) continue;
    for (let j = 0; j < (dims[ax] as number); j++) {
      const plane = (g.min[ax] as number) + (j + 0.5) * g.cell;
      const t = (plane - (o[ax] as number)) / d;
      if (t > 0 && t < tExit) breaks.push(t);
    }
  }
  breaks.sort((a, b) => a - b);
  const at = (t: number): V3 => [(o[0] as number) + u[0] * t, (o[1] as number) + u[1] * t, (o[2] as number) + u[2] * t];
  const gauss = 1 / (2 * Math.sqrt(3));
  let od = 0;
  for (let s = 0; s + 1 < breaks.length; s++) {
    const t0 = breaks[s] as number;
    const t1 = breaks[s + 1] as number;
    if (!(t1 > t0)) continue;
    const hw = (t1 - t0) / 2;
    od += hw * (ownTrilinear(kappa, g, at(t0 + (t1 - t0) * (0.5 - gauss)))
      + ownTrilinear(kappa, g, at(t0 + (t1 - t0) * (0.5 + gauss))));
  }
  return od;
}
/** Own fine-step midpoint integration (convergence partner for the DDA). */
function ownFineOd(kappa: Float32Array, g: Grid, o: V3, dirRaw: V3, frac: number): number {
  const L = Math.hypot(dirRaw[0], dirRaw[1], dirRaw[2]);
  const u: V3 = [dirRaw[0] / L, dirRaw[1] / L, dirRaw[2] / L];
  const tExit = ownRayExit(g, o, u);
  const stepM = g.cell * frac;
  let od = 0;
  const nFull = Math.floor(tExit / stepM);
  const rem = tExit - nFull * stepM;
  for (let k = 0; k < nFull; k++) {
    const t = k * stepM + stepM / 2;
    od += ownTrilinear(kappa, g, [(o[0] as number) + u[0] * t, (o[1] as number) + u[1] * t, (o[2] as number) + u[2] * t]) * stepM;
  }
  if (rem > 1e-12) {
    const t = nFull * stepM + rem / 2;
    od += ownTrilinear(kappa, g, [(o[0] as number) + u[0] * t, (o[1] as number) + u[1] * t, (o[2] as number) + u[2] * t]) * rem;
  }
  return od;
}

// ---- Analytic fixtures ----
function fixtures(): Record<string, unknown> {
  const g: Grid = { min: [0, 0, 0], cell: 0.01, nx: 8, ny: 8, nz: 8 };
  const n = 512;
  const out: Record<string, unknown> = {};
  // Constant field: OD = kappa * tExit exactly.
  {
    const kap = new Float32Array(n).fill(37);
    const o: V3 = [0.011, 0.023, 0.017];
    const d: V3 = [1, 0.3, -0.2];
    const L = Math.hypot(...d); const u: V3 = [d[0] / L, d[1] / L, d[2] / L];
    const expected = 37 * ownRayExit(g, o, u);
    const got = ownReferenceOd(kap, g, o, d);
    out.constant = { expected, got, absErr: Math.abs(got - expected), pass: Math.abs(got - expected) < 1e-9 };
  }
  // Linear gradient kappa = 10 + 400*x + 100*y (centres; trilinear exact):
  // integral along ray is quadratic in t — analytic.
  {
    const kap = new Float32Array(n);
    for (let iz = 0; iz < 8; iz++) for (let iy = 0; iy < 8; iy++) for (let ix = 0; ix < 8; ix++) {
      const x = (ix + 0.5) * 0.01, y = (iy + 0.5) * 0.01;
      kap[(iz * 8 + iy) * 8 + ix] = 10 + 400 * x + 100 * y;
    }
    const o: V3 = [0.013, 0.021, 0.03];
    const d: V3 = [0.8, 0.5, 0.3];
    const L = Math.hypot(...d); const u: V3 = [d[0] / L, d[1] / L, d[2] / L];
    const tExit = ownRayExit(g, o, u);
    // Centre-clamped trilinear reproduces the linear field with x,y clamped
    // to [0.005, 0.075] (first/last centre planes). Integrate the clamped
    // linear trace piecewise at the clamp breakpoints — analytic.
    const clampT = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
    const breaksL: number[] = [0, tExit];
    for (const [oo, uu] of [[o[0], u[0]], [o[1], u[1]]] as const) {
      for (const plane of [0.005, 0.075]) {
        const t = (plane - (oo as number)) / (uu as number);
        if (t > 0 && t < tExit) breaksL.push(t);
      }
    }
    breaksL.sort((a, b) => a - b);
    let expected = 0;
    for (let sIdx = 0; sIdx + 1 < breaksL.length; sIdx++) {
      const ta = breaksL[sIdx] as number;
      const tb = breaksL[sIdx + 1] as number;
      const ka = 10 + 400 * clampT((o[0] as number) + u[0] * ta, 0.005, 0.075) + 100 * clampT((o[1] as number) + u[1] * ta, 0.005, 0.075);
      const kb = 10 + 400 * clampT((o[0] as number) + u[0] * tb, 0.005, 0.075) + 100 * clampT((o[1] as number) + u[1] * tb, 0.005, 0.075);
      expected += ((ka + kb) / 2) * (tb - ta);
    }
    const got = ownReferenceOd(kap, g, o, d);
    out.linearGradient = { expected, got, absErr: Math.abs(got - expected), pass: Math.abs(got - expected) < 1e-6 };
  }
  // Single occupied cell + boundary-crossing ray: DDA vs own fine h/64.
  {
    const kap = new Float32Array(n);
    kap[(3 * 8 + 4) * 8 + 3] = 500;
    const cases: { name: string; o: V3; d: V3 }[] = [
      { name: "throughSingleCell", o: [0.005, 0.045, 0.035], d: [1, 0.02, 0.01] },
      { name: "boundaryExit", o: [0.06, 0.045, 0.035], d: [-1, 0.02, 0] },
      { name: "cornerGraze", o: [0.001, 0.001, 0.001], d: [1, 1, 1] },
    ];
    const rec: Record<string, unknown> = {};
    for (const c of cases) {
      const dda = ownReferenceOd(kap, g, c.o, c.d);
      const fine32 = ownFineOd(kap, g, c.o, c.d, 1 / 32);
      const fine64 = ownFineOd(kap, g, c.o, c.d, 1 / 64);
      rec[c.name] = { dda, fine32, fine64, ddaVsFine64: Math.abs(dda - fine64), fine32Vs64: Math.abs(fine32 - fine64), pass: Math.abs(dda - fine64) < 2e-3 };
    }
    out.singleCellAndBoundary = rec;
  }
  return out;
}

const ACTORS = [
  { slug: "nurse", groom: path.join(STORE, "r20/new-N/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-nurse-advanced"), canon: path.join(DIR27, "canonical-clinic-nurse-a27.bin"), evcap: path.join(DIR27, "cap-advanced-env1024-nurse-a27-clinic-profile_p") },
  { slug: "robert", groom: path.join(STORE, "r21/new-R/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-robert-advanced"), canon: path.join(DIR27, "canonical-clinic-robert-a27.bin"), evcap: path.join(DIR27, "cap-advanced-env1024-robert-a27-clinic-rear34") },
] as const;

const result: Record<string, unknown> = {
  method: "reference=own trilinear sampler + ray-box + voxel-walk 2pt-Gauss integration (independent code in this tool); convergence=fine midpoint h/16,h/32,h/64 on subset; production=integrateOpticalDepth shared quarter-cell on each consumer frame field; frame=polar transport frame from groomMatrixWorld (harness: canonical world->frame, runtime: bakeHairOcclusion groomMatrixWorld)",
  sharedStepFraction: SHARED_OD_STEP_FRACTION, glslMaxSteps: SHARED_OD_GLSL_MAX_STEPS,
  samplesPerDir: SAMPLES,
  fixtures: fixtures(),
};

for (const actor of ACTORS) {
  const data = parseStrandHair(readFileSync(actor.groom).buffer);
  const bin = readFileSync(path.join(actor.frozenDir, "guides-clinic.bin"));
  const frozen = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
  const clinic = JSON.parse(readFileSync(path.join(actor.frozenDir, "guides-clinic.json"), "utf8"));
  const packed: number[] = clinic.capsulesInfo.packed;
  const projection = clinic.capsulesInfo.bodyProjection === 1;
  const groomM: number[] = clinic.capsulesInfo.groomMatrixWorld;
  const frame = transportFrameFromMatrix4(groomM);

  const hair = parseCanonicalHair(readFileSync(actor.canon).buffer);
  const nPts = hair.childCount * hair.pointsPerChild;
  const cPointsW = new Float32Array(nPts * 3);
  const cPointsF = new Float32Array(nPts * 3);
  const cDiams = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const b = i * 5;
    const pw: V3 = [hair.records[b] as number, hair.records[b + 1] as number, hair.records[b + 2] as number];
    cPointsW[i * 3] = pw[0]; cPointsW[i * 3 + 1] = pw[1]; cPointsW[i * 3 + 2] = pw[2];
    const pf = transformWorldPointToFrame(frame, pw);
    cPointsF[i * 3] = pf[0]; cPointsF[i * 3 + 1] = pf[1]; cPointsF[i * 3 + 2] = pf[2];
    cDiams[i] = 2 * (hair.records[b + 3] as number);
  }
  let intended = 0;
  for (let c = 0; c < hair.childCount; c++) for (let j = 0; j < hair.pointsPerChild - 1; j++) {
    const a = (c * hair.pointsPerChild + j) * 3;
    intended += Math.hypot((cPointsF[a + 3] as number) - (cPointsF[a] as number), (cPointsF[a + 4] as number) - (cPointsF[a + 1] as number), (cPointsF[a + 5] as number) - (cPointsF[a + 2] as number))
      * (((cDiams[c * hair.pointsPerChild + j] as number) + (cDiams[c * hair.pointsPerChild + j + 1] as number)) / 2);
  }
  const canonField = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: cPointsF, diameters: cDiams, cellM: 0.005 });
  const cgrid: Grid = canonField.grid;
  const cVol = cgrid.cell ** 3;
  const cKappa = new Float32Array(canonField.values.length);
  for (let i = 0; i < cKappa.length; i++) cKappa[i] = (canonField.values[i] as number) / cVol;

  const occ = bakeHairOcclusion(data, frozen, projection ? { capsulesPacked: packed, enabled: true } : undefined, { groomMatrixWorld: groomM });
  const rgrid: Grid = { min: occ.densityMin, cell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz };

  // Voxelwise field comparison (same frame grid expected; mins may differ
  // at float32 rounding level — reported, index alignment still valid).
  const sameDims = cgrid.nx === rgrid.nx && cgrid.ny === rgrid.ny && cgrid.nz === rgrid.nz;
  const minDelta: [number, number, number] = [
    Math.abs((cgrid.min[0] as number) - (rgrid.min[0] as number)),
    Math.abs((cgrid.min[1] as number) - (rgrid.min[1] as number)),
    Math.abs((cgrid.min[2] as number) - (rgrid.min[2] as number)),
  ];
  const sameMin = minDelta.every((v) => v < 1e-9);
  let voxAbsL1 = 0, voxSum = 0, voxMax = 0;
  if (sameDims && cgrid.cell === rgrid.cell) {
    voxSum = cKappa.reduce((a, b) => a + b, 0);
    for (let i = 0; i < cKappa.length; i++) {
      const d = Math.abs((cKappa[i] as number) - (occ.densityRaw[i] as number));
      voxAbsL1 += d; if (d > voxMax) voxMax = d;
    }
  }

  const lod0 = data.lods[0];
  const segs = lod0!.segments;
  if (segs + 1 !== hair.pointsPerChild) throw new Error(`${actor.slug}: canonical points ${hair.pointsPerChild} != lod0 nodes ${segs + 1}`);
  const localFramePts = new Float32Array(nPts * 3);
  let geomMaxFrame = 0;
  for (let c = 0; c < hair.childCount; c++) for (let k = 0; k <= segs; k++) {
    let p = childPointDrawn(data, c, k / segs, frozen);
    if (projection) p = projectPointOutOfCapsules(p, packed);
    const pf = transformLocalPointToFrame(frame, p);
    const o = (c * (segs + 1) + k) * 3;
    localFramePts[o] = pf[0]; localFramePts[o + 1] = pf[1]; localFramePts[o + 2] = pf[2];
    for (let a = 0; a < 3; a++) geomMaxFrame = Math.max(geomMaxFrame, Math.abs(pf[a] - (cPointsF[o + a] as number)));
  }

  const evFiles = readdirSync(actor.evcap).filter((f: string) => f.endsWith("evidence.json"));
  const ev = JSON.parse(readFileSync(path.join(actor.evcap, evFiles[0] as string), "utf8"));
  const dirsW: V3[] = ev.parity.advancedHair.visibilityClusters.dirs;

  // Stratified samples: children stride 13 across 2400 children; nodes cycle
  // root / tip / mid / quarter / three-quarter (roots+interiors+tips).
  const nodeCycle = [0, hair.pointsPerChild - 1, Math.floor(hair.pointsPerChild / 2), Math.floor(hair.pointsPerChild / 4), Math.floor((3 * hair.pointsPerChild) / 4)];
  const sampleIdx: number[] = [];
  const sampleChild: number[] = [];
  const sampleNode: number[] = [];
  const nGroups = Math.ceil(SAMPLES / 5);
  for (let gi = 0; gi < nGroups; gi++) {
    const child = (gi * 13) % hair.childCount;
    for (let ni = 0; ni < 5; ni++) {
      sampleIdx.push(child * hair.pointsPerChild + (nodeCycle[ni] as number));
      sampleChild.push(child); sampleNode.push(nodeCycle[ni] as number);
    }
  }
  const originH = (i: number): V3 => [cPointsF[i * 3] as number, cPointsF[i * 3 + 1] as number, cPointsF[i * 3 + 2] as number];
  const originR = (i: number): V3 => [localFramePts[i * 3] as number, localFramePts[i * 3 + 1] as number, localFramePts[i * 3 + 2] as number];

  const diagC = Math.hypot(cgrid.nx * cgrid.cell, cgrid.ny * cgrid.cell, cgrid.nz * cgrid.cell);
  const diagR = Math.hypot(rgrid.nx * rgrid.cell, rgrid.ny * rgrid.cell, rgrid.nz * rgrid.cell);
  const perDir: Record<string, unknown> = {};
  const worst: Record<string, unknown> = {};
  const negatives: Record<string, unknown> = {};
  for (let di = 0; di < dirsW.length; di++) {
    const uW = dirsW[di] as V3;
    const dl = Math.hypot(uW[0], uW[1], uW[2]);
    const dirW: V3 = [uW[0] / dl, uW[1] / dl, uW[2] / dl];
    const dirFraw = transformWorldDirToFrame(frame, dirW);
    const fl = Math.hypot(...dirFraw);
    const dirF: V3 = [dirFraw[0] / fl, dirFraw[1] / fl, dirFraw[2] / fl];
    const refH: number[] = [], refR: number[] = [], prodH: number[] = [], prodR: number[] = [];
    let truncH = 0, truncR = 0, maxStepsH = 0, maxStepsR = 0;
    for (let si = 0; si < sampleIdx.length; si++) {
      const i = sampleIdx[si] as number;
      const oh = originH(i), orr = originR(i);
      refH.push(ownReferenceOd(cKappa, cgrid, oh, dirF));
      refR.push(ownReferenceOd(occ.densityRaw, rgrid, orr, dirF));
      const ph = integrateOpticalDepth({ kappa: cKappa, grid: cgrid, origin: oh, dir: dirF });
      const pr = integrateOpticalDepth({ kappa: occ.densityRaw, grid: rgrid, origin: orr, dir: dirF });
      prodH.push(ph.od); prodR.push(pr.od);
      if (ph.truncated) truncH++; if (pr.truncated) truncR++;
      maxStepsH = Math.max(maxStepsH, ph.steps); maxStepsR = Math.max(maxStepsR, pr.steps);
    }
    // Convergence subset: DDA vs own fine h/32 on harness field, first 1500.
    const convErr: number[] = [], convSigned: number[] = [];
    for (let si = 0; si < Math.min(1500, sampleIdx.length); si++) {
      const oh = originH(sampleIdx[si] as number);
      const d = (refH[si] as number) - ownFineOd(cKappa, cgrid, oh, dirF, 1 / 32);
      convErr.push(Math.abs(d)); convSigned.push(d);
    }
    perDir[`cluster${di}`] = {
      dirWorld: dirW, dirFrame: dirF, n: sampleIdx.length,
      harnessProdVsRef: errOf(prodH, refH),
      runtimeProdVsRef: errOf(prodR, refR),
      c2cProdVsProd: errOf(prodR, prodH),
      c2cRefVsRef: errOf(refR, refH),
      convergenceDdaVsFine32Subset: stats(convErr, convSigned),
      truncated: { harness: truncH, runtime: truncR },
      maxStepsRequired: { harness: maxStepsH, runtime: maxStepsR },
      glsl512Ok: Math.ceil(Math.max(diagC, diagR) / (0.005 * SHARED_OD_STEP_FRACTION)) <= SHARED_OD_GLSL_MAX_STEPS,
    };
    let wk = -1, wv = -1;
    for (let k = 0; k < prodH.length; k++) { const d = Math.abs((prodR[k] as number) - (prodH[k] as number)); if (d > wv) { wv = d; wk = k; } }
    worst[`cluster${di}`] = {
      sampleSlot: wk, child: sampleChild[wk], node: sampleNode[wk],
      originFrameHarness: originH(sampleIdx[wk] as number), originFrameRuntime: originR(sampleIdx[wk] as number),
      dirFrame: dirF, dirWorld: dirW,
      harnessProdOd: prodH[wk], runtimeProdOd: prodR[wk], harnessRefOd: refH[wk], runtimeRefOd: refR[wk],
      c2cAbsErr: wv,
    };
    console.log(actor.slug, "cluster", di,
      "hProdMed", (perDir[`cluster${di}`] as any).harnessProdVsRef.medianAbsErr.toFixed(4),
      "hProdP95", (perDir[`cluster${di}`] as any).harnessProdVsRef.p95AbsErr.toFixed(4),
      "rProdMed", (perDir[`cluster${di}`] as any).runtimeProdVsRef.medianAbsErr.toFixed(4),
      "rProdP95", (perDir[`cluster${di}`] as any).runtimeProdVsRef.p95AbsErr.toFixed(4),
      "c2cMed", (perDir[`cluster${di}`] as any).c2cProdVsProd.medianAbsErr.toFixed(4),
      "c2cP95", (perDir[`cluster${di}`] as any).c2cProdVsProd.p95AbsErr.toFixed(4),
      "convMed", (perDir[`cluster${di}`] as any).convergenceDdaVsFine32Subset.medianAbsErr.toFixed(5));
    if (di === 0) {
      // Negative controls on cluster0 (subset 2000): each must visibly break agreement.
      const sub = Math.min(2000, sampleIdx.length);
      const neg = (fn: (si: number) => number): Record<string, number> => {
        const vals: number[] = [];
        for (let si = 0; si < sub; si++) vals.push(fn(si));
        return errOf(vals, refH.slice(0, sub));
      };
      const gridSwap: Grid = { min: [cgrid.min[1], cgrid.min[0], cgrid.min[2]], cell: cgrid.cell, nx: cgrid.ny, ny: cgrid.nx, nz: cgrid.nz };
      const kappaSwap = new Float32Array(cKappa.length);
      for (let iz = 0; iz < cgrid.nz; iz++) for (let iy = 0; iy < cgrid.ny; iy++) for (let ix = 0; ix < cgrid.nx; ix++) {
        kappaSwap[(iz * cgrid.nx + ix) * cgrid.ny + iy] = cKappa[(iz * cgrid.ny + iy) * cgrid.nx + ix] as number;
      }
      const gridShift: Grid = { min: [cgrid.min[0] + cgrid.cell / 2, cgrid.min[1], cgrid.min[2]], cell: cgrid.cell, nx: cgrid.nx, ny: cgrid.ny, nz: cgrid.nz };
      const kappaScaled = new Float32Array(cKappa.length);
      for (let i = 0; i < cKappa.length; i++) kappaScaled[i] = (cKappa[i] as number) * 1.5;
      negatives.cluster0 = {
        rotatedAxesXY: neg((si) => ownReferenceOd(kappaSwap, gridSwap, originH(sampleIdx[si] as number), dirF)),
        displacedOriginHalfCell: neg((si) => ownReferenceOd(cKappa, gridShift, originH(sampleIdx[si] as number), dirF)),
        incorrectScaleKappaX1p5: neg((si) => ownReferenceOd(kappaScaled, cgrid, originH(sampleIdx[si] as number), dirF)),
        mismatchedChildIds: neg((si) => ownReferenceOd(cKappa, cgrid, originH(sampleIdx[((si + 5) % sampleIdx.length)] as number), dirF)),
        truncatedMaxSteps8: neg((si) => integrateOpticalDepth({ kappa: cKappa, grid: cgrid, origin: originH(sampleIdx[si] as number), dir: dirF, maxSteps: 8 }).od),
      };
      console.log(actor.slug, "negatives cluster0 medians:",
        Object.fromEntries(Object.entries(negatives.cluster0 as Record<string, Record<string, number>>).map(([k, v]) => [k, Number((v as any).medianAbsErr.toFixed(3))])));
    }
  }
  (result as any)[actor.slug] = {
    frame: {
      signature: frame.signature, singularValues: frame.singularValues, det: frame.det,
      originWorld: frame.originWorld, rotation: frame.rotation, localToFrame: frame.localToFrame,
      runtimeBakeFrameSignature: occ.transportFrame.signature,
      signaturesMatch: occ.transportFrame.signature === frame.signature,
    },
    canonical: { intendedIntegralM2: intended, depositedWeight: canonField.stats.depositedWeight, escapedWeight: canonField.stats.escapedWeight, grid: cgrid, diagonalStepsAtSharedStep: Math.ceil(diagC / (cgrid.cell * SHARED_OD_STEP_FRACTION)) },
    runtimeFrameBake: {
      grid: rgrid, densityWorldDet: occ.densityWorldDet, densityRawStats: occ.densityRawStats,
      depositedFromGrid: occ.densityRaw.reduce((a: number, b: number) => a + b, 0) * occ.densityCell ** 3,
      integralRelDiffVsCanonicalIntended: Math.abs(occ.densityRawStats.depositedWeight - intended) / intended,
      integralRelDiffVsCanonicalDeposited: Math.abs(occ.densityRawStats.depositedWeight - canonField.stats.depositedWeight) / canonField.stats.depositedWeight,
    },
    voxelwise: {
      sameDims, sameMin, minDeltaM: minDelta, sameCell: cgrid.cell === rgrid.cell,
      absL1: voxAbsL1, sumKappa: voxSum, relL1: voxSum > 0 ? voxAbsL1 / voxSum : null, maxAbsDiff: voxMax,
    },
    geometryFrameMaxAbsDiffM: geomMaxFrame,
    sampledPositionsPerDir: sampleIdx.length,
    perDir, worstRays: worst, negatives,
  };
  console.log(actor.slug, "intended", intended.toFixed(6), "canonDep", canonField.stats.depositedWeight.toFixed(6),
    "runtimeDep", occ.densityRawStats.depositedWeight.toFixed(6),
    "relDiff%", (Math.abs(occ.densityRawStats.depositedWeight - intended) / intended * 100).toFixed(4),
    "geomFrameMaxMm", (geomMaxFrame * 1000).toFixed(4),
    "voxSameDims", sameDims, sameMin, "voxRelL1", voxSum > 0 ? (voxAbsL1 / voxSum).toFixed(6) : "n/a");
}
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
