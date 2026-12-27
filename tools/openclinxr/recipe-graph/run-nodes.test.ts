import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
    state: { kind: "cached", reason: "test", commandHash: "" },
    ...extra,
  };
}

async function waitFor(runner: RunManager, scenarioId: string, runId: string): Promise<void> {
  const deadline = Date.now() + 25000; // spawned node processes are slow under the commit hook's parallel load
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
    const producerStamp = JSON.parse(readFileSync(join(runDir, "stamps", "producer.json"), "utf8"));
    const consumerStamp = JSON.parse(readFileSync(join(runDir, "stamps", "consumer.json"), "utf8"));
    expect(producerStamp.status).toBe("ok");
    expect(consumerStamp.commandHash).toHaveLength(64);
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
    const stamp = JSON.parse(readFileSync(join(runDir, "stamps", "consumer.json"), "utf8"));
    expect(stamp.status).toBe("failed");
    expect(stamp.logTail.length).toBeGreaterThan(0);
  });
});

describe("run-nodes dir outputs", () => {
  // Mimics the LOD catalog tool: it refuses an output directory that already exists.
  const refuseExisting = (dir: string): string[] => [
    "node",
    "-e",
    `const fs=require("node:fs"); if (fs.existsSync(${JSON.stringify(dir)})) { console.error("Output directory already exists"); process.exit(1); } fs.mkdirSync(${JSON.stringify(dir)}); fs.writeFileSync(${JSON.stringify(join(dir, "lod0.glb"))}, "x");`,
  ];

  it("a node whose dir output already exists re-runs: the dir is cleared before spawn", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-dir-"));
    const catalog = join(runDir, "stem", "humanoid_lod", "catalog");
    mkdirSync(catalog, { recursive: true });
    writeFileSync(join(catalog, "stale.txt"), "stale");
    const node = fileNode("lod", refuseExisting(catalog), [{ name: "catalog", kind: "dir", path: catalog, resolvedPath: catalog, exists: true }]);
    const graph: RecipeGraph = { schema: "openclinxr.recipe-graph.v1", scenarioId: "dir-test", runDir, nodes: [node], edges: [] };
    const runner = new RunManager({ repoRoot: runDir });
    for (let i = 0; i < 2; i++) {
      const { runId } = runner.startRun("dir-test", graph, "lod");
      await waitFor(runner, "dir-test", runId);
      expect(runner.getRun("dir-test", runId)?.status).toBe("ok");
    }
    expect(existsSync(join(catalog, "stale.txt"))).toBe(false);
    expect(existsSync(join(catalog, "lod0.glb"))).toBe(true);
  });

  it("a dir output outside runDir is never cleared", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-dir-in-"));
    const outside = join(mkdtempSync(join(tmpdir(), "rg-run-dir-out-")), "catalog");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "keep.txt"), "keep");
    const node = fileNode("lod", refuseExisting(outside), [{ name: "catalog", kind: "dir", path: outside, resolvedPath: outside, exists: true }]);
    const graph: RecipeGraph = { schema: "openclinxr.recipe-graph.v1", scenarioId: "dir-out", runDir, nodes: [node], edges: [] };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun("dir-out", graph, "lod");
    await waitFor(runner, "dir-out", runId);
    expect(runner.getRun("dir-out", runId)?.status).toBe("failed");
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });
});

describe("run-nodes stageInputs", () => {
  it("copies a declared input to its staged path when the sha matches, and fails the node when it does not", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-stage-"));
    const src = join(runDir, "repo", "selection.json");
    mkdirSync(join(runDir, "repo"), { recursive: true });
    writeFileSync(src, '{"faces":[1,2,3]}');
    const sha = createHash("sha256").update('{"faces":[1,2,3]}').digest("hex");
    const staged = join(runDir, "post_export", ".inputs", "selection.json");
    const witnessed = join(runDir, "witnessed.txt");
    const mk = (declared: string): RecipeGraph => ({
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "stage",
      runDir,
      nodes: [
        fileNode(
          "stage",
          ["node", "-e", `require("node:fs").writeFileSync(${JSON.stringify(witnessed)}, require("node:fs").readFileSync(${JSON.stringify(staged)}, "utf8"));`],
          [],
          { stageInputs: [{ name: "selection.json", from: src, to: staged, sha256: declared }] },
        ),
      ],
      edges: [],
    });
    const runner = new RunManager({ repoRoot: runDir });
    const ok = runner.startRun("stage", mk(sha), "stage");
    await waitFor(runner, "stage", ok.runId);
    expect(runner.getRun("stage", ok.runId)?.status).toBe("ok");
    expect(readFileSync(witnessed, "utf8")).toBe('{"faces":[1,2,3]}');
    // A fresh manager and scenario id: one run per scenario per manager.
    const badRunner = new RunManager({ repoRoot: runDir });
    const badGraph = { ...mk("0".repeat(64)), scenarioId: "stage-bad" };
    const bad = badRunner.startRun("stage-bad", badGraph, "stage");
    await waitFor(badRunner, "stage-bad", bad.runId);
    expect(badRunner.getRun("stage-bad", bad.runId)?.status).toBe("failed");
  });
});

