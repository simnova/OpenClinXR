import { resolveSessionLearnerId } from "@openclinxr/auth";
import type { ExamForm, ExamTimingPlan } from "@openclinxr/exam-assembly";
import {
  ASSEMBLED_EXAM_PHASE_BY_TYPE,
  ASSEMBLED_EXAM_PHASE_TRANSITION_TYPES,
  type AssembledExamPhaseTransitionType,
} from "@openclinxr/review-workflow";
import {
  type AssembledExamAdmittedPhaseEvent,
  type AssembledExamLedgerResumeProjection,
  type AssembledExamResumeDecision,
  resumeAssembledExam,
} from "@openclinxr/scenario-runtime";
import {
  ATTEMPT_MANIFEST_STATION_PHASE_TYPES,
  attemptManifestClaimBoundary,
  attemptManifestNotEvidenceFor,
  createImmutableAttemptManifest,
  reconstructOrderedAttemptSegmentsFromManifest,
  type ReplayableAttemptManifest,
} from "@openclinxr/session-state";
import type { Hono } from "hono";
import { readJsonBody } from "../json-body.js";
import type { ApiAppContext } from "../api-app-context.js";
import { denyIfCannotReadStationRun, isExamForm } from "../api-route-support.js";
import { isRecord, stripLearnerBranchScheduling } from "../api-support.js";
import { examClockContract, examNow, examStepTimes } from "./assembled-exam-clock.js";
import type { ApiAppVariables } from "../api-types.js";
import {
  type ApiAssembledExamAdmittedPhaseEvent,
  type ApiAssembledExamRunRecord,
  type ApiAssembledExamStationBinding,
  type ApiRuntimeDurableStore,
  createScenarioRuntimeDurableStoreFromApiPersistence,
} from "../runtime-durable-store.js";
import {
  ASSEMBLED_EXAM_RUNS_PATH,
  ASSEMBLED_EXAM_RUN_PATH,
  ASSEMBLED_EXAM_RUN_PHASE_EVENTS_PATH,
  ASSEMBLED_EXAM_SEALED_RECORD_PATH,
  assembledExamRunClaimBoundary,
  assembledExamRunNotEvidenceFor,
} from "@rest-lib/exam-assembly";

/** An exam-code learner token opens only its own exam form's runs (SIGN3). */
function examScopeDenied(identity: { examFormId?: string } | undefined, examFormId: string): boolean {
  return identity?.examFormId !== undefined && identity.examFormId !== examFormId;
}

const PHASE_RANK = new Map<string, number>(
  ASSEMBLED_EXAM_PHASE_TRANSITION_TYPES.map((eventType, index) => [eventType, index]),
);

export class AssembledExamRunDurableSaveError extends Error {
  readonly code = "durable_save_failed" as const;

  constructor(cause?: unknown) {
    super(cause instanceof Error ? cause.message : "durable_save_failed");
    this.name = "AssembledExamRunDurableSaveError";
  }
}

