import { Alert, Button, Input, Space, Spin, Tag, Typography } from "antd";
import { type ReactElement, useEffect, useRef, useState } from "react";
import {
  type AdminAssembledExamReplayProjection,
  type AdminAssembledExamStationReplaySlice,
  ASSEMBLED_EXAM_PHASE_BY_TYPE,
  ASSEMBLED_EXAM_PHASE_TRANSITION_TYPES,
  AssembledExamReplayTimeline,
  assembledExamStationReplayPosture,
} from "@openclinxr/ui-shared/assembled-exam-replay-timeline";
import {
  assembledExamReviewNotEvidenceFor,
  type AssembledExamReviewPacket,
} from "@openclinxr/review-workflow";
import { FacultyAdjudicationDispositionTrail } from "./faculty-adjudication-disposition.js";
import type { FacultyGraphqlExecute } from "./faculty-adjudication-graphql.js";
import { ExamStepTimes } from "./exam-step-times.js";
import { AssembledStationReviewDecision } from "./assembled-station-review-decision.js";

export type AdminAssembledExamReviewPacket = AssembledExamReviewPacket;

export const ADMIN_ASSEMBLED_EXAM_REVIEW_PACKET_PATH = "/exam-runs/:examRunId/assembled-review-packet";

function assembledExamReviewPacketPath(examRunId: string): string {
  return `/exam-runs/${encodeURIComponent(examRunId)}/assembled-review-packet`;
}

export const FACULTY_ADJUDICATION_DISPOSITIONS = [
  "hold_for_debrief",
  "ready_for_debrief",
  "needs_station_evidence",
] as const;

export type FacultyAdjudicationDisposition = (typeof FACULTY_ADJUDICATION_DISPOSITIONS)[number];

export type AdminFacultyAdjudicationDispositionRecord = {
  examRunId: string;
  disposition: FacultyAdjudicationDisposition;
  scoringValidityClaimed: false;
  examEquivalenceGate: false;
  clinicalValidityClaimed: false;
  claimBoundary: "faculty_adjudication_disposition_not_score_use_or_clinical_validity";
  notEvidenceFor: readonly string[];
};

export const FACULTY_ADJUDICATION_CLAIM_BOUNDARY =
  "faculty_adjudication_workspace_not_score_use_or_clinical_validity" as const;

export const FACULTY_ADJUDICATION_DISPOSITION_CLAIM_BOUNDARY =
  "faculty_adjudication_disposition_not_score_use_or_clinical_validity" as const;

export type FacultyAdjudicationWorkspaceProps = {
  examRunId?: string;
  loadPacket?: (examRunId: string) => Promise<unknown>;
  /** Without it no step times are shown. */
  loadStepTimes?: (input: { examRunId: string }) => Promise<unknown>;
  executeGraphql?: FacultyGraphqlExecute;
  now?: () => string;
  onLoadExamRun?: (examRunId: string) => void;
};

type WorkspaceState =
  | { status: "idle" }
  | { status: "loading"; examRunId: string }
  | { status: "error"; examRunId: string; message: string }
  | { status: "ready"; examRunId: string; packet: AdminAssembledExamReviewPacket };

function actorTurnDurableRef(stationRunId: string, planId: string): string {
  return `durable://station-runs/${stationRunId}/actor-turns/${planId}`;
}

function patientNoteDurableRef(stationRunId: string, submittedAtSecond: number): string {
  return `durable://station-runs/${stationRunId}/patient-notes/${submittedAtSecond}`;
}

const REPLY_FAILURE_SENTENCES = {
  provider_error: "A backup reply was used because the first provider failed.",
  timeout: "A backup reply was used because the first provider did not answer in time.",
  guardrail_blocked: "A safe stock reply was used because the safety check blocked this question or answer.",
} as const;

function replyFactsText(replay: {
  replyMs?: number;
  replyFailure?: keyof typeof REPLY_FAILURE_SENTENCES;
}): string[] {
  return [
    ...(replay.replyMs !== undefined && replay.replyMs > 0 ? [`Reply took ${(replay.replyMs / 1000).toFixed(1)} s`] : []),
    ...(replay.replyFailure !== undefined ? [REPLY_FAILURE_SENTENCES[replay.replyFailure]] : []),
  ];
}

