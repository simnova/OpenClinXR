import { existsSync, } from "node:fs";
import path from "node:path";
import {
  buildEnvironmentGenerationQueue,
  buildEnvironmentGenerationWorkOrderQueue,
  buildScenarioSceneGenerationPipelineWorkOrderQueue,
  createScenarioPlaceholderManifests,
  InMemoryAssetRegistry,
  MEASURED_STATION_GEOMETRY,
} from "@openclinxr/asset-registry";
import { freshMeasuredTriangleCounts } from "@rest-lib/measured-geometry";
import type { RuntimeAssetReviewDecision } from "@openclinxr/asset-registry/runtime-asset-review";
import {
  buildEncounterRuntimeBundlePublicationMetadata,
  createEdChestPainLocalLearnerRuntimeAssetBundle,
  evaluateEncounterRuntimeLearnerUseGate,
} from "@openclinxr/asset-registry/runtime-bundles";
import {
  type AuthIdentity,
  canReadStationRun,
  DEFAULT_DEV_AUTH_IDENTITY,
} from "@openclinxr/auth";
import type {
  AssetGenerationCapabilityId,
  RuntimeProfile,
} from "@openclinxr/capability-gateway";
import {
  assembleExamForm,
  createDefaultClinicalSkillsBlueprint,
  createExamStationRunQueue,
  createStep2CsStyleSeedBlueprint,
  selectExamStationScenarios,
  STEP2CS_STATION_COUNT,
  type ExamForm,
} from "@openclinxr/exam-assembly";
import {
  AdminGraphqlReviewDecision,
  type AdminGraphqlRootValue,
  type AdminGraphqlScenario,
  AdminGraphqlScenarioStatus,
} from "@openclinxr/graphql";
import {
  FACULTY_SCORE_DRAFT_CLAIM_SCOPE,
  FACULTY_SCORE_DRAFT_NOT_EVIDENCE_FOR,
  type FacultyScoreDraft,
} from "@openclinxr/review-workflow";
import {
  buildDynamicEncounterFactoryPlanningProjection,
} from "@openclinxr/scenario-fixtures";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import type {
  PublicationTargetUse,
  ReviewerEvidence,
  RouteRuntimeActorInteractionInput,
  ScenarioRuntime,
} from "@openclinxr/scenario-runtime";
import { isReviewerSpecialty, type ReviewerSpecialty, type Scenario, } from "@openclinxr/shared-schemas";
import { listAdminGraphqlScenarios, toAdminGraphqlScenario } from "./admin-scenario-listing.js";
import { isRecord, parseStringArray, } from "./api-support.js";
import type {
  ApiAssetReleaseLadderReplayProjection,
  ApiClinicalEventReviewProjection,
  ApiFacultyScoreDraftRecord,
  ApiHumanReviewActionSummary,
  ApiMaterializationInputReviewDecision,
  ApiPersistenceSink,
  ApiRuntimeRealismEvidenceInputReviewDecision,
  ApiRuntimeRealismEvidenceInputReviewDecisionRecord,
  ApiRuntimeVisualEvidenceAttachment,
  ApiRuntimeVisualEvidenceAttachmentRecord,
  ApiRuntimeVisualEvidenceReplayProjection,
  ApiScenarioReviewDecisionRecord,
  ApiScenarioReviewerRole,
  ApiScenarioReviewGateSummary,
  ApiStationRunQueueSnapshot,
  ApiUiXrRuntimeEvidenceConsumerWorkflowSummary,
  RuntimeReviewPacket,
  RuntimeTraceEvents,
} from "./api-types.js";
import { completeBundleIdentityForScenario } from "@openclinxr/case-approval";
import {
  appendAssembledExamFacultyDispositionCommand,
  facultyDispositionConflictBody,
  facultyDispositionStores,
  readAssembledExamFacultyDisposition,
} from "./routes/faculty-disposition-service/index.js";
import { authoredScenarioContentIdentity, bindBuiltBundleIdentityToReviewDecision, bindScenarioReviewDecisionToAuthoredIdentity, childSafetyApprovalProblems, pediatricianSignoffProblemForScenario, persistAuthoredScenarioReviewPromotion } from "@openclinxr/case-approval";
import { buildExamAssemblyScenarioPool } from "@rest-lib/exam-assembly";

/** Route-level helpers shared by the per-domain route modules (composition-root migration). */

export function sessionErrorResponse(context: { json: (body: { error: string }, status: 400 | 404 | 500 | 503) => Response }, error: unknown): Response {
  if (error instanceof Error && error.message.startsWith("Session not found")) {
    return context.json({ error: "session_not_found" }, 404);
  }
  if (error instanceof Error && error.message.startsWith("Actor not found")) {
    return context.json({ error: "actor_not_found" }, 400);
  }
  if (error instanceof Error && error.message.startsWith("Actor response generation failed")) {
    return context.json({ error: "actor_response_generation_failed" }, 503);
  }
  if (error instanceof Error && error.message.startsWith("Cannot ")) {
    return context.json({ error: "station_command_invalid" }, 400);
  }
  if (error instanceof Error && error.message.startsWith("Faculty score draft requires")) {
    return context.json({ error: "review_input_invalid" }, 400);
  }
  return context.json({ error: "runtime_error" }, 500);
}

export async function persistTraceSnapshot(runtime: ScenarioRuntime, persistence: ApiPersistenceSink, stationRunId: string): Promise<void> {
  await persistence.saveTraceEvents?.(stationRunId, runtime.traceEvents(stationRunId));
}

export function parseActorInteractionSource(value: unknown): RouteRuntimeActorInteractionInput["source"] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  if (value["kind"] === "voice_transcript"
    && typeof value["streamId"] === "string"
    && typeof value["transcriptSegmentId"] === "string"
    && typeof value["finalTranscriptText"] === "string"
    && typeof value["provider"] === "string") {
    return {
      kind: "voice_transcript",
      streamId: value["streamId"],
      transcriptSegmentId: value["transcriptSegmentId"],
      finalTranscriptText: value["finalTranscriptText"],
      provider: value["provider"],
      provenanceRefs: parseStringArray(value["provenanceRefs"]),
    };
  }

  if (value["kind"] === "text") {
    return {
      kind: "text",
      provenanceRefs: parseStringArray(value["provenanceRefs"]),
    };
  }

  return undefined;
}

export function isAssetGenerationCapabilityId(value: string): value is AssetGenerationCapabilityId {
  return value === "character-generation"
    || value === "medical-equipment-generation"
    || value === "voice-asset-generation"
    || value === "animation-generation"
    || value === "asset-bake";
}

export function denyIfCannotReadStationRun(
  identity: AuthIdentity,
  sessionOwners: Map<string, string>,
  stationRunId: string,
): { status: 403; body: { error: string; reason: string } } | undefined {
  const ownerLearnerId = sessionOwners.get(stationRunId);
  if (!ownerLearnerId) {
    // Unknown owner (session missing or created outside this app): let handler return 404/error.
    return undefined;
  }
  if (canReadStationRun(identity, ownerLearnerId)) {
    return undefined;
  }
  return {
    status: 403,
    body: { error: "forbidden", reason: "run_ownership_required" },
  };
}

export function createApiFacultyScoreDraftRecord(input: {
  stationRunId: string;
  scenarioId: string;
  facultyScoreDraft: FacultyScoreDraft;
}): ApiFacultyScoreDraftRecord {
  const savedAt = new Date().toISOString();
  return {
    stationRunId: input.stationRunId,
    scenarioId: input.scenarioId,
    draftId: `faculty_score_draft:${input.stationRunId}:${savedAt}`,
    savedAt,
    facultyScoreDraft: input.facultyScoreDraft,
    scoringValidityClaimed: false,
    notEvidenceFor: [...FACULTY_SCORE_DRAFT_NOT_EVIDENCE_FOR],
    claimScope: FACULTY_SCORE_DRAFT_CLAIM_SCOPE,
  };
}

export function coerceRubricScores(value: Record<string, unknown>): Record<string, number> {
  const scores: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      scores[key] = raw;
    }
  }
  return scores;
}

