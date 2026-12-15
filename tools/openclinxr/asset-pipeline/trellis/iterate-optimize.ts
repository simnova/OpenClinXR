#!/usr/bin/env tsx
/**
 * Proven 3-iteration optimization technique for TRELLIS equipment GLBs.
 * Skill: .agents/skills/trellis-vr-equipment-optimize/
 *
 * Iter 1: direct high-error target ratios from RAW (breaks chain-ratio plateau)
 * Iter 2: weld then same targets
 * Iter 3: quality-preserving champion + quantize; retarget share only if over preferred
 *
 * Budget policy (Quest 3 research 2026-08-11): Meta native Q3 scene ~1.3–1.8M tris.
 * Prop preferred ≤80k is default good-enough; ≤40k is multi-prop share pressure only.
 * Do not hyperoptimize to lowest tris — prefer highest survival-ok count under preferred.
 *
 * Usage:
 *   pnpm exec tsx tools/openclinxr/asset-pipeline/trellis/iterate-optimize.ts \
 *     --input .openclinxr/evidence/trellis-bake-vr-hard/ecg-cart/ecg-cart.glb \
 *     --out .openclinxr/evidence/trellis-vr-optimize-iterations/ecg-cart-vr-hard
 *
 * Bake/render stage (#694):
 *   --bake --bake-res 512            high-to-low normal bake of the champion against --input
 *   --target <low.glb> --bake        bake an explicit low rung against --input (stage-only mode)
 *   --render --render-out <png>      render a grade PNG of the target/champion GLB (ab_render.py)
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, statSync, copyFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NodeIO, type Document, type Mesh, type Node, type Primitive, type Skin } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { withComputeSlot } from "@openclinxr/compute-slots/slots";
import { compactPrimitive, simplify, simplifyPrimitive, weld, weldPrimitive, quantize } from "@gltf-transform/functions";
import { MeshoptSimplifier } from "meshoptimizer";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * Bake stage (#694): the high-to-low normal bake is a pipeline stage, not a hand-run probe.
 * hl_bake.py bakes the high-res raw's detail onto the low rung via Cycles selected-to-active,
 * export_mapped.py attaches the baked map to the low GLB, ab_render.py renders a grade PNG.
 * See tools/openclinxr/asset-pipeline/trellis/bake-probe/hl_bake.py for the bake itself.
 */
const BAKE_SCRIPT = path.join(HERE, "bake-probe", "hl_bake.py");
const EXPORT_MAPPED_SCRIPT = path.join(HERE, "bake-probe", "export_mapped.py");
const RENDER_SCRIPT = path.join(HERE, "bake-probe", "ab_render.py");
/** Ladder cells used BAKE_RES=512; the script default is 2048 (16x the bake work). */
const DEFAULT_BAKE_RES = 512;
export const ITERATE_OPTIMIZE_HELP = "Usage: iterate-optimize.ts --input <raw.glb> --out <dir> [--bake] [--bake-res <n>] [--target <low.glb>] [--render] [--render-out <png>]\n   or: iterate-optimize.ts --input <raw.glb> --out <dir> --face-preserving [--face-preserving-ratio <r>]";

/** Multi-prop share pressure — not Quest 3 device limit. */
const PROP_SHARE = 40_000;
/** Default good-enough single static prop after grade. */
const PROP_PREFERRED = 80_000;
/** Acceptable when few props / grade prefers density. */
const PROP_ACCEPTABLE = 120_000;
/** Early partial station / few props — not full multi-actor envelope. */
const HARD = 180_000;
/** Station-share ladder target (legacy language #239/#250). */
const STATION_SOFT = 60_000;
/** Optional stretch only — never champion default. */
const STRETCH = 25_000;
/** High error so meshopt actually approaches the ratio (default error stops early → plateau). */
const FORCE_ERROR = 1.0;
const WELD_TOL = 1e-4;

