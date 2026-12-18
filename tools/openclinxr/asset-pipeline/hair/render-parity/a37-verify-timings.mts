// A37 S1/S2 CPU verification + timings (node, real monotonic clock — the
// capture browser virtualises performance.now(), so these external wall
// times are the honest solve costs). For each actor (nurse/robert clinic
// frozen density + A35 bench boundary/albedo, verified identical inputs
// to the A36 source accounting for nurse):
//   - 1 warmed + 5 timed repetitions of single10/single5/phase8 shared
//     solves (solveSharedTransportField from the built xr-scene dist),
//     RSS before/after, final texture bytes;
//   - per-phase integrated-kappa rel err and energy imbalance (phase8);
//   - direct eight-field sampling vs packed reconstruction at >=10k
//     deterministic points (nurse: captured r36 framePos fragments incl.
//     all crown fragments; robert: canonical curve points in frame
//     coordinates, strided) — float and half-float packed L1;
//   - anchored (-5mm) phase8 vs phase8 packed interior equality.
// Usage: tsx a37-verify-timings.mts <store> <r27Dir> <r36Dir> <outJson> <repoRoot>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const DIR36 = process.argv[4] ?? path.join(STORE, "r36");
const OUT = process.argv[5] ?? path.join(STORE, "r37/timings-a37.json");
const ROOT = process.argv[6] ?? process.cwd();
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const frameMod: any = await import(dist("strand-hair/hair-transport-frame.js"));
const msMod: any = await import(dist("strand-hair/hair-multiple-scattering.js"));
const { parseStrandHair, bakeHairOcclusion } = fileMod;
const { regridKappaField, solveMultipleScattering, solveSharedTransportField, sampleTransportMeanAt, sampleSharedTransportAt, PHASE8_SHIFTS_M } = msMod;

type V3 = [number, number, number];
function bakeActor(slug: string) {
  const groomPath = slug === "nurse" ? path.join(STORE, "r20/new-N/hair.cxrhair") : path.join(STORE, "r21/new-R/hair.cxrhair");
  const data = parseStrandHair(readFileSync(groomPath).buffer);
  const frozenDir = path.join(DIR27, `clinic-${slug}-advanced`);
  const bin = readFileSync(path.join(frozenDir, "guides-clinic.bin"));
  const frozen = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
  const clinic = JSON.parse(readFileSync(path.join(frozenDir, "guides-clinic.json"), "utf8"));
  const groomM: number[] = clinic.capsulesInfo.groomMatrixWorld;
  const occ = bakeHairOcclusion(data, frozen,
    clinic.capsulesInfo.bodyProjection === 1 ? { capsulesPacked: clinic.capsulesInfo.packed, enabled: true } : undefined,
    { groomMatrixWorld: groomM });
  const bench = JSON.parse(readFileSync(path.join(STORE, `r35/clinic-${slug}-a35final/bench.json`), "utf8"));
  const diag = (Array.isArray(bench) ? bench[0].diagnostics : bench.diagnostics);
  return {
    occ, data, clinic,
    boundary: diag.transportBoundaryAxes as V3[],
    albedo: diag.transportAlbedo as V3,
    fineGrid: { min: [...occ.densityMin] as V3, cell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz },
    kappaFine: occ.densityRaw as Float32Array,
  };
}

function stats5(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return { runs: xs, minMs: s[0], medianMs: s[Math.floor(s.length / 2)], meanMs: xs.reduce((a, b) => a + b, 0) / xs.length, maxMs: s[s.length - 1] };
}