export function summarizeReviewReplayReadiness(input: {
  stationRunId: string;
  packet: RuntimeReviewPacket;
  clinicalEventReviewSummary: ReturnType<typeof summarizeClinicalEventReviewProjections>;
  traceEvents: RuntimeTraceEvents;
  runtimeRealismEvidenceInputReviewDecisionRecord?: ApiRuntimeRealismEvidenceInputReviewDecisionRecord;
  runtimeVisualEvidenceAttachmentRecord?: ApiRuntimeVisualEvidenceAttachmentRecord;
}) {
  const traceSafetyLabels = input.traceEvents.flatMap((event) => {
    const tag = event.tag ?? "";
    return tag.startsWith("unsafe_") || event.eventType.includes("unsafe") || event.eventType.includes("safety")
      ? [tag || event.eventType]
      : [];
  });
  const safetySignalCount = uniqueStrings([...input.packet.unsafeEvents, ...traceSafetyLabels]).length;
  const replayEvidenceReady = input.packet.timeline.length > 0
    && input.traceEvents.length > 0
    && input.clinicalEventReviewSummary.eventCount > 0
    && input.clinicalEventReviewSummary.safeForFacultyReview;
  const iterationSignalPresent = input.packet.missingRequiredTraceTags.length > 0
    || input.packet.lateTraceTags.length > 0
    || safetySignalCount > 0;
  const blockers = [
    input.packet.timeline.length === 0 ? "review_packet_timeline_missing" : undefined,
    input.traceEvents.length === 0 ? "trace_events_missing" : undefined,
    input.clinicalEventReviewSummary.eventCount === 0 ? "durable_clinical_event_summary_empty" : undefined,
    input.clinicalEventReviewSummary.redactedEventCount < input.clinicalEventReviewSummary.eventCount ? "durable_event_redaction_incomplete" : undefined,
    input.clinicalEventReviewSummary.safeForFacultyReview ? undefined : "durable_summary_not_safe_for_faculty_review",
    input.packet.missingRequiredTraceTags.length > 0 ? "missing_required_behaviors_present" : undefined,
    input.packet.lateTraceTags.length > 0 ? "late_required_behaviors_present" : undefined,
    safetySignalCount > 0 ? "safety_signals_present" : undefined,
  ].filter((blocker): blocker is string => Boolean(blocker));
  const reviewPacketEvidenceHandoff = buildReviewPacketEvidenceHandoff(input);
  const runtimeVisualEvidenceReplayProjection = buildRuntimeVisualEvidenceReplayProjection({
    stationRunId: input.stationRunId,
    scenarioId: input.packet.scenarioId,
    ...(input.runtimeRealismEvidenceInputReviewDecisionRecord ? { decisionRecord: input.runtimeRealismEvidenceInputReviewDecisionRecord } : {}),
    ...(input.runtimeVisualEvidenceAttachmentRecord ? { attachmentRecord: input.runtimeVisualEvidenceAttachmentRecord } : {}),
  });
  const assetReleaseLadderReplayProjection = buildAssetReleaseLadderReplayProjection(input.packet.scenarioId);
  const caseDefinedHumanoidPerformanceContract = buildDynamicEncounterFactoryPlanningProjection(
    scenarioBank,
    input.packet.scenarioId,
  ).scenarios.find((scenario) => scenario.scenarioId === input.packet.scenarioId)?.humanoidPerformanceContract;
  const caseDefinedHumanoidRuntimeHandoff = buildCaseDefinedHumanoidRuntimeHandoffForReview(input.packet.scenarioId);

  return {
    stationRunId: input.stationRunId,
    replayEvidenceReady,
    facultyReviewSafe: replayEvidenceReady,
    timelineEntryCount: input.packet.timeline.length,
    traceEventCount: input.traceEvents.length,
    durableEventCount: input.clinicalEventReviewSummary.eventCount,
    redactedDurableEventCount: input.clinicalEventReviewSummary.redactedEventCount,
    missingRequiredBehaviorCount: input.packet.missingRequiredTraceTags.length,
    lateBehaviorCount: input.packet.lateTraceTags.length,
    safetySignalCount,
    blockers,
    recommendedNextAction: !replayEvidenceReady
      ? "attach_review_safe_replay_evidence"
      : iterationSignalPresent
        ? "use_replay_for_scenario_iteration_before_learner_use"
        : "prepare_faculty_debrief_with_score_use_gate",
    replayBoundary: "summary_only_no_private_payloads_or_score_use_claims",
    runtimeEvidenceGateRefs: runtimeEvidenceGateRefsForReviewReplay(),
    generatedBundlePosture: generatedBundlePostureForReviewReplay(),
    reviewPacketEvidenceHandoff,
    ...(runtimeVisualEvidenceReplayProjection ? { runtimeVisualEvidenceReplayProjection } : {}),
    ...(assetReleaseLadderReplayProjection ? { assetReleaseLadderReplayProjection } : {}),
    ...(caseDefinedHumanoidPerformanceContract ? { caseDefinedHumanoidPerformanceContract } : {}),
    ...(caseDefinedHumanoidRuntimeHandoff.length > 0 ? { caseDefinedHumanoidRuntimeHandoff } : {}),
    ...(reviewPacketEvidenceHandoff.xrTraceEvidenceSummary
      ? { xrTraceEvidenceSummary: reviewPacketEvidenceHandoff.xrTraceEvidenceSummary }
      : {}),
  };
}

export function summarizeClinicalEventReviewProjections(projections: ApiClinicalEventReviewProjection[]) {
  const stationRunIds = uniqueStrings(projections.map((projection) => projection.stationRunId));
  const durableStores = uniqueStrings(projections.map((projection) => projection.durableStore));
  return {
    stationRunId: stationRunIds.length === 1 ? (stationRunIds[0] ?? null) : null,
    eventCount: projections.length,
    redactedEventCount: projections.filter((projection) => projection.privatePayloadRedacted).length,
    clinicalEventKinds: countBy(projections.map((projection) => projection.eventKind)),
    traceTags: uniqueStrings(projections.map((projection) => projection.traceTag).filter((tag): tag is string => Boolean(tag))),
    statusCounts: countBy(projections.map((projection) => projection.status ?? "unknown")),
    latestAtSecond: projections.length === 0 ? null : Math.max(...projections.map((projection) => projection.atSecond)),
    durableStore: durableStores.length === 0 ? null : durableStores.length === 1 ? (durableStores[0] ?? null) : "mixed",
    safeForFacultyReview: projections.every((projection) =>
      projection.durableStore === "database_source_of_truth"
      && projection.privatePayloadRedacted
      && !Object.hasOwn(projection.payload, "private")
    ),
  };
}

export function parseRuntimeProfile(value: unknown): RuntimeProfile {
  if (value === "local-development" || value === "local-production" || value === "production") {
    return value;
  }

  return "local-development";
}

export function isExamForm(value: unknown): value is ExamForm {
  return isRecord(value)
    && typeof value["examFormId"] === "string"
    && Array.isArray(value["stationRefs"])
    && value["stationRefs"].every(isStationRef);
}

export function createSeedStationRunQueueSnapshot(
  input: { snapshotId?: unknown; createdAt?: unknown; reviewerId?: unknown },
  scenarios: readonly Scenario[] = scenarioBank,
): ApiStationRunQueueSnapshot {
  return {
    snapshotId: typeof input.snapshotId === "string" && input.snapshotId.length > 0 ? input.snapshotId : `queue_snapshot_${Date.now()}`,
    createdAt: typeof input.createdAt === "string" && input.createdAt.length > 0 ? input.createdAt : new Date().toISOString(),
    ...(typeof input.reviewerId === "string" && input.reviewerId.length > 0 ? { reviewerId: input.reviewerId } : {}),
    queue: createExamStationRunQueue(createStep2CsStyleSeedBlueprint(scenarios), scenarios),
  };
}

/**
 * One exam-form assembly path for both entry points — REST POST /exam-forms
 * and the admin GraphQL assembleExamForm mutation — so the two cannot
 * diverge. Decisions (#108), unchanged from the REST route:
 * - Optional stationCount; default STEP2CS_STATION_COUNT (12).
 * - Blueprint slots from selectExamStationScenarios over the assembly pool
 *   (includes drafts as slot definitions so breakAfterStationOrders stay
 *   consistent).
 * - Form scenarios: only status===approved members of that selection, in
 *   selection order.
 * - When approved count < slot count: assemble the short form against the
 *   full multi-station blueprint (stationCount.ok false / assemblyIssues) —
 *   fail soft, not throw.
 */
