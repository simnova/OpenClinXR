import { describe, expect, it, vi } from "vitest";
import { createScenarioRuntimeWithPersistenceHooks } from "@openclinxr/scenario-runtime";

const flush = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
};

// settleDurableStoreCall stays internal (only ScenarioRuntime.reviewPacket calls it); its
// warn-once-without-throwing behaviour is reached through that published sync path.
describe("durable store failure signaling", () => {
  it("warns once without throwing into the runtime path when an async store call rejects", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const runtime = createScenarioRuntimeWithPersistenceHooks({
      saveReviewPacket: () => Promise.reject(new Error("durable store offline")),
    });
    const session = await runtime.startSession({ learnerId: "learner_001", consentAccepted: true });
    runtime.startEncounter(session.stationRunId, { atSecond: 60 });

    expect(() => runtime.reviewPacket(session.stationRunId)).not.toThrow();
    await flush();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      "[openclinxr:scenario-runtime] durable store call failed:",
      "durable store offline",
    );
    warn.mockRestore();
  });
});
