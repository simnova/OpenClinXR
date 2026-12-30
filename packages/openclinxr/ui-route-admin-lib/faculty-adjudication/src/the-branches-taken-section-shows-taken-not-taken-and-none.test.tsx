import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { buildAssembledExamReviewPacket } from "@openclinxr/review-workflow";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("ResizeObserver", class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
});
import { FacultyAdjudicationWorkspace } from "@ui-route-admin-lib/faculty-adjudication";

const EXAM_RUN_ID = "exam_branch_ui_001";
const STATION_RUN_ID = "run_branch_ui_001";

function branchDecisionPayload() {
  return {
    branchScheduling: {
      ok: true,
      decision: {
        seedId: "case-seed-ed-chest-pain-v1",
        scenarioId: "ed_chest_pain_priority_v1",
        stationRunId: STATION_RUN_ID,
        policyVersion: "branch-policy-v1",
        fromBranchId: "stem",
        toBranchId: "acs_workup",
        selectedTransitionId: "t_acs_workup",
        evaluatedPredicates: [
          { transitionId: "t_acs_workup", predicateId: "p_ecg", kind: "tag_admitted", result: true },
          { transitionId: "t_watchful", predicateId: "p_reassurance", kind: "tag_admitted", result: false },
        ],
        withheldAlternatives: [
          {
            transitionId: "t_watchful",
            toBranchId: "watchful_waiting",
            hiddenFromLearner: true,
            matched: false,
            reason: "predicates_unsatisfied",
          },
        ],
        environmentCue: { cueId: "monitor_on", kind: "environment", payload: { prop: "cardiac_monitor" } },
        actorCue: {
          cueId: "nurse_alert",
          kind: "actor",
          actorId: "nurse_maria_alvarez_v1",
          payload: { line: "I'll get the ECG." },
        },
        eventPrefixFingerprint: '{"seedId":"case-seed-ed-chest-pain-v1"}',
        claimScope: "deterministic_branch_scheduler",
        notEvidenceFor: ["exam_equivalence", "clinical_validity"],
      },
    },
  };
}

function packetWithBranchTraceEvents() {
  return buildAssembledExamReviewPacket({
    examRunId: EXAM_RUN_ID,
    stations: [
      {
        stationRunId: STATION_RUN_ID,
        scenarioId: "ed_chest_pain_priority_v1",
        stationOrder: 1,
        requiredTraceTags: [],
        traceEvents: [
          { stationRunId: STATION_RUN_ID, sequence: 0, eventType: "station.started", source: "system", atSecond: 0 },
          {
            stationRunId: STATION_RUN_ID,
            sequence: 3,
            eventType: "learner.order",
            source: "learner",
            tag: "ecg_request",
            atSecond: 480,
            payload: branchDecisionPayload(),
          },
        ],
        phaseTransitions: [],
        facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
      },
    ],
  });
}

function packetWithoutBranchTraceEvents() {
  return buildAssembledExamReviewPacket({
    examRunId: EXAM_RUN_ID,
    stations: [
      {
        stationRunId: STATION_RUN_ID,
        scenarioId: "ed_chest_pain_priority_v1",
        stationOrder: 1,
        requiredTraceTags: [],
        traceEvents: [
          { stationRunId: STATION_RUN_ID, sequence: 0, eventType: "station.started", source: "system", atSecond: 0 },
        ],
        phaseTransitions: [],
        facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
      },
    ],
  });
}

async function renderWorkspace(packet: ReturnType<typeof packetWithBranchTraceEvents>) {
  render(<FacultyAdjudicationWorkspace examRunId={EXAM_RUN_ID} loadPacket={async () => packet} />);
  const workspace = await screen.findByLabelText("Faculty adjudication workspace");
  return within(workspace).findByLabelText("Branches taken");
}

