// A31 S1 density/OD diagnostic: runtime LOCAL bake (shared 5 mm grid,
// world-metre deposits under the groom transform) raymarched with the exact
// shader mirror (nearest cell, 1-step origin, step=cell, world step-length
// factor |M*Lh|) vs the canonical harness field at corresponding points,
// 4 cluster directions. CPU mirror of the GLSL raymarch; the GPU probe
// captures (odprobe) verify the shader evaluation itself on one direction.
// Usage: tsx a31-density-diagnostic.mts <storeRoot> <r27Dir> <outJson> <repoRoot>
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const OUT = process.argv[4] ?? path.join(STORE, "r31/density-diagnostic.json");
const ROOT = process.argv[5] ?? process.cwd();
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const odMod: any = await import(dist("strand-hair/hair-optical-depth.js"));
const canMod: any = await import(dist("parity/parity-canonical.js"));
const { parseStrandHair, childPointDrawn, bakeHairOcclusion, projectPointOutOfCapsules } = fileMod;
const { buildConservativeDensity } = odMod;
const { parseCanonicalHair } = canMod;

type V3 = [number, number, number];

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
  const applyM = (m: number[], p: V3): V3 => [
    m[0]! * p[0]! + m[4]! * p[1]! + m[8]! * p[2]!,
    m[1]! * p[0]! + m[5]! * p[1]! + m[9]! * p[2]!,
    m[2]! * p[0]! + m[6]! * p[1]! + m[10]! * p[2]!,
  ];
  // Inverse 3x3 of groom rotation/scale part (for world->local directions).
  const m3 = [groomM[0]!, groomM[1]!, groomM[2]!, groomM[4]!, groomM[5]!, groomM[6]!, groomM[8]!, groomM[9]!, groomM[10]!];
  const det3 = m3[0]! * (m3[4]! * m3[8]! - m3[5]! * m3[7]!) - m3[3]! * (m3[1]! * m3[8]! - m3[2]! * m3[7]!) + m3[6]! * (m3[1]! * m3[5]! - m3[2]! * m3[4]!);
  const inv3 = [
    (m3[4]! * m3[8]! - m3[5]! * m3[7]!) / det3, (m3[2]! * m3[7]! - m3[1]! * m3[8]!) / det3, (m3[1]! * m3[5]! - m3[2]! * m3[4]!) / det3,
    (m3[5]! * m3[6]! - m3[3]! * m3[8]!) / det3, (m3[0]! * m3[8]! - m3[2]! * m3[6]!) / det3, (m3[2]! * m3[3]! - m3[0]! * m3[5]!) / det3,
    (m3[3]! * m3[7]! - m3[4]! * m3[6]!) / det3, (m3[1]! * m3[6!] - m3[0]! * m3[7]!) / det3, (m3[0]! * m3[4]! - m3[1]! * m3[3]!) / det3,
  ];
  const applyInv3 = (p: V3): V3 => [
    inv3[0]! * p[0]! + inv3[3]! * p[1]! + inv3[6]! * p[2]!,
    inv3[1]! * p[0]! + inv3[4]! * p[1]! + inv3[7]! * p[2]!,
    inv3[2]! * p[0]! + inv3[5]! * p[1]! + inv3[8]! * p[2]!,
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
  let intended = 0;
  for (let c = 0; c < hair.childCount; c++) {
    for (let j = 0; j < hair.pointsPerChild - 1; j++) {
      const a = (c * hair.pointsPerChild + j) * 3;
      const len = Math.hypot((cPoints[a + 3] as number) - (cPoints[a] as number), (cPoints[a + 4] as number) - (cPoints[a + 1] as number), (cPoints[a + 5] as number) - (cPoints[a + 2] as number));
      const avgD = ((cDiams[c * hair.pointsPerChild + j] as number) + (cDiams[c * hair.pointsPerChild + j + 1] as number)) / 2;
      intended += len * avgD;
    }
  }
  const canonField = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: cPoints, diameters: cDiams, cellM: 0.005 });
  const grid = canonField.grid;

  // Runtime local bake (production path, world deposits under groom matrix).
  const occ = bakeHairOcclusion(data, frozen,
    projection ? { capsulesPacked: packed, enabled: true } : undefined,
    { groomMatrixWorld: groomM });
  let sumKappa = 0;
  for (let i = 0; i < occ.densityRaw.length; i++) sumKappa += occ.densityRaw[i] as number;
  const runtimeWorldDeposited = sumKappa * occ.densityCell ** 3 * occ.densityWorldDet;

  const lod0 = data.lods[0];
  const segs = lod0!.segments;
  const localPts = new Float32Array(nPts * 3);
  for (let c = 0; c < hair.childCount; c++) {
    for (let k = 0; k <= segs; k++) {
      const t = k / segs;
      let p = childPointDrawn(data, c, t, frozen);
      if (projection) p = projectPointOutOfCapsules(p, packed);
      const o = (c * (segs + 1) + k) * 3;
      localPts[o] = p[0]; localPts[o + 1] = p[1]; localPts[o + 2] = p[2];
    }
  }
  let geomMax = 0;
  for (let i = 0; i < nPts; i++) {
    const lp: V3 = [localPts[i * 3] as number, localPts[i * 3 + 1] as number, localPts[i * 3 + 2] as number];
    const w = applyM(groomM, lp);
    const tw = groomM[12]! * 0 + (groomM[12] as number);
    void tw;
    const wp: V3 = [w[0]! + (groomM[12] as number), w[1]! + (groomM[13] as number), w[2]! + (groomM[14] as number)];
    for (let a = 0; a < 3; a++) geomMax = Math.max(geomMax, Math.abs(wp[a]! - (cPoints[i * 3 + a] as number)));
  }

  const evFiles = readdirSync(actor.evcap).filter((f: string) => f.endsWith("evidence.json"));
  const ev = JSON.parse(readFileSync(path.join(actor.evcap, evFiles[0] as string), "utf8"));
  const dirs: V3[] = ev.parity.advancedHair.visibilityClusters.dirs;

  const raymarchCanon = (origin: V3, dir: V3): number => {
    const cell: number = grid.cell;
    const dl = Math.hypot(dir[0]!, dir[1]!, dir[2]!) || 1;
    const u: V3 = [dir[0]! / dl, dir[1]! / dl, dir[2]! / dl];
    let x = origin[0]! + u[0]! * cell, y = origin[1]! + u[1]! * cell, z = origin[2]! + u[2]! * cell;
    const cellVol = cell ** 3;
    let acc = 0;
    for (let s = 0; s < 160; s++) {
      const ix = Math.floor((x - grid.min[0]!) / cell), iy = Math.floor((y - grid.min[1]!) / cell), iz = Math.floor((z - grid.min[2]!) / cell);
      if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) break;
      acc += ((canonField.values[(iz * grid.ny + iy) * grid.nx + ix] as number) / cellVol) * cell;
      x += u[0]! * cell; y += u[1]! * cell; z += u[2]! * cell;
    }
    return acc;
  };
  const raymarchRuntimeMirror = (originLocal: V3, dirWorld: V3): number => {
    const cell: number = occ.densityCell;
    let dlh = applyInv3(dirWorld);
    const ll = Math.hypot(dlh[0]!, dlh[1]!, dlh[2]!) || 1;
    dlh = [dlh[0]! / ll, dlh[1]! / ll, dlh[2]! / ll];
    const mw: V3 = [
      m3[0]! * dlh[0]! + m3[3]! * dlh[1]! + m3[6]! * dlh[2]!,
      m3[1]! * dlh[0]! + m3[4]! * dlh[1]! + m3[7]! * dlh[2]!,
      m3[2]! * dlh[0]! + m3[5]! * dlh[1]! + m3[8]! * dlh[2]!,
    ];
    const worldScale = Math.hypot(mw[0]!, mw[1]!, mw[2]!);
    let x = originLocal[0]! + dlh[0]! * cell, y = originLocal[1]! + dlh[1]! * cell, z = originLocal[2]! + dlh[2]! * cell;
    let acc = 0;
    const min = occ.densityMin;
    for (let s = 0; s < 160; s++) {
      const ix = Math.floor((x - min[0]!) / cell), iy = Math.floor((y - min[1]!) / cell), iz = Math.floor((z - min[2]!) / cell);
      if (ix < 0 || iy < 0 || iz < 0 || ix >= occ.densityNx || iy >= occ.densityNy || iz >= occ.densityNz) break;
      acc += (occ.densityRaw[(iz * occ.densityNy + iy) * occ.densityNx + ix] as number) * cell * worldScale;
      x += dlh[0]! * cell; y += dlh[1]! * cell; z += dlh[2]! * cell;
    }
    return acc;
  };

  const probeAt = (arr: Float32Array, c: number, t: number): V3 => {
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
  const probeWorldPoint = (c: number, t: number): V3 => {
    const lp = probeAt(localPts, c, t);
    const w = applyM(groomM, lp);
    return [w[0]! + (groomM[12] as number), w[1]! + (groomM[13] as number), w[2]! + (groomM[14] as number)];
  };

  const probeErr: Record<string, unknown> = {};
  for (let di = 0; di < dirs.length; di++) {
    const dir = dirs[di] as V3;
    const errs: number[] = [], signed: number[] = [], odC: number[] = [], odR: number[] = [];
    for (let c = 0; c < hair.childCount; c += 20) {
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const pc = probeWorldPoint(c, t);
        const pl = probeAt(localPts, c, t);
        const a = raymarchCanon(pc, dir);
        const b = raymarchRuntimeMirror(pl, dir);
        errs.push(Math.abs(b - a)); signed.push(b - a); odC.push(a); odR.push(b);
      }
    }
    const eQ = quantiles(errs);
    probeErr[`cluster${di}`] = {
      dir, n: errs.length, medianAbsErr: eQ.p50, p95AbsErr: eQ.p95, meanAbsErr: eQ.mean,
      medianSigned: quantiles(signed).p50, meanSigned: quantiles(signed).mean,
      canonicalOd: quantiles(odC), runtimeMirrorOd: quantiles(odR),
    };
  }

  result[actor.slug] = {
    canonical: {
      intendedIntegralWorld: intended,
      conservedDeposited: canonField.stats.depositedWeight,
      conservedRelErr: Math.abs(canonField.stats.depositedWeight - intended) / intended,
      escapedWeight: canonField.stats.escapedWeight,
      grid,
    },
    runtimeLocalBake: {
      densityCell: occ.densityCell, densityMin: occ.densityMin,
      densityNx: occ.densityNx, densityNy: occ.densityNy, densityNz: occ.densityNz,
      densityWorldDet: occ.densityWorldDet,
      densityRawStats: occ.densityRawStats,
      worldDepositedFromGrid: runtimeWorldDeposited,
      relDiffVsCanonicalIntended: Math.abs(runtimeWorldDeposited - intended) / intended,
      geometryMaxAbsDiffM: geomMax,
    },
    probes: probeErr,
  };
  console.log(actor.slug, "intended", intended.toFixed(6), "canonDep", canonField.stats.depositedWeight.toFixed(6),
    "runtimeWorldDep", runtimeWorldDeposited.toFixed(6), "geomMaxMm", (geomMax * 1000).toFixed(3),
    "cellMid", occ.densityCell, "det", occ.densityWorldDet.toFixed(4));
  for (const [k, v] of Object.entries(probeErr)) {
    const p = v as any;
    console.log(" ", k, "medAbs", p.medianAbsErr.toFixed(4), "p95", p.p95AbsErr.toFixed(4), "meanSigned", p.meanSigned.toFixed(4));
  }
}
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
