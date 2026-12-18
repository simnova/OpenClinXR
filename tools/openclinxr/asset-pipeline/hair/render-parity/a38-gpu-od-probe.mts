// A38 S2 GPU OD correspondence for projected4: evaluates the ACTUAL shared
// projected GLSL integrator (sharedOdIntegrateProjectedFrame from the built
// hair-optical-depth.js) on consumer-identical half-float RGBA projected
// textures (channel = cluster), for BOTH consumers:
//   harness  — buildConservativeDensity(canonical frame points, projectedDirs)
//   runtime  — bakeHairOcclusion(..., projectedClusterDirsWorld) densityProjectedRaw
// vs an independent centre-plane Gauss CPU reference on the same projected
// kappa fields (a34-od-diagnostic algorithm). >=10,000 samples/actor/dir.
// Negative controls: channel permutation (di+1 vs di) and displaced origin.
// Usage: tsx a38-gpu-od-probe.mts <store> <r27> <outJson> <root> [samples]
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { DataUtils } from "three";

const STORE = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17";
const DIR27 = process.argv[3] ?? path.join(STORE, "r27");
const OUT = process.argv[4] ?? path.join(STORE, "r38/gpu-od-probe-a38.json");
const ROOT = process.argv[5] ?? process.cwd();
const SAMPLES = Number(process.argv[6] ?? 12800);
if (!Number.isInteger(SAMPLES) || SAMPLES < 10000) throw new Error(`samples ${SAMPLES} < 10000 — refusing (brief minimum)`);
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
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
function stats(errs: number[]): Record<string, number> {
  const s = [...errs].sort((a, b) => a - b);
  const q = (f: number): number => (s.length ? (s[Math.min(s.length - 1, Math.max(0, Math.ceil(f * s.length) - 1))] as number) : 0);
  return { n: s.length, medianAbsErr: q(0.5), p95AbsErr: q(0.95), maxAbsErr: s.length ? (s[s.length - 1] as number) : 0, meanAbsErr: s.reduce((a, b) => a + b, 0) / Math.max(1, s.length) };
}
const errOf = (a: number[], b: number[]): Record<string, number> => a.map((v, k) => Math.abs(v - (b[k] as number))) && stats(a.map((v, k) => Math.abs(v - (b[k] as number))));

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
    const w = (dx ? (fr[0] as number) : 1 - (fr[0] as number)) * (dy ? (fr[1] as number) : 1 - (fr[1] as number)) * (dz ? (fr[2] as number) : 1 - (fr[2] as number));
    if (w > 0) out += w * (kappa[(iz * (dims[1] as number) + iy) * (dims[0] as number) + ix] as number);
  }
  return out;
}
function ownRayExit(g: Grid, o: V3, u: V3): number {
  let t = Infinity;
  for (let ax = 0; ax < 3; ax++) {
    const lo = g.min[ax] as number; const hi = lo + ([g.nx, g.ny, g.nz][ax] as number) * g.cell;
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
    const t0 = breaks[s] as number; const t1 = breaks[s + 1] as number;
    if (!(t1 > t0)) continue;
    const hw = (t1 - t0) / 2;
    od += hw * (ownTrilinear(kappa, g, at(t0 + (t1 - t0) * (0.5 - gauss))) + ownTrilinear(kappa, g, at(t0 + (t1 - t0) * (0.5 + gauss))));
  }
  return od;
}

const ACTORS = [
  { slug: "nurse", groom: path.join(STORE, "r20/new-N/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-nurse-advanced"), canon: path.join(DIR27, "canonical-clinic-nurse-a27.bin"), evcap: path.join(STORE, "r37/cap-advanced-a31combined-env1024-nurse-a27-a37phase8-profile_p") },
  { slug: "robert", groom: path.join(STORE, "r21/new-R/hair.cxrhair"), frozenDir: path.join(DIR27, "clinic-robert-advanced"), canon: path.join(DIR27, "canonical-clinic-robert-a27.bin"), evcap: path.join(STORE, "r37/cap-advanced-a31combined-env1024-robert-a27-a37phase8-rear34") },
] as const;