export function registerAssembledExamRunRoutes(
  app: Hono<{ Variables: ApiAppVariables }>,
  ctx: ApiAppContext,
): void {
  const { persistence, sessionOwners, examRunOwners, assembledExamRuns } = ctx;
  const durable = createScenarioRuntimeDurableStoreFromApiPersistence(persistence);

  app.post(ASSEMBLED_EXAM_RUNS_PATH, async (context) => {
    const body = (await readJsonBody(context)) as {
      learnerId?: unknown;
      consentAccepted?: unknown;
      examRunId?: unknown;
      examForm?: unknown;
      timingPlan?: unknown;
    };
    if (body.consentAccepted !== true) {
      return context.json({ error: "consent_required" }, 400);
    }
    const identity = context.get("identity");
    const learnerId = resolveSessionLearnerId(identity, typeof body.learnerId === "string" ? body.learnerId : undefined);
    if (learnerId.trim().length === 0) {
      return context.json({ error: "learner_id_required" }, 400);
    }
    const form = parseApprovedForm(body.examForm);
    if (!form) {
      return context.json({ error: "invalid_exam_form", reason: "approved_immutable_form_required" }, 400);
    }
    const timingPlan = parseTimingPlan(body.timingPlan, form);
    if (!timingPlan) {
      return context.json({ error: "invalid_timing_plan", reason: "form_timing_mismatch" }, 400);
    }
    if (examScopeDenied(identity, form.examFormId)) {
      return context.json({ error: "forbidden", reason: "exam_mismatch" }, 403);
    }
    const requestedExamRunId = typeof body.examRunId === "string" ? body.examRunId.trim() : "";
    const examRunId = requestedExamRunId.length > 0
      ? requestedExamRunId
      : `exam_run_${learnerId}_${form.examFormId}`;
    const stations = bindStations(examRunId, form, timingPlan);
    if (!stations) {
      return context.json({ error: "invalid_timing_plan", reason: "missing_station_window" }, 400);
    }

    const existing = await loadAssembledExamRun(durable, assembledExamRuns, examRunOwners, sessionOwners, examRunId);
    if (existing) {
      const mismatch = startIdentityMismatch(existing, { examRunId, learnerId, form, stations });
      if (mismatch) {
        return staleIdentity(context, mismatch);
      }
      return context.json(toContract(existing), existing.admittedPhaseEvents.length === 0 ? 201 : 200);
    }

    const record: ApiAssembledExamRunRecord = {
      examRunId,
      learnerId,
      examFormId: form.examFormId,
      blueprintId: form.blueprintId,
      form,
      timingPlan,
      orderedStations: stations,
      admittedPhaseEvents: [],
      claimBoundary: assembledExamRunClaimBoundary,
      notEvidenceFor: assembledExamRunNotEvidenceFor,
      examEquivalenceGate: false,
    };
    try {
      await persistAssembledExamRun(durable, assembledExamRuns, examRunOwners, sessionOwners, record);
      return context.json(toContract(record), 201);
    } catch (error) {
      return assembledExamRunError(context, error);
    }
  });

  app.get(ASSEMBLED_EXAM_RUN_PATH, async (context) => {
    const examRunId = context.req.param("examRunId")?.trim() ?? "";
    if (examRunId.length === 0) {
      return context.json({ error: "invalid_exam_run", reason: "examRunId_required" }, 400);
    }
    const record = await loadAssembledExamRun(durable, assembledExamRuns, examRunOwners, sessionOwners, examRunId);
    if (!record) {
      return context.json({ error: "assembled_exam_run_not_found" }, 404);
    }
    const identity = context.get("identity");
    const ownershipDenied = denyIfCannotReadStationRun(identity, examRunOwners, examRunId);
    if (ownershipDenied) {
      return context.json(ownershipDenied.body, ownershipDenied.status);
    }
    if (examScopeDenied(identity, record.examFormId)) {
      return context.json({ error: "forbidden", reason: "exam_mismatch" }, 403);
    }
    try {
      return context.json(toContract(record));
    } catch (error) {
      return assembledExamRunError(context, error);
    }
  });

  app.post(ASSEMBLED_EXAM_RUN_PHASE_EVENTS_PATH, async (context) => {
    const examRunId = context.req.param("examRunId")?.trim() ?? "";
    if (examRunId.length === 0) {
      return context.json({ error: "invalid_exam_run", reason: "examRunId_required" }, 400);
    }
    const body = (await readJsonBody(context)) as {
      examRunId?: unknown;
      learnerId?: unknown;
      stationRunId?: unknown;
      scenarioId?: unknown;
      eventType?: unknown;
      sequence?: unknown;
      stationOrder?: unknown;
      atSecond?: unknown;
      formAtSecond?: unknown;
      durableEventRef?: unknown;
      advanceReason?: unknown;
      source?: unknown;
    };
    const bodyExamRunId = typeof body.examRunId === "string" ? body.examRunId.trim() : "";
    if (bodyExamRunId.length > 0 && bodyExamRunId !== examRunId) {
      return staleIdentity(context, "exam_run_mismatch");
    }
    const record = await loadAssembledExamRun(durable, assembledExamRuns, examRunOwners, sessionOwners, examRunId);
    if (!record) {
      return context.json({ error: "assembled_exam_run_not_found" }, 404);
    }
    const identity = context.get("identity");
    const ownershipDenied = denyIfCannotReadStationRun(identity, examRunOwners, examRunId);
    if (ownershipDenied) {
      return context.json(ownershipDenied.body, ownershipDenied.status);
    }
    if (examScopeDenied(identity, record.examFormId)) {
      return context.json({ error: "forbidden", reason: "exam_mismatch" }, 403);
    }
    const learnerId = resolveSessionLearnerId(
      identity,
      typeof body.learnerId === "string" ? body.learnerId : undefined,
    );
    if (learnerId !== record.learnerId) {
      return staleIdentity(context, "learner_mismatch");
    }
    const admitted = parsePhaseAdmission(body, examRunId);
    if (!admitted.ok) {
      return context.json({ error: "invalid_phase_event", reason: admitted.reason }, 400);
    }
    try {
      const admittedNext = admitPhaseEvent(record, admitted.event);
      const next = sealCompletedRun(admittedNext);
      if (next !== record) await persistAssembledExamRun(durable, assembledExamRuns, examRunOwners, sessionOwners, next);
      return context.json(toContract(next), 201);
    } catch (error) {
      return assembledExamRunError(context, error);
    }
  });

  app.get(ASSEMBLED_EXAM_SEALED_RECORD_PATH, async (context) => {
    const examRunId = context.req.param("examRunId")?.trim() ?? "";
    if (examRunId.length === 0) {
      return context.json({ error: "invalid_exam_run", reason: "examRunId_required" }, 400);
    }
    const record = await loadAssembledExamRun(durable, assembledExamRuns, examRunOwners, sessionOwners, examRunId);
    if (!record) {
      return context.json({ error: "assembled_exam_run_not_found" }, 404);
    }
    const identity = context.get("identity");
    const ownershipDenied = denyIfCannotReadStationRun(identity, examRunOwners, examRunId);
    if (ownershipDenied) {
      return context.json(ownershipDenied.body, ownershipDenied.status);
    }
    if (examScopeDenied(identity, record.examFormId)) {
      return context.json({ error: "forbidden", reason: "exam_mismatch" }, 403);
    }
    if (!record.sealedRecord) {
      return context.json({
        error: "exam_not_finished",
        reason: "sealed_record_unavailable_until_exam_completes",
        examEquivalenceGate: false,
        notEvidenceFor: [...assembledExamRunNotEvidenceFor],
      }, 409);
    }
    try {
      return context.json(stripLearnerBranchScheduling({
        examRunId: record.examRunId,
        record: record.sealedRecord,
        replayOrder: reconstructOrderedAttemptSegmentsFromManifest(record.sealedRecord),
      }, context.get("identity")));
    } catch (error) {
      return assembledExamRunError(context, error);
    }
  });
}

