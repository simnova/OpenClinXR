import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import {
  buildAssembledExamReviewPacket,
  type AssembledExamReviewTraceInput,
  type AssembledExamStationEvidenceInput,
} from "@openclinxr/review-workflow";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("ResizeObserver", class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
});

import { FacultyAdjudicationWorkspace } from "@ui-route-admin-lib/faculty-adjudication";

const EXAM_RUN_ID = "exam_run_decision_001";

describe("assembled station faculty review decision handoff", () => {
  afterEach(() => {
    cleanup();
  });

  it("computes a visible-evidence decision and does not block on absent durable summary metadata", async () => {
    // The decision path observed through the rendered workspace sections.
    const packet = buildPacket();
    render(<FacultyAdjudicationWorkspace examRunId={EXAM_RUN_ID} loadPacket={async () => packet} />);
    const workspace = await screen.findByLabelText("Faculty adjudication workspace");
    const section = await within(workspace).findByLabelText("Per-station faculty review decisions");

    const station1 = within(section).getByLabelText("Faculty review decision for station 1");
    expect(station1).toHaveTextContent("Ready for faculty debrief");
    expect(within(station1).getByLabelText("Faculty review blocker IDs station 1")).not.toHaveTextContent("durable_summary_missing");
    expect(within(station1).getByLabelText("Faculty review blocker IDs station 1")).not.toHaveTextContent("durable_summary_requires_redaction_review");
    expect(within(station1).getByLabelText("Faculty review action checklist station 1")).toHaveTextContent(
      "Confirm durable clinical-event summary status: unknown in assembled packet",
    );
    expect(within(station1).getByLabelText("Faculty review reasons station 1")).toHaveTextContent("not included in this assembled exam packet");
    expect(within(station1).getByLabelText("Faculty review action checklist station 1")).toHaveTextContent("Confirm durable clinical-event summary status");

    const gappedStationSlice = packet.stations.find((s) => s.identity.stationOrder === 2)!;
    const station2 = within(section).getByLabelText("Faculty review decision for station 2");
    expect(station2).toHaveTextContent("Needs scenario iteration");
    expect(within(station2).getByLabelText("Faculty review blocker IDs station 2")).toHaveTextContent("missing_required_behavior:ecg_request");
    expect(within(station2).getByLabelText("Faculty review blocker IDs station 2")).toHaveTextContent("late_behavior:vitals_checked");
    expect(gappedStationSlice.reviewPacket.unsafeEvents.length).toBeGreaterThan(0);
    for (const unsafeEvent of gappedStationSlice.reviewPacket.unsafeEvents) {
      expect(within(station2).getByLabelText("Faculty review blocker IDs station 2")).toHaveTextContent(`safety_signal:${unsafeEvent}`);
    }
    expect(within(station2).getByLabelText("Faculty review blocker IDs station 2")).not.toHaveTextContent("durable_summary_missing");
    expect(within(station2).getByLabelText("Faculty review action checklist station 2")).toHaveTextContent("Address missing required behavior evidence: action needed");
    expect(within(station2).getByLabelText("Faculty review action checklist station 2")).toHaveTextContent("Review safety flags before debrief: action needed");
    expect(within(station2).getByLabelText("Faculty review action checklist station 2")).toHaveTextContent("Use patient note during debrief review: missing");
  });

  it("renders per-station decision, reasons, blocker IDs, checklist, and durable-summary unknown note in the workspace", async () => {
    const packet = buildPacket();
    render(<FacultyAdjudicationWorkspace examRunId={EXAM_RUN_ID} loadPacket={async () => packet} />);

    const workspace = await screen.findByLabelText("Faculty adjudication workspace");
    const section = await within(workspace).findByLabelText("Per-station faculty review decisions");
    expect(section).toHaveTextContent("Deterministic review handoff computed from assembled-packet evidence only");
    expect(section).toHaveTextContent("Durable clinical-event summary status is not embedded in this packet");

    const station1 = within(section).getByLabelText("Faculty review decision for station 1");
    expect(station1).toHaveTextContent("Ready for faculty debrief");
    expect(station1).toHaveTextContent("local faculty review aid for debrief preparation and scenario iteration");
    expect(station1).toHaveTextContent("not a score-use, clinical-validity, Quest-readiness, or production-readiness claim");
    expect(station1).toHaveTextContent("Durable clinical-event summary status is not embedded in this assembled exam packet");
    expect(station1).toHaveTextContent("confirm it in the station replay/readiness view before learner-facing use");
    expect(station1).not.toHaveTextContent("durable_summary_missing");

    const station2 = within(section).getByLabelText("Faculty review decision for station 2");
    expect(station2).toHaveTextContent("Needs scenario iteration");
    expect(within(station2).getByLabelText("Faculty review blocker IDs station 2")).toHaveTextContent("missing_required_behavior:ecg_request");
    expect(within(station2).getByLabelText("Faculty review blocker IDs station 2")).toHaveTextContent("late_behavior:vitals_checked");
    for (const unsafeEvent of packet.stations.find((s) => s.identity.stationOrder === 2)!.reviewPacket.unsafeEvents) {
      expect(within(station2).getByLabelText("Faculty review blocker IDs station 2")).toHaveTextContent(`safety_signal:${unsafeEvent}`);
    }
    expect(within(station2).getByLabelText("Faculty review blocker IDs station 2")).not.toHaveTextContent("durable_summary_missing");
    expect(within(station2).getByLabelText("Faculty review action checklist station 2")).toHaveTextContent("Address missing required behavior evidence: action needed");
    expect(within(station2).getByLabelText("Faculty review action checklist station 2")).toHaveTextContent("Review safety flags before debrief: action needed");
    expect(within(station2).getByLabelText("Faculty review action checklist station 2")).toHaveTextContent("Use patient note during debrief review: missing");
    expect(within(station2).getByLabelText("Faculty review action checklist station 2")).toHaveTextContent("Confirm durable clinical-event summary status: unknown in assembled packet");
    expect(within(station2).getByLabelText("Faculty review reasons station 2")).toHaveTextContent("not included in this assembled exam packet");
  });
});

