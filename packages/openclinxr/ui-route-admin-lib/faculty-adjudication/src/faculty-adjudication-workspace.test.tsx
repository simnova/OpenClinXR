import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ActorTurnExecution, ActorTurnPlan } from "@openclinxr/shared-schemas";
import { assembledExamReviewNotEvidenceFor, buildAssembledExamReviewPacket } from "@openclinxr/review-workflow";
import { afterEach, describe, expect, it } from "vitest";
import { FacultyAdjudicationWorkspace } from "@ui-route-admin-lib/faculty-adjudication";

describe("FacultyAdjudicationWorkspace", () => {
  afterEach(() => {
    cleanup();
  });

  it("stays idle until an exam run id is supplied and maps packet stations into the known-good replay projection", async () => {
    render(<FacultyAdjudicationWorkspace />);
    const workspace = screen.getByLabelText("Faculty adjudication workspace");
    expect(workspace).toHaveTextContent("Assembled exam run required");
    expect(screen.queryByLabelText("Assembled exam replay timeline")).not.toBeInTheDocument();

    const packet = buildAssembledExamReviewPacket({
      examRunId: "exam_run_map_001",
      stations: [
        {
          stationRunId: "run_map_001",
          scenarioId: "ed_chest_pain_priority_v1",
          stationOrder: 1,
          requiredTraceTags: [],
          traceEvents: [{ stationRunId: "run_map_001", sequence: 0, eventType: "station.started", source: "system", atSecond: 0 }],
          phaseTransitions: [],
          facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
        },
      ],
    });
    // The projection is observed through the rendered workspace: the loaded
    // packet renders its timeline with the gate/not-evidence posture intact.
    cleanup();
    render(<FacultyAdjudicationWorkspace examRunId="exam_run_map_001" loadPacket={async () => packet} />);
    const loaded = await screen.findByLabelText("Faculty adjudication workspace");
    expect(await within(loaded).findByLabelText("Assembled exam replay timeline")).toBeInTheDocument();
    expect(loaded).toHaveTextContent("examEquivalenceGate false");
    expect(loaded).toHaveTextContent("Station 1: ed_chest_pain_priority_v1");
    expect(loaded).toHaveTextContent(`not evidence for ${assembledExamReviewNotEvidenceFor.join(", ")}`);
    expect(loaded).toHaveTextContent("run_map_001");
  });

  it("shows the reply time and the fallback sentence on the actor-turn row, and nothing when absent", async () => {
    const plan: ActorTurnPlan = {
      planId: "plan_reply_facts_001",
      planVersion: 1,
      turnId: "turn_reply_facts_001",
      stationRunId: "run_reply_001",
      actorId: "patient_maya_johnson_v1",
      respondingActorId: "patient_maya_johnson_v1",
      turnIndex: 0,
      spokenText: "It feels tight when I breathe.",
      spokenTextForTts: "It feels tight when I breathe.",
      dialogueEmotionFrom: "neutral",
      dialogueEmotionTo: "anxious",
      somaticEmotion: null,
      eventKind: "learner_clinical_question",
      eventKindSource: "classifier",
      intensityBucket: "mid",
      ageBand: "child",
      performancePlanId: "perf_anxious_child_mid",
      facePresetId: "face_anxious_child",
      posePresetId: "pose_upright_child",
      gestureClipIds: [],
      prosody: { wrapTags: [], inlineTags: [], speed: 1, droppedTags: [] },
      voiceId: "mock-maya-johnson",
      languageProvenance: { fallbackUsed: true, providerId: "mock-model" },
      claimScope: "simulated_actor_behavior",
      notEvidenceFor: ["clinical_affect_inference", "empathy_score", "licensure"],
    };
    const execution: ActorTurnExecution = {
      planId: plan.planId,
      turnId: plan.turnId,
      interruption: { kind: "none" },
      renderedProsodyTags: [],
      droppedProsodyTags: [],
      fallback: { language: true, tts: false },
    };
    const packet = buildAssembledExamReviewPacket({
      examRunId: "exam_run_reply_001",
      stations: [
        {
          stationRunId: "run_reply_001",
          scenarioId: "peds_asthma_parent_anxiety_v1",
          stationOrder: 1,
          requiredTraceTags: [],
          traceEvents: [
            {
              stationRunId: "run_reply_001",
              sequence: 0,
              eventType: "actor.response.generated",
              source: "model-gateway",
              actorId: "patient_maya_johnson_v1",
              atSecond: 20,
              payload: { actorTurnPlan: plan, replyMs: 1800, replyFailure: "timeout" },
            },
            {
              stationRunId: "run_reply_001",
              sequence: 1,
              eventType: "actor.turn.executed",
              source: "voice-gateway",
              actorId: "patient_maya_johnson_v1",
              atSecond: 22,
              payload: { actorTurnExecution: execution },
            },
          ],
          phaseTransitions: [],
          facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
        },
        {
          stationRunId: "run_reply_002",
          scenarioId: "ed_chest_pain_priority_v1",
          stationOrder: 2,
          requiredTraceTags: [],
          traceEvents: [{ stationRunId: "run_reply_002", sequence: 0, eventType: "station.started", source: "system", atSecond: 0 }],
          phaseTransitions: [],
          facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
        },
      ],
    });

    render(<FacultyAdjudicationWorkspace examRunId="exam_run_reply_001" loadPacket={async () => packet} />);
    const workspace = await screen.findByLabelText("Faculty adjudication workspace");
    const provenance = await within(workspace).findByLabelText("Actor turn provenance");
    expect(provenance).toHaveTextContent("Reply took 1.8 s");
    expect(provenance).toHaveTextContent("A backup reply was used because the first provider did not answer in time.");
    expect(provenance.textContent).not.toContain("Reply took 0");
  });
});
