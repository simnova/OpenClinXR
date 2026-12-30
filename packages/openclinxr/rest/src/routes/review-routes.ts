import { hasFacultyAccess } from "@openclinxr/auth";
import { routeById } from "@openclinxr/rest/route-catalog";
import { buildFacultyScoreDraft, buildReviewDecisionDraft, FACULTY_SCORE_DRAFT_NOT_EVIDENCE_FOR, facultyBranchReplayFromTraceEvents } from "@openclinxr/review-workflow";
import {
  buildCounterfactualCheckpoint,
  buildCounterfactualDebrief,
  COUNTERFACTUAL_DEBRIEF_CLAIM_SCOPE,
  COUNTERFACTUAL_DEBRIEF_NOT_EVIDENCE_FOR,
  type CounterfactualCheckpoint,
  type CounterfactualReleaseGate,
  type LearnerAttemptRecord,
  type ReviewedAlternative,
} from "@openclinxr/review-workflow";
import type { Hono } from "hono";
import { readJsonBody } from "../json-body.js";
import type { ApiAppContext } from "../api-app-context.js";
import { coerceRubricScores, createApiFacultyScoreDraftRecord, denyIfCannotReadStationRun, persistTraceSnapshot, sessionErrorResponse, summarizeClinicalEventReviewProjections, summarizeReviewReplayReadiness } from "../api-route-support.js";
import { isRecord, parseStringArray, stripLearnerBranchScheduling } from "../api-support.js";
import type { ApiAppVariables, ApiCounterfactualAlternativeRecord, ApiFacultyReviewDecisionRecord, ApiPersistenceSink, RuntimeReviewPacket, RuntimeTraceEvents } from "../api-types.js";

async function reviewPacketFor(
  sessionRuntime: ApiAppContext["runtime"],
  persistence: ApiPersistenceSink,
  stationRunId: string,
): Promise<RuntimeReviewPacket> {
  try {
    return sessionRuntime.reviewPacket(stationRunId);
  } catch (error) {
    const persisted = await persistence.loadReviewPacket?.(stationRunId);
    if (persisted !== undefined) return persisted;
    throw error;
  }
}

/** Faculty-only branch replay for one station run, read from stored trace events. */
const BRANCH_REPLAY_PATH = "/sessions/:stationRunId/branch-replay";

async function traceEventsFor(
  sessionRuntime: ApiAppContext["runtime"],
  persistence: ApiPersistenceSink,
  stationRunId: string,
): Promise<RuntimeTraceEvents> {
  try {
    return sessionRuntime.traceEvents(stationRunId);
  } catch (error) {
    const persisted = await persistence.loadTraceEvents?.(stationRunId);
    if (persisted !== undefined) return persisted;
    throw error;
  }
}

