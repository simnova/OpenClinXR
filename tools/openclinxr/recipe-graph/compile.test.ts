import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ProductionStationId } from "@openclinxr/factory-station-core/catalog";
import { factoryStationSchemas } from "@openclinxr/factory-station-core/catalog";
import { buildActorPhenotypeExport } from "@openclinxr/scenario-fixtures/actor-phenotype-export";
import { describe, expect, it } from "vitest";
import { applyChoicesFrom, assertBindDests, choicesFromDisk, compileRecipeGraph, recordedArgvValues, resolveScenarioEquipment } from "./compile.js";
import { HAIR_LABELS } from "@openclinxr/factory-stations/hair-menu";
import { describeTool } from "./describe.js";
import { equipmentGenerateStep } from "./steps/equipment-generate.js";
import { RunManager } from "./run-nodes.js";
import { fileURLToPath } from "node:url";
import { mpfbBakeStep } from "./steps/mpfb-bake.js";
import { roomChainStep } from "./steps/room-chain.js";
import { strandHairColourLabels } from "./steps/strand-hair.js";

const SCENARIO = "ob_headache_preeclampsia_triage_v1";
/** The live recipe JSON may hold a UI edit; tests compile against none. */
const NO_OVERRIDES = { schema: "openclinxr.recipe-overrides.v1" as const, actors: {} };
const ACTOR_STEPS = [
  "anny_guide",
  "mpfb_bake",
  "case_skin",
  "garment_refit",
  "teeth_swap",
  "eye_texture",
  "strand_hair",
  "cast_bind_check",
  "humanoid_lod",
];

describe("compileRecipeGraph (real OB case, no fixture graph)", () => {
  it(
    "compiles Aisha with the full humanoid chain, valid binds, and a DAG",
    { timeout: 60000 },
    async () => {
      const runDir = mkdtempSync(join(tmpdir(), "rg-steps-test-"));
      const graph = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });

      expect(graph.schema).toBe("openclinxr.recipe-graph.v1");
      expect(graph.scenarioId).toBe(SCENARIO);

      const aisha = graph.nodes.filter((n) => n.actorId === "patient_aisha_khan_v1");
      const aishaSteps = new Set(aisha.map((n) => n.stepId));
      for (const stepId of ACTOR_STEPS) {
        expect(aishaSteps.has(stepId)).toBe(true);
      }
      expect(aisha.length).toBeGreaterThanOrEqual(ACTOR_STEPS.length);

      // Every param dest exists in the tool's own schema: parser-declared for
      // station tools, catalog-declared for room/equipment (hand-rolled CLIs
      // with no parseArgs to describe).
      const catalogSteps = [roomChainStep, equipmentGenerateStep];
      for (const node of graph.nodes) {
        if (node.params.length === 0) continue;
        const catalog = catalogSteps.find((s) => s.tool === node.tool)?.catalog;
        if (catalog !== undefined) {
          const schema = factoryStationSchemas[catalog.stationId as ProductionStationId].jsonSchema.input();
          const known = new Set([...Object.keys(schema.properties), ...(catalog.extraArgs ?? []).map((a) => a.dest)]);
          for (const p of node.params) {
            expect(known.has(p.dest)).toBe(true);
          }
          continue;
        }
        const desc = describeTool(node.tool);
        const known = new Set(desc.args.map((a) => a.dest));
        // F2b: mpfb_bake carries one view-only phenotype param (build) that
        // reaches the tools through the phenotype, not argv.
        if (node.stepId === "mpfb_bake") known.add("build");
        for (const p of node.params) {
          expect(known.has(p.dest)).toBe(true);
        }
      }

      // mpfb_bake lower default surfaces the tool's own table (non-null).
      const mpfb = aisha.find((n) => n.stepId === "mpfb_bake");
      expect(mpfb).toBeDefined();
      const lower = mpfb!.params.find((p) => p.dest === "lower_mhclo");
      expect(lower).toBeDefined();
      expect(lower!.value).not.toBeNull();

      // anny --params carries the case phenotype: the field set equals the
      // case's phenotype keys, whatever they are (values 34/166 when present).
      const effective = buildActorPhenotypeExport().entries[SCENARIO]?.["patient_aisha_khan_v1"]?.phenotype ?? {};
      const anny = aisha.find((n) => n.stepId === "anny_guide");
      expect(anny).toBeDefined();
      const paramsView = anny!.params.find((p) => p.dest === "params");
      expect(paramsView).toBeDefined();
      const paramsValue = paramsView!.value as { phenotype: Record<string, unknown> };
      expect(new Set(Object.keys(paramsValue.phenotype))).toEqual(new Set(Object.keys(effective)));
      if ("gestational_weeks" in effective) expect(paramsValue.phenotype["gestational_weeks"]).toBe(34);
      if ("height_cm" in effective) expect(paramsValue.phenotype["height_cm"]).toBe(166);

      // Actors with no stem stay visible as one `uncast` node each.
      const uncast = graph.nodes.filter((n) => n.stepId === "uncast");
      expect(uncast.map((n) => n.actorId).sort()).toEqual(["ob_nurse_williams_v1", "partner_omar_khan_v1"]);

      // Edges form a DAG over node ids.
      const ids = new Set(graph.nodes.map((n) => n.nodeId));
      const order = new Map(graph.nodes.map((n, i) => [n.nodeId, i]));
      for (const e of graph.edges) {
        expect(ids.has(e.from)).toBe(true);
        expect(ids.has(e.to)).toBe(true);
        expect(order.get(e.from)!).toBeLessThan(order.get(e.to)!);
      }
    },
  );

  it("refuses a bind naming a dest the parser lacks", () => {
    const desc = describeTool(mpfbBakeStep.tool);
    expect(() => assertBindDests(mpfbBakeStep, desc)).not.toThrow();
    expect(() =>
      assertBindDests(
        { ...mpfbBakeStep, bind: { ...mpfbBakeStep.bind, lower_mhclo_typo: { from: "param" } } },
        desc,
      ),
    ).toThrow(/unknown dest/);
  });

  it("applies recipe overrides over table and parser defaults", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-overrides-"));
    const graph = await compileRecipeGraph(SCENARIO, {
      runDir,
      overrides: {
        schema: "openclinxr.recipe-overrides.v1",
        actors: { patient_aisha_khan_v1: { mpfb_bake: { lower_mhclo: "override_test_lower" } } },
      },
    });
    const mpfb = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake");
    expect(mpfb).toBeDefined();
    expect(mpfb!.params.find((p) => p.dest === "lower_mhclo")!.value).toBe("override_test_lower");
  });

  it("D1: table defaults are shown but not emitted; overrides are emitted", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-d1-"));
    const graph = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    const mpfb = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake");
    expect(mpfb).toBeDefined();
    // lower_mhclo is recorded in Aisha's provenance argv (bootcut) and emitted;
    // shoe and hair are not recorded, so the tool's tables resolve them.
    for (const dest of ["shoe_mhclo", "hair_style"]) {
      const view = mpfb!.params.find((p) => p.dest === dest);
      expect(view).toBeDefined();
      expect(view!.value).not.toBeNull();
      expect(view!.origin).toBe("table");
    }
    expect(mpfb!.command).not.toContain("--shoe-mhclo");
    expect(mpfb!.command).not.toContain("--hair-style");

    // Counterweight: an explicit override IS emitted with the override path.
    const over = await compileRecipeGraph(SCENARIO, {
      runDir: mkdtempSync(join(tmpdir(), "rg-steps-d1-over-")),
      overrides: {
        schema: "openclinxr.recipe-overrides.v1",
        actors: { patient_aisha_khan_v1: { mpfb_bake: { lower_mhclo: "/abs/x.mhclo" } } },
      },
    });
    const mpfbOver = over.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake");
    expect(mpfbOver).toBeDefined();
    expect(mpfbOver!.params.find((p) => p.dest === "lower_mhclo")!.origin).toBe("override");
    const flagAt = mpfbOver!.command.indexOf("--lower-mhclo");
    expect(flagAt).toBeGreaterThan(-1);
    expect(mpfbOver!.command[flagAt + 1]).toBe("/abs/x.mhclo");
  });

  it("D2: every step owns its output; in-place nodes copy from the upstream edge or the shipped seed", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-d2-"));
    const graph = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    const seen = new Map<string, string>();
    for (const node of graph.nodes) {
      for (const out of node.outputs) {
        expect(seen.has(out.resolvedPath)).toBe(false);
        seen.set(out.resolvedPath, node.nodeId);
      }
    }
    const byId = new Map(graph.nodes.map((n) => [n.nodeId, n]));
    const inPlace = graph.nodes.filter((n) => n.copyBefore !== undefined);
    expect(inPlace.map((n) => n.stepId)).toEqual(
      expect.arrayContaining(["eye_texture", "strand_hair"]),
    );
    for (const node of inPlace) {
      const edge = graph.edges.find((e) => e.to === node.nodeId);
      expect(edge).toBeDefined();
      if (edge!.seed === "shipped") {
        // G2: upstream output missing — copy seeds from the shipped GLB.
        expect(existsSync(node.copyBefore!.from)).toBe(true);
        expect(basename(node.copyBefore!.from)).toBe("mpfb-ob-patient-aisha.glb");
        expect(node.copyBefore!.from).not.toContain(runDir);
      } else {
        const from = byId.get(edge!.from);
        const out = from?.outputs.find((o) => o.name === edge!.fromOutput);
        expect(out?.resolvedPath).toBe(node.copyBefore!.from);
      }
      // The node's own output lives beside the copy target — never in the
      // upstream's dir — and re-running the tool edits only the copy.
      expect(node.copyBefore!.to.startsWith(runDir)).toBe(true);
      expect(node.copyBefore!.to).not.toBe(node.copyBefore!.from);
      for (const out of node.outputs) {
        // "shipped" is a shared published-artifact pointer, not a step-owned file.
        if (out.name === "shipped") continue;
        expect(out.resolvedPath.startsWith(dirname(node.copyBefore!.to))).toBe(true);
      }
    }
    // eye_texture's flag points at its own copy, not teeth_swap's file.
    const eye = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "eye_texture");
    expect(eye).toBeDefined();
    expect(eye!.params.find((p) => p.dest === "glb")!.value).toBe(eye!.copyBefore!.to);
  });

  it("D3: anny_guide -> mpfb_bake reference edge exists iff the reference is set", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-d3-"));
    const plain = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    // Aisha's shipped GLB records --reference ob_patient_aisha_v1: the edge is drawn.
    const mpfbPlain = plain.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake");
    expect(mpfbPlain!.params.find((p) => p.dest === "reference")!.origin).toBe("recorded");
    expect(plain.edges.filter((e) => e.toInput === "reference").map((e) => e.to)).toEqual([mpfbPlain!.nodeId]);
    expect(mpfbPlain!.command[mpfbPlain!.command.indexOf("--reference") + 1]).toBe("ob_patient_aisha_v1");

    const withRef = await compileRecipeGraph(SCENARIO, {
      runDir: mkdtempSync(join(tmpdir(), "rg-steps-d3-ref-")),
      overrides: {
        schema: "openclinxr.recipe-overrides.v1",
        actors: { patient_aisha_khan_v1: { mpfb_bake: { reference: "peds_nurse_kevin" } } },
      },
    });
    const mpfb = withRef.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake");
    const anny = withRef.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "anny_guide");
    expect(mpfb).toBeDefined();
    expect(anny).toBeDefined();
    const refEdges = withRef.edges.filter((e) => e.to === mpfb!.nodeId && e.toInput === "reference");
    expect(refEdges).toEqual([{
      edgeId: `${anny!.nodeId}::${mpfb!.nodeId}::reference`,
      from: anny!.nodeId,
      fromOutput: "manifest",
      to: mpfb!.nodeId,
      toInput: "reference",
      seed: "shipped",
    }]);
    // Edge only: the flag value stays the id.
    const flagAt = mpfb!.command.indexOf("--reference");
    expect(flagAt).toBeGreaterThan(-1);
    expect(mpfb!.command[flagAt + 1]).toBe("peds_nurse_kevin");
  });

  it("T5: OB room attaches by environmentId; equipment has no exact-subject link", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-t5-"));
    const graph = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    const room = graph.nodes.find((n) => n.stepId === "room_chain");
    expect(room).toBeDefined();
    expect(room!.family).toBe("room");
    expect(room!.command).toEqual(
      expect.arrayContaining(["--environment", "ob_triage_room_v1"]),
    );
    expect(room!.command).toEqual(
      expect.arrayContaining(["--out-dir", join(runDir, "room", "ob_triage_room_v1")]),
    );
    // Recipe defaults are shown, not emitted: the CLI re-reads the same recipe.
    expect(room!.command).not.toContain("--seed");
    expect(room!.params.find((p) => p.dest === "environmentId")!.origin).toBe("case");
    expect(room!.params.find((p) => p.dest === "seed")!.origin).toBe("default");

    // Equipment probe: the OB case's free-text strings match no registered
    // subject under the factory's own exact-match rule, so no node attaches.
    const { scenarioBank } = await import(
      "@openclinxr/scenario-fixtures/scenario-bank"
    ) as unknown as { scenarioBank: Array<Record<string, unknown>> };
    const ob = scenarioBank.find((s) => s["scenarioId"] === SCENARIO) as Record<string, unknown>;
    const { matched, unmatched } = resolveScenarioEquipment(ob);
    expect(matched).toEqual([]);
    expect(unmatched.length).toBeGreaterThan(0);
    expect(unmatched.map((u) => u.raw)).toContain("fetal monitor");
    expect(graph.nodes.filter((n) => n.family === "equipment")).toEqual([]);
    // The reviewed phrase binding names every line in the build output:
    // found lines with their item, the rest by name with their status.
    const bindingByPhrase = new Map(
      (graph.equipmentBinding ?? []).map((row) => [row.authoredPhrase, row]),
    );
    expect(bindingByPhrase.get("privacy curtain")?.status).toBe("found_not_placed");
    expect(bindingByPhrase.get("privacy curtain")?.boundEquipmentId).toBe("privacy_curtain_equipment");
    expect(bindingByPhrase.get("OB triage bed")?.boundEquipmentId).toBe("hospital_bed_equipment");
    expect(bindingByPhrase.get("fetal monitor")?.status).toBe("found_not_placed");
    expect(bindingByPhrase.get("fetal monitor")?.boundEquipmentId).toBe("fetal_monitor_equipment");
  });

  it("G1: no Aisha node has a required arg with a null value", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-g1-"));
    // Empty overrides: the live recipe json (written by the UI) must not change what G1 measures.
    const graph = await compileRecipeGraph(SCENARIO, { runDir, overrides: { schema: "openclinxr.recipe-overrides.v1", actors: {} } });
    const missing = graph.nodes
      .filter((n) => n.stem === "mpfb-ob-patient-aisha")
      .flatMap((n) =>
        n.params
          .filter((p) => p.required && (p.value === null || p.value === undefined))
          .map((p) => `${n.stepId}.${p.dest} (src:${p.source.from}, origin:${p.origin})`),
      );
    expect(missing).toEqual([]);

    // Recorded values land where the brief's source order says: the case
    // where it authors the field, else the provenance sidecar / repo data.
    const byStep = (id: string) => graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === id)!;
    expect(byStep("garment_refit").params.find((p) => p.dest === "poses")!.value).toContain("cast-poses.npz");
    expect(byStep("eye_texture").params.find((p) => p.dest === "colour")!.value).toBe("brown");
    expect(byStep("strand_hair").params.find((p) => p.dest === "colour")!.value).toBe("#5a4233");
    expect(String(byStep("strand_hair").params.find((p) => p.dest === "groom")!.value)).toContain("groom/ob2");

    // Case-first survives: a scenario authoring eye/hair colour keeps it.
    const peds = await compileRecipeGraph("peds_asthma_parent_anxiety_v1", { runDir: mkdtempSync(join(tmpdir(), "rg-steps-g1-peds-")) });
    const parentEye = peds.nodes.find((n) => n.stem === "mpfb-peds-parent-aisha" && n.stepId === "eye_texture")!;
    expect(parentEye.params.find((p) => p.dest === "colour")!.origin).toBe("case");
  });

  it("G2: missing upstream seeds the input from the shipped GLB, then reverts", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-g2-"));
    const empty = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    const eye = empty.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "eye_texture")!;
    const edge = empty.edges.find((e) => e.to === eye.nodeId)!;
    expect(edge.seed).toBe("shipped");
    expect(existsSync(eye.copyBefore!.from)).toBe(true);
    expect(basename(eye.copyBefore!.from)).toBe("mpfb-ob-patient-aisha.glb");
    // The flag still points at the node's own copy: the tool edits only it.
    expect(eye.params.find((p) => p.dest === "glb")!.value).toBe(eye.copyBefore!.to);

    // Once the upstream output exists, the edge uses it again.
    const teethOut = empty.nodes
      .find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "teeth_swap")!
      .outputs.find((o) => o.name === "glb")!.resolvedPath;
    mkdirSync(dirname(teethOut), { recursive: true });
    writeFileSync(teethOut, "touched");
    const replay = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    const eye2 = replay.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "eye_texture")!;
    const edge2 = replay.edges.find((e) => e.to === eye2.nodeId)!;
    expect(edge2.seed).toBeUndefined();
    expect(eye2.copyBefore!.from).toBe(teethOut);
  });

  it("G3: choice params read their dropdowns from disk", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-g3-"));
    const graph = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    const eye = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "eye_texture")!;
    const eyeChoices = eye.params.find((p) => p.dest === "colour")!.choices as string[];
    for (const c of ["blue", "brown", "green", "hazel", "dark_brown"]) {
      expect(eyeChoices).toContain(c);
    }
    const hair = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "strand_hair")!;
    expect(hair.params.find((p) => p.dest === "groom")!.choices).toContain(
      hair.params.find((p) => p.dest === "groom")!.value,
    );
    expect(hair.params.find((p) => p.dest === "colour")!.choices).toContain("#5a4233");

    // Counterweight: a tmp glob dir with one extra file adds one choice.
    const dir = mkdtempSync(join(tmpdir(), "rg-choices-"));
    writeFileSync(join(dir, "keep.txt"), "x");
    const before = choicesFromDisk(join(dir, "*.txt"), "([^/]+)\\.txt");
    writeFileSync(join(dir, "extra.txt"), "x");
    const after = choicesFromDisk(join(dir, "*.txt"), "([^/]+)\\.txt");
    expect(after).toEqual([...before, "extra"].sort());
    expect(after.length).toBe(before.length + 1);

    // Parser-declared choices are never overwritten by disk.
    const declared = {
      dest: "colour",
      flags: ["--colour"],
      positional: false,
      type: "string",
      required: false,
      default: null,
      choices: ["tool-a", "tool-b"] as unknown[],
      nargs: null,
      repeatable: false,
      help: null,
      source: { from: "param" as const },
      value: null,
      origin: "default" as const,
      editable: true,
    };
    applyChoicesFrom(
      { stepId: "s", title: "s", family: "actor", tool: "t", runKind: "python", bind: {}, outputs: [], choicesFrom: { colour: { glob: join(dir, "*.txt"), capture: "([^/]+)\\.txt" } } },
      [declared],
    );
    expect(declared.choices).toEqual(["tool-a", "tool-b"]);
  });
});