/**
 * Seal the replayable attempt record when the admitted events complete the
 * last station. Sealing is deterministic (the manifest id derives from the
 * exam run) and idempotent: a record that already holds a sealed record is
 * returned unchanged, so admitting the terminal event twice yields the same
 * record. Values the run aggregate does not hold stay absent (see the
 * attempt-manifest types); nothing is invented.
 */
function sealCompletedRun(record: ApiAssembledExamRunRecord): ApiAssembledExamRunRecord {
  if (record.sealedRecord) {
    return record;
  }
  const manifest = buildSealedRecord(record);
  if (!manifest) {
    return record;
  }
  return { ...record, sealedRecord: createImmutableAttemptManifest(manifest) };
}

function buildSealedRecord(record: ApiAssembledExamRunRecord): ReplayableAttemptManifest | undefined {
  const orderedStations = [...record.orderedStations].sort((left, right) => left.stationOrder - right.stationOrder);
  const stations: ReplayableAttemptManifest["stations"][number][] = [];
  for (const station of orderedStations) {
    const events = record.admittedPhaseEvents
      .filter((event) => event.stationRunId === station.stationRunId)
      .sort((left, right) => left.sequence - right.sequence);
    const refs: ReplayableAttemptManifest["stations"][number]["admittedPhaseRefs"][number][] = [];
    for (const eventType of ATTEMPT_MANIFEST_STATION_PHASE_TYPES) {
      const event = events.find((candidate) => candidate.eventType === eventType);
      if (!event) {
        return undefined;
      }
      refs.push({
        eventType,
        stationRunId: event.stationRunId,
        sequence: event.sequence,
        formAtSecond: event.formAtSecond,
        ...(event.recordedAtIso ? { occurredAtIso: event.recordedAtIso } : {}),
        durableEventRef: event.durableEventRef,
      });
    }
    const first = refs[0];
    const terminal = events.find((event) => event.eventType === "station.advanced");
    if (!first || !terminal) {
      return undefined;
    }
    stations.push({
      stationOrder: station.stationOrder,
      slotId: station.slotId,
      stationRunId: station.stationRunId,
      scenarioId: station.scenarioId,
      scenarioVersion: station.scenarioVersion,
      admittedPhaseRefs: refs,
      outcome: {
        stationOrder: station.stationOrder,
        slotId: station.slotId,
        scenarioId: station.scenarioId,
        scenarioVersion: station.scenarioVersion,
        phase: "complete",
        noteSubmitted: true,
        startedAtFormSecond: first.formAtSecond,
        endedAtFormSecond: terminal.formAtSecond,
        advanceReason: terminal.advanceReason ?? null,
        ...(terminal.recordedAtIso ? { recordedAtIso: terminal.recordedAtIso } : {}),
      },
    });
  }
  const lastTerminal = record.admittedPhaseEvents
    .filter((event) => event.eventType === "station.advanced")
    .sort((left, right) => left.stationOrder - right.stationOrder)
    .at(-1);
  return {
    schemaVersion: "openclinxr.attempt-manifest.v1",
    manifestId: `attempt_manifest_${record.examRunId}`,
    examRunId: record.examRunId,
    examFormId: record.examFormId,
    blueprintId: record.blueprintId,
    learnerId: record.learnerId,
    status: "sealed",
    ...(lastTerminal?.recordedAtIso ? { completedAtIso: lastTerminal.recordedAtIso } : {}),
    sealedAtIso: new Date().toISOString(),
    stations,
    breaks: [],
    claimBoundary: attemptManifestClaimBoundary,
    notEvidenceFor: attemptManifestNotEvidenceFor,
    examEquivalenceGate: false,
    clinicalValidityClaimed: false,
    scoringValidityClaimed: false,
    questReadinessClaimed: false,
  };
}