interface ActorData {
  slug: string; frame: any;
  gridH: Grid; kappaProjH: Float32Array[]; scalarIntegralH: number; projectedIntegralsH: number[]; bakeScalarMs: number; bakeProjectedMs: number;
  gridR: Grid; kappaProjR: Float32Array[]; scalarIntegralR: number; projectedIntegralsR: number[];
  originsH: Float32Array; originsR: Float32Array;
  dirsW: V3[]; dirsFH: V3[]; dirsFR: V3[];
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
    const pf = transformWorldPointToFrame(frame, [hair.records[b] as number, hair.records[b + 1] as number, hair.records[b + 2] as number]);
    cPointsF[i * 3] = pf[0]; cPointsF[i * 3 + 1] = pf[1]; cPointsF[i * 3 + 2] = pf[2];
    cDiams[i] = 2 * (hair.records[b + 3] as number);
  }
  const evFiles = readdirSync(actor.evcap).filter((f: string) => f.endsWith("evidence.json"));
  const ev = JSON.parse(readFileSync(path.join(actor.evcap, evFiles[0] as string), "utf8"));
  const dirsW: V3[] = ev.parity.advancedHair.visibilityClusters.dirs.map((d: V3) => {
    const l = Math.hypot(d[0], d[1], d[2]);
    return [d[0] / l, d[1] / l, d[2] / l] as V3;
  });
  const dirsFH: V3[] = dirsW.map((d) => {
    const f = transformWorldDirToFrame(frame, d);
    const l = Math.hypot(f[0], f[1], f[2]);
    return [f[0] / l, f[1] / l, f[2] / l] as V3;
  });
  const t0 = performance.now();
  const scalarField = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: cPointsF, diameters: cDiams, cellM: 0.005 });
  const bakeScalarMs = performance.now() - t0;
  const t1 = performance.now();
  const projField = buildConservativeDensity({ childCount: hair.childCount, pointsPerChild: hair.pointsPerChild, points: cPointsF, diameters: cDiams, cellM: 0.005, projectedDirs: dirsFH });
  const bakeProjectedMs = performance.now() - t1;
  if (JSON.stringify(projField.grid) !== JSON.stringify(scalarField.grid)) throw new Error(`${actor.slug}: projected build grid differs from scalar — refusing`);
  if (!projField.projectedValues || projField.projectedValues.length !== 4) throw new Error(`${actor.slug}: no projected fields`);
  const volH = projField.grid.cell ** 3;
  const kappaProjH = projField.projectedValues.map((pv: Float32Array) => {
    const k = new Float32Array(pv.length);
    for (let i = 0; i < pv.length; i++) k[i] = (pv[i] as number) / volH;
    return k;
  });
  const occ = bakeHairOcclusion(data, frozen, projection ? { capsulesPacked: packed, enabled: true } : undefined,
    { groomMatrixWorld: groomM, projectedClusterDirsWorld: dirsW });
  if (!occ.densityProjectedRaw || occ.densityProjectedRaw.length !== 4) throw new Error(`${actor.slug}: runtime bake produced no projected fields`);
  const gridR: Grid = { min: occ.densityMin, cell: occ.densityCell, nx: occ.densityNx, ny: occ.densityNy, nz: occ.densityNz };
  const dirsFR: V3[] = occ.densityProjectedDirsFrame.map((d: V3) => [d[0], d[1], d[2]] as V3);
  const lod0 = data.lods[0];
  const segs = lod0!.segments;
  if (segs + 1 !== hair.pointsPerChild) throw new Error(`${actor.slug}: points mismatch`);
  const originsH = new Float32Array(SAMPLES * 3);
  const originsR = new Float32Array(SAMPLES * 3);
  const nodeCycle = [0, hair.pointsPerChild - 1, Math.floor(hair.pointsPerChild / 2), Math.floor(hair.pointsPerChild / 4), Math.floor((3 * hair.pointsPerChild) / 4)];
  for (let si = 0; si < SAMPLES; si++) {
    const gi = Math.floor(si / 5);
    const child = (gi * 13) % hair.childCount;
    const node = nodeCycle[si % 5] as number;
    const src = child * hair.pointsPerChild + node;
    originsH[si * 3] = cPointsF[src * 3] as number; originsH[si * 3 + 1] = cPointsF[src * 3 + 1] as number; originsH[si * 3 + 2] = cPointsF[src * 3 + 2] as number;
    let p = childPointDrawn(data, child, node / segs, frozen);
    if (projection) p = projectPointOutOfCapsules(p, packed);
    const pf = transformLocalPointToFrame(frame, p);
    originsR[si * 3] = pf[0]; originsR[si * 3 + 1] = pf[1]; originsR[si * 3 + 2] = pf[2];
  }
  actors.push({
    slug: actor.slug, frame,
    gridH: projField.grid, kappaProjH, scalarIntegralH: scalarField.stats.depositedWeight,
    projectedIntegralsH: projField.projectedStats.map((s: any) => s.depositedWeight),
    bakeScalarMs, bakeProjectedMs,
    gridR, kappaProjR: occ.densityProjectedRaw,
    scalarIntegralR: occ.densityRawStats.depositedWeight,
    projectedIntegralsR: occ.densityProjectedStats.map((s: any) => s.depositedWeight),
    originsH, originsR, dirsW, dirsFH, dirsFR,
  });
  console.log(actor.slug, "fields ready", "scalarMs", bakeScalarMs.toFixed(0), "projMs", bakeProjectedMs.toFixed(0),
    "ratiosH", projField.projectedStats.map((s: any) => (s.depositedWeight / scalarField.stats.depositedWeight).toFixed(6)));
}

