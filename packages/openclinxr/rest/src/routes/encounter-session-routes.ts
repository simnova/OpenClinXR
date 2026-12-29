import { routeById } from "@openclinxr/rest/route-catalog";
import {
  CHILD_SENSITIVE_EXAM_MESSAGE,
  isChildActor,
  type Scenario,
  sensitiveExamRequestAboutChild,
} from "@openclinxr/shared-schemas";
import type { Hono } from "hono";
import {
  ACTOR_MOVEMENT_TTL_MS,
  actorMovementSeed,
  type PendingActorMovementEntry,
} from "../actor-movement-store.js";
import type { ApiAppContext } from "../api-app-context.js";
import { denyIfCannotReadStationRun, parseActorInteractionSource, persistTraceSnapshot, sessionErrorResponse } from "../api-route-support.js";
import { asRealTelemetryRecorder, parseStringArray } from "../api-support.js";
import type { ApiAppVariables } from "../api-types.js";
import { detectExamRequest, type ExamMovementId } from "@rest-lib/exam-request-detection";
import { readJsonBody } from "../json-body.js";
import {
  createBuiltActorResolver,
  createBundleMonitorTargetResolver,
  createBundlePersonGlbResolver,
  createHttpMotionServicePort,
  createRestingPosePort,
  isLoopbackMotionServiceUrl,
  type MotionPosture,
  motionServiceUrlFromEnv,
  type ResolvedActorMovement,
  resolveActorMovement,
} from "@rest-lib/motion-service";
import { resolveSessionRuntime } from "./session-routes.js";

function postureFromSupportSurface(surface: string | undefined): MotionPosture | null {
  switch (surface) {
    case "bed":
    case "stretcher":
    case "exam_table":
      return "lying";
    case "chair":
      return "seated";
    case "none":
      return "standing";
    default:
      return null;
  }
}

type ActorMovementReceipt = {
  id: ExamMovementId | null;
  refId: string | null;
  state: "pending" | "none" | "not_offered";
  reason?: string;
};

const EXACT_REASON_BY_DETECTION = {
  no_match: "not_an_exam_request",
  negated: "negated",
  past_tense: "past_tense",
  ambiguous_other_arm: "ambiguous_other_arm",
  posture_not_offered: "posture_not_offered",
  child_movement_not_allowed: "child_movement_not_allowed",
  sensitive_exam_not_simulated: "child_sensitive_exam_not_simulated",
} as const;

/** CH1.R2 for one learner sentence or action in this session's case. */
function asksSensitiveExamOnChild(scenario: Scenario | undefined, text: string, actorId: string): boolean {
  const addressed = scenario?.actors.find((actor) => actor.actorId === actorId);
  return sensitiveExamRequestAboutChild(text, addressed, scenario);
}

/** PHY11b: plain verb phrases for the reply prompt (never learner-visible codes). */
const MOVEMENT_LABEL_BY_ID: Readonly<Record<ExamMovementId, string>> = {
  "raise-right-arm": "raise your right arm",
  "raise-left-arm": "raise your left arm",
  "raise-both-arms": "raise both arms",
  wave: "wave",
  "point-at-monitor": "point at the monitor",
  "lean-forward": "lean forward",
  "turn-head": "turn your head",
  "turn-head-left": "turn your head left",
  "turn-head-right": "turn your head right",
  shrug: "shrug",
  "deep-breath": "take a deep breath",
};

let movementCounter = 0;

