import { scenarioDialogueSeedBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import { beforeEach, describe, expect, it } from "vitest";
import { runEdChestPainSimulation } from "@test-harness-lib/station-simulation";

describe("ED chest pain deterministic simulation", () => {
  beforeEach(() => {
    // The default runtime factory composes live rungs from ambient env; this test pins
    // the offline deterministic simulation, so clear the keys before the runtime is built.
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
  });

  it("runs from fixture to review packet without cloud services", async () => {
    const result = await runEdChestPainSimulation();

    expect(result.stationRunId).toContain("ed_chest_pain_priority_v1");
    expect(result.eventCount).toBeGreaterThanOrEqual(9);
    expect(result.actorResponseCount).toBe(3);
    expect(result.routedActorResponseCount).toBe(1);
    expect(result.clinicalActionEventCount).toBe(1);
    expect(result.voiceAudioEventCount).toBe(1);
    expect(result.reviewPacket.missingRequiredTraceTags).toEqual([]);
    expect(result.reviewPacket.traceQuality.modelGeneratedEventCount).toBe(3);
    expect(result.reviewPacket.traceQuality.blockedGuardrailCount).toBe(1);
    expect(result.reviewPacket.timeline).toContainEqual(expect.objectContaining({
      eventType: "clinical.action.recorded",
      actorId: "nurse_maria_alvarez_v1",
      tag: "ecg_request",
      source: "session-state",
    }));
    expect(result.reviewPacket.timeline).toContainEqual(expect.objectContaining({
      eventType: "actor.interaction.routed",
      actorId: "nurse_maria_alvarez_v1",
      tag: "team_communication",
      source: "session-state",
    }));
    expect(result.reviewPacket.timeline.some((entry) => entry.eventType === "voice.audio.generated")).toBe(true);
    expect(JSON.stringify(result.reviewPacket)).not.toContain("Father died of myocardial infarction");
    expect(JSON.stringify(result.reviewPacket)).not.toContain("Repeat blood pressure is falling");
    expect(result.providerHealth).toEqual({
      model: { providerId: "mock-model", status: "ready" },
      voice: { providerId: "mock-voice", status: "ready" },
      localModel: { providerId: "local-model", status: "not_configured", blockers: ["local_model_runtime_not_configured"] },
      localVoice: { providerId: "local-voice", status: "not_configured", blockers: ["local_voice_runtime_not_configured"] },
      adapters: [
        { providerId: "mock-model", status: "ready" },
        { providerId: "local-model", status: "not_configured", blockers: ["local_model_runtime_not_configured"] },
        { providerId: "mock-voice", status: "ready" },
        { providerId: "local-voice", status: "not_configured", blockers: ["local_voice_runtime_not_configured"] },
      ],
    });
    expect(result.optionalRuntimeSkips).toEqual([
      {
        runtime: "local_model",
        providerId: "local-model",
        status: "not_configured",
        blockers: ["local_model_runtime_not_configured"],
      },
      {
        runtime: "local_voice",
        providerId: "local-voice",
        status: "not_configured",
        blockers: ["local_voice_runtime_not_configured"],
      },
    ]);
    const expectedScenarioCount = scenarioDialogueSeedBank.length;
    const expectedSeedCount = scenarioDialogueSeedBank.reduce((total, entry) => total + entry.seeds.length, 0);
    expect(result.dialogueSeedReplay).toEqual({
      routeId: "actor-dialogue-offline-v1",
      providerId: "mock-model",
      // Bank-derived: replay covers the WHOLE seed bank, so authoring new scenarios must not
      // break this — one guardrail probe per scenario, all of which must be blocked.
      scenarioCount: expectedScenarioCount,
      seedCount: expectedSeedCount,
      guardrailProbeCount: expectedScenarioCount,
      blockedGuardrailCount: expectedScenarioCount,
      hiddenFactLeakCount: 0,
      traceTagMismatchCount: 0,
      passed: true,
    });
  });
});