function decide(record: ApiAssembledExamRunRecord): AssembledExamResumeDecision {
  return resumeAssembledExam({
    form: record.form,
    timingPlan: record.timingPlan,
    projection: toProjection(record),
  });
}

function toProjection(record: ApiAssembledExamRunRecord): AssembledExamLedgerResumeProjection {
  return {
    examRunId: record.examRunId,
    formIdentity: {
      examRunId: record.examRunId,
      examFormId: record.examFormId,
      blueprintId: record.blueprintId,
    },
    orderedStations: record.orderedStations,
    admittedPhaseEvents: record.admittedPhaseEvents.map(toOrchestratorEvent),
    omissions: [],
  };
}

function toOrchestratorEvent(event: ApiAssembledExamAdmittedPhaseEvent): AssembledExamAdmittedPhaseEvent {
  return {
    examRunId: event.examRunId,
    stationRunId: event.stationRunId,
    sequence: event.sequence,
    eventType: event.eventType,
    atSecond: event.atSecond,
    formAtSecond: event.formAtSecond,
    scenarioId: event.scenarioId,
    stationOrder: event.stationOrder,
    durableEventRef: event.durableEventRef,
    phase: event.phase,
    ...(event.advanceReason ? { advanceReason: event.advanceReason } : {}),
  };
}

/** The run now, with the time really left at its current station. */
function decideNow(record: ApiAssembledExamRunRecord): AssembledExamResumeDecision {
  const now = examNow(record, Date.now());
  if (!now) {
    return decide(record);
  }
  return resumeAssembledExam({
    form: record.form,
    timingPlan: record.timingPlan,
    projection: toProjection(now.record),
    nowFormSecond: now.nowFormSecond,
  });
}

function toContract(record: ApiAssembledExamRunRecord) {
  const decision = decideNow(record);
  const orderedStations = [...record.orderedStations].sort((left, right) => left.stationOrder - right.stationOrder);
  const admittedPhaseEvents = [...record.admittedPhaseEvents].sort(
    (left, right) => left.stationOrder - right.stationOrder || left.sequence - right.sequence,
  );
  return {
    examRunId: decision.examRunId,
    stationRunId: decision.selectedStation?.stationRunId ?? null,
    examFormId: decision.examFormId,
    blueprintId: decision.blueprintId,
    action: decision.action,
    currentStation: decision.selectedStation,
    durableEventRefs: decision.durableEventRefs,
    omissions: decision.omissions,
    claimBoundary: decision.claimBoundary,
    notEvidenceFor: decision.notEvidenceFor,
    examEquivalenceGate: false as const,
    orderedStations,
    admittedPhaseEvents,
    clock: examClockContract(decision),
    stepTimes: examStepTimes(record),
  };
}

