import { resolveSessionLearnerId } from "@openclinxr/auth";
import { dropActorMovementsForSession } from "../actor-movement-store.js";
import { routeById } from "@openclinxr/rest/route-catalog";
import {
  type AssembledStationContext,
  createDefaultScenarioRuntime,
  resolveScenarioById,
  type ScenarioCatalogPort,
  type ScenarioRuntime,
} from "@openclinxr/scenario-runtime";
import type { Context, Hono } from "hono";
import { readJsonBody } from "../json-body.js";
import type { ApiAppContext } from "../api-app-context.js";
import { persistTraceSnapshot, sessionErrorResponse } from "../api-route-support.js";
import { asRealTelemetryRecorder } from "../api-support.js";
import type { ApiAppVariables, ApiAssembledStationContext, ApiStartSessionRequest } from "../api-types.js";
import { createScenarioRuntimeDurableStoreFromApiPersistence } from "../runtime-durable-store.js";
import { stationRunOwnershipMiddleware } from "../station-run-access.js";

export function resolveSessionRuntime(ctx: ApiAppContext, stationRunId: string): ScenarioRuntime {
  return ctx.perSessionRuntime.get(stationRunId) ?? ctx.runtime;
}

export function registerSessionRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { persistence } = ctx;
  const endEncounterPath = "/sessions/:stationRunId/end-encounter";
  const startNotePath = "/sessions/:stationRunId/start-note";
  const requireRunOwnership = stationRunOwnershipMiddleware(ctx);
  app.use(endEncounterPath, requireRunOwnership);
  app.use(startNotePath, requireRunOwnership);
  app.post(routeById("start-session").path, (context) => handleStartStationSession(context, ctx));

  app.post(endEncounterPath, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as { atSecond?: number };
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);
    try {
      const summary = sessionRuntime.endEncounter(stationRunId, { atSecond: body.atSecond ?? 0 });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      // PHY12 fix 11: this session's exam movements (and their side/seed
      // state) are dropped when the session ends.
      dropActorMovementsForSession(ctx.actorMovements, stationRunId);
      for (const key of [...ctx.lastRaisedSideByActor.keys()]) {
        if (key.startsWith(`${stationRunId}:`)) ctx.lastRaisedSideByActor.delete(key);
      }
      for (const key of [...ctx.actorMovementRequestCounts.keys()]) {
        if (key.startsWith(`${stationRunId}:`)) ctx.actorMovementRequestCounts.delete(key);
      }
      return context.json(summary);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.post(startNotePath, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as { atSecond?: number };
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);
    try {
      const summary = sessionRuntime.startNote(stationRunId, { atSecond: body.atSecond ?? 0 });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      return context.json(summary);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });
}

export async function handleStartStationSession(
  context: Context<{ Variables: ApiAppVariables }>,
  ctx: ApiAppContext,
): Promise<Response> {
  const { runtime, persistence, telemetry, sessionOwners } = ctx;
  const body = (await readJsonBody(context)) as ApiStartSessionRequest;
  if (body.consentAccepted !== true) {
    asRealTelemetryRecorder(telemetry)?.incrementRun("failed");
    return context.json({ error: "consent_required" }, 400);
  }
  const identity = context.get("identity") as Parameters<typeof resolveSessionLearnerId>[0];
  const learnerId = resolveSessionLearnerId(identity, body.learnerId);
  if (learnerId.trim().length === 0) {
    asRealTelemetryRecorder(telemetry)?.incrementRun("failed");
    return context.json({ error: "learner_id_required" }, 400);
  }

  const assembledParse = parseAssembledStationContext(body.assembledStation);
  if (assembledParse.status === "invalid") {
    asRealTelemetryRecorder(telemetry)?.incrementRun("failed");
    return context.json({ error: assembledParse.error }, 400);
  }
  const assembledStation = assembledParse.status === "ok" ? assembledParse.context : undefined;
  if (body.scenarioId && assembledStation && body.scenarioId !== assembledStation.scenarioId) {
    asRealTelemetryRecorder(telemetry)?.incrementRun("failed");
    return context.json({ error: "assembled_station_scenario_mismatch" }, 400);
  }

  const resumeExamRunId = typeof body.resumeExamRunId === "string" ? body.resumeExamRunId.trim() : "";
  if (assembledStation && resumeExamRunId && resumeExamRunId !== assembledStation.examRunId) {
    asRealTelemetryRecorder(telemetry)?.incrementRun("failed");
    return context.json({ error: "exam_run_mismatch" }, 400);
  }

  // An exam-code learner token opens only its own exam (SIGN3): when the
  // assembled run is known here or in storage (a run started before a server
  // restart), its form must be the token's form.
  if (assembledStation && identity.examFormId !== undefined) {
    const knownRun = ctx.assembledExamRuns.get(assembledStation.examRunId)
      ?? await persistence.getAssembledExamRun?.(assembledStation.examRunId);
    if (knownRun && knownRun.examFormId !== identity.examFormId) {
      asRealTelemetryRecorder(telemetry)?.incrementRun("failed");
      return context.json({ error: "forbidden", reason: "exam_mismatch" }, 403);
    }
  }

  // A page reload opens the station again: its events and note must survive that.
  const scenarioId = body.scenarioId ?? assembledStation?.scenarioId;
  const open = resumeExamRunId && scenarioId
    ? findOpenSession(ctx, { examRunId: resumeExamRunId, scenarioId, learnerId })
    : undefined;
  if (open) {
    return context.json(open, 200);
  }

  let sessionRuntime: ScenarioRuntime = runtime;
  if (scenarioId) {
    const port: ScenarioCatalogPort = {};
    if (persistence.getAuthoredScenario) {
      port.getAuthoredScenario = persistence.getAuthoredScenario.bind(persistence);
    }
    const entry = await resolveScenarioById(scenarioId, port);
    if (!entry) {
      return context.json({ error: "scenario_not_found", scenarioId }, 404);
    }
    sessionRuntime = createDefaultScenarioRuntime({
      scenario: entry.scenario,
      durableStore: createScenarioRuntimeDurableStoreFromApiPersistence(persistence),
      ...(ctx.scriptedReplies ? { scriptedReplies: true } : {}),
    });
  }

  try {
    const run = await sessionRuntime.startSession({
      learnerId,
      consentAccepted: true,
      ...(assembledStation ? { assembledStation } : {}),
    });
    sessionOwners.set(run.stationRunId, learnerId);
    if (resumeExamRunId) {
      ctx.sessionExamRuns.set(run.stationRunId, resumeExamRunId);
    } else {
      ctx.sessionExamRuns.delete(run.stationRunId);
    }
    if (sessionRuntime !== runtime) {
      ctx.perSessionRuntime.set(run.stationRunId, sessionRuntime);
    }
    await persistTraceSnapshot(sessionRuntime, persistence, run.stationRunId);
    asRealTelemetryRecorder(telemetry)?.incrementRun("started");
    return context.json({ ...run, scenarioId: run.scenarioId }, 201);
  } catch (error) {
    asRealTelemetryRecorder(telemetry)?.incrementRun("failed");
    const mapped = mapAssembledSessionError(error);
    if (mapped) {
      return context.json({ error: mapped }, 400);
    }
    throw error;
  }
}

