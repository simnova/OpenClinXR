import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdminReviewPacketReplay } from "@ui-route-admin-lib/review-promotion";
import { CounterfactualDebriefPanel } from "@ui-route-admin-lib/review-promotion";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  });
});

type ReviewPacket = NonNullable<AdminReviewPacketReplay["reviewPacket"]>;
type AdminCounterfactualCheckpoint = NonNullable<Parameters<typeof CounterfactualDebriefPanel>[0]["checkpoints"]>[number];
type AdminCounterfactualDebrief = Awaited<
  ReturnType<NonNullable<Parameters<typeof CounterfactualDebriefPanel>[0]["loadCounterfactualAlternatives"]>>
>;

function packetFixture(): ReviewPacket {
  return {
    stationRunId: "station_run_001",
    scenarioId: "ed_chest_pain_priority_v1",
    observedTraceTags: ["initial_introduction", "ecg_request"],
    missingRequiredTraceTags: [],
    lateTraceTags: [],
    unsafeEvents: [],
    prosodyNeutralized: true,
    timeline: [
      {
        sequence: 0,
        atSecond: 12,
        eventType: "actor_response",
        source: "runtime",
        actorId: "patient_robert_hayes",
        tag: "initial_introduction",
        summary: "Patient greeting captured for review.",
      },
      {
        sequence: 1,
        atSecond: 83,
        eventType: "learner.action",
        source: "runtime",
        actorId: "patient_robert_hayes",
        tag: "ecg_request",
        summary: "Learner requested an ECG.",
      },
    ],
    traceQuality: {
      eventCount: 2,
      modelGeneratedEventCount: 0,
      modelFailedEventCount: 0,
      voiceAudioEventCount: 0,
      blockedGuardrailCount: 0,
      unsafeEventCount: 0,
      missingRequiredTraceTagCount: 0,
      hasPatientNote: false,
      hasModelProvenance: false,
    },
    patientNote: null,
    facultyScoreDraft: {
      reviewerId: "faculty_001",
      status: "draft",
      comments: "",
    },
    actorTurns: [],
    emotionalTimeline: [],
  };
}

function checkpointFixture(consequence = "An immediate ECG would have shortened escalation."): AdminCounterfactualCheckpoint {
  return {
    attemptId: "station_run_001",
    examRunId: "station_run_001",
    stationRunId: "station_run_001",
    scenarioId: "ed_chest_pain_priority_v1",
    encounterBundleId: "",
    policyVersion: "",
    sourceEventSequence: 1,
    actualPath: {
      stationRunId: "station_run_001",
      scenarioId: "ed_chest_pain_priority_v1",
      sourceEventSequence: 1,
      sourceEventType: "learner.action",
      sourceEventTag: "ecg_request",
      sourceEventAtFormSecond: 83,
      eventsBefore: [{ sequence: 0, eventType: "actor_response", tag: "initial_introduction", atFormSecond: 12 }],
      eventsAfter: [],
      eventCount: 2,
    },
    alternative: {
      alternativeId: "counterfactual:station_run_001:1",
      transitionId: "t_counterfactual_1",
      toBranchId: "immediate_ecg_branch",
      hypotheticalConsequence: consequence,
      authorId: "faculty_dr_smith",
      reviewedAt: "2026-12-29T12:00:00.000Z",
    },
    releaseId: "counterfactual_release:station_run_001",
    releasedAt: "2026-12-29T12:00:00.000Z",
    claimScope: "counterfactual_debrief_formative_not_score_use",
    notEvidenceFor: [
      "exam_equivalence",
      "clinical_validity",
      "scoring_validity",
      "assessment_validity",
      "learner_readiness",
      "quest_readiness",
      "production_deployment",
      "adaptive_high_stakes_scoring",
    ] as const,
  };
}

function debriefFixture(checkpoints: AdminCounterfactualCheckpoint[]): AdminCounterfactualDebrief {
  return {
    stationRunId: "station_run_001",
    scenarioId: "ed_chest_pain_priority_v1",
    checkpoints,
    refusals: [],
    claimScope: "counterfactual_debrief_formative_not_score_use",
    notEvidenceFor: ["exam_equivalence"],
  };
}

