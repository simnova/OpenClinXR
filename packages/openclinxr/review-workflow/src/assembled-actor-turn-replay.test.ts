import { describe, expect, it } from "vitest";
import type { ActorTurnExecution, ActorTurnPlan } from "@openclinxr/shared-schemas";
import {
  assembleActorTurnReplay,
  stripPrivateHiddenFactPayload,
  type ActorTurnExecutionLedgerRecord,
} from "@openclinxr/review-workflow";

// Claim boundary / not-evidence-for are not published; asserted literally against the
// values assembleActorTurnReplay stamps onto its output.
const assembledActorTurnReplayClaimBoundary = "assembled_actor_turn_replay_not_exam_equivalence";
const assembledActorTurnReplayNotEvidenceFor = [
  "exam_equivalence",
  "clinical_validity",
  "scoring_validity",
  "quest_readiness",
  "learner_readiness",
  "production_deployment",
  "automated_scoring",
  "clinical_approval",
  "hidden_fact_disclosure",
];

const STATION = "run_peds_001";
const PLAN_ID = "plan_maya_wob_001";
const TURN_ID = "turn_maya_wob_001";
const HIDDEN = "HIDDEN_DIAGNOSIS_MODERATE_PERSISTENT_ASTHMA";

function samplePlan(overrides: Partial<ActorTurnPlan> = {}): ActorTurnPlan {
  return {
    planId: PLAN_ID,
    planVersion: 1,
    turnId: TURN_ID,
    stationRunId: STATION,
    actorId: "patient_maya_johnson_v1",
    respondingActorId: "patient_maya_johnson_v1",
    turnIndex: 0,
    spokenText: "It feels tight when I breathe.",
    spokenTextForTts: "<soft>It feels tight when I breathe. [breath]</soft>",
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
    prosody: {
      wrapTags: ["<soft>"],
      inlineTags: ["[breath]"],
      speed: 0.95,
      droppedTags: ["[cry]"],
    },
    voiceId: "mock-maya-johnson",
    languageProvenance: { fallbackUsed: false, providerId: "mock-model" },
    claimScope: "simulated_actor_behavior",
    notEvidenceFor: ["clinical_affect_inference", "empathy_score", "licensure"],
    ...overrides,
  };
}

function sampleExecution(overrides: Partial<ActorTurnExecution> = {}): ActorTurnExecution {
  return {
    planId: PLAN_ID,
    turnId: TURN_ID,
    interruption: { kind: "truncated" },
    renderedProsodyTags: ["<soft>"],
    droppedProsodyTags: ["[breath]"],
    fallback: { language: false, tts: false },
    ...overrides,
  };
}

function sampleRecord(
  overrides: Partial<ActorTurnExecutionLedgerRecord> = {},
): ActorTurnExecutionLedgerRecord {
  const plan = samplePlan();
  const execution = sampleExecution();
  return {
    identity: { stationRunId: STATION, planId: PLAN_ID, turnId: TURN_ID },
    plan,
    execution,
    actorId: plan.actorId,
    respondingActorId: plan.respondingActorId,
    turnIndex: plan.turnIndex,
    atSecond: 22,
    modalityProvenance: {
      voiceId: plan.voiceId,
      languageFallback: false,
      ttsFallback: false,
      providerId: "mock-model",
    },
    durableEventRef: `durable://station-runs/${STATION}/actor-turns/${PLAN_ID}/${TURN_ID}`,
    claimScope: "simulated_actor_behavior",
    notEvidenceFor: ["clinical_validity"],
    ...overrides,
  };
}