function findOpenSession(ctx: ApiAppContext, page: { examRunId: string; scenarioId: string; learnerId: string }) {
  for (const [stationRunId, examRunId] of ctx.sessionExamRuns) {
    const runtime = ctx.perSessionRuntime.get(stationRunId);
    if (
      runtime?.scenario.scenarioId === page.scenarioId
      && examRunId === page.examRunId
      && ctx.sessionOwners.get(stationRunId) === page.learnerId
    ) {
      return { stationRunId, scenarioId: page.scenarioId, phase: sessionPhase(runtime, stationRunId) };
    }
  }
  return undefined;
}

function sessionPhase(runtime: ScenarioRuntime, stationRunId: string): "doorway" | "encounter" | "note" | "review" {
  const seen = new Set(runtime.traceEvents(stationRunId).map((event) => event.eventType));
  if (seen.has("note.submitted")) return "review";
  if (seen.has("encounter.ended")) return "note";
  return seen.has("encounter.started") ? "encounter" : "doorway";
}

function parseAssembledStationContext(
  value: ApiAssembledStationContext | undefined,
): { status: "absent" } | { status: "ok"; context: AssembledStationContext } | { status: "invalid"; error: string } {
  if (value === undefined) {
    return { status: "absent" };
  }
  if (typeof value !== "object" || value === null) {
    return { status: "invalid", error: "incomplete_assembled_station_context" };
  }
  const examRunId = typeof value.examRunId === "string" ? value.examRunId.trim() : "";
  const scenarioId = typeof value.scenarioId === "string" ? value.scenarioId.trim() : "";
  const stationOrder = value.stationOrder;
  const timing = value.formTiming;
  if (!examRunId || !scenarioId || !timing || !isWindow(timing.encounter) || !isWindow(timing.note)) {
    return { status: "invalid", error: "incomplete_assembled_station_context" };
  }
  if (timing.doorway !== undefined && !isWindow(timing.doorway)) {
    return { status: "invalid", error: "incomplete_assembled_station_context" };
  }
  if (!Number.isInteger(stationOrder) || stationOrder < 1) {
    return { status: "invalid", error: "assembled_station_order_invalid" };
  }
  const context: AssembledStationContext = {
    examRunId,
    scenarioId,
    stationOrder,
    formTiming: {
      encounter: timing.encounter,
      note: timing.note,
    },
  };
  if (timing.doorway) {
    context.formTiming.doorway = timing.doorway;
  }
  return { status: "ok", context };
}

function isWindow(value: unknown): value is { startsAtSecond: number; endsAtSecond: number } {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as { startsAtSecond?: unknown; endsAtSecond?: unknown };
  return Number.isInteger(record.startsAtSecond)
    && Number.isInteger(record.endsAtSecond)
    && (record.startsAtSecond as number) >= 0
    && (record.endsAtSecond as number) >= (record.startsAtSecond as number);
}

function mapAssembledSessionError(error: unknown): string | null {
  if (!(error instanceof Error)) {
    return null;
  }
  if (error.message.startsWith("incomplete assembled-station context")) {
    return "incomplete_assembled_station_context";
  }
  if (error.message.startsWith("assembled-station order must be a positive integer")) {
    return "assembled_station_order_invalid";
  }
  if (error.message.startsWith("assembled-station scenario mismatch")) {
    return "assembled_station_scenario_mismatch";
  }
  return null;
}
