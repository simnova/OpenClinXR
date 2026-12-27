/**
 * CH1 in the recipe tool: build blocks before any heavy step and the AI
 * first draft's result is not saved while a child rule is broken; the
 * garment table marks no adult library garment as a child's garment.
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as draftModule from "./draft.js";
import { scenarioIdentityOf } from "./factory-recipe.js";
import { garmentChildOfferable, garmentRowForToken, garmentTable } from "./garment-table.js";
import { writeBundle } from "./run-nodes.js";
import { createRecipeServer } from "./server.js";
import type { RecipeGraph, RecipeNode, RecipeParamView } from "./types.js";

const CHILD_ID = "peds_recipe_child_v1";
const PATIENT = "patient_wren_v1";

/** Schema-valid child case that breaks CH1.R3 (no clothes recorded). */
function childScenario() {
  return {
    scenarioId: CHILD_ID,
    version: 1,
    title: "Child with wheeze",
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    clinicalObjectives: [
      "Explain the exam to the child in simple words before each step",
      "Ask the child for their agreement before the exam steps",
      "Elicit the history from parent and child",
    ],
    actors: [
      {
        actorId: PATIENT,
        role: "patient",
        displayName: "Wren",
        communicationProfile: {
          styleFamily: "satir",
          style: "appeaser",
          intensity: 0.5,
          baselineMood: ["frightened"],
          communicativeness: "Answers short concrete questions.",
          topicsToAvoid: ["being_rushed"],
          adverseResponse: "Gives shorter answers.",
          deescalationTriggers: ["simple_next_step"],
          escalationTriggers: ["rapid_questioning"],
          culturalLanguageNotes: ["child-centered language", "plain English", "ask permission before exam steps"],
        },
        phenotype: { age: 8, weight_kg: 26, garmentLayers: [] },
      },
      {
        actorId: "parent_jules_v1",
        role: "family",
        displayName: "Jules",
        phenotype: { age: 36 },
      },
    ],
    requiredTraceTags: ["encounter_opening"],
    eventSchedule: [],
    reviewRubric: [{ rubricId: "opening", label: "Opening", requiredTraceTags: ["encounter_opening"] }],
    governance: {
      scoreUseLabel: "formative_local_only",
      syntheticCaseDisclosure: "Synthetic training case.",
      validationStage: "stage_0_synthetic_draft",
      validationLimitations: ["Draft only."],
      requiredReviewerRoles: ["pediatrician", "clinician"],
      sourceIds: ["src-test"],
      safetyCriticalTraceTags: ["encounter_opening"],
      hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
    },
  };
}

function paramView(over: { dest: string; choices?: unknown[] | null; value?: unknown }): RecipeParamView {
  return {
    dest: over.dest,
    flags: [`--${over.dest}`],
    positional: false,
    type: "string",
    required: false,
    default: null,
    choices: over.choices ?? null,
    nargs: null,
    repeatable: false,
    help: null,
    source: { from: "param" },
    value: over.value ?? null,
    editable: true,
  };
}

