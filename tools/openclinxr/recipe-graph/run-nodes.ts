/**
 * Run nodes: execute a recipe graph's node commands sequentially, cwd is the
 * repo root, logs + state under <runDir>/runs/<runId>/. One run per scenario
 * at a time. This module never kills processes it did not spawn: there is no
 * cancellation path, the runner only waits for the children it started.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, open, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve as resolvePath } from "node:path";

import type { RecipeGraph, RecipeNode } from "./types.js";
import { commandHash, type Stamp } from "./node-state.js";

export class RunError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "RunError";
    this.status = status;
  }
}

export type RunNodeStatus = "pending" | "running" | "ok" | "failed" | "skipped" | "reused";

export interface RunNodeRecord {
  nodeId: string;
  status: RunNodeStatus;
  exitCode: number | null;
  startedAt: string | null;
  endedAt: string | null;
  /** G1: plain reason when the node did not work, or why it stopped. */
  error?: string;
  seconds?: number;
  inputHashes?: Record<string, string>;
  outputHashes?: Record<string, string>;
}

export interface RunRecord {
  runId: string;
  scenarioId: string;
  runDir: string;
  order: string[];
  status: "running" | "ok" | "failed";
  nodes: RunNodeRecord[];
}

/** True when child is strictly below root (not root itself, not a sibling). */
export function isInside(root: string, child: string): boolean {
  const rel = relative(root, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * The plain-name shapes this code itself creates: scenario ids are
 * letters, digits, underscores, and hyphens, node ids are slug-built stems
 * joined to step ids (allowing an internal dot from an authored plain id),
 * and a run id is run_ plus twelve hex characters.
 * Anything else — separators, dots, percent or backslash forms, NUL, or an
 * absolute path — is refused instead of being joined into a path.
 */
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// Node ids interpolate authored environment and equipment ids, so an internal
// dot from one of those plain ids stays a plain file name; separators, percent
// and backslash forms, NUL, and a leading dot still refuse.
const SAFE_NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_RUN_ID = /^run_[0-9a-f]{12}$/;

export function isSafeRecipeId(value: string): boolean {
  return SAFE_SEGMENT.test(value);
}

export function isSafeNodeId(value: string): boolean {
  return SAFE_NODE_ID.test(value);
}

export function assertSafeRunId(runId: string): void {
  if (!SAFE_RUN_ID.test(runId)) throw new RunError(400, "invalid run id");
}

export function assertSafeNodeId(nodeId: string): void {
  if (!SAFE_NODE_ID.test(nodeId)) throw new RunError(400, "invalid node id");
}

export function runLogPath(runDir: string, runId: string, nodeId: string): string {
  assertSafeRunId(runId);
  assertSafeNodeId(nodeId);
  return join(runDir, "runs", runId, `${nodeId}.log`);
}

export function runStatePath(runDir: string, runId: string): string {
  assertSafeRunId(runId);
  return join(runDir, "runs", runId, "state.json");
}

export async function readLogTail(logFile: string, maxBytes = 8192): Promise<string> {
  try {
    const st = await stat(logFile);
    if (st.size === 0) return "";
    const start = Math.max(0, st.size - maxBytes);
    const fh = await open(logFile, "r");
    try {
      const buf = Buffer.alloc(st.size - start);
      await fh.read(buf, 0, buf.length, start);
      return buf.toString("utf8");
    } finally {
      await fh.close();
    }
  } catch {
    return "";
  }
}

async function hashFileBytes(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

/** File sha256, or a combined sha256 over a directory's sorted entries. */
export async function hashOutputPath(path: string): Promise<string | undefined> {
  try {
    const st = await stat(path);
    if (st.isFile()) return await hashFileBytes(path);
    if (st.isDirectory()) {
      const hash = createHash("sha256");
      const walk = async (dir: string, prefix: string): Promise<void> => {
        const entries = await readdir(dir, { withFileTypes: true });
        entries.sort((a, b) => (a.name < b.name ? -1 : 1));
        for (const entry of entries) {
          const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
          if (entry.isDirectory()) await walk(join(dir, entry.name), rel);
          else if (entry.isFile()) {
            hash.update(`${rel}\n`);
            hash.update(await readFile(join(dir, entry.name)));
            hash.update("\n");
          }
        }
      };
      await walk(path, "");
      return hash.digest("hex");
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function hashNodeOutputs(node: RecipeNode): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const output of node.outputs) {
    const hash = await hashOutputPath(output.resolvedPath);
    if (hash !== undefined) out[output.resolvedPath] = hash;
  }
  return out;
}

/**
 * G1 reuse inputs: every existing file the command reads (upstream
 * artifacts and explicit inputs named in argv, copyBefore source, staged
 * inputs) except the node's own outputs and the tool script itself (the
 * tool's sha is already inside commandHash). Hashing these plus the
 * command is what proves a finished node may be reused.
 */
async function collectInputHashes(node: RecipeNode, repoRoot: string): Promise<Record<string, string>> {
  const outputPaths = new Set(node.outputs.map((o) => o.resolvedPath));
  const toolAbs = resolvePath(repoRoot, node.tool);
  const candidates = new Set<string>();
  for (const token of node.command) {
    if (typeof token !== "string" || token.startsWith("-") || !token.includes("/")) continue;
    const abs = isAbsolute(token) ? token : join(repoRoot, token);
    if (abs === toolAbs || outputPaths.has(abs)) continue;
    candidates.add(abs);
  }
  if (node.copyBefore !== undefined) candidates.add(node.copyBefore.from);
  for (const input of node.stageInputs ?? []) candidates.add(input.from);
  const out: Record<string, string> = {};
  for (const path of [...candidates].sort((a, b) => Number(a > b) - Number(a < b))) {
    try {
      const st = await stat(path);
      if (st.isFile()) out[path] = await hashFileBytes(path);
    } catch {
      /* missing inputs are the tool's plain refusal to report, not ours */
    }
  }
  return out;
}

function hashesEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a).sort((x, y) => Number(x > y) - Number(x < y));
  const bKeys = Object.keys(b).sort((x, y) => Number(x > y) - Number(x < y));
  return aKeys.length === bKeys.length && aKeys.every((key, i) => key === bKeys[i] && a[key] === b[key]);
}

async function readStamp(runDir: string, nodeId: string): Promise<Stamp | undefined> {
  try {
    assertSafeNodeId(nodeId);
    const stamp = JSON.parse(await readFile(join(runDir, "stamps", `${nodeId}.json`), "utf8")) as Stamp;
    return stamp.nodeId === nodeId ? stamp : undefined;
  } catch {
    return undefined;
  }
}

/** Plain words for a failed node: the log's own refusal line, shortened. */
export function plainReasonFromLog(logTail: string, exitCode: number | null): string {
  const lines = logTail.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  const wanted = [...lines].reverse().find((l) =>
    /refusing|failed|error|exception|not found|missing|did not|refused/i.test(l) && !l.startsWith("[recipe] exit code")
  );
  const pick = wanted ?? [...lines].reverse().find((l) => !l.startsWith("[recipe]"));
  if (pick !== undefined) return pick.length > 240 ? `${pick.slice(0, 240)}…` : pick;
  return `exit code ${String(exitCode ?? "unknown")}`;
}

/** G1: a persisted run record (survives page close and server restart). */
export async function readPersistedRun(runDir: string, runId: string): Promise<RunRecord | undefined> {
  try {
    const record = JSON.parse(await readFile(runStatePath(runDir, runId), "utf8")) as RunRecord;
    return record.runId === runId ? record : undefined;
  } catch {
    return undefined;
  }
}

export async function readLatestPersistedRun(runDir: string): Promise<RunRecord | undefined> {
  let dirs: string[] = [];
  try {
    dirs = await readdir(join(runDir, "runs"));
  } catch {
    return undefined;
  }
  let best: { record: RunRecord; mtime: number } | undefined;
  for (const dir of dirs) {
    const record = await readPersistedRun(runDir, dir);
    if (record === undefined) continue;
    const mtime = await stat(runStatePath(runDir, dir)).then((s) => s.mtimeMs).catch(() => 0);
    if (best === undefined || mtime > best.mtime) best = { record, mtime };
  }
  return best?.record;
}

/** Files of a 4K skin pack, as build_high_tier.py names them. */
const SKIN_HIGH_FILES = {
  manifest: "manifest.json",
  albedo: "albedo.webp",
  normal: "normal.png",
  roughness: "roughness.png",
} as const;

/** G1: heavy steps run through the machine heavy-slot, one at a time. */
const HEAVY_STEP_IDS = new Set([
  "anny_guide",
  "mpfb_bake",
  "gown_fit",
  "case_skin",
  "garment_refit",
  "teeth_swap",
  "skin_high",
  "strand_hair",
  "room_chain",
  "equipment_generate",
  "humanoid_lod",
  "resting_pose",
]);

export function wrapHeavyCommand(node: RecipeNode): string[] {
  if (!HEAVY_STEP_IDS.has(node.stepId)) return node.command;
  const label = `recipe-${node.stepId}`.replace(/[^A-Za-z0-9-]/g, "-");
  return ["pnpm", "exec", "tsx", "tools/openclinxr/openclaw/heavy-slot.ts", label, "--", ...node.command];
}

/**
 * G1 bundle: one resolved bundle file per case version under runDir,
 * written when a run completes with every actor (and the room, when the
 * graph has one) built. Actors carry their finished GLB, LOD catalog and
 * hair outputs with hashes; dispatched only — playing it is the next card.
 */
export async function writeBundle(graph: RecipeGraph, record: RunRecord): Promise<string | undefined> {
  if (graph.savedCase !== true) return undefined;
  const version = typeof graph.scenarioVersion === "number" ? graph.scenarioVersion : 1;
  const actorIds: string[] = [];
  for (const node of graph.nodes) {
    if (node.actorId !== undefined && !actorIds.includes(node.actorId)) actorIds.push(node.actorId);
  }
  const actors: Array<Record<string, unknown>> = [];
  for (const actorId of actorIds) {
    const nodes = graph.nodes.filter((n) => n.actorId === actorId);
    // CH2: a person with a missing skin (or any unavailable step) is never
    // written into a playable bundle. Body and clothes may build; the
    // bundle waits for skin.
    if (nodes.some((n) => n.unavailable !== undefined)) return undefined;
    const outOf = (stepId: string, name: string) =>
      nodes.find((n) => n.stepId === stepId)?.outputs.find((o) => o.name === name)?.resolvedPath;
    const glb = outOf("eye_texture", "glb") ?? nodes.find((n) => n.stepId === "humanoid_lod")?.outputs[0]?.resolvedPath;
    if (glb === undefined || !existsSync(glb)) return undefined;
    const catalog = outOf("humanoid_lod", "catalog");
    const lodManifest = catalog !== undefined ? join(catalog, "manifest.json") : undefined;
    if (catalog !== undefined && (lodManifest === undefined || !existsSync(lodManifest))) return undefined;
    const hairNode = nodes.find((n) => n.stepId === "strand_hair");
    const hair: Record<string, string> = {};
    const hashes: Record<string, string> = {};
    const glbHash = await hashOutputPath(glb);
    if (glbHash !== undefined) hashes[glb] = glbHash;
    if (catalog !== undefined && lodManifest !== undefined) {
      const h = await hashOutputPath(lodManifest);
      if (h !== undefined) hashes[lodManifest] = h;
    }
    for (const output of hairNode?.outputs ?? []) {
      if (output.name === "groomDir") continue;
      hair[output.name] = output.resolvedPath;
      if (!existsSync(output.resolvedPath)) return undefined;
      const h = await hashOutputPath(output.resolvedPath);
      if (h !== undefined) hashes[output.resolvedPath] = h;
    }
    // PHY9: the settled resting pose rides the bundle where the graph built
    // one (lying/seated actor); absent, the actor entry is unchanged.
    const poseNode = nodes.find((n) => n.stepId === "resting_pose");
    const restingPose = poseNode?.outputs.find((o) => o.name === "pose")?.resolvedPath;
    if (poseNode !== undefined && (restingPose === undefined || !existsSync(restingPose))) return undefined;
    if (restingPose !== undefined) {
      const h = await hashOutputPath(restingPose);
      if (h !== undefined) hashes[restingPose] = h;
    }
    // The 4K skin pack rides the bundle file by file, so each is hash-checked.
    const skinPack = outOf("skin_high", "pack");
    const skinHigh: Record<string, string> = {};
    if (skinPack !== undefined) {
      for (const [name, file] of Object.entries(SKIN_HIGH_FILES)) {
        const path = join(skinPack, file);
        const h = existsSync(path) ? await hashOutputPath(path) : undefined;
        if (h === undefined) return undefined;
        skinHigh[name] = path;
        hashes[path] = h;
      }
    }
    actors.push({
      actorId,
      glb,
      lod: lodManifest ?? null,
      hair,
      ...(restingPose !== undefined ? { restingPose } : {}),
      ...(skinPack !== undefined ? { skinHigh } : {}),
      hashes,
    });
  }
  // LAY1: the built room is room_chain's; room_layout's plan rides beside it.
  const roomNode = graph.nodes.find((n) => n.stepId === "room_chain") ?? graph.nodes.find((n) => n.family === "room");
  let room: Record<string, unknown> = {};
  if (roomNode !== undefined) {
    const hashes: Record<string, string> = {};
    for (const output of roomNode.outputs) {
      room[output.name] = output.resolvedPath;
      if (!output.optional && !existsSync(output.resolvedPath)) return undefined;
      const h = await hashOutputPath(output.resolvedPath);
      if (h !== undefined) hashes[output.resolvedPath] = h;
    }
    const layoutNode = graph.nodes.find((n) => n.stepId === "room_layout");
    const layoutPlan = layoutNode?.outputs.find((o) => o.name === "plan")?.resolvedPath;
    if (layoutPlan !== undefined && existsSync(layoutPlan)) {
      room["layoutPlan"] = layoutPlan;
      const h = await hashOutputPath(layoutPlan);
      if (h !== undefined) hashes[layoutPlan] = h;
    }
    room = { ...room, hashes };
  }
  const bundle = {
    caseId: graph.scenarioId,
    version,
    identity: graph.scenarioIdentity ?? null,
    recipeIdentity: graph.scenarioIdentity ?? null,
    actors,
    room,
    runId: record.runId,
    builtAt: new Date().toISOString(),
  };
  const path = join(record.runDir, `bundle-v${version}.json`);
  await writeFile(path, `${JSON.stringify(bundle, null, 2)}\n`);
  return path;
}

function downstreamMap(graph: RecipeGraph): Map<string, string[]> {
  const downstream = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = downstream.get(e.from) ?? [];
    list.push(e.to);
    downstream.set(e.from, list);
  }
  return downstream;
}

/** Entry node plus all downstream nodes (the closure a run of that entry covers). */
function downstreamClosure(graph: RecipeGraph, entryNodeId: string): Set<string> {
  const ids = new Set(graph.nodes.map((n) => n.nodeId));
  if (!ids.has(entryNodeId)) throw new RunError(404, `unknown node "${entryNodeId}"`);
  const downstream = downstreamMap(graph);
  const closure = new Set<string>([entryNodeId]);
  const queue = [entryNodeId];
  while (queue.length > 0) {
    const cur = queue.pop() as string;
    for (const next of downstream.get(cur) ?? []) {
      if (!ids.has(next)) continue;
      if (!closure.has(next)) {
        closure.add(next);
        queue.push(next);
      }
    }
  }
  return closure;
}

function topologicalOrder(graph: RecipeGraph, closure: ReadonlySet<string>, entryLabel: string): string[] {
  const downstream = downstreamMap(graph);
  const indegree = new Map<string, number>();
  for (const id of closure) indegree.set(id, 0);
  for (const e of graph.edges) {
    if (closure.has(e.from) && closure.has(e.to)) {
      indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
    }
  }
  const position = new Map(graph.nodes.map((n, i) => [n.nodeId, i] as [string, number]));
  const ready = [...closure].filter((id) => (indegree.get(id) ?? 0) === 0);
  ready.sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
  const order: string[] = [];
  while (ready.length > 0) {
    const cur = ready.shift() as string;
    order.push(cur);
    for (const next of downstream.get(cur) ?? []) {
      if (!closure.has(next)) continue;
      const deg = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, deg);
      if (deg === 0) {
        ready.push(next);
        ready.sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
      }
    }
  }
  if (order.length !== closure.size) {
    throw new RunError(400, `cycle in recipe graph downstream of "${entryLabel}"`);
  }
  return order;
}

