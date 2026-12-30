/**
 * Faculty replay of a branch-scheduler decision record.
 *
 * Internal to review-workflow. Not on the package entrypoint. The decision
 * record is a local structural type so this module does not import
 * scenario-runtime or telemetry.
 *
 * Faculty replay includes withheld alternatives. No learner-facing surface
 * serves this projection; the faculty-only route gate is what keeps withheld
 * alternatives away from learners.
 */

export const BRANCH_REPLAY_CLAIM_SCOPE = "faculty_branch_replay_not_score_use" as const;

export const BRANCH_REPLAY_NOT_EVIDENCE_FOR = [
  "exam_equivalence",
  "clinical_validity",
  "scoring_validity",
  "assessment_validity",
  "learner_readiness",
  "quest_readiness",
  "production_deployment",
  "adaptive_high_stakes_scoring",
] as const;

export type BranchDecisionReplayCue = {
  cueId: string;
  kind: "environment" | "actor";
  actorId?: string;
  payload: Readonly<Record<string, string>>;
};

export type BranchDecisionReplayPredicate = {
  transitionId: string;
  predicateId: string;
  kind: string;
  result: boolean;
};

export type BranchDecisionReplayWithheld = {
  transitionId: string;
  toBranchId: string;
  hiddenFromLearner: boolean;
  matched: boolean;
  reason: string;
};

/** Plain-data twin of the scheduler decision; no package coupling. */
export type BranchDecisionReplayRecord = {
  seedId: string;
  scenarioId: string;
  stationRunId: string;
  policyVersion: string;
  fromBranchId: string;
  toBranchId: string;
  selectedTransitionId: string | null;
  evaluatedPredicates: readonly BranchDecisionReplayPredicate[];
  withheldAlternatives: readonly BranchDecisionReplayWithheld[];
  environmentCue: BranchDecisionReplayCue;
  actorCue: BranchDecisionReplayCue;
  eventPrefixFingerprint: string;
  atSecond?: number;
  sequence?: number;
  eventType?: string;
  tag?: string;
};

export type FacultyBranchReplay = {
  stationRunId: string;
  scenarioId: string;
  policyVersion: string;
  fromBranchId: string;
  toBranchId: string;
  selectedTransitionId: string | null;
  evaluatedPredicates: readonly BranchDecisionReplayPredicate[];
  withheldAlternatives: readonly BranchDecisionReplayWithheld[];
  environmentCue: BranchDecisionReplayCue;
  actorCue: BranchDecisionReplayCue;
  eventPrefixFingerprint: string;
  atSecond: number;
  sequence: number;
  eventType: string;
  tag?: string;
  claimScope: typeof BRANCH_REPLAY_CLAIM_SCOPE;
  notEvidenceFor: typeof BRANCH_REPLAY_NOT_EVIDENCE_FOR;
};

export function projectFacultyBranchReplay(record: BranchDecisionReplayRecord): FacultyBranchReplay {
  return {
    stationRunId: record.stationRunId,
    scenarioId: record.scenarioId,
    policyVersion: record.policyVersion,
    fromBranchId: record.fromBranchId,
    toBranchId: record.toBranchId,
    selectedTransitionId: record.selectedTransitionId,
    evaluatedPredicates: [...record.evaluatedPredicates],
    withheldAlternatives: [...record.withheldAlternatives],
    environmentCue: record.environmentCue,
    actorCue: record.actorCue,
    eventPrefixFingerprint: record.eventPrefixFingerprint,
    atSecond: record.atSecond ?? 0,
    sequence: record.sequence ?? 0,
    eventType: record.eventType ?? "",
    ...(record.tag ? { tag: record.tag } : {}),
    claimScope: BRANCH_REPLAY_CLAIM_SCOPE,
    notEvidenceFor: BRANCH_REPLAY_NOT_EVIDENCE_FOR,
  };
}

/**
 * Faculty replay for every branch decision the runtime stored on a trace
 * event (`payload.branchScheduling.decision`, or one entry of
 * `payload.branchScheduling.decisions` for several locks, written by
 * scenario-runtime when branch scheduling is enabled). Events without a
 * well-formed accepted decision are skipped, as are decisions recorded for
 * another station run.
 * The moment and learner action are carried from the event that recorded
 * the decision, because the decision record itself stores neither.
 */
export function facultyBranchReplayFromTraceEvents(
  events: readonly {
    stationRunId?: string | undefined;
    sequence?: number | undefined;
    atSecond: number;
    eventType?: string | undefined;
    tag?: string | undefined;
    payload?: Record<string, unknown> | undefined;
  }[],
): FacultyBranchReplay[] {
  const replays: FacultyBranchReplay[] = [];
  for (const [index, event] of events.entries()) {
    for (const decision of branchDecisionsReplayFromTracePayload(event, index)) {
      replays.push(projectFacultyBranchReplay(decision));
    }
  }
  return replays;
}

