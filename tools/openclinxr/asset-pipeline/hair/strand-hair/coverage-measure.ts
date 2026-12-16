/** Offline 4x-MSAA approximation of fixed-mask A2C versus stable hashed strand coverage. */

import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseStrandHair, type StrandHairData } from "../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-file.ts";

const WIDTH = 1280;
const HEIGHT = 1000;
const SAMPLES = 2; // 2x2 = four coverage samples per output pixel.
const FOV = 50 * Math.PI / 180;
const FOCAL = HEIGHT * 0.5 / Math.tan(FOV * 0.5);
const DISTANCES = [1, 1.8, 2.5, 3.8, 6] as const;
const GROOM_NAMES = [
  "mpfb-clinical-nurse-adult.cxrhair",
  "mpfb-gown-ed-robert-hayes.cxrhair",
] as const;

type Rule = "c1-a2c" | "hashed" | "ideal";
type Point = readonly [number, number, number];
type Bounds = { centre: Point; radius: number };
type Projected = { x: number; y: number; px: number };
type Crop = { x: number; y: number; width: number; height: number };
type Raster = { crop: Crop; samples: Float32Array };
type TierGeometry = { strands: number; vertices: number; xyz: Float32Array };

export type CoverageMetric = {
  groom: string;
  tier: number;
  distance: number;
  rule: "c1-a2c" | "hashed";
  fill: number;
  holeShare: number;
  continuityBreakShare: number;
  temporalChange: number;
};

function pcg(value: number): number {
  const v = (Math.imul(value, 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((v >>> ((v >>> 28) + 4)) ^ v) >>> 0, 277803737) >>> 0;
  return ((word >>> 22) ^ word) >>> 0;
}

function hairRand(seed: number, k: number): number {
  return pcg((seed ^ Math.imul(k, 0x9E3779B9)) >>> 0) / 4294967296;
}

function keepHash(strand: number): number {
  return hairRand((Math.imul(strand, 747796405) + 5) >>> 0, 11);
}

function coverageHash(data: StrandHairData, tier: number, strand: number): number {
  const lod = data.lods[tier];
  const childSeed = lod?.source === 1 ? 0 : (data.childSeed[strand] as number);
  const seed = (childSeed ^ Math.imul(strand, 747796405) ^ 0xA511E9B3) >>> 0;
  return hairRand(seed, 19);
}

function guideAt(data: StrandHairData, guide: number, s: number): Point {
  const x = Math.min(Math.max(s, 0), 1) * (data.pointsPerGuide - 1);
  const i = Math.min(Math.floor(x), data.pointsPerGuide - 2);
  const f = x - i;
  const base = (guide * data.pointsPerGuide + i) * 4;
  return [
    (data.guides[base] as number) * (1 - f) + (data.guides[base + 4] as number) * f,
    (data.guides[base + 1] as number) * (1 - f) + (data.guides[base + 5] as number) * f,
    (data.guides[base + 2] as number) * (1 - f) + (data.guides[base + 6] as number) * f,
  ];
}

function hairlineDensity(data: StrandHairData, child: number): number {
  const skull = data.skull;
  if (!skull) return 1;
  const root = guideAt(data, data.childG0[child] as number, 0);
  const unit = root.map((v, axis) => (v - (skull.centre[axis] as number)) /
    (skull.radii[axis] as number)) as [number, number, number];
  const length = Math.hypot(...unit) || 1;
  const direction = unit.map((v) => v / length) as [number, number, number];
  const bin = (Math.atan2(direction[0], direction[2]) + Math.PI) / (2 * Math.PI) * 16 - 0.5;
  const i = Math.floor(bin);
  const a = skull.hairline[(i + 16) % 16] as number;
  const b = skull.hairline[(i + 17) % 16] as number;
  const line = a * (1 - (bin - i)) + b * (bin - i);
  return Math.min(Math.max((direction[1] - line) / 0.12, 0), 1);
}

function childPoint(data: StrandHairData, child: number, t: number, lengthScale: number): Point {
  const w0 = data.childW0[child] as number;
  const w1 = data.childW1[child] as number;
  const weights = [w0, w1, 1 - w0 - w1];
  const guides = [data.childG0[child], data.childG1[child], data.childG2[child]] as const;
  const points = guides.map((guide) => guideAt(data, guide as number, t * lengthScale));
  const p: [number, number, number] = [0, 0, 0];
  for (let j = 0; j < 3; j++) {
    for (let axis = 0; axis < 3; axis++) {
      p[axis] += (points[j]?.[axis] as number) * (weights[j] as number);
    }
  }
  const clump = data.clump * t;
  for (let axis = 0; axis < 3; axis++) p[axis] += ((points[0]?.[axis] as number) - p[axis]) * clump;
  if (data.frizz > 0) {
    const seed = data.childSeed[child] as number;
    const frequency = 2 + 3 * hairRand(seed, 8);
    const sa = Math.sin(2 * Math.PI * (frequency * t + hairRand(seed, 0)));
    const cb = Math.cos(2 * Math.PI * (frequency * t + hairRand(seed, 1)));
    for (let axis = 0; axis < 3; axis++) {
      p[axis] += data.frizz * t * (sa * (hairRand(seed, 2 + axis) * 2 - 1) +
        cb * (hairRand(seed, 5 + axis) * 2 - 1));
    }
  }
  return p;
}

function buildTier(data: StrandHairData, tier: number): TierGeometry {
  const lod = data.lods[tier];
  if (!lod) throw new Error(`missing tier ${tier}`);
  const vertices = lod.segments + 1;
  const xyz = new Float32Array(lod.strands * vertices * 3);
  for (let strand = 0; strand < lod.strands; strand++) {
    const lengthScale = lod.source === 1 ? 1 :
      (data.childSeed[strand] as number) / 2 ** 32 < hairlineDensity(data, strand)
        ? data.childLengthScale[strand] as number : 0.06;
    for (let vertex = 0; vertex < vertices; vertex++) {
      const t = vertex / lod.segments;
      const point = lod.source === 1
        ? guideAt(data, strand, t)
        : childPoint(data, strand, t, lengthScale);
      const offset = (strand * vertices + vertex) * 3;
      xyz[offset] = point[0];
      xyz[offset + 1] = point[1];
      xyz[offset + 2] = point[2];
    }
  }
  return { strands: lod.strands, vertices, xyz };
}

function geometryBounds(geometry: TierGeometry): Bounds {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < geometry.xyz.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis] as number, geometry.xyz[i + axis] as number);
      max[axis] = Math.max(max[axis] as number, geometry.xyz[i + axis] as number);
    }
  }
  const centre = min.map((value, axis) => (value + (max[axis] as number)) * 0.5) as [number, number, number];
  let radius = 0;
  for (let i = 0; i < geometry.xyz.length; i += 3) {
    radius = Math.max(radius, Math.hypot(
      (geometry.xyz[i] as number) - centre[0],
      (geometry.xyz[i + 1] as number) - centre[1],
      (geometry.xyz[i + 2] as number) - centre[2],
    ));
  }
  return { centre, radius };
}