export async function assembleExamFormFromAssemblyPool(
  persistence: ApiPersistenceSink,
  input: { examFormId?: string | null | undefined; stationCount?: unknown },
): Promise<ExamForm> {
  const pool = await buildExamAssemblyScenarioPool(persistence);
  const stationCount =
    typeof input.stationCount === "number" && Number.isFinite(input.stationCount) && input.stationCount > 0
      ? Math.floor(input.stationCount)
      : STEP2CS_STATION_COUNT;
  const form = assembleExamForm({
    examFormId: input.examFormId ?? "form_openclinxr_pilot_001",
    blueprint: createDefaultClinicalSkillsBlueprint(pool, { stationCount }),
    scenarios: selectExamStationScenarios(pool, stationCount).filter((scenario) => scenario.status === "approved"),
  });
  await persistence.saveExamForm?.(form);
  return form;
}

export function buildAssetReleaseLadderReplayProjection(scenarioId: string): ApiAssetReleaseLadderReplayProjection | undefined {
  const scenario = scenarioBank.find((candidate) => candidate.scenarioId === scenarioId);
  if (!scenario) return undefined;
  const ladder = findSeedBankAssetReadiness(scenarioId, scenario.version).productionReadinessLadder;
  const blockedAssets = ladder.assetLadders
    .filter((assetLadder) => !assetLadder.productionReady)
    .map((assetLadder) => {
      const firstBlockedStep = assetLadder.steps.find((step) => step.status === "blocked")?.step ?? null;
      return {
        assetId: assetLadder.assetId,
        blockerCount: assetLadder.blockers.length,
        firstBlockedStep,
        blockerIds: [...assetLadder.blockers],
      };
    });

  return {
    schemaVersion: "openclinxr.asset-release-ladder-replay-projection.v1",
    source: "scenario_asset_production_readiness_ladder",
    scenarioId,
    productionReady: false,
    assetCount: ladder.assetCount,
    productionReadyAssetCount: ladder.productionReadyAssetIds.length,
    blockedAssetCount: ladder.blockedAssetIds.length,
    missingRequiredAssetCount: ladder.missingRequiredAssetIds.length,
    stationBudgetStatus: ladder.stationBudget.blockers.length === 0 ? "ready" : "blocked",
    blockerCount: ladder.blockers.length,
    blockerIds: [...ladder.blockers],
    blockedAssets,
    providerExecutionAllowed: false,
    runtimeExecutionAllowed: false,
    learnerLaunchAllowed: false,
    questEvidenceRefreshAllowed: false,
    productionAssetReadinessClaimed: false,
    clinicalValidityClaimed: false,
    scoringValidityClaimed: false,
    claimBoundary: "summary_only_asset_release_ladder_replay_projection_not_release_readiness",
    notEvidenceFor: [
      "provider_availability",
      "runtime_readiness",
      "production_asset_readiness",
      "quest_readiness",
      "clinical_validity",
      "scoring_validity",
      "learner_launch_readiness",
    ],
  };
}

export function buildCaseDefinedHumanoidRuntimeHandoffForReview(scenarioId: string) {
  return createSeedBankSceneGenerationPipelineQueue().workOrders
    .filter((workOrder) => workOrder.scenarioId === scenarioId)
    .flatMap((workOrder) => workOrder.actorWorkOrders.map((actorWorkOrder) => ({
      claimBoundary: actorWorkOrder.humanoidRuntimeReadinessHandoff.claimBoundary,
      actorRole: actorWorkOrder.actorRole,
      workOrderIds: [actorWorkOrder.workOrderId],
      locomotionRequired: actorWorkOrder.humanoidRuntimeReadinessHandoff.locomotionRequired,
      expressionRequired: actorWorkOrder.humanoidRuntimeReadinessHandoff.expressionRequired,
      gazeRequired: actorWorkOrder.humanoidRuntimeReadinessHandoff.gazeRequired,
      lipSyncRequired: actorWorkOrder.humanoidRuntimeReadinessHandoff.lipSyncRequired,
      interactiveRequired: actorWorkOrder.humanoidRuntimeReadinessHandoff.interactiveRequired,
      requiredSignalIds: actorWorkOrder.humanoidRuntimeReadinessHandoff.requiredSignalIds,
      blockers: actorWorkOrder.humanoidRuntimeReadinessHandoff.blockers,
      notEvidenceFor: actorWorkOrder.humanoidRuntimeReadinessHandoff.notEvidenceFor,
    })));
}

export function buildReviewPacketEvidenceHandoff(input: {
  stationRunId: string;
  packet: RuntimeReviewPacket;
  traceEvents: RuntimeTraceEvents;
}) {
  const actorTurnEventTypes = new Set([
    "actor.interaction.routed",
    "actor.response.generated",
    "actor.response.failed",
    "voice.audio.generated",
  ]);
  const xrTraceEvidenceSummary = buildXrTraceEvidenceSummary(input);
  return {
    reviewPacketRef: `review_packet:${input.stationRunId}`,
    traceEventRefs: input.traceEvents.map((event) => `trace_event:${input.stationRunId}:${event.sequence}`),
    patientNoteRef: input.packet.patientNote ? `patient_note:${input.stationRunId}:${input.packet.patientNote.submittedAtSecond}` : null,
    actorTurnRefs: input.traceEvents
      .filter((event) => actorTurnEventTypes.has(event.eventType))
      .map((event) => `actor_turn:${input.stationRunId}:${event.sequence}`),
    timelineEntryCount: input.packet.timeline.length,
    patientNoteAttached: Boolean(input.packet.patientNote),
    actorTurnCount: input.traceEvents.filter((event) => actorTurnEventTypes.has(event.eventType)).length,
    privatePayloadRedacted: true,
    ...(xrTraceEvidenceSummary ? { xrTraceEvidenceSummary } : {}),
    claimBoundary: "review_packet_handoff_summary_only_no_private_payloads" as const,
  };
}

export function buildRuntimeVisualEvidenceReplayProjection(input: {
  stationRunId: string;
  scenarioId: string;
  decisionRecord?: ApiRuntimeRealismEvidenceInputReviewDecisionRecord;
  attachmentRecord?: ApiRuntimeVisualEvidenceAttachmentRecord;
}): ApiRuntimeVisualEvidenceReplayProjection | undefined {
  if (input.attachmentRecord?.scenarioId !== input.scenarioId) {
    return undefined;
  }

  const decisionRecord = input.decisionRecord?.scenarioId === input.scenarioId
    ? input.decisionRecord
    : undefined;
  const reviewedMetadataOnlyCount = decisionRecord?.reviewedDecisionCount ?? 0;
  const heldMetadataOnlyCount = decisionRecord?.heldDecisionCount ?? 0;
  const acceptedActionIds = Array.from(new Set(input.attachmentRecord.attachments.map((attachment) => attachment.actionId))).sort((left, right) => left.localeCompare(right)) as ApiRuntimeVisualEvidenceReplayProjection["acceptedActionIds"];
  const blockerIds = [
    reviewedMetadataOnlyCount === 0 ? "runtime_visual_evidence_review_decisions_missing" : undefined,
    input.attachmentRecord.runtimeEvidenceAttachmentCount === 0 ? "runtime_realism_evidence_refs_missing" : undefined,
    input.attachmentRecord.visualQaEvidenceAttachmentCount === 0 ? "visual_qa_evidence_refs_missing" : undefined,
    "runtime_visual_evidence_refs_are_metadata_only_not_replay_payloads",
  ].filter((blocker): blocker is string => Boolean(blocker));
  const nextActions = [
    input.attachmentRecord.attachmentCount > 0 ? `review ${input.attachmentRecord.attachmentCount} accepted metadata-only runtime/visual refs before scenario iteration` : "attach runtime/visual metadata refs before scenario iteration",
    blockerIds.length > 0 ? `carry forward projection blockers ${blockerIds.slice(0, 3).join(", ")}` : "confirm no runtime/visual projection blockers before scenario iteration",
    "keep runtime, learner, Quest, production, clinical, and scoring gates blocked until real runtime and visual-QA evidence clears review",
  ];
  const uiXrConsumerOperatorWorkflowSummary = buildUiXrConsumerWorkflowSummary(input.attachmentRecord);

  return {
    schemaVersion: "openclinxr.runtime-visual-evidence-replay-projection.v1",
    source: "runtime_visual_evidence_attachment_record_summary",
    stationRunId: input.stationRunId,
    scenarioId: input.scenarioId,
    reviewedMetadataOnlyCount,
    heldMetadataOnlyCount,
    acceptedAttachmentRefCount: input.attachmentRecord.attachmentCount,
    runtimeEvidenceRefCount: input.attachmentRecord.runtimeEvidenceAttachmentCount,
    visualQaEvidenceRefCount: input.attachmentRecord.visualQaEvidenceAttachmentCount,
    acceptedActionIds,
    rawPayloadDisplayed: false,
    providerExecutionAllowed: false,
    runtimeExecutionAllowed: false,
    learnerLaunchAllowed: false,
    questEvidenceRefreshAllowed: false,
    productionAssetReadinessClaimed: false,
    clinicalValidityClaimed: false,
    scoringValidityClaimed: false,
    replayEvidenceReady: false,
    blockerIds,
    nextActions,
    ...(uiXrConsumerOperatorWorkflowSummary ? { uiXrConsumerOperatorWorkflowSummary } : {}),
    claimBoundary: "summary_only_runtime_visual_evidence_replay_projection_not_raw_payload_or_readiness",
    notEvidenceFor: [
      "raw_payload_display",
      "runtime_readiness",
      "learner_launch_readiness",
      "quest_readiness",
      "production_asset_readiness",
      "clinical_validity",
      "scoring_validity",
    ],
  };
}