/**
 * HB-05 face-preserving rung (D9 deterministic station).
 *
 * Exactly the technique that produced the five promoted HB-05 bytes: per-primitive
 * weld, then simplifyPrimitive at the rung ratio, on every NON-face mesh only.
 * Face meshes (matching FACE_RE) are never touched; the 1-triangle gown marker is
 * never simplified. Joints, morph targets, animations, materials and textures pass
 * through unchanged because only vertex/index buffers of non-face primitives move.
 *
 * This does not repeat the FAILED TREATMENT in
 * tools/openclinxr/evidence/eyebrow-budget/reduce-shipped-eyebrows.ts:10
 * (simplifyPrimitive with error=1 scattered brow strands across the body): that
 * treatment ran unconstrained meshopt simplification directly ON the brow strand
 * mesh, a many-tiny-component primitive where the error budget lets components
 * drift. Here the error budget (FACE_PRESERVING_ERROR = 0.01, one hundred times
 * tighter) applies only to NON-face meshes — body, garments, hair, footwear —
 * whose primitives are large connected surfaces, and face meshes are excluded by
 * name before any simplifier call. Measured: brow bbox unchanged on every body
 * because the brow primitive is never passed to the simplifier.
 *
 * 2026-09-18 eyebrow-visibility: the exclusion is LOAD-BEARING for the fitted
 * brow. The brow is a many-tiny-component strand mesh; ANY meshopt ratio < 1 on
 * it collapses strands (measured: reducer-baked 3,600 -> 1,045 after a 0.4 rung
 * on the nurse). FACE_RE must keep matching the factory brow mesh name
 * (`openclinxr_fitted_eyebrow_*_mesh`); a rename that stops matching silently
 * re-exposes the brow to the simplifier. countFaceTris reports the face total
 * separately so a rung that eats the brow fails loudly on the face count.
 */
const FACE_RE = /eye|brow|lash|teeth|tongue/i;
const GOWN_MARKER = "openclinxr_declared_upper_layers__hospital_gown_mesh";
const FACE_PRESERVING_RATIOS = [0.4, 0.3, 0.15];
const FACE_PRESERVING_ERROR = 0.01;

export function facePreservingRungIds(): string[] {
  return FACE_PRESERVING_RATIOS.map((r) => `fp-r${r}`);
}

export function facePreservingError(): number {
  return FACE_PRESERVING_ERROR;
}

type Rung = {
  iter: number;
  technique: string;
  targetTris: number | null;
  ratio: number;
  triangleCount: number;
  bytes: number;
  aabbVolume: number;
  volumeRatioToRaw: number;
  featureSurvival: "ok" | "collapsed";
  path: string;
};

/** Prefer quality: highest tris still under band (anti-hyperopt). */
function pickMaxUnder(rungs: Rung[], maxTris: number): Rung | undefined {
  return rungs
    .filter((r) => r.triangleCount <= maxTris)
    .sort((a, b) => b.triangleCount - a.triangleCount)[0];
}

function pickChampion(survivors: Rung[]): Rung | undefined {
  return (
    pickMaxUnder(survivors, PROP_PREFERRED) ??
    pickMaxUnder(survivors, PROP_ACCEPTABLE) ??
    pickMaxUnder(survivors, HARD) ??
    survivors.sort((a, b) => a.triangleCount - b.triangleCount)[0]
  );
}

function resolveInput(input: string): string {
  return path.resolve(input);
}

function resolveOut(out: string): string {
  return path.resolve(out);
}

