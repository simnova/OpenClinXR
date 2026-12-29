// A23 S1 validator: compare the rebuilt canonical CXRC binary against the
// PRODUCTION TS reader (parseStrandHair from @openclinxr/xr-strand-hair +
// hairlineDensity, hair-root-coverage.ts in @xr-scene-lib/hair-light) and an independent TS port of the shipped vertex
// shader's hairStrandPoint (guide sampling incl. the s=1 endpoint clamp,
// clump, PCG frizz, capsule body projection), transformed by the browser
// strand matrixWorld exported by the parity capture.
// Usage:
//   tsx validate_canonical.mts --cxrhair F --guides-bin SETTLED.bin \
//     --export-json guides-info.json --canonical K.bin --out RESULT.json
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../../..");
const { parseStrandHair } = await import("@openclinxr/xr-strand-hair");
const { hairlineDensity } = await import(
  path.join(repo, "packages/openclinxr/xr-scene-lib/hair-light/src/strand-hair/hair-root-coverage.ts"));

function arg(name: string): string {
  const i = process.argv.indexOf(name);
  if (i < 0 || i + 1 >= process.argv.length) throw new Error(`missing ${name}`);
  return process.argv[i + 1] as string;
}
const cxrhairPath = arg("--cxrhair");
const guidesBinPath = arg("--guides-bin");
const exportJsonPath = arg("--export-json");
const canonicalPath = arg("--canonical");
const outPath = arg("--out");

const data = parseStrandHair((await readFile(cxrhairPath)).buffer as ArrayBuffer);
const settledRaw = await readFile(guidesBinPath);
const settled = new Float32Array(settledRaw.buffer, settledRaw.byteOffset, settledRaw.byteLength / 4);
const P = data.pointsPerGuide;
if (settled.length !== data.guideCount * P * 4) throw new Error("settled guides size mismatch");
const exportJson = JSON.parse(await readFile(exportJsonPath, "utf8")) as Record<string, unknown>;
const capsulesInfo = (exportJson["capsulesInfo"] ?? {}) as Record<string, unknown>;
const packed = (capsulesInfo["packed"] ?? []) as number[];
const bodyProjection = Number(capsulesInfo["bodyProjection"] ?? 0);
const useCapsules = bodyProjection >= 0.5 && packed.length >= 7;
const capsules: number[][] = [];
for (let i = 0; i + 6 < packed.length; i += 7) capsules.push(packed.slice(i, i + 7));
const groomMatrix = capsulesInfo["groomMatrixWorld"] as number[];
if (!Array.isArray(groomMatrix) || groomMatrix.length !== 16) throw new Error("no groomMatrixWorld in export json");

// --- production resolved lengths (every child) ---
const lod0 = data.lods[0] as NonNullable<typeof data.lods[number]>;
const nStr = lod0.strands;
const resolved = new Float64Array(nStr);
let overrideBranchCount = 0;
let overrideResolvedCount = 0;
const overriddenIdx: number[] = [];
for (let c = 0; c < nStr; c++) {
  const dens = hairlineDensity(data, c);
  const branch = (data.childSeed[c] as number) / 2 ** 32 < dens;
  const len = branch ? (data.childLengthScale[c] as number) : 0.06;
  resolved[c] = len;
  if (!branch) { overrideBranchCount++; overriddenIdx.push(c); }
  if (len !== (data.childLengthScale[c] as number)) overrideResolvedCount++;
}
const resolvedSha = createHash("sha256").update(Buffer.from(resolved.buffer)).digest("hex");

// --- canonical binary ---
const canBuf = await readFile(canonicalPath);
const canSha = createHash("sha256").update(canBuf).digest("hex");
const canView = new DataView(canBuf.buffer, canBuf.byteOffset, canBuf.byteLength);
const childCount = canView.getUint32(8, true);
const pointsPerChild = canView.getUint32(12, true);
const records = new Float32Array(canBuf.buffer, canBuf.byteOffset + 128, childCount * pointsPerChild * 5);

