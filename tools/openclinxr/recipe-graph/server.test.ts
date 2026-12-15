/**
 * G2: server routes with an injected compile returning a 3-node graph whose
 * commands are `node -e` scripts writing their output files.
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { runLogPath, runStatePath } from "./run-nodes.js";
import { createRecipeServer } from "./server.js";
import type { RecipeFetchHandler } from "./server.js";
import type { RecipeGraph, RecipeNode, RecipeParamView } from "./types.js";
import { readCaseValue, WriteBackError } from "./write-back.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..");
const ACTOR_ID = "patient_aisha_khan_v1";

function paramView(over: {
  dest: string;
  type?: string;
  choices?: unknown[] | null;
  repeatable?: boolean;
  source: RecipeParamView["source"];
  value?: unknown;
  editable?: boolean;
}): RecipeParamView {
  return {
    dest: over.dest,
    flags: [`--${over.dest}`],
    positional: false,
    type: over.type ?? "string",
    required: false,
    default: null,
    choices: over.choices ?? null,
    nargs: null,
    repeatable: over.repeatable ?? false,
    help: null,
    source: over.source,
    value: over.value ?? null,
    editable: over.editable ?? true,
  };
}

function testNode(
  runDir: string,
  nodeId: string,
  command: string[],
  params: RecipeParamView[] = [],
): RecipeNode {
  const out = join(runDir, "outs", `${nodeId}.out`);
  return {
    nodeId,
    stepId: `${nodeId}_step`,
    title: nodeId,
    family: "actor",
    actorId: ACTOR_ID,
    tool: "node",
    toolSha256: "test",
    runKind: "node",
    params,
    outputs: [{ name: "out", kind: "other", path: `{runDir}/outs/${nodeId}.out`, resolvedPath: out, exists: false }],
    command,
  };
}

function writeOutCommand(runDir: string, nodeId: string): string[] {
  const out = join(runDir, "outs", `${nodeId}.out`);
  // The outs/ parent does not exist yet: the runner must create it.
  return ["node", "-e", `require("fs").writeFileSync(${JSON.stringify(out)}, ${JSON.stringify(`data-${nodeId}`)})`];
}

function chainGraph(runDir: string, scenarioId: string, midCommand: string[]): RecipeGraph {
  const nodes = ["n1", "n2", "n3"].map((id) =>
    testNode(runDir, id, id === "n2" ? midCommand : writeOutCommand(runDir, id)),
  );
  return {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId,
    runDir,
    nodes,
    edges: [
      { edgeId: "e1", from: "n1", fromOutput: "out", to: "n2", toInput: "in" },
      { edgeId: "e2", from: "n2", fromOutput: "out", to: "n3", toInput: "in" },
    ],
  };
}

interface Fixture {
  handler: RecipeFetchHandler;
  caseFile: string;
  tmp: string;
}

function makeFixture(graphs: Record<string, RecipeGraph>, tmp: string): Fixture {
  const caseFile = join(tmp, "case.ts");
  const caseText = execSync("git show HEAD:packages/openclinxr/scenario-fixtures/src/ob-preeclampsia.ts", {
    cwd: REPO_ROOT,
    encoding: "utf8",
  }) as string;
  writeFileSync(caseFile, caseText);
  const publicDir = join(tmp, "apps", "ui-xr", "public");
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(join(publicDir, "hello.txt"), "public-hello");
  const handler = createRecipeServer({
    compile: async (id: string) => {
      const g = graphs[id];
      if (g === undefined) throw new WriteBackError(404, `unknown scenario ${id}`);
      return g;
    },
    scenarioFile: (id: string) => {
      if (id !== "edit") throw new WriteBackError(404, `no case file for ${id}`);
      return caseFile;
    },
    overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
    listScenarios: async () => Object.keys(graphs).map((scenarioId) => ({ scenarioId, title: `T ${scenarioId}` })),
    repoRoot: tmp,
  });
  return { handler, caseFile, tmp };
}

async function postRun(handler: RecipeFetchHandler, scenarioId: string, nodeId: string): Promise<{ runId: string; order: string[] }> {
  const res = await handler(
    new Request(`http://x/api/recipe/${scenarioId}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nodeId }),
    }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { runId: string; order: string[] };
}

async function pollRun(
  handler: RecipeFetchHandler,
  scenarioId: string,
  runId: string,
): Promise<{ runId: string; status: string; nodes: Array<{ nodeId: string; status: string; exitCode: number | null; logTail: string }> }> {
  const deadline = Date.now() + 20000;
  for (;;) {
    const res = await handler(new Request(`http://x/api/recipe/${scenarioId}/run/${runId}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runId: string; status: string; nodes: Array<{ nodeId: string; status: string; exitCode: number | null; logTail: string }> };
    if (body.status !== "running") return body;
    if (Date.now() > deadline) throw new Error(`run ${runId} did not settle`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("recipe server", () => {
  it("lists scenarios and returns the compiled graph", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-g-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const scenarios = await handler(new Request("http://x/api/recipe/scenarios"));
    expect(scenarios.status).toBe(200);
    expect(await scenarios.json()).toEqual([{ scenarioId: "chain", title: "T chain" }]);
    const graph = await handler(new Request("http://x/api/recipe/chain/graph"));
    expect(graph.status).toBe(200);
    const body = (await graph.json()) as RecipeGraph;
    expect(body.schema).toBe("openclinxr.recipe-graph.v1");
    expect(body.nodes.map((n) => n.nodeId)).toEqual(["n1", "n2", "n3"]);
  });

  it("PUT writes a case param and an override param, validating types", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-put-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const node: RecipeNode = testNode(runDir, "n-edit", ["node", "-e", "1"], [
      paramView({ dest: "display_name", source: { from: "case", pointer: "/displayName" }, value: "Aisha Khan" }),
      paramView({ dest: "seed", type: "integer", source: { from: "param" }, value: 3 }),
      paramView({ dest: "fixed", source: { from: "const", value: 1 } }),
    ]);
    const graphs: Record<string, RecipeGraph> = {
      edit: { schema: "openclinxr.recipe-graph.v1", scenarioId: "edit", runDir, nodes: [node], edges: [] },
    };
    const { handler, caseFile } = makeFixture(graphs, tmp);

    const putCase = await handler(
      new Request("http://x/api/recipe/edit/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-edit", dest: "display_name", value: "Aisha Q" }),
      }),
    );
    expect(putCase.status).toBe(200);
    const putBody = (await putCase.json()) as { wrote: { file: string; kind: string; pointer: string }; graph: RecipeGraph };
    expect(putBody.wrote).toEqual({ file: caseFile, kind: "case", pointer: "/displayName" });
    expect(putBody.graph.scenarioId).toBe("edit");
    expect(readCaseValue(readFileSync(caseFile, "utf8"), ACTOR_ID, "/displayName")).toBe("Aisha Q");

    const putOverride = await handler(
      new Request("http://x/api/recipe/edit/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-edit", dest: "seed", value: 7 }),
      }),
    );
    expect(putOverride.status).toBe(200);
    const overrideBody = (await putOverride.json()) as { wrote: { file: string; kind: string; pointer: string } };
    expect(overrideBody.wrote.kind).toBe("override");
    expect(overrideBody.wrote.pointer).toBe(`/actors/${ACTOR_ID}/n-edit_step/seed`);
    const raw = readFileSync(join(tmp, "edit.recipe.json"), "utf8");
    expect(raw).toBe(
      `${JSON.stringify({ actors: { [ACTOR_ID]: { "n-edit_step": { seed: 7 } } }, schema: "openclinxr.recipe-overrides.v1" }, null, 2)}\n`,
    );

    const badType = await handler(
      new Request("http://x/api/recipe/edit/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-edit", dest: "seed", value: "nope" }),
      }),
    );
    expect(badType.status).toBe(400);

    const notEditable = await handler(
      new Request("http://x/api/recipe/edit/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-edit", dest: "fixed", value: 2 }),
      }),
    );
    expect(notEditable.status).toBe(400);
  });

  it("POST run on the middle node runs exactly middle+downstream and ends ok", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-ok-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const started = await postRun(handler, "chain", "n2");
    expect(started.order).toEqual(["n2", "n3"]);
    const done = await pollRun(handler, "chain", started.runId);
    expect(done.status).toBe("ok");
    expect(done.nodes.map((n) => [n.nodeId, n.status, n.exitCode])).toEqual([
      ["n2", "ok", 0],
      ["n3", "ok", 0],
    ]);
    // Logs were written and the tail is served.
    expect(existsSync(runLogPath(runDir, started.runId, "n2"))).toBe(true);
    expect(done.nodes[1]?.logTail).toContain("[recipe] exit code 0");
    // Outputs of n2/n3 exist (parents created by the runner); n1 never ran.
    expect(readFileSync(join(runDir, "outs", "n2.out"), "utf8")).toBe("data-n2");
    expect(readFileSync(join(runDir, "outs", "n3.out"), "utf8")).toBe("data-n3");
    expect(existsSync(join(runDir, "outs", "n1.out"))).toBe(false);
    const state = JSON.parse(readFileSync(runStatePath(runDir, started.runId), "utf8")) as { status: string };
    expect(state.status).toBe("ok");
  });

  it("a failing middle command marks downstream skipped", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-fail-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { fail: chainGraph(runDir, "fail", ["node", "-e", "process.exit(1)"]) };
    const { handler } = makeFixture(graphs, tmp);
    const started = await postRun(handler, "fail", "n2");
    expect(started.order).toEqual(["n2", "n3"]);
    const done = await pollRun(handler, "fail", started.runId);
    expect(done.status).toBe("failed");
    expect(done.nodes.map((n) => [n.nodeId, n.status])).toEqual([
      ["n2", "failed"],
      ["n3", "skipped"],
    ]);
    expect(done.nodes[0]?.exitCode).toBe(1);
  });

  it("rejects a second concurrent run per scenario with 409", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-busy-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const slow: RecipeGraph = chainGraph(runDir, "slow", ["node", "-e", "setTimeout(()=>{},1500)"]);
    const { handler } = makeFixture({ slow }, tmp);
    const first = await postRun(handler, "slow", "n1");
    expect(first.order).toEqual(["n1", "n2", "n3"]);
    const second = await handler(
      new Request("http://x/api/recipe/slow/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n1" }),
      }),
    );
    expect(second.status).toBe(409);
    const done = await pollRun(handler, "slow", first.runId);
    expect(done.status).toBe("ok");
  });

  it("file route refuses /etc/hosts (403) and serves runDir + public files", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-file-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    // Register the runDir by compiling once, then plant a file.
    const graph = await handler(new Request("http://x/api/recipe/chain/graph"));
    expect(graph.status).toBe(200);
    writeFileSync(join(runDir, "probe.txt"), "probe-data");

    const refused = await handler(new Request(`http://x/api/recipe/file?path=${encodeURIComponent("/etc/hosts")}`));
    expect(refused.status).toBe(403);

    const outside = join(tmp, "outside.txt");
    writeFileSync(outside, "secret");
    const traversal = await handler(
      new Request(`http://x/api/recipe/file?path=${encodeURIComponent(join(runDir, "..", "outside.txt"))}`),
    );
    expect(traversal.status).toBe(403);

    const served = await handler(new Request(`http://x/api/recipe/file?path=${encodeURIComponent(join(runDir, "probe.txt"))}`));
    expect(served.status).toBe(200);
    expect(await served.text()).toBe("probe-data");

    const pub = await handler(
      new Request(`http://x/api/recipe/file?path=${encodeURIComponent(join(tmp, "apps", "ui-xr", "public", "hello.txt"))}`),
    );
    expect(pub.status).toBe(200);
    expect(await pub.text()).toBe("public-hello");
  });
});
