import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildActorPhenotypeExport } from "../../../packages/openclinxr/scenario-fixtures/src/actor-phenotype-export.js";
import { assertBindDests, compileRecipeGraph } from "./compile.js";
import { describeTool } from "./describe.js";
import { mpfbBakeStep } from "./steps/mpfb-bake.js";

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

      // Every param dest exists in the tool's own parser.
      for (const node of graph.nodes) {
        if (node.params.length === 0) continue;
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
});