export function countBy(values: string[]): Record<string, number> {
  return values.reduce<Record<string, number>>((counts, value) => {
    counts[value] = (counts[value] ?? 0) + 1;
    return counts;
  }, {});
}

export function generatedBundlePostureForReviewReplay() {
  const bundle = createEdChestPainLocalLearnerRuntimeAssetBundle();
  const learnerUseGate = evaluateEncounterRuntimeLearnerUseGate(bundle);
  const publicationMetadata = buildEncounterRuntimeBundlePublicationMetadata(bundle);
  return {
    bundleId: bundle.bundleId,
    scenarioId: bundle.scenarioId,
    stationId: bundle.stationId,
    status: publicationMetadata.status,
    learnerRuntimeUseBlocked: true as const,
    learnerRuntimeUseBlockers: learnerUseGate.blockers,
    pendingEvidenceGateIds: learnerUseGate.pendingGateIds,
    attachedEvidenceGateIds: learnerUseGate.attachedGateIds,
    publicationArtifactRefs: publicationMetadata.publicationArtifactRefs,
    claimBoundary: "generated_bundle_posture_blocks_learner_use_until_evidence_gates_attach" as const,
    notEvidenceFor: [...publicationMetadata.notEvidenceFor],
  };
}

export function isStationRef(value: unknown): value is ExamForm["stationRefs"][number] {
  return isRecord(value)
    && typeof value["order"] === "number"
    && typeof value["scenarioId"] === "string"
    && typeof value["scenarioVersion"] === "number"
    && typeof value["title"] === "string";
}

export function runtimeEvidenceGateRefsForReviewReplay() {
  const bundle = createEdChestPainLocalLearnerRuntimeAssetBundle();
  return bundle.evidenceGateRefs.map((gateRef) => ({
    gateId: gateRef.gateId,
    status: gateRef.status,
    evidenceRefs: [...gateRef.evidenceRefs],
    requiredSignalIds: [...gateRef.requiredSignalIds],
    blockers: [...gateRef.blockers],
    notEvidenceFor: [...gateRef.notEvidenceFor],
    claimBoundary: "runtime_evidence_gate_ref_not_learner_or_quest_readiness" as const,
  }));
}

export function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

export function buildUiXrConsumerWorkflowSummary(
  attachmentRecord: ApiRuntimeVisualEvidenceAttachmentRecord,
): ApiUiXrRuntimeEvidenceConsumerWorkflowSummary | undefined {
  const uiXrAttachments = attachmentRecord.attachments.filter((attachment) =>
    attachment.reviewerId === "ui_xr_manual_runtime_evidence_capture_scaffold"
    || attachment.evidenceRef.startsWith("ui-xr-manual-runtime-evidence://")
    || attachment.evidenceRef.startsWith("ui-xr-manual-visual-qa-evidence://")
  );
  if (uiXrAttachments.length === 0) return undefined;
  return {
    schemaVersion: "openclinxr.ui-xr-runtime-evidence-consumer-workflow-summary.v1",
    source: "ui_xr_runtime_evidence_consumer_operator_workflow",
    scenarioId: attachmentRecord['scenarioId'],
    acceptedAttachmentRefCount: uiXrAttachments.length,
    runtimeEvidenceRefCount: uiXrAttachments.filter((attachment) => attachment.actionId === "attach_runtime_realism_evidence_refs").length,
    visualQaEvidenceRefCount: uiXrAttachments.filter((attachment) => attachment.actionId === "attach_visual_qa_evidence_refs").length,
    targetRoute: "/runtime/visual-evidence-attachments",
    method: "POST",
    submitBodyRef: "submitRuntimeVisualEvidenceAttachmentInput",
    submitPreview: {
      route: "/runtime/visual-evidence-attachments",
      bodyRef: "submitRuntimeVisualEvidenceAttachmentInput",
      attachmentCount: uiXrAttachments.length,
      operatorSelectableAttachmentCount: uiXrAttachments.length,
      operatorSelectionEnabled: true,
      operatorSelectionSupport: 'subset-via-count',
      actionIds: uiXrAttachments.map((attachment) => attachment.actionId),
      inputIds: uiXrAttachments.map((attachment) => attachment.inputId),
      localArtifactPaths: uiXrAttachments.map((attachment) => attachment.localArtifactPath),
      rawPayloadDisplayed: false,
      claimBoundary: "ui_xr_consumer_workflow_submit_preview_metadata_only",
    },
    reviewerAction: "submit_metadata_only_runtime_visual_evidence_refs",
    preflightChecks: [
      "scenario_id_matches_payload_and_expected_scenario",
      "attachments_non_empty",
      "raw_payload_hidden",
      "all_execution_and_readiness_gates_false",
    ],
    nextActions: [
      `submit ${uiXrAttachments.length} metadata-only UI-XR runtime/visual refs through the guarded attachment route`,
      "confirm Admin replay projection shows raw payload hidden and all readiness gates false",
      "keep runtime, learner, Quest, production, clinical, and scoring gates blocked until real runtime and visual-QA evidence clears review",
    ],
    rawPayloadDisplayed: false,
    providerExecutionAllowed: false,
    runtimeExecutionAllowed: false,
    learnerLaunchAllowed: false,
    questEvidenceRefreshAllowed: false,
    productionAssetReadinessClaimed: false,
    clinicalValidityClaimed: false,
    scoringValidityClaimed: false,
    blockerIds: ["ui_xr_consumer_refs_are_metadata_only_not_runtime_or_visual_proof"],
    claimBoundary: "summary_only_ui_xr_consumer_workflow_not_raw_payload_or_readiness",
    notEvidenceFor: [
      "raw_payload_display",
      "runtime_readiness",
      "learner_launch_readiness",
      "quest_readiness",
      "production_asset_readiness",
      "clinical_validity",
      "scoring_validity",
    ],
  };
}

