// A35 S2 consumer-bound production OD probe: evaluates the ACTUAL production
// GLSL entry points (sharedOdIntegrateFrame / sharedOdIntegrateLocal from
// SHARED_OD_GLSL in the built hair-optical-depth.js — the same functions the
// runtime advRaymarchOdFrame/advRaymarchOdLocal wrappers and the harness
// cluster integration call) with the ACTUAL density texture data each
// consumer uploads (half-float RGBA kappa, identical packing recipe).
// Runtime is evaluated BOTH ways on every run: "fixed" (frame entry fed the
// frame cluster dir) and "broken" (local entry fed the frame cluster dir =
// the A34 advRaymarchOd(gCDir) composition, double conversion). The mode
// argument selects which composition the CURRENT production source in
// strand-hair.ts uses; the probe fails closed if source and mode disagree.
// Also captures the final direction entering the integrator (GPU dir pass
// through the same sharedOdDirFrame/sharedOdDirLocal helpers the entries
// use). ~12,800 corresponding child/node samples per actor/direction,
// independent centre-plane Gauss reference per a34-od-diagnostic.mts.
// Usage: tsx a35-production-od-probe.mts <store> <r27> <outJson> <root> [samples] [broken|fixed]
import { readFileSync, writeFileSync, mkdirSync, readdirSync, } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { DataUtils } from "three";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const OUT = process.argv[4] ?? path.join(STORE, "r35/production-od-probe.json");
const ROOT = process.argv[5] ?? process.cwd();
const SAMPLES = Number(process.argv[6] ?? 12800);
const MODE = (process.argv[7] ?? "fixed") as "broken" | "fixed";
if (MODE !== "broken" && MODE !== "fixed") throw new Error(`mode ${MODE} must be broken|fixed`);
// Served-shader identity: the production source on disk at probe time.
const strandSrcPath = path.join(ROOT, "packages/openclinxr/xr-scene/src/strand-hair/strand-hair.ts");
const odSrcPath = path.join(ROOT, "packages/openclinxr/xr-scene/src/strand-hair/hair-optical-depth.ts");
const strandSrc = readFileSync(strandSrcPath, "utf8");
const odSrc = readFileSync(odSrcPath, "utf8");
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
const clusterCallFixed = strandSrc.includes("advRaymarchOdFrame(gCDir0)");
const clusterCallBroken = /advRaymarchOd\(gCDir0\)/.test(strandSrc) && !clusterCallFixed;
if (MODE === "fixed" && !clusterCallFixed) throw new Error("probe mode=fixed but strand-hair.ts cluster calls are not advRaymarchOdFrame(gCDir*) — refusing (stale/mismatched source)");
if (MODE === "broken" && !clusterCallBroken) throw new Error("probe mode=broken but strand-hair.ts no longer has the A34 advRaymarchOd(gCDir*) composition — refusing");
const productionSource = {
  strandHairTsSha256: sha256(strandSrc),
  hairOpticalDepthTsSha256: sha256(odSrc),
  clusterCallFixed, clusterCallBroken,
  clusterCallLines: strandSrc.split("\n").filter((l: string) => l.includes("gCOd") && l.includes("advRaymarchOd")).map((l: string) => l.trim()),
  mode: MODE,
};
console.log("production source", productionSource.clusterCallLines, "mode", MODE);
const dist = (p: string): string => path.join(ROOT, "packages/openclinxr/xr-scene/dist", p);
const fileMod: any = await import(dist("strand-hair/strand-hair-file.js"));
const odMod: any = await import(dist("strand-hair/hair-optical-depth.js"));
const canMod: any = await import(dist("parity/parity-canonical.js"));
const frameMod: any = await import(dist("strand-hair/hair-transport-frame.js"));
const { parseStrandHair, childPointDrawn, bakeHairOcclusion, projectPointOutOfCapsules } = fileMod;
const { buildConservativeDensity, SHARED_OD_STEP_FRACTION, SHARED_OD_GLSL } = odMod;
const { parseCanonicalHair } = canMod;
const { transportFrameFromMatrix4, transformWorldPointToFrame, transformWorldDirToFrame, transformLocalPointToFrame } = frameMod;

const { chromium } = await import(path.join(ROOT, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));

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

