// A31 transport diagnostic: DO solver magnitude + order convergence on the
// frozen canonical grooms, sampled at front-surface strand points inside
// the four registered regions (projected with the A27 cameras).
// Usage: tsx a31-transport-diagnostic.mts <storeRoot> <r27Dir> <outJson> <repoRoot> <hdriPath>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const OUT = process.argv[4] ?? path.join(STORE, "r31/transport-diagnostic.json");
const ROOT = process.argv[5] ?? process.cwd();
const HDRI = process.argv[6] ?? "/Volumes/files/src/openclinxr/.claude/worktrees/hair-r5/apps/ui-xr/public/cagematch/kevin-parity/studio_small_09_2k.hdr";
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const canMod: any = await import(dist("parity/parity-canonical.js"));
const odMod: any = await import(dist("strand-hair/hair-optical-depth.js"));
const msMod: any = await import(dist("strand-hair/hair-multiple-scattering.js"));
const hdriMod: any = await import(dist("strand-hair/hdri-scan.js"));
const fibMatMod: any = await import(dist("strand-hair/fibre-material.js"));

// Minimal Radiance HDR (RGBE RLE) reader -> linear RGB Float32 stride 3.
function readHdr(file: string): { rgb: Float32Array; w: number; h: number } {
  const buf = readFileSync(file);
  let off = 0;
  const line = (): string => {
    let end = off;
    while (buf[end] !== 10) end++;
    const s = buf.subarray(off, end).toString("utf8");
    off = end + 1;
    return s;
  };
  if (!line().startsWith("#?")) throw new Error("bad HDR magic");
  let l = line();
  while (l !== "") l = line();
  const resLine = line();
  const m = /^-Y (\d+) \+X (\d+)$/.exec(resLine);
  if (!m) throw new Error(`unsupported HDR resolution line ${resLine}`);
  const h = parseInt(m[1] as string, 10), w = parseInt(m[2] as string, 10);
  const rgbe = new Uint8Array(w * h * 4);
  const scan = new Uint8Array(w * 4);
  for (let y = 0; y < h; y++) {
    if (buf[off] !== 2 || buf[off + 1] !== 2) throw new Error("HDR scanline not RLE");
    const len = ((buf[off + 2] as number) << 8) | (buf[off + 3] as number);
    if (len !== w) throw new Error(`HDR scanline width ${len} != ${w}`);
    off += 4;
    for (let ch = 0; ch < 4; ch++) {
      let x = 0;
      while (x < w) {
        const count = buf[off] as number; off++;
        if (count > 128) {
          const v = buf[off] as number; off++;
          for (let k = 0; k < count - 128; k++) scan[x++ * 4 + ch] = v;
        } else {
          for (let k = 0; k < count; k++) scan[x++ * 4 + ch] = buf[off++] as number;
        }
      }
    }
    rgbe.set(scan, y * w * 4);
  }
  const rgb = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const e = rgbe[i * 4 + 3] as number;
    const f = e > 0 ? Math.pow(2, e - 136) : 0;
    rgb[i * 3] = (rgbe[i * 4] as number) * f;
    rgb[i * 3 + 1] = (rgbe[i * 4 + 1] as number) * f;
    rgb[i * 3 + 2] = (rgbe[i * 4 + 2] as number) * f;
  }
  return { rgb, w, h };
}

const hdr = readHdr(HDRI);
const envSamples = hdriMod.buildEnvDirectionSamples(hdr.rgb, hdr.w, hdr.h, 1024, 4, { seed: 0 });
const boundary = msMod.binDirectionalSamplesToAxes(envSamples.dirs, envSamples.weightsRgb, envSamples.count);