/** EncounterSession domain routes (composition-root migration). */
export function registerEncounterSessionRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { persistence, telemetry, sessionOwners } = ctx;
  // PHY10/PHY12: in-flight exam movements started by /actor-response live on
  // ctx (actor-movement-store.ts) so end-encounter can drop them (fix 11).
  // The spoken reply never waits for these: the job runs detached and the
  // learner fetches its outcome from GET .../actor-movements/:movementRefId.
  const pendingMovements = ctx.actorMovements;
  const lastRaisedSideByActor = ctx.lastRaisedSideByActor;

  const markSettled = (refId: string, entry: PendingActorMovementEntry): void => {
    if (entry.settledAtMs !== null) return;
    entry.settledAtMs = Date.now();
    entry.timer = setTimeout(() => {
      if (pendingMovements.get(refId) === entry) pendingMovements.delete(refId);
    }, ACTOR_MOVEMENT_TTL_MS);
    entry.timer.unref?.();
  };

  /** Starts the movement a sentence asks for, if any; the caller never waits for it. */
  const beginActorMovement = (
    stationRunId: string,
    movementActorId: string,
    learnerUtterance: string,
    scenario: Scenario | undefined,
    atSecond = 0,
  ): { requested: boolean; movement: ActorMovementReceipt } => {
    const addressedActor = scenario?.actors?.find((candidate) => candidate.actorId === movementActorId);
    const sideKey = `${stationRunId}:${movementActorId}`;
    const detection = detectExamRequest(learnerUtterance, {
      posture: postureFromSupportSurface(addressedActor?.placement?.supportSurface),
      lastRaisedSide: lastRaisedSideByActor.get(sideKey) ?? null,
      // CH1: a child addressed actor gets the child movement + sensitive gates.
      isChild: addressedActor !== undefined && scenario !== undefined && isChildActor(addressedActor, scenario),
    });
    let movement: ActorMovementReceipt =
      detection.kind === "request"
        ? { id: detection.movementId, refId: null, state: "none" }
        : {
            id: detection.movementId ?? null,
            refId: null,
            state: "none",
            reason: EXACT_REASON_BY_DETECTION[detection.reason],
          };
    if (detection.kind === "request") {
      // PHY12 fix 10: the last raised side is remembered only when the
      // movement is really delivered (GET below), not at detection time.
      // PHY12 fix 9: this request's own seed from session + actor + count.
      const requestCount = (ctx.actorMovementRequestCounts.get(sideKey) ?? 0) + 1;
      ctx.actorMovementRequestCounts.set(sideKey, requestCount);
      const seed = actorMovementSeed(stationRunId, movementActorId, requestCount);
      const motionUrl = motionServiceUrlFromEnv();
      if (scenario === undefined) {
        movement = { ...movement, reason: "case_unavailable" };
      } else if (motionUrl === null) {
        movement = { ...movement, reason: "motion_service_off" };
      } else if (!isLoopbackMotionServiceUrl(motionUrl)) {
        movement = { ...movement, reason: "motion_service_url_not_loopback" };
      } else {
        const refId = `mv_${++movementCounter}_${Date.now().toString(36)}`;
        const builtActor = createBuiltActorResolver({ persistence });
        const promise = resolveActorMovement({
          movementId: detection.movementId,
          person: movementActorId,
          scenario,
          postureHint: postureFromSupportSurface(addressedActor?.placement?.supportSurface),
          posePort: createRestingPosePort({ builtActor }),
          glbForPerson: createBundlePersonGlbResolver({ builtActor }),
          motionPort: createHttpMotionServicePort({ baseUrl: motionUrl }),
          fallbackDir: process.env["OPENCLINXR_MOTION_FALLBACK_DIR"]?.trim() || null,
          seed,
          monitorTargetForPerson: createBundleMonitorTargetResolver({ persistence }),
        }).catch((error: unknown): ResolvedActorMovement => ({
          state: "none",
          reason: `motion_resolution_failed:${error instanceof Error ? error.message : String(error)}`,
        }));
        if (pendingMovements.size >= 100) {
          const oldest = [...pendingMovements.keys()][0];
          if (oldest !== undefined) pendingMovements.delete(oldest);
        }
        const entry: PendingActorMovementEntry = {
          stationRunId,
          actorId: movementActorId,
          movementId: detection.movementId,
          promise,
          settledAtMs: null,
          timer: null,
          ...(detection.movementId === "raise-right-arm"
            ? { deliveredSide: "right" as const }
            : detection.movementId === "raise-left-arm"
              ? { deliveredSide: "left" as const }
              : {}),
        };
        pendingMovements.set(refId, entry);
        void promise.then((settled) => {
          markSettled(refId, entry);
          // PHY14 item 4: the spoken reply may already have said yes when
          // the clip's late failure lands. Record it in the trace evidence
          // only -- no learner-visible text is ever generated for it.
          if (settled.state === "none") {
            try {
              const runtime = resolveSessionRuntime(ctx, stationRunId);
              runtime.recordActorMovementFailure(stationRunId, {
                atSecond,
                actorId: movementActorId,
                movementId: detection.movementId,
                reason: settled.reason ?? "none",
              });
              void persistTraceSnapshot(runtime, persistence, stationRunId).catch(() => undefined);
            } catch {
              // Session already gone: the failure still stands in the
              // GET .../actor-movements/:ref evidence response.
            }
          }
        });
        movement = { id: detection.movementId, refId, state: "pending" };
      }
    } else if (
      detection.reason === "posture_not_offered" ||
      detection.reason === "child_movement_not_allowed" ||
      detection.reason === "sensitive_exam_not_simulated"
    ) {
      movement = { ...movement, state: "not_offered" };
    }
    return { requested: detection.kind === "request", movement };
  };

  app.post(routeById("start-encounter").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as { atSecond?: number };
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);

    try {
      const summary = sessionRuntime.startEncounter(stationRunId, { atSecond: body.atSecond ?? 60 });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      asRealTelemetryRecorder(telemetry)?.incrementEncounter("started");
      return context.json(summary);
    } catch (error) {
      asRealTelemetryRecorder(telemetry)?.incrementEncounter("failed");
      return sessionErrorResponse(context, error);
    }
  });

  app.post(routeById("append-trace-event").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as {
      eventType?: string;
      atSecond?: number;
      tag?: string;
      actorId?: string;
    };
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);

    try {
      const event = sessionRuntime.appendLearnerEvent(stationRunId, {
        eventType: body.eventType ?? "learner.action",
        atSecond: body.atSecond ?? 0,
        ...(body.tag ? { tag: body.tag } : {}),
        ...(body.actorId ? { actorId: body.actorId } : {}),
      });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      return context.json(event, 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.post(routeById("record-clinical-action").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as {
      atSecond?: unknown;
      actorId?: unknown;
      traceTag?: unknown;
      actionType?: unknown;
      label?: unknown;
    };
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);

    try {
      const actorId = typeof body.actorId === "string" ? body.actorId : "";
      const label = typeof body.label === "string" ? body.label : "Clinical action";
      // CH1.R2: a sensitive exam on a child is never recorded as an order or a
      // finding; the trace keeps the attempt and the learner gets the notice.
      if (asksSensitiveExamOnChild(sessionRuntime.scenario, label, actorId)) {
        const attempt = sessionRuntime.appendLearnerEvent(stationRunId, {
          eventType: "learner.utterance",
          atSecond: typeof body.atSecond === "number" ? body.atSecond : 0,
          actorId,
          tag: "child_sensitive_exam_not_simulated",
        });
        await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
        return context.json({ ...attempt, childSafety: { ruleId: "CH1.R2", message: CHILD_SENSITIVE_EXAM_MESSAGE } }, 201);
      }
      const event = sessionRuntime.recordClinicalAction(stationRunId, {
        atSecond: typeof body.atSecond === "number" ? body.atSecond : 0,
        actorId,
        traceTag: typeof body.traceTag === "string" ? body.traceTag : "clinical_action",
        actionType: body.actionType === "finding_observed" ? "finding_observed" : "order_requested",
        label,
      });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      return context.json(event, 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.post(routeById("actor-interaction-route").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as {
      learnerUtterance?: unknown;
      atSecond?: unknown;
      traceContextTags?: unknown;
      source?: unknown;
    };
    const source = parseActorInteractionSource(body.source);
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);

    try {
      const result = sessionRuntime.routeActorInteractionTurn(stationRunId, {
        learnerUtterance: typeof body.learnerUtterance === "string" ? body.learnerUtterance : "",
        atSecond: typeof body.atSecond === "number" ? body.atSecond : 0,
        traceContextTags: parseStringArray(body.traceContextTags),
        ...(source ? { source } : {}),
      });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      return context.json({
        routedActorId: result.routedActorId,
        routingReason: result.routingReason,
        conversationTurn: result.conversationTurn,
        interactionEvent: result.interactionEvent,
      }, 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.post(routeById("actor-response").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as {
      actorId?: unknown;
      learnerUtterance?: unknown;
      atSecond?: unknown;
      traceContextTags?: unknown;
      source?: unknown;
    };
    const learnerUtterance = typeof body.learnerUtterance === "string" ? body.learnerUtterance : "";
    const atSecond = typeof body.atSecond === "number" ? body.atSecond : 0;
    const traceContextTags = parseStringArray(body.traceContextTags);
    const actorId = typeof body.actorId === "string" ? body.actorId.trim() : "";
    const source = parseActorInteractionSource(body.source);
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);

    try {
      // CH1.R2: a sensitive-exam request about a child gets the fixed notice:
      // no routing, no movement, no language-model call, and nobody in the
      // room says it. Without a named person it is taken as about the child.
      if (asksSensitiveExamOnChild(sessionRuntime.scenario, learnerUtterance, actorId)) {
        const aboutActorId =
          actorId || sessionRuntime.scenario.actors.find((actor) => isChildActor(actor, sessionRuntime.scenario))?.actorId;
        sessionRuntime.appendLearnerEvent(stationRunId, {
          eventType: "learner.utterance",
          atSecond,
          ...(aboutActorId ? { actorId: aboutActorId } : {}),
          tag: "child_sensitive_exam_not_simulated",
        });
        await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
        return context.json({
          ...(actorId ? {} : { routedActorId: aboutActorId }),
          response: { text: "" },
          movement: { id: null, refId: null, state: "not_offered", reason: "child_sensitive_exam_not_simulated" },
          childSafety: { ruleId: "CH1.R2", message: CHILD_SENSITIVE_EXAM_MESSAGE },
        }, 201);
      }
      // A named person's movement starts before the model writes the reply, so
      // both are made at the same time, and the prompt can carry the movement
      // instruction. A routed question only knows its person afterwards.
      const early = actorId.length > 0 ? beginActorMovement(stationRunId, actorId, learnerUtterance, sessionRuntime.scenario, atSecond) : undefined;
      // PHY11b: the reply prompt names the movement about to be tried, or
      // says plainly that it cannot be done when that is already known
      // before the reply (posture gate, or the synchronous no-service /
      // no-case refusals in beginActorMovement).
      const earlyMovement = early?.movement;
      const movementCannotDo =
        earlyMovement?.state === "not_offered" || (early?.requested === true && earlyMovement?.state === "none");
      const result = actorId.length > 0
        ? await sessionRuntime.generateActorResponse(stationRunId, {
            actorId,
            learnerUtterance,
            atSecond,
            traceContextTags,
            ...(early?.requested || movementCannotDo ? { movementRequested: true } : {}),
            ...(earlyMovement?.id ? { movementLabel: MOVEMENT_LABEL_BY_ID[earlyMovement.id] } : {}),
            ...(movementCannotDo ? { movementCannotDo: true } : {}),
          })
        : await sessionRuntime.generateRoutedActorResponse(stationRunId, {
            learnerUtterance,
            atSecond,
            traceContextTags,
            ...(source ? { source } : {}),
          });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      const routedActorId: string | undefined = (result as { routedActorId?: string }).routedActorId;
      const { movement } = early
        ?? beginActorMovement(stationRunId, routedActorId || result.actorTurnPlan.actorId, learnerUtterance, sessionRuntime.scenario, atSecond);
      return context.json({ ...result, movement }, 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  // PHY10: fetch one exam movement started by /actor-response (fixed route
  // by reference id, like the built-bundle file slots). 200 with the
  // checked clip, 200 with state "none" + recorded reason, or 202 while
  // the detached job is still running.
  app.get("/sessions/:stationRunId/actor-movements/:movementRefId", async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const movementRefId = context.req.param("movementRefId");
    const pending = pendingMovements.get(movementRefId);
    if (pending === undefined || pending.stationRunId !== stationRunId) {
      return context.json({ error: "movement_not_found" }, 404);
    }
    // PHY12 fix 11: finished movements expire (also enforced by timer).
    if (pending.settledAtMs !== null && Date.now() > pending.settledAtMs + ACTOR_MOVEMENT_TTL_MS) {
      if (pending.timer !== null) clearTimeout(pending.timer);
      pendingMovements.delete(movementRefId);
      return context.json({ error: "movement_not_found" }, 404);
    }
    const settled = await Promise.race([
      pending.promise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    if (settled === null) {
      return context.json({ movementId: pending.movementId, state: "pending" }, 202);
    }
    markSettled(movementRefId, pending);
    if (settled.state === "none") {
      return context.json({ movementId: pending.movementId, state: "none", reason: settled.reason });
    }
    // PHY12 fix 10: only a really delivered clip sets the last raised side.
    if (pending.deliveredSide !== undefined) {
      lastRaisedSideByActor.set(`${stationRunId}:${pending.actorId}`, pending.deliveredSide);
    }
    return context.json({ movementId: pending.movementId, state: settled.clip.state, clip: settled.clip });
  });

  app.post(routeById("voice-synthesis").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as {
      actorId?: string;
      voiceId?: string;
      text?: string;
      atSecond?: number;
    };
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);

    try {
      const result = await sessionRuntime.synthesizeActorSpeech(stationRunId, {
        actorId: body.actorId ?? "",
        voiceId: body.voiceId ?? "",
        text: body.text ?? "",
        atSecond: body.atSecond ?? 0,
      });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      return context.json(result, 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  // Live-voice only: the learner started speaking during the patient's turn.
  // Behind the same grok-voice-replay setting as the realtime voice path, so
  // typed exams (which never call this) keep their existing behaviour.
  app.post(routeById("interrupt-actor-turn").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    if (!ctx.liveVoiceInterruptionEnabled) {
      return context.json({ error: "live_voice_interruption_disabled" }, 404);
    }
    const ownershipDenied = denyIfCannotReadStationRun(context.get("identity"), sessionOwners, stationRunId);
    if (ownershipDenied) {
      return context.json(ownershipDenied.body, ownershipDenied.status);
    }
    const body = (await readJsonBody(context)) as {
      actorId?: unknown;
      atSecond?: unknown;
      elapsedMsInTurn?: unknown;
      turnId?: unknown;
      learnerUtterance?: unknown;
      streamId?: unknown;
    };
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);

    try {
      const result = await sessionRuntime.interruptFrozenActorTurn(stationRunId, {
        actorId: typeof body.actorId === "string" ? body.actorId : "",
        atSecond: typeof body.atSecond === "number" ? body.atSecond : 0,
        elapsedMsInTurn: typeof body.elapsedMsInTurn === "number" ? body.elapsedMsInTurn : 0,
        ...(typeof body.turnId === "string" ? { turnId: body.turnId } : {}),
        ...(typeof body.learnerUtterance === "string" ? { learnerUtterance: body.learnerUtterance } : {}),
        ...(typeof body.streamId === "string" ? { streamId: body.streamId } : {}),
      });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      return context.json(result, 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.post(routeById("submit-note").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as { atSecond?: number; text?: string };
    const sessionRuntime = resolveSessionRuntime(ctx, stationRunId);

    try {
      const result = sessionRuntime.submitNote(stationRunId, {
        atSecond: body.atSecond ?? 1260,
        text: body.text ?? "",
      });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      return context.json(result);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

}
