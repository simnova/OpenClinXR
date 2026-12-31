import { describe, expect, it } from "vitest";
import type { ActorTurnExecution, ActorTurnPlan } from "@openclinxr/shared-schemas";
import { buildReviewPacket } from "@openclinxr/review-workflow";

/**
 * OBSERVABLE: faculty replay flattened actor turns into one timeline summary.
 * Direction 2026-09-02: replay evaluates ActorTurnPlan + ActorTurnExecution;
 * faculty sees dropped-tag log + tag-free captions from spokenText.
 *
 * known-good: review-packet.test.ts:67 — voice.audio.generated without a plan
 * still summarizes as voice audio generated (durable ref unavailable).
 *
 * Diagnosis header IMMUTABLE. Flip assertions; append ## FIXED below.
 *
 * ## FIXED (DVA-9)
 * buildReviewPacket emits actorTurnReplays with distinct plan vs execution,
 * a dropped-tag log, and captions from tag-free spokenText.
 */

const PLAN_ID = "plan_maya_wob_001";
const TURN_ID = "turn_maya_wob_001";

function samplePlan(overrides: Partial<ActorTurnPlan> = {}): ActorTurnPlan {
  return {
    planId: PLAN_ID,
    planVersion: 1,
    turnId: TURN_ID,
    stationRunId: "run_peds",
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

describe("review packet distinguishes plan from execution", () => {
  const timelineOf = (traceEvents: Parameters<typeof buildReviewPacket>[0]["traceEvents"]) =>
    buildReviewPacket({
      scenarioId: "ed_chest_pain_priority_v1",
      stationRunId: "run_001",
      requiredTraceTags: [],
      facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
      traceEvents,
    }).timeline;

  it("orders timeline ties by type, source, actor and tag in code unit order across shuffles", () => {
    const tie = { atSecond: 3, eventType: "b", source: "b", actorId: "b", tag: "b" };
    const events = [
      { ...tie, eventType: "Z", source: "c" },
      { ...tie, eventType: "a", source: "Z", actorId: "c" },
      { ...tie, eventType: "a", source: "a", actorId: "Z", tag: "c" },
      { ...tie, eventType: "a", source: "a", actorId: "a", tag: "Z" },
      { ...tie, eventType: "a", source: "a", actorId: "a", tag: "a" },
    ];
    const key = (row: { eventType: string; source: string; actorId?: string; tag?: string }) =>
      [row.eventType, row.source, row.actorId, row.tag].join();
    for (let seed = 0; seed < 16; seed++) {
      expect(timelineOf(seededShuffle(events, seed)).map(key)).toEqual(events.map(key));
    }
  });

  it("keeps events that tie on everything in the order they happened", () => {
    const touch = { atSecond: 3, eventType: "clinical.touch.start", actorId: "patient" };
    const rows = timelineOf([
      { ...touch, payload: { eventId: "e_9", region: "wrist" } },
      { ...touch, payload: { eventId: "e_10", region: "ankle" } },
    ]);
    expect(rows.map((row) => row.summary)).toEqual([
      expect.stringContaining("at wrist"),
      expect.stringContaining("at ankle"),
    ]);
  });

  it("orders tied plans by actor, plan and turn IDs in code unit order across shuffles", () => {
    const plans = [
      samplePlan({ actorId: "Z", planId: "Z", turnId: "Z" }),
      samplePlan({ actorId: "Z", planId: "Z", turnId: "b" }),
      samplePlan({ actorId: "Z", planId: "a", turnId: "a" }),
      samplePlan({ actorId: "a", planId: "A", turnId: "c" }),
      samplePlan({ turnIndex: 1, actorId: "A" }),
    ];
    for (let seed = 0; seed < 16; seed++) {
      const packet = buildReviewPacket({
        scenarioId: "peds_asthma_parent_anxiety_v1",
        stationRunId: "run_peds",
        requiredTraceTags: [],
        facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
        traceEvents: seededShuffle(plans, seed).map((actorTurnPlan) => ({
          atSecond: 20, eventType: "actor.turn.planned", payload: { actorTurnPlan },
        })),
      });
      expect(packet.actorTurnReplays.map((replay) => replay.turnId)).toEqual(["Z", "b", "a", "c", TURN_ID]);
    }
  });

  it("(0) COUNTERWEIGHT: voice.audio.generated without execution keeps the known-good summary", () => {
    const packet = buildReviewPacket({
      scenarioId: "ed_chest_pain_priority_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 6,
          eventType: "voice.audio.generated",
          source: "voice-gateway",
          actorId: "patient_robert_hayes_v1",
          atSecond: 161,
          payload: {
            voiceId: "mock-robert-hayes",
            audioFormat: "audio/mock",
            visemeCue: "neutral-pain",
          },
        },
      ],
      stationRunId: "run_001",
      facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "Known-good voice summary." },
    });

    expect(packet.timeline[0]?.summary).toBe(
      "patient_robert_hayes_v1 voice audio generated; durable event reference unavailable",
    );
    expect(packet.actorTurnReplays).toEqual([]);
  });

  it("(1) faculty replay keeps ActorTurnPlan distinct from ActorTurnExecution", () => {
    const plan = samplePlan();
    const execution = sampleExecution();
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: ["work_of_breathing_assessment"],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "patient_maya_johnson_v1",
          tag: "work_of_breathing_assessment",
          atSecond: 20,
          payload: { actorTurnPlan: plan },
        },
        {
          sequence: 1,
          eventType: "actor.turn.executed",
          source: "voice-gateway",
          actorId: "patient_maya_johnson_v1",
          tag: "work_of_breathing_assessment",
          atSecond: 22,
          payload: { actorTurnExecution: execution },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Replay plan vs execution." },
    });

    expect(packet.actorTurnReplays).toHaveLength(1);
    const replay = packet.actorTurnReplays[0];
    expect(replay?.plan).toBeDefined();
    expect(replay?.execution).toBeDefined();
    expect(replay?.plan).not.toBe(replay?.execution);
    expect(replay?.plan.spokenText).toBe("It feels tight when I breathe.");
    expect(replay?.execution?.interruption.kind).toBe("truncated");
    expect(replay?.plan.spokenText).not.toContain("truncated");
  });

  it("(2) captions come from tag-free spokenText, never spokenTextForTts", () => {
    const plan = samplePlan();
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.response.generated",
          source: "model-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: {
            responseKind: "actor_reply",
            provenance: { providerId: "mock-model", guardrail: { status: "pass" } },
            actorTurnPlan: plan,
          },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Tag-free captions." },
    });

    const replay = packet.actorTurnReplays[0];
    expect(replay?.caption).toBe("It feels tight when I breathe.");
    expect(replay?.caption).not.toContain("<soft>");
    expect(replay?.caption).not.toContain("[breath]");
    expect(replay?.caption).not.toBe(plan.spokenTextForTts);
    expect(packet.timeline[0]?.summary).toContain("caption It feels tight when I breathe.");
    expect(packet.timeline[0]?.summary).not.toContain("<soft>");
    expect(packet.timeline[0]?.summary).not.toContain("[breath]");
    expect(packet.timeline[0]?.summary).not.toContain(plan.spokenTextForTts);
  });

  it("(3) dropped-tag log unions plan and execution drops and stays off the caption", () => {
    const plan = samplePlan();
    const execution = sampleExecution();
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: plan },
        },
        {
          sequence: 1,
          eventType: "voice.audio.generated",
          source: "voice-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 22,
          payload: { actorTurnExecution: execution },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Dropped-tag log." },
    });

    const replay = packet.actorTurnReplays[0];
    expect(replay?.droppedTagLog).toEqual(["[cry]", "[breath]"]);
    expect(replay?.caption).not.toContain("[cry]");
    expect(replay?.caption).not.toContain("[breath]");
    expect(packet.timeline[0]?.summary).toContain("dropped-tag log [cry]");
    expect(packet.timeline[1]?.summary).toContain("ActorTurnExecution");
    expect(packet.timeline[1]?.summary).toContain("dropped-tag log [breath]");
    expect(packet.timeline[1]?.summary).toContain("interruption truncated");
  });

  it("(4) missing signed prosody artifact flags prosody neutralized without mutating the plan", () => {
    const plan = samplePlan();
    const execution = sampleExecution({ interruption: { kind: "none" }, droppedProsodyTags: [] });
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: plan },
        },
        {
          sequence: 1,
          eventType: "actor.turn.executed",
          source: "voice-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 22,
          payload: {
            actorTurnExecution: execution,
            prosodyReviewArtifact: { status: "missing" },
          },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Prosody neutralized." },
    });

    const replay = packet.actorTurnReplays[0];
    expect(replay?.prosodyNeutralized).toBe(true);
    expect(replay?.plan.prosody.wrapTags).toEqual(["<soft>"]);
    expect(packet.timeline[1]?.summary).toContain("prosody neutralized");
  });

  it("(5) a plan whose dialogueEmotionTo is pain is unrepresentable on faculty replay", () => {
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: {
            actorTurnPlan: {
              ...samplePlan(),
              dialogueEmotionTo: "pain" as ActorTurnPlan["dialogueEmotionTo"],
            },
          },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Reject dialogue pain." },
    });

    expect(packet.actorTurnReplays).toEqual([]);
    expect(packet.timeline[0]?.summary).not.toContain("ActorTurnPlan");
  });

  it("(6) reply facts on the turn event reach the replay; old events without them still read", () => {
    const plan = samplePlan();
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.response.generated",
          source: "model-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: plan, replyMs: 1800, replyFailure: "timeout" },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Reply facts." },
    });

    expect(packet.actorTurnReplays).toHaveLength(1);
    expect(packet.actorTurnReplays[0]?.replyMs).toBe(1800);
    expect(packet.actorTurnReplays[0]?.replyFailure).toBe("timeout");

    const oldPacket = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.response.generated",
          source: "model-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: plan },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Old record." },
    });
    expect(oldPacket.actorTurnReplays).toHaveLength(1);
    expect(oldPacket.actorTurnReplays[0]).not.toHaveProperty("replyMs");
    expect(oldPacket.actorTurnReplays[0]).not.toHaveProperty("replyFailure");
  });

  it("(7) invalid reply facts are dropped, never provider error text", () => {
    const secret = "provider exploded with prompt text";
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.response.generated",
          source: "model-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: samplePlan(), replyMs: -5, replyFailure: secret },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Invalid facts." },
    });

    expect(packet.actorTurnReplays).toHaveLength(1);
    expect(packet.actorTurnReplays[0]).not.toHaveProperty("replyMs");
    expect(packet.actorTurnReplays[0]).not.toHaveProperty("replyFailure");
    expect(JSON.stringify(packet.actorTurnReplays)).not.toContain(secret);
  });

  it("(8) hidden-fact keys injected into plan or execution never reach the faculty replay", () => {
    const hidden = "HIDDEN_DIAGNOSIS_MODERATE_PERSISTENT_ASTHMA";
    const plan = {
      ...samplePlan(),
      hiddenFacts: [hidden],
      privateFacts: [hidden],
    } as ActorTurnPlan & { hiddenFacts: string[]; privateFacts: string[] };
    const execution = {
      ...sampleExecution(),
      hiddenFactRefs: [hidden],
      serverOnlyNotes: [hidden],
    } as ActorTurnExecution & { hiddenFactRefs: string[]; serverOnlyNotes: string[] };
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: plan },
        },
        {
          sequence: 1,
          eventType: "actor.turn.executed",
          source: "voice-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 22,
          payload: { actorTurnExecution: execution },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Hidden keys." },
    });

    const json = JSON.stringify(packet.actorTurnReplays);
    expect(json).not.toContain(hidden);
    expect(json).not.toContain("hiddenFacts");
    expect(json).not.toContain("hiddenFactRefs");
    expect(json).not.toContain("privateFacts");
    expect(json).not.toContain("serverOnlyNotes");
    expect(packet.actorTurnReplays[0]?.plan.spokenText).toBe("It feels tight when I breathe.");
    expect(packet.actorTurnReplays[0]?.execution?.interruption.kind).toBe("truncated");
  });

  it("(9) planned, generated and executed events for one turn yield one replay record", () => {
    const plan = samplePlan();
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: plan },
        },
        {
          sequence: 1,
          eventType: "actor.response.generated",
          source: "model-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 21,
          payload: { actorTurnPlan: plan, replyMs: 900 },
        },
        {
          sequence: 2,
          eventType: "actor.turn.executed",
          source: "voice-gateway",
          actorId: "patient_maya_johnson_v1",
          atSecond: 22,
          payload: { actorTurnExecution: sampleExecution() },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "One record." },
    });

    expect(packet.actorTurnReplays).toHaveLength(1);
    expect(packet.actorTurnReplays[0]?.replyMs).toBe(900);
    expect(packet.actorTurnReplays[0]?.execution).not.toBeNull();
  });

  it("(10) interleaved actors sharing a turn index order by actor, then plan, then turn", () => {
    const child = samplePlan();
    const parent = samplePlan({
      planId: "plan_parent_001",
      turnId: "turn_parent_001",
      actorId: "parent_aisha_johnson_v1",
      respondingActorId: "parent_aisha_johnson_v1",
    });
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 1,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "parent_aisha_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: parent },
        },
        {
          sequence: 0,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: child },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Ordering." },
    });

    expect(packet.actorTurnReplays.map((replay) => replay.plan.actorId)).toEqual([
      "parent_aisha_johnson_v1",
      "patient_maya_johnson_v1",
    ]);
    expect(packet.actorTurnReplays.map((replay) => replay.planId)).toEqual(["plan_parent_001", PLAN_ID]);
  });

  it("(11) the replay keeps the plan claim scope and not-evidence limits", () => {
    const packet = buildReviewPacket({
      scenarioId: "peds_asthma_parent_anxiety_v1",
      requiredTraceTags: [],
      traceEvents: [
        {
          sequence: 0,
          eventType: "actor.turn.planned",
          source: "conversation-policy",
          actorId: "patient_maya_johnson_v1",
          atSecond: 20,
          payload: { actorTurnPlan: samplePlan() },
        },
      ],
      stationRunId: "run_peds",
      facultyScoreDraft: { reviewerId: "faculty_peds", status: "draft", comments: "Claim limits." },
    });

    expect(packet.actorTurnReplays[0]?.claimScope).toBe("simulated_actor_behavior");
    expect(packet.actorTurnReplays[0]?.notEvidenceFor).toEqual([
      "clinical_affect_inference",
      "empathy_score",
      "licensure",
    ]);
  });
});

/** mulberry32: a tiny deterministic PRNG, so the shuffle clause never touches Math.random. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates over a copy, driven only by the seeded PRNG above. */
function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const shuffled = [...items];
  const random = seededRandom(seed);
  for (let lastUnshuffled = shuffled.length - 1; lastUnshuffled > 0; lastUnshuffled -= 1) {
    const pick = Math.floor(random() * (lastUnshuffled + 1));
    const picked = shuffled[pick];
    const tail = shuffled[lastUnshuffled];
    if (picked === undefined || tail === undefined) {
      throw new Error("seededShuffle walked out of range");
    }
    shuffled[pick] = tail;
    shuffled[lastUnshuffled] = picked;
  }
  return shuffled;
}
