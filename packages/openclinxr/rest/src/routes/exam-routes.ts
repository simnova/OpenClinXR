import {
  assembleExamForm,
  createDefaultClinicalSkillsBlueprint,
  createExamTimingPlan,
  createStep2CsStyleSeedBlueprint,
  evaluateBlueprintScenarioReadiness,
  evaluateScenarioVersionDrift,
  STEP2CS_STATION_COUNT,
  selectExamStationScenarios,
} from "@openclinxr/exam-assembly";
import { hasFacultyAccess } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import {
  runAssembledExam,
  type ScenarioCatalogPort,
} from "@openclinxr/scenario-runtime";
import type { Hono } from "hono";
import { readJsonBody } from "../json-body.js";
import type { ApiAppContext } from "../api-app-context.js";
import { createSeedStationRunQueue, createSeedStationRunQueueSnapshot, isExamForm } from "../api-route-support.js";
import type { ApiAppVariables } from "../api-types.js";
import { buildExamAssemblyScenarioPool } from "@rest-lib/exam-assembly";

function stationTiming(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { doorwaySeconds, encounterSeconds, noteSeconds } = value as Record<string, unknown>;
  const seconds = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
  if (!seconds(doorwaySeconds) || !seconds(encounterSeconds) || !seconds(noteSeconds)) return null;
  return { doorwaySeconds, encounterSeconds, noteSeconds };
}

