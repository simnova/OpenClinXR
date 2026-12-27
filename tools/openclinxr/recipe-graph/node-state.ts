import { createHash } from "node:crypto";

import type { RecipeGraph, RecipeNode } from "./types.js";

export type Stamp = {
  nodeId: string;
  runId: string;
  status: "ok" | "failed";
  endedAt: string;
  commandHash: string;
  logTail?: string;
  /** G1: reuse evidence — inputs hashed before the run, outputs after. */
  inputHashes?: Record<string, string>;
  outputHashes?: Record<string, string>;
  startedAt?: string;
  seconds?: number;
  reused?: boolean;
};

export function commandHash(node: Pick<RecipeNode, "command" | "toolSha256" | "copyBefore">): string {
  return createHash("sha256")
    .update(JSON.stringify({ command: node.command, toolSha256: node.toolSha256, copyFrom: node.copyBefore?.from ?? null }))
    .digest("hex");
}

function topologicalNodes(graph: RecipeGraph): RecipeNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const incoming = new Map<string, number>(graph.nodes.map((node) => [node.nodeId, 0]));
  const outgoing = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge.to);
    outgoing.set(edge.from, list);
  }
  const position = new Map(graph.nodes.map((node, index) => [node.nodeId, index]));
  const ready = graph.nodes.filter((node) => (incoming.get(node.nodeId) ?? 0) === 0);
  const ordered: RecipeNode[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => (position.get(a.nodeId) ?? 0) - (position.get(b.nodeId) ?? 0));
    const node = ready.shift() as RecipeNode;
    ordered.push(node);
    for (const next of outgoing.get(node.nodeId) ?? []) {
      const degree = (incoming.get(next) ?? 0) - 1;
      incoming.set(next, degree);
      if (degree === 0) ready.push(byId.get(next) as RecipeNode);
    }
  }
  // A compiler-produced graph is acyclic. Preserve deterministic behavior if a
  // malformed graph reaches this layer instead of leaving nodes unannotated.
  return ordered.length === graph.nodes.length ? ordered : graph.nodes;
}

function failedReason(stamp: Stamp): string {
  const exit = stamp.logTail?.match(/exit code\s+(-?\d+)/i)?.[1] ?? "unknown";
  return `last run failed (exit ${exit})`;
}

/** Annotate every graph node with a deterministic server-side freshness state. */
export function annotateNodeStates(graph: RecipeGraph, readStamp: (nodeId: string) => Stamp | undefined): RecipeGraph {
  const byId = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const incoming = new Map<string, typeof graph.edges>();
  for (const edge of graph.edges) {
    const list = incoming.get(edge.to) ?? [];
    list.push(edge);
    incoming.set(edge.to, list);
  }

  for (const node of topologicalNodes(graph)) {
    const hash = commandHash(node);
    const stamp = readStamp(node.nodeId);
    const lastRun = stamp === undefined ? undefined : {
      runId: stamp.runId,
      status: stamp.status,
      endedAt: stamp.endedAt,
      commandHash: stamp.commandHash,
      ...(stamp.logTail === undefined ? {} : { logTail: stamp.logTail }),
      ...(stamp.startedAt === undefined ? {} : { startedAt: stamp.startedAt }),
      ...(stamp.seconds === undefined ? {} : { seconds: stamp.seconds }),
    };
    const upstream = (incoming.get(node.nodeId) ?? []).filter((edge) => edge.seed === undefined);
    const missing = node.outputs.find((output) => !output.exists && output.optional !== true);
    if (node.unavailable !== undefined) {
      // CH2: an unavailable step (e.g. child skin) is neither missing work
      // nor a failure — it is not built, in plain words, whatever is on disk.
      node.state = { kind: "unavailable", reason: node.unavailable, commandHash: hash, ...(lastRun ? { lastRun } : {}) };
    } else if (stamp?.status === "failed" && stamp.commandHash === hash) {
      node.state = { kind: "failed", reason: failedReason(stamp), commandHash: hash, ...(lastRun ? { lastRun } : {}) };
    } else if (missing !== undefined) {
      node.state = { kind: "missing", reason: `output ${missing.name} is missing`, commandHash: hash, ...(lastRun ? { lastRun } : {}) };
    } else if (stamp === undefined) {
      // Any upstream edge (seeded or not) means the output on disk came from an
      // unrecorded run whose inputs and params are unknown: stale, not cached.
      node.state = (incoming.get(node.nodeId) ?? []).length > 0
        ? { kind: "stale", reason: "no recorded run", commandHash: hash }
        : { kind: "cached", reason: "outputs on disk, no recorded run", commandHash: hash };
    } else if (stamp.commandHash !== hash) {
      node.state = { kind: "stale", reason: "params changed since last run", commandHash: hash, lastRun };
    } else {
      const staleUpstream = upstream
        .map((edge) => byId.get(edge.from))
        .find((parent) => parent !== undefined && ["stale", "missing", "failed"].includes(parent.state.kind));
      const rerunUpstream = upstream
        .map((edge) => ({ node: byId.get(edge.from), stamp: readStamp(edge.from) }))
        .find(({ node: parent, stamp: parentStamp }) => parent !== undefined && parentStamp !== undefined && parentStamp.endedAt > stamp.endedAt);
      if (staleUpstream !== undefined) {
        node.state = { kind: "stale", reason: `upstream ${staleUpstream.nodeId} is ${staleUpstream.state.kind}`, commandHash: hash, lastRun };
      } else if (rerunUpstream?.node !== undefined) {
        node.state = { kind: "stale", reason: `upstream ${rerunUpstream.node.nodeId} re-ran`, commandHash: hash, lastRun };
      } else {
        node.state = { kind: "cached", reason: "up to date", commandHash: hash, lastRun };
      }
    }
  }
  return graph;
}
