/**
 * F2: the AI recipe draft — facts sent to the model, the closed output
 * contract, recording in factoryRecipe, and the HTTP draft route.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { compileRecipeGraph } from "./compile.js";
import {
  applyDraftPicks,
  buildDraftCandidates,
  buildDraftFacts,
  buildOpenItems,
  createOpenAiDraftClient,
  DRAFT_REFUSAL_MESSAGE,
  DRAFT_SYSTEM_PROMPT,
  draftProvidersFromEnv,
  performRecipeDraft,
  validateDraftAnswer,
  type DraftCompleteFn,
} from "./draft.js";
import { scenarioIdentityOf } from "./factory-recipe.js";
import { createRecipeServer } from "./server.js";
import type { RecipeGraph, RecipeNode, RecipeParamView } from "./types.js";

const PATIENT = "patient_draft_v1";
const NURSE = "nurse_draft_v1";

function scenario(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    scenarioId: "draft_case_v1",
    version: 1,
    title: "Draft case SENTINELTITLE",
    status: "draft",
    review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
    clinicalObjectives: ["Assess the patient SENTINELOBJECTIVE"],
    actors: [
      {
        actorId: PATIENT,
        role: "patient",
        displayName: "Sentinel Name SENTINELNAME",
        demeanor: "SENTINELDEMEANOR",
        openingUtterance: "SENTINELOPENING spoken words",
        hiddenFacts: ["SENTINELHIDDEN fact"],
        phenotype: { age: 41, gender_presentation: "adult_female", skin_tone: "warm_light" },
      },
      {
        actorId: NURSE,
        role: "nurse",
        displayName: "Nurse Sentinel SENTINELNURSE",
        phenotype: { age: 35, gender_presentation: "adult_male", eye_color: "blue", hair_color: "black" },
      },
    ],
    requiredTraceTags: ["encounter_opening"],
    eventSchedule: [],
    reviewRubric: [{ rubricId: "encounter_opening", label: "Opening", requiredTraceTags: ["encounter_opening"] }],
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
    environment: { environmentId: "ob_triage_room_v1", name: "OB triage", description: "Room" },
    equipment: [],
    clinical: { chiefComplaint: "SENTINELCLINICAL" },
    ...over,
  };
}

function param(over: Partial<RecipeParamView> & { dest: string }): RecipeParamView {
  return {
    flags: [`--${over.dest}`],
    positional: false,
    type: "string",
    required: false,
    default: null,
    choices: null,
    nargs: null,
    repeatable: false,
    help: null,
    source: { from: "param" },
    value: null,
    origin: "default",
    editable: true,
    ...over,
  } as RecipeParamView;
}

function node(over: Partial<RecipeNode> & { nodeId: string; stepId: string; params: RecipeParamView[] }): RecipeNode {
  return {
    title: over.stepId,
    family: "actor",
    tool: "test-tool",
    toolSha256: "test",
    runKind: "python",
    outputs: [],
    command: [],
    state: { kind: "missing", reason: "test", commandHash: "" },
    ...over,
  } as RecipeNode;
}

function graphFor(s: Record<string, unknown>): RecipeGraph {
  const picks = ((s["factoryRecipe"] as { picks?: Array<Record<string, unknown>> } | undefined)?.picks ?? []);
  const pickFor = (targetId: string, stepId: string, p: string) =>
    picks.find((candidate) => candidate["targetId"] === targetId && candidate["stepId"] === stepId && candidate["param"] === p);
  const actorNode = (actorId: string, stepId: string, params: RecipeParamView[]): RecipeNode => {
    for (const p of params) {
      const found = pickFor(actorId, stepId, p.dest);
      if (found !== undefined) {
        p.origin = "override";
        p.value = found["value"];
        p.pick = { targetId: actorId, stepId, param: p.dest, source: found["source"] as "ai", kept: found["kept"] as boolean };
      }
    }
    return node({ nodeId: `${actorId}__${stepId}`, stepId, actorId, params });
  };
  const roomSeed = param({ dest: "seed", type: "number", value: 27 });
  const roomPick = pickFor("room", "room_chain", "seed");
  if (roomPick !== undefined) {
    roomSeed.origin = "override";
    roomSeed.value = roomPick["value"];
    roomSeed.pick = { targetId: "room", stepId: "room_chain", param: "seed", source: roomPick["source"] as "ai", kept: roomPick["kept"] as boolean };
  }
  return {
    schema: "openclinxr.recipe-graph.v1",
    scenarioId: "draft_case_v1",
    runDir: "/tmp/draft-test-runs",
    nodes: [
      actorNode(PATIENT, "eye_texture", [param({ dest: "colour", choices: ["brown", "green", "blue"], value: "brown", origin: "bind" })]),
      actorNode(PATIENT, "strand_hair", [
        param({ dest: "colour", choices: ["dark brown", "black"], value: "dark brown", origin: "bind" }),
        param({ dest: "style-id", choices: ["straight-shoulder-side-part", "straight-long-centre-part"], value: null, origin: "default" }),
        param({ dest: "groom", type: "path", choices: ["/some/groom/ob2"], value: "/some/groom/ob2", origin: "bind" }),
      ]),
      actorNode(PATIENT, "mpfb_bake", [
        param({ dest: "hair_style", choices: ["toigo_blunt_bob", "mhair02"], value: "toigo_blunt_bob", origin: "table" }),
        param({ dest: "age", type: "number", value: 41, origin: "case", source: { from: "case", pointer: "/phenotype/age" } }),
        param({ dest: "skin_tone", choices: ["warm_light", "deep_warm"], value: "warm_light", origin: "case", casePointer: "/phenotype/skin_tone" }),
        param({ dest: "build", choices: ["slender", "average", "athletic", "heavy"], value: null, origin: "default" }),
        param({ dest: "upper_mhclo", choices: ["Scrub_Shirt", "toigo_basic_tucked_t-shirt", "crudegown", "elvs_crude_t-shirt_male"], value: null, origin: "default" }),
        param({ dest: "lower_mhclo", choices: ["Scrub_Pants", "cargo_pants", "punkduck_female_tight_jeans", "punkduck_male_classic_jeans"], value: "/some/pants.mhclo", origin: "recorded" }),
        param({ dest: "shoe_mhclo", choices: ["toigo_mj_cloth_shoes", "culturalibre_male_boots"], value: "toigo_mj_cloth_shoes", origin: "table" }),
      ]),
      actorNode(NURSE, "mpfb_bake", [
        param({ dest: "skin_tone", choices: ["warm_light", "deep_warm"], value: null, origin: "case" }),
        param({ dest: "build", choices: ["slender", "average", "athletic", "heavy"], value: null, origin: "default" }),
        param({ dest: "upper_mhclo", choices: ["Scrub_Shirt", "toigo_basic_tucked_t-shirt"], value: null, origin: "default" }),
        param({ dest: "lower_mhclo", choices: ["Scrub_Pants", "cargo_pants"], value: null, origin: "default" }),
        param({ dest: "shoe_mhclo", choices: ["toigo_mj_cloth_shoes", "culturalibre_male_boots"], value: null, origin: "default" }),
      ]),
      actorNode(NURSE, "eye_texture", [param({ dest: "colour", choices: ["brown", "green", "blue"], value: "blue", origin: "case", casePointer: "/phenotype/eye_color" })]),
      actorNode(NURSE, "strand_hair", [param({ dest: "colour", choices: ["#111111", "#5a4233"], value: "#111111", origin: "bind" })]),
      node({
        nodeId: "room__room_chain",
        stepId: "room_chain",
        family: "room",
        params: [
          roomSeed,
          param({ dest: "lightingMood", choices: ["ed_exam_bright", "clinic_day", "evening_calm"], value: "clinic_day", origin: "default" }),
          param({ dest: "finishPreset", choices: ["peds_calm", "clinic_day", "evening_calm", "ward_photo"], value: "peds_calm", origin: "default" }),
        ],
      }),
    ],
    edges: [],
  };
}

describe("draft facts (F2-1)", () => {
  it("carries only the allowed facts, never name, hidden facts, opening words or clinical text", () => {
    const facts = buildDraftFacts(scenario());
    const text = JSON.stringify(facts);
    for (const sentinel of ["SENTINELNAME", "SENTINELNURSE", "SENTINELHIDDEN", "SENTINELOPENING", "SENTINELCLINICAL", "SENTINELDEMEANOR"]) {
      expect(text, sentinel).not.toContain(sentinel);
    }
    expect(facts.title).toContain("SENTINELTITLE");
    expect(facts.learningObjectives).toEqual(["Assess the patient SENTINELOBJECTIVE"]);
    expect(facts.roomType).toBe("ob_triage_room_v1");
    const patient = facts.actors[0] as Record<string, unknown>;
    expect(patient).toMatchObject({ targetId: PATIENT, role: "patient", age: 41, sex: "female", skinTone: "warm_light" });
    expect(Object.keys(patient).sort()).toEqual(["age", "role", "sex", "skinTone", "targetId"]);
    const nurse = facts.actors[1] as Record<string, unknown>;
    expect(nurse).toMatchObject({ sex: "male", hairColor: "black" });
    expect(nurse).not.toHaveProperty("eyeColor");
  });

  it("the actual request body carries the facts and closed schema, and no sentinel secret", async () => {
    const s = scenario();
    const graph = graphFor(s);
    const candidates = buildDraftCandidates(s, graph);
    let seenBody = "";
    let seenAuth = "";
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      seenBody = String(init?.body ?? "");
      seenAuth = String((init?.headers as Record<string, string>)["Authorization"] ?? "");
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ picks: [] }) } }] }),
      } as Response;
    }) as typeof fetch;
    const client = createOpenAiDraftClient({
      providers: [{ providerId: "test", baseUrl: "http://model.test/v1", model: "test-model", apiKey: "SECRETKEY123" }],
      fetchImpl,
    });
    const answer = await client.complete({ facts: buildDraftFacts(s), candidates, schema: client.schemaFor(candidates) });
    expect(answer).toEqual({ answer: { picks: [] }, modelUsed: "test-model" });
    expect(seenAuth).toBe("Bearer SECRETKEY123");
    expect(seenBody).not.toContain("SECRETKEY123");
    for (const sentinel of ["SENTINELNAME", "SENTINELHIDDEN", "SENTINELOPENING", "SENTINELCLINICAL", "SENTINELDEMEANOR"]) {
      expect(seenBody, sentinel).not.toContain(sentinel);
    }
    expect(seenBody).toContain("warm_light");
    expect(seenBody).toContain("straight-shoulder-side-part");
    const body = JSON.parse(seenBody) as Record<string, unknown>;
    expect(body["model"]).toBe("test-model");
    expect(JSON.stringify(body)).toContain("additionalProperties");
  });
});

describe("draft candidates and answer contract (F2-2, F2-3)", () => {
  it("candidates are only missing, unkept allow-listed looks", () => {
    const s = scenario();
    const candidates = buildDraftCandidates(s, graphFor(s));
    const keys = candidates.map((c) => `${c.targetId}/${c.stepId}/${c.param}`);
    expect(keys).toContain(`${PATIENT}/eye_texture/colour`);
    expect(keys).toContain(`${PATIENT}/strand_hair/colour`);
    // G1: hair style is the strand station's menu pick, never the old
    // MakeHuman bake list on mpfb_bake.
    expect(keys).toContain(`${PATIENT}/strand_hair/style-id`);
    expect(keys).not.toContain(`${PATIENT}/mpfb_bake/hair_style`);
    expect(keys).toContain("room/room_chain/seed");
    // Nurse eye colour is held by her case; patient age is never a candidate.
    expect(keys).not.toContain(`${NURSE}/eye_texture/colour`);
    expect(keys.some((key) => key.includes("age"))).toBe(false);
    expect(keys.some((key) => key.includes("groom"))).toBe(false);
  });

  it("F2b: candidates cover skin tone, build, clothes, mood and finish when missing, filtered by role/sex/licence", () => {
    const s = scenario();
    const deps = {
      garmentPathForToken: (token: string) => `/cache/garments/${token}.mhclo`,
      garmentLicencePermitted: (path: string) => !path.includes("cargo_pants"),
    };
    const candidates = buildDraftCandidates(s, graphFor(s), deps);
    const byKey = new Map(candidates.map((c) => [`${c.targetId}/${c.stepId}/${c.param}`, c]));
    // Nurse has no skin tone or build in her case; patient build is missing too.
    expect(byKey.get(`${NURSE}/mpfb_bake/skin_tone`)?.choices).toContain("deep_warm");
    expect(byKey.has(`${PATIENT}/mpfb_bake/skin_tone`)).toBe(false);
    expect(byKey.get(`${PATIENT}/mpfb_bake/build`)?.choices).toEqual(["slender", "average", "athletic", "heavy"]);
    // Patient (female): everyday top or gown, trousers/dress, shoes — no scrubs, no male garments, no licence-refused cargo pants.
    // J1-1/3 + K4: only "pass" rows of the garment table's fifth field are
    // offered (tucked tee passes; boots/cargo fail and never are; flats
    // fail the K4 owner grade and never are; cloth shoes pass with the
    // foot in the shoe and are the offered shoe).
    expect(byKey.get(`${PATIENT}/mpfb_bake/upper_mhclo`)?.choices).toEqual(["toigo_basic_tucked_t-shirt", "crudegown"]);
    expect(byKey.get(`${PATIENT}/mpfb_bake/lower_mhclo`)?.choices).toEqual(["punkduck_female_tight_jeans"]);
    expect(byKey.get(`${PATIENT}/mpfb_bake/shoe_mhclo`)?.choices).toEqual(["toigo_mj_cloth_shoes"]);
    // Nurse (male staff): scrubs only; boots still fail shoe clearance,
    // cloth shoes pass and are offered.
    expect(byKey.get(`${NURSE}/mpfb_bake/upper_mhclo`)?.choices).toEqual(["Scrub_Shirt"]);
    expect(byKey.get(`${NURSE}/mpfb_bake/lower_mhclo`)?.choices).toEqual(["Scrub_Pants"]);
    expect(byKey.get(`${NURSE}/mpfb_bake/shoe_mhclo`)?.choices).toEqual(["toigo_mj_cloth_shoes"]);
    // Room light mood and decorative finish.
    expect(byKey.get("room/room_chain/lightingMood")?.choices).toContain("evening_calm");
    expect(byKey.get("room/room_chain/finishPreset")?.choices).toContain("ward_photo");
  });

  it("K4: the AI draft cannot pick the hospital gown for a seated patient, and can for a lying one", () => {
    const deps = {
      garmentPathForToken: (token: string) => `/cache/garments/${token}.mhclo`,
      garmentLicencePermitted: () => true,
    };
    const withGownChoice = (supportSurface: string) => {
      const s = scenario();
      const actors = s["actors"] as Array<Record<string, unknown>>;
      (actors[0] as Record<string, unknown>)["placement"] = { supportSurface };
      const graph = graphFor(s);
      const upper = graph.nodes.find((n) => n.actorId === PATIENT && n.stepId === "mpfb_bake")!
        .params.find((p) => p.dest === "upper_mhclo")!;
      upper.choices = [...(upper.choices ?? []), "hospital_gown"];
      return { s, graph };
    };
    // Seated on a chair: gown never a candidate, and a model answer
    // naming it is refused whole.
    const seatedCase = withGownChoice("chair");
    const seatedCands = buildDraftCandidates(seatedCase.s, seatedCase.graph, deps);
    const seatedUpper = seatedCands.find((c) => c.targetId === PATIENT && c.param === "upper_mhclo")!;
    expect(seatedUpper.choices).not.toContain("hospital_gown");
    expect(() => validateDraftAnswer(
      { picks: [{ targetId: PATIENT, stepId: "mpfb_bake", param: "upper_mhclo", value: "hospital_gown" }] },
      seatedCands,
    )).toThrow(/outside the choices/);
    // Lying on a stretcher: gown is a candidate the draft may pick.
    const lyingCase = withGownChoice("stretcher");
    const lyingCands = buildDraftCandidates(lyingCase.s, lyingCase.graph, deps);
    const lyingUpper = lyingCands.find((c) => c.targetId === PATIENT && c.param === "upper_mhclo")!;
    expect(lyingUpper.choices).toContain("hospital_gown");
  });

  it("CH6: the draft chooses clothes when the case holds only words the recipe cannot use, and none under a gown", () => {
    const garmentsOffered = (garmentLayers: string[]) => {
      const s = scenario();
      ((s["actors"] as Array<{ phenotype: Record<string, unknown> }>)[0]!).phenotype["garmentLayers"] = garmentLayers;
      return buildDraftCandidates(s, graphFor(s), {
        garmentPathForToken: (token: string) => `/cache/garments/${token}.mhclo`,
        garmentLicencePermitted: () => true,
      })
        .filter((c) => c.targetId === PATIENT && c.param.endsWith("_mhclo"))
        .map((c) => c.param)
        .sort();
    };
    // What the new-case form writes for "casual".
    expect(garmentsOffered(["casual_top", "open_cardigan"])).toEqual(["lower_mhclo", "shoe_mhclo", "upper_mhclo"]);
    expect(garmentsOffered(["hospital_gown"])).toEqual(["shoe_mhclo"]);
  });

  it("F2b: the model instruction forbids deriving skin tone, build or hair from illness or role", () => {
    expect(DRAFT_SYSTEM_PROMPT).toMatch(/do not derive skin tone, build/i);
    expect(DRAFT_SYSTEM_PROMPT).toMatch(/from the illness/i);
    expect(DRAFT_SYSTEM_PROMPT).toMatch(/vary them by the seed/i);
  });

  it("F2b-6: no second recipe-draft key or base URL override — gateway env only", () => {
    expect(
      draftProvidersFromEnv({
        OPENCLINXR_RECIPE_DRAFT_API_KEY: "second-key",
        OPENCLINXR_RECIPE_DRAFT_BASE_URL: "http://localhost:9999/v1",
      }),
    ).toEqual([]);
    const providers = draftProvidersFromEnv({ OPENROUTER_API_KEY: "gateway-key" });
    expect(providers).toHaveLength(1);
    expect(providers[0]).toMatchObject({ baseUrl: "https://openrouter.ai/api/v1", apiKey: "gateway-key" });
  });

  it("refuses the whole answer for age, a path, an unknown key, a bad choice, a filled param or a duplicate", () => {
    const s = scenario();
    const candidates = buildDraftCandidates(s, graphFor(s));
    const badAnswers: Array<[string, unknown]> = [
      ["age", { picks: [{ targetId: PATIENT, stepId: "mpfb_bake", param: "age", value: 99 }] }],
      ["path groom", { picks: [{ targetId: PATIENT, stepId: "strand_hair", param: "groom", value: "/etc/passwd" }] }],
      ["unknown key", { picks: [], extra: true }],
      ["unknown pick key", { picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green", path: "/x" }] }],
      ["outside choices", { picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "purple" }] }],
      ["filled nurse eye", { picks: [{ targetId: NURSE, stepId: "eye_texture", param: "colour", value: "green" }] }],
      ["unknown target", { picks: [{ targetId: "nobody_v1", stepId: "eye_texture", param: "colour", value: "green" }] }],
      [
        "duplicate",
        {
          picks: [
            { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" },
            { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "blue" },
          ],
        },
      ],
      ["seed far out of bounds", { picks: [{ targetId: "room", stepId: "room_chain", param: "seed", value: 999999999 }] }],
    ];
    for (const [label, answer] of badAnswers) {
      expect(() => validateDraftAnswer(answer, candidates), label).toThrow();
    }
  });

  it("accepts a valid answer exactly as given", () => {
    const s = scenario();
    const candidates = buildDraftCandidates(s, graphFor(s));
    const picks = validateDraftAnswer(
      {
        picks: [
          { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" },
          { targetId: "room", stepId: "room_chain", param: "seed", value: 4242 },
        ],
      },
      candidates,
    );
    expect(picks).toEqual([
      { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" },
      { targetId: "room", stepId: "room_chain", param: "seed", value: 4242 },
    ]);
  });
});

describe("F2c-3 licence bar for draft garments (real header strings)", () => {
  // Each token maps to a temp .mhclo carrying exactly this header line; the
  // temp path names no catalogue pack, so the file-side verdict decides.
  const HEADERS: Array<{ header: string; allowed: boolean }> = [
    { header: "# license CC0", allowed: true },
    { header: "# license CC-0", allowed: true },
    { header: "# license: CC-BY", allowed: true },
    { header: "# license CC BY 4.0", allowed: true },
    { header: "# license CC-BY 3.0", allowed: true },
    { header: "# license CC_by", allowed: true },
    { header: "# license MIT", allowed: true },
    { header: "# license public domain", allowed: true },
    { header: "# Cortu Johnstone - CC0", allowed: true },
    { header: "# license CC-BY-SA", allowed: false },
    { header: "# license CC-BY-SA 4.0", allowed: false },
    { header: "# license CC-BY-NC", allowed: false },
    { header: "# license CC BY-NC-SA 4.0", allowed: false },
    { header: "# license CC-BY-ND 4.0", allowed: false },
    { header: "# license AGPL3", allowed: false },
    { header: "# license GPLv3", allowed: false },
    { header: "# license Apache-2.0", allowed: false },
    { header: "# license All rights reserved", allowed: false },
    { header: "# no licence line at all", allowed: false },
  ];

  it.each(HEADERS)("$header -> allowed=$allowed", ({ header, allowed }) => {
    const dir = mkdtempSync(join(tmpdir(), "rg-f2c-licence-"));
    const file = join(dir, "toigo_basic_tucked_t-shirt.mhclo");
    writeFileSync(file, `${header}\nname toigo_basic_tucked_t-shirt\n`);
    const s = scenario();
    const candidates = buildDraftCandidates(s, graphFor(s), {
      garmentPathForToken: (token) => (token === "toigo_basic_tucked_t-shirt" ? file : undefined),
      // Isolate the licence bar: fit status is the garment table's job.
      garmentOfferable: () => true,
    });
    const upper = candidates.find((c) => c.targetId === PATIENT && c.param === "upper_mhclo");
    if (allowed) {
      expect(upper?.choices).toContain("toigo_basic_tucked_t-shirt");
    } else {
      expect(upper, header).toBeUndefined();
    }
  });
});

describe("F2c-1 open items: one server rule for draft, button and words", () => {
  const garmentDeps = {
    garmentPathForToken: (token: string) => `/cache/garments/${token}.mhclo`,
    garmentLicencePermitted: () => true,
  };

  it("CH2: a child actor is offered only child-marked garments covering the child's age and tested on the child's sex", () => {
    const s = scenario();
    const actors = s["actors"] as Array<Record<string, unknown>>;
    ((actors[0] as Record<string, unknown>)["phenotype"] as Record<string, unknown>)["age"] = 9;
    const graph = graphFor(s);
    // Offer straight-leg jeans in the graph too: CH2b removed tight jeans
    // from the children's list; classic jeans are tested on girls too.
    const lowerParam = graph.nodes.find((n) => n.actorId === PATIENT && n.stepId === "mpfb_bake")!
      .params.find((p) => p.dest === "lower_mhclo")!;
    lowerParam.choices = [...(lowerParam.choices ?? []), "elvs_jeans_straight_leg"];
    const result = buildOpenItems(s, graph, garmentDeps);
    const openKeys = result.open.map((c) => `${c.targetId}/${c.stepId}/${c.param}`);
    const upper = result.open.find((c) => c.targetId === PATIENT && c.param === "upper_mhclo");
    const lower = result.open.find((c) => c.targetId === PATIENT && c.param === "lower_mhclo");
    const shoe = result.open.find((c) => c.targetId === PATIENT && c.param === "shoe_mhclo");
    // Marked + in range + tested on her sex: tucked tee, classic and
    // straight-leg jeans (graph order), cloth shoes.
    expect(upper?.choices).toEqual(["toigo_basic_tucked_t-shirt"]);
    expect(lower?.choices).toEqual(["punkduck_male_classic_jeans", "elvs_jeans_straight_leg"]);
    expect(shoe?.choices).toEqual(["toigo_mj_cloth_shoes"]);
    // Non-garment looks for the same child are still open.
    expect(openKeys).toContain(`${PATIENT}/eye_texture/colour`);
  });

  it("CH2: a child aged 5 (below every marked range) gets no garment candidates", () => {
    const s = scenario();
    const actors = s["actors"] as Array<Record<string, unknown>>;
    ((actors[0] as Record<string, unknown>)["phenotype"] as Record<string, unknown>)["age"] = 5;
    const result = buildOpenItems(s, graphFor(s), garmentDeps);
    const openKeys = result.open.map((c) => `${c.targetId}/${c.stepId}/${c.param}`);
    const nothingKeys = result.nothingToChoose.map((c) => `${c.targetId}/${c.stepId}/${c.param}`);
    for (const garmentDest of ["upper_mhclo", "lower_mhclo", "shoe_mhclo"]) {
      expect(openKeys, garmentDest).not.toContain(`${PATIENT}/mpfb_bake/${garmentDest}`);
      expect(nothingKeys, garmentDest).toContain(`${PATIENT}/mpfb_bake/${garmentDest}`);
    }
    // Non-garment looks for the same child are still open.
    expect(openKeys).toContain(`${PATIENT}/eye_texture/colour`);
  });

  it("a room seed the case holds is neither open nor nothing-to-choose", () => {
    const s = scenario({ environment: { environmentId: "ob_triage_room_v1", name: "OB", description: "Room", seed: 42 } });
    const result = buildOpenItems(s, graphFor(s), garmentDeps);
    expect(result.open.map((c) => `${c.targetId}/${c.stepId}/${c.param}`)).not.toContain("room/room_chain/seed");
    expect(result.nothingToChoose.map((c) => `${c.targetId}/${c.stepId}/${c.param}`)).not.toContain("room/room_chain/seed");
  });

  it("an actor with no bake node has no build candidate, so build never blocks the button", () => {
    const s = scenario();
    const graph = graphFor(s);
    graph.nodes = graph.nodes.filter((n) => !(n.actorId === PATIENT && n.stepId === "mpfb_bake"));
    const result = buildOpenItems(s, graph, garmentDeps);
    expect(result.open.map((c) => `${c.targetId}/${c.stepId}/${c.param}`)).not.toContain(`${PATIENT}/mpfb_bake/build`);
    expect(result.open.map((c) => `${c.targetId}/${c.stepId}/${c.param}`)).not.toContain(`${PATIENT}/mpfb_bake/skin_tone`);
  });

  it("a param with no choices in the graph is nothing-to-choose, not open", () => {
    const s = scenario();
    const graph = graphFor(s);
    const eye = graph.nodes.find((n) => n.actorId === PATIENT && n.stepId === "eye_texture")!;
    eye.params.find((p) => p.dest === "colour")!.choices = null;
    const result = buildOpenItems(s, graph, garmentDeps);
    expect(result.open.map((c) => `${c.targetId}/${c.stepId}/${c.param}`)).not.toContain(`${PATIENT}/eye_texture/colour`);
    expect(result.nothingToChoose.map((c) => `${c.targetId}/${c.stepId}/${c.param}`)).toContain(`${PATIENT}/eye_texture/colour`);
  });
});

describe("applying a draft (F2-4)", () => {
  it("records source ai picks and one draft record; a second run never changes kept or person picks", async () => {
    const s = scenario({
      factoryRecipe: {
        version: 1,
        picks: [{ targetId: PATIENT, stepId: "strand_hair", param: "colour", value: "#111111", source: "person", kept: true }],
      },
    });
    const valid: DraftCompleteFn = async () => ({
      picks: [
        { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" },
        { targetId: PATIENT, stepId: "strand_hair", param: "colour", value: "#5a4233" },
      ],
    });
    // The strand pick above is already filled by the person, so this answer must be refused whole.
    await expect(performRecipeDraft({ scenario: s, graph: graphFor(s), complete: valid, model: "test-model" })).rejects.toThrow(DRAFT_REFUSAL_MESSAGE);

    const good: DraftCompleteFn = async () => ({ picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" }] });
    const result = await performRecipeDraft({ scenario: s, graph: graphFor(s), complete: good, model: "test-model" });
    expect(result.applied).toBe(1);
    const recipe = result.scenario["factoryRecipe"] as { picks: Array<Record<string, unknown>>; drafts: Array<Record<string, unknown>> };
    expect(recipe.picks).toEqual([
      { targetId: PATIENT, stepId: "strand_hair", param: "colour", value: "#111111", source: "person", kept: true },
      { targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green", source: "ai", kept: false },
    ]);
    expect(recipe.drafts).toHaveLength(1);
    expect(recipe.drafts[0]).toMatchObject({
      model: "test-model",
      templateVersion: "recipe-draft-v1",
      picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" }],
    });
    expect(String(recipe.drafts[0]?.["seed"])).toMatch(/^[0-9a-f]+$/);
    expect(String(recipe.drafts[0]?.["inputIdentity"])).toMatch(/^[0-9a-f]{64}$/);
    expect(String(recipe.drafts[0]?.["catalogIdentity"])).toMatch(/^[0-9a-f]{64}$/);

    // Second run: eye is filled now, a model answer naming it is refused and nothing moves.
    const again = async () => ({ picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "blue" }] });
    await expect(
      performRecipeDraft({ scenario: result.scenario, graph: graphFor(result.scenario), complete: again, model: "test-model" }),
    ).rejects.toThrow(DRAFT_REFUSAL_MESSAGE);
    const after = result.scenario["factoryRecipe"] as { picks: Array<Record<string, unknown>> };
    expect(after.picks[1]).toMatchObject({ value: "green", source: "ai" });
    expect(after.picks[0]).toMatchObject({ value: "#111111", source: "person", kept: true });
  });

  it("the draft record names the provider that actually answered, not the configured first (F2-4)", async () => {
    const s = scenario();
    const wrapped: DraftCompleteFn = async () => ({
      answer: { picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" }] },
      modelUsed: "fallback-model",
    });
    const result = await performRecipeDraft({ scenario: s, graph: graphFor(s), complete: wrapped, model: "first-configured-model" });
    expect(result.record?.model).toBe("fallback-model");
  });

  it("replaying the saved case needs no model: compile resolves the ai picks (F2-4)", { timeout: 60000 }, async () => {
    const s = scenario();
    const applied = applyDraftPicks(s, [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" }], {
      seed: "abc123",
      model: "test-model",
      templateVersion: "recipe-draft-v1",
      inputIdentity: "i",
      catalogIdentity: "c",
      picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" }],
    });
    const graph = await compileRecipeGraph("draft_case_v1", { runDir: mkdtempSync(join(tmpdir(), "rg-f2-replay-")), scenario: applied });
    const eye = graph.nodes.find((n) => n.actorId === PATIENT && n.stepId === "eye_texture")!;
    const colour = eye.params.find((p) => p.dest === "colour")!;
    expect(colour.value).toBe("green");
    expect(colour.pick).toMatchObject({ source: "ai", kept: false });
  });
});

describe("draft route (F2-5)", () => {
  function routeFixture(complete?: DraftCompleteFn) {
    const tmp = mkdtempSync(join(tmpdir(), "rg-f2-route-"));
    const initial = scenario();
    const store = new Map<string, Record<string, unknown>>();
    const put = (sc: Record<string, unknown>) => store.set(`${sc["scenarioId"]}:${sc["version"]}`, JSON.parse(JSON.stringify(sc)) as Record<string, unknown>);
    put(initial);
    const latest = () => [...store.values()][0] as Record<string, unknown>;
    const handler = createRecipeServer({
      compile: async (id: string, sc?: Record<string, unknown>) => {
        if (sc === undefined) throw new Error(`unknown scenario ${id}`);
        return graphFor(sc);
      },
      scenarioFile: () => join(tmp, "unused.ts"),
      overridesFile: (id: string) => join(tmp, `${id}.recipe.json`),
      listScenarios: async () => [],
      repoRoot: tmp,
      savedCase: {
        load: async () => JSON.parse(JSON.stringify(latest())) as Record<string, unknown>,
        save: async (sc: Record<string, unknown>) => {
          put(sc);
          return { scenarioId: sc["scenarioId"] as string, version: sc["version"] as number };
        },
      },
      ...(complete === undefined ? {} : { recipeDraft: { configured: true, model: "test-model", complete } }),
    });
    return { handler, latest, identity: scenarioIdentityOf(initial) };
  }

  it("without a model the status says not set up and the rest still works", async () => {
    const { handler } = routeFixture();
    const status = await handler(new Request("http://x/api/recipe/draft_case_v1/draft"));
    expect(status.status).toBe(200);
    const statusBody = (await status.json()) as { configured: boolean; open: unknown[] };
    expect(statusBody.configured).toBe(false);
    // F2c-1: the status also returns the open items from the same rule.
    expect(statusBody.open.map((c) => `${(c as { targetId: string }).targetId}/${(c as { stepId: string }).stepId}/${(c as { param: string }).param}`)).toContain(
      `${PATIENT}/eye_texture/colour`,
    );
    const graph = await handler(new Request("http://x/api/recipe/draft_case_v1/graph"));
    expect(graph.status).toBe(200);
  });

  it("F2c-1: GET draft returns the same open items the draft would fill", async () => {
    const complete: DraftCompleteFn = async () => ({ picks: [] });
    const { handler } = routeFixture(complete);
    const res = await handler(new Request("http://x/api/recipe/draft_case_v1/draft"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      configured: boolean;
      open: Array<{ targetId: string; stepId: string; param: string }>;
      nothingToChoose: Array<{ targetId: string; stepId: string; param: string }>;
    };
    expect(body.configured).toBe(true);
    const keys = body.open.map((c) => `${c.targetId}/${c.stepId}/${c.param}`);
    expect(keys).toContain(`${PATIENT}/eye_texture/colour`);
    expect(keys).toContain("room/room_chain/seed");
    expect(keys).not.toContain(`${NURSE}/eye_texture/colour`);
    expect(Array.isArray(body.nothingToChoose)).toBe(true);
  });

  it("POST applies ai picks with baseIdentity; without it, refused", async () => {
    const complete: DraftCompleteFn = async () => ({ picks: [{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green" }] });
    const { handler, latest, identity } = routeFixture(complete);
    const missing = await handler(new Request("http://x/api/recipe/draft_case_v1/draft", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) }));
    expect(missing.status).toBe(409);
    const res = await handler(
      new Request("http://x/api/recipe/draft_case_v1/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseIdentity: identity }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { applied: number; graph: RecipeGraph };
    expect(body.applied).toBe(1);
    const picks = (latest()["factoryRecipe"] as { picks: Array<Record<string, unknown>> }).picks;
    expect(picks).toEqual([{ targetId: PATIENT, stepId: "eye_texture", param: "colour", value: "green", source: "ai", kept: false }]);
  });

  it("a fake answer trying to set age and a path is refused whole, with the plain message, twice asked", async () => {
    const complete = vi.fn<DraftCompleteFn>(async () => ({
      picks: [
        { targetId: PATIENT, stepId: "mpfb_bake", param: "age", value: 99 },
        { targetId: PATIENT, stepId: "strand_hair", param: "groom", value: "/etc/passwd" },
      ],
    }));
    const { handler, latest, identity } = routeFixture(complete);
    const res = await handler(
      new Request("http://x/api/recipe/draft_case_v1/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseIdentity: identity }),
      }),
    );
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe(DRAFT_REFUSAL_MESSAGE);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(latest()["factoryRecipe"]).toBeUndefined();
  });
});
