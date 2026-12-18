// A30 S1 density diagnostic: conservative-field verification on the frozen
// clinic grooms, in canonical WORLD coordinates (the harness frame).
//  - A29 baseline integral (old (n+1)/2n deposition, replicated analytically)
//    vs intended integral vs new conservative deposited integral;
//  - runtime-generated geometry (installed frozen guides -> childPointDrawn,
//    body-projected endpoints, groom matrixWorld) deposited into the SAME
//    grid as the canonical field with the SAME shared routine;
//  - runtime LOCAL bake stats (bakeHairOcclusion raw grid, head-local metres);
//  - matched OD probes (>=2000/actor/dir): every 20th child x t in
//    {0,.25,.5,.75,1}, raymarched identically (nearest cell, start 1 step,
//    step = cell, maxSteps 160) over both world fields per cluster dir.
// Usage: tsx a30-density-diagnostic.mts <storeRoot> <r27Dir> <outJson> <repoRoot>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const OUT = process.argv[4] ?? path.join(STORE, "r30/density-diagnostic.json");
const ROOT = process.argv[5] ?? process.cwd();
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);

const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const odMod: any = await import(dist("strand-hair/hair-optical-depth.js"));
const canMod: any = await import(dist("parity/parity-canonical.js"));

const { parseStrandHair, childPointDrawn, bakeHairOcclusion, projectPointOutOfCapsules } = fileMod;
const { buildConservativeDensity, depositSegmentConservative } = odMod;
const { parseCanonicalHair } = canMod;

type V3 = [number, number, number];

function raymarch(values: Float32Array, grid: any, origin: V3, dir: V3, maxSteps = 160): number {
  const cell: number = grid.cell;
  const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const u: V3 = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
  const stepLen = cell;
  let x = origin[0] + u[0] * stepLen, y = origin[1] + u[1] * stepLen, z = origin[2] + u[2] * stepLen;
  const cellVol = cell ** 3;
  let acc = 0;
  for (let s = 0; s < maxSteps; s++) {
    const ix = Math.floor((x - grid.min[0]) / cell);
    const iy = Math.floor((y - grid.min[1]) / cell);
    const iz = Math.floor((z - grid.min[2]) / cell);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) break;
    acc += ((values[(iz * grid.ny + iy) * grid.nx + ix] as number) / cellVol) * stepLen;
    x += u[0] * stepLen; y += u[1] * stepLen; z += u[2] * stepLen;
  }
  return acc;
}

function quantiles(arr: number[]): Record<string, number> {
  const s = [...arr].sort((a, b) => a - b);
  const q = (f: number): number => (s.length ? (s[Math.min(s.length - 1, Math.max(0, Math.ceil(f * s.length) - 1))] as number) : 0);
  return { p05: q(0.05), p50: q(0.5), p95: q(0.95), mean: s.reduce((a, b) => a + b, 0) / Math.max(1, s.length) };
}

const ACTORS = [
  { slug: "nurse", groom: path.join(STORE, "r20/new-N/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-nurse-advanced"), canon: path.join(DIR27, "canonical-clinic-nurse-a27.bin"), evcap: path.join(DIR27, "cap-advanced-env1024-nurse-a27-clinic-profile_p") },
  { slug: "robert", groom: path.join(STORE, "r21/new-R/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-robert-advanced"), canon: path.join(DIR27, "canonical-clinic-robert-a27.bin"), evcap: path.join(DIR27, "cap-advanced-env1024-robert-a27-clinic-rear34") },
] as const;

