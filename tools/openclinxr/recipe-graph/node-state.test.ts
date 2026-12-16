import { describe, expect, it } from "vitest";

import { annotateNodeStates, commandHash, type Stamp } from "./node-state.js";
import type { RecipeGraph, RecipeNode } from "./types.js";

function node(nodeId: string, command = ["node", nodeId], exists = true): RecipeNode {
  return {
    nodeId, stepId: nodeId, title: nodeId, family: "actor", tool: "node", toolSha256: "tool", runKind: "node", params: [],
    outputs: [{ name: "out", kind: "other", path: `/run/${nodeId}`, resolvedPath: `/run/${nodeId}`, exists }], command,
    state: { kind: "cached", reason: "test", commandHash: "" },
  };
}

function graph(nodes: RecipeNode[], edges: RecipeGraph["edges"] = []): RecipeGraph {
  return { schema: "openclinxr.recipe-graph.v1", scenarioId: "test", runDir: "/run", nodes, edges };
}

function stamp(target: RecipeNode, over: Partial<Stamp> = {}): Stamp {
  return { nodeId: target.nodeId, runId: "run_1", status: "ok", endedAt: "2026-12-15T00:00:00.000Z", commandHash: commandHash(target), ...over };
}

function states(g: RecipeGraph, values: Stamp[] = []): RecipeGraph {
  const byId = new Map(values.map((value) => [value.nodeId, value]));
  return annotateNodeStates(g, (nodeId) => byId.get(nodeId));
}

describe("annotateNodeStates", () => {
  it("R1 marks a current failed run failed and preserves its log tail", () => {
    const a = node("a");
    states(graph([a]), [stamp(a, { status: "failed", logTail: "oops\n[recipe] exit code 7\n" })]);
    expect(a.state).toMatchObject({ kind: "failed", reason: "last run failed (exit 7)", lastRun: { logTail: "oops\n[recipe] exit code 7\n" } });
  });

  it("R2 marks an absent output missing", () => {
    const a = node("a", ["node", "a"], false);
    states(graph([a]), [stamp(a)]);
    expect(a.state).toMatchObject({ kind: "missing", reason: "output out is missing" });
  });

  it("R2 ignores an absent optional output", () => {
    const a = node("a");
    a.outputs.push({ name: "scratch", kind: "glb", path: "/run/s", resolvedPath: "/run/s", exists: false, optional: true });
    states(graph([a]), [stamp(a)]);
    expect(a.state).toMatchObject({ kind: "cached", reason: "up to date" });
  });

  it("a shipped-seeded edge carries no upstream staleness", () => {
    const a = node("a", ["node", "a"], false); const b = node("b");
    states(graph([a, b], [{ edgeId: "a-b", from: "a", fromOutput: "out", to: "b", toInput: "in", seed: "shipped" }]), [stamp(b)]);
    expect(a.state.kind).toBe("missing");
    expect(b.state).toMatchObject({ kind: "cached", reason: "up to date" });
  });

  it("R3 distinguishes shipped roots from unrecorded dependent runs", () => {
    const a = node("a"); const b = node("b");
    states(graph([a, b], [{ edgeId: "a-b", from: "a", fromOutput: "out", to: "b", toInput: "in" }]));
    expect(a.state).toMatchObject({ kind: "cached", reason: "outputs on disk, no recorded run" });
    expect(b.state).toMatchObject({ kind: "stale", reason: "no recorded run" });
  });

  it("R4 marks changed params stale", () => {
    const a = node("a"); const old = stamp(a, { commandHash: "old" });
    states(graph([a]), [old]);
    expect(a.state).toMatchObject({ kind: "stale", reason: "params changed since last run" });
  });

  it("R5 propagates stale upstream state", () => {
    const a = node("a"); const b = node("b");
    states(graph([a, b], [{ edgeId: "a-b", from: "a", fromOutput: "out", to: "b", toInput: "in" }]), [stamp(a, { commandHash: "changed" }), stamp(b)]);
    expect(b.state).toMatchObject({ kind: "stale", reason: "upstream a is stale" });
  });

  it("R6 marks a node stale when its upstream was re-run later", () => {
    const a = node("a"); const b = node("b");
    states(graph([a, b], [{ edgeId: "a-b", from: "a", fromOutput: "out", to: "b", toInput: "in" }]), [
      stamp(a, { endedAt: "2026-12-15T01:00:00.000Z" }), stamp(b),
    ]);
    expect(b.state).toMatchObject({ kind: "stale", reason: "upstream a re-ran" });
  });

  it("R7 keeps fully current nodes cached", () => {
    const a = node("a"); const b = node("b");
    states(graph([a, b], [{ edgeId: "a-b", from: "a", fromOutput: "out", to: "b", toInput: "in" }]), [stamp(a), stamp(b)]);
    expect(b.state).toMatchObject({ kind: "cached", reason: "up to date" });
  });

  it("a changed upstream command makes that node stale and its unchanged child stale", () => {
    const a = node("a", ["node", "new-param"]); const b = node("b");
    const oldA = stamp(a, { commandHash: commandHash(node("a", ["node", "old-param"])) });
    states(graph([a, b], [{ edgeId: "a-b", from: "a", fromOutput: "out", to: "b", toInput: "in" }]), [oldA, stamp(b)]);
    expect(a.state).toMatchObject({ kind: "stale", reason: "params changed since last run" });
    expect(b.state).toMatchObject({ kind: "stale", reason: "upstream a is stale" });
    expect(b.state.commandHash).toBe(commandHash(b));
  });
});
