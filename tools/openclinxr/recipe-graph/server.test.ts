/**
 * G2: server routes with an injected compile returning a 3-node graph whose
 * commands are `node -e` scripts writing their output files.
 */
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { applyCasePointerEdit, overrideObject, scenarioIdentityOf } from "./factory-recipe.js";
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
    state: { kind: "cached", reason: "test", commandHash: "" },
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
    const caseBeforeDryRun = readFileSync(caseFile, "utf8");

    const dryRun = await handler(
      new Request("http://x/api/recipe/edit/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-edit", dest: "display_name", value: "Aisha Q", dryRun: true }),
      }),
    );
    expect(dryRun.status).toBe(200);
    const dryBody = (await dryRun.json()) as { dryRun: boolean; unified: string; before: unknown; after: unknown };
    expect(dryBody.dryRun).toBe(true);
    expect(dryBody.before).toBe("Aisha Khan");
    expect(dryBody.after).toBe("Aisha Q");
    expect(dryBody.unified).toContain("--- a/");
    expect(dryBody.unified).toContain("+++ b/");
    expect(readFileSync(caseFile, "utf8")).toBe(caseBeforeDryRun);

    const badDryRun = await handler(
      new Request("http://x/api/recipe/edit/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-edit", dest: "seed", value: "nope", dryRun: true }),
      }),
    );
    expect(badDryRun.status).toBe(400);

    // No override yet: `before` is the value the graph shows (3), not undefined.
    const overrideDryRun = await handler(
      new Request("http://x/api/recipe/edit/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-edit", dest: "seed", value: 5, dryRun: true }),
      }),
    );
    expect(overrideDryRun.status).toBe(200);
    expect(((await overrideDryRun.json()) as { before: unknown }).before).toBe(3);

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

  it("POST run with nodeIds starts ONE run covering every entry (G2-5b)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-multi-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const res = await handler(
      new Request("http://x/api/recipe/chain/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeIds: ["n1"] }),
      }),
    );
    expect(res.status).toBe(200);
    const started = (await res.json()) as { runId: string; order: string[] };
    expect(started.order).toEqual(["n1", "n2", "n3"]);
    const done = await pollRun(handler, "chain", started.runId);
    expect(done.status).toBe("ok");
    // The persisted record is the single run a reopened page resumes from.
    const latest = await handler(new Request("http://x/api/recipe/chain/run/latest"));
    expect(latest.status).toBe(200);
    const latestBody = (await latest.json()) as { runId: string; status: string };
    expect(latestBody.runId).toBe(started.runId);
    expect(latestBody.status).toBe("ok");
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
    // n2 sleeps, then writes its declared output (an exit 0 without it fails the node).
    const n2Out = join(runDir, "outs", "n2.out");
    const slow: RecipeGraph = chainGraph(runDir, "slow", ["node", "-e", `setTimeout(()=>require("fs").writeFileSync(${JSON.stringify(n2Out)}, "data-n2"),1500)`]);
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