describe("run-nodes exit 0 without the declared output", () => {
  it("fails the node and skips downstream; a stale output from an earlier run does not count", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-missing-"));
    const out = join(runDir, "silent", "out.glb");
    mkdirSync(join(runDir, "silent"), { recursive: true });
    writeFileSync(out, "stale bytes from an earlier run");
    const silent = fileNode("silent", ["node", "-e", "process.exit(0)"], [{ name: "glb", kind: "glb", path: out, resolvedPath: out, exists: true }]);
    const after = fileNode("after", ["node", "-e", "process.exit(0)"], []);
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "missing-out",
      runDir,
      nodes: [silent, after],
      edges: [{ edgeId: "silent::after::glb", from: "silent", fromOutput: "glb", to: "after", toInput: "glb" }],
    };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun("missing-out", graph, "silent");
    await waitFor(runner, "missing-out", runId);
    const rec = runner.getRun("missing-out", runId);
    expect(rec?.status).toBe("failed");
    expect(rec?.nodes.map((n) => [n.nodeId, n.status])).toEqual([["silent", "failed"], ["after", "skipped"]]);
    expect(existsSync(out)).toBe(false);
    expect(readFileSync(runLogPath(runDir, runId, "silent"), "utf8")).toMatch(/declared output\(s\) missing: glb=/);
  });
});

describe("run-nodes identityWhen (the tool's documented no-op)", () => {
  async function runSkip(status: string): Promise<{ status: string | undefined; out: string; input: string }> {
    const runDir = mkdtempSync(join(tmpdir(), `rg-run-identity-${status}-`));
    const input = join(runDir, "upstream.glb");
    writeFileSync(input, "fitted-body-bytes");
    const out = join(runDir, "swap", "out.glb");
    const report = join(runDir, "swap", "report.json");
    const node = fileNode(
      "swap",
      ["node", "-e", `require("fs").writeFileSync(${JSON.stringify(report)}, JSON.stringify({ status: ${JSON.stringify(status)} }))`],
      [
        { name: "glb", kind: "glb", path: out, resolvedPath: out, exists: false },
        { name: "report", kind: "json", path: report, resolvedPath: report, exists: false },
        { name: "scratch", kind: "glb", path: join(runDir, "swap", "scratch.glb"), resolvedPath: join(runDir, "swap", "scratch.glb"), exists: false, optional: true },
      ],
      { identityWhen: { report, pointer: "/status", equals: "already-fitted", from: input, to: out } },
    );
    const graph: RecipeGraph = { schema: "openclinxr.recipe-graph.v1", scenarioId: `id-${status}`, runDir, nodes: [node], edges: [] };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun(`id-${status}`, graph, "swap");
    await waitFor(runner, `id-${status}`, runId);
    return { status: runner.getRun(`id-${status}`, runId)?.status, out, input };
  }

  it("copies the input through when the report says already-fitted", { timeout: 30000 }, async () => {
    const r = await runSkip("already-fitted");
    expect(r.status).toBe("ok");
    expect(readFileSync(r.out, "utf8")).toBe("fitted-body-bytes");
  });

  it("any other status with no output still fails", { timeout: 30000 }, async () => {
    const r = await runSkip("swapped");
    expect(r.status).toBe("failed");
    expect(existsSync(r.out)).toBe(false);
  });
});