function bindStations(
  examRunId: string,
  form: ExamForm,
  timingPlan: ExamTimingPlan,
): ApiAssembledExamStationBinding[] | undefined {
  const refs = [...form.stationRefs].sort((left, right) => left.order - right.order);
  const stations: ApiAssembledExamStationBinding[] = [];
  for (const ref of refs) {
    const window = timingPlan.stationWindows.find((entry) => entry.stationOrder === ref.order);
    if (!window) {
      return undefined;
    }
    stations.push({
      stationOrder: ref.order,
      slotId: window.slotId,
      stationRunId: `${examRunId}:station:${ref.order}`,
      scenarioId: ref.scenarioId,
      scenarioVersion: ref.scenarioVersion,
    });
  }
  return stations;
}

function parseApprovedForm(value: unknown): ExamForm | undefined {
  if (!isExamForm(value) || typeof value.blueprintId !== "string" || value.blueprintId.trim().length === 0) {
    return undefined;
  }
  if (value.status !== "ready_for_review" || value.coverage?.stationCount?.ok !== true) {
    return undefined;
  }
  if (!Array.isArray(value.assemblyIssues) || value.assemblyIssues.length > 0) {
    return undefined;
  }
  if (value.stationRefs.length === 0) {
    return undefined;
  }
  return value;
}

function parseTimingPlan(value: unknown, form: ExamForm): ExamTimingPlan | undefined {
  if (!isRecord(value) || value["blueprintId"] !== form.blueprintId || !Array.isArray(value["stationWindows"])) {
    return undefined;
  }
  const windows = value["stationWindows"].filter(isStationWindow);
  if (windows.length !== form.stationRefs.length) {
    return undefined;
  }
  for (const ref of form.stationRefs) {
    if (!windows.some((window) => window.stationOrder === ref.order)) {
      return undefined;
    }
  }
  return value as ExamTimingPlan;
}

function isStationWindow(value: unknown): value is ExamTimingPlan["stationWindows"][number] {
  if (!isRecord(value) || typeof value["slotId"] !== "string" || !Number.isInteger(value["stationOrder"])) {
    return false;
  }
  return isWindow(value["doorway"]) && isWindow(value["encounter"]) && isWindow(value["note"]);
}

function isWindow(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return Number.isInteger(value["startsAtSecond"])
    && Number.isInteger(value["endsAtSecond"])
    && (value["startsAtSecond"] as number) >= 0
    && (value["endsAtSecond"] as number) >= (value["startsAtSecond"] as number);
}

function isCanonicalType(value: string): value is AssembledExamPhaseTransitionType {
  return (ASSEMBLED_EXAM_PHASE_TRANSITION_TYPES as readonly string[]).includes(value);
}

function expectedDurableRef(stationRunId: string, sequence: number): string {
  return `durable://station-runs/${stationRunId}/events/${sequence}`;
}

function phaseEventFingerprint(event: ApiAssembledExamAdmittedPhaseEvent): string {
  return [
    event.examRunId,
    event.stationRunId,
    String(event.sequence),
    event.eventType,
    event.phase,
    event.scenarioId,
    String(event.stationOrder),
    String(event.atSecond),
    String(event.formAtSecond),
    event.source,
    event.durableEventRef,
    event.advanceReason ?? "",
  ].join("\0");
}

type PhaseEventBody = {
  stationRunId?: unknown;
  scenarioId?: unknown;
  eventType?: unknown;
  sequence?: unknown;
  stationOrder?: unknown;
  atSecond?: unknown;
  formAtSecond?: unknown;
  durableEventRef?: unknown;
  advanceReason?: unknown;
  source?: unknown;
};