describe("recipe server saved-case writes (F1)", () => {
  const SAVED_ID = "f1_server_saved_case_v1";
  const PATIENT = "patient_f1_server_v1";

  function savedScenario(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      scenarioId: SAVED_ID,
      version: 1,
      title: "F1 server saved case",
      status: "draft",
      review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
      clinicalObjectives: ["Assess"],
      actors: [
        {
          actorId: PATIENT,
          role: "patient",
          displayName: "Server Patient",
          phenotype: { skin_tone: "warm_light", hair_color: "black" },
        },
      ],
      requiredTraceTags: ["encounter_opening"],
      eventSchedule: [],
      reviewRubric: [{ rubricId: "encounter_opening", label: "Patient opening", requiredTraceTags: ["encounter_opening"] }],
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic",
        validationStage: "stage_0_synthetic_draft",
        validationLimitations: ["x"],
        requiredReviewerRoles: ["clinician"],
        sourceIds: ["src-test"],
        safetyCriticalTraceTags: ["encounter_opening"],
        hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
      },
      ...over,
    };
  }

  function makeSavedFixture(initial: Record<string, unknown>) {
    const tmp = mkdtempSync(join(tmpdir(), "rg-f1-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const store = new Map<string, Record<string, unknown>>();
    const put = (scenario: Record<string, unknown>) =>
      store.set(`${scenario["scenarioId"]}:${scenario["version"]}`, JSON.parse(JSON.stringify(scenario)) as Record<string, unknown>);
    put(initial);
    const latest = (id: string) =>
      [...store.values()]
        .filter((s) => s["scenarioId"] === id)
        .sort((a, b) => (b["version"] as number) - (a["version"] as number))[0];
    const compile = async (id: string, scenario?: Record<string, unknown>): Promise<RecipeGraph> => {
      if (scenario === undefined) throw new WriteBackError(404, `unknown scenario ${id}`);
      const actor = (scenario["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      const phenotype = (actor["phenotype"] ?? {}) as Record<string, unknown>;
      const picks = ((scenario["factoryRecipe"] as { picks?: Array<Record<string, unknown>> } | undefined)?.picks ?? []);
      const eyePick = picks.find((p) => p["stepId"] === "eye_texture" && p["param"] === "colour");
      const dualPick = picks.find((p) => p["stepId"] === "eye_texture" && p["param"] === "dual_colour");
      const node: RecipeNode = {
        ...testNode(runDir, "n-eye", ["node", "-e", "1"], [
          paramView({ dest: "colour", source: { from: "param" }, value: (eyePick?.["value"] as string) ?? "brown", choices: ["brown", "green", "blue"] }),
          paramView({ dest: "skin_tone", source: { from: "param" }, value: phenotype["skin_tone"] ?? null }),
          paramView({
            dest: "params",
            source: { from: "case", pointer: "/phenotype" },
            value: { actor_role: "patient", phenotype },
          }),
          // F2 point 3 shape: shown from a pick, yet carrying a case pointer/source.
          paramView({ dest: "dual_colour", source: { from: "case", pointer: "/phenotype/eye_color" }, value: (dualPick?.["value"] as string) ?? "brown", choices: ["brown", "green", "blue"] }),
        ]),
        stepId: "eye_texture",
        actorId: PATIENT,
      };
      // Mirror compile.ts: a case-held paramCaseRead hit is origin case with its pointer;
      // a pick hit is origin override carrying the pick.
      const colour = node.params[0] as RecipeParamView;
      if (eyePick !== undefined) {
        colour.origin = "override";
        colour.pick = { targetId: PATIENT, stepId: "eye_texture", param: "colour", source: eyePick["source"] as "person", kept: eyePick["kept"] as boolean };
      }
      const skin = node.params[1] as RecipeParamView;
      skin.origin = "case";
      skin.casePointer = "/phenotype/skin_tone";
      const annyParams = node.params[2] as RecipeParamView;
      annyParams.origin = "case";
      annyParams.casePointer = "/phenotype";
      const dual = node.params[3] as RecipeParamView;
      dual.casePointer = "/phenotype/eye_color";
      if (dualPick !== undefined) {
        dual.origin = "override";
        dual.pick = { targetId: PATIENT, stepId: "eye_texture", param: "dual_colour", source: dualPick["source"] as "person", kept: dualPick["kept"] as boolean };
      }
      // F2c-4 room node: seed/environment held by the case environment.
      const environment = (scenario["environment"] ?? {}) as Record<string, unknown>;
      const roomNode: RecipeNode = {
        ...testNode(runDir, "n-room", ["node", "-e", "1"], [
          paramView({ dest: "seed", type: "integer", source: { from: "case", pointer: "$/environment/seed" }, value: environment["seed"] ?? null }),
          paramView({ dest: "environmentId", source: { from: "case", pointer: "$/environment/environmentId" }, value: environment["environmentId"] ?? null }),
        ]),
        stepId: "room_chain",
        family: "room",
        actorId: undefined,
      };
      for (const roomParam of roomNode.params) {
        roomParam.origin = "case";
        roomParam.casePointer = roomParam.dest === "seed" ? "$/environment/seed" : "$/environment/environmentId";
      }
      return { schema: "openclinxr.recipe-graph.v1", scenarioId: id, runDir, nodes: [node, roomNode], edges: [], savedCase: true, scenarioVersion: scenario["version"] as number, scenarioIdentity: scenarioIdentityOf(scenario) };
    };
    const handler = createRecipeServer({
      compile,
      scenarioFile: () => join(tmp, "unused.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => [],
      repoRoot: tmp,
      listSavedScenarios: async () => [{ scenarioId: SAVED_ID, title: "F1 server saved case" }],
      savedCase: {
        load: async (id: string) => {
          const found = latest(id);
          return found === undefined ? undefined : (JSON.parse(JSON.stringify(found)) as Record<string, unknown>);
        },
        save: async (scenario: Record<string, unknown>) => {
          put(scenario);
          return { scenarioId: scenario["scenarioId"] as string, version: scenario["version"] as number };
        },
      },
    });
    const putParam = async (body: Record<string, unknown>) =>
      handler(new Request(`http://x/api/recipe/${SAVED_ID}/param`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }));
    return { handler, store, latest, putParam, put };
  }

  it("a case-held param edits the case field; dry-run saves nothing", async () => {
    const { putParam, latest } = makeSavedFixture(savedScenario());
    const identity = scenarioIdentityOf(savedScenario());
    const dry = await putParam({ nodeId: "n-eye", dest: "skin_tone", value: "deep_warm", dryRun: true, baseIdentity: identity });
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as { dryRun: boolean; kind: string; unified: string };
    expect(dryBody.dryRun).toBe(true);
    expect(dryBody.kind).toBe("case");
    expect(dryBody.unified).toContain("deep_warm");
    expect(((latest(SAVED_ID)?.["actors"] as Array<Record<string, unknown>>)[0]?.["phenotype"] as Record<string, unknown>)["skin_tone"]).toBe("warm_light");

    const put = await putParam({ nodeId: "n-eye", dest: "skin_tone", value: "deep_warm", baseIdentity: identity });
    expect(put.status).toBe(200);
    const body = (await put.json()) as { wrote: { kind: string } };
    expect(body.wrote.kind).toBe("case");
    expect(((latest(SAVED_ID)?.["actors"] as Array<Record<string, unknown>>)[0]?.["phenotype"] as Record<string, unknown>)["skin_tone"]).toBe("deep_warm");
  });

  it("a station param becomes a person pick; Keep locks it", async () => {
    const { putParam, latest } = makeSavedFixture(savedScenario());
    const identity = scenarioIdentityOf(savedScenario());
    const put = await putParam({ nodeId: "n-eye", dest: "colour", value: "green", baseIdentity: identity });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { wrote: { kind: string } }).wrote.kind).toBe("pick");
    let picks = (latest(SAVED_ID)?.["factoryRecipe"] as { picks: Array<Record<string, unknown>> }).picks;
    expect(picks).toEqual([
      { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green", source: "person", kept: false },
    ]);

    const kept = await putParam({ nodeId: "n-eye", dest: "colour", kept: true, baseIdentity: scenarioIdentityOf(latest(SAVED_ID) as Record<string, unknown>) });
    expect(kept.status).toBe(200);
    picks = (latest(SAVED_ID)?.["factoryRecipe"] as { picks: Array<Record<string, unknown>> }).picks;
    expect(picks[0]?.["kept"]).toBe(true);
  });

  it("a write based on an outdated version is refused and saves nothing", async () => {
    const { putParam, latest, put } = makeSavedFixture(savedScenario());
    const staleIdentity = scenarioIdentityOf(savedScenario());
    const changed = savedScenario();
    (((changed["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["phenotype"] as Record<string, unknown>)["skin_tone"] = "deep_warm";
    put(changed);
    const refused = await putParam({ nodeId: "n-eye", dest: "colour", value: "green", baseIdentity: staleIdentity });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain("changed since");
    expect(latest(SAVED_ID)?.["factoryRecipe"]).toBeUndefined();
  });

  it("editing an approved case forks a new draft; the approved version stays", async () => {
    const approved = savedScenario({
      status: "approved",
      review: { clinical: "approved", psychometric: "approved", legal: "approved", simulationQa: "approved" },
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic",
        validationStage: "stage_1_expert_reviewed",
        validationLimitations: ["x"],
        requiredReviewerRoles: ["clinician"],
        sourceIds: ["src-test"],
        safetyCriticalTraceTags: ["encounter_opening"],
        hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
      },
    });
    const { putParam, latest, store } = makeSavedFixture(approved);
    const put = await putParam({ nodeId: "n-eye", dest: "colour", value: "green", baseIdentity: scenarioIdentityOf(approved) });
    expect(put.status).toBe(200);
    const forked = latest(SAVED_ID) as Record<string, unknown>;
    expect(forked["version"]).toBe(2);
    expect(forked["status"]).toBe("draft");
    expect((forked["factoryRecipe"] as { picks: unknown[] }).picks.length).toBe(1);
    // The sealed approved v1 itself is still stored, unchanged (F1 review 3).
    const v1 = store.get(`${SAVED_ID}:1`);
    expect(v1?.["status"]).toBe("approved");
    expect(v1?.["factoryRecipe"]).toBeUndefined();
  });

  it("a saved-case write without baseIdentity is refused and saves nothing (F2-0.2)", async () => {
    const { putParam, latest } = makeSavedFixture(savedScenario());
    const res = await putParam({ nodeId: "n-eye", dest: "colour", value: "green" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("Reload");
    expect(latest(SAVED_ID)?.["factoryRecipe"]).toBeUndefined();
  });

  it("editing a param shown from a pick changes the pick, never the case field beneath (F2-0.3)", async () => {
    const initial = savedScenario({
      factoryRecipe: {
        version: 1,
        picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "dual_colour", value: "green", source: "person", kept: false }],
      },
    });
    const { putParam, latest } = makeSavedFixture(initial);
    const res = await putParam({ nodeId: "n-eye", dest: "dual_colour", value: "blue", baseIdentity: scenarioIdentityOf(initial) });
    expect(res.status).toBe(200);
    const saved = latest(SAVED_ID) as Record<string, unknown>;
    const picks = (saved["factoryRecipe"] as { picks: Array<Record<string, unknown>> }).picks;
    expect(picks).toEqual([
      { targetId: PATIENT, stepId: "eye_texture", param: "dual_colour", value: "blue", source: "person", kept: false },
    ]);
    const phenotype = ((saved["actors"] as Array<Record<string, unknown>>)[0]?.["phenotype"] ?? {}) as Record<string, unknown>;
    expect(phenotype["eye_color"]).toBeUndefined();
  });

  it("F2b-2: writing a pick for a case-held value is refused (different value too), nothing saved", async () => {
    const initial = savedScenario({
      factoryRecipe: {
        version: 1,
        picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "skin_tone", value: "deep_warm", source: "ai", kept: false }],
      },
    });
    const { putParam, latest } = makeSavedFixture(initial);
    // phenotype.skin_tone is warm_light (case holds it); a pick edit to any
    // other value must be refused, not saved over the case field.
    const res = await putParam({
      nodeId: "n-eye",
      dest: "skin_tone",
      value: "medium_warm",
      baseIdentity: scenarioIdentityOf(initial),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("already holds");
    const saved = latest(SAVED_ID) as Record<string, unknown>;
    const phenotype = ((saved["actors"] as Array<Record<string, unknown>>)[0]?.["phenotype"] ?? {}) as Record<string, unknown>;
    expect(phenotype["skin_tone"]).toBe("warm_light");
  });

  it("F2b-2: setting a case value removes the pick for that field", async () => {
    const initial = savedScenario({
      factoryRecipe: {
        version: 1,
        picks: [{ targetId: PATIENT, stepId: "mpfb_bake", param: "skin_tone", value: "deep_warm", source: "ai", kept: false }],
      },
    });
    const { putParam, latest } = makeSavedFixture(initial);
    // The anny params edit is the case home for phenotype fields; setting
    // skin_tone there must drop the mpfb skin pick it replaces.
    const res = await putParam({
      nodeId: "n-eye",
      dest: "params",
      value: JSON.stringify({ actor_role: "patient", phenotype: { skin_tone: "medium_warm", hair_color: "black" } }),
      baseIdentity: scenarioIdentityOf(initial),
    });
    expect(res.status).toBe(200);
    const saved = latest(SAVED_ID) as Record<string, unknown>;
    const phenotype = ((saved["actors"] as Array<Record<string, unknown>>)[0]?.["phenotype"] ?? {}) as Record<string, unknown>;
    expect(phenotype["skin_tone"]).toBe("medium_warm");
    const picks = (saved["factoryRecipe"] as { picks: unknown[] }).picks;
    expect(picks).toEqual([]);
  });

  it("F2c-4: asking for the hospital gown removes the upper and lower picks on every step, keeping unrelated picks", async () => {
    const initial = savedScenario({
      factoryRecipe: {
        version: 1,
        picks: [
          { targetId: PATIENT, stepId: "mpfb_bake", param: "upper_mhclo", value: "x", source: "ai", kept: false },
          { targetId: PATIENT, stepId: "other_step", param: "lower_mhclo", value: "y", source: "ai", kept: false },
          { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green", source: "ai", kept: false },
        ],
      },
    });
    const { putParam, latest } = makeSavedFixture(initial);
    const res = await putParam({
      nodeId: "n-eye",
      dest: "params",
      value: JSON.stringify({ actor_role: "patient", phenotype: { skin_tone: "warm_light", hair_color: "black", garmentLayers: ["hospital_gown"] } }),
      baseIdentity: scenarioIdentityOf(initial),
    });
    expect(res.status).toBe(200);
    const saved = latest(SAVED_ID) as Record<string, unknown>;
    const picks = (saved["factoryRecipe"] as { picks: Array<Record<string, unknown>> }).picks;
    expect(picks).toEqual([{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green", source: "ai", kept: false }]);
  });

  it.each([[[]], [["casual_top", "open_cardigan"]]])("F2c-4/CH6: garmentLayers %j names no garment the recipe can build and keeps the garment picks", async (garmentLayers) => {
    const initial = savedScenario({
      factoryRecipe: {
        version: 1,
        picks: [
          { targetId: PATIENT, stepId: "mpfb_bake", param: "upper_mhclo", value: "x", source: "ai", kept: false },
          { targetId: PATIENT, stepId: "other_step", param: "lower_mhclo", value: "y", source: "ai", kept: false },
          { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green", source: "ai", kept: false },
        ],
      },
    });
    const { putParam, latest } = makeSavedFixture(initial);
    const res = await putParam({
      nodeId: "n-eye",
      dest: "params",
      value: JSON.stringify({ actor_role: "patient", phenotype: { skin_tone: "warm_light", hair_color: "black", garmentLayers } }),
      baseIdentity: scenarioIdentityOf(initial),
    });
    expect(res.status).toBe(200);
    const saved = latest(SAVED_ID) as Record<string, unknown>;
    const picks = (saved["factoryRecipe"] as { picks: Array<Record<string, unknown>> }).picks;
    expect(picks.map((pick) => pick["param"])).toEqual(["upper_mhclo", "lower_mhclo", "colour"]);
  });

  it("F2c-4: setting skin_tone removes skin picks on steps other than mpfb_bake", async () => {
    const initial = savedScenario({
      factoryRecipe: {
        version: 1,
        picks: [
          { targetId: PATIENT, stepId: "other_step", param: "skin_tone", value: "deep_warm", source: "ai", kept: false },
          { targetId: PATIENT, stepId: "mpfb_bake", param: "skin_tone", value: "deep_warm", source: "ai", kept: false },
        ],
      },
    });
    // The validator already refuses both picks while the case holds skin_tone,
    // so this fixture starts from the picks the old removal left behind.
    const { putParam, latest } = makeSavedFixture(initial);
    const res = await putParam({
      nodeId: "n-eye",
      dest: "params",
      value: JSON.stringify({ actor_role: "patient", phenotype: { skin_tone: "medium_warm", hair_color: "black" } }),
      baseIdentity: scenarioIdentityOf(initial),
    });
    expect(res.status).toBe(200);
    const saved = latest(SAVED_ID) as Record<string, unknown>;
    expect((saved["factoryRecipe"] as { picks: unknown[] }).picks).toEqual([]);
  });

  it("F2c-4: setting the room seed in the case removes seed picks on every step", async () => {
    const initial = savedScenario({
      environment: { environmentId: "room_v1", name: "Room", description: "A room", seed: 1 },
      factoryRecipe: {
        version: 1,
        picks: [{ targetId: "room", stepId: "other_step", param: "seed", value: 9, source: "ai", kept: false }],
      },
    });
    const { putParam, latest } = makeSavedFixture(initial);
    const res = await putParam({ nodeId: "n-room", dest: "seed", value: 42, baseIdentity: scenarioIdentityOf(initial) });
    expect(res.status).toBe(200);
    const saved = latest(SAVED_ID) as Record<string, unknown>;
    expect((saved["environment"] as Record<string, unknown>)["seed"]).toBe(42);
    expect((saved["factoryRecipe"] as { picks: unknown[] }).picks).toEqual([]);
  });

  it("F2c-4: setting the room environment removes environmentId picks on every step", async () => {
    const initial = savedScenario({
      environment: { environmentId: "room_v1", name: "Room", description: "A room" },
      factoryRecipe: {
        version: 1,
        picks: [{ targetId: "room", stepId: "other_step", param: "environmentId", value: "room_v2", source: "ai", kept: false }],
      },
    });
    const { putParam, latest } = makeSavedFixture(initial);
    const res = await putParam({ nodeId: "n-room", dest: "environmentId", value: "room_v3", baseIdentity: scenarioIdentityOf(initial) });
    expect(res.status).toBe(200);
    const saved = latest(SAVED_ID) as Record<string, unknown>;
    expect((saved["environment"] as Record<string, unknown>)["environmentId"]).toBe("room_v3");
    expect((saved["factoryRecipe"] as { picks: unknown[] }).picks).toEqual([]);
  });

  it("anny params JSON carrying a different actor_role is refused, not half-applied (F2-0.5)", () => {
    const scenario = savedScenario();
    expect(() =>
      applyCasePointerEdit(scenario, PATIENT, "/phenotype", JSON.stringify({ actor_role: "nurse", phenotype: { skin_tone: "deep_warm" } })),
    ).toThrow(/actor_role/);
    const same = applyCasePointerEdit(scenario, PATIENT, "/phenotype", JSON.stringify({ actor_role: "patient", phenotype: { skin_tone: "deep_warm" } }));
    const actor = (same["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    expect(actor["role"]).toBe("patient");
    expect((actor["phenotype"] as Record<string, unknown>)["skin_tone"]).toBe("deep_warm");
  });

  it("post-export override lookup keeps the old object-level result for built-ins (F2-0.4)", () => {
    const overrides = {
      a: {
        stageid: { x: 1 },
        stagename: { x: 2, y: 3 },
        post_export_stageid_stagename: { z: 4 },
      },
    };
    // Both id and name objects present: name-only y and full-key z stay hidden, as before.
    expect(overrideObject(overrides, ["a"], ["stageid", "stagename", "post_export_stageid_stagename"])).toEqual({ x: 1 });
    // Only the full post-export key present (a saved-case pick): it applies.
    expect(overrideObject({ a: { post_export_stageid_stagename: { z: 4 } } }, ["a"], ["stageid", "stagename", "post_export_stageid_stagename"])).toEqual({ z: 4 });
    // Only the name object present: it applies.
    expect(overrideObject({ a: { stagename: { x: 2, y: 3 } } }, ["a"], ["stageid", "stagename", "post_export_stageid_stagename"])).toEqual({ x: 2, y: 3 });
  });
});

describe("recipe server built-in fallback when the admin API fails (F2-0.1)", () => {
  it("a failing saved-case load does not break a built-in recipe open", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-f2-builtin-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const builtin = chainGraph(runDir, "builtin_case", writeOutCommand(runDir, "n2"));
    const handler = createRecipeServer({
      compile: async (id: string, scenario?: Record<string, unknown>) => {
        if (scenario !== undefined) throw new WriteBackError(404, `unknown scenario ${id}`);
        if (id !== "builtin_case") throw new WriteBackError(404, `unknown scenario ${id}`);
        return builtin;
      },
      scenarioFile: () => join(tmp, "unused.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => [{ scenarioId: "builtin_case", title: "Built in" }],
      repoRoot: tmp,
      savedCase: {
        load: async () => {
          throw new WriteBackError(502, "saved case request failed (401)");
        },
        save: async () => {
          throw new Error("save must not be called");
        },
      },
    });
    const res = await handler(new Request("http://x/api/recipe/builtin_case/graph"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as RecipeGraph;
    expect(body.scenarioId).toBe("builtin_case");
  });

  it("F2b-1e: a param PUT for a non-built-in id with a failing saved-case load gives a plain error and writes nothing", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-f2b-put-load-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    let compileCalls = 0;
    let saveCalls = 0;
    const node = testNode(runDir, "n-seed", ["node", "-e", "1"], [
      paramView({ dest: "seed", type: "integer", source: { from: "param" }, value: 3 }),
    ]);
    const handler = createRecipeServer({
      compile: async (id: string) => {
        compileCalls += 1;
        return { schema: "openclinxr.recipe-graph.v1", scenarioId: id, runDir, nodes: [node], edges: [] };
      },
      scenarioFile: () => join(tmp, "unused.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => [],
      repoRoot: tmp,
      savedCase: {
        load: async () => {
          throw new WriteBackError(502, "saved case request failed (401)");
        },
        save: async () => {
          saveCalls += 1;
          throw new Error("save must not be called");
        },
      },
    });
    const res = await handler(
      new Request("http://x/api/recipe/saved_only_case_v1/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-seed", dest: "seed", value: 9 }),
      }),
    );
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain("401");
    expect(compileCalls).toBe(0);
    expect(saveCalls).toBe(0);
    expect(existsSync(join(tmp, "saved_only_case_v1.recipe.json"))).toBe(false);
  });

  it("F2b-1e: a param PUT for a built-in id still writes through the built-in path when the load fails", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-f2b-put-builtin-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const node = testNode(runDir, "n-seed", ["node", "-e", "1"], [
      paramView({ dest: "seed", type: "integer", source: { from: "param" }, value: 3 }),
    ]);
    const graph: RecipeGraph = { schema: "openclinxr.recipe-graph.v1", scenarioId: "builtin_case", runDir, nodes: [node], edges: [] };
    const handler = createRecipeServer({
      compile: async (id: string, scenario?: Record<string, unknown>) => {
        if (scenario !== undefined) throw new WriteBackError(404, `unknown scenario ${id}`);
        return graph;
      },
      scenarioFile: () => join(tmp, "unused.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => [{ scenarioId: "builtin_case", title: "Built in" }],
      repoRoot: tmp,
      savedCase: {
        load: async () => {
          throw new WriteBackError(502, "saved case request failed (401)");
        },
        save: async () => {
          throw new Error("save must not be called");
        },
      },
    });
    const res = await handler(
      new Request("http://x/api/recipe/builtin_case/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-seed", dest: "seed", value: 9 }),
      }),
    );
    expect(res.status).toBe(200);
    expect(existsSync(join(tmp, "builtin_case.recipe.json"))).toBe(true);
  });

  it("F2c-5: a failing built-in list does not turn a built-in param PUT into the admin load error", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-f2c-put-builtin-nolist-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const node = testNode(runDir, "n-seed", ["node", "-e", "1"], [
      paramView({ dest: "seed", type: "integer", source: { from: "param" }, value: 3 }),
    ]);
    const graph: RecipeGraph = { schema: "openclinxr.recipe-graph.v1", scenarioId: "builtin_case", runDir, nodes: [node], edges: [] };
    let saveCalls = 0;
    const handler = createRecipeServer({
      compile: async (id: string, scenario?: Record<string, unknown>) => {
        if (scenario !== undefined) throw new WriteBackError(404, `unknown scenario ${id}`);
        if (id !== "builtin_case") throw new WriteBackError(404, `unknown scenario ${id}`);
        return graph;
      },
      scenarioFile: () => join(tmp, "unused.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => {
        throw new Error("built-in list unavailable");
      },
      repoRoot: tmp,
      savedCase: {
        load: async () => {
          throw new WriteBackError(502, "saved case request failed (401)");
        },
        save: async () => {
          saveCalls += 1;
          throw new Error("save must not be called");
        },
      },
    });
    const res = await handler(
      new Request("http://x/api/recipe/builtin_case/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-seed", dest: "seed", value: 9 }),
      }),
    );
    expect(res.status).toBe(200);
    expect(existsSync(join(tmp, "builtin_case.recipe.json"))).toBe(true);
    expect(saveCalls).toBe(0);
  });
});

describe("recipe stills route", () => {
  const VIEWS = ["front", "side", "three_quarter_left", "three_quarter_right"] as const;

  function makeStillFixture(opts: { fail?: unknown; delayMs?: number } = {}): {
    handler: RecipeFetchHandler;
    tmp: string;
    glb: string;
    calls: string[];
  } {
    const tmp = mkdtempSync(join(tmpdir(), "rg-still-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const publicDir = join(tmp, "apps", "ui-xr", "public");
    const glb = join(publicDir, "model.glb");
    writeFileSync(glb, "glb-bytes-v1");
    const calls: string[] = [];
    const delayMs = opts.delayMs ?? 0;
    const stillHandler = createRecipeServer({
      compile: async (id: string) => {
        const g = graphs[id as keyof typeof graphs];
        if (g === undefined) throw new Error(`unknown scenario ${id}`);
        return g;
      },
      scenarioFile: () => join(tmp, "case.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => [],
      repoRoot: tmp,
      stillsDir: join(tmp, "stills"),
      renderStill: async (glbPath: string, outDir: string) => {
        calls.push(glbPath);
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        if (opts.fail !== undefined) throw opts.fail;
        mkdirSync(outDir, { recursive: true });
        for (const v of VIEWS) writeFileSync(join(outDir, `${v}.png`), `png:${v}:${glbPath}`);
      },
    });
    void handler;
    return { handler: stillHandler, tmp, glb, calls };
  }

  it("renders once for concurrent requests, then serves from cache; changed bytes render again", async () => {
    const { handler, glb, calls } = makeStillFixture({ delayMs: 80 });
    const url = (view?: string): string =>
      `http://x/api/recipe/still?path=${encodeURIComponent(glb)}${view === undefined ? "" : `&view=${view}`}`;
    const [a, b] = await Promise.all([handler(new Request(url("front"))), handler(new Request(url("front")))]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.headers.get("content-type")).toBe("image/png");
    expect((await a.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(calls.length).toBe(1);

    const cached = await handler(new Request(url()));
    expect(cached.status).toBe(200);
    expect(calls.length).toBe(1);

    writeFileSync(glb, "glb-bytes-v2-different");
    const rerender = await handler(new Request(url("side")));
    expect(rerender.status).toBe(200);
    expect(rerender.headers.get("content-type")).toBe("image/png");
    expect(calls.length).toBe(2);
  });

  it("refuses /etc/hosts.glb with 403 and surfaces renderer failure as 502", async () => {
    const fail = Object.assign(new Error("blender exploded\ntail-line"), { status: 502 });
    const { handler, glb } = makeStillFixture({ fail });
    const refused = await handler(
      new Request(`http://x/api/recipe/still?path=${encodeURIComponent("/etc/hosts.glb")}&view=front`),
    );
    expect(refused.status).toBe(403);

    const bad = await handler(new Request(`http://x/api/recipe/still?path=${encodeURIComponent(glb)}&view=front`));
    expect(bad.status).toBe(502);
    const body = (await bad.json()) as { error: string; stderr: string };
    expect(body.stderr).toContain("blender exploded");
  });
});

// ── CH2b child still guard on the server route ────────────────────────────────

function ch2bRing(cx: number, cz: number, rx: number, rz: number, y: number, n = 12): Array<[number, number, number]> {
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i < n; i += 1) {
    const a = (2 * Math.PI * i) / n;
    pts.push([cx + rx * Math.cos(a), y, cz + rz * Math.sin(a)]);
  }
  return pts;
}

function ch2bTube(rings: Array<Array<[number, number, number]>>): { pos: number[]; idx: number[] } {
  const pos: number[] = [];
  const idx: number[] = [];
  rings.forEach((ringPts, ringIdx) => {
    const base = ringPts.length * ringIdx;
    ringPts.forEach((p) => pos.push(p[0], p[1], p[2]));
    if (ringIdx === 0) return;
    const prev = base - ringPts.length;
    for (let i = 0; i < ringPts.length; i += 1) {
      const j = (i + 1) % ringPts.length;
      idx.push(prev + i, base + i, base + j, prev + i, base + j, prev + j);
    }
  });
  return { pos, idx };
}

function ch2bMergeTubes(parts: Array<{ pos: number[]; idx: number[] }>): { pos: number[]; idx: number[] } {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const part of parts) {
    const off = pos.length / 3;
    pos.push(...part.pos);
    idx.push(...part.idx.map((i) => i + off));
  }
  return { pos, idx };
}

/** Minimal GLB with a tube body and (optionally) marked tee/jeans/shoes meshes. */
function ch2bGlbBytes(dressed: boolean, skinned = false): Buffer {
  const ringsOf = (fr: (y: number) => Array<[number, number, number]>, y0: number, y1: number) => {
    const rings: Array<Array<[number, number, number]>> = [];
    for (let y = y0; y <= y1 + 1e-9; y += 0.04) rings.push(fr(y));
    return rings;
  };
  const specs: Array<{ name: string; pos: number[]; idx: number[] }> = [];
  const body = ch2bTube([
    ...ringsOf((y) => ch2bRing(0, 0, 0.15, 0.10, y), 0, 1.4),
    ...ringsOf((y) => [...ch2bRing(-0.08, 0, 0.065, 0.075, y), ...ch2bRing(0.08, 0, 0.065, 0.075, y)], 0, 0.62),
  ]);
  specs.push({ name: "mpfb_test_body_mesh", pos: body.pos, idx: body.idx });
  if (dressed) {
    const tee = ch2bTube(ringsOf((y) => ch2bRing(0, 0, 0.17, 0.115, y), 0.80, 1.22));
    specs.push({ name: "makeclothes_library_toigo_t_shirt_mpfb_test_mesh", pos: tee.pos, idx: tee.idx });
    // CH2c: merge correctly-indexed tubes (24-pt leg rings, 12-pt torso
    // rings) — one tubePoints call produced bogus indices past the join.
    const jeans = ch2bMergeTubes([
      ch2bTube(ringsOf((y) => [...ch2bRing(-0.08, 0, 0.08, 0.09, y), ...ch2bRing(0.08, 0, 0.08, 0.09, y)], 0.06, 0.60)),
      ch2bTube(ringsOf((y) => ch2bRing(0, 0, 0.17, 0.115, y), 0.55, 0.85)),
    ]);
    specs.push({ name: "makeclothes_library_straight_leg_jeans_pants_mpfb_test_mesh", pos: jeans.pos, idx: jeans.idx });
    const shoe = ch2bTube(ringsOf((y) => [...ch2bRing(-0.08, 0.03, 0.07, 0.09, y), ...ch2bRing(0.08, 0.03, 0.07, 0.09, y)], 0, 0.07));
    specs.push({ name: "makeclothes_library_footwear_toigo_mj_cloth_shoes_mpfb_test_mesh", pos: shoe.pos, idx: shoe.idx });
  }
  const binParts: Buffer[] = [];
  let binLen = 0;
  const alloc = (buf: Buffer): number => {
    const padded = Buffer.alloc(Math.ceil(buf.length / 4) * 4);
    buf.copy(padded);
    binParts.push(padded);
    const off = binLen;
    binLen += padded.length;
    return off;
  };
  const bufferViews: Array<{ byteOffset: number; byteLength: number }> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const meshes = specs.map((spec, meshIdx) => {
    const posBuf = Buffer.alloc(spec.pos.length * 4);
    spec.pos.forEach((v, i) => posBuf.writeFloatLE(v, i * 4));
    bufferViews.push({ byteOffset: alloc(posBuf), byteLength: posBuf.length });
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < spec.pos.length; i += 3) {
      for (let a = 0; a < 3; a += 1) {
        min[a] = Math.min(min[a] as number, spec.pos[i + a] as number);
        max[a] = Math.max(max[a] as number, spec.pos[i + a] as number);
      }
    }
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: spec.pos.length / 3, type: "VEC3", min, max });
    const posAcc = accessors.length - 1;
    const idxBuf = Buffer.alloc(spec.idx.length * 2);
    spec.idx.forEach((v, i) => idxBuf.writeUInt16LE(v, i * 2));
    bufferViews.push({ byteOffset: alloc(idxBuf), byteLength: idxBuf.length });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5123, count: spec.idx.length, type: "SCALAR" });
    const idxAcc = accessors.length - 1;
    return { name: spec.name, primitives: [{ attributes: { POSITION: posAcc }, indices: idxAcc, material: meshIdx }] };
  });
  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: specs.map((_, i) => i) }],
    nodes: specs.map((spec, i) => ({ name: spec.name, mesh: i })),
    meshes,
    materials: specs.map((spec) => ({ name: `mat_${spec.name}` })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLen }],
    ...(skinned ? { skins: [{ joints: [0], inverseBindMatrices: 0 }] } : {}),
  };
  const jsonText = JSON.stringify(gltf);
  const jsonBuf = Buffer.from(jsonText.padEnd(Math.ceil(jsonText.length / 4) * 4, " "), "utf8");
  const binBuf = Buffer.concat(binParts);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);
  const c0 = Buffer.alloc(8);
  c0.writeUInt32LE(jsonBuf.length, 0);
  c0.writeUInt32LE(0x4e4f534a, 4);
  const c1 = Buffer.alloc(8);
  c1.writeUInt32LE(binBuf.length, 0);
  c1.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, c0, jsonBuf, c1, binBuf]);
}

