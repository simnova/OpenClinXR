import { describe, expect, it, vi } from "vitest";
import { createDirectActorUtteranceSubmit, directUtteranceCast } from "./direct-utterance-wiring.js";

describe("directUtteranceCast (PHY12 fix 7)", () => {
  it("scenario actors win when present, with display names", () => {
    expect(
      directUtteranceCast({
        scenario: { scenarioId: "case_v1", actors: [{ actorId: "relative_1", role: "family", displayName: "Lay2 Relative" }] },
        bundleActors: [{ actorId: "bundle_1", role: "patient" }],
      }),
    ).toEqual([{ actorId: "relative_1", role: "family", displayName: "Lay2 Relative" }]);
  });

  it("falls back to the built bundle cast carrying display names when the scenario has none", () => {
    expect(
      directUtteranceCast({
        scenario: undefined,
        bundleActors: [
          { actorId: "patient_1", role: "patient", displayName: "Robert Hayes" },
          { actorId: "relative_1", role: "family", displayName: "Lay2 Relative" },
          { actorId: "nurse_1", role: "nurse" },
        ],
      }),
    ).toEqual([
      { actorId: "patient_1", role: "patient", displayName: "Robert Hayes" },
      { actorId: "relative_1", role: "family", displayName: "Lay2 Relative" },
      { actorId: "nurse_1", role: "nurse" },
    ]);
    expect(directUtteranceCast({ scenario: { actors: [] }, bundleActors: [{ actorId: "p", role: "patient" }] })).toEqual([
      { actorId: "p", role: "patient" },
    ]);
  });
});

function liveMovement() {
  return {
    movementId: "raise-right-arm",
    state: "live",
    clip: { frames: 90, fps: 30, tracks: { "wrist.R": Array.from({ length: 270 }, () => 0) }, checks: { passed: true } },
  };
}