export function parseIterateOptimizeArgv(argv: string[]) {
  let input = "";
  let out = "";
  let bake = false;
  let render = false;
  let target = "";
  let bakeRes = DEFAULT_BAKE_RES;
  let renderOut = "";
  let facePreserving = false;
  let facePreservingRatio = 0;
  const facePreservingKeep: string[] = [];
  const faceLock: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--input") input = argv[++i] ?? "";
    else if (argv[i] === "--out") out = argv[++i] ?? "";
    else if (argv[i] === "--bake") bake = true;
    else if (argv[i] === "--render") render = true;
    else if (argv[i] === "--target") target = argv[++i] ?? "";
    else if (argv[i] === "--bake-res") bakeRes = Number(argv[++i] ?? DEFAULT_BAKE_RES);
    else if (argv[i] === "--render-out") renderOut = argv[++i] ?? "";
    else if (argv[i] === "--face-preserving") facePreserving = true;
    else if (argv[i] === "--face-preserving-ratio") facePreservingRatio = Number(argv[++i] ?? 0);
    else if (argv[i] === "--face-preserving-keep") {
      const nxt = argv[i + 1];
      if (nxt === undefined || nxt.length === 0 || nxt.startsWith("--")) {
        throw new Error("--face-preserving-keep requires a non-empty value that does not start with --");
      }
      facePreservingKeep.push(nxt);
      i += 1;
    } else if (argv[i] === "--face-lock") {
      const nxt = argv[i + 1];
      if (nxt === undefined || nxt.length === 0 || nxt.startsWith("--")) {
        throw new Error("--face-lock requires a non-empty value that does not start with --");
      }
      faceLock.push(nxt);
      i += 1;
    }
  }
  if (!input || !out) {
    throw new Error(
      ITERATE_OPTIMIZE_HELP,
    );
  }
  if (target && !bake && !render) {
    throw new Error("--target requires --bake and/or --render (stage-only mode)");
  }
  if (!Number.isFinite(bakeRes) || bakeRes < 1) {
    throw new Error(`invalid --bake-res ${bakeRes}`);
  }
  if (facePreservingRatio !== 0 && !facePreserving) {
    throw new Error("--face-preserving-ratio requires --face-preserving");
  }
  let facePreservingKeepRes: RegExp[] = [];
  if (facePreservingKeep.length > 0) {
    if (!facePreserving) {
      throw new Error("--face-preserving-keep requires --face-preserving");
    }
    try {
      facePreservingKeepRes = facePreservingKeep.map((s) => new RegExp(s));
    } catch (e) {
      throw new Error(`invalid --face-preserving-keep regex: ${String(e)}`);
    }
  }
  let faceLockRes: RegExp[] = [];
  if (faceLock.length > 0) {
    if (!facePreserving) {
      throw new Error("--face-lock requires --face-preserving");
    }
    try {
      faceLockRes = faceLock.map((s) => new RegExp(s));
    } catch (e) {
      throw new Error(`invalid --face-lock regex: ${String(e)}`);
    }
  }
  if (facePreserving && target) {
    throw new Error("--face-preserving cannot combine with --target (bake/render stage-only mode)");
  }
  return { input: resolveInput(input), out: resolveOut(out), bake, render, target: target ? resolveInput(target) : "", bakeRes, renderOut, facePreserving, facePreservingRatio, facePreservingKeep, facePreservingKeepRes, faceLock, faceLockRes };
}

function parseArgs(argv: string[]) {
  try {
    return parseIterateOptimizeArgv(argv);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
}

async function countTris(glbPath: string): Promise<number> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(glbPath);
  let tris = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      if (idx) tris += idx.getCount() / 3;
    }
  }
  return Math.round(tris);
}

async function aabbVolume(glbPath: string): Promise<number> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(glbPath);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute("POSITION");
      if (!pos) continue;
      const arr = pos.getArray();
      if (!arr) continue;
      for (let i = 0; i < arr.length; i += 3) {
        min[0] = Math.min(min[0], Number(arr[i]));
        min[1] = Math.min(min[1], Number(arr[i + 1]));
        min[2] = Math.min(min[2], Number(arr[i + 2]));
        max[0] = Math.max(max[0], Number(arr[i]));
        max[1] = Math.max(max[1], Number(arr[i + 1]));
        max[2] = Math.max(max[2], Number(arr[i + 2]));
      }
    }
  }
  const dx = max[0] - min[0];
  const dy = max[1] - min[1];
  const dz = max[2] - min[2];
  if (![dx, dy, dz].every(Number.isFinite)) return 0;
  return Math.abs(dx * dy * dz);
}

async function writeSimplified(
  input: string,
  output: string,
  opts: { ratio: number; weldFirst?: boolean; quantizeAfter?: boolean },
): Promise<void> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(input);
  const ops = [];
  if (opts.weldFirst) {
    // gltf-transform 4.x removed the tolerance option; overwrite re-welds existing indices.
    ops.push(weld({ overwrite: true }));
  }
  ops.push(
    simplify({
      simplifier: MeshoptSimplifier,
      ratio: opts.ratio,
      error: FORCE_ERROR,
      lockBorder: false,
    }),
  );
  if (opts.quantizeAfter) {
    ops.push(quantize());
  }
  await doc.transform(...ops);
  await io.write(output, doc);
}

export async function countFaceTris(glbPath: string): Promise<{ tris: number; face: number }> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(glbPath);
  let tris = 0;
  let face = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    let mt = 0;
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      if (idx) mt += idx.getCount() / 3;
    }
    tris += mt;
    if (FACE_RE.test(mesh.getName())) face += mt;
  }
  return { tris: Math.round(tris), face: Math.round(face) };
}