function buildPacket() {
  return buildAssembledExamReviewPacket({
    examRunId: EXAM_RUN_ID,
    learnerId: "learner_decision_001",
    stations: [cleanStation(), gappedStation()],
  });
}

function cleanStation(): AssembledExamStationEvidenceInput {
  return {
    stationRunId: "run_clean_001",
    scenarioId: "clean_station_v1",
    stationOrder: 1,
    requiredTraceTags: ["intro_completed"],
    traceEvents: [
      { stationRunId: "run_clean_001", sequence: 0, eventType: "station.started", source: "system", atSecond: 0 },
      { stationRunId: "run_clean_001", sequence: 1, eventType: "learner.action", source: "learner", tag: "intro_completed", atSecond: 30 },
      { stationRunId: "run_clean_001", sequence: 2, eventType: "note.submitted", source: "learner", tag: "patient_note_submitted", atSecond: 120 },
    ],
    phaseTransitions: canonicalTransitions("run_clean_001", "clean_station_v1", 1, 10),
    patientNote: { stationRunId: "run_clean_001", submittedAtSecond: 120, text: "Clear note." },
    blockers: [],
    advanceReason: "patient_note_submitted_advancing",
    facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
  };
}

function gappedStation(): AssembledExamStationEvidenceInput {
  return {
    stationRunId: "run_gapped_001",
    scenarioId: "gapped_station_v1",
    stationOrder: 2,
    requiredTraceTags: ["ecg_request", "vitals_checked"],
    timeCriticalTraceTagThresholds: { vitals_checked: 60 },
    traceEvents: [
      { stationRunId: "run_gapped_001", sequence: 0, eventType: "station.started", source: "system", atSecond: 0 },
      { stationRunId: "run_gapped_001", sequence: 1, eventType: "learner.action", source: "learner", tag: "vitals_checked", atSecond: 400 },
      { stationRunId: "run_gapped_001", sequence: 2, eventType: "safety.flag", source: "system", tag: "unsafe.medication_order", atSecond: 410 },
    ],
    phaseTransitions: canonicalTransitions("run_gapped_001", "gapped_station_v1", 2, 20),
    blockers: [],
    advanceReason: "patient_note_submitted_advancing",
    facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
  };
}

function canonicalTransitions(
  stationRunId: string,
  scenarioId: string,
  stationOrder: number,
  startSequence: number,
): AssembledExamReviewTraceInput[] {
  const specs: Array<{
    eventType: "encounter.started" | "encounter.ended" | "note.started" | "note.submitted" | "station.advanced";
    atSecond: number;
    formAtSecond: number;
    phase: "encounter" | "note" | "complete";
    advanceReason?: string;
  }> = [
    { eventType: "encounter.started", atSecond: 60, formAtSecond: 60, phase: "encounter" },
    { eventType: "encounter.ended", atSecond: 900, formAtSecond: 900, phase: "encounter" },
    { eventType: "note.started", atSecond: 900, formAtSecond: 900, phase: "note" },
    { eventType: "note.submitted", atSecond: 1260, formAtSecond: 1260, phase: "note" },
    { eventType: "station.advanced", atSecond: 1260, formAtSecond: 1260, phase: "complete", advanceReason: "patient_note_submitted_advancing" },
  ];
  return specs.map((spec, index) => ({
    stationRunId,
    sequence: startSequence + index,
    eventType: spec.eventType,
    source: "system",
    atSecond: spec.atSecond,
    payload: {
      scenarioId,
      examRunId: EXAM_RUN_ID,
      stationOrder,
      phase: spec.phase,
      formAtSecond: spec.formAtSecond,
      durableEventRef: `durable://station-runs/${stationRunId}/events/${startSequence + index}`,
      ...(spec.advanceReason ? { advanceReason: spec.advanceReason } : {}),
    },
  }));
}
