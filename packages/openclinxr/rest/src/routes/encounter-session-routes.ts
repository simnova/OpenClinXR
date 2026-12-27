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
import { parseActorInteractionSource, persistTraceSnapshot, sessionErrorResponse } from "../api-route-support.js";
import { asRealTelemetryRecorder, parseStringArray } from "../api-support.js";
import type { ApiAppVariables } from "../api-types.js";
import { detectExamRequest, type ExamMovementId } from "../exam-request-detection.js";
import { readJsonBody } from "../json-body.js";
import {
  createBuiltActorResolver,
  createBundlePersonGlbResolver,
  createHttpMotionServicePort,
  createRestingPosePort,
  isLoopbackMotionServiceUrl,
  type MotionPosture,
  motionServiceUrlFromEnv,
  type ResolvedActorMovement,
  resolveActorMovement,
} from "../motion-service-port.js";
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

let movementCounter = 0;

/** EncounterSession domain routes (composition-root migration). */
export function registerEncounterSessionRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { persistence, telemetry } = ctx;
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
        void promise.then(() => markSettled(refId, entry));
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
      const event = sessionRuntime.recordClinicalAction(stationRunId, {
        atSecond: typeof body.atSecond === "number" ? body.atSecond : 0,
        actorId,
        traceTag: typeof body.traceTag === "string" ? body.traceTag : "clinical_action",
        actionType: body.actionType === "finding_observed" ? "finding_observed" : "order_requested",
        label,
      });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      // CH1.R2: a learner action asking for a sensitive exam on a child gets
      // the fixed plain answer alongside the recorded event; nothing moves.
      const addressedActor = sessionRuntime.scenario.actors.find((candidate) => candidate.actorId === actorId);
      if (sensitiveExamRequestAboutChild(label, addressedActor, sessionRuntime.scenario)) {
        return context.json(
          { ...event, childSafety: { ruleId: "CH1.R2", message: CHILD_SENSITIVE_EXAM_MESSAGE } },
          201,
        );
      }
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
      // CH1.R2: a sensitive-exam request about a child gets the fixed plain
      // answer — no movement and no language-model call for that part. A
      // request about an adult in the same room is unaffected.
      const scenarioNow = sessionRuntime.scenario;
      const fixedSensitiveResponse = async (fields: {
        actorId: string;
        routedActorId?: string;
        routingReason?: unknown;
        interactionEvent?: unknown;
      }) => {
        try {
          sessionRuntime.appendLearnerEvent(stationRunId, {
            eventType: "learner.utterance",
            atSecond,
            actorId: fields.actorId,
            tag: "child_sensitive_exam_not_simulated",
          });
        } catch {
          // The trace append is bookkeeping; the refusal still answers.
        }
        await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
        return context.json({
          ...(fields.routedActorId !== undefined
            ? { routedActorId: fields.routedActorId, routingReason: fields.routingReason, interactionEvent: fields.interactionEvent }
            : {}),
          // Nobody in the room says this: the learner sees it as a notice.
          response: { text: "" },
          movement: { id: null, refId: null, state: "not_offered", reason: "child_sensitive_exam_not_simulated" },
          childSafety: { ruleId: "CH1.R2", message: CHILD_SENSITIVE_EXAM_MESSAGE },
        }, 201);
      };
      if (actorId.length > 0) {
        const addressed = scenarioNow.actors.find((candidate) => candidate.actorId === actorId);
        if (sensitiveExamRequestAboutChild(learnerUtterance, addressed, scenarioNow)) {
          return await fixedSensitiveResponse({ actorId });
        }
      }
      // A routed question only knows its person after deterministic routing
      // (no model call): route first, then apply the same child gate.
      let preRouted: ReturnType<typeof sessionRuntime.routeActorInteractionTurn> | undefined;
      if (
        actorId.length === 0 &&
        scenarioNow.actors.some((actor) => sensitiveExamRequestAboutChild(learnerUtterance, actor, scenarioNow))
      ) {
        preRouted = sessionRuntime.routeActorInteractionTurn(stationRunId, {
          learnerUtterance,
          atSecond,
          traceContextTags,
          ...(source ? { source } : {}),
        });
        const routedNow = preRouted;
        const routedActor = scenarioNow.actors.find((candidate) => candidate.actorId === routedNow.routedActorId);
        if (sensitiveExamRequestAboutChild(learnerUtterance, routedActor, scenarioNow)) {
          return await fixedSensitiveResponse({
            actorId: routedNow.routedActorId,
            routedActorId: routedNow.routedActorId,
            routingReason: routedNow.routingReason,
            interactionEvent: routedNow.interactionEvent,
          });
        }
      }
      // A named person's movement starts before the model writes the reply, so
      // both are made at the same time, and the prompt can carry the movement
      // instruction. A routed question only knows its person afterwards.
      const early = actorId.length > 0 ? beginActorMovement(stationRunId, actorId, learnerUtterance, sessionRuntime.scenario) : undefined;
      const result = actorId.length > 0
        ? await sessionRuntime.generateActorResponse(stationRunId, {
            actorId,
            learnerUtterance,
            atSecond,
            traceContextTags,
            ...(early?.requested ? { movementRequested: true } : {}),
          })
        : preRouted !== undefined
          ? await sessionRuntime.generateActorResponse(stationRunId, {
              actorId: preRouted.routedActorId,
              learnerUtterance,
              atSecond,
              traceContextTags,
            })
          : await sessionRuntime.generateRoutedActorResponse(stationRunId, {
              learnerUtterance,
              atSecond,
              traceContextTags,
              ...(source ? { source } : {}),
            });
      await persistTraceSnapshot(sessionRuntime, persistence, stationRunId);
      const routedActorId: string | undefined =
        preRouted?.routedActorId ?? (result as { routedActorId?: string }).routedActorId;
      const { movement } = early
        ?? beginActorMovement(stationRunId, routedActorId || result.actorTurnPlan.actorId, learnerUtterance, sessionRuntime.scenario);
      return context.json({
        ...result,
        ...(preRouted !== undefined
          ? { routedActorId: preRouted.routedActorId, routingReason: preRouted.routingReason, routeEvent: preRouted.interactionEvent }
          : {}),
        movement,
      }, 201);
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