// Nurse captured fragment positions (r36 RT framePos, bottom-origin rows).
function nurseFragmentPoints(): { all: V3[]; crown: V3[] } {
  const decodeHalfBits = (h: number): number => {
    const s = (h & 0x8000) ? -1 : 1; const e = ((h >> 10) & 0x1f); const f = h & 0x3ff;
    if (e === 0) return s * (f / 1024) * 2 ** -14;
    if (e === 31) return f ? NaN : s * Infinity;
    return s * (1 + f / 1024) * 2 ** (e - 15);
  };
  const load2 = (name: string) => {
    const raw = readFileSync(path.join(DIR36, "clinic-nurse-a36/rt", name));
    const u16 = new Uint16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const hasF16 = typeof (dv as any).getFloat16 === "function";
    const out = new Float32Array(u16.length);
    for (let i = 0; i < u16.length; i++) out[i] = hasF16 ? (dv as any).getFloat16(i * 2, true) : decodeHalfBits(u16[i] as number);
    return out;
  };
  const W = 1280, H = 1000;
  const fp = load2("c0-framePos.halfbin");
  const comb = load2("c0-combined.halfbin");
  const sec = load2("c0-secondary.halfbin");
  const ind = load2("c0-indirect.halfbin");
  const all: V3[] = [], crown: V3[] = [];
  for (let row = 0; row < H; row++) {
    const topRow = H - 1 - row; // bottom-origin -> top-origin
    for (let col = 0; col < W; col++) {
      const i = (row * W + col) * 4;
      if ((comb[i + 3] as number) > 0.5 && (sec[i + 3] as number) > 0.5 && (ind[i + 3] as number) > 0.5) {
        const p: V3 = [fp[i] as number, fp[i + 1] as number, fp[i + 2] as number];
        all.push(p);
        if (topRow >= 327 && topRow < 423 && col >= 540 && col < 700) crown.push(p);
      }
    }
  }
  return { all, crown };
}

const result: any = { method: "node wall-clock (performance.now in node, not the virtualised browser clock); shared solver from built dist; 1 warm + 5 timed reps per mode/actor", actors: {} };

