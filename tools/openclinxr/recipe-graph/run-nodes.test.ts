import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { RunManager, runLogPath } from "./run-nodes.js";
import type { RecipeGraph, RecipeNode } from "./types.js";

function fileNode(nodeId: string, command: string[], outputs: RecipeNode["outputs"], extra?: Partial<RecipeNode>): RecipeNode {
  return {
    nodeId,
    stepId: nodeId,
    title: nodeId,
    family: "actor",
    tool: "node",
    toolSha256: "test",
    runKind: "node",
    params: [],
    outputs,
    command,
    ...extra,
  };
}

async function waitFor(runner: RunManager, scenarioId: string, runId: string): Promise<void> {
  const deadline = Date.now() + 15000;
  for (;;) {
    const rec = runner.getRun(scenarioId, runId);
    if (rec !== undefined && rec.status !== "running") return;
    if (Date.now() > deadline) throw new Error("run did not finish in time");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("run-nodes copyBefore", () => {
  it("copies from -> to before spawning, so the tool reads the copy", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-copy-"));
    const upstream = join(runDir, "producer", "input.bin");
    const owned = join(runDir, "consumer", "input.bin");
    const witnessed = join(runDir, "consumer", "witnessed.txt");
    const producer = fileNode(
      "producer",
      ["node", "-e", `require("node:fs").mkdirSync(${JSON.stringify(join(runDir, "producer"))}, { recursive: true }); require("node:fs").writeFileSync(${JSON.stringify(upstream)}, "upstream-bytes");`],
      [{ name: "bin", kind: "other", path: upstream, resolvedPath: upstream, exists: false }],
    );
    const consumer = fileNode(
      "consumer",
      ["node", "-e", `require("node:fs").writeFileSync(${JSON.stringify(witnessed)}, require("node:fs").readFileSync(${JSON.stringify(owned)}, "utf8"));`],
      [{ name: "bin", kind: "other", path: owned, resolvedPath: owned, exists: false }],
      { copyBefore: { from: upstream, to: owned } },
    );
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "copy-test",
      runDir,
      nodes: [producer, consumer],
      edges: [{ edgeId: "producer::consumer::bin", from: "producer", fromOutput: "bin", to: "consumer", toInput: "bin" }],
    };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun("copy-test", graph, "producer");
    await waitFor(runner, "copy-test", runId);
    const rec = runner.getRun("copy-test", runId);
    expect(rec?.status).toBe("ok");
    // The consumer's command read the copied file: the copy landed before spawn.
    expect(readFileSync(witnessed, "utf8")).toBe("upstream-bytes");
    expect(readFileSync(runLogPath(runDir, runId, "consumer"), "utf8")).toContain("exit code 0");
  });

  it("a missing copy source fails the node instead of spawning the tool", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-copymiss-"));
    const missing = join(runDir, "nope", "input.bin");
    const owned = join(runDir, "consumer", "input.bin");
    const consumer = fileNode(
      "consumer",
      ["node", "-e", "process.exit(99)"],
      [{ name: "bin", kind: "other", path: owned, resolvedPath: owned, exists: false }],
      { copyBefore: { from: missing, to: owned } },
    );
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "copy-miss",
      runDir,
      nodes: [consumer],
      edges: [],
    };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun("copy-miss", graph, "consumer");
    await waitFor(runner, "copy-miss", runId);
    const rec = runner.getRun("copy-miss", runId);
    expect(rec?.status).toBe("failed");
    expect(rec?.nodes[0]?.status).toBe("failed");
  });
});