export function buildXrTraceEvidenceSummary(input: {
  stationRunId: string;
  traceEvents: RuntimeTraceEvents;
}) {
  const xrEvent = [...input.traceEvents].reverse().find((event) => event.eventType === "xr.trace.interaction");
  if (!xrEvent || !isRecord(xrEvent.payload)) {
    return null;
  }
  const payload = xrEvent.payload;
  const latestTraceTag = typeof payload["latestTraceTag"] === "string" ? payload["latestTraceTag"] : xrEvent.tag ?? null;
  return {
    stationRunId: input.stationRunId,
    source: typeof payload["source"] === "string" ? payload["source"] : xrEvent.source,
    evidenceRef: typeof payload["evidenceRef"] === "string" ? payload["evidenceRef"] : `trace_event:${input.stationRunId}:${xrEvent.sequence}`,
    activeLocomotionSource: typeof payload["activeLocomotionSource"] === "string" ? payload["activeLocomotionSource"] : null,
    locomotionDistanceMeters: typeof payload["locomotionDistanceMeters"] === "number" ? payload["locomotionDistanceMeters"] : null,
    locomotionTurnRadians: typeof payload["locomotionTurnRadians"] === "number" ? payload["locomotionTurnRadians"] : null,
    interactionSignalRefs: Array.isArray(payload["interactionSignalRefs"])
      ? payload["interactionSignalRefs"].filter((value): value is string => typeof value === "string")
      : [],
    latestTraceTag,
    latestTraceLatencyMs: typeof payload["latestTraceLatencyMs"] === "number" ? payload["latestTraceLatencyMs"] : null,
    blockers: Array.isArray(payload["blockers"])
      ? payload["blockers"].filter((value): value is string => typeof value === "string")
      : [],
    claimBoundary: "xr_trace_evidence_summary_not_score_use_quest_readiness_clinical_validity_or_raw_payload_readiness" as const,
  };
}

export function createSeedBankSceneGenerationPipelineQueue() {
  return buildScenarioSceneGenerationPipelineWorkOrderQueue(scenarioBank);
}

export function findSeedBankAssetReadiness(scenarioId: string, version: number) {
  const scenarioExists = scenarioBank.some((scenario) => scenario.scenarioId === scenarioId && scenario.version === version);
  if (!scenarioExists) {
    throw new Error(`Scenario not found: ${scenarioId} v${version}`);
  }

  const readiness = createSeedBankAssetReadiness().find((candidate) => candidate.scenarioId === scenarioId);
  if (!readiness) {
    throw new Error(`Scenario asset readiness not found: ${scenarioId} v${version}`);
  }

  return readiness;
}

/**
 * Resolves the repo root for the measured-geometry check the same way `readRepoGeneratedJsonIfExists`
 * does: the process cwd (the root when the API runs from the monorepo root, as tests do), then the
 * `../..` hop that lands on the repo root from `apps/api`. The first candidate that actually holds
 * the GLB the artifact names wins; when neither does (e.g. a deployed image without the assets) the
 * caller degrades to the cwd and the freshness check reports everything stale — the fail-closed
 * outcome, not a silent trust of the committed numbers.
 */
function measuredGeometryRepoRoot(doc: unknown): string {
  const sources = (doc as { sources?: Record<string, string> } | undefined)?.sources ?? {};
  const firstSource = Object.values(sources).find((rel): rel is string => typeof rel === "string" && rel.length > 0);
  if (firstSource !== undefined) {
    for (const candidate of [process.cwd(), path.resolve(process.cwd(), "../..")]) {
      if (existsSync(path.resolve(candidate, firstSource))) return candidate;
    }
  }
  return process.cwd();
}

export function createSeedBankAssetReadiness(doc?: unknown) {
  const registry = new InMemoryAssetRegistry();
  for (const scenario of scenarioBank) {
    for (const manifest of createScenarioPlaceholderManifests(scenario)) {
      registry.upsert(manifest);
    }
  }

  // #711: the verdict only trusts counts whose fingerprint still matches the GLB on disk. A stale
  // artifact drops that count so #700's typed `station_triangle_measurements_incomplete` fires for
  // the affected station instead of a silent fall back to declarations or the stale number. The
  // default document is the same one the barrel resolves (the built copy the verdict reads), and
  // the optional override lets a stale document be exercised without mutating a tracked file.
  const artifact = doc ?? MEASURED_STATION_GEOMETRY;
  const triangles = freshMeasuredTriangleCounts(artifact, measuredGeometryRepoRoot(artifact));

  return scenarioBank.map((scenario) => ({
    // #705: weigh shipped geometry, not declarations. The counts are the build-time artifact
    // MEASURED_STATION_GEOMETRY (measured-station-geometry.json); scenarios whose assets are not
    // in it fail closed with station_triangle_measurements_incomplete via #700's seam.
    ...registry.evaluateScenarioReadiness(scenario, triangles),
    preparationStatus: "prepared" as const,
    productionReadinessLadder: registry.evaluateScenarioProductionReadinessLadder(scenario),
  }));
}

export function approvedRuntimeAssetReviewEvidence(decisions: RuntimeAssetReviewDecision[]): string[] {
  return decisions
    .filter((decision) => decision.decision === "approved_for_local_runtime")
    .flatMap((decision) => decision.evidenceRefs)
    .filter((evidenceRef) => evidenceRef.trim().length > 0);
}

export function buildHumanReviewActions(input: {
  scenarioId: string;
  runtimeAssetReviewDecisions: RuntimeAssetReviewDecision[];
  learnerRuntimeUseBlockers: string[];
  humanoidMetadataBlockerIds: string[];
}): ApiHumanReviewActionSummary[] {
  const approvedRuntimeEvidenceRefs = approvedRuntimeAssetReviewEvidence(input.runtimeAssetReviewDecisions);
  const scenarioReviewGate = buildScenarioReviewGateSummary(input.scenarioId);

  return [
    {
      actionId: "attach_runtime_asset_review_decisions",
      status: approvedRuntimeEvidenceRefs.length > 0 ? "complete" : "available",
      label: "Attach local runtime asset review decisions",
      blockerIds: approvedRuntimeEvidenceRefs.length > 0 ? [] : ["runtime_asset_review_decisions_missing"],
      evidenceRefs: approvedRuntimeEvidenceRefs,
      claimBoundary: "human_review_action_not_automated_approval",
    },
    {
      actionId: "review_humanoid_realism_metadata",
      status: input.learnerRuntimeUseBlockers.includes("runtime_realism_evidence_not_attached_to_encounter_bundle") ? "available" : "complete",
      label: "Review humanoid realism metadata and evidence blockers",
      blockerIds: input.humanoidMetadataBlockerIds,
      evidenceRefs: [],
      claimBoundary: "human_review_action_not_automated_approval",
    },
    {
      actionId: "review_runtime_bundle_assembly_audit",
      status: input.learnerRuntimeUseBlockers.length > 0 ? "available" : "complete",
      label: "Review runtime bundle assembly audit and learner-use gates",
      blockerIds: input.learnerRuntimeUseBlockers,
      evidenceRefs: [],
      claimBoundary: "human_review_action_not_automated_approval",
    },
    {
      actionId: "resolve_scenario_approval_boundary",
      status: scenarioReviewGate.learnerUseBlocked ? "blocked" : "complete",
      label: "Resolve scenario status and no-approval boundary",
      blockerIds: scenarioReviewGate.blockerIds,
      evidenceRefs: [],
      claimBoundary: "human_review_action_not_automated_approval",
    },
  ];
}

export function buildScenarioReviewGateSummary(scenarioId: string): ApiScenarioReviewGateSummary {
  const scenario = scenarioBank.find((candidate) => candidate.scenarioId === scenarioId);
  const scenarioStatus = scenario?.status ?? "unknown";
  const blockerIds = scenarioStatus === "approved" ? [] : [`scenario_status:${scenarioStatus}`, "human_scenario_approval_required"];

  return {
    scenarioStatus,
    approvalBoundary: scenarioStatus === "approved" ? "approved_scenario_factory_planning_only" : "draft_no_learner_use_without_human_approval",
    learnerUseBlocked: blockerIds.length > 0,
    blockerIds,
    claimBoundary: "scenario_status_gate_not_clinical_or_production_readiness",
  };
}

export function checklist(
  checkId:
    | "confirm_selector_guard_remains_disabled"
    | "confirm_provider_execution_disabled"
    | "confirm_learner_launch_blocked"
    | "confirm_no_readiness_claims",
  blockerIds: string[],
) {
  return { checkId, status: "required_before_runtime_wiring" as const, blockerIds };
}

/**
 * Complete persisted case for faculty review (U5): the authored document of
 * the exact version when one exists, else the built-in bank fixture of that
 * exact version. The faculty-only route gate (same check as
 * submitScenarioReview) is what keeps this behind reviewer roles; ordinary
 * Scenario fields never select these contents.
 */