function makeHandler(scenario: Record<string, unknown>, tmp: string, drafted?: Record<string, unknown>) {
  const runDir = join(tmp, "run");
  mkdirSync(runDir, { recursive: true });
  const node: RecipeNode = {
    nodeId: "n-eye",
    stepId: "eye_texture",
    title: "Eye texture",
    family: "actor",
    actorId: PATIENT,
    tool: "node",
    toolSha256: "test",
    runKind: "node",
    params: [paramView({ dest: "colour", choices: ["brown", "green"], value: null })],
    outputs: [],
    command: ["node", "-e", "1"],
    state: { kind: "cached", reason: "test", commandHash: "" },
  };
  const graph: RecipeGraph = {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId: CHILD_ID,
    runDir,
    nodes: [node],
    edges: [],
    savedCase: true,
    scenarioVersion: 1,
    scenarioIdentity: scenarioIdentityOf(scenario),
  };
  if (drafted !== undefined) {
    vi.spyOn(draftModule, "performRecipeDraft").mockResolvedValueOnce({
      scenario: drafted,
      record: {},
      applied: 1,
    } as unknown as Awaited<ReturnType<typeof draftModule.performRecipeDraft>>);
  }
  const save = vi.fn(async (next: Record<string, unknown>) => ({
    scenarioId: next["scenarioId"] as string,
    version: next["version"] as number,
  }));
  const handler = createRecipeServer({
    compile: async () => graph,
    scenarioFile: () => join(tmp, "unused.ts"),
    overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
    listScenarios: async () => [],
    repoRoot: tmp,
    savedCase: {
      load: async () => JSON.parse(JSON.stringify(scenario)) as Record<string, unknown>,
      save,
    },
    recipeDraft: {
      configured: true,
      model: "test-model",
      complete: async () => ({
        picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" }],
      }),
    },
  });
  return { handler, save };
}

