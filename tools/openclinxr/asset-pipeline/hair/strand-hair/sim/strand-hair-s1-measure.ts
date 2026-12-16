/** Headless S1 strand-hair quality and cost measurements (no renderer/browser).
 * Usage: pnpm exec tsx tools/openclinxr/evidence/strand-hair-s1-measure.ts
 *   --variants none,straightened,calibrated --only nurse,parent,ob,pony
 *   [--out "$OPENCLINXR_JOB_TMP/result.json"]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { Matrix4 } from "three";
import { parseStrandHair, type StrandHairData } from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-file.js";
import { StrandHairSim, type StrandHairSimOptions } from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-sim.js";
import {
  STRAND_HAIR_SIM_TOPOLOGY,
  strandHairSimLod,
  strandHairSimTopology,
} from "../../../../../../packages/openclinxr/xr-scene/src/strand-hair/strand-hair-sim-lod.js";

type Vec3 = [number, number, number];
type PreloadVariant = "none" | "straightened" | "calibrated" | "root-preserving";
type ShapeMetrics = {
  tipMeanMm: number; tipMaxMm: number;
  secondDifferenceMeanMm: number; secondDifferenceEnergy: number; turn25Share: number;
  neighbourDivergenceMeanDeg: number;
  rootTangentMeanDegFromRest: number; rootTangentMaxDegFromRest: number;
  jitterMeanMmPerFrame: number; jitterMaxMmPerFrame: number;
};

const ROOT = resolve(import.meta.dirname, "../../../../../..");
const L1 = process.argv.includes("--l1");
const DEFAULT_INPUTS: Record<string, string> = {
  nurse: "apps/ui-xr/public/generated-humanoids/mpfb-clinical-nurse-adult.cxrhair",
  parent: "apps/ui-xr/public/generated-humanoids/mpfb-peds-parent-aisha.cxrhair",
  ob: "apps/ui-xr/public/generated-humanoids/mpfb-ob-patient-aisha.cxrhair",
  pony: "/Volumes/files/openclinxr-assets/store/hair-harvest-2026-12-15/hw2d/groom/pony-d2/hair.cxrhair",
};

function arg(name: string): string | undefined { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; }
function readHair(path: string): StrandHairData {
  const bytes = readFileSync(path);
  return parseStrandHair(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}
function point(a: ArrayLike<number>, guide: number, i: number, p: number): Vec3 {
  const b = (guide * p + i) * 4;
  return [a[b] as number, a[b + 1] as number, a[b + 2] as number];
}
function flatPoint(a: ArrayLike<number>, i: number): Vec3 { const b = i * 4; return [a[b] as number, a[b + 1] as number, a[b + 2] as number]; }
function sub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function len(v: Vec3): number { return Math.hypot(v[0], v[1], v[2]); }
function distance(a: Vec3, b: Vec3): number { return len(sub(a, b)); }
function angleDeg(a: Vec3, b: Vec3): number {
  const d = len(a) * len(b); if (d <= 1e-12) return 0;
  const c = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / d));
  return Math.acos(c) * 180 / Math.PI;
}
function guideTangents(points: ArrayLike<number>, guide: number, p: number): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 1; i < p; i++) out.push(sub(point(points, guide, i, p), point(points, guide, i - 1, p)));
  return out;
}
function childPartnerPairs(data: StrandHairData): Array<[number, number]> {
  const packed = new Set<number>();
  for (let c = 0; c < data.childCount; c++) {
    const gs = [data.childG0[c] as number, data.childG1[c] as number, data.childG2[c] as number];
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) {
      const lo = Math.min(gs[a] as number, gs[b] as number), hi = Math.max(gs[a] as number, gs[b] as number);
      if (lo !== hi) packed.add(lo * 65536 + hi);
    }
  }
  return [...packed].map((v) => [Math.floor(v / 65536), v % 65536]);
}
function staticMetrics(data: StrandHairData, points: Float32Array, rest: Float32Array): Omit<ShapeMetrics, "jitterMeanMmPerFrame" | "jitterMaxMmPerFrame"> {
  const { guideCount: g, pointsPerGuide: p } = data;
  const tips: number[] = [], seconds: number[] = [], segmentLengths: number[] = [], roots: number[] = [];
  let sharp = 0, turns = 0;
  for (let guide = 0; guide < g; guide++) {
    tips.push(distance(point(points, guide, p - 1, p), point(rest, guide, p - 1, p)));
    const tangent = guideTangents(points, guide, p), restTangent = guideTangents(rest, guide, p);
    for (const segment of tangent) segmentLengths.push(len(segment));
    roots.push(angleDeg(tangent[0] as Vec3, restTangent[0] as Vec3));
    for (let i = 1; i < tangent.length; i++) {
      const a = tangent[i - 1] as Vec3, b = tangent[i] as Vec3;
      seconds.push(len(sub(b, a))); if (angleDeg(a, b) > 25) sharp++; turns++;
    }
  }
  const divergence: number[] = [];
  for (const [a, b] of childPartnerPairs(data)) {
    const at = guideTangents(points, a, p), bt = guideTangents(points, b, p);
    for (let i = 0; i < at.length; i++) divergence.push(angleDeg(at[i] as Vec3, bt[i] as Vec3));
  }
  const mean = (v: number[]): number => v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0;
  const meanSquare = (v: number[]): number => v.length ? v.reduce((s, x) => s + x * x, 0) / v.length : 0;
  return {
    tipMeanMm: mean(tips) * 1000, tipMaxMm: Math.max(0, ...tips) * 1000,
    secondDifferenceMeanMm: mean(seconds) * 1000,
    secondDifferenceEnergy: meanSquare(seconds) / Math.max(meanSquare(segmentLengths), 1e-12),
    turn25Share: turns ? sharp / turns : 0,
    neighbourDivergenceMeanDeg: mean(divergence),
    rootTangentMeanDegFromRest: mean(roots), rootTangentMaxDegFromRest: Math.max(0, ...roots),
  };
}
function makeSim(data: StrandHairData, preload: PreloadVariant): StrandHairSim {
  return new StrandHairSim(data, {
    wind: 0,
    gravity: true,
    preload,
    ...(L1 ? strandHairSimTopology(data) : {}),
  } as StrandHairSimOptions);
}
function frame(sim: StrandHairSim): Float32Array {
  const out = new Float32Array(sim.guideCount * sim.pointsPerGuide * 4); sim.writeHeadLocal(out); return out;
}
function advance(sim: StrandHairSim, start: number, count: number, matrixAt: (frame: number) => Matrix4) {
  const l1Profile = strandHairSimLod(1, sim);
  let previous: Float32Array | null = null, last = frame(sim), sum = 0, n = 0, max = 0;
  for (let f = 0; f < count; f++) {
    const absoluteFrame = start + f;
    if (!L1 || (absoluteFrame + 1) % (l1Profile?.cadence ?? 1) === 0) {
      const cadence = L1 ? (l1Profile?.cadence ?? 1) : 1;
      sim.step(
        matrixAt(f), cadence / 60, absoluteFrame / 60, undefined,
        L1 ? (l1Profile?.substepHz ?? 180) : 180,
      );
    }
    last = frame(sim);
    if (previous) for (let i = 0; i < sim.guideCount * sim.pointsPerGuide; i++) {
      const d = distance(flatPoint(last, i), flatPoint(previous, i)); sum += d; n++; if (d > max) max = d;
    }
    previous = last;
  }
  return { last, jitterMean: n ? sum / n : 0, jitterMax: max };
}
function shapeWithJitter(data: StrandHairData, sim: StrandHairSim, observed: ReturnType<typeof advance>): ShapeMetrics {
  return { ...staticMetrics(data, observed.last, sim.restHeadLocal), jitterMeanMmPerFrame: observed.jitterMean * 1000, jitterMaxMmPerFrame: observed.jitterMax * 1000 };
}
function stillGate(data: StrandHairData, preload: PreloadVariant): ShapeMetrics {
  const sim = makeSim(data, preload), identity = new Matrix4();
  advance(sim, 0, 120, () => identity);
  return shapeWithJitter(data, sim, advance(sim, 120, 60, () => identity));
}
function releasedGate(data: StrandHairData, preload: PreloadVariant): ShapeMetrics {
  const sim = makeSim(data, preload), identity = new Matrix4();
  advance(sim, 0, 180, () => identity);
  advance(sim, 180, 60, (f) => { const t = (f + 1) / 60; return new Matrix4().makeRotationY(Math.PI / 3 * t).multiply(new Matrix4().makeRotationX(Math.PI / 9 * t)); });
  advance(sim, 240, 60, (f) => { const t = 1 - (f + 1) / 60; return new Matrix4().makeRotationY(Math.PI / 3 * t).multiply(new Matrix4().makeRotationX(Math.PI / 9 * t)); });
  advance(sim, 300, 60, () => identity);
  return shapeWithJitter(data, sim, advance(sim, 360, 60, () => identity));
}
function pcgHash(input: number): number { const v = (Math.imul(input, 747796405) + 2891336453) >>> 0; const word = Math.imul((((v >>> ((v >>> 28) + 4)) ^ v) >>> 0), 277803737) >>> 0; return ((word >>> 22) ^ word) >>> 0; }
function rand01(seed: number, k: number): number { return pcgHash((seed ^ Math.imul(k, 0x9E3779B9)) >>> 0) / 4294967296; }
function guideAt(points: Float32Array, data: StrandHairData, guide: number, s: number): Vec3 {
  const x = Math.max(0, Math.min(1, s)) * (data.pointsPerGuide - 1), i = Math.min(Math.floor(x), data.pointsPerGuide - 2), f = x - i;
  const a = point(points, guide, i, data.pointsPerGuide), b = point(points, guide, i + 1, data.pointsPerGuide);
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
/** Exact CPU equivalent of the runtime child shader, for the 2% collision sample. */
export function runtimeChildPoint(data: StrandHairData, guides: Float32Array, child: number, t: number): Vec3 {
  const w0 = data.childW0[child] as number, w1 = data.childW1[child] as number, w2 = 1 - w0 - w1;
  const s = t * (data.childLengthScale[child] as number);
  const p0 = guideAt(guides, data, data.childG0[child] as number, s), p1 = guideAt(guides, data, data.childG1[child] as number, s), p2 = guideAt(guides, data, data.childG2[child] as number, s);
  const p: Vec3 = [w0 * p0[0] + w1 * p1[0] + w2 * p2[0], w0 * p0[1] + w1 * p1[1] + w2 * p2[1], w0 * p0[2] + w1 * p1[2] + w2 * p2[2]];
  p[0] += (p0[0] - p[0]) * data.clump * t; p[1] += (p0[1] - p[1]) * data.clump * t; p[2] += (p0[2] - p[2]) * data.clump * t;
  if (data.frizz > 0) {
    const seed = data.childSeed[child] as number, freq = 2 + 3 * rand01(seed, 8);
    const sa = Math.sin(2 * Math.PI * (freq * t + rand01(seed, 0))), cb = Math.cos(2 * Math.PI * (freq * t + rand01(seed, 1)));
    for (let axis = 0; axis < 3; axis++) p[axis] += data.frizz * t * (sa * (rand01(seed, 2 + axis) * 2 - 1) + cb * (rand01(seed, 5 + axis) * 2 - 1));
  }
  return p;
}
export function sampledChildren2Percent(data: StrandHairData): Uint32Array {
  const wanted = Math.max(1, Math.ceil(data.childCount * 0.02));
  const ranked = Array.from({ length: data.childCount }, (_, i) => ({ i, h: pcgHash((data.childSeed[i] as number) ^ i) }));
  ranked.sort((a, b) => a.h - b.h || a.i - b.i); return Uint32Array.from(ranked.slice(0, wanted).map((x) => x.i));
}
function medianStepMs(data: StrandHairData, preload: PreloadVariant, timingSteps: number): number {
  const sim = makeSim(data, preload), identity = new Matrix4();
  const l1Profile = strandHairSimLod(1, data);
  const cadence = L1 ? (l1Profile?.cadence ?? 1) : 1;
  const substepHz = L1 ? (l1Profile?.substepHz ?? 180) : 180;
  for (let i = 0; i < 60; i++) sim.step(identity, cadence / 60, i * cadence / 60, undefined, substepHz);
  const samples: number[] = [];
  for (let i = 0; i < timingSteps; i++) {
    const start = performance.now();
    sim.step(identity, cadence / 60, (60 + i) * cadence / 60, undefined, substepHz);
    samples.push((performance.now() - start) / cadence);
  }
  samples.sort((a, b) => a - b); return samples[Math.floor(samples.length / 2)] ?? 0;
}
function main(): void {
  const selected = (arg("--variants") ?? "none,straightened,calibrated,root-preserving").split(",") as PreloadVariant[];
  for (const v of selected) if (!["none", "straightened", "calibrated", "root-preserving"].includes(v)) throw new Error(`unknown --variants value ${v}`);
  const only = arg("--only")?.split(",");
  const timingSteps = Math.max(0, Number(arg("--timing-steps") ?? 600));
  const result: Record<string, unknown> = { protocol: { fps: 60, l1: L1, l1Profile: L1 ? "derived per input" : null, topology: L1 ? STRAND_HAIR_SIM_TOPOLOGY : null, stillSeconds: 3, turnYawDeg: 60, turnPitchDeg: 20, releaseSeconds: 1, postReleaseSeconds: 2, timingSteps }, inputs: {} };
  const rows = result.inputs as Record<string, unknown>;
  for (const [name, raw] of Object.entries(DEFAULT_INPUTS).filter(([candidate]) => !only || only.includes(candidate))) {
    const path = raw.startsWith("/") ? raw : resolve(ROOT, raw), data = readHair(path), variants: Record<string, unknown> = {};
    for (const preload of selected) variants[preload] = { still: stillGate(data, preload), released: releasedGate(data, preload), medianStepMs: medianStepMs(data, preload, timingSteps) };
    rows[name] = { path, guideCount: data.guideCount, pointsPerGuide: data.pointsPerGuide, l1Profile: L1 ? strandHairSimLod(1, data) : null, childCount: data.childCount, sampledChildren2Percent: sampledChildren2Percent(data).length, variants };
  }
  const json = `${JSON.stringify(result, null, 2)}\n`, out = arg("--out"); if (out) writeFileSync(out, json); else process.stdout.write(json);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