// Independent reference (identical algorithm to a34-od-diagnostic.mts).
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
function ownReferenceOd(kappa: Float32Array, g: Grid, o: V3, dirRaw: V3): number {
  const L = Math.hypot(dirRaw[0], dirRaw[1], dirRaw[2]);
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

const ACTORS = [
  { slug: "nurse", groom: path.join(STORE, "r20/new-N/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-nurse-advanced"), canon: path.join(DIR27, "canonical-clinic-nurse-a27.bin"), evcap: path.join(DIR27, "cap-advanced-env1024-nurse-a27-clinic-profile_p") },
  { slug: "robert", groom: path.join(STORE, "r21/new-R/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-robert-advanced"), canon: path.join(DIR27, "canonical-clinic-robert-a27.bin"), evcap: path.join(DIR27, "cap-advanced-env1024-robert-a27-clinic-rear34") },
] as const;

interface ActorData {
  slug: string;
  frame: any;
  gridH: Grid; kappaH: Float32Array;
  gridR: Grid; kappaR: Float32Array;
  originsH: Float32Array; originsR: Float32Array; originsRLocal: Float32Array;
  sampleChild: number[]; sampleNode: number[];
  dirsW: V3[]; dirsF: V3[]; dirsLocalEq: V3[];
}
const actors: ActorData[] = [];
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
  const cPointsF = new Float32Array(nPts * 3);
  const cDiams = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const b = i * 5;
    const pf = transformWorldPointToFrame(frame, [
      hair.records[b] as number, hair.records[b + 1] as number, hair.records[b + 2] as number,
    ]);
    cPointsF[i * 3] = pf[0]; cPointsF[i * 3 + 1] = pf[1]; cPointsF[i * 3 + 2] = pf[2];
    cDiams[i] = 2 * (hair.records[b + 3] as number);
  }
  const canonField = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: cPointsF, diameters: cDiams, cellM: 0.005 });
  const gridH: Grid = canonField.grid;
  const kappaH = new Float32Array(canonField.values.length);
  const volH = gridH.cell ** 3;
  for (let i = 0; i < kappaH.length; i++) kappaH[i] = (canonField.values[i] as number) / volH;
  const occ = bakeHairOcclusion(data, frozen, projection ? { capsulesPacked: packed, enabled: true } : undefined, { groomMatrixWorld: groomM });
  const gridR: Grid = { min: occ.densityMin, cell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz };
  const lod0 = data.lods[0];
  const segs = lod0!.segments;
  if (segs + 1 !== hair.pointsPerChild) throw new Error(`${actor.slug}: points mismatch`);
  const localFramePts = new Float32Array(nPts * 3);
  const localPts = new Float32Array(nPts * 3);
  for (let c = 0; c < hair.childCount; c++) for (let k = 0; k <= segs; k++) {
    let p = childPointDrawn(data, c, k / segs, frozen);
    if (projection) p = projectPointOutOfCapsules(p, packed);
    const pf = transformLocalPointToFrame(frame, p);
    const o = (c * (segs + 1) + k) * 3;
    localFramePts[o] = pf[0]; localFramePts[o + 1] = pf[1]; localFramePts[o + 2] = pf[2];
    localPts[o] = p[0]; localPts[o + 1] = p[1]; localPts[o + 2] = p[2];
  }
  const evFiles = readdirSync(actor.evcap).filter((f: string) => f.endsWith("evidence.json"));
  const ev = JSON.parse(readFileSync(path.join(actor.evcap, evFiles[0] as string), "utf8"));
  const dirsW: V3[] = ev.parity.advancedHair.visibilityClusters.dirs.map((d: V3) => {
    const l = Math.hypot(d[0], d[1], d[2]);
    return [d[0] / l, d[1] / l, d[2] / l] as V3;
  });
  const dirsF: V3[] = dirsW.map((d) => {
    const f = transformWorldDirToFrame(frame, d);
    const l = Math.hypot(f[0], f[1], f[2]);
    return [f[0] / l, f[1] / l, f[2] / l] as V3;
  });
  const nodeCycle = [0, hair.pointsPerChild - 1, Math.floor(hair.pointsPerChild / 2), Math.floor(hair.pointsPerChild / 4), Math.floor((3 * hair.pointsPerChild) / 4)];
  const sampleChild: number[] = [];
  const sampleNode: number[] = [];
  const originsH = new Float32Array(SAMPLES * 3);
  const originsR = new Float32Array(SAMPLES * 3);
  const originsRLocal = new Float32Array(SAMPLES * 3);
  for (let si = 0; si < SAMPLES; si++) {
    const gi = Math.floor(si / 5);
    const child = (gi * 13) % hair.childCount;
    const node = nodeCycle[si % 5] as number;
    sampleChild.push(child); sampleNode.push(node);
    const src = child * hair.pointsPerChild + node;
    originsH[si * 3] = cPointsF[src * 3] as number; originsH[si * 3 + 1] = cPointsF[src * 3 + 1] as number; originsH[si * 3 + 2] = cPointsF[src * 3 + 2] as number;
    originsR[si * 3] = localFramePts[src * 3] as number; originsR[si * 3 + 1] = localFramePts[src * 3 + 1] as number; originsR[si * 3 + 2] = localFramePts[src * 3 + 2] as number;
    originsRLocal[si * 3] = localPts[src * 3] as number; originsRLocal[si * 3 + 1] = localPts[src * 3 + 1] as number; originsRLocal[si * 3 + 2] = localPts[src * 3 + 2] as number;
  }
  // Groom-local equivalents of the frame cluster dirs: dL = normalize(L2F^-1 * dirF).
  const l2f: number[] = frame.localToFrame;
  const invL2F = (() => {
    const [a, b, c, d, e, f, g, h, i] = l2f as unknown as number[];
    const A = e! * i! - f! * h!, B = -(d! * i! - f! * g!), C = d! * h! - e! * g!;
    const det = a! * A + b! * B + c! * C; const s = 1 / det!;
    return [A! * s, (-(b! * i! - c! * h!)) * s, (b! * f! - c! * e!) * s,
      B! * s, (a! * i! - c! * g!) * s, (-(a! * f! - c! * d!)) * s,
      C! * s, (-(a! * h! - b! * g!)) * s, (a! * e! - b! * d!) * s];
  })();
  const dirsLocalEq: V3[] = dirsF.map((df) => {
    const v: V3 = [
      (invL2F[0] as number) * df[0] + (invL2F[1] as number) * df[1] + (invL2F[2] as number) * df[2],
      (invL2F[3] as number) * df[0] + (invL2F[4] as number) * df[1] + (invL2F[5] as number) * df[2],
      (invL2F[6] as number) * df[0] + (invL2F[7] as number) * df[1] + (invL2F[8] as number) * df[2],
    ];
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l] as V3;
  });
  actors.push({
    slug: actor.slug, frame, gridH, kappaH, gridR, kappaR: occ.densityRaw,
    originsH, originsR, originsRLocal, sampleChild, sampleNode, dirsW, dirsF, dirsLocalEq,
  });
  console.log(actor.slug, "fields ready", gridH.nx, gridH.ny, gridH.nz, "/", gridR.nx, gridR.ny, gridR.nz);
}