describe("mpfb_bake keeps the seated-rest motion bind inside the run dir", () => {
  it("passes --motion-bind-out-dir under runDir, never the repo candidates dir", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-motion-bind-"));
    const graph = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    // Aisha is a seated-rest stem: the materializer replays the motion bind after her bake.
    const mpfb = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake")!;
    const flag = mpfb.command.indexOf("--motion-bind-out-dir");
    expect(flag).toBeGreaterThan(-1);
    const dir = mpfb.command[flag + 1]!;
    expect(dir.startsWith(runDir)).toBe(true);
    expect(dir).not.toContain("apps/ui-xr/public");
    // The dir is an optional output: a non-seated bake that writes nothing there is not "missing".
    expect(mpfb.outputs.find((o) => o.name === "motion_bind")).toMatchObject({ kind: "dir", optional: true });
  });
});

describe("compileRecipeGraph on a saved case object (F1)", () => {
  const SAVED_ID = "f1_unknown_saved_case_v1";
  const ACTOR = "patient_f1_unknown_v1";

  function savedScenario(): Record<string, unknown> {
    return {
      scenarioId: SAVED_ID,
      version: 1,
      title: "F1 unknown saved case",
      status: "draft",
      review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
      clinicalObjectives: ["Assess"],
      actors: [
        {
          actorId: ACTOR,
          role: "patient",
          displayName: "Unknown Patient",
          phenotype: { skin_tone: "warm_light", hair_color: "black", eye_color: "hazel", age: 41 },
        },
      ],
      requiredTraceTags: [],
      eventSchedule: [],
      reviewRubric: [],
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic",
        validationStage: "stage_0_synthetic_draft",
        validationLimitations: [],
        requiredReviewerRoles: ["clinician"],
        sourceIds: ["src-test"],
        safetyCriticalTraceTags: [],
        hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
      },
      environment: { environmentId: "ob_triage_room_v1", name: "OB triage", description: "Room" },
      equipment: [],
      factoryRecipe: {
        version: 1,
        picks: [
          { targetId: ACTOR, stepId: "eye_texture", param: "colour", value: "green", source: "person", kept: true },
          { targetId: "room", stepId: "room_chain", param: "seed", value: 4242, source: "ai", kept: false },
        ],
      },
    };
  }

  it("shows the full station chain for an uncast saved actor, with picks and case values resolved", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-f1-saved-"));
    const graph = await compileRecipeGraph(SAVED_ID, { runDir, scenario: savedScenario() });

    expect(graph.savedCase).toBe(true);
    expect(graph.scenarioVersion).toBe(1);
    expect(typeof graph.scenarioIdentity).toBe("string");
    expect(graph.scenarioIdentity!.length).toBeGreaterThan(0);

    const actorNodes = graph.nodes.filter((n) => n.actorId === ACTOR);
    const stepIds = new Set(actorNodes.map((n) => n.stepId));
    for (const stepId of ACTOR_STEPS) {
      expect(stepIds.has(stepId), stepId).toBe(true);
    }
    expect(graph.nodes.some((n) => n.stepId === "uncast")).toBe(false);
    // Not built yet: no outputs exist under a fresh run dir.
    for (const node of actorNodes) {
      expect(node.state.kind, node.nodeId).toBe("missing");
    }

    const eye = actorNodes.find((n) => n.stepId === "eye_texture")!;
    const eyeColour = eye.params.find((p) => p.dest === "colour")!;
    expect(eyeColour.value).toBe("green");
    expect(eyeColour.origin).toBe("override");
    expect(eyeColour.pick).toEqual({ targetId: ACTOR, stepId: "eye_texture", param: "colour", source: "person", kept: true });

    const mpfb = actorNodes.find((n) => n.stepId === "mpfb_bake")!;
    const skinTone = mpfb.params.find((p) => p.dest === "skin_tone")!;
    expect(skinTone.value).toBe("warm_light");
    expect(skinTone.origin).toBe("case");
    expect(skinTone.casePointer).toBe("/phenotype/skin_tone");

    const room = graph.nodes.find((n) => n.stepId === "room_chain")!;
    expect(room).toBeDefined();
    const seed = room.params.find((p) => p.dest === "seed")!;
    expect(seed.value).toBe(4242);
    expect(seed.pick).toEqual({ targetId: "room", stepId: "room_chain", param: "seed", source: "ai", kept: false });
  });

  it("F2b: phenotype, garment, mood and finish picks resolve into the values stations read", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-f2b-saved-"));
    const scenario = savedScenario();
    const actor = (scenario["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    actor["phenotype"] = { hair_color: "black", eye_color: "hazel", age: 41 };
    (scenario["factoryRecipe"] as { picks: Array<Record<string, unknown>> }).picks = [
      { targetId: ACTOR, stepId: "mpfb_bake", param: "skin_tone", value: "deep_warm", source: "ai", kept: false },
      { targetId: ACTOR, stepId: "mpfb_bake", param: "build", value: "athletic", source: "ai", kept: false },
      { targetId: ACTOR, stepId: "mpfb_bake", param: "upper_mhclo", value: "toigo_basic_tucked_t-shirt", source: "ai", kept: false },
      { targetId: "room", stepId: "room_chain", param: "lightingMood", value: "evening_calm", source: "ai", kept: false },
      { targetId: "room", stepId: "room_chain", param: "finishPreset", value: "ward_photo", source: "ai", kept: false },
    ];
    const graph = await compileRecipeGraph(SAVED_ID, { runDir, scenario });
    const actorNodes = graph.nodes.filter((n) => n.actorId === ACTOR);
    expect(actorNodes[0]?.actorName).toBe("Unknown Patient");

    const mpfb = actorNodes.find((n) => n.stepId === "mpfb_bake")!;
    const skinTone = mpfb.params.find((p) => p.dest === "skin_tone")!;
    expect(skinTone.value).toBe("deep_warm");
    expect(skinTone.origin).toBe("override");
    expect(skinTone.pick).toMatchObject({ source: "ai", param: "skin_tone" });
    expect(skinTone.casePointer).toBeUndefined();
    expect(skinTone.choices).toContain("deep_warm");

    const build = mpfb.params.find((p) => p.dest === "build")!;
    expect(build).toBeDefined();
    expect(build.value).toBe("athletic");
    expect(build.pick).toMatchObject({ source: "ai", param: "build" });

    const anny = actorNodes.find((n) => n.stepId === "anny_guide")!;
    const annyRaw = anny.params.find((p) => p.dest === "params")!.value;
    const annyParams = (typeof annyRaw === "string" ? JSON.parse(annyRaw) : annyRaw) as {
      phenotype: Record<string, unknown>;
    };
    expect(annyParams.phenotype["skin_tone"]).toBe("deep_warm");
    expect(annyParams.phenotype["build"]).toBe("athletic");

    const upper = mpfb.params.find((p) => p.dest === "upper_mhclo")!;
    expect(String(upper.value)).toMatch(/toigo_basic_tucked_t-shirt\.mhclo$/);
    expect(upper.pick).toMatchObject({ source: "ai", param: "upper_mhclo" });
    // J1-1/3: the tucked tee passes the production measure after the join, so
    // it is offered again; lab coats ("worn over a scrub top") never are.
    expect(upper.choices).toContain("toigo_basic_tucked_t-shirt");
    expect(upper.choices).not.toContain("crudelabcoatopen");
    expect(upper.choices).not.toContain("male_crude_labcoatop");

    const room = graph.nodes.find((n) => n.stepId === "room_chain")!;
    const mood = room.params.find((p) => p.dest === "lightingMood")!;
    expect(mood.value).toBe("evening_calm");
    expect(mood.pick).toMatchObject({ source: "ai" });
    expect(mood.choices).toContain("clinic_day");
    const finish = room.params.find((p) => p.dest === "finishPreset")!;
    expect(finish.value).toBe("ward_photo");
    expect(finish.choices).toContain("peds_calm");
  });

  it("editing the recipe (kept flip) moves the identity; the same case object keeps it", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-f1-saved-id-"));
    const first = await compileRecipeGraph(SAVED_ID, { runDir, scenario: savedScenario() });
    const again = await compileRecipeGraph(SAVED_ID, { runDir, scenario: savedScenario() });
    expect(again.scenarioIdentity).toBe(first.scenarioIdentity);
    const edited = savedScenario();
    (edited["factoryRecipe"] as { picks: Array<Record<string, unknown>> }).picks[0]!.kept = false;
    const changed = await compileRecipeGraph(SAVED_ID, { runDir, scenario: edited });
    expect(changed.scenarioIdentity).not.toBe(first.scenarioIdentity);
  });
});