describe("assembled actor-turn replay", () => {
  it("keeps ActorTurnPlan distinct from ActorTurnExecution in faculty projection", () => {
    const assembled = assembleActorTurnReplay(STATION, [sampleRecord()]);
    expect(assembled.turns).toHaveLength(1);
    const turn = assembled.turns[0];
    expect(turn?.plan).toBeDefined();
    expect(turn?.execution).toBeDefined();
    expect(turn?.plan).not.toBe(turn?.execution);
    expect(turn?.plan.spokenText).toBe("It feels tight when I breathe.");
    expect(turn?.execution?.interruption.kind).toBe("truncated");
    expect(turn?.caption).toBe("It feels tight when I breathe.");
    expect(turn?.caption).not.toContain("<soft>");
    expect(assembled.timeline.map((entry) => entry.kind)).toEqual(["plan", "execution"]);
    expect(assembled.examEquivalenceGate).toBe(false);
    expect(assembled.claimBoundary).toBe(assembledActorTurnReplayClaimBoundary);
    expect(assembled.notEvidenceFor).toEqual(assembledActorTurnReplayNotEvidenceFor);
  });

  it("emits planned then executed faculty traces without flattening plan into execution", () => {
    // facultyTraceEventsFromActorTurnRecords is unpublished; its planned-then-executed
    // ordering is observed through assembleActorTurnReplay's timeline and turns.
    const assembled = assembleActorTurnReplay(STATION, [sampleRecord()]);
    expect(assembled.timeline).toHaveLength(2);
    expect(assembled.timeline[0]?.eventType).toBe("actor.turn.planned");
    expect(assembled.timeline[1]?.eventType).toBe("actor.turn.executed");
    const turn = assembled.turns[0];
    expect(turn?.plan).toBeDefined();
    expect(turn?.plan).not.toBe(turn?.execution);
    expect(turn?.execution).toBeDefined();
    expect(turn?.plan.planId).toBe(PLAN_ID);
    expect(turn?.execution?.planId).toBe(PLAN_ID);
  });

  it("never projects private hidden-fact payloads into faculty JSON", () => {
    const plan = {
      ...samplePlan(),
      hiddenFacts: [HIDDEN],
      privateFacts: [HIDDEN],
    } as ActorTurnPlan & { hiddenFacts: string[]; privateFacts: string[] };
    const execution = {
      ...sampleExecution(),
      hiddenFactRefs: [HIDDEN],
      serverOnlyNotes: [HIDDEN],
    } as ActorTurnExecution & { hiddenFactRefs: string[]; serverOnlyNotes: string[] };
    const assembled = assembleActorTurnReplay(STATION, [
      sampleRecord({
        plan,
        execution,
      }),
    ]);
    const json = JSON.stringify(assembled);
    expect(json).not.toContain(HIDDEN);
    expect(json).not.toContain("hiddenFacts");
    expect(json).not.toContain("hiddenFactRefs");
    expect(json).not.toContain("privateFacts");
    expect(json).not.toContain("serverOnlyNotes");
    expect(assembled.turns[0]?.plan.spokenText).toBe("It feels tight when I breathe.");
    expect(assembled.turns[0]?.execution?.interruption.kind).toBe("truncated");
  });

  it("strips nested private keys while leaving public modality fields", () => {
    const stripped = stripPrivateHiddenFactPayload({
      voiceId: "mock-maya-johnson",
      hiddenFacts: [HIDDEN],
      nested: { providerId: "mock-model", confidentialNote: HIDDEN },
    }) as Record<string, unknown>;
    expect(stripped).toEqual({
      voiceId: "mock-maya-johnson",
      nested: { providerId: "mock-model" },
    });
  });

  it("orders interleaved actors with shared turnIndex and atSecond by actor, plan, then turn", () => {
    const child = sampleRecord();
    const parent = sampleRecord({
      identity: { stationRunId: STATION, planId: "plan_parent_001", turnId: "turn_parent_001" },
      plan: samplePlan({
        planId: "plan_parent_001",
        turnId: "turn_parent_001",
        actorId: "parent_aisha_johnson_v1",
        respondingActorId: "parent_aisha_johnson_v1",
      }),
      execution: sampleExecution({ planId: "plan_parent_001", turnId: "turn_parent_001" }),
      actorId: "parent_aisha_johnson_v1",
      respondingActorId: "parent_aisha_johnson_v1",
    });
    const assembled = assembleActorTurnReplay(STATION, [child, parent]);
    expect(assembled.turns.map((turn) => turn.plan.actorId)).toEqual([
      "parent_aisha_johnson_v1",
      "patient_maya_johnson_v1",
    ]);
    expect(assembled.timeline.filter((entry) => entry.kind === "plan").map((entry) => entry.planId)).toEqual([
      "plan_parent_001",
      PLAN_ID,
    ]);
  });
});