// Reference ODs (independent, float32 fields) per actor/dir/consumer.
const refs: Record<string, { refH: number[]; refR: number[] }> = {};
for (const a of actors) {
  refs[a.slug] = { refH: [], refR: [] };
  for (let di = 0; di < 4; di++) {
    const dirF = a.dirsF[di] as V3;
    for (let si = 0; si < SAMPLES; si++) {
      refs[a.slug]!.refH.push(ownReferenceOd(a.kappaH, a.gridH, [a.originsH[si * 3] as number, a.originsH[si * 3 + 1] as number, a.originsH[si * 3 + 2] as number], dirF));
    }
    for (let si = 0; si < SAMPLES; si++) {
      refs[a.slug]!.refR.push(ownReferenceOd(a.kappaR, a.gridR, [a.originsR[si * 3] as number, a.originsR[si * 3 + 1] as number, a.originsR[si * 3 + 2] as number], dirF));
    }
  }
  console.log(a.slug, "references done");
}

const packHalfRgba = (kappa: Float32Array): number[] => {
  const out = new Array<number>(kappa.length * 4);
  for (let i = 0; i < kappa.length; i++) {
    out[i * 4] = DataUtils.toHalfFloat(kappa[i] as number);
    out[i * 4 + 1] = 0; out[i * 4 + 2] = 0;
    out[i * 4 + 3] = DataUtils.toHalfFloat(1);
  }
  return out;
};

const W = 128;
const H = Math.ceil(SAMPLES / W);