describe("CH2b: recipe still route refuses a child's undressed GLB before rendering", () => {
  function makeChildFixture(age: unknown) {
    const tmp = mkdtempSync(join(tmpdir(), "rg-ch2b-still-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const dressedGlb = join(runDir, "kid", "garment_refit", "kid.glb");
    const bodyGlb = join(runDir, "kid", "mpfb_bake", "kid.glb");
    const guideGlb = join(runDir, "kid", "anny_guide", "kid.glb");
    const unknownGlb = join(runDir, "kid", "mystery.glb");
    const orphanGlb = join(runDir, "kid", "orphan_bake", "kid.glb");
    for (const [p, dressed] of [[dressedGlb, true], [bodyGlb, false], [guideGlb, true], [unknownGlb, false]] as Array<[string, boolean]>) {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, ch2bGlbBytes(dressed));
    }
    mkdirSync(dirname(orphanGlb), { recursive: true });
    writeFileSync(orphanGlb, ch2bGlbBytes(false, true));
    const node = (nodeId: string, stepId: string, glb: string, params: RecipeParamView[] = []): RecipeNode => ({
      nodeId,
      stepId,
      title: stepId,
      family: "actor",
      actorId: "kid",
      tool: "node",
      toolSha256: "test",
      runKind: "node",
      params,
      outputs: [{ name: "glb", kind: "glb", path: glb, resolvedPath: glb, exists: true }],
      command: ["node", "-e", "1"],
      state: { kind: "cached", reason: "test", commandHash: "" },
    });
    const annyParams = paramView({
      dest: "params",
      source: { from: "param" },
      value: JSON.stringify({
        age,
        actor_role: "patient",
        phenotype: { age, gender_presentation: typeof age === "number" && age < 18 ? "female_child" : "female", height_cm: 130 },
      }),
    });
    const { actorId: _dropActorId, ...orphanNodeBase } = node("orphan__mpfb_bake", "mpfb_bake", orphanGlb);
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "ch2b_child_case",
      runDir,
      nodes: [
        node("kid__anny_guide", "anny_guide", guideGlb, [annyParams]),
        node("kid__mpfb_bake", "mpfb_bake", bodyGlb),
        node("kid__garment_refit", "garment_refit", dressedGlb),
        orphanNodeBase,
      ],
      edges: [],
      savedCase: true,
      scenarioVersion: 1,
      scenarioIdentity: "identity-ch2b",
    };
    const calls: string[] = [];
    const handler = createRecipeServer({
      compile: async () => graph,
      scenarioFile: () => join(tmp, "case.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => [],
      stillsDir: join(tmp, "stills"),
      renderStill: async (glbPath: string, outDir: string) => {
        calls.push(glbPath);
        mkdirSync(outDir, { recursive: true });
        for (const v of ["front", "side", "three_quarter_left", "three_quarter_right"]) {
          writeFileSync(join(outDir, `${v}.png`), `png:${v}`);
        }
      },
    });
    return { handler, tmp, dressedGlb, bodyGlb, guideGlb, unknownGlb, orphanGlb, calls };
  }

  const stillUrl = (p: string) => `http://x/api/recipe/still?path=${encodeURIComponent(p)}&view=front`;

  async function registerGraph(handler: RecipeFetchHandler): Promise<void> {
    const res = await handler(new Request("http://x/api/recipe/ch2b_child_case/graph"));
    expect(res.status).toBe(200);
  }

  it("a dressed child GLB from a child step still draws", async () => {
    const { handler, dressedGlb, calls } = makeChildFixture(10);
    await registerGraph(handler);
    const res = await handler(new Request(stillUrl(dressedGlb)));
    expect(res.status).toBe(200);
    expect(calls).toEqual([dressedGlb]);
  });

  it("a body-only child bake GLB is refused before any rendering", async () => {
    const { handler, bodyGlb, calls } = makeChildFixture(10);
    await registerGraph(handler);
    const res = await handler(new Request(stillUrl(bodyGlb)));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("does not prove a dressed child");
    expect(calls).toEqual([]);
  });

  it("a guide output of a child is never drawn, even with clothes in the bytes", async () => {
    const { handler, guideGlb, calls } = makeChildFixture(10);
    await registerGraph(handler);
    const res = await handler(new Request(stillUrl(guideGlb)));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("never drawn");
    expect(calls).toEqual([]);
  });

  it("a file inside a known run folder with no owning node is refused (cannot tell)", async () => {
    const { handler, unknownGlb, calls } = makeChildFixture(10);
    await registerGraph(handler);
    const res = await handler(new Request(stillUrl(unknownGlb)));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("cannot tell");
    expect(calls).toEqual([]);
  });

  it("CH2c: a text age in the graph is treated as a child for the still guard (never an adult)", async () => {
    const { handler, bodyGlb, calls } = makeChildFixture("8");
    await registerGraph(handler);
    const res = await handler(new Request(stillUrl(bodyGlb)));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("does not prove a dressed child");
    expect(calls).toEqual([]);
  });

  it("CH2c: a person GLB whose node names no actor is refused (cannot tell whose)", async () => {
    const { handler, orphanGlb, calls } = makeChildFixture(10);
    await registerGraph(handler);
    const res = await handler(new Request(stillUrl(orphanGlb)));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("cannot tell whose it is");
    expect(calls).toEqual([]);
  });

  it("an adult step's body-only GLB still draws (guard is child-scoped)", async () => {
    const { handler, bodyGlb, calls } = makeChildFixture(41);
    await registerGraph(handler);
    const res = await handler(new Request(stillUrl(bodyGlb)));
    expect(res.status).toBe(200);
    expect(calls).toEqual([bodyGlb]);
  });

  it("the shipped Maya file (public asset, outside run folders) still draws", async () => {
    const { handler, tmp } = makeChildFixture(10);
    await registerGraph(handler);
    const maya = join(REPO_ROOT, "apps", "ui-xr", "public", "generated-humanoids", "mpfb-peds-patient-child.glb");
    // Maya is a skinned person GLB: seed the still cache for her exact
    // bytes so the route serves her picture without a browser capture.
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(readFileSync(maya)).digest("hex");
    const cacheDir = join(tmp, "stills", sha, "person");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, "front.png"), "png:maya-front");
    const res = await handler(new Request(stillUrl(maya)));
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("png:maya-front");
  });
});