// --- independent TS port of shader hairStrandPoint ---
function pcg(v0: number): number {
  let v = (Math.imul(v0, 747796405) + 2891336453) >>> 0;
  const word = Math.imul((((v >>> ((v >>> 28) + 4)) ^ v) >>> 0), 277803737) >>> 0;
  v = word;
  return ((v >>> 22) ^ v) >>> 0;
}
function rand01(seed: number, k: number): number {
  return pcg((seed ^ Math.imul(k, 0x9e3779b9)) >>> 0) / 4294967296;
}
// Shader hairGuideAt verbatim semantics: fi=floor(x) BEFORE clamping i0.
function guideAtShader(guide: number, s: number, guidesArr: Float32Array, ppc: number): [number, number, number] {
  const x = Math.min(Math.max(s, 0), 1) * (ppc - 1);
  const fi = Math.floor(x);
  const i0 = Math.min(fi, ppc - 2);
  const f = x - fi;
  const base = (guide * ppc + i0) * 4;
  return [
    (guidesArr[base] as number) * (1 - f) + (guidesArr[base + 4] as number) * f,
    (guidesArr[base + 1] as number) * (1 - f) + (guidesArr[base + 5] as number) * f,
    (guidesArr[base + 2] as number) * (1 - f) + (guidesArr[base + 6] as number) * f,
  ];
}
function guideFreeAtShader(guide: number, s: number, guidesArr: Float32Array, ppc: number): number {
  const x = Math.min(Math.max(s, 0), 1) * (ppc - 1);
  const fi = Math.floor(x);
  const i0 = Math.min(fi, ppc - 2);
  const f = x - fi;
  const base = (guide * ppc + i0) * 4;
  return (guidesArr[base + 3] as number) * (1 - f) + (guidesArr[base + 7] as number) * f;
}
function projectBody(pIn: [number, number, number], free = 1): [number, number, number] {
  if (!useCapsules) return pIn;
  const p: [number, number, number] = [...pIn];
  for (let pass = 0; pass < 2; pass++) {
    for (const cap of capsules) {
      const a = cap.slice(0, 3) as [number, number, number];
      const b = cap.slice(3, 6) as [number, number, number];
      const radius = cap[6] as number;
      const ab: [number, number, number] = [(b[0] as number) - (a[0] as number), (b[1] as number) - (a[1] as number), (b[2] as number) - (a[2] as number)];
      const ab2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
      const u = ab2 > 1e-12 ? Math.min(Math.max(((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / ab2, 0), 1) : 0;
      const q: [number, number, number] = [a[0] + ab[0] * u, a[1] + ab[1] * u, a[2] + ab[2] * u];
      let d: [number, number, number] = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
      let dl = Math.hypot(d[0], d[1], d[2]);
      if (dl < radius) {
        if (dl < 1e-8) {
          d = Math.abs(ab[0] as number) < Math.abs(ab[1] as number) ? [0, -(ab[2] as number), ab[1] as number] : [-(ab[2] as number), 0, ab[0] as number];
          dl = Math.max(Math.hypot(d[0], d[1], d[2]), 1);
        }
        p[0] = q[0] + d[0] * (radius / dl); p[1] = q[1] + d[1] * (radius / dl); p[2] = q[2] + d[2] * (radius / dl);
      }
    }
  }
  let tw = Math.min(Math.max(free / 0.15, 0), 1);
  tw = tw * tw * (3 - 2 * tw);
  if (tw <= 0) return [...pIn];
  if (tw < 1) return [0, 1, 2].map((a) => (pIn[a] as number) + ((p[a] as number) - (pIn[a] as number)) * tw) as [number, number, number];
  return p;
}
function strandPointGroom(c: number, t: number): [number, number, number] {
  const w0 = data.childW0[c] as number, w1 = data.childW1[c] as number, w2 = 1 - w0 - w1;
  const s = t * (resolved[c] as number);
  const p0 = guideAtShader(data.childG0[c] as number, s, settled, P);
  const p1 = guideAtShader(data.childG1[c] as number, s, settled, P);
  const p2 = guideAtShader(data.childG2[c] as number, s, settled, P);
  const p: [number, number, number] = [
    w0 * p0[0] + w1 * p1[0] + w2 * p2[0],
    w0 * p0[1] + w1 * p1[1] + w2 * p2[1],
    w0 * p0[2] + w1 * p1[2] + w2 * p2[2],
  ];
  const ct = data.clump * t;
  p[0] += (p0[0] - p[0]) * ct; p[1] += (p0[1] - p[1]) * ct; p[2] += (p0[2] - p[2]) * ct;
  if (data.frizz > 0) {
    const seed = data.childSeed[c] as number;
    const freq = 2 + 3 * rand01(seed, 8);
    const sa = Math.sin(2 * Math.PI * (freq * t + rand01(seed, 0)));
    const cb = Math.cos(2 * Math.PI * (freq * t + rand01(seed, 1)));
    const amp = data.frizz * t;
    for (let a = 0; a < 3; a++) {
      p[a] = (p[a] as number) + amp * (sa * (rand01(seed, 2 + a) * 2 - 1) + cb * (rand01(seed, 5 + a) * 2 - 1));
    }
  }
  const free = w0 * guideFreeAtShader(data.childG0[c] as number, s, settled, P)
    + w1 * guideFreeAtShader(data.childG1[c] as number, s, settled, P)
    + w2 * guideFreeAtShader(data.childG2[c] as number, s, settled, P);
  return projectBody(p, free);
}
function toWorld(p: [number, number, number]): [number, number, number] {
  const m = groomMatrix;
  return [
    (m[0] as number) * p[0] + (m[4] as number) * p[1] + (m[8] as number) * p[2] + (m[12] as number),
    (m[1] as number) * p[0] + (m[5] as number) * p[1] + (m[9] as number) * p[2] + (m[13] as number),
    (m[2] as number) * p[0] + (m[6] as number) * p[1] + (m[10] as number) * p[2] + (m[14] as number),
  ];
}

// sample selection: even 256 + overridden spread + lowest canonical tip-y (shoulder-projecting)
const sample = new Set<number>();
const even = (arr: number[], n: number): void => {
  if (arr.length === 0) return;
  for (let i = 0; i < n; i++) sample.add(arr[Math.floor((i * arr.length) / n)] as number);
};
even(Array.from({ length: nStr }, (_, i) => i), 256);
even(overriddenIdx, 128);
const tipY: Array<[number, number]> = [];
for (let c = 0; c < nStr; c++) {
  const b = (c * pointsPerChild + pointsPerChild - 1) * 5;
  tipY.push([records[b + 1] as number, c]);
}
tipY.sort((a, b) => a[0] - b[0]);
for (let i = 0; i < Math.min(128, tipY.length); i++) sample.add((tipY[i] as [number, number])[1]);

let maxErrM = 0, sumErrM = 0, nPtsChecked = 0, maxRelRadiusErr = 0;
let worst: { child: number; point: number; errMm: number } | null = null;
for (const c of [...sample].sort((a, b) => a - b)) {
  for (let j = 0; j < pointsPerChild; j++) {
    const t = pointsPerChild > 1 ? j / (pointsPerChild - 1) : 0;
    const w = toWorld(strandPointGroom(c, t));
    const b = (c * pointsPerChild + j) * 5;
    const err = Math.hypot(w[0] - (records[b] as number), w[1] - (records[b + 1] as number), w[2] - (records[b + 2] as number));
    if (err > maxErrM) { maxErrM = err; worst = { child: c, point: j, errMm: err * 1000 }; }
    sumErrM += err; nPtsChecked++;
    const rExp = 0.5 * data.baseWidth * lod0.widthScale * (data.childWidthScale[c] as number) * ((1 - t) + t * data.tipWidth);
    const rCan = records[b + 3] as number;
    maxRelRadiusErr = Math.max(maxRelRadiusErr, Math.abs(rExp - rCan) / rExp);
  }
}

// synthetic s=1 endpoint: 5-point guide x = 0,10,20,30,40 along x
const synthGuides = new Float32Array(5 * 4);
for (let i = 0; i < 5; i++) { synthGuides[i * 4] = i * 10; synthGuides[i * 4 + 3] = i / 4; }
const endpoint = guideAtShader(0, 1, synthGuides, 5);

const result = {
  cxrhair: cxrhairPath, canonical: canonicalPath, canonicalSha256: canSha,
  childCount, pointsPerChild, segments: pointsPerChild - 1,
  productionResolvedLengths: {
    overrideBranchCount, overrideResolvedDifferFromScaleCount: overrideResolvedCount,
    resolvedSha256F64: resolvedSha,
    lengthScaleEq1Count: Array.from(data.childLengthScale.slice(0, nStr)).filter((v) => v === 1).length,
    lengthScaleMax: Math.max(...Array.from(data.childLengthScale.slice(0, nStr))),
  },
  centrelineCheck: {
    sampledChildren: sample.size, pointsChecked: nPtsChecked,
    maxErrMm: maxErrM * 1000, meanErrMm: (sumErrM / Math.max(1, nPtsChecked)) * 1000,
    worst, maxRelRadiusErr,
    includesOverridden: overriddenIdx.filter((c) => sample.has(c)).length,
    includesLowestTip128: tipY.slice(0, 128).filter(([, c]) => sample.has(c)).length,
  },
  syntheticEndpointS1: { guideXAtS1ShaderSemantics: endpoint[0], note: "shader hairGuideAt: fi=floor(x)=P-1, i0=P-2, f=0 -> point P-2 (30); mathematical childPoint guideAt gives P-1 (40). Unreachable in these grooms (lengthScaleMax<1, no s==1)." },
  bodyProjectionAppliedTs: useCapsules, capsuleCount: capsules.length,
};
await writeFile(outPath, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