/** Skin joints at or below `head` (MPFB: head, jaw, eye.*, orbicularis*, levator*, ...). */
function headJointIndices(skin: Skin): Set<number> {
  const joints = skin.listJoints();
  const head = joints.find((j) => j.getName() === "head");
  const out = new Set<number>();
  if (!head) return out;
  const under = new Set<Node>([head]);
  const walk = (n: Node) => n.listChildren().forEach((c) => { under.add(c); walk(c); });
  walk(head);
  joints.forEach((j, i) => { if (under.has(j)) out.add(i); });
  return out;
}

/** 1 for vertices whose dominant JOINTS_0 joint is in `heads`. */
function headVertexLock(prim: Primitive, heads: Set<number>): Uint8Array | null {
  const joints = prim.getAttribute("JOINTS_0");
  const weights = prim.getAttribute("WEIGHTS_0");
  if (!joints || !weights || heads.size === 0) return null;
  const lock = new Uint8Array(joints.getCount());
  const j: number[] = [];
  const w: number[] = [];
  for (let v = 0; v < lock.length; v++) {
    joints.getElement(v, j);
    weights.getElement(v, w);
    let best = 0;
    for (let k = 1; k < w.length; k++) if (w[k]! > w[best]!) best = k;
    if (w[best]! > 0 && heads.has(j[best]!)) lock[v] = 1;
  }
  return lock;
}

/** simplifyPrimitive with meshopt vertex_lock (gltf-transform 4.3 has no lock option).
 * The ratio applies to triangles with no locked corner; the rest are counted at full. A target of
 * ratio x all triangles is unreachable once the head is locked, and meshopt then collapsed the
 * unlocked body to its error limit (18z86: Kevin's hands 1676 -> 55 tris, torso/arms 2462 -> 157). */
function simplifyPrimitiveLocked(doc: Document, prim: Primitive, ratio: number, lock: Uint8Array): number {
  const position = prim.getAttribute("POSITION")!;
  const srcIndices = prim.getIndices()!;
  const positions = new Float32Array(position.getArray()!);
  const indices = new Uint32Array(srcIndices.getArray()!);
  let lockedTris = 0;
  for (let t = 0; t < indices.length; t += 3) {
    if (lock[indices[t]!] || lock[indices[t + 1]!] || lock[indices[t + 2]!]) lockedTris++;
  }
  const target = (lockedTris + Math.floor(ratio * (indices.length / 3 - lockedTris))) * 3;
  const [dst] = MeshoptSimplifier.simplifyWithAttributes(
    indices, positions, 3, new Float32Array(0), 0, [], lock, target, FACE_PRESERVING_ERROR,
  );
  prim.setIndices(doc.createAccessor().setType("SCALAR").setBuffer(srcIndices.getBuffer()).setArray(new Uint32Array(dst)));
  if (srcIndices.listParents().length === 1) srcIndices.dispose();
  compactPrimitive(prim);
  if (position.getCount() <= 65534) prim.getIndices()!.setArray(new Uint16Array(prim.getIndices()!.getArray()!));
  return lock.reduce((a, b) => a + b, 0);
}

/** HB-05 face-preserving rung: weld then simplifyPrimitive on non-face primitives only.
 * Meshes whose name matches any of keepRes are skipped exactly like FACE_RE
 * meshes (values live in the manifest argv, not in code).
 * Meshes matching any of lockRes (18z85 chain-facelock) keep every vertex whose
 * dominant JOINTS_0 joint is `head` or below it: the eyelid and canthus skin lives
 * in the body mesh, and decimating it faceted the inner corners (Kevin canthus
 * edges p50 2.5 mm undecimated -> 7.0 mm at fp-r0.3). */
