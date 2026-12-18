// A29 density diagnostic: raymarch truncation at the A28 24-step limit vs
// the A29 160-step limit, over the frozen clinic guides, for both actors.
// CPU mirror of advRaymarchOd (start 1.5 cells out, step = densityCell,
// trilinear texture sample, break outside the grid). Also compares raw-grid
// deposits with/without body-capsule projection (integrated weight is
// conserved by projection; the OD field redistributes).
// Usage: tsx a29-density-diagnostic.mts <storeRoot> <outJson>
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bakeHairOcclusion, childPoint, parseStrandHair } from "../../../../../packages/openclinxr/xr-scene/dist/strand-hair/strand-hair-file.js";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const OUT = process.argv[3] ?? path.join(STORE, "r29/density-diagnostic.json");

function trilinear(grid: Float32Array, nx: number, ny: number, nz: number, x: number, y: number, z: number): number {
  const fx = Math.min(Math.max(x, 0), nx - 1.001);
  const fy = Math.min(Math.max(y, 0), ny - 1.001);
  const fz = Math.min(Math.max(z, 0), nz - 1.001);
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
  const tx = fx - x0, ty = fy - y0, tz = fz - z0;
  const at = (ix: number, iy: number, iz: number) => grid[(iz * ny + iy) * nx + ix] as number;
  let v = 0;
  for (let dz = 0; dz <= 1; dz++) for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
    const w = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty) * (dz ? tz : 1 - tz);
    v += w * at(x0 + dx, y0 + dy, z0 + dz);
  }
  return v;
}

function raymarch(occ: ReturnType<typeof bakeHairOcclusion>, origin: [number, number, number], dir: [number, number, number], maxSteps: number) {
  const stepLen = Math.max(occ.densityCell, 1e-4);
  const dl = Math.hypot(...dir) || 1;
  const u: [number, number, number] = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
  let p: [number, number, number] = [origin[0] + u[0] * stepLen * 1.5, origin[1] + u[1] * stepLen * 1.5, origin[2] + u[2] * stepLen * 1.5];
  const size: [number, number, number] = [occ.densityNx * occ.densityCell, occ.densityNy * occ.densityCell, occ.densityNz * occ.densityCell];
  let od = 0;
  let steps = 0;
  let exited = false;
  for (let i = 0; i < maxSteps; i++) {
    const uvw: [number, number, number] = [(p[0] - occ.min[0]) / size[0], (p[1] - occ.min[1]) / size[1], (p[2] - occ.min[2]) / size[2]];
    if (uvw.some((v) => v < 0) || uvw.some((v) => v > 1)) { exited = true; break; }
    od += trilinear(occ.densityRaw, occ.densityNx, occ.densityNy, occ.densityNz,
      uvw[0] * occ.densityNx - 0.5, uvw[1] * occ.densityNy - 0.5, uvw[2] * occ.densityNz - 0.5) * stepLen;
    p = [p[0] + u[0] * stepLen, p[1] + u[1] * stepLen, p[2] + u[2] * stepLen];
    steps++;
  }
  return { od, steps, exited };
}

const ACTORS = [
  { slug: "nurse", groom: path.join(STORE, "r20/new-N/hair.cxrhair"), frozenDir: path.join(STORE, "r27/clinic-nurse-advanced") },
  { slug: "robert", groom: path.join(STORE, "r21/new-R/hair.cxrhair"), frozenDir: path.join(STORE, "r27/clinic-robert-advanced") },
] as const;

const DIRS: Array<[string, [number, number, number]]> = [
  ["+x", [1, 0, 0]], ["-x", [-1, 0, 0]], ["+y", [0, 1, 0]], ["-y", [0, -1, 0]], ["+z", [0, 0, 1]], ["-z", [0, 0, -1]],
  ["diag1", [1, 1, 1]], ["diag2", [-1, 0.3, 0.7]], ["diag3", [0.2, -1, -0.4]],
];

const result: Record<string, unknown> = {};
for (const actor of ACTORS) {
  const data = parseStrandHair(readFileSync(actor.groom).buffer);
  const bin = readFileSync(path.join(actor.frozenDir, "guides-clinic.bin"));
  const frozen = new Float32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
  const clinic = JSON.parse(readFileSync(path.join(actor.frozenDir, "guides-clinic.json"), "utf8"));
  const packed: number[] = clinic.capsulesInfo.packed;
  const projection = clinic.capsulesInfo.bodyProjection === 1;
  const variants: Record<string, ReturnType<typeof bakeHairOcclusion>> = {
    unprojected: bakeHairOcclusion(data, frozen),
    projected: projection
      ? bakeHairOcclusion(data, frozen, { capsulesPacked: packed, enabled: true })
      : bakeHairOcclusion(data, frozen),
  };
  const perVariant: Record<string, unknown> = {};
  for (const [name, occ] of Object.entries(variants)) {
    let weight = 0;
    for (let i = 0; i < occ.densityRaw.length; i++) weight += occ.densityRaw[i] as number;
    weight *= occ.densityCell ** 3;
    const stats: Record<string, { n: number; capped24: number; od24mean: number; od160mean: number; relDiffMean: number }> = {};
    for (const [dname, dir] of DIRS) {
      let n = 0, capped = 0, s24 = 0, s160 = 0, rel = 0;
      for (let c = 0; c < data.childCount; c += 97) {
        for (const t of [0.25, 0.5, 0.75, 1]) {
          const p = childPoint(data, c, t, frozen);
          const r24 = raymarch(occ, p, dir, 24);
          const r160 = raymarch(occ, p, dir, 160);
          n++;
          if (!r24.exited) capped++;
          s24 += r24.od; s160 += r160.od;
          rel += r160.od > 1e-9 ? (r160.od - r24.od) / r160.od : 0;
        }
      }
      stats[dname] = { n, capped24: capped, od24mean: s24 / n, od160mean: s160 / n, relDiffMean: rel / n };
    }
    let totN = 0, totCap = 0;
    for (const s of Object.values(stats)) { totN += s.n; totCap += s.capped24; }
    perVariant[name] = {
      densityCell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz,
      integratedWeight: weight, capped24Fraction: totCap / totN, perDir: stats,
    };
    console.log(actor.slug, name, "cell", occ.densityCell, "grid", occ.densityNx, occ.densityNy, occ.densityNz,
      "weight", weight.toFixed(6), "capped24", (totCap / totN).toFixed(4));
  }
  // OD field difference projected vs unprojected (160-step, axis dirs).
  const diffs: number[] = [];
  for (let c = 0; c < data.childCount; c += 97) {
    for (const t of [0.5, 1]) {
      const p = childPoint(data, c, t, frozen);
      for (const [, dir] of DIRS.slice(0, 6)) {
        const a = raymarch(variants.unprojected, p, dir, 160).od;
        const b = raymarch(variants.projected, p, dir, 160).od;
        diffs.push(b - a);
      }
    }
  }
  diffs.sort((x, y) => x - y);
  const q = (f: number) => diffs[Math.min(diffs.length - 1, Math.max(0, Math.ceil(f * diffs.length) - 1))] as number;
  result[actor.slug] = {
    baseWidth: data.baseWidth, tipWidth: data.tipWidth, lod0WidthScale: data.lods[0]?.widthScale,
    bodyProjection: projection, variants: perVariant,
    projectedMinusUnprojectedOd160: { n: diffs.length, median: q(0.5), p05: q(0.05), p95: q(0.95), mean: diffs.reduce((a, b) => a + b, 0) / diffs.length },
  };
}
import { mkdirSync } from "node:fs";
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
