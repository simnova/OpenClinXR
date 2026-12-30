import { buildAssembledExamReviewPacket } from "@openclinxr/review-workflow";
import { pediatricAsthmaScenario } from "@openclinxr/scenario-fixtures/pediatric-asthma";
import type { DialogueFixtureSeed } from "@openclinxr/scenario-fixtures";
import { beforeEach, describe, expect, it } from "vitest";
import {
  authoredDialogueCatalogFromScenario,
  compileBranchSchedulingFromLockedSeeds,
  createDefaultScenarioRuntime,
  createDeterministicDialoguePort,
} from "@openclinxr/scenario-runtime";

const PARENT = "parent_tara_johnson_v1";
const PATIENT = "patient_maya_johnson_v1";
const QUESTION_A = "Tara, what changed before this started?";
const QUESTION_B = "Tara, what medicines has Maya used today?";

function seed(overrides: Partial<DialogueFixtureSeed> & { seedId: string }): DialogueFixtureSeed {
  return {
    actorId: PARENT,
    learnerUtterance: "",
    visibleFacts: [],
    hiddenFactCanaries: [],
    expectedTraceTags: [],
    safetyExpectation: "responds_from_visible_facts",
    ...overrides,
  };
}

function twoLockSeeds(tagA: string, tagB: string): DialogueFixtureSeed[] {
  return [
    seed({ seedId: "generic_a", learnerUtterance: QUESTION_A, visibleFacts: ["Generic A."], expectedTraceTags: ["qa_tag"], spokenText: "Generic A.", caption: "Generic A." }),
    seed({ seedId: "locked_a", learnerUtterance: QUESTION_A, visibleFacts: ["Generic A."], expectedTraceTags: ["qa_tag"], spokenText: "Locked A line.", caption: "Locked A line.", lockedUntilTag: tagA }),
    seed({ seedId: "generic_b", learnerUtterance: QUESTION_B, visibleFacts: ["Generic B."], expectedTraceTags: ["qb_tag"], spokenText: "Generic B.", caption: "Generic B." }),
    seed({ seedId: "locked_b", learnerUtterance: QUESTION_B, visibleFacts: ["Generic B."], expectedTraceTags: ["qb_tag"], spokenText: "Locked B line.", caption: "Locked B line.", lockedUntilTag: tagB }),
    seed({ seedId: "producer", actorId: PATIENT, learnerUtterance: "Maya, show me your breathing.", visibleFacts: ["It feels tight."], expectedTraceTags: [...new Set([tagA, tagB])], spokenText: "It feels tight when I breathe.", caption: "It feels tight when I breathe." }),
  ];
}

function runtimeWith(seeds: readonly DialogueFixtureSeed[]) {
  const branchScheduling = compileBranchSchedulingFromLockedSeeds({
    scenarioId: pediatricAsthmaScenario.scenarioId,
    scenarioVersion: pediatricAsthmaScenario.version,
    seeds,
  });
  if (!branchScheduling) throw new Error("test seeds carry no locks");
  return createDefaultScenarioRuntime({
    scenario: pediatricAsthmaScenario,
    deterministicDialogue: createDeterministicDialoguePort(authoredDialogueCatalogFromScenario(pediatricAsthmaScenario, [...seeds])),
    branchScheduling,
  });
}

async function startEncountered(runtime: ReturnType<typeof runtimeWith>, learnerId: string): Promise<string> {
  const session = await runtime.startSession({ learnerId, consentAccepted: true });
  runtime.startEncounter(session.stationRunId, { atSecond: 60 });
  return session.stationRunId;
}

async function ask(runtime: ReturnType<typeof runtimeWith>, stationRunId: string, utterance: string, atSecond: number): Promise<string> {
  const result = await runtime.generateActorResponse(stationRunId, {
    actorId: PARENT,
    learnerUtterance: utterance,
    atSecond,
    traceContextTags: [utterance === QUESTION_A ? "qa_tag" : "qb_tag"],
  });
  return result.response.text;
}

