import {
  affectedContext,
  type Check,
  fail,
  logMode,
  relevanceForTargets,
  runTurboBuild,
  tmpDir,
  workspacePackagesOrEmpty,
} from "../lib.js";

// Known case IDs, copied from the recorded rollup (not read from it: removing
// the input file must fail this check, and reading the file for the expectation
// would make an empty table pass).
const KNOWN_CASE_IDS = [
  "adult_abdominal_pain_v1",
  "clinic_abdominal_pain_interpreter_v1",
  "ed_chest_pain_priority_v1",
  "ed_chest_pain_priority_v2",
  "ed_stroke_alert_handoff_v1",
  "ob_headache_preeclampsia_triage_v1",
  "oncology_bad_news_family_v1",
  "peds_asthma_parent_anxiety_v1",
  "peds_fever_v1",
  "postop_fever_consult_pressure_v1",
  "primary_care_dyslipidemia_joint_pain_v1",
  "psych_suicidal_ideation_safety_v1",
  "stepdown_sepsis_nurse_escalation_v1",
  "telehealth_diabetes_health_literacy_v1",
  "ward_delirium_med_rec_v1",
];

/** The recorded rollup the route serves (packages/openclinxr/rest factory-run-table-routes). */
const FACTORY_RUN_ROLLUP_PREFIX = ".openclinxr/evidence/factory-run/";

type Table = { cases?: Array<{ caseId?: unknown }>; claimBoundary?: unknown; reason?: unknown };

async function fetchTable(app: { request: (path: string) => Response | Promise<Response> }): Promise<Table> {
  const response = await app.request("/internal/factory-run-table");
  if (response.status !== 200) fail(`factory-run-table status ${response.status}`);
  return (await response.json()) as Table;
}

function assertTable(table: Table): void {
  if (!Array.isArray(table.cases)) fail("factory-run-table has no cases array");
  const ids = table.cases.map((row) => row.caseId);
  for (const known of KNOWN_CASE_IDS) {
    if (!ids.includes(known)) fail(`known case ${known} missing from factory-run-table`);
  }
  if (typeof table.claimBoundary !== "string" || table.claimBoundary.length === 0) {
    fail("factory-run-table has no claim boundary");
  }
}

export const factoryTableCheck: Check = {
  name: "factory-table",
  risk: "The faculty table hides or misreports factory runs.",
  run: async () => {
    const ctx = affectedContext();
    if (ctx.base !== undefined && ctx.globalReason === undefined) {
      const packages = workspacePackagesOrEmpty();
      const rel =
        packages.length === 0
          ? { relevant: true, reason: "workspace graph unavailable; running" }
          : relevanceForTargets(ctx.changed, packages, ["@openclinxr/api", "@openclinxr/rest"], {
              extraPrefixes: [FACTORY_RUN_ROLLUP_PREFIX],
            });
      if (!rel.relevant) {
        logMode("factory-table", "skipped", `base=${ctx.base} changed=${ctx.changed.length} ${rel.reason}`);
        return;
      }
      logMode("factory-table", "affected", `base=${ctx.base} ${rel.reason}`);
      await runTurboBuild(["@openclinxr/api^..."], "factory-table");
    } else if (ctx.base !== undefined) {
      logMode("factory-table", "full", `base=${ctx.base} global change ${ctx.globalReason}`);
    } else {
      logMode("factory-table", "full", ctx.badBase ? `unusable affected base ${ctx.badBase}` : "no affected base");
    }
    // Lazy: apps/api pulls workspace dist, which only exists after the build check.
    const { createApiApp } = await import("@openclinxr/api");
    assertTable(await fetchTable(createApiApp()));
  },
  plant: async () => {
    // Planted break (PLAN Stage 1): the input file is gone, so the table is empty.
    const { registerFactoryRunTableRoutes } = await import("@openclinxr/rest");
    type Handler = (context: { json: (body: unknown) => Response }) => Promise<Response> | Response;
    // Throwing default (not null): TS 6 narrows a closure-assigned nullable to never after
    // the check, so there is no nullable to check. The message is unchanged.
    let handler: Handler = () => fail("route did not register");
    const stubApp = { get: (_path: string, route: Handler) => { handler = route; } };
    registerFactoryRunTableRoutes(stubApp as never, { repoRoot: () => tmpDir("spine-factory-table-plant-") });
    const response = await handler({
      json: (body: unknown) => new Response(JSON.stringify(body)),
    });
    let caught: string | null = null;
    try {
      assertTable((await response.json()) as Table);
    } catch (error) {
      caught = error instanceof Error ? error.message : String(error);
    }
    if (caught === null) fail("missing input file was NOT caught");
    if (!/missing from factory-run-table|has no cases array/.test(caught)) {
      fail(`missing input file was caught for the wrong reason (expected the empty-table assertion, got: ${caught})`);
    }
  },
};