describe("recipe server path safety", () => {
  it.each([
    "%2e%2e%2f%2e%2e%2fetc",
    "..%5c..%5cetc",
    "a%00b",
    "%2fetc%2fhosts",
  ])("refuses a traversal scenarioId (%s) on the graph route with 400", async (badId) => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-scan1-scenario-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const res = await handler(new Request(`http://x/api/recipe/${badId}/graph`));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("scenario");
  });

  it("refuses a traversal runId with 400 and does not read the planted state outside the runs folder", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-scan1-runid-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const secretDir = join(tmp, "secret-state");
    mkdirSync(secretDir, { recursive: true });
    writeFileSync(
      join(secretDir, "state.json"),
      JSON.stringify({
        runId: "../../secret-state",
        scenarioId: "chain",
        runDir,
        order: ["n1"],
        status: "ok",
        nodes: [{ nodeId: "n1", status: "ok", exitCode: 0, startedAt: null, endedAt: null }],
      }),
    );
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const res = await handler(new Request("http://x/api/recipe/chain/run/%2e%2e%2f%2e%2e%2fsecret-state"));
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).not.toContain("secret-state");
  });

  it("refuses a bad nodeId in run and param bodies with 400 and writes nothing", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-scan1-nodeid-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler, caseFile } = makeFixture(graphs, tmp);
    const caseBefore = readFileSync(caseFile, "utf8");
    const runRes = await handler(
      new Request("http://x/api/recipe/chain/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "../../evil" }),
      }),
    );
    expect(runRes.status).toBe(400);
    const paramRes = await handler(
      new Request("http://x/api/recipe/chain/param", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "..%5cevil", dest: "seed", value: 1 }),
      }),
    );
    expect(paramRes.status).toBe(400);
    expect(readFileSync(caseFile, "utf8")).toBe(caseBefore);
    expect(existsSync(join(tmp, "chain.recipe.json"))).toBe(false);
  });

  it("refuses a persisted record whose nodeId traverses, instead of reading the outside log", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-scan1-log-"));
    const runDir = join(tmp, "run");
    const runId = "run_0123456789ab";
    mkdirSync(join(runDir, "runs", runId), { recursive: true });
    writeFileSync(join(runDir, "secret.log"), "outside-log-marker");
    writeFileSync(
      join(runDir, "runs", runId, "state.json"),
      JSON.stringify({
        runId,
        scenarioId: "chain",
        runDir,
        order: ["../../secret"],
        status: "failed",
        nodes: [{ nodeId: "../../secret", status: "failed", exitCode: 1, startedAt: null, endedAt: null }],
      }),
    );
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const res = await handler(new Request(`http://x/api/recipe/chain/run/${runId}`));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("outside-log-marker");
  });

  it("file route refuses a symlink inside an allowed folder that leaves it, and still serves a link between allowed folders", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-scan1-filelink-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const graph = await handler(new Request("http://x/api/recipe/chain/graph"));
    expect(graph.status).toBe(200);
    const outside = join(tmp, "outside-secret.txt");
    writeFileSync(outside, "outside-secret");
    symlinkSync(outside, join(runDir, "link-out.txt"));
    const refused = await handler(
      new Request(`http://x/api/recipe/file?path=${encodeURIComponent(join(runDir, "link-out.txt"))}`),
    );
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("outside-secret");

    writeFileSync(join(runDir, "real-probe.txt"), "real-probe-data");
    const publicDir = join(tmp, "apps", "ui-xr", "public");
    symlinkSync(join(runDir, "real-probe.txt"), join(publicDir, "link-in.txt"));
    const served = await handler(
      new Request(`http://x/api/recipe/file?path=${encodeURIComponent(join(publicDir, "link-in.txt"))}`),
    );
    expect(served.status).toBe(200);
    expect(await served.text()).toBe("real-probe-data");
  });

  it("still route refuses a symlink that leaves the allowed folders and never renders it", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-scan1-stilllink-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const publicDir = join(tmp, "apps", "ui-xr", "public");
    mkdirSync(publicDir, { recursive: true });
    const outsideGlb = join(tmp, "outside-secret.glb");
    writeFileSync(outsideGlb, "outside-glb-bytes");
    symlinkSync(outsideGlb, join(publicDir, "link-out.glb"));
    const calls: string[] = [];
    const handler = createRecipeServer({
      compile: async (id: string) => {
        const graph = graphs[id as keyof typeof graphs];
        if (graph === undefined) throw new Error(`unknown scenario ${id}`);
        return graph;
      },
      scenarioFile: () => join(tmp, "case.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => [{ scenarioId: "chain", title: "Chain" }],
      repoRoot: tmp,
      stillsDir: join(tmp, "stills"),
      renderStill: async (glbPath: string, outDir: string) => {
        calls.push(glbPath);
        mkdirSync(outDir, { recursive: true });
        for (const view of ["front", "side", "three_quarter_left", "three_quarter_right"]) {
          writeFileSync(join(outDir, `${view}.png`), "png");
        }
      },
    });
    const graph = await handler(new Request("http://x/api/recipe/chain/graph"));
    expect(graph.status).toBe(200);
    const res = await handler(
      new Request(`http://x/api/recipe/still?path=${encodeURIComponent(join(publicDir, "link-out.glb"))}&view=front`),
    );
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("still serves a good run by its real runId and by latest", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-scan1-goodrun-"));
    const runDir = join(tmp, "run");
    mkdirSync(runDir, { recursive: true });
    const graphs = { chain: chainGraph(runDir, "chain", writeOutCommand(runDir, "n2")) };
    const { handler } = makeFixture(graphs, tmp);
    const started = await postRun(handler, "chain", "n2");
    const done = await pollRun(handler, "chain", started.runId);
    expect(done.status).toBe("ok");
    const latest = await handler(new Request("http://x/api/recipe/chain/run/latest"));
    expect(latest.status).toBe(200);
  });
});