async function findCompleteScenarioForFacultyCase(
  persistence: ApiPersistenceSink,
  scenarioId: string,
  version: number,
): Promise<Scenario | undefined> {
  const listed = (await Promise.resolve(persistence.listAuthoredScenarios?.() ?? [])) as Scenario[];
  const exact = listed.find((candidate) => candidate.scenarioId === scenarioId && candidate.version === version);
  if (exact) return exact;
  const latest = await Promise.resolve(persistence.getAuthoredScenario?.(scenarioId));
  if (latest && latest.version === version) return latest;
  return scenarioBank.find((candidate) => candidate.scenarioId === scenarioId && candidate.version === version);
}

async function projectFacultyScenarioCase(scenario: Scenario) {
  return {
    scenarioId: scenario.scenarioId,
    version: scenario.version,
    title: scenario.title,
    authoredContentIdentity: authoredScenarioContentIdentity(scenario),
    // P1: which verified build an approval would bind (null = none built).
    builtBundleIdentity: (await completeBundleIdentityForScenario({ scenario })) ?? null,
    // P3: recipe presence only (never the picks) so the review page can
    // say "Not built yet" for a recipe case with no complete build.
    hasFactoryRecipe: scenario.factoryRecipe !== undefined,
    clinicalObjectives: scenario.clinicalObjectives,
    equipment: [...(scenario.equipment ?? [])],
    actors: scenario.actors.map((actor) => ({
      actorId: actor.actorId,
      role: actor.role,
      displayName: actor.displayName,
      demeanor: actor.demeanor ?? null,
      age: actor.phenotype?.age ?? null,
      openingUtterance: actor.openingUtterance ?? null,
      hiddenFacts: [...(actor.hiddenFacts ?? [])],
      touchResponses: (actor.bodyMechanics?.touchResponses ?? []).map((touch) => ({
        region: touch.region,
        responseKind: touch.responseKind,
        emotion: touch.emotion,
        dialogueLine: touch.dialogueLine,
        traceTag: touch.traceTag,
      })),
      // U9: the author's appearance description for the reviewer page.
      // Structured factory tokens only; the selection seed/note values never
      // ride along, only whether the skin tone was chosen at random.
      appearance:
        actor.phenotype === undefined
          ? null
          : {
              genderPresentation:
                typeof actor.phenotype.gender_presentation === "string"
                  ? actor.phenotype.gender_presentation
                  : null,
              bodyProfile:
                typeof actor.phenotype.body_profile === "string" ? actor.phenotype.body_profile : null,
              build: typeof actor.phenotype.build === "string" ? actor.phenotype.build : null,
              skinTone: typeof actor.phenotype.skin_tone === "string" ? actor.phenotype.skin_tone : null,
              hairColor: typeof actor.phenotype.hair_color === "string" ? actor.phenotype.hair_color : null,
              hairStyle:
                typeof (actor.phenotype as unknown as Record<string, unknown>)["hair_style"] === "string"
                  ? ((actor.phenotype as unknown as Record<string, unknown>)["hair_style"] as string)
                  : null,
              heightCm: typeof actor.phenotype.height_cm === "number" ? actor.phenotype.height_cm : null,
              clothingStyle:
                typeof actor.phenotype.clothing_style === "string" ? actor.phenotype.clothing_style : null,
              garmentLayers: [...(actor.phenotype.garmentLayers ?? [])],
              skinToneChosenAtRandom:
                typeof actor.phenotype.skin_tone_selection_seed === "string" &&
                actor.phenotype.skin_tone_selection_seed.length > 0,
            },
    })),
    reviewRubric: scenario.reviewRubric.map((row) => ({
      rubricId: row.rubricId,
      label: row.label,
      requiredTraceTags: [...row.requiredTraceTags],
    })),
    eventSchedule: scenario.eventSchedule.map((event) => ({
      eventId: event.eventId,
      atSecond: event.atSecond,
      actorId: event.actorId,
      tag: event.tag,
    })),
    // U6: the clinician's clinical block, faculty-gated with this query.
    // Absent on the case reads as null ("not written yet"), never invented.
    clinical: scenario.clinical === undefined ? null : {
      history: [...(scenario.clinical.history ?? [])],
      medications: [...(scenario.clinical.medications ?? [])],
      allergies: [...(scenario.clinical.allergies ?? [])],
      initialVitals: scenario.clinical.initialVitals === undefined ? null : {
        systolicMmHg: scenario.clinical.initialVitals.systolicMmHg ?? null,
        diastolicMmHg: scenario.clinical.initialVitals.diastolicMmHg ?? null,
        heartRateBpm: scenario.clinical.initialVitals.heartRateBpm ?? null,
        respiratoryRateBpm: scenario.clinical.initialVitals.respiratoryRateBpm ?? null,
        temperatureC: scenario.clinical.initialVitals.temperatureC ?? null,
        spo2Percent: scenario.clinical.initialVitals.spo2Percent ?? null,
      },
      examination: [...(scenario.clinical.examination ?? [])],
      investigations: [...(scenario.clinical.investigations ?? [])],
    },
  };
}