describe("CounterfactualDebriefPanel", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the actual event beside the hypothetical alternative, marked hypothetical", () => {
    render(
      <CounterfactualDebriefPanel
        packet={packetFixture()}
        stationRunId="station_run_001"
        reviewerId="faculty_dr_smith"
        checkpoints={[checkpointFixture()]}
      />,
    );

    const panel = screen.getByLabelText("Faculty counterfactual what-if");
    const beside = within(panel).getByLabelText("What-if beside event ecg_request");
    expect(beside).toHaveTextContent("What the learner did");
    expect(beside).toHaveTextContent("learner.action");
    expect(beside).toHaveTextContent("ecg_request at 83s");
    expect(beside).toHaveTextContent("Before: initial_introduction");
    expect(beside).toHaveTextContent("Hypothetical alternative");
    expect(beside).toHaveTextContent("immediate_ecg_branch");
    expect(beside).toHaveTextContent("An immediate ECG would have shortened escalation.");
    expect(beside).toHaveTextContent("faculty_dr_smith");
    expect(panel).toHaveTextContent("Learner-facing display is not included");
    expect(panel).toHaveTextContent("no model is run");
  });

  it("saves the picked event's alternative with the reviewer as author, then reloads", async () => {
    const savedCheckpoint = checkpointFixture("Waiting would have delayed escalation.");
    const save = vi.fn(async () => ({
      record: {
        stationRunId: "station_run_001",
        scenarioId: "ed_chest_pain_priority_v1",
        alternativeId: savedCheckpoint.alternative.alternativeId,
        version: 1,
        status: "active" as const,
        authorId: "faculty_dr_smith",
        savedAt: "2026-12-29T12:00:00.000Z",
        sourceEventSequence: 1,
        alternative: savedCheckpoint.alternative,
        claimScope: "counterfactual_debrief_formative_not_score_use",
        notEvidenceFor: ["exam_equivalence"],
      },
      checkpoint: savedCheckpoint,
    }));
    const load = vi.fn(async () => debriefFixture([savedCheckpoint]));

    render(
      <CounterfactualDebriefPanel
        packet={packetFixture()}
        stationRunId="station_run_001"
        reviewerId="faculty_dr_smith"
        checkpoints={[]}
        saveCounterfactualAlternative={save}
        loadCounterfactualAlternatives={load}
      />,
    );

    fireEvent.change(screen.getByLabelText("Source event in replay"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Alternative branch or action"), {
      target: { value: "watchful_waiting_branch" },
    });
    fireEvent.change(screen.getByLabelText("Expected consequence if the learner had done that"), {
      target: { value: "Waiting would have delayed escalation." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save what-if alternative" }));

    expect(await screen.findByText(/What-if alternative saved \(version 1\)/)).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith({
      stationRunId: "station_run_001",
      sourceEventSequence: 1,
      toBranchId: "watchful_waiting_branch",
      hypotheticalConsequence: "Waiting would have delayed escalation.",
      authorId: "faculty_dr_smith",
      status: "active",
    });
    expect(load).toHaveBeenCalledWith({ stationRunId: "station_run_001" });
    expect(await screen.findByText("Waiting would have delayed escalation.")).toBeInTheDocument();
  });

  it("withdrawing hides the alternative from the panel", async () => {
    const save = vi.fn(async () => ({
      record: {
        stationRunId: "station_run_001",
        scenarioId: "ed_chest_pain_priority_v1",
        alternativeId: "counterfactual:station_run_001:1",
        version: 2,
        status: "withdrawn" as const,
        authorId: "faculty_dr_smith",
        savedAt: "2026-12-29T12:05:00.000Z",
        sourceEventSequence: 1,
        alternative: checkpointFixture().alternative,
        claimScope: "counterfactual_debrief_formative_not_score_use",
        notEvidenceFor: ["exam_equivalence"],
      },
      checkpoint: null,
    }));
    const load = vi.fn(async () => debriefFixture([]));

    render(
      <CounterfactualDebriefPanel
        packet={packetFixture()}
        stationRunId="station_run_001"
        reviewerId="faculty_dr_smith"
        checkpoints={[checkpointFixture()]}
        saveCounterfactualAlternative={save}
        loadCounterfactualAlternatives={load}
      />,
    );

    fireEvent.click(screen.getByLabelText("Withdraw what-if alternative counterfactual:station_run_001:1"));

    expect(await screen.findByText(/What-if alternative withdrawn/)).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith({
      stationRunId: "station_run_001",
      alternativeId: "counterfactual:station_run_001:1",
      authorId: "faculty_dr_smith",
      status: "withdrawn",
    });
    expect(screen.getByLabelText("Faculty counterfactual what-if")).toHaveTextContent(
      "No what-if alternative saved for this attempt yet.",
    );
    expect(screen.queryByLabelText("What-if beside event ecg_request")).not.toBeInTheDocument();
  });
});