/** Entry node plus all downstream nodes, in topological order (deterministic). */
export function planRunOrder(graph: RecipeGraph, entryNodeId: string): string[] {
  return topologicalOrder(graph, downstreamClosure(graph, entryNodeId), entryNodeId);
}

/** RFC 6901 pointer read; undefined when any segment is absent. */
function readPointer(doc: unknown, pointer: string): unknown {
  let cur: unknown = doc;
  for (const raw of pointer.split("/").slice(1)) {
    const seg = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function spawnToLog(command: string[], logFile: string, cwd: string): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (code: number | null): void => {
      if (!settled) {
        settled = true;
        resolve(code);
      }
    };
    if (command.length === 0) {
      const stream = createWriteStream(logFile, { flags: "w" });
      stream.end("[recipe] empty command\n", () => done(1));
      return;
    }
    const head = command[0] as string;
    const env = { ...process.env };
    delete env["NODE_OPTIONS"];
    const child = spawn(head, command.slice(1), { cwd, env });
    const stream = createWriteStream(logFile, { flags: "w" });
    child.stdout.on("data", (d: Buffer) => {
      stream.write(d);
    });
    child.stderr.on("data", (d: Buffer) => {
      stream.write(d);
    });
    child.on("error", (err: Error) => {
      stream.end(`[recipe] spawn error: ${err.message}\n`, () => done(null));
    });
    child.on("close", (code: number | null) => {
      stream.end(`[recipe] exit code ${String(code)}\n`, () => done(code));
    });
  });
}