// ---- Browser probe ----
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 800)));
await page.setContent(`<!doctype html><html><body style="margin:0"><canvas id="c" width="${W}" height="${H}"></canvas></body></html>`);
// tsx/esbuild __name helper shim for serialized page functions.
await page.evaluate("globalThis.__name = function(f){ return f; }");
const probeSetup = await page.evaluate((args: { glsl: string; W: number; H: number }) => {
  const canvas = document.getElementById("c") as HTMLCanvasElement;
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
  if (!gl) return { ok: false, error: "no webgl2" };
  const ext = gl.getExtension("EXT_color_buffer_float");
  if (!ext) return { ok: false, error: "no EXT_color_buffer_float" };
  const mkShader = (type: number, src: string): WebGLShader => {
    const sh = gl.createShader(type) as WebGLShader;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error("shader compile: " + gl.getShaderInfoLog(sh));
    return sh;
  };
  const vs = mkShader(gl.VERTEX_SHADER, `#version 300 es
    void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position = vec4(p*2.0-1.0, 0.0, 1.0); }`);
  const fs = mkShader(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; precision highp sampler3D;
    uniform sampler3D uDensity;
    uniform vec3 uMin; uniform vec3 uSize; uniform float uCell; uniform float uStep;
    uniform vec3 uDir;
    uniform mat3 uLocalToFrame;
    uniform float uEntry; uniform float uOutDir;
    uniform sampler2D uOrigins;
    layout(location = 0) out vec4 outColor;
    ${args.glsl}
    void main(){
      ivec2 px = ivec2(gl_FragCoord.xy);
      vec3 o = texelFetch(uOrigins, px, 0).xyz;
      if (uOutDir > 0.5) {
        vec3 dF = uEntry > 0.5 ? sharedOdDirLocal(uDir, uLocalToFrame) : sharedOdDirFrame(uDir);
        outColor = vec4(dF, 1.0);
        return;
      }
      float od = uEntry > 0.5
        ? sharedOdIntegrateLocal(uDensity, o, uDir, uLocalToFrame, uMin, uSize, uCell, uStep, 1.0)
        : sharedOdIntegrateFrame(uDensity, o, uDir, uMin, uSize, uCell, uStep, 1.0);
      outColor = vec4(od, od, od, 1.0);
    }`);
  const prog = gl.createProgram() as WebGLProgram;
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return { ok: false, error: "link: " + gl.getProgramInfoLog(prog) };
  gl.useProgram(prog);
  const U = (n: string): WebGLUniformLocation | null => gl.getUniformLocation(prog, n);
  const uniforms = { uDensity: U("uDensity"), uMin: U("uMin"), uSize: U("uSize"), uCell: U("uCell"), uStep: U("uStep"), uDir: U("uDir"), uOrigins: U("uOrigins"), uLocalToFrame: U("uLocalToFrame"), uEntry: U("uEntry"), uOutDir: U("uOutDir") };
  // FBO RGBA16F
  const fbo = gl.createFramebuffer() as WebGLFramebuffer;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  const rt = gl.createTexture() as WebGLTexture;
  gl.bindTexture(gl.TEXTURE_2D, rt);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, args.W, args.H, 0, gl.RGBA, gl.HALF_FLOAT, null);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) return { ok: false, error: "fbo incomplete " + status };
  // Second target: RGBA32F for final-direction captures (half-float dir
  // quantization ~0.03deg would swamp the 0.01deg angular gate).
  const fbo32 = gl.createFramebuffer() as WebGLFramebuffer;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo32);
  const rt32 = gl.createTexture() as WebGLTexture;
  gl.bindTexture(gl.TEXTURE_2D, rt32);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, args.W, args.H, 0, gl.RGBA, gl.FLOAT, null);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt32, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return { ok: false, error: "fbo32 incomplete" };
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  const vao = gl.createVertexArray() as WebGLVertexArrayObject;
  gl.bindVertexArray(vao);
  const state: any = { gl, prog, uniforms, textures: {}, originTex: null, fbo, fbo32 };
  (window as any).__a34probe = state;
  return { ok: true };
}, { glsl: SHARED_OD_GLSL, W, H });
if (!probeSetup.ok) throw new Error(`GPU probe setup failed: ${probeSetup.error}`);

const uploadField = async (id: string, grid: Grid, kappa: Float32Array): Promise<void> => {
  const res = await page.evaluate((a: { id: string; nx: number; ny: number; nz: number; bits: number[] }) => {
    const st = (window as any).__a34probe;
    const gl = st.gl as WebGL2RenderingContext;
    const tex = gl.createTexture() as WebGLTexture;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, a.nx, a.ny, a.nz, 0, gl.RGBA, gl.HALF_FLOAT, new Uint16Array(a.bits));
    const err = gl.getError();
    st.textures[a.id] = tex;
    return { err };
  }, { id, nx: grid.nx, ny: grid.ny, nz: grid.nz, bits: packHalfRgba(kappa) });
  if (res.err !== 0) throw new Error(`density upload ${id} gl error ${res.err}`);
};
const uploadOrigins = async (id: string, origins: Float32Array): Promise<void> => {
  const res = await page.evaluate((a: { id: string; W: number; H: number; data: number[] }) => {
    const st = (window as any).__a34probe;
    const gl = st.gl as WebGL2RenderingContext;
    const tex = gl.createTexture() as WebGLTexture;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const data = new Float32Array(a.W * a.H * 4);
    for (let i = 0; i < a.W * a.H; i++) {
      data[i * 4] = a.data[i * 3] as number; data[i * 4 + 1] = a.data[i * 3 + 1] as number; data[i * 4 + 2] = a.data[i * 3 + 2] as number; data[i * 4 + 3] = 1;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, a.W, a.H, 0, gl.RGBA, gl.FLOAT, data);
    const err = gl.getError();
    st.textures[a.id + ":origins"] = tex;
    return { err };
  }, { id, W, H, data: Array.from(origins) });
  if (res.err !== 0) throw new Error(`origins upload ${id} gl error ${res.err}`);
};
type RunOpts = { entry: 0 | 1; outDir?: boolean; l2f?: number[]; minOverride?: [number, number, number]; float32?: boolean };
// Returns decoded RGBA floats (flat, SAMPLES*4 trimmed by caller) so the same
// pass shape serves OD (R) and final-direction (RGB) captures.
const runPassRgba = async (fieldId: string, originId: string, grid: Grid, dir: V3, opts: RunOpts): Promise<number[]> => {
  const bits = await page.evaluate((a: {
    fieldId: string; originId: string; W: number; H: number;
    min: [number, number, number]; size: [number, number, number]; cell: number; step: number; dir: V3;
    entry: number; outDir: number; l2f: number[]; float32: number;
  }) => {
    const st = (window as any).__a34probe;
    const gl = st.gl as WebGL2RenderingContext;
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.float32 ? st.fbo32 : st.fbo);
    gl.useProgram(st.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, st.textures[a.fieldId]);
    gl.uniform1i(st.uniforms.uDensity, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, st.textures[a.originId + ":origins"]);
    gl.uniform1i(st.uniforms.uOrigins, 1);
    gl.uniform3fv(st.uniforms.uMin, a.min);
    gl.uniform3fv(st.uniforms.uSize, a.size);
    gl.uniform1f(st.uniforms.uCell, a.cell);
    gl.uniform1f(st.uniforms.uStep, a.step);
    gl.uniform3fv(st.uniforms.uDir, a.dir);
    gl.uniform1f(st.uniforms.uEntry, a.entry);
    gl.uniform1f(st.uniforms.uOutDir, a.outDir);
    // three Matrix3 is column-major; set from row-major L2F via transpose-free explicit elements:
    // uniformMatrix3fv expects column-major storage of the logical matrix.
    const m = a.l2f;
    gl.uniformMatrix3fv(st.uniforms.uLocalToFrame, false, new Float32Array([
      m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!,
    ]));
    gl.viewport(0, 0, a.W, a.H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const err1 = gl.getError();
    if (a.float32) {
      const buf = new Float32Array(a.W * a.H * 4);
      gl.readPixels(0, 0, a.W, a.H, gl.RGBA, gl.FLOAT, buf);
      const err2 = gl.getError();
      if (err1 !== 0 || err2 !== 0) throw new Error("gl error draw/read " + err1 + "/" + err2);
      return { kind: "f32", data: Array.from(buf) };
    }
    const buf = new Uint16Array(a.W * a.H * 4);
    gl.readPixels(0, 0, a.W, a.H, gl.RGBA, gl.HALF_FLOAT, buf);
    const err2 = gl.getError();
    if (err1 !== 0 || err2 !== 0) throw new Error("gl error draw/read " + err1 + "/" + err2);
    return { kind: "f16", data: Array.from(buf) };
  }, {
    fieldId, originId, W, H,
    min: opts.minOverride ?? grid.min,
    size: [grid.nx * grid.cell, grid.ny * grid.cell, grid.nz * grid.cell] as [number, number, number],
    cell: grid.cell, step: SHARED_OD_STEP_FRACTION, dir,
    entry: opts.entry, outDir: opts.outDir ? 1 : 0,
    l2f: opts.l2f ?? [1, 0, 0, 0, 1, 0, 0, 0, 1],
    float32: opts.float32 ? 1 : 0,
  });
  if (bits.kind === "f32") return bits.data;
  const out: number[] = [];
  for (let i = 0; i < bits.data.length; i++) out.push(DataUtils.fromHalfFloat(bits.data[i] as number));
  return out;
};
const runOd = async (fieldId: string, originId: string, grid: Grid, dir: V3, opts: RunOpts): Promise<number[]> => {
  const rgba = await runPassRgba(fieldId, originId, grid, dir, opts);
  const out: number[] = [];
  for (let i = 0; i < SAMPLES; i++) out.push(rgba[i * 4] as number);
  return out;
};
const angleDeg = (a: V3, b: V3): number => {
  // atan2 form: acos(dot) near 1 amplifies float32 length error into ~0.02deg noise.
  const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
  const cross = Math.hypot(cx, cy, cz);
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return (Math.atan2(cross, dot) * 180) / Math.PI;
};

for (const a of actors) {
  await uploadField(`${a.slug}-harness`, a.gridH, a.kappaH);
  await uploadField(`${a.slug}-runtime`, a.gridR, a.kappaR);
  await uploadOrigins(`${a.slug}-harness`, a.originsH);
  await uploadOrigins(`${a.slug}-runtime`, a.originsR);
  await uploadOrigins(`${a.slug}-runtime-local`, a.originsRLocal);
}
console.log("fields+origins uploaded");

const kappaStats = (k: Float32Array): Record<string, number> => {
  let mn = Infinity, mx = -Infinity, sum = 0;
  for (let i = 0; i < k.length; i++) { const v = k[i] as number; mn = Math.min(mn, v); mx = Math.max(mx, v); sum += v; }
  return { n: k.length, min: mn, max: mx, mean: sum / Math.max(1, k.length) };
};
const truncatedCount = (a: ActorData, grid: Grid, origins: Float32Array, dirF: V3): { count: number; maxStepsNeeded: number } => {
  const stepM = grid.cell * SHARED_OD_STEP_FRACTION;
  let count = 0, maxStepsNeeded = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const t = ownRayExit(grid, [origins[i * 3] as number, origins[i * 3 + 1] as number, origins[i * 3 + 2] as number], dirF);
    const need = Math.ceil(t / stepM);
    if (need > maxStepsNeeded) maxStepsNeeded = need;
    if (need > 512) count++;
  }
  return { count, maxStepsNeeded };
};

const result: Record<string, unknown> = {
  method: "A35 consumer-bound probe: production sharedOdIntegrateFrame/sharedOdIntegrateLocal (SHARED_OD_GLSL from built dist, same helpers production wrappers call) on consumer-identical half-float density textures; dedicated RGBA16F FBO, one fragment per child/node sample; runtime evaluated as fixed (frame entry + frame dir) AND broken/A34 (local entry + frame dir) every run; final integrator dirs captured via sharedOdDirFrame/sharedOdDirLocal GPU passes; vs independent centre-plane Gauss reference (a34-od-diagnostic algorithm)",
  productionSource,
  sharedGlslSha256: sha256(SHARED_OD_GLSL),
  stepFraction: SHARED_OD_STEP_FRACTION,
  samplesPerDir: SAMPLES,
  gridWH: [W, H],
};
const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;
for (const a of actors) {
  const perDir: Record<string, unknown> = {};
  const worst: Record<string, unknown> = {};
  const odH: number[][] = [];
  const odRProd: number[][] = [];
  const odRFixed: number[][] = [];
  const odRBroken: number[][] = [];
  const l2f: number[] = a.frame.localToFrame;
  for (let di = 0; di < 4; di++) {
    const dirF = a.dirsF[di] as V3;
    const dirLx = a.dirsLocalEq[di] as V3;
    // Broken/A34 composition FIRST (brief: capture the broken path first):
    // frame cluster dir fed to the grooom-local entry (double conversion).
    const gpuRBroken = await runOd(`${a.slug}-runtime`, `${a.slug}-runtime-local`, a.gridR, dirF, { entry: 1, l2f });
    const gpuRFixed = await runOd(`${a.slug}-runtime`, `${a.slug}-runtime`, a.gridR, dirF, { entry: 0 });
    const gpuH = await runOd(`${a.slug}-harness`, `${a.slug}-harness`, a.gridH, dirF, { entry: 0 });
    const gpuR = MODE === "broken" ? gpuRBroken : gpuRFixed;
    odH.push(gpuH); odRProd.push(gpuR); odRFixed.push(gpuRFixed); odRBroken.push(gpuRBroken);
    // Final-direction GPU passes through the same production helpers.
    const dirHrgba = await runPassRgba(`${a.slug}-harness`, `${a.slug}-harness`, a.gridH, dirF, { entry: 0, outDir: true, float32: true });
    const dirRFixedRgba = await runPassRgba(`${a.slug}-runtime`, `${a.slug}-runtime`, a.gridR, dirF, { entry: 0, outDir: true, float32: true });
    const dirRBrokenRgba = await runPassRgba(`${a.slug}-runtime`, `${a.slug}-runtime-local`, a.gridR, dirF, { entry: 1, outDir: true, l2f, float32: true });
    const finalDirAt = (rgba: number[], k: number): V3 => [rgba[k * 4] as number, rgba[k * 4 + 1] as number, rgba[k * 4 + 2] as number];
    // GPU uniforms are float32: the production-expected dir is the float32
    // rounding of dirF (renormalised), not the float64 CPU value.
    const dirF32raw: V3 = [Math.fround(dirF[0]), Math.fround(dirF[1]), Math.fround(dirF[2])];
    const l32 = Math.hypot(dirF32raw[0], dirF32raw[1], dirF32raw[2]) || 1;
    const dirF32: V3 = [dirF32raw[0] / l32, dirF32raw[1] / l32, dirF32raw[2] / l32];
    const angStats = (rgba: number[]): { max: number; median: number; p95: number; worstK: number; worstDir: V3 } => {
      const errs: number[] = [];
      let wk = -1;
      for (let k = 0; k < SAMPLES; k++) { const e = angleDeg(finalDirAt(rgba, k), dirF32); errs.push(e); if (wk < 0 || e > errs[wk]!) wk = k; }
      const s = [...errs].sort((x, y) => x - y);
      const q = (f: number): number => s[Math.min(s.length - 1, Math.max(0, Math.ceil(f * s.length) - 1))] as number;
      return { max: q(1), median: q(0.5), p95: q(0.95), worstK: wk, worstDir: finalDirAt(rgba, wk) };
    };
    const stH = angStats(dirHrgba), stRF = angStats(dirRFixedRgba), stRB = angStats(dirRBrokenRgba);
    const angH = stH.max, angRF = stRF.max, angRB = stRB.max;
    const refH = refs[a.slug]!.refH.slice(di * SAMPLES, (di + 1) * SAMPLES);
    const refR = refs[a.slug]!.refR.slice(di * SAMPLES, (di + 1) * SAMPLES);
    const finite = [...gpuH, ...gpuR, ...gpuRFixed, ...gpuRBroken].every((v) => Number.isFinite(v));
    const truncH = truncatedCount(a, a.gridH, a.originsH, dirF);
    const truncR = truncatedCount(a, a.gridR, a.originsR, dirF);
    perDir[`cluster${di}`] = {
      dirWorld: a.dirsW[di], dirFrame: dirF, dirFrameFloat32: dirF32, dirLocalEquivalent: dirLx, n: SAMPLES, finite,
      finalDirAngularErrDeg: {
        harnessFrameEntryMax: angH, runtimeFixedMax: angRF, runtimeBrokenMax: angRB,
        runtimeProductionMax: MODE === "broken" ? angRB : angRF, limit: 0.01,
        harness: { median: stH.median, p95: stH.p95, max: stH.max, worstK: stH.worstK, worstDir: stH.worstDir },
        runtimeFixed: { median: stRF.median, p95: stRF.p95, max: stRF.max, worstK: stRF.worstK, worstDir: stRF.worstDir },
        runtimeBroken: { median: stRB.median, p95: stRB.p95, max: stRB.max, worstK: stRB.worstK, worstDir: stRB.worstDir },
      },
      harnessGpuVsRef: errOf(gpuH, refH),
      runtimeProductionVsRef: errOf(gpuR, refR),
      runtimeFixedVsRef: errOf(gpuRFixed, refR),
      runtimeBrokenVsRef: errOf(gpuRBroken, refR),
      harnessGpuVsRuntimeProduction: errOf(gpuR, gpuH),
      harnessGpuVsRuntimeFixed: errOf(gpuRFixed, gpuH),
      harnessGpuVsRuntimeBroken: errOf(gpuRBroken, gpuH),
      // A34-compatible aliases for the production composition of THIS run.
      runtimeGpuVsRef: errOf(gpuR, refR),
      harnessGpuVsRuntimeGpu: errOf(gpuR, gpuH),
      truncatedRays: { harness: truncH.count, runtime: truncR.count, maxStepsNeededHarness: truncH.maxStepsNeeded, maxStepsNeededRuntime: truncR.maxStepsNeeded },
      finalDirSample0: { harness: finalDirAt(dirHrgba, 0), runtimeProduction: finalDirAt(MODE === "broken" ? dirRBrokenRgba : dirRFixedRgba, 0) },
    };
    let wk = -1, wv = -1;
    for (let k = 0; k < SAMPLES; k++) { const d = Math.abs((gpuR[k] as number) - (gpuH[k] as number)); if (d > wv) { wv = d; wk = k; } }
    let wk2 = -1, wv2 = -1;
    for (let k = 0; k < SAMPLES; k++) { const d = Math.abs((gpuR[k] as number) - (refR[k] as number)); if (d > wv2) { wv2 = d; wk2 = k; } }
    worst[`cluster${di}`] = {
      sampleSlot: wk, child: a.sampleChild[wk], node: a.sampleNode[wk],
      originFrameHarness: [a.originsH[wk * 3], a.originsH[wk * 3 + 1], a.originsH[wk * 3 + 2]],
      originFrameRuntime: [a.originsR[wk * 3], a.originsR[wk * 3 + 1], a.originsR[wk * 3 + 2]],
      originLocalRuntime: [a.originsRLocal[wk * 3], a.originsRLocal[wk * 3 + 1], a.originsRLocal[wk * 3 + 2]],
      dirFrame: dirF, dirWorld: a.dirsW[di], dirLocalEquivalent: dirLx,
      finalDirRuntimeProduction: finalDirAt(MODE === "broken" ? dirRBrokenRgba : dirRFixedRgba, wk),
      harnessGpuOd: gpuH[wk], runtimeProductionGpuOd: gpuR[wk], runtimeFixedGpuOd: gpuRFixed[wk], runtimeBrokenGpuOd: gpuRBroken[wk],
      harnessRefOd: refH[wk], runtimeRefOd: refR[wk],
      c2cAbsErr: wv,
      worstVsRef: {
        sampleSlot: wk2, child: a.sampleChild[wk2], node: a.sampleNode[wk2],
        originFrameRuntime: [a.originsR[wk2 * 3], a.originsR[wk2 * 3 + 1], a.originsR[wk2 * 3 + 2]],
        runtimeProductionGpuOd: gpuR[wk2], runtimeRefOd: refR[wk2], absErr: wv2,
      },
    };
    console.log(a.slug, "cluster", di,
      "hMed", (perDir[`cluster${di}`] as any).harnessGpuVsRef.medianAbsErr.toFixed(4),
      "rProdMed", (perDir[`cluster${di}`] as any).runtimeProductionVsRef.medianAbsErr.toFixed(4),
      "rProdP95", (perDir[`cluster${di}`] as any).runtimeProductionVsRef.p95AbsErr.toFixed(4),
      "rFixedMed", (perDir[`cluster${di}`] as any).runtimeFixedVsRef.medianAbsErr.toFixed(4),
      "rBrokenMed", (perDir[`cluster${di}`] as any).runtimeBrokenVsRef.medianAbsErr.toFixed(4),
      "rBrokenP95", (perDir[`cluster${di}`] as any).runtimeBrokenVsRef.p95AbsErr.toFixed(4),
      "angProdDeg", (perDir[`cluster${di}`] as any).finalDirAngularErrDeg.runtimeProductionMax.toFixed(4),
      "angBrokenDeg", angRB.toFixed(4), "finite", finite);
  }
  // GPU negative: displaced grid origin (+half cell x) must break agreement.
  const dirF0 = a.dirsF[0] as V3;
  const bad = await runOd(`${a.slug}-harness`, `${a.slug}-harness`, a.gridH, dirF0, {
    entry: 0, minOverride: [(a.gridH.min[0] as number) + a.gridH.cell / 2, a.gridH.min[1] as number, a.gridH.min[2] as number],
  });
  const refH0 = refs[a.slug]!.refH.slice(0, SAMPLES);
  const negStat = errOf(bad, refH0);
  (result as any)[a.slug] = {
    frame: { signature: a.frame.signature, singularValues: a.frame.singularValues, det: a.frame.det, localToFrame: l2f, rotation: a.frame.rotation, originWorld: a.frame.originWorld },
    grids: {
      harness: { ...a.gridH, texture: `${a.slug}-harness`, kappaStats: kappaStats(a.kappaH) },
      runtime: { ...a.gridR, texture: `${a.slug}-runtime`, kappaStats: kappaStats(a.kappaR) },
    },
    selection: {
      sampleChild: a.sampleChild, sampleNode: a.sampleNode,
      originsHarnessFrame: Array.from({ length: SAMPLES }, (_, i) => [
        round6(a.originsH[i * 3] as number), round6(a.originsH[i * 3 + 1] as number), round6(a.originsH[i * 3 + 2] as number)]),
      originsRuntimeFrame: Array.from({ length: SAMPLES }, (_, i) => [
        round6(a.originsR[i * 3] as number), round6(a.originsR[i * 3 + 1] as number), round6(a.originsR[i * 3 + 2] as number)]),
      originsRuntimeLocal: Array.from({ length: SAMPLES }, (_, i) => [
        round6(a.originsRLocal[i * 3] as number), round6(a.originsRLocal[i * 3 + 1] as number), round6(a.originsRLocal[i * 3 + 2] as number)]),
      nodeBuckets: Object.fromEntries([0, 1, 2, 3, 4].map((b) => [String(b), a.sampleNode.filter((_, i) => i % 5 === b).length])),
    },
    perDir, worstRays: worst,
    referenceOd: { harnessPerCluster: [0, 1, 2, 3].map((di) => refs[a.slug]!.refH.slice(di * SAMPLES, (di + 1) * SAMPLES).map(round6)),
                   runtimePerCluster: [0, 1, 2, 3].map((di) => refs[a.slug]!.refR.slice(di * SAMPLES, (di + 1) * SAMPLES).map(round6)) },
    gpuOd: {
      harnessPerCluster: odH.map((arr) => arr.map(round6)),
      runtimeProductionPerCluster: odRProd.map((arr) => arr.map(round6)),
      runtimeFixedPerCluster: odRFixed.map((arr) => arr.map(round6)),
      runtimeBrokenPerCluster: odRBroken.map((arr) => arr.map(round6)),
    },
    negativeDisplacedOriginGpuCluster0: negStat,
  };
  console.log(a.slug, "gpu negative displaced-origin median", negStat.medianAbsErr.toFixed(3));
}
await browser.close();
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT);