function parsePhaseAdmission(
  body: PhaseEventBody,
  examRunId: string,
): { ok: true; event: ApiAssembledExamAdmittedPhaseEvent } | { ok: false; reason: string } {
  const stationRunId = typeof body.stationRunId === "string" ? body.stationRunId.trim() : "";
  const scenarioId = typeof body.scenarioId === "string" ? body.scenarioId.trim() : "";
  const eventType = typeof body.eventType === "string" ? body.eventType.trim() : "";
  const sequence = body.sequence;
  const stationOrder = body.stationOrder;
  const atSecond = body.atSecond;
  const formAtSecond = body.formAtSecond;
  if (!stationRunId || !scenarioId || !isCanonicalType(eventType)) {
    return { ok: false, reason: "canonical_fields_required" };
  }
  if (!Number.isInteger(sequence) || (sequence as number) < 0) {
    return { ok: false, reason: "sequence_invalid" };
  }
  if (!Number.isInteger(stationOrder) || (stationOrder as number) < 1) {
    return { ok: false, reason: "station_order_invalid" };
  }
  if (!Number.isInteger(atSecond) || !Number.isInteger(formAtSecond)) {
    return { ok: false, reason: "timing_invalid" };
  }
  const expectedRef = expectedDurableRef(stationRunId, sequence as number);
  const providedRef = typeof body.durableEventRef === "string" ? body.durableEventRef.trim() : "";
  if (providedRef.length > 0 && providedRef !== expectedRef) {
    return { ok: false, reason: "durable_reference_mismatch" };
  }
  if (eventType === "station.advanced" && typeof body.advanceReason !== "string") {
    return { ok: false, reason: "advance_reason_required" };
  }
  if (eventType !== "station.advanced" && body.advanceReason !== undefined) {
    return { ok: false, reason: "illegal_advance_reason" };
  }
  return {
    ok: true,
    event: {
      examRunId,
      stationRunId,
      sequence: sequence as number,
      eventType,
      atSecond: atSecond as number,
      formAtSecond: formAtSecond as number,
      scenarioId,
      stationOrder: stationOrder as number,
      durableEventRef: expectedRef,
      phase: ASSEMBLED_EXAM_PHASE_BY_TYPE[eventType],
      source: typeof body.source === "string" && body.source.trim().length > 0 ? body.source : "system",
      recordedAtIso: new Date().toISOString(),
      ...(eventType === "station.advanced" ? { advanceReason: String(body.advanceReason).trim() } : {}),
    },
  };
}

function admitPhaseEvent(
  record: ApiAssembledExamRunRecord,
  event: ApiAssembledExamAdmittedPhaseEvent,
): ApiAssembledExamRunRecord {
  const prior = record.admittedPhaseEvents
    .filter((row) => row.stationRunId === event.stationRunId)
    .sort((left, right) => left.sequence - right.sequence);
  const existing = prior.find((row) => row.sequence === event.sequence);
  if (existing) {
    if (phaseEventFingerprint(existing) === phaseEventFingerprint(event)) return record;
    throw new AssembledExamRunIdentityError("sequence_mismatch");
  }
  const current = decide(record).selectedStation;
  if (!current) throw new Error("exam run is finalized");
  if (
    event.stationOrder !== current.stationOrder
    || event.scenarioId !== current.scenarioId
    || event.stationRunId !== current.stationRunId
  ) {
    throw new AssembledExamRunIdentityError("station_order_mismatch");
  }
  const last = prior[prior.length - 1];
  const expectedSequence = last ? last.sequence + 1 : 0;
  if (event.sequence !== expectedSequence) throw new AssembledExamRunIdentityError("sequence_mismatch");
  const lastRank = last ? (PHASE_RANK.get(last.eventType) ?? -1) : -1;
  if ((PHASE_RANK.get(event.eventType) ?? -1) !== lastRank + 1) {
    throw new AssembledExamRunIdentityError("sequence_mismatch");
  }
  if (last && (event.atSecond < last.atSecond || event.formAtSecond < last.formAtSecond)) {
    throw new AssembledExamRunIdentityError("sequence_mismatch");
  }
  return { ...record, admittedPhaseEvents: [...record.admittedPhaseEvents, event] };
}

class AssembledExamRunIdentityError extends Error {
  readonly reason: StaleIdentityReason;
  constructor(reason: StaleIdentityReason) {
    super(reason);
    this.name = "AssembledExamRunIdentityError";
    this.reason = reason;
  }
}