export async function writeFacePreservingRung(
  input: string,
  output: string,
  ratio: number,
  keepRes: RegExp[] = [],
  lockRes: RegExp[] = [],
): Promise<{ tris: number; face: number; locked: number }> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(input);
  const meshSkin = new Map<Mesh, Skin>();
  for (const n of doc.getRoot().listNodes()) {
    const m = n.getMesh();
    const s = n.getSkin();
    if (m && s) meshSkin.set(m, s);
  }
  let locked = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    if (FACE_RE.test(mesh.getName()) || mesh.getName() === GOWN_MARKER) continue;
    if (keepRes.some((re) => re.test(mesh.getName()))) continue;
    const skin = meshSkin.get(mesh);
    const heads = skin && lockRes.some((re) => re.test(mesh.getName())) ? headJointIndices(skin) : null;
    for (const prim of mesh.listPrimitives()) {
      try {
        weldPrimitive(prim);
      } catch {
        // A primitive that cannot weld still simplifies from its raw indices.
      }
      const lock = heads && prim.getIndices() ? headVertexLock(prim, heads) : null;
      if (lock && lock.some((x) => x)) locked += simplifyPrimitiveLocked(doc, prim, ratio, lock);
      else simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio, error: FACE_PRESERVING_ERROR });
    }
  }
  await io.write(output, doc);
  return { ...(await countFaceTris(output)), locked };
}

async function measureRung(
  iter: number,
  technique: string,
  targetTris: number | null,
  ratio: number,
  glbPath: string,
  rawVol: number,
): Promise<Rung> {
  const triangleCount = await countTris(glbPath);
  const vol = await aabbVolume(glbPath);
  const volumeRatioToRaw = rawVol > 0 ? vol / rawVol : 0;
  const featureSurvival: "ok" | "collapsed" =
    triangleCount > 500 && volumeRatioToRaw > 0.05 ? "ok" : "collapsed";
  return {
    iter,
    technique,
    targetTris,
    ratio,
    triangleCount,
    bytes: statSync(glbPath).size,
    aabbVolume: vol,
    volumeRatioToRaw,
    featureSurvival,
    path: glbPath,
  };
}

function resolveBlender(): string {
  if (process.env["OPENCLINXR_BLENDER"] && existsSync(process.env["OPENCLINXR_BLENDER"])) {
    return process.env["OPENCLINXR_BLENDER"];
  }
  if (existsSync("/opt/homebrew/bin/blender")) return "/opt/homebrew/bin/blender";
  return "blender";
}

function runCmd(
  command: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const run = () => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer =
      opts.timeoutMs && opts.timeoutMs > 0
        ? setTimeout(() => {
            child.kill("SIGTERM");
            setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
          }, opts.timeoutMs)
        : null;
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: `${stderr}\n${String(err)}` });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
  return path.basename(command).toLowerCase().includes("blender")
    ? withComputeSlot("blender", { label: "trellis-iterate-optimize", ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}) }, run)
    : run();
}

type BakeOutcome = {
  bakeReportPath: string;
  normalMapPath: string;
  mappedGlbPath: string;
};

/**
 * High-to-low normal bake stage: bakes the high (raw) detail onto a low rung, then attaches the
 * map to a copy of the low GLB so the mapped deliverable can ship or be rendered directly.
 * Per D9, duration is not a constraint — correctness over wall-clock.
 */
async function bakeHighToLow(opts: {
  highGlb: string;
  lowGlb: string;
  outDir: string;
  res: number;
}): Promise<BakeOutcome> {
  const blender = resolveBlender();
  const high = path.resolve(opts.highGlb);
  const low = path.resolve(opts.lowGlb);
  const bakeDir = path.join(path.resolve(opts.outDir), "bake");
  mkdirSync(bakeDir, { recursive: true });
  const env = { ...process.env, BAKE_RES: String(opts.res) };
  console.log(
    `[bake] high-to-low normal bake res=${opts.res} high=${high} low=${low} blender=${blender}`,
  );
  const bake = await runCmd(
    blender,
    ["--background", "--python", BAKE_SCRIPT, "--", high, low, bakeDir],
    { cwd: path.dirname(BAKE_SCRIPT), timeoutMs: 30 * 60_000, env },
  );
  const reportPath = path.join(bakeDir, "bake-report.json");
  if (!existsSync(reportPath)) {
    throw new Error(
      `bake stage: bake-report.json missing after blender (exit ${bake.code}): ${bake.stderr.slice(-800)}`,
    );
  }
  let report: { status?: string; normalMapPath?: string; error?: string };
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8")) as typeof report;
  } catch (e) {
    throw new Error(`bake stage: unparseable bake-report.json: ${String(e)}`);
  }
  if (report.status !== "baked" || !report.normalMapPath || !existsSync(report.normalMapPath)) {
    throw new Error(
      `bake stage: hl_bake reported status=${report.status} error=${report.error ?? "(none)"} ` +
        `map=${report.normalMapPath ?? "(missing)"}`,
    );
  }
  const mappedGlbPath = path.join(
    path.resolve(opts.outDir),
    path.basename(low).replace(/\.glb$/i, "-mapped.glb"),
  );
  const attach = await runCmd(
    blender,
    ["--background", "--python", EXPORT_MAPPED_SCRIPT, "--", low, report.normalMapPath, mappedGlbPath],
    { cwd: path.dirname(EXPORT_MAPPED_SCRIPT), timeoutMs: 10 * 60_000 },
  );
  if (!existsSync(mappedGlbPath) || statSync(mappedGlbPath).size < 1_000) {
    throw new Error(
      `bake stage: mapped export missing (exit ${attach.code}): ${attach.stderr.slice(-800)}`,
    );
  }
  console.log(`[bake] normal map: ${report.normalMapPath}`);
  console.log(
    `[bake] mapped glb: ${mappedGlbPath} (${statSync(mappedGlbPath).size} bytes, ` +
      `${attach.code === 0 ? "attached" : `attach exit ${attach.code}`})`,
  );
  return { bakeReportPath: reportPath, normalMapPath: report.normalMapPath, mappedGlbPath };
}