const result: Record<string, unknown> = {};
for (const actor of ACTORS) {
  const data = parseStrandHair(readFileSync(actor.groom).buffer);
  const bin = readFileSync(path.join(actor.frozenDir, "guides-clinic.bin"));
  const frozen = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
  const clinic = JSON.parse(readFileSync(path.join(actor.frozenDir, "guides-clinic.json"), "utf8"));
  const packed: number[] = clinic.capsulesInfo.packed;
  const projection = clinic.capsulesInfo.bodyProjection === 1;
  const groomM: number[] = clinic.capsulesInfo.groomMatrixWorld; // column-major
  const applyGroom = (p: V3): V3 => [
    groomM[0]! * p[0] + groomM[4]! * p[1] + groomM[8]! * p[2] + groomM[12]!,
    groomM[1]! * p[0] + groomM[5]! * p[1] + groomM[9]! * p[2] + groomM[13]!,
    groomM[2]! * p[0] + groomM[6]! * p[1] + groomM[10]! * p[2] + groomM[14]!,
  ];

  const hair = parseCanonicalHair(readFileSync(actor.canon).buffer);
  const nPts = hair.childCount * hair.pointsPerChild;
  const cPoints = new Float32Array(nPts * 3);
  const cDiams = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const b = i * 5;
    cPoints[i * 3] = hair.records[b]; cPoints[i * 3 + 1] = hair.records[b + 1]; cPoints[i * 3 + 2] = hair.records[b + 2];
    cDiams[i] = 2 * (hair.records[b + 3] as number);
  }
  // Intended + A29-baseline integrals over canonical segments.
  let intended = 0, a29Deposited = 0;
  const sampleStep29 = 0.005 * 0.5;
  for (let c = 0; c < hair.childCount; c++) {
    for (let j = 0; j < hair.pointsPerChild - 1; j++) {
      const a = (c * hair.pointsPerChild + j) * 3;
      const len = Math.hypot(
        (cPoints[a + 3] as number) - (cPoints[a] as number),
        (cPoints[a + 4] as number) - (cPoints[a + 1] as number),
        (cPoints[a + 5] as number) - (cPoints[a + 2] as number));
      const avgD = ((cDiams[c * hair.pointsPerChild + j] as number) + (cDiams[c * hair.pointsPerChild + j + 1] as number)) / 2;
      intended += len * avgD;
      const steps = Math.max(1, Math.ceil(len / sampleStep29));
      a29Deposited += ((steps + 1) * (avgD * len / steps) * 0.5);
    }
  }
  const canonField = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: cPoints, diameters: cDiams, cellM: 0.005 });
  const grid = canonField.grid;

  // Runtime-generated world geometry (installed guides, drawn lengths,
  // projected endpoints, groom transform) deposited into the canonical grid.
  const lod0 = data.lods[0];
  const segs = lod0!.segments;
  if (hair.pointsPerChild !== segs + 1) throw new Error(`${actor.slug}: canonical points ${hair.pointsPerChild} != lod0 segments+1 ${segs + 1}`);
  const rPoints = new Float32Array(nPts * 3);
  const rDiams = new Float32Array(nPts);
  const localPts = new Float32Array(nPts * 3);
  let localIntended = 0;
  for (let c = 0; c < hair.childCount; c++) {
    const childW = data.childWidthScale?.[c] ?? 1;
    for (let k = 0; k <= segs; k++) {
      const t = k / segs;
      let p = childPointDrawn(data, c, t, frozen);
      if (projection) p = projectPointOutOfCapsules(p, packed);
      const o = (c * (segs + 1) + k) * 3;
      localPts[o] = p[0]; localPts[o + 1] = p[1]; localPts[o + 2] = p[2];
      const w = applyGroom(p);
      rPoints[o] = w[0]; rPoints[o + 1] = w[1]; rPoints[o + 2] = w[2];
      rDiams[c * (segs + 1) + k] = data.baseWidth * lod0!.widthScale * childW * (1 + (data.tipWidth - 1) * t);
    }
    for (let k = 0; k < segs; k++) {
      const oa = (c * (segs + 1) + k) * 3;
      const len = Math.hypot((localPts[oa + 3] as number) - (localPts[oa] as number), (localPts[oa + 4] as number) - (localPts[oa + 1] as number), (localPts[oa + 5] as number) - (localPts[oa + 2] as number));
      localIntended += len * (((rDiams[c * (segs + 1) + k] as number) + (rDiams[c * (segs + 1) + k + 1] as number)) / 2);
    }
  }
  const rValues = new Float32Array(grid.nx * grid.ny * grid.nz);
  let rStats = { rawWeight: 0, depositedWeight: 0, escapedWeight: 0, segmentCount: 0, subintervalCount: 0 };
  for (let c = 0; c < hair.childCount; c++) {
    for (let k = 0; k < segs; k++) {
      const oa = (c * (segs + 1) + k) * 3;
      const res = depositSegmentConservative(rValues, grid,
        [rPoints[oa] as number, rPoints[oa + 1] as number, rPoints[oa + 2] as number],
        [rPoints[oa + 3] as number, rPoints[oa + 4] as number, rPoints[oa + 5] as number],
        rDiams[c * (segs + 1) + k] as number, rDiams[c * (segs + 1) + k + 1] as number, {});
      rStats.rawWeight += res.rawWeight; rStats.depositedWeight += res.depositedWeight; rStats.escapedWeight += res.escapedWeight;
      rStats.segmentCount += 1; rStats.subintervalCount += res.steps;
    }
  }
  // Geometry agreement (canonical vs runtime-generated world points).
  let geomMax = 0, geomSum = 0;
  for (let i = 0; i < nPts * 3; i++) {
    const d = Math.abs((rPoints[i] as number) - (cPoints[i] as number));
    if (d > geomMax) geomMax = d;
    geomSum += d;
  }

  // Runtime LOCAL bake (production raw grid).
  const occ = bakeHairOcclusion(data, frozen, projection ? { capsulesPacked: packed, enabled: true } : undefined);

  // Cluster dirs from the A27 harness evidence readback.
  const evFiles = (await import("node:fs")).readdirSync(actor.evcap).filter((f: string) => f.endsWith("evidence.json"));
  const ev = JSON.parse(readFileSync(path.join(actor.evcap, evFiles[0] as string), "utf8"));
  const dirs: V3[] = ev.parity.advancedHair.visibilityClusters.dirs;

  // Matched probes.
  const probeErr: Record<string, unknown> = {};
  const probeWorldPoint = (arr: Float32Array, c: number, t: number): V3 => {
    const x = t * segs;
    const k0 = Math.min(Math.floor(x), segs - 1);
    const f = x - k0;
    const oa = (c * (segs + 1) + k0) * 3;
    return [
      (arr[oa] as number) * (1 - f) + (arr[oa + 3] as number) * f,
      (arr[oa + 1] as number) * (1 - f) + (arr[oa + 4] as number) * f,
      (arr[oa + 2] as number) * (1 - f) + (arr[oa + 5] as number) * f,
    ];
  };
  for (let di = 0; di < dirs.length; di++) {
    const dir = dirs[di] as V3;
    const errs: number[] = [];
    const signed: number[] = [];
    const odC: number[] = [];
    const odR: number[] = [];
    for (let c = 0; c < hair.childCount; c += 20) {
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const pc = probeWorldPoint(cPoints, c, t);
        const pr = probeWorldPoint(rPoints, c, t);
        const a = raymarch(canonField.values, grid, pc, dir);
        const b = raymarch(rValues, grid, pr, dir);
        errs.push(Math.abs(b - a)); signed.push(b - a); odC.push(a); odR.push(b);
      }
    }
    const eQ = quantiles(errs);
    probeErr[`cluster${di}`] = {
      dir, n: errs.length,
      medianAbsErr: eQ.p50, p95AbsErr: eQ.p95, meanAbsErr: eQ.mean,
      medianSigned: quantiles(signed).p50, meanSigned: quantiles(signed).mean,
      canonicalOd: quantiles(odC), runtimeOd: quantiles(odR),
    };
  }

  result[actor.slug] = {
    canonical: {
      childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, segments: segs,
      bodyProjectionApplied: hair.bodyProjectionApplied, runtimeProjection: projection,
      intendedIntegralWorld: intended,
      a29BaselineDeposited: a29Deposited, a29RetainedFraction: a29Deposited / intended,
      conservedDeposited: canonField.stats.depositedWeight,
      conservedRelErr: Math.abs(canonField.stats.depositedWeight - intended) / intended,
      escapedWeight: canonField.stats.escapedWeight,
      grid: { min: grid.min, cell: grid.cell, nx: grid.nx, ny: grid.ny, nz: grid.nz },
      stats: canonField.stats,
    },
    runtimeWorld: {
      ...rStats, childrenDeposited: hair.childCount,
      relErrVsCanonicalDeposited: Math.abs(rStats.depositedWeight - canonField.stats.depositedWeight) / canonField.stats.depositedWeight,
      geometryMaxAbsDiffM: geomMax, geometryMeanAbsDiffM: geomSum / (nPts * 3),
    },
    runtimeLocalBake: {
      densityCell: occ.densityCell, densityMin: occ.densityMin,
      densityNx: occ.densityNx, densityNy: occ.densityNy, densityNz: occ.densityNz,
      densityRawStats: occ.densityRawStats, localIntendedBeforeWorld: localIntended,
    },
    probes: probeErr,
  };
  console.log(actor.slug, "intended", intended.toFixed(6), "a29retained", (a29Deposited / intended).toFixed(4),
    "conserved", canonField.stats.depositedWeight.toFixed(6), "runtimeWorld", rStats.depositedWeight.toFixed(6),
    "geomMaxMm", (geomMax * 1000).toFixed(3));
  for (const [k, v] of Object.entries(probeErr)) {
    const p = v as any;
    console.log(" ", k, "medAbs", p.medianAbsErr.toFixed(4), "p95", p.p95AbsErr.toFixed(4), "meanSigned", p.meanSigned.toFixed(4));
  }
}
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
