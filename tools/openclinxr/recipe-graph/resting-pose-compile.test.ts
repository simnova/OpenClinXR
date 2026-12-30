import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileRecipeGraph } from "./compile.js";
import { RunManager, writeBundle } from "./run-nodes.js";
import type { RecipeGraph, RecipeNode } from "./types.js";

/**
 * PHY9 A: resting_pose nodes for a saved case — after the clothed person and
 * the room layout, with the layout's support and posture as their settings.
 */

const CASE_ID = "phy9_compile_test_v1";

function savedScenario(patientSupport: string): Record<string, unknown> {
  return {
    scenarioId: CASE_ID,
    version: 1,
    title: "PHY9 compile test",
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    clinicalObjectives: ["Assess the patient"],
    actors: [
      {
        actorId: "patient_a",
        role: "patient",
        displayName: "Test Patient",
        placement: { supportSurface: patientSupport },
        phenotype: { age: 41, gender_presentation: "adult_female", skin_tone: "warm_light", eye_color: "brown", hair_color: "dark_brown" },
      },
      {
        actorId: "relative_a",
        role: "family",
        displayName: "Test Relative",
        placement: { supportSurface: "chair" },
        phenotype: { age: 38, gender_presentation: "female", skin_tone: "warm_light" },
      },
    ],
    requiredTraceTags: [],
    eventSchedule: [],
    reviewRubric: [],
    governance: {
      scoreUseLabel: "formative_local_only",
      syntheticCaseDisclosure: "Synthetic",
      validationStage: "stage_0_synthetic_draft",
      validationLimitations: ["x"],
      requiredReviewerRoles: ["clinician"],
      sourceIds: ["src-test"],
      safetyCriticalTraceTags: ["t"],
      hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
    },
    environment: { environmentId: "ob_triage_room_v1", name: "OB triage", description: "Room" },
    equipment: ["bedside-monitor"],
    factoryRecipe: { version: 1, picks: [] },
  };
}