describe("compileRecipeGraph room_layout (LAY1)", () => {
  const LAY1_ID = "lay1_compile_test_v1";

  function lay1Scenario(picks: Array<Record<string, unknown>> = []): Record<string, unknown> {
    return {
      scenarioId: LAY1_ID,
      version: 1,
      title: "LAY1 compile test",
      status: "draft",
      review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
      clinicalObjectives: ["Assess the patient"],
      actors: [
        {
          actorId: "patient_a",
          role: "patient",
          displayName: "Test Patient",
          placement: { supportSurface: "bed" },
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
      factoryRecipe: { version: 1, picks },
    };
  }

  function planOf(graph: Awaited<ReturnType<typeof compileRecipeGraph>>): Record<string, unknown> {
    const layout = graph.nodes.find((n) => n.stepId === "room_layout");
    expect(layout, "room_layout node").toBeDefined();
    return JSON.parse(String(layout!.params.find((p) => p.dest === "plan")?.value ?? "{}")) as Record<string, unknown>;
  }

  it("saved case: room_layout sits before room_chain with an edge, a measured plan and move params", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-lay1-"));
    const graph = await compileRecipeGraph(LAY1_ID, { runDir, scenario: lay1Scenario() });
    const layoutIdx = graph.nodes.findIndex((n) => n.stepId === "room_layout");
    const chainIdx = graph.nodes.findIndex((n) => n.stepId === "room_chain");
    expect(layoutIdx).toBeGreaterThan(-1);
    expect(chainIdx).toBe(layoutIdx + 1);
    expect(graph.edges.some((e) => e.from === graph.nodes[layoutIdx]?.nodeId && e.to === graph.nodes[chainIdx]?.nodeId)).toBe(true);
    const layout = graph.nodes[layoutIdx]!;
    expect(layout.command.some((token) => token.endsWith("room-layout-cli.ts"))).toBe(true);
    // room_chain replaces its --out-dir when it builds, so the plan must live outside it.
    const chain = graph.nodes[chainIdx]!;
    expect(chain.command.some((token) => token.endsWith("room-promote-cli.ts"))).toBe(true);
    const chainDir = chain.command[chain.command.indexOf("--out-dir") + 1] as string;
    const planFile = layout.outputs.find((o) => o.name === "plan")?.resolvedPath as string;
    expect(chainDir.startsWith(runDir)).toBe(true);
    expect(planFile.startsWith(runDir)).toBe(true);
    expect(planFile.startsWith(`${chainDir}/`)).toBe(false);
    expect(layout.params.some((p) => p.dest === "move_chair-relative_a")).toBe(true);
    expect(layout.params.some((p) => p.dest === "supportSuggestion")).toBe(false);
    const plan = planOf(graph);
    expect(plan["status"]).toBe("planned");
    const items = plan["items"] as Array<{ itemId: string; kind: string; sizeSource: string }>;
    expect(items.map((i) => i.kind)).toEqual(expect.arrayContaining(["support", "chair", "equipment", "learner"]));
    expect(items.find((i) => i.kind === "support")?.sizeSource).toContain("hospital-bed");

    // The step's command names the plan it will write, so a planner change makes a
    // saved plan out of date; the step itself runs, and refuses any other plan.
    const [program, ...args] = layout.command as [string, ...string[]];
    const ran = spawnSync(program, args, { cwd: fileURLToPath(new URL("../../../", import.meta.url)), encoding: "utf8" });
    expect(ran.status, ran.stderr).toBe(0);
    const written = JSON.stringify(JSON.parse(readFileSync(planFile, "utf8")));
    expect(args.at(-1)).toBe(createHash("sha256").update(written).digest("hex"));
    const other = spawnSync(program, [...args.slice(0, -1), "0".repeat(64)], { cwd: fileURLToPath(new URL("../../../", import.meta.url)), encoding: "utf8" });
    expect(other.status).toBe(2);
    expect(other.stderr).toContain("the room planner changed");
  });

  it("missing patient support: suggestion param offered; an AI pick is labelled suggested", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-lay1-suggest-"));
    const scenario = lay1Scenario();
    const actors = scenario["actors"] as Array<Record<string, unknown>>;
    delete (actors[0] as Record<string, unknown>)["placement"];
    const graph = await compileRecipeGraph(LAY1_ID, { runDir, scenario });
    const layout = graph.nodes.find((n) => n.stepId === "room_layout")!;
    const suggestion = layout.params.find((p) => p.dest === "supportSuggestion");
    expect(suggestion?.choices).toEqual(expect.arrayContaining(["bed", "stretcher"]));
    const plan = planOf(graph);
    const contents = plan["contents"] as Array<{ kind: string; status: string; note: string }>;
    expect(contents.some((c) => c.kind === "support" && c.status === "missing" && c.note.includes("does not say"))).toBe(true);

    const withPick = lay1Scenario([
      { targetId: "room", stepId: "room_layout", param: "supportSuggestion", value: "bed", source: "ai", kept: false },
    ]);
    delete ((withPick["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["placement"];
    const graph2 = await compileRecipeGraph(LAY1_ID, { runDir, scenario: withPick });
    const plan2 = planOf(graph2);
    const contents2 = plan2["contents"] as Array<{ kind: string; status: string; note: string }>;
    expect(contents2.find((c) => c.kind === "support")?.note).toContain("AI draft");
    const param2 = graph2.nodes.find((n) => n.stepId === "room_layout")!.params.find((p) => p.dest === "supportSuggestion");
    expect(param2?.pick).toMatchObject({ source: "ai" });
  });

  it("a faculty move pick is kept after recompile", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-lay1-move-"));
    const scenario = lay1Scenario([
      { targetId: "room", stepId: "room_layout", param: "move_chair-relative_a", value: "2.5,3.25,90", source: "person", kept: true },
    ]);
    const first = await compileRecipeGraph(LAY1_ID, { runDir, scenario });
    const plan = planOf(first);
    const chair = (plan["items"] as Array<Record<string, unknown>>).find((i) => i["itemId"] === "chair-relative_a");
    expect(chair?.["centre"]).toEqual({ x: 2.5, z: 3.25 });
    expect(chair?.["rotationDeg"]).toBe(90);
    expect(chair?.["moved"]).toBe(true);
    const moveParam = first.nodes.find((n) => n.stepId === "room_layout")!.params.find((p) => p.dest === "move_chair-relative_a");
    expect(moveParam?.origin).toBe("override");
    expect(moveParam?.pick).toMatchObject({ source: "person", kept: true });
    const again = await compileRecipeGraph(LAY1_ID, { runDir, scenario: lay1Scenario([
      { targetId: "room", stepId: "room_layout", param: "move_chair-relative_a", value: "2.5,3.25,90", source: "person", kept: true },
    ]) });
    expect(planOf(again)).toEqual(plan);
  });

  it("LAY2: room_chain carries the plan's size and door; a small chair move changes neither", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-lay2-chain-"));
    const graph = await compileRecipeGraph(LAY1_ID, { runDir, scenario: lay1Scenario() });
    const plan = planOf(graph) as { room: { widthM: number; depthM: number; door: { hingeX: number; widthM: number } } };
    const chain = graph.nodes.find((n) => n.stepId === "room_chain")!;
    const argOf = (flag: string): string => String(chain.command[chain.command.indexOf(flag) + 1]);
    expect(Number(argOf("--width-m"))).toBeCloseTo(plan.room.widthM, 9);
    expect(Number(argOf("--depth-m"))).toBeCloseTo(plan.room.depthM, 9);
    expect(Number(argOf("--door-hinge-x-m"))).toBeCloseTo(plan.room.door.hingeX, 9);
    expect(Number(argOf("--door-width-m"))).toBeCloseTo(plan.room.door.widthM, 9);
    expect(chain.command).not.toContain("--layout-refusal");
    // Move the chair 0.1 m: room size/door (and so the shell command) unchanged.
    const chair = (plan["items"] as Array<{ itemId: string; centre: { x: number; z: number }; rotationDeg: number }>).find((i) => i.itemId === "chair-relative_a")!;
    const moved = await compileRecipeGraph(LAY1_ID, {
      runDir,
      scenario: lay1Scenario([
        { targetId: "room", stepId: "room_layout", param: "move_chair-relative_a", value: `${chair.centre.x + 0.1},${chair.centre.z},${chair.rotationDeg}`, source: "person", kept: true },
      ]),
    });
    const movedPlan = planOf(moved) as { room: { widthM: number; depthM: number } };
    expect(movedPlan.room).toEqual(plan.room);
    expect(moved.nodes.find((n) => n.stepId === "room_chain")!.command).toEqual(chain.command);
  });

  it("LAY2: moving a chair changes the layout step's command; what is already built changes only the page's sentence", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-lay2-built-"));
    const layoutOf = (graph: Awaited<ReturnType<typeof compileRecipeGraph>>) => graph.nodes.find((n) => n.stepId === "room_layout")!;
    const first = await compileRecipeGraph(LAY1_ID, { runDir, scenario: lay1Scenario() });
    const room = (planOf(first) as { room: { widthM: number; depthM: number; door: { hingeX: number; widthM: number } } }).room;
    const roomDir = join(runDir, "room", "ob_triage_room_v1");
    mkdirSync(roomDir, { recursive: true });
    const report = (hingeX: number): void => writeFileSync(join(roomDir, "ward-chain-report.json"), JSON.stringify({
      footprintMeters: { width: room.widthM, depth: room.depthM },
      door: { widthM: room.door.widthM, wallOffsetM: hingeX + room.door.widthM / 2 - room.widthM / 2 },
    }));
    report(room.door.hingeX - 0.6);
    const elsewhere = await compileRecipeGraph(LAY1_ID, { runDir, scenario: lay1Scenario() });
    expect(planOf(elsewhere)["differsText"]).toContain("The door of the room that is built");
    expect(layoutOf(elsewhere).command).toEqual(layoutOf(first).command);
    report(room.door.hingeX);
    const same = await compileRecipeGraph(LAY1_ID, { runDir, scenario: lay1Scenario() });
    expect(planOf(same)["differsText"]).toBe("");
    const moved = await compileRecipeGraph(LAY1_ID, { runDir, scenario: lay1Scenario([
      { targetId: "room", stepId: "room_layout", param: "move_chair-relative_a", value: "2.5,3.25,90", source: "person", kept: true },
    ]) });
    expect(layoutOf(moved).command).not.toEqual(layoutOf(first).command);
  });

  it("LAY2: a refused plan reaches room_chain as its own sentence and no size", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-lay2-refused-"));
    const scenario = lay1Scenario();
    const actors = scenario["actors"] as Array<Record<string, unknown>>;
    for (let i = 0; i < 14; i += 1) {
      actors.push({
        actorId: `relative_${i}`, role: "family", displayName: `Relative ${i}`,
        placement: { supportSurface: "chair" },
        phenotype: { age: 38, gender_presentation: "female", skin_tone: "warm_light" },
      });
    }
    scenario["equipment"] = ["bedside-monitor", "ecg-cart", "iv-pole"];
    const graph = await compileRecipeGraph(LAY1_ID, { runDir, scenario });
    const plan = planOf(graph);
    expect(plan["status"]).toBe("refused");
    const chain = graph.nodes.find((n) => n.stepId === "room_chain")!;
    expect(chain.command).toContain("--layout-refusal");
    expect(String(chain.command[chain.command.indexOf("--layout-refusal") + 1])).toBe(plan["refusal"]);
    expect(chain.command).not.toContain("--width-m");
  });

  it("shipped (built-in) cases are unchanged: no layout node, room_chain command untouched", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-lay1-shipped-"));
    const graph = await compileRecipeGraph(SCENARIO, { runDir, overrides: NO_OVERRIDES });
    expect(graph.nodes.some((n) => n.stepId === "room_layout")).toBe(false);
    expect(graph.nodes.some((n) => n.command.some((token) => token.includes("room-layout")))).toBe(false);
    const room = graph.nodes.find((n) => n.stepId === "room_chain")!;
    expect(room).toBeDefined();
    expect(room.command).toEqual([
      "pnpm",
      "exec",
      "tsx",
      expect.stringContaining("room-promote-cli.ts"),
      "--environment",
      "ob_triage_room_v1",
      "--out-dir",
      join(runDir, "room", "ob_triage_room_v1"),
    ]);
    expect(graph.nodes.at(-1)?.stepId).toBe("room_chain");
  });
});