export class RunManager {
  private readonly repoRoot: string;
  private readonly runs = new Map<string, RunRecord>();
  private readonly activeByScenario = new Map<string, string>();

  constructor(opts: { repoRoot: string }) {
    this.repoRoot = opts.repoRoot;
  }

  /**
   * `recompile`, when given, is called before every node after the first: an
   * input that was seeded from the shipped GLB at run start (its upstream had
   * no output yet) must read the upstream's fresh output once that node ran.
   */
  startRun(
    scenarioId: string,
    graph: RecipeGraph,
    entryNodeId: string | string[],
    recompile?: () => Promise<RecipeGraph>,
  ): { runId: string; order: string[] } {
    if (this.activeByScenario.has(scenarioId)) {
      throw new RunError(409, `a run is already in progress for "${scenarioId}"`);
    }
    // G2-5b: one press starts ONE server-side run covering every entry
    // (each actor's bake closure plus the room). PHY9: the union of the
    // entry closures is topologically sorted as one graph, so a node with
    // edges from two entries (resting_pose: person + room_layout) runs
    // after BOTH upstreams, never at its first entry's position.
    const entries = Array.isArray(entryNodeId) ? entryNodeId : [entryNodeId];
    if (entries.length === 0) throw new RunError(400, "no entry node given");
    const union = new Set<string>();
    for (const entry of entries) {
      for (const nodeId of downstreamClosure(graph, entry)) union.add(nodeId);
    }
    const order = topologicalOrder(graph, union, entries.join(", "));
    const runId = `run_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const record: RunRecord = {
      runId,
      scenarioId,
      runDir: graph.runDir,
      order,
      status: "running",
      nodes: order.map((nodeId) => ({
        nodeId,
        status: "pending",
        exitCode: null,
        startedAt: null,
        endedAt: null,
      })),
    };
    this.runs.set(`${scenarioId}/${runId}`, record);
    this.activeByScenario.set(scenarioId, runId);
    void this.execute(graph, record, recompile);
    return { runId, order };
  }

  getRun(scenarioId: string, runId: string): RunRecord | undefined {
    return this.runs.get(`${scenarioId}/${runId}`);
  }

  private async persist(record: RunRecord): Promise<void> {
    try {
      await writeFile(runStatePath(record.runDir, record.runId), `${JSON.stringify(record, null, 2)}\n`);
    } catch (err) {
      console.error(`[recipe] failed to persist run state: ${String(err)}`);
    }
  }

  private async persistStamp(graph: RecipeGraph, record: RunRecord, nr: RunNodeRecord): Promise<void> {
    const node = graph.nodes.find((candidate) => candidate.nodeId === nr.nodeId);
    if (!node || !nr.endedAt || (nr.status !== "ok" && nr.status !== "failed" && nr.status !== "reused")) return;
    try {
      assertSafeNodeId(nr.nodeId);
      const logTail = nr.status === "failed" ? await readLogTail(runLogPath(record.runDir, record.runId, nr.nodeId), 2048) : undefined;
      await mkdir(join(record.runDir, "stamps"), { recursive: true });
      await writeFile(join(record.runDir, "stamps", `${nr.nodeId}.json`), `${JSON.stringify({
        nodeId: nr.nodeId,
        runId: record.runId,
        status: nr.status === "reused" ? "ok" : nr.status,
        endedAt: nr.endedAt,
        commandHash: commandHash(node),
        ...(logTail === undefined ? {} : { logTail }),
        ...(nr.startedAt !== null ? { startedAt: nr.startedAt } : {}),
        ...(nr.seconds !== undefined ? { seconds: nr.seconds } : {}),
        ...(nr.inputHashes !== undefined ? { inputHashes: nr.inputHashes } : {}),
        ...(nr.outputHashes !== undefined ? { outputHashes: nr.outputHashes } : {}),
        ...(nr.status === "reused" ? { reused: true } : {}),
      }, null, 2)}\n`);
    } catch (err) {
      console.error(`[recipe] failed to persist node stamp: ${String(err)}`);
    }
  }

  private async execute(initialGraph: RecipeGraph, record: RunRecord, recompile?: () => Promise<RecipeGraph>): Promise<void> {
    let graph = initialGraph;
    try {
      await mkdir(join(record.runDir, "runs", record.runId), { recursive: true });
      await this.persist(record);
      const stopped = new Map<string, { stepId: string; title: string }>();
      for (const [index, nr] of record.nodes.entries()) {
        if (index > 0 && recompile !== undefined) graph = await recompile();
        const node = graph.nodes.find((n) => n.nodeId === nr.nodeId);
        if (node === undefined) {
          throw new Error(`node "${nr.nodeId}" vanished from graph`);
        }
        // CH2/CH2b: an unavailable step (child skin, under-6 body) is
        // skipped with its plain reason, never spawned; everything
        // downstream of it stops at ANY depth for the same reason
        // (transitive through this run's skipped set), except the body
        // and clothes steps, which do not need the skin step and keep
        // building when the unavailable ancestor is the skin.
        const upstream = graph.edges
          .filter((edge) => edge.to === node.nodeId)
          .map((edge) => graph.nodes.find((n) => n.nodeId === edge.from))
          .filter((parent): parent is RecipeNode => parent !== undefined);
        const stoppedOriginOf = (parent: RecipeNode): { stepId: string; title: string } | undefined => {
          if (parent.unavailable !== undefined) return { stepId: parent.stepId, title: parent.title };
          return stopped.get(parent.nodeId);
        };
        const BODY_AND_CLOTHES_STEPS = new Set(["anny_guide", "mpfb_bake", "garment_refit"]);
        const stoppingParent = upstream
          .map((parent) => ({ parent, origin: stoppedOriginOf(parent) }))
          .find(({ origin }) => origin !== undefined);
        // CH2c (reviews/CH2b FIX 3a): the body/clothes exemption holds only
        // when EVERY stopped ancestor originates at the skin step. The old
        // first-match test let garment_refit run when mpfb_bake was also
        // unavailable (age 5.99), because the skin origin was found first.
        const allOrigins = upstream
          .map((parent) => stoppedOriginOf(parent))
          .filter((origin) => origin !== undefined);
        const exemptBodyOrClothes =
          BODY_AND_CLOTHES_STEPS.has(node.stepId) &&
          allOrigins.length > 0 &&
          allOrigins.every((origin) => origin.stepId === "case_skin");
        // CH2b: a child gown step in a stored graph refuses at run too
        // (compile refuses it; this guards a graph built before that rule).
        // CH2c (reviews/CH2b FIX 3b): ANY unavailable case_skin for this
        // actor counts — not only today's exact sentence, which a stored
        // graph from before that wording would not carry.
        const childSkinGap = graph.nodes.some(
          (candidate) =>
            candidate.actorId !== undefined &&
            candidate.actorId === node.actorId &&
            candidate.stepId === "case_skin" &&
            candidate.unavailable !== undefined,
        );
        const childGownRefused = node.stepId === "gown_fit" && childSkinGap;
        if (node.unavailable !== undefined || childGownRefused === true || (stoppingParent !== undefined && !exemptBodyOrClothes)) {
          const origin = childGownRefused
            ? { stepId: node.stepId, title: node.title }
            : node.unavailable !== undefined
              ? { stepId: node.stepId, title: node.title }
              : (stoppingParent?.origin as { stepId: string; title: string });
          stopped.set(node.nodeId, origin);
          nr.status = "skipped";
          nr.error = childGownRefused
            ? "Refused: the hospital gown is not offered to a child. Choose a marked child top and bottoms instead."
            : node.unavailable ??
              `Stopped: ${origin.title} is not available for this actor.`;
          nr.endedAt = new Date().toISOString();
          const skippedLog = runLogPath(record.runDir, record.runId, nr.nodeId);
          await mkdir(dirname(skippedLog), { recursive: true });
          await writeFile(skippedLog, `[recipe] skipped: ${nr.error}\n`);
          await this.persist(record);
          continue;
        }
        nr.status = "running";
        nr.startedAt = new Date().toISOString();
        await this.persist(record);
        // G1 reuse: a finished node whose command and input hashes still
        // match and whose outputs still hash to the recorded values is not
        // spawned again (changing hair colour must not rebake the body).
        // Input hashes are captured before any output is cleared.
        const inputsNow = await collectInputHashes(node, this.repoRoot);
        nr.inputHashes = inputsNow;
        // Declared stage inputs are integrity-checked on every run, reused
        // or not: a wrong declared sha must fail before spawn, never be
        // bypassed by a stamp from an earlier good run.
        let stageInputsOk = true;
        for (const input of node.stageInputs ?? []) {
          const sha = await hashFileBytes(input.from).catch(() => "");
          if (sha !== input.sha256) stageInputsOk = false;
        }
        const stamp = stageInputsOk ? await readStamp(record.runDir, nr.nodeId) : undefined;
        if (
          stamp?.status === "ok" &&
          stamp.commandHash === commandHash(node) &&
          stamp.inputHashes !== undefined &&
          hashesEqual(stamp.inputHashes, inputsNow) &&
          stamp.outputHashes !== undefined &&
          hashesEqual(stamp.outputHashes, await hashNodeOutputs(node)) &&
          node.outputs.every((o) => o.optional === true || existsSync(o.resolvedPath))
        ) {
          nr.status = "reused";
          nr.exitCode = 0;
          nr.endedAt = new Date().toISOString();
          // G2-5a: keep the last real build seconds so the page's expected
          // minutes survive a reused run (persistStamp writes these back).
          nr.seconds = stamp.seconds ?? 0;
          nr.outputHashes = stamp.outputHashes;
          const logFile = runLogPath(record.runDir, record.runId, nr.nodeId);
          await mkdir(dirname(logFile), { recursive: true });
          await writeFile(logFile, "[recipe] reused: command and inputs unchanged, outputs still match the recorded hashes\n");
          await this.persistStamp(graph, record, nr);
          await this.persist(record);
          continue;
        }
        for (const out of node.outputs) {
          // A re-run starts from empty owned outputs: tools such as the LOD
          // catalog refuse an existing dir, and a stale file would hide a run
          // that wrote nothing. Only paths inside this scenario's runDir are
          // cleared; shipped assets are never touched.
          if (isInside(record.runDir, out.resolvedPath)) {
            await rm(out.resolvedPath, { recursive: true, force: true });
          }
          await mkdir(dirname(out.resolvedPath), { recursive: true });
        }
        // D2 copy-first: in-place tools edit only the node's own output, so
        // seed it from the upstream edge's output before spawning. A missing
        // source fails the node here, not deep inside the tool's traceback.
        for (const input of node.stageInputs ?? []) {
          const bytes = await readFile(input.from);
          const sha = createHash("sha256").update(bytes).digest("hex");
          if (sha !== input.sha256) {
            throw new Error(`stage input ${input.name}: sha256 ${sha} != declared ${input.sha256} (${input.from})`);
          }
          await mkdir(dirname(input.to), { recursive: true });
          await writeFile(input.to, bytes);
        }
        if (node.copyBefore !== undefined) {
          await mkdir(dirname(node.copyBefore.to), { recursive: true });
          await copyFile(node.copyBefore.from, node.copyBefore.to);
        }
        const logFile = runLogPath(record.runDir, record.runId, nr.nodeId);
        let code = await spawnToLog(wrapHeavyCommand(node), logFile, this.repoRoot);
        if (code === 0 && node.identityWhen !== undefined && existsSync(node.identityWhen.report)) {
          const id = node.identityWhen;
          let status: unknown;
          try {
            status = readPointer(JSON.parse(await readFile(id.report, "utf8")) as unknown, id.pointer);
          } catch {
            status = undefined;
          }
          if (Object.is(status, id.equals) && !existsSync(id.to)) {
            await copyFile(id.from, id.to);
            await appendFile(logFile, `[recipe] identity: ${id.pointer} = ${JSON.stringify(id.equals)}; copied ${id.from} -> ${id.to}\n`);
          }
        }
        if (code === 0) {
          // Exit 0 is not enough: a tool can exit 0 without writing (Blender
          // without --python-exit-code). Every owned output must exist.
          const missing = node.outputs.filter((o) => !o.optional && isInside(record.runDir, o.resolvedPath) && !existsSync(o.resolvedPath));
          if (missing.length > 0) {
            await appendFile(logFile, `[recipe] exit 0 but declared output(s) missing: ${missing.map((o) => `${o.name}=${o.resolvedPath}`).join(", ")}\n`);
            code = 1;
          }
        }
        nr.exitCode = code;
        nr.endedAt = new Date().toISOString();
        nr.seconds =
          nr.startedAt !== null
            ? Math.round(((Date.parse(nr.endedAt) - Date.parse(nr.startedAt)) / 1000) * 10) / 10
            : undefined;
        nr.outputHashes = await hashNodeOutputs(node);
        if (code === 0) {
          nr.status = "ok";
          await this.persistStamp(graph, record, nr);
          await this.persist(record);
          continue;
        }
        nr.status = "failed";
        nr.error = plainReasonFromLog(await readLogTail(logFile, 8192), code);
        await this.persistStamp(graph, record, nr);
        record.status = "failed";
        let rest = false;
        for (const later of record.nodes) {
          if (later.nodeId === nr.nodeId) {
            rest = true;
            continue;
          }
          if (rest && later.status === "pending") {
            later.status = "skipped";
            later.error = `${node.title} did not work, so this step stopped.`;
          }
        }
        await this.persist(record);
        return;
      }
      record.status = "ok";
      try {
        await writeBundle(graph, record);
      } catch (err) {
        console.error(`[recipe] bundle write failed for run ${record.runId}: ${String(err)}`);
      }
      await this.persist(record);
    } catch (err) {
      for (const nr of record.nodes) {
        if (nr.status === "running") {
          nr.status = "failed";
          nr.error = plainReasonFromLog(String(err), null);
          nr.endedAt = new Date().toISOString();
          const log = runLogPath(record.runDir, record.runId, nr.nodeId);
          try {
            await writeFile(log, `[recipe] failed before spawn: ${String(err)}\n`);
          } catch {
            // The run record remains the fallback if the log directory is unavailable.
          }
          await this.persistStamp(graph, record, nr);
        } else if (nr.status === "pending") {
          nr.status = "failed";
          nr.error = "Stopped because an earlier step did not work.";
        }
      }
      console.error(`[recipe] run ${record.runId} crashed: ${String(err)}`);
      // Status flips only after stamps are written, so anyone polling the
      // record never observes a failed run whose stamp is still in flight.
      record.status = "failed";
      await this.persist(record);
    } finally {
      if (this.activeByScenario.get(record.scenarioId) === record.runId) {
        this.activeByScenario.delete(record.scenarioId);
      }
    }
  }
}