/** Render a GLB (optionally with a normal map attached) to a grade PNG via ab_render.py. */
async function renderGlb(opts: {
  glb: string;
  normalMapPath: string | null;
  out: string;
}): Promise<void> {
  const blender = resolveBlender();
  const out = path.resolve(opts.out);
  mkdirSync(path.dirname(out), { recursive: true });
  const result = await runCmd(
    blender,
    ["--background", "--python", RENDER_SCRIPT, "--", path.resolve(opts.glb), opts.normalMapPath ?? "NONE", out],
    { cwd: path.dirname(RENDER_SCRIPT), timeoutMs: 10 * 60_000 },
  );
  if (!existsSync(out) || statSync(out).size < 1_000) {
    throw new Error(
      `render stage: PNG missing/small (exit ${result.code}): ${result.stderr.slice(-800)}`,
    );
  }
  console.log(`[render] ${out}`);
}


type StageOutcome = { bake: BakeOutcome | null; renderOut: string | null };

/** Run the bake and/or render stages on one low GLB against the raw input. */
async function runBakeRenderStages(opts: {
  input: string;
  out: string;
  bake: boolean;
  render: boolean;
  target: string;
  bakeRes: number;
  renderOut: string;
}): Promise<StageOutcome> {
  let bakeResult: BakeOutcome | null = null;
  if (opts.bake) {
    bakeResult = await bakeHighToLow({
      highGlb: opts.input,
      lowGlb: opts.target,
      outDir: opts.out,
      res: opts.bakeRes,
    });
  }
  let rendered: string | null = null;
  if (opts.render) {
    rendered = opts.renderOut || path.join(opts.out, "render.png");
    await renderGlb({
      glb: opts.target,
      normalMapPath: bakeResult ? bakeResult.normalMapPath : null,
      out: rendered,
    });
  }
  return { bake: bakeResult, renderOut: rendered };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`${ITERATE_OPTIMIZE_HELP}\n`);
    return;
  }
  const { input, out, bake, render, target, bakeRes, renderOut, facePreserving, facePreservingRatio, facePreservingKeep, facePreservingKeepRes, faceLock, faceLockRes } = parseArgs(argv);
  if (!existsSync(input)) {
    console.error("missing input", input);
    process.exit(2);
  }
  mkdirSync(out, { recursive: true });

  // HB-05 face-preserving mode: one rung per ratio in FACE_PRESERVING_RATIOS
  // (or the single --face-preserving-ratio), face meshes untouched. Deterministic:
  // same input bytes + ratio always yield the same triangle counts.
  if (facePreserving) {
    await MeshoptSimplifier.ready;
    const ratios = facePreservingRatio !== 0 ? [facePreservingRatio] : FACE_PRESERVING_RATIOS;
    const base = path.basename(input).replace(/\.glb$/i, "");
    const rungs = [];
    const includeKeep = facePreservingKeep.length > 0;
    const includeLock = faceLock.length > 0;
    for (const ratio of ratios) {
      const dest = path.join(out, `${base}-fp-r${ratio}.glb`);
      const counts = await writeFacePreservingRung(input, dest, ratio, facePreservingKeepRes, faceLockRes);
      rungs.push({
        label: `fp-r${ratio}`,
        ratio,
        error: FACE_PRESERVING_ERROR,
        ...(includeKeep ? { keep: facePreservingKeep } : {}),
        ...(includeLock ? { lockedVertices: counts.locked } : {}),
        triangleCount: counts.tris,
        faceTriangles: counts.face,
        path: dest,
        bytes: statSync(dest).size,
      });
      console.log(`  fp-r${ratio} → ${counts.tris} tris (face ${counts.face}${includeLock ? `, locked ${counts.locked}` : ""})`);
    }
    writeFileSync(
      path.join(out, "face-preserving-rungs.json"),
      JSON.stringify({ input, mode: "face-preserving", error: FACE_PRESERVING_ERROR, ...(includeKeep ? { keep: facePreservingKeep } : {}), ...(includeLock ? { faceLock } : {}), rungs }, null, 2) + "\n",
    );
    return;
  }

  // Stage-only mode: bake/render an explicit low rung against the raw (used by rung sweeps).
  if (target) {
    if (!existsSync(target)) {
      console.error("missing target", target);
      process.exit(2);
    }
    await runBakeRenderStages({ input, out, bake, render, target, bakeRes, renderOut });
    return;
  }

  await MeshoptSimplifier.ready;

  const rawTris = await countTris(input);
  const rawVol = await aabbVolume(input);
  const rawRung = await measureRung(0, "raw", null, 1, input, rawVol);
  rawRung.path = path.join(out, "raw-copy.glb");
  copyFileSync(input, rawRung.path);
  const rungs: Rung[] = [rawRung];

  const targets = [
    { name: "hard180k", tris: HARD },
    { name: "acceptable120k", tris: PROP_ACCEPTABLE },
    { name: "preferred80k", tris: PROP_PREFERRED },
    { name: "station60k", tris: STATION_SOFT },
    { name: "share40k", tris: PROP_SHARE },
    { name: "stretch25k", tris: STRETCH },
  ];

  // ── Iter 1: direct high-error targets from RAW ───────────────────────────
  console.log("=== ITER 1: direct high-error targets from raw ===");
  for (const t of targets) {
    const ratio = Math.min(1, Math.max(0.001, t.tris / rawTris));
    const dest = path.join(out, `iter1-${t.name}.glb`);
    console.log(`  target ${t.tris} → ratio ${ratio.toFixed(5)}`);
    await writeSimplified(input, dest, { ratio, weldFirst: false });
    const rung = await measureRung(1, `direct_high_error_${t.name}`, t.tris, ratio, dest, rawVol);
    rungs.push(rung);
    console.log(`    → ${rung.triangleCount} tris survival=${rung.featureSurvival}`);
  }

  // ── Iter 2: weld + same targets from RAW ─────────────────────────────────
  console.log("=== ITER 2: weld + high-error targets from raw ===");
  for (const t of targets) {
    const ratio = Math.min(1, Math.max(0.001, t.tris / rawTris));
    const dest = path.join(out, `iter2-weld-${t.name}.glb`);
    console.log(`  weld+target ${t.tris} → ratio ${ratio.toFixed(5)}`);
    await writeSimplified(input, dest, { ratio, weldFirst: true });
    const rung = await measureRung(2, `weld_high_error_${t.name}`, t.tris, ratio, dest, rawVol);
    rungs.push(rung);
    console.log(`    → ${rung.triangleCount} tris survival=${rung.featureSurvival}`);
  }

  // ── Iter 3: quality-preserving seed + quantize; share retarget only if needed ──
  console.log("=== ITER 3: quality-preserving champion seed + quantize ===");
  const ok = rungs.filter((r) => r.featureSurvival === "ok" && r.iter > 0);
  const seed = pickChampion(ok);

  if (!seed) {
    console.error("No surviving rungs");
    process.exit(2);
  }

  const iter3q = path.join(out, "iter3-best-quantize.glb");
  await writeSimplified(seed.path, iter3q, {
    ratio: 1,
    weldFirst: false,
    quantizeAfter: true,
  });
  // quantize alone: re-read seed and quantize without simplify
  {
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    const doc = await io.read(seed.path);
    await doc.transform(quantize());
    await io.write(iter3q, doc);
  }
  const iter3Rung = await measureRung(3, `quantize_from_${seed.technique}`, seed.targetTris, 1, iter3q, rawVol);
  rungs.push(iter3Rung);
  console.log(`  quantize from ${seed.technique} → ${iter3Rung.triangleCount} tris`);

  // Retarget to prop share only when still over preferred (multi-prop pressure path).
  if (seed.triangleCount > PROP_PREFERRED) {
    const ratio = Math.min(1, Math.max(0.001, PROP_SHARE / seed.triangleCount));
    const dest = path.join(out, "iter3-retarget-share40k.glb");
    await writeSimplified(seed.path, dest, { ratio, weldFirst: true });
    const rung = await measureRung(3, "retarget_share40k_from_best", PROP_SHARE, ratio, dest, rawVol);
    rungs.push(rung);
    console.log(`  retarget share40k → ${rung.triangleCount} tris survival=${rung.featureSurvival}`);
  }

  const survivors = rungs.filter((r) => r.featureSurvival === "ok");
  const champion = pickChampion(survivors);

  if (champion) {
    const champPath = path.join(out, "champion.glb");
    copyFileSync(champion.path, champPath);
    champion.path = champPath;
  }

  const stages = champion
    ? await runBakeRenderStages({ input, out, bake, render, target: champion.path, bakeRes, renderOut })
    : { bake: null, renderOut: null };

  const report = {
    skill: "trellis-vr-equipment-optimize",
    technique: "3-iter high-error direct targets + weld + quantize; quality-preserving champion",
    measuredAt: new Date().toISOString(),
    input,
    rawTriangleCount: rawTris,
    budgets: {
      propShare: PROP_SHARE,
      propPreferred: PROP_PREFERRED,
      propAcceptable: PROP_ACCEPTABLE,
      stationSoft: STATION_SOFT,
      hardSkeleton: HARD,
      stretchOptional: STRETCH,
      note:
        "Quest 3 native scene ~1.3–1.8M tris (Meta). Prefer ≤80k prop with grade; ≤40k is share pressure only. Not worn-headset evidence.",
    },
    rungs,
    champion: champion
      ? {
          technique: champion.technique,
          triangleCount: champion.triangleCount,
          path: champion.path,
          underPropShare: champion.triangleCount <= PROP_SHARE,
          underStationSoft: champion.triangleCount <= STATION_SOFT,
          underPropPreferred: champion.triangleCount <= PROP_PREFERRED,
          underPropAcceptable: champion.triangleCount <= PROP_ACCEPTABLE,
          underHard: champion.triangleCount <= HARD,
        }
      : null,
    bakeStage: stages.bake
      ? {
          script: "bake-probe/hl_bake.py",
          attachScript: "bake-probe/export_mapped.py",
          high: input,
          low: champion?.path ?? null,
          resolution: bakeRes,
          bakeReportPath: stages.bake.bakeReportPath,
          normalMapPath: stages.bake.normalMapPath,
          mappedGlbPath: stages.bake.mappedGlbPath,
        }
      : null,
    renderStage: stages.renderOut
      ? { script: "bake-probe/ab_render.py", png: stages.renderOut }
      : null,
    claimScope: [
      "meshopt high-error direct targets from TRELLIS raw",
      "weld before simplify",
      "quality-preserving champion under prop preferred (80k)",
      "not evidence for Quest worn readiness",
    ],
    notEvidenceFor: [
      "Quest 3 readiness",
      "clinical accuracy",
      "photoreal quality",
      "learner runtime adoption",
    ],
    provenVsChainLadder: {
      note: "Chain ratios with default error plateaued ~186k on photoreal and ~59k on hard-surface; direct high-error targets force lower counts when topology allows. Do not force stretch25k when preferred band grades.",
    },
  };

  writeFileSync(path.join(out, "iteration-report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("\n=== CHAMPION ===");
  console.log(JSON.stringify(report.champion, null, 2));
}

const invokedAsCli =
  process.argv[1] !== undefined &&
  (path.resolve(process.argv[1]).endsWith("iterate-optimize.ts") ||
    path.basename(process.argv[1] ?? "").startsWith("iterate-optimize"));
if (invokedAsCli) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