describe("run-nodes G1 reuse by input/output hash", () => {
  it("reuses a finished node when command and inputs match and outputs still hash; a changed input re-runs it", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-reuse-"));
    const input = join(runDir, "in.txt");
    const out = join(runDir, "node", "out.txt");
    const stampPath = join(runDir, "stamps", "n1.json");
    writeFileSync(input, "v1");
    const mkNode = (): RecipeNode =>
      fileNode(
        "n1",
        ["node", "-e", `require("fs").writeFileSync(process.argv[2], require("fs").readFileSync(process.argv[1], "utf8"))`, input, out],
        [{ name: "out", kind: "other", path: out, resolvedPath: out, exists: false }],
      );
    const graph = (): RecipeGraph => ({ schema: "openclinxr.recipe-graph.v1", scenarioId: "reuse", runDir, nodes: [mkNode()], edges: [] });

    const first = new RunManager({ repoRoot: runDir });
    const r1 = first.startRun("reuse", graph(), "n1");
    await waitFor(first, "reuse", r1.runId);
    expect(first.getRun("reuse", r1.runId)?.status).toBe("ok");
    expect(first.getRun("reuse", r1.runId)?.nodes[0]?.status).toBe("ok");
    const stamp = JSON.parse(readFileSync(stampPath, "utf8")) as { inputHashes?: Record<string, string>; outputHashes?: Record<string, string>; seconds?: number };
    expect(stamp.inputHashes?.[input]).toHaveLength(64);
    expect(stamp.outputHashes?.[out]).toHaveLength(64);
    // Seed the stamp with a known long-bake duration (a fast stand-in node
    // can round to 0.0s): reuse must carry exactly this value forward.
    const seeded = { ...stamp, seconds: 123.4 };
    writeFileSync(stampPath, `${JSON.stringify(seeded, null, 2)}\n`);
    const firstSeconds = seeded.seconds;

    // Same command + same input file bytes: reused, not spawned (the
    // output would be rewritten with the same bytes either way, so prove
    // reuse by the recorded status and the stamp's reused flag).
    const second = new RunManager({ repoRoot: runDir });
    const r2 = second.startRun("reuse", graph(), "n1");
    await waitFor(second, "reuse", r2.runId);
    expect(second.getRun("reuse", r2.runId)?.status).toBe("ok");
    expect(second.getRun("reuse", r2.runId)?.nodes[0]?.status).toBe("reused");
    const reusedStamp = JSON.parse(readFileSync(stampPath, "utf8")) as { reused?: boolean; seconds?: number };
    expect(reusedStamp.reused).toBe(true);
    // G2-5a: reuse keeps the last real build seconds ("About N minutes last
    // time" must survive a reused run), in the record and on disk.
    expect(second.getRun("reuse", r2.runId)?.nodes[0]?.seconds).toBe(firstSeconds);
    expect(reusedStamp.seconds).toBe(firstSeconds);

    // Changed input bytes: hash differs, the node runs again.
    writeFileSync(input, "v2");
    const third = new RunManager({ repoRoot: runDir });
    const r3 = third.startRun("reuse", graph(), "n1");
    await waitFor(third, "reuse", r3.runId);
    expect(third.getRun("reuse", r3.runId)?.nodes[0]?.status).toBe("ok");
    expect(readFileSync(out, "utf8")).toBe("v2");

    // Tampered output: recorded output hash no longer matches, re-runs.
    writeFileSync(out, "tampered");
    const fourth = new RunManager({ repoRoot: runDir });
    const r4 = fourth.startRun("reuse", graph(), "n1");
    await waitFor(fourth, "reuse", r4.runId);
    expect(fourth.getRun("reuse", r4.runId)?.nodes[0]?.status).toBe("ok");
    expect(readFileSync(out, "utf8")).toBe("v2");
  });
});

describe("run-nodes G2-5b multi-entry single run", () => {
  it("one run covers every entry in order (actor chain plus room)", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-multi-"));
    const touch = (name: string, out: string) =>
      fileNode(name, ["node", "-e", `require("fs").writeFileSync(${JSON.stringify(out)}, "x")`], [
        { name: "out", kind: "other", path: out, resolvedPath: out, exists: false },
      ]);
    const aOut = join(runDir, "a.txt");
    const bOut = join(runDir, "b.txt");
    const roomOut = join(runDir, "room.txt");
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "multi",
      runDir,
      nodes: [touch("bake", aOut), touch("finish", bOut), touch("room", roomOut)],
      edges: [{ edgeId: "bake::finish::out", from: "bake", fromOutput: "out", to: "finish", toInput: "out" }],
    };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId, order } = runner.startRun("multi", graph, ["bake", "room"]);
    expect(order).toEqual(["bake", "finish", "room"]);
    await waitFor(runner, "multi", runId);
    const rec = runner.getRun("multi", runId);
    expect(rec?.status).toBe("ok");
    expect(rec?.nodes.map((n) => n.status)).toEqual(["ok", "ok", "ok"]);
    expect(readFileSync(roomOut, "utf8")).toBe("x");
  });

  it("an unknown entry in the list refuses the whole run before anything starts", () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-multi-bad-"));
    const graph: RecipeGraph = { schema: "openclinxr.recipe-graph.v1", scenarioId: "multi-bad", runDir, nodes: [], edges: [] };
    const runner = new RunManager({ repoRoot: runDir });
    expect(() => runner.startRun("multi-bad", graph, ["nope"])).toThrow(/unknown node "nope"/);
  });
});