function branchWords(value: string): string {
  return value.replace(/[._-]+/gu, " ").replace(/\s+/gu, " ").trim();
}

function capitalizedBranchWords(value: string): string {
  const words = branchWords(value);
  return words.length > 0 ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : words;
}

type BranchReplayView = NonNullable<AdminAssembledExamReviewPacket["stations"][number]["branchReplays"]>[number];

function branchMomentText(stationOrder: number, replay: BranchReplayView): string {
  return typeof replay.atSecond === "number"
    ? `At ${replay.atSecond}s in station ${stationOrder}`
    : `In station ${stationOrder}`;
}

function takenBranchSentence(stationOrder: number, replay: BranchReplayView): string {
  const branch = branchWords(replay.toBranchId);
  const actionWords = branchWords(replay.tag ?? replay.eventType ?? "");
  const actionClause = actionWords.length > 0
    ? `the learner recorded ${actionWords} and the case moved to ${branch}`
    : `the case moved to ${branch}`;
  const line = replay.actorCue?.payload?.["line"]?.trim();
  const roomWords = Object.values(replay.environmentCue?.payload ?? {})
    .map((value) => branchWords(value))
    .filter((value) => value.length > 0);
  const changed = line
    ? ` ${line}`
    : roomWords.length > 0
      ? ` What changed in the room: ${roomWords.join(", ")}.`
      : "";
  return `${branchMomentText(stationOrder, replay)}, ${actionClause}.${changed}`;
}

function notTakenBranchSentence(
  stationOrder: number,
  replay: BranchReplayView,
  withheld: BranchReplayView["withheldAlternatives"][number],
): string {
  const reasonSentence = withheld.reason === "predicates_unsatisfied"
    ? "Its conditions were not met."
    : withheld.reason === "not_selected"
      ? "Its conditions were met, but another branch was taken first."
      : "It was not taken.";
  return `${branchMomentText(stationOrder, replay)}, ${capitalizedBranchWords(withheld.toBranchId)} was available but not taken. ${reasonSentence}`;
}

function compareBranchReplays(left: BranchReplayView, right: BranchReplayView): number {
  return (left.atSecond ?? 0) - (right.atSecond ?? 0) || (left.sequence ?? 0) - (right.sequence ?? 0);
}

export function assembledExamStationReplaySliceFromPacketStation(
  station: AdminAssembledExamReviewPacket["stations"][number],
): AdminAssembledExamStationReplaySlice {
  return {
    examRunId: station.identity.examRunId,
    stationRunId: station.identity.stationRunId,
    scenarioId: station.identity.scenarioId,
    stationOrder: station.identity.stationOrder,
    advanceReason: station.advanceReason,
    blockers: station.blockers,
    omissions: station.omissions,
    patientNoteSubmitted: station.patientNoteSubmitted,
    phaseTransitions: station.phaseTransitions.map((event) => ({
      ...event,
      advanceReason: event.eventType === "station.advanced" ? event.advanceReason : null,
    })),
  };
}

function assembledExamReplayProjectionFromReviewPacket(
  packet: AdminAssembledExamReviewPacket,
): AdminAssembledExamReplayProjection {
  const stations = packet.stations.map(assembledExamStationReplaySliceFromPacketStation);
  return {
    schemaVersion: "openclinxr.assembled-exam-replay-projection.v1",
    examRunId: packet.examRunId,
    stations,
    claimBoundary: "summary_only_assembled_exam_phase_timeline_not_score_use_or_clinical_validity",
    examEquivalenceGate: false,
    scoringValidityClaimed: false,
    clinicalValidityClaimed: false,
    rawPayloadDisplayed: false,
    notEvidenceFor: packet.notEvidenceFor,
  };
}

