import { describe, expect, it } from "vitest";
import { buildActorResponseProviderPromptInput } from "./actor-prompt.js";
import type { ActorResponseRequest } from "./index.js";

describe("the clinical block stays out of actor prompts (U6 secrecy)", () => {
  it("the provider prompt built from a request carries no clinical content even if a caller taints the request", () => {
    const request = {
      stationRunId: "run_001",
      scenarioId: "breathlessness_case_v1",
      scenarioVersion: 1,
      actorId: "patient_v1",
      actorDisplayName: "James Okafor",
      actorRole: "patient",
      conversationTurn: 1,
      learnerUtterance: "Tell me about your breathing.",
      visibleFacts: ["I cannot get my breath."],
      hiddenFacts: [],
      retrievedMemoryIds: [],
      traceContextTags: [],
      clinicalState: { completedTraceTags: [], openOrders: [] },
      policy: {
        requestPolicyId: "policy_1",
        promptTemplateId: "template_1",
        safetyPolicyVersion: "safety_1",
      },
      // A tainted extra a spreading caller might attach; the prompt builder enumerates fields.
      clinical: {
        history: ["CANARY-U6-HISTORY-11"],
        medications: ["CANARY-U6-MEDS-22"],
        allergies: ["CANARY-U6-ALLERGIES-33"],
        initialVitals: { heartRateBpm: 247 },
        examination: ["CANARY-U6-EXAM-44"],
        investigations: ["CANARY-U6-TESTS-55"],
      },
    } as unknown as ActorResponseRequest;

    const prompt = buildActorResponseProviderPromptInput(request);
    const serialized = JSON.stringify(prompt);
    expect(serialized).not.toContain("CANARY-U6");
    expect(serialized).not.toContain("247");
    expect(serialized).not.toContain('"clinical":{');
    expect(prompt.visibleFacts).toEqual(["I cannot get my breath."]);
  });
});