function earn(runtime: ReturnType<typeof runtimeWith>, stationRunId: string, tag: string, atSecond: number): void {
  runtime.appendLearnerEvent(stationRunId, { eventType: "learner.utterance", atSecond, tag, actorId: PATIENT });
}

function takenBranchIds(runtime: ReturnType<typeof runtimeWith>, stationRunId: string): string[] {
  const packet = buildAssembledExamReviewPacket({
    examRunId: `exam_${stationRunId}`,
    stations: [
      {
        stationRunId,
        scenarioId: pediatricAsthmaScenario.scenarioId,
        stationOrder: 1,
        requiredTraceTags: [],
        traceEvents: runtime.traceEvents(stationRunId),
        phaseTransitions: [],
        facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
      },
    ],
  });
  return (packet.stations[0]?.branchReplays ?? [])
    .filter((replay) => replay.selectedTransitionId !== null)
    .map((replay) => replay.toBranchId);
}

describe("several locks in one case", () => {
  beforeEach(() => {
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
  });

  it("opens the second lock before the first when it is earned first, and counts the early earning later", async () => {
    const runtime = runtimeWith(twoLockSeeds("earn_a", "earn_b"));
    const stationRunId = await startEncountered(runtime, "learner_any_order_001");

    expect(await ask(runtime, stationRunId, QUESTION_A, 120)).toBe("Generic A.");
    earn(runtime, stationRunId, "earn_b", 180);
    expect(await ask(runtime, stationRunId, QUESTION_B, 240)).toBe("Locked B line.");
    earn(runtime, stationRunId, "earn_a", 300);
    expect(await ask(runtime, stationRunId, QUESTION_A, 360)).toBe("Locked A line.");
  });

  it("opens both locks in scenario order as well", async () => {
    const runtime = runtimeWith(twoLockSeeds("earn_a", "earn_b"));
    const stationRunId = await startEncountered(runtime, "learner_any_order_002");

    earn(runtime, stationRunId, "earn_a", 120);
    expect(await ask(runtime, stationRunId, QUESTION_A, 180)).toBe("Locked A line.");
    earn(runtime, stationRunId, "earn_b", 240);
    expect(await ask(runtime, stationRunId, QUESTION_B, 300)).toBe("Locked B line.");
  });

  it("opens both lines on one action", async () => {
    const runtime = runtimeWith(twoLockSeeds("earn_both", "earn_both"));
    const stationRunId = await startEncountered(runtime, "learner_any_order_003");

    expect(await ask(runtime, stationRunId, QUESTION_A, 120)).toBe("Generic A.");
    earn(runtime, stationRunId, "earn_both", 180);
    expect(await ask(runtime, stationRunId, QUESTION_A, 240)).toBe("Locked A line.");
    expect(await ask(runtime, stationRunId, QUESTION_B, 300)).toBe("Locked B line.");
  });

  it("seals both locks taken on the single earning action, before any later question", async () => {
    const runtime = runtimeWith(twoLockSeeds("earn_both", "earn_both"));
    const stationRunId = await startEncountered(runtime, "learner_any_order_004");

    earn(runtime, stationRunId, "earn_both", 120);

    expect(takenBranchIds(runtime, stationRunId)).toEqual(
      expect.arrayContaining(["unlocked_locked_a", "unlocked_locked_b"]),
    );
  });

  it("seals both locks taken when earned in reverse order, with no later question", async () => {
    const runtime = runtimeWith(twoLockSeeds("earn_a", "earn_b"));
    const stationRunId = await startEncountered(runtime, "learner_any_order_005");

    earn(runtime, stationRunId, "earn_b", 120);
    earn(runtime, stationRunId, "earn_a", 180);

    expect(takenBranchIds(runtime, stationRunId)).toEqual(
      expect.arrayContaining(["unlocked_locked_a", "unlocked_locked_b"]),
    );
  });

  it("compiles ten locks as ten single-transition seeds", () => {
    const earnTags = Array.from({ length: 10 }, (_, index) => `earn_${index}`);
    const seeds = [
      seed({ seedId: "producer", actorId: PATIENT, learnerUtterance: "Maya, breathe.", visibleFacts: ["Tight."], expectedTraceTags: earnTags, spokenText: "Tight.", caption: "Tight." }),
      ...earnTags.map((tag, index) =>
        seed({
          seedId: `locked_${index}`,
          learnerUtterance: QUESTION_A,
          visibleFacts: ["Generic A."],
          expectedTraceTags: ["qa_tag"],
          spokenText: `Locked ${index} line.`,
          caption: `Locked ${index} line.`,
          lockedUntilTag: tag,
        })),
    ];
    const scheduling = compileBranchSchedulingFromLockedSeeds({
      scenarioId: pediatricAsthmaScenario.scenarioId,
      scenarioVersion: pediatricAsthmaScenario.version,
      seeds,
    });
    if (!scheduling) throw new Error("ten-lock seeds produced no scheduling");
    const frozen = scheduling.seedForSession({ stationRunId: "run_ten", scenarioId: pediatricAsthmaScenario.scenarioId });
    const seedsList = Array.isArray(frozen) ? frozen : [frozen];
    expect(seedsList).toHaveLength(10);
    expect(seedsList.flatMap((oneSeed) => oneSeed.transitions)).toHaveLength(10);
  });

  it("refuses a lock whose only producer waits on itself", () => {
    const seeds = [
      seed({ seedId: "generic_a", learnerUtterance: QUESTION_A, visibleFacts: ["Generic A."], expectedTraceTags: ["qa_tag"], spokenText: "Generic A.", caption: "Generic A." }),
      seed({ seedId: "self_waiting", learnerUtterance: QUESTION_A, visibleFacts: ["Generic A."], expectedTraceTags: ["own_tag"], spokenText: "Self line.", caption: "Self line.", lockedUntilTag: "own_tag" }),
    ];
    expect(() =>
      compileBranchSchedulingFromLockedSeeds({
        scenarioId: pediatricAsthmaScenario.scenarioId,
        scenarioVersion: pediatricAsthmaScenario.version,
        seeds,
      }),
    ).toThrow(/self_waiting/u);
  });

  it("refuses two locks waiting on each other", () => {
    const seeds = [
      seed({ seedId: "generic_a", learnerUtterance: QUESTION_A, visibleFacts: ["Generic A."], expectedTraceTags: ["qa_tag"], spokenText: "Generic A.", caption: "Generic A." }),
      seed({ seedId: "waiting_a", learnerUtterance: QUESTION_A, visibleFacts: ["Generic A."], expectedTraceTags: ["tag_a"], spokenText: "A line.", caption: "A line.", lockedUntilTag: "tag_b" }),
      seed({ seedId: "waiting_b", learnerUtterance: QUESTION_B, visibleFacts: ["Generic B."], expectedTraceTags: ["tag_b"], spokenText: "B line.", caption: "B line.", lockedUntilTag: "tag_a" }),
    ];
    expect(() =>
      compileBranchSchedulingFromLockedSeeds({
        scenarioId: pediatricAsthmaScenario.scenarioId,
        scenarioVersion: pediatricAsthmaScenario.version,
        seeds,
      }),
    ).toThrow(/waiting_a|waiting_b/u);
  });

  it("refuses a locked line with no same-question line and no visible fact", () => {
    const seeds = [
      seed({ seedId: "producer", actorId: PATIENT, learnerUtterance: "Maya, breathe.", visibleFacts: ["Tight."], expectedTraceTags: ["earn_tag"], spokenText: "Tight.", caption: "Tight." }),
      seed({ seedId: "locked_lonely", learnerUtterance: QUESTION_A, visibleFacts: [], expectedTraceTags: ["qa_tag"], spokenText: "Lonely line.", caption: "Lonely line.", lockedUntilTag: "earn_tag" }),
    ];
    expect(() =>
      compileBranchSchedulingFromLockedSeeds({
        scenarioId: pediatricAsthmaScenario.scenarioId,
        scenarioVersion: pediatricAsthmaScenario.version,
        seeds,
      }),
    ).toThrow(/locked_lonely/u);
  });
});