type AssembledExamReviewPacketFetcher = (
  input: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const ASSEMBLED_PACKET_CLAIM_BOUNDARY = "assembled_exam_review_packet_not_exam_equivalence";
const REQUIRED_NOT_EVIDENCE_FOR = assembledExamReviewNotEvidenceFor;
const PHASE_TYPES = ASSEMBLED_EXAM_PHASE_TRANSITION_TYPES;

export function parseAssembledExamReviewPacket(
  value: unknown,
  expectedExamRunId: string,
): AdminAssembledExamReviewPacket {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new Error("assembled_exam_review_packet_invalid:empty_object");
  }
  const examRunId = nonemptyString(value["examRunId"]);
  if (!examRunId || examRunId !== expectedExamRunId.trim()) {
    throw new Error("stale_identity:exam_run_mismatch");
  }
  if (value["claimBoundary"] !== ASSEMBLED_PACKET_CLAIM_BOUNDARY) {
    throw new Error("assembled_exam_review_packet_invalid:claim_boundary");
  }
  if (value["examEquivalenceGate"] !== false) {
    throw new Error("assembled_exam_review_packet_invalid:exam_equivalence_gate");
  }
  if (value["scoringValidityClaimed"] === true || value["clinicalValidityClaimed"] === true) {
    throw new Error("assembled_exam_review_packet_invalid:claim_boundary");
  }
  const omissions = stringArray(value["omissions"]);
  const notEvidenceFor = stringArray(value["notEvidenceFor"]);
  if (!omissions || !notEvidenceFor) {
    throw new Error("assembled_exam_review_packet_invalid:empty_object");
  }
  for (const flag of REQUIRED_NOT_EVIDENCE_FOR) {
    if (!notEvidenceFor.includes(flag)) {
      throw new Error("assembled_exam_review_packet_invalid:claim_boundary");
    }
  }
  const stations = value["stations"];
  if (!Array.isArray(stations)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  for (const station of stations) {
    parseStation(station, examRunId);
  }
  return value as AdminAssembledExamReviewPacket;
}

function parseStation(station: unknown, examRunId: string): void {
  if (!isRecord(station)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  const identity = station["identity"];
  if (!isRecord(identity)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  if (
    nonemptyString(identity["examRunId"]) !== examRunId
    || !nonemptyString(identity["stationRunId"])
    || !nonemptyString(identity["scenarioId"])
    || !isNonNegativeInteger(identity["stationOrder"])
  ) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  if (typeof station["patientNoteSubmitted"] !== "boolean") {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  if (station["advanceReason"] !== null && typeof station["advanceReason"] !== "string") {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  if (!stringArray(station["blockers"]) || !stringArray(station["omissions"])) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  const transitions = station["phaseTransitions"];
  if (!Array.isArray(transitions)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  for (const event of transitions) {
    parsePhaseTransition(event);
  }
  const reviewPacket = station["reviewPacket"];
  if (!isRecord(reviewPacket)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  parsePatientNote(reviewPacket["patientNote"]);
  parseActorTurnReplays(reviewPacket["actorTurnReplays"]);
  parseBranchReplays(station["branchReplays"]);
}

function parsePhaseTransition(event: unknown): void {
  if (!isRecord(event)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  const eventType = event["eventType"];
  if (typeof eventType !== "string" || !(PHASE_TYPES as readonly string[]).includes(eventType)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  const expectedPhase = ASSEMBLED_EXAM_PHASE_BY_TYPE[eventType as keyof typeof ASSEMBLED_EXAM_PHASE_BY_TYPE];
  if (
    event["phase"] !== expectedPhase
    || !isNonNegativeInteger(event["sequence"])
    || !isNonNegativeInteger(event["atSecond"])
    || !isNonNegativeInteger(event["formAtSecond"])
    || !nonemptyString(event["durableEventRef"])
    || (event["advanceReason"] !== null && typeof event["advanceReason"] !== "string")
  ) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
}

function parsePatientNote(note: unknown): void {
  if (note === null || note === undefined) {
    return;
  }
  if (
    !isRecord(note)
    || !isNonNegativeInteger(note["submittedAtSecond"])
    || typeof note["text"] !== "string"
  ) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
}

function parseActorTurnReplays(replays: unknown): void {
  if (!Array.isArray(replays)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  for (const replay of replays) {
    if (!isRecord(replay) || !nonemptyString(replay["planId"]) || !nonemptyString(replay["turnId"]) || typeof replay["caption"] !== "string") {
      throw new Error("assembled_exam_review_packet_invalid:malformed_station");
    }
    const plan = replay["plan"];
    if (!isRecord(plan) || !nonemptyString(plan["actorId"])) {
      throw new Error("assembled_exam_review_packet_invalid:malformed_station");
    }
    const execution = replay["execution"];
    if (execution === null) {
      continue;
    }
    if (!isRecord(execution) || !isRecord(execution["interruption"]) || typeof execution["interruption"]["kind"] !== "string") {
      throw new Error("assembled_exam_review_packet_invalid:malformed_station");
    }
  }
}

function parseBranchReplays(replays: unknown): void {
  if (replays === undefined) {
    return;
  }
  if (!Array.isArray(replays)) {
    throw new Error("assembled_exam_review_packet_invalid:malformed_station");
  }
  for (const replay of replays) {
    if (!isRecord(replay) || !nonemptyString(replay["fromBranchId"]) || !nonemptyString(replay["toBranchId"])) {
      throw new Error("assembled_exam_review_packet_invalid:malformed_station");
    }
    if (
      replay["selectedTransitionId"] !== null
      && replay["selectedTransitionId"] !== undefined
      && typeof replay["selectedTransitionId"] !== "string"
    ) {
      throw new Error("assembled_exam_review_packet_invalid:malformed_station");
    }
    if (
      (replay["atSecond"] !== undefined && !isNonNegativeInteger(replay["atSecond"]))
      || (replay["sequence"] !== undefined && !isNonNegativeInteger(replay["sequence"]))
      || (replay["eventType"] !== undefined && typeof replay["eventType"] !== "string")
      || (replay["tag"] !== undefined && typeof replay["tag"] !== "string")
    ) {
      throw new Error("assembled_exam_review_packet_invalid:malformed_station");
    }
    const withheld = replay["withheldAlternatives"];
    if (withheld !== undefined) {
      if (!Array.isArray(withheld)) {
        throw new Error("assembled_exam_review_packet_invalid:malformed_station");
      }
      for (const row of withheld) {
        if (!isRecord(row) || !nonemptyString(row["toBranchId"]) || typeof row["reason"] !== "string") {
          throw new Error("assembled_exam_review_packet_invalid:malformed_station");
        }
      }
    }
    for (const cueKey of ["environmentCue", "actorCue"] as const) {
      const cue = replay[cueKey];
      if (cue === undefined) {
        continue;
      }
      if (!isRecord(cue) || !isRecord(cue["payload"]) || !Object.values(cue["payload"]).every((entry) => typeof entry === "string")) {
        throw new Error("assembled_exam_review_packet_invalid:malformed_station");
      }
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonemptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export async function fetchAssembledExamReviewPacket(
  examRunId: string,
  options: {
    baseUrl?: string;
    fetch?: AssembledExamReviewPacketFetcher;
    headers?: Record<string, string>;
  } = {},
): Promise<AdminAssembledExamReviewPacket> {
  const trimmed = examRunId.trim();
  if (!trimmed) {
    throw new Error("examRunId_required");
  }
  const fetcher = options.fetch ?? (globalThis.fetch as AssembledExamReviewPacketFetcher);
  const baseUrl = (options.baseUrl ?? "").replace(/\/$/, "");
  const path = assembledExamReviewPacketPath(trimmed);
  const response = await fetcher(`${baseUrl}${path}`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      ...(options.headers ?? {}),
    },
  });
  if (!response.ok) {
    throw new Error(`assembled_exam_review_packet_fetch_failed:${response.status}`);
  }
  return parseAssembledExamReviewPacket(await response.json(), trimmed);
}

export function FacultyAdjudicationWorkspace({
  examRunId = "",
  loadPacket,
  loadStepTimes,
  executeGraphql,
  now,
  onLoadExamRun,
}: FacultyAdjudicationWorkspaceProps): ReactElement {
  const [examRunIdInput, setExamRunIdInput] = useState(examRunId);
  const [requestedExamRunId, setRequestedExamRunId] = useState(examRunId.trim());
  const [state, setState] = useState<WorkspaceState>(examRunId.trim() ? { status: "loading", examRunId: examRunId.trim() } : { status: "idle" });
  const loadPacketRef = useRef(loadPacket);
  loadPacketRef.current = loadPacket;

  useEffect(() => {
    setExamRunIdInput(examRunId);
    if (examRunId.trim()) {
      setRequestedExamRunId(examRunId.trim());
    }
  }, [examRunId]);

  useEffect(() => {
    const trimmed = requestedExamRunId.trim();
    if (!trimmed) {
      setState({ status: "idle" });
      return;
    }

    let active = true;
    setState({ status: "loading", examRunId: trimmed });
    const loader = loadPacketRef.current ?? ((id: string) => fetchAssembledExamReviewPacket(id));
    loader(trimmed)
      .then((raw) => {
        if (!active) {
          return;
        }
        const packet = parseAssembledExamReviewPacket(raw, trimmed);
        setState({ status: "ready", examRunId: trimmed, packet: Object.freeze(packet) });
      })
      .catch((error: unknown) => {
        if (active) {
          setState({
            status: "error",
            examRunId: trimmed,
            message: error instanceof Error ? error.message : "Unknown assembled exam review packet error",
          });
        }
      });

    return () => {
      active = false;
    };
  }, [requestedExamRunId]);

  const submitExamRun = () => {
    const trimmed = examRunIdInput.trim();
    if (!trimmed) {
      return;
    }
    onLoadExamRun?.(trimmed);
    setRequestedExamRunId(trimmed);
  };

  const packet = state.status === "ready" ? state.packet : null;
  const projection = packet ? assembledExamReplayProjectionFromReviewPacket(packet) : null;
  const examBlockers = packet ? uniquePreserve([
    ...packet.omissions,
    ...packet.stations.flatMap((station) => [...station.blockers, ...station.omissions]),
  ]) : [];
  const takenBranches = packet
    ? packet.stations.flatMap((station) =>
      [...(station.branchReplays ?? [])]
        .filter((replay) => replay.selectedTransitionId !== null)
        .map((replay) => ({ stationOrder: station.identity.stationOrder, replay })),
    ).sort((left, right) =>
      left.stationOrder - right.stationOrder || compareBranchReplays(left.replay, right.replay))
    : [];
  const takenBranchIds = new Set(takenBranches.map((entry) => entry.replay.toBranchId));
  const notTakenBranches: Array<{
    stationOrder: number;
    replay: BranchReplayView;
    withheld: BranchReplayView["withheldAlternatives"][number];
  }> = [];
  if (packet) {
    const seenNotTaken = new Set<string>();
    for (const station of [...packet.stations].sort((left, right) => left.identity.stationOrder - right.identity.stationOrder)) {
      for (const replay of [...(station.branchReplays ?? [])].sort(compareBranchReplays)) {
        for (const withheld of replay.withheldAlternatives) {
          if (takenBranchIds.has(withheld.toBranchId) || seenNotTaken.has(withheld.toBranchId)) {
            continue;
          }
          seenNotTaken.add(withheld.toBranchId);
          notTakenBranches.push({ stationOrder: station.identity.stationOrder, replay, withheld });
        }
      }
    }
  }
  const hasBranchData = packet?.stations.some((station) => (station.branchReplays?.length ?? 0) > 0) ?? false;

  return (
    <section className="workbench-panel" aria-label="Faculty adjudication workspace">
      <div className="workbench-title-row">
        <div>
          <Typography.Text className="eyebrow">Immutable assembled-exam packet</Typography.Text>
          <Typography.Title level={4}>Faculty Adjudication Workspace</Typography.Title>
        </div>
        <Tag color="gold">Summary-only faculty review</Tag>
      </div>
      <Typography.Paragraph type="secondary">
        One assembled exam run. Ordered station status, canonical encounter-to-note transitions, submitted notes,
        and actor plan/execution provenance with durable refs. Private trace payloads are not displayed.
        This does not approve score use, clinical validity, exam equivalence, or Quest readiness.
      </Typography.Paragraph>
      <Space wrap>
        <Input
          aria-label="Assembled exam run ID"
          id="faculty-adjudication-exam-run-id"
          name="examRunId"
          value={examRunIdInput}
          onChange={(event) => setExamRunIdInput(event.currentTarget.value)}
          onPressEnter={submitExamRun}
        />
        <Button type="primary" onClick={submitExamRun} disabled={examRunIdInput.trim().length === 0}>
          Load assembled packet
        </Button>
      </Space>

      {state.status === "idle" ? (
        <Alert
          type="info"
          title="Assembled exam run required"
          description="Enter an exam run ID to fetch the immutable assembled-review-packet from the production API."
          showIcon
        />
      ) : null}
      {state.status === "loading" ? <Spin /> : null}
      {state.status === "error" ? (
        <Alert type="error" title="Assembled exam review packet unavailable" description={state.message} showIcon />
      ) : null}

      {requestedExamRunId && loadStepTimes ? <ExamStepTimes examRunId={requestedExamRunId} load={loadStepTimes} /> : null}

      {packet && projection ? (
        <>
          <fieldset className="readiness-strip review-replay-strip" aria-label="Assembled exam packet claim boundary">
            <div className="readiness-metric">
              <Typography.Text strong>{packet.examRunId}</Typography.Text>
              <Typography.Text type="secondary">{packet.claimBoundary}</Typography.Text>
            </div>
            <div className="readiness-metric">
              <Typography.Text strong>{FACULTY_ADJUDICATION_CLAIM_BOUNDARY}</Typography.Text>
              <Typography.Text type="secondary">{`examEquivalenceGate ${String(packet.examEquivalenceGate)}; scoring false; clinical false`}</Typography.Text>
            </div>
            <div className="readiness-metric">
              <Typography.Text strong>{`${packet.stations.length} stations in assembled order`}</Typography.Text>
              <Typography.Text type="secondary">{`not evidence for ${packet.notEvidenceFor.join(", ")}`}</Typography.Text>
            </div>
          </fieldset>

          <Typography.Text strong>Ordered station status</Typography.Text>
          <ol className="compact-list" aria-label="Ordered station status">
            {[...packet.stations]
              .sort((left, right) => left.identity.stationOrder - right.identity.stationOrder)
              .map((station) => {
                const slice = assembledExamStationReplaySliceFromPacketStation(station);
                const posture = assembledExamStationReplayPosture(slice);
                return (
                  <li key={station.identity.stationRunId}>
                    <Typography.Text>{`Station ${station.identity.stationOrder}: ${station.identity.scenarioId}`}</Typography.Text>
                    <Typography.Text type="secondary">
                      {`${station.identity.stationRunId}; ${posture}; note ${station.patientNoteSubmitted ? "submitted" : "missing"}`}
                    </Typography.Text>
                  </li>
                );
              })}
          </ol>

          <section aria-label="Per-station faculty review decisions">
            <Typography.Text strong>Per-station faculty review decisions</Typography.Text>
            <Typography.Paragraph type="secondary">
              Deterministic review handoff computed from assembled-packet evidence only. Durable clinical-event summary status is not embedded in this packet; confirm summary safety in the station replay/readiness view before learner-facing use.
            </Typography.Paragraph>
            {[...packet.stations]
              .sort((left, right) => left.identity.stationOrder - right.identity.stationOrder)
              .map((station) => (
                <AssembledStationReviewDecision key={`review-decision:${station.identity.stationRunId}`} station={station} />
              ))}
          </section>

          <AssembledExamReplayTimeline projection={projection} />

          <section aria-label="Branches taken">
            <Typography.Text strong>Branches taken</Typography.Text>
            {!hasBranchData ? (
              <Typography.Paragraph>No branch decisions were recorded for this run.</Typography.Paragraph>
            ) : (
              <>
                {takenBranches.length > 0 ? (
                  <ol className="compact-list" aria-label="Taken branches">
                    {takenBranches.map((entry) => (
                      <li key={`taken:${entry.stationOrder}:${entry.replay.sequence}:${entry.replay.toBranchId}`}>
                        <Typography.Text>{takenBranchSentence(entry.stationOrder, entry.replay)}</Typography.Text>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <Typography.Paragraph>No branch was taken in this run.</Typography.Paragraph>
                )}
                {notTakenBranches.length > 0 ? (
                  <>
                    <Typography.Text strong>Branches not taken</Typography.Text>
                    <ul className="compact-list" aria-label="Branches not taken">
                      {notTakenBranches.map((entry) => (
                        <li key={`not-taken:${entry.stationOrder}:${entry.withheld.toBranchId}`}>
                          <Typography.Text>{notTakenBranchSentence(entry.stationOrder, entry.replay, entry.withheld)}</Typography.Text>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </>
            )}
          </section>

          <section aria-label="Submitted notes">
            <Typography.Text strong>Submitted notes</Typography.Text>
            <ul className="compact-list" aria-label="Submitted patient notes">
              {packet.stations.map((station) => {
                const note = station.reviewPacket.patientNote;
                return (
                  <li key={`note:${station.identity.stationRunId}`}>
                    {note ? (
                      <>
                        <Typography.Text>{`Station ${station.identity.stationOrder} note submitted at ${note.submittedAtSecond}s`}</Typography.Text>
                        <Typography.Paragraph>{note.text}</Typography.Paragraph>
                        <Typography.Text type="secondary">{patientNoteDurableRef(station.identity.stationRunId, note.submittedAtSecond)}</Typography.Text>
                      </>
                    ) : (
                      <Typography.Text>{`Station ${station.identity.stationOrder} patient note missing`}</Typography.Text>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <section aria-label="Actor plan and execution provenance">
            <Typography.Text strong>Actor plan and execution provenance</Typography.Text>
            <Typography.Paragraph type="secondary">
              Plan is committed intent; execution is what rendered. Captions use the faculty-safe spoken text, not TTS markup.
              Private trace payloads are not displayed.
            </Typography.Paragraph>
            <ul className="compact-list" aria-label="Actor turn provenance">
              {packet.stations.flatMap((station) =>
                station.reviewPacket.actorTurnReplays.length > 0
                  ? station.reviewPacket.actorTurnReplays.map((replay) => (
                    <li key={`${station.identity.stationRunId}:${replay.planId}:${replay.turnId}`}>
                      <Typography.Text>{`Station ${station.identity.stationOrder} ${replay.plan.actorId}`}</Typography.Text>
                      <Typography.Text type="secondary">
                        {`plan ${replay.planId}; execution ${replay.execution ? replay.execution.interruption.kind : "missing"}; caption ${replay.caption}`}
                      </Typography.Text>
                      {replyFactsText(replay).map((fact) => (
                        <Typography.Text key={fact} type="secondary">{fact}</Typography.Text>
                      ))}
                      <Typography.Text type="secondary">{actorTurnDurableRef(station.identity.stationRunId, replay.planId)}</Typography.Text>
                    </li>
                  ))
                  : [
                    <li key={`actor-missing:${station.identity.stationRunId}`}>
                      <Typography.Text>{`Station ${station.identity.stationOrder} no actor-turn provenance`}</Typography.Text>
                    </li>,
                  ],
              )}
            </ul>
          </section>

          <Typography.Text strong>Blockers and omissions</Typography.Text>
          <ul className="compact-list" aria-label="Assembled exam blockers and omissions">
            {examBlockers.length > 0 ? examBlockers.map((blocker) => (
              <li key={blocker}>
                <Typography.Text>{blocker}</Typography.Text>
              </li>
            )) : (
              <li>
                <Typography.Text>no_assembled_exam_blockers_or_omissions</Typography.Text>
              </li>
            )}
          </ul>

          <FacultyAdjudicationDispositionTrail
            examRunId={packet.examRunId}
            clinicalValidityClaimed={false}
            workspaceDispositionClaimBoundary={FACULTY_ADJUDICATION_DISPOSITION_CLAIM_BOUNDARY}
            {...(executeGraphql ? { executeGraphql } : {})}
            {...(now ? { now } : {})}
          />
        </>
      ) : null}
    </section>
  );
}

function uniquePreserve(values: readonly string[]): string[] {
  return [...new Set(values)];
}