function branchDecisionsReplayFromTracePayload(
  event: {
    stationRunId?: string | undefined;
    sequence?: number | undefined;
    atSecond: number;
    eventType?: string | undefined;
    tag?: string | undefined;
    payload?: Record<string, unknown> | undefined;
  },
  index: number,
): BranchDecisionReplayRecord[] {
  const scheduling = event.payload ? asRecord(event.payload["branchScheduling"]) : undefined;
  if (!scheduling || scheduling["ok"] !== true) {
    return [];
  }
  // Several locks store one decision per lock seed (`decisions`); older
  // events store the single `decision`. Both read the same way here.
  const stored = Array.isArray(scheduling["decisions"]) ? scheduling["decisions"] : [scheduling["decision"]];
  const records: BranchDecisionReplayRecord[] = [];
  for (const value of stored) {
    const parsed = parseBranchDecisionReplayRecord(value);
    if (!parsed || (event.stationRunId !== undefined && parsed.stationRunId !== event.stationRunId)) {
      continue;
    }
    records.push({
      ...parsed,
      atSecond: event.atSecond,
      sequence: event.sequence ?? index,
      eventType: event.eventType ?? "",
      ...(event.tag ? { tag: event.tag } : {}),
    });
  }
  return records;
}

function parseBranchDecisionReplayRecord(value: unknown): BranchDecisionReplayRecord | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const seedId = stringField(record, "seedId");
  const scenarioId = stringField(record, "scenarioId");
  const stationRunId = stringField(record, "stationRunId");
  const policyVersion = stringField(record, "policyVersion");
  const fromBranchId = stringField(record, "fromBranchId");
  const toBranchId = stringField(record, "toBranchId");
  const eventPrefixFingerprint = stringField(record, "eventPrefixFingerprint");
  const selectedTransitionId = record["selectedTransitionId"];
  if (
    !seedId || !scenarioId || !stationRunId || !policyVersion || !fromBranchId || !toBranchId
    || !eventPrefixFingerprint
    || (selectedTransitionId !== null && typeof selectedTransitionId !== "string")
  ) {
    return undefined;
  }
  const evaluatedPredicates = parseEvaluatedPredicates(record["evaluatedPredicates"]);
  const withheldAlternatives = parseWithheldAlternatives(record["withheldAlternatives"]);
  const environmentCue = parseBranchDecisionReplayCue(record["environmentCue"]);
  const actorCue = parseBranchDecisionReplayCue(record["actorCue"]);
  if (!evaluatedPredicates || !withheldAlternatives || !environmentCue || !actorCue) {
    return undefined;
  }
  return {
    seedId,
    scenarioId,
    stationRunId,
    policyVersion,
    fromBranchId,
    toBranchId,
    selectedTransitionId,
    evaluatedPredicates,
    withheldAlternatives,
    environmentCue,
    actorCue,
    eventPrefixFingerprint,
  };
}

function parseEvaluatedPredicates(value: unknown): BranchDecisionReplayPredicate[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const predicates: BranchDecisionReplayPredicate[] = [];
  for (const item of value) {
    const row = asRecord(item);
    const transitionId = row ? stringField(row, "transitionId") : undefined;
    const predicateId = row ? stringField(row, "predicateId") : undefined;
    const kind = row ? stringField(row, "kind") : undefined;
    const result = row?.["result"];
    if (!transitionId || !predicateId || !kind || typeof result !== "boolean") {
      return undefined;
    }
    predicates.push({ transitionId, predicateId, kind, result });
  }
  return predicates;
}

function parseWithheldAlternatives(value: unknown): BranchDecisionReplayWithheld[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const withheld: BranchDecisionReplayWithheld[] = [];
  for (const item of value) {
    const row = asRecord(item);
    const transitionId = row ? stringField(row, "transitionId") : undefined;
    const toBranchId = row ? stringField(row, "toBranchId") : undefined;
    const reason = row ? stringField(row, "reason") : undefined;
    const hiddenFromLearner = row?.["hiddenFromLearner"];
    const matched = row?.["matched"];
    if (
      !transitionId || !toBranchId || !reason
      || typeof hiddenFromLearner !== "boolean" || typeof matched !== "boolean"
    ) {
      return undefined;
    }
    withheld.push({ transitionId, toBranchId, hiddenFromLearner, matched, reason });
  }
  return withheld;
}

function parseBranchDecisionReplayCue(value: unknown): BranchDecisionReplayCue | undefined {
  const cue = asRecord(value);
  const cueId = cue ? stringField(cue, "cueId") : undefined;
  const kind = cue?.["kind"];
  const payload = cue?.["payload"];
  if (!cue || !cueId || (kind !== "environment" && kind !== "actor") || !isStringRecord(payload)) {
    return undefined;
  }
  const actorId = cue["actorId"];
  if (actorId !== undefined && typeof actorId !== "string") {
    return undefined;
  }
  return {
    cueId,
    kind,
    ...(actorId !== undefined ? { actorId } : {}),
    payload,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stringField(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
  const record = asRecord(value);
  return record !== undefined && Object.values(record).every((entry) => typeof entry === "string");
}