for (const slug of ["nurse", "robert"] as const) {
  const { occ, boundary, albedo, fineGrid, kappaFine } = bakeActor(slug);
  void occ;
  const modes: any = {};
  const solveArgs = (mode: string) => ({
    densityKappa: kappaFine, grid: fineGrid, boundaryRadianceAxes: boundary,
    albedo, orders: 12, reconstructionMode: mode,
  });
  for (const mode of ["single10", "single5", "phase8"] as const) {
    solveSharedTransportField(solveArgs(mode) as any); // warm
    const times: number[] = [];
    let lastShared: any = null;
    let rssBefore = 0, rssAfter = 0;
    for (let r = 0; r < 5; r++) {
      if (globalThis.gc) globalThis.gc();
      rssBefore = process.memoryUsage().rss;
      const t0 = performance.now();
      lastShared = solveSharedTransportField(solveArgs(mode) as any);
      times.push(performance.now() - t0);
      rssAfter = process.memoryUsage().rss;
    }
    const texBytesHalf = lastShared.grid.nx * lastShared.grid.ny * lastShared.grid.nz * 4 * 2;
    modes[mode] = {
      ...stats5(times),
      finalTextureBytesHalfRGBA: texBytesHalf,
      packedFloat32Bytes: lastShared.indirectMean.byteLength,
      rssDeltaApproxBytesLastRun: rssAfter - rssBefore,
      grid: lastShared.grid,
      phases: lastShared.phases.map((p: any) => ({
        index: p.index, shiftM: p.shiftM, grid: p.grid,
        integratedKappaRelErrVsFine: p.integratedKappaRelErrVsFine,
        energyImbalanceMaxRel: p.energyImbalanceMaxRel, elapsedMs: p.elapsedMs,
      })),
      energy: lastShared.energy,
    };
    console.log(slug, mode, "medianMs", Math.round(modes[mode].medianMs), "grid", lastShared.grid.nx, lastShared.grid.ny, lastShared.grid.nz);
  }

  // Direct eight-field vs packed (newly generated fields this run).
  const shared8 = solveSharedTransportField(solveArgs("phase8") as any);
  const fields = PHASE8_SHIFTS_M.map((shift: any) => {
    const c = regridKappaField(kappaFine, fineGrid, 0.01, [...shift] as V3);
    return solveMultipleScattering({ densityKappa: c.kappa, grid: c.grid, boundaryRadianceAxes: boundary, albedo, orders: 12 });
  });
  let points: V3[] = [];
  let pointKind = "";
  if (slug === "nurse") {
    const { all, crown } = nurseFragmentPoints();
    // deterministic stride subset of all fragments + ALL crown fragments
    const stride = Math.max(1, Math.floor(all.length / 20000));
    points = [...all.filter((_, i) => i % stride === 0), ...crown];
    pointKind = `r36 captured framePos fragments: stride-${stride} subset of ${all.length} all + all ${crown.length} crown`;
  } else {
    // Actual hair curve points: frozen clinic guides (groom-local) ->
    // world via groomMatrixWorld -> transport frame (same transform the
    // density bake deposits with). Strided to ~12k points.
    const { data } = bakeActor("robert");
    const frozenBin = readFileSync(path.join(DIR27, "clinic-robert-advanced/guides-clinic.bin"));
    const guides = new Float32Array(frozenBin.buffer, frozenBin.byteOffset, frozenBin.byteLength / 4);
    const groomM: number[] = JSON.parse(readFileSync(path.join(DIR27, "clinic-robert-advanced/guides-clinic.json"), "utf8")).capsulesInfo.groomMatrixWorld;
    const frameMod2: any = await import(dist("strand-hair/hair-transport-frame.js"));
    const frame = frameMod2.transportFrameFromMatrix4(groomM);
    const applyM4 = (e: number[], p: V3): V3 => [
      e[0]! * p[0] + e[4]! * p[1] + e[8]! * p[2] + e[12]!,
      e[1]! * p[0] + e[5]! * p[1] + e[9]! * p[2] + e[13]!,
      e[2]! * p[0] + e[6]! * p[1] + e[10]! * p[2] + e[14]!,
    ];
    const pts: V3[] = [];
    const stridePts = 3;
    const per = (data as any).pointsPerGuide as number;
    for (let g = 0; g < (data as any).guideCount; g += stridePts) {
      for (let j = 0; j < per; j++) {
        const o = (g * per + j) * 4;
        if (o + 2 >= guides.length) break;
        const local: V3 = [guides[o] as number, guides[o + 1] as number, guides[o + 2] as number];
        if (!Number.isFinite(local[0] + local[1] + local[2])) continue;
        pts.push(frameMod2.transformWorldPointToFrame(frame, applyM4(groomM, local)) as V3);
      }
    }
    points = pts;
    pointKind = `robert frozen clinic guide points (local->world groomM->frame), guide stride ${stridePts} -> ${pts.length} pts`;
  }
  // + deterministic interior random points (LCG) inside the fine domain.
  let seed = slug === "nurse" ? 987654321 : 123456789;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const lo = fineGrid.min, hi: V3 = [lo[0] + fineGrid.nx * fineGrid.cell, lo[1] + fineGrid.ny * fineGrid.cell, lo[2] + fineGrid.nz * fineGrid.cell];
  const randPts: V3[] = [];
  for (let i = 0; i < 12000; i++) randPts.push([lo[0] + rnd() * (hi[0] - lo[0]), lo[1] + rnd() * (hi[1] - lo[1]), lo[2] + rnd() * (hi[2] - lo[2])]);
  const allPts = [...points, ...randPts];

  // Half-float round-trip of packed values via manual encoder/decoder.
  const toHalfBits = (v: number): number => {
    const buf = new ArrayBuffer(4); const f = new Float32Array(buf); const u = new Uint32Array(buf);
    f[0] = v; const x = u[0] as number;
    const sign = (x >> 16) & 0x8000; let exp = ((x >> 23) & 0xff) - 112; const frac = x & 0x7fffff;
    if (exp >= 31) return sign | 0x7c00;
    if (exp <= 0) {
      if (exp < -10) return sign;
      const m = frac | 0x800000; const shift = 14 - exp;
      let h = sign | (m >> shift);
      const rem = m & ((1 << shift) - 1);
      if (rem > (1 << (shift - 1))) h++;
      return h;
    }
    let h = sign | (exp << 10) | (frac >> 13);
    if ((frac & 0xfff) > 0x800 || ((frac & 0xfff) === 0x800 && (h & 1))) h++;
    return h & 0xffff;
  };
  const fromHalfBits = (h: number): number => {
    const s = (h & 0x8000) ? -1 : 1; const e = (h >> 10) & 0x1f; const f = h & 0x3ff;
    if (e === 0) return s * (f / 1024) * 2 ** -14;
    if (e === 31) return f ? NaN : s * Infinity;
    return s * (1 + f / 1024) * 2 ** (e - 15);
  };
  const halfPacked = Float32Array.from(shared8.indirectMean, (v: number) => fromHalfBits(toHalfBits(v)));
  const halfShared = { ...shared8, indirectMean: halfPacked };
  const num = [0, 0, 0], den = [0, 0, 0], numH = [0, 0, 0];
  let maxAbs = 0, maxAbsH = 0;
  let outsideCommon = 0;
  for (const pos of allPts) {
    // common support check: inside fine domain rect
    const insideFine = pos[0] >= lo[0] && pos[0] <= hi[0] && pos[1] >= lo[1] && pos[1] <= hi[1] && pos[2] >= lo[2] && pos[2] <= hi[2];
    if (!insideFine) { outsideCommon++; continue; }
    const direct: V3 = [0, 0, 0];
    for (const f of fields) {
      const s = sampleTransportMeanAt(f, f.indirectMean, pos);
      for (let c = 0; c < 3; c++) direct[c] = (direct[c] as number) + (s[c] as number) / 8;
    }
    const packed = sampleSharedTransportAt(shared8, pos);
    const packedH = sampleSharedTransportAt(halfShared, pos);
    for (let c = 0; c < 3; c++) {
      const d = Math.abs((packed[c] as number) - (direct[c] as number));
      maxAbs = Math.max(maxAbs, d);
      const dh = Math.abs((packedH[c] as number) - (direct[c] as number));
      maxAbsH = Math.max(maxAbsH, dh);
      (num[c] as number) += d; (den[c] as number) += Math.abs(direct[c] as number); (numH[c] as number) += dh;
    }
  }
  const l1 = [0, 1, 2].map((c) => (num[c] as number) / Math.max(den[c] as number, 1e-30));
  const l1H = [0, 1, 2].map((c) => (numH[c] as number) / Math.max(den[c] as number, 1e-30));

  // Anchored phase8 interior equality (exclude outer fine-cell shell).
  const anchored = solveSharedTransportField({ ...solveArgs("phase8"), originShiftM: [-0.005, -0.005, -0.005] } as any);
  let anchorMax = 0;
  const g = shared8.grid;
  for (let z = 2; z < g.nz - 2; z++) for (let y = 2; y < g.ny - 2; y++) for (let x = 2; x < g.nx - 2; x++) {
    const i = ((z * g.ny + y) * g.nx + x) * 3;
    for (let c = 0; c < 3; c++) anchorMax = Math.max(anchorMax, Math.abs((anchored.indirectMean[i + c] as number) - (shared8.indirectMean[i + c] as number)));
  }

  result.actors[slug] = {
    fineGrid, boundary, albedo,
    timings: modes,
    reconstruction: {
      pointKind, nPointsUsed: allPts.length - outsideCommon, nOutsideFineDomainSkipped: outsideCommon,
      nFragmentPoints: points.length, nRandomInterior: randPts.length,
      floatL1RelPerChannel: l1, halfL1RelPerChannel: l1H, maxAbsFloat: maxAbs, maxAbsHalf: maxAbsH,
      gates: { floatL1Max: Math.max(...l1), halfL1Max: Math.max(...l1H) },
    },
    anchor: { maxAbsInteriorExcludingOuter5mmShell: anchorMax, gridEqual: JSON.stringify(anchored.grid) === JSON.stringify(shared8.grid) },
  };
  console.log(slug, "recon floatL1max", Math.max(...l1), "halfL1max", Math.max(...l1H), "anchorMax", anchorMax, "n", allPts.length - outsideCommon);
}

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
