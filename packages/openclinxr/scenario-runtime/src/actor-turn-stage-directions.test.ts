import {
  type EmotionEventKind,
  EmotionEngine,
  createDefaultConversationPolicy,
} from "@openclinxr/conversation-policy";
import { createStationRun } from "@openclinxr/domain";
import {
  type ActorResponseRequest,
  type ActorResponseResult,
  createDefaultModelGateway,
  type ModelCapability,
  type ModelProviderAdapter,
} from "@openclinxr/model-gateway";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { createMultiActorClinicalSession } from "@openclinxr/session-state";
import type { TraceEvent } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";
import {
  type ActorTurnGenerationHost,
  generateActorResponseFromContext,
  stripStageDirections,
} from "./actor-turn-generation.js";
import { resolveCaseEmotionPolicy } from "./emotion-policy.js";
import type { GenerateActorResponseFromContextInput, SessionRecord } from "./runtime-types.js";
import { traceEvent } from "./trace.js";

describe("stripStageDirections (PHY12 fix 6)", () => {
  it("removes asterisk, parenthesis and bracket stage directions", () => {
    expect(stripStageDirections("Sure, I can do that. *raises right arm*")).toBe("Sure, I can do that.");
    expect(stripStageDirections("(nods) Of course.")).toBe("Of course.");
    expect(stripStageDirections("Hello. [waves] How are you?")).toBe("Hello. How are you?");
    expect(stripStageDirections("Okay. (slowly raises her left arm, wincing)")).toBe("Okay.");
    expect(stripStageDirections("*raises right arm*")).toBe("…");
  });

  it("CH5: removes breathing sounds and notes on the voice, which a breathless child's replies are full of", () => {
    expect(stripStageDirections("It just feels tight. *wheeze* Like something's squeezing me.")).toBe(
      "It just feels tight. Like something's squeezing me.",
    );
    expect(stripStageDirections("*small voice, wheezing*...I can't breathe good.")).toBe("...I can't breathe good.");
    expect(stripStageDirections("(in a shaky voice) Is Mom here?")).toBe("Is Mom here?");
    expect(stripStageDirections("[breathless] It hurts.")).toBe("It hurts.");
    expect(stripStageDirections("*I nod, breathing fast* I can't get enough air.")).toBe("I can't get enough air.");
    expect(stripStageDirections("Okay. [sound of deep breath]")).toBe("Okay.");
  });

  it("keeps what the person says in brackets or with emphasis", () => {
    expect(stripStageDirections("My blue inhaler (I take it daily).")).toBe("My blue inhaler (I take it daily).");
    for (const [text, spoken] of [
      ["I can't *breathe*.", "I can't breathe."],
      ["I can't *breathe*", "I can't breathe"],
      ["I get (short of breath)", "I get (short of breath)"],
      ["Okay *nods*", "Okay"],
      ["I wet my *pants*.", "I wet my pants."],
      ["They heard a *murmur* last year.", "They heard a murmur last year."],
      ["I get (short of breath) on stairs.", "I get (short of breath) on stairs."],
    ] as const) expect(stripStageDirections(text)).toBe(spoken);
    expect(stripStageDirections("Yes *coughs* I'm fine.")).toBe("Yes I'm fine.");
    expect(stripStageDirections("I lost my *voice* yesterday.")).toBe("I lost my voice yesterday.");
    expect(stripStageDirections("My *small* inhaler ran out.")).toBe("My small inhaler ran out.");
    expect(stripStageDirections("I live with my sister (Ann).")).toBe("I live with my sister (Ann).");
    expect(stripStageDirections("Two tablets (about 500 mg) daily.")).toBe("Two tablets (about 500 mg) daily.");
    expect(stripStageDirections("It is *really* bad.")).toBe("It is really bad.");
  });

  it("keeps arithmetic and ordinary punctuation untouched", () => {
    expect(stripStageDirections("I took 2 * 500 mg")).toBe("I took 2 * 500 mg");
    expect(stripStageDirections("Take 2 tablets (500 mg) twice a day.")).toBe("Take 2 tablets (500 mg) twice a day.");
  });
});

class StageDirectionAdapter implements ModelProviderAdapter {
  readonly id = "stage-direction-model";
  readonly capabilities: ModelCapability[] = ["actor_response"];
  requests: ActorResponseRequest[] = [];

  async health() {
    return { providerId: this.id, status: "ready" as const };
  }

  async generateActorResponse(request: ActorResponseRequest): Promise<ActorResponseResult> {
    this.requests.push(request);
    return {
      text: "Of course. *raises right arm* (nods) Like this?",
      responseKind: "spoken_actor_response",
      traceTags: [...request.traceContextTags],
      provenance: {
        requestId: request.requestId ?? `stage:${request.stationRunId}`,
        providerId: this.id,
        modelId: "stage-model",
        modelVersion: "test",
        modelRuntimeName: "stage-test-runtime",
        requestPolicyId: request.policy.requestPolicyId,
        promptTemplateId: request.policy.promptTemplateId,
        scenarioId: request.scenarioId,
        scenarioVersion: request.scenarioVersion,
        actorId: request.actorId,
        actorCardVersion: "fixture-v1",
        retrievedMemoryIds: [...request.retrievedMemoryIds],
        safetyPolicyVersion: request.policy.safetyPolicyVersion,
        latencyMs: 0,
        tokenUsage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        costEstimateUsd: 0,
        safetyStatus: "pass",
        guardrail: { status: "pass", reason: "test" },
      },
    };
  }
}