describe("CH1 recipe build and first draft", () => {
  it("build blocks before any heavy step while a child rule is broken", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-ch1-"));
    const { handler } = makeHandler(childScenario(), tmp);
    const res = await handler(
      new Request(`http://x/api/recipe/${CHILD_ID}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId: "n-eye" }),
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; runId?: string };
    expect(body.error).toContain("[CH1.R3]");
    expect(body.runId).toBeUndefined();
  });

  it("a draft may be saved while the case still has a gap the draft cannot fill", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-ch1-"));
    const scenario = childScenario();
    const { handler, save } = makeHandler(scenario, tmp);
    const res = await handler(
      new Request(`http://x/api/recipe/${CHILD_ID}/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseIdentity: scenarioIdentityOf(scenario) }),
      }),
    );
    expect(await res.clone().text()).not.toContain("CH1.");
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("a draft that adds a child-safety problem is not saved", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "rg-ch1-"));
    const scenario = childScenario();
    const drafted = childScenario();
    (drafted.actors[0] as { phenotype: Record<string, unknown> }).phenotype["garmentLayers"] = ["adult_jeans"];
    const { handler, save } = makeHandler(scenario, tmp, drafted);
    const res = await handler(
      new Request(`http://x/api/recipe/${CHILD_ID}/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseIdentity: scenarioIdentityOf(scenario) }),
      }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("[CH1.R4]");
    expect(save).not.toHaveBeenCalled();
  });

  it("CH2 wardrobe data: garments fitted new to child bodies are marked with range and verdict; adult-only rows are not", () => {
    const rows = [...garmentTable().values()];
    expect(rows.length).toBeGreaterThan(0);
    const marked = rows.filter((row) => row.childGarment).map((row) => row.token).sort();
    // CH2b: punkduck_female_tight_jeans removed by the owner.
    expect(marked).toEqual([
      "elvs_jeans_straight_leg",
      "punkduck_male_classic_jeans",
      "toigo_basic_tucked_t-shirt",
      "toigo_fisherman_sweater",
      "toigo_mj_cloth_shoes",
    ]);
    for (const row of rows.filter((candidate) => candidate.childGarment)) {
      expect(row.childAgeMin, row.token).toBe(6);
      expect(row.childAgeMax, row.token).toBe(18);
      expect(row.childVerdict, row.token).toContain("pass");
      expect(row.childVerdict, row.token).toContain("6, 10 and 15");
      expect(row.offerable, row.token).toBe(true);
      expect(row.childSexes, row.token).toBeDefined();
    }
    // Adult-only rows (pass or fail) carry no child mark.
    for (const token of ["crudegown", "elvs_crude_t-shirt_male", "mindfront_male_trousers_1", "hospital_gown", "cargo_pants", "punkduck_female_tight_jeans"]) {
      expect(garmentRowForToken(token)?.childGarment, token).toBe(false);
    }
    expect(garmentRowForToken("hospital_gown")?.childAgeMin).toBeUndefined();
    // CH2b: the exam-top token maps to the real T-shirt row in the recipe.
    expect(garmentRowForToken("short_sleeve_exam_tshirt")?.token).toBe("toigo_basic_tucked_t-shirt");
    expect(garmentChildOfferable("short_sleeve_exam_tshirt", 8, "female")).toBe(true);
  });

  it("CH2 range filter: marked garments cover 6, 17 and 17.5, not 5 or 18; adult-only garments cover no child age", () => {
    expect(garmentChildOfferable("toigo_basic_tucked_t-shirt", 6)).toBe(true);
    expect(garmentChildOfferable("toigo_basic_tucked_t-shirt", 17)).toBe(true);
    expect(garmentChildOfferable("toigo_basic_tucked_t-shirt", 17.5)).toBe(true);
    expect(garmentChildOfferable("toigo_basic_tucked_t-shirt", 5)).toBe(false);
    expect(garmentChildOfferable("toigo_basic_tucked_t-shirt", 18)).toBe(false);
    expect(garmentChildOfferable("elvs_crude_t-shirt_male", 10)).toBe(false);
    expect(garmentChildOfferable("crudegown", 10)).toBe(false);
    expect(garmentChildOfferable("toigo_mj_cloth_shoes", undefined)).toBe(false);
    // CH2b sex rule: classic jeans tested on boy bodies (CH2) and girl
    // bodies (CH2b rebuild), so both sexes are offered them.
    expect(garmentChildOfferable("punkduck_male_classic_jeans", 10, "male")).toBe(true);
    expect(garmentChildOfferable("punkduck_male_classic_jeans", 10, "female")).toBe(true);
    expect(garmentChildOfferable("punkduck_male_classic_jeans", 10)).toBe(true);
    expect(garmentChildOfferable("elvs_jeans_straight_leg", 10, "female")).toBe(true);
    expect(garmentChildOfferable("punkduck_female_tight_jeans", 10, "female")).toBe(false);
  });

  it("CH2 bundle gate: an actor with an unavailable step (child skin) is never written into a playable bundle", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-ch2-bundle-"));
    const { writeFileSync, existsSync } = await import("node:fs");
    const glb = join(runDir, "person.glb");
    writeFileSync(glb, "glb-bytes");
    const makeNode = (stepId: string, unavailable?: string) => ({
      nodeId: `stem__${stepId}`,
      stepId,
      title: stepId,
      family: "actor" as const,
      actorId: PATIENT,
      stem: "stem",
      tool: "touch",
      toolSha256: "",
      runKind: "node" as const,
      params: [],
      outputs: [{ name: "glb", kind: "glb" as const, path: glb, resolvedPath: glb, exists: true }],
      command: ["node", "-e", ""],
      state: { kind: "cached" as const, reason: "compiled", commandHash: "" },
      ...(unavailable !== undefined ? { unavailable } : {}),
    });
    const record = {
      runId: "run_ch2",
      scenarioId: CHILD_ID,
      runDir,
      order: [] as string[],
      status: "ok" as const,
      nodes: [],
    };
    const withSkinGap = {
      schema: "openclinxr.recipe-graph.v1" as const,
      scenarioId: CHILD_ID,
      runDir,
      savedCase: true,
      scenarioVersion: 1,
      scenarioIdentity: "identity-1",
      nodes: [makeNode("eye_texture"), makeNode("case_skin", "Case skin is not available yet for this child.")],
      edges: [],
    };
    expect(await writeBundle(withSkinGap, record)).toBeUndefined();
    expect(existsSync(join(runDir, "bundle-v1.json"))).toBe(false);
    // Counterweight: the same graph without the skin gap does bundle.
    const complete = { ...withSkinGap, nodes: [makeNode("eye_texture"), makeNode("case_skin")] };
    expect(await writeBundle(complete, record)).toBe(join(runDir, "bundle-v1.json"));
  });
});