function project(x: number, y: number, z: number, bounds: Bounds, distance: number, width: number): Projected {
  const denom = Math.max(distance - (z - bounds.centre[2]), 1e-4);
  return {
    x: WIDTH * 0.5 + (x - bounds.centre[0]) * FOCAL / denom,
    y: HEIGHT * 0.5 - (y - bounds.centre[1]) * FOCAL / denom,
    px: width * FOCAL / denom,
  };
}

function cropFor(geometry: TierGeometry, bounds: Bounds, distance: number): Crop {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < geometry.xyz.length; i += 3) {
    const p = project(geometry.xyz[i] as number, geometry.xyz[i + 1] as number,
      geometry.xyz[i + 2] as number, bounds, distance, 0);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const x = Math.max(0, Math.floor(minX - 3));
  const y = Math.max(0, Math.floor(minY - 3));
  return {
    x,
    y,
    width: Math.max(1, Math.min(WIDTH - x, Math.ceil(maxX + 3) - x)),
    height: Math.max(1, Math.min(HEIGHT - y, Math.ceil(maxY + 3) - y)),
  };
}

function endpoint(rule: Rule, physicalPx: number, rootPx: number, hash: number): { width: number; alpha: number } {
  if (rule === "ideal") return { width: Math.max(physicalPx, 1), alpha: Math.min(physicalPx, 1) };
  const keepFraction = Math.min(rootPx, 1);
  if (hash > keepFraction) return { width: 0, alpha: 0 };
  const compensated = physicalPx / Math.max(keepFraction, 1e-4);
  const width = Math.max(compensated, 2);
  return { width, alpha: Math.min(compensated / width, 1) };
}