function harness(adapter: ModelProviderAdapter): { host: ActorTurnGenerationHost; session: SessionRecord; traces: TraceEvent[] } {
  const scenario = edChestPainScenario;
  const run = createStationRun(scenario.scenarioId, "learner_stage_directions");
  const policy = createDefaultConversationPolicy();
  const spec = policy.buildHistoryTakingCoverageSpec(scenario);
  const emotionPolicy = resolveCaseEmotionPolicy(scenario);
  const traces: TraceEvent[] = [];
  const session: SessionRecord = {
    run,
    emittedScheduledEventIds: new Set<string>(),
    requirementObservations: new Map(),
    scheduledEffectAttempts: new Map(),
    multiActorSession: createMultiActorClinicalSession({ scenario, stationRunId: run.stationRunId }),
    nextSequence: 0,
    actorTurnInProgress: null,
    historyTakingCoverageSpec: spec,
    historyTakingCoverage: policy.initialHistoryTakingCoverageState(spec),
    lastSpeakerActorId: null,
    emotionEngines: new Map(scenario.actors.map((actor) => [actor.actorId, new EmotionEngine(emotionPolicy.baseline)])),
    emotionPolicy,
    frozenActorTurnPlans: new Map(),
  };
  const host: ActorTurnGenerationHost = {
    scenario,
    modelGateway: createDefaultModelGateway({ routeId: "stage-directions-test-v1", adapters: [adapter] }),
    appendTrace: (target, eventInput) => {
      const event = traceEvent({
        stationRunId: target.run.stationRunId,
        sequence: target.nextSequence,
        eventType: eventInput.eventType,
        atSecond: eventInput.atSecond,
        source: eventInput.source,
        ...(eventInput.actorId ? { actorId: eventInput.actorId } : {}),
        ...(eventInput.tag ? { tag: eventInput.tag } : {}),
        ...(eventInput.payload ? { payload: eventInput.payload } : {}),
      });
      traces.push(event);
      target.nextSequence += 1;
      return event;
    },
    applyEmotionEvent: (_stationRunId, actorId, kind: EmotionEventKind, opts) => {
      const engine = session.emotionEngines.get(actorId);
      if (!engine) throw new Error(`No emotion engine for actor: ${actorId}`);
      return engine.transition({ kind }, session.emotionPolicy, opts?.turnIndex);
    },
    applyHistoryTakingCoverageUpdate: (target) => target.historyTakingCoverage,
  };
  return { host, session, traces };
}

function input(overrides: Partial<GenerateActorResponseFromContextInput> = {}): GenerateActorResponseFromContextInput {
  return {
    actorId: "patient_robert_hayes_v1",
    learnerUtterance: "can you raise your right arm?",
    atSecond: 120,
    conversationTurn: 1,
    traceContextTags: [],
    actorContext: {
      actorId: "patient_robert_hayes_v1",
      actorRole: "patient",
      displayName: "Robert Hayes",
      conversationTurn: 1,
      visibleMemory: { facts: ["Chest pressure."], emotionalState: "anxious", relationshipToLearner: "examinee" },
      privateMemory: { factRefs: [], factsForServerModelOnly: [] },
      clinicalState: { completedTraceTags: [], openOrders: [] },
      spatialState: {
        actorId: "patient_robert_hayes_v1",
        position: { x: 0, y: 0, z: 0 },
        rotationYRadians: 0,
        interactionState: "idle",
        lastUpdatedAtSecond: 0,
      },
      retrievedMemoryIds: [],
    },
    ...overrides,
  };
}

describe("generateActorResponseFromContext stage directions (PHY12 fix 6)", () => {
  it("no reply text, plan spoken text or trace payload carries a stage direction", async () => {
    const adapter = new StageDirectionAdapter();
    const { host, session, traces } = harness(adapter);
    const generated = await generateActorResponseFromContext(host, session, input());
    expect(generated.response.text).toBe("Of course. Like this?");
    expect(generated.actorTurnPlan.spokenText).toBe("Of course. Like this?");
    const generatedEvent = traces.find((event) => event.eventType === "actor.response.generated");
    expect((generatedEvent?.payload as { text?: string } | undefined)?.text).toBe("Of course. Like this?");
  });

  it("threads movementRequested to the model request only when set", async () => {
    const adapter = new StageDirectionAdapter();
    const { host, session } = harness(adapter);
    await generateActorResponseFromContext(host, session, input({ movementRequested: true }));
    expect(adapter.requests[0]?.movementRequested).toBe(true);
  });

  it("PHY11b: threads the movement label and cannot-do flag only when set", async () => {
    const adapter = new StageDirectionAdapter();
    const { host, session } = harness(adapter);
    await generateActorResponseFromContext(
      host,
      session,
      input({ movementRequested: true, movementLabel: "point at the monitor", movementCannotDo: true }),
    );
    expect(adapter.requests[0]?.movementLabel).toBe("point at the monitor");
    expect(adapter.requests[0]?.movementCannotDo).toBe(true);
    const plain = new StageDirectionAdapter();
    const second = harness(plain);
    await generateActorResponseFromContext(second.host, second.session, input());
    expect(plain.requests[0]?.movementLabel).toBeUndefined();
    expect(plain.requests[0]?.movementCannotDo).toBeUndefined();
  });
});