/** First nonblank string a recorded trace payload carries for `key`, if any. */
function tracePayloadString(traceEvents: RuntimeTraceEvents, key: string): string | undefined {
  for (const event of traceEvents) {
    const value = event.payload?.[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return undefined;
}

/**
 * The recorded attempt as the counterfactual builder pins it, built from the
 * review packet timeline the faculty member is looking at. Plain station runs
 * record no seed/policy/bundle pins, so those stay empty unless a trace payload
 * carries them; the station run id pins the release gate when no exam run is recorded.
 */
function attemptFromPacket(packet: RuntimeReviewPacket, traceEvents: RuntimeTraceEvents): LearnerAttemptRecord {
  return {
    attemptId: packet.stationRunId,
    examRunId: tracePayloadString(traceEvents, "examRunId") ?? packet.stationRunId,
    stationRunId: packet.stationRunId,
    scenarioId: packet.scenarioId,
    seedId: tracePayloadString(traceEvents, "seedId") ?? "",
    policyVersion: tracePayloadString(traceEvents, "policyVersion") ?? "",
    encounterBundleId: tracePayloadString(traceEvents, "encounterBundleId") ?? "",
    timeline: packet.timeline.map((entry) => ({
      sequence: entry.sequence,
      eventType: entry.eventType,
      tag: entry.tag ?? "",
      atFormSecond: entry.atSecond,
    })),
  };
}

/** Latest version per alternativeId; a withdrawn latest version hides the alternative. */
function latestCounterfactualRecords(
  records: readonly ApiCounterfactualAlternativeRecord[],
): ApiCounterfactualAlternativeRecord[] {
  const latest = new Map<string, ApiCounterfactualAlternativeRecord>();
  for (const record of records) {
    const current = latest.get(record.alternativeId);
    if (!current || record.version > current.version
      || (record.version === current.version && record.savedAt > current.savedAt)) {
      latest.set(record.alternativeId, record);
    }
  }
  return [...latest.values()].sort((left, right) =>
    left.sourceEventSequence - right.sourceEventSequence || left.savedAt.localeCompare(right.savedAt));
}

function counterfactualRelease(attempt: LearnerAttemptRecord, releasedAt: string): CounterfactualReleaseGate {
  return {
    releaseId: `counterfactual_release:${attempt.stationRunId}`,
    examRunId: attempt.examRunId,
    releasedAt,
    status: "active" as const,
  };
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Review domain routes (composition-root migration). */
export function registerReviewRoutes(app: Hono<{ Variables: ApiAppVariables }>, ctx: ApiAppContext): void {
  const { runtime, persistence, sessionOwners } = ctx;

  app.get(routeById("review-packet").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const ownershipDenied = denyIfCannotReadStationRun(context.get("identity"), sessionOwners, stationRunId);
    if (ownershipDenied) {
      return context.json(ownershipDenied.body, ownershipDenied.status);
    }

    try {
      const sessionRuntime = ctx.perSessionRuntime.get(stationRunId) ?? runtime;
      const packet = await reviewPacketFor(sessionRuntime, persistence, stationRunId);
      await persistence.saveReviewPacket?.(stationRunId, packet);
      return context.json(stripLearnerBranchScheduling(packet, context.get("identity")));
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.get(routeById("trace-events").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");
    const ownershipDenied = denyIfCannotReadStationRun(context.get("identity"), sessionOwners, stationRunId);
    if (ownershipDenied) {
      return context.json(ownershipDenied.body, ownershipDenied.status);
    }

    try {
      const sessionRuntime = ctx.perSessionRuntime.get(stationRunId) ?? runtime;
      return context.json(stripLearnerBranchScheduling(await traceEventsFor(sessionRuntime, persistence, stationRunId), context.get("identity")));
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.get(BRANCH_REPLAY_PATH, async (context) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }

    const stationRunId = context.req.param("stationRunId");
    const ownershipDenied = denyIfCannotReadStationRun(context.get("identity"), sessionOwners, stationRunId);
    if (ownershipDenied) {
      return context.json(ownershipDenied.body, ownershipDenied.status);
    }

    try {
      const sessionRuntime = ctx.perSessionRuntime.get(stationRunId) ?? runtime;
      const events = await traceEventsFor(sessionRuntime, persistence, stationRunId);
      return context.json({ stationRunId, branchReplays: facultyBranchReplayFromTraceEvents(events) });
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.get(routeById("review-replay-readiness-summary").path, async (context) => {
    const stationRunId = context.req.param("stationRunId");

    try {
      const sessionRuntime = ctx.perSessionRuntime.get(stationRunId) ?? runtime;
      const clinicalEventReviewSummary = summarizeClinicalEventReviewProjections(
        await persistence.listClinicalEventReviewProjections?.(stationRunId) ?? [],
      );
      return context.json(stripLearnerBranchScheduling(summarizeReviewReplayReadiness({
        stationRunId,
        packet: await reviewPacketFor(sessionRuntime, persistence, stationRunId),
        clinicalEventReviewSummary,
        traceEvents: await traceEventsFor(sessionRuntime, persistence, stationRunId),
        ...(ctx.state.runtimeRealismEvidenceInputReviewDecisionRecord
          ? { runtimeRealismEvidenceInputReviewDecisionRecord: ctx.state.runtimeRealismEvidenceInputReviewDecisionRecord }
          : {}),
        ...(ctx.state.runtimeVisualEvidenceAttachmentRecord
          ? { runtimeVisualEvidenceAttachmentRecord: ctx.state.runtimeVisualEvidenceAttachmentRecord }
          : {}),
      }), context.get("identity")));
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  /**
   * NEW faculty-only route — do not mirror this gate onto existing routes.
   * Default dev identity is admin (faculty access) so single-user tests stay green.
   */
  app.post(routeById("save-faculty-score-draft").path, async (context) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }

    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as {
      reviewerId?: unknown;
      comments?: unknown;
      rubricScores?: unknown;
    };

    try {
      const facultyScoreDraft = buildFacultyScoreDraft({
        reviewerId: typeof body.reviewerId === "string" ? body.reviewerId : "",
        comments: typeof body.comments === "string" ? body.comments : "",
        ...(isRecord(body.rubricScores) ? { rubricScores: coerceRubricScores(body.rubricScores) } : {}),
      });

      // Keep runtime packet in sync when session exists (GraphQL path parity).
      let scenarioId = "unknown_scenario";
      try {
        const packet = runtime.saveFacultyScoreDraft(stationRunId, {
          reviewerId: facultyScoreDraft.reviewerId,
          comments: facultyScoreDraft.comments.length > 0 ? facultyScoreDraft.comments : "faculty draft",
          rubricScores: { ...facultyScoreDraft.rubricScores },
        });
        scenarioId = packet.scenarioId;
        await persistTraceSnapshot(runtime, persistence, stationRunId);
        await persistence.saveReviewPacket?.(stationRunId, packet);
      } catch {
        // Session may be absent for pure draft-persistence; continue with sink-only write.
        try {
          scenarioId = runtime.reviewPacket(stationRunId).scenarioId;
        } catch {
          scenarioId = "unknown_scenario";
        }
      }

      const record = createApiFacultyScoreDraftRecord({
        stationRunId,
        scenarioId,
        facultyScoreDraft,
      });
      await persistence.saveFacultyScoreDraft?.(record);
      return context.json(record, 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  /**
   * NEW faculty-only route — local promote/hold decision only.
   * runtimePromotionAllowed / productionManifestPromotionAllowed / scoringValidityClaimed always false.
   */
  app.post(routeById("save-faculty-review-decision").path, async (context) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }

    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as {
      reviewerId?: unknown;
      comments?: unknown;
      rubricScores?: unknown;
      localDecision?: unknown;
      hasDurableSummary?: unknown;
      durableSummaryIsSafe?: unknown;
      traceEventCount?: unknown;
      safetyFlagLabels?: unknown;
    };

    try {
      const packet = runtime.reviewPacket(stationRunId);
      const facultyScoreDraftInput = {
        reviewerId: typeof body.reviewerId === "string" && body.reviewerId.trim().length > 0
          ? body.reviewerId
          : packet.facultyScoreDraft.reviewerId,
        comments: typeof body.comments === "string" ? body.comments : packet.facultyScoreDraft.comments,
        ...(isRecord(body.rubricScores) ? { rubricScores: coerceRubricScores(body.rubricScores) } : {}),
      };
      const decisionDraft = buildReviewDecisionDraft({
        stationRunId,
        scenarioId: packet.scenarioId,
        packet,
        facultyScoreDraft: facultyScoreDraftInput,
        hasDurableSummary: body.hasDurableSummary === true,
        durableSummaryIsSafe: body.durableSummaryIsSafe === true,
        traceEventCount: typeof body.traceEventCount === "number" ? body.traceEventCount : 0,
        safetyFlagLabels: parseStringArray(body.safetyFlagLabels),
      });

      // Persist gated score draft as well (same sink surface).
      const draftRecord = createApiFacultyScoreDraftRecord({
        stationRunId,
        scenarioId: packet.scenarioId,
        facultyScoreDraft: decisionDraft.facultyScoreDraft,
      });
      await persistence.saveFacultyScoreDraft?.(draftRecord);

      const localDecision = body.localDecision === "local_promote_candidate" ? "local_promote_candidate" : "hold";
      const decisionRecord: ApiFacultyReviewDecisionRecord = {
        stationRunId,
        scenarioId: packet.scenarioId,
        decisionId: `faculty_review_decision:${stationRunId}:${Date.now()}`,
        savedAt: new Date().toISOString(),
        localDecision,
        decisionDraft,
        facultyScoreDraft: decisionDraft.facultyScoreDraft,
        runtimePromotionAllowed: false,
        productionManifestPromotionAllowed: false,
        scoringValidityClaimed: false,
        notEvidenceFor: [...FACULTY_SCORE_DRAFT_NOT_EVIDENCE_FOR, "production_asset_readiness", "quest_readiness"],
        claimScope: "faculty_local_review_decision_gated_not_score_use",
      };
      await persistence.saveFacultyReviewDecision?.(decisionRecord);
      return context.json(decisionRecord, 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  /**
   * NEW faculty-only route — a faculty "what if" beside the recorded attempt.
   * Saving writes a new version through the existing persistence sink; the
   * attempt, its trace and any score are never changed. No model is run.
   * Learner-facing display is out of scope: nothing here serves learners.
   */
  app.post(routeById("save-counterfactual-alternative").path, async (context) => {
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }

    const stationRunId = context.req.param("stationRunId");
    const body = (await readJsonBody(context)) as {
      sourceEventSequence?: unknown;
      alternativeId?: unknown;
      transitionId?: unknown;
      toBranchId?: unknown;
      hypotheticalConsequence?: unknown;
      authorId?: unknown;
      status?: unknown;
    };
    const sequence = typeof body.sourceEventSequence === "number" && Number.isFinite(body.sourceEventSequence)
      ? body.sourceEventSequence
      : undefined;
    // A signed-in reviewer is always the author; only the local default identity may name one.
    const identity = context.get("identity");
    const authorId = (identity === ctx.auth.defaultIdentity && stringField(body.authorId)) || identity.subject;
    const withdrawn = body.status === "withdrawn";

    try {
      const existing = await persistence.listCounterfactualAlternatives?.(stationRunId) ?? [];
      const derivedAlternativeId = `counterfactual:${stationRunId}:${sequence ?? "unknown"}`;
      const alternativeId = stringField(body.alternativeId) || derivedAlternativeId;

      let alternative: ReviewedAlternative;
      let scenarioId: string;
      let sourceEventSequence = sequence ?? 0;
      let checkpoint: CounterfactualCheckpoint | null = null;

      if (withdrawn) {
        const prior = latestCounterfactualRecords(existing).find((record) => record.alternativeId === alternativeId);
        if (!prior) {
          return context.json({ error: "counterfactual_alternative_not_found", alternativeId }, 404);
        }
        scenarioId = prior.scenarioId;
        sourceEventSequence = prior.sourceEventSequence;
        alternative = { ...prior.alternative, authorId, reviewedAt: new Date().toISOString() };
      } else {
        const toBranchId = stringField(body.toBranchId);
        const hypotheticalConsequence = stringField(body.hypotheticalConsequence);
        if (sequence === undefined || toBranchId.length === 0 || hypotheticalConsequence.length === 0) {
          return context.json({
            error: "counterfactual_input_invalid",
            reason: sequence === undefined ? "source_event_sequence_required" : "alternative_text_required",
          }, 400);
        }
        const now = new Date().toISOString();
        alternative = {
          alternativeId,
          transitionId: stringField(body.transitionId) || `t_counterfactual_${sequence}`,
          toBranchId,
          hypotheticalConsequence,
          authorId,
          reviewedAt: now,
        };
        const sessionRuntime = ctx.perSessionRuntime.get(stationRunId) ?? runtime;
        const packet = await reviewPacketFor(sessionRuntime, persistence, stationRunId);
        scenarioId = packet.scenarioId;
        let traceEvents: RuntimeTraceEvents;
        try {
          traceEvents = await traceEventsFor(sessionRuntime, persistence, stationRunId);
        } catch {
          traceEvents = [];
        }
        const attempt = attemptFromPacket(packet, traceEvents);
        const built = buildCounterfactualCheckpoint({
          attempt,
          sourceEventSequence: sequence,
          alternative,
          release: counterfactualRelease(attempt, now),
        });
        if (!built.ok) {
          return context.json({
            error: "counterfactual_refusal",
            reason: built.refusal.reason,
            ...(built.refusal.releaseStatus ? { releaseStatus: built.refusal.releaseStatus } : {}),
            ...(built.refusal.releaseId ? { releaseId: built.refusal.releaseId } : {}),
          }, 400);
        }
        checkpoint = built.checkpoint;
      }

      const version = existing
        .filter((existingRecord) => existingRecord.alternativeId === alternativeId)
        .reduce((max, existingRecord) => Math.max(max, existingRecord.version), 0) + 1;
      const savedRecord: ApiCounterfactualAlternativeRecord = {
        stationRunId,
        scenarioId,
        alternativeId,
        version,
        status: withdrawn ? "withdrawn" : "active",
        authorId,
        savedAt: alternative.reviewedAt,
        sourceEventSequence,
        alternative,
        claimScope: COUNTERFACTUAL_DEBRIEF_CLAIM_SCOPE,
        notEvidenceFor: COUNTERFACTUAL_DEBRIEF_NOT_EVIDENCE_FOR,
      };
      await persistence.saveCounterfactualAlternative?.(savedRecord);
      return context.json({ record: savedRecord, checkpoint }, withdrawn ? 200 : 201);
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

  app.get(routeById("list-counterfactual-alternatives").path, async (context) => {
    // Faculty notes: the learner who owns the attempt does not read them here.
    if (!hasFacultyAccess(context.get("identity"))) {
      return context.json({ error: "forbidden", reason: "faculty_role_required" }, 403);
    }
    const stationRunId = context.req.param("stationRunId");
    const ownershipDenied = denyIfCannotReadStationRun(context.get("identity"), sessionOwners, stationRunId);
    if (ownershipDenied) {
      return context.json(ownershipDenied.body, ownershipDenied.status);
    }

    try {
      const sessionRuntime = ctx.perSessionRuntime.get(stationRunId) ?? runtime;
      const packet = await reviewPacketFor(sessionRuntime, persistence, stationRunId);
      let traceEvents: RuntimeTraceEvents;
      try {
        traceEvents = await traceEventsFor(sessionRuntime, persistence, stationRunId);
      } catch {
        traceEvents = [];
      }
      const attempt = attemptFromPacket(packet, traceEvents);
      const records = await persistence.listCounterfactualAlternatives?.(stationRunId) ?? [];
      const visible = latestCounterfactualRecords(records).filter((record) => record.status === "active");
      const debrief = buildCounterfactualDebrief({
        attempt,
        checkpoints: visible.map((record) => ({
          sourceEventSequence: record.sourceEventSequence,
          alternative: record.alternative,
        })),
        release: counterfactualRelease(attempt, new Date().toISOString()),
      });
      return context.json({
        stationRunId,
        scenarioId: packet.scenarioId,
        checkpoints: debrief.checkpoints,
        refusals: debrief.refusals,
        claimScope: COUNTERFACTUAL_DEBRIEF_CLAIM_SCOPE,
        notEvidenceFor: COUNTERFACTUAL_DEBRIEF_NOT_EVIDENCE_FOR,
      });
    } catch (error) {
      return sessionErrorResponse(context, error);
    }
  });

}