type V3 = [number, number, number];
function project(p: V3, cam: any): { x: number; y: number; depth: number } {
  const sub = (a: number[], b: number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
  const cross = (a: V3, b: V3): V3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const norm = (a: V3): V3 => { const l = Math.hypot(a[0]!, a[1]!, a[2]!) || 1; return [a[0]! / l, a[1]! / l, a[2]! / l]; };
  const fwd = norm(sub(cam.target, cam.position));
  const right = norm(cross(fwd, cam.up));
  const up2 = cross(right, fwd);
  const d = sub(p, cam.position);
  const z = d[0]! * fwd[0]! + d[1]! * fwd[1]! + d[2]! * fwd[2]!;
  const x = d[0]! * right[0]! + d[1]! * right[1]! + d[2]! * right[2]!;
  const y = d[0]! * up2[0]! + d[1]! * up2[1]! + d[2]! * up2[2]!;
  const [W, H] = cam.resolution as [number, number];
  const tanHalf = Math.tan(((cam.vfovDeg as number) * Math.PI) / 360);
  const ndcX = (x / z) / (tanHalf * (W / H));
  const ndcY = (y / z) / tanHalf;
  return { x: ((ndcX + 1) / 2) * W, y: (1 - (ndcY + 1) / 2) * H, depth: z };
}

const REGIONS: Record<string, Record<string, [number, number, number, number]>> = {
  nurse: { "nurse-upper": [550, 710, 350, 470], "nurse-hanging": [600, 760, 700, 820] },
  robert: { "robert-whorl": [620, 760, 380, 500], "robert-lower": [580, 720, 560, 680] },
};
const CAMNAME: Record<string, string> = { nurse: "profile_p", robert: "rear34" };
const SCATTER = JSON.parse(readFileSync(path.join(STORE, "r30/scattering.json"), "utf8"));

const result: Record<string, unknown> = {
  hdr: { w: hdr.w, h: hdr.h, envCount: envSamples.count, totalLuminanceIntegral: envSamples.totalLuminanceIntegral },
  boundaryAxes: boundary,
  actors: {},
};
for (const slug of ["nurse", "robert"] as const) {
  const hair = canMod.parseCanonicalHair(readFileSync(path.join(DIR27, `canonical-clinic-${slug}-a27.bin`)).buffer);
  const fibre = JSON.parse(readFileSync(path.join(STORE, `r30/fibre-${slug}.json`), "utf8"));
  const material = fibMatMod.validateFibreMaterialRecord(fibre);
  const nPts = hair.childCount * hair.pointsPerChild;
  const points = new Float32Array(nPts * 3);
  const diameters = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const b = i * 5;
    points[i * 3] = hair.records[b]; points[i * 3 + 1] = hair.records[b + 1]; points[i * 3 + 2] = hair.records[b + 2];
    diameters[i] = 2 * (hair.records[b + 3] as number);
  }
  const density = odMod.buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points, diameters, cellM: 0.005 });
  const kappaFine = new Float32Array(density.values.length);
  const vol5 = density.grid.cell ** 3;
  for (let i = 0; i < kappaFine.length; i++) kappaFine[i] = (density.values[i] as number) / vol5;
  const coarse = msMod.coarsenKappaField(kappaFine, density.grid, msMod.TRANSPORT_CELL_M);
  const runs: Record<string, unknown> = {};
  let field8: any = null;
  for (const orders of [1, 2, 4, 8]) {
    const f = msMod.solveMultipleScattering({
      densityKappa: coarse.kappa, grid: coarse.grid, boundaryRadianceAxes: boundary,
      material, transmissionOn: true, orders,
    });
    if (orders === 8) field8 = f;
    runs[`orders${orders}`] = {
      indirectMeanY: f.stats.indirectMeanY, indirectMeanMax: f.stats.indirectMeanMax,
      elapsedMs: f.stats.elapsedMs, energy: f.energy, albedo: f.albedo,
      orderMeansY: f.orderStats.map((s: any) => 0.2126 * s.meanRadiance[0] + 0.7152 * s.meanRadiance[1] + 0.0722 * s.meanRadiance[2]),
    };
  }
  // Region sampling at front-surface points (nearest point per pixel).
  const camJson = JSON.parse(readFileSync(path.join(DIR27, `cameras-clinic-${slug}.json`), "utf8"));
  const cam = camJson.cameras[CAMNAME[slug] as string];
  const regionsOut: Record<string, unknown> = {};
  const albedo = field8.albedo as [number, number, number];
  for (const [rname, box] of Object.entries(REGIONS[slug] as Record<string, [number, number, number, number]>)) {
    const [x0, x1, y0, y1] = box;
    const W = x1 - x0, H = y1 - y0;
    const bestDepth = new Float32Array(W * H).fill(Infinity);
    const bestJ = new Float32Array(W * H * 3);
    const bestU = new Float32Array(W * H * 3);
    for (let i = 0; i < nPts; i++) {
      const p: V3 = [points[i * 3] as number, points[i * 3 + 1] as number, points[i * 3 + 2] as number];
      const pr = project(p, cam);
      const px = Math.floor(pr.x), py = Math.floor(pr.y);
      if (px < x0 || px >= x1 || py < y0 || py >= y1 || !(pr.depth > 0)) continue;
      const slot = (py - y0) * W + (px - x0);
      if (pr.depth >= (bestDepth[slot] as number)) continue;
      bestDepth[slot] = pr.depth;
      const j = msMod.sampleTransportMeanAt(field8, field8.indirectMean, p);
      const u = msMod.sampleTransportMeanAt(field8, field8.uncollidedMean, p);
      bestJ[slot * 3] = j[0]; bestJ[slot * 3 + 1] = j[1]; bestJ[slot * 3 + 2] = j[2];
      bestU[slot * 3] = u[0]; bestU[slot * 3 + 1] = u[1]; bestU[slot * 3 + 2] = u[2];
    }
    let n = 0;
    const sumJ = [0, 0, 0], sumU = [0, 0, 0];
    for (let s = 0; s < W * H; s++) {
      if (!Number.isFinite(bestDepth[s] as number)) continue;
      n++;
      for (let c = 0; c < 3; c++) { sumJ[c]! += bestJ[s * 3 + c] as number; sumU[c]! += bestU[s * 3 + c] as number; }
    }
    const meanJ = sumJ.map((v) => v / Math.max(1, n));
    const meanU = sumU.map((v) => v / Math.max(1, n));
    const yOf = (v: number[]): number => 0.2126 * (v[0] as number) + 0.7152 * (v[1] as number) + 0.0722 * (v[2] as number);
    const secNeeded = SCATTER.regions[rname].secondaryCfullMinusCfirst as number[];
    const predSec = meanJ.map((v, c) => v * (albedo[c] as number));
    regionsOut[rname] = {
      frontPixels: n,
      meanJindirect: meanJ, meanJindirectY: yOf(meanJ),
      meanJuncollided: meanU, meanJuncollidedY: yOf(meanU),
      predictedSecondaryRgb: predSec, predictedSecondaryY: yOf(predSec),
      neededSecondaryRgb: secNeeded, neededSecondaryY: yOf(secNeeded),
      ratioPredToNeededY: yOf(predSec) / yOf(secNeeded),
      albedo,
    };
  }
  (result.actors as Record<string, unknown>)[slug] = {
    grid: coarse.grid, densityGrid: density.grid, densityIntegralM2: density.stats.depositedWeight,
    materialHash: material.materialHash, albedo, runs, regions: regionsOut,
    orderStats8: field8.orderStats, energy8: field8.energy,
  };
  console.log(slug, "albedo", albedo.map((v: number) => v.toFixed(3)).join("/"),
    "JindY", field8.stats.indirectMeanY.toFixed(4),
    Object.values(regionsOut).map((r: any) => `${r.ratioPredToNeededY.toFixed(2)}x`).join(" "));
}
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