describe("branches taken section", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the taken branch with its moment, the learner action words, and what changed", async () => {
    const section = await renderWorkspace(packetWithBranchTraceEvents());
    const taken = within(section).getByLabelText("Taken branches");
    expect(taken).toHaveTextContent("At 480s in station 1, the learner recorded ecg request and the case moved to acs workup.");
    expect(taken).toHaveTextContent("I'll get the ECG.");
    expect(section.textContent).not.toContain("t_acs_workup");
    expect(section.textContent).not.toContain("acs_workup");
    expect(section.textContent).not.toContain("t_watchful");
    expect(section.textContent).not.toContain("watchful_waiting");
    expect(section.textContent).not.toContain("monitor_on");
    expect(section.textContent).not.toContain("nurse_alert");
    expect(section.textContent).not.toContain("p_ecg");
  });

  it("shows a branch that was available and not taken in a second list", async () => {
    const section = await renderWorkspace(packetWithBranchTraceEvents());
    const notTaken = within(section).getByLabelText("Branches not taken");
    expect(notTaken).toHaveTextContent("Watchful waiting was available but not taken. Its conditions were not met.");
    expect(notTaken.textContent).not.toContain("watchful_waiting");
    expect(notTaken.textContent).not.toContain("t_watchful");
  });

  it("orders taken branches and reads room-change words when no actor line is recorded", async () => {
    const packet = JSON.parse(JSON.stringify(packetWithBranchTraceEvents())) as { stations: Array<{ branchReplays: Array<Record<string, unknown>> }> };
    const base = packet.stations[0]!.branchReplays[0];
    const early = {
      ...base,
      atSecond: undefined,
      sequence: 2,
      tag: undefined,
      eventType: "learner.order",
      actorCue: { cueId: "nurse_alert", kind: "actor", payload: {} },
      environmentCue: { cueId: "monitor_on", kind: "environment", payload: { prop: "cardiac_monitor" } },
      withheldAlternatives: [
        { transitionId: "t_watchful", toBranchId: "watchful_waiting", hiddenFromLearner: true, matched: true, reason: "not_selected" },
        { transitionId: "t_other", toBranchId: "other_branch", hiddenFromLearner: true, matched: false, reason: "held_other" },
      ],
    };
    const late = { ...base, atSecond: 900, sequence: 9 };
    packet.stations[0]!.branchReplays = [late, early];
    const section = await renderWorkspace(packet as unknown as ReturnType<typeof packetWithBranchTraceEvents>);
    const taken = within(section).getByLabelText("Taken branches");
    expect(taken.textContent).toContain(
      "In station 1, the learner recorded learner order and the case moved to acs workup. What changed in the room: cardiac monitor.",
    );
    expect(taken.textContent?.indexOf("In station 1")).toBeLessThan(taken.textContent?.indexOf("At 900s") ?? -1);
    const notTaken = within(section).getByLabelText("Branches not taken");
    expect(notTaken).toHaveTextContent("Watchful waiting was available but not taken. Its conditions were met, but another branch was taken first.");
    expect(notTaken).toHaveTextContent("Other branch was available but not taken. It was not taken.");
  });

  it("refuses malformed branch replay records instead of rendering them", async () => {
    const basePacket = JSON.parse(JSON.stringify(packetWithBranchTraceEvents())) as { stations: Array<{ branchReplays: Array<Record<string, unknown>> }> };
    const base = basePacket.stations[0]!.branchReplays[0];
    const variants: unknown[] = [
      "not-an-array",
      [{}],
      [{ ...base, selectedTransitionId: 42 }],
      [{ ...base, atSecond: -1 }],
      [{ ...base, sequence: "soon" }],
      [{ ...base, eventType: 42 }],
      [{ ...base, tag: 42 }],
      [{ ...base, withheldAlternatives: "none" }],
      [{ ...base, withheldAlternatives: [{}] }],
      [{ ...base, actorCue: { cueId: "nurse_alert", kind: "actor", payload: { line: 42 } } }],
      [{ ...base, environmentCue: "monitor_on" }],
    ];
    for (const variant of variants) {
      const packet = JSON.parse(JSON.stringify(basePacket)) as { stations: Array<{ branchReplays: Array<Record<string, unknown>> }> };
      packet.stations[0]!.branchReplays = variant as Array<Record<string, unknown>>;
      render(<FacultyAdjudicationWorkspace examRunId={EXAM_RUN_ID} loadPacket={async () => packet} />);
      await screen.findByLabelText("Faculty adjudication workspace");
      expect(await screen.findByText("Assembled exam review packet unavailable")).toBeInTheDocument();
      expect(screen.getByText("assembled_exam_review_packet_invalid:malformed_station")).toBeInTheDocument();
      cleanup();
    }
  });

  it("says in one plain sentence when no branch decisions were recorded", async () => {
    const section = await renderWorkspace(packetWithoutBranchTraceEvents());
    expect(section).toHaveTextContent("No branch decisions were recorded for this run.");
    expect(within(section).queryByLabelText("Taken branches")).not.toBeInTheDocument();
    expect(within(section).queryByLabelText("Branches not taken")).not.toBeInTheDocument();
  });
});
