/**
 * Duplicate channelId rejection happens in authoredContextChannelsFromCase
 * (context-channel/evaluate.ts): an ambiguous briefing id fails closed before any
 * channel is returned or acknowledged, whichever audience or modality the repeated
 * entries carry, and the error reports positions only — never the id value or
 * channel content.
 */
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { beforeEach, describe, expect, it } from "vitest";
import { createDefaultScenarioRuntime } from "@openclinxr/scenario-runtime";

const REVIEWER_KEY = "faculty-only scoring key";

function learnerDoorCard(channelId: string) {
  return {
    channelId,
    kind: "doorway",
    audience: "learner",
    opensAtSecond: 0,
    closesAtSecond: 59,
    availableInPhases: ["doorway"],
    modality: "viewed",
    content: { text: "52-year-old with chest pain" },
  };
}

function learnerHeardHandoff(channelId: string) {
  return {
    channelId,
    kind: "ems-handoff",
    audience: "learner",
    opensAtSecond: 0,
    availableInPhases: ["doorway"],
    modality: "heard",
    content: { text: "Pain began on the stairs" },
  };
}

function reviewerChart(channelId: string) {
  return {
    channelId,
    kind: "chart-fragment",
    audience: "reviewer",
    opensAtSecond: 0,
    modality: "viewed",
    content: { text: REVIEWER_KEY },
  };
}

function scenarioWithChannels(contextChannels: unknown[]) {
  return { ...edChestPainScenario, contextChannels };
}

async function startSessionWithChannels(contextChannels: unknown[]) {
  const runtime = createDefaultScenarioRuntime({ scenario: scenarioWithChannels(contextChannels) });
  const session = await runtime.startSession({ learnerId: "learner_001", consentAccepted: true });
  return { runtime, session };
}

/** Listing must fail with the duplicate rejection, so no channel is returned at all. */
function listingRejection(
  runtime: ReturnType<typeof createDefaultScenarioRuntime>,
  stationRunId: string,
): string {
  try {
    runtime.availableContextChannels(stationRunId, 10);
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

describe("authored context channel ids are unique", () => {
  beforeEach(() => {
    delete process.env["OPENROUTER_API_KEY"];
    delete process.env["DEEPSEEK_API_KEY"];
    delete process.env["OPENCLINXR_LOCAL_LLAMA_BASE_URL"];
  });

  it("rejects a channelId reused across audiences when the learner channel is authored first", async () => {
    const { runtime, session } = await startSessionWithChannels([
      learnerDoorCard("brief_card"),
      reviewerChart("brief_card"),
    ]);
    const message = listingRejection(runtime, session.stationRunId);
    expect(message).toBe("contextChannels[1] duplicates the channelId authored at contextChannels[0]");
    expect(message).not.toContain("brief_card");
    expect(message).not.toContain(REVIEWER_KEY);
    expect(() =>
      runtime.acknowledgeContextChannel(session.stationRunId, {
        channelId: "brief_card",
        modality: "viewed",
        atSecond: 10,
      }),
    ).toThrow(/duplicates the channelId authored at/);
  });

  it("rejects a channelId reused across audiences when the reviewer channel is authored first", async () => {
    const { runtime, session } = await startSessionWithChannels([
      reviewerChart("brief_card"),
      learnerDoorCard("brief_card"),
    ]);
    expect(listingRejection(runtime, session.stationRunId)).toBe(
      "contextChannels[1] duplicates the channelId authored at contextChannels[0]",
    );
    expect(() =>
      runtime.acknowledgeContextChannel(session.stationRunId, {
        channelId: "brief_card",
        modality: "viewed",
        atSecond: 10,
      }),
    ).toThrow(/duplicates the channelId authored at/);
  });

  it("rejects a channelId reused across modalities when the viewed channel is authored first", async () => {
    const { runtime, session } = await startSessionWithChannels([
      learnerDoorCard("brief_card"),
      learnerHeardHandoff("brief_card"),
    ]);
    const message = listingRejection(runtime, session.stationRunId);
    expect(message).toBe("contextChannels[1] duplicates the channelId authored at contextChannels[0]");
    expect(message).not.toContain("52-year-old with chest pain");
    expect(message).not.toContain("Pain began on the stairs");
    expect(() =>
      runtime.acknowledgeContextChannel(session.stationRunId, {
        channelId: "brief_card",
        modality: "heard",
        atSecond: 10,
      }),
    ).toThrow(/duplicates the channelId authored at/);
  });

  it("rejects a channelId reused across modalities when the heard channel is authored first", async () => {
    const { runtime, session } = await startSessionWithChannels([
      learnerHeardHandoff("brief_card"),
      learnerDoorCard("brief_card"),
    ]);
    expect(listingRejection(runtime, session.stationRunId)).toBe(
      "contextChannels[1] duplicates the channelId authored at contextChannels[0]",
    );
    expect(() =>
      runtime.acknowledgeContextChannel(session.stationRunId, {
        channelId: "brief_card",
        modality: "viewed",
        atSecond: 10,
      }),
    ).toThrow(/duplicates the channelId authored at/);
  });

  it("rejects identical duplicate channels, reporting both positions", async () => {
    const { runtime, session } = await startSessionWithChannels([
      learnerDoorCard("door_card"),
      learnerDoorCard("brief_card"),
      learnerDoorCard("brief_card"),
    ]);
    expect(listingRejection(runtime, session.stationRunId)).toBe(
      "contextChannels[2] duplicates the channelId authored at contextChannels[1]",
    );
    expect(() =>
      runtime.acknowledgeContextChannel(session.stationRunId, {
        channelId: "brief_card",
        modality: "viewed",
        atSecond: 10,
      }),
    ).toThrow(/duplicates the channelId authored at/);
  });

  it("keeps distinct channel ids in their authored order and acknowledges them normally", async () => {
    const { runtime, session } = await startSessionWithChannels([
      learnerDoorCard("zeta_card"),
      learnerHeardHandoff("omega_handoff"),
      learnerDoorCard("alpha_card"),
    ]);
    expect(runtime.availableContextChannels(session.stationRunId, 10).map((channel) => channel.channelId)).toEqual([
      "zeta_card",
      "omega_handoff",
      "alpha_card",
    ]);
    const viewed = runtime.acknowledgeContextChannel(session.stationRunId, {
      channelId: "alpha_card",
      modality: "viewed",
      atSecond: 10,
    });
    expect(viewed.payload).toMatchObject({ channelId: "alpha_card", modality: "viewed" });
    const heard = runtime.acknowledgeContextChannel(session.stationRunId, {
      channelId: "omega_handoff",
      modality: "heard",
      atSecond: 12,
    });
    expect(heard.payload).toMatchObject({ channelId: "omega_handoff", modality: "heard" });
    expect(
      runtime.traceEvents(session.stationRunId).filter((event) => event.eventType === "context_channel.acknowledged"),
    ).toHaveLength(2);
  });
});
