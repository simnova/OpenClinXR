import { InMemoryTraceLedger } from "@cellix/trace-ledger";
import { createEdChestPainPlaceholderManifests, InMemoryAssetRegistry } from "@openclinxr/asset-registry";
import {
  createDefaultModelGateway,
  MockModelProviderAdapter,
  type ActorResponseRequest,
  type ModelProviderAdapter,
} from "@openclinxr/model-gateway";
import type { Scenario } from "@openclinxr/shared-schemas";
import { createDefaultVoiceGateway, MockVoiceProviderAdapter } from "@openclinxr/voice-gateway";
import { describe, expect, it } from "vitest";
import { ScenarioRuntime } from "@openclinxr/scenario-runtime";

const MARKERS = [
  "CANARY-U6-HISTORY-11",
  "CANARY-U6-MEDS-22",
  "CANARY-U6-ALLERGIES-33",
  "CANARY-U6-EXAM-44",
  "CANARY-U6-TESTS-55",
];

const scenario: Scenario = {
  scenarioId: "clinical_secrecy_runtime_v1",
  version: 1,
  title: "Breathlessness secrecy case",
  status: "draft",
  review: { clinical: "draft", psychometric: "draft", legal: "draft", simulationQa: "draft" },
  clinicalObjectives: ["Assess breathlessness"],
  actors: [
    {
      actorId: "patient_v1",
      role: "patient",
      displayName: "James Okafor",
      demeanor: "breathless",
      openingUtterance: "I cannot get my breath.",
      hiddenFacts: ["Used his blue inhaler twice last night"],
    },
  ],
  requiredTraceTags: [],
  eventSchedule: [],
  reviewRubric: [],
  governance: {
    scoreUseLabel: "formative_local_only",
    syntheticCaseDisclosure: "Synthetic training case.",
    validationStage: "stage_0_synthetic_draft",
    validationLimitations: ["No validity evidence."],
    requiredReviewerRoles: ["clinician"],
    sourceIds: ["src-test"],
    safetyCriticalTraceTags: [],
    hiddenFactPolicy: { learnerView: "redact_hidden_facts", disclosureRequiresTrigger: true },
  },
  clinical: {
    history: [MARKERS[0] as string],
    medications: [MARKERS[1] as string],
    allergies: [MARKERS[2] as string],
    initialVitals: { systolicMmHg: 241, heartRateBpm: 247, temperatureC: 41.7 },
    examination: [MARKERS[3] as string],
    investigations: [MARKERS[4] as string],
  },
};

describe("the clinical block stays out of dialogue prompts and trace (U6 secrecy)", () => {
  it("the model request and the trace events carry no clinical marker", async () => {
    const captured: ActorResponseRequest[] = [];
    const mock = new MockModelProviderAdapter();
    const capturing: ModelProviderAdapter = {
      id: mock.id,
      capabilities: mock.capabilities,
      health: async () => ({ providerId: mock.id, status: "ready" as const }),
      generateActorResponse: async (input) => {
        captured.push(input);
        return mock.generateActorResponse(input);
      },
    };
    const assetRegistry = new InMemoryAssetRegistry();
    for (const manifest of createEdChestPainPlaceholderManifests()) {
      assetRegistry.upsert(manifest);
    }
    const runtime = new ScenarioRuntime({
      scenario,
      ledger: new InMemoryTraceLedger(),
      assetRegistry,
      modelGateway: createDefaultModelGateway({ routeId: "capture-v1", adapters: [capturing] }),
      voiceGateway: createDefaultVoiceGateway({
        routeId: "voice-offline-v1",
        adapters: [new MockVoiceProviderAdapter()],
      }),
    });

    const session = await runtime.startSession({ learnerId: "learner_001", consentAccepted: true });
    runtime.startEncounter(session.stationRunId, { atSecond: 0 });
    await runtime.generateActorResponse(session.stationRunId, {
      actorId: "patient_v1",
      learnerUtterance: "Tell me about your breathing.",
      atSecond: 5,
    });

    expect(captured).toHaveLength(1);
    const requestJson = JSON.stringify(captured[0]);
    const traceJson = JSON.stringify(runtime.traceEvents(session.stationRunId));
    for (const marker of MARKERS) {
      expect(requestJson).not.toContain(marker);
      expect(traceJson).not.toContain(marker);
    }
    expect(requestJson).not.toContain("247");
    expect(traceJson).not.toContain("247");
    expect(requestJson).not.toContain("41.7");
    // The ordinary dialogue path still works.
    expect(captured[0]?.hiddenFacts).toEqual([]);
  });
});
