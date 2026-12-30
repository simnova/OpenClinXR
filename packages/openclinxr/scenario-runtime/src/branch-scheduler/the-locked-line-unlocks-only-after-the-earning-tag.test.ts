import { buildAssembledExamReviewPacket } from "@openclinxr/review-workflow";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import { beforeEach, describe, expect, it } from "vitest";
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";

const PARENT = "parent_tara_johnson_v1";
const TRIGGER_QUESTION =
  "Tara, what changed before this started, and what medicines has Maya been able to use today?";
const GENERIC_LINE = "I am really worried about Maya's breathing.";
const LOCKED_LINE = "Her rescue inhaler ran out yesterday.";
const EARNING_TAG = "work_of_breathing_assessment";

async function startEncounteredSession(
  runtime: ReturnType<typeof createDefaultScenarioRuntime>,
  learnerId: string,
): Promise<string> {
  const session = await runtime.startSession({ learnerId, consentAccepted: true });
  runtime.startEncounter(session.stationRunId, { atSecond: 60 });
  return session.stationRunId;
}

async function askParent(runtime: ReturnType<typeof createDefaultScenarioRuntime>, stationRunId: string, atSecond: number) {
  const result = await runtime.generateActorResponse(stationRunId, {
    actorId: PARENT,
    learnerUtterance: TRIGGER_QUESTION,
    atSecond,
    traceContextTags: ["trigger_history"],
  });
  return result.response.text;
}

