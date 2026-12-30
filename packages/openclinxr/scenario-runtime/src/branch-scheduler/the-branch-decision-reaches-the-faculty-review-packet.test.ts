import { InMemoryTraceLedger } from "@cellix/trace-ledger";
import { createEdChestPainPlaceholderManifests, InMemoryAssetRegistry } from "@openclinxr/asset-registry";
import {
  createDefaultModelGateway,
  LocalModelProviderAdapter,
  MockModelProviderAdapter,
} from "@openclinxr/model-gateway";
import { buildAssembledExamReviewPacket } from "@openclinxr/review-workflow";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import {
  createDefaultVoiceGateway,
  LocalVoiceProviderAdapter,
  MockVoiceProviderAdapter,
} from "@openclinxr/voice-gateway";
import { beforeEach, describe, expect, it } from "vitest";
import { ScenarioRuntime } from "@openclinxr/scenario-runtime";

import type { FrozenCaseSeed } from "@scenario-runtime-lib/branch-scheduler";

const POLICY = "branch-policy-v1";

function seed(stationRunId: string, scenarioId: string): FrozenCaseSeed {
  return {
    seedId: "case-seed-ed-chest-pain-v1",
    scenarioId,
    stationRunId,
    caseRevision: "rev-1",
    policyVersion: POLICY,
    initialBranchId: "stem",
    hiddenTruthFingerprint: "hidden-truth:acs-not-disclosed",
    transitions: [
      {
        transitionId: "t_acs_workup",
        fromBranchId: "stem",
        toBranchId: "acs_workup",
        priority: 1,
        predicates: [
          { predicateId: "p_ecg", kind: "tag_admitted", tag: "ecg_request" },
          { predicateId: "p_order", kind: "event_type_admitted", eventType: "learner.order" },
        ],
        environmentCue: {
          cueId: "monitor_on",
          kind: "environment",
          payload: { prop: "cardiac_monitor" },
        },
        actorCue: {
          cueId: "nurse_alert",
          kind: "actor",
          actorId: "nurse_maria_alvarez_v1",
          payload: { line: "I'll get the ECG." },
        },
        hiddenFromLearner: false,
      },
      {
        transitionId: "t_watchful",
        fromBranchId: "stem",
        toBranchId: "watchful_waiting",
        priority: 2,
        predicates: [{ predicateId: "p_reassurance", kind: "tag_admitted", tag: "reassurance_only" }],
        environmentCue: { cueId: "hold_room", kind: "environment", payload: { prop: "exam_room" } },
        actorCue: {
          cueId: "patient_wait",
          kind: "actor",
          actorId: "patient_robert_hayes_v1",
          payload: { line: "I'll wait." },
        },
        hiddenFromLearner: true,
      },
    ],
  };
}

describe("the branch decision reaches the faculty review packet", () => {
  beforeEach(() => {
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
  });

  it("runs the real runtime, seals its trace events into the assembled packet, and carries the branch replay", async () => {
    const assetRegistry = new InMemoryAssetRegistry();
    for (const manifest of createEdChestPainPlaceholderManifests()) {
      assetRegistry.upsert(manifest);
    }
    const runtime = new ScenarioRuntime({
      scenario: edChestPainScenario,
      ledger: new InMemoryTraceLedger(),
      assetRegistry,
      modelGateway: createDefaultModelGateway({
        routeId: "actor-dialogue-offline-v1",
        adapters: [
          new MockModelProviderAdapter(),
          new LocalModelProviderAdapter({ providerId: "local-model" }),
        ],
      }),
      voiceGateway: createDefaultVoiceGateway({
        routeId: "voice-offline-v1",
        adapters: [new MockVoiceProviderAdapter(), new LocalVoiceProviderAdapter({ providerId: "local-voice" })],
      }),
      branchScheduling: {
        policyVersion: POLICY,
        seedForSession: ({ stationRunId, scenarioId }) => seed(stationRunId, scenarioId),
      },
    });

    const session = await runtime.startSession({ learnerId: "learner_001", consentAccepted: true });
    runtime.startEncounter(session.stationRunId, { atSecond: 60 });
    runtime.appendLearnerEvent(session.stationRunId, {
      eventType: "learner.order",
      atSecond: 480,
      tag: "ecg_request",
      actorId: "nurse_maria_alvarez_v1",
    });

    const packet = buildAssembledExamReviewPacket({
      examRunId: "exam_branch_runtime_001",
      stations: [
        {
          stationRunId: session.stationRunId,
          scenarioId: edChestPainScenario.scenarioId,
          stationOrder: 1,
          requiredTraceTags: [],
          traceEvents: runtime.traceEvents(session.stationRunId),
          phaseTransitions: [],
          facultyScoreDraft: { reviewerId: "faculty_001", status: "draft", comments: "" },
        },
      ],
    });

    const branchReplays = packet.stations[0]?.branchReplays;
    expect(branchReplays).toHaveLength(1);
    expect(branchReplays?.[0]).toMatchObject({
      stationRunId: session.stationRunId,
      scenarioId: edChestPainScenario.scenarioId,
      fromBranchId: "stem",
      toBranchId: "acs_workup",
      selectedTransitionId: "t_acs_workup",
      atSecond: 480,
      sequence: 3,
      eventType: "learner.order",
      tag: "ecg_request",
      withheldAlternatives: [
        {
          transitionId: "t_watchful",
          toBranchId: "watchful_waiting",
          hiddenFromLearner: true,
          matched: false,
          reason: "predicates_unsatisfied",
        },
      ],
    });
    expect(branchReplays?.[0]?.actorCue.payload["line"]).toBe("I'll get the ECG.");
  });
});