export function createAdminGraphqlRoot(
  runtime: ScenarioRuntime,
  persistence: ApiPersistenceSink,
  scenarioOverrides: Map<string, AdminGraphqlScenario>,
  state: {
    runtimeRealismEvidenceInputReviewDecisionRecord?: ApiRuntimeRealismEvidenceInputReviewDecisionRecord;
    runtimeVisualEvidenceAttachmentRecord?: ApiRuntimeVisualEvidenceAttachmentRecord;
  } = {},
): AdminGraphqlRootValue {
  return {
    assetReadiness: async ({ scenarioId, version }) => {
      const id = String(scenarioId);
      // Built-in cases keep their measured readiness and its errors: the seed
      // lookup runs uncaught, so a bank case whose readiness cannot be built
      // still fails loudly instead of being reported as merely unprepared.
      if (scenarioBank.some((scenario) => scenario.scenarioId === id && scenario.version === version)) {
        return { ...findSeedBankAssetReadiness(id, version), preparationStatus: "prepared" as const };
      }
      const scenarios = await listAdminGraphqlScenarios(persistence, scenarioOverrides);
      if (!scenarios.some((scenario) => scenario.scenarioId === id && scenario.version === version)) {
        throw new Error(`Scenario not found: ${id} v${version}`);
      }
      // P2: preparation follows the real build state — an authored case
      // with a verified complete build is prepared (the review page names
      // that build on the gate panel); without one it is not prepared.
      // Say so explicitly with null readiness values rather than inventing
      // a measured-looking readiness for assets that were never prepared.
      const complete = await findCompleteScenarioForFacultyCase(persistence, id, version);
      const builtIdentity =
        complete === undefined ? undefined : await completeBundleIdentityForScenario({ scenario: complete });
      return {
        scenarioId: id,
        preparationStatus: (builtIdentity !== undefined ? "prepared" : "not_prepared") as "prepared" | "not_prepared",
        devReady: null,
        productionReady: null,
        missingRequiredAssetIds: null,
        blockedAssets: null,
        productionBlockedAssets: null,
        productionReadinessLadder: null,
      };
    },
    scenario: async ({ scenarioId, version }) =>
      (await listAdminGraphqlScenarios(persistence, scenarioOverrides)).find((scenario) =>
        scenario.scenarioId === scenarioId && (version === undefined || scenario.version === version)
      ),
    scenarios: async ({ status }) =>
      (await listAdminGraphqlScenarios(persistence, scenarioOverrides)).filter((scenario) => status === undefined || scenario.status === status),
    examForm: async ({ examFormId }) => persistence.loadExamForm?.(String(examFormId)),
    scenarioReviewDecisions: async ({ scenarioId, version }) =>
      (await listScenarioReviewDecisionRecords(persistence))
        .filter((decision) => decision.scenarioId === String(scenarioId) && decision.version === version),
    facultyScenarioCase: async ({ scenarioId, version }) => {
      const complete = await findCompleteScenarioForFacultyCase(persistence, String(scenarioId), version);
      return complete === undefined ? null : await projectFacultyScenarioCase(complete);
    },
    reviewPacket: ({ stationRunId }) => runtime.reviewPacket(String(stationRunId)),
    clinicalEventReviewSummary: async ({ stationRunId }) =>
      summarizeClinicalEventReviewProjections(
        await persistence.listClinicalEventReviewProjections?.(String(stationRunId)) ?? [],
      ),
    reviewReplayReadinessSummary: async ({ stationRunId }) => {
      const stationRunIdString = String(stationRunId);
      const clinicalEventReviewSummary = summarizeClinicalEventReviewProjections(
        await persistence.listClinicalEventReviewProjections?.(stationRunIdString) ?? [],
      );
      return summarizeReviewReplayReadiness({
        stationRunId: stationRunIdString,
        packet: runtime.reviewPacket(stationRunIdString),
        clinicalEventReviewSummary,
        traceEvents: runtime.traceEvents(stationRunIdString),
        ...(state.runtimeRealismEvidenceInputReviewDecisionRecord ? { runtimeRealismEvidenceInputReviewDecisionRecord: state.runtimeRealismEvidenceInputReviewDecisionRecord } : {}),
        ...(state.runtimeVisualEvidenceAttachmentRecord ? { runtimeVisualEvidenceAttachmentRecord: state.runtimeVisualEvidenceAttachmentRecord } : {}),
      });
    },
    traceEvents: ({ stationRunId }) => runtime.traceEvents(String(stationRunId)),
    assembleExamForm: async ({ input }) =>
      // Same assembly path as REST POST /exam-forms (assembleExamFormFromAssemblyPool),
      // including persistence, so neither entry can drift from the other.
      assembleExamFormFromAssemblyPool(persistence, {
        examFormId: input.examFormId,
        stationCount: input.stationCount,
      }),
    submitScenarioReview: async ({ input }) => {
      const adminScenarios = await listAdminGraphqlScenarios(persistence, scenarioOverrides);
      const scenario = adminScenarios.find((candidate) => candidate.scenarioId === input.scenarioId && candidate.version === input.version);
      if (!scenario) {
        throw new Error(`Scenario not found: ${input.scenarioId} v${input.version}`);
      }

      // MVP8B: signing off a retired version is refused before anything is
      // recorded or promoted, so the stored document is left exactly as it
      // was. A new version started from it is a different document.
      const storedForReview = (await findCompleteScenarioForFacultyCase(persistence, String(input.scenarioId), input.version));
      if (storedForReview?.status === "retired") {
        throw new Error("This version is retired. Start a new version to change it.");
      }

      const reviewGate = parseScenarioReviewGate(input.reviewerRole);
      validateScenarioReviewDecisionInput(input);

      const reviewDecision = await bindScenarioReviewDecisionToAuthoredIdentity(toApiScenarioReviewDecisionRecord(input, reviewGate), scenario, persistence);

      // CH1: an approval decision on a child case blocks while any
      // child-safety rule is broken (saving only warns). Runs after the
      // identity bind so stale/missing identity still refuses first, as
      // before. Changes-requested decisions are unaffected.
      if (input.decision === AdminGraphqlReviewDecision.Approved) {
        const childProblems = await childSafetyApprovalProblems(persistence, scenario as unknown as { scenarioId: string; version: number } & Record<string, unknown>);
        if (childProblems.length > 0) {
          throw new Error(`Scenario approval refused: ${childProblems.join(" ")}`);
        }
      }
      // RV1: the clinical step of a child case (any actor under 18, or a
      // stated age that cannot be read) counts only when the decision
      // states the reviewer's specialty as pediatrician. The stated
      // specialty is a statement by the person signing, not proof.
      // Adult cases and changes-requested decisions are unaffected.
      if (input.decision === AdminGraphqlReviewDecision.Approved && reviewGate === "clinical") {
        const specialtyProblem = await pediatricianSignoffProblemForScenario(
          persistence,
          scenario as unknown as { scenarioId: string; version: number } & Record<string, unknown>,
          reviewDecision.reviewerSpecialty,
        );
        if (specialtyProblem !== undefined) {
          throw new Error(`Scenario approval refused: ${specialtyProblem}`);
        }
      }
      // P1: the server resolves and snapshots the built bundle at approval.
      await bindBuiltBundleIdentityToReviewDecision(reviewDecision, persistence);
      const nextScenario = applyScenarioReviewDecision(scenario, reviewDecision);
      await persistence.saveScenarioReviewDecision?.(reviewDecision);
      const persisted = await persistAuthoredScenarioReviewPromotion(persistence, nextScenario);
      scenarioOverrides.set(scenarioVersionKey(persisted.scenarioId, persisted.version), persisted);
      return persisted;
    },
    stationRunQueueSnapshots: async ({ blueprintId }) => Promise.resolve(persistence.listStationRunQueueSnapshots?.(blueprintId) ?? []),
    createStationRunQueueSnapshot: async ({ input }) => {
      // MVP8B: the queue is built from the assembly pool (never the raw
      // fixture bank), so a retired built-in case is not offered here either.
      const snapshot = createSeedStationRunQueueSnapshot(input, await buildExamAssemblyScenarioPool(persistence));
      await persistence.saveStationRunQueueSnapshot?.(snapshot);
      return snapshot;
    },
    saveFacultyScoreDraft: async ({ input }) => {
      const stationRunId = String(input.stationRunId);
      const packet = runtime.saveFacultyScoreDraft(stationRunId, {
        reviewerId: String(input.reviewerId),
        comments: input.comments,
        rubricScores: isRecord(input.rubricScores) ? input.rubricScores : {},
      });
      await persistence.saveTraceEvents?.(stationRunId, runtime.traceEvents(stationRunId));
      await persistence.saveReviewPacket?.(stationRunId, packet);
      return packet;
    },
    assembledExamFacultyDisposition: async ({ examRunId }) =>
      readAssembledExamFacultyDisposition(facultyDispositionStores(persistence), String(examRunId)),
    appendAssembledExamFacultyDisposition: async ({ input }) => {
      const result = await appendAssembledExamFacultyDispositionCommand(
        facultyDispositionStores(persistence),
        String(input.examRunId),
        input as unknown as Record<string, unknown>,
        DEFAULT_DEV_AUTH_IDENTITY,
      );
      if (result.kind === "ok") {
        return result.trail;
      }
      if (result.kind === "conflict") {
        return facultyDispositionConflictBody(result.error, result.reason);
      }
      if (result.kind === "not_found") {
        throw new Error("assembled_exam_review_packet_not_found");
      }
      throw new Error(`${result.error}:${result.reason}`);
    },
  };
}

export function createSeedBankEnvironmentGenerationQueue() {
  return buildEnvironmentGenerationQueue(
    scenarioBank,
    scenarioBank.flatMap((scenario) => createScenarioPlaceholderManifests(scenario)),
  );
}

export function createSeedBankEnvironmentWorkOrderQueue() {
  return buildEnvironmentGenerationWorkOrderQueue(createSeedBankEnvironmentGenerationQueue());
}

export function hasApprovedRuntimeAssetReviewEvidence(decisions: RuntimeAssetReviewDecision[]): boolean {
  return approvedRuntimeAssetReviewEvidence(decisions).length > 0;
}

export function isFacultyOnlyGraphqlOperation(operationName: string, query: string): boolean {
  if (FACULTY_ONLY_GRAPHQL_OPERATIONS.has(operationName)) {
    return true;
  }
  // Fallback when clients omit operationName: detect mutation field names.
  return /\bsaveFacultyScoreDraft\b/.test(query)
    || /\bsubmitScenarioReview\b/.test(query)
    || /\bappendAssembledExamFacultyDisposition\b/.test(query)
    || /\bassembledExamFacultyDisposition\b/.test(query)
    || /\bfacultyScenarioCase\b/.test(query);
}

export function isMaterializationInputReviewDecision(value: unknown): value is ApiMaterializationInputReviewDecision {
  return isRecord(value)
    && (
      value["actionId"] === "review_actor_materialization_inputs"
      || value["actionId"] === "hold_actor_materialization_inputs"
      || value["actionId"] === "review_equipment_materialization_inputs"
      || value["actionId"] === "hold_equipment_materialization_inputs"
    )
    && typeof value["reviewerId"] === "string"
    && (value["decision"] === "reviewed_metadata_only" || value["decision"] === "held_metadata_only")
    && typeof value["comments"] === "string"
    && Array.isArray(value["evidenceRefs"])
    && value["evidenceRefs"].every((ref) => typeof ref === "string")
    && typeof value["reviewedAt"] === "string";
}