describe("the locked asthma line", () => {
  beforeEach(() => {
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
  });

  it("gives the generic case answer while locked and the locked line after the earning tag in the same run", async () => {
    const runtime = createDefaultScenarioRuntime({ scenario: pediatricAsthmaScenario, scriptedReplies: true });
    const stationRunId = await startEncounteredSession(runtime, "learner_locked_001");

    expect(await askParent(runtime, stationRunId, 120)).toBe(GENERIC_LINE);

    const earning = runtime.appendLearnerEvent(stationRunId, {
      eventType: "learner.utterance",
      atSecond: 180,
      tag: EARNING_TAG,
      actorId: "patient_maya_johnson_v1",
    });
    const scheduling = earning.payload?.["branchScheduling"] as
      | { ok: boolean; decision?: { toBranchId: string; selectedTransitionId: string | null } }
      | undefined;
    expect(scheduling?.ok).toBe(true);
    expect(scheduling?.decision?.toBranchId).toBe("unlocked_peds_parent_inhaler_history");
    expect(scheduling?.decision?.selectedTransitionId).toBe("t_unlock_peds_parent_inhaler_history");

    expect(await askParent(runtime, stationRunId, 240)).toBe(LOCKED_LINE);
  });

  it("keeps the already-earned unlock when a later turn's tag fold is refused for reordering", async () => {
    const runtime = createDefaultScenarioRuntime({ scenario: pediatricAsthmaScenario, scriptedReplies: true });
    const stationRunId = await startEncounteredSession(runtime, "learner_locked_004");
    runtime.appendLearnerEvent(stationRunId, {
      eventType: "learner.utterance",
      atSecond: 300,
      tag: EARNING_TAG,
      actorId: "patient_maya_johnson_v1",
    });

    const result = await runtime.generateActorResponse(stationRunId, {
      actorId: PARENT,
      learnerUtterance: TRIGGER_QUESTION,
      atSecond: 120,
      traceContextTags: ["trigger_history"],
    });
    expect(result.response.text).toBe(LOCKED_LINE);
    const scheduling = result.learnerEvent.payload?.["branchScheduling"] as
      | { ok: boolean; reason?: string }
      | undefined;
    expect(scheduling?.ok).toBe(false);
    expect(scheduling?.reason).toBe("reordered_events");
  });

  it("keeps another learner's run locked and its learner-readable trace free of the locked line", async () => {
    const runtime = createDefaultScenarioRuntime({ scenario: pediatricAsthmaScenario, scriptedReplies: true });
    const unlockedRun = await startEncounteredSession(runtime, "learner_unlocked_001");
    runtime.appendLearnerEvent(unlockedRun, {
      eventType: "learner.utterance",
      atSecond: 120,
      tag: EARNING_TAG,
      actorId: "patient_maya_johnson_v1",
    });
    expect(await askParent(runtime, unlockedRun, 180)).toBe(LOCKED_LINE);

    const lockedRun = await startEncounteredSession(runtime, "learner_locked_002");
    expect(await askParent(runtime, lockedRun, 120)).toBe(GENERIC_LINE);
    expect(JSON.stringify(runtime.traceEvents(lockedRun))).not.toContain("rescue inhaler ran out");
  });

  it("keeps the locked line out of the live-model path while locked", async () => {
    const runtime = createDefaultScenarioRuntime({ scenario: pediatricAsthmaScenario, scriptedReplies: true });
    const stationRunId = await startEncounteredSession(runtime, "learner_locked_003");
    // No exact scripted match for this wording, so the model path answers;
    // the authored binding must still withhold the locked line.
    const result = await runtime.generateActorResponse(stationRunId, {
      actorId: PARENT,
      learnerUtterance: "Tara, tell me about today in your own words.",
      atSecond: 120,
      traceContextTags: ["trigger_history"],
    });
    expect(result.response.text).not.toContain("rescue inhaler ran out");
    expect(JSON.stringify(runtime.traceEvents(stationRunId))).not.toContain("rescue inhaler ran out");
  });

  it("seals the unlock decision for faculty and the withheld branch while locked", async () => {
    const runtime = createDefaultScenarioRuntime({ scenario: pediatricAsthmaScenario, scriptedReplies: true });

    const unlockedRun = await startEncounteredSession(runtime, "learner_sealed_001");
    runtime.appendLearnerEvent(unlockedRun, {
      eventType: "learner.utterance",
      atSecond: 180,
      tag: EARNING_TAG,
      actorId: "patient_maya_johnson_v1",
    });
    await askParent(runtime, unlockedRun, 240);
    const unlockedPacket = buildAssembledExamReviewPacket({
      examRunId: "exam_locked_001",
      stations: [
        {
          stationRunId: unlockedRun,
          scenarioId: pediatricAsthmaScenario.scenarioId,
          stationOrder: 1,
          requiredTraceTags: [],
          traceEvents: runtime.traceEvents(unlockedRun),
          phaseTransitions: [],
          facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
        },
      ],
    });
    const taken = (unlockedPacket.stations[0]?.branchReplays ?? []).filter((replay) => replay.selectedTransitionId !== null);
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({
      toBranchId: "unlocked_peds_parent_inhaler_history",
      selectedTransitionId: "t_unlock_peds_parent_inhaler_history",
      atSecond: 180,
      tag: EARNING_TAG,
    });
    expect(taken[0]?.actorCue.payload["seedId"]).toBe("peds_parent_inhaler_history");
    expect(JSON.stringify(taken[0]?.actorCue.payload)).not.toContain("rescue inhaler");

    const lockedRun = await startEncounteredSession(runtime, "learner_sealed_002");
    await askParent(runtime, lockedRun, 120);
    const lockedPacket = buildAssembledExamReviewPacket({
      examRunId: "exam_locked_002",
      stations: [
        {
          stationRunId: lockedRun,
          scenarioId: pediatricAsthmaScenario.scenarioId,
          stationOrder: 1,
          requiredTraceTags: [],
          traceEvents: runtime.traceEvents(lockedRun),
          phaseTransitions: [],
          facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
        },
      ],
    });
    const lockedReplays = lockedPacket.stations[0]?.branchReplays ?? [];
    expect(lockedReplays.length).toBeGreaterThan(0);
    expect(lockedReplays.every((replay) => replay.selectedTransitionId === null)).toBe(true);
    expect(lockedReplays[0]?.withheldAlternatives.map((row) => row.toBranchId)).toContain(
      "unlocked_peds_parent_inhaler_history",
    );
  });
});