type StaleIdentityReason =
  | "exam_run_mismatch"
  | "learner_mismatch"
  | "form_mismatch"
  | "station_order_mismatch"
  | "sequence_mismatch"
  | "durable_reference_mismatch";

function startIdentityMismatch(
  existing: ApiAssembledExamRunRecord,
  input: {
    examRunId: string;
    learnerId: string;
    form: ExamForm;
    stations: ApiAssembledExamStationBinding[];
  },
): StaleIdentityReason | undefined {
  if (existing.examRunId !== input.examRunId) {
    return "exam_run_mismatch";
  }
  if (existing.learnerId !== input.learnerId) {
    return "learner_mismatch";
  }
  if (existing.examFormId !== input.form.examFormId || existing.blueprintId !== input.form.blueprintId) {
    return "form_mismatch";
  }
  const existingKey = existing.orderedStations
    .map((station) => `${station.stationOrder}:${station.scenarioId}:${station.stationRunId}`)
    .join("|");
  const nextKey = input.stations
    .map((station) => `${station.stationOrder}:${station.scenarioId}:${station.stationRunId}`)
    .join("|");
  if (existingKey !== nextKey) {
    return "form_mismatch";
  }
  return undefined;
}

async function persistAssembledExamRun(
  durable: ApiRuntimeDurableStore,
  memory: Map<string, ApiAssembledExamRunRecord>,
  examRunOwners: Map<string, string>,
  sessionOwners: Map<string, string>,
  record: ApiAssembledExamRunRecord,
): Promise<void> {
  try {
    await durable.saveAssembledExamRun(record.examRunId, record);
  } catch (error) {
    throw new AssembledExamRunDurableSaveError(error);
  }
  memory.set(record.examRunId, record);
  bindOwners(examRunOwners, sessionOwners, record);
}

async function loadAssembledExamRun(
  durable: ApiRuntimeDurableStore,
  memory: Map<string, ApiAssembledExamRunRecord>,
  examRunOwners: Map<string, string>,
  sessionOwners: Map<string, string>,
  examRunId: string,
): Promise<ApiAssembledExamRunRecord | undefined> {
  const fromSink = await durable.getAssembledExamRun(examRunId);
  if (fromSink) {
    memory.set(examRunId, fromSink);
    bindOwners(examRunOwners, sessionOwners, fromSink);
    return fromSink;
  }
  const fromMemory = memory.get(examRunId);
  if (fromMemory) {
    bindOwners(examRunOwners, sessionOwners, fromMemory);
  }
  return fromMemory;
}

function bindOwners(
  examRunOwners: Map<string, string>,
  sessionOwners: Map<string, string>,
  record: ApiAssembledExamRunRecord,
): void {
  examRunOwners.set(record.examRunId, record.learnerId);
  for (const station of record.orderedStations) {
    sessionOwners.set(station.stationRunId, record.learnerId);
  }
}

function staleIdentity(
  context: { json: (body: unknown, status?: 409) => Response },
  reason: StaleIdentityReason,
): Response {
  return context.json({
    error: "stale_identity",
    reason,
    examEquivalenceGate: false,
    notEvidenceFor: [...assembledExamRunNotEvidenceFor],
  }, 409);
}

function assembledExamRunError(
  context: { json: (body: unknown, status?: 409 | 503) => Response },
  error: unknown,
): Response {
  if (error instanceof AssembledExamRunDurableSaveError) {
    return context.json({
      error: "durable_save_failed",
      examEquivalenceGate: false,
      notEvidenceFor: [...assembledExamRunNotEvidenceFor],
    }, 503);
  }
  if (error instanceof AssembledExamRunIdentityError) {
    return staleIdentity(context, error.reason);
  }
  const message = error instanceof Error ? error.message : "assembled_exam_run_failed";
  if (message.includes("finalized")) {
    return context.json({
      error: "finalized",
      reason: "exam_run_already_final",
      examEquivalenceGate: false,
      notEvidenceFor: [...assembledExamRunNotEvidenceFor],
    }, 409);
  }
  if (message.includes("out-of-form") || message.includes("skipped station") || message.includes("duplicated")) {
    return staleIdentity(context, "form_mismatch");
  }
  return context.json({
    error: "assembled_exam_run_failed",
    reason: message,
    examEquivalenceGate: false,
    notEvidenceFor: [...assembledExamRunNotEvidenceFor],
  }, 409);
}
