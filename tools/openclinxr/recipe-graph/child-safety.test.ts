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
import { CHILD_MARKED_GARMENT_FILES, garmentTable } from "./garment-table.js";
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

  it("wardrobe data: no GARMENTS_BY_FILE row is marked as a child's garment", () => {
    expect(CHILD_MARKED_GARMENT_FILES.size).toBe(0);
    const rows = [...garmentTable().values()];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.childGarment)).toEqual([]);
  });
});