describe("createDirectActorUtteranceSubmit (PHY12 fix 8)", () => {
  it("shows a child-safety notice as text and nobody speaks it", async () => {
    const shown: string[] = [];
    const triggerDialogue = vi.fn();
    const synthesizeActorSpeech = vi.fn(async () => ({}));
    const submit = createDirectActorUtteranceSubmit({
      client: () => ({
        requestActorResponse: vi.fn(async () => ({
          response: { text: "" },
          movement: { id: null, refId: null, state: "not_offered" },
          childSafety: { ruleId: "CH1.R2", message: "That is not simulated here." },
        })),
        getActorMovement: vi.fn(async () => ({})),
        synthesizeActorSpeech,
      }),
      stationRunId: () => "run_1",
      atSecond: () => 1,
      scenarioId: () => "case_v1",
      parseLiveTurn: () => undefined,
      registerLiveTurn: vi.fn(),
      setDialogueText: (text) => shown.push(text),
      triggerDialogue,
      slotForActor: () => undefined,
      attachCues: vi.fn(),
      onMovement: vi.fn(),
    });
    await submit("child_1", "please undress");
    expect(shown).toEqual(["That is not simulated here."]);
    expect(triggerDialogue).not.toHaveBeenCalled();
    expect(synthesizeActorSpeech).not.toHaveBeenCalled();
  });

  it("plays the reply through the injected speak path and reports the movement to evidence", async () => {
    const calls: string[] = [];
    const client = {
      requestActorResponse: vi.fn(async () => ({
        response: { text: "Of course." },
        movement: { id: "raise-right-arm", refId: "mv_1", state: "pending" },
      })),
      getActorMovement: vi.fn(async () => liveMovement()),
      synthesizeActorSpeech: vi.fn(async () => ({ actorTurnExecution: { planId: "p1", turnId: "t1" }, audioEvents: [] })),
    };
    const movements: unknown[] = [];
    const submit = createDirectActorUtteranceSubmit({
      client: () => client,
      stationRunId: () => "run_1",
      atSecond: () => 12,
      scenarioId: () => "case_v1",
      parseLiveTurn: (payload) => (payload["actorTurnPlan"] ? { plan: { planId: "p1", turnId: "t1" }, execution: { planId: "p1", turnId: "t1" } } : undefined),
      registerLiveTurn: () => {
        calls.push("register");
      },
      setDialogueText: (text) => {
        calls.push(`dialogue:${text}`);
      },
      triggerDialogue: (actorId, text) => {
        calls.push(`trigger:${actorId}:${text}`);
      },
      slotForActor: () => ({ activeSpeech: { id: "speech_1" } }),
      attachCues: (_slot, caption) => {
        calls.push(`cues:${caption}`);
      },
      onMovement: (movement) => {
        movements.push(movement);
      },
    });
    await submit("patient_1", "can you raise your right arm?");
    expect(calls).toContain("dialogue:Of course.");
    expect(calls).toContain("trigger:patient_1:Of course.");
    expect(calls).toContain("cues:Of course.");
    await vi.waitFor(() => expect(movements).toHaveLength(1));
    expect(movements).toEqual([expect.objectContaining({ movementId: "raise-right-arm", state: "live" })]);
  });

  it("PHY11: a checked clip is handed to playMovementClip with actor, clip and this turn's generation", async () => {
    const handed: unknown[] = [];
    const generations: string[] = [];
    const client = {
      requestActorResponse: vi.fn(async () => ({
        response: { text: "Of course." },
        movement: { id: "raise-right-arm", refId: "mv_1", state: "pending" },
      })),
      getActorMovement: vi.fn(async () => liveMovement()),
      synthesizeActorSpeech: vi.fn(async () => ({ actorTurnExecution: { planId: "p1", turnId: "t1" }, audioEvents: [] })),
    };
    const movements: unknown[] = [];
    const submit = createDirectActorUtteranceSubmit({
      client: () => client,
      stationRunId: () => "run_1",
      atSecond: () => 12,
      scenarioId: () => "case_v1",
      parseLiveTurn: () => undefined,
      registerLiveTurn: () => undefined,
      setDialogueText: () => undefined,
      triggerDialogue: () => undefined,
      slotForActor: () => undefined,
      attachCues: () => undefined,
      onMovement: (movement) => {
        movements.push(movement);
      },
      playMovementClip: (input) => {
        handed.push(input);
        return { playback: "playing" };
      },
      setMovementGeneration: (generation) => {
        generations.push(generation);
      },
    });
    await submit("patient_1", "can you raise your right arm?");
    await vi.waitFor(() => expect(movements).toHaveLength(1));
    expect(generations).toEqual(["run_1#case_v1#1"]);
    expect(handed).toEqual([
      expect.objectContaining({
        actorId: "patient_1",
        movementId: "raise-right-arm",
        generation: "run_1#case_v1#1",
        clip: expect.objectContaining({ frames: 90, fps: 30 }),
      }),
    ]);
    expect(movements).toEqual([expect.objectContaining({ state: "live", playback: "playing", actorId: "patient_1" })]);
  });

  it("PHY11: a clip arriving after the case (run) changed is refused as case_changed and never reaches the player", async () => {
    let runId: string | undefined = "run_1";
    let releaseMovement: ((value: unknown) => void) | undefined;
    const movementGate = new Promise<unknown>((resolve) => {
      releaseMovement = resolve;
    });
    const client = {
      requestActorResponse: vi.fn(async () => ({
        response: { text: "Of course." },
        movement: { id: "raise-right-arm", refId: "mv_1", state: "pending" },
      })),
      getActorMovement: vi.fn(() => movementGate),
      synthesizeActorSpeech: vi.fn(async () => ({ actorTurnExecution: { planId: "p1", turnId: "t1" }, audioEvents: [] })),
    };
    const played: unknown[] = [];
    const movements: unknown[] = [];
    const submit = createDirectActorUtteranceSubmit({
      client: () => client,
      stationRunId: () => runId,
      atSecond: () => 12,
      scenarioId: () => "case_v1",
      parseLiveTurn: () => undefined,
      registerLiveTurn: () => undefined,
      setDialogueText: () => undefined,
      triggerDialogue: () => undefined,
      slotForActor: () => undefined,
      attachCues: () => undefined,
      onMovement: (movement) => {
        movements.push(movement);
      },
      playMovementClip: (input) => {
        played.push(input);
        return { playback: "playing" };
      },
    });
    await submit("patient_1", "can you raise your right arm?");
    runId = "run_2"; // the case changed while the clip was in flight
    releaseMovement?.(liveMovement());
    await vi.waitFor(() => expect(movements).toHaveLength(1));
    expect(played).toEqual([]);
    expect(movements).toEqual([expect.objectContaining({ playback: "refused", reason: "case_changed" })]);
  });

  it("throws when not connected so the box can show its plain failure sentence", async () => {
    const submit = createDirectActorUtteranceSubmit({
      client: () => undefined,
      stationRunId: () => undefined,
      atSecond: () => 0,
      scenarioId: () => "case_v1",
      parseLiveTurn: () => undefined,
      registerLiveTurn: () => undefined,
      setDialogueText: () => undefined,
      triggerDialogue: () => undefined,
      slotForActor: () => undefined,
      attachCues: () => undefined,
      onMovement: () => undefined,
    });
    await expect(submit("patient_1", "hello")).rejects.toThrow();
  });
});