describe("compileRecipeGraph supplied person (G1)", () => {
  const G1_ID = "g1_unknown_case_v1";
  const G1_ACTOR = "patient_g1_unknown_v1";

  function g1Scenario(picks: Array<Record<string, unknown>> = []): Record<string, unknown> {
    return {
      scenarioId: G1_ID,
      version: 2,
      title: "G1 unknown case",
      status: "draft",
      review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
      clinicalObjectives: ["Assess"],
      actors: [
        {
          actorId: G1_ACTOR,
          role: "patient",
          displayName: "G1 Patient",
          phenotype: {
            age: 41,
            gender_presentation: "adult_female",
            skin_tone: "warm_light",
            eye_color: "brown",
            hair_color: "dark_brown",
            height_cm: 168,
            bmi: 24,
            build: "average_adult",
            body_profile: "adult_standard",
          },
        },
      ],
      requiredTraceTags: [],
      eventSchedule: [],
      reviewRubric: [],
      governance: {
        scoreUseLabel: "formative_local_only",
        syntheticCaseDisclosure: "Synthetic",
        validationStage: "stage_0_synthetic_draft",
        validationLimitations: [],
        requiredReviewerRoles: ["clinician"],
        sourceIds: ["src-test"],
        safetyCriticalTraceTags: [],
        hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
      },
      environment: { environmentId: "ob_triage_room_v1", name: "OB triage", description: "Room" },
      equipment: [],
      factoryRecipe: { version: 1, picks },
    };
  }

  it("own stem, phenotype file, explicit F3 binds, station hair, fit-only garments", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-g1-supplied-"));
    const scenario = g1Scenario([
      { targetId: G1_ACTOR, stepId: "mpfb_bake", param: "upper_mhclo", value: "crudegown", source: "ai", kept: false },
      { targetId: G1_ACTOR, stepId: "mpfb_bake", param: "shoe_mhclo", value: "toigo_mj_cloth_shoes", source: "ai", kept: false },
      { targetId: G1_ACTOR, stepId: "strand_hair", param: "style-id", value: "straight-long-centre-part", source: "ai", kept: false },
      { targetId: G1_ACTOR, stepId: "strand_hair", param: "colour", value: "dark_brown", source: "ai", kept: false },
    ]);
    const graph = await compileRecipeGraph(G1_ID, { runDir, scenario });
    const nodes = graph.nodes.filter((n) => n.actorId === G1_ACTOR);
    const stem = `${G1_ID}__v2__${G1_ACTOR}`;
    expect(nodes.every((n) => n.stem === stem)).toBe(true);

    // Phenotype file from the resolved case, under the run dir.
    const phenoPath = join(runDir, stem, "phenotype.json");
    expect(existsSync(phenoPath)).toBe(true);
    const phenoDoc = JSON.parse(readFileSync(phenoPath, "utf8")) as { caseId: string; actorId: string; phenotype: Record<string, unknown> };
    expect(phenoDoc.caseId).toBe(G1_ID);
    expect(phenoDoc.actorId).toBe(G1_ACTOR);
    expect(phenoDoc.phenotype["age"]).toBe(41);
    // Hair colour/style stay out of the body phenotype file, so changing
    // them can never rebake the body.
    expect(phenoDoc.phenotype).not.toHaveProperty("hair_color");
    expect(phenoDoc.phenotype).not.toHaveProperty("hair_style");

    const mpfb = nodes.find((n) => n.stepId === "mpfb_bake")!;
    const cmd = mpfb.command;
    const flagVal = (flag: string): string | undefined => {
      const at = cmd.indexOf(flag);
      return at >= 0 ? cmd[at + 1] : undefined;
    };
    expect(flagVal("--phenotype-json")).toBe(phenoPath);
    expect(flagVal("--eye-colour-reference")).toBe(stem);
    expect(flagVal("--eye-diameter-mm")).toBe("24");
    // Body bakes no second hair; the strand station owns hair.
    expect(flagVal("--hair-style")).toBe("none");
    expect(cmd).not.toContain("--reference");
    // A dress upper is worn without trousers.
    expect(cmd).not.toContain("--lower-mhclo");

    const skin = nodes.find((n) => n.stepId === "case_skin")!;
    expect(skin.command[skin.command.indexOf("--phenotype") + 1]).toBe(phenoPath);
    expect(skin.command[skin.command.indexOf("--actor") + 1]).toBe(stem);

    const refit = nodes.find((n) => n.stepId === "garment_refit")!;
    expect(refit.command.join(" ")).toContain("neutral-poses.json");
    expect(refit.command.join(" ")).not.toContain("cast-poses.npz");

    const strand = nodes.find((n) => n.stepId === "strand_hair")!;
    expect(strand.tool).toContain("hair-station-cli");
    const styleParam = strand.params.find((p) => p.dest === "style-id")!;
    expect(styleParam.value).toBe("straight-long-centre-part");
    expect(styleParam.choices).toContain("straight-long-centre-part");
    expect(styleParam.choices).not.toContain("short-tapered-crop");
    const colourParam = strand.params.find((p) => p.dest === "colour")!;
    expect(colourParam.value).toBe("dark brown");
    expect(strand.command[strand.command.indexOf("--age") + 1]).toBe("41");
    expect(strand.command[strand.command.indexOf("--sex") + 1]).toBe("female");
    expect(Number(strand.command[strand.command.indexOf("--seed") + 1])).toBeGreaterThanOrEqual(0);

    // J1-1: only "pass" rows of the fifth field are offered -- failed rows
    // (cargo/flats/boots) and lab coats ("worn over a scrub top") never are;
    // offerable ones carry the GARMENTS_BY_FILE plain name.
    const upper = mpfb.params.find((p) => p.dest === "upper_mhclo")!;
    expect(upper.choices ?? []).not.toContain("male_crude_labcoatop");
    expect(upper.choices ?? []).not.toContain("crudelabcoatopen");
    expect(upper.choiceLabels?.["crudegown"]).toBe("Long dress");
    const shoe = mpfb.params.find((p) => p.dest === "shoe_mhclo")!;
    // K4 owner grade: flats FAIL (lining/sole show-through, vamp crumple)
    // and are never offered; cloth shoes pass (feet in the shoes) and are
    // offered. Boots still fail their clearance and stay unoffered.
    expect(shoe.choices ?? []).not.toContain("toigo_flats");
    expect(shoe.choices ?? []).toContain("toigo_mj_cloth_shoes");
    expect(shoe.choices ?? []).not.toContain("culturalibre_male_boots");
    const lower = mpfb.params.find((p) => p.dest === "lower_mhclo")!;
    expect(lower.choices ?? []).not.toContain("cargo_pants");
  });

  // K3 (reviews/K1 FIX 3-checks): this test proves ARGV ONLY (the bake
  // command carries --actor-role physician and coats are not offered).
  // That the physician bake really carries a coat mesh over scrubs is
  // proven on the shipped GLB by physician_coat_glb_test.py.
  it("physician route is off the page (argv only): lab coats never offered, bake carries actor-role physician (K1, reviews/J1 FIX 2)", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-physician-"));
    const scenario = g1Scenario();
    const actor = (scenario["actors"] as Array<Record<string, unknown>>)[0]!;
    actor["role"] = "physician";
    const graph = await compileRecipeGraph(G1_ID, { runDir, scenario });
    const mpfb = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
    // The coat is not a garment choice on any role: it is added by the bake
    // itself when --actor-role physician (materializer physician route over
    // the clinician scrub shirt), never picked as an upper garment.
    const upper = mpfb.params.find((p) => p.dest === "upper_mhclo")!;
    expect(upper.choices ?? []).not.toContain("male_crude_labcoatop");
    expect(upper.choices ?? []).not.toContain("crudelabcoatopen");
    expect(upper.choices ?? []).toContain("Scrub_Shirt");
    const at = mpfb.command.indexOf("--actor-role");
    expect(at, "mpfb_bake command carries --actor-role").toBeGreaterThanOrEqual(0);
    expect(mpfb.command[at + 1]).toBe("physician");
  });

  it("CH2/CH3: a child sees only child-marked garments in range, an unsafe case gets no skin (plain refusal), refit reads the bake; adult choices unchanged", { timeout: 120000 }, async () => {
    const childScenario = (age: number) => {
      const scenario = g1Scenario();
      const actor = (scenario["actors"] as Array<Record<string, unknown>>)[0]!;
      const phenotype = actor["phenotype"] as Record<string, unknown>;
      phenotype["age"] = age;
      phenotype["gender_presentation"] = "female_child";
      phenotype["height_cm"] = 130;
      phenotype["bmi"] = 16;
      phenotype["build"] = "average";
      phenotype["body_profile"] = "pediatric_school_age";
      return scenario;
    };
    const garmentChoices = (graph: Awaited<ReturnType<typeof compileRecipeGraph>>) => {
      const mpfb = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
      const choicesOf = (dest: string) => mpfb.params.find((p) => p.dest === dest)!.choices ?? [];
      return {
        upper: choicesOf("upper_mhclo"),
        lower: choicesOf("lower_mhclo"),
        shoe: choicesOf("shoe_mhclo"),
      };
    };

    // Adult (age 41): the pinned pre-CH2 choice lists, byte-identical.
    const adult = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch2-adult-")),
      scenario: g1Scenario(),
    });
    const adultChoices = garmentChoices(adult);
    expect(adultChoices.upper).toEqual([
      "Scrub_Shirt",
      "crudegown",
      "elvs_crude_t-shirt_male",
      "toigo_basic_tucked_t-shirt",
      "toigo_fisherman_sweater",
    ]);
    expect(adultChoices.lower).toEqual([
      "Scrub_Pants",
      "crudegown",
      "elvs_jeans_straight_leg",
      "mindfront_male_trousers_1",
      "punkduck_female_tight_jeans",
      "punkduck_male_classic_jeans",
    ]);
    expect(adultChoices.shoe).toEqual(["toigo_mj_cloth_shoes"]);
    const adultSkin = adult.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "case_skin")!;
    expect(adultSkin.unavailable).toBeUndefined();

    // Child girl (age 10): only marked garments whose range covers 10 and
    // that were tested on girls; the gown and every adult-only pass row
    // are gone. CH2b: tight jeans removed from the children's list;
    // classic jeans tested on the girl bodies in the rebuild, so offered.
    // CH3: this g1-based case breaks child-safety rules (no caregiver, no
    // weight, no marked clothes on the case), so skin is refused in plain
    // words naming the rules, the bake is buildable, and refit reads the
    // bake directly. Without the safety gate this child would take the
    // child skin route and this test would fail.
    const child = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch2-child10-")),
      scenario: childScenario(10),
    });
    const childChoices = garmentChoices(child);
    expect(childChoices.upper).toEqual([
      "toigo_basic_tucked_t-shirt",
      "toigo_fisherman_sweater",
    ]);
    expect(childChoices.lower).toEqual([
      "elvs_jeans_straight_leg",
      "punkduck_male_classic_jeans",
    ]);

    // Child boy (age 10): the same marked lower choices.
    const boyScenario = childScenario(10);
    const boyPhenotype = ((boyScenario["actors"] as Array<Record<string, unknown>>)[0]!["phenotype"]) as Record<string, unknown>;
    boyPhenotype["gender_presentation"] = "male_child";
    const boy = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch2b-boy10-")),
      scenario: boyScenario,
    });
    expect(garmentChoices(boy).lower).toEqual([
      "elvs_jeans_straight_leg",
      "punkduck_male_classic_jeans",
    ]);
    expect(childChoices.shoe).toEqual(["toigo_mj_cloth_shoes"]);
    const childSkin = child.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "case_skin")!;
    expect(childSkin.unavailable).toContain("Case skin is refused for this child");
    expect(childSkin.unavailable).toContain("[CH1.R1]");
    expect(childSkin.unavailable).not.toContain("not available yet for this child");
    expect(childSkin.state.kind).toBe("unavailable");
    const childHair = child.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "strand_hair")!;
    expect(childHair.unavailable).toContain("Hair is refused for this child");
    const childBake = child.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
    expect(childBake.unavailable).toBeUndefined();
    const childRefit = child.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "garment_refit")!;
    const refitGlb = childRefit.command[childRefit.command.indexOf("--glb") + 1];
    expect(refitGlb).toContain("mpfb_bake");

    // Age 17 and 17.5 are inside every marked range (17.5 is a child with
    // clothes); age 5 is offered nothing and its bake node carries the
    // under-6 refusal in plain words.
    const seventeen = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch2-child17-")),
      scenario: childScenario(17),
    });
    expect(garmentChoices(seventeen).upper).toEqual(childChoices.upper);
    const seventeenHalf = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch2b-child175-")),
      scenario: childScenario(17.5),
    });
    expect(garmentChoices(seventeenHalf).upper).toEqual(childChoices.upper);
    expect(garmentChoices(seventeenHalf).lower).toEqual(childChoices.lower);
    const seventeenHalfBake = seventeenHalf.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
    expect(seventeenHalfBake.unavailable).toBeUndefined();

    // CH2b: a stored hospital-gown pick on a child is refused in compile.
    const gownChild = childScenario(10);
    (gownChild["actors"] as Array<Record<string, unknown>>)[0]!["placement"] = { supportSurface: "stretcher" };
    gownChild["factoryRecipe"] = {
      version: 1,
      picks: [{ targetId: G1_ACTOR, stepId: "mpfb_bake", param: "upper_mhclo", value: "hospital_gown", source: "person", kept: true }],
    };
    await expect(
      compileRecipeGraph(G1_ID, { runDir: mkdtempSync(join(tmpdir(), "rg-ch2b-gownchild-")), scenario: gownChild }),
    ).rejects.toThrow(/hospital gown is not offered to a child/);

    // CH2b: a NaN age gets no body (plain unavailable bake), never an adult.
    const nanChild = childScenario(10);
    (((nanChild["actors"] as Array<Record<string, unknown>>)[0]!["phenotype"]) as Record<string, unknown>)["age"] = Number.NaN;
    const nanGraph = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch2b-nanchild-")),
      scenario: nanChild,
    });
    const nanBake = nanGraph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
    expect(nanBake.unavailable).toContain("not a usable number");
    // CH3: a text/NaN age gets no skin either, in plain words.
    const nanSkin = nanGraph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "case_skin")!;
    expect(nanSkin.unavailable).toContain("Case skin is refused for this child");
    expect(nanSkin.unavailable).toContain("not a usable number");
    const five = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch2-child5-")),
      scenario: childScenario(5),
    });
    const fiveChoices = garmentChoices(five);
    expect(fiveChoices.upper).toEqual([]);
    expect(fiveChoices.lower).toEqual([]);
    expect(fiveChoices.shoe).toEqual([]);
    const fiveBake = five.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
    expect(fiveBake.unavailable).toContain("under 6");
    expect(fiveBake.state.kind).toBe("unavailable");
    const fiveSkin = five.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "case_skin")!;
    expect(fiveSkin.unavailable).toContain("Case skin is refused for this child");
    expect(fiveSkin.unavailable).toContain("under 6");
  });

  it("CH3: a child case that passes childSafetyProblems takes the computed child skin route; adults keep build.py", { timeout: 120000 }, async () => {
    const safeChildScenario = () => {
      const scenario = g1Scenario();
      scenario["clinicalObjectives"] = [
        "Explain to the child what the exam involves and ask the child for their agreement before the exam steps",
        "Assess breathing",
      ];
      scenario["clinical"] = {
        historyGiver: "both",
        examination: ["Listen to the child's chest"],
        history: ["History from parent and child"],
      };
      const actors = scenario["actors"] as Array<Record<string, unknown>>;
      const child = actors[0]!;
      const phenotype = child["phenotype"] as Record<string, unknown>;
      phenotype["age"] = 10;
      phenotype["gender_presentation"] = "female_child";
      phenotype["skin_tone"] = "warm_light_child";
      phenotype["hair_color"] = "light_brown";
      phenotype["height_cm"] = 138;
      phenotype["weight_kg"] = 32;
      phenotype["bmi"] = 16.8;
      phenotype["build"] = "average";
      phenotype["body_profile"] = "pediatric_school_age";
      phenotype["garmentLayers"] = [
        "short_sleeve_exam_tshirt",
        "elvs_jeans_straight_leg",
        "toigo_mj_cloth_shoes",
      ];
      child["communicationProfile"] = {
        communicativeness: "Answers short concrete questions in age-appropriate plain words",
        adverseResponse: "Gives shorter answers",
        culturalLanguageNotes: ["child-centered language"],
      };
      actors.push({
        actorId: "parent_g1_v1",
        role: "family",
        displayName: "G1 Parent",
        phenotype: {
          age: 36,
          gender_presentation: "adult_female",
          skin_tone: "warm_light",
          hair_color: "black",
          eye_color: "brown",
          height_cm: 165,
          bmi: 24,
          build: "average_adult",
          body_profile: "adult_standard",
        },
      });
      (scenario["governance"] as Record<string, unknown>)["requiredReviewerRoles"] = ["pediatrician", "clinician"];
      return scenario;
    };

    const graph = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch3-safechild-")),
      scenario: safeChildScenario(),
    });
    const skin = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "case_skin")!;
    expect(skin.unavailable).toBeUndefined();
    expect(skin.state.kind).not.toBe("unavailable");
    expect(skin.tool).toContain("child_skin.py");
    // A child's skin has no pore maps, so there is no 4K pack to make from it.
    expect(graph.nodes.some((n) => n.actorId === G1_ACTOR && n.stepId === "skin_high")).toBe(false);
    const flagVal = (flag: string): string | undefined => {
      const at = skin.command.indexOf(flag);
      return at >= 0 ? skin.command[at + 1] : undefined;
    };
    expect(flagVal("--phenotype")).toContain("phenotype.json");
    expect(flagVal("--glb")).toContain("mpfb_bake");
    expect(flagVal("--out")).toContain("case_skin");
    const bake = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
    expect(bake.unavailable).toBeUndefined();
    // With skin running, refit reads case_skin.glb (not the bake directly).
    const refit = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "garment_refit")!;
    const refitGlb = refit.command[refit.command.indexOf("--glb") + 1];
    expect(refitGlb).toContain("case_skin");
    // Hair is a later card: the strand_hair node stays in the graph untouched.
    expect(graph.nodes.some((n) => n.actorId === G1_ACTOR && n.stepId === "strand_hair")).toBe(true);

    // The adult parent on the same case keeps the adult skin tool.
    const parentSkin = graph.nodes.find((n) => n.actorId === "parent_g1_v1" && n.stepId === "case_skin")!;
    expect(parentSkin.unavailable).toBeUndefined();
    expect(parentSkin.tool).toContain("case-skin/build.py");
  });

  it("CH4: a safe child graph has no unavailable step and case hair colour reaches the station; an unsafe case refuses hair and skin; a grey case colour stays unset", { timeout: 120000 }, async () => {
    const safeChildScenario = () => {
      const scenario = g1Scenario();
      scenario["clinicalObjectives"] = [
        "Explain to the child what the exam involves and ask the child for their agreement before the exam steps",
        "Assess breathing",
      ];
      scenario["clinical"] = {
        historyGiver: "both",
        examination: ["Listen to the child's chest"],
        history: ["History from parent and child"],
      };
      const actors = scenario["actors"] as Array<Record<string, unknown>>;
      const child = actors[0]!;
      const phenotype = child["phenotype"] as Record<string, unknown>;
      phenotype["age"] = 8;
      phenotype["gender_presentation"] = "female_child";
      phenotype["skin_tone"] = "warm_light_child";
      phenotype["hair_color"] = "light_brown";
      phenotype["height_cm"] = 125;
      phenotype["weight_kg"] = 26;
      phenotype["bmi"] = 16.6;
      phenotype["build"] = "average";
      phenotype["body_profile"] = "pediatric_school_age";
      phenotype["garmentLayers"] = [
        "short_sleeve_exam_tshirt",
        "elvs_jeans_straight_leg",
        "toigo_mj_cloth_shoes",
      ];
      child["communicationProfile"] = {
        communicativeness: "Answers short concrete questions in age-appropriate plain words",
        adverseResponse: "Gives shorter answers",
        culturalLanguageNotes: ["child-centered language"],
      };
      actors.push({
        actorId: "parent_g1_v1",
        role: "family",
        displayName: "G1 Parent",
        phenotype: {
          age: 36,
          gender_presentation: "adult_female",
          skin_tone: "warm_light",
          hair_color: "black",
          eye_color: "brown",
          height_cm: 165,
          bmi: 24,
          build: "average_adult",
          body_profile: "adult_standard",
        },
      });
      (scenario["governance"] as Record<string, unknown>)["requiredReviewerRoles"] = ["pediatrician", "clinician"];
      return scenario;
    };

    // Safe child: no unavailable step anywhere for the child actor, and the
    // case hair colour reaches the strand_hair node as a menu choice.
    const safe = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch4-safechild-")),
      scenario: safeChildScenario(),
    });
    const safeHair = safe.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "strand_hair")!;
    expect(safeHair.unavailable).toBeUndefined();
    expect(safe.nodes.filter((n) => n.actorId === G1_ACTOR).every((n) => n.unavailable === undefined)).toBe(true);
    const colourView = safeHair.params.find((p) => p.dest === "colour")!;
    expect(colourView.value).toBe("light brown");
    expect(colourView.chooseAgain).toBeUndefined();
    expect(colourView.choices).toContain("light brown");
    expect(colourView.choices).not.toContain("grey");
    expect(colourView.choices).not.toContain("silver");
    expect(colourView.choices).not.toContain("white");
    // Style: the case states none, so it stays unset with the girl menu's
    // choices (high ponytail withheld) — never silently swapped.
    const styleView = safeHair.params.find((p) => p.dest === "style-id")!;
    expect(styleView.value).toBeNull();
    expect(styleView.choices).toContain("straight-shoulder-side-part");
    expect(styleView.choices).not.toContain("ponytail-high");

    // Unsafe child (no stated weight): hair and skin both refuse in plain
    // words naming the broken rule; the bake stays buildable.
    const unsafeScenario = safeChildScenario();
    delete (((unsafeScenario["actors"] as Array<Record<string, unknown>>)[0]!["phenotype"]) as Record<string, unknown>)["weight_kg"];
    const unsafe = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch4-unsafechild-")),
      scenario: unsafeScenario,
    });
    const unsafeHair = unsafe.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "strand_hair")!;
    expect(unsafeHair.unavailable).toContain("Hair is refused for this child.");
    expect(unsafeHair.unavailable).toContain("CH1.R8");
    expect(unsafeHair.state.kind).toBe("unavailable");
    const unsafeSkin = unsafe.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "case_skin")!;
    expect(unsafeSkin.unavailable).toContain("Case skin is refused for this child.");
    expect(unsafe.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!.unavailable).toBeUndefined();

    // A grey case hair colour for a child is shown unset (choose again),
    // never swapped to a natural colour silently.
    const greyScenario = safeChildScenario();
    (((greyScenario["actors"] as Array<Record<string, unknown>>)[0]!["phenotype"]) as Record<string, unknown>)["hair_color"] = "grey";
    const grey = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-ch4-greychild-")),
      scenario: greyScenario,
    });
    const greyHair = grey.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "strand_hair")!;
    const greyColour = greyHair.params.find((p) => p.dest === "colour")!;
    expect(greyColour.value).toBeNull();
    expect(greyColour.chooseAgain).toBe(true);
    // The graph itself is still buildable (safe case): the unset colour is a
    // pick to make, not an unavailable step.
    expect(greyHair.unavailable).toBeUndefined();
  });

  it("CH2c: an adult stem actor on the non-supplied loop keeps runnable skin and bake (stamps are child/invalid-only)", { timeout: 120000 }, async () => {
    const graph = await compileRecipeGraph(SCENARIO, { runDir: mkdtempSync(join(tmpdir(), "rg-ch2c-stemadult-")) });
    const skin = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "case_skin")!;
    expect(skin).toBeDefined();
    expect(skin.unavailable).toBeUndefined();
    const bake = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake")!;
    expect(bake.unavailable).toBeUndefined();
  });

  it("K4 gown pose gate: lying offered, chair not offered, a gown ask for a seated/standing patient refused", { timeout: 120000 }, async () => {
    const withPlacement = (supportSurface: string, picks: Array<Record<string, unknown>> = []) => {
      const scenario = g1Scenario(picks);
      const actor = (scenario["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      actor["placement"] = { supportSurface };
      return scenario;
    };
    const upperOf = (graph: Awaited<ReturnType<typeof compileRecipeGraph>>) =>
      graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!
        .params.find((p) => p.dest === "upper_mhclo")!;

    // Lying on a stretcher: the gown is offered (labelled from the table).
    const lying = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-k4-gown-lying-")),
      scenario: withPlacement("stretcher"),
    });
    expect(upperOf(lying).choices ?? []).toContain("hospital_gown");
    expect(upperOf(lying).choiceLabels?.["hospital_gown"]).toBe("Hospital gown");

    // Seated on a chair: not in the choices.
    const seated = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-k4-gown-chair-")),
      scenario: withPlacement("chair"),
    });
    expect(upperOf(seated).choices ?? []).not.toContain("hospital_gown");

    // A recipe asking for the gown while seated or standing (walking
    // staging: supportSurface none) is refused with a plain sentence.
    const gownPick = [{ targetId: G1_ACTOR, stepId: "mpfb_bake", param: "upper_mhclo", value: "hospital_gown", source: "person", kept: true }];
    await expect(compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-k4-gown-chairpick-")),
      scenario: withPlacement("chair", gownPick),
    })).rejects.toThrow(/sits on a chair/);
    await expect(compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-k4-gown-nonepick-")),
      scenario: withPlacement("none", gownPick),
    })).rejects.toThrow(/not lying on one/);

    // The gown asked through the phenotype garmentLayers is refused too.
    const layers = withPlacement("chair");
    (((layers["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["phenotype"] as Record<string, unknown>)["garmentLayers"] = ["hospital_gown"];
    await expect(compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-k4-gown-layers-")),
      scenario: layers,
    })).rejects.toThrow(/sits on a chair/);
  });

  it("K4: room changed after the gown was chosen refuses, never bakes silently", { timeout: 120000 }, async () => {
    const gownPick = [{ targetId: G1_ACTOR, stepId: "mpfb_bake", param: "upper_mhclo", value: "hospital_gown", source: "person", kept: true }];
    const before = g1Scenario(gownPick);
    const actorBefore = (before["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    actorBefore["placement"] = { supportSurface: "stretcher" };
    const ok = await compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-k4-gown-before-")),
      scenario: before,
    });
    expect(upperOf2(ok)).toContain("hospital_gown");
    function upperOf2(graph: Awaited<ReturnType<typeof compileRecipeGraph>>): string {
      const v = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!
        .params.find((p) => p.dest === "upper_mhclo")!.value;
      return String(v);
    }
    // Room changed afterwards: a chair room (telehealth) with the patient
    // seated on a chair. The earlier gown choice must refuse plainly.
    const after = g1Scenario(gownPick);
    const actorAfter = (after["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    actorAfter["placement"] = { supportSurface: "chair" };
    (after["environment"] as Record<string, unknown>)["environmentId"] = "telehealth_home_visit_v1";
    await expect(compileRecipeGraph(G1_ID, {
      runDir: mkdtempSync(join(tmpdir(), "rg-k4-gown-after-")),
      scenario: after,
    })).rejects.toThrow(/sits on a chair/);
  });

  it("K5: a picked hospital gown builds through gown_fit; the bake carries the host dress, never the gown token", { timeout: 120000 }, async () => {
    const scenario = g1Scenario([
      { targetId: G1_ACTOR, stepId: "mpfb_bake", param: "upper_mhclo", value: "hospital_gown", source: "person", kept: true },
      { targetId: G1_ACTOR, stepId: "mpfb_bake", param: "shoe_mhclo", value: "toigo_mj_cloth_shoes", source: "person", kept: true },
    ]);
    ((scenario["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["placement"] = { supportSurface: "stretcher" };
    const runDir = mkdtempSync(join(tmpdir(), "rg-k5-gown-"));
    const graph = await compileRecipeGraph(G1_ID, { runDir, scenario });
    const nodes = graph.nodes.filter((n) => n.actorId === G1_ACTOR);
    expect(nodes.map((n) => n.stepId)).toEqual([
      "anny_guide",
      "mpfb_bake",
      "gown_fit",
      "case_skin",
      "garment_refit",
      "teeth_swap",
      "eye_texture",
      "skin_high",
      "strand_hair",
      "cast_bind_check",
      "humanoid_lod",
      // PHY9: the lying patient also settles onto the stretcher.
      "resting_pose",
    ]);

    const bake = nodes.find((n) => n.stepId === "mpfb_bake")!;
    // The bake command never contains the gown token: it carries the fixed
    // host dress (crudegown), no trousers, and the shoe stays.
    expect(bake.command.join(" ")).not.toContain("hospital_gown");
    expect(bake.command.join(" ")).toContain("crudegown.mhclo");
    expect(bake.command).not.toContain("--lower-mhclo");
    expect(bake.command).toContain("--shoe-mhclo");
    // The view still shows the pick, so the page reads "Hospital gown".
    const upper = bake.params.find((p) => p.dest === "upper_mhclo")!;
    expect(upper.value).toBe("hospital_gown");
    expect(upper.origin).toBe("override");
    expect(upper.choiceLabels?.["hospital_gown"]).toBe("Hospital gown");

    const gown = nodes.find((n) => n.stepId === "gown_fit")!;
    expect(gown.tool).toBe("tools/openclinxr/asset-pipeline/makeclothes/hospital_gown.py");
    expect(gown.command.join(" ")).toContain("Scrub_Shirt.mhclo");
    expect(gown.command.join(" ")).toContain("crudegown.mhclo");
    expect(gown.params.find((p) => p.dest === "top_mhclo")!.value).toContain("Scrub_Shirt.mhclo");
    expect(gown.params.find((p) => p.dest === "skirt_mhclo")!.value).toContain("crudegown.mhclo");
    // DR1: the gown tool calls the generic drape step with named fabric +
    // support surface; a renamed flag or lost bind fails here.
    expect(gown.params.find((p) => p.dest === "fabric")!.value).toBe("cotton_gown");
    expect(String(gown.params.find((p) => p.dest === "support_glb")!.value)).toContain("hospital-bed-sketchfab-ccby.glb");
    expect(gown.params.find((p) => p.dest === "support_token")!.value).toBe("mattress");
    // --fabric/--support-token equal the tool's argparse defaults, so the
    // compiled command omits them (the params above are the pin); the
    // non-default support path must reach the command.
    expect(gown.command.join(" ")).toContain("--support-glb");
    // DR1: drape tool + pose source are command tokens so recipe stamps hash them.
    expect(gown.command.join(" ")).toContain("drape_garment.py");
    expect(gown.command.join(" ")).toContain("supine-pose.ts");

    // case_skin reads the gown GLB, never the bake directly.
    const skin = nodes.find((n) => n.stepId === "case_skin")!;
    expect(skin.params.find((p) => p.dest === "glb")!.value).toBe(gown.outputs[0]!.resolvedPath);
    const intoSkin = graph.edges.filter((e) => e.to === skin.nodeId);
    expect(intoSkin.map((e) => e.from)).toEqual([gown.nodeId]);
    const intoGown = graph.edges.filter((e) => e.to === gown.nodeId);
    expect(intoGown.map((e) => e.from)).toEqual([bake.nodeId]);
  });

  it("K5: without a gown pick there is no gown_fit node and case_skin reads the bake (graph unchanged)", { timeout: 120000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-k5-nogown-"));
    const graph = await compileRecipeGraph(G1_ID, { runDir, scenario: g1Scenario() });
    const nodes = graph.nodes.filter((n) => n.actorId === G1_ACTOR);
    expect(nodes.map((n) => n.stepId)).toEqual([
      "anny_guide",
      "mpfb_bake",
      "case_skin",
      "garment_refit",
      "teeth_swap",
      "eye_texture",
      "skin_high",
      "strand_hair",
      "cast_bind_check",
      "humanoid_lod",
    ]);
    const bake = nodes.find((n) => n.stepId === "mpfb_bake")!;
    const skin = nodes.find((n) => n.stepId === "case_skin")!;
    expect(skin.params.find((p) => p.dest === "glb")!.value).toBe(bake.outputs[0]!.resolvedPath);
    // The 4K pack is stamped with its helper scripts too, so changing one of them rebuilds it.
    const high = nodes.find((n) => n.stepId === "skin_high")!;
    expect(high.toolSha256).not.toBe(describeTool(high.tool).toolSha256);
    expect(graph.edges.filter((e) => e.to === skin.nodeId).map((e) => e.from)).toEqual([bake.nodeId]);

    // Shipped cases: no gown pick, no gown_fit node anywhere.
    const shipped = await compileRecipeGraph(SCENARIO, {
      runDir: mkdtempSync(join(tmpdir(), "rg-k5-shipped-")),
      overrides: NO_OVERRIDES,
    });
    expect(shipped.nodes.some((n) => n.stepId === "gown_fit")).toBe(false);
  });

  it("K6: a no-gown build compiles to the same steps, order and commands whether or not the gown was ever an option", { timeout: 120000 }, async () => {
    // Same case, same picks (none), same runDir: (a) lying on a stretcher,
    // where hospital_gown IS one of the offered upper choices but is not
    // picked; (b) seated on a chair, where it is never offered. Offering
    // the gown must not change a single command of the no-gown build.
    const runDir = mkdtempSync(join(tmpdir(), "rg-k6-nogown-identity-"));
    const withPlacement = (supportSurface: string) => {
      const scenario = g1Scenario();
      const actor = (scenario["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
      actor["placement"] = { supportSurface };
      return scenario;
    };
    const upperOf = (graph: Awaited<ReturnType<typeof compileRecipeGraph>>) =>
      graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!
        .params.find((p) => p.dest === "upper_mhclo")!;
    const offered = await compileRecipeGraph(G1_ID, { runDir, scenario: withPlacement("stretcher") });
    const never = await compileRecipeGraph(G1_ID, { runDir, scenario: withPlacement("chair") });
    // The premise: the gown really was an option in (a) and never in (b).
    expect(upperOf(offered).choices ?? []).toContain("hospital_gown");
    expect(upperOf(never).choices ?? []).not.toContain("hospital_gown");
    // The identity: same actor steps, same order, same commands, no gown_fit.
    // PHY9 scoping: the resting_pose command legitimately follows the
    // placement (stretcher/supine vs chair/seated), so the identity covers
    // the person chain up to humanoid_lod; the resting pose is asserted to
    // differ by support instead of being silently placement-independent.
    const actorShape = (graph: Awaited<ReturnType<typeof compileRecipeGraph>>) =>
      graph.nodes
        .filter((n) => n.actorId === G1_ACTOR && n.stepId !== "resting_pose")
        .map((n) => ({ stepId: n.stepId, command: n.command }));
    expect(actorShape(offered).map((n) => n.stepId)).not.toContain("gown_fit");
    expect(actorShape(offered)).toEqual(actorShape(never));
    const restingOf = (graph: Awaited<ReturnType<typeof compileRecipeGraph>>) =>
      graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "resting_pose")!;
    expect(restingOf(offered).params.find((p) => p.dest === "support_kind")?.value).toBe("stretcher");
    expect(restingOf(offered).params.find((p) => p.dest === "posture")?.value).toBe("supine");
    expect(restingOf(never).params.find((p) => p.dest === "support_kind")?.value).toBe("chair");
    expect(restingOf(never).params.find((p) => p.dest === "posture")?.value).toBe("seated");
  });

  // K6 §4d: the compiled gown_fit command must really RUN hospital_gown.py.
  // The fixture is the tracked shipped MPFB gown-inspect GLB (a real body
  // with a real skin/joints, 11 MB) copied to a temp dir; only --glb/--out
  // are swapped, every other compiled flag is executed verbatim, so a
  // wrong flag name in gown-fit.ts fails here instead of in production.
  const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
  const GOWN_CACHE_READY =
    existsSync(join(REPO_ROOT, ".openclinxr-local/provider-cache/garments/sources/makehuman-community-scrub-shirt/Scrub_Shirt.mhclo")) &&
    existsSync(join(REPO_ROOT, ".openclinxr-local/provider-cache/garments/sources/makehuman-community-crude-gown/crudegown.mhclo"));

  it.skipIf(!GOWN_CACHE_READY)(
    "K6: the compiled gown_fit command runs hospital_gown.py on a fixture GLB",
    // DR2: the longer front hem drapes in 278-310s sim time on the recipe
    // bodies (measured in the DR2 runs), over the old 240s exec cap; the
    // operator sim budget is 600s. Assertions unchanged.
    { timeout: 700000 },
    async () => {
      const scenario = g1Scenario([
        { targetId: G1_ACTOR, stepId: "mpfb_bake", param: "upper_mhclo", value: "hospital_gown", source: "person", kept: true },
        { targetId: G1_ACTOR, stepId: "mpfb_bake", param: "shoe_mhclo", value: "toigo_mj_cloth_shoes", source: "person", kept: true },
      ]);
      ((scenario["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>)["placement"] = { supportSurface: "stretcher" };
      const runDir = mkdtempSync(join(tmpdir(), "rg-k6-gown-exec-"));
      const graph = await compileRecipeGraph(G1_ID, { runDir, scenario });
      const gown = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "gown_fit")!;
      const fixtureSrc = join(REPO_ROOT, "apps/ui-xr/public/generated-humanoids/mpfb-gown-inspect.glb");
      const fixtureGlb = join(runDir, "fixture.glb");
      copyFileSync(fixtureSrc, fixtureGlb);
      const outGlb = join(runDir, "gown-out.glb");
      const command = [...gown.command];
      const swapAfter = (flag: string, value: string) => {
        const at = command.indexOf(flag);
        expect(at, `compiled gown_fit command carries ${flag}`).toBeGreaterThanOrEqual(0);
        command[at + 1] = value;
      };
      swapAfter("--glb", fixtureGlb);
      swapAfter("--out", outGlb);
      // Throws on any nonzero exit: a renamed/removed flag fails the test.
      execFileSync(command[0]!, command.slice(1), { cwd: REPO_ROOT, timeout: 600_000, stdio: "pipe" });
      const bytes = readFileSync(outGlb);
      const jsonLen = bytes.readUInt32LE(12);
      const doc = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString("utf8")) as {
        meshes: Array<{ name?: string }>;
      };
      const names = doc.meshes.map((m) => m.name ?? "");
      expect(names.some((n) => n.startsWith("openclinxr_real_garment_hospital_gown_mpfb_"))).toBe(true);
      expect(names.some((n) => n.includes("declared_upper"))).toBe(false);
    },
  );

  it("eye, bind-check and LOD step arguments on the saved-case route (G2-5g)", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-g1-finishargs-"));
    const scenario = g1Scenario();
    const graph = await compileRecipeGraph(G1_ID, { runDir, scenario });
    const stem = `${G1_ID}__v2__${G1_ACTOR}`;
    const flagVal = (cmd: string[], flag: string): string | undefined => {
      const at = cmd.indexOf(flag);
      return at >= 0 ? cmd[at + 1] : undefined;
    };
    const eye = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "eye_texture")!;
    const eyeGlb = join(runDir, stem, "eye_texture", `${stem}.glb`);
    expect(flagVal(eye.command, "--glb")).toBe(eyeGlb);
    expect(flagVal(eye.command, "--colour")).toBe("brown");

    const bind = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "cast_bind_check")!;
    // cast_bind_check takes the GLB positionally (its parser's only positional).
    expect(bind.command).toContain(eyeGlb);
    expect(flagVal(bind.command, "--json")).toBe(join(runDir, stem, "cast_bind_check", "report.json"));

    const lod = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "humanoid_lod")!;
    expect(flagVal(lod.command, "--source")).toBe(eyeGlb);
    expect(flagVal(lod.command, "--out")).toBe(join(runDir, stem, "humanoid_lod", "catalog"));

    // G2-5d: the saved-case room build must not publish runtime files.
    // LAY1: room_layout now precedes room_chain in the room family; the
    // built room is room_chain's node.
    const room = graph.nodes.find((n) => n.stepId === "room_chain")!;
    expect(room.command).toContain("--no-promote");
  });

  it("the Blender env override reaches only the saved-case route (G2-5e)", { timeout: 120000 }, async () => {
    const prev = process.env["OPENCLINXR_BLENDER_53"];
    process.env["OPENCLINXR_BLENDER_53"] = "/opt/Example/Blender-5.3.app/Contents/MacOS/Blender";
    try {
      const saved = await compileRecipeGraph(G1_ID, {
        runDir: mkdtempSync(join(tmpdir(), "rg-g1-blenderenv-")),
        scenario: g1Scenario(),
      });
      const savedMpfb = saved.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
      expect(savedMpfb.command[0]).toBe("/opt/Example/Blender-5.3.app/Contents/MacOS/Blender");

      const builtin = await compileRecipeGraph(SCENARIO, {
        runDir: mkdtempSync(join(tmpdir(), "rg-builtin-blenderenv-")),
        overrides: NO_OVERRIDES,
      });
      const builtinMpfb = builtin.nodes.find((n) => n.stepId === "mpfb_bake")!;
      // Shipped people's command hashes must not move when the env is set.
      expect(builtinMpfb.command[0]).toBe("blender");
      // G2-5d: the shipped-cast room route keeps publishing (no --no-promote).
      const builtinRoom = builtin.nodes.find((n) => n.stepId === "room_chain")!;
      expect(builtinRoom.command).not.toContain("--no-promote");
    } finally {
      if (prev === undefined) delete process.env["OPENCLINXR_BLENDER_53"];
      else process.env["OPENCLINXR_BLENDER_53"] = prev;
    }
  });

  it("old saved hair values are Choose again, never silently mapped or emitted", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-g1-oldhair-"));
    const scenario = g1Scenario([
      { targetId: G1_ACTOR, stepId: "mpfb_bake", param: "hair_style", value: "toigo_blunt_bob", source: "ai", kept: false },
      { targetId: G1_ACTOR, stepId: "strand_hair", param: "style-id", value: "toigo_blunt_bob", source: "ai", kept: false },
      { targetId: G1_ACTOR, stepId: "strand_hair", param: "colour", value: "#5a4233", source: "ai", kept: false },
    ]);
    const graph = await compileRecipeGraph(G1_ID, { runDir, scenario });
    const strand = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "strand_hair")!;
    const style = strand.params.find((p) => p.dest === "style-id")!;
    const colour = strand.params.find((p) => p.dest === "colour")!;
    expect(style.chooseAgain).toBe(true);
    expect(style.value).toBeNull();
    expect(colour.chooseAgain).toBe(true);
    expect(colour.value).toBeNull();
    expect(strand.command).not.toContain("--style-id");
    expect(strand.command).not.toContain("#5a4233");
    const mpfb = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!;
    expect(mpfb.command[mpfb.command.indexOf("--hair-style") + 1]).toBe("none");
  });

  it("G2-5f: through compile + run-nodes, a hair colour change re-runs only the hair step", { timeout: 240000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-g1-reuse-"));
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
    // Stand-in command: logs its step, writes every declared output.
    const standin = join(runDir, "standin.mjs");
    writeFileSync(
      standin,
      [
        'import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";',
        'import { dirname, join } from "node:path";',
        "const [stepId, variant, ...outputs] = process.argv.slice(2);",
        'appendFileSync(join(dirname(process.argv[1]), "exec.log"), stepId + "\\n");',
        "for (const out of outputs) {",
        '  if (/\\.(glb|json|png|cxrhair|txt)$/.test(out)) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, `${stepId}:${variant}`); }',
        '  else { mkdirSync(out, { recursive: true }); writeFileSync(join(out, "manifest.json"), "{}"); }',
        "}",
        "",
      ].join("\n"),
    );
    const execLog = join(runDir, "exec.log");
    const withStandins = (graph: Awaited<ReturnType<typeof compileRecipeGraph>>) => ({
      ...graph,
      nodes: graph.nodes.map((n) => {
        if (n.actorId !== G1_ACTOR || n.stepId === "anny_guide") return n;
        const variant =
          n.stepId === "strand_hair" ? String(n.params.find((p) => p.dest === "colour")?.value ?? "") : "same";
        return {
          ...n,
          command: ["node", standin, n.stepId, variant, ...n.outputs.map((o) => o.resolvedPath)],
        };
      }),
    });
    const waitDone = async (runner: RunManager, runId: string) => {
      const deadline = Date.now() + 120000;
      for (;;) {
        const rec = runner.getRun(G1_ID, runId);
        if (rec !== undefined && rec.status !== "running") return rec;
        if (Date.now() > deadline) throw new Error("stand-in run did not finish");
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    const executed = (): string[] =>
      existsSync(execLog) ? readFileSync(execLog, "utf8").split("\n").filter((l) => l.length > 0) : [];

    const scenario1 = g1Scenario();
    const graph1 = withStandins(await compileRecipeGraph(G1_ID, { runDir, scenario: scenario1 }));
    const bakeId = graph1.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "mpfb_bake")!.nodeId;
    const first = new RunManager({ repoRoot });
    const run1 = first.startRun(G1_ID, graph1, bakeId);
    const rec1 = await waitDone(first, run1.runId);
    expect(rec1.status).toBe("ok");
    expect(executed()).toEqual([
      "mpfb_bake",
      "case_skin",
      "garment_refit",
      "teeth_swap",
      "eye_texture",
      "skin_high",
      "strand_hair",
      "cast_bind_check",
      "humanoid_lod",
    ]);

    // Hair colour change only: recompile, swap in the same stand-ins.
    writeFileSync(execLog, "");
    const scenario2 = g1Scenario();
    const actor2 = (scenario2["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    (actor2["phenotype"] as Record<string, unknown>)["hair_color"] = "brown";
    const graph2 = withStandins(await compileRecipeGraph(G1_ID, { runDir, scenario: scenario2 }));
    const second = new RunManager({ repoRoot });
    const run2 = second.startRun(G1_ID, graph2, bakeId);
    const rec2 = await waitDone(second, run2.runId);
    expect(rec2.status).toBe("ok");
    // Only the hair step executed. What follows it (bind check, LOD) reads
    // the eye GLB, not the hair outputs, so it stays built from run 1.
    expect(executed()).toEqual(["strand_hair"]);
    const byStep = new Map(rec2.nodes.map((n) => [n.nodeId, n.status]));
    expect(byStep.get(bakeId)).toBe("reused");
    expect(byStep.get(graph2.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "cast_bind_check")!.nodeId)).toBe("reused");
    expect(byStep.get(graph2.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "humanoid_lod")!.nodeId)).toBe("reused");
  });

  it("a missing eye colour stays missing on the supplied route (no brown stand-in)", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-g1-noeye-"));
    const scenario = g1Scenario();
    const actor = (scenario["actors"] as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    delete (actor["phenotype"] as Record<string, unknown>)["eye_color"];
    const graph = await compileRecipeGraph(G1_ID, { runDir, scenario });
    const eye = graph.nodes.find((n) => n.actorId === G1_ACTOR && n.stepId === "eye_texture")!;
    expect(eye.params.find((p) => p.dest === "colour")!.value).toBeNull();
    expect(eye.command).not.toContain("--colour");
  });
});

