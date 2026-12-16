/**
 * Run nodes: execute a recipe graph's node commands sequentially, cwd is the
 * repo root, logs + state under <runDir>/runs/<runId>/. One run per scenario
 * at a time. This module never kills processes it did not spawn: there is no
 * cancellation path, the runner only waits for the children it started.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

import type { RecipeGraph } from "./types.js";
import { commandHash } from "./node-state.js";

export class RunError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "RunError";
    this.status = status;
  }
}

export type RunNodeStatus = "pending" | "running" | "ok" | "failed" | "skipped";

export interface RunNodeRecord {
  nodeId: string;
  status: RunNodeStatus;
  exitCode: number | null;
  startedAt: string | null;
  endedAt: string | null;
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

export function runLogPath(runDir: string, runId: string, nodeId: string): string {
  return join(runDir, "runs", runId, `${nodeId}.log`);
}

export function runStatePath(runDir: string, runId: string): string {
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

/** Entry node plus all downstream nodes, in topological order (deterministic). */
export function planRunOrder(graph: RecipeGraph, entryNodeId: string): string[] {
  const ids = new Set(graph.nodes.map((n) => n.nodeId));
  if (!ids.has(entryNodeId)) throw new RunError(404, `unknown node "${entryNodeId}"`);
  const downstream = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = downstream.get(e.from) ?? [];
    list.push(e.to);
    downstream.set(e.from, list);
  }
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
    throw new RunError(400, `cycle in recipe graph downstream of "${entryNodeId}"`);
  }
  return order;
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
    const child = spawn(head, command.slice(1), { cwd });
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
    entryNodeId: string,
    recompile?: () => Promise<RecipeGraph>,
  ): { runId: string; order: string[] } {
    if (this.activeByScenario.has(scenarioId)) {
      throw new RunError(409, `a run is already in progress for "${scenarioId}"`);
    }
    const order = planRunOrder(graph, entryNodeId);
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
    if (!node || !nr.endedAt || (nr.status !== "ok" && nr.status !== "failed")) return;
    try {
      const logTail = nr.status === "failed" ? await readLogTail(runLogPath(record.runDir, record.runId, nr.nodeId), 2048) : undefined;
      await mkdir(join(record.runDir, "stamps"), { recursive: true });
      await writeFile(join(record.runDir, "stamps", `${nr.nodeId}.json`), `${JSON.stringify({
        nodeId: nr.nodeId,
        runId: record.runId,
        status: nr.status,
        endedAt: nr.endedAt,
        commandHash: commandHash(node),
        ...(logTail === undefined ? {} : { logTail }),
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
      for (const [index, nr] of record.nodes.entries()) {
        if (index > 0 && recompile !== undefined) graph = await recompile();
        const node = graph.nodes.find((n) => n.nodeId === nr.nodeId);
        if (node === undefined) {
          throw new Error(`node "${nr.nodeId}" vanished from graph`);
        }
        nr.status = "running";
        nr.startedAt = new Date().toISOString();
        await this.persist(record);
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
        let code = await spawnToLog(node.command, logFile, this.repoRoot);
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
        if (code === 0) {
          nr.status = "ok";
          await this.persistStamp(graph, record, nr);
          await this.persist(record);
          continue;
        }
        nr.status = "failed";
        await this.persistStamp(graph, record, nr);
        record.status = "failed";
        let rest = false;
        for (const later of record.nodes) {
          if (later.nodeId === nr.nodeId) {
            rest = true;
            continue;
          }
          if (rest && later.status === "pending") later.status = "skipped";
        }
        await this.persist(record);
        return;
      }
      record.status = "ok";
      await this.persist(record);
    } catch (err) {
      record.status = "failed";
      for (const nr of record.nodes) {
        if (nr.status === "running") {
          nr.status = "failed";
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
        }
      }
      console.error(`[recipe] run ${record.runId} crashed: ${String(err)}`);
      await this.persist(record);
    } finally {
      if (this.activeByScenario.get(record.scenarioId) === record.runId) {
        this.activeByScenario.delete(record.scenarioId);
      }
    }
  }
}