function addSegment(
  samples: Float32Array,
  crop: Crop,
  a: Projected,
  b: Projected,
  aStyle: { width: number; alpha: number },
  bStyle: { width: number; alpha: number },
  rule: Rule,
  strandThreshold: number,
): void {
  if (aStyle.alpha <= 0 && bStyle.alpha <= 0) return;
  const maxRadius = Math.max(aStyle.width, bStyle.width) * 0.5;
  const sx0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - maxRadius - crop.x) * SAMPLES));
  const sy0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - maxRadius - crop.y) * SAMPLES));
  const sx1 = Math.min(crop.width * SAMPLES - 1,
    Math.ceil((Math.max(a.x, b.x) + maxRadius - crop.x) * SAMPLES));
  const sy1 = Math.min(crop.height * SAMPLES - 1,
    Math.ceil((Math.max(a.y, b.y) + maxRadius - crop.y) * SAMPLES));
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const stride = crop.width * SAMPLES;
  for (let sy = sy0; sy <= sy1; sy++) {
    const py = crop.y + (sy + 0.5) / SAMPLES;
    for (let sx = sx0; sx <= sx1; sx++) {
      const px = crop.x + (sx + 0.5) / SAMPLES;
      const along = lengthSquared > 1e-8
        ? Math.min(Math.max(((px - a.x) * dx + (py - a.y) * dy) / lengthSquared, 0), 1) : 0;
      const qx = a.x + dx * along;
      const qy = a.y + dy * along;
      const width = aStyle.width * (1 - along) + bStyle.width * along;
      if (width <= 0 || Math.hypot(px - qx, py - qy) > width * 0.5) continue;
      const alpha = aStyle.alpha * (1 - along) + bStyle.alpha * along;
      const index = sy * stride + sx;
      if (rule === "ideal") {
        samples[index] = Math.min(1, (samples[index] as number) + alpha);
      } else {
        // A2C uses the same ordered mask for every fragment at an alpha level.
        // Hashed coverage makes the opaque keep/drop decision independent per strand.
        const sample = (sy % SAMPLES) * SAMPLES + (sx % SAMPLES);
        const threshold = rule === "c1-a2c" ? (sample + 0.5) / (SAMPLES * SAMPLES) : strandThreshold;
        if (threshold < alpha) samples[index] = 1;
      }
    }
  }
}

function raster(
  data: StrandHairData,
  tier: number,
  geometry: TierGeometry,
  bounds: Bounds,
  distance: number,
  rule: Rule,
  crop: Crop,
): Raster {
  const samples = new Float32Array(crop.width * crop.height * SAMPLES * SAMPLES);
  const lod = data.lods[tier];
  if (!lod) throw new Error(`missing LOD ${tier}`);
  const width = data.baseWidth * lod.widthScale;
  for (let strand = 0; strand < geometry.strands; strand++) {
    const base = strand * geometry.vertices * 3;
    const root = project(geometry.xyz[base] as number, geometry.xyz[base + 1] as number,
      geometry.xyz[base + 2] as number, bounds, distance, width);
    const hash = keepHash(strand);
    const strandThreshold = coverageHash(data, tier, strand);
    let a = root;
    let aStyle = endpoint(rule, root.px, root.px, hash);
    for (let vertex = 1; vertex < geometry.vertices; vertex++) {
      const offset = base + vertex * 3;
      const t = vertex / (geometry.vertices - 1);
      const b = project(geometry.xyz[offset] as number, geometry.xyz[offset + 1] as number,
        geometry.xyz[offset + 2] as number, bounds, distance, width * (1 + (data.tipWidth - 1) * t));
      const bStyle = endpoint(rule, b.px, root.px, hash);
      addSegment(samples, crop, a, b, aStyle, bStyle, rule, strandThreshold);
      a = b;
      aStyle = bStyle;
    }
  }
  return { crop, samples };
}

function pixelCoverage(image: Raster, pixel: number): number {
  const width = image.crop.width * SAMPLES;
  const x = pixel % image.crop.width;
  const y = Math.floor(pixel / image.crop.width);
  let sum = 0;
  for (let sy = 0; sy < SAMPLES; sy++) {
    for (let sx = 0; sx < SAMPLES; sx++) {
      sum += image.samples[(y * SAMPLES + sy) * width + x * SAMPLES + sx] as number;
    }
  }
  return sum / (SAMPLES * SAMPLES);
}

function metrics(image: Raster, silhouette: Uint8Array): { fill: number; holes: number } {
  let count = 0;
  let fill = 0;
  let holes = 0;
  for (let pixel = 0; pixel < silhouette.length; pixel++) {
    if (!silhouette[pixel]) continue;
    const value = pixelCoverage(image, pixel);
    count++;
    fill += value;
    holes += value < 0.5 ? 1 : 0;
  }
  return { fill: fill / count, holes: holes / count };
}