describe("recordedArgvValues (shipped provenance argv)", () => {
  it("reads Aisha's recorded bake argv; the graph emits it", { timeout: 60000 }, async () => {
    const graph = await compileRecipeGraph(SCENARIO, {
      runDir: mkdtempSync(join(tmpdir(), "rg-recorded-")),
      overrides: { schema: "openclinxr.recipe-overrides.v1", actors: {} },
    });
    const mpfb = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake")!;
    const view = (dest: string) => mpfb.params.find((p) => p.dest === dest)!;
    expect(view("pregnancy_weight")).toMatchObject({ value: 1.48, origin: "recorded" });
    expect(view("pregnancy_from_reference")).toMatchObject({ value: true, origin: "recorded" });
    expect(String(view("lower_mhclo").value)).toMatch(/elvs_jeans_bootcut\.mhclo$/);
    // The recorded "{out}" placeholder never replaces the node's own output.
    expect(view("output").origin).toBe("bind");
    expect(mpfb.command[mpfb.command.indexOf("--pregnancy-weight") + 1]).toBe("1.48");
    // Case binds still win over the recording.
    expect(view("skin_tone").origin).toBe("case");
    // The tool refuses --pregnancy-weight with --pregnancy-weeks: weeks stays
    // shown (case 34) but is not passed.
    expect(view("pregnancy_weeks")).toMatchObject({ value: 34, origin: "case", suppressedBy: "pregnancy_weight" });
    expect(mpfb.command).not.toContain("--pregnancy-weeks");
    // Blender exits non-zero when the script raises.
    expect(mpfb.command.slice(0, 5)).toEqual(["blender", "--background", "--python-exit-code", "1", "--python"]);
  });

  it("matches only the step's tool, takes the last record, skips placeholders", () => {
    const desc = describeTool(mpfbBakeStep.tool);
    const dir = mkdtempSync(join(tmpdir(), "rg-recorded-sidecar-"));
    const write = (doc: unknown) => writeFileSync(join(dir, "s.provenance.json"), JSON.stringify(doc));
    const step = { ...mpfbBakeStep, recordedArgv: { sidecar: `${dir}/{stem}.provenance.json` } };
    write({
      a: { tool: mpfbBakeStep.tool, argv: ["--pregnancy-weight", "1.1"] },
      b: { tool: "tools/other.py", argv: ["--pregnancy-weight", "9"] },
      c: { tool: mpfbBakeStep.tool, argv: ["--output", "{out}", "--pregnancy-weight", "1.3", "--hair-style", "{style}"] },
    });
    const got = recordedArgvValues(step, desc, { stem: "s" });
    expect([...got.entries()]).toEqual([["pregnancy_weight", 1.3]]);
    // Counterweight: no sidecar -> nothing recorded, never a throw.
    expect(recordedArgvValues(step, desc, { stem: "absent" }).size).toBe(0);
  });
});

describe("strandHairColourLabels (S1d: one label table, exported for the recipe graph)", () => {
  it("derives hex->plain label from the package HAIR_LABELS (no second table)", () => {
    for (const c of HAIR_LABELS.colours) {
      expect(strandHairColourLabels[c.materialHex]).toBe(c.name === "gray" ? "Grey" : c.label);
    }
    expect(strandHairColourLabels["#ffd1a0"]).toBe("Light brown");
  });
});