// CPU Gauss references per actor/dir/consumer
const refs: Record<string, { H: number[][]; R: number[][] }> = {};
for (const a of actors) {
  refs[a.slug] = { H: [], R: [] };
  for (let di = 0; di < 4; di++) {
    const rh: number[] = [], rr: number[] = [];
    for (let si = 0; si < SAMPLES; si++) rh.push(ownReferenceOd(a.kappaProjH[di] as Float32Array, a.gridH, [a.originsH[si * 3] as number, a.originsH[si * 3 + 1] as number, a.originsH[si * 3 + 2] as number], a.dirsFH[di] as V3));
    for (let si = 0; si < SAMPLES; si++) rr.push(ownReferenceOd(a.kappaProjR[di] as Float32Array, a.gridR, [a.originsR[si * 3] as number, a.originsR[si * 3 + 1] as number, a.originsR[si * 3 + 2] as number], a.dirsFR[di] as V3));
    refs[a.slug]!.H.push(rh); refs[a.slug]!.R.push(rr);
  }
  console.log(a.slug, "references done");
}

const W = 128;
const H = Math.ceil(SAMPLES / W);
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
page.on("pageerror", (e: Error) => console.log("pageerror", e.message.slice(0, 800)));
await page.setContent(`<!doctype html><html><body style="margin:0"><canvas id="c" width="${W}" height="${H}"></canvas></body></html>`);
await page.evaluate("globalThis.__name = function(f){ return f; }");
const setup = await page.evaluate((args: { glsl: string; W: number; H: number }) => {
  const canvas = document.getElementById("c") as HTMLCanvasElement;
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
  if (!gl) return { ok: false, error: "no webgl2" };
  if (!gl.getExtension("EXT_color_buffer_float")) return { ok: false, error: "no EXT_color_buffer_float" };
  const mkShader = (type: number, src: string): WebGLShader => {
    const sh = gl.createShader(type) as WebGLShader;
    gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error("shader compile: " + gl.getShaderInfoLog(sh));
    return sh;
  };
  const vs = mkShader(gl.VERTEX_SHADER, `#version 300 es\nvoid main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position = vec4(p*2.0-1.0, 0.0, 1.0); }`);
  const fs = mkShader(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; precision highp sampler3D;
    uniform sampler3D uDensity; uniform vec3 uMin; uniform vec3 uSize; uniform float uCell; uniform float uStep;
    uniform vec3 uDir; uniform int uChannel; uniform sampler2D uOrigins;
    layout(location = 0) out vec4 outColor;
    ${args.glsl}
    void main(){
      ivec2 px = ivec2(gl_FragCoord.xy);
      vec3 o = texelFetch(uOrigins, px, 0).xyz;
      float od = sharedOdIntegrateProjectedFrame(uDensity, o, uDir, uMin, uSize, uCell, uStep, 1.0, uChannel);
      outColor = vec4(od, od, od, 1.0);
    }`);
  const prog = gl.createProgram() as WebGLProgram;
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return { ok: false, error: "link: " + gl.getProgramInfoLog(prog) };
  gl.useProgram(prog);
  const U = (n: string): WebGLUniformLocation | null => gl.getUniformLocation(prog, n);
  const uniforms = { uDensity: U("uDensity"), uMin: U("uMin"), uSize: U("uSize"), uCell: U("uCell"), uStep: U("uStep"), uDir: U("uDir"), uChannel: U("uChannel"), uOrigins: U("uOrigins") };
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
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return { ok: false, error: "fbo incomplete" };
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.createVertexArray(); gl.bindVertexArray(gl.createVertexArray());
  (window as any).__a38probe = { gl, prog, uniforms, textures: {}, fbo };
  return { ok: true };
}, { glsl: SHARED_OD_GLSL, W, H });
if (!setup.ok) throw new Error(`GPU probe setup failed: ${setup.error}`);

const packProjectedHalf = (fields: Float32Array[]): number[] => {
  const n = (fields[0] as Float32Array).length;
  const out = new Array<number>(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = DataUtils.toHalfFloat(fields[0]![i] as number);
    out[i * 4 + 1] = DataUtils.toHalfFloat(fields[1]![i] as number);
    out[i * 4 + 2] = DataUtils.toHalfFloat(fields[2]![i] as number);
    out[i * 4 + 3] = DataUtils.toHalfFloat(fields[3]![i] as number);
  }
  return out;
};
const uploadField = async (id: string, grid: Grid, fields: Float32Array[]): Promise<void> => {
  const res = await page.evaluate((a: { id: string; nx: number; ny: number; nz: number; bits: number[] }) => {
    const st = (window as any).__a38probe; const gl = st.gl as WebGL2RenderingContext;
    const tex = gl.createTexture() as WebGLTexture;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, a.nx, a.ny, a.nz, 0, gl.RGBA, gl.HALF_FLOAT, new Uint16Array(a.bits));
    const err = gl.getError(); st.textures[a.id] = tex; return { err };
  }, { id, nx: grid.nx, ny: grid.ny, nz: grid.nz, bits: packProjectedHalf(fields) });
  if (res.err !== 0) throw new Error(`projected upload ${id} gl error ${res.err}`);
};
const uploadOrigins = async (id: string, origins: Float32Array): Promise<void> => {
  const res = await page.evaluate((a: { id: string; W: number; H: number; data: number[] }) => {
    const st = (window as any).__a38probe; const gl = st.gl as WebGL2RenderingContext;
    const tex = gl.createTexture() as WebGLTexture;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const data = new Float32Array(a.W * a.H * 4);
    for (let i = 0; i < a.W * a.H; i++) { data[i * 4] = a.data[i * 3] as number; data[i * 4 + 1] = a.data[i * 3 + 1] as number; data[i * 4 + 2] = a.data[i * 3 + 2] as number; data[i * 4 + 3] = 1; }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, a.W, a.H, 0, gl.RGBA, gl.FLOAT, data);
    const err = gl.getError(); st.textures[a.id + ":origins"] = tex; return { err };
  }, { id, W, H, data: Array.from(origins) });
  if (res.err !== 0) throw new Error(`origins upload ${id} gl error ${res.err}`);
};
const runOd = async (fieldId: string, originId: string, grid: Grid, dir: V3, channel: number, minOverride?: [number, number, number]): Promise<number[]> => {
  const bits = await page.evaluate((a: any) => {
    const st = (window as any).__a38probe; const gl = st.gl as WebGL2RenderingContext;
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.fbo); gl.useProgram(st.prog);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, st.textures[a.fieldId]); gl.uniform1i(st.uniforms.uDensity, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, st.textures[a.originId + ":origins"]); gl.uniform1i(st.uniforms.uOrigins, 1);
    gl.uniform3fv(st.uniforms.uMin, a.min); gl.uniform3fv(st.uniforms.uSize, a.size);
    gl.uniform1f(st.uniforms.uCell, a.cell); gl.uniform1f(st.uniforms.uStep, a.step);
    gl.uniform3fv(st.uniforms.uDir, a.dir); gl.uniform1i(st.uniforms.uChannel, a.channel);
    gl.viewport(0, 0, a.W, a.H); gl.drawArrays(gl.TRIANGLES, 0, 3);
    const e1 = gl.getError();
    const buf = new Uint16Array(a.W * a.H * 4);
    gl.readPixels(0, 0, a.W, a.H, gl.RGBA, gl.HALF_FLOAT, buf);
    const e2 = gl.getError();
    if (e1 !== 0 || e2 !== 0) throw new Error("gl error " + e1 + "/" + e2);
    return { data: Array.from(buf) };
  }, {
    fieldId, originId, W, H,
    min: minOverride ?? grid.min,
    size: [grid.nx * grid.cell, grid.ny * grid.cell, grid.nz * grid.cell] as [number, number, number],
    cell: grid.cell, step: SHARED_OD_STEP_FRACTION, dir, channel,
  });
  const out: number[] = [];
  for (let i = 0; i < SAMPLES; i++) out.push(DataUtils.fromHalfFloat(bits.data[i * 4] as number));
  return out;
};
function truncatedCount(grid: Grid, origins: Float32Array, dirF: V3): { count: number; maxStepsNeeded: number } {
  const stepM = grid.cell * SHARED_OD_STEP_FRACTION;
  let count = 0, maxStepsNeeded = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const t = ownRayExit(grid, [origins[i * 3] as number, origins[i * 3 + 1] as number, origins[i * 3 + 2] as number], dirF);
    const need = Math.ceil(t / stepM);
    if (need > maxStepsNeeded) maxStepsNeeded = need;
    if (need > 512) count++;
  }
  return { count, maxStepsNeeded };
}

for (const a of actors) {
  await uploadField(`${a.slug}-harness`, a.gridH, a.kappaProjH);
  await uploadField(`${a.slug}-runtime`, a.gridR, a.kappaProjR);
  await uploadOrigins(`${a.slug}-harness`, a.originsH);
  await uploadOrigins(`${a.slug}-runtime`, a.originsR);
}
console.log("fields+origins uploaded");

const result: Record<string, unknown> = {
  method: "A38 projected4 GPU probe: sharedOdIntegrateProjectedFrame (built SHARED_OD_GLSL) on consumer-identical half-float RGBA projected textures (channel=cluster); CPU reference = independent centre-plane Gauss on the same projected kappa fields; harness field from buildConservativeDensity(projectedDirs=frame dirs), runtime field from bakeHairOcclusion(projectedClusterDirsWorld)",
  sharedGlslSha256: sha256(SHARED_OD_GLSL),
  stepFraction: SHARED_OD_STEP_FRACTION,
  samplesPerDir: SAMPLES,
  gate: { medianMax: 0.05, p95Max: 0.20 },
};
let allPass = true;
for (const a of actors) {
  const perDir: Record<string, unknown> = {};
  for (let di = 0; di < 4; di++) {
    const gpuH = await runOd(`${a.slug}-harness`, `${a.slug}-harness`, a.gridH, a.dirsFH[di] as V3, di);
    const gpuR = await runOd(`${a.slug}-runtime`, `${a.slug}-runtime`, a.gridR, a.dirsFR[di] as V3, di);
    const permH = await runOd(`${a.slug}-harness`, `${a.slug}-harness`, a.gridH, a.dirsFH[di] as V3, (di + 1) % 4);
    const refH = refs[a.slug]!.H[di] as number[]; const refR = refs[a.slug]!.R[di] as number[];
    const sH = errOf(gpuH, refH); const sR = errOf(gpuR, refR); const sP = errOf(permH, refH);
    const pass = sH.medianAbsErr <= 0.05 && sH.p95AbsErr <= 0.20 && sR.medianAbsErr <= 0.05 && sR.p95AbsErr <= 0.20
      && gpuH.every((v) => Number.isFinite(v)) && gpuR.every((v) => Number.isFinite(v));
    allPass = allPass && pass;
    perDir[`cluster${di}`] = {
      dirWorld: a.dirsW[di], dirFrameHarness: a.dirsFH[di], dirFrameRuntime: a.dirsFR[di], n: SAMPLES, pass,
      harnessGpuVsRef: sH, runtimeGpuVsRef: sR,
      negativeChannelPermutationHarnessVsRef: sP,
      truncatedRays: { harness: truncatedCount(a.gridH, a.originsH, a.dirsFH[di] as V3), runtime: truncatedCount(a.gridR, a.originsR, a.dirsFR[di] as V3) },
    };
    console.log(a.slug, "cluster", di, "Hmed", sH.medianAbsErr.toFixed(4), "Hp95", sH.p95AbsErr.toFixed(4), "Rmed", sR.medianAbsErr.toFixed(4), "Rp95", sR.p95AbsErr.toFixed(4), "permMed", sP.medianAbsErr.toFixed(4), "pass", pass);
  }
  const bad = await runOd(`${a.slug}-harness`, `${a.slug}-harness`, a.gridH, a.dirsFH[0] as V3, 0,
    [(a.gridH.min[0] as number) + a.gridH.cell / 2, a.gridH.min[1] as number, a.gridH.min[2] as number]);
  const negDisp = errOf(bad, refs[a.slug]!.H[0] as number[]);
  (result as any)[a.slug] = {
    frame: { signature: a.frame.signature, singularValues: a.frame.singularValues, det: a.frame.det },
    grids: {
      harness: { ...a.gridH, textureBytes: a.gridH.nx * a.gridH.ny * a.gridH.nz * 8 },
      runtime: { ...a.gridR, textureBytes: a.gridR.nx * a.gridR.ny * a.gridR.nz * 8 },
    },
    bakeTimingMs: { harnessScalar: a.bakeScalarMs, harnessProjected4: a.bakeProjectedMs },
    integralsHarness: { scalar: a.scalarIntegralH, projected: a.projectedIntegralsH, ratios: a.projectedIntegralsH.map((v) => v / a.scalarIntegralH) },
    integralsRuntime: { scalar: a.scalarIntegralR, projected: a.projectedIntegralsR, ratios: a.projectedIntegralsR.map((v) => v / a.scalarIntegralR) },
    perDir,
    negativeDisplacedOriginGpuCluster0: negDisp,
  };
  console.log(a.slug, "negative displaced-origin median", negDisp.medianAbsErr.toFixed(3));
}
await browser.close();
(result as any).allPass = allPass;
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(result, null, 1) + "\n");
console.log("WROTE", OUT, "allPass", allPass);
if (!allPass) process.exit(1);