describe("run-nodes CH2b unavailable propagation", () => {
  const writeCmd = (out: string) => ["node", "-e", `require("fs").mkdirSync(require("path").dirname(${JSON.stringify(out)}), { recursive: true }); require("fs").writeFileSync(${JSON.stringify(out)}, "x")`];
  const outFor = (runDir: string, name: string) => ({ name: "out", kind: "other" as const, path: join(runDir, `${name}.txt`), resolvedPath: join(runDir, `${name}.txt`), exists: false });

  it("child skin unavailable stops eye and hair at any depth, but body and clothes still run", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-ch2b-unavail-"));
    const bake = fileNode("bake", writeCmd(join(runDir, "bake.txt")), [outFor(runDir, "bake")], { stepId: "mpfb_bake" });
    const skin = fileNode("skin", writeCmd(join(runDir, "skin.txt")), [outFor(runDir, "skin")], {
      stepId: "case_skin",
      unavailable: "Case skin is not available yet for this child.",
    });
    const eye = fileNode("eye", writeCmd(join(runDir, "eye.txt")), [outFor(runDir, "eye")], { stepId: "eye_texture" });
    const hair = fileNode("hair", writeCmd(join(runDir, "hair.txt")), [outFor(runDir, "hair")], { stepId: "strand_hair" });
    const refit = fileNode("refit", writeCmd(join(runDir, "refit.txt")), [outFor(runDir, "refit")], { stepId: "garment_refit" });
    const edge = (from: string, to: string) => ({ edgeId: `${from}::${to}`, from, fromOutput: "out", to, toInput: "in" });
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "ch2b-unavail",
      runDir,
      nodes: [bake, skin, eye, hair, refit],
      edges: [edge("bake", "skin"), edge("skin", "eye"), edge("eye", "hair"), edge("skin", "refit")],
    };
    // Real stepIds (mpfb_bake) go through the heavy slot, which needs the
    // repo root as cwd — as in a real run.
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    const runner = new RunManager({ repoRoot });
    const { runId } = runner.startRun("ch2b-unavail", graph, "bake");
    await waitFor(runner, "ch2b-unavail", runId);
    const rec = runner.getRun("ch2b-unavail", runId);
    const byId = new Map(rec?.nodes.map((n) => [n.nodeId, n]));
    expect(byId.get("bake")?.status).toBe("ok");
    expect(byId.get("skin")?.status).toBe("skipped");
    expect(byId.get("eye")?.status).toBe("skipped");
    expect(byId.get("hair")?.status).toBe("skipped");
    expect(byId.get("refit")?.status).toBe("ok");
    expect(existsSync(join(runDir, "eye.txt"))).toBe(false);
    expect(existsSync(join(runDir, "hair.txt"))).toBe(false);
    expect(existsSync(join(runDir, "refit.txt"))).toBe(true);
  });

  it("a child gown_fit step in a stored graph is refused at run before spawning", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-ch2b-gown-"));
    const skin = fileNode("skin", writeCmd(join(runDir, "skin.txt")), [outFor(runDir, "skin")], {
      stepId: "case_skin",
      actorId: "kid",
      unavailable: "Case skin is not available yet for this child.",
    });
    const gown = fileNode("gown", writeCmd(join(runDir, "gown.txt")), [outFor(runDir, "gown")], {
      stepId: "gown_fit",
      actorId: "kid",
    });
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "ch2b-gown",
      runDir,
      nodes: [skin, gown],
      edges: [{ edgeId: "skin::gown", from: "skin", fromOutput: "out", to: "gown", toInput: "in" }],
    };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun("ch2b-gown", graph, "skin");
    await waitFor(runner, "ch2b-gown", runId);
    const rec = runner.getRun("ch2b-gown", runId);
    const gownRec = rec?.nodes.find((n) => n.nodeId === "gown");
    expect(gownRec?.status).toBe("skipped");
    expect(gownRec?.error).toContain("hospital gown is not offered to a child");
    expect(existsSync(join(runDir, "gown.txt"))).toBe(false);
  });

  it("CH2c: garment_refit does NOT run when the bake is also unavailable (skin origin found first)", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-ch2c-refit-"));
    const bake = fileNode("bake", writeCmd(join(runDir, "bake.txt")), [outFor(runDir, "bake")], {
      stepId: "mpfb_bake",
      actorId: "kid",
      unavailable: "Refusing: child body age 5.99 is below 6; children under 6 are not built (CH2).",
    });
    const skin = fileNode("skin", writeCmd(join(runDir, "skin.txt")), [outFor(runDir, "skin")], {
      stepId: "case_skin",
      actorId: "kid",
      unavailable: "Case skin is not available yet for this child.",
    });
    const refit = fileNode("refit", writeCmd(join(runDir, "refit.txt")), [outFor(runDir, "refit")], {
      stepId: "garment_refit",
      actorId: "kid",
    });
    const edge = (from: string, to: string) => ({ edgeId: `${from}::${to}`, from, fromOutput: "out", to, toInput: "in" });
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "ch2c-refit",
      runDir,
      nodes: [bake, skin, refit],
      // skin edge first: the old first-origin exemption saw case_skin here.
      edges: [edge("bake", "skin"), edge("skin", "refit"), edge("bake", "refit")],
    };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun("ch2c-refit", graph, "bake");
    await waitFor(runner, "ch2c-refit", runId);
    const rec = runner.getRun("ch2c-refit", runId);
    const byId = new Map(rec?.nodes.map((n) => [n.nodeId, n]));
    expect(byId.get("refit")?.status).toBe("skipped");
    expect(existsSync(join(runDir, "refit.txt"))).toBe(false);
  });

  it("CH2c: a stored child gown refuses under older skin-unavailable wording, even unconnected", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-ch2c-gown-"));
    const skin = fileNode("skin", writeCmd(join(runDir, "skin.txt")), [outFor(runDir, "skin")], {
      stepId: "case_skin",
      actorId: "kid",
      unavailable: "Skin: not offered for this actor (older wording).",
    });
    const gown = fileNode("gown", writeCmd(join(runDir, "gown.txt")), [outFor(runDir, "gown")], {
      stepId: "gown_fit",
      actorId: "kid",
    });
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "ch2c-gown",
      runDir,
      nodes: [skin, gown],
      edges: [],
    };
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun("ch2c-gown", graph, ["skin", "gown"]);
    await waitFor(runner, "ch2c-gown", runId);
    const rec = runner.getRun("ch2c-gown", runId);
    const gownRec = rec?.nodes.find((n) => n.nodeId === "gown");
    expect(gownRec?.status).toBe("skipped");
    expect(gownRec?.error).toContain("hospital gown is not offered to a child");
    expect(existsSync(join(runDir, "gown.txt"))).toBe(false);
  });
});

