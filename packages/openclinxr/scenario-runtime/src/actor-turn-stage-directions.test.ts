import {
  type ActorResponseRequest,
  type ActorResponseResult,
  createDefaultModelGateway,
  type ModelCapability,
  type ModelProviderAdapter,
} from "@openclinxr/model-gateway";
import { describe, expect, it } from "vitest";
import { createScenarioRuntimeWithPersistenceHooks } from "@openclinxr/scenario-runtime";

// stripStageDirections and generateActorResponseFromContext stay internal to actor-turn-generation.ts
// (only ScenarioRuntime.generateActorResponse calls them); stage-direction behaviour is reached
// through that published path with a custom adapter gateway.

class StageDirectionAdapter implements ModelProviderAdapter {
  readonly id = "stage-direction-model";
  readonly capabilities: ModelCapability[] = ["actor_response"];
  requests: ActorResponseRequest[] = [];
  replyText = "Of course. *raises right arm* (nods) Like this?";

  async health() {
    return { providerId: this.id, status: "ready" as const };
  }

  async generateActorResponse(request: ActorResponseRequest): Promise<ActorResponseResult> {
    this.requests.push(request);
    return {
      text: this.replyText,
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

async function startedRuntime(adapter: StageDirectionAdapter) {
  const runtime = createScenarioRuntimeWithPersistenceHooks({}, {
    modelGateway: createDefaultModelGateway({ routeId: "stage-directions-test-v1", adapters: [adapter] }),
  });
  const session = await runtime.startSession({ learnerId: "learner_stage_directions", consentAccepted: true });
  runtime.startEncounter(session.stationRunId, { atSecond: 60 });
  return { runtime, stationRunId: session.stationRunId };
}

describe("stripStageDirections (PHY12 fix 6)", () => {
  it("removes asterisk, parenthesis and bracket stage directions", async () => {
    const adapter = new StageDirectionAdapter();
    const { runtime, stationRunId } = await startedRuntime(adapter);
    const spoken = async (text: string, atSecond: number): Promise<string> => {
      adapter.replyText = text;
      const generated = await runtime.generateActorResponse(stationRunId, {
        actorId: "patient_robert_hayes_v1",
        learnerUtterance: "can you raise your right arm?",
        atSecond,
        traceContextTags: [],
      });
      return generated.response.text;
    };

    expect(await spoken("Sure, I can do that. *raises right arm*", 120)).toBe("Sure, I can do that.");
    expect(await spoken("(nods) Of course.", 121)).toBe("Of course.");
    expect(await spoken("Hello. [waves] How are you?", 122)).toBe("Hello. How are you?");
    expect(await spoken("Okay. (slowly raises her left arm, wincing)", 123)).toBe("Okay.");
    expect(await spoken("*raises right arm*", 124)).toBe("…");
  });

  it("CH5: removes breathing sounds and notes on the voice, which a breathless child's replies are full of", async () => {
    const adapter = new StageDirectionAdapter();
    const { runtime, stationRunId } = await startedRuntime(adapter);
    const spoken = async (text: string, atSecond: number): Promise<string> => {
      adapter.replyText = text;
      const generated = await runtime.generateActorResponse(stationRunId, {
        actorId: "patient_robert_hayes_v1",
        learnerUtterance: "can you raise your right arm?",
        atSecond,
        traceContextTags: [],
      });
      return generated.response.text;
    };

    expect(await spoken("It just feels tight. *wheeze* Like something's squeezing me.", 120)).toBe(
      "It just feels tight. Like something's squeezing me.",
    );
    expect(await spoken("*small voice, wheezing*...I can't breathe good.", 121)).toBe("...I can't breathe good.");
    expect(await spoken("(in a shaky voice) Is Mom here?", 122)).toBe("Is Mom here?");
    expect(await spoken("[breathless] It hurts.", 123)).toBe("It hurts.");
    expect(await spoken("*I nod, breathing fast* I can't get enough air.", 124)).toBe("I can't get enough air.");
    expect(await spoken("Okay. [sound of deep breath]", 125)).toBe("Okay.");
  });

  it("keeps what the person says in brackets or with emphasis", async () => {
    const adapter = new StageDirectionAdapter();
    const { runtime, stationRunId } = await startedRuntime(adapter);
    let atSecond = 120;
    const spoken = async (text: string): Promise<string> => {
      adapter.replyText = text;
      const generated = await runtime.generateActorResponse(stationRunId, {
        actorId: "patient_robert_hayes_v1",
        learnerUtterance: "can you raise your right arm?",
        atSecond: atSecond++,
        traceContextTags: [],
      });
      return generated.response.text;
    };

    expect(await spoken("My blue inhaler (I take it daily).")).toBe("My blue inhaler (I take it daily).");
    for (const [text, spokenText] of [
      ["I can't *breathe*.", "I can't breathe."],
      ["I can't *breathe*", "I can't breathe"],
      ["I get (short of breath)", "I get (short of breath)"],
      ["Okay *nods*", "Okay"],
      ["I wet my *pants*.", "I wet my pants."],
      ["They heard a *murmur* last year.", "They heard a murmur last year."],
      ["I get (short of breath) on stairs.", "I get (short of breath) on stairs."],
    ] as const) expect(await spoken(text)).toBe(spokenText);
    expect(await spoken("Yes *coughs* I'm fine.")).toBe("Yes I'm fine.");
    expect(await spoken("I lost my *voice* yesterday.")).toBe("I lost my voice yesterday.");
    expect(await spoken("My *small* inhaler ran out.")).toBe("My small inhaler ran out.");
    expect(await spoken("I live with my sister (Ann).")).toBe("I live with my sister (Ann).");
    expect(await spoken("Two tablets (about 500 mg) daily.")).toBe("Two tablets (about 500 mg) daily.");
    expect(await spoken("It is *really* bad.")).toBe("It is really bad.");
  });

  it("keeps arithmetic and ordinary punctuation untouched", async () => {
    const adapter = new StageDirectionAdapter();
    const { runtime, stationRunId } = await startedRuntime(adapter);
    const spoken = async (text: string, atSecond: number): Promise<string> => {
      adapter.replyText = text;
      const generated = await runtime.generateActorResponse(stationRunId, {
        actorId: "patient_robert_hayes_v1",
        learnerUtterance: "can you raise your right arm?",
        atSecond,
        traceContextTags: [],
      });
      return generated.response.text;
    };

    expect(await spoken("I took 2 * 500 mg", 120)).toBe("I took 2 * 500 mg");
    expect(await spoken("Take 2 tablets (500 mg) twice a day.", 121)).toBe("Take 2 tablets (500 mg) twice a day.");
  });
});

describe("generateActorResponseFromContext stage directions (PHY12 fix 6)", () => {
  it("no reply text, plan spoken text or trace payload carries a stage direction", async () => {
    const adapter = new StageDirectionAdapter();
    const { runtime, stationRunId } = await startedRuntime(adapter);
    const generated = await runtime.generateActorResponse(stationRunId, {
      actorId: "patient_robert_hayes_v1",
      learnerUtterance: "can you raise your right arm?",
      atSecond: 120,
      traceContextTags: [],
    });
    expect(generated.response.text).toBe("Of course. Like this?");
    expect(runtime.getFrozenActorTurnPlan(stationRunId, "patient_robert_hayes_v1")?.spokenText).toBe("Of course. Like this?");
    const generatedEvent = runtime.traceEvents(stationRunId).find((event) => event.eventType === "actor.response.generated");
    expect((generatedEvent?.payload as { text?: string } | undefined)?.text).toBe("Of course. Like this?");
  });

  it("threads movementRequested to the model request only when set", async () => {
    const adapter = new StageDirectionAdapter();
    const { runtime, stationRunId } = await startedRuntime(adapter);
    await runtime.generateActorResponse(stationRunId, {
      actorId: "patient_robert_hayes_v1",
      learnerUtterance: "can you raise your right arm?",
      atSecond: 120,
      traceContextTags: [],
      movementRequested: true,
    });
    expect(adapter.requests[0]?.movementRequested).toBe(true);
  });

  it("PHY11b: threads the movement label and cannot-do flag only when set", async () => {
    const adapter = new StageDirectionAdapter();
    const { runtime, stationRunId } = await startedRuntime(adapter);
    await runtime.generateActorResponse(stationRunId, {
      actorId: "patient_robert_hayes_v1",
      learnerUtterance: "can you raise your right arm?",
      atSecond: 120,
      traceContextTags: [],
      movementRequested: true,
      movementLabel: "point at the monitor",
      movementCannotDo: true,
    });
    expect(adapter.requests[0]?.movementLabel).toBe("point at the monitor");
    expect(adapter.requests[0]?.movementCannotDo).toBe(true);
    await runtime.generateActorResponse(stationRunId, {
      actorId: "patient_robert_hayes_v1",
      learnerUtterance: "can you raise your right arm?",
      atSecond: 121,
      traceContextTags: [],
    });
    expect(adapter.requests[1]?.movementLabel).toBeUndefined();
    expect(adapter.requests[1]?.movementCannotDo).toBeUndefined();
  });
});
