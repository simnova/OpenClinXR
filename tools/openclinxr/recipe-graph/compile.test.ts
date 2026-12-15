import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProductionStationId } from "../../../packages/openclinxr/factory-station-core/src/catalog-mod.js";
import { factoryStationSchemas } from "../../../packages/openclinxr/factory-station-core/src/catalog-mod.js";
import { buildActorPhenotypeExport } from "../../../packages/openclinxr/scenario-fixtures/src/actor-phenotype-export.js";
import { assertBindDests, compileRecipeGraph, resolveScenarioEquipment } from "./compile.js";
import { describeTool } from "./describe.js";
import { equipmentGenerateStep } from "./steps/equipment-generate.js";
import { mpfbBakeStep } from "./steps/mpfb-bake.js";
import { roomChainStep } from "./steps/room-chain.js";

const SCENARIO = "ob_headache_preeclampsia_triage_v1";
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
      const started = Date.now();
      const graph = await compileRecipeGraph(SCENARIO, { runDir });
      const elapsed = Date.now() - started;
      // eslint-disable-next-line no-console
      console.log(`compile ${SCENARIO} took ${elapsed} ms (${graph.nodes.length} nodes, ${graph.edges.length} edges)`);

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

      expect(elapsed).toBeLessThan(20000);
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
    const graph = await compileRecipeGraph(SCENARIO, { runDir });
    const mpfb = graph.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake");
    expect(mpfb).toBeDefined();
    for (const dest of ["lower_mhclo", "shoe_mhclo"]) {
      const view = mpfb!.params.find((p) => p.dest === dest);
      expect(view).toBeDefined();
      expect(view!.value).not.toBeNull();
      expect(view!.origin).toBe("table");
    }
    expect(mpfb!.command).not.toContain("--lower-mhclo");
    expect(mpfb!.command).not.toContain("--shoe-mhclo");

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

  it("D2: every step owns its output; in-place nodes copy from the upstream edge", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-d2-"));
    const graph = await compileRecipeGraph(SCENARIO, { runDir });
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
      const edge = graph.edges.find((e) => {
        if (e.to !== node.nodeId) return false;
        const from = byId.get(e.from);
        const out = from?.outputs.find((o) => o.name === e.fromOutput);
        return out?.resolvedPath === node.copyBefore!.from;
      });
      expect(edge).toBeDefined();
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
    const plain = await compileRecipeGraph(SCENARIO, { runDir });
    expect(plain.edges.filter((e) => e.toInput === "reference")).toEqual([]);
    const mpfbPlain = plain.nodes.find((n) => n.stem === "mpfb-ob-patient-aisha" && n.stepId === "mpfb_bake");
    expect(mpfbPlain!.command).not.toContain("--reference");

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
    }]);
    // Edge only: the flag value stays the id.
    const flagAt = mpfb!.command.indexOf("--reference");
    expect(flagAt).toBeGreaterThan(-1);
    expect(mpfb!.command[flagAt + 1]).toBe("peds_nurse_kevin");
  });

  it("T5: OB room attaches by environmentId; equipment has no exact-subject link", { timeout: 60000 }, async () => {
    const runDir = mkdtempSync(join(tmpdir(), "rg-steps-t5-"));
    const graph = await compileRecipeGraph(SCENARIO, { runDir });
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
      "../../../packages/openclinxr/scenario-fixtures/src/scenario-bank.js"
    ) as unknown as { scenarioBank: Array<Record<string, unknown>> };
    const ob = scenarioBank.find((s) => s["scenarioId"] === SCENARIO) as Record<string, unknown>;
    const { matched, unmatched } = resolveScenarioEquipment(ob);
    expect(matched).toEqual([]);
    expect(unmatched.length).toBeGreaterThan(0);
    expect(unmatched.map((u) => u.raw)).toContain("fetal monitor");
    expect(graph.nodes.filter((n) => n.family === "equipment")).toEqual([]);
  });
});