describe("run-nodes recompile between nodes", () => {
  it("a node seeded from the shipped file at run start reads its upstream's fresh output", { timeout: 30000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-run-recompile-"));
    const shipped = join(runDir, "shipped.txt");
    writeFileSync(shipped, "shipped-bytes");
    const upOut = join(runDir, "up", "out.txt");
    const seen = join(runDir, "down", "seen.txt");
    const readInto = (src: string) => ["node", "-e", `require("fs").writeFileSync(${JSON.stringify(seen)}, require("fs").readFileSync(${JSON.stringify(src)}, "utf8"))`];
    const up = fileNode("up", ["node", "-e", `require("fs").writeFileSync(${JSON.stringify(upOut)}, "fresh-bytes")`], [{ name: "out", kind: "other", path: upOut, resolvedPath: upOut, exists: false }]);
    const down = (src: string, seed: boolean): RecipeGraph => ({
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "recompile",
      runDir,
      nodes: [up, fileNode("down", readInto(src), [{ name: "seen", kind: "other", path: seen, resolvedPath: seen, exists: false }])],
      edges: [{ edgeId: "up::down::in", from: "up", fromOutput: "out", to: "down", toInput: "in", ...(seed ? { seed: "shipped" as const } : {}) }],
    });
    // At run start up/out.txt does not exist, so the compiler seeds down from the shipped file.
    const runner = new RunManager({ repoRoot: runDir });
    const { runId } = runner.startRun("recompile", down(shipped, true), "up", async () => down(existsSync(upOut) ? upOut : shipped, !existsSync(upOut)));
    await waitFor(runner, "recompile", runId);
    expect(runner.getRun("recompile", runId)?.status).toBe("ok");
    expect(readFileSync(seen, "utf8")).toBe("fresh-bytes");
  });
});