describe("resting_pose compile (PHY9)", () => {
  it("saved lying + seated actors get one resting_pose node each, after eye_texture and room_layout", { timeout: 120000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-phy9-"));
    const graph = await compileRecipeGraph(CASE_ID, { runDir, scenario: savedScenario("bed") });
    const poses = graph.nodes.filter((n) => n.stepId === "resting_pose");
    expect(poses.map((n) => n.actorId).sort()).toEqual(["patient_a", "relative_a"]);

    const patient = poses.find((n) => n.actorId === "patient_a")!;
    const paramOf = (node: RecipeNode, dest: string) => node.params.find((p) => p.dest === dest);
    expect(paramOf(patient, "support_kind")?.value).toBe("bed");
    expect(paramOf(patient, "posture")?.value).toBe("supine");
    expect(String(paramOf(patient, "support")?.value)).toContain("hospital-bed-sketchfab-ccby.glb");
    expect(String(paramOf(patient, "person")?.value)).toContain("eye_texture");
    expect(patient.command[0]).toBe("mise");
    expect(patient.command.some((token) => token.endsWith("resting-pose.py"))).toBe(true);
    expect(patient.outputs.map((o) => o.name)).toEqual(["pose", "posedGlb"]);
    expect(patient.outputs.every((o) => o.resolvedPath.startsWith(runDir))).toBe(true);

    const relative = poses.find((n) => n.actorId === "relative_a")!;
    expect(paramOf(relative, "support_kind")?.value).toBe("chair");
    expect(paramOf(relative, "posture")?.value).toBe("seated");
    expect(String(paramOf(relative, "support")?.value)).toContain("clinic-chair-kenney-cc0.glb");

    const eyeId = graph.nodes.find((n) => n.actorId === "patient_a" && n.stepId === "eye_texture")?.nodeId;
    const layoutId = graph.nodes.find((n) => n.stepId === "room_layout")?.nodeId;
    expect(graph.edges.some((e) => e.from === eyeId && e.to === patient.nodeId && e.toInput === "person")).toBe(true);
    expect(graph.edges.some((e) => e.from === layoutId && e.to === patient.nodeId && e.toInput === "plan")).toBe(true);
    const chainIdx = graph.nodes.findIndex((n) => n.stepId === "room_chain");
    expect(graph.nodes.indexOf(patient)).toBeGreaterThan(chainIdx);
  });

  it("CH5: a besideActorId placement reaches the plan — paired chairs side by side, both seated poses", { timeout: 120000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-ch5-beside-"));
    const scenario = savedScenario("chair");
    const relative = (scenario["actors"] as Array<Record<string, unknown>>)[1]!;
    relative["placement"] = { supportSurface: "chair", besideActorId: "patient_a" };
    const graph = await compileRecipeGraph(CASE_ID, { runDir, scenario });
    const layout = graph.nodes.find((n) => n.stepId === "room_layout")!;
    const plan = JSON.parse(String(layout.params.find((p) => p.dest === "plan")!.value)) as {
      items: Array<{ actorId?: string; kind: string; centre: { x: number; z: number }; rotationDeg: number; besideActorId?: string }>;
      problems: string[];
    };
    const patient = plan.items.find((i) => i.actorId === "patient_a")!;
    const mother = plan.items.find((i) => i.actorId === "relative_a")!;
    expect(patient.kind).toBe("chair");
    expect(mother.kind).toBe("chair");
    expect(mother.besideActorId).toBe("patient_a");
    expect(mother.centre.z).toBeCloseTo(patient.centre.z, 3);
    expect(mother.rotationDeg).toBe(0);
    expect(Math.hypot(mother.centre.x - patient.centre.x, mother.centre.z - patient.centre.z)).toBeCloseTo(0.425, 2);
    expect(plan.problems).toEqual([]);
    const poses = graph.nodes.filter((n) => n.stepId === "resting_pose");
    expect(poses.map((n) => n.actorId).sort()).toEqual(["patient_a", "relative_a"]);
    for (const pose of poses) {
      expect(pose.params.find((p) => p.dest === "posture")?.value).toBe("seated");
    }
  });

  it("a standing patient gets no resting_pose node", { timeout: 120000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-phy9-stand-"));
    const graph = await compileRecipeGraph(CASE_ID, { runDir, scenario: savedScenario("none") });
    const poses = graph.nodes.filter((n) => n.stepId === "resting_pose");
    expect(poses.map((n) => n.actorId)).toEqual(["relative_a"]);
  });

  it("one run covering person + layout entries orders the resting pose after both upstreams", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-phy9-order-"));
    const touch = (name: string, out: string): RecipeNode => ({
      nodeId: name,
      stepId: name,
      title: name,
      family: "actor",
      tool: "touch",
      toolSha256: "",
      runKind: "node",
      params: [],
      outputs: [{ name: "out", kind: "other", path: out, resolvedPath: out, exists: false }],
      command: ["node", "-e", `require("fs").writeFileSync(${JSON.stringify(out)}, "x")`],
      state: { kind: "cached", reason: "compiled", commandHash: "" },
    });
    const aOut = join(runDir, "a.txt");
    const bOut = join(runDir, "b.txt");
    const joinOut = join(runDir, "join.txt");
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: "phy9-order",
      runDir,
      // Graph order puts the joined node before its second upstream on
      // purpose: per-entry concatenation would run it before `layout`.
      nodes: [touch("person", aOut), touch("pose", joinOut), touch("layout", bOut)],
      edges: [
        { edgeId: "person::pose::person", from: "person", fromOutput: "out", to: "pose", toInput: "person" },
        { edgeId: "layout::pose::plan", from: "layout", fromOutput: "out", to: "pose", toInput: "plan" },
      ],
    };
    const runner = new RunManager({ repoRoot: runDir });
    const { order } = runner.startRun("phy9-order", graph, ["person", "layout"]);
    expect(order.indexOf("pose")).toBeGreaterThan(order.indexOf("layout"));
    expect(order.indexOf("pose")).toBeGreaterThan(order.indexOf("person"));
  });

  it("writeBundle carries the resting pose file and its hash, and refuses a missing one", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-phy9-bundle-"));
    const glb = join(runDir, "person.glb");
    const posePath = join(runDir, "person.resting-pose.json");
    writeFileSync(glb, "glb-bytes");
    const node = (stepId: string, outputs: RecipeNode["outputs"]): RecipeNode => ({
      nodeId: `stem__${stepId}`,
      stepId,
      title: stepId,
      family: "actor",
      actorId: "patient_a",
      stem: "stem",
      tool: "touch",
      toolSha256: "",
      runKind: "node",
      params: [],
      outputs,
      command: ["node", "-e", ""],
      state: { kind: "cached", reason: "compiled", commandHash: "" },
    });
    const graph: RecipeGraph = {
      schema: "openclinxr.recipe-graph.v1",
      scenarioId: CASE_ID,
      runDir,
      savedCase: true,
      scenarioVersion: 1,
      scenarioIdentity: "identity-1",
      nodes: [
        node("eye_texture", [{ name: "glb", kind: "glb", path: glb, resolvedPath: glb, exists: true }]),
        node("resting_pose", [{ name: "pose", kind: "json", path: posePath, resolvedPath: posePath, exists: existsSync(posePath) }]),
      ],
      edges: [],
    };
    const record = {
      runId: "run_phy9",
      scenarioId: CASE_ID,
      runDir,
      order: graph.nodes.map((n) => n.nodeId),
      status: "ok" as const,
      nodes: [],
    };
    // Missing declared pose file: no bundle.
    expect(await writeBundle(graph, record)).toBeUndefined();
    writeFileSync(posePath, '{"pose":1}\n');
    // A 4K skin pack is written whole or the person is not playable yet.
    const pack = join(runDir, "pack");
    mkdirSync(pack);
    graph.nodes.push(node("skin_high", [{ name: "pack", kind: "dir", path: pack, resolvedPath: pack, exists: true }]));
    for (const file of ["manifest.json", "albedo.webp", "normal.png"]) writeFileSync(join(pack, file), file);
    expect(await writeBundle(graph, record)).toBeUndefined();
    writeFileSync(join(pack, "roughness.png"), "roughness.png");
    const bundlePath = await writeBundle(graph, record);
    expect(bundlePath).toBe(join(runDir, "bundle-v1.json"));
    const bundle = JSON.parse(readFileSync(bundlePath as string, "utf8")) as {
      actors: Array<{ actorId: string; restingPose?: string; skinHigh?: Record<string, string>; hashes: Record<string, string> }>;
    };
    expect(bundle.actors[0]?.restingPose).toBe(posePath);
    expect(bundle.actors[0]?.skinHigh).toEqual({
      manifest: join(pack, "manifest.json"),
      albedo: join(pack, "albedo.webp"),
      normal: join(pack, "normal.png"),
      roughness: join(pack, "roughness.png"),
    });
    expect(bundle.actors[0]?.hashes[join(pack, "normal.png")]).toBe(createHash("sha256").update("normal.png").digest("hex"));
    expect(bundle.actors[0]?.hashes[posePath]).toBe(createHash("sha256").update('{"pose":1}\n').digest("hex"));
  });
});