function silhouetteOf(ideal: Raster): Uint8Array {
  const mask = new Uint8Array(ideal.crop.width * ideal.crop.height);
  // The opaque-interior contour is fixed from ideal L0, independent of rule/tier.
  // Lower-coverage pixels are the 4x-MSAA edge fringe, not silhouette interior.
  for (let pixel = 0; pixel < mask.length; pixel++) mask[pixel] = pixelCoverage(ideal, pixel) >= 0.9 ? 1 : 0;
  return mask;
}

function temporalCoverageChange(a: Raster, b: Raster, silhouette: Uint8Array): number {
  let change = 0;
  let count = 0;
  for (let pixel = 0; pixel < silhouette.length; pixel++) {
    if (!silhouette[pixel]) continue;
    change += Math.abs(pixelCoverage(a, pixel) - pixelCoverage(b, pixel));
    count++;
  }
  return change / count;
}

function continuity(data: StrandHairData, tier: number, geometry: TierGeometry, bounds: Bounds, distance: number, rule: Rule): number {
  const lod = data.lods[tier];
  if (!lod) return 0;
  const width = data.baseWidth * lod.widthScale;
  let broken = 0;
  for (let strand = 0; strand < geometry.strands; strand++) {
    const base = strand * geometry.vertices * 3;
    const root = project(geometry.xyz[base] as number, geometry.xyz[base + 1] as number,
      geometry.xyz[base + 2] as number, bounds, distance, width);
    const hash = keepHash(strand);
    let seenDrawn = false;
    let seenDropAfterDrawn = false;
    let hasBreak = false;
    for (let vertex = 0; vertex < geometry.vertices; vertex++) {
      const offset = base + vertex * 3;
      const t = vertex / (geometry.vertices - 1);
      const p = project(geometry.xyz[offset] as number, geometry.xyz[offset + 1] as number,
        geometry.xyz[offset + 2] as number, bounds, distance, width * (1 + (data.tipWidth - 1) * t));
      const alpha = endpoint(rule, p.px, root.px, hash).alpha;
      const drawn = rule === "hashed" ? coverageHash(data, tier, strand) < alpha : alpha > 0;
      if (drawn && seenDropAfterDrawn) hasBreak = true;
      if (!drawn && seenDrawn) seenDropAfterDrawn = true;
      if (drawn) seenDrawn = true;
    }
    if (hasBreak) broken++;
  }
  return broken / geometry.strands;
}

async function loadData(name: string): Promise<StrandHairData> {
  const bytes = await readFile(join(process.cwd(), "apps/ui-xr/public/generated-humanoids", name));
  return parseStrandHair(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

export async function measureCoverage(): Promise<CoverageMetric[]> {
  const rows: CoverageMetric[] = [];
  for (const name of GROOM_NAMES) {
    const data = await loadData(name);
    const geometries = data.lods.map((_lod, tier) => buildTier(data, tier));
    const bounds = geometryBounds(geometries[0] as TierGeometry);
    for (const distance of DISTANCES) {
      const crop = cropFor(geometries[0] as TierGeometry, bounds, distance);
      const ideal = raster(data, 0, geometries[0] as TierGeometry, bounds, distance, "ideal", crop);
      const silhouette = silhouetteOf(ideal);
      for (let tier = 0; tier < data.lods.length; tier++) {
        const geometry = geometries[tier] as TierGeometry;
        for (const rule of ["c1-a2c", "hashed"] as const) {
          const image = raster(data, tier, geometry, bounds, distance, rule, crop);
          const farther = raster(data, tier, geometry, bounds, distance + 0.01, rule, crop);
          const result = metrics(image, silhouette);
          rows.push({
            groom: basename(name), tier, distance, rule,
            fill: result.fill,
            holeShare: result.holes,
            continuityBreakShare: continuity(data, tier, geometry, bounds, distance, rule),
            temporalChange: temporalCoverageChange(image, farther, silhouette),
          });
        }
      }
    }

  }
  return rows;
}

function fixed(value: number): string {
  return value.toFixed(4);
}

async function main(): Promise<void> {
  const measured = await measureCoverage();
  console.log("| groom | tier | m | rule | fill | holes | breaks | temporal |");
  console.log("|---|---:|---:|---|---:|---:|---:|---:|");
  for (const row of measured) {
    console.log(`| ${row.groom} | ${row.tier} | ${row.distance} | ${row.rule} | ${fixed(row.fill)} | ${fixed(row.holeShare)} | ${fixed(row.continuityBreakShare)} | ${fixed(row.temporalChange)} |`);
  }
  console.log("SWITCH_THRESHOLDS=REAL_APP_MATTE_ONLY");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
