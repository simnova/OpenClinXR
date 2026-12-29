import { describe, expect, it, vi } from "vitest";
import type { StationApiClient } from "@xr-station-lib/station-api";
import { sendDirectActorUtterance } from "@xr-station-lib/station-api";

const frames = 90;
function liveMovementResponse() {
  return {
    movementId: "raise-right-arm",
    state: "live",
    clip: {
      frames,
      fps: 30,
      tracks: { "wrist.R": Array.from({ length: frames * 3 }, () => 0) },
      checks: { passed: true, failed: [] },
    },
  };
}

function fakeClient(overrides: Partial<StationApiClient> = {}): Pick<StationApiClient, "requestActorResponse" | "getActorMovement"> {
  return {
    requestActorResponse: vi.fn(async () => ({
      response: { text: "Of course, like this." },
      movement: { id: "raise-right-arm", refId: "mv_1", state: "pending" },
    })),
    getActorMovement: vi.fn(async () => liveMovementResponse()),
    ...overrides,
  } as Pick<StationApiClient, "requestActorResponse" | "getActorMovement">;
}

describe("sendDirectActorUtterance (PHY10/PHY12)", () => {
  it("PHY12 fix 1: asks for the movement as soon as the reply is there, in parallel with speaking", async () => {
    const order: string[] = [];
    const client = fakeClient({
      getActorMovement: vi.fn(async () => {
        order.push("fetch-movement");
        return liveMovementResponse();
      }) as never,
    });
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      notice: () => undefined,
      speak: async ({ caption }) => {
        order.push(`speak:${caption}`);
      },
    });
    expect(order).toEqual(["fetch-movement", "speak:Of course, like this."]);
    expect(result.caption).toBe("Of course, like this.");
    expect(await result.movement).toMatchObject({ movementId: "raise-right-arm", state: "live", checksPassed: true });
  });

  it("PHY12 fix 1: the movement fetch starts while speaking is still gated (speaking never waits, movement never waits)", async () => {
    let releaseSpeak: (() => void) | undefined;
    const speakGate = new Promise<void>((resolve) => {
      releaseSpeak = resolve;
    });
    const getActorMovement = vi.fn(async () => liveMovementResponse());
    const client = fakeClient({ getActorMovement: getActorMovement as never });
    const pending = sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      notice: () => undefined,
      speak: () => speakGate,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getActorMovement).toHaveBeenCalledTimes(1);
    releaseSpeak?.();
    const result = await pending;
    expect((await result.movement).state).toBe("live");
  });

  it("PHY12 fix 1/2: a slow movement never changes the reply the speak path received", async () => {
    let releaseMovement: ((value: unknown) => void) | undefined;
    const movementGate = new Promise<unknown>((resolve) => {
      releaseMovement = resolve;
    });
    const spoken: string[] = [];
    const client = fakeClient({ getActorMovement: vi.fn(async () => movementGate) as never });
    const pending = sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      notice: () => undefined,
      speak: async ({ caption }) => {
        spoken.push(caption);
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(spoken).toEqual(["Of course, like this."]);
    // The turn is over once the reply is out: the learner can ask again before the movement arrives.
    const result = await pending;
    releaseMovement?.(liveMovementResponse());
    expect(result.caption).toBe("Of course, like this.");
    expect((await result.movement).state).toBe("live");
  });

  it("PHY12 fix 2: a 202 pending answer is polled every 500 ms until the clip arrives", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const getActorMovement = vi
      .fn()
      .mockResolvedValueOnce({ movementId: "raise-right-arm", state: "pending" })
      .mockResolvedValueOnce({ movementId: "raise-right-arm", state: "pending" })
      .mockResolvedValue(liveMovementResponse());
    const client = fakeClient({ getActorMovement: getActorMovement as never });
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      notice: () => undefined,
      speak: () => undefined,
      now: () => now,
      sleep: async (ms) => {
        if (ms > 500) return new Promise<void>(() => undefined); // the overall limit
        sleeps.push(ms);
        now += ms;
      },
    });
    expect((await result.movement).state).toBe("live");
    expect(getActorMovement).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([500, 500]);
  });

  it("PHY12 fix 2: pending past 6 s in all becomes state none, reason late", async () => {
    let now = 0;
    const getActorMovement = vi.fn(async () => ({ movementId: "raise-right-arm", state: "pending" }));
    const client = fakeClient({ getActorMovement: getActorMovement as never });
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      notice: () => undefined,
      speak: () => undefined,
      now: () => now,
      sleep: async (ms) => {
        if (ms > 500) return new Promise<void>(() => undefined); // the overall limit
        now += ms;
      },
    });
    expect(await result.movement).toEqual({ movementId: "raise-right-arm", state: "none", reason: "late" });
    expect(now).toBeGreaterThanOrEqual(6000);
    expect(getActorMovement.mock.calls.length).toBeGreaterThanOrEqual(12);
  });

  it("a request the API never answers is given up when the time is over", async () => {
    const client = fakeClient({ getActorMovement: vi.fn(() => new Promise(() => undefined)) as never });
    const limits: number[] = [];
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      notice: () => undefined,
      speak: () => undefined,
      now: () => 0,
      sleep: async (ms) => {
        limits.push(ms);
      },
    });
    expect(await result.movement).toEqual({ movementId: "raise-right-arm", state: "none", reason: "late" });
    expect(limits).toEqual([6000]);
  });

  it("normal question: no ref, no fetch, movement none with reason", async () => {
    const getActorMovement = vi.fn(async () => liveMovementResponse());
    const client = fakeClient({
      requestActorResponse: vi.fn(async () => ({
        response: { text: "It started this morning." },
        movement: { id: null, refId: null, state: "none", reason: "not_an_exam_request" },
      })) as never,
      getActorMovement: getActorMovement as never,
    });
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "when did the pain start?",
      atSecond: 12,
      notice: () => undefined,
      speak: () => undefined,
    });
    expect(getActorMovement).not.toHaveBeenCalled();
    expect(await result.movement).toEqual({ movementId: null, state: "none", reason: "not_an_exam_request" });
  });

  it("PHY11: the checked clip is handed to onMovementClip with the actor id, and the summary records playback", async () => {
    const handed: unknown[] = [];
    const client = fakeClient();
    const result = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      speak: () => undefined,
      notice: () => undefined,
      onMovementClip: (input) => {
        handed.push(input);
        return { playback: "playing" };
      },
    });
    const summary = await result.movement;
    expect(summary).toMatchObject({
      movementId: "raise-right-arm",
      state: "live",
      actorId: "patient_test_v1",
      playback: "playing",
    });
    expect(handed).toEqual([
      expect.objectContaining({
        actorId: "patient_test_v1",
        movementId: "raise-right-arm",
        clip: expect.objectContaining({ frames, fps: 30, tracks: expect.objectContaining({ "wrist.R": expect.any(Array) }) }),
      }),
    ]);
  });

  it("PHY11: a refused hand-over is recorded on the summary with its reason, and a throwing player never breaks the turn", async () => {
    const refused = await sendDirectActorUtterance({
      client: fakeClient(),
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      speak: () => undefined,
      notice: () => undefined,
      onMovementClip: () => ({ playback: "refused", reason: "walking" }),
    });
    expect(await refused.movement).toMatchObject({ playback: "refused", reason: "walking", actorId: "patient_test_v1" });

    const throwing = await sendDirectActorUtterance({
      client: fakeClient(),
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      speak: () => undefined,
      notice: () => undefined,
      onMovementClip: () => {
        throw new Error("player down");
      },
    });
    expect(throwing.caption).toBe("Of course, like this.");
    expect(await throwing.movement).toMatchObject({ playback: "refused", reason: "player_error" });
  });

  it("fetch failure and invalid clip are summarised, not thrown", async () => {
    const client = fakeClient({
      getActorMovement: vi.fn(async () => {
        throw new Error("network down");
      }) as never,
    });
    const failed = await sendDirectActorUtterance({
      client,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      notice: () => undefined,
      speak: () => undefined,
    });
    expect(await failed.movement).toMatchObject({ state: "invalid", reason: "movement_fetch_failed" });

    const badClient = fakeClient({
      getActorMovement: vi.fn(async () => ({ movementId: "raise-right-arm", state: "live", clip: { frames: 1 } })) as never,
    });
    const invalid = await sendDirectActorUtterance({
      client: badClient,
      stationRunId: "run_1",
      actorId: "patient_test_v1",
      text: "can you raise your right arm?",
      atSecond: 12,
      notice: () => undefined,
      speak: () => undefined,
    });
    expect((await invalid.movement).state).toBe("invalid");
  });
});