export function isRawUiXrManualPerformancePayload(value: Record<string, unknown>): boolean {
  return "runtimeVisualEvidenceCaptureScaffold" in value
    || "manualPerformanceDraft" in value
    || "captureSummary" in value
    || "runtimeEvidenceConsumerReadiness" in value;
}

export function isRuntimeAssetReviewDecision(value: unknown): value is RuntimeAssetReviewDecision {
  return isRecord(value)
    && typeof value["assetId"] === "string"
    && ["asset_pipeline", "clinical_simulation", "xr_performance", "security_privacy"].includes(String(value["reviewerRole"]))
    && typeof value["reviewerId"] === "string"
    && (value["decision"] === "approved_for_local_runtime" || value["decision"] === "changes_requested")
    && typeof value["comments"] === "string"
    && Array.isArray(value["evidenceRefs"])
    && value["evidenceRefs"].every((ref) => typeof ref === "string")
    && typeof value["reviewedAt"] === "string";
}

export function isRuntimeRealismEvidenceInputReviewDecision(value: unknown): value is ApiRuntimeRealismEvidenceInputReviewDecision {
  return isRecord(value)
    && typeof value["inputId"] === "string"
    && (value["inputKind"] === "runtime_realism_signal_input" || value["inputKind"] === "visual_qa_review_input")
    && typeof value["reviewerId"] === "string"
    && (value["decision"] === "reviewed_metadata_only" || value["decision"] === "held_metadata_only")
    && typeof value["comments"] === "string"
    && Array.isArray(value["evidenceRefs"])
    && value["evidenceRefs"].every((ref) => typeof ref === "string")
    && typeof value["reviewedAt"] === "string";
}

export function isRuntimeVisualEvidenceAttachment(value: unknown): value is ApiRuntimeVisualEvidenceAttachment {
  return isRecord(value)
    && (value["actionId"] === "attach_runtime_realism_evidence_refs" || value["actionId"] === "attach_visual_qa_evidence_refs")
    && typeof value["inputId"] === "string"
    && (value["inputKind"] === "runtime_realism_signal_input" || value["inputKind"] === "visual_qa_review_input")
    && typeof value["evidenceRef"] === "string"
    && typeof value["localArtifactPath"] === "string"
    && typeof value["reviewerId"] === "string"
    && (value["attachmentStatus"] === "attached_metadata_only" || value["attachmentStatus"] === "held_metadata_only")
    && typeof value["comments"] === "string"
    && typeof value["attachedAt"] === "string";
}

export function parsePublicationTargetUse(value: unknown): PublicationTargetUse {
  if (value === "pilot_research" || value === "summative") {
    return value;
  }
  return "local_formative";
}

export function parseReviewerEvidence(value: unknown): ReviewerEvidence[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter(isReviewerEvidence);
}

export const FACULTY_ONLY_GRAPHQL_OPERATIONS = new Set([
  "SaveFacultyScoreDraft",
  "SubmitScenarioReview",
  "AssembledExamFacultyDisposition",
  "AppendAssembledExamFacultyDisposition",
  "FacultyScenarioCase",
]);

export function applyScenarioReviewDecision(
  scenario: AdminGraphqlScenario,
  reviewDecision: ApiScenarioReviewDecisionRecord,
): AdminGraphqlScenario {
  const nextReview = {
    ...scenario.review,
    [reviewDecision.reviewerRole]: reviewDecision.decision,
  };

  return {
    ...scenario,
    review: nextReview,
    status: scenarioStatusForReview(nextReview),
  };
}

export function isReviewerEvidence(value: unknown): value is ReviewerEvidence {
  return isRecord(value)
    && typeof value["reviewerRole"] === "string"
    && typeof value["reviewerId"] === "string"
    && (value["decision"] === "approved" || value["decision"] === "changes_requested")
    && typeof value["comments"] === "string"
    && Array.isArray(value["evidenceRefs"])
    && value["evidenceRefs"].every((ref) => typeof ref === "string")
    && typeof value["reviewedAt"] === "string";
}

// Re-export for external consumers that still import from api-route-support.
export { listAdminGraphqlScenarios, toAdminGraphqlScenario };

export async function listScenarioReviewDecisionRecords(
  persistence: ApiPersistenceSink,
): Promise<ApiScenarioReviewDecisionRecord[]> {
  const reviewDecisions = await Promise.resolve(persistence.listScenarioReviewDecisions?.() ?? []);
  return [...reviewDecisions].sort(compareScenarioReviewDecisions);
}

export function parseScenarioReviewGate(reviewerRole: string): ApiScenarioReviewerRole {
  if (reviewerRole === "clinical" || reviewerRole === "psychometric" || reviewerRole === "legal" || reviewerRole === "simulationQa") {
    return reviewerRole;
  }

  throw new Error(`Unsupported scenario review gate: ${reviewerRole}`);
}

export function scenarioVersionKey(scenarioId: string, version: number): string {
  return `${scenarioId}:${version}`;
}

export function toApiScenarioReviewDecisionRecord(
  input: {
    scenarioId: string | number;
    version: number;
    reviewerId: string | number;
    reviewerSpecialty?: string | null;
    decision: AdminGraphqlReviewDecision;
    comments: string;
    evidenceRefs: Array<string>;
  },
  reviewerRole: ApiScenarioReviewerRole,
): ApiScenarioReviewDecisionRecord {
  const reviewerSpecialty = statedReviewerSpecialty(input.reviewerSpecialty);
  return {
    scenarioId: String(input.scenarioId),
    version: input.version,
    reviewerRole,
    reviewerId: String(input.reviewerId),
    ...(reviewerSpecialty === undefined ? {} : { reviewerSpecialty }),
    decision: input.decision === AdminGraphqlReviewDecision.Approved ? "approved" : "changes_requested",
    comments: input.comments,
    evidenceRefs: [...input.evidenceRefs],
    reviewedAt: new Date().toISOString(),
  };
}

function statedReviewerSpecialty(value: string | null | undefined): ReviewerSpecialty | undefined {
  if (value === undefined || value === null || value.trim().length === 0) return undefined;
  return isReviewerSpecialty(value) ? value : undefined;
}

export function validateScenarioReviewDecisionInput(input: {
  reviewerId: string | number;
  reviewerSpecialty?: string | null;
  comments: string;
  evidenceRefs: Array<string>;
}): void {
  if (String(input.reviewerId).trim().length === 0) {
    throw new Error("Scenario review decision requires reviewerId.");
  }
  if (input.comments.trim().length === 0) {
    throw new Error("Scenario review decision requires comments.");
  }
  if (input.evidenceRefs.length === 0 || input.evidenceRefs.some((evidenceRef) => evidenceRef.trim().length === 0)) {
    throw new Error("Scenario review decision requires evidenceRefs.");
  }
  // RV1: a stated specialty must be one value from the fixed list. An
  // unstated specialty stays allowed here (older clients, adult cases);
  // the pediatrician requirement for a child case's clinical step is
  // enforced where the decision is accepted, in submitScenarioReview.
  if (
    input.reviewerSpecialty !== undefined
    && input.reviewerSpecialty !== null
    && input.reviewerSpecialty.trim().length > 0
    && !isReviewerSpecialty(input.reviewerSpecialty)
  ) {
    throw new Error(
      "Scenario review decision reviewerSpecialty must be one of: pediatrician, clinician, psychometrician, legal, simulation_qa.",
    );
  }
}

export function compareScenarioReviewDecisions(left: ApiScenarioReviewDecisionRecord, right: ApiScenarioReviewDecisionRecord): number {
  return Date.parse(left.reviewedAt) - Date.parse(right.reviewedAt)
    || left.scenarioId.localeCompare(right.scenarioId)
    || left.version - right.version
    || left.reviewerRole.localeCompare(right.reviewerRole)
    || left.reviewerId.localeCompare(right.reviewerId);
}

export function scenarioStatusForReview(review: AdminGraphqlScenario["review"]): AdminGraphqlScenario["status"] {
  if (Object.values(review).every((state) => state === "approved")) {
    return AdminGraphqlScenarioStatus.Approved;
  }
  if (Object.values(review).some((state) => state === "changes_requested")) {
    return AdminGraphqlScenarioStatus.Draft;
  }
  return AdminGraphqlScenarioStatus.ReadyForReview;
}