/** Exam domain routes (composition-root migration). */
export function registerExamRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { persistence } = ctx;

  app.get(routeById("default-exam-blueprint").path, async (context) => {
    // Multi-station pilot blueprint from the assembly pool (not the no-arg single-station default).
    const pool = await buildExamAssemblyScenarioPool(persistence);
    return context.json(createDefaultClinicalSkillsBlueprint(pool));
  });

  app.get(routeById("step2cs-seed-exam-blueprint").path, async (context) => {
    const pool = await buildExamAssemblyScenarioPool(persistence);
    return context.json(createStep2CsStyleSeedBlueprint(pool));
  });

  app.get(routeById("step2cs-seed-exam-blueprint-readiness").path, async (context) => {
    const pool = await buildExamAssemblyScenarioPool(persistence);
    const selected = selectExamStationScenarios(pool);
    return context.json(evaluateBlueprintScenarioReadiness(createStep2CsStyleSeedBlueprint(selected), selected));
  });

  app.get(routeById("step2cs-seed-exam-timing-plan").path, async (context) => {
    const pool = await buildExamAssemblyScenarioPool(persistence);
    return context.json(createExamTimingPlan(createStep2CsStyleSeedBlueprint(pool)));
  });

  app.get(routeById("step2cs-seed-station-run-queue").path, async (context) => {
    const pool = await buildExamAssemblyScenarioPool(persistence);
    return context.json(createSeedStationRunQueue(pool));
  });

  app.get(routeById("list-step2cs-seed-station-run-queue-snapshots").path, async (context) => {
    const pool = await buildExamAssemblyScenarioPool(persistence);
    const blueprintId = createStep2CsStyleSeedBlueprint(pool).blueprintId;
    return context.json(await Promise.resolve(persistence.listStationRunQueueSnapshots?.(blueprintId) ?? []));
  });

  app.post(routeById("create-step2cs-seed-station-run-queue-snapshot").path, async (context) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }
    const body = (await readJsonBody(context)) as {
      snapshotId?: unknown;
      createdAt?: unknown;
      reviewerId?: unknown;
    };
    const pool = await buildExamAssemblyScenarioPool(persistence);
    const snapshot = createSeedStationRunQueueSnapshot(body, pool);

    await persistence.saveStationRunQueueSnapshot?.(snapshot);
    return context.json(snapshot, 201);
  });

  app.post(routeById("create-exam-form").path, async (context) => {
    // Saving under an existing id replaces that exam, so a learner must never reach this.
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }
    // Multi-station pilot form from the assembly pool (not a hardcoded ED singleton).
    // Decisions (#108):
    // - Optional body.stationCount; default STEP2CS_STATION_COUNT (12).
    // - Blueprint slots from selectExamStationScenarios over the pool (includes drafts as slot
    //   definitions so breakAfterStationOrders stay consistent).
    // - Form scenarios: only status===approved members of that selection, in selection order.
    // - When approved count < slot count: assemble short form against the full multi-station
    //   blueprint (stationCount.ok false / assemblyIssues) — fail soft, not throw. Rejected:
    //   shrinking the blueprint to approved-only (hides incomplete capacity); including drafts
    //   (breaks approval gate); throwing when pool is short (breaks 1-approved pilot demos).
    const parsed: unknown = await readJsonBody(context);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return context.json({ error: "invalid_body" }, 400);
    }
    const body = parsed as { examFormId?: unknown; stationCount?: unknown; scenarioIds?: unknown; timing?: unknown };
    const timing = body.timing === undefined ? undefined : stationTiming(body.timing);
    if (timing === null) return context.json({ error: "invalid_exam_timing" }, 400);
    const { examFormId: requestedId = "form_openclinxr_pilot_001" } = body;
    // Exam codes and sign-in tokens trim the id, so a padded one could never be opened.
    const examFormId = typeof requestedId === "string" ? requestedId.trim() : "";
    if (examFormId.length === 0) return context.json({ error: "invalid_exam_form_id" }, 400);
    let pool = await buildExamAssemblyScenarioPool(persistence);
    // An explicit form keeps faculty order and uses the same approved, non-retired pool.
    const ids = body.scenarioIds;
    if (ids !== undefined) {
      if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !id.trim())
        || new Set(ids).size !== ids.length || (body.stationCount !== undefined && body.stationCount !== ids.length)) {
        return context.json({ error: "invalid_scenario_ids" }, 400);
      }
      const approved = new Map(pool.filter(s => s.status === "approved").map(s => [s.scenarioId, s]));
      pool = ids.flatMap(id => approved.get(id) ?? []);
      if (pool.length !== ids.length) return context.json({ error: "scenario_unavailable" }, 400);
    }
    const stationCount = Array.isArray(ids) ? ids.length :
      typeof body.stationCount === "number" && Number.isFinite(body.stationCount) && body.stationCount >= 1
        ? Math.floor(body.stationCount)
        : STEP2CS_STATION_COUNT;
    const blueprint = createDefaultClinicalSkillsBlueprint(pool, { stationCount });
    if (timing) blueprint.timing = { ...blueprint.timing, ...timing };
    const selected = selectExamStationScenarios(pool, stationCount);
    const approvedSelected = selected.filter((scenario) => scenario.status === "approved");
    const form = assembleExamForm({
      examFormId,
      blueprint,
      scenarios: approvedSelected,
    });
    await persistence.saveExamForm?.({ ...form, blueprint });
    return context.json(form, 201);
  });

  app.post(routeById("exam-form-rehearsal").path, async (context) => {
    const body = (await readJsonBody(context)) as { scenarioIds?: unknown };
    const scenarioIds = Array.isArray(body.scenarioIds)
      ? body.scenarioIds.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : [];
    if (scenarioIds.length === 0 || scenarioIds.length !== (body.scenarioIds as unknown[])?.length) {
      return context.json({ error: "invalid_scenario_ids", reason: "scenarioIds_required" }, 400);
    }
    const port: ScenarioCatalogPort = {};
    if (persistence.getAuthoredScenario) {
      port.getAuthoredScenario = persistence.getAuthoredScenario.bind(persistence);
    }
    try {
      const result = await runAssembledExam({
        learnerId: "rehearsal",
        scenarioIds,
        catalog: port,
        dryRun: true,
      });
      return context.json({
        rehearsal: true,
        isExamResult: false,
        note: "Rehearsal only — not an exam result. Stations were sequenced and their phase transitions planned; no learner session was created and nothing was stored.",
        examRunId: result.examRunId,
        formRunStatus: result.formRunStatus,
        stations: result.stations.map((station) => ({
          scenarioId: station.scenarioId,
          stationOrder: station.stationOrder,
          stationRunId: station.stationRunId,
          advanceReason: station.advanceReason,
          phaseTransitions: station.phaseTransitions,
        })),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "exam_rehearsal_failed";
      if (message.startsWith("Unknown scenario id:")) {
        return context.json({
          error: "unknown_scenario",
          scenarioId: message.slice("Unknown scenario id:".length).trim(),
          reason: message,
        }, 400);
      }
      if (message.includes("blocked")) {
        return context.json({ error: "exam_rehearsal_blocked", reason: message }, 400);
      }
      return context.json({ error: "exam_rehearsal_failed", reason: message }, 400);
    }
  });

  app.post(routeById("exam-form-version-drift").path, async (context) => {
    const body = (await readJsonBody(context)) as { form?: unknown };
    if (!isExamForm(body.form)) {
      return context.json({ error: "invalid_exam_form" }, 400);
    }

    const pool = await buildExamAssemblyScenarioPool(persistence);
    return context.json(evaluateScenarioVersionDrift(body.form, pool));
  });

  // Authored scenario persistence (control-plane). Registered after literal
  // /scenarios/ed-chest-pain* handlers so Hono prefers static learner routes.
}
